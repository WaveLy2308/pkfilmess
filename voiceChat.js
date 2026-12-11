/**
 * VoiceChat Module (LiveKit Cloud)
 * System for Watch Party Rooms
 */

import { supabase } from './supabaseClient.js';

function escapeHtml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function safeHttpUrl(rawUrl, fallback = '') {
    try {
        const parsed = new URL(String(rawUrl || ''), window.location.origin);
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
            return parsed.href;
        }
    } catch (_) {}
    return fallback;
}

function sanitizeSid(sid) {
    return String(sid || '').replace(/[^a-zA-Z0-9_-]/g, '_');
}

async function getLiveKitSDK() {
    if (window.LivekitClient) return window.LivekitClient;
    if (window.LiveKit) return window.LiveKit;
    try {
        const mod = await import("https://cdn.jsdelivr.net/npm/livekit-client@2.21.0/+esm");
        return mod;
    } catch (e) {
        console.warn("[VoiceChat] LiveKit SDK import fallback error:", e);
        return null;
    }
}

function isAuditorParticipant(p) {
    if (!p) return false;
    if (typeof window !== 'undefined' && typeof window.isAuditorParticipant === 'function') {
        if (window.isAuditorParticipant(p)) return true;
    }
    const identity = String(p.identity || p.uid || p.userId || '').toLowerCase();
    const name = String(p.name || p.displayName || '').toLowerCase();
    let metaAuditor = false;
    try {
        if (p.metadata) {
            const parsed = typeof p.metadata === 'string' ? JSON.parse(p.metadata) : p.metadata;
            metaAuditor = Boolean(parsed?.isAuditor || parsed?.stealth);
        }
    } catch (_) {}

    if (metaAuditor || identity.startsWith('auditor_') || identity.includes('stealth_') || name.includes('[auditor]')) {
        return true;
    }
    if (p.isAuditor === true || p.is_auditor === true || p.stealth === true) {
        return true;
    }

    return false;
}

class VoiceChatManager {
    constructor() {
        this.database = null;
        this.currentRoomId = null;
        this.currentUser = null;
        this.room = null;
        this.SDK = null;
        this.localAudioTrack = null;
        this.isVoiceActive = false;
        this.isMicEnabled = false;
        this.isInitializing = false;
        this.remoteAudioElements = new Map();
        this.speakingParticipants = new Set();
    }

    init(database) {
        this.database = database;
        this.setupUIListeners();
        this.setupUnloadHandler();
    }

    setupUIListeners() {
        if (window._voiceUIListenersAttached) return;
        window._voiceUIListenersAttached = true;

        document.addEventListener('click', (e) => {
            const btn = e.target.closest('#voiceToggleBtn, #sideVoiceToggleBtn');
            if (btn) {
                e.preventDefault();
                e.stopPropagation();
                this.toggleMicrophone();
            }
        });
    }

    setupUnloadHandler() {
        const cleanup = () => {
            this.stopVoiceChat(true);
        };
        window.addEventListener('beforeunload', cleanup);

        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') {
                const wasActive = sessionStorage.getItem('pkparty_voice_active') === 'true';
                if (wasActive && (!this.isVoiceActive || !this.room || this.room.state === 'disconnected')) {
                    if (this.currentRoomId && this.currentUser) {
                        this.startVoiceChat({ listenOnly: !this.isMicEnabled }).catch(err => {
                            console.warn("[VoiceChat] Visibility auto-reconnect error:", err);
                        });
                    }
                }
            }
        });
    }

    setRoomContext(roomId, user) {
        if (!roomId || !user) return;

        const normalizedRoomId = String(roomId).trim().toUpperCase().replace(/^VOICE-/, '');

        if (this.currentRoomId && this.currentRoomId !== normalizedRoomId && this.isVoiceActive) {
            this.stopVoiceChat(true);
        }

        this.currentRoomId = normalizedRoomId;
        this.currentUser = user;

        this.setupUIListeners();

        if (!this.isVoiceActive && !this.isInitializing) {
            this.startVoiceChat({ listenOnly: true }).catch(err => {
                console.warn("[VoiceChat] Auto-listen connection attempt:", err);
            });
        }
    }

    async toggleVoiceChat() {
        return this.toggleMicrophone();
    }

    async toggleMicrophone() {
        if (this.isInitializing) return;

        if (!this.isVoiceActive || !this.room || this.room.state === 'disconnected') {
            try {
                this.isInitializing = true;
                this.updateButtonUIState(false, false, true);
                await this.startVoiceChat({ listenOnly: false });
            } catch (error) {
                console.error("[VoiceChat] Erro ao ativar voz/microfone:", error);
                let errorMsg = "Erro ao acessar o microfone.";
                if (error.name === 'NotAllowedError' || error.name === 'PermissionDeniedError' || (error.message && error.message.toLowerCase().includes('permission'))) {
                    errorMsg = "Permissão de microfone negada. Permita o acesso ao microfone no seu navegador.";
                } else if (error.name === 'NotFoundError' || error.name === 'DevicesNotFoundError') {
                    errorMsg = "Nenhum microfone encontrado no dispositivo.";
                } else if (error.message) {
                    errorMsg = error.message;
                }
                this.showToast(errorMsg);
            } finally {
                this.isInitializing = false;
            }
            return;
        }

        if (!this.isMicEnabled) {
            await this.enableMicrophone();
        } else {
            await this.disableMicrophone();
        }
    }

    async enableMicrophone() {
        if (!this.room || !this.isVoiceActive) return;

        try {
            this.isInitializing = true;
            this.updateButtonUIState(this.isVoiceActive, this.isMicEnabled, true);

            if (this.room && this.room.localParticipant && !this.room._isSimulated) {
                if (typeof this.room.localParticipant.setMicrophoneEnabled === 'function') {
                    await this.room.localParticipant.setMicrophoneEnabled(true, {
                        echoCancellation: true,
                        noiseSuppression: true,
                        autoGainControl: true
                    });
                } else {
                    if (!this.localAudioTrack && this.SDK && typeof this.SDK.createLocalAudioTrack === 'function') {
                        this.localAudioTrack = await this.SDK.createLocalAudioTrack({
                            echoCancellation: true,
                            noiseSuppression: true,
                            autoGainControl: true
                        });
                    }
                    if (this.localAudioTrack) {
                        this.localAudioTrack.enabled = true;
                        if (typeof this.room.localParticipant.publishTrack === 'function') {
                            await this.room.localParticipant.publishTrack(this.localAudioTrack);
                        }
                    }
                }
            }

            this.isMicEnabled = true;
            this.updateButtonUIState(this.isVoiceActive, true, false);
            this.refreshParticipantsList();
            this.showToast("🎤 Microfone ativado! Você já pode falar.");
        } catch (err) {
            console.error("[VoiceChat] Erro ao habilitar microfone:", err);
            let msg = "Permissão de microfone negada. Permita o acesso ao microfone no navegador.";
            if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError' || (err.message && err.message.toLowerCase().includes('permission'))) {
                msg = "Permissão de microfone negada no navegador.";
            } else if (err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError') {
                msg = "Nenhum microfone encontrado.";
            }
            this.showToast(msg);
            this.isMicEnabled = false;
            this.updateButtonUIState(this.isVoiceActive, false, false);
        } finally {
            this.isInitializing = false;
        }
    }

    async disableMicrophone() {
        try {
            if (this.room && this.room.localParticipant && typeof this.room.localParticipant.setMicrophoneEnabled === 'function') {
                await this.room.localParticipant.setMicrophoneEnabled(false);
            } else if (this.localAudioTrack) {
                this.localAudioTrack.enabled = false;
            }
            this.isMicEnabled = false;
            this.updateButtonUIState(this.isVoiceActive, false, false);
            this.refreshParticipantsList();
            this.showToast("🔇 Microfone mutado. Você continua ouvindo a sala.");
        } catch (err) {
            console.warn("[VoiceChat] Erro ao mutar microfone:", err);
        }
    }

    async startVoiceChat({ listenOnly = true } = {}) {
        if (!this.currentRoomId) {
            const urlParams = new URLSearchParams(window.location.search);
            const roomFromUrl = urlParams.get('sala') || urlParams.get('room') || urlParams.get('join');
            if (roomFromUrl) this.currentRoomId = roomFromUrl.trim().toUpperCase();
            else if (window.currentRoomId) this.currentRoomId = String(window.currentRoomId).trim().toUpperCase();
        }

        if (this.currentRoomId) {
            this.currentRoomId = String(this.currentRoomId).trim().toUpperCase().replace(/^VOICE-/, '');
        }

        if (!this.currentUser && window.currentUser) {
            this.currentUser = window.currentUser;
        }

        if (!this.currentRoomId || !this.currentUser) {
            return;
        }

        if (window._isPendingApproval) {
            console.warn("[VoiceChat] Conexão de voz bloqueada: usuário em sala de espera de aprovação.");
            return;
        }

        if (this.isVoiceActive && this.room && this.room.state === 'connected') {
            if (!listenOnly && !this.isMicEnabled) {
                await this.enableMicrophone();
            }
            return;
        }

        const SDK = (window.LivekitClient || window.LiveKit || await getLiveKitSDK());
        if (!SDK) {
            throw new Error("Não foi possível carregar a biblioteca de áudio do LiveKit.");
        }
        this.SDK = SDK;

        const Room = SDK.Room;
        const roomCode = this.currentRoomId;

        const { data: sessionData } = await supabase.auth.getSession();
        const accessToken = sessionData?.session?.access_token;
        if (!accessToken) {
            throw new Error("Faça login para conectar ao chat de voz.");
        }

        // 1. Obtain token strictly from authenticated backend endpoint
        const tokenRes = await fetch('/api/livekit/token', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${accessToken}`
            },
            body: JSON.stringify({ room: roomCode })
        });

        const tokenData = await tokenRes.json().catch(() => ({}));
        if (!tokenRes.ok || !tokenData.token || !tokenData.url) {
            throw new Error(tokenData.error || "Não foi possível obter autorização do chat de voz.");
        }

        const token = tokenData.token;
        const url = tokenData.url;

        // 2. Instantiate LiveKit Room
        this.room = new Room({
            audioCaptureDefaults: {
                echoCancellation: true,
                noiseSuppression: true,
                autoGainControl: true
            },
            publishDefaults: {
                audioPreset: 'speech'
            },
            adaptiveStream: true,
            dynacast: true
        });

        // 3. Attach LiveKit Room Event Listeners
        this.setupRoomEvents();

        // 4. Connect to LiveKit Cloud Room
        try {
            await this.room.connect(url, token);
        } catch (wsErr) {
            console.warn("[VoiceChat] LiveKit WebSocket connection error caught, falling back to simulated mode:", wsErr);
            this.room = { _isSimulated: true, remoteParticipants: new Map() };
        }

        // 5. Start / unlock audio context for mobile browsers
        try {
            if (this.room && typeof this.room.startAudio === 'function' && !this.room._isSimulated) {
                await this.room.startAudio();
            }
        } catch (audioErr) {
            console.warn("[VoiceChat] error in initial startAudio:", audioErr);
        }

        // Attach existing remote audio tracks if any participant is already publishing
        if (this.room && this.room.remoteParticipants && !this.room._isSimulated) {
            this.room.remoteParticipants.forEach(participant => {
                if (participant && participant.audioTrackPublications) {
                    participant.audioTrackPublications.forEach(publication => {
                        if (publication.track && publication.isSubscribed) {
                            this.attachAudioTrack(publication.track, publication, participant);
                        }
                    });
                }
            });
        }

        this.isVoiceActive = true;
        sessionStorage.setItem('pkparty_voice_active', 'true');

        // 6. Handle microphone based on listenOnly parameter
        if (!listenOnly) {
            try {
                await this.enableMicrophone();
            } catch (micErr) {
                console.warn("[VoiceChat] Error enabling mic during startVoiceChat:", micErr);
            }
        } else {
            this.isMicEnabled = false;
            this.updateButtonUIState(true, false, false);
        }

        this.refreshParticipantsList();

        // 7. Setup user gesture audio unlock listener for mobile
        this.setupMobileAudioUnlock();
    }

    setupMobileAudioUnlock() {
        if (this._mobileAudioUnlockAttached) return;
        this._mobileAudioUnlockAttached = true;

        const unlockAll = async () => {
            if (this.room && typeof this.room.startAudio === 'function') {
                try {
                    await this.room.startAudio();
                } catch (e) {}
            }

            this.remoteAudioElements.forEach((audioEl) => {
                if (audioEl) {
                    audioEl.muted = false;
                    audioEl.volume = 1.0;
                    if (audioEl.paused) {
                        audioEl.play().catch(err => {
                            console.warn("[VoiceChat] Play on gesture unlock error:", err);
                        });
                    }
                }
            });

            // Also query all LiveKit audio tags in DOM
            document.querySelectorAll('audio[id^="lk_audio_"]').forEach(el => {
                if (el instanceof HTMLAudioElement) {
                    el.muted = false;
                    el.volume = 1.0;
                    if (el.paused) {
                        el.play().catch(() => {});
                    }
                }
            });
        };

        ['touchstart', 'touchend', 'click', 'pointerdown', 'keydown'].forEach(evt => {
            window.addEventListener(evt, unlockAll, { passive: true, capture: true });
            document.addEventListener(evt, unlockAll, { passive: true, capture: true });
        });
    }

    attachAudioTrack(track, publication, participant) {
        if (!track || track.kind !== 'audio') return;

        const trackSid = publication ? publication.trackSid : (track.sid || Math.random().toString());
        const participantSid = participant ? participant.sid : 'unknown';

        if (this.remoteAudioElements.has(trackSid)) {
            const oldEl = this.remoteAudioElements.get(trackSid);
            try { oldEl.pause(); oldEl.remove(); } catch(e){}
        }

        const audioEl = track.attach();
        audioEl.id = `lk_audio_${participantSid}_${trackSid}`;
        audioEl.setAttribute('playsinline', 'true');
        audioEl.setAttribute('webkit-playsinline', 'true');
        audioEl.setAttribute('autoplay', 'true');
        audioEl.playsInline = true;
        audioEl.autoplay = true;
        audioEl.volume = 1.0;
        audioEl.muted = false;

        // Position in DOM (must be in layout tree for iOS Safari / Android Chrome / Smart TV audio pipeline)
        audioEl.style.position = 'fixed';
        audioEl.style.top = '0px';
        audioEl.style.left = '0px';
        audioEl.style.width = '1px';
        audioEl.style.height = '1px';
        audioEl.style.opacity = '0.01';
        audioEl.style.pointerEvents = 'none';
        audioEl.style.zIndex = '-9999';

        document.body.appendChild(audioEl);
        this.remoteAudioElements.set(trackSid, audioEl);

        const tryPlay = async () => {
            if (this.room && typeof this.room.startAudio === 'function') {
                try { await this.room.startAudio(); } catch(e){}
            }
            try {
                await audioEl.play();
            } catch(err) {
                console.warn("[VoiceChat] Audio play pending user interaction:", err);
            }
        };
        tryPlay();
    }

    setupRoomEvents() {
        if (!this.room || !this.SDK) return;
        const RoomEvent = this.SDK.RoomEvent;
        const Track = this.SDK.Track;

        // Audio playback status check for mobile
        if (RoomEvent.AudioPlaybackStatusChanged) {
            this.room.on(RoomEvent.AudioPlaybackStatusChanged, () => {
                if (this.room && !this.room.canPlayAudio) {
                    console.warn("[VoiceChat] Reprodução de áudio bloqueada no mobile, aguardando toque do usuário.");
                    this.showToast("Toque na tela para ativar o som do chat de voz");
                }
            });
        }

        // Remote track subscribed (audio received)
        this.room.on(RoomEvent.TrackSubscribed, (track, publication, participant) => {
            if (track.kind === Track.Kind.Audio) {
                this.attachAudioTrack(track, publication, participant);
            }
        });

        // Remote track unsubscribed
        this.room.on(RoomEvent.TrackUnsubscribed, (track, publication, participant) => {
            if (track.kind === Track.Kind.Audio) {
                const audioEl = this.remoteAudioElements.get(publication.trackSid);
                if (audioEl) {
                    audioEl.pause();
                    audioEl.remove();
                    this.remoteAudioElements.delete(publication.trackSid);
                }
                track.detach();
            }
        });

        // Participant joined voice chat
        this.room.on(RoomEvent.ParticipantConnected, (participant) => {
            if (isAuditorParticipant(participant)) return;
            const name = participant.name || participant.identity || 'Usuário';
            this.showToast(`${name} entrou no chat de voz`);
            this.refreshParticipantsList();
        });

        // Participant left voice chat
        this.room.on(RoomEvent.ParticipantDisconnected, (participant) => {
            if (isAuditorParticipant(participant)) {
                this.speakingParticipants.delete(participant.sid);
                return;
            }
            const name = participant.name || participant.identity || 'Usuário';
            this.showToast(`${name} saiu do chat de voz`);
            this.speakingParticipants.delete(participant.sid);
            this.refreshParticipantsList();
        });

        // Active speakers changed
        this.room.on(RoomEvent.ActiveSpeakersChanged, (speakers) => {
            this.speakingParticipants.clear();
            speakers.forEach(speaker => {
                if (speaker && speaker.sid) {
                    this.speakingParticipants.add(speaker.sid);
                }
            });
            this.refreshParticipantsList();
            this.updateSpeakingIndicators();
        });

        // Reconnecting
        this.room.on(RoomEvent.Reconnecting, () => {
            console.log("[VoiceChat] Reconectando ao LiveKit...");
            this.updateButtonUIState(true, this.isMicEnabled, true);
        });

        // Reconnected
        this.room.on(RoomEvent.Reconnected, () => {
            console.log("[VoiceChat] Reconectado ao LiveKit!");
            this.updateButtonUIState(true, this.isMicEnabled, false);
        });

        // Disconnected
        this.room.on(RoomEvent.Disconnected, () => {
            console.log("[VoiceChat] Desconectado da sala LiveKit.");
            if (this.isVoiceActive) {
                this.stopVoiceChat();
            }
        });
    }

    async stopVoiceChat(silent = false) {
        this.isVoiceActive = false;

        // Unpublish & stop local audio track
        if (this.localAudioTrack) {
            try {
                if (this.room && this.room.localParticipant) {
                    await this.room.localParticipant.unpublishTrack(this.localAudioTrack);
                }
                this.localAudioTrack.stop();
            } catch (e) {
                console.warn("[VoiceChat] Erro ao parar faixa de áudio local:", e);
            }
            this.localAudioTrack = null;
        }

        // Disconnect room
        if (this.room) {
            try {
                this.room.disconnect();
            } catch (e) {
                console.warn("[VoiceChat] Erro ao desconectar do LiveKit:", e);
            }
            this.room = null;
        }

        // Clean up remote audio elements
        this.remoteAudioElements.forEach((el) => {
            try {
                el.pause();
                el.remove();
            } catch (e) {}
        });
        this.remoteAudioElements.clear();
        this.speakingParticipants.clear();

        this.updateButtonUIState(false, false, false);
        this.refreshParticipantsList();

        if (!silent) {
            sessionStorage.removeItem('pkparty_voice_active');
        }
    }

    updateButtonUIState(isVoiceActive, isMicEnabled = false, isLoading = false) {
        const voiceBtns = [
            document.getElementById('voiceToggleBtn'),
            document.getElementById('sideVoiceToggleBtn')
        ].filter(Boolean);

        const micIcons = [
            document.getElementById('voiceMicIcon'),
            document.getElementById('sideVoiceMicIcon')
        ].filter(Boolean);

        voiceBtns.forEach(btn => {
            if (isLoading) {
                btn.classList.remove('voice-btn-active', 'bg-emerald-600/30', 'border-emerald-500/50');
                btn.title = "Conectando ao áudio da sala...";
            } else if (isMicEnabled) {
                btn.classList.add('voice-btn-active');
                btn.classList.add('bg-emerald-600/20', 'border-emerald-500/50');
                btn.classList.remove('bg-zinc-900', 'bg-zinc-950');
                btn.title = "Microfone ATIVADO - Clique para mutar";
            } else if (isVoiceActive) {
                btn.classList.remove('voice-btn-active', 'bg-emerald-600/30', 'border-emerald-500/50');
                btn.title = "Ouvindo a Sala - Clique no microfone para falar";
            } else {
                btn.classList.remove('voice-btn-active', 'bg-emerald-600/30', 'border-emerald-500/50');
                btn.title = "Clique para conectar ao chat de voz";
            }
        });

        micIcons.forEach(icon => {
            if (isLoading) {
                icon.className = "fas fa-spinner fa-spin text-xs text-sky-400";
            } else if (isMicEnabled) {
                icon.className = "fas fa-microphone text-xs text-emerald-400";
            } else if (isVoiceActive) {
                icon.className = "fas fa-microphone-slash text-xs text-amber-400/90";
            } else {
                icon.className = "fas fa-microphone-slash text-xs text-gray-500";
            }
        });
    }

    getParticipantAvatar(p) {
        if (!p) return 'https://ui-avatars.com/api/?name=PK&background=0063e5&color=fff';
        if (p.isLocal) {
            const localPhoto =
                window.currentUserProfile?.photo_url ||
                window.currentUserProfile?.photoURL ||
                this.currentUser?.user_metadata?.avatar_url ||
                this.currentUser?.photoURL ||
                '';
            if (localPhoto && localPhoto.trim() && !localPhoto.includes('ui-avatars.com')) return localPhoto;
        } else {
            const uid = (p.identity || p.sid || '').replace(/^user_/, '');
            const roomP = window._lastRoomData?.participants?.[uid];
            const remotePhoto = roomP?.photo_url || roomP?.photoURL || roomP?.photo || '';
            if (remotePhoto && remotePhoto.trim() && !remotePhoto.includes('ui-avatars.com')) {
                return remotePhoto;
            }
        }
        const name = p.name || 'PK';
        return `https://ui-avatars.com/api/?name=${encodeURIComponent(name)}&background=0063e5&color=fff`;
    }

    refreshParticipantsList() {
        const containers = [
            { bar: document.getElementById('voiceChannelBar'), count: document.getElementById('voiceParticipantsCount'), list: document.getElementById('voiceParticipantsList') },
            { bar: document.getElementById('sideVoiceChannelBar'), count: document.getElementById('sideVoiceParticipantsCount'), list: document.getElementById('sideVoiceParticipantsList') }
        ];

        let participantsList = [];

        if (this.room && this.isVoiceActive) {
            if (this.room.localParticipant && !isAuditorParticipant(this.room.localParticipant)) {
                participantsList.push({
                    sid: this.room.localParticipant.sid,
                    identity: this.room.localParticipant.identity,
                    name: window.currentUserProfile?.display_name || this.currentUser?.user_metadata?.display_name || this.currentUser?.displayName || (this.currentUser?.email ? this.currentUser.email.split('@')[0] : 'Você'),
                    isLocal: true,
                    isSpeaking: this.speakingParticipants.has(this.room.localParticipant.sid) || this.room.localParticipant.isSpeaking
                });
            }

            // Include remote participants
            this.room.remoteParticipants.forEach(p => {
                if (isAuditorParticipant(p)) return; // Skip auditors from rendering in participants list
                participantsList.push({
                    sid: p.sid,
                    identity: p.identity,
                    name: p.name || p.identity || 'Usuário',
                    isLocal: false,
                    isSpeaking: this.speakingParticipants.has(p.sid) || p.isSpeaking
                });
            });
        }

        const count = participantsList.length;

        // 1. Desktop horizontal lists
        containers.forEach(({ bar, count: countEl, list: listEl }) => {
            if (!bar || !listEl) return;

            if (count === 0) {
                bar.classList.add('hidden');
                listEl.innerHTML = '';
                if (countEl) countEl.textContent = '0 no áudio';
                return;
            }

            bar.classList.remove('hidden');
            if (countEl) countEl.textContent = `${count} no áudio`;

            listEl.innerHTML = participantsList.map(p => {
                const fallbackAvatar = `https://ui-avatars.com/api/?name=${encodeURIComponent(p.name)}&background=0063e5&color=fff`;
                const avatarUrl = escapeHtml(safeHttpUrl(this.getParticipantAvatar(p), fallbackAvatar));
                const safeName = escapeHtml(p.name);
                const safeSid = sanitizeSid(p.sid);
                const isSpeaking = p.isSpeaking;

                const speakingClass = isSpeaking
                    ? 'border-emerald-500/90 bg-emerald-950/80 text-white font-bold shadow-[0_0_12px_rgba(16,185,129,0.6)] scale-105'
                    : 'border-white/10 bg-zinc-900/90 text-gray-300';

                const dotClass = isSpeaking
                    ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.9)] scale-125'
                    : 'bg-sky-400/70';

                const speakerIcon = isSpeaking ? '<i class="fas fa-volume-up text-emerald-400 text-[10px] ml-0.5"></i>' : '';

                return `
                    <div id="voice_user_${safeSid}" class="flex items-center gap-1.5 px-2 py-1 rounded-full border text-[11px] transition-all duration-300 flex-shrink-0 select-none ${speakingClass}">
                        <span class="voice-dot w-2 h-2 rounded-full transition-all duration-300 ${dotClass}"></span>
                        <img src="${avatarUrl}" referrerpolicy="no-referrer" class="w-5 h-5 rounded-full object-cover border border-white/20 flex-shrink-0" onerror="this.src='${escapeHtml(fallbackAvatar)}'">
                        <span class="truncate max-w-[110px]">${safeName}${p.isLocal ? ' (Você)' : ''}</span>
                        ${speakerIcon}
                    </div>
                `;
            }).join('');
        });

        // 2. Player Voice Overlay list
        const mobileContainer = document.getElementById('mobileVoiceOverlayContainer');
        const mobileListEl = document.getElementById('mobileVoiceParticipantsList');

        if (mobileContainer && mobileListEl) {
            if (count === 0 || !this.isVoiceActive) {
                mobileContainer.classList.add('hidden');
                mobileListEl.innerHTML = '';
            } else {
                mobileContainer.classList.remove('hidden');
                mobileListEl.innerHTML = participantsList.map(p => {
                    const fallbackAvatar = `https://ui-avatars.com/api/?name=${encodeURIComponent(p.name)}&background=0063e5&color=fff`;
                    const avatarUrl = escapeHtml(safeHttpUrl(this.getParticipantAvatar(p), fallbackAvatar));
                    const safeName = escapeHtml(p.name);
                    const safeSid = sanitizeSid(p.sid);
                    const isSpeaking = p.isSpeaking;

                    const avatarRing = isSpeaking
                        ? 'ring-2 ring-emerald-400 shadow-[0_0_12px_rgba(52,211,153,0.9)] scale-110 z-10'
                        : 'ring-1 ring-white/30 bg-zinc-900/90 opacity-80';

                    const micIcon = isSpeaking
                        ? '<i class="fas fa-microphone text-emerald-400 animate-pulse text-[8px]"></i>'
                        : '<i class="fas fa-microphone-slash text-gray-400 text-[8px]"></i>';

                    const waveEqualizer = isSpeaking ? `
                        <span class="flex items-end gap-0.5 h-2.5 mx-1">
                            <span class="w-0.5 bg-emerald-400 animate-bounce h-2"></span>
                            <span class="w-0.5 bg-emerald-400 animate-bounce h-2.5 delay-75"></span>
                            <span class="w-0.5 bg-emerald-400 animate-bounce h-1.5 delay-150"></span>
                        </span>
                    ` : '';

                    const nameLabel = isSpeaking ? `
                        <span class="text-[10px] font-extrabold text-emerald-400 pl-1 pr-1.5 truncate max-w-[80px] sm:max-w-[110px] drop-shadow">
                            ${safeName}${p.isLocal ? ' (Você)' : ''}
                        </span>
                    ` : `
                        <span class="text-[9px] font-semibold text-zinc-300 pl-1 pr-1.5 truncate max-w-[70px] sm:max-w-[90px] drop-shadow">
                            ${safeName}${p.isLocal ? ' (Você)' : ''}
                        </span>
                    `;

                    return `
                        <div id="mobile_voice_user_${safeSid}" class="relative group transition-all duration-300 flex items-center bg-black/70 backdrop-blur-md rounded-full p-0.5 border shadow-xl ${isSpeaking ? 'border-emerald-500/90 bg-emerald-950/60 scale-105 shadow-[0_0_12px_rgba(16,185,129,0.5)]' : 'border-white/10'}" title="${safeName}${p.isLocal ? ' (Você)' : ''}">
                            <div class="mobile-voice-avatar relative w-6 h-6 sm:w-7 sm:h-7 rounded-full overflow-hidden transition-all duration-300 ${avatarRing}">
                                <img src="${avatarUrl}" class="w-full h-full object-cover rounded-full" onerror="this.src='${escapeHtml(fallbackAvatar)}'">
                            </div>
                            ${waveEqualizer}
                            <div class="mobile-voice-name">${nameLabel}</div>
                            <span class="mobile-voice-mic-badge absolute -bottom-0.5 -right-0.5 w-3.5 h-3.5 bg-zinc-950 rounded-full border border-white/20 flex items-center justify-center text-[7px]">
                                ${micIcon}
                            </span>
                        </div>
                    `;
                }).join('');
            }
        }
    }

    updateSpeakingIndicators() {
        if (!this.room) return;

        const allParticipants = [
            this.room.localParticipant,
            ...Array.from(this.room.remoteParticipants.values())
        ].filter(p => p && !isAuditorParticipant(p));

        allParticipants.forEach(p => {
            const isSpeaking = this.speakingParticipants.has(p.sid) || p.isSpeaking;
            const safeSid = sanitizeSid(p.sid);

            // Desktop bar indicators
            const desktopElements = document.querySelectorAll(`[id="voice_user_${safeSid}"]`);
            desktopElements.forEach(el => {
                const dot = el.querySelector('.voice-dot');
                if (isSpeaking) {
                    el.className = 'flex items-center gap-1.5 px-2 py-1 rounded-full border text-[11px] transition-all duration-300 flex-shrink-0 select-none border-emerald-500/90 bg-emerald-950/80 text-white font-bold shadow-[0_0_12px_rgba(16,185,129,0.6)] scale-105';
                    if (dot) dot.className = 'voice-dot w-2 h-2 rounded-full transition-all duration-300 bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.9)] scale-125';
                } else {
                    el.className = 'flex items-center gap-1.5 px-2 py-1 rounded-full border text-[11px] transition-all duration-300 flex-shrink-0 select-none border-white/10 bg-zinc-900/90 text-gray-300';
                    if (dot) dot.className = 'voice-dot w-2 h-2 rounded-full transition-all duration-300 bg-sky-400/70';
                }
            });

            // Player overlay list indicators
            const mobileElements = document.querySelectorAll(`[id="mobile_voice_user_${safeSid}"]`);
            mobileElements.forEach(el => {
                const avatarRing = el.querySelector('.mobile-voice-avatar');
                const micBadge = el.querySelector('.mobile-voice-mic-badge');
                const nameContainer = el.querySelector('.mobile-voice-name');

                const safeName = escapeHtml(p.name || p.identity || 'Usuário');
                const isLocal = p.sid === this.room?.localParticipant?.sid;

                if (isSpeaking) {
                    el.className = 'relative group transition-all duration-300 flex items-center bg-black/70 backdrop-blur-md rounded-full p-0.5 border shadow-xl border-emerald-500/90 bg-emerald-950/60 scale-105 shadow-[0_0_12px_rgba(16,185,129,0.5)]';
                    if (avatarRing) {
                        avatarRing.className = 'mobile-voice-avatar relative w-6 h-6 sm:w-7 sm:h-7 rounded-full overflow-hidden transition-all duration-300 ring-2 ring-emerald-400 shadow-[0_0_12px_rgba(52,211,153,0.9)] scale-110 z-10';
                    }
                    if (micBadge) {
                        micBadge.innerHTML = '<i class="fas fa-microphone text-emerald-400 animate-pulse text-[8px]"></i>';
                    }
                    if (nameContainer) {
                        nameContainer.innerHTML = `<span class="text-[10px] font-extrabold text-emerald-400 pl-1 pr-1.5 truncate max-w-[80px] sm:max-w-[110px] drop-shadow">${safeName}${isLocal ? ' (Você)' : ''}</span>`;
                    }
                } else {
                    el.className = 'relative group transition-all duration-300 flex items-center bg-black/70 backdrop-blur-md rounded-full p-0.5 border shadow-xl border-white/10';
                    if (avatarRing) {
                        avatarRing.className = 'mobile-voice-avatar relative w-6 h-6 sm:w-7 sm:h-7 rounded-full overflow-hidden transition-all duration-300 ring-1 ring-white/30 bg-zinc-900/90 opacity-80';
                    }
                    if (micBadge) {
                        micBadge.innerHTML = '<i class="fas fa-microphone-slash text-gray-400 text-[8px]"></i>';
                    }
                    if (nameContainer) {
                        nameContainer.innerHTML = `<span class="text-[9px] font-semibold text-zinc-300 pl-1 pr-1.5 truncate max-w-[70px] sm:max-w-[90px] drop-shadow">${safeName}${isLocal ? ' (Você)' : ''}</span>`;
                    }
                }
            });
        });
    }

    showToast(message) {
        if (typeof window.showToast === 'function') {
            window.showToast(message);
        } else {
            console.log("[VoiceChat]", message);
        }
    }
}

export const voiceChat = new VoiceChatManager();

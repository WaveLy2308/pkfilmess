let playerLoadSeq = 0;
let activeHls = null;
let activeMpegts = null;
let activeStallTimer = null;
let activeWaitingTimer = null;

let HlsModulePromise = null;
let MpegtsModulePromise = null;

async function getHlsClass() {
    if (!HlsModulePromise) {
        HlsModulePromise = import('hls.js')
            .then((mod) => mod?.default || mod)
            .catch(() => null);
    }
    return HlsModulePromise;
}

async function getMpegtsLib() {
    if (!MpegtsModulePromise) {
        MpegtsModulePromise = import('mpegts.js')
            .then((mod) => mod?.default || mod)
            .catch(() => null);
    }
    return MpegtsModulePromise;
}

function clearStallTimer() {
    if (activeStallTimer) {
        clearTimeout(activeStallTimer);
        activeStallTimer = null;
    }
    if (activeWaitingTimer) {
        clearTimeout(activeWaitingTimer);
        activeWaitingTimer = null;
    }
}

function removeAutoplayPrompts() {
    const unmuteBtn = document.getElementById('pkPlayerUnmuteBtn');
    if (unmuteBtn) unmuteBtn.remove();
    const playOverlay = document.getElementById('pkPlayerBlockedOverlay');
    if (playOverlay) playOverlay.remove();
}

export function destroyExtraPlayers() {
    clearStallTimer();
    removeAutoplayPrompts();
    if (activeHls) {
        try { activeHls.destroy(); } catch (_) {}
        activeHls = null;
    }
    if (activeMpegts) {
        const player = activeMpegts;
        activeMpegts = null;
        try {
            if (typeof player._disableStatisticsReporter === 'function') {
                player._disableStatisticsReporter();
            }
        } catch (_) {}
        try { player.pause?.(); } catch (_) {}
        try { player.unload?.(); } catch (_) {}
        try { player.detachMediaElement?.(); } catch (_) {}
        try { player.destroy?.(); } catch (_) {}
    }
}

export function normalizeMediaUrl(input) {
    let s = String(input || '')
        .replace(/[\u200B-\u200D\uFEFF]/g, '')
        .trim()
        .replace(/&amp;/gi, '&');
    if (!s) return '';

    const iframeMatch = s.match(/<iframe[^>]+src=["']([^"']+)["']/i);
    if (iframeMatch?.[1]) {
        s = iframeMatch[1].trim();
    }
    s = s.replace(/<[^>]*>/g, '').trim();

    if (/https?%3A%2F%2F/i.test(s)) {
        try { s = decodeURIComponent(s); } catch (_) {}
    }
    s = s.replace(/%20(?=https?:\/\/)/gi, ' ');
    if (s.startsWith('//') && s.length > 2) {
        s = `https:${s}`;
    }

    if (
        s.startsWith('/api/stream-video') ||
        s.startsWith('/api/media/stream') ||
        s.startsWith('/api/play/') ||
        s.startsWith('/play/')
    ) {
        return s.replace(/(?:%22|%27|%20|%0A|%0D|["',;\s])+$/gi, '').trim();
    }

    const vodMatch = s.match(
        /https?:\/\/(?:awnagk\.gviudclrb\.com|fcoidok\.cisantkdh\.com)(?::\d+)?\/vod\/[a-z0-9_-]+_media\.(?:mp4|m3u8|webm|mov|m4v|ts|flv|mkv)(?:[?#][^\s"'<>\\]*?(?=(?:https?:\/\/)|[\s"'<>\\]|$))?/i
    );
    if (vodMatch?.[0]) {
        s = vodMatch[0];
    } else {
        const allUrls = s.match(/https?:\/\/[^\s"'<>\\]+?(?=(?:https?:\/\/)|[\s"'<>\\]|$)/gi) || [];
        if (allUrls.length > 0) {
            const mediaExtUrl = allUrls.find((u) => /\.(?:mp4|m3u8|webm|mov|m4v|ts|flv|mkv)(?:[?#]|$)/i.test(u));
            s = mediaExtUrl || allUrls[0];
        } else if (/^(?:awnagk\.gviudclrb\.com|fcoidok\.cisantkdh\.com)(?::\d+)?\//i.test(s)) {
            s = `http://${s}`;
        } else if (/^\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\//.test(s)) {
            s = `http://${s}`;
        } else if (/^[a-z0-9.-]+\.[a-z]{2,}:\d+\//i.test(s)) {
            s = `http://${s}`;
        } else if (/^[a-z0-9.-]+\.[a-z]{2,}(?::\d+)?\/.+\.(?:mp4|m3u8|webm|mov|m4v|ts|flv|mkv)(?:[?#].*)?$/i.test(s)) {
            s = `https://${s}`;
        } else {
            return '';
        }
    }

    s = s.replace(/(?:%22|%27|%20|%0A|%0D|["',;\s])+$/gi, '').trim();
    s = s.replace(/^(http:\/\/[^/:]+):80(?=\/|$)/i, '$1');
    s = s.replace(/^(https:\/\/[^/:]+):443(?=\/|$)/i, '$1');

    if (/^https?:\/\/awnagk\.gviudclrb\.com(?::\d+)?\b/i.test(s)) {
        s = s.replace(/^https?:\/\/awnagk\.gviudclrb\.com(?::\d+)?/i, 'http://awnagk.gviudclrb.com');
    }

    try {
        const parsed = new URL(s);
        if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname || parsed.hostname.startsWith('.')) {
            return '';
        }
        return parsed.href;
    } catch (_) {
        return '';
    }
}

function isManagedMediaProxyUrl(urlStr) {
    const s = String(urlStr || '');
    return s.includes('/api/stream-video') || s.includes('/api/media/stream');
}

const DIRECT_HOST_PENALTY_TTL_MS = 5 * 60 * 1000;

function isDirectHostPenalized(urlStr) {
    if (!urlStr || isManagedMediaProxyUrl(urlStr)) return false;
    try {
        const host = new URL(urlStr).hostname.toLowerCase();
        if (!host) return false;
        const raw = sessionStorage.getItem(`pk_direct_penalty:${host}`);
        if (!raw) return false;
        if (Number(raw) > Date.now()) return true;
        sessionStorage.removeItem(`pk_direct_penalty:${host}`);
    } catch (_) {}
    return false;
}

function markDirectHostPenalized(urlStr) {
    if (!urlStr || isManagedMediaProxyUrl(urlStr)) return;
    try {
        const host = new URL(urlStr).hostname.toLowerCase();
        if (!host) return;
        sessionStorage.setItem(`pk_direct_penalty:${host}`, String(Date.now() + DIRECT_HOST_PENALTY_TTL_MS));
    } catch (_) {}
}

function isPrivateIptvUrlClient(_urlStr) {
    return false;
}

function getProxyStreamUrl(rawUrl, cacheBust = false) {
    const clean = String(rawUrl || '').trim();
    if (!clean) return '';
    const isPriv = isPrivateIptvUrlClient(clean);
    const bustToken = cacheBust === true ? `${Date.now()}` : cacheBust ? `${Date.now()}_${cacheBust}` : '';
    if (isManagedMediaProxyUrl(clean)) {
        let stripped = clean.replace(/[&?]_r=[^&]+/g, '');
        if (isPriv && !/[?&]private=1(?:&|$)/.test(stripped)) {
            stripped += (stripped.includes('?') ? '&' : '?') + 'private=1';
        }
        if (!bustToken) return stripped;
        return stripped + (stripped.includes('?') ? '&' : '?') + `_r=${bustToken}`;
    }
    const base = `/api/stream-video?url=${encodeURIComponent(clean)}${isPriv ? '&private=1' : ''}`;
    return bustToken ? `${base}&_r=${bustToken}` : base;
}

const signedMediaUrlCache = new Map();

async function resolveSignedMediaUrl(rawUrl, roomId = '', timeoutMs = 800) {
    const clean = String(rawUrl || '').trim();
    if (!clean || isManagedMediaProxyUrl(clean)) return clean;
    const cacheKey = `${clean}|${roomId || ''}`;
    const cached = signedMediaUrlCache.get(cacheKey);
    if (cached && cached.expMs > Date.now() + 30_000) {
        return cached.url;
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
        const headers = { 'Content-Type': 'application/json' };
        try {
            const rawAuth = localStorage.getItem('pkfilmes_supabase_auth');
            const parsed = rawAuth ? JSON.parse(rawAuth) : null;
            const tok = parsed?.currentSession?.access_token || parsed?.access_token;
            if (tok) headers['Authorization'] = `Bearer ${tok}`;
        } catch (_) {}
        const res = await fetch('/api/media-token', {
            method: 'POST',
            headers,
            body: JSON.stringify({
                url: clean,
                ...(roomId ? { roomId } : {}),
                ...(isPrivateIptvUrlClient(clean) ? { private: true } : {})
            }),
            signal: ctrl.signal
        });
        if (!res.ok) return '';
        const data = await res.json();
        if (data?.ok && data?.url) {
            signedMediaUrlCache.set(cacheKey, {
                url: data.url,
                expMs: (Number(data.exp || 0) * 1000) || (Date.now() + 3600_000)
            });
            return data.url;
        }
    } catch (_) {
    } finally {
        clearTimeout(timer);
    }
    return '';
}

function getDirectHttpsFallbackUrl(cleanUrl) {
    if (!cleanUrl || cleanUrl.includes('/api/stream-video')) return '';
    if (/awnagk\.gviudclrb\.com/i.test(cleanUrl)) return '';
    if (/^https?:\/\/(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?(?:\/|$)/i.test(cleanUrl)) return '';
    try {
        const parsed = new URL(cleanUrl);
        if (parsed.protocol === 'https:') {
            return parsed.port && parsed.port !== '443' ? '' : parsed.toString();
        }
        if (parsed.protocol === 'http:') {
            if (parsed.port && parsed.port !== '80') return '';
            return cleanUrl
                .replace(/^http:\/\//i, 'https://')
                .replace(/^(https:\/\/[^/:]+):80(?=\/|$)/i, '$1');
        }
    } catch (_) {}
    return '';
}

function getAlternateVodMirrorUrl(cleanUrl) {
    try {
        const parsed = new URL(cleanUrl);
        if (!/^\/vod\/[^/?#]+_media\.(?:mp4|webm|mov|m4v|ts|m3u8|flv|mkv)$/i.test(parsed.pathname)) {
            return '';
        }
        if (/awnagk\.gviudclrb\.com/i.test(parsed.hostname)) {
            return `https://fcoidok.cisantkdh.com${parsed.pathname}${parsed.search}`;
        }
        if (/fcoidok\.cisantkdh\.com/i.test(parsed.hostname)) {
            return `http://awnagk.gviudclrb.com${parsed.pathname}${parsed.search}`;
        }
    } catch (_) {}
    return '';
}

function getCrossHostHttpsFallbackUrl(cleanUrl) {
    try {
        const parsed = new URL(cleanUrl);
        if (
            /awnagk\.gviudclrb\.com/i.test(parsed.hostname) &&
            /^\/vod\/[^/?#]+_media\.(?:mp4|webm|mov|m4v)$/i.test(parsed.pathname)
        ) {
            return `https://fcoidok.cisantkdh.com${parsed.pathname}${parsed.search}`;
        }
    } catch (_) {}
    return '';
}

function isLikelyIptvVodUrl(cleanUrl) {
    const s = String(cleanUrl || '');
    if (/^https:\/\/[^/]*redemuvi/i.test(s)) return false;
    return /\.mkv(\?|#|$)/i.test(s);
}

function getPreferredDirectHttpsUrl(cleanUrl) {
    if (!cleanUrl || cleanUrl.includes('/api/stream-video')) return '';
    if (/redetoons\.?|redetoon/i.test(cleanUrl)) return '';
    if (/\.(?:m3u8|ts|flv|mkv)(\?|#|$)/i.test(cleanUrl)) return '';
    if (/^\/(?:api\/)?play\//i.test(cleanUrl)) return cleanUrl;
    const crossHost = getCrossHostHttpsFallbackUrl(cleanUrl);
    if (crossHost) return crossHost;
    try {
        const parsed = new URL(cleanUrl);
        // Never attempt direct HTTPS on plain HTTP IPTV links (most IPTV panels don't support CORS/TLS on port 443)
        if (parsed.protocol === 'http:') return '';
        if (isLikelyIptvVodUrl(cleanUrl)) return '';
    } catch (_) {
        return '';
    }
    return getDirectHttpsFallbackUrl(cleanUrl);
}

function shouldPreferProxy(cleanUrl) {
    if (!cleanUrl) return false;
    if (cleanUrl.includes('/api/stream-video')) return true;
    if (/^\/(?:api\/)?play\//i.test(cleanUrl)) return false;
    if (/^https:\/\/[^/]+\/.*\.mp4(?:\?|$)/i.test(cleanUrl) && !isLikelyIptvVodUrl(cleanUrl)) return false;
    // Use server proxy first when the stream is http:// (IPTV), requires Referer/CORS rewriting, TS/HLS/MKV handling,
    // raw IP/port bridging, or has no verified direct HTTPS endpoint.
    if (!getPreferredDirectHttpsUrl(cleanUrl)) return true;
    return false;
}

function buildSourceCandidates(cleanUrl) {
    const list = [];
    const pushUnique = (u) => {
        if (u && !list.includes(u)) list.push(u);
    };

    const isHttpsPage = typeof window !== 'undefined' && window.location.protocol === 'https:';
    const isAwnagk = /awnagk\.gviudclrb\.com/i.test(cleanUrl);
    const proxyUrl = getProxyStreamUrl(cleanUrl, false);
    const proxyRetry1 = getProxyStreamUrl(cleanUrl, 1);
    const directHttpsUrl = getDirectHttpsFallbackUrl(cleanUrl);
    const crossHostHttpsUrl = getCrossHostHttpsFallbackUrl(cleanUrl);
    const alternateVodMirror = getAlternateVodMirrorUrl(cleanUrl);
    const directHttpsPreferred = getPreferredDirectHttpsUrl(cleanUrl);

    if (shouldPreferProxy(cleanUrl) || isDirectHostPenalized(directHttpsPreferred)) {
        pushUnique(proxyUrl);
        if (alternateVodMirror) {
            pushUnique(getProxyStreamUrl(alternateVodMirror, false));
        }
        if (crossHostHttpsUrl) {
            pushUnique(crossHostHttpsUrl);
        }
        pushUnique(proxyRetry1);
        if (directHttpsUrl) {
            pushUnique(directHttpsUrl);
        }
        if (!isHttpsPage && !isAwnagk) {
            pushUnique(cleanUrl);
        }
    } else {
        pushUnique(directHttpsPreferred);
        if (alternateVodMirror && !isAwnagk) {
            // When fcoidok direct HTTPS fails or stalls, try the alternate CacheFly CDN (awnagk) via proxy first
            pushUnique(getProxyStreamUrl(alternateVodMirror, false));
        }
        pushUnique(proxyUrl);
        if (directHttpsUrl) {
            pushUnique(directHttpsUrl);
        }
        if (crossHostHttpsUrl) {
            pushUnique(crossHostHttpsUrl);
        }
        pushUnique(proxyRetry1);
    }

    return list;
}

async function probeStreamKind(probeUrl, timeoutMs = 4500) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const target = probeUrl.includes('/api/stream-video') && !probeUrl.includes('_r=')
            ? getProxyStreamUrl(probeUrl, 'probe')
            : probeUrl;
        let res = await fetch(target, {
            method: 'GET',
            cache: 'no-store',
            headers: { Range: 'bytes=0-31' },
            signal: controller.signal
        });
        if (res.status === 416 || res.status === 501 || res.status >= 500) {
            try { await res.body?.cancel?.(); } catch (_) {}
            if (res.status >= 500) {
                await new Promise((r) => setTimeout(r, 320));
            }
            const retryTarget = probeUrl.includes('/api/stream-video')
                ? getProxyStreamUrl(probeUrl, 'probe2')
                : probeUrl;
            res = await fetch(retryTarget, {
                method: 'GET',
                cache: 'no-store',
                signal: controller.signal
            });
        }
        if (!res.ok) {
            try { await res.body?.cancel?.(); } catch (_) {}
            return 'error';
        }
        const ct = (res.headers.get('content-type') || '').toLowerCase();
        if (ct.includes('text/html') && !/\.m3u8(\?|#|$)/i.test(probeUrl)) {
            try { await res.body?.cancel?.(); } catch (_) {}
            return 'error';
        }
        let buf = new Uint8Array(0);
        if (res.body && typeof res.body.getReader === 'function') {
            const reader = res.body.getReader();
            try {
                const { value } = await reader.read();
                if (value && value.byteLength > 0) {
                    buf = value.subarray(0, Math.min(value.byteLength, 256));
                }
            } finally {
                reader.cancel().catch(() => {});
            }
        } else {
            buf = new Uint8Array(await res.arrayBuffer());
        }
        if (buf.length >= 1 && buf[0] === 0x47) return 'mpegts';
        if (buf.length >= 3 && buf[0] === 0x46 && buf[1] === 0x4c && buf[2] === 0x56) return 'flv';
        if (
            buf.length >= 7 &&
            buf[0] === 0x23 &&
            buf[1] === 0x45 &&
            buf[2] === 0x58 &&
            buf[3] === 0x54 &&
            buf[4] === 0x4d &&
            buf[5] === 0x33 &&
            buf[6] === 0x55
        ) {
            return 'hls';
        }
        if (ct.includes('mp2t')) return 'mpegts';
        if (ct.includes('x-flv')) return 'flv';
        if (ct.includes('mpegurl') || ct.includes('m3u8')) return 'hls';
        return 'native';
    } catch (_) {
        return 'error';
    } finally {
        clearTimeout(timer);
    }
}

function showUnmutePill(videoEl) {
    const existing = document.getElementById('pkPlayerUnmuteBtn');
    if (existing) existing.remove();
    const host = videoEl?.parentElement || document.getElementById('playerViewport');
    if (!host) return;
    const btn = document.createElement('button');
    btn.id = 'pkPlayerUnmuteBtn';
    btn.type = 'button';
    btn.innerHTML = '<i class="fas fa-volume-mute"></i> <span>Toque para ativar o som</span>';
    btn.style.cssText =
        'position:absolute;top:76px;right:20px;z-index:25;display:inline-flex;align-items:center;gap:8px;padding:10px 16px;border-radius:9999px;background:rgba(229,9,20,0.94);color:#fff;font-size:13px;font-weight:700;border:1px solid rgba(255,255,255,0.28);cursor:pointer;box-shadow:0 10px 28px rgba(0,0,0,0.65);';
    btn.onclick = (e) => {
        e.stopPropagation();
        try {
            videoEl.muted = false;
            if (videoEl.volume === 0) videoEl.volume = 1;
            const muteBtn = document.getElementById('muteBtn');
            if (muteBtn) muteBtn.innerHTML = '<i class="fas fa-volume-up"></i>';
            const volSlider = document.getElementById('volumeSlider');
            if (volSlider) volSlider.value = videoEl.volume;
            if (videoEl.paused) videoEl.play().catch(() => {});
        } catch (_) {}
        btn.remove();
    };
    host.appendChild(btn);
}

function showTapToPlayOverlay(videoEl, onPlaySuccess) {
    const existing = document.getElementById('pkPlayerBlockedOverlay');
    if (existing) existing.remove();
    const host = videoEl?.parentElement || document.getElementById('playerViewport');
    if (!host) return;
    const btn = document.createElement('button');
    btn.id = 'pkPlayerBlockedOverlay';
    btn.type = 'button';
    btn.innerHTML = '<i class="fas fa-play" style="font-size:20px;margin-left:3px;"></i>';
    btn.title = 'Clique para reproduzir';
    btn.style.cssText =
        'position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);z-index:24;width:72px;height:72px;border-radius:9999px;background:rgba(229,9,20,0.92);color:#fff;border:2px solid rgba(255,255,255,0.4);display:flex;align-items:center;justify-content:center;cursor:pointer;box-shadow:0 16px 40px rgba(0,0,0,0.75);';
    btn.onclick = async (e) => {
        e.stopPropagation();
        try {
            videoEl.muted = false;
            await videoEl.play();
            btn.remove();
            if (typeof onPlaySuccess === 'function') onPlaySuccess();
        } catch (_) {
            try {
                videoEl.muted = true;
                await videoEl.play();
                btn.remove();
                showUnmutePill(videoEl);
                if (typeof onPlaySuccess === 'function') onPlaySuccess();
            } catch (_) {}
        }
    };
    host.appendChild(btn);
}

function hideFallbackNotice() {
    const fb = document.getElementById('fallbackPlayer');
    if (fb) fb.style.display = 'none';
}

function showFallbackNotice(message, onRetry) {
    const fb = document.getElementById('fallbackPlayer');
    if (!fb) return;
    const h3 = fb.querySelector('h3');
    const p = fb.querySelector('p');
    const btn = document.getElementById('fallbackLinkBtn');
    if (h3) h3.textContent = 'Vídeo Indisponível';
    if (p) p.textContent = message || 'Não foi possível reproduzir este título no momento.';
    if (btn) {
        btn.textContent = 'Tentar novamente';
        btn.style.display = typeof onRetry === 'function' ? 'inline-flex' : 'none';
        btn.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            hideFallbackNotice();
            if (typeof onRetry === 'function') onRetry();
        };
    }
    fb.style.zIndex = '15';
    fb.style.top = '76px';
    fb.style.bottom = '76px';
    fb.style.background = 'rgba(0, 0, 0, 0.92)';
    fb.style.display = 'flex';
}

async function diagnoseStreamFailure(cleanUrl, mediaError = null) {
    if (!cleanUrl) {
        return { ok: false, message: 'Este título está sem link de vídeo disponível no catálogo.' };
    }
    if (/\.ts(\?|#|$)/i.test(cleanUrl)) {
        const mpegts = await getMpegtsLib();
        if (!mpegts?.isSupported?.()) {
            return { ok: false, message: 'Este vídeo está em formato .TS incompatível com este navegador.' };
        }
    }
    const errCode = Number(mediaError?.code || 0);
    const probeList = [getProxyStreamUrl(cleanUrl, 'diag1')];
    const altMirror = getAlternateVodMirrorUrl(cleanUrl);
    if (altMirror) probeList.push(getProxyStreamUrl(altMirror, 'diag_alt'));

    let lastStatus = 0;
    let sawHtml = false;
    for (const diagUrl of probeList) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 7000);
        try {
            let res = await fetch(diagUrl, {
                method: 'GET',
                cache: 'no-store',
                headers: { Range: 'bytes=0-63' },
                signal: controller.signal
            });
            if (res.status === 416 || res.status === 501 || res.status === 404 || res.status >= 500) {
                try { await res.body?.cancel?.(); } catch (_) {}
                if (res.status >= 500) {
                    await new Promise((r) => setTimeout(r, 450));
                }
                const cleanOrigForRetry = diagUrl === probeList[1] && altMirror ? altMirror : cleanUrl;
                res = await fetch(getProxyStreamUrl(cleanOrigForRetry, 'diag2'), {
                    method: 'GET',
                    cache: 'no-store',
                    signal: controller.signal
                });
                if (res.status === 416 || res.status === 501 || res.status === 404) {
                    try { await res.body?.cancel?.(); } catch (_) {}
                    res = await fetch(getProxyStreamUrl(cleanOrigForRetry, 'diag3'), {
                        method: 'HEAD',
                        cache: 'no-store',
                        signal: controller.signal
                    });
                }
            }
            const ctype = (res.headers.get('content-type') || '').toLowerCase();
            if (res.ok && !ctype.includes('text/html')) {
                let detectedKind = 'native';
                if (ctype.includes('mp2t')) detectedKind = 'mpegts';
                else if (ctype.includes('x-flv')) detectedKind = 'flv';
                else if (ctype.includes('mpegurl') || ctype.includes('m3u8')) detectedKind = 'hls';
                if (res.body && typeof res.body.getReader === 'function') {
                    const reader = res.body.getReader();
                    try {
                        const { value } = await reader.read();
                        if (value && value.byteLength > 0) {
                            if (value[0] === 0x47) detectedKind = 'mpegts';
                            else if (value.byteLength >= 3 && value[0] === 0x46 && value[1] === 0x4c && value[2] === 0x56) detectedKind = 'flv';
                            else if (
                                value.byteLength >= 7 &&
                                value[0] === 0x23 &&
                                value[1] === 0x45 &&
                                value[2] === 0x58 &&
                                value[3] === 0x54 &&
                                value[4] === 0x4d &&
                                value[5] === 0x33 &&
                                value[6] === 0x55
                            ) {
                                detectedKind = 'hls';
                            }
                        }
                    } catch (_) {
                    } finally {
                        reader.cancel().catch(() => {});
                    }
                } else {
                    try { await res.body?.cancel?.(); } catch (_) {}
                }
                const recoveredBase = diagUrl === probeList[1] && altMirror ? altMirror : cleanUrl;
                return {
                    ok: true,
                    kind: detectedKind,
                    url: getProxyStreamUrl(recoveredBase, 'rec'),
                    message: ''
                };
            }
            lastStatus = res.status;
            if (ctype.includes('text/html')) sawHtml = true;
            try { await res.body?.cancel?.(); } catch (_) {}
        } catch (_) {
            // keep checking mirror or error code fallback
        } finally {
            clearTimeout(timer);
        }
    }

    if (sawHtml || lastStatus === 403 || lastStatus >= 500) {
        try {
            const resolveRes = await fetch(`/api/stream-video?mode=resolve&url=${encodeURIComponent(cleanUrl)}`, { cache: 'no-store' });
            if (resolveRes.ok) {
                const resolveData = await resolveRes.json();
                if (resolveData?.redirected && resolveData?.httpsUrl) {
                    const resolvedKind = /\.m3u8(\?|#|$)/i.test(resolveData.httpsUrl) ? 'hls' : 'native';
                    return { ok: true, kind: resolvedKind, url: resolveData.httpsUrl, message: '' };
                }
            }
        } catch (_) {}
    }

    if (sawHtml || lastStatus === 403 || lastStatus === 401 || /redetoons\.?|redetoon/i.test(cleanUrl)) {
        return {
            ok: false,
            message: 'O servidor externo deste vídeo bloqueou ou removeu o acesso no momento. Tente outro título!'
        };
    }
    if (lastStatus >= 500 || lastStatus === 404 || lastStatus === 410) {
        return {
            ok: false,
            message: `Este vídeo está temporariamente fora do ar no servidor (${lastStatus}). Tente outro título!`
        };
    }
    if (errCode === 3) {
        return { ok: false, message: 'Erro ao decodificar este vídeo no navegador. Tente outro título!' };
    }
    if (errCode === 4) {
        return { ok: false, message: 'Formato de vídeo não suportado ou link indisponível neste navegador.' };
    }
    return {
        ok: false,
        message: 'Não foi possível reproduzir este vídeo no momento. Tente novamente ou escolha outro título!'
    };
}

export function attachResilientPlayerVideo(videoEl, rawStreamUrl, ui = {}) {
    const seq = ++playerLoadSeq;
    destroyExtraPlayers();
    hideFallbackNotice();

    const { bufferingSpinner, playPauseBtn, showToast } = ui;
    const hideSpinner = () => {
        if (bufferingSpinner) bufferingSpinner.style.display = 'none';
    };
    const showSpinner = () => {
        if (bufferingSpinner) bufferingSpinner.style.display = 'block';
    };
    const setPlayIcon = () => {
        if (playPauseBtn) playPauseBtn.innerHTML = '<i class="fas fa-play"></i>';
    };
    const setPauseIcon = () => {
        if (playPauseBtn) playPauseBtn.innerHTML = '<i class="fas fa-pause"></i>';
    };

    const cleanUrl = normalizeMediaUrl(rawStreamUrl);
    if (!videoEl || !cleanUrl) {
        hideSpinner();
        setPlayIcon();
        const msg = 'Link de vídeo indisponível neste título do catálogo.';
        if (typeof showToast === 'function') showToast(msg);
        showFallbackNotice(msg, null);
        return;
    }

    // Apply cross-device <video> attributes for PC, Mobile (iOS/Android), and Smart TVs
    try {
        videoEl.setAttribute('playsinline', '');
        videoEl.setAttribute('webkit-playsinline', '');
        videoEl.setAttribute('x5-playsinline', '');
        videoEl.removeAttribute('referrerpolicy');
        videoEl.setAttribute('preload', 'auto');
        videoEl.setAttribute('controlslist', 'nodownload');
        videoEl.removeAttribute('crossorigin');
    } catch (_) {}

    const candidates = buildSourceCandidates(cleanUrl);
    if (Array.isArray(ui?.extraCandidates) && ui.extraCandidates.length > 0) {
        let insertIdx = Math.min(1, candidates.length);
        ui.extraCandidates.forEach((extra) => {
            const normExtra = normalizeMediaUrl(extra);
            if (normExtra && !candidates.includes(normExtra)) {
                candidates.splice(insertIdx, 0, normExtra);
                insertIdx += 1;
            }
        });
    }
    const directHttpsFallback = getDirectHttpsFallbackUrl(cleanUrl);
    const alternateVodMirror = getAlternateVodMirrorUrl(cleanUrl);
    const directStreamFallback = directHttpsFallback || getCrossHostHttpsFallbackUrl(cleanUrl);
    let candidateIdx = 0;
    const probedUrls = new Set();
    let currentNativeSrc = '';
    let advancingCandidate = false;
    let resumeTimeSec = 0;
    let autoRecoveredOnce = false;

    const getBufferedEnd = (v) => {
        try {
            if (v && v.buffered && v.buffered.length > 0) {
                return v.buffered.end(v.buffered.length - 1);
            }
        } catch (_) {}
        return 0;
    };

    const syncMuteUi = (muted) => {
        try {
            const muteBtn = document.getElementById('muteBtn');
            if (muteBtn) {
                muteBtn.innerHTML = muted
                    ? '<i class="fas fa-volume-mute"></i>'
                    : '<i class="fas fa-volume-up"></i>';
            }
            const volSlider = document.getElementById('volumeSlider');
            if (volSlider) {
                volSlider.value = muted ? 0 : videoEl.volume;
            }
        } catch (_) {}
    };

    const waitForAuthUnlock = (timeoutMs = 3500) => {
        const root = document.documentElement;
        if (!root.classList.contains('pk-auth-locked')) {
            return Promise.resolve();
        }
        return new Promise((resolve) => {
            let done = false;
            let observer = null;
            const finish = () => {
                if (done) return;
                done = true;
                clearTimeout(timer);
                try { observer?.disconnect(); } catch (_) {}
                resolve();
            };
            const timer = setTimeout(finish, timeoutMs);
            try {
                observer = new MutationObserver(() => {
                    if (!root.classList.contains('pk-auth-locked')) {
                        finish();
                    }
                });
                observer.observe(root, { attributes: true, attributeFilter: ['class'] });
            } catch (_) {
                finish();
            }
        });
    };

    const waitForPlayable = (timeoutMs = 7000) => {
        return new Promise((resolve) => {
            if (!videoEl || seq !== playerLoadSeq) {
                resolve(false);
                return;
            }
            if (videoEl.readyState >= 1 && !videoEl.error) {
                resolve(true);
                return;
            }
            let settled = false;
            const done = (ok) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                videoEl.removeEventListener('canplay', onReady);
                videoEl.removeEventListener('loadedmetadata', onReady);
                videoEl.removeEventListener('loadeddata', onReady);
                videoEl.removeEventListener('error', onErr);
                resolve(ok);
            };
            const onReady = () => done(true);
            const onErr = () => done(false);
            const timer = setTimeout(() => done(!videoEl.error && videoEl.readyState >= 1), timeoutMs);
            videoEl.addEventListener('canplay', onReady, { once: true });
            videoEl.addEventListener('loadedmetadata', onReady, { once: true });
            videoEl.addEventListener('loadeddata', onReady, { once: true });
            videoEl.addEventListener('error', onErr, { once: true });
        });
    };

    const tryAutoplayWithMutedFallback = async () => {
        if (seq !== playerLoadSeq) return;
        removeAutoplayPrompts();
        await waitForAuthUnlock(3500);
        if (seq !== playerLoadSeq || videoEl.error || videoEl.style.display === 'none') return;
        if (videoEl.readyState < 1 && !videoEl.error) {
            await waitForPlayable(7000);
        }
        if (seq !== playerLoadSeq || videoEl.error || videoEl.style.display === 'none') return;
        try {
            videoEl.muted = false;
            syncMuteUi(false);
            await videoEl.play();
            if (seq !== playerLoadSeq) return;
            setPauseIcon();
            if (videoEl.readyState >= 2) hideSpinner();
        } catch (err) {
            if (seq !== playerLoadSeq || err?.name === 'AbortError') return;
            if (err?.name === 'NotAllowedError') {
                try {
                    videoEl.muted = true;
                    syncMuteUi(true);
                    await videoEl.play();
                    if (seq !== playerLoadSeq) return;
                    setPauseIcon();
                    showUnmutePill(videoEl);
                    if (videoEl.readyState >= 2) hideSpinner();
                    return;
                } catch (err2) {
                    if (seq !== playerLoadSeq || err2?.name === 'AbortError') return;
                    hideSpinner();
                    setPlayIcon();
                    if (err2?.name === 'NotAllowedError') {
                        showTapToPlayOverlay(videoEl, () => {
                            hideSpinner();
                            syncMuteUi(Boolean(videoEl.muted));
                            setPauseIcon();
                        });
                    }
                    return;
                }
            }
            setPlayIcon();
            if (videoEl.readyState >= 1 || videoEl.paused) hideSpinner();
        }
    };

    const reportTotalFailure = async (mediaErr = null) => {
        if (seq !== playerLoadSeq) return;
        const diag = await diagnoseStreamFailure(cleanUrl, mediaErr);
        if (seq !== playerLoadSeq) return;
        if (diag.ok && diag.url && !autoRecoveredOnce) {
            autoRecoveredOnce = true;
            if (diag.kind === 'hls' && (await mountHls(diag.url))) return;
            if ((diag.kind === 'mpegts' || diag.kind === 'flv') && (await startMpegts(diag.kind, diag.url))) return;
            mountNativeUrl(diag.url);
            return;
        }
        const diagMsg = diag.message || 'Não foi possível reproduzir este vídeo no momento. Tente novamente ou escolha outro título!';
        hideSpinner();
        setPlayIcon();
        if (typeof showToast === 'function') showToast(diagMsg);
        showFallbackNotice(diagMsg, () => attachResilientPlayerVideo(videoEl, rawStreamUrl, ui));
    };

    const armMetadataWatchdog = (src, extendedOnce = false, startBufEnd = 0) => {
        clearStallTimer();
        const isDirectAttempt = !isManagedMediaProxyUrl(src);
        const isRedeMuviCdn = /^https:\/\/[^/]*redemuvi/i.test(String(src || ''));
        const hasFallback = candidateIdx + 1 < candidates.length;
        const waitMs = extendedOnce
            ? (isDirectAttempt && !isRedeMuviCdn ? 2500 : 5500)
            : (hasFallback ? (isDirectAttempt && !isRedeMuviCdn ? 4000 : 12000) : 20000);
        activeStallTimer = setTimeout(() => {
            if (seq !== playerLoadSeq) return;
            // Stay armed until readyState >= 2 (loadeddata/canplay) — readyState === 1 (loadedmetadata) alone can freeze at 0:00 if mdat stalls!
            if (videoEl.readyState >= 1 && document.getElementById('pkPlayerBlockedOverlay')) {
                hideSpinner();
                return;
            }
            if (videoEl.readyState < 2 && !videoEl.error) {
                const curBufEnd = getBufferedEnd(videoEl);
                const madeBufProgress = curBufEnd > startBufEnd + 0.05;
                if (!extendedOnce && (madeBufProgress || (!isDirectAttempt && videoEl.networkState === 2))) {
                    armMetadataWatchdog(src, true, curBufEnd);
                    return;
                }
                if (isDirectAttempt) {
                    markDirectHostPenalized(src);
                }
                advanceCandidate(true);
            } else {
                hideSpinner();
            }
        }, waitMs);
    };

    const mountHls = async (hlsSrc) => {
        if (seq !== playerLoadSeq) return false;
        const Hls = await getHlsClass();
        if (seq !== playerLoadSeq || !Hls || !Hls.isSupported()) return false;
        destroyExtraPlayers();
        currentNativeSrc = '';
        try {
            videoEl.pause();
            videoEl.removeAttribute('src');
            videoEl.load();
        } catch (_) {}
        showSpinner();
        let hlsMediaRecoverTried = false;
        let hlsNetRecoverCount = 0;
        activeHls = new Hls({
            enableWorker: false,
            lowLatencyMode: false,
            manifestLoadingTimeOut: 15000,
            levelLoadingTimeOut: 15000,
            manifestLoadingMaxRetry: 4,
            manifestLoadingRetryDelay: 700,
            levelLoadingMaxRetry: 4,
            levelLoadingRetryDelay: 700,
            fragLoadingMaxRetry: 4,
            fragLoadingRetryDelay: 700
        });
        activeHls.loadSource(hlsSrc);
        activeHls.attachMedia(videoEl);
        activeHls.on(Hls.Events.MANIFEST_PARSED, () => {
            if (seq !== playerLoadSeq) return;
            hideFallbackNotice();
            hideSpinner();
            tryAutoplayWithMutedFallback();
        });
        activeHls.on(Hls.Events.ERROR, (_ev, data) => {
            if (!data?.fatal || seq !== playerLoadSeq) return;
            if (data.type === Hls.ErrorTypes?.MEDIA_ERROR && !hlsMediaRecoverTried && activeHls) {
                hlsMediaRecoverTried = true;
                try {
                    activeHls.recoverMediaError();
                    return;
                } catch (_) {}
            }
            if (data.type === Hls.ErrorTypes?.NETWORK_ERROR && hlsNetRecoverCount < 2 && activeHls) {
                hlsNetRecoverCount += 1;
                setTimeout(() => {
                    if (seq !== playerLoadSeq || !activeHls) return;
                    try {
                        activeHls.startLoad();
                    } catch (_) {}
                }, hlsNetRecoverCount * 450);
                return;
            }
            if (candidateIdx + 1 < candidates.length) {
                candidateIdx += 1;
                const nextHlsSrc = candidates[candidateIdx];
                setTimeout(() => {
                    if (seq !== playerLoadSeq) return;
                    mountHls(nextHlsSrc);
                }, 450);
            } else {
                destroyExtraPlayers();
                reportTotalFailure(videoEl.error);
            }
        });
        return true;
    };

    const startMpegts = async (kind = 'mpegts', tsUrlOverride = '') => {
        if (seq !== playerLoadSeq) return false;
        const mpegts = await getMpegtsLib();
        if (seq !== playerLoadSeq || !mpegts?.isSupported?.()) return false;
        destroyExtraPlayers();
        currentNativeSrc = '';
        try {
            videoEl.pause();
            videoEl.removeAttribute('src');
            videoEl.load();
        } catch (_) {}
        const proxyTsUrl = tsUrlOverride || getProxyStreamUrl(cleanUrl, false);
        const altProxyTsUrl = alternateVodMirror ? getProxyStreamUrl(alternateVodMirror, false) : '';
        try {
            showSpinner();
            const player = mpegts.createPlayer(
                { type: kind === 'flv' ? 'flv' : 'mpegts', isLive: false, url: proxyTsUrl },
                {
                    enableWorker: false,
                    lazyLoad: true,
                    lazyLoadMaxDuration: 60,
                    lazyLoadRecoverDuration: 20,
                    rangeLoadZeroStart: true,
                    statisticsInfoReportInterval: 60000
                }
            );
            activeMpegts = player;
            const onTsErr = async () => {
                if (activeMpegts !== player || seq !== playerLoadSeq) return;
                destroyExtraPlayers();
                if (!proxyTsUrl.includes('_r=')) {
                    await new Promise((r) => setTimeout(r, 550));
                    if (seq !== playerLoadSeq) return;
                    const ok = await startMpegts(kind, getProxyStreamUrl(cleanUrl, 1));
                    if (ok || seq !== playerLoadSeq) return;
                }
                if (altProxyTsUrl && proxyTsUrl !== altProxyTsUrl) {
                    const ok = await startMpegts(kind, altProxyTsUrl);
                    if (ok || seq !== playerLoadSeq) return;
                }
                if (directStreamFallback && proxyTsUrl !== directStreamFallback) {
                    const ok = await startMpegts(kind, directStreamFallback);
                    if (ok || seq !== playerLoadSeq) return;
                }
                reportTotalFailure(videoEl.error);
            };
            if (mpegts.Events?.ERROR) player.on(mpegts.Events.ERROR, onTsErr);
            if (mpegts.Events?.ERROR !== 'error') player.on('error', onTsErr);
            player.attachMediaElement(videoEl);
            player.load();
            tryAutoplayWithMutedFallback();
            return true;
        } catch (_) {
            destroyExtraPlayers();
            return false;
        }
    };

    const mountNativeUrl = (src) => {
        if (seq !== playerLoadSeq) return;
        removeAutoplayPrompts();
        hideFallbackNotice();
        showSpinner();
        currentNativeSrc = src;
        try {
            videoEl.pause();
        } catch (_) {}
        armMetadataWatchdog(src);
        videoEl.src = src;
        videoEl.load();
        tryAutoplayWithMutedFallback();
    };

    const tryProbeAndMountStream = async (targetUrl, timeoutMs = 4500) => {
        if (!targetUrl || probedUrls.has(targetUrl)) return false;
        probedUrls.add(targetUrl);
        const kind = await probeStreamKind(targetUrl, timeoutMs);
        if (seq !== playerLoadSeq) return true;
        if (kind === 'hls' && (await mountHls(targetUrl))) return true;
        if ((kind === 'mpegts' || kind === 'flv') && (await startMpegts(kind, targetUrl))) return true;
        return false;
    };

    const advanceCandidate = async (fromWatchdog = false) => {
        if (seq !== playerLoadSeq || advancingCandidate) return;
        advancingCandidate = true;
        try {
            clearStallTimer();
            const curPos = Number(videoEl.currentTime || 0);
            if (Number.isFinite(curPos) && curPos > 2) {
                resumeTimeSec = curPos;
            }
            const mediaErr = videoEl.error;
            const errCode = Number(mediaErr?.code || 0);
            const failingUrl = currentNativeSrc || candidates[candidateIdx] || getProxyStreamUrl(cleanUrl, false);
            if (failingUrl && !isManagedMediaProxyUrl(failingUrl)) {
                markDirectHostPenalized(failingUrl);
            }
            // Abort current failing connection cleanly so single-connection IPTV panels release the slot before next candidate
            currentNativeSrc = '';
            try {
                videoEl.pause();
                videoEl.removeAttribute('src');
                videoEl.load();
            } catch (_) {}
            const hasMoreCandidates = candidateIdx + 1 < candidates.length;

            // Only probe same-origin managed proxy URLs so external non-CORS CDNs don't waste ~1.8s on CORS errors
            const shouldProbeFailing =
                !fromWatchdog &&
                isManagedMediaProxyUrl(failingUrl) &&
                !failingUrl.includes('_r=') &&
                errCode === 3;

            if (shouldProbeFailing) {
                const probeTimeout = !hasMoreCandidates ? 4500 : 2500;
                if (await tryProbeAndMountStream(failingUrl, probeTimeout)) return;
            }
            if (seq !== playerLoadSeq) return;

            // When the primary proxy call fails on a non-TS domain stream, resolve HTTP 302 redirects (e.g. IPTV -> Cloudflare LB HTTPS)
            // immediately before burning retry delays on dead WAF-blocked hops.
            if (
                isManagedMediaProxyUrl(failingUrl) &&
                !probedUrls.has('__resolved_https_redirect__') &&
                !/\.(?:ts|flv)(\?|#|$)/i.test(cleanUrl)
            ) {
                probedUrls.add('__resolved_https_redirect__');
                try {
                    const resolveRes = await fetch(`/api/stream-video?mode=resolve&url=${encodeURIComponent(cleanUrl)}`, {
                        cache: 'no-store'
                    });
                    if (resolveRes.ok) {
                        const resolveData = await resolveRes.json();
                        const resolvedHttps = resolveData?.httpsUrl;
                        if (resolvedHttps && (resolveData?.redirected || resolvedHttps !== directHttpsFallback)) {
                            const toInsert = [];
                            if (!candidates.includes(resolvedHttps)) toInsert.push(resolvedHttps);
                            if (directHttpsFallback && directHttpsFallback !== resolvedHttps && !candidates.includes(directHttpsFallback)) {
                                toInsert.push(directHttpsFallback);
                            }
                            if (toInsert.length > 0) {
                                candidates.splice(candidateIdx + 1, 0, ...toInsert);
                            }
                            if (resolveData?.redirected) {
                                const targetIdx = candidates.indexOf(resolvedHttps);
                                if (targetIdx > candidateIdx) {
                                    candidateIdx = targetIdx;
                                    if (/\.m3u8(\?|#|$)/i.test(resolvedHttps) && (await mountHls(resolvedHttps))) return;
                                    mountNativeUrl(resolvedHttps);
                                    return;
                                }
                            }
                        }
                    }
                } catch (_) {}
            }
            if (seq !== playerLoadSeq) return;

            if (candidateIdx + 1 < candidates.length) {
                candidateIdx += 1;
                const nextUrl = candidates[candidateIdx];
                if (nextUrl.includes('_r=')) {
                    showSpinner();
                    const backoffMs = nextUrl.includes('_2') ? 1050 : 550;
                    await new Promise((r) => setTimeout(r, backoffMs));
                    if (seq !== playerLoadSeq) return;
                }
                if (/\.m3u8(\?|#|$)/i.test(nextUrl) && (await mountHls(nextUrl))) return;
                mountNativeUrl(nextUrl);
                return;
            }

            if (fromWatchdog || errCode === 0) {
                if (await tryProbeAndMountStream(getProxyStreamUrl(cleanUrl, 'p1'), 3500)) return;
                if (alternateVodMirror && (await tryProbeAndMountStream(getProxyStreamUrl(alternateVodMirror, 'p2'), 3500))) return;
                if (directStreamFallback && directStreamFallback.includes('/api/stream-video') && (await tryProbeAndMountStream(directStreamFallback, 3500))) return;
            }
            if (seq !== playerLoadSeq) return;

            await reportTotalFailure(mediaErr);
        } finally {
            if (seq === playerLoadSeq) advancingCandidate = false;
        }
    };

    // Hide spinner reliably across PC, iOS Safari, Android Chrome, and Smart TVs; only clear startup watchdog once frames actually decode (readyState >= 2)
    const onMetadataLoaded = () => {
        if (seq !== playerLoadSeq) return;
        hideFallbackNotice();
        if (resumeTimeSec > 2 && (!videoEl.currentTime || Math.abs(videoEl.currentTime - resumeTimeSec) > 1.5)) {
            const targetResume = resumeTimeSec;
            resumeTimeSec = 0;
            try {
                videoEl.currentTime = targetResume;
            } catch (_) {}
        }
        if (videoEl.readyState >= 2) {
            clearStallTimer();
            hideSpinner();
        }
    };
    const onReadyHide = () => {
        if (seq !== playerLoadSeq) return;
        clearStallTimer();
        hideFallbackNotice();
        hideSpinner();
    };
    videoEl.addEventListener('loadedmetadata', onMetadataLoaded);
    videoEl.addEventListener('loadeddata', onReadyHide);
    videoEl.addEventListener('canplay', onReadyHide);
    videoEl.addEventListener('canplaythrough', onReadyHide);
    videoEl.addEventListener('playing', () => {
        if (seq !== playerLoadSeq) return;
        clearStallTimer();
        hideFallbackNotice();
        hideSpinner();
        removeAutoplayPrompts();
        if (videoEl.muted) showUnmutePill(videoEl);
    });
    videoEl.addEventListener('timeupdate', () => {
        if (seq !== playerLoadSeq) return;
        if (!videoEl.paused && (videoEl.readyState >= 3 || videoEl.currentTime > 0.15)) {
            clearStallTimer();
            if (activeWaitingTimer) {
                clearTimeout(activeWaitingTimer);
                activeWaitingTimer = null;
            }
            hideSpinner();
        }
    });

    const scheduleMidStreamStallRecovery = () => {
        if (seq !== playerLoadSeq) return;
        if (activeWaitingTimer) {
            clearTimeout(activeWaitingTimer);
            activeWaitingTimer = null;
        }
        if (!videoEl.paused && !videoEl.ended && videoEl.readyState < 3) {
            const snapTime = Number(videoEl.currentTime || 0);
            const snapBuf = getBufferedEnd(videoEl);
            activeWaitingTimer = setTimeout(() => {
                activeWaitingTimer = null;
                if (seq !== playerLoadSeq) return;
                if (!videoEl.paused && !videoEl.ended && videoEl.readyState < 3) {
                    const nowTime = Number(videoEl.currentTime || 0);
                    const nowBuf = getBufferedEnd(videoEl);
                    const noProgress = Math.abs(nowTime - snapTime) < 0.1 && nowBuf <= snapBuf + 0.2;
                    if (noProgress && candidateIdx + 1 < candidates.length) {
                        advanceCandidate(true);
                    } else if (!noProgress) {
                        scheduleMidStreamStallRecovery();
                    } else {
                        hideSpinner();
                    }
                }
            }, 10000);
        }
    };

    videoEl.addEventListener('waiting', scheduleMidStreamStallRecovery);
    videoEl.addEventListener('stalled', scheduleMidStreamStallRecovery);
    videoEl.addEventListener('volumechange', () => {
        if (seq !== playerLoadSeq) return;
        if (!videoEl.muted) {
            const unmuteBtn = document.getElementById('pkPlayerUnmuteBtn');
            if (unmuteBtn) unmuteBtn.remove();
        }
    });
    const onPauseOrEnded = () => {
        if (seq !== playerLoadSeq) return;
        hideSpinner();
        if (videoEl.readyState >= 2) {
            clearStallTimer();
        }
    };
    videoEl.addEventListener('seeked', onPauseOrEnded);
    videoEl.addEventListener('pause', onPauseOrEnded);
    videoEl.addEventListener('ended', onPauseOrEnded);

    videoEl.addEventListener('error', () => {
        if (seq !== playerLoadSeq) return;
        if (!currentNativeSrc && !videoEl.getAttribute('src')) return;
        if (activeHls || activeMpegts) return;
        advanceCandidate(false);
    });

    const isTs = /\.(ts|flv)(\?|#|$)/i.test(cleanUrl);
    if (isTs) {
        showSpinner();
        (async () => {
            const probeTargets = [getProxyStreamUrl(cleanUrl, false)];
            if (alternateVodMirror) probeTargets.push(getProxyStreamUrl(alternateVodMirror, false));
            for (const targetUrl of probeTargets) {
                if (seq !== playerLoadSeq) return;
                probedUrls.add(targetUrl);
                const kind = await probeStreamKind(targetUrl, 3500);
                if (seq !== playerLoadSeq) return;
                if (kind === 'hls' && (await mountHls(targetUrl))) return;
                if ((kind === 'mpegts' || kind === 'flv') && (await startMpegts(kind, targetUrl))) return;
                if (kind === 'native') {
                    const idx = candidates.indexOf(targetUrl);
                    if (idx >= 0) candidateIdx = idx;
                    mountNativeUrl(targetUrl);
                    return;
                }
            }
            mountNativeUrl(candidates[0]);
        })();
        return;
    }

    const isHls = /\.m3u8(\?|#|$)/i.test(cleanUrl);
    if (isHls && !videoEl.canPlayType('application/vnd.apple.mpegurl')) {
        mountHls(candidates[0]).then((mounted) => {
            if (!mounted && seq === playerLoadSeq) {
                mountNativeUrl(candidates[0]);
            }
        });
        return;
    }

    mountNativeUrl(candidates[0]);
}

window.__pkNormalizeMediaUrl = normalizeMediaUrl;
window.__pkResolveSignedMediaUrl = resolveSignedMediaUrl;
window.__pkResetPlayerMedia = () => {
    playerLoadSeq += 1;
    destroyExtraPlayers();
};
window.__pkAttachPlayerVideo = attachResilientPlayerVideo;

if (typeof window.__pkResolvePlayerFixReady === 'function') {
    try { window.__pkResolvePlayerFixReady(); } catch (_) {}
}
try {
    window.dispatchEvent(new Event('pk-player-fix-ready'));
} catch (_) {}

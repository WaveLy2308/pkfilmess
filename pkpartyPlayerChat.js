import Hls from 'hls.js';
import mpegts from 'mpegts.js';
import QRCode from 'qrcode';
import { supabase, extractSrcIfIframe, formatEmbedUrl, recoverSupabaseSessionSafe } from './supabaseClient.js';
import { selectRoomMedia, sendPlaybackCommand } from './room.js';
import {
  initializePlayerSync,
  destroyPlayerSync,
  syncParticipantPlayer,
  setSyncChannel
} from './playerSync.js';
import { formatTime } from './utils.js';
import {
  DEFAULT_MOVIE_COVER,
  escapeHtml,
  safeHttpUrl,
  extractInternalPlayPath,
  buildItemPlayUrl,
  extractMediaMetaHints,
  normalizeMediaStreamUrl,
  shouldPreferProxy,
  isDirectHostPenalized,
  markDirectHostPenalized,
  debounce,
  showToast,
  getMediaUrl,
  getMediaCover,
  getMediaName,
  fetchMoviesCatalog,
  openVipRequiredModal,
  closeVipRequiredModal
} from './pkpartyUi.js';
import {
  getActiveUserIptvConfig,
  isIptvStreamUrl,
  applyIptvCredentialsToUrl,
  redactIptvCredentialsInUrl,
  withPrivateProxyParam
} from './iptvConfig.js';

let callbacks = {};
let ytPlayer = null;
let isYtReady = false;
let currentYtVideoId = null;
let isYtSyncingIncoming = false;
let ytPeriodicInterval = null;
let ytControlsInterval = null;
let lastYtFormattedTime = '';
let lastYtSentState = { isPlaying: null, currentTime: 0, lastUpdated: 0, lastDbCheckpointAt: 0 };
const YT_DB_CHECKPOINT_MS = 45000;

let currentLoadedMediaId = null;
let currentLoadedMediaUrl = null;
let currentLoadedPlayerType = null;
let currentSyncIsAdmin = null;
let mediaLoadSeq = 0;
let pendingMediaResolveSeq = -1;
let selectingMediaInFlight = false;
let activeMediaInfoSeq = 0;
let activeMediaInfoKey = '';
const activeMediaInfoCache = new Map();
let hasHostManuallyPaused = false;
let activeRoomHasShownPrivacy = false;
let controlsDomBound = false;
let videoFallbackTriedForUrl = '';
let videoProxyRetryCount = 0;
let activeHls = null;
let activeMpegts = null;
let activePlaybackAttempt = null;
let activeStallTimer = null;
let activeWaitingTimer = null;
let mpegtsTriedForSeq = -1;
let lastOriginalMediaUrl = '';
let videoRecoveryInFlight = false;
let isMiniPopupActive = false;
let lastVodSessionAt = 0;
let lastVodSessionToken = '';
let vodSessionInFlight = null;

async function getSupabaseAccessTokenSafe(forceRefresh = false) {
  if (!forceRefresh) {
    try {
      const sessRes = await supabase.auth.getSession();
      if (sessRes?.data?.session?.access_token) {
        return sessRes.data.session.access_token;
      }
    } catch (_) {}
    try {
      const rawAuth = localStorage.getItem('pkfilmes_supabase_auth');
      if (rawAuth) {
        const parsed = JSON.parse(rawAuth);
        const sess = parsed?.currentSession || parsed;
        if (sess?.access_token) return String(sess.access_token);
      }
    } catch (_) {}
  }
  try {
    const recovered = await recoverSupabaseSessionSafe();
    if (recovered?.access_token) return recovered.access_token;
  } catch (_) {}
  return '';
}

async function ensureVodGateSession(force = false) {
  const token = await getSupabaseAccessTokenSafe(force);
  if (!token) return '';
  if (!force && lastVodSessionToken === token && Date.now() - lastVodSessionAt < 5 * 60 * 1000) {
    return token;
  }
  if (vodSessionInFlight && !force) return vodSessionInFlight;
  vodSessionInFlight = (async () => {
    try {
      const resp = await fetch('/api/media/session', {
        method: 'POST',
        cache: 'no-store',
        credentials: 'same-origin',
        headers: { Authorization: `Bearer ${token}` }
      });
      if (resp.ok) {
        lastVodSessionToken = token;
        lastVodSessionAt = Date.now();
      }
    } catch (_) {
    } finally {
      vodSessionInFlight = null;
    }
    return token;
  })();
  return vodSessionInFlight;
}

// Real-Time TV Cast state
let tvPairCode = null;
let tvConnectedCount = 0;
let tvHeartbeatInterval = null;
let tvSyncDebounceTimer = null;
let tvSyncInFlight = false;
let lastTvPayloadSignature = '';
let lastTvPushAt = 0;
let isMobileTvRemoteMode = false;
let remoteIsPlaying = false;
let remoteBasePos = 0;
let remoteUpdatedAt = Date.now();
let remoteUiTimer = null;
let latestTvMessages = [];
let latestTvPollVotesByMsg = {};

let sessionNewMessageCount = 0;
let sessionMessageIds = new Set();
let initialChatLoaded = false;
let supportMessageAnchorId = null;
let lastRenderedChatHash = '';
let activeReplyTo = null;

let catalogMoviesToRender = [];
let catalogRenderedCount = 0;
const CATALOG_PAGE_SIZE = 24;

let currentPollCreatorOptions = [];
let movieSelectorTarget = 'poll';

const GIF_URL_PATTERNS = [
  /\.(gif|webp|png|jpg|jpeg)($|\?|#)/i,
  'giphy.com',
  'tenor.com',
  'miro.medium.com',
  'i.pinimg.com',
  'tumblr.com',
  'googleusercontent.com',
  'usagif.com',
  'nerdizmo.ig.com.br',
  'mundodecinema.com',
  'super.abril.com.br',
  'pausadramatica.com.br',
  'minhavisaodocine4',
  '3tonsdes.wordpress.com',
  'veja.abril.com.br'
];

function isGifContent(rawText) {
  const txt = String(rawText || '').trim();
  if (!txt) return false;
  if (txt.startsWith('[GIF]')) return true;
  if (!txt.startsWith('http://') && !txt.startsWith('https://')) return false;
  return GIF_URL_PATTERNS.some((p) => (p instanceof RegExp ? p.test(txt) : txt.includes(p)));
}

function normalizeStickerUrl(rawText) {
  let clean = String(rawText || '').replace('[GIF]', '').trim();
  if (clean.startsWith('http://')) {
    clean = clean.replace('http://', 'https://');
  }
  return safeHttpUrl(clean, '');
}

function getCtx() {
  const code = callbacks.getCurrentRoomCode?.() || null;
  return {
    isAdmin: Boolean(callbacks.isAdmin?.()),
    roomUuid: callbacks.getCurrentRoomUuid?.() || null,
    roomCode: code,
    roomName: callbacks.getCurrentRoomName?.() || (code ? `Sala ${code}` : 'PK Party'),
    user: callbacks.getCurrentUser?.() || null,
    profile: callbacks.getCurrentUserProfile?.() || null,
    allMovies: callbacks.getAllMovies?.() || [],
    hostId: callbacks.getCurrentHostId?.() || null,
    channel: callbacks.getRealtimeChannel?.() || null
  };
}

function loadYouTubeAPI(callback) {
  if (window.YT && window.YT.Player) {
    callback();
    return;
  }
  if (!window._ytQueue) {
    window._ytQueue = [];
    window.onYouTubeIframeAPIReady = () => {
      window._ytQueue.forEach((cb) => cb());
      window._ytQueue = [];
    };
  }
  window._ytQueue.push(callback);
  if (!document.getElementById('yt-iframe-api-script')) {
    const tag = document.createElement('script');
    tag.id = 'yt-iframe-api-script';
    tag.src = 'https://www.youtube.com/iframe_api';
    const firstScriptTag = document.getElementsByTagName('script')[0];
    if (firstScriptTag && firstScriptTag.parentNode) {
      firstScriptTag.parentNode.insertBefore(tag, firstScriptTag);
    } else {
      document.head.appendChild(tag);
    }
  }
}

export function stopYtHostSync() {
  if (ytPeriodicInterval) {
    clearInterval(ytPeriodicInterval);
    ytPeriodicInterval = null;
  }
}

function stopYtControlsUpdate() {
  if (ytControlsInterval) {
    clearInterval(ytControlsInterval);
    ytControlsInterval = null;
  }
}

export function destroyYtPlayer() {
  stopYtControlsUpdate();
  stopYtHostSync();
  const wrapper = document.getElementById('youtubePlayerWrapper');
  if (wrapper) {
    wrapper.style.display = 'none';
    wrapper.innerHTML = '<div id="youtubePlayer" class="w-full h-full"></div>';
  }
  ytPlayer = null;
  window.ytPlayer = null;
  isYtReady = false;
  currentYtVideoId = null;
}

function startYtControlsUpdate() {
  if (ytControlsInterval) clearInterval(ytControlsInterval);
  const timeline = document.getElementById('timeline');
  const timeDisplay = document.getElementById('timeDisplay');
  const wrapper = document.getElementById('youtubePlayerWrapper');

  ytControlsInterval = setInterval(() => {
    if (ytPlayer && isYtReady && ytPlayer.getCurrentTime && wrapper && wrapper.style.display !== 'none') {
      if (ytPlayer.getPlayerState && ytPlayer.getPlayerState() !== window.YT?.PlayerState?.PLAYING) {
        return;
      }
      const cur = ytPlayer.getCurrentTime() || 0;
      const dur = ytPlayer.getDuration() || 0;
      if (timeline && document.activeElement !== timeline) {
        timeline.max = dur;
        timeline.value = cur;
      }
      const formatted = `${formatTime(cur)} / ${formatTime(dur)}`;
      if (timeDisplay && formatted !== lastYtFormattedTime) {
        lastYtFormattedTime = formatted;
        timeDisplay.textContent = formatted;
      }
    }
  }, 500);
}

export function setupYtHostSync() {
  stopYtHostSync();
  ytPeriodicInterval = setInterval(() => {
    if (ytPlayer && isYtReady && ytPlayer.getPlayerState) {
      const state = ytPlayer.getPlayerState();
      if (state === window.YT?.PlayerState?.PLAYING) {
        syncYtHostState(false);
      }
    }
  }, 6000);
}

export async function syncYtHostState(immediate = false, { forceDb = immediate } = {}) {
  const { roomUuid, isAdmin, channel } = getCtx();
  if (!roomUuid || !isAdmin || !ytPlayer || !isYtReady || !ytPlayer.getPlayerState) return;

  const state = ytPlayer.getPlayerState();
  const isPlaying =
    state === window.YT?.PlayerState?.PLAYING || state === window.YT?.PlayerState?.BUFFERING;
  const currentTime = ytPlayer.getCurrentTime() || 0;
  const now = Date.now();

  if (!immediate) {
    const timeDiff = Math.abs(currentTime - lastYtSentState.currentTime);
    if (isPlaying === lastYtSentState.isPlaying && timeDiff < 4) return;
  }

  lastYtSentState = {
    isPlaying,
    currentTime,
    lastUpdated: now,
    lastDbCheckpointAt: lastYtSentState.lastDbCheckpointAt || 0
  };

  if (channel) {
    try {
      await channel.send({
        type: 'broadcast',
        event: 'playback_sync',
        payload: {
          isPlaying,
          currentTime,
          playbackRate: 1.0,
          sentAt: now
        }
      });
    } catch (_) {}
  }

  const shouldWriteDb =
    forceDb ||
    !channel ||
    now - (lastYtSentState.lastDbCheckpointAt || 0) >= YT_DB_CHECKPOINT_MS;

  if (!shouldWriteDb) return;

  lastYtSentState.lastDbCheckpointAt = now;
  try {
    await sendPlaybackCommand(roomUuid, isPlaying, currentTime, 1.0);
  } catch (err) {
    console.error('Error updating YouTube playback:', err);
  }
}

export function syncYtParticipantPlayer(playbackState) {
  if (!playbackState || !ytPlayer || !isYtReady || !ytPlayer.getPlayerState) return;
  isYtSyncingIncoming = true;

  const isPlaying = Boolean(playbackState.is_playing ?? playbackState.isPlaying);
  const currentTime = Number(playbackState.playback_position ?? playbackState.currentTime ?? 0);
  const rawUpdated = playbackState.updated_at || playbackState.lastUpdated || playbackState.sentAt;
  const lastUpdatedMs = typeof rawUpdated === 'string' ? Date.parse(rawUpdated) : Number(rawUpdated || Date.now());

  let targetTime = currentTime;
  if (isPlaying && !Number.isNaN(lastUpdatedMs)) {
    const latency = Math.max(0, (Date.now() - lastUpdatedMs) / 1000);
    targetTime += Math.min(10, latency);
  }

  const currentYtTime = ytPlayer.getCurrentTime() || 0;
  const timeDiff = Math.abs(currentYtTime - targetTime);
  if (timeDiff > 2.5) {
    ytPlayer.seekTo(targetTime, true);
  }

  const ytState = ytPlayer.getPlayerState();
  if (
    isPlaying &&
    ytState !== window.YT?.PlayerState?.PLAYING &&
    ytState !== window.YT?.PlayerState?.BUFFERING
  ) {
    try {
      ytPlayer.playVideo();
    } catch (_) {}
  } else if (!isPlaying && ytState === window.YT?.PlayerState?.PLAYING) {
    ytPlayer.pauseVideo();
  }

  setTimeout(() => {
    isYtSyncingIncoming = false;
  }, 400);
}

function setupYouTubePlayer(videoId) {
  if (currentYtVideoId === videoId && ytPlayer && isYtReady) return;
  destroyYtPlayer();
  currentYtVideoId = videoId;

  const wrapper = document.getElementById('youtubePlayerWrapper');
  const playBtn = document.getElementById('playBtn');
  const timeline = document.getElementById('timeline');
  if (wrapper) wrapper.style.display = 'block';

  loadYouTubeAPI(() => {
    const { isAdmin } = getCtx();
    currentSyncIsAdmin = isAdmin;
    ytPlayer = new window.YT.Player('youtubePlayer', {
      videoId,
      playerVars: {
        autoplay: 1,
        controls: isAdmin ? 1 : 0,
        playsinline: 1,
        disablekb: 1,
        fs: 0,
        rel: 0,
        modestbranding: 1,
        origin: window.location.origin
      },
      events: {
        onReady: () => {
          isYtReady = true;
          window.ytPlayer = ytPlayer;
          if (timeline) timeline.max = ytPlayer.getDuration() || 0;
          try {
            ytPlayer.unMute();
          } catch (_) {}
          const ctxNow = getCtx();
          const latestState = window._lastRoomState;
          if (ctxNow.isAdmin) {
            setupYtHostSync();
            if (latestState?.is_playing !== false && !hasHostManuallyPaused && !isMobileTvRemoteMode) {
              try {
                ytPlayer.playVideo();
              } catch (_) {}
              setTimeout(() => {
                if (!ytPlayer || !isYtReady || !getCtx().isAdmin || hasHostManuallyPaused) return;
                const st = ytPlayer.getPlayerState?.();
                if (st !== window.YT?.PlayerState?.PLAYING && st !== window.YT?.PlayerState?.BUFFERING) {
                  updateAutoplayOverlayUi('blocked');
                }
              }, 1600);
            }
          } else if (latestState) {
            syncYtParticipantPlayer(latestState);
            if (latestState.is_playing) {
              setTimeout(() => {
                if (!ytPlayer || !isYtReady || getCtx().isAdmin) return;
                const st = ytPlayer.getPlayerState?.();
                if (st !== window.YT?.PlayerState?.PLAYING && st !== window.YT?.PlayerState?.BUFFERING) {
                  updateAutoplayOverlayUi('blocked');
                }
              }, 1600);
            }
          }
          startYtControlsUpdate();
        },
        onStateChange: (event) => {
          if (event.data === window.YT.PlayerState.PLAYING) {
            updateAutoplayOverlayUi('playing');
            if (playBtn) playBtn.innerHTML = '<i class="fas fa-pause text-xs"></i>';
            if (getCtx().isAdmin) {
              hasHostManuallyPaused = false;
              if (!isYtSyncingIncoming) syncYtHostState(true);
            }
          } else if (event.data === window.YT.PlayerState.PAUSED) {
            if (playBtn) playBtn.innerHTML = '<i class="fas fa-play text-xs"></i>';
            if (getCtx().isAdmin && !isYtSyncingIncoming) {
              syncYtHostState(true);
            }
          }
        }
      }
    });
    window.ytPlayer = ytPlayer;
  });
}

async function lockLandscapeOrientation() {
  try {
    if (window.screen?.orientation?.lock) {
      await window.screen.orientation.lock('landscape');
    }
  } catch (_) {}
}

function unlockOrientation() {
  try {
    if (window.screen?.orientation?.unlock) {
      window.screen.orientation.unlock();
    }
  } catch (_) {}
}

function updateAutoplayOverlayUi(state) {
  const unmuteBtn = document.getElementById('unmuteAudioBtn');
  const blockedOverlay = document.getElementById('autoplayPlayOverlay');
  if (unmuteBtn) {
    unmuteBtn.classList.toggle('hidden', state !== 'muted');
  }
  if (blockedOverlay) {
    blockedOverlay.classList.toggle('hidden', state !== 'blocked');
  }
}

function setIframeHoverZonesInteractive(enabled) {
  const topZone = document.getElementById('fsTopHoverZone');
  const bottomZone = document.getElementById('fsBottomHoverZone');
  [topZone, bottomZone].forEach((zone) => {
    if (!zone) return;
    zone.classList.toggle('pointer-events-auto', Boolean(enabled));
    zone.classList.toggle('pointer-events-none', !enabled);
  });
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

function hideVideoRetryOverlay() {
  const el = document.getElementById('pkPartyVideoRetryOverlay');
  if (el) el.classList.add('hidden');
}

function showVideoRetryOverlay(message, onRetry) {
  const wrapper = document.getElementById('playerMediaWrapper');
  if (!wrapper) return;
  let el = document.getElementById('pkPartyVideoRetryOverlay');
  if (!el) {
    el = document.createElement('div');
    el.id = 'pkPartyVideoRetryOverlay';
    el.className = 'absolute inset-x-0 top-12 bottom-16 z-30 flex flex-col items-center justify-center gap-3 px-6 text-center bg-black/90 backdrop-blur-sm hidden';
    const iconWrap = document.createElement('div');
    iconWrap.className = 'w-12 h-12 rounded-full bg-red-500/15 border border-red-500/30 flex items-center justify-center text-red-400';
    iconWrap.innerHTML = '<i class="fas fa-exclamation-triangle text-lg"></i>';
    const title = document.createElement('p');
    title.id = 'pkPartyVideoRetryTitle';
    title.className = 'text-sm font-bold text-white max-w-md';
    const desc = document.createElement('p');
    desc.id = 'pkPartyVideoRetryDesc';
    desc.className = 'text-xs text-gray-300 max-w-md leading-relaxed';
    const btn = document.createElement('button');
    btn.id = 'pkPartyVideoRetryBtn';
    btn.type = 'button';
    btn.className = 'mt-1 px-4 py-2 rounded-lg bg-[#0063e5] hover:bg-[#0073ff] text-white text-xs font-bold shadow-lg transition cursor-pointer inline-flex items-center gap-2';
    btn.innerHTML = '<i class="fas fa-redo text-[11px]"></i><span>Tentar novamente</span>';
    el.appendChild(iconWrap);
    el.appendChild(title);
    el.appendChild(desc);
    el.appendChild(btn);
    wrapper.appendChild(el);
  }
  const titleEl = document.getElementById('pkPartyVideoRetryTitle');
  const descEl = document.getElementById('pkPartyVideoRetryDesc');
  const btnEl = document.getElementById('pkPartyVideoRetryBtn');
  if (titleEl) titleEl.textContent = 'Vídeo Indisponível';
  if (descEl) descEl.textContent = message || 'Não foi possível reproduzir este vídeo no momento.';
  if (btnEl) {
    btnEl.classList.toggle('hidden', typeof onRetry !== 'function');
    btnEl.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      hideVideoRetryOverlay();
      if (typeof onRetry === 'function') onRetry();
    };
  }
  el.classList.remove('hidden');
}

function showBufferingSpinner() {
  const el = document.getElementById('pkPartyBufferingSpinner');
  if (el) el.classList.remove('hidden');
}

function hideBufferingSpinner() {
  const el = document.getElementById('pkPartyBufferingSpinner');
  if (el) el.classList.add('hidden');
}

function destroyHlsPlayer() {
  clearStallTimer();
  if (activeHls) {
    try {
      activeHls.destroy();
    } catch (_) {}
    activeHls = null;
  }
  if (activeMpegts) {
    const player = activeMpegts;
    activeMpegts = null;
    try {
      if (typeof player._disableStatisticsReporter === 'function') player._disableStatisticsReporter();
    } catch (_) {}
    try { player.pause?.(); } catch (_) {}
    try { player.unload?.(); } catch (_) {}
    try { player.detachMediaElement?.(); } catch (_) {}
    try { player.destroy?.(); } catch (_) {}
  }
}

function isManagedPartyProxyUrl(url) {
  const s = String(url || '');
  return s.includes('/api/stream-video') || s.includes('/api/media/stream');
}

function getProxyStreamUrl(url, cacheBust = false) {
  const raw = String(url || '').trim();
  if (!raw) return '';
  if (raw.includes('/api/media/stream')) {
    return raw;
  }
  const isPriv = isIptvStreamUrl(raw);
  const bustToken = cacheBust === true ? `${Date.now()}` : cacheBust ? `${Date.now()}_${cacheBust}` : '';
  if (isManagedPartyProxyUrl(raw)) {
    let clean = raw.replace(/[&?]_r=[^&]+/g, '');
    if (isPriv) clean = withPrivateProxyParam(clean, true);
    if (!bustToken) return clean;
    return clean + (clean.includes('?') ? '&' : '?') + `_r=${bustToken}`;
  }
  const base = withPrivateProxyParam(`/api/stream-video?url=${encodeURIComponent(raw)}`, isPriv);
  return bustToken ? `${base}&_r=${bustToken}` : base;
}

async function probeStreamKind(probeUrl, timeoutMs = 4500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const target = probeUrl.includes('/api/stream-video') && !probeUrl.includes('_r=')
      ? getProxyStreamUrl(probeUrl, 'probe')
      : probeUrl;
    const isInternalApi = target.startsWith('/') || target.includes('/api/');
    const token = isInternalApi ? await getSupabaseAccessTokenSafe() : '';
    const baseHeaders = {
      Range: 'bytes=0-31',
      ...(isInternalApi && token ? { Authorization: `Bearer ${token}` } : {})
    };
    let res = await fetch(target, {
      method: 'GET',
      cache: 'no-store',
      credentials: isInternalApi ? 'same-origin' : 'omit',
      headers: baseHeaders,
      signal: controller.signal
    });
    if ((res.status === 401 || res.status === 403) && isInternalApi) {
      try { await res.body?.cancel?.(); } catch (_) {}
      const freshToken = await ensureVodGateSession(true);
      res = await fetch(target, {
        method: 'GET',
        cache: 'no-store',
        credentials: 'same-origin',
        headers: {
          Range: 'bytes=0-31',
          ...(freshToken ? { Authorization: `Bearer ${freshToken}` } : {})
        },
        signal: controller.signal
      });
    }
    if (res.status === 416 || res.status === 501 || res.status >= 500) {
      try { await res.body?.cancel?.(); } catch (_) {}
      if (res.status >= 500) {
        await new Promise((r) => setTimeout(r, 320));
      }
      const retryTarget = probeUrl.includes('/api/stream-video')
        ? getProxyStreamUrl(probeUrl, 'probe2')
        : probeUrl;
      const retryToken = isInternalApi ? await getSupabaseAccessTokenSafe() : '';
      res = await fetch(retryTarget, {
        method: 'GET',
        cache: 'no-store',
        credentials: isInternalApi ? 'same-origin' : 'omit',
        headers: isInternalApi && retryToken ? { Authorization: `Bearer ${retryToken}` } : {},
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
  return /\.mkv(\?|#|$)/i.test(String(cleanUrl || ''));
}

function getPreferredDirectHttpsUrl(cleanUrl) {
  if (!cleanUrl || cleanUrl.includes('/api/stream-video')) return '';
  if (/redetoons\.?|redetoon/i.test(cleanUrl)) return '';
  if (/\.(?:m3u8|ts|flv|mkv)(\?|#|$)/i.test(cleanUrl)) return '';
  const crossHost = getCrossHostHttpsFallbackUrl(cleanUrl);
  if (crossHost) return crossHost;
  try {
    const parsed = new URL(cleanUrl);
    if (parsed.protocol === 'http:') return '';
    if (isLikelyIptvVodUrl(cleanUrl)) return '';
  } catch (_) {
    return '';
  }
  return getDirectHttpsFallbackUrl(cleanUrl);
}

function buildVideoSourceCandidates(rawOriginalUrl, primarySrc, preferredProxyUrl = '') {
  const candidates = [];
  const pushUnique = (u) => {
    if (u && !candidates.includes(u)) candidates.push(u);
  };

  const normalized = normalizeMediaStreamUrl(rawOriginalUrl) || String(rawOriginalUrl || primarySrc || '').trim();
  if (!normalized) {
    pushUnique(primarySrc);
    pushUnique(preferredProxyUrl);
    return candidates;
  }

  const isHttpsPage = typeof window !== 'undefined' && window.location.protocol === 'https:';
  const isAwnagk = /awnagk\.gviudclrb\.com/i.test(normalized);
  const proxyUrl = preferredProxyUrl || getProxyStreamUrl(normalized, false);
  const fallbackProxyUrl = getProxyStreamUrl(normalized, false);
  const proxyRetry1 = getProxyStreamUrl(normalized, 1);
  const directHttpsUrl = getDirectHttpsFallbackUrl(normalized);
  const crossHostHttpsUrl = getCrossHostHttpsFallbackUrl(normalized);
  const alternateVodMirror = getAlternateVodMirrorUrl(normalized);
  const directHttpsPreferred = getPreferredDirectHttpsUrl(normalized);

  if (shouldPreferProxy(normalized) || isDirectHostPenalized(directHttpsPreferred)) {
    pushUnique(proxyUrl);
    pushUnique(fallbackProxyUrl);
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
      pushUnique(normalized);
    }
  } else {
    pushUnique(directHttpsPreferred);
    if (alternateVodMirror && !isAwnagk) {
      pushUnique(getProxyStreamUrl(alternateVodMirror, false));
    }
    pushUnique(proxyUrl);
    pushUnique(fallbackProxyUrl);
    if (directHttpsUrl) {
      pushUnique(directHttpsUrl);
    }
    if (crossHostHttpsUrl) {
      pushUnique(crossHostHttpsUrl);
    }
    pushUnique(proxyRetry1);
  }

  return candidates;
}

function waitForVideoPlayable(videoEl, timeoutMs = 8000) {
  return new Promise((resolve) => {
    if (!videoEl) {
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
}

async function diagnoseVideoProxyFailure(rawOriginalUrl, mediaError = null) {
  const cleanOriginal = normalizeMediaStreamUrl(rawOriginalUrl) || String(rawOriginalUrl || '').trim();
  if (!cleanOriginal) {
    return { ok: false, message: 'Não foi possível carregar este vídeo. Tente outro título ou link.' };
  }
  if (/\.ts(\?|#|$)/i.test(cleanOriginal) && !mpegts?.isSupported?.()) {
    return { ok: false, message: 'Este vídeo está em formato .TS incompatível com o navegador. Escolha outro título.' };
  }
  const errCode = Number(mediaError?.code || 0);
  const altMirror = getAlternateVodMirrorUrl(cleanOriginal);
  const probeTargets = [cleanOriginal];
  if (altMirror) probeTargets.push(altMirror);

  let lastStatus = 0;
  let sawHtml = false;
  for (let i = 0; i < probeTargets.length; i += 1) {
    const baseTarget = probeTargets[i];
    const diagAbort = new AbortController();
    const diagTimer = setTimeout(() => diagAbort.abort(), 7000);
    try {
      const diagToken = await getSupabaseAccessTokenSafe();
      const diagAuthHeaders = diagToken ? { Authorization: `Bearer ${diagToken}` } : {};
      let resp = await fetch(getProxyStreamUrl(baseTarget, i === 0 ? 'diag1' : 'diag_alt'), {
        method: 'GET',
        cache: 'no-store',
        credentials: 'same-origin',
        headers: { Range: 'bytes=0-63', ...diagAuthHeaders },
        signal: diagAbort.signal
      });
      if (resp.status === 401 || resp.status === 403) {
        try { await resp.body?.cancel?.(); } catch (_) {}
        const freshToken = await ensureVodGateSession(true);
        resp = await fetch(getProxyStreamUrl(baseTarget, 'diag_auth'), {
          method: 'GET',
          cache: 'no-store',
          credentials: 'same-origin',
          headers: {
            Range: 'bytes=0-63',
            ...(freshToken ? { Authorization: `Bearer ${freshToken}` } : {})
          },
          signal: diagAbort.signal
        });
      }
      if (resp.status === 416 || resp.status === 501 || resp.status === 404 || resp.status >= 500) {
        try { await resp.body?.cancel?.(); } catch (_) {}
        if (resp.status >= 500) {
          await new Promise((r) => setTimeout(r, 450));
        }
        const retryToken = await getSupabaseAccessTokenSafe();
        resp = await fetch(getProxyStreamUrl(baseTarget, 'diag2'), {
          method: 'GET',
          cache: 'no-store',
          credentials: 'same-origin',
          headers: retryToken ? { Authorization: `Bearer ${retryToken}` } : {},
          signal: diagAbort.signal
        });
        if (resp.status === 416 || resp.status === 501 || resp.status === 404) {
          try { await resp.body?.cancel?.(); } catch (_) {}
          resp = await fetch(getProxyStreamUrl(baseTarget, 'diag3'), {
            method: 'HEAD',
            cache: 'no-store',
            credentials: 'same-origin',
            headers: retryToken ? { Authorization: `Bearer ${retryToken}` } : {},
            signal: diagAbort.signal
          });
        }
      }
      const ctype = (resp.headers.get('content-type') || '').toLowerCase();
      if (resp.ok && !ctype.includes('text/html')) {
        let detectedKind = 'native';
        if (ctype.includes('mp2t')) detectedKind = 'mpegts';
        else if (ctype.includes('x-flv')) detectedKind = 'flv';
        else if (ctype.includes('mpegurl') || ctype.includes('m3u8')) detectedKind = 'hls';
        if (resp.body && typeof resp.body.getReader === 'function') {
          const reader = resp.body.getReader();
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
          try { await resp.body?.cancel?.(); } catch (_) {}
        }
        return {
          ok: true,
          kind: detectedKind,
          url: getProxyStreamUrl(baseTarget, 'rec'),
          message: ''
        };
      }
      lastStatus = resp.status;
      if (ctype.includes('text/html')) sawHtml = true;
      try { await resp.body?.cancel?.(); } catch (_) {}
    } catch (_) {
    } finally {
      clearTimeout(diagTimer);
    }
  }

  if ((sawHtml || lastStatus === 403 || lastStatus >= 500) && !cleanOriginal.includes('/api/media/stream')) {
    try {
      const resolveToken = await getSupabaseAccessTokenSafe();
      const resolveRes = await fetch(`/api/stream-video?mode=resolve&url=${encodeURIComponent(cleanOriginal)}`, {
        cache: 'no-store',
        credentials: 'same-origin',
        headers: resolveToken ? { Authorization: `Bearer ${resolveToken}` } : {}
      });
      if (resolveRes.ok) {
        const resolveData = await resolveRes.json();
        if (resolveData?.redirected && resolveData?.httpsUrl) {
          const resolvedKind = /\.m3u8(\?|#|$)/i.test(resolveData.httpsUrl) ? 'hls' : 'native';
          return { ok: true, kind: resolvedKind, url: resolveData.httpsUrl, message: '' };
        }
      }
    } catch (_) {}
  }

  if (sawHtml || lastStatus === 403 || lastStatus === 401) {
    return { ok: false, message: 'O servidor deste vídeo bloqueou ou expirou o acesso no momento. Tente outro título!' };
  }
  if (lastStatus >= 500 || lastStatus === 404 || lastStatus === 410) {
    return { ok: false, message: `Este vídeo está temporariamente fora do ar no servidor (${lastStatus}). Tente outro título!` };
  }
  if (errCode === 3) {
    return { ok: false, message: 'Erro ao decodificar este vídeo no navegador. Tente outro título ou link.' };
  }
  if (errCode === 4) {
    return { ok: false, message: 'Formato de vídeo não suportado neste navegador. Tente outro título ou link.' };
  }
  return { ok: false, message: 'Não foi possível reproduzir este vídeo. Tente outro título ou link.' };
}

async function attemptVideoPlayback(videoPlayer, targetTime = 0, seq = mediaLoadSeq) {
  if (!videoPlayer || isMobileTvRemoteMode || seq !== mediaLoadSeq) return false;

  const attemptKey = `${seq}:${videoPlayer.src || videoPlayer.currentSrc || ''}`;
  if (activePlaybackAttempt && activePlaybackAttempt.key === attemptKey) {
    return await activePlaybackAttempt.promise;
  }

  const runAttempt = (async () => {
    if (targetTime > 1) {
      if (videoPlayer.readyState >= 1) {
        try {
          videoPlayer.currentTime = targetTime;
        } catch (_) {}
      } else {
        const onMetaSeek = () => {
          if (seq === mediaLoadSeq) {
            try {
              videoPlayer.currentTime = targetTime;
            } catch (_) {}
          }
          videoPlayer.removeEventListener('loadedmetadata', onMetaSeek);
        };
        videoPlayer.addEventListener('loadedmetadata', onMetaSeek);
      }
    }

    if (videoPlayer.error) {
      return false;
    } else if (videoPlayer.readyState < 1) {
      await waitForVideoPlayable(videoPlayer, 8000);
    }

    if (seq !== mediaLoadSeq || videoPlayer.error || videoPlayer.style.display === 'none' || hasHostManuallyPaused) {
      return false;
    }

    if (!videoPlayer.paused) {
      updateAutoplayOverlayUi(videoPlayer.muted ? 'muted' : 'playing');
      return true;
    }

    try {
      videoPlayer.muted = false;
      await videoPlayer.play();
      updateAutoplayOverlayUi('playing');
      return true;
    } catch (err) {
      if (err?.name === 'AbortError' || seq !== mediaLoadSeq) return false;
      if (err?.name === 'NotAllowedError') {
        try {
          videoPlayer.muted = true;
          await videoPlayer.play();
          updateAutoplayOverlayUi('muted');
          return true;
        } catch (err2) {
          if (err2?.name === 'AbortError' || seq !== mediaLoadSeq) return false;
          updateAutoplayOverlayUi('blocked');
          return false;
        }
      }
      updateAutoplayOverlayUi('blocked');
      return false;
    }
  })();

  const tracker = { key: attemptKey, seq, promise: runAttempt };
  activePlaybackAttempt = tracker;
  try {
    return await runAttempt;
  } finally {
    if (activePlaybackAttempt === tracker) {
      activePlaybackAttempt = null;
    }
  }
}

function isDirectStreamUrl(url) {
  if (!url) return false;
  const clean = String(url).trim();
  const isDirectExt = /\.(mp4|webm|m3u8|ogv|ogg|mov|m4v|mkv|ts|flv)(\?|#|$)/i.test(clean);
  if (isDirectExt) return true;
  if (clean.includes('/api/stream-video') || clean.includes('/api/media/stream') || extractInternalPlayPath(clean) || /^\/(?:api\/)?play\//i.test(clean)) return true;
  if (clean.includes('youtube.com') || clean.includes('youtu.be')) return false;
  // Match player.html logic: only known iframe/embed players use <iframe>; all other streams (including http:// without SSL & extensionless CDNs) use resilient <video>
  const isKnownEmbed =
    /redetoons\.?|redetoon|\/cards\/|\.cards(?:\/|$)|\/embed\/|embed\.|player\.vimeo\.com|dailymotion\.com|twitch\.tv|streamtape|dood|mixdrop|filemoon/i.test(
      clean
    );
  if (isKnownEmbed && !/^http:\/\//i.test(clean)) {
    return false;
  }
  return true;
}

function attachNativeOrHlsSource(videoPlayer, srcToLoad, rawOriginalUrl, roomState, isAdminNow, seq = mediaLoadSeq, preferredProxyUrl = '') {
  if (!videoPlayer || seq !== mediaLoadSeq) return;
  destroyHlsPlayer();
  hideVideoRetryOverlay();
  showBufferingSpinner();

  try {
    videoPlayer.setAttribute('playsinline', '');
    videoPlayer.setAttribute('webkit-playsinline', '');
    videoPlayer.removeAttribute('referrerpolicy');
    videoPlayer.removeAttribute('crossorigin');
  } catch (_) {}

  const isHls =
    /\.m3u8(\?|#|$)/i.test(rawOriginalUrl || '') ||
    /\.m3u8(\?|#|$)/i.test(srcToLoad || '');
  const isTs = /\.(ts|flv)(\?|#|$)/i.test(rawOriginalUrl || '');

  const normalizedOriginal = normalizeMediaStreamUrl(rawOriginalUrl) || String(rawOriginalUrl || '').trim();
  const directHttpsFallback = getDirectHttpsFallbackUrl(normalizedOriginal);
  const alternateVodMirror = getAlternateVodMirrorUrl(normalizedOriginal);
  const directStreamFallback = directHttpsFallback || getCrossHostHttpsFallbackUrl(normalizedOriginal);
  const sourceCandidates = buildVideoSourceCandidates(rawOriginalUrl, srcToLoad, preferredProxyUrl);
  let candidateIdx = 0;
  const probedUrls = new Set();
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

  const armMetadataWatchdog = (src, extendedOnce = false, startBufEnd = 0) => {
    clearStallTimer();
    const isDirectAttempt = !isManagedPartyProxyUrl(src);
    const hasFallback = candidateIdx + 1 < sourceCandidates.length;
    const waitMs = extendedOnce
      ? (isDirectAttempt ? 2500 : 5000)
      : (hasFallback ? (isDirectAttempt ? 4000 : 12000) : 20000);
    activeStallTimer = setTimeout(() => {
      if (seq !== mediaLoadSeq) return;
      const latest = window._lastRoomState || roomState;
      const intentionallyPaused = latest?.is_playing === false || hasHostManuallyPaused;
      if (videoPlayer.readyState >= 1 && !videoPlayer.error && (videoPlayer.paused || intentionallyPaused)) {
        hideBufferingSpinner();
        return;
      }
      const blockedEl = document.getElementById('autoplayPlayOverlay');
      if (!videoPlayer.error && blockedEl && !blockedEl.classList.contains('hidden')) {
        hideBufferingSpinner();
        return;
      }
      if (videoPlayer.readyState < 2 && !videoPlayer.error) {
        const curBufEnd = getBufferedEnd(videoPlayer);
        const madeBufProgress = curBufEnd > startBufEnd + 0.05;
        if (!extendedOnce && (madeBufProgress || (!isDirectAttempt && videoPlayer.networkState === 2))) {
          armMetadataWatchdog(src, true, curBufEnd);
          return;
        }
        if (isDirectAttempt) {
          markDirectHostPenalized(src);
        }
        advanceCandidate(true);
      } else {
        hideBufferingSpinner();
      }
    }, waitMs);
  };

  const syncAfterMount = () => {
    if (seq !== mediaLoadSeq || isMobileTvRemoteMode) return;
    const latest = window._lastRoomState || roomState;
    const adminNow = getCtx().isAdmin;
    if (adminNow) {
      if (latest?.is_playing !== false && !hasHostManuallyPaused) {
        attemptVideoPlayback(videoPlayer, Number(latest?.playback_position || 0), seq);
      } else {
        hideBufferingSpinner();
      }
    } else if (latest) {
      syncParticipantPlayer(latest);
    }
  };

  const mountNativeSrc = (nextSrc) => {
    if (seq !== mediaLoadSeq) return;
    hideVideoRetryOverlay();
    activePlaybackAttempt = null;
    showBufferingSpinner();
    armMetadataWatchdog(nextSrc);
    videoPlayer.onerror = () => advanceCandidate(false);
    videoPlayer.src = nextSrc;
    videoPlayer.load();
    syncAfterMount();
  };

  const reportTotalFailure = async (mediaErr = null) => {
    if (seq !== mediaLoadSeq) return;
    const diag = await diagnoseVideoProxyFailure(rawOriginalUrl, mediaErr);
    if (seq !== mediaLoadSeq) return;
    if (diag.ok && diag.url && !autoRecoveredOnce) {
      autoRecoveredOnce = true;
      if (diag.kind === 'hls' && mountHls(diag.url)) return;
      if ((diag.kind === 'mpegts' || diag.kind === 'flv') && mpegts?.isSupported?.() && startMpegts(diag.kind, diag.url)) return;
      mountNativeSrc(diag.url);
      return;
    }
    hideBufferingSpinner();
    const playBtn = document.getElementById('playBtn');
    if (playBtn) playBtn.innerHTML = '<i class="fas fa-play text-xs"></i>';
    const msg = diag.message || 'Não foi possível reproduzir este vídeo. Tente outro título ou link.';
    showToast(msg);
    showVideoRetryOverlay(msg, () => {
      if (seq !== mediaLoadSeq) return;
      const latest = window._lastRoomState || roomState;
      const internalPlayPath = extractInternalPlayPath(latest?.media_url || lastOriginalMediaUrl);
      if (internalPlayPath) {
        currentLoadedMediaId = null;
        currentLoadedMediaUrl = null;
        applyRoomMediaState(latest, roomUuid, getCtx().isAdmin, channel);
        return;
      }
      const adminNow = getCtx().isAdmin;
      const retrySrc = getProxyStreamUrl(normalizedOriginal || rawOriginalUrl, 'manual');
      ensureVodGateSession(true).finally(() => {
        if (seq !== mediaLoadSeq) return;
        attachNativeOrHlsSource(videoPlayer, retrySrc, rawOriginalUrl, latest, adminNow, seq);
      });
    });
  };

  const mountHls = (hlsSrc) => {
    if (seq !== mediaLoadSeq || !Hls.isSupported()) return false;
    destroyHlsPlayer();
    hideVideoRetryOverlay();
    try {
      videoPlayer.pause();
      videoPlayer.removeAttribute('src');
      videoPlayer.load();
    } catch (_) {}
    showBufferingSpinner();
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
    activeHls.attachMedia(videoPlayer);
    activeHls.on(Hls.Events.MANIFEST_PARSED, () => {
      if (seq !== mediaLoadSeq) return;
      hideVideoRetryOverlay();
      hideBufferingSpinner();
      syncAfterMount();
    });
    activeHls.on(Hls.Events.ERROR, (_event, data) => {
      if (!data?.fatal || seq !== mediaLoadSeq) return;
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
          if (seq !== mediaLoadSeq || !activeHls) return;
          try {
            activeHls.startLoad();
          } catch (_) {}
        }, hlsNetRecoverCount * 450);
        return;
      }
      if (candidateIdx + 1 < sourceCandidates.length) {
        candidateIdx += 1;
        const nextHlsSrc = sourceCandidates[candidateIdx];
        setTimeout(() => {
          if (seq !== mediaLoadSeq) return;
          mountHls(nextHlsSrc);
        }, 450);
      } else {
        destroyHlsPlayer();
        reportTotalFailure(videoPlayer.error);
      }
    });
    return true;
  };

  const startMpegts = (kind = 'mpegts', tsUrlOverride = '') => {
    destroyHlsPlayer();
    hideVideoRetryOverlay();
    if (seq !== mediaLoadSeq || !mpegts?.isSupported?.()) return false;
    try {
      videoPlayer.pause();
      videoPlayer.removeAttribute('src');
      videoPlayer.load();
    } catch (_) {}
    const proxyTsUrl = tsUrlOverride || getProxyStreamUrl(rawOriginalUrl);
    try {
      showBufferingSpinner();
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
      const onMpegtsError = () => {
        if (activeMpegts !== player || seq !== mediaLoadSeq) return;
        try {
          if (typeof player._disableStatisticsReporter === 'function') player._disableStatisticsReporter();
        } catch (_) {}
        setTimeout(() => {
          if (activeMpegts === player) destroyHlsPlayer();
          if (seq !== mediaLoadSeq) return;
          if (!proxyTsUrl.includes('_r=')) {
            if (startMpegts(kind, getProxyStreamUrl(rawOriginalUrl, 1))) return;
          }
          if (alternateVodMirror) {
            const altUrl = getProxyStreamUrl(alternateVodMirror, false);
            if (proxyTsUrl !== altUrl && startMpegts(kind, altUrl)) return;
          }
          if (directStreamFallback && proxyTsUrl !== directStreamFallback) {
            if (startMpegts(kind, directStreamFallback)) return;
          }
          reportTotalFailure(videoPlayer.error);
        }, 550);
      };
      if (mpegts.Events?.ERROR) player.on(mpegts.Events.ERROR, onMpegtsError);
      if (mpegts.Events?.ERROR !== 'error') player.on('error', onMpegtsError);
      player.attachMediaElement(videoPlayer);
      player.load();
      syncAfterMount();
      return true;
    } catch (_) {
      destroyHlsPlayer();
      hideBufferingSpinner();
      return false;
    }
  };

  const tryProbeAndMountStream = async (targetUrl, timeoutMs = 4500) => {
    if (!targetUrl || probedUrls.has(targetUrl)) return false;
    probedUrls.add(targetUrl);
    const kind = await probeStreamKind(targetUrl, timeoutMs);
    if (seq !== mediaLoadSeq) return true;
    if (kind === 'hls' && mountHls(targetUrl)) return true;
    if ((kind === 'mpegts' || kind === 'flv') && mpegts?.isSupported?.() && startMpegts(kind, targetUrl)) return true;
    return false;
  };

  const advanceCandidate = async (fromWatchdog = false) => {
    if (seq !== mediaLoadSeq || videoRecoveryInFlight || advancingCandidate) return;
    advancingCandidate = true;
    try {
      clearStallTimer();
      const curPos = Number(videoPlayer.currentTime || 0);
      if (Number.isFinite(curPos) && curPos > 2) {
        resumeTimeSec = curPos;
      }
      const mediaErr = videoPlayer.error;
      const errCode = Number(mediaErr?.code || 0);
      const failingUrl = sourceCandidates[candidateIdx] || getProxyStreamUrl(rawOriginalUrl);
      if (failingUrl && !failingUrl.includes('/api/stream-video')) {
        markDirectHostPenalized(failingUrl);
      }
      try {
        videoPlayer.pause();
        videoPlayer.removeAttribute('src');
        videoPlayer.load();
      } catch (_) {}
      const hasMoreCandidates = candidateIdx + 1 < sourceCandidates.length;

      const shouldProbeFailing =
        rawOriginalUrl &&
        !fromWatchdog &&
        isManagedPartyProxyUrl(failingUrl) &&
        !failingUrl.includes('_r=') &&
        (errCode === 3 || errCode === 4 || failingUrl.includes('/api/media/stream'));

      if (shouldProbeFailing) {
        const probeTimeout = !hasMoreCandidates ? 4500 : 2500;
        if (await tryProbeAndMountStream(failingUrl, probeTimeout)) {
          mpegtsTriedForSeq = seq;
          return;
        }
      }
      if (seq !== mediaLoadSeq) return;

      if (
        normalizedOriginal &&
        failingUrl.includes('/api/stream-video') &&
        !probedUrls.has('__resolved_https_redirect__') &&
        !/\.(?:ts|flv)(\?|#|$)/i.test(normalizedOriginal)
      ) {
        probedUrls.add('__resolved_https_redirect__');
        try {
          const resolveToken = await getSupabaseAccessTokenSafe();
          const resolveRes = await fetch(`/api/stream-video?mode=resolve&url=${encodeURIComponent(normalizedOriginal)}`, {
            cache: 'no-store',
            credentials: 'same-origin',
            headers: resolveToken ? { Authorization: `Bearer ${resolveToken}` } : {}
          });
          if (resolveRes.ok) {
            const resolveData = await resolveRes.json();
            const resolvedHttps = resolveData?.httpsUrl;
            if (resolvedHttps && (resolveData?.redirected || resolvedHttps !== directHttpsFallback)) {
              const toInsert = [];
              if (!sourceCandidates.includes(resolvedHttps)) toInsert.push(resolvedHttps);
              if (directHttpsFallback && directHttpsFallback !== resolvedHttps && !sourceCandidates.includes(directHttpsFallback)) {
                toInsert.push(directHttpsFallback);
              }
              if (toInsert.length > 0) {
                sourceCandidates.splice(candidateIdx + 1, 0, ...toInsert);
              }
              if (resolveData?.redirected) {
                const targetIdx = sourceCandidates.indexOf(resolvedHttps);
                if (targetIdx > candidateIdx) {
                  candidateIdx = targetIdx;
                  if (/\.m3u8(\?|#|$)/i.test(resolvedHttps) && mountHls(resolvedHttps)) return;
                  mountNativeSrc(resolvedHttps);
                  return;
                }
              }
            }
          }
        } catch (_) {}
      }
      if (seq !== mediaLoadSeq) return;

      if (candidateIdx + 1 < sourceCandidates.length) {
        candidateIdx += 1;
        const nextSrc = sourceCandidates[candidateIdx];
        videoFallbackTriedForUrl = rawOriginalUrl || '';
        if (nextSrc.includes('_r=')) {
          videoProxyRetryCount += 1;
          showBufferingSpinner();
          const backoffMs = nextSrc.includes('_2') ? 1050 : 550;
          await new Promise((r) => setTimeout(r, backoffMs));
          if (seq !== mediaLoadSeq) return;
        }
        if (/\.m3u8(\?|#|$)/i.test(nextSrc) && mountHls(nextSrc)) return;
        mountNativeSrc(nextSrc);
        return;
      }

      if (rawOriginalUrl && (!mediaErr || fromWatchdog)) {
        if (await tryProbeAndMountStream(getProxyStreamUrl(rawOriginalUrl, 'p1'), 3500)) {
          mpegtsTriedForSeq = seq;
          return;
        }
        if (alternateVodMirror && (await tryProbeAndMountStream(getProxyStreamUrl(alternateVodMirror, 'p2'), 3500))) {
          mpegtsTriedForSeq = seq;
          return;
        }
        if (directStreamFallback && directStreamFallback.includes('/api/stream-video') && (await tryProbeAndMountStream(directStreamFallback, 3500))) {
          mpegtsTriedForSeq = seq;
          return;
        }
      }
      if (seq !== mediaLoadSeq) return;

      await reportTotalFailure(mediaErr);
    } finally {
      if (seq === mediaLoadSeq) advancingCandidate = false;
    }
  };

  videoPlayer._pkOnMetaSeek = () => {
    if (seq !== mediaLoadSeq) return;
    if (resumeTimeSec > 2 && (!videoPlayer.currentTime || Math.abs(videoPlayer.currentTime - resumeTimeSec) > 1.5)) {
      const targetResume = resumeTimeSec;
      resumeTimeSec = 0;
      try {
        videoPlayer.currentTime = targetResume;
      } catch (_) {}
    }
  };

  videoPlayer._pkScheduleStall = () => {
    if (seq !== mediaLoadSeq) return;
    if (activeWaitingTimer) {
      clearTimeout(activeWaitingTimer);
      activeWaitingTimer = null;
    }
    if (!videoPlayer.paused && !videoPlayer.ended && videoPlayer.readyState < 3) {
      const snapTime = Number(videoPlayer.currentTime || 0);
      const snapBuf = getBufferedEnd(videoPlayer);
      activeWaitingTimer = setTimeout(() => {
        activeWaitingTimer = null;
        if (seq !== mediaLoadSeq) return;
        if (!videoPlayer.paused && !videoPlayer.ended && videoPlayer.readyState < 3) {
          const nowTime = Number(videoPlayer.currentTime || 0);
          const nowBuf = getBufferedEnd(videoPlayer);
          const noProgress = Math.abs(nowTime - snapTime) < 0.1 && nowBuf <= snapBuf + 0.2;
          if (noProgress && candidateIdx + 1 < sourceCandidates.length) {
            advanceCandidate(true);
          } else if (!noProgress) {
            videoPlayer._pkScheduleStall?.();
          } else {
            hideBufferingSpinner();
          }
        }
      }, 10000);
    }
  };

  if (isTs && mpegts?.isSupported?.()) {
    (async () => {
      const proxyUrl = getProxyStreamUrl(rawOriginalUrl);
      const probeTargets = [proxyUrl];
      if (alternateVodMirror) probeTargets.push(getProxyStreamUrl(alternateVodMirror));
      for (const targetUrl of probeTargets) {
        if (seq !== mediaLoadSeq) return;
        probedUrls.add(targetUrl);
        const kind = await probeStreamKind(targetUrl, 3500);
        if (seq !== mediaLoadSeq) return;
        if (kind === 'hls' && mountHls(targetUrl)) return;
        if ((kind === 'mpegts' || kind === 'flv') && startMpegts(kind, targetUrl)) return;
        if (kind === 'native') {
          const idx = sourceCandidates.indexOf(targetUrl);
          if (idx >= 0) candidateIdx = idx;
          mountNativeSrc(targetUrl);
          return;
        }
      }
      mountNativeSrc(sourceCandidates[0] || srcToLoad);
    })();
    return;
  }

  if (isHls && Hls.isSupported() && !videoPlayer.canPlayType('application/vnd.apple.mpegurl')) {
    if (mountHls(sourceCandidates[0])) return;
  }

  mountNativeSrc(sourceCandidates[0]);
}

function clearActiveMediaInfo() {
  activeMediaInfoSeq += 1;
  activeMediaInfoKey = '';
  const metaRow = document.getElementById('activeMediaMetaRow');
  const toggleBtn = document.getElementById('toggleMediaInfoBtn');
  const drawer = document.getElementById('activeMediaInfoDrawer');
  const chips = document.getElementById('activeMediaInfoChips');
  const synopsis = document.getElementById('activeMediaSynopsis');
  if (metaRow) {
    metaRow.innerHTML = '';
    metaRow.classList.add('hidden');
    metaRow.classList.remove('flex');
  }
  if (toggleBtn) {
    toggleBtn.classList.add('hidden');
    toggleBtn.classList.remove('inline-flex');
    toggleBtn.setAttribute('aria-expanded', 'false');
  }
  if (drawer) drawer.classList.add('hidden');
  if (chips) chips.innerHTML = '';
  if (synopsis) synopsis.textContent = '';
}

function renderActiveMediaInfoUi(info) {
  const metaRow = document.getElementById('activeMediaMetaRow');
  const toggleBtn = document.getElementById('toggleMediaInfoBtn');
  const chips = document.getElementById('activeMediaInfoChips');
  const synopsis = document.getElementById('activeMediaSynopsis');
  if (!metaRow || !toggleBtn || !chips || !synopsis) return;

  const year = String(info?.year || '').trim();
  const duration = String(info?.duration || '').trim();
  const rating = Number(info?.rating || 0);
  const ratingStr = Number.isFinite(rating) && rating > 0 ? rating.toFixed(1) : '';
  const genre = String(info?.genre || '').trim();
  const episodeBadge = String(info?.episodeBadge || '').trim();
  const plot = String(info?.plot || '').trim();

  const compactParts = [];
  if (episodeBadge) compactParts.push(episodeBadge);
  if (year) compactParts.push(year);
  if (duration) compactParts.push(duration);
  if (ratingStr) compactParts.push(`★ ${ratingStr}`);
  if (genre) compactParts.push(genre.split(',')[0].trim());

  metaRow.innerHTML = '';
  if (compactParts.length > 0) {
    compactParts.forEach((part, idx) => {
      if (idx > 0) {
        const dot = document.createElement('span');
        dot.className = 'text-gray-600';
        dot.textContent = '•';
        metaRow.appendChild(dot);
      }
      const span = document.createElement('span');
      span.className = part.startsWith('★') ? 'text-amber-400 font-bold' : '';
      span.textContent = part;
      metaRow.appendChild(span);
    });
    metaRow.classList.remove('hidden');
    metaRow.classList.add('flex');
  } else {
    metaRow.classList.add('hidden');
    metaRow.classList.remove('flex');
  }

  chips.innerHTML = '';
  const chipList = [
    episodeBadge ? { text: episodeBadge, cls: 'bg-[#0063e5]/20 text-sky-300 border-[#0063e5]/40' } : null,
    ratingStr ? { text: `★ ${ratingStr}`, cls: 'bg-amber-500/15 text-amber-300 border-amber-500/30' } : null,
    year ? { text: year, cls: 'bg-white/10 text-gray-200 border-white/15' } : null,
    duration ? { text: duration, cls: 'bg-white/10 text-gray-200 border-white/15' } : null,
    genre ? { text: genre, cls: 'bg-white/10 text-gray-300 border-white/15' } : null
  ].filter(Boolean);

  chipList.forEach((chip) => {
    const badge = document.createElement('span');
    badge.className = `px-2 py-0.5 rounded border font-semibold ${chip.cls}`;
    badge.textContent = chip.text;
    chips.appendChild(badge);
  });

  synopsis.textContent = plot || '';
  const hasDrawerContent = Boolean(plot || chipList.length > 0);
  if (hasDrawerContent) {
    toggleBtn.classList.remove('hidden');
    toggleBtn.classList.add('inline-flex');
  } else {
    toggleBtn.classList.add('hidden');
    toggleBtn.classList.remove('inline-flex');
  }
}

async function refreshActiveMediaInfo(roomState) {
  if (!roomState || !roomState.media_url) {
    clearActiveMediaInfo();
    return;
  }

  const hints = extractMediaMetaHints(roomState);
  const infoKey = `${hints.rawId}|${hints.playId}|${hints.muviId}|${hints.tmdbId}|${hints.title}`;
  if (infoKey === activeMediaInfoKey) return;

  activeMediaInfoKey = infoKey;
  activeMediaInfoSeq += 1;
  const seq = activeMediaInfoSeq;

  const cached = activeMediaInfoCache.get(infoKey);
  if (cached) {
    renderActiveMediaInfoUi(cached);
    return;
  }

  const allMovies = getCtx().allMovies || [];
  const matchedItem = allMovies.find((m) => {
    if (!m) return false;
    if (hints.rawId && String(m.id || '') === hints.rawId) return true;
    if (hints.muviId && String(m.muvi_id || '') === hints.muviId) return true;
    if (hints.seriesId && m.isSerie && String(m.muvi_id || '') === hints.seriesId) return true;
    if (hints.tmdbId && String(m.tmdb_id || '') === hints.tmdbId && (hints.type === 'series' ? m.isSerie : !m.isSerie)) return true;
    return false;
  }) || null;

  const tmdbId = hints.tmdbId || (matchedItem?.tmdb_id ? String(matchedItem.tmdb_id) : '');
  const muviId = hints.muviId || (!matchedItem?.isSerie && matchedItem?.muvi_id ? String(matchedItem.muvi_id) : '');
  const seriesId = hints.seriesId || (matchedItem?.isSerie && matchedItem?.muvi_id ? String(matchedItem.muvi_id) : '');
  const episodeBadge = hints.seasonNum > 0 && hints.episodeNum > 0 ? `T${hints.seasonNum} · E${hints.episodeNum}` : '';

  const baseInfo = {
    year: '',
    duration: '',
    rating: Number(matchedItem?.rating || 0) || 0,
    genre: hints.category || matchedItem?.categoria || '',
    episodeBadge,
    plot: ''
  };
  if (baseInfo.rating || baseInfo.genre || baseInfo.episodeBadge) {
    renderActiveMediaInfoUi(baseInfo);
  }

  const token = await getSupabaseAccessTokenSafe(false);
  const headers = token ? { Authorization: `Bearer ${token}` } : {};

  if (hints.type === 'movie' && muviId) {
    let vodData = null;
    try {
      if (window.PKCatalog?.fetchVodInfo) {
        vodData = await window.PKCatalog.fetchVodInfo(muviId).catch(() => null);
      }
      if (!vodData?.info) {
        const res = await fetch(`/api/muvi/vod-info/${encodeURIComponent(muviId)}`, { headers, credentials: 'same-origin' });
        if (res.ok) vodData = await res.json().catch(() => null);
      }
      if (!vodData?.info) {
        const res = await fetch(`/api/redemuvi?action=vod-info&vod_id=${encodeURIComponent(muviId)}`, { credentials: 'same-origin' });
        if (res.ok) vodData = await res.json().catch(() => null);
      }
    } catch (_) {}

    if (vodData?.info) {
      const vi = vodData.info;
      const releaseStr = String(vi.releasedate || vi.releaseDate || vi.release_date || '').trim();
      const yearMatch = releaseStr.match(/\b(19|20)\d{2}\b/);
      if (yearMatch) baseInfo.year = yearMatch[0];
      const durMin = Math.round(Number(vi.duration_secs || 0) / 60) || parseInt(String(vi.duration || '').replace(/\D+/g, ''), 10) || 0;
      if (durMin > 0 && !baseInfo.duration) {
        const h = Math.floor(durMin / 60);
        const m = durMin % 60;
        baseInfo.duration = h > 0 ? `${h}h ${m}min` : `${m}min`;
      } else if (typeof vi.duration === 'string' && vi.duration.trim()) {
        baseInfo.duration = vi.duration.trim();
      }
      if (!baseInfo.rating && Number(vi.rating || 0) > 0) {
        baseInfo.rating = Number(vi.rating);
      }
      if (vi.genre) baseInfo.genre = String(vi.genre).trim();
      if (vi.plot || vi.description) baseInfo.plot = String(vi.plot || vi.description).trim();
    }
  } else if (hints.type === 'series' && (tmdbId || seriesId)) {
    let epRes = null;
    try {
      if (window.PKCatalog?.fetchSeriesEpisodes) {
        epRes = await window.PKCatalog.fetchSeriesEpisodes({ tmdb_id: tmdbId, muvi_id: seriesId, isSerie: true }).catch(() => null);
      }
      if (!epRes?.info && (tmdbId || seriesId)) {
        const qs = new URLSearchParams();
        if (tmdbId) qs.set('tmdb_id', tmdbId);
        if (seriesId) qs.set('series_id', seriesId);
        const r = await fetch(`/api/redemuvi?action=series-episodes&${qs.toString()}`, { credentials: 'same-origin' });
        if (r.ok) epRes = await r.json().catch(() => null);
      }
    } catch (_) {}
    if (epRes?.info) {
      const si = epRes.info;
      const releaseStr = String(si.releaseDate || '').trim();
      const yearMatch = releaseStr.match(/\b(19|20)\d{2}\b/);
      if (yearMatch) baseInfo.year = yearMatch[0];
      if (!baseInfo.rating && Number(si.rating || 0) > 0) baseInfo.rating = Number(si.rating);
      if (si.genre) baseInfo.genre = String(si.genre).trim();
      if (si.plot) baseInfo.plot = String(si.plot).trim();
    }
  }

  if (tmdbId && (!baseInfo.plot || !baseInfo.year) && window.PKCatalog?.fetchTmdbDetails) {
    try {
      const tmdb = await window.PKCatalog.fetchTmdbDetails(hints.type === 'series' ? 'tv' : 'movie', tmdbId);
      if (tmdb) {
        const dateStr = String(tmdb.release_date || tmdb.first_air_date || '').trim();
        if (!baseInfo.year && dateStr.length >= 4) baseInfo.year = dateStr.slice(0, 4);
        if (!baseInfo.plot && tmdb.overview) baseInfo.plot = String(tmdb.overview).trim();
        if (!baseInfo.rating && Number(tmdb.vote_average || 0) > 0) baseInfo.rating = Number(tmdb.vote_average);
        if (!baseInfo.duration && Number(tmdb.runtime || 0) > 0) {
          const h = Math.floor(tmdb.runtime / 60);
          const m = tmdb.runtime % 60;
          baseInfo.duration = h > 0 ? `${h}h ${m}min` : `${m}min`;
        }
        if (Array.isArray(tmdb.genres) && tmdb.genres.length > 0) {
          baseInfo.genre = tmdb.genres.slice(0, 3).map((g) => g.name).filter(Boolean).join(', ');
        }
      }
    } catch (_) {}
  }

  if (seq !== activeMediaInfoSeq) return;
  activeMediaInfoCache.set(infoKey, baseInfo);
  renderActiveMediaInfoUi(baseInfo);
}

async function resolvePlayEndpointWithFallback(playPath, roomUuid) {
  const sep = playPath.includes('?') ? '&' : '?';
  const ridParam = roomUuid && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(roomUuid))
    ? `&rid=${encodeURIComponent(roomUuid)}`
    : '';
  const playEndpoint = `${playPath}${sep}mode=json${ridParam}`;

  let token = await getSupabaseAccessTokenSafe(false);
  if (!token) {
    await new Promise((r) => setTimeout(r, 200));
    token = await getSupabaseAccessTokenSafe(true);
  }
  const makeHeaders = (t) => (t ? { Authorization: `Bearer ${t}` } : {});
  let primaryStatus = 0;
  let primaryErrorMsg = '';

  try {
    let resp = await fetch(playEndpoint, {
      cache: 'no-store',
      credentials: 'same-origin',
      headers: makeHeaders(token)
    });
    if (resp.status === 401) {
      const freshToken = await getSupabaseAccessTokenSafe(true);
      if (freshToken && freshToken !== token) {
        resp = await fetch(playEndpoint, {
          cache: 'no-store',
          credentials: 'same-origin',
          headers: makeHeaders(freshToken)
        });
      }
    }
    primaryStatus = resp.status;
    const data = await resp.json().catch(() => null);
    if (resp.ok && data?.url) {
      return data;
    }
    primaryErrorMsg = data?.error || '';
  } catch (err) {
    primaryErrorMsg = err?.message || '';
  }

  // Fallback direto para /api/redemuvi?action=play quando /api/play/* falhar (ex.: HTTP 500/502 ou serverless sem sessão)
  const hints = extractMediaMetaHints({ media_url: playPath });
  if (hints.playId) {
    const muviPlayQs = new URLSearchParams({
      action: 'play',
      type: hints.type === 'series' ? 'series' : 'movie',
      id: hints.playId,
      ext: hints.ext || 'mp4',
      mode: 'json'
    });
    try {
      const fallbackRes = await fetch(`/api/redemuvi?${muviPlayQs.toString()}`, {
        cache: 'no-store',
        credentials: 'same-origin'
      });
      const fallbackData = await fallbackRes.json().catch(() => null);
      if (fallbackRes.ok && fallbackData?.url) {
        return {
          ok: true,
          url: fallbackData.url,
          directUrl: fallbackData.directUrl || fallbackData.url,
          proxyUrl: ''
        };
      }
      if (!primaryErrorMsg && fallbackData?.error) {
        primaryErrorMsg = fallbackData.error;
      }
    } catch (_) {}

    if (typeof window !== 'undefined' && window.PKCatalog?.resolvePlayUrl) {
      const resolvedUrl = await window.PKCatalog.resolvePlayUrl({
        isSerie: hints.type === 'series',
        episode_id: hints.type === 'series' ? hints.playId : '',
        muvi_id: hints.playId,
        ext: hints.ext || 'mp4'
      }).catch(() => '');
      if (resolvedUrl) {
        return { ok: true, url: resolvedUrl, directUrl: resolvedUrl, proxyUrl: '' };
      }
    }
  }

  throw new Error(primaryErrorMsg || (primaryStatus ? `Erro HTTP ${primaryStatus} ao abrir vídeo` : 'Link de reprodução indisponível.'));
}

export function applyRoomMediaState(roomState, roomUuid, isAdminNow, channel = null) {
  window._lastRoomState = roomState || null;

  const videoPlayer = document.getElementById('nativeVideo');
  const iframePlayer = document.getElementById('mainIframe');
  const youtubePlayerWrapper = document.getElementById('youtubePlayerWrapper');
  const iframeOverlay = document.getElementById('iframeOverlay');
  const playerPlaceholder = document.getElementById('playerPlaceholder');
  const activeMediaTitle = document.getElementById('activeMediaTitle');
  const customControls = document.getElementById('customControls');
  const syncIndicator = document.getElementById('syncIndicator');
  const playBtn = document.getElementById('playBtn');

  if (!roomState || !roomState.media_url) {
    mediaLoadSeq += 1;
    pendingMediaResolveSeq = -1;
    currentLoadedMediaId = null;
    currentLoadedMediaUrl = null;
    currentLoadedPlayerType = null;
    currentSyncIsAdmin = null;
    hasHostManuallyPaused = false;
    lastOriginalMediaUrl = '';
    videoFallbackTriedForUrl = '';
    videoProxyRetryCount = 0;
    videoRecoveryInFlight = false;
    activePlaybackAttempt = null;
    mpegtsTriedForSeq = -1;
    destroyHlsPlayer();
    hideBufferingSpinner();
    hideVideoRetryOverlay();
    updateAutoplayOverlayUi('hidden');
    clearActiveMediaInfo();
    setIframeHoverZonesInteractive(false);
    if (activeMediaTitle) activeMediaTitle.textContent = 'Nenhuma mídia selecionada';
    if (playerPlaceholder) playerPlaceholder.classList.remove('hidden');
    if (videoPlayer) {
      videoPlayer.onerror = null;
      videoPlayer.style.display = 'none';
      videoPlayer.pause();
      videoPlayer.removeAttribute('src');
      videoPlayer.load();
    }
    if (iframePlayer) {
      iframePlayer.style.display = 'none';
      try { iframePlayer.src = 'about:blank'; } catch (_) {}
      iframePlayer.removeAttribute('src');
    }
    destroyPlayerSync();
    destroyYtPlayer();
    if (iframeOverlay) iframeOverlay.classList.add('hidden');
    if (customControls) customControls.style.display = 'none';
    syncTvRemoteOverlayUi();
    scheduleTvSync();
    return;
  }

  if (activeMediaTitle) activeMediaTitle.textContent = roomState.media_title || 'Mídia Ativa';
  refreshActiveMediaInfo(roomState).catch(() => {});
  if (playerPlaceholder) {
    playerPlaceholder.innerHTML = `
      <i class="fas fa-photo-video text-4xl md:text-5xl text-zinc-600 mb-2 md:mb-3"></i>
      <h3 class="text-base md:text-lg font-bold mb-1">Nenhum Filme Ativo</h3>
      <p class="text-gray-400 text-[11px] md:text-xs max-w-sm">O ADMIN precisa escolher um filme ou episódio para que a Watch Party comece!</p>
    `;
    playerPlaceholder.classList.add('hidden');
  }

  remoteIsPlaying = Boolean(roomState.is_playing);
  remoteBasePos = Number(roomState.playback_position) || 0;
  remoteUpdatedAt = Date.now();

  if (customControls) {
    customControls.classList.remove('pk-embed-controls-mode');
  }

  const storedRawUrl =
    normalizeMediaStreamUrl(roomState.media_url) ||
    safeHttpUrl(extractSrcIfIframe(roomState.media_url), '');
  if (!storedRawUrl) return;

  const originalRawUrl = storedRawUrl;
  lastOriginalMediaUrl = originalRawUrl;

  let cleanUrl = formatEmbedUrl(originalRawUrl);
  const mediaId = roomState.media_id || cleanUrl;

  const isYouTube =
    roomState.player_type === 'youtube' ||
    ((cleanUrl.includes('youtube.com') || cleanUrl.includes('youtu.be')) &&
      !/\.(mp4|webm|m3u8|ogv|ogg|mov|m4v|mkv|ts|flv)(\?|#|$)/i.test(cleanUrl));
  const isDirectVideo =
    !isYouTube && (roomState.player_type === 'html5' || isDirectStreamUrl(cleanUrl));

  if (
    isDirectVideo &&
    shouldPreferProxy(originalRawUrl) &&
    !cleanUrl.includes('/api/stream-video')
  ) {
    cleanUrl = getProxyStreamUrl(originalRawUrl);
  }

  const playerType = isDirectVideo ? 'html5' : isYouTube ? 'youtube' : 'iframe';

  if (
    currentLoadedMediaId !== mediaId ||
    currentLoadedMediaUrl !== cleanUrl ||
    currentLoadedPlayerType !== playerType
  ) {
    mediaLoadSeq += 1;
    const thisLoadSeq = mediaLoadSeq;
    pendingMediaResolveSeq = -1;
    currentLoadedMediaId = mediaId;
    currentLoadedMediaUrl = cleanUrl;
    currentLoadedPlayerType = playerType;
    currentSyncIsAdmin = isAdminNow;
    hasHostManuallyPaused = false;
    videoFallbackTriedForUrl = '';
    videoProxyRetryCount = 0;
    videoRecoveryInFlight = false;
    activePlaybackAttempt = null;
    mpegtsTriedForSeq = -1;
    updateAutoplayOverlayUi('hidden');

    if (isDirectVideo) {
      setIframeHoverZonesInteractive(false);
      destroyYtPlayer();
      destroyHlsPlayer();
      if (iframePlayer) {
        iframePlayer.style.display = 'none';
        try { iframePlayer.src = 'about:blank'; } catch (_) {}
        iframePlayer.removeAttribute('src');
      }
      if (iframeOverlay) iframeOverlay.classList.add('hidden');
      if (customControls) {
        customControls.classList.remove('pk-embed-controls-mode');
        customControls.style.display = 'flex';
      }
      initializePlayerSync(
        roomUuid,
        getCtx().user,
        isAdminNow,
        videoPlayer,
        iframePlayer,
        (msg) => {
          if (syncIndicator) {
            syncIndicator.innerHTML = `<span class="px-2 py-0.5 bg-[#0063e5]/15 text-sky-300 border border-[#0063e5]/30 rounded text-[10px] font-semibold"><i class="fas fa-sync-alt mr-1"></i>${escapeHtml(msg)}</span>`;
          }
          scheduleTvSync();
        },
        channel,
        (autoplayStatus) => updateAutoplayOverlayUi(autoplayStatus)
      );
      if (videoPlayer) {
        if (playBtn) playBtn.innerHTML = '<i class="fas fa-play text-xs"></i>';
        try {
          videoPlayer.onerror = null;
          videoPlayer.pause();
          videoPlayer.removeAttribute('src');
          videoPlayer.load();
        } catch (_) {}
        videoPlayer.style.display = 'block';
        const playPath = extractInternalPlayPath(originalRawUrl) || (/^\/(?:api\/)?play\//i.test(originalRawUrl) ? originalRawUrl : '');
        if (playPath) {
          pendingMediaResolveSeq = thisLoadSeq;
          showBufferingSpinner();
          resolvePlayEndpointWithFallback(playPath, roomUuid)
            .then((data) => {
              if (thisLoadSeq !== mediaLoadSeq) return;
              if (pendingMediaResolveSeq === thisLoadSeq) pendingMediaResolveSeq = -1;
              if (data?.url) {
                attachNativeOrHlsSource(videoPlayer, data.url, data.url, roomState, isAdminNow, thisLoadSeq, data.proxyUrl || '');
              } else {
                throw new Error(data?.error || 'Link de reprodução indisponível.');
              }
            })
            .catch((err) => {
              if (thisLoadSeq !== mediaLoadSeq) return;
              if (pendingMediaResolveSeq === thisLoadSeq) pendingMediaResolveSeq = -1;
              hideBufferingSpinner();
              const msg = err?.message || 'Erro ao carregar vídeo.';
              showToast(msg);
              showVideoRetryOverlay(msg, () => {
                if (thisLoadSeq !== mediaLoadSeq) return;
                currentLoadedMediaId = null;
                currentLoadedMediaUrl = null;
                applyRoomMediaState(window._lastRoomState || roomState, roomUuid, getCtx().isAdmin, channel);
              });
            });
        } else {
          pendingMediaResolveSeq = thisLoadSeq;
          showBufferingSpinner();
          ensureVodGateSession(false)
            .catch(() => {})
            .finally(() => {
              if (thisLoadSeq !== mediaLoadSeq) return;
              if (pendingMediaResolveSeq === thisLoadSeq) pendingMediaResolveSeq = -1;
              attachNativeOrHlsSource(videoPlayer, cleanUrl, originalRawUrl, roomState, isAdminNow, thisLoadSeq);
            });
        }
      }
      if (syncIndicator && isAdminNow) {
        syncIndicator.innerHTML =
          '<span class="px-2 py-0.5 bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 rounded text-[10px] font-semibold"><i class="fas fa-crown mr-1"></i>Você controla a sala</span>';
      }
    } else if (isYouTube) {
      destroyHlsPlayer();
      setIframeHoverZonesInteractive(false);
      destroyPlayerSync();
      if (videoPlayer) {
        videoPlayer.onerror = null;
        videoPlayer.style.display = 'none';
        videoPlayer.pause();
      }
      if (iframePlayer) {
        iframePlayer.style.display = 'none';
        try { iframePlayer.src = 'about:blank'; } catch (_) {}
        iframePlayer.removeAttribute('src');
      }
      if (iframeOverlay) {
        iframeOverlay.classList.toggle('hidden', isAdminNow);
      }

      let videoId = '';
      const match = cleanUrl.match(/(?:embed\/|v=|\/v\/|youtu\.be\/)([a-zA-Z0-9_-]{11})/);
      if (match?.[1]) {
        videoId = match[1];
      }
      if (videoId) setupYouTubePlayer(videoId);
      if (customControls) {
        customControls.classList.remove('pk-embed-controls-mode');
        customControls.style.display = 'flex';
      }
      if (syncIndicator) {
        syncIndicator.innerHTML =
          '<span class="px-2 py-0.5 bg-[#0063e5]/15 text-sky-300 border border-[#0063e5]/30 rounded text-[10px] font-semibold"><i class="fas fa-sync-alt mr-1"></i>Sincronizando YouTube</span>';
      }
    } else {
      destroyHlsPlayer();
      setIframeHoverZonesInteractive(true);
      destroyPlayerSync();
      destroyYtPlayer();
      if (videoPlayer) {
        videoPlayer.onerror = null;
        videoPlayer.style.display = 'none';
        videoPlayer.pause();
      }
      if (customControls) {
        customControls.classList.add('pk-embed-controls-mode');
        customControls.style.display = 'flex';
      }
      if (iframePlayer) {
        iframePlayer.style.display = 'block';
        iframePlayer.src = cleanUrl;
      }
      if (iframeOverlay) {
        iframeOverlay.classList.toggle('hidden', isAdminNow);
      }
      if (syncIndicator) {
        syncIndicator.innerHTML = `<span class="px-2 py-0.5 bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 rounded text-[10px] font-semibold"><i class="fas fa-tv mr-1"></i>Embed (${isAdminNow ? 'Controle do Host' : 'Sincronizado'})</span>`;
      }
    }
  } else {
    if (iframeOverlay && !isDirectVideo) {
      iframeOverlay.classList.toggle('hidden', isAdminNow);
    }
    if (currentSyncIsAdmin !== isAdminNow) {
      currentSyncIsAdmin = isAdminNow;
      if (isDirectVideo && videoPlayer) {
        initializePlayerSync(
          roomUuid,
          getCtx().user,
          isAdminNow,
          videoPlayer,
          iframePlayer,
          (msg) => {
            if (syncIndicator) {
              syncIndicator.innerHTML = `<span class="px-2 py-0.5 bg-[#0063e5]/15 text-sky-300 border border-[#0063e5]/30 rounded text-[10px] font-semibold"><i class="fas fa-sync-alt mr-1"></i>${escapeHtml(msg)}</span>`;
            }
            scheduleTvSync();
          },
          channel,
          (autoplayStatus) => updateAutoplayOverlayUi(autoplayStatus)
        );
      } else if (isYouTube && isYtReady) {
        if (isAdminNow) setupYtHostSync();
        else stopYtHostSync();
      }
    } else if (channel) {
      setSyncChannel(channel);
    }
  }

  if (isMobileTvRemoteMode) {
    if (videoPlayer && !videoPlayer.paused) videoPlayer.pause();
    if (ytPlayer && isYtReady && ytPlayer.getPlayerState?.() === window.YT?.PlayerState?.PLAYING) {
      ytPlayer.pauseVideo();
    }
  } else if (isAdminNow) {
    if (
      isDirectVideo &&
      pendingMediaResolveSeq !== mediaLoadSeq &&
      videoPlayer &&
      (videoPlayer.currentSrc || videoPlayer.src) &&
      videoPlayer.style.display !== 'none' &&
      roomState.is_playing !== false &&
      videoPlayer.paused &&
      !hasHostManuallyPaused &&
      !videoRecoveryInFlight
    ) {
      attemptVideoPlayback(videoPlayer, Number(roomState.playback_position || 0), mediaLoadSeq);
    } else if (
      isYouTube &&
      ytPlayer &&
      isYtReady &&
      roomState.is_playing !== false &&
      !hasHostManuallyPaused
    ) {
      const st = ytPlayer.getPlayerState?.();
      if (st !== window.YT?.PlayerState?.PLAYING && st !== window.YT?.PlayerState?.BUFFERING) {
        try {
          ytPlayer.playVideo();
        } catch (_) {}
      }
    }
  } else {
    if (
      pendingMediaResolveSeq !== mediaLoadSeq &&
      videoPlayer &&
      videoPlayer.style.display !== 'none' &&
      (videoPlayer.currentSrc || videoPlayer.src)
    ) {
      syncParticipantPlayer(roomState);
    } else if (youtubePlayerWrapper && youtubePlayerWrapper.style.display !== 'none') {
      syncYtParticipantPlayer(roomState);
    }
  }

  syncTvRemoteOverlayUi();
  scheduleTvSync();
}

export function resetPlayerAndChatState() {
  stopTvCastSession(true);
  setMobileTvRemoteMode(false);
  destroyPlayerSync();
  destroyYtPlayer();
  destroyHlsPlayer();
  hideBufferingSpinner();
  hideVideoRetryOverlay();
  clearActiveMediaInfo();

  if (document.pictureInPictureElement) {
    document.exitPictureInPicture().catch(() => {});
  }
  const playerAreaContainer = document.getElementById('playerAreaContainer');
  if (playerAreaContainer) {
    playerAreaContainer.classList.remove('pk-popup-miniplayer');
    playerAreaContainer.style.left = '';
    playerAreaContainer.style.top = '';
    playerAreaContainer.style.right = '';
    playerAreaContainer.style.bottom = '';
  }
  isMiniPopupActive = false;
  document.getElementById('exitMiniPopupBtn')?.classList.add('hidden');
  document.body.classList.remove('pk-miniplayer-active');
  document.getElementById('quickReactionsBar')?.classList.add('hidden');
  document.getElementById('sideQuickReactionsBar')?.classList.add('hidden');
  document.getElementById('toggleReactionsBtn')?.setAttribute('aria-expanded', 'false');
  document.getElementById('sideToggleReactionsBtn')?.setAttribute('aria-expanded', 'false');

  const videoPlayer = document.getElementById('nativeVideo');
  const iframePlayer = document.getElementById('mainIframe');
  const playerPlaceholder = document.getElementById('playerPlaceholder');
  const activeMediaTitle = document.getElementById('activeMediaTitle');
  const customControls = document.getElementById('customControls');
  const chatMessages = document.getElementById('chatMessages');
  const sideChatMessages = document.getElementById('sideChatMessages');

  if (videoPlayer) {
    try {
      if (typeof videoPlayer.webkitPresentationMode === 'string' && videoPlayer.webkitPresentationMode === 'picture-in-picture') {
        videoPlayer.webkitSetPresentationMode('inline');
      }
    } catch (_) {}
    videoPlayer.onerror = null;
    videoPlayer.pause();
    videoPlayer.removeAttribute('src');
    videoPlayer.load();
    videoPlayer.style.display = 'none';
  }
  if (iframePlayer) {
    iframePlayer.src = '';
    iframePlayer.style.display = 'none';
  }
  if (playerPlaceholder) playerPlaceholder.classList.remove('hidden');
  if (activeMediaTitle) activeMediaTitle.textContent = 'Nenhuma mídia selecionada';
  if (customControls) customControls.style.display = 'none';
  if (chatMessages) chatMessages.innerHTML = '';
  if (sideChatMessages) sideChatMessages.innerHTML = '';

  mediaLoadSeq += 1;
  pendingMediaResolveSeq = -1;
  selectingMediaInFlight = false;
  currentLoadedMediaId = null;
  currentLoadedMediaUrl = null;
  currentLoadedPlayerType = null;
  currentSyncIsAdmin = null;
  hasHostManuallyPaused = false;
  lastOriginalMediaUrl = '';
  videoFallbackTriedForUrl = '';
  videoProxyRetryCount = 0;
  videoRecoveryInFlight = false;
  activePlaybackAttempt = null;
  mpegtsTriedForSeq = -1;
  activeRoomHasShownPrivacy = false;
  sessionNewMessageCount = 0;
  sessionMessageIds.clear();
  initialChatLoaded = false;
  supportMessageAnchorId = null;
  lastRenderedChatHash = '';
  latestTvMessages = [];
  latestTvPollVotesByMsg = {};
  window._lastRoomState = null;
  updateAutoplayOverlayUi('hidden');
  clearReply();
}

export function setReply(msgId, senderName, text) {
  activeReplyTo = { id: msgId, senderName, text };

  const replyBar = document.getElementById('chatReplyBar');
  const sideReplyBar = document.getElementById('sideChatReplyBar');
  const rawReplyText = String(text || '').trim();
  const cleanReplyUrl = normalizeStickerUrl(rawReplyText);
  const isReplySticker = Boolean(cleanReplyUrl && isGifContent(rawReplyText));

  const barTextHtml = isReplySticker
    ? `<div class="flex items-center gap-1.5 mt-0.5"><img src="${escapeHtml(cleanReplyUrl)}" class="w-6 h-6 object-contain rounded bg-black/50 border border-white/10 flex-shrink-0" alt="Sticker"><span class="text-gray-400 text-[10px] italic">Figurinha</span></div>`
    : `<span class="truncate block">${escapeHtml(rawReplyText)}</span>`;

  if (replyBar) {
    const barUser = document.getElementById('replyBarUser');
    const barText = document.getElementById('replyBarText');
    if (barUser) barUser.textContent = senderName;
    if (barText) barText.innerHTML = barTextHtml;
    replyBar.classList.remove('hidden');
  }
  if (sideReplyBar) {
    const sideBarUser = document.getElementById('sideReplyBarUser');
    const sideBarText = document.getElementById('sideReplyBarText');
    if (sideBarUser) sideBarUser.textContent = senderName;
    if (sideBarText) sideBarText.innerHTML = barTextHtml;
    sideReplyBar.classList.remove('hidden');
  }

  const mainInput = document.getElementById('chatInput');
  const sideInput = document.getElementById('sideChatInput');
  if (mainInput && document.getElementById('playerSideChat')?.classList.contains('hidden')) {
    mainInput.focus();
  } else if (sideInput) {
    sideInput.focus();
  }
}

export function clearReply() {
  activeReplyTo = null;
  const replyBar = document.getElementById('chatReplyBar');
  const sideReplyBar = document.getElementById('sideChatReplyBar');
  if (replyBar) replyBar.classList.add('hidden');
  if (sideReplyBar) sideReplyBar.classList.add('hidden');
}

export async function sendChatMessageText(text, forcedType = null) {
  const { roomUuid, user } = getCtx();
  if (!roomUuid || !user) return;
  const trimmed = String(text || '').trim();
  if (!trimmed) return;

  let msgType = forcedType || 'text';
  let contentToSend = trimmed;

  if (msgType === 'gif' || (!forcedType && isGifContent(trimmed))) {
    const normalized = normalizeStickerUrl(trimmed);
    if (!normalized) {
      showToast('URL de figurinha inválida.');
      return;
    }
    msgType = 'gif';
    contentToSend = normalized;
  }

  const replyToId = activeReplyTo?.id || null;
  clearReply();

  const { error } = await supabase.rpc('send_room_message', {
    p_room_id: roomUuid,
    p_msg_type: msgType,
    p_content: contentToSend,
    p_reply_to_id: replyToId,
    p_poll_data: null
  });

  if (error) {
    console.error('Erro ao enviar mensagem:', error);
    showToast(error.message || 'Erro ao enviar mensagem.');
  }
}

export async function handleSendChatMessage(preferredSource = null) {
  const mainInput = document.getElementById('chatInput');
  const sideInput = document.getElementById('sideChatInput');

  let text = '';
  if (preferredSource === 'side' && sideInput && sideInput.value.trim()) {
    text = sideInput.value.trim();
  } else if (preferredSource === 'main' && mainInput && mainInput.value.trim()) {
    text = mainInput.value.trim();
  } else if (sideInput && document.activeElement === sideInput) {
    text = sideInput.value.trim();
  } else if (mainInput && document.activeElement === mainInput) {
    text = mainInput.value.trim();
  } else if (mainInput && mainInput.value.trim()) {
    text = mainInput.value.trim();
  } else if (sideInput && sideInput.value.trim()) {
    text = sideInput.value.trim();
  }

  if (!text) return;
  if (mainInput) {
    mainInput.value = '';
    mainInput.style.height = '';
    mainInput.style.overflowY = 'hidden';
  }
  if (sideInput) {
    sideInput.value = '';
    sideInput.style.height = '';
    sideInput.style.overflowY = 'hidden';
  }

  await sendChatMessageText(text);
}

export function notifyTvMessagesUpdate(rawMessages = [], pollVotesByMessage = {}) {
  latestTvMessages = Array.isArray(rawMessages) ? rawMessages : [];
  latestTvPollVotesByMsg = pollVotesByMessage && typeof pollVotesByMessage === 'object' ? pollVotesByMessage : {};
  scheduleTvSync();
}

function normalizePollVotesMap(rawVotes) {
  const out = {};
  if (!rawVotes) return out;
  if (Array.isArray(rawVotes)) {
    rawVotes.forEach((v) => {
      if (!v || typeof v !== 'object') return;
      const uid = v.user_id || v.userId;
      const optIdx = Number(v.option_index ?? v.optionIndex);
      if (uid && Number.isFinite(optIdx)) {
        out[uid] = optIdx;
      }
    });
    return out;
  }
  if (typeof rawVotes === 'object') {
    Object.entries(rawVotes).forEach(([uid, v]) => {
      if (!uid || uid === '__proto__' || uid === 'constructor' || uid === 'prototype') return;
      const optIdx =
        typeof v === 'object' && v !== null
          ? Number(v.option_index ?? v.optionIndex)
          : Number(v);
      if (Number.isFinite(optIdx)) {
        out[uid] = optIdx;
      }
    });
  }
  return out;
}

export function handleChatUpdate(rawMessages = [], pollVotesByMessage = {}) {
  latestTvMessages = Array.isArray(rawMessages) ? rawMessages : [];
  latestTvPollVotesByMsg = pollVotesByMessage && typeof pollVotesByMessage === 'object' ? pollVotesByMessage : {};
  scheduleTvSync();

  const chatMessages = document.getElementById('chatMessages');
  if (!chatMessages || !Array.isArray(rawMessages)) return;

  const { roomCode, user, hostId } = getCtx();
  const privacyKey = `has_seen_privacy_${roomCode || 'room'}`;
  if (roomCode && !localStorage.getItem(privacyKey) && !activeRoomHasShownPrivacy) {
    activeRoomHasShownPrivacy = true;
    localStorage.setItem(privacyKey, 'true');
  }

  const normalized = rawMessages.map((m) => ({
    ...m,
    type: m.msg_type || m.type || 'text',
    text: m.content ?? m.text ?? '',
    senderId: m.sender_id || m.senderId,
    senderName: m.sender_name || m.senderName || 'Usuário',
    senderAvatar: m.sender_avatar || m.senderAvatar || '',
    senderBorder: m.sender_border || m.senderBorder || '',
    senderVip: Boolean(m.sender_vip ?? m.senderVip),
    isAdmin: Boolean(m.is_admin ?? m.isAdmin),
    isSystem: (m.msg_type || m.type) === 'system' || Boolean(m.isSystem),
    replyTo: m.reply_snapshot || m.replyTo || null,
    poll: m.poll_data
      ? {
          ...m.poll_data,
          votes: normalizePollVotesMap(pollVotesByMessage[m.id] || m.poll_data?.votes)
        }
      : m.poll
        ? {
            ...m.poll,
            votes: normalizePollVotesMap(pollVotesByMessage[m.id] || m.poll.votes)
          }
        : null,
    timestamp: m.created_at || m.timestamp
  }));

  let finalMessages = normalized;
  if (activeRoomHasShownPrivacy) {
    finalMessages = [
      {
        id: 'local_privacy_warning',
        senderName: 'Sistema',
        text: '🔒 Mensagem de Segurança: Suas mensagens nesta sala são protegidas por privacidade rígida. Todo o histórico de chat é totalmente apagado de forma definitiva assim que a sala ficar vazia ou for excluída pelo administrador.',
        timestamp: Date.now(),
        isSystem: true
      },
      ...normalized
    ];
  }

  const maxMessagesInDOM = 60;
  if (finalMessages.length > maxMessagesInDOM) {
    const privacyAlert = finalMessages.find((m) => m.id === 'local_privacy_warning');
    finalMessages = finalMessages.slice(-maxMessagesInDOM);
    if (privacyAlert && !finalMessages.includes(privacyAlert)) {
      finalMessages.unshift(privacyAlert);
    }
  }

  if (!initialChatLoaded) {
    normalized.forEach((m) => {
      if (m?.id) sessionMessageIds.add(m.id);
    });
    initialChatLoaded = true;
  } else {
    let addedNew = false;
    normalized.forEach((m) => {
      if (m?.id && !sessionMessageIds.has(m.id)) {
        sessionMessageIds.add(m.id);
        sessionNewMessageCount++;
        addedNew = true;
        if (sessionNewMessageCount === 5 && !supportMessageAnchorId) {
          supportMessageAnchorId = m.id;
        }
      }
    });
    if (addedNew && document.getElementById('playerSideChat')?.classList.contains('hidden')) {
      const badge = document.getElementById('playerUnreadBadge');
      if (badge) badge.classList.remove('hidden');
    }
  }

  if (supportMessageAnchorId) {
    const insertIndex = finalMessages.findIndex((m) => m.id === supportMessageAnchorId);
    const supportMsg = {
      id: 'local_support_message',
      isSupportSystem: true,
      timestamp: Date.now()
    };
    if (insertIndex !== -1) finalMessages.splice(insertIndex + 1, 0, supportMsg);
    else finalMessages.push(supportMsg);
  }

  const currentHash =
    finalMessages.length +
    '_' +
    (finalMessages.length > 0 ? finalMessages[finalMessages.length - 1].id || '' : '') +
    '_' +
    finalMessages
      .map((m) => {
        if (m.type === 'poll' || m.poll) {
          const votes = m.poll?.votes || {};
          return Object.entries(votes)
            .map(([u, v]) => `${u}:${v}`)
            .sort()
            .join('|');
        }
        return '';
      })
      .join(',');

  if (currentHash === lastRenderedChatHash) return;
  lastRenderedChatHash = currentHash;

  const fragment = document.createDocumentFragment();

  finalMessages.forEach((msg) => {
    const div = document.createElement('div');
    if (msg.isSystem) {
      div.className =
        'text-center my-1.5 text-[11px] text-sky-300/90 bg-[#0063e5]/10 py-1 px-3 rounded-lg border border-[#0063e5]/25 font-medium';
      div.textContent = msg.text;
    } else if (msg.isSupportSystem) {
      div.className = 'w-full flex justify-center my-2.5';
      div.innerHTML = `
        <div class="w-full max-w-[320px] sm:max-w-[360px] bg-[#141418]/95 border border-white/10 rounded-2xl p-4 shadow-lg flex flex-col items-center text-center gap-2.5">
          <span class="text-[10px] font-extrabold uppercase tracking-wider text-sky-400 flex items-center gap-1.5 select-none">
            <i class="fas fa-headset text-sky-400"></i> Suporte PK Party
          </span>
          <div class="text-[11px] text-gray-300 leading-relaxed font-medium">
            Você pode reportar qualquer problema, pedir para mudar algo ou acrescentar novidades!
          </div>
          <a href="https://wa.me/5511968129944" target="_blank" rel="noopener noreferrer" class="px-4 py-1.5 bg-[#25D366]/20 hover:bg-[#25D366]/35 text-[#25D366] hover:text-white rounded-xl border border-[#25D366]/30 text-xs font-black transition duration-200 flex items-center gap-1.5 cursor-pointer shadow-sm hover:scale-105 active:scale-95">
            <i class="fab fa-whatsapp text-sm"></i>
            <span>Ir para suporte</span>
          </a>
        </div>`;
    } else if (msg.type === 'poll' || msg.poll) {
      const senderName = msg.senderName || 'Usuário VIP';
      const pollObj = msg.poll || {};
      const question = pollObj.question || 'Enquete da Sala';
      const options = Array.isArray(pollObj.options) ? pollObj.options : [];
      const votesMap = pollObj.votes || {};

      const totalVotes = Object.keys(votesMap).length;
      const myVoteIndex = user ? votesMap[user.id] : undefined;

      const voteCounts = options.map((_, idx) => {
        let count = 0;
        Object.values(votesMap).forEach((v) => {
          if (v === idx || v === String(idx) || (typeof v === 'object' && v !== null && v.optionIndex == idx)) {
            count++;
          }
        });
        return count;
      });
      const maxVotes = Math.max(...voteCounts, 0);

      let optionsHtml = '';
      options.forEach((rawOpt, optIdx) => {
        const opt = typeof rawOpt === 'string' ? { text: rawOpt } : rawOpt || {};
        const optVotes = voteCounts[optIdx] || 0;
        const percent = totalVotes > 0 ? Math.round((optVotes / totalVotes) * 100) : 0;
        const isMyChoice =
          myVoteIndex === optIdx ||
          myVoteIndex === String(optIdx) ||
          (typeof myVoteIndex === 'object' && myVoteIndex !== null && myVoteIndex.optionIndex == optIdx);
        const isLeader = optVotes > 0 && optVotes === maxVotes;
        const coverUrl = safeHttpUrl(opt.cover || opt.capa, '');

        optionsHtml += `
          <button type="button" class="poll-vote-btn w-full relative overflow-hidden rounded-xl border ${
            isMyChoice
              ? 'border-amber-400 bg-amber-500/20 shadow-md shadow-amber-500/20'
              : isLeader
                ? 'border-amber-500/30 bg-zinc-900/95'
                : 'border-white/10 bg-zinc-900/80 hover:bg-zinc-800'
          } p-2.5 transition duration-200 text-left group cursor-pointer active:scale-[0.99]" data-msg-id="${escapeHtml(msg.id)}" data-opt-idx="${optIdx}">
            <div class="absolute inset-y-0 left-0 bg-gradient-to-r ${
              isMyChoice
                ? 'from-amber-500/45 via-amber-500/30 to-[#0063e5]/30'
                : isLeader
                  ? 'from-amber-500/25 to-amber-600/15'
                  : 'from-[#0063e5]/25 to-[#e50914]/15'
            } transition-all duration-500" style="width: ${percent}%;"></div>
            <div class="relative z-10 flex items-center justify-between gap-2">
              <div class="flex items-center gap-2.5 min-w-0">
                ${
                  coverUrl
                    ? `<img src="${escapeHtml(coverUrl)}" class="w-8 h-10 object-cover rounded-lg border border-white/10 flex-shrink-0 shadow-md">`
                    : `<div class="w-7 h-7 rounded-lg bg-amber-500/10 border border-amber-500/20 flex items-center justify-center text-amber-400 text-xs font-black flex-shrink-0">#${optIdx + 1}</div>`
                }
                <div class="flex flex-col min-w-0">
                  <span class="text-xs font-bold ${isMyChoice ? 'text-amber-300' : 'text-gray-100'} group-hover:text-amber-200 transition truncate flex items-center gap-1.5">
                    ${escapeHtml(opt.text || opt.label || `Opção ${optIdx + 1}`)}
                  </span>
                  ${opt.category ? `<span class="text-[9px] text-gray-400">${escapeHtml(opt.category)}</span>` : ''}
                </div>
              </div>
              <div class="flex items-center gap-1.5 flex-shrink-0 pl-1">
                ${
                  isMyChoice
                    ? '<span class="px-1.5 py-0.5 bg-amber-400 text-black text-[8px] font-black rounded-full shadow">SEU VOTO</span>'
                    : isLeader
                      ? '<span class="px-1.5 py-0.5 bg-amber-500/20 text-amber-300 border border-amber-500/40 text-[8px] font-black rounded-full">🏆 LÍDER</span>'
                      : ''
                }
                <span class="text-xs font-black ${isMyChoice ? 'text-amber-300' : 'text-gray-300'}">${percent}%</span>
                <span class="text-[9px] text-gray-400">(${optVotes})</span>
              </div>
            </div>
          </button>`;
      });

      div.className = 'w-full flex justify-center my-2.5';
      div.innerHTML = `
        <div class="w-full max-w-[320px] sm:max-w-[360px] bg-gradient-to-b from-zinc-900 via-zinc-950 to-black border-2 border-amber-500/60 rounded-2xl p-3.5 shadow-[0_0_25px_rgba(245,158,11,0.15)] relative overflow-hidden">
          <div class="flex items-center justify-between border-b border-white/10 pb-2 mb-2.5">
            <div class="flex items-center gap-1.5 text-amber-400 font-black text-[11px] uppercase tracking-wider">
              <i class="fas fa-poll-h text-amber-400"></i>
              <span>Enquete da Sala</span>
              <span class="px-1.5 py-0.2 bg-gradient-to-r from-amber-400 to-pink-500 text-black text-[8px] font-black rounded uppercase">👑 VIP</span>
            </div>
            <span class="text-[9px] text-amber-300/80 font-bold bg-amber-500/10 px-2 py-0.5 rounded-full border border-amber-500/20">por ${escapeHtml(senderName)}</span>
          </div>
          <h4 class="text-xs sm:text-sm font-extrabold text-white mb-3 leading-snug flex items-start gap-1.5">
            <span class="text-amber-400 flex-shrink-0">🍿</span> <span>${escapeHtml(question)}</span>
          </h4>
          <div class="space-y-2 mb-3">${optionsHtml}</div>
          <div class="flex items-center justify-between text-[10px] text-gray-400 pt-2 border-t border-white/10">
            <span class="flex items-center gap-1.5"><i class="fas fa-users text-amber-400"></i> <strong>${totalVotes}</strong> ${totalVotes === 1 ? 'voto registrado' : 'votos registrados'}</span>
            <span class="${myVoteIndex !== undefined ? 'text-amber-300 font-bold' : 'text-gray-400 font-medium'}">${myVoteIndex !== undefined ? '✓ Voto gravado' : 'Clique para votar'}</span>
          </div>
        </div>`;
    } else {
      const isMe = Boolean(user && msg.senderId === user.id);
      const isMsgAdmin = Boolean((msg.senderId && hostId && msg.senderId === hostId) || msg.isAdmin);
      const senderName = msg.senderName || 'Usuário';
      const rawAvatar = safeHttpUrl(msg.senderAvatar, '');
      const initial = escapeHtml((senderName.trim()[0] || 'U').toUpperCase());

      let avatarInnerHtml = '';
      if (rawAvatar && !rawAvatar.includes('ui-avatars.com')) {
        avatarInnerHtml = `
          <div class="w-7 h-7 rounded-full overflow-hidden border ${isMsgAdmin ? 'border-amber-400/80 shadow-amber-500/30 shadow-sm' : 'border-white/10 shadow'}">
            <img src="${escapeHtml(rawAvatar)}" class="w-full h-full object-cover" onerror="this.style.display='none'; this.nextElementSibling.style.display='flex';">
            <div class="w-full h-full bg-gradient-to-tr ${isMsgAdmin ? 'from-amber-500 to-[#e50914]' : 'from-[#0063e5] to-[#e50914]'} text-white text-[11px] font-black flex items-center justify-center uppercase select-none" style="display:none;">${initial}</div>
          </div>`;
      } else {
        avatarInnerHtml = `
          <div class="w-7 h-7 rounded-full bg-gradient-to-tr ${isMsgAdmin ? 'from-amber-500 to-[#e50914]' : 'from-[#0063e5] to-[#e50914]'} text-white text-[11px] font-black flex items-center justify-center flex-shrink-0 border ${isMsgAdmin ? 'border-amber-400/80 shadow-amber-500/30 shadow-sm' : 'border-white/10 shadow'} uppercase select-none">${initial}</div>`;
      }

      const borderUrl = safeHttpUrl(msg.senderBorder, '');
      const avatarHtml = `
        <div class="relative flex-shrink-0 mt-0.5 w-7 h-7">
          ${avatarInnerHtml}
          ${borderUrl ? `<img src="${escapeHtml(borderUrl)}" class="absolute -inset-[18%] w-[136%] h-[136%] object-contain pointer-events-none max-w-none z-10">` : ''}
          ${isMsgAdmin ? '<span class="absolute -top-2 -right-1.5 text-[11px] filter drop-shadow z-20 select-none pointer-events-none" title="ADMIN DA SALA">👑</span>' : ''}
        </div>`;

      const vipBadgeHtml = msg.senderVip
        ? '<span class="px-1 py-[1px] bg-gradient-to-r from-amber-400 via-pink-500 to-purple-600 text-white text-[7px] font-black rounded border border-white/10 uppercase select-none flex items-center gap-0.5 shadow-sm"><i class="fas fa-star text-[6px]"></i>VIP</span>'
        : '';

      let timeStr = '';
      if (msg.timestamp) {
        const tMs = typeof msg.timestamp === 'number' ? msg.timestamp : Date.parse(String(msg.timestamp));
        if (tMs && !Number.isNaN(tMs)) {
          timeStr = new Date(tMs).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
        }
      }
      const timeHtml = timeStr
        ? `<span class="text-[8px] text-gray-500 font-normal ml-0.5 select-none font-mono opacity-80">${timeStr}</span>`
        : '';

      const nameLabelHtml = isMsgAdmin
        ? `<span class="text-[9px] font-extrabold text-amber-300 flex items-center gap-1.5 mb-0.5 px-1 flex-wrap"><i class="fas fa-crown text-[8px] text-amber-400"></i> ${escapeHtml(senderName)}${vipBadgeHtml}<span class="px-1 py-0.2 bg-amber-500/20 text-amber-300 text-[8px] font-black rounded border border-amber-500/30 uppercase">ADMIN</span>${timeHtml}</span>`
        : `<span class="text-[9px] text-gray-400 font-semibold px-1 mb-0.5 flex items-center gap-1.5 flex-wrap">${escapeHtml(senderName)}${vipBadgeHtml}${timeHtml}</span>`;

      const rawText = String(msg.text || '').trim();
      const isGif = msg.type === 'gif' || isGifContent(rawText);
      const isEmojiOnly = /^(\u00a9|\u00ae|[\u2000-\u3300]|\ud83c[\ud000-\udfff]|\ud83d[\ud000-\udfff]|\ud83e[\ud000-\udfff]){1,4}$/.test(rawText);

      let replyPreviewHtml = '';
      if (msg.replyTo) {
        const rawReplyText = String(msg.replyTo.text || '').trim();
        const cleanReplyUrl = normalizeStickerUrl(rawReplyText);
        const isReplySticker = Boolean(cleanReplyUrl && isGifContent(rawReplyText));
        const replyContentHtml = isReplySticker
          ? `<div class="flex items-center gap-1.5 mt-0.5"><img src="${escapeHtml(cleanReplyUrl)}" class="w-7 h-7 object-contain rounded bg-black/50 border border-white/10 flex-shrink-0" alt="Sticker" loading="lazy" onerror="this.style.display='none';"><span class="text-gray-400 text-[8px] italic">Figurinha</span></div>`
          : `<span class="text-gray-300 truncate text-[8px]">${escapeHtml(rawReplyText)}</span>`;

        replyPreviewHtml = `
          <div class="mb-1 text-[9px] opacity-90 border-l-2 border-[#0063e5] pl-1.5 py-0.5 bg-black/45 rounded flex flex-col max-w-full text-left pointer-events-none">
            <span class="font-extrabold text-sky-300 truncate">${escapeHtml(msg.replyTo.senderName || 'Usuário')}</span>
            ${replyContentHtml}
          </div>`;
      }

      let contentHtml = '';
      if (isGif) {
        const cleanGifUrl = normalizeStickerUrl(rawText);
        contentHtml = cleanGifUrl
          ? `<div class="flex flex-col items-start gap-1">
              ${replyPreviewHtml ? `<div class="w-full max-w-[120px] sm:max-w-[150px]">${replyPreviewHtml}</div>` : ''}
              <div class="max-w-[120px] sm:max-w-[150px] rounded-2xl overflow-hidden border-2 ${isMe ? 'border-[#0063e5] bg-[#0063e5]/15' : 'border-white/15 bg-black/60'} p-1 shadow-lg backdrop-blur-md">
                <img src="${escapeHtml(cleanGifUrl)}" class="w-full h-auto max-h-[130px] object-contain rounded-xl" alt="Figurinha Sticker" loading="lazy" onerror="this.onerror=null; this.parentElement.style.display='none';">
              </div>
            </div>`
          : `<div class="px-3 py-1.5 rounded-2xl text-xs bg-[#141418] border border-white/10 text-gray-300">${escapeHtml(rawText)}</div>`;
      } else if (isEmojiOnly) {
        contentHtml = `
          <div class="flex flex-col items-start gap-0.5">
            ${replyPreviewHtml ? `<div class="w-full max-w-[120px] sm:max-w-[150px]">${replyPreviewHtml}</div>` : ''}
            <div class="text-3xl py-1 px-1 select-none filter drop-shadow hover:scale-125 transition">${escapeHtml(rawText)}</div>
          </div>`;
      } else {
        contentHtml = `
          <div class="px-3 py-1.5 rounded-2xl text-xs leading-relaxed break-words ${isMe ? 'bg-gradient-to-br from-[#0063e5] to-[#004bb5] text-white rounded-tr-none shadow-md border border-white/10' : 'bg-[#1c1c21] border border-white/10 text-gray-100 rounded-tl-none shadow'}">
            ${replyPreviewHtml}${escapeHtml(rawText)}
          </div>`;
      }

      if (isMe) {
        div.className = 'flex items-start justify-end gap-2 my-1.5 max-w-[92%] ml-auto group';
        div.innerHTML = `
          <div class="flex items-center gap-1.5 min-w-0">
            <button type="button" class="chat-reply-btn opacity-70 md:opacity-0 group-hover:opacity-100 transition duration-200 text-gray-400 hover:text-sky-400 w-7 h-7 rounded-full hover:bg-white/10 flex items-center justify-center cursor-pointer flex-shrink-0" data-id="${escapeHtml(msg.id)}" data-name="${escapeHtml(senderName)}" data-text="${escapeHtml(rawText)}" title="Responder">
              <i class="fas fa-reply text-xs"></i>
            </button>
            <div class="flex flex-col items-end min-w-0">
              ${nameLabelHtml}
              ${contentHtml}
            </div>
          </div>
          ${avatarHtml}`;
      } else {
        div.className = 'flex items-start gap-2 my-1.5 max-w-[92%] group';
        div.innerHTML = `
          ${avatarHtml}
          <div class="flex items-center gap-1.5 min-w-0">
            <div class="flex flex-col items-start min-w-0">
              ${nameLabelHtml}
              ${contentHtml}
            </div>
            <button type="button" class="chat-reply-btn opacity-70 md:opacity-0 group-hover:opacity-100 transition duration-200 text-gray-400 hover:text-sky-400 w-7 h-7 rounded-full hover:bg-white/10 flex items-center justify-center cursor-pointer flex-shrink-0" data-id="${escapeHtml(msg.id)}" data-name="${escapeHtml(senderName)}" data-text="${escapeHtml(rawText)}" title="Responder">
              <i class="fas fa-reply text-xs"></i>
            </button>
          </div>`;
      }
    }
    fragment.appendChild(div);
  });

  const sideChatMessages = document.getElementById('sideChatMessages');
  if (sideChatMessages) {
    sideChatMessages.innerHTML = '';
    sideChatMessages.appendChild(fragment.cloneNode(true));
    sideChatMessages.scrollTop = sideChatMessages.scrollHeight;
  }

  chatMessages.innerHTML = '';
  chatMessages.appendChild(fragment);
  chatMessages.scrollTop = chatMessages.scrollHeight;
}

function renderNextCatalogChunk() {
  const catalogGrid = document.getElementById('catalogGrid');
  if (!catalogGrid || catalogRenderedCount >= catalogMoviesToRender.length) return;

  const nextIndex = Math.min(catalogRenderedCount + CATALOG_PAGE_SIZE, catalogMoviesToRender.length);
  const chunk = catalogMoviesToRender.slice(catalogRenderedCount, nextIndex);

  chunk.forEach((movie) => {
    const card = document.createElement('button');
    card.type = 'button';
    card.className =
      'cursor-pointer text-left group relative bg-[#141418] border border-white/10 rounded-xl overflow-hidden hover:border-white/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white transition duration-300 shadow-lg flex flex-col justify-between';

    const isSeries = Boolean(
      movie.isSerie ||
      String(movie.id || '').includes('_S') ||
      (movie.temporadas && movie.temporadas.length > 0) ||
      (movie.episodios && movie.episodios.length > 0) ||
      (movie.categoria && movie.categoria.toLowerCase().includes('série')) ||
      movie.tipo === 'serie'
    );

    const cover = getMediaCover(movie);
    const title = getMediaName(movie);
    const category = movie.categoria || (isSeries ? 'Série' : 'Filme');

    card.innerHTML = `
      <div>
        <div class="aspect-[2/3] w-full overflow-hidden bg-zinc-900 relative">
          <img src="${escapeHtml(cover)}" class="w-full h-full object-cover group-hover:scale-105 transition duration-500" alt="${escapeHtml(title)}" loading="lazy" referrerpolicy="no-referrer" onerror="this.onerror=null;this.src='${escapeHtml(DEFAULT_MOVIE_COVER)}'">
          <div class="absolute inset-0 bg-gradient-to-t from-[#141418] via-transparent to-black/30"></div>
          ${
            isSeries
              ? '<span class="absolute top-2 right-2 px-2 py-0.5 bg-[#0063e5] text-white text-[9px] font-black rounded shadow uppercase tracking-wide">SÉRIE</span>'
              : '<span class="absolute top-2 right-2 px-2 py-0.5 bg-[#e50914] text-white text-[9px] font-black rounded shadow uppercase tracking-wide">FILME</span>'
          }
        </div>
        <div class="p-3">
          <h4 class="text-xs font-extrabold text-white line-clamp-1 group-hover:text-white transition">${escapeHtml(title)}</h4>
          <span class="text-[10px] text-gray-400 font-medium uppercase tracking-wider mt-0.5 block">${escapeHtml(category)}</span>
        </div>
      </div>
      <div class="px-3 pb-3">
        <span class="w-full py-2 bg-white/10 group-hover:bg-white text-white group-hover:text-black rounded-lg text-[11px] font-extrabold transition flex items-center justify-center gap-1.5">
          <i class="fas fa-play text-[9px]"></i> ${isSeries ? 'Ver Episódios' : 'Selecionar'}
        </span>
      </div>`;

    card.onclick = async () => {
      if (isSeries) {
        if ((!movie.temporadas || movie.temporadas.length === 0) && (movie.muvi_id || movie.tmdb_id)) {
          const episodesGrid = document.getElementById('episodesGrid');
          const seriesEpisodesContainer = document.getElementById('seriesEpisodesContainer');
          const episodesTitle = document.getElementById('episodesTitle');
          const seasonsSelector = document.getElementById('seasonsSelector');
          catalogGrid.classList.add('hidden');
          if (seriesEpisodesContainer) seriesEpisodesContainer.classList.remove('hidden');
          if (episodesTitle) episodesTitle.textContent = title;
          if (seasonsSelector) seasonsSelector.innerHTML = '';
          if (episodesGrid) {
            episodesGrid.innerHTML = '<div class="col-span-full py-8 text-center text-xs text-gray-400"><i class="fas fa-spinner fa-spin mr-2"></i>Carregando temporadas e episódios...</div>';
          }
          try {
            let data = null;
            if (typeof window !== 'undefined' && window.PKCatalog?.fetchSeriesEpisodes) {
              data = await window.PKCatalog.fetchSeriesEpisodes(movie).catch(() => null);
            }
            if (!data?.seasons?.length) {
              const qs = new URLSearchParams();
              if (movie.tmdb_id) qs.set('tmdb_id', String(movie.tmdb_id));
              if (movie.muvi_id) qs.set('series_id', String(movie.muvi_id));
              const token = await getSupabaseAccessTokenSafe(false);
              const headers = token ? { Authorization: `Bearer ${token}` } : {};
              const res = await fetch(`/api/muvi/series-episodes?${qs.toString()}`, { headers, credentials: 'same-origin' });
              if (res.ok) data = await res.json().catch(() => null);
              if (!data?.seasons?.length) {
                const fbRes = await fetch(`/api/redemuvi?action=series-episodes&${qs.toString()}`, { credentials: 'same-origin' });
                if (fbRes.ok) data = await fbRes.json().catch(() => null);
              }
            }
            if (data?.ok && Array.isArray(data.seasons) && data.seasons.length > 0) {
              movie.temporadas = data.seasons.map((s) => ({
                numero: s.season_num,
                nome: `${s.season_num}ª Temporada`,
                episodios: (s.episodes || []).map((ep) => ({
                  id: ep.id,
                  episode_id: ep.episode_id,
                  series_id: ep.series_id || data.series_id || movie.muvi_id || '',
                  tmdb_id: ep.tmdb_id || data.tmdb_id || movie.tmdb_id || '',
                  season_num: ep.season_num || s.season_num,
                  episode_num: ep.episode_num,
                  ext: ep.ext || 'mp4',
                  numero: ep.episode_num,
                  nome: ep.title || `Episódio ${ep.episode_num}`,
                  embed_url: buildItemPlayUrl({
                    ...ep,
                    series_id: ep.series_id || data.series_id || movie.muvi_id || '',
                    tmdb_id: ep.tmdb_id || data.tmdb_id || movie.tmdb_id || '',
                    season_num: ep.season_num || s.season_num,
                    episode_num: ep.episode_num
                  }),
                  capa: ep.capa || cover
                }))
              }));
            }
          } catch (_) {}
        }
        if (movie.temporadas && movie.temporadas.length > 0) {
          renderSeriesEpisodes(movie);
        } else {
          showToast('Nenhum episódio encontrado para esta série.');
          if (seriesEpisodesContainer) seriesEpisodesContainer.classList.add('hidden');
          catalogGrid.classList.remove('hidden');
        }
      } else {
        const mediaUrl = getMediaUrl(movie) || buildItemPlayUrl({ ...movie, isSerie: false });
        if (!mediaUrl) {
          showToast('Este item não possui um link de reprodução válido.');
          return;
        }
        selectMediaAndClose({
          ...movie,
          id: movie.id || `media_${Date.now()}`,
          nome: title,
          capa: cover,
          embed_url: mediaUrl,
          categoria: category
        });
      }
    };
    catalogGrid.appendChild(card);
  });

  catalogRenderedCount = nextIndex;
}

export function renderCatalog(movies) {
  const catalogGrid = document.getElementById('catalogGrid');
  if (!catalogGrid) return;
  catalogGrid.innerHTML = '';

  const scrollContainer = document.getElementById('catalogScrollContainer');
  if (scrollContainer) scrollContainer.scrollTop = 0;

  catalogMoviesToRender = movies || [];
  catalogRenderedCount = 0;

  if (catalogMoviesToRender.length === 0) {
    catalogGrid.innerHTML = `
      <div class="col-span-full py-12 text-center text-gray-500">
        <i class="fas fa-search text-3xl mb-2 opacity-50"></i>
        <p class="text-xs font-semibold">Nenhum título encontrado.</p>
      </div>`;
    return;
  }

  renderNextCatalogChunk();
}

function renderEpisodesList(season, seriesItem) {
  const episodesGrid = document.getElementById('episodesGrid');
  if (!episodesGrid) return;
  episodesGrid.innerHTML = '';

  const episodes = season.episodios || [];
  if (episodes.length === 0) {
    episodesGrid.innerHTML =
      '<p class="text-xs text-gray-500 col-span-2 py-4">Nenhum episódio encontrado para esta temporada.</p>';
    return;
  }

  episodes.forEach((ep, idx) => {
    const seasonNum = season.numero || ep.season_num || 1;
    const epNum = ep.numero || ep.episode_num || idx + 1;
    const mergedEp = {
      ...ep,
      series_id: ep.series_id || seriesItem.muvi_id || '',
      tmdb_id: ep.tmdb_id || seriesItem.tmdb_id || '',
      season_num: seasonNum,
      episode_num: epNum
    };
    const epUrl =
      getMediaUrl(mergedEp) ||
      buildItemPlayUrl(mergedEp) ||
      getMediaUrl(seriesItem);
    const epName = ep.nome || ep.titulo || `Episódio ${epNum}`;
    const seriesName = getMediaName(seriesItem);

    const div = document.createElement('button');
    div.type = 'button';
    div.className =
      'w-full text-left p-3 rounded-xl bg-[#141418] border border-white/10 hover:border-white/35 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white flex items-center justify-between gap-3 cursor-pointer transition duration-200 group';
    div.innerHTML = `
      <div class="flex items-center gap-3 min-w-0">
        <div class="w-9 h-9 rounded-lg bg-[#0063e5]/15 text-sky-400 group-hover:bg-white group-hover:text-black flex items-center justify-center font-extrabold text-xs transition duration-200 flex-shrink-0">
          ${escapeHtml(String(epNum))}
        </div>
        <div class="min-w-0">
          <h5 class="text-xs font-bold text-white truncate">${escapeHtml(epName)}</h5>
          <span class="text-[10px] text-gray-400">${escapeHtml(seriesName)} • T${escapeHtml(String(seasonNum))}</span>
        </div>
      </div>
      <span class="px-3 py-1.5 bg-white/10 group-hover:bg-white text-white group-hover:text-black rounded-lg text-[11px] font-extrabold transition flex items-center gap-1 flex-shrink-0">
        <i class="fas fa-play text-[9px]"></i> Assistir
      </span>`;
    div.onclick = () => {
      if (!epUrl) {
        showToast('Este episódio não possui um link de reprodução válido.');
        return;
      }
      selectMediaAndClose({
        ...mergedEp,
        id: ep.id || `ep_${seasonNum}_${epNum}_${Date.now()}`,
        nome: `${seriesName} - T${seasonNum}:E${epNum} (${epName})`,
        capa: safeHttpUrl(ep.capa, getMediaCover(seriesItem)),
        embed_url: epUrl,
        categoria: 'Série'
      });
    };
    episodesGrid.appendChild(div);
  });
}

function renderSeriesEpisodes(seriesItem) {
  const catalogGrid = document.getElementById('catalogGrid');
  const seriesEpisodesContainer = document.getElementById('seriesEpisodesContainer');
  if (!catalogGrid || !seriesEpisodesContainer) return;

  catalogGrid.classList.add('hidden');
  seriesEpisodesContainer.classList.remove('hidden');

  const episodesTitle = document.getElementById('episodesTitle');
  const seasonsSelector = document.getElementById('seasonsSelector');
  if (episodesTitle) episodesTitle.textContent = getMediaName(seriesItem);

  let seasons = seriesItem.temporadas || [];
  if (!seasons.length && seriesItem.episodios) {
    seasons = [{ numero: 1, nome: '1ª Temporada', episodios: seriesItem.episodios }];
  }

  if (seasonsSelector) {
    seasonsSelector.innerHTML = '';
    seasons.forEach((season, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `px-3.5 py-2 rounded-lg text-xs font-bold transition duration-200 flex-shrink-0 cursor-pointer ${
        idx === 0 ? 'bg-white text-black' : 'bg-[#141418] border border-white/10 text-gray-300 hover:text-white'
      }`;
      btn.textContent = season.nome || `${season.numero || idx + 1}ª Temporada`;
      btn.onclick = () => {
        Array.from(seasonsSelector.children).forEach((c) => {
          c.className =
            'px-3.5 py-2 rounded-lg text-xs font-bold transition duration-200 flex-shrink-0 cursor-pointer bg-[#141418] border border-white/10 text-gray-300 hover:text-white';
        });
        btn.className =
          'px-3.5 py-2 rounded-lg text-xs font-bold transition duration-200 flex-shrink-0 cursor-pointer bg-white text-black';
        renderEpisodesList(season, seriesItem);
      };
      seasonsSelector.appendChild(btn);
    });
  }

  if (seasons.length > 0) renderEpisodesList(seasons[0], seriesItem);
}

async function selectMediaAndClose(mediaItem) {
  const { roomUuid, isAdmin, channel } = getCtx();
  if (!roomUuid || !isAdmin) {
    showToast('Apenas o ADMIN pode alterar a mídia.');
    return;
  }
  if (selectingMediaInFlight) return;
  selectingMediaInFlight = true;
  try {
    hasHostManuallyPaused = false;
    const updatedState = await selectRoomMedia(roomUuid, mediaItem, true);
    const effectiveState = updatedState || {
      room_id: roomUuid,
      media_id: mediaItem.id,
      media_title: mediaItem.nome,
      media_cover: mediaItem.capa,
      media_url: getMediaUrl(mediaItem),
      media_category: mediaItem.categoria || 'Geral',
      player_type: 'html5',
      is_playing: true,
      playback_position: 0,
      playback_rate: 1.0,
      updated_at: new Date().toISOString()
    };
    callbacks.onRoomStateUpdated?.(effectiveState);
    if (channel) {
      channel.send({
        type: 'broadcast',
        event: 'playback_sync',
        payload: {
          isPlaying: true,
          currentTime: 0,
          playbackRate: 1.0,
          sentAt: Date.now()
        }
      }).catch(() => {});
    }
    const catalogModal = document.getElementById('catalogModal');
    const seriesEpisodesContainer = document.getElementById('seriesEpisodesContainer');
    const catalogGrid = document.getElementById('catalogGrid');
    if (catalogModal) catalogModal.classList.add('hidden');
    if (seriesEpisodesContainer) seriesEpisodesContainer.classList.add('hidden');
    if (catalogGrid) catalogGrid.classList.remove('hidden');
    showToast(`Mídia alterada para: ${mediaItem.nome}`);
  } catch (err) {
    console.error(err);
    showToast(err?.message || 'Erro ao selecionar mídia.');
  } finally {
    selectingMediaInFlight = false;
  }
}

function renderPollOptionsInCreator() {
  const container = document.getElementById('pollOptionsContainer');
  if (!container) return;
  container.innerHTML = '';

  currentPollCreatorOptions.forEach((opt, idx) => {
    const div = document.createElement('div');
    div.className = 'flex items-center gap-2 p-2 bg-zinc-900 border border-white/10 rounded-xl relative group';
    const cover = safeHttpUrl(opt.cover || opt.capa, '');
    div.innerHTML = `
      <span class="text-[10px] font-black text-amber-400 bg-amber-500/10 px-2 py-1 rounded-lg border border-amber-500/20 flex-shrink-0">#${idx + 1}</span>
      ${cover ? `<img src="${escapeHtml(cover)}" class="w-8 h-10 object-cover rounded-lg border border-white/10 flex-shrink-0 shadow">` : ''}
      <div class="flex-grow flex flex-col gap-0.5 min-w-0">
        <input type="text" value="${escapeHtml(opt.text)}" data-opt-input="${idx}" placeholder="Nome da opção ou filme..." class="poll-opt-text-input w-full bg-zinc-950 border border-white/10 rounded-lg px-2.5 py-1 text-xs text-white focus:outline-none focus:border-amber-400">
        ${opt.category ? `<span class="text-[9px] text-gray-400 px-0.5">${escapeHtml(opt.category)}</span>` : ''}
      </div>
      ${
        currentPollCreatorOptions.length > 2
          ? `<button type="button" data-remove-opt="${idx}" class="poll-remove-opt-btn w-7 h-7 rounded-lg bg-red-500/10 hover:bg-red-500/30 text-red-400 flex items-center justify-center transition flex-shrink-0 cursor-pointer" title="Remover opção"><i class="fas fa-trash-alt text-xs"></i></button>`
          : ''
      }`;
    container.appendChild(div);
  });
}

export function updatePollOptionText(index, val) {
  if (currentPollCreatorOptions[index]) {
    currentPollCreatorOptions[index].text = String(val || '').trim();
  }
}

export function removePollOption(index) {
  if (currentPollCreatorOptions.length > 2) {
    currentPollCreatorOptions.splice(index, 1);
    renderPollOptionsInCreator();
  }
}

export function addCustomTextOption() {
  if (currentPollCreatorOptions.length >= 6) {
    showToast('Máximo de 6 opções por enquete.');
    return;
  }
  currentPollCreatorOptions.push({
    id: `opt_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
    text: 'Nova Opção',
    cover: '',
    category: ''
  });
  renderPollOptionsInCreator();
}

export function openPollCreatorModal() {
  const { profile, allMovies, isAdmin } = getCtx();
  if (!(profile?.vip || isAdmin)) {
    openVipRequiredModal('poll');
    return;
  }
  if (!currentPollCreatorOptions || currentPollCreatorOptions.length === 0) {
    if (allMovies.length >= 2) {
      const m1 = allMovies[0];
      const m2 = allMovies[1];
      currentPollCreatorOptions = [
        { id: 'opt_1', text: m1.nome || 'Filme 1', cover: m1.capa || m1.imagem || '', category: m1.categoria || 'Filme', movieId: m1.id },
        { id: 'opt_2', text: m2.nome || 'Filme 2', cover: m2.capa || m2.imagem || '', category: m2.categoria || 'Filme', movieId: m2.id }
      ];
    } else {
      currentPollCreatorOptions = [
        { id: 'opt_1', text: 'Opção 1', cover: '', category: '' },
        { id: 'opt_2', text: 'Opção 2', cover: '', category: '' }
      ];
    }
  }
  renderPollOptionsInCreator();
  document.getElementById('createPollModal')?.classList.remove('hidden');
}

export function closeCreatePollModal() {
  document.getElementById('createPollModal')?.classList.add('hidden');
}

async function renderCreateRoomSeriesEpisodePicker(seriesItem) {
  const list = document.getElementById('pollMovieListContainer');
  if (!list) return;
  list.innerHTML = '';

  const seriesName = getMediaName(seriesItem);
  const seriesCover = getMediaCover(seriesItem);

  const headerBar = document.createElement('div');
  headerBar.className = 'flex items-center justify-between gap-2 pb-2 mb-2 border-b border-white/10';
  headerBar.innerHTML = `
    <button type="button" id="backFromCreateSeriesBtn" class="px-3 py-1.5 bg-zinc-900 hover:bg-zinc-800 border border-white/10 rounded-lg text-xs font-bold text-gray-200 flex items-center gap-1.5 cursor-pointer">
      <i class="fas fa-chevron-left text-[10px]"></i> Voltar
    </button>
    <span class="text-xs font-extrabold text-white truncate">${escapeHtml(seriesName)}</span>
  `;
  list.appendChild(headerBar);

  headerBar.querySelector('#backFromCreateSeriesBtn')?.addEventListener('click', () => {
    renderPollMovieSelectionList(getCtx().allMovies);
  });

  if ((!seriesItem.temporadas || !seriesItem.temporadas.length) && (seriesItem.muvi_id || seriesItem.tmdb_id)) {
    const loader = document.createElement('div');
    loader.className = 'text-center py-6 text-xs text-gray-400';
    loader.innerHTML = '<i class="fas fa-spinner fa-spin mr-2"></i>Carregando temporadas e episódios...';
    list.appendChild(loader);
    try {
      let data = null;
      if (typeof window !== 'undefined' && window.PKCatalog?.fetchSeriesEpisodes) {
        data = await window.PKCatalog.fetchSeriesEpisodes(seriesItem).catch(() => null);
      }
      if (!data?.seasons?.length) {
        const qs = new URLSearchParams();
        if (seriesItem.tmdb_id) qs.set('tmdb_id', String(seriesItem.tmdb_id));
        if (seriesItem.muvi_id) qs.set('series_id', String(seriesItem.muvi_id));
        const token = await getSupabaseAccessTokenSafe(false);
        const headers = token ? { Authorization: `Bearer ${token}` } : {};
        const res = await fetch(`/api/muvi/series-episodes?${qs.toString()}`, { headers, credentials: 'same-origin' });
        if (res.ok) data = await res.json().catch(() => null);
        if (!data?.seasons?.length) {
          const fbRes = await fetch(`/api/redemuvi?action=series-episodes&${qs.toString()}`, { credentials: 'same-origin' });
          if (fbRes.ok) data = await fbRes.json().catch(() => null);
        }
      }
      if (data?.ok && Array.isArray(data.seasons) && data.seasons.length > 0) {
        seriesItem.temporadas = data.seasons.map((s) => ({
          numero: s.season_num,
          nome: `${s.season_num}ª Temporada`,
          episodios: (s.episodes || []).map((ep) => ({
            id: ep.id,
            episode_id: ep.episode_id,
            series_id: ep.series_id || data.series_id || seriesItem.muvi_id || '',
            tmdb_id: ep.tmdb_id || data.tmdb_id || seriesItem.tmdb_id || '',
            season_num: ep.season_num || s.season_num,
            episode_num: ep.episode_num,
            ext: ep.ext || 'mp4',
            numero: ep.episode_num,
            nome: ep.title || `Episódio ${ep.episode_num}`,
            embed_url: buildItemPlayUrl({
              ...ep,
              series_id: ep.series_id || data.series_id || seriesItem.muvi_id || '',
              tmdb_id: ep.tmdb_id || data.tmdb_id || seriesItem.tmdb_id || '',
              season_num: ep.season_num || s.season_num,
              episode_num: ep.episode_num
            }),
            capa: ep.capa || seriesCover
          }))
        }));
      }
    } catch (_) {}
    loader.remove();
  }

  let seasons = seriesItem.temporadas || [];
  if (!seasons.length && seriesItem.episodios) {
    seasons = [{ numero: 1, nome: '1ª Temporada', episodios: seriesItem.episodios }];
  }

  if (!seasons.length) {
    const emptyDiv = document.createElement('div');
    emptyDiv.className = 'text-center py-6 text-xs text-gray-400';
    emptyDiv.textContent = 'Nenhum episódio disponível para esta série.';
    list.appendChild(emptyDiv);
    return;
  }

  const seasonsBar = document.createElement('div');
  seasonsBar.className = 'flex items-center gap-1.5 overflow-x-auto pb-2 mb-2';
  const epListWrap = document.createElement('div');
  epListWrap.className = 'space-y-2';

  const drawEpisodes = (season) => {
    epListWrap.innerHTML = '';
    const seasonNum = season.numero || 1;
    (season.episodios || []).forEach((ep, idx) => {
      const epNum = ep.numero || ep.episode_num || idx + 1;
      const mergedEp = {
        ...ep,
        series_id: ep.series_id || seriesItem.muvi_id || '',
        tmdb_id: ep.tmdb_id || seriesItem.tmdb_id || '',
        season_num: seasonNum,
        episode_num: epNum
      };
      const epUrl = getMediaUrl(mergedEp) || buildItemPlayUrl(mergedEp) || getMediaUrl(seriesItem);
      const epName = ep.nome || ep.titulo || `Episódio ${epNum}`;
      const epBtn = document.createElement('button');
      epBtn.type = 'button';
      epBtn.className =
        'w-full flex items-center justify-between gap-2.5 p-2.5 bg-[#141418] hover:bg-zinc-800 border border-white/10 hover:border-white/35 rounded-xl text-left cursor-pointer transition group';
      epBtn.innerHTML = `
        <div class="flex items-center gap-2.5 min-w-0">
          <span class="w-8 h-8 rounded-lg bg-[#0063e5]/15 text-sky-400 group-hover:bg-white group-hover:text-black flex items-center justify-center text-xs font-extrabold flex-shrink-0">${escapeHtml(String(epNum))}</span>
          <div class="min-w-0">
            <div class="text-xs font-bold text-white truncate">${escapeHtml(epName)}</div>
            <div class="text-[10px] text-gray-400 truncate">${escapeHtml(seriesName)} • T${escapeHtml(String(seasonNum))}</div>
          </div>
        </div>
        <span class="px-2.5 py-1 bg-white/10 group-hover:bg-white text-white group-hover:text-black text-[10px] font-extrabold rounded-lg flex-shrink-0">Escolher</span>
      `;
      epBtn.onclick = () => {
        if (!epUrl) {
          showToast('Este episódio não possui link de reprodução.');
          return;
        }
        callbacks.onSelectCreateRoomMovie?.({
          ...mergedEp,
          id: ep.id || `${seriesItem.id || 'serie'}_S${seasonNum}E${epNum}`,
          nome: `${seriesName} - T${seasonNum}:E${epNum} (${epName})`,
          capa: safeHttpUrl(ep.capa, seriesCover),
          embed_url: epUrl,
          categoria: 'Série'
        });
        closePollMovieSelector();
        showToast(`Episódio "${seriesName} T${seasonNum}:E${epNum}" selecionado!`);
      };
      epListWrap.appendChild(epBtn);
    });
  };

  seasons.forEach((season, idx) => {
    const sBtn = document.createElement('button');
    sBtn.type = 'button';
    sBtn.className = `px-3 py-1.5 rounded-lg text-[11px] font-bold flex-shrink-0 cursor-pointer transition ${
      idx === 0 ? 'bg-white text-black' : 'bg-[#141418] border border-white/10 text-gray-300 hover:text-white'
    }`;
    sBtn.textContent = season.nome || `${season.numero || idx + 1}ª Temporada`;
    sBtn.onclick = () => {
      Array.from(seasonsBar.children).forEach((c) => {
        c.className =
          'px-3 py-1.5 rounded-lg text-[11px] font-bold flex-shrink-0 cursor-pointer transition bg-[#141418] border border-white/10 text-gray-300 hover:text-white';
      });
      sBtn.className =
        'px-3 py-1.5 rounded-lg text-[11px] font-bold flex-shrink-0 cursor-pointer transition bg-white text-black';
      drawEpisodes(season);
    };
    seasonsBar.appendChild(sBtn);
  });

  list.append(seasonsBar, epListWrap);
  drawEpisodes(seasons[0]);
}

function renderPollMovieSelectionList(movies) {
  const list = document.getElementById('pollMovieListContainer');
  if (!list) return;
  list.innerHTML = '';

  if (!movies || movies.length === 0) {
    list.innerHTML = '<div class="text-center py-8 text-xs text-gray-400">Nenhum filme encontrado.</div>';
    return;
  }

  movies.slice(0, 80).forEach((m) => {
    const title = m.nome || 'Filme sem título';
    const cover = getMediaCover(m);
    const isSeries = Boolean(m.isSerie || String(m.id || '').includes('_S') || m.tipo === 'serie' || (m.temporadas && m.temporadas.length > 0) || (m.episodios && m.episodios.length > 0));
    const category = m.categoria || (isSeries ? 'Série' : 'Filme');

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className =
      'w-full flex items-center gap-3 p-2.5 bg-[#141418] hover:bg-zinc-800 border border-white/10 hover:border-white/35 rounded-xl transition text-left cursor-pointer group';
    btn.onclick = () => {
      if (movieSelectorTarget === 'create_room') {
        if (isSeries) {
          renderCreateRoomSeriesEpisodePicker(m);
          return;
        }
        const resolvedUrl = getMediaUrl(m) || (m.muvi_id ? `/api/play/movie/${m.muvi_id}?ext=${encodeURIComponent(m.ext || 'mp4')}` : '');
        if (!resolvedUrl) {
          showToast('Este título não possui um link de reprodução válido.');
          return;
        }
        callbacks.onSelectCreateRoomMovie?.({
          ...m,
          nome: title,
          capa: cover,
          embed_url: resolvedUrl,
          categoria: category
        });
        closePollMovieSelector();
        showToast(`"${title}" selecionado para estrear a sala!`);
      } else {
        if (currentPollCreatorOptions.length >= 6) {
          showToast('Máximo de 6 opções por enquete.');
          return;
        }
        currentPollCreatorOptions.push({
          id: `opt_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
          text: title,
          cover,
          category,
          movieId: m.id
        });
        renderPollOptionsInCreator();
        closePollMovieSelector();
        showToast(`Filme "${title}" adicionado à enquete!`);
      }
    };

    const actionLabel =
      movieSelectorTarget === 'create_room'
        ? (isSeries ? 'Ver Episódios' : 'Selecionar')
        : '+ Adicionar';
    btn.innerHTML = `
      <img src="${escapeHtml(cover)}" class="w-10 h-12 object-cover rounded-lg border border-white/10 flex-shrink-0 shadow" referrerpolicy="no-referrer" onerror="this.onerror=null;this.src='${escapeHtml(DEFAULT_MOVIE_COVER)}'">
      <div class="flex flex-col min-w-0 flex-grow">
        <span class="text-xs font-bold text-white group-hover:text-sky-300 transition truncate">${escapeHtml(title)}</span>
        <span class="text-[10px] text-gray-400">${escapeHtml(category)}</span>
      </div>
      <span class="px-2.5 py-1 bg-white/10 text-white text-[10px] font-extrabold rounded-lg group-hover:bg-white group-hover:text-black transition flex-shrink-0">${actionLabel}</span>`;
    list.appendChild(btn);
  });
}

export function setMovieSelectorTarget(target) {
  movieSelectorTarget = target;
}

async function ensureMoviesLoadedForModal() {
  const existing = getCtx().allMovies;
  if (Array.isArray(existing) && existing.length > 0) return existing;
  if (typeof callbacks.ensureMoviesCatalog === 'function') {
    const loaded = await callbacks.ensureMoviesCatalog();
    if (Array.isArray(loaded) && loaded.length > 0) return loaded;
  }
  return await fetchMoviesCatalog();
}

export async function openPollMovieSelector() {
  movieSelectorTarget = 'poll';
  const titleEl = document.getElementById('movieSelectorTitle');
  if (titleEl) titleEl.textContent = 'Escolher Filme para a Enquete';
  document.getElementById('pollMovieSelectorModal')?.classList.remove('hidden');

  const searchInput = document.getElementById('pollMovieSearchInput');
  if (searchInput) {
    searchInput.value = '';
    searchInput.oninput = debounce((e) => {
      const term = e.target.value.toLowerCase();
      const filtered = getCtx().allMovies.filter(
        (m) =>
          (m.nome && m.nome.toLowerCase().includes(term)) ||
          (m.categoria && m.categoria.toLowerCase().includes(term))
      );
      renderPollMovieSelectionList(filtered);
    }, 180);
  }

  let movies = getCtx().allMovies;
  if (!movies || movies.length === 0) {
    const list = document.getElementById('pollMovieListContainer');
    if (list) {
      list.innerHTML = '<div class="text-center py-8 text-xs text-gray-400"><i class="fas fa-spinner fa-spin mr-2"></i>Carregando catálogo...</div>';
    }
    movies = await ensureMoviesLoadedForModal();
  }
  renderPollMovieSelectionList(movies);
}

export async function openCreateRoomMovieSelector() {
  movieSelectorTarget = 'create_room';
  const titleEl = document.getElementById('movieSelectorTitle');
  if (titleEl) titleEl.textContent = 'Escolher Filme Inicial da Sala';
  document.getElementById('pollMovieSelectorModal')?.classList.remove('hidden');

  const searchInput = document.getElementById('pollMovieSearchInput');
  if (searchInput) {
    searchInput.value = '';
    searchInput.oninput = debounce((e) => {
      const term = e.target.value.toLowerCase();
      const filtered = getCtx().allMovies.filter(
        (m) =>
          (m.nome && m.nome.toLowerCase().includes(term)) ||
          (m.categoria && m.categoria.toLowerCase().includes(term))
      );
      renderPollMovieSelectionList(filtered);
    }, 180);
  }

  let movies = getCtx().allMovies;
  if (!movies || movies.length === 0) {
    const list = document.getElementById('pollMovieListContainer');
    if (list) {
      list.innerHTML = '<div class="text-center py-8 text-xs text-gray-400"><i class="fas fa-spinner fa-spin mr-2"></i>Carregando catálogo...</div>';
    }
    movies = await ensureMoviesLoadedForModal();
  }
  renderPollMovieSelectionList(movies);
}

export function closePollMovieSelector() {
  document.getElementById('pollMovieSelectorModal')?.classList.add('hidden');
}

export async function handleSendPollSubmit() {
  const questionInput = document.getElementById('pollQuestionInput');
  const question = questionInput ? questionInput.value.trim() : 'Qual vai ser o próximo filme? 🍿';
  if (!question) {
    showToast('Por favor, insira a pergunta da enquete.');
    return;
  }

  const validOptions = currentPollCreatorOptions
    .filter((o) => o.text && o.text.trim().length > 0)
    .slice(0, 6);
  if (validOptions.length < 2) {
    showToast('Adicione pelo menos 2 opções para a enquete.');
    return;
  }

  const { roomUuid, user } = getCtx();
  if (!roomUuid || !user) {
    showToast('Conecte-se a uma sala para enviar enquetes.');
    return;
  }

  const pollPayload = {
    id: `poll_${Date.now()}`,
    question,
    options: validOptions.map((o) => ({
      id: o.id,
      text: o.text.trim(),
      capa: o.cover || o.capa || ''
    }))
  };

  try {
    const { error } = await supabase.rpc('send_room_message', {
      p_room_id: roomUuid,
      p_msg_type: 'poll',
      p_content: question,
      p_reply_to_id: null,
      p_poll_data: pollPayload
    });
    if (error) throw error;
    currentPollCreatorOptions = [];
    closeCreatePollModal();
    showToast('🚀 Enquete lançada com sucesso no chat!');
  } catch (err) {
    console.error('Erro ao enviar enquete:', err);
    showToast(err?.message || 'Erro ao enviar enquete.');
  }
}

export async function voteOnPoll(messageId, optionIndex) {
  const { roomUuid, user } = getCtx();
  if (!user || !roomUuid) {
    showToast('Você precisa estar em uma sala para votar!');
    return;
  }

  try {
    const { error } = await supabase.rpc('vote_room_poll', {
      p_message_id: messageId,
      p_option_index: Number(optionIndex)
    });
    if (error) throw error;
    showToast('Voto registrado!');
  } catch (err) {
    console.error('Erro ao registrar voto:', err);
    showToast(err?.message || 'Não foi possível registrar seu voto.');
  }
}

function setupControlsAndChatDOM() {
  if (controlsDomBound) return;
  controlsDomBound = true;

  const videoPlayer = document.getElementById('nativeVideo');
  const iframePlayer = document.getElementById('mainIframe');
  const youtubePlayerWrapper = document.getElementById('youtubePlayerWrapper');
  const playBtn = document.getElementById('playBtn');
  const timeline = document.getElementById('timeline');
  const timeDisplay = document.getElementById('timeDisplay');
  const fullscreenBtn = document.getElementById('fullscreenBtn');
  const iframeOverlay = document.getElementById('iframeOverlay');
  const unmuteAudioBtn = document.getElementById('unmuteAudioBtn');
  const autoplayPlayOverlay = document.getElementById('autoplayPlayOverlay');

  let lastVideoFormattedTime = '';
  if (videoPlayer) {
    videoPlayer.addEventListener(
      'timeupdate',
      () => {
        const dur = videoPlayer.duration || 0;
        const cur = videoPlayer.currentTime || 0;
        if (timeline && document.activeElement !== timeline) {
          timeline.max = dur;
          timeline.value = cur;
        }
        const formatted = `${formatTime(cur)} / ${formatTime(dur)}`;
        if (timeDisplay && formatted !== lastVideoFormattedTime) {
          lastVideoFormattedTime = formatted;
          timeDisplay.textContent = formatted;
        }
        if (!videoPlayer.paused && (videoPlayer.readyState >= 3 || cur > 0.15)) {
          clearStallTimer();
          hideBufferingSpinner();
        }
      },
      { passive: true }
    );
    videoPlayer.addEventListener('durationchange', () => {
      if (timeline) timeline.max = videoPlayer.duration || 0;
    });
    videoPlayer.addEventListener('waiting', () => {
      if (videoPlayer.style.display !== 'none' && videoPlayer.src) {
        showBufferingSpinner();
        videoPlayer._pkScheduleStall?.();
      }
    });
    videoPlayer.addEventListener('stalled', () => {
      if (videoPlayer.style.display !== 'none' && videoPlayer.src) {
        videoPlayer._pkScheduleStall?.();
      }
    });
    videoPlayer.addEventListener('loadedmetadata', () => {
      videoPlayer._pkOnMetaSeek?.();
      if (videoPlayer.readyState >= 2 || hasHostManuallyPaused) {
        clearStallTimer();
        hideBufferingSpinner();
      }
    });
    videoPlayer.addEventListener('loadeddata', () => {
      clearStallTimer();
      hideBufferingSpinner();
      hideVideoRetryOverlay();
    });
    videoPlayer.addEventListener('canplay', () => {
      clearStallTimer();
      hideBufferingSpinner();
      hideVideoRetryOverlay();
    });
    videoPlayer.addEventListener('canplaythrough', () => {
      clearStallTimer();
      hideBufferingSpinner();
      hideVideoRetryOverlay();
    });
    videoPlayer.addEventListener('seeked', hideBufferingSpinner);
    videoPlayer.addEventListener('ended', hideBufferingSpinner);
    videoPlayer.addEventListener('play', () => {
      hideVideoRetryOverlay();
      if (playBtn) playBtn.innerHTML = '<i class="fas fa-pause text-xs"></i>';
      updateAutoplayOverlayUi(videoPlayer.muted ? 'muted' : 'playing');
    });
    videoPlayer.addEventListener('playing', () => {
      clearStallTimer();
      hideBufferingSpinner();
      hideVideoRetryOverlay();
      if (playBtn) playBtn.innerHTML = '<i class="fas fa-pause text-xs"></i>';
      updateAutoplayOverlayUi(videoPlayer.muted ? 'muted' : 'playing');
    });
    videoPlayer.addEventListener('pause', () => {
      hideBufferingSpinner();
      if (playBtn) playBtn.innerHTML = '<i class="fas fa-play text-xs"></i>';
    });
    videoPlayer.onclick = () => {
      const isTouchDevice = window.matchMedia && window.matchMedia('(hover: none)').matches;
      if (isTouchDevice) {
        const cont = document.getElementById('playerAreaContainer');
        if (cont) {
          cont.classList.toggle('player-idle');
        }
        return;
      }
      if (!getCtx().isAdmin) {
        showToast('Apenas o ADMIN pode controlar a reprodução.');
        return;
      }
      playBtn?.click();
    };
  }

  if (playBtn) {
    playBtn.addEventListener('click', async () => {
      if (!getCtx().isAdmin) {
        showToast('Apenas o ADMIN pode dar Play/Pause.');
        return;
      }
      if (isMobileTvRemoteMode) {
        const nextPlaying = !remoteIsPlaying;
        const nextPos = getEstimatedRemotePlaybackPos();
        hasHostManuallyPaused = !nextPlaying;
        await applyRemotePlaybackChange(nextPlaying, nextPos);
        return;
      }
      if (youtubePlayerWrapper && youtubePlayerWrapper.style.display !== 'none' && ytPlayer && isYtReady) {
        const state = ytPlayer.getPlayerState();
        if (state === window.YT?.PlayerState?.PLAYING) {
          hasHostManuallyPaused = true;
          ytPlayer.pauseVideo();
          playBtn.innerHTML = '<i class="fas fa-play text-xs"></i>';
        } else {
          hasHostManuallyPaused = false;
          try { ytPlayer.unMute(); } catch (_) {}
          ytPlayer.playVideo();
          updateAutoplayOverlayUi('playing');
          playBtn.innerHTML = '<i class="fas fa-pause text-xs"></i>';
        }
        scheduleTvSync();
        return;
      }
      if (videoPlayer && videoPlayer.style.display !== 'none') {
        if (videoPlayer.paused) {
          hasHostManuallyPaused = false;
          if (videoRecoveryInFlight) return;
          videoRecoveryInFlight = true;
          try {
            if (activePlaybackAttempt && activePlaybackAttempt.seq === mediaLoadSeq) {
              await activePlaybackAttempt.promise;
              if (!videoPlayer.paused && !videoPlayer.error) {
                scheduleTvSync();
                return;
              }
            }

            const curSrc = String(videoPlayer.currentSrc || videoPlayer.src || '');
            const hasHardError = Boolean(videoPlayer.error) || (videoPlayer.networkState === 3 && !videoPlayer.src);

            const tryNextVideoCandidate = async () => {
              if (!lastOriginalMediaUrl) {
                if (videoPlayer.src) {
                  videoPlayer.load();
                  return await waitForVideoPlayable(videoPlayer, 8000);
                }
                return false;
              }
              const candidates = buildVideoSourceCandidates(lastOriginalMediaUrl, curSrc);
              const curIdx = candidates.indexOf(curSrc);
              const remaining = curIdx >= 0 ? candidates.slice(curIdx + 1) : candidates.filter((u) => u !== curSrc);
              if (remaining.length === 0) {
                remaining.push(getProxyStreamUrl(lastOriginalMediaUrl, true));
              }
              for (const nextUrl of remaining) {
                videoFallbackTriedForUrl = lastOriginalMediaUrl;
                try {
                  videoPlayer.pause();
                  videoPlayer.removeAttribute('src');
                  videoPlayer.load();
                } catch (_) {}
                if (nextUrl.includes('_r=')) {
                  await new Promise((r) => setTimeout(r, 550));
                }
                videoPlayer.src = nextUrl;
                videoPlayer.load();
                const ok = await waitForVideoPlayable(videoPlayer, 7000);
                if (ok && !videoPlayer.error) {
                  return true;
                }
              }
              return false;
            };

            if (hasHardError) {
              await tryNextVideoCandidate();
            } else if (videoPlayer.readyState < 1) {
              await waitForVideoPlayable(videoPlayer, 8000);
            }

            if (videoPlayer.error) {
              const diag = await diagnoseVideoProxyFailure(
                lastOriginalMediaUrl || videoPlayer.currentSrc,
                videoPlayer.error
              );
              if (diag.ok && diag.url) {
                attachNativeOrHlsSource(videoPlayer, diag.url, lastOriginalMediaUrl || diag.url, window._lastRoomState, getCtx().isAdmin, mediaLoadSeq);
                scheduleTvSync();
                return;
              }
              playBtn.innerHTML = '<i class="fas fa-play text-xs"></i>';
              showToast(diag.message);
              showVideoRetryOverlay(diag.message, () => playBtn.click());
              return;
            }

            if (!videoPlayer.paused) {
              updateAutoplayOverlayUi(videoPlayer.muted ? 'muted' : 'playing');
              scheduleTvSync();
              return;
            }

            try {
              videoPlayer.muted = false;
              await videoPlayer.play();
              updateAutoplayOverlayUi('playing');
            } catch (err) {
              if (err?.name === 'NotAllowedError') {
                try {
                  videoPlayer.muted = true;
                  await videoPlayer.play();
                  updateAutoplayOverlayUi('muted');
                } catch (_) {
                  playBtn.innerHTML = '<i class="fas fa-play text-xs"></i>';
                  updateAutoplayOverlayUi('blocked');
                }
              } else if (err?.name !== 'AbortError') {
                const recovered = await tryNextVideoCandidate();
                if (recovered) {
                  const started = await attemptVideoPlayback(videoPlayer, 0, mediaLoadSeq);
                  if (started) {
                    scheduleTvSync();
                    return;
                  }
                }
                if (!videoPlayer.error && videoPlayer.readyState === 0) {
                  playBtn.innerHTML = '<i class="fas fa-play text-xs"></i>';
                  showToast('Carregando vídeo, aguarde um instante...');
                } else {
                  const diag = await diagnoseVideoProxyFailure(
                    lastOriginalMediaUrl || videoPlayer.currentSrc,
                    videoPlayer.error
                  );
                  if (diag.ok && diag.url) {
                    attachNativeOrHlsSource(videoPlayer, diag.url, lastOriginalMediaUrl || diag.url, window._lastRoomState, getCtx().isAdmin, mediaLoadSeq);
                    scheduleTvSync();
                    return;
                  }
                  playBtn.innerHTML = '<i class="fas fa-play text-xs"></i>';
                  showToast(diag.message);
                  showVideoRetryOverlay(diag.message, () => playBtn.click());
                }
              }
            }
          } finally {
            videoRecoveryInFlight = false;
          }
          scheduleTvSync();
        } else {
          hasHostManuallyPaused = true;
          videoPlayer.pause();
          scheduleTvSync();
        }
      }
    });
  }

  if (timeline) {
    timeline.addEventListener('input', () => {
      const { isAdmin, roomUuid, channel } = getCtx();
      if (!isAdmin) {
        showToast('Apenas o ADMIN pode alterar o progresso.');
        return;
      }
      if (isMobileTvRemoteMode) {
        const pos = Number(timeline.value) || 0;
        applyRemotePlaybackChange(remoteIsPlaying, pos);
        return;
      }
      if (youtubePlayerWrapper && youtubePlayerWrapper.style.display !== 'none' && ytPlayer && isYtReady) {
        ytPlayer.seekTo(Number(timeline.value), true);
        syncYtHostState(true);
        scheduleTvSync();
        return;
      }
      if (videoPlayer && videoPlayer.style.display !== 'none') {
        const pos = Number(timeline.value) || 0;
        videoPlayer.currentTime = pos;
        if (channel) {
          channel.send({
            type: 'broadcast',
            event: 'playback_sync',
            payload: {
              isPlaying: !videoPlayer.paused,
              currentTime: pos,
              playbackRate: videoPlayer.playbackRate || 1.0,
              sentAt: Date.now()
            }
          }).catch(() => {});
        }
        if (roomUuid) {
          sendPlaybackCommand(roomUuid, !videoPlayer.paused, pos, videoPlayer.playbackRate || 1.0).catch(() => {});
        }
        scheduleTvSync();
      }
    });
  }

  const popupVideoBtn = document.getElementById('popupVideoBtn');
  const exitMiniPopupBtn = document.getElementById('exitMiniPopupBtn');
  if (popupVideoBtn) {
    const syncPopupBtnState = () => {
      const nativePip =
        Boolean(document.pictureInPictureElement) ||
        (videoPlayer && typeof videoPlayer.webkitPresentationMode === 'string' && videoPlayer.webkitPresentationMode === 'picture-in-picture');
      const active = nativePip || isMiniPopupActive;
      popupVideoBtn.classList.toggle('bg-[#0063e5]', active);
      popupVideoBtn.classList.toggle('text-white', true);
      popupVideoBtn.classList.toggle('bg-white/10', !active);
      popupVideoBtn.title = active ? 'Sair do Popup' : 'Assistir em Popup sincronizado';
      popupVideoBtn.setAttribute('aria-pressed', active ? 'true' : 'false');
    };

    const setMiniPopupMode = (enabled) => {
      const cont = document.getElementById('playerAreaContainer');
      if (!cont) return;
      isMiniPopupActive = Boolean(enabled);
      cont.classList.toggle('pk-popup-miniplayer', isMiniPopupActive);
      document.body.classList.toggle('pk-miniplayer-active', isMiniPopupActive);
      if (exitMiniPopupBtn) exitMiniPopupBtn.classList.toggle('hidden', !isMiniPopupActive);
      if (!isMiniPopupActive) {
        cont.style.left = '';
        cont.style.top = '';
        cont.style.right = '';
        cont.style.bottom = '';
      }
      syncPopupBtnState();
    };

    if (exitMiniPopupBtn) {
      exitMiniPopupBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        setMiniPopupMode(false);
      });
    }

    // Drag support when floating mini-player popup fallback is active
    const contForDrag = document.getElementById('playerAreaContainer');
    if (contForDrag) {
      let dragState = null;
      contForDrag.addEventListener('pointerdown', (e) => {
        if (!isMiniPopupActive) return;
        if (e.target.closest('button, input, a')) return;
        const rect = contForDrag.getBoundingClientRect();
        dragState = {
          pointerId: e.pointerId,
          startX: e.clientX,
          startY: e.clientY,
          origLeft: rect.left,
          origTop: rect.top,
          width: rect.width,
          height: rect.height
        };
      });
      window.addEventListener('pointermove', (e) => {
        if (!dragState || e.pointerId !== dragState.pointerId || !isMiniPopupActive) return;
        const dx = e.clientX - dragState.startX;
        const dy = e.clientY - dragState.startY;
        const maxLeft = Math.max(8, window.innerWidth - dragState.width - 8);
        const maxTop = Math.max(8, window.innerHeight - dragState.height - 8);
        const nextLeft = Math.max(8, Math.min(maxLeft, dragState.origLeft + dx));
        const nextTop = Math.max(8, Math.min(maxTop, dragState.origTop + dy));
        contForDrag.style.left = `${nextLeft}px`;
        contForDrag.style.top = `${nextTop}px`;
        contForDrag.style.right = 'auto';
        contForDrag.style.bottom = 'auto';
      });
      const stopDrag = (e) => {
        if (dragState && e.pointerId === dragState.pointerId) {
          dragState = null;
        }
      };
      window.addEventListener('pointerup', stopDrag);
      window.addEventListener('pointercancel', stopDrag);
    }

    if (videoPlayer) {
      videoPlayer.addEventListener('enterpictureinpicture', syncPopupBtnState);
      videoPlayer.addEventListener('leavepictureinpicture', syncPopupBtnState);
      videoPlayer.addEventListener('webkitpresentationmodechanged', syncPopupBtnState);
    }

    popupVideoBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const canNativeVideo =
        videoPlayer && videoPlayer.style.display !== 'none' && currentLoadedPlayerType === 'html5';

      if (document.pictureInPictureElement) {
        try {
          await document.exitPictureInPicture();
        } catch (_) {}
        syncPopupBtnState();
        return;
      }

      if (
        canNativeVideo &&
        typeof videoPlayer.webkitPresentationMode === 'string' &&
        videoPlayer.webkitPresentationMode === 'picture-in-picture'
      ) {
        try {
          videoPlayer.webkitSetPresentationMode('inline');
        } catch (_) {}
        syncPopupBtnState();
        return;
      }

      if (isMiniPopupActive) {
        setMiniPopupMode(false);
        return;
      }

      if (document.fullscreenElement || document.webkitFullscreenElement) {
        try {
          if (document.exitFullscreen) await document.exitFullscreen();
          else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
        } catch (_) {}
      }

      if (canNativeVideo) {
        if (videoPlayer.readyState < 1) {
          await waitForVideoPlayable(videoPlayer, 3000);
        }
        if (
          document.pictureInPictureEnabled &&
          !videoPlayer.disablePictureInPicture &&
          typeof videoPlayer.requestPictureInPicture === 'function' &&
          videoPlayer.readyState >= 1
        ) {
          try {
            await videoPlayer.requestPictureInPicture();
            syncPopupBtnState();
            showToast('Modo Popup ativo com sincronia em tempo real!');
            return;
          } catch (_) {}
        }
        if (
          typeof videoPlayer.webkitSupportsPresentationMode === 'function' &&
          videoPlayer.webkitSupportsPresentationMode('picture-in-picture')
        ) {
          try {
            videoPlayer.webkitSetPresentationMode('picture-in-picture');
            syncPopupBtnState();
            showToast('Modo Popup ativo com sincronia em tempo real!');
            return;
          } catch (_) {}
        }
      }

      setMiniPopupMode(true);
      showToast('Player em Popup flutuante com sincronia em tempo real!');
    });
  }

  if (fullscreenBtn) {
    const updateFullscreenIcon = () => {
      const isFS = Boolean(document.fullscreenElement || document.webkitFullscreenElement);
      fullscreenBtn.innerHTML = isFS ? '<i class="fas fa-compress text-xs"></i>' : '<i class="fas fa-expand text-xs"></i>';
      fullscreenBtn.title = isFS ? 'Sair da Tela Cheia' : 'Tela Cheia';
      if (isFS) lockLandscapeOrientation();
      else unlockOrientation();
    };
    document.addEventListener('fullscreenchange', updateFullscreenIcon);
    document.addEventListener('webkitfullscreenchange', updateFullscreenIcon);

    fullscreenBtn.addEventListener('click', () => {
      if (isMiniPopupActive) {
        const cont = document.getElementById('playerAreaContainer');
        cont?.classList.remove('pk-popup-miniplayer');
        cont && (cont.style.left = '', cont.style.top = '', cont.style.right = '', cont.style.bottom = '');
        isMiniPopupActive = false;
        document.body.classList.remove('pk-miniplayer-active');
        document.getElementById('exitMiniPopupBtn')?.classList.add('hidden');
      }
      const playerContainer = document.getElementById('playerAreaContainer') || videoPlayer?.parentElement;
      if (!document.fullscreenElement && !document.webkitFullscreenElement) {
        if (playerContainer?.requestFullscreen) {
          playerContainer.requestFullscreen({ navigationUI: 'hide' }).then(lockLandscapeOrientation).catch(lockLandscapeOrientation);
        } else if (playerContainer?.webkitRequestFullscreen) {
          playerContainer.webkitRequestFullscreen();
          lockLandscapeOrientation();
        } else if (videoPlayer?.webkitEnterFullscreen) {
          videoPlayer.webkitEnterFullscreen();
          lockLandscapeOrientation();
        }
      } else {
        if (document.exitFullscreen) {
          document.exitFullscreen().then(unlockOrientation).catch(unlockOrientation);
        } else if (document.webkitExitFullscreen) {
          document.webkitExitFullscreen();
          unlockOrientation();
        }
      }
    });

    const playerAreaContainer = document.getElementById('playerAreaContainer');
    if (playerAreaContainer) {
      let fsIdleTimer = null;
      const wakeFs = () => {
        playerAreaContainer.classList.add('fs-controls-visible');
        if (fsIdleTimer) clearTimeout(fsIdleTimer);
        fsIdleTimer = setTimeout(() => {
          if (document.fullscreenElement || document.webkitFullscreenElement) {
            playerAreaContainer.classList.remove('fs-controls-visible');
          }
        }, 4000);
      };
      playerAreaContainer.addEventListener('mousemove', wakeFs);
      playerAreaContainer.addEventListener('touchstart', wakeFs, { passive: true });
      playerAreaContainer.addEventListener('click', wakeFs);
    }
  }

  if (iframeOverlay) {
    iframeOverlay.addEventListener('click', (e) => {
      if (!getCtx().isAdmin && e.target !== unmuteAudioBtn && !unmuteAudioBtn?.contains(e.target)) {
        showToast('Apenas o Host pode controlar a reprodução do vídeo.');
      }
    });
  }

  if (autoplayPlayOverlay) {
    autoplayPlayOverlay.addEventListener('click', async (e) => {
      e.stopPropagation();
      const { isAdmin } = getCtx();
      hasHostManuallyPaused = false;
      updateAutoplayOverlayUi('hidden');

      if (youtubePlayerWrapper && youtubePlayerWrapper.style.display !== 'none' && ytPlayer && isYtReady) {
        try {
          ytPlayer.unMute();
          ytPlayer.playVideo();
          if (isAdmin) syncYtHostState(true);
          else if (window._lastRoomState) syncYtParticipantPlayer(window._lastRoomState);
          scheduleTvSync();
        } catch (_) {}
        return;
      }

      if (videoPlayer && videoPlayer.style.display !== 'none') {
        if (videoPlayer.readyState < 1 && !videoPlayer.error) {
          await waitForVideoPlayable(videoPlayer, 8000);
        }
        if (videoPlayer.error) {
          const diag = await diagnoseVideoProxyFailure(
            lastOriginalMediaUrl || videoPlayer.currentSrc,
            videoPlayer.error
          );
          if (diag.ok && diag.url) {
            attachNativeOrHlsSource(videoPlayer, diag.url, lastOriginalMediaUrl || diag.url, window._lastRoomState, isAdmin, mediaLoadSeq);
            return;
          }
          showToast(diag.message);
          showVideoRetryOverlay(diag.message, () => {
            if (lastOriginalMediaUrl) {
              attachNativeOrHlsSource(videoPlayer, getProxyStreamUrl(lastOriginalMediaUrl, 'manual'), lastOriginalMediaUrl, window._lastRoomState, getCtx().isAdmin, mediaLoadSeq);
            }
          });
          return;
        }
        try {
          videoPlayer.muted = false;
          await videoPlayer.play();
          updateAutoplayOverlayUi('playing');
          if (!isAdmin && window._lastRoomState) {
            syncParticipantPlayer(window._lastRoomState);
          }
          scheduleTvSync();
        } catch (_) {
          try {
            videoPlayer.muted = true;
            await videoPlayer.play();
            updateAutoplayOverlayUi('muted');
            if (!isAdmin && window._lastRoomState) {
              syncParticipantPlayer(window._lastRoomState);
            }
            scheduleTvSync();
          } catch (__) {
            updateAutoplayOverlayUi('blocked');
          }
        }
      }
    });
  }

  if (unmuteAudioBtn) {
    unmuteAudioBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (videoPlayer && videoPlayer.style.display !== 'none') {
        videoPlayer.muted = false;
        if (videoPlayer.paused) videoPlayer.play().catch(() => {});
        updateAutoplayOverlayUi('playing');
        showToast('Áudio ativado!');
      } else if (youtubePlayerWrapper && youtubePlayerWrapper.style.display !== 'none' && ytPlayer && isYtReady) {
        try {
          ytPlayer.unMute();
          ytPlayer.playVideo();
          updateAutoplayOverlayUi('playing');
          showToast('Áudio ativado!');
        } catch (_) {}
      } else if (iframePlayer && iframePlayer.style.display !== 'none') {
        iframePlayer.focus();
        updateAutoplayOverlayUi('playing');
        showToast('Áudio ativado!');
      }
    });
  }

  const playerTvCastBtn = document.getElementById('playerTvCastBtn');
  if (playerTvCastBtn) {
    playerTvCastBtn.addEventListener('click', () => {
      openTvCastModal();
    });
  }

  document.getElementById('closeTvCastModalBtn')?.addEventListener('click', closeTvCastModal);
  document.getElementById('tvCastCopyCodeBtn')?.addEventListener('click', async () => {
    if (!tvPairCode) return;
    try {
      await navigator.clipboard.writeText(tvPairCode);
      showToast(`Código da TV ${tvPairCode} copiado!`);
    } catch (_) {
      showToast(`Código da TV: ${tvPairCode}`);
    }
  });
  document.getElementById('tvCastCopyLinkBtn')?.addEventListener('click', async () => {
    if (!tvPairCode) return;
    const tvUrl = `${window.location.origin}/tv.html?code=${encodeURIComponent(tvPairCode)}`;
    try {
      await navigator.clipboard.writeText(tvUrl);
      showToast('Link da TV copiado!');
    } catch (_) {
      showToast(tvUrl);
    }
  });
  document.getElementById('tvToggleRemoteModeBtn')?.addEventListener('click', () => {
    setMobileTvRemoteMode(!isMobileTvRemoteMode);
    if (isMobileTvRemoteMode) {
      closeTvCastModal();
      showToast('Modo Celular ativado! Vídeo tocando na TV e chat/controle no celular.');
    } else {
      showToast('Vídeo restaurado no celular.');
    }
  });
  document.getElementById('tvNativeCastBtn')?.addEventListener('click', async () => {
    await triggerNativeBrowserCast();
  });
  document.getElementById('tvStopCastBtn')?.addEventListener('click', async () => {
    await stopTvCastSession(true);
    setMobileTvRemoteMode(false);
    closeTvCastModal();
    showToast('Transmissão para a TV encerrada.');
  });

  // Mobile TV Remote overlay controls
  document.getElementById('tvRemotePlayPauseBtn')?.addEventListener('click', async () => {
    if (!getCtx().isAdmin) {
      showToast('Apenas o ADMIN pode controlar a reprodução.');
      return;
    }
    await applyRemotePlaybackChange(!remoteIsPlaying, getEstimatedRemotePlaybackPos());
  });
  document.getElementById('tvRemoteBack10Btn')?.addEventListener('click', async () => {
    if (!getCtx().isAdmin) {
      showToast('Apenas o ADMIN pode controlar a reprodução.');
      return;
    }
    await applyRemotePlaybackChange(remoteIsPlaying, Math.max(0, getEstimatedRemotePlaybackPos() - 10));
  });
  document.getElementById('tvRemoteForward10Btn')?.addEventListener('click', async () => {
    if (!getCtx().isAdmin) {
      showToast('Apenas o ADMIN pode controlar a reprodução.');
      return;
    }
    await applyRemotePlaybackChange(remoteIsPlaying, getEstimatedRemotePlaybackPos() + 10);
  });
  document.getElementById('tvRemotePickMediaBtn')?.addEventListener('click', () => {
    document.getElementById('selectMediaBtn')?.click();
  });
  document.getElementById('tvRemoteShowCodeBtn')?.addEventListener('click', () => {
    openTvCastModal();
  });
  document.getElementById('tvRemoteRestoreVideoBtn')?.addEventListener('click', () => {
    setMobileTvRemoteMode(false);
    showToast('Player restaurado neste dispositivo.');
  });

  const playerChatToggleBtn = document.getElementById('playerChatToggleBtn');
  const playerSideChat = document.getElementById('playerSideChat');
  const closeSideChatBtn = document.getElementById('closeSideChatBtn');
  const mainChatOverlay = document.getElementById('mainChatOverlay');

  const syncChatOverlays = () => {
    if (!playerSideChat) return;
    if (playerSideChat.classList.contains('hidden')) {
      if (mainChatOverlay) mainChatOverlay.classList.add('hidden');
      document.body.classList.remove('chat-open-mobile');
    } else {
      if (mainChatOverlay) mainChatOverlay.classList.remove('hidden');
      document.body.classList.add('chat-open-mobile');
    }
  };

  if (playerChatToggleBtn) {
    playerChatToggleBtn.addEventListener('click', () => {
      if (playerSideChat) {
        playerSideChat.classList.toggle('hidden');
        syncChatOverlays();
      }
      document.getElementById('playerUnreadBadge')?.classList.add('hidden');
    });
  }
  if (closeSideChatBtn && playerSideChat) {
    closeSideChatBtn.addEventListener('click', () => {
      playerSideChat.classList.add('hidden');
      syncChatOverlays();
    });
  }
  const closeSideChatOverlayBtn = document.getElementById('closeSideChatOverlayBtn');
  if (closeSideChatOverlayBtn && playerSideChat) {
    closeSideChatOverlayBtn.addEventListener('click', () => {
      playerSideChat.classList.add('hidden');
      syncChatOverlays();
    });
  }

  let playerIdleTimer = null;
  const resetPlayerIdle = () => {
    const container = document.getElementById('playerAreaContainer');
    if (container) container.classList.remove('player-idle');
    if (playerIdleTimer) clearTimeout(playerIdleTimer);
    const isPlaying = videoPlayer && !videoPlayer.paused && videoPlayer.style.display !== 'none';
    if (isPlaying) {
      playerIdleTimer = setTimeout(() => {
        const cont = document.getElementById('playerAreaContainer');
        const controls = document.getElementById('customControls');
        const topOverlay = document.getElementById('playerTopOverlay');
        if (cont && !cont.matches(':hover') && (!controls || !controls.matches(':hover')) && (!topOverlay || !topOverlay.matches(':hover'))) {
          cont.classList.add('player-idle');
        }
      }, 3000);
    }
  };

  const playerContainerEl = document.getElementById('playerAreaContainer');
  if (playerContainerEl) {
    ['mousemove', 'touchstart', 'touchmove', 'click', 'pointerdown'].forEach((evt) => {
      playerContainerEl.addEventListener(evt, resetPlayerIdle, { passive: true });
    });
  }
  const topZone = document.getElementById('fsTopHoverZone');
  const bottomZone = document.getElementById('fsBottomHoverZone');
  [topZone, bottomZone].forEach((zone) => {
    if (!zone) return;
    ['mouseenter', 'mousemove', 'click', 'touchstart'].forEach((evt) => {
      zone.addEventListener(evt, resetPlayerIdle, { passive: true });
    });
  });

  if (videoPlayer) {
    videoPlayer.addEventListener('play', resetPlayerIdle);
    videoPlayer.addEventListener('pause', () => {
      document.getElementById('playerAreaContainer')?.classList.remove('player-idle');
      if (playerIdleTimer) clearTimeout(playerIdleTimer);
    });
  }

  // Keyboard shortcuts
  window.addEventListener('keydown', (e) => {
    const activeRoomView = document.getElementById('activeRoomView');
    if (!getCtx().roomCode || !activeRoomView || activeRoomView.classList.contains('hidden')) return;
    if (e.ctrlKey || e.altKey || e.metaKey) return;

    const activeTag = document.activeElement?.tagName?.toLowerCase() || '';
    const targetTag = e.target?.tagName?.toLowerCase() || '';
    const isInteractive = (tag) => ['input', 'textarea', 'select', 'button', 'option', 'canvas', 'iframe'].includes(tag);
    if (isInteractive(activeTag) || isInteractive(targetTag)) return;
    if (document.activeElement?.isContentEditable || e.target?.isContentEditable) return;

    const modals = [
      'roomInfoModal',
      'catalogModal',
      'vipRequiredModal',
      'createPollModal',
      'createRoomModal',
      'pollMovieSelectorModal',
      'transferLeadershipModal',
      'userProfilePopup',
      'tvCastModal'
    ];
    if (modals.some((id) => {
      const el = document.getElementById(id);
      return el && !el.classList.contains('hidden');
    })) return;

    const key = e.key.toLowerCase();
    if (key === 'f') {
      e.preventDefault();
      document.getElementById('fullscreenBtn')?.click();
    } else if (e.code === 'Space' || key === ' ') {
      e.preventDefault();
      document.getElementById('playBtn')?.click();
    } else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && getCtx().isAdmin) {
      if (isMobileTvRemoteMode) {
        e.preventDefault();
        const delta = e.key === 'ArrowRight' ? 10 : -10;
        applyRemotePlaybackChange(remoteIsPlaying, Math.max(0, getEstimatedRemotePlaybackPos() + delta));
        return;
      }
      if (videoPlayer && videoPlayer.style.display !== 'none') {
        e.preventDefault();
        const delta = e.key === 'ArrowRight' ? 10 : -10;
        const dur = Number.isFinite(videoPlayer.duration) ? videoPlayer.duration : Infinity;
        const nextPos = Math.max(0, Math.min(dur, (videoPlayer.currentTime || 0) + delta));
        videoPlayer.currentTime = nextPos;
        const { roomUuid, channel } = getCtx();
        if (channel) {
          channel.send({
            type: 'broadcast',
            event: 'playback_sync',
            payload: {
              isPlaying: !videoPlayer.paused,
              currentTime: nextPos,
              playbackRate: videoPlayer.playbackRate || 1.0,
              sentAt: Date.now()
            }
          }).catch(() => {});
        }
        if (roomUuid) {
          sendPlaybackCommand(roomUuid, !videoPlayer.paused, nextPos, videoPlayer.playbackRate || 1.0).catch(() => {});
        }
        scheduleTvSync();
      }
    } else if (key === 'm') {
      e.preventDefault();
      if (videoPlayer && videoPlayer.style.display !== 'none') {
        videoPlayer.muted = !videoPlayer.muted;
        updateAutoplayOverlayUi(videoPlayer.muted ? 'muted' : 'playing');
        showToast(videoPlayer.muted ? 'Áudio mutado!' : 'Áudio ativado!');
      } else if (youtubePlayerWrapper && youtubePlayerWrapper.style.display !== 'none' && ytPlayer && isYtReady) {
        if (ytPlayer.isMuted()) {
          ytPlayer.unMute();
          showToast('Áudio ativado!');
        } else {
          ytPlayer.mute();
          showToast('Áudio mutado!');
        }
      }
    }
  });

  // Chat composer containers, send buttons & textarea inputs (form-free for mobile autofill safety)
  const mainChatForm = document.getElementById('mainChatForm');
  const sideChatForm = document.getElementById('sideChatForm');
  const sendChatBtn = document.getElementById('sendChatBtn');
  const sendSideChatBtn = document.getElementById('sendSideChatBtn');
  const chatInput = document.getElementById('chatInput');
  const sideChatInput = document.getElementById('sideChatInput');

  if (mainChatForm && mainChatForm.tagName === 'FORM') {
    mainChatForm.addEventListener('submit', (e) => {
      e.preventDefault();
      handleSendChatMessage('main');
    });
  }
  if (sideChatForm && sideChatForm.tagName === 'FORM') {
    sideChatForm.addEventListener('submit', (e) => {
      e.preventDefault();
      handleSendChatMessage('side');
    });
  }
  if (sendChatBtn) sendChatBtn.addEventListener('click', () => handleSendChatMessage('main'));
  if (sendSideChatBtn) sendSideChatBtn.addEventListener('click', () => handleSendChatMessage('side'));
  if (chatInput) {
    chatInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        handleSendChatMessage('main');
      }
    });
  }
  if (sideChatInput) {
    sideChatInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        handleSendChatMessage('side');
      }
    });
  }

  document.getElementById('cancelReplyBtn')?.addEventListener('click', clearReply);
  document.getElementById('sideCancelReplyBtn')?.addEventListener('click', clearReply);

  // Delegated chat click handlers (replies + polls)
  const handleContainerClick = (e) => {
    const replyBtn = e.target.closest('.chat-reply-btn');
    if (replyBtn) {
      const msgId = replyBtn.getAttribute('data-id');
      const senderName = replyBtn.getAttribute('data-name');
      const text = replyBtn.getAttribute('data-text');
      if (msgId && senderName) setReply(msgId, senderName, text || '');
      return;
    }
    const voteBtn = e.target.closest('.poll-vote-btn');
    if (voteBtn) {
      const msgId = voteBtn.getAttribute('data-msg-id');
      const optIdx = Number(voteBtn.getAttribute('data-opt-idx'));
      if (msgId && !Number.isNaN(optIdx)) voteOnPoll(msgId, optIdx);
    }
  };
  document.getElementById('chatMessages')?.addEventListener('click', handleContainerClick);
  document.getElementById('sideChatMessages')?.addEventListener('click', handleContainerClick);

  // Poll creator delegated events
  const pollOptionsContainer = document.getElementById('pollOptionsContainer');
  if (pollOptionsContainer) {
    pollOptionsContainer.addEventListener('change', (e) => {
      const input = e.target.closest('.poll-opt-text-input');
      if (input) {
        const idx = Number(input.getAttribute('data-opt-input'));
        updatePollOptionText(idx, input.value);
      }
    });
    pollOptionsContainer.addEventListener('click', (e) => {
      const btn = e.target.closest('.poll-remove-opt-btn');
      if (btn) {
        const idx = Number(btn.getAttribute('data-remove-opt'));
        removePollOption(idx);
      }
    });
  }

  // Reactions & Stickers delegation
  document.addEventListener('click', async (e) => {
    if (e.target.closest('#closeReactionsBtn')) {
      const bar = document.getElementById('quickReactionsBar');
      bar?.classList.add('hidden');
      document.getElementById('toggleReactionsBtn')?.setAttribute('aria-expanded', 'false');
      return;
    }
    if (e.target.closest('#closeSideReactionsBtn')) {
      const sideBar = document.getElementById('sideQuickReactionsBar');
      sideBar?.classList.add('hidden');
      document.getElementById('sideToggleReactionsBtn')?.setAttribute('aria-expanded', 'false');
      return;
    }
    if (e.target.closest('#toggleReactionsBtn')) {
      const bar = document.getElementById('quickReactionsBar');
      const btn = document.getElementById('toggleReactionsBtn');
      if (bar) {
        const willOpen = bar.classList.contains('hidden');
        bar.classList.toggle('hidden');
        btn?.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
        if (willOpen && window.innerWidth <= 768) {
          const ci = document.getElementById('chatInput');
          if (document.activeElement === ci) ci.blur();
          const cm = document.getElementById('chatMessages');
          if (cm) requestAnimationFrame(() => { cm.scrollTop = cm.scrollHeight; });
        }
      }
      return;
    }
    if (e.target.closest('#sideToggleReactionsBtn')) {
      const sideBar = document.getElementById('sideQuickReactionsBar');
      const sideBtn = document.getElementById('sideToggleReactionsBtn');
      if (sideBar) {
        const willOpen = sideBar.classList.contains('hidden');
        sideBar.classList.toggle('hidden');
        sideBtn?.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
      }
      return;
    }
    const reactionBtn = e.target.closest('.quick-reaction-btn');
    if (reactionBtn) {
      const reaction = reactionBtn.getAttribute('data-reaction');
      if (reaction) await sendChatMessageText(reaction, 'text');
      return;
    }
    const gifBtn = e.target.closest('.quick-gif-btn');
    if (gifBtn) {
      const isVipGif = gifBtn.getAttribute('data-vip') === 'true';
      const isVip = Boolean(getCtx().profile?.vip);
      if (isVipGif && !isVip) {
        showToast('👑 As figurinhas com borda dourada são exclusivas para membros VIP!');
        openVipRequiredModal('gif');
        return;
      }
      const gifUrl = gifBtn.getAttribute('data-gif');
      if (gifUrl) await sendChatMessageText(gifUrl, 'gif');
    }
  });

  const toggleMediaInfoBtn = document.getElementById('toggleMediaInfoBtn');
  const activeMediaInfoDrawer = document.getElementById('activeMediaInfoDrawer');
  if (toggleMediaInfoBtn && activeMediaInfoDrawer) {
    toggleMediaInfoBtn.addEventListener('click', () => {
      const isHidden = activeMediaInfoDrawer.classList.toggle('hidden');
      toggleMediaInfoBtn.setAttribute('aria-expanded', String(!isHidden));
    });
  }

  // Catalog controls
  const catalogModal = document.getElementById('catalogModal');
  const selectMediaBtn = document.getElementById('selectMediaBtn');
  const closeCatalogBtn = document.getElementById('closeCatalogBtn');
  const backToCatalogBtn = document.getElementById('backToCatalogBtn');
  const catalogGrid = document.getElementById('catalogGrid');
  const seriesEpisodesContainer = document.getElementById('seriesEpisodesContainer');
  const customUrlForm = document.getElementById('customUrlForm');
  const customUrlInput = document.getElementById('customUrlInput');
  const searchInput = document.getElementById('searchInput');
  const tabCatalogBtn = document.getElementById('tabCatalogBtn');
  const tabCustomUrlBtn = document.getElementById('tabCustomUrlBtn');
  const catalogSearchSection = document.getElementById('catalogSearchSection');
  const customUrlSection = document.getElementById('customUrlSection');
  const catalogScrollContainer = document.getElementById('catalogScrollContainer');

  if (selectMediaBtn) {
    selectMediaBtn.addEventListener('click', async () => {
      if (catalogModal) catalogModal.classList.remove('hidden');
      if (seriesEpisodesContainer) seriesEpisodesContainer.classList.add('hidden');
      if (catalogGrid) catalogGrid.classList.remove('hidden');
      let movies = getCtx().allMovies;
      if (!movies || movies.length === 0) {
        if (catalogGrid) {
          catalogGrid.innerHTML =
            '<div class="col-span-full py-12 text-center text-gray-400 text-xs"><i class="fas fa-spinner fa-spin mr-2"></i>Carregando catálogo...</div>';
        }
        movies = await ensureMoviesLoadedForModal();
      }
      renderCatalog(movies);
    });
  }
  if (closeCatalogBtn) {
    closeCatalogBtn.addEventListener('click', () => {
      if (catalogModal) catalogModal.classList.add('hidden');
      if (seriesEpisodesContainer) seriesEpisodesContainer.classList.add('hidden');
      if (catalogGrid) catalogGrid.classList.remove('hidden');
    });
  }
  if (backToCatalogBtn) {
    backToCatalogBtn.addEventListener('click', () => {
      if (seriesEpisodesContainer) seriesEpisodesContainer.classList.add('hidden');
      if (catalogGrid) catalogGrid.classList.remove('hidden');
    });
  }
  if (customUrlForm) {
    customUrlForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!getCtx().isAdmin) {
        showToast('Apenas o ADMIN pode alterar a mídia.');
        return;
      }
      const raw = customUrlInput ? customUrlInput.value.trim() : '';
      const cleanUrl = normalizeMediaStreamUrl(raw) || safeHttpUrl(extractSrcIfIframe(raw), '');
      if (!cleanUrl) {
        showToast('Cole uma URL http:// ou https:// válida.');
        return;
      }
      let name = 'Vídeo Personalizado';
      if (cleanUrl.includes('youtube.com') || cleanUrl.includes('youtu.be')) name = 'Vídeo do YouTube';
      else if (cleanUrl.match(/\.(mp4|webm|m3u8|mov|m4v|ts)($|\?)/i)) name = 'Vídeo MP4 / Stream';

      await selectMediaAndClose({
        id: `custom_${Date.now()}`,
        nome: name,
        capa: DEFAULT_MOVIE_COVER,
        embed_url: cleanUrl,
        categoria: 'Personalizado'
      });
      if (customUrlInput) customUrlInput.value = '';
    });
  }

  if (searchInput) {
    searchInput.addEventListener(
      'input',
      debounce((e) => {
        const term = e.target.value.toLowerCase();
        const filtered = getCtx().allMovies.filter(
          (m) =>
            (m.nome && m.nome.toLowerCase().includes(term)) ||
            (m.categoria && m.categoria.toLowerCase().includes(term))
        );
        renderCatalog(filtered);
      }, 180)
    );
  }

  if (catalogScrollContainer) {
    catalogScrollContainer.onscroll = () => {
      if (
        catalogScrollContainer.scrollHeight -
          catalogScrollContainer.scrollTop -
          catalogScrollContainer.clientHeight <
        120
      ) {
        renderNextCatalogChunk();
      }
    };
  }

  if (tabCatalogBtn && tabCustomUrlBtn) {
    tabCatalogBtn.onclick = () => {
      tabCatalogBtn.className =
        'flex-1 h-9 rounded-lg text-xs font-bold transition flex items-center justify-center gap-2 bg-white text-black shadow cursor-pointer';
      tabCustomUrlBtn.className =
        'flex-1 h-9 rounded-lg text-xs font-bold transition flex items-center justify-center gap-2 text-gray-400 hover:text-white cursor-pointer';
      catalogSearchSection?.classList.remove('hidden');
      customUrlSection?.classList.add('hidden');
    };
    tabCustomUrlBtn.onclick = () => {
      tabCustomUrlBtn.className =
        'flex-1 h-9 rounded-lg text-xs font-bold transition flex items-center justify-center gap-2 bg-white text-black shadow cursor-pointer';
      tabCatalogBtn.className =
        'flex-1 h-9 rounded-lg text-xs font-bold transition flex items-center justify-center gap-2 text-gray-400 hover:text-white cursor-pointer';
      catalogSearchSection?.classList.add('hidden');
      customUrlSection?.classList.remove('hidden');
    };
  }

  document.querySelectorAll('.cat-filter-btn').forEach((btn) => {
    btn.onclick = () => {
      document.querySelectorAll('.cat-filter-btn').forEach((b) => {
        b.className =
          'cat-filter-btn px-3 py-1.5 bg-[#141418] hover:bg-zinc-800 border border-white/10 text-gray-300 rounded-lg text-[11px] font-bold transition flex-shrink-0 cursor-pointer';
      });
      btn.className =
        'cat-filter-btn px-3 py-1.5 bg-white text-black rounded-lg text-[11px] font-extrabold transition flex-shrink-0 cursor-pointer shadow';

      const cat = btn.getAttribute('data-cat');
      const all = getCtx().allMovies;
      if (!cat || cat === 'all') {
        renderCatalog(all);
        return;
      }
      const filtered = all.filter((m) => {
        const catLower = (m.categoria || '').toLowerCase();
        const nameLower = (m.nome || '').toLowerCase();
        const isSeriesItem = Boolean(m.isSerie || m.tipo === 'serie' || String(m.id || '').includes('_S') || catLower.includes('série'));
        if (cat === 'filme') return !isSeriesItem;
        if (cat === 'serie') return isSeriesItem;
        if (cat === 'disney') {
          const disneyKeywords = [
            'disney', 'pixar', 'marvel', 'star wars', 'mickey', 'frozen', 'moana',
            'rei leão', 'lion king', 'avengers', 'vingadores', 'encanto', 'ratatouille',
            'toy story', 'nemo', 'coco', 'cruella', 'malévola', 'aladdin', 'cinderela',
            'bela e a fera', 'luca', 'soul', 'divertida mente', 'inside out', 'onward',
            'dois irmãos', 'elementos', 'elemental', 'wish'
          ];
          return disneyKeywords.some((k) => nameLower.includes(k)) || catLower.includes('disney');
        }
        if (cat === 'kids') return catLower.includes('anim') || catLower.includes('kids') || catLower.includes('desenho') || catLower.includes('família') || catLower.includes('familia');
        if (cat === 'acao') return catLower.includes('ação') || catLower.includes('acao') || catLower.includes('aventura') || catLower.includes('adventure') || catLower.includes('crime');
        if (cat === 'comedia') return catLower.includes('comédia') || catLower.includes('comedia') || catLower.includes('comedy');
        if (cat === 'terror') return catLower.includes('terror') || catLower.includes('suspense') || catLower.includes('horror') || catLower.includes('thriller');
        if (cat === 'ficcao') return catLower.includes('ficção') || catLower.includes('ficcao') || catLower.includes('fantasia') || catLower.includes('sci-fi') || catLower.includes('science');
        if (cat === 'drama') return catLower.includes('drama') || catLower.includes('documentário') || catLower.includes('documentario');
        return true;
      });
      renderCatalog(filtered);
    };
  });
}

function getEstimatedRemotePlaybackPos() {
  if (!remoteIsPlaying) return Math.max(0, remoteBasePos);
  const elapsed = Math.max(0, (Date.now() - remoteUpdatedAt) / 1000);
  return Math.max(0, remoteBasePos + elapsed);
}

function buildTvMediaStatePayload() {
  const baseState = window._lastRoomState ? { ...window._lastRoomState } : null;
  if (!baseState || !baseState.media_url) return null;

  const videoPlayer = document.getElementById('nativeVideo');
  const youtubePlayerWrapper = document.getElementById('youtubePlayerWrapper');

  let isPlaying = Boolean(baseState.is_playing);
  let pos = Number(baseState.playback_position) || 0;
  let rate = Number(baseState.playback_rate) || 1;

  if (isMobileTvRemoteMode) {
    isPlaying = remoteIsPlaying;
    pos = getEstimatedRemotePlaybackPos();
  } else if (videoPlayer && videoPlayer.style.display !== 'none' && currentLoadedPlayerType === 'html5') {
    isPlaying = !videoPlayer.paused;
    pos = Number(videoPlayer.currentTime) || pos;
    rate = Number(videoPlayer.playbackRate) || 1;
  } else if (
    youtubePlayerWrapper &&
    youtubePlayerWrapper.style.display !== 'none' &&
    ytPlayer &&
    isYtReady &&
    ytPlayer.getPlayerState
  ) {
    const st = ytPlayer.getPlayerState();
    isPlaying = st === window.YT?.PlayerState?.PLAYING || st === window.YT?.PlayerState?.BUFFERING;
    pos = Number(ytPlayer.getCurrentTime?.()) || pos;
  }

  return {
    media_id: baseState.media_id || null,
    media_title: baseState.media_title || 'PK Party',
    media_cover: baseState.media_cover || '',
    media_url: redactIptvCredentialsInUrl(lastOriginalMediaUrl || baseState.media_url),
    media_category: baseState.media_category || '',
    player_type: currentLoadedPlayerType || baseState.player_type || 'auto',
    is_playing: isPlaying,
    playback_position: pos,
    playback_rate: rate,
    updated_at: Date.now()
  };
}

function updateTvCastUiIndicators() {
  const tvBtn = document.getElementById('playerTvCastBtn');
  if (tvBtn) {
    tvBtn.classList.toggle('bg-[#e50914]', Boolean(tvPairCode));
    tvBtn.classList.toggle('border-[#e50914]', Boolean(tvPairCode));
    tvBtn.classList.toggle('bg-black/60', !tvPairCode);
    tvBtn.classList.toggle('border-white/20', !tvPairCode);
  }

  const statusBadge = document.getElementById('tvCastStatusBadge');
  if (statusBadge) {
    if (!tvPairCode) {
      statusBadge.className = 'inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-bold bg-zinc-800 text-gray-300 border border-white/10';
      statusBadge.innerHTML = '<span class="w-2 h-2 rounded-full bg-gray-400"></span> Iniciando sessão...';
    } else if (tvConnectedCount > 0) {
      statusBadge.className = 'inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-extrabold bg-emerald-500/15 text-emerald-300 border border-emerald-500/40';
      statusBadge.innerHTML = `<span class="w-2 h-2 rounded-full bg-emerald-400 animate-pulse"></span> TV Conectada (${tvConnectedCount})`;
    } else {
      statusBadge.className = 'inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-bold bg-amber-500/15 text-amber-300 border border-amber-500/35';
      statusBadge.innerHTML = '<span class="w-2 h-2 rounded-full bg-amber-400 animate-pulse"></span> Aguardando TV conectar...';
    }
  }

  const toggleRemoteBtn = document.getElementById('tvToggleRemoteModeBtn');
  if (toggleRemoteBtn) {
    toggleRemoteBtn.innerHTML = isMobileTvRemoteMode
      ? '<i class="fas fa-mobile-alt"></i> <span>Voltar Vídeo no Celular</span>'
      : '<i class="fas fa-gamepad"></i> <span>Modo Celular (Controle + Chat)</span>';
  }
}

function syncTvRemoteOverlayUi() {
  const overlay = document.getElementById('tvRemoteModeOverlay');
  const titleEl = document.getElementById('tvRemoteMediaTitle');
  const codeEl = document.getElementById('tvRemotePairCode');
  const playPauseBtn = document.getElementById('tvRemotePlayPauseBtn');
  const timeLabel = document.getElementById('tvRemoteTimeLabel');
  const adminControls = document.getElementById('tvRemoteAdminControls');
  const guestNotice = document.getElementById('tvRemoteGuestNotice');

  if (!overlay) return;
  if (!isMobileTvRemoteMode) {
    overlay.classList.add('hidden');
    return;
  }

  overlay.classList.remove('hidden');
  if (titleEl) {
    titleEl.textContent = window._lastRoomState?.media_title || 'Nenhum filme selecionado';
  }
  if (codeEl) {
    codeEl.textContent = tvPairCode || '------';
  }
  const { isAdmin } = getCtx();
  adminControls?.classList.toggle('hidden', !isAdmin);
  guestNotice?.classList.toggle('hidden', isAdmin);

  if (playPauseBtn) {
    playPauseBtn.innerHTML = remoteIsPlaying
      ? '<i class="fas fa-pause text-sm"></i><span>Pausar na TV</span>'
      : '<i class="fas fa-play text-sm"></i><span>Dar Play na TV</span>';
  }
  if (timeLabel) {
    timeLabel.textContent = `${formatTime(getEstimatedRemotePlaybackPos())} • ${remoteIsPlaying ? 'Reproduzindo na TV' : 'Pausado'}`;
  }
}

function setMobileTvRemoteMode(enabled) {
  isMobileTvRemoteMode = Boolean(enabled);
  const videoPlayer = document.getElementById('nativeVideo');
  const { isAdmin } = getCtx();

  if (isMobileTvRemoteMode) {
    const mediaState = buildTvMediaStatePayload();
    remoteIsPlaying = Boolean(mediaState?.is_playing);
    remoteBasePos = Number(mediaState?.playback_position) || 0;
    remoteUpdatedAt = Date.now();
    if (videoPlayer && !videoPlayer.paused) {
      videoPlayer.pause();
    }
    if (ytPlayer && isYtReady && ytPlayer.getPlayerState?.() === window.YT?.PlayerState?.PLAYING) {
      ytPlayer.pauseVideo();
    }
    if (remoteUiTimer) clearInterval(remoteUiTimer);
    remoteUiTimer = setInterval(syncTvRemoteOverlayUi, 1000);
  } else {
    if (remoteUiTimer) {
      clearInterval(remoteUiTimer);
      remoteUiTimer = null;
    }
    if (window._lastRoomState && !isAdmin && videoPlayer && videoPlayer.style.display !== 'none') {
      syncParticipantPlayer(window._lastRoomState);
    } else if (remoteIsPlaying && videoPlayer && videoPlayer.style.display !== 'none') {
      attemptVideoPlayback(videoPlayer, getEstimatedRemotePlaybackPos());
    }
  }

  syncTvRemoteOverlayUi();
  updateTvCastUiIndicators();
}

async function applyRemotePlaybackChange(nextPlaying, nextPos) {
  const { roomUuid, channel, isAdmin } = getCtx();
  if (!roomUuid || !isAdmin) return;

  remoteIsPlaying = Boolean(nextPlaying);
  remoteBasePos = Math.max(0, Number(nextPos) || 0);
  remoteUpdatedAt = Date.now();

  if (window._lastRoomState) {
    window._lastRoomState = {
      ...window._lastRoomState,
      is_playing: remoteIsPlaying,
      playback_position: remoteBasePos,
      updated_at: Date.now()
    };
  }

  const timeline = document.getElementById('timeline');
  if (timeline) timeline.value = remoteBasePos;
  const playBtn = document.getElementById('playBtn');
  if (playBtn) {
    playBtn.innerHTML = remoteIsPlaying ? '<i class="fas fa-pause text-xs"></i>' : '<i class="fas fa-play text-xs"></i>';
  }
  syncTvRemoteOverlayUi();

  if (channel) {
    channel.send({
      type: 'broadcast',
      event: 'playback_sync',
      payload: {
        isPlaying: remoteIsPlaying,
        currentTime: remoteBasePos,
        playbackRate: 1.0,
        sentAt: Date.now()
      }
    }).catch(() => {});
  }
  sendPlaybackCommand(roomUuid, remoteIsPlaying, remoteBasePos, 1.0).catch(() => {});
  await pushTvSyncNow({ force: true });
}

function buildTvSyncSignature(roomName, mediaState) {
  const lastMsg = latestTvMessages.length ? latestTvMessages[latestTvMessages.length - 1] : null;
  const msgSig = `${latestTvMessages.length}:${lastMsg?.id || ''}`;
  const votesSig = Object.keys(latestTvPollVotesByMsg || {})
    .sort()
    .map((k) => `${k}=${(latestTvPollVotesByMsg[k] || []).length}`)
    .join(',');
  const posBucket = mediaState?.is_playing
    ? Math.floor((Number(mediaState?.playback_position) || 0) / 5)
    : Math.round(Number(mediaState?.playback_position) || 0);
  return `${roomName || ''}|${mediaState?.media_id || ''}|${mediaState?.media_url || ''}|${Boolean(mediaState?.is_playing)}|${posBucket}|${mediaState?.playback_rate || 1}|${msgSig}|${votesSig}`;
}

export async function pushTvSyncNow({ force = false } = {}) {
  if (!tvPairCode || tvSyncInFlight) return;
  const { roomName } = getCtx();
  const mediaState = buildTvMediaStatePayload();
  const signature = buildTvSyncSignature(roomName, mediaState);
  const now = Date.now();

  if (!force && signature === lastTvPayloadSignature && now - lastTvPushAt < 15000) {
    return;
  }

  tvSyncInFlight = true;
  try {
    const { data } = await supabase.auth.getSession();
    const token = data?.session?.access_token;
    if (!token) return;

    const resp = await fetch('/api/tv/sync', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({
        pairCode: tvPairCode,
        roomName,
        mediaState,
        messages: latestTvMessages,
        pollVotesByMsg: latestTvPollVotesByMsg
      })
    });
    if (resp.status === 404) {
      tvPairCode = null;
      tvConnectedCount = 0;
      lastTvPayloadSignature = '';
      if (tvHeartbeatInterval) {
        clearInterval(tvHeartbeatInterval);
        tvHeartbeatInterval = null;
      }
      updateTvCastUiIndicators();
      return;
    }
    if (resp.ok) {
      lastTvPayloadSignature = signature;
      lastTvPushAt = Date.now();
      const json = await resp.json().catch(() => ({}));
      if (typeof json.tvConnected === 'number') {
        tvConnectedCount = json.tvConnected;
        updateTvCastUiIndicators();
      }
    }
  } catch (_) {
  } finally {
    tvSyncInFlight = false;
  }
}

export function scheduleTvSync() {
  if (!tvPairCode) return;
  if (tvSyncDebounceTimer) clearTimeout(tvSyncDebounceTimer);
  tvSyncDebounceTimer = setTimeout(() => {
    pushTvSyncNow({ force: true });
  }, 140);
}

export async function stopTvCastSession(notifyServer = true) {
  const codeToClose = tvPairCode;
  tvPairCode = null;
  tvConnectedCount = 0;
  lastTvPayloadSignature = '';
  lastTvPushAt = 0;
  if (tvHeartbeatInterval) {
    clearInterval(tvHeartbeatInterval);
    tvHeartbeatInterval = null;
  }
  if (tvSyncDebounceTimer) {
    clearTimeout(tvSyncDebounceTimer);
    tvSyncDebounceTimer = null;
  }
  updateTvCastUiIndicators();
  syncTvRemoteOverlayUi();

  if (notifyServer && codeToClose) {
    try {
      const { data } = await supabase.auth.getSession();
      const token = data?.session?.access_token;
      if (token) {
        await fetch(`/api/tv/session/${encodeURIComponent(codeToClose)}`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${token}` }
        });
      }
    } catch (_) {}
  }
}

async function triggerNativeBrowserCast() {
  const videoPlayer = document.getElementById('nativeVideo');
  if (videoPlayer && videoPlayer.style.display !== 'none') {
    if (videoPlayer.remote?.prompt) {
      try {
        await videoPlayer.remote.prompt();
        return;
      } catch (err) {
        if (err?.name === 'NotAllowedError' || err?.name === 'AbortError') return;
      }
    }
    if (typeof videoPlayer.webkitShowPlaybackTargetPicker === 'function') {
      try {
        videoPlayer.webkitShowPlaybackTargetPicker();
        return;
      } catch (_) {}
    }
  }
  if (typeof window.PresentationRequest === 'function' && tvPairCode) {
    try {
      const req = new window.PresentationRequest([`${window.location.origin}/tv.html?code=${encodeURIComponent(tvPairCode)}`]);
      await req.start();
      return;
    } catch (_) {}
  }
  showToast('Para Chromecast/AirPlay nativo, use o Chrome/Safari ou abra o link da TV acima na sua Smart TV!');
}

export async function openTvCastModal() {
  const { roomUuid, roomName } = getCtx();
  if (!roomUuid) {
    showToast('Entre em uma sala primeiro para transmitir para a TV.');
    return;
  }

  const modal = document.getElementById('tvCastModal');
  const codeDisplay = document.getElementById('tvCastCodeDisplay');
  const linkDisplay = document.getElementById('tvCastLinkText');
  const openTvBtn = document.getElementById('tvCastOpenLinkBtn');
  const qrCanvas = document.getElementById('tvCastQrCanvas');

  if (modal) modal.classList.remove('hidden');
  updateTvCastUiIndicators();

  try {
    const { data } = await supabase.auth.getSession();
    const token = data?.session?.access_token;
    if (!token) {
      showToast('Faça login novamente para iniciar a transmissão para a TV.');
      return;
    }

    const resp = await fetch('/api/tv/session', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({
        roomId: roomUuid,
        roomName,
        mediaState: buildTvMediaStatePayload(),
        messages: latestTvMessages,
        pollVotesByMsg: latestTvPollVotesByMsg
      })
    });
    const json = await resp.json().catch(() => ({}));
    if (!resp.ok || !json.pairCode) {
      throw new Error(json.error || 'Não foi possível criar sessão para TV.');
    }

    tvPairCode = json.pairCode;
    tvConnectedCount = Number(json.tvConnected) || 0;
    const tvUrl = `${window.location.origin}/tv.html?code=${encodeURIComponent(tvPairCode)}`;

    if (codeDisplay) codeDisplay.textContent = tvPairCode;
    if (linkDisplay) linkDisplay.textContent = `${window.location.host}/tv.html`;
    if (openTvBtn) openTvBtn.href = tvUrl;
    if (qrCanvas) {
      await QRCode.toCanvas(qrCanvas, tvUrl, {
        width: 148,
        margin: 1,
        color: { dark: '#000000', light: '#ffffff' }
      }).catch(() => {});
    }

    updateTvCastUiIndicators();
    syncTvRemoteOverlayUi();

    lastTvPayloadSignature = '';
    lastTvPushAt = Date.now();
    if (tvHeartbeatInterval) clearInterval(tvHeartbeatInterval);
    tvHeartbeatInterval = setInterval(() => {
      pushTvSyncNow({ force: false });
    }, 5000);
  } catch (err) {
    console.error('TV Cast setup error:', err);
    showToast(err?.message || 'Erro ao preparar transmissão para a TV.');
  }
}

export function closeTvCastModal() {
  document.getElementById('tvCastModal')?.classList.add('hidden');
}

export function initPlayerAndChat(cbs) {
  callbacks = cbs || {};
  setupControlsAndChatDOM();
  window.openPollCreatorModal = openPollCreatorModal;
  window.closeCreatePollModal = closeCreatePollModal;
  window.closeVipRequiredModal = closeVipRequiredModal;
  window.openVipRequiredModal = openVipRequiredModal;
  window.addCustomTextOption = addCustomTextOption;
  window.openPollMovieSelector = openPollMovieSelector;
  window.openCreateRoomMovieSelector = openCreateRoomMovieSelector;
  window.closePollMovieSelector = closePollMovieSelector;
  window.handleSendPollSubmit = handleSendPollSubmit;
  window.voteOnPoll = voteOnPoll;
  window.removePollOption = removePollOption;
  window.updatePollOptionText = updatePollOptionText;
  window.openTvCastModal = openTvCastModal;
  window.closeTvCastModal = closeTvCastModal;
}

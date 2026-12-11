import { supabase } from './supabaseClient.js';

const AD_CHECKPOINTS_SEC = [600, 2400]; // 10 minutes and 40 minutes
const ACADEMY_AD_VIDEO_URL =
    'https://res.cloudinary.com/dsp0wwibk/video/upload/v1796640712/pkacademy-trailer-filme3-final_gsp1cb.mp4';
const PRE_AD_LEAD_MS = 5000; // 5 seconds silent wait after crossing checkpoint
const PRE_AD_COUNTDOWN_SEC = 5; // 5 seconds visible top-left countdown
const AD_DURATION_SEC = 34; // 34 seconds PK Academy video spot
const AD_SKIP_AFTER_SEC = 15; // Show skip button at 15 seconds of ad
const ACADEMY_AD_STALL_TIMEOUT_MS = 12000; // Fallback to resume movie if ad video stalls
const ACADEMY_AD_MAX_TIMEOUT_MS = 120000; // Hard safety cap for ad video step
const RING_CIRCUMFERENCE = 2 * Math.PI * 11; // ~69.115 for r="11"

const TMDB_READ_TOKEN =
    'eyJhbGciOiJIUzI1NiJ9.eyJhdWQiOiJhZjhiMDMwMGM0OGUyNmE4YjRkYTliYmY1NzE1MTVjZSIsIm5iZiI6MTYyNjE0ODM2Mi4yODgsInN1YiI6IjYwZWQwZTBhMTQwYmFkMDA1ZDMzNWM5OCIsInNjb3BlcyI6WyJhcGlfcmVhZCJdLCJ2ZXJzaW9uIjoxfQ.tI7arb6-CeJzwIJ-W-7Du-LQfg6-UFmCreRRzgtVkUM';
const TMDB_BASE_URL = 'https://api.themoviedb.org/3';
const TMDB_STILL_BASE = 'https://image.tmdb.org/t/p/w300';

let adPlaying = false;
let adStep = null; // 'academy' | null
let shownCheckpoints = new Set();
let pendingCheckpointSec = null;
let adLeadPending = false;
let adLeadTimer = null;
let preCountdownActive = false;
let preCountdownStartedAtMs = 0;
let preCountdownRafId = null;
let preCountdownIntervalId = null;

let academyAdRafId = null;
let academyAdStallTimer = null;
let academyAdMaxTimer = null;
let academyAdCleanupFns = [];
let academyAdCanSkip = false;

let adRafId = null;
let adIntervalId = null;
let adStartedAtMs = 0;
let currentAdScene = 0;
let wasVideoPlayingBeforeAd = false;
let isLiveMedia = false;
let iframeWatchSec = 0;
let iframeWatchInterval = null;
let initialized = false;

// Episodes Gallery State
let episodesOpen = false;
let episodesCloseTimer = null;
let activeSeriesBaseId = '';
let activeEpisodeId = '';
let activeSeriesTitle = 'Série';
let activeSeasonsMap = {};
let activeGallerySeason = 1;
const tmdbSeriesCache = new Map();
const tmdbSeasonCache = new Map();

const SCENE_REEL_COPY = {
    1: {
        step: '01 / 03',
        kicker: 'Celular ou PC · IA Grátis',
        headline: 'Plataforma estilo Netflix & Disney+ pronta em minutos',
    },
    2: {
        step: '02 / 03',
        kicker: '+1.000 Filmes & Séries · Watch Party',
        headline: 'Banco de dados completo e suporte 24 horas',
    },
    3: {
        step: '03 / 03',
        kicker: 'Oferta Exclusiva · Acesso Imediato',
        headline: 'De R$ 130 por apenas R$ 50 com 7 dias de garantia',
    },
};

function formatAdTime(secs) {
    const total = Math.max(0, Math.floor(Number(secs) || 0));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const pad = (n) => String(n).padStart(2, '0');
    return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

function trackCourseAdEvent(eventType) {
    try {
        if (supabase && typeof supabase.rpc === 'function') {
            Promise.resolve(
                supabase.rpc('track_course_event', {
                    p_event_type: eventType,
                    p_referrer: 'player_ad',
                })
            ).catch(() => {});
        }
    } catch (_) {
        // Non-blocking analytics
    }
}

function getNativeVideoEl() {
    return document.getElementById('nativeVideo');
}

function getAcademyAdVideoEl() {
    return document.getElementById('pkAcademyAdVideo');
}

function getIframeEl() {
    return document.getElementById('mainIframe');
}

function detectLiveFromUrlOrDom() {
    if (isLiveMedia) return true;
    try {
        const params = new URLSearchParams(window.location.search);
        if (params.get('canal')) return true;
        const idParam = params.get('id') || '';
        if (idParam.startsWith('live_')) return true;
    } catch (_) {}
    const titleEl = document.getElementById('playerTitle');
    if (titleEl && titleEl.querySelector('.live-badge')) return true;
    return false;
}

function stopPreCountdownNotice() {
    if (preCountdownRafId) {
        cancelAnimationFrame(preCountdownRafId);
        preCountdownRafId = null;
    }
    if (preCountdownIntervalId) {
        clearInterval(preCountdownIntervalId);
        preCountdownIntervalId = null;
    }
    preCountdownActive = false;
    document.body.classList.remove('ad-countdown-active');

    const notice = document.getElementById('pkAdPreNotice');
    if (notice) notice.style.display = 'none';

    const circle = document.getElementById('pkAdPreCountdownCircle');
    if (circle) {
        circle.style.strokeDasharray = String(RING_CIRCUMFERENCE);
        circle.style.strokeDashoffset = '0';
    }
    const secsEl = document.getElementById('pkAdPreSeconds');
    if (secsEl) secsEl.textContent = `${PRE_AD_COUNTDOWN_SEC}s`;
}

function getTargetCheckpoint(currentTimeSec) {
    const cur = Number(currentTimeSec || 0);
    if (!Number.isFinite(cur) || cur < 0) return null;
    let matched = null;
    for (let i = 0; i < AD_CHECKPOINTS_SEC.length; i++) {
        const cp = AD_CHECKPOINTS_SEC[i];
        if (!shownCheckpoints.has(cp) && cur >= cp) {
            matched = cp;
        }
    }
    return matched;
}

function hasRemainingCheckpoints() {
    return shownCheckpoints.size < AD_CHECKPOINTS_SEC.length;
}

function preloadAcademyAdVideo() {
    const adVid = getAcademyAdVideoEl();
    if (!adVid) return;
    if (adVid.getAttribute('src') !== ACADEMY_AD_VIDEO_URL) {
        adVid.src = ACADEMY_AD_VIDEO_URL;
        try {
            adVid.load();
        } catch (_) {}
    }
}

function cleanupAcademyAdVideo() {
    if (academyAdRafId) {
        cancelAnimationFrame(academyAdRafId);
        academyAdRafId = null;
    }
    if (academyAdStallTimer) {
        clearTimeout(academyAdStallTimer);
        academyAdStallTimer = null;
    }
    if (academyAdMaxTimer) {
        clearTimeout(academyAdMaxTimer);
        academyAdMaxTimer = null;
    }
    while (academyAdCleanupFns.length > 0) {
        const fn = academyAdCleanupFns.pop();
        try {
            fn();
        } catch (_) {}
    }
    academyAdCanSkip = false;
    const adVid = getAcademyAdVideoEl();
    if (adVid) {
        try {
            adVid.pause();
        } catch (_) {}
        try {
            adVid.currentTime = 0;
        } catch (_) {}
    }
    const unmuteBtn = document.getElementById('pkAcademyAdUnmuteBtn');
    if (unmuteBtn) unmuteBtn.style.display = 'none';
    const skipBtn = document.getElementById('adSkipBtn');
    if (skipBtn) {
        skipBtn.classList.remove('visible');
        skipBtn.style.display = 'none';
    }
    const adOverlay = document.getElementById('playerAdOverlay');
    if (adOverlay) adOverlay.style.display = 'none';
}

function clearPendingDelay() {
    if (adLeadTimer) {
        clearTimeout(adLeadTimer);
        adLeadTimer = null;
    }
    adLeadPending = false;
    pendingCheckpointSec = null;
    stopPreCountdownNotice();
}

function stopAdTimers() {
    if (adRafId) {
        cancelAnimationFrame(adRafId);
        adRafId = null;
    }
    if (adIntervalId) {
        clearInterval(adIntervalId);
        adIntervalId = null;
    }
}

function resetAdState({ isLive = false } = {}) {
    clearPendingDelay();
    cleanupAcademyAdVideo();
    stopAdTimers();
    adPlaying = false;
    adStep = null;
    window.__pkAdPlaying = false;
    shownCheckpoints.clear();
    wasVideoPlayingBeforeAd = false;
    isLiveMedia = Boolean(isLive);
    iframeWatchSec = 0;
    currentAdScene = 0;

    document.body.classList.remove('ad-playing', 'ad-step-academy');
    const adOverlay = document.getElementById('playerAdOverlay');
    if (adOverlay) {
        adOverlay.style.display = 'none';
    }
}

function startPreCountdownNotice() {
    if (adPlaying || preCountdownActive || detectLiveFromUrlOrDom()) return;

    const videoEl = getNativeVideoEl();
    const isNativeVisible = Boolean(videoEl && videoEl.style.display !== 'none');
    const latestTime = isNativeVisible ? Number(videoEl.currentTime || 0) : iframeWatchSec;
    const latestCp = getTargetCheckpoint(latestTime);
    if (latestCp === null || (isNativeVisible && videoEl.ended)) {
        adLeadPending = false;
        pendingCheckpointSec = null;
        return;
    }
    pendingCheckpointSec = latestCp;

    preCountdownActive = true;
    document.body.classList.add('ad-countdown-active');
    preloadAcademyAdVideo();

    const notice = document.getElementById('pkAdPreNotice');
    if (notice) notice.style.display = 'flex';

    const circle = document.getElementById('pkAdPreCountdownCircle');
    if (circle) {
        circle.style.strokeDasharray = String(RING_CIRCUMFERENCE);
        circle.style.strokeDashoffset = '0';
    }

    const secsEl = document.getElementById('pkAdPreSeconds');
    preCountdownStartedAtMs = performance.now();

    const maybeTriggerBreak = () => {
        stopPreCountdownNotice();
        adLeadPending = false;

        const vEl = getNativeVideoEl();
        const nativeVis = Boolean(vEl && vEl.style.display !== 'none');
        const curTime = nativeVis ? Number(vEl.currentTime || 0) : iframeWatchSec;
        const cpToFire = getTargetCheckpoint(curTime);
        pendingCheckpointSec = null;
        if (cpToFire !== null && !(nativeVis && vEl.ended)) {
            startAdBreak(cpToFire);
        }
    };

    const tick = () => {
        if (!preCountdownActive || adPlaying || detectLiveFromUrlOrDom()) {
            stopPreCountdownNotice();
            return;
        }

        const elapsedSec = Math.min(
            PRE_AD_COUNTDOWN_SEC,
            (performance.now() - preCountdownStartedAtMs) / 1000
        );
        const remaining = Math.max(0, Math.ceil(PRE_AD_COUNTDOWN_SEC - elapsedSec));
        const progressRatio = Math.min(1, elapsedSec / PRE_AD_COUNTDOWN_SEC);

        if (secsEl) {
            secsEl.textContent = `${Math.max(1, remaining)}s`;
        }
        if (circle) {
            circle.style.strokeDashoffset = (RING_CIRCUMFERENCE * progressRatio).toFixed(2);
        }

        if (elapsedSec >= PRE_AD_COUNTDOWN_SEC) {
            maybeTriggerBreak();
            return;
        }
        preCountdownRafId = requestAnimationFrame(tick);
    };

    tick();
    preCountdownIntervalId = setInterval(() => {
        if (!preCountdownActive) return;
        const elapsedSec = (performance.now() - preCountdownStartedAtMs) / 1000;
        if (elapsedSec >= PRE_AD_COUNTDOWN_SEC) {
            maybeTriggerBreak();
        }
    }, 200);
}

function evaluateTime(currentTimeSec) {
    if (adPlaying || !hasRemainingCheckpoints() || detectLiveFromUrlOrDom()) return;
    const cur = Number(currentTimeSec || 0);
    if (!Number.isFinite(cur)) return;

    const targetCp = getTargetCheckpoint(cur);
    if (targetCp !== null) {
        if (!adLeadPending && !preCountdownActive) {
            adLeadPending = true;
            pendingCheckpointSec = targetCp;
            adLeadTimer = setTimeout(() => {
                adLeadTimer = null;
                if (adPlaying || detectLiveFromUrlOrDom()) {
                    adLeadPending = false;
                    pendingCheckpointSec = null;
                    return;
                }
                startPreCountdownNotice();
            }, PRE_AD_LEAD_MS);
        } else if (targetCp > (pendingCheckpointSec || 0)) {
            pendingCheckpointSec = targetCp;
        }
    } else if (adLeadPending || preCountdownActive) {
        clearPendingDelay();
    }
}

function applyCommercialScene(adOverlay, sceneNum) {
    if (currentAdScene === sceneNum) return;
    currentAdScene = sceneNum;
    if (adOverlay) {
        adOverlay.setAttribute('data-ad-scene', String(sceneNum));
    }
    const copy = SCENE_REEL_COPY[sceneNum] || SCENE_REEL_COPY[1];
    const stepEl = document.getElementById('pkAdReelStep');
    const kickerEl = document.getElementById('pkAdReelKicker');
    const headlineEl = document.getElementById('pkAdReelHeadline');
    if (stepEl) stepEl.textContent = copy.step;
    if (kickerEl) kickerEl.textContent = copy.kicker;
    if (headlineEl) headlineEl.textContent = copy.headline;
}

function restartAdVisualAnimations(adOverlay) {
    if (!adOverlay) return;
    const animatedEls = adOverlay.querySelectorAll('.pk-ad-bg-img, .pk-ad-light-sweep, .pk-ad-reel, .pk-ad-reel-media');
    animatedEls.forEach((el) => {
        el.style.animation = 'none';
        void el.offsetWidth;
        el.style.animation = '';
    });
}

function startAdBreak(checkpointSec = AD_CHECKPOINTS_SEC[0]) {
    if (adPlaying || detectLiveFromUrlOrDom()) return;
    clearPendingDelay();
    cleanupAcademyAdVideo();
    stopAdTimers();
    setEpisodesGalleryOpen(false);

    const cpLimit = Number(checkpointSec || AD_CHECKPOINTS_SEC[0]);
    for (let i = 0; i < AD_CHECKPOINTS_SEC.length; i++) {
        if (AD_CHECKPOINTS_SEC[i] <= cpLimit) {
            shownCheckpoints.add(AD_CHECKPOINTS_SEC[i]);
        }
    }

    adPlaying = true;
    window.__pkAdPlaying = true;

    const overlayEl = document.getElementById('playerOverlay');
    if (overlayEl) overlayEl.classList.remove('controls-hidden');

    const continuePrompt = document.getElementById('continueWatchingPrompt');
    if (continuePrompt) continuePrompt.style.display = 'none';

    const unmuteBtn = document.getElementById('pkPlayerUnmuteBtn');
    if (unmuteBtn) unmuteBtn.remove();
    const blockedOverlay = document.getElementById('pkPlayerBlockedOverlay');
    if (blockedOverlay) blockedOverlay.remove();

    const videoEl = getNativeVideoEl();
    const isNativeVisible = Boolean(videoEl && videoEl.style.display !== 'none');
    wasVideoPlayingBeforeAd = Boolean(isNativeVisible && !videoEl.paused && !videoEl.ended);
    if (isNativeVisible) {
        try {
            videoEl.pause();
        } catch (_) {}
    }

    document.body.classList.add('ad-playing');

    const timelineContainer = document.getElementById('timelineContainer');
    if (timelineContainer) timelineContainer.style.display = 'flex';

    // Single commercial spot: PK Academy
    startAcademyAdStep();
}

function startAcademyAdStep() {
    if (!adPlaying) return;
    cleanupAcademyAdVideo();
    stopAdTimers();

    const adVid = getAcademyAdVideoEl();
    const adOverlay = document.getElementById('playerAdOverlay');
    if (!adVid || !adOverlay) {
        finishAdBreak();
        return;
    }

    adStep = 'academy';
    academyAdCanSkip = false;
    document.body.classList.add('ad-step-academy');

    adOverlay.style.display = 'flex';

    const timelineContainer = document.getElementById('timelineContainer');
    if (timelineContainer) timelineContainer.style.display = 'flex';

    trackCourseAdEvent('view');

    const timelineProgress = document.getElementById('timelineProgress');
    const timeDisplay = document.getElementById('timeDisplay');
    const countdownEl = document.getElementById('pkAdCountdownText');
    const unmuteBtn = document.getElementById('pkAcademyAdUnmuteBtn');
    const skipBtn = document.getElementById('adSkipBtn');

    if (timelineProgress) timelineProgress.style.width = '0%';
    if (timeDisplay) timeDisplay.textContent = `00:00 / ${formatAdTime(AD_DURATION_SEC)}`;
    if (countdownEl) countdownEl.innerHTML = `O vídeo continua em <strong>${AD_DURATION_SEC}s</strong>`;
    if (unmuteBtn) unmuteBtn.style.display = 'none';
    if (skipBtn) {
        skipBtn.classList.remove('visible');
        skipBtn.style.display = 'none';
    }

    let finished = false;
    const endAcademyAd = () => {
        if (finished || !adPlaying || adStep !== 'academy') return;
        finished = true;
        finishAdBreak();
    };

    const syncAcademyProgress = () => {
        if (!adPlaying || adStep !== 'academy' || finished) return;
        const dur = Number.isFinite(adVid.duration) && adVid.duration > 0 ? adVid.duration : AD_DURATION_SEC;
        const cur = Number(adVid.currentTime || 0);
        const pct = dur > 0 ? Math.min(100, (cur / dur) * 100) : 0;

        if (timelineProgress) {
            timelineProgress.style.width = `${pct.toFixed(2)}%`;
        }
        if (timeDisplay) {
            timeDisplay.textContent = `${formatAdTime(cur)} / ${formatAdTime(dur)}`;
        }
        if (countdownEl) {
            const rem = Math.max(0, Math.ceil(dur - cur));
            countdownEl.innerHTML = `O vídeo continua em <strong>${rem}s</strong>`;
        }
        if (!academyAdCanSkip && cur >= AD_SKIP_AFTER_SEC) {
            academyAdCanSkip = true;
            if (skipBtn) {
                skipBtn.classList.add('visible');
                skipBtn.style.display = 'inline-flex';
            }
        }
    };

    const onEnded = () => endAcademyAd();
    const onError = () => endAcademyAd();
    const onTimeUpdate = () => {
        syncAcademyProgress();
        if (adVid.currentTime > 0.25 && academyAdStallTimer) {
            clearTimeout(academyAdStallTimer);
            academyAdStallTimer = null;
        }
    };
    const onLoadedMeta = () => syncAcademyProgress();

    adVid.addEventListener('ended', onEnded);
    adVid.addEventListener('error', onError);
    adVid.addEventListener('timeupdate', onTimeUpdate);
    adVid.addEventListener('loadedmetadata', onLoadedMeta);
    academyAdCleanupFns.push(() => {
        adVid.removeEventListener('ended', onEnded);
        adVid.removeEventListener('error', onError);
        adVid.removeEventListener('timeupdate', onTimeUpdate);
        adVid.removeEventListener('loadedmetadata', onLoadedMeta);
    });

    const tickProgress = () => {
        if (!adPlaying || adStep !== 'academy' || finished) return;
        syncAcademyProgress();
        academyAdRafId = requestAnimationFrame(tickProgress);
    };
    tickProgress();

    academyAdStallTimer = setTimeout(() => {
        if (!finished && adPlaying && adStep === 'academy' && adVid.currentTime < 0.2) {
            endAcademyAd();
        }
    }, ACADEMY_AD_STALL_TIMEOUT_MS);

    academyAdMaxTimer = setTimeout(() => {
        endAcademyAd();
    }, ACADEMY_AD_MAX_TIMEOUT_MS);

    if (adVid.getAttribute('src') !== ACADEMY_AD_VIDEO_URL) {
        adVid.src = ACADEMY_AD_VIDEO_URL;
        try {
            adVid.load();
        } catch (_) {}
    } else {
        try {
            adVid.currentTime = 0;
        } catch (_) {}
    }

    const mainVideo = getNativeVideoEl();
    adVid.volume = mainVideo && Number.isFinite(mainVideo.volume) ? mainVideo.volume : 1;
    adVid.muted = Boolean(mainVideo && mainVideo.muted);

    const playPromise = adVid.play();
    if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch(() => {
            if (finished || !adPlaying || adStep !== 'academy') return;
            adVid.muted = true;
            if (unmuteBtn) unmuteBtn.style.display = 'inline-flex';
            adVid.play().catch(() => {
                endAcademyAd();
            });
        });
    }
}

function finishAdBreak() {
    cleanupAcademyAdVideo();
    stopAdTimers();
    if (!adPlaying) return;

    adPlaying = false;
    adStep = null;
    window.__pkAdPlaying = false;
    document.body.classList.remove('ad-playing', 'ad-step-academy');

    const adOverlay = document.getElementById('playerAdOverlay');
    if (adOverlay) adOverlay.style.display = 'none';

    const videoEl = getNativeVideoEl();
    const isNativeVisible = Boolean(videoEl && videoEl.style.display !== 'none');
    const timelineProgress = document.getElementById('timelineProgress');
    const timeDisplay = document.getElementById('timeDisplay');

    if (isNativeVisible) {
        const dur = Number.isFinite(videoEl.duration) && videoEl.duration > 0 ? videoEl.duration : 0;
        const cur = Number(videoEl.currentTime || 0);
        if (timeDisplay) {
            timeDisplay.textContent = `${formatAdTime(cur)} / ${formatAdTime(dur)}`;
        }
        if (timelineProgress) {
            timelineProgress.style.width = dur > 0 ? `${(cur / dur) * 100}%` : '0%';
        }
        if (wasVideoPlayingBeforeAd || !videoEl.ended) {
            videoEl.play().catch(() => {});
        }
    } else {
        if (timelineProgress) timelineProgress.style.width = '0%';
        if (timeDisplay) timeDisplay.textContent = '00:00 / 00:00';
    }

    wasVideoPlayingBeforeAd = false;
    if (typeof window.showPlayerControls === 'function') {
        window.showPlayerControls();
    }
}

/* ==================== NETFLIX-STYLE SEASON EPISODES GALLERY ==================== */

function getCatalogMovies(opts) {
    if (Array.isArray(opts?.movies) && opts.movies.length > 0) return opts.movies;
    if (Array.isArray(window.__pkPlayerMovies) && window.__pkPlayerMovies.length > 0) {
        return window.__pkPlayerMovies;
    }
    try {
        const raw = localStorage.getItem('cached_filmes_db');
        if (raw) {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed)) {
                return (typeof window !== 'undefined' && window.__pkIptv)
                    ? window.__pkIptv.filterCatalog(parsed)
                    : parsed;
            }
        }
    } catch (_) {}
    return [];
}

function getSavedProgressRatio(epId) {
    try {
        const raw = localStorage.getItem(`progress_${epId}`);
        if (!raw) return 0;
        let time = 0;
        let duration = 0;
        try {
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === 'object') {
                time = parseFloat(parsed.time || 0);
                duration = parseFloat(parsed.duration || 0);
            } else {
                time = parseFloat(raw || 0);
            }
        } catch (_) {
            time = parseFloat(raw || 0);
        }
        if (duration > 0 && time > 5) {
            return Math.min(100, Math.max(4, Math.round((time / duration) * 100)));
        }
        if (time > 30) return 35;
    } catch (_) {}
    return 0;
}

async function fetchTmdbSeriesInfo(baseId) {
    if (!/^\d+$/.test(baseId)) return null;
    if (tmdbSeriesCache.has(baseId)) return tmdbSeriesCache.get(baseId);
    try {
        const res = await fetch(`${TMDB_BASE_URL}/tv/${baseId}?language=pt-BR`, {
            headers: { Authorization: `Bearer ${TMDB_READ_TOKEN}` },
        });
        if (!res.ok) {
            tmdbSeriesCache.set(baseId, null);
            return null;
        }
        const data = await res.json();
        tmdbSeriesCache.set(baseId, data);
        return data;
    } catch (_) {
        return null;
    }
}

async function fetchTmdbSeasonEpisodes(baseId, seasonNum) {
    if (!/^\d+$/.test(baseId)) return null;
    const key = `${baseId}_S${seasonNum}`;
    if (tmdbSeasonCache.has(key)) return tmdbSeasonCache.get(key);
    try {
        const res = await fetch(`${TMDB_BASE_URL}/tv/${baseId}/season/${seasonNum}?language=pt-BR`, {
            headers: { Authorization: `Bearer ${TMDB_READ_TOKEN}` },
        });
        if (!res.ok) {
            tmdbSeasonCache.set(key, null);
            return null;
        }
        const data = await res.json();
        const epMap = new Map();
        if (Array.isArray(data?.episodes)) {
            data.episodes.forEach((e) => {
                if (e && e.episode_number) epMap.set(Number(e.episode_number), e);
            });
        }
        tmdbSeasonCache.set(key, epMap);
        return epMap;
    } catch (_) {
        return null;
    }
}

function setEpisodesGalleryOpen(nextOpen) {
    const wrap = document.getElementById('episodesGalleryWrap');
    const btn = document.getElementById('episodesGalleryBtn');
    const overlayEl = document.getElementById('playerOverlay');

    clearTimeout(episodesCloseTimer);

    const open = Boolean(nextOpen) && !adPlaying;
    episodesOpen = open;
    window.__pkEpisodesOpen = open;

    if (wrap) wrap.classList.toggle('open', open);
    if (btn) btn.setAttribute('aria-expanded', open ? 'true' : 'false');

    if (open) {
        if (overlayEl) overlayEl.classList.remove('controls-hidden');
        const activeCard = document.querySelector('#episodesGalleryList .ep-gallery-item.active');
        if (activeCard && typeof activeCard.scrollIntoView === 'function') {
            requestAnimationFrame(() => {
                activeCard.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
            });
        }
    } else if (typeof window.showPlayerControls === 'function') {
        window.showPlayerControls();
    }
}

function renderEpisodesGallerySeason(seasonNum) {
    activeGallerySeason = Number(seasonNum) || 1;
    const seasonLabelEl = document.getElementById('episodesGallerySeasonLabel');
    const seasonsContainer = document.getElementById('episodesGallerySeasons');
    const listEl = document.getElementById('episodesGalleryList');
    const seriesTitleEl = document.getElementById('episodesGallerySeriesTitle');

    if (seriesTitleEl) {
        seriesTitleEl.textContent = activeSeriesTitle || 'Série';
    }
    if (seasonLabelEl) {
        seasonLabelEl.textContent = `Temporada ${activeGallerySeason}`;
    }

    const seasonNums = Object.keys(activeSeasonsMap)
        .map(Number)
        .sort((a, b) => a - b);

    if (seasonsContainer) {
        if (seasonNums.length > 1) {
            seasonsContainer.style.display = 'flex';
            seasonsContainer.innerHTML = '';
            seasonNums.forEach((s) => {
                const tab = document.createElement('button');
                tab.type = 'button';
                tab.className = `episodes-season-tab ${s === activeGallerySeason ? 'active' : ''}`;
                tab.textContent = seasonNums.length > 4 ? `T${s}` : `Temporada ${s}`;
                tab.addEventListener('click', (e) => {
                    e.stopPropagation();
                    renderEpisodesGallerySeason(s);
                });
                seasonsContainer.appendChild(tab);
            });
        } else {
            seasonsContainer.style.display = 'none';
            seasonsContainer.innerHTML = '';
        }
    }

    if (!listEl) return;
    listEl.innerHTML = '';

    const eps = (activeSeasonsMap[activeGallerySeason] || []).slice().sort((a, b) => {
        const aMatch = String(a.id || '').match(/E(\d+)/);
        const bMatch = String(b.id || '').match(/E(\d+)/);
        return (aMatch ? parseInt(aMatch[1], 10) : 0) - (bMatch ? parseInt(bMatch[1], 10) : 0);
    });

    const tmdbCachedEps = tmdbSeasonCache.get(`${activeSeriesBaseId}_S${activeGallerySeason}`);

    eps.forEach((ep, idx) => {
        const epMatch = String(ep.id || '').match(/E(\d+)/);
        const epNum = epMatch ? parseInt(epMatch[1], 10) : idx + 1;
        const isCurrent = String(ep.id) === String(activeEpisodeId);
        const tmdbEp = tmdbCachedEps ? tmdbCachedEps.get(epNum) : null;

        const thumbSrc = tmdbEp?.still_path
            ? `${TMDB_STILL_BASE}${tmdbEp.still_path}`
            : ep.capa || 'https://via.placeholder.com/300x170/141418/ffffff?text=EP';

        const epTitle = tmdbEp?.name || ep.nome || `Episódio ${epNum}`;
        const runtimeStr = tmdbEp?.runtime ? `${tmdbEp.runtime}m` : '';
        const overviewStr = tmdbEp?.overview || (isCurrent ? 'Reproduzindo agora' : '');
        const progressPct = isCurrent ? 100 : getSavedProgressRatio(ep.id);

        const row = document.createElement('button');
        row.type = 'button';
        row.className = `ep-gallery-item ${isCurrent ? 'active' : ''}`;
        row.dataset.epNum = String(epNum);
        row.innerHTML = `
            <div class="ep-gallery-thumb-box">
                <img class="ep-gallery-thumb" src="${escapeHtml(thumbSrc)}" alt="${escapeHtml(epTitle)}" loading="lazy" onerror="this.onerror=null;this.src='${escapeHtml(ep.capa || '')}';">
                <div class="ep-gallery-play-badge">
                    <span class="ep-gallery-play-circle"><i class="fas fa-play" aria-hidden="true"></i></span>
                </div>
                ${
                    progressPct > 0
                        ? `<div class="ep-gallery-progress-track"><div class="ep-gallery-progress-fill" style="width:${progressPct}%"></div></div>`
                        : ''
                }
            </div>
            <div class="ep-gallery-info">
                <div class="ep-gallery-top">
                    <span class="ep-gallery-name">${epNum}. ${escapeHtml(epTitle)}</span>
                    ${runtimeStr ? `<span class="ep-gallery-duration">${escapeHtml(runtimeStr)}</span>` : ''}
                </div>
                ${isCurrent ? '<span class="ep-gallery-playing-label">Reproduzindo</span>' : ''}
                ${
                    overviewStr && !isCurrent
                        ? `<span class="ep-gallery-overview">${escapeHtml(overviewStr)}</span>`
                        : ''
                }
            </div>
        `;

        row.addEventListener('click', (e) => {
            e.stopPropagation();
            if (isCurrent) {
                setEpisodesGalleryOpen(false);
                return;
            }
            try {
                localStorage.setItem('playingNow', JSON.stringify(ep));
            } catch (_) {}
            const epQuery = ep.episode_id
                ? `&muvi_id=${encodeURIComponent(ep.episode_id)}&type=series&tmdb_id=${encodeURIComponent(ep.tmdb_id || activeSeriesBaseId)}&series_id=${encodeURIComponent(ep.series_id || '')}&s=${encodeURIComponent(ep.season_num || activeGallerySeason)}&e=${encodeURIComponent(epNum)}`
                : '';
            window.location.href = `player.html?id=${encodeURIComponent(ep.id)}${epQuery}`;
        });

        listEl.appendChild(row);
    });

    // Enrich lazily with TMDB series title & season episode stills if not yet cached
    const reqBaseId = activeSeriesBaseId;
    const reqSeason = activeGallerySeason;

    if (/^\d+$/.test(reqBaseId)) {
        if (!tmdbSeriesCache.has(reqBaseId)) {
            fetchTmdbSeriesInfo(reqBaseId).then((seriesData) => {
                if (seriesData?.name && activeSeriesBaseId === reqBaseId) {
                    activeSeriesTitle = seriesData.name;
                    const titleNode = document.getElementById('episodesGallerySeriesTitle');
                    if (titleNode) titleNode.textContent = activeSeriesTitle;
                }
            });
        }
        if (!tmdbSeasonCache.has(`${reqBaseId}_S${reqSeason}`)) {
            fetchTmdbSeasonEpisodes(reqBaseId, reqSeason).then((epMap) => {
                if (
                    epMap &&
                    activeSeriesBaseId === reqBaseId &&
                    activeGallerySeason === reqSeason
                ) {
                    renderEpisodesGallerySeason(reqSeason);
                }
            });
        }
    }
}

async function fetchMuviSeriesEpisodesForGallery(baseId, seriesId) {
    try {
        if (typeof window !== 'undefined' && window.PKCatalog && typeof window.PKCatalog.fetchSeriesEpisodes === 'function') {
            const epRes = await window.PKCatalog.fetchSeriesEpisodes({
                tmdb_id: baseId || '',
                series_id: seriesId || ''
            });
            if (Array.isArray(epRes?.episodes) && epRes.episodes.length > 0) {
                return epRes.episodes;
            }
        }
        const qs = new URLSearchParams();
        if (baseId) qs.set('tmdb_id', baseId);
        if (seriesId) qs.set('series_id', seriesId);
        for (const epUrl of [
            `/api/muvi/series-episodes?${qs.toString()}`,
            `/api/redemuvi?action=series-episodes&${qs.toString()}`
        ]) {
            try {
                const res = await fetch(epUrl);
                if (!res.ok) continue;
                const data = await res.json();
                const seasons = Array.isArray(data?.seasons) ? data.seasons : [];
                const flat = [];
                seasons.forEach((sec) => {
                    if (Array.isArray(sec?.episodes)) {
                        sec.episodes.forEach((ep) => flat.push(ep));
                    }
                });
                if (flat.length > 0) return flat;
            } catch (_) {}
        }
        if (typeof window !== 'undefined' && typeof window.__pkFetchRedeMuviEpisodes === 'function') {
            const directRes = await window.__pkFetchRedeMuviEpisodes({
                tmdb_id: baseId || '',
                series_id: seriesId || ''
            });
            if (Array.isArray(directRes?.episodes) && directRes.episodes.length > 0) {
                return directRes.episodes;
            }
        }
        return [];
    } catch (_) {
        try {
            if (typeof window !== 'undefined' && typeof window.__pkFetchRedeMuviEpisodes === 'function') {
                const directRes = await window.__pkFetchRedeMuviEpisodes({
                    tmdb_id: baseId || '',
                    series_id: seriesId || ''
                });
                if (Array.isArray(directRes?.episodes) && directRes.episodes.length > 0) {
                    return directRes.episodes;
                }
            }
        } catch (_err) {}
        return [];
    }
}

function updateEpisodesGalleryForMedia(opts = {}) {
    const wrap = document.getElementById('episodesGalleryWrap');
    if (!wrap) return;

    const mediaId = String(opts.id || opts.movie?.id || '');
    const isLive = Boolean(opts.isLive) || mediaId.startsWith('live_');
    const isSerie = !isLive && (Boolean(opts.movie?.isSerie) || Boolean(opts.movie?.episode_id) || mediaId.includes('_S'));

    if (!isSerie) {
        activeSeriesBaseId = '';
        activeEpisodeId = '';
        activeSeasonsMap = {};
        setEpisodesGalleryOpen(false);
        wrap.style.display = 'none';
        return;
    }

    const baseId = String(opts.movie?.tmdb_id || mediaId.split('_')[0] || '');
    const preloadedSeriesEps = Array.isArray(window.__pkSeriesEpisodes)
        ? window.__pkSeriesEpisodes.filter((m) => m && (String(m.tmdb_id || '') === baseId || String(m.id || '').startsWith(`${baseId}_S`)))
        : [];
    const catalog = getCatalogMovies(opts);
    let episodes = preloadedSeriesEps.length > 0
        ? preloadedSeriesEps
        : catalog.filter((m) => m && String(m.id || '').startsWith(`${baseId}_S`) && /_S\d+E\d+/i.test(String(m.id)));

    const applyEpisodesToGallery = (epList) => {
        if (!Array.isArray(epList) || epList.length === 0) {
            wrap.style.display = 'none';
            return;
        }
        const seasonsMap = {};
        epList.forEach((ep) => {
            const m = String(ep.id || '').match(/_S(\d+)E/);
            const sNum = Number(ep.season_num) || (m ? parseInt(m[1], 10) : 1);
            if (!seasonsMap[sNum]) seasonsMap[sNum] = [];
            seasonsMap[sNum].push(ep);
        });

        const sMatch = mediaId.match(/_S(\d+)E/);
        const currentSeason = Number(opts.season) || Number(opts.movie?.season_num) || (sMatch ? parseInt(sMatch[1], 10) : 1);

        activeSeriesBaseId = baseId;
        activeEpisodeId = mediaId;
        activeSeasonsMap = seasonsMap;

        const cachedSeries = tmdbSeriesCache.get(baseId);
        const domTitle = String(document.getElementById('playerTitle')?.getAttribute('title') || document.getElementById('playerTitle')?.textContent || '').trim();
        const candidateTitles = [cachedSeries?.name, opts.movie?.series_name, opts.movie?.nome, domTitle];
        const rawName = candidateTitles.find((t) => {
            const s = String(t || '').trim();
            return s && !/^carregando(?:\s*\.{0,3})?$/i.test(s);
        }) || 'Série';
        activeSeriesTitle = String(rawName).replace(/\s*[·•\-–—]?\s*(T\d+\s*:?\s*E\d+|S\d+E\d+).*$/i, '').trim() || rawName;

        wrap.style.display = 'inline-flex';
        renderEpisodesGallerySeason(currentSeason);
    };

    if (episodes.length > 0) {
        applyEpisodesToGallery(episodes);
        return;
    }

    wrap.style.display = 'none';
    const seriesId = String(opts.movie?.series_id || (!opts.movie?.episode_id ? opts.movie?.muvi_id : '') || '');
    fetchMuviSeriesEpisodesForGallery(baseId, seriesId).then((fetchedEps) => {
        if (fetchedEps.length > 0) {
            window.__pkSeriesEpisodes = fetchedEps;
            applyEpisodesToGallery(fetchedEps);
        }
    });
}

function bindEpisodesGalleryEvents() {
    const wrap = document.getElementById('episodesGalleryWrap');
    const btn = document.getElementById('episodesGalleryBtn');
    const panel = document.getElementById('episodesGalleryPanel');
    if (!wrap || !btn || !panel || wrap.dataset.pkBound === '1') return;
    wrap.dataset.pkBound = '1';

    wrap.addEventListener('mouseenter', () => {
        if (adPlaying) return;
        clearTimeout(episodesCloseTimer);
        setEpisodesGalleryOpen(true);
    });

    wrap.addEventListener('mouseleave', () => {
        clearTimeout(episodesCloseTimer);
        episodesCloseTimer = setTimeout(() => {
            setEpisodesGalleryOpen(false);
        }, 220);
    });

    btn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (adPlaying) return;
        setEpisodesGalleryOpen(!episodesOpen);
    });

    panel.addEventListener('click', (e) => {
        e.stopPropagation();
    });

    document.addEventListener('click', (e) => {
        if (episodesOpen && !wrap.contains(e.target)) {
            setEpisodesGalleryOpen(false);
        }
    });

    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && episodesOpen) {
            setEpisodesGalleryOpen(false);
        }
    });
}

function bindOverlayAndInputGuards() {
    const overlayEl = document.getElementById('playerOverlay');
    if (overlayEl) {
        const overlayObserver = new MutationObserver(() => {
            if ((adPlaying || episodesOpen) && overlayEl.classList.contains('controls-hidden')) {
                overlayEl.classList.remove('controls-hidden');
            }
        });
        overlayObserver.observe(overlayEl, { attributes: true, attributeFilter: ['class'] });
    }

    const learnBtn = document.getElementById('adLearnBtn');
    if (learnBtn && learnBtn.dataset.pkBound !== '1') {
        learnBtn.dataset.pkBound = '1';
        learnBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            trackCourseAdEvent('click');
            stopAdTimers();
            const academyAdVid = getAcademyAdVideoEl();
            if (academyAdVid) {
                try {
                    academyAdVid.pause();
                } catch (_) {}
            }
            const videoEl = getNativeVideoEl();
            if (videoEl) {
                try {
                    videoEl.pause();
                } catch (_) {}
            }
        });
    }

    const skipBtn = document.getElementById('adSkipBtn');
    if (skipBtn && skipBtn.dataset.pkBound !== '1') {
        skipBtn.dataset.pkBound = '1';
        skipBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            e.preventDefault();
            if (adPlaying && adStep === 'academy' && academyAdCanSkip) {
                finishAdBreak();
            }
        });
    }

    const academyOverlay = document.getElementById('playerAdOverlay');
    if (academyOverlay && academyOverlay.dataset.pkBound !== '1') {
        academyOverlay.dataset.pkBound = '1';
        academyOverlay.addEventListener('click', (e) => {
            e.stopPropagation();
        });
    }

    const academyUnmuteBtn = document.getElementById('pkAcademyAdUnmuteBtn');
    if (academyUnmuteBtn && academyUnmuteBtn.dataset.pkBound !== '1') {
        academyUnmuteBtn.dataset.pkBound = '1';
        academyUnmuteBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            const adVid = getAcademyAdVideoEl();
            if (adVid) {
                adVid.muted = false;
                if (adVid.volume === 0) adVid.volume = 1;
                adVid.play().catch(() => {});
            }
            academyUnmuteBtn.style.display = 'none';
        });
    }

    const blockInteractiveDuringAd = (e) => {
        if (!adPlaying) return;
        const target = e.target;
        if (
            target &&
            target.closest &&
            target.closest('#adLearnBtn, #adSkipBtn, #pkAcademyAdUnmuteBtn')
        ) {
            return;
        }
        if (
            target &&
            target.closest &&
            target.closest(
                '#timeline, #timelineContainer, #playPauseBtn, .back-btn, #backBtn, #seekBackBtn, #seekFwdBtn, button[onclick*="seekVideo"], button[onclick*="togglePip"], button[onclick*="reportIssue"], #episodesGalleryWrap, #episodesGalleryBtn, #muteBtn, #volumeSlider, .volume-container, #reportBtn, #pipBtn, #fullscreenBtn'
            )
        ) {
            e.stopPropagation();
            e.preventDefault();
        }
    };

    document.addEventListener('mousedown', blockInteractiveDuringAd, true);
    document.addEventListener('touchstart', blockInteractiveDuringAd, true);
    document.addEventListener('click', blockInteractiveDuringAd, true);

    document.addEventListener(
        'keydown',
        (e) => {
            if (!adPlaying) return;
            const key = e.key ? e.key.toLowerCase() : '';
            const active = document.activeElement;
            if (key === 'f') {
                e.preventDefault();
                e.stopImmediatePropagation();
                if (typeof window.toggleFullscreen === 'function') {
                    window.toggleFullscreen();
                }
                return;
            }
            if (e.key === 'Tab') return;
            if (
                e.key === 'Enter' &&
                active &&
                (active.id === 'adLearnBtn' ||
                    active.id === 'adSkipBtn' ||
                    active.id === 'pkAcademyAdUnmuteBtn')
            ) {
                return;
            }
            e.preventDefault();
            e.stopImmediatePropagation();
        },
        true
    );
}

function startIframeEmbedMonitor() {
    clearInterval(iframeWatchInterval);
    iframeWatchInterval = setInterval(() => {
        if (adPlaying || !hasRemainingCheckpoints() || detectLiveFromUrlOrDom()) return;
        if (document.visibilityState === 'hidden') return;
        const iframeEl = getIframeEl();
        if (!iframeEl || iframeEl.style.display === 'none' || !iframeEl.getAttribute('src')) return;
        iframeWatchSec += 1;
        evaluateTime(iframeWatchSec);
    }, 1000);
}

function handleMediaLoad(opts = {}) {
    resetAdState({ isLive: Boolean(opts?.isLive) });
    updateEpisodesGalleryForMedia(opts);
}

function initPlayerAcademyAd() {
    if (initialized) return;
    initialized = true;

    window.__pkAdPlaying = false;
    window.__pkEpisodesOpen = false;
    window.__pkOnMediaLoad = handleMediaLoad;
    window.__pkStartAdBreak = startAdBreak;
    window.__pkStartAcademyAd = startAdBreak;

    document.addEventListener(
        'timeupdate',
        (e) => {
            if (e.target && e.target.id === 'nativeVideo') {
                evaluateTime(e.target.currentTime);
            }
        },
        true
    );

    document.addEventListener(
        'seeked',
        (e) => {
            if (e.target && e.target.id === 'nativeVideo') {
                evaluateTime(e.target.currentTime);
            }
        },
        true
    );

    document.addEventListener(
        'ended',
        (e) => {
            if (e.target && e.target.id === 'nativeVideo') {
                clearPendingDelay();
            }
        },
        true
    );

    bindEpisodesGalleryEvents();
    bindOverlayAndInputGuards();
    startIframeEmbedMonitor();

    // Hydrate if loadMovie / loadChannel already ran before module initialization
    if (window.__pkPendingMediaLoad) {
        handleMediaLoad(window.__pkPendingMediaLoad);
    } else {
        try {
            const params = new URLSearchParams(window.location.search);
            const idParam = params.get('id');
            const canalParam = params.get('canal');
            if (canalParam) {
                handleMediaLoad({ isLive: true, id: `live_${canalParam}` });
            } else if (idParam) {
                handleMediaLoad({
                    isLive: idParam.startsWith('live_'),
                    id: idParam,
                });
            }
        } catch (_) {}
    }
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initPlayerAcademyAd);
} else {
    initPlayerAcademyAd();
}

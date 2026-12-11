import { supabase, fetchOwnProfileSafe } from './supabaseClient.js';
import { getLevelFromXp, computeLocalPetDecay } from './mascoteService.js';
import { getActiveUserIptvConfig, filterCatalogForUserIptv } from './iptvConfig.js';

const sharedPetCache = new Map();
const popupProfileCache = new Map();
const roomUserPetCache = new Map();
const PET_CACHE_TTL_MS = 20000;
const POPUP_PROFILE_TTL_MS = 30000;

export const DEFAULT_MOVIE_COVER = 'https://images.unsplash.com/photo-1536440136628-849c177e76a1?auto=format&fit=crop&w=800&q=80';
export const DEFAULT_HOST_BG = '';

export function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

export function safeHttpUrl(rawUrl, fallback = '') {
  const s = String(rawUrl || '').trim();
  if (!s) return fallback;
  try {
    const parsed = new URL(s, window.location.origin);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.href;
    }
  } catch (_) {}
  return fallback;
}

export function safeCssUrl(rawUrl, fallback = '') {
  const verified = safeHttpUrl(rawUrl, fallback);
  if (!verified) return '';
  return verified.replace(/["'()\\]/g, (ch) => encodeURIComponent(ch));
}

export function isUuid(val) {
  return typeof val === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(val);
}

export function debounce(func, delay) {
  let timeout;
  return function (...args) {
    const context = this;
    clearTimeout(timeout);
    timeout = setTimeout(() => func.apply(context, args), delay);
  };
}

export function showToast(message) {
  const cleanMsg = String(message || '').replace(/<[^>]+>/g, '').trim();
  if (!cleanMsg) return;
  const existing = document.getElementById('pkPartyToast');
  if (existing) existing.remove();
  const toast = document.createElement('div');
  toast.id = 'pkPartyToast';
  toast.setAttribute('role', 'status');
  toast.className =
    'fixed bottom-5 right-5 bg-[#141418]/95 border border-white/15 backdrop-blur-xl text-white font-semibold text-xs sm:text-sm px-4 py-3 rounded-xl shadow-[0_14px_34px_rgba(0,0,0,0.75)] z-[11000] flex items-center gap-2.5 max-w-[90vw] transition-opacity duration-200';
  const icon = document.createElement('i');
  icon.className = 'fas fa-circle-info text-[#0063e5] flex-shrink-0';
  const span = document.createElement('span');
  span.textContent = cleanMsg;
  toast.append(icon, span);
  document.body.appendChild(toast);
  setTimeout(() => {
    toast.style.opacity = '0';
    setTimeout(() => toast.remove(), 220);
  }, 3400);
}

export function fixMojibake(str) {
  if (!str || typeof str !== 'string') return '';
  let result = str;
  if (/[\u00C2\u00C3][\u0080-\u00BF]/.test(result)) {
    try {
      result = decodeURIComponent(escape(result));
    } catch (_) {
      const replacements = {
        '\u00C3\u00A1': '\u00E1', '\u00C3\u00A2': '\u00E2', '\u00C3\u00A3': '\u00E3', '\u00C3\u00A0': '\u00E0',
        '\u00C3\u00A9': '\u00E9', '\u00C3\u00AA': '\u00EA', '\u00C3\u00AD': '\u00ED', '\u00C3\u00B3': '\u00F3',
        '\u00C3\u00B4': '\u00F4', '\u00C3\u00B5': '\u00F5', '\u00C3\u00BA': '\u00FA', '\u00C3\u00A7': '\u00E7',
        '\u00C3\u0081': '\u00C1', '\u00C3\u0082': '\u00C2', '\u00C3\u0083': '\u00C3', '\u00C3\u0089': '\u00C9',
        '\u00C3\u008A': '\u00CA', '\u00C3\u008D': '\u00CD', '\u00C3\u0093': '\u00D3', '\u00C3\u0094': '\u00D4',
        '\u00C3\u0095': '\u00D5', '\u00C3\u009A': '\u00DA', '\u00C3\u0087': '\u00C7'
      };
      for (const [bad, good] of Object.entries(replacements)) {
        result = result.split(bad).join(good);
      }
    }
  }
  return result.replace(/\s*-\s*PK\s*$/gi, '').trim();
}

export function extractInternalPlayPath(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  const m = s.match(/^(?:https?:\/\/[^/\s"'<>]+)?(\/(?:api\/)?play\/(movie|series|filme|serie)\/[^"'\s<>#]+)$/i);
  if (m && m[1]) {
    let cleaned = m[1].replace(/(?:%22|%27|%20|%0A|%0D|["',;\s])+$/gi, '').trim();
    cleaned = cleaned.replace(/^\/play\/(movie|filme)\//i, '/api/play/movie/');
    cleaned = cleaned.replace(/^\/play\/(series|serie)\//i, '/api/play/series/');
    cleaned = cleaned.replace(/^\/api\/play\/filme\//i, '/api/play/movie/');
    cleaned = cleaned.replace(/^\/api\/play\/serie\//i, '/api/play/series/');
    return cleaned;
  }
  return '';
}

export function buildItemPlayUrl(item) {
  if (!item || typeof item !== 'object') return '';
  const epId = String(item.episode_id || (item.isEpisode ? item.muvi_id : '') || '').trim().replace(/^(?:mv|sr)_/i, '');
  const isSeriesEpisode = Boolean(epId && /^\d{1,12}$/.test(epId));
  const movieId = !item.isSerie ? String(item.muvi_id || '').trim().replace(/^mv_/i, '') : '';
  const targetType = isSeriesEpisode ? 'series' : (movieId && /^\d{1,12}$/.test(movieId) ? 'movie' : '');
  const targetId = isSeriesEpisode ? epId : movieId;
  if (!targetType || !targetId) return '';

  const ext = String(item.ext || 'mp4').trim().toLowerCase().replace(/^\./, '') || 'mp4';
  const qs = new URLSearchParams();
  qs.set('ext', ext);

  const tmdbRaw = String(item.tmdb_id || '').trim();
  const baseNumericId = /^\d{1,12}$/.test(tmdbRaw)
    ? tmdbRaw
    : (/^\d{1,12}$/.test(String(item.id || '').split('_')[0]) ? String(item.id).split('_')[0] : '');
  if (baseNumericId) qs.set('tmdb_id', baseNumericId);

  const seriesRaw = String(item.series_id || (isSeriesEpisode ? '' : '')).trim().replace(/^sr_/i, '');
  if (/^\d{1,12}$/.test(seriesRaw)) qs.set('series_id', seriesRaw);
  if (!isSeriesEpisode && /^\d{1,12}$/.test(targetId)) qs.set('muvi_id', targetId);

  const sNum = Number(item.season_num || item.numero_temporada || 0);
  const eNum = Number(item.episode_num || item.numero || 0);
  if (Number.isFinite(sNum) && sNum > 0) qs.set('s', String(Math.floor(sNum)));
  if (Number.isFinite(eNum) && eNum > 0) qs.set('e', String(Math.floor(eNum)));

  return `/api/play/${targetType}/${encodeURIComponent(targetId)}?${qs.toString()}`;
}

export function extractMediaMetaHints(source) {
  const obj = source && typeof source === 'object' ? source : {};
  const rawId = String(obj.media_id || obj.id || '').trim();
  const rawUrl = String(obj.media_url || obj.embed_url || obj.url || obj.player || '').trim();
  const title = String(obj.media_title || obj.nome || obj.title || '').trim();
  const category = String(obj.media_category || obj.categoria || '').trim();

  let type = obj.isSerie || obj.isEpisode || /_S\d+E\d+/i.test(rawId) || /série|serie/i.test(category)
    ? 'series'
    : 'movie';
  let playId = '';
  let ext = String(obj.ext || 'mp4').trim().toLowerCase();
  let tmdbId = /^\d{1,12}$/.test(String(obj.tmdb_id || '').trim()) ? String(obj.tmdb_id).trim() : '';
  let muviId = /^\d{1,12}$/.test(String(obj.muvi_id || '').trim().replace(/^(?:mv|sr)_/i, ''))
    ? String(obj.muvi_id).trim().replace(/^(?:mv|sr)_/i, '')
    : '';
  let seriesId = /^\d{1,12}$/.test(String(obj.series_id || '').trim().replace(/^sr_/i, ''))
    ? String(obj.series_id).trim().replace(/^sr_/i, '')
    : '';
  let seasonNum = Number(obj.season_num || 0) || 0;
  let episodeNum = Number(obj.episode_num || 0) || 0;

  const playPath = extractInternalPlayPath(rawUrl);
  if (playPath) {
    const m = playPath.match(/^\/api\/play\/(movie|series)\/(\d{1,12})(?:\.(mp4|mkv|m3u8|ts))?(?:\?([^#]*))?/i);
    if (m) {
      type = m[1].toLowerCase() === 'series' ? 'series' : 'movie';
      playId = m[2];
      const params = new URLSearchParams(m[4] || '');
      if (params.get('ext')) ext = String(params.get('ext')).trim().toLowerCase();
      else if (m[3]) ext = String(m[3]).trim().toLowerCase();
      if (!tmdbId && /^\d{1,12}$/.test(params.get('tmdb_id') || '')) tmdbId = String(params.get('tmdb_id'));
      if (!muviId && /^\d{1,12}$/.test(params.get('muvi_id') || '')) muviId = String(params.get('muvi_id'));
      if (!seriesId && /^\d{1,12}$/.test(params.get('series_id') || '')) seriesId = String(params.get('series_id'));
      if (!seasonNum && Number(params.get('s') || 0) > 0) seasonNum = Number(params.get('s'));
      if (!episodeNum && Number(params.get('e') || 0) > 0) episodeNum = Number(params.get('e'));
      if (type === 'movie' && !muviId) muviId = playId;
    }
  }

  const epMatch = rawId.match(/^(.+?)_S(\d+)E(\d+)$/i);
  if (epMatch) {
    type = 'series';
    if (!seasonNum) seasonNum = parseInt(epMatch[2], 10) || 0;
    if (!episodeNum) episodeNum = parseInt(epMatch[3], 10) || 0;
    const basePart = epMatch[1];
    if (!tmdbId && /^\d{1,12}$/.test(basePart)) tmdbId = basePart;
    if (!seriesId && /^sr_(\d{1,12})$/i.test(basePart)) seriesId = basePart.replace(/^sr_/i, '');
  } else if (rawId) {
    const mvMatch = rawId.match(/^mv_(\d{1,12})/i);
    const srMatch = rawId.match(/^sr_(\d{1,12})/i);
    const numMatch = rawId.match(/^(\d{1,12})(?:_|$)/);
    if (mvMatch && !muviId) muviId = mvMatch[1];
    else if (srMatch && !seriesId) {
      seriesId = srMatch[1];
      type = 'series';
    } else if (numMatch && !tmdbId) {
      tmdbId = numMatch[1];
    }
  }

  const titleEpMatch = title.match(/\bT(\d+)\s*[:·•x-]\s*E(\d+)\b/i);
  if (titleEpMatch) {
    type = 'series';
    if (!seasonNum) seasonNum = parseInt(titleEpMatch[1], 10) || 0;
    if (!episodeNum) episodeNum = parseInt(titleEpMatch[2], 10) || 0;
  }

  return {
    type,
    playId,
    ext: ext || 'mp4',
    tmdbId,
    muviId,
    seriesId,
    seasonNum,
    episodeNum,
    rawId,
    title,
    category
  };
}

export function normalizeMediaStreamUrl(raw) {
  let s = String(raw || '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .trim();
  if (!s) return '';
  s = s.replace(/&amp;/gi, '&');
  const iframeMatch = s.match(/<iframe[^>]+src=["']([^"']+)["']/i);
  if (iframeMatch && iframeMatch[1]) {
    s = iframeMatch[1].trim();
  }
  s = s.replace(/<[^>]*>/g, '').trim();
  if (/https?%3A%2F%2F/i.test(s)) {
    try {
      s = decodeURIComponent(s);
    } catch (_) {}
  }
  s = s.replace(/%20(?=https?:\/\/)/gi, ' ');
  if (s.startsWith('//') && s.length > 2) {
    s = `https:${s}`;
  }
  const internalPlay = extractInternalPlayPath(s);
  if (internalPlay) {
    return internalPlay;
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
  if (vodMatch && vodMatch[0]) {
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
    } else if (/^[a-z0-9.-]+\.[a-z]{2,}(?::\d+)?\/.+\.(?:mp4|m3u8|webm|mov|m4v|ts|mkv|flv)(?:[?#].*)?$/i.test(s)) {
      s = `https://${s}`;
    } else {
      return '';
    }
  }
  s = s.replace(/(?:%22|%27|%20|%0A|%0D|["',;\s])+$/gi, '').trim();
  if (/^https?:\/\/awnagk\.gviudclrb\.com(?::\d+)?\b/i.test(s)) {
    s = s.replace(/^https?:\/\/awnagk\.gviudclrb\.com(?::\d+)?/i, 'http://awnagk.gviudclrb.com');
  } else {
    s = s.replace(/^(http:\/\/[^/:]+):80(?=\/|$)/i, '$1');
    s = s.replace(/^(https:\/\/[^/:]+):443(?=\/|$)/i, '$1');
  }
  return safeHttpUrl(s, '');
}

const DIRECT_HOST_PENALTY_TTL_MS = 5 * 60 * 1000;

export function isDirectHostPenalized(urlStr) {
  if (!urlStr || String(urlStr).includes('/api/stream-video') || String(urlStr).includes('/api/media/stream')) return false;
  try {
    const host = new URL(String(urlStr)).hostname.toLowerCase();
    if (!host) return false;
    const raw = sessionStorage.getItem(`pk_direct_penalty:${host}`);
    if (!raw) return false;
    if (Number(raw) > Date.now()) return true;
    sessionStorage.removeItem(`pk_direct_penalty:${host}`);
  } catch (_) {}
  return false;
}

export function markDirectHostPenalized(urlStr) {
  if (!urlStr || String(urlStr).includes('/api/stream-video') || String(urlStr).includes('/api/media/stream')) return;
  try {
    const host = new URL(String(urlStr)).hostname.toLowerCase();
    if (!host) return;
    sessionStorage.setItem(`pk_direct_penalty:${host}`, String(Date.now() + DIRECT_HOST_PENALTY_TTL_MS));
  } catch (_) {}
}

export function shouldPreferProxy(cleanUrl) {
  if (!cleanUrl) return false;
  if (cleanUrl.includes('/api/stream-video') || cleanUrl.includes('/api/media/stream')) return true;
  if (extractInternalPlayPath(cleanUrl) || /^\/(?:api\/)?play\//i.test(cleanUrl)) return false;
  if (/[?&](?:exp|sig)=/i.test(cleanUrl) && /\.(?:mp4|webm|mov|m4v)(\?|#|$)/i.test(cleanUrl)) return false;
  if (/redetoons\.?|redetoon/i.test(cleanUrl)) return true;
  if (/\.(?:m3u8|ts|flv|mkv)(\?|#|$)/i.test(cleanUrl)) return true;
  if (/\/(?:movie|series|live)\//i.test(cleanUrl)) return true;
  if (/^https?:\/\/(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?(?:\/|$)/i.test(cleanUrl)) return true;
  try {
    const parsed = new URL(cleanUrl);
    if (/awnagk\.gviudclrb\.com/i.test(parsed.hostname)) {
      return !/^\/vod\/[^/?#]+_media\.(?:mp4|webm|mov|m4v)$/i.test(parsed.pathname);
    }
    if (parsed.protocol === 'https:') {
      return Boolean((parsed.port && parsed.port !== '443') || (!/\.(?:mp4|webm|mov|m4v)(\?|#|$)/i.test(parsed.pathname)));
    }
    if (parsed.protocol === 'http:') {
      return true;
    }
  } catch (_) {}
  return true;
}

export function getMediaUrl(item) {
  if (!item) return '';
  if (typeof item === 'string') {
    return normalizeMediaStreamUrl(item);
  }
  let url =
    item.embed_url ||
    item.embed ||
    item.url ||
    item.link ||
    item.video ||
    item.player ||
    item.iframe ||
    item.stream ||
    item.stream_url ||
    '';
  if (typeof url === 'object' && url !== null) {
    url = url.url || url.embed_url || url.player || url.link || '';
  }
  const normalized = normalizeMediaStreamUrl(url);
  if (normalized) return normalized;
  return buildItemPlayUrl(item);
}

export function getMediaCover(item) {
  if (!item) return DEFAULT_MOVIE_COVER;
  return safeHttpUrl(
    item.capa || item.poster || item.imagem || item.thumb || item.cover,
    DEFAULT_MOVIE_COVER
  );
}

export function getMediaName(item) {
  if (!item) return 'Filme';
  return item.nome || item.title || item.titulo || 'Mídia';
}

export function renderSvgPetFallback(container, levelNum, size = '100%') {
  if (!container) return;
  const icons = [
    `<div class="flex flex-col items-center justify-center animate-bounce" style="width:${size}; height:${size};">
      <div class="relative w-12 h-14 bg-gradient-to-tr from-amber-400 via-orange-500 to-purple-600 rounded-[50%_50%_45%_45%/60%_60%_40%_40%] shadow-[0_0_15px_rgba(245,158,11,0.6)] flex items-center justify-center border border-white/20">
        <i class="fas fa-sparkles text-white text-xs animate-pulse"></i>
      </div>
    </div>`,
    `<div class="flex flex-col items-center justify-center animate-bounce" style="width:${size}; height:${size};">
      <div class="relative w-12 h-12 bg-gradient-to-b from-amber-400 to-orange-600 rounded-full shadow-[0_0_20px_rgba(245,158,11,0.8)] flex items-center justify-center border border-white/30">
        <span class="text-xs">🔥</span>
      </div>
    </div>`,
    `<div class="flex flex-col items-center justify-center animate-pulse" style="width:${size}; height:${size};">
      <div class="relative w-12 h-12 bg-gradient-to-tr from-yellow-400 via-amber-500 to-red-500 rounded-xl rotate-45 shadow-[0_0_25px_rgba(251,191,36,0.9)] flex items-center justify-center border border-white/40">
        <span class="text-xs -rotate-45">⚡</span>
      </div>
    </div>`,
    `<div class="flex flex-col items-center justify-center animate-pulse" style="width:${size}; height:${size};">
      <div class="relative w-12 h-12 bg-gradient-to-tr from-amber-300 via-purple-600 to-pink-500 rounded-full shadow-[0_0_30px_rgba(168,85,247,1)] flex items-center justify-center border-2 border-amber-300/80">
        <span class="text-xs">👑</span>
      </div>
    </div>`
  ];
  container.innerHTML = icons[levelNum] || icons[0];
}

let lastPetXp = null;
export function resetLastPetXp() {
  lastPetXp = null;
}

export function showFloatingXpPopup(xpGained) {
  const container = document.getElementById('pkPartyPetXpFloatContainer');
  if (!container) return;
  const el = document.createElement('div');
  el.className =
    'text-[10px] font-black text-amber-300 bg-zinc-950/95 border border-amber-400/60 px-2 py-0.5 rounded-full shadow-2xl animate-bounce whitespace-nowrap z-50';
  el.textContent = `+${xpGained} XP! 🐾`;
  container.appendChild(el);
  setTimeout(() => el.remove(), 2000);
}

export async function updateFloatingPetUI(profile) {
  if (!profile) return;
  let pData = profile.pet_data || {
    name: 'Faísca',
    xp: 0,
    level: 0,
    happiness: 80,
    energy: 80,
    lastCareTime: Date.now()
  };

  if (profile.shared_pet_id) {
    try {
      const cachedPet = sharedPetCache.get(profile.shared_pet_id);
      let shared = cachedPet && Date.now() - cachedPet.ts < PET_CACHE_TTL_MS ? cachedPet.data : null;
      if (!shared) {
        const res = await supabase
          .from('shared_pets')
          .select('name, xp, level, happiness, energy, last_care_time')
          .eq('id', profile.shared_pet_id)
          .maybeSingle();
        if (res?.data) {
          shared = res.data;
          sharedPetCache.set(profile.shared_pet_id, { ts: Date.now(), data: shared });
        }
      }
      if (shared) {
        pData = {
          ...pData,
          name: shared.name || pData.name,
          xp: shared.xp ?? pData.xp,
          level: shared.level ?? pData.level,
          happiness: shared.happiness ?? pData.happiness,
          energy: shared.energy ?? pData.energy,
          last_care_time: shared.last_care_time ?? pData.last_care_time
        };
      }
    } catch (_) {}
  }

  const decayed = computeLocalPetDecay(pData).petData;
  const xp = Number(decayed.xp || 0);
  const name = decayed.name || 'Faísca';
  const lvlObj = getLevelFromXp(xp);

  if (lastPetXp !== null && xp > lastPetXp) {
    showFloatingXpPopup(xp - lastPetXp);
  }
  lastPetXp = xp;

  const currentTierXp = xp - lvlObj.minXp;
  const tierTotalNeeded = Math.max(1, lvlObj.maxXp - lvlObj.minXp);
  const pct =
    lvlObj.level === 3
      ? 100
      : Math.min(100, Math.max(0, Math.floor((currentTierXp / tierTotalNeeded) * 100)));

  const nameEl = document.getElementById('pkPartyPetOverlayName');
  const xpBarEl = document.getElementById('pkPartyPetOverlayXpBar');
  const xpTextEl = document.getElementById('pkPartyPetOverlayXpText');
  const lvlBadgeEl = document.getElementById('pkPartyPetLvlBadge');
  const lottieBoxEl = document.getElementById('pkPartyPetLottieBox');

  if (nameEl) nameEl.textContent = name;
  if (lvlBadgeEl) {
    lvlBadgeEl.textContent =
      lvlObj.level === 3 ? `Lvl ${lvlObj.level} • MAX` : `Lvl ${lvlObj.level} • ${pct}%`;
  }
  if (xpBarEl) xpBarEl.style.width = `${pct}%`;
  if (xpTextEl) {
    xpTextEl.textContent = lvlObj.level === 3 ? `${xp} XP (MAX)` : `${xp} / ${lvlObj.maxXp} XP`;
  }

  if (lottieBoxEl && lottieBoxEl.dataset.currentLottie !== lvlObj.lottieSrc) {
    lottieBoxEl.dataset.currentLottie = lvlObj.lottieSrc;
    lottieBoxEl.innerHTML = '';
    const dot = document.createElement('dotlottie-wc');
    dot.setAttribute('src', lvlObj.lottieSrc);
    dot.setAttribute('autoplay', '');
    dot.setAttribute('loop', '');
    dot.style.cssText = 'width: 100%; height: 100%; display: block; object-fit: contain;';
    dot.addEventListener('error', () => renderSvgPetFallback(lottieBoxEl, lvlObj.level, '100%'));
    lottieBoxEl.appendChild(dot);
  }
}

let cachedMoviesCatalog = null;
let catalogInFlightPromise = null;

export async function fetchMoviesCatalog() {
  if (Array.isArray(cachedMoviesCatalog) && cachedMoviesCatalog.length > 0) {
    return cachedMoviesCatalog;
  }
  if (catalogInFlightPromise) {
    return catalogInFlightPromise;
  }
  catalogInFlightPromise = (async () => {
    try {
      let data = [];
      if (typeof window !== 'undefined' && window.PKCatalog && typeof window.PKCatalog.fetchCatalog === 'function') {
        data = await window.PKCatalog.fetchCatalog({ timeoutMs: 55000 });
      }
      if (!Array.isArray(data) || data.length === 0) {
        const readToken = async () => {
          try {
            const { data: sessData } = await supabase.auth.getSession();
            return sessData?.session?.access_token || '';
          } catch (_) {
            return '';
          }
        };
        const token = await readToken();
        const headers = token ? { Authorization: `Bearer ${token}` } : {};
        for (const fallbackUrl of ['/api/catalog?all=1', '/api/redemuvi?page=1&limit=10000', '/data/redemuvi-catalog.json']) {
          const controller = new AbortController();
          const timeoutId = setTimeout(() => controller.abort(), 15000);
          try {
            const res = await fetch(fallbackUrl, { signal: controller.signal, headers });
            if (res.ok) {
              const parsed = await res.json().catch(() => null);
              const items = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.items) ? parsed.items : []);
              if (items.length > 0) {
                data = items;
                break;
              }
            }
          } catch (_) {
          } finally {
            clearTimeout(timeoutId);
          }
        }
      }
      if (!Array.isArray(data) || data.length === 0) return [];

      const processed = data.map((m) => {
        if (!m) return null;
        const isSerie = Boolean(m.isSerie || String(m.id || '').includes('_S'));
        return {
          ...m,
          nome: fixMojibake(m.nome),
          categoria: fixMojibake(m.categoria),
          isSerie,
          tipo: isSerie ? 'serie' : 'filme',
          embed_url: !isSerie && m.muvi_id ? buildItemPlayUrl({ ...m, isSerie: false }) : (m.embed_url || '')
        };
      }).filter(Boolean);

      if (processed.length > 0) {
        cachedMoviesCatalog = processed;
      }
      return processed;
    } catch (err) {
      console.error('Erro ao buscar catálogo:', err);
      return [];
    } finally {
      catalogInFlightPromise = null;
    }
  })();
  return catalogInFlightPromise;
}

export async function openUserProfilePopup(uid, lastParticipantsMap = {}, roomUuid = null) {
  const popup = document.getElementById('userProfilePopup');
  const card = document.getElementById('userProfilePopupCard');
  if (!popup || !card) return;

  const nameEl = document.getElementById('userProfilePopupName');
  const bioEl = document.getElementById('userProfilePopupBio');
  const avatarEl = document.getElementById('userProfilePopupAvatar');
  const initialEl = document.getElementById('userProfilePopupInitial');
  const borderEl = document.getElementById('userProfilePopupBorder');
  const bgEl = document.getElementById('userProfilePopupBg');

  if (nameEl) nameEl.textContent = 'Carregando...';
  if (bioEl) bioEl.textContent = '...';
  if (avatarEl) avatarEl.style.display = 'none';
  if (initialEl) {
    initialEl.style.display = 'flex';
    initialEl.textContent = '';
  }
  if (borderEl) borderEl.classList.add('hidden');
  if (bgEl) {
    const safeDefaultBg = safeCssUrl(DEFAULT_MOVIE_COVER);
    if (safeDefaultBg) bgEl.style.backgroundImage = `url("${safeDefaultBg}")`;
  }

  popup.classList.remove('hidden');
  popup.classList.add('flex');
  setTimeout(() => {
    card.classList.remove('scale-95', 'opacity-0');
    card.classList.add('scale-100', 'opacity-100');
  }, 10);

  try {
    let row = null;
    const fallbackP = lastParticipantsMap?.[uid];
    if (isUuid(uid)) {
      const cachedPopup = popupProfileCache.get(uid);
      if (cachedPopup && Date.now() - cachedPopup.ts < POPUP_PROFILE_TTL_MS) {
        row = cachedPopup.data;
      } else {
        const { data: rpcRows } = await supabase.rpc('get_public_profiles', { p_ids: [uid] });
        if (Array.isArray(rpcRows) && rpcRows.length > 0) {
          row = rpcRows[0];
        }
        if (window.currentUser?.id === uid) {
          const ownRes = await fetchOwnProfileSafe(uid, { forceRefresh: false });
          if (ownRes?.data) {
            row = { ...(row || {}), ...ownRes.data };
          }
        }
        if (row) {
          popupProfileCache.set(uid, { ts: Date.now(), data: row });
        }
      }
    }

    const data = row || (fallbackP ? {
      display_name: fallbackP.displayName || fallbackP.display_name,
      photo_url: fallbackP.photoURL || fallbackP.photo_url,
      border_url: fallbackP.border || fallbackP.border_url,
      background_url: fallbackP.background || fallbackP.background_url,
      vip: fallbackP.vip,
      bio: fallbackP.bio || 'Biografia não disponível (Perfil rápido).'
    } : null);

    if (!data) {
      if (nameEl) nameEl.textContent = 'Usuário não encontrado';
      if (bioEl) bioEl.textContent = '';
      return;
    }

    const name = data.display_name || 'Usuário';
    if (nameEl) {
      nameEl.innerHTML = `${escapeHtml(name)}${
        data.vip
          ? '<span class="px-1 py-[1px] bg-gradient-to-r from-amber-400 via-pink-500 to-purple-600 text-white text-[9px] font-black rounded border border-white/10 uppercase select-none flex items-center gap-0.5 shadow-sm ml-1"><i class="fas fa-star text-[8px]"></i>VIP</span>'
          : ''
      }`;
    }
    const roleEl = document.getElementById('userProfilePopupRole');
    if (roleEl) {
      const roomMeta = window._lastRoomData || {};
      const isHostUser = roomMeta.host_id === uid || roomMeta.hostId === uid;
      const isAdminUser = roomMeta.admin_id === uid || roomMeta.adminId === uid || fallbackP?.is_admin;
      if (isHostUser) {
        roleEl.textContent = 'Host da Sala';
      } else if (isAdminUser) {
        roleEl.textContent = 'Admin da Sala';
      } else if (data.vip) {
        roleEl.textContent = 'Participante VIP';
      } else {
        roleEl.textContent = 'Participante';
      }
    }
    if (bioEl) bioEl.textContent = data.bio || 'Sem biografia definida...';

    const bgUrl = safeCssUrl(data.background_url, DEFAULT_MOVIE_COVER);
    if (bgUrl && bgEl) bgEl.style.backgroundImage = `url("${bgUrl}")`;

    const borderUrl = safeHttpUrl(data.border_url);
    if (borderUrl && borderEl) {
      borderEl.src = borderUrl;
      borderEl.classList.remove('hidden');
    }

    const rawAvatar = safeHttpUrl(data.photo_url);
    if (rawAvatar && !rawAvatar.includes('ui-avatars.com') && avatarEl && initialEl) {
      avatarEl.src = rawAvatar;
      avatarEl.style.display = 'block';
      initialEl.style.display = 'none';
    } else if (initialEl) {
      if (avatarEl) avatarEl.style.display = 'none';
      initialEl.style.display = 'flex';
      initialEl.textContent = (name.trim()[0] || 'U').toUpperCase();
    }

    let petData = data.pet_data || null;
    if (roomUuid && isUuid(roomUuid) && isUuid(uid)) {
      try {
        const petKey = `${roomUuid}:${uid}`;
        const cachedRoomPet = roomUserPetCache.get(petKey);
        if (cachedRoomPet && Date.now() - cachedRoomPet.ts < PET_CACHE_TTL_MS) {
          petData = cachedRoomPet.data || petData;
        } else {
          const { data: petRes } = await supabase.rpc('get_room_user_pet', {
            p_room_id: roomUuid,
            p_target_uid: uid
          });
          if (petRes) {
            petData = petRes;
            roomUserPetCache.set(petKey, { ts: Date.now(), data: petRes });
          }
        }
      } catch (_) {}
    }

    const petName = petData?.name || 'Faísca';
    const petXp = Number(petData?.xp || 0);
    const petLvlObj = getLevelFromXp(petXp);

    const pNameEl = document.getElementById('userProfilePopupPetName');
    const pTitleEl = document.getElementById('userProfilePopupPetLevelTitle');
    const pBadgeEl = document.getElementById('userProfilePopupPetLvlBadge');
    const pLottieEl = document.getElementById('userProfilePopupPetLottie');

    if (pNameEl) pNameEl.textContent = petName;
    if (pTitleEl) pTitleEl.textContent = petLvlObj.title;
    if (pBadgeEl) pBadgeEl.textContent = `Lvl ${petLvlObj.level}`;
    if (pLottieEl) {
      pLottieEl.innerHTML = '';
      const dot = document.createElement('dotlottie-wc');
      dot.setAttribute('src', petLvlObj.lottieSrc);
      dot.setAttribute('autoplay', '');
      dot.setAttribute('loop', '');
      dot.style.cssText = 'width: 48px; height: 48px; max-width: 100%; aspect-ratio: 1/1; display: block; object-fit: contain;';
      dot.addEventListener('error', () => renderSvgPetFallback(pLottieEl, petLvlObj.level, '48px'));
      pLottieEl.appendChild(dot);
    }
  } catch (err) {
    console.error('Error fetching user profile:', err);
    if (nameEl) nameEl.textContent = 'Erro ao carregar';
    if (bioEl) bioEl.textContent = '';
  }
}

export function closeUserProfilePopup() {
  const popup = document.getElementById('userProfilePopup');
  const card = document.getElementById('userProfilePopupCard');
  if (popup && card) {
    card.classList.remove('scale-100', 'opacity-100');
    card.classList.add('scale-95', 'opacity-0');
    setTimeout(() => popup.classList.add('hidden'), 200);
  }
}

export function openVipRequiredModal(reason) {
  const titleEl = document.getElementById('vipModalTitle');
  const descEl = document.getElementById('vipModalDesc');
  if (titleEl && descEl) {
    if (reason === 'create_room') {
      titleEl.textContent = 'Limite de 2 Salas/Dia Atingido! 👑';
      descEl.textContent = 'Contas gratuitas podem criar até 2 salas por dia (reinicia todo dia). Assine o VIP (R$ 4,99/mês) para criar salas ilimitadas!';
    } else if (reason === 'gif') {
      titleEl.textContent = 'Figurinhas Exclusivas VIP! 👑';
      descEl.textContent = 'Envie figurinhas animadas de alta qualidade no chat da sala';
    } else {
      titleEl.textContent = 'Crie Enquetes ao Vivo no Chat! 🍿';
      descEl.textContent = 'Abra votações instantâneas e escolha o filme da sala com a galera';
    }
  }
  const modal = document.getElementById('vipRequiredModal');
  if (modal) modal.classList.remove('hidden');
}

export function closeVipRequiredModal() {
  const modal = document.getElementById('vipRequiredModal');
  if (modal) modal.classList.add('hidden');
}

export function setupMobileChatFocusLock() {
  const chatInput = document.getElementById('chatInput');
  const sideChatInput = document.getElementById('sideChatInput');
  const sendChatBtn = document.getElementById('sendChatBtn');
  const sendSideChatBtn = document.getElementById('sendSideChatBtn');
  const chatMsgs = document.getElementById('chatMessages');
  const sideMsgs = document.getElementById('sideChatMessages');
  const quickReactionsBar = document.getElementById('quickReactionsBar');
  const sideQuickReactionsBar = document.getElementById('sideQuickReactionsBar');
  const chatInputs = [chatInput, sideChatInput].filter(Boolean);

  let rafPending = false;
  let baselineHeight = Math.max(window.innerHeight || 0, window.visualViewport?.height || 0);
  let lastTouchWasChatSend = false;

  const syncTextareaHeight = (el) => {
    if (!el || el.tagName !== 'TEXTAREA') return;
    el.style.height = 'auto';
    const maxH = 88;
    const minH = el.id === 'sideChatInput' ? 36 : 40;
    const nextH = Math.min(maxH, Math.max(minH, el.scrollHeight || minH));
    el.style.height = `${nextH}px`;
    el.style.overflowY = el.scrollHeight > maxH ? 'auto' : 'hidden';
  };

  chatInputs.forEach((inp) => {
    inp.addEventListener('input', () => syncTextareaHeight(inp));
    syncTextareaHeight(inp);
  });

  const scrollChatToBottom = (smooth = false) => {
    const behavior = smooth ? 'smooth' : 'auto';
    if (chatMsgs) {
      try {
        chatMsgs.scrollTo({ top: chatMsgs.scrollHeight, behavior });
      } catch (_) {
        chatMsgs.scrollTop = chatMsgs.scrollHeight;
      }
    }
    if (sideMsgs) {
      sideMsgs.scrollTop = sideMsgs.scrollHeight;
    }
  };

  const isCompactMobileViewport = () => {
    const w = window.innerWidth || 0;
    if (w <= 768) return true;
    const isCoarse = Boolean(window.matchMedia?.('(pointer: coarse)')?.matches);
    return isCoarse && w <= 960;
  };

  const applyViewportGeometry = () => {
    rafPending = false;
    const inRoom = document.body.classList.contains('in-room-mobile');
    const mainEl = document.querySelector('main');
    const activeView = document.getElementById('activeRoomView');
    const sideChat = document.getElementById('playerSideChat');
    const mainChatOverlay = document.getElementById('mainChatOverlay');
    const headerEl = document.querySelector('.nf-header');

    if (!inRoom || !isCompactMobileViewport()) {
      document.documentElement.classList.remove('pk-ios-room-locked');
      document.body.classList.remove('ios-keyboard-active');
      document.documentElement.style.removeProperty('--visual-viewport-height');
      document.documentElement.style.removeProperty('--vv-offset-top');
      document.documentElement.style.removeProperty('--mobile-player-max-h');
      if (mainEl) {
        mainEl.style.height = '';
        mainEl.style.maxHeight = '';
        mainEl.style.position = '';
        mainEl.style.top = '';
        mainEl.style.bottom = '';
        mainEl.style.left = '';
        mainEl.style.right = '';
      }
      if (activeView) {
        activeView.style.height = '';
        activeView.style.maxHeight = '';
        activeView.style.position = '';
        activeView.style.top = '';
        activeView.style.bottom = '';
        activeView.style.left = '';
        activeView.style.right = '';
      }
      document.body.style.height = '';
      return;
    }

    document.documentElement.classList.add('pk-ios-room-locked');

    const vv = window.visualViewport;
    const vvHeight = Math.max(200, Math.round(vv ? vv.height : window.innerHeight));
    const vvOffsetTop = Math.max(0, Math.round(vv ? vv.offsetTop : 0));
    const activeEl = document.activeElement;
    const isChatInputFocused = chatInputs.includes(activeEl);

    if (!isChatInputFocused && vvHeight > baselineHeight) {
      baselineHeight = vvHeight;
    }

    const heightShrank = baselineHeight > 0 && vvHeight < baselineHeight - 90;
    const keyboardOpen = Boolean(isChatInputFocused || heightShrank);

    document.body.classList.toggle('ios-keyboard-active', keyboardOpen);

    const headerHeight =
      !keyboardOpen && headerEl && window.getComputedStyle(headerEl).display !== 'none'
        ? Math.max(0, Math.round(headerEl.getBoundingClientRect().height || 54))
        : 0;
    const roomTop = vvOffsetTop + headerHeight;
    const roomHeight = Math.max(180, vvHeight - headerHeight);

    document.documentElement.style.setProperty('--visual-viewport-height', `${roomHeight}px`);
    document.documentElement.style.setProperty('--vv-offset-top', `${roomTop}px`);

    if (keyboardOpen) {
      // Reserve vertical height so video stays visible at top AND latest chat messages + composer stay glued cleanly above the keyboard
      const minChatPlusInputSpace = Math.min(188, Math.round(roomHeight * 0.58));
      const maxAllowablePlayer = Math.max(96, roomHeight - minChatPlusInputSpace);
      const playerMaxH = Math.max(96, Math.min(164, maxAllowablePlayer, Math.round(roomHeight * 0.34)));
      document.documentElement.style.setProperty('--mobile-player-max-h', `${playerMaxH}px`);
    } else {
      document.documentElement.style.removeProperty('--mobile-player-max-h');
    }

    // Always keep mobile typing inside the docked bottom chat so video + messages + composer remain visible together
    if (isChatInputFocused && sideChat && !sideChat.classList.contains('hidden')) {
      sideChat.classList.add('hidden');
      if (mainChatOverlay) mainChatOverlay.classList.add('hidden');
      if (activeEl === sideChatInput && chatInput) {
        chatInput.focus({ preventScroll: true });
      }
    }

    if (window.scrollY !== 0 || window.scrollX !== 0) {
      try {
        window.scrollTo(0, 0);
        document.body.scrollTop = 0;
        document.documentElement.scrollTop = 0;
      } catch (_) {}
    }

    document.body.style.height = `${vvHeight}px`;

    if (mainEl) {
      mainEl.style.position = 'fixed';
      mainEl.style.top = `${roomTop}px`;
      mainEl.style.left = '0px';
      mainEl.style.right = '0px';
      mainEl.style.height = `${roomHeight}px`;
      mainEl.style.maxHeight = `${roomHeight}px`;
      mainEl.style.bottom = 'auto';
      mainEl.scrollTop = 0;
    }
    if (activeView) {
      activeView.style.position = 'fixed';
      activeView.style.top = `${roomTop}px`;
      activeView.style.left = '0px';
      activeView.style.right = '0px';
      activeView.style.height = `${roomHeight}px`;
      activeView.style.maxHeight = `${roomHeight}px`;
      activeView.style.bottom = 'auto';
      activeView.scrollTop = 0;
    }

    if (keyboardOpen) {
      scrollChatToBottom(false);
      requestAnimationFrame(() => scrollChatToBottom(false));
    }
  };

  const scheduleViewportUpdate = () => {
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(applyViewportGeometry);
  };

  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', scheduleViewportUpdate);
    window.visualViewport.addEventListener('scroll', scheduleViewportUpdate);
  }
  window.addEventListener('resize', () => {
    if (!document.body.classList.contains('ios-keyboard-active')) {
      baselineHeight = Math.max(window.innerHeight || 0, window.visualViewport?.height || 0) || baselineHeight;
    }
    scheduleViewportUpdate();
  });
  window.addEventListener('orientationchange', () => {
    setTimeout(() => {
      baselineHeight = Math.max(window.innerHeight || 0, window.visualViewport?.height || 0) || baselineHeight;
      scheduleViewportUpdate();
    }, 240);
  });

  // Watch body class changes (entering / leaving mobile room) so layout locks/unlocks immediately
  if (typeof MutationObserver !== 'undefined') {
    const bodyObserver = new MutationObserver(() => {
      scheduleViewportUpdate();
    });
    bodyObserver.observe(document.body, { attributes: true, attributeFilter: ['class'] });
  }

  // Auto-keep latest message visible when new messages arrive or container resizes due to keyboard
  if (chatMsgs && typeof MutationObserver !== 'undefined') {
    const msgObserver = new MutationObserver(() => {
      if (document.body.classList.contains('in-room-mobile')) {
        const nearBottom = chatMsgs.scrollHeight - chatMsgs.scrollTop - chatMsgs.clientHeight < 220;
        if (nearBottom || document.body.classList.contains('ios-keyboard-active')) {
          requestAnimationFrame(() => scrollChatToBottom(false));
        }
      }
    });
    msgObserver.observe(chatMsgs, { childList: true });
  }

  if (chatMsgs && typeof ResizeObserver !== 'undefined') {
    const resizeObserver = new ResizeObserver(() => {
      if (document.body.classList.contains('in-room-mobile')) {
        const nearBottom = chatMsgs.scrollHeight - chatMsgs.scrollTop - chatMsgs.clientHeight < 260;
        if (nearBottom || document.body.classList.contains('ios-keyboard-active')) {
          requestAnimationFrame(() => scrollChatToBottom(false));
        }
      }
    });
    resizeObserver.observe(chatMsgs);
  }

  // Mobile-friendly Send button: preserve keyboard without stealing focus on iOS/Android
  if (sendChatBtn && chatInput) {
    sendChatBtn.addEventListener('mousedown', (e) => {
      if (document.activeElement === chatInput) {
        e.preventDefault();
      }
    });
    sendChatBtn.addEventListener('pointerdown', () => {
      lastTouchWasChatSend = document.activeElement === chatInput;
    });
    sendChatBtn.addEventListener('click', () => {
      requestAnimationFrame(() => {
        syncTextareaHeight(chatInput);
        scrollChatToBottom(false);
      });
      if (isCompactMobileViewport() && lastTouchWasChatSend) {
        try {
          chatInput.focus({ preventScroll: true });
        } catch (_) {
          chatInput.focus();
        }
      }
      lastTouchWasChatSend = false;
    });
  }

  if (sendSideChatBtn && sideChatInput) {
    sendSideChatBtn.addEventListener('mousedown', (e) => {
      if (document.activeElement === sideChatInput) {
        e.preventDefault();
      }
    });
    sendSideChatBtn.addEventListener('click', () => {
      requestAnimationFrame(() => {
        syncTextareaHeight(sideChatInput);
        scrollChatToBottom(false);
      });
    });
  }

  chatInputs.forEach((inp) => {
    const handleFocus = () => {
      if (isCompactMobileViewport() || document.body.classList.contains('in-room-mobile')) {
        document.body.classList.add('ios-keyboard-active');
        if (quickReactionsBar) {
          quickReactionsBar.classList.add('hidden');
          document.getElementById('toggleReactionsBtn')?.setAttribute('aria-expanded', 'false');
        }
        if (sideQuickReactionsBar) {
          sideQuickReactionsBar.classList.add('hidden');
          document.getElementById('sideToggleReactionsBtn')?.setAttribute('aria-expanded', 'false');
        }
        scheduleViewportUpdate();
        [50, 150, 320].forEach((delay) => {
          setTimeout(() => {
            if (chatInputs.includes(document.activeElement)) {
              applyViewportGeometry();
              scrollChatToBottom(false);
            }
          }, delay);
        });
      }
    };
    const handleBlur = () => {
      setTimeout(() => {
        if (!chatInputs.includes(document.activeElement) && !lastTouchWasChatSend) {
          document.body.classList.remove('ios-keyboard-active');
          scheduleViewportUpdate();
        }
      }, 160);
    };
    inp.addEventListener('focus', handleFocus);
    inp.addEventListener('click', handleFocus);
    inp.addEventListener('blur', handleBlur);
  });
}

export function setupSidebarScrollIndicator() {
  const sidebar = document.getElementById('sidebar');
  if (!sidebar) return;

  let btn = document.getElementById('sidebarScrollDownBtn');
  if (!btn) {
    btn = document.createElement('button');
    btn.id = 'sidebarScrollDownBtn';
    btn.type = 'button';
    btn.className = 'sidebar-scroll-down hidden';
    btn.setAttribute('aria-label', 'Rolar menu');
    btn.innerHTML = '<i class="fas fa-chevron-down"></i>';
    sidebar.appendChild(btn);
  }

  const navIcons = sidebar.querySelector('.nav-icons') || sidebar;
  function checkScroll() {
    const isMobile = window.innerWidth <= 768 || sidebar.classList.contains('mobile-active');
    const scrollTarget = sidebar.scrollHeight > sidebar.clientHeight ? sidebar : navIcons;
    const hasMore = scrollTarget.scrollHeight - scrollTarget.clientHeight - scrollTarget.scrollTop > 12;
    if (isMobile && sidebar.classList.contains('mobile-active') && hasMore) {
      btn.classList.remove('hidden');
    } else {
      btn.classList.add('hidden');
    }
  }

  sidebar.addEventListener('scroll', checkScroll, { passive: true });
  navIcons.addEventListener('scroll', checkScroll, { passive: true });
  btn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    const scrollTarget = sidebar.scrollHeight > sidebar.clientHeight ? sidebar : navIcons;
    scrollTarget.scrollBy({ top: 150, behavior: 'smooth' });
  });

  const observer = new MutationObserver(checkScroll);
  observer.observe(sidebar, { attributes: true, attributeFilter: ['class', 'style'] });
  window.addEventListener('resize', checkScroll);
  setTimeout(checkScroll, 200);
}

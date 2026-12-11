import {
  supabase,
  getFallbackAvatar,
  recoverSupabaseSessionSafe,
  getPendingFriendRequestsCached,
  invalidatePendingFriendRequestsCache,
  notifyUserSocialEvent
} from './supabaseClient.js';

const TMDB_API_KEY = 'af8b0300c48e26a8b4da9bbf571515ce';
const TMDB_BASE_URL = 'https://api.themoviedb.org/3';
const TMDB_IMG_URL = 'https://image.tmdb.org/t/p/w780';
const VIP_CACHE_KEY = 'pk_ff_vip_enrichment_v1';
const VIP_CACHE_TTL_MS = 5 * 60 * 1000;
const FF_COMMUNITY_CACHE_PREFIX = 'pk_ff_community_v1_';
const FF_COMMUNITY_CACHE_TTL_MS = 3 * 60 * 1000;

let currentUser = null;
let findFriendsUsers = [];
let findFriendsFilter = 'all';
let ffFriendIds = new Set();
let ffSentIds = new Set();
let ffIncomingIds = new Set();
let ffLiveRoomMap = new Map();
let ffPreviewUser = null;
let ffToastTimer = null;
let ffRealtimeChannel = null;
let ffLoadedForUid = null;
let ffLobbyPollTimer = null;
const ffTrailerCache = new Map();

function ffSafeUrl(raw) {
  const s = String(raw || '').trim();
  return /^https?:\/\//i.test(s) || /^\/(?!\/)/.test(s) ? s : '';
}

function ffEscapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function isTruthishFlag(val) {
  return val === true || val === 1 || val === 'true' || val === 't' || val === '1';
}

const SLUG_UID_MAP_KEY = 'pk_profile_slug_uid_map';

function slugifyProfileName(name) {
  return String(name || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function buildMemberProfileUrl(u) {
  if (!u) return '/perfil.html';
  const slug = slugifyProfileName(u.username || u.displayName || u.uid);
  try {
    const rawMap = localStorage.getItem(SLUG_UID_MAP_KEY);
    const map = rawMap ? JSON.parse(rawMap) : {};
    if (slug && u.uid) {
      map[slug] = u.uid;
      localStorage.setItem(SLUG_UID_MAP_KEY, JSON.stringify(map));
    }
  } catch (_) {}
  return `/profile/${encodeURIComponent(slug || u.uid)}`;
}

window.openFindFriendProfile = function (uid) {
  const user = findFriendsUsers.find((u) => u.uid === uid);
  if (!user) return;
  window.location.href = buildMemberProfileUrl(user);
};

function shuffleArray(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = copy[i];
    copy[i] = copy[j];
    copy[j] = tmp;
  }
  return copy;
}

function readVipCache() {
  try {
    const raw = sessionStorage.getItem(VIP_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Date.now() - (parsed.ts || 0) > VIP_CACHE_TTL_MS) {
      return {};
    }
    return parsed.map && typeof parsed.map === 'object' ? parsed.map : {};
  } catch (_) {
    return {};
  }
}

function writeVipCache(mapObj) {
  try {
    sessionStorage.setItem(VIP_CACHE_KEY, JSON.stringify({ ts: Date.now(), map: mapObj }));
  } catch (_) {}
}

function readCommunityCache(uid) {
  if (!uid) return null;
  try {
    const raw = sessionStorage.getItem(`${FF_COMMUNITY_CACHE_PREFIX}${uid}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || Date.now() - Number(parsed.ts || 0) > FF_COMMUNITY_CACHE_TTL_MS || !Array.isArray(parsed.users)) {
      return null;
    }
    return parsed;
  } catch (_) {
    return null;
  }
}

function writeCommunityCache(uid) {
  if (!uid || !Array.isArray(findFriendsUsers)) return;
  try {
    sessionStorage.setItem(
      `${FF_COMMUNITY_CACHE_PREFIX}${uid}`,
      JSON.stringify({
        ts: Date.now(),
        users: findFriendsUsers.slice(0, 120),
        friendIds: Array.from(ffFriendIds),
        sentIds: Array.from(ffSentIds),
        incomingIds: Array.from(ffIncomingIds)
      })
    );
  } catch (_) {}
}

function invalidateCommunityCache(uid = null) {
  try {
    if (uid) {
      sessionStorage.removeItem(`${FF_COMMUNITY_CACHE_PREFIX}${uid}`);
      return;
    }
    const keys = [];
    for (let i = 0; i < sessionStorage.length; i++) {
      const k = sessionStorage.key(i);
      if (k && k.startsWith(FF_COMMUNITY_CACHE_PREFIX)) keys.push(k);
    }
    keys.forEach((k) => sessionStorage.removeItem(k));
  } catch (_) {}
}

function showFindFriendToast(msg) {
  const el = document.getElementById('pkFriendToast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  if (ffToastTimer) clearTimeout(ffToastTimer);
  ffToastTimer = setTimeout(() => {
    el.classList.remove('show');
  }, 3200);
}

window.scrollFindFriendsRow = function (dir) {
  const row = document.getElementById('findFriendsRow');
  if (!row) return;
  row.scrollBy({ left: dir * row.clientWidth * 0.78, behavior: 'smooth' });
};

window.setFindFriendsFilter = function (filter) {
  findFriendsFilter = filter || 'all';
  document.querySelectorAll('.pk-friends-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.ffFilter === findFriendsFilter);
  });
  renderFindFriendsRow();
};

function cleanMediaTitleForSearch(rawTitle) {
  return String(rawTitle || '')
    .replace(/\s*-\s*Temporada\s*\d+.*$/i, '')
    .replace(/\s*-\s*Epis[oó]dio\s*\d+.*$/i, '')
    .replace(/\(\s*\d{4}\s*\)/g, '')
    .replace(/\b(dublado|legendado|nacional|dual|hd|full hd|4k)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function pickBestTrailerKey(videos) {
  if (!Array.isArray(videos) || videos.length === 0) return null;
  const yt = videos.filter((v) => v && v.site === 'YouTube' && v.key);
  if (yt.length === 0) return null;
  const isPt = (v) => (v.iso_639_1 || '').toLowerCase() === 'pt';
  return (
    yt.find((v) => isPt(v) && v.type === 'Trailer')?.key ||
    yt.find((v) => v.type === 'Trailer')?.key ||
    yt.find((v) => isPt(v) && v.type === 'Teaser')?.key ||
    yt.find((v) => v.type === 'Teaser')?.key ||
    yt[0]?.key ||
    null
  );
}

async function resolveTrailerForLiveTitle(rawTitle) {
  const cleanTitle = cleanMediaTitleForSearch(rawTitle);
  if (!cleanTitle) return { trailerKey: null, backdropUrl: '' };

  if (ffTrailerCache.has(cleanTitle)) {
    return ffTrailerCache.get(cleanTitle);
  }

  const promise = (async () => {
    try {
      let tmdbId = null;
      let mediaType = null;
      let backdropUrl = '';

      const localMovies = Array.isArray(window.allMovies) ? window.allMovies : [];
      if (localMovies.length > 0) {
        const lowerClean = cleanTitle.toLowerCase();
        const match = localMovies.find((m) => {
          const name = cleanMediaTitleForSearch(m?.nome || '').toLowerCase();
          return name && (name === lowerClean || name.includes(lowerClean) || lowerClean.includes(name));
        });
        if (match && match.id) {
          const baseId = String(match.id).split('_')[0];
          if (/^\d+$/.test(baseId)) {
            tmdbId = baseId;
            mediaType = match.isSerie || String(match.id).includes('_S') ? 'tv' : 'movie';
          }
        }
      }

      if (!tmdbId) {
        const searchRes = await fetch(
          `${TMDB_BASE_URL}/search/multi?api_key=${TMDB_API_KEY}&language=pt-BR&query=${encodeURIComponent(cleanTitle)}`
        );
        if (searchRes.ok) {
          const searchData = await searchRes.json();
          const hit = (searchData?.results || []).find(
            (r) => (r.media_type === 'movie' || r.media_type === 'tv') && r.id
          );
          if (hit) {
            tmdbId = hit.id;
            mediaType = hit.media_type;
            if (hit.backdrop_path) {
              backdropUrl = `${TMDB_IMG_URL}${hit.backdrop_path}`;
            }
          }
        }
      }

      if (!tmdbId || !mediaType) {
        return { trailerKey: null, backdropUrl };
      }

      let vidRes = await fetch(
        `${TMDB_BASE_URL}/${mediaType}/${tmdbId}?api_key=${TMDB_API_KEY}&language=pt-BR&append_to_response=videos&include_video_language=pt,pt-BR,en,null`
      );
      if (!vidRes.ok) {
        const altType = mediaType === 'tv' ? 'movie' : 'tv';
        vidRes = await fetch(
          `${TMDB_BASE_URL}/${altType}/${tmdbId}?api_key=${TMDB_API_KEY}&language=pt-BR&append_to_response=videos&include_video_language=pt,pt-BR,en,null`
        );
      }

      if (!vidRes.ok) {
        return { trailerKey: null, backdropUrl };
      }

      const detail = await vidRes.json();
      if (!backdropUrl && detail?.backdrop_path) {
        backdropUrl = `${TMDB_IMG_URL}${detail.backdrop_path}`;
      }
      const trailerKey = pickBestTrailerKey(detail?.videos?.results);
      return { trailerKey, backdropUrl };
    } catch (_) {
      return { trailerKey: null, backdropUrl: '' };
    }
  })();

  ffTrailerCache.set(cleanTitle, promise);
  return promise;
}

function hydrateLiveTrailers(usersToHydrate) {
  const prefersReduced =
    typeof window !== 'undefined' &&
    window.matchMedia &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  usersToHydrate.forEach((u) => {
    const liveRoom = ffLiveRoomMap.get(u.uid);
    if (!liveRoom || !liveRoom.media_title) return;

    resolveTrailerForLiveTitle(liveRoom.media_title).then(({ trailerKey, backdropUrl }) => {
      const coverEl = document.querySelector(`.pk-friend-cover[data-ff-uid="${CSS.escape(u.uid)}"]`);
      if (!coverEl) return;

      if (backdropUrl && !liveRoom.media_cover) {
        coverEl.style.backgroundImage = `url('${encodeURI(backdropUrl)}')`;
      }

      if (!trailerKey || prefersReduced) return;

      const wrap = coverEl.querySelector('.pk-friend-trailer-wrap');
      if (!wrap || wrap.dataset.trailerKey === trailerKey) return;

      wrap.dataset.trailerKey = trailerKey;
      const src = `https://www.youtube.com/embed/${encodeURIComponent(trailerKey)}?autoplay=1&mute=1&controls=0&loop=1&playlist=${encodeURIComponent(trailerKey)}&playsinline=1&modestbranding=1&rel=0&iv_load_policy=3`;
      wrap.innerHTML = `<iframe src="${src}" title="${ffEscapeHtml(liveRoom.media_title)}" allow="autoplay; encrypted-media" loading="lazy" tabindex="-1" aria-hidden="true"></iframe>`;
    });
  });
}

function getFriendActionState(u) {
  const liveRoom = ffLiveRoomMap.get(u.uid);
  const isFriend = ffFriendIds.has(u.uid);
  const isIncoming = ffIncomingIds.has(u.uid);
  const isSent = ffSentIds.has(u.uid);

  if (liveRoom && !liveRoom.is_private && liveRoom.room_code) {
    return {
      type: 'join_live',
      label: 'Entrar na Party',
      icon: 'fa-play',
      cls: 'is-live-join',
      disabled: false,
      roomCode: liveRoom.room_code
    };
  }
  if (isIncoming) {
    return {
      type: 'accept',
      label: 'Aceitar amizade',
      icon: 'fa-user-check',
      cls: 'is-accept',
      disabled: false
    };
  }
  if (isFriend) {
    return {
      type: 'watch_together',
      label: 'Assistir juntos',
      icon: 'fa-users',
      cls: 'is-friend',
      disabled: false
    };
  }
  if (isSent) {
    return {
      type: 'sent',
      label: 'Pedido enviado',
      icon: 'fa-clock',
      cls: 'is-sent',
      disabled: true
    };
  }
  return {
    type: 'add',
    label: 'Adicionar amigo',
    icon: 'fa-user-plus',
    cls: 'is-add',
    disabled: false
  };
}

function updateVipTabCount() {
  const vipBtn = document.querySelector('.pk-friends-tab[data-ff-filter="vip"]');
  if (!vipBtn) return;
  const vipCount = findFriendsUsers.filter((u) => u.vip).length;
  vipBtn.innerHTML = vipCount > 0
    ? `<i class="fas fa-crown pk-tab-crown" aria-hidden="true"></i><span>VIP (${vipCount})</span>`
    : `<i class="fas fa-crown pk-tab-crown" aria-hidden="true"></i><span>VIP</span>`;
}

function renderFindFriendsRow() {
  const row = document.getElementById('findFriendsRow');
  if (!row) return;

  updateVipTabCount();

  let filtered = findFriendsUsers.filter((u) => {
    if (findFriendsFilter === 'live') return ffLiveRoomMap.has(u.uid);
    if (findFriendsFilter === 'vip') return u.vip;
    return true;
  });

  if (findFriendsFilter === 'all' && filtered.length > 60) {
    const liveList = filtered.filter((u) => ffLiveRoomMap.has(u.uid));
    const vipList = filtered.filter((u) => u.vip && !ffLiveRoomMap.has(u.uid));
    const regularList = filtered.filter((u) => !u.vip && !ffLiveRoomMap.has(u.uid));
    filtered = [...liveList, ...vipList.slice(0, 20), ...regularList.slice(0, Math.max(20, 60 - liveList.length - Math.min(vipList.length, 20)))];
  }

  if (filtered.length === 0) {
    const emptyTitle =
      findFriendsFilter === 'live'
        ? 'Nenhum membro em sala pública agora'
        : findFriendsFilter === 'vip'
          ? 'Nenhum membro VIP encontrado ainda'
          : 'Nenhum membro encontrado ainda';
    const emptyDesc =
      findFriendsFilter === 'live'
        ? 'Abra uma sala do PK Party e convide seus amigos para assistir juntos.'
        : findFriendsFilter === 'vip'
          ? 'Assine o PK VIP para ganhar destaque dourado na comunidade e salas ilimitadas.'
          : 'Explore a página de Amigos para encontrar pessoas e assistir em grupo.';
    const secondaryAction = findFriendsFilter === 'vip'
      ? '<a href="vip.html" class="pk-friends-seeall"><i class="fas fa-crown" style="color:#f5b50a;" aria-hidden="true"></i><span>Conhecer VIP</span></a>'
      : '<a href="amigos.html" class="pk-friends-seeall">Explorar Amigos</a>';
    row.innerHTML = `
      <div class="pk-friends-empty">
        <div class="pk-friends-empty-copy">
          <strong>${ffEscapeHtml(emptyTitle)}</strong>
          <span>${ffEscapeHtml(emptyDesc)}</span>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button type="button" class="pk-friends-create-btn" onclick="window.openWpModal && window.openWpModal()">
            <i class="fas fa-tv" aria-hidden="true"></i>
            <span>Criar Sala Agora</span>
          </button>
          ${secondaryAction}
        </div>
      </div>
    `;
    return;
  }

  row.innerHTML = filtered
    .map((u) => {
      const liveRoom = ffLiveRoomMap.get(u.uid);
      const state = getFriendActionState(u);

      const coverImage = liveRoom && liveRoom.media_cover ? liveRoom.media_cover : u.background;
      const bgStyle = coverImage
        ? `background-image: url('${ffEscapeHtml(encodeURI(coverImage))}');`
        : u.vip
          ? 'background: linear-gradient(135deg, rgba(245, 181, 10, 0.26) 0%, #141418 56%, rgba(229, 9, 20, 0.2) 100%);'
          : 'background: linear-gradient(135deg, rgba(229, 9, 20, 0.22) 0%, #141418 60%, rgba(106, 90, 205, 0.22) 100%);';

      const metaParts = [];
      if (u.vip) {
        metaParts.push(`<span class="pk-friend-meta-vip">${u.vipDuo ? 'VIP Duo' : 'Membro VIP'}</span>`);
      }
      if (liveRoom) {
        const movieTitle = liveRoom.media_title || liveRoom.room_name || 'Assistindo agora';
        metaParts.push(`<span class="pk-friend-meta-movie">${ffEscapeHtml(movieTitle)}</span>`);
      } else {
        if (u.username) metaParts.push(`@${ffEscapeHtml(u.username)}`);
        if (u.moviesCount > 0) {
          metaParts.push(`${u.moviesCount} filmes`);
        } else if (!u.username) {
          metaParts.push('Comunidade PK');
        }
      }

      const bioText = liveRoom
        ? `Sala ao vivo: ${liveRoom.room_name || 'PK Party'}`
        : u.bio;

      const fallbackUrl = ffEscapeHtml(getFallbackAvatar(u.displayName));
      const vipLabel = u.vipDuo ? 'VIP Duo' : 'VIP';

      return `
        <article class="pk-friend-card ${u.vip ? 'is-vip' : ''}" tabindex="0" onclick="window.openFindFriendProfile('${ffEscapeHtml(u.uid)}')" onkeydown="if(event.key==='Enter'){window.openFindFriendProfile('${ffEscapeHtml(u.uid)}')}">
          <div class="pk-friend-cover" data-ff-uid="${ffEscapeHtml(u.uid)}" style="${bgStyle}">
            ${liveRoom ? `<div class="pk-friend-trailer-wrap"></div>` : ''}
            <div class="pk-friend-cover-scrim"></div>
            ${u.vip ? `<span class="pk-friend-vip-tag"><i class="fas fa-crown" aria-hidden="true"></i><span>${vipLabel}</span></span>` : ''}
            ${liveRoom ? `<span class="pk-friend-live-tag"><i class="fas fa-circle" style="font-size:6px;" aria-hidden="true"></i> Ao Vivo</span>` : ''}
          </div>
          <div class="pk-friend-body">
            <div class="pk-friend-avatar-row">
              <div class="pk-friend-avatar-wrap">
                <div class="pk-friend-avatar-inner">
                  <img src="${ffEscapeHtml(u.photoURL)}" alt="${ffEscapeHtml(u.displayName)}" loading="lazy" referrerpolicy="no-referrer" onerror="this.onerror=null;this.src='${fallbackUrl}';">
                </div>
                ${u.border ? `<img src="${ffEscapeHtml(u.border)}" alt="" class="pk-friend-avatar-border" referrerpolicy="no-referrer">` : ''}
              </div>
              <span class="pk-friend-level-text">Nível ${u.level}</span>
            </div>
            <div class="pk-friend-identity">
              <h3 class="pk-friend-name">${u.vip ? '<i class="fas fa-crown pk-friend-name-crown" aria-hidden="true"></i>' : ''}<span>${ffEscapeHtml(u.displayName)}</span></h3>
              <div class="pk-friend-meta">${metaParts.join(' · ')}</div>
            </div>
            <p class="pk-friend-bio ${liveRoom ? 'is-live' : ''}">${ffEscapeHtml(bioText)}</p>
            <div class="pk-friend-footer">
              <button type="button" class="pk-friend-action-btn ${state.cls}" ${state.disabled ? 'disabled' : ''} onclick="event.stopPropagation(); window.handleFindFriendCardAction('${ffEscapeHtml(u.uid)}')">
                <i class="fas ${state.icon}" aria-hidden="true"></i>
                <span>${ffEscapeHtml(state.label)}</span>
              </button>
            </div>
          </div>
        </article>
      `;
    })
    .join('');

  hydrateLiveTrailers(filtered.filter((u) => ffLiveRoomMap.has(u.uid)));
}

async function fetchCompactCommunityProfiles() {
  const { data, error } = await supabase.rpc('get_public_profiles', {
    p_ids: null,
    p_search: null,
    p_limit: 100,
    p_offset: 0
  });
  if (error) throw error;
  return Array.isArray(data) ? data : [];
}

async function fetchDedicatedVipProfiles() {
  try {
    const { data, error } = await supabase.rpc('get_vip_public_profiles', {
      p_limit: 120,
      p_offset: 0
    });
    if (error || !Array.isArray(data)) return [];
    return data;
  } catch (_) {
    return [];
  }
}

async function enrichMissingVipFlags(rawProfiles) {
  if (!Array.isArray(rawProfiles) || rawProfiles.length === 0) return;

  // Check if get_public_profiles already returned the vip column on rows
  const hasVipColumn = rawProfiles.some((p) => p && Object.prototype.hasOwnProperty.call(p, 'vip'));
  if (hasVipColumn) return;

  const cachedMap = readVipCache();
  const toFetch = [];

  rawProfiles.forEach((p) => {
    if (!p?.id) return;
    const cached = cachedMap[p.id];
    if (cached) {
      p.vip = Boolean(cached.vip);
      p.vip_duo = Boolean(cached.vip_duo);
    } else {
      toFetch.push(p);
    }
  });

  if (toFetch.length === 0) return;

  const CONCURRENCY = 8;
  const limited = toFetch.slice(0, 40);

  for (let i = 0; i < limited.length; i += CONCURRENCY) {
    const slice = limited.slice(i, i + CONCURRENCY);
    const results = await Promise.all(
      slice.map((p) =>
        supabase
          .rpc('get_social_profile', { p_target_uid: p.id })
          .then((res) => ({ p, data: res?.data || null }))
          .catch(() => ({ p, data: null }))
      )
    );
    results.forEach(({ p, data }) => {
      if (!data) return;
      const isVip = isTruthishFlag(data.vip) || isTruthishFlag(data.vip_duo) || isTruthishFlag(data.premium);
      const isDuo = isTruthishFlag(data.vip_duo);
      p.vip = isVip;
      p.vip_duo = isDuo;
      cachedMap[p.id] = { vip: isVip, vip_duo: isDuo };
    });
  }

  writeVipCache(cachedMap);
}

function buildLiveRoomStateFromResponses(lobbyRes, liveUsersRes) {
  const lobbyRooms = (Array.isArray(lobbyRes && lobbyRes.data) ? lobbyRes.data : []).filter(
    (r) => r && !Boolean(r.is_private) && r.code
  );

  const nextLiveMap = new Map();
  const lobbyByRoomId = new Map();
  const fallbackHostProfiles = new Map();

  lobbyRooms.forEach((room) => {
    lobbyByRoomId.set(room.id, room);
    const roomPayload = {
      room_id: room.id,
      room_code: room.code,
      room_name: room.name || `Sala ${room.code}`,
      media_title: room.media_title || '',
      media_cover: ffSafeUrl(room.media_cover),
      media_category: room.media_category || '',
      is_private: false
    };

    if (room.host_id) {
      nextLiveMap.set(room.host_id, roomPayload);
      fallbackHostProfiles.set(room.host_id, {
        id: room.host_id,
        display_name: room.host_name || 'Host PK',
        photo_url: room.host_photo || '',
        background_url: room.host_background || '',
        bio: 'Assistindo ao vivo no PK Party',
        movies_count: 0,
        level: 1,
        vip: false
      });
    }
    if (room.admin_id && !nextLiveMap.has(room.admin_id)) {
      nextLiveMap.set(room.admin_id, roomPayload);
    }
  });

  const liveUserRows = Array.isArray(liveUsersRes && liveUsersRes.data) ? liveUsersRes.data : [];
  liveUserRows.forEach((lr) => {
    if (!lr || !lr.user_id || lr.is_private || !lr.room_code) return;
    if (!nextLiveMap.has(lr.user_id)) {
      const matchedRoom = lobbyByRoomId.get(lr.room_id);
      nextLiveMap.set(lr.user_id, {
        room_id: lr.room_id,
        room_code: lr.room_code,
        room_name: lr.room_name || matchedRoom?.name || 'PK Party',
        media_title: matchedRoom?.media_title || '',
        media_cover: ffSafeUrl(matchedRoom?.media_cover),
        media_category: matchedRoom?.media_category || '',
        is_private: false
      });
    }
  });

  return { nextLiveMap, fallbackHostProfiles };
}

async function refreshLiveRoomStatusesOnly(user) {
  if (!user?.id) return;
  try {
    const [lobbyRes, liveUsersRes] = await Promise.all([
      supabase.rpc('get_lobby_rooms').then((r) => r).catch(() => ({ data: [], error: null })),
      supabase.rpc('get_live_room_users').then((r) => r).catch(() => ({ data: [], error: null }))
    ]);

    const { nextLiveMap, fallbackHostProfiles } = buildLiveRoomStateFromResponses(lobbyRes, liveUsersRes);
    ffLiveRoomMap = nextLiveMap;

    const knownIds = new Set(findFriendsUsers.map((u) => u.uid));
    const missingLiveIds = Array.from(nextLiveMap.keys()).filter(
      (uid) => uid !== user.id && !knownIds.has(uid)
    );

    if (missingLiveIds.length > 0) {
      try {
        const extraRes = await supabase.rpc('get_public_profiles', {
          p_ids: missingLiveIds,
          p_search: null,
          p_limit: 50,
          p_offset: 0
        });
        const extraRows = Array.isArray(extraRes?.data) ? extraRes.data : [];
        const extras = [];
        extraRows.forEach((u) => {
          if (!u || !u.id || u.id === user.id || knownIds.has(u.id)) return;
          knownIds.add(u.id);
          const isDuo = isTruthishFlag(u.vip_duo);
          const isVip = isTruthishFlag(u.vip) || isDuo || isTruthishFlag(u.premium);
          extras.push({
            uid: u.id,
            displayName: u.display_name || 'Membro PK',
            username: u.username || '',
            photoURL: ffSafeUrl(u.photo_url) || getFallbackAvatar(u.display_name || 'PK'),
            border: ffSafeUrl(u.border_url),
            background: ffSafeUrl(u.background_url),
            vip: isVip,
            vipDuo: isDuo,
            bio: u.bio || 'Assistindo ótimos filmes no PK FILMES',
            moviesCount: Number(u.movies_count) || 0,
            level: Number(u.level) || 1
          });
        });
        fallbackHostProfiles.forEach((fp, uid) => {
          if (uid === user.id || knownIds.has(uid)) return;
          knownIds.add(uid);
          extras.push({
            uid,
            displayName: fp.display_name || 'Host PK',
            username: '',
            photoURL: ffSafeUrl(fp.photo_url) || getFallbackAvatar(fp.display_name || 'PK'),
            border: ffSafeUrl(fp.border_url),
            background: ffSafeUrl(fp.background_url),
            vip: false,
            vipDuo: false,
            bio: fp.bio || 'Assistindo ao vivo no PK Party',
            moviesCount: 0,
            level: 1
          });
        });
        if (extras.length > 0) {
          findFriendsUsers = [...extras, ...findFriendsUsers];
        }
      } catch (_) {}
    }

    findFriendsUsers.sort((a, b) => {
      const aLive = ffLiveRoomMap.has(a.uid) ? 1 : 0;
      const bLive = ffLiveRoomMap.has(b.uid) ? 1 : 0;
      if (aLive !== bLive) return bLive - aLive;
      const aVip = a.vip ? 1 : 0;
      const bVip = b.vip ? 1 : 0;
      return bVip - aVip;
    });

    renderFindFriendsRow();
  } catch (_) {}
}

async function loadFindFriendsSection(user, { preserveOrder = false, forceRefresh = false } = {}) {
  const row = document.getElementById('findFriendsRow');
  if (!row || !user?.id) return;

  try {
    if (!forceRefresh) {
      const cached = readCommunityCache(user.id);
      if (cached) {
        findFriendsUsers = cached.users;
        ffFriendIds = new Set(cached.friendIds || []);
        ffSentIds = new Set(cached.sentIds || []);
        ffIncomingIds = new Set(cached.incomingIds || []);
        await refreshLiveRoomStatusesOnly(user);
        const subEl = document.getElementById('findFriendsSubtitle');
        if (subEl) subEl.textContent = 'Crie ou entre em uma sala PK Party';
        return;
      }
    }

    const [allProfilesRes, vipRpcRes, fsRes, sentRes, pendingRes, lobbyRes, liveUsersRes] = await Promise.all([
      fetchCompactCommunityProfiles().catch(() => []),
      fetchDedicatedVipProfiles(),
      supabase.from('friendships').select('friend_id').eq('user_id', user.id),
      supabase.from('friend_requests').select('recipient_id').eq('sender_id', user.id).eq('status', 'pending'),
      getPendingFriendRequestsCached(user.id, { forceRefresh }),
      supabase.rpc('get_lobby_rooms').then((r) => r).catch(() => ({ data: [], error: null })),
      supabase.rpc('get_live_room_users').then((r) => r).catch(() => ({ data: [], error: null }))
    ]);

    ffFriendIds = new Set(((fsRes && fsRes.data) || []).map((r) => r.friend_id).filter(Boolean));
    ffSentIds = new Set(((sentRes && sentRes.data) || []).map((r) => r.recipient_id).filter(Boolean));
    ffIncomingIds = new Set(
      (Array.isArray(pendingRes && pendingRes.data) ? pendingRes.data : [])
        .map((r) => r.sender_id)
        .filter(Boolean)
    );

    const { nextLiveMap, fallbackHostProfiles } = buildLiveRoomStateFromResponses(lobbyRes, liveUsersRes);
    ffLiveRoomMap = nextLiveMap;

    const profileMap = new Map();
    const upsertProfile = (p) => {
      if (!p || !p.id) return;
      const prev = profileMap.get(p.id);
      if (!prev) {
        profileMap.set(p.id, { ...p });
        return;
      }
      const mergedVip =
        isTruthishFlag(prev.vip) ||
        isTruthishFlag(prev.vip_duo) ||
        isTruthishFlag(prev.premium) ||
        isTruthishFlag(p.vip) ||
        isTruthishFlag(p.vip_duo) ||
        isTruthishFlag(p.premium);
      profileMap.set(p.id, {
        ...prev,
        ...p,
        display_name: p.display_name || prev.display_name,
        username: p.username || prev.username,
        photo_url: p.photo_url || prev.photo_url,
        border_url: p.border_url || prev.border_url,
        background_url: p.background_url || prev.background_url,
        bio: p.bio || prev.bio,
        vip: mergedVip,
        vip_duo: Boolean(prev.vip_duo || p.vip_duo)
      });
    };

    allProfilesRes.forEach(upsertProfile);
    vipRpcRes.forEach(upsertProfile);
    fallbackHostProfiles.forEach((fp) => upsertProfile(fp));

    const missingLiveIds = Array.from(ffLiveRoomMap.keys()).filter(
      (uid) => uid !== user.id && !profileMap.has(uid)
    );

    if (missingLiveIds.length > 0) {
      try {
        const extraRes = await supabase.rpc('get_public_profiles', {
          p_ids: missingLiveIds,
          p_search: null,
          p_limit: 50,
          p_offset: 0
        });
        if (Array.isArray(extraRes?.data)) {
          extraRes.data.forEach(upsertProfile);
        }
      } catch (_) {}
    }

    const rawProfiles = Array.from(profileMap.values());
    await enrichMissingVipFlags(rawProfiles);

    const mappedUsers = rawProfiles
      .filter((u) => u && u.id && u.id !== user.id)
      .map((u) => {
        const isDuo = isTruthishFlag(u.vip_duo);
        const isVip = isTruthishFlag(u.vip) || isDuo || isTruthishFlag(u.premium);
        return {
          uid: u.id,
          displayName: u.display_name || 'Membro PK',
          username: u.username || '',
          photoURL: ffSafeUrl(u.photo_url) || getFallbackAvatar(u.display_name || 'PK'),
          border: ffSafeUrl(u.border_url),
          background: ffSafeUrl(u.background_url),
          vip: isVip,
          vipDuo: isDuo,
          bio: u.bio || 'Assistindo ótimos filmes no PK FILMES',
          moviesCount: Number(u.movies_count) || 0,
          level: Number(u.level) || 1
        };
      });

    if (preserveOrder && findFriendsUsers.length > 0) {
      const orderIndex = new Map(findFriendsUsers.map((u, idx) => [u.uid, idx]));
      mappedUsers.sort((a, b) => {
        const aLive = ffLiveRoomMap.has(a.uid) ? 1 : 0;
        const bLive = ffLiveRoomMap.has(b.uid) ? 1 : 0;
        if (aLive !== bLive) return bLive - aLive;
        const aVip = a.vip ? 1 : 0;
        const bVip = b.vip ? 1 : 0;
        if (aVip !== bVip) return bVip - aVip;
        const ia = orderIndex.has(a.uid) ? orderIndex.get(a.uid) : 99999;
        const ib = orderIndex.has(b.uid) ? orderIndex.get(b.uid) : 99999;
        return ia - ib;
      });
      findFriendsUsers = mappedUsers;
    } else {
      // Ao Vivo first, then randomized VIP spotlight members, then randomized community members
      const liveOnes = shuffleArray(mappedUsers.filter((u) => ffLiveRoomMap.has(u.uid)));
      const vipOnes = shuffleArray(mappedUsers.filter((u) => !ffLiveRoomMap.has(u.uid) && u.vip));
      const regularOnes = shuffleArray(mappedUsers.filter((u) => !ffLiveRoomMap.has(u.uid) && !u.vip));
      findFriendsUsers = [...liveOnes, ...vipOnes, ...regularOnes];
    }

    writeCommunityCache(user.id);

    const subEl = document.getElementById('findFriendsSubtitle');
    if (subEl) {
      subEl.textContent = 'Crie ou entre em uma sala PK Party';
    }
  } catch (err) {
    console.warn('Erro ao carregar seção Encontre amigos:', err);
    findFriendsUsers = [];
  }

  renderFindFriendsRow();
}

function updateFindFriendModalButton() {
  const btn = document.getElementById('pkFmActionBtn');
  if (!btn || !ffPreviewUser) return;
  const state = getFriendActionState(ffPreviewUser);
  btn.className = `pk-friend-action-btn ${state.cls}`;
  btn.disabled = state.disabled;
  btn.innerHTML = `<i class="fas ${state.icon}" aria-hidden="true"></i> <span>${ffEscapeHtml(state.label)}</span>`;
  btn.onclick = () => window.handleFindFriendCardAction(ffPreviewUser.uid);
}

window.handleFindFriendCardAction = async function (uid) {
  if (!currentUser) return;
  const user = findFriendsUsers.find((u) => u.uid === uid);
  if (!user) return;

  const state = getFriendActionState(user);
  if (state.type === 'join_live' && state.roomCode) {
    window.location.href = `pkparty.html?room=${encodeURIComponent(state.roomCode)}`;
    return;
  }
  if (state.type === 'watch_together') {
    if (typeof window.openWpModal === 'function') {
      window.openWpModal();
    } else {
      window.location.href = 'pkparty.html';
    }
    return;
  }
  if (state.type === 'sent') return;

  if (state.type === 'accept') {
    try {
      window.PKNotifications?.markSelfAccepted?.(uid);
      const { error } = await supabase.rpc('accept_friend_request', { p_sender_id: uid });
      if (error) throw error;
      ffIncomingIds.delete(uid);
      ffFriendIds.add(uid);
      invalidatePendingFriendRequestsCache(currentUser.id);
      writeCommunityCache(currentUser.id);
      renderFindFriendsRow();
      if (ffPreviewUser && ffPreviewUser.uid === uid) updateFindFriendModalButton();
      notifyUserSocialEvent(uid, 'friend_accepted');
      window.PKNotifications?.refresh?.({ force: true });
      showFindFriendToast(`Você e ${user.displayName} agora são amigos!`);
    } catch (err) {
      console.warn(err);
      showFindFriendToast('Não foi possível aceitar o pedido agora.');
    }
    return;
  }

  try {
    // 1. Check if already friends in DB
    const { data: existingFriendship } = await supabase
      .from('friendships')
      .select('id')
      .eq('user_id', currentUser.id)
      .eq('friend_id', uid)
      .maybeSingle();

    if (existingFriendship) {
      ffFriendIds.add(uid);
      ffSentIds.delete(uid);
      ffIncomingIds.delete(uid);
      writeCommunityCache(currentUser.id);
      renderFindFriendsRow();
      if (ffPreviewUser && ffPreviewUser.uid === uid) updateFindFriendModalButton();
      showFindFriendToast(`Você e ${user.displayName} já são amigos!`);
      return;
    }

    // 2. Check if the target already sent an incoming pending request -> accept it!
    const { data: incomingRow } = await supabase
      .from('friend_requests')
      .select('id, status')
      .eq('sender_id', uid)
      .eq('recipient_id', currentUser.id)
      .eq('status', 'pending')
      .maybeSingle();

    if (incomingRow) {
      window.PKNotifications?.markSelfAccepted?.(uid);
      const { error: accErr } = await supabase.rpc('accept_friend_request', { p_sender_id: uid });
      if (accErr) throw accErr;
      ffIncomingIds.delete(uid);
      ffFriendIds.add(uid);
      invalidatePendingFriendRequestsCache(currentUser.id);
      writeCommunityCache(currentUser.id);
      renderFindFriendsRow();
      if (ffPreviewUser && ffPreviewUser.uid === uid) updateFindFriendModalButton();
      notifyUserSocialEvent(uid, 'friend_accepted');
      window.PKNotifications?.refresh?.({ force: true });
      showFindFriendToast(`Você e ${user.displayName} agora são amigos!`);
      return;
    }

    // 3. Check if an outgoing row already exists (pending or stale non-pending).
    // Note: RLS only grants SELECT/INSERT/DELETE on friend_requests (no UPDATE), so upsert() fails!
    const { data: existingReq } = await supabase
      .from('friend_requests')
      .select('id, status')
      .eq('sender_id', currentUser.id)
      .eq('recipient_id', uid)
      .maybeSingle();

    if (existingReq) {
      if (existingReq.status === 'pending') {
        ffSentIds.add(uid);
        window.PKNotifications?.recordOutgoingRequest?.(uid);
        writeCommunityCache(currentUser.id);
        renderFindFriendsRow();
        if (ffPreviewUser && ffPreviewUser.uid === uid) updateFindFriendModalButton();
        showFindFriendToast(`Pedido de amizade para ${user.displayName} já foi enviado!`);
        return;
      }
      await supabase.from('friend_requests').delete().eq('id', existingReq.id);
    }

    const { error: insertErr } = await supabase
      .from('friend_requests')
      .insert({
        sender_id: currentUser.id,
        recipient_id: uid,
        status: 'pending'
      });

    if (insertErr) {
      if (insertErr.code === '23505') {
        ffSentIds.add(uid);
        window.PKNotifications?.recordOutgoingRequest?.(uid);
        writeCommunityCache(currentUser.id);
        renderFindFriendsRow();
        if (ffPreviewUser && ffPreviewUser.uid === uid) updateFindFriendModalButton();
        showFindFriendToast(`Pedido de amizade para ${user.displayName} já foi enviado!`);
        return;
      }
      throw insertErr;
    }

    ffSentIds.add(uid);
    window.PKNotifications?.recordOutgoingRequest?.(uid);
    writeCommunityCache(currentUser.id);
    renderFindFriendsRow();
    if (ffPreviewUser && ffPreviewUser.uid === uid) updateFindFriendModalButton();
    notifyUserSocialEvent(uid, 'friend_received');
    showFindFriendToast(`Pedido de amizade enviado para ${user.displayName}!`);
  } catch (err) {
    console.warn('Erro ao enviar pedido de amizade:', err);
    showFindFriendToast('Não foi possível enviar o pedido de amizade.');
  }
};

window.openFindFriendPreview = function (uid) {
  const user = findFriendsUsers.find((u) => u.uid === uid);
  const modal = document.getElementById('pkFriendPreviewModal');
  if (!user || !modal) return;

  ffPreviewUser = user;
  const modalCard = modal.querySelector('.pk-friend-modal-card');
  if (modalCard) {
    modalCard.classList.toggle('is-vip', Boolean(user.vip));
  }

  const liveRoom = ffLiveRoomMap.get(user.uid);
  const banner = document.getElementById('pkFmBanner');
  const coverUrl = liveRoom && liveRoom.media_cover ? liveRoom.media_cover : user.background;
  if (banner) {
    if (coverUrl) {
      banner.style.background = '';
      banner.style.backgroundImage = `url("${encodeURI(coverUrl)}")`;
      banner.style.backgroundSize = 'cover';
      banner.style.backgroundPosition = 'center';
    } else {
      banner.style.backgroundImage = 'none';
      banner.style.background = user.vip
        ? 'linear-gradient(135deg, rgba(245, 181, 10, 0.28) 0%, #141418 65%, rgba(229, 9, 20, 0.24) 100%)'
        : 'linear-gradient(135deg, rgba(229, 9, 20, 0.25) 0%, #141418 65%, rgba(106, 90, 205, 0.28) 100%)';
    }
  }

  const avatar = document.getElementById('pkFmAvatar');
  if (avatar) {
    avatar.src = user.photoURL;
    avatar.alt = user.displayName;
    avatar.onerror = () => {
      avatar.onerror = null;
      avatar.src = getFallbackAvatar(user.displayName);
    };
  }

  const border = document.getElementById('pkFmBorder');
  if (border) {
    if (user.border) {
      border.src = user.border;
      border.style.display = 'block';
    } else {
      border.style.display = 'none';
    }
  }

  const nameEl = document.getElementById('pkFmName');
  if (nameEl) {
    nameEl.innerHTML = user.vip
      ? `<i class="fas fa-crown" style="color:#f5b50a;margin-right:7px;" aria-hidden="true"></i>${ffEscapeHtml(user.displayName)}`
      : ffEscapeHtml(user.displayName);
  }

  const handleEl = document.getElementById('pkFmHandle');
  if (handleEl) {
    if (liveRoom) {
      const movieTitle = liveRoom.media_title || liveRoom.room_name || 'PK Party';
      handleEl.textContent = `Assistindo agora: ${movieTitle}`;
      handleEl.style.color = '#fca5a5';
    } else {
      handleEl.textContent = user.username ? `@${user.username}` : 'Membro da comunidade PK FILMES';
      handleEl.style.color = '#a1a1aa';
    }
  }

  const metaTop = document.getElementById('pkFmMetaTop');
  if (metaTop) {
    const parts = [];
    if (user.vip) {
      parts.push(`<span style="color:#fbbf24;font-weight:800;">${user.vipDuo ? 'VIP Duo' : 'Membro VIP'}</span>`);
    }
    parts.push(`Nível ${user.level}`);
    if (liveRoom && liveRoom.room_name) {
      parts.push(ffEscapeHtml(liveRoom.room_name));
    } else if (user.moviesCount > 0) {
      parts.push(`${user.moviesCount} filmes`);
    }
    metaTop.innerHTML = parts.join(' · ');
  }

  const bioEl = document.getElementById('pkFmBio');
  if (bioEl) bioEl.textContent = user.bio;

  updateFindFriendModalButton();
  modal.classList.add('open');
};

window.closeFindFriendPreview = function () {
  const modal = document.getElementById('pkFriendPreviewModal');
  if (modal) modal.classList.remove('open');
  ffPreviewUser = null;
};

function cleanupFindFriendsResources() {
  if (ffRealtimeChannel) {
    try {
      supabase.removeChannel(ffRealtimeChannel);
    } catch (_) {}
    ffRealtimeChannel = null;
  }
  if (ffLobbyPollTimer) {
    clearInterval(ffLobbyPollTimer);
    ffLobbyPollTimer = null;
  }
}

function bindUserSession(user) {
  currentUser = user || null;
  if (!user?.id) {
    cleanupFindFriendsResources();
    ffLoadedForUid = null;
    return;
  }

  if (ffLoadedForUid === user.id) return;
  ffLoadedForUid = user.id;
  loadFindFriendsSection(user, { preserveOrder: false, forceRefresh: false });

  if (ffLobbyPollTimer) clearInterval(ffLobbyPollTimer);
  ffLobbyPollTimer = setInterval(() => {
    if (currentUser?.id && document.visibilityState === 'visible') {
      refreshLiveRoomStatusesOnly(currentUser);
    }
  }, 45000);

  if (ffRealtimeChannel) {
    supabase.removeChannel(ffRealtimeChannel);
    ffRealtimeChannel = null;
  }
  const onSocialChange = () => {
    invalidateCommunityCache(user.id);
    invalidatePendingFriendRequestsCache(user.id);
    loadFindFriendsSection(user, { preserveOrder: true, forceRefresh: true });
    window.PKNotifications?.refresh?.({ force: true });
  };
  if (typeof window !== 'undefined' && !window.__pkFfSocialBound) {
    window.__pkFfSocialBound = true;
    window.addEventListener('pk:social-update', () => {
      if (currentUser?.id) {
        invalidateCommunityCache(currentUser.id);
        loadFindFriendsSection(currentUser, { preserveOrder: true, forceRefresh: true });
      }
    });
  }
  ffRealtimeChannel = supabase
    .channel(`find_friends_home_${user.id}`)
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'friend_requests', filter: `recipient_id=eq.${user.id}` },
      onSocialChange
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'friend_requests', filter: `sender_id=eq.${user.id}` },
      onSocialChange
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'friendships', filter: `user_id=eq.${user.id}` },
      onSocialChange
    )
    .subscribe();
}

async function initFindFriends() {
  const verified = window.__pkVerifiedAuthResult;
  if (verified?.authenticated && verified?.user) {
    bindUserSession(verified.user);
  } else if (window.__pkActiveAuthPromise) {
    try {
      const authRes = await window.__pkActiveAuthPromise;
      if (authRes?.authenticated && authRes?.user) {
        bindUserSession(authRes.user);
      }
    } catch (_) {}
  }

  if (!currentUser) {
    const sess = await recoverSupabaseSessionSafe();
    if (sess?.user) bindUserSession(sess.user);
  }

  supabase.auth.onAuthStateChange((_event, session) => {
    if (session?.user) {
      bindUserSession(session.user);
    }
  });
}

window.addEventListener('pagehide', cleanupFindFriendsResources);

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    window.closeFindFriendPreview();
  }
});

initFindFriends();

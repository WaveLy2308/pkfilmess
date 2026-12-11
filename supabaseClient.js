import { createClient } from '@supabase/supabase-js';
import { syncUserIptvFromAuthUser, purgeAllLocalIptvStorage } from './iptvConfig.js';

export const SUPABASE_URL =
  import.meta.env.VITE_SUPABASE_URL || 'https://dtqwnzdjugqsqwmfntfr.supabase.co';

export const SUPABASE_ANON_KEY =
  import.meta.env.VITE_SUPABASE_ANON_KEY || 'sb_publishable_pBlKyjThU1fzTsHw0MxI1w_bgSYBlE3';

export const DEFAULT_AVATAR =
  'https://urobotsy.com/storage/avatars/viloes-disney/c62fcfe1-a45b-48b5-9e1f-7e8ac6252c4f.png';

export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
    storageKey: 'pkfilmes_supabase_auth'
  },
  realtime: {
    params: {
      eventsPerSecond: 10
    }
  }
});

// Prevent uncaught crash if a caller accidentally adds postgres_changes on an already-subscribed channel instance
const _originalChannel = supabase.channel.bind(supabase);
supabase.channel = (name, opts) => {
  const ch = _originalChannel(name, opts);
  if (ch && !ch.__pkOnGuarded) {
    const _originalOn = ch.on.bind(ch);
    ch.on = (type, filter, callback) => {
      if (type === 'postgres_changes' && (ch.joinedOnce || ch.state === 'joined' || ch.state === 'joining')) {
        return ch;
      }
      return _originalOn(type, filter, callback);
    };
    ch.__pkOnGuarded = true;
  }
  return ch;
};

/**
 * Normalizes HTML <iframe src="..."> strings or raw media URLs before RPC submission.
 */
export function extractSrcIfIframe(rawInput) {
  const str = String(rawInput || '').trim();
  if (!str) return '';
  const match = str.match(/<iframe[^>]+src=["']([^"']+)["']/i);
  if (match && match[1]) return match[1].trim();
  return str;
}

/**
 * Normalizes direct or YouTube URLs into safe embed URLs matching player rules.
 */
export function formatEmbedUrl(url) {
  if (!url) return '';
  const clean = extractSrcIfIframe(url);
  if (clean.includes('youtube.com') || clean.includes('youtu.be')) {
    let videoId = '';
    if (clean.includes('youtu.be/')) {
      videoId = clean.split('youtu.be/')[1].split('?')[0].split('&')[0];
    } else if (clean.includes('youtube.com/embed/')) {
      videoId = clean.split('youtube.com/embed/')[1].split('?')[0].split('&')[0];
    } else if (clean.includes('youtube.com/watch')) {
      try {
        const urlObj = new URL(clean);
        videoId = urlObj.searchParams.get('v') || '';
      } catch (_) {
        const match = clean.match(/v=([a-zA-Z0-9_-]+)/);
        if (match) videoId = match[1];
      }
    } else {
      const match = clean.match(/(?:v=|\/embed\/|\/v\/|https?:\/\/youtu\.be\/)([a-zA-Z0-9_-]{11})/);
      if (match && match[1]) videoId = match[1];
    }

    if (videoId) {
      return `https://www.youtube.com/embed/${videoId}?autoplay=1&enablejsapi=1`;
    }
  }
  return clean;
}

/**
 * Formats a fallback avatar URL without leaking sensitive info.
 */
export function getFallbackAvatar(name = 'PK') {
  return `https://ui-avatars.com/api/?name=${encodeURIComponent(name || 'PK')}&background=6A5ACD&color=fff`;
}

export const SAFE_PROFILE_COLUMNS =
  'id, display_name, email, photo_url, bio, border_url, background_url, role, vip, premium, vip_duo, tickets, banned, movies_count, level, partner_uid, partner_name, shared_pet_id';

const OWN_PROFILE_CACHE_PREFIX = 'pk_own_profile_';
const OWN_PROFILE_CACHE_TTL_MS = 45 * 1000;
const ownProfileMemoryCache = new Map();
const ownProfileInFlight = new Map();

const PENDING_FR_CACHE_PREFIX = 'pk_pending_fr_';
const PENDING_FR_CACHE_TTL_MS = 45 * 1000;
const pendingFrMemoryCache = new Map();
const pendingFrInFlight = new Map();

function withTimeout(promise, ms, fallbackValue) {
  let timerId;
  return Promise.race([
    Promise.resolve(promise).finally(() => clearTimeout(timerId)),
    new Promise((resolve) => {
      timerId = setTimeout(() => resolve(fallbackValue), ms);
    })
  ]);
}

export function invalidateOwnProfileCache(userId = null) {
  try {
    if (userId) {
      const uid = String(userId);
      ownProfileMemoryCache.delete(uid);
      ownProfileInFlight.delete(uid);
      sessionStorage.removeItem(`${OWN_PROFILE_CACHE_PREFIX}${uid}`);
      return;
    }
    ownProfileMemoryCache.clear();
    ownProfileInFlight.clear();
    const toDelete = [];
    for (let i = 0; i < sessionStorage.length; i++) {
      const k = sessionStorage.key(i);
      if (k && k.startsWith(OWN_PROFILE_CACHE_PREFIX)) toDelete.push(k);
    }
    toDelete.forEach((k) => sessionStorage.removeItem(k));
  } catch (_) {}
}

export function writeOwnProfileCache(userId, profile) {
  if (!userId || !profile) return;
  const uid = String(userId);
  const entry = { ts: Date.now(), data: profile };
  ownProfileMemoryCache.set(uid, entry);
  try {
    sessionStorage.setItem(`${OWN_PROFILE_CACHE_PREFIX}${uid}`, JSON.stringify(entry));
  } catch (_) {}
}

function readOwnProfileCache(userId) {
  if (!userId) return null;
  const uid = String(userId);
  const mem = ownProfileMemoryCache.get(uid);
  if (mem && Date.now() - mem.ts < OWN_PROFILE_CACHE_TTL_MS && mem.data) {
    return mem.data;
  }
  try {
    const raw = sessionStorage.getItem(`${OWN_PROFILE_CACHE_PREFIX}${uid}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && parsed.data && Date.now() - Number(parsed.ts || 0) < OWN_PROFILE_CACHE_TTL_MS) {
      ownProfileMemoryCache.set(uid, parsed);
      return parsed.data;
    }
  } catch (_) {}
  return null;
}

export async function fetchOwnProfileSafe(
  userId,
  { forceRefresh = false, columns = SAFE_PROFILE_COLUMNS } = {}
) {
  if (!userId) return { data: null, error: null };
  const uid = String(userId);
  const isDefaultCols = columns === SAFE_PROFILE_COLUMNS;

  if (!forceRefresh && isDefaultCols) {
    const cached = readOwnProfileCache(uid);
    if (cached) {
      return { data: cached, error: null };
    }
  }

  const inflightKey = `${uid}:${columns}`;
  if (!forceRefresh && ownProfileInFlight.has(inflightKey)) {
    return await ownProfileInFlight.get(inflightKey);
  }

  const task = (async () => {
    try {
      let profileRes = await withTimeout(
        supabase.from('profiles').select(columns).eq('id', uid).maybeSingle(),
        4500,
        { data: null, error: new Error('profile_timeout') }
      );

      if (profileRes?.error) {
        await new Promise((r) => setTimeout(r, 180));
        profileRes = await withTimeout(
          supabase.from('profiles').select(columns).eq('id', uid).maybeSingle(),
          3500,
          { data: null, error: profileRes.error }
        );
      }

      if (profileRes?.data && !profileRes.error && isDefaultCols) {
        writeOwnProfileCache(uid, profileRes.data);
      }
      return profileRes || { data: null, error: null };
    } catch (err) {
      return { data: null, error: err };
    } finally {
      ownProfileInFlight.delete(inflightKey);
    }
  })();

  ownProfileInFlight.set(inflightKey, task);
  return await task;
}

export function invalidatePendingFriendRequestsCache(userId = null) {
  try {
    if (userId) {
      const uid = String(userId);
      pendingFrMemoryCache.delete(uid);
      pendingFrInFlight.delete(uid);
      sessionStorage.removeItem(`${PENDING_FR_CACHE_PREFIX}${uid}`);
      return;
    }
    pendingFrMemoryCache.clear();
    pendingFrInFlight.clear();
    const toDelete = [];
    for (let i = 0; i < sessionStorage.length; i++) {
      const k = sessionStorage.key(i);
      if (k && k.startsWith(PENDING_FR_CACHE_PREFIX)) toDelete.push(k);
    }
    toDelete.forEach((k) => sessionStorage.removeItem(k));
  } catch (_) {}
}

export async function getPendingFriendRequestsCached(userId, { forceRefresh = false } = {}) {
  const uid = String(userId || '').trim();
  if (!uid) return { data: [], error: null };

  if (!forceRefresh) {
    const mem = pendingFrMemoryCache.get(uid);
    if (mem && Date.now() - mem.ts < PENDING_FR_CACHE_TTL_MS && Array.isArray(mem.data)) {
      return { data: mem.data, error: null };
    }
    try {
      const raw = sessionStorage.getItem(`${PENDING_FR_CACHE_PREFIX}${uid}`);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.data) && Date.now() - Number(parsed.ts || 0) < PENDING_FR_CACHE_TTL_MS) {
          pendingFrMemoryCache.set(uid, parsed);
          return { data: parsed.data, error: null };
        }
      }
    } catch (_) {}

    if (pendingFrInFlight.has(uid)) {
      return await pendingFrInFlight.get(uid);
    }
  }

  const task = (async () => {
    try {
      const res = await withTimeout(
        supabase.rpc('get_pending_friend_requests'),
        4500,
        { data: [], error: null }
      );
      if (!res?.error && Array.isArray(res?.data)) {
        const entry = { ts: Date.now(), data: res.data };
        pendingFrMemoryCache.set(uid, entry);
        try {
          sessionStorage.setItem(`${PENDING_FR_CACHE_PREFIX}${uid}`, JSON.stringify(entry));
        } catch (_) {}
      }
      return res || { data: [], error: null };
    } catch (err) {
      return { data: [], error: err };
    } finally {
      pendingFrInFlight.delete(uid);
    }
  })();

  pendingFrInFlight.set(uid, task);
  return await task;
}

function readStoredSupabaseSession() {
  try {
    const raw = localStorage.getItem('pkfilmes_supabase_auth');
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    const sess = parsed && parsed.currentSession ? parsed.currentSession : parsed;
    if (!sess || typeof sess.access_token !== 'string' || !sess.user?.id) return null;
    return sess;
  } catch (_) {
    return null;
  }
}

function isTokenExpiringSoon(accessToken, skewMs = 15000) {
  try {
    const payloadB64 = String(accessToken || '').split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const payload = JSON.parse(atob(payloadB64));
    return Boolean(payload?.exp && payload.exp * 1000 < Date.now() + skewMs);
  } catch (_) {
    return false;
  }
}

/**
 * Safely recovers an active Supabase session from memory or persisted refresh_token,
 * deduplicating concurrent refreshSession() calls so rotating refresh tokens cannot collide.
 */
export async function recoverSupabaseSessionSafe({ forceRefresh = false } = {}) {
  try {
    if (!forceRefresh) {
      const currentRes = await withTimeout(
        supabase.auth.getSession(),
        4000,
        { data: { session: null }, error: new Error('getSession_timeout') }
      );
      const cur = currentRes?.data?.session || readStoredSupabaseSession();
      if (cur?.access_token && cur?.user?.id && !isTokenExpiringSoon(cur.access_token)) {
        return cur;
      }
    }

    if (typeof window !== 'undefined' && window.__pkRefreshSessionPromise) {
      return await window.__pkRefreshSessionPromise;
    }

    const refreshTask = (async () => {
      try {
        const recheck = await withTimeout(
          supabase.auth.getSession(),
          3500,
          { data: { session: null }, error: null }
        );
        const existing = recheck?.data?.session || readStoredSupabaseSession();
        if (!forceRefresh && existing?.access_token && existing?.user?.id && !isTokenExpiringSoon(existing.access_token)) {
          return existing;
        }

        const refreshToken = String(existing?.refresh_token || '').trim();
        if (!refreshToken) {
          return existing || null;
        }

        const refreshRes = await withTimeout(
          supabase.auth.refreshSession({ refresh_token: refreshToken }),
          6500,
          { data: { session: null }, error: new Error('refresh_timeout') }
        );
        if (!refreshRes?.error && refreshRes?.data?.session?.access_token && refreshRes?.data?.session?.user?.id) {
          return refreshRes.data.session;
        }

        const fallbackRes = await withTimeout(
          supabase.auth.getSession(),
          2500,
          { data: { session: null }, error: null }
        );
        return fallbackRes?.data?.session || existing || null;
      } catch (_) {
        return readStoredSupabaseSession();
      } finally {
        if (typeof window !== 'undefined') {
          window.__pkRefreshSessionPromise = null;
        }
      }
    })();

    if (typeof window !== 'undefined') {
      window.__pkRefreshSessionPromise = refreshTask;
    }

    return await refreshTask;
  } catch (_) {
    return readStoredSupabaseSession();
  }
}

/**
 * Updates header avatars and profile names across all pages using the active Supabase session.
 */
export function initGlobalAvatarSync({ onUserLoaded, waitForAuth } = {}) {
  function updateAvatarUI(name, photoURL) {
    const avatars = document.querySelectorAll('.mobile-profile-avatar');
    avatars.forEach((el) => {
      if (photoURL && photoURL.trim() && !photoURL.includes('ui-avatars.com')) {
        const initials = (name || 'PK').substring(0, 2).toUpperCase();
        const img = document.createElement('img');
        img.src = photoURL;
        img.alt = name || 'Perfil';
        img.style.width = '100%';
        img.style.height = '100%';
        img.style.objectFit = 'cover';
        img.onerror = () => {
          el.textContent = initials;
          el.style.background = '#e50914';
        };
        el.innerHTML = '';
        el.appendChild(img);
      } else {
        const initials = (name || 'PK').substring(0, 2).toUpperCase();
        el.innerHTML = '';
        el.textContent = initials;
        el.style.background = '#e50914';
      }
    });

    const rightName = document.getElementById('rightProfileName');
    if (rightName) {
      rightName.textContent = name && name !== 'PK' ? name : 'PK User';
    }
  }

  try {
    const cachedUser = localStorage.getItem('currentUserProfile');
    if (cachedUser) {
      const u = JSON.parse(cachedUser);
      updateAvatarUI(u.displayName || u.nome || 'PK', u.photoURL || u.photo);
    }
  } catch (_) {}

  let initialized = false;
  let lastLoadedUserId = undefined;
  let syncChain = Promise.resolve();

  async function syncFromSession(session, eventName, prefetchedProfile = null) {
    let activeSession = session;

    if (!activeSession?.user && eventName !== 'SIGNED_OUT') {
      const recovered = await recoverSupabaseSessionSafe();
      if (recovered?.user) {
        activeSession = recovered;
      }
    }

    const nextUid = activeSession?.user?.id || null;

    if (activeSession?.user) {
      syncUserIptvFromAuthUser(activeSession.user);
    }

    if (
      initialized &&
      (eventName === 'INITIAL_SESSION' || eventName === 'TOKEN_REFRESHED' || eventName === 'INIT' || eventName === 'VERIFIED') &&
      nextUid === lastLoadedUserId
    ) {
      return;
    }

    if (!activeSession?.user) {
      invalidateOwnProfileCache();
      invalidatePendingFriendRequestsCache();
      purgeAllLocalIptvStorage();
      localStorage.removeItem('currentUserProfile');
      updateAvatarUI('PK', null);
      initialized = true;
      lastLoadedUserId = null;
      if (onUserLoaded) await onUserLoaded(null, null);
      return;
    }

    const user = activeSession.user;
    syncUserIptvFromAuthUser(user);
    let name =
      user.user_metadata?.display_name ||
      user.user_metadata?.full_name ||
      (user.email ? user.email.split('@')[0] : 'Usuário PK');
    let photoURL = user.user_metadata?.avatar_url || user.user_metadata?.photo_url || '';
    let profile = prefetchedProfile && prefetchedProfile.id === user.id ? prefetchedProfile : null;

    if (!profile) {
      try {
        const profileRes = await fetchOwnProfileSafe(user.id, { forceRefresh: false });
        if (profileRes?.data) {
          profile = profileRes.data;
        }
      } catch (e) {
        console.warn('Erro ao buscar perfil no Supabase:', e);
      }
    }

    if (profile) {
      if (profile.display_name) name = profile.display_name;
      if (profile.photo_url) photoURL = profile.photo_url;
    }

    localStorage.setItem(
      'currentUserProfile',
      JSON.stringify({
        uid: user.id,
        id: user.id,
        displayName: name,
        username: profile?.username || '',
        photoURL: photoURL,
        background_url: profile?.background_url || '',
        email: user.email || null
      })
    );
    updateAvatarUI(name, photoURL);
    ensureGlobalSocialRealtime(user.id);
    if (typeof window !== 'undefined') {
      window.PKNotifications?.refresh?.({ force: true });
    }
    initialized = true;
    lastLoadedUserId = user.id;
    if (onUserLoaded) await onUserLoaded(user, profile);
  }

  function enqueueSync(session, eventName, prefetchedProfile = null) {
    syncChain = syncChain
      .then(() => syncFromSession(session, eventName, prefetchedProfile))
      .catch((err) => console.warn('Erro ao sincronizar sessão:', err));
  }

  // Defer by 1 microtask so pages calling initGlobalAvatarSync() immediately before
  // enforceProtectedAppPage() still share window.__pkActiveAuthPromise without double-fetching.
  const bootSyncPromise = Promise.resolve()
    .then(async () => {
      const verifiedImmediate = typeof window !== 'undefined' ? window.__pkVerifiedAuthResult : null;
      const pendingAuth =
        waitForAuth ||
        (typeof window !== 'undefined' ? window.__pkActiveAuthPromise : null) ||
        (verifiedImmediate?.authenticated ? Promise.resolve(verifiedImmediate) : null);

      if (pendingAuth) {
        const authRes = await pendingAuth;
        if (authRes?.authenticated && authRes?.user) {
          enqueueSync(authRes.session || { user: authRes.user }, 'VERIFIED', authRes.profile || null);
          return;
        }
      }

      const recovered = await recoverSupabaseSessionSafe();
      enqueueSync(recovered, 'INIT');
    })
    .catch(async () => {
      try {
        const recovered = await recoverSupabaseSessionSafe();
        enqueueSync(recovered, 'INIT');
      } catch (_) {
        enqueueSync(null, 'INIT');
      }
    });

  const { data: authListener } = supabase.auth.onAuthStateChange((event, session) => {
    if (event === 'INITIAL_SESSION') {
      if (!initialized) {
        bootSyncPromise.then(() => {
          if (!initialized) enqueueSync(session || null, 'INITIAL_SESSION');
        });
      }
      return;
    }
    if (event === 'SIGNED_OUT') {
      cleanupGlobalSocialRealtime();
      invalidateOwnProfileCache();
      invalidatePendingFriendRequestsCache();
      purgeAllLocalIptvStorage();
    }
    enqueueSync(session, event);
  });

  return () => {
    authListener?.subscription?.unsubscribe();
  };
}

const SLUG_UID_MAP_KEY = 'pk_profile_slug_uid_map';

export function slugifyProfileName(name) {
  return String(name || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function buildMemberProfileUrl(user) {
  if (!user) return '/perfil.html';
  const uid = String(user.uid || user.id || '').trim();
  const displayName = user.displayName || user.display_name || '';
  const username = user.username || '';
  const slug = slugifyProfileName(username || displayName || uid);
  try {
    if (slug && uid) {
      const rawMap = localStorage.getItem(SLUG_UID_MAP_KEY);
      const map = rawMap ? JSON.parse(rawMap) : {};
      const nextMap = map && typeof map === 'object' ? map : {};
      nextMap[slug] = uid;
      localStorage.setItem(SLUG_UID_MAP_KEY, JSON.stringify(nextMap));
    }
  } catch (_) {}
  return `/profile/${encodeURIComponent(slug || uid)}`;
}

let globalSocialChannel = null;
let globalSocialChannelUid = null;

function cleanupGlobalSocialRealtime() {
  if (globalSocialChannel) {
    try {
      supabase.removeChannel(globalSocialChannel);
    } catch (_) {}
    globalSocialChannel = null;
  }
  globalSocialChannelUid = null;
}

export function ensureGlobalSocialRealtime(userId) {
  const uid = String(userId || '').trim();
  if (!uid) {
    cleanupGlobalSocialRealtime();
    return;
  }
  if (globalSocialChannelUid === uid && globalSocialChannel) {
    return;
  }
  cleanupGlobalSocialRealtime();
  globalSocialChannelUid = uid;

  const triggerNotifRefresh = () => {
    invalidatePendingFriendRequestsCache(uid);
    if (typeof window !== 'undefined') {
      window.PKNotifications?.refresh?.({ force: true });
    }
  };

  globalSocialChannel = supabase
    .channel(`pk_social_inbox_${uid}`)
    .on(
      'postgres_changes',
      { event: 'INSERT', schema: 'public', table: 'friend_requests', filter: `recipient_id=eq.${uid}` },
      (payload) => {
        triggerNotifRefresh();
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('pk:social-update', { detail: { kind: 'friend_received_db', payload } }));
        }
      }
    )
    .on(
      'postgres_changes',
      { event: 'UPDATE', schema: 'public', table: 'friend_requests', filter: `sender_id=eq.${uid}` },
      (payload) => {
        triggerNotifRefresh();
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('pk:social-update', { detail: { kind: 'friend_request_updated_db', payload } }));
        }
      }
    )
    .on(
      'postgres_changes',
      { event: 'INSERT', schema: 'public', table: 'friendships', filter: `user_id=eq.${uid}` },
      (payload) => {
        triggerNotifRefresh();
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('pk:social-update', { detail: { kind: 'friendship_created_db', payload } }));
        }
      }
    )
    .on(
      'postgres_changes',
      { event: 'INSERT', schema: 'public', table: 'party_room_invites', filter: `recipient_id=eq.${uid}` },
      (payload) => {
        if (payload?.new && typeof window !== 'undefined') {
          window.PKNotifications?.pushLivePartyInvite?.(payload.new);
        }
        triggerNotifRefresh();
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('pk:social-update', { detail: { kind: 'party_invite_db', payload } }));
        }
      }
    )
    .on('broadcast', { event: 'social_notif' }, ({ payload }) => {
      if (payload && typeof window !== 'undefined') {
        if (payload.kind === 'party_invite' && payload.invite) {
          window.PKNotifications?.pushLivePartyInvite?.(payload.invite);
        } else {
          window.PKNotifications?.pushLiveSocialEvent?.(payload.kind, payload.actor);
        }
        window.PKNotifications?.refresh?.({ force: true });
        window.dispatchEvent(new CustomEvent('pk:social-update', { detail: payload }));
      }
    })
    .subscribe();
}

export async function notifyUserSocialEvent(targetUid, kind, actorOverride = null, extraPayload = null) {
  const cleanTarget = String(targetUid || '').trim();
  if (!cleanTarget) return;

  let actor = actorOverride;
  if (!actor || !actor.id) {
    try {
      const raw = localStorage.getItem('currentUserProfile');
      const parsed = raw ? JSON.parse(raw) : null;
      if (parsed && (parsed.uid || parsed.id)) {
        actor = {
          id: String(parsed.uid || parsed.id),
          displayName: parsed.displayName || 'Membro PK',
          username: parsed.username || '',
          photoURL: parsed.photoURL || ''
        };
      }
    } catch (_) {}
  }
  if (!actor || !actor.id) return;

  try {
    const ch = supabase.channel(`pk_social_inbox_${cleanTarget}`);
    await new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      const timer = setTimeout(done, 1500);
      ch.subscribe((status) => {
        if (status === 'SUBSCRIBED') {
          clearTimeout(timer);
          done();
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          clearTimeout(timer);
          done();
        }
      });
    });
    await ch.send({
      type: 'broadcast',
      event: 'social_notif',
      payload: {
        kind,
        actor,
        ...(extraPayload && typeof extraPayload === 'object' ? extraPayload : {})
      }
    });
    setTimeout(() => {
      try {
        supabase.removeChannel(ch);
      } catch (_) {}
    }, 300);
  } catch (_) {}
}

if (typeof window !== 'undefined') {
  window.__pkNotifySocialEvent = notifyUserSocialEvent;
}


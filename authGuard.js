import {
  supabase,
  recoverSupabaseSessionSafe,
  SAFE_PROFILE_COLUMNS,
  fetchOwnProfileSafe,
  invalidateOwnProfileCache,
  invalidatePendingFriendRequestsCache
} from './supabaseClient.js';
import { purgeAllLocalIptvStorage, syncUserIptvFromAuthUser } from './iptvConfig.js';

const AUTH_STORAGE_KEY = 'pkfilmes_supabase_auth';
const PROFILE_GATE_KEY = 'pk_profile_gate_done';
const PROFILE_GATE_UID_KEY = 'pk_profile_gate_uid';
const PROFILE_GATE_SEEN_UID_KEY = 'pk_profile_gate_seen_uid';
const VERIFIED_UID_KEY = 'pk_verified_uid';
const VERIFIED_TOKEN_KEY = 'pk_verified_token';
const VERIFIED_AT_KEY = 'pk_verified_at';
const SOFT_VERIFY_TTL_MS = 25000;
const JWT_REGEX = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
let inFlightStrictVerifyPromise = null;

const ALLOWED_RETURN_PAGES = new Set([
  'index.html',
  'catalogo.html',
  'detalhes.html',
  'pesquisar.html',
  'infantil.html',
  'vip.html',
  'perfil.html',
  'pkparty.html',
  'player.html',
  'amigos.html'
]);

const CLEAN_URL_MAP = {
  '': 'index.html',
  'index': 'index.html',
  'catalogo': 'catalogo.html',
  'detalhes': 'detalhes.html',
  'pesquisar': 'pesquisar.html',
  'search': 'pesquisar.html',
  'infantil': 'infantil.html',
  'vip': 'vip.html',
  'perfil': 'perfil.html',
  'pkparty': 'pkparty.html',
  'player': 'player.html',
  'amigos': 'amigos.html',
  'tv': 'tv.html',
  'voice': 'voice.html',
  'onboarding': 'onboarding.html',
  'rave': 'rave.html',
  'admin': 'admin.html',
  'login': 'login.html',
  'sitegrazy': 'sitegrazy.html'
};

const PROFILE_SLUG_PATH_RE = /^\/profile\/([^/]+)\/?$/i;
const STATIC_ASSET_EXT_RE = /\.(?:js|mjs|cjs|css|scss|map|png|jpe?g|gif|webp|avif|svg|ico|json|woff2?|ttf|eot|html?)$/i;

function isProfileSlugPathname(pathname) {
  const clean = String(pathname || '').trim();
  const match = PROFILE_SLUG_PATH_RE.exec(clean);
  if (!match) return false;
  return !STATIC_ASSET_EXT_RE.test(match[1]);
}

function extractPageSegment(pathname) {
  const parts = String(pathname || '').split('/').filter(Boolean);
  return parts.length ? parts[parts.length - 1] : '';
}

function normalizePageFilename(rawSegment) {
  const seg = String(rawSegment || '').trim().toLowerCase();
  if (!seg) return 'index.html';
  if (CLEAN_URL_MAP[seg]) return CLEAN_URL_MAP[seg];
  return seg;
}

export function sanitizeNextPath(rawNext, fallback = 'index.html') {
  if (!rawNext || typeof rawNext !== 'string') return fallback;
  const trimmed = rawNext.trim();
  if (!trimmed || trimmed.startsWith('//') || trimmed.includes('\\')) return fallback;
  if (/^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(trimmed)) return fallback;

  try {
    const parsed = new URL(trimmed, window.location.origin);
    if (parsed.origin !== window.location.origin) return fallback;
    if (isProfileSlugPathname(parsed.pathname)) {
      return `${parsed.pathname}${parsed.search}${parsed.hash}`;
    }
    const rawSeg = extractPageSegment(parsed.pathname);
    const page = normalizePageFilename(rawSeg);
    if (!ALLOWED_RETURN_PAGES.has(page)) return fallback;
    return `${page}${parsed.search}${parsed.hash}`;
  } catch (_) {
    return fallback;
  }
}

export function getCurrentSafeNextPath() {
  try {
    if (isProfileSlugPathname(window.location.pathname)) {
      return `${window.location.pathname}${window.location.search || ''}${window.location.hash || ''}`;
    }
    const rawSeg = extractPageSegment(window.location.pathname);
    const page = normalizePageFilename(rawSeg);
    if (!ALLOWED_RETURN_PAGES.has(page)) return 'index.html';
    return `${page}${window.location.search || ''}${window.location.hash || ''}`;
  } catch (_) {
    return 'index.html';
  }
}

export function hasInternalAppReferrer() {
  try {
    if (!document.referrer) return false;
    const refUrl = new URL(document.referrer);
    if (refUrl.origin !== window.location.origin) return false;
    if (isProfileSlugPathname(refUrl.pathname)) return true;
    const rawSeg = extractPageSegment(refUrl.pathname);
    const refPage = normalizePageFilename(rawSeg);
    if (refPage === 'login.html' || refPage === 'login' || refPage === 'onboarding.html') {
      return false;
    }
    return ALLOWED_RETURN_PAGES.has(refPage) || refPage === 'sitegrazy.html';
  } catch (_) {
    return false;
  }
}

export function hasPassedProfileGate(userId) {
  try {
    if (!userId) return false;
    const seenUid = localStorage.getItem(PROFILE_GATE_SEEN_UID_KEY);
    if (seenUid === String(userId)) return true;
    const sessionDone = sessionStorage.getItem(PROFILE_GATE_KEY);
    const sessionUid = sessionStorage.getItem(PROFILE_GATE_UID_KEY);
    return sessionDone === '1' && (!sessionUid || sessionUid === String(userId));
  } catch (_) {
    return false;
  }
}

export function markProfileGatePassed(userId) {
  try {
    if (!userId) return;
    const uidStr = String(userId);
    localStorage.setItem(PROFILE_GATE_SEEN_UID_KEY, uidStr);
    sessionStorage.setItem(PROFILE_GATE_KEY, '1');
    sessionStorage.setItem(PROFILE_GATE_UID_KEY, uidStr);
  } catch (_) {}
}

export function clearProfileGatePassed() {
  try {
    localStorage.removeItem(PROFILE_GATE_SEEN_UID_KEY);
    sessionStorage.removeItem(PROFILE_GATE_KEY);
    sessionStorage.removeItem(PROFILE_GATE_UID_KEY);
    sessionStorage.removeItem(VERIFIED_UID_KEY);
    sessionStorage.removeItem(VERIFIED_TOKEN_KEY);
    sessionStorage.removeItem(VERIFIED_AT_KEY);
  } catch (_) {}
}

export function purgeLocalAuthState() {
  try {
    invalidateOwnProfileCache();
    invalidatePendingFriendRequestsCache();
    purgeAllLocalIptvStorage();
    localStorage.removeItem(AUTH_STORAGE_KEY);
    localStorage.removeItem('currentUserProfile');
    localStorage.removeItem('pk_device_onboarded');
    localStorage.removeItem(PROFILE_GATE_SEEN_UID_KEY);
    sessionStorage.removeItem(PROFILE_GATE_KEY);
    sessionStorage.removeItem(PROFILE_GATE_UID_KEY);
    sessionStorage.removeItem(VERIFIED_UID_KEY);
    sessionStorage.removeItem(VERIFIED_TOKEN_KEY);
    sessionStorage.removeItem(VERIFIED_AT_KEY);
  } catch (_) {}
}

export function buildLoginRedirectUrl({ view = '', reason = '', next = '' } = {}) {
  const params = new URLSearchParams();
  if (view) params.set('view', view);
  if (reason === 'banned') params.set('error', 'banned');
  const safeNext = sanitizeNextPath(next, '');
  if (safeNext && safeNext !== 'index.html') {
    params.set('next', safeNext);
  }
  const qs = params.toString();
  return qs ? `/login.html?${qs}` : '/login.html';
}

export async function forceSignOutAndRedirect(reason = '', nextPath = '') {
  try {
    await supabase.auth.signOut({ scope: 'local' });
  } catch (_) {}
  purgeLocalAuthState();
  try {
    document.documentElement.classList.add('pk-auth-locked');
    if (document.body) {
      document.body.innerHTML = '';
    }
  } catch (_) {}
  window.location.replace(buildLoginRedirectUrl({ reason, next: nextPath }));
}

function withTimeout(promise, ms, fallbackValue) {
  let timerId;
  return Promise.race([
    Promise.resolve(promise).finally(() => clearTimeout(timerId)),
    new Promise((resolve) => {
      timerId = setTimeout(() => resolve(fallbackValue), ms);
    })
  ]);
}

function isJwtStructurallyValidAndUnexpired(accessToken) {
  try {
    const parts = String(accessToken || '').trim().split('.');
    if (parts.length !== 3) return false;
    const payloadB64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const payload = JSON.parse(atob(payloadB64));
    if (!payload?.exp) return false;
    return payload.exp * 1000 > Date.now() + 15000;
  } catch (_) {
    return false;
  }
}

export async function verifyStrictSupabaseAuth({ forceRefresh = false } = {}) {
  if (!forceRefresh && inFlightStrictVerifyPromise) {
    return await inFlightStrictVerifyPromise;
  }

  const runVerification = async () => {
    try {
      let session = await withTimeout(recoverSupabaseSessionSafe(), 7000, null);

      if (!session || !session.access_token || !session.user?.id) {
        return { authenticated: false, reason: 'no_session' };
      }

      const tokenStr = String(session.access_token).trim();
      if (!JWT_REGEX.test(tokenStr)) {
        return { authenticated: false, reason: 'malformed_token' };
      }

      // Fast tab-local soft verification ONLY for rapid internal page hops (< 25s)
      // when session token suffix, user ID, unexpired JWT exp, and non-banned cached profile all align.
      if (!forceRefresh && isJwtStructurallyValidAndUnexpired(tokenStr)) {
        try {
          const verifiedUid = sessionStorage.getItem(VERIFIED_UID_KEY);
          const verifiedTok = sessionStorage.getItem(VERIFIED_TOKEN_KEY);
          const verifiedAt = Number(sessionStorage.getItem(VERIFIED_AT_KEY) || 0);
          if (
            verifiedUid &&
            verifiedUid === String(session.user.id) &&
            verifiedTok === tokenStr.slice(-24) &&
            Date.now() - verifiedAt < SOFT_VERIFY_TTL_MS
          ) {
            const softProfileRes = await fetchOwnProfileSafe(verifiedUid, {
              forceRefresh: false,
              columns: SAFE_PROFILE_COLUMNS
            });
            if (!softProfileRes?.error && softProfileRes?.data) {
              if (softProfileRes.data.banned === true) {
                return { authenticated: false, reason: 'banned' };
              }
              const softResult = {
                authenticated: true,
                user: session.user,
                session,
                profile: softProfileRes.data
              };
              try {
                syncUserIptvFromAuthUser(session.user);
                window.__pkVerifiedAuthResult = softResult;
              } catch (_) {}
              return softResult;
            }
          }
        } catch (_) {}
      }

      // Authoritative server-side verification with Supabase Auth (/auth/v1/user)
      let { data: userData, error: userErr } = await withTimeout(
        supabase.auth.getUser(session.access_token),
        6000,
        { data: null, error: new Error('getUser_timeout') }
      );
      if ((userErr || !userData?.user?.id) && session.refresh_token) {
        const refreshedSession = await withTimeout(recoverSupabaseSessionSafe({ forceRefresh: true }), 7000, null);
        if (refreshedSession?.access_token && refreshedSession?.user?.id) {
          session = refreshedSession;
          const retry = await withTimeout(
            supabase.auth.getUser(session.access_token),
            6000,
            { data: null, error: new Error('getUser_retry_timeout') }
          );
          userData = retry.data;
          userErr = retry.error;
        }
      }

      if (userErr || !userData?.user?.id || userData.user.id !== session.user.id) {
        return { authenticated: false, reason: 'invalid_session' };
      }

      // Verify user is not banned and load full safe profile in a single DB query
      const profileRes = await fetchOwnProfileSafe(userData.user.id, {
        forceRefresh: true,
        columns: SAFE_PROFILE_COLUMNS
      });
      const profile = profileRes?.data || null;
      const profileErr = profileRes?.error || null;

      if (profileErr) {
        return { authenticated: false, reason: 'profile_check_failed' };
      }

      if (profile?.banned === true) {
        return { authenticated: false, reason: 'banned' };
      }

      // Sync verified tab state and one-time profile gate status
      try {
        const verifiedUid = String(userData.user.id);
        sessionStorage.setItem(VERIFIED_UID_KEY, verifiedUid);
        sessionStorage.setItem(VERIFIED_TOKEN_KEY, String(session.access_token).trim().slice(-24));
        sessionStorage.setItem(VERIFIED_AT_KEY, String(Date.now()));

        const storedSessionUid = sessionStorage.getItem(PROFILE_GATE_UID_KEY);
        if (storedSessionUid && storedSessionUid !== verifiedUid) {
          sessionStorage.removeItem(PROFILE_GATE_KEY);
          sessionStorage.removeItem(PROFILE_GATE_UID_KEY);
        }
        if (hasPassedProfileGate(verifiedUid)) {
          markProfileGatePassed(verifiedUid);
        }
      } catch (_) {}

      const result = {
        authenticated: true,
        user: userData.user,
        session,
        profile: profile || null
      };
      try {
        syncUserIptvFromAuthUser(userData.user);
        window.__pkVerifiedAuthResult = result;
      } catch (_) {}
      return result;
    } catch (_) {
      return { authenticated: false, reason: 'verification_error' };
    }
  };

  if (forceRefresh) {
    return await runVerification();
  }

  inFlightStrictVerifyPromise = runVerification().finally(() => {
    inFlightStrictVerifyPromise = null;
  });
  return await inFlightStrictVerifyPromise;
}

/**
 * Continuously guards an already-unlocked page against cross-tab signout,
 * token tampering in localStorage, session revocation, or account bans.
 */
export function watchStrictAuthState({ onRevoked }) {
  let active = true;
  let lastCheckAt = Date.now();
  let checking = false;

  const triggerRevoke = (reason) => {
    if (!active) return;
    active = false;
    cleanup();
    if (typeof onRevoked === 'function') {
      onRevoked(reason);
    } else {
      forceSignOutAndRedirect(reason);
    }
  };

  const reverify = async () => {
    if (!active || checking) return;
    checking = true;
    try {
      const res = await verifyStrictSupabaseAuth({ forceRefresh: true });
      lastCheckAt = Date.now();
      if (!res.authenticated) {
        triggerRevoke(res.reason);
      }
    } finally {
      checking = false;
    }
  };

  const { data: authListener } = supabase.auth.onAuthStateChange((event, session) => {
    if (!active) return;
    if (event === 'SIGNED_OUT' || !session?.access_token || !session?.user?.id) {
      triggerRevoke('signed_out');
    }
  });

  const handleStorage = (evt) => {
    if (!active) return;
    if (evt.key === AUTH_STORAGE_KEY || evt.key === null) {
      reverify();
    }
  };

  const handleVisibility = () => {
    if (!active) return;
    if (document.visibilityState === 'visible' && Date.now() - lastCheckAt > 60000) {
      reverify();
    }
  };

  const handlePageShow = (evt) => {
    if (!active) return;
    if (evt.persisted) {
      reverify();
    }
  };

  window.addEventListener('storage', handleStorage);
  window.addEventListener('pageshow', handlePageShow);
  document.addEventListener('visibilitychange', handleVisibility);
  const intervalId = window.setInterval(() => {
    if (document.visibilityState === 'visible') {
      reverify();
    }
  }, 240000);

  function cleanup() {
    authListener?.subscription?.unsubscribe();
    window.removeEventListener('storage', handleStorage);
    window.removeEventListener('pageshow', handlePageShow);
    document.removeEventListener('visibilitychange', handleVisibility);
    window.clearInterval(intervalId);
  }

  return cleanup;
}

/**
 * Reusable strict guard for secondary protected pages (catalogo, detalhes, pesquisar, etc.).
 * Enforces server-verified authentication, opens profile gate once on fresh site entry,
 * and unlocks seamlessly during internal navigation.
 */
export function enforceProtectedAppPage() {
  if (typeof window !== 'undefined' && window.__pkActiveAuthPromise) {
    return window.__pkActiveAuthPromise;
  }

  const promise = (async () => {
    const gateControl = typeof window.__pkClaimGateControl === 'function' ? window.__pkClaimGateControl() : null;
    const currentNext = getCurrentSafeNextPath();

    try {
      const authResult = await withTimeout(
        verifyStrictSupabaseAuth(),
        14000,
        { authenticated: false, reason: 'verification_timeout' }
      );
      if (!authResult.authenticated) {
        const target = buildLoginRedirectUrl({ reason: authResult.reason, next: currentNext });
        if (gateControl) {
          purgeLocalAuthState();
          await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
          gateControl.lockAndRedirect(target);
        } else {
          await forceSignOutAndRedirect(authResult.reason, currentNext);
        }
        return null;
      }

      const passedGate = hasPassedProfileGate(authResult.user.id);
      if (!passedGate) {
        const target = buildLoginRedirectUrl({ view: 'profiles', next: currentNext });
        if (gateControl) {
          gateControl.lockAndRedirect(target);
        } else {
          try { if (document.body) document.body.innerHTML = ''; } catch (_) {}
          window.location.replace(target);
        }
        return null;
      }

      if (gateControl) {
        gateControl.unlock();
      } else {
        document.documentElement.classList.remove('pk-auth-locked');
        const overlay = document.getElementById('pkAuthGateOverlay');
        if (overlay) overlay.remove();
      }

      watchStrictAuthState({
        onRevoked: async (reason) => {
          await forceSignOutAndRedirect(reason, currentNext);
        }
      });

      return authResult;
    } catch (_) {
      const target = buildLoginRedirectUrl({ reason: 'verification_error', next: currentNext });
      if (gateControl) {
        gateControl.lockAndRedirect(target);
      } else {
        await forceSignOutAndRedirect('verification_error', currentNext);
      }
      return null;
    }
  })();

  if (typeof window !== 'undefined') {
    window.__pkActiveAuthPromise = promise;
  }
  return promise;
}

export function showAmigosComingSoonModal() {}



/**
 * Shared IPTV profile & catalog filtering utilities for client modules.
 * Credentials are stored strictly per authenticated Supabase user (user_metadata + user-scoped localStorage)
 * and are never persisted in public caches, shared Watch Party room state, or codebase defaults.
 */

export const AUTH_STORAGE_KEY = 'pkfilmes_supabase_auth';
export const USER_IPTV_STORAGE_PREFIX = 'pk_user_iptv_config_';
export const ADMIN_IPTV_STORAGE_PREFIX = 'pk_admin_iptv_config_';
export const VIP_STATUS_STORAGE_PREFIX = 'pk_vip_status_';
export const IPTV_USER_PLACEHOLDER = '__PK_IPTV_USER__';
export const IPTV_PASS_PLACEHOLDER = '__PK_IPTV_PASS__';

const NON_IPTV_MEDIA_HOSTS = new Set([
  'awnagk.gviudclrb.com',
  'fcoidok.cisantkdh.com',
  'redetoons.fun',
  'redetoons.cards',
  'hugh.cdn.rumble.cloud',
  '1a-1791.com',
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'youtu.be'
]);

const XTREAM_PATH_RE = /^(https?:\/\/[^/?#]+)\/(movie|series|live)\/([^/?#]+)\/([^/?#]+)(\/.*)?$/i;
const ROOT_XTREAM_PATH_RE = /^(https?:\/\/[^/?#]+)\/([^/?#]+)\/([^/?#]+)\/(\d+(?:\.[a-z0-9]{2,5})?(?:[?#].*)?)$/i;
const IPTV_KNOWN_HOST_RE = /(?:^|\.)(?:imugosi|egecalu)\.[a-z0-9.-]+$/i;
const STREAM_URL_KEYS = ['player', 'url', 'embed_url', 'embed', 'link', 'video', 'stream', 'stream_url'];

function sanitizeCredentialPart(raw) {
  const s = String(raw ?? '').trim();
  if (!s || s.length > 128) return '';
  if (/[\s/\\@?#\x00-\x1f\x7f]/.test(s)) return '';
  return s;
}

export function normalizeIptvHost(rawHost) {
  const s = String(rawHost ?? '').trim();
  if (!s) return '';
  const withScheme = /^https?:\/\//i.test(s) ? s : `http://${s}`;
  try {
    const parsed = new URL(withScheme);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password) return null;
    const host = parsed.hostname.toLowerCase();
    if (!host || host === 'localhost' || host === '0.0.0.0' || host === '::1' || host === '[::1]') {
      return null;
    }
    if (/^(?:127\.|10\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(host)) {
      return null;
    }
    return parsed.origin;
  } catch (_) {
    return null;
  }
}

export function validateIptvCredentials({ username, password, host = '', autoApply = true } = {}) {
  const cleanUser = sanitizeCredentialPart(username);
  if (!cleanUser) {
    return {
      valid: false,
      error: 'Informe um usuário IPTV válido (sem espaços, barras ou caracteres especiais).'
    };
  }
  const cleanPass = sanitizeCredentialPart(password);
  if (!cleanPass) {
    return {
      valid: false,
      error: 'Informe uma senha IPTV válida (sem espaços, barras ou caracteres especiais).'
    };
  }
  const normalizedHost = normalizeIptvHost(host);
  if (normalizedHost === null) {
    return {
      valid: false,
      error: 'Host IPTV inválido. Use um endereço http:// ou https:// público válido ou deixe em branco.'
    };
  }
  return {
    valid: true,
    config: {
      username: cleanUser,
      password: cleanPass,
      host: normalizedHost,
      autoApply: autoApply !== false,
      updatedAt: Date.now()
    }
  };
}

export function normalizeStoredIptvConfig(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const check = validateIptvCredentials({
    username: raw.username,
    password: raw.password,
    host: raw.host || '',
    autoApply: raw.autoApply !== false
  });
  if (!check.valid) return null;
  return {
    ...check.config,
    updatedAt: Number(raw.updatedAt || Date.now())
  };
}

export function hasValidIptvConfig(cfg) {
  return Boolean(normalizeStoredIptvConfig(cfg));
}

export function isIptvStreamUrl(rawUrl) {
  if (!rawUrl) return false;
  let s = String(rawUrl).trim();
  if (!s) return false;
  const iframeMatch = s.match(/<iframe[^>]+src=["']([^"']+)["']/i);
  if (iframeMatch && iframeMatch[1]) s = iframeMatch[1].trim();

  if (s.includes(IPTV_USER_PLACEHOLDER) || s.includes(IPTV_PASS_PLACEHOLDER)) {
    return true;
  }
  if (/\/(?:movie|series|live)\/[^/?#]+\/[^/?#]+(?:\/|$)/i.test(s)) {
    return true;
  }
  if (/\.ts(?:[?#]|$)/i.test(s)) {
    return true;
  }
  try {
    const parsed = new URL(s);
    const host = parsed.hostname.toLowerCase();
    if (NON_IPTV_MEDIA_HOSTS.has(host)) return false;
    if (IPTV_KNOWN_HOST_RE.test(host)) return true;
    if (/^\/\d+\/\d+\/\d+(?:\.[a-z0-9]+)?$/i.test(parsed.pathname)) return true;
  } catch (_) {}
  return false;
}

export function isIptvCatalogItem(item) {
  if (!item || typeof item !== 'object') return false;
  const idStr = String(item.id || '').trim().toLowerCase();
  if (idStr.startsWith('iptv-')) return true;

  for (let i = 0; i < STREAM_URL_KEYS.length; i++) {
    const raw = item[STREAM_URL_KEYS[i]];
    const candidate = raw && typeof raw === 'object' ? (raw.url || raw.embed_url || raw.player || raw.link || '') : raw;
    if (isIptvStreamUrl(candidate)) return true;
  }

  if (Array.isArray(item.temporadas)) {
    for (const season of item.temporadas) {
      if (Array.isArray(season?.episodios)) {
        for (const ep of season.episodios) {
          if (isIptvCatalogItem(ep)) return true;
        }
      }
    }
  }
  if (Array.isArray(item.episodios)) {
    for (const ep of item.episodios) {
      if (isIptvCatalogItem(ep)) return true;
    }
  }
  return false;
}

export function applyIptvCredentialsToUrl(rawUrl, config, options = {}) {
  const str = String(rawUrl || '').trim();
  if (!str) return '';
  const cfg = normalizeStoredIptvConfig(config);
  if (!cfg) return str;

  const targetUser = encodeURIComponent(cfg.username);
  const targetPass = encodeURIComponent(cfg.password);

  const xtMatch = str.match(XTREAM_PATH_RE);
  if (xtMatch) {
    const origin = cfg.host || xtMatch[1];
    const type = xtMatch[2].toLowerCase();
    const tail = xtMatch[5] || '';
    return `${origin}/${type}/${targetUser}/${targetPass}${tail}`;
  }

  const rootMatch = str.match(ROOT_XTREAM_PATH_RE);
  if (rootMatch && (options.forceRootXtream || isIptvStreamUrl(str))) {
    const origin = cfg.host || rootMatch[1];
    return `${origin}/${targetUser}/${targetPass}/${rootMatch[4]}`;
  }

  return str;
}

export function redactIptvCredentialsInUrl(rawUrl) {
  const str = String(rawUrl || '').trim();
  if (!str) return '';
  const xtMatch = str.match(XTREAM_PATH_RE);
  if (xtMatch) {
    return `${xtMatch[1]}/${xtMatch[2].toLowerCase()}/${IPTV_USER_PLACEHOLDER}/${IPTV_PASS_PLACEHOLDER}${xtMatch[5] || ''}`;
  }
  const rootMatch = str.match(ROOT_XTREAM_PATH_RE);
  if (rootMatch && isIptvStreamUrl(str)) {
    return `${rootMatch[1]}/${IPTV_USER_PLACEHOLDER}/${IPTV_PASS_PLACEHOLDER}/${rootMatch[4]}`;
  }
  return str;
}

export function rewriteCatalogItemForIptv(item, config) {
  if (!item || typeof item !== 'object') return item;
  const cfg = normalizeStoredIptvConfig(config);
  if (!cfg || !isIptvCatalogItem(item)) return item;

  const clone = { ...item };
  for (let i = 0; i < STREAM_URL_KEYS.length; i++) {
    const key = STREAM_URL_KEYS[i];
    const val = clone[key];
    if (typeof val === 'string' && isIptvStreamUrl(val)) {
      clone[key] = applyIptvCredentialsToUrl(val, cfg);
    } else if (val && typeof val === 'object') {
      clone[key] = rewriteCatalogItemForIptv(val, cfg);
    }
  }

  if (Array.isArray(clone.temporadas)) {
    clone.temporadas = clone.temporadas.map((season) => {
      if (!season || typeof season !== 'object') return season;
      if (!Array.isArray(season.episodios)) return season;
      return {
        ...season,
        episodios: season.episodios.map((ep) => rewriteCatalogItemForIptv(ep, cfg))
      };
    });
  }
  if (Array.isArray(clone.episodios)) {
    clone.episodios = clone.episodios.map((ep) => rewriteCatalogItemForIptv(ep, cfg));
  }
  return clone;
}

export function filterCatalogForUserIptv(items, config) {
  if (!Array.isArray(items)) return [];
  if (config && config.isVipAuto) {
    return items;
  }
  const cfg = normalizeStoredIptvConfig(config);
  if (!cfg) {
    return items.filter((item) => item && !isIptvCatalogItem(item));
  }
  return items.map((item) => (item ? rewriteCatalogItemForIptv(item, cfg) : item));
}

export function withPrivateProxyParam(proxyUrl, isPrivate = false) {
  const s = String(proxyUrl || '').trim();
  if (!s || !isPrivate) return s;
  if (/[?&]private=1(?:&|$)/.test(s)) return s;
  return `${s}${s.includes('?') ? '&' : '?'}private=1`;
}

export function getStoredSupabaseSessionObject() {
  try {
    const raw = localStorage.getItem(AUTH_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    const session = parsed && parsed.currentSession ? parsed.currentSession : parsed;
    if (!session || !session.user?.id) return null;
    return { rawParsed: parsed, session };
  } catch (_) {
    return null;
  }
}

export function getStoredAuthUid() {
  return getStoredSupabaseSessionObject()?.session?.user?.id || '';
}

function readLocalScopedConfig(prefix, uid) {
  const resolvedUid = String(uid || getStoredAuthUid() || '').trim();
  if (!resolvedUid) return null;
  try {
    const raw = localStorage.getItem(`${prefix}${resolvedUid}`);
    if (!raw) return null;
    return normalizeStoredIptvConfig(JSON.parse(raw));
  } catch (_) {
    return null;
  }
}

function writeLocalScopedConfig(prefix, uid, config) {
  const resolvedUid = String(uid || getStoredAuthUid() || '').trim();
  if (!resolvedUid) return;
  try {
    const key = `${prefix}${resolvedUid}`;
    if (!config) {
      localStorage.removeItem(key);
    } else {
      localStorage.setItem(key, JSON.stringify(config));
    }
  } catch (_) {}
}

function patchStoredSessionMetadata(metadataPatch) {
  try {
    const info = getStoredSupabaseSessionObject();
    if (!info) return;
    const { rawParsed, session } = info;
    const currentMeta = (session.user && session.user.user_metadata) || {};
    session.user = {
      ...session.user,
      user_metadata: {
        ...currentMeta,
        ...metadataPatch
      }
    };
    if (rawParsed && rawParsed.currentSession) {
      rawParsed.currentSession = session;
      localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(rawParsed));
    } else {
      localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(session));
    }
  } catch (_) {}
}

export function isVipProfileSnapshot(profile) {
  if (!profile || typeof profile !== 'object') return false;
  return Boolean(
    profile.isVip === true ||
    profile.vip === true ||
    profile.vip_duo === true ||
    profile.premium === true
  );
}

export function getVipStatusForUser(uid = '') {
  const resolvedUid = String(uid || getStoredAuthUid() || '').trim();
  if (!resolvedUid) return false;
  try {
    const rawVip = localStorage.getItem(`${VIP_STATUS_STORAGE_PREFIX}${resolvedUid}`);
    if (rawVip) {
      const parsedVip = JSON.parse(rawVip);
      if (isVipProfileSnapshot(parsedVip)) return true;
    }
  } catch (_) {}
  try {
    const rawProf = localStorage.getItem('currentUserProfile');
    if (rawProf) {
      const prof = JSON.parse(rawProf);
      const profUid = String(prof?.uid || prof?.id || '').trim();
      if (profUid === resolvedUid && isVipProfileSnapshot(prof)) {
        return true;
      }
    }
  } catch (_) {}
  return false;
}

export function isVipAutoUnlocked(uid = '') {
  return getVipStatusForUser(uid);
}

export function getManualUserIptvConfig(uid = '') {
  const resolvedUid = String(uid || getStoredAuthUid() || '').trim();
  if (!resolvedUid) return null;
  const localCfg = readLocalScopedConfig(USER_IPTV_STORAGE_PREFIX, resolvedUid);
  if (localCfg) return localCfg;

  const stored = getStoredSupabaseSessionObject();
  if (stored?.session?.user?.id === resolvedUid) {
    const metaCfg = normalizeStoredIptvConfig(stored.session.user.user_metadata?.pk_iptv_config);
    if (metaCfg) {
      writeLocalScopedConfig(USER_IPTV_STORAGE_PREFIX, resolvedUid, metaCfg);
      return metaCfg;
    }
  }
  return null;
}

export function getActiveUserIptvConfig(uid = '') {
  const resolvedUid = String(uid || getStoredAuthUid() || '').trim();
  if (!resolvedUid) return null;
  const manualCfg = getManualUserIptvConfig(resolvedUid);
  if (manualCfg) return manualCfg;

  if (getVipStatusForUser(resolvedUid)) {
    return { isVipAuto: true, autoApply: true, source: 'vip' };
  }
  return null;
}

export function hasIptvAccess(uid = '') {
  return Boolean(getActiveUserIptvConfig(uid));
}

export function syncUserVipStatus(uid, profile) {
  const resolvedUid = String(uid || profile?.id || profile?.uid || getStoredAuthUid() || '').trim();
  if (!resolvedUid || !profile || typeof profile !== 'object') {
    return { changed: false, isVip: getVipStatusForUser(resolvedUid) };
  }

  const nextVip = isVipProfileSnapshot(profile);
  const key = `${VIP_STATUS_STORAGE_PREFIX}${resolvedUid}`;
  let prevVip = false;
  let hasStoredKey = false;
  try {
    const rawPrev = localStorage.getItem(key);
    if (rawPrev) {
      hasStoredKey = true;
      prevVip = isVipProfileSnapshot(JSON.parse(rawPrev));
    }
  } catch (_) {}

  try {
    if (nextVip) {
      if (!prevVip || !hasStoredKey) {
        localStorage.setItem(
          key,
          JSON.stringify({
            isVip: true,
            vip: Boolean(profile.vip),
            vip_duo: Boolean(profile.vip_duo),
            premium: Boolean(profile.premium),
            updatedAt: Date.now()
          })
        );
      }
    } else if (hasStoredKey) {
      localStorage.removeItem(key);
    }
  } catch (_) {}

  const changed = prevVip !== nextVip;
  if (changed && typeof window !== 'undefined') {
    try {
      window.dispatchEvent(
        new CustomEvent('pk-iptv-config-changed', {
          detail: {
            uid: resolvedUid,
            config: getActiveUserIptvConfig(resolvedUid),
            isVip: nextVip
          }
        })
      );
    } catch (_) {}
  }
  return { changed, isVip: nextVip };
}

export function syncUserIptvFromAuthUser(user) {
  if (!user?.id) return { changed: false, config: null };
  const uid = String(user.id);
  const metaCfg = normalizeStoredIptvConfig(user.user_metadata?.pk_iptv_config);
  const prevCfg = readLocalScopedConfig(USER_IPTV_STORAGE_PREFIX, uid);

  const prevKey = prevCfg ? `${prevCfg.username}|${prevCfg.password}|${prevCfg.host || ''}` : '';
  const nextKey = metaCfg ? `${metaCfg.username}|${metaCfg.password}|${metaCfg.host || ''}` : '';

  if (prevKey !== nextKey) {
    writeLocalScopedConfig(USER_IPTV_STORAGE_PREFIX, uid, metaCfg);
    patchStoredSessionMetadata({ pk_iptv_config: metaCfg });
    const resolvedCfg = metaCfg || getActiveUserIptvConfig(uid);
    try {
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('pk-iptv-config-changed', { detail: { uid, config: resolvedCfg } }));
      }
    } catch (_) {}
    return { changed: true, config: resolvedCfg };
  }
  return { changed: false, config: metaCfg || getActiveUserIptvConfig(uid) };
}

export async function saveUserIptvConfig(supabaseClient, user, input) {
  const check = validateIptvCredentials(input);
  if (!check.valid) {
    throw new Error(check.error);
  }
  const uid = String(user?.id || getStoredAuthUid() || '').trim();
  if (!uid || !supabaseClient) {
    throw new Error('Faça login para salvar suas credenciais IPTV.');
  }
  const cfg = check.config;
  const prevCfg = getManualUserIptvConfig(uid);
  const metaCfg = normalizeStoredIptvConfig(user?.user_metadata?.pk_iptv_config);
  if (
    prevCfg &&
    metaCfg &&
    prevCfg.username === cfg.username &&
    prevCfg.password === cfg.password &&
    (prevCfg.host || '') === (cfg.host || '') &&
    Boolean(prevCfg.autoApply) === Boolean(cfg.autoApply)
  ) {
    return prevCfg;
  }

  const { data, error } = await supabaseClient.auth.updateUser({
    data: { pk_iptv_config: cfg }
  });
  if (error) throw error;

  writeLocalScopedConfig(USER_IPTV_STORAGE_PREFIX, uid, cfg);
  patchStoredSessionMetadata({ pk_iptv_config: cfg });
  try {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('pk-iptv-config-changed', { detail: { uid, config: cfg } }));
    }
  } catch (_) {}
  return data?.user?.user_metadata?.pk_iptv_config || cfg;
}

export async function clearUserIptvConfig(supabaseClient, user) {
  const uid = String(user?.id || getStoredAuthUid() || '').trim();
  if (!uid || !supabaseClient) {
    throw new Error('Sessão inválida para remover IPTV.');
  }
  const prevCfg = readLocalScopedConfig(USER_IPTV_STORAGE_PREFIX, uid);
  const metaCfg = normalizeStoredIptvConfig(user?.user_metadata?.pk_iptv_config);

  if (prevCfg || metaCfg) {
    const { error } = await supabaseClient.auth.updateUser({
      data: { pk_iptv_config: null }
    });
    if (error) throw error;
  }

  writeLocalScopedConfig(USER_IPTV_STORAGE_PREFIX, uid, null);
  patchStoredSessionMetadata({ pk_iptv_config: null });
  const fallbackCfg = getActiveUserIptvConfig(uid);
  try {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('pk-iptv-config-changed', { detail: { uid, config: fallbackCfg } }));
    }
  } catch (_) {}
}

export function getAdminIptvConfig(uid = '') {
  const resolvedUid = String(uid || getStoredAuthUid() || '').trim();
  if (!resolvedUid) return null;
  const localCfg = readLocalScopedConfig(ADMIN_IPTV_STORAGE_PREFIX, resolvedUid);
  if (localCfg) return localCfg;

  const stored = getStoredSupabaseSessionObject();
  if (stored?.session?.user?.id === resolvedUid) {
    const metaCfg = normalizeStoredIptvConfig(stored.session.user.user_metadata?.pk_admin_iptv_config);
    if (metaCfg) {
      writeLocalScopedConfig(ADMIN_IPTV_STORAGE_PREFIX, resolvedUid, metaCfg);
      return metaCfg;
    }
  }
  return null;
}

export async function saveAdminIptvConfig(supabaseClient, user, input) {
  const check = validateIptvCredentials(input);
  if (!check.valid) {
    throw new Error(check.error);
  }
  const uid = String(user?.id || getStoredAuthUid() || '').trim();
  if (!uid || !supabaseClient) {
    throw new Error('Sessão administrativa inválida.');
  }
  const cfg = check.config;
  const prevCfg = readLocalScopedConfig(ADMIN_IPTV_STORAGE_PREFIX, uid);
  const metaCfg = normalizeStoredIptvConfig(user?.user_metadata?.pk_admin_iptv_config);
  if (
    prevCfg &&
    metaCfg &&
    prevCfg.username === cfg.username &&
    prevCfg.password === cfg.password &&
    (prevCfg.host || '') === (cfg.host || '') &&
    Boolean(prevCfg.autoApply) === Boolean(cfg.autoApply)
  ) {
    return prevCfg;
  }

  const { data, error } = await supabaseClient.auth.updateUser({
    data: { pk_admin_iptv_config: cfg }
  });
  if (error) throw error;

  writeLocalScopedConfig(ADMIN_IPTV_STORAGE_PREFIX, uid, cfg);
  patchStoredSessionMetadata({ pk_admin_iptv_config: cfg });
  return data?.user?.user_metadata?.pk_admin_iptv_config || cfg;
}

export async function clearAdminIptvConfig(supabaseClient, user) {
  const uid = String(user?.id || getStoredAuthUid() || '').trim();
  if (!uid || !supabaseClient) {
    throw new Error('Sessão administrativa inválida.');
  }
  const prevCfg = readLocalScopedConfig(ADMIN_IPTV_STORAGE_PREFIX, uid);
  const metaCfg = normalizeStoredIptvConfig(user?.user_metadata?.pk_admin_iptv_config);
  if (prevCfg || metaCfg) {
    const { error } = await supabaseClient.auth.updateUser({
      data: { pk_admin_iptv_config: null }
    });
    if (error) throw error;
  }

  writeLocalScopedConfig(ADMIN_IPTV_STORAGE_PREFIX, uid, null);
  patchStoredSessionMetadata({ pk_admin_iptv_config: null });
}

export function purgeAllLocalIptvStorage() {
  try {
    const keys = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (
        k &&
        (
          k.startsWith(USER_IPTV_STORAGE_PREFIX) ||
          k.startsWith(ADMIN_IPTV_STORAGE_PREFIX) ||
          k.startsWith(VIP_STATUS_STORAGE_PREFIX)
        )
      ) {
        keys.push(k);
      }
    }
    keys.forEach((k) => localStorage.removeItem(k));
  } catch (_) {}
}

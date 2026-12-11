import {
  supabase,
  recoverSupabaseSessionSafe,
  invalidateOwnProfileCache,
  invalidatePendingFriendRequestsCache
} from './supabaseClient.js';
import { purgeAllLocalIptvStorage } from './iptvConfig.js';

export async function loginWithEmailWithSession(email, password) {
  const { data, error } = await supabase.auth.signInWithPassword({
    email: String(email || '').trim(),
    password: String(password || '')
  });
  if (error) throw error;
  return { user: data?.user || null, session: data?.session || null };
}

export async function loginWithEmail(email, password) {
  const { user } = await loginWithEmailWithSession(email, password);
  return user;
}

export async function registerWithEmail(email, password, displayName, options = {}) {
  const cleanName = String(displayName || '').trim() || 'Usuário PK';
  const defaultAvatar = options.avatarUrl || 'https://raw.githubusercontent.com/eueueue292/Fusion-Profile-Avatars/d45287304717a441095003633a6643d6bae66289/Disney%2B/Animation/stitch.JPG';
  const redirectPath = options.redirectPath || '/pkparty';

  const metadata = {
    display_name: cleanName,
    avatar_url: defaultAvatar
  };

  if (options.bio !== undefined) metadata.bio = String(options.bio || '').trim();
  if (options.age !== undefined && options.age !== null && options.age !== '') {
    metadata.age = Number(options.age);
  }

  const { data, error } = await supabase.auth.signUp({
    email: String(email || '').trim(),
    password: String(password || ''),
    options: {
      emailRedirectTo: window.location.origin + redirectPath,
      data: metadata
    }
  });
  if (error) throw error;
  return data;
}

export async function sendPasswordResetEmail(email, redirectPath = '/perfil') {
  const { error } = await supabase.auth.resetPasswordForEmail(String(email || '').trim(), {
    redirectTo: window.location.origin + redirectPath
  });
  if (error) throw error;
}

export async function updatePassword(newPassword) {
  const { data, error } = await supabase.auth.updateUser({
    password: String(newPassword || '')
  });
  if (error) throw error;
  return data.user;
}

export async function logout() {
  const { error } = await supabase.auth.signOut();
  try {
    invalidateOwnProfileCache();
    invalidatePendingFriendRequestsCache();
    purgeAllLocalIptvStorage();
    localStorage.removeItem('pk_profile_gate_seen_uid');
    localStorage.removeItem('pk_device_onboarded');
    localStorage.removeItem('currentUserProfile');
    sessionStorage.removeItem('pk_profile_gate_done');
    sessionStorage.removeItem('pk_profile_gate_uid');
    sessionStorage.removeItem('pk_login_offer_seen_uid');
    sessionStorage.removeItem('pk_verified_uid');
    sessionStorage.removeItem('pk_verified_token');
    sessionStorage.removeItem('pk_verified_at');
  } catch (_) {}
  if (error) throw error;
}

export function observeAuthState(callback) {
  let initialHandled = false;

  async function resolveInitialSession() {
    try {
      const session = await recoverSupabaseSessionSafe();
      if (initialHandled) return;
      initialHandled = true;
      callback(session?.user || null, session || null, 'INIT');
    } catch (_) {
      if (initialHandled) return;
      initialHandled = true;
      callback(null, null, 'INIT_ERROR');
    }
  }

  resolveInitialSession();

  const { data: listener } = supabase.auth.onAuthStateChange((event, session) => {
    if (event === 'INITIAL_SESSION') {
      if (initialHandled) return;
      if (!session?.user) return; // Let resolveInitialSession try refreshSession recovery first
      initialHandled = true;
    }
    callback(session?.user || null, session || null, event);
  });
  return () => listener?.subscription?.unsubscribe();
}

export async function getCurrentUser() {
  const { data } = await supabase.auth.getUser();
  return data?.user || null;
}

export async function getCurrentSession() {
  const { data } = await supabase.auth.getSession();
  return data?.session || null;
}

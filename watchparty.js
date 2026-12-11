import { supabase } from './supabaseClient.js';
import { loginWithEmail, registerWithEmail, logout, observeAuthState, getCurrentSession } from './auth.js';
import {
  createRoom,
  joinRoom,
  leaveRoom,
  heartbeatRoomMember,
  fetchLobbyRooms,
  fetchRoomSnapshot,
  subscribeToRoom
} from './room.js';
import { showToast, escapeHtml, safeHttpUrl } from './pkpartyUi.js';

export const watchPartySupabase = {
  supabase,
  loginWithEmail,
  registerWithEmail,
  logout,
  observeAuthState,
  getCurrentSession,
  createRoom,
  joinRoom,
  leaveRoom,
  heartbeatRoomMember,
  fetchLobbyRooms,
  fetchRoomSnapshot,
  subscribeToRoom,
  showToast,
  escapeHtml,
  safeHttpUrl
};

export default watchPartySupabase;

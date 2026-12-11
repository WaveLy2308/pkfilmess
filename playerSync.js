import { supabase } from './supabaseClient.js';

let lastSentState = { isPlaying: null, currentTime: 0, lastUpdated: 0, lastDbCheckpointAt: 0 };
let currentRoomId = null;
let isCurrentUserHost = false;
let video = null;
let realtimeChannel = null;
let updateInterval = null;
let isSyncingIncoming = false;
let onSyncUpdate = null;
let onAutoplayStatus = null;
let pendingSeekTarget = null;
let pendingSeekHandler = null;
let seekDebounceTimer = null;

const PLAYBACK_BROADCAST_INTERVAL_MS = 6000;
const PLAYBACK_DB_CHECKPOINT_MS = 45000;

export function initializePlayerSync(
  roomId,
  _user,
  isHost,
  videoElement,
  _iframeElement,
  callback,
  channel = null,
  autoplayStatusCallback = null
) {
  destroyPlayerSync();
  currentRoomId = roomId;
  isCurrentUserHost = isHost;
  video = videoElement;
  realtimeChannel = channel;
  onSyncUpdate = callback;
  onAutoplayStatus = autoplayStatusCallback;

  if (isCurrentUserHost) {
    setupHostListeners();
  }
}

export function setSyncChannel(channel) {
  realtimeChannel = channel;
}

function handlePageHideCheckpoint() {
  if (isCurrentUserHost && currentRoomId && video && !video.paused) {
    syncHostStateToSupabase(true, { forceDb: true });
  }
}

export function destroyPlayerSync() {
  if (updateInterval) {
    clearInterval(updateInterval);
    updateInterval = null;
  }
  if (seekDebounceTimer) {
    clearTimeout(seekDebounceTimer);
    seekDebounceTimer = null;
  }
  window.removeEventListener('pagehide', handlePageHideCheckpoint);
  if (video) {
    video.removeEventListener('play', handlePlay);
    video.removeEventListener('pause', handlePause);
    video.removeEventListener('seeking', handleSeeking);
    if (pendingSeekHandler) {
      video.removeEventListener('loadedmetadata', pendingSeekHandler);
      video.removeEventListener('canplay', pendingSeekHandler);
    }
  }
  pendingSeekTarget = null;
  pendingSeekHandler = null;
  video = null;
  currentRoomId = null;
  realtimeChannel = null;
  onAutoplayStatus = null;
}

let syncResetTimer = null;

function setupHostListeners() {
  if (!video) return;

  video.addEventListener('play', handlePlay);
  video.addEventListener('pause', handlePause);
  video.addEventListener('seeking', handleSeeking);
  window.addEventListener('pagehide', handlePageHideCheckpoint);

  updateInterval = setInterval(() => {
    if (video && !video.paused) {
      syncHostStateToSupabase(false);
    }
  }, PLAYBACK_BROADCAST_INTERVAL_MS);
}

function handlePlay() {
  if (isSyncingIncoming) return;
  syncHostStateToSupabase(true, { forceDb: true });
  if (onSyncUpdate) onSyncUpdate('Play sincronizado');
}

function handlePause() {
  if (isSyncingIncoming) return;
  syncHostStateToSupabase(true, { forceDb: true });
  if (onSyncUpdate) onSyncUpdate('Pause sincronizado');
}

function handleSeeking() {
  if (isSyncingIncoming) return;
  if (seekDebounceTimer) clearTimeout(seekDebounceTimer);
  // Broadcast immediately for responsive peer seek, coalesce DB writes over 350ms scrubbing bursts
  syncHostStateToSupabase(true, { forceDb: false });
  seekDebounceTimer = setTimeout(() => {
    seekDebounceTimer = null;
    if (!isSyncingIncoming && video && currentRoomId) {
      syncHostStateToSupabase(true, { forceDb: true });
      if (onSyncUpdate) onSyncUpdate('Seek sincronizado');
    }
  }, 350);
}

export async function broadcastHostSyncSnapshot(forceDbSync = false) {
  if (!isCurrentUserHost || !currentRoomId || !video) return;
  const isPlaying = !video.paused;
  const currentTime = Number(video.currentTime) || 0;
  const playbackRate = Number(video.playbackRate) || 1.0;

  if (realtimeChannel) {
    try {
      await realtimeChannel.send({
        type: 'broadcast',
        event: 'playback_sync',
        payload: {
          isPlaying,
          currentTime,
          playbackRate,
          sentAt: Date.now()
        }
      });
    } catch (_) {}
  }

  const now = Date.now();
  const dbCheckpointDue = now - (lastSentState.lastDbCheckpointAt || 0) >= PLAYBACK_DB_CHECKPOINT_MS;
  if (forceDbSync || isPlaying !== lastSentState.isPlaying || (dbCheckpointDue && Math.abs(currentTime - lastSentState.currentTime) >= 1.5)) {
    lastSentState = { isPlaying, currentTime, lastUpdated: now, lastDbCheckpointAt: now };
    try {
      await supabase.rpc('update_room_playback', {
        p_room_id: currentRoomId,
        p_is_playing: isPlaying,
        p_position: currentTime,
        p_playback_rate: playbackRate,
        p_media: null,
        p_expected_version: null
      });
    } catch (_) {}
  }
}

async function syncHostStateToSupabase(immediate = false, { forceDb = immediate } = {}) {
  if (!currentRoomId || !video) return;

  const isPlaying = !video.paused;
  const currentTime = video.currentTime || 0;
  const playbackRate = video.playbackRate || 1.0;
  const now = Date.now();

  if (!immediate) {
    const timeDiff = Math.abs(currentTime - lastSentState.currentTime);
    if (isPlaying === lastSentState.isPlaying && timeDiff < 4) {
      return;
    }
  }

  lastSentState = {
    isPlaying,
    currentTime,
    lastUpdated: now,
    lastDbCheckpointAt: lastSentState.lastDbCheckpointAt || 0
  };

  if (realtimeChannel) {
    try {
      await realtimeChannel.send({
        type: 'broadcast',
        event: 'playback_sync',
        payload: {
          isPlaying,
          currentTime,
          playbackRate,
          sentAt: now
        }
      });
    } catch (_) {}
  }

  const shouldWriteDb =
    forceDb ||
    !realtimeChannel ||
    now - (lastSentState.lastDbCheckpointAt || 0) >= PLAYBACK_DB_CHECKPOINT_MS;

  if (!shouldWriteDb) return;

  lastSentState.lastDbCheckpointAt = now;
  try {
    await supabase.rpc('update_room_playback', {
      p_room_id: currentRoomId,
      p_is_playing: isPlaying,
      p_position: currentTime,
      p_playback_rate: playbackRate,
      p_media: null,
      p_expected_version: null
    });
  } catch (err) {
    console.error('Error updating playback state in Supabase:', err);
  }
}

function applySeekSafely(videoEl, targetTime) {
  const safeTarget = Math.max(0, Number(targetTime) || 0);
  if (videoEl.readyState >= 1) {
    const diff = Math.abs((videoEl.currentTime || 0) - safeTarget);
    if (diff > 2.5) {
      try {
        videoEl.currentTime = safeTarget;
        if (onSyncUpdate) onSyncUpdate(`Sincronizado em ${Math.round(safeTarget)}s`);
      } catch (_) {}
    }
    return;
  }

  pendingSeekTarget = safeTarget;
  if (!pendingSeekHandler) {
    pendingSeekHandler = () => {
      if (video && pendingSeekTarget !== null && video.readyState >= 1) {
        const diff = Math.abs((video.currentTime || 0) - pendingSeekTarget);
        if (diff > 2.0) {
          try {
            video.currentTime = pendingSeekTarget;
          } catch (_) {}
        }
      }
      pendingSeekTarget = null;
      if (video && pendingSeekHandler) {
        video.removeEventListener('loadedmetadata', pendingSeekHandler);
        video.removeEventListener('canplay', pendingSeekHandler);
      }
      pendingSeekHandler = null;
    };
    videoEl.addEventListener('loadedmetadata', pendingSeekHandler);
    videoEl.addEventListener('canplay', pendingSeekHandler);
  }
}

async function tryPlayWithAutoplayFallback(videoEl) {
  if (!videoEl || videoEl.style.display === 'none') return;
  try {
    await videoEl.play();
    if (videoEl.muted) {
      onAutoplayStatus?.('muted');
    } else {
      onAutoplayStatus?.('playing');
    }
  } catch (err) {
    if (err?.name === 'AbortError') return;
    try {
      videoEl.muted = true;
      await videoEl.play();
      onAutoplayStatus?.('muted');
    } catch (err2) {
      if (err2?.name === 'AbortError') return;
      onAutoplayStatus?.('blocked');
    }
  }
}

export function syncParticipantPlayer(playbackState) {
  if (!playbackState || !video || video.style.display === 'none') {
    return;
  }
  if ((!video.currentSrc && !video.src) || video.error) {
    return;
  }

  isSyncingIncoming = true;
  if (syncResetTimer) clearTimeout(syncResetTimer);

  const isPlaying = Boolean(playbackState.is_playing ?? playbackState.isPlaying);
  const currentTime = Number(playbackState.playback_position ?? playbackState.currentTime ?? 0);
  const playbackRate = Number(playbackState.playback_rate ?? playbackState.playbackRate ?? 1.0);
  const rawUpdated = playbackState.updated_at || playbackState.lastUpdated || playbackState.sentAt;
  const lastUpdatedMs = typeof rawUpdated === 'string' ? Date.parse(rawUpdated) : Number(rawUpdated || Date.now());

  let targetTime = currentTime;
  if (isPlaying && !Number.isNaN(lastUpdatedMs)) {
    const latency = Math.max(0, (Date.now() - lastUpdatedMs) / 1000);
    targetTime += Math.min(10, latency) * playbackRate;
  }

  if (targetTime > 0 || video.readyState >= 1) {
    applySeekSafely(video, targetTime);
  }

  if (playbackRate && Math.abs((video.playbackRate || 1) - playbackRate) > 0.05) {
    video.playbackRate = playbackRate;
  }

  if (isPlaying && video.paused) {
    tryPlayWithAutoplayFallback(video);
    if (onSyncUpdate) onSyncUpdate('Sincronizado ao vivo');
  } else if (!isPlaying && !video.paused) {
    video.pause();
    onAutoplayStatus?.('paused');
    if (onSyncUpdate) onSyncUpdate('Pausado pelo Host');
  } else if (!isPlaying && video.paused) {
    onAutoplayStatus?.('paused');
  }

  syncResetTimer = setTimeout(() => {
    isSyncingIncoming = false;
    syncResetTimer = null;
  }, 250);
}

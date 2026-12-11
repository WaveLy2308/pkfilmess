import { database } from './firebase.js';
import { ref, set, get, update, remove, onValue, onDisconnect } from 'firebase/database';

export function getRoomRef(roomId) {
  return ref(database, `rooms/${roomId}`);
}

export async function checkRoomExists(roomId) {
  const roomRef = ref(database, `rooms/${roomId}`);
  const snapshot = await get(roomRef);
  return snapshot.exists();
}

export async function createRoomData(roomId, hostUser) {
  const roomRef = ref(database, `rooms/${roomId}`);
  const roomData = {
    id: roomId,
    hostId: hostUser.uid,
    hostName: hostUser.displayName || hostUser.email.split('@')[0],
    hostPhoto: hostUser.photoURL || 'https://urobotsy.com/storage/avatars/viloes-disney/c62fcfe1-a45b-48b5-9e1f-7e8ac6252c4f.png',
    createdAt: Date.now(),
    playback: {
      isPlaying: false,
      currentTime: 0,
      lastUpdated: Date.now()
    },
    currentMedia: null
  };
  await set(roomRef, roomData);
  return roomData;
}

export async function addParticipant(roomId, user, isHost = false) {
  const presenceRef = ref(database, `rooms/${roomId}/participants/${user.uid}`);
  
  // Try to preserve original joinedAt if already in database
  let joinedAt = Date.now();
  try {
    const snapshot = await get(presenceRef);
    if (snapshot.exists()) {
      const val = snapshot.val();
      if (val && val.joinedAt) {
        joinedAt = val.joinedAt;
      }
    }
  } catch (err) {
    console.error("Error reading existing presence joinedAt:", err);
  }

  const participantData = {
    uid: user.uid,
    name: user.displayName || user.email.split('@')[0],
    photo: user.photoURL || 'https://urobotsy.com/storage/avatars/viloes-disney/c62fcfe1-a45b-48b5-9e1f-7e8ac6252c4f.png',
    email: user.email,
    isHost: isHost,
    online: true,
    lastSeen: Date.now(),
    joinedAt: joinedAt
  };
  await set(presenceRef, participantData);
  
  // Clean up online status or participant record when disconnected
  onDisconnect(presenceRef).remove();
}

export function listenToRoom(roomId, callback, errorCallback) {
  const roomRef = ref(database, `rooms/${roomId}`);
  return onValue(roomRef, (snapshot) => {
    if (snapshot.exists()) {
      callback(snapshot.val());
    } else {
      callback(null);
    }
  }, (error) => {
    console.error("Database error in listenToRoom:", error);
    if (errorCallback) {
      if (error.message && (error.message.includes("PERMISSION_DENIED") || error.message.toLowerCase().includes("permission denied"))) {
        errorCallback("Erro de Permissão (PERMISSION_DENIED). Certifique-se de que copiou as regras do arquivo database.rules.json para o console do Firebase.");
      } else {
        errorCallback(error.message || error);
      }
    }
  });
}

export async function updatePlayback(roomId, isPlaying, currentTime) {
  const playbackRef = ref(database, `rooms/${roomId}/playback`);
  await update(playbackRef, {
    isPlaying,
    currentTime,
    lastUpdated: Date.now()
  });
}

export async function updateMedia(roomId, media) {
  const mediaRef = ref(database, `rooms/${roomId}/currentMedia`);
  await set(mediaRef, media);
  
  // Reset playback to start of the new media
  const playbackRef = ref(database, `rooms/${roomId}/playback`);
  await update(playbackRef, {
    isPlaying: false,
    currentTime: 0,
    lastUpdated: Date.now()
  });
}

export async function removeParticipant(roomId, userId) {
  const presenceRef = ref(database, `rooms/${roomId}/participants/${userId}`);
  await remove(presenceRef);
}

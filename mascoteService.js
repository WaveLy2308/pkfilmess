import { supabase } from './supabaseClient.js';

export const PET_LEVELS = [
  {
    level: 0,
    title: 'Ovo',
    minXp: 0,
    maxXp: 50,
    lottieSrc: 'https://lottie.host/9b368c05-65b4-40c7-9a40-f7c248e8ae0f/UBWCdTTE5T.json',
    description: 'Seu mascote ainda é um ovo prestes a chocar! Assista a filmes no PK FILMES para ajudá-lo a nascer.'
  },
  {
    level: 1,
    title: 'Nível 1 • Bebê Faísca',
    minXp: 50,
    maxXp: 200,
    lottieSrc: 'https://lottie.host/9b368c05-65b4-40c7-9a40-f7c248e8ae0f/UBWCdTTE5T.json',
    description: 'Faísca nasceu! Ele é pequeno, fofo e adora acompanhar suas maratonas de cinema.'
  },
  {
    level: 2,
    title: 'Nível 2 • Jovem Faísca',
    minXp: 200,
    maxXp: 500,
    lottieSrc: 'https://lottie.host/ec90cd7b-e708-4073-8a65-aa1c495e1381/gmauyRqLda.json',
    description: 'Faísca cresceu e está cheio de energia, correndo e saltando alegremente!'
  },
  {
    level: 3,
    title: 'Nível 3 • Faísca Supremo',
    minXp: 500,
    maxXp: 999999,
    lottieSrc: 'https://lottie.host/199afaf9-2714-454a-a90b-454bc50b0296/dTqFojlhO5.json',
    description: 'Faísca atingiu sua lendária Forma Suprema radiante!'
  }
];

export function getLevelFromXp(xp = 0) {
  if (xp >= 500) return PET_LEVELS[3];
  if (xp >= 200) return PET_LEVELS[2];
  if (xp >= 50) return PET_LEVELS[1];
  return PET_LEVELS[0];
}

export function computeLocalPetDecay(petData) {
  if (!petData) return { died: false, petData };
  const now = Date.now();
  const rawLastCare = petData.last_care_time || petData.lastCareTime || petData.lastCare || now;
  const lastCareMs = typeof rawLastCare === 'string' ? Date.parse(rawLastCare) : Number(rawLastCare || now);
  const hoursElapsed = Math.max(0, (now - lastCareMs) / (1000 * 60 * 60));

  let happiness = petData.happiness !== undefined ? Number(petData.happiness) : 80;
  let energy = petData.energy !== undefined ? Number(petData.energy) : 80;

  if (hoursElapsed >= 1) {
    const drop = Math.floor(hoursElapsed * 0.5);
    happiness = Math.max(10, happiness - drop);
    energy = Math.max(10, energy - drop);
  }

  return {
    died: false,
    petData: {
      ...petData,
      happiness,
      energy
    }
  };
}

export async function checkAndApplyPetHealthDecay(petData, _targetPath = null, _database = null) {
  return computeLocalPetDecay(petData);
}

let watchTimer = null;
let watchProgress = 0;

export function initPetWatchTracker(getAuthUserFn, notifyCb, onPetUpdatedCb = null) {
  if (watchTimer) clearInterval(watchTimer);
  watchProgress = 0;

  let resolvedNotifyCb = typeof notifyCb === 'function' ? notifyCb : null;
  let resolvedOnPetUpdatedCb = typeof onPetUpdatedCb === 'function' ? onPetUpdatedCb : null;
  if (!resolvedNotifyCb && resolvedOnPetUpdatedCb) {
    resolvedNotifyCb = resolvedOnPetUpdatedCb;
    resolvedOnPetUpdatedCb = null;
  }

  watchTimer = setInterval(async () => {
    const user = typeof getAuthUserFn === 'function'
      ? getAuthUserFn()
      : (getAuthUserFn?.currentUser || window.currentUser);
    if (!user) return;

    const video = document.getElementById('nativeVideo');
    const iframe = document.getElementById('mainIframe');
    const ytWrapper = document.getElementById('youtubePlayerWrapper');

    let isWatching = false;
    if (video && video.style.display !== 'none' && !video.paused && !video.ended) {
      isWatching = true;
    } else if (ytWrapper && !ytWrapper.classList.contains('hidden')) {
      const ytPlayer = window.ytPlayer;
      if (ytPlayer && typeof ytPlayer.getPlayerState === 'function') {
        isWatching = ytPlayer.getPlayerState() === 1;
      } else {
        isWatching = Boolean(window._lastRoomState?.is_playing);
      }
    } else if (iframe && iframe.style.display !== 'none' && iframe.src) {
      isWatching = Boolean(window._lastRoomState?.is_playing ?? true);
    }

    if (isWatching) {
      watchProgress += 5;
      if (watchProgress >= 60) {
        watchProgress = 0;
        try {
          const { data, error } = await supabase.rpc('grant_pet_watch_xp');
          if (!error && data?.granted) {
            const petName = data.name || 'Faísca';
            if (resolvedNotifyCb) {
              resolvedNotifyCb(`🐾 Seu mascote <strong>${petName}</strong> ganhou +10 XP por assistir ao vídeo!`);
            }
            if (resolvedOnPetUpdatedCb) {
              resolvedOnPetUpdatedCb(data);
            }
          }
        } catch (e) {
          console.error('Error granting pet watch XP:', e);
        }
      }
    }
  }, 5000);
}

export async function careForPet(action, petName = null) {
  const { data, error } = await supabase.rpc('care_for_pet', {
    p_action: action,
    p_pet_name: petName
  });
  if (error) throw error;
  return data;
}

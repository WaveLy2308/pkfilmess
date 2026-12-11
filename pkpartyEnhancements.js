import { fetchOwnProfileSafe, recoverSupabaseSessionSafe } from './supabaseClient.js';
import { safeCssUrl } from './pkpartyUi.js';

let isInitialized = false;
let bypassLeaveConfirmOnce = false;
let roomGuardPushed = false;
let pendingLeaveButtonId = null;

function isInsideRoomView() {
  const activeView = document.getElementById('activeRoomView');
  return Boolean(activeView && !activeView.classList.contains('hidden'));
}

function getUserBannerCandidates() {
  const candidates = [];
  const push = (val) => {
    const clean = safeCssUrl(val, '');
    if (clean && !candidates.includes(clean)) candidates.push(clean);
  };

  try {
    if (window.currentUserProfile?.background_url) {
      push(window.currentUserProfile.background_url);
    }
  } catch (_) {}

  try {
    const raw = localStorage.getItem('currentUserProfile');
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed?.background_url) push(parsed.background_url);
    }
  } catch (_) {}

  return candidates;
}

async function fetchOwnBannerUrl() {
  try {
    let uid = window.currentUser?.id || window.__pkVerifiedAuthResult?.user?.id || '';
    if (!uid) {
      const sess = await recoverSupabaseSessionSafe();
      uid = sess?.user?.id || '';
    }
    if (!uid) return '';
    const { data: prof } = await fetchOwnProfileSafe(uid, { forceRefresh: false });
    if (prof?.background_url) {
      try {
        const raw = localStorage.getItem('currentUserProfile');
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && parsed.background_url !== prof.background_url) {
            localStorage.setItem(
              'currentUserProfile',
              JSON.stringify({ ...parsed, background_url: prof.background_url })
            );
          }
        }
      } catch (_) {}
      return safeCssUrl(prof.background_url, '');
    }
  } catch (_) {}
  return '';
}

let cachedOwnBannerUrl = '';
let lastWallpaperApplied = '';

async function syncMobileChatWallpaper(forceRefresh = false) {
  const wallpaperEl = document.getElementById('mobileChatWallpaper');
  if (!wallpaperEl) return;

  if (!cachedOwnBannerUrl || forceRefresh) {
    const localCandidates = getUserBannerCandidates();
    if (localCandidates.length > 0 && !forceRefresh) {
      cachedOwnBannerUrl = localCandidates[0];
    } else {
      const remoteUrl = await fetchOwnBannerUrl();
      cachedOwnBannerUrl = remoteUrl || localCandidates[0] || '';
    }
  }

  const hostUid = window._lastRoomData?.host_id || '';
  const hostParticipantBg = hostUid ? window._lastRoomData?.participants?.[hostUid]?.background_url : '';
  const hostFallback = safeCssUrl(window._lastRoomData?.host_background || hostParticipantBg, '');
  const chosenUrl = cachedOwnBannerUrl || hostFallback || '';

  if (chosenUrl === lastWallpaperApplied) return;
  lastWallpaperApplied = chosenUrl;

  if (chosenUrl) {
    wallpaperEl.style.backgroundImage = `url("${chosenUrl}")`;
    wallpaperEl.classList.add('has-wallpaper');
  } else {
    wallpaperEl.style.backgroundImage = '';
    wallpaperEl.classList.remove('has-wallpaper');
  }
}

function hideReactionsBarsByDefault() {
  const mainBar = document.getElementById('quickReactionsBar');
  const sideBar = document.getElementById('sideQuickReactionsBar');
  const mainBtn = document.getElementById('toggleReactionsBtn');
  const sideBtn = document.getElementById('sideToggleReactionsBtn');

  if (mainBar && !mainBar.classList.contains('hidden')) {
    mainBar.classList.add('hidden');
  }
  if (sideBar && !sideBar.classList.contains('hidden')) {
    sideBar.classList.add('hidden');
  }
  mainBtn?.setAttribute('aria-expanded', 'false');
  sideBtn?.setAttribute('aria-expanded', 'false');
}

function syncSideReactionsWithStickers() {
  const mainBar = document.getElementById('quickReactionsBar');
  const sideBar = document.getElementById('sideQuickReactionsBar');
  if (!mainBar || !sideBar || sideBar.dataset.stickersSynced === '1') return;
  const mainButtonsRow = mainBar.querySelector('div.overflow-x-auto');
  const sideButtonsRow = sideBar.querySelector('div.overflow-x-auto');
  if (mainButtonsRow && sideButtonsRow) {
    sideButtonsRow.innerHTML = mainButtonsRow.innerHTML;
    sideBar.dataset.stickersSynced = '1';
  }
}

function openLeavePartyConfirmModal(triggerButtonId = null) {
  const modal = document.getElementById('leavePartyConfirmModal');
  if (!modal) return false;
  pendingLeaveButtonId = triggerButtonId;
  modal.classList.remove('hidden');
  modal.classList.add('flex');
  requestAnimationFrame(() => {
    document.getElementById('cancelLeavePartyBtn')?.focus();
  });
  return true;
}

function closeLeavePartyConfirmModal() {
  const modal = document.getElementById('leavePartyConfirmModal');
  if (!modal) return;
  modal.classList.add('hidden');
  modal.classList.remove('flex');
  pendingLeaveButtonId = null;
}

function executeConfirmedLeave() {
  const targetId = pendingLeaveButtonId;
  closeLeavePartyConfirmModal();
  roomGuardPushed = false;
  bypassLeaveConfirmOnce = true;

  try {
    if (window.history.state?.pkPartyRoomGuard) {
      window.history.replaceState({}, '', window.location.href);
    }
  } catch (_) {}

  const btn =
    (targetId && document.getElementById(targetId)) ||
    document.getElementById('playerLeaveRoomBtn') ||
    document.getElementById('popupLeaveRoomBtn');

  if (btn) {
    btn.click();
  } else {
    const waitingExitBtn = document.querySelector('#privateWaitingRoomOverlay button');
    if (waitingExitBtn) waitingExitBtn.click();
  }

  setTimeout(() => {
    bypassLeaveConfirmOnce = false;
  }, 400);
}

function ensureRoomHistoryGuard() {
  if (!isInsideRoomView()) {
    roomGuardPushed = false;
    return;
  }
  if (roomGuardPushed) return;
  try {
    if (!window.history.state?.pkPartyRoomGuard) {
      window.history.pushState({ pkPartyRoomGuard: true }, '', window.location.href);
    }
    roomGuardPushed = true;
  } catch (_) {}
}

function scrollMainChatToBottom() {
  const chatMsgs = document.getElementById('chatMessages');
  if (!chatMsgs) return;
  requestAnimationFrame(() => {
    chatMsgs.scrollTop = chatMsgs.scrollHeight;
  });
}

function setupLeaveInterception() {
  document.addEventListener(
    'click',
    (e) => {
      if (bypassLeaveConfirmOnce) return;
      const leaveBtn = e.target.closest(
        '#playerLeaveRoomBtn, #popupLeaveRoomBtn, #privateWaitingRoomOverlay button'
      );
      if (!leaveBtn) return;
      if (!isInsideRoomView()) return;

      e.preventDefault();
      e.stopImmediatePropagation();
      e.stopPropagation();

      // Close Room Info modal if clicked from inside popup
      if (leaveBtn.id === 'popupLeaveRoomBtn') {
        document.getElementById('roomInfoModal')?.classList.add('hidden');
      }

      openLeavePartyConfirmModal(leaveBtn.id || null);
    },
    true
  );

  window.addEventListener('popstate', () => {
    if (bypassLeaveConfirmOnce) return;
    if (!isInsideRoomView()) {
      roomGuardPushed = false;
      return;
    }

    // Re-arm guard so user remains in party until clicking "Sair"
    try {
      window.history.pushState({ pkPartyRoomGuard: true }, '', window.location.href);
      roomGuardPushed = true;
    } catch (_) {}

    openLeavePartyConfirmModal('playerLeaveRoomBtn');
  });

  document.getElementById('cancelLeavePartyBtn')?.addEventListener('click', (e) => {
    e.preventDefault();
    closeLeavePartyConfirmModal();
  });

  document.getElementById('confirmLeavePartyBtn')?.addEventListener('click', (e) => {
    e.preventDefault();
    executeConfirmedLeave();
  });

  document.getElementById('leavePartyConfirmModal')?.addEventListener('click', (e) => {
    if (e.target && e.target.id === 'leavePartyConfirmModal') {
      closeLeavePartyConfirmModal();
    }
  });

  window.addEventListener('keydown', (e) => {
    const modal = document.getElementById('leavePartyConfirmModal');
    if (modal && !modal.classList.contains('hidden') && e.key === 'Escape') {
      e.preventDefault();
      closeLeavePartyConfirmModal();
    }
  });
}

function setupEmbedAndPopupControlsPolish() {
  // Ensure Embed mode's Popup/Fullscreen buttons remain usable without toggling idle blocks unnecessarily
  const popupBtn = document.getElementById('popupVideoBtn');
  if (popupBtn) {
    popupBtn.addEventListener('click', () => {
      setTimeout(() => {
        if (window.innerWidth <= 768 && document.body.classList.contains('in-room-mobile')) {
          scrollMainChatToBottom();
        }
      }, 120);
    });
  }

  document.getElementById('closeSideChatBtn')?.addEventListener('click', () => {
    if (document.body.classList.contains('in-room-mobile')) {
      setTimeout(scrollMainChatToBottom, 60);
    }
  });
  document.getElementById('closeSideChatOverlayBtn')?.addEventListener('click', () => {
    if (document.body.classList.contains('in-room-mobile')) {
      setTimeout(scrollMainChatToBottom, 60);
    }
  });
}

export function initPkPartyEnhancements() {
  if (isInitialized) return;
  isInitialized = true;

  hideReactionsBarsByDefault();
  syncSideReactionsWithStickers();
  setupLeaveInterception();
  setupEmbedAndPopupControlsPolish();
  syncMobileChatWallpaper(false);

  const activeView = document.getElementById('activeRoomView');
  if (activeView) {
    let wasInRoom = isInsideRoomView();
    if (wasInRoom) {
      ensureRoomHistoryGuard();
      syncMobileChatWallpaper(true);
    }

    const observer = new MutationObserver(() => {
      const nowInRoom = isInsideRoomView();
      if (nowInRoom && !wasInRoom) {
        wasInRoom = true;
        hideReactionsBarsByDefault();
        ensureRoomHistoryGuard();
        syncMobileChatWallpaper(true);
        setTimeout(() => syncMobileChatWallpaper(false), 1200);
        setTimeout(scrollMainChatToBottom, 150);
      } else if (!nowInRoom && wasInRoom) {
        wasInRoom = false;
        roomGuardPushed = false;
        closeLeavePartyConfirmModal();
        hideReactionsBarsByDefault();
      }
    });
    observer.observe(activeView, { attributes: true, attributeFilter: ['class'] });
  }

  window.addEventListener('storage', (e) => {
    if (e.key === 'currentUserProfile') {
      syncMobileChatWallpaper(true);
    }
  });
  window.addEventListener('pk:profile-loaded', () => {
    syncMobileChatWallpaper(true);
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initPkPartyEnhancements);
} else {
  initPkPartyEnhancements();
}

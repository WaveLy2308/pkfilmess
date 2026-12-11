import {
    supabase,
    initGlobalAvatarSync,
    writeOwnProfileCache,
    invalidateOwnProfileCache,
    getPendingFriendRequestsCached
} from '/supabaseClient.js';
import { enforceProtectedAppPage, purgeLocalAuthState } from '/authGuard.js';
import { logout, updatePassword, observeAuthState } from '/auth.js';
import { isVipOnlyAvatarUrl, isVipOnlyBorderUrl } from '/avatarsData.js';
import { careForPet } from '/mascoteService.js';
import { saveUserIptvConfig, clearUserIptvConfig } from '/iptvConfig.js';
import {
    state,
    safeHttpUrl,
    showToast,
    openModal,
    getRouteContext,
    resolveTargetUid,
    switchTab,
    loadProfileAndActivity
} from '/perfilHelpers.js';
import {
    renderHeroAndStats,
    renderOverviewTab,
    initEditTab,
    updateBioCounter,
    updateEditPreview,
    renderAvatarsGrid,
    loadAndRenderPetTab,
    loadAndRenderFriendsTab,
    renderIptvTab,
    renderAccountTab
} from '/perfilTabs.js';

window.toggleHeaderDropdown = function (wrapId, event) {
    if (event) event.stopPropagation();
    const targetWrap = document.getElementById(wrapId);
    if (!targetWrap) return;
    const menu = targetWrap.querySelector('.nf-dropdown-menu');
    const isOpen = menu && menu.classList.contains('open');
    document.querySelectorAll('.nf-dropdown-menu.open').forEach((m) => m.classList.remove('open'));
    document.querySelectorAll('.nf-profile-wrap.open').forEach((w) => w.classList.remove('open'));
    if (!isOpen && menu) {
        menu.classList.add('open');
        targetWrap.classList.add('open');
    }
};

window.navigateToSection = function (type) {
    if (type === 'kids') {
        window.location.href = '/infantil.html';
        return;
    }
    window.location.href = '/index.html?section=' + encodeURIComponent(type || 'filmes');
};

document.addEventListener('click', (e) => {
    if (!e.target.closest('.nf-more-wrap') && !e.target.closest('.nf-notif-wrap') && !e.target.closest('.nf-profile-wrap')) {
        document.querySelectorAll('.nf-dropdown-menu.open').forEach((m) => m.classList.remove('open'));
        document.querySelectorAll('.nf-profile-wrap.open').forEach((w) => w.classList.remove('open'));
    }
});

window.addEventListener('scroll', () => {
    const header = document.getElementById('nfHeader');
    if (header) header.classList.toggle('scrolled', window.scrollY > 20);
}, { passive: true });

document.getElementById('profileTabsBar')?.addEventListener('click', (e) => {
    const btn = e.target.closest('.pk-tab-btn');
    if (!btn || btn.classList.contains('hidden')) return;
    switchTab(btn.dataset.tab, true);
});

document.getElementById('editDisplayName')?.addEventListener('input', (e) => {
    state.editDraft.display_name = e.target.value;
    updateEditPreview();
});
document.getElementById('editUsername')?.addEventListener('input', (e) => {
    state.editDraft.username = e.target.value;
});
document.getElementById('editBio')?.addEventListener('input', (e) => {
    state.editDraft.bio = e.target.value;
    updateBioCounter();
});
document.getElementById('avatarSearchInput')?.addEventListener('input', renderAvatarsGrid);
document.getElementById('resetEditBtn')?.addEventListener('click', () => {
    initEditTab();
    showToast('Alterações descartadas.', 'info');
});

document.getElementById('editProfileForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!state.isViewingSelf || !state.currentUser) return;

    const isVip = Boolean(state.viewedProfile?.vip || state.viewedProfile?.vip_duo || state.ownProfile?.premium);
    if (!isVip && (isVipOnlyAvatarUrl(state.editDraft.photo_url) || isVipOnlyBorderUrl(state.editDraft.border_url))) {
        showToast('Avatares e bordas VIP exigem assinatura VIP ativa.', 'warn');
        return;
    }

    const btn = document.getElementById('saveProfileBtn');
    btn.disabled = true;
    btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Salvando...';

    try {
        const rawBg = String(state.editDraft.background_url || '').trim();
        const cleanBg = rawBg ? safeHttpUrl(rawBg) : '';

        const cleanUsername = document.getElementById('editUsername').value
            .trim()
            .replace(/^@+/, '')
            .toLowerCase();

        const cleanName = document.getElementById('editDisplayName').value.trim() || 'Usuário PK';
        const cleanBio = document.getElementById('editBio').value.trim();

        const { data: updated, error } = await supabase.rpc('update_own_social_profile', {
            p_display_name: cleanName,
            p_username: cleanUsername || null,
            p_bio: cleanBio,
            p_photo_url: state.editDraft.photo_url || '',
            p_border_url: state.editDraft.border_url || '',
            p_background_url: cleanBg
        });
        if (error) throw error;

        await supabase.auth.updateUser({
            data: {
                display_name: updated.display_name,
                avatar_url: updated.photo_url,
                border_url: updated.border_url,
                background_url: updated.background_url || '',
                bio: updated.bio
            }
        }).catch(() => {});

        state.viewedProfile = { ...state.viewedProfile, ...updated };
        state.ownProfile = { ...state.ownProfile, ...updated };
        invalidateOwnProfileCache(state.currentUser.id);
        writeOwnProfileCache(state.currentUser.id, state.ownProfile);

        try {
            const cached = JSON.parse(localStorage.getItem('currentUserProfile') || '{}');
            localStorage.setItem('currentUserProfile', JSON.stringify({
                ...cached,
                uid: state.currentUser.id,
                id: state.currentUser.id,
                displayName: updated.display_name,
                photoURL: updated.photo_url,
                background_url: updated.background_url || ''
            }));
        } catch (_) {}

        initGlobalAvatarSync();
        renderHeroAndStats();
        initEditTab();
        showToast('Perfil atualizado com sucesso!', 'success');
    } catch (err) {
        console.warn('Save profile error:', err);
        showToast(err?.message || 'Erro ao salvar alterações.', 'error');
    } finally {
        btn.disabled = false;
        btn.innerHTML = '<i class="fas fa-save"></i> Salvar Alterações';
    }
});

document.querySelectorAll('.pet-care-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
        const action = btn.dataset.petAction;
        if (!action) return;
        btn.disabled = true;
        try {
            const res = await careForPet(action);
            if (state.ownProfile?.pet_data && !state.ownProfile?.shared_pet_id) {
                state.ownProfile.pet_data = {
                    ...state.ownProfile.pet_data,
                    xp: res.xp ?? state.ownProfile.pet_data.xp,
                    level: res.level ?? state.ownProfile.pet_data.level,
                    happiness: res.happiness ?? state.ownProfile.pet_data.happiness,
                    energy: res.energy ?? state.ownProfile.pet_data.energy,
                    lastCareTime: Date.now()
                };
            }
            await loadAndRenderPetTab();
            showToast('Você cuidou do Faísca!', 'success');
        } catch (err) {
            showToast(err?.message || 'Aguarde alguns segundos antes de cuidar novamente.', 'warn');
        } finally {
            btn.disabled = false;
        }
    });
});

document.getElementById('petRenameBtn')?.addEventListener('click', async () => {
    const modal = await openModal({
        title: 'Renomear Mascote',
        message: 'Escolha um novo nome para o seu mascote (até 30 caracteres):',
        withInput: true,
        inputValue: document.getElementById('petDisplayName').textContent || 'Faísca',
        inputPlaceholder: 'Nome do mascote',
        confirmLabel: 'Salvar Nome'
    });
    if (!modal.confirmed) return;
    const newName = modal.value.trim();
    if (!newName) return;
    try {
        await careForPet('rename', newName);
        if (state.ownProfile?.pet_data) state.ownProfile.pet_data.name = newName;
        await loadAndRenderPetTab();
        showToast(`Mascote renomeado para ${newName}!`, 'success');
    } catch (err) {
        showToast(err?.message || 'Erro ao renomear mascote.', 'error');
    }
});

document.getElementById('toggleIptvPassBtn')?.addEventListener('click', () => {
    const inp = document.getElementById('iptvPassword');
    if (!inp) return;
    inp.type = inp.type === 'password' ? 'text' : 'password';
});

document.getElementById('iptvConfigForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = document.getElementById('saveIptvBtn');
    btn.disabled = true;
    try {
        await saveUserIptvConfig(supabase, state.currentUser, {
            username: document.getElementById('iptvUsername').value,
            password: document.getElementById('iptvPassword').value,
            host: document.getElementById('iptvHost').value,
            autoApply: document.getElementById('iptvAutoApply').checked
        });
        renderIptvTab();
        showToast('Credenciais IPTV salvas na sua conta!', 'success');
    } catch (err) {
        showToast(err?.message || 'Credenciais IPTV inválidas.', 'error');
    } finally {
        btn.disabled = false;
    }
});

document.getElementById('clearIptvBtn')?.addEventListener('click', async () => {
    try {
        await clearUserIptvConfig(supabase, state.currentUser);
        document.getElementById('iptvUsername').value = '';
        document.getElementById('iptvPassword').value = '';
        document.getElementById('iptvHost').value = '';
        renderIptvTab();
        showToast('Credenciais IPTV removidas.', 'info');
    } catch (err) {
        showToast(err?.message || 'Erro ao remover IPTV.', 'error');
    }
});

document.getElementById('changePasswordForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const np = document.getElementById('newPasswordInput').value;
    const cp = document.getElementById('confirmPasswordInput').value;
    if (np.length < 6) {
        showToast('A nova senha deve ter pelo menos 6 caracteres.', 'warn');
        return;
    }
    if (np !== cp) {
        showToast('As senhas não conferem.', 'warn');
        return;
    }
    const btn = document.getElementById('savePasswordBtn');
    btn.disabled = true;
    try {
        await updatePassword(np);
        document.getElementById('newPasswordInput').value = '';
        document.getElementById('confirmPasswordInput').value = '';
        showToast('Senha atualizada com sucesso!', 'success');
    } catch (err) {
        showToast(err?.message || 'Erro ao atualizar a senha.', 'error');
    } finally {
        btn.disabled = false;
    }
});

async function handleLogoutClick() {
    try {
        await logout();
    } catch (_) {}
    purgeLocalAuthState();
    window.location.replace('/login.html');
}
document.getElementById('headerLogoutBtn')?.addEventListener('click', handleLogoutClick);
document.getElementById('accountLogoutBtn')?.addEventListener('click', handleLogoutClick);

document.getElementById('deleteAccountBtn')?.addEventListener('click', async () => {
    const modal = await openModal({
        title: 'Excluir Conta Permanentemente',
        message: 'Esta ação é irreversível. Digite EXCLUIR abaixo para confirmar a exclusão da sua conta.',
        withInput: true,
        inputPlaceholder: 'Digite EXCLUIR',
        confirmLabel: 'Excluir Conta',
        danger: true
    });
    if (!modal.confirmed) return;
    if (modal.value.trim().toUpperCase() !== 'EXCLUIR') {
        showToast('Confirmação inválida. Digite EXCLUIR exatamente.', 'warn');
        return;
    }
    try {
        const { error } = await supabase.rpc('delete_own_account');
        if (error) throw error;
        await logout().catch(() => {});
        purgeLocalAuthState();
        window.location.replace('/login.html');
    } catch (err) {
        showToast(err?.message || 'Não foi possível excluir a conta.', 'error');
    }
});

async function loadNotifications() {
    if (!state.currentUser) return;
    try {
        const reqRes = await getPendingFriendRequestsCached(state.currentUser.id);
        const reqs = Array.isArray(reqRes?.data) ? reqRes.data : [];
        if (window.PKNotifications && typeof window.PKNotifications.setPendingFriendRequests === 'function') {
            window.PKNotifications.setPendingFriendRequests(reqs.length);
        }
    } catch (_) {
        if (window.PKNotifications && typeof window.PKNotifications.refresh === 'function') {
            window.PKNotifications.refresh({ force: false });
        }
    }
}

async function bootstrap() {
    const urlParams = new URLSearchParams(window.location.search);
    state.isRecoveryMode = /(?:#|&)type=recovery/i.test(window.location.hash || '') || urlParams.get('type') === 'recovery';

    let authRes = null;
    if (state.isRecoveryMode) {
        authRes = await new Promise((resolve) => {
            const timeout = setTimeout(() => resolve(null), 3500);
            const unsub = observeAuthState((user, session) => {
                if (user && session) {
                    clearTimeout(timeout);
                    unsub();
                    resolve({ authenticated: true, user, session });
                }
            });
        });
        if (!authRes) {
            authRes = await enforceProtectedAppPage();
        } else {
            const gate = typeof window.__pkClaimGateControl === 'function' ? window.__pkClaimGateControl() : null;
            if (gate) gate.unlock();
            document.documentElement.classList.remove('pk-auth-locked');
            document.getElementById('pkAuthGateOverlay')?.remove();
        }
    } else {
        authRes = await enforceProtectedAppPage();
    }

    if (!authRes || !authRes.authenticated || !authRes.user) return;

    state.currentUser = authRes.user;
    state.currentSession = authRes.session;
    state.ownProfile = authRes.profile || null;

    initGlobalAvatarSync({ waitForAuth: Promise.resolve(authRes) });
    loadNotifications();

    const targetUid = await resolveTargetUid(state.currentUser.id);
    if (!targetUid) {
        document.getElementById('profileContentRoot').classList.add('hidden');
        document.getElementById('profileNotFoundBox').classList.remove('hidden');
        return;
    }

    state.isViewingSelf = targetUid === state.currentUser.id;
    const loaded = await loadProfileAndActivity(targetUid);
    if (!loaded) {
        document.getElementById('profileContentRoot').classList.add('hidden');
        document.getElementById('profileNotFoundBox').classList.remove('hidden');
        return;
    }

    try { renderHeroAndStats(); } catch (err) { console.warn('Hero/stats render error:', err); }
    await Promise.allSettled([
        renderOverviewTab(),
        loadAndRenderFriendsTab()
    ]);

    if (state.isViewingSelf) {
        try { initEditTab(); } catch (err) { console.warn('Edit tab init error:', err); }
        loadAndRenderPetTab();
        try { renderIptvTab(); } catch (err) { console.warn('IPTV tab render error:', err); }
        try { renderAccountTab(); } catch (err) { console.warn('Account tab render error:', err); }

        const { tabParam } = getRouteContext();
        if (state.isRecoveryMode) {
            switchTab('account', false);
            document.getElementById('newPasswordInput')?.focus();
        } else if (tabParam) {
            switchTab(tabParam, false);
        } else {
            switchTab('overview', false);
        }
    } else {
        switchTab('overview', false);
    }
}

bootstrap().catch((err) => {
    console.error('Erro ao inicializar perfil:', err);
});

import {
    supabase,
    getFallbackAvatar,
    invalidatePendingFriendRequestsCache,
    getPendingFriendRequestsCached
} from '/supabaseClient.js';
import {
    AVATAR_SECTIONS,
    AVATAR_BORDERS,
    PROFILE_COVERS,
    formatAvatarLabel
} from '/avatarsData.js';
import {
    getLevelFromXp,
    computeLocalPetDecay
} from '/mascoteService.js';
import {
    getManualUserIptvConfig,
    isVipAutoUnlocked
} from '/iptvConfig.js';
import {
    state,
    escapeHtml,
    safeHttpUrl,
    safeCssUrl,
    buildProfileUrl,
    formatHours,
    formatMemberDate,
    showToast,
    openModal,
    switchTab,
    loadProfileAndActivity
} from '/perfilHelpers.js';

export function renderHeroAndStats() {
    const p = state.viewedProfile;
    if (!p) return;

    const isVip = Boolean(p.vip || p.vip_duo || p.premium || (state.isViewingSelf && state.ownProfile?.premium));
    const isDuo = Boolean(p.vip_duo);
    const isAdmin = state.isViewingSelf && state.ownProfile?.role === 'admin';

    document.title = state.isViewingSelf ? 'PK FILMES - Meu Perfil' : `PK FILMES - ${p.display_name || 'Perfil'}`;

    const publicBackBar = document.getElementById('publicBackBar');
    const mobileNavPerfil = document.getElementById('mobileNavPerfilItem');
    if (state.isViewingSelf) {
        publicBackBar.classList.add('hidden');
        publicBackBar.classList.remove('flex');
        if (mobileNavPerfil) mobileNavPerfil.classList.add('active');
    } else {
        publicBackBar.classList.remove('hidden');
        publicBackBar.classList.add('flex');
        if (mobileNavPerfil) mobileNavPerfil.classList.remove('active');
    }

    document.querySelectorAll('.self-only-tab').forEach((el) => {
        el.classList.toggle('hidden', !state.isViewingSelf);
    });

    const coverEl = document.getElementById('heroCoverEl');
    const safeBg = safeCssUrl(p.background_url);
    coverEl.style.backgroundImage = safeBg ? `url("${safeBg}")` : '';

    const avatarEl = document.getElementById('heroAvatarImg');
    const safePhoto = safeHttpUrl(p.photo_url) || getFallbackAvatar(p.display_name || 'PK');
    avatarEl.src = safePhoto;
    avatarEl.alt = p.display_name || 'Avatar';
    avatarEl.onerror = () => {
        avatarEl.onerror = null;
        avatarEl.src = getFallbackAvatar(p.display_name || 'PK');
    };

    const borderEl = document.getElementById('heroBorderImg');
    const safeBorder = safeHttpUrl(p.border_url);
    if (safeBorder) {
        borderEl.src = safeBorder;
        borderEl.classList.remove('hidden');
    } else {
        borderEl.src = '';
        borderEl.classList.add('hidden');
    }

    document.getElementById('heroDisplayName').textContent = p.display_name || 'Usuário PK';
    document.getElementById('heroVipBadge').classList.toggle('hidden', !isVip);
    document.getElementById('heroDuoBadge').classList.toggle('hidden', !isDuo);
    document.getElementById('heroAdminBadge').classList.toggle('hidden', !isAdmin);

    const usernameEl = document.getElementById('heroUsername');
    if (p.username) {
        usernameEl.textContent = `@${p.username}`;
        usernameEl.classList.remove('hidden');
    } else {
        usernameEl.classList.add('hidden');
    }

    const level = Math.max(Number(p.level) || 1, Number(state.activityData?.level) || 1);
    document.getElementById('heroLevelNum').textContent = String(level);
    document.getElementById('heroMemberSince').innerHTML = `<i class="far fa-calendar-alt text-zinc-500"></i> Membro desde ${escapeHtml(formatMemberDate(p.created_at))}`;
    document.getElementById('heroBio').textContent = p.bio || 'Sem biografia definida.';

    const historyArr = Array.isArray(state.activityData?.watched_history)
        ? state.activityData.watched_history
        : (Array.isArray(p.watched_history) ? p.watched_history : []);
    const watchSec = Math.max(Number(p.watch_time_seconds) || 0, Number(state.activityData?.watch_time_seconds) || 0);
    const moviesCount = Math.max(Number(p.movies_count) || 0, Number(state.activityData?.movies_count) || 0, historyArr.length);

    document.getElementById('statMoviesCount').textContent = String(moviesCount);
    document.getElementById('statWatchHours').textContent = formatHours(watchSec);
    document.getElementById('statFriendsCount').textContent = String(Number(p.friends_count) || 0);
    document.getElementById('statRoomsCount').textContent = String(Number(p.rooms_created_count) || 0);
    document.getElementById('statFavCategory').textContent = state.activityData?.favorite_category || 'Cinema';

    const extraVal = document.getElementById('statExtraValue');
    const extraLabel = document.getElementById('statExtraLabel');
    if (extraVal && extraLabel) {
        if (state.isViewingSelf) {
            extraVal.textContent = String(Number(p.tickets) || 0);
            extraLabel.textContent = 'Fichas Party';
        } else {
            extraVal.textContent = `Nv. ${level}`;
            extraLabel.textContent = 'Nível PK';
        }
    }

    renderHeroActionButtons();
}

export function renderHeroActionButtons() {
    const box = document.getElementById('heroActionButtons');
    if (!box || !state.viewedProfile) return;

    if (state.isViewingSelf) {
        const isVip = Boolean(state.viewedProfile.vip || state.viewedProfile.vip_duo || state.ownProfile?.premium);
        box.innerHTML = `
            <button type="button" id="heroEditProfileBtn" class="pk-btn-secondary">
                <i class="fas fa-pen"></i> Editar Perfil
            </button>
            <button type="button" id="heroCopyLinkBtn" class="pk-btn-secondary">
                <i class="fas fa-share-alt"></i> Compartilhar
            </button>
            ${!isVip ? `<a href="/vip.html" class="pk-btn-vip"><i class="fas fa-crown"></i> Seja VIP</a>` : ''}
        `;
        document.getElementById('heroEditProfileBtn')?.addEventListener('click', () => switchTab('edit', true));
        document.getElementById('heroCopyLinkBtn')?.addEventListener('click', copyPublicProfileLink);
        return;
    }

    const p = state.viewedProfile;
    let friendButtonsHtml = '';
    if (p.is_friend) {
        friendButtonsHtml = `
            <a href="/pkparty.html" class="pk-btn-primary">
                <i class="fas fa-tv"></i> Assistir Junto
            </a>
            <button type="button" id="publicRemoveFriendBtn" class="pk-btn-secondary text-red-300">
                <i class="fas fa-user-minus"></i> Desfazer Amizade
            </button>
        `;
    } else if (p.friend_request_received) {
        friendButtonsHtml = `
            <button type="button" id="publicAcceptReqBtn" class="pk-btn-primary">
                <i class="fas fa-check"></i> Aceitar Amizade
            </button>
            <button type="button" id="publicDeclineReqBtn" class="pk-btn-secondary">
                Recusar
            </button>
        `;
    } else if (p.friend_request_sent) {
        friendButtonsHtml = `
            <button type="button" id="publicCancelReqBtn" class="pk-btn-secondary">
                <i class="fas fa-clock text-amber-400"></i> Solicitação Enviada
            </button>
        `;
    } else {
        friendButtonsHtml = `
            <button type="button" id="publicAddFriendBtn" class="pk-btn-primary">
                <i class="fas fa-user-plus"></i> Adicionar Amigo
            </button>
        `;
    }

    box.innerHTML = `
        ${friendButtonsHtml}
        <button type="button" id="heroCopyLinkBtn" class="pk-btn-secondary" title="Copiar link do perfil">
            <i class="fas fa-link"></i>
        </button>
    `;

    document.getElementById('heroCopyLinkBtn')?.addEventListener('click', copyPublicProfileLink);
    document.getElementById('publicAddFriendBtn')?.addEventListener('click', () => handlePublicFriendAction('send'));
    document.getElementById('publicCancelReqBtn')?.addEventListener('click', () => handlePublicFriendAction('cancel'));
    document.getElementById('publicAcceptReqBtn')?.addEventListener('click', () => handlePublicFriendAction('accept'));
    document.getElementById('publicDeclineReqBtn')?.addEventListener('click', () => handlePublicFriendAction('decline'));
    document.getElementById('publicRemoveFriendBtn')?.addEventListener('click', () => handlePublicFriendAction('remove'));
}

async function copyPublicProfileLink() {
    if (!state.viewedProfile) return;
    const path = buildProfileUrl(state.viewedProfile.id, state.viewedProfile.display_name, state.viewedProfile.username);
    const fullUrl = window.location.origin + path;
    try {
        await navigator.clipboard.writeText(fullUrl);
        showToast('Link do perfil copiado!', 'success');
    } catch (_) {
        showToast(fullUrl, 'info');
    }
}

async function handlePublicFriendAction(action) {
    if (!state.viewedProfile || !state.currentUser) return;
    const targetId = state.viewedProfile.id;
    try {
        if (action === 'send') {
            const { error } = await supabase.from('friend_requests').insert({
                sender_id: state.currentUser.id,
                recipient_id: targetId,
                status: 'pending'
            });
            if (error && error.code !== '23505') throw error;
            state.viewedProfile.friend_request_sent = true;
            showToast('Solicitação de amizade enviada!', 'success');
        } else if (action === 'cancel') {
            const { error } = await supabase
                .from('friend_requests')
                .delete()
                .eq('sender_id', state.currentUser.id)
                .eq('recipient_id', targetId);
            if (error) throw error;
            state.viewedProfile.friend_request_sent = false;
            showToast('Solicitação cancelada.', 'info');
        } else if (action === 'accept') {
            const { error } = await supabase.rpc('accept_friend_request', { p_sender_id: targetId });
            if (error) throw error;
            state.viewedProfile.friend_request_received = false;
            state.viewedProfile.is_friend = true;
            state.viewedProfile.friends_count = (Number(state.viewedProfile.friends_count) || 0) + 1;
            invalidatePendingFriendRequestsCache(state.currentUser.id);
            showToast(`Você e ${state.viewedProfile.display_name} agora são amigos!`, 'success');
        } else if (action === 'decline') {
            const { error } = await supabase.rpc('decline_friend_request', { p_sender_id: targetId });
            if (error) throw error;
            state.viewedProfile.friend_request_received = false;
            invalidatePendingFriendRequestsCache(state.currentUser.id);
            showToast('Solicitação recusada.', 'info');
        } else if (action === 'remove') {
            const modal = await openModal({
                title: 'Desfazer amizade',
                message: `Remover ${state.viewedProfile.display_name || 'este usuário'} da sua lista de amigos?`,
                confirmLabel: 'Remover',
                danger: true
            });
            if (!modal.confirmed) return;
            const { error } = await supabase.rpc('remove_friendship', { p_friend_id: targetId });
            if (error) throw error;
            state.viewedProfile.is_friend = false;
            state.viewedProfile.friends_count = Math.max(0, (Number(state.viewedProfile.friends_count) || 1) - 1);
            showToast('Amizade removida.', 'info');
        }
        renderHeroAndStats();
    } catch (err) {
        console.warn('Friend action error:', err);
        showToast(err?.message || 'Não foi possível completar a ação.', 'error');
    }
}

export async function renderOverviewTab() {
    const p = state.viewedProfile;
    if (!p) return;

    const quotaBanner = document.getElementById('quotaBanner');
    if (state.isViewingSelf) {
        quotaBanner.classList.remove('hidden');
        try {
            const { data: q } = await supabase.rpc('get_daily_room_quota');
            if (q) {
                const titleEl = document.getElementById('quotaTitle');
                const subEl = document.getElementById('quotaSubtitle');
                const vipCta = document.getElementById('quotaVipCta');
                if (q.is_vip) {
                    titleEl.textContent = 'Salas PK Party Ilimitadas (VIP Ativo)';
                    subEl.textContent = `Você pode criar quantas salas quiser hoje • Fichas extras: ${Number(q.tickets) || 0}`;
                    vipCta.classList.add('hidden');
                } else {
                    titleEl.textContent = `Cota Diária PK Party: ${q.remaining} de ${q.limit} disponíveis hoje`;
                    subEl.textContent = `Você já criou ${q.used} sala(s) hoje • Fichas extras disponíveis: ${Number(q.tickets) || 0}`;
                    vipCta.classList.remove('hidden');
                }
            }
        } catch (_) {
            quotaBanner.classList.add('hidden');
        }
    } else {
        quotaBanner.classList.add('hidden');
    }

    const historyGrid = document.getElementById('watchedHistoryGrid');
    const historyList = Array.isArray(state.activityData?.watched_history)
        ? state.activityData.watched_history
        : (Array.isArray(p.watched_history) ? p.watched_history : []);

    if (historyList.length === 0) {
        historyGrid.innerHTML = `<div class="col-span-full text-sm text-zinc-500 py-6 text-center">Nenhum título assistido recentemente.</div>`;
    } else {
        historyGrid.innerHTML = historyList.slice(0, 12).map((item) => {
            const id = String(item?.id || '').trim();
            const title = escapeHtml(item?.nome || item?.title || 'Título');
            const cat = escapeHtml(item?.categoria || (item?.isSerie ? 'Série' : 'Filme'));
            const capa = safeHttpUrl(item?.capa);
            const href = id ? `/detalhes.html?id=${encodeURIComponent(id)}` : '/catalogo.html';
            return `
                <a href="${href}" class="pk-poster-card group block text-decoration-none">
                    <div class="aspect-[2/3] w-full bg-zinc-900 overflow-hidden">
                        ${capa
                            ? `<img src="${capa}" alt="${title}" loading="lazy" class="w-full h-full object-cover group-hover:scale-105 transition duration-300">`
                            : `<div class="w-full h-full flex items-center justify-center text-zinc-600"><i class="fas fa-film text-2xl"></i></div>`}
                    </div>
                    <div class="p-2.5 space-y-0.5">
                        <div class="text-xs font-bold text-white truncate">${title}</div>
                        <div class="text-[10px] text-zinc-400 truncate">${cat}</div>
                    </div>
                </a>
            `;
        }).join('');
    }

    const favGrid = document.getElementById('favoritesGrid');
    const favList = Array.isArray(state.activityData?.favorites) ? state.activityData.favorites : [];
    document.getElementById('favoritesCountLabel').textContent = `${favList.length} ${favList.length === 1 ? 'item' : 'itens'}`;

    if (favList.length === 0) {
        favGrid.innerHTML = `<div class="col-span-full text-sm text-zinc-500 py-6 text-center">Nenhum favorito salvo ainda.</div>`;
    } else {
        favGrid.innerHTML = favList.slice(0, 18).map((item) => {
            const id = String(item?.id || '').trim();
            const title = escapeHtml(item?.nome || 'Título');
            const cat = escapeHtml(item?.categoria || '');
            const capa = safeHttpUrl(item?.capa);
            const href = id ? `/detalhes.html?id=${encodeURIComponent(id)}` : '/catalogo.html';
            return `
                <div class="pk-poster-card group">
                    <a href="${href}" class="block">
                        <div class="aspect-[2/3] w-full bg-zinc-900 overflow-hidden">
                            ${capa
                                ? `<img src="${capa}" alt="${title}" loading="lazy" class="w-full h-full object-cover group-hover:scale-105 transition duration-300">`
                                : `<div class="w-full h-full flex items-center justify-center text-zinc-600"><i class="fas fa-bookmark text-2xl"></i></div>`}
                        </div>
                        <div class="p-2.5 space-y-0.5">
                            <div class="text-xs font-bold text-white truncate">${title}</div>
                            <div class="text-[10px] text-zinc-400 truncate">${cat || 'Favorito'}</div>
                        </div>
                    </a>
                    ${state.isViewingSelf ? `
                        <button type="button" data-remove-fav-id="${escapeHtml(id)}" title="Remover dos favoritos"
                            class="remove-fav-btn absolute top-2 right-2 w-7 h-7 rounded-full bg-black/75 hover:bg-red-600 text-white text-xs flex items-center justify-center border border-white/15 transition">
                            <i class="fas fa-times"></i>
                        </button>
                    ` : ''}
                </div>
            `;
        }).join('');

        favGrid.querySelectorAll('.remove-fav-btn').forEach((btn) => {
            btn.addEventListener('click', async (e) => {
                e.preventDefault();
                e.stopPropagation();
                const rmId = btn.dataset.removeFavId;
                const nextFavs = favList.filter((f) => String(f?.id || '') !== rmId);
                try {
                    const { data, error } = await supabase.rpc('set_profile_favorites', { p_favorites: nextFavs });
                    if (error) throw error;
                    state.activityData.favorites = data?.favorites || nextFavs;
                    renderOverviewTab();
                    showToast('Removido dos favoritos.', 'info');
                } catch (_) {
                    showToast('Erro ao atualizar favoritos.', 'error');
                }
            });
        });
    }

    const roomsGrid = document.getElementById('roomsHistoryGrid');
    const roomsList = Array.isArray(state.activityData?.rooms_created) && state.activityData.rooms_created.length > 0
        ? state.activityData.rooms_created
        : (Array.isArray(p.rooms_created) ? p.rooms_created : []);

    if (roomsList.length === 0) {
        roomsGrid.innerHTML = `<div class="col-span-full text-sm text-zinc-500 py-6 text-center">Nenhuma sala PK Party criada ainda.</div>`;
    } else {
        roomsGrid.innerHTML = roomsList.slice(0, 6).map((room) => {
            const name = escapeHtml(room?.name || 'Sala PK Party');
            const code = String(room?.code || '').trim();
            const isPrivate = Boolean(room?.is_private);
            const isLive = Boolean(room?.is_live || room?.is_active);
            const mediaTitle = escapeHtml(room?.media_title || '');
            const canEnter = Boolean(code && (!isPrivate || state.isViewingSelf));
            const targetHref = canEnter ? `/pkparty.html?room=${encodeURIComponent(code)}` : '/pkparty.html';

            return `
                <a href="${targetHref}" class="pk-card p-4 flex items-center justify-between gap-3 hover:border-white/25 transition">
                    <div class="min-w-0 space-y-1">
                        <div class="flex items-center gap-2">
                            <span class="text-sm font-bold text-white truncate">${name}</span>
                            ${isLive ? `<span class="px-2 py-0.5 rounded text-[10px] font-extrabold uppercase bg-red-600 text-white">Ao Vivo</span>` : ''}
                            ${isPrivate ? `<i class="fas fa-lock text-xs text-zinc-500" title="Sala privada"></i>` : ''}
                        </div>
                        <div class="text-xs text-zinc-400 truncate">
                            ${mediaTitle ? `Assistindo: ${mediaTitle}` : (code && !isPrivate ? `Código: ${escapeHtml(code)}` : 'Sessão PK Party')}
                        </div>
                    </div>
                    <i class="fas fa-chevron-right text-zinc-500 text-xs shrink-0"></i>
                </a>
            `;
        }).join('');
    }
}

export function initEditTab() {
    if (!state.isViewingSelf || !state.viewedProfile) return;
    const p = state.viewedProfile;
    state.editDraft = {
        display_name: p.display_name || '',
        username: p.username || '',
        bio: p.bio || '',
        photo_url: p.photo_url || '',
        border_url: p.border_url || '',
        background_url: p.background_url || ''
    };

    const nameEl = document.getElementById('editDisplayName');
    const userEl = document.getElementById('editUsername');
    const bioEl = document.getElementById('editBio');
    if (nameEl) nameEl.value = state.editDraft.display_name;
    if (userEl) userEl.value = state.editDraft.username;
    if (bioEl) bioEl.value = state.editDraft.bio;
    updateBioCounter();
    updateEditPreview();
    renderCoversPicker();
    renderBordersPicker();
    renderAvatarCategories();
    renderAvatarsGrid();
}

export function updateBioCounter() {
    const val = document.getElementById('editBio')?.value || '';
    const counter = document.getElementById('editBioCounter');
    if (counter) counter.textContent = `${val.length}/300`;
}

export function updateEditPreview() {
    const isVip = Boolean(state.viewedProfile?.vip || state.viewedProfile?.vip_duo || state.ownProfile?.premium);
    document.getElementById('editVipUpsellBtn')?.classList.toggle('hidden', isVip);

    const previewCard = document.getElementById('editPreviewCard');
    if (previewCard) {
        const safeBg = safeCssUrl(state.editDraft.background_url);
        previewCard.style.backgroundImage = safeBg ? `url("${safeBg}")` : '';
    }

    const avatarEl = document.getElementById('editPreviewAvatar');
    const safePhoto = safeHttpUrl(state.editDraft.photo_url) || getFallbackAvatar(state.editDraft.display_name || 'PK');
    if (avatarEl) avatarEl.src = safePhoto;

    const borderEl = document.getElementById('editPreviewBorder');
    const safeBorder = safeHttpUrl(state.editDraft.border_url);
    if (borderEl) {
        if (safeBorder) {
            borderEl.src = safeBorder;
            borderEl.classList.remove('hidden');
        } else {
            borderEl.src = '';
            borderEl.classList.add('hidden');
        }
    }

    const namePreviewEl = document.getElementById('editPreviewName');
    if (namePreviewEl) namePreviewEl.textContent = state.editDraft.display_name || 'Usuário PK';

    const foundBorder = AVATAR_BORDERS.find((b) => b.url === state.editDraft.border_url);
    const borderLabelEl = document.getElementById('editPreviewBorderLabel');
    if (borderLabelEl) {
        borderLabelEl.textContent = foundBorder
            ? foundBorder.label
            : (state.editDraft.border_url ? 'Borda personalizada' : 'Sem borda animada');
    }

    const foundCover = PROFILE_COVERS.find((c) => c.url === state.editDraft.background_url);
    const coverLabelEl = document.getElementById('editPreviewCoverLabel');
    if (coverLabelEl) {
        coverLabelEl.textContent = foundCover
            ? foundCover.label
            : (state.editDraft.background_url ? 'Fundo personalizado' : 'Fundo padrão escuro');
    }
}

function renderCoversPicker() {
    const grid = document.getElementById('coversPickerGrid');
    if (!grid) return;

    const noneHtml = `
        <button type="button" class="pk-cover-tile ${!state.editDraft.background_url ? 'selected' : ''}" data-cover-url="" title="Fundo padrão escuro">
            <span class="text-[11px] font-bold text-zinc-400">Nenhum</span>
        </button>
    `;

    const itemsHtml = PROFILE_COVERS.map((c) => {
        const selected = state.editDraft.background_url === c.url;
        return `
            <button type="button" class="pk-cover-tile ${selected ? 'selected' : ''}" data-cover-url="${escapeHtml(c.url)}" title="${escapeHtml(c.label)}" aria-label="${escapeHtml(c.label)}">
                <img src="${escapeHtml(c.url)}" alt="${escapeHtml(c.label)}" loading="lazy" referrerpolicy="no-referrer">
            </button>
        `;
    }).join('');

    grid.innerHTML = noneHtml + itemsHtml;
    grid.querySelectorAll('.pk-cover-tile').forEach((btn) => {
        btn.addEventListener('click', () => {
            state.editDraft.background_url = btn.dataset.coverUrl || '';
            updateEditPreview();
            renderCoversPicker();
        });
    });
}

function renderBordersPicker() {
    const grid = document.getElementById('bordersPickerGrid');
    if (!grid) return;
    const isVip = Boolean(state.viewedProfile?.vip || state.viewedProfile?.vip_duo || state.ownProfile?.premium);

    const noneHtml = `
        <button type="button" class="pk-border-tile ${!state.editDraft.border_url ? 'selected' : ''}" data-border-url="" title="Sem borda">
            <span class="text-[11px] font-bold text-zinc-400">Nenhuma</span>
        </button>
    `;

    const itemsHtml = AVATAR_BORDERS.map((b) => {
        const locked = Boolean(b.vipOnly && !isVip);
        const selected = state.editDraft.border_url === b.url;
        return `
            <button type="button" class="pk-border-tile ${selected ? 'selected' : ''}" data-border-url="${escapeHtml(b.url)}" data-locked="${locked ? '1' : '0'}" title="${escapeHtml(b.label)}">
                <img src="${escapeHtml(b.url)}" alt="${escapeHtml(b.label)}" loading="lazy" class="w-full h-full object-contain">
                ${b.vipOnly ? `<span class="absolute top-1 right-1 px-1 py-0.2 rounded text-[8px] font-extrabold ${locked ? 'bg-amber-400 text-black' : 'bg-amber-400/20 text-amber-300'}">${locked ? '<i class="fas fa-lock"></i> VIP' : 'VIP'}</span>` : ''}
            </button>
        `;
    }).join('');

    grid.innerHTML = noneHtml + itemsHtml;
    grid.querySelectorAll('.pk-border-tile').forEach((btn) => {
        btn.addEventListener('click', () => {
            if (btn.dataset.locked === '1') {
                showToast('Esta borda animada é exclusiva para membros VIP.', 'warn');
                return;
            }
            state.editDraft.border_url = btn.dataset.borderUrl || '';
            updateEditPreview();
            renderBordersPicker();
        });
    });
}

function renderAvatarCategories() {
    const bar = document.getElementById('avatarCategoryTabs');
    if (!bar) return;

    bar.innerHTML = AVATAR_SECTIONS.map((sec) => {
        const active = sec.id === state.selectedAvatarSection;
        return `
            <button type="button" data-avatar-sec="${escapeHtml(sec.id)}"
                class="px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap border transition ${active ? 'bg-white text-black border-white font-bold' : 'bg-zinc-900 text-zinc-300 border-white/10 hover:border-white/25'}">
                ${escapeHtml(sec.title)}
                ${sec.vipOnly ? `<i class="fas fa-crown ml-1 ${active ? 'text-amber-600' : 'text-amber-400'}"></i>` : ''}
            </button>
        `;
    }).join('');

    bar.querySelectorAll('button[data-avatar-sec]').forEach((btn) => {
        btn.addEventListener('click', () => {
            state.selectedAvatarSection = btn.dataset.avatarSec;
            renderAvatarCategories();
            renderAvatarsGrid();
        });
    });
}

export function renderAvatarsGrid() {
    const grid = document.getElementById('avatarsPickerGrid');
    if (!grid) return;
    const query = (document.getElementById('avatarSearchInput')?.value || '').trim().toLowerCase();
    const isVip = Boolean(state.viewedProfile?.vip || state.viewedProfile?.vip_duo || state.ownProfile?.premium);

    let entries = [];
    if (query) {
        AVATAR_SECTIONS.forEach((sec) => {
            sec.urls.forEach((url) => {
                const label = formatAvatarLabel(url);
                if (label.toLowerCase().includes(query) || sec.title.toLowerCase().includes(query)) {
                    entries.push({ url, label, vipOnly: Boolean(sec.vipOnly) });
                }
            });
        });
    } else {
        const sec = AVATAR_SECTIONS.find((s) => s.id === state.selectedAvatarSection) || AVATAR_SECTIONS[0];
        if (sec) {
            entries = sec.urls.map((url) => ({
                url,
                label: formatAvatarLabel(url),
                vipOnly: Boolean(sec.vipOnly)
            }));
        }
    }

    if (entries.length === 0) {
        grid.innerHTML = `<div class="col-span-full text-xs text-zinc-500 py-8 text-center">Nenhum avatar encontrado.</div>`;
        return;
    }

    grid.innerHTML = entries.map((item) => {
        const locked = Boolean(item.vipOnly && !isVip);
        const selected = state.editDraft.photo_url === item.url;
        return `
            <button type="button" class="pk-avatar-tile ${selected ? 'selected' : ''}" data-avatar-url="${escapeHtml(item.url)}" data-locked="${locked ? '1' : '0'}" title="${escapeHtml(item.label)}">
                <img src="${escapeHtml(item.url)}" alt="${escapeHtml(item.label)}" loading="lazy">
                ${locked ? `<div class="absolute inset-0 bg-black/55 flex items-center justify-center"><span class="px-1.5 py-0.5 rounded bg-amber-400 text-black text-[9px] font-extrabold"><i class="fas fa-lock mr-0.5"></i> VIP</span></div>` : ''}
            </button>
        `;
    }).join('');

    grid.querySelectorAll('.pk-avatar-tile').forEach((btn) => {
        btn.addEventListener('click', () => {
            if (btn.dataset.locked === '1') {
                showToast('Este avatar pertence a uma coleção VIP.', 'warn');
                return;
            }
            state.editDraft.photo_url = btn.dataset.avatarUrl || '';
            updateEditPreview();
            renderAvatarsGrid();
        });
    });
}

function renderPetSvgFallback(container, level) {
    const colors = ['#f59e0b', '#ef4444', '#a855f7', '#fbbf24'];
    const color = colors[Math.min(Math.max(0, level), 3)];
    container.innerHTML = `
        <div class="w-24 h-24 rounded-full flex items-center justify-center border-2" style="border-color: ${color}; background: radial-gradient(circle, ${color}33, transparent);">
            <i class="fas fa-dragon text-4xl" style="color: ${color};"></i>
        </div>
    `;
}

export async function loadAndRenderPetTab() {
    if (!state.isViewingSelf || !state.currentUser) return;

    let petState = {
        name: 'Faísca',
        xp: 0,
        level: 0,
        happiness: 80,
        energy: 80,
        lastCareTime: Date.now(),
        shared: false
    };

    const sharedId = state.ownProfile?.shared_pet_id || state.viewedProfile?.shared_pet_id;
    if (sharedId) {
        const { data: sharedRow } = await supabase
            .from('shared_pets')
            .select('*')
            .eq('id', sharedId)
            .maybeSingle();
        if (sharedRow) {
            const decayed = computeLocalPetDecay(sharedRow).petData;
            petState = {
                name: sharedRow.name || 'Faísca',
                xp: Number(sharedRow.xp) || 0,
                level: Number(sharedRow.level) || 0,
                happiness: decayed.happiness,
                energy: decayed.energy,
                shared: true
            };
        }
    } else if (state.ownProfile?.pet_data) {
        const decayed = computeLocalPetDecay(state.ownProfile.pet_data).petData;
        petState = {
            name: decayed.name || 'Faísca',
            xp: Number(decayed.xp) || 0,
            level: Number(decayed.level) || 0,
            happiness: decayed.happiness,
            energy: decayed.energy,
            shared: false
        };
    }

    const lvlObj = getLevelFromXp(petState.xp);
    document.getElementById('petDisplayName').textContent = petState.name;
    document.getElementById('petSharedBadge').classList.toggle('hidden', !petState.shared);
    document.getElementById('petLevelTitle').textContent = lvlObj.title;
    document.getElementById('petDescription').textContent = lvlObj.description;

    const xpText = lvlObj.level === 3
        ? `${petState.xp} XP (MÁXIMO)`
        : `${petState.xp} / ${lvlObj.maxXp} XP`;
    const xpRange = Math.max(1, lvlObj.maxXp - lvlObj.minXp);
    const xpPct = lvlObj.level === 3
        ? 100
        : Math.min(100, Math.max(0, Math.round(((petState.xp - lvlObj.minXp) / xpRange) * 100)));

    document.getElementById('petXpLabel').textContent = xpText;
    document.getElementById('petXpBar').style.width = `${xpPct}%`;
    document.getElementById('petHappinessLabel').textContent = `${petState.happiness}%`;
    document.getElementById('petHappinessBar').style.width = `${petState.happiness}%`;
    document.getElementById('petEnergyLabel').textContent = `${petState.energy}%`;
    document.getElementById('petEnergyBar').style.width = `${petState.energy}%`;

    const stage = document.getElementById('petLottieStage');
    if (stage && stage.dataset.lottieSrc !== lvlObj.lottieSrc) {
        stage.dataset.lottieSrc = lvlObj.lottieSrc;
        stage.innerHTML = '';
        try {
            const dot = document.createElement('dotlottie-wc');
            dot.setAttribute('src', lvlObj.lottieSrc);
            dot.setAttribute('autoplay', '');
            dot.setAttribute('loop', '');
            dot.style.cssText = 'width: 100%; height: 100%; display: block;';
            dot.addEventListener('error', () => renderPetSvgFallback(stage, lvlObj.level));
            stage.appendChild(dot);
        } catch (_) {
            renderPetSvgFallback(stage, lvlObj.level);
        }
    }

    renderVipDuoPanel();
    loadPetActivities(sharedId);
}

async function loadPetActivities(sharedId) {
    const listEl = document.getElementById('petActivitiesList');
    if (!listEl) return;
    try {
        let query = supabase
            .from('pet_activities')
            .select('activity_text, created_at')
            .order('created_at', { ascending: false })
            .limit(10);
        if (sharedId) {
            query = query.eq('shared_pet_id', sharedId);
        } else {
            query = query.eq('user_id', state.currentUser.id);
        }
        const { data, error } = await query;
        if (error || !Array.isArray(data) || data.length === 0) {
            listEl.innerHTML = `<div class="text-zinc-500 py-3">Nenhuma atividade registrada ainda.</div>`;
            return;
        }
        listEl.innerHTML = data.map((row) => {
            const timeStr = row.created_at
                ? new Date(row.created_at).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
                : '';
            return `
                <div class="pk-card px-3 py-2 flex items-center justify-between gap-2">
                    <span class="text-zinc-200">${escapeHtml(row.activity_text)}</span>
                    <span class="text-[10px] text-zinc-500 shrink-0">${escapeHtml(timeStr)}</span>
                </div>
            `;
        }).join('');
    } catch (_) {
        listEl.innerHTML = `<div class="text-zinc-500 py-3">Sem registros recentes.</div>`;
    }
}

function renderVipDuoPanel() {
    const box = document.getElementById('vipDuoPanelBody');
    if (!box || !state.viewedProfile) return;
    const isDuo = Boolean(state.viewedProfile.vip_duo || state.ownProfile?.vip_duo);

    if (!isDuo) {
        box.innerHTML = `
            <p class="text-xs sm:text-sm text-zinc-400">
                Com o plano <strong>VIP Duo</strong>, você vincula uma segunda conta para dividir a guarda e o XP do Mascote Faísca e liberar benefícios para dois.
            </p>
            <a href="/vip.html" class="pk-btn-vip w-full text-xs">
                <i class="fas fa-crown"></i> Conhecer VIP Duo
            </a>
        `;
        return;
    }

    if (state.viewedProfile.partner_uid) {
        const partnerUrl = buildProfileUrl(state.viewedProfile.partner_uid, state.viewedProfile.partner_name);
        box.innerHTML = `
            <div class="pk-card p-3.5 flex items-center justify-between gap-3">
                <div class="min-w-0">
                    <div class="text-[11px] uppercase tracking-wider font-bold text-purple-300">Parceiro(a) Vinculado(a)</div>
                    <a href="${partnerUrl}" class="text-sm font-bold text-white hover:underline truncate block">
                        ${escapeHtml(state.viewedProfile.partner_name || 'Parceiro VIP Duo')}
                    </a>
                </div>
                <button type="button" id="unlinkDuoBtn" class="pk-btn-secondary text-xs text-red-300 py-1.5 px-3 min-h-[34px]">
                    Desvincular
                </button>
            </div>
        `;
        document.getElementById('unlinkDuoBtn')?.addEventListener('click', async () => {
            const modal = await openModal({
                title: 'Desvincular Parceiro Duo',
                message: 'Desvincular sua conta encerrará o compartilhamento do mascote atual.',
                confirmLabel: 'Desvincular',
                danger: true
            });
            if (!modal.confirmed) return;
            try {
                const { error } = await supabase.rpc('unlink_vip_duo_partner');
                if (error) throw error;
                await loadProfileAndActivity(state.currentUser.id);
                loadAndRenderPetTab();
                showToast('Parceiro desvinculado.', 'info');
            } catch (err) {
                showToast(err?.message || 'Erro ao desvincular parceiro.', 'error');
            }
        });
        return;
    }

    box.innerHTML = `
        <p class="text-xs text-zinc-400">Seu VIP Duo está ativo! Informe o e-mail da outra conta VIP Duo para vincular:</p>
        <form id="linkDuoForm" class="flex gap-2">
            <input id="duoPartnerEmailInput" type="email" required class="pk-input text-xs py-2" placeholder="email.parceiro@exemplo.com">
            <button type="submit" class="pk-btn-primary text-xs px-4 shrink-0">Vincular</button>
        </form>
    `;
    document.getElementById('linkDuoForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const email = document.getElementById('duoPartnerEmailInput').value.trim();
        if (!email) return;
        try {
            const { error } = await supabase.rpc('link_vip_duo_partner', {
                p_partner_email: email,
                p_partner_id: null
            });
            if (error) throw error;
            await loadProfileAndActivity(state.currentUser.id);
            loadAndRenderPetTab();
            showToast('Conta VIP Duo vinculada com sucesso!', 'success');
        } catch (err) {
            showToast(err?.message || 'Não foi possível vincular parceiro.', 'error');
        }
    });
}

export async function loadAndRenderFriendsTab() {
    const targetUid = state.viewedProfile?.id;
    if (!targetUid) return;

    const titleEl = document.getElementById('friendsSectionTitle');
    titleEl.textContent = state.isViewingSelf ? 'Meus Amigos' : `Amigos de ${state.viewedProfile.display_name || 'Usuário'}`;

    const pendingCard = document.getElementById('pendingRequestsCard');
    const pendingGrid = document.getElementById('pendingRequestsGrid');
    if (state.isViewingSelf) {
        try {
            const reqRes = await getPendingFriendRequestsCached(state.currentUser.id, { forceRefresh: true });
            const reqs = Array.isArray(reqRes?.data) ? reqRes.data : [];
            if (reqs.length > 0) {
                pendingCard.classList.remove('hidden');
                document.getElementById('pendingRequestsCount').textContent = String(reqs.length);
                pendingGrid.innerHTML = reqs.map((req) => {
                    const sid = req.sender_id;
                    const name = escapeHtml(req.sender_name || 'Usuário PK');
                    const photo = safeHttpUrl(req.sender_photo) || getFallbackAvatar(req.sender_name || 'PK');
                    const url = buildProfileUrl(sid, req.sender_name);
                    return `
                        <div class="pk-card p-3.5 flex items-center justify-between gap-3">
                            <a href="${url}" class="flex items-center gap-3 min-w-0">
                                <img src="${photo}" alt="${name}" class="w-11 h-11 rounded-full object-cover bg-zinc-800 shrink-0">
                                <div class="min-w-0">
                                    <div class="text-sm font-bold text-white truncate">${name}</div>
                                    <div class="text-[11px] text-zinc-400">Quer ser seu amigo</div>
                                </div>
                            </a>
                            <div class="flex items-center gap-1.5 shrink-0">
                                <button type="button" data-accept-uid="${escapeHtml(sid)}" class="accept-fr-btn px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold">
                                    Aceitar
                                </button>
                                <button type="button" data-decline-uid="${escapeHtml(sid)}" class="decline-fr-btn px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-300 text-xs font-semibold">
                                    Recusar
                                </button>
                            </div>
                        </div>
                    `;
                }).join('');

                pendingGrid.querySelectorAll('.accept-fr-btn').forEach((btn) => {
                    btn.addEventListener('click', async () => {
                        try {
                            const { error } = await supabase.rpc('accept_friend_request', { p_sender_id: btn.dataset.acceptUid });
                            if (error) throw error;
                            invalidatePendingFriendRequestsCache(state.currentUser.id);
                            await loadProfileAndActivity(state.currentUser.id);
                            renderHeroAndStats();
                            loadAndRenderFriendsTab();
                            showToast('Solicitação aceita!', 'success');
                        } catch (_) {
                            showToast('Erro ao aceitar solicitação.', 'error');
                        }
                    });
                });
                pendingGrid.querySelectorAll('.decline-fr-btn').forEach((btn) => {
                    btn.addEventListener('click', async () => {
                        try {
                            const { error } = await supabase.rpc('decline_friend_request', { p_sender_id: btn.dataset.declineUid });
                            if (error) throw error;
                            invalidatePendingFriendRequestsCache(state.currentUser.id);
                            loadAndRenderFriendsTab();
                            showToast('Solicitação recusada.', 'info');
                        } catch (_) {
                            showToast('Erro ao recusar solicitação.', 'error');
                        }
                    });
                });
            } else {
                pendingCard.classList.add('hidden');
            }
        } catch (_) {
            pendingCard.classList.add('hidden');
        }
    } else {
        pendingCard.classList.add('hidden');
    }

    const friendsGrid = document.getElementById('friendsListGrid');
    if (!friendsGrid) return;
    try {
        const { data: rows, error: fsErr } = await supabase
            .from('friendships')
            .select('friend_id')
            .eq('user_id', targetUid)
            .limit(100);
        if (fsErr) throw fsErr;
        const friendIds = (rows || []).map((r) => r.friend_id).filter(Boolean);
        if (friendIds.length === 0) {
            friendsGrid.innerHTML = `<div class="col-span-full text-sm text-zinc-500 py-6 text-center">Nenhum amigo conectado ainda.</div>`;
            return;
        }
        const { data: profiles, error: profErr } = await supabase.rpc('get_public_profiles', {
            p_ids: friendIds,
            p_search: null,
            p_limit: 100,
            p_offset: 0
        });
        if (profErr) throw profErr;
        const list = Array.isArray(profiles) ? profiles : [];
        if (list.length === 0) {
            friendsGrid.innerHTML = `<div class="col-span-full text-sm text-zinc-500 py-6 text-center">Nenhum amigo conectado ainda.</div>`;
            return;
        }
        friendsGrid.innerHTML = list.map((f) => {
            const name = escapeHtml(f.display_name || 'Membro PK');
            const photo = safeHttpUrl(f.photo_url) || getFallbackAvatar(f.display_name || 'PK');
            const url = buildProfileUrl(f.id, f.display_name, f.username);
            return `
                <div class="pk-card p-3.5 flex items-center justify-between gap-3">
                    <a href="${url}" class="flex items-center gap-3 min-w-0 flex-1">
                        <img src="${photo}" alt="${name}" class="w-11 h-11 rounded-full object-cover bg-zinc-800 shrink-0 border border-white/10">
                        <div class="min-w-0">
                            <div class="flex items-center gap-1.5">
                                <span class="text-sm font-bold text-white truncate">${name}</span>
                                ${f.vip ? `<i class="fas fa-crown text-[11px] text-amber-400"></i>` : ''}
                            </div>
                            <div class="text-xs text-zinc-400 truncate">${f.username ? `@${escapeHtml(f.username)}` : `Nível ${Number(f.level) || 1}`}</div>
                        </div>
                    </a>
                    ${state.isViewingSelf ? `
                        <button type="button" data-remove-friend-uid="${escapeHtml(f.id)}" data-friend-name="${name}"
                            class="remove-friend-btn text-zinc-400 hover:text-red-400 p-2" title="Desfazer amizade">
                            <i class="fas fa-user-times"></i>
                        </button>
                    ` : ''}
                </div>
            `;
        }).join('');

        friendsGrid.querySelectorAll('.remove-friend-btn').forEach((btn) => {
            btn.addEventListener('click', async () => {
                const modal = await openModal({
                    title: 'Remover amigo',
                    message: `Remover ${btn.dataset.friendName} da sua lista de amigos?`,
                    confirmLabel: 'Remover',
                    danger: true
                });
                if (!modal.confirmed) return;
                try {
                    const { error } = await supabase.rpc('remove_friendship', { p_friend_id: btn.dataset.removeFriendUid });
                    if (error) throw error;
                    await loadProfileAndActivity(state.currentUser.id);
                    renderHeroAndStats();
                    loadAndRenderFriendsTab();
                    showToast('Amigo removido.', 'info');
                } catch (_) {
                    showToast('Erro ao remover amigo.', 'error');
                }
            });
        });
    } catch (_) {
        friendsGrid.innerHTML = `<div class="col-span-full text-sm text-zinc-500 py-6 text-center">Não foi possível carregar a lista de amigos.</div>`;
    }
}

export function renderIptvTab() {
    if (!state.isViewingSelf || !state.currentUser) return;
    const manualCfg = getManualUserIptvConfig(state.currentUser.id);
    const vipUnlocked = isVipAutoUnlocked(state.currentUser.id) || Boolean(state.viewedProfile?.vip || state.viewedProfile?.vip_duo);
    const statusBox = document.getElementById('iptvStatusBox');

    if (manualCfg) {
        statusBox.innerHTML = `
            <div class="flex items-center gap-3 text-emerald-300">
                <i class="fas fa-check-circle text-lg"></i>
                <div>
                    <div class="font-bold">Credenciais IPTV manuais ativas</div>
                    <div class="text-xs text-zinc-400">Usuário: ${escapeHtml(manualCfg.username)} ${manualCfg.host ? `• Host: ${escapeHtml(manualCfg.host)}` : ''}</div>
                </div>
            </div>
        `;
        document.getElementById('iptvUsername').value = manualCfg.username || '';
        document.getElementById('iptvPassword').value = manualCfg.password || '';
        document.getElementById('iptvHost').value = manualCfg.host || '';
        document.getElementById('iptvAutoApply').checked = manualCfg.autoApply !== false;
    } else if (vipUnlocked) {
        statusBox.innerHTML = `
            <div class="flex items-center gap-3 text-amber-300">
                <i class="fas fa-crown text-lg"></i>
                <div>
                    <div class="font-bold">IPTV Automático Liberado via VIP</div>
                    <div class="text-xs text-zinc-400">Sua assinatura VIP já libera o catálogo automaticamente. Você também pode salvar um servidor próprio abaixo se desejar.</div>
                </div>
            </div>
        `;
    } else {
        statusBox.innerHTML = `
            <div class="flex items-center justify-between gap-3 flex-wrap">
                <div class="flex items-center gap-3 text-zinc-300">
                    <i class="fas fa-info-circle text-sky-400 text-lg"></i>
                    <div>
                        <div class="font-bold">Nenhuma credencial IPTV configurada</div>
                        <div class="text-xs text-zinc-400">Insira seus dados abaixo ou torne-se VIP para liberação automática.</div>
                    </div>
                </div>
                <a href="/vip.html" class="pk-btn-vip text-xs py-1.5 px-3 min-h-[34px]"><i class="fas fa-crown"></i> Seja VIP</a>
            </div>
        `;
    }
}

export function renderAccountTab() {
    if (!state.isViewingSelf || !state.currentUser) return;
    document.getElementById('accountEmailVal').textContent = state.currentUser.email || state.ownProfile?.email || '—';
    document.getElementById('accountUidVal').textContent = state.currentUser.id || '—';

    const isDuo = Boolean(state.viewedProfile?.vip_duo || state.ownProfile?.vip_duo);
    const isVip = Boolean(state.viewedProfile?.vip || state.ownProfile?.vip || state.ownProfile?.premium);
    const planEl = document.getElementById('accountPlanVal');
    if (isDuo) {
        planEl.textContent = 'VIP Duo';
        planEl.className = 'font-bold text-purple-400';
    } else if (isVip) {
        planEl.textContent = 'VIP Ativo';
        planEl.className = 'font-bold text-amber-400';
    } else {
        planEl.textContent = 'Gratuito';
        planEl.className = 'font-bold text-zinc-300';
    }

    if (state.isRecoveryMode) {
        document.getElementById('recoveryModeTag')?.classList.remove('hidden');
    }
}

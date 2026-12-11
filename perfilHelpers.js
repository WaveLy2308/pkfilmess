import { supabase } from '/supabaseClient.js';
import { AVATAR_SECTIONS } from '/avatarsData.js';

export const SLUG_UID_MAP_KEY = 'pk_profile_slug_uid_map';
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const state = {
    currentUser: null,
    currentSession: null,
    ownProfile: null,
    viewedProfile: null,
    activityData: null,
    isViewingSelf: true,
    isRecoveryMode: false,
    activeTab: 'overview',
    selectedAvatarSection: AVATAR_SECTIONS[0]?.id || 'animation',
    editDraft: {
        display_name: '',
        username: '',
        bio: '',
        photo_url: '',
        border_url: '',
        background_url: ''
    }
};

export function escapeHtml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

export function safeHttpUrl(raw) {
    const s = String(raw || '').trim();
    if (!s) return '';
    try {
        const u = new URL(s, window.location.origin);
        if (u.protocol === 'http:' || u.protocol === 'https:') {
            return u.href;
        }
    } catch (_) {}
    return '';
}

export function safeCssUrl(raw) {
    const safe = safeHttpUrl(raw);
    if (!safe) return '';
    return safe.replace(/["'()\\]/g, '\\$&');
}

export function slugifyName(name) {
    return String(name || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9._-]+/g, '-')
        .replace(/^-+|-+$/g, '');
}

export function buildProfileUrl(uid, displayName, username) {
    const slug = slugifyName(username || displayName || uid);
    try {
        const rawMap = localStorage.getItem(SLUG_UID_MAP_KEY);
        const map = rawMap ? JSON.parse(rawMap) : {};
        if (slug && uid) {
            map[slug] = uid;
            localStorage.setItem(SLUG_UID_MAP_KEY, JSON.stringify(map));
        }
    } catch (_) {}
    return `/profile/${encodeURIComponent(slug || uid)}`;
}

export function formatHours(seconds) {
    const sec = Math.max(0, Number(seconds) || 0);
    if (sec < 3600) {
        const mins = Math.round(sec / 60);
        return `${mins}m`;
    }
    const hrs = sec / 3600;
    return hrs >= 10 ? `${Math.round(hrs)}h` : `${hrs.toFixed(1)}h`;
}

export function formatMemberDate(iso) {
    if (!iso) return '—';
    try {
        return new Date(iso).toLocaleDateString('pt-BR', { month: 'short', year: 'numeric' });
    } catch (_) {
        return '—';
    }
}

export function showToast(message, type = 'info') {
    const container = document.getElementById('pkToastContainer');
    if (!container) return;
    const toast = document.createElement('div');
    toast.className = 'pk-toast';
    const iconMap = {
        success: '<i class="fas fa-check-circle text-emerald-400"></i>',
        error: '<i class="fas fa-exclamation-circle text-red-400"></i>',
        warn: '<i class="fas fa-exclamation-triangle text-amber-400"></i>',
        info: '<i class="fas fa-info-circle text-sky-400"></i>'
    };
    toast.innerHTML = `${iconMap[type] || iconMap.info}<span>${escapeHtml(message)}</span>`;
    container.appendChild(toast);
    setTimeout(() => {
        toast.style.opacity = '0';
        toast.style.transition = 'opacity 0.25s ease';
        setTimeout(() => toast.remove(), 260);
    }, 3600);
}

export function openModal({
    title,
    message,
    confirmLabel = 'Confirmar',
    cancelLabel = 'Cancelar',
    withInput = false,
    inputPlaceholder = '',
    inputValue = '',
    danger = false
}) {
    return new Promise((resolve) => {
        const overlay = document.getElementById('pkModalOverlay');
        const titleEl = document.getElementById('pkModalTitle');
        const msgEl = document.getElementById('pkModalMessage');
        const inputWrap = document.getElementById('pkModalInputWrap');
        const inputEl = document.getElementById('pkModalInput');
        const cancelBtn = document.getElementById('pkModalCancelBtn');
        const confirmBtn = document.getElementById('pkModalConfirmBtn');
        const closeBtn = document.getElementById('pkModalCloseBtn');

        titleEl.textContent = title || 'Confirmação';
        msgEl.textContent = message || '';
        confirmBtn.textContent = confirmLabel;
        cancelBtn.textContent = cancelLabel;
        confirmBtn.className = danger
            ? 'pk-btn-primary bg-red-600 hover:bg-red-700'
            : 'pk-btn-primary';

        if (withInput) {
            inputWrap.classList.remove('hidden');
            inputEl.value = inputValue || '';
            inputEl.placeholder = inputPlaceholder || '';
            setTimeout(() => inputEl.focus(), 40);
        } else {
            inputWrap.classList.add('hidden');
            inputEl.value = '';
        }

        overlay.classList.remove('hidden');

        const cleanup = (result) => {
            overlay.classList.add('hidden');
            cancelBtn.removeEventListener('click', onCancel);
            closeBtn.removeEventListener('click', onCancel);
            confirmBtn.removeEventListener('click', onConfirm);
            overlay.removeEventListener('click', onBackdrop);
            resolve(result);
        };

        const onCancel = () => cleanup({ confirmed: false, value: '' });
        const onConfirm = () => cleanup({ confirmed: true, value: inputEl.value });
        const onBackdrop = (e) => {
            if (e.target === overlay) onCancel();
        };

        cancelBtn.addEventListener('click', onCancel);
        closeBtn.addEventListener('click', onCancel);
        confirmBtn.addEventListener('click', onConfirm);
        overlay.addEventListener('click', onBackdrop);
    });
}

export function getRouteContext() {
    const urlParams = new URLSearchParams(window.location.search);
    const pathMatch = (window.location.pathname || '').match(/^\/profile\/([^/?#]+)\/?$/i);
    const pathSlug = pathMatch ? decodeURIComponent(pathMatch[1]) : '';
    const uidParam = urlParams.get('uid') || '';
    const uParam = urlParams.get('u') || '';
    const tabParam = (urlParams.get('tab') || '').toLowerCase();
    return { pathSlug, uidParam, uParam, tabParam };
}

export async function resolveTargetUid(myUid) {
    const { pathSlug, uidParam, uParam } = getRouteContext();
    if (uidParam && UUID_RE.test(uidParam)) {
        return uidParam;
    }
    const slug = (pathSlug || uParam || '').trim();
    if (!slug) {
        return myUid;
    }
    if (UUID_RE.test(slug)) {
        return slug;
    }

    const normalizedSlug = slugifyName(slug);
    try {
        const rawMap = localStorage.getItem(SLUG_UID_MAP_KEY);
        const map = rawMap ? JSON.parse(rawMap) : {};
        if (map && map[normalizedSlug] && UUID_RE.test(map[normalizedSlug])) {
            return map[normalizedSlug];
        }
    } catch (_) {}

    if (state.currentSession?.access_token) {
        try {
            const res = await fetch(`/api/profile-lookup/${encodeURIComponent(slug)}`, {
                headers: { Authorization: `Bearer ${state.currentSession.access_token}` }
            });
            if (res.ok) {
                const json = await res.json();
                if (json?.profile?.id) {
                    buildProfileUrl(json.profile.id, json.profile.display_name, json.profile.username);
                    return json.profile.id;
                }
            }
        } catch (_) {}
    }

    try {
        const { data } = await supabase.rpc('get_public_profiles', {
            p_ids: null,
            p_search: slug.replace(/[-_]+/g, ' '),
            p_limit: 25,
            p_offset: 0
        });
        if (Array.isArray(data) && data.length > 0) {
            const exact = data.find(
                (p) => slugifyName(p.username) === normalizedSlug || slugifyName(p.display_name) === normalizedSlug
            );
            const picked = exact || data[0];
            if (picked?.id) return picked.id;
        }
    } catch (_) {}

    return null;
}

export function switchTab(tabId, updateUrl = false) {
    const allowedTabs = state.isViewingSelf
        ? ['overview', 'edit', 'pet', 'friends', 'iptv', 'account']
        : ['overview', 'friends'];
    const nextTab = allowedTabs.includes(tabId) ? tabId : 'overview';
    state.activeTab = nextTab;

    document.querySelectorAll('.pk-tab-btn').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.tab === nextTab);
    });
    document.querySelectorAll('.tab-panel').forEach((panel) => {
        panel.classList.toggle('hidden', panel.id !== `tabPanel-${nextTab}`);
    });

    if (updateUrl && state.isViewingSelf) {
        const url = new URL(window.location.href);
        if (nextTab === 'overview') url.searchParams.delete('tab');
        else url.searchParams.set('tab', nextTab);
        window.history.replaceState({}, '', url.pathname + url.search + url.hash);
    }
}

export async function fetchActivitySafe(targetUid) {
    if (state.currentSession?.access_token) {
        try {
            const res = await fetch(`/api/profile-activity/${encodeURIComponent(targetUid)}`, {
                headers: { Authorization: `Bearer ${state.currentSession.access_token}` }
            });
            if (res.ok) return await res.json();
        } catch (_) {}
    }
    try {
        const { data } = await supabase.rpc('get_profile_activity', { p_target_uid: targetUid });
        if (data) return data;
    } catch (_) {}
    return null;
}

export async function loadProfileAndActivity(targetUid) {
    const isSelf = targetUid === state.currentUser?.id;
    const [socialRes, activityRes, ownRowRes] = await Promise.all([
        supabase.rpc('get_social_profile', { p_target_uid: targetUid }),
        fetchActivitySafe(targetUid),
        isSelf
            ? supabase.from('profiles').select('*').eq('id', state.currentUser.id).maybeSingle()
            : Promise.resolve({ data: null })
    ]);

    let socialData = (!socialRes.error && socialRes.data) ? socialRes.data : null;
    if (!socialData && isSelf && (ownRowRes?.data || state.ownProfile)) {
        const base = ownRowRes?.data || state.ownProfile || {};
        let friendsCount = Number(base.friends_count) || 0;
        try {
            const { count } = await supabase
                .from('friendships')
                .select('friend_id', { count: 'exact', head: true })
                .eq('user_id', targetUid);
            if (typeof count === 'number') friendsCount = count;
        } catch (_) {}
        socialData = {
            ...base,
            id: base.id || targetUid,
            friends_count: friendsCount,
            rooms_created_count: Array.isArray(base.rooms_created) ? base.rooms_created.length : 0,
            rooms_created: Array.isArray(base.rooms_created) ? base.rooms_created : [],
            is_self: true
        };
    }

    if (!socialData) {
        return false;
    }

    state.viewedProfile = socialData;
    state.activityData = activityRes || {};
    if (ownRowRes?.data) {
        state.ownProfile = { ...state.viewedProfile, ...ownRowRes.data };
    } else if (isSelf) {
        state.ownProfile = { ...state.viewedProfile };
    }
    return true;
}

(function (global) {
    'use strict';

    var SUPABASE_URL = 'https://dtqwnzdjugqsqwmfntfr.supabase.co';
    var SUPABASE_ANON_KEY = 'sb_publishable_pBlKyjThU1fzTsHw0MxI1w_bgSYBlE3';
    var AUTH_STORAGE_KEY = 'pkfilmes_supabase_auth';
    var SEEN_STORAGE_KEY = 'pk_notif_seen_state_v1';
    var SOCIAL_STORAGE_KEY = 'pk_social_notif_v2';
    var SLUG_UID_MAP_KEY = 'pk_profile_slug_uid_map';
    var AUTO_INVITE_SNOOZE_KEY = 'pk_auto_invite_snoozed_v1';
    var FETCH_TTL_MS = 15000;
    var SOCIAL_POLL_TTL_MS = 22000;
    var INVITE_POLL_TTL_MS = 12000;
    var POLL_INTERVAL_MS = 20000;

    var state = {
        notifications: [],
        loaded: false,
        loadingPromise: null,
        lastFetchedAt: 0,
        pendingFriendCount: null,
        pendingRequests: [],
        acceptedEvents: [],
        partyInvites: [],
        friendFetchAt: 0,
        friendFetchPromise: null,
        inviteFetchAt: 0,
        inviteFetchPromise: null,
        lastUserId: null,
        unreadSnapshotIds: new Set(),
        domBound: false,
        pollTimer: null
    };

    function escapeHtml(str) {
        return String(str == null ? '' : str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function safeHttpUrl(raw, fallback) {
        if (fallback === undefined) fallback = '';
        try {
            var s = String(raw || '').trim();
            if (!s) return fallback;
            var parsed = new URL(s, global.location ? global.location.origin : 'https://pkfilmes.app');
            if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
                return parsed.href;
            }
            return fallback;
        } catch (_) {
            return fallback;
        }
    }

    function getFallbackAvatar(name) {
        return 'https://ui-avatars.com/api/?name=' + encodeURIComponent(name || 'PK') + '&background=6A5ACD&color=fff';
    }

    function sanitizeLink(raw) {
        var s = String(raw || '').trim();
        if (!s) return '';
        if (/^(?:javascript|data|vbscript|file):/i.test(s)) return '';
        if (/^\/(?!\/)/.test(s)) return s;
        if (/^[a-z0-9_.-]+\.html(?:[?#].*)?$/i.test(s)) return s;
        return safeHttpUrl(s, '');
    }

    function slugifyName(name) {
        return String(name || '')
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .toLowerCase()
            .replace(/[^a-z0-9._-]+/g, '-')
            .replace(/^-+|-+$/g, '');
    }

    function buildProfileUrl(uid, displayName, username) {
        var cleanUid = String(uid || '').trim();
        var slug = slugifyName(username || displayName || cleanUid);
        try {
            if (global.localStorage && slug && cleanUid) {
                var rawMap = global.localStorage.getItem(SLUG_UID_MAP_KEY);
                var map = rawMap ? JSON.parse(rawMap) : {};
                if (!map || typeof map !== 'object') map = {};
                map[slug] = cleanUid;
                global.localStorage.setItem(SLUG_UID_MAP_KEY, JSON.stringify(map));
            }
        } catch (_) {}
        return '/profile/' + encodeURIComponent(slug || cleanUid || '');
    }

    function readAuthSession() {
        try {
            var raw = global.localStorage ? global.localStorage.getItem(AUTH_STORAGE_KEY) : null;
            if (!raw) return null;
            var parsed = JSON.parse(raw);
            var sess = parsed && parsed.currentSession ? parsed.currentSession : parsed;
            if (!sess || !sess.user || !sess.user.id || typeof sess.access_token !== 'string') return null;
            return sess;
        } catch (_) {
            return null;
        }
    }

    function getCurrentUserId() {
        var sess = readAuthSession();
        if (sess && sess.user && sess.user.id) return String(sess.user.id);
        try {
            var rawProf = global.localStorage ? global.localStorage.getItem('currentUserProfile') : null;
            if (rawProf) {
                var prof = JSON.parse(rawProf);
                if (prof && (prof.uid || prof.id)) return String(prof.uid || prof.id);
            }
        } catch (_) {}
        return 'guest';
    }

    function readCurrentUserActor() {
        try {
            var rawProf = global.localStorage ? global.localStorage.getItem('currentUserProfile') : null;
            if (rawProf) {
                var p = JSON.parse(rawProf);
                if (p && (p.uid || p.id)) {
                    return {
                        id: String(p.uid || p.id),
                        displayName: p.displayName || 'Membro PK',
                        photoURL: p.photoURL || ''
                    };
                }
            }
        } catch (_) {}
        var uid = getCurrentUserId();
        return { id: uid, displayName: 'Membro PK', photoURL: '' };
    }

    function readSeenMap() {
        try {
            var raw = global.localStorage ? global.localStorage.getItem(SEEN_STORAGE_KEY) : null;
            if (!raw) return {};
            var parsed = JSON.parse(raw);
            return parsed && typeof parsed === 'object' ? parsed : {};
        } catch (_) {
            return {};
        }
    }

    function getUserSeenEntry() {
        var uid = getCurrentUserId();
        var map = readSeenMap();
        var entry = map[uid];
        if (!entry || typeof entry !== 'object') {
            return { seenIds: [], seenFriendCount: 0, updatedAt: 0 };
        }
        return {
            seenIds: Array.isArray(entry.seenIds) ? entry.seenIds.map(String) : [],
            seenFriendCount: Math.max(0, Number(entry.seenFriendCount) || 0),
            updatedAt: Number(entry.updatedAt) || 0
        };
    }

    function saveUserSeenEntry(entry) {
        try {
            if (!global.localStorage) return;
            var uid = getCurrentUserId();
            var map = readSeenMap();
            var deduped = [];
            var seenSet = new Set();
            var rawIds = Array.isArray(entry.seenIds) ? entry.seenIds : [];
            for (var i = 0; i < rawIds.length; i++) {
                var id = String(rawIds[i] || '').trim();
                if (id && !seenSet.has(id)) {
                    seenSet.add(id);
                    deduped.push(id);
                }
            }
            if (deduped.length > 200) {
                deduped = deduped.slice(deduped.length - 200);
            }
            map[uid] = {
                seenIds: deduped,
                seenFriendCount: Math.max(0, Number(entry.seenFriendCount) || 0),
                updatedAt: Date.now()
            };
            global.localStorage.setItem(SEEN_STORAGE_KEY, JSON.stringify(map));
        } catch (_) {}
    }

    function readSocialMap() {
        try {
            var raw = global.localStorage ? global.localStorage.getItem(SOCIAL_STORAGE_KEY) : null;
            if (!raw) return {};
            var parsed = JSON.parse(raw);
            return parsed && typeof parsed === 'object' ? parsed : {};
        } catch (_) {
            return {};
        }
    }

    function getUserSocialState(uid) {
        var targetUid = String(uid || getCurrentUserId());
        var map = readSocialMap();
        var entry = map[targetUid];
        if (!entry || typeof entry !== 'object') {
            return {
                initialized: false,
                knownFriendIds: [],
                knownIncomingIds: [],
                knownSentIds: [],
                selfAcceptedIds: [],
                toastedKeys: [],
                events: [],
                lastSyncAt: 0
            };
        }
        return {
            initialized: Boolean(entry.initialized),
            knownFriendIds: Array.isArray(entry.knownFriendIds) ? entry.knownFriendIds.map(String) : [],
            knownIncomingIds: Array.isArray(entry.knownIncomingIds) ? entry.knownIncomingIds.map(String) : [],
            knownSentIds: Array.isArray(entry.knownSentIds) ? entry.knownSentIds.map(String) : [],
            selfAcceptedIds: Array.isArray(entry.selfAcceptedIds) ? entry.selfAcceptedIds.map(String) : [],
            toastedKeys: Array.isArray(entry.toastedKeys) ? entry.toastedKeys.map(String) : [],
            events: Array.isArray(entry.events) ? entry.events : [],
            lastSyncAt: Number(entry.lastSyncAt) || 0
        };
    }

    function saveUserSocialState(uid, nextEntry) {
        try {
            if (!global.localStorage) return;
            var targetUid = String(uid || getCurrentUserId());
            if (!targetUid || targetUid === 'guest') return;
            var map = readSocialMap();
            var dedupeArr = function (arr, limit) {
                var out = [];
                var set = new Set();
                if (!Array.isArray(arr)) return out;
                for (var i = 0; i < arr.length; i++) {
                    var v = String(arr[i] || '').trim();
                    if (v && !set.has(v)) {
                        set.add(v);
                        out.push(v);
                    }
                }
                return limit && out.length > limit ? out.slice(out.length - limit) : out;
            };
            var events = Array.isArray(nextEntry.events) ? nextEntry.events.slice(0, 25) : [];
            map[targetUid] = {
                initialized: Boolean(nextEntry.initialized),
                knownFriendIds: dedupeArr(nextEntry.knownFriendIds, 500),
                knownIncomingIds: dedupeArr(nextEntry.knownIncomingIds, 200),
                knownSentIds: dedupeArr(nextEntry.knownSentIds, 200),
                selfAcceptedIds: dedupeArr(nextEntry.selfAcceptedIds, 100),
                toastedKeys: dedupeArr(nextEntry.toastedKeys, 120),
                events: events,
                lastSyncAt: Number(nextEntry.lastSyncAt) || Date.now()
            };
            global.localStorage.setItem(SOCIAL_STORAGE_KEY, JSON.stringify(map));
        } catch (_) {}
    }

    function normalizeNotificationList(raw) {
        if (!Array.isArray(raw)) return [];
        var seen = new Set();
        var out = [];
        for (var i = 0; i < raw.length; i++) {
            var n = raw[i];
            if (!n || typeof n !== 'object' || !n.id || !n.title) continue;
            var id = String(n.id).slice(0, 80);
            if (seen.has(id)) continue;
            seen.add(id);
            out.push({
                id: id,
                type: n.type === 'lancamento' ? 'lancamento' : 'aviso',
                title: String(n.title || '').trim().slice(0, 140),
                message: String(n.message || '').trim().slice(0, 500),
                link: sanitizeLink(n.link),
                cover: safeHttpUrl(n.cover, ''),
                created_at: String(n.created_at || new Date().toISOString())
            });
        }
        out.sort(function (a, b) {
            return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
        });
        return out.slice(0, 30);
    }

    function formatRelativeTime(iso) {
        if (!iso) return '';
        var ts = new Date(iso).getTime();
        if (!isFinite(ts)) return '';
        var diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
        if (diffSec < 60) return 'Agora';
        var diffMin = Math.floor(diffSec / 60);
        if (diffMin < 60) return 'há ' + diffMin + ' min';
        var diffHour = Math.floor(diffMin / 60);
        if (diffHour < 24) return 'há ' + diffHour + 'h';
        var diffDay = Math.floor(diffHour / 24);
        if (diffDay < 7) return 'há ' + diffDay + 'd';
        try {
            return new Date(ts).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
        } catch (_) {
            return '';
        }
    }

    function ensureStylesInjected() {
        if (!document || !document.head || document.getElementById('pkNotifClientStyles')) return;
        var style = document.createElement('style');
        style.id = 'pkNotifClientStyles';
        style.textContent =
            '.pk-notif-count-badge{position:absolute;top:3px;right:2px;min-width:18px;height:18px;padding:0 5px;border-radius:9999px;background:#e50914;color:#ffffff;font-size:10px;font-weight:800;display:inline-flex;align-items:center;justify-content:center;line-height:1;border:2px solid #000000;font-variant-numeric:tabular-nums;pointer-events:none;z-index:2;}' +
            '.pk-notif-count-badge.hidden{display:none !important;}' +
            '#nfNotifWrap #nfNotifMenu,#nfNotifWrap #notifDropdown{box-sizing:border-box !important;width:min(368px,calc(100vw - 24px));min-width:0 !important;max-width:calc(100vw - 24px) !important;padding:12px !important;border-radius:14px;overflow:hidden;}' +
            '#nfNotifWrap #nfNotifMenu.open,#nfNotifWrap #notifDropdown.open{display:flex !important;flex-direction:column;}' +
            '#nfNotifWrap #nfNotifMenu *,#nfNotifWrap #notifDropdown *{box-sizing:border-box;}' +
            '#nfNotifWrap .nf-notif-title{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-shrink:0;padding:2px 4px 10px;margin:0 0 6px 0;border-bottom:1px solid rgba(255,255,255,0.08);}' +
            '#nfNotifList{flex:1 1 auto;min-height:0;max-height:min(420px,calc(100dvh - 140px));overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;scrollbar-width:thin;scrollbar-color:rgba(255,255,255,0.2) transparent;display:flex;flex-direction:column;gap:6px;padding-right:2px;}' +
            '.pk-notif-section-hdr{font-size:10px;font-weight:800;text-transform:uppercase;letter-spacing:.08em;color:#71717a;padding:6px 6px 2px;display:flex;align-items:center;justify-content:space-between;gap:8px;}' +
            '.pk-notif-card{display:flex;align-items:flex-start;gap:10px;padding:10px;border-radius:10px;transition:background .15s ease,border-color .15s ease;text-decoration:none;color:#ffffff;width:100%;max-width:100%;min-width:0;text-align:left;border:1px solid transparent;box-sizing:border-box;overflow:hidden;}' +
            '.pk-notif-card>div{min-width:0;overflow-wrap:anywhere;word-break:break-word;}' +
            '.pk-notif-card:hover{background:rgba(255,255,255,0.08);}' +
            '.pk-notif-card.is-unread{background:rgba(229,9,20,0.09);border-color:rgba(229,9,20,0.24);}' +
            '.pk-notif-card.is-unread.is-accepted{background:rgba(16,185,129,0.1);border-color:rgba(16,185,129,0.28);}' +
            '.pk-notif-card.is-unread.is-friend-req{background:rgba(0,99,229,0.12);border-color:rgba(0,99,229,0.3);}' +
            '.pk-notif-card.is-clickable{cursor:pointer;}' +
            '.pk-notif-icon{width:40px;height:40px;border-radius:8px;display:flex;align-items:center;justify-content:center;flex-shrink:0;font-size:15px;}' +
            '.pk-notif-avatar{width:40px;height:40px;border-radius:9999px;object-fit:cover;flex-shrink:0;background:#1f1f24;border:1.5px solid rgba(255,255,255,0.18);}' +
            '.pk-notif-cover{width:40px;height:52px;border-radius:7px;object-fit:cover;flex-shrink:0;background:#1f1f24;border:1px solid rgba(255,255,255,0.12);}' +
            '.pk-notif-tag{display:inline-flex;align-items:center;padding:1px 6px;border-radius:4px;font-size:9px;font-weight:800;letter-spacing:.04em;text-transform:uppercase;}' +
            '.pk-notif-tag.launch{background:rgba(229,9,20,0.22);color:#fca5a5;}' +
            '.pk-notif-tag.notice{background:rgba(245,158,11,0.22);color:#fcd34d;}' +
            '.pk-notif-tag.friend-req{background:rgba(0,99,229,0.26);color:#93c5fd;}' +
            '.pk-notif-tag.friend-ok{background:rgba(16,185,129,0.24);color:#6ee7b7;}' +
            '.pk-notif-tag.party-inv{background:rgba(106,90,205,0.28);color:#c4b5fd;}' +
            '.pk-notif-card.is-unread.is-party-invite{background:rgba(0,99,229,0.14);border-color:rgba(106,90,205,0.42);}' +
            '.pk-notif-inline-actions{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-top:8px;}' +
            '.pk-notif-inline-btn{min-height:30px;padding:5px 11px;border-radius:7px;font-size:11px;font-weight:700;cursor:pointer;border:none;transition:background .15s ease,transform .12s ease;white-space:nowrap;text-decoration:none;display:inline-flex;align-items:center;gap:5px;}' +
            '.pk-notif-inline-btn.accept{background:#10b981;color:#022c22;}' +
            '.pk-notif-inline-btn.accept:hover{background:#34d399;}' +
            '.pk-notif-inline-btn.join{background:#0063e5;color:#ffffff;}' +
            '.pk-notif-inline-btn.join:hover{background:#0472ff;}' +
            '.pk-notif-inline-btn.decline{background:rgba(255,255,255,0.1);color:#d4d4d8;}' +
            '.pk-notif-inline-btn.decline:hover{background:rgba(255,255,255,0.18);color:#ffffff;}' +
            '@media(max-width:640px){#nfNotifWrap #nfNotifMenu,#nfNotifWrap #notifDropdown{width:min(400px,calc(100vw - 20px));max-width:calc(100vw - 20px) !important;border-radius:16px;}#nfNotifList{max-height:min(60dvh,400px);}.pk-notif-inline-btn{min-height:36px;padding:6px 12px;font-size:11.5px;}}' +
            '.pk-bell-has-invite{box-shadow:0 0 0 2px rgba(0,99,229,0.65),0 0 18px rgba(0,99,229,0.45);animation:pkBellPulse 1.8s ease-in-out infinite;}' +
            '@keyframes pkBellPulse{0%,100%{transform:scale(1);}50%{transform:scale(1.08);}}' +
            '#pkPartyAutoInviteModal{position:fixed;inset:0;z-index:2147483200;display:none;align-items:center;justify-content:center;padding:16px;background:rgba(3,5,10,0.72);backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);}' +
            '#pkPartyAutoInviteModal.open{display:flex;animation:pkFadeModal .22s ease-out;}' +
            '@keyframes pkFadeModal{from{opacity:0;}to{opacity:1;}}' +
            '.pk-auto-invite-card{width:min(430px,100%);max-height:calc(100dvh - 32px);overflow-y:auto;box-sizing:border-box;border-radius:20px;background:linear-gradient(160deg,#121624 0%,#0b0d14 100%);border:1px solid rgba(96,165,250,0.38);box-shadow:0 28px 70px rgba(0,0,0,0.9),0 0 42px rgba(0,99,229,0.22);color:#ffffff;font-family:"Plus Jakarta Sans",system-ui,sans-serif;}' +
            '.pk-auto-invite-banner{position:relative;height:132px;background:linear-gradient(135deg,rgba(0,99,229,0.38),rgba(106,90,205,0.35),rgba(229,9,20,0.28));overflow:hidden;display:flex;align-items:flex-end;padding:14px 18px;}' +
            '.pk-auto-invite-banner img.cover{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;opacity:0.42;}' +
            '.pk-auto-invite-banner-scrim{position:absolute;inset:0;background:linear-gradient(180deg,rgba(10,12,20,0.2) 0%,rgba(11,13,20,0.96) 100%);}' +
            '.pk-auto-invite-sender{position:relative;z-index:2;display:flex;align-items:center;gap:12px;width:100%;}' +
            '.pk-auto-invite-avatar{width:52px;height:52px;border-radius:9999px;object-fit:cover;border:2.5px solid #60a5fa;background:#18181b;flex-shrink:0;}' +
            '.pk-auto-invite-body{padding:16px 18px 18px;display:flex;flex-direction:column;gap:12px;}' +
            '.pk-auto-invite-room-box{padding:11px 13px;border-radius:12px;background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,0.1);display:flex;flex-direction:column;gap:3px;}' +
            '.pk-auto-invite-actions{display:flex;flex-direction:column;gap:8px;margin-top:2px;}' +
            '.pk-auto-invite-btn-primary{width:100%;min-height:44px;border:none;border-radius:12px;background:linear-gradient(90deg,#0063e5,#2563eb);color:#ffffff;font-size:13.5px;font-weight:800;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:8px;box-shadow:0 10px 26px rgba(0,99,229,0.38);transition:filter .15s ease,transform .12s ease;}' +
            '.pk-auto-invite-btn-primary:hover{filter:brightness(1.1);transform:translateY(-1px);}' +
            '.pk-auto-invite-row2{display:grid;grid-template-columns:1fr 1fr;gap:8px;}' +
            '.pk-auto-invite-btn-sec{min-height:44px;padding:6px 10px;border-radius:11px;border:1px solid rgba(255,255,255,0.12);background:rgba(255,255,255,0.06);color:#e4e4e7;font-size:12px;font-weight:700;cursor:pointer;transition:background .15s ease;}' +
            '.pk-auto-invite-btn-sec:hover{background:rgba(255,255,255,0.13);color:#ffffff;}' +
            '#pkSocialToastHost{position:fixed;top:76px;right:18px;z-index:2147483000;display:flex;flex-direction:column;gap:10px;width:min(360px,calc(100vw - 24px));pointer-events:none;}' +
            '@media(max-width:768px){#pkSocialToastHost{top:62px;right:12px;left:12px;width:auto;}}' +
            '.pk-social-toast{pointer-events:auto;display:flex;align-items:center;gap:12px;padding:12px 14px;border-radius:14px;background:rgba(15,15,20,0.96);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);border:1px solid rgba(255,255,255,0.16);box-shadow:0 18px 44px rgba(0,0,0,0.82);color:#ffffff;transform:translateY(-8px);opacity:0;transition:transform .22s cubic-bezier(.16,1,.3,1),opacity .2s ease;}' +
            '.pk-social-toast.show{transform:translateY(0);opacity:1;}' +
            '.pk-social-toast.is-accepted{border-color:rgba(16,185,129,0.45);box-shadow:0 18px 44px rgba(0,0,0,0.82),0 0 24px rgba(16,185,129,0.16);}' +
            '.pk-social-toast.is-received,.pk-social-toast.is-invite{border-color:rgba(0,99,229,0.48);box-shadow:0 18px 44px rgba(0,0,0,0.82),0 0 24px rgba(0,99,229,0.18);}' +
            '.pk-social-toast-avatar{width:42px;height:42px;border-radius:9999px;object-fit:cover;flex-shrink:0;border:2px solid rgba(255,255,255,0.22);background:#18181b;}' +
            '.pk-social-toast-body{min-width:0;flex:1;cursor:pointer;}' +
            '.pk-social-toast-kicker{font-size:10px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;margin-bottom:2px;}' +
            '.pk-social-toast.is-accepted .pk-social-toast-kicker{color:#6ee7b7;}' +
            '.pk-social-toast.is-received .pk-social-toast-kicker{color:#60a5fa;}' +
            '.pk-social-toast.is-invite .pk-social-toast-kicker{color:#c4b5fd;}' +
            '.pk-social-toast-title{font-size:13px;font-weight:700;color:#ffffff;line-height:1.3;word-break:break-word;}' +
            '.pk-social-toast-sub{font-size:11.5px;color:#a1a1aa;margin-top:2px;}' +
            '.pk-social-toast-close{width:28px;height:28px;border-radius:9999px;border:none;background:rgba(255,255,255,0.08);color:#d4d4d8;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;font-size:12px;}' +
            '.pk-social-toast-close:hover{background:rgba(255,255,255,0.16);color:#ffffff;}';
        document.head.appendChild(style);
    }

    function showSocialToast(options) {
        if (!document || !document.body) return;
        ensureStylesInjected();

        var host = document.getElementById('pkSocialToastHost');
        if (!host) {
            host = document.createElement('div');
            host.id = 'pkSocialToastHost';
            document.body.appendChild(host);
        }

        var kind =
            options.kind === 'friend_accepted'
                ? 'friend_accepted'
                : options.kind === 'party_invite'
                    ? 'party_invite'
                    : 'friend_received';
        var displayName = String(options.displayName || 'Membro PK');
        var photo = safeHttpUrl(options.photoURL, '') || getFallbackAvatar(displayName);
        var href = sanitizeLink(options.href) || buildProfileUrl(options.actorId, displayName, options.username);

        var toast = document.createElement('div');
        toast.className =
            'pk-social-toast ' +
            (kind === 'friend_accepted' ? 'is-accepted' : kind === 'party_invite' ? 'is-invite' : 'is-received');

        var img = document.createElement('img');
        img.className = 'pk-social-toast-avatar';
        img.src = photo;
        img.alt = displayName;
        img.referrerPolicy = 'no-referrer';
        img.onerror = function () {
            img.onerror = null;
            img.src = getFallbackAvatar(displayName);
        };

        var kickerText =
            kind === 'friend_accepted'
                ? 'Amizade aceita'
                : kind === 'party_invite'
                    ? 'Convite PK Party'
                    : 'Novo pedido de amizade';
        var titleText =
            kind === 'friend_accepted'
                ? escapeHtml(displayName) + ' aceitou seu pedido!'
                : kind === 'party_invite'
                    ? escapeHtml(displayName) + ' convidou você para assistir junto!'
                    : escapeHtml(displayName) + ' quer ser seu amigo!';
        var subText =
            kind === 'friend_accepted'
                ? 'Toque para abrir o perfil'
                : kind === 'party_invite'
                    ? escapeHtml(options.roomSubtitle || 'Toque para entrar na sala agora')
                    : 'Toque para ver ou responder';

        var body = document.createElement('div');
        body.className = 'pk-social-toast-body';
        body.innerHTML =
            '<div class="pk-social-toast-kicker">' + kickerText + '</div>' +
            '<div class="pk-social-toast-title">' + titleText + '</div>' +
            '<div class="pk-social-toast-sub">' + subText + '</div>';
        body.addEventListener('click', function () {
            if (typeof options.onClick === 'function') {
                options.onClick();
            } else {
                global.location.href = href;
            }
        });

        var closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.className = 'pk-social-toast-close';
        closeBtn.setAttribute('aria-label', 'Fechar aviso');
        closeBtn.innerHTML = '<i class="fas fa-times"></i>';

        var dismiss = function () {
            toast.classList.remove('show');
            setTimeout(function () {
                if (toast.parentNode) toast.parentNode.removeChild(toast);
            }, 240);
        };
        closeBtn.addEventListener('click', dismiss);

        toast.appendChild(img);
        toast.appendChild(body);
        toast.appendChild(closeBtn);
        host.appendChild(toast);

        while (host.children.length > 3) {
            host.removeChild(host.firstElementChild);
        }

        requestAnimationFrame(function () {
            toast.classList.add('show');
        });
        setTimeout(dismiss, kind === 'party_invite' ? 9500 : 6500);
    }

    function ensureBadgeElement() {
        var badge = document.getElementById('nfNotifBadge') || document.getElementById('notifBadge');
        if (!badge) {
            var bellBtn = document.getElementById('nfNotifBtn') || document.getElementById('notifBellBtn');
            if (bellBtn) {
                badge = document.createElement('span');
                badge.id = 'nfNotifBadge';
                badge.className = 'nf-notif-badge pk-notif-count-badge hidden';
                badge.textContent = '0';
                bellBtn.appendChild(badge);
            }
        } else {
            badge.classList.remove('nf-notif-badge-dot');
            badge.classList.add('pk-notif-count-badge');
        }
        return badge;
    }

    function ensureListElement() {
        var listEl = document.getElementById('nfNotifList');
        if (listEl) return listEl;
        var menu = document.getElementById('nfNotifMenu') || document.getElementById('notifDropdown');
        if (!menu) return null;

        var headerRow = menu.firstElementChild;
        listEl = document.createElement('div');
        listEl.id = 'nfNotifList';

        if (menu.id === 'notifDropdown') {
            menu.innerHTML = '';
            if (headerRow) {
                var titleSpan = headerRow.querySelector('span');
                if (titleSpan) {
                    titleSpan.innerHTML = '<i class="far fa-bell text-red-500"></i> Notificações';
                }
                menu.appendChild(headerRow);
            } else {
                var hdr = document.createElement('div');
                hdr.className = 'nf-notif-title';
                hdr.textContent = 'Notificações';
                menu.appendChild(hdr);
            }
            menu.appendChild(listEl);
        } else {
            menu.appendChild(listEl);
        }
        return listEl;
    }

    function isDropdownOpen() {
        var wrap = document.getElementById('nfNotifWrap');
        var menu = document.getElementById('nfNotifMenu') || document.getElementById('notifDropdown');
        return Boolean((wrap && wrap.classList.contains('open')) || (menu && menu.classList.contains('open')));
    }

    function computeUnreadCounts() {
        var seenEntry = getUserSeenEntry();
        var seenSet = new Set(seenEntry.seenIds);
        var pendingReqs = Array.isArray(state.pendingRequests) ? state.pendingRequests : [];
        var pendingFriends = state.pendingFriendCount !== null
            ? Math.max(0, Number(state.pendingFriendCount) || 0)
            : pendingReqs.length;

        var unreadPendingCount = 0;
        if (pendingReqs.length > 0) {
            for (var r = 0; r < pendingReqs.length; r++) {
                var reqKey = 'fr_' + String(pendingReqs[r].sender_id || pendingReqs[r].request_id);
                if (!seenSet.has(reqKey)) unreadPendingCount++;
            }
        } else {
            if (pendingFriends === 0 && seenEntry.seenFriendCount > 0) {
                saveUserSeenEntry({ seenIds: seenEntry.seenIds, seenFriendCount: 0 });
                seenEntry.seenFriendCount = 0;
            }
            unreadPendingCount = Math.max(0, pendingFriends - seenEntry.seenFriendCount);
        }

        var acceptedEvents = Array.isArray(state.acceptedEvents) ? state.acceptedEvents : [];
        var unreadAcceptedCount = 0;
        for (var a = 0; a < acceptedEvents.length; a++) {
            var ev = acceptedEvents[a];
            if (!ev.read && !seenSet.has(String(ev.id))) {
                unreadAcceptedCount++;
            }
        }

        var partyInvites = Array.isArray(state.partyInvites) ? state.partyInvites : [];
        var unreadInviteCount = 0;
        for (var p = 0; p < partyInvites.length; p++) {
            var invKey = 'pi_' + String(partyInvites[p].id);
            if (!seenSet.has(invKey)) {
                unreadInviteCount++;
            }
        }

        var unreadAdmin = [];
        for (var i = 0; i < state.notifications.length; i++) {
            var n = state.notifications[i];
            if (!seenSet.has(String(n.id))) {
                unreadAdmin.push(n);
            }
        }

        return {
            seenSet: seenSet,
            unreadAdminCount: unreadAdmin.length,
            unreadFriendCount: unreadPendingCount,
            unreadAcceptedCount: unreadAcceptedCount,
            unreadInviteCount: unreadInviteCount,
            pendingFriends: pendingFriends,
            totalUnread: unreadAdmin.length + unreadPendingCount + unreadAcceptedCount + unreadInviteCount
        };
    }

    function markAllAsRead() {
        var prev = getUserSeenEntry();
        var merged = new Set(prev.seenIds);
        for (var i = 0; i < state.notifications.length; i++) {
            merged.add(String(state.notifications[i].id));
        }
        var pendingReqs = Array.isArray(state.pendingRequests) ? state.pendingRequests : [];
        for (var r = 0; r < pendingReqs.length; r++) {
            merged.add('fr_' + String(pendingReqs[r].sender_id || pendingReqs[r].request_id));
        }
        var partyInvites = Array.isArray(state.partyInvites) ? state.partyInvites : [];
        for (var p = 0; p < partyInvites.length; p++) {
            merged.add('pi_' + String(partyInvites[p].id));
        }
        var uid = getCurrentUserId();
        if (Array.isArray(state.acceptedEvents) && state.acceptedEvents.length > 0) {
            var social = getUserSocialState(uid);
            state.acceptedEvents = state.acceptedEvents.map(function (ev) {
                merged.add(String(ev.id));
                return Object.assign({}, ev, { read: true });
            });
            social.events = state.acceptedEvents.slice();
            saveUserSocialState(uid, social);
        }

        var pendingFriends = Math.max(0, Number(state.pendingFriendCount) || pendingReqs.length || 0);
        saveUserSeenEntry({
            seenIds: Array.from(merged),
            seenFriendCount: pendingFriends
        });

        var badge = ensureBadgeElement();
        if (badge) {
            badge.textContent = '0';
            badge.classList.add('hidden');
        }
    }

    async function handleInlineFriendDecision(action, senderId, senderName) {
        var sess = readAuthSession();
        if (!sess || !sess.access_token || !senderId) return;
        var uid = String(sess.user.id);

        if (action === 'accept') {
            markSelfAccepted(senderId);
        }

        var rpcName = action === 'accept' ? 'accept_friend_request' : 'decline_friend_request';
        try {
            var resp = await fetch(SUPABASE_URL + '/rest/v1/rpc/' + rpcName, {
                method: 'POST',
                headers: {
                    apikey: SUPABASE_ANON_KEY,
                    Authorization: 'Bearer ' + sess.access_token,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({ p_sender_id: senderId })
            });
            if (!resp || !resp.ok) return;

            state.pendingRequests = state.pendingRequests.filter(function (r) {
                return String(r.sender_id) !== String(senderId);
            });
            state.pendingFriendCount = state.pendingRequests.length;
            renderUI();

            if (action === 'accept' && global.__pkNotifySocialEvent) {
                global.__pkNotifySocialEvent(senderId, 'friend_accepted', readCurrentUserActor());
            }

            if (typeof global.dispatchEvent === 'function') {
                global.dispatchEvent(new CustomEvent('pk:social-update', {
                    detail: { kind: action === 'accept' ? 'friend_accepted_local' : 'friend_declined_local', targetUid: senderId, displayName: senderName }
                }));
            }
            refresh({ force: true });
        } catch (_) {}
    }

    function renderUI() {
        ensureStylesInjected();
        var badge = ensureBadgeElement();
        var listEl = ensureListElement();

        if (isDropdownOpen()) {
            markAllAsRead();
        }

        var counts = computeUnreadCounts();
        var bellBtn = document.getElementById('nfNotifBtn') || document.getElementById('notifBellBtn');
        var partyInvites = Array.isArray(state.partyInvites) ? state.partyInvites : [];
        if (bellBtn) {
            bellBtn.classList.toggle('pk-bell-has-invite', partyInvites.length > 0);
        }
        if (badge) {
            if (counts.totalUnread > 0) {
                badge.textContent = counts.totalUnread > 99 ? '99+' : String(counts.totalUnread);
                badge.classList.remove('hidden');
            } else {
                badge.textContent = '0';
                badge.classList.add('hidden');
            }
        }

        if (!listEl) return;

        var html = '';
        var pendingReqs = Array.isArray(state.pendingRequests) ? state.pendingRequests : [];
        var acceptedEvents = Array.isArray(state.acceptedEvents) ? state.acceptedEvents : [];

        if (partyInvites.length > 0) {
            html += '<div class="pk-notif-section-hdr"><span>Convites PK Party</span><a href="pkparty.html" style="color:#a78bfa;text-decoration:none;font-weight:700;">Abrir salas</a></div>';
            for (var p = 0; p < partyInvites.length; p++) {
                var inv = partyInvites[p];
                var invKey = 'pi_' + String(inv.id);
                var invUnread = !counts.seenSet.has(invKey) || state.unreadSnapshotIds.has(invKey);
                var invSender = inv.sender_name || 'Membro PK';
                var invAvatar = safeHttpUrl(inv.sender_photo, '') || getFallbackAvatar(invSender);
                var invRoomHref = '/pkparty.html?sala=' + encodeURIComponent(inv.room_code);
                var invRoomLabel = (inv.room_name || ('Sala ' + inv.room_code)) + ' · Cód. ' + inv.room_code;
                var invTime = formatRelativeTime(inv.created_at);

                html +=
                    '<div class="pk-notif-card is-party-invite' + (invUnread ? ' is-unread' : '') + '">' +
                        '<img class="pk-notif-avatar" src="' + escapeHtml(invAvatar) + '" alt="' + escapeHtml(invSender) + '" referrerpolicy="no-referrer">' +
                        '<div style="min-width:0;flex:1;">' +
                            '<div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:2px;">' +
                                '<span class="pk-notif-tag party-inv">Convite PK Party</span>' +
                                (invTime ? '<span style="font-size:10px;color:#8c8c8c;white-space:nowrap;">' + escapeHtml(invTime) + '</span>' : '') +
                            '</div>' +
                            '<div style="font-size:12.5px;font-weight:700;color:#fff;line-height:1.3;">' +
                                escapeHtml(invSender) + ' <span style="font-weight:500;color:#d4d4d8;">convidou você para assistir junto</span>' +
                            '</div>' +
                            '<div style="font-size:11px;color:#c4b5fd;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' +
                                escapeHtml(invRoomLabel + (inv.media_title ? ' · ' + inv.media_title : '')) +
                            '</div>' +
                            '<div class="pk-notif-inline-actions">' +
                                '<a href="' + escapeHtml(invRoomHref) + '" class="pk-notif-inline-btn join" data-pk-invite-join="' + escapeHtml(inv.id) + '" data-pk-invite-code="' + escapeHtml(inv.room_code) + '"><i class="fas fa-play" style="font-size:9px;"></i>Entrar na sala</a>' +
                                '<button type="button" class="pk-notif-inline-btn decline" data-pk-invite-dismiss="' + escapeHtml(inv.id) + '">Dispensar</button>' +
                            '</div>' +
                        '</div>' +
                    '</div>';
            }
        }

        if (pendingReqs.length > 0 || acceptedEvents.length > 0) {
            html += '<div class="pk-notif-section-hdr"><span>Amizades</span><a href="amigos.html" style="color:#60a5fa;text-decoration:none;font-weight:700;">Ver comunidade</a></div>';
        }

        for (var r = 0; r < pendingReqs.length; r++) {
            var req = pendingReqs[r];
            var reqKey = 'fr_' + String(req.sender_id || req.request_id);
            var reqUnread = !counts.seenSet.has(reqKey) || state.unreadSnapshotIds.has(reqKey) || state.unreadSnapshotIds.has('__friends__');
            var reqName = req.display_name || 'Membro PK';
            var reqAvatar = safeHttpUrl(req.photo_url, '') || getFallbackAvatar(reqName);
            var reqProfileUrl = buildProfileUrl(req.sender_id, reqName, req.username);
            var reqTime = formatRelativeTime(req.created_at);

            html +=
                '<div class="pk-notif-card is-friend-req' + (reqUnread ? ' is-unread' : '') + '">' +
                    '<a href="' + escapeHtml(reqProfileUrl) + '" style="flex-shrink:0;">' +
                        '<img class="pk-notif-avatar" src="' + escapeHtml(reqAvatar) + '" alt="' + escapeHtml(reqName) + '" referrerpolicy="no-referrer">' +
                    '</a>' +
                    '<div style="min-width:0;flex:1;">' +
                        '<div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:2px;">' +
                            '<span class="pk-notif-tag friend-req">Pedido recebido</span>' +
                            (reqTime ? '<span style="font-size:10px;color:#8c8c8c;white-space:nowrap;">' + escapeHtml(reqTime) + '</span>' : '') +
                        '</div>' +
                        '<a href="' + escapeHtml(reqProfileUrl) + '" style="color:#fff;text-decoration:none;display:block;font-size:12.5px;font-weight:700;line-height:1.3;">' +
                            escapeHtml(reqName) + ' <span style="font-weight:500;color:#d4d4d8;">enviou um pedido de amizade</span>' +
                        '</a>' +
                        '<div class="pk-notif-inline-actions">' +
                            '<button type="button" class="pk-notif-inline-btn accept" data-pk-notif-action="accept" data-pk-sender-id="' + escapeHtml(req.sender_id) + '" data-pk-sender-name="' + escapeHtml(reqName) + '">Aceitar</button>' +
                            '<button type="button" class="pk-notif-inline-btn decline" data-pk-notif-action="decline" data-pk-sender-id="' + escapeHtml(req.sender_id) + '" data-pk-sender-name="' + escapeHtml(reqName) + '">Recusar</button>' +
                        '</div>' +
                    '</div>' +
                '</div>';
        }

        if (pendingReqs.length === 0 && counts.pendingFriends > 0) {
            var friendUnread = counts.unreadFriendCount > 0 || state.unreadSnapshotIds.has('__friends__');
            html +=
                '<a href="amigos.html" class="pk-notif-card is-clickable is-friend-req' + (friendUnread ? ' is-unread' : '') + '">' +
                    '<div class="pk-notif-icon" style="background:rgba(0,99,229,0.22);color:#93c5fd;">' +
                        '<i class="fas fa-user-plus"></i>' +
                    '</div>' +
                    '<div style="min-width:0;flex:1;">' +
                        '<div style="font-size:12.5px;font-weight:700;color:#fff;">' +
                            counts.pendingFriends + ' pedido' + (counts.pendingFriends === 1 ? '' : 's') + ' de amizade' +
                        '</div>' +
                        '<div style="font-size:11px;color:#b3b3b3;margin-top:2px;">Toque para responder em Amigos</div>' +
                    '</div>' +
                '</a>';
        }

        for (var a = 0; a < acceptedEvents.length; a++) {
            var ev = acceptedEvents[a];
            var evUnread = !ev.read || !counts.seenSet.has(String(ev.id)) || state.unreadSnapshotIds.has(String(ev.id));
            var evName = ev.displayName || 'Membro PK';
            var evAvatar = safeHttpUrl(ev.photoURL, '') || getFallbackAvatar(evName);
            var evUrl = buildProfileUrl(ev.actorId, evName, ev.username);
            var evTime = formatRelativeTime(ev.createdAt);

            html +=
                '<a href="' + escapeHtml(evUrl) + '" class="pk-notif-card is-clickable is-accepted' + (evUnread ? ' is-unread' : '') + '">' +
                    '<img class="pk-notif-avatar" src="' + escapeHtml(evAvatar) + '" alt="' + escapeHtml(evName) + '" referrerpolicy="no-referrer">' +
                    '<div style="min-width:0;flex:1;">' +
                        '<div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:2px;">' +
                            '<span class="pk-notif-tag friend-ok">Amizade aceita</span>' +
                            (evTime ? '<span style="font-size:10px;color:#8c8c8c;white-space:nowrap;">' + escapeHtml(evTime) + '</span>' : '') +
                        '</div>' +
                        '<div style="font-size:12.5px;font-weight:700;color:#fff;line-height:1.3;">' +
                            escapeHtml(evName) + ' <span style="font-weight:500;color:#d4d4d8;">aceitou seu pedido de amizade!</span>' +
                        '</div>' +
                        '<div style="font-size:10.5px;color:#6ee7b7;margin-top:3px;font-weight:600;">Ver perfil <i class="fas fa-arrow-right" style="font-size:9px;margin-left:2px;"></i></div>' +
                    '</div>' +
                '</a>';
        }

        if (state.notifications.length > 0 && (pendingReqs.length > 0 || acceptedEvents.length > 0 || partyInvites.length > 0)) {
            html += '<div class="pk-notif-section-hdr" style="margin-top:4px;"><span>Novidades e Avisos</span></div>';
        }

        for (var i = 0; i < state.notifications.length; i++) {
            var n = state.notifications[i];
            var isLaunch = n.type === 'lancamento';
            var isUnread = !counts.seenSet.has(String(n.id)) || state.unreadSnapshotIds.has(String(n.id));
            var timeStr = formatRelativeTime(n.created_at);
            var safeHref = sanitizeLink(n.link);
            var thumbHtml = n.cover
                ? '<img class="pk-notif-cover" src="' + escapeHtml(n.cover) + '" alt="" loading="lazy" referrerpolicy="no-referrer">'
                : '<div class="pk-notif-icon" style="' + (isLaunch ? 'background:rgba(229,9,20,0.18);color:#f87171;' : 'background:rgba(245,158,11,0.18);color:#fbbf24;') + '"><i class="fas ' + (isLaunch ? 'fa-film' : 'fa-bullhorn') + '"></i></div>';

            var inner =
                thumbHtml +
                '<div style="min-width:0;flex:1;">' +
                    '<div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:3px;">' +
                        '<span class="pk-notif-tag ' + (isLaunch ? 'launch' : 'notice') + '">' + (isLaunch ? 'Lançamento' : 'Aviso') + '</span>' +
                        (timeStr ? '<span style="font-size:10px;color:#8c8c8c;white-space:nowrap;">' + escapeHtml(timeStr) + '</span>' : '') +
                    '</div>' +
                    '<div style="font-size:12.5px;font-weight:700;color:#fff;line-height:1.25;word-break:break-word;">' + escapeHtml(n.title) + '</div>' +
                    (n.message ? '<div style="font-size:11.5px;color:#a3a3a3;line-height:1.35;margin-top:2px;word-break:break-word;">' + escapeHtml(n.message) + '</div>' : '') +
                    (safeHref ? '<div style="font-size:10.5px;color:#60a5fa;margin-top:4px;font-weight:600;">Abrir <i class="fas fa-arrow-right" style="font-size:9px;margin-left:2px;"></i></div>' : '') +
                '</div>';

            if (safeHref) {
                html += '<a href="' + escapeHtml(safeHref) + '" class="pk-notif-card is-clickable' + (isUnread ? ' is-unread' : '') + '">' + inner + '</a>';
            } else {
                html += '<div class="pk-notif-card' + (isUnread ? ' is-unread' : '') + '">' + inner + '</div>';
            }
        }

        if (!html) {
            if (!state.loaded) {
                html = '<div style="color:#8c8c8c;font-size:12px;padding:14px 8px;text-align:center;">Carregando notificações...</div>';
            } else {
                html = '<div style="color:#8c8c8c;font-size:12px;padding:14px 8px;text-align:center;">Nenhuma notificação no momento.</div>';
            }
        }

        listEl.innerHTML = html;
        positionNotifMenu();
    }

    async function fetchAdminNotificationsFromServer(force) {
        var now = Date.now();
        if (!force && state.loaded && now - state.lastFetchedAt < FETCH_TTL_MS) {
            return state.notifications;
        }
        if (state.loadingPromise) return state.loadingPromise;

        state.loadingPromise = (async function () {
            var fetched = null;
            try {
                var resp = await fetch('/api/notifications', {
                    method: 'GET',
                    cache: 'no-store',
                    headers: { Accept: 'application/json' }
                });
                if (resp && resp.ok) {
                    var ct = String(resp.headers.get('content-type') || '').toLowerCase();
                    if (ct.includes('application/json')) {
                        var payload = await resp.json().catch(function () { return null; });
                        if (payload && Array.isArray(payload.notifications)) {
                            fetched = payload.notifications;
                        }
                    }
                }
            } catch (_) {}

            if (!Array.isArray(fetched)) {
                try {
                    var sbResp = await fetch(
                        SUPABASE_URL + '/rest/v1/site_notifications?select=id,type,title,message,link,cover,created_at&order=created_at.desc&limit=30',
                        {
                            method: 'GET',
                            cache: 'no-store',
                            headers: {
                                apikey: SUPABASE_ANON_KEY,
                                Authorization: 'Bearer ' + SUPABASE_ANON_KEY,
                                Accept: 'application/json'
                            }
                        }
                    );
                    if (sbResp && sbResp.ok) {
                        var sbRows = await sbResp.json().catch(function () { return null; });
                        if (Array.isArray(sbRows)) {
                            fetched = sbRows;
                        }
                    }
                } catch (_) {}
            }

            if (Array.isArray(fetched)) {
                state.notifications = normalizeNotificationList(fetched);
                state.loaded = true;
                state.lastFetchedAt = Date.now();
            } else {
                state.loaded = true;
            }
            return state.notifications;
        })().finally(function () {
            state.loadingPromise = null;
        });

        return state.loadingPromise;
    }

    async function fetchPublicProfilesByIds(accessToken, ids) {
        if (!accessToken || !Array.isArray(ids) || ids.length === 0) return [];
        try {
            var resp = await fetch(SUPABASE_URL + '/rest/v1/rpc/get_public_profiles', {
                method: 'POST',
                headers: {
                    apikey: SUPABASE_ANON_KEY,
                    Authorization: 'Bearer ' + accessToken,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({ p_ids: ids, p_search: null, p_limit: 50, p_offset: 0 })
            });
            if (resp && resp.ok) {
                var rows = await resp.json().catch(function () { return null; });
                return Array.isArray(rows) ? rows : [];
            }
        } catch (_) {}
        return [];
    }

    async function fetchSocialNotificationsIfNeeded(force) {
        var sess = readAuthSession();
        if (!sess || !sess.access_token || !sess.user || !sess.user.id) {
            if (state.pendingFriendCount === null) state.pendingFriendCount = 0;
            state.pendingRequests = [];
            state.acceptedEvents = [];
            return 0;
        }
        var uid = String(sess.user.id);
        if (state.lastUserId && state.lastUserId !== uid) {
            state.pendingFriendCount = null;
            state.pendingRequests = [];
            state.friendFetchAt = 0;
        }
        state.lastUserId = uid;

        var socialState = getUserSocialState(uid);
        state.acceptedEvents = Array.isArray(socialState.events) ? socialState.events : [];

        if (!force && state.pendingFriendCount !== null && Date.now() - state.friendFetchAt < SOCIAL_POLL_TTL_MS) {
            return state.pendingFriendCount;
        }
        if (state.friendFetchPromise) return state.friendFetchPromise;

        state.friendFetchPromise = (async function () {
            try {
                var headers = {
                    apikey: SUPABASE_ANON_KEY,
                    Authorization: 'Bearer ' + sess.access_token,
                    'Content-Type': 'application/json'
                };

                var results = await Promise.all([
                    fetch(SUPABASE_URL + '/rest/v1/rpc/get_pending_friend_requests', {
                        method: 'POST',
                        headers: headers,
                        body: '{}'
                    }).then(function (r) { return r && r.ok ? r.json() : null; }).catch(function () { return null; }),
                    fetch(SUPABASE_URL + '/rest/v1/friendships?select=friend_id,created_at&user_id=eq.' + encodeURIComponent(uid), {
                        method: 'GET',
                        headers: headers
                    }).then(function (r) { return r && r.ok ? r.json() : null; }).catch(function () { return null; }),
                    fetch(SUPABASE_URL + '/rest/v1/friend_requests?select=recipient_id,status&sender_id=eq.' + encodeURIComponent(uid) + '&status=eq.pending', {
                        method: 'GET',
                        headers: headers
                    }).then(function (r) { return r && r.ok ? r.json() : null; }).catch(function () { return null; })
                ]);

                var pendingRows = Array.isArray(results[0]) ? results[0] : null;
                var friendshipRows = Array.isArray(results[1]) ? results[1] : null;
                var sentRows = Array.isArray(results[2]) ? results[2] : null;

                var latestSocial = getUserSocialState(uid);
                var knownFriendsSet = new Set(latestSocial.knownFriendIds);
                var knownIncomingSet = new Set(latestSocial.knownIncomingIds);
                var knownSentSet = new Set(latestSocial.knownSentIds);
                var selfAcceptedSet = new Set(latestSocial.selfAcceptedIds);
                var toastedSet = new Set(latestSocial.toastedKeys);
                var events = Array.isArray(latestSocial.events) ? latestSocial.events.slice() : [];
                var existingAcceptedActorSet = new Set(
                    events.filter(function (e) { return e && e.kind === 'friend_accepted'; }).map(function (e) { return String(e.actorId); })
                );

                // 1. Incoming pending requests
                if (pendingRows) {
                    state.pendingRequests = pendingRows;
                    state.pendingFriendCount = pendingRows.length;

                    if (latestSocial.initialized) {
                        for (var i = 0; i < pendingRows.length; i++) {
                            var req = pendingRows[i];
                            var sid = String(req.sender_id || '');
                            var toastKey = 'in_' + sid + '_' + String(req.request_id || '');
                            if (sid && !knownIncomingSet.has(sid) && !toastedSet.has(toastKey)) {
                                toastedSet.add(toastKey);
                                buildProfileUrl(sid, req.display_name, req.username);
                                showSocialToast({
                                    kind: 'friend_received',
                                    actorId: sid,
                                    displayName: req.display_name || 'Membro PK',
                                    username: req.username || '',
                                    photoURL: req.photo_url || ''
                                });
                            }
                        }
                    }
                    latestSocial.knownIncomingIds = pendingRows.map(function (r) { return String(r.sender_id); });
                }

                // 2. Detect accepted friend requests (sent request became friendship, or new friendship not self-accepted)
                if (friendshipRows) {
                    var currentFriendIds = friendshipRows.map(function (r) { return String(r.friend_id); }).filter(Boolean);
                    var newlyAcceptedIds = [];
                    var fsCreatedMap = {};
                    for (var f = 0; f < friendshipRows.length; f++) {
                        var fid = String(friendshipRows[f].friend_id || '');
                        if (!fid) continue;
                        fsCreatedMap[fid] = friendshipRows[f].created_at || new Date().toISOString();
                        var wasSentByMe = knownSentSet.has(fid);
                        var wasKnownFriend = knownFriendsSet.has(fid);
                        var isSelfAccepted = selfAcceptedSet.has(fid);
                        if (!isSelfAccepted && !wasKnownFriend && (latestSocial.initialized || wasSentByMe)) {
                            newlyAcceptedIds.push(fid);
                        }
                    }

                    if (newlyAcceptedIds.length > 0) {
                        var profiles = await fetchPublicProfilesByIds(sess.access_token, newlyAcceptedIds);
                        var profMap = {};
                        for (var p = 0; p < profiles.length; p++) {
                            profMap[String(profiles[p].id)] = profiles[p];
                        }
                        for (var n = 0; n < newlyAcceptedIds.length; n++) {
                            var accId = newlyAcceptedIds[n];
                            var prof = profMap[accId] || {};
                            var accName = prof.display_name || 'Membro PK';
                            var accPhoto = prof.photo_url || '';
                            var accUser = prof.username || '';
                            var createdIso = fsCreatedMap[accId] || new Date().toISOString();
                            var evId = 'fa_' + accId;

                            if (!existingAcceptedActorSet.has(accId)) {
                                events.unshift({
                                    id: evId,
                                    kind: 'friend_accepted',
                                    actorId: accId,
                                    displayName: accName,
                                    username: accUser,
                                    photoURL: accPhoto,
                                    createdAt: createdIso,
                                    read: false
                                });
                                existingAcceptedActorSet.add(accId);
                            }

                            var accToastKey = 'acc_' + accId;
                            if (!toastedSet.has(accToastKey)) {
                                toastedSet.add(accToastKey);
                                buildProfileUrl(accId, accName, accUser);
                                showSocialToast({
                                    kind: 'friend_accepted',
                                    actorId: accId,
                                    displayName: accName,
                                    username: accUser,
                                    photoURL: accPhoto
                                });
                            }
                        }
                    }

                    // Keep selfAcceptedIds only if not yet observed or keep small window cleanly
                    var nextSelfAccepted = Array.from(selfAcceptedSet).filter(function (id) {
                        return currentFriendIds.indexOf(id) !== -1;
                    });
                    latestSocial.selfAcceptedIds = nextSelfAccepted;
                    latestSocial.knownFriendIds = currentFriendIds;
                }

                // 3. Merge outgoing pending requests into knownSentIds so cross-session accepts are always recognized
                if (sentRows && friendshipRows) {
                    var currentSentSet = new Set(sentRows.map(function (r) { return String(r.recipient_id); }));
                    latestSocial.knownSentIds = Array.from(currentSentSet);
                }

                latestSocial.initialized = true;
                latestSocial.toastedKeys = Array.from(toastedSet);
                latestSocial.events = events.slice(0, 25);
                latestSocial.lastSyncAt = Date.now();
                state.acceptedEvents = latestSocial.events;
                saveUserSocialState(uid, latestSocial);
                state.friendFetchAt = Date.now();
            } catch (_) {}
            if (state.pendingFriendCount === null) state.pendingFriendCount = 0;
            return state.pendingFriendCount;
        })().finally(function () {
            state.friendFetchPromise = null;
        });

        return state.friendFetchPromise;
    }

    function recordOutgoingRequest(targetUid) {
        var uid = getCurrentUserId();
        var cleanTarget = String(targetUid || '').trim();
        if (!uid || uid === 'guest' || !cleanTarget) return;
        var social = getUserSocialState(uid);
        if (social.knownSentIds.indexOf(cleanTarget) === -1) {
            social.knownSentIds.push(cleanTarget);
        }
        saveUserSocialState(uid, social);
    }

    function markSelfAccepted(targetUid) {
        var uid = getCurrentUserId();
        var cleanTarget = String(targetUid || '').trim();
        if (!uid || uid === 'guest' || !cleanTarget) return;
        var social = getUserSocialState(uid);
        if (social.selfAcceptedIds.indexOf(cleanTarget) === -1) {
            social.selfAcceptedIds.push(cleanTarget);
        }
        if (social.knownFriendIds.indexOf(cleanTarget) === -1) {
            social.knownFriendIds.push(cleanTarget);
        }
        saveUserSocialState(uid, social);
    }

    function pushLiveSocialEvent(kind, actor) {
        var uid = getCurrentUserId();
        if (!uid || uid === 'guest' || !actor || !actor.id) return;
        var actorId = String(actor.id);
        var displayName = actor.displayName || actor.display_name || 'Membro PK';
        var username = actor.username || '';
        var photoURL = actor.photoURL || actor.photo_url || '';
        var social = getUserSocialState(uid);
        var toastedSet = new Set(social.toastedKeys);

        if (kind === 'friend_accepted') {
            if (social.selfAcceptedIds.indexOf(actorId) !== -1) return;
            var existingIdx = social.events.findIndex(function (e) { return e && e.kind === 'friend_accepted' && String(e.actorId) === actorId; });
            if (existingIdx === -1) {
                social.events.unshift({
                    id: 'fa_' + actorId,
                    kind: 'friend_accepted',
                    actorId: actorId,
                    displayName: displayName,
                    username: username,
                    photoURL: photoURL,
                    createdAt: new Date().toISOString(),
                    read: false
                });
            }
            if (social.knownFriendIds.indexOf(actorId) === -1) {
                social.knownFriendIds.push(actorId);
            }
            social.knownSentIds = social.knownSentIds.filter(function (id) { return id !== actorId; });
            var accKey = 'acc_' + actorId;
            if (!toastedSet.has(accKey)) {
                toastedSet.add(accKey);
                buildProfileUrl(actorId, displayName, username);
                showSocialToast({
                    kind: 'friend_accepted',
                    actorId: actorId,
                    displayName: displayName,
                    username: username,
                    photoURL: photoURL
                });
            }
            social.toastedKeys = Array.from(toastedSet);
            social.initialized = true;
            state.acceptedEvents = social.events.slice(0, 25);
            saveUserSocialState(uid, social);
            renderUI();
        } else if (kind === 'friend_received') {
            var inKey = 'in_live_' + actorId;
            if (social.knownIncomingIds.indexOf(actorId) === -1) {
                social.knownIncomingIds.push(actorId);
            }
            if (!toastedSet.has(inKey)) {
                toastedSet.add(inKey);
                buildProfileUrl(actorId, displayName, username);
                showSocialToast({
                    kind: 'friend_received',
                    actorId: actorId,
                    displayName: displayName,
                    username: username,
                    photoURL: photoURL
                });
            }
            social.toastedKeys = Array.from(toastedSet);
            social.initialized = true;
            saveUserSocialState(uid, social);
            refresh({ force: true });
        }
    }

    function isIndexPage() {
        try {
            var p = String(global.location && global.location.pathname ? global.location.pathname : '').toLowerCase();
            return p === '' || p === '/' || p === '/index.html' || p.endsWith('/index.html');
        } catch (_) {
            return false;
        }
    }

    function isPartyPage() {
        try {
            var p = String(global.location && global.location.pathname ? global.location.pathname : '').toLowerCase();
            return p.indexOf('pkparty') !== -1;
        } catch (_) {
            return false;
        }
    }

    function getSnoozedInvitesSet() {
        try {
            var raw = global.sessionStorage ? global.sessionStorage.getItem(AUTO_INVITE_SNOOZE_KEY) : null;
            var arr = raw ? JSON.parse(raw) : [];
            return new Set(Array.isArray(arr) ? arr.map(String) : []);
        } catch (_) {
            return new Set();
        }
    }

    function snoozeInviteForSession(inviteId) {
        try {
            if (!global.sessionStorage || !inviteId) return;
            var set = getSnoozedInvitesSet();
            set.add(String(inviteId));
            global.sessionStorage.setItem(AUTO_INVITE_SNOOZE_KEY, JSON.stringify(Array.from(set).slice(-50)));
        } catch (_) {}
    }

    function normalizePartyInvite(raw) {
        if (!raw || typeof raw !== 'object' || !raw.room_code) return null;
        return {
            id: String(raw.id || ('pi_' + raw.room_code + '_' + (raw.sender_id || 'u'))),
            room_id: raw.room_id || null,
            room_code: String(raw.room_code || '').trim().toUpperCase(),
            room_name: String(raw.room_name || ('Sala ' + raw.room_code)).trim(),
            media_title: String(raw.media_title || '').trim(),
            media_cover: safeHttpUrl(raw.media_cover, ''),
            sender_id: String(raw.sender_id || ''),
            sender_name: String(raw.sender_name || 'Membro PK').trim(),
            sender_username: String(raw.sender_username || '').trim(),
            sender_photo: safeHttpUrl(raw.sender_photo, ''),
            recipient_id: String(raw.recipient_id || ''),
            status: raw.status || 'pending',
            created_at: String(raw.created_at || new Date().toISOString())
        };
    }

    async function updatePartyInviteRemote(inviteId, nextStatus, useKeepalive) {
        var cleanId = String(inviteId || '').trim();
        if (!cleanId) return;
        state.partyInvites = state.partyInvites.filter(function (i) { return String(i.id) !== cleanId; });
        snoozeInviteForSession(cleanId);
        renderUI();
        closeAutoInviteModal();

        var sess = readAuthSession();
        if (!sess || !sess.access_token) return;
        try {
            await fetch('/api/party-invites/' + encodeURIComponent(cleanId) + '/dismiss', {
                method: 'POST',
                keepalive: Boolean(useKeepalive),
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: 'Bearer ' + sess.access_token
                },
                body: JSON.stringify({ status: nextStatus === 'accepted' ? 'accepted' : 'dismissed' })
            }).catch(function () {});
        } catch (_) {}
    }

    function closeAutoInviteModal() {
        var modal = document.getElementById('pkPartyAutoInviteModal');
        if (modal) {
            modal.classList.remove('open');
        }
    }

    function showAutoInviteModal(invite) {
        if (!document || !document.body || !invite || !invite.room_code) return;
        ensureStylesInjected();

        var modal = document.getElementById('pkPartyAutoInviteModal');
        if (!modal) {
            modal = document.createElement('div');
            modal.id = 'pkPartyAutoInviteModal';
            modal.setAttribute('role', 'dialog');
            modal.setAttribute('aria-modal', 'true');
            modal.setAttribute('aria-label', 'Convite para PK Party');
            document.body.appendChild(modal);
        }

        var senderName = invite.sender_name || 'Membro PK';
        var senderAvatar = safeHttpUrl(invite.sender_photo, '') || getFallbackAvatar(senderName);
        var coverUrl = safeHttpUrl(invite.media_cover, '');
        var roomLabel = invite.room_name || ('Sala ' + invite.room_code);
        var targetHref = '/pkparty.html?sala=' + encodeURIComponent(invite.room_code);

        modal.innerHTML =
            '<div class="pk-auto-invite-card">' +
                '<div class="pk-auto-invite-banner">' +
                    (coverUrl ? '<img class="cover" src="' + escapeHtml(coverUrl) + '" alt="" referrerpolicy="no-referrer">' : '') +
                    '<div class="pk-auto-invite-banner-scrim"></div>' +
                    '<div class="pk-auto-invite-sender">' +
                        '<img class="pk-auto-invite-avatar" src="' + escapeHtml(senderAvatar) + '" alt="' + escapeHtml(senderName) + '" referrerpolicy="no-referrer" onerror="this.onerror=null;this.src=\'' + escapeHtml(getFallbackAvatar(senderName)) + '\';">' +
                        '<div style="min-width:0;flex:1;">' +
                            '<div style="font-size:10px;font-weight:900;letter-spacing:.08em;text-transform:uppercase;color:#93c5fd;">Convite PK Party</div>' +
                            '<div style="font-size:16px;font-weight:800;color:#fff;line-height:1.25;margin-top:2px;">' + escapeHtml(senderName) + ' convidou você!</div>' +
                        '</div>' +
                    '</div>' +
                '</div>' +
                '<div class="pk-auto-invite-body">' +
                    '<div class="pk-auto-invite-room-box">' +
                        '<div style="font-size:13px;font-weight:800;color:#fff;">' + escapeHtml(roomLabel) + ' <span style="color:#60a5fa;font-family:monospace;">#' + escapeHtml(invite.room_code) + '</span></div>' +
                        '<div style="font-size:12px;color:#a1a1aa;">' +
                            (invite.media_title ? ('Assistindo agora: <strong style="color:#e4e4e7;">' + escapeHtml(invite.media_title) + '</strong>') : 'Entre na sala para assistir sincronizado com a galera.') +
                        '</div>' +
                    '</div>' +
                    '<div class="pk-auto-invite-actions">' +
                        '<button type="button" id="pkAutoInvJoinBtn" class="pk-auto-invite-btn-primary"><i class="fas fa-play"></i><span>Entrar na Sala Agora</span></button>' +
                        '<div class="pk-auto-invite-row2">' +
                            '<button type="button" id="pkAutoInvLaterBtn" class="pk-auto-invite-btn-sec">Ver no sininho depois</button>' +
                            '<button type="button" id="pkAutoInvDeclineBtn" class="pk-auto-invite-btn-sec">Recusar</button>' +
                        '</div>' +
                    '</div>' +
                '</div>' +
            '</div>';

        var joinBtn = modal.querySelector('#pkAutoInvJoinBtn');
        var laterBtn = modal.querySelector('#pkAutoInvLaterBtn');
        var declineBtn = modal.querySelector('#pkAutoInvDeclineBtn');

        if (joinBtn) {
            joinBtn.addEventListener('click', function () {
                updatePartyInviteRemote(invite.id, 'accepted', true);
                global.location.href = targetHref;
            });
        }
        if (laterBtn) {
            laterBtn.addEventListener('click', function () {
                snoozeInviteForSession(invite.id);
                closeAutoInviteModal();
            });
        }
        if (declineBtn) {
            declineBtn.addEventListener('click', function () {
                updatePartyInviteRemote(invite.id, 'dismissed', false);
            });
        }

        modal.onclick = function (e) {
            if (e && e.target === modal) {
                snoozeInviteForSession(invite.id);
                closeAutoInviteModal();
            }
        };
        modal.classList.add('open');
    }

    function maybeAutoShowIndexPartyInvite() {
        if (!isIndexPage() || !Array.isArray(state.partyInvites) || state.partyInvites.length === 0) return;
        var snoozed = getSnoozedInvitesSet();
        var nextInvite = null;
        for (var i = 0; i < state.partyInvites.length; i++) {
            var inv = state.partyInvites[i];
            if (inv && inv.status === 'pending' && !snoozed.has(String(inv.id))) {
                nextInvite = inv;
                break;
            }
        }
        if (!nextInvite) return;
        var modal = document.getElementById('pkPartyAutoInviteModal');
        if (modal && modal.classList.contains('open')) return;
        showAutoInviteModal(nextInvite);
    }

    async function fetchPartyInvitesIfNeeded(force) {
        var sess = readAuthSession();
        if (!sess || !sess.access_token || !sess.user || !sess.user.id) {
            state.partyInvites = [];
            return [];
        }
        if (!force && Date.now() - state.inviteFetchAt < INVITE_POLL_TTL_MS) {
            return state.partyInvites;
        }
        if (state.inviteFetchPromise) return state.inviteFetchPromise;

        state.inviteFetchPromise = (async function () {
            var collected = [];
            try {
                var apiResp = await fetch('/api/party-invites', {
                    method: 'GET',
                    cache: 'no-store',
                    headers: {
                        Accept: 'application/json',
                        Authorization: 'Bearer ' + sess.access_token
                    }
                });
                if (apiResp && apiResp.ok) {
                    var apiJson = await apiResp.json().catch(function () { return null; });
                    if (apiJson && Array.isArray(apiJson.invites)) {
                        collected = apiJson.invites;
                    }
                }
            } catch (_) {}

            if (collected.length === 0) {
                try {
                    var sbResp = await fetch(
                        SUPABASE_URL + '/rest/v1/party_room_invites?select=id,room_id,room_code,room_name,media_title,media_cover,sender_id,sender_name,sender_username,sender_photo,recipient_id,status,created_at&recipient_id=eq.' + encodeURIComponent(sess.user.id) + '&status=eq.pending&order=created_at.desc&limit=20',
                        {
                            method: 'GET',
                            cache: 'no-store',
                            headers: {
                                apikey: SUPABASE_ANON_KEY,
                                Authorization: 'Bearer ' + sess.access_token,
                                Accept: 'application/json'
                            }
                        }
                    );
                    if (sbResp && sbResp.ok) {
                        var sbRows = await sbResp.json().catch(function () { return null; });
                        if (Array.isArray(sbRows)) collected = sbRows;
                    }
                } catch (_) {}
            }

            var normalized = [];
            var seen = new Set();
            for (var i = 0; i < collected.length; i++) {
                var norm = normalizePartyInvite(collected[i]);
                if (norm && !seen.has(norm.id)) {
                    seen.add(norm.id);
                    normalized.push(norm);
                }
            }
            state.partyInvites = normalized;
            state.inviteFetchAt = Date.now();
            return state.partyInvites;
        })().finally(function () {
            state.inviteFetchPromise = null;
        });

        return state.inviteFetchPromise;
    }

    function pushLivePartyInvite(rawInvite) {
        var uid = getCurrentUserId();
        var inv = normalizePartyInvite(rawInvite);
        if (!uid || uid === 'guest' || !inv) return;
        if (inv.sender_id && inv.sender_id === uid) return;

        var filtered = state.partyInvites.filter(function (item) {
            return String(item.id) !== String(inv.id);
        });
        state.partyInvites = [inv].concat(filtered).slice(0, 20);
        state.inviteFetchAt = Date.now();
        renderUI();

        if (isIndexPage()) {
            maybeAutoShowIndexPartyInvite();
        } else if (!isPartyPage()) {
            var roomHref = '/pkparty.html?sala=' + encodeURIComponent(inv.room_code);
            showSocialToast({
                kind: 'party_invite',
                actorId: inv.sender_id,
                displayName: inv.sender_name,
                username: inv.sender_username,
                photoURL: inv.sender_photo,
                roomSubtitle: (inv.room_name || ('Sala ' + inv.room_code)) + (inv.media_title ? ' · ' + inv.media_title : ''),
                href: roomHref,
                onClick: function () {
                    updatePartyInviteRemote(inv.id, 'accepted', true);
                    global.location.href = roomHref;
                }
            });
        }
    }

    function snapshotUnreadBeforeOpen() {
        var counts = computeUnreadCounts();
        state.unreadSnapshotIds.clear();
        if (counts.unreadFriendCount > 0) {
            state.unreadSnapshotIds.add('__friends__');
        }
        var pendingReqs = Array.isArray(state.pendingRequests) ? state.pendingRequests : [];
        for (var r = 0; r < pendingReqs.length; r++) {
            var reqKey = 'fr_' + String(pendingReqs[r].sender_id || pendingReqs[r].request_id);
            if (!counts.seenSet.has(reqKey)) state.unreadSnapshotIds.add(reqKey);
        }
        for (var p = 0; p < state.partyInvites.length; p++) {
            var piKey = 'pi_' + String(state.partyInvites[p].id);
            if (!counts.seenSet.has(piKey)) state.unreadSnapshotIds.add(piKey);
        }
        for (var a = 0; a < state.acceptedEvents.length; a++) {
            var ev = state.acceptedEvents[a];
            if (!ev.read || !counts.seenSet.has(String(ev.id))) {
                state.unreadSnapshotIds.add(String(ev.id));
            }
        }
        for (var i = 0; i < state.notifications.length; i++) {
            if (!counts.seenSet.has(String(state.notifications[i].id))) {
                state.unreadSnapshotIds.add(String(state.notifications[i].id));
            }
        }
    }

    function positionNotifMenu() {
        var wrap = document.getElementById('nfNotifWrap');
        var menu = document.getElementById('nfNotifMenu') || document.getElementById('notifDropdown');
        var listEl = document.getElementById('nfNotifList');
        if (!wrap || !menu) return;

        if (!menu.classList.contains('open')) {
            menu.style.left = '';
            menu.style.right = '';
            menu.style.top = '';
            menu.style.width = '';
            menu.style.minWidth = '';
            menu.style.maxWidth = '';
            menu.style.maxHeight = '';
            if (listEl) listEl.style.maxHeight = '';
            return;
        }

        var vw = Math.min(
            global.innerWidth || 0,
            (document.documentElement && document.documentElement.clientWidth) || global.innerWidth || 360
        ) || 360;
        var vh = global.innerHeight || (document.documentElement && document.documentElement.clientHeight) || 640;
        var edgePad = vw <= 420 ? 10 : 12;
        var wrapRect = wrap.getBoundingClientRect();
        if (!wrapRect.width && !wrapRect.height) return;

        var targetWidth = vw <= 640
            ? Math.min(400, Math.max(240, vw - edgePad * 2))
            : Math.min(368, Math.max(280, vw - 24));

        var targetLeft = vw <= 640
            ? Math.round((vw - targetWidth) / 2)
            : Math.round(wrapRect.right - targetWidth);
        targetLeft = Math.max(edgePad, Math.min(targetLeft, vw - edgePad - targetWidth));

        menu.style.width = targetWidth + 'px';
        menu.style.minWidth = '0px';
        menu.style.maxWidth = (vw - edgePad * 2) + 'px';
        menu.style.left = Math.round(targetLeft - wrapRect.left) + 'px';
        menu.style.right = 'auto';
        menu.style.top = 'calc(100% + 10px)';

        var bottomOffset = vw <= 768 ? 72 : 16;
        var menuTop = wrapRect.bottom + 10;
        var availMenuH = Math.max(200, Math.floor(vh - menuTop - bottomOffset));
        menu.style.maxHeight = availMenuH + 'px';

        if (listEl) {
            var titleEl = menu.querySelector('.nf-notif-title');
            var titleH = titleEl ? Math.ceil(titleEl.getBoundingClientRect().height) + 10 : 38;
            var listMaxH = Math.max(140, Math.min(420, availMenuH - titleH - 24));
            listEl.style.maxHeight = listMaxH + 'px';
        }
    }

    function handleBellOpened() {
        snapshotUnreadBeforeOpen();
        markAllAsRead();
        renderUI();
        positionNotifMenu();
        requestAnimationFrame(positionNotifMenu);
        refresh({ force: true, skipFriendFetch: false });
    }

    function bindDomEvents() {
        if (!document) return;

        if (!state.domBound) {
            state.domBound = true;

            document.addEventListener('click', function (e) {
                var target = e && e.target ? e.target : null;
                if (!target || typeof target.closest !== 'function') return;

                var joinInvEl = target.closest('[data-pk-invite-join]');
                if (joinInvEl) {
                    var jId = joinInvEl.getAttribute('data-pk-invite-join');
                    updatePartyInviteRemote(jId, 'accepted', true);
                    return;
                }

                var dismissInvBtn = target.closest('[data-pk-invite-dismiss]');
                if (dismissInvBtn) {
                    e.preventDefault();
                    e.stopPropagation();
                    var dId = dismissInvBtn.getAttribute('data-pk-invite-dismiss');
                    updatePartyInviteRemote(dId, 'dismissed', false);
                    return;
                }

                var actionBtn = target.closest('[data-pk-notif-action]');
                if (actionBtn) {
                    e.preventDefault();
                    e.stopPropagation();
                    var action = actionBtn.getAttribute('data-pk-notif-action');
                    var senderId = actionBtn.getAttribute('data-pk-sender-id');
                    var senderName = actionBtn.getAttribute('data-pk-sender-name') || 'Membro PK';
                    actionBtn.disabled = true;
                    handleInlineFriendDecision(action, senderId, senderName);
                    return;
                }

                var bellTrigger = target.closest('#nfNotifBtn, #notifBellBtn, [onclick*="nfNotifWrap"]');
                if (bellTrigger) {
                    setTimeout(function () {
                        if (isDropdownOpen()) {
                            handleBellOpened();
                        } else {
                            markAllAsRead();
                            renderUI();
                            positionNotifMenu();
                        }
                    }, 0);
                    return;
                }

                var clearBtn = target.closest('#clearNotifBtn');
                if (clearBtn) {
                    markAllAsRead();
                    renderUI();
                    positionNotifMenu();
                    return;
                }

                if (!target.closest('#nfNotifWrap')) {
                    setTimeout(positionNotifMenu, 0);
                }
            }, true);

            global.addEventListener('resize', positionNotifMenu, { passive: true });
            global.addEventListener('orientationchange', function () {
                setTimeout(positionNotifMenu, 60);
            }, { passive: true });

            global.addEventListener('storage', function (e) {
                if (e && (e.key === SEEN_STORAGE_KEY || e.key === SOCIAL_STORAGE_KEY || e.key === AUTH_STORAGE_KEY)) {
                    var socialState = getUserSocialState(getCurrentUserId());
                    state.acceptedEvents = socialState.events || [];
                    renderUI();
                }
            });

            global.addEventListener('focus', function () {
                refresh({ force: false });
            });

            if (document.addEventListener) {
                document.addEventListener('visibilitychange', function () {
                    if (document.visibilityState === 'visible') {
                        refresh({ force: false });
                    }
                });
            }
        }

        if (typeof global.toggleHeaderDropdown === 'function' && !global.toggleHeaderDropdown.__pkNotifWrapped) {
            var origToggle = global.toggleHeaderDropdown;
            var wrappedToggle = function (wrapId) {
                var res = origToggle.apply(this, arguments);
                if (wrapId === 'nfNotifWrap') {
                    if (isDropdownOpen()) {
                        handleBellOpened();
                    } else {
                        markAllAsRead();
                        renderUI();
                        positionNotifMenu();
                    }
                } else {
                    positionNotifMenu();
                }
                return res;
            };
            wrappedToggle.__pkNotifWrapped = true;
            global.toggleHeaderDropdown = wrappedToggle;
        }

        global.populateHeaderNotifications = function (pendingRequestsCount) {
            if (typeof pendingRequestsCount === 'number' && isFinite(pendingRequestsCount)) {
                state.pendingFriendCount = Math.max(0, pendingRequestsCount);
                state.friendFetchAt = Date.now();
            }
            renderUI();
            if (!state.loaded || Date.now() - state.lastFetchedAt >= FETCH_TTL_MS) {
                refresh({ force: false, skipFriendFetch: typeof pendingRequestsCount === 'number' });
            }
        };
    }

    async function refresh(options) {
        var opts = options || {};
        bindDomEvents();

        var socialState = getUserSocialState(getCurrentUserId());
        state.acceptedEvents = socialState.events || [];
        renderUI();

        var tasks = [
            fetchAdminNotificationsFromServer(Boolean(opts.force)),
            fetchPartyInvitesIfNeeded(Boolean(opts.force))
        ];
        if (!opts.skipFriendFetch && (state.pendingFriendCount === null || opts.force)) {
            tasks.push(fetchSocialNotificationsIfNeeded(Boolean(opts.force)));
        } else if (!opts.skipFriendFetch && Date.now() - state.friendFetchAt >= SOCIAL_POLL_TTL_MS) {
            tasks.push(fetchSocialNotificationsIfNeeded(false));
        }

        await Promise.all(tasks);
        bindDomEvents();
        renderUI();
        maybeAutoShowIndexPartyInvite();
    }

    function startPolling() {
        if (state.pollTimer) return;
        state.pollTimer = setInterval(function () {
            if (document && document.visibilityState === 'visible') {
                refresh({ force: true });
            }
        }, POLL_INTERVAL_MS);
    }

    function init() {
        bindDomEvents();
        refresh({ force: true });
        startPolling();
    }

    global.PKNotifications = {
        refresh: refresh,
        markAllAsRead: markAllAsRead,
        recordOutgoingRequest: recordOutgoingRequest,
        markSelfAccepted: markSelfAccepted,
        pushLiveSocialEvent: pushLiveSocialEvent,
        pushLivePartyInvite: pushLivePartyInvite,
        setPendingFriendRequests: function (count) {
            state.pendingFriendCount = Math.max(0, Number(count) || 0);
            state.friendFetchAt = Date.now();
            bindDomEvents();
            renderUI();
            if (!state.loaded) {
                refresh({ force: false, skipFriendFetch: true });
            }
        },
        getUnreadCount: function () {
            return computeUnreadCounts().totalUnread;
        },
        getNotifications: function () {
            return state.notifications.slice();
        },
        getPendingRequests: function () {
            return state.pendingRequests.slice();
        },
        getAcceptedEvents: function () {
            return state.acceptedEvents.slice();
        },
        getPartyInvites: function () {
            return state.partyInvites.slice();
        }
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
    global.addEventListener('load', function () {
        bindDomEvents();
        renderUI();
    });
})(typeof window !== 'undefined' ? window : globalThis);

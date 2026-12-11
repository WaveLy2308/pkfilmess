import path from 'path';

const TARGET_PAGES = new Set([
  'index.html',
  'catalogo.html',
  'pesquisar.html',
  'detalhes.html',
  'infantil.html',
  'player.html',
  'perfil.html',
  'pkparty.html',
  'login.html',
  'tv.html',
  'admin.html',
  'vip.html',
  'amigos.html'
]);

const SYNC_IPTV_HEAD_SCRIPT = `<script id="pkIptvHeadBootstrap">
(function () {
    var AUTH_KEY = 'pkfilmes_supabase_auth';
    var USER_PREFIX = 'pk_user_iptv_config_';
    var VIP_PREFIX = 'pk_vip_status_';
    var USER_PH = '__PK_IPTV_USER__';
    var PASS_PH = '__PK_IPTV_PASS__';
    var STREAM_KEYS = ['player', 'url', 'embed_url', 'embed', 'link', 'video', 'stream', 'stream_url'];
    var NON_IPTV_HOSTS = {
        'awnagk.gviudclrb.com': true,
        'fcoidok.cisantkdh.com': true,
        'redetoons.fun': true,
        'redetoons.cards': true,
        'hugh.cdn.rumble.cloud': true,
        '1a-1791.com': true,
        'youtube.com': true,
        'www.youtube.com': true,
        'm.youtube.com': true,
        'youtu.be': true
    };
    var XTREAM_RE = /^(https?:\\/\\/[^/?#]+)\\/(movie|series|live)\\/([^/?#]+)\\/([^/?#]+)(\\/.*)?$/i;
    var ROOT_XTREAM_RE = /^(https?:\\/\\/[^/?#]+)\\/([^/?#]+)\\/([^/?#]+)\\/(\\d+(?:\\.[a-z0-9]{2,5})?(?:[?#].*)?)$/i;
    var KNOWN_IPTV_HOST_RE = /(?:^|\\.)(?:imugosi|egecalu)\\.[a-z0-9.-]+$/i;

    function cleanPart(v) {
        var s = String(v == null ? '' : v).trim();
        if (!s || s.length > 128 || /[\\s/\\\\@?#\\x00-\\x1f\\x7f]/.test(s)) return '';
        return s;
    }

    function normalizeHost(raw) {
        var s = String(raw == null ? '' : raw).trim();
        if (!s) return '';
        var withScheme = /^https?:\\/\\//i.test(s) ? s : 'http://' + s;
        try {
            var u = new URL(withScheme);
            if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
            if (u.username || u.password) return '';
            var h = u.hostname.toLowerCase();
            if (!h || h === 'localhost' || h === '0.0.0.0' || h === '::1' || h === '[::1]') return '';
            if (/^(?:127\\.|10\\.|192\\.168\\.|169\\.254\\.|172\\.(?:1[6-9]|2\\d|3[01])\\.)/.test(h)) return '';
            return u.origin;
        } catch (_) {
            return '';
        }
    }

    function normalizeCfg(raw) {
        if (!raw || typeof raw !== 'object') return null;
        if (raw.isVipAuto === true) return { isVipAuto: true, autoApply: true, source: 'vip' };
        var user = cleanPart(raw.username);
        var pass = cleanPart(raw.password);
        if (!user || !pass) return null;
        var host = raw.host ? normalizeHost(raw.host) : '';
        if (raw.host && !host) return null;
        return { username: user, password: pass, host: host };
    }

    function getAuthUid() {
        try {
            var raw = localStorage.getItem(AUTH_KEY);
            if (!raw) return '';
            var parsed = JSON.parse(raw);
            var sess = (parsed && parsed.currentSession) ? parsed.currentSession : parsed;
            return (sess && sess.user && sess.user.id) ? String(sess.user.id) : '';
        } catch (_) {
            return '';
        }
    }

    function isVipUser(uidOverride) {
        var uid = String(uidOverride || getAuthUid() || '').trim();
        if (!uid) return false;
        try {
            var rawVip = localStorage.getItem(VIP_PREFIX + uid);
            if (rawVip) {
                var parsedVip = JSON.parse(rawVip);
                if (parsedVip && (parsedVip.isVip === true || parsedVip.vip === true || parsedVip.vip_duo === true || parsedVip.premium === true)) {
                    return true;
                }
            }
        } catch (_) {}
        try {
            var rawProf = localStorage.getItem('currentUserProfile');
            if (rawProf) {
                var prof = JSON.parse(rawProf);
                var profUid = prof && (prof.uid || prof.id) ? String(prof.uid || prof.id) : '';
                if (profUid === uid && (prof.isVip === true || prof.vip === true || prof.vip_duo === true || prof.premium === true)) {
                    return true;
                }
            }
        } catch (_) {}
        return false;
    }

    function getManualUserIptvConfig(uidOverride) {
        var uid = String(uidOverride || getAuthUid() || '').trim();
        if (!uid) return null;
        try {
            var raw = localStorage.getItem(USER_PREFIX + uid);
            if (raw) {
                var parsed = normalizeCfg(JSON.parse(raw));
                if (parsed && !parsed.isVipAuto) return parsed;
            }
        } catch (_) {}
        try {
            var rawAuth = localStorage.getItem(AUTH_KEY);
            if (rawAuth) {
                var authObj = JSON.parse(rawAuth);
                var sess = (authObj && authObj.currentSession) ? authObj.currentSession : authObj;
                if (sess && sess.user && String(sess.user.id) === uid) {
                    var metaCfg = normalizeCfg(sess.user.user_metadata && sess.user.user_metadata.pk_iptv_config);
                    if (metaCfg && !metaCfg.isVipAuto) {
                        try { localStorage.setItem(USER_PREFIX + uid, JSON.stringify(metaCfg)); } catch (_) {}
                        return metaCfg;
                    }
                }
            }
        } catch (_) {}
        return null;
    }

    function getUserIptvConfig(uidOverride) {
        var uid = String(uidOverride || getAuthUid() || '').trim();
        if (!uid) return null;
        var manual = getManualUserIptvConfig(uid);
        if (manual) return manual;
        if (isVipUser(uid)) return { isVipAuto: true, autoApply: true, source: 'vip' };
        return null;
    }

    function isIptvStreamUrl(rawUrl) {
        if (!rawUrl) return false;
        var s = String(rawUrl).trim();
        if (!s) return false;
        var im = s.match(/<iframe[^>]+src=["']([^"']+)["']/i);
        if (im && im[1]) s = im[1].trim();
        if (s.indexOf(USER_PH) !== -1 || s.indexOf(PASS_PH) !== -1) return true;
        if (/\\/(?:movie|series|live)\\/[^/?#]+\\/[^/?#]+(?:\\/|$)/i.test(s)) return true;
        if (/\\.ts(?:[?#]|$)/i.test(s)) return true;
        try {
            var u = new URL(s);
            var h = u.hostname.toLowerCase();
            if (NON_IPTV_HOSTS[h]) return false;
            if (KNOWN_IPTV_HOST_RE.test(h)) return true;
            if (/^\\/\\d+\\/\\d+\\/\\d+(?:\\.[a-z0-9]+)?$/i.test(u.pathname)) return true;
        } catch (_) {}
        return false;
    }

    function isIptvCatalogItem(item) {
        if (!item || typeof item !== 'object') return false;
        var idStr = String(item.id || '').trim().toLowerCase();
        if (idStr.indexOf('iptv-') === 0) return true;
        for (var i = 0; i < STREAM_KEYS.length; i++) {
            var raw = item[STREAM_KEYS[i]];
            var val = (raw && typeof raw === 'object') ? (raw.url || raw.embed_url || raw.player || raw.link || '') : raw;
            if (isIptvStreamUrl(val)) return true;
        }
        if (Array.isArray(item.temporadas)) {
            for (var t = 0; t < item.temporadas.length; t++) {
                var eps = item.temporadas[t] && item.temporadas[t].episodios;
                if (Array.isArray(eps)) {
                    for (var e = 0; e < eps.length; e++) {
                        if (isIptvCatalogItem(eps[e])) return true;
                    }
                }
            }
        }
        if (Array.isArray(item.episodios)) {
            for (var k = 0; k < item.episodios.length; k++) {
                if (isIptvCatalogItem(item.episodios[k])) return true;
            }
        }
        return false;
    }

    function applyCredentialsToUrl(rawUrl, cfgOverride) {
        var str = String(rawUrl || '').trim();
        if (!str) return '';
        var cfg = normalizeCfg(cfgOverride) || getUserIptvConfig();
        if (!cfg || cfg.isVipAuto) return str;
        var uEnc = encodeURIComponent(cfg.username);
        var pEnc = encodeURIComponent(cfg.password);
        var m = str.match(XTREAM_RE);
        if (m) {
            return (cfg.host || m[1]) + '/' + m[2].toLowerCase() + '/' + uEnc + '/' + pEnc + (m[5] || '');
        }
        var rm = str.match(ROOT_XTREAM_RE);
        if (rm && isIptvStreamUrl(str)) {
            return (cfg.host || rm[1]) + '/' + uEnc + '/' + pEnc + '/' + rm[4];
        }
        return str;
    }

    function redactCredentialsInUrl(rawUrl) {
        var str = String(rawUrl || '').trim();
        if (!str) return '';
        var m = str.match(XTREAM_RE);
        if (m) {
            return m[1] + '/' + m[2].toLowerCase() + '/' + USER_PH + '/' + PASS_PH + (m[5] || '');
        }
        var rm = str.match(ROOT_XTREAM_RE);
        if (rm && isIptvStreamUrl(str)) {
            return rm[1] + '/' + USER_PH + '/' + PASS_PH + '/' + rm[4];
        }
        return str;
    }

    function rewriteItem(item, cfgOverride) {
        if (!item || typeof item !== 'object') return item;
        var cfg = normalizeCfg(cfgOverride) || getUserIptvConfig();
        if (!cfg || cfg.isVipAuto || !isIptvCatalogItem(item)) return item;
        var copy = Object.assign({}, item);
        for (var i = 0; i < STREAM_KEYS.length; i++) {
            var key = STREAM_KEYS[i];
            var v = copy[key];
            if (typeof v === 'string' && isIptvStreamUrl(v)) {
                copy[key] = applyCredentialsToUrl(v, cfg);
            } else if (v && typeof v === 'object') {
                copy[key] = rewriteItem(v, cfg);
            }
        }
        if (Array.isArray(copy.temporadas)) {
            copy.temporadas = copy.temporadas.map(function (season) {
                if (!season || typeof season !== 'object' || !Array.isArray(season.episodios)) return season;
                return Object.assign({}, season, {
                    episodios: season.episodios.map(function (ep) { return rewriteItem(ep, cfg); })
                });
            });
        }
        if (Array.isArray(copy.episodios)) {
            copy.episodios = copy.episodios.map(function (ep) { return rewriteItem(ep, cfg); });
        }
        return copy;
    }

    function filterCatalog(items, cfgOverride) {
        if (!Array.isArray(items)) return [];
        var cfg = normalizeCfg(cfgOverride) || getUserIptvConfig();
        if (!cfg) {
            var out = [];
            for (var i = 0; i < items.length; i++) {
                if (items[i] && !isIptvCatalogItem(items[i])) out.push(items[i]);
            }
            return out;
        }
        if (cfg.isVipAuto) {
            return items;
        }
        var mapped = new Array(items.length);
        for (var j = 0; j < items.length; j++) {
            mapped[j] = items[j] ? rewriteItem(items[j], cfg) : items[j];
        }
        return mapped;
    }

    function withPrivateProxyParam(proxyUrl, isPrivate) {
        var s = String(proxyUrl || '').trim();
        if (!s || !isPrivate) return s;
        if (/[?&]private=1(?:&|$)/.test(s)) return s;
        return s + (s.indexOf('?') !== -1 ? '&' : '?') + 'private=1';
    }

    window.__pkIptv = {
        getUserIptvConfig: getUserIptvConfig,
        getManualUserIptvConfig: getManualUserIptvConfig,
        hasUserIptvConfig: function () { return !!getUserIptvConfig(); },
        hasManualIptvConfig: function (uid) { return !!getManualUserIptvConfig(uid); },
        isVipUser: isVipUser,
        isIptvStreamUrl: isIptvStreamUrl,
        isIptvCatalogItem: isIptvCatalogItem,
        applyCredentialsToUrl: applyCredentialsToUrl,
        redactCredentialsInUrl: redactCredentialsInUrl,
        rewriteItem: rewriteItem,
        filterCatalog: filterCatalog,
        withPrivateProxyParam: withPrivateProxyParam
    };
})();
</script>`;

export function pkIptvCatalogPlugin() {
  return {
    name: 'pk-iptv-catalog-bootstrap',
    transformIndexHtml: {
      order: 'pre' as const,
      handler(html: string, ctx: { filename?: string; path?: string }) {
        const rawBase = path.basename(ctx?.filename || ctx?.path || '');
        const pageName = (rawBase && rawBase !== '/' ? rawBase : 'index.html').toLowerCase();
        if (!TARGET_PAGES.has(pageName) || html.includes('id="pkIptvHeadBootstrap"')) {
          return html;
        }
        if (html.includes('</head>')) {
          return html.replace('</head>', `${SYNC_IPTV_HEAD_SCRIPT}\n</head>`);
        }
        return html;
      },
    },
  };
}

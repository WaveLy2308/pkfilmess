(function (global) {
    'use strict';

    var TMDB_API_KEY_DEFAULT = 'af8b0300c48e26a8b4da9bbf571515ce';
    var TMDB_BASE_URL_DEFAULT = 'https://api.themoviedb.org/3';
    var CATALOG_CACHE_TTL_MS = 10 * 60 * 1000;

    var _catalogCache = null;
    var _catalogExpiresAt = 0;
    var _catalogInFlight = null;
    var _lastCatalogError = null;
    var _episodesCache = new Map();
    var _episodesInFlight = new Map();
    var _vodInfoCache = new Map();
    var _vodInfoInFlight = new Map();
    var _tmdbDetailsCache = new Map();

    function getStoredAccessToken() {
        try {
            var raw = localStorage.getItem('pkfilmes_supabase_auth');
            if (!raw) return '';
            var parsed = JSON.parse(raw);
            var sess = parsed && parsed.currentSession ? parsed.currentSession : parsed;
            if (sess && typeof sess.access_token === 'string' && sess.access_token.trim()) {
                return sess.access_token.trim();
            }
        } catch (_) {}
        return '';
    }

    function isTokenExpiringSoon(token, skewMs) {
        if (!token) return true;
        try {
            var parts = String(token).split('.');
            if (parts.length !== 3) return true;
            var b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
            var payload = JSON.parse(atob(b64));
            if (!payload || !payload.exp) return false;
            return payload.exp * 1000 <= Date.now() + (Number(skewMs) || 10000);
        } catch (_) {
            return true;
        }
    }

    async function waitForAuthReady(maxWaitMs) {
        var limit = Number(maxWaitMs || 6000);
        try {
            var pending = [];
            if (global.__pkActiveAuthPromise) pending.push(Promise.resolve(global.__pkActiveAuthPromise).catch(function () {}));
            if (global.__pkRefreshSessionPromise) pending.push(Promise.resolve(global.__pkRefreshSessionPromise).catch(function () {}));
            if (pending.length > 0) {
                await Promise.race([
                    Promise.all(pending),
                    new Promise(function (r) { setTimeout(r, limit); })
                ]);
                return;
            }
        } catch (_) {}
        await new Promise(function (r) { setTimeout(r, Math.min(1200, limit)); });
    }

    async function extractHttpError(res) {
        var msg = 'HTTP ' + res.status;
        var code = '';
        try {
            var ct = String(res.headers && res.headers.get ? res.headers.get('content-type') || '' : '');
            if (ct.indexOf('application/json') >= 0) {
                var body = await res.json();
                if (body && body.error) {
                    msg += ': ' + String(body.error);
                }
                if (body && body.code) {
                    code = String(body.code);
                }
            }
        } catch (_) {}
        var err = new Error(msg);
        err.status = res.status;
        err.code = code;
        return err;
    }

    function installProtectedFetchInterceptor() {
        if (typeof global.fetch !== 'function' || global.__pkProtectedFetchInstalled) return;
        global.__pkProtectedFetchInstalled = true;
        var nativeFetch = global.fetch.bind(global);
        global.fetch = function (input, init) {
            try {
                var rawUrl = typeof input === 'string' ? input : (input && input.url ? input.url : '');
                if (rawUrl) {
                    var baseOrigin = (global.location && global.location.origin) ? global.location.origin : 'http://localhost';
                    var parsedUrl = new URL(rawUrl, baseOrigin);
                    var isSameOrigin = parsedUrl.origin === baseOrigin;
                    var isProtectedPath =
                        parsedUrl.pathname.indexOf('/api/') === 0 ||
                        parsedUrl.pathname.indexOf('/play/') === 0;
                    var isPublicRoute =
                        (parsedUrl.pathname === '/api/catalog' || parsedUrl.pathname === '/api/filmes') &&
                        parsedUrl.searchParams.get('preview') === '1';

                    if (isSameOrigin && isProtectedPath && !isPublicRoute) {
                        var token = getStoredAccessToken();
                        var nextInit = Object.assign({}, init || {});
                        if (!nextInit.credentials) nextInit.credentials = 'same-origin';
                        var hdrs = new Headers(
                            nextInit.headers || (typeof Request !== 'undefined' && input instanceof Request ? input.headers : undefined)
                        );
                        if (token && !hdrs.has('Authorization')) {
                            hdrs.set('Authorization', 'Bearer ' + token);
                        }
                        nextInit.headers = hdrs;
                        return nativeFetch(input, nextInit);
                    }
                }
            } catch (_) {}
            return nativeFetch(input, init);
        };
    }

    installProtectedFetchInterceptor();

    // Neutralize any legacy IPTV/GitHub gating checks across older scripts
    global.__pkIptv = {
        getUserIptvConfig: function () { return null; },
        hasUserIptvConfig: function () { return true; },
        isIptvStreamUrl: function () { return false; },
        isIptvCatalogItem: function () { return false; },
        applyCredentialsToUrl: function (url) { return String(url || ''); },
        redactCredentialsInUrl: function (url) { return String(url || ''); },
        rewriteItem: function (item) { return item; },
        filterCatalog: function (items) { return Array.isArray(items) ? items : []; },
        withPrivateProxyParam: function (url) { return String(url || ''); }
    };

    function isRedeMuviItem(m) {
        if (!m || typeof m !== 'object') return false;
        var badUrl = String(m.player || m.url || '');
        if (/githubusercontent\.com|WaveLy2308|redetoons/i.test(badUrl)) return false;
        return Boolean(m.muvi_id || m.episode_id || m.isEpisode || m.series_id);
    }

    function purgeLegacyStorageKeys() {
        try {
            if (localStorage.getItem('pk_catalog_source_ver') !== 'redemuvi_v2') {
                localStorage.removeItem('cached_filmes_db');
                localStorage.setItem('pk_catalog_source_ver', 'redemuvi_v2');
            }
            var toRemove = [];
            for (var i = 0; i < localStorage.length; i++) {
                var k = localStorage.key(i);
                if (!k) continue;
                if (
                    k === 'gh_githubToken' ||
                    k === 'gh_githubRepo' ||
                    k === 'gh_githubPath' ||
                    k.indexOf('cached_githubData_') === 0 ||
                    k.indexOf('pk_user_iptv_config_') === 0 ||
                    k.indexOf('pk_admin_iptv_config_') === 0 ||
                    k.indexOf('pk_vip_iptv_grant_') === 0
                ) {
                    toRemove.push(k);
                }
            }
            for (var j = 0; j < toRemove.length; j++) {
                localStorage.removeItem(toRemove[j]);
            }
        } catch (_) {}
    }

    purgeLegacyStorageKeys();

    function fixMojibake(str) {
        if (!str) return '';
        var result = String(str);
        var win1252ToByte = {
            0x20AC: 0x80, 0x201A: 0x82, 0x0192: 0x83, 0x201E: 0x84, 0x2026: 0x85, 0x2020: 0x86, 0x2021: 0x87,
            0x02C6: 0x88, 0x2030: 0x89, 0x0160: 0x8A, 0x2039: 0x8B, 0x0152: 0x8C, 0x017D: 0x8E,
            0x2018: 0x91, 0x2019: 0x92, 0x201C: 0x93, 0x201D: 0x94, 0x2022: 0x95, 0x2013: 0x96, 0x2014: 0x97,
            0x02DC: 0x98, 0x2122: 0x99, 0x0161: 0x9A, 0x203A: 0x9B, 0x0153: 0x9C, 0x017E: 0x9E, 0x0178: 0x9F
        };
        var canDecodeAsSingleBytes = true;
        var hasHighByte = false;
        for (var c = 0; c < result.length; c++) {
            var codePt = result.charCodeAt(c);
            if (codePt > 0xFF && win1252ToByte[codePt] === undefined) {
                canDecodeAsSingleBytes = false;
                break;
            }
            if (codePt >= 0xC2) {
                hasHighByte = true;
            }
        }
        if (canDecodeAsSingleBytes && hasHighByte && /[\u00C2-\u00F4][\u0080-\u00BF\u20AC\u201A\u0192\u201E\u2026\u2020\u2021\u02C6\u2030\u0160\u2039\u0152\u017D\u2018\u2019\u201C\u201D\u2022\u2013\u2014\u02DC\u2122\u0161\u203A\u0153\u017E\u0178]/.test(result)) {
            try {
                var len = result.length;
                var bytes = new Uint8Array(len);
                for (var i = 0; i < len; i++) {
                    var code = result.charCodeAt(i);
                    bytes[i] = win1252ToByte[code] !== undefined ? win1252ToByte[code] : (code & 0xFF);
                }
                var decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
                if (decoded && decoded !== result) return decoded;
            } catch (_) {}
        }
        if (/[\u00C2\u00C3\u00E2]/.test(result)) {
            return result
                .replace(/Ã¡/g, 'á').replace(/Ã /g, 'à').replace(/Ã¢/g, 'â').replace(/Ã£/g, 'ã').replace(/Ã¤/g, 'ä')
                .replace(/Ã©/g, 'é').replace(/Ã¨/g, 'è').replace(/Ãª/g, 'ê').replace(/Ã«/g, 'ë')
                .replace(/Ã­/g, 'í').replace(/Ã¬/g, 'ì').replace(/Ã®/g, 'î').replace(/Ã¯/g, 'ï')
                .replace(/Ã³/g, 'ó').replace(/Ã²/g, 'ò').replace(/Ã´/g, 'ô').replace(/Ãµ/g, 'õ').replace(/Ã¶/g, 'ö')
                .replace(/Ãº/g, 'ú').replace(/Ã¹/g, 'ù').replace(/Ã»/g, 'û').replace(/Ã¼/g, 'ü')
                .replace(/Ã§/g, 'ç').replace(/Ã±/g, 'ñ')
                .replace(/Ã\u0081/g, 'Á').replace(/Ã\u0089/g, 'É').replace(/Ã\u008D/g, 'Í')
                .replace(/Ã\u0093/g, 'Ó').replace(/Ã\u009A/g, 'Ú').replace(/Ã\u0087/g, 'Ç')
                .replace(/Ã\u0083/g, 'Ã').replace(/Ã\u0095/g, 'Õ')
                .replace(/â\u0080\u0093/g, '–').replace(/â\u0080\u0094/g, '—').replace(/â\u0080\u0099/g, "'")
                .replace(/â\u0080\u009C/g, '"').replace(/â\u0080\u009D/g, '"').replace(/Â(?=[\u0080-\u00BF])/g, '');
        }
        return result;
    }

    function getTmdbId(item) {
        if (!item) return '';
        if (typeof item === 'string' || typeof item === 'number') {
            var raw = String(item).split('_')[0].trim();
            return /^\d{1,12}$/.test(raw) ? raw : '';
        }
        var explicit = String(item.tmdb_id || item.tmdbId || '').trim();
        if (/^\d{1,12}$/.test(explicit)) return explicit;
        var fromId = String(item.id || '').split('_')[0].trim();
        return /^\d{1,12}$/.test(fromId) ? fromId : '';
    }

    function safeDomId(prefix, val) {
        var clean = String(val || 'geral')
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '');
        return String(prefix || 'row-') + (clean || 'geral');
    }

    function uniqueDomId(prefix, val, usedSet) {
        var base = safeDomId(prefix, val);
        if (!usedSet || typeof usedSet.has !== 'function') return base;
        if (!usedSet.has(base)) {
            usedSet.add(base);
            return base;
        }
        var n = 2;
        while (usedSet.has(base + '-' + n)) {
            n += 1;
        }
        var unique = base + '-' + n;
        usedSet.add(unique);
        return unique;
    }

    function escapeHtml(str) {
        return String(str == null ? '' : str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function groupMovieCategories(movies, options) {
        var opts = options || {};
        var minItems = Number(opts.minItems != null ? opts.minItems : 3);
        var divertidos = (opts.divertidos && typeof opts.divertidos === 'object') ? opts.divertidos : {};
        var usedIds = new Set(Array.isArray(opts.reservedIds) ? opts.reservedIds : ['row-lancamentos-recente', 'row-series-especial']);
        var byCat = new Map();
        var list = Array.isArray(movies) ? movies : [];

        for (var i = 0; i < list.length; i++) {
            var m = list[i];
            if (!m || m.isSerie) continue;
            var catName = fixMojibake(m.categoria || 'Outros').trim() || 'Outros';
            var arr = byCat.get(catName);
            if (!arr) {
                arr = [];
                byCat.set(catName, arr);
            }
            arr.push(m);
        }

        var result = [];
        byCat.forEach(function (items, category) {
            if (items.length < minItems) return;
            var lowerCat = category.toLowerCase();
            var displayName = divertidos[lowerCat] || category.toUpperCase();
            var rowId = uniqueDomId('row-', category, usedIds);
            result.push({
                category: category,
                displayName: displayName,
                rowId: rowId,
                items: items
            });
        });

        return result;
    }

    function findItemInCatalog(list, targetId) {
        if (!Array.isArray(list) || !targetId) return null;
        var key = String(targetId).trim();
        var head = key.replace(/_S.*$/i, '');
        return list.find(function (m) {
            return m && String(m.id) === key;
        }) || list.find(function (m) {
            return m && (String(m.id).startsWith(key + '_') || String(m.id) === head + '_S');
        }) || list.find(function (m) {
            return m && (String(m.tmdb_id || '') === key || String(m.muvi_id || '') === key);
        }) || null;
    }

    function normalizeItem(raw) {
        if (!raw || typeof raw !== 'object') return null;
        var item = Object.assign({}, raw);
        item.nome = fixMojibake(item.nome || item.title || item.name || '');
        item.categoria = fixMojibake(item.categoria || (item.isSerie ? 'Séries' : 'Filmes'));
        item.isSerie = Boolean(item.isSerie || (item.id && String(item.id).includes('_S')));
        if (!item.tmdb_id) {
            var detected = getTmdbId(item);
            if (detected) item.tmdb_id = detected;
        }
        return item;
    }

    function getCachedDb() {
        try {
            var raw = localStorage.getItem('cached_filmes_db');
            if (!raw) return [];
            var parsed = JSON.parse(raw);
            return Array.isArray(parsed)
                ? parsed.filter(isRedeMuviItem).map(normalizeItem).filter(Boolean)
                : [];
        } catch (_) {
            return [];
        }
    }

    function saveSlimCache(items) {
        if (!Array.isArray(items) || items.length === 0) return;
        try {
            var slim = items.slice(0, 250).map(function (m) {
                if (!m || typeof m !== 'object') return m;
                var copy = Object.assign({}, m);
                delete copy.rave;
                return copy;
            });
            localStorage.setItem('cached_filmes_db', JSON.stringify(slim));
        } catch (_) {}
    }

    function setCatalogCache(rawItems) {
        if (!Array.isArray(rawItems) || rawItems.length === 0) return [];
        var map = new Map();
        for (var i = 0; i < rawItems.length; i++) {
            var norm = normalizeItem(rawItems[i]);
            if (!norm || !norm.id) continue;
            var key = String(norm.id);
            if (!map.has(key)) map.set(key, norm);
        }
        var list = Array.from(map.values());
        if (list.length > 0) {
            _lastCatalogError = null;
            _catalogCache = list;
            _catalogExpiresAt = Date.now() + CATALOG_CACHE_TTL_MS;
            saveSlimCache(list);
        }
        return list;
    }

    async function fetchCatalogPageFrom(basePath, page, limit, signal, allowAuthRetry) {
        var sep = basePath.indexOf('?') >= 0 ? '&' : '?';
        var url = basePath + sep + 'page=' + page + '&limit=' + limit;
        var res = await fetch(url, { signal: signal });
        if (allowAuthRetry && res.status === 401) {
            await waitForAuthReady(3500);
            res = await fetch(url, { signal: signal });
        }
        if (!res.ok) throw await extractHttpError(res);
        return await res.json();
    }

    async function fetchCatalogPaginatedFrom(basePath, signal, allowAuthRetry) {
        var pageLimit = 10000;
        var first = await fetchCatalogPageFrom(basePath, 1, pageLimit, signal, allowAuthRetry);
        var items = Array.isArray(first && first.items) ? first.items.slice() : [];
        var total = Number((first && first.total) || items.length);
        var limit = Number((first && first.limit) || pageLimit);
        var totalPages = Math.max(1, Math.ceil(total / limit));

        for (var p = 2; p <= totalPages; p++) {
            var res = await fetchCatalogPageFrom(basePath, p, limit, signal, allowAuthRetry);
            var pageItems = res && Array.isArray(res.items) ? res.items : [];
            for (var idx = 0; idx < pageItems.length; idx++) {
                items.push(pageItems[idx]);
            }
        }
        return items;
    }

    async function fetchStaticSeedCatalog(signal) {
        var res = await fetch('/data/redemuvi-catalog.json', { signal: signal });
        if (!res.ok) throw await extractHttpError(res);
        var data = await res.json();
        return Array.isArray(data) ? data : (Array.isArray(data && data.items) ? data.items : []);
    }

    async function fetchCatalog(options) {
        var opts = options || {};
        var force = Boolean(opts.force);
        var timeoutMs = Number(opts.timeoutMs || 45000);
        var now = Date.now();

        if (!force && Array.isArray(_catalogCache) && _catalogCache.length > 0 && now < _catalogExpiresAt) {
            return _catalogCache;
        }
        if (_catalogInFlight) return _catalogInFlight;

        _catalogInFlight = (async function () {
            var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
            var timer = controller ? setTimeout(function () { controller.abort(); }, timeoutMs) : null;
            try {
                var tokenBefore = getStoredAccessToken();
                if ((!tokenBefore || isTokenExpiringSoon(tokenBefore, 10000)) && (global.__pkActiveAuthPromise || global.__pkRefreshSessionPromise)) {
                    await waitForAuthReady(4500);
                }

                var rawList = null;
                var sig = controller ? controller.signal : undefined;

                // 1. Primary server catalog API (fast 9s cap so Vercel issues never block loading)
                try {
                    var apiCtrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
                    var apiTimer = apiCtrl ? setTimeout(function () { apiCtrl.abort(); }, 9000) : null;
                    try {
                        var res = await fetch('/api/catalog?all=1', { signal: apiCtrl ? apiCtrl.signal : sig });
                        if (res.status === 401) {
                            await waitForAuthReady(3500);
                            res = await fetch('/api/catalog?all=1', { signal: apiCtrl ? apiCtrl.signal : sig });
                        }
                        if (!res.ok) throw await extractHttpError(res);
                        var data = await res.json();
                        rawList = Array.isArray(data) ? data : (Array.isArray(data && data.items) ? data.items : []);
                        if (!rawList.length) throw new Error('empty_all_response');
                    } catch (allErr) {
                        if (sig && sig.aborted) throw allErr;
                        if (allErr && allErr.status !== 401 && allErr.name !== 'AbortError') {
                            rawList = await fetchCatalogPaginatedFrom('/api/catalog', sig, true);
                        } else {
                            throw allErr;
                        }
                    } finally {
                        if (apiTimer) clearTimeout(apiTimer);
                    }
                } catch (_) {
                    rawList = null;
                }

                // 2. Standalone RedeMuvi Vercel endpoint (/api/redemuvi)
                if (!Array.isArray(rawList) || rawList.length === 0) {
                    try {
                        rawList = await fetchCatalogPaginatedFrom('/api/redemuvi', sig, false);
                    } catch (_) {
                        rawList = null;
                    }
                }

                // 3. Static CDN RedeMuvi snapshot (/data/redemuvi-catalog.json)
                if (!Array.isArray(rawList) || rawList.length === 0) {
                    rawList = await fetchStaticSeedCatalog(sig);
                }

                return setCatalogCache(rawList || []);
            } catch (err) {
                _lastCatalogError = err && err.message ? String(err.message) : String(err || 'Erro desconhecido');
                console.warn('Erro ao carregar catálogo RedeMuvi:', err);
                return Array.isArray(_catalogCache) && _catalogCache.length > 0 ? _catalogCache : getCachedDb();
            } finally {
                if (timer) clearTimeout(timer);
                _catalogInFlight = null;
            }
        })();

        return _catalogInFlight;
    }

    async function fetchItemById(id) {
        var targetId = String(id || '').trim();
        if (!targetId) return null;
        var wantsEpisode = /_S\d+E\d+/i.test(targetId);

        if (Array.isArray(_catalogCache)) {
            var hit = findItemInCatalog(_catalogCache, targetId);
            if (hit && (!wantsEpisode || String(hit.id) === targetId)) return hit;
        }

        try {
            var tokenBefore = getStoredAccessToken();
            if ((!tokenBefore || isTokenExpiringSoon(tokenBefore, 10000)) && (global.__pkActiveAuthPromise || global.__pkRefreshSessionPromise)) {
                await waitForAuthReady(6500);
            }
            var itemUrl = '/api/catalog?id=' + encodeURIComponent(targetId);
            var res = await fetch(itemUrl);
            if (res.status === 401) {
                await waitForAuthReady(4500);
                res = await fetch(itemUrl);
            }
            if (res.ok) {
                var data = await res.json();
                if (data && data.item) return normalizeItem(data.item);
            }
        } catch (_) {}

        try {
            var fullList = await fetchCatalog();
            if (Array.isArray(fullList) && fullList.length > 0) {
                var catHit = findItemInCatalog(fullList, targetId);
                if (catHit) {
                    if (wantsEpisode && catHit.isSerie && !/_S\d+E\d+/i.test(String(catHit.id || ''))) {
                        var epMatch = targetId.match(/^(.+?)_S(\d+)E(\d+)$/i);
                        var epRes = await fetchSeriesEpisodes(catHit);
                        if (epRes && Array.isArray(epRes.episodes) && epMatch) {
                            var sNum = parseInt(epMatch[2], 10);
                            var eNum = parseInt(epMatch[3], 10);
                            var foundEp = epRes.episodes.find(function (e) {
                                return Number(e.season_num) === sNum && Number(e.episode_num) === eNum;
                            });
                            if (foundEp) {
                                return normalizeItem(Object.assign({}, catHit, foundEp, {
                                    series_name: catHit.nome,
                                    categoria: catHit.categoria || 'Séries',
                                    isSerie: true,
                                    isEpisode: true
                                }));
                            }
                        }
                    }
                    return catHit;
                }
            }
        } catch (_) {}

        try {
            var playing = JSON.parse(localStorage.getItem('playingNow') || 'null');
            if (playing && String(playing.id) === targetId) return normalizeItem(playing);
        } catch (_) {}

        var localList = getCachedDb();
        return localList.find(function (m) {
            if (!m) return false;
            if (String(m.id) === targetId) return true;
            return !wantsEpisode && String(m.id).startsWith(targetId + '_');
        }) || null;
    }

    async function fetchVodInfo(muviId) {
        var cleanId = String(muviId || '').replace(/^mv_/i, '').trim();
        if (!/^\d{1,12}$/.test(cleanId)) return null;
        if (_vodInfoCache.has(cleanId)) return _vodInfoCache.get(cleanId);
        if (_vodInfoInFlight.has(cleanId)) return _vodInfoInFlight.get(cleanId);

        var p = (async function () {
            try {
                var data = null;
                try {
                    var url = '/api/muvi/vod-info/' + encodeURIComponent(cleanId);
                    var res = await fetch(url);
                    if (res.status === 401) {
                        await waitForAuthReady(4500);
                        res = await fetch(url);
                    }
                    if (res.ok) data = await res.json();
                } catch (_) {}

                if (!data || !data.info) {
                    var fbRes = await fetch('/api/redemuvi?action=vod-info&vod_id=' + encodeURIComponent(cleanId));
                    if (fbRes.ok) {
                        data = await fbRes.json();
                    }
                }
                if (!data) return null;
                _vodInfoCache.set(cleanId, data);
                return data;
            } catch (_) {
                return null;
            } finally {
                _vodInfoInFlight.delete(cleanId);
            }
        })();
        _vodInfoInFlight.set(cleanId, p);
        return p;
    }

    async function fetchSeriesEpisodes(targetOrIds) {
        var tmdbId = '';
        var seriesId = '';
        var catalogItem = null;

        if (typeof targetOrIds === 'string' || typeof targetOrIds === 'number') {
            var rawStr = String(targetOrIds).replace(/_S.*$/i, '').trim();
            if (/^sr_(\d+)$/i.test(rawStr)) {
                seriesId = rawStr.replace(/^sr_/i, '');
            } else if (/^\d{1,12}$/.test(rawStr)) {
                tmdbId = rawStr;
            }
        } else if (targetOrIds && typeof targetOrIds === 'object') {
            catalogItem = targetOrIds;
            var explicitTmdb = String(targetOrIds.tmdb_id || targetOrIds.tmdbId || '').trim();
            if (/^\d{1,12}$/.test(explicitTmdb)) tmdbId = explicitTmdb;

            var explicitSeries = String(targetOrIds.series_id || '').trim();
            if (/^\d{1,12}$/.test(explicitSeries)) {
                seriesId = explicitSeries;
            } else if (targetOrIds.isSerie && !targetOrIds.episode_id && /^\d{1,12}$/.test(String(targetOrIds.muvi_id || ''))) {
                seriesId = String(targetOrIds.muvi_id);
            }

            if (!tmdbId && !seriesId && targetOrIds.id) {
                var idHead = String(targetOrIds.id).replace(/_S.*$/i, '').trim();
                if (/^sr_(\d+)$/i.test(idHead)) {
                    seriesId = idHead.replace(/^sr_/i, '');
                } else if (/^\d{1,12}$/.test(idHead)) {
                    tmdbId = idHead;
                }
            }
        }

        if (Array.isArray(_catalogCache) && (!tmdbId || !seriesId || !catalogItem)) {
            var foundCat = _catalogCache.find(function (m) {
                if (!m || !m.isSerie) return false;
                if (seriesId && String(m.muvi_id || '') === seriesId) return true;
                if (tmdbId && (String(m.tmdb_id || '') === tmdbId || String(m.id || '').split('_')[0] === tmdbId)) return true;
                return false;
            });
            if (foundCat) {
                if (!catalogItem) catalogItem = foundCat;
                if (!seriesId && /^\d{1,12}$/.test(String(foundCat.muvi_id || ''))) seriesId = String(foundCat.muvi_id);
                if (!tmdbId && /^\d{1,12}$/.test(String(foundCat.tmdb_id || ''))) tmdbId = String(foundCat.tmdb_id);
            }
        }

        if (!tmdbId && !seriesId) return { ok: false, seasons: [], episodes: [] };

        var cacheKey = (seriesId || '') + ':' + (tmdbId || '');
        if (_episodesCache.has(cacheKey)) return _episodesCache.get(cacheKey);
        if (_episodesInFlight.has(cacheKey)) return _episodesInFlight.get(cacheKey);

        var p = (async function () {
            try {
                var tokenBefore = getStoredAccessToken();
                if ((!tokenBefore || isTokenExpiringSoon(tokenBefore, 10000)) && (global.__pkActiveAuthPromise || global.__pkRefreshSessionPromise)) {
                    await waitForAuthReady(4500);
                }

                var qs = [];
                if (tmdbId) qs.push('tmdb_id=' + encodeURIComponent(tmdbId));
                if (seriesId) qs.push('series_id=' + encodeURIComponent(seriesId));
                var qsStr = qs.join('&');
                var data = null;

                try {
                    var url = '/api/muvi/series-episodes?' + qsStr;
                    var res = await fetch(url);
                    if (res.status === 401) {
                        await waitForAuthReady(4500);
                        res = await fetch(url);
                    }
                    if (res.ok) {
                        data = await res.json();
                    }
                } catch (_) {}

                var hasEps = Boolean(
                    data &&
                    Array.isArray(data.seasons) &&
                    data.seasons.some(function (sec) { return Array.isArray(sec && sec.episodes) && sec.episodes.length > 0; })
                );

                if (!hasEps) {
                    var fbRes = await fetch('/api/redemuvi?action=series-episodes&' + qsStr);
                    if (!fbRes.ok) throw await extractHttpError(fbRes);
                    data = await fbRes.json();
                }

                var seasons = Array.isArray(data && data.seasons) ? data.seasons : [];
                var flat = [];
                for (var i = 0; i < seasons.length; i++) {
                    var eps = Array.isArray(seasons[i] && seasons[i].episodes) ? seasons[i].episodes : [];
                    for (var j = 0; j < eps.length; j++) {
                        flat.push(normalizeItem(eps[j]));
                    }
                }
                var out = {
                    ok: Boolean(data && data.ok !== false && flat.length > 0),
                    series_id: String((data && data.series_id) || seriesId || ''),
                    tmdb_id: String((data && data.tmdb_id) || tmdbId || ''),
                    name: fixMojibake((data && data.name) || ''),
                    cover: (data && data.cover) || '',
                    seasons: seasons,
                    episodes: flat
                };

                if (flat.length > 0) {
                    global.__pkSeriesEpisodes = flat;
                    global.__pkSeriesEpisodesByKey = global.__pkSeriesEpisodesByKey || {};
                    if (out.tmdb_id) global.__pkSeriesEpisodesByKey[out.tmdb_id] = out;
                    if (out.series_id) global.__pkSeriesEpisodesByKey['sr_' + out.series_id] = out;
                    if (tmdbId) global.__pkSeriesEpisodesByKey[tmdbId] = out;
                    if (seriesId) global.__pkSeriesEpisodesByKey['sr_' + seriesId] = out;
                    _episodesCache.set(cacheKey, out);
                }
                return out;
            } catch (err) {
                console.warn('Erro ao buscar episódios RedeMuvi:', err);
                return { ok: false, seasons: [], episodes: [] };
            } finally {
                _episodesInFlight.delete(cacheKey);
            }
        })();

        _episodesInFlight.set(cacheKey, p);
        return p;
    }

    async function resolvePlayUrl(targetOrUrl) {
        var type = 'movie';
        var id = '';
        var ext = 'mp4';

        if (typeof targetOrUrl === 'string') {
            var m = targetOrUrl.trim().match(/^\/(?:api\/)?play\/(movie|filme|series|serie)\/(\d{1,12})(?:\.([a-z0-9]+))?/i);
            if (!m) {
                return { ok: Boolean(targetOrUrl), url: targetOrUrl, fallbackUrl: '' };
            }
            type = /serie/i.test(m[1]) ? 'series' : 'movie';
            id = m[2];
            try {
                var parsed = new URL(targetOrUrl.trim(), (global.location && global.location.origin) || 'http://localhost');
                ext = parsed.searchParams.get('ext') || m[3] || 'mp4';
            } catch (_) {
                ext = m[3] || 'mp4';
            }
        } else if (targetOrUrl && typeof targetOrUrl === 'object') {
            type = targetOrUrl.type === 'series' ? 'series' : 'movie';
            id = String(targetOrUrl.id || targetOrUrl.episode_id || targetOrUrl.muvi_id || '').replace(/^(?:mv|sr)_/i, '').trim();
            ext = String(targetOrUrl.ext || 'mp4').trim().toLowerCase();
        }

        if (!/^\d{1,12}$/.test(id)) {
            return { ok: false, url: '', fallbackUrl: '', error: 'ID de mídia inválido.' };
        }

        var tokenBefore = getStoredAccessToken();
        if ((!tokenBefore || isTokenExpiringSoon(tokenBefore, 10000)) && (global.__pkActiveAuthPromise || global.__pkRefreshSessionPromise)) {
            await waitForAuthReady(4500);
        }

        var fallbackProxyUrl = '';
        var lastError = '';

        // 1. Primary /api/play/{type}/{id}?mode=json (returns direct HTTPS CDN URL)
        try {
            var playEndpoint = '/api/play/' + type + '/' + encodeURIComponent(id) + '?ext=' + encodeURIComponent(ext) + '&mode=json';
            var res = await fetch(playEndpoint);
            if (res.status === 401) {
                await waitForAuthReady(4500);
                res = await fetch(playEndpoint);
            }
            if (res.ok) {
                var data = await res.json();
                var directCandidate = String((data && (data.directUrl || (data.url && /^https:\/\//i.test(data.url) ? data.url : ''))) || '').trim();
                var proxyCandidate = String((data && (data.proxyUrl || data.url)) || '').trim();
                if (proxyCandidate && proxyCandidate !== directCandidate) {
                    fallbackProxyUrl = proxyCandidate;
                }
                if (directCandidate) {
                    return { ok: true, url: directCandidate, fallbackUrl: fallbackProxyUrl };
                }
            } else {
                try {
                    var errJson = await res.json();
                    if (errJson && errJson.error) lastError = String(errJson.error);
                } catch (_) {}
            }
        } catch (_) {}

        // 2. Standalone Vercel RedeMuvi endpoint (/api/redemuvi?action=play) -> direct CDN HTTPS URL
        try {
            var redemuviEndpoint = '/api/redemuvi?action=play&type=' + encodeURIComponent(type) + '&id=' + encodeURIComponent(id) + '&ext=' + encodeURIComponent(ext) + '&mode=json';
            var fbRes = await fetch(redemuviEndpoint);
            if (fbRes.ok) {
                var fbData = await fbRes.json();
                var fbUrl = String((fbData && (fbData.directUrl || fbData.url)) || '').trim();
                if (fbUrl) {
                    return { ok: true, url: fbUrl, fallbackUrl: fallbackProxyUrl };
                }
            } else {
                try {
                    var fbErr = await fbRes.json();
                    if (fbErr && fbErr.error) lastError = String(fbErr.error);
                } catch (_) {}
            }
        } catch (_) {}

        if (fallbackProxyUrl) {
            return { ok: true, url: fallbackProxyUrl, fallbackUrl: '' };
        }
        return { ok: false, url: '', fallbackUrl: '', error: lastError || 'Não foi possível obter o link de reprodução.' };
    }

    function buildPlayerUrl(item) {
        if (!item || !item.id) return 'catalogo.html';
        var isEpMatch = /_S\d+E\d+/i.test(String(item.id));
        var isTv = Boolean(item.isSerie || item.isEpisode || item.episode_id || String(item.id).includes('_S'));
        var isEpisodeItem = Boolean(item.episode_id || item.isEpisode || isEpMatch);
        var qs = ['id=' + encodeURIComponent(item.id)];
        var mediaId = isTv
            ? (isEpisodeItem ? (item.episode_id || item.muvi_id || '') : '')
            : (item.muvi_id || '');
        if (mediaId) qs.push('muvi_id=' + encodeURIComponent(mediaId));
        qs.push('type=' + (isTv ? 'series' : 'movie'));
        var tmdbId = getTmdbId(item);
        if (tmdbId) qs.push('tmdb_id=' + encodeURIComponent(tmdbId));
        var seriesId = item.series_id || (isTv && !isEpisodeItem ? item.muvi_id : '');
        if (seriesId) qs.push('series_id=' + encodeURIComponent(seriesId));
        if (item.ext) qs.push('ext=' + encodeURIComponent(item.ext));
        var rawTitle = fixMojibake(item.series_name || item.nome || item.title || item.name || '').trim();
        if (rawTitle && !/^carregando\.{0,3}$/i.test(rawTitle)) {
            qs.push('title=' + encodeURIComponent(rawTitle));
        }
        return 'player.html?' + qs.join('&');
    }

    async function fetchTmdbDetails(item, opts) {
        if (!item) return null;
        var o = opts || {};
        var apiKey = o.apiKey || TMDB_API_KEY_DEFAULT;
        var baseUrl = o.baseUrl || TMDB_BASE_URL_DEFAULT;
        var append = o.append || 'credits,videos';
        var isTv = Boolean(item.isSerie || String(item.id || '').includes('_S'));
        var tmdbId = getTmdbId(item);

        var cacheKey = (isTv ? 'tv' : 'movie') + ':' + (tmdbId || item.id || item.nome);
        if (_tmdbDetailsCache.has(cacheKey)) return _tmdbDetailsCache.get(cacheKey);

        var vodInfo = null;
        if (!isTv && item.muvi_id && (!tmdbId || o.includeVodInfo)) {
            vodInfo = await fetchVodInfo(item.muvi_id);
            if (!tmdbId && vodInfo && vodInfo.info && /^\d+$/.test(String(vodInfo.info.tmdb_id || ''))) {
                tmdbId = String(vodInfo.info.tmdb_id);
                item.tmdb_id = tmdbId;
            }
        }

        var tmdbData = null;
        var queryParams = 'api_key=' + encodeURIComponent(apiKey) +
            '&language=pt-BR' +
            (append ? '&append_to_response=' + encodeURIComponent(append) : '') +
            '&include_video_language=pt,pt-BR,en,null&include_image_language=pt,en,null';

        if (tmdbId) {
            try {
                var r1 = await fetch(baseUrl + '/' + (isTv ? 'tv' : 'movie') + '/' + tmdbId + '?' + queryParams);
                if (!r1.ok) {
                    r1 = await fetch(baseUrl + '/' + (isTv ? 'movie' : 'tv') + '/' + tmdbId + '?' + queryParams);
                }
                if (r1.ok) {
                    var d1 = await r1.json();
                    if (d1 && d1.success !== false) tmdbData = d1;
                }
            } catch (_) {}
        }

        if (!tmdbData && item.nome) {
            try {
                var cleanTitle = String(item.nome)
                    .replace(/\[[^\]]+\]/g, ' ')
                    .replace(/\s*\(\d{4}\)\s*$/g, ' ')
                    .replace(/\s+/g, ' ')
                    .trim();
                var sRes = await fetch(
                    baseUrl + '/search/' + (isTv ? 'tv' : 'movie') + '?api_key=' + encodeURIComponent(apiKey) +
                    '&query=' + encodeURIComponent(cleanTitle) + '&language=pt-BR&page=1'
                );
                if (sRes.ok) {
                    var sJson = await sRes.json();
                    var hit = Array.isArray(sJson && sJson.results) ? sJson.results[0] : null;
                    if (!hit) {
                        var mRes = await fetch(
                            baseUrl + '/search/multi?api_key=' + encodeURIComponent(apiKey) +
                            '&query=' + encodeURIComponent(cleanTitle) + '&language=pt-BR&page=1'
                        );
                        if (mRes.ok) {
                            var mJson = await mRes.json();
                            hit = (mJson && mJson.results || []).find(function (x) {
                                return x && (x.media_type === 'movie' || x.media_type === 'tv');
                            });
                        }
                    }
                    if (hit && hit.id) {
                        var hitType = hit.media_type === 'tv' || (!hit.media_type && isTv) ? 'tv' : 'movie';
                        var dRes = await fetch(baseUrl + '/' + hitType + '/' + hit.id + '?' + queryParams);
                        if (dRes.ok) {
                            var d2 = await dRes.json();
                            if (d2 && d2.success !== false) {
                                tmdbData = d2;
                                item.tmdb_id = String(hit.id);
                            }
                        }
                    }
                }
            } catch (_) {}
        }

        if (!tmdbData) {
            var info = (vodInfo && vodInfo.info) || {};
            var backdropArr = Array.isArray(info.backdrop_path) ? info.backdrop_path : [];
            var backdropUrl = info.backdrop || backdropArr[0] || item.capa || '';
            var genreNames = String(info.genre || item.categoria || '')
                .split(',')
                .map(function (g) { return g.trim(); })
                .filter(Boolean)
                .map(function (name) { return { name: name }; });
            tmdbData = {
                id: tmdbId || item.id,
                title: info.name || item.nome,
                name: info.name || item.nome,
                overview: info.plot || 'Disponível em alta definição no PK FILMES.',
                backdrop_path: backdropUrl,
                poster_path: info.cover_big || info.cover || item.capa || '',
                release_date: info.releaseDate || '',
                vote_average: Number(info.rating || item.rating || 0) * (Number(info.rating || 0) <= 5 ? 2 : 1),
                runtime: Number(info.duration_secs || 0) > 0 ? Math.round(Number(info.duration_secs) / 60) : 0,
                genres: genreNames,
                credits: {
                    cast: String(info.cast || '')
                        .split(',')
                        .map(function (n) { return n.trim(); })
                        .filter(Boolean)
                        .map(function (n) { return { name: n, character: '' }; })
                },
                videos: info.youtube_trailer ? { results: [{ site: 'YouTube', type: 'Trailer', key: info.youtube_trailer }] } : { results: [] }
            };
        }

        _tmdbDetailsCache.set(cacheKey, tmdbData);
        return tmdbData;
    }

    global.PKCatalog = {
        fixMojibake: fixMojibake,
        getTmdbId: getTmdbId,
        safeDomId: safeDomId,
        uniqueDomId: uniqueDomId,
        escapeHtml: escapeHtml,
        groupMovieCategories: groupMovieCategories,
        findItemInCatalog: findItemInCatalog,
        isRedeMuviItem: isRedeMuviItem,
        getStoredAccessToken: getStoredAccessToken,
        getLastError: function () { return _lastCatalogError; },
        normalizeItem: normalizeItem,
        getCachedDb: getCachedDb,
        saveSlimCache: saveSlimCache,
        setCatalogCache: setCatalogCache,
        fetchCatalog: fetchCatalog,
        fetchItemById: fetchItemById,
        fetchVodInfo: fetchVodInfo,
        fetchSeriesEpisodes: fetchSeriesEpisodes,
        resolvePlayUrl: resolvePlayUrl,
        buildPlayerUrl: buildPlayerUrl,
        fetchTmdbDetails: fetchTmdbDetails
    };
})(typeof window !== 'undefined' ? window : globalThis);

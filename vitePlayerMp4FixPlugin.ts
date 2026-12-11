import path from 'path';

export function pkPlayerMp4FixPlugin() {
  return {
    name: 'pk-player-mp4-fix',
    transformIndexHtml: {
      order: 'pre' as const,
      handler(html: string, ctx: { filename?: string; path?: string }) {
        const rawBase = path.basename(ctx?.filename || ctx?.path || '');
        const pageName = (rawBase && rawBase !== '/' ? rawBase : 'index.html').toLowerCase();

        // Slim cached_filmes_db on all catalog/detail pages (cap slice + strip 'rave' field so localStorage cache never overflows)
        let out = html.replace(/\r\n/g, '\n');
        if (pageName !== 'player.html') {
          out = out.replace(
            /localStorage\.setItem\('cached_filmes_db',\s*JSON\.stringify\((allMovies|rawMovies|rawUnfilteredMovies|unfilteredRawMovies)\)\)/g,
            `localStorage.setItem('cached_filmes_db', JSON.stringify(($1 || []).slice(0, 250).map(function(m){ if (!m || typeof m !== 'object') return m; var c = Object.assign({}, m); delete c.rave; return c; })))`
          );
          return out;
        }
        if (html.includes('src="/playerMp4Fix.js"')) return html;

        // 0. Remove src="" on #mainIframe (prevents recursive self-iframe load) and ensure nativeVideo has cross-device attributes (WITHOUT no-referrer so signed CDN URLs play cleanly)
        out = out.replace(
          `<iframe id="mainIframe" src="" allowfullscreen allow="autoplay; encrypted-media"></iframe>`,
          `<iframe id="mainIframe" allowfullscreen allow="autoplay; fullscreen; encrypted-media; picture-in-picture"></iframe>`
        );
        out = out.replace(
          `<video id="nativeVideo" preload="auto" playsinline style="display: none;"></video>`,
          `<video id="nativeVideo" preload="auto" playsinline webkit-playsinline x5-playsinline controlslist="nodownload" style="display: none;"></video>`
        );

        // 0b. Add module readiness promise + sequence guard before init/loadMovie
        out = out.replace(
          `        let controlsTimeout;\n        let currentMovie = null;`,
          `        let controlsTimeout;\n        let currentMovie = null;\n        let pkLoadMovieSeq = 0;\n\n        function pkIsPlaceholderTitle(val) {\n            const s = String(val || '').trim();\n            if (!s) return true;\n            return /^carregando(?:\\s*\\.{0,3})?$/i.test(s) || /^t[íi]tulo\\s+n[ãa]o\\s+encontrado$/i.test(s) || /^aguarde\\b/i.test(s);\n        }\n\n        function pkCleanTitleText(val) {\n            const fixed = typeof fixMojibake === 'function' ? fixMojibake(String(val || '')) : String(val || '');\n            return fixed.replace(/\\s+/g, ' ').trim();\n        }\n\n        function pkTruncateTitle(text, maxCharsOverride) {\n            const clean = pkCleanTitleText(text);\n            if (!clean) return '';\n            const limit = Number(maxCharsOverride) || (typeof window !== 'undefined' && window.innerWidth <= 768 ? 28 : 48);\n            if (clean.length <= limit) return clean;\n            let sliced = clean.slice(0, Math.max(8, limit - 3)).trimEnd();\n            const lastSpace = sliced.lastIndexOf(' ');\n            if (lastSpace >= Math.floor(limit * 0.55)) {\n                sliced = sliced.slice(0, lastSpace).trimEnd();\n            }\n            sliced = sliced.replace(/[,:;.\\-–—]+$/g, '').trimEnd();\n            return (sliced || clean.slice(0, Math.max(8, limit - 3)).trim()) + '...';\n        }\n\n        function pkFormatPlayerTitle(movie, seriesNameOverride) {\n            if (!movie || typeof movie !== 'object') return '';\n            const idStr = String(movie.id || '');\n            const isLive = idStr.startsWith('live_');\n            const isTv = !isLive && Boolean(movie.isSerie || movie.isEpisode || movie.episode_id || idStr.includes('_S'));\n            const rawNome = pkCleanTitleText(movie.nome || movie.title || movie.name || '');\n            const rawSeriesName = pkCleanTitleText(seriesNameOverride || movie.series_name || '');\n            const epMatch = idStr.match(/_S(\\d+)E(\\d+)/i);\n            const sNum = Number(movie.season_num) || (epMatch ? parseInt(epMatch[1], 10) : 0);\n            const eNum = Number(movie.episode_num) || (epMatch ? parseInt(epMatch[2], 10) : 0);\n\n            if (!isTv) {\n                return pkIsPlaceholderTitle(rawNome) ? '' : rawNome;\n            }\n\n            const isHeaderItem = !movie.isEpisode && !epMatch && !movie.episode_id;\n            const baseSeries = !pkIsPlaceholderTitle(rawSeriesName)\n                ? rawSeriesName\n                : (isHeaderItem && !pkIsPlaceholderTitle(rawNome) ? rawNome : '');\n            const epTitle = (!isHeaderItem && !pkIsPlaceholderTitle(rawNome)) ? rawNome : '';\n\n            if (baseSeries) {\n                if (sNum > 0 && eNum > 0) {\n                    if (epTitle && epTitle.toLowerCase().indexOf(baseSeries.toLowerCase()) === 0) {\n                        return epTitle;\n                    }\n                    const isGenericEp = /^epis[oó]dio\\s*\\d+$/i.test(epTitle) || /^ep\\.?\\s*\\d+$/i.test(epTitle);\n                    if (epTitle && !isGenericEp && epTitle.toLowerCase() !== baseSeries.toLowerCase()) {\n                        return \`\${baseSeries} · T\${sNum}:E\${eNum} - \${epTitle}\`;\n                    }\n                    return \`\${baseSeries} · T\${sNum}:E\${eNum}\`;\n                }\n                return baseSeries;\n            }\n            if (epTitle) return epTitle;\n            return pkIsPlaceholderTitle(rawNome) ? '' : rawNome;\n        }\n\n        function pkApplyPlayerTitle(movie, seriesNameOverride) {\n            const titleEl = document.getElementById('playerTitle');\n            if (!titleEl) return '';\n            const fullTitle = pkFormatPlayerTitle(movie, seriesNameOverride);\n            const isLive = Boolean(movie && String(movie.id || '').startsWith('live_'));\n            if (!fullTitle) {\n                titleEl.removeAttribute('title');\n                titleEl.textContent = 'Carregando...';\n                return '';\n            }\n            const displayTitle = pkTruncateTitle(fullTitle);\n            titleEl.setAttribute('title', fullTitle);\n            if (isLive) {\n                titleEl.innerHTML = \`<span class="live-badge">AO VIVO</span> \${escapeHtml(displayTitle)}\`;\n            } else {\n                titleEl.textContent = displayTitle;\n            }\n            try {\n                document.title = \`\${displayTitle} - PK FILMES\`;\n            } catch (_) {}\n            const seriesTitleEl = document.getElementById('episodesGallerySeriesTitle');\n            const resolvedSeries = pkCleanTitleText(seriesNameOverride || (movie && movie.series_name) || '');\n            if (seriesTitleEl && resolvedSeries && !pkIsPlaceholderTitle(resolvedSeries)) {\n                seriesTitleEl.textContent = resolvedSeries;\n            }\n            return fullTitle;\n        }\n\n        function pkGetCleanMovieName(movie) {\n            const formatted = pkFormatPlayerTitle(movie);\n            if (formatted) return formatted;\n            const isTv = Boolean(movie && (movie.isSerie || movie.isEpisode || String(movie.id || '').includes('_S')));\n            return isTv ? 'Série' : 'Filme';\n        }\n\n        async function pkWaitForAuthIfPending(timeoutMs = 4500) {\n            try {\n                if (window.__pkActiveAuthPromise) {\n                    await Promise.race([\n                        Promise.resolve(window.__pkActiveAuthPromise).catch(() => null),\n                        new Promise((r) => setTimeout(r, timeoutMs))\n                    ]);\n                }\n            } catch (_) {}\n        }\n\n        async function pkResolveMovieTitleInBackground(targetMovie, loadSeq) {\n            if (!targetMovie || loadSeq !== pkLoadMovieSeq) return;\n            const idStr = String(targetMovie.id || '');\n            if (idStr.startsWith('live_') || idStr === 'direct_url') return;\n            const isTv = Boolean(targetMovie.isSerie || targetMovie.isEpisode || targetMovie.episode_id || idStr.includes('_S'));\n            const needsTitle = () => {\n                const cur = pkFormatPlayerTitle(targetMovie);\n                return !cur || (isTv && !pkCleanTitleText(targetMovie.series_name || '') && !Array.isArray(window.__pkSeriesEpisodes));\n            };\n            if (!needsTitle()) return;\n\n            await pkWaitForAuthIfPending(4500);\n            if (loadSeq !== pkLoadMovieSeq || !currentMovie || currentMovie.id !== targetMovie.id) return;\n\n            try {\n                // 1. Check loaded catalog first\n                const catMatch = (window.PKCatalog && Array.isArray(allMovies) && allMovies.length > 0)\n                    ? window.PKCatalog.findItemInCatalog(allMovies, idStr)\n                    : (Array.isArray(allMovies) ? allMovies.find(m => m && m.id == idStr) : null);\n                if (catMatch) {\n                    const catName = pkCleanTitleText(catMatch.series_name || catMatch.nome || '');\n                    if (!pkIsPlaceholderTitle(catName)) {\n                        if (isTv) {\n                            if (!pkCleanTitleText(currentMovie.series_name)) currentMovie.series_name = catName;\n                            if (pkIsPlaceholderTitle(currentMovie.nome)) currentMovie.nome = catName;\n                        } else if (pkIsPlaceholderTitle(currentMovie.nome)) {\n                            currentMovie.nome = catName;\n                        }\n                    }\n                    if (!currentMovie.capa && catMatch.capa) currentMovie.capa = catMatch.capa;\n                    if (!currentMovie.tmdb_id && catMatch.tmdb_id) currentMovie.tmdb_id = catMatch.tmdb_id;\n                    if (!currentMovie.series_id && catMatch.series_id) currentMovie.series_id = catMatch.series_id;\n                    pkApplyPlayerTitle(currentMovie, currentMovie.series_name);\n                }\n\n                // 2. Fetch single catalog item directly (/api/catalog?id=...)\n                if (needsTitle() && window.PKCatalog) {\n                    const single = await window.PKCatalog.fetchItemById(idStr).catch(() => null);\n                    if (loadSeq !== pkLoadMovieSeq || !currentMovie || currentMovie.id !== targetMovie.id) return;\n                    if (single) {\n                        const singleSeries = pkCleanTitleText(single.series_name || (!single.isEpisode ? single.nome : ''));\n                        const singleName = pkCleanTitleText(single.nome || '');\n                        if (isTv) {\n                            if (!pkIsPlaceholderTitle(singleSeries) && !pkCleanTitleText(currentMovie.series_name)) {\n                                currentMovie.series_name = singleSeries;\n                            }\n                            if (!pkIsPlaceholderTitle(singleName) && pkIsPlaceholderTitle(currentMovie.nome)) {\n                                currentMovie.nome = singleName;\n                            }\n                        } else if (!pkIsPlaceholderTitle(singleName)) {\n                            currentMovie.nome = singleName;\n                        }\n                        if (!currentMovie.capa && single.capa) currentMovie.capa = single.capa;\n                        if (!currentMovie.tmdb_id && single.tmdb_id) currentMovie.tmdb_id = single.tmdb_id;\n                        if (!currentMovie.series_id && single.series_id) currentMovie.series_id = single.series_id;\n                        if (!currentMovie.muvi_id && single.muvi_id) currentMovie.muvi_id = single.muvi_id;\n                        pkApplyPlayerTitle(currentMovie, currentMovie.series_name);\n                    }\n                }\n\n                // 3. For series/episodes, fetch series-episodes to resolve exact series name + episodes drawer\n                if (isTv && window.PKCatalog && (!pkCleanTitleText(currentMovie.series_name) || !Array.isArray(window.__pkSeriesEpisodes) || window.__pkSeriesEpisodes.length === 0)) {\n                    const epRes = await window.PKCatalog.fetchSeriesEpisodes(currentMovie).catch(() => null);\n                    if (loadSeq !== pkLoadMovieSeq || !currentMovie || currentMovie.id !== targetMovie.id) return;\n                    if (epRes) {\n                        const eps = Array.isArray(epRes.episodes) ? epRes.episodes : [];\n                        if (eps.length > 0) window.__pkSeriesEpisodes = eps;\n                        const epSeriesName = pkCleanTitleText(epRes.name || '');\n                        if (!pkIsPlaceholderTitle(epSeriesName)) {\n                            currentMovie.series_name = epSeriesName;\n                        }\n                        if (!currentMovie.series_id && epRes.series_id) currentMovie.series_id = epRes.series_id;\n                        if (!currentMovie.tmdb_id && epRes.tmdb_id) currentMovie.tmdb_id = epRes.tmdb_id;\n                        const matchedEp = eps.find(e => e && (String(e.id) === idStr || (currentMovie.episode_id && String(e.episode_id) === String(currentMovie.episode_id))));\n                        if (matchedEp && pkIsPlaceholderTitle(currentMovie.nome) && !pkIsPlaceholderTitle(matchedEp.nome)) {\n                            currentMovie.nome = matchedEp.nome;\n                        }\n                        pkApplyPlayerTitle(currentMovie, currentMovie.series_name);\n                        if (typeof renderEpisodes === 'function') renderEpisodes();\n                        if (window.__pkOnMediaLoad) {\n                            const sMatch = idStr.match(/_S(\\d+)E/i);\n                            window.__pkPendingMediaLoad = {\n                                isLive: false,\n                                id: currentMovie.id,\n                                movie: currentMovie,\n                                movies: allMovies,\n                                season: Number(currentMovie.season_num) || (sMatch ? parseInt(sMatch[1], 10) : 1)\n                            };\n                            window.__pkOnMediaLoad(window.__pkPendingMediaLoad);\n                        }\n                    }\n                }\n\n                // 4. For movies still unresolved, query RedeMuvi vod-info\n                if (!isTv && pkIsPlaceholderTitle(pkFormatPlayerTitle(currentMovie)) && currentMovie.muvi_id && window.PKCatalog) {\n                    const vodInfo = await window.PKCatalog.fetchVodInfo(currentMovie.muvi_id).catch(() => null);\n                    if (loadSeq !== pkLoadMovieSeq || !currentMovie || currentMovie.id !== targetMovie.id) return;\n                    const vodName = pkCleanTitleText(vodInfo && vodInfo.info && (vodInfo.info.name || vodInfo.movie_data?.name) || '');\n                    if (!pkIsPlaceholderTitle(vodName)) {\n                        currentMovie.nome = vodName;\n                        pkApplyPlayerTitle(currentMovie);\n                    }\n                }\n\n                // 5. Final TMDB lookup if title is still missing\n                if (pkIsPlaceholderTitle(pkFormatPlayerTitle(currentMovie))) {\n                    const tmdbId = (window.PKCatalog && window.PKCatalog.getTmdbId(currentMovie)) || String(currentMovie.tmdb_id || '').trim() || ( /^\\d{1,12}$/.test(idStr.split('_')[0]) ? idStr.split('_')[0] : '' );\n                    if (tmdbId) {\n                        const ep1 = isTv ? 'tv' : 'movie';\n                        const ep2 = isTv ? 'movie' : 'tv';\n                        for (const kind of [ep1, ep2]) {\n                            try {\n                                const r = await fetch(\`\${TMDB_BASE_URL}/\${kind}/\${tmdbId}?api_key=\${TMDB_API_KEY}&language=pt-BR\`, {\n                                    headers: { Authorization: \`Bearer \${TMDB_READ_TOKEN}\` }\n                                });\n                                if (loadSeq !== pkLoadMovieSeq || !currentMovie || currentMovie.id !== targetMovie.id) return;\n                                if (r.ok) {\n                                    const d = await r.json();\n                                    const tmdbTitle = pkCleanTitleText((d && (d.title || d.name)) || '');\n                                    if (!pkIsPlaceholderTitle(tmdbTitle)) {\n                                        if (isTv) currentMovie.series_name = tmdbTitle;\n                                        else currentMovie.nome = tmdbTitle;\n                                        pkApplyPlayerTitle(currentMovie, currentMovie.series_name);\n                                        break;\n                                    }\n                                }\n                            } catch (_) {}\n                        }\n                    }\n                }\n            } catch (_) {}\n\n            if (loadSeq !== pkLoadMovieSeq || !currentMovie || currentMovie.id !== targetMovie.id) return;\n            if (pkIsPlaceholderTitle(pkFormatPlayerTitle(currentMovie))) {\n                const fallbackName = isTv ? 'Série' : 'Filme';\n                if (isTv) currentMovie.series_name = currentMovie.series_name || fallbackName;\n                else currentMovie.nome = fallbackName;\n                pkApplyPlayerTitle(currentMovie, currentMovie.series_name);\n            } else {\n                try { localStorage.setItem('playingNow', JSON.stringify(currentMovie)); } catch (_) {}\n            }\n        }\n\n        window.addEventListener('resize', () => {\n            if (currentMovie && !pkIsPlaceholderTitle(pkFormatPlayerTitle(currentMovie))) {\n                pkApplyPlayerTitle(currentMovie, currentMovie.series_name);\n            }\n        });\n\n        window.__pkPlayerFixPromise = window.__pkPlayerFixPromise || new Promise((resolve) => {\n            if (window.__pkAttachPlayerVideo) {\n                resolve(true);\n                return;\n            }\n            window.__pkResolvePlayerFixReady = () => resolve(true);\n            window.addEventListener('pk-player-fix-ready', () => resolve(true), { once: true });\n            setTimeout(() => resolve(false), 5000);\n        });`
        );

        // 1. Add 25s fetch timeout + /api/catalog fallback + safe slim localStorage cache + immediate boot from cache/playingNow
        out = out.replace(
          `        async function fetchMoviesFromUrl(url) {
            try {
                const res = await fetch(url);
                if (res.ok) {
                    const text = await res.text();
                    if (text && text.trim()) {
                        const parsed = JSON.parse(text.replace(/^\\uFEFF/, '').trim());
                        return Array.isArray(parsed) ? parsed : [];
                    }
                }
            } catch(e) {
                console.warn('Erro ao carregar URL em player.html:', url, e);
            }
            return [];
        }`,
          `        async function fetchMoviesSingle(url, timeoutMs = 55000) {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), timeoutMs);
            try {
                const res = await fetch(url, { signal: controller.signal });
                if (res.ok) {
                    const text = await res.text();
                    if (text && text.trim()) {
                        const parsed = JSON.parse(text.replace(/^\\uFEFF/, '').trim());
                        if (Array.isArray(parsed)) return parsed;
                        if (parsed && Array.isArray(parsed.items)) return parsed.items;
                    }
                }
            } catch(e) {
                console.warn('Erro ao carregar URL em player.html:', url, e);
            } finally {
                clearTimeout(timer);
            }
            return [];
        }

        async function fetchMoviesFromUrl(url) {
            const list = await fetchMoviesSingle(url, 55000);
            if (Array.isArray(list) && list.length > 0) return list;
            if (url !== '/api/catalog?all=1') {
                return await fetchMoviesSingle('/api/catalog?all=1', 55000);
            }
            return [];
        }`
        );

        out = out.replace(
          `        async function init() {
            const urlParams = new URLSearchParams(window.location.search);
            const canalId = urlParams.get('canal');
            const movieId = urlParams.get('id');`,
          `        async function init() {
            const urlParams = new URLSearchParams(window.location.search);
            const canalId = urlParams.get('canal');
            const movieId = urlParams.get('id');
            const directUrlParam = (urlParams.get('url') || urlParams.get('src') || '').trim();
            let earlyBooted = false;
            let earlyBootedId = null;
            let earlyBootedStreamUrl = '';
            if (bufferingSpinner) bufferingSpinner.style.display = 'block';
            if (!canalId && !movieId && directUrlParam) {
                const directEntry = {
                    id: 'direct_url',
                    nome: (urlParams.get('title') || 'Player de Vídeo').trim(),
                    categoria: 'Vídeo',
                    player: directUrlParam
                };
                allMovies = [directEntry];
                loadMovie('direct_url');
                setupControlsAutoHide();
                setupTimelineSeeking();
                return;
            }`
        );

        out = out.replace(
          `                // 2. Carregar de API_FILMES e apiURL em paralelo
                const urlsToFetch = [API_FILMES];
                if (apiURL && apiURL !== API_FILMES) {
                    urlsToFetch.push(apiURL);
                }

                const fetchedLists = await Promise.all(urlsToFetch.map(fetchMoviesFromUrl));
                fetchedLists.forEach(list => {
                    if (Array.isArray(list)) list.forEach(addMovieItem);
                });

                allMovies = Array.from(movieMap.values());`,
          `                // 1.5 Boot imediato se o filme já estiver em cache local ou playingNow
                earlyBooted = false;
                earlyBootedId = null;
                earlyBootedStreamUrl = '';
                const qpTitle = pkCleanTitleText(urlParams.get('title') || '');
                if (!canalId) {
                    try {
                        const cachedList = Array.from(movieMap.values());
                        let savedNow = null;
                        try { savedNow = JSON.parse(localStorage.getItem('playingNow') || 'null'); } catch (_) {}
                        const targetEarlyId = movieId || savedNow?.id;
                        const qpMuviId = urlParams.get('muvi_id');
                        const qpType = urlParams.get('type');
                        const qpSeriesId = urlParams.get('series_id') || '';
                        const qpTmdbId = urlParams.get('tmdb_id') || (targetEarlyId ? String(targetEarlyId).split('_')[0] : '');
                        const isEarlySerie = qpType === 'series' || String(targetEarlyId || '').includes('_S');

                        if (qpTitle && !pkIsPlaceholderTitle(qpTitle)) {
                            pkApplyPlayerTitle({
                                id: targetEarlyId || 'loading',
                                nome: qpTitle,
                                series_name: isEarlySerie ? qpTitle : '',
                                isSerie: isEarlySerie
                            }, isEarlySerie ? qpTitle : '');
                        }

                        if (targetEarlyId) {
                            let earlyMatch = (window.PKCatalog ? window.PKCatalog.findItemInCatalog(cachedList, targetEarlyId) : cachedList.find(m => m && m.id == targetEarlyId)) || null;
                            if (!earlyMatch && savedNow && savedNow.id == targetEarlyId) {
                                earlyMatch = savedNow;
                            }
                            if (!earlyMatch && savedNow && isEarlySerie && (savedNow.tmdb_id == qpTmdbId || (qpSeriesId && (savedNow.series_id == qpSeriesId || savedNow.muvi_id == qpSeriesId))) && !pkIsPlaceholderTitle(savedNow.nome)) {
                                earlyMatch = Object.assign({}, savedNow, {
                                    id: targetEarlyId,
                                    series_name: savedNow.series_name || savedNow.nome,
                                    episode_id: qpMuviId || savedNow.episode_id,
                                    muvi_id: qpMuviId || savedNow.muvi_id
                                });
                            }
                            if (!earlyMatch && qpMuviId) {
                                const savedValidName = (savedNow && savedNow.id == targetEarlyId && !pkIsPlaceholderTitle(savedNow.nome)) ? savedNow.nome : '';
                                const initialNome = savedValidName || (!pkIsPlaceholderTitle(qpTitle) ? qpTitle : 'Carregando...');
                                earlyMatch = {
                                    id: targetEarlyId,
                                    muvi_id: qpMuviId,
                                    episode_id: qpType === 'series' ? qpMuviId : undefined,
                                    series_id: qpSeriesId,
                                    tmdb_id: qpTmdbId,
                                    nome: initialNome,
                                    series_name: isEarlySerie && !pkIsPlaceholderTitle(initialNome) ? initialNome : '',
                                    capa: (savedNow && savedNow.id == targetEarlyId && savedNow.capa) ? savedNow.capa : '',
                                    categoria: (savedNow && savedNow.id == targetEarlyId && savedNow.categoria) ? savedNow.categoria : (qpType === 'series' ? 'Séries' : 'Filmes'),
                                    isSerie: isEarlySerie,
                                    isEpisode: Boolean(qpType === 'series' && qpMuviId),
                                    ext: (savedNow && savedNow.ext) || urlParams.get('ext') || 'mp4'
                                };
                            }
                            if (earlyMatch && qpTitle && !pkIsPlaceholderTitle(qpTitle)) {
                                if (isEarlySerie && !pkCleanTitleText(earlyMatch.series_name)) {
                                    earlyMatch.series_name = qpTitle;
                                }
                                if (pkIsPlaceholderTitle(earlyMatch.nome)) {
                                    earlyMatch.nome = qpTitle;
                                }
                            }
                            const earlyMuviEpId = earlyMatch?.episode_id || (qpType === 'series' ? qpMuviId : null);
                            const earlyMuviMovieId = (!earlyMatch?.isSerie && !String(earlyMatch?.id || '').includes('_S')) ? (earlyMatch?.muvi_id || qpMuviId) : null;
                            const earlyPlayUrl = String(
                                (earlyMatch && (earlyMatch.player || earlyMatch.url || earlyMatch.video || earlyMatch.link || earlyMatch.embed_url || earlyMatch.embed || earlyMatch.stream || earlyMatch.stream_url)) ||
                                (earlyMuviEpId ? \`/api/play/series/\${encodeURIComponent(earlyMuviEpId)}?ext=\${encodeURIComponent(earlyMatch?.ext || 'mp4')}\` :
                                (earlyMuviMovieId ? \`/api/play/movie/\${encodeURIComponent(earlyMuviMovieId)}?ext=\${encodeURIComponent(earlyMatch?.ext || 'mp4')}\` : ''))
                            ).trim();
                            if (earlyMatch && earlyPlayUrl) {
                                allMovies = cachedList.length ? cachedList : [earlyMatch];
                                if (!allMovies.some(m => m && m.id == earlyMatch.id)) allMovies.push(earlyMatch);
                                allMovies.forEach(m => {
                                    if (m) {
                                        m.nome = fixMojibake(m.nome);
                                        m.categoria = fixMojibake(m.categoria);
                                    }
                                });
                                earlyBooted = true;
                                earlyBootedId = earlyMatch.id;
                                earlyBootedStreamUrl = earlyPlayUrl;
                                loadMovie(earlyMatch.id);
                            } else if (targetEarlyId && window.PKCatalog) {
                                window.PKCatalog.fetchItemById(targetEarlyId).then((singleItem) => {
                                    if (singleItem && !currentMovie && !earlyBooted) {
                                        if (!allMovies.some(m => m && m.id == singleItem.id)) {
                                            allMovies.push(singleItem);
                                        }
                                        earlyBooted = true;
                                        earlyBootedId = singleItem.id;
                                        pkApplyPlayerTitle(singleItem, singleItem.series_name);
                                        loadMovie(singleItem.id);
                                    }
                                }).catch(() => {});
                            }
                        }
                    } catch (_) {}
                }

                // 2. Carregar catálogo da API RedeMuvi
                const fetchedList = window.PKCatalog
                    ? await window.PKCatalog.fetchCatalog()
                    : await fetchMoviesFromUrl('/api/catalog?all=1');
                if (Array.isArray(fetchedList)) fetchedList.forEach(addMovieItem);

                const rawUnfilteredMovies = Array.from(movieMap.values());
                window.__pkRawAllMovies = rawUnfilteredMovies;
                allMovies = rawUnfilteredMovies;
                window.__pkPlayerMovies = allMovies;`
        );

        // 1.6 Cap localStorage cached_filmes_db so 29k RedeMuvi catalog never overflows quota
        out = out.replace(
          `                if (allMovies.length > 0) {
                    try {
                        localStorage.setItem('cached_filmes_db', JSON.stringify(allMovies));
                    } catch(e) {}
                }`,
          `                if (rawUnfilteredMovies.length > 0) {
                    try {
                        const slimMovies = rawUnfilteredMovies.slice(0, 250).map(m => {
                            if (!m || typeof m !== 'object') return m;
                            const { rave, ...rest } = m;
                            return rest;
                        });
                        localStorage.setItem('cached_filmes_db', JSON.stringify(slimMovies));
                    } catch(e) {}
                }`
        );

        out = out.replace(
          `                if (canalId) {
                    loadChannel(canalId);
                } else if (movieId) {
                    loadMovie(movieId);
                } else {
                    const saved = JSON.parse(localStorage.getItem('playingNow'));
                    if (saved) loadMovie(saved.id);
                    else window.location.href = 'catalogo.html';
                }`,
          `                if (canalId) {
                    loadChannel(canalId);
                } else if (!earlyBooted) {
                    if (movieId) {
                        loadMovie(movieId);
                    } else {
                        const saved = JSON.parse(localStorage.getItem('playingNow') || 'null');
                        if (saved) loadMovie(saved.id);
                        else window.location.href = 'catalogo.html';
                    }
                } else {
                    const freshMatch = earlyBootedId
                        ? ((window.PKCatalog ? window.PKCatalog.findItemInCatalog(allMovies, earlyBootedId) : allMovies.find(m => m && m.id == earlyBootedId)) || null)
                        : null;
                    const freshRawUrl = String(freshMatch && (freshMatch.player || freshMatch.url || freshMatch.video || freshMatch.link || freshMatch.embed_url || freshMatch.embed || freshMatch.stream || freshMatch.stream_url) || '').trim();
                    if (freshMatch && freshRawUrl && freshRawUrl !== earlyBootedStreamUrl && (!currentMovie || currentMovie.id == freshMatch.id)) {
                        loadMovie(freshMatch.id);
                    } else if (currentMovie) {
                        if (freshMatch) {
                            const freshName = pkCleanTitleText(freshMatch.series_name || freshMatch.nome || '');
                            const curIsTv = Boolean(currentMovie.isSerie || currentMovie.isEpisode || String(currentMovie.id || '').includes('_S'));
                            if (!pkIsPlaceholderTitle(freshName)) {
                                if (curIsTv) {
                                    if (!pkCleanTitleText(currentMovie.series_name)) currentMovie.series_name = freshName;
                                    if (pkIsPlaceholderTitle(currentMovie.nome)) currentMovie.nome = freshName;
                                } else if (pkIsPlaceholderTitle(currentMovie.nome)) {
                                    currentMovie.nome = freshName;
                                }
                            }
                            if (!currentMovie.capa && freshMatch.capa) currentMovie.capa = freshMatch.capa;
                            if (!currentMovie.tmdb_id && freshMatch.tmdb_id) currentMovie.tmdb_id = freshMatch.tmdb_id;
                            if (!currentMovie.series_id && freshMatch.series_id) currentMovie.series_id = freshMatch.series_id;
                            pkApplyPlayerTitle(currentMovie, currentMovie.series_name);
                        }
                        if (String(currentMovie.id || '').includes('_S')) renderEpisodes();
                        else renderMovieShuffle();
                    }
                }`
        );

        // 2. Synchronize loadMovie with playerMp4Fix module, allow playingNow fallback, and always proxy non-SSL MP4s
        out = out.replace(
          `        async function loadMovie(id) {
            clearInterval(iframeWatchInterval);`,
          `        async function loadMovie(id, blockedDirectEntry = null) {
            const loadSeq = ++pkLoadMovieSeq;
            clearInterval(iframeWatchInterval);`
        );

        out = out.replace(
          `            currentMovie = allMovies.find(m => m.id == id);
            if (!currentMovie) return;`,
          `            currentMovie = (window.PKCatalog && window.PKCatalog.findItemInCatalog(allMovies, id)) || allMovies.find(m => m && m.id == id) || null;
            if (currentMovie && /_S\\d+E\\d+/i.test(String(id)) && !/_S\\d+E\\d+/i.test(String(currentMovie.id || ''))) {
                currentMovie = Object.assign({}, currentMovie, {
                    id: String(id),
                    series_name: currentMovie.series_name || (!pkIsPlaceholderTitle(currentMovie.nome) ? currentMovie.nome : ''),
                    isSerie: true
                });
            }
            if (!currentMovie) {
                try {
                    const saved = JSON.parse(localStorage.getItem('playingNow') || 'null');
                    if (saved && saved.id == id) {
                        currentMovie = saved;
                        allMovies.push(currentMovie);
                    }
                } catch (_) {}
            }
            if (!currentMovie && window.PKCatalog) {
                try {
                    const fetchedSingle = await window.PKCatalog.fetchItemById(id);
                    if (loadSeq !== pkLoadMovieSeq) return;
                    if (fetchedSingle) {
                        currentMovie = fetchedSingle;
                        allMovies.push(currentMovie);
                    }
                } catch (_) {}
            }
            if (!currentMovie) {
                if (bufferingSpinner) bufferingSpinner.style.display = 'none';
                const titleEl = document.getElementById('playerTitle');
                const subEl = document.getElementById('playerSubtitle');
                if (titleEl) titleEl.textContent = 'Título não encontrado';
                if (subEl) subEl.textContent = 'Volte ao catálogo e tente outro vídeo';
                if (typeof showToast === 'function') showToast('Não foi possível encontrar este vídeo.');
                return;
            }
            try {
                const urlTitle = pkCleanTitleText(new URLSearchParams(window.location.search).get('title') || '');
                if (urlTitle && !pkIsPlaceholderTitle(urlTitle)) {
                    const curIsTv = Boolean(currentMovie.isSerie || currentMovie.isEpisode || String(currentMovie.id || '').includes('_S'));
                    if (curIsTv && !pkCleanTitleText(currentMovie.series_name)) {
                        currentMovie.series_name = urlTitle;
                    }
                    if (pkIsPlaceholderTitle(currentMovie.nome)) {
                        currentMovie.nome = urlTitle;
                    }
                }
            } catch (_) {}`
        );

        out = out.replace(
          `            const streamUrl = currentMovie.player || currentMovie.url;
            
            if ((streamUrl.includes('redetoons') || streamUrl.includes('cards') || streamUrl.includes('embed')) && !streamUrl.endsWith('.mp4')) {
                iframe.src = streamUrl;
                iframe.style.display = 'block';
                video.style.display = 'none';
                startIframeWatchTimer();
            } else {
                dismissContinuePrompt();
                video.src = streamUrl;
                video.style.display = 'block';
                iframe.style.display = 'none';
                setupVideoListeners();
                video.play().catch(() => {
                    playPauseBtn.innerHTML = '<i class="fas fa-play"></i>';
                });`,
          `            let rawStreamUrl =
                currentMovie.player ||
                currentMovie.url ||
                currentMovie.video ||
                currentMovie.link ||
                currentMovie.embed_url ||
                currentMovie.embed ||
                currentMovie.stream ||
                currentMovie.stream_url ||
                '';
            if (typeof rawStreamUrl === 'object' && rawStreamUrl !== null) {
                rawStreamUrl = rawStreamUrl.url || rawStreamUrl.player || rawStreamUrl.embed_url || rawStreamUrl.link || '';
            }

            if (!window.__pkAttachPlayerVideo && window.__pkPlayerFixPromise) {
                await window.__pkPlayerFixPromise;
                if (loadSeq !== pkLoadMovieSeq) return;
            }

            // RedeMuvi Play On-Demand: resolve series headers -> actual episode_id before calling /api/play/{movie|series}/:id?mode=json
            let isTvTitle = Boolean(currentMovie.isSerie || currentMovie.isEpisode || currentMovie.episode_id || String(currentMovie.id || '').includes('_S'));
            let muviEpId = currentMovie.episode_id || null;
            if (!muviEpId && isTvTitle && !rawStreamUrl && window.PKCatalog) {
                try {
                    const epRes = await window.PKCatalog.fetchSeriesEpisodes(currentMovie);
                    if (loadSeq !== pkLoadMovieSeq) return;
                    const eps = Array.isArray(epRes && epRes.episodes) ? epRes.episodes : [];
                    if (eps.length > 0) {
                        window.__pkSeriesEpisodes = eps;
                        const sMatch = String(currentMovie.id || '').match(/_S(\d+)E(\d+)/i);
                        const wantS = sMatch ? parseInt(sMatch[1], 10) : 0;
                        const wantE = sMatch ? parseInt(sMatch[2], 10) : 0;
                        const chosen = (wantS && wantE)
                            ? (eps.find(e => Number(e.season_num) === wantS && Number(e.episode_num) === wantE) || eps[0])
                            : eps[0];
                        if (chosen) {
                            const prevSeriesName = !pkIsPlaceholderTitle(currentMovie.series_name || '')
                                ? pkCleanTitleText(currentMovie.series_name)
                                : ((!currentMovie.isEpisode && !pkIsPlaceholderTitle(currentMovie.nome)) ? pkCleanTitleText(currentMovie.nome) : '');
                            const resolvedSeriesName = !pkIsPlaceholderTitle(epRes.name || '') ? pkCleanTitleText(epRes.name) : prevSeriesName;
                            currentMovie = Object.assign({}, currentMovie, chosen, {
                                isSerie: true,
                                isEpisode: true,
                                series_name: resolvedSeriesName,
                                series_id: epRes.series_id || currentMovie.series_id || currentMovie.muvi_id || '',
                                tmdb_id: epRes.tmdb_id || currentMovie.tmdb_id || ''
                            });
                            muviEpId = chosen.episode_id || chosen.muvi_id || null;
                            pkApplyPlayerTitle(currentMovie, resolvedSeriesName);
                            if (typeof renderEpisodes === 'function') renderEpisodes();
                        }
                    }
                } catch (_) {}
            }
            pkResolveMovieTitleInBackground(currentMovie, loadSeq);
            const muviMovieId = !isTvTitle ? currentMovie.muvi_id : null;
            if (!rawStreamUrl) {
                const ext = encodeURIComponent(currentMovie.ext || 'mp4');
                if (muviEpId) {
                    rawStreamUrl = \`/api/play/series/\${encodeURIComponent(muviEpId)}?ext=\${ext}\`;
                } else if (muviMovieId) {
                    rawStreamUrl = \`/api/play/movie/\${encodeURIComponent(muviMovieId)}?ext=\${ext}\`;
                }
            }
            let extraPlayCandidates = [];
            if (typeof rawStreamUrl === 'string' && /^\\/(?:api\\/)?play\\//i.test(rawStreamUrl.trim())) {
                try {
                    const resolvedPlay = window.PKCatalog && typeof window.PKCatalog.resolvePlayUrl === 'function'
                        ? await window.PKCatalog.resolvePlayUrl(rawStreamUrl.trim())
                        : null;
                    if (loadSeq !== pkLoadMovieSeq) return;
                    if (resolvedPlay && resolvedPlay.ok && resolvedPlay.url) {
                        rawStreamUrl = resolvedPlay.url;
                        if (resolvedPlay.fallbackUrl) extraPlayCandidates.push(resolvedPlay.fallbackUrl);
                    } else {
                        const resolveUrl = rawStreamUrl.trim() + (rawStreamUrl.includes('?') ? '&' : '?') + 'mode=json';
                        const playRes = await fetch(resolveUrl);
                        if (loadSeq !== pkLoadMovieSeq) return;
                        if (!playRes.ok) {
                            const errData = await playRes.json().catch(() => ({}));
                            if (typeof showToast === 'function') {
                                showToast(errData?.error || (resolvedPlay && resolvedPlay.error) || 'Não foi possível obter o link de reprodução.');
                            }
                            return;
                        }
                        const playData = await playRes.json();
                        if (playData && (playData.directUrl || playData.url)) {
                            rawStreamUrl = playData.directUrl || playData.url;
                            if (playData.proxyUrl && playData.proxyUrl !== rawStreamUrl) {
                                extraPlayCandidates.push(playData.proxyUrl);
                            }
                        }
                    }
                } catch (err) {
                    console.warn('Erro ao resolver link RedeMuvi sob demanda:', err);
                    if (typeof showToast === 'function') {
                        showToast('Não foi possível obter o link de reprodução.');
                    }
                    return;
                }
            }

            let streamUrl = window.__pkNormalizeMediaUrl ? window.__pkNormalizeMediaUrl(rawStreamUrl) : String(rawStreamUrl).trim();
            const isDirectExt = /\\.(mp4|m3u8|webm|mov|m4v|mkv|ts|flv|ogv|ogg)(\\?|#|$)/i.test(streamUrl);
            const isEmbedUrl =
                Boolean(streamUrl) &&
                !isDirectExt &&
                !/^http:\\/\\//i.test(streamUrl) &&
                (/redetoons\\.?|\\/cards\\/|\\.cards(?:\\/|$)|\\/embed\\/|embed\\./i.test(streamUrl));

            if (isEmbedUrl) {
                if (window.__pkResetPlayerMedia) window.__pkResetPlayerMedia();
                if (bufferingSpinner) bufferingSpinner.style.display = 'none';
                iframe.src = streamUrl;
                iframe.style.display = 'block';
                video.style.display = 'none';
                startIframeWatchTimer();
            } else {
                dismissContinuePrompt();
                video.style.display = 'block';
                iframe.style.display = 'none';
                try { iframe.src = 'about:blank'; } catch (_) {}
                iframe.removeAttribute('src');
                setupVideoListeners();
                if (typeof showPlayerControls === 'function') showPlayerControls();
                if (window.__pkAttachPlayerVideo) {
                    window.__pkAttachPlayerVideo(video, streamUrl || rawStreamUrl, {
                        bufferingSpinner,
                        playPauseBtn,
                        showToast,
                        extraCandidates: extraPlayCandidates
                    });
                } else {
                    const isRedemuviOrHttps = !/^http:\\/\\//i.test(streamUrl) || /redemuvi/i.test(streamUrl);
                    const needsEmergencyProxy = /^http:\\/\\//i.test(streamUrl) && !isRedemuviOrHttps && !streamUrl.includes('/api/stream-video');
                    video.src = needsEmergencyProxy
                        ? \`/api/stream-video?url=\${encodeURIComponent(streamUrl)}\`
                        : streamUrl;
                    video.load();
                    video.play().catch(() => {
                        playPauseBtn.innerHTML = '<i class="fas fa-play"></i>';
                    });
                }`
        );

        // 3. Ensure cloneNode keeps cross-device attributes (without no-referrer), guard numeric movie IDs everywhere, format/truncate title cleanly, and keep bufferingSpinner accurate
        out = out.replace(
          `            document.getElementById('playerTitle').textContent = currentMovie.nome;
            const isSerie = currentMovie.id.includes('_S');
            const isLive = currentMovie.id.startsWith('live_');
            document.getElementById('playerSubtitle').textContent = isSerie ? 'Série • HD' : (isLive ? 'Ao Vivo' : 'Filme • HD');
            
            console.log('loadMovie:', { id: currentMovie.id, isLive: isLive });
            
            let titleContent = currentMovie.nome;
            if (isLive) {
                titleContent = \`<span class="live-badge">AO VIVO</span> \${currentMovie.nome}\`;
            }
            document.getElementById('playerTitle').innerHTML = titleContent;`,
          `            const movieIdStr = String(currentMovie.id || '');
            const isSerie = Boolean(currentMovie.isSerie || currentMovie.isEpisode || currentMovie.episode_id) || movieIdStr.includes('_S');
            const isLive = movieIdStr.startsWith('live_');
            document.getElementById('playerSubtitle').textContent = isSerie ? 'Série • HD' : (isLive ? 'Ao Vivo' : 'Filme • HD');
            
            console.log('loadMovie:', { id: currentMovie.id, isLive: isLive });
            pkApplyPlayerTitle(currentMovie, currentMovie.series_name);`
        );

        out = out.replace(
          `            const isSerie = currentMovie.id.includes('_S');\n            const isLive = currentMovie.id.startsWith('live_');`,
          `            const movieIdStr = String(currentMovie.id || '');\n            const isSerie = Boolean(currentMovie.isSerie) || movieIdStr.includes('_S');\n            const isLive = movieIdStr.startsWith('live_');`
        );

        out = out.replace(
          `                            id: currentMovie.id,\n                            nome: currentMovie.nome,`,
          `                            id: currentMovie.id,\n                            nome: pkGetCleanMovieName(currentMovie),`
        );

        out = out.replace(
          /currentMovie\.id\.includes\('_S'\)/g,
          `String(currentMovie.id || '').includes('_S')`
        );

        out = out.replace(
          `            // Re-clone the video element to remove all previous listeners efficiently
            const newVideo = video.cloneNode(true);
            video.parentNode.replaceChild(newVideo, video);
            video = newVideo;`,
          `            // Re-clone the video element to remove all previous listeners efficiently
            try { video.pause(); } catch (_) {}
            const newVideo = video.cloneNode(true);
            try {
                newVideo.removeAttribute('src');
                newVideo.setAttribute('playsinline', '');
                newVideo.setAttribute('webkit-playsinline', '');
                newVideo.setAttribute('x5-playsinline', '');
                newVideo.removeAttribute('referrerpolicy');
                newVideo.setAttribute('preload', 'auto');
                newVideo.setAttribute('controlslist', 'nodownload');
                newVideo.removeAttribute('crossorigin');
            } catch (_) {}
            video.parentNode.replaceChild(newVideo, video);
            video = newVideo;`
        );

        out = out.replace(
          `            video.addEventListener('timeupdate', () => {
                if (adPlaying) return;`,
          `            video.addEventListener('timeupdate', () => {
                if (bufferingSpinner && !video.paused && video.readyState >= 3) {
                    bufferingSpinner.style.display = 'none';
                }
                if (adPlaying) return;`
        );

        out = out.replace(
          `            video.addEventListener('waiting', () => bufferingSpinner.style.display = 'block');
            video.addEventListener('playing', () => {
                bufferingSpinner.style.display = 'none';
                playPauseBtn.innerHTML = '<i class="fas fa-pause"></i>';
            });
            video.addEventListener('pause', () => playPauseBtn.innerHTML = '<i class="fas fa-play"></i>');`,
          `            video.addEventListener('waiting', () => {
                if (bufferingSpinner && !video.paused && !video.ended && video.readyState < 3) {
                    bufferingSpinner.style.display = 'block';
                }
            });
            video.addEventListener('playing', () => {
                if (bufferingSpinner) bufferingSpinner.style.display = 'none';
                playPauseBtn.innerHTML = '<i class="fas fa-pause"></i>';
            });
            video.addEventListener('canplay', () => {
                if (bufferingSpinner) bufferingSpinner.style.display = 'none';
            });
            video.addEventListener('loadeddata', () => {
                if (bufferingSpinner) bufferingSpinner.style.display = 'none';
            });
            video.addEventListener('pause', () => {
                if (bufferingSpinner) bufferingSpinner.style.display = 'none';
                playPauseBtn.innerHTML = '<i class="fas fa-play"></i>';
            });`
        );

        // 4. Patch togglePlay for muted fallback & overlay dismissal
        out = out.replace(
          `        function togglePlay() {
            if (video && video.style.display !== 'none') {
                if (video.paused) {
                    video.play().catch(() => {});
                    showKbdFeedback('fas fa-play', 'Reproduzindo');
                } else {
                    video.pause();
                    showKbdFeedback('fas fa-pause', 'Pausado');
                }
            }
        }`,
          `        function togglePlay() {
            if (adPlaying) return;
            if (video && video.style.display !== 'none') {
                if (video.paused) {
                    const blockedEl = document.getElementById('pkPlayerBlockedOverlay');
                    if (blockedEl) blockedEl.remove();
                    video.play().catch(async (err) => {
                        if (err && err.name === 'NotAllowedError') {
                            try {
                                video.muted = true;
                                const muteBtnEl = document.getElementById('muteBtn');
                                if (muteBtnEl) muteBtnEl.innerHTML = '<i class="fas fa-volume-mute"></i>';
                                const volSliderEl = document.getElementById('volumeSlider');
                                if (volSliderEl) volSliderEl.value = 0;
                                await video.play();
                            } catch (_) {}
                        }
                    });
                    showKbdFeedback('fas fa-play', 'Reproduzindo');
                } else {
                    video.pause();
                    showKbdFeedback('fas fa-pause', 'Pausado');
                }
            }
        }`
        );

        // 4b. Toggle play/pause when clicking viewport background (excluding buttons/links/timeline/inputs)
        out = out.replace(
          `        function setupControlsAutoHide() {
            const vp = document.getElementById('playerViewport');
            if (!vp) return;
            vp.addEventListener('mousemove', showPlayerControls);
            vp.addEventListener('touchstart', showPlayerControls, {passive: true});
        }`,
          `        function setupControlsAutoHide() {
            const vp = document.getElementById('playerViewport');
            if (!vp) return;
            vp.addEventListener('mousemove', showPlayerControls);
            vp.addEventListener('touchstart', showPlayerControls, {passive: true});
            vp.addEventListener('click', (e) => {
                if (adPlaying) return;
                if (e.target && e.target.closest && e.target.closest('button, a, input, select, .timeline, .continue-prompt, .player-ad-overlay, #fallbackPlayer')) {
                    return;
                }
                showPlayerControls();
                if (video && video.style.display !== 'none') {
                    togglePlay();
                }
            });
        }`
        );

        // 5. Smart TV remote media keys + non-hijacked Enter on buttons
        out = out.replace(
          `            const key = e.key ? e.key.toLowerCase() : '';
            const isSpace = e.code === 'Space' || e.key === ' ';
            const isEnter = e.key === 'Enter';

            if (key === 'f') {
                e.preventDefault();
                showPlayerControls();
                toggleFullscreen();
            } else if (isSpace || isEnter) {
                if (isEnter && tag === 'A') return;
                e.preventDefault();
                showPlayerControls();
                togglePlay();`,
          `            const key = e.key ? e.key.toLowerCase() : '';
            const keyCode = e.keyCode || 0;
            const isSpace = e.code === 'Space' || e.key === ' ';
            const isEnter = e.key === 'Enter' || keyCode === 13;

            if (e.key === 'MediaPlayPause' || keyCode === 179) {
                e.preventDefault();
                showPlayerControls();
                togglePlay();
                return;
            }
            if (e.key === 'MediaPlay' || keyCode === 415) {
                if (video && video.style.display !== 'none' && video.paused) {
                    e.preventDefault();
                    showPlayerControls();
                    togglePlay();
                }
                return;
            }
            if (e.key === 'MediaPause' || keyCode === 19) {
                if (video && video.style.display !== 'none' && !video.paused) {
                    e.preventDefault();
                    showPlayerControls();
                    togglePlay();
                }
                return;
            }
            if (e.key === 'MediaFastForward' || keyCode === 417) {
                e.preventDefault();
                showPlayerControls();
                seekVideo(10);
                showKbdFeedback('fas fa-redo', '+10s');
                return;
            }
            if (e.key === 'MediaRewind' || keyCode === 412) {
                e.preventDefault();
                showPlayerControls();
                seekVideo(-10);
                showKbdFeedback('fas fa-undo', '-10s');
                return;
            }
            if (e.key === 'MediaStop' || keyCode === 413) {
                if (video && video.style.display !== 'none') {
                    e.preventDefault();
                    video.pause();
                    video.currentTime = 0;
                    showPlayerControls();
                    showKbdFeedback('fas fa-stop', 'Parado');
                }
                return;
            }

            if (key === 'f') {
                e.preventDefault();
                showPlayerControls();
                toggleFullscreen();
            } else if (isSpace || isEnter) {
                if (isEnter && (tag === 'A' || tag === 'BUTTON' || (active && active.getAttribute && active.getAttribute('role') === 'button'))) {
                    return;
                }
                e.preventDefault();
                showPlayerControls();
                togglePlay();`
        );

        // 6. Boot init on DOMContentLoaded instead of waiting for window.onload (prevents hang if external fonts/posters stall)
        out = out.replace(
          `        window.onload = init;`,
          `        if (document.readyState === 'loading') {
            window.addEventListener('DOMContentLoaded', init);
        } else {
            init();
        }`
        );

        // 7. Load module helper
        out = out.replace(
          '</body>',
          `    <script type="module" src="/playerMp4Fix.js"></script>\n</body>`
        );

        return out;
      },
    },
  };
}

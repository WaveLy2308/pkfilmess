import path from 'path';

function applySharedReplacements(html: string): string {
  return html
    .replace(/\r\n/g, '\n')
    .replace(
      /https:\/\/raw\.githubusercontent\.com\/WaveLy2308\/api_pobreflix_filmes\/refs\/heads\/main\/filmes\.json/g,
      '/api/catalog?all=1'
    );
}

function patchIndexHtml(html: string): string {
  let out = applySharedReplacements(html);

  out = out.replace(
    `                let apiURL = API_FILMES;
                const repo = localStorage.getItem('gh_githubRepo');
                const path = localStorage.getItem('gh_githubPath');
                if (repo && path) {
                    apiURL = \`https://raw.githubusercontent.com/\${repo}/refs/heads/main/\${path}\`;
                }

                const movieMap = new Map();
                function addMovieItem(m) {
                    if (!m) return;
                    const key = m.id ? String(m.id) : (m.nome ? m.nome + '_' + (m.player || m.url || '') : null);
                    if (key && !movieMap.has(key)) {
                        movieMap.set(key, m);
                    }
                }

                // 1. Carregar do cache local primeiro
                try {
                    const cached = localStorage.getItem('cached_filmes_db');
                    if (cached) {
                        const parsed = JSON.parse(cached);
                        if (Array.isArray(parsed)) parsed.forEach(addMovieItem);
                    }
                    if (repo) {
                        const ghCached = localStorage.getItem('cached_githubData_' + repo);
                        if (ghCached) {
                            const parsed = JSON.parse(ghCached);
                            if (Array.isArray(parsed)) parsed.forEach(addMovieItem);
                        }
                    }
                } catch(e) {}

                // 2. Carregar de API_FILMES e apiURL em paralelo
                const urlsToFetch = [API_FILMES];
                if (apiURL && apiURL !== API_FILMES) {
                    urlsToFetch.push(apiURL);
                }

                const fetchedLists = await Promise.all(urlsToFetch.map(fetchMoviesFromUrl));
                fetchedLists.forEach(list => {
                    if (Array.isArray(list)) list.forEach(addMovieItem);
                });

                allMovies = Array.from(movieMap.values());

                if (allMovies.length > 0) {
                    try {
                        localStorage.setItem('cached_filmes_db', JSON.stringify(allMovies));
                    } catch(e) {}
                }`,
    `                const fetchedList = window.PKCatalog
                    ? await window.PKCatalog.fetchCatalog()
                    : await fetchMoviesFromUrl('/api/catalog?all=1');

                const movieMap = new Map();
                function addMovieItem(m) {
                    if (!m) return;
                    const key = m.id ? String(m.id) : (m.nome ? m.nome + '_' + (m.muvi_id || '') : null);
                    if (key && !movieMap.has(key)) {
                        movieMap.set(key, m);
                    }
                }

                if (Array.isArray(fetchedList)) {
                    fetchedList.forEach(addMovieItem);
                }
                if (movieMap.size === 0 && window.PKCatalog) {
                    window.PKCatalog.getCachedDb().forEach(addMovieItem);
                }

                allMovies = Array.from(movieMap.values());

                if (allMovies.length > 0 && window.PKCatalog) {
                    window.PKCatalog.saveSlimCache(allMovies);
                }`
  );

  out = out.replace(
    `                const seenSeries = new Set();
                filteredMovies = allMovies.filter(m => {
                    if (m.id.includes('_S')) {
                        const baseName = m.nome.split(' - ')[0];
                        if (seenSeries.has(baseName)) return false;
                        seenSeries.add(baseName);
                        m.isSerie = true;
                        m.nome = baseName;
                        return true;
                    }
                    return true;
                });`,
    `                const seenSeries = new Set();
                filteredMovies = allMovies.filter(m => {
                    const idStr = String(m.id || '');
                    const isTvItem = Boolean(m.isSerie || idStr.includes('_S'));
                    if (isTvItem) {
                        const baseName = String(m.nome || '').split(' - ')[0].trim();
                        if (seenSeries.has(baseName)) return false;
                        seenSeries.add(baseName);
                        m.isSerie = true;
                        m.nome = baseName;
                        return true;
                    }
                    return true;
                });`
  );

  out = out.replace(
    `        async function fetchBannerItemEntry(m) {
            const rawId = String(m.id || '').split('_')[0];
            const isTv = Boolean(m.isSerie || String(m.id || '').includes('_S'));`,
    `        async function fetchBannerItemEntry(m) {
            const rawId = (window.PKCatalog && window.PKCatalog.getTmdbId(m)) || String(m.id || '').split('_')[0];
            const isTv = Boolean(m.isSerie || String(m.id || '').includes('_S'));`
  );

  out = out.replace(
    `            const rawId = item.tmdbId || (item.id ? String(item.id).split('_')[0] : null);`,
    `            const rawId = item.tmdbId || (window.PKCatalog ? window.PKCatalog.getTmdbId(item) : '') || (item.id ? String(item.id).split('_')[0] : null);`
  );

  out = out.replace(
    `        function navigateToTitlePlayer(data) {
            if (data.id) {
                window.location.href = \`player.html?id=\${encodeURIComponent(data.id)}\`;
            } else {
                navigateToTitleDetails(data);
            }
        }`,
    `        function navigateToTitlePlayer(data) {
            if (data && data.id) {
                const catalogItem = window.PKCatalog
                    ? (window.PKCatalog.findItemInCatalog(allMovies, data.id) || { id: data.id, isSerie: data.isTv, tmdb_id: data.tmdbId })
                    : { id: data.id, isSerie: data.isTv };
                window.location.href = window.PKCatalog
                    ? window.PKCatalog.buildPlayerUrl(catalogItem)
                    : \`player.html?id=\${encodeURIComponent(data.id)}\`;
            } else {
                navigateToTitleDetails(data);
            }
        }`
  );

  out = out.replace(
    `        function populateHeaderNotifications(pendingRequestsCount = 0) {
            const listEl = document.getElementById('nfNotifList');
            const badgeEl = document.getElementById('nfNotifBadge');
            const catalogSource = (Array.isArray(filteredMovies) && filteredMovies.length > 0) ? filteredMovies : [];
            const recentItems = catalogSource.slice(0, 4);
            const totalCount = pendingRequestsCount + (recentItems.length > 0 ? Math.min(recentItems.length, 3) : 0);

            if (badgeEl) {
                if (totalCount > 0) {
                    badgeEl.textContent = totalCount > 99 ? '99+' : String(totalCount);
                    badgeEl.classList.remove('hidden');
                } else {
                    badgeEl.classList.add('hidden');
                }
            }

            if (!listEl) return;
            let html = '';
            if (pendingRequestsCount > 0) {
                html += \`
                    <a href="amigos.html" class="nf-notif-item" style="background: rgba(229,9,20,0.12); margin-bottom: 6px; width: 100%; text-align: left; text-decoration: none;">
                        <div class="nf-notif-thumb" style="display:flex;align-items:center;justify-content:center;background:#e50914;color:#fff;">
                            <i class="fas fa-user-plus"></i>
                        </div>
                        <div style="min-width:0; flex:1;">
                            <div style="font-size:12.5px; font-weight:700; color:#fff; display:flex; align-items:center; gap:6px;">\${pendingRequestsCount} pedido(s) de amizade</div>
                            <div style="font-size:11px; color:#b3b3b3;">Ver solicitações na área de Amigos</div>
                        </div>
                    </a>
                \`;
            }
            recentItems.forEach(m => {
                html += \`
                    <div class="nf-notif-item" onclick="openDetails('\${m.id}')">
                        <img class="nf-notif-thumb" src="\${m.capa}" alt="\${m.nome}" loading="lazy">
                        <div style="min-width:0; flex:1;">
                            <div style="font-size:12.5px; font-weight:700; color:#fff; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">\${m.nome}</div>
                            <div style="font-size:11px; color:#a3a3a3;">Novidade no catálogo</div>
                        </div>
                    </div>
                \`;
            });
            listEl.innerHTML = html || '<div style="color: #8c8c8c; font-size: 12px; padding: 12px 8px; text-align: center;">Nenhuma notificação no momento.</div>';
        }
        window.populateHeaderNotifications = populateHeaderNotifications;`,
    `        function populateHeaderNotifications(pendingRequestsCount = 0) {
            if (window.PKNotifications && typeof window.PKNotifications.setPendingFriendRequests === 'function') {
                window.PKNotifications.setPendingFriendRequests(Number(pendingRequestsCount) || 0);
            }
        }
        window.populateHeaderNotifications = populateHeaderNotifications;`
  );

  // Remover CSS dos flocos de neve e adicionar estilo horizontal (16:9) de "Episódios que Marcaram"
  out = out.replace(
    /\/\*\s*SNOW LAYER BEHIND ALL CONTENT[\s\S]*?@keyframes xmasFlakeFallSimple\s*\{[\s\S]*?\}\s*(?=\/\*\s*MAIN WORKSPACE\s*\*\/)/,
    `/* EPISÓDIOS QUE MARCARAM (PADRÃO DAS OUTRAS CATEGORIAS, CAPA HORIZONTAL 16:9) */
        .memorable-ep-card {
            min-width: 228px;
            width: 228px;
            flex-shrink: 0;
            position: relative;
            cursor: pointer;
            display: flex;
            flex-direction: column;
            transition: transform 0.25s cubic-bezier(0.16, 1, 0.3, 1);
        }
        .memorable-ep-card:hover {
            transform: scale(1.045);
            z-index: 20;
        }
        .memorable-ep-poster {
            position: relative;
            width: 100%;
            aspect-ratio: 16 / 9;
            border-radius: 10px;
            overflow: hidden;
            background: linear-gradient(145deg, #16161a 0%, #0d0d10 100%);
            border: 1px solid rgba(255, 255, 255, 0.08);
            transition: border-color 0.25s ease, box-shadow 0.25s ease;
        }
        .memorable-ep-card:hover .memorable-ep-poster {
            border-color: rgba(255, 255, 255, 0.38);
            box-shadow: 0 14px 30px rgba(0, 0, 0, 0.85);
        }
        .memorable-ep-img {
            width: 100%;
            height: 100%;
            object-fit: cover;
            object-position: center 22%;
            display: block;
        }
        .memorable-ep-scrim {
            position: absolute;
            inset: 0;
            background: linear-gradient(to top, rgba(0, 0, 0, 0.72) 0%, rgba(0, 0, 0, 0.1) 45%, transparent 100%);
            pointer-events: none;
        }
        .memorable-ep-badge {
            position: absolute;
            top: 7px;
            left: 7px;
            background: rgba(229, 9, 20, 0.9);
            color: #ffffff;
            font-size: 9.5px;
            font-weight: 800;
            letter-spacing: 0.35px;
            padding: 2px 6px;
            border-radius: 4px;
            z-index: 2;
        }
        .memorable-ep-duration {
            position: absolute;
            bottom: 7px;
            right: 7px;
            background: rgba(0, 0, 0, 0.78);
            color: #ffffff;
            font-size: 10px;
            font-weight: 600;
            padding: 2px 6px;
            border-radius: 4px;
            z-index: 2;
        }
        .memorable-ep-duration.hidden {
            display: none;
        }
        .memorable-ep-play-hint {
            position: absolute;
            inset: 0;
            display: flex;
            align-items: center;
            justify-content: center;
            opacity: 0;
            transition: opacity 0.22s ease;
            pointer-events: none;
            z-index: 2;
        }
        .memorable-ep-card:hover .memorable-ep-play-hint {
            opacity: 1;
        }
        .memorable-ep-play-hint span {
            width: 36px;
            height: 36px;
            border-radius: 50%;
            background: rgba(0, 0, 0, 0.72);
            border: 1.5px solid rgba(255, 255, 255, 0.85);
            color: #ffffff;
            display: inline-flex;
            align-items: center;
            justify-content: center;
            font-size: 12px;
            padding-left: 2px;
        }
        .memorable-ep-title {
            font-size: 13px;
            font-weight: 600;
            color: #e5e5e5;
            margin-top: 8px;
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
            line-height: 1.25;
        }
        .memorable-ep-series {
            font-size: 11px;
            font-weight: 500;
            color: #9ca3af;
            margin-top: 2px;
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
            line-height: 1.25;
        }
        @media (max-width: 768px) {
            .memorable-ep-card {
                min-width: 190px;
                width: 190px;
            }
            .memorable-ep-title {
                font-size: 12.5px;
            }
        }

        `
  );

  // Remover container HTML dos flocos de neve
  out = out.replace(
    /\s*<div id="christmasSnowZone" aria-hidden="true">\s*<div id="christmasSnowViewport"><\/div>\s*<\/div>/,
    ''
  );

  // Inserir "Episódios que Marcaram" logo abaixo do Catálogo Especial de Natal
  out = out.replace(
    `                // 3. Sessão Exclusiva de Natal
                if (typeof createChristmasSection === 'function') {
                    const christmasSection = createChristmasSection();
                    if (christmasSection) {
                        sectionsList.push({ element: christmasSection });
                    }
                }`,
    `                // 3. Sessão Exclusiva de Natal
                if (typeof createChristmasSection === 'function') {
                    const christmasSection = createChristmasSection();
                    if (christmasSection) {
                        sectionsList.push({ element: christmasSection });
                    }
                }

                // 3.5 Episódios que Marcaram (1º episódio horizontal de séries aleatórias)
                if (typeof createMemorableEpisodesSection === 'function') {
                    const memorableEpisodesSection = createMemorableEpisodesSection();
                    if (memorableEpisodesSection) {
                        sectionsList.push({ element: memorableEpisodesSection });
                    }
                }`
  );

  // Remover chamada refreshSnowBounds
  out = out.replace(
    /\s*if \(typeof window\.refreshSnowBounds === 'function'\) \{\s*window\.refreshSnowBounds\(\);\s*\}/,
    ''
  );

  // Adicionar helper createMemorableEpisodesSection() logo após createChristmasSection()
  out = out.replace(
    `            const row = section.querySelector('#christmas-row');
            const frag = document.createDocumentFragment();
            christmasMovies.slice(0, 15).forEach(m => frag.appendChild(createMovieCard(m)));
            row.appendChild(frag);

            return section;
        }`,
    `            const row = section.querySelector('#christmas-row');
            const frag = document.createDocumentFragment();
            christmasMovies.slice(0, 15).forEach(m => frag.appendChild(createMovieCard(m)));
            row.appendChild(frag);

            return section;
        }

        function createMemorableEpisodesSection() {
            const rawPool = (Array.isArray(allMovies) && allMovies.length > 0 ? allMovies : filteredMovies) || [];
            const allSeries = rawPool.filter(m => m && (m.isSerie || String(m.id || '').includes('_S')) && m.nome);
            if (!allSeries.length) return null;

            const normalizeSeriesKey = (str) => String(str || '')
                .normalize('NFD')
                .replace(/[\\u0300-\\u036f]/g, '')
                .toLowerCase()
                .replace(/\\[[^\\]]+\\]/g, ' ')
                .replace(/\\s*\\(\\d{4}\\)\\s*/g, ' ')
                .replace(/[^a-z0-9]+/g, ' ')
                .trim();

            const byTmdb = new Map();
            const byName = new Map();
            const isPreferredDub = (item) => !/\\[legendado\\]/i.test(String(item.nome || ''));

            allSeries.forEach((m) => {
                const tid = (window.PKCatalog && window.PKCatalog.getTmdbId(m)) || String(m.id || '').split('_')[0].trim();
                if (/^\\d{1,12}$/.test(tid)) {
                    const prev = byTmdb.get(tid);
                    if (!prev || (!isPreferredDub(prev) && isPreferredDub(m))) {
                        byTmdb.set(tid, m);
                    }
                }
                const normName = normalizeSeriesKey(String(m.nome || '').split(' - ')[0]);
                if (normName) {
                    const prevByName = byName.get(normName);
                    if (!prevByName || (!isPreferredDub(prevByName) && isPreferredDub(m))) {
                        byName.set(normName, m);
                    }
                }
            });

            const escapeMem = (str) => String(str || '')
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;')
                .replace(/'/g, '&#39;');

            const section = document.createElement('div');
            section.className = 'section-container';
            section.id = 'episodios-marcaram-section';
            section.innerHTML = \`
                <div class="section-header">
                    <h2 class="section-title">Episódios que Marcaram</h2>
                </div>
                <div class="movie-row" id="row-episodios-marcaram"></div>
            \`;

            const row = section.querySelector('#row-episodios-marcaram');
            for (let s = 0; s < 6; s++) {
                const skel = document.createElement('div');
                skel.className = 'memorable-ep-card';
                skel.innerHTML = '<div class="memorable-ep-poster skeleton"></div><div class="memorable-ep-title" style="opacity:0.35;">Carregando...</div>';
                row.appendChild(skel);
            }

            (async function loadPopularSeriesFirstEpisodes() {
                const fetchPopularPage = async (page) => {
                    try {
                        const res = await fetch(\`\${TMDB_BASE_URL}/tv/popular?api_key=\${TMDB_API_KEY}&language=pt-BR&page=\${page}\`);
                        if (!res.ok) return [];
                        const json = await res.json();
                        return Array.isArray(json && json.results) ? json.results : [];
                    } catch (_) {
                        return [];
                    }
                };

                const matched = [];
                const seenTmdbIds = new Set();

                const collectFromPages = (pagesResults) => {
                    for (let p = 0; p < pagesResults.length; p++) {
                        const list = pagesResults[p] || [];
                        for (let i = 0; i < list.length; i++) {
                            const tv = list[i];
                            if (!tv || !tv.id) continue;
                            const tvId = String(tv.id);
                            if (seenTmdbIds.has(tvId)) continue;

                            const catalogSerie =
                                byTmdb.get(tvId) ||
                                byName.get(normalizeSeriesKey(tv.name)) ||
                                byName.get(normalizeSeriesKey(tv.original_name));

                            if (catalogSerie) {
                                seenTmdbIds.add(tvId);
                                matched.push({ tv, serie: catalogSerie, tmdbId: tvId });
                                if (matched.length >= 16) return;
                            }
                        }
                    }
                };

                const batch1 = await Promise.all([fetchPopularPage(1), fetchPopularPage(2)]);
                collectFromPages(batch1);

                if (matched.length < 16) {
                    const batch2 = await Promise.all([fetchPopularPage(3), fetchPopularPage(4), fetchPopularPage(5)]);
                    collectFromPages(batch2);
                }

                if (!matched.length) {
                    if (section.parentNode) section.remove();
                    return;
                }

                row.innerHTML = '';
                const frag = document.createDocumentFragment();
                const cardEntries = [];

                matched.forEach(({ tv, serie, tmdbId }) => {
                    const card = document.createElement('div');
                    card.className = 'memorable-ep-card';
                    const rawSerieName = String(serie.nome || tv.name || 'Série').split(' - ')[0].trim();
                    const displaySeriesName = String(tv.name || rawSerieName).trim();
                    const initialHorizontalImg = tv.backdrop_path
                        ? \`https://image.tmdb.org/t/p/w780\${tv.backdrop_path}\`
                        : (serie.backdrop || serie.capa || '');

                    card.innerHTML = \`
                        <div class="memorable-ep-poster">
                            <img class="memorable-ep-img" src="\${escapeMem(initialHorizontalImg)}" alt="\${escapeMem(displaySeriesName)} - Episódio 1" loading="lazy">
                            <div class="memorable-ep-scrim"></div>
                            <span class="memorable-ep-badge">T1 · E1</span>
                            <span class="memorable-ep-duration hidden"></span>
                            <div class="memorable-ep-play-hint"><span><i class="fas fa-play"></i></span></div>
                        </div>
                        <div class="memorable-ep-title">Episódio 1 · \${escapeMem(displaySeriesName)}</div>
                        <div class="memorable-ep-series">\${escapeMem(displaySeriesName)}</div>
                    \`;

                    card.onclick = async () => {
                        if (card.dataset.loading === '1') return;
                        card.dataset.loading = '1';
                        try {
                            if (window.PKCatalog && typeof window.PKCatalog.fetchSeriesEpisodes === 'function') {
                                const serieQuery = Object.assign({}, serie, { tmdb_id: tmdbId });
                                const result = await window.PKCatalog.fetchSeriesEpisodes(serieQuery);
                                const episodes = Array.isArray(result && result.episodes) ? result.episodes : [];
                                const firstEp =
                                    episodes.find(ep => Number(ep.season_num) === 1 && Number(ep.episode_num) === 1) ||
                                    episodes.find(ep => Number(ep.season_num) === 1) ||
                                    episodes.find(ep => Number(ep.season_num) >= 1) ||
                                    episodes[0];
                                if (firstEp && window.PKCatalog.buildPlayerUrl) {
                                    window.location.href = window.PKCatalog.buildPlayerUrl(firstEp);
                                    return;
                                }
                            }
                        } catch (_) {}
                        finally {
                            delete card.dataset.loading;
                        }
                        if (typeof openDetails === 'function') {
                            openDetails(serie.id);
                        }
                    };

                    frag.appendChild(card);
                    cardEntries.push({ tv, serie, tmdbId, displaySeriesName, card });
                });

                row.appendChild(frag);

                const hydrateEntry = async ({ tv, displaySeriesName, tmdbId, card }) => {
                    try {
                        const epRes = await fetch(\`\${TMDB_BASE_URL}/tv/\${tmdbId}/season/1/episode/1?api_key=\${TMDB_API_KEY}&language=pt-BR\`);
                        if (!epRes.ok) return;
                        const epData = await epRes.json();
                        if (!epData || epData.success === false) return;

                        const imgEl = card.querySelector('.memorable-ep-img');
                        const titleEl = card.querySelector('.memorable-ep-title');
                        const durEl = card.querySelector('.memorable-ep-duration');

                        if (epData.still_path && imgEl) {
                            imgEl.src = \`https://image.tmdb.org/t/p/w780\${epData.still_path}\`;
                        } else if (tv && tv.backdrop_path && imgEl) {
                            imgEl.src = \`https://image.tmdb.org/t/p/w780\${tv.backdrop_path}\`;
                        }

                        if (epData.name && String(epData.name).trim()) {
                            const epTitle = String(epData.name).trim();
                            if (titleEl) {
                                titleEl.textContent = epTitle;
                                titleEl.title = epTitle;
                            }
                            if (imgEl) {
                                imgEl.alt = \`\${displaySeriesName} - \${epTitle}\`;
                            }
                        }

                        if (Number(epData.runtime) > 0 && durEl) {
                            durEl.textContent = \`\${Number(epData.runtime)} min\`;
                            durEl.classList.remove('hidden');
                        }
                    } catch (_) {}
                };

                for (let i = 0; i < cardEntries.length; i += 4) {
                    await Promise.all(cardEntries.slice(i, i + 4).map(hydrateEntry));
                }
            })();

            return section;
        }`
  );

  // Remover script completo dos flocos de neve
  out = out.replace(
    /\s*<script>\s*\(function initChristmasSnowfall\(\) \{[\s\S]*?\}\)\(\);\s*<\/script>/,
    ''
  );

  return out;
}

function patchInfantilHtml(html: string): string {
  let out = applySharedReplacements(html);

  out = out.replace(
    `        function isKidsCartoonItem(item) {
            if (!item || !item.id) return false;
            const baseId = String(item.id).split("_")[0];
            const meta = kidsMetaMap[baseId];
            if (!meta) return false;
            if (typeof meta.k === "number") return meta.k === 1;
            return evaluateKidsMetaAllowed(meta);
        }

        function getKidsMetaGenres(item) {
            const baseId = String(item?.id || "").split("_")[0];
            const meta = kidsMetaMap[baseId];
            return Array.isArray(meta?.g) ? meta.g : [];
        }

        function getKidsCertBadge(itemOrId) {
            const baseId = typeof itemOrId === "string"
                ? String(itemOrId).split("_")[0]
                : String(itemOrId?.id || itemOrId?.appMovieId || "").split("_")[0];
            const cert = kidsMetaMap[baseId]?.c || "L";
            const c = String(cert).toUpperCase().trim();
            if (["L", "AL", "0", "LIVRE", "G", "TV-Y", "TV-Y7", "TV-G", "PG", "TV-PG", ""].includes(c)) return "L";
            const num = parseInt(c.replace(/\\D/g, ""), 10);
            if (!isNaN(num) && num <= 12) return String(num);
            return "L";
        }

        function isKidsContinueWatchingItem(item) {
            if (!item || !item.id) return false;
            const baseId = String(item.id).split("_")[0];
            if (kidsBaseIdSet.has(baseId)) return true;
            const meta = kidsMetaMap[baseId];
            if (meta) return meta.k === 1 || evaluateKidsMetaAllowed(meta);
            return false;
        }`,
    `        const KIDS_ADULT_BAN_RE = /\\b(?:adulto?s?|xxx|18\\+|porn[oô]?|er[oó]tic[oa]?s?|sexo|terror|horror|suspense|thriller|crime|policial|true crime|slaughter|slasher)\\b/i;
        const KIDS_CAT_ALLOW_RE = /\\b(?:infantil|kids|desenho|desenhos|anima[cç][aã]o|animacoes|animações|fam[ií]lia|disney|pixar|dreamworks|nickelodeon|cartoon)\\b/i;

        function getKidsMetaKey(itemOrId) {
            if (!itemOrId) return "";
            if (typeof itemOrId === "string" || typeof itemOrId === "number") {
                const raw = String(itemOrId).split("_")[0].trim();
                return /^\\d+$/.test(raw) ? raw : "";
            }
            const tmdb = window.PKCatalog ? window.PKCatalog.getTmdbId(itemOrId) : String(itemOrId.tmdb_id || itemOrId.tmdbId || "").trim();
            if (/^\\d+$/.test(tmdb)) return tmdb;
            const head = String(itemOrId.id || itemOrId.appMovieId || "").split("_")[0].trim();
            return /^\\d+$/.test(head) ? head : "";
        }

        function inferKidsCategoryGenres(catRaw) {
            const cat = String(catRaw || "").toLowerCase();
            const g = [];
            if (/fam[ií]lia|infantil|kids|disney|pixar|desenho/.test(cat)) g.push(16, 10751);
            if (/aventura/.test(cat)) g.push(12);
            if (/com[eé]dia/.test(cat)) g.push(35);
            if (/fantasia|magia/.test(cat)) g.push(14);
            if (/a[cç][aã]o|her[oó]i/.test(cat)) g.push(28);
            if (/musical|m[uú]sica|cl[aá]ssico/.test(cat)) g.push(10402);
            return g;
        }

        function isKidsCartoonItem(item) {
            if (!item || !item.id) return false;
            const cat = String(item.categoria || "");
            if (KIDS_ADULT_BAN_RE.test(cat)) return false;
            const baseId = getKidsMetaKey(item);
            const meta = baseId ? kidsMetaMap[baseId] : null;
            if (meta) {
                if (typeof meta.k === "number") return meta.k === 1;
                return evaluateKidsMetaAllowed(meta);
            }
            return KIDS_CAT_ALLOW_RE.test(cat);
        }

        function getKidsMetaGenres(item) {
            const baseId = getKidsMetaKey(item);
            const meta = baseId ? kidsMetaMap[baseId] : null;
            if (Array.isArray(meta?.g) && meta.g.length > 0) return meta.g;
            return inferKidsCategoryGenres(item?.categoria);
        }

        function getKidsCertBadge(itemOrId) {
            const baseId = getKidsMetaKey(itemOrId);
            const cert = (baseId && kidsMetaMap[baseId]?.c) || "L";
            const c = String(cert).toUpperCase().trim();
            if (["L", "AL", "0", "LIVRE", "G", "TV-Y", "TV-Y7", "TV-G", "PG", "TV-PG", ""].includes(c)) return "L";
            const num = parseInt(c.replace(/\\D/g, ""), 10);
            if (!isNaN(num) && num <= 12) return String(num);
            return "L";
        }

        function isKidsContinueWatchingItem(item) {
            if (!item || !item.id) return false;
            const cat = String(item.categoria || "");
            if (KIDS_ADULT_BAN_RE.test(cat)) return false;
            const baseId = getKidsMetaKey(item) || String(item.id).split("_")[0];
            if (kidsBaseIdSet.has(baseId) || kidsBaseIdSet.has(String(item.id))) return true;
            const meta = /^\\d+$/.test(baseId) ? kidsMetaMap[baseId] : null;
            if (meta) return meta.k === 1 || evaluateKidsMetaAllowed(meta);
            return KIDS_CAT_ALLOW_RE.test(cat);
        }`
  );

  out = out.replace(
    `            const missing = [];
            const seenMissing = new Set();
            for (const m of items) {
                const baseId = String(m.id || "").split("_")[0];
                if (/^\\d+$/.test(baseId) && !kidsMetaMap[baseId] && !seenMissing.has(baseId)) {
                    seenMissing.add(baseId);
                    missing.push({ baseId, isTv: Boolean(m.isSerie || String(m.id).includes("_S")) });
                }
            }

            if (missing.length > 0) {
                const toProcess = missing.slice(0, 120);`,
    `            const prioritizedMissing = [];
            const secondaryMissing = [];
            const seenMissing = new Set();
            for (const m of items) {
                const cat = String(m?.categoria || "");
                if (KIDS_ADULT_BAN_RE.test(cat)) continue;
                const baseId = getKidsMetaKey(m);
                if (/^\\d+$/.test(baseId) && !kidsMetaMap[baseId] && !seenMissing.has(baseId)) {
                    seenMissing.add(baseId);
                    const entry = { baseId, isTv: Boolean(m.isSerie || String(m.id || "").includes("_S")) };
                    if (KIDS_CAT_ALLOW_RE.test(cat)) {
                        prioritizedMissing.push(entry);
                    } else {
                        secondaryMissing.push(entry);
                    }
                }
            }
            const missing = prioritizedMissing.concat(secondaryMissing);

            if (missing.length > 0) {
                const toProcess = missing.slice(0, 60);`
  );

  out = out.replace(
    `                let apiURL = API_FILMES;
                const repo = localStorage.getItem('gh_githubRepo');
                const path = localStorage.getItem('gh_githubPath');
                if (repo && path) {
                    apiURL = \`https://raw.githubusercontent.com/\${repo}/refs/heads/main/\${path}\`;
                }

                const movieMap = new Map();
                function addMovieItem(m) {
                    if (!m) return;
                    const key = m.id ? String(m.id) : (m.nome ? m.nome + '_' + (m.player || m.url || '') : null);
                    if (key && !movieMap.has(key)) {
                        movieMap.set(key, m);
                    }
                }

                // 1. Carregar do cache local primeiro
                try {
                    const cached = localStorage.getItem('cached_filmes_db');
                    if (cached) {
                        const parsed = JSON.parse(cached);
                        if (Array.isArray(parsed)) parsed.forEach(addMovieItem);
                    }
                    if (repo) {
                        const ghCached = localStorage.getItem('cached_githubData_' + repo);
                        if (ghCached) {
                            const parsed = JSON.parse(ghCached);
                            if (Array.isArray(parsed)) parsed.forEach(addMovieItem);
                        }
                    }
                } catch(e) {}

                // 2. Carregar de API_FILMES e apiURL em paralelo
                const urlsToFetch = [API_FILMES];
                if (apiURL && apiURL !== API_FILMES) {
                    urlsToFetch.push(apiURL);
                }

                const fetchedLists = await Promise.all(urlsToFetch.map(fetchMoviesFromUrl));
                fetchedLists.forEach(list => {
                    if (Array.isArray(list)) list.forEach(addMovieItem);
                });

                allMovies = Array.from(movieMap.values());

                if (allMovies.length > 0) {
                    try {
                        localStorage.setItem('cached_filmes_db', JSON.stringify(allMovies));
                    } catch(e) {}
                }`,
    `                const fetchedList = window.PKCatalog
                    ? await window.PKCatalog.fetchCatalog()
                    : await fetchMoviesFromUrl('/api/catalog?all=1');

                const movieMap = new Map();
                function addMovieItem(m) {
                    if (!m) return;
                    const key = m.id ? String(m.id) : (m.nome ? m.nome + '_' + (m.muvi_id || '') : null);
                    if (key && !movieMap.has(key)) {
                        movieMap.set(key, m);
                    }
                }

                if (Array.isArray(fetchedList)) {
                    fetchedList.forEach(addMovieItem);
                }
                if (movieMap.size === 0 && window.PKCatalog) {
                    window.PKCatalog.getCachedDb().forEach(addMovieItem);
                }

                allMovies = Array.from(movieMap.values());

                if (allMovies.length > 0 && window.PKCatalog) {
                    window.PKCatalog.saveSlimCache(allMovies);
                }`
  );

  out = out.replace(
    `                const dedupedMovies = allMovies.filter(m => {
                    if (m.id.includes('_S')) {
                        const baseName = m.nome.split(' - ')[0];
                        if (seenSeries.has(baseName)) return false;
                        seenSeries.add(baseName);
                        m.isSerie = true;
                        m.nome = baseName;
                        return true;
                    }
                    return true;
                });

                // Filtrar apenas desenhos infantis com classificação indicativa de 12 anos para baixo
                await ensureKidsCatalogMeta(dedupedMovies);
                filteredMovies = dedupedMovies.filter(isKidsCartoonItem);
                kidsBaseIdSet = new Set(filteredMovies.map(m => String(m.id).split('_')[0]));`,
    `                const dedupedMovies = allMovies.filter(m => {
                    const idStr = String(m.id || '');
                    if (m.isSerie || idStr.includes('_S')) {
                        const baseName = String(m.nome || '').split(' - ')[0].trim();
                        if (seenSeries.has(baseName)) return false;
                        seenSeries.add(baseName);
                        m.isSerie = true;
                        m.nome = baseName;
                        return true;
                    }
                    return true;
                });

                // Filtrar apenas desenhos infantis com classificação indicativa de 12 anos para baixo
                await ensureKidsCatalogMeta(dedupedMovies);
                filteredMovies = dedupedMovies.filter(isKidsCartoonItem);
                kidsBaseIdSet = new Set(filteredMovies.map(m => getKidsMetaKey(m) || String(m.id || '').split('_')[0]));`
  );

  out = out.replace(
    `        async function fetchBackdropForCWCard(item, imgElement) {
            if (item.backdrop && !item.backdrop.includes('/p/w500')) return;
            try {
                const baseId = String(item.id).split('_')[0];
                const isTv = item.isSerie || String(item.id).includes('_S');`,
    `        async function fetchBackdropForCWCard(item, imgElement) {
            if (item.backdrop && !item.backdrop.includes('/p/w500')) return;
            try {
                const baseId = getKidsMetaKey(item) || String(item.id || '').split('_')[0];
                if (!/^\\d+$/.test(baseId)) return;
                const isTv = Boolean(item.isSerie || String(item.id || '').includes('_S'));`
  );

  out = out.replace(
    `            const seriesList = shuffleArray(filteredMovies.filter(m => m.isSerie));`,
    `            const seriesList = shuffleArray(filteredMovies.filter(m => m.isSerie)).slice(0, 36);`
  );

  out = out.replace(
    `            const rawId = item.tmdbId || (item.id ? String(item.id).split('_')[0] : null);`,
    `            const rawId = item.tmdbId || getKidsMetaKey(item) || (item.id ? String(item.id).split('_')[0] : null);`
  );

  out = out.replace(
    `        function navigateToTitlePlayer(data) {
            if (data.id) {
                window.location.href = \`player.html?id=\${encodeURIComponent(data.id)}\`;
            } else {
                navigateToTitleDetails(data);
            }
        }`,
    `        function navigateToTitlePlayer(data) {
            if (data && data.id) {
                const catalogItem = window.PKCatalog
                    ? (window.PKCatalog.findItemInCatalog(filteredMovies, data.id) || window.PKCatalog.findItemInCatalog(allMovies, data.id) || { id: data.id, isSerie: data.isTv, tmdb_id: data.tmdbId })
                    : { id: data.id, isSerie: data.isTv };
                window.location.href = window.PKCatalog
                    ? window.PKCatalog.buildPlayerUrl(catalogItem)
                    : \`player.html?id=\${encodeURIComponent(data.id)}\`;
            } else {
                navigateToTitleDetails(data);
            }
        }`
  );

  out = out.replace(
    `        function populateHeaderNotifications(pendingRequestsCount = 0) {
            const listEl = document.getElementById('nfNotifList');
            const badgeEl = document.getElementById('nfNotifBadge');
            const catalogSource = (Array.isArray(filteredMovies) && filteredMovies.length > 0) ? filteredMovies : [];
            const recentItems = catalogSource.slice(0, 4);
            const totalCount = pendingRequestsCount + (recentItems.length > 0 ? Math.min(recentItems.length, 3) : 0);

            if (badgeEl) {
                if (totalCount > 0) {
                    badgeEl.textContent = totalCount > 99 ? '99+' : String(totalCount);
                    badgeEl.classList.remove('hidden');
                } else {
                    badgeEl.classList.add('hidden');
                }
            }

            if (!listEl) return;
            let html = '';
            if (pendingRequestsCount > 0) {
                html += \`
                    <a href="amigos.html" class="nf-notif-item" style="background: rgba(229,9,20,0.12); margin-bottom: 6px; width: 100%; text-align: left; text-decoration: none;">
                        <div class="nf-notif-thumb" style="display:flex;align-items:center;justify-content:center;background:#e50914;color:#fff;">
                            <i class="fas fa-user-plus"></i>
                        </div>
                        <div style="min-width:0; flex:1;">
                            <div style="font-size:12.5px; font-weight:700; color:#fff; display:flex; align-items:center; gap:6px;">\${pendingRequestsCount} pedido(s) de amizade</div>
                            <div style="font-size:11px; color:#b3b3b3;">Ver solicitações na área de Amigos</div>
                        </div>
                    </a>
                \`;
            }
            recentItems.forEach(m => {
                html += \`
                    <div class="nf-notif-item" onclick="openDetails('\${m.id}')">
                        <img class="nf-notif-thumb" src="\${m.capa}" alt="\${m.nome}" loading="lazy">
                        <div style="min-width:0; flex:1;">
                            <div style="font-size:12.5px; font-weight:700; color:#fff; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">\${m.nome}</div>
                            <div style="font-size:11px; color:#a3a3a3;">Novidade no catálogo</div>
                        </div>
                    </div>
                \`;
            });
            listEl.innerHTML = html || '<div style="color: #8c8c8c; font-size: 12px; padding: 12px 8px; text-align: center;">Nenhuma notificação no momento.</div>';
        }
        window.populateHeaderNotifications = populateHeaderNotifications;`,
    `        function populateHeaderNotifications(pendingRequestsCount = 0) {
            if (window.PKNotifications && typeof window.PKNotifications.setPendingFriendRequests === 'function') {
                window.PKNotifications.setPendingFriendRequests(Number(pendingRequestsCount) || 0);
            }
        }
        window.populateHeaderNotifications = populateHeaderNotifications;`
  );

  return out;
}

function patchCatalogoHtml(html: string): string {
  let out = applySharedReplacements(html);

  out = out.replace(
    `            const baseId = String(movie.id || '').split('_')[0];`,
    `            const baseId = (window.PKCatalog && window.PKCatalog.getTmdbId(movie)) || String(movie.id || '').split('_')[0];`
  );

  out = out.replace(
    `                    const baseId = String(m.id || '').split('_')[0];
                    if (tmdbGenreCache[baseId]) return;`,
    `                    const baseId = (window.PKCatalog && window.PKCatalog.getTmdbId(m)) || String(m.id || '').split('_')[0];
                    if (tmdbGenreCache[baseId]) return;`
  );

  out = out.replace(
    `                let apiURL = API_FILMES;
                const repo = localStorage.getItem('gh_githubRepo');
                const path = localStorage.getItem('gh_githubPath');
                if (repo && path) {
                    apiURL = \`https://raw.githubusercontent.com/\${repo}/refs/heads/main/\${path}\`;
                }

                const movieMap = new Map();
                function addMovieItem(m) {
                    if (!m) return;
                    const key = m.id ? String(m.id) : (m.nome ? m.nome + '_' + (m.player || m.url || '') : null);
                    if (key && !movieMap.has(key)) {
                        movieMap.set(key, m);
                    }
                }

                // 1. Carregar cache local
                try {
                    const cached = localStorage.getItem('cached_filmes_db');
                    if (cached) {
                        const parsed = JSON.parse(cached);
                        if (Array.isArray(parsed)) parsed.forEach(addMovieItem);
                    }
                    if (repo) {
                        const ghCached = localStorage.getItem('cached_githubData_' + repo);
                        if (ghCached) {
                            const parsed = JSON.parse(ghCached);
                            if (Array.isArray(parsed)) parsed.forEach(addMovieItem);
                        }
                    }
                } catch (e) {}

                // 2. Buscar banco de filmes + índice de gêneros em paralelo
                const urlsToFetch = [API_FILMES];
                if (apiURL && apiURL !== API_FILMES) {
                    urlsToFetch.push(apiURL);
                }

                const [fetchedLists] = await Promise.all([
                    Promise.all(urlsToFetch.map(fetchMoviesFromUrl)),
                    loadGenreCacheIndex()
                ]);

                fetchedLists.forEach(list => {
                    if (Array.isArray(list)) list.forEach(addMovieItem);
                });

                const rawMovies = Array.from(movieMap.values());
                if (rawMovies.length > 0) {
                    try {
                        localStorage.setItem('cached_filmes_db', JSON.stringify(rawMovies));
                    } catch (e) {}
                }`,
    `                const [fetchedList] = await Promise.all([
                    window.PKCatalog ? window.PKCatalog.fetchCatalog() : fetchMoviesFromUrl('/api/catalog?all=1'),
                    loadGenreCacheIndex()
                ]);

                const movieMap = new Map();
                function addMovieItem(m) {
                    if (!m) return;
                    const key = m.id ? String(m.id) : (m.nome ? m.nome + '_' + (m.muvi_id || '') : null);
                    if (key && !movieMap.has(key)) {
                        movieMap.set(key, m);
                    }
                }

                if (Array.isArray(fetchedList)) {
                    fetchedList.forEach(addMovieItem);
                }
                if (movieMap.size === 0 && window.PKCatalog) {
                    window.PKCatalog.getCachedDb().forEach(addMovieItem);
                }

                const rawMovies = Array.from(movieMap.values());
                if (rawMovies.length > 0 && window.PKCatalog) {
                    window.PKCatalog.saveSlimCache(rawMovies);
                }`
  );

  out = out.replace(
    `                    if (String(movie.id || '').includes('_S')) {
                        movie.nome = movie.nome.split(' - ')[0];
                        movie.isSerie = true;
                    } else {
                        movie.isSerie = normalizeString(movie.categoria) === 'series' || normalizeString(movie.categoria) === 'serie';
                    }

                    const baseId = String(movie.id || '').split('_')[0];`,
    `                    if (movie.isSerie || String(movie.id || '').includes('_S')) {
                        movie.nome = String(movie.nome || '').split(' - ')[0].trim();
                        movie.isSerie = true;
                    } else {
                        movie.isSerie = normalizeString(movie.categoria) === 'series' || normalizeString(movie.categoria) === 'serie';
                    }

                    const baseId = (window.PKCatalog && window.PKCatalog.getTmdbId(movie)) || String(movie.id || '').split('_')[0];`
  );

  out = out.replace(
    `            const rawId = item.tmdbId || (item.id ? String(item.id).split('_')[0] : null);`,
    `            const rawId = item.tmdbId || (window.PKCatalog ? window.PKCatalog.getTmdbId(item) : '') || (item.id ? String(item.id).split('_')[0] : null);`
  );

  out = out.replace(
    `        function navigateToTitlePlayer(data) {
            if (data && data.id) {
                window.location.href = \`player.html?id=\${encodeURIComponent(data.id)}\`;
            }
        }`,
    `        function navigateToTitlePlayer(data) {
            if (data && data.id) {
                const catalogItem = window.PKCatalog
                    ? (window.PKCatalog.findItemInCatalog(allMovies, data.id) || { id: data.id, isSerie: data.isTv })
                    : { id: data.id, isSerie: data.isTv };
                window.location.href = window.PKCatalog
                    ? window.PKCatalog.buildPlayerUrl(catalogItem)
                    : \`player.html?id=\${encodeURIComponent(data.id)}\`;
            }
        }`
  );

  out = out.replace(
    `        function populateHeaderNotifications(pendingRequestsCount = 0) {
            const listEl = document.getElementById('nfNotifList');
            const badgeEl = document.getElementById('nfNotifBadge');
            const catalogSource = (Array.isArray(allMovies) && allMovies.length > 0) ? allMovies : [];
            const recentItems = catalogSource.slice(0, 4);
            const totalCount = pendingRequestsCount + (recentItems.length > 0 ? Math.min(recentItems.length, 3) : 0);

            if (badgeEl) {
                if (totalCount > 0) {
                    badgeEl.textContent = totalCount > 99 ? '99+' : String(totalCount);
                    badgeEl.classList.remove('hidden');
                } else {
                    badgeEl.classList.add('hidden');
                }
            }

            if (!listEl) return;
            let html = '';
            if (pendingRequestsCount > 0) {
                html += \`
                    <a href="amigos.html" class="nf-notif-item" style="background: rgba(229,9,20,0.12); margin-bottom: 6px; width: 100%; text-decoration: none;">
                        <div class="nf-notif-thumb" style="display:flex;align-items:center;justify-content:center;background:#e50914;color:#fff;">
                            <i class="fas fa-user-plus"></i>
                        </div>
                        <div style="min-width:0; flex:1;">
                            <div style="font-size:12.5px; font-weight:700; color:#fff; display:flex; align-items:center; gap:6px;">\${pendingRequestsCount} pedido(s) de amizade</div>
                            <div style="font-size:11px; color:#b3b3b3;">Ver solicitações em Amigos</div>
                        </div>
                    </a>
                \`;
            }
            recentItems.forEach(m => {
                html += \`
                    <div class="nf-notif-item" onclick="openDetails('\${m.id}')">
                        <img class="nf-notif-thumb" src="\${m.capa}" alt="\${m.nome}" loading="lazy">
                        <div style="min-width:0; flex:1;">
                            <div style="font-size:12.5px; font-weight:700; color:#fff; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">\${m.nome}</div>
                            <div style="font-size:11px; color:#a3a3a3;">Disponível no catálogo</div>
                        </div>
                    </div>
                \`;
            });
            listEl.innerHTML = html || '<div style="color: #8c8c8c; font-size: 12px; padding: 12px 8px; text-align: center;">Nenhuma notificação no momento.</div>';
        }
        window.populateHeaderNotifications = populateHeaderNotifications;`,
    `        function populateHeaderNotifications(pendingRequestsCount = 0) {
            if (window.PKNotifications && typeof window.PKNotifications.setPendingFriendRequests === 'function') {
                window.PKNotifications.setPendingFriendRequests(Number(pendingRequestsCount) || 0);
            }
        }
        window.populateHeaderNotifications = populateHeaderNotifications;`
  );

  return out;
}

function patchPesquisarHtml(html: string): string {
  let out = applySharedReplacements(html);

  out = out.replace(
    `                let apiURL = API_FILMES;
                const repo = localStorage.getItem('gh_githubRepo');
                const path = localStorage.getItem('gh_githubPath');
                if (repo && path) {
                    apiURL = \`https://raw.githubusercontent.com/\${repo}/refs/heads/main/\${path}\`;
                }

                const movieMap = new Map();
                function addMovieItem(m) {
                    if (!m) return;
                    const key = m.id ? String(m.id) : (m.nome ? m.nome + '_' + (m.player || m.url || '') : null);
                    if (key && !movieMap.has(key)) movieMap.set(key, m);
                }

                try {
                    const cached = localStorage.getItem('cached_filmes_db');
                    if (cached) {
                        const parsed = JSON.parse(cached);
                        if (Array.isArray(parsed)) parsed.forEach(addMovieItem);
                    }
                } catch (e) {}

                const urlsToFetch = [API_FILMES];
                if (apiURL && apiURL !== API_FILMES) urlsToFetch.push(apiURL);

                const fetchedLists = await Promise.all(urlsToFetch.map(fetchMoviesFromUrl));
                fetchedLists.forEach(list => {
                    if (Array.isArray(list)) list.forEach(addMovieItem);
                });

                let rawMovies = Array.from(movieMap.values());
                if (rawMovies.length > 0) {
                    try { localStorage.setItem('cached_filmes_db', JSON.stringify(rawMovies)); } catch (e) {}
                }`,
    `                const fetchedList = window.PKCatalog
                    ? await window.PKCatalog.fetchCatalog()
                    : await fetchMoviesFromUrl('/api/catalog?all=1');

                const movieMap = new Map();
                function addMovieItem(m) {
                    if (!m) return;
                    const key = m.id ? String(m.id) : (m.nome ? m.nome + '_' + (m.muvi_id || '') : null);
                    if (key && !movieMap.has(key)) movieMap.set(key, m);
                }

                if (Array.isArray(fetchedList)) {
                    fetchedList.forEach(addMovieItem);
                }
                if (movieMap.size === 0 && window.PKCatalog) {
                    window.PKCatalog.getCachedDb().forEach(addMovieItem);
                }

                let rawMovies = Array.from(movieMap.values());
                if (rawMovies.length > 0 && window.PKCatalog) {
                    window.PKCatalog.saveSlimCache(rawMovies);
                }`
  );

  out = out.replace(
    `                const seenSeries = new Set();
                allMovies = rawMovies.map(m => {
                    const movie = { ...m };
                    if (movie.id && String(movie.id).includes('_S')) {
                        movie.nome = movie.nome.split(' - ')[0];
                        movie.isSerie = true;
                    }
                    return movie;
                }).filter(m => {`,
    `                const seenSeries = new Set();
                allMovies = rawMovies.map(m => {
                    const movie = { ...m };
                    if (movie.isSerie || (movie.id && String(movie.id).includes('_S'))) {
                        movie.nome = String(movie.nome || '').split(' - ')[0].trim();
                        movie.isSerie = true;
                    }
                    return movie;
                }).filter(m => {`
  );

  out = out.replace(
    `            if (tmdbId) {
                const idStr = String(tmdbId).split('_')[0];
                const byId = allMovies.find(m => m && m.id && String(m.id).split('_')[0] === idStr);
                if (byId) return byId;
            }`,
    `            if (tmdbId) {
                const idStr = String(tmdbId).split('_')[0];
                const byId = allMovies.find(m => m && (
                    (window.PKCatalog && window.PKCatalog.getTmdbId(m) === idStr) ||
                    (m.id && String(m.id).split('_')[0] === idStr)
                ));
                if (byId) return byId;
            }`
  );

  out = out.replace(
    `                    const baseId = String(matched.id).split('_')[0];
                    if (seenBaseIds.has(baseId)) continue;`,
    `                    const baseId = (window.PKCatalog && window.PKCatalog.getTmdbId(matched)) || String(matched.id).split('_')[0];
                    if (seenBaseIds.has(baseId)) continue;`
  );

  out = out.replace(
    `            const rawId = item.tmdbId || (item.id ? String(item.id).split('_')[0] : null);`,
    `            const rawId = item.tmdbId || (window.PKCatalog ? window.PKCatalog.getTmdbId(item) : '') || (item.id ? String(item.id).split('_')[0] : null);`
  );

  out = out.replace(
    `if (playBtn) playBtn.onclick = (e) => { e.stopPropagation(); window.location.href = \`player.html?id=\${encodeURIComponent(data.id)}\`; };`,
    `if (playBtn) playBtn.onclick = (e) => {
                e.stopPropagation();
                const catItem = window.PKCatalog
                    ? (window.PKCatalog.findItemInCatalog(allMovies, data.id) || { id: data.id, isSerie: data.isTv })
                    : { id: data.id, isSerie: data.isTv };
                window.location.href = window.PKCatalog
                    ? window.PKCatalog.buildPlayerUrl(catItem)
                    : \`player.html?id=\${encodeURIComponent(data.id)}\`;
            };`
  );

  out = out.replace(
    `        function populateHeaderNotifications() {
            const listEl = document.getElementById('nfNotifList');
            const badgeEl = document.getElementById('nfNotifBadge');
            const recentItems = (Array.isArray(allMovies) && allMovies.length > 0) ? allMovies.slice(0, 4) : [];
            const totalCount = recentItems.length > 0 ? Math.min(recentItems.length, 3) : 0;

            if (badgeEl) {
                if (totalCount > 0) {
                    badgeEl.textContent = String(totalCount);
                    badgeEl.classList.remove('hidden');
                } else {
                    badgeEl.classList.add('hidden');
                }
            }

            if (!listEl) return;
            let html = '';
            recentItems.forEach(m => {
                html += \`
                    <div class="nf-notif-item" onclick="openDetails('\${m.id}')">
                        <img class="nf-notif-thumb" src="\${m.capa}" alt="\${m.nome}" loading="lazy">
                        <div style="min-width:0; flex:1;">
                            <div style="font-size:12.5px; font-weight:700; color:#fff; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">\${m.nome}</div>
                            <div style="font-size:11px; color:#a3a3a3;">Disponível no catálogo</div>
                        </div>
                    </div>
                \`;
            });
            listEl.innerHTML = html || '<div style="color: #8c8c8c; font-size: 12px; padding: 12px 8px; text-align: center;">Nenhuma novidade no momento.</div>';
        }`,
    `        function populateHeaderNotifications() {
            if (window.PKNotifications && typeof window.PKNotifications.refresh === 'function') {
                window.PKNotifications.refresh({ force: false });
            }
        }`
  );

  return out;
}

function patchDetalhesHtml(html: string): string {
  let out = applySharedReplacements(html);

  out = out.replace(
    `                const selected = JSON.parse(localStorage.getItem('selectedMovie'));
                if (!selected) { window.location.href = 'index.html'; return; }

                let apiURL = API_FILMES;
                const repo = localStorage.getItem('gh_githubRepo');
                const path = localStorage.getItem('gh_githubPath');
                if (repo && path) {
                    apiURL = \`https://raw.githubusercontent.com/\${repo}/refs/heads/main/\${path}\`;
                }

                const movieMap = new Map();
                function addMovieItem(m) {
                    if (!m) return;
                    const key = m.id ? String(m.id) : (m.nome ? m.nome + '_' + (m.player || m.url || '') : null);
                    if (key && !movieMap.has(key)) {
                        movieMap.set(key, m);
                    }
                }

                // 1. Carregar do cache local primeiro
                try {
                    const cached = localStorage.getItem('cached_filmes_db');
                    if (cached) {
                        const parsed = JSON.parse(cached);
                        if (Array.isArray(parsed)) parsed.forEach(addMovieItem);
                    }
                    if (repo) {
                        const ghCached = localStorage.getItem('cached_githubData_' + repo);
                        if (ghCached) {
                            const parsed = JSON.parse(ghCached);
                            if (Array.isArray(parsed)) parsed.forEach(addMovieItem);
                        }
                    }
                } catch(e) {}

                // 2. Carregar de API_FILMES e apiURL em paralelo
                const urlsToFetch = [API_FILMES];
                if (apiURL && apiURL !== API_FILMES) {
                    urlsToFetch.push(apiURL);
                }

                const fetchedLists = await Promise.all(urlsToFetch.map(fetchMoviesFromUrl));
                fetchedLists.forEach(list => {
                    if (Array.isArray(list)) list.forEach(addMovieItem);
                });

                allMovies = Array.from(movieMap.values());

                if (allMovies.length > 0) {
                    try {
                        localStorage.setItem('cached_filmes_db', JSON.stringify(allMovies));
                    } catch(e) {}
                }

                // Corrigir mojibake de todos os itens da base de dados logo de início
                allMovies.forEach(m => {
                    m.nome = fixMojibake(m.nome);
                    m.categoria = fixMojibake(m.categoria);
                });

                window.allMovies = allMovies;
                populateHeaderNotifications();

                const target = allMovies.find(m => String(m.id) === String(selected.id)) || allMovies.find(m => String(m.id).startsWith(String(selected.id) + '_'));
                if (!target) return;

                currentPlayerTarget = target;
                window.currentPlayerTarget = target;

                const baseId = target.id.split('_')[0];
                isSerie = target.id.includes('_S');
                window.isSerie = isSerie;

                if (isSerie) {
                    episodesOfThisSerie = allMovies.filter(m => m.id.startsWith(baseId));
                    document.getElementById('tabPrimary').innerText = 'Episódios';
                    document.getElementById('tabSecondary').innerText = 'Similares';
                    document.getElementById('serieContent').style.display = 'block';
                    document.getElementById('mainActionButtons').style.display = 'none';
                } else {
                    document.getElementById('tabPrimary').innerText = 'Detalhes';
                    document.getElementById('tabSecondary').innerText = 'Similares';
                    document.getElementById('movieContent').style.display = 'block';
                }

                await loadTMDBData(baseId);
                loadSimilares(target.categoria);
                if (isSerie) {
                    renderSeasons();
                } else {
                    showMovieProgress(target);
                }`,
    `                let selected = null;
                try { selected = JSON.parse(localStorage.getItem('selectedMovie') || 'null'); } catch(e) {}
                const qpId = new URLSearchParams(window.location.search).get('id');
                if ((!selected || !selected.id) && qpId) {
                    selected = { id: qpId };
                }
                if (!selected || !selected.id) { window.location.href = 'index.html'; return; }

                const fetchedList = window.PKCatalog
                    ? await window.PKCatalog.fetchCatalog()
                    : await fetchMoviesFromUrl('/api/catalog?all=1');

                const movieMap = new Map();
                function addMovieItem(m) {
                    if (!m) return;
                    const key = m.id ? String(m.id) : (m.nome ? m.nome + '_' + (m.muvi_id || '') : null);
                    if (key && !movieMap.has(key)) {
                        movieMap.set(key, m);
                    }
                }

                if (Array.isArray(fetchedList)) {
                    fetchedList.forEach(addMovieItem);
                }
                if (movieMap.size === 0 && window.PKCatalog) {
                    window.PKCatalog.getCachedDb().forEach(addMovieItem);
                }

                allMovies = Array.from(movieMap.values());

                if (allMovies.length > 0 && window.PKCatalog) {
                    window.PKCatalog.saveSlimCache(allMovies);
                }

                allMovies.forEach(m => {
                    m.nome = fixMojibake(m.nome);
                    m.categoria = fixMojibake(m.categoria);
                });

                window.allMovies = allMovies;
                populateHeaderNotifications();

                let target = window.PKCatalog
                    ? window.PKCatalog.findItemInCatalog(allMovies, selected.id)
                    : (allMovies.find(m => String(m.id) === String(selected.id)) || allMovies.find(m => String(m.id).startsWith(String(selected.id) + '_')));

                if (!target && window.PKCatalog) {
                    target = await window.PKCatalog.fetchItemById(selected.id);
                }
                if (!target) { window.location.href = 'catalogo.html'; return; }

                currentPlayerTarget = target;
                window.currentPlayerTarget = target;

                const tmdbId = window.PKCatalog
                    ? (window.PKCatalog.getTmdbId(target) || String(target.id || '').split('_')[0])
                    : String(target.id || '').split('_')[0];
                isSerie = Boolean(target.isSerie || String(target.id || '').includes('_S'));
                window.isSerie = isSerie;

                if (isSerie) {
                    const epRes = window.PKCatalog
                        ? await window.PKCatalog.fetchSeriesEpisodes(target)
                        : { episodes: [] };
                    episodesOfThisSerie = Array.isArray(epRes && epRes.episodes) ? epRes.episodes : [];
                    if (episodesOfThisSerie.length > 0 && !currentPlayerTarget.episode_id) {
                        currentPlayerTarget = episodesOfThisSerie[0];
                        window.currentPlayerTarget = currentPlayerTarget;
                    }
                    document.getElementById('tabPrimary').innerText = 'Episódios';
                    document.getElementById('tabSecondary').innerText = 'Similares';
                    document.getElementById('serieContent').style.display = 'block';
                    document.getElementById('mainActionButtons').style.display = 'none';
                } else {
                    document.getElementById('tabPrimary').innerText = 'Detalhes';
                    document.getElementById('tabSecondary').innerText = 'Similares';
                    document.getElementById('movieContent').style.display = 'block';
                }

                await loadTMDBData(tmdbId);
                loadSimilares(target.categoria);
                if (isSerie) {
                    renderSeasons();
                } else {
                    showMovieProgress(target);
                }`
  );

  out = out.replace(
    `        async function loadTMDBData(id) {
            try {
                let res = await fetch(\`\${TMDB_BASE_URL}/\${isSerie ? 'tv' : 'movie'}/\${id}?api_key=\${TMDB_API_KEY}&language=pt-BR&append_to_response=credits,videos&include_video_language=pt,pt-BR,en,null\`);
                if (!res.ok && isSerie) res = await fetch(\`\${TMDB_BASE_URL}/movie/\${id}?api_key=\${TMDB_API_KEY}&language=pt-BR&append_to_response=credits,videos&include_video_language=pt,pt-BR,en,null\`);
                
                const data = await res.json();
                currentTMDBData = data;

                // Fetch the logo in real-time
                const mediaType = isSerie ? 'tv' : 'movie';
                const logoUrl = await getTMDBLogo(id, mediaType);
                data.logoUrl = logoUrl;

                updateUI(data);
            } catch (e) { console.error(e); }
        }`,
    `        async function loadTMDBData(id) {
            try {
                const targetObj = currentPlayerTarget || { id, isSerie };
                let data = null;
                if (window.PKCatalog && typeof window.PKCatalog.fetchTmdbDetails === 'function') {
                    data = await window.PKCatalog.fetchTmdbDetails(targetObj, {
                        apiKey: TMDB_API_KEY,
                        baseUrl: TMDB_BASE_URL,
                        append: 'credits,videos',
                        includeVodInfo: !isSerie
                    });
                } else if (/^\\d+$/.test(String(id || ''))) {
                    let res = await fetch(\`\${TMDB_BASE_URL}/\${isSerie ? 'tv' : 'movie'}/\${id}?api_key=\${TMDB_API_KEY}&language=pt-BR&append_to_response=credits,videos&include_video_language=pt,pt-BR,en,null\`);
                    if (!res.ok && isSerie) res = await fetch(\`\${TMDB_BASE_URL}/movie/\${id}?api_key=\${TMDB_API_KEY}&language=pt-BR&append_to_response=credits,videos&include_video_language=pt,pt-BR,en,null\`);
                    data = await res.json();
                }
                if (!data) return;
                currentTMDBData = data;

                const resolvedTmdbId = (window.PKCatalog && window.PKCatalog.getTmdbId(targetObj)) || (/^\\d+$/.test(String(data.id || '')) ? String(data.id) : id);
                const mediaType = isSerie ? 'tv' : 'movie';
                const logoUrl = /^\\d+$/.test(String(resolvedTmdbId || '')) ? await getTMDBLogo(resolvedTmdbId, mediaType) : null;
                data.logoUrl = logoUrl;

                updateUI(data);
            } catch (e) { console.error(e); }
        }`
  );

  out = out.replace(
    `        function renderSeasons() {
            const selector = document.getElementById('seasonSelector');
            selector.innerHTML = '';
            const seasons = [...new Set(episodesOfThisSerie.map(ep => {
                const match = ep.id.match(/_S(\\d+)E/);
                return match ? parseInt(match[1]) : 1;
            }))].sort((a,b) => a-b);

            seasons.forEach(s => {
                const btn = document.createElement('button');
                btn.className = \`season-btn \${s === selectedSeason ? 'active' : ''}\`;
                btn.innerText = \`Temporada \${s}\`;
                btn.onclick = () => { selectedSeason = s; renderSeasons(); renderEpisodes(); };
                selector.appendChild(btn);
            });
            renderEpisodes();
        }

        async function renderEpisodes() {
            const grid = document.getElementById('episodesGrid');
            grid.innerHTML = '<p style="text-align:center; padding:20px; color:#666;">Buscando episódios...</p>';
            
            const filtered = episodesOfThisSerie.filter(ep => {
                const match = ep.id.match(/_S(\\d+)E/);
                return match ? parseInt(match[1]) === selectedSeason : selectedSeason === 1;
            });

            // Ordena os episódios pelo número para garantir que fiquem na ordem correta (1, 2, 3...)
            filtered.sort((a, b) => {
                const aNum = a.id.match(/E(\\d+)/) ? parseInt(a.id.match(/E(\\d+)/)[1]) : 1;
                const bNum = b.id.match(/E(\\d+)/) ? parseInt(b.id.match(/E(\\d+)/)[1]) : 1;
                return aNum - bNum;
            });

            // Busca detalhes da temporada no TMDB para pegar capas reais e sinopses
            let tmdbSeason = null;
            try {
                const res = await fetch(\`\${TMDB_BASE_URL}/tv/\${currentTMDBData.id}/season/\${selectedSeason}?api_key=\${TMDB_API_KEY}&language=pt-BR\`);
                if (res.ok) tmdbSeason = await res.json();
            } catch(e) {}

            grid.innerHTML = '';
            filtered.forEach(ep => {
                const epNum = ep.id.match(/E(\\d+)/) ? parseInt(ep.id.match(/E(\\d+)/)[1]) : 1;`,
    `        function renderSeasons() {
            const selector = document.getElementById('seasonSelector');
            selector.innerHTML = '';
            const seasons = [...new Set(episodesOfThisSerie.map(ep => {
                if (Number(ep.season_num) > 0) return Number(ep.season_num);
                const match = String(ep.id || '').match(/_S(\\d+)E/i);
                return match ? parseInt(match[1], 10) : 1;
            }))].sort((a,b) => a-b);

            if (seasons.length > 0 && !seasons.includes(selectedSeason)) {
                selectedSeason = seasons[0];
            }

            seasons.forEach(s => {
                const btn = document.createElement('button');
                btn.className = \`season-btn \${s === selectedSeason ? 'active' : ''}\`;
                btn.innerText = \`Temporada \${s}\`;
                btn.onclick = () => { selectedSeason = s; renderSeasons(); renderEpisodes(); };
                selector.appendChild(btn);
            });
            renderEpisodes();
        }

        async function renderEpisodes() {
            const grid = document.getElementById('episodesGrid');
            grid.innerHTML = '<p style="text-align:center; padding:20px; color:#666;">Buscando episódios...</p>';
            
            const filtered = episodesOfThisSerie.filter(ep => {
                if (Number(ep.season_num) > 0) return Number(ep.season_num) === selectedSeason;
                const match = String(ep.id || '').match(/_S(\\d+)E/i);
                return match ? parseInt(match[1], 10) === selectedSeason : selectedSeason === 1;
            });

            filtered.sort((a, b) => {
                const aNum = Number(a.episode_num) || (String(a.id || '').match(/E(\\d+)/i) ? parseInt(String(a.id).match(/E(\\d+)/i)[1], 10) : 1);
                const bNum = Number(b.episode_num) || (String(b.id || '').match(/E(\\d+)/i) ? parseInt(String(b.id).match(/E(\\d+)/i)[1], 10) : 1);
                return aNum - bNum;
            });

            let tmdbSeason = null;
            if (currentTMDBData && /^\\d+$/.test(String(currentTMDBData.id || ''))) {
                try {
                    const res = await fetch(\`\${TMDB_BASE_URL}/tv/\${currentTMDBData.id}/season/\${selectedSeason}?api_key=\${TMDB_API_KEY}&language=pt-BR\`);
                    if (res.ok) tmdbSeason = await res.json();
                } catch(e) {}
            }

            grid.innerHTML = '';
            if (filtered.length === 0) {
                grid.innerHTML = '<p style="text-align:center; padding:20px; color:#888;">Nenhum episódio disponível para esta temporada.</p>';
                return;
            }
            filtered.forEach(ep => {
                const epNum = Number(ep.episode_num) || (String(ep.id || '').match(/E(\\d+)/i) ? parseInt(String(ep.id).match(/E(\\d+)/i)[1], 10) : 1);`
  );

  out = out.replace(
    `.filter(m => m.categoria === categoria && !m.id.includes('_S'))`,
    `.filter(m => m.categoria === categoria && !m.isSerie && !String(m.id || '').includes('_S'))`
  );

  out = out.replace(
    `        function goToPlayer(type) {
            if (!currentPlayerTarget) return;
            localStorage.setItem('playingNow', JSON.stringify(currentPlayerTarget));
            if (type === 'interno') {
                window.location.href = \`player.html?id=\${currentPlayerTarget.id}\`;
            } else {
                const id = currentPlayerTarget.id;
                const repo = localStorage.getItem('gh_githubRepo') || 'WaveLy2308/api_pobreflix_filmes';
                window.location.href = \`https://raw.githubusercontent.com/\${repo}/refs/heads/main/\${id}.json\`;
            }
        }`,
    `        function goToPlayer(_type) {
            if (!currentPlayerTarget) return;
            localStorage.setItem('playingNow', JSON.stringify(currentPlayerTarget));
            const targetUrl = window.PKCatalog
                ? window.PKCatalog.buildPlayerUrl(currentPlayerTarget)
                : \`player.html?id=\${encodeURIComponent(currentPlayerTarget.id)}\`;
            window.location.href = targetUrl;
        }`
  );

  out = out.replace(
    `        function populateHeaderNotifications() {
            const listEl = document.getElementById('nfNotifList');
            const badgeEl = document.getElementById('nfNotifBadge');
            const seen = new Set();
            const catalogSource = (Array.isArray(allMovies) ? allMovies : []).filter(m => {
                if (!m || !m.id) return false;
                if (m.id.includes('_S')) {
                    const baseName = (m.nome || '').split(' - ')[0];
                    if (seen.has(baseName)) return false;
                    seen.add(baseName);
                }
                return true;
            });
            const recentItems = catalogSource.slice(0, 4);
            const totalCount = recentItems.length > 0 ? Math.min(recentItems.length, 3) : 0;

            if (badgeEl) {
                if (totalCount > 0) {
                    badgeEl.textContent = String(totalCount);
                    badgeEl.classList.remove('hidden');
                } else {
                    badgeEl.classList.add('hidden');
                }
            }

            if (!listEl) return;
            let html = '';
            recentItems.forEach(m => {
                html += \`
                    <div class="nf-notif-item" onclick="localStorage.setItem('selectedMovie', JSON.stringify({id:'\${String(m.id).replace(/'/g, "\\\\'")}'})); window.location.href='detalhes.html?id=\${encodeURIComponent(m.id)}';">
                        <img class="nf-notif-thumb" src="\${m.capa}" alt="\${m.nome}" loading="lazy">
                        <div style="min-width:0; flex:1;">
                            <div style="font-size:12.5px; font-weight:700; color:#fff; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">\${m.nome}</div>
                            <div style="font-size:11px; color:#a3a3a3;">Novidade no catálogo</div>
                        </div>
                    </div>
                \`;
            });
            listEl.innerHTML = html || '<div style="color: #8c8c8c; font-size: 12px; padding: 12px 8px; text-align: center;">Nenhuma notificação no momento.</div>';
        }`,
    `        function populateHeaderNotifications() {
            if (window.PKNotifications && typeof window.PKNotifications.refresh === 'function') {
                window.PKNotifications.refresh({ force: false });
            }
        }`
  );

  return out;
}

function patchPlayerHtml(html: string): string {
  // Runs BEFORE pkPlayerMp4FixPlugin! Preserve "// 2. Carregar de API_FILMES e apiURL em paralelo" and core loadMovie/cloneNode anchors.
  let out = applySharedReplacements(html);

  out = out.replace(
    `                let apiURL = API_FILMES;
                const repo = localStorage.getItem('gh_githubRepo');
                const path = localStorage.getItem('gh_githubPath');
                if (repo && path) {
                    apiURL = \`https://raw.githubusercontent.com/\${repo}/refs/heads/main/\${path}\`;
                }

                const movieMap = new Map();
                function addMovieItem(m) {
                    if (!m) return;
                    const key = m.id ? String(m.id) : (m.nome ? m.nome + '_' + (m.player || m.url || '') : null);
                    if (key && !movieMap.has(key)) {
                        movieMap.set(key, m);
                    }
                }

                // 1. Carregar do cache local primeiro
                try {
                    const cached = localStorage.getItem('cached_filmes_db');
                    if (cached) {
                        const parsed = JSON.parse(cached);
                        if (Array.isArray(parsed)) parsed.forEach(addMovieItem);
                    }
                    if (repo) {
                        const ghCached = localStorage.getItem('cached_githubData_' + repo);
                        if (ghCached) {
                            const parsed = JSON.parse(ghCached);
                            if (Array.isArray(parsed)) parsed.forEach(addMovieItem);
                        }
                    }
                } catch(e) {}`,
    `                let apiURL = API_FILMES;

                const movieMap = new Map();
                function addMovieItem(m) {
                    if (!m) return;
                    const key = m.id ? String(m.id) : (m.nome ? m.nome + '_' + (m.muvi_id || m.episode_id || '') : null);
                    if (key && !movieMap.has(key)) {
                        movieMap.set(key, m);
                    }
                }

                // 1. Carregar do cache local seguro primeiro
                try {
                    if (window.PKCatalog) {
                        window.PKCatalog.getCachedDb().forEach(addMovieItem);
                    }
                } catch(e) {}`
  );

  out = out.replace(
    `            const baseId = String(item.id).split('_')[0];
            const isTv = String(item.id).includes('_S');`,
    `            const baseId = (window.PKCatalog && window.PKCatalog.getTmdbId(item)) || String(item.id).split('_')[0];
            const isTv = Boolean(item.isSerie || String(item.id).includes('_S'));`
  );

  out = out.replace(
    `            const baseId = currentMovie.id.split('_')[0];
            const episodes = allMovies.filter(m => m.id.startsWith(baseId));
            
            // Group by season for dropdown
            const seasonsMap = {};
            episodes.forEach(ep => {
                const sMatch = ep.id.match(/_S(\\d+)E/);
                const sNum = sMatch ? parseInt(sMatch[1]) : 1;
                if (!seasonsMap[sNum]) seasonsMap[sNum] = [];
                seasonsMap[sNum].push(ep);
            });`,
    `            const curSeriesId = String(currentMovie.series_id || '').trim();
            const curTmdbId = (window.PKCatalog && window.PKCatalog.getTmdbId(currentMovie)) || String(currentMovie.id || '').split('_')[0];
            let episodes = (Array.isArray(window.__pkSeriesEpisodes) && window.__pkSeriesEpisodes.length > 0)
                ? window.__pkSeriesEpisodes
                : allMovies.filter(m => m && m.isEpisode && (
                    (curSeriesId && String(m.series_id || '') === curSeriesId) ||
                    (curTmdbId && String(m.tmdb_id || m.id || '').split('_')[0] === curTmdbId)
                ));

            if (episodes.length === 0 && window.PKCatalog && !window.__pkFetchingSeriesEps) {
                window.__pkFetchingSeriesEps = true;
                window.PKCatalog.fetchSeriesEpisodes(currentMovie).then((epRes) => {
                    window.__pkFetchingSeriesEps = false;
                    if (epRes && Array.isArray(epRes.episodes) && epRes.episodes.length > 0) {
                        window.__pkSeriesEpisodes = epRes.episodes;
                        renderEpisodes();
                    }
                }).catch(() => { window.__pkFetchingSeriesEps = false; });
            }

            // Group by season for dropdown
            const seasonsMap = {};
            episodes.forEach(ep => {
                const sMatch = String(ep.id || '').match(/_S(\\d+)E/i);
                const sNum = Number(ep.season_num) || (sMatch ? parseInt(sMatch[1], 10) : 1);
                if (!seasonsMap[sNum]) seasonsMap[sNum] = [];
                seasonsMap[sNum].push(ep);
            });`
  );

  out = out.replace(
    `            let recommendations = allMovies.filter(m => !m.id.includes('_') && m.id !== currentMovie.id);`,
    `            let recommendations = allMovies.filter(m => !m.isSerie && !String(m.id || '').includes('_S') && m.id !== currentMovie.id);`
  );

  out = out.replace(
    `            card.onclick = () => {
                localStorage.setItem('playingNow', JSON.stringify(item));
                window.location.href = \`player.html?id=\${item.id}\`;
            };`,
    `            card.onclick = () => {
                localStorage.setItem('playingNow', JSON.stringify(item));
                window.location.href = window.PKCatalog
                    ? window.PKCatalog.buildPlayerUrl(item)
                    : \`player.html?id=\${encodeURIComponent(item.id)}\`;
            };`
  );

  out = out.replace(
    `            const label = item.id && item.id.includes('_') ? \`Episódio \${item.id.match(/E(\\d+)/)?.[1] || ''}\` : (item.categoria || 'Filme');`,
    `            const label = (item.episode_num || (item.id && String(item.id).includes('_S'))) ? \`Episódio \${item.episode_num || String(item.id).match(/E(\\d+)/i)?.[1] || ''}\` : (item.categoria || 'Filme');`
  );

  out = out.replace(
    `        function getNextEpisode() {
            if (!currentMovie || !currentMovie.id.includes('_S')) return null;
            const baseId = currentMovie.id.split('_')[0];
            const episodes = allMovies.filter(m => m.id.startsWith(baseId));
            
            // Current ep info
            const sMatch = currentMovie.id.match(/_S(\\d+)E(\\d+)/);
            if (!sMatch) return null;
            const sNum = parseInt(sMatch[1]);
            const eNum = parseInt(sMatch[2]);

            // Try find next in same season
            let next = episodes.find(ep => ep.id === \`\${baseId}_S\${sNum}E\${eNum + 1}\`);
            
            // If not found, try season 1 ep 1 of next season? 
            // Simplified: only next ep in same season for now to avoid complexity or find first ep of next season
            if (!next) {
                next = episodes.find(ep => ep.id === \`\${baseId}_S\${sNum + 1}E1\`);
            }
            return next;
        }

        function skipNext() {
            const next = getNextEpisode();
            if (next) {
                localStorage.setItem('playingNow', JSON.stringify(next));
                window.location.href = \`player.html?id=\${next.id}\`;
            } else {
                showToast("Fim da série!");
            }
        }`,
    `        function getNextEpisode() {
            if (!currentMovie || (!currentMovie.isSerie && !String(currentMovie.id || '').includes('_S'))) return null;
            const episodes = Array.isArray(window.__pkSeriesEpisodes) && window.__pkSeriesEpisodes.length > 0
                ? window.__pkSeriesEpisodes
                : [];
            if (episodes.length === 0) return null;

            const sMatch = String(currentMovie.id || '').match(/_S(\\d+)E(\\d+)/i);
            const sNum = Number(currentMovie.season_num) || (sMatch ? parseInt(sMatch[1], 10) : 1);
            const eNum = Number(currentMovie.episode_num) || (sMatch ? parseInt(sMatch[2], 10) : 1);

            const getNums = (ep) => {
                const m = String(ep.id || '').match(/_S(\\d+)E(\\d+)/i);
                return {
                    s: Number(ep.season_num) || (m ? parseInt(m[1], 10) : 1),
                    e: Number(ep.episode_num) || (m ? parseInt(m[2], 10) : 1)
                };
            };

            let next = episodes.find(ep => {
                const n = getNums(ep);
                return n.s === sNum && n.e === eNum + 1;
            });
            if (!next) {
                next = episodes.find(ep => {
                    const n = getNums(ep);
                    return n.s === sNum + 1 && n.e === 1;
                });
            }
            return next || null;
        }

        function skipNext() {
            const next = getNextEpisode();
            if (next) {
                localStorage.setItem('playingNow', JSON.stringify(next));
                window.location.href = window.PKCatalog
                    ? window.PKCatalog.buildPlayerUrl(next)
                    : \`player.html?id=\${encodeURIComponent(next.id)}\`;
            } else {
                showToast("Fim da série!");
            }
        }`
  );

  return out;
}

function patchAdminHtml(html: string): string {
  let out = applySharedReplacements(html);
  out = out.replace(
    `        function initAdminGithubConfig() {
            const savedToken = normalizeGithubToken(localStorage.getItem('gh_githubToken') || '');
            const savedRepo = cleanRepoStr(localStorage.getItem('gh_githubRepo') || '');
            const savedPath = (localStorage.getItem('gh_githubPath') || 'filmes.json').trim() || 'filmes.json';

            const tokenEl = document.getElementById('githubToken');
            const repoEl = document.getElementById('githubRepo');
            const pathEl = document.getElementById('githubPath');

            if (tokenEl && savedToken && !tokenEl.value) tokenEl.value = savedToken;
            if (repoEl && savedRepo && !repoEl.value) repoEl.value = savedRepo;
            if (pathEl && savedPath && !pathEl.value) pathEl.value = savedPath;

            if (savedToken && savedRepo) {
                setGithubConfigStatus('loading', 'Verificando...');
                loadGithubData();
            } else {
                setGithubConfigStatus('idle', 'Não configurado');
            }
        }`,
    `        function initAdminGithubConfig() {
            setGithubConfigStatus('idle', 'Fonte ativa: API RedeMuvi');
        }`
  );
  return out;
}

function patchPerfilHtml(html: string): string {
  return applySharedReplacements(html);
}

function patchStaticBellBadge(html: string): string {
  return applySharedReplacements(html).replace(
    `<span id="notifBadge" class="nf-notif-badge-dot"></span>`,
    `<span id="notifBadge" class="nf-notif-badge-dot hidden"></span>`
  );
}

export function pkCatalogBridgePlugin() {
  return {
    name: 'pk-catalog-bridge',
    transformIndexHtml: {
      order: 'pre' as const,
      handler(html: string, ctx: { filename?: string; path?: string }) {
        const rawBase = path.basename(ctx?.filename || ctx?.path || '');
        const pageName = (rawBase && rawBase !== '/' ? rawBase : 'index.html').toLowerCase();

        if (pageName === 'index.html') return patchIndexHtml(html);
        if (pageName === 'infantil.html') return patchInfantilHtml(html);
        if (pageName === 'catalogo.html') return patchCatalogoHtml(html);
        if (pageName === 'pesquisar.html') return patchPesquisarHtml(html);
        if (pageName === 'detalhes.html') return patchDetalhesHtml(html);
        if (pageName === 'perfil.html') return patchPerfilHtml(html);
        if (pageName === 'amigos.html' || pageName === 'pkparty.html') return patchStaticBellBadge(html);
        if (pageName === 'player.html') return patchPlayerHtml(html);
        if (pageName === 'admin.html') return patchAdminHtml(html);
        return applySharedReplacements(html);
      },
    },
  };
}

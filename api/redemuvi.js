const MUVI_BASE_URL = String(process.env.MUVI_BASE_URL || "https://api.redemuvi.lat").replace(/\/+$/, "");
const MUVI_USER = String(process.env.MUVI_USERNAME || "filmesbr").trim();
const MUVI_PASS = String(process.env.MUVI_PASSWORD || "y8Ckdz6Dw6").trim();
const ALLOWED_EXTS = new Set(["mp4", "mkv", "m3u8", "ts"]);
const ADULT_CAT_RE = /\b(?:adulto?s?|xxx|18\+|porn[oô]?|er[oó]tic[oa]?s?|sexo)\b/i;
const NUMERIC_RE = /^\d{1,12}$/;
const CACHE_TTL_MS = 20 * 60 * 1000;
const EPISODES_CACHE_TTL_MS = 20 * 60 * 1000;
const PLAY_CACHE_TTL_MS = 20 * 60 * 1000;

const MUVI_HEADERS = {
  Accept: "application/json, text/plain, */*",
  "Accept-Language": "pt-BR,pt;q=0.9,en;q=0.8",
  "Cache-Control": "no-cache",
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
};

let cachedCatalog = null;
let cacheExpiresAt = 0;
let inFlightPromise = null;
const episodesCache = new Map();
const vodInfoCache = new Map();
const playLinksCache = new Map();

function sanitizeHttpUrl(raw, fallback = "") {
  const s = String(raw ?? "").trim();
  if (!s) return fallback;
  try {
    const u = new URL(s);
    if (u.protocol === "https:" || u.protocol === "http:") return u.href;
  } catch {}
  return fallback;
}

function cleanExt(raw) {
  const ext = String(raw ?? "mp4").trim().toLowerCase().replace(/^\./, "");
  return ALLOWED_EXTS.has(ext) ? ext : "mp4";
}

function cleanTitle(raw) {
  return String(raw ?? "").replace(/\uFEFF/g, "").replace(/\s+/g, " ").trim();
}

function parseTs(val) {
  if (typeof val === "number" && Number.isFinite(val)) return val;
  const str = String(val ?? "").trim();
  if (!str) return 0;
  if (/^\d+$/.test(str)) return Number(str);
  const parsed = Date.parse(str);
  return Number.isFinite(parsed) ? Math.floor(parsed / 1000) : 0;
}

function setBounded(map, key, val, maxSize = 400) {
  if (map.has(key)) map.delete(key);
  map.set(key, val);
  while (map.size > maxSize) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

async function fetchMuviJson(url, timeoutMs = 15000) {
  const res = await fetch(url, {
    headers: MUVI_HEADERS,
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const txt = (await res.text()).replace(/^\uFEFF/, "").trim();
  if (!txt) throw new Error("empty_response");
  return JSON.parse(txt);
}

async function loadLiveCatalog() {
  if (cachedCatalog && Date.now() < cacheExpiresAt) {
    return cachedCatalog;
  }
  if (inFlightPromise) return inFlightPromise;

  inFlightPromise = (async () => {
    const u = encodeURIComponent(MUVI_USER);
    const p = encodeURIComponent(MUVI_PASS);

    const [vodCatsR, seriesCatsR, vodStreamsR, seriesListR, movieTmdbR, seriesTmdbR] =
      await Promise.allSettled([
        fetchMuviJson(`${MUVI_BASE_URL}/player_api.php?username=${u}&password=${p}&action=get_vod_categories`, 10000),
        fetchMuviJson(`${MUVI_BASE_URL}/player_api.php?username=${u}&password=${p}&action=get_series_categories`, 10000),
        fetchMuviJson(`${MUVI_BASE_URL}/player_api.php?username=${u}&password=${p}&action=get_vod_streams`, 16000),
        fetchMuviJson(`${MUVI_BASE_URL}/player_api.php?username=${u}&password=${p}&action=get_series`, 16000),
        fetchMuviJson(`${MUVI_BASE_URL}/api/catalog/tmdb-ids?username=${u}&password=${p}&type=movies`, 16000),
        fetchMuviJson(`${MUVI_BASE_URL}/api/catalog/tmdb-ids?username=${u}&password=${p}&type=series`, 14000)
      ]);

    const vodCats = vodCatsR.status === "fulfilled" && Array.isArray(vodCatsR.value) ? vodCatsR.value : [];
    const seriesCats = seriesCatsR.status === "fulfilled" && Array.isArray(seriesCatsR.value) ? seriesCatsR.value : [];
    const vodStreams = vodStreamsR.status === "fulfilled" && Array.isArray(vodStreamsR.value) ? vodStreamsR.value : [];
    const seriesList = seriesListR.status === "fulfilled" && Array.isArray(seriesListR.value) ? seriesListR.value : [];
    const movieTmdbRaw = movieTmdbR.status === "fulfilled" ? movieTmdbR.value : null;
    const seriesTmdbRaw = seriesTmdbR.status === "fulfilled" ? seriesTmdbR.value : null;

    const movieTmdbArr = Array.isArray(movieTmdbRaw)
      ? movieTmdbRaw
      : Array.isArray(movieTmdbRaw?.movies)
        ? movieTmdbRaw.movies
        : [];
    const seriesTmdbArr = Array.isArray(seriesTmdbRaw)
      ? seriesTmdbRaw
      : Array.isArray(seriesTmdbRaw?.series)
        ? seriesTmdbRaw.series
        : [];

    if (vodStreams.length === 0 && seriesList.length === 0) {
      throw new Error("Catálogo RedeMuvi indisponível no momento.");
    }

    const vodCatMap = new Map();
    for (const c of vodCats) {
      if (c && c.category_id != null) {
        vodCatMap.set(String(c.category_id), cleanTitle(c.category_name) || "Filmes");
      }
    }
    const seriesCatMap = new Map();
    for (const c of seriesCats) {
      if (c && c.category_id != null) {
        seriesCatMap.set(String(c.category_id), cleanTitle(c.category_name) || "Séries");
      }
    }

    const movieTmdbMap = new Map();
    for (const entry of movieTmdbArr) {
      if (!entry || entry.id == null) continue;
      const tid = entry.tmdb_id != null ? String(entry.tmdb_id).trim() : "";
      movieTmdbMap.set(String(entry.id), {
        tmdb_id: NUMERIC_RE.test(tid) ? tid : "",
        is_legendado: Boolean(Number(entry.is_legendado)),
        added_at: parseTs(entry.added_at)
      });
    }

    const seriesTmdbMap = new Map();
    for (const entry of seriesTmdbArr) {
      if (!entry || entry.id == null) continue;
      const tid = entry.tmdb_id != null ? String(entry.tmdb_id).trim() : "";
      seriesTmdbMap.set(String(entry.id), {
        tmdb_id: NUMERIC_RE.test(tid) ? tid : "",
        added_at: parseTs(entry.added_at)
      });
    }

    const usedIds = new Set();
    const items = [];

    for (const m of vodStreams) {
      if (!m || m.stream_id == null || Number(m.is_adult) === 1) continue;
      const cat = vodCatMap.get(String(m.category_id ?? "")) || "Filmes";
      if (ADULT_CAT_RE.test(cat)) continue;

      const muviId = String(m.stream_id).trim();
      const meta = movieTmdbMap.get(muviId);
      const tmdbId = meta?.tmdb_id || (NUMERIC_RE.test(String(m.tmdb || "")) ? String(m.tmdb) : "");
      let itemId = tmdbId ? tmdbId : `mv_${muviId}`;
      if (usedIds.has(itemId)) itemId = tmdbId ? `${tmdbId}_v${muviId}` : `mv_${muviId}_${usedIds.size}`;
      usedIds.add(itemId);

      const nome = cleanTitle(m.name);
      if (!nome) continue;

      items.push({
        id: itemId,
        muvi_id: muviId,
        tmdb_id: tmdbId,
        nome,
        capa: sanitizeHttpUrl(m.stream_icon, ""),
        categoria: cat,
        isSerie: false,
        ext: cleanExt(m.container_extension),
        is_legendado: meta ? meta.is_legendado : /\[L\]/i.test(nome),
        added_at: meta?.added_at || parseTs(m.added),
        rating: Number(m.rating_5based || m.rating || 0) || 0
      });
    }

    for (const s of seriesList) {
      if (!s || s.series_id == null || Number(s.is_adult) === 1) continue;
      const cat = seriesCatMap.get(String(s.category_id ?? "")) || "Séries";
      if (ADULT_CAT_RE.test(cat)) continue;

      const muviId = String(s.series_id).trim();
      const meta = seriesTmdbMap.get(muviId);
      const tmdbId = meta?.tmdb_id || (NUMERIC_RE.test(String(s.tmdb || "")) ? String(s.tmdb) : "");
      let itemId = tmdbId ? `${tmdbId}_S` : `sr_${muviId}_S`;
      if (usedIds.has(itemId)) itemId = tmdbId ? `${tmdbId}_S_${muviId}` : `sr_${muviId}_S_${usedIds.size}`;
      usedIds.add(itemId);

      const nome = cleanTitle(s.name);
      if (!nome) continue;

      items.push({
        id: itemId,
        muvi_id: muviId,
        tmdb_id: tmdbId,
        nome,
        capa: sanitizeHttpUrl(s.cover, ""),
        categoria: cat,
        isSerie: true,
        added_at: meta?.added_at || parseTs(s.last_modified),
        rating: Number(s.rating_5based || s.rating || 0) || 0
      });
    }

    items.sort((a, b) => (b.added_at || 0) - (a.added_at || 0));
    cachedCatalog = items;
    cacheExpiresAt = Date.now() + CACHE_TTL_MS;
    return items;
  })().finally(() => {
    inFlightPromise = null;
  });

  return inFlightPromise;
}

function normalizeSeasonsPayload({ seasonsSource, resolvedSeriesId, resolvedTmdbId, seriesName, seriesCover, categoria }) {
  const baseKey = resolvedTmdbId || (resolvedSeriesId ? `sr_${resolvedSeriesId}` : "serie");
  const seasonsList = [];

  if (Array.isArray(seasonsSource)) {
    const sorted = seasonsSource.slice().sort((a, b) => (Number(a?.season_num) || 0) - (Number(b?.season_num) || 0));
    for (const sec of sorted) {
      const sNum = Number(sec?.season_num) || 1;
      const rawEps = Array.isArray(sec?.episodes) ? sec.episodes : [];
      const normalizedEps = rawEps
        .filter((ep) => ep && (ep.episode_id != null || ep.id != null))
        .map((ep, idx) => {
          const epId = String(ep.episode_id ?? ep.id).trim();
          const seasonNum = Number(ep.season_num ?? ep.season ?? sNum) || sNum;
          const parsedEpNum = Number(ep.episode_num ?? ep.episode ?? 0);
          const epNum = Number.isFinite(parsedEpNum) && parsedEpNum > 0 ? parsedEpNum : (idx + 1);
          const ext = cleanExt(ep.ext ?? ep.container_extension);
          const title = cleanTitle(ep.title || ep.nome || ep.info?.name || `Episódio ${epNum}`);
          return {
            id: `${baseKey}_S${seasonNum}E${epNum}`,
            episode_id: epId,
            muvi_id: epId,
            series_id: resolvedSeriesId,
            tmdb_id: resolvedTmdbId,
            series_name: seriesName,
            season_num: seasonNum,
            episode_num: epNum,
            ext,
            title,
            nome: title,
            capa: sanitizeHttpUrl(ep.capa || ep.info?.movie_image, seriesCover),
            categoria: categoria || "Séries",
            isSerie: true,
            isEpisode: true
          };
        })
        .sort((a, b) => a.episode_num - b.episode_num);
      if (normalizedEps.length > 0) {
        seasonsList.push({ season_num: sNum, episodes: normalizedEps });
      }
    }
    return seasonsList;
  }

  if (seasonsSource && typeof seasonsSource === "object") {
    const sortedSeasonNums = Object.keys(seasonsSource)
      .map((k) => parseInt(k, 10))
      .filter((n) => Number.isFinite(n) && n >= 0)
      .sort((a, b) => a - b);

    for (const sNum of sortedSeasonNums) {
      const rawEps = Array.isArray(seasonsSource[String(sNum)]) ? seasonsSource[String(sNum)] : [];
      const normalizedEps = rawEps
        .filter((ep) => ep && (ep.episode_id != null || ep.id != null))
        .map((ep, idx) => {
          const epId = String(ep.episode_id ?? ep.id).trim();
          const seasonNum = Number(ep.season_num ?? ep.season ?? sNum) || sNum;
          const parsedEpNum = Number(ep.episode_num ?? ep.episode ?? 0);
          const epNum = Number.isFinite(parsedEpNum) && parsedEpNum > 0 ? parsedEpNum : (idx + 1);
          const ext = cleanExt(ep.ext ?? ep.container_extension);
          const title = cleanTitle(ep.title || ep.nome || ep.info?.name || `Episódio ${epNum}`);
          return {
            id: `${baseKey}_S${seasonNum}E${epNum}`,
            episode_id: epId,
            muvi_id: epId,
            series_id: resolvedSeriesId,
            tmdb_id: resolvedTmdbId,
            series_name: seriesName,
            season_num: seasonNum,
            episode_num: epNum,
            ext,
            title,
            nome: title,
            capa: sanitizeHttpUrl(ep.capa || ep.info?.movie_image, seriesCover),
            categoria: categoria || "Séries",
            isSerie: true,
            isEpisode: true
          };
        })
        .sort((a, b) => a.episode_num - b.episode_num);

      if (normalizedEps.length > 0) {
        seasonsList.push({ season_num: sNum, episodes: normalizedEps });
      }
    }
  }
  return seasonsList;
}

async function handleSeriesEpisodes({ tmdbId, seriesId }) {
  let cleanTmdbId = NUMERIC_RE.test(String(tmdbId || "").trim()) ? String(tmdbId).trim() : "";
  let cleanSeriesId = NUMERIC_RE.test(String(seriesId || "").replace(/^sr_/i, "").trim())
    ? String(seriesId || "").replace(/^sr_/i, "").trim()
    : "";

  if (!cleanTmdbId && !cleanSeriesId) {
    throw new Error("Informe tmdb_id ou series_id válido.");
  }

  let catalogItem = null;
  if (!cleanSeriesId || !cleanTmdbId) {
    try {
      const catalog = await loadLiveCatalog();
      if (cleanSeriesId) {
        catalogItem = catalog.find((m) => m.isSerie && String(m.muvi_id) === cleanSeriesId) || null;
      }
      if (!catalogItem && cleanTmdbId) {
        catalogItem = catalog.find((m) => m.isSerie && String(m.tmdb_id) === cleanTmdbId) || null;
      }
      if (catalogItem) {
        if (!cleanSeriesId && catalogItem.muvi_id) cleanSeriesId = String(catalogItem.muvi_id);
        if (!cleanTmdbId && catalogItem.tmdb_id) cleanTmdbId = String(catalogItem.tmdb_id);
      }
    } catch {}
  }

  const cacheKey = `${cleanSeriesId}:${cleanTmdbId}`;
  const cached = episodesCache.get(cacheKey);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.data;
  }

  const u = encodeURIComponent(MUVI_USER);
  const p = encodeURIComponent(MUVI_PASS);

  let rawCatalogEps = null;
  if (cleanTmdbId) {
    rawCatalogEps = await fetchMuviJson(
      `${MUVI_BASE_URL}/api/catalog/series-episodes?username=${u}&password=${p}&tmdb_id=${cleanTmdbId}`,
      14000
    ).catch(() => null);
  }

  const hasCatalogSeasons = (obj) => {
    if (!obj || !obj.seasons) return false;
    if (Array.isArray(obj.seasons)) return obj.seasons.length > 0;
    return Object.keys(obj.seasons).length > 0;
  };

  if (!hasCatalogSeasons(rawCatalogEps) && cleanSeriesId) {
    rawCatalogEps = await fetchMuviJson(
      `${MUVI_BASE_URL}/api/catalog/series-episodes?username=${u}&password=${p}&series_id=${cleanSeriesId}`,
      14000
    ).catch(() => null);
  }

  let rawSeriesInfo = null;
  if (!hasCatalogSeasons(rawCatalogEps) && cleanSeriesId) {
    rawSeriesInfo = await fetchMuviJson(
      `${MUVI_BASE_URL}/player_api.php?username=${u}&password=${p}&action=get_series_info&series_id=${cleanSeriesId}`,
      14000
    ).catch(() => null);
  }

  const resolvedSeriesId = String(rawCatalogEps?.series_id || cleanSeriesId || catalogItem?.muvi_id || "");
  const resolvedTmdbId = String(rawCatalogEps?.tmdb_id || rawSeriesInfo?.info?.tmdb_id || cleanTmdbId || catalogItem?.tmdb_id || "");
  const seriesName = cleanTitle(rawCatalogEps?.name || rawSeriesInfo?.info?.name || catalogItem?.nome || "Série");
  const seriesCover = sanitizeHttpUrl(rawSeriesInfo?.info?.cover || catalogItem?.capa, "");

  const seasonsSource = hasCatalogSeasons(rawCatalogEps)
    ? rawCatalogEps.seasons
    : (rawSeriesInfo?.episodes || null);

  const seasonsList = normalizeSeasonsPayload({
    seasonsSource,
    resolvedSeriesId,
    resolvedTmdbId,
    seriesName,
    seriesCover,
    categoria: catalogItem?.categoria || "Séries"
  });

  const result = {
    ok: true,
    series_id: resolvedSeriesId,
    tmdb_id: resolvedTmdbId,
    name: seriesName,
    cover: seriesCover,
    total_episodes: seasonsList.reduce((acc, s) => acc + s.episodes.length, 0),
    seasons: seasonsList
  };

  if (result.total_episodes > 0) {
    setBounded(episodesCache, cacheKey, { data: result, expiresAt: Date.now() + EPISODES_CACHE_TTL_MS }, 400);
  }
  return result;
}

async function handleVodInfo(vodId) {
  const cleanId = String(vodId || "").replace(/^mv_/i, "").trim();
  if (!NUMERIC_RE.test(cleanId)) {
    throw new Error("ID do filme inválido.");
  }
  const cached = vodInfoCache.get(cleanId);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.data;
  }
  const u = encodeURIComponent(MUVI_USER);
  const p = encodeURIComponent(MUVI_PASS);
  const raw = await fetchMuviJson(
    `${MUVI_BASE_URL}/player_api.php?username=${u}&password=${p}&action=get_vod_info&vod_id=${cleanId}`,
    12000
  );
  const safeData = {
    ok: true,
    info: raw?.info && typeof raw.info === "object" ? raw.info : {},
    movie_data: raw?.movie_data && typeof raw.movie_data === "object"
      ? {
          stream_id: raw.movie_data.stream_id,
          name: raw.movie_data.name,
          added: raw.movie_data.added,
          category_id: raw.movie_data.category_id,
          container_extension: cleanExt(raw.movie_data.container_extension),
          tmdb_id: raw.movie_data.tmdb_id || raw?.info?.tmdb_id || ""
        }
      : {}
  };
  setBounded(vodInfoCache, cleanId, { data: safeData, expiresAt: Date.now() + CACHE_TTL_MS }, 400);
  return safeData;
}

async function handlePlayResolve({ type, id, ext }) {
  const mediaType = type === "series" ? "series" : "movie";
  const cleanId = String(id || "").replace(/^(?:mv|sr)_/i, "").trim();
  if (!NUMERIC_RE.test(cleanId)) {
    throw new Error("ID de reprodução inválido.");
  }
  const mediaExt = cleanExt(ext);
  const cacheKey = `${mediaType}:${cleanId}:${mediaExt}`;
  const cached = playLinksCache.get(cacheKey);
  if (cached && Date.now() < cached.expiresAt) {
    return cached;
  }

  const u = encodeURIComponent(MUVI_USER);
  const p = encodeURIComponent(MUVI_PASS);
  let targetUrl = `${MUVI_BASE_URL}/${mediaType}/${u}/${p}/${cleanId}.${mediaExt}`;
  let resolvedUrl = "";

  for (let hop = 0; hop < 3; hop++) {
    const res = await fetch(targetUrl, {
      method: "GET",
      redirect: "manual",
      headers: {
        Accept: "*/*",
        "Accept-Language": "pt-BR,pt;q=0.9,en;q=0.8",
        "User-Agent": MUVI_HEADERS["User-Agent"]
      },
      signal: AbortSignal.timeout(12000)
    });

    if (res.status === 429) {
      throw new Error("Limite temporário de requisições atingido. Tente novamente em instantes.");
    }

    const loc = res.headers.get("location") || "";
    try { await res.body?.cancel?.(); } catch {}
    if (!loc) {
      if (hop > 0 && targetUrl !== `${MUVI_BASE_URL}/${mediaType}/${u}/${p}/${cleanId}.${mediaExt}`) {
        resolvedUrl = targetUrl;
        break;
      }
      throw new Error(`Link de reprodução indisponível (HTTP ${res.status}).`);
    }

    const nextUrl = sanitizeHttpUrl(new URL(loc, targetUrl).href, "");
    if (!nextUrl) {
      throw new Error("Link de reprodução inválido.");
    }
    const nextHost = new URL(nextUrl).hostname.toLowerCase();
    if (!nextHost.endsWith("redemuvi.lat")) {
      resolvedUrl = nextUrl;
      break;
    }
    targetUrl = nextUrl;
  }

  if (!resolvedUrl) {
    resolvedUrl = targetUrl;
  }

  const parsedLoc = new URL(resolvedUrl);
  const expSec = Number(parsedLoc.searchParams.get("exp") || 0);
  const defaultUntil = Date.now() + PLAY_CACHE_TTL_MS;
  const maxUntil = Date.now() + 30 * 60 * 1000;
  let expiresAt = defaultUntil;
  if (Number.isFinite(expSec) && expSec > 0) {
    const safeMargin = expSec * 1000 - 10 * 60 * 1000;
    expiresAt = Math.max(Date.now() + 60_000, Math.min(safeMargin, maxUntil));
  }

  const entry = { ok: true, url: resolvedUrl, directUrl: resolvedUrl, expiresAt };
  setBounded(playLinksCache, cacheKey, entry, 1000);
  return entry;
}

export default async function handler(req, res) {
  try {
    const parsed = new URL(String(req.url || "/api/redemuvi"), "http://localhost");
    const action = String(parsed.searchParams.get("action") || "").trim().toLowerCase();

    if (action === "series-episodes" || action === "series_episodes") {
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader("Cache-Control", "public, s-maxage=300, stale-while-revalidate=600");
      const data = await handleSeriesEpisodes({
        tmdbId: parsed.searchParams.get("tmdb_id") || "",
        seriesId: parsed.searchParams.get("series_id") || ""
      });
      res.statusCode = 200;
      res.end(JSON.stringify(data));
      return;
    }

    if (action === "vod-info" || action === "vod_info") {
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader("Cache-Control", "public, s-maxage=600, stale-while-revalidate=1200");
      const data = await handleVodInfo(parsed.searchParams.get("vod_id") || parsed.searchParams.get("id") || "");
      res.statusCode = 200;
      res.end(JSON.stringify(data));
      return;
    }

    if (action === "play") {
      const type = parsed.searchParams.get("type") === "series" ? "series" : "movie";
      const id = parsed.searchParams.get("id") || parsed.searchParams.get("muvi_id") || "";
      const ext = parsed.searchParams.get("ext") || "mp4";
      const mode = String(parsed.searchParams.get("mode") || "json").toLowerCase();
      const entry = await handlePlayResolve({ type, id, ext });
      res.setHeader("Cache-Control", "private, no-store");
      if (mode === "redirect") {
        res.statusCode = 302;
        res.setHeader("Location", entry.url);
        res.end();
        return;
      }
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.statusCode = 200;
      res.end(JSON.stringify(entry));
      return;
    }

    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "public, s-maxage=300, stale-while-revalidate=600");

    const page = Math.max(1, parseInt(parsed.searchParams.get("page") || "1", 10) || 1);
    const limit = Math.min(10000, Math.max(1, parseInt(parsed.searchParams.get("limit") || "10000", 10) || 10000));

    const items = await loadLiveCatalog();
    const start = (page - 1) * limit;
    const slice = items.slice(start, start + limit);
    const totalPages = Math.max(1, Math.ceil(items.length / limit));

    res.statusCode = 200;
    res.end(JSON.stringify({
      ok: true,
      total: items.length,
      page,
      limit,
      totalPages,
      hasMore: start + slice.length < items.length,
      items: slice
    }));
  } catch (err) {
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.statusCode = 502;
    res.end(JSON.stringify({ ok: false, error: err?.message || "Erro ao consultar RedeMuvi." }));
  }
}

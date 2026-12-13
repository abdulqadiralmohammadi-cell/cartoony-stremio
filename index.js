const http = require("http");
const crypto = require("crypto");

const PORT = process.env.PORT || 7000;
const PUBLIC_URL = process.env.RENDER_EXTERNAL_URL || `http://localhost:${PORT}`;

const manifest = {
    id: "org.cartoony.stremio.addon",
    version: "1.5.0",
    name: "Cartoony Arabic",
    description: "Arabic Cartoons, Anime, Movies, Series and Live TV",
    resources: ["catalog", "meta", "stream"],
    types: ["movie", "series", "tv"],
    catalogs: [
        { type: "series", id: "cartoony_latest", name: "Latest Series", extra: [{ name: "skip", isRequired: false }, { name: "search", isRequired: false }] },
        { type: "series", id: "cartoony_recent", name: "🔥 Recently Updated", extra: [{ name: "skip", isRequired: false }] },
        { type: "movie",  id: "cartoony_movies", name: "Movies (Cartoony)", extra: [{ name: "skip", isRequired: false }, { name: "search", isRequired: false }] },
        { type: "series", id: "cartoony_popular", name: "Popular", extra: [{ name: "skip", isRequired: false }] },
        { type: "series", id: "cartoony_top", name: "Top Rated", extra: [{ name: "skip", isRequired: false }] },
        { type: "series", id: "cartoony_classic", name: "Classic / Legacy", extra: [{ name: "skip", isRequired: false }, { name: "search", isRequired: false }] },
        { type: "tv", id: "cartoony_live", name: "📺 Live TV", extra: [] }
    ]
};

const API_KEY  = "7annaba3l_loves_crypto_safe_key!";
const SP_URL   = "https://cartoony.net/api/sp";
const LEG_URL  = "https://cartoony.net/api";
const IPTV_PLAYLIST = "https://iptv-org.github.io/iptv/regions/arab.m3u";
const TIMEOUT  = 12000;

const HEADERS = {
    "User-Agent": "Mozilla/5.0 (Linux; Android 12; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Mobile Safari/537.36",
    "Accept": "*/*", "Accept-Language": "ar,en-US;q=0.9,en;q=0.8",
    "Referer": "https://cartoony.net/", "Origin": "https://cartoony.net"
};
const LIVE_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36";

const SPACETOON_FALLBACKS = [
    { url: "https://live-uae.spacetoongo.com/ST_Live_UAE/hls/index.m3u8", ref: "https://spacetoongo.com/" },
    { url: "https://streams.spacetoon.com/live/stchannel/smil:livesmil.smil/playlist.m3u8", ref: "https://spacetoon.com/" },
    { url: "https://spacetoon-live.akamaized.net/hls/live/2038625/spacetoon/master.m3u8", ref: "https://spacetoon.com/" }
];
const LIVE_CHANNELS_MANUAL = [
    { name: "Spacetoon", urls: SPACETOON_FALLBACKS, logo: "https://upload.wikimedia.org/wikipedia/en/thumb/8/87/Spacetoon_Logo.svg/1200px-Spacetoon_Logo.svg.png" },
    { name: "Cartoon Network Arabic", urls: [{ url: "http://149.100.11.252:8000/play/a056/index.m3u8", ref: "" }], logo: "https://upload.wikimedia.org/wikipedia/commons/thumb/8/80/Cartoon_Network_2010_logo.svg/1200px-Cartoon_Network_2010_logo.svg.png" }
];
const LIVE_KEYWORDS = ["spacetoon", "mbc 3", "mbc3", "cartoon network arab", "cartoon network ar", "nickelodeon arab", "boomerang arab", "disney channel arab", "baraaem"];

function decryptPayload(encryptedHex, ivHex) {
    try {
        const key = Buffer.from(API_KEY, 'utf8');
        const iv = Buffer.from(ivHex, 'hex');
        const data = Buffer.from(encryptedHex, 'hex');
        const decipher = crypto.createDecipheriv('aes-256-cbc', key, iv);
        return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
    } catch (e) { return null; }
}
function decryptEnvelope(raw) {
    raw = (raw || "").trim();
    if (raw.startsWith("[")) return raw;
    try {
        const obj = JSON.parse(raw);
        if (obj.encryptedData && obj.iv) return decryptPayload(obj.encryptedData, obj.iv);
        return raw;
    } catch { return raw; }
}
async function timedFetch(url, opts = {}) {
    const res = await fetch(url, { ...opts, signal: AbortSignal.timeout(opts.timeout || TIMEOUT) });
    return res;
}
const slug = s => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

let cachedLive = null, liveTime = 0;
const LIVE_TTL = 30 * 60 * 1000;
async function getLiveChannels() {
    const now = Date.now();
    if (cachedLive && (now - liveTime) < LIVE_TTL) return cachedLive;
    const map = new Map();
    for (const c of LIVE_CHANNELS_MANUAL) if (!map.has(slug(c.name))) map.set(slug(c.name), { ...c, id: slug(c.name) });
    try {
        const res = await timedFetch(IPTV_PLAYLIST, { headers: { "User-Agent": LIVE_UA } });
        const text = await res.text();
        const lines = text.split("\n");
        for (let i = 0; i < lines.length; i++) {
            const line = lines[i].trim();
            if (!line.startsWith("#EXTINF")) continue;
            const name = line.substring(line.lastIndexOf(",") + 1).trim();
            const logoMatch = line.match(/tvg-logo="([^"]+)"/);
            let url = "";
            for (let j = i + 1; j < lines.length; j++) { if (lines[j].trim()) { url = lines[j].trim(); break; } }
            if (!url || !url.startsWith("http")) continue;
            const low = name.toLowerCase();
            if (LIVE_KEYWORDS.some(k => low.includes(k))) {
                const id = slug(name);
                if (!map.has(id)) map.set(id, { name, urls: [{ url, ref: "" }], logo: logoMatch ? logoMatch[1] : "", id });
            }
        }
        console.log(`Live TV: parsed ${map.size} channels`);
    } catch (e) { console.error("iptv-org fetch failed:", e.message); }
    cachedLive = [...map.values()];
    liveTime = now;
    return cachedLive;
}

let cachedShows = null, cacheTime = 0;
const CACHE_TTL = 5 * 60 * 1000;
async function fetchShows() {
    const now = Date.now();
    if (cachedShows && (now - cacheTime) < CACHE_TTL) return cachedShows;
    try {
        const spText = await (await timedFetch(`${SP_URL}/tvshows`, { headers: HEADERS })).text();
        const spShows = JSON.parse(decryptEnvelope(spText));
        const legText = await (await timedFetch(`${LEG_URL}/tvshows`, { headers: HEADERS })).text();
        const legShows = JSON.parse(decryptEnvelope(legText));
        let allShows = [];
        if (Array.isArray(spShows)) allShows = allShows.concat(spShows.map(s => ({
            id: String(s.id), source: 'sp', title: (s.name || s.pref || "غير معنون").trim(),
            poster: s.cover_full_path || s.cover || "", isMovie: s.is_movie === 1,
            description: s.pref || "", year: s.created_at ? s.created_at.substring(0, 4) : null,
            isPopular: s.is_popular === 1, isTop: s.is_top === 1
        })));
        if (Array.isArray(legShows)) allShows = allShows.concat(legShows.map(s => {
            const category = (s.category || "").toLowerCase();
            const epCount = s.episodes_count || "";
            const isMovie = category.includes("فيلم") || (!epCount.includes("حلقة") && parseInt(epCount) === 1);
            return { id: String(s.id), source: 'leg', title: (s.title || "غير معنون").trim(),
                poster: s.poster_cover ? `https://cartoony.net/assets/img/posters/${s.poster_cover}` : "",
                isMovie, description: s.description || "", year: s.release_year ? String(s.release_year) : null,
                isPopular: false, isTop: false };
        }));
        const uniqueShows = []; const seenIds = new Set();
        for (const show of allShows) { const key = `${show.source}-${show.id}`; if (!seenIds.has(key)) { seenIds.add(key); uniqueShows.push(show); } }
        cachedShows = uniqueShows; cacheTime = now;
        console.log(`Loaded ${cachedShows.length} total shows (SP + Legacy)`);
        return cachedShows;
    } catch (e) { console.error("fetchShows error:", e.message); return cachedShows || []; }
}

async function handleCatalog({ type, id, extra }) {
    if (id === "cartoony_live") {
        const channels = await getLiveChannels();
        return { metas: channels.map(ch => ({ id: `cartoony:live:${ch.id}`, type: "tv", name: ch.name, poster: ch.logo, posterShape: "poster", description: "Live Broadcast 24/7" })) };
    }
    const shows = await fetchShows();
    const skip = parseInt(extra.skip || 0); const limit = 50; const search = (extra.search || "").toLowerCase();
    let filtered = shows;
    if (id === "cartoony_recent") {
        try {
            const text = await (await timedFetch(`${SP_URL}/recentEpisodes`, { headers: HEADERS })).text();
            const recentEps = JSON.parse(decryptEnvelope(text));
            if (Array.isArray(recentEps)) {
                const ids = []; const seen = new Set();
                for (const ep of recentEps) { const sid = String(ep.tv_series_id); if (sid && sid !== "0" && !seen.has(sid)) { seen.add(sid); ids.push(sid); } }
                filtered = ids.map(sid => shows.find(s => s.id === sid && s.source === 'sp')).filter(s => s);
            }
        } catch (e) {}
    } else if (id === "cartoony_movies") filtered = shows.filter(s => s.isMovie);
    else if (id === "cartoony_popular") filtered = shows.filter(s => !s.isMovie && s.isPopular);
    else if (id === "cartoony_top") filtered = shows.filter(s => !s.isMovie && s.isTop);
    else if (id === "cartoony_classic") filtered = shows.filter(s => s.source === 'leg' && !s.isMovie);
    else filtered = shows.filter(s => !s.isMovie);
    if (search) filtered = filtered.filter(s => s.title.toLowerCase().includes(search));
    const paginated = filtered.slice(skip, skip + limit);
    return { metas: paginated.map(s => ({ id: `cartoony:${s.source}:${s.id}`, type: s.isMovie ? "movie" : "series", name: s.title, poster: s.poster, posterShape: "poster", description: s.description, releaseInfo: s.year })) };
}

async function handleMeta({ type, id }) {
    const parts = id.replace("cartoony:", "").split(":");
    if (parts[0] === "live") {
        const ch = (await getLiveChannels()).find(c => c.id === parts[1]);
        return ch ? { meta: { id: `cartoony:live:${ch.id}`, type: "tv", name: ch.name, poster: ch.logo, posterShape: "poster", description: "Live Broadcast 24/7", videos: [] } } : { meta: null };
    }
    const source = parts[0]; const showId = parts[1];
    const show = (await fetchShows()).find(s => s.source === source && s.id === showId);
    if (!show) return { meta: null };
    let videos = [];
    if (type === "series") {
        try {
            const text = await (await timedFetch(source === 'sp' ? `${SP_URL}/episodes?id=${showId}` : `${LEG_URL}/episodes?id=${showId}`, { headers: HEADERS })).text();
            const episodes = JSON.parse(decryptEnvelope(text));
            if (Array.isArray(episodes)) {
                const sorted = episodes.map((ep, index) => ({ ...ep, _sortNumber: ep.number || ep.order_id || (index + 1) })).sort((a, b) => a._sortNumber - b._sortNumber);
                videos = sorted.map((ep, index) => {
                    let thumb = ep.cover_full_path || ep.thumbnail;
                    if (source === 'leg' && ep.thumbnail && !String(thumb).startsWith('http')) thumb = `https://cartoony.net/assets/img/thumbnails/${ep.thumbnail}`;
                    return { id: `cartoony:${source}:${showId}:${ep.id}`, title: (ep.pref || ep.title || ep.name || `حلقة ${index + 1}`).trim(), episode: index + 1, season: 1, released: new Date().toISOString(), thumbnail: thumb || show.poster };
                });
            }
        } catch (e) {}
    }
    return { meta: { id: `cartoony:${source}:${show.id}`, type: show.isMovie ? "movie" : "series", name: show.title, poster: show.poster, posterShape: "poster", description: show.description, releaseInfo: show.year, videos } };
}

async function handleStream({ id }) {
    const parts = id.replace("cartoony:", "").split(":");
    const streams = [];
    if (parts[0] === "live") {
        const ch = (await getLiveChannels()).find(c => c.id === parts[1]);
        if (ch && ch.urls) {
            ch.urls.forEach((urlObj, idx) => {
                const ref = Buffer.from(urlObj.ref || "").toString('base64url');
                const ua = Buffer.from(LIVE_UA).toString('base64url');
                const proxied = `${PUBLIC_URL}/proxy/${Buffer.from(urlObj.url).toString('base64url')}?ref=${ref}&ua=${ua}`;
                streams.push({ name: idx === 0 ? "Live TV" : `Live TV (Fallback ${idx})`, title: `${ch.name} ${idx === 0 ? '(Primary)' : `(Alt ${idx})`}`, url: proxied, behaviorHints: { notWebReady: true, isLive: true } });
            });
        }
        return { streams };
    }
    const source = parts[0]; const showId = parts[1]; let targetEpisodeId = parts[2] || null;
    try {
        if (!targetEpisodeId) {
            const text = await (await timedFetch(source === 'sp' ? `${SP_URL}/episodes?id=${showId}` : `${LEG_URL}/episodes?id=${showId}`, { headers: HEADERS })).text();
            const episodes = JSON.parse(decryptEnvelope(text));
            if (Array.isArray(episodes) && episodes.length) targetEpisodeId = episodes[0].id;
        }
        if (!targetEpisodeId) return { streams: [] };
        if (source === 'sp') {
            const text = await (await timedFetch(`${SP_URL}/episode/link`, { method: 'POST', headers: { ...HEADERS, "Content-Type": "application/json" }, body: JSON.stringify({ episodeId: String(targetEpisodeId), showId: String(showId) }) })).text();
            const data = JSON.parse(decryptEnvelope(text));
            if (data.cdn_stream_private_id) {
                const cdnUrl = `https://vod.spacetoongo.com/asset/${data.cdn_stream_private_id}/play_video/index.m3u8`;
                streams.push({ name: "Cartoony VOD", title: "CDN (Proxy)", url: `${PUBLIC_URL}/proxy/${Buffer.from(cdnUrl).toString('base64url')}` });
            }
            if (data.link && data.link.startsWith("http")) streams.push({ name: "Cartoony", title: "Direct (Proxy)", url: `${PUBLIC_URL}/proxy/${Buffer.from(data.link).toString('base64url')}` });
        } else {
            const legTxt = await (await timedFetch(`${LEG_URL}/episode?episodeId=${targetEpisodeId}&showId=${showId}`, { headers: HEADERS })).text();
            const legData = JSON.parse(decryptEnvelope(legTxt));
            if (legData.video_id && legData.video_id.length > 10 && legData.video_id !== 'null') {
                const pegUrl = `https://pegasus.5387692.xyz/api/hls/${legData.video_id}/playlist.m3u8`;
                streams.push({ name: "Legacy Pegasus", title: "HLS (Proxy)", url: `${PUBLIC_URL}/proxy/${Buffer.from(pegUrl).toString('base64url')}` });
            }
            if (legData.streamUrl && legData.streamUrl.startsWith("http")) streams.push({ name: "Legacy Direct", title: "Stream URL (Proxy)", url: `${PUBLIC_URL}/proxy/${Buffer.from(legData.streamUrl).toString('base64url')}` });
        }
        return { streams };
    } catch (e) { console.error("stream error:", e.message); return { streams: [] }; }
}

function sendJSON(res, obj) {
    const body = JSON.stringify(obj);
    res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
    res.end(body);
}
function parseExtra(seg) {
    if (!seg) return {};
    const out = {};
    if (seg.includes('=')) {
        for (const p of seg.split('&')) { const [k, v] = p.split('='); if (k) out[k] = decodeURIComponent(v || ''); }
    } else if (/^\d+$/.test(seg)) { out.skip = seg; }
    return out;
}

async function handleProxy(res, base64url, search) {
    try {
        const targetUrl = Buffer.from(base64url, 'base64url').toString('utf8');
        const params = new URLSearchParams(search);
        const fwdHeaders = { "User-Agent": params.get('ua') ? Buffer.from(params.get('ua'), 'base64url').toString('utf8') : HEADERS["User-Agent"] };
        const ref = params.get('ref') ? Buffer.from(params.get('ref'), 'base64url').toString('utf8') : HEADERS["Referer"];
        if (ref) { fwdHeaders["Referer"] = ref; try { fwdHeaders["Origin"] = new URL(ref).origin; } catch {} }
        fwdHeaders["Accept"] = "*/*";
        const qs = search || "";
        const response = await fetch(targetUrl, { headers: fwdHeaders, signal: AbortSignal.timeout(TIMEOUT) });
        const contentType = response.headers.get('content-type') || '';
        if (contentType.includes('mpegurl') || targetUrl.endsWith('.m3u8')) {
            let body = await response.text();
            body = body.split('\n').map(line => {
                if (line.startsWith('#') || !line.trim()) return line;
                try { const abs = new URL(line.trim(), targetUrl).href; return `/proxy/${Buffer.from(abs).toString('base64url')}${qs}`; } catch { return line; }
            }).join('\n');
            res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl', 'Access-Control-Allow-Origin': '*' });
            res.end(body);
        } else {
            const buffer = await response.arrayBuffer();
            res.writeHead(200, { 'Content-Type': contentType || 'video/mp2t', 'Access-Control-Allow-Origin': '*' });
            res.end(Buffer.from(buffer));
        }
    } catch (e) {
        console.error('Proxy error:', e.message);
        res.writeHead(500, { 'Content-Type': 'text/plain' });
        res.end('Proxy Error');
    }
}

const server = http.createServer(async (req, res) => {
    try {
        const urlObj = new URL(req.url, `http://localhost:${PORT}`);
        const pathname = decodeURIComponent(urlObj.pathname);
        const search = urlObj.search;

        if (pathname === '/manifest.json') return sendJSON(res, manifest);

        if (pathname.startsWith('/proxy/')) {
            return handleProxy(res, pathname.substring('/proxy/'.length), search);
        }

        if (pathname.startsWith('/catalog/')) {
            let rest = pathname.substring('/catalog/'.length);
            if (rest.endsWith('.json')) rest = rest.slice(0, -5);
            const segs = rest.split('/');
            const type = segs[0], id = segs[1], extraSeg = segs.slice(2).join('/');
            return sendJSON(res, await handleCatalog({ type, id, extra: parseExtra(extraSeg) }));
        }

        if (pathname.startsWith('/meta/') || pathname.startsWith('/stream/')) {
            const kind = pathname.startsWith('/meta/') ? 'meta' : 'stream';
            let rest = pathname.substring(('/' + kind + '/').length);
            if (rest.endsWith('.json')) rest = rest.slice(0, -5);
            const segs = rest.split('/');
            const type = segs[0], id = segs.slice(1).join('/');
            const result = kind === 'meta' ? await handleMeta({ type, id }) : await handleStream({ id });
            return sendJSON(res, result);
        }

        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('Not found');
    } catch (e) {
        console.error('Request error:', e.message);
        res.writeHead(500, { 'Content-Type': 'text/plain' });
        res.end('Server Error');
    }
});

server.listen(PORT, '0.0.0.0', () => console.log(`🚀 Cartoony Addon running on port ${PORT} (${PUBLIC_URL})`));

const { addonBuilder, serveHTTP } = require("stremio-addon-sdk");
const crypto = require("crypto");

// 1. Addon Manifest
const builder = new addonBuilder({
    id: "org.cartoony.stremio.addon",
    version: "1.0.0",
    name: "Cartoony Arabic",
    description: "Arabic Cartoons, Anime, Movies and Series scraped from Cartoony.net",
    resources: ["catalog", "meta", "stream"],
    types: ["movie", "series"],
    catalogs: [
        {
            type: "series",
            id: "cartoony_latest",
            name: "Cartoony Latest",
            extra: [{ name: "skip", isRequired: false }]
        },
        {
            type: "movie",
            id: "cartoony_movies",
            name: "Cartoony Movies",
            extra: [{ name: "skip", isRequired: false }]
        }
    ]
});

const API_KEY = "7annaba3l_loves_crypto_safe_key!";
const BASE_URL = "https://cartoony.net/api/sp";

// 2. Decryption Logic (Translated from Kotlin)
function decryptPayload(encryptedHex, ivHex) {
    try {
        const key = Buffer.from(API_KEY, 'utf8');
        const iv = Buffer.from(ivHex, 'hex');
        const encryptedData = Buffer.from(encryptedHex, 'hex');
        
        const decipher = crypto.createDecipheriv('aes-256-cbc', key, iv);
        let decrypted = decipher.update(encryptedData);
        decrypted = Buffer.concat([decrypted, decipher.final()]);
        return decrypted.toString('utf8');
    } catch (e) {
        console.error("Decryption failed:", e.message);
        return null;
    }
}

function decryptEnvelope(raw) {
    raw = raw.trim();
    if (raw.startsWith("[")) return raw; // Already unencrypted JSON array
    try {
        const obj = JSON.parse(raw);
        if (obj.encryptedData && obj.iv) {
            return decryptPayload(obj.encryptedData, obj.iv);
        }
        return raw;
    } catch (e) {
        return raw;
    }
}

// 3. Caching to avoid hammering the source API
let cachedShows = null;
let cacheTime = 0;
const CACHE_TTL = 5 * 60 * 1000; // 5 minutes

async function fetchShows() {
    const now = Date.now();
    if (cachedShows && (now - cacheTime) < CACHE_TTL) {
        return cachedShows;
    }

    try {
        const response = await fetch(`${BASE_URL}/tvshows`);
        const text = await response.text();
        const decrypted = decryptEnvelope(text);
        if (!decrypted) throw new Error("Decryption returned null");
        
        const shows = JSON.parse(decrypted);
        
        cachedShows = shows.map(show => ({
            id: show.id.toString(),
            title: show.name || show.pref || "غير معنون",
            poster: show.cover_full_path || show.cover || "",
            isMovie: show.is_movie === 1,
            description: show.pref || "",
            year: show.created_at ? show.created_at.substring(0, 4) : null
        }));
        cacheTime = now;
        return cachedShows;
    } catch (error) {
        console.error("Failed to fetch shows:", error);
        return cachedShows || [];
    }
}

// 4. Catalog Handler
builder.defineCatalogHandler(async ({ type, id, extra }) => {
    const shows = await fetchShows();
    let filtered = shows;
    
    if (id === "cartoony_latest") {
        filtered = shows.filter(s => !s.isMovie).slice(0, 100);
    } else if (id === "cartoony_movies") {
        filtered = shows.filter(s => s.isMovie).slice(0, 100);
    }

    const metas = filtered.map(show => ({
        id: `cartoony:${show.id}`,
        type: show.isMovie ? "movie" : "series",
        name: show.title,
        poster: show.poster,
        posterShape: "poster",
        description: show.description,
        releaseInfo: show.year
    }));

    return { metas };
});

// 5. Meta Handler (Details & Episodes)
builder.defineMetaHandler(async ({ type, id }) => {
    const showId = id.replace("cartoony:", "");
    const shows = await fetchShows();
    const show = shows.find(s => s.id === showId);
    
    if (!show) return { meta: null };

    let videos = [];
    if (type === "series") {
        try {
            const response = await fetch(`${BASE_URL}/episodes?id=${showId}`);
            const text = await response.text();
            const decrypted = decryptEnvelope(text);
            if (decrypted) {
                const episodes = JSON.parse(decrypted);
                videos = episodes.map(ep => ({
                    id: `cartoony:${showId}:${ep.id}`,
                    title: ep.pref || ep.name || `حلقة ${ep.number}`,
                    episode: ep.number,
                    released: new Date().toISOString(),
                    thumbnail: ep.cover_full_path || show.poster
                }));
            }
        } catch (error) {
            console.error("Failed to fetch episodes:", error);
        }
    }

    const meta = {
        id: `cartoony:${show.id}`,
        type: show.isMovie ? "movie" : "series",
        name: show.title,
        poster: show.poster,
        posterShape: "poster",
        description: show.description,
        releaseInfo: show.year,
        videos: videos
    };

    return { meta };
});

// 6. Stream Handler (Video Links)
builder.defineStreamHandler(async ({ type, id }) => {
    const parts = id.replace("cartoony:", "").split(":");
    const showId = parts[0];
    const episodeId = parts[1] || null;

    try {
        let targetEpisodeId = episodeId;
        // If it's a movie, fetch the first (and only) episode ID
        if (!targetEpisodeId) {
            const response = await fetch(`${BASE_URL}/episodes?id=${showId}`);
            const text = await response.text();
            const decrypted = decryptEnvelope(text);
            if (decrypted) {
                const episodes = JSON.parse(decrypted);
                if (episodes.length > 0) {
                    targetEpisodeId = episodes[0].id;
                }
            }
        }

        if (!targetEpisodeId) {
            return { streams: [] };
        }

        // Request the actual video link
        const response = await fetch(`${BASE_URL}/episode/link`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'User-Agent': 'Mozilla/5.0 (Linux; Android 12; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Mobile Safari/537.36',
                'Accept': 'application/json'
            },
            body: JSON.stringify({
                episodeId: targetEpisodeId.toString(),
                showId: showId.toString()
            })
        });
        
        const text = await response.text();
        const decrypted = decryptEnvelope(text);
        if (!decrypted) return { streams: [] };
        
        const data = JSON.parse(decrypted);
        const streams = [];

        if (data.link && data.link.startsWith("http")) {
            streams.push({
                name: "Cartoony",
                title: "Direct Link",
                url: data.link
            });
        }
        if (data.cdn_stream_private_id) {
            streams.push({
                name: "Cartoony VOD",
                title: "CDN Stream",
                url: `https://vod.spacetoongo.com/asset/${data.cdn_stream_private_id}/play_video/index.m3u8`
            });
        }

        return { streams };
    } catch (error) {
        console.error("Failed to fetch stream:", error);
        return { streams: [] };
    }
});

// 7. Start Server
const port = process.env.PORT || 7000;
serveHTTP(builder.getInterface(), { port });
console.log(`🚀 Cartoony Addon listening on http://localhost:${port}`);
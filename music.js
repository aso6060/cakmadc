const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// Load .env if present (never log secrets, never overwrite existing env vars)
function loadDotEnv(baseDir = __dirname) {
  try {
    const envPath = path.join(baseDir, '.env');
    if (!fs.existsSync(envPath)) return;
    const raw = fs.readFileSync(envPath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (key && !(key in process.env)) {
        process.env[key] = val;
      }
    }
  } catch {}
}
loadDotEnv();

const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 saat önbellek
const DAILY_SEARCH_LIMIT = 100; // Günde en fazla 100 search.list çağrısı
const USER_SEARCH_LIMIT_PER_MIN = 5; // Kullanıcı başına dakikada en fazla 5 arama
const EMPTY_ROOM_CLEANUP_MS = 2 * 60 * 1000; // Oda 2 dakika boş kalınca sıra temizlenir
const MAX_QUEUE_LEN = 50;

const DERIVATIVE_TERMS = [
  'cover',
  'remix',
  'karaoke',
  'sped up',
  'slowed',
  'nightcore',
  '8d',
  'reaction',
  'live',
  'konser',
];

const AUDIO_EXT_RE = /\.(mp3|m4a|ogg|opus|wav|aac|flac|weba)(\?.*)?$/i;

const RADIO_PRESETS = [
  { id: 'powerturk', name: 'PowerTürk FM', aliases: ['powerturk', 'power turk', 'powerturk fm'], url: 'https://live.powerapp.com.tr/powerturk/mpeg/icecast.audio' },
  { id: 'powerfm', name: 'Power FM', aliases: ['powerfm', 'power fm'], url: 'https://live.powerapp.com.tr/powerfmadver/mpeg/icecast.audio' },
  { id: 'powerturkslow', name: 'PowerTürk Slow', aliases: ['powerturkslow', 'power slow', 'slow'], url: 'https://listen.powerapp.com.tr/powerturkslow/mpeg/icecast.audio' },
  { id: 'powerpop', name: 'Power Pop', aliases: ['powerpop', 'power pop'], url: 'https://listen.powerapp.com.tr/powerpop/mpeg/icecast.audio' },
  { id: 'fenomen', name: 'Radyo Fenomen', aliases: ['fenomen', 'radyo fenomen'], url: 'https://live.radyofenomen.com/fenomen/128/icecast.audio' },
  { id: 'fenomenturk', name: 'Fenomen Türk', aliases: ['fenomenturk', 'fenomen turk'], url: 'https://live.radyofenomen.com/fenomenturk/128/icecast.audio' },
  { id: 'metrofm', name: 'Metro FM', aliases: ['metrofm', 'metro fm'], url: 'https://22193.live.streamtheworld.com/METRO_FMAAC_SC' },
  { id: 'virgin', name: 'Virgin Radio Türkiye', aliases: ['virgin', 'virgin radio'], url: 'https://25503.live.streamtheworld.com/VIRGIN_RADIOAAC.aac' },
  { id: 'joyturk', name: 'JoyTürk', aliases: ['joyturk', 'joy turk'], url: 'https://22733.live.streamtheworld.com/JOY_TURK_SC' },
  { id: 'superfm', name: 'Süper FM', aliases: ['superfm', 'super fm', 'süper fm'], url: 'https://25603.live.streamtheworld.com/SUPER_FMAAC_SC' },
  { id: 'lofi', name: 'Lofi Beats Radio', aliases: ['lofi', 'lo-fi', 'chill'], url: 'https://play.streamafrica.net/lofiradio' },
];

function normalizeTr(input) {
  if (!input || typeof input !== 'string') return '';
  return input
    .replace(/İ/g, 'i')
    .replace(/I/g, 'i')
    .replace(/ı/g, 'i')
    .replace(/Ş/g, 's')
    .replace(/ş/g, 's')
    .replace(/Ğ/g, 'g')
    .replace(/ğ/g, 'g')
    .replace(/Ü/g, 'u')
    .replace(/ü/g, 'u')
    .replace(/Ö/g, 'o')
    .replace(/ö/g, 'o')
    .replace(/Ç/g, 'c')
    .replace(/ç/g, 'c')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isPrivateOrLocalHost(hostname) {
  const h = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return true;
  if (h === 'localhost' || h === '0.0.0.0' || h === '::1' || h === '::') return true;
  if (h.endsWith('.local') || h.endsWith('.localhost') || h.endsWith('.internal')) return true;
  if (h.startsWith('fe80:') || h.startsWith('fc') || h.startsWith('fd')) return true;
  const ipv4 = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const a = Number(ipv4[1]);
    const b = Number(ipv4[2]);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  return false;
}

function validateExternalHttpUrl(raw) {
  if (!raw || typeof raw !== 'string') return { ok: false, error: 'Geçersiz adres.' };
  const trimmed = raw.trim();
  if (!/^https?:\/\//i.test(trimmed)) {
    return { ok: false, error: 'Yalnızca http:// veya https:// bağlantıları kabul edilir.' };
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Bağlantı biçimi geçersiz.' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'Yalnızca http:// veya https:// bağlantıları kabul edilir.' };
  }
  if (isPrivateOrLocalHost(parsed.hostname)) {
    return { ok: false, error: 'Yerel ağ ve dahili adresler güvenlik nedeniyle engellendi.' };
  }
  return { ok: true, url: parsed.toString(), parsed };
}

function extractYouTubeVideoId(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!/^https?:\/\//i.test(trimmed)) return null;
  let u;
  try {
    u = new URL(trimmed);
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase().replace(/^www\./, '').replace(/^m\./, '');
  let id = null;
  if (host === 'youtu.be') {
    id = u.pathname.split('/').filter(Boolean)[0] || null;
  } else if (host === 'youtube.com' || host === 'music.youtube.com' || host === 'youtube-nocookie.com') {
    if (u.pathname === '/watch') {
      id = u.searchParams.get('v');
    } else {
      const parts = u.pathname.split('/').filter(Boolean);
      if (parts.length >= 2 && ['embed', 'shorts', 'live', 'v'].includes(parts[0])) {
        id = parts[1];
      }
    }
  }
  if (id && /^[a-zA-Z0-9_-]{11}$/.test(id)) return id;
  return null;
}

function extractYouTubePlaylistInfo(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!/^https?:\/\//i.test(trimmed)) return null;
  let u;
  try { u = new URL(trimmed); } catch { return null; }
  const host = u.hostname.toLowerCase().replace(/^www\./, '').replace(/^m\./, '');
  if (host !== 'youtube.com' && host !== 'music.youtube.com' && host !== 'youtu.be') return null;
  const isYtm = host === 'music.youtube.com';

  // YouTube Music browse album/playlist URLs: https://music.youtube.com/browse/MPREb_... or /browse/VLPL...
  const browseMatch = u.pathname.match(/^\/browse\/([a-zA-Z0-9_-]{8,80})/i);
  if (browseMatch) {
    const bid = browseMatch[1];
    if (/^(VL|MPREb_|OLAK5uy_|RDCLAK5uy_|PL)/i.test(bid)) {
      return {
        listId: bid.startsWith('VL') ? bid.slice(2) : bid,
        browseId: /^(VL|MPREb_)/i.test(bid) ? bid : `VL${bid}`,
        isYtm,
      };
    }
  }

  const list = u.searchParams.get('list');
  if (!list || !/^[a-zA-Z0-9_-]{2,80}$/.test(list)) return null;
  // Support standard YT playlists, YTM curated playlists (RDCLAK5uy_, RDAMPL, RDAMVM), albums (OLAK5uy_), and Liked Music (LM)
  if (
    u.pathname === '/playlist' ||
    /^(PL|OLAK5uy_|RDCLAK5uy_|RDAMPL|RDAMVM|UU|LL|FL|EL|LM)/i.test(list)
  ) {
    return { listId: list, browseId: `VL${list}`, isYtm };
  }
  return null;
}

function extractYouTubePlaylistId(raw) {
  return extractYouTubePlaylistInfo(raw)?.listId || null;
}

function parseSpotifyInput(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  // spotify:playlist:ID / spotify:album:ID / spotify:track:ID
  const uriMatch = trimmed.match(/^spotify:(track|album|playlist):([a-zA-Z0-9]{15,30})$/i);
  if (uriMatch) {
    return { kind: uriMatch[1].toLowerCase(), id: uriMatch[2], isShortLink: false, url: `https://open.spotify.com/${uriMatch[1].toLowerCase()}/${uriMatch[2]}` };
  }
  if (!/^https?:\/\//i.test(trimmed)) return null;
  let u;
  try { u = new URL(trimmed); } catch { return null; }
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  if (host === 'spotify.link' || host === 'spoti.fi') {
    return { kind: 'short', id: '', isShortLink: true, url: u.toString() };
  }
  if (host !== 'open.spotify.com' && host !== 'play.spotify.com') return null;
  const parts = u.pathname.split('/').filter(Boolean);
  // Strip optional locale segment like intl-tr, or embed/user/<name>
  let idx = 0;
  if (parts[idx] && /^intl-[a-z-]+$/i.test(parts[idx])) idx++;
  if (parts[idx] && parts[idx].toLowerCase() === 'embed') idx++;
  if (parts[idx] && parts[idx].toLowerCase() === 'user' && parts[idx + 2]) idx += 2;
  const kind = (parts[idx] || '').toLowerCase();
  const id = (parts[idx + 1] || '').split('?')[0];
  if (['track', 'album', 'playlist'].includes(kind) && /^[a-zA-Z0-9]{15,30}$/.test(id)) {
    return { kind, id, isShortLink: false, url: `https://open.spotify.com/${kind}/${id}` };
  }
  return null;
}

function parseIsoDurationSec(iso) {
  if (!iso || typeof iso !== 'string') return 0;
  const m = iso.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i);
  if (!m) return 0;
  return (Number(m[1] || 0) * 3600) + (Number(m[2] || 0) * 60) + Number(m[3] || 0);
}

function parseColonDurationSec(text) {
  if (!text || typeof text !== 'string') return 0;
  const parts = text.trim().split(':').map((n) => Number(n));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return 0;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 0;
}

function parseViewCountText(text) {
  if (!text || typeof text !== 'string') return 0;
  const digits = text.replace(/[^0-9]/g, '');
  const n = Number(digits);
  return Number.isFinite(n) ? n : 0;
}

function containsTerm(normText, term) {
  const normTerm = normalizeTr(term);
  if (!normTerm) return false;
  const padded = ` ${normText} `;
  return padded.includes(` ${normTerm} `);
}

function getQueryTokens(normQuery) {
  const tokens = normQuery.split(' ').filter((t) => t.length >= 2);
  return tokens.length > 0 ? tokens : normQuery.split(' ').filter(Boolean);
}

function matchScore(tokens, normQuery, normTitle, normChannel) {
  if (tokens.length === 0) return 2;
  const haystack = `${normTitle} ${normChannel}`;
  if (haystack.includes(normQuery)) return 2;
  let matched = 0;
  for (const tok of tokens) {
    if (haystack.includes(tok)) matched++;
  }
  if (matched === tokens.length) return 2; // Tüm kelimeler eşleşti (sanatçı + şarkı adı)
  if (tokens.length >= 3 && matched >= Math.ceil(tokens.length * 0.75)) return 1;
  return 0;
}

function rankAndFilterVideos(query, videos) {
  const normQuery = normalizeTr(query);
  const tokens = getQueryTokens(normQuery);
  const embeddable = (videos || []).filter(
    (v) => v && v.videoId && v.embeddable !== false && (!v.privacyStatus || v.privacyStatus === 'public')
  );
  if (embeddable.length === 0) return [];

  // 1) Önce tüm kelimeleri eşleşen videoları ayır (ör. "Tarkan Şımarık" aramasında "Tarkan Dudu" elenir)
  const fullMatches = embeddable.filter((v) => matchScore(tokens, normQuery, normalizeTr(v.title), normalizeTr(v.channel)) === 2);
  const partialMatches = fullMatches.length > 0
    ? fullMatches
    : embeddable.filter((v) => matchScore(tokens, normQuery, normalizeTr(v.title), normalizeTr(v.channel)) >= 1);
  const relevantPool = partialMatches.length > 0 ? partialMatches : embeddable;

  // 2) < 1 dk, > 10 dk ve canlı yayınları ele
  const durationOk = relevantPool.filter(
    (v) => !v.isLive && v.durationSec >= 60 && v.durationSec <= 600
  );

  // 3) Kullanıcı yazmadıysa türev sürümleri ele
  const disallowed = DERIVATIVE_TERMS.filter((term) => !containsTerm(normQuery, term));
  const clean = durationOk.filter((v) => {
    const nt = normalizeTr(v.title);
    return !disallowed.some((term) => containsTerm(nt, term));
  });

  // 4) Kalanlardan en çok izleneni başa al; hiçbiri kalmazsa ilk alakalı sonucu döndür
  if (clean.length > 0) {
    const sortedClean = clean.slice().sort((a, b) => (b.viewCount || 0) - (a.viewCount || 0));
    const seen = new Set(sortedClean.map((v) => v.videoId));
    for (const v of relevantPool) {
      if (!seen.has(v.videoId)) {
        seen.add(v.videoId);
        sortedClean.push(v);
      }
    }
    return sortedClean;
  }

  return relevantPool.slice();
}

function findRadioPreset(raw) {
  const norm = normalizeTr(raw);
  if (!norm) return null;
  for (const r of RADIO_PRESETS) {
    if (normalizeTr(r.id) === norm || normalizeTr(r.name) === norm || r.aliases.some((a) => normalizeTr(a) === norm)) return r;
  }
  for (const r of RADIO_PRESETS) {
    if (r.aliases.some((a) => norm.includes(normalizeTr(a)))) return r;
  }
  return null;
}

function createMusicService(options = {}) {
  const fetchImpl = options.fetchImpl || global.fetch;
  const getApiKey = options.getApiKey || (() => (process.env.YOUTUBE_API_KEY || '').trim());
  const emptyTimeoutMs = options.emptyTimeoutMs ?? EMPTY_ROOM_CLEANUP_MS;

  // 24h search cache & quota state
  const searchCache = new Map(); // normQuery -> { ts, items }
  const userSearchTimestamps = new Map(); // userId -> number[]
  let quotaDay = new Date().toISOString().slice(0, 10);
  let dailySearchCount = 0;

  function ensureQuotaDay() {
    const today = new Date().toISOString().slice(0, 10);
    if (today !== quotaDay) {
      quotaDay = today;
      dailySearchCount = 0;
    }
  }

  function checkUserSearchRate(userId) {
    const now = Date.now();
    let arr = userSearchTimestamps.get(userId);
    if (!arr) { arr = []; userSearchTimestamps.set(userId, arr); }
    const cutoff = now - 60_000;
    while (arr.length > 0 && arr[0] <= cutoff) arr.shift();
    if (arr.length >= USER_SEARCH_LIMIT_PER_MIN) return false;
    arr.push(now);
    return true;
  }

  function getCachedSearch(normQuery) {
    const entry = searchCache.get(normQuery);
    if (!entry) return null;
    if (Date.now() - entry.ts > CACHE_TTL_MS) {
      searchCache.delete(normQuery);
      return null;
    }
    return entry.items;
  }

  function setCachedSearch(normQuery, items) {
    if (searchCache.size >= 500) {
      const oldestKey = searchCache.keys().next().value;
      if (oldestKey) searchCache.delete(oldestKey);
    }
    searchCache.set(normQuery, { ts: Date.now(), items });
  }

  async function ytFetchJson(url) {
    const res = await fetchImpl(url, { headers: { Accept: 'application/json' } });
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      const reason = data?.error?.errors?.[0]?.reason || '';
      if (res.status === 403 && /quota|dailyLimit|rateLimit/i.test(reason)) {
        dailySearchCount = DAILY_SEARCH_LIMIT;
        const err = new Error('QUOTA_EXCEEDED');
        err.code = 'QUOTA_EXCEEDED';
        throw err;
      }
      const err = new Error(`YouTube API hata (${res.status})`);
      err.code = 'YT_API_ERROR';
      throw err;
    }
    return data;
  }

  function mapVideoItem(item) {
    const sn = item.snippet || {};
    const st = item.statistics || {};
    const cd = item.contentDetails || {};
    const status = item.status || {};
    const thumb = sn.thumbnails?.medium?.url || sn.thumbnails?.high?.url || sn.thumbnails?.default?.url || `https://i.ytimg.com/vi/${item.id}/mqdefault.jpg`;
    return {
      source: 'youtube',
      videoId: item.id,
      url: `https://www.youtube.com/watch?v=${item.id}`,
      title: sn.title || 'YouTube Videosu',
      channel: sn.channelTitle || 'YouTube',
      thumbnail: thumb,
      durationSec: parseIsoDurationSec(cd.duration),
      viewCount: Number(st.viewCount || 0),
      isLive: sn.liveBroadcastContent && sn.liveBroadcastContent !== 'none',
      embeddable: status.embeddable !== false,
      privacyStatus: status.privacyStatus || 'public',
    };
  }

  async function fetchVideosDetails(videoIds) {
    const apiKey = getApiKey();
    if (!apiKey || !videoIds.length) return [];
    const params = new URLSearchParams({
      part: 'snippet,statistics,contentDetails,status',
      id: videoIds.slice(0, 15).join(','),
      key: apiKey,
    });
    const data = await ytFetchJson(`https://www.googleapis.com/youtube/v3/videos?${params.toString()}`);
    return (data?.items || []).map(mapVideoItem);
  }

  async function searchYouTubeWeb(query) {
    const url = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}&hl=en&gl=TR`;
    const res = await fetchImpl(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.9',
      },
    });
    if (!res.ok) return [];
    const html = await res.text();
    const m = html.match(/var ytInitialData = (\{.*?\});<\/script>/s);
    if (!m) return [];
    let data;
    try { data = JSON.parse(m[1]); } catch { return []; }
    const sections = data?.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents || [];
    const items = [];
    for (const sec of sections) {
      const arr = sec?.itemSectionRenderer?.contents || [];
      for (const c of arr) {
        const v = c?.videoRenderer;
        if (!v || !v.videoId || !/^[a-zA-Z0-9_-]{11}$/.test(v.videoId)) continue;
        const title = (v.title?.runs || []).map((x) => x.text).join('').trim();
        const channel = v.ownerText?.runs?.[0]?.text || v.longBylineText?.runs?.[0]?.text || 'YouTube';
        const lenTxt = v.lengthText?.simpleText || '';
        const durationSec = parseColonDurationSec(lenTxt);
        const badges = v.badges || [];
        const hasLiveBadge = badges.some((b) => /LIVE/i.test(b?.metadataBadgeRenderer?.label || ''));
        const isLive = hasLiveBadge || durationSec === 0;
        const viewCount = parseViewCountText(v.viewCountText?.simpleText || '');
        const thumb = v.thumbnail?.thumbnails?.slice(-1)?.[0]?.url || `https://i.ytimg.com/vi/${v.videoId}/mqdefault.jpg`;
        items.push({
          source: 'youtube',
          videoId: v.videoId,
          url: `https://www.youtube.com/watch?v=${v.videoId}`,
          title: title || 'YouTube Videosu',
          channel,
          thumbnail: thumb,
          durationSec,
          viewCount,
          isLive,
          embeddable: true,
          privacyStatus: 'public',
        });
        if (items.length >= 18) break;
      }
      if (items.length >= 18) break;
    }
    return items;
  }

  async function searchYouTube(rawQuery, userId) {
    const query = String(rawQuery || '').trim().slice(0, 120);
    if (!query) return { ok: false, error: 'Arama metni yazmalısın.' };
    const normQuery = normalizeTr(query);
    if (!normQuery) return { ok: false, error: 'Geçerli bir arama metni yaz.' };

    // 24 saatlik önbellek — kota harcamaz!
    const cached = getCachedSearch(normQuery);
    if (cached) {
      return { ok: true, fromCache: true, items: cached };
    }

    if (!checkUserSearchRate(userId)) {
      return { ok: false, code: 'RATE_LIMITED', error: 'Dakikada en fazla 5 arama yapabilirsin, biraz bekle.' };
    }

    const apiKey = getApiKey();
    ensureQuotaDay();

    // 1) YOUTUBE_API_KEY tanımlıysa ve günlük 100 kota dolmadıysa resmi YouTube Data API v3 kullan
    if (apiKey && dailySearchCount < DAILY_SEARCH_LIMIT) {
      async function runSearchList(withMusicCategory) {
        dailySearchCount++;
        const params = new URLSearchParams({
          part: 'snippet',
          q: query,
          order: 'relevance',
          maxResults: '15',
          type: 'video',
          videoEmbeddable: 'true',
          key: apiKey,
        });
        if (withMusicCategory) params.set('videoCategoryId', '10');
        const data = await ytFetchJson(`https://www.googleapis.com/youtube/v3/search?${params.toString()}`);
        return (data?.items || []).map((i) => i?.id?.videoId).filter(Boolean);
      }

      try {
        let ids = await runSearchList(true);
        if (ids.length === 0 && dailySearchCount < DAILY_SEARCH_LIMIT) {
          ids = await runSearchList(false);
        }
        if (ids.length > 0) {
          const detailed = await fetchVideosDetails(ids);
          const ranked = rankAndFilterVideos(query, detailed);
          if (ranked.length > 0) {
            setCachedSearch(normQuery, ranked);
            return { ok: true, fromCache: false, engine: 'api-v3', items: ranked };
          }
        }
      } catch (err) {
        if (err.code === 'QUOTA_EXCEEDED' && options.disableWebFallback) {
          return { ok: false, code: 'QUOTA_EXCEEDED', error: 'Günlük arama hakkı bitti, link yapıştırabilirsin.' };
        }
      }
    }

    // 2) API anahtarı yokken veya kota dolunca kullanıcıyı uğraştırmadan yerleşik YouTube aramasıyla devam et
    if (options.disableWebFallback) {
      if (apiKey && dailySearchCount >= DAILY_SEARCH_LIMIT) {
        return { ok: false, code: 'QUOTA_EXCEEDED', error: 'Günlük arama hakkı bitti, link yapıştırabilirsin.' };
      }
      return {
        ok: false,
        code: 'NO_API_KEY',
        error: 'YouTube arama anahtarı (YOUTUBE_API_KEY) tanımlı değil. Doğrudan YouTube linki, ses linki veya /radyo kullanabilirsin.',
      };
    }

    try {
      const webItems = await searchYouTubeWeb(query);
      const ranked = rankAndFilterVideos(query, webItems);
      if (ranked.length === 0) {
        return { ok: false, error: 'Bu aramayla eşleşen şarkı bulunamadı, doğrudan YouTube linki yapıştırabilirsin.' };
      }
      setCachedSearch(normQuery, ranked);
      return { ok: true, fromCache: false, engine: 'web', items: ranked };
    } catch {
      return { ok: false, error: 'Şarkı araması şu an yapılamadı, doğrudan YouTube linki veya /radyo kullanabilirsin.' };
    }
  }

  async function resolveYouTubeLink(videoId) {
    // Link gelirse search.list KESİNLİKLE çağrılmaz!
    const apiKey = getApiKey();
    if (apiKey) {
      try {
        const list = await fetchVideosDetails([videoId]);
        if (list.length > 0) {
          const item = list[0];
          if (!item.embeddable) {
            return { ok: false, error: 'Bu YouTube videosu gömülmeye izin vermiyor.' };
          }
          return { ok: true, track: item };
        }
      } catch {}
    }
    // API anahtarı yokken veya kota dolmuşken oEmbed ile başlık/kanal al (kota harcamaz)
    try {
      const res = await fetchImpl(`https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`)}&format=json`);
      if (res.ok) {
        const oe = await res.json();
        return {
          ok: true,
          track: {
            source: 'youtube',
            videoId,
            url: `https://www.youtube.com/watch?v=${videoId}`,
            title: oe.title || 'YouTube Videosu',
            channel: oe.author_name || 'YouTube',
            thumbnail: oe.thumbnail_url || `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`,
            durationSec: 0,
            viewCount: 0,
            isLive: false,
            embeddable: true,
          },
        };
      }
    } catch {}
    return {
      ok: true,
      track: {
        source: 'youtube',
        videoId,
        url: `https://www.youtube.com/watch?v=${videoId}`,
        title: `YouTube (${videoId})`,
        channel: 'YouTube',
        thumbnail: `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`,
        durationSec: 0,
        viewCount: 0,
        isLive: false,
        embeddable: true,
      },
    };
  }

  async function resolveYouTubePlaylist(playlistId, opts = {}) {
    const isYtm = Boolean(opts.isYtm);
    const browseId = opts.browseId || (playlistId.startsWith('VL') || playlistId.startsWith('MPREb_') ? playlistId : `VL${playlistId}`);
    const providerLabel = isYtm ? 'YouTube Music' : 'YouTube';
    const apiKey = getApiKey();
    if (apiKey && !browseId.startsWith('MPREb_') && !/^RD/i.test(playlistId)) {
      try {
        const params = new URLSearchParams({
          part: 'snippet,contentDetails',
          playlistId,
          maxResults: '50',
          key: apiKey,
        });
        const data = await ytFetchJson(`https://www.googleapis.com/youtube/v3/playlistItems?${params.toString()}`);
        const tracks = [];
        for (const it of data?.items || []) {
          const vid = it?.contentDetails?.videoId || it?.snippet?.resourceId?.videoId;
          if (!vid || !/^[a-zA-Z0-9_-]{11}$/.test(vid)) continue;
          const sn = it.snippet || {};
          if (sn.title === 'Private video' || sn.title === 'Deleted video') continue;
          tracks.push({
            source: 'youtube',
            providerLabel,
            videoId: vid,
            url: `https://www.youtube.com/watch?v=${vid}`,
            title: sn.title || 'YouTube Videosu',
            channel: sn.videoOwnerChannelTitle || sn.channelTitle || providerLabel,
            thumbnail: sn.thumbnails?.medium?.url || `https://i.ytimg.com/vi/${vid}/mqdefault.jpg`,
            durationSec: 0,
            viewCount: 0,
            isLive: false,
            embeddable: true,
          });
        }
        if (tracks.length > 0) return { ok: true, title: isYtm ? 'YouTube Music Playlist' : 'YouTube Playlist', tracks };
      } catch {}
    }

    function extractTextRuns(obj) {
      if (!obj) return '';
      if (typeof obj === 'string') return obj;
      if (typeof obj.simpleText === 'string') return obj.simpleText;
      if (typeof obj.content === 'string') return obj.content;
      if (Array.isArray(obj.runs)) return obj.runs.map((r) => r?.text || '').join('');
      return '';
    }

    async function fetchInnerTubeBrowse(useYtmClient) {
      const endpoint = useYtmClient
        ? 'https://music.youtube.com/youtubei/v1/browse?prettyPrint=false'
        : 'https://www.youtube.com/youtubei/v1/browse?prettyPrint=false';
      const client = useYtmClient
        ? { clientName: 'WEB_REMIX', clientVersion: '1.20250101.01.00', hl: 'en', gl: 'TR' }
        : { clientName: 'WEB', clientVersion: '2.20250101.00.00', hl: 'en', gl: 'TR' };
      const headers = {
        'Content-Type': 'application/json',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      };
      if (useYtmClient) {
        headers.Origin = 'https://music.youtube.com';
        headers.Referer = 'https://music.youtube.com/';
      }
      const res = await fetchImpl(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({ context: { client }, browseId }),
      });
      if (!res.ok) return null;
      const data = await res.json().catch(() => null);
      if (!data) return null;

      const plTitle =
        extractTextRuns(data?.metadata?.playlistMetadataRenderer?.title) ||
        extractTextRuns(data?.header?.musicResponsiveHeaderRenderer?.title) ||
        extractTextRuns(data?.header?.musicDetailHeaderRenderer?.title) ||
        extractTextRuns(data?.header?.musicEditablePlaylistDetailHeaderRenderer?.header?.musicDetailHeaderRenderer?.title) ||
        (isYtm ? 'YouTube Music Playlist' : 'YouTube Playlist');

      const tracks = [];
      const seen = new Set();

      function pushTrack(vid, title, channel, durationSec = 0) {
        if (!vid || !/^[a-zA-Z0-9_-]{11}$/.test(vid) || seen.has(vid)) return;
        seen.add(vid);
        tracks.push({
          source: 'youtube',
          providerLabel,
          videoId: vid,
          url: `https://www.youtube.com/watch?v=${vid}`,
          title: (title || 'YouTube Videosu').trim(),
          channel: (channel || providerLabel).trim(),
          thumbnail: `https://i.ytimg.com/vi/${vid}/mqdefault.jpg`,
          durationSec: Number(durationSec) || 0,
          viewCount: 0,
          isLive: false,
          embeddable: true,
        });
      }

      function walk(o) {
        if (!o || typeof o !== 'object' || tracks.length >= MAX_QUEUE_LEN) return;
        // YouTube Music responsive track row
        if (o.musicResponsiveListItemRenderer) {
          const r = o.musicResponsiveListItemRenderer;
          const vid =
            r.playlistItemData?.videoId ||
            r.overlay?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer?.playNavigationEndpoint?.watchEndpoint?.videoId ||
            r.navigationEndpoint?.watchEndpoint?.videoId ||
            r.flexColumns?.[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs?.[0]?.navigationEndpoint?.watchEndpoint?.videoId;
          if (vid && /^[a-zA-Z0-9_-]{11}$/.test(vid)) {
            const title = extractTextRuns(r.flexColumns?.[0]?.musicResponsiveListItemFlexColumnRenderer?.text);
            const subRuns = r.flexColumns?.[1]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs || [];
            const channel = subRuns.find((x) => x.text && x.text.trim() && x.text.trim() !== '•')?.text || providerLabel;
            const durText = extractTextRuns(r.fixedColumns?.[0]?.musicResponsiveListItemFixedColumnRenderer?.text);
            pushTrack(vid, title, channel, parseColonDurationSec(durText));
          }
          return;
        }
        if (o.lockupViewModel && /^[a-zA-Z0-9_-]{11}$/.test(o.lockupViewModel.contentId || '')) {
          const lv = o.lockupViewModel;
          const meta = lv.metadata?.lockupMetadataViewModel || {};
          const title = meta.title?.content || 'YouTube Videosu';
          const rows = meta.metadata?.contentMetadataViewModel?.metadataRows || [];
          const channel = rows?.[0]?.metadataParts?.[0]?.text?.content || providerLabel;
          pushTrack(lv.contentId, title, channel, 0);
          return;
        }
        if (o.playlistVideoRenderer && /^[a-zA-Z0-9_-]{11}$/.test(o.playlistVideoRenderer.videoId || '')) {
          const v = o.playlistVideoRenderer;
          if (v.isPlayable !== false) {
            pushTrack(
              v.videoId,
              extractTextRuns(v.title),
              extractTextRuns(v.shortBylineText) || providerLabel,
              Number(v.lengthSeconds || 0)
            );
          }
          return;
        }
        if (o.playlistPanelVideoRenderer && /^[a-zA-Z0-9_-]{11}$/.test(o.playlistPanelVideoRenderer.videoId || '')) {
          const v = o.playlistPanelVideoRenderer;
          pushTrack(
            v.videoId,
            extractTextRuns(v.title),
            extractTextRuns(v.shortBylineText) || extractTextRuns(v.longBylineText) || providerLabel,
            parseColonDurationSec(extractTextRuns(v.lengthText))
          );
          return;
        }
        if (Array.isArray(o)) for (const x of o) walk(x);
        else for (const x of Object.values(o)) walk(x);
      }

      walk(data);
      return tracks.length > 0 ? { ok: true, title: plTitle, tracks } : null;
    }

    try {
      const preferYtm = isYtm || browseId.startsWith('MPREb_') || /^(RDCLAK5uy_|OLAK5uy_)/i.test(playlistId);
      const first = await fetchInnerTubeBrowse(preferYtm);
      if (first) return first;
      const second = await fetchInnerTubeBrowse(!preferYtm);
      if (second) return second;
      return { ok: false, error: 'Playlist boş, gizli veya okunamadı.' };
    } catch {
      return { ok: false, error: 'Playlist şu an yüklenemedi.' };
    }
  }

  async function resolveSearchQueryInternal(rawQuery) {
    const query = String(rawQuery || '').trim().slice(0, 140);
    if (!query) return null;
    const normQuery = normalizeTr(query);
    if (normQuery) {
      const cached = getCachedSearch(normQuery);
      if (cached && cached.length > 0) return cached;
    }
    try {
      const webItems = await searchYouTubeWeb(query);
      const ranked = rankAndFilterVideos(query, webItems);
      if (ranked.length > 0) {
        if (normQuery) setCachedSearch(normQuery, ranked);
        return ranked;
      }
      if (webItems.length > 0) {
        if (normQuery) setCachedSearch(normQuery, webItems);
        return webItems;
      }
    } catch {}
    return null;
  }

  async function resolveSpotifyLink(spInfo) {
    let info = spInfo;
    if (info.isShortLink) {
      try {
        const redir = await fetchImpl(info.url, {
          redirect: 'follow',
          headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
        });
        const resolved = parseSpotifyInput(redir.url);
        if (!resolved || resolved.isShortLink) {
          return { ok: false, error: 'Kısa Spotify bağlantısı çözümlenemedi.' };
        }
        info = resolved;
      } catch {
        return { ok: false, error: 'Spotify bağlantısına ulaşılamadı.' };
      }
    }

    const headers = {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      'Accept-Language': 'tr-TR,tr;q=0.9,en-US;q=0.8,en;q=0.7',
    };

    try {
      const embedUrl = `https://open.spotify.com/embed/${info.kind}/${info.id}`;
      const res = await fetchImpl(embedUrl, { headers });
      if (res.ok) {
        const html = await res.text();
        const m = html.match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/i);
        if (m) {
          const nextData = JSON.parse(m[1]);
          const entity = nextData?.props?.pageProps?.state?.data?.entity;
          if (entity) {
            const title = String(entity.name || entity.title || 'Spotify').trim();
            const cover =
              entity.coverArt?.sources?.[0]?.url ||
              entity.visualIdentity?.image?.[0]?.url ||
              '';

            if (info.kind === 'track') {
              const artists = Array.isArray(entity.artists)
                ? entity.artists.map((a) => a?.name).filter(Boolean).join(', ')
                : String(entity.subtitle || '').trim();
              const durSec = Math.round(Number(entity.duration || 0) / 1000);
              return {
                ok: true,
                kind: 'track',
                title,
                items: [{
                  title,
                  artist: artists,
                  durationSec: durSec,
                  thumbnail: cover,
                  query: artists ? `${artists} - ${title}` : title,
                }],
              };
            }

            const rawList = Array.isArray(entity.trackList) ? entity.trackList : [];
            const items = [];
            for (const tr of rawList) {
              if (!tr || !tr.title) continue;
              const tTitle = String(tr.title).trim();
              const tArtist = String(tr.subtitle || '').replace(/\u00a0/g, ' ').trim();
              const durSec = Math.round(Number(tr.duration || 0) / 1000);
              items.push({
                title: tTitle,
                artist: tArtist,
                durationSec: durSec,
                thumbnail: cover,
                query: tArtist ? `${tArtist} - ${tTitle}` : tTitle,
              });
              if (items.length >= MAX_QUEUE_LEN) break;
            }
            if (items.length > 0) {
              return { ok: true, kind: info.kind, title, items };
            }
          }
        }
      }
    } catch {}

    // Fallback for single tracks via Spotify oEmbed
    if (info.kind === 'track') {
      try {
        const oeRes = await fetchImpl(`https://open.spotify.com/oembed?url=${encodeURIComponent(info.url)}`, { headers });
        if (oeRes.ok) {
          const oe = await oeRes.json();
          const tTitle = String(oe.title || '').trim();
          if (tTitle) {
            return {
              ok: true,
              kind: 'track',
              title: tTitle,
              items: [{
                title: tTitle,
                artist: '',
                durationSec: 0,
                thumbnail: oe.thumbnail_url || '',
                query: tTitle,
              }],
            };
          }
        }
      } catch {}
    }

    return { ok: false, error: 'Spotify içeriği okunamadı (liste gizli veya geçersiz olabilir).' };
  }

  // ---- PER-VOICE-ROOM STATE MANAGER ----
  const rooms = new Map(); // `${serverId}:${channelId}` -> RoomMusicState
  const roomKey = (serverId, channelId) => `${serverId}:${channelId}`;

  function getOrCreateRoom(serverId, channelId) {
    const k = roomKey(serverId, channelId);
    let r = rooms.get(k);
    if (!r) {
      r = {
        key: k,
        serverId,
        channelId,
        status: 'idle', // 'idle' | 'playing' | 'paused'
        current: null,
        queue: [],
        startedAt: 0,
        pausedAtSec: 0,
        endTimer: null,
        emptyTimer: null,
      };
      rooms.set(k, r);
    }
    return r;
  }

  function clearEndTimer(r) {
    if (r.endTimer) {
      clearTimeout(r.endTimer);
      r.endTimer = null;
    }
  }

  function clearEmptyTimer(r) {
    if (r.emptyTimer) {
      clearTimeout(r.emptyTimer);
      r.emptyTimer = null;
    }
  }

  function computePositionSec(r, now = Date.now()) {
    if (!r.current || r.status === 'idle') return 0;
    if (r.status === 'paused') return Math.max(0, r.pausedAtSec || 0);
    const elapsed = Math.max(0, (now - r.startedAt) / 1000);
    const pos = (r.pausedAtSec || 0) + elapsed;
    if (r.current.durationSec > 0) return Math.min(r.current.durationSec, pos);
    return pos;
  }

  function serializeTrack(t) {
    if (!t) return null;
    return {
      instanceId: t.instanceId,
      source: t.source,
      providerLabel: t.providerLabel || null,
      videoId: t.videoId || null,
      url: t.url,
      title: t.title,
      channel: t.channel || '',
      thumbnail: t.thumbnail || '',
      durationSec: t.durationSec || 0,
      viewCount: t.viewCount || 0,
      isLive: Boolean(t.isLive),
      requestedBy: t.requestedBy || '',
      hasNextCandidate: Array.isArray(t.candidates) && t.candidateIndex + 1 < t.candidates.length,
      candidateIndex: t.candidateIndex || 0,
      candidateCount: Array.isArray(t.candidates) ? t.candidates.length : 1,
    };
  }

  function serializeRoom(r) {
    const now = Date.now();
    return {
      serverId: r.serverId,
      channelId: r.channelId,
      status: r.status,
      serverNow: now,
      startedAt: r.startedAt,
      pausedAtSec: r.pausedAtSec,
      positionSec: computePositionSec(r, now),
      current: serializeTrack(r.current),
      queue: r.queue.map(serializeTrack),
    };
  }

  function scheduleTrackEnd(r, onBroadcast) {
    clearEndTimer(r);
    if (r.status !== 'playing' || !r.current || r.current.isLive) return;
    const dur = Number(r.current.durationSec || 0);
    if (dur <= 0) return;
    const pos = computePositionSec(r);
    const remMs = Math.max(1200, Math.round((dur - pos) * 1000) + 1200);
    const expectedId = r.current.instanceId;
    r.endTimer = setTimeout(() => {
      r.endTimer = null;
      if (r.current && r.current.instanceId === expectedId && r.status === 'playing') {
        advanceToNext(r, onBroadcast);
      }
    }, remMs);
  }

  async function hydratePendingTrack(track) {
    if (!track || track.videoId || !track.pendingSearchQuery) return Boolean(track && track.videoId);
    if (track._resolvingPromise) return track._resolvingPromise;
    track._resolvingPromise = (async () => {
      const items = await resolveSearchQueryInternal(track.pendingSearchQuery);
      if (!items || items.length === 0) return false;
      const chosen = items[0];
      track.videoId = chosen.videoId;
      track.url = chosen.url;
      track.durationSec = chosen.durationSec || track.durationSec || 0;
      track.viewCount = chosen.viewCount || 0;
      track.thumbnail = chosen.thumbnail || track.thumbnail || '';
      track.candidates = items.slice(0, 6).map((c) => ({ ...c, providerLabel: track.providerLabel || 'Spotify' }));
      track.candidateIndex = 0;
      track.pendingSearchQuery = null;
      return true;
    })().finally(() => {
      track._resolvingPromise = null;
    });
    return track._resolvingPromise;
  }

  function preResolveUpcomingQueue(r) {
    if (!r || !Array.isArray(r.queue)) return;
    let count = 0;
    for (const item of r.queue) {
      if (item && !item.videoId && item.pendingSearchQuery) {
        hydratePendingTrack(item).catch(() => {});
        count++;
        if (count >= 2) break;
      }
    }
  }

  function startTrackNow(r, track, onBroadcast) {
    clearEndTimer(r);
    r.current = {
      ...track,
      instanceId: crypto.randomBytes(6).toString('hex'),
    };
    r.status = 'playing';
    r.startedAt = Date.now();
    r.pausedAtSec = 0;
    scheduleTrackEnd(r, onBroadcast);
    onBroadcast(r);
    preResolveUpcomingQueue(r);
  }

  function advanceToNext(r, onBroadcast) {
    clearEndTimer(r);
    if (r._advancing) return;
    while (r.queue.length > 0) {
      const next = r.queue.shift();
      if (next.pendingSearchQuery && !next.videoId) {
        r._advancing = true;
        hydratePendingTrack(next)
          .then((ok) => {
            r._advancing = false;
            if (ok && next.videoId) {
              startTrackNow(r, next, onBroadcast);
            } else {
              advanceToNext(r, onBroadcast);
            }
          })
          .catch(() => {
            r._advancing = false;
            advanceToNext(r, onBroadcast);
          });
        return;
      }
      startTrackNow(r, next, onBroadcast);
      return;
    }
    r.current = null;
    r.status = 'idle';
    r.startedAt = 0;
    r.pausedAtSec = 0;
    onBroadcast(r);
  }

  function enqueueOrPlay(serverId, channelId, track, onBroadcast) {
    const r = getOrCreateRoom(serverId, channelId);
    clearEmptyTimer(r);
    if (!r.current || r.status === 'idle') {
      startTrackNow(r, track, onBroadcast);
      return { queued: false, state: serializeRoom(r) };
    }
    if (r.queue.length >= MAX_QUEUE_LEN) {
      return { error: `Sıra dolu (en fazla ${MAX_QUEUE_LEN} parça).` };
    }
    r.queue.push({ ...track, instanceId: crypto.randomBytes(6).toString('hex') });
    onBroadcast(r);
    return { queued: true, position: r.queue.length, state: serializeRoom(r) };
  }

  async function handlePlayInput(serverId, channelId, rawInput, userId, requesterName, onBroadcast) {
    const input = String(rawInput || '').trim();
    if (!input) return { ok: false, error: 'Şarkı adı veya link yaz: /play <şarkı veya link>' };

    // 0a) Spotify track / album / playlist linki mi?
    const spInfo = parseSpotifyInput(input);
    if (spInfo) {
      if (!spInfo.url.startsWith('spotify:')) {
        const vCheck = validateExternalHttpUrl(spInfo.url);
        if (!vCheck.ok) return vCheck;
      }
      const spRes = await resolveSpotifyLink(spInfo);
      if (!spRes.ok) return spRes;

      if (spRes.items.length === 1 && spRes.kind === 'track') {
        const one = spRes.items[0];
        const ytItems = await resolveSearchQueryInternal(one.query);
        if (!ytItems || ytItems.length === 0) {
          return { ok: false, error: `"${one.query}" YouTube üzerinde bulunamadı.` };
        }
        const chosen = ytItems[0];
        const track = {
          ...chosen,
          providerLabel: 'Spotify',
          title: one.artist ? `${one.artist} - ${one.title}` : (one.title || chosen.title),
          channel: one.artist || chosen.channel,
          requestedBy: requesterName,
          candidates: ytItems.slice(0, 8).map((c) => ({ ...c, providerLabel: 'Spotify' })),
          candidateIndex: 0,
        };
        const q = enqueueOrPlay(serverId, channelId, track, onBroadcast);
        if (q.error) return { ok: false, error: q.error };
        return { ok: true, queued: q.queued, track: serializeTrack(track) };
      }

      // Spotify Playlist / Album: ilk parçayı hemen çözüp başlat, kalanları sıraya diz + arka planda ön-çözümle!
      const r = getOrCreateRoom(serverId, channelId);
      clearEmptyTimer(r);
      let added = 0;
      let startedFirst = false;

      for (let idx = 0; idx < spRes.items.length; idx++) {
        const spItem = spRes.items[idx];
        const displayTitle = spItem.artist ? `${spItem.artist} - ${spItem.title}` : spItem.title;
        if (!r.current || r.status === 'idle') {
          const ytItems = await resolveSearchQueryInternal(spItem.query);
          if (!ytItems || ytItems.length === 0) continue;
          const chosen = ytItems[0];
          r.current = {
            ...chosen,
            providerLabel: 'Spotify',
            title: displayTitle || chosen.title,
            channel: spItem.artist || chosen.channel,
            requestedBy: requesterName,
            candidates: ytItems.slice(0, 6).map((c) => ({ ...c, providerLabel: 'Spotify' })),
            candidateIndex: 0,
            instanceId: crypto.randomBytes(6).toString('hex'),
          };
          r.status = 'playing';
          r.startedAt = Date.now();
          r.pausedAtSec = 0;
          scheduleTrackEnd(r, onBroadcast);
          startedFirst = true;
          added++;
        } else if (r.queue.length < MAX_QUEUE_LEN) {
          r.queue.push({
            source: 'youtube',
            providerLabel: 'Spotify',
            videoId: null,
            url: spInfo.url,
            title: displayTitle,
            channel: spItem.artist || 'Spotify',
            thumbnail: spItem.thumbnail || '',
            durationSec: spItem.durationSec || 0,
            viewCount: 0,
            isLive: false,
            embeddable: true,
            requestedBy: requesterName,
            pendingSearchQuery: spItem.query,
            candidates: [],
            candidateIndex: 0,
            instanceId: crypto.randomBytes(6).toString('hex'),
          });
          added++;
        } else {
          break;
        }
      }
      if (added === 0) {
        return { ok: false, error: 'Spotify listesindeki parçalar YouTube üzerinde eşleştirilemedi.' };
      }
      onBroadcast(r);
      preResolveUpcomingQueue(r);
      return {
        ok: true,
        isPlaylist: true,
        playlistTitle: `Spotify: ${spRes.title}`,
        addedCount: added,
        queued: !startedFirst,
        track: serializeTrack(r.current),
      };
    }

    // 0b) YouTube / YouTube Music Playlist linki mi? (Tüm şarkıları sıraya diz!)
    const plInfo = extractYouTubePlaylistInfo(input);
    if (plInfo) {
      const vCheck = validateExternalHttpUrl(input);
      if (!vCheck.ok) return vCheck;
      const plRes = await resolveYouTubePlaylist(plInfo.listId, plInfo);
      if (!plRes.ok) return plRes;
      const r = getOrCreateRoom(serverId, channelId);
      clearEmptyTimer(r);
      let added = 0;
      let startedFirst = false;
      for (const item of plRes.tracks) {
        const track = { ...item, requestedBy: requesterName, candidates: [item], candidateIndex: 0 };
        if (!r.current || r.status === 'idle') {
          r.current = { ...track, instanceId: crypto.randomBytes(6).toString('hex') };
          r.status = 'playing';
          r.startedAt = Date.now();
          r.pausedAtSec = 0;
          scheduleTrackEnd(r, onBroadcast);
          startedFirst = true;
          added++;
        } else if (r.queue.length < MAX_QUEUE_LEN) {
          r.queue.push({ ...track, instanceId: crypto.randomBytes(6).toString('hex') });
          added++;
        } else {
          break;
        }
      }
      onBroadcast(r);
      return { ok: true, isPlaylist: true, playlistTitle: plRes.title, addedCount: added, queued: !startedFirst, track: serializeTrack(r.current) };
    }

    // 1) YouTube / YouTube Music tek parça linki mi? (search.list ÇAĞIRMA!)
    const ytId = extractYouTubeVideoId(input);
    if (ytId) {
      const vCheck = validateExternalHttpUrl(input);
      if (!vCheck.ok) return vCheck;
      const res = await resolveYouTubeLink(ytId);
      if (!res.ok) return res;
      const isYtmTrack = /music\.youtube\.com/i.test(input);
      const track = {
        ...res.track,
        providerLabel: isYtmTrack ? 'YouTube Music' : 'YouTube',
        requestedBy: requesterName,
        candidates: [res.track],
        candidateIndex: 0,
      };
      const q = enqueueOrPlay(serverId, channelId, track, onBroadcast);
      if (q.error) return { ok: false, error: q.error };
      return { ok: true, queued: q.queued, track: serializeTrack(track) };
    }

    // 2) Başka bir http/https linki mi? (doğrudan ses dosyası veya radyo)
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(input)) {
      const vCheck = validateExternalHttpUrl(input);
      if (!vCheck.ok) return vCheck;
      const isDirectAudio = AUDIO_EXT_RE.test(vCheck.parsed.pathname);
      const baseName = decodeURIComponent(path.basename(vCheck.parsed.pathname) || vCheck.parsed.hostname).slice(0, 64);
      const track = {
        source: isDirectAudio ? 'audio' : 'radio',
        videoId: null,
        url: vCheck.url,
        title: baseName || vCheck.parsed.hostname,
        channel: vCheck.parsed.hostname,
        thumbnail: '',
        durationSec: 0,
        viewCount: 0,
        isLive: !isDirectAudio,
        requestedBy: requesterName,
        candidates: [],
        candidateIndex: 0,
      };
      const q = enqueueOrPlay(serverId, channelId, track, onBroadcast);
      if (q.error) return { ok: false, error: q.error };
      return { ok: true, queued: q.queued, track: serializeTrack(track) };
    }

    // 3) Şarkı adıyla YouTube Data API v3 araması -> en popüleri seç
    const sRes = await searchYouTube(input, userId);
    if (!sRes.ok) return sRes;
    const candidates = sRes.items.slice(0, 10);
    const chosen = candidates[0];
    const track = { ...chosen, requestedBy: requesterName, candidates, candidateIndex: 0 };
    const q = enqueueOrPlay(serverId, channelId, track, onBroadcast);
    if (q.error) return { ok: false, error: q.error };
    return { ok: true, queued: q.queued, fromCache: sRes.fromCache, track: serializeTrack(track) };
  }

  function handleRadioInput(serverId, channelId, rawInput, requesterName, onBroadcast) {
    const input = String(rawInput || '').trim();
    if (!input) {
      const names = RADIO_PRESETS.map((r) => r.name).join(', ');
      return { ok: false, error: `Radyo adı veya link yaz. Hazır radyolar: ${names}` };
    }
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(input)) {
      const vCheck = validateExternalHttpUrl(input);
      if (!vCheck.ok) return vCheck;
      const track = {
        source: 'radio',
        videoId: null,
        url: vCheck.url,
        title: vCheck.parsed.hostname,
        channel: 'Canlı Radyo',
        thumbnail: '',
        durationSec: 0,
        viewCount: 0,
        isLive: true,
        requestedBy: requesterName,
        candidates: [],
        candidateIndex: 0,
      };
      const q = enqueueOrPlay(serverId, channelId, track, onBroadcast);
      if (q.error) return { ok: false, error: q.error };
      return { ok: true, queued: q.queued, track: serializeTrack(track) };
    }

    const preset = findRadioPreset(input);
    if (!preset) {
      const names = RADIO_PRESETS.map((r) => r.id).join(', ');
      return { ok: false, error: `Radyo bulunamadı. Hazır adlar: ${names} veya doğrudan https:// yayın linki yaz.` };
    }
    const track = {
      source: 'radio',
      videoId: null,
      url: preset.url,
      title: preset.name,
      channel: 'Canlı Radyo',
      thumbnail: '',
      durationSec: 0,
      viewCount: 0,
      isLive: true,
      requestedBy: requesterName,
      candidates: [],
      candidateIndex: 0,
    };
    const q = enqueueOrPlay(serverId, channelId, track, onBroadcast);
    if (q.error) return { ok: false, error: q.error };
    return { ok: true, queued: q.queued, track: serializeTrack(track) };
  }

  function handlePickSearchResult(serverId, channelId, item, requesterName, onBroadcast) {
    if (!item || !item.videoId || !/^[a-zA-Z0-9_-]{11}$/.test(item.videoId)) {
      return { ok: false, error: 'Geçersiz seçim.' };
    }
    const track = {
      source: 'youtube',
      videoId: item.videoId,
      url: `https://www.youtube.com/watch?v=${item.videoId}`,
      title: String(item.title || 'YouTube Videosu').slice(0, 140),
      channel: String(item.channel || 'YouTube').slice(0, 80),
      thumbnail: String(item.thumbnail || `https://i.ytimg.com/vi/${item.videoId}/mqdefault.jpg`),
      durationSec: Number(item.durationSec || 0),
      viewCount: Number(item.viewCount || 0),
      isLive: false,
      requestedBy: requesterName,
      candidates: [item],
      candidateIndex: 0,
    };
    const q = enqueueOrPlay(serverId, channelId, track, onBroadcast);
    if (q.error) return { ok: false, error: q.error };
    return { ok: true, queued: q.queued, track: serializeTrack(track) };
  }

  function pause(serverId, channelId, onBroadcast) {
    const r = rooms.get(roomKey(serverId, channelId));
    if (!r || !r.current || r.status !== 'playing') return { ok: false, error: 'Şu an çalan parça yok.' };
    r.pausedAtSec = computePositionSec(r);
    r.status = 'paused';
    clearEndTimer(r);
    onBroadcast(r);
    return { ok: true };
  }

  function resume(serverId, channelId, onBroadcast) {
    const r = rooms.get(roomKey(serverId, channelId));
    if (!r || !r.current || r.status !== 'paused') return { ok: false, error: 'Duraklatılmış parça yok.' };
    r.status = 'playing';
    r.startedAt = Date.now();
    scheduleTrackEnd(r, onBroadcast);
    onBroadcast(r);
    return { ok: true };
  }

  function skip(serverId, channelId, onBroadcast) {
    const r = rooms.get(roomKey(serverId, channelId));
    if (!r || !r.current) return { ok: false, error: 'Atlanacak parça yok.' };
    advanceToNext(r, onBroadcast);
    return { ok: true };
  }

  function wrongSong(serverId, channelId, onBroadcast) {
    const r = rooms.get(roomKey(serverId, channelId));
    if (!r || !r.current) return { ok: false, error: 'Şu an çalan parça yok.' };
    const cands = r.current.candidates || [];
    const nextIdx = (r.current.candidateIndex || 0) + 1;
    if (nextIdx >= cands.length) {
      return { ok: false, error: 'Bu arama için listede başka sonuç kalmadı.' };
    }
    const nextItem = cands[nextIdx];
    const nextTrack = {
      ...nextItem,
      requestedBy: r.current.requestedBy,
      candidates: cands,
      candidateIndex: nextIdx,
    };
    startTrackNow(r, nextTrack, onBroadcast);
    return { ok: true, track: serializeTrack(r.current) };
  }

  function stop(serverId, channelId, onBroadcast) {
    const r = rooms.get(roomKey(serverId, channelId));
    if (!r) return { ok: true };
    clearEndTimer(r);
    clearEmptyTimer(r);
    r.current = null;
    r.queue = [];
    r.status = 'idle';
    r.startedAt = 0;
    r.pausedAtSec = 0;
    onBroadcast(r);
    return { ok: true };
  }

  function reportTrackEnded(serverId, channelId, instanceId, onBroadcast) {
    const r = rooms.get(roomKey(serverId, channelId));
    if (!r || !r.current || r.status !== 'playing') return false;
    if (r.current.instanceId !== instanceId) return false; // Sunucu sıradakine sadece 1 kez geçer!
    advanceToNext(r, onBroadcast);
    return true;
  }

  function reportTrackError(serverId, channelId, instanceId, onBroadcast, onNotice) {
    const r = rooms.get(roomKey(serverId, channelId));
    if (!r || !r.current || r.current.instanceId !== instanceId) return false;
    const failedTitle = r.current.title;
    const cands = r.current.candidates || [];
    const nextIdx = (r.current.candidateIndex || 0) + 1;
    if (nextIdx < cands.length) {
      const nextItem = cands[nextIdx];
      const nextTrack = {
        ...nextItem,
        requestedBy: r.current.requestedBy,
        candidates: cands,
        candidateIndex: nextIdx,
      };
      onNotice?.(`"${failedTitle}" oynatılamadı, listedeki sonraki sonuç deneniyor...`);
      startTrackNow(r, nextTrack, onBroadcast);
      return true;
    }
    onNotice?.(`"${failedTitle}" oynatılamadı (gömülmüyor veya erişilemiyor), sıradaki parçaya geçiliyor.`);
    advanceToNext(r, onBroadcast);
    return true;
  }

  function updateTrackDuration(serverId, channelId, instanceId, durationSec, onBroadcast) {
    const r = rooms.get(roomKey(serverId, channelId));
    if (!r || !r.current || r.current.instanceId !== instanceId) return;
    const d = Math.round(Number(durationSec) || 0);
    if (d > 0 && r.current.durationSec === 0 && !r.current.isLive) {
      r.current.durationSec = d;
      scheduleTrackEnd(r, onBroadcast);
      onBroadcast(r);
    }
  }

  function onVoiceChannelMembersChanged(serverId, channelId, humanCount, onBroadcast) {
    const r = rooms.get(roomKey(serverId, channelId));
    if (!r) return;
    if (humanCount > 0) {
      clearEmptyTimer(r);
      return;
    }
    if (r.status === 'idle' && r.queue.length === 0) return;
    if (r.emptyTimer) return;
    r.emptyTimer = setTimeout(() => {
      r.emptyTimer = null;
      clearEndTimer(r);
      r.current = null;
      r.queue = [];
      r.status = 'idle';
      r.startedAt = 0;
      r.pausedAtSec = 0;
      onBroadcast(r);
    }, emptyTimeoutMs);
  }

  function getRoomSnapshot(serverId, channelId) {
    const r = rooms.get(roomKey(serverId, channelId));
    if (!r) {
      return {
        serverId,
        channelId,
        status: 'idle',
        serverNow: Date.now(),
        startedAt: 0,
        pausedAtSec: 0,
        positionSec: 0,
        current: null,
        queue: [],
      };
    }
    return serializeRoom(r);
  }

  function getServerBots(serverId) {
    const bots = [];
    for (const r of rooms.values()) {
      if (r.serverId === serverId && r.status !== 'idle' && r.current) {
        bots.push({
          channelId: r.channelId,
          status: r.status,
          title: r.current.title,
          source: r.current.source,
          durationSec: r.current.durationSec || 0,
          queueLength: r.queue.length,
        });
      }
    }
    return bots;
  }

  function cleanupServer(serverId) {
    for (const [k, r] of rooms.entries()) {
      if (r.serverId === serverId) {
        clearEndTimer(r);
        clearEmptyTimer(r);
        rooms.delete(k);
      }
    }
  }

  function destroy() {
    for (const r of rooms.values()) {
      clearEndTimer(r);
      clearEmptyTimer(r);
    }
    rooms.clear();
  }

  return {
    RADIO_PRESETS,
    searchYouTube,
    resolveYouTubeLink,
    resolveYouTubePlaylist,
    handlePlayInput,
    handleRadioInput,
    handlePickSearchResult,
    pause,
    resume,
    skip,
    wrongSong,
    stop,
    reportTrackEnded,
    reportTrackError,
    updateTrackDuration,
    onVoiceChannelMembersChanged,
    getRoomSnapshot,
    getServerBots,
    cleanupServer,
    destroy,
    getQuotaStats: () => {
      ensureQuotaDay();
      return { day: quotaDay, used: dailySearchCount, limit: DAILY_SEARCH_LIMIT, cacheSize: searchCache.size };
    },
  };
}

module.exports = {
  createMusicService,
  normalizeTr,
  validateExternalHttpUrl,
  extractYouTubeVideoId,
  extractYouTubePlaylistId,
  extractYouTubePlaylistInfo,
  parseSpotifyInput,
  parseIsoDurationSec,
  rankAndFilterVideos,
  findRadioPreset,
  RADIO_PRESETS,
};

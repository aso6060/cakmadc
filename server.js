const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const { WebSocketServer } = require('ws');
const {
  createDatabase,
  resolveDataDir,
  PERM_VIEW_HISTORY,
  PERM_SEND_MESSAGES,
  PERM_MANAGE_CHANNELS,
  PERM_MANAGE_SERVER,
  PERM_KICK_MEMBERS,
  PERM_MANAGE_INVITES,
  PERM_DELETE_SERVER,
} = require('./db');
const { createMusicService } = require('./music');
const { createCloudSync } = require('./cloud-sync');

const DEFAULT_PORT = Number(process.env.PORT) || 3000;
const DEFAULT_HOST = process.env.HOST || '0.0.0.0';
const MAX_PEERS_PER_CHANNEL = Number(process.env.MAX_PEERS) || 12;
const MAX_CHANNELS = 25;
const PAGE_SIZE = 50;
const MAX_AVATAR_BYTES = 140 * 1024;
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

const SAFE_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif']);
const sanitizeName = (r) => (typeof r === 'string' ? r.trim().replace(/\s+/g, ' ').slice(0, 24) : '') || 'Misafir';
const sanitizeTitle = (r) => (typeof r === 'string' ? r.trim().replace(/\s+/g, ' ').slice(0, 28) : '');
const sanitizeAvatar = (r) => (typeof r === 'string' && r.startsWith('data:image/') && r.length <= MAX_AVATAR_BYTES ? r : '');
const sanitizeId = (r) => (typeof r === 'string' ? r.trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48) : '');
const sanitizeFilename = (raw) => {
  const base = String(raw || 'dosya').replace(/[\\/:*?"<>|\r\n]/g, '_').trim().slice(0, 90);
  return base || 'dosya';
};

function slugify(name) {
  const map = { ç: 'c', ğ: 'g', ı: 'i', İ: 'i', ö: 'o', ş: 's', ü: 'u' };
  const s = name
    .toLowerCase()
    .replace(/[çğıİöşü]/g, (c) => map[c] || c)
    .replace(/[^a-z0-9\s-_]/g, '')
    .replace(/[\s_]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
  return s || `ch-${crypto.randomBytes(2).toString('hex')}`;
}

function extractBearerToken(req) {
  const auth = String(req.headers['authorization'] || '');
  if (auth.toLowerCase().startsWith('bearer ')) return auth.slice(7).trim();
  return String(req.headers['x-session-token'] || req.query.token || '').trim();
}

function detectMentionForUser(text, userName, replyAuthorId, targetUserId) {
  if (replyAuthorId && targetUserId && replyAuthorId === targetUserId) return true;
  if (!text || typeof text !== 'string') return false;
  const lower = text.toLocaleLowerCase('tr-TR');
  if (/(?:^|\s)@(?:herkes|everyone)(?=$|[\s.,!?:;'"()\]])/i.test(lower)) return true;
  const cleanName = String(userName || '').trim().toLocaleLowerCase('tr-TR');
  if (!cleanName) return false;
  const escaped = cleanName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?:^|\\s)@${escaped}(?=$|[\\s.,!?:;'"()\\]])`, 'i');
  return re.test(lower);
}

function serializeMember(m) {
  return {
    id: m.id,
    name: m.name,
    avatar: m.avatar,
    role: m.roleName || 'Üye',
    isOwner: Boolean(m.isOwner),
    channelId: m.channelId || null,
    muted: m.muted,
    deafened: m.deafened,
    camOn: m.camOn,
    screenOn: m.screenOn,
    speaking: m.speaking,
    camStreamId: m.camStreamId || null,
    screenStreamId: m.screenStreamId || null,
    activity: m.activity || null,
    joinedAt: m.joinedAt,
  };
}

const sendJson = (ws, p) => {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(p));
};

const MUTATING_STORE_METHODS = new Set([
  'registerUser',
  'revokeSession',
  'updateUserProfile',
  'setUserLastLocation',
  'createNewServer',
  'createChannel',
  'deleteChannel',
  'reorderChannels',
  'getOrCreateDm',
  'updateServerMeta',
  'kickMember',
  'leaveServer',
  'deleteServer',
  'createInvite',
  'revokeInvite',
  'redeemInvite',
  'createMessage',
  'editMessage',
  'forwardMessage',
  'createPollMessage',
  'votePoll',
  'closePoll',
  'deleteMessage',
  'markChannelRead',
  'toggleReaction',
  'togglePinMessage',
  'saveMessageForUser',
  'unsaveMessageForUser',
  'saveAttachmentRecord',
  'setUserPublicKey',
  'upsertE2eeKeyEnvelope',
  'deleteUserServerE2eeKeys',
  'restoreClientBackup',
]);

function createSeseGelServer(options = {}) {
  const dataDir = resolveDataDir(options.dataDir);
  const cloudSync = options.cloudSync || createCloudSync({
    dataDir,
    databaseUrl: options.databaseUrl !== undefined ? options.databaseUrl : process.env.DATABASE_URL,
    adapter: options.cloudSyncAdapter || null,
  });
  const rawStore = createDatabase({ dataDir });
  cloudSync.attachStore(rawStore);
  const store = cloudSync.enabled
    ? new Proxy(rawStore, {
        get(target, prop, receiver) {
          const val = Reflect.get(target, prop, receiver);
          if (typeof val === 'function' && MUTATING_STORE_METHODS.has(String(prop))) {
            return function (...args) {
              const res = val.apply(target, args);
              cloudSync.markDirty();
              return res;
            };
          }
          return val;
        },
      })
    : rawStore;
  const music = createMusicService({
    fetchImpl: options.fetchImpl,
    getApiKey: options.getYoutubeApiKey,
    emptyTimeoutMs: options.musicEmptyTimeoutMs,
  });

  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Session-Token, X-Server-Id, X-File-Name, X-File-Type');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (req.path !== '/yt-embed.html') {
      res.setHeader('X-Frame-Options', 'DENY');
    }
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
  });
  app.use(
    express.static(path.join(__dirname, 'public'), {
      etag: false,
      maxAge: 0,
      setHeaders: (res, filePath) => {
        if (/\.(html|js|css)$/i.test(filePath)) {
          res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
        }
      },
    })
  );

  // Live sockets by userId: tracks viewed server AND voice server independently!
  const liveUsers = new Map(); // userId -> UserConn

  // In-memory sliding-window rate limiter (spam & brute-force protection)
  const rateBuckets = new Map(); // key -> number[]
  function checkRateLimit(key, maxCount, windowMs) {
    const now = Date.now();
    let arr = rateBuckets.get(key);
    if (!arr) { arr = []; rateBuckets.set(key, arr); }
    const cutoff = now - windowMs;
    while (arr.length > 0 && arr[0] <= cutoff) arr.shift();
    if (arr.length >= maxCount) return false;
    arr.push(now);
    return true;
  }
  const rlPruneTimer = setInterval(() => {
    const cutoff = Date.now() - 120_000;
    for (const [k, arr] of rateBuckets.entries()) {
      if (arr.length === 0 || arr[arr.length - 1] < cutoff) rateBuckets.delete(k);
    }
  }, 60_000);
  if (typeof rlPruneTimer.unref === 'function') rlPruneTimer.unref();

  function getClientIp(req) {
    const xf = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    return xf || req.socket?.remoteAddress || 'unknown';
  }

  function serializeConnForServer(conn, serverId, metaOverride = null) {
    const srv = metaOverride || store.getServer(serverId);
    const isOwner = srv ? srv.owner_id === conn.user.id : false;
    const inThisVoice = Boolean(conn.voiceServerId === serverId && conn.voiceChannelId);
    return serializeMember({
      id: conn.user.id,
      name: conn.user.name,
      avatar: conn.user.avatar || '',
      roleName: isOwner ? 'Kurucu' : 'Üye',
      isOwner,
      channelId: inThisVoice ? conn.voiceChannelId : null,
      muted: conn.muted,
      deafened: conn.deafened,
      camOn: inThisVoice ? conn.camOn : false,
      screenOn: inThisVoice ? conn.screenOn : false,
      speaking: inThisVoice ? conn.speaking : false,
      camStreamId: inThisVoice ? conn.camStreamId : null,
      screenStreamId: inThisVoice ? conn.screenStreamId : null,
      activity: conn.activity || null,
      joinedAt: conn.connectedAt,
    });
  }

  function getOnlineServerMembers(serverId) {
    const srv = store.getServer(serverId);
    if (!srv) return [];
    const dbMembers = store.getServerMembers(serverId);
    const out = [];
    for (const m of dbMembers) {
      const conn = liveUsers.get(m.id);
      if (!conn) continue;
      const inThisVoice = Boolean(conn.voiceServerId === serverId && conn.voiceChannelId);
      out.push(serializeMember({
        id: m.id,
        name: conn.user.name,
        avatar: conn.user.avatar || '',
        roleName: m.role_name,
        isOwner: m.id === srv.owner_id,
        channelId: inThisVoice ? conn.voiceChannelId : null,
        muted: conn.muted,
        deafened: conn.deafened,
        camOn: inThisVoice ? conn.camOn : false,
        screenOn: inThisVoice ? conn.screenOn : false,
        speaking: inThisVoice ? conn.speaking : false,
        camStreamId: inThisVoice ? conn.camStreamId : null,
        screenStreamId: inThisVoice ? conn.screenStreamId : null,
        activity: conn.activity || null,
        joinedAt: m.joined_at,
      }));
    }
    return out;
  }

  function getRegisteredServerMembers(serverId) {
    const srv = store.getServer(serverId);
    if (!srv) return [];
    return store.getServerMembers(serverId).map((m) => {
      const conn = liveUsers.get(m.id);
      const inThisVoice = Boolean(conn && conn.voiceServerId === serverId && conn.voiceChannelId);
      return {
        id: m.id,
        name: conn ? conn.user.name : m.name,
        avatar: conn ? (conn.user.avatar || '') : (m.avatar || ''),
        role: m.role_name,
        isOwner: m.id === srv.owner_id,
        online: Boolean(conn),
        channelId: inThisVoice ? conn.voiceChannelId : null,
        muted: conn ? conn.muted : false,
        deafened: conn ? conn.deafened : false,
        camOn: inThisVoice ? conn.camOn : false,
        screenOn: inThisVoice ? conn.screenOn : false,
        speaking: inThisVoice ? conn.speaking : false,
        camStreamId: inThisVoice ? (conn.camStreamId || null) : null,
        screenStreamId: inThisVoice ? (conn.screenStreamId || null) : null,
        activity: conn ? (conn.activity || null) : null,
        joinedAt: m.joined_at,
        lastSeenAt: m.last_seen_at || m.joined_at,
      };
    });
  }

  function broadcastRoom(serverId, payload, excludeId = null, viewOnly = false) {
    if (!serverId) return;
    const msg = JSON.stringify(payload);
    for (const [id, conn] of liveUsers.entries()) {
      if (id === excludeId || conn.ws.readyState !== 1) continue;
      const matches = viewOnly
        ? conn.viewServerId === serverId
        : (conn.viewServerId === serverId || conn.voiceServerId === serverId);
      if (matches) conn.ws.send(msg);
    }
  }

  const voiceChannelStartedAt = new Map(); // `${serverId}:${channelId}` -> startedAt ms

  function getServerVoiceDurations(serverId) {
    const out = {};
    if (!serverId) return out;
    const prefix = `${serverId}:`;
    for (const [k, ts] of voiceChannelStartedAt.entries()) {
      if (k.startsWith(prefix)) out[k.slice(prefix.length)] = ts;
    }
    return out;
  }

  function syncVoiceChannelDuration(serverId, channelId, humanCount) {
    if (!serverId || !channelId) return;
    const key = `${serverId}:${channelId}`;
    let changed = false;
    if (humanCount > 0 && !voiceChannelStartedAt.has(key)) {
      voiceChannelStartedAt.set(key, Date.now());
      changed = true;
    } else if (humanCount === 0 && voiceChannelStartedAt.has(key)) {
      voiceChannelStartedAt.delete(key);
      changed = true;
    }
    if (changed) {
      broadcastRoom(serverId, {
        type: 'voice-durations-updated',
        serverId,
        voiceDurations: getServerVoiceDurations(serverId),
      });
    }
  }

  function countServerVoiceTotal(serverId) {
    if (!serverId) return 0;
    let total = 0;
    for (const conn of liveUsers.values()) {
      if (conn.voiceServerId === serverId && conn.voiceChannelId) total++;
    }
    return total;
  }

  function getUserServersVoiceCounts(userId) {
    const out = {};
    if (!userId) return out;
    for (const s of store.getUserServers(userId)) {
      const cnt = countServerVoiceTotal(s.id);
      if (cnt > 0) out[s.id] = cnt;
    }
    return out;
  }

  function broadcastServerVoiceActivity(serverId) {
    if (!serverId) return;
    const voiceCount = countServerVoiceTotal(serverId);
    const payload = JSON.stringify({ type: 'server-voice-activity', serverId, voiceCount });
    for (const m of store.getServerMembers(serverId)) {
      const conn = liveUsers.get(m.id);
      if (conn && conn.ws.readyState === 1) conn.ws.send(payload);
    }
  }

  function countVoiceHumans(serverId, channelId) {
    if (!serverId || !channelId) return 0;
    let count = 0;
    for (const conn of liveUsers.values()) {
      if (conn.voiceServerId === serverId && conn.voiceChannelId === channelId) count++;
    }
    return count;
  }

  function broadcastVoiceChannel(serverId, channelId, payload) {
    if (!serverId || !channelId) return;
    const msg = JSON.stringify(payload);
    for (const conn of liveUsers.values()) {
      if (conn.voiceServerId === serverId && conn.voiceChannelId === channelId && conn.ws.readyState === 1) {
        conn.ws.send(msg);
      }
    }
  }

  function broadcastMusicRoom(r) {
    const snap = music.getRoomSnapshot(r.serverId, r.channelId);
    broadcastVoiceChannel(r.serverId, r.channelId, { type: 'music-state', ...snap });
    broadcastRoom(r.serverId, {
      type: 'music-bots-updated',
      serverId: r.serverId,
      bots: music.getServerBots(r.serverId),
    });
  }

  function notifyVoiceMusic(serverId, channelId, message) {
    broadcastVoiceChannel(serverId, channelId, { type: 'music-notice', serverId, channelId, message });
  }

  function notifyWatcherCount(serverId, targetId) {
    if (!serverId || !targetId) return;
    const target = liveUsers.get(targetId);
    if (!target || target.voiceServerId !== serverId || !target.voiceChannelId) return;
    let count = 0;
    for (const conn of liveUsers.values()) {
      if (
        conn.user.id !== targetId &&
        conn.watchingPeerId === targetId &&
        conn.voiceServerId === serverId &&
        conn.voiceChannelId === target.voiceChannelId
      ) {
        count++;
      }
    }
    sendJson(target.ws, { type: 'watchers-updated', serverId, count });
  }

  function leaveVoiceForConn(conn) {
    if (!conn || !conn.voiceServerId || !conn.voiceChannelId) return false;
    const prevSrv = conn.voiceServerId;
    const prevCh = conn.voiceChannelId;
    const prevWatch = conn.watchingPeerId;
    conn.voiceServerId = null;
    conn.voiceChannelId = null;
    conn.watchingPeerId = null;
    conn.camOn = false;
    conn.screenOn = false;
    conn.speaking = false;
    conn.camStreamId = null;
    conn.screenStreamId = null;

    if (prevWatch) notifyWatcherCount(prevSrv, prevWatch);
    for (const other of liveUsers.values()) {
      if (other.voiceServerId === prevSrv && other.watchingPeerId === conn.user.id) {
        other.watchingPeerId = null;
      }
    }
    broadcastRoom(
      prevSrv,
      {
        type: 'member-moved',
        serverId: prevSrv,
        member: serializeConnForServer(conn, prevSrv),
        fromChannelId: prevCh,
        toChannelId: null,
      },
      conn.user.id
    );
    const remCount = countVoiceHumans(prevSrv, prevCh);
    syncVoiceChannelDuration(prevSrv, prevCh, remCount);
    broadcastServerVoiceActivity(prevSrv);
    music.onVoiceChannelMembersChanged(prevSrv, prevCh, remCount, broadcastMusicRoom);
    return true;
  }

  function broadcastPresenceToUserServers(userId, isOnline) {
    const userServers = store.getUserServers(userId);
    const conn = liveUsers.get(userId);
    for (const srv of userServers) {
      if (isOnline && conn) {
        broadcastRoom(srv.id, { type: 'member-joined', serverId: srv.id, member: serializeConnForServer(conn, srv.id) }, userId);
      } else {
        broadcastRoom(srv.id, { type: 'member-left', serverId: srv.id, peerId: userId }, userId);
      }
    }
  }

  // ---- AUTH ENDPOINTS ----
  app.post('/api/auth/register', express.json({ limit: '256kb' }), (req, res) => {
    if (!checkRateLimit(`reg:${getClientIp(req)}`, 15, 60_000)) {
      return res.status(429).json({ ok: false, code: 'RATE_LIMITED', error: 'Çok fazla deneme. Lütfen biraz bekle.' });
    }
    const name = sanitizeName(req.body?.name);
    const avatar = sanitizeAvatar(req.body?.avatar);
    try {
      const { user, sessionToken } = store.registerUser(name, avatar);
      res.json({
        ok: true,
        userId: user.id,
        sessionToken,
        user: { id: user.id, name: user.name, avatar: user.avatar },
      });
    } catch {
      res.status(500).json({ ok: false, error: 'Hesap oluşturulamadı.' });
    }
  });

  app.post('/api/auth/logout', express.json({ limit: '16kb' }), (req, res) => {
    const token = extractBearerToken(req) || String(req.body?.sessionToken || '').trim();
    if (token) store.revokeSession(token);
    res.json({ ok: true });
  });

  // Render Free disk sıfırlanırsa istemcinin kendi PC'sindeki yedeği sunucuya geri yükler (var olan hesabı/sunucuyu asla ezmez)
  app.post('/api/auth/restore-backup', express.json({ limit: '5mb' }), (req, res) => {
    if (!checkRateLimit(`rst:${getClientIp(req)}`, 15, 60_000)) {
      return res.status(429).json({ ok: false, error: 'Çok fazla deneme, biraz bekle.' });
    }
    const r = store.restoreClientBackup({
      userId: req.body?.userId,
      sessionToken: req.body?.sessionToken,
      name: req.body?.name,
      avatar: req.body?.avatar,
      servers: req.body?.servers,
      messagesByChannel: req.body?.messagesByChannel,
      savedMessages: req.body?.savedMessages,
      lastServerId: req.body?.lastServerId || null,
      lastChannelId: req.body?.lastChannelId || null,
    });
    if (!r.ok) return res.status(403).json(r);
    res.json(r);
  });

  app.get('/api/me', (req, res) => {
    const user = store.verifySession(extractBearerToken(req));
    if (!user) return res.status(401).json({ ok: false, code: 'UNAUTHORIZED', error: 'Geçersiz oturum.' });
    res.json({
      ok: true,
      user: { id: user.id, name: user.name, avatar: user.avatar },
      servers: store.getUserServers(user.id),
      lastServerId: user.last_server_id || null,
      lastChannelId: user.last_channel_id || null,
    });
  });

  // ---- FILE UPLOAD & DOWNLOAD ----
  app.post('/api/upload', (req, res, next) => {
    const cl = Number(req.headers['content-length'] || 0);
    if (cl > MAX_UPLOAD_BYTES) {
      return res.status(413).json({ ok: false, error: 'Dosya en fazla 25 MB olabilir.' });
    }
    next();
  }, express.raw({ type: '*/*', limit: '25mb' }), (req, res) => {
    const user = store.verifySession(extractBearerToken(req));
    if (!user) return res.status(401).json({ ok: false, error: 'Oturum gerekli.' });
    if (!checkRateLimit(`up:${user.id}`, 15, 60_000)) {
      return res.status(429).json({ ok: false, code: 'RATE_LIMITED', error: 'Çok hızlı dosya yüklüyorsun. Lütfen bekle.' });
    }
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) return res.status(400).json({ ok: false, error: 'Dosya boş.' });
    if (req.body.length > MAX_UPLOAD_BYTES) return res.status(413).json({ ok: false, error: 'Dosya en fazla 25 MB olabilir.' });

    const serverId = sanitizeId(req.headers['x-server-id']);
    const mem = store.hasServerPerm(serverId, user.id, PERM_SEND_MESSAGES);
    if (!mem.ok) return res.status(403).json({ ok: false, error: mem.reason });

    let rawName = 'dosya';
    try { rawName = decodeURIComponent(String(req.headers['x-file-name'] || 'dosya')); } catch {}
    const name = sanitizeFilename(rawName);
    const mime = String(req.headers['x-file-type'] || 'application/octet-stream').split(';')[0].trim().slice(0, 80) || 'application/octet-stream';
    const isImage = SAFE_IMAGE_MIMES.has(mime.toLowerCase());
    const id = crypto.randomBytes(8).toString('hex');
    const diskPath = path.join(store.uploadsDir, `${id}.bin`);
    const url = `/api/files/${id}/${encodeURIComponent(name)}`;
    try {
      fs.writeFileSync(diskPath, req.body);
      store.saveAttachmentRecord({ id, serverId, uploaderId: user.id, name, mime, size: req.body.length, isImage, url, diskPath });
      res.json({ ok: true, id, name, size: req.body.length, mime, isImage, url });
    } catch {
      res.status(500).json({ ok: false, error: 'Dosya kaydedilemedi.' });
    }
  });

  app.get('/api/files/:fileId/:filename', (req, res) => {
    const id = String(req.params.fileId || '');
    if (!/^[a-f0-9]{8,24}$/.test(id)) return res.sendStatus(400);
    const meta = store.getAttachment(id);
    const diskPath = meta ? meta.disk_path : path.join(store.uploadsDir, `${id}.bin`);
    if (!fs.existsSync(diskPath)) return res.status(404).send('Dosya bulunamadı.');
    const dlName = sanitizeFilename(meta ? meta.name : req.params.filename);
    const mime = meta ? meta.mime : 'application/octet-stream';
    const isInline = meta ? Boolean(meta.is_image) && req.query.dl !== '1' : false;
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Type', isInline ? mime : 'application/octet-stream');
    res.setHeader('Content-Disposition', `${isInline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(dlName)}`);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    fs.createReadStream(diskPath).pipe(res);
  });

  // ---- AUTHORIZED MESSAGE HISTORY HTTP ENDPOINT ----
  app.get('/api/servers/:serverId/channels/:channelId/messages', (req, res) => {
    const user = store.verifySession(extractBearerToken(req));
    if (!user) return res.status(401).json({ ok: false, code: 'UNAUTHORIZED', error: 'Geçersiz oturum.' });
    const serverId = sanitizeId(req.params.serverId);
    const channelId = sanitizeId(req.params.channelId) || 'genel';
    const auth = store.canAccessChannel(serverId, user.id, channelId, PERM_VIEW_HISTORY);
    if (!auth.ok) return res.status(403).json({ ok: false, code: 'FORBIDDEN', error: auth.reason });

    const limit = Math.max(1, Math.min(100, Number(req.query.limit) || PAGE_SIZE));
    if (req.query.afterSeq != null) {
      return res.json({ ok: true, mode: 'missed', messages: store.getMissedMessages(serverId, channelId, Number(req.query.afterSeq) || 0, 200) });
    }
    if (req.query.beforeSeq != null) {
      return res.json({ ok: true, mode: 'older', ...store.getOlderMessages(serverId, channelId, Number(req.query.beforeSeq) || 0, limit) });
    }
    return res.json({ ok: true, mode: 'recent', ...store.getRecentMessages(serverId, channelId, limit) });
  });

  app.get('/api/health', (_req, res) => {
    let online = liveUsers.size, inVoice = 0;
    for (const conn of liveUsers.values()) {
      if (conn.voiceChannelId) inVoice++;
    }
    const dbStats = store.getStats();
    res.json({
      ok: true,
      app: 'ÇakmaDC-Cloud',
      storage: cloudSync.enabled ? 'sqlite+postgres-sync' : 'sqlite',
      cloudSync: cloudSync.getStatus(),
      dataDir: store.dataDir,
      groups: dbStats.servers,
      users: dbStats.users,
      messages: dbStats.messages,
      attachments: dbStats.attachments,
      online,
      inVoice,
      uptimeSec: Math.floor(process.uptime()),
    });
  });

  let cachedCfIce = null;
  let cachedCfIceUntil = 0;

  async function getCloudflareTurnServers() {
    const keyId = String(process.env.CF_TURN_KEY_ID || '').trim();
    const apiToken = String(process.env.CF_TURN_API_TOKEN || '').trim();
    if (!keyId || !apiToken) return null;
    const now = Date.now();
    if (cachedCfIce && now < cachedCfIceUntil) return cachedCfIce;
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 5000);
      const r = await fetch(
        `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ ttl: 86400 }),
          signal: ctrl.signal,
        }
      );
      clearTimeout(t);
      if (!r.ok) return cachedCfIce || null;
      const data = await r.json();
      const raw = data?.iceServers;
      const list = Array.isArray(raw) ? raw : (raw && typeof raw === 'object' ? [raw] : null);
      if (list && list.length > 0) {
        cachedCfIce = list;
        cachedCfIceUntil = now + 12 * 3600 * 1000;
        return list;
      }
    } catch {}
    return cachedCfIce || null;
  }

  app.get('/api/ice-config', async (_req, res) => {
    const iceServers = [
      { urls: 'stun:stun.cloudflare.com:3478' },
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
      { urls: 'stun:stun.nextcloud.com:443' },
    ];
    const cfServers = await getCloudflareTurnServers();
    if (cfServers) {
      for (const s of cfServers) iceServers.push(s);
    }
    if (process.env.TURN_URL) {
      const t = { urls: process.env.TURN_URL.split(',').map((u) => u.trim()).filter(Boolean) };
      if (process.env.TURN_USER) t.username = process.env.TURN_USER;
      if (process.env.TURN_PASS) t.credential = process.env.TURN_PASS;
      iceServers.push(t);
    }
    res.json({
      iceServers,
      turnEnabled: Boolean(cfServers || process.env.TURN_URL),
      maxPeersPerChannel: MAX_PEERS_PER_CHANNEL,
    });
  });

  app.get('/davet/:code', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
  app.get('/oda/:roomId', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

  const server = http.createServer(app);
  server.on('connection', (sock) => sock.setNoDelay(true));
  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 2 * 1024 * 1024, perMessageDeflate: false });

  wss.on('connection', (ws, req) => {
    req.socket?.setNoDelay?.(true);
    ws.isAlive = true;

    let selfUser = null; // { id, name, avatar, ... }
    let selfConn = null; // reference to liveUsers entry

    const detachSocket = () => {
      if (selfUser && selfConn && liveUsers.get(selfUser.id)?.ws === ws) {
        leaveVoiceForConn(selfConn);
        liveUsers.delete(selfUser.id);
        broadcastPresenceToUserServers(selfUser.id, false);
      }
      if (selfConn) {
        selfConn.viewServerId = null;
        selfConn.viewTextChannelId = null;
      }
    };

    const enterServerRoom = (serverId, requestedTextChId = null, lastSeq = 0, muted = null, deafened = null, jumpMessageId = null, initialUnreads = null) => {
      if (!selfUser || !selfConn) return false;
      const userServers = store.getUserServers(selfUser.id);
      const targetSrvMeta = userServers.find((s) => s.id === serverId);
      if (!targetSrvMeta) return false;

      // IMPORTANT: Do NOT leave voice when switching viewed server! Voice persists in selfConn.voiceServerId.
      const { textChannels, voiceChannels } = store.getServerChannels(serverId);
      const activeTextCh =
        textChannels.find((c) => c.id === requestedTextChId) ||
        textChannels.find((c) => c.id === selfUser.last_channel_id) ||
        textChannels[0] ||
        { id: 'genel', name: 'genel', type: 'text', locked: true };

      selfConn.viewServerId = serverId;
      selfConn.viewTextChannelId = activeTextCh.id;
      if (typeof muted === 'boolean' && !selfConn.voiceChannelId) selfConn.muted = muted;
      if (typeof deafened === 'boolean' && !selfConn.voiceChannelId) selfConn.deafened = deafened;

      store.setUserLastLocation(selfUser.id, serverId, activeTextCh.id);
      selfUser = store.getUser(selfUser.id) || selfUser;
      selfConn.user = selfUser;

      const auth = store.canAccessChannel(serverId, selfUser.id, activeTextCh.id, PERM_VIEW_HISTORY);
      let history = { messages: [], hasMore: false, oldestSeq: null, latestSeq: null };
      let missedMessages = null;
      let resolvedJumpId = null;
      let readInfo = { lastReadSeq: 0, latestSeq: 0, count: 0, firstUnreadMsgId: null };
      if (auth.ok) {
        readInfo = store.getChannelReadInfo(selfUser.id, serverId, activeTextCh.id);
        if (jumpMessageId) {
          const around = store.getMessagesAround(serverId, activeTextCh.id, jumpMessageId);
          if (around.ok) {
            history = around;
            resolvedJumpId = around.targetId;
          } else {
            history = store.getRecentMessages(serverId, activeTextCh.id, PAGE_SIZE);
          }
        } else if (Number(lastSeq) > 0) {
          missedMessages = store.getMissedMessages(serverId, activeTextCh.id, Number(lastSeq), 200);
          history = store.getRecentMessages(serverId, activeTextCh.id, PAGE_SIZE);
        } else if (readInfo.count > 0 && readInfo.firstUnreadMsgId) {
          const around = store.getMessagesAround(serverId, activeTextCh.id, readInfo.firstUnreadMsgId, 20, 80);
          history = around.ok ? around : store.getRecentMessages(serverId, activeTextCh.id, PAGE_SIZE);
        } else {
          history = store.getRecentMessages(serverId, activeTextCh.id, PAGE_SIZE);
        }
      }

      const onlineMembers = getOnlineServerMembers(serverId);
      const registeredMembers = getRegisteredServerMembers(serverId);
      const voiceSrv = selfConn.voiceServerId ? store.getServer(selfConn.voiceServerId) : null;
      const pinnedMessages = auth.ok ? store.getPinnedMessages(serverId, activeTextCh.id) : [];
      const savedMessages = store.getSavedMessages(selfUser.id);

      sendJson(ws, {
        type: 'server-snapshot',
        selfId: selfUser.id,
        user: { id: selfUser.id, name: selfUser.name, avatar: selfUser.avatar },
        servers: userServers,
        groupId: targetSrvMeta.id,
        serverName: targetSrvMeta.name,
        serverIcon: targetSrvMeta.icon,
        isOwner: targetSrvMeta.isOwner,
        isDm: Boolean(targetSrvMeta.isDm),
        dmPeerId: targetSrvMeta.dmPeerId || null,
        role: targetSrvMeta.roleName,
        textChannels,
        activeTextChannelId: activeTextCh.id,
        channels: voiceChannels,
        members: onlineMembers,
        registeredMembers,
        voiceState: selfConn.voiceServerId && selfConn.voiceChannelId
          ? {
              serverId: selfConn.voiceServerId,
              serverName: voiceSrv ? voiceSrv.name : '',
              channelId: selfConn.voiceChannelId,
            }
          : null,
        chatHistory: history.messages,
        hasMoreHistory: history.hasMore,
        oldestSeq: history.oldestSeq,
        latestSeq: history.latestSeq,
        missedMessages,
        pinnedMessages,
        savedMessages,
        jumpMessageId: resolvedJumpId,
        lastReadSeq: readInfo.lastReadSeq,
        firstUnreadMsgId: readInfo.firstUnreadMsgId,
        unreadCount: readInfo.count,
        e2ee: {
          initialized: store.hasServerE2eeInitialized(serverId),
          myEnvelopes: store.getUserServerKeyEnvelopes(serverId, selfUser.id),
          memberPubKeys: store.getServerMemberPublicKeys(serverId),
        },
        musicBots: music.getServerBots(serverId),
        voiceDurations: getServerVoiceDurations(serverId),
        serverVoiceCounts: getUserServersVoiceCounts(selfUser.id),
        initialUnreads: initialUnreads || undefined,
        serverNow: Date.now(),
        maxPeersPerChannel: MAX_PEERS_PER_CHANNEL,
      });
      return true;
    };

    const sendNoServers = (notice = '') => {
      if (selfConn) {
        leaveVoiceForConn(selfConn);
        selfConn.viewServerId = null;
        selfConn.viewTextChannelId = null;
      }
      if (!selfUser) return;
      sendJson(ws, {
        type: 'no-servers',
        selfId: selfUser.id,
        user: { id: selfUser.id, name: selfUser.name, avatar: selfUser.avatar },
        servers: [],
        notice,
      });
    };

    ws.on('pong', () => { ws.isAlive = true; });

    ws.on('message', (raw, isBinary) => {
      ws.isAlive = true;
      if (isBinary) {
        if (!selfUser || !selfConn || !selfConn.voiceServerId || !selfConn.voiceChannelId) return;
        const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
        if (buf.length < 10) return;
        const magic = buf.toString('ascii', 0, 4);
        if (magic !== 'CDA1' && magic !== 'CDV1' && magic !== 'CDS1') return;

        const idBuf = Buffer.from(selfUser.id, 'utf8');
        const out = Buffer.allocUnsafe(5 + idBuf.length + (buf.length - 4));
        out.write(magic, 0, 4, 'ascii');
        out.writeUInt8(idBuf.length, 4);
        idBuf.copy(out, 5);
        buf.copy(out, 5 + idBuf.length, 4);

        const maxBuf = magic === 'CDV1' ? 768 * 1024 : magic === 'CDS1' ? 131072 : 65536;
        const vSrv = selfConn.voiceServerId;
        const vCh = selfConn.voiceChannelId;
        for (const [id, m] of liveUsers.entries()) {
          if (id === selfUser.id || m.voiceServerId !== vSrv || m.voiceChannelId !== vCh || m.ws.readyState !== 1) continue;
          if ((magic === 'CDV1' || magic === 'CDS1') && m.watchingPeerId !== selfUser.id) continue;
          if (m.ws.bufferedAmount < maxBuf) m.ws.send(out, { binary: true });
        }
        return;
      }

      let data;
      try { data = JSON.parse(raw.toString()); } catch { return; }
      if (!data || typeof data.type !== 'string') return;

      if (data.type === 'ping') { sendJson(ws, { type: 'pong', t: data.t, serverNow: Date.now() }); return; }

      // ---- AUTHENTICATION (hello) ----
      if (data.type === 'hello') {
        const user = store.verifySession(data.sessionToken);
        if (!user) {
          sendJson(ws, { type: 'auth-invalid', message: 'Oturum geçersiz veya süresi dolmuş.' });
          try { ws.close(4003, 'auth-invalid'); } catch {}
          return;
        }

        // Kick any previous duplicate socket for the SAME userId
        const prev = liveUsers.get(user.id);
        if (prev && prev.ws !== ws) {
          leaveVoiceForConn(prev);
          try {
            if (prev.ws.readyState === 1) {
              prev.ws.send(JSON.stringify({ type: 'replaced' }));
              prev.ws.close(4001, 'replaced');
            } else {
              prev.ws.terminate();
            }
          } catch {}
        }

        selfUser = user;
        selfConn = {
          ws,
          user,
          viewServerId: null,
          viewTextChannelId: null,
          voiceServerId: null,
          voiceChannelId: null,
          watchingPeerId: null,
          muted: Boolean(data.muted),
          deafened: Boolean(data.deafened),
          camOn: false,
          screenOn: false,
          speaking: false,
          camStreamId: null,
          screenStreamId: null,
          connectedAt: Date.now(),
        };
        liveUsers.set(user.id, selfConn);

        // If opening with a pending invite code, redeem it first!
        let invitedServerId = null;
        if (typeof data.inviteCode === 'string' && data.inviteCode.trim()) {
          const r = store.redeemInvite(data.inviteCode, user.id);
          if (r.ok) {
            invitedServerId = r.server.id;
            broadcastRoom(r.server.id, { type: 'registered-members-updated', serverId: r.server.id, registeredMembers: getRegisteredServerMembers(r.server.id) }, user.id);
          } else {
            sendJson(ws, { type: 'error', message: r.error });
          }
        }

        broadcastPresenceToUserServers(user.id, true);

        const userServers = store.getUserServers(user.id);
        if (userServers.length === 0) {
          sendNoServers();
          return;
        }

        // Pick server: invited -> requested -> last_server_id -> first server!
        const reqSrvId = sanitizeId(data.serverId);
        const pickId =
          (invitedServerId && userServers.some((s) => s.id === invitedServerId) && invitedServerId) ||
          (reqSrvId && userServers.some((s) => s.id === reqSrvId) && reqSrvId) ||
          (user.last_server_id && userServers.some((s) => s.id === user.last_server_id) && user.last_server_id) ||
          userServers[0].id;

        const reqTextCh = pickId === reqSrvId ? sanitizeId(data.textChannelId) : null;
        const reqLastSeq = pickId === reqSrvId ? Number(data.lastSeq) || 0 : 0;
        const initialUnreads = store.getUnreadCountsForUser(user.id, data.readMap);
        enterServerRoom(pickId, reqTextCh, reqLastSeq, data.muted, data.deafened, null, initialUnreads);
        return;
      }

      if (!selfUser || !selfConn) {
        sendJson(ws, { type: 'auth-invalid', message: 'Önce oturum açmalısın.' });
        return;
      }

      // ---- SERVER MANAGEMENT (AVAILABLE EVEN WITH 0 SERVERS) ----
      if (data.type === 'e2ee-register-key') {
        const pubKey = typeof data.pubKey === 'string' ? data.pubKey.trim() : '';
        if (store.setUserPublicKey(selfUser.id, pubKey)) {
          const srvs = store.getUserServers(selfUser.id);
          for (const s of srvs) {
            const members = store.getServerMembers(s.id);
            for (const m of members) {
              if (m.id === selfUser.id) continue;
              const conn = liveUsers.get(m.id);
              if (conn && conn.ws.readyState === 1) {
                sendJson(conn.ws, {
                  type: 'e2ee-member-pubkey',
                  serverId: s.id,
                  userId: selfUser.id,
                  pubKey,
                });
              }
            }
          }
        }
        return;
      }

      if (data.type === 'e2ee-publish-envelopes') {
        if (!checkRateLimit(`e2ee:${selfUser.id}`, 40, 60_000)) return;
        const targetSid = sanitizeId(data.serverId) || selfConn.viewServerId;
        if (!targetSid || !store.hasServerPerm(targetSid, selfUser.id, PERM_VIEW_HISTORY).ok) return;
        const list = Array.isArray(data.envelopes) ? data.envelopes.slice(0, 100) : [];
        for (const env of list) {
          const targetUid = sanitizeId(env?.targetUserId);
          if (!targetUid) continue;
          const savedEnv = store.upsertE2eeKeyEnvelope({
            serverId: targetSid,
            targetUserId: targetUid,
            keyVersion: env.keyVersion || 1,
            senderId: selfUser.id,
            senderPubKey: env.senderPubKey,
            iv: env.iv,
            wrappedKey: env.wrappedKey,
          });
          if (savedEnv) {
            const conn = liveUsers.get(targetUid);
            if (conn && conn.ws.readyState === 1) {
              sendJson(conn.ws, {
                type: 'e2ee-key-envelope',
                serverId: targetSid,
                envelope: {
                  serverId: targetSid,
                  userId: targetUid,
                  keyVersion: Number(env.keyVersion) || 1,
                  senderId: selfUser.id,
                  senderPubKey: env.senderPubKey,
                  iv: env.iv,
                  wrappedKey: env.wrappedKey,
                },
              });
            }
          }
        }
        return;
      }

      if (data.type === 'e2ee-request-key') {
        if (!checkRateLimit(`e2req:${selfUser.id}`, 20, 60_000)) return;
        const targetSid = sanitizeId(data.serverId) || selfConn.viewServerId;
        if (!targetSid || !store.hasServerPerm(targetSid, selfUser.id, PERM_VIEW_HISTORY).ok) return;
        const pubKey = typeof data.pubKey === 'string' ? data.pubKey.trim() : '';
        if (pubKey) store.setUserPublicKey(selfUser.id, pubKey);
        const existing = store.getUserServerKeyEnvelopes(targetSid, selfUser.id);
        if (existing.length > 0) {
          for (const envelope of existing) {
            sendJson(ws, { type: 'e2ee-key-envelope', serverId: targetSid, envelope });
          }
          return;
        }
        const members = store.getServerMembers(targetSid);
        for (const m of members) {
          if (m.id === selfUser.id) continue;
          const conn = liveUsers.get(m.id);
          if (conn && conn.ws.readyState === 1) {
            sendJson(conn.ws, {
              type: 'e2ee-key-needed',
              serverId: targetSid,
              requesterId: selfUser.id,
              requesterPubKey: pubKey,
            });
          }
        }
        return;
      }

      if (data.type === 'open-dm') {
        const targetUid = sanitizeId(data.targetUserId);
        if (!targetUid || targetUid === selfUser.id) return;
        const dmRes = store.getOrCreateDm(selfUser.id, targetUid);
        if (!dmRes.ok) {
          sendJson(ws, { type: 'error', message: dmRes.error || 'Özel sohbet açılamadı.' });
          return;
        }
        // Karşı kullanıcı çevrimiçiyse DM listesini hemen güncelle
        const peerConn = liveUsers.get(targetUid);
        if (peerConn && peerConn.ws.readyState === 1) {
          sendJson(peerConn.ws, {
            type: 'servers-list-updated',
            servers: store.getUserServers(targetUid),
          });
        }
        enterServerRoom(dmRes.serverId, 'genel', 0, null, null);
        return;
      }

      if (data.type === 'create-server') {
        if (!checkRateLimit(`csrv:${selfUser.id}`, 5, 60_000)) {
          sendJson(ws, { type: 'error', code: 'RATE_LIMITED', message: 'Çok hızlı sunucu oluşturuyorsun, biraz bekle.' });
          return;
        }
        const rawInput = typeof data.name === 'string' ? data.name.trim() : '';
        if (!rawInput) { sendJson(ws, { type: 'error', message: 'Sunucu adı yazmalısın.' }); return; }

        // Davet linki veya mevcut bir davet kodu yanlışlıkla "Sunucu Kur" kutusuna yapıştırıldıysa yeni sunucu açma, doğrudan mevcut sunucuya katıl!
        const urlInviteMatch = rawInput.match(/(?:cakmadc:\/\/|çakmadc:\/\/|\/davet\/|\/invite\/)([a-zA-Z0-9_-]{4,32})/i);
        const looksLikeUrl = /(?:https?:\/\/|cakmadc:\/\/|çakmadc:\/\/|onrender\.com|railway\.app|koyeb\.app|\/davet\/|\/invite\/)/i.test(rawInput);
        const candidateCode = urlInviteMatch ? urlInviteMatch[1] : (!/\s/.test(rawInput) && rawInput.length >= 6 && rawInput.length <= 24 ? rawInput : '');
        if (candidateCode && store.findActiveInvite(candidateCode)) {
          const joined = store.redeemInvite(candidateCode, selfUser.id);
          if (joined.ok) {
            broadcastRoom(joined.server.id, { type: 'registered-members-updated', serverId: joined.server.id, registeredMembers: getRegisteredServerMembers(joined.server.id) }, selfUser.id);
            enterServerRoom(joined.server.id, null, 0);
            sendJson(ws, { type: 'notice', message: `Bu bir davet koduydu — yeni sunucu açmak yerine "${joined.server.name}" sunucusuna katıldın!` });
            return;
          }
        }
        if (looksLikeUrl) {
          sendJson(ws, { type: 'error', message: 'Bu bir davet linki gibi görünüyor! Sunucu kurmak yerine "Davetle Katıl" sekmesinden katıl.' });
          return;
        }

        const name = sanitizeTitle(rawInput);
        if (!name) { sendJson(ws, { type: 'error', message: 'Sunucu adı yazmalısın.' }); return; }
        const icon = sanitizeAvatar(data.icon);
        const srv = store.createNewServer({ ownerId: selfUser.id, name, icon });
        enterServerRoom(srv.id, 'genel', 0);
        return;
      }

      if (data.type === 'join-invite') {
        if (!checkRateLimit(`jinv:${selfUser.id}`, 15, 60_000)) {
          sendJson(ws, { type: 'error', code: 'RATE_LIMITED', message: 'Çok fazla davet denemesi, biraz bekle.' });
          return;
        }
        const res = store.redeemInvite(data.code, selfUser.id);
        if (!res.ok) { sendJson(ws, { type: 'error', message: res.error }); return; }
        broadcastRoom(res.server.id, { type: 'registered-members-updated', serverId: res.server.id, registeredMembers: getRegisteredServerMembers(res.server.id) }, selfUser.id);
        enterServerRoom(res.server.id, null, 0);
        return;
      }

      if (data.type === 'open-server') {
        const sid = sanitizeId(data.serverId);
        if (!enterServerRoom(sid, sanitizeId(data.textChannelId), 0)) {
          const list = store.getUserServers(selfUser.id);
          if (list.length > 0) enterServerRoom(list[0].id, null, 0);
          else sendNoServers('Artık bu sunucunun üyesi değilsin.');
        }
        return;
      }

      if (data.type === 'list-saved-messages') {
        sendJson(ws, { type: 'saved-messages-updated', savedMessages: store.getSavedMessages(selfUser.id) });
        return;
      }

      if (data.type === 'unsave-message') {
        const messageId = sanitizeId(data.messageId);
        if (!messageId) return;
        const res = store.unsaveMessageForUser(selfUser.id, messageId);
        if (res.ok) {
          sendJson(ws, { type: 'saved-messages-updated', savedMessages: res.savedMessages, action: 'unsaved', messageId });
        }
        return;
      }

      if (data.type === 'jump-to-message') {
        const targetSid = sanitizeId(data.serverId) || selfConn.viewServerId;
        const targetCh = sanitizeId(data.channelId) || 'genel';
        const targetMsgId = sanitizeId(data.messageId);
        if (!targetSid || !targetMsgId) return;
        const auth = store.canAccessChannel(targetSid, selfUser.id, targetCh, PERM_VIEW_HISTORY);
        if (!auth.ok || auth.channel.type !== 'text') {
          sendJson(ws, { type: 'error', message: 'Bu sunucuya veya kanala erişimin yok.' });
          return;
        }
        const around = store.getMessagesAround(targetSid, targetCh, targetMsgId);
        if (!around.ok) {
          sendJson(ws, { type: 'error', message: around.error || 'Mesaj bulunamadı veya silinmiş.' });
          return;
        }
        if (selfConn.viewServerId !== targetSid) {
          enterServerRoom(targetSid, targetCh, 0, null, null, targetMsgId);
        } else {
          selfConn.viewTextChannelId = targetCh;
          store.setUserLastLocation(selfUser.id, targetSid, targetCh);
          sendJson(ws, {
            type: 'text-channel-opened',
            serverId: targetSid,
            channelId: targetCh,
            chatHistory: around.messages,
            hasMoreHistory: around.hasMore,
            oldestSeq: around.oldestSeq,
            latestSeq: around.latestSeq,
            pinnedMessages: store.getPinnedMessages(targetSid, targetCh),
            jumpMessageId: around.targetId,
          });
        }
        return;
      }

      if (data.type === 'leave-server') {
        const targetSid = sanitizeId(data.serverId) || selfConn.viewServerId;
        const lRes = store.leaveServer(targetSid, selfUser.id);
        if (!lRes.ok) {
          sendJson(ws, { type: 'error', code: 'FORBIDDEN', message: lRes.error });
          return;
        }
        if (selfConn.voiceServerId === targetSid) leaveVoiceForConn(selfConn);
        if (selfConn.viewServerId === targetSid) {
          selfConn.viewServerId = null;
          selfConn.viewTextChannelId = null;
        }
        broadcastRoom(targetSid, { type: 'registered-member-removed', serverId: targetSid, userId: selfUser.id }, selfUser.id);
        sendJson(ws, {
          type: 'server-left',
          serverId: targetSid,
          serverName: lRes.serverName,
          servers: store.getUserServers(selfUser.id),
        });
        return;
      }

      if (data.type === 'get-messages') {
        const targetServerId = sanitizeId(data.serverId) || selfConn.viewServerId;
        const targetChannelId = sanitizeId(data.channelId) || selfConn.viewTextChannelId || 'genel';
        const auth = store.canAccessChannel(targetServerId, selfUser.id, targetChannelId, PERM_VIEW_HISTORY);
        if (!auth.ok) {
          sendJson(ws, { type: 'error', code: 'FORBIDDEN', message: auth.reason });
          return;
        }
        const limit = Math.max(1, Math.min(100, Number(data.limit) || PAGE_SIZE));
        if (data.afterSeq != null) {
          sendJson(ws, { type: 'messages-page', mode: 'missed', serverId: targetServerId, channelId: targetChannelId, messages: store.getMissedMessages(targetServerId, targetChannelId, Number(data.afterSeq) || 0, 200) });
        } else if (data.beforeSeq != null) {
          sendJson(ws, { type: 'messages-page', mode: 'older', serverId: targetServerId, channelId: targetChannelId, ...store.getOlderMessages(targetServerId, targetChannelId, Number(data.beforeSeq) || 0, limit) });
        } else {
          sendJson(ws, { type: 'messages-page', mode: 'recent', serverId: targetServerId, channelId: targetChannelId, ...store.getRecentMessages(targetServerId, targetChannelId, limit) });
        }
        return;
      }

      // ---- VOICE & STREAM CONTROLS (WORK ACROSS SERVERS!) ----
      if (data.type === 'join-channel') {
        const joinId = data.joinId != null ? data.joinId : null;
        const targetSid = sanitizeId(data.serverId) || selfConn.viewServerId;
        if (!targetSid) {
          sendJson(ws, { type: 'voice-join-error', joinId, message: 'Sunucu bulunamadı.' });
          return;
        }
        const memCheck = store.hasServerPerm(targetSid, selfUser.id, PERM_VIEW_HISTORY);
        if (!memCheck.ok) {
          sendJson(ws, { type: 'voice-join-error', joinId, code: 'FORBIDDEN', message: memCheck.reason });
          return;
        }

        const { voiceChannels } = store.getServerChannels(targetSid);
        const reqCh = sanitizeId(data.channelId);
        const target = voiceChannels.find((c) => c.id === reqCh) || voiceChannels[0];
        if (!target) {
          sendJson(ws, { type: 'voice-join-error', joinId, message: 'Ses kanalı bulunamadı.' });
          return;
        }

        // IDEMPOTENT JOIN: if this user is ALREADY in this exact (serverId, channelId),
        // do NOT duplicate membership or re-broadcast member-moved to other peers!
        if (selfConn.voiceServerId === targetSid && selfConn.voiceChannelId === target.id) {
          const peersInCh = [];
          for (const m of liveUsers.values()) {
            if (m.user.id !== selfUser.id && m.voiceServerId === targetSid && m.voiceChannelId === target.id) {
              peersInCh.push(serializeConnForServer(m, targetSid));
            }
          }
          const srvObj = store.getServer(targetSid);
          sendJson(ws, {
            type: 'voice-joined',
            joinId,
            alreadyJoined: true,
            serverId: targetSid,
            serverName: srvObj ? srvObj.name : '',
            channelId: target.id,
            channelName: target.name,
            peers: peersInCh,
          });
          return;
        }

        let count = 0;
        for (const m of liveUsers.values()) {
          if (m.user.id !== selfUser.id && m.voiceServerId === targetSid && m.voiceChannelId === target.id) count++;
        }
        if (count >= MAX_PEERS_PER_CHANNEL) {
          sendJson(ws, { type: 'voice-join-error', joinId, message: 'Ses kanalı dolu.' });
          return;
        }

        // If switching voice from a DIFFERENT server, cleanly leave the old voice server first
        let fromChannelId = null;
        if (selfConn.voiceServerId && selfConn.voiceServerId !== targetSid) {
          leaveVoiceForConn(selfConn);
        } else {
          fromChannelId = selfConn.voiceChannelId;
          if (fromChannelId !== target.id && selfConn.watchingPeerId) {
            const pw = selfConn.watchingPeerId;
            selfConn.watchingPeerId = null;
            notifyWatcherCount(targetSid, pw);
          }
          if (fromChannelId && fromChannelId !== target.id) {
            for (const other of liveUsers.values()) {
              if (other.voiceServerId === targetSid && other.watchingPeerId === selfUser.id) {
                other.watchingPeerId = null;
              }
            }
          }
        }

        selfConn.voiceServerId = targetSid;
        selfConn.voiceChannelId = target.id;
        if (typeof data.muted === 'boolean') selfConn.muted = data.muted;
        if (typeof data.deafened === 'boolean') selfConn.deafened = data.deafened;
        if (typeof data.camOn === 'boolean') selfConn.camOn = data.camOn;
        if (typeof data.screenOn === 'boolean') selfConn.screenOn = data.screenOn;
        selfConn.camStreamId = data.camStreamId || null;
        selfConn.screenStreamId = data.screenStreamId || null;

        const peersInCh = [];
        for (const m of liveUsers.values()) {
          if (m.user.id !== selfUser.id && m.voiceServerId === targetSid && m.voiceChannelId === target.id) {
            peersInCh.push(serializeConnForServer(m, targetSid));
          }
        }

        const srvObj = store.getServer(targetSid);
        sendJson(ws, {
          type: 'voice-joined',
          joinId,
          alreadyJoined: false,
          serverId: targetSid,
          serverName: srvObj ? srvObj.name : '',
          channelId: target.id,
          channelName: target.name,
          peers: peersInCh,
        });
        broadcastRoom(
          targetSid,
          {
            type: 'member-moved',
            serverId: targetSid,
            member: serializeConnForServer(selfConn, targetSid),
            fromChannelId,
            toChannelId: target.id,
          },
          selfUser.id
        );
        if (fromChannelId && fromChannelId !== target.id) {
          const prevCnt = countVoiceHumans(targetSid, fromChannelId);
          syncVoiceChannelDuration(targetSid, fromChannelId, prevCnt);
          music.onVoiceChannelMembersChanged(targetSid, fromChannelId, prevCnt, broadcastMusicRoom);
        }
        const curCnt = countVoiceHumans(targetSid, target.id);
        syncVoiceChannelDuration(targetSid, target.id, curCnt);
        broadcastServerVoiceActivity(targetSid);
        music.onVoiceChannelMembersChanged(targetSid, target.id, curCnt, broadcastMusicRoom);
        sendJson(ws, { type: 'music-state', ...music.getRoomSnapshot(targetSid, target.id) });
        return;
      }

      if (data.type === 'leave-channel') {
        leaveVoiceForConn(selfConn);
        return;
      }

      if (data.type === 'watch-stream') {
        const vSrv = selfConn.voiceServerId;
        if (!vSrv) return;
        const prevWatch = selfConn.watchingPeerId;
        const targetConn = typeof data.targetPeerId === 'string' ? liveUsers.get(data.targetPeerId) : null;
        const nextWatch = targetConn && targetConn.voiceServerId === vSrv ? targetConn.user.id : null;
        selfConn.watchingPeerId = nextWatch;
        if (prevWatch && prevWatch !== nextWatch) notifyWatcherCount(vSrv, prevWatch);
        if (nextWatch) notifyWatcherCount(vSrv, nextWatch);
        return;
      }

      if (data.type === 'signal') {
        if (!selfConn.voiceServerId || !selfConn.voiceChannelId) return;
        const target = liveUsers.get(data.to);
        if (!target || target.voiceServerId !== selfConn.voiceServerId) return;
        sendJson(target.ws, {
          type: 'signal',
          serverId: selfConn.voiceServerId,
          from: selfUser.id,
          description: data.description || undefined,
          candidate: data.candidate || undefined,
        });
        return;
      }

      if (data.type === 'state') {
        let profileChanged = false;
        const nextName = typeof data.name === 'string' ? sanitizeName(data.name) : selfUser.name;
        const nextAv = typeof data.avatar === 'string' ? sanitizeAvatar(data.avatar) : selfUser.avatar;
        if (nextName !== selfUser.name || nextAv !== selfUser.avatar) {
          selfUser = store.updateUserProfile(selfUser.id, nextName, nextAv);
          selfConn.user = selfUser;
          profileChanged = true;
        }
        if (typeof data.muted === 'boolean') selfConn.muted = data.muted;
        if (typeof data.deafened === 'boolean') selfConn.deafened = data.deafened;
        if (typeof data.camOn === 'boolean') selfConn.camOn = data.camOn;
        if (typeof data.screenOn === 'boolean') selfConn.screenOn = data.screenOn;
        if (typeof data.speaking === 'boolean') selfConn.speaking = data.speaking;
        if ('camStreamId' in data) selfConn.camStreamId = data.camStreamId || null;
        if ('screenStreamId' in data) selfConn.screenStreamId = data.screenStreamId || null;
        let activityChanged = false;
        if ('activity' in data) {
          const nextAct = data.activity && typeof data.activity.name === 'string' && data.activity.name.trim()
            ? {
                name: data.activity.name.trim().slice(0, 48),
                startedAt: Number(data.activity.startedAt) || Date.now(),
              }
            : null;
          const prevName = selfConn.activity?.name || '';
          const nextName = nextAct?.name || '';
          if (prevName !== nextName) activityChanged = true;
          selfConn.activity = nextAct;
        }

        const notified = new Set();
        if (selfConn.voiceServerId) {
          notified.add(selfConn.voiceServerId);
          broadcastRoom(selfConn.voiceServerId, { type: 'member-state', serverId: selfConn.voiceServerId, member: serializeConnForServer(selfConn, selfConn.voiceServerId) }, selfUser.id);
        }
        if (selfConn.viewServerId && !notified.has(selfConn.viewServerId)) {
          notified.add(selfConn.viewServerId);
          broadcastRoom(selfConn.viewServerId, { type: 'member-state', serverId: selfConn.viewServerId, member: serializeConnForServer(selfConn, selfConn.viewServerId) }, selfUser.id);
        }
        if (activityChanged) {
          for (const s of store.getUserServers(selfUser.id)) {
            if (notified.has(s.id)) continue;
            notified.add(s.id);
            broadcastRoom(s.id, { type: 'member-state', serverId: s.id, member: serializeConnForServer(selfConn, s.id) }, selfUser.id);
          }
        }
        if (profileChanged) {
          for (const srv of store.getUserServers(selfUser.id)) {
            if (!notified.has(srv.id)) {
              broadcastRoom(srv.id, { type: 'member-state', serverId: srv.id, member: serializeConnForServer(selfConn, srv.id) }, selfUser.id);
            }
          }
        }
        return;
      }

      if (data.type === 'music-play' || data.type === 'music-search' || data.type === 'music-pick' ||
          data.type === 'music-radio' || data.type === 'music-pause' || data.type === 'music-resume' ||
          data.type === 'music-skip' || data.type === 'music-wrong' || data.type === 'music-stop' ||
          data.type === 'music-track-ended' || data.type === 'music-track-error' || data.type === 'music-duration') {
        const srvId = selfConn.voiceServerId;
        const voiceChId = selfConn.voiceChannelId;
        if (!srvId || !voiceChId) {
          sendJson(ws, { type: 'error', code: 'VOICE_REQUIRED', message: 'Müzik komutu vermek için önce bir ses kanalına gir.' });
          return;
        }
        const uid = selfUser.id;
        const uName = selfUser.name;

        if (data.type === 'music-play') {
          music.handlePlayInput(srvId, voiceChId, data.query, uid, uName, broadcastMusicRoom).then((res) => {
            if (!res.ok) {
              sendJson(ws, { type: 'error', code: res.code || 'MUSIC_ERROR', message: res.error });
            } else if (res.isPlaylist) {
              notifyVoiceMusic(srvId, voiceChId, `Playlist eklendi: ${res.playlistTitle} (${res.addedCount} parça)`);
            } else if (res.queued) {
              sendJson(ws, { type: 'music-notice', serverId: srvId, channelId: voiceChId, message: `Sıraya eklendi: ${res.track.title}` });
            }
          }).catch(() => {
            sendJson(ws, { type: 'error', message: 'Parça başlatılamadı.' });
          });
        } else if (data.type === 'music-search') {
          music.searchYouTube(data.query, uid).then((res) => {
            if (!res.ok) {
              sendJson(ws, { type: 'error', code: res.code || 'MUSIC_ERROR', message: res.error });
            } else {
              sendJson(ws, {
                type: 'music-search-results',
                query: String(data.query || '').trim(),
                fromCache: Boolean(res.fromCache),
                results: res.items.slice(0, 5),
              });
            }
          }).catch(() => {
            sendJson(ws, { type: 'error', message: 'Arama yapılamadı.' });
          });
        } else if (data.type === 'music-pick') {
          const res = music.handlePickSearchResult(srvId, voiceChId, data.item, uName, broadcastMusicRoom);
          if (!res.ok) sendJson(ws, { type: 'error', message: res.error });
          else if (res.queued) sendJson(ws, { type: 'music-notice', serverId: srvId, channelId: voiceChId, message: `Sıraya eklendi: ${res.track.title}` });
        } else if (data.type === 'music-radio') {
          const res = music.handleRadioInput(srvId, voiceChId, data.query, uName, broadcastMusicRoom);
          if (!res.ok) sendJson(ws, { type: 'error', message: res.error });
          else if (res.queued) sendJson(ws, { type: 'music-notice', serverId: srvId, channelId: voiceChId, message: `Radyo sıraya eklendi: ${res.track.title}` });
        } else if (data.type === 'music-pause') {
          const res = music.pause(srvId, voiceChId, broadcastMusicRoom);
          if (!res.ok) sendJson(ws, { type: 'error', message: res.error });
        } else if (data.type === 'music-resume') {
          const res = music.resume(srvId, voiceChId, broadcastMusicRoom);
          if (!res.ok) sendJson(ws, { type: 'error', message: res.error });
        } else if (data.type === 'music-skip') {
          const res = music.skip(srvId, voiceChId, broadcastMusicRoom);
          if (!res.ok) sendJson(ws, { type: 'error', message: res.error });
        } else if (data.type === 'music-wrong') {
          const res = music.wrongSong(srvId, voiceChId, broadcastMusicRoom);
          if (!res.ok) sendJson(ws, { type: 'error', message: res.error });
          else notifyVoiceMusic(srvId, voiceChId, `Sonraki sonuca geçildi: ${res.track.title}`);
        } else if (data.type === 'music-stop') {
          music.stop(srvId, voiceChId, broadcastMusicRoom);
        } else if (data.type === 'music-track-ended') {
          music.reportTrackEnded(srvId, voiceChId, String(data.instanceId || ''), broadcastMusicRoom);
        } else if (data.type === 'music-track-error') {
          music.reportTrackError(srvId, voiceChId, String(data.instanceId || ''), broadcastMusicRoom, (note) => {
            notifyVoiceMusic(srvId, voiceChId, note);
          });
        } else if (data.type === 'music-duration') {
          music.updateTrackDuration(srvId, voiceChId, String(data.instanceId || ''), data.durationSec, broadcastMusicRoom);
        }
        return;
      }

      const currentServerId = selfConn.viewServerId;
      if (!currentServerId) return;

      if (data.type === 'open-text-channel') {
        const chId = sanitizeId(data.channelId);
        const auth = store.canAccessChannel(currentServerId, selfUser.id, chId, PERM_VIEW_HISTORY);
        if (!auth.ok || auth.channel.type !== 'text') {
          sendJson(ws, { type: 'error', code: 'FORBIDDEN', message: auth.reason || 'Yazı kanalı bulunamadı.' });
          return;
        }
        selfConn.viewTextChannelId = chId;
        store.setUserLastLocation(selfUser.id, currentServerId, chId);
        const readInfo = store.getChannelReadInfo(selfUser.id, currentServerId, chId);
        let page;
        if (readInfo.count > 0 && readInfo.firstUnreadMsgId) {
          const around = store.getMessagesAround(currentServerId, chId, readInfo.firstUnreadMsgId, 20, 80);
          page = around.ok ? around : store.getRecentMessages(currentServerId, chId, PAGE_SIZE);
        } else {
          page = store.getRecentMessages(currentServerId, chId, PAGE_SIZE);
        }
        sendJson(ws, {
          type: 'text-channel-opened',
          serverId: currentServerId,
          channelId: chId,
          chatHistory: page.messages,
          hasMoreHistory: page.hasMore,
          oldestSeq: page.oldestSeq,
          latestSeq: page.latestSeq,
          pinnedMessages: store.getPinnedMessages(currentServerId, chId),
          lastReadSeq: readInfo.lastReadSeq,
          firstUnreadMsgId: readInfo.firstUnreadMsgId,
          unreadCount: readInfo.count,
        });
      } else if (data.type === 'mark-channel-read') {
        const targetSid = sanitizeId(data.serverId) || currentServerId;
        const chId = sanitizeId(data.channelId) || selfConn.viewTextChannelId || 'genel';
        const auth = store.canAccessChannel(targetSid, selfUser.id, chId, PERM_VIEW_HISTORY);
        if (!auth.ok) return;
        store.markChannelRead(
          selfUser.id,
          targetSid,
          chId,
          data.seq != null ? Number(data.seq) : null,
          sanitizeId(data.messageId) || null
        );
      } else if (data.type === 'list-invites') {
        const targetSid = sanitizeId(data.serverId) || currentServerId;
        const perm = store.hasServerPerm(targetSid, selfUser.id, PERM_VIEW_HISTORY);
        if (!perm.ok) return;
        const isOwner = perm.server.owner_id === selfUser.id;
        sendJson(ws, { type: 'invites-list', serverId: targetSid, isOwner, invites: store.listServerInvites(targetSid) });
      } else if (data.type === 'create-invite') {
        if (!checkRateLimit(`cinv:${selfUser.id}`, 15, 60_000)) {
          sendJson(ws, { type: 'error', code: 'RATE_LIMITED', message: 'Çok hızlı davet kodu üretiyorsun, biraz bekle.' });
          return;
        }
        const targetSid = sanitizeId(data.serverId) || currentServerId;
        const perm = store.hasServerPerm(targetSid, selfUser.id, PERM_VIEW_HISTORY);
        if (!perm.ok) { sendJson(ws, { type: 'error', code: 'FORBIDDEN', message: perm.reason }); return; }
        const isOwner = perm.server.owner_id === selfUser.id;
        const inv = store.createInvite({
          serverId: targetSid,
          createdBy: selfUser.id,
          expiresInHours: data.expiresInHours != null ? Number(data.expiresInHours) : 168,
          maxUses: data.maxUses != null ? Number(data.maxUses) : null,
        });
        sendJson(ws, { type: 'invite-created', serverId: targetSid, isOwner, invite: inv, invites: store.listServerInvites(targetSid) });
      } else if (data.type === 'revoke-invite') {
        const targetSid = sanitizeId(data.serverId) || currentServerId;
        const perm = store.hasServerPerm(targetSid, selfUser.id, PERM_MANAGE_INVITES);
        if (!perm.ok) { sendJson(ws, { type: 'error', code: 'FORBIDDEN', message: perm.reason }); return; }
        const isOwner = perm.server.owner_id === selfUser.id;
        store.revokeInvite(targetSid, data.code);
        sendJson(ws, { type: 'invites-list', serverId: targetSid, isOwner, invites: store.listServerInvites(targetSid) });
      } else if (data.type === 'create-channel') {
        const perm = store.hasServerPerm(currentServerId, selfUser.id, PERM_MANAGE_CHANNELS);
        if (!perm.ok) { sendJson(ws, { type: 'error', code: 'FORBIDDEN', message: perm.reason }); return; }
        const clean = sanitizeTitle(data.name);
        const chType = data.channelType === 'text' ? 'text' : 'voice';
        const cur = store.getServerChannels(currentServerId);
        if (!clean || cur.voiceChannels.length + cur.textChannels.length >= MAX_CHANNELS) return;
        let id = slugify(clean);
        if (cur.voiceChannels.some((c) => c.id === id) || cur.textChannels.some((c) => c.id === id)) id = `${id}-${Date.now() % 1000}`;
        const updated = store.createChannel(currentServerId, id, clean, chType);
        broadcastRoom(currentServerId, { type: 'channels-updated', serverId: currentServerId, channels: updated.voiceChannels, textChannels: updated.textChannels, createdId: id });
      } else if (data.type === 'delete-channel') {
        const perm = store.hasServerPerm(currentServerId, selfUser.id, PERM_MANAGE_CHANNELS);
        if (!perm.ok) { sendJson(ws, { type: 'error', code: 'FORBIDDEN', message: perm.reason }); return; }
        const chId = sanitizeId(data.channelId);
        if (countVoiceHumans(currentServerId, chId) > 0) {
          sendJson(ws, { type: 'error', message: 'İçinde konuşan varken ses kanalı silinemez.' });
          return;
        }
        const res = store.deleteChannel(currentServerId, chId);
        if (res.deleted) {
          broadcastRoom(currentServerId, { type: 'channels-updated', serverId: currentServerId, channels: res.voiceChannels, textChannels: res.textChannels, deletedId: chId });
        }
      } else if (data.type === 'rename-server') {
        const targetSid = sanitizeId(data.serverId) || currentServerId;
        const perm = store.hasServerPerm(targetSid, selfUser.id, PERM_MANAGE_SERVER);
        if (!perm.ok) { sendJson(ws, { type: 'error', code: 'FORBIDDEN', message: perm.reason }); return; }
        const nextName = typeof data.name === 'string' && sanitizeTitle(data.name) ? sanitizeTitle(data.name) : perm.server.name;
        const nextIcon = typeof data.icon === 'string' ? sanitizeAvatar(data.icon) : perm.server.icon;
        const updated = store.updateServerMeta(targetSid, nextName, nextIcon);
        broadcastRoom(targetSid, { type: 'server-renamed', groupId: updated.id, serverName: updated.name, serverIcon: updated.icon });
        if (targetSid !== currentServerId) {
          sendJson(ws, { type: 'server-renamed', groupId: updated.id, serverName: updated.name, serverIcon: updated.icon });
        }
      } else if (data.type === 'kick-member') {
        const perm = store.hasServerPerm(currentServerId, selfUser.id, PERM_KICK_MEMBERS);
        if (!perm.ok) { sendJson(ws, { type: 'error', code: 'FORBIDDEN', message: perm.reason }); return; }
        const targetId = sanitizeId(data.targetUserId);
        const kRes = store.kickMember(currentServerId, targetId);
        if (!kRes.ok) { sendJson(ws, { type: 'error', message: kRes.error || 'Üye atılamadı.' }); return; }

        const kickedLive = liveUsers.get(targetId);
        if (kickedLive) {
          if (kickedLive.voiceServerId === currentServerId) leaveVoiceForConn(kickedLive);
          if (kickedLive.viewServerId === currentServerId) {
            kickedLive.viewServerId = null;
            kickedLive.viewTextChannelId = null;
          }
          sendJson(kickedLive.ws, {
            type: 'kicked',
            serverId: currentServerId,
            serverName: perm.server.name,
            servers: store.getUserServers(targetId),
          });
        }
        broadcastRoom(currentServerId, { type: 'registered-member-removed', serverId: currentServerId, userId: targetId });
        sendJson(ws, { type: 'member-kicked-ok', targetUserId: targetId });
      } else if (data.type === 'delete-server') {
        const targetSid = sanitizeId(data.serverId) || currentServerId;
        const perm = store.hasServerPerm(targetSid, selfUser.id, PERM_DELETE_SERVER);
        if (!perm.ok) { sendJson(ws, { type: 'error', code: 'FORBIDDEN', message: perm.reason }); return; }
        const srvName = perm.server.name;
        const memberRows = store.getServerMembers(targetSid);
        const affectedIds = new Set(memberRows.map((m) => m.id));
        for (const conn of liveUsers.values()) {
          if (conn.voiceServerId === targetSid) leaveVoiceForConn(conn);
          if (conn.viewServerId === targetSid) {
            affectedIds.add(conn.user.id);
            conn.viewServerId = null;
            conn.viewTextChannelId = null;
          }
        }
        for (const k of Array.from(voiceChannelStartedAt.keys())) {
          if (k.startsWith(`${targetSid}:`)) voiceChannelStartedAt.delete(k);
        }
        music.cleanupServer(targetSid);
        store.deleteServer(targetSid);

        let notifiedOwner = false;
        for (const uid of affectedIds) {
          const conn = liveUsers.get(uid);
          if (!conn) continue;
          if (uid === selfUser.id) notifiedOwner = true;
          sendJson(conn.ws, { type: 'server-deleted', serverId: targetSid, serverName: srvName, servers: store.getUserServers(uid) });
        }
        if (!notifiedOwner) {
          sendJson(ws, { type: 'server-deleted', serverId: targetSid, serverName: srvName, servers: store.getUserServers(selfUser.id) });
        }
      } else if (data.type === 'chat') {
        if (!checkRateLimit(`chat:${selfUser.id}`, 8, 5_000)) {
          sendJson(ws, { type: 'error', code: 'RATE_LIMITED', message: 'Çok hızlı mesaj gönderiyorsun, biraz yavaşla.' });
          return;
        }
        const chId = sanitizeId(data.channelId) || selfConn.viewTextChannelId || 'genel';
        const auth = store.canAccessChannel(currentServerId, selfUser.id, chId, PERM_SEND_MESSAGES);
        if (!auth.ok) { sendJson(ws, { type: 'error', code: 'FORBIDDEN', message: auth.reason }); return; }
        const text = typeof data.text === 'string' ? data.text.trim().slice(0, 8000) : '';
        const isE2eePayload = text.startsWith('e2ee:v');
        const clientMentionIds = new Set(
          Array.isArray(data.mentionUserIds)
            ? data.mentionUserIds.slice(0, 20).map((id) => sanitizeId(id)).filter(Boolean)
            : []
        );
        const clientMentionAll = Boolean(data.mentionEveryone);
        const attId = data.attachment && typeof data.attachment.id === 'string' && /^[a-f0-9]{8,24}$/.test(data.attachment.id)
          ? data.attachment.id
          : null;
        const replyToId = sanitizeId(data.replyToId) || null;
        if (!text && !attId) return;
        try {
          const saved = store.createMessage({
            serverId: currentServerId,
            channelId: chId,
            userId: selfUser.id,
            authorName: selfUser.name,
            authorAvatar: selfUser.avatar,
            text,
            attachmentId: attId,
            replyToId,
            ts: Date.now(),
          });
          if (saved) {
            store.markChannelRead(selfUser.id, currentServerId, chId, saved.seq, saved.id);
            broadcastRoom(currentServerId, { type: 'chat', serverId: currentServerId, ...saved }, null, true);
            // Cross-server okunmamış rozeti & @etiket bildirimi: bu sunucunun tüm çevrimiçi üyelerine gönder
            try {
              const srvMeta = store.getServer(currentServerId);
              const chMeta = auth.channel;
              const srvMembers = store.getServerMembers(currentServerId);
              const replyAuthorId = saved.replyTo?.from || null;
              for (const sm of srvMembers) {
                if (sm.id === selfUser.id) continue;
                const targetConn = liveUsers.get(sm.id);
                if (!targetConn || targetConn.ws.readyState !== 1) continue;
                const isMention = isE2eePayload
                  ? (clientMentionAll || clientMentionIds.has(sm.id) || (replyAuthorId && replyAuthorId === sm.id))
                  : detectMentionForUser(text, sm.name, replyAuthorId, sm.id);
                sendJson(targetConn.ws, {
                  type: 'unread-ping',
                  serverId: currentServerId,
                  serverName: srvMeta?.name || 'ÇakmaDC',
                  channelId: chId,
                  channelName: chMeta?.name || chId,
                  messageId: saved.id,
                  seq: saved.seq,
                  from: selfUser.id,
                  authorName: selfUser.name,
                  text: isE2eePayload ? (text.length <= 650 ? text : '') : text.slice(0, 180),
                  isEncrypted: isE2eePayload,
                  hasAttachment: Boolean(saved.attachment),
                  isMention,
                });
              }
            } catch {}
          }
        } catch {
          sendJson(ws, { type: 'error', message: 'Mesaj veritabanına kaydedilemedi.' });
        }
      } else if (data.type === 'reorder-channels') {
        const perm = store.hasServerPerm(currentServerId, selfUser.id, PERM_MANAGE_CHANNELS);
        if (!perm.ok) { sendJson(ws, { type: 'error', code: 'FORBIDDEN', message: perm.reason }); return; }
        const chType = data.channelType === 'text' ? 'text' : 'voice';
        const ordered = Array.isArray(data.orderedIds) ? data.orderedIds.map((id) => sanitizeId(id)).filter(Boolean) : [];
        if (ordered.length > 0) {
          const updated = store.reorderChannels(currentServerId, chType, ordered);
          broadcastRoom(currentServerId, {
            type: 'channels-updated',
            serverId: currentServerId,
            channels: updated.voiceChannels,
            textChannels: updated.textChannels,
          });
        }
      } else if (data.type === 'edit-message') {
        if (!checkRateLimit(`edit:${selfUser.id}`, 15, 10_000)) {
          sendJson(ws, { type: 'error', code: 'RATE_LIMITED', message: 'Çok hızlı düzenleme yapıyorsun.' });
          return;
        }
        const messageId = sanitizeId(data.messageId);
        const newText = typeof data.text === 'string' ? data.text.trim().slice(0, 8000) : '';
        if (!messageId || !newText) return;
        const res = store.editMessage(currentServerId, messageId, selfUser.id, newText);
        if (!res.ok) {
          sendJson(ws, { type: 'error', message: res.error || 'Mesaj düzenlenemedi.' });
          return;
        }
        broadcastRoom(
          currentServerId,
          {
            type: 'message-edited',
            serverId: currentServerId,
            channelId: res.channelId,
            messageId: res.messageId,
            text: res.text,
            editedAt: res.editedAt,
            pinnedMessages: res.wasPinned ? store.getPinnedMessages(currentServerId, res.channelId) : null,
          },
          null,
          true
        );
      } else if (data.type === 'typing') {
        if (!checkRateLimit(`typ:${selfUser.id}`, 25, 10_000)) return;
        const chId = sanitizeId(data.channelId) || selfConn.viewTextChannelId || 'genel';
        broadcastRoom(
          currentServerId,
          {
            type: 'typing',
            serverId: currentServerId,
            channelId: chId,
            userId: selfUser.id,
            name: selfUser.name,
            active: data.active !== false,
          },
          selfUser.id,
          true
        );
      } else if (data.type === 'toggle-reaction') {
        if (!checkRateLimit(`react:${selfUser.id}`, 25, 5_000)) {
          sendJson(ws, { type: 'error', code: 'RATE_LIMITED', message: 'Çok hızlı tepki ekliyorsun.' });
          return;
        }
        const messageId = sanitizeId(data.messageId);
        const emoji = typeof data.emoji === 'string' ? data.emoji.trim().slice(0, 24) : '';
        if (!messageId || !emoji) return;
        const res = store.toggleReaction(currentServerId, messageId, selfUser.id, emoji);
        if (!res.ok) {
          sendJson(ws, { type: 'error', message: res.error || 'Tepki eklenemedi.' });
          return;
        }
        broadcastRoom(
          currentServerId,
          {
            type: 'message-reactions-updated',
            serverId: currentServerId,
            channelId: res.channelId,
            messageId: res.messageId,
            reactions: res.reactions,
          },
          null,
          true
        );
      } else if (data.type === 'pin-message') {
        if (!checkRateLimit(`pin:${selfUser.id}`, 12, 5_000)) {
          sendJson(ws, { type: 'error', code: 'RATE_LIMITED', message: 'Çok hızlı sabitleme işlemi yapıyorsun.' });
          return;
        }
        const messageId = sanitizeId(data.messageId);
        if (!messageId) return;
        const res = store.togglePinMessage(currentServerId, messageId, selfUser.id);
        if (!res.ok) {
          sendJson(ws, { type: 'error', message: res.error || 'Mesaj sabitlenemedi.' });
          return;
        }
        broadcastRoom(
          currentServerId,
          {
            type: 'message-pin-updated',
            serverId: currentServerId,
            channelId: res.channelId,
            messageId: res.messageId,
            pinned: res.pinned,
            pinnedMessages: res.pinnedMessages,
          },
          null,
          true
        );
      } else if (data.type === 'save-message') {
        const messageId = sanitizeId(data.messageId);
        if (!messageId) return;
        const res = store.saveMessageForUser(selfUser.id, currentServerId, messageId);
        if (!res.ok) {
          sendJson(ws, { type: 'error', message: res.error || 'Mesaj kaydedilemedi.' });
          return;
        }
        sendJson(ws, { type: 'saved-messages-updated', savedMessages: res.savedMessages, action: 'saved', messageId });
      } else if (data.type === 'forward-message') {
        if (!checkRateLimit(`fwd:${selfUser.id}`, 10, 10_000)) {
          sendJson(ws, { type: 'error', code: 'RATE_LIMITED', message: 'Çok hızlı mesaj iletiyorsun.' });
          return;
        }
        const messageId = sanitizeId(data.messageId);
        const toServerId = sanitizeId(data.toServerId);
        const toChannelId = sanitizeId(data.toChannelId) || 'genel';
        if (!messageId || !toServerId) return;
        const res = store.forwardMessage({
          fromServerId: currentServerId,
          messageId,
          toServerId,
          toChannelId,
          userId: selfUser.id,
          authorName: selfUser.name,
          authorAvatar: selfUser.avatar,
          note: data.note || '',
        });
        if (!res.ok) {
          sendJson(ws, { type: 'error', message: res.error || 'Mesaj iletilemedi.' });
          return;
        }
        broadcastRoom(res.targetServerId, { type: 'chat', serverId: res.targetServerId, ...res.message }, null, true);
        sendJson(ws, {
          type: 'forward-ok',
          serverId: res.targetServerId,
          serverName: res.targetServerName,
          channelId: res.targetChannelId,
          channelName: res.targetChannelName,
        });
      } else if (data.type === 'create-poll') {
        if (!checkRateLimit(`poll:${selfUser.id}`, 5, 30_000)) {
          sendJson(ws, { type: 'error', code: 'RATE_LIMITED', message: 'Çok hızlı anket oluşturuyorsun, biraz bekle.' });
          return;
        }
        const chId = sanitizeId(data.channelId) || selfConn.viewTextChannelId || 'genel';
        const auth = store.canAccessChannel(currentServerId, selfUser.id, chId, PERM_SEND_MESSAGES);
        if (!auth.ok) { sendJson(ws, { type: 'error', code: 'FORBIDDEN', message: auth.reason }); return; }
        const res = store.createPollMessage({
          serverId: currentServerId,
          channelId: chId,
          userId: selfUser.id,
          authorName: selfUser.name,
          authorAvatar: selfUser.avatar,
          question: data.question,
          options: data.options,
          allowMultiple: Boolean(data.allowMultiple),
          durationHours: data.durationHours != null ? Number(data.durationHours) : 24,
        });
        if (!res.ok) {
          sendJson(ws, { type: 'error', message: res.error || 'Anket oluşturulamadı.' });
          return;
        }
        broadcastRoom(currentServerId, { type: 'chat', serverId: currentServerId, ...res.message }, null, true);
      } else if (data.type === 'vote-poll') {
        if (!checkRateLimit(`vote:${selfUser.id}`, 25, 5_000)) {
          sendJson(ws, { type: 'error', code: 'RATE_LIMITED', message: 'Çok hızlı oy değiştiriyorsun.' });
          return;
        }
        const pollId = sanitizeId(data.pollId);
        if (!pollId) return;
        const res = store.votePoll(currentServerId, pollId, selfUser.id, Number(data.optionIndex));
        if (!res.ok) {
          sendJson(ws, { type: 'error', message: res.error || 'Oy verilemedi.' });
          return;
        }
        broadcastRoom(
          currentServerId,
          {
            type: 'poll-updated',
            serverId: currentServerId,
            channelId: res.channelId,
            messageId: res.messageId,
            poll: res.poll,
          },
          null,
          true
        );
      } else if (data.type === 'close-poll') {
        const pollId = sanitizeId(data.pollId);
        if (!pollId) return;
        const res = store.closePoll(currentServerId, pollId, selfUser.id);
        if (!res.ok) {
          sendJson(ws, { type: 'error', message: res.error || 'Anket bitirilemedi.' });
          return;
        }
        broadcastRoom(
          currentServerId,
          {
            type: 'poll-updated',
            serverId: currentServerId,
            channelId: res.channelId,
            messageId: res.messageId,
            poll: res.poll,
          },
          null,
          true
        );
      } else if (data.type === 'delete-message') {
        if (!checkRateLimit(`delmsg:${selfUser.id}`, 15, 5_000)) {
          sendJson(ws, { type: 'error', code: 'RATE_LIMITED', message: 'Çok hızlı silme işlemi yapıyorsun.' });
          return;
        }
        const messageId = sanitizeId(data.messageId);
        if (!messageId) return;
        try {
          const res = store.deleteMessage(currentServerId, messageId, selfUser.id);
          if (!res.ok) {
            sendJson(ws, { type: 'error', code: 'FORBIDDEN', message: res.error || 'Mesaj silinemedi.' });
            return;
          }
          broadcastRoom(
            currentServerId,
            {
              type: 'message-deleted',
              serverId: currentServerId,
              channelId: res.channelId,
              messageId: res.id,
              pinnedMessages: res.wasPinned ? store.getPinnedMessages(currentServerId, res.channelId) : undefined,
            },
            null,
            true
          );
          sendJson(ws, { type: 'saved-messages-updated', savedMessages: store.getSavedMessages(selfUser.id) });
        } catch {
          sendJson(ws, { type: 'error', message: 'Mesaj silinirken hata oluştu.' });
        }
      }
    });

    ws.on('close', detachSocket);
    ws.on('error', detachSocket);
  });

  const hb = setInterval(() => {
    wss.clients.forEach((ws) => {
      if (!ws.isAlive) return ws.terminate();
      ws.isAlive = false;
      ws.ping();
    });
  }, 12000);
  wss.on('close', () => clearInterval(hb));

  return {
    store,
    music,
    cloudSync,
    start(port = DEFAULT_PORT, host = DEFAULT_HOST) {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          server.off('error', reject);
          resolve({ port: server.address().port, host, dbPath: store.dbPath });
        });
      });
    },
    async stop() {
      clearInterval(hb);
      clearInterval(rlPruneTimer);
      music.destroy();
      await cloudSync.close();
      return new Promise((resolve) => {
        wss.close(() => {
          server.close(() => {
            store.close();
            resolve();
          });
        });
      });
    },
  };
}

async function startMainServer() {
  const dataDir = resolveDataDir();
  const cloudSync = createCloudSync({ dataDir, databaseUrl: process.env.DATABASE_URL });
  if (cloudSync.enabled) {
    const r = await cloudSync.restoreIfNeeded();
    if (r.restored) {
      console.log(`[cloud-sync] Bulut PostgreSQL yedeğinden geri yüklendi (${Math.round(r.bytes / 1024)} KB -> ${Math.round(r.compressedBytes / 1024)} KB gzip).`);
    } else {
      console.log(`[cloud-sync] Aktif (${r.reason}).`);
    }
  }
  const srv = createSeseGelServer({ dataDir, cloudSync });
  const { port, dbPath } = await srv.start(DEFAULT_PORT, DEFAULT_HOST);
  console.log(`ÇakmaDC Sunucusu calisiyor (Port: ${port}, SQLite: ${dbPath}, CloudSync: ${cloudSync.enabled ? 'ON' : 'OFF'})`);

  let shuttingDown = false;
  const gracefulShutdown = async (sig) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[server] ${sig} alındı — bulut yedeği kaydedilip kapatılıyor...`);
    try { await srv.stop(); } catch {}
    process.exit(0);
  };
  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
  process.on('SIGINT', () => gracefulShutdown('SIGINT'));
  return srv;
}

if (require.main === module) {
  startMainServer().catch((err) => {
    console.error('Sunucu başlatma hatası:', err);
    process.exit(1);
  });
}

module.exports = { createSeseGelServer, startMainServer };

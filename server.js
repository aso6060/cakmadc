const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const { WebSocketServer } = require('ws');
const {
  createDatabase,
  PERM_VIEW_HISTORY,
  PERM_SEND_MESSAGES,
  PERM_MANAGE_CHANNELS,
  PERM_MANAGE_SERVER,
  PERM_KICK_MEMBERS,
  PERM_MANAGE_INVITES,
  PERM_DELETE_SERVER,
} = require('./db');
const { createMusicService } = require('./music');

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
    joinedAt: m.joinedAt,
  };
}

const sendJson = (ws, p) => {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(p));
};

function createSeseGelServer(options = {}) {
  const store = createDatabase({ dataDir: options.dataDir });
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

  // Live sockets by userId & live room presence by serverId
  const liveUsers = new Map(); // userId -> { ws, user, serverId, textChannelId }
  const liveRooms = new Map(); // serverId -> Map(userId -> memberObj)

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

  function getLiveRoom(serverId) {
    if (!liveRooms.has(serverId)) liveRooms.set(serverId, new Map());
    return liveRooms.get(serverId);
  }

  function broadcastRoom(serverId, payload, excludeId = null) {
    const members = liveRooms.get(serverId);
    if (!members) return;
    const msg = JSON.stringify(payload);
    for (const [id, m] of members.entries()) {
      if (id !== excludeId && m.ws.readyState === 1) m.ws.send(msg);
    }
  }

  function countVoiceHumans(serverId, channelId) {
    if (!serverId || !channelId) return 0;
    const members = liveRooms.get(serverId);
    if (!members) return 0;
    let count = 0;
    for (const m of members.values()) {
      if (m.channelId === channelId) count++;
    }
    return count;
  }

  function broadcastVoiceChannel(serverId, channelId, payload) {
    const members = liveRooms.get(serverId);
    if (!members) return;
    const msg = JSON.stringify(payload);
    for (const m of members.values()) {
      if (m.channelId === channelId && m.ws.readyState === 1) m.ws.send(msg);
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
    broadcastVoiceChannel(serverId, channelId, { type: 'music-notice', channelId, message });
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
  app.post('/api/auth/restore-backup', express.json({ limit: '2mb' }), (req, res) => {
    if (!checkRateLimit(`rst:${getClientIp(req)}`, 10, 60_000)) {
      return res.status(429).json({ ok: false, error: 'Çok fazla deneme, biraz bekle.' });
    }
    const r = store.restoreClientBackup({
      userId: req.body?.userId,
      sessionToken: req.body?.sessionToken,
      name: req.body?.name,
      avatar: req.body?.avatar,
      servers: req.body?.servers,
      messagesByChannel: req.body?.messagesByChannel,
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
    let online = 0, inVoice = 0;
    for (const members of liveRooms.values()) {
      online += members.size;
      for (const m of members.values()) if (m.channelId) inVoice++;
    }
    const dbStats = store.getStats();
    res.json({
      ok: true,
      app: 'ÇakmaDC-Cloud',
      storage: 'sqlite',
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

  app.get('/api/ice-config', (_req, res) => {
    const iceServers = [
      { urls: 'stun:stun.cloudflare.com:3478' },
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
      { urls: 'stun:stun.nextcloud.com:443' },
    ];
    if (process.env.TURN_URL) {
      const t = { urls: process.env.TURN_URL.split(',').map((u) => u.trim()).filter(Boolean) };
      if (process.env.TURN_USER) t.username = process.env.TURN_USER;
      if (process.env.TURN_PASS) t.credential = process.env.TURN_PASS;
      iceServers.push(t);
    }
    res.json({ iceServers, maxPeersPerChannel: MAX_PEERS_PER_CHANNEL });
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
    let currentServerId = null;
    let currentTextChannelId = null;

    const notifyWatcherCount = (serverId, targetId) => {
      const members = liveRooms.get(serverId);
      if (!members || !targetId) return;
      const target = members.get(targetId);
      if (!target) return;
      let count = 0;
      for (const m of members.values()) {
        if (m.id !== targetId && m.watchingPeerId === targetId && m.channelId && m.channelId === target.channelId) count++;
      }
      sendJson(target.ws, { type: 'watchers-updated', count });
    };

    const detachFromRoom = () => {
      if (currentServerId && selfUser) {
        const srvId = currentServerId;
        const members = liveRooms.get(srvId);
        const cur = members?.get(selfUser.id);
        if (cur && cur.ws === ws) {
          const prevWatch = cur.watchingPeerId;
          const prevVoiceCh = cur.channelId;
          members.delete(selfUser.id);
          broadcastRoom(srvId, { type: 'member-left', peerId: selfUser.id });
          if (prevWatch) notifyWatcherCount(srvId, prevWatch);
          if (prevVoiceCh) {
            music.onVoiceChannelMembersChanged(srvId, prevVoiceCh, countVoiceHumans(srvId, prevVoiceCh), broadcastMusicRoom);
          }
        }
      }
      currentServerId = null;
      currentTextChannelId = null;
    };

    const detachSocket = () => {
      detachFromRoom();
      if (selfUser && liveUsers.get(selfUser.id)?.ws === ws) {
        liveUsers.delete(selfUser.id);
      }
    };

    const enterServerRoom = (serverId, requestedTextChId = null, lastSeq = 0, muted = false, deafened = false) => {
      if (!selfUser) return false;
      const userServers = store.getUserServers(selfUser.id);
      const targetSrvMeta = userServers.find((s) => s.id === serverId);
      if (!targetSrvMeta) return false;

      detachFromRoom();

      const { textChannels, voiceChannels } = store.getServerChannels(serverId);
      const activeTextCh =
        textChannels.find((c) => c.id === requestedTextChId) ||
        textChannels.find((c) => c.id === selfUser.last_channel_id) ||
        textChannels[0] ||
        { id: 'genel', name: 'genel', type: 'text', locked: true };

      currentServerId = serverId;
      currentTextChannelId = activeTextCh.id;
      store.setUserLastLocation(selfUser.id, serverId, activeTextCh.id);
      selfUser = store.getUser(selfUser.id) || selfUser;

      const uEntry = liveUsers.get(selfUser.id);
      if (uEntry) { uEntry.serverId = serverId; uEntry.textChannelId = activeTextCh.id; }

      const members = getLiveRoom(serverId);
      const member = {
        ws,
        id: selfUser.id,
        name: selfUser.name,
        avatar: selfUser.avatar,
        roleName: targetSrvMeta.roleName,
        isOwner: targetSrvMeta.isOwner,
        channelId: null, // NEVER auto-join voice channel on startup/switch!
        watchingPeerId: null,
        muted: Boolean(muted),
        deafened: Boolean(deafened),
        camOn: false,
        screenOn: false,
        speaking: false,
        camStreamId: null,
        screenStreamId: null,
        joinedAt: targetSrvMeta.joinedAt,
      };
      members.set(selfUser.id, member);

      const auth = store.canAccessChannel(serverId, selfUser.id, activeTextCh.id, PERM_VIEW_HISTORY);
      let history = { messages: [], hasMore: false, oldestSeq: null, latestSeq: null };
      let missedMessages = null;
      if (auth.ok) {
        if (Number(lastSeq) > 0) {
          missedMessages = store.getMissedMessages(serverId, activeTextCh.id, Number(lastSeq), 200);
        }
        history = store.getRecentMessages(serverId, activeTextCh.id, PAGE_SIZE);
      }

      const registeredMembers = store.getServerMembers(serverId).map((m) => ({
        id: m.id,
        name: m.name,
        avatar: m.avatar || '',
        role: m.role_name,
        isOwner: m.id === targetSrvMeta.ownerId,
        online: members.has(m.id),
      }));

      sendJson(ws, {
        type: 'server-snapshot',
        selfId: selfUser.id,
        user: { id: selfUser.id, name: selfUser.name, avatar: selfUser.avatar },
        servers: userServers,
        groupId: targetSrvMeta.id,
        serverName: targetSrvMeta.name,
        serverIcon: targetSrvMeta.icon,
        isOwner: targetSrvMeta.isOwner,
        role: targetSrvMeta.roleName,
        textChannels,
        activeTextChannelId: activeTextCh.id,
        channels: voiceChannels,
        members: Array.from(members.values()).map(serializeMember),
        registeredMembers,
        chatHistory: history.messages,
        hasMoreHistory: history.hasMore,
        oldestSeq: history.oldestSeq,
        latestSeq: history.latestSeq,
        missedMessages,
        musicBots: music.getServerBots(serverId),
        serverNow: Date.now(),
        maxPeersPerChannel: MAX_PEERS_PER_CHANNEL,
      });
      broadcastRoom(serverId, { type: 'member-joined', member: serializeMember(member) }, selfUser.id);
      return true;
    };

    const sendNoServers = (notice = '') => {
      detachFromRoom();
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
        if (!currentServerId || !selfUser) return;
        const members = liveRooms.get(currentServerId);
        const sender = members?.get(selfUser.id);
        if (!sender || !sender.channelId) return;
        const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
        if (buf.length < 10) return;
        const magic = buf.toString('ascii', 0, 4);
        if (magic !== 'CDA1' && magic !== 'CDV1') return;

        const idBuf = Buffer.from(selfUser.id, 'utf8');
        const out = Buffer.allocUnsafe(5 + idBuf.length + (buf.length - 4));
        out.write(magic, 0, 4, 'ascii');
        out.writeUInt8(idBuf.length, 4);
        idBuf.copy(out, 5);
        buf.copy(out, 5 + idBuf.length, 4);

        const maxBuf = magic === 'CDV1' ? 768 * 1024 : 131072;
        for (const [id, m] of members.entries()) {
          if (id === selfUser.id || m.channelId !== sender.channelId || m.ws.readyState !== 1) continue;
          if (magic === 'CDV1' && m.watchingPeerId !== selfUser.id) continue;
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
        liveUsers.set(user.id, { ws, user, serverId: null, textChannelId: null });

        // If opening with a pending invite code, redeem it first!
        let invitedServerId = null;
        if (typeof data.inviteCode === 'string' && data.inviteCode.trim()) {
          const r = store.redeemInvite(data.inviteCode, user.id);
          if (r.ok) invitedServerId = r.server.id;
          else sendJson(ws, { type: 'error', message: r.error });
        }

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
        enterServerRoom(pickId, reqTextCh, reqLastSeq, data.muted, data.deafened);
        return;
      }

      if (!selfUser) {
        sendJson(ws, { type: 'auth-invalid', message: 'Önce oturum açmalısın.' });
        return;
      }

      // ---- SERVER MANAGEMENT (AVAILABLE EVEN WITH 0 SERVERS) ----
      if (data.type === 'create-server') {
        if (!checkRateLimit(`csrv:${selfUser.id}`, 5, 60_000)) {
          sendJson(ws, { type: 'error', code: 'RATE_LIMITED', message: 'Çok hızlı sunucu oluşturuyorsun, biraz bekle.' });
          return;
        }
        const rawInput = typeof data.name === 'string' ? data.name.trim() : '';
        if (!rawInput) { sendJson(ws, { type: 'error', message: 'Sunucu adı yazmalısın.' }); return; }

        // Davet linki veya mevcut bir davet kodu yanlışlıkla "Sunucu Kur" kutusuna yapıştırıldıysa yeni sunucu açma, doğrudan mevcut sunucuya katıl!
        const urlInviteMatch = rawInput.match(/(?:cakmadc:\/\/|çakmadc:\/\/|\/davet\/|\/invite\/)([a-zA-Z0-9_-]{4,32})/i);
        const looksLikeUrl = /(?:https?:\/\/|cakmadc:\/\/|çakmadc:\/\/|onrender\.com|\/davet\/|\/invite\/)/i.test(rawInput);
        const candidateCode = urlInviteMatch ? urlInviteMatch[1] : (!/\s/.test(rawInput) && rawInput.length >= 6 && rawInput.length <= 24 ? rawInput : '');
        if (candidateCode && store.findActiveInvite(candidateCode)) {
          const joined = store.redeemInvite(candidateCode, selfUser.id);
          if (joined.ok) {
            enterServerRoom(joined.server.id, null, 0, false, false);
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
        enterServerRoom(srv.id, 'genel', 0, false, false);
        return;
      }

      if (data.type === 'join-invite') {
        if (!checkRateLimit(`jinv:${selfUser.id}`, 15, 60_000)) {
          sendJson(ws, { type: 'error', code: 'RATE_LIMITED', message: 'Çok fazla davet denemesi, biraz bekle.' });
          return;
        }
        const res = store.redeemInvite(data.code, selfUser.id);
        if (!res.ok) { sendJson(ws, { type: 'error', message: res.error }); return; }
        enterServerRoom(res.server.id, null, 0, false, false);
        return;
      }

      if (data.type === 'open-server') {
        const sid = sanitizeId(data.serverId);
        if (!enterServerRoom(sid, sanitizeId(data.textChannelId), 0, false, false)) {
          const list = store.getUserServers(selfUser.id);
          if (list.length > 0) enterServerRoom(list[0].id, null, 0, false, false);
          else sendNoServers('Artık bu sunucunun üyesi değilsin.');
        }
        return;
      }

      if (data.type === 'leave-server') {
        const targetSid = sanitizeId(data.serverId) || currentServerId;
        const lRes = store.leaveServer(targetSid, selfUser.id);
        if (!lRes.ok) {
          sendJson(ws, { type: 'error', code: 'FORBIDDEN', message: lRes.error });
          return;
        }
        if (targetSid === currentServerId) detachFromRoom();
        sendJson(ws, {
          type: 'server-left',
          serverId: targetSid,
          serverName: lRes.serverName,
          servers: store.getUserServers(selfUser.id),
        });
        return;
      }

      if (data.type === 'get-messages') {
        const targetServerId = sanitizeId(data.serverId) || currentServerId;
        const targetChannelId = sanitizeId(data.channelId) || currentTextChannelId || 'genel';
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

      if (data.type === 'state' && !currentServerId) {
        const nextName = typeof data.name === 'string' ? sanitizeName(data.name) : selfUser.name;
        const nextAv = typeof data.avatar === 'string' ? sanitizeAvatar(data.avatar) : selfUser.avatar;
        selfUser = store.updateUserProfile(selfUser.id, nextName, nextAv);
        return;
      }

      if (!currentServerId) return;
      const members = liveRooms.get(currentServerId);
      const selfMember = members?.get(selfUser.id);
      if (!selfMember) return;

      if (data.type === 'open-text-channel') {
        const chId = sanitizeId(data.channelId);
        const auth = store.canAccessChannel(currentServerId, selfUser.id, chId, PERM_VIEW_HISTORY);
        if (!auth.ok || auth.channel.type !== 'text') {
          sendJson(ws, { type: 'error', code: 'FORBIDDEN', message: auth.reason || 'Yazı kanalı bulunamadı.' });
          return;
        }
        currentTextChannelId = chId;
        store.setUserLastLocation(selfUser.id, currentServerId, chId);
        const uEntry = liveUsers.get(selfUser.id);
        if (uEntry) uEntry.textChannelId = chId;
        const page = store.getRecentMessages(currentServerId, chId, PAGE_SIZE);
        sendJson(ws, {
          type: 'text-channel-opened',
          serverId: currentServerId,
          channelId: chId,
          chatHistory: page.messages,
          hasMoreHistory: page.hasMore,
          oldestSeq: page.oldestSeq,
          latestSeq: page.latestSeq,
        });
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
      } else if (data.type === 'join-channel') {
        const { voiceChannels } = store.getServerChannels(currentServerId);
        const reqCh = sanitizeId(data.channelId);
        const target = voiceChannels.find((c) => c.id === reqCh) || voiceChannels[0];
        if (!target) return;
        let count = 0;
        for (const m of members.values()) if (m.id !== selfUser.id && m.channelId === target.id) count++;
        if (count >= MAX_PEERS_PER_CHANNEL) { sendJson(ws, { type: 'error', message: 'Ses kanalı dolu.' }); return; }

        const fromChannelId = selfMember.channelId;
        if (fromChannelId !== target.id && selfMember.watchingPeerId) {
          const pw = selfMember.watchingPeerId;
          selfMember.watchingPeerId = null;
          notifyWatcherCount(currentServerId, pw);
        }
        selfMember.channelId = target.id;
        if (typeof data.muted === 'boolean') selfMember.muted = data.muted;
        if (typeof data.deafened === 'boolean') selfMember.deafened = data.deafened;
        if (typeof data.camOn === 'boolean') selfMember.camOn = data.camOn;
        if (typeof data.screenOn === 'boolean') selfMember.screenOn = data.screenOn;
        selfMember.camStreamId = data.camStreamId || null;
        selfMember.screenStreamId = data.screenStreamId || null;

        const peersInCh = Array.from(members.values()).filter((m) => m.id !== selfUser.id && m.channelId === target.id).map(serializeMember);
        sendJson(ws, { type: 'voice-joined', channelId: target.id, peers: peersInCh });
        broadcastRoom(currentServerId, { type: 'member-moved', member: serializeMember(selfMember), fromChannelId, toChannelId: target.id }, selfUser.id);
        if (fromChannelId && fromChannelId !== target.id) {
          music.onVoiceChannelMembersChanged(currentServerId, fromChannelId, countVoiceHumans(currentServerId, fromChannelId), broadcastMusicRoom);
        }
        music.onVoiceChannelMembersChanged(currentServerId, target.id, countVoiceHumans(currentServerId, target.id), broadcastMusicRoom);
        sendJson(ws, { type: 'music-state', ...music.getRoomSnapshot(currentServerId, target.id) });
      } else if (data.type === 'leave-channel') {
        if (!selfMember.channelId) return;
        const fromChannelId = selfMember.channelId;
        const prevWatch = selfMember.watchingPeerId;
        selfMember.channelId = null; selfMember.watchingPeerId = null; selfMember.camOn = false; selfMember.screenOn = false;
        selfMember.speaking = false; selfMember.camStreamId = null; selfMember.screenStreamId = null;
        if (prevWatch) notifyWatcherCount(currentServerId, prevWatch);
        for (const m of members.values()) if (m.watchingPeerId === selfUser.id) m.watchingPeerId = null;
        broadcastRoom(currentServerId, { type: 'member-moved', member: serializeMember(selfMember), fromChannelId, toChannelId: null }, selfUser.id);
        music.onVoiceChannelMembersChanged(currentServerId, fromChannelId, countVoiceHumans(currentServerId, fromChannelId), broadcastMusicRoom);
      } else if (data.type === 'watch-stream') {
        const prevWatch = selfMember.watchingPeerId;
        const nextWatch = typeof data.targetPeerId === 'string' && members.has(data.targetPeerId) ? data.targetPeerId : null;
        selfMember.watchingPeerId = nextWatch;
        if (prevWatch && prevWatch !== nextWatch) notifyWatcherCount(currentServerId, prevWatch);
        if (nextWatch) notifyWatcherCount(currentServerId, nextWatch);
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
        broadcastRoom(currentServerId, { type: 'channels-updated', channels: updated.voiceChannels, textChannels: updated.textChannels, createdId: id });
      } else if (data.type === 'delete-channel') {
        const perm = store.hasServerPerm(currentServerId, selfUser.id, PERM_MANAGE_CHANNELS);
        if (!perm.ok) { sendJson(ws, { type: 'error', code: 'FORBIDDEN', message: perm.reason }); return; }
        const chId = sanitizeId(data.channelId);
        if (Array.from(members.values()).some((m) => m.channelId === chId)) {
          sendJson(ws, { type: 'error', message: 'İçinde konuşan varken ses kanalı silinemez.' });
          return;
        }
        const res = store.deleteChannel(currentServerId, chId);
        if (res.deleted) {
          broadcastRoom(currentServerId, { type: 'channels-updated', channels: res.voiceChannels, textChannels: res.textChannels, deletedId: chId });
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

        const kickedLive = members.get(targetId);
        if (kickedLive) {
          const kickedVoiceCh = kickedLive.channelId;
          members.delete(targetId);
          broadcastRoom(currentServerId, { type: 'member-left', peerId: targetId });
          if (kickedVoiceCh) {
            music.onVoiceChannelMembersChanged(currentServerId, kickedVoiceCh, countVoiceHumans(currentServerId, kickedVoiceCh), broadcastMusicRoom);
          }
          sendJson(kickedLive.ws, {
            type: 'kicked',
            serverId: currentServerId,
            serverName: perm.server.name,
            servers: store.getUserServers(targetId),
          });
        }
        sendJson(ws, { type: 'member-kicked-ok', targetUserId: targetId });
      } else if (data.type === 'delete-server') {
        const targetSid = sanitizeId(data.serverId) || currentServerId;
        const perm = store.hasServerPerm(targetSid, selfUser.id, PERM_DELETE_SERVER);
        if (!perm.ok) { sendJson(ws, { type: 'error', code: 'FORBIDDEN', message: perm.reason }); return; }
        const srvName = perm.server.name;
        const affectedMembers = Array.from((liveRooms.get(targetSid) || new Map()).values());
        music.cleanupServer(targetSid);
        store.deleteServer(targetSid);
        liveRooms.delete(targetSid);

        let notifiedOwner = false;
        for (const m of affectedMembers) {
          if (m.id === selfUser.id) notifiedOwner = true;
          const remaining = store.getUserServers(m.id);
          sendJson(m.ws, { type: 'server-deleted', serverId: targetSid, serverName: srvName, servers: remaining });
        }
        if (!notifiedOwner) {
          sendJson(ws, { type: 'server-deleted', serverId: targetSid, serverName: srvName, servers: store.getUserServers(selfUser.id) });
        }
        if (targetSid === currentServerId) {
          currentServerId = null;
          currentTextChannelId = null;
        }
      } else if (data.type === 'signal') {
        const target = members.get(data.to);
        if (!target) return;
        sendJson(target.ws, { type: 'signal', from: selfUser.id, description: data.description || undefined, candidate: data.candidate || undefined });
      } else if (data.type === 'state') {
        let profileChanged = false;
        if (typeof data.name === 'string') { selfMember.name = sanitizeName(data.name); profileChanged = true; }
        if (typeof data.avatar === 'string') { selfMember.avatar = sanitizeAvatar(data.avatar); profileChanged = true; }
        if (profileChanged) selfUser = store.updateUserProfile(selfUser.id, selfMember.name, selfMember.avatar);
        if (typeof data.muted === 'boolean') selfMember.muted = data.muted;
        if (typeof data.deafened === 'boolean') selfMember.deafened = data.deafened;
        if (typeof data.camOn === 'boolean') selfMember.camOn = data.camOn;
        if (typeof data.screenOn === 'boolean') selfMember.screenOn = data.screenOn;
        if (typeof data.speaking === 'boolean') selfMember.speaking = data.speaking;
        if ('camStreamId' in data) selfMember.camStreamId = data.camStreamId || null;
        if ('screenStreamId' in data) selfMember.screenStreamId = data.screenStreamId || null;
        broadcastRoom(currentServerId, { type: 'member-state', member: serializeMember(selfMember) }, selfUser.id);
      } else if (data.type === 'music-play' || data.type === 'music-search' || data.type === 'music-pick' ||
                 data.type === 'music-radio' || data.type === 'music-pause' || data.type === 'music-resume' ||
                 data.type === 'music-skip' || data.type === 'music-wrong' || data.type === 'music-stop' ||
                 data.type === 'music-track-ended' || data.type === 'music-track-error' || data.type === 'music-duration') {
        // Sadece o sesli odada bulunan kullanıcılar müzik komutu verebilir (sunucu taraflı kontrol)
        const voiceChId = selfMember.channelId;
        if (!voiceChId) {
          sendJson(ws, { type: 'error', code: 'VOICE_REQUIRED', message: 'Müzik komutu vermek için önce bir ses kanalına gir.' });
          return;
        }
        const srvId = currentServerId;
        const uid = selfUser.id;
        const uName = selfMember.name;

        if (data.type === 'music-play') {
          music.handlePlayInput(srvId, voiceChId, data.query, uid, uName, broadcastMusicRoom).then((res) => {
            if (!res.ok) {
              sendJson(ws, { type: 'error', code: res.code || 'MUSIC_ERROR', message: res.error });
            } else if (res.isPlaylist) {
              notifyVoiceMusic(srvId, voiceChId, `Playlist eklendi: ${res.playlistTitle} (${res.addedCount} parça)`);
            } else if (res.queued) {
              sendJson(ws, { type: 'music-notice', channelId: voiceChId, message: `Sıraya eklendi: ${res.track.title}` });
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
          else if (res.queued) sendJson(ws, { type: 'music-notice', channelId: voiceChId, message: `Sıraya eklendi: ${res.track.title}` });
        } else if (data.type === 'music-radio') {
          const res = music.handleRadioInput(srvId, voiceChId, data.query, uName, broadcastMusicRoom);
          if (!res.ok) sendJson(ws, { type: 'error', message: res.error });
          else if (res.queued) sendJson(ws, { type: 'music-notice', channelId: voiceChId, message: `Radyo sıraya eklendi: ${res.track.title}` });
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
      } else if (data.type === 'chat') {
        if (!checkRateLimit(`chat:${selfUser.id}`, 8, 5_000)) {
          sendJson(ws, { type: 'error', code: 'RATE_LIMITED', message: 'Çok hızlı mesaj gönderiyorsun, biraz yavaşla.' });
          return;
        }
        const chId = sanitizeId(data.channelId) || currentTextChannelId || 'genel';
        const auth = store.canAccessChannel(currentServerId, selfUser.id, chId, PERM_SEND_MESSAGES);
        if (!auth.ok) { sendJson(ws, { type: 'error', code: 'FORBIDDEN', message: auth.reason }); return; }
        const text = typeof data.text === 'string' ? data.text.trim().slice(0, 600) : '';
        const attId = data.attachment && typeof data.attachment.id === 'string' && /^[a-f0-9]{8,24}$/.test(data.attachment.id)
          ? data.attachment.id
          : null;
        if (!text && !attId) return;
        try {
          const saved = store.createMessage({
            serverId: currentServerId,
            channelId: chId,
            userId: selfUser.id,
            authorName: selfMember.name,
            authorAvatar: selfMember.avatar,
            text,
            attachmentId: attId,
            ts: Date.now(),
          });
          if (saved) broadcastRoom(currentServerId, { type: 'chat', ...saved });
        } catch {
          sendJson(ws, { type: 'error', message: 'Mesaj veritabanına kaydedilemedi.' });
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
    start(port = DEFAULT_PORT, host = DEFAULT_HOST) {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          server.off('error', reject);
          resolve({ port: server.address().port, host, dbPath: store.dbPath });
        });
      });
    },
    stop() {
      clearInterval(hb);
      clearInterval(rlPruneTimer);
      music.destroy();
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

if (require.main === module) {
  createSeseGelServer().start(DEFAULT_PORT, DEFAULT_HOST).then(({ port, dbPath }) => {
    console.log(`ÇakmaDC Sunucusu calisiyor (Port: ${port}, SQLite: ${dbPath})`);
  });
}

module.exports = { createSeseGelServer };

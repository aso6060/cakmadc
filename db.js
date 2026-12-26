const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');

const PERM_VIEW_HISTORY = 1 << 0;
const PERM_SEND_MESSAGES = 1 << 1;
const PERM_MANAGE_CHANNELS = 1 << 2;
const PERM_MANAGE_SERVER = 1 << 3;
const PERM_KICK_MEMBERS = 1 << 4;
const PERM_MANAGE_INVITES = 1 << 5;
const PERM_DELETE_SERVER = 1 << 6;
const PERM_MEMBER_DEFAULT = PERM_VIEW_HISTORY | PERM_SEND_MESSAGES;
const PERM_OWNER_ALL =
  PERM_VIEW_HISTORY |
  PERM_SEND_MESSAGES |
  PERM_MANAGE_CHANNELS |
  PERM_MANAGE_SERVER |
  PERM_KICK_MEMBERS |
  PERM_MANAGE_INVITES |
  PERM_DELETE_SERVER;

const DEFAULT_TEXT_CHANNEL = 'genel';
const INVITE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function resolveDataDir(customDir) {
  const dir = customDir || process.env.DATA_DIR || path.join(os.homedir(), '.cakmadc-data');
  return path.resolve(dir);
}

function hashToken(rawToken) {
  return crypto.createHash('sha256').update(String(rawToken || '')).digest('hex');
}

function generateInviteCode(len = 10) {
  const bytes = crypto.randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i++) {
    out += INVITE_ALPHABET[bytes[i] % INVITE_ALPHABET.length];
  }
  return out;
}

const MIGRATIONS = [
  {
    version: 1,
    name: 'initial_schema',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS users (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          avatar TEXT NOT NULL DEFAULT '',
          created_at INTEGER NOT NULL,
          last_seen_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS servers (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          icon TEXT NOT NULL DEFAULT '',
          owner_id TEXT NOT NULL,
          invite_code TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          FOREIGN KEY (owner_id) REFERENCES users(id)
        );

        CREATE TABLE IF NOT EXISTS roles (
          id TEXT PRIMARY KEY,
          server_id TEXT NOT NULL,
          name TEXT NOT NULL,
          permissions INTEGER NOT NULL,
          position INTEGER NOT NULL DEFAULT 0,
          FOREIGN KEY (server_id) REFERENCES servers(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS memberships (
          server_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          role_id TEXT NOT NULL,
          joined_at INTEGER NOT NULL,
          PRIMARY KEY (server_id, user_id),
          FOREIGN KEY (server_id) REFERENCES servers(id) ON DELETE CASCADE,
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
          FOREIGN KEY (role_id) REFERENCES roles(id)
        );

        CREATE TABLE IF NOT EXISTS channels (
          server_id TEXT NOT NULL,
          id TEXT NOT NULL,
          name TEXT NOT NULL,
          type TEXT NOT NULL DEFAULT 'voice',
          locked INTEGER NOT NULL DEFAULT 0,
          min_perm INTEGER NOT NULL DEFAULT 1,
          position INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (server_id, id),
          FOREIGN KEY (server_id) REFERENCES servers(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS messages (
          seq INTEGER PRIMARY KEY AUTOINCREMENT,
          id TEXT NOT NULL UNIQUE,
          server_id TEXT NOT NULL,
          channel_id TEXT NOT NULL DEFAULT 'genel',
          user_id TEXT NOT NULL,
          author_name TEXT NOT NULL,
          author_avatar TEXT NOT NULL DEFAULT '',
          text TEXT NOT NULL DEFAULT '',
          created_at INTEGER NOT NULL,
          FOREIGN KEY (server_id) REFERENCES servers(id) ON DELETE CASCADE,
          FOREIGN KEY (user_id) REFERENCES users(id)
        );

        CREATE INDEX IF NOT EXISTS idx_messages_srv_ch_seq
          ON messages(server_id, channel_id, seq DESC);

        CREATE TABLE IF NOT EXISTS attachments (
          id TEXT PRIMARY KEY,
          message_id TEXT,
          server_id TEXT NOT NULL DEFAULT 'ana-grup',
          uploader_id TEXT,
          name TEXT NOT NULL,
          mime TEXT NOT NULL,
          size INTEGER NOT NULL,
          is_image INTEGER NOT NULL DEFAULT 0,
          url TEXT NOT NULL,
          disk_path TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE SET NULL
        );

        CREATE INDEX IF NOT EXISTS idx_attachments_msg
          ON attachments(message_id);
      `);
    },
  },
  {
    version: 2,
    name: 'auth_sessions_invites_and_owner_perms',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS sessions (
          token_hash TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          last_used_at INTEGER NOT NULL,
          revoked INTEGER NOT NULL DEFAULT 0,
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

        CREATE TABLE IF NOT EXISTS invites (
          code TEXT PRIMARY KEY,
          server_id TEXT NOT NULL,
          created_by TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          expires_at INTEGER,
          max_uses INTEGER,
          uses INTEGER NOT NULL DEFAULT 0,
          revoked INTEGER NOT NULL DEFAULT 0,
          FOREIGN KEY (server_id) REFERENCES servers(id) ON DELETE CASCADE,
          FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_invites_server ON invites(server_id);
      `);

      const cols = new Set(db.prepare('PRAGMA table_info(users)').all().map((c) => c.name));
      if (!cols.has('last_server_id')) db.exec('ALTER TABLE users ADD COLUMN last_server_id TEXT;');
      if (!cols.has('last_channel_id')) db.exec('ALTER TABLE users ADD COLUMN last_channel_id TEXT;');

      // Upgrade existing owner roles to full owner permission bitmask non-destructively
      db.prepare("UPDATE roles SET permissions = ? WHERE id LIKE '%:owner'").run(PERM_OWNER_ALL);
      db.prepare("UPDATE roles SET permissions = ? WHERE id LIKE '%:member'").run(PERM_MEMBER_DEFAULT);
    },
  },
  {
    version: 3,
    name: 'channel_date_and_membership_indexes',
    up(db) {
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_messages_srv_ch_created
          ON messages(server_id, channel_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_memberships_user
          ON memberships(user_id);
        CREATE INDEX IF NOT EXISTS idx_attachments_server
          ON attachments(server_id);
      `);
    },
  },
  {
    version: 4,
    name: 'rich_messages_reactions_pins_bookmarks',
    up(db) {
      const mCols = new Set(db.prepare('PRAGMA table_info(messages)').all().map((c) => c.name));
      if (!mCols.has('reply_to_id')) db.exec('ALTER TABLE messages ADD COLUMN reply_to_id TEXT;');
      if (!mCols.has('pinned')) db.exec('ALTER TABLE messages ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;');
      if (!mCols.has('pinned_at')) db.exec('ALTER TABLE messages ADD COLUMN pinned_at INTEGER;');
      if (!mCols.has('pinned_by')) db.exec('ALTER TABLE messages ADD COLUMN pinned_by TEXT;');

      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_messages_pinned
          ON messages(server_id, channel_id, pinned, pinned_at DESC);

        CREATE TABLE IF NOT EXISTS message_reactions (
          message_id TEXT NOT NULL,
          server_id TEXT NOT NULL,
          channel_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          emoji TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          PRIMARY KEY (message_id, user_id, emoji),
          FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_reactions_msg
          ON message_reactions(message_id);

        CREATE TABLE IF NOT EXISTS saved_messages (
          user_id TEXT NOT NULL,
          message_id TEXT NOT NULL,
          server_id TEXT NOT NULL,
          channel_id TEXT NOT NULL,
          server_name TEXT NOT NULL DEFAULT '',
          channel_name TEXT NOT NULL DEFAULT '',
          author_id TEXT NOT NULL DEFAULT '',
          author_name TEXT NOT NULL DEFAULT '',
          author_avatar TEXT NOT NULL DEFAULT '',
          text_preview TEXT NOT NULL DEFAULT '',
          has_attachment INTEGER NOT NULL DEFAULT 0,
          attachment_name TEXT NOT NULL DEFAULT '',
          message_ts INTEGER NOT NULL,
          saved_at INTEGER NOT NULL,
          PRIMARY KEY (user_id, message_id),
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_saved_user
          ON saved_messages(user_id, saved_at DESC);
      `);
    },
  },
  {
    version: 5,
    name: 'forwarded_messages_and_polls',
    up(db) {
      const mCols = new Set(db.prepare('PRAGMA table_info(messages)').all().map((c) => c.name));
      if (!mCols.has('forwarded_meta')) db.exec('ALTER TABLE messages ADD COLUMN forwarded_meta TEXT;');

      db.exec(`
        CREATE TABLE IF NOT EXISTS polls (
          id TEXT PRIMARY KEY,
          message_id TEXT NOT NULL UNIQUE,
          server_id TEXT NOT NULL,
          channel_id TEXT NOT NULL,
          creator_id TEXT NOT NULL,
          question TEXT NOT NULL,
          options_json TEXT NOT NULL,
          allow_multiple INTEGER NOT NULL DEFAULT 0,
          expires_at INTEGER,
          closed INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL,
          FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_polls_msg ON polls(message_id);

        CREATE TABLE IF NOT EXISTS poll_votes (
          poll_id TEXT NOT NULL,
          option_index INTEGER NOT NULL,
          user_id TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          PRIMARY KEY (poll_id, option_index, user_id),
          FOREIGN KEY (poll_id) REFERENCES polls(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_poll_votes_poll ON poll_votes(poll_id);
      `);
    },
  },
  {
    version: 6,
    name: 'e2ee_public_keys_and_envelopes',
    up(db) {
      const uCols = new Set(db.prepare('PRAGMA table_info(users)').all().map((c) => c.name));
      if (!uCols.has('e2ee_pub_key')) {
        db.exec("ALTER TABLE users ADD COLUMN e2ee_pub_key TEXT NOT NULL DEFAULT '';");
      }
      db.exec(`
        CREATE TABLE IF NOT EXISTS e2ee_keys (
          server_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          key_version INTEGER NOT NULL DEFAULT 1,
          sender_id TEXT NOT NULL,
          sender_pub_key TEXT NOT NULL,
          iv TEXT NOT NULL,
          wrapped_key TEXT NOT NULL,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (server_id, user_id, key_version),
          FOREIGN KEY (server_id) REFERENCES servers(id) ON DELETE CASCADE,
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_e2ee_keys_srv_user ON e2ee_keys(server_id, user_id);
      `);
    },
  },
  {
    version: 7,
    name: 'message_editing_and_direct_messages',
    up(db) {
      const mCols = new Set(db.prepare('PRAGMA table_info(messages)').all().map((c) => c.name));
      if (!mCols.has('edited_at')) db.exec('ALTER TABLE messages ADD COLUMN edited_at INTEGER;');
      const sCols = new Set(db.prepare('PRAGMA table_info(servers)').all().map((c) => c.name));
      if (!sCols.has('is_dm')) db.exec('ALTER TABLE servers ADD COLUMN is_dm INTEGER NOT NULL DEFAULT 0;');
      if (!sCols.has('dm_key')) db.exec('ALTER TABLE servers ADD COLUMN dm_key TEXT;');
      db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_servers_dm_key ON servers(dm_key) WHERE dm_key IS NOT NULL;');
    },
  },
  {
    version: 8,
    name: 'authoritative_channel_read_state',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS channel_read_state (
          user_id TEXT NOT NULL,
          server_id TEXT NOT NULL,
          channel_id TEXT NOT NULL,
          last_read_seq INTEGER NOT NULL DEFAULT 0,
          last_read_msg_id TEXT,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (user_id, server_id, channel_id),
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_channel_read_state_user ON channel_read_state(user_id, server_id);
      `);
    },
  },
  {
    version: 9,
    name: 'transfer_dev_sv_owner_to_batuhan',
    up(db) {
      const srv = db.prepare(`
        SELECT s.id, s.owner_id
        FROM servers s
        JOIN users u ON u.id = s.owner_id
        WHERE s.is_dm = 0 AND TRIM(s.name) = 'Dev. Sv.' AND TRIM(u.name) = 'Kurucu'
        LIMIT 1
      `).get();
      if (!srv) return;

      const target = db.prepare(`
        SELECT u.id
        FROM memberships m
        JOIN users u ON u.id = m.user_id
        LEFT JOIN sessions ses ON ses.user_id = u.id AND ses.revoked = 0
        WHERE m.server_id = ? AND LOWER(TRIM(u.name)) = 'batuhan'
        GROUP BY u.id
        ORDER BY COUNT(ses.token_hash) DESC, u.last_seen_at DESC
        LIMIT 1
      `).get(srv.id);
      if (!target || target.id === srv.owner_id) return;

      const ownerRoleId = `${srv.id}:owner`;
      db.prepare('INSERT OR IGNORE INTO roles (id, server_id, name, permissions, position) VALUES (?, ?, ?, ?, ?)')
        .run(ownerRoleId, srv.id, 'Kurucu', PERM_OWNER_ALL, 100);
      db.prepare('UPDATE servers SET owner_id = ? WHERE id = ?')
        .run(target.id, srv.id);
      db.prepare('UPDATE memberships SET role_id = ? WHERE server_id = ? AND user_id = ?')
        .run(ownerRoleId, srv.id, target.id);

      db.prepare('DELETE FROM memberships WHERE server_id = ? AND user_id = ?')
        .run(srv.id, srv.owner_id);
      db.prepare('DELETE FROM e2ee_keys WHERE server_id = ? AND user_id = ?')
        .run(srv.id, srv.owner_id);
      db.prepare('UPDATE users SET last_server_id = NULL, last_channel_id = NULL WHERE id = ? AND last_server_id = ?')
        .run(srv.owner_id, srv.id);
    },
  },
];

function createDatabase(options = {}) {
  const dataDir = resolveDataDir(options.dataDir);
  const uploadsDir = path.join(dataDir, 'uploads');
  const dbPath = path.join(dataDir, 'cakmadc.db');
  fs.mkdirSync(uploadsDir, { recursive: true });

  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA synchronous = NORMAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at INTEGER NOT NULL
    );
  `);

  const applied = new Set(db.prepare('SELECT version FROM schema_migrations').all().map((r) => r.version));
  for (const mig of MIGRATIONS) {
    if (applied.has(mig.version)) continue;
    db.exec('BEGIN');
    try {
      mig.up(db);
      db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)').run(
        mig.version,
        mig.name,
        Date.now()
      );
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  const stmts = {
    insertUser: db.prepare(`
      INSERT INTO users (id, name, avatar, created_at, last_seen_at, last_server_id, last_channel_id)
      VALUES (?, ?, ?, ?, ?, NULL, NULL)
    `),
    getUser: db.prepare('SELECT id, name, avatar, created_at, last_seen_at, last_server_id, last_channel_id FROM users WHERE id = ?'),
    updateUserProfile: db.prepare('UPDATE users SET name = ?, avatar = ?, last_seen_at = ? WHERE id = ?'),
    updateUserLastLoc: db.prepare('UPDATE users SET last_server_id = ?, last_channel_id = ?, last_seen_at = ? WHERE id = ?'),
    setUserPubKey: db.prepare('UPDATE users SET e2ee_pub_key = ?, last_seen_at = ? WHERE id = ?'),
    getServerMemberPubKeys: db.prepare(`
      SELECT u.id AS user_id, u.e2ee_pub_key AS pub_key
      FROM memberships m
      JOIN users u ON u.id = m.user_id
      WHERE m.server_id = ? AND u.e2ee_pub_key != ''
    `),
    upsertE2eeKey: db.prepare(`
      INSERT INTO e2ee_keys (server_id, user_id, key_version, sender_id, sender_pub_key, iv, wrapped_key, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(server_id, user_id, key_version) DO UPDATE SET
        sender_id = excluded.sender_id,
        sender_pub_key = excluded.sender_pub_key,
        iv = excluded.iv,
        wrapped_key = excluded.wrapped_key,
        updated_at = excluded.updated_at
    `),
    getUserServerE2eeKeys: db.prepare(`
      SELECT server_id, user_id, key_version, sender_id, sender_pub_key, iv, wrapped_key, updated_at
      FROM e2ee_keys
      WHERE server_id = ? AND user_id = ?
      ORDER BY key_version ASC
    `),
    countServerE2eeKeys: db.prepare('SELECT COUNT(*) AS c FROM e2ee_keys WHERE server_id = ?'),
    deleteUserServerE2eeKeys: db.prepare('DELETE FROM e2ee_keys WHERE server_id = ? AND user_id = ?'),
    clearUsersLastServer: db.prepare('UPDATE users SET last_server_id = NULL, last_channel_id = NULL WHERE last_server_id = ?'),

    insertSession: db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, last_used_at, revoked) VALUES (?, ?, ?, ?, 0)'),
    getSessionByHash: db.prepare('SELECT token_hash, user_id, created_at, last_used_at, revoked FROM sessions WHERE token_hash = ?'),
    touchSession: db.prepare('UPDATE sessions SET last_used_at = ? WHERE token_hash = ?'),
    revokeSession: db.prepare('UPDATE sessions SET revoked = 1 WHERE token_hash = ?'),

    getServer: db.prepare('SELECT id, name, icon, owner_id, invite_code, created_at, is_dm, dm_key FROM servers WHERE id = ?'),
    getServerByDmKey: db.prepare('SELECT id, name, icon, owner_id, invite_code, created_at, is_dm, dm_key FROM servers WHERE dm_key = ?'),
    insertServer: db.prepare('INSERT INTO servers (id, name, icon, owner_id, invite_code, created_at) VALUES (?, ?, ?, ?, ?, ?)'),
    insertDmServer: db.prepare('INSERT INTO servers (id, name, icon, owner_id, invite_code, created_at, is_dm, dm_key) VALUES (?, ?, ?, ?, ?, ?, 1, ?)'),
    updateChannelPos: db.prepare('UPDATE channels SET position = ? WHERE server_id = ? AND id = ? AND type = ?'),
    editMessageText: db.prepare('UPDATE messages SET text = ?, edited_at = ? WHERE id = ? AND server_id = ?'),
    updateServerMeta: db.prepare('UPDATE servers SET name = ?, icon = ? WHERE id = ?'),
    deleteServer: db.prepare('DELETE FROM servers WHERE id = ?'),

    insertRole: db.prepare('INSERT OR IGNORE INTO roles (id, server_id, name, permissions, position) VALUES (?, ?, ?, ?, ?)'),
    getMembership: db.prepare(`
      SELECT m.server_id, m.user_id, m.role_id, m.joined_at, r.name AS role_name, r.permissions
      FROM memberships m
      JOIN roles r ON r.id = m.role_id
      WHERE m.server_id = ? AND m.user_id = ?
    `),
    insertMembership: db.prepare('INSERT OR IGNORE INTO memberships (server_id, user_id, role_id, joined_at) VALUES (?, ?, ?, ?)'),
    deleteMembership: db.prepare('DELETE FROM memberships WHERE server_id = ? AND user_id = ?'),
    getUserServers: db.prepare(`
      SELECT s.id, s.name, s.icon, s.owner_id, s.created_at, s.is_dm, s.dm_key,
             m.role_id, m.joined_at, r.name AS role_name, r.permissions
      FROM memberships m
      JOIN servers s ON s.id = m.server_id
      JOIN roles r ON r.id = m.role_id
      WHERE m.user_id = ?
      ORDER BY m.joined_at ASC
    `),
    getServerMembers: db.prepare(`
      SELECT u.id, u.name, u.avatar, u.last_seen_at, m.role_id, r.name AS role_name, r.permissions, m.joined_at
      FROM memberships m
      JOIN users u ON u.id = m.user_id
      JOIN roles r ON r.id = m.role_id
      WHERE m.server_id = ?
      ORDER BY r.position DESC, m.joined_at ASC
    `),

    getChannelsByType: db.prepare(`
      SELECT id, name, type, locked, min_perm, position
      FROM channels WHERE server_id = ? AND type = ?
      ORDER BY position ASC, id ASC
    `),
    getAllChannels: db.prepare(`
      SELECT id, name, type, locked, min_perm, position
      FROM channels WHERE server_id = ?
      ORDER BY position ASC, id ASC
    `),
    getChannel: db.prepare('SELECT id, name, type, locked, min_perm, position FROM channels WHERE server_id = ? AND id = ?'),
    insertChannel: db.prepare(`
      INSERT OR IGNORE INTO channels (server_id, id, name, type, locked, min_perm, position)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `),
    deleteChannel: db.prepare('DELETE FROM channels WHERE server_id = ? AND id = ? AND locked = 0'),
    deleteChannelMessages: db.prepare('DELETE FROM messages WHERE server_id = ? AND channel_id = ?'),
    getServerAttachments: db.prepare('SELECT id, disk_path FROM attachments WHERE server_id = ?'),
    deleteServerAttachments: db.prepare('DELETE FROM attachments WHERE server_id = ?'),

    insertInvite: db.prepare(`
      INSERT INTO invites (code, server_id, created_by, created_at, expires_at, max_uses, uses, revoked)
      VALUES (?, ?, ?, ?, ?, ?, 0, 0)
    `),
    getInvite: db.prepare(`
      SELECT code, server_id, created_by, created_at, expires_at, max_uses, uses, revoked
      FROM invites WHERE code = ?
    `),
    listServerInvites: db.prepare(`
      SELECT code, server_id, created_by, created_at, expires_at, max_uses, uses, revoked
      FROM invites WHERE server_id = ? AND revoked = 0
      ORDER BY created_at DESC LIMIT 20
    `),
    incInviteUses: db.prepare('UPDATE invites SET uses = uses + 1 WHERE code = ?'),
    revokeInvite: db.prepare('UPDATE invites SET revoked = 1 WHERE server_id = ? AND code = ?'),

    insertMessage: db.prepare(`
      INSERT INTO messages (id, server_id, channel_id, user_id, author_name, author_avatar, text, created_at, reply_to_id, forwarded_meta)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    getMessageById: db.prepare(`
      SELECT m.seq, m.id, m.server_id, m.channel_id, m.user_id, m.author_name,
             COALESCE(NULLIF(u.avatar, ''), m.author_avatar, '') AS author_avatar,
             m.text, m.created_at, m.edited_at, m.reply_to_id, m.pinned, m.pinned_at, m.pinned_by, m.forwarded_meta,
             a.id AS att_id, a.name AS att_name, a.mime AS att_mime, a.size AS att_size, a.is_image AS att_is_image, a.url AS att_url, a.disk_path AS att_disk_path,
             rm.id AS r_id, rm.user_id AS r_user_id, rm.author_name AS r_author_name,
             COALESCE(NULLIF(ru.avatar, ''), rm.author_avatar, '') AS r_author_avatar,
             rm.text AS r_text, ra.name AS r_att_name
      FROM messages m
      LEFT JOIN users u ON u.id = m.user_id
      LEFT JOIN attachments a ON a.message_id = m.id
      LEFT JOIN messages rm ON rm.id = m.reply_to_id
      LEFT JOIN users ru ON ru.id = rm.user_id
      LEFT JOIN attachments ra ON ra.message_id = rm.id
      WHERE m.id = ?
    `),
    getRecentMessages: db.prepare(`
      SELECT m.seq, m.id, m.server_id, m.channel_id, m.user_id, m.author_name,
             COALESCE(NULLIF(u.avatar, ''), m.author_avatar, '') AS author_avatar,
             m.text, m.created_at, m.edited_at, m.reply_to_id, m.pinned, m.pinned_at, m.pinned_by, m.forwarded_meta,
             a.id AS att_id, a.name AS att_name, a.mime AS att_mime, a.size AS att_size, a.is_image AS att_is_image, a.url AS att_url,
             rm.id AS r_id, rm.user_id AS r_user_id, rm.author_name AS r_author_name,
             COALESCE(NULLIF(ru.avatar, ''), rm.author_avatar, '') AS r_author_avatar,
             rm.text AS r_text, ra.name AS r_att_name
      FROM messages m
      LEFT JOIN users u ON u.id = m.user_id
      LEFT JOIN attachments a ON a.message_id = m.id
      LEFT JOIN messages rm ON rm.id = m.reply_to_id
      LEFT JOIN users ru ON ru.id = rm.user_id
      LEFT JOIN attachments ra ON ra.message_id = rm.id
      WHERE m.server_id = ? AND m.channel_id = ?
      ORDER BY m.seq DESC LIMIT ?
    `),
    getOlderMessages: db.prepare(`
      SELECT m.seq, m.id, m.server_id, m.channel_id, m.user_id, m.author_name,
             COALESCE(NULLIF(u.avatar, ''), m.author_avatar, '') AS author_avatar,
             m.text, m.created_at, m.edited_at, m.reply_to_id, m.pinned, m.pinned_at, m.pinned_by, m.forwarded_meta,
             a.id AS att_id, a.name AS att_name, a.mime AS att_mime, a.size AS att_size, a.is_image AS att_is_image, a.url AS att_url,
             rm.id AS r_id, rm.user_id AS r_user_id, rm.author_name AS r_author_name,
             COALESCE(NULLIF(ru.avatar, ''), rm.author_avatar, '') AS r_author_avatar,
             rm.text AS r_text, ra.name AS r_att_name
      FROM messages m
      LEFT JOIN users u ON u.id = m.user_id
      LEFT JOIN attachments a ON a.message_id = m.id
      LEFT JOIN messages rm ON rm.id = m.reply_to_id
      LEFT JOIN users ru ON ru.id = rm.user_id
      LEFT JOIN attachments ra ON ra.message_id = rm.id
      WHERE m.server_id = ? AND m.channel_id = ? AND m.seq < ?
      ORDER BY m.seq DESC LIMIT ?
    `),
    getMissedMessages: db.prepare(`
      SELECT m.seq, m.id, m.server_id, m.channel_id, m.user_id, m.author_name,
             COALESCE(NULLIF(u.avatar, ''), m.author_avatar, '') AS author_avatar,
             m.text, m.created_at, m.edited_at, m.reply_to_id, m.pinned, m.pinned_at, m.pinned_by, m.forwarded_meta,
             a.id AS att_id, a.name AS att_name, a.mime AS att_mime, a.size AS att_size, a.is_image AS att_is_image, a.url AS att_url,
             rm.id AS r_id, rm.user_id AS r_user_id, rm.author_name AS r_author_name,
             COALESCE(NULLIF(ru.avatar, ''), rm.author_avatar, '') AS r_author_avatar,
             rm.text AS r_text, ra.name AS r_att_name
      FROM messages m
      LEFT JOIN users u ON u.id = m.user_id
      LEFT JOIN attachments a ON a.message_id = m.id
      LEFT JOIN messages rm ON rm.id = m.reply_to_id
      LEFT JOIN users ru ON ru.id = rm.user_id
      LEFT JOIN attachments ra ON ra.message_id = rm.id
      WHERE m.server_id = ? AND m.channel_id = ? AND m.seq > ?
      ORDER BY m.seq ASC LIMIT ?
    `),
    getMessagesFromSeq: db.prepare(`
      SELECT m.seq, m.id, m.server_id, m.channel_id, m.user_id, m.author_name,
             COALESCE(NULLIF(u.avatar, ''), m.author_avatar, '') AS author_avatar,
             m.text, m.created_at, m.edited_at, m.reply_to_id, m.pinned, m.pinned_at, m.pinned_by, m.forwarded_meta,
             a.id AS att_id, a.name AS att_name, a.mime AS att_mime, a.size AS att_size, a.is_image AS att_is_image, a.url AS att_url,
             rm.id AS r_id, rm.user_id AS r_user_id, rm.author_name AS r_author_name,
             COALESCE(NULLIF(ru.avatar, ''), rm.author_avatar, '') AS r_author_avatar,
             rm.text AS r_text, ra.name AS r_att_name
      FROM messages m
      LEFT JOIN users u ON u.id = m.user_id
      LEFT JOIN attachments a ON a.message_id = m.id
      LEFT JOIN messages rm ON rm.id = m.reply_to_id
      LEFT JOIN users ru ON ru.id = rm.user_id
      LEFT JOIN attachments ra ON ra.message_id = rm.id
      WHERE m.server_id = ? AND m.channel_id = ? AND m.seq >= ?
      ORDER BY m.seq ASC LIMIT ?
    `),
    getMessagesUpToSeq: db.prepare(`
      SELECT m.seq, m.id, m.server_id, m.channel_id, m.user_id, m.author_name,
             COALESCE(NULLIF(u.avatar, ''), m.author_avatar, '') AS author_avatar,
             m.text, m.created_at, m.edited_at, m.reply_to_id, m.pinned, m.pinned_at, m.pinned_by, m.forwarded_meta,
             a.id AS att_id, a.name AS att_name, a.mime AS att_mime, a.size AS att_size, a.is_image AS att_is_image, a.url AS att_url,
             rm.id AS r_id, rm.user_id AS r_user_id, rm.author_name AS r_author_name,
             COALESCE(NULLIF(ru.avatar, ''), rm.author_avatar, '') AS r_author_avatar,
             rm.text AS r_text, ra.name AS r_att_name
      FROM messages m
      LEFT JOIN users u ON u.id = m.user_id
      LEFT JOIN attachments a ON a.message_id = m.id
      LEFT JOIN messages rm ON rm.id = m.reply_to_id
      LEFT JOIN users ru ON ru.id = rm.user_id
      LEFT JOIN attachments ra ON ra.message_id = rm.id
      WHERE m.server_id = ? AND m.channel_id = ? AND m.seq <= ?
      ORDER BY m.seq DESC LIMIT ?
    `),
    getPinnedMessages: db.prepare(`
      SELECT m.seq, m.id, m.server_id, m.channel_id, m.user_id, m.author_name,
             COALESCE(NULLIF(u.avatar, ''), m.author_avatar, '') AS author_avatar,
             m.text, m.created_at, m.edited_at, m.reply_to_id, m.pinned, m.pinned_at, m.pinned_by, m.forwarded_meta,
             a.id AS att_id, a.name AS att_name, a.mime AS att_mime, a.size AS att_size, a.is_image AS att_is_image, a.url AS att_url,
             rm.id AS r_id, rm.user_id AS r_user_id, rm.author_name AS r_author_name,
             COALESCE(NULLIF(ru.avatar, ''), rm.author_avatar, '') AS r_author_avatar,
             rm.text AS r_text, ra.name AS r_att_name
      FROM messages m
      LEFT JOIN users u ON u.id = m.user_id
      LEFT JOIN attachments a ON a.message_id = m.id
      LEFT JOIN messages rm ON rm.id = m.reply_to_id
      LEFT JOIN users ru ON ru.id = rm.user_id
      LEFT JOIN attachments ra ON ra.message_id = rm.id
      WHERE m.server_id = ? AND m.channel_id = ? AND m.pinned = 1
      ORDER BY m.pinned_at DESC, m.seq DESC LIMIT 50
    `),
    insertPoll: db.prepare(`
      INSERT INTO polls (id, message_id, server_id, channel_id, creator_id, question, options_json, allow_multiple, expires_at, closed, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
    `),
    getPollById: db.prepare('SELECT * FROM polls WHERE id = ?'),
    getPollVotes: db.prepare('SELECT poll_id, option_index, user_id FROM poll_votes WHERE poll_id = ? ORDER BY created_at ASC'),
    hasPollVote: db.prepare('SELECT 1 AS yes FROM poll_votes WHERE poll_id = ? AND option_index = ? AND user_id = ?'),
    insertPollVote: db.prepare('INSERT OR IGNORE INTO poll_votes (poll_id, option_index, user_id, created_at) VALUES (?, ?, ?, ?)'),
    deletePollVote: db.prepare('DELETE FROM poll_votes WHERE poll_id = ? AND option_index = ? AND user_id = ?'),
    deleteUserPollVotes: db.prepare('DELETE FROM poll_votes WHERE poll_id = ? AND user_id = ?'),
    closePoll: db.prepare('UPDATE polls SET closed = 1 WHERE id = ? AND server_id = ?'),
    hasOlderThan: db.prepare('SELECT 1 AS yes FROM messages WHERE server_id = ? AND channel_id = ? AND seq < ? LIMIT 1'),
    getChannelMaxSeq: db.prepare('SELECT MAX(seq) AS max_seq FROM messages WHERE server_id = ? AND channel_id = ?'),
    countUnreadAfterSeq: db.prepare('SELECT COUNT(*) AS c FROM messages WHERE server_id = ? AND channel_id = ? AND seq > ? AND user_id != ?'),
    getReadStateRow: db.prepare('SELECT last_read_seq, last_read_msg_id, updated_at FROM channel_read_state WHERE user_id = ? AND server_id = ? AND channel_id = ?'),
    upsertReadStateRow: db.prepare(`
      INSERT INTO channel_read_state (user_id, server_id, channel_id, last_read_seq, last_read_msg_id, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id, server_id, channel_id) DO UPDATE SET
        last_read_seq = excluded.last_read_seq,
        last_read_msg_id = COALESCE(excluded.last_read_msg_id, channel_read_state.last_read_msg_id),
        updated_at = excluded.updated_at
    `),
    getFirstUnreadAfterSeq: db.prepare('SELECT id, seq FROM messages WHERE server_id = ? AND channel_id = ? AND seq > ? AND user_id != ? ORDER BY seq ASC LIMIT 1'),
    getMsgSeqById: db.prepare('SELECT seq FROM messages WHERE id = ? AND server_id = ? AND channel_id = ?'),
    getMsgAtOrBeforeSeq: db.prepare('SELECT id, seq FROM messages WHERE server_id = ? AND channel_id = ? AND seq <= ? ORDER BY seq DESC LIMIT 1'),
    setMessagePinned: db.prepare('UPDATE messages SET pinned = ?, pinned_at = ?, pinned_by = ? WHERE id = ? AND server_id = ?'),

    getMessageReactions: db.prepare(`
      SELECT message_id, user_id, emoji, created_at
      FROM message_reactions WHERE message_id = ?
      ORDER BY created_at ASC
    `),
    hasUserReaction: db.prepare('SELECT 1 AS yes FROM message_reactions WHERE message_id = ? AND user_id = ? AND emoji = ?'),
    countDistinctReactions: db.prepare('SELECT COUNT(DISTINCT emoji) AS c FROM message_reactions WHERE message_id = ?'),
    insertReaction: db.prepare(`
      INSERT OR IGNORE INTO message_reactions (message_id, server_id, channel_id, user_id, emoji, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `),
    deleteReaction: db.prepare('DELETE FROM message_reactions WHERE message_id = ? AND user_id = ? AND emoji = ?'),

    upsertSavedMessage: db.prepare(`
      INSERT INTO saved_messages (
        user_id, message_id, server_id, channel_id, server_name, channel_name,
        author_id, author_name, author_avatar, text_preview, has_attachment, attachment_name, message_ts, saved_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id, message_id) DO UPDATE SET
        saved_at = excluded.saved_at,
        server_name = excluded.server_name,
        channel_name = excluded.channel_name,
        author_avatar = excluded.author_avatar,
        text_preview = excluded.text_preview
    `),
    deleteSavedMessage: db.prepare('DELETE FROM saved_messages WHERE user_id = ? AND message_id = ?'),
    deleteSavedByMessageId: db.prepare('DELETE FROM saved_messages WHERE message_id = ?'),
    getSavedMessages: db.prepare(`
      SELECT sm.user_id, sm.message_id, sm.server_id, sm.channel_id,
             COALESCE(NULLIF(s.name, ''), sm.server_name) AS server_name,
             COALESCE(NULLIF(c.name, ''), sm.channel_name) AS channel_name,
             sm.author_id,
             COALESCE(NULLIF(u.name, ''), sm.author_name) AS author_name,
             COALESCE(NULLIF(u.avatar, ''), sm.author_avatar, '') AS author_avatar,
             sm.text_preview, sm.has_attachment, sm.attachment_name, sm.message_ts, sm.saved_at
      FROM saved_messages sm
      LEFT JOIN users u ON u.id = sm.author_id
      LEFT JOIN servers s ON s.id = sm.server_id
      LEFT JOIN channels c ON c.server_id = sm.server_id AND c.id = sm.channel_id
      WHERE sm.user_id = ?
      ORDER BY sm.saved_at DESC LIMIT 200
    `),

    insertAttachment: db.prepare(`
      INSERT INTO attachments (id, message_id, server_id, uploader_id, name, mime, size, is_image, url, disk_path, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    linkAttachmentToMessage: db.prepare('UPDATE attachments SET message_id = ?, server_id = ? WHERE id = ? AND message_id IS NULL'),
    getAttachment: db.prepare('SELECT id, message_id, server_id, uploader_id, name, mime, size, is_image, url, disk_path, created_at FROM attachments WHERE id = ?'),
    getMessageAttachments: db.prepare('SELECT id, disk_path FROM attachments WHERE message_id = ?'),
    deleteMessageAttachments: db.prepare('DELETE FROM attachments WHERE message_id = ?'),
    deleteMessageById: db.prepare('DELETE FROM messages WHERE id = ? AND server_id = ?'),
    countStats: db.prepare(`
      SELECT
        (SELECT COUNT(*) FROM servers) AS servers,
        (SELECT COUNT(*) FROM users) AS users,
        (SELECT COUNT(*) FROM messages) AS messages,
        (SELECT COUNT(*) FROM attachments) AS attachments
    `),
  };

  function groupReactions(rows) {
    const map = new Map();
    for (const r of rows) {
      if (!map.has(r.emoji)) map.set(r.emoji, { emoji: r.emoji, users: [] });
      map.get(r.emoji).users.push(r.user_id);
    }
    return Array.from(map.values()).map((x) => ({ emoji: x.emoji, users: x.users, count: x.users.length }));
  }

  function serializePollRow(pollRow, voteRows) {
    let rawOptions = [];
    try { rawOptions = JSON.parse(pollRow.options_json || '[]'); } catch {}
    const votesByIdx = new Map();
    const uniqueVoters = new Set();
    for (const v of voteRows || []) {
      if (!votesByIdx.has(v.option_index)) votesByIdx.set(v.option_index, []);
      votesByIdx.get(v.option_index).push(v.user_id);
      uniqueVoters.add(v.user_id);
    }
    const totalVotes = (voteRows || []).length;
    const now = Date.now();
    const expired = Boolean(pollRow.closed || (pollRow.expires_at && pollRow.expires_at <= now));
    const options = rawOptions.map((text, idx) => {
      const voters = votesByIdx.get(idx) || [];
      return {
        index: idx,
        text: String(text || ''),
        votes: voters.length,
        voters,
      };
    });
    return {
      id: pollRow.id,
      messageId: pollRow.message_id,
      creatorId: pollRow.creator_id,
      question: pollRow.question,
      options,
      allowMultiple: Boolean(pollRow.allow_multiple),
      expiresAt: pollRow.expires_at || null,
      closed: expired,
      totalVotes,
      totalVoters: uniqueVoters.size,
      createdAt: pollRow.created_at,
    };
  }

  function attachReactions(messages) {
    if (!messages || messages.length === 0) return messages;
    const byId = new Map();
    const ids = [];
    for (const m of messages) {
      m.reactions = [];
      if (m.id && !byId.has(m.id)) {
        byId.set(m.id, m);
        ids.push(m.id);
      }
    }
    if (ids.length === 0) return messages;
    const placeholders = ids.map(() => '?').join(',');
    const rows = db
      .prepare(`SELECT message_id, user_id, emoji FROM message_reactions WHERE message_id IN (${placeholders}) ORDER BY created_at ASC`)
      .all(...ids);
    const grouped = new Map();
    for (const r of rows) {
      if (!grouped.has(r.message_id)) grouped.set(r.message_id, []);
      grouped.get(r.message_id).push(r);
    }
    for (const [mid, list] of grouped.entries()) {
      const m = byId.get(mid);
      if (m) m.reactions = groupReactions(list);
    }

    // Also hydrate attached polls in one batch
    const pollRows = db
      .prepare(`SELECT * FROM polls WHERE message_id IN (${placeholders})`)
      .all(...ids);
    if (pollRows.length > 0) {
      const pIds = pollRows.map((p) => p.id);
      const pPh = pIds.map(() => '?').join(',');
      const allVotes = db
        .prepare(`SELECT poll_id, option_index, user_id FROM poll_votes WHERE poll_id IN (${pPh}) ORDER BY created_at ASC`)
        .all(...pIds);
      const votesMap = new Map();
      for (const v of allVotes) {
        if (!votesMap.has(v.poll_id)) votesMap.set(v.poll_id, []);
        votesMap.get(v.poll_id).push(v);
      }
      for (const pr of pollRows) {
        const m = byId.get(pr.message_id);
        if (m) m.poll = serializePollRow(pr, votesMap.get(pr.id) || []);
      }
    }
    return messages;
  }

  function rowToMessage(r) {
    const out = {
      seq: r.seq,
      id: r.id,
      channelId: r.channel_id,
      from: r.user_id,
      name: r.author_name,
      avatar: r.author_avatar || '',
      text: r.text || '',
      ts: r.created_at,
      editedAt: r.edited_at || null,
      pinned: Boolean(r.pinned),
      pinnedAt: r.pinned_at || null,
      pinnedBy: r.pinned_by || null,
      reactions: [],
    };
    if (r.forwarded_meta) {
      try {
        const fm = JSON.parse(r.forwarded_meta);
        if (fm && typeof fm === 'object') out.forwarded = fm;
      } catch {}
    }
    if (r.reply_to_id) {
      if (r.r_id) {
        out.replyTo = {
          id: r.r_id,
          from: r.r_user_id,
          name: r.r_author_name,
          avatar: r.r_author_avatar || '',
          text: String(r.r_text || '').slice(0, 140),
          attachmentName: r.r_att_name || '',
          deleted: false,
        };
      } else {
        out.replyTo = {
          id: r.reply_to_id,
          from: '',
          name: 'Silinmiş mesaj',
          avatar: '',
          text: 'Orijinal mesaj silindi',
          attachmentName: '',
          deleted: true,
        };
      }
    }
    if (r.att_id) {
      out.attachment = {
        id: r.att_id,
        name: r.att_name,
        mime: r.att_mime,
        size: r.att_size,
        isImage: Boolean(r.att_is_image),
        url: r.att_url,
      };
    }
    return out;
  }

  function registerUser(name, avatar = '') {
    const now = Date.now();
    const userId = 'u_' + crypto.randomBytes(8).toString('hex');
    const sessionToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = hashToken(sessionToken);
    db.exec('BEGIN');
    try {
      stmts.insertUser.run(userId, name, avatar || '', now, now);
      stmts.insertSession.run(tokenHash, userId, now, now);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    return { user: stmts.getUser.get(userId), sessionToken };
  }

  function verifySession(rawToken) {
    if (!rawToken || typeof rawToken !== 'string' || rawToken.length < 16) return null;
    const h = hashToken(rawToken);
    const s = stmts.getSessionByHash.get(h);
    if (!s || s.revoked) return null;
    const user = stmts.getUser.get(s.user_id);
    if (!user) return null;
    stmts.touchSession.run(Date.now(), h);
    return user;
  }

  function revokeSession(rawToken) {
    if (!rawToken || typeof rawToken !== 'string') return;
    stmts.revokeSession.run(hashToken(rawToken));
  }

  function updateUserProfile(userId, name, avatar) {
    stmts.updateUserProfile.run(name, avatar || '', Date.now(), userId);
    return stmts.getUser.get(userId);
  }

  function setUserLastLocation(userId, serverId, channelId) {
    stmts.updateUserLastLoc.run(serverId || null, channelId || null, Date.now(), userId);
  }

  function createNewServer({ ownerId, name, icon = '' }) {
    const now = Date.now();
    const serverId = 's_' + crypto.randomBytes(6).toString('hex');
    const initInvite = generateInviteCode(10);
    db.exec('BEGIN');
    try {
      stmts.insertServer.run(serverId, name, icon || '', ownerId, initInvite, now);
      stmts.insertRole.run(`${serverId}:owner`, serverId, 'Kurucu', PERM_OWNER_ALL, 100);
      stmts.insertRole.run(`${serverId}:member`, serverId, 'Üye', PERM_MEMBER_DEFAULT, 50);
      // Ready-to-use default text channel "genel" and voice channel "Sesli Sohbet"
      stmts.insertChannel.run(serverId, DEFAULT_TEXT_CHANNEL, 'genel', 'text', 1, PERM_VIEW_HISTORY, 0);
      stmts.insertChannel.run(serverId, 'sesli-sohbet', 'Sesli Sohbet', 'voice', 1, PERM_VIEW_HISTORY, 1);
      stmts.insertMembership.run(serverId, ownerId, `${serverId}:owner`, now);
      stmts.insertInvite.run(initInvite, serverId, ownerId, now, now + 7 * 24 * 3600 * 1000, null);
      stmts.updateUserLastLoc.run(serverId, DEFAULT_TEXT_CHANNEL, now, ownerId);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    return stmts.getServer.get(serverId);
  }

  function getUserServers(userId) {
    return stmts.getUserServers.all(userId).map((r) => {
      const isDm = Boolean(r.is_dm);
      let name = r.name;
      let icon = r.icon || '';
      let dmPeerId = null;
      if (isDm) {
        const mems = stmts.getServerMembers.all(r.id);
        const peer = mems.find((m) => m.id !== userId) || mems[0];
        if (peer) {
          name = peer.name || 'Özel Sohbet';
          icon = peer.avatar || '';
          dmPeerId = peer.id;
        }
      }
      return {
        id: r.id,
        name,
        icon,
        ownerId: r.owner_id,
        isOwner: !isDm && r.owner_id === userId,
        isDm,
        dmPeerId,
        roleName: isDm ? 'DM' : r.role_name,
        permissions: r.permissions,
        joinedAt: r.joined_at,
        textChannels: stmts.getChannelsByType.all(r.id, 'text').map((c) => ({ id: c.id, name: c.name })),
      };
    });
  }

  function getOrCreateDm(userIdA, userIdB) {
    if (!userIdA || !userIdB || userIdA === userIdB) {
      return { ok: false, error: 'Kendinle özel sohbet açamazsın.' };
    }
    const uA = stmts.getUser.get(userIdA);
    const uB = stmts.getUser.get(userIdB);
    if (!uA || !uB) return { ok: false, error: 'Kullanıcı bulunamadı.' };
    const dmKey = 'dm:' + [userIdA, userIdB].sort().join(':');
    const existing = stmts.getServerByDmKey.get(dmKey);
    if (existing) {
      const now = Date.now();
      stmts.insertMembership.run(existing.id, userIdA, `${existing.id}:member`, now);
      stmts.insertMembership.run(existing.id, userIdB, `${existing.id}:member`, now);
      return { ok: true, serverId: existing.id, created: false, peer: uB };
    }
    const now = Date.now();
    const serverId = 'dm_' + crypto.randomBytes(6).toString('hex');
    db.exec('BEGIN');
    try {
      stmts.insertDmServer.run(serverId, 'Özel Sohbet', '', userIdA, '', now, dmKey);
      stmts.insertRole.run(`${serverId}:member`, serverId, 'DM', PERM_MEMBER_DEFAULT, 50);
      stmts.insertChannel.run(serverId, DEFAULT_TEXT_CHANNEL, 'sohbet', 'text', 1, PERM_VIEW_HISTORY, 0);
      stmts.insertChannel.run(serverId, 'sesli-arama', 'Sesli Arama', 'voice', 1, PERM_VIEW_HISTORY, 1);
      stmts.insertMembership.run(serverId, userIdA, `${serverId}:member`, now);
      stmts.insertMembership.run(serverId, userIdB, `${serverId}:member`, now);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    return { ok: true, serverId, created: true, peer: uB };
  }

  function reorderChannels(serverId, type, orderedIds) {
    if (!serverId || !Array.isArray(orderedIds) || orderedIds.length === 0) return getServerChannels(serverId);
    const chType = type === 'text' ? 'text' : 'voice';
    db.exec('BEGIN');
    try {
      orderedIds.slice(0, 40).forEach((cid, idx) => {
        if (typeof cid === 'string' && cid.trim()) {
          stmts.updateChannelPos.run(idx, serverId, cid.trim(), chType);
        }
      });
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    return getServerChannels(serverId);
  }

  function editMessage(serverId, messageId, requesterId, newText) {
    if (!serverId || !messageId || !requesterId) return { ok: false, error: 'Geçersiz mesaj.' };
    const mem = stmts.getMembership.get(serverId, requesterId);
    if (!mem) return { ok: false, error: 'Bu sunucuda yetkin yok.' };
    const row = stmts.getMessageById.get(messageId);
    if (!row || row.server_id !== serverId) return { ok: false, error: 'Mesaj bulunamadı.' };
    if (row.user_id !== requesterId) return { ok: false, error: 'Sadece kendi mesajlarını düzenleyebilirsin.' };
    const clean = typeof newText === 'string' ? newText.trim().slice(0, 8000) : '';
    if (!clean) return { ok: false, error: 'Mesaj boş olamaz.' };
    const editedAt = Date.now();
    stmts.editMessageText.run(clean, editedAt, messageId, serverId);
    return {
      ok: true,
      messageId,
      channelId: row.channel_id,
      text: clean,
      editedAt,
      wasPinned: Boolean(row.pinned),
    };
  }

  function getServerChannels(serverId) {
    const all = stmts.getAllChannels.all(serverId);
    const textChannels = all.filter((c) => c.type === 'text').map((c) => ({ id: c.id, name: c.name, type: 'text', locked: Boolean(c.locked) }));
    const voiceChannels = all.filter((c) => c.type !== 'text').map((c) => ({ id: c.id, name: c.name, type: 'voice', locked: Boolean(c.locked) }));
    return { textChannels, voiceChannels };
  }

  function canAccessChannel(serverId, userId, channelId, requiredPerm = PERM_VIEW_HISTORY) {
    if (!serverId || !userId) return { ok: false, reason: 'Oturum gerekli.' };
    const mem = stmts.getMembership.get(serverId, userId);
    if (!mem) return { ok: false, reason: 'Bu sunucunun üyesi değilsin.' };
    const ch = stmts.getChannel.get(serverId, channelId);
    if (!ch) return { ok: false, reason: 'Kanal bulunamadı.' };
    const need = ch.min_perm | requiredPerm;
    if ((mem.permissions & need) !== need) return { ok: false, reason: 'Bu işlem için yetkin yok.' };
    return { ok: true, membership: mem, channel: ch };
  }

  function hasServerPerm(serverId, userId, permBit) {
    const srv = stmts.getServer.get(serverId);
    if (!srv) return { ok: false, reason: 'Sunucu bulunamadı.' };
    const mem = stmts.getMembership.get(serverId, userId);
    if (!mem) return { ok: false, reason: 'Bu sunucunun üyesi değilsin.' };
    if (srv.owner_id === userId || (mem.permissions & permBit) === permBit) {
      return { ok: true, server: srv, membership: mem };
    }
    return { ok: false, reason: 'Bu işlem sadece sunucu sahibine açıktır.' };
  }

  function createChannel(serverId, id, name, type = 'voice') {
    const existing = stmts.getAllChannels.all(serverId);
    stmts.insertChannel.run(serverId, id, name, type === 'text' ? 'text' : 'voice', 0, PERM_VIEW_HISTORY, existing.length + 1);
    return getServerChannels(serverId);
  }

  function deleteChannel(serverId, id) {
    let deleted = false;
    db.exec('BEGIN');
    try {
      const res = stmts.deleteChannel.run(serverId, id);
      deleted = res.changes > 0;
      if (deleted) {
        stmts.deleteChannelMessages.run(serverId, id);
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    return { deleted, ...getServerChannels(serverId) };
  }

  function updateServerMeta(serverId, name, icon) {
    stmts.updateServerMeta.run(name, icon || '', serverId);
    return stmts.getServer.get(serverId);
  }

  function kickMember(serverId, targetUserId) {
    const srv = stmts.getServer.get(serverId);
    if (!srv) return { ok: false, error: 'Sunucu bulunamadı.' };
    if (srv.owner_id === targetUserId) return { ok: false, error: 'Sunucu sahibi atılamaz.' };
    const res = stmts.deleteMembership.run(serverId, targetUserId);
    const u = stmts.getUser.get(targetUserId);
    if (u && u.last_server_id === serverId) {
      stmts.updateUserLastLoc.run(null, null, Date.now(), targetUserId);
    }
    return { ok: res.changes > 0 };
  }

  function leaveServer(serverId, userId) {
    const srv = stmts.getServer.get(serverId);
    if (!srv) return { ok: false, error: 'Sunucu bulunamadı.' };
    if (srv.owner_id === userId) {
      return { ok: false, error: 'Sunucu sahibi sunucudan ayrılamaz; bunun yerine sunucuyu silebilir.' };
    }
    const res = stmts.deleteMembership.run(serverId, userId);
    if (res.changes === 0) return { ok: false, error: 'Bu sunucunun üyesi değilsin.' };
    const u = stmts.getUser.get(userId);
    if (u && u.last_server_id === serverId) {
      stmts.updateUserLastLoc.run(null, null, Date.now(), userId);
    }
    return { ok: true, serverName: srv.name };
  }

  function deleteServer(serverId) {
    const files = stmts.getServerAttachments.all(serverId);
    db.exec('BEGIN');
    try {
      stmts.clearUsersLastServer.run(serverId);
      stmts.deleteServerAttachments.run(serverId);
      const res = stmts.deleteServer.run(serverId);
      db.exec('COMMIT');
      if (res.changes > 0) {
        for (const f of files) {
          if (f.disk_path) { try { fs.unlinkSync(f.disk_path); } catch {} }
        }
      }
      return res.changes > 0;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  function createInvite({ serverId, createdBy, expiresInHours = 168, maxUses = null }) {
    const now = Date.now();
    const expiresAt = expiresInHours && Number(expiresInHours) > 0 ? now + Number(expiresInHours) * 3600 * 1000 : null;
    const maxU = maxUses && Number(maxUses) > 0 ? Math.floor(Number(maxUses)) : null;
    let code = generateInviteCode(10);
    while (stmts.getInvite.get(code)) code = generateInviteCode(10);
    stmts.insertInvite.run(code, serverId, createdBy, now, expiresAt, maxU);
    return stmts.getInvite.get(code);
  }

  function listServerInvites(serverId) {
    const now = Date.now();
    return stmts.listServerInvites.all(serverId).map((inv) => ({
      code: inv.code,
      serverId: inv.server_id,
      createdAt: inv.created_at,
      expiresAt: inv.expires_at,
      expired: Boolean(inv.expires_at && inv.expires_at <= now),
      maxUses: inv.max_uses,
      uses: inv.uses,
    }));
  }

  function revokeInvite(serverId, code) {
    const res = stmts.revokeInvite.run(serverId, String(code || '').toUpperCase());
    return res.changes > 0;
  }

  function redeemInvite(rawCode, userId) {
    const code = String(rawCode || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!code) return { ok: false, error: 'Geçersiz davet kodu.' };
    const inv = stmts.getInvite.get(code);
    if (!inv || inv.revoked) return { ok: false, error: 'Davet kodu geçersiz veya iptal edilmiş.' };
    if (inv.expires_at && inv.expires_at <= Date.now()) return { ok: false, error: 'Davet kodunun süresi dolmuş.' };
    if (inv.max_uses && inv.uses >= inv.max_uses) return { ok: false, error: 'Davet kodunun kullanım limiti dolmuş.' };
    const srv = stmts.getServer.get(inv.server_id);
    if (!srv) return { ok: false, error: 'Sunucu artık mevcut değil.' };

    const already = stmts.getMembership.get(srv.id, userId);
    if (!already) {
      db.exec('BEGIN');
      try {
        stmts.insertMembership.run(srv.id, userId, `${srv.id}:member`, Date.now());
        stmts.incInviteUses.run(code);
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    }
    return { ok: true, server: srv, alreadyMember: Boolean(already) };
  }

  function createMessage({ id, serverId, channelId = DEFAULT_TEXT_CHANNEL, userId, authorName, authorAvatar, text, attachmentId = null, replyToId = null, forwardedMeta = null, ts = Date.now() }) {
    const msgId = id || crypto.randomBytes(6).toString('hex');
    let validReplyId = null;
    if (replyToId) {
      const target = stmts.getMessageById.get(replyToId);
      if (target && target.server_id === serverId && target.channel_id === channelId) {
        validReplyId = target.id;
      }
    }
    const fwdJson = forwardedMeta ? JSON.stringify(forwardedMeta) : null;
    db.exec('BEGIN');
    try {
      stmts.insertMessage.run(msgId, serverId, channelId, userId, authorName, authorAvatar || '', text || '', ts, validReplyId, fwdJson);
      if (attachmentId) stmts.linkAttachmentToMessage.run(msgId, serverId, attachmentId);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    const row = stmts.getMessageById.get(msgId);
    if (!row) return null;
    return attachReactions([rowToMessage(row)])[0];
  }

  function forwardMessage({ fromServerId, messageId, toServerId, toChannelId, userId, authorName, authorAvatar, note = '' }) {
    if (!fromServerId || !messageId || !toServerId || !toChannelId || !userId) {
      return { ok: false, error: 'Geçersiz iletme bilgisi.' };
    }
    const srcMem = stmts.getMembership.get(fromServerId, userId);
    if (!srcMem) return { ok: false, error: 'Kaynak sunucuya erişimin yok.' };
    const dstAuth = canAccessChannel(toServerId, userId, toChannelId, PERM_SEND_MESSAGES);
    if (!dstAuth.ok || dstAuth.channel.type !== 'text') {
      return { ok: false, error: dstAuth.reason || 'Hedef yazı kanalı bulunamadı.' };
    }
    const orig = stmts.getMessageById.get(messageId);
    if (!orig || orig.server_id !== fromServerId) {
      return { ok: false, error: 'İletilecek mesaj bulunamadı.' };
    }
    const srcSrv = stmts.getServer.get(fromServerId);
    const srcCh = stmts.getChannel.get(fromServerId, orig.channel_id);
    const dstSrv = stmts.getServer.get(toServerId);

    // Clone attachment file on disk if present so deleting original message does not break forwarded copy
    let clonedAttId = null;
    if (orig.att_id && orig.att_disk_path && fs.existsSync(orig.att_disk_path)) {
      try {
        clonedAttId = crypto.randomBytes(8).toString('hex');
        const newDiskPath = path.join(uploadsDir, `${clonedAttId}.bin`);
        fs.copyFileSync(orig.att_disk_path, newDiskPath);
        const newUrl = `/api/files/${clonedAttId}/${encodeURIComponent(orig.att_name || 'dosya')}`;
        saveAttachmentRecord({
          id: clonedAttId,
          serverId: toServerId,
          uploaderId: userId,
          name: orig.att_name || 'dosya',
          mime: orig.att_mime || 'application/octet-stream',
          size: orig.att_size || 0,
          isImage: Boolean(orig.att_is_image),
          url: newUrl,
          diskPath: newDiskPath,
        });
      } catch {
        clonedAttId = null;
      }
    }

    const cleanNote = String(note || '').trim().slice(0, 500);
    const fwdMeta = {
      authorName: orig.author_name || 'Üye',
      serverName: srcSrv ? srcSrv.name : 'Sunucu',
      channelName: srcCh ? srcCh.name : orig.channel_id,
      originalTs: orig.created_at,
      note: cleanNote,
    };

    const created = createMessage({
      serverId: toServerId,
      channelId: toChannelId,
      userId,
      authorName,
      authorAvatar,
      text: orig.text || '',
      attachmentId: clonedAttId,
      forwardedMeta: fwdMeta,
      ts: Date.now(),
    });
    if (!created) return { ok: false, error: 'Mesaj iletilemedi.' };
    return {
      ok: true,
      message: created,
      targetServerId: toServerId,
      targetServerName: dstSrv ? dstSrv.name : 'Sunucu',
      targetChannelId: toChannelId,
      targetChannelName: dstAuth.channel.name || toChannelId,
    };
  }

  function createPollMessage({ serverId, channelId = DEFAULT_TEXT_CHANNEL, userId, authorName, authorAvatar, question, options, allowMultiple = false, durationHours = 24 }) {
    const cleanQ = String(question || '').trim().slice(0, 300);
    const cleanOpts = (Array.isArray(options) ? options : [])
      .map((o) => String(o || '').trim().slice(0, 100))
      .filter(Boolean)
      .slice(0, 10);
    if (!cleanQ) return { ok: false, error: 'Anket sorusu boş olamaz.' };
    if (cleanOpts.length < 2) return { ok: false, error: 'En az 2 seçenek girmelisin.' };

    const msgId = crypto.randomBytes(6).toString('hex');
    const pollId = `p_${crypto.randomBytes(6).toString('hex')}`;
    const now = Date.now();
    const dur = Number(durationHours);
    const expiresAt = Number.isFinite(dur) && dur > 0 ? now + Math.min(dur, 24 * 30) * 3600 * 1000 : null;

    db.exec('BEGIN');
    try {
      stmts.insertMessage.run(msgId, serverId, channelId, userId, authorName, authorAvatar || '', '', now, null, null);
      stmts.insertPoll.run(pollId, msgId, serverId, channelId, userId, cleanQ, JSON.stringify(cleanOpts), allowMultiple ? 1 : 0, expiresAt, now);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    const row = stmts.getMessageById.get(msgId);
    const hydrated = row ? attachReactions([rowToMessage(row)])[0] : null;
    return hydrated ? { ok: true, message: hydrated } : { ok: false, error: 'Anket oluşturulamadı.' };
  }

  function votePoll(serverId, pollId, userId, optionIndex) {
    if (!serverId || !pollId || !userId) return { ok: false, error: 'Geçersiz oy.' };
    const mem = stmts.getMembership.get(serverId, userId);
    if (!mem) return { ok: false, error: 'Bu sunucuda yetkin yok.' };
    const poll = stmts.getPollById.get(pollId);
    if (!poll || poll.server_id !== serverId) return { ok: false, error: 'Anket bulunamadı.' };
    if (poll.closed || (poll.expires_at && poll.expires_at <= Date.now())) {
      return { ok: false, error: 'Bu anket sona ermiş.' };
    }
    let opts = [];
    try { opts = JSON.parse(poll.options_json || '[]'); } catch {}
    const idx = Number(optionIndex);
    if (!Number.isInteger(idx) || idx < 0 || idx >= opts.length) {
      return { ok: false, error: 'Geçersiz seçenek.' };
    }

    const already = stmts.hasPollVote.get(pollId, idx, userId);
    db.exec('BEGIN');
    try {
      if (poll.allow_multiple) {
        if (already) stmts.deletePollVote.run(pollId, idx, userId);
        else stmts.insertPollVote.run(pollId, idx, userId, Date.now());
      } else {
        stmts.deleteUserPollVotes.run(pollId, userId);
        if (!already) stmts.insertPollVote.run(pollId, idx, userId, Date.now());
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    const votes = stmts.getPollVotes.all(pollId);
    return {
      ok: true,
      messageId: poll.message_id,
      channelId: poll.channel_id,
      poll: serializePollRow(poll, votes),
    };
  }

  function closePoll(serverId, pollId, requesterId) {
    const poll = stmts.getPollById.get(pollId);
    if (!poll || poll.server_id !== serverId) return { ok: false, error: 'Anket bulunamadı.' };
    const isCreator = poll.creator_id === requesterId;
    const isAdmin = hasServerPerm(serverId, requesterId, PERM_MANAGE_SERVER).ok;
    if (!isCreator && !isAdmin) return { ok: false, error: 'Anketi sadece oluşturan kişi veya sunucu sahibi bitirebilir.' };
    stmts.closePoll.run(pollId, serverId);
    const updated = stmts.getPollById.get(pollId);
    const votes = stmts.getPollVotes.all(pollId);
    return {
      ok: true,
      messageId: poll.message_id,
      channelId: poll.channel_id,
      poll: serializePollRow(updated, votes),
    };
  }

  function deleteMessage(serverId, messageId, requesterId) {
    if (!serverId || !messageId || !requesterId) {
      return { ok: false, error: 'Geçersiz mesaj bilgisi.' };
    }
    const mem = stmts.getMembership.get(serverId, requesterId);
    if (!mem) {
      return { ok: false, error: 'Bu sunucuda yetkin yok.' };
    }
    const row = stmts.getMessageById.get(messageId);
    if (!row || row.server_id !== serverId) {
      return { ok: false, error: 'Mesaj bulunamadı.' };
    }
    const isAuthor = row.user_id === requesterId;
    const isAdmin = hasServerPerm(serverId, requesterId, PERM_MANAGE_SERVER).ok;
    if (!isAuthor && !isAdmin) {
      return { ok: false, error: 'Sadece kendi mesajlarını silebilirsin.' };
    }
    const atts = stmts.getMessageAttachments.all(messageId);
    db.exec('BEGIN');
    try {
      stmts.deleteSavedByMessageId.run(messageId);
      stmts.deleteMessageAttachments.run(messageId);
      const res = stmts.deleteMessageById.run(messageId, serverId);
      db.exec('COMMIT');
      if (!res.changes) return { ok: false, error: 'Mesaj silinemedi.' };
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    for (const a of atts) {
      if (a.disk_path) {
        try { fs.unlinkSync(a.disk_path); } catch {}
      }
    }
    return { ok: true, id: row.id, channelId: row.channel_id, wasPinned: Boolean(row.pinned) };
  }

  function markChannelRead(userId, serverId, channelId, seq = null, msgId = null, allowLower = false) {
    if (!userId || !serverId || !channelId) return null;
    const maxSeq = Number(stmts.getChannelMaxSeq.get(serverId, channelId)?.max_seq || 0);
    let targetSeq = seq != null && Number.isFinite(Number(seq)) ? Math.max(0, Math.min(maxSeq, Number(seq))) : maxSeq;
    const prevRow = stmts.getReadStateRow.get(userId, serverId, channelId);
    const prevSeq = prevRow ? Math.min(maxSeq, Number(prevRow.last_read_seq) || 0) : -1;
    if (!allowLower && prevSeq >= 0 && targetSeq < prevSeq) {
      targetSeq = prevSeq;
    }
    let resolvedMsgId = msgId || null;
    if (!resolvedMsgId && targetSeq > 0) {
      resolvedMsgId = stmts.getMsgAtOrBeforeSeq.get(serverId, channelId, targetSeq)?.id || null;
    }
    stmts.upsertReadStateRow.run(userId, serverId, channelId, targetSeq, resolvedMsgId, Date.now());
    return { lastReadSeq: targetSeq, lastReadMsgId: resolvedMsgId };
  }

  function getChannelReadInfo(userId, serverId, channelId, clientReadSeq = null) {
    const maxSeq = Number(stmts.getChannelMaxSeq.get(serverId, channelId)?.max_seq || 0);
    const dbRow = stmts.getReadStateRow.get(userId, serverId, channelId);

    let effectiveRead = null;
    if (dbRow) {
      let stored = Number(dbRow.last_read_seq) || 0;
      if (stored > maxSeq) {
        if (dbRow.last_read_msg_id) {
          const byId = stmts.getMsgSeqById.get(dbRow.last_read_msg_id, serverId, channelId);
          stored = byId ? Number(byId.seq) : maxSeq;
        } else {
          stored = maxSeq;
        }
        stmts.upsertReadStateRow.run(userId, serverId, channelId, stored, dbRow.last_read_msg_id || null, Date.now());
      }
      effectiveRead = stored;
    } else if (clientReadSeq != null && Number.isFinite(Number(clientReadSeq)) && Number(clientReadSeq) >= 0) {
      const cSeq = Number(clientReadSeq);
      effectiveRead = cSeq <= maxSeq ? cSeq : maxSeq;
      const mid = effectiveRead > 0 ? (stmts.getMsgAtOrBeforeSeq.get(serverId, channelId, effectiveRead)?.id || null) : null;
      stmts.upsertReadStateRow.run(userId, serverId, channelId, effectiveRead, mid, Date.now());
    } else {
      effectiveRead = maxSeq;
      const mid = maxSeq > 0 ? (stmts.getMsgAtOrBeforeSeq.get(serverId, channelId, maxSeq)?.id || null) : null;
      stmts.upsertReadStateRow.run(userId, serverId, channelId, maxSeq, mid, Date.now());
    }

    if (maxSeq > effectiveRead) {
      const cnt = Number(stmts.countUnreadAfterSeq.get(serverId, channelId, effectiveRead, userId)?.c || 0);
      const firstRow = stmts.getFirstUnreadAfterSeq.get(serverId, channelId, effectiveRead, userId);
      return {
        lastReadSeq: effectiveRead,
        latestSeq: maxSeq,
        count: cnt,
        firstUnreadMsgId: firstRow ? firstRow.id : null,
      };
    }
    return {
      lastReadSeq: effectiveRead,
      latestSeq: maxSeq,
      count: 0,
      firstUnreadMsgId: null,
    };
  }

  function getUnreadCountsForUser(userId, readMap = {}) {
    const out = {};
    if (!userId) return out;
    const srvs = stmts.getUserServers.all(userId);
    const mapObj = readMap && typeof readMap === 'object' ? readMap : {};
    for (const s of srvs) {
      const chs = stmts.getChannelsByType.all(s.id, 'text');
      for (const ch of chs) {
        const key = `${s.id}:${ch.id}`;
        const hasClient = Object.prototype.hasOwnProperty.call(mapObj, key);
        const info = getChannelReadInfo(userId, s.id, ch.id, hasClient ? Number(mapObj[key]) : null);
        out[key] = {
          count: info.count,
          latestSeq: info.latestSeq,
          lastReadSeq: info.lastReadSeq,
          firstUnreadMsgId: info.firstUnreadMsgId,
        };
      }
    }
    return out;
  }

  function getRecentMessages(serverId, channelId = DEFAULT_TEXT_CHANNEL, limit = 50) {
    const lim = Math.max(1, Math.min(100, Number(limit) || 50));
    const rows = stmts.getRecentMessages.all(serverId, channelId, lim);
    const messages = attachReactions(rows.reverse().map(rowToMessage));
    const oldestSeq = messages.length > 0 ? messages[0].seq : null;
    const latestSeq = messages.length > 0 ? messages[messages.length - 1].seq : null;
    const hasMore = oldestSeq !== null ? Boolean(stmts.hasOlderThan.get(serverId, channelId, oldestSeq)) : false;
    return { messages, hasMore, oldestSeq, latestSeq };
  }

  function getOlderMessages(serverId, channelId = DEFAULT_TEXT_CHANNEL, beforeSeq, limit = 50) {
    const lim = Math.max(1, Math.min(100, Number(limit) || 50));
    const rows = stmts.getOlderMessages.all(serverId, channelId, Number(beforeSeq) || 0, lim);
    const messages = attachReactions(rows.reverse().map(rowToMessage));
    const oldestSeq = messages.length > 0 ? messages[0].seq : null;
    const hasMore = oldestSeq !== null ? Boolean(stmts.hasOlderThan.get(serverId, channelId, oldestSeq)) : false;
    return { messages, hasMore, oldestSeq };
  }

  function getMissedMessages(serverId, channelId = DEFAULT_TEXT_CHANNEL, afterSeq, limit = 100) {
    const lim = Math.max(1, Math.min(200, Number(limit) || 100));
    return attachReactions(stmts.getMissedMessages.all(serverId, channelId, Number(afterSeq) || 0, lim).map(rowToMessage));
  }

  function getMessagesAround(serverId, channelId, messageId, beforeCount = 25, afterCount = 75) {
    const target = stmts.getMessageById.get(messageId);
    if (!target || target.server_id !== serverId || target.channel_id !== channelId) {
      return { ok: false, error: 'Mesaj bulunamadı veya silinmiş.' };
    }
    const beforeRows = stmts.getMessagesUpToSeq.all(serverId, channelId, target.seq, Math.max(1, beforeCount + 1)).reverse();
    const afterRows = stmts.getMissedMessages.all(serverId, channelId, target.seq, Math.max(1, afterCount));
    const messages = attachReactions([...beforeRows, ...afterRows].map(rowToMessage));
    const oldestSeq = messages.length > 0 ? messages[0].seq : null;
    const latestSeq = messages.length > 0 ? messages[messages.length - 1].seq : null;
    const hasMore = oldestSeq !== null ? Boolean(stmts.hasOlderThan.get(serverId, channelId, oldestSeq)) : false;
    return { ok: true, messages, hasMore, oldestSeq, latestSeq, targetId: target.id };
  }

  function toggleReaction(serverId, messageId, userId, rawEmoji) {
    const emoji = String(rawEmoji || '').trim().slice(0, 24);
    if (!serverId || !messageId || !userId || !emoji) {
      return { ok: false, error: 'Geçersiz tepki.' };
    }
    const mem = stmts.getMembership.get(serverId, userId);
    if (!mem) return { ok: false, error: 'Bu sunucuda yetkin yok.' };
    const row = stmts.getMessageById.get(messageId);
    if (!row || row.server_id !== serverId) return { ok: false, error: 'Mesaj bulunamadı.' };

    const exists = stmts.hasUserReaction.get(messageId, userId, emoji);
    if (exists) {
      stmts.deleteReaction.run(messageId, userId, emoji);
    } else {
      const distinct = stmts.countDistinctReactions.get(messageId)?.c || 0;
      const emojiExists = db.prepare('SELECT 1 FROM message_reactions WHERE message_id = ? AND emoji = ? LIMIT 1').get(messageId, emoji);
      if (!emojiExists && distinct >= 20) {
        return { ok: false, error: 'Bir mesaja en fazla 20 farklı tepki eklenebilir.' };
      }
      stmts.insertReaction.run(messageId, serverId, row.channel_id, userId, emoji, Date.now());
    }
    const reactions = groupReactions(stmts.getMessageReactions.all(messageId));
    return { ok: true, messageId, channelId: row.channel_id, reactions };
  }

  function getPinnedMessages(serverId, channelId = DEFAULT_TEXT_CHANNEL) {
    const rows = stmts.getPinnedMessages.all(serverId, channelId);
    return attachReactions(rows.map(rowToMessage));
  }

  function togglePinMessage(serverId, messageId, userId) {
    if (!serverId || !messageId || !userId) return { ok: false, error: 'Geçersiz mesaj.' };
    const mem = stmts.getMembership.get(serverId, userId);
    if (!mem) return { ok: false, error: 'Bu sunucuda yetkin yok.' };
    const row = stmts.getMessageById.get(messageId);
    if (!row || row.server_id !== serverId) return { ok: false, error: 'Mesaj bulunamadı.' };

    const nextPinned = row.pinned ? 0 : 1;
    stmts.setMessagePinned.run(nextPinned, nextPinned ? Date.now() : null, nextPinned ? userId : null, messageId, serverId);
    return {
      ok: true,
      messageId,
      channelId: row.channel_id,
      pinned: Boolean(nextPinned),
      pinnedMessages: getPinnedMessages(serverId, row.channel_id),
    };
  }

  function getSavedMessages(userId) {
    return stmts.getSavedMessages.all(userId).map((r) => ({
      messageId: r.message_id,
      serverId: r.server_id,
      channelId: r.channel_id,
      serverName: r.server_name || 'Sunucu',
      channelName: r.channel_name || r.channel_id || 'genel',
      authorId: r.author_id || '',
      authorName: r.author_name || 'Üye',
      authorAvatar: r.author_avatar || '',
      text: r.text_preview || '',
      hasAttachment: Boolean(r.has_attachment),
      attachmentName: r.attachment_name || '',
      messageTs: r.message_ts,
      savedAt: r.saved_at,
    }));
  }

  function saveMessageForUser(userId, serverId, messageId) {
    if (!userId || !serverId || !messageId) return { ok: false, error: 'Geçersiz mesaj.' };
    const mem = stmts.getMembership.get(serverId, userId);
    if (!mem) return { ok: false, error: 'Bu sunucuda yetkin yok.' };
    const row = stmts.getMessageById.get(messageId);
    if (!row || row.server_id !== serverId) return { ok: false, error: 'Mesaj bulunamadı.' };
    const srv = stmts.getServer.get(serverId);
    const ch = stmts.getChannel.get(serverId, row.channel_id);
    stmts.upsertSavedMessage.run(
      userId,
      row.id,
      serverId,
      row.channel_id,
      srv ? srv.name : 'Sunucu',
      ch ? ch.name : row.channel_id,
      row.user_id || '',
      row.author_name || 'Üye',
      row.author_avatar || '',
      String(row.text || '').slice(0, 500),
      row.att_id ? 1 : 0,
      row.att_name || '',
      row.created_at,
      Date.now()
    );
    return { ok: true, savedMessages: getSavedMessages(userId) };
  }

  function unsaveMessageForUser(userId, messageId) {
    if (!userId || !messageId) return { ok: false, error: 'Geçersiz mesaj.' };
    stmts.deleteSavedMessage.run(userId, messageId);
    return { ok: true, savedMessages: getSavedMessages(userId) };
  }

  function saveAttachmentRecord({ id, serverId, uploaderId, name, mime, size, isImage, url, diskPath }) {
    stmts.insertAttachment.run(id, null, serverId, uploaderId || null, name, mime, size, isImage ? 1 : 0, url, diskPath, Date.now());
    return stmts.getAttachment.get(id);
  }

  function findActiveInvite(rawCode) {
    const clean = String(rawCode || '').trim().replace(/[^a-zA-Z0-9_-]/g, '');
    if (clean.length < 4) return null;
    const inv = stmts.getInvite.get(clean);
    if (!inv || inv.revoked) return null;
    if (inv.expires_at && inv.expires_at < Date.now()) return null;
    if (inv.max_uses && inv.uses >= inv.max_uses) return null;
    return inv;
  }

  function setUserPublicKey(userId, pubKeyJson) {
    if (!userId || typeof pubKeyJson !== 'string' || pubKeyJson.length < 30 || pubKeyJson.length > 1024) return false;
    try {
      const parsed = JSON.parse(pubKeyJson);
      if (parsed?.kty !== 'EC' || parsed?.crv !== 'P-256' || !parsed?.x || !parsed?.y || parsed?.d) return false;
    } catch { return false; }
    stmts.setUserPubKey.run(pubKeyJson, Date.now(), userId);
    return true;
  }

  function getServerMemberPublicKeys(serverId) {
    return stmts.getServerMemberPubKeys.all(serverId).map((r) => ({
      userId: r.user_id,
      pubKey: r.pub_key,
    }));
  }

  function upsertE2eeKeyEnvelope({ serverId, targetUserId, keyVersion = 1, senderId, senderPubKey, iv, wrappedKey }) {
    if (!serverId || !targetUserId || !senderId || !senderPubKey || !iv || !wrappedKey) return false;
    if (!stmts.getMembership.get(serverId, senderId) || !stmts.getMembership.get(serverId, targetUserId)) return false;
    const ver = Math.max(1, Math.min(1000, Number(keyVersion) || 1));
    stmts.upsertE2eeKey.run(
      serverId,
      targetUserId,
      ver,
      senderId,
      String(senderPubKey).slice(0, 1024),
      String(iv).slice(0, 64),
      String(wrappedKey).slice(0, 512),
      Date.now()
    );
    return true;
  }

  function getUserServerKeyEnvelopes(serverId, userId) {
    return stmts.getUserServerE2eeKeys.all(serverId, userId).map((r) => ({
      serverId: r.server_id,
      userId: r.user_id,
      keyVersion: r.key_version,
      senderId: r.sender_id,
      senderPubKey: r.sender_pub_key,
      iv: r.iv,
      wrappedKey: r.wrapped_key,
    }));
  }

  function hasServerE2eeInitialized(serverId) {
    return (stmts.countServerE2eeKeys.get(serverId)?.c || 0) > 0;
  }

  function deleteUserServerE2eeKeys(serverId, userId) {
    stmts.deleteUserServerE2eeKeys.run(serverId, userId);
  }

  function restoreClientBackup({ userId, sessionToken, name, avatar, servers = [], messagesByChannel = {}, savedMessages = [], lastServerId = null, lastChannelId = null }) {
    if (!userId || !sessionToken || !/^u_[a-f0-9]{8,32}$/.test(userId) || String(sessionToken).length < 16) {
      return { ok: false, error: 'Geçersiz yedek verisi.' };
    }
    const existingUser = stmts.getUser.get(userId);
    const existingSess = verifySession(sessionToken);
    if (existingUser && !existingSess) {
      // Başka bir üyenin mesaj yedeği bu userId için oturumsuz yer tutucu satır açmış olabilir;
      // eğer hesabın hiç aktif oturumu yoksa kullanıcının kendi yedeğiyle hesabını sahiplenmesine izin ver.
      const activeSessions = db.prepare('SELECT COUNT(*) AS c FROM sessions WHERE user_id = ? AND revoked = 0').get(userId)?.c || 0;
      if (activeSessions > 0) {
        return { ok: false, error: 'Kimlik doğrulaması başarısız.' };
      }
    }

    const now = Date.now();
    const tokenHash = hashToken(sessionToken);
    db.exec('BEGIN');
    try {
      if (!existingUser) {
        stmts.insertUser.run(userId, String(name || 'Kullanıcı').slice(0, 24), String(avatar || ''), now, now);
      } else if (!existingSess) {
        stmts.updateUserProfile.run(String(name || existingUser.name || 'Kullanıcı').slice(0, 24), String(avatar || existingUser.avatar || ''), now, userId);
      }
      if (!existingSess) {
        db.prepare('INSERT OR IGNORE INTO sessions (token_hash, user_id, created_at, last_used_at, revoked) VALUES (?, ?, ?, ?, 0)')
          .run(tokenHash, userId, now, now);
      }

      let restoredServers = 0;
      for (const srv of (Array.isArray(servers) ? servers : []).slice(0, 25)) {
        const sid = String(srv?.id || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48);
        if (!sid) continue;
        const exSrv = stmts.getServer.get(sid);
        const claimedOwnerId = (!srv.isOwner && typeof srv.ownerId === 'string' && /^u_[a-f0-9]{8,32}$/.test(srv.ownerId))
          ? srv.ownerId
          : userId;
        if (!exSrv) {
          if (claimedOwnerId !== userId && !stmts.getUser.get(claimedOwnerId)) {
            stmts.insertUser.run(claimedOwnerId, 'Kurucu', '', now, now);
          }
          const sName = String(srv.name || 'ÇakmaDC Sunucusu').slice(0, 28);
          const sIcon = typeof srv.icon === 'string' && srv.icon.startsWith('data:image/') && srv.icon.length <= 140 * 1024 ? srv.icon : '';
          const initInvite = generateInviteCode(10);
          stmts.insertServer.run(sid, sName, sIcon, claimedOwnerId, initInvite, now);
          stmts.insertRole.run(`${sid}:owner`, sid, 'Kurucu', PERM_OWNER_ALL, 100);
          stmts.insertRole.run(`${sid}:member`, sid, 'Üye', PERM_MEMBER_DEFAULT, 50);
          const tChs = Array.isArray(srv.textChannels) && srv.textChannels.length > 0
            ? srv.textChannels.slice(0, 15)
            : [{ id: DEFAULT_TEXT_CHANNEL, name: 'genel', locked: true }];
          tChs.forEach((c, idx) => {
            const cid = String(c.id || DEFAULT_TEXT_CHANNEL).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32) || DEFAULT_TEXT_CHANNEL;
            stmts.insertChannel.run(sid, cid, String(c.name || cid).slice(0, 28), 'text', c.locked || cid === DEFAULT_TEXT_CHANNEL ? 1 : 0, PERM_VIEW_HISTORY, idx);
          });
          const vChs = Array.isArray(srv.voiceChannels) && srv.voiceChannels.length > 0
            ? srv.voiceChannels.slice(0, 15)
            : [{ id: 'sesli-sohbet', name: 'Sesli Sohbet', locked: true }];
          vChs.forEach((c, idx) => {
            const cid = String(c.id || 'sesli-sohbet').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32) || 'sesli-sohbet';
            stmts.insertChannel.run(sid, cid, String(c.name || cid).slice(0, 28), 'voice', c.locked || idx === 0 ? 1 : 0, PERM_VIEW_HISTORY, tChs.length + idx);
          });
          if (claimedOwnerId !== userId) {
            stmts.insertMembership.run(sid, claimedOwnerId, `${sid}:owner`, now);
            stmts.insertMembership.run(sid, userId, `${sid}:member`, now);
          } else {
            stmts.insertMembership.run(sid, userId, `${sid}:owner`, now);
          }
          stmts.insertInvite.run(initInvite, sid, claimedOwnerId, now, now + 30 * 24 * 3600 * 1000, null);
          restoredServers++;
        } else if (!stmts.getMembership.get(sid, userId)) {
          stmts.insertMembership.run(sid, userId, exSrv.owner_id === userId ? `${sid}:owner` : `${sid}:member`, now);
        }

        // Restore known server members (deduplicating old sessionless ghost clones with same nickname)
        const savedMembers = Array.isArray(srv.members) ? srv.members.slice(0, 100) : [];
        const activeSrv = stmts.getServer.get(sid);
        if (activeSrv && savedMembers.length > 0) {
          const seenNormNames = new Set();
          const selfNorm = String(name || '').trim().toLocaleLowerCase('tr-TR');
          if (selfNorm) seenNormNames.add(selfNorm);
          for (const existingMem of stmts.getServerMembers.all(sid)) {
            const en = String(existingMem.name || '').trim().toLocaleLowerCase('tr-TR');
            if (en) seenNormNames.add(en);
          }
          // Prefer server owner first so owner's real ID wins over any older ghost clone
          const sortedSaved = [...savedMembers].sort((a, b) => {
            const aOwn = a?.id === activeSrv.owner_id ? 1 : 0;
            const bOwn = b?.id === activeSrv.owner_id ? 1 : 0;
            return bOwn - aOwn;
          });
          for (const rm of sortedSaved) {
            const mid = String(rm?.id || '').trim();
            if (!/^u_[a-f0-9]{8,32}$/.test(mid) || mid === userId) continue;
            const mName = String(rm.name || 'Üye').slice(0, 24);
            const mNorm = mName.trim().toLocaleLowerCase('tr-TR');
            // Skip duplicate ghost IDs sharing the same nickname as an already-restored member/self
            if (mNorm && seenNormNames.has(mNorm) && mid !== activeSrv.owner_id) continue;
            if (mNorm) seenNormNames.add(mNorm);
            const exUser = stmts.getUser.get(mid);
            const mAv = typeof rm.avatar === 'string' && rm.avatar.startsWith('data:image/') && rm.avatar.length <= 140 * 1024 ? rm.avatar : '';
            if (!exUser) {
              stmts.insertUser.run(mid, mName, mAv, now, now);
            } else if (exUser.name === 'Kurucu' && mName && mName !== 'Kurucu') {
              const hasSess = db.prepare('SELECT COUNT(*) AS c FROM sessions WHERE user_id = ? AND revoked = 0').get(mid)?.c || 0;
              if (hasSess === 0) stmts.updateUserProfile.run(mName, mAv || exUser.avatar || '', now, mid);
            }
            if (!stmts.getMembership.get(sid, mid)) {
              const roleId = activeSrv.owner_id === mid ? `${sid}:owner` : `${sid}:member`;
              stmts.insertMembership.run(sid, mid, roleId, now);
            }
          }
        }

        // Prune any sessionless ghost member in this server whose nickname matches this authenticated user
        const myNorm = String(name || '').trim().toLocaleLowerCase('tr-TR');
        if (activeSrv && myNorm) {
          for (const em of stmts.getServerMembers.all(sid)) {
            if (em.id === userId || em.id === activeSrv.owner_id) continue;
            if (String(em.name || '').trim().toLocaleLowerCase('tr-TR') === myNorm) {
              const hasSess = db.prepare('SELECT COUNT(*) AS c FROM sessions WHERE user_id = ? AND revoked = 0').get(em.id)?.c || 0;
              if (hasSess === 0) {
                stmts.deleteMembership.run(sid, em.id);
              }
            }
          }
        }

        for (const [key, list] of Object.entries(messagesByChannel || {})) {
          if (!key.startsWith(`${sid}:`) || !Array.isArray(list)) continue;
          const chId = key.slice(sid.length + 1).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32);
          if (!chId) continue;
          const existingCount = db.prepare('SELECT COUNT(*) AS c FROM messages WHERE server_id = ? AND channel_id = ?').get(sid, chId)?.c || 0;
          if (existingCount > 0) continue;
          for (const m of list.slice(-100)) {
            if (!m || !m.id || !m.text) continue;
            const authorId = String(m.from || userId).slice(0, 48);
            if (!stmts.getUser.get(authorId)) {
              stmts.insertUser.run(authorId, String(m.name || 'Üye').slice(0, 24), '', Number(m.ts) || now, Number(m.ts) || now);
            }
            db.prepare('INSERT OR IGNORE INTO messages (id, server_id, channel_id, user_id, author_name, author_avatar, text, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
              .run(String(m.id).slice(0, 48), sid, chId, authorId, String(m.name || 'Üye').slice(0, 24), '', String(m.text).slice(0, 8000), Number(m.ts) || now);
          }
        }
      }

      const cleanLastSrv = typeof lastServerId === 'string' ? lastServerId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48) : '';
      const cleanLastCh = typeof lastChannelId === 'string' ? lastChannelId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32) : '';
      if (cleanLastSrv && stmts.getMembership.get(cleanLastSrv, userId)) {
        stmts.updateUserLastLoc.run(cleanLastSrv, cleanLastCh || DEFAULT_TEXT_CHANNEL, now, userId);
      }

      if (Array.isArray(savedMessages) && savedMessages.length > 0) {
        for (const sm of savedMessages.slice(0, 200)) {
          if (!sm || !sm.messageId || !sm.serverId || !sm.channelId) continue;
          stmts.upsertSavedMessage.run(
            userId,
            String(sm.messageId).slice(0, 48),
            String(sm.serverId).slice(0, 48),
            String(sm.channelId).slice(0, 32),
            String(sm.serverName || 'Sunucu').slice(0, 40),
            String(sm.channelName || sm.channelId || 'genel').slice(0, 40),
            String(sm.authorId || '').slice(0, 48),
            String(sm.authorName || 'Üye').slice(0, 24),
            typeof sm.authorAvatar === 'string' && sm.authorAvatar.startsWith('data:image/') && sm.authorAvatar.length <= 140 * 1024 ? sm.authorAvatar : '',
            String(sm.text || '').slice(0, 500),
            sm.hasAttachment ? 1 : 0,
            String(sm.attachmentName || '').slice(0, 120),
            Number(sm.messageTs) || now,
            Number(sm.savedAt) || now
          );
        }
      }

      db.exec('COMMIT');
      return { ok: true, restoredServers, servers: getUserServers(userId) };
    } catch {
      db.exec('ROLLBACK');
      return { ok: false, error: 'Yedek geri yüklenemedi.' };
    }
  }

  return {
    db,
    dataDir,
    dbPath,
    uploadsDir,
    PERM_VIEW_HISTORY,
    PERM_SEND_MESSAGES,
    PERM_MANAGE_CHANNELS,
    PERM_MANAGE_SERVER,
    PERM_KICK_MEMBERS,
    PERM_MANAGE_INVITES,
    PERM_DELETE_SERVER,
    PERM_OWNER_ALL,
    registerUser,
    verifySession,
    revokeSession,
    getUser: (id) => stmts.getUser.get(id) || null,
    updateUserProfile,
    setUserLastLocation,
    createNewServer,
    getServer: (id) => stmts.getServer.get(id) || null,
    getUserServers,
    getServerMembers: (id) => stmts.getServerMembers.all(id),
    getServerChannels,
    canAccessChannel,
    hasServerPerm,
    createChannel,
    deleteChannel,
    reorderChannels,
    getOrCreateDm,
    editMessage,
    updateServerMeta,
    kickMember,
    leaveServer,
    deleteServer,
    createInvite,
    listServerInvites,
    revokeInvite,
    redeemInvite,
    createMessage,
    forwardMessage,
    createPollMessage,
    votePoll,
    closePoll,
    deleteMessage,
    markChannelRead,
    getChannelReadInfo,
    getUnreadCountsForUser,
    getRecentMessages,
    getOlderMessages,
    getMissedMessages,
    getMessagesAround,
    toggleReaction,
    getPinnedMessages,
    togglePinMessage,
    getSavedMessages,
    saveMessageForUser,
    unsaveMessageForUser,
    saveAttachmentRecord,
    findActiveInvite,
    setUserPublicKey,
    getServerMemberPublicKeys,
    upsertE2eeKeyEnvelope,
    getUserServerKeyEnvelopes,
    hasServerE2eeInitialized,
    deleteUserServerE2eeKeys,
    restoreClientBackup,
    getAttachment: (id) => stmts.getAttachment.get(id) || null,
    getStats: () => stmts.countStats.get(),
    close() { try { db.close(); } catch {} },
  };
}

module.exports = {
  createDatabase,
  resolveDataDir,
  PERM_VIEW_HISTORY,
  PERM_SEND_MESSAGES,
  PERM_MANAGE_CHANNELS,
  PERM_MANAGE_SERVER,
  PERM_KICK_MEMBERS,
  PERM_MANAGE_INVITES,
  PERM_DELETE_SERVER,
  PERM_OWNER_ALL,
};

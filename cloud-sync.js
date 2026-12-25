// ÇakmaDC — Zero-Latency Cloud PostgreSQL (Neon / Supabase / Render Postgres) Persistence
// Keeps local SQLite at 0.05ms read/write speed while syncing gzipped atomic snapshots to PostgreSQL
// whenever DATABASE_URL is configured (0 MB extra RAM and zero-op when DATABASE_URL is unset).

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');

const SQLITE_MAGIC = 'SQLite format 3\0';
const SNAPSHOT_ID = 'main';

function shouldUseSsl(urlStr) {
  if (!urlStr) return false;
  if (/sslmode=disable/i.test(urlStr)) return false;
  if (/localhost|127\.0\.0\.1/i.test(urlStr)) return false;
  return true;
}

function createCloudSync({ dataDir, databaseUrl = process.env.DATABASE_URL || '', adapter = null } = {}) {
  const dbUrl = String(databaseUrl || '').trim();
  const enabled = Boolean(adapter || dbUrl);
  const dbPath = path.join(dataDir, 'cakmadc.db');

  let pool = null;
  let storeRef = null;
  let dirty = false;
  let debounceTimer = null;
  let periodicTimer = null;
  let flushing = false;
  let lastHash = '';
  let lastSyncedAt = null;
  let lastSizeBytes = 0;
  let lastError = null;
  let tableReady = false;

  async function ensurePool() {
    if (adapter) return adapter;
    if (!dbUrl) return null;
    if (!pool) {
      const { Pool } = require('pg');
      pool = new Pool({
        connectionString: dbUrl,
        max: 2,
        idleTimeoutMillis: 30_000,
        connectionTimeoutMillis: 10_000,
        ssl: shouldUseSsl(dbUrl) ? { rejectUnauthorized: false } : false,
      });
      pool.on('error', (err) => {
        lastError = String(err?.message || err);
      });
    }
    if (!tableReady) {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS cakmadc_snapshots (
          id TEXT PRIMARY KEY,
          updated_at BIGINT NOT NULL,
          sha256 TEXT NOT NULL DEFAULT '',
          data BYTEA NOT NULL
        );
      `);
      tableReady = true;
    }
    return pool;
  }

  async function restoreIfNeeded() {
    if (!enabled) return { restored: false, reason: 'disabled' };
    // Eğer yerel diskte zaten dolu bir SQLite dosyası varsa onu ezme
    if (fs.existsSync(dbPath) && fs.statSync(dbPath).size >= 4096) {
      return { restored: false, reason: 'local-exists' };
    }
    try {
      const client = await ensurePool();
      if (!client) return { restored: false, reason: 'no-client' };
      const res = await client.query('SELECT data, updated_at, sha256 FROM cakmadc_snapshots WHERE id = $1', [SNAPSHOT_ID]);
      const row = res?.rows?.[0];
      if (!row || !row.data) {
        return { restored: false, reason: 'no-snapshot' };
      }
      const gzBuf = Buffer.isBuffer(row.data) ? row.data : Buffer.from(row.data);
      const rawBuf = zlib.gunzipSync(gzBuf);
      if (rawBuf.length < 100 || rawBuf.subarray(0, 16).toString('utf8') !== SQLITE_MAGIC) {
        throw new Error('Bulut yedeği geçerli bir SQLite dosyası değil.');
      }
      fs.mkdirSync(dataDir, { recursive: true });
      const tmpPath = `${dbPath}.restore.tmp`;
      fs.writeFileSync(tmpPath, rawBuf);
      // Eski WAL/SHM kalıntılarını temizle
      try { fs.rmSync(`${dbPath}-wal`, { force: true }); } catch {}
      try { fs.rmSync(`${dbPath}-shm`, { force: true }); } catch {}
      fs.renameSync(tmpPath, dbPath);
      lastHash = row.sha256 || crypto.createHash('sha256').update(rawBuf).digest('hex');
      lastSyncedAt = Number(row.updated_at) || Date.now();
      lastSizeBytes = gzBuf.length;
      lastError = null;
      return { restored: true, bytes: rawBuf.length, compressedBytes: gzBuf.length };
    } catch (err) {
      lastError = String(err?.message || err);
      console.error('[cloud-sync] Bulut veritabanı geri yükleme hatası:', lastError);
      return { restored: false, reason: 'error', error: lastError };
    }
  }

  function attachStore(store) {
    storeRef = store;
    if (!enabled) return;
    if (!periodicTimer) {
      // Güvenlik ağı: eğer dirty kaldıysa en geç 45 sn içinde yedekle
      periodicTimer = setInterval(() => {
        if (dirty && !flushing) flushNow().catch(() => {});
      }, 45_000);
      if (periodicTimer.unref) periodicTimer.unref();
    }
  }

  function markDirty() {
    if (!enabled) return;
    dirty = true;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      flushNow().catch(() => {});
    }, 10_000);
    if (debounceTimer.unref) debounceTimer.unref();
  }

  async function flushNow() {
    if (!enabled || flushing) return { ok: false, skipped: true };
    if (!fs.existsSync(dbPath)) return { ok: false, skipped: true };
    flushing = true;
    dirty = false;
    try {
      // WAL değişikliklerini ana cakmadc.db dosyasına atomik olarak birleştir
      if (storeRef?.db) {
        try { storeRef.db.exec('PRAGMA wal_checkpoint(TRUNCATE);'); } catch {}
      }
      const rawBuf = fs.readFileSync(dbPath);
      if (rawBuf.length < 100 || rawBuf.subarray(0, 16).toString('utf8') !== SQLITE_MAGIC) {
        return { ok: false, skipped: true };
      }
      const hash = crypto.createHash('sha256').update(rawBuf).digest('hex');
      if (hash === lastHash) {
        return { ok: true, unchanged: true };
      }
      const gzBuf = zlib.gzipSync(rawBuf, { level: 6 });
      const client = await ensurePool();
      if (!client) return { ok: false, skipped: true };
      const now = Date.now();
      await client.query(
        `INSERT INTO cakmadc_snapshots (id, updated_at, sha256, data)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (id) DO UPDATE SET updated_at = EXCLUDED.updated_at, sha256 = EXCLUDED.sha256, data = EXCLUDED.data`,
        [SNAPSHOT_ID, now, hash, gzBuf]
      );
      lastHash = hash;
      lastSyncedAt = now;
      lastSizeBytes = gzBuf.length;
      lastError = null;
      return { ok: true, bytes: rawBuf.length, compressedBytes: gzBuf.length };
    } catch (err) {
      dirty = true;
      lastError = String(err?.message || err);
      console.error('[cloud-sync] Bulut veritabanı yedekleme hatası:', lastError);
      return { ok: false, error: lastError };
    } finally {
      flushing = false;
    }
  }

  async function close() {
    if (debounceTimer) { clearTimeout(debounceTimer); debounceTimer = null; }
    if (periodicTimer) { clearInterval(periodicTimer); periodicTimer = null; }
    if (enabled && (dirty || !lastSyncedAt)) {
      await flushNow().catch(() => {});
    }
    if (pool) {
      try { await pool.end(); } catch {}
      pool = null;
    }
  }

  function getStatus() {
    return {
      enabled,
      lastSyncedAt,
      lastSizeBytes,
      lastError,
    };
  }

  return {
    enabled,
    restoreIfNeeded,
    attachStore,
    markDirty,
    flushNow,
    close,
    getStatus,
  };
}

module.exports = { createCloudSync };

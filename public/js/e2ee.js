// ÇakmaDC — Native WebCrypto E2EE Engine (ECDH P-256 + HKDF-SHA-256 + AES-256-GCM)
// Zero external dependencies, hardware-accelerated, ~0.05 MB RAM, 100% client-side.

const E2EE_PREFIX = 'e2ee:v';
const E2EE_RE = /^e2ee:v(\d+):([A-Za-z0-9+/=_-]+):([A-Za-z0-9+/=_-]+)$/;
const IDENTITY_STORAGE_PREFIX = 'cakmadc_e2ee_id_v1_';
const ROOM_KEYS_STORAGE_PREFIX = 'cakmadc_e2ee_rooms_v1_';

function toB64(buf) {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function fromB64(b64) {
  const norm = String(b64 || '').replace(/-/g, '+').replace(/_/g, '/');
  const pad = norm.length % 4 ? norm + '='.repeat(4 - (norm.length % 4)) : norm;
  const bin = atob(pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export class E2EEEngine {
  constructor() {
    this.supported = Boolean(typeof window !== 'undefined' && window.crypto?.subtle);
    this.userId = null;
    this.privateKey = null;
    this.publicKeyJwkStr = '';
    // Map<`${serverId}:${version}`, { cryptoKey: CryptoKey, rawB64: string }>
    this.roomKeys = new Map();
    // Map<serverId, number> -> latest key version
    this.latestVersion = new Map();
  }

  _idKey() {
    return `${IDENTITY_STORAGE_PREFIX}${this.userId || 'anon'}`;
  }

  _roomsKey() {
    return `${ROOM_KEYS_STORAGE_PREFIX}${this.userId || 'anon'}`;
  }

  _persistRoomKeys() {
    if (!this.userId) return;
    try {
      const dump = {};
      for (const [k, v] of this.roomKeys.entries()) {
        dump[k] = v.rawB64;
      }
      localStorage.setItem(this._roomsKey(), JSON.stringify(dump));
    } catch {}
  }

  async initIdentity(userId) {
    if (!this.supported || !userId) return '';
    if (this.userId === userId && this.privateKey && this.publicKeyJwkStr) {
      return this.publicKeyJwkStr;
    }
    this.userId = userId;
    this.roomKeys.clear();
    this.latestVersion.clear();

    const subtle = window.crypto.subtle;
    let loaded = false;
    try {
      const saved = JSON.parse(localStorage.getItem(this._idKey()) || 'null');
      if (saved?.priv && saved?.pub) {
        this.privateKey = await subtle.importKey(
          'jwk',
          saved.priv,
          { name: 'ECDH', namedCurve: 'P-256' },
          false,
          ['deriveBits']
        );
        this.publicKeyJwkStr = JSON.stringify({
          kty: saved.pub.kty,
          crv: saved.pub.crv,
          x: saved.pub.x,
          y: saved.pub.y,
        });
        loaded = true;
      }
    } catch {}

    if (!loaded) {
      const pair = await subtle.generateKey(
        { name: 'ECDH', namedCurve: 'P-256' },
        true,
        ['deriveBits']
      );
      const privJwk = await subtle.exportKey('jwk', pair.privateKey);
      const pubRaw = await subtle.exportKey('jwk', pair.publicKey);
      const pubJwk = { kty: pubRaw.kty, crv: pubRaw.crv, x: pubRaw.x, y: pubRaw.y };
      this.privateKey = await subtle.importKey(
        'jwk',
        privJwk,
        { name: 'ECDH', namedCurve: 'P-256' },
        false,
        ['deriveBits']
      );
      this.publicKeyJwkStr = JSON.stringify(pubJwk);
      try {
        localStorage.setItem(this._idKey(), JSON.stringify({ priv: privJwk, pub: pubJwk }));
      } catch {}
    }

    // Hydrate cached server room keys for this user
    try {
      const dump = JSON.parse(localStorage.getItem(this._roomsKey()) || '{}');
      if (dump && typeof dump === 'object') {
        for (const [k, rawB64] of Object.entries(dump)) {
          const parts = k.split(':');
          const ver = Number(parts.pop()) || 1;
          const sid = parts.join(':');
          if (!sid || typeof rawB64 !== 'string') continue;
          await this._storeRawKey(sid, ver, fromB64(rawB64), false);
        }
      }
    } catch {}

    return this.publicKeyJwkStr;
  }

  async _storeRawKey(serverId, version, rawBytes, persist = true) {
    if (!this.supported || !serverId || !rawBytes || rawBytes.byteLength !== 32) return false;
    const cryptoKey = await window.crypto.subtle.importKey(
      'raw',
      rawBytes,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
    const v = Number(version) || 1;
    this.roomKeys.set(`${serverId}:${v}`, { cryptoKey, rawB64: toB64(rawBytes) });
    const prevLatest = this.latestVersion.get(serverId) || 0;
    if (v >= prevLatest) this.latestVersion.set(serverId, v);
    if (persist) this._persistRoomKeys();
    return true;
  }

  hasServerKey(serverId, version = null) {
    if (!serverId) return false;
    const v = version || this.latestVersion.get(serverId) || 1;
    return this.roomKeys.has(`${serverId}:${v}`);
  }

  getLatestVersion(serverId) {
    return this.latestVersion.get(serverId) || 1;
  }

  async createServerKey(serverId, version = 1) {
    if (!this.supported || !serverId) return false;
    const raw = new Uint8Array(32);
    window.crypto.getRandomValues(raw);
    return this._storeRawKey(serverId, version, raw, true);
  }

  async _derivePairwiseWrapKey(peerPubKeyStr, serverId) {
    const subtle = window.crypto.subtle;
    const peerJwk = JSON.parse(peerPubKeyStr);
    const peerPub = await subtle.importKey(
      'jwk',
      { kty: peerJwk.kty, crv: peerJwk.crv, x: peerJwk.x, y: peerJwk.y },
      { name: 'ECDH', namedCurve: 'P-256' },
      false,
      []
    );
    const sharedBits = await subtle.deriveBits(
      { name: 'ECDH', public: peerPub },
      this.privateKey,
      256
    );
    const hkdfBase = await subtle.importKey('raw', sharedBits, 'HKDF', false, ['deriveKey']);
    const enc = new TextEncoder();
    return subtle.deriveKey(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt: enc.encode('cakmadc-e2ee-salt-v1'),
        info: enc.encode(`cakmadc-e2ee-wrap-v1:${serverId}`),
      },
      hkdfBase,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
  }

  async wrapServerKeyForPeer(serverId, peerPubKeyStr, version = null) {
    if (!this.supported || !this.privateKey || !peerPubKeyStr) return null;
    const v = version || this.getLatestVersion(serverId);
    const entry = this.roomKeys.get(`${serverId}:${v}`);
    if (!entry) return null;
    try {
      const wrapKey = await this._derivePairwiseWrapKey(peerPubKeyStr, serverId);
      const iv = new Uint8Array(12);
      window.crypto.getRandomValues(iv);
      const rawBytes = fromB64(entry.rawB64);
      const cipher = await window.crypto.subtle.encrypt({ name: 'AES-GCM', iv }, wrapKey, rawBytes);
      return {
        serverId,
        keyVersion: v,
        senderPubKey: this.publicKeyJwkStr,
        iv: toB64(iv),
        wrappedKey: toB64(cipher),
      };
    } catch {
      return null;
    }
  }

  async unwrapServerKeyFromEnvelope(serverId, env) {
    if (!this.supported || !this.privateKey || !env?.senderPubKey || !env?.iv || !env?.wrappedKey) return false;
    try {
      const wrapKey = await this._derivePairwiseWrapKey(env.senderPubKey, serverId);
      const plain = await window.crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: fromB64(env.iv) },
        wrapKey,
        fromB64(env.wrappedKey)
      );
      return this._storeRawKey(serverId, env.keyVersion || 1, new Uint8Array(plain), true);
    } catch {
      return false;
    }
  }

  isEncryptedText(text) {
    return typeof text === 'string' && text.startsWith(E2EE_PREFIX) && E2EE_RE.test(text);
  }

  async encryptText(serverId, plaintext) {
    if (!this.supported || !serverId || !plaintext) return plaintext;
    const str = String(plaintext);
    // Slash komutlarını (/play, /çal, /radyo vb.) sunucu müzik botu okuduğu için şifreleme
    if (str.trimStart().startsWith('/')) return str;
    const v = this.getLatestVersion(serverId);
    const entry = this.roomKeys.get(`${serverId}:${v}`);
    if (!entry) return str;
    try {
      const iv = new Uint8Array(12);
      window.crypto.getRandomValues(iv);
      const encoded = new TextEncoder().encode(str);
      const cipher = await window.crypto.subtle.encrypt(
        { name: 'AES-GCM', iv },
        entry.cryptoKey,
        encoded
      );
      return `e2ee:v${v}:${toB64(iv)}:${toB64(cipher)}`;
    } catch {
      return str;
    }
  }

  async decryptText(serverId, text) {
    if (!this.isEncryptedText(text)) {
      return { ok: true, text: String(text || ''), encrypted: false };
    }
    const m = String(text).match(E2EE_RE);
    if (!m) return { ok: true, text: String(text || ''), encrypted: false };
    const ver = Number(m[1]) || 1;
    const entry = this.roomKeys.get(`${serverId}:${ver}`);
    if (!entry) {
      return { ok: false, text: '🔒 Şifreli mesaj (sunucu anahtarı bekleniyor...)', encrypted: true };
    }
    try {
      const plain = await window.crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: fromB64(m[2]) },
        entry.cryptoKey,
        fromB64(m[3])
      );
      return { ok: true, text: new TextDecoder().decode(plain), encrypted: true };
    } catch {
      return { ok: false, text: '🔒 Şifreli mesaj çözülemedi', encrypted: true };
    }
  }

  exportServerKeysDump() {
    const out = {};
    for (const [k, v] of this.roomKeys.entries()) out[k] = v.rawB64;
    return out;
  }

  async importServerKeysDump(dump) {
    if (!dump || typeof dump !== 'object') return;
    let added = false;
    for (const [k, rawB64] of Object.entries(dump)) {
      if (this.roomKeys.has(k) || typeof rawB64 !== 'string') continue;
      const parts = k.split(':');
      const ver = Number(parts.pop()) || 1;
      const sid = parts.join(':');
      if (!sid) continue;
      try {
        await this._storeRawKey(sid, ver, fromB64(rawB64), false);
        added = true;
      } catch {}
    }
    if (added) this._persistRoomKeys();
  }
}

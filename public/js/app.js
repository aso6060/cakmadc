import { AudioEngine, DEFAULT_AUDIO_SETTINGS } from './audio-engine.js?v=35';
import { WebRTCMesh } from './webrtc.js?v=28';
import { MusicPlayer } from './music-player.js?v=23';
import { E2EEEngine } from './e2ee.js?v=25';

const TWEMOJI_SVG_BASE = 'https://cdn.jsdelivr.net/gh/jdecked/twemoji@15.1.0/assets/svg';
const EMOJI_SEQ_RE = /(?:[\u{1F1E6}-\u{1F1FF}]{2}|[#*0-9]\uFE0F?\u20E3|\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?(?:\u200D\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?)*)/gu;

function toTwemojiCodePoint(str) {
  const cps = [];
  const hasZwj = str.includes('\u200d');
  for (const ch of str) {
    const cp = ch.codePointAt(0);
    if (cp === 0xfe0f && !hasZwj) continue;
    cps.push(cp.toString(16));
  }
  return cps.join('-');
}

function twemojiImgHtml(emoji) {
  const cp = toTwemojiCodePoint(emoji);
  if (!cp) return escapeHtml(emoji);
  const safeAlt = escapeHtml(emoji);
  return `<img class="twemoji" src="${TWEMOJI_SVG_BASE}/${cp}.svg" alt="${safeAlt}" draggable="false" loading="lazy" onerror="this.replaceWith(document.createTextNode(this.alt))">`;
}

function twemojiReplaceInEscaped(escapedText) {
  if (!escapedText) return escapedText;
  return escapedText.replace(EMOJI_SEQ_RE, (m) => twemojiImgHtml(m));
}

function countEmojiOnlyMessage(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return 0;
  const compact = trimmed.replace(/\s+/g, '');
  if (!compact) return 0;
  const matches = compact.match(EMOJI_SEQ_RE);
  if (!matches || matches.length === 0) return 0;
  const leftover = compact.replace(EMOJI_SEQ_RE, '');
  if (leftover.length > 0) return 0;
  return matches.length;
}

function getEmojiJumboClass(raw) {
  const cnt = countEmojiOnlyMessage(raw);
  if (cnt === 1) return ' emoji-jumbo-single';
  if (cnt >= 2 && cnt <= 3) return ' emoji-jumbo';
  return '';
}

const SCREEN_QUALITY_PROFILES = {
  '480_30': { w: 854, h: 480, fps: 30, maxBitrate: 650_000, relayMaxW: 640, relayIntervalMs: 110, relayQuality: 0.54, label: '480p 30 FPS' },
  '720_30': { w: 1280, h: 720, fps: 30, maxBitrate: 1_500_000, relayMaxW: 854, relayIntervalMs: 90, relayQuality: 0.60, label: '720p 30 FPS' },
  '720_60': { w: 1280, h: 720, fps: 60, maxBitrate: 2_400_000, relayMaxW: 960, relayIntervalMs: 75, relayQuality: 0.64, label: '720p 60 FPS' },
  '1080_30': { w: 1920, h: 1080, fps: 30, maxBitrate: 2_500_000, relayMaxW: 1024, relayIntervalMs: 85, relayQuality: 0.64, label: '1080p 30 FPS' },
  '1080_60': { w: 1920, h: 1080, fps: 60, maxBitrate: 4_500_000, relayMaxW: 1152, relayIntervalMs: 65, relayQuality: 0.68, label: '1080p 60 FPS' },
};

function getScreenQualityProfile(q) {
  return SCREEN_QUALITY_PROFILES[q] || SCREEN_QUALITY_PROFILES['720_30'];
}

const e2ee = new E2EEEngine();

const ICONS = {
  micOn: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="23"/></svg>`,
  micOff: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><line x1="1" y1="1" x2="23" y2="23"/><path d="M9 9v3a3 3 0 0 0 5.12 2.12M15 9.34V4a3 3 0 0 0-5.94-.6"/><path d="M17 16.95A7 7 0 0 1 5 12v-2"/></svg>`,
  deafOff: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M3 18v-6a9 9 0 0 1 18 0v6"/><path d="M21 19a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3zM3 19a2 2 0 0 0 2 2h1a2 2 0 0 0 2-2v-3a2 2 0 0 0-2-2H3z"/></svg>`,
  deafOn: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><line x1="1" y1="1" x2="23" y2="23"/><path d="M3 18v-6a9 9 0 0 1 14.3-7.3"/><path d="M21 12v6"/></svg>`,
  cam: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2"/></svg>`,
  screen: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>`,
  leave: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M10.68 13.31a16 16 0 0 0 3.41 2.6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7 2 2 0 0 1 1.72 2v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.42 19.42 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91"/><line x1="23" y1="1" x2="1" y2="23"/></svg>`,
  gear: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`,
  speaker: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>`,
  miniMicOff: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><line x1="1" y1="1" x2="23" y2="23"/><path d="M9 9v3a3 3 0 0 0 5.12 2.12"/></svg>`,
  miniDeaf: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><line x1="1" y1="1" x2="23" y2="23"/><path d="M3 18v-6a9 9 0 0 1 14.3-7.3"/></svg>`,
  trash: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>`,
  moreDots: `<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="5" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="12" cy="19" r="2"/></svg>`,
};

const STORAGE_PROFILE = 'sesegel_profile_v1';
const STORAGE_SETTINGS = 'sesegel_audio_v1';
const STORAGE_PEER_VOLS = 'sesegel_peer_vols_v1';
const STORAGE_STREAM_VOLS = 'cakmadc_stream_vols_v1';
const STORAGE_RECENT_EMOJIS = 'cakmadc_recent_emojis_v1';
const STORAGE_SERVER_ORDER = 'cakmadc_server_order_v1';
const STORAGE_WEB_SESSION = 'cakmadc_session_v2';
const STORAGE_PC_BACKUP = 'cakmadc_pc_backup_v1';
const STORAGE_READ_STATE = 'cakmadc_read_state_v1';

// Tek sabit sunucu adresi + GitHub dinamik yönlendirme (sunucu taşınsa bile .exe güncellemeden bağlanır!)
const DEFAULT_CLOUD_SERVER = 'https://cakmadc-production.up.railway.app';
const SERVER_URL_MANIFEST = 'https://raw.githubusercontent.com/aso6060/cakmadc/main/server-url.json';
const STORAGE_SERVER_URL = 'cakmadc_server_url_v1';
const MAX_CHAT_DOM = 80;
const TEXT_DECODER = new TextDecoder();

const isTauri = Boolean(window.__TAURI__ && window.__TAURI__.core);
const tauriInvoke = isTauri ? window.__TAURI__.core.invoke : null;
const tauriListen = isTauri && window.__TAURI__.event ? window.__TAURI__.event.listen : null;
let SERVER_URL = (() => {
  if (!isTauri) return window.location.origin;
  try {
    const cached = localStorage.getItem(STORAGE_SERVER_URL);
    if (cached && /^https:\/\/[a-z0-9.-]+$/i.test(cached) && !cached.includes('cakmadc-kabw.onrender.com')) {
      return cached;
    }
  } catch {}
  return DEFAULT_CLOUD_SERVER;
})();

async function resolveCloudServerUrl() {
  if (!isTauri) return SERVER_URL;
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 2200);
    const res = await fetch(`${SERVER_URL_MANIFEST}?t=${Date.now()}`, { cache: 'no-store', signal: ctrl.signal });
    clearTimeout(t);
    if (res.ok) {
      const data = await res.json();
      const raw = typeof data?.url === 'string' ? data.url.trim().replace(/\/+$/, '') : '';
      if (/^https:\/\/[a-z0-9.-]+(?::\d{2,5})?$/i.test(raw)) {
        SERVER_URL = raw;
        try { localStorage.setItem(STORAGE_SERVER_URL, raw); } catch {}
      }
    }
  } catch {}
  return SERVER_URL;
}

const loadJson = (k, fb) => {
  try { const r = localStorage.getItem(k); return r ? { ...fb, ...JSON.parse(r) } : { ...fb }; } catch { return { ...fb }; }
};
const saveJson = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };

async function loadSecureSession() {
  try {
    let raw = null;
    if (isTauri && tauriInvoke) {
      raw = await tauriInvoke('load_secure_session');
    } else {
      raw = localStorage.getItem(STORAGE_WEB_SESSION);
    }
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.userId === 'string' && typeof parsed.sessionToken === 'string' && parsed.sessionToken.length >= 16) {
      return { userId: parsed.userId, sessionToken: parsed.sessionToken };
    }
  } catch {}
  return null;
}

async function saveSecureSession(sess) {
  const payload = JSON.stringify({ userId: sess.userId, sessionToken: sess.sessionToken });
  if (isTauri && tauriInvoke) {
    await tauriInvoke('save_secure_session', { payload });
    try { localStorage.removeItem(STORAGE_WEB_SESSION); } catch {}
  } else {
    try { localStorage.setItem(STORAGE_WEB_SESSION, payload); } catch {}
  }
}

async function clearSecureSession() {
  if (isTauri && tauriInvoke) {
    try { await tauriInvoke('clear_secure_session'); } catch {}
  }
  try { localStorage.removeItem(STORAGE_WEB_SESSION); } catch {}
}

function parseInviteCode(raw) {
  if (!raw || typeof raw !== 'string') return '';
  const s = raw.trim();
  if (!s) return '';
  // cakmadc://davet/KOD veya çakmadc://davet/KOD
  const protoMatch = s.match(/^(?:cakmadc|çakmadc):\/\/(?:davet|invite)\/([a-zA-Z0-9_-]{4,32})/i);
  if (protoMatch) return protoMatch[1].toUpperCase();
  // https://.../davet/KOD veya ?davet=KOD
  try {
    if (/^https?:\/\//i.test(s) || s.includes('/davet/')) {
      const full = /^https?:\/\//i.test(s) ? s : `https://${s}`;
      const u = new URL(full);
      const pm = u.pathname.match(/\/(?:davet|invite)\/([a-zA-Z0-9_-]{4,32})/i);
      if (pm) return pm[1].toUpperCase();
      const qp = u.searchParams.get('davet') || u.searchParams.get('invite');
      if (qp) return qp.trim().replace(/[^a-zA-Z0-9_-]/g, '').toUpperCase();
    }
  } catch {}
  // Düz davet kodu
  const clean = s.replace(/[^a-zA-Z0-9_-]/g, '').toUpperCase();
  return clean.length >= 4 && clean.length <= 32 ? clean : '';
}

const getInitials = (name) => {
  const c = (name || '?').trim();
  const p = c.split(/\s+/);
  return p.length >= 2 ? (p[0][0] + p[1][0]).toUpperCase() : c.slice(0, 2).toUpperCase();
};

const stringToGradient = (name) => {
  let h = 0;
  for (let i = 0; i < (name || '').length; i++) h = name.charCodeAt(i) + ((h << 5) - h);
  const p = [['#6c5ce7','#a855f7'],['#0ea5e9','#2dd4a7'],['#f97316','#ec4899'],['#10b981','#06b6d4'],['#6366f1','#3b82f6']];
  const [a, b] = p[Math.abs(h) % p.length];
  return `linear-gradient(135deg,${a},${b})`;
};

// ===================== INTERACTIVE PHOTO CROPPER (PAN + ZOOM) =====================
const CROP_VIEW = 280;
const CROP_R = 116;
let cropSession = null;

function clampCropOffset(s) {
  const scale = s.baseScale * s.zoom;
  const maxOx = Math.max(0, (s.img.width * scale - CROP_R * 2) / 2);
  const maxOy = Math.max(0, (s.img.height * scale - CROP_R * 2) / 2);
  s.ox = Math.max(-maxOx, Math.min(maxOx, s.ox));
  s.oy = Math.max(-maxOy, Math.min(maxOy, s.oy));
}

function drawCropCanvas() {
  if (!cropSession) return;
  const s = cropSession;
  const canvas = els.cropCanvas;
  const ctx = canvas.getContext('2d');
  const scale = s.baseScale * s.zoom;
  const drawW = s.img.width * scale;
  const drawH = s.img.height * scale;
  const cx = CROP_VIEW / 2;
  const cy = CROP_VIEW / 2;

  ctx.clearRect(0, 0, CROP_VIEW, CROP_VIEW);
  ctx.fillStyle = '#090b10';
  ctx.fillRect(0, 0, CROP_VIEW, CROP_VIEW);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(s.img, cx + s.ox - drawW / 2, cy + s.oy - drawH / 2, drawW, drawH);

  // Darkened mask with exact circular cutout
  ctx.save();
  ctx.fillStyle = 'rgba(8, 10, 16, 0.68)';
  ctx.beginPath();
  ctx.rect(0, 0, CROP_VIEW, CROP_VIEW);
  ctx.arc(cx, cy, CROP_R, 0, Math.PI * 2, true);
  ctx.fill('evenodd');
  ctx.restore();

  // Subtle alignment guides while dragging
  if (s.dragging) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, CROP_R, 0, Math.PI * 2);
    ctx.clip();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
    ctx.lineWidth = 1;
    const step = (CROP_R * 2) / 3;
    for (let i = 1; i <= 2; i++) {
      const p = cx - CROP_R + step * i;
      ctx.beginPath(); ctx.moveTo(p, cy - CROP_R); ctx.lineTo(p, cy + CROP_R); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(cx - CROP_R, p); ctx.lineTo(cx + CROP_R, p); ctx.stroke();
    }
    ctx.restore();
  }

  // Crisp circle ring
  ctx.beginPath();
  ctx.arc(cx, cy, CROP_R, 0, Math.PI * 2);
  ctx.strokeStyle = '#7c6eff';
  ctx.lineWidth = 2.5;
  ctx.stroke();
}

function closeImageCropper(result = null) {
  const s = cropSession;
  cropSession = null;
  els.cropModal.classList.add('hidden');
  els.cropCanvas.classList.remove('dragging');
  if (s) s.resolve(result);
}

function applyImageCropper() {
  if (!cropSession) return;
  const s = cropSession;
  const scale = s.baseScale * s.zoom;
  const cx = CROP_VIEW / 2;
  const cy = CROP_VIEW / 2;
  const drawW = s.img.width * scale;
  const drawH = s.img.height * scale;
  const srcX = ((cx - CROP_R) - (cx + s.ox - drawW / 2)) / scale;
  const srcY = ((cy - CROP_R) - (cy + s.oy - drawH / 2)) / scale;
  const srcSize = (CROP_R * 2) / scale;

  const out = document.createElement('canvas');
  out.width = 180;
  out.height = 180;
  const octx = out.getContext('2d');
  octx.imageSmoothingEnabled = true;
  octx.imageSmoothingQuality = 'high';
  octx.drawImage(s.img, srcX, srcY, srcSize, srcSize, 0, 0, 180, 180);
  const dataUrl = out.toDataURL('image/jpeg', 0.85);
  out.width = 0; out.height = 0;
  closeImageCropper(dataUrl);
}

function openImageCropper(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onerror = reject;
    r.onload = () => {
      const img = new Image();
      img.onerror = reject;
      img.onload = () => {
        if (cropSession) closeImageCropper(null);
        const baseScale = (CROP_R * 2) / Math.min(img.width, img.height);
        cropSession = { img, baseScale, zoom: 1, ox: 0, oy: 0, dragging: false, startX: 0, startY: 0, startOx: 0, startOy: 0, resolve };
        els.cropZoomSlider.value = '1';
        els.cropZoomVal.textContent = '100%';
        els.cropModal.classList.remove('hidden');
        drawCropCanvas();
      };
      img.src = r.result;
    };
    r.readAsDataURL(file);
  });
}

const escapeHtml = (s) =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
const formatMentionsInEscaped = (escapedText) => {
  if (!escapedText || !escapedText.includes('@')) return escapedText;
  const selfLower = String(profile?.name || '').trim().toLocaleLowerCase('tr-TR');
  const names = new Map();
  names.set('herkes', { label: 'herkes', isSelf: true });
  names.set('everyone', { label: 'everyone', isSelf: true });
  if (selfLower) names.set(selfLower, { label: profile.name.trim(), isSelf: true });
  if (typeof state !== 'undefined') {
    for (const m of state.registeredMembers?.values?.() || []) {
      const k = String(m?.name || '').trim().toLocaleLowerCase('tr-TR');
      if (k && !names.has(k)) names.set(k, { label: m.name.trim(), isSelf: k === selfLower });
    }
    for (const m of state.members?.values?.() || []) {
      const k = String(m?.name || '').trim().toLocaleLowerCase('tr-TR');
      if (k && !names.has(k)) names.set(k, { label: m.name.trim(), isSelf: k === selfLower });
    }
  }
  const sortedKeys = Array.from(names.keys()).sort((a, b) => b.length - a.length);
  if (sortedKeys.length === 0) return escapedText;
  const escapedAlts = sortedKeys.map((k) => escapeHtml(k).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const re = new RegExp(`(^|[\\s(])@(${escapedAlts})(?=$|[\\s.,!?:;'"()\\]])`, 'gi');
  return escapedText.replace(re, (full, lead, matched) => {
    const key = matched.toLocaleLowerCase('tr-TR');
    const info = names.get(key);
    const cls = info?.isSelf ? 'chat-mention is-self' : 'chat-mention';
    return `${lead}<span class="${cls}">@${matched}</span>`;
  });
};

const isMessageMentioningSelf = (msg) => {
  if (!msg) return false;
  if (msg.replyTo && msg.replyTo.from && msg.replyTo.from === state.selfId && msg.from !== state.selfId) return true;
  const raw = String(msg.text || '');
  if (!raw.includes('@')) return false;
  const lower = raw.toLocaleLowerCase('tr-TR');
  if (/(?:^|\s)@(?:herkes|everyone)(?=$|[\s.,!?:;'"()\]])/i.test(lower)) return true;
  const selfLower = String(profile?.name || '').trim().toLocaleLowerCase('tr-TR');
  if (!selfLower) return false;
  const esc = selfLower.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|\\s)@${esc}(?=$|[\\s.,!?:;'"()\\]])`, 'i').test(lower);
};

const linkify = (s) => {
  const raw = String(s || '');
  const re = /((?:https?:\/\/|(?:cakmadc|çakmadc):\/\/|www\.)[^\s<>"'`]+)/gi;
  let out = '';
  let lastIdx = 0;
  let match;
  while ((match = re.exec(raw)) !== null) {
    if (match.index > lastIdx) {
      out += twemojiReplaceInEscaped(formatMentionsInEscaped(escapeHtml(raw.slice(lastIdx, match.index))));
    }
    let token = match[0];
    let trailing = '';
    while (token.length > 0 && /[.,;:!?)\]}]+$/.test(token)) {
      const ch = token[token.length - 1];
      if (ch === ')' && (token.match(/\(/g) || []).length >= (token.match(/\)/g) || []).length) break;
      trailing = ch + trailing;
      token = token.slice(0, -1);
    }
    if (token.length < 4) {
      out += twemojiReplaceInEscaped(formatMentionsInEscaped(escapeHtml(match[0])));
    } else {
      const href = /^www\./i.test(token) ? `https://${token}` : token;
      const safeHref = escapeHtml(href);
      const safeLabel = escapeHtml(token);
      out += `<a class="chat-link" href="${safeHref}" data-url="${safeHref}" target="_blank" rel="noopener noreferrer">${safeLabel}</a>${escapeHtml(trailing)}`;
    }
    lastIdx = re.lastIndex;
  }
  if (lastIdx < raw.length) {
    out += twemojiReplaceInEscaped(formatMentionsInEscaped(escapeHtml(raw.slice(lastIdx))));
  }
  return out;
};

const profile = loadJson(STORAGE_PROFILE, { name: '', avatar: '' });
const rawSettings = loadJson(STORAGE_SETTINGS, DEFAULT_AUDIO_SETTINGS);
const savedSettings = {
  ...DEFAULT_AUDIO_SETTINGS,
  ...rawSettings,
  keybinds: { ...DEFAULT_AUDIO_SETTINGS.keybinds, ...(rawSettings.keybinds || {}) },
};
if (!rawSettings._v123SoundMigrated) {
  savedSettings.chatSounds = false;
  savedSettings._v123SoundMigrated = true;
  saveJson(STORAGE_SETTINGS, savedSettings);
}
const savedPeerVolumes = loadJson(STORAGE_PEER_VOLS, {});
const savedStreamVolumes = loadJson(STORAGE_STREAM_VOLS, {});

function loadReadStateMap() {
  try {
    const raw = localStorage.getItem(STORAGE_READ_STATE);
    const parsed = raw ? JSON.parse(raw) : {};
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const clean = {};
    for (const [k, v] of Object.entries(parsed)) {
      const n = Number(v);
      if (typeof k === 'string' && k.includes(':') && Number.isFinite(n) && n >= 0) clean[k] = n;
    }
    return clean;
  } catch {
    return {};
  }
}

let readStateMap = loadReadStateMap();
let readStateSaveTimer = null;

function saveReadState(persistBackup = true) {
  try { localStorage.setItem(STORAGE_READ_STATE, JSON.stringify(readStateMap)); } catch {}
  if (persistBackup) {
    clearTimeout(readStateSaveTimer);
    readStateSaveTimer = setTimeout(() => schedulePcBackupSave(), 800);
  }
}

function getLastReadSeq(serverId, channelId) {
  if (!serverId || !channelId) return null;
  const key = `${serverId}:${channelId}`;
  if (!Object.prototype.hasOwnProperty.call(readStateMap, key)) return null;
  const n = Number(readStateMap[key]);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

let lastSentReadSyncKey = '';
function markChannelRead(serverId, channelId, seq, syncServer = true, msgId = null) {
  if (!serverId || !channelId) return;
  const key = `${serverId}:${channelId}`;
  const targetSeq = Number.isFinite(Number(seq)) && Number(seq) >= 0 ? Number(seq) : 0;
  const prev = Object.prototype.hasOwnProperty.call(readStateMap, key) ? Number(readStateMap[key]) : -1;
  if (targetSeq > prev || prev < 0) {
    readStateMap[key] = targetSeq;
    saveReadState(true);
  }
  if (syncServer && targetSeq > 0 && ws && ws.readyState === WebSocket.OPEN) {
    const syncKey = `${key}:${targetSeq}`;
    if (lastSentReadSyncKey !== syncKey) {
      lastSentReadSyncKey = syncKey;
      wsSend({ type: 'mark-channel-read', serverId, channelId, seq: targetSeq, messageId: msgId || undefined });
    }
  }
}

function loadServerOrder() {
  try {
    const raw = localStorage.getItem(STORAGE_SERVER_ORDER);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((id) => typeof id === 'string' && id.length > 0) : [];
  } catch {
    return [];
  }
}

let savedServerOrder = loadServerOrder();

function saveServerOrder(orderIds, persistBackup = true) {
  const seen = new Set();
  const clean = [];
  for (const id of Array.isArray(orderIds) ? orderIds : []) {
    if (typeof id === 'string' && id && !seen.has(id)) {
      seen.add(id);
      clean.push(id);
    }
  }
  savedServerOrder = clean;
  try { localStorage.setItem(STORAGE_SERVER_ORDER, JSON.stringify(clean)); } catch {}
  if (persistBackup) schedulePcBackupSave(true);
}

function applyServerOrder(servers) {
  const list = Array.isArray(servers) ? servers.slice() : [];
  if (list.length <= 1 || savedServerOrder.length === 0) return list;
  const rank = new Map();
  savedServerOrder.forEach((id, idx) => rank.set(id, idx));
  return list
    .map((srv, idx) => ({ srv, idx, r: rank.has(srv.id) ? rank.get(srv.id) : 100000 + idx }))
    .sort((a, b) => a.r - b.r)
    .map((x) => x.srv);
}

let railJustDraggedUntil = 0;

const audioEngine = new AudioEngine(savedSettings);
let musicPlayer = null;
let mesh = null;
let ws = null;
let wsPingTimer = null;
let reconnectTimer = null;
let connectSeq = 0;
let confirmResolver = null;

// CGNAT-proof Video Relay sender state
let videoRelayTimer = null;
let videoRelayBusy = false;
let relayCapVideo = null;
let relayCapCanvas = null;
let relayCapCtx = null;
let streamCanvasCtx = null;
let nickSyncTimer = null;
let peerVolSaveTimer = null;
let streamVolSaveTimer = null;
let backupSaveTimer = null;
let restoreAttemptedForToken = null;
let reconciledServersForToken = null;
let cachedPcBackup = null;
let relayDecodeBusy = false;
let resourcePollTimer = null;

function formatFileSize(bytes) {
  const b = Number(bytes) || 0;
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / (1024 * 1024)).toFixed(2)} MB`;
}
function fileExtLabel(name) {
  const m = String(name || '').match(/\.([a-zA-Z0-9]{1,5})$/);
  return m ? m[1].toUpperCase() : 'DOSYA';
}

// Single synchronous voice connection state machine (ref-style lock, never depends on async UI!)
const voiceConn = {
  status: 'idle', // 'idle' | 'connecting' | 'connected' | 'disconnecting'
  token: 0,
  targetServerId: null,
  targetChannelId: null,
  joinTimer: null,
  reconnectTarget: null, // { serverId, channelId } preserved only across unexpected WS drop
};

const state = {
  session: null, // { userId, sessionToken }
  connectedServer: false,
  hasEverConnected: false,
  currentScreen: 'reconnecting',
  pendingInviteCode: '',
  servers: [], // authoritative list of servers user belongs to
  groupId: null,
  serverName: 'ÇakmaDC Sunucusu',
  serverIcon: '',
  isOwner: false,
  isDm: false,
  editingMessage: null, // { id, origText }
  currentActivity: null, // { name, startedAt }
  textChannels: [],
  activeTextChannelId: null,
  channels: [],
  maxPeersPerChannel: 12,
  activeChannelId: null,
  voiceServerId: null,
  voiceServerName: '',
  voiceChannelName: '',
  voicePeers: new Map(), // active voice peers (independent of viewed server!)
  iceServers: [{ urls: 'stun:stun.cloudflare.com:3478' }],
  selfId: null,
  muted: false,
  deafened: false,
  camOn: false,
  screenOn: false,
  shareSystemAudio: true,
  nativeSystemAudioRunning: false,
  screenAudioTargetPid: null,
  legacyAudioWarned: false,
  speaking: false,
  micReady: false,
  localCamStream: null,
  localScreenStream: null,
  previewCamStream: null,
  serverPingMs: null,
  serverClockOffsetMs: 0,
  pingSamples: [],
  musicBots: [],
  voiceDurations: {}, // { [channelId]: startedAtMs }
  musicState: null,
  musicQueueOpen: false,
  members: new Map(), // online members in viewed server
  registeredMembers: new Map(), // all members (online + offline) in viewed server
  relayVideoStreams: new Map(),
  watchingPeerId: null,
  pendingWatchPeerId: null,
  streamShowChat: false,
  streamWatcherCount: 0,
  chatKey: null, // `${serverId}:${channelId}`
  chatMessages: [],
  chatWindowStart: 0,
  seenMsgIds: new Set(),
  oldestSeq: null,
  latestSeq: null,
  resumeAfterSeq: null,
  hasMoreHistory: false,
  loadingOlderHistory: false,
  appHidden: false,
  windowFocused: typeof document !== 'undefined' ? !document.hidden : true,
  unreadByChannel: new Map(), // "serverId:channelId" -> { count, mentions }
  serverVoiceCounts: new Map(), // serverId -> active voice member count
  mutedServers: (() => {
    try {
      const parsed = JSON.parse(localStorage.getItem('cakmadc_muted_servers_v1') || '[]');
      return new Set(Array.isArray(parsed) ? parsed : []);
    } catch { return new Set(); }
  })(),
  typingUsers: new Map(), // "serverId:channelId:userId" -> { serverId, channelId, name, timer }
  mentionActiveIdx: 0,
  mentionStartPos: -1,
  mentionItems: [],
  uploadingFile: false,
  ctxTargetPeer: null,
  ctxHighlightEl: null,
  groupCtxTarget: null,
  streamCtxTargetPeer: null,
  msgCtxTarget: null,
  forwardTargetMsg: null,
  pinnedMessages: [],
  savedMessages: [],
  replyingTo: null,
  emojiPickerTargetMsgId: null,
  inviteModalServerId: null,
  newGroupIconData: '',
  recordingPttKey: false,
  recordingKeybindAction: null,
};

const $ = (id) => document.getElementById(id);
const els = {
  toast: $('toast-container'),
  ctxMenu: $('user-ctx-menu'), ctxAv: $('ctx-avatar'), ctxName: $('ctx-name'),
  ctxVolVal: $('ctx-vol-val'), ctxVolSlider: $('ctx-vol-slider'),
  ctxMuteBtn: $('ctx-mute-btn'), ctxResetBtn: $('ctx-reset-btn'), ctxBoostBtn: $('ctx-boost-btn'),
  ctxDmBtn: $('ctx-dm-btn'), ctxWatchBtn: $('ctx-watch-btn'), ctxKickBtn: $('ctx-kick-btn'),
  gCtxMenu: $('group-ctx-menu'), gCtxCopy: $('gctx-copy-btn'), gCtxMute: $('gctx-mute-btn'), gCtxIcon: $('gctx-icon-btn'),
  gCtxRemove: $('gctx-remove-btn'), gCtxIconIn: $('gctx-icon-input'),
  sCtxMenu: $('stream-ctx-menu'), sCtxTitle: $('sctx-title'), sCtxVolVal: $('sctx-vol-val'),
  sCtxVolSlider: $('sctx-vol-slider'), sCtxMuteBtn: $('sctx-mute-btn'),
  sCtxResetBtn: $('sctx-reset-btn'), sCtxBoostBtn: $('sctx-boost-btn'),
  sCtxFsBtn: $('sctx-fullscreen-btn'), sCtxLeaveBtn: $('sctx-leave-btn'),
  mCtxMenu: $('msg-ctx-menu'), mCtxQuickReacts: $('msg-ctx-quick-reacts'), mCtxReactMore: $('m-ctx-react-more'),
  mCtxEdit: $('m-ctx-edit'), mCtxReply: $('m-ctx-reply'), mCtxForward: $('m-ctx-forward'), mCtxPin: $('m-ctx-pin'), mCtxPinLabel: $('m-ctx-pin-label'),
  mCtxSave: $('m-ctx-save'), mCtxSaveLabel: $('m-ctx-save-label'),
  mCtxCopy: $('m-ctx-copy'), mCtxDelSep: $('m-ctx-del-sep'), mCtxDelete: $('m-ctx-delete'),
  chatPlusMenu: $('chat-plus-menu'), chatPlusUpload: $('chat-plus-upload'), chatPlusPoll: $('chat-plus-poll'),
  forwardModal: $('forward-modal'), closeForwardModal: $('close-forward-modal'), forwardPreview: $('forward-preview'),
  forwardNoteIn: $('forward-note-input'), forwardSearchIn: $('forward-search-input'), forwardTargetsList: $('forward-targets-list'),
  pollModal: $('poll-modal'), closePollModal: $('close-poll-modal'), pollCreateForm: $('poll-create-form'),
  pollQuestionIn: $('poll-question-input'), pollOptionsList: $('poll-options-list'), btnAddPollOption: $('btn-add-poll-option'),
  pollMultiCheck: $('poll-multi-check'), pollDurationSelect: $('poll-duration-select'), cancelPollBtn: $('cancel-poll-btn'),
  btnOpenSaved: $('btn-open-saved-messages'), savedCountBadge: $('saved-count-badge'),
  savedModal: $('saved-messages-modal'), closeSavedModal: $('close-saved-modal'), savedList: $('saved-messages-list'),
  btnOpenSearch: $('btn-open-search'), searchPopover: $('search-popover'),
  closeSearchPopover: $('close-search-popover'), chatSearchIn: $('chat-search-input'), chatSearchResults: $('chat-search-results'),
  chatEditBar: $('chat-edit-bar'), chatEditCancel: $('chat-edit-cancel'),
  dmRailList: $('dm-rail-list'), dmRailSep: $('dm-rail-sep'),
  btnOpenPins: $('btn-open-pins'), pinsCountBadge: $('pins-count-badge'),
  pinnedPopover: $('pinned-popover'), closePinsPopover: $('close-pins-popover'), pinnedList: $('pinned-messages-list'),
  chatReplyBar: $('chat-reply-bar'), chatReplyAuthor: $('chat-reply-author'),
  chatReplySnippet: $('chat-reply-snippet'), chatReplyCancel: $('chat-reply-cancel'),
  tb: $('desktop-titlebar'), tbMin: $('tb-min'), tbMax: $('tb-max'), tbClose: $('tb-close'),
  reconnectingView: $('reconnecting-view'), reconnectTitle: $('reconnect-title'), reconnectSub: $('reconnect-sub'),
  lobbyView: $('lobby-view'), lobbyAvPrev: $('lobby-avatar-preview'), lobbyAvIn: $('lobby-avatar-input'),
  lobbyAvPick: $('lobby-avatar-pick-btn'), lobbyAvClr: $('lobby-avatar-clear-btn'), lobbyNick: $('lobby-nick-input'),
  joinSrvBtn: $('join-server-btn'),
  noServersView: $('no-servers-view'), noServersSub: $('no-servers-sub'),
  btnHubCreate: $('btn-hub-create'), btnHubJoin: $('btn-hub-join'),
  hubUserLabel: $('hub-user-label'), btnHubSettings: $('btn-hub-settings'),
  serverView: $('server-view'),
  groupRailList: $('group-rail-list'), btnOpenGroupModal: $('btn-open-group-modal'),
  sbGroupIcon: $('sidebar-group-icon'), sbSrvName: $('sidebar-server-name'), btnRenameSrv: $('btn-rename-server'),
  btnSbInvite: $('btn-sidebar-invite'), btnDeleteSrv: $('btn-delete-server'),
  renameForm: $('rename-server-form'), renameIn: $('rename-server-input'),
  btnAddTextCh: $('btn-toggle-add-text-channel'), addTextChForm: $('add-text-channel-form'),
  addTextChIn: $('add-text-channel-input'), textChList: $('text-channel-list'),
  btnAddCh: $('btn-toggle-add-channel'), addChForm: $('add-channel-form'), addChIn: $('add-channel-input'),
  chList: $('channel-list'), voiceBar: $('voice-status-bar'), voicePing: $('voice-status-ping'),
  voiceChSub: $('voice-status-channel'), btnLeaveVoice: $('btn-disconnect-voice'),
  btnCam: $('btn-camera'), btnScreen: $('btn-screen'), btnScreenAudio: $('btn-screen-audio'), screenAudioSrc: $('screen-audio-source'),
  sbProfBtn: $('sidebar-profile-btn'), sbAv: $('sidebar-avatar'), sbNick: $('sidebar-nick'), sbSub: $('sidebar-substatus'),
  btnMute: $('btn-mute'), btnDeafen: $('btn-deafen'), btnSettings: $('btn-settings'),
  headerChannelName: $('header-channel-name'),
  e2eeBadge: $('e2ee-badge'),
  activeVoicePill: $('active-voice-pill'), copyInviteBtn: $('copy-invite-btn'),
  pingPill: $('ping-pill'), pingTxt: $('ping-text'),
  streamStage: $('stream-stage'), streamTitle: $('stream-title'), streamModeBadge: $('stream-mode-badge'),
  streamAudioPill: $('stream-audio-pill'), streamQualityQuick: $('stream-quality-quick'),
  streamChatToggleBtn: $('stream-chat-toggle-btn'), streamFsBtn: $('stream-fullscreen-btn'), streamHideBtn: $('stream-hide-btn'),
  streamVideoWrap: $('stream-video-wrap'), streamVideo: $('stream-video'), streamCanvas: $('stream-canvas'), streamLoading: $('stream-loading'),
  autoplayBtn: $('autoplay-unlock-btn'), pttBanner: $('ptt-hint-banner'), pttKey: $('ptt-hint-key'),
  musicPanel: $('music-panel'), musicYtWrap: $('music-yt-wrap'), musicYtHost: $('music-yt-host'),
  musicAudioBadge: $('music-audio-badge'), musicSrcBadge: $('music-source-badge'),
  musicStatusBadge: $('music-status-badge'), musicAdBadge: $('music-ad-badge'),
  musicTitle: $('music-title'), musicMeta: $('music-meta'),
  musicTimeCur: $('music-time-cur'), musicTimeDur: $('music-time-dur'), musicProgFill: $('music-progress-fill'),
  btnMusicToggle: $('btn-music-toggle'), btnMusicSkip: $('btn-music-skip'),
  btnMusicWrong: $('btn-music-wrong'), btnMusicQueue: $('btn-music-queue'), btnMusicStop: $('btn-music-stop'),
  musicVolSlider: $('music-vol-slider'), musicVolVal: $('music-vol-val'),
  musicQueueWrap: $('music-queue-wrap'), btnMusicQueueClose: $('btn-music-queue-close'), musicQueueList: $('music-queue-list'),
  musicSearchPanel: $('music-search-panel'), musicSearchTitle: $('music-search-title'),
  musicSearchClose: $('music-search-close'), musicSearchList: $('music-search-list'),
  chatDropWrap: $('chat-drop-wrap'), chatDropOverlay: $('chat-drop-overlay'),
  chatMsgs: $('chat-messages'), chatForm: $('chat-form'), chatIn: $('chat-input'),
  chatTypingBar: $('chat-typing-bar'), mentionPicker: $('mention-picker'),
  chatFileBtn: $('chat-file-btn'), chatFileIn: $('chat-file-input'),
  chatEmojiBtn: $('chat-emoji-btn'), emojiPicker: $('emoji-picker'),
  emojiSearchIn: $('emoji-search-input'), emojiCatBar: $('emoji-cat-bar'), emojiGridWrap: $('emoji-grid-wrap'),
  lightbox: $('image-lightbox'), lightboxImg: $('lightbox-img'), lightboxName: $('lightbox-name'),
  lightboxDl: $('lightbox-dl'), lightboxClose: $('lightbox-close'),
  cropModal: $('crop-modal'), cropCanvas: $('crop-canvas'), cropZoomSlider: $('crop-zoom-slider'),
  cropZoomVal: $('crop-zoom-val'), cropCloseBtn: $('crop-close-btn'), cropCancelBtn: $('crop-cancel-btn'),
  cropResetBtn: $('crop-reset-btn'), cropApplyBtn: $('crop-apply-btn'),
  inviteModal: $('invite-modal'), closeInviteModal: $('close-invite-modal'),
  inviteExpirySelect: $('invite-expiry-select'), btnCreateInvite: $('btn-create-invite'), inviteList: $('invite-list'),
  confirmModal: $('confirm-modal'), confirmTitle: $('confirm-title'), confirmMessage: $('confirm-message'),
  confirmCloseBtn: $('confirm-close-btn'), confirmCancelBtn: $('confirm-cancel-btn'), confirmOkBtn: $('confirm-ok-btn'),
  onlineTitle: $('online-count-title'), onlineList: $('online-members-list'),
  groupModal: $('group-modal'), closeGroupModal: $('close-group-modal'),
  newGrpIconPrev: $('new-group-icon-preview'), newGrpIconIn: $('new-group-icon-input'),
  newGrpNameIn: $('new-group-name-input'), btnCreateGrp: $('btn-create-group-submit'),
  joinGrpLinkIn: $('join-group-link-input'), btnJoinGrp: $('btn-join-group-submit'),
  modal: $('settings-modal'), closeSet: $('close-settings-btn'), doneSet: $('done-settings-btn'), resetSet: $('reset-settings-btn'),
  setInDev: $('set-input-device'), setOutDev: $('set-output-device'), setInVol: $('set-input-vol'), valInVol: $('val-input-vol'),
  setOutVol: $('set-output-vol'), valOutVol: $('val-output-vol'), btnMicTest: $('btn-mic-test'),
  meterFill: $('mic-meter-fill'), meterThr: $('mic-meter-threshold'), meterStat: $('mic-meter-status'), meterDb: $('mic-meter-db'),
  setNsMode: $('set-ns-mode'), setInMode: $('set-input-mode'), vadOpts: $('vad-options'), setVadAuto: $('set-vad-auto'),
  vadManWrap: $('vad-manual-wrap'), setVadThr: $('set-vad-threshold'), valVadThr: $('val-vad-threshold'),
  pttOpts: $('ptt-options'), btnRecPtt: $('btn-record-ptt'), setPttRel: $('set-ptt-release'), valPttRel: $('val-ptt-release'),
  setEcho: $('set-echo'), setAgc: $('set-agc'), setSfx: $('set-sfx'), setSfxVol: $('set-sfx-vol'),
  valSfxVol: $('val-sfx-vol'), sfxVolWrap: $('sfx-vol-wrap'), setBitrate: $('set-bitrate'),
  setVidDev: $('set-video-device'), setVidQ: $('set-video-quality'), setScreenQ: $('set-screen-quality'),
  vidPrev: $('settings-video-preview'), vidPh: $('settings-video-placeholder'), btnVidPrev: $('btn-video-preview'),
  setNotifyMode: $('set-notify-mode'),
  setChatSounds: $('set-chat-sounds'), setJoinMuted: $('set-join-muted'),
  rowGameActivity: $('row-game-activity'), setGameActivity: $('set-game-activity'),
  rowCloseToTray: $('row-close-to-tray'), setCloseToTray: $('set-close-to-tray'),
  settingsUserIdLabel: $('settings-userid-label'), btnLogout: $('btn-logout'),
  tabBtnRes: $('tab-btn-resources'), resTotalRam: $('res-total-ram'), resTotalCpu: $('res-total-cpu'),
  resCoresSub: $('res-cores-sub'), resProcCount: $('res-proc-count'), resProcList: $('res-proc-list'),
  modAvPrev: $('modal-avatar-preview'), modAvIn: $('modal-avatar-input'), modAvPick: $('modal-avatar-pick-btn'),
  modAvClr: $('modal-avatar-clear-btn'), modNick: $('modal-nick-input'),
};

function showScreen(which, title = '', sub = '') {
  state.currentScreen = which;
  els.reconnectingView.classList.toggle('hidden', which !== 'reconnecting');
  els.lobbyView.classList.toggle('hidden', which !== 'lobby');
  els.noServersView.classList.toggle('hidden', which !== 'no-servers');
  els.serverView.classList.toggle('hidden', which !== 'server');
  if (which === 'reconnecting') {
    if (title) els.reconnectTitle.textContent = title;
    if (sub) els.reconnectSub.textContent = sub;
  }
  if (which === 'no-servers') {
    els.hubUserLabel.textContent = `${profile.name || 'Kullanıcı'} (${state.session?.userId || ''})`;
    if (sub) els.noServersSub.textContent = sub;
  }
}

function openConfirmModal({ title = 'Onay Gerekli', message = '', confirmText = 'Onayla' }) {
  if (confirmResolver) { confirmResolver(false); confirmResolver = null; }
  els.confirmTitle.textContent = title;
  els.confirmMessage.textContent = message;
  els.confirmOkBtn.textContent = confirmText;
  els.confirmModal.classList.remove('hidden');
  return new Promise((resolve) => { confirmResolver = resolve; });
}

function closeConfirmModal(answer = false) {
  els.confirmModal.classList.add('hidden');
  if (confirmResolver) {
    const r = confirmResolver;
    confirmResolver = null;
    r(Boolean(answer));
  }
}

function showToast(msg, variant = '', onClick = null) {
  const el = document.createElement('div');
  el.className = `toast ${variant}${onClick ? ' clickable' : ''}`;
  el.textContent = msg;
  if (onClick) {
    el.addEventListener('click', () => {
      onClick();
      el.remove();
    });
  }
  els.toast.appendChild(el);
  setTimeout(() => {
    el.classList.add('toast-leaving');
    setTimeout(() => el.remove(), 220);
  }, onClick ? 5000 : 2500);
}

const getActiveBase = () => SERVER_URL;
const toWsUrl = (httpBase) => {
  const u = new URL(httpBase);
  return `${u.protocol === 'https:' ? 'wss:' : 'ws:'}//${u.host}/ws`;
};

function renderAvatar(el, name, avatar) {
  el.innerHTML = '';
  if (avatar) {
    const img = document.createElement('img');
    img.decoding = 'async';
    img.src = avatar;
    el.appendChild(img);
    el.style.background = 'transparent';
  } else {
    el.style.background = stringToGradient(name || 'ÇakmaDC');
    const s = document.createElement('span');
    s.className = 'avatar-initials';
    s.textContent = getInitials(name || '?');
    el.appendChild(s);
  }
}

function syncProfileUI(broadcast = true) {
  const n = profile.name || 'Misafir';
  if (document.activeElement !== els.lobbyNick) els.lobbyNick.value = profile.name || '';
  if (document.activeElement !== els.modNick) els.modNick.value = profile.name || '';
  els.sbNick.textContent = n;
  renderAvatar(els.lobbyAvPrev, n, profile.avatar);
  renderAvatar(els.modAvPrev, n, profile.avatar);
  renderAvatar(els.sbAv, n, profile.avatar);
  els.lobbyAvClr.classList.toggle('hidden', !profile.avatar);
  els.modAvClr.classList.toggle('hidden', !profile.avatar);
  if (state.session) {
    els.settingsUserIdLabel.textContent = isTauri
      ? `Kimlik: ${state.session.userId} • Windows DPAPI şifreli`
      : `Kimlik: ${state.session.userId}`;
    els.hubUserLabel.textContent = `${n} (${state.session.userId})`;
  } else {
    els.settingsUserIdLabel.textContent = 'Aktif oturum yok.';
  }
  if (state.connectedServer) {
    const me = state.members.get(state.selfId);
    if (me) { me.name = n; me.avatar = profile.avatar || ''; }
    const regMe = state.registeredMembers.get(state.selfId);
    if (regMe) { regMe.name = n; regMe.avatar = profile.avatar || ''; }
    const vpMe = state.voicePeers.get(state.selfId);
    if (vpMe) { vpMe.name = n; vpMe.avatar = profile.avatar || ''; }
    if (broadcast) sendSelfState();
    renderMembers();
  } else if (broadcast && ws && ws.readyState === WebSocket.OPEN) {
    sendSelfState();
  }
}

async function handleAvatarUpload(file) {
  if (!file) return;
  try {
    const cropped = await openImageCropper(file);
    if (!cropped) return;
    profile.avatar = cropped;
    saveJson(STORAGE_PROFILE, profile);
    syncProfileUI();
    showToast('Profil fotoğrafı güncellendi', 'success');
  } catch {
    showToast('Fotoğraf yüklenemedi', 'error');
  }
}

function updateControlsUI() {
  const micOff = state.muted || state.deafened;
  els.btnMute.innerHTML = micOff ? ICONS.micOff : ICONS.micOn;
  els.btnMute.classList.toggle('active-off', micOff);
  els.btnDeafen.innerHTML = state.deafened ? ICONS.deafOn : ICONS.deafOff;
  els.btnDeafen.classList.toggle('active-off', state.deafened);
  els.btnSettings.innerHTML = ICONS.gear;
  els.btnLeaveVoice.innerHTML = ICONS.leave;

  els.btnCam.innerHTML = `${ICONS.cam} <span>${state.camOn ? 'Kamera Açık' : 'Kamera'}</span>`;
  els.btnCam.classList.toggle('active-on', state.camOn);
  els.btnScreen.innerHTML = `${ICONS.screen} <span>${state.screenOn ? 'Yayını Durdur' : 'Ekran Paylaş'}</span>`;
  els.btnScreen.classList.toggle('active-on', state.screenOn);
  if (els.btnScreenAudio) {
    els.btnScreenAudio.classList.toggle('hidden', !state.screenOn);
    els.btnScreenAudio.classList.toggle('active-on', state.screenOn && state.shareSystemAudio);
    els.btnScreenAudio.textContent = state.shareSystemAudio ? '🔊 Sistem Sesi: Açık' : '🔇 Sistem Sesi: Kapalı';
  }
  if (els.screenAudioSrc) {
    els.screenAudioSrc.classList.toggle('hidden', !(isTauri && state.screenOn && state.shareSystemAudio));
  }

  const isConnecting = voiceConn.status === 'connecting';
  const isDisconnecting = voiceConn.status === 'disconnecting';
  const inVoice = Boolean(voiceConn.status === 'connected' && state.activeChannelId && state.voiceServerId);
  els.voiceBar.classList.toggle('hidden', !inVoice && !isConnecting);
  els.activeVoicePill.classList.toggle('hidden', !inVoice);
  els.btnLeaveVoice.disabled = isDisconnecting;

  const voiceStrongEl = els.voiceBar.querySelector('.voice-status-top strong');
  if (voiceStrongEl) {
    voiceStrongEl.textContent = isConnecting ? 'Bağlanıyor...' : isDisconnecting ? 'Ayrılıyor...' : 'Ses Bağlı';
  }

  if (isConnecting) {
    const ch = voiceConn.targetServerId === state.groupId ? state.channels.find((c) => c.id === voiceConn.targetChannelId) : null;
    els.voiceChSub.textContent = (ch ? ch.name : voiceConn.targetChannelId) || 'Ses Kanalı';
    els.voiceChSub.classList.remove('clickable');
    els.sbSub.textContent = 'Bağlanıyor...';
  } else if (inVoice) {
    const sameServer = state.voiceServerId === state.groupId;
    const ch = sameServer ? state.channels.find((c) => c.id === state.activeChannelId) : null;
    const chName = (ch ? ch.name : state.voiceChannelName) || state.activeChannelId;
    const srvObj = state.servers.find((s) => s.id === state.voiceServerId);
    const srvName = (srvObj ? srvObj.name : state.voiceServerName) || '';
    if (sameServer || !srvName) {
      els.voiceChSub.textContent = chName;
      els.voiceChSub.classList.remove('clickable');
      els.voiceChSub.title = chName;
      els.activeVoicePill.textContent = `🔊 ${chName}`;
    } else {
      els.voiceChSub.textContent = `${chName} • ${srvName}`;
      els.voiceChSub.classList.add('clickable');
      els.voiceChSub.title = `"${srvName}" sunucusuna dönmek için tıkla`;
      els.activeVoicePill.textContent = `🔊 ${srvName} / ${chName}`;
    }
    els.sbSub.textContent = chName;
  } else {
    els.voiceChSub.classList.remove('clickable');
    els.voiceChSub.title = '';
    els.sbSub.textContent = 'Çevrimiçi';
  }

  const isPtt = audioEngine.settings.inputMode === 'ptt';
  els.pttBanner.classList.toggle('hidden', !inVoice || !isPtt || micOff);
  els.pttKey.textContent = audioEngine.settings.pttKeyLabel || audioEngine.settings.pttKey;
}

function updatePingUI() {
  const rtts = [];
  if (state.activeChannelId && state.voiceServerId) {
    for (const m of state.voicePeers.values()) {
      if (m.id !== state.selfId && m.channelId === state.activeChannelId && m.stats?.rttMs != null && !m.usingRelay) {
        rtts.push(m.stats.rttMs);
      }
    }
  }
  const hasP2P = rtts.length > 0;
  const ms = hasP2P ? Math.round(rtts.reduce((a, b) => a + b, 0) / rtts.length) : state.serverPingMs;
  els.pingPill.classList.remove('good', 'mid', 'bad');
  if (ms == null) {
    els.pingTxt.textContent = '-- ms';
    els.voicePing.textContent = '-- ms';
    els.pingPill.classList.add('good');
    return;
  }
  const inVoiceWithOthers = Boolean(
    state.activeChannelId &&
    state.voiceServerId &&
    Array.from(state.voicePeers.values()).some((m) => m.id !== state.selfId && m.channelId === state.activeChannelId)
  );
  const txt = hasP2P ? `${ms} ms P2P` : (inVoiceWithOthers ? `${ms} ms Relay` : `${ms} ms`);
  els.pingTxt.textContent = txt;
  els.voicePing.textContent = txt;
  els.pingPill.classList.add(ms <= 90 ? 'good' : ms <= 165 ? 'mid' : 'bad');
}

// ===================== AŞAMA 1: OKUNMAMIŞ ROZETİ, BİLDİRİM & YAZIYOR =====================
function getServerUnreadSummary(serverId) {
  let count = 0;
  let mentions = 0;
  const prefix = `${serverId}:`;
  for (const [k, v] of state.unreadByChannel.entries()) {
    if (k.startsWith(prefix)) {
      count += v.count || 0;
      mentions += v.mentions || 0;
    }
  }
  return { count, mentions };
}

function clearChannelUnread(serverId, channelId) {
  if (!serverId || !channelId) return;
  const key = `${serverId}:${channelId}`;
  if (state.unreadByChannel.delete(key)) {
    renderGroupRail();
    renderTextChannels();
  }
}

function saveMutedServers() {
  saveJson('cakmadc_muted_servers_v1', Array.from(state.mutedServers));
}

function renderTypingBar() {
  if (!els.chatTypingBar) return;
  const activeNames = [];
  for (const entry of state.typingUsers.values()) {
    if (entry.serverId === state.groupId && entry.channelId === state.activeTextChannelId) {
      activeNames.push(entry.name);
    }
  }
  if (activeNames.length === 0) {
    els.chatTypingBar.classList.add('hidden');
    els.chatTypingBar.innerHTML = '';
    return;
  }
  let text;
  if (activeNames.length === 1) text = `${activeNames[0]} yazıyor...`;
  else if (activeNames.length === 2) text = `${activeNames[0]} ve ${activeNames[1]} yazıyor...`;
  else text = `${activeNames.length} kişi yazıyor...`;
  els.chatTypingBar.innerHTML = `<span class="typing-dots"><i></i><i></i><i></i></span><span>${escapeHtml(text)}</span>`;
  els.chatTypingBar.classList.remove('hidden');
}

function handleRemoteTyping(msg) {
  if (!msg.serverId || !msg.channelId || !msg.userId || msg.userId === state.selfId) return;
  const key = `${msg.serverId}:${msg.channelId}:${msg.userId}`;
  const prev = state.typingUsers.get(key);
  if (prev?.timer) clearTimeout(prev.timer);
  if (!msg.active) {
    state.typingUsers.delete(key);
    renderTypingBar();
    return;
  }
  const timer = setTimeout(() => {
    state.typingUsers.delete(key);
    renderTypingBar();
  }, 4500);
  state.typingUsers.set(key, {
    serverId: msg.serverId,
    channelId: msg.channelId,
    name: msg.name || 'Biri',
    timer,
  });
  renderTypingBar();
}

let lastTypingSentAt = 0;
let localTypingStopTimer = null;
function emitTypingSignal(active) {
  if (!state.connectedServer || !state.groupId || !state.activeTextChannelId) return;
  if (active) {
    const now = Date.now();
    if (now - lastTypingSentAt >= 2400) {
      lastTypingSentAt = now;
      wsSend({ type: 'typing', channelId: state.activeTextChannelId, active: true });
    }
    clearTimeout(localTypingStopTimer);
    localTypingStopTimer = setTimeout(() => {
      lastTypingSentAt = 0;
      wsSend({ type: 'typing', channelId: state.activeTextChannelId, active: false });
    }, 3200);
  } else {
    clearTimeout(localTypingStopTimer);
    localTypingStopTimer = null;
    if (lastTypingSentAt > 0) {
      lastTypingSentAt = 0;
      wsSend({ type: 'typing', channelId: state.activeTextChannelId, active: false });
    }
  }
}

function jumpToServerChannel(serverId, channelId) {
  if (!serverId) return;
  if (serverId === state.groupId) {
    if (channelId && channelId !== state.activeTextChannelId) {
      wsSend({ type: 'open-text-channel', channelId });
    }
    clearChannelUnread(serverId, channelId || state.activeTextChannelId);
  } else {
    wsSend({ type: 'open-server', serverId, textChannelId: channelId || 'genel' });
  }
}

let notifPermAsked = false;
function maybeRequestWebNotifPermission() {
  if (notifPermAsked || typeof Notification === 'undefined') return;
  if (Notification.permission === 'default') {
    notifPermAsked = true;
    try { Notification.requestPermission().catch(() => {}); } catch {}
  }
}

function extractMentionsFromPlaintext(text) {
  const raw = String(text || '');
  if (!raw.includes('@')) return { mentionUserIds: [], mentionEveryone: false };
  const lower = raw.toLocaleLowerCase('tr-TR');
  const mentionEveryone = /(?:^|\s)@(?:herkes|everyone)(?=$|[\s.,!?:;'"()\]])/i.test(lower);
  const ids = new Set();
  const checkMember = (m) => {
    if (!m?.id || m.id === state.selfId) return;
    const nm = String(m.name || '').trim().toLocaleLowerCase('tr-TR');
    if (!nm) return;
    const esc = nm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`(?:^|\\s)@${esc}(?=$|[\\s.,!?:;'"()\\]])`, 'i').test(lower)) {
      ids.add(m.id);
    }
  };
  for (const m of state.members.values()) checkMember(m);
  for (const m of state.registeredMembers.values()) checkMember(m);
  return { mentionUserIds: Array.from(ids), mentionEveryone };
}

function updateE2eeBadgeUI(initialized = false) {
  if (!els.e2eeBadge) return;
  if (!e2ee.supported || !state.groupId) {
    els.e2eeBadge.classList.add('hidden');
    return;
  }
  if (e2ee.hasServerKey(state.groupId)) {
    els.e2eeBadge.classList.remove('hidden', 'pending');
    els.e2eeBadge.textContent = '🔒 E2EE';
    els.e2eeBadge.title = 'Uçtan Uca Şifreli (AES-256-GCM) — Mesajlar cihazda şifrelenir, sunucu okuyamaz.';
  } else if (initialized) {
    els.e2eeBadge.classList.remove('hidden');
    els.e2eeBadge.classList.add('pending');
    els.e2eeBadge.textContent = '⏳ E2EE';
    els.e2eeBadge.title = 'Sunucu şifreleme anahtarı diğer çevrimiçi üyeden bekleniyor...';
  } else {
    els.e2eeBadge.classList.add('hidden');
  }
}

async function decryptMessageInPlace(serverId, msg) {
  if (!msg || !serverId) return msg;
  const rawMain = msg._rawText !== undefined ? msg._rawText : msg.text;
  if (typeof rawMain === 'string' && e2ee.isEncryptedText(rawMain)) {
    msg._rawText = rawMain;
    const dec = await e2ee.decryptText(serverId, rawMain);
    msg.text = dec.text;
    msg._e2ee = true;
    msg._e2eeLocked = !dec.ok;
  }
  if (msg.replyTo && typeof msg.replyTo.text === 'string') {
    const rawRep = msg.replyTo._rawText !== undefined ? msg.replyTo._rawText : msg.replyTo.text;
    if (e2ee.isEncryptedText(rawRep)) {
      msg.replyTo._rawText = rawRep;
      const decR = await e2ee.decryptText(serverId, rawRep);
      msg.replyTo.text = decR.text;
    }
  }
  return msg;
}

async function decryptMessageList(serverId, list) {
  if (!Array.isArray(list) || !serverId) return;
  await Promise.all(list.map((m) => decryptMessageInPlace(serverId, m)));
}

let e2eeRegisteredForUserId = null;
async function ensureE2eeIdentityRegistered() {
  if (!e2ee.supported || !state.selfId) return '';
  const pub = await e2ee.initIdentity(state.selfId);
  const bk = loadPcBackup();
  if (bk?.e2eeRoomKeys) await e2ee.importServerKeysDump(bk.e2eeRoomKeys);
  if (pub && e2eeRegisteredForUserId !== state.selfId && ws && ws.readyState === WebSocket.OPEN) {
    e2eeRegisteredForUserId = state.selfId;
    wsSend({ type: 'e2ee-register-key', pubKey: pub });
  }
  return pub;
}

async function publishE2eeEnvelopesForMembers(serverId, memberPubKeys = []) {
  if (!e2ee.supported || !serverId || !e2ee.hasServerKey(serverId)) return;
  const envelopes = [];
  const targets = new Map();
  if (state.selfId && e2ee.publicKeyJwkStr) targets.set(state.selfId, e2ee.publicKeyJwkStr);
  for (const item of memberPubKeys || []) {
    if (item?.userId && item?.pubKey) targets.set(item.userId, item.pubKey);
  }
  for (const [uid, pubKey] of targets.entries()) {
    const env = await e2ee.wrapServerKeyForPeer(serverId, pubKey);
    if (env) envelopes.push({ targetUserId: uid, ...env });
  }
  if (envelopes.length > 0) {
    wsSend({ type: 'e2ee-publish-envelopes', serverId, envelopes });
  }
}

async function syncServerE2ee(serverId, info) {
  if (!e2ee.supported || !serverId) return;
  const pub = await ensureE2eeIdentityRegistered();
  const envelopes = Array.isArray(info?.myEnvelopes) ? info.myEnvelopes : [];
  for (const env of envelopes) {
    await e2ee.unwrapServerKeyFromEnvelope(serverId, env);
  }
  if (!e2ee.hasServerKey(serverId)) {
    if (!info?.initialized) {
      await e2ee.createServerKey(serverId, 1);
      schedulePcBackupSave();
    } else if (pub) {
      wsSend({ type: 'e2ee-request-key', serverId, pubKey: pub });
    }
  }
  if (e2ee.hasServerKey(serverId)) {
    await publishE2eeEnvelopesForMembers(serverId, info?.memberPubKeys || []);
  }
  updateE2eeBadgeUI(Boolean(info?.initialized));
}

async function handleIncomingE2eeEnvelope(serverId, envelope) {
  if (!e2ee.supported || !serverId || !envelope) return;
  await ensureE2eeIdentityRegistered();
  const ok = await e2ee.unwrapServerKeyFromEnvelope(serverId, envelope);
  if (ok) {
    schedulePcBackupSave();
    if (serverId === state.groupId) {
      updateE2eeBadgeUI(true);
      const prevScrollTop = els.chatMsgs.scrollTop;
      const wasNearBottom = els.chatMsgs.scrollHeight - els.chatMsgs.scrollTop - els.chatMsgs.clientHeight < 140;
      await decryptMessageList(serverId, state.chatMessages);
      await decryptMessageList(serverId, state.pinnedMessages);
      renderChatHistory(true);
      if (wasNearBottom) {
        scrollChatToBottom();
      } else {
        els.chatMsgs.scrollTop = prevScrollTop;
        requestAnimationFrame(() => { els.chatMsgs.scrollTop = prevScrollTop; });
      }
      renderPinsUI();
    }
  }
}

async function handleE2eeKeyRequest(serverId, requesterId, requesterPubKey) {
  if (!e2ee.supported || !serverId || !requesterId || !requesterPubKey) return;
  await ensureE2eeIdentityRegistered();
  if (!e2ee.hasServerKey(serverId)) return;
  const env = await e2ee.wrapServerKeyForPeer(serverId, requesterPubKey);
  if (env) {
    wsSend({ type: 'e2ee-publish-envelopes', serverId, envelopes: [{ targetUserId: requesterId, ...env }] });
  }
}

function triggerDesktopNotification({ title, body, serverId, channelId }) {
  if (isTauri) {
    tauriInvoke('flash_taskbar').catch(() => {});
  }
  if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
    try {
      const n = new Notification(title, { body, silent: true });
      n.onclick = () => {
        if (isTauri) tauriInvoke('bring_window_to_front').catch(() => {});
        else window.focus();
        jumpToServerChannel(serverId, channelId);
        try { n.close(); } catch {}
      };
      return;
    } catch {}
  }
  if (isTauri) {
    tauriInvoke('show_native_notification', { title, body }).catch(() => {});
  }
}

async function handleUnreadPing(msg) {
  if (!msg || !msg.serverId || !msg.channelId || msg.from === state.selfId) return;
  const muted = state.mutedServers.has(msg.serverId);
  const isViewingHere =
    state.windowFocused &&
    !state.appHidden &&
    !document.hidden &&
    msg.serverId === state.groupId &&
    msg.channelId === state.activeTextChannelId;

  if (!isViewingHere) {
    const key = `${msg.serverId}:${msg.channelId}`;
    const prev = state.unreadByChannel.get(key) || { count: 0, mentions: 0 };
    prev.count += 1;
    if (msg.isMention) prev.mentions += 1;
    state.unreadByChannel.set(key, prev);
    renderGroupRail();
    if (msg.serverId === state.groupId) renderTextChannels();
  }

  if (muted) return;
  const notifyMode = audioEngine.settings.desktopNotifyMode || 'mentions';
  const shouldDesktopNotify = !isViewingHere && (notifyMode === 'all' || (notifyMode === 'mentions' && Boolean(msg.isMention)));

  if (msg.isMention && !isViewingHere) {
    audioEngine.playSound('mention');
  } else if (!isViewingHere && audioEngine.settings.chatSounds) {
    audioEngine.playSound('chat');
  }

  if (shouldDesktopNotify) {
    let bodyText = msg.text || '';
    if (msg.isEncrypted || e2ee.isEncryptedText(bodyText)) {
      if (bodyText && e2ee.hasServerKey(msg.serverId)) {
        const dec = await e2ee.decryptText(msg.serverId, bodyText);
        bodyText = dec.ok ? dec.text.slice(0, 180) : '🔒 Şifreli mesaj — görmek için tıkla';
      } else {
        bodyText = '🔒 Şifreli mesaj — görmek için tıkla';
      }
    }
    const title = msg.isMention
      ? `${msg.authorName} seni etiketledi (${msg.serverName} #${msg.channelName})`
      : `${msg.authorName} • ${msg.serverName} #${msg.channelName}`;
    const body = bodyText || (msg.hasAttachment ? 'Dosya gönderdi' : 'Yeni mesaj');
    triggerDesktopNotification({ title, body, serverId: msg.serverId, channelId: msg.channelId });
  }
}

function closeMentionPicker() {
  state.mentionStartPos = -1;
  state.mentionItems = [];
  state.mentionActiveIdx = 0;
  if (els.mentionPicker) {
    els.mentionPicker.classList.add('hidden');
    els.mentionPicker.innerHTML = '';
  }
}

function insertMentionOption(opt) {
  if (!opt || state.mentionStartPos < 0) return;
  const val = els.chatIn.value;
  const caret = els.chatIn.selectionStart ?? val.length;
  const before = val.slice(0, state.mentionStartPos);
  const after = val.slice(caret);
  const inserted = `@${opt.insertName} `;
  els.chatIn.value = before + inserted + after;
  const nextPos = before.length + inserted.length;
  els.chatIn.setSelectionRange(nextPos, nextPos);
  els.chatIn.focus();
  closeMentionPicker();
}

function renderMentionPicker() {
  if (!els.mentionPicker) return;
  if (!state.mentionItems.length) {
    closeMentionPicker();
    return;
  }
  const frag = document.createDocumentFragment();
  state.mentionItems.forEach((opt, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `mention-opt${idx === state.mentionActiveIdx ? ' active' : ''}`;
    btn.innerHTML = `
      <span class="mention-opt-left">
        <strong>@${escapeHtml(opt.insertName)}</strong>
      </span>
      <span class="mention-opt-sub">${escapeHtml(opt.sub || '')}</span>`;
    btn.addEventListener('mousedown', (e) => {
      e.preventDefault();
      insertMentionOption(opt);
    });
    frag.appendChild(btn);
  });
  els.mentionPicker.replaceChildren(frag);
  els.mentionPicker.classList.remove('hidden');
}

function updateMentionPickerFromInput() {
  if (!els.mentionPicker || !els.chatIn) return;
  const val = els.chatIn.value;
  const caret = els.chatIn.selectionStart ?? val.length;
  const beforeCaret = val.slice(0, caret);
  const m = beforeCaret.match(/(^|\s)@([^\s@]{0,24})$/);
  if (!m) {
    if (state.mentionStartPos !== -1) closeMentionPicker();
    return;
  }
  const query = m[2].toLocaleLowerCase('tr-TR');
  state.mentionStartPos = caret - m[2].length - 1;

  const memberCandidates = [];
  const seenNames = new Set();
  const pushMem = (id, name, online) => {
    const nm = String(name || '').trim();
    if (!nm) return;
    const norm = nm.toLocaleLowerCase('tr-TR');
    if (seenNames.has(norm)) return;
    seenNames.add(norm);
    const isSelf = Boolean(state.selfId && id === state.selfId);
    memberCandidates.push({
      insertName: nm,
      norm,
      online: Boolean(online || isSelf),
      isSelf,
      sub: isSelf ? 'Sen' : (online ? 'Çevrimiçi' : 'Çevrimdışı'),
    });
  };
  for (const mem of state.members.values()) pushMem(mem.id, mem.name, true);
  for (const rm of state.registeredMembers.values()) pushMem(rm.id, rm.name, Boolean(rm.online));
  if (state.selfId && profile?.name) pushMem(state.selfId, profile.name, true);

  const matchedMembers = memberCandidates
    .filter((item) => !query || item.norm.includes(query))
    .sort((a, b) => {
      if (query) {
        const aPre = a.norm.startsWith(query) ? 1 : 0;
        const bPre = b.norm.startsWith(query) ? 1 : 0;
        if (aPre !== bPre) return bPre - aPre;
      }
      if (a.online !== b.online) return a.online ? -1 : 1;
      return a.insertName.localeCompare(b.insertName, 'tr');
    });

  const candidates = [];
  for (const item of matchedMembers) {
    candidates.push({ insertName: item.insertName, sub: item.sub });
    if (candidates.length >= 7) break;
  }
  if (!query || 'herkes'.includes(query) || 'everyone'.includes(query)) {
    candidates.push({ insertName: 'herkes', sub: 'Sunucudaki herkesi etiketle' });
  }
  state.mentionItems = candidates.slice(0, 8);
  state.mentionActiveIdx = Math.min(state.mentionActiveIdx, Math.max(0, state.mentionItems.length - 1));
  renderMentionPicker();
}

const RAIL_VOICE_SVG = `<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" fill="currentColor"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>`;

function appendRailVoiceBadge(wrap, serverId) {
  const vc = state.serverVoiceCounts.get(serverId) || 0;
  if (vc <= 0) return;
  const vb = document.createElement('span');
  vb.className = 'rail-voice-badge';
  vb.title = `Ses kanalında ${vc} kişi var`;
  vb.innerHTML = RAIL_VOICE_SVG;
  wrap.appendChild(vb);
}

// ===================== FAR-LEFT CIRCULAR SERVER & DM RAIL =====================
function renderGroupRail() {
  els.groupRailList.innerHTML = '';
  if (els.dmRailList) els.dmRailList.innerHTML = '';

  const dms = state.servers.filter((s) => s.isDm);
  const regularServers = state.servers.filter((s) => !s.isDm);

  if (els.dmRailList && els.dmRailSep) {
    els.dmRailList.classList.toggle('hidden', dms.length === 0);
    els.dmRailSep.classList.toggle('hidden', dms.length === 0);
    for (const dm of dms) {
      const isMutedSrv = state.mutedServers.has(dm.id);
      const unread = getServerUnreadSummary(dm.id);
      const wrap = document.createElement('div');
      wrap.className = `rail-item-wrap${dm.id === state.groupId ? ' active' : ''}${!isMutedSrv && unread.count > 0 ? ' has-unread' : ''}${isMutedSrv ? ' is-muted' : ''}`;
      wrap.dataset.serverId = dm.id;
      const pill = document.createElement('span');
      pill.className = 'rail-pill';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'rail-item dm-item';
      btn.title = `Özel Sohbet: ${dm.name} • Sağ tık: seçenekler`;
      if (dm.icon) {
        const img = document.createElement('img');
        img.src = dm.icon;
        img.alt = dm.name;
        img.draggable = false;
        btn.appendChild(img);
      } else {
        btn.style.background = stringToGradient(dm.name);
        btn.textContent = getInitials(dm.name);
      }
      btn.addEventListener('click', () => {
        if (dm.id !== state.groupId) switchToServer(dm.id);
      });
      btn.addEventListener('contextmenu', (e) => openGroupContextMenu(e, dm, btn));
      wrap.append(pill, btn);
      if (isMutedSrv) {
        const md = document.createElement('span');
        md.className = 'rail-muted-dot';
        md.textContent = '×';
        wrap.appendChild(md);
      } else if (unread.count > 0) {
        const badge = document.createElement('span');
        badge.className = 'rail-badge';
        badge.textContent = unread.count > 99 ? '99+' : String(unread.count);
        wrap.appendChild(badge);
      }
      appendRailVoiceBadge(wrap, dm.id);
      els.dmRailList.appendChild(wrap);
    }
  }

  for (const srv of regularServers) {
    const isMutedSrv = state.mutedServers.has(srv.id);
    const unread = getServerUnreadSummary(srv.id);
    const wrap = document.createElement('div');
    wrap.className = `rail-item-wrap${srv.id === state.groupId ? ' active' : ''}${!isMutedSrv && unread.count > 0 ? ' has-unread' : ''}${isMutedSrv ? ' is-muted' : ''}`;
    wrap.dataset.serverId = srv.id;

    const pill = document.createElement('span');
    pill.className = 'rail-pill';

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'rail-item';
    btn.title = `${srv.name}${srv.isOwner ? ' (Kurucu)' : ''} • Sürükle: sırala • Sağ tık: seçenekler`;
    if (srv.icon) {
      const img = document.createElement('img');
      img.src = srv.icon;
      img.alt = srv.name;
      img.draggable = false;
      btn.appendChild(img);
    } else {
      btn.style.background = stringToGradient(srv.name);
      btn.textContent = getInitials(srv.name);
    }

    btn.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || state.servers.length < 2) return;
      const fromIndex = state.servers.findIndex((s) => s.id === srv.id);
      if (fromIndex === -1) return;

      const startX = e.clientX;
      const startY = e.clientY;
      let dragging = false;
      let ghost = null;
      let targetIndex = fromIndex;
      let railCenterX = 33;

      const clearIndicators = () => {
        els.groupRailList.querySelectorAll('.rail-drop-before, .rail-drop-after').forEach((el) => {
          el.classList.remove('rail-drop-before', 'rail-drop-after');
        });
      };

      const updateDropTarget = (clientY) => {
        const wraps = Array.from(els.groupRailList.querySelectorAll('.rail-item-wrap'));
        clearIndicators();
        if (wraps.length === 0) return;

        let insertAt = wraps.length;
        for (let i = 0; i < wraps.length; i++) {
          const rect = wraps[i].getBoundingClientRect();
          const midY = rect.top + rect.height / 2;
          if (clientY < midY) {
            insertAt = i;
            break;
          }
        }
        targetIndex = insertAt > fromIndex ? insertAt - 1 : insertAt;

        // Avoid drawing indicator directly adjacent to the dragged item's own slot
        if (insertAt === fromIndex || insertAt === fromIndex + 1) return;
        if (insertAt < wraps.length) {
          wraps[insertAt].classList.add('rail-drop-before');
        } else {
          wraps[wraps.length - 1].classList.add('rail-drop-after');
        }
      };

      const onMove = (ev) => {
        if (!dragging) {
          if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 6) return;
          dragging = true;
          closeAllContextMenus();
          const btnRect = btn.getBoundingClientRect();
          railCenterX = btnRect.left + btnRect.width / 2;
          wrap.classList.add('rail-dragging');
          els.groupRailList.classList.add('is-reordering');

          ghost = document.createElement('div');
          ghost.className = 'rail-drag-ghost';
          if (srv.icon) {
            const gImg = document.createElement('img');
            gImg.src = srv.icon;
            gImg.alt = '';
            gImg.draggable = false;
            ghost.appendChild(gImg);
          } else {
            ghost.style.background = stringToGradient(srv.name);
            ghost.textContent = getInitials(srv.name);
          }
          ghost.style.left = `${Math.round(railCenterX - 23)}px`;
          ghost.style.top = `${Math.round(ev.clientY - 23)}px`;
          document.body.appendChild(ghost);
        }

        if (ghost) {
          ghost.style.top = `${Math.round(ev.clientY - 23)}px`;
        }
        updateDropTarget(ev.clientY);
      };

      const finish = (commit) => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onCancel);
        clearIndicators();
        wrap.classList.remove('rail-dragging');
        els.groupRailList.classList.remove('is-reordering');
        if (ghost) {
          ghost.remove();
          ghost = null;
        }
        if (dragging) {
          railJustDraggedUntil = performance.now() + 260;
          if (commit && targetIndex !== fromIndex) {
            const next = state.servers.slice();
            const [moved] = next.splice(fromIndex, 1);
            next.splice(targetIndex, 0, moved);
            state.servers = next;
            saveServerOrder(next.map((s) => s.id));
            renderGroupRail();
            audioEngine.playSound('click');
          }
        }
      };

      const onUp = () => finish(true);
      const onCancel = () => finish(false);

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onCancel);
    });

    btn.addEventListener('click', () => {
      if (performance.now() < railJustDraggedUntil) return;
      if (srv.id === state.groupId && state.connectedServer) return;
      switchToServer(srv.id);
    });
    btn.addEventListener('contextmenu', (e) => openGroupContextMenu(e, srv, btn));

    wrap.append(pill, btn);
    if (isMutedSrv) {
      const md = document.createElement('span');
      md.className = 'rail-muted-dot';
      md.textContent = '×';
      md.title = 'Bildirimler sessize alındı';
      wrap.appendChild(md);
    } else if (unread.count > 0) {
      const badge = document.createElement('span');
      badge.className = 'rail-badge';
      badge.textContent = unread.count > 99 ? '99+' : String(unread.count);
      wrap.appendChild(badge);
    }
    appendRailVoiceBadge(wrap, srv.id);
    els.groupRailList.appendChild(wrap);
  }
}

function switchToServer(serverId) {
  if (!serverId) return;
  // IMPORTANT: Do NOT leave voice when switching to another server!
  // Voice stays active until the user clicks another voice channel or explicitly disconnects.
  state.groupId = serverId;
  els.chatMsgs.innerHTML = '<div class="chat-empty">Sunucu yükleniyor...</div>';
  state.chatKey = null;
  state.chatMessages = [];
  state.seenMsgIds.clear();
  state.oldestSeq = null;
  state.latestSeq = null;
  state.resumeAfterSeq = null;
  state.hasMoreHistory = false;
  state.loadingOlderHistory = false;
  renderGroupRail();
  updateControlsUI();
  if (ws && ws.readyState === WebSocket.OPEN) {
    wsSend({ type: 'open-server', serverId });
  } else {
    openWs();
  }
}

// ===================== CONTEXT MENUS (ANIMATED + HIGHLIGHT) =====================
function clearCtxHighlight() {
  if (state.ctxHighlightEl) {
    state.ctxHighlightEl.classList.remove('ctx-target-active');
    state.ctxHighlightEl = null;
  }
}

function replayCtxAnimation(menuEl) {
  menuEl.style.animation = 'none';
  void menuEl.offsetWidth;
  menuEl.style.animation = '';
}

function openUserContextMenu(e, member, highlightEl = null) {
  if (!member || member.id === state.selfId) return;
  const isOffline = member.online === false;
  const canKick = Boolean(state.isOwner && !member.isOwner && member.id !== state.selfId);
  if (isOffline && !canKick) return;

  e.preventDefault();
  e.stopPropagation();
  closeAllContextMenus();

  state.ctxTargetPeer = member;
  if (highlightEl) {
    state.ctxHighlightEl = highlightEl;
    highlightEl.classList.add('ctx-target-active');
  }

  renderAvatar(els.ctxAv, member.name, member.avatar);
  els.ctxName.textContent = isOffline ? `${member.name} (Çevrimdışı)` : member.name;

  const volWrap = els.ctxMenu.querySelector('.ctx-vol-wrap');
  if (volWrap) volWrap.classList.toggle('hidden', isOffline);

  if (!isOffline) {
    const curVol = savedPeerVolumes[(member.name || '').toLowerCase()] ?? 100;
    els.ctxVolSlider.value = String(curVol);
    els.ctxVolVal.textContent = `${curVol}%`;
    els.ctxMuteBtn.textContent = curVol === 0 ? 'Sesi Aç' : 'Sustur';
  }
  const isLive = !isOffline && Boolean(member.screenOn || member.camOn);
  els.ctxWatchBtn.classList.toggle('hidden', !isLive);
  if (isLive) {
    els.ctxWatchBtn.textContent = state.watchingPeerId === member.id ? 'İzlemeyi Bırak' : '🔴 Yayını İzle';
  }
  els.ctxKickBtn.classList.toggle('hidden', !canKick);

  els.ctxMenu.classList.remove('hidden');
  replayCtxAnimation(els.ctxMenu);
  const x = Math.min(e.clientX, window.innerWidth - 246);
  const y = Math.min(e.clientY, window.innerHeight - 210);
  els.ctxMenu.style.left = `${Math.max(8, x)}px`;
  els.ctxMenu.style.top = `${Math.max(8, y)}px`;
}

function openGroupContextMenu(e, srv, highlightEl = null) {
  e.preventDefault();
  e.stopPropagation();
  closeAllContextMenus();

  state.groupCtxTarget = srv;
  if (highlightEl) {
    state.ctxHighlightEl = highlightEl;
    highlightEl.classList.add('ctx-target-active');
  }

  const isOwn = Boolean(srv.isOwner);
  if (els.gCtxMute) {
    els.gCtxMute.textContent = state.mutedServers.has(srv.id) ? 'Bildirimleri Aç' : 'Bildirimleri Sessize Al';
  }
  els.gCtxIcon.classList.toggle('hidden', !isOwn);
  els.gCtxRemove.classList.remove('hidden');
  els.gCtxRemove.textContent = isOwn ? 'Sunucuyu Sil' : 'Sunucudan Ayrıl';
  els.gCtxMenu.classList.remove('hidden');
  replayCtxAnimation(els.gCtxMenu);
  const x = Math.min(e.clientX, window.innerWidth - 246);
  const y = Math.min(e.clientY, window.innerHeight - 150);
  els.gCtxMenu.style.left = `${Math.max(8, x)}px`;
  els.gCtxMenu.style.top = `${Math.max(8, y)}px`;
}

function closeAllContextMenus() {
  state.ctxTargetPeer = null;
  state.groupCtxTarget = null;
  state.streamCtxTargetPeer = null;
  state.msgCtxTarget = null;
  els.ctxMenu.classList.add('hidden');
  els.gCtxMenu.classList.add('hidden');
  els.sCtxMenu.classList.add('hidden');
  els.mCtxMenu.classList.add('hidden');
  if (els.sCtxMenu.parentElement !== document.body) {
    document.body.appendChild(els.sCtxMenu);
  }
  clearCtxHighlight();
}

function isMessageSaved(messageId) {
  return Boolean(messageId && state.savedMessages.some((s) => s.messageId === messageId));
}

function openMessageContextMenu(e, msg, highlightEl = null) {
  if (!msg || !msg.id) return;
  e.preventDefault();
  e.stopPropagation();
  closeAllContextMenus();
  closeEmojiPicker();
  els.pinnedPopover.classList.add('hidden');

  state.msgCtxTarget = msg;
  if (highlightEl) {
    state.ctxHighlightEl = highlightEl;
    highlightEl.classList.add('ctx-target-active');
  }

  const canDel = canDeleteMessage(msg);
  const canEdit = Boolean(msg.from === state.selfId && !msg.poll && !msg.forwarded && !msg._e2eeLocked);
  if (els.mCtxEdit) els.mCtxEdit.classList.toggle('hidden', !canEdit);
  els.mCtxPinLabel.textContent = msg.pinned ? 'Sabitlemeyi Kaldır' : 'Mesajı Sabitle';
  els.mCtxSaveLabel.textContent = isMessageSaved(msg.id) ? 'Kaydedilenlerden Çıkar' : 'Mesajı Kaydet';
  els.mCtxDelSep.classList.toggle('hidden', !canDel);
  els.mCtxDelete.classList.toggle('hidden', !canDel);

  els.mCtxMenu.style.visibility = 'hidden';
  els.mCtxMenu.classList.remove('hidden');
  const rect = els.mCtxMenu.getBoundingClientRect();
  const menuW = Math.ceil(rect.width) || 232;
  const menuH = Math.ceil(rect.height) || (canDel ? 340 : 290);
  const anchorRect = e.currentTarget?.getBoundingClientRect ? e.currentTarget.getBoundingClientRect() : null;
  const pad = 10;

  let x;
  if (e.type === 'click' && anchorRect) {
    x = anchorRect.right - menuW;
  } else {
    x = e.clientX || (anchorRect ? anchorRect.left : 200);
  }
  x = Math.max(pad, Math.min(x, window.innerWidth - menuW - pad));

  const preferredDownY = (e.type === 'click' && anchorRect)
    ? (anchorRect.bottom + 6)
    : (e.clientY || (anchorRect ? anchorRect.bottom + 6 : 200));
  let y = preferredDownY;
  if (y + menuH > window.innerHeight - pad) {
    y = (e.type === 'click' && anchorRect)
      ? (anchorRect.top - menuH - 6)
      : ((e.clientY || window.innerHeight) - menuH - 4);
  }
  y = Math.max(pad, Math.min(y, window.innerHeight - menuH - pad));

  els.mCtxMenu.style.left = `${Math.round(x)}px`;
  els.mCtxMenu.style.top = `${Math.round(y)}px`;
  els.mCtxMenu.style.visibility = '';
  replayCtxAnimation(els.mCtxMenu);
}

function clearEditingMessage() {
  state.editingMessage = null;
  if (els.chatEditBar) els.chatEditBar.classList.add('hidden');
}

function startEditingMessage(msg) {
  if (!msg || !msg.id || msg.from !== state.selfId || msg.poll || msg.forwarded || msg._e2eeLocked) return;
  clearReplyTarget();
  state.editingMessage = { id: msg.id, origText: msg.text || '' };
  if (els.chatEditBar) els.chatEditBar.classList.remove('hidden');
  els.chatIn.value = msg.text || '';
  els.chatIn.focus();
  els.chatIn.setSelectionRange(els.chatIn.value.length, els.chatIn.value.length);
}

function closeSearchPopover() {
  if (!els.searchPopover) return;
  els.searchPopover.classList.add('hidden');
  if (els.chatSearchResults) els.chatSearchResults.innerHTML = '';
}

function renderSearchResults() {
  if (!els.chatSearchResults || !els.chatSearchIn) return;
  const q = els.chatSearchIn.value.trim().toLocaleLowerCase('tr-TR');
  if (!q) {
    els.chatSearchResults.innerHTML = '<div class="muted-small" style="padding:12px;text-align:center;">Aramak için bir kelime veya isim yaz.</div>';
    return;
  }
  const matches = [];
  for (let i = state.chatMessages.length - 1; i >= 0; i--) {
    const m = state.chatMessages[i];
    if (!m || m._e2eeLocked) continue;
    const hay = `${m.name || ''} ${m.text || ''} ${m.attachment?.name || ''}`.toLocaleLowerCase('tr-TR');
    if (hay.includes(q)) {
      matches.push(m);
      if (matches.length >= 30) break;
    }
  }
  if (matches.length === 0) {
    els.chatSearchResults.innerHTML = '<div class="muted-small" style="padding:12px;text-align:center;">Eşleşen mesaj bulunamadı.</div>';
    return;
  }
  const frag = document.createDocumentFragment();
  for (const m of matches) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'search-result-item';
    const { label: tLabel } = formatMessageTimestamp(m.ts);
    btn.innerHTML = `
      <div class="search-result-meta"><strong>${escapeHtml(m.name || 'Üye')}</strong><span>${escapeHtml(tLabel)}</span></div>
      <div class="search-result-text">${escapeHtml(m.text || (m.attachment ? `📎 ${m.attachment.name}` : ''))}</div>`;
    btn.addEventListener('click', () => {
      closeSearchPopover();
      if (m.id) focusMessageInChat(m.id);
    });
    frag.appendChild(btn);
  }
  els.chatSearchResults.replaceChildren(frag);
}

function openSearchPopover() {
  if (!els.searchPopover) return;
  closeAllContextMenus();
  closeEmojiPicker();
  els.pinnedPopover.classList.add('hidden');
  els.searchPopover.classList.remove('hidden');
  renderSearchResults();
  els.chatSearchIn?.focus();
  els.chatSearchIn?.select();
}

function startReplyingTo(msg) {
  clearEditingMessage();
  if (!msg || !msg.id) return;
  state.replyingTo = {
    id: msg.id,
    name: msg.name || 'Üye',
    text: msg.text || (msg.attachment ? `📎 ${msg.attachment.name || 'Dosya'}` : ''),
  };
  els.chatReplyAuthor.textContent = state.replyingTo.name;
  els.chatReplySnippet.textContent = state.replyingTo.text.slice(0, 120);
  els.chatReplyBar.classList.remove('hidden');
  els.chatIn.focus();
}

function clearReplyTarget() {
  state.replyingTo = null;
  els.chatReplyBar.classList.add('hidden');
}

function copyMessageContent(msg) {
  if (!msg) return;
  const content = (msg.text || '').trim() || (msg.attachment ? resolveAttachmentUrl(msg.attachment.url) || msg.attachment.name || '' : '');
  if (!content) {
    showToast('Kopyalanacak metin bulunamadı', 'error');
    return;
  }
  navigator.clipboard?.writeText(content).then(
    () => showToast('Mesaj kopyalandı', 'success'),
    () => showToast('Panoya kopyalanamadı', 'error')
  );
}

function renderPinsUI() {
  const count = state.pinnedMessages.length;
  els.pinsCountBadge.textContent = String(count);
  els.pinsCountBadge.classList.toggle('hidden', count === 0);
  els.btnOpenPins.classList.toggle('has-pins', count > 0);

  if (count === 0) {
    els.pinnedList.innerHTML = '<div class="pinned-empty">Bu kanalda henüz sabitlenmiş mesaj yok. Bir mesajın üzerindeki ⋮ menüsünden sabitleyebilirsin.</div>';
    return;
  }
  const frag = document.createDocumentFragment();
  for (const m of state.pinnedMessages) {
    const card = document.createElement('div');
    card.className = 'pinned-item-card';
    const top = document.createElement('div');
    top.className = 'pinned-item-top';
    const author = document.createElement('div');
    author.className = 'pinned-item-author';
    const av = document.createElement('div');
    av.className = 'avatar-circle avatar-xs';
    const liveMember = m.from ? (state.members.get(m.from) || state.registeredMembers.get(m.from)) : null;
    renderAvatar(av, m.name, liveMember?.avatar || m.avatar || '');
    const nm = document.createElement('span');
    nm.className = 'pinned-item-name';
    nm.textContent = m.name;
    const dt = document.createElement('span');
    dt.className = 'pinned-item-date';
    dt.textContent = formatMessageTimestamp(m.ts).label;
    author.append(av, nm, dt);

    const unpinBtn = document.createElement('button');
    unpinBtn.type = 'button';
    unpinBtn.className = 'icon-btn-tiny danger';
    unpinBtn.title = 'Sabitlemeyi kaldır';
    unpinBtn.textContent = '×';
    unpinBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      wsSend({ type: 'pin-message', messageId: m.id });
    });
    top.append(author, unpinBtn);
    card.appendChild(top);

    const txt = document.createElement('div');
    txt.className = 'pinned-item-text';
    txt.textContent = m.text || (m.attachment ? `📎 ${m.attachment.name || 'Dosya'}` : '');
    card.appendChild(txt);

    card.addEventListener('click', () => {
      els.pinnedPopover.classList.add('hidden');
      jumpToMessage(state.groupId, state.activeTextChannelId, m.id);
    });
    frag.appendChild(card);
  }
  els.pinnedList.replaceChildren(frag);
}

function formatFullDateTr(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  return d.toLocaleDateString('tr-TR', { day: '2-digit', month: 'short', year: 'numeric' }) +
    ' ' + d.toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' });
}

function renderSavedMessagesUI() {
  const count = state.savedMessages.length;
  els.savedCountBadge.textContent = String(count);
  els.savedCountBadge.classList.toggle('hidden', count === 0);

  if (count === 0) {
    els.savedList.innerHTML = '<div class="saved-empty">Henüz kaydedilmiş mesajın yok.<br/>Herhangi bir mesajın üzerindeki <strong>⋮</strong> menüsünden <strong>Mesajı Kaydet</strong> seçeneğine tıklayarak buraya ekleyebilirsin.</div>';
    return;
  }

  const frag = document.createDocumentFragment();
  for (const item of state.savedMessages) {
    const card = document.createElement('div');
    card.className = 'saved-msg-card';

    const top = document.createElement('div');
    top.className = 'saved-msg-top';
    const loc = document.createElement('span');
    loc.className = 'saved-msg-loc';
    loc.textContent = `${item.serverName}  •  #${item.channelName}`;
    loc.title = `${item.serverName} / #${item.channelName}`;

    const rmBtn = document.createElement('button');
    rmBtn.type = 'button';
    rmBtn.className = 'icon-btn-tiny danger';
    rmBtn.title = 'Kaydedilenlerden çıkar';
    rmBtn.textContent = '×';
    rmBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      wsSend({ type: 'unsave-message', messageId: item.messageId });
    });
    top.append(loc, rmBtn);

    const authorRow = document.createElement('div');
    authorRow.className = 'saved-msg-author-row';
    const av = document.createElement('div');
    av.className = 'avatar-circle avatar-xs';
    const liveMember = item.authorId ? (state.members.get(item.authorId) || state.registeredMembers.get(item.authorId)) : null;
    renderAvatar(av, item.authorName, liveMember?.avatar || item.authorAvatar || '');
    const nm = document.createElement('span');
    nm.className = 'saved-msg-author-name';
    nm.textContent = item.authorName;
    authorRow.append(av, nm);

    card.append(top, authorRow);

    if (item.text) {
      const txt = document.createElement('div');
      txt.className = 'saved-msg-text';
      txt.textContent = item.text;
      card.appendChild(txt);
    }
    if (item.hasAttachment) {
      const attBadge = document.createElement('div');
      attBadge.className = 'saved-msg-att';
      attBadge.textContent = `📎 ${item.attachmentName || 'Dosya eki'}`;
      card.appendChild(attBadge);
    }

    const dates = document.createElement('div');
    dates.className = 'saved-msg-dates';
    dates.innerHTML = `<span>Mesaj: ${escapeHtml(formatFullDateTr(item.messageTs))}</span><span>Kaydedildi: ${escapeHtml(formatFullDateTr(item.savedAt))}</span>`;
    card.appendChild(dates);

    card.addEventListener('click', () => {
      closeSavedMessagesModal();
      jumpToMessage(item.serverId, item.channelId, item.messageId);
    });
    frag.appendChild(card);
  }
  els.savedList.replaceChildren(frag);
}

function openSavedMessagesModal() {
  closeAllContextMenus();
  els.pinnedPopover.classList.add('hidden');
  els.btnOpenSaved.classList.add('active');
  els.savedModal.classList.remove('hidden');
  renderSavedMessagesUI();
  wsSend({ type: 'list-saved-messages' });
}

function closeSavedMessagesModal() {
  els.savedModal.classList.add('hidden');
  els.btnOpenSaved.classList.remove('active');
}

function focusMessageInChat(messageId) {
  if (!messageId) return false;
  const rows = els.chatMsgs.querySelectorAll('.chat-msg[data-msg-id]');
  let target = null;
  for (const r of rows) {
    if (r.dataset.msgId === messageId) { target = r; break; }
  }
  if (!target) return false;
  requestAnimationFrame(() => {
    target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    target.classList.remove('chat-msg-highlight');
    void target.offsetWidth;
    target.classList.add('chat-msg-highlight');
  });
  return true;
}

function jumpToMessage(serverId, channelId, messageId) {
  if (!messageId) return;
  const targetSrv = serverId || state.groupId;
  const targetCh = channelId || state.activeTextChannelId || 'genel';
  if (targetSrv === state.groupId && targetCh === state.activeTextChannelId && focusMessageInChat(messageId)) {
    return;
  }
  wsSend({ type: 'jump-to-message', serverId: targetSrv, channelId: targetCh, messageId });
}

function scrollChatToBottom() {
  if (!els.chatMsgs) return;
  els.chatMsgs.scrollTop = els.chatMsgs.scrollHeight;
  requestAnimationFrame(() => {
    if (els.chatMsgs) els.chatMsgs.scrollTop = els.chatMsgs.scrollHeight;
    requestAnimationFrame(() => {
      if (els.chatMsgs) els.chatMsgs.scrollTop = els.chatMsgs.scrollHeight;
    });
  });
}

function refreshChatAvatars() {
  const rows = els.chatMsgs.querySelectorAll('.chat-msg[data-from-id]');
  for (const row of rows) {
    const uid = row.dataset.fromId;
    if (!uid) continue;
    const member = state.members.get(uid) || state.registeredMembers.get(uid);
    if (!member || !member.avatar) continue;
    const av = row.querySelector('.chat-msg-main > .avatar-circle');
    if (av && !av.querySelector('img')) {
      renderAvatar(av, member.name, member.avatar);
    }
  }
}

function toggleChatPlusMenu(forceState = null) {
  const isHidden = els.chatPlusMenu.classList.contains('hidden');
  const nextOpen = forceState !== null ? Boolean(forceState) : isHidden;
  els.chatPlusMenu.classList.toggle('hidden', !nextOpen);
  els.chatFileBtn.classList.toggle('active', nextOpen);
  if (nextOpen) {
    closeAllContextMenus();
    closeEmojiPicker();
    els.pinnedPopover.classList.add('hidden');
  }
}

function closeChatPlusMenu() {
  if (!els.chatPlusMenu.classList.contains('hidden')) {
    els.chatPlusMenu.classList.add('hidden');
    els.chatFileBtn.classList.remove('active');
  }
}

function openForwardModal(msg) {
  if (!msg || !msg.id) return;
  state.forwardTargetMsg = msg;
  const summary = (msg.text || '').trim().slice(0, 220) || (msg.attachment ? `Dosya eki: ${msg.attachment.name || 'Dosya'}` : (msg.poll ? `Anket: ${msg.poll.question}` : ''));
  els.forwardPreview.innerHTML = `<strong>${escapeHtml(msg.name || 'Üye')}</strong><div>${escapeHtml(summary)}</div>`;
  els.forwardNoteIn.value = '';
  els.forwardSearchIn.value = '';
  renderForwardTargets();
  els.forwardModal.classList.remove('hidden');
  els.forwardSearchIn.focus();
}

function closeForwardModal() {
  state.forwardTargetMsg = null;
  els.forwardModal.classList.add('hidden');
}

function renderForwardTargets() {
  const msg = state.forwardTargetMsg;
  if (!msg) return;
  const q = (els.forwardSearchIn.value || '').trim().toLowerCase();
  const frag = document.createDocumentFragment();
  let totalMatches = 0;

  for (const srv of state.servers || []) {
    const chs = Array.isArray(srv.textChannels) && srv.textChannels.length > 0
      ? srv.textChannels
      : (srv.id === state.groupId && state.textChannels.length > 0 ? state.textChannels : [{ id: 'genel', name: 'genel' }]);

    const matchedChs = chs.filter((c) => {
      if (!q) return true;
      return (srv.name || '').toLowerCase().includes(q) || (c.name || '').toLowerCase().includes(q);
    });
    if (matchedChs.length === 0) continue;

    const grp = document.createElement('div');
    grp.className = 'forward-srv-group';
    const title = document.createElement('div');
    title.className = 'forward-srv-title';
    title.textContent = srv.name || 'Sunucu';
    grp.appendChild(title);

    for (const ch of matchedChs) {
      totalMatches++;
      const row = document.createElement('div');
      row.className = 'forward-ch-row';
      const lbl = document.createElement('span');
      lbl.className = 'forward-ch-name';
      lbl.textContent = `# ${ch.name}`;
      const sendBtn = document.createElement('button');
      sendBtn.type = 'button';
      sendBtn.className = 'btn btn-primary btn-xs';
      sendBtn.textContent = 'İlet';
      sendBtn.addEventListener('click', () => {
        wsSend({
          type: 'forward-message',
          messageId: msg.id,
          toServerId: srv.id,
          toChannelId: ch.id,
          note: els.forwardNoteIn.value.trim(),
        });
        sendBtn.disabled = true;
        sendBtn.textContent = 'İletildi';
      });
      row.append(lbl, sendBtn);
      grp.appendChild(row);
    }
    frag.appendChild(grp);
  }

  if (totalMatches === 0) {
    els.forwardTargetsList.innerHTML = '<div class="saved-empty">Eşleşen sunucu veya yazı kanalı bulunamadı.</div>';
  } else {
    els.forwardTargetsList.replaceChildren(frag);
  }
}

let pollDraftOptions = ['', ''];

function renderPollOptionInputs() {
  const frag = document.createDocumentFragment();
  pollDraftOptions.forEach((val, idx) => {
    const row = document.createElement('div');
    row.className = 'poll-opt-input-row';
    const inp = document.createElement('input');
    inp.type = 'text';
    inp.maxLength = 100;
    inp.placeholder = `Seçenek ${idx + 1}`;
    inp.value = val;
    inp.autocomplete = 'off';
    inp.addEventListener('input', () => { pollDraftOptions[idx] = inp.value; });
    row.appendChild(inp);

    if (pollDraftOptions.length > 2) {
      const rm = document.createElement('button');
      rm.type = 'button';
      rm.className = 'icon-btn-tiny danger';
      rm.title = 'Seçeneği kaldır';
      rm.textContent = '×';
      rm.addEventListener('click', () => {
        pollDraftOptions.splice(idx, 1);
        renderPollOptionInputs();
      });
      row.appendChild(rm);
    }
    frag.appendChild(row);
  });
  els.pollOptionsList.replaceChildren(frag);
  els.btnAddPollOption.classList.toggle('hidden', pollDraftOptions.length >= 10);
}

function openPollModal() {
  closeChatPlusMenu();
  closeAllContextMenus();
  closeEmojiPicker();
  els.pollQuestionIn.value = '';
  els.pollMultiCheck.checked = false;
  els.pollDurationSelect.value = '24';
  pollDraftOptions = ['', ''];
  renderPollOptionInputs();
  els.pollModal.classList.remove('hidden');
  els.pollQuestionIn.focus();
}

function closePollModal() {
  els.pollModal.classList.add('hidden');
}

function formatPollRemaining(expiresAt, closed) {
  if (closed) return 'Anket sona erdi';
  if (!expiresAt) return 'Süresiz';
  const diffMs = expiresAt - Date.now();
  if (diffMs <= 0) return 'Anket sona erdi';
  const mins = Math.ceil(diffMs / 60000);
  if (mins < 60) return `${mins} dk kaldı`;
  const hrs = Math.ceil(mins / 60);
  if (hrs < 48) return `${hrs} saat kaldı`;
  const days = Math.ceil(hrs / 24);
  return `${days} gün kaldı`;
}

function renderMessagePoll(row, msg) {
  const body = row.querySelector('.chat-msg-body');
  if (!body || !msg?.poll) return;
  const poll = msg.poll;
  let card = body.querySelector('.chat-poll-card');
  if (!card) {
    card = document.createElement('div');
    card.className = 'chat-poll-card';
    const reactWrap = body.querySelector('.chat-reactions');
    if (reactWrap) body.insertBefore(card, reactWrap);
    else body.appendChild(card);
  }

  const isClosed = Boolean(poll.closed || (poll.expiresAt && poll.expiresAt <= Date.now()));
  const totalVotes = Number(poll.totalVotes) || 0;
  const maxVotes = Math.max(0, ...poll.options.map((o) => Number(o.votes) || 0));

  card.innerHTML = '';
  const head = document.createElement('div');
  head.className = 'chat-poll-head';
  const qEl = document.createElement('div');
  qEl.className = 'chat-poll-question';
  qEl.textContent = poll.question;
  const sub = document.createElement('div');
  sub.className = 'chat-poll-sub';
  sub.textContent = `${poll.allowMultiple ? 'Çoklu seçim' : 'Tek seçim'} • ${formatPollRemaining(poll.expiresAt, isClosed)}`;
  head.append(qEl, sub);
  card.appendChild(head);

  const optsWrap = document.createElement('div');
  optsWrap.className = 'chat-poll-options';
  for (const opt of poll.options || []) {
    const voters = Array.isArray(opt.voters) ? opt.voters : [];
    const voted = voters.includes(state.selfId);
    const votes = Number(opt.votes) || 0;
    const pct = totalVotes > 0 ? Math.round((votes / totalVotes) * 100) : 0;
    const isWinner = isClosed && maxVotes > 0 && votes === maxVotes;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `chat-poll-opt${poll.allowMultiple ? ' multi' : ''}${voted ? ' voted' : ''}${isWinner ? ' winner' : ''}`;
    btn.disabled = isClosed;

    const fill = document.createElement('span');
    fill.className = 'chat-poll-fill';
    fill.style.width = `${pct}%`;

    const left = document.createElement('span');
    left.className = 'chat-poll-opt-left';
    const chk = document.createElement('span');
    chk.className = 'chat-poll-check';
    chk.textContent = voted ? '✓' : '';
    const txt = document.createElement('span');
    txt.className = 'chat-poll-opt-text';
    txt.textContent = opt.text;
    left.append(chk, txt);

    const stats = document.createElement('span');
    stats.className = 'chat-poll-opt-stats';
    stats.textContent = totalVotes > 0 ? `${votes} oy (${pct}%)` : '0 oy';

    btn.append(fill, left, stats);
    if (!isClosed) {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        wsSend({ type: 'vote-poll', pollId: poll.id, optionIndex: opt.index });
      });
    }
    optsWrap.appendChild(btn);
  }
  card.appendChild(optsWrap);

  const foot = document.createElement('div');
  foot.className = 'chat-poll-footer';
  const countSpan = document.createElement('span');
  countSpan.textContent = `${totalVotes} oy (${poll.totalVoters || 0} kişi)`;
  foot.appendChild(countSpan);

  if (!isClosed && (poll.creatorId === state.selfId || state.isOwner)) {
    const endBtn = document.createElement('button');
    endBtn.type = 'button';
    endBtn.className = 'text-link';
    endBtn.textContent = 'Anketi Bitir';
    endBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      wsSend({ type: 'close-poll', pollId: poll.id });
    });
    foot.appendChild(endBtn);
  }
  card.appendChild(foot);
}

function getStreamAudioPref(peer) {
  const key = (peer?.name || peer?.id || 'default').toLowerCase();
  const entry = savedStreamVolumes[key];
  if (entry && typeof entry === 'object') {
    const vol = Number.isFinite(Number(entry.volume)) ? Math.max(0, Math.min(200, Math.round(Number(entry.volume)))) : 100;
    return { volume: vol, muted: Boolean(entry.muted) };
  }
  return { volume: 100, muted: false };
}

function syncStreamAudioPill() {
  const peerId = state.watchingPeerId;
  if (!peerId || peerId === state.selfId) {
    els.streamAudioPill.classList.add('hidden');
    return;
  }
  const peer = state.voicePeers.get(peerId) || state.members.get(peerId);
  if (!peer) {
    els.streamAudioPill.classList.add('hidden');
    return;
  }
  const pref = getStreamAudioPref(peer);
  const isMuted = pref.muted || pref.volume === 0;
  els.streamAudioPill.classList.remove('hidden');
  els.streamAudioPill.classList.toggle('muted', isMuted);
  els.streamAudioPill.textContent = isMuted ? '🔇 Yayın Susturuldu' : `🔊 %${pref.volume}`;
}

function applyStreamAudioPref(peer, nextVolume, nextMuted) {
  if (!peer) return;
  const key = (peer.name || peer.id || 'default').toLowerCase();
  const prev = getStreamAudioPref(peer);
  const clamped = Math.max(0, Math.min(200, Math.round(nextVolume ?? prev.volume)));
  const muted = typeof nextMuted === 'boolean' ? nextMuted : clamped === 0;
  const storedVol = clamped > 0 ? clamped : (prev.volume > 0 ? prev.volume : 100);
  savedStreamVolumes[key] = { volume: muted ? storedVol : clamped, muted };
  clearTimeout(streamVolSaveTimer);
  streamVolSaveTimer = setTimeout(() => saveJson(STORAGE_STREAM_VOLS, savedStreamVolumes), 180);

  const displayVol = muted ? 0 : clamped;
  els.sCtxVolSlider.value = String(displayVol);
  els.sCtxVolVal.textContent = `${displayVol}%`;
  els.sCtxMuteBtn.textContent = muted ? 'Yayın Sesini Aç' : 'Yayını Sustur';
  audioEngine.setStreamVolume(peer.id, displayVol, muted, state.watchingPeerId === peer.id);
  syncStreamAudioPill();
}

function openStreamContextMenu(e) {
  const peerId = state.watchingPeerId;
  if (!peerId || peerId === state.selfId) return;
  const peer = state.voicePeers.get(peerId) || state.members.get(peerId);
  if (!peer) return;
  e.preventDefault();
  e.stopPropagation();
  closeAllContextMenus();

  state.streamCtxTargetPeer = peer;
  const pref = getStreamAudioPref(peer);
  const isMuted = pref.muted || pref.volume === 0;
  const displayVol = isMuted ? 0 : pref.volume;

  els.sCtxTitle.textContent = `${peer.name} — Yayın`;
  els.sCtxVolSlider.value = String(displayVol);
  els.sCtxVolVal.textContent = `${displayVol}%`;
  els.sCtxMuteBtn.textContent = isMuted ? 'Yayın Sesini Aç' : 'Yayını Sustur';
  els.sCtxFsBtn.textContent = document.fullscreenElement === els.streamStage ? 'Tam Ekrandan Çık' : 'Tam Ekran';

  // Ensure menu renders on top even while #stream-stage is in fullscreen top-layer!
  const host = document.fullscreenElement || document.body;
  if (els.sCtxMenu.parentElement !== host) host.appendChild(els.sCtxMenu);

  els.sCtxMenu.classList.remove('hidden');
  replayCtxAnimation(els.sCtxMenu);
  const x = Math.min(e.clientX, window.innerWidth - 250);
  const y = Math.min(e.clientY, window.innerHeight - 230);
  els.sCtxMenu.style.left = `${Math.max(8, x)}px`;
  els.sCtxMenu.style.top = `${Math.max(8, y)}px`;
}

function emptyPcBackup() {
  return {
    userId: state.session?.userId || '',
    profileName: profile.name || '',
    profileAvatar: profile.avatar || '',
    lastServerId: null,
    lastTextChannelId: null,
    serverOrder: [],
    savedMessages: [],
    servers: [],
    removedServerIds: [],
    messagesByChannel: {},
    updatedAt: 0,
  };
}

function normalizePcBackup(d) {
  if (!d || typeof d !== 'object') return emptyPcBackup();
  return {
    userId: typeof d.userId === 'string' ? d.userId : '',
    profileName: typeof d.profileName === 'string' ? d.profileName : '',
    profileAvatar: typeof d.profileAvatar === 'string' ? d.profileAvatar : '',
    lastServerId: typeof d.lastServerId === 'string' ? d.lastServerId : null,
    lastTextChannelId: typeof d.lastTextChannelId === 'string' ? d.lastTextChannelId : null,
    serverOrder: Array.isArray(d.serverOrder) ? d.serverOrder.filter((id) => typeof id === 'string' && id.length > 0) : [],
    savedMessages: Array.isArray(d.savedMessages) ? d.savedMessages : [],
    servers: Array.isArray(d.servers) ? d.servers : [],
    removedServerIds: Array.isArray(d.removedServerIds) ? d.removedServerIds : [],
    messagesByChannel: d.messagesByChannel && typeof d.messagesByChannel === 'object' ? d.messagesByChannel : {},
    updatedAt: Number(d.updatedAt) || 0,
  };
}

function loadPcBackup() {
  if (cachedPcBackup) return cachedPcBackup;
  try {
    const raw = localStorage.getItem(STORAGE_PC_BACKUP);
    const parsed = raw ? normalizePcBackup(JSON.parse(raw)) : emptyPcBackup();
    cachedPcBackup = parsed;
    return parsed;
  } catch {
    cachedPcBackup = emptyPcBackup();
    return cachedPcBackup;
  }
}

async function initPcBackupFromDisk() {
  let localBk = null;
  try {
    const raw = localStorage.getItem(STORAGE_PC_BACKUP);
    if (raw) localBk = normalizePcBackup(JSON.parse(raw));
  } catch {}

  let diskBk = null;
  if (isTauri && tauriInvoke) {
    try {
      const rawDisk = await tauriInvoke('load_pc_backup');
      if (rawDisk) diskBk = normalizePcBackup(JSON.parse(rawDisk));
    } catch {}
  }

  // Merge both sources preferring the newer one while keeping any servers from either!
  if (diskBk && localBk) {
    const primary = (diskBk.updatedAt || 0) >= (localBk.updatedAt || 0) ? diskBk : localBk;
    const secondary = primary === diskBk ? localBk : diskBk;
    const removedSet = new Set([...(primary.removedServerIds || []), ...(secondary.removedServerIds || [])]);
    const srvMap = new Map();
    for (const s of secondary.servers || []) {
      if (s?.id && !removedSet.has(s.id)) srvMap.set(s.id, s);
    }
    for (const s of primary.servers || []) {
      if (s?.id && !removedSet.has(s.id)) srvMap.set(s.id, { ...(srvMap.get(s.id) || {}), ...s });
    }
    cachedPcBackup = {
      ...secondary,
      ...primary,
      servers: Array.from(srvMap.values()),
      removedServerIds: Array.from(removedSet).slice(-100),
      messagesByChannel: { ...(secondary.messagesByChannel || {}), ...(primary.messagesByChannel || {}) },
    };
  } else {
    cachedPcBackup = diskBk || localBk || emptyPcBackup();
  }

  // Restore profile name/avatar if localStorage was wiped on update/reinstall
  if (cachedPcBackup.profileName && !profile.name) {
    profile.name = cachedPcBackup.profileName;
    if (cachedPcBackup.profileAvatar && !profile.avatar) profile.avatar = cachedPcBackup.profileAvatar;
    saveJson(STORAGE_PROFILE, profile);
  }
  if (savedServerOrder.length === 0 && Array.isArray(cachedPcBackup.serverOrder) && cachedPcBackup.serverOrder.length > 0) {
    saveServerOrder(cachedPcBackup.serverOrder, false);
  }
  if (cachedPcBackup.readState && typeof cachedPcBackup.readState === 'object') {
    let changed = false;
    for (const [k, v] of Object.entries(cachedPcBackup.readState)) {
      const n = Number(v);
      if (typeof k === 'string' && k.includes(':') && Number.isFinite(n) && n >= 0) {
        const cur = Object.prototype.hasOwnProperty.call(readStateMap, k) ? Number(readStateMap[k]) : -1;
        if (n > cur) {
          readStateMap[k] = n;
          changed = true;
        }
      }
    }
    if (changed) saveReadState(false);
  }
  return cachedPcBackup;
}

function markServerExplicitlyRemoved(serverId) {
  if (!serverId) return;
  const bk = loadPcBackup();
  const removed = new Set(bk.removedServerIds || []);
  removed.add(serverId);
  bk.removedServerIds = Array.from(removed).slice(-100);
  bk.servers = (bk.servers || []).filter((s) => s.id !== serverId);
  if (bk.lastServerId === serverId) {
    bk.lastServerId = bk.servers[0]?.id || null;
    bk.lastTextChannelId = null;
  }
  bk.updatedAt = Date.now();
  cachedPcBackup = bk;
  persistPcBackupObject(bk);
}

function persistPcBackupObject(bk) {
  try {
    const raw = JSON.stringify(bk);
    localStorage.setItem(STORAGE_PC_BACKUP, raw);
    if (isTauri && tauriInvoke) {
      tauriInvoke('save_pc_backup', { payload: raw }).catch(() => {});
    }
  } catch {}
}

function savePcBackupNow() {
  if (!state.session) return;
  try {
    const prev = loadPcBackup();
    const removedSet = new Set(prev.removedServerIds || []);
    // Any server currently present on the backend is definitely NOT removed
    for (const s of state.servers || []) {
      if (s?.id) removedSet.delete(s.id);
    }

    const prevMap = new Map((prev.servers || []).map((s) => [s.id, s]));
    const nextMap = new Map();

    // Keep previously known servers that were NOT explicitly removed (protects against partial cloud resets!)
    for (const old of prev.servers || []) {
      if (old?.id && !removedSet.has(old.id)) {
        nextMap.set(old.id, old);
      }
    }

    // Merge authoritative servers from backend (exclude 1-on-1 DMs from regular server restore list)
    for (const s of state.servers || []) {
      if (!s?.id || s.isDm) continue;
      const old = prevMap.get(s.id) || {};
      const isCurrent = s.id === state.groupId;
      const rawCurrentMembers = isCurrent && state.registeredMembers.size > 0
        ? Array.from(state.registeredMembers.values()).slice(0, 100).map((m) => ({
            id: m.id,
            name: m.name,
            avatar: m.avatar || '',
            isOwner: Boolean(m.isOwner),
            online: Boolean(m.online || state.members.has(m.id) || m.id === state.selfId),
          }))
        : (old.members || []);
      // Deduplicate ghost clones by normalized nickname (prefer self -> online -> owner)
      const dedupByName = new Map();
      const scoreMem = (m) => (m.id === state.selfId ? 100 : 0) + (m.online ? 50 : 0) + (m.isOwner ? 25 : 0);
      for (const m of rawCurrentMembers) {
        if (!m?.id) continue;
        const nk = String(m.name || '').trim().toLocaleLowerCase('tr-TR') || m.id;
        const prevM = dedupByName.get(nk);
        if (!prevM || scoreMem(m) > scoreMem(prevM)) {
          dedupByName.set(nk, { id: m.id, name: m.name, avatar: m.avatar || '', isOwner: Boolean(m.isOwner) });
        }
      }
      const currentMembers = Array.from(dedupByName.values());
      nextMap.set(s.id, {
        id: s.id,
        name: s.name,
        icon: s.icon || old.icon || '',
        isOwner: Boolean(s.isOwner),
        ownerId: s.ownerId || old.ownerId || '',
        textChannels: isCurrent && state.textChannels.length ? state.textChannels : (old.textChannels || []),
        voiceChannels: isCurrent && state.channels.length ? state.channels : (old.voiceChannels || []),
        members: currentMembers,
      });
    }

    const msgsByCh = { ...(prev.messagesByChannel || {}) };
    if (state.groupId && state.activeTextChannelId) {
      const key = `${state.groupId}:${state.activeTextChannelId}`;
      msgsByCh[key] = (state.chatMessages || [])
        .filter((m) => m && m.id && (m._rawText || m.text))
        .slice(-80)
        .map((m) => ({ id: m.id, from: m.from || '', name: m.name || 'Üye', text: m._rawText || m.text, ts: m.ts || Date.now() }));
    }

    const e2eeRoomKeys = { ...(prev.e2eeRoomKeys || {}), ...e2ee.exportServerKeysDump() };

    const nextBk = {
      userId: state.session.userId,
      profileName: profile.name || prev.profileName || '',
      profileAvatar: profile.avatar || prev.profileAvatar || '',
      lastServerId: state.groupId || prev.lastServerId || null,
      lastTextChannelId: state.activeTextChannelId || prev.lastTextChannelId || null,
      serverOrder: savedServerOrder.length > 0 ? savedServerOrder : (prev.serverOrder || []),
      savedMessages: Array.isArray(state.savedMessages) && state.savedMessages.length > 0 ? state.savedMessages : (prev.savedMessages || []),
      readState: { ...(prev.readState || {}), ...readStateMap },
      e2eeRoomKeys,
      servers: Array.from(nextMap.values()),
      removedServerIds: Array.from(removedSet).slice(-100),
      messagesByChannel: msgsByCh,
      updatedAt: Date.now(),
    };
    cachedPcBackup = nextBk;
    persistPcBackupObject(nextBk);
  } catch {}
}

function schedulePcBackupSave(immediate = false) {
  if (!state.session) return;
  clearTimeout(backupSaveTimer);
  if (immediate) {
    savePcBackupNow();
    return;
  }
  backupSaveTimer = setTimeout(savePcBackupNow, 400);
}

async function tryRestoreFromPcBackup(force = false) {
  if (!state.session) return { ok: false, transient: false };
  if (!force && restoreAttemptedForToken === state.session.sessionToken) return { ok: false, transient: false };
  const bk = loadPcBackup();
  const removedSet = new Set(bk.removedServerIds || []);
  const serversToRestore = (bk.servers || []).filter((s) => s?.id && !removedSet.has(s.id));
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 12000);
    const res = await fetch(`${SERVER_URL}/api/auth/restore-backup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: ctrl.signal,
      body: JSON.stringify({
        userId: state.session.userId,
        sessionToken: state.session.sessionToken,
        name: profile.name || bk.profileName || 'Kullanıcı',
        avatar: profile.avatar || bk.profileAvatar || '',
        servers: serversToRestore,
        messagesByChannel: bk.messagesByChannel || {},
        savedMessages: bk.savedMessages || [],
        lastServerId: bk.lastServerId || state.groupId || null,
        lastChannelId: bk.lastTextChannelId || state.activeTextChannelId || null,
      }),
    });
    clearTimeout(timer);
    if (res.status >= 500 || res.status === 429) {
      // Transient cloud wake-up / rate-limit error — NEVER wipe local session!
      return { ok: false, transient: true };
    }
    const data = await res.json().catch(() => null);
    if (res.ok && data?.ok) {
      restoreAttemptedForToken = state.session.sessionToken;
      return { ok: true, transient: false, data };
    }
    if (res.status === 403 || res.status === 401) {
      restoreAttemptedForToken = state.session.sessionToken;
      return { ok: false, transient: false };
    }
    return { ok: false, transient: true };
  } catch {
    return { ok: false, transient: true };
  }
}

function applyContextPeerVolume(v) {
  const m = state.ctxTargetPeer;
  if (!m) return;
  const clamped = Math.max(0, Math.min(200, Math.round(v)));
  const volKey = (m.name || '').toLowerCase();
  savedPeerVolumes[volKey] = clamped;
  clearTimeout(peerVolSaveTimer);
  peerVolSaveTimer = setTimeout(() => saveJson(STORAGE_PEER_VOLS, savedPeerVolumes), 180);
  els.ctxVolSlider.value = String(clamped);
  els.ctxVolVal.textContent = `${clamped}%`;
  els.ctxMuteBtn.textContent = clamped === 0 ? 'Sesi Aç' : 'Sustur';
  audioEngine.setPeerVolume(m.id, clamped);
}

// ===================== DISCORD-STYLE WATCH-ON-CLICK LIVE STREAM ENGINE =====================
function startWatchingStream(peerId) {
  if (!peerId) return;
  const target = state.voicePeers.get(peerId) || state.members.get(peerId);
  if (!target || (!target.screenOn && !target.camOn)) return;

  // If viewer is not in the streamer's voice channel yet, join it automatically and watch!
  const targetInViewedServer = state.members.has(peerId) && state.members.get(peerId).channelId;
  const neededServerId = targetInViewedServer ? state.groupId : state.voiceServerId;
  if (target.channelId && (state.activeChannelId !== target.channelId || state.voiceServerId !== neededServerId)) {
    state.pendingWatchPeerId = peerId;
    joinVoiceChannel(target.channelId, neededServerId || state.groupId);
    return;
  }

  if (state.watchingPeerId === peerId) {
    stopWatchingStream();
    return;
  }

  const prevWatchId = state.watchingPeerId;
  if (prevWatchId && prevWatchId !== state.selfId) {
    const prevPeer = state.voicePeers.get(prevWatchId) || state.members.get(prevWatchId);
    if (prevPeer) prevPeer.usingScreenAudioRelay = false;
    audioEngine.setStreamVolume(prevWatchId, 0, true, false);
  }

  state.watchingPeerId = peerId;
  if (els.streamCanvas.width) { els.streamCanvas.width = 0; els.streamCanvas.height = 0; }
  if (peerId !== state.selfId) {
    const pref = getStreamAudioPref(target);
    audioEngine.setStreamVolume(peerId, pref.muted ? 0 : pref.volume, pref.muted, true);
    wsSend({ type: 'watch-stream', targetPeerId: peerId });
  }
  audioEngine.playSound('click');
  renderMembers();
  renderStreamStage();
}

function syncTheaterLayout(watching) {
  const showChat = !watching || state.streamShowChat;
  els.streamStage.classList.toggle('with-chat', Boolean(watching && state.streamShowChat));
  els.chatDropWrap.classList.toggle('hidden', !showChat);
  els.chatForm.classList.toggle('hidden', !showChat);
  els.streamChatToggleBtn.classList.toggle('active', Boolean(state.streamShowChat));
  els.streamChatToggleBtn.textContent = state.streamShowChat ? 'Sohbeti Gizle' : 'Sohbeti Göster';
}

function stopWatchingStream(notifyServer = true) {
  const prevWatchId = state.watchingPeerId;
  const hadWatch = Boolean(prevWatchId);
  state.watchingPeerId = null;
  state.pendingWatchPeerId = null;
  state.streamShowChat = false;
  closeAllContextMenus();
  if (prevWatchId && prevWatchId !== state.selfId) {
    const prevPeer = state.voicePeers.get(prevWatchId) || state.members.get(prevWatchId);
    if (prevPeer) prevPeer.usingScreenAudioRelay = false;
    audioEngine.setStreamVolume(prevWatchId, 0, true, false);
  }
  if (notifyServer && hadWatch) {
    wsSend({ type: 'watch-stream', targetPeerId: null });
  }
  if (document.fullscreenElement === els.streamStage) {
    document.exitFullscreen?.().catch(() => {});
  }
  els.streamStage.classList.add('hidden');
  els.streamAudioPill.classList.add('hidden');
  els.streamVideo.srcObject = null;
  els.streamVideo.classList.add('hidden');
  els.streamCanvas.classList.add('hidden');
  els.streamLoading.classList.add('hidden');
  if (els.streamCanvas.width) { els.streamCanvas.width = 0; els.streamCanvas.height = 0; }
  syncTheaterLayout(false);
  if (hadWatch) renderMembers();
}

function renderStreamStage() {
  const peerId = state.watchingPeerId;
  if (!peerId || !state.activeChannelId) {
    els.streamStage.classList.add('hidden');
    els.streamVideo.srcObject = null;
    els.streamVideo.classList.add('hidden');
    els.streamCanvas.classList.add('hidden');
    els.streamLoading.classList.add('hidden');
    if (els.streamCanvas.width) { els.streamCanvas.width = 0; els.streamCanvas.height = 0; }
    syncTheaterLayout(false);
    return;
  }
  syncTheaterLayout(true);

  // Watching our own local preview
  if (peerId === state.selfId) {
    const stream = state.screenOn ? state.localScreenStream : state.camOn ? state.localCamStream : null;
    if (!stream) { stopWatchingStream(false); return; }
    const isCam = !state.screenOn && state.camOn;
    els.streamStage.classList.remove('hidden');
    els.streamTitle.textContent = `${profile.name || 'Sen'} — ${isCam ? 'Kamera Önizleme' : 'Ekran Yayını Önizleme'}`;
    els.streamModeBadge.textContent = state.streamWatcherCount > 0 ? `${state.streamWatcherCount} izleyici` : 'Önizleme';
    if (els.streamQualityQuick) {
      els.streamQualityQuick.classList.toggle('hidden', isCam);
      els.streamQualityQuick.value = audioEngine.settings.screenQuality || '720_30';
    }
    els.streamCanvas.classList.add('hidden');
    els.streamLoading.classList.add('hidden');
    els.streamVideo.classList.remove('hidden');
    if (els.streamVideo.srcObject !== stream) {
      els.streamVideo.srcObject = stream;
      els.streamVideo.play?.().catch(() => {});
    }
    els.streamVideo.muted = true;
    els.streamVideo.classList.toggle('mirrored', isCam);
    return;
  }

  // Watching a friend's live stream
  const peer = state.voicePeers.get(peerId) || state.members.get(peerId);
  if (!peer || peer.channelId !== state.activeChannelId || (!peer.screenOn && !peer.camOn)) {
    stopWatchingStream(true);
    return;
  }

  els.streamStage.classList.remove('hidden');
  if (els.streamQualityQuick) els.streamQualityQuick.classList.add('hidden');
  const label = peer.screenOn ? 'Ekran Yayını' : 'Kamera';
  els.streamTitle.textContent = `${peer.name} — ${label}`;
  syncStreamAudioPill();

  // ONLY switch to WebRTC <video> if real decoded frames are actually flowing (prevents blank 0:00 CGNAT video!)
  let liveRtcStream = null;
  if (peer.webrtcVideoLive && peer.videos && peer.videos.size > 0) {
    for (const [sid, st] of peer.videos.entries()) {
      if (peer.screenOn && peer.screenStreamId === sid) { liveRtcStream = st; break; }
      liveRtcStream = st;
    }
  }

  const rKey1 = `${peerId}:1`;
  const rKey2 = `${peerId}:2`;
  const relayEntry = (peer.screenOn ? state.relayVideoStreams.get(rKey1) : null) || state.relayVideoStreams.get(rKey2) || state.relayVideoStreams.get(rKey1);
  const hasRelayFrame = Boolean(relayEntry && Date.now() - relayEntry.lastTs < 8000 && els.streamCanvas.width > 0);

  if (liveRtcStream) {
    els.streamModeBadge.textContent = 'P2P HD';
    els.streamCanvas.classList.add('hidden');
    els.streamLoading.classList.add('hidden');
    els.streamVideo.classList.remove('hidden');
    if (els.streamVideo.srcObject !== liveRtcStream) {
      els.streamVideo.srcObject = liveRtcStream;
      els.streamVideo.play?.().catch(() => {});
    }
    els.streamVideo.muted = true;
    els.streamVideo.classList.remove('mirrored');
  } else if (hasRelayFrame) {
    els.streamModeBadge.textContent = 'CANLI HD';
    els.streamVideo.classList.add('hidden');
    els.streamVideo.srcObject = null;
    els.streamLoading.classList.add('hidden');
    els.streamCanvas.classList.remove('hidden');
  } else {
    els.streamModeBadge.textContent = 'Bağlanıyor';
    els.streamVideo.classList.add('hidden');
    els.streamCanvas.classList.add('hidden');
    els.streamLoading.classList.remove('hidden');
  }
}

let lastAudioAppsRefreshAt = 0;
async function refreshScreenAudioSources(force = false) {
  if (!isTauri || !tauriInvoke || !els.screenAudioSrc) return;
  const now = Date.now();
  if (!force && now - lastAudioAppsRefreshAt < 1500) return;
  lastAudioAppsRefreshAt = now;
  const apps = await tauriInvoke('list_audio_apps').catch(() => []);
  const sel = els.screenAudioSrc;
  const prevPid = state.screenAudioTargetPid ? String(state.screenAudioTargetPid) : '';
  sel.innerHTML = '';
  const defOpt = document.createElement('option');
  defOpt.value = '';
  defOpt.textContent = '🔊 Tüm Sistem (ÇakmaDC Hariç)';
  sel.appendChild(defOpt);
  let matchedPrev = false;
  if (Array.isArray(apps)) {
    for (const a of apps) {
      if (!a || !a.pid) continue;
      const opt = document.createElement('option');
      opt.value = String(a.pid);
      opt.textContent = `${a.active ? '🎮' : '🔇'} Sadece: ${a.label || a.exe || a.pid}`;
      sel.appendChild(opt);
      if (String(a.pid) === prevPid) matchedPrev = true;
    }
  }
  if (prevPid && matchedPrev) {
    sel.value = prevPid;
  } else {
    sel.value = '';
    if (prevPid) state.screenAudioTargetPid = null;
  }
}

function stopSystemAudioCapture() {
  audioEngine.stopScreenAudioRelay();
  if (state.nativeSystemAudioRunning) {
    state.nativeSystemAudioRunning = false;
    if (isTauri && tauriInvoke) {
      tauriInvoke('stop_system_audio_capture').catch(() => {});
    }
  }
}

function stopVideoRelaySender() {
  stopSystemAudioCapture();
  if (videoRelayTimer) {
    clearInterval(videoRelayTimer);
    videoRelayTimer = null;
  }
  if (relayCapVideo) {
    relayCapVideo.pause();
    relayCapVideo.srcObject = null;
    relayCapVideo.remove();
    relayCapVideo = null;
  }
  if (relayCapCanvas) {
    relayCapCanvas.width = 0;
    relayCapCanvas.height = 0;
    relayCapCanvas = null;
    relayCapCtx = null;
  }
  videoRelayBusy = false;
}

function syncVideoRelaySender() {
  const activeStream = state.screenOn ? state.localScreenStream : state.camOn ? state.localCamStream : null;
  const kind = state.screenOn ? 1 : state.camOn ? 2 : 0;

  if (!state.connectedServer || !state.activeChannelId || !activeStream || !kind || state.streamWatcherCount <= 0) {
    stopVideoRelaySender();
    return;
  }

  // Relay screen share system audio (CDS1) over WebSocket whenever anyone is watching!
  if (state.screenOn && state.shareSystemAudio) {
    if (isTauri && tauriInvoke) {
      // Native Windows WASAPI Loopback: works on BOTH Window Share and Entire Screen Share!
      audioEngine.stopScreenAudioRelay();
      if (!state.nativeSystemAudioRunning) {
        state.nativeSystemAudioRunning = true;
        tauriInvoke('start_system_audio_capture', { targetPid: state.screenAudioTargetPid || null }).catch(() => {
          state.nativeSystemAudioRunning = false;
          // Fallback to WebView2 getDisplayMedia audio track if WASAPI failed
          if (state.localScreenStream && state.localScreenStream.getAudioTracks().length > 0) {
            audioEngine.startScreenAudioRelay(state.localScreenStream, (buf) => {
              if (ws && ws.readyState === WebSocket.OPEN && ws.bufferedAmount < 196608) ws.send(buf);
            });
          }
        });
      }
    } else if (state.localScreenStream && state.localScreenStream.getAudioTracks().length > 0) {
      audioEngine.startScreenAudioRelay(state.localScreenStream, (buf) => {
        if (ws && ws.readyState === WebSocket.OPEN && ws.bufferedAmount < 196608) {
          ws.send(buf);
        }
      });
    } else {
      stopSystemAudioCapture();
    }
  } else {
    stopSystemAudioCapture();
  }

  // Sadece WebRTC P2P kuramayan (CGNAT arkası) izleyici varsa TCP WebSocket JPEG yedeğini çalıştır!
  // P2P zaten bağlıysa çift upload ve TCP bufferbloat ping yükselmesini %100 engelle!
  const needWsVideoRelay = !mesh || !mesh.allPeersConnected();
  if (!needWsVideoRelay) {
    if (videoRelayTimer) { clearInterval(videoRelayTimer); videoRelayTimer = null; }
    videoRelayBusy = false;
    return;
  }

  if (!relayCapVideo) {
    relayCapVideo = document.createElement('video');
    relayCapVideo.muted = true;
    relayCapVideo.playsInline = true;
    relayCapVideo.autoplay = true;
    relayCapVideo.style.cssText = 'position:fixed;right:0;bottom:0;width:2px;height:2px;opacity:0.01;pointer-events:none;z-index:-1;';
    document.body.appendChild(relayCapVideo);
  }
  if (relayCapVideo.srcObject !== activeStream) {
    relayCapVideo.srcObject = activeStream;
    relayCapVideo.play().catch(() => {});
  }
  if (!relayCapCanvas) {
    relayCapCanvas = document.createElement('canvas');
    relayCapCtx = relayCapCanvas.getContext('2d', { alpha: false });
  }

  if (videoRelayTimer) return;

  const profInit = getScreenQualityProfile(audioEngine.settings.screenQuality);
  let relaySkipTick = 0;

  // Ping-dostu düşük bufferbloat JPEG relay (sadece P2P kuramayan CGNAT eşleri için)
  videoRelayTimer = setInterval(() => {
    if (videoRelayBusy || !ws || ws.readyState !== WebSocket.OPEN) return;
    // TCP kuyruğunu 64 KB altında tut — ses ve ping paketleri asla şişmesin!
    if (ws.bufferedAmount > 65536) return;
    if (!relayCapVideo || relayCapVideo.readyState < 2 || !relayCapVideo.videoWidth) return;

    const highPing = (state.serverPingMs || 0) > 120 || ws.bufferedAmount > 24000;
    if (highPing && ((relaySkipTick++ & 1) === 1)) return;

    const prof = getScreenQualityProfile(audioEngine.settings.screenQuality);
    const baseMaxW = kind === 1 ? prof.relayMaxW : 560;
    const maxW = highPing ? Math.min(baseMaxW, 640) : baseMaxW;
    const scale = Math.min(1, maxW / relayCapVideo.videoWidth);
    const w = Math.max(2, Math.round(relayCapVideo.videoWidth * scale));
    const h = Math.max(2, Math.round(relayCapVideo.videoHeight * scale));
    if (relayCapCanvas.width !== w || relayCapCanvas.height !== h) {
      relayCapCanvas.width = w;
      relayCapCanvas.height = h;
    }

    videoRelayBusy = true;
    relayCapCtx.drawImage(relayCapVideo, 0, 0, w, h);
    const jpegQ = kind === 1 ? (highPing ? Math.max(0.46, prof.relayQuality - 0.1) : prof.relayQuality) : 0.62;
    relayCapCanvas.toBlob(
      (blob) => {
        if (!blob || !ws || ws.readyState !== WebSocket.OPEN) {
          videoRelayBusy = false;
          return;
        }
        blob.arrayBuffer().then((imgBuf) => {
          const out = new Uint8Array(5 + imgBuf.byteLength);
          out[0] = 0x43; out[1] = 0x44; out[2] = 0x56; out[3] = 0x31; // "CDV1"
          out[4] = kind;
          out.set(new Uint8Array(imgBuf), 5);
          if (ws && ws.readyState === WebSocket.OPEN && ws.bufferedAmount < 65536) {
            ws.send(out.buffer);
          }
        }).finally(() => {
          videoRelayBusy = false;
        });
      },
      'image/jpeg',
      jpegQ
    );
  }, profInit.relayIntervalMs);
}

async function handleRelayVideoBinary(ab, peerId, payloadOffset) {
  if (payloadOffset + 2 >= ab.byteLength) return;
  if (state.watchingPeerId !== peerId) return;
  const bytes = new Uint8Array(ab);
  const kind = bytes[payloadOffset];
  const imgSlice = ab.slice(payloadOffset + 1);
  const rKey = `${peerId}:${kind}`;
  state.relayVideoStreams.set(rKey, { peerId, kind, lastTs: Date.now() });

  if (relayDecodeBusy) return;
  relayDecodeBusy = true;
  try {
    const mime = (bytes[payloadOffset + 1] === 0xff && bytes[payloadOffset + 2] === 0xd8) ? 'image/jpeg' : 'image/webp';
    const blob = new Blob([imgSlice], { type: mime });
    const bmp = await createImageBitmap(blob);
    if (state.watchingPeerId !== peerId) { bmp.close(); return; }
    const canvas = els.streamCanvas;
    const wasEmpty = canvas.width === 0;
    if (canvas.width !== bmp.width || canvas.height !== bmp.height) {
      canvas.width = bmp.width;
      canvas.height = bmp.height;
    }
    if (!streamCanvasCtx) streamCanvasCtx = canvas.getContext('2d', { alpha: false });
    streamCanvasCtx.drawImage(bmp, 0, 0);
    bmp.close();
    if (wasEmpty || els.streamCanvas.classList.contains('hidden')) {
      renderStreamStage();
    }
  } catch {}
  finally {
    relayDecodeBusy = false;
  }
}

// ===================== CHANNELS & ONLINE RENDERING =====================
function syncOwnerControlsUI() {
  const own = Boolean(state.isOwner);
  els.btnRenameSrv.classList.toggle('hidden', !own);
  els.btnDeleteSrv.classList.toggle('hidden', !own);
  els.btnAddTextCh.classList.toggle('hidden', !own);
  els.btnAddCh.classList.toggle('hidden', !own);
  if (!own) {
    els.renameForm.classList.add('hidden');
    els.addTextChForm.classList.add('hidden');
    els.addChForm.classList.add('hidden');
  }
}

function attachChannelDragReorder(row, chId, chType, listRef) {
  if (!state.isOwner || state.isDm) return;
  row.draggable = true;
  row.dataset.chId = chId;
  row.addEventListener('dragstart', (e) => {
    row.classList.add('ch-dragging');
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', `${chType}:${chId}`);
  });
  row.addEventListener('dragend', () => {
    row.classList.remove('ch-dragging');
    document.querySelectorAll('.channel-row.ch-drag-over').forEach((el) => el.classList.remove('ch-drag-over'));
  });
  row.addEventListener('dragover', (e) => {
    e.preventDefault();
    row.classList.add('ch-drag-over');
  });
  row.addEventListener('dragleave', () => row.classList.remove('ch-drag-over'));
  row.addEventListener('drop', (e) => {
    e.preventDefault();
    row.classList.remove('ch-drag-over');
    const raw = e.dataTransfer.getData('text/plain') || '';
    if (!raw.startsWith(`${chType}:`)) return;
    const srcId = raw.slice(chType.length + 1);
    if (!srcId || srcId === chId) return;
    const ids = listRef.map((c) => c.id);
    const fromIdx = ids.indexOf(srcId);
    const toIdx = ids.indexOf(chId);
    if (fromIdx === -1 || toIdx === -1) return;
    const [moved] = ids.splice(fromIdx, 1);
    ids.splice(toIdx, 0, moved);
    wsSend({ type: 'reorder-channels', channelType: chType, orderedIds: ids });
  });
}

function renderTextChannels() {
  const frag = document.createDocumentFragment();
  const activeCh = state.textChannels.find((c) => c.id === state.activeTextChannelId) || state.textChannels[0];
  if (activeCh) {
    els.headerChannelName.textContent = activeCh.name;
    els.chatIn.placeholder = `#${activeCh.name} kanalına yaz veya /play /çal <şarkı veya link>...`;
  }

  for (const ch of state.textChannels) {
    const active = state.activeTextChannelId === ch.id;
    const chUnread = state.unreadByChannel.get(`${state.groupId}:${ch.id}`);
    const hasUnread = !active && chUnread && chUnread.count > 0 && !state.mutedServers.has(state.groupId);
    const row = document.createElement('div');
    row.className = `channel-row${active ? ' active' : ''}${hasUnread ? ' has-unread' : ''}`;
    row.innerHTML = `
      <div class="channel-row-left">
        <span class="channel-speaker" style="font-weight:800;font-size:15px;">#</span>
        <span class="channel-title">${escapeHtml(ch.name)}</span>
      </div>
      <div class="channel-row-right"></div>`;

    const rightBox = row.querySelector('.channel-row-right');
    if (hasUnread) {
      const ub = document.createElement('span');
      ub.className = `channel-unread-badge${chUnread.mentions > 0 ? ' is-mention' : ''}`;
      const num = chUnread.mentions > 0 ? chUnread.mentions : chUnread.count;
      ub.textContent = num > 99 ? '99+' : String(num);
      rightBox.appendChild(ub);
    }

    if (state.isOwner && !ch.locked) {
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'channel-del-btn';
      del.textContent = '×';
      del.title = 'Yazı kanalını sil';
      del.addEventListener('click', async (e) => {
        e.stopPropagation();
        const ok = await openConfirmModal({
          title: 'Yazı Kanalını Sil',
          message: `#${ch.name} kanalı ve içindeki tüm mesajlar kalıcı olarak silinecek. Devam etmek istiyor musun?`,
          confirmText: 'Kanalı Sil',
        });
        if (ok) wsSend({ type: 'delete-channel', channelId: ch.id });
      });
      rightBox.appendChild(del);
    }

    row.addEventListener('click', () => {
      if (state.activeTextChannelId !== ch.id) {
        wsSend({ type: 'open-text-channel', channelId: ch.id });
      }
    });
    attachChannelDragReorder(row, ch.id, 'text', state.textChannels);
    frag.appendChild(row);
  }
  els.textChList.replaceChildren(frag);
}

let voiceDurationTimer = null;
function formatElapsedDuration(startedAt) {
  const sec = Math.max(0, Math.floor((Date.now() + (state.serverClockOffsetMs || 0) - startedAt) / 1000));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

function tickVoiceDurations() {
  const tags = els.chList?.querySelectorAll?.('.voice-duration-tag[data-started-at]');
  if (!tags || tags.length === 0) {
    if (voiceDurationTimer) { clearInterval(voiceDurationTimer); voiceDurationTimer = null; }
    return;
  }
  for (const el of tags) {
    const ts = Number(el.dataset.startedAt) || 0;
    if (ts > 0) el.textContent = formatElapsedDuration(ts);
  }
}

function syncVoiceDurationTimer() {
  const hasAny = state.voiceDurations && Object.keys(state.voiceDurations).length > 0;
  const visible = !state.appHidden && !document.hidden;
  if (hasAny && visible) {
    if (!voiceDurationTimer) {
      voiceDurationTimer = setInterval(tickVoiceDurations, 1000);
    }
    tickVoiceDurations();
  } else if (voiceDurationTimer) {
    clearInterval(voiceDurationTimer);
    voiceDurationTimer = null;
  }
}

function renderChannels() {
  els.sbSrvName.textContent = state.serverName;
  renderAvatar(els.sbGroupIcon, state.serverName, state.serverIcon);
  syncOwnerControlsUI();
  renderTextChannels();
  const frag = document.createDocumentFragment();

  const voiceBusy = voiceConn.status === 'connecting' || voiceConn.status === 'disconnecting';
  for (const ch of state.channels) {
    const inCh = [];
    for (const m of state.members.values()) if (m.channelId === ch.id) inCh.push(m);
    const active = voiceConn.status === 'connected' && state.voiceServerId === state.groupId && state.activeChannelId === ch.id;
    const connectingHere = voiceConn.status === 'connecting' && voiceConn.targetServerId === state.groupId && voiceConn.targetChannelId === ch.id;

    const block = document.createElement('div');
    block.className = 'channel-block';

    const row = document.createElement('div');
    row.className = `channel-row${active ? ' active' : ''}${connectingHere ? ' is-connecting' : ''}${voiceBusy ? ' is-busy' : ''}`;
    row.setAttribute('aria-disabled', voiceBusy ? 'true' : 'false');
    const startedAt = inCh.length > 0 ? Number(state.voiceDurations?.[ch.id] || 0) : 0;
    const durHtml = startedAt > 0
      ? `<span class="voice-duration-tag" data-started-at="${startedAt}" title="Sesli sohbet süresi">${formatElapsedDuration(startedAt)}</span>`
      : '';
    row.innerHTML = `
      <div class="channel-row-left">
        <span class="channel-speaker">${ICONS.speaker}</span>
        <span class="channel-title">${escapeHtml(ch.name)}</span>
      </div>
      <div class="channel-row-right">
        ${durHtml}
        <span class="channel-count">${connectingHere ? '...' : `${inCh.length}/${state.maxPeersPerChannel}`}</span>
      </div>`;

    if (state.isOwner && !ch.locked && inCh.length === 0) {
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'channel-del-btn';
      del.textContent = '×';
      del.title = 'Ses kanalını sil';
      del.addEventListener('click', async (e) => {
        e.stopPropagation();
        const ok = await openConfirmModal({
          title: 'Ses Kanalını Sil',
          message: `"${ch.name}" ses kanalı silinecek. Onaylıyor musun?`,
          confirmText: 'Kanalı Sil',
        });
        if (ok) wsSend({ type: 'delete-channel', channelId: ch.id });
      });
      row.querySelector('.channel-row-right').appendChild(del);
    }

    row.addEventListener('click', () => {
      if (voiceConn.status === 'connecting' || voiceConn.status === 'disconnecting') return;
      if (voiceConn.status === 'connected' && state.voiceServerId === state.groupId && state.activeChannelId === ch.id) return;
      joinVoiceChannel(ch.id, state.groupId);
    });
    attachChannelDragReorder(row, ch.id, 'voice', state.channels);
    block.appendChild(row);

    const chBot = state.musicBots.find((b) => b.channelId === ch.id);
    if (inCh.length > 0 || chBot) {
      const wrap = document.createElement('div');
      wrap.className = 'channel-members';
      if (chBot) {
        const br = document.createElement('div');
        br.className = `ch-member-row music-bot-row${chBot.status === 'playing' ? ' speaking' : ''}`;
        br.title = `Müzik Botu • ${chBot.title} (${chBot.status === 'paused' ? 'Duraklatıldı' : 'Çalıyor'})`;
        const bLeft = document.createElement('div');
        bLeft.className = 'ch-member-left';
        const bAv = document.createElement('div');
        bAv.className = 'avatar-circle ch-member-avatar';
        bAv.style.background = 'linear-gradient(135deg,#7c6eff,#2dd4a7)';
        bAv.innerHTML = '<span class="avatar-initials" style="font-size:11px;">♫</span>';
        const bNm = document.createElement('span');
        bNm.className = 'ch-member-name';
        bNm.textContent = 'Müzik Botu';
        bLeft.append(bAv, bNm);
        const bBadges = document.createElement('div');
        bBadges.className = 'ch-member-badges';
        const bTag = document.createElement('span');
        bTag.className = 'ch-bot-badge';
        bTag.textContent = 'BOT';
        bBadges.appendChild(bTag);
        br.append(bLeft, bBadges);
        br.addEventListener('click', (e) => {
          e.stopPropagation();
          if (state.voiceServerId !== state.groupId || state.activeChannelId !== ch.id) {
            joinVoiceChannel(ch.id, state.groupId);
          } else if (state.musicState?.current) {
            state.musicQueueOpen = !state.musicQueueOpen;
            renderMusicPanel();
          }
        });
        wrap.appendChild(br);
      }
      for (const m of inCh) {
        const mr = document.createElement('div');
        mr.className = `ch-member-row${m.speaking ? ' speaking' : ''}`;
        mr.dataset.speakId = m.id;

        const left = document.createElement('div');
        left.className = 'ch-member-left';
        const av = document.createElement('div');
        av.className = 'avatar-circle ch-member-avatar';
        renderAvatar(av, m.name, m.avatar);
        const nm = document.createElement('span');
        nm.className = 'ch-member-name';
        nm.textContent = m.id === state.selfId ? `${m.name} (Sen)` : m.name;
        left.append(av, nm);

        const isLive = Boolean(m.screenOn || m.camOn);
        const isWatching = state.watchingPeerId === m.id;
        if (isLive) mr.classList.add('has-live');
        if (isWatching) mr.classList.add('watching');

        const badges = document.createElement('div');
        badges.className = 'ch-member-badges';
        if (isLive) {
          const b = document.createElement('span');
          b.className = `ch-live-badge${isWatching ? ' watching' : ''}`;
          b.textContent = isWatching ? 'İZLENİYOR' : m.screenOn ? 'CANLI' : 'CAM';
          b.title = isWatching ? 'İzlemeyi bırak' : 'Yayını izlemek için tıkla';
          b.addEventListener('click', (e) => {
            e.stopPropagation();
            startWatchingStream(m.id);
          });
          badges.appendChild(b);
          mr.addEventListener('click', (e) => {
            e.stopPropagation();
            startWatchingStream(m.id);
          });
        }
        if (m.muted || m.deafened) { const b = document.createElement('span'); b.innerHTML = ICONS.miniMicOff; badges.appendChild(b); }
        if (m.deafened) { const b = document.createElement('span'); b.innerHTML = ICONS.miniDeaf; badges.appendChild(b); }

        mr.append(left, badges);
        if (m.id !== state.selfId) {
          mr.title = isLive ? 'Yayını izlemek için tıkla • Ses ayarı için sağ tıkla' : 'Sesini ayarlamak için sağ tıkla';
          mr.addEventListener('contextmenu', (e) => openUserContextMenu(e, m, mr));
        } else if (isLive) {
          mr.title = 'Kendi yayın önizlemeni aç/kapat';
        }
        wrap.appendChild(mr);
      }
      block.appendChild(wrap);
    }
    frag.appendChild(block);
  }
  els.chList.replaceChildren(frag);
  syncVoiceDurationTimer();
}

function renderRightOnline() {
  // Combine registered server members (online + offline) with any live online members
  const allMap = new Map();
  for (const rm of state.registeredMembers.values()) {
    allMap.set(rm.id, { ...rm, online: state.members.has(rm.id) || Boolean(rm.online) });
  }
  for (const lm of state.members.values()) {
    const prev = allMap.get(lm.id) || {};
    allMap.set(lm.id, { ...prev, ...lm, online: true });
  }

  const onlineList = [];
  const onlineNames = new Set();
  const offlineByName = new Map();
  for (const m of allMap.values()) {
    const normName = String(m.name || '').trim().toLocaleLowerCase('tr-TR');
    if (m.online || m.id === state.selfId) {
      onlineList.push({ ...m, online: true });
      if (normName) onlineNames.add(normName);
    }
  }
  for (const m of allMap.values()) {
    if (m.online || m.id === state.selfId) continue;
    const normName = String(m.name || '').trim().toLocaleLowerCase('tr-TR') || m.id;
    // Çevrimiçi olan biriyle aynı isimdeki eski hayalet klonları gizle
    if (onlineNames.has(normName)) continue;
    const prevOff = offlineByName.get(normName);
    if (
      !prevOff ||
      (m.isOwner && !prevOff.isOwner) ||
      (Boolean(m.isOwner) === Boolean(prevOff.isOwner) && (m.lastSeenAt || 0) > (prevOff.lastSeenAt || 0))
    ) {
      offlineByName.set(normName, { ...m, online: false, channelId: null, speaking: false });
    }
  }
  const offlineList = Array.from(offlineByName.values());

  onlineList.sort((a, b) => {
    if (a.id === state.selfId) return -1;
    if (b.id === state.selfId) return 1;
    if (a.channelId && !b.channelId) return -1;
    if (!a.channelId && b.channelId) return 1;
    return (a.name || '').localeCompare(b.name || '', 'tr');
  });
  offlineList.sort((a, b) => {
    if (a.isOwner && !b.isOwner) return -1;
    if (!a.isOwner && b.isOwner) return 1;
    return (a.name || '').localeCompare(b.name || '', 'tr');
  });

  const totalCount = onlineList.length + offlineList.length;
  els.onlineTitle.textContent = `ÜYELER — ${totalCount}`;
  const frag = document.createDocumentFragment();

  const buildMemberRow = (m) => {
    const isSelf = m.id === state.selfId;
    const isOnline = Boolean(m.online);
    const ch = isOnline && m.channelId ? state.channels.find((c) => c.id === m.channelId) : null;

    const row = document.createElement('div');
    row.className = `online-member-row${isOnline ? '' : ' offline'}${isOnline && m.speaking ? ' speaking' : ''}`;
    row.dataset.onlineSpeakId = m.id;
    row.title = isSelf
      ? 'Profilini düzenle'
      : isOnline
        ? 'Ses ayarı için tıkla veya sağ tıkla'
        : state.isOwner
          ? 'Çevrimdışı üye • Sağ tıkla'
          : 'Çevrimdışı';

    const left = document.createElement('div');
    left.className = 'online-member-left';
    const avWrap = document.createElement('div');
    avWrap.className = 'online-av-wrap';
    const av = document.createElement('div');
    av.className = 'avatar-circle avatar-sm';
    renderAvatar(av, m.name, m.avatar);
    const dot = document.createElement('span');
    dot.className = `online-dot${isOnline ? '' : ' offline'}`;
    avWrap.append(av, dot);

    const meta = document.createElement('div');
    meta.className = 'online-member-meta';
    const nm = document.createElement('span');
    nm.className = 'online-member-name';
    nm.textContent = isSelf ? `${m.name} (Sen)` : m.name;
    if (m.isOwner) {
      const badge = document.createElement('span');
      badge.className = 'role-badge-owner';
      badge.textContent = 'Kurucu';
      nm.appendChild(badge);
    }
    const sub = document.createElement('span');
    sub.className = `online-member-sub${ch ? ' in-voice' : ''}`;
    sub.textContent = !isOnline ? 'Çevrimdışı' : ch ? `🔊 ${ch.name}` : 'Çevrimiçi';
    meta.append(nm, sub);
    if (isOnline && m.activity && m.activity.name) {
      const gameEl = document.createElement('span');
      gameEl.className = 'member-game-sub';
      const mins = m.activity.startedAt ? Math.max(1, Math.floor((Date.now() - m.activity.startedAt) / 60000)) : 0;
      gameEl.textContent = mins > 1 ? `🎮 ${m.activity.name} (${mins} dk)` : `🎮 ${m.activity.name}`;
      gameEl.title = `Oynuyor: ${m.activity.name}`;
      meta.appendChild(gameEl);
    }
    left.append(avWrap, meta);

    row.appendChild(left);
    if (!isSelf) {
      row.addEventListener('contextmenu', (e) => openUserContextMenu(e, m, row));
      if (isOnline) row.addEventListener('click', (e) => openUserContextMenu(e, m, row));
    } else {
      row.addEventListener('click', () => openSettingsModal('profile'));
    }
    return row;
  };

  const onlineHead = document.createElement('div');
  onlineHead.className = 'member-section-head';
  onlineHead.textContent = `ÇEVRİMİÇİ — ${onlineList.length}`;
  frag.appendChild(onlineHead);
  for (const m of onlineList) frag.appendChild(buildMemberRow(m));

  if (offlineList.length > 0) {
    const offlineHead = document.createElement('div');
    offlineHead.className = 'member-section-head';
    offlineHead.textContent = `ÇEVRİMDIŞI — ${offlineList.length}`;
    frag.appendChild(offlineHead);
    for (const m of offlineList) frag.appendChild(buildMemberRow(m));
  }

  els.onlineList.replaceChildren(frag);
}

function renderMembers() {
  if (!state.connectedServer) return;
  renderChannels();
  renderRightOnline();
}

function renderAll() {
  if (!state.connectedServer) return;
  renderGroupRail();
  renderChannels();
  renderRightOnline();
  renderStreamStage();
}

function updateSpeakingVisuals(peerId, speaking) {
  const s1 = els.chList.querySelector(`.ch-member-row[data-speak-id="${peerId}"]`);
  if (s1) s1.classList.toggle('speaking', Boolean(speaking));
  const s2 = els.onlineList.querySelector(`.online-member-row[data-online-speak-id="${peerId}"]`);
  if (s2) s2.classList.toggle('speaking', Boolean(speaking));
}

// ===================== SIGNALING & BINARY RELAY =====================
function wsSend(payload) {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(payload));
}

function sendSelfState() {
  wsSend({
    type: 'state',
    name: profile.name || 'Misafir',
    avatar: profile.avatar || '',
    muted: state.muted,
    deafened: state.deafened,
    camOn: state.camOn,
    screenOn: state.screenOn,
    speaking: state.speaking,
    camStreamId: state.localCamStream ? state.localCamStream.id : null,
    screenStreamId: state.localScreenStream ? state.localScreenStream.id : null,
  });
}

async function ensureMic() {
  audioEngine.ensureContext();
  await audioEngine._ensureWorklets();
  if (state.micReady && audioEngine.rawMicStream && audioEngine.rawMicStream.getAudioTracks().some((t) => t.readyState === 'live')) {
    return true;
  }
  state.micReady = false;
  try {
    const track = await audioEngine.initMicrophone();
    if (track) {
      state.micReady = true;
      await populateDevices();
      return true;
    }
    return false;
  } catch {
    showToast('Mikrofon izni alınamadı — dinleme modundasın', 'error');
    state.muted = true;
    audioEngine.setMuted(true);
    return false;
  }
}

function updateRelayState() {
  if (!state.connectedServer || !state.activeChannelId || !state.voiceServerId) {
    audioEngine.setRelayTransport(false);
    stopVideoRelaySender();
    return;
  }
  let needs = false;
  for (const m of state.voicePeers.values()) {
    if (m.id !== state.selfId && m.channelId === state.activeChannelId && !m.p2pAudioFlowing) {
      needs = true;
      break;
    }
  }
  audioEngine.setRelayTransport(needs, (buf) => {
    if (ws && ws.readyState === WebSocket.OPEN && ws.bufferedAmount < 65536) ws.send(buf);
  });
  syncVideoRelaySender();
}

function handleIncomingBinary(ab) {
  if (!state.activeChannelId || !state.voiceServerId || ab.byteLength < 10) return;
  const b = new Uint8Array(ab);
  const isAudio = b[0] === 0x43 && b[1] === 0x44 && b[2] === 0x41 && b[3] === 0x31; // CDA1 (mic)
  const isVideo = b[0] === 0x43 && b[1] === 0x44 && b[2] === 0x56 && b[3] === 0x31; // CDV1 (video)
  const isScreenAudio = b[0] === 0x43 && b[1] === 0x44 && b[2] === 0x53 && b[3] === 0x31; // CDS1 (screen audio)
  if (!isAudio && !isVideo && !isScreenAudio) return;

  const idLen = b[4];
  if (idLen === 0 || 5 + idLen >= ab.byteLength) return;
  const peerId = TEXT_DECODER.decode(b.subarray(5, 5 + idLen));
  const peer = state.voicePeers.get(peerId) || state.members.get(peerId);
  if (!peer || peer.channelId !== state.activeChannelId) return;

  if (isVideo) {
    handleRelayVideoBinary(ab, peerId, 5 + idLen);
    return;
  }

  if (isScreenAudio) {
    if (state.watchingPeerId !== peerId || 9 + idLen > ab.byteLength) return;
    // Always prioritize CDS1 (native WASAPI / relay) and mute direct WebRTC track to prevent silent WebView2 tracks or double audio!
    peer.usingScreenAudioRelay = true;
    audioEngine.setDirectStreamMuted(peerId, true);
    const sr = new DataView(ab).getUint32(5 + idLen, true);
    const off = 9 + idLen;
    const len = Math.floor((ab.byteLength - off) / 2);
    if (len <= 0) return;
    const samples = new Int16Array(ab.slice(off, off + len * 2));
    const pref = getStreamAudioPref(peer);
    audioEngine.playScreenAudioRelayFrame(peerId, sr, samples, pref.volume, pref.muted);
    return;
  }

  // Mic audio relay frame
  if (peer.p2pAudioFlowing || 9 + idLen > ab.byteLength) return;
  audioEngine.setDirectPeerMuted(peerId, true);
  const sr = new DataView(ab).getUint32(5 + idLen, true);
  const off = 9 + idLen;
  const len = Math.floor((ab.byteLength - off) / 2);
  if (len <= 0) return;

  const samples = new Int16Array(ab.slice(off, off + len * 2));
  const vol = savedPeerVolumes[(peer.name || '').toLowerCase()] ?? 100;
  audioEngine.playRelayFrame(peerId, sr, samples, vol);
  peer.usingRelay = true;
}

function setupMesh() {
  if (mesh) mesh.destroy();
  mesh = new WebRTCMesh({
    iceServers: state.iceServers,
    sendSignal: (to, d) => wsSend({ type: 'signal', to, ...d }),
    getAudioTrack: () => audioEngine.getProcessedTrack(),
    getCamStream: () => state.localCamStream,
    getScreenStream: () => state.localScreenStream,
    getAudioBitrate: () => audioEngine.settings.audioBitrate,
    getScreenConfig: () => {
      const p = getScreenQualityProfile(audioEngine.settings.screenQuality);
      return { maxBitrate: p.maxBitrate, maxFramerate: p.fps };
    },
  });
  mesh.setSelfId(state.selfId);

  mesh.onRemoteAudio = (peerId, stream) => {
    const p = state.voicePeers.get(peerId) || state.members.get(peerId);
    if (p?.screenStreamId && stream.id === p.screenStreamId) {
      mesh.onRemoteScreenAudio(peerId, stream);
      return;
    }
    const vol = savedPeerVolumes[(p?.name || '').toLowerCase()] ?? 100;
    audioEngine.attachPeerAudio(peerId, stream, vol);
  };
  mesh.onRemoteScreenAudio = (peerId, stream) => {
    const p = state.voicePeers.get(peerId) || state.members.get(peerId);
    if (p) p.screenAudioStream = stream;
    const pref = getStreamAudioPref(p || { id: peerId });
    audioEngine.attachStreamAudio(peerId, stream, pref.volume, pref.muted, state.watchingPeerId === peerId);
    if (p && (!p.p2pAudioFlowing || p.usingScreenAudioRelay)) audioEngine.setDirectStreamMuted(peerId, true);
  };
  mesh.onRemoteScreenAudioEnded = (peerId) => {
    const p = state.voicePeers.get(peerId) || state.members.get(peerId);
    if (p) p.screenAudioStream = null;
    audioEngine.detachStreamAudio(peerId);
  };
  mesh.onRemoteVideo = (peerId, stream) => {
    const p = state.voicePeers.get(peerId) || state.members.get(peerId);
    if (!p) return;
    p.videos.set(stream.id, stream);
    p.webrtcVideoLive = false;
    // Probe whether WebRTC video actually receives live frames (behind CGNAT it stays 0x0!)
    const probe = document.createElement('video');
    probe.muted = true;
    probe.playsInline = true;
    probe.srcObject = stream;
    probe.onloadeddata = () => {
      if (probe.videoWidth > 0) {
        p.webrtcVideoLive = true;
        if (state.watchingPeerId === peerId) renderStreamStage();
      }
      probe.srcObject = null;
    };
    probe.play?.().catch(() => {});
  };
  mesh.onRemoteVideoEnded = (peerId, sid) => {
    const p = state.voicePeers.get(peerId) || state.members.get(peerId);
    if (p) { p.videos.delete(sid); p.webrtcVideoLive = false; }
    if (state.watchingPeerId === peerId) renderStreamStage();
  };
  mesh.onConnectionState = (peerId, st) => {
    const p = state.voicePeers.get(peerId) || state.members.get(peerId);
    if (!p) return;
    if (st !== 'connected') p.p2pAudioFlowing = false;
    updateRelayState();
    syncVideoRelaySender();
  };
  mesh.onPeerStats = (peerId, stats) => {
    const p = state.voicePeers.get(peerId) || state.members.get(peerId);
    if (!p) return;
    p.stats = stats;
    if (stats.packetsReceived > 20 && stats.deltaRecv > 0 && stats.deltaEnergy > 0.0005) {
      p.p2pAudioFlowing = true;
      p.usingRelay = false;
      audioEngine.setDirectPeerMuted(peerId, false);
      if (!p.usingScreenAudioRelay) audioEngine.setDirectStreamMuted(peerId, false);
      updateRelayState();
    }
    updatePingUI();
  };
}

// Single idempotent voice cleanup (safe to call on leave, switch, error, WS close, unload, or repeatedly)
function cleanupVoiceSession({ releaseMic = true, resetContext = true, notifyServer = false, keepConnectingTarget = false } = {}) {
  if (!keepConnectingTarget && isTauri && tauriInvoke) {
    tauriInvoke('set_voice_priority', { active: false }).catch(() => {});
  }
  if (voiceConn.joinTimer) {
    clearTimeout(voiceConn.joinTimer);
    voiceConn.joinTimer = null;
  }
  if (notifyServer) {
    wsSend({ type: 'leave-channel' });
  }
  stopCamera();
  stopScreenShare();
  stopVideoRelaySender();
  state.streamWatcherCount = 0;
  stopWatchingStream(false);
  stopLocalMusic();

  if (mesh) {
    mesh.destroy();
    mesh = null;
  }

  for (const m of state.voicePeers.values()) {
    m.videos?.clear?.();
    m.screenAudioStream = null;
    m.stats = null;
    m.p2pAudioFlowing = false;
    m.usingRelay = false;
  }
  state.voicePeers.clear();
  state.relayVideoStreams.clear();

  const modalClosed = els.modal.classList.contains('hidden');
  const shouldReleaseMic = Boolean(releaseMic && modalClosed);
  const shouldResetCtx = Boolean(resetContext && shouldReleaseMic);
  audioEngine.cleanupVoice({ releaseMic: shouldReleaseMic, resetContext: shouldResetCtx });
  if (shouldReleaseMic) {
    state.micReady = false;
  }

  if (state.voiceServerId === state.groupId) {
    const me = state.members.get(state.selfId);
    if (me) { me.channelId = null; me.camOn = false; me.screenOn = false; me.speaking = false; }
    const regMe = state.registeredMembers.get(state.selfId);
    if (regMe) { regMe.channelId = null; regMe.speaking = false; }
  }
  state.activeChannelId = null;
  state.voiceServerId = null;
  state.voiceServerName = '';
  state.voiceChannelName = '';
  state.speaking = false;

  if (!keepConnectingTarget) {
    voiceConn.targetServerId = null;
    voiceConn.targetChannelId = null;
    voiceConn.status = 'idle';
  }

  updateControlsUI();
  updatePingUI();
  renderMembers();
  renderStreamStage();
}

async function joinVoiceChannel(channelId, targetServerId = null) {
  if (!state.connectedServer || !ws || ws.readyState !== WebSocket.OPEN) return;
  const srvId = targetServerId || state.groupId;
  if (!srvId || !channelId) return;

  // Synchronous state-machine guard (blocks rapid multi-clicks & duplicate joins immediately!)
  if (voiceConn.status === 'disconnecting') return;
  if (voiceConn.status === 'connecting' && voiceConn.targetServerId === srvId && voiceConn.targetChannelId === channelId) return;
  if (voiceConn.status === 'connected' && state.voiceServerId === srvId && state.activeChannelId === channelId) return;

  const myToken = ++voiceConn.token;
  const wasInVoice = voiceConn.status === 'connected' && Boolean(state.activeChannelId);
  voiceConn.reconnectTarget = null;
  voiceConn.status = 'connecting';
  voiceConn.targetServerId = srvId;
  voiceConn.targetChannelId = channelId;

  // Clean up any previous peers/streams/relays before starting the new join
  cleanupVoiceSession({
    releaseMic: false,
    resetContext: false,
    notifyServer: false,
    keepConnectingTarget: true,
  });

  try {
    audioEngine.ensureContext();
    audioEngine.unlockAllPeerAudio();
    if (!wasInVoice && audioEngine.settings.joinMuted && !state.muted) {
      state.muted = true;
      audioEngine.setMuted(true);
    }
    await ensureMic();

    // Cancelled while awaiting mic/worklets (user left, switched channels, or WS dropped)?
    if (myToken !== voiceConn.token || voiceConn.status !== 'connecting' || !ws || ws.readyState !== WebSocket.OPEN) {
      if (voiceConn.status === 'idle') {
        cleanupVoiceSession({ releaseMic: true, resetContext: true, notifyServer: false });
      }
      return;
    }

    audioEngine.setMeterActive(true);
    setupMesh();

    // Safety timeout in case server drops the join-channel request
    voiceConn.joinTimer = setTimeout(() => {
      if (voiceConn.token === myToken && voiceConn.status === 'connecting') {
        voiceConn.token++;
        cleanupVoiceSession({ releaseMic: true, resetContext: true, notifyServer: true });
        showToast('Ses kanalına bağlanma zaman aşımına uğradı', 'error');
      }
    }, 10000);

    wsSend({
      type: 'join-channel',
      joinId: myToken,
      serverId: srvId,
      channelId,
      muted: state.muted,
      deafened: state.deafened,
      camOn: state.camOn,
      screenOn: state.screenOn,
      camStreamId: state.localCamStream ? state.localCamStream.id : null,
      screenStreamId: state.localScreenStream ? state.localScreenStream.id : null,
    });
  } catch {
    if (voiceConn.token === myToken) {
      voiceConn.token++;
      cleanupVoiceSession({ releaseMic: true, resetContext: true, notifyServer: false });
    }
  }
}

function leaveVoiceChannel(playSfx = true) {
  if (voiceConn.status === 'disconnecting') return;
  if (voiceConn.status === 'idle' && !state.activeChannelId && !state.voiceServerId) return;

  const wasConnected = voiceConn.status === 'connected' && Boolean(state.activeChannelId);
  voiceConn.reconnectTarget = null;
  voiceConn.token++; // Immediately invalidates any in-flight async joinVoiceChannel!
  voiceConn.status = 'disconnecting';
  updateControlsUI();

  cleanupVoiceSession({
    releaseMic: true,
    resetContext: true,
    notifyServer: true,
    keepConnectingTarget: false,
  });

  if (playSfx && wasConnected) {
    audioEngine.playSound('leave');
  }
}

// ===================== MUSIC BOT UI, SYNC & COMMANDS =====================
function formatDurationSec(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, '0')}`;
}

function formatViewsTr(n) {
  const v = Number(n) || 0;
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1)} Mn izlenme`;
  if (v >= 1_000) return `${Math.round(v / 1_000)} B izlenme`;
  return v > 0 ? `${v} izlenme` : '';
}

function initMusicPlayer() {
  if (musicPlayer) return;
  musicPlayer = new MusicPlayer({
    ytHostEl: els.musicYtHost,
    serverBase: SERVER_URL,
    getServerNow: () => Date.now() + state.serverClockOffsetMs,
    onEnded: (instanceId) => {
      if (state.connectedServer && state.activeChannelId) {
        wsSend({ type: 'music-track-ended', instanceId });
      }
    },
    onError: (instanceId, code) => {
      if (state.connectedServer && state.activeChannelId) {
        wsSend({ type: 'music-track-error', instanceId, code });
      }
    },
    onDuration: (instanceId, durationSec) => {
      if (state.connectedServer && state.activeChannelId) {
        wsSend({ type: 'music-duration', instanceId, durationSec });
      }
    },
    onTimeUpdate: (curSec, durSec, isAd) => {
      els.musicAdBadge.classList.toggle('hidden', !isAd);
      const live = Boolean(state.musicState?.current?.isLive);
      if (live) {
        els.musicTimeCur.textContent = 'CANLI';
        els.musicTimeDur.textContent = '∞';
        els.musicProgFill.style.width = '100%';
      } else {
        els.musicTimeCur.textContent = formatDurationSec(curSec);
        els.musicTimeDur.textContent = durSec > 0 ? formatDurationSec(durSec) : '--:--';
        const pct = durSec > 0 ? Math.max(0, Math.min(100, (curSec / durSec) * 100)) : 0;
        els.musicProgFill.style.width = `${pct.toFixed(1)}%`;
      }
    },
  });
  const initVol = musicPlayer.getVolume();
  els.musicVolSlider.value = String(initVol);
  els.musicVolVal.textContent = `${initVol}%`;
}

function stopLocalMusic() {
  state.musicState = null;
  state.musicQueueOpen = false;
  els.musicSearchPanel.classList.add('hidden');
  musicPlayer?.stopAll();
  renderMusicPanel();
}

function renderMusicPanel() {
  const ms = state.musicState;
  const active = Boolean(state.activeChannelId && ms && ms.status !== 'idle' && ms.current);
  els.musicPanel.classList.toggle('hidden', !active);
  if (!active) return;

  const cur = ms.current;
  const isYt = cur.source === 'youtube';
  els.musicYtWrap.classList.toggle('audio-only', !isYt);
  els.musicYtHost.classList.toggle('hidden', !isYt);
  els.musicAudioBadge.classList.toggle('hidden', isYt);
  els.musicAudioBadge.textContent = cur.source === 'radio' ? '📻' : '🎵';

  els.musicSrcBadge.textContent =
    cur.providerLabel ||
    (cur.source === 'youtube' ? 'YouTube' : cur.source === 'radio' ? 'Radyo' : 'Ses Dosyası');
  els.musicStatusBadge.textContent = ms.status === 'paused' ? 'Duraklatıldı' : 'Çalıyor';
  els.musicStatusBadge.classList.toggle('paused', ms.status === 'paused');
  els.musicTitle.textContent = cur.title || 'Parça';
  const parts = [];
  if (cur.channel) parts.push(cur.channel);
  if (cur.viewCount > 0) parts.push(formatViewsTr(cur.viewCount));
  if (cur.requestedBy) parts.push(`İsteyen: ${cur.requestedBy}`);
  els.musicMeta.textContent = parts.join(' • ');

  els.btnMusicToggle.textContent = ms.status === 'paused' ? 'Devam Et' : 'Duraklat';
  els.btnMusicWrong.classList.toggle('hidden', !cur.hasNextCandidate);
  const qLen = Array.isArray(ms.queue) ? ms.queue.length : 0;
  els.btnMusicQueue.textContent = `Sıra (${qLen})`;

  els.musicQueueWrap.classList.toggle('hidden', !state.musicQueueOpen);
  if (state.musicQueueOpen) {
    if (qLen === 0) {
      els.musicQueueList.innerHTML = '<div class="muted-small">Sırada bekleyen parça yok.</div>';
    } else {
      const frag = document.createDocumentFragment();
      ms.queue.forEach((item, idx) => {
        const row = document.createElement('div');
        row.className = 'music-queue-item';
        const left = document.createElement('span');
        left.className = 'music-queue-item-title';
        left.textContent = `${idx + 1}. ${item.title}`;
        const right = document.createElement('span');
        right.className = 'music-time';
        right.textContent = item.isLive ? 'CANLI' : (item.durationSec > 0 ? formatDurationSec(item.durationSec) : '');
        row.append(left, right);
        frag.appendChild(row);
      });
      els.musicQueueList.replaceChildren(frag);
    }
  }
}

function renderMusicSearchResults(query, results, fromCache) {
  els.musicSearchTitle.textContent = `"${query}" için ilk ${results.length} sonuç${fromCache ? ' (önbellek)' : ''}`;
  const frag = document.createDocumentFragment();
  for (const item of results) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'music-search-row';
    const img = document.createElement('img');
    img.className = 'music-search-thumb';
    img.src = item.thumbnail || '';
    img.alt = '';
    const meta = document.createElement('div');
    meta.className = 'music-search-meta';
    const name = document.createElement('span');
    name.className = 'music-search-name';
    name.textContent = item.title;
    const sub = document.createElement('span');
    sub.className = 'music-search-sub';
    const subParts = [item.channel, item.durationSec > 0 ? formatDurationSec(item.durationSec) : '', formatViewsTr(item.viewCount)].filter(Boolean);
    sub.textContent = subParts.join(' • ');
    meta.append(name, sub);
    btn.append(img, meta);
    btn.addEventListener('click', () => {
      els.musicSearchPanel.classList.add('hidden');
      wsSend({ type: 'music-pick', item });
    });
    frag.appendChild(btn);
  }
  els.musicSearchList.replaceChildren(frag);
  els.musicSearchPanel.classList.remove('hidden');
}

function handleMusicSlashCommand(rawText) {
  const trimmed = rawText.trim();
  if (!trimmed.startsWith('/')) return false;
  const sp = trimmed.indexOf(' ');
  const cmdRaw = (sp === -1 ? trimmed : trimmed.slice(0, sp)).toLowerCase();
  const arg = sp === -1 ? '' : trimmed.slice(sp + 1).trim();

  if (cmdRaw === '/ses' || cmdRaw === '/vol' || cmdRaw === '/volume') {
    const val = Number(arg);
    if (!arg || !Number.isFinite(val) || val < 0 || val > 100) {
      showToast('Kullanım: /ses 0-100 veya /vol 0-100 (sadece senin için müzik sesi)', 'error');
      return true;
    }
    initMusicPlayer();
    const applied = musicPlayer.setVolume(val);
    els.musicVolSlider.value = String(applied);
    els.musicVolVal.textContent = `${applied}%`;
    showToast(`Müzik sesi %${applied} (sadece senin için)`, 'success');
    return true;
  }

  if (cmdRaw === '/çal' || cmdRaw === '/cal' || cmdRaw === '/play' || cmdRaw === '/p') {
    if (!arg) { showToast('Kullanım: /play <şarkı adı veya link> veya /çal <şarkı>', 'error'); return true; }
    wsSend({ type: 'music-play', query: arg });
    return true;
  }
  if (cmdRaw === '/ara' || cmdRaw === '/search') {
    if (!arg) { showToast('Kullanım: /ara <şarkı adı> veya /search <şarkı>', 'error'); return true; }
    wsSend({ type: 'music-search', query: arg });
    return true;
  }
  if (cmdRaw === '/radyo' || cmdRaw === '/radio') {
    wsSend({ type: 'music-radio', query: arg });
    return true;
  }
  if (cmdRaw === '/duraklat' || cmdRaw === '/pause') {
    wsSend({ type: 'music-pause' });
    return true;
  }
  if (cmdRaw === '/devam' || cmdRaw === '/resume') {
    wsSend({ type: 'music-resume' });
    return true;
  }
  if (cmdRaw === '/geç' || cmdRaw === '/gec' || cmdRaw === '/skip' || cmdRaw === '/next') {
    wsSend({ type: 'music-skip' });
    return true;
  }
  if (cmdRaw === '/sıra' || cmdRaw === '/sira' || cmdRaw === '/queue' || cmdRaw === '/q') {
    if (!state.musicState || !state.musicState.current) {
      showToast('Bu ses odasında çalan veya sırada bekleyen parça yok');
      return true;
    }
    state.musicQueueOpen = true;
    renderMusicPanel();
    const qLen = state.musicState.queue?.length || 0;
    showToast(`Çalan: ${state.musicState.current.title} • Sırada ${qLen} parça`);
    return true;
  }
  if (cmdRaw === '/dur' || cmdRaw === '/stop') {
    wsSend({ type: 'music-stop' });
    return true;
  }
  return false;
}

async function registerFirstTime() {
  const typedNick = els.lobbyNick.value.trim();
  if (!typedNick) {
    showToast('Lütfen kullanıcı adını yaz', 'error');
    els.lobbyNick.focus();
    return;
  }
  profile.name = typedNick.slice(0, 24);
  saveJson(STORAGE_PROFILE, profile);

  els.joinSrvBtn.disabled = true;
  els.joinSrvBtn.textContent = 'Hesap oluşturuluyor...';
  try {
    const res = await fetch(`${SERVER_URL}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: profile.name, avatar: profile.avatar || '' }),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.ok || !data.sessionToken) {
      throw new Error(data?.error || 'Sunucuya bağlanılamadı');
    }
    state.session = { userId: data.userId, sessionToken: data.sessionToken };
    await saveSecureSession(state.session);
    syncProfileUI(false);
    showScreen('reconnecting', 'Bağlanılıyor...', 'Hesabın oluşturuldu, sunucuların yükleniyor...');
    await connectWithSession();
  } catch (err) {
    showToast(err?.message || 'Sunucuya ulaşılamadı, tekrar dene', 'error');
  } finally {
    els.joinSrvBtn.disabled = false;
    els.joinSrvBtn.textContent = 'Devam Et';
  }
}

async function connectWithSession() {
  if (!state.session) {
    showScreen('lobby');
    return;
  }
  const mySeq = ++connectSeq;
  clearTimeout(reconnectTimer);
  state.muted = Boolean(audioEngine.settings.joinMuted);
  state.deafened = false;
  audioEngine.setMuted(state.muted);
  audioEngine.setDeafened(false);

  if (state.currentScreen !== 'server' && state.currentScreen !== 'no-servers') {
    showScreen('reconnecting', 'Bağlanılıyor...', 'Oturumun doğrulanıyor, otomatik tekrar denenecek.');
  }

  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 4000);
    const res = await fetch(`${SERVER_URL}/api/ice-config`, { signal: ctrl.signal });
    clearTimeout(t);
    if (res.ok) {
      const d = await res.json();
      if (Array.isArray(d.iceServers)) state.iceServers = d.iceServers;
    }
  } catch {}
  if (mySeq !== connectSeq || !state.session) return;
  openWs();
}

function scheduleReconnect() {
  if (!state.session) return;
  clearTimeout(reconnectTimer);
  if (state.currentScreen !== 'server' && state.currentScreen !== 'no-servers') {
    showScreen('reconnecting', 'Yeniden bağlanıyor...', 'Sunucu veya internet bağlantısı bekleniyor. Tekrar deneniyor...');
  } else {
    els.pingPill.classList.remove('good', 'mid');
    els.pingPill.classList.add('bad');
    els.pingTxt.textContent = 'Yeniden bağlanıyor...';
  }
  reconnectTimer = setTimeout(() => {
    if (state.session) openWs();
  }, 2500);
}

function restartWsPingTimer() {
  clearInterval(wsPingTimer);
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  const intervalMs = state.appHidden ? 25000 : 5000;
  wsPingTimer = setInterval(() => wsSend({ type: 'ping', t: Date.now() }), intervalMs);
}

function setAppHidden(hidden) {
  const next = Boolean(hidden);
  if (state.appHidden === next) return;
  state.appHidden = next;
  document.body.classList.toggle('app-hidden', next);
  restartWsPingTimer();
  syncVoiceDurationTimer();
  if (next) {
    stopResourcePolling();
    stopVidPrev();
    closeSearchPopover();
    closeMentionPicker();
    if (!state.activeChannelId) {
      audioEngine.suspendIfIdle(0);
    }
  } else {
    if (ws && ws.readyState === WebSocket.OPEN) wsSend({ type: 'ping', t: Date.now() });
    if (!els.modal.classList.contains('hidden') && document.getElementById('tab-resources')?.classList.contains('active')) {
      startResourcePolling();
    }
  }
}

function handleIncomingInviteCode(rawCode) {
  const code = parseInviteCode(rawCode);
  if (!code) return;
  if (ws && ws.readyState === WebSocket.OPEN && state.session) {
    wsSend({ type: 'join-invite', code });
    showToast('Davet kodu uygulanıyor...');
  } else {
    state.pendingInviteCode = code;
    showToast(`Davet kodu hazır (${code}) — giriş sonrası katılacaksın`);
  }
}

function openWs() {
  if (!state.session) return;
  clearTimeout(reconnectTimer);
  clearInterval(wsPingTimer);
  if (ws) {
    const old = ws;
    ws = null;
    old.onopen = old.onmessage = old.onclose = old.onerror = null;
    try { old.close(1000, 'reconnect'); } catch {}
  }
  let opened = false;
  let stopRetry = false;
  const sock = new WebSocket(toWsUrl(SERVER_URL));
  sock.binaryType = 'arraybuffer';
  ws = sock;

  const tout = setTimeout(() => {
    if (sock !== ws) return;
    if (!opened) {
      sock.onopen = sock.onmessage = sock.onclose = sock.onerror = null;
      try { sock.close(); } catch {}
      ws = null;
      scheduleReconnect();
    }
  }, 8000);

  sock.onopen = () => {
    if (sock !== ws) { try { sock.close(); } catch {} return; }
    opened = true;
    e2eeRegisteredForUserId = null;
    clearTimeout(tout);
    const inviteCode = state.pendingInviteCode || '';
    state.pendingInviteCode = '';
    const sameKey = state.groupId && state.activeTextChannelId && state.chatKey === `${state.groupId}:${state.activeTextChannelId}`;
    wsSend({
      type: 'hello',
      sessionToken: state.session.sessionToken,
      inviteCode,
      serverId: state.groupId || '',
      textChannelId: state.activeTextChannelId || '',
      lastSeq: sameKey ? (state.latestSeq || 0) : 0,
      readMap: readStateMap,
      muted: state.muted,
      deafened: state.deafened,
    });
    restartWsPingTimer();
    wsSend({ type: 'ping', t: Date.now() });
  };

  sock.onmessage = async (ev) => {
    if (sock !== ws) return;
    if (ev.data instanceof ArrayBuffer) { handleIncomingBinary(ev.data); return; }
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return; }

    if (msg.type === 'auth-invalid') {
      stopRetry = true;
      // Render Free diski sıfırlandıysa bilgisayardaki yerel yedekten hesabı, sunucuları ve mesajları otomatik geri yükle!
      const restored = await tryRestoreFromPcBackup();
      if (restored.ok) {
        showToast('Sunucu yeniden başladı — kayıtların bilgisayarından geri yüklendi!', 'success');
        openWs();
        return;
      }
      if (restored.transient) {
        // Geçici ağ/bulut hatasında oturumu ASLA silme — tekrar dene!
        scheduleReconnect();
        return;
      }
      await handleInvalidSession(msg.message || 'Oturumun geçersiz veya süresi dolmuş.');
      return;
    }

    if (msg.type === 'replaced') {
      stopRetry = true;
      leaveVoiceChannel(false);
      state.connectedServer = false;
      clearInterval(wsPingTimer);
      clearTimeout(reconnectTimer);
      showScreen('reconnecting', 'Başka Pencerede Açıldı', 'Aynı hesap başka bir pencerede açıldığı için bu bağlantı durduruldu.');
      showToast('Aynı hesap başka bir pencerede açıldı', 'error');
      return;
    }

    if (msg.type === 'pong') {
      const sample = Math.max(1, Date.now() - msg.t);
      if (typeof msg.serverNow === 'number') {
        const estOffset = msg.serverNow - (Date.now() - sample / 2);
        state.serverClockOffsetMs = state.pingSamples.length === 0
          ? estOffset
          : Math.round(state.serverClockOffsetMs * 0.7 + estOffset * 0.3);
      }
      state.pingSamples.push(sample);
      if (state.pingSamples.length > 3) state.pingSamples.shift();
      const sorted = [...state.pingSamples].sort((a, b) => a - b);
      state.serverPingMs = sorted[Math.floor(sorted.length / 2)];
      updatePingUI();
    } else if (msg.type === 'music-state') {
      if (typeof msg.serverNow === 'number') {
        state.serverClockOffsetMs = Math.round(msg.serverNow - Date.now());
      }
      if (msg.serverId && state.voiceServerId && msg.serverId !== state.voiceServerId) return;
      if (msg.channelId !== state.activeChannelId) return;
      state.musicState = msg;
      initMusicPlayer();
      musicPlayer.applyRoomState(msg);
      renderMusicPanel();
    } else if (msg.type === 'voice-durations-updated') {
      if (msg.serverId === state.groupId) {
        state.voiceDurations = msg.voiceDurations && typeof msg.voiceDurations === 'object' ? msg.voiceDurations : {};
        renderChannels();
      }
    } else if (msg.type === 'server-voice-activity') {
      if (msg.serverId) {
        const cnt = Number(msg.voiceCount) || 0;
        if (cnt > 0) state.serverVoiceCounts.set(msg.serverId, cnt);
        else state.serverVoiceCounts.delete(msg.serverId);
        renderGroupRail();
      }
    } else if (msg.type === 'music-bots-updated') {
      if (msg.serverId === state.groupId) {
        state.musicBots = Array.isArray(msg.bots) ? msg.bots : [];
        renderChannels();
      }
    } else if (msg.type === 'music-search-results') {
      renderMusicSearchResults(msg.query || '', msg.results || [], Boolean(msg.fromCache));
    } else if (msg.type === 'music-notice') {
      if (msg.message) showToast(msg.message);
    } else if (msg.type === 'notice') {
      if (msg.message) showToast(msg.message, 'success');
    } else if (msg.type === 'error') {
      showToast(msg.message || 'Hata', 'error');
    } else if (msg.type === 'no-servers') {
      // Sunucu sıfırlandıysa ve PC yedeğinde silinmemiş sunucular varsa otomatik geri yükle
      const localBk = loadPcBackup();
      const removedSet = new Set(localBk.removedServerIds || []);
      const recoverableServers = (localBk.servers || []).filter((s) => s?.id && !removedSet.has(s.id));
      if (!msg.notice && recoverableServers.length > 0 && reconciledServersForToken !== state.session?.sessionToken) {
        reconciledServersForToken = state.session?.sessionToken || 'done';
        const restored = await tryRestoreFromPcBackup(true);
        if (restored.ok) {
          showToast('Sunucuların bilgisayarındaki yedekten geri yüklendi!', 'success');
          if (localBk.lastServerId) state.groupId = localBk.lastServerId;
          openWs();
          return;
        }
      }
      leaveVoiceChannel(false);
      state.connectedServer = false;
      state.hasEverConnected = true;
      state.selfId = msg.selfId || state.session?.userId || null;
      if (msg.user?.name) {
        profile.name = msg.user.name;
        if (typeof msg.user.avatar === 'string') profile.avatar = msg.user.avatar;
        saveJson(STORAGE_PROFILE, profile);
      }
      state.servers = [];
      state.groupId = null;
      state.activeTextChannelId = null;
      state.isOwner = false;
      state.members.clear();
      state.registeredMembers.clear();
      syncProfileUI(false);
      showScreen('no-servers', '', msg.notice || 'Yeni bir sunucu kur veya arkadaşının davet koduyla katıl.');
      if (msg.notice) showToast(msg.notice);
    } else if (msg.type === 'server-snapshot') {
      const prevVoiceSrv = state.hasEverConnected ? state.voiceServerId : null;
      const prevVoiceCh = state.hasEverConnected ? state.activeChannelId : null;
      const incomingServers = Array.isArray(msg.servers) ? msg.servers : state.servers;

      // Eğer bulut sunucusu kısmen sıfırlandıysa (ör. başka biri 1 sunucu kurtardı ama bizim oluşturduğumuz diğer sunucular eksikse),
      // yerel yedekteki eksik sunucuları otomatik geri yükleyip tekrar aç!
      if (state.session && reconciledServersForToken !== state.session.sessionToken) {
        reconciledServersForToken = state.session.sessionToken;
        const localBk = loadPcBackup();
        const removedSet = new Set(localBk.removedServerIds || []);
        const serverIdSet = new Set(incomingServers.map((s) => s.id));
        const missingLocal = (localBk.servers || []).filter((s) => s?.id && !removedSet.has(s.id) && !serverIdSet.has(s.id));
        if (missingLocal.length > 0) {
          const restored = await tryRestoreFromPcBackup(true);
          if (restored.ok) {
            const preferredId = localBk.lastServerId || msg.groupId;
            if (preferredId) wsSend({ type: 'open-server', serverId: preferredId });
            return;
          }
        }
      }

      state.connectedServer = true;
      state.hasEverConnected = true;
      state.selfId = msg.selfId;
      if (msg.user?.name) {
        profile.name = msg.user.name;
        if (typeof msg.user.avatar === 'string') profile.avatar = msg.user.avatar;
        saveJson(STORAGE_PROFILE, profile);
      }
      state.servers = applyServerOrder(incomingServers);
      state.groupId = msg.groupId;
      state.serverName = msg.serverName || 'ÇakmaDC Sunucusu';
      state.serverIcon = msg.serverIcon || '';
      state.isOwner = Boolean(msg.isOwner);
      state.isDm = Boolean(msg.isDm);
      clearEditingMessage();
      closeSearchPopover();
      if (els.copyInviteBtn) els.copyInviteBtn.classList.toggle('hidden', state.isDm);
      state.textChannels = Array.isArray(msg.textChannels) ? msg.textChannels : [];
      state.activeTextChannelId = msg.activeTextChannelId || state.textChannels[0]?.id || 'genel';
      state.channels = msg.channels || [];
      state.musicBots = Array.isArray(msg.musicBots) ? msg.musicBots : [];
      state.voiceDurations = msg.voiceDurations && typeof msg.voiceDurations === 'object' ? msg.voiceDurations : {};
      if (msg.serverVoiceCounts && typeof msg.serverVoiceCounts === 'object') {
        state.serverVoiceCounts.clear();
        for (const [sid, cnt] of Object.entries(msg.serverVoiceCounts)) {
          if (Number(cnt) > 0) state.serverVoiceCounts.set(sid, Number(cnt));
        }
      }
      if (msg.initialUnreads && typeof msg.initialUnreads === 'object') {
        let readInitChanged = false;
        for (const [k, info] of Object.entries(msg.initialUnreads)) {
          if (!info || typeof info !== 'object') continue;
          const cnt = Number(info.count) || 0;
          const latest = Number(info.latestSeq) || 0;
          const srvRead = info.lastReadSeq != null && Number.isFinite(Number(info.lastReadSeq)) ? Number(info.lastReadSeq) : null;
          if (srvRead !== null) {
            if (readStateMap[k] !== srvRead) {
              readStateMap[k] = srvRead;
              readInitChanged = true;
            }
          } else if (!Object.prototype.hasOwnProperty.call(readStateMap, k) || Number(readStateMap[k]) > latest) {
            readStateMap[k] = latest;
            readInitChanged = true;
          }
          if (cnt > 0) {
            const prev = state.unreadByChannel.get(k);
            state.unreadByChannel.set(k, { count: Math.max(cnt, prev?.count || 0), mentions: prev?.mentions || 0 });
          } else {
            state.unreadByChannel.delete(k);
          }
        }
        if (readInitChanged) saveReadState(false);
      }
      if (typeof msg.serverNow === 'number') state.serverClockOffsetMs = Math.round(msg.serverNow - Date.now());
      state.maxPeersPerChannel = msg.maxPeersPerChannel || 12;

      state.members.clear();
      for (const m of msg.members || []) {
        const existingVp = state.voiceServerId === msg.groupId ? state.voicePeers.get(m.id) : null;
        state.members.set(m.id, existingVp ? Object.assign(existingVp, m) : { ...m, videos: new Map(), stats: null });
      }
      state.registeredMembers.clear();
      for (const rm of msg.registeredMembers || []) {
        state.registeredMembers.set(rm.id, { ...rm });
      }
      state.pinnedMessages = Array.isArray(msg.pinnedMessages) ? msg.pinnedMessages : [];
      if (Array.isArray(msg.savedMessages)) state.savedMessages = msg.savedMessages;
      clearReplyTarget();
      renderTypingBar();
      els.pinnedPopover.classList.add('hidden');

      showScreen('server');

      const nextChatKey = `${state.groupId}:${state.activeTextChannelId}`;
      const isAlreadyOpenSameChannel =
        !msg.jumpMessageId && state.chatKey === nextChatKey && state.seenMsgIds.size > 0;

      await syncServerE2ee(state.groupId, msg.e2ee || null);

      if (isAlreadyOpenSameChannel) {
        const incoming = Array.isArray(msg.missedMessages) && msg.missedMessages.length > 0
          ? msg.missedMessages
          : (Array.isArray(msg.chatHistory) ? msg.chatHistory : []);
        await decryptMessageList(state.groupId, incoming);
        for (const item of incoming) {
          if (item?.id && !state.seenMsgIds.has(item.id)) {
            appendChat(item, true);
          }
        }
        if (state.windowFocused && !state.appHidden && !document.hidden) {
          updateReadProgressFromViewport();
        }
      } else {
        state.chatKey = nextChatKey;
        state.chatMessages = [];
        state.seenMsgIds.clear();
        state.oldestSeq = msg.oldestSeq ?? null;
        state.latestSeq = msg.latestSeq ?? null;
        const srvRead = msg.lastReadSeq != null && Number.isFinite(Number(msg.lastReadSeq)) ? Number(msg.lastReadSeq) : null;
        if (srvRead !== null) {
          readStateMap[nextChatKey] = srvRead;
          saveReadState(false);
        }
        state.resumeAfterSeq = srvRead !== null ? srvRead : getLastReadSeq(state.groupId, state.activeTextChannelId);
        state.firstUnreadMsgId = !msg.jumpMessageId ? (msg.firstUnreadMsgId || null) : null;
        state.hasMoreHistory = Boolean(msg.hasMoreHistory);
        state.loadingOlderHistory = false;
        const initial = Array.isArray(msg.chatHistory) ? msg.chatHistory.slice() : [];
        await decryptMessageList(state.groupId, initial);
        state.chatMessages = initial;
        renderChatHistory(true);
      }
      await decryptMessageList(state.groupId, state.pinnedMessages);
      if (Array.isArray(state.savedMessages)) {
        await Promise.all(state.savedMessages.map((sm) => decryptMessageInPlace(sm.serverId || state.groupId, sm)));
      }

      syncProfileUI(false);
      updateControlsUI();
      renderTypingBar();
      renderAll();
      renderPinsUI();
      renderSavedMessagesUI();
      if (msg.jumpMessageId) {
        focusMessageInChat(msg.jumpMessageId);
      } else if (!isAlreadyOpenSameChannel) {
        positionChatScrollAfterRender();
      }
      schedulePcBackupSave(true);

      // Eğer ağ kopup geri geldiyse (sunucu voiceState=null iken istemcide aktif ses vardı), önceki ses kanalına geri dön
      const recTarget = voiceConn.reconnectTarget;
      voiceConn.reconnectTarget = null;
      if (!msg.voiceState && recTarget && voiceConn.status === 'idle' && state.servers.some((s) => s.id === recTarget.serverId)) {
        joinVoiceChannel(recTarget.channelId, recTarget.serverId);
      }
    } else if (msg.type === 'registered-members-updated') {
      if (msg.serverId !== state.groupId) return;
      state.registeredMembers.clear();
      for (const rm of msg.registeredMembers || []) {
        state.registeredMembers.set(rm.id, { ...rm });
      }
      renderRightOnline();
      refreshChatAvatars();
      schedulePcBackupSave();
    } else if (msg.type === 'registered-member-removed') {
      if (msg.serverId !== state.groupId) return;
      state.registeredMembers.delete(msg.userId);
      state.members.delete(msg.userId);
      renderMembers();
      schedulePcBackupSave();
    } else if (msg.type === 'text-channel-opened') {
      if (msg.serverId !== state.groupId) return;
      state.activeTextChannelId = msg.channelId;
      state.chatKey = `${state.groupId}:${state.activeTextChannelId}`;
      state.chatMessages = Array.isArray(msg.chatHistory) ? msg.chatHistory.slice() : [];
      state.seenMsgIds.clear();
      state.oldestSeq = msg.oldestSeq ?? null;
      state.latestSeq = msg.latestSeq ?? null;
      const srvReadCh = msg.lastReadSeq != null && Number.isFinite(Number(msg.lastReadSeq)) ? Number(msg.lastReadSeq) : null;
      if (srvReadCh !== null) {
        readStateMap[`${state.groupId}:${state.activeTextChannelId}`] = srvReadCh;
        saveReadState(false);
      }
      state.resumeAfterSeq = srvReadCh !== null ? srvReadCh : getLastReadSeq(state.groupId, state.activeTextChannelId);
      state.firstUnreadMsgId = !msg.jumpMessageId ? (msg.firstUnreadMsgId || null) : null;
      state.hasMoreHistory = Boolean(msg.hasMoreHistory);
      state.loadingOlderHistory = false;
      state.pinnedMessages = Array.isArray(msg.pinnedMessages) ? msg.pinnedMessages : [];
      await decryptMessageList(state.groupId, state.chatMessages);
      await decryptMessageList(state.groupId, state.pinnedMessages);
      clearReplyTarget();
      renderTypingBar();
      els.pinnedPopover.classList.add('hidden');
      renderTextChannels();
      renderPinsUI();
      renderChatHistory(true);
      if (msg.jumpMessageId) focusMessageInChat(msg.jumpMessageId);
      else positionChatScrollAfterRender();
      schedulePcBackupSave();
    } else if (msg.type === 'invites-list' || msg.type === 'invite-created') {
      if (msg.type === 'invite-created' && msg.invite?.code) {
        showToast(`Yeni davet kodu üretildi: ${msg.invite.code}`, 'success');
      }
      renderInvitesList(msg.serverId, msg.invites || [], Boolean(msg.isOwner));
    } else if (msg.type === 'server-deleted' || msg.type === 'kicked' || msg.type === 'server-left') {
      const wasActive = msg.serverId === state.groupId;
      const wasVoice = msg.serverId === state.voiceServerId;
      state.servers = applyServerOrder(Array.isArray(msg.servers) ? msg.servers : []);
      markServerExplicitlyRemoved(msg.serverId);
      const notice = msg.type === 'kicked'
        ? `"${msg.serverName || 'Sunucu'}" sunucusundan çıkarıldın.`
        : msg.type === 'server-left'
          ? `"${msg.serverName || 'Sunucu'}" sunucusundan ayrıldın.`
          : `"${msg.serverName || 'Sunucu'}" silindi.`;
      showToast(notice, msg.type === 'kicked' ? 'error' : '');
      if (wasVoice) leaveVoiceChannel(false);
      if (wasActive) {
        state.groupId = null;
        state.activeTextChannelId = null;
        state.chatKey = null;
        state.members.clear();
        state.registeredMembers.clear();
        if (state.servers.length > 0) {
          switchToServer(state.servers[0].id);
        } else {
          state.connectedServer = false;
          showScreen('no-servers', '', notice);
        }
      } else {
        renderGroupRail();
      }
    } else if (msg.type === 'member-kicked-ok') {
      showToast('Üye sunucudan atıldı', 'success');
    } else if (msg.type === 'messages-page') {
      state.loadingOlderHistory = false;
      if (msg.channelId && msg.channelId !== state.activeTextChannelId) return;
      if (msg.mode === 'older' && Array.isArray(msg.messages)) {
        await decryptMessageList(state.groupId, msg.messages);
        prependOlderMessages(msg.messages, Boolean(msg.hasMore), msg.oldestSeq ?? state.oldestSeq);
      } else if (msg.mode === 'missed' && Array.isArray(msg.messages)) {
        await decryptMessageList(state.groupId, msg.messages);
        for (const item of msg.messages) appendChat(item, true);
      }
    } else if (msg.type === 'watchers-updated') {
      state.streamWatcherCount = Number(msg.count) || 0;
      syncVideoRelaySender();
      if (state.watchingPeerId === state.selfId) renderStreamStage();
    } else if (msg.type === 'voice-join-error') {
      if (msg.joinId == null || msg.joinId === voiceConn.token) {
        voiceConn.token++;
        cleanupVoiceSession({ releaseMic: true, resetContext: true, notifyServer: false });
        showToast(msg.message || 'Ses kanalına katılınamadı', 'error');
      }
    } else if (msg.type === 'voice-joined') {
      const isStaleJoin =
        voiceConn.status !== 'connecting' ||
        (msg.joinId != null && msg.joinId !== voiceConn.token) ||
        (voiceConn.targetServerId && msg.serverId && msg.serverId !== voiceConn.targetServerId) ||
        (voiceConn.targetChannelId && msg.channelId !== voiceConn.targetChannelId);
      if (isStaleJoin) {
        if (voiceConn.status === 'idle') wsSend({ type: 'leave-channel' });
        return;
      }

      if (voiceConn.joinTimer) {
        clearTimeout(voiceConn.joinTimer);
        voiceConn.joinTimer = null;
      }
      voiceConn.status = 'connected';
      if (isTauri && tauriInvoke) {
        tauriInvoke('set_voice_priority', { active: true }).catch(() => {});
      }
      state.voiceServerId = msg.serverId || state.groupId;
      state.voiceServerName = msg.serverName || state.servers.find((s) => s.id === state.voiceServerId)?.name || state.serverName;
      state.activeChannelId = msg.channelId;
      state.voiceChannelName = msg.channelName || state.channels.find((c) => c.id === msg.channelId)?.name || msg.channelId;

      state.voicePeers.clear();
      const selfPeer = {
        id: state.selfId,
        name: profile.name || 'Misafir',
        avatar: profile.avatar || '',
        channelId: msg.channelId,
        muted: state.muted,
        deafened: state.deafened,
        camOn: state.camOn,
        screenOn: state.screenOn,
        speaking: state.speaking,
        videos: new Map(),
        stats: null,
      };
      state.voicePeers.set(state.selfId, selfPeer);

      if (state.voiceServerId === state.groupId) {
        const me = state.members.get(state.selfId);
        if (me) me.channelId = msg.channelId;
        const regMe = state.registeredMembers.get(state.selfId);
        if (regMe) regMe.channelId = msg.channelId;
      }

      if (!mesh) setupMesh();
      mesh.setSelfId(state.selfId);
      for (const p of msg.peers || []) {
        if (p.id === state.selfId) continue;
        const peerObj = { ...p, videos: new Map(), stats: null };
        state.voicePeers.set(p.id, peerObj);
        if (state.voiceServerId === state.groupId) {
          if (!state.members.has(p.id)) state.members.set(p.id, peerObj);
          else Object.assign(state.members.get(p.id), p);
          const regP = state.registeredMembers.get(p.id);
          if (regP) Object.assign(regP, p, { online: true });
        }
        mesh.createPeer(p.id, { replaceExisting: true });
      }
      updateControlsUI();
      updateRelayState();
      renderMembers();
      if (state.pendingWatchPeerId) {
        const targetId = state.pendingWatchPeerId;
        state.pendingWatchPeerId = null;
        startWatchingStream(targetId);
      } else {
        renderStreamStage();
      }
      if (!msg.alreadyJoined) {
        audioEngine.playSound('join');
      }
    } else if (msg.type === 'member-joined') {
      const m = msg.member;
      if (!msg.serverId || msg.serverId === state.groupId) {
        const ex = state.members.get(m.id);
        if (ex) Object.assign(ex, m);
        else state.members.set(m.id, { ...m, videos: new Map(), stats: null });
        const reg = state.registeredMembers.get(m.id);
        if (reg) Object.assign(reg, m, { online: true });
        else state.registeredMembers.set(m.id, { ...m, online: true });
        renderMembers();
      }
    } else if (msg.type === 'member-moved') {
      const m = msg.member;
      const isViewedSrv = !msg.serverId || msg.serverId === state.groupId;
      const isVoiceSrv = Boolean(state.voiceServerId && (!msg.serverId || msg.serverId === state.voiceServerId));

      if (isViewedSrv) {
        const ex = state.members.get(m.id);
        if (ex) Object.assign(ex, m);
        else state.members.set(m.id, { ...m, videos: new Map(), stats: null });
        const reg = state.registeredMembers.get(m.id);
        if (reg) Object.assign(reg, m, { online: true });
      }

      if (isVoiceSrv && voiceConn.status === 'connected' && state.activeChannelId && m.id !== state.selfId) {
        if (msg.toChannelId === state.activeChannelId) {
          const existingVp = state.voicePeers.get(m.id);
          const alreadyHere = Boolean(existingVp && existingVp.channelId === state.activeChannelId);
          if (existingVp) Object.assign(existingVp, m);
          else state.voicePeers.set(m.id, { ...m, videos: new Map(), stats: null });
          if (!alreadyHere) {
            if (!mesh) setupMesh();
            mesh.createPeer(m.id, { replaceExisting: true });
            audioEngine.playSound('join');
          }
        }
        if (msg.fromChannelId === state.activeChannelId && msg.toChannelId !== state.activeChannelId) {
          const wasTracked = state.voicePeers.has(m.id);
          mesh?.removePeer(m.id);
          audioEngine.detachPeerAudio(m.id);
          state.relayVideoStreams.delete(`${m.id}:1`);
          state.relayVideoStreams.delete(`${m.id}:2`);
          const vp = state.voicePeers.get(m.id);
          if (vp) { vp.videos?.clear?.(); vp.screenAudioStream = null; vp.stats = null; vp.p2pAudioFlowing = false; vp.usingRelay = false; }
          state.voicePeers.delete(m.id);
          if (state.watchingPeerId === m.id) stopWatchingStream(false);
          if (wasTracked) audioEngine.playSound('leave');
        }
        updateRelayState();
        updatePingUI();
        renderStreamStage();
      }
      if (isViewedSrv) renderMembers();
    } else if (msg.type === 'member-left') {
      const isViewedSrv = !msg.serverId || msg.serverId === state.groupId;
      const isVoiceSrv = Boolean(state.voiceServerId && (!msg.serverId || msg.serverId === state.voiceServerId));

      const vp = isVoiceSrv ? state.voicePeers.get(msg.peerId) : null;
      const wasInVoice = Boolean(vp && state.activeChannelId && vp.channelId === state.activeChannelId);

      if (isViewedSrv) {
        state.members.delete(msg.peerId);
        const reg = state.registeredMembers.get(msg.peerId);
        if (reg) {
          reg.online = false;
          reg.channelId = null;
          reg.speaking = false;
          reg.camOn = false;
          reg.screenOn = false;
        }
      }
      if (wasInVoice) {
        state.voicePeers.delete(msg.peerId);
        state.relayVideoStreams.delete(`${msg.peerId}:1`);
        state.relayVideoStreams.delete(`${msg.peerId}:2`);
        mesh?.removePeer(msg.peerId);
        audioEngine.detachPeerAudio(msg.peerId);
        if (state.watchingPeerId === msg.peerId) stopWatchingStream(false);
        audioEngine.playSound('leave');
        updateRelayState();
        updatePingUI();
        renderStreamStage();
      }
      if (isViewedSrv) renderMembers();
    } else if (msg.type === 'member-state') {
      const m = msg.member;
      const isViewedSrv = !msg.serverId || msg.serverId === state.groupId;
      const isVoiceSrv = Boolean(state.voiceServerId && (!msg.serverId || msg.serverId === state.voiceServerId));

      const exViewed = isViewedSrv ? state.members.get(m.id) : null;
      const exVoice = isVoiceSrv ? state.voicePeers.get(m.id) : null;
      const ref = exVoice || exViewed;
      if (!ref) return;

      const onlySpeak = ref.name === m.name && ref.avatar === m.avatar && ref.muted === m.muted && ref.deafened === m.deafened &&
        ref.camOn === m.camOn && ref.screenOn === m.screenOn && ref.camStreamId === m.camStreamId && ref.screenStreamId === m.screenStreamId;
      const startedScreen = !ref.screenOn && m.screenOn;
      const startedCam = !ref.camOn && m.camOn;
      const videoChanged = ref.camOn !== m.camOn || ref.screenOn !== m.screenOn;

      if (exVoice) {
        Object.assign(exVoice, m);
        if (!m.camOn) {
          if (exVoice.camStreamId) exVoice.videos?.delete?.(exVoice.camStreamId);
          state.relayVideoStreams.delete(`${m.id}:2`);
        }
        if (!m.screenOn) {
          if (exVoice.screenStreamId) exVoice.videos?.delete?.(exVoice.screenStreamId);
          exVoice.screenAudioStream = null;
          audioEngine.detachStreamAudio(m.id);
          state.relayVideoStreams.delete(`${m.id}:1`);
        }
      }
      if (exViewed) {
        Object.assign(exViewed, m);
      }
      if (isViewedSrv) {
        const reg = state.registeredMembers.get(m.id);
        if (reg) Object.assign(reg, m, { online: true });
      }

      if (onlySpeak) {
        if (isViewedSrv) updateSpeakingVisuals(m.id, m.speaking);
      } else {
        if (isVoiceSrv && m.id !== state.selfId && state.activeChannelId && exVoice && exVoice.channelId === state.activeChannelId) {
          if (startedScreen) showToast(`${m.name} ekran yayını başlattı — izlemek için sol menüden tıkla`);
          else if (startedCam) showToast(`${m.name} kamerasını açtı — izlemek için sol menüden tıkla`);
        }
        if (isViewedSrv) renderMembers();
        if (isVoiceSrv && videoChanged && state.watchingPeerId === m.id) renderStreamStage();
      }
    } else if (msg.type === 'channels-updated') {
      if (msg.serverId && msg.serverId !== state.groupId) return;
      state.channels = msg.channels || [];
      if (Array.isArray(msg.textChannels)) {
        state.textChannels = msg.textChannels;
        const curSrv = state.servers.find((s) => s.id === state.groupId);
        if (curSrv) curSrv.textChannels = msg.textChannels.map((c) => ({ id: c.id, name: c.name }));
      }
      if (msg.deletedId && msg.deletedId === state.activeTextChannelId && state.textChannels.length > 0) {
        wsSend({ type: 'open-text-channel', channelId: state.textChannels[0].id });
      }
      renderMembers();
      schedulePcBackupSave(true);
    } else if (msg.type === 'server-renamed') {
      const targetSrv = state.servers.find((s) => s.id === msg.groupId);
      if (targetSrv) {
        targetSrv.name = msg.serverName || targetSrv.name;
        if (typeof msg.serverIcon === 'string') targetSrv.icon = msg.serverIcon;
      }
      if (msg.groupId === state.groupId) {
        state.serverName = msg.serverName || state.serverName;
        if (typeof msg.serverIcon === 'string') state.serverIcon = msg.serverIcon;
      }
      if (msg.groupId === state.voiceServerId) {
        state.voiceServerName = msg.serverName || state.voiceServerName;
        updateControlsUI();
      }
      renderGroupRail();
      renderChannels();
      schedulePcBackupSave(true);
    } else if (msg.type === 'signal') {
      if (voiceConn.status === 'connected' && state.activeChannelId && (!msg.serverId || msg.serverId === state.voiceServerId)) {
        if (!mesh) setupMesh();
        await mesh.handleSignal(msg.from, msg);
      }
    } else if (msg.type === 'e2ee-key-envelope') {
      await handleIncomingE2eeEnvelope(msg.serverId, msg.envelope);
    } else if (msg.type === 'e2ee-key-needed') {
      await handleE2eeKeyRequest(msg.serverId, msg.requesterId, msg.requesterPubKey);
    } else if (msg.type === 'e2ee-member-pubkey') {
      await handleE2eeKeyRequest(msg.serverId, msg.userId, msg.pubKey);
    } else if (msg.type === 'unread-ping') {
      handleUnreadPing(msg);
    } else if (msg.type === 'typing') {
      handleRemoteTyping(msg);
    } else if (msg.type === 'chat') {
      if (msg.serverId && msg.serverId !== state.groupId) return;
      if (msg.channelId && msg.channelId !== state.activeTextChannelId) return;
      if (msg.id && state.seenMsgIds.has(msg.id)) return;
      await decryptMessageInPlace(state.groupId, msg);
      // Mesaj atan kişinin "yazıyor..." göstergesini anında kapat
      if (msg.from) {
        const tKey = `${state.groupId}:${state.activeTextChannelId}:${msg.from}`;
        const tEntry = state.typingUsers.get(tKey);
        if (tEntry) {
          clearTimeout(tEntry.timer);
          state.typingUsers.delete(tKey);
          renderTypingBar();
        }
      }
      const wasNearBottom = els.chatMsgs.scrollHeight - els.chatMsgs.scrollTop - els.chatMsgs.clientHeight < 140;
      appendChat(msg, true);
      schedulePcBackupSave();
      const focusedHere = state.windowFocused && !state.appHidden && !document.hidden;
      if (typeof msg.seq === 'number' && (msg.from === state.selfId || (focusedHere && wasNearBottom))) {
        markChannelRead(state.groupId, state.activeTextChannelId, msg.seq);
        clearChannelUnread(state.groupId, state.activeTextChannelId);
      } else if (msg.from !== state.selfId && focusedHere && !wasNearBottom) {
        const key = `${state.groupId}:${state.activeTextChannelId}`;
        const prev = state.unreadByChannel.get(key) || { count: 0, mentions: 0 };
        prev.count += 1;
        if (isMessageMentioningSelf(msg)) prev.mentions += 1;
        state.unreadByChannel.set(key, prev);
        renderGroupRail();
        renderTextChannels();
      }
      if (msg.from !== state.selfId && !state.mutedServers.has(state.groupId)) {
        if (focusedHere) {
          if (isMessageMentioningSelf(msg)) {
            audioEngine.playSound('mention');
          } else if (audioEngine.settings.chatSounds) {
            audioEngine.playSound('chat');
          }
        }
      }
    } else if (msg.type === 'servers-list-updated') {
      state.servers = applyServerOrder(Array.isArray(msg.servers) ? msg.servers : state.servers);
      renderGroupRail();
    } else if (msg.type === 'message-edited') {
      if (msg.serverId !== state.groupId || msg.channelId !== state.activeTextChannelId) return;
      const targetMsg = state.chatMessages.find((m) => m.id === msg.messageId);
      const tempObj = { text: msg.text, _rawText: msg.text };
      await decryptMessageInPlace(msg.serverId, tempObj);
      if (targetMsg) {
        targetMsg._rawText = tempObj._rawText;
        targetMsg.text = tempObj.text;
        targetMsg.editedAt = msg.editedAt || Date.now();
      }
      const rows = els.chatMsgs.querySelectorAll('.chat-msg[data-msg-id]');
      for (const row of rows) {
        if (row.dataset.msgId !== msg.messageId) continue;
        const textEl = row.querySelector('.chat-msg-text');
        if (textEl) {
          textEl.className = `chat-msg-text${!targetMsg?.attachment && !targetMsg?.forwarded && !targetMsg?.poll ? getEmojiJumboClass(tempObj.text) : ''}`;
          textEl.innerHTML = linkify(tempObj.text);
        }
        const head = row.querySelector('.chat-msg-head');
        if (head && !head.querySelector('.chat-edited-tag')) {
          const et = document.createElement('span');
          et.className = 'chat-edited-tag';
          et.textContent = '(düzenlendi)';
          head.appendChild(et);
        }
        break;
      }
      if (Array.isArray(msg.pinnedMessages)) {
        state.pinnedMessages = msg.pinnedMessages;
        await decryptMessageList(state.groupId, state.pinnedMessages);
        renderPinsUI();
      }
      schedulePcBackupSave();
    } else if (msg.type === 'message-deleted') {
      handleMessageDeleted(msg.messageId, msg.serverId, msg.channelId);
      if (Array.isArray(msg.pinnedMessages) && msg.serverId === state.groupId && msg.channelId === state.activeTextChannelId) {
        state.pinnedMessages = msg.pinnedMessages;
        renderPinsUI();
      }
    } else if (msg.type === 'message-reactions-updated') {
      if (msg.serverId !== state.groupId || msg.channelId !== state.activeTextChannelId) return;
      const targetMsg = state.chatMessages.find((m) => m.id === msg.messageId);
      if (targetMsg) targetMsg.reactions = Array.isArray(msg.reactions) ? msg.reactions : [];
      const rows = els.chatMsgs.querySelectorAll('.chat-msg[data-msg-id]');
      for (const row of rows) {
        if (row.dataset.msgId === msg.messageId) {
          renderMessageReactions(row, targetMsg || { id: msg.messageId, reactions: msg.reactions || [] });
          break;
        }
      }
    } else if (msg.type === 'message-pin-updated') {
      if (msg.serverId !== state.groupId || msg.channelId !== state.activeTextChannelId) return;
      state.pinnedMessages = Array.isArray(msg.pinnedMessages) ? msg.pinnedMessages : [];
      await decryptMessageList(state.groupId, state.pinnedMessages);
      const targetMsg = state.chatMessages.find((m) => m.id === msg.messageId);
      if (targetMsg) targetMsg.pinned = Boolean(msg.pinned);
      const rows = els.chatMsgs.querySelectorAll('.chat-msg[data-msg-id]');
      for (const row of rows) {
        if (row.dataset.msgId === msg.messageId) {
          row.classList.toggle('chat-msg-pinned', Boolean(msg.pinned));
          const head = row.querySelector('.chat-msg-head');
          const existingBadge = head?.querySelector('.chat-pin-badge');
          if (msg.pinned && head && !existingBadge) {
            const pb = document.createElement('span');
            pb.className = 'chat-pin-badge';
            pb.textContent = 'Sabitlendi';
            head.appendChild(pb);
          } else if (!msg.pinned && existingBadge) {
            existingBadge.remove();
          }
          break;
        }
      }
      renderPinsUI();
      showToast(msg.pinned ? 'Mesaj kanala sabitlendi' : 'Mesaj sabitlemesi kaldırıldı', 'success');
    } else if (msg.type === 'saved-messages-updated') {
      state.savedMessages = Array.isArray(msg.savedMessages) ? msg.savedMessages : [];
      await Promise.all(state.savedMessages.map((sm) => decryptMessageInPlace(sm.serverId || state.groupId, sm)));
      renderSavedMessagesUI();
      schedulePcBackupSave(true);
      if (msg.action === 'saved') showToast('Mesaj kaydedilenlere eklendi', 'success');
      else if (msg.action === 'unsaved') showToast('Mesaj kaydedilenlerden çıkarıldı');
    } else if (msg.type === 'forward-ok') {
      showToast(`${msg.serverName || 'Sunucu'} / #${msg.channelName || 'genel'} kanalına iletildi`, 'success');
    } else if (msg.type === 'poll-updated') {
      if (msg.serverId !== state.groupId || msg.channelId !== state.activeTextChannelId) return;
      const targetMsg = state.chatMessages.find((m) => m.id === msg.messageId);
      if (targetMsg) targetMsg.poll = msg.poll;
      const rows = els.chatMsgs.querySelectorAll('.chat-msg[data-msg-id]');
      for (const row of rows) {
        if (row.dataset.msgId === msg.messageId) {
          renderMessagePoll(row, targetMsg || { id: msg.messageId, poll: msg.poll });
          break;
        }
      }
    }
  };

  sock.onclose = (ev) => {
    clearTimeout(tout);
    if (sock !== ws) return;
    ws = null;
    clearInterval(wsPingTimer);
    // Clean up all voice/WebRTC/audio resources on disconnect so zero zombie audio or peers persist!
    if (voiceConn.status === 'connected' && state.voiceServerId && state.activeChannelId) {
      voiceConn.reconnectTarget = { serverId: state.voiceServerId, channelId: state.activeChannelId };
    }
    voiceConn.token++;
    cleanupVoiceSession({ releaseMic: true, resetContext: true, notifyServer: false });
    if (stopRetry || ev?.code === 4001 || ev?.code === 4003) {
      voiceConn.reconnectTarget = null;
      return;
    }
    // İnternet yoksa veya sunucu geçici kapalıysa asla isim ekranına atma — yeniden bağlan!
    scheduleReconnect();
  };
}

async function handleInvalidSession(reason = 'Oturum geçersiz.') {
  connectSeq++;
  clearInterval(wsPingTimer);
  clearTimeout(reconnectTimer);
  leaveVoiceChannel(false);
  state.connectedServer = false;
  state.hasEverConnected = false;
  state.session = null;
  state.servers = [];
  state.groupId = null;
  state.activeTextChannelId = null;
  state.selfId = null;
  state.voiceServerId = null;
  state.voiceServerName = '';
  state.voiceChannelName = '';
  state.members.clear();
  state.registeredMembers.clear();
  state.voicePeers.clear();
  restoreAttemptedForToken = null;
  reconciledServersForToken = null;
  if (ws) {
    const old = ws;
    ws = null;
    old.onopen = old.onmessage = old.onclose = old.onerror = null;
    try { old.close(1000, 'auth-invalid'); } catch {}
  }
  if (mesh) { mesh.destroy(); mesh = null; }
  await clearSecureSession();
  closeSettingsModal();
  closeGroupModal();
  closeInviteModal();
  syncProfileUI(false);
  showScreen('lobby');
  if (reason) showToast(reason, 'error');
}

async function logoutSession() {
  const ok = await openConfirmModal({
    title: 'Oturumdan Çıkış Yap',
    message: 'Hesabından çıkış yapılacak ve kayıtlı şifreli oturum anahtarın bu cihazdan silinecek. Emin misin?',
    confirmText: 'Çıkış Yap',
  });
  if (!ok) return;
  const tok = state.session?.sessionToken;
  if (tok) {
    fetch(`${SERVER_URL}/api/auth/logout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` },
      body: JSON.stringify({ sessionToken: tok }),
    }).catch(() => {});
  }
  await handleInvalidSession('Oturumdan çıkış yapıldı.');
}

// ===================== MEDIA CONTROLS =====================
function toggleMute() {
  if (state.deafened) {
    state.deafened = false;
    state.muted = false;
    audioEngine.setDeafened(false);
    audioEngine.setMuted(false);
    audioEngine.playSound('undeafen');
  } else {
    state.muted = !state.muted;
    audioEngine.setMuted(state.muted);
    audioEngine.playSound(state.muted ? 'mute' : 'unmute');
  }
  const me = state.members.get(state.selfId);
  if (me) { me.muted = state.muted; me.deafened = state.deafened; }
  const vpMe = state.voicePeers.get(state.selfId);
  if (vpMe) { vpMe.muted = state.muted; vpMe.deafened = state.deafened; }
  updateControlsUI();
  sendSelfState();
  renderChannels();
}

function toggleDeafen() {
  state.deafened = !state.deafened;
  audioEngine.setDeafened(state.deafened);
  audioEngine.playSound(state.deafened ? 'deafen' : 'undeafen');
  const me = state.members.get(state.selfId);
  if (me) me.deafened = state.deafened;
  const vpMe = state.voicePeers.get(state.selfId);
  if (vpMe) vpMe.deafened = state.deafened;
  updateControlsUI();
  sendSelfState();
  renderChannels();
}

async function toggleCamera() {
  if (!state.activeChannelId) return;
  if (state.camOn) {
    stopCamera();
    sendSelfState();
    updateControlsUI();
    syncVideoRelaySender();
    renderAll();
    return;
  }
  const q = audioEngine.settings.videoQuality || '720';
  const resMap = {
    480: { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30 } },
    720: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } },
    1080: { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } },
  };
  const vc = { ...(resMap[q] || resMap['720']) };
  if (audioEngine.settings.videoDeviceId !== 'default') vc.deviceId = { ideal: audioEngine.settings.videoDeviceId };
  try {
    state.localCamStream = await navigator.mediaDevices.getUserMedia({ video: vc, audio: false });
    state.camOn = true;
    const me = state.members.get(state.selfId);
    if (me) me.camOn = true;
    mesh?.setCameraStream(state.localCamStream);
    sendSelfState();
    updateControlsUI();
    syncVideoRelaySender();
    renderMembers();
    showToast('Kamera açıldı — önizlemek için soldan kendi adına tıkla', 'success');
  } catch {
    showToast('Kamera açılamadı', 'error');
  }
}

function stopCamera() {
  if (state.localCamStream) {
    state.localCamStream.getTracks().forEach((t) => t.stop());
    state.localCamStream = null;
  }
  state.camOn = false;
  const me = state.members.get(state.selfId);
  if (me) me.camOn = false;
  mesh?.setCameraStream(null);
}

async function toggleScreenShare() {
  if (!state.activeChannelId) return;
  if (state.screenOn) {
    stopScreenShare();
    sendSelfState();
    updateControlsUI();
    syncVideoRelaySender();
    renderAll();
    return;
  }
  try {
    const sq = getScreenQualityProfile(audioEngine.settings.screenQuality);
    const videoConstraints = {
      width: { ideal: sq.w, max: sq.w },
      height: { ideal: sq.h, max: sq.h },
      frameRate: { ideal: sq.fps, max: sq.fps },
    };
    if (isTauri) {
      // Desktop Tauri uses native WASAPI Process-Excluded Loopback (CDS1), which excludes
      // CakmaDC's own voice audio so viewers never hear their own voice echoed back.
      // Do NOT capture un-excluded WebView2 audio via getDisplayMedia/WebRTC P2P.
      state.localScreenStream = await navigator.mediaDevices.getDisplayMedia({
        video: videoConstraints,
        audio: false,
      });
    } else {
      try {
        state.localScreenStream = await navigator.mediaDevices.getDisplayMedia({
          video: videoConstraints,
          audio: {
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
          },
          systemAudio: 'include',
          selfBrowserSurface: 'exclude',
        });
      } catch {
        state.localScreenStream = await navigator.mediaDevices.getDisplayMedia({
          video: videoConstraints,
          audio: true,
        });
      }
    }
    const vt = state.localScreenStream.getVideoTracks()[0];
    if (vt) {
      try { vt.contentHint = 'motion'; } catch {}
      vt.onended = () => {
        stopScreenShare();
        sendSelfState();
        updateControlsUI();
        syncVideoRelaySender();
        renderAll();
      };
    }
    const hasAudio = isTauri ? state.shareSystemAudio : state.localScreenStream.getAudioTracks().length > 0;
    state.screenOn = true;
    const me = state.members.get(state.selfId);
    if (me) me.screenOn = true;
    const vpMe = state.voicePeers.get(state.selfId);
    if (vpMe) vpMe.screenOn = true;
    mesh?.setScreenStream(state.localScreenStream);
    sendSelfState();
    updateControlsUI();
    if (isTauri && state.shareSystemAudio) refreshScreenAudioSources(true);
    syncVideoRelaySender();
    renderMembers();
    showToast(
      hasAudio
        ? 'Ekran paylaşımı (sistem sesi açık) başladı — arkadaşların soldan tıklayıp izleyebilir!'
        : 'Ekran paylaşımı başladı (sistem sesi kapalı — alttaki Sistem Sesi butonundan açabilirsin)',
      'success'
    );
  } catch {}
}

function stopScreenShare() {
  stopSystemAudioCapture();
  state.screenAudioTargetPid = null;
  if (els.screenAudioSrc) els.screenAudioSrc.value = '';
  if (state.localScreenStream) {
    state.localScreenStream.getTracks().forEach((t) => t.stop());
    state.localScreenStream = null;
  }
  state.screenOn = false;
  const me = state.members.get(state.selfId);
  if (me) me.screenOn = false;
  const vpMe = state.voicePeers.get(state.selfId);
  if (vpMe) vpMe.screenOn = false;
  mesh?.setScreenStream(null);
}

function openInviteModal(serverId = null) {
  const sid = serverId || state.groupId;
  if (!sid) return;
  state.inviteModalServerId = sid;
  els.inviteList.innerHTML = '<p class="muted-small">Davet kodları yükleniyor...</p>';
  els.inviteModal.classList.remove('hidden');
  wsSend({ type: 'list-invites', serverId: sid });
}

function closeInviteModal() {
  els.inviteModal.classList.add('hidden');
  state.inviteModalServerId = null;
}

function formatInviteExpiry(expiresAt) {
  if (!expiresAt) return 'Süresiz';
  const diffMs = expiresAt - Date.now();
  if (diffMs <= 0) return 'Süresi dolmuş';
  const mins = Math.ceil(diffMs / 60000);
  if (mins < 60) return `${mins} dk kaldı`;
  const hrs = Math.ceil(mins / 60);
  if (hrs < 48) return `${hrs} saat kaldı`;
  return `${Math.ceil(hrs / 24)} gün kaldı`;
}

function renderInvitesList(serverId, invites, canRevoke) {
  if (state.inviteModalServerId && state.inviteModalServerId !== serverId) return;
  const now = Date.now();
  const activeInvites = (invites || []).filter((i) => {
    const exp = i.expiresAt ?? i.expires_at ?? null;
    return !i.revoked && (!exp || exp > now);
  });
  if (activeInvites.length === 0) {
    els.inviteList.innerHTML = '<p class="muted-small">Aktif davet kodu yok. Yukarıdan yeni bir kod üretebilirsin.</p>';
    return;
  }
  const frag = document.createDocumentFragment();
  for (const inv of activeInvites) {
    const exp = inv.expiresAt ?? inv.expires_at ?? null;
    const row = document.createElement('div');
    row.className = 'invite-item';

    const top = document.createElement('div');
    top.className = 'invite-item-top';
    const pill = document.createElement('span');
    pill.className = 'invite-code-pill';
    pill.textContent = inv.code;
    const meta = document.createElement('span');
    meta.className = 'invite-meta';
    meta.textContent = `${formatInviteExpiry(exp)} • ${inv.uses || 0} kullanım`;
    top.append(pill, meta);

    const actions = document.createElement('div');
    actions.className = 'invite-item-actions';

    const copyCodeBtn = document.createElement('button');
    copyCodeBtn.type = 'button';
    copyCodeBtn.className = 'btn btn-secondary btn-xs';
    copyCodeBtn.textContent = 'Kodu Kopyala';
    copyCodeBtn.addEventListener('click', () => copyText(inv.code, 'Davet kodu kopyalandı!'));

    const copyAppBtn = document.createElement('button');
    copyAppBtn.type = 'button';
    copyAppBtn.className = 'btn btn-primary btn-xs';
    copyAppBtn.textContent = 'Uygulama Linki';
    copyAppBtn.addEventListener('click', () => copyText(`cakmadc://davet/${inv.code}`, 'cakmadc:// davet linki kopyalandı!'));

    const copyWebBtn = document.createElement('button');
    copyWebBtn.type = 'button';
    copyWebBtn.className = 'btn btn-ghost btn-xs';
    copyWebBtn.textContent = 'Web Linki';
    copyWebBtn.addEventListener('click', () => copyText(`${SERVER_URL}/davet/${inv.code}`, 'Web davet linki kopyalandı!'));

    actions.append(copyCodeBtn, copyAppBtn, copyWebBtn);

    if (canRevoke) {
      const revBtn = document.createElement('button');
      revBtn.type = 'button';
      revBtn.className = 'btn btn-danger btn-xs';
      revBtn.textContent = 'İptal Et';
      revBtn.addEventListener('click', () => {
        wsSend({ type: 'revoke-invite', serverId, code: inv.code });
        showToast('Davet kodu iptal edildi');
      });
      actions.appendChild(revBtn);
    }

    row.append(top, actions);
    frag.appendChild(row);
  }
  els.inviteList.replaceChildren(frag);
}

async function copyText(text, successMsg) {
  try {
    await navigator.clipboard.writeText(text);
    showToast(successMsg || 'Kopyalandı!', 'success');
  } catch {
    prompt('Kopyala:', text);
  }
}

async function downloadAttachmentFile(url, filename) {
  if (!url) return;
  const safeName = filename || 'dosya';
  if (isTauri && tauriInvoke) {
    showToast(`İndiriliyor: ${safeName}...`);
    try {
      const savedPath = await tauriInvoke('download_file', { url, filename: safeName });
      const shortName = savedPath.split(/[\\/]/).pop() || safeName;
      showToast(`İndirildi: İndirilenler\\${shortName} (Klasörde görmek için tıkla)`, 'success', () => {
        tauriInvoke('reveal_in_folder', { path: savedPath }).catch(() => {});
      });
    } catch (err) {
      showToast(`İndirilemedi: ${err}`, 'error');
    }
    return;
  }
  try {
    showToast(`İndiriliyor: ${safeName}...`);
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const blob = await res.blob();
    const blobUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = safeName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(blobUrl), 10000);
    showToast(`İndirildi: ${safeName}`, 'success');
  } catch {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}

function openLightbox(src, name, dlUrl) {
  els.lightboxImg.src = src;
  els.lightboxName.textContent = name || 'Resim';
  els.lightboxDl.href = dlUrl || src;
  els.lightboxDl.download = name || 'resim';
  els.lightboxDl.dataset.dlUrl = dlUrl || src;
  els.lightboxDl.dataset.dlName = name || 'resim.png';
  els.lightbox.classList.remove('hidden');
}

function closeLightbox() {
  els.lightbox.classList.add('hidden');
  els.lightboxImg.src = '';
}

// ===================== EMOJI PICKER PANEL =====================
const EMOJI_CATEGORIES = [
  {
    id: 'smileys',
    icon: '😀',
    label: 'Yüzler & Duygular',
    items: [
      ['😀', 'gülümse mutlu smile'], ['😃', 'gül mutlu grin'], ['😄', 'kahkaha gül laugh'], ['😁', 'sırıt grin'],
      ['😆', 'kahkaha xd laugh'], ['😅', 'ter gül sweat'], ['🤣', 'yerlere yat kahkaha rofl'], ['😂', 'ağlayarak gül joy'],
      ['🙂', 'hafif gülümse slight'], ['😉', 'göz kırp wink'], ['😊', 'utangaç mutlu blush'], ['😇', 'melek angel'],
      ['🥰', 'aşık kalp love'], ['😍', 'hayran kalp heart eyes'], ['🤩', 'yıldız harika star'], ['😘', 'öpücük kiss'],
      ['😋', 'lezzetli yum'], ['😛', 'dil çıkar tongue'], ['😜', 'çılgın göz kırp'], ['🤪', 'deli çılgın crazy'],
      ['🤨', 'şüpheli kaş'], ['🧐', 'incele monokl'], ['🤓', 'inek gözlük nerd'], ['😎', 'havalı cool güneş'],
      ['🥳', 'parti kutlama party'], ['😏', 'sinsi smirk'], ['😒', 'bıkkın unamused'], ['😞', 'üzgün sad'],
      ['😔', 'dalgın üzgün pensive'], ['😟', 'endişeli worried'], ['😕', 'kafası karışık confused'], ['🙁', 'somurtkan'],
      ['😣', 'zorlanma'], ['😖', 'sıkıntı'], ['😫', 'yorgun tired'], ['😩', 'bıktım weary'],
      ['🥺', 'yalvaran lütfen please'], ['😢', 'ağlama gözyaşı cry'], ['😭', 'hüngür ağla sob'], ['😤', 'öfke buhar'],
      ['😠', 'kızgın sinir angry'], ['😡', 'çok sinirli rage'], ['🤬', 'küfür sinir'], ['🤯', 'beyin patladı mind blown'],
      ['😳', 'şaşkın utanma flushed'], ['🥵', 'sıcak ter'], ['🥶', 'soğuk donma'], ['😱', 'korku çığlık scream'],
      ['😨', 'korkmuş'], ['😰', 'kaygı'], ['🤔', 'düşün hmm think'], ['🤫', 'sessiz şşş shh'],
      ['🤭', 'kıkırda'], ['🫡', 'selam asker salute'], ['😐', 'ifadesiz'], ['😑', 'bıkkın düz'],
      ['😶', 'sessiz ağızsız'], ['🙄', 'göz devir eye roll'], ['😬', 'gergin grimace'], ['😮', 'şaşkın oha'],
      ['😴', 'uyku uykulu sleep'], ['🤤', 'salya'], ['🤮', 'iğrenç'], ['🤧', 'hapşırık hasta'],
      ['🤒', 'ateş hasta'], ['🤕', 'yaralı'], ['🤡', 'palyaço clown'], ['👻', 'hayalet ghost'],
      ['💀', 'kafatası öldüm skull dead'], ['☠️', 'tehlike kurukafa'], ['👽', 'uzaylı alien'], ['🤖', 'robot bot'],
    ],
  },
  {
    id: 'gestures',
    icon: '👋',
    label: 'El & Hareketler',
    items: [
      ['👋', 'merhaba selam el salla wave hi'], ['🤚', 'el dur'], ['🖐️', 'beş el'], ['✋', 'dur el'],
      ['👌', 'tamam ok mükemmel'], ['🤌', 'şef harika'], ['✌️', 'zafer barış peace'], ['🤞', 'şans dile'],
      ['🤟', 'seni seviyorum rock'], ['🤘', 'rock metal'], ['🤙', 'ara beni shaka'], ['👈', 'sol'],
      ['👉', 'sağ'], ['👆', 'yukarı'], ['👇', 'aşağı'], ['👍', 'beğen evet onay thumbs up'],
      ['👎', 'beğenme hayır thumbs down'], ['✊', 'yumruk'], ['👊', 'yumruk selam brofist'], ['👏', 'alkış tebrik clap'],
      ['🙌', 'yaşasın eller yukarı'], ['🫶', 'el kalp love'], ['🤝', 'el sıkışma anlaşma gg'], ['🙏', 'teşekkür lütfen dua pray'],
      ['💪', 'güçlü kas muscle'], ['🫡', 'emredersiniz selam'], ['👀', 'gözler bak look'], ['🧠', 'beyin zeka brain'],
    ],
  },
  {
    id: 'hearts',
    icon: '❤️',
    label: 'Kalpler & Semboller',
    items: [
      ['❤️', 'kırmızı kalp aşk love heart'], ['🧡', 'turuncu kalp'], ['💛', 'sarı kalp'], ['💚', 'yeşil kalp'],
      ['💙', 'mavi kalp'], ['💜', 'mor kalp'], ['🖤', 'siyah kalp'], ['🤍', 'beyaz kalp'],
      ['💔', 'kırık kalp'], ['❤️‍🔥', 'yanan kalp ateş'], ['💖', 'parlak kalp'], ['💯', 'yüz tam puan 100'],
      ['🔥', 'ateş alev efsane fire lit'], ['✨', 'parıltı yıldız sparkle'], ['⭐', 'yıldız star'], ['🌟', 'parlak yıldız'],
      ['⚡', 'şimşek hızlı lightning'], ['💥', 'patlama boom'], ['💫', 'yıldız'], ['💢', 'sinir'],
      ['✅', 'tik onay ok check'], ['❌', 'çarpı hayır iptal x'], ['❓', 'soru işareti'], ['❗', 'ünlem dikkat'],
      ['⚠️', 'uyarı dikkat'], ['🚫', 'yasak'], ['🔔', 'bildirim zil'], ['📌', 'sabitle pin'],
      ['💬', 'mesaj sohbet'], ['💭', 'düşünce'], ['🎵', 'müzik nota'], ['🎶', 'müzik şarkı'],
    ],
  },
  {
    id: 'gaming',
    icon: '🎮',
    label: 'Oyun & Aktivite',
    items: [
      ['🎮', 'oyun kolu gaming game'], ['🕹️', 'joystick oyun'], ['🎧', 'kulaklık ses müzik'], ['🎤', 'mikrofon ses'],
      ['🖥️', 'bilgisayar ekran pc'], ['⌨️', 'klavye'], ['🖱️', 'mouse fare'], ['📱', 'telefon'],
      ['🏆', 'kupa şampiyon win gg'], ['🥇', 'birinci altın madalya'], ['🥈', 'ikinci gümüş'], ['🥉', 'üçüncü bronz'],
      ['🎯', 'hedef isabet aim'], ['🎲', 'zar şans'], ['♟️', 'satranç'], ['🃏', 'kart joker'],
      ['⚽', 'futbol top'], ['🏀', 'basketbol'], ['🏈', 'amerikan futbolu'], ['🎾', 'tenis'],
      ['🎉', 'parti konfeti kutlama'], ['🎊', 'kutlama'], ['🎁', 'hediye'], ['👑', 'kral taç king'],
      ['🚀', 'roket uçuş rocket'], ['⚔️', 'kılıç savaş'], ['🛡️', 'kalkan savunma'], ['💣', 'bomba'],
      ['🎬', 'film yayın sinema'], ['📺', 'tv yayın'], ['🔊', 'ses açık'], ['🔇', 'sessiz sustur'],
    ],
  },
  {
    id: 'food',
    icon: '🍕',
    label: 'Yiyecek & İçecek',
    items: [
      ['☕', 'kahve çay sıcak coffee'], ['🍵', 'çay yeşil çay tea'], ['🧋', 'boba içecek'], ['🥤', 'kola içecek'],
      ['🍺', 'bira içki'], ['🍻', 'şerefe kutlama'], ['🥂', 'şerefe kadeh'], ['🍷', 'şarap'],
      ['🍕', 'pizza'], ['🍔', 'hamburger burger'], ['🍟', 'patates kızartması'], ['🌭', 'sosisli'],
      ['🌮', 'taco'], ['🌯', 'dürüm kebap'], ['🥙', 'döner pide'], ['🍗', 'tavuk'],
      ['🥩', 'et biftek'], ['🍜', 'noodle makarna çorba'], ['🍣', 'suşi'], ['🍩', 'donut tatlı'],
      ['🍪', 'kurabiye'], ['🎂', 'pasta doğum günü'], ['🍰', 'dilim pasta'], ['🍫', 'çikolata'],
      ['🍿', 'patlamış mısır izle'], ['🍎', 'elma'], ['🍌', 'muz'], ['🍉', 'karpuz'],
    ],
  },
  {
    id: 'nature',
    icon: '🐾',
    label: 'Hayvanlar & Doğa',
    items: [
      ['🐶', 'köpek dog'], ['🐱', 'kedi cat'], ['🦊', 'tilki fox'], ['🐺', 'kurt wolf'],
      ['🦁', 'aslan lion'], ['🐯', 'kaplan'], ['🐻', 'ayı bear'], ['🐼', 'panda'],
      ['🐸', 'kurbağa pepe frog'], ['🐵', 'maymun'], ['🐔', 'tavuk'], ['🐧', 'penguen'],
      ['🦅', 'kartal eagle'], ['🦉', 'baykuş gece'], ['🦆', 'ördek'], ['🐝', 'arı'],
      ['🦋', 'kelebek'], ['🐍', 'yılan'], ['🦈', 'köpekbalığı'], ['🐙', 'ahtapot'],
      ['🌹', 'gül çiçek'], ['🌸', 'çiçek'], ['🍀', 'şans yonca'], ['🌙', 'ay gece'],
      ['☀️', 'güneş'], ['🌈', 'gökkuşağı'], ['❄️', 'kar soğuk'], ['🌊', 'dalga deniz'],
    ],
  },
];

let emojiPickerCategory = 'smileys';
let recentEmojis = (() => {
  try {
    const raw = localStorage.getItem(STORAGE_RECENT_EMOJIS);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.slice(0, 16) : [];
  } catch {
    return [];
  }
})();

function recordRecentEmoji(emoji) {
  recentEmojis = [emoji, ...recentEmojis.filter((e) => e !== emoji)].slice(0, 16);
  try { localStorage.setItem(STORAGE_RECENT_EMOJIS, JSON.stringify(recentEmojis)); } catch {}
}

function insertEmojiIntoChat(emoji) {
  if (state.emojiPickerTargetMsgId) {
    const mid = state.emojiPickerTargetMsgId;
    recordRecentEmoji(emoji);
    closeEmojiPicker();
    wsSend({ type: 'toggle-reaction', messageId: mid, emoji });
    return;
  }
  const input = els.chatIn;
  if (!input) return;
  const start = typeof input.selectionStart === 'number' ? input.selectionStart : input.value.length;
  const end = typeof input.selectionEnd === 'number' ? input.selectionEnd : input.value.length;
  const nextVal = (input.value.slice(0, start) + emoji + input.value.slice(end)).slice(0, 5000);
  input.value = nextVal;
  const nextPos = Math.min(nextVal.length, start + emoji.length);
  input.focus();
  try { input.setSelectionRange(nextPos, nextPos); } catch {}
  recordRecentEmoji(emoji);
  if (emojiPickerCategory === 'recent') renderEmojiGrid();
}

function renderEmojiCategoryBar() {
  const frag = document.createDocumentFragment();
  const cats = [
    { id: 'recent', icon: '🕒', title: 'Son Kullanılanlar' },
    ...EMOJI_CATEGORIES.map((c) => ({ id: c.id, icon: c.icon, title: c.label })),
  ];
  for (const c of cats) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `emoji-cat-btn${emojiPickerCategory === c.id ? ' active' : ''}`;
    btn.innerHTML = twemojiImgHtml(c.icon);
    btn.title = c.title;
    btn.addEventListener('click', () => {
      emojiPickerCategory = c.id;
      els.emojiSearchIn.value = '';
      renderEmojiCategoryBar();
      renderEmojiGrid();
    });
    frag.appendChild(btn);
  }
  els.emojiCatBar.replaceChildren(frag);
}

function renderEmojiGrid() {
  const q = (els.emojiSearchIn?.value || '').trim().toLowerCase();
  const frag = document.createDocumentFragment();

  const appendSection = (title, list) => {
    if (!list || list.length === 0) return;
    const h = document.createElement('div');
    h.className = 'emoji-group-title';
    h.textContent = title;
    const grid = document.createElement('div');
    grid.className = 'emoji-grid';
    for (const entry of list) {
      const ch = Array.isArray(entry) ? entry[0] : entry;
      const kw = Array.isArray(entry) ? entry[1] : '';
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'emoji-item-btn';
      b.innerHTML = twemojiImgHtml(ch);
      if (kw) b.title = kw;
      b.addEventListener('click', () => insertEmojiIntoChat(ch));
      grid.appendChild(b);
    }
    frag.append(h, grid);
  };

  if (q) {
    const matched = [];
    const seen = new Set();
    for (const cat of EMOJI_CATEGORIES) {
      for (const [ch, kw] of cat.items) {
        if (seen.has(ch)) continue;
        if (ch.includes(q) || kw.toLowerCase().includes(q) || cat.label.toLowerCase().includes(q)) {
          seen.add(ch);
          matched.push([ch, kw]);
        }
      }
    }
    if (matched.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'emoji-empty';
      empty.textContent = `"${q}" ile eşleşen emoji bulunamadı.`;
      frag.appendChild(empty);
    } else {
      appendSection(`Arama Sonuçları (${matched.length})`, matched);
    }
  } else if (emojiPickerCategory === 'recent') {
    if (recentEmojis.length > 0) {
      appendSection('Son Kullanılanlar', recentEmojis);
    } else {
      const empty = document.createElement('div');
      empty.className = 'emoji-empty';
      empty.textContent = 'Henüz son kullanılan emojin yok.';
      frag.appendChild(empty);
    }
  } else {
    const cat = EMOJI_CATEGORIES.find((c) => c.id === emojiPickerCategory) || EMOJI_CATEGORIES[0];
    if (cat) appendSection(cat.label, cat.items);
  }

  els.emojiGridWrap.replaceChildren(frag);
  els.emojiGridWrap.scrollTop = 0;
}

function toggleEmojiPicker(forceState = null, reactionTargetMsgId = null) {
  const isHidden = els.emojiPicker.classList.contains('hidden');
  const nextOpen = forceState !== null ? Boolean(forceState) : isHidden;
  if (!nextOpen) {
    closeEmojiPicker();
    return;
  }
  state.emojiPickerTargetMsgId = reactionTargetMsgId;
  if (emojiPickerCategory === 'recent' && recentEmojis.length === 0) {
    emojiPickerCategory = EMOJI_CATEGORIES[0].id;
  }
  els.emojiPicker.classList.remove('hidden');
  els.chatEmojiBtn.classList.toggle('active', !reactionTargetMsgId);
  closeAllContextMenus();
  els.emojiSearchIn.placeholder = reactionTargetMsgId
    ? 'Tepki emojisi ara (ör. gül, kalp, ateş)...'
    : 'Emoji ara (ör. gül, kalp, ateş, oyun)...';
  renderEmojiCategoryBar();
  renderEmojiGrid();
  els.emojiSearchIn.focus();
}

function closeEmojiPicker() {
  state.emojiPickerTargetMsgId = null;
  if (!els.emojiPicker.classList.contains('hidden')) {
    els.emojiPicker.classList.add('hidden');
    els.chatEmojiBtn.classList.remove('active');
  }
  els.emojiGridWrap?.replaceChildren();
  els.emojiCatBar?.replaceChildren();
  if (els.emojiSearchIn) els.emojiSearchIn.value = '';
}

function resolveAttachmentUrl(url) {
  if (!url || typeof url !== 'string') return '';
  const trimmed = url.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (trimmed.startsWith('/api/files/')) return `${getActiveBase()}${trimmed}`;
  return '';
}

async function uploadAndSendFile(file) {
  if (!file || state.uploadingFile || !state.connectedServer || !state.session) return;
  if (file.size > 25 * 1024 * 1024) {
    showToast('Dosya en fazla 25 MB olabilir', 'error');
    return;
  }
  state.uploadingFile = true;
  els.chatFileBtn.disabled = true;
  showToast(`Yükleniyor: ${file.name}...`);
  try {
    const res = await fetch(`${SERVER_URL}/api/upload`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        Authorization: `Bearer ${state.session.sessionToken}`,
        'X-Server-Id': state.groupId,
        'X-File-Name': encodeURIComponent(file.name || 'dosya'),
        'X-File-Type': file.type || 'application/octet-stream',
      },
      body: file,
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.ok) throw new Error(data?.error || 'Yükleme başarısız');
    const caption = els.chatIn.value.trim();
    const replyToId = state.replyingTo?.id || null;
    wsSend({
      type: 'chat',
      channelId: state.activeTextChannelId || 'genel',
      text: caption,
      replyToId,
      attachment: {
        id: data.id,
        url: data.url,
        name: data.name,
        size: data.size,
        mime: data.mime,
        isImage: data.isImage,
      },
    });
    if (caption) els.chatIn.value = '';
    clearReplyTarget();
    audioEngine.playSound('click');
  } catch (err) {
    showToast(err?.message || 'Dosya yüklenemedi', 'error');
  } finally {
    state.uploadingFile = false;
    els.chatFileBtn.disabled = false;
  }
}

function updateHistoryTopMarker() {
  let banner = els.chatMsgs.querySelector('.chat-history-banner');
  const canLoadMore = state.chatWindowStart > 0 || state.hasMoreHistory;
  if (canLoadMore) {
    if (!banner) {
      banner = document.createElement('button');
      banner.type = 'button';
      banner.className = 'chat-history-banner';
      banner.addEventListener('click', requestOlderMessages);
      els.chatMsgs.prepend(banner);
    }
    banner.textContent = state.loadingOlderHistory ? 'Eski mesajlar yükleniyor...' : '↑ Daha eski mesajları yükle';
    banner.disabled = state.loadingOlderHistory;
  } else if (banner) {
    banner.remove();
  }
}

function requestOlderMessages() {
  if (!state.connectedServer || state.loadingOlderHistory) return;
  // First hydrate from in-memory window before querying SQLite
  if (state.chatWindowStart > 0) {
    const nextStart = Math.max(0, state.chatWindowStart - 40);
    const slice = state.chatMessages.slice(nextStart, state.chatWindowStart);
    state.chatWindowStart = nextStart;
    const prevHeight = els.chatMsgs.scrollHeight;
    const oldBanner = els.chatMsgs.querySelector('.chat-history-banner');
    if (oldBanner) oldBanner.remove();
    const frag = document.createDocumentFragment();
    for (const item of slice) frag.appendChild(buildChatRow(item, false));
    els.chatMsgs.prepend(frag);
    updateHistoryTopMarker();
    els.chatMsgs.scrollTop += Math.max(0, els.chatMsgs.scrollHeight - prevHeight);
    return;
  }
  if (!state.hasMoreHistory || state.oldestSeq == null) return;
  state.loadingOlderHistory = true;
  updateHistoryTopMarker();
  wsSend({
    type: 'get-messages',
    serverId: state.groupId,
    channelId: state.activeTextChannelId || 'genel',
    beforeSeq: state.oldestSeq,
    limit: 50,
  });
}

function getDayKey(ts) {
  const d = new Date(ts || Date.now());
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function formatDayDivider(ts) {
  const d = new Date(ts || Date.now());
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const msgStart = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diffDays = Math.round((todayStart - msgStart) / 86400000);
  if (diffDays === 0) return 'Bugün';
  if (diffDays === 1) return 'Dün';
  return d.toLocaleDateString('tr-TR', { day: 'numeric', month: 'long', year: 'numeric' });
}

function formatMessageTimestamp(ts) {
  const d = new Date(ts || Date.now());
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const msgStart = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diffDays = Math.round((todayStart - msgStart) / 86400000);
  const hm = d.toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' });
  const full = d.toLocaleDateString('tr-TR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) + `, ${hm}`;
  let label;
  if (diffDays === 0) label = `Bugün ${hm}`;
  else if (diffDays === 1) label = `Dün ${hm}`;
  else {
    const dd = String(d.getDate()).padStart(2, '0');
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    label = `${dd}.${mm}.${d.getFullYear()} ${hm}`;
  }
  return { label, full };
}

function buildDayDivider(ts) {
  const div = document.createElement('div');
  div.className = 'chat-day-divider';
  div.dataset.dayKey = getDayKey(ts);
  div.innerHTML = `<span>${escapeHtml(formatDayDivider(ts))}</span>`;
  return div;
}

function canDeleteMessage(msg) {
  return Boolean(msg && msg.id && (msg.from === state.selfId || state.isOwner));
}

async function requestDeleteMessage(msg, skipConfirm = false) {
  if (!canDeleteMessage(msg)) return;
  if (!skipConfirm) {
    const ok = await openConfirmModal({
      title: 'Mesajı Sil',
      message: 'Bu mesaj kalıcı olarak silinecek. Emin misin?',
      confirmText: 'Mesajı Sil',
    });
    if (!ok) return;
  }
  wsSend({ type: 'delete-message', messageId: msg.id });
}

function handleMessageDeleted(messageId, serverId, channelId) {
  if (!messageId) return;
  // Also purge from cached PC backup so deleted messages cannot come back on cloud reset
  if (serverId && channelId) {
    const bk = loadPcBackup();
    const key = `${serverId}:${channelId}`;
    if (Array.isArray(bk.messagesByChannel?.[key])) {
      bk.messagesByChannel[key] = bk.messagesByChannel[key].filter((m) => m?.id !== messageId);
      bk.updatedAt = Date.now();
      persistPcBackupObject(bk);
    }
  }
  if (serverId && serverId !== state.groupId) return;
  if (channelId && channelId !== state.activeTextChannelId) return;

  state.seenMsgIds.delete(messageId);
  const idx = state.chatMessages.findIndex((m) => m.id === messageId);
  if (idx !== -1) {
    state.chatMessages.splice(idx, 1);
    if (idx < state.chatWindowStart) {
      state.chatWindowStart = Math.max(0, state.chatWindowStart - 1);
    }
  }

  const rows = els.chatMsgs.querySelectorAll('.chat-msg[data-msg-id]');
  for (const row of rows) {
    if (row.dataset.msgId !== messageId) continue;
    const dayKey = row.dataset.dayKey;
    row.remove();
    if (dayKey) {
      let hasSameDay = false;
      for (const r of els.chatMsgs.querySelectorAll('.chat-msg')) {
        if (r.dataset.dayKey === dayKey) { hasSameDay = true; break; }
      }
      if (!hasSameDay) {
        for (const div of els.chatMsgs.querySelectorAll('.chat-day-divider')) {
          if (div.dataset.dayKey === dayKey) div.remove();
        }
      }
    }
    break;
  }

  if (state.chatMessages.length === 0 && !els.chatMsgs.querySelector('.chat-msg')) {
    state.chatWindowStart = 0;
    if (!state.hasMoreHistory) {
      els.chatMsgs.innerHTML = '<div class="chat-empty">Sohbete hoş geldin. Soldan bir ses kanalına tıklayıp konuşabilir, buradan mesaj, resim veya dosya paylaşabilirsin.</div>';
    }
    updateHistoryTopMarker();
  }
  schedulePcBackupSave(true);
}

function renderMessageReactions(row, msg) {
  const body = row.querySelector('.chat-msg-body');
  if (!body) return;
  let wrap = body.querySelector('.chat-reactions');
  const list = Array.isArray(msg?.reactions) ? msg.reactions : [];
  if (list.length === 0) {
    if (wrap) wrap.remove();
    return;
  }
  if (!wrap) {
    wrap = document.createElement('div');
    wrap.className = 'chat-reactions';
    body.appendChild(wrap);
  }
  const frag = document.createDocumentFragment();
  for (const r of list) {
    const users = Array.isArray(r.users) ? r.users : [];
    const mine = users.includes(state.selfId);
    const pill = document.createElement('button');
    pill.type = 'button';
    pill.className = `chat-react-pill${mine ? ' reacted' : ''}`;
    pill.title = mine ? 'Tepkini kaldır' : 'Tepki ekle';
    pill.innerHTML = `<span>${twemojiImgHtml(r.emoji)}</span><span class="chat-react-count">${r.count || users.length}</span>`;
    pill.addEventListener('click', (e) => {
      e.stopPropagation();
      wsSend({ type: 'toggle-reaction', messageId: msg.id, emoji: r.emoji });
    });
    frag.appendChild(pill);
  }
  wrap.replaceChildren(frag);
}

function buildChatRow(msg, isLive = false) {
  const row = document.createElement('div');
  const mentionedMe = isMessageMentioningSelf(msg);
  row.className = `chat-msg${isLive ? ' chat-msg-new' : ''}${msg.pinned ? ' chat-msg-pinned' : ''}${mentionedMe ? ' chat-msg-mentioned' : ''}`;
  if (msg.id) row.dataset.msgId = msg.id;
  if (msg.from) row.dataset.fromId = msg.from;
  if (typeof msg.seq === 'number') row.dataset.seq = String(msg.seq);
  row.dataset.dayKey = getDayKey(msg.ts);

  // Discord-style Reply Header (curved spine + mini avatar + author + snippet)
  if (msg.replyTo) {
    const rHead = document.createElement('div');
    rHead.className = `chat-reply-header${msg.replyTo.deleted ? ' deleted' : ''}`;
    const spine = document.createElement('span');
    spine.className = 'chat-reply-spine';
    rHead.appendChild(spine);

    if (!msg.replyTo.deleted) {
      const miniAv = document.createElement('div');
      miniAv.className = 'avatar-circle chat-reply-mini-av';
      const replyMember = msg.replyTo.from ? (state.members.get(msg.replyTo.from) || state.registeredMembers.get(msg.replyTo.from)) : null;
      renderAvatar(miniAv, msg.replyTo.name || 'Üye', replyMember?.avatar || msg.replyTo.avatar || '');
      rHead.appendChild(miniAv);
    }

    const rAuthor = document.createElement('span');
    rAuthor.className = 'chat-reply-author';
    rAuthor.textContent = msg.replyTo.name || 'Üye';
    const rText = document.createElement('span');
    rText.className = 'chat-reply-text';
    rText.textContent = msg.replyTo.text || (msg.replyTo.attachmentName ? `Ek: ${msg.replyTo.attachmentName}` : '');
    rHead.append(rAuthor, rText);

    if (!msg.replyTo.deleted && msg.replyTo.id) {
      rHead.title = 'Yanıtlanan mesaja git';
      rHead.addEventListener('click', (e) => {
        e.stopPropagation();
        jumpToMessage(state.groupId, state.activeTextChannelId, msg.replyTo.id);
      });
    }
    row.appendChild(rHead);
  }

  const mainRow = document.createElement('div');
  mainRow.className = 'chat-msg-main';

  const av = document.createElement('div');
  av.className = 'avatar-circle avatar-sm';
  // Check BOTH online members AND offline registeredMembers so offline user's avatar never disappears!
  const liveMember = msg.from ? (state.members.get(msg.from) || state.registeredMembers.get(msg.from)) : null;
  renderAvatar(av, msg.name, liveMember?.avatar || msg.avatar || '');

  const body = document.createElement('div');
  body.className = 'chat-msg-body';

  const { label: timeLabel, full: timeFull } = formatMessageTimestamp(msg.ts);
  const head = document.createElement('div');
  head.className = 'chat-msg-head';
  const editedHtml = msg.editedAt ? `<span class="chat-edited-tag" title="Düzenlendi: ${escapeHtml(formatMessageTimestamp(msg.editedAt).full)}">(düzenlendi)</span>` : '';
  head.innerHTML = `<span class="chat-msg-name">${escapeHtml(msg.name)}</span><span class="chat-msg-time" title="${escapeHtml(timeFull)}">${escapeHtml(timeLabel)}</span>${editedHtml}${msg.pinned ? '<span class="chat-pin-badge">Sabitlendi</span>' : ''}`;
  body.appendChild(head);

  const appendAttachmentTo = (targetEl) => {
    if (!msg.attachment || !msg.attachment.url) return;
    const att = msg.attachment;
    const fullUrl = resolveAttachmentUrl(att.url);
    if (!fullUrl) return;
    const dlUrl = `${fullUrl}${fullUrl.includes('?') ? '&' : '?'}dl=1`;
    if (att.isImage) {
      const img = document.createElement('img');
      img.className = 'chat-attach-img';
      img.src = fullUrl;
      img.alt = att.name || 'Resim';
      img.loading = 'lazy';
      img.decoding = 'async';
      img.addEventListener('load', () => {
        if (els.chatMsgs.querySelector('.chat-unread-divider')) return;
        const nearBottom = els.chatMsgs.scrollHeight - els.chatMsgs.scrollTop - els.chatMsgs.clientHeight < 360;
        if (nearBottom) els.chatMsgs.scrollTop = els.chatMsgs.scrollHeight;
      });
      img.addEventListener('click', () => openLightbox(fullUrl, att.name, dlUrl));
      targetEl.appendChild(img);
    } else {
      const card = document.createElement('div');
      card.className = 'chat-file-card';
      card.innerHTML = `
        <span class="chat-file-ext">${escapeHtml(fileExtLabel(att.name))}</span>
        <div class="chat-file-meta">
          <span class="chat-file-name" title="${escapeHtml(att.name)}">${escapeHtml(att.name)}</span>
          <span class="chat-file-size">${formatFileSize(att.size)}</span>
        </div>
        <a class="chat-file-dl" href="${escapeHtml(dlUrl)}" download="${escapeHtml(att.name)}">İndir</a>`;
      const dlLink = card.querySelector('.chat-file-dl');
      if (dlLink) {
        dlLink.addEventListener('click', (e) => {
          e.preventDefault();
          downloadAttachmentFile(dlUrl, att.name || 'dosya');
        });
      }
      targetEl.appendChild(card);
    }
  };

  if (msg.forwarded) {
    if (msg.forwarded.note) {
      const noteEl = document.createElement('div');
      noteEl.className = 'chat-fwd-note';
      noteEl.innerHTML = linkify(msg.forwarded.note);
      body.appendChild(noteEl);
    }
    const fwdCard = document.createElement('div');
    fwdCard.className = 'chat-fwd-card';
    const fwdLbl = document.createElement('div');
    fwdLbl.className = 'chat-fwd-label';
    fwdLbl.innerHTML = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 14 20 9 15 4"/><path d="M4 20v-7a4 4 0 0 1 4-4h12"/></svg><span>İletildi</span>`;
    fwdCard.appendChild(fwdLbl);
    if (msg.text) {
      const textEl = document.createElement('div');
      textEl.className = 'chat-msg-text';
      textEl.innerHTML = linkify(msg.text);
      fwdCard.appendChild(textEl);
    }
    appendAttachmentTo(fwdCard);
    const fwdMeta = document.createElement('div');
    fwdMeta.className = 'chat-fwd-meta';
    const srcParts = [
      msg.forwarded.authorName,
      msg.forwarded.serverName ? `${msg.forwarded.serverName} / #${msg.forwarded.channelName || 'genel'}` : '',
      msg.forwarded.originalTs ? formatFullDateTr(msg.forwarded.originalTs) : '',
    ].filter(Boolean);
    fwdMeta.textContent = srcParts.join(' • ');
    fwdCard.appendChild(fwdMeta);
    body.appendChild(fwdCard);
  } else {
    if (msg.text) {
      const textEl = document.createElement('div');
      const jumboCls = !msg.attachment && !msg.poll ? getEmojiJumboClass(msg.text) : '';
      textEl.className = `chat-msg-text${jumboCls}`;
      textEl.innerHTML = linkify(msg.text);
      body.appendChild(textEl);
    }
    appendAttachmentTo(body);
  }

  mainRow.append(av, body);
  row.appendChild(mainRow);
  if (msg.poll) renderMessagePoll(row, msg);
  renderMessageReactions(row, msg);

  if (msg.id) {
    const actions = document.createElement('div');
    actions.className = 'chat-msg-actions';
    const moreBtn = document.createElement('button');
    moreBtn.type = 'button';
    moreBtn.className = 'chat-msg-more-btn';
    moreBtn.title = 'Mesaj seçenekleri';
    moreBtn.setAttribute('aria-label', 'Mesaj seçenekleri');
    moreBtn.innerHTML = ICONS.moreDots;
    moreBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      openMessageContextMenu(e, msg, row);
    });
    actions.appendChild(moreBtn);
    row.appendChild(actions);

    // Double-click left mouse button on message directly starts replying!
    row.addEventListener('dblclick', (e) => {
      if (e.button !== 0) return;
      if (e.target.closest('a, button, img, .chat-react-pill, .chat-reply-header, .chat-msg-actions, .chat-poll-opt')) return;
      window.getSelection?.()?.removeAllRanges?.();
      startReplyingTo(msg);
    });
  }

  if (msg.from && msg.from !== state.selfId) {
    row.addEventListener('contextmenu', (e) => {
      const m = state.members.get(msg.from) || state.registeredMembers.get(msg.from) || { id: msg.from, name: msg.name, avatar: msg.avatar };
      openUserContextMenu(e, m, row);
    });
  } else if (msg.id) {
    row.addEventListener('contextmenu', (e) => openMessageContextMenu(e, msg, row));
  }
  return row;
}

function renderChatHistory(skipAutoScroll = false) {
  els.chatMsgs.innerHTML = '';
  state.seenMsgIds.clear();
  if (!state.chatMessages || state.chatMessages.length === 0) {
    state.chatWindowStart = 0;
    els.chatMsgs.innerHTML = '<div class="chat-empty">Sohbete hoş geldin. Soldan bir ses kanalına tıklayıp konuşabilir, buradan mesaj, resim veya dosya paylaşabilirsin.</div>';
    return;
  }
  const deduped = [];
  for (const item of state.chatMessages) {
    if (item.id && state.seenMsgIds.has(item.id)) continue;
    if (item.id) state.seenMsgIds.add(item.id);
    if (typeof item.seq === 'number') {
      if (state.oldestSeq == null || item.seq < state.oldestSeq) state.oldestSeq = item.seq;
      if (state.latestSeq == null || item.seq > state.latestSeq) state.latestSeq = item.seq;
    }
    deduped.push(item);
  }
  state.chatMessages = deduped;
  const firstUnreadIdx = state.firstUnreadMsgId
    ? deduped.findIndex((m) => m.id === state.firstUnreadMsgId)
    : (state.resumeAfterSeq !== null
        ? deduped.findIndex((m) => typeof m.seq === 'number' && m.seq > state.resumeAfterSeq && m.from !== state.selfId)
        : -1);
  state.chatWindowStart = firstUnreadIdx !== -1
    ? Math.max(0, Math.min(firstUnreadIdx - 12, deduped.length - MAX_CHAT_DOM))
    : Math.max(0, deduped.length - MAX_CHAT_DOM);
  const frag = document.createDocumentFragment();
  let lastDayKey = null;
  let unreadDividerInserted = false;
  const resumeSeq = state.resumeAfterSeq;
  for (let i = state.chatWindowStart; i < deduped.length; i++) {
    const item = deduped[i];
    const dk = getDayKey(item.ts);
    if (dk !== lastDayKey) {
      frag.appendChild(buildDayDivider(item.ts));
      lastDayKey = dk;
    }
    const isFirstUnread = state.firstUnreadMsgId
      ? item.id === state.firstUnreadMsgId
      : (resumeSeq !== null && typeof item.seq === 'number' && item.seq > resumeSeq && item.from !== state.selfId);
    if (!unreadDividerInserted && isFirstUnread) {
      const uDiv = document.createElement('div');
      uDiv.className = 'chat-unread-divider';
      uDiv.innerHTML = '<span>YENİ MESAJLAR</span>';
      frag.appendChild(uDiv);
      unreadDividerInserted = true;
    }
    frag.appendChild(buildChatRow(item, false));
  }
  els.chatMsgs.appendChild(frag);
  updateHistoryTopMarker();
  if (!skipAutoScroll) positionChatScrollAfterRender();
}

let readProgressRaf = 0;
function updateReadProgressFromViewport() {
  if (!state.groupId || !state.activeTextChannelId) return;
  if (state.appHidden || document.hidden || !state.windowFocused) return;
  const el = els.chatMsgs;
  if (!el || el.clientHeight <= 0) return;
  const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  if (nearBottom) {
    const lastMsg = state.chatMessages[state.chatMessages.length - 1];
    const seq = lastMsg?.seq ?? state.latestSeq ?? 0;
    markChannelRead(state.groupId, state.activeTextChannelId, seq, true, lastMsg?.id || null);
    state.resumeAfterSeq = seq;
    state.firstUnreadMsgId = null;
    clearChannelUnread(state.groupId, state.activeTextChannelId);
    return;
  }
  const elRect = el.getBoundingClientRect();
  const visibleBottomY = elRect.bottom + 12;
  let maxVisibleSeq = -1;
  let maxVisibleId = null;
  const rows = el.querySelectorAll('.chat-msg[data-seq]');
  for (const row of rows) {
    const rRect = row.getBoundingClientRect();
    if (rRect.top + Math.min(rRect.height, 32) <= visibleBottomY) {
      const s = Number(row.dataset.seq);
      if (Number.isFinite(s) && s > maxVisibleSeq) {
        maxVisibleSeq = s;
        maxVisibleId = row.dataset.msgId || null;
      }
    }
  }
  if (maxVisibleSeq >= 0) {
    const prev = getLastReadSeq(state.groupId, state.activeTextChannelId);
    if (prev === null || maxVisibleSeq > prev) {
      markChannelRead(state.groupId, state.activeTextChannelId, maxVisibleSeq, true, maxVisibleId);
      const remaining = state.chatMessages.filter(
        (m) => typeof m.seq === 'number' && m.seq > maxVisibleSeq && m.from !== state.selfId
      ).length;
      const key = `${state.groupId}:${state.activeTextChannelId}`;
      if (remaining === 0) {
        state.firstUnreadMsgId = null;
        clearChannelUnread(state.groupId, state.activeTextChannelId);
      } else {
        const cur = state.unreadByChannel.get(key) || { count: remaining, mentions: 0 };
        cur.count = remaining;
        state.unreadByChannel.set(key, cur);
        renderGroupRail();
        renderTextChannels();
      }
    }
  }
}

function positionChatScrollAfterRender() {
  const unreadDiv = els.chatMsgs.querySelector('.chat-unread-divider');
  if (unreadDiv) {
    const alignToUnread = () => {
      const el = els.chatMsgs;
      const div = el?.querySelector('.chat-unread-divider');
      if (!el || !div) return;
      const elRect = el.getBoundingClientRect();
      const divRect = div.getBoundingClientRect();
      const targetTop = Math.max(0, el.scrollTop + (divRect.top - elRect.top) - 36);
      el.scrollTop = targetTop;
    };
    alignToUnread();
    requestAnimationFrame(() => {
      alignToUnread();
      requestAnimationFrame(() => {
        alignToUnread();
        setTimeout(() => updateReadProgressFromViewport(), 450);
      });
    });
  } else {
    scrollChatToBottom();
    if (state.groupId && state.activeTextChannelId) {
      const lastMsg = state.chatMessages[state.chatMessages.length - 1];
      const seq = lastMsg?.seq ?? state.latestSeq ?? 0;
      markChannelRead(state.groupId, state.activeTextChannelId, seq, true, lastMsg?.id || null);
      state.resumeAfterSeq = seq;
      state.firstUnreadMsgId = null;
      clearChannelUnread(state.groupId, state.activeTextChannelId);
    }
  }
}

function prependOlderMessages(olderList, hasMore, newOldestSeq) {
  state.hasMoreHistory = hasMore;
  if (typeof newOldestSeq === 'number') {
    state.oldestSeq = state.oldestSeq == null ? newOldestSeq : Math.min(state.oldestSeq, newOldestSeq);
  }
  const prevHeight = els.chatMsgs.scrollHeight;
  const oldBanner = els.chatMsgs.querySelector('.chat-history-banner');
  if (oldBanner) oldBanner.remove();

  const frag = document.createDocumentFragment();
  const added = [];
  let prevDayKey = null;
  for (const item of olderList) {
    if (item.id && state.seenMsgIds.has(item.id)) continue;
    if (item.id) state.seenMsgIds.add(item.id);
    added.push(item);
    const dk = getDayKey(item.ts);
    if (dk !== prevDayKey) {
      frag.appendChild(buildDayDivider(item.ts));
      prevDayKey = dk;
    }
    frag.appendChild(buildChatRow(item, false));
  }
  if (added.length > 0) {
    const firstExistingDiv = els.chatMsgs.querySelector('.chat-day-divider');
    if (firstExistingDiv && prevDayKey && firstExistingDiv.dataset.dayKey === prevDayKey) {
      firstExistingDiv.remove();
    }
    state.chatMessages = [...added, ...state.chatMessages];
    els.chatMsgs.prepend(frag);
  }
  updateHistoryTopMarker();
  els.chatMsgs.scrollTop += Math.max(0, els.chatMsgs.scrollHeight - prevHeight);
}

function appendChat(msg, isLive = false) {
  if (!msg) return;
  if (msg.id && state.seenMsgIds.has(msg.id)) return;
  if (msg.id) state.seenMsgIds.add(msg.id);
  if (typeof msg.seq === 'number') {
    if (state.oldestSeq == null || msg.seq < state.oldestSeq) state.oldestSeq = msg.seq;
    if (state.latestSeq == null || msg.seq > state.latestSeq) state.latestSeq = msg.seq;
  }
  state.chatMessages.push(msg);
  const empty = els.chatMsgs.querySelector('.chat-empty');
  if (empty) empty.remove();
  const nearBottom = els.chatMsgs.scrollHeight - els.chatMsgs.scrollTop - els.chatMsgs.clientHeight < 140;
  const msgDayKey = getDayKey(msg.ts);
  const lastRow = els.chatMsgs.querySelector('.chat-msg:last-of-type');
  if (!lastRow || lastRow.dataset.dayKey !== msgDayKey) {
    els.chatMsgs.appendChild(buildDayDivider(msg.ts));
  }
  els.chatMsgs.appendChild(buildChatRow(msg, isLive));
  if (nearBottom) {
    const rendered = els.chatMsgs.querySelectorAll('.chat-msg');
    const excess = rendered.length - MAX_CHAT_DOM;
    if (excess > 0) {
      for (let i = 0; i < excess; i++) rendered[i].remove();
      state.chatWindowStart = Math.min(state.chatMessages.length, state.chatWindowStart + excess);
      updateHistoryTopMarker();
    }
    els.chatMsgs.scrollTop = els.chatMsgs.scrollHeight;
  }
}

// ===================== GROUP MODAL =====================
function openGroupModal(tab = 'create') {
  state.newGroupIconData = '';
  els.newGrpNameIn.value = '';
  els.joinGrpLinkIn.value = '';
  renderAvatar(els.newGrpIconPrev, 'G', '');
  els.groupModal.classList.remove('hidden');
  switchGroupTab(tab);
}

function closeGroupModal() {
  els.groupModal.classList.add('hidden');
}

function switchGroupTab(t) {
  document.querySelectorAll('#group-modal-tabs .tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.gtab === t));
  document.getElementById('gtab-create').classList.toggle('active', t === 'create');
  document.getElementById('gtab-join').classList.toggle('active', t === 'join');
}

// ===================== SETTINGS MODAL =====================
async function populateDevices() {
  const { inputs, outputs, cameras } = await audioEngine.listDevices();
  const fill = (sel, list, cur, lbl) => {
    sel.innerHTML = `<option value="default">Varsayılan ${lbl}</option>`;
    list.forEach((d, i) => {
      if (!d.deviceId || d.deviceId === 'default') return;
      const o = document.createElement('option');
      o.value = d.deviceId;
      o.textContent = d.label || `${lbl} ${i + 1}`;
      sel.appendChild(o);
    });
    sel.value = cur || 'default';
    if (!sel.value) sel.value = 'default';
  };
  fill(els.setInDev, inputs, audioEngine.settings.inputDeviceId, 'Mikrofon');
  fill(els.setOutDev, outputs, audioEngine.settings.outputDeviceId, 'Hoparlör');
  fill(els.setVidDev, cameras, audioEngine.settings.videoDeviceId, 'Kamera');
}

// ===================== KEYBINDS (IN-APP + WINDOWS GLOBAL, KEYBOARD + MOUSE) =====================
const MODIFIER_CODES = new Set(['ControlLeft', 'ControlRight', 'ShiftLeft', 'ShiftRight', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight']);

function mouseButtonToCode(button) {
  if (button === 0) return 'MouseLeft';
  if (button === 1) return 'MouseMiddle';
  if (button === 2) return 'MouseRight';
  if (button === 3) return 'Mouse4';
  if (button === 4) return 'Mouse5';
  return null;
}

function formatMouseCode(code) {
  if (code === 'MouseLeft') return 'Mouse Sol';
  if (code === 'MouseMiddle') return 'Mouse Orta';
  if (code === 'MouseRight') return 'Mouse Sağ';
  if (code === 'Mouse4') return 'Mouse 4 (Geri)';
  if (code === 'Mouse5') return 'Mouse 5 (İleri)';
  return code;
}

function formatKeyCode(code, key) {
  if (code.startsWith('Mouse')) return formatMouseCode(code);
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code.startsWith('Numpad')) return 'Num ' + code.slice(6);
  if (code === 'Space') return 'Space';
  if (/^F\d{1,2}$/.test(code)) return code;
  if (key && key.length === 1) return key.toUpperCase();
  return code;
}

function eventToKeybind(e) {
  if (MODIFIER_CODES.has(e.code)) return null;
  const partsLabel = [];
  const partsAccel = [];
  if (e.ctrlKey) { partsLabel.push('Ctrl'); partsAccel.push('Control'); }
  if (e.altKey) { partsLabel.push('Alt'); partsAccel.push('Alt'); }
  if (e.shiftKey) { partsLabel.push('Shift'); partsAccel.push('Shift'); }
  const pretty = formatKeyCode(e.code, e.key);
  partsLabel.push(pretty);
  partsAccel.push(e.code);
  return {
    code: e.code,
    ctrl: e.ctrlKey,
    alt: e.altKey,
    shift: e.shiftKey,
    label: partsLabel.join(' + '),
    accel: partsAccel.join('+'),
  };
}

function mouseEventToKeybind(e) {
  const code = mouseButtonToCode(e.button);
  if (!code) return null;
  // Plain Left Click (without Ctrl/Alt/Shift) shouldn't trap normal clicking
  if (code === 'MouseLeft' && !e.ctrlKey && !e.altKey && !e.shiftKey) return null;
  const partsLabel = [];
  const partsAccel = [];
  if (e.ctrlKey) { partsLabel.push('Ctrl'); partsAccel.push('Control'); }
  if (e.altKey) { partsLabel.push('Alt'); partsAccel.push('Alt'); }
  if (e.shiftKey) { partsLabel.push('Shift'); partsAccel.push('Shift'); }
  partsLabel.push(formatMouseCode(code));
  partsAccel.push(code);
  return {
    code,
    ctrl: e.ctrlKey,
    alt: e.altKey,
    shift: e.shiftKey,
    label: partsLabel.join(' + '),
    accel: partsAccel.join('+'),
  };
}

function keybindMatchesEvent(kb, e) {
  if (!kb || !kb.code) return false;
  return e.code === kb.code && Boolean(kb.ctrl) === e.ctrlKey && Boolean(kb.alt) === e.altKey && Boolean(kb.shift) === e.shiftKey;
}

function keybindMatchesMouseEvent(kb, e) {
  if (!kb || !kb.code || !kb.code.startsWith('Mouse')) return false;
  const code = mouseButtonToCode(e.button);
  if (!code) return false;
  return code === kb.code && Boolean(kb.ctrl) === e.ctrlKey && Boolean(kb.alt) === e.altKey && Boolean(kb.shift) === e.shiftKey;
}

function isMouseCodeBound(code) {
  if (!code || !code.startsWith('Mouse')) return false;
  if (audioEngine.settings.inputMode === 'ptt' && audioEngine.settings.pttKey === code) return true;
  const kbs = audioEngine.settings.keybinds || {};
  return Object.values(kbs).some((kb) => kb && kb.code === code);
}

function runShortcutAction(action) {
  if (!state.connectedServer) return;
  if (action === 'mute' || action === 'toggle-mute') toggleMute();
  else if (action === 'deafen' || action === 'toggle-deafen') toggleDeafen();
  else if (action === 'disconnect') leaveVoiceChannel(true);
  else if (action === 'camera') toggleCamera();
  else if (action === 'screen') toggleScreenShare();
}

async function syncGlobalShortcutsToDesktop() {
  if (!isTauri) return;
  const kbs = audioEngine.settings.keybinds || {};
  const pairs = [];
  for (const [act, kb] of Object.entries(kbs)) {
    if (kb && kb.accel) pairs.push([act, kb.accel]);
  }
  try {
    const failed = await tauriInvoke('set_global_shortcuts', { bindings: pairs });
    if (Array.isArray(failed) && failed.length > 0) {
      showToast('Bazı kısayol tuşları sistem tarafından ayrılmış', 'error');
    }
  } catch {}
  try {
    const pttCode = audioEngine.settings.inputMode === 'ptt' ? (audioEngine.settings.pttKey || null) : null;
    await tauriInvoke('set_global_ptt', { code: pttCode });
  } catch {}
}

function renderKeybindsUI() {
  const kbs = audioEngine.settings.keybinds || {};
  document.querySelectorAll('.kb-btn[data-kb]').forEach((btn) => {
    const act = btn.dataset.kb;
    const kb = kbs[act];
    const isRec = state.recordingKeybindAction === act;
    btn.classList.toggle('recording', isRec);
    btn.classList.toggle('empty', !isRec && !kb);
    btn.textContent = isRec ? 'Tuş veya mouse...' : kb ? kb.label : 'Tuş Ata';
    const clr = document.querySelector(`.kb-clear-btn[data-kb-clear="${act}"]`);
    if (clr) clr.classList.toggle('hidden', !kb);
  });
  els.btnMute.title = `Mikrofon${kbs.mute ? ` (${kbs.mute.label})` : ''}`;
  els.btnDeafen.title = `Sağırlaştır${kbs.deafen ? ` (${kbs.deafen.label})` : ''}`;
}

function syncSettingsUI() {
  const s = audioEngine.settings;
  els.setInVol.value = s.inputVolume; els.valInVol.textContent = `${s.inputVolume}%`;
  els.setOutVol.value = s.outputVolume; els.valOutVol.textContent = `${s.outputVolume}%`;
  els.setNsMode.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.value === s.noiseSuppressionMode));
  els.setInMode.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.value === s.inputMode));
  els.vadOpts.classList.toggle('hidden', s.inputMode !== 'vad');
  els.pttOpts.classList.toggle('hidden', s.inputMode !== 'ptt');
  els.setVadAuto.checked = s.vadAuto;
  els.vadManWrap.classList.toggle('hidden', s.vadAuto);
  els.setVadThr.value = s.vadThresholdDb; els.valVadThr.textContent = `${s.vadThresholdDb} dB`;
  els.btnRecPtt.textContent = `Tuş: ${s.pttKeyLabel || s.pttKey}`;
  els.setPttRel.value = s.pttReleaseMs; els.valPttRel.textContent = `${s.pttReleaseMs} ms`;
  els.setEcho.checked = s.echoCancellation;
  els.setAgc.checked = s.autoGainControl;
  els.setSfx.checked = s.soundEffects;
  const sv = s.sfxVolume ?? 100;
  els.setSfxVol.value = String(sv);
  els.valSfxVol.textContent = `${sv}%`;
  els.sfxVolWrap.classList.toggle('hidden', !s.soundEffects);
  els.setBitrate.value = String(s.audioBitrate);
  els.setVidQ.value = String(s.videoQuality);
  els.setScreenQ.value = s.screenQuality || '720_30';
  if (els.streamQualityQuick) els.streamQualityQuick.value = els.setScreenQ.value;
  if (els.setNotifyMode) {
    const nm = s.desktopNotifyMode || 'mentions';
    els.setNotifyMode.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.value === nm));
  }
  els.setChatSounds.checked = Boolean(s.chatSounds);
  els.setJoinMuted.checked = Boolean(s.joinMuted);
  if (isTauri) {
    if (els.rowGameActivity) {
      els.rowGameActivity.classList.remove('hidden');
      els.setGameActivity.checked = s.shareGameActivity !== false;
    }
    els.rowCloseToTray.classList.remove('hidden');
    els.setCloseToTray.checked = s.closeToTray !== false;
  }
  renderKeybindsUI();
  updateControlsUI();
}

async function applySetting(p) {
  const prevBr = audioEngine.settings.audioBitrate;
  const newTr = await audioEngine.updateSettings(p);
  saveJson(STORAGE_SETTINGS, audioEngine.settings);
  syncSettingsUI();
  if (newTr && mesh) await mesh.replaceAudioTrack(newTr);
  if (p.audioBitrate && p.audioBitrate !== prevBr && mesh) await mesh.renegotiateAll();
}

async function openSettingsModal(tab = 'audio') {
  els.modal.classList.remove('hidden');
  switchTab(tab);
  syncSettingsUI();
  syncProfileUI();
  if (!audioEngine.rawMicStream) {
    try { await audioEngine.initMicrophone(); state.micReady = true; } catch {}
  }
  audioEngine.setMeterActive(true);
  await populateDevices();
}

async function refreshResourceUsage() {
  if (!isTauri || els.modal.classList.contains('hidden')) return;
  try {
    const snap = await tauriInvoke('get_resource_usage');
    if (!snap) return;
    els.resTotalRam.textContent = `${Number(snap.totalRamMb || 0).toFixed(1)} MB`;
    els.resTotalCpu.textContent = `%${Number(snap.totalCpuPct || 0).toFixed(1)}`;
    els.resCoresSub.textContent = `${snap.logicalCores || 1} mantıksal çekirdek`;
    els.resProcCount.textContent = `${snap.processCount || 0} süreç`;
    const frag = document.createDocumentFragment();
    for (const p of snap.processes || []) {
      const row = document.createElement('div');
      row.className = 'res-proc-row';
      row.innerHTML = `
        <div class="res-proc-role"><strong>${escapeHtml(p.role)}</strong><small>${escapeHtml(p.name)}</small></div>
        <span>${p.pid}</span>
        <span>${Number(p.ramMb || 0).toFixed(1)} MB</span>
        <span>%${Number(p.cpuPct || 0).toFixed(1)}</span>`;
      frag.appendChild(row);
    }
    els.resProcList.replaceChildren(frag);
  } catch {}
}

function startResourcePolling() {
  if (!isTauri) return;
  stopResourcePolling();
  refreshResourceUsage();
  resourcePollTimer = setInterval(refreshResourceUsage, 2000);
}

function stopResourcePolling() {
  if (resourcePollTimer) {
    clearInterval(resourcePollTimer);
    resourcePollTimer = null;
  }
}

function closeSettingsModal() {
  stopResourcePolling();
  els.modal.classList.add('hidden');
  const wasRecording = Boolean(state.recordingPttKey || state.recordingKeybindAction);
  state.recordingPttKey = false;
  state.recordingKeybindAction = null;
  if (wasRecording) {
    syncGlobalShortcutsToDesktop();
  }
  if (audioEngine.isTestingMic) {
    audioEngine.setTestLoopback(false);
    els.btnMicTest.textContent = 'Testi Başlat';
    els.btnMicTest.classList.remove('btn-primary');
    els.btnMicTest.classList.add('btn-secondary');
  }
  stopVidPrev();
  if (!state.activeChannelId) {
    audioEngine.releaseMicrophone();
    state.micReady = false;
  }
}

function switchTab(t) {
  document.querySelectorAll('#settings-modal .tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === t));
  document.querySelectorAll('#settings-modal .tab-panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${t}`));
  if (t !== 'video') stopVidPrev();
  if (t === 'resources') startResourcePolling();
  else stopResourcePolling();
}

function stopVidPrev() {
  if (state.previewCamStream) {
    state.previewCamStream.getTracks().forEach((t) => t.stop());
    state.previewCamStream = null;
  }
  els.vidPrev.srcObject = null;
  els.vidPh.classList.remove('hidden');
  els.btnVidPrev.textContent = 'Kamerayı Test Et';
}

async function initDesktop() {
  if (!isTauri) return;
  document.body.classList.add('is-desktop');
  els.tb.classList.remove('hidden');
  els.tabBtnRes.classList.remove('hidden');
  els.tbMin.addEventListener('click', () => tauriInvoke('win_minimize'));
  els.tbMax.addEventListener('click', () => tauriInvoke('win_toggle_maximize'));
  els.tbClose.addEventListener('click', () => tauriInvoke('win_hide_to_tray'));

  if (tauriListen) {
    tauriListen('global-action', (ev) => runShortcutAction(ev.payload));
    tauriListen('global-ptt', (ev) => audioEngine.setExternalPttPressed(Boolean(ev.payload)));
    tauriListen('deep-link-invite', (ev) => handleIncomingInviteCode(ev.payload));
    tauriListen('window-visibility', (ev) => {
      const visible = Boolean(ev.payload);
      setAppHidden(!visible);
      if (visible) {
        state.windowFocused = true;
        updateReadProgressFromViewport();
      }
    });
    tauriListen('window-focus', (ev) => {
      state.windowFocused = Boolean(ev.payload);
      if (state.windowFocused) {
        updateReadProgressFromViewport();
      }
    });
    tauriListen('system-audio-status', (ev) => {
      const mode = ev?.payload?.mode;
      if (mode === 'legacy' && !state.legacyAudioWarned) {
        state.legacyAudioWarned = true;
        showToast('Eski Windows sürümü: uygulama bazlı ses ayrımı desteklenmiyor, yankı önlemek için kulaklık önerilir', 'warn');
      }
    });
    tauriListen('system-audio-frame', (ev) => {
      if (!state.screenOn || !state.shareSystemAudio || state.streamWatcherCount <= 0) return;
      if (!ws || ws.readyState !== WebSocket.OPEN || ws.bufferedAmount >= 196608) return;
      const b64 = typeof ev.payload === 'string' ? ev.payload : '';
      if (!b64) return;
      try {
        const binStr = atob(b64);
        const bytes = new Uint8Array(binStr.length);
        for (let i = 0; i < binStr.length; i++) bytes[i] = binStr.charCodeAt(i);
        ws.send(bytes.buffer);
      } catch {}
    });
  }
  await tauriInvoke('set_close_to_tray', { enabled: audioEngine.settings.closeToTray !== false }).catch(() => {});
  await syncGlobalShortcutsToDesktop();

  try {
    const initialInvite = await tauriInvoke('take_pending_invite');
    if (initialInvite) {
      const code = parseInviteCode(initialInvite);
      if (code) state.pendingInviteCode = code;
    }
  } catch {}
}

function bindEvents() {
  audioEngine.onSpeakingChange = (sp) => {
    state.speaking = sp;
    if (state.connectedServer && state.activeChannelId) {
      const vpMe = state.voicePeers.get(state.selfId);
      if (vpMe) vpMe.speaking = sp;
      if (state.voiceServerId === state.groupId) {
        const me = state.members.get(state.selfId);
        if (me) me.speaking = sp;
        const regMe = state.registeredMembers.get(state.selfId);
        if (regMe) regMe.speaking = sp;
        updateSpeakingVisuals(state.selfId, sp);
      }
      sendSelfState();
    }
  };
  audioEngine.onLevelUpdate = ({ db, pct, thresholdPct, gateOpen, speaking }) => {
    if (els.modal.classList.contains('hidden')) return;
    els.meterFill.style.transform = `scaleX(${(pct / 100).toFixed(3)})`;
    els.meterFill.classList.toggle('active', gateOpen && speaking);
    els.meterThr.style.left = `${thresholdPct.toFixed(1)}%`;
    els.meterDb.textContent = db <= -90 ? '-∞ dB' : `${Math.round(db)} dB`;
    els.meterStat.textContent = state.muted || state.deafened ? 'Kapalı' : gateOpen ? 'İletiliyor' : 'Sessiz';
  };
  audioEngine.onAutoplayBlocked = (blocked) => els.autoplayBtn.classList.toggle('hidden', !blocked);
  audioEngine.onDeviceRecovered = (newTrack) => {
    if (mesh && newTrack) mesh.replaceAudioTrack(newTrack);
    showToast('Ses cihazı değişikliği algılandı — mikrofon otomatik bağlandı', 'success');
  };
  els.autoplayBtn.addEventListener('click', () => {
    audioEngine.ensureContext();
    audioEngine.unlockAllPeerAudio();
    els.autoplayBtn.classList.add('hidden');
  });

  const onNick = (v) => {
    profile.name = v.slice(0, 24);
    saveJson(STORAGE_PROFILE, profile);
    els.sbNick.textContent = profile.name || 'Misafir';
    clearTimeout(nickSyncTimer);
    nickSyncTimer = setTimeout(() => syncProfileUI(true), 220);
  };
  els.lobbyNick.addEventListener('input', (e) => onNick(e.target.value));
  els.modNick.addEventListener('input', (e) => onNick(e.target.value));
  els.lobbyAvPick.addEventListener('click', () => els.lobbyAvIn.click());
  els.modAvPick.addEventListener('click', () => els.modAvIn.click());
  els.lobbyAvIn.addEventListener('change', (e) => { const f = e.target.files?.[0]; e.target.value = ''; handleAvatarUpload(f); });
  els.modAvIn.addEventListener('change', (e) => { const f = e.target.files?.[0]; e.target.value = ''; handleAvatarUpload(f); });
  const clrAv = () => { profile.avatar = ''; saveJson(STORAGE_PROFILE, profile); syncProfileUI(); };
  els.lobbyAvClr.addEventListener('click', clrAv);
  els.modAvClr.addEventListener('click', clrAv);

  els.joinSrvBtn.addEventListener('click', registerFirstTime);
  els.lobbyNick.addEventListener('keydown', (e) => { if (e.key === 'Enter') registerFirstTime(); });

  // No-servers hub actions
  els.btnHubCreate.addEventListener('click', () => openGroupModal('create'));
  els.btnHubJoin.addEventListener('click', () => openGroupModal('join'));
  els.btnHubSettings.addEventListener('click', () => openSettingsModal('profile'));

  // Confirm modal
  els.confirmCloseBtn.addEventListener('click', () => closeConfirmModal(false));
  els.confirmCancelBtn.addEventListener('click', () => closeConfirmModal(false));
  els.confirmOkBtn.addEventListener('click', () => closeConfirmModal(true));
  els.confirmModal.addEventListener('click', (e) => { if (e.target === els.confirmModal) closeConfirmModal(false); });

  // Invite modal
  els.closeInviteModal.addEventListener('click', closeInviteModal);
  els.inviteModal.addEventListener('click', (e) => { if (e.target === els.inviteModal) closeInviteModal(); });
  els.btnCreateInvite.addEventListener('click', () => {
    const sid = state.inviteModalServerId || state.groupId;
    if (!sid) return;
    const hrs = Number(els.inviteExpirySelect.value);
    wsSend({ type: 'create-invite', serverId: sid, expiresInHours: hrs });
  });

  // Group rail + modal (Create server / Join by invite code)
  els.btnOpenGroupModal.addEventListener('click', () => openGroupModal('create'));
  els.closeGroupModal.addEventListener('click', closeGroupModal);
  els.groupModal.addEventListener('click', (e) => { if (e.target === els.groupModal) closeGroupModal(); });
  document.querySelectorAll('#group-modal-tabs .tab-btn').forEach((b) => {
    b.addEventListener('click', () => switchGroupTab(b.dataset.gtab));
  });
  els.newGrpNameIn.addEventListener('input', () => {
    if (!state.newGroupIconData) renderAvatar(els.newGrpIconPrev, els.newGrpNameIn.value || 'S', '');
  });
  els.newGrpIconIn.addEventListener('change', async (e) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    try {
      const cropped = await openImageCropper(f);
      if (!cropped) return;
      state.newGroupIconData = cropped;
      renderAvatar(els.newGrpIconPrev, els.newGrpNameIn.value || 'S', state.newGroupIconData);
    } catch {}
  });
  function looksLikeInviteForCreate(raw) {
    const s = String(raw || '').trim();
    if (!s) return false;
    if (/(?:https?:\/\/|cakmadc:\/\/|çakmadc:\/\/|onrender\.com|railway\.app|koyeb\.app|\/davet\/|\/invite\/)/i.test(s)) return true;
    // Boşluksuz, hem harf hem rakam içeren 8-12 karakterlik rastgele davet kodu kalıbı
    if (/^[A-Za-z0-9]{8,12}$/.test(s) && /[0-9]/.test(s) && /[A-Z]/.test(s)) return true;
    return false;
  }
  function redirectInviteToJoinTab(raw) {
    const code = parseInviteCode(raw) || raw.trim();
    els.newGrpNameIn.value = '';
    switchGroupTab('join');
    els.joinGrpLinkIn.value = code;
    els.joinGrpLinkIn.focus();
    showToast('Bu bir davet linki/kodu! "Davetle Katıl" sekmesine aktarıldı, katılmak için butona bas.', 'success');
  }
  els.newGrpNameIn.addEventListener('paste', (e) => {
    const pasted = (e.clipboardData || window.clipboardData)?.getData('text') || '';
    if (looksLikeInviteForCreate(pasted)) {
      e.preventDefault();
      redirectInviteToJoinTab(pasted);
    }
  });
  els.btnCreateGrp.addEventListener('click', () => {
    const name = els.newGrpNameIn.value.trim();
    if (!name) { showToast('Sunucu adı yazmalısın', 'error'); return; }
    if (looksLikeInviteForCreate(name)) {
      redirectInviteToJoinTab(name);
      return;
    }
    if (!ws || ws.readyState !== WebSocket.OPEN) { showToast('Sunucuya bağlanılıyor, biraz bekle', 'error'); return; }
    const icon = state.newGroupIconData || '';
    closeGroupModal();
    wsSend({ type: 'create-server', name, icon });
    showToast(`"${name}" sunucusu kuruluyor...`, 'success');
  });
  els.btnJoinGrp.addEventListener('click', () => {
    const code = parseInviteCode(els.joinGrpLinkIn.value);
    if (!code) { showToast('Geçerli bir davet kodu veya linki yapıştır', 'error'); return; }
    if (!ws || ws.readyState !== WebSocket.OPEN) { showToast('Sunucuya bağlanılıyor, biraz bekle', 'error'); return; }
    closeGroupModal();
    wsSend({ type: 'join-invite', code });
  });

  // Group context menu
  els.gCtxCopy.addEventListener('click', () => {
    const srv = state.groupCtxTarget;
    closeAllContextMenus();
    if (srv) openInviteModal(srv.id);
  });
  if (els.gCtxMute) {
    els.gCtxMute.addEventListener('click', () => {
      const srv = state.groupCtxTarget;
      closeAllContextMenus();
      if (!srv) return;
      if (state.mutedServers.has(srv.id)) {
        state.mutedServers.delete(srv.id);
        showToast(`"${srv.name}" bildirimleri açıldı`, 'success');
      } else {
        state.mutedServers.add(srv.id);
        showToast(`"${srv.name}" bildirimleri sessize alındı`);
      }
      saveMutedServers();
      renderGroupRail();
      if (srv.id === state.groupId) renderTextChannels();
    });
  }
  els.gCtxIcon.addEventListener('click', () => {
    state.pendingIconGroup = state.groupCtxTarget;
    closeAllContextMenus();
    els.gCtxIconIn.click();
  });
  els.gCtxIconIn.addEventListener('change', async (e) => {
    const srv = state.pendingIconGroup;
    state.pendingIconGroup = null;
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!srv || !f) return;
    try {
      const dataUrl = await openImageCropper(f);
      if (!dataUrl) return;
      wsSend({ type: 'rename-server', serverId: srv.id, icon: dataUrl });
      showToast('Sunucu ikonu güncellendi', 'success');
    } catch {}
  });
  els.gCtxRemove.addEventListener('click', async () => {
    const srv = state.groupCtxTarget;
    closeAllContextMenus();
    if (!srv) return;
    if (srv.isOwner) {
      const ok = await openConfirmModal({
        title: 'Sunucuyu Sil',
        message: `"${srv.name}" sunucusu, tüm kanalları ve mesajları kalıcı olarak silinecek. Bu işlem geri alınamaz.`,
        confirmText: 'Kalıcı Olarak Sil',
      });
      if (ok) wsSend({ type: 'delete-server', serverId: srv.id });
    } else {
      const ok = await openConfirmModal({
        title: 'Sunucudan Ayrıl',
        message: `"${srv.name}" sunucusundan ayrılmak istediğine emin misin? Tekrar girmek için davet kodu gerekecek.`,
        confirmText: 'Sunucudan Ayrıl',
      });
      if (ok) wsSend({ type: 'leave-server', serverId: srv.id });
    }
  });

  // Sidebar server & channel controls (owner-verified server-side)
  els.btnRenameSrv.addEventListener('click', () => {
    if (!state.isOwner) return;
    els.renameForm.classList.toggle('hidden');
    if (!els.renameForm.classList.contains('hidden')) { els.renameIn.value = state.serverName; els.renameIn.focus(); }
  });
  els.renameForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const n = els.renameIn.value.trim();
    if (n) wsSend({ type: 'rename-server', name: n });
    els.renameForm.classList.add('hidden');
  });
  els.btnDeleteSrv.addEventListener('click', async () => {
    if (!state.isOwner || !state.groupId) return;
    const ok = await openConfirmModal({
      title: 'Sunucuyu Sil',
      message: `"${state.serverName}" sunucusu, tüm kanalları ve mesajları kalıcı olarak silinecek. Emin misin?`,
      confirmText: 'Sunucuyu Sil',
    });
    if (ok) wsSend({ type: 'delete-server', serverId: state.groupId });
  });
  els.btnAddTextCh.addEventListener('click', () => {
    if (!state.isOwner) return;
    els.addTextChForm.classList.toggle('hidden');
    if (!els.addTextChForm.classList.contains('hidden')) { els.addTextChIn.value = ''; els.addTextChIn.focus(); }
  });
  els.addTextChForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const n = els.addTextChIn.value.trim();
    if (n) wsSend({ type: 'create-channel', name: n, channelType: 'text' });
    els.addTextChForm.classList.add('hidden');
  });
  els.btnAddCh.addEventListener('click', () => {
    if (!state.isOwner) return;
    els.addChForm.classList.toggle('hidden');
    if (!els.addChForm.classList.contains('hidden')) { els.addChIn.value = ''; els.addChIn.focus(); }
  });
  els.addChForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const n = els.addChIn.value.trim();
    if (n) wsSend({ type: 'create-channel', name: n, channelType: 'voice' });
    els.addChForm.classList.add('hidden');
  });

  els.btnSbInvite.addEventListener('click', () => openInviteModal(state.groupId));
  els.copyInviteBtn.addEventListener('click', () => openInviteModal(state.groupId));
  els.btnLeaveVoice.addEventListener('click', () => leaveVoiceChannel(true));
  els.voiceChSub.addEventListener('click', () => {
    if (state.voiceServerId && state.voiceServerId !== state.groupId) {
      switchToServer(state.voiceServerId);
    }
  });
  els.btnLogout.addEventListener('click', logoutSession);
  els.sbProfBtn.addEventListener('click', () => openSettingsModal('profile'));
  els.btnSettings.addEventListener('click', () => openSettingsModal('audio'));
  els.btnMute.addEventListener('click', toggleMute);
  els.btnDeafen.addEventListener('click', toggleDeafen);
  els.btnCam.addEventListener('click', toggleCamera);
  els.btnScreen.addEventListener('click', toggleScreenShare);
  if (els.btnScreenAudio) {
    els.btnScreenAudio.addEventListener('click', () => {
      state.shareSystemAudio = !state.shareSystemAudio;
      updateControlsUI();
      if (isTauri && state.screenOn && state.shareSystemAudio) refreshScreenAudioSources(true);
      syncVideoRelaySender();
      showToast(state.shareSystemAudio ? 'Yayın sistem sesi açıldı' : 'Yayın sistem sesi kapatıldı');
    });
  }
  if (els.screenAudioSrc) {
    els.screenAudioSrc.addEventListener('pointerdown', () => refreshScreenAudioSources(false));
    els.screenAudioSrc.addEventListener('focus', () => refreshScreenAudioSources(false));
    els.screenAudioSrc.addEventListener('change', () => {
      const raw = els.screenAudioSrc.value;
      state.screenAudioTargetPid = raw ? Number(raw) : null;
      const optText = els.screenAudioSrc.options[els.screenAudioSrc.selectedIndex]?.textContent || '';
      if (state.screenOn && state.shareSystemAudio && state.streamWatcherCount > 0) {
        stopSystemAudioCapture();
        syncVideoRelaySender();
      }
      showToast(
        state.screenAudioTargetPid
          ? `Yayın sesi: ${optText.replace(/^[🎮🔇]\s*/, '')}`
          : 'Yayın sesi: Tüm sistem (ÇakmaDC hariç)'
      );
    });
  }
  els.lightboxDl.addEventListener('click', (e) => {
    e.preventDefault();
    const u = els.lightboxDl.dataset.dlUrl || els.lightboxDl.href;
    const n = els.lightboxDl.dataset.dlName || els.lightboxDl.download || 'resim.png';
    downloadAttachmentFile(u, n);
  });

  els.streamChatToggleBtn.addEventListener('click', () => {
    state.streamShowChat = !state.streamShowChat;
    syncTheaterLayout(Boolean(state.watchingPeerId));
  });
  els.streamHideBtn.addEventListener('click', () => stopWatchingStream(true));
  const toggleStreamFs = () => {
    if (document.fullscreenElement === els.streamStage) {
      document.exitFullscreen?.().catch(() => {});
    } else {
      els.streamStage.requestFullscreen?.().catch(() => {});
    }
  };
  els.streamFsBtn.addEventListener('click', toggleStreamFs);
  els.streamVideoWrap.addEventListener('dblclick', toggleStreamFs);
  els.streamVideoWrap.addEventListener('contextmenu', openStreamContextMenu);
  els.streamStage.addEventListener('contextmenu', openStreamContextMenu);
  els.streamAudioPill.addEventListener('click', (e) => {
    e.stopPropagation();
    const rect = els.streamAudioPill.getBoundingClientRect();
    openStreamContextMenu({
      preventDefault() {},
      stopPropagation() {},
      clientX: rect.left,
      clientY: rect.bottom + 6,
    });
  });
  els.sCtxVolSlider.addEventListener('input', () => {
    const target = state.streamCtxTargetPeer;
    if (!target) return;
    const v = Number(els.sCtxVolSlider.value);
    applyStreamAudioPref(target, v, v === 0);
  });
  els.sCtxMuteBtn.addEventListener('click', () => {
    const target = state.streamCtxTargetPeer;
    if (!target) return;
    const pref = getStreamAudioPref(target);
    const nextMuted = !(pref.muted || pref.volume === 0);
    applyStreamAudioPref(target, nextMuted ? 0 : (pref.volume > 0 ? pref.volume : 100), nextMuted);
  });
  els.sCtxResetBtn.addEventListener('click', () => {
    if (state.streamCtxTargetPeer) applyStreamAudioPref(state.streamCtxTargetPeer, 100, false);
  });
  els.sCtxBoostBtn.addEventListener('click', () => {
    if (state.streamCtxTargetPeer) applyStreamAudioPref(state.streamCtxTargetPeer, 150, false);
  });
  els.sCtxFsBtn.addEventListener('click', () => {
    closeAllContextMenus();
    toggleStreamFs();
  });
  els.sCtxLeaveBtn.addEventListener('click', () => {
    closeAllContextMenus();
    stopWatchingStream(true);
  });
  document.addEventListener('fullscreenchange', () => {
    els.streamFsBtn.textContent = document.fullscreenElement === els.streamStage ? 'Küçült' : 'Tam Ekran';
    if (!document.fullscreenElement && els.sCtxMenu.parentElement !== document.body) {
      document.body.appendChild(els.sCtxMenu);
    }
  });

  els.chatFileBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleChatPlusMenu();
  });
  els.chatPlusUpload.addEventListener('click', () => {
    closeChatPlusMenu();
    els.chatFileIn.click();
  });
  els.chatPlusPoll.addEventListener('click', openPollModal);
  els.chatFileIn.addEventListener('change', (e) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (f) uploadAndSendFile(f);
  });
  els.chatIn.addEventListener('paste', (e) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (const item of items) {
      if (item.kind === 'file') {
        const f = item.getAsFile();
        if (f) {
          e.preventDefault();
          const name = f.name || `ekran-goruntusu-${Date.now()}.png`;
          const namedFile = f.name ? f : new File([f], name, { type: f.type || 'image/png' });
          uploadAndSendFile(namedFile);
          return;
        }
      }
    }
  });
  let dragCounter = 0;
  els.serverView.addEventListener('dragenter', (e) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    dragCounter++;
    els.chatDropOverlay.classList.remove('hidden');
  });
  els.serverView.addEventListener('dragover', (e) => {
    if (e.dataTransfer?.types?.includes('Files')) e.preventDefault();
  });
  els.serverView.addEventListener('dragleave', () => {
    dragCounter = Math.max(0, dragCounter - 1);
    if (dragCounter === 0) els.chatDropOverlay.classList.add('hidden');
  });
  els.serverView.addEventListener('drop', async (e) => {
    e.preventDefault();
    dragCounter = 0;
    els.chatDropOverlay.classList.add('hidden');
    const files = Array.from(e.dataTransfer?.files || []);
    for (const f of files.slice(0, 5)) {
      await uploadAndSendFile(f);
    }
  });

  els.chatMsgs.addEventListener('click', (e) => {
    const link = e.target?.closest?.('a.chat-link');
    if (!link) return;
    const url = (link.dataset.url || link.getAttribute('href') || '').trim();
    if (!url) return;
    if (/^(?:cakmadc|çakmadc):\/\//i.test(url) || /\/(?:davet|invite)\/[a-zA-Z0-9_-]{4,32}/i.test(url)) {
      e.preventDefault();
      handleIncomingInviteCode(url);
      return;
    }
    if (isTauri && tauriInvoke && /^https?:\/\//i.test(url)) {
      e.preventDefault();
      tauriInvoke('open_external_url', { url }).catch(() => {
        showToast('Bağlantı varsayılan tarayıcıda açılamadı', 'error');
      });
    }
  });

  els.lightboxClose.addEventListener('click', closeLightbox);
  els.lightbox.addEventListener('click', (e) => { if (e.target === els.lightbox) closeLightbox(); });

  // Interactive photo cropper pointer & wheel controls
  els.cropCloseBtn.addEventListener('click', () => closeImageCropper(null));
  els.cropCancelBtn.addEventListener('click', () => closeImageCropper(null));
  els.cropModal.addEventListener('click', (e) => { if (e.target === els.cropModal) closeImageCropper(null); });
  els.cropApplyBtn.addEventListener('click', applyImageCropper);
  els.cropResetBtn.addEventListener('click', () => {
    if (!cropSession) return;
    cropSession.zoom = 1;
    cropSession.ox = 0;
    cropSession.oy = 0;
    els.cropZoomSlider.value = '1';
    els.cropZoomVal.textContent = '100%';
    drawCropCanvas();
  });
  els.cropZoomSlider.addEventListener('input', () => {
    if (!cropSession) return;
    cropSession.zoom = Number(els.cropZoomSlider.value) || 1;
    els.cropZoomVal.textContent = `${Math.round(cropSession.zoom * 100)}%`;
    clampCropOffset(cropSession);
    drawCropCanvas();
  });
  els.cropCanvas.addEventListener('wheel', (e) => {
    if (!cropSession) return;
    e.preventDefault();
    const delta = e.deltaY < 0 ? 0.12 : -0.12;
    cropSession.zoom = Math.max(1, Math.min(3, +(cropSession.zoom + delta).toFixed(2)));
    els.cropZoomSlider.value = String(cropSession.zoom);
    els.cropZoomVal.textContent = `${Math.round(cropSession.zoom * 100)}%`;
    clampCropOffset(cropSession);
    drawCropCanvas();
  }, { passive: false });
  els.cropCanvas.addEventListener('pointerdown', (e) => {
    if (!cropSession) return;
    cropSession.dragging = true;
    cropSession.startX = e.clientX;
    cropSession.startY = e.clientY;
    cropSession.startOx = cropSession.ox;
    cropSession.startOy = cropSession.oy;
    els.cropCanvas.classList.add('dragging');
    els.cropCanvas.setPointerCapture?.(e.pointerId);
    drawCropCanvas();
  });
  els.cropCanvas.addEventListener('pointermove', (e) => {
    if (!cropSession || !cropSession.dragging) return;
    cropSession.ox = cropSession.startOx + (e.clientX - cropSession.startX);
    cropSession.oy = cropSession.startOy + (e.clientY - cropSession.startY);
    clampCropOffset(cropSession);
    drawCropCanvas();
  });
  const endCropDrag = () => {
    if (!cropSession || !cropSession.dragging) return;
    cropSession.dragging = false;
    els.cropCanvas.classList.remove('dragging');
    drawCropCanvas();
  };
  els.cropCanvas.addEventListener('pointerup', endCropDrag);
  els.cropCanvas.addEventListener('pointercancel', endCropDrag);

  els.chatMsgs.addEventListener('scroll', () => {
    if (els.chatMsgs.scrollTop < 60 && (state.chatWindowStart > 0 || state.hasMoreHistory) && !state.loadingOlderHistory) {
      requestOlderMessages();
    }
    if (!readProgressRaf) {
      readProgressRaf = requestAnimationFrame(() => {
        readProgressRaf = 0;
        updateReadProgressFromViewport();
      });
    }
  }, { passive: true });

  els.chatIn.addEventListener('input', () => {
    maybeRequestWebNotifPermission();
    updateMentionPickerFromInput();
    const v = els.chatIn.value.trim();
    if (v && !v.startsWith('/')) emitTypingSignal(true);
    else emitTypingSignal(false);
  });
  els.chatIn.addEventListener('keydown', (e) => {
    if (state.mentionItems.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        state.mentionActiveIdx = (state.mentionActiveIdx + 1) % state.mentionItems.length;
        renderMentionPicker();
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        state.mentionActiveIdx = (state.mentionActiveIdx - 1 + state.mentionItems.length) % state.mentionItems.length;
        renderMentionPicker();
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        insertMentionOption(state.mentionItems[state.mentionActiveIdx]);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        closeMentionPicker();
        return;
      }
    }
    if (e.key === 'Escape' && state.editingMessage) {
      e.preventDefault();
      clearEditingMessage();
      els.chatIn.value = '';
      return;
    }
    if (e.key === 'ArrowUp' && !els.chatIn.value.trim() && !state.editingMessage) {
      for (let i = state.chatMessages.length - 1; i >= 0; i--) {
        const m = state.chatMessages[i];
        if (m && m.id && m.from === state.selfId && !m.poll && !m.forwarded && !m._e2eeLocked) {
          e.preventDefault();
          startEditingMessage(m);
          break;
        }
      }
    }
  });
  els.chatIn.addEventListener('blur', () => {
    setTimeout(() => closeMentionPicker(), 120);
  });

  els.chatForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    closeEmojiPicker();
    closeMentionPicker();
    emitTypingSignal(false);
    const t = els.chatIn.value.trim();
    if (!t) return;
    if (state.editingMessage) {
      const editId = state.editingMessage.id;
      const orig = state.editingMessage.origText;
      clearEditingMessage();
      els.chatIn.value = '';
      if (t !== orig) {
        const wireText = e2ee.hasServerKey(state.groupId) ? await e2ee.encryptText(state.groupId, t) : t;
        wsSend({ type: 'edit-message', messageId: editId, text: wireText });
      }
      return;
    }
    if (handleMusicSlashCommand(t)) {
      els.chatIn.value = '';
      return;
    }
    const replyToId = state.replyingTo?.id || null;
    els.chatIn.value = '';
    clearReplyTarget();
    const { mentionUserIds, mentionEveryone } = extractMentionsFromPlaintext(t);
    const wireText = e2ee.hasServerKey(state.groupId) ? await e2ee.encryptText(state.groupId, t) : t;
    wsSend({
      type: 'chat',
      channelId: state.activeTextChannelId || 'genel',
      text: wireText,
      replyToId,
      mentionUserIds,
      mentionEveryone,
    });
  });

  els.chatReplyCancel.addEventListener('click', clearReplyTarget);
  if (els.chatEditCancel) {
    els.chatEditCancel.addEventListener('click', () => {
      clearEditingMessage();
      els.chatIn.value = '';
    });
  }
  if (els.btnOpenSearch) {
    els.btnOpenSearch.addEventListener('click', (e) => {
      e.stopPropagation();
      if (els.searchPopover.classList.contains('hidden')) openSearchPopover();
      else closeSearchPopover();
    });
  }
  if (els.closeSearchPopover) els.closeSearchPopover.addEventListener('click', closeSearchPopover);
  if (els.chatSearchIn) els.chatSearchIn.addEventListener('input', renderSearchResults);
  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f' && state.connectedServer) {
      e.preventDefault();
      openSearchPopover();
    } else if (e.key === 'Escape' && els.searchPopover && !els.searchPopover.classList.contains('hidden')) {
      closeSearchPopover();
    }
  });
  els.btnOpenSaved.addEventListener('click', openSavedMessagesModal);
  els.closeSavedModal.addEventListener('click', closeSavedMessagesModal);
  els.savedModal.addEventListener('click', (e) => { if (e.target === els.savedModal) closeSavedMessagesModal(); });

  els.btnOpenPins.addEventListener('click', (e) => {
    e.stopPropagation();
    closeAllContextMenus();
    closeEmojiPicker();
    els.pinnedPopover.classList.toggle('hidden');
    if (!els.pinnedPopover.classList.contains('hidden')) renderPinsUI();
  });
  els.closePinsPopover.addEventListener('click', () => els.pinnedPopover.classList.add('hidden'));

  // 3-dot message action menu handlers
  els.mCtxQuickReacts.addEventListener('click', (e) => {
    const btn = e.target.closest('.quick-react-btn[data-emoji]');
    if (!btn) return;
    const msg = state.msgCtxTarget;
    const emoji = btn.dataset.emoji;
    closeAllContextMenus();
    if (msg && emoji) wsSend({ type: 'toggle-reaction', messageId: msg.id, emoji });
  });
  els.mCtxReactMore.addEventListener('click', (e) => {
    e.stopPropagation();
    const msg = state.msgCtxTarget;
    closeAllContextMenus();
    if (msg) toggleEmojiPicker(true, msg.id);
  });
  if (els.mCtxEdit) {
    els.mCtxEdit.addEventListener('click', () => {
      const msg = state.msgCtxTarget;
      closeAllContextMenus();
      if (msg) startEditingMessage(msg);
    });
  }
  els.mCtxReply.addEventListener('click', () => {
    const msg = state.msgCtxTarget;
    closeAllContextMenus();
    if (msg) startReplyingTo(msg);
  });
  els.mCtxForward.addEventListener('click', () => {
    const msg = state.msgCtxTarget;
    closeAllContextMenus();
    if (msg) openForwardModal(msg);
  });
  els.closeForwardModal.addEventListener('click', closeForwardModal);
  els.forwardModal.addEventListener('click', (e) => { if (e.target === els.forwardModal) closeForwardModal(); });
  els.forwardSearchIn.addEventListener('input', renderForwardTargets);

  els.closePollModal.addEventListener('click', closePollModal);
  els.cancelPollBtn.addEventListener('click', closePollModal);
  els.pollModal.addEventListener('click', (e) => { if (e.target === els.pollModal) closePollModal(); });
  els.btnAddPollOption.addEventListener('click', () => {
    if (pollDraftOptions.length < 10) {
      pollDraftOptions.push('');
      renderPollOptionInputs();
      const inputs = els.pollOptionsList.querySelectorAll('input');
      inputs[inputs.length - 1]?.focus();
    }
  });
  els.pollCreateForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const question = els.pollQuestionIn.value.trim();
    const options = pollDraftOptions.map((s) => s.trim()).filter(Boolean);
    if (!question) { showToast('Anket sorusu yazmalısın', 'error'); return; }
    if (options.length < 2) { showToast('En az 2 seçenek girmelisin', 'error'); return; }
    wsSend({
      type: 'create-poll',
      channelId: state.activeTextChannelId || 'genel',
      question,
      options,
      allowMultiple: els.pollMultiCheck.checked,
      durationHours: Number(els.pollDurationSelect.value),
    });
    closePollModal();
  });
  els.mCtxPin.addEventListener('click', () => {
    const msg = state.msgCtxTarget;
    closeAllContextMenus();
    if (msg) wsSend({ type: 'pin-message', messageId: msg.id });
  });
  els.mCtxSave.addEventListener('click', () => {
    const msg = state.msgCtxTarget;
    closeAllContextMenus();
    if (!msg) return;
    if (isMessageSaved(msg.id)) wsSend({ type: 'unsave-message', messageId: msg.id });
    else wsSend({ type: 'save-message', messageId: msg.id });
  });
  els.mCtxCopy.addEventListener('click', () => {
    const msg = state.msgCtxTarget;
    closeAllContextMenus();
    if (msg) copyMessageContent(msg);
  });
  els.mCtxDelete.addEventListener('click', (e) => {
    const msg = state.msgCtxTarget;
    closeAllContextMenus();
    if (msg) requestDeleteMessage(msg, e.shiftKey);
  });

  els.chatEmojiBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleEmojiPicker(null, null);
  });
  els.emojiSearchIn.addEventListener('input', renderEmojiGrid);
  els.emojiSearchIn.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const firstBtn = els.emojiGridWrap.querySelector('.emoji-item-btn');
      if (firstBtn) firstBtn.click();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeEmojiPicker();
      els.chatIn.focus();
    }
  });

  // Music panel controls
  els.btnMusicToggle.addEventListener('click', () => {
    if (!state.musicState) return;
    wsSend({ type: state.musicState.status === 'paused' ? 'music-resume' : 'music-pause' });
  });
  els.btnMusicSkip.addEventListener('click', () => wsSend({ type: 'music-skip' }));
  els.btnMusicWrong.addEventListener('click', () => wsSend({ type: 'music-wrong' }));
  els.btnMusicStop.addEventListener('click', () => wsSend({ type: 'music-stop' }));
  els.btnMusicQueue.addEventListener('click', () => {
    state.musicQueueOpen = !state.musicQueueOpen;
    renderMusicPanel();
  });
  els.btnMusicQueueClose.addEventListener('click', () => {
    state.musicQueueOpen = false;
    renderMusicPanel();
  });
  els.musicVolSlider.addEventListener('input', () => {
    initMusicPlayer();
    const v = musicPlayer.setVolume(Number(els.musicVolSlider.value));
    els.musicVolVal.textContent = `${v}%`;
  });
  els.musicSearchClose.addEventListener('click', () => els.musicSearchPanel.classList.add('hidden'));

  // User right-click menu controls
  els.ctxVolSlider.addEventListener('input', () => applyContextPeerVolume(Number(els.ctxVolSlider.value)));
  els.ctxMuteBtn.addEventListener('click', () => {
    const cur = Number(els.ctxVolSlider.value);
    applyContextPeerVolume(cur === 0 ? 100 : 0);
  });
  els.ctxResetBtn.addEventListener('click', () => applyContextPeerVolume(100));
  els.ctxBoostBtn.addEventListener('click', () => applyContextPeerVolume(150));
  els.ctxWatchBtn.addEventListener('click', () => {
    const target = state.ctxTargetPeer;
    closeAllContextMenus();
    if (target) startWatchingStream(target.id);
  });
  if (els.ctxDmBtn) {
    els.ctxDmBtn.addEventListener('click', () => {
      const target = state.ctxTargetPeer;
      closeAllContextMenus();
      if (!target || target.id === state.selfId) return;
      wsSend({ type: 'open-dm', targetUserId: target.id });
    });
  }
  els.ctxKickBtn.addEventListener('click', async () => {
    const target = state.ctxTargetPeer;
    closeAllContextMenus();
    if (!target || !state.isOwner) return;
    const ok = await openConfirmModal({
      title: 'Üyeyi Sunucudan At',
      message: `"${target.name}" kullanıcısını "${state.serverName}" sunucusundan atmak istediğine emin misin?`,
      confirmText: 'Sunucudan At',
    });
    if (ok) wsSend({ type: 'kick-member', targetUserId: target.id });
  });
  window.addEventListener('pointerdown', (e) => {
    if (!e.target.closest('#user-ctx-menu') && !e.target.closest('#group-ctx-menu') && !e.target.closest('#stream-ctx-menu') && !e.target.closest('#msg-ctx-menu')) {
      closeAllContextMenus();
    }
    if (!e.target.closest('#emoji-picker') && !e.target.closest('#chat-emoji-btn') && !e.target.closest('#m-ctx-react-more')) {
      closeEmojiPicker();
    }
    if (!e.target.closest('#pinned-popover') && !e.target.closest('#btn-open-pins')) {
      els.pinnedPopover.classList.add('hidden');
    }
    if (!e.target.closest('#chat-plus-menu') && !e.target.closest('#chat-file-btn')) {
      closeChatPlusMenu();
    }
  });

  window.addEventListener('keydown', (e) => {
    if (state.recordingPttKey) {
      e.preventDefault(); e.stopPropagation();
      if (e.key === 'Escape') {
        state.recordingPttKey = false;
        syncSettingsUI();
        syncGlobalShortcutsToDesktop();
        return;
      }
      if (MODIFIER_CODES.has(e.code)) return;
      const label = e.key === ' ' ? 'Space' : e.key.length === 1 ? e.key.toUpperCase() : formatKeyCode(e.code, e.key);
      state.recordingPttKey = false;
      applySetting({ pttKey: e.code, pttKeyLabel: label }).then(() => {
        syncGlobalShortcutsToDesktop();
        audioEngine.playSound('click');
        showToast(`Bas-Konuş tuşu atandı: ${label}`, 'success');
      });
      return;
    }
    if (state.recordingKeybindAction) {
      e.preventDefault(); e.stopPropagation();
      if (e.key === 'Escape') {
        state.recordingKeybindAction = null;
        renderKeybindsUI();
        syncGlobalShortcutsToDesktop();
        return;
      }
      const kb = eventToKeybind(e);
      if (!kb) return;
      const act = state.recordingKeybindAction;
      state.recordingKeybindAction = null;
      const nextKbs = { ...(audioEngine.settings.keybinds || {}), [act]: kb };
      applySetting({ keybinds: nextKbs }).then(() => {
        syncGlobalShortcutsToDesktop();
        audioEngine.playSound('click');
        showToast(`Kısayol atandı: ${kb.label}`, 'success');
      });
      return;
    }
    if (e.key === 'Escape') {
      if (!els.chatPlusMenu.classList.contains('hidden')) { closeChatPlusMenu(); return; }
      if (!els.emojiPicker.classList.contains('hidden')) { closeEmojiPicker(); els.chatIn.focus(); return; }
      if (!els.pinnedPopover.classList.contains('hidden')) { els.pinnedPopover.classList.add('hidden'); return; }
      if (!els.forwardModal.classList.contains('hidden')) { closeForwardModal(); return; }
      if (!els.pollModal.classList.contains('hidden')) { closePollModal(); return; }
      if (!els.savedModal.classList.contains('hidden')) { closeSavedMessagesModal(); return; }
      if (!els.musicSearchPanel.classList.contains('hidden')) { els.musicSearchPanel.classList.add('hidden'); return; }
      if (!els.confirmModal.classList.contains('hidden')) { closeConfirmModal(false); return; }
      if (!els.cropModal.classList.contains('hidden')) { closeImageCropper(null); return; }
      if (!els.lightbox.classList.contains('hidden')) { closeLightbox(); return; }
      if (!els.ctxMenu.classList.contains('hidden') || !els.gCtxMenu.classList.contains('hidden') || !els.sCtxMenu.classList.contains('hidden') || !els.mCtxMenu.classList.contains('hidden')) { closeAllContextMenus(); return; }
      if (!els.inviteModal.classList.contains('hidden')) { closeInviteModal(); return; }
      if (!els.groupModal.classList.contains('hidden')) { closeGroupModal(); return; }
      if (!els.modal.classList.contains('hidden')) { closeSettingsModal(); return; }
      if (state.replyingTo) { clearReplyTarget(); return; }
    }
    if (!state.connectedServer || isTauri) return;
    const tag = e.target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    const kbs = audioEngine.settings.keybinds || {};
    for (const [act, kb] of Object.entries(kbs)) {
      if (keybindMatchesEvent(kb, e)) {
        e.preventDefault();
        runShortcutAction(act);
        return;
      }
    }
  });

  // Mouse button keybind recording + in-app triggers + prevent browser Back/Forward on bound Mouse4/Mouse5
  let suppressNextContextMenu = false;
  window.addEventListener('mousedown', (e) => {
    const code = mouseButtonToCode(e.button);
    if (state.recordingPttKey) {
      if (!code || (code === 'MouseLeft' && !e.ctrlKey && !e.altKey && !e.shiftKey)) {
        if (e.target !== els.btnRecPtt) {
          state.recordingPttKey = false;
          syncSettingsUI();
          syncGlobalShortcutsToDesktop();
        }
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      if (code === 'MouseRight') suppressNextContextMenu = true;
      const label = formatMouseCode(code);
      state.recordingPttKey = false;
      applySetting({ pttKey: code, pttKeyLabel: label }).then(() => {
        syncGlobalShortcutsToDesktop();
        audioEngine.playSound('click');
        showToast(`Bas-Konuş tuşu atandı: ${label}`, 'success');
      });
      return;
    }

    if (state.recordingKeybindAction) {
      const kb = mouseEventToKeybind(e);
      if (!kb) {
        if (!e.target?.closest?.('.kb-btn[data-kb]')) {
          state.recordingKeybindAction = null;
          renderKeybindsUI();
          syncGlobalShortcutsToDesktop();
        }
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      if (kb.code === 'MouseRight') suppressNextContextMenu = true;
      const act = state.recordingKeybindAction;
      state.recordingKeybindAction = null;
      const nextKbs = { ...(audioEngine.settings.keybinds || {}), [act]: kb };
      applySetting({ keybinds: nextKbs }).then(() => {
        syncGlobalShortcutsToDesktop();
        audioEngine.playSound('click');
        showToast(`Kısayol atandı: ${kb.label}`, 'success');
      });
      return;
    }

    if (code && (code === 'Mouse4' || code === 'Mouse5') && isMouseCodeBound(code)) {
      e.preventDefault();
    }
    if (!state.connectedServer || isTauri) return;
    const kbs = audioEngine.settings.keybinds || {};
    for (const [act, kb] of Object.entries(kbs)) {
      if (keybindMatchesMouseEvent(kb, e)) {
        e.preventDefault();
        if (kb.code === 'MouseRight') suppressNextContextMenu = true;
        runShortcutAction(act);
        return;
      }
    }
  }, true);

  window.addEventListener('auxclick', (e) => {
    const code = mouseButtonToCode(e.button);
    if (state.recordingPttKey || state.recordingKeybindAction || (code && isMouseCodeBound(code))) {
      e.preventDefault();
    }
  }, true);

  window.addEventListener('contextmenu', (e) => {
    if (suppressNextContextMenu || state.recordingPttKey || state.recordingKeybindAction) {
      suppressNextContextMenu = false;
      e.preventDefault();
    }
  }, true);

  els.closeSet.addEventListener('click', closeSettingsModal);
  els.doneSet.addEventListener('click', closeSettingsModal);
  els.modal.addEventListener('click', (e) => { if (e.target === els.modal) closeSettingsModal(); });
  document.querySelectorAll('#settings-modal .tab-btn').forEach((b) => b.addEventListener('click', () => switchTab(b.dataset.tab)));

  els.setInDev.addEventListener('change', () => applySetting({ inputDeviceId: els.setInDev.value }));
  els.setOutDev.addEventListener('change', () => applySetting({ outputDeviceId: els.setOutDev.value }).then(() => audioEngine.playSound('unmute')));
  els.setInVol.addEventListener('input', () => applySetting({ inputVolume: Number(els.setInVol.value) }));
  els.setOutVol.addEventListener('input', () => applySetting({ outputVolume: Number(els.setOutVol.value) }));
  els.btnMicTest.addEventListener('click', async () => {
    if (!audioEngine.rawMicStream) {
      try { await audioEngine.initMicrophone(); state.micReady = true; } catch { showToast('Mikrofon açılamadı', 'error'); return; }
    }
    const next = !audioEngine.isTestingMic;
    audioEngine.setTestLoopback(next);
    els.btnMicTest.textContent = next ? 'Testi Durdur' : 'Testi Başlat';
    els.btnMicTest.classList.toggle('btn-primary', next);
    els.btnMicTest.classList.toggle('btn-secondary', !next);
  });
  els.setNsMode.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => applySetting({ noiseSuppressionMode: b.dataset.value })));
  els.setInMode.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => {
    applySetting({ inputMode: b.dataset.value }).then(() => syncGlobalShortcutsToDesktop());
  }));
  els.setVadAuto.addEventListener('change', () => applySetting({ vadAuto: els.setVadAuto.checked }));
  els.setVadThr.addEventListener('input', () => applySetting({ vadThresholdDb: Number(els.setVadThr.value) }));
  els.btnRecPtt.addEventListener('click', () => {
    state.recordingPttKey = true;
    state.recordingKeybindAction = null;
    els.btnRecPtt.textContent = 'Tuş veya mouse...';
    if (isTauri) tauriInvoke('set_global_ptt', { code: null }).catch(() => {});
  });
  els.setPttRel.addEventListener('input', () => applySetting({ pttReleaseMs: Number(els.setPttRel.value) }));
  els.setEcho.addEventListener('change', () => applySetting({ echoCancellation: els.setEcho.checked }));
  els.setAgc.addEventListener('change', () => applySetting({ autoGainControl: els.setAgc.checked }));
  els.setSfx.addEventListener('change', () => {
    applySetting({ soundEffects: els.setSfx.checked }).then(() => {
      if (els.setSfx.checked) audioEngine.playSound('unmute');
    });
  });
  els.setSfxVol.addEventListener('input', () => applySetting({ sfxVolume: Number(els.setSfxVol.value) }));
  els.setSfxVol.addEventListener('change', () => audioEngine.playSound('click'));
  els.setBitrate.addEventListener('change', () => applySetting({ audioBitrate: Number(els.setBitrate.value) }));
  els.setVidDev.addEventListener('change', async () => {
    await applySetting({ videoDeviceId: els.setVidDev.value });
    if (state.camOn) { stopCamera(); await toggleCamera(); }
  });
  els.setVidQ.addEventListener('change', async () => {
    await applySetting({ videoQuality: els.setVidQ.value });
    if (state.camOn) { stopCamera(); await toggleCamera(); }
  });
  const applyLiveScreenQuality = async (nextQ) => {
    await applySetting({ screenQuality: nextQ });
    if (els.setScreenQ) els.setScreenQ.value = nextQ;
    if (els.streamQualityQuick) els.streamQualityQuick.value = nextQ;
    const sq = getScreenQualityProfile(nextQ);
    if (state.screenOn && state.localScreenStream) {
      const vt = state.localScreenStream.getVideoTracks()[0];
      if (vt && typeof vt.applyConstraints === 'function') {
        vt.applyConstraints({
          width: { ideal: sq.w, max: sq.w },
          height: { ideal: sq.h, max: sq.h },
          frameRate: { ideal: sq.fps, max: sq.fps },
        }).catch(() => {});
      }
      if (mesh) mesh.updateScreenQuality();
      if (videoRelayTimer) { clearInterval(videoRelayTimer); videoRelayTimer = null; }
      syncVideoRelaySender();
      showToast(`Yayın kalitesi canlı güncellendi: ${sq.label}`, 'success');
    }
  };
  els.setScreenQ.addEventListener('change', () => applyLiveScreenQuality(els.setScreenQ.value));
  if (els.streamQualityQuick) {
    els.streamQualityQuick.addEventListener('change', () => applyLiveScreenQuality(els.streamQualityQuick.value));
  }
  if (els.setNotifyMode) {
    els.setNotifyMode.querySelectorAll('button').forEach((b) => {
      b.addEventListener('click', () => {
        maybeRequestWebNotifPermission();
        applySetting({ desktopNotifyMode: b.dataset.value });
      });
    });
  }
  els.setChatSounds.addEventListener('change', () => {
    applySetting({ chatSounds: els.setChatSounds.checked }).then(() => {
      if (els.setChatSounds.checked) audioEngine.playSound('chat');
    });
  });
  els.setJoinMuted.addEventListener('change', () => applySetting({ joinMuted: els.setJoinMuted.checked }));
  if (els.setGameActivity) {
    els.setGameActivity.addEventListener('change', () => {
      const val = els.setGameActivity.checked;
      applySetting({ shareGameActivity: val });
      if (!val && state.currentActivity) {
        state.currentActivity = null;
        wsSend({ type: 'state', activity: null });
      }
    });
  }
  els.setCloseToTray.addEventListener('change', () => {
    const val = els.setCloseToTray.checked;
    applySetting({ closeToTray: val });
    if (isTauri) tauriInvoke('set_close_to_tray', { enabled: val }).catch(() => {});
  });

  document.querySelectorAll('.kb-btn[data-kb]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const act = btn.dataset.kb;
      const next = state.recordingKeybindAction === act ? null : act;
      state.recordingKeybindAction = next;
      state.recordingPttKey = false;
      renderKeybindsUI();
      if (isTauri) {
        if (next) tauriInvoke('set_global_shortcuts', { bindings: [] }).catch(() => {});
        else syncGlobalShortcutsToDesktop();
      }
    });
  });
  document.querySelectorAll('.kb-clear-btn[data-kb-clear]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const act = btn.dataset.kbClear;
      const nextKbs = { ...(audioEngine.settings.keybinds || {}), [act]: null };
      applySetting({ keybinds: nextKbs }).then(() => {
        syncGlobalShortcutsToDesktop();
        showToast('Kısayol kaldırıldı');
      });
    });
  });

  els.btnVidPrev.addEventListener('click', async () => {
    if (state.previewCamStream) { stopVidPrev(); return; }
    try {
      const vc = audioEngine.settings.videoDeviceId !== 'default' ? { deviceId: { ideal: audioEngine.settings.videoDeviceId } } : true;
      state.previewCamStream = await navigator.mediaDevices.getUserMedia({ video: vc, audio: false });
      els.vidPrev.srcObject = state.previewCamStream;
      els.vidPh.classList.add('hidden');
      els.btnVidPrev.textContent = 'Durdur';
    } catch { showToast('Kamera açılamadı', 'error'); }
  });
  els.resetSet.addEventListener('click', async () => {
    const fresh = { ...DEFAULT_AUDIO_SETTINGS, keybinds: { ...DEFAULT_AUDIO_SETTINGS.keybinds } };
    await applySetting(fresh);
    if (isTauri) {
      await tauriInvoke('set_close_to_tray', { enabled: true }).catch(() => {});
      await syncGlobalShortcutsToDesktop();
    }
    audioEngine.playSound('unmute');
    showToast('Tüm ayarlar ve kısayollar sıfırlandı', 'success');
  });
  navigator.mediaDevices?.addEventListener?.('devicechange', () => {
    populateDevices();
    if (voiceConn.status === 'connected' || audioEngine.rawMicStream) {
      audioEngine.scheduleDeviceRecovery('devicechange');
    }
  });
  document.addEventListener('visibilitychange', () => {
    setAppHidden(document.hidden);
    syncVoiceDurationTimer();
    if (!document.hidden) {
      state.windowFocused = true;
      updateReadProgressFromViewport();
    }
  });
  window.addEventListener('focus', () => {
    state.windowFocused = true;
    updateReadProgressFromViewport();
  });
  window.addEventListener('blur', () => {
    state.windowFocused = false;
  });
  window.addEventListener('online', () => {
    if (state.session && (!ws || ws.readyState !== WebSocket.OPEN)) {
      openWs();
    }
  });
  window.addEventListener('beforeunload', () => {
    savePcBackupNow();
    voiceConn.token++;
    cleanupVoiceSession({ releaseMic: true, resetContext: true, notifyServer: true });
    state.connectedServer = false;
    if (ws) {
      ws.onclose = null;
      try { ws.close(1000, 'unload'); } catch {}
    }
  });
}

(async function boot() {
  document.querySelectorAll('#msg-ctx-quick-reacts .quick-react-btn[data-emoji]').forEach((btn) => {
    if (btn.dataset.emoji) btn.innerHTML = twemojiImgHtml(btn.dataset.emoji);
  });
  syncProfileUI(false);
  updateControlsUI();
  bindEvents();
  await initDesktop();
  await resolveCloudServerUrl();
  const initialBk = await initPcBackupFromDisk();

  // Web tarayıcısından /davet/KOD ile açıldıysa davet kodunu yakala
  if (!isTauri) {
    const webInvite = parseInviteCode(window.location.href);
    if (webInvite) {
      state.pendingInviteCode = webInvite;
      try { window.history.replaceState({}, '', '/'); } catch {}
    }
  }

  // Kayıtlı şifreli oturum (Windows DPAPI) varsa isim ekranını HİÇ göstermeden direkt otomatik giriş yap!
  const storedSession = await loadSecureSession();
  if (storedSession) {
    state.session = storedSession;
    // En son girdiğin sunucuyu yerel yedekten ön-yükle (bulut sunucusu yeniden başlamış olsa bile!)
    if (initialBk?.lastServerId && !state.groupId) {
      state.groupId = initialBk.lastServerId;
      state.activeTextChannelId = initialBk.lastTextChannelId || null;
    }
    syncProfileUI(false);
    showScreen('reconnecting', 'Bağlanılıyor...', 'Oturumun doğrulanıyor...');
    await connectWithSession();
  } else {
    showScreen('lobby');
    els.lobbyNick.focus();
  }

  initAutoUpdater();
  initGameActivityWatcher();
})();

function initGameActivityWatcher() {
  if (!isTauri) return;
  const poll = async () => {
    if (!state.connectedServer || !ws || ws.readyState !== WebSocket.OPEN) return;
    if (audioEngine.settings.shareGameActivity === false) {
      if (state.currentActivity) {
        state.currentActivity = null;
        wsSend({ type: 'state', activity: null });
      }
      return;
    }
    try {
      const gameName = await tauriInvoke('detect_running_game');
      const prevName = state.currentActivity?.name || null;
      if (gameName && gameName !== prevName) {
        state.currentActivity = { name: gameName, startedAt: Date.now() };
        wsSend({ type: 'state', activity: state.currentActivity });
      } else if (!gameName && prevName) {
        state.currentActivity = null;
        wsSend({ type: 'state', activity: null });
      }
    } catch {}
  };
  setTimeout(poll, 8000);
  setInterval(poll, 25_000);
}

// =========================================================================
// OTOMATİK GÜNCELLEME (GitHub Releases — aso6060/cakmadc)
// =========================================================================
const UPDATE_API_URL = 'https://api.github.com/repos/aso6060/cakmadc/releases/latest';
let currentAppVersion = '1.0.0';
let pendingUpdateInfo = null;
let updateInstalling = false;

function compareSemver(a, b) {
  const pa = String(a || '0').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '0').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

async function checkForAppUpdate(manual = false) {
  if (!isTauri) {
    if (manual) showToast('Tarayıcı sürümü her zaman günceldir', 'success');
    return;
  }
  const statusEl = document.getElementById('settings-update-status');
  const btnCheck = document.getElementById('btn-check-update');
  if (manual && statusEl) statusEl.textContent = 'GitHub üzerinden kontrol ediliyor...';
  if (manual && btnCheck) btnCheck.disabled = true;

  try {
    let rel = null;
    if (isTauri && tauriInvoke) {
      const rawJson = await tauriInvoke('check_latest_release');
      rel = JSON.parse(rawJson);
    } else {
      const res = await fetch(UPDATE_API_URL, {
        headers: { Accept: 'application/vnd.github+json' },
        cache: 'no-store',
      });
      if (res.status === 404) {
        if (statusEl) statusEl.textContent = `Güncel sürüm (v${currentAppVersion})`;
        if (manual) showToast('Henüz yeni bir sürüm yayınlanmamış', 'success');
        return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      rel = await res.json();
    }
    const remoteTag = String(rel?.tag_name || '').trim();
    const remoteVer = remoteTag.replace(/^v/i, '');
    const assets = Array.isArray(rel?.assets) ? rel.assets : [];
    const exeAsset =
      assets.find((a) => /^cakmadc\.exe$/i.test(a.name || '')) ||
      assets.find((a) => /\.exe$/i.test(a.name || ''));

    if (!remoteVer || !exeAsset || !exeAsset.browser_download_url) {
      if (statusEl) statusEl.textContent = `Güncel sürüm (v${currentAppVersion})`;
      if (manual) showToast(`ÇakmaDC güncel (v${currentAppVersion})`, 'success');
      return;
    }

    if (compareSemver(remoteVer, currentAppVersion) > 0) {
      pendingUpdateInfo = {
        version: remoteVer,
        tag: remoteTag,
        notes: String(rel.body || '').split('\n').map((l) => l.trim()).find(Boolean) || 'Yeni özellikler ve düzeltmeler.',
        url: exeAsset.browser_download_url,
      };
      if (statusEl) statusEl.textContent = `Yeni sürüm bulundu: v${remoteVer} (Mevcut: v${currentAppVersion})`;
      if (btnCheck) btnCheck.textContent = `v${remoteVer} Kur`;
      const dismissedVer = (() => { try { return sessionStorage.getItem('cakmadc_dismissed_update') || ''; } catch { return ''; } })();
      const banner = document.getElementById('update-banner');
      const bTitle = document.getElementById('update-banner-title');
      const bNotes = document.getElementById('update-banner-notes');
      if (bTitle) bTitle.textContent = `Yeni sürüm hazır: v${remoteVer}`;
      if (bNotes) bNotes.textContent = pendingUpdateInfo.notes;
      if (banner && (manual || dismissedVer !== remoteVer)) banner.classList.remove('hidden');
      if (manual) showToast(`Yeni sürüm hazır: v${remoteVer}`, 'success');
    } else {
      pendingUpdateInfo = null;
      const banner = document.getElementById('update-banner');
      if (banner) banner.classList.add('hidden');
      if (statusEl) statusEl.textContent = `Güncel sürümü kullanıyorsun (v${currentAppVersion})`;
      if (btnCheck) btnCheck.textContent = 'Güncelleme Denetle';
      if (manual) showToast(`ÇakmaDC zaten güncel (v${currentAppVersion})`, 'success');
    }
  } catch (err) {
    if (manual) {
      const msg = String(err?.message || err || 'Bağlantı hatası');
      if (statusEl) statusEl.textContent = `Güncelleme kontrolü başarısız: ${msg}`;
      showToast(`Güncelleme kontrol edilemedi: ${msg}`, 'error');
    }
  } finally {
    if (btnCheck) btnCheck.disabled = false;
  }
}

async function runAppUpdateInstall() {
  if (!isTauri || !pendingUpdateInfo || updateInstalling) return;
  updateInstalling = true;
  const btnNow = document.getElementById('btn-update-now');
  const btnCheck = document.getElementById('btn-check-update');
  const statusEl = document.getElementById('settings-update-status');
  if (btnNow) { btnNow.disabled = true; btnNow.textContent = 'İndiriliyor...'; }
  if (btnCheck) { btnCheck.disabled = true; btnCheck.textContent = 'İndiriliyor...'; }
  if (statusEl) statusEl.textContent = `v${pendingUpdateInfo.version} indiriliyor ve kuruluyor...`;
  showToast(`v${pendingUpdateInfo.version} indiriliyor, uygulama otomatik yeniden başlayacak...`, 'success');

  try {
    await tauriInvoke('install_update', { downloadUrl: pendingUpdateInfo.url });
  } catch (err) {
    updateInstalling = false;
    if (btnNow) { btnNow.disabled = false; btnNow.textContent = 'Şimdi Güncelle'; }
    if (btnCheck) { btnCheck.disabled = false; btnCheck.textContent = `v${pendingUpdateInfo.version} Kur`; }
    if (statusEl) statusEl.textContent = `Güncelleme hatası: ${err}`;
    showToast(`Güncelleme kurulamadı: ${err}`, 'error');
  }
}

async function initAutoUpdater() {
  const verEl = document.getElementById('settings-app-version');
  const cardEl = document.getElementById('update-settings-card');
  const btnCheck = document.getElementById('btn-check-update');
  const btnNow = document.getElementById('btn-update-now');
  const btnLater = document.getElementById('btn-update-later');
  const banner = document.getElementById('update-banner');

  if (!isTauri) {
    if (cardEl) cardEl.classList.add('hidden');
    return;
  }

  try {
    const v = await tauriInvoke('get_app_version');
    if (v) currentAppVersion = String(v);
  } catch {}
  if (verEl) verEl.textContent = `v${currentAppVersion}`;

  if (btnCheck) {
    btnCheck.addEventListener('click', () => {
      if (pendingUpdateInfo) runAppUpdateInstall();
      else checkForAppUpdate(true);
    });
  }
  if (btnNow) btnNow.addEventListener('click', () => runAppUpdateInstall());
  if (btnLater) btnLater.addEventListener('click', () => {
    banner?.classList.add('hidden');
    if (pendingUpdateInfo?.version) {
      try { sessionStorage.setItem('cakmadc_dismissed_update', pendingUpdateInfo.version); } catch {}
    }
  });

  // Açılıştan 5 sn sonra sessizce kontrol et, ardından her 30 dakikada bir tekrar kontrol et
  setTimeout(() => checkForAppUpdate(false), 5000);
  setInterval(() => {
    if (!document.hidden && !updateInstalling) checkForAppUpdate(false);
  }, 30 * 60 * 1000);
}

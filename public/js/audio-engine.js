export const DEFAULT_AUDIO_SETTINGS = {
  inputDeviceId: 'default',
  outputDeviceId: 'default',
  videoDeviceId: 'default',
  videoQuality: '720',
  screenQuality: '720_30',
  inputVolume: 100,
  outputVolume: 100,
  noiseSuppressionMode: 'standard',
  echoCancellation: true,
  autoGainControl: true,
  inputMode: 'vad',
  vadAuto: true,
  vadThresholdDb: -54,
  pttKey: 'KeyV',
  pttKeyLabel: 'V',
  pttReleaseMs: 240,
  audioBitrate: 128,
  soundEffects: true,
  sfxVolume: 100,
  chatSounds: false,
  desktopNotifyMode: 'mentions',
  shareGameActivity: true,
  joinMuted: false,
  closeToTray: true,
  keybinds: {
    mute: { code: 'KeyM', ctrl: true, shift: true, alt: false, label: 'Ctrl + Shift + M', accel: 'Control+Shift+KeyM' },
    deafen: { code: 'KeyD', ctrl: true, shift: true, alt: false, label: 'Ctrl + Shift + D', accel: 'Control+Shift+KeyD' },
    disconnect: null,
    camera: null,
    screen: null,
  },
};

// Dedicated Real-Time Audio Thread Worklet (immune to UI/Game FPS drops & GC pauses -> ZERO crackle!)
const WORKLET_CODE = `
class CakmaCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.enabled = false;
    this.sr = sampleRate || 48000;
    this.stride = this.sr >= 44000 ? 3 : (this.sr >= 28000 ? 2 : 1);
    this.targetRate = Math.round(this.sr / this.stride);
    this.frameSamples = Math.max(320, Math.round(this.targetRate * 0.04)); // 40ms wideband 16kHz frames (33% less TCP bandwidth!)
    this.outBuf = new Int16Array(this.frameSamples);
    this.outPos = 0;
    this.prev1 = 0;
    this.prev2 = 0;
    this.inSkip = 0;
    this.hangFrames = 0;
    this.wasSending = false;
    this.framePeak = 0;

    this.port.onmessage = (e) => {
      if (e.data && typeof e.data.enabled === 'boolean') {
        this.enabled = e.data.enabled;
        if (!this.enabled) {
          this.outPos = 0;
          this.hangFrames = 0;
          this.wasSending = false;
        }
      }
    };
  }

  process(inputs) {
    if (!this.enabled) return true;
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;

    const len = ch.length;
    for (let i = 0; i < len; i++) {
      const cur = ch[i];
      const a = cur < 0 ? -cur : cur;
      if (a > this.framePeak) this.framePeak = a;

      if (this.stride === 3) {
        // 3-tap anti-aliasing box filter before 3:1 downsample (48kHz -> 16kHz crisp wideband voice)
        if (this.inSkip === 2) {
          let s = 0.333333 * (this.prev2 + this.prev1 + cur);
          if (s > 0.96 || s < -0.96) s = Math.tanh(s);
          this.outBuf[this.outPos++] = (s * 32767) | 0;
          this.inSkip = 0;
        } else {
          this.inSkip++;
        }
        this.prev2 = this.prev1;
        this.prev1 = cur;
      } else if (this.stride === 2) {
        // 3-tap [0.25, 0.5, 0.25] FIR anti-aliasing filter before 2:1 downsample -> crisp, zero buzz!
        if ((this.inSkip & 1) === 1) {
          let s = 0.25 * this.prev2 + 0.5 * this.prev1 + 0.25 * cur;
          if (s > 0.96 || s < -0.96) s = Math.tanh(s);
          this.outBuf[this.outPos++] = (s * 32767) | 0;
        }
        this.prev2 = this.prev1;
        this.prev1 = cur;
        this.inSkip ^= 1;
      } else {
        let s = cur;
        if (s > 0.96 || s < -0.96) s = Math.tanh(s);
        this.outBuf[this.outPos++] = (s * 32767) | 0;
      }

      if (this.outPos >= this.frameSamples) {
        this._flushFrame();
      }
    }
    return true;
  }

  _flushFrame() {
    const peak = this.framePeak;
    this.framePeak = 0;
    this.outPos = 0;

    if (peak >= 0.0006) {
      this.hangFrames = 8; // ~320ms smooth tail
    } else if (this.hangFrames > 0) {
      this.hangFrames--;
    } else {
      this.wasSending = false;
      return;
    }

    const isStart = !this.wasSending;
    const isEnd = this.hangFrames === 0;
    this.wasSending = !isEnd;

    const ab = new ArrayBuffer(8 + this.frameSamples * 2);
    const dv = new DataView(ab);
    dv.setUint8(0, 0x43); dv.setUint8(1, 0x44); dv.setUint8(2, 0x41); dv.setUint8(3, 0x31);
    dv.setUint32(4, this.targetRate, true);
    const dst = new Int16Array(ab, 8, this.frameSamples);
    dst.set(this.outBuf);

    const fade = 48;
    if (isStart) {
      for (let i = 0; i < fade; i++) dst[i] = (dst[i] * (i / fade)) | 0;
    }
    if (isEnd) {
      for (let i = 0; i < fade; i++) {
        const idx = this.frameSamples - 1 - i;
        dst[idx] = (dst[idx] * (i / fade)) | 0;
      }
    }
    this.port.postMessage(ab, [ab]);
  }
}

class CakmaPlaybackProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.peers = new Map();
    this.masterVol = 1.0;
    this.deafened = false;
    this.ctxRate = sampleRate || 48000;

    this.port.onmessage = (e) => {
      const d = e.data;
      if (!d) return;
      if (d.type === 'pcm') {
        this._push(d.peerId, d.samples, d.sampleRate, d.volume);
      } else if (d.type === 'vol') {
        const p = this.peers.get(d.peerId);
        if (p) p.vol = d.volume;
      } else if (d.type === 'master') {
        this.masterVol = d.master;
        this.deafened = d.deafened;
      } else if (d.type === 'remove') {
        this.peers.delete(d.peerId);
      } else if (d.type === 'clear') {
        this.peers.clear();
      }
    };
  }

  _push(peerId, samples, srcRate, volume) {
    let p = this.peers.get(peerId);
    if (!p) {
      p = {
        cap: 16384,
        mask: 16383,
        buf: new Float32Array(16384),
        w: 0,
        r: 0,
        primed: false,
        lastOut: 0,
        prevIn: 0,
        frac: 0,
        vol: volume ?? 1.0,
        lastPushFrame: currentFrame,
      };
      this.peers.set(peerId, p);
    }
    p.lastPushFrame = currentFrame;
    if (typeof volume === 'number' && Number.isFinite(volume)) p.vol = volume;
    const rate = srcRate || 24000;
    const step = rate / this.ctxRate;
    const len = samples.length;
    let pos = p.frac;
    let prev = p.prevIn;

    while (pos < len) {
      const idx = pos | 0;
      const f = pos - idx;
      const s0 = idx === 0 ? prev : samples[idx - 1] / 32768;
      const s1 = samples[idx] / 32768;
      const val = s0 + (s1 - s0) * f;
      const nw = (p.w + 1) & p.mask;
      if (nw === p.r) p.r = (p.r + 1) & p.mask;
      p.buf[p.w] = val;
      p.w = nw;
      pos += step;
    }
    p.frac = pos - len;
    if (len > 0) p.prevIn = samples[len - 1] / 32768;

    const avail = (p.w - p.r) & p.mask;
    const primeTarget = (this.ctxRate * 0.12) | 0; // 120ms jitter cushion for silky Frankfurt relay under game load
    if (!p.primed && avail >= primeTarget) p.primed = true;
    const maxKeep = (this.ctxRate * 0.34) | 0;
    if (avail > maxKeep) {
      const keep = (this.ctxRate * 0.13) | 0;
      p.r = (p.w - keep) & p.mask;
    }
  }

  process(_inputs, outputs) {
    const out = outputs[0] && outputs[0][0];
    if (!out) return true;
    out.fill(0);
    if (this.deafened || this.peers.size === 0) return true;

    const n = out.length;
    const staleLimit = this.ctxRate * 10;
    for (const [pid, p] of this.peers.entries()) {
      if (currentFrame - p.lastPushFrame > staleLimit && p.r === p.w) {
        this.peers.delete(pid);
        continue;
      }
      const g = p.vol * this.masterVol;
      if (g <= 0.0001) {
        p.r = p.w;
        p.primed = false;
        p.lastOut = 0;
        continue;
      }
      if (!p.primed) continue;

      let r = p.r;
      let last = p.lastOut;
      if (r === p.w) {
        if (Math.abs(last) > 0.0001) {
          for (let i = 0; i < n; i++) {
            last *= 0.93;
            out[i] += last * g;
          }
          p.lastOut = Math.abs(last) < 0.0001 ? 0 : last;
        } else {
          p.primed = false;
        }
        continue;
      }

      for (let i = 0; i < n; i++) {
        if (r !== p.w) {
          last = p.buf[r];
          r = (r + 1) & p.mask;
          out[i] += last * g;
        } else {
          last *= 0.93;
          out[i] += last * g;
        }
      }
      p.r = r;
      p.lastOut = last;
    }

    for (let i = 0; i < n; i++) {
      const x = out[i];
      if (x > 0.92 || x < -0.92) out[i] = Math.tanh(x);
    }
    return true;
  }
}

class CakmaScreenCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.enabled = false;
    this.sr = sampleRate || 48000;
    this.stride = this.sr >= 40000 ? 2 : 1;
    this.targetRate = Math.round(this.sr / this.stride);
    this.frameSamples = this.stride === 2 ? 960 : 1920; // 40ms frames @ 24kHz
    this.outBuf = new Int16Array(this.frameSamples);
    this.outPos = 0;
    this.prev1 = 0;
    this.prev2 = 0;
    this.inSkip = 0;
    this.hangFrames = 0;
    this.wasSending = false;
    this.framePeak = 0;

    this.port.onmessage = (e) => {
      if (e.data && typeof e.data.enabled === 'boolean') {
        this.enabled = e.data.enabled;
        if (!this.enabled) {
          this.outPos = 0;
          this.hangFrames = 0;
          this.wasSending = false;
        }
      }
    };
  }

  process(inputs) {
    if (!this.enabled) return true;
    const inp = inputs[0];
    if (!inp || !inp[0]) return true;
    const ch0 = inp[0];
    const ch1 = inp[1] || null;
    const len = ch0.length;

    for (let i = 0; i < len; i++) {
      // Mix stereo desktop audio down to mono cleanly so neither L nor R channel is lost!
      const cur = ch1 ? 0.5 * (ch0[i] + ch1[i]) : ch0[i];
      const a = cur < 0 ? -cur : cur;
      if (a > this.framePeak) this.framePeak = a;

      if (this.stride === 2) {
        if ((this.inSkip & 1) === 1) {
          let s = 0.25 * this.prev2 + 0.5 * this.prev1 + 0.25 * cur;
          if (s > 0.96 || s < -0.96) s = Math.tanh(s);
          this.outBuf[this.outPos++] = (s * 32767) | 0;
        }
        this.prev2 = this.prev1;
        this.prev1 = cur;
        this.inSkip ^= 1;
      } else {
        let s = cur;
        if (s > 0.96 || s < -0.96) s = Math.tanh(s);
        this.outBuf[this.outPos++] = (s * 32767) | 0;
      }

      if (this.outPos >= this.frameSamples) {
        this._flushFrame();
      }
    }
    return true;
  }

  _flushFrame() {
    const peak = this.framePeak;
    this.framePeak = 0;
    this.outPos = 0;

    if (peak >= 0.00015) {
      this.hangFrames = 12; // ~480ms tail for quiet passages in games/movies
    } else if (this.hangFrames > 0) {
      this.hangFrames--;
    } else {
      this.wasSending = false;
      return;
    }

    const isStart = !this.wasSending;
    const isEnd = this.hangFrames === 0;
    this.wasSending = !isEnd;

    const ab = new ArrayBuffer(8 + this.frameSamples * 2);
    const dv = new DataView(ab);
    dv.setUint8(0, 0x43); dv.setUint8(1, 0x44); dv.setUint8(2, 0x53); dv.setUint8(3, 0x31); // "CDS1"
    dv.setUint32(4, this.targetRate, true);
    const dst = new Int16Array(ab, 8, this.frameSamples);
    dst.set(this.outBuf);

    const fade = 32;
    if (isStart) {
      for (let i = 0; i < fade; i++) dst[i] = (dst[i] * (i / fade)) | 0;
    }
    if (isEnd) {
      for (let i = 0; i < fade; i++) {
        const idx = this.frameSamples - 1 - i;
        dst[idx] = (dst[idx] * (i / fade)) | 0;
      }
    }
    this.port.postMessage(ab, [ab]);
  }
}

class CakmaRnnoiseProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ready = false;
    this.bypass = true;
    this.ex = null;
    this.mem = null;
    this.st = 0;
    this.ptr = 0;
    this.inBuf = new Float32Array(480);
    this.inPos = 0;
    this.outRing = new Float32Array(4096);
    this.outRead = 0;
    this.outWrite = 0;
    this.outAvail = 0;

    this.port.onmessage = async (e) => {
      const d = e.data;
      if (!d) return;
      if (d.type === 'init-wasm' && d.bytes && !this.ex) {
        try {
          let memRef = null;
          const res = await WebAssembly.instantiate(d.bytes, {
            a: {
              a: (req) => {
                try {
                  memRef.grow(Math.ceil((req - memRef.buffer.byteLength) / 65536));
                  return 1;
                } catch { return 0; }
              },
              b: (dst, src, num) => {
                new Uint8Array(memRef.buffer).copyWithin(dst, src, src + num);
              },
            },
          });
          const ex = res.instance.exports;
          memRef = ex.c;
          ex.d();
          const st = ex.f(0);
          const ptr = ex.g(480 * 4);
          this.ex = ex;
          this.mem = ex.c;
          this.st = st;
          this.ptr = ptr;
          this.ready = true;
          this.bypass = false;
          this.port.postMessage({ type: 'ready' });
        } catch {
          this.ready = false;
          this.bypass = true;
        }
      } else if (d.type === 'bypass') {
        this.bypass = Boolean(d.bypass);
      } else if (d.type === 'destroy') {
        this.ready = false;
        this.bypass = true;
        if (this.ex) {
          try { if (this.st) this.ex.h(this.st); } catch {}
          try { if (this.ptr) this.ex.i(this.ptr); } catch {}
        }
        this.ex = null;
        this.mem = null;
        this.st = 0;
        this.ptr = 0;
      }
    };
  }

  process(inputs, outputs) {
    const inp = inputs[0] && inputs[0][0];
    const out = outputs[0] && outputs[0][0];
    if (!inp || !out) return true;
    const len = inp.length;
    if (!this.ready || this.bypass || !this.ex) {
      out.set(inp);
      return true;
    }
    const mask = this.outRing.length - 1;
    for (let i = 0; i < len; i++) {
      this.inBuf[this.inPos++] = inp[i];
      if (this.inPos === 480) {
        this.inPos = 0;
        const f32 = new Float32Array(this.mem.buffer, this.ptr, 480);
        for (let k = 0; k < 480; k++) f32[k] = this.inBuf[k] * 32768.0;
        this.ex.j(this.st, this.ptr, this.ptr);
        const denoised = new Float32Array(this.mem.buffer, this.ptr, 480);
        for (let k = 0; k < 480; k++) {
          this.outRing[this.outWrite] = denoised[k] * (1.0 / 32768.0);
          this.outWrite = (this.outWrite + 1) & mask;
          if (this.outAvail < this.outRing.length) this.outAvail++;
          else this.outRead = (this.outRead + 1) & mask;
        }
      }
    }
    if (this.outAvail >= len) {
      for (let i = 0; i < len; i++) {
        out[i] = this.outRing[this.outRead];
        this.outRead = (this.outRead + 1) & mask;
      }
      this.outAvail -= len;
    } else {
      out.fill(0);
    }
    return true;
  }
}

registerProcessor('cakma-capture', CakmaCaptureProcessor);
registerProcessor('cakma-screen-capture', CakmaScreenCaptureProcessor);
registerProcessor('cakma-playback', CakmaPlaybackProcessor);
registerProcessor('cakma-rnnoise', CakmaRnnoiseProcessor);
`;

export class AudioEngine {
  constructor(initialSettings = {}) {
    this.settings = { ...DEFAULT_AUDIO_SETTINGS, ...initialSettings };
    this.ctx = null;
    this.workletLoaded = false;
    this.workletLoading = null;
    this._micInitSeq = 0;
    this._micInitPromise = null;

    this.rawMicStream = null;
    this.micSource = null;
    this.highpass = null;
    this.lowpass = null;
    this.compressor = null;
    this.analyser = null;
    this.gateGain = null;
    this.inputGain = null;
    this.destNode = null;
    this.testGain = null;
    this.processedStream = null;
    this._meterBuf = null;

    this.captureWorklet = null;
    this.playbackWorklet = null;
    this.rnnoiseWorklet = null;
    this._rnnoiseWasmBytes = null;
    this._deviceRecoverTimer = null;
    this._recoveringDevices = false;
    this.onDeviceRecovered = null;

    this.isMuted = false;
    this.isDeafened = false;
    this.isTestingMic = false;
    this.isSpeaking = false;
    this.pttPressed = false;
    this.pttReleaseTimer = null;
    this.lastVoiceTs = 0;
    this.noiseFloorDb = -66;
    this.rafId = null;
    this.meterActive = false;

    this.peerOutputs = new Map();
    this.streamOutputs = new Map();
    this.screenAudioSource = null;
    this.screenCaptureWorklet = null;
    this.screenAudioTrack = null;
    this.screenRelaySendFn = null;
    this.screenRelayEnabled = false;
    this.relaySendFn = null;
    this.relayEnabled = false;
    this._idleSuspendTimer = null;

    this.onSpeakingChange = null;
    this.onLevelUpdate = null;
    this.onAutoplayBlocked = null;

    this._onKeyDown = this._handleKeyDown.bind(this);
    this._onKeyUp = this._handleKeyUp.bind(this);
    this._onMouseDown = this._handleMouseDown.bind(this);
    this._onMouseUp = this._handleMouseUp.bind(this);
    this._onGesture = this._handleUserGesture.bind(this);
    this._onBlur = () => { if (this.pttPressed && !this.externalPttActive) this.pttPressed = false; };
    this.externalPttActive = false;
    window.addEventListener('keydown', this._onKeyDown);
    window.addEventListener('keyup', this._onKeyUp);
    window.addEventListener('mousedown', this._onMouseDown);
    window.addEventListener('mouseup', this._onMouseUp);
    window.addEventListener('pointerdown', this._onGesture, { passive: true });
    window.addEventListener('keydown', this._onGesture, { passive: true });
    window.addEventListener('blur', this._onBlur);
  }

  _cancelIdleSuspend() {
    if (this._idleSuspendTimer) {
      clearTimeout(this._idleSuspendTimer);
      this._idleSuspendTimer = null;
    }
  }

  suspendIfIdle(delayMs = 0) {
    this._cancelIdleSuspend();
    const run = () => {
      this._idleSuspendTimer = null;
      if (!this.ctx || this.ctx.state !== 'running') return;
      if (this.rawMicStream || this.isTestingMic || this.relayEnabled || this.screenRelayEnabled || this.peerOutputs.size > 0 || this.streamOutputs.size > 0) return;
      this.ctx.suspend().catch(() => {});
    };
    if (delayMs > 0) this._idleSuspendTimer = setTimeout(run, delayMs);
    else run();
  }

  _handleUserGesture() {
    if (this.rawMicStream || this.peerOutputs.size > 0 || this.streamOutputs.size > 0 || this.relayEnabled || this.screenRelayEnabled) {
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      this.unlockAllPeerAudio();
    }
  }

  ensureContext() {
    this._cancelIdleSuspend();
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      // 'balanced' (~20ms WASAPI ring buffer) prevents game CPU/GPU DPC spikes from crackling audio
      this.ctx = new AC({ latencyHint: 'balanced' });
      this._applyContextSinkId();
      this._ensureWorklets();
    }
    if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
    return this.ctx;
  }

  async _ensureWorklets() {
    if (!this.ctx || !this.ctx.audioWorklet) return false;
    if (this.workletLoaded) return true;
    if (!this.workletLoading) {
      const blob = new Blob([WORKLET_CODE], { type: 'application/javascript' });
      const url = URL.createObjectURL(blob);
      this.workletLoading = this.ctx.audioWorklet
        .addModule(url)
        .then(() => {
          URL.revokeObjectURL(url);
          this.workletLoaded = true;
          this._mountPlaybackWorklet();
          this._mountCaptureWorklet();
          return true;
        })
        .catch(() => false);
    }
    return this.workletLoading;
  }

  _mountPlaybackWorklet() {
    if (!this.ctx || !this.workletLoaded || this.playbackWorklet) return;
    try {
      this.playbackWorklet = new AudioWorkletNode(this.ctx, 'cakma-playback', {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [1],
      });
      this.playbackWorklet.connect(this.ctx.destination);
      this._syncPlaybackMaster();
    } catch {}
  }

  _mountCaptureWorklet() {
    if (!this.ctx || !this.workletLoaded || !this.inputGain || this.captureWorklet) return;
    try {
      this.captureWorklet = new AudioWorkletNode(this.ctx, 'cakma-capture', {
        numberOfInputs: 1,
        numberOfOutputs: 0,
      });
      this.captureWorklet.port.onmessage = (e) => {
        if (this.relayEnabled && this.relaySendFn && !this.isMuted && !this.isDeafened) {
          this.relaySendFn(e.data);
        }
      };
      this.inputGain.connect(this.captureWorklet);
      this._syncCaptureState();
    } catch {}
  }

  _syncCaptureState() {
    const active = Boolean(this.relayEnabled && !this.isMuted && !this.isDeafened);
    if (this.captureWorklet) {
      this.captureWorklet.port.postMessage({ enabled: active });
    }
  }

  _syncPlaybackMaster() {
    if (this.playbackWorklet) {
      this.playbackWorklet.port.postMessage({
        type: 'master',
        master: Math.max(0, Math.min(1.5, this.settings.outputVolume / 100)),
        deafened: this.isDeafened,
      });
    }
  }

  async _applyContextSinkId() {
    if (this.ctx && typeof this.ctx.setSinkId === 'function' && this.settings.outputDeviceId && this.settings.outputDeviceId !== 'default') {
      try {
        await this.ctx.setSinkId(this.settings.outputDeviceId);
      } catch {}
    }
  }

  async _applyOutputDeviceToAll() {
    await this._applyContextSinkId();
    const sinkId = this.settings.outputDeviceId !== 'default' ? this.settings.outputDeviceId : '';
    for (const entry of this.peerOutputs.values()) {
      if (entry.audioEl && typeof entry.audioEl.setSinkId === 'function') {
        entry.audioEl.setSinkId(sinkId).catch(() => {});
      }
    }
    for (const entry of this.streamOutputs.values()) {
      if (entry.audioEl && typeof entry.audioEl.setSinkId === 'function') {
        entry.audioEl.setSinkId(sinkId).catch(() => {});
      }
    }
  }

  async initMicrophone() {
    const seq = ++this._micInitSeq;
    this.ensureContext();
    await this._ensureWorklets();
    if (seq !== this._micInitSeq) return null;
    this._stopRawMic();
    const mode = this.settings.noiseSuppressionMode;
    const isAi = mode === 'ai';
    const ns = mode !== 'off' && !isAi;
    const c = {
      echoCancellation: this.settings.echoCancellation,
      noiseSuppression: ns,
      autoGainControl: this.settings.autoGainControl,
      channelCount: this.settings.audioBitrate >= 256 && mode === 'off' ? 2 : 1,
    };
    if (this.settings.inputDeviceId && this.settings.inputDeviceId !== 'default') {
      c.deviceId = { ideal: this.settings.inputDeviceId };
    }
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: c, video: false });
    } catch (err) {
      if (seq !== this._micInitSeq) return null;
      if (c.deviceId) {
        delete c.deviceId;
        stream = await navigator.mediaDevices.getUserMedia({ audio: c, video: false });
      } else {
        throw err;
      }
    }
    // If cancelled by a newer init or cleanupVoice/releaseMicrophone while getUserMedia was pending,
    // immediately stop all tracks so no zombie microphone stream leaks!
    if (seq !== this._micInitSeq || !this.ctx || this.ctx.state === 'closed') {
      stream.getTracks().forEach((t) => t.stop());
      return null;
    }
    this._stopRawMic();
    this.rawMicStream = stream;
    const rawTrack = stream.getAudioTracks()[0];
    if (rawTrack) {
      rawTrack.addEventListener('ended', () => {
        if (this.rawMicStream === stream) {
          this.scheduleDeviceRecovery('mic-ended');
        }
      });
    }
    await this._syncRnnoiseNode();
    this._buildInputGraph();
    this.setMeterActive(true);
    return this.getProcessedTrack();
  }

  async _syncRnnoiseNode() {
    const wantAi = this.settings.noiseSuppressionMode === 'ai';
    if (!wantAi) {
      this._destroyRnnoiseNode();
      return;
    }
    if (!this.ctx || !this.workletLoaded) return;
    if (!this._rnnoiseWasmBytes) {
      try {
        const res = await fetch('/vendor/rnnoise.wasm');
        if (res.ok) this._rnnoiseWasmBytes = await res.arrayBuffer();
      } catch {}
    }
    if (!this._rnnoiseWasmBytes || !this.ctx || this.ctx.state === 'closed') return;
    if (!this.rnnoiseWorklet) {
      try {
        this.rnnoiseWorklet = new AudioWorkletNode(this.ctx, 'cakma-rnnoise', {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [1],
        });
        const copy = this._rnnoiseWasmBytes.slice(0);
        this.rnnoiseWorklet.port.postMessage({ type: 'init-wasm', bytes: copy }, [copy]);
      } catch {
        this.rnnoiseWorklet = null;
      }
    } else {
      this.rnnoiseWorklet.port.postMessage({ type: 'bypass', bypass: false });
    }
  }

  _destroyRnnoiseNode() {
    if (this.rnnoiseWorklet) {
      try { this.rnnoiseWorklet.port.postMessage({ type: 'destroy' }); } catch {}
      try { this.rnnoiseWorklet.disconnect(); } catch {}
      this.rnnoiseWorklet = null;
    }
    this._rnnoiseWasmBytes = null;
  }

  scheduleDeviceRecovery(reason = 'devicechange') {
    if (!this.rawMicStream && this.peerOutputs.size === 0) return;
    clearTimeout(this._deviceRecoverTimer);
    this._deviceRecoverTimer = setTimeout(() => {
      this._deviceRecoverTimer = null;
      this._runDeviceRecovery(reason);
    }, 750);
  }

  async _runDeviceRecovery(reason) {
    if (this._recoveringDevices) return;
    this._recoveringDevices = true;
    try {
      await this._applyOutputDeviceToAll();
      if (this.rawMicStream) {
        const curTrack = this.rawMicStream.getAudioTracks()[0];
        const broken = !curTrack || curTrack.readyState !== 'live' || reason === 'mic-ended';
        if (broken) {
          const newTrack = await this.initMicrophone();
          if (newTrack && this.onDeviceRecovered) {
            this.onDeviceRecovered(newTrack, reason);
          }
        }
      }
    } catch {}
    finally {
      this._recoveringDevices = false;
    }
  }

  _stopRawMic() {
    if (this.micSource) {
      try { this.micSource.disconnect(); } catch {}
      this.micSource = null;
    }
    if (this.rawMicStream) {
      this.rawMicStream.getTracks().forEach((t) => t.stop());
      this.rawMicStream = null;
    }
  }

  releaseMicrophone() {
    this._micInitSeq++;
    this.setRelayTransport(false, null);
    this.setMeterActive(false);
    this.setTestLoopback(false);
    if (this.pttReleaseTimer) {
      clearTimeout(this.pttReleaseTimer);
      this.pttReleaseTimer = null;
    }
    this.pttPressed = false;
    this._stopRawMic();
    this.isSpeaking = false;
    this.suspendIfIdle(600);
  }

  detachAllPeers() {
    for (const pid of Array.from(this.peerOutputs.keys())) {
      this._detachDirectPeerAudio(pid);
    }
    for (const pid of Array.from(this.streamOutputs.keys())) {
      this._detachDirectStreamAudio(pid);
    }
    this.clearAllRelayAudio();
  }

  // Idempotent complete voice teardown (safe to call multiple times)
  cleanupVoice({ releaseMic = true, resetContext = false } = {}) {
    this.stopScreenAudioRelay();
    this.setRelayTransport(false, null);
    this.detachAllPeers();
    if (releaseMic) {
      this._micInitSeq++;
      this.setMeterActive(false);
      this.setTestLoopback(false);
      if (this.pttReleaseTimer) {
        clearTimeout(this.pttReleaseTimer);
        this.pttReleaseTimer = null;
      }
      this.pttPressed = false;
      this.externalPttActive = false;
      this._stopRawMic();
      this._destroyRnnoiseNode();
      this.isSpeaking = false;
    }
    if (resetContext && releaseMic && this.ctx) {
      this._cancelIdleSuspend();
      this._destroyRnnoiseNode();
      try { this.captureWorklet?.disconnect(); } catch {}
      try { this.playbackWorklet?.disconnect(); } catch {}
      try { this.highpass?.disconnect(); } catch {}
      try { this.lowpass?.disconnect(); } catch {}
      try { this.compressor?.disconnect(); } catch {}
      try { this.analyser?.disconnect(); } catch {}
      try { this.gateGain?.disconnect(); } catch {}
      try { this.inputGain?.disconnect(); } catch {}
      try { this.testGain?.disconnect(); } catch {}
      try { this.destNode?.disconnect?.(); } catch {}
      const oldCtx = this.ctx;
      this.ctx = null;
      this.workletLoaded = false;
      this.workletLoading = null;
      this.captureWorklet = null;
      this.playbackWorklet = null;
      this.highpass = null;
      this.lowpass = null;
      this.compressor = null;
      this.analyser = null;
      this.gateGain = null;
      this.inputGain = null;
      this.destNode = null;
      this.testGain = null;
      this.processedStream = null;
      this._meterBuf = null;
      try { oldCtx.close().catch(() => {}); } catch {}
    } else if (releaseMic) {
      this.suspendIfIdle(300);
    }
  }

  _needsWebAudioProcessing() {
    const mode = this.settings.noiseSuppressionMode;
    if (mode === 'ai' || mode === 'aggressive') return true;
    if (!this.settings.vadAuto) return true;
    if (Math.abs((Number(this.settings.inputVolume) || 100) - 100) > 1) return true;
    return false;
  }

  _syncDirectTrackEnabled() {
    const raw = this.rawMicStream?.getAudioTracks?.()[0];
    if (!raw) return;
    if (this._needsWebAudioProcessing()) {
      raw.enabled = true;
    } else {
      const allow =
        this.isTestingMic ||
        (!this.isMuted && !this.isDeafened && (this.settings.inputMode !== 'ptt' || this.pttPressed));
      raw.enabled = Boolean(allow);
    }
  }

  _buildInputGraph() {
    const ctx = this.ctx;
    if (!ctx || ctx.state === 'closed' || !this.rawMicStream) return;
    if (!this.analyser) {
      this.analyser = ctx.createAnalyser();
      this.analyser.fftSize = 256;
      this.analyser.smoothingTimeConstant = 0.25;
      this._meterBuf = new Float32Array(this.analyser.fftSize);
    }
    if (!this.testGain) {
      this.testGain = ctx.createGain();
      this.testGain.gain.value = this.isTestingMic ? 0.9 : 0;
      this.testGain.connect(ctx.destination);
    }

    // Disconnect previous source & processing chain cleanly before rewiring
    if (this.micSource) {
      try { this.micSource.disconnect(); } catch {}
      this.micSource = null;
    }
    try { this.rnnoiseWorklet?.disconnect(); } catch {}
    try { this.highpass?.disconnect(); } catch {}
    try { this.lowpass?.disconnect(); } catch {}
    try { this.compressor?.disconnect(); } catch {}
    try { this.analyser?.disconnect(); } catch {}
    try { this.gateGain?.disconnect(); } catch {}
    try { this.inputGain?.disconnect(); } catch {}

    this.micSource = ctx.createMediaStreamSource(this.rawMicStream);
    const needsProc = this._needsWebAudioProcessing();

    // Direct Native WebRTC Path (Discord-style): bypasses Renderer WebAudio DSP + MediaStreamAudioDestinationNode
    // so even 100% CPU games (Path of Exile 2) NEVER drop outgoing voice frames!
    if (!needsProc && !this.relayEnabled) {
      this.micSource.connect(this.analyser);
      this.micSource.connect(this.testGain);
      this._syncDirectTrackEnabled();
      this._refreshAllPeerVolumes();
      this._syncPlaybackMaster();
      return;
    }

    if (!this.highpass) {
      this.highpass = ctx.createBiquadFilter();
      this.highpass.type = 'highpass';
      this.lowpass = ctx.createBiquadFilter();
      this.lowpass.type = 'lowpass';
      this.compressor = ctx.createDynamicsCompressor();
      this.gateGain = ctx.createGain();
      this.gateGain.gain.value = 1;
      this.inputGain = ctx.createGain();
      this.inputGain.gain.value = this.settings.inputVolume / 100;
      this.destNode = ctx.createMediaStreamDestination();
      this.processedStream = this.destNode.stream;
    }

    this.highpass.connect(this.lowpass);
    this.lowpass.connect(this.compressor);
    this.compressor.connect(this.analyser);
    this.analyser.connect(this.gateGain);
    this.gateGain.connect(this.inputGain);
    this.inputGain.connect(this.destNode);
    this.inputGain.connect(this.testGain);
    if (this.relayEnabled) {
      this._mountCaptureWorklet();
      if (this.captureWorklet) {
        try { this.inputGain.connect(this.captureWorklet); } catch {}
      }
    }

    if (this.rnnoiseWorklet && this.settings.noiseSuppressionMode === 'ai') {
      this.micSource.connect(this.rnnoiseWorklet);
      this.rnnoiseWorklet.connect(this.highpass);
    } else {
      this.micSource.connect(this.highpass);
    }
    this._syncDirectTrackEnabled();
    this._applyFilterParams();
  }

  _applyFilterParams() {
    if (!this.ctx || !this.highpass) return;
    const now = this.ctx.currentTime;
    const mode = this.settings.noiseSuppressionMode;
    if (mode === 'off') {
      this.highpass.frequency.setTargetAtTime(20, now, 0.02);
      this.lowpass.frequency.setTargetAtTime(11800, now, 0.02);
      this.compressor.threshold.setTargetAtTime(-4, now, 0.02);
      this.compressor.ratio.setTargetAtTime(1.1, now, 0.02);
    } else if (mode === 'ai') {
      // RNNoise neural denoiser already removed background noise — gentle 60Hz rumble rolloff + smooth leveling
      this.highpass.frequency.setTargetAtTime(60, now, 0.02);
      this.lowpass.frequency.setTargetAtTime(11800, now, 0.02);
      this.compressor.threshold.setTargetAtTime(-14, now, 0.02);
      this.compressor.ratio.setTargetAtTime(2.0, now, 0.02);
      this.compressor.knee.setTargetAtTime(24, now, 0.02);
    } else if (mode === 'standard') {
      // Natural warm studio-like voice clarity (65Hz rumble cut + bright 11.5kHz ceiling + gentle 2:1 leveling)
      this.highpass.frequency.setTargetAtTime(65, now, 0.02);
      this.lowpass.frequency.setTargetAtTime(11500, now, 0.02);
      this.compressor.threshold.setTargetAtTime(-14, now, 0.02);
      this.compressor.ratio.setTargetAtTime(2.0, now, 0.02);
      this.compressor.knee.setTargetAtTime(24, now, 0.02);
    } else {
      // Strong fan/keyboard cut + smart noise gate
      this.highpass.frequency.setTargetAtTime(110, now, 0.02);
      this.lowpass.frequency.setTargetAtTime(10500, now, 0.02);
      this.compressor.threshold.setTargetAtTime(-18, now, 0.02);
      this.compressor.ratio.setTargetAtTime(3.0, now, 0.02);
      this.compressor.knee.setTargetAtTime(20, now, 0.02);
    }
    if (this.inputGain) this.inputGain.gain.setTargetAtTime(this.settings.inputVolume / 100, now, 0.02);
    this._refreshAllPeerVolumes();
    this._syncPlaybackMaster();
  }

  setMeterActive(active) {
    this.meterActive = Boolean(active);
    if (!this.meterActive) {
      if (this.rafId) {
        clearInterval(this.rafId);
        this.rafId = null;
      }
      return;
    }
    if (this.rafId || !this.analyser) return;
    this.rafId = setInterval(() => {
      if (!this.meterActive || !this.analyser || !this.ctx) {
        clearInterval(this.rafId);
        this.rafId = null;
        return;
      }
      this.analyser.getFloatTimeDomainData(this._meterBuf);
      let sum = 0;
      for (let i = 0; i < this._meterBuf.length; i++) sum += this._meterBuf[i] * this._meterBuf[i];
      const rms = Math.sqrt(sum / this._meterBuf.length);
      const db = rms > 0.00001 ? 20 * Math.log10(rms) : -100;

      const now = performance.now();
      const ctxNow = this.ctx.currentTime;
      if (this.settings.vadAuto) {
        if (db < this.noiseFloorDb + 5 && db > -90) this.noiseFloorDb = this.noiseFloorDb * 0.96 + db * 0.04;
        this.noiseFloorDb = Math.max(-74, Math.min(-46, this.noiseFloorDb));
      }
      const thr = this.settings.vadAuto
        ? Math.min(-38, Math.max(-64, this.noiseFloorDb + 6))
        : this.settings.vadThresholdDb;

      let gateOpen = false;
      if (this.isMuted || this.isDeafened) {
        gateOpen = false;
      } else if (this.settings.inputMode === 'ptt') {
        gateOpen = this.pttPressed;
      } else if (this.settings.noiseSuppressionMode !== 'aggressive' && this.settings.vadAuto) {
        gateOpen = true;
        if (db >= thr) this.lastVoiceTs = now;
      } else if (db >= thr) {
        this.lastVoiceTs = now;
        gateOpen = true;
      } else {
        gateOpen = now - this.lastVoiceTs < 420;
      }

      if (this.gateGain && (this._needsWebAudioProcessing() || this.relayEnabled)) {
        this.gateGain.gain.setTargetAtTime(gateOpen ? 1 : 0, ctxNow, gateOpen ? 0.012 : 0.07);
      }

      const speakingNow =
        !this.isMuted && !this.isDeafened && gateOpen &&
        (this.settings.inputMode === 'ptt' ? db > -64 : db >= thr || now - this.lastVoiceTs < 200);
      if (speakingNow !== this.isSpeaking) {
        this.isSpeaking = speakingNow;
        if (this.onSpeakingChange) this.onSpeakingChange(speakingNow);
      }
      if (this.onLevelUpdate) {
        this.onLevelUpdate({
          db,
          pct: Math.max(0, Math.min(100, ((db + 70) / 70) * 100)),
          thresholdPct: Math.max(0, Math.min(100, ((thr + 70) / 70) * 100)),
          gateOpen,
          speaking: speakingNow,
        });
      }
    }, 80);
  }

  getProcessedTrack() {
    if (!this._needsWebAudioProcessing() && this.rawMicStream) {
      const raw = this.rawMicStream.getAudioTracks()[0];
      if (raw) return raw;
    }
    return this.processedStream ? this.processedStream.getAudioTracks()[0] || null : null;
  }

  async updateSettings(partial) {
    const prev = { ...this.settings };
    const prevDirect = !this._needsWebAudioProcessing();
    this.settings = { ...this.settings, ...partial };
    const nextDirect = !this._needsWebAudioProcessing();
    const restart =
      this.rawMicStream &&
      (prev.inputDeviceId !== this.settings.inputDeviceId ||
        prev.echoCancellation !== this.settings.echoCancellation ||
        prev.autoGainControl !== this.settings.autoGainControl ||
        (prev.noiseSuppressionMode === 'off') !== (this.settings.noiseSuppressionMode === 'off') ||
        (prev.noiseSuppressionMode === 'ai') !== (this.settings.noiseSuppressionMode === 'ai') ||
        prev.audioBitrate !== this.settings.audioBitrate);
    if (prev.outputDeviceId !== this.settings.outputDeviceId) await this._applyOutputDeviceToAll();
    if (restart) return await this.initMicrophone();
    if (this.rawMicStream && prevDirect !== nextDirect) {
      await this._syncRnnoiseNode();
      this._buildInputGraph();
      return this.getProcessedTrack();
    }
    this._syncDirectTrackEnabled();
    this._applyFilterParams();
    return null;
  }

  setMuted(muted) {
    this.isMuted = Boolean(muted);
    this._syncDirectTrackEnabled();
    this._syncCaptureState();
    if (this.isMuted && this.isSpeaking) {
      this.isSpeaking = false;
      if (this.onSpeakingChange) this.onSpeakingChange(false);
    }
  }

  setDeafened(deafened) {
    this.isDeafened = Boolean(deafened);
    this._syncDirectTrackEnabled();
    this._syncCaptureState();
    this._syncPlaybackMaster();
    this._refreshAllPeerVolumes();
    if (this.isDeafened && this.isSpeaking) {
      this.isSpeaking = false;
      if (this.onSpeakingChange) this.onSpeakingChange(false);
    }
  }

  setTestLoopback(enabled) {
    this.isTestingMic = Boolean(enabled);
    this._syncDirectTrackEnabled();
    if (this.testGain && this.ctx) {
      this.testGain.gain.setTargetAtTime(this.isTestingMic ? 0.9 : 0, this.ctx.currentTime, 0.02);
    }
  }

  setRelayTransport(enabled, sendFn) {
    const prev = this.relayEnabled;
    this.relayEnabled = Boolean(enabled);
    if (sendFn !== undefined) this.relaySendFn = sendFn;
    if (this.rawMicStream && this.ctx && prev !== this.relayEnabled) {
      this._buildInputGraph();
    }
    this._syncCaptureState();
  }

  playRelayFrame(peerId, sampleRate, int16Samples, initialVolume = 100) {
    if (!int16Samples || int16Samples.length === 0) return;
    const ctx = this.ensureContext();
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
      if (this.onAutoplayBlocked) this.onAutoplayBlocked(true);
      return;
    }
    if (!this.playbackWorklet) {
      this._ensureWorklets();
      return;
    }
    this.playbackWorklet.port.postMessage(
      { type: 'pcm', peerId, samples: int16Samples, sampleRate, volume: initialVolume / 100 },
      [int16Samples.buffer]
    );
  }

  attachPeerAudio(peerId, stream, initialVolume = 100) {
    this._detachDirectPeerAudio(peerId);
    const audioEl = document.createElement('audio');
    audioEl.autoplay = true;
    audioEl.playsInline = true;
    audioEl.srcObject = stream;
    audioEl.style.display = 'none';
    document.body.appendChild(audioEl);
    const entry = { stream, audioEl, boostSource: null, boostGain: null, volume: initialVolume, directMuted: false };
    this.peerOutputs.set(peerId, entry);
    if (this.settings.outputDeviceId !== 'default' && typeof audioEl.setSinkId === 'function') {
      audioEl.setSinkId(this.settings.outputDeviceId).catch(() => {});
    }
    this._applyPeerVolume(entry);
    const p = audioEl.play();
    if (p && p.catch) p.catch(() => { if (this.onAutoplayBlocked) this.onAutoplayBlocked(true); });
  }

  _detachDirectPeerAudio(peerId) {
    const entry = this.peerOutputs.get(peerId);
    if (!entry) return;
    try {
      if (entry.boostSource) entry.boostSource.disconnect();
      if (entry.boostGain) entry.boostGain.disconnect();
    } catch {}
    if (entry.audioEl) {
      entry.audioEl.pause();
      entry.audioEl.srcObject = null;
      entry.audioEl.remove();
    }
    this.peerOutputs.delete(peerId);
  }

  setDirectPeerMuted(peerId, muted) {
    const entry = this.peerOutputs.get(peerId);
    if (!entry || !entry.audioEl) return;
    entry.directMuted = Boolean(muted);
    this._applyPeerVolume(entry);
  }

  _applyPeerVolume(entry) {
    if (!entry || !entry.audioEl) return;
    const combined = (this.isDeafened || entry.directMuted)
      ? 0
      : (Math.max(0, Math.min(200, entry.volume)) / 100) * (Math.max(0, Math.min(150, this.settings.outputVolume)) / 100);

    // Once a WebRTC MediaStream is attached to WebAudio (>100% boost), Chromium routes it through WebAudio:
    // keep <audio> playing muted as the WebRTC pump and drive the full 0.0-2.0 gain cleanly via boostGain so lowering back below 100% NEVER drops voice!
    if (combined > 1.01 && !entry.boostGain) {
      try {
        const ctx = this.ensureContext();
        entry.boostSource = ctx.createMediaStreamSource(entry.stream);
        entry.boostGain = ctx.createGain();
        entry.boostSource.connect(entry.boostGain);
        entry.boostGain.connect(ctx.destination);
      } catch {}
    }

    if (entry.boostGain && this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      entry.audioEl.muted = true;
      entry.audioEl.volume = 0;
      entry.boostGain.gain.setTargetAtTime(combined, this.ctx.currentTime, 0.015);
    } else {
      entry.audioEl.muted = combined <= 0.001;
      entry.audioEl.volume = Math.max(0, Math.min(1, combined));
    }
  }

  _refreshAllPeerVolumes() {
    for (const e of this.peerOutputs.values()) this._applyPeerVolume(e);
    for (const e of this.streamOutputs.values()) this._applyStreamVolume(e);
  }

  setPeerVolume(peerId, volumePercent) {
    const e = this.peerOutputs.get(peerId);
    if (e) { e.volume = volumePercent; this._applyPeerVolume(e); }
    if (this.playbackWorklet) {
      this.playbackWorklet.port.postMessage({ type: 'vol', peerId, volume: volumePercent / 100 });
    }
  }

  // ===================== SCREEN SHARE AUDIO (WEBRTC P2P + CDS1 RELAY) =====================
  async startScreenAudioRelay(screenStream, sendFn) {
    const aTrack = screenStream?.getAudioTracks?.()?.[0] || null;
    if (!aTrack || aTrack.readyState === 'ended') {
      this.stopScreenAudioRelay();
      return false;
    }
    this.screenRelaySendFn = sendFn;
    this.screenRelayEnabled = true;

    if (this.screenAudioTrack === aTrack && this.screenCaptureWorklet) {
      this.screenCaptureWorklet.port.postMessage({ enabled: true });
      return true;
    }

    this.stopScreenAudioRelay();
    this.screenRelaySendFn = sendFn;
    this.screenRelayEnabled = true;

    const ctx = this.ensureContext();
    await this._ensureWorklets();
    if (!this.workletLoaded) return false;

    try {
      const audioOnlyStream = new MediaStream([aTrack]);
      this.screenAudioSource = ctx.createMediaStreamSource(audioOnlyStream);
      this.screenCaptureWorklet = new AudioWorkletNode(ctx, 'cakma-screen-capture', {
        numberOfInputs: 1,
        numberOfOutputs: 0,
      });
      this.screenCaptureWorklet.port.onmessage = (e) => {
        if (this.screenRelayEnabled && this.screenRelaySendFn) {
          this.screenRelaySendFn(e.data);
        }
      };
      this.screenAudioSource.connect(this.screenCaptureWorklet);
      this.screenAudioTrack = aTrack;
      this.screenCaptureWorklet.port.postMessage({ enabled: true });
      return true;
    } catch {
      this.stopScreenAudioRelay();
      return false;
    }
  }

  stopScreenAudioRelay() {
    this.screenRelayEnabled = false;
    this.screenRelaySendFn = null;
    if (this.screenCaptureWorklet) {
      try {
        this.screenCaptureWorklet.port.postMessage({ enabled: false });
        this.screenCaptureWorklet.port.onmessage = null;
        this.screenCaptureWorklet.disconnect();
      } catch {}
      this.screenCaptureWorklet = null;
    }
    if (this.screenAudioSource) {
      try { this.screenAudioSource.disconnect(); } catch {}
      this.screenAudioSource = null;
    }
    this.screenAudioTrack = null;
  }

  attachStreamAudio(peerId, stream, volumePercent = 100, muted = false, watching = false) {
    this._detachDirectStreamAudio(peerId);
    const audioEl = document.createElement('audio');
    audioEl.autoplay = true;
    audioEl.playsInline = true;
    audioEl.srcObject = stream;
    audioEl.style.display = 'none';
    document.body.appendChild(audioEl);
    const entry = {
      stream,
      audioEl,
      boostSource: null,
      boostGain: null,
      volume: volumePercent,
      muted: Boolean(muted),
      watching: Boolean(watching),
      directMuted: false,
    };
    this.streamOutputs.set(peerId, entry);
    if (this.settings.outputDeviceId !== 'default' && typeof audioEl.setSinkId === 'function') {
      audioEl.setSinkId(this.settings.outputDeviceId).catch(() => {});
    }
    this._applyStreamVolume(entry);
    const p = audioEl.play();
    if (p && p.catch) p.catch(() => { if (this.onAutoplayBlocked) this.onAutoplayBlocked(true); });
  }

  _detachDirectStreamAudio(peerId) {
    const entry = this.streamOutputs.get(peerId);
    if (!entry) return;
    try {
      if (entry.boostSource) entry.boostSource.disconnect();
      if (entry.boostGain) entry.boostGain.disconnect();
    } catch {}
    if (entry.audioEl) {
      entry.audioEl.pause();
      entry.audioEl.srcObject = null;
      entry.audioEl.remove();
    }
    this.streamOutputs.delete(peerId);
  }

  _applyStreamVolume(entry) {
    if (!entry || !entry.audioEl) return;
    const effectiveMuted = this.isDeafened || entry.directMuted || entry.muted || !entry.watching;
    const combined = effectiveMuted
      ? 0
      : (Math.max(0, Math.min(200, entry.volume)) / 100) * (Math.max(0, Math.min(150, this.settings.outputVolume)) / 100);

    if (combined > 1.01 && !entry.boostGain) {
      try {
        const ctx = this.ensureContext();
        entry.boostSource = ctx.createMediaStreamSource(entry.stream);
        entry.boostGain = ctx.createGain();
        entry.boostSource.connect(entry.boostGain);
        entry.boostGain.connect(ctx.destination);
      } catch {}
    }

    if (entry.boostGain && this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      entry.audioEl.muted = true;
      entry.audioEl.volume = 0;
      entry.boostGain.gain.setTargetAtTime(combined, this.ctx.currentTime, 0.015);
    } else {
      entry.audioEl.muted = combined <= 0.001;
      entry.audioEl.volume = Math.max(0, Math.min(1, combined));
    }
  }

  setDirectStreamMuted(peerId, muted) {
    const entry = this.streamOutputs.get(peerId);
    if (!entry) return;
    entry.directMuted = Boolean(muted);
    this._applyStreamVolume(entry);
  }

  setStreamVolume(peerId, volumePercent, muted = false, watching = null) {
    const entry = this.streamOutputs.get(peerId);
    if (entry) {
      entry.volume = Math.max(0, Math.min(200, Number(volumePercent) || 0));
      entry.muted = Boolean(muted);
      if (watching !== null) entry.watching = Boolean(watching);
      this._applyStreamVolume(entry);
    }
    if (this.playbackWorklet) {
      const effectiveVol = muted || watching === false ? 0 : Math.max(0, Math.min(200, Number(volumePercent) || 0)) / 100;
      this.playbackWorklet.port.postMessage({ type: 'vol', peerId: `stream:${peerId}`, volume: effectiveVol });
    }
  }

  playScreenAudioRelayFrame(peerId, sampleRate, int16Samples, volumePercent = 100, muted = false) {
    if (!int16Samples || int16Samples.length === 0) return;
    const ctx = this.ensureContext();
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
      if (this.onAutoplayBlocked) this.onAutoplayBlocked(true);
      return;
    }
    if (!this.playbackWorklet) {
      this._ensureWorklets();
      return;
    }
    const vol = muted ? 0 : Math.max(0, Math.min(200, Number(volumePercent) || 0)) / 100;
    this.playbackWorklet.port.postMessage(
      { type: 'pcm', peerId: `stream:${peerId}`, samples: int16Samples, sampleRate, volume: vol },
      [int16Samples.buffer]
    );
  }

  detachStreamAudio(peerId) {
    this._detachDirectStreamAudio(peerId);
    if (this.playbackWorklet) {
      this.playbackWorklet.port.postMessage({ type: 'remove', peerId: `stream:${peerId}` });
    }
  }

  unlockAllPeerAudio() {
    let blocked = false;
    for (const e of this.peerOutputs.values()) {
      if (e.audioEl && e.audioEl.paused) e.audioEl.play().catch(() => { blocked = true; });
    }
    for (const e of this.streamOutputs.values()) {
      if (e.audioEl && e.audioEl.paused) e.audioEl.play().catch(() => { blocked = true; });
    }
    if (!blocked && this.onAutoplayBlocked) this.onAutoplayBlocked(false);
  }

  detachPeerAudio(peerId) {
    this._detachDirectPeerAudio(peerId);
    this.detachStreamAudio(peerId);
    if (this.playbackWorklet) {
      this.playbackWorklet.port.postMessage({ type: 'remove', peerId });
    }
  }

  clearAllRelayAudio() {
    if (this.playbackWorklet) this.playbackWorklet.port.postMessage({ type: 'clear' });
  }

  _mouseButtonToCode(button) {
    if (button === 0) return 'MouseLeft';
    if (button === 1) return 'MouseMiddle';
    if (button === 2) return 'MouseRight';
    if (button === 3) return 'Mouse4';
    if (button === 4) return 'Mouse5';
    return null;
  }

  setExternalPttPressed(pressed) {
    if (this.settings.inputMode !== 'ptt') return;
    if (pressed) {
      this.externalPttActive = true;
      if (this.pttReleaseTimer) { clearTimeout(this.pttReleaseTimer); this.pttReleaseTimer = null; }
      if (!this.pttPressed) { this.pttPressed = true; this._syncDirectTrackEnabled(); this.playSound('ptt-on'); }
    } else {
      this.externalPttActive = false;
      if (this.pttPressed) {
        const delay = Math.max(0, Number(this.settings.pttReleaseMs) || 0);
        if (delay === 0) {
          this.pttPressed = false;
          this._syncDirectTrackEnabled();
          this.playSound('ptt-off');
        } else {
          if (this.pttReleaseTimer) clearTimeout(this.pttReleaseTimer);
          this.pttReleaseTimer = setTimeout(() => {
            this.pttPressed = false;
            this.pttReleaseTimer = null;
            this._syncDirectTrackEnabled();
            this.playSound('ptt-off');
          }, delay);
        }
      }
    }
  }

  _handleMouseDown(e) {
    if (this.settings.inputMode !== 'ptt') return;
    const code = this._mouseButtonToCode(e.button);
    if (!code || code !== this.settings.pttKey) return;
    if (code === 'Mouse4' || code === 'Mouse5' || code === 'MouseMiddle') e.preventDefault();
    if (this.pttReleaseTimer) { clearTimeout(this.pttReleaseTimer); this.pttReleaseTimer = null; }
    if (!this.pttPressed) { this.pttPressed = true; this._syncDirectTrackEnabled(); this.playSound('ptt-on'); }
  }

  _handleMouseUp(e) {
    if (this.settings.inputMode !== 'ptt') return;
    const code = this._mouseButtonToCode(e.button);
    if (!code || code !== this.settings.pttKey || !this.pttPressed) return;
    const delay = Math.max(0, Number(this.settings.pttReleaseMs) || 0);
    if (delay === 0) {
      this.pttPressed = false;
      this._syncDirectTrackEnabled();
      this.playSound('ptt-off');
    } else {
      if (this.pttReleaseTimer) clearTimeout(this.pttReleaseTimer);
      this.pttReleaseTimer = setTimeout(() => {
        this.pttPressed = false;
        this.pttReleaseTimer = null;
        this._syncDirectTrackEnabled();
        this.playSound('ptt-off');
      }, delay);
    }
  }

  _handleKeyDown(e) {
    if (this.settings.inputMode !== 'ptt' || this._isTyping(e.target)) return;
    if (e.code === this.settings.pttKey) {
      if (this.pttReleaseTimer) { clearTimeout(this.pttReleaseTimer); this.pttReleaseTimer = null; }
      if (!this.pttPressed) { this.pttPressed = true; this._syncDirectTrackEnabled(); this.playSound('ptt-on'); }
    }
  }

  _handleKeyUp(e) {
    if (this.settings.inputMode !== 'ptt') return;
    if (e.code === this.settings.pttKey && this.pttPressed) {
      const delay = Math.max(0, Number(this.settings.pttReleaseMs) || 0);
      if (delay === 0) {
        this.pttPressed = false;
        this._syncDirectTrackEnabled();
        this.playSound('ptt-off');
      } else {
        if (this.pttReleaseTimer) clearTimeout(this.pttReleaseTimer);
        this.pttReleaseTimer = setTimeout(() => {
          this.pttPressed = false;
          this.pttReleaseTimer = null;
          this._syncDirectTrackEnabled();
          this.playSound('ptt-off');
        }, delay);
      }
    }
  }

  _isTyping(el) {
    if (!el) return false;
    const t = el.tagName;
    return t === 'INPUT' || t === 'TEXTAREA' || t === 'SELECT' || el.isContentEditable;
  }

  playSound(type) {
    if (!this.settings.soundEffects) return;
    if (type === 'chat' && this.settings.chatSounds === false) return;
    const volScale = Math.max(0, Math.min(1.5, (this.settings.sfxVolume ?? 100) / 100));
    if (volScale <= 0.01) return;

    try {
      const ctx = this.ensureContext();
      const trigger = () => {
        const now = ctx.currentTime + 0.005;
        const beep = (f, off, dur, gVal = 0.13, w = 'sine') => {
          const o = ctx.createOscillator();
          const g = ctx.createGain();
          const peak = Math.max(0.0002, gVal * volScale);
          o.type = w;
          o.frequency.setValueAtTime(f, now + off);
          g.gain.setValueAtTime(0.0001, now + off);
          g.gain.exponentialRampToValueAtTime(peak, now + off + 0.012);
          g.gain.exponentialRampToValueAtTime(0.0001, now + off + dur);
          o.connect(g);
          g.connect(ctx.destination);
          o.start(now + off);
          o.stop(now + off + dur + 0.03);
        };
        if (type === 'join') { beep(523.25, 0, 0.11, 0.14); beep(659.25, 0.065, 0.17, 0.14); }
        else if (type === 'leave') { beep(493.88, 0, 0.11, 0.13); beep(349.23, 0.075, 0.17, 0.13); }
        else if (type === 'mute') { beep(392, 0, 0.065, 0.11, 'triangle'); beep(293.66, 0.045, 0.09, 0.11, 'triangle'); }
        else if (type === 'unmute') { beep(392, 0, 0.065, 0.11, 'triangle'); beep(587.33, 0.045, 0.095, 0.11, 'triangle'); }
        else if (type === 'deafen') { beep(440, 0, 0.07, 0.12); beep(329.63, 0.055, 0.07, 0.12); beep(246.94, 0.11, 0.12, 0.12); }
        else if (type === 'undeafen') { beep(293.66, 0, 0.07, 0.12); beep(440, 0.055, 0.07, 0.12); beep(587.33, 0.11, 0.12, 0.12); }
        else if (type === 'ptt-on') beep(780, 0, 0.045, 0.07);
        else if (type === 'ptt-off') beep(520, 0, 0.045, 0.06);
        else if (type === 'chat') { beep(660, 0, 0.055, 0.09); beep(880, 0.05, 0.095, 0.085); }
        else if (type === 'mention') { beep(783.99, 0, 0.075, 0.14); beep(1046.5, 0.065, 0.13, 0.13); }
        else if (type === 'click') beep(600, 0, 0.035, 0.055);
      };

      if (ctx.state === 'running') {
        trigger();
      } else {
        ctx.resume().then(trigger).catch(() => {});
      }
      this.suspendIfIdle(1800);
    } catch {}
  }

  async listDevices() {
    if (!navigator.mediaDevices?.enumerateDevices) return { inputs: [], outputs: [], cameras: [] };
    const list = await navigator.mediaDevices.enumerateDevices();
    return {
      inputs: list.filter((d) => d.kind === 'audioinput'),
      outputs: list.filter((d) => d.kind === 'audiooutput'),
      cameras: list.filter((d) => d.kind === 'videoinput'),
    };
  }
}

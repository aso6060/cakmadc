const STORAGE_MUSIC_VOL = 'cakmadc_music_vol_v1';
const DRIFT_THRESHOLD_SEC = 1.5;

export class MusicPlayer {
  constructor({ ytHostEl, serverBase, getServerNow, onEnded, onError, onDuration, onTimeUpdate }) {
    this.ytHostEl = ytHostEl;
    this.serverBase = serverBase;
    this.getServerNow = getServerNow;
    this.onEnded = onEnded;
    this.onError = onError;
    this.onDuration = onDuration;
    this.onTimeUpdate = onTimeUpdate;

    this.volume = this._loadVolume();
    this.roomState = null;
    this.loadedInstanceId = null;
    this.endedReportedFor = null;
    this.errorReportedFor = null;
    this.durationReportedFor = null;
    this.wasInAd = false;

    // Official YouTube IFrame Player (via bridge on Tauri to prevent WebView2 Error 153, or direct API on http/https)
    this.useBridge = window.location.hostname === 'tauri.localhost' || window.location.protocol === 'tauri:';
    this.ytIframe = null;
    this.ytPlayer = null;
    this.ytReady = false;
    this.ytLoadingApi = false;
    this.ytPendingCmd = null;
    this.ytLastTime = 0;
    this.ytLastDur = 0;
    this.ytLastState = -1;
    this.ytIsAd = false;

    // HTML <audio> for radio & direct audio links (preload=none starts live streams faster)
    this.audioEl = document.createElement('audio');
    this.audioEl.preload = 'none';
    this.audioEl.volume = this.volume / 100;
    this.audioEl.addEventListener('ended', () => {
      if (this.roomState?.current && this.roomState.current.source !== 'youtube') {
        this._reportEnded(this.roomState.current.instanceId);
      }
    });
    this.audioEl.addEventListener('error', () => {
      if (this.roomState?.current && this.roomState.current.source !== 'youtube' && this.audioEl.src) {
        this._reportError(this.roomState.current.instanceId, 'AUDIO_ERROR');
      }
    });
    this.audioEl.addEventListener('loadedmetadata', () => {
      const dur = Number(this.audioEl.duration);
      if (Number.isFinite(dur) && dur > 0 && this.roomState?.current && this.roomState.current.source !== 'youtube') {
        this._reportDuration(this.roomState.current.instanceId, dur);
      }
    });

    this._onWindowMessage = this._handleBridgeMessage.bind(this);
    window.addEventListener('message', this._onWindowMessage);

    this.syncTimer = setInterval(() => this._syncTick(), 1000);
  }

  _loadVolume() {
    try {
      const v = Number(localStorage.getItem(STORAGE_MUSIC_VOL));
      if (Number.isFinite(v) && v >= 0 && v <= 100) return Math.round(v);
    } catch {}
    return 45;
  }

  getVolume() {
    return this.volume;
  }

  setVolume(vol) {
    const clamped = Math.max(0, Math.min(100, Math.round(Number(vol) || 0)));
    this.volume = clamped;
    try { localStorage.setItem(STORAGE_MUSIC_VOL, String(clamped)); } catch {}
    this.audioEl.volume = clamped / 100;
    this._sendYtCmd({ cmd: 'volume', volume: clamped });
    return clamped;
  }

  computeTargetSec() {
    const s = this.roomState;
    if (!s || !s.current || s.status === 'idle') return 0;
    if (s.status === 'paused') return Math.max(0, Number(s.pausedAtSec) || 0);
    const now = this.getServerNow ? this.getServerNow() : Date.now();
    const elapsed = Math.max(0, (now - (s.startedAt || now)) / 1000);
    const pos = (Number(s.pausedAtSec) || 0) + elapsed;
    if (s.current.durationSec > 0) return Math.min(s.current.durationSec, pos);
    return pos;
  }

  applyRoomState(nextState) {
    this.roomState = nextState;
    if (!nextState || nextState.status === 'idle' || !nextState.current) {
      this.stopAll();
      return;
    }

    const cur = nextState.current;
    const targetSec = this.computeTargetSec();
    const isNewTrack = this.loadedInstanceId !== cur.instanceId;

    if (cur.source === 'youtube') {
      this._stopHtmlAudio();
      this._ensureYouTubePlayer();
      if (isNewTrack) {
        this.loadedInstanceId = cur.instanceId;
        this.endedReportedFor = null;
        this.errorReportedFor = null;
        this.durationReportedFor = null;
        this.wasInAd = false;
        this.ytIsAd = false;
        this._sendYtCmd({
          cmd: 'load',
          videoId: cur.videoId,
          startSeconds: targetSec,
          autoplay: nextState.status === 'playing',
          volume: this.volume,
        });
      } else if (nextState.status === 'paused') {
        this._sendYtCmd({ cmd: 'pause' });
      } else if (nextState.status === 'playing') {
        this._sendYtCmd({ cmd: 'play' });
        if (!this.ytIsAd && Math.abs(this.ytLastTime - targetSec) > DRIFT_THRESHOLD_SEC) {
          this._sendYtCmd({ cmd: 'seek', seconds: targetSec });
        }
      }
    } else {
      // Radio or direct audio URL via HTML <audio>
      this._stopYouTube();
      if (isNewTrack) {
        this.loadedInstanceId = cur.instanceId;
        this.endedReportedFor = null;
        this.errorReportedFor = null;
        this.durationReportedFor = null;
        this.audioEl.src = cur.url;
        this.audioEl.volume = this.volume / 100;
        if (!cur.isLive && targetSec > 0.5) {
          const seekOnce = () => {
            this.audioEl.removeEventListener('loadedmetadata', seekOnce);
            try {
              if (Number.isFinite(this.audioEl.duration) && targetSec < this.audioEl.duration) {
                this.audioEl.currentTime = targetSec;
              }
            } catch {}
          };
          this.audioEl.addEventListener('loadedmetadata', seekOnce);
        }
        if (nextState.status === 'playing') {
          this.audioEl.play().catch(() => {});
        }
      } else if (nextState.status === 'paused') {
        this.audioEl.pause();
      } else if (nextState.status === 'playing') {
        if (!cur.isLive && Number.isFinite(this.audioEl.duration) && Math.abs((this.audioEl.currentTime || 0) - targetSec) > DRIFT_THRESHOLD_SEC) {
          try { this.audioEl.currentTime = Math.min(this.audioEl.duration, targetSec); } catch {}
        }
        this.audioEl.play().catch(() => {});
      }
    }
  }

  stopAll() {
    this.loadedInstanceId = null;
    this.wasInAd = false;
    this.ytIsAd = false;
    this._stopHtmlAudio();
    this._stopYouTube();
  }

  _stopHtmlAudio() {
    try {
      this.audioEl.pause();
      this.audioEl.removeAttribute('src');
      this.audioEl.load();
    } catch {}
  }

  _stopYouTube() {
    this.ytPendingCmd = null;
    this.ytReady = false;
    this.ytLastTime = 0;
    this.ytLastDur = 0;
    this.ytLastState = -1;
    // Destroy YouTube iframe/player completely when stopped or switching to audio-only -> frees 100% of YouTube RAM immediately!
    if (this.ytIframe) {
      try { this.ytIframe.src = 'about:blank'; } catch {}
      try { this.ytIframe.remove(); } catch {}
      this.ytIframe = null;
    }
    if (this.ytPlayer) {
      try { this.ytPlayer.stopVideo(); } catch {}
      try { this.ytPlayer.destroy(); } catch {}
      this.ytPlayer = null;
      this.ytLoadingApi = false;
    }
    if (this.ytHostEl) this.ytHostEl.replaceChildren();
  }

  _ensureYouTubePlayer() {
    if (this.useBridge) {
      if (this.ytIframe) return;
      const iframe = document.createElement('iframe');
      iframe.src = `${this.serverBase}/yt-embed.html`;
      iframe.allow = 'autoplay; encrypted-media; picture-in-picture';
      iframe.referrerPolicy = 'strict-origin-when-cross-origin';
      iframe.title = 'ÇakmaDC Müzik Oynatıcı';
      iframe.style.cssText = 'width:100%;height:100%;border:0;display:block;';
      this.ytHostEl.replaceChildren(iframe);
      this.ytIframe = iframe;
      return;
    }

    if (this.ytPlayer || this.ytLoadingApi) return;
    this.ytLoadingApi = true;
    const mount = () => {
      const mountDiv = document.createElement('div');
      mountDiv.style.cssText = 'width:100%;height:100%;';
      this.ytHostEl.replaceChildren(mountDiv);
      this.ytPlayer = new window.YT.Player(mountDiv, {
        width: '100%',
        height: '100%',
        playerVars: {
          autoplay: 1,
          controls: 1,
          rel: 0,
          modestbranding: 1,
          playsinline: 1,
          enablejsapi: 1,
          iv_load_policy: 3,
          fs: 0,
          vq: 'small',
          origin: window.location.origin,
        },
        events: {
          onReady: () => {
            this.ytReady = true;
            this.ytPlayer.setVolume(this.volume);
            if (this.ytPendingCmd) {
              const c = this.ytPendingCmd;
              this.ytPendingCmd = null;
              this._sendYtCmd(c);
            }
          },
          onStateChange: (ev) => {
            this.ytLastState = ev.data;
            const dur = typeof this.ytPlayer.getDuration === 'function' ? Number(this.ytPlayer.getDuration()) || 0 : 0;
            this._onYtStateEvent(ev.data, dur, this._detectDirectAd());
          },
          onError: (ev) => {
            if (this.roomState?.current?.source === 'youtube') {
              this._reportError(this.roomState.current.instanceId, ev.data);
            }
          },
        },
      });
    };

    if (window.YT && window.YT.Player) {
      mount();
    } else {
      const prevCb = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => {
        if (typeof prevCb === 'function') prevCb();
        mount();
      };
      if (!document.querySelector('script[src*="youtube.com/iframe_api"]')) {
        const sc = document.createElement('script');
        sc.src = 'https://www.youtube.com/iframe_api';
        document.head.appendChild(sc);
      }
    }
  }

  _detectDirectAd() {
    if (!this.ytPlayer || !this.ytReady || !this.roomState?.current?.videoId) return false;
    try {
      const vd = typeof this.ytPlayer.getVideoData === 'function' ? this.ytPlayer.getVideoData() : null;
      if (vd && vd.video_id && vd.video_id !== this.roomState.current.videoId) return true;
    } catch {}
    return false;
  }

  _sendYtCmd(cmdObj) {
    if (this.useBridge) {
      if (!this.ytReady || !this.ytIframe?.contentWindow) {
        if (cmdObj.cmd !== 'stop') this.ytPendingCmd = cmdObj;
        return;
      }
      try {
        this.ytIframe.contentWindow.postMessage({ __cakmaYtCtrl: true, ...cmdObj }, '*');
      } catch {}
      return;
    }

    if (!this.ytReady || !this.ytPlayer) {
      if (cmdObj.cmd !== 'stop') this.ytPendingCmd = cmdObj;
      return;
    }
    try {
      if (cmdObj.cmd === 'load') {
        if (typeof cmdObj.volume === 'number') this.ytPlayer.setVolume(cmdObj.volume);
        if (cmdObj.autoplay) {
          this.ytPlayer.loadVideoById({ videoId: cmdObj.videoId, startSeconds: Math.max(0, Number(cmdObj.startSeconds) || 0), suggestedQuality: 'small' });
        } else {
          this.ytPlayer.cueVideoById({ videoId: cmdObj.videoId, startSeconds: Math.max(0, Number(cmdObj.startSeconds) || 0), suggestedQuality: 'small' });
        }
      } else if (cmdObj.cmd === 'play') {
        this.ytPlayer.playVideo();
      } else if (cmdObj.cmd === 'pause') {
        this.ytPlayer.pauseVideo();
      } else if (cmdObj.cmd === 'seek') {
        if (!this._detectDirectAd()) this.ytPlayer.seekTo(Math.max(0, Number(cmdObj.seconds) || 0), true);
      } else if (cmdObj.cmd === 'volume') {
        this.ytPlayer.setVolume(Math.max(0, Math.min(100, Number(cmdObj.volume) || 0)));
      } else if (cmdObj.cmd === 'stop') {
        this.ytPlayer.stopVideo();
      }
    } catch {}
  }

  _handleBridgeMessage(ev) {
    const d = ev.data;
    if (!d || !d.__cakmaYt) return;
    if (d.event === 'ready') {
      this.ytReady = true;
      this._sendYtCmd({ cmd: 'volume', volume: this.volume });
      if (this.ytPendingCmd) {
        const c = this.ytPendingCmd;
        this.ytPendingCmd = null;
        this._sendYtCmd(c);
      }
    } else if (d.event === 'tick') {
      this.ytLastState = d.state;
      this.ytLastTime = Number(d.currentTime) || 0;
      this.ytLastDur = Number(d.duration) || 0;
      this._handleAdTransition(Boolean(d.isAd));
    } else if (d.event === 'state') {
      this.ytLastState = d.state;
      this._onYtStateEvent(d.state, Number(d.duration) || 0, Boolean(d.isAd));
    } else if (d.event === 'error') {
      if (this.roomState?.current?.source === 'youtube') {
        this._reportError(this.roomState.current.instanceId, d.code);
      }
    }
  }

  _handleAdTransition(isAdNow) {
    this.ytIsAd = isAdNow;
    // Reklam bitince odanın o anki saniyesine atla, diğerlerini bekletme!
    if (this.wasInAd && !isAdNow && this.roomState?.status === 'playing') {
      const targetSec = this.computeTargetSec();
      this._sendYtCmd({ cmd: 'seek', seconds: targetSec });
    }
    this.wasInAd = isAdNow;
  }

  _onYtStateEvent(ytState, dur, isAd) {
    this._handleAdTransition(isAd);
    if (!isAd && dur > 0 && this.roomState?.current?.source === 'youtube') {
      this._reportDuration(this.roomState.current.instanceId, dur);
    }
    // 0 = YT.PlayerState.ENDED
    if (!isAd && ytState === 0 && this.roomState?.current?.source === 'youtube') {
      this._reportEnded(this.roomState.current.instanceId);
    }
  }

  _syncTick() {
    const s = this.roomState;
    if (!s || !s.current || s.status === 'idle') return;
    const cur = s.current;
    const targetSec = this.computeTargetSec();

    if (cur.source === 'youtube') {
      if (!this.useBridge && this.ytReady && this.ytPlayer) {
        try {
          this.ytLastTime = Number(this.ytPlayer.getCurrentTime?.()) || 0;
          this.ytLastDur = Number(this.ytPlayer.getDuration?.()) || 0;
          this.ytLastState = Number(this.ytPlayer.getPlayerState?.());
          this._handleAdTransition(this._detectDirectAd());
        } catch {}
      }
      if (!this.ytIsAd && s.status === 'playing' && this.ytLastState === 1) {
        if (Math.abs(this.ytLastTime - targetSec) > DRIFT_THRESHOLD_SEC) {
          this._sendYtCmd({ cmd: 'seek', seconds: targetSec });
        }
      }
      this.onTimeUpdate?.(this.ytIsAd ? targetSec : this.ytLastTime, cur.durationSec || this.ytLastDur || 0, this.ytIsAd);
    } else {
      const aCur = Number(this.audioEl.currentTime) || 0;
      const aDur = Number.isFinite(this.audioEl.duration) ? this.audioEl.duration : 0;
      if (!cur.isLive && s.status === 'playing' && !this.audioEl.paused && aDur > 0) {
        if (Math.abs(aCur - targetSec) > DRIFT_THRESHOLD_SEC) {
          try { this.audioEl.currentTime = Math.min(aDur, targetSec); } catch {}
        }
      }
      this.onTimeUpdate?.(cur.isLive ? 0 : aCur, cur.isLive ? 0 : (cur.durationSec || aDur), false);
    }
  }

  _reportEnded(instanceId) {
    if (!instanceId || this.endedReportedFor === instanceId) return;
    this.endedReportedFor = instanceId;
    this.onEnded?.(instanceId);
  }

  _reportError(instanceId, code) {
    if (!instanceId || this.errorReportedFor === instanceId) return;
    this.errorReportedFor = instanceId;
    this.onError?.(instanceId, code);
  }

  _reportDuration(instanceId, durSec) {
    if (!instanceId || this.durationReportedFor === instanceId) return;
    this.durationReportedFor = instanceId;
    this.onDuration?.(instanceId, Math.round(durSec));
  }

  destroy() {
    clearInterval(this.syncTimer);
    window.removeEventListener('message', this._onWindowMessage);
    this.stopAll();
  }
}

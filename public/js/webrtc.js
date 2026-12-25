export class WebRTCMesh {
  constructor({ iceServers, sendSignal, getAudioTrack, getCamStream, getScreenStream, getAudioBitrate, getScreenConfig }) {
    this.iceServers = iceServers || [
      { urls: 'stun:stun.cloudflare.com:3478' },
      { urls: 'stun:stun.l.google.com:19302' },
    ];
    this.sendSignal = sendSignal;
    this.getAudioTrack = getAudioTrack;
    this.getCamStream = getCamStream;
    this.getScreenStream = getScreenStream;
    this.getAudioBitrate = getAudioBitrate;
    this.getScreenConfig = getScreenConfig;
    this.selfId = null;
    this.peers = new Map();

    this.onRemoteAudio = null;
    this.onRemoteScreenAudio = null;
    this.onRemoteScreenAudioEnded = null;
    this.onRemoteVideo = null;
    this.onRemoteVideoEnded = null;
    this.onConnectionState = null;
    this.onPeerStats = null;
    this._statsTimer = null;
  }

  setSelfId(id) {
    this.selfId = id;
  }

  _syncStatsTimer() {
    if (this.peers.size > 0 && !this._statsTimer) {
      this._statsTimer = setInterval(() => this._collectStats(), 4000);
    } else if (this.peers.size === 0 && this._statsTimer) {
      clearInterval(this._statsTimer);
      this._statsTimer = null;
    }
  }

  _tuneOpusSdp(sdp) {
    if (!sdp) return sdp;
    const kbps = Number(this.getAudioBitrate?.() || 128);
    const maxBps = kbps * 1000;
    const isMusic = kbps >= 256;
    const lines = sdp.split('\r\n');
    let opusPt = null;
    for (const line of lines) {
      const m = line.match(/^a=rtpmap:(\d+)\s+opus\/48000/i);
      if (m) { opusPt = m[1]; break; }
    }
    if (!opusPt) return sdp;
    const prefix = `a=fmtp:${opusPt} `;
    let found = false;
    const params = [
      `maxaveragebitrate=${maxBps}`,
      'useinbandfec=1',
      `usedtx=${isMusic ? 0 : 1}`,
      `stereo=${isMusic ? 1 : 0}`,
      `sprop-stereo=${isMusic ? 1 : 0}`,
    ];
    const out = lines.map((line) => {
      if (!line.startsWith(prefix)) return line;
      found = true;
      let ex = line.slice(prefix.length);
      for (const p of params) {
        const k = p.split('=')[0];
        const re = new RegExp(`${k}=[^;]+`);
        ex = re.test(ex) ? ex.replace(re, p) : ex ? `${ex};${p}` : p;
      }
      return `${prefix}${ex}`;
    });
    if (!found) {
      const idx = out.findIndex((l) => l.startsWith(`a=rtpmap:${opusPt} `));
      if (idx !== -1) out.splice(idx + 1, 0, `${prefix}${params.join(';')}`);
    }
    return out.join('\r\n');
  }

  allPeersConnected() {
    if (this.peers.size === 0) return false;
    for (const entry of this.peers.values()) {
      if (entry.pc.connectionState !== 'connected') return false;
    }
    return true;
  }

  async _applyAudioPriority(sender) {
    if (!sender || typeof sender.getParameters !== 'function') return;
    try {
      const params = sender.getParameters();
      if (!params.encodings || params.encodings.length === 0) params.encodings = [{}];
      params.encodings[0].priority = 'high';
      params.encodings[0].networkPriority = 'high';
      await sender.setParameters(params);
    } catch {}
  }

  async _applyScreenHighBitrate(sender) {
    if (!sender || typeof sender.getParameters !== 'function') return;
    try {
      const cfg = this.getScreenConfig?.() || { maxBitrate: 1_500_000, maxFramerate: 30 };
      const peerCount = Math.max(1, this.peers.size);
      // Çoklu izleyici varsa toplam upload bütçesini böl ki ping yükselmesin
      const perPeerBitrate = peerCount > 1
        ? Math.max(450_000, Math.round((cfg.maxBitrate * 1.25) / peerCount))
        : cfg.maxBitrate;
      const params = sender.getParameters();
      if (!params.encodings || params.encodings.length === 0) params.encodings = [{}];
      params.encodings[0].maxBitrate = perPeerBitrate;
      params.encodings[0].maxFramerate = cfg.maxFramerate || 30;
      params.encodings[0].priority = 'low';
      params.encodings[0].networkPriority = 'low';
      params.degradationPreference = 'balanced';
      await sender.setParameters(params);
    } catch {}
  }

  updateScreenQuality() {
    for (const entry of this.peers.values()) {
      if (entry.screenVideoSender) {
        this._applyScreenHighBitrate(entry.screenVideoSender);
      }
    }
  }

  createPeer(peerId, { replaceExisting = false } = {}) {
    const existing = this.peers.get(peerId);
    if (existing) {
      const dead =
        replaceExisting ||
        existing.pc.connectionState === 'closed' ||
        existing.pc.connectionState === 'failed' ||
        existing.pc.signalingState === 'closed';
      if (!dead) return existing;
      this.removePeer(peerId);
    }
    const pc = new RTCPeerConnection({
      iceServers: this.iceServers,
      iceCandidatePoolSize: 2,
      bundlePolicy: 'max-bundle',
    });

    const entry = {
      id: peerId,
      pc,
      polite: this.selfId ? this.selfId < peerId : false,
      makingOffer: false,
      ignoreOffer: false,
      isSettingRemoteAnswerPending: false,
      pendingCandidates: [],
      audioSender: null,
      camSender: null,
      screenVideoSender: null,
      screenAudioSender: null,
      micAudioTrackId: null,
      lastPacketsLost: 0,
      lastPacketsReceived: 0,
      lastAudioEnergy: 0,
      muteTimers: new Set(),
    };
    this.peers.set(peerId, entry);
    this._syncStatsTimer();

    const audioTrack = this.getAudioTrack?.();
    if (audioTrack) {
      entry.audioSender = pc.addTrack(audioTrack, new MediaStream([audioTrack]));
      this._applyAudioPriority(entry.audioSender);
    } else {
      try { pc.addTransceiver('audio', { direction: 'recvonly' }); } catch {}
    }

    const camStream = this.getCamStream?.();
    if (camStream) {
      const t = camStream.getVideoTracks()[0];
      if (t) entry.camSender = pc.addTrack(t, camStream);
    }

    const screenStream = this.getScreenStream?.();
    if (screenStream) {
      const sv = screenStream.getVideoTracks()[0];
      if (sv) {
        entry.screenVideoSender = pc.addTrack(sv, screenStream);
        this._applyScreenHighBitrate(entry.screenVideoSender);
      }
      const sa = screenStream.getAudioTracks()[0];
      if (sa) entry.screenAudioSender = pc.addTrack(sa, screenStream);
    }

    pc.onnegotiationneeded = async () => {
      try {
        entry.makingOffer = true;
        const offer = await pc.createOffer();
        offer.sdp = this._tuneOpusSdp(offer.sdp);
        if (pc.signalingState !== 'stable') return;
        await pc.setLocalDescription(offer);
        this.sendSignal(peerId, { description: pc.localDescription });
      } catch {}
      finally { entry.makingOffer = false; }
    };

    pc.onicecandidate = ({ candidate }) => {
      if (candidate) this.sendSignal(peerId, { candidate });
    };

    const reportState = () => {
      if (pc.iceConnectionState === 'failed') {
        try { pc.restartIce(); } catch {}
      }
      if (this.onConnectionState) this.onConnectionState(peerId, pc.connectionState || pc.iceConnectionState);
    };
    pc.oniceconnectionstatechange = reportState;
    pc.onconnectionstatechange = reportState;

    pc.ontrack = (event) => {
      const { track, streams } = event;
      const stream = streams?.[0] || new MediaStream([track]);
      if (track.kind === 'audio') {
        const hasVideoInStream = stream.getVideoTracks().length > 0;
        const isSecondAudio = Boolean(entry.micAudioTrackId && entry.micAudioTrackId !== track.id);
        const isScreenAudio = hasVideoInStream || isSecondAudio;
        if (isScreenAudio) {
          if (this.onRemoteScreenAudio) this.onRemoteScreenAudio(peerId, stream, track);
          const cleanupScreenAudio = () => {
            if (this.onRemoteScreenAudioEnded) this.onRemoteScreenAudioEnded(peerId, stream.id);
          };
          track.onended = cleanupScreenAudio;
          track.onmute = () => {
            const tid = setTimeout(() => {
              entry.muteTimers.delete(tid);
              if (track.readyState === 'ended') cleanupScreenAudio();
            }, 500);
            entry.muteTimers.add(tid);
          };
        } else {
          entry.micAudioTrackId = track.id;
          if (this.onRemoteAudio) this.onRemoteAudio(peerId, stream, track);
        }
      } else if (track.kind === 'video') {
        if (this.onRemoteVideo) this.onRemoteVideo(peerId, stream, track);
        const cleanup = () => { if (this.onRemoteVideoEnded) this.onRemoteVideoEnded(peerId, stream.id); };
        track.onended = cleanup;
        track.onmute = () => {
          const tid = setTimeout(() => {
            entry.muteTimers.delete(tid);
            if (track.readyState === 'ended') cleanup();
          }, 400);
          entry.muteTimers.add(tid);
        };
      }
    };

    return entry;
  }

  async _flushCandidates(entry) {
    if (!entry.pc.remoteDescription || entry.pendingCandidates.length === 0) return;
    for (const c of entry.pendingCandidates.splice(0)) {
      try { await entry.pc.addIceCandidate(c); } catch {}
    }
  }

  async handleSignal(fromPeerId, { description, candidate }) {
    const entry = this.createPeer(fromPeerId);
    const { pc } = entry;
    try {
      if (description) {
        const ready = !entry.makingOffer && (pc.signalingState === 'stable' || entry.isSettingRemoteAnswerPending);
        const collision = description.type === 'offer' && !ready;
        entry.ignoreOffer = !entry.polite && collision;
        if (entry.ignoreOffer) return;
        if (collision && entry.polite) {
          try { await pc.setLocalDescription({ type: 'rollback' }); } catch {}
        }
        entry.isSettingRemoteAnswerPending = description.type === 'answer';
        await pc.setRemoteDescription(description);
        entry.isSettingRemoteAnswerPending = false;
        await this._flushCandidates(entry);
        if (description.type === 'offer') {
          const answer = await pc.createAnswer();
          answer.sdp = this._tuneOpusSdp(answer.sdp);
          await pc.setLocalDescription(answer);
          this.sendSignal(fromPeerId, { description: pc.localDescription });
        }
      } else if (candidate) {
        if (!pc.remoteDescription) entry.pendingCandidates.push(candidate);
        else { try { await pc.addIceCandidate(candidate); } catch {} }
      }
    } catch {}
  }

  async replaceAudioTrack(newTrack) {
    for (const entry of this.peers.values()) {
      if (entry.audioSender && newTrack) {
        try { await entry.audioSender.replaceTrack(newTrack); } catch {}
      } else if (!entry.audioSender && newTrack) {
        entry.audioSender = entry.pc.addTrack(newTrack, new MediaStream([newTrack]));
      }
    }
  }

  setCameraStream(camStream) {
    const track = camStream ? camStream.getVideoTracks()[0] : null;
    for (const entry of this.peers.values()) {
      if (track) {
        if (entry.camSender) entry.camSender.replaceTrack(track).catch(() => {});
        else entry.camSender = entry.pc.addTrack(track, camStream);
      } else if (entry.camSender) {
        try { entry.pc.removeTrack(entry.camSender); } catch {}
        entry.camSender = null;
      }
    }
  }

  setScreenStream(screenStream) {
    const vTrack = screenStream ? screenStream.getVideoTracks()[0] : null;
    const aTrack = screenStream ? screenStream.getAudioTracks()[0] : null;
    for (const entry of this.peers.values()) {
      if (vTrack) {
        if (entry.screenVideoSender) {
          entry.screenVideoSender.replaceTrack(vTrack).then(() => this._applyScreenHighBitrate(entry.screenVideoSender)).catch(() => {});
        } else {
          entry.screenVideoSender = entry.pc.addTrack(vTrack, screenStream);
          this._applyScreenHighBitrate(entry.screenVideoSender);
        }
      } else if (entry.screenVideoSender) {
        try { entry.pc.removeTrack(entry.screenVideoSender); } catch {}
        entry.screenVideoSender = null;
      }
      if (aTrack) {
        if (entry.screenAudioSender) entry.screenAudioSender.replaceTrack(aTrack).catch(() => {});
        else entry.screenAudioSender = entry.pc.addTrack(aTrack, screenStream);
      } else if (entry.screenAudioSender) {
        try { entry.pc.removeTrack(entry.screenAudioSender); } catch {}
        entry.screenAudioSender = null;
      }
    }
  }

  async renegotiateAll() {
    for (const entry of this.peers.values()) {
      if (entry.pc.signalingState !== 'stable') continue;
      try {
        entry.makingOffer = true;
        const offer = await entry.pc.createOffer();
        offer.sdp = this._tuneOpusSdp(offer.sdp);
        await entry.pc.setLocalDescription(offer);
        this.sendSignal(entry.id, { description: entry.pc.localDescription });
      } catch {}
      finally { entry.makingOffer = false; }
    }
  }

  removePeer(peerId) {
    const entry = this.peers.get(peerId);
    if (!entry) return;
    for (const tid of entry.muteTimers) clearTimeout(tid);
    entry.muteTimers.clear();
    entry.pendingCandidates.length = 0;
    try {
      entry.pc.onnegotiationneeded = null;
      entry.pc.onicecandidate = null;
      entry.pc.oniceconnectionstatechange = null;
      entry.pc.onconnectionstatechange = null;
      entry.pc.ontrack = null;
      for (const sender of entry.pc.getSenders?.() || []) {
        try { entry.pc.removeTrack(sender); } catch {}
      }
      entry.pc.close();
    } catch {}
    this.peers.delete(peerId);
    this._syncStatsTimer();
  }

  closeAll() {
    for (const id of Array.from(this.peers.keys())) this.removePeer(id);
  }

  async _collectStats() {
    if (!this.onPeerStats) return;
    for (const [peerId, entry] of this.peers.entries()) {
      if (entry.pc.connectionState !== 'connected' && entry.pc.iceConnectionState !== 'connected') continue;
      try {
        const stats = await entry.pc.getStats();
        let rttMs = null;
        let packetsReceived = 0;
        let totalAudioEnergy = 0;
        stats.forEach((r) => {
          if (r.type === 'inbound-rtp' && r.kind === 'audio') {
            packetsReceived += r.packetsReceived || 0;
            totalAudioEnergy += r.totalAudioEnergy || 0;
          }
          if (r.type === 'candidate-pair' && (r.nominated || r.state === 'succeeded') && typeof r.currentRoundTripTime === 'number') {
            rttMs = Math.round(r.currentRoundTripTime * 1000);
          }
        });
        const deltaRecv = Math.max(0, packetsReceived - entry.lastPacketsReceived);
        const deltaEnergy = Math.max(0, totalAudioEnergy - entry.lastAudioEnergy);
        entry.lastPacketsReceived = packetsReceived;
        entry.lastAudioEnergy = totalAudioEnergy;
        this.onPeerStats(peerId, { rttMs, packetsReceived, deltaRecv, deltaEnergy });
      } catch {}
    }
  }

  destroy() {
    this.closeAll();
  }
}

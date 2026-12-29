/**
 * Optional zero-dependency Web Audio synthesizer for Fire Department Training cues.
 * Starts muted by default; synthesizes realistic nozzle flow hiss, steam sizzle,
 * flashover/re-flash warning tone, door control clunk, and knockdown chime.
 */

export class TacticalSoundEngine {
  constructor() {
    this.enabled = false;
    this.ctx = null;
    this._waterNode = null;
    this._waterGain = null;
    this._lastAlertAt = 0;
  }

  _ensureContext() {
    if (!this.enabled) return null;
    if (!this.ctx && typeof window !== 'undefined') {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        this.ctx = new AudioCtx();
      }
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  setEnabled(enabled) {
    this.enabled = Boolean(enabled);
    if (!this.enabled) {
      this.setWaterFlowSound(false);
    } else {
      this._ensureContext();
      this.playClick();
    }
  }

  playClick() {
    const ctx = this._ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(480, now);
    osc.frequency.exponentialRampToValueAtTime(280, now + 0.045);
    gain.gain.setValueAtTime(0.07, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.05);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.055);
  }

  playDoorToggle(isOpen) {
    const ctx = this._ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = isOpen ? 'triangle' : 'sine';
    osc.frequency.setValueAtTime(isOpen ? 260 : 155, now);
    osc.frequency.exponentialRampToValueAtTime(isOpen ? 390 : 54, now + 0.12);
    gain.gain.setValueAtTime(isOpen ? 0.09 : 0.2, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.15);
  }

  /**
   * Continuous filtered noise mimicking pressurized hoseline water spray / steam sizzle.
   */
  setWaterFlowSound(active, isFog = false) {
    if (!active || !this.enabled) {
      if (this._waterGain && this.ctx) {
        try {
          this._waterGain.gain.setTargetAtTime(0.0001, this.ctx.currentTime, 0.06);
        } catch (_) {}
      }
      return;
    }

    const ctx = this._ensureContext();
    if (!ctx) return;

    if (!this._waterNode) {
      // Build 1.5s looping white-noise buffer
      const length = Math.floor(ctx.sampleRate * 1.5);
      const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < length; i++) {
        data[i] = Math.random() * 2 - 1;
      }

      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.loop = true;

      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.value = isFog ? 2200 : 1350;
      filter.Q.value = isFog ? 0.7 : 1.1;

      const gain = ctx.createGain();
      gain.gain.value = 0.0001;

      src.connect(filter);
      filter.connect(gain);
      gain.connect(ctx.destination);
      src.start();

      this._waterNode = src;
      this._waterFilter = filter;
      this._waterGain = gain;
    }

    this._waterFilter.frequency.setTargetAtTime(isFog ? 2400 : 1350, ctx.currentTime, 0.08);
    this._waterGain.gain.setTargetAtTime(isFog ? 0.055 : 0.04, ctx.currentTime, 0.08);
  }

  /**
   * Urgent dual-tone tactical alert for Flashover or Re-Flash events.
   */
  playHazardAlert() {
    const ctx = this._ensureContext();
    if (!ctx) return;
    const nowMs = Date.now();
    if (nowMs - this._lastAlertAt < 3500) return;
    this._lastAlertAt = nowMs;

    const now = ctx.currentTime;
    const freqs = [880, 660, 880];
    freqs.forEach((f, idx) => {
      const t = now + idx * 0.14;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(f, t);
      gain.gain.setValueAtTime(0.06, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.11);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.12);
    });
  }

  /**
   * Clean confirmation tone when fire reaches 100% Knockdown / Extinguished.
   */
  playKnockdownConfirm() {
    const ctx = this._ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const notes = [440, 554.37, 659.25, 880];
    notes.forEach((f, idx) => {
      const t = now + idx * 0.08;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(f, t);
      gain.gain.setValueAtTime(0.001, t);
      gain.gain.linearRampToValueAtTime(0.11, t + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.28);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.3);
    });
  }
}

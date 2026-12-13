/**
 * Unit tests — engine/audio-mix.ts policy + AudioManager enforcement.
 *
 * The "kill the surprise/jarring class" unit pins four rules:
 *  1. no playback before the first user gesture (armed gate),
 *  2. fade-in on every cue (tone attack floor, noise fade, music bed fade),
 *  3. a hard master cap (clamped master gain + hard-knee limiter node),
 *  4. per-sound loudness normalization (composite cue peak trimmed to the
 *     common target, never boosted).
 *
 * jsdom has no Web Audio, so a FakeAudioContext records every node, edge
 * and gain-automation event; the assertions read that record.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  CUE_TARGET_PEAK, DEFAULT_CUE, LIMITER, MASTER_CEILING, MUSIC_FADE_IN,
  NOISE_ATTACK, SFX_CUES, SFX_MIN_ATTACK, clampMaster, cuePeak, cueTrim,
  normalizeCue, toneAttack, type SfxLayer,
} from '@/engine/audio-mix';
import { AudioManager } from '@/engine/audio';

// ===== Fake Web Audio =====

interface AutoEvent { op: string; value?: number; time?: number; tc?: number }

class FakeParam {
  value = 0;
  automation: AutoEvent[] = [];
  setValueAtTime(v: number, t: number) { this.automation.push({ op: 'set', value: v, time: t }); return this; }
  linearRampToValueAtTime(v: number, t: number) { this.automation.push({ op: 'lin', value: v, time: t }); return this; }
  exponentialRampToValueAtTime(v: number, t: number) { this.automation.push({ op: 'exp', value: v, time: t }); return this; }
  cancelScheduledValues(t: number) { this.automation.push({ op: 'cancel', time: t }); return this; }
  setTargetAtTime(v: number, t: number, tc: number) { this.automation.push({ op: 'target', value: v, time: t, tc }); return this; }
}

class FakeNode {
  out: unknown[] = [];
  connect(dst: unknown) { this.out.push(dst); return this; }
}
class FakeGain extends FakeNode { gain = new FakeParam(); }
class FakeOsc extends FakeNode {
  type = 'sine';
  frequency = new FakeParam();
  started: number[] = [];
  stopped: number[] = [];
  start(t: number) { this.started.push(t); }
  stop(t: number) { this.stopped.push(t); }
}
class FakeSource extends FakeNode {
  buffer: unknown = null;
  started: number[] = [];
  stopped: number[] = [];
  start(t: number) { this.started.push(t); }
  stop(t: number) { this.stopped.push(t); }
}
class FakeFilter extends FakeNode { type = 'lowpass'; frequency = new FakeParam(); }
class FakeComp extends FakeNode {
  threshold = new FakeParam();
  knee = new FakeParam();
  ratio = new FakeParam();
  attack = new FakeParam();
  release = new FakeParam();
}

class FakeAudioContext {
  static created: FakeAudioContext[] = [];
  currentTime = 0;
  sampleRate = 48000;
  state = 'running';
  destination = new FakeNode();
  gains: FakeGain[] = [];
  oscs: FakeOsc[] = [];
  sources: FakeSource[] = [];
  filters: FakeFilter[] = [];
  comps: FakeComp[] = [];
  constructor() { FakeAudioContext.created.push(this); }
  createGain() { const g = new FakeGain(); this.gains.push(g); return g; }
  createOscillator() { const o = new FakeOsc(); this.oscs.push(o); return o; }
  createBufferSource() { const s = new FakeSource(); this.sources.push(s); return s; }
  createBiquadFilter() { const f = new FakeFilter(); this.filters.push(f); return f; }
  createDynamicsCompressor() { const c = new FakeComp(); this.comps.push(c); return c; }
  createBuffer(_ch: number, len: number, sr: number) {
    return { length: len, sampleRate: sr, numberOfChannels: _ch, getChannelData: () => new Float32Array(len) };
  }
  resume() { this.state = 'running'; return Promise.resolve(); }
  close() { this.state = 'closed'; return Promise.resolve(); }
}

/** SFX_LEVEL as built in audio.ts (module-private; mirrored for assertions). */
const SFX_LEVEL = 0.9;
const EPS = 1e-9;

// ===== Pure policy =====

describe('audio-mix policy (pure)', () => {
  it('master ceiling is below unity and clampMaster enforces it', () => {
    expect(MASTER_CEILING).toBeGreaterThan(0);
    expect(MASTER_CEILING).toBeLessThan(1);
    expect(clampMaster(1.5)).toBe(MASTER_CEILING);
    expect(clampMaster(0.5)).toBe(0.5);
    expect(clampMaster(-2)).toBe(0);
    expect(clampMaster(Number.NaN)).toBe(MASTER_CEILING);
  });

  it('limiter is a hard-knee wall with a fast attack', () => {
    expect(LIMITER.knee).toBe(0);
    expect(LIMITER.ratio).toBeGreaterThanOrEqual(10);
    expect(LIMITER.threshold).toBeGreaterThan(0);
    expect(LIMITER.threshold).toBeLessThanOrEqual(1);
    expect(LIMITER.attack).toBeLessThan(0.01);
  });

  it('cuePeak sums overlapping layers and takes sequential maxima', () => {
    const sequential: SfxLayer[] = [
      { kind: 'tone', start: 0, dur: 0.1, level: 0.3, attack: 0.02 },
      { kind: 'tone', start: 0.1, dur: 0.1, level: 0.4, attack: 0.02 },
    ];
    expect(cuePeak(sequential)).toBeCloseTo(0.4);
    const simultaneous: SfxLayer[] = [
      { kind: 'tone', start: 0, dur: 0.2, level: 0.4, attack: 0.02 },
      { kind: 'noise', start: 0, dur: 0.2, level: 0.15, attack: 0 },
    ];
    expect(cuePeak(simultaneous)).toBeCloseTo(0.55);
  });

  it('cueTrim never boosts a quiet cue and leashes a loud one', () => {
    const quiet: SfxLayer[] = [{ kind: 'noise', start: 0, dur: 0.05, level: 0.12, attack: 0 }];
    expect(cueTrim(quiet)).toBe(1); // footstep stays quiet — normalization never amplifies
    const loud: SfxLayer[] = [
      { kind: 'tone', start: 0, dur: 0.15, level: 0.4, attack: 0.02 },
      { kind: 'tone', start: 0.1, dur: 0.15, level: 0.4, attack: 0.02 },
      { kind: 'tone', start: 0.2, dur: 0.16, level: 0.45, attack: 0.02 },
    ];
    expect(cueTrim(loud)).toBeCloseTo(CUE_TARGET_PEAK / 0.85); // peak = 0.4+0.45 at t=0.2
  });

  it('every SFX cue normalizes to at most the common target peak', () => {
    for (const [name, cue] of Object.entries(SFX_CUES)) {
      const raw = cuePeak(cue);
      const norm = cuePeak(normalizeCue(cue));
      expect(norm, name).toBeLessThanOrEqual(CUE_TARGET_PEAK + EPS);
      if (raw > CUE_TARGET_PEAK) {
        expect(norm, name).toBeCloseTo(CUE_TARGET_PEAK, 6);
      }
    }
  });

  it('toneAttack floors every attack at the fade-in minimum', () => {
    expect(toneAttack(0)).toBe(SFX_MIN_ATTACK);
    expect(toneAttack(0.001)).toBe(SFX_MIN_ATTACK);
    expect(toneAttack(0.08)).toBe(0.08);
    expect(toneAttack(Number.NaN)).toBe(SFX_MIN_ATTACK);
  });
});

// ===== AudioManager enforcement (fake ctx) =====

describe('AudioManager audio hardening', () => {
  let audio: AudioManager;

  beforeEach(() => {
    vi.useFakeTimers();
    FakeAudioContext.created = [];
    (window as unknown as { AudioContext: unknown }).AudioContext =
      FakeAudioContext as unknown as typeof AudioContext;
    audio = new AudioManager();
  });

  afterEach(() => {
    audio.dispose();
    delete (window as unknown as { AudioContext: unknown }).AudioContext;
    vi.useRealTimers();
  });

  function ctxOf(): FakeAudioContext {
    const c = FakeAudioContext.created[FakeAudioContext.created.length - 1];
    if (!c) throw new Error('no AudioContext created');
    return c;
  }

  it('nothing plays before the first user gesture', () => {
    audio.playSfx('bark');
    audio.playSfx('threat_start');
    audio.playMusic('default');
    expect(FakeAudioContext.created.length).toBe(0); // no context at all
    expect(audio.isReady).toBe(false);
  });

  it('pre-gesture music is queued and starts on init()', () => {
    audio.playMusic('default');
    expect(FakeAudioContext.created.length).toBe(0);
    expect(audio.currentTrackName).toBe('');
    audio.init();
    expect(audio.currentTrackName).toBe('default');
    expect(audio.liveVoiceCount).toBeGreaterThan(0); // bed scheduled on the gesture
  });

  it('init builds the capped chain: clamped master -> hard limiter -> destination', () => {
    audio.init();
    const ctx = ctxOf();
    expect(ctx.comps.length).toBe(1);
    const comp = ctx.comps[0];
    expect(comp.threshold.value).toBe(LIMITER.threshold);
    expect(comp.knee.value).toBe(LIMITER.knee);
    expect(comp.ratio.value).toBe(LIMITER.ratio);
    expect(comp.attack.value).toBe(LIMITER.attack);
    expect(comp.release.value).toBe(LIMITER.release);
    const master = ctx.gains[0]; // created first in init()
    expect(master.gain.value).toBe(MASTER_CEILING);
    expect(master.out).toContain(comp);
    expect(comp.out).toContain(ctx.destination);
  });

  it('every SFX cue fades in — no gain node starts at full level', () => {
    audio.init();
    const ctx = ctxOf();
    for (const name of Object.keys(SFX_CUES)) {
      const before = ctx.gains.length;
      audio.playSfx(name);
      const created = ctx.gains.slice(before);
      expect(created.length, name).toBeGreaterThan(0);
      for (const g of created) {
        const a = g.gain.automation;
        expect(a[0].op, name).toBe('set');
        expect(a[0].value, name).toBeCloseTo(0.0001); // starts silent, not at level
        const lin = a.find(e => e.op === 'lin');
        expect(lin, name).toBeDefined();
        expect((lin!.time ?? 0) - (a[0].time ?? 0), name).toBeGreaterThanOrEqual(SFX_MIN_ATTACK - EPS);
      }
    }
  });

  it('noise bursts fade in (the jarring full-level thud is gone)', () => {
    audio.init();
    const ctx = ctxOf();
    audio.playSfx('footstep');
    expect(ctx.filters.length).toBe(1);
    const g = ctx.filters[0].out[0] as FakeGain;
    const a = g.gain.automation;
    expect(a[0].op).toBe('set');
    expect(a[0].value).toBeCloseTo(0.0001);
    const lin = a.find(e => e.op === 'lin');
    expect(lin).toBeDefined();
    expect((lin!.time ?? 0) - (a[0].time ?? 0)).toBeGreaterThanOrEqual(Math.min(NOISE_ATTACK, 0.025) - EPS);
  });

  it('observed cue peaks are normalized to SFX_LEVEL * target (never above)', () => {
    audio.init();
    const ctx = ctxOf();
    for (const [name, cue] of Object.entries(SFX_CUES)) {
      const before = ctx.gains.length;
      audio.playSfx(name);
      const gains = ctx.gains.slice(before);
      expect(gains.length, name).toBe(cue.length); // one gain per layer, table order
      // Observed per-layer peak = the linear-ramp target.
      const layerPeak = cue.map((l, i) => {
        const lin = gains[i].gain.automation.find(e => e.op === 'lin');
        expect(lin, `${name}[${i}]`).toBeDefined();
        return lin!.value ?? 0;
      });
      // Composite peak from OBSERVED levels, same overlap model as cuePeak.
      let peak = 0;
      for (const probe of cue.map(l => l.start)) {
        let sum = 0;
        for (let i = 0; i < cue.length; i++) {
          if (probe >= cue[i].start && probe < cue[i].start + cue[i].dur) sum += layerPeak[i];
        }
        peak = Math.max(peak, sum);
      }
      expect(peak, name).toBeLessThanOrEqual(SFX_LEVEL * CUE_TARGET_PEAK + 1e-6);
      if (cuePeak(cue) > CUE_TARGET_PEAK) {
        expect(peak, name).toBeCloseTo(SFX_LEVEL * CUE_TARGET_PEAK, 5);
      }
    }
  });

  it('the music bed fades in on playMusic, never pops in', () => {
    audio.init();
    const ctx = ctxOf();
    const musicGain = ctx.gains[2]; // master, duck, music (init order)
    audio.playMusic('default');
    const a = musicGain.gain.automation;
    const set = a.find(e => e.op === 'set');
    const lin = a.find(e => e.op === 'lin');
    expect(set).toBeDefined();
    expect(set!.value).toBeCloseTo(0.0001);
    expect(lin).toBeDefined();
    expect(lin!.value).toBeCloseTo(0.8); // MUSIC_LEVEL
    expect(lin!.time).toBeCloseTo(ctx.currentTime + MUSIC_FADE_IN);
  });

  it('unknown SFX names fall back to the select cue', () => {
    audio.init();
    const ctx = ctxOf();
    audio.playSfx('definitely_not_a_cue');
    expect(ctx.gains.length).toBe(3 + 1); // 3 chain gains (master/duck/music) + 1 cue gain
    const lin = ctx.gains[3].gain.automation.find(e => e.op === 'lin');
    expect(lin!.value).toBeCloseTo(SFX_LEVEL * SFX_CUES[DEFAULT_CUE][0].level);
  });

  it('ducking automation is intact (setTargetAtTime dip and release)', () => {
    audio.init();
    const ctx = ctxOf();
    const duck = ctx.gains[1];
    audio.beginDuck();
    const dip = duck.gain.automation.find(e => e.op === 'target');
    expect(dip).toBeDefined();
    expect(dip!.value).toBeLessThan(1); // music dips under SFX
    audio.endDuck();
    const rel = duck.gain.automation.filter(e => e.op === 'target').pop();
    expect(rel!.value).toBe(1.0);
  });
});

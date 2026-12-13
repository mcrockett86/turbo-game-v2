/**
 * Audio mix policy — pure data + math, no Web Audio nodes.
 *
 * This module is the single source of truth for the "kill the surprise/
 * jarring class" rules (Sprint: audio hardening):
 *
 *  1. HARD MASTER CAP — the master bus runs through a hard-knee limiter and
 *     the master gain itself is clamped to MASTER_CEILING, so stacked SFX +
 *     music can never clip into a jarring blast.
 *  2. PER-SOUND LOUDNESS NORMALIZATION — every named SFX cue is described
 *     as data (SFX_CUES); its composite peak (worst-case sum of overlapping
 *     layers) is normalized DOWN to CUE_TARGET_PEAK. Cues are never boosted:
 *     a quiet cue stays quiet (footsteps must not become threats), a loud
 *     cue is brought to the common ceiling.
 *  3. FADE-IN ON EVERY CUE — tone attacks are floored at SFX_MIN_ATTACK and
 *     noise bursts ramp in over NOISE_ATTACK; the music bed fades in over
 *     MUSIC_FADE_IN. Nothing ever starts at full amplitude.
 *
 * AudioManager consumes all of this; the unit suite pins every rule here.
 */

/** Hard cap on the master gain node (pre-limiter). < 1.0 by design. */
export const MASTER_CEILING = 0.9;

/**
 * Hard-knee limiter (DynamicsCompressor) sitting between master and
 * destination: knee 0 + high ratio ≈ a brick wall at `threshold`.
 * Fast attack so a stacked blast is caught within milliseconds.
 */
export const LIMITER = {
  threshold: 0.75,   // linear amplitude where the wall starts
  knee: 0,           // hard knee — no soft zone
  ratio: 20,         // 20:1 ≈ limiting
  attack: 0.003,     // s
  release: 0.12,     // s
} as const;

/** Composite-peak target every SFX cue is normalized down to. */
export const CUE_TARGET_PEAK = 0.45;

/** Minimum fade-in for a tone layer (s). No cue may attack faster. */
export const SFX_MIN_ATTACK = 0.012;

/** Fade-in for noise bursts (s) — they used to start at full level. */
export const NOISE_ATTACK = 0.015;

/** Music bed fade-in on (re)start (s) — the bed never pops in. */
export const MUSIC_FADE_IN = 0.8;

/** One layer of a procedural SFX cue. */
export interface SfxLayer {
  kind: 'tone' | 'noise';
  /** s offset from cue start */
  start: number;
  /** s */
  dur: number;
  /** raw pre-normalization peak level (0..1) */
  level: number;
  /** tone attack (s); noise layers use NOISE_ATTACK */
  attack: number;
  /** tone: start frequency */
  from?: number;
  /** tone: end frequency */
  to?: number;
  /** tone: oscillator wave */
  wave?: OscillatorType;
  /** noise: lowpass cutoff (Hz) */
  cutoff?: number;
}

/**
 * The SFX cue table — the builders' raw layer specs, moved into data so
 * loudness normalization is structural, not per-builder discipline.
 * Levels/frequencies/durations mirror the pre-hardening builders exactly.
 */
export const SFX_CUES: Record<string, SfxLayer[]> = {
  bark: [
    { kind: 'tone', start: 0, dur: 0.12, level: 0.5, attack: 0.06, from: 180, to: 260, wave: 'sawtooth' },
    { kind: 'tone', start: 0.14, dur: 0.14, level: 0.45, attack: 0.06, from: 160, to: 240, wave: 'sawtooth' },
  ],
  select: [
    { kind: 'tone', start: 0, dur: 0.07, level: 0.3, attack: 0.03, from: 660, to: 660, wave: 'sine' },
  ],
  pickup: [
    { kind: 'tone', start: 0, dur: 0.1, level: 0.4, attack: 0.04, from: 720, to: 980, wave: 'triangle' },
    { kind: 'tone', start: 0.08, dur: 0.1, level: 0.35, attack: 0.04, from: 980, to: 1320, wave: 'triangle' },
  ],
  footstep: [
    { kind: 'noise', start: 0, dur: 0.05, level: 0.12, attack: 0, cutoff: 400 },
  ],
  threat_start: [
    { kind: 'tone', start: 0, dur: 0.25, level: 0.4, attack: 0.08, from: 220, to: 160, wave: 'sawtooth' },
    { kind: 'noise', start: 0, dur: 0.12, level: 0.15, attack: 0, cutoff: 900 },
  ],
  threat_success: [
    { kind: 'tone', start: 0, dur: 0.1, level: 0.4, attack: 0.05, from: 523, to: 523, wave: 'triangle' },
    { kind: 'tone', start: 0.1, dur: 0.1, level: 0.4, attack: 0.05, from: 659, to: 659, wave: 'triangle' },
    { kind: 'tone', start: 0.2, dur: 0.16, level: 0.45, attack: 0.06, from: 784, to: 784, wave: 'triangle' },
  ],
  threat_fail: [
    { kind: 'tone', start: 0, dur: 0.3, level: 0.4, attack: 0.08, from: 300, to: 180, wave: 'sawtooth' },
    { kind: 'noise', start: 0.05, dur: 0.15, level: 0.12, attack: 0, cutoff: 600 },
  ],
};

/** Fallback cue for unknown SFX names (historical behavior: soft click). */
export const DEFAULT_CUE = 'select';

/**
 * Composite peak of a cue: the worst-case instantaneous sum of layers,
 * sampled at every layer start (a layer is active in [start, start+dur)).
 * Full level per active layer — decay is ignored, so this is conservative
 * (never underestimates the blast).
 */
export function cuePeak(layers: SfxLayer[]): number {
  let peak = 0;
  for (const probe of layers.map(l => l.start)) {
    let sum = 0;
    for (const l of layers) {
      if (probe >= l.start && probe < l.start + l.dur) sum += l.level;
    }
    peak = Math.max(peak, sum);
  }
  return peak;
}

/**
 * Gain multiplier that normalizes a cue's composite peak DOWN to `target`.
 * Never boosts (min with 1): quiet cues stay quiet, loud cues get leashed.
 */
export function cueTrim(layers: SfxLayer[], target = CUE_TARGET_PEAK): number {
  const peak = cuePeak(layers);
  if (!(peak > 0)) return 1;
  return Math.min(1, target / peak);
}

/** A copy of the cue with every layer level scaled by cueTrim. */
export function normalizeCue(layers: SfxLayer[], target = CUE_TARGET_PEAK): SfxLayer[] {
  const k = cueTrim(layers, target);
  return layers.map(l => ({ ...l, level: l.level * k }));
}

/** Master gain is clamped into [0, MASTER_CEILING]. */
export function clampMaster(gain: number): number {
  if (!Number.isFinite(gain)) return MASTER_CEILING;
  return Math.max(0, Math.min(MASTER_CEILING, gain));
}

/** Tone attacks are floored at SFX_MIN_ATTACK — every cue fades in. */
export function toneAttack(attack: number): number {
  if (!Number.isFinite(attack)) return SFX_MIN_ATTACK;
  return Math.max(attack, SFX_MIN_ATTACK);
}

/**
 * Unit tests — dialogue bubble placement + guaranteed dismiss (night unit
 * 2026-12-10: "bubbles must never cover gameplay or trap the player").
 *
 * Two contracts:
 *  1. Placement (pure): computeBubblePlacement() keeps the bubble inside the
 *     canvas and off the player dog / exit rects, escaping horizontally then
 *     vertically, with a clamped best-effort fallback.
 *  2. Dismiss (jsdom): every state that opens a bubble can close it with
 *     click, tap (touchstart), Esc, Enter, Space, or E — plus auto-dismiss.
 *     The overlay's render() honors the obstacle provider.
 *  3. TpEngineRenderer.getBubbleObstacles(): player footprint + on-screen
 *     exit features (gates/doors), projected with the renderer's own math.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  computeBubblePlacement,
  rectsIntersect,
  type Rect,
} from '@/engine/bubble-placement';
import { DialogueOverlay } from '@/engine/dialogue-overlay';
import { TpEngineRenderer } from '@/engine/render/tp-engine';
import type { Zone } from '@/types';

// ===== helpers =====

function makeCtxStub(): CanvasRenderingContext2D {
  const noop = vi.fn();
  const props: Record<string | symbol, unknown> = {
    measureText: vi.fn((s: string) => ({ width: String(s).length * 6 })),
  };
  return new Proxy({} as CanvasRenderingContext2D, {
    get(_t, prop) {
      if (prop in props) return props[prop];
      return noop;
    },
    set() {
      return true;
    },
  });
}

function makeCanvas(w = 900, h = 600): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  canvas.getBoundingClientRect = () =>
    ({ width: w, height: h, top: 0, left: 0, right: w, bottom: h, x: 0, y: 0, toJSON() {} }) as DOMRect;
  vi.spyOn(canvas, 'getContext').mockReturnValue(makeCtxStub());
  return canvas;
}

const rectOf = (x: number, y: number, w: number, h: number): Rect => ({ x, y, w, h });

// ===== 1. placement (pure) =====

describe('computeBubblePlacement', () => {
  const base = { W: 900, H: 600, bubbleW: 400, bubbleH: 110, clearance: 46, obstacles: [] as Rect[] };

  it('keeps the classic bottom-center anchor when nothing is in the way', () => {
    const p = computeBubblePlacement(base);
    expect(p.x).toBe(250); // (900-400)/2
    expect(p.y).toBe(600 - 110 - 46);
  });

  it('touching edges do not count as overlap', () => {
    expect(rectsIntersect(rectOf(0, 0, 10, 10), rectOf(10, 0, 10, 10))).toBe(false);
    expect(rectsIntersect(rectOf(0, 0, 10, 10), rectOf(9, 0, 10, 10))).toBe(true);
  });

  it('escapes a player dog standing at bottom-center', () => {
    const player = rectOf(900 / 2 - 34, 600 * 0.8 - 26, 68, 52);
    const p = computeBubblePlacement({ ...base, obstacles: [player] });
    const bubble = rectOf(p.x, p.y, base.bubbleW, base.bubbleH);
    expect(rectsIntersect(bubble, player)).toBe(false);
  });

  it('escapes an exit gate sitting at bottom-center', () => {
    const gate = rectOf(900 / 2 - 26, 600 - 110 - 46 + 20, 52, 44);
    const p = computeBubblePlacement({ ...base, obstacles: [gate] });
    const bubble = rectOf(p.x, p.y, base.bubbleW, base.bubbleH);
    expect(rectsIntersect(bubble, gate)).toBe(false);
  });

  it('lifts above a full-width blocked band when no horizontal gap exists', () => {
    const band = rectOf(0, 600 - 110 - 46, 900, 110); // whole bottom row blocked
    const p = computeBubblePlacement({ ...base, obstacles: [band] });
    const bubble = rectOf(p.x, p.y, base.bubbleW, base.bubbleH);
    expect(rectsIntersect(bubble, band)).toBe(false);
    expect(p.y).toBeLessThan(band.y);
  });

  it('stays inside the canvas for every obstacle layout tried', () => {
    const layouts: Rect[][] = [
      [],
      [rectOf(430, 420, 68, 52)],
      [rectOf(0, 440, 900, 110)],
      [rectOf(0, 0, 900, 600)], // everything blocked — best effort
      [rectOf(100, 400, 300, 100), rectOf(500, 380, 300, 120)],
    ];
    for (const obstacles of layouts) {
      const p = computeBubblePlacement({ ...base, obstacles });
      expect(p.x).toBeGreaterThanOrEqual(8);
      expect(p.x + base.bubbleW).toBeLessThanOrEqual(base.W - 8);
      expect(p.y).toBeGreaterThanOrEqual(70);
      expect(p.y + base.bubbleH).toBeLessThanOrEqual(base.H - base.clearance);
    }
  });

  it('prefers a side with room when one side is blocked', () => {
    // Player sits left-of-center at the bubble band: the right side is free.
    const leftBlock = rectOf(250, 444, 68, 52);
    const p = computeBubblePlacement({ ...base, obstacles: [leftBlock] });
    const bubble = rectOf(p.x, p.y, base.bubbleW, base.bubbleH);
    expect(rectsIntersect(bubble, leftBlock)).toBe(false);
  });
});

// ===== 2. overlay dismiss + provider (jsdom) =====

describe('DialogueOverlay dismiss + placement contract', () => {
  let overlay: DialogueOverlay;

  beforeEach(() => {
    overlay = new DialogueOverlay();
    overlay.init(makeCanvas());
  });

  afterEach(() => {
    overlay.hide();
    vi.restoreAllMocks();
  });

  const show = () => overlay.show('Rex', 'Walk with me!', '#f00', '#00f', 6000);

  it('show() opens the bubble', () => {
    show();
    expect(overlay.active).toBe(true);
  });

  it('skips the bubble when a panel is open (no hidden-bubble trap)', () => {
    overlay.setVisibilityCheck(() => true);
    show();
    expect(overlay.active).toBe(false);
  });

  it.each(['Escape', 'Enter', ' ', 'e', 'E'])('dismisses on key %s', (key) => {
    show();
    window.dispatchEvent(new KeyboardEvent('keydown', { key }));
    expect(overlay.active).toBe(false);
  });

  it('dismisses on click (mousedown)', () => {
    show();
    window.dispatchEvent(new MouseEvent('mousedown'));
    expect(overlay.active).toBe(false);
  });

  it('dismisses on tap (touchstart) — the mobile path', () => {
    show();
    window.dispatchEvent(new Event('touchstart'));
    expect(overlay.active).toBe(false);
  });

  it('auto-dismisses after the duration elapses', () => {
    const nowSpy = vi.spyOn(performance, 'now');
    nowSpy.mockReturnValue(1000);
    overlay.show('Rex', 'See you!', '#f00', '#00f', 500);
    nowSpy.mockReturnValue(1601);
    overlay.render();
    expect(overlay.active).toBe(false);
  });

  it('hide() detaches every dismiss listener (no zombie handlers)', () => {
    show();
    overlay.hide();
    // Every listener is gone; dispatching them must not throw.
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    window.dispatchEvent(new MouseEvent('mousedown'));
    window.dispatchEvent(new Event('touchstart'));
    expect(overlay.active).toBe(false);
  });

  it('render() places the bubble clear of the player from the provider', () => {
    const player = rectOf(900 / 2 - 34, 600 * 0.8 - 26, 68, 52);
    overlay.setObstacleProvider(() => [player]);
    show();
    overlay.render();
    const p = overlay.lastPlacementForTests;
    expect(p).not.toBeNull();
    // Deterministic bubble size under the stub measureText (6px/char):
    // bubbleW = max(260, 900*0.46) = 414; one wrapped line → h = 22+20+16+16 = 74.
    const bubble = rectOf(p!.x, p!.y, 414, 74);
    expect(rectsIntersect(bubble, player)).toBe(false);
    expect(p!.x).toBeGreaterThanOrEqual(8);
    expect(p!.x + 414).toBeLessThanOrEqual(900 - 8);
  });

  it('render() with no provider keeps the classic bottom-center anchor', () => {
    show();
    overlay.render();
    const p = overlay.lastPlacementForTests!;
    expect(p.x).toBeCloseTo((900 - 414) / 2, -1); // bubbleW = max(260, 900*0.46)=414
  });
});

// jsdom has no Path2D; the engine's buildBackground needs the constructor.
(globalThis as Record<string, unknown>).Path2D ??= class {
  moveTo() {} lineTo() {} closePath() {} bezierCurveTo() {} quadraticCurveTo() {} arc() {} rect() {}
};

// ===== 3. tp-engine obstacle source =====

describe('TpEngineRenderer.getBubbleObstacles', () => {
  function makeZone(features: Zone['features']): Zone {
    return {
      id: 'test_zone',
      name: 'Test Zone',
      desc: 'flat test zone',
      type: 'tp',
      music: 'suburban',
      hint: 'go home',
      features,
    } as Zone;
  }

  function engineWith(features: Zone['features']): TpEngineRenderer {
    const engine = new TpEngineRenderer();
    engine.init(makeCanvas(900, 600), makeZone(features));
    return engine;
  }

  it('always includes the player footprint at the screen anchor', () => {
    const rects = engineWith([]).getBubbleObstacles();
    expect(rects.length).toBe(1);
    const player = rects[0];
    expect(player.x + player.w / 2).toBe(450); // W/2
    expect(player.y + player.h / 2).toBeCloseTo(600 * 0.8, 0);
  });

  it('includes an on-screen gate projected with the renderer math', () => {
    // Gate 5 world units to the right of the player (WORLD_SCALE 12 * SPREAD 3 = 36 px/unit)
    const rects = engineWith([
      { type: 'gate', x: 5, z: 0, label: 'East gate' },
    ]).getBubbleObstacles();
    expect(rects.length).toBe(2);
    const gate = rects[1];
    expect(gate.x + gate.w / 2).toBe(450 + 5 * 36);
    expect(gate.y + gate.h / 2).toBeCloseTo(600 * 0.8, 0);
  });

  it('excludes off-screen exits and non-exit features', () => {
    const rects = engineWith([
      { type: 'gate', x: 100, z: 0, label: 'far gate' },      // 3600 px right — off screen
      { type: 'door', x: 0, z: -40, label: 'far door' },      // far up — off screen
      { type: 'water_bowl', x: 1, z: 0, label: 'bowl' },      // not an exit
    ]).getBubbleObstacles();
    expect(rects.length).toBe(1); // player only
  });

  it('counts door and locked_door as exits', () => {
    const rects = engineWith([
      { type: 'door', x: 1, z: 0, label: 'door' },
      { type: 'locked_door', x: -1, z: 0, label: 'locked' },
      { type: 'return_gate', x: 0, z: 1, label: 'return' },
    ]).getBubbleObstacles();
    expect(rects.length).toBe(4); // player + 3 exits
  });
});

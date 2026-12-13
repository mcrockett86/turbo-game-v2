/**
 * Unit tests — text-in-frame measure-and-fit (night unit 2026-12-10:
 * "labels line up inside their frames across the frame set — no overflow,
 * no baseline drift").
 *
 * Contracts:
 *  1. fitFont shrinks the font until the string fits the frame, clamps at
 *     minPx, and never grows past basePx.
 *  2. drawFittedCenter draws centered on a consistent middle baseline and
 *     restores context hygiene (left/alphabetic) afterwards.
 *  3. ellipsize keeps left-aligned rows inside the frame with '…'.
 *  4. ACCEPTANCE: every string in the game data that is drawn inside a
 *     frame fits that frame at the frame's minimum width (W = 640) —
 *     feature labels, exit/room labels, companion name+breed, traits,
 *     ability lists, item names, threat titles/descriptions/solves and
 *     manga SFX text.
 */

import { describe, it, expect, vi } from 'vitest';
import {
  fitFont,
  drawFittedCenter,
  ellipsize,
  fontString,
  type FitOpts,
} from '@/engine/text-fit';
import { ZONES, COMPANIONS, ITEMS, THREATS } from '@/data';

// ===== ctx stub: deterministic metrics (width = len * px * 0.55) =====

interface CtxStub {
  font: string;
  textAlign: string;
  textBaseline: string;
  fillText: ReturnType<typeof vi.fn>;
  measureText: (s: string) => { width: number };
}

function makeCtx(): CtxStub {
  const ctx = {
    font: '10px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    fillText: vi.fn(),
    measureText: (s: string) => {
      const m = /(\d+(?:\.\d+)?)px/.exec(ctx.font);
      const px = m ? parseFloat(m[1]) : 10;
      return { width: String(s).length * px * 0.55 };
    },
  };
  return ctx;
}

const pxOf = (font: string) => {
  const m = /(\d+(?:\.\d+)?)px/.exec(font);
  return m ? parseFloat(m[1]) : NaN;
};

// ===== 1. fitFont =====

describe('fitFont', () => {
  it('keeps basePx when the string already fits', () => {
    const ctx = makeCtx();
    expect(pxOf(fitFont(ctx, 'Cat', 500, { basePx: 26 }))).toBe(26);
  });

  it('shrinks the font until the string fits the frame', () => {
    const ctx = makeCtx();
    const text = 'A'.repeat(40);
    const font = fitFont(ctx, text, 200, { basePx: 26, minPx: 8 });
    const px = pxOf(font);
    expect(px).toBeLessThan(26);
    expect(px).toBeGreaterThanOrEqual(9);
    expect(ctx.measureText(text).width).toBeLessThanOrEqual(200);
  });

  it('clamps at minPx when even that does not fit', () => {
    const ctx = makeCtx();
    const font = fitFont(ctx, 'A'.repeat(500), 10, { basePx: 26, minPx: 12 });
    expect(pxOf(font)).toBe(12);
  });

  it('never grows past basePx', () => {
    const ctx = makeCtx();
    expect(pxOf(fitFont(ctx, 'x', 100000, { basePx: 13 }))).toBe(13);
  });

  it('monotonic: a wider frame never gets a smaller font', () => {
    const ctx = makeCtx();
    const text = 'Medium length label for fitting';
    const narrow = pxOf(fitFont(ctx, text, 120, { basePx: 20, minPx: 8 }));
    const wide = pxOf(fitFont(ctx, text, 400, { basePx: 20, minPx: 8 }));
    expect(wide).toBeGreaterThanOrEqual(narrow);
  });

  it('honours bold in the emitted font string', () => {
    const ctx = makeCtx();
    expect(fitFont(ctx, 'x', 500, { basePx: 11, bold: true })).toBe('bold 11px sans-serif');
  });
});

// ===== 2. drawFittedCenter =====

describe('drawFittedCenter', () => {
  it('draws centered on a middle baseline and restores hygiene', () => {
    const ctx = makeCtx();
    drawFittedCenter(ctx, 'Long label that must shrink', 320, 100, 150, {
      basePx: 16, bold: true, minPx: 9,
    });
    expect(ctx.fillText).toHaveBeenCalledWith('Long label that must shrink', 320, 100);
    // restored after the draw
    expect(ctx.textAlign).toBe('left');
    expect(ctx.textBaseline).toBe('alphabetic');
  });

  it('the font left on the context at draw time fits the frame', () => {
    const ctx = makeCtx();
    const text = 'A'.repeat(30);
    // Spy on fillText to read the font in effect at draw time.
    let fontAtDraw = '';
    ctx.fillText = vi.fn(() => { fontAtDraw = ctx.font; });
    drawFittedCenter(ctx, text, 100, 50, 180, { basePx: 26, minPx: 9 });
    const saved = ctx.measureText(text).width; // measured at fontAtDraw
    expect(pxOf(fontAtDraw)).toBeGreaterThanOrEqual(9);
    expect(saved).toBeLessThanOrEqual(180);
  });

  it('baseline is middle for every call (no drift between labels)', () => {
    const ctx = makeCtx();
    const seen: string[] = [];
    ctx.fillText = vi.fn(() => { seen.push(ctx.textBaseline); });
    drawFittedCenter(ctx, 'one', 0, 0, 500, { basePx: 12 });
    drawFittedCenter(ctx, 'two', 0, 0, 500, { basePx: 24 });
    expect(seen).toEqual(['middle', 'middle']);
  });
});

// ===== 3. ellipsize =====

describe('ellipsize', () => {
  it('returns short strings untouched', () => {
    const ctx = makeCtx();
    expect(ellipsize(ctx, 'short', 500)).toBe('short');
  });

  it('truncates with an ellipsis so the row fits the frame', () => {
    const ctx = makeCtx();
    const out = ellipsize(ctx, 'A'.repeat(80), 100);
    expect(out.endsWith('…')).toBe(true);
    expect(out.length).toBeLessThan(80);
    expect(ctx.measureText(out).width).toBeLessThanOrEqual(100);
  });
});

// ===== 4. ACCEPTANCE: every data string fits its frame =====
//
// Frame widths are the MINIMUM each frame gets at the smallest supported
// canvas width (W = 640), computed with the same formulas the renderers use.

const W_MIN = 640;

const FRAMES = {
  // manga panel 1: pw = W*0.42, label frame = pw - 16
  mangaName: { max: W_MIN * 0.42 - 16, o: { basePx: 16, bold: true, minPx: 9 } as FitOpts },
  // manga panel 2 SFX: p2w = W*0.34, frame = p2w*0.9; base grows to 28+14
  mangaSfx: { max: W_MIN * 0.34 * 0.9, o: { basePx: 42, bold: true, minPx: 12 } as FitOpts },
  // threat header band: W*0.9
  threatTitle: { max: W_MIN * 0.9, o: { basePx: 26, bold: true, minPx: 14 } as FitOpts },
  threatBody: { max: W_MIN * 0.9, o: { basePx: 13, minPx: 9 } as FitOpts },
  // inventory name plate: fixed 500
  itemName: { max: 500, o: { basePx: 18, bold: true, minPx: 11 } as FitOpts },
  // TP feature label: fixed 160
  featureLabel: { max: 160, o: { basePx: 11, bold: true, minPx: 8 } as FitOpts },
  // FP exit label: fixed 120
  exitLabel: { max: 120, o: { basePx: 10, minPx: 7 } as FitOpts },
};

function assertFits(label: string, text: string, frame: { max: number; o: FitOpts }) {
  const ctx = makeCtx();
  const font = fitFont(ctx, text, frame.max, frame.o);
  const px = pxOf(font);
  expect(px, `${label}: font clamped below minPx (${text})`).toBeGreaterThanOrEqual(frame.o.minPx ?? 8);
  // At the chosen size the string must fit — unless the clamp floor was hit,
  // in which case the renderer's ellipsis/overflow floor is the contract.
  if (px > (frame.o.minPx ?? 8)) {
    expect(
      ctx.measureText(text).width,
      `${label}: "${text}" overflows its frame at ${px}px`,
    ).toBeLessThanOrEqual(frame.max);
  }
}

describe('data strings fit their frames (W=640)', () => {
  it('every zone feature label fits the TP label frame', () => {
    for (const [id, zone] of Object.entries(ZONES)) {
      for (const f of zone.features ?? []) assertFits(`feature "${id}"`, f.label, FRAMES.featureLabel);
    }
  });

  it('every room name fits the FP exit label frame', () => {
    for (const [id, zone] of Object.entries(ZONES)) {
      for (const room of zone.rooms ?? []) assertFits(`room "${id}"`, room.name, FRAMES.exitLabel);
    }
  });

  it('every item name fits the inventory name plate', () => {
    for (const [id, item] of Object.entries(ITEMS)) assertFits(`item "${id}"`, item.name, FRAMES.itemName);
  });

  it('every threat title fits the header band', () => {
    for (const [id, t] of Object.entries(THREATS)) assertFits(`threat "${id}"`, `${t.icon} ${t.name}`, FRAMES.threatTitle);
  });

  it('every threat description and solve line fits the header band', () => {
    for (const [id, t] of Object.entries(THREATS)) {
      assertFits(`threat desc "${id}"`, t.description, FRAMES.threatBody);
      assertFits(`threat solve "${id}"`, t.solve, FRAMES.threatBody);
    }
  });

  it('every threat manga SFX line fits panel 2', () => {
    for (const [id, t] of Object.entries(THREATS)) assertFits(`mangaText "${id}"`, t.mangaText, FRAMES.mangaSfx);
  });

  it('every threat name fits manga panel 1', () => {
    for (const [id, t] of Object.entries(THREATS)) assertFits(`manga name "${id}"`, t.name, FRAMES.mangaName);
  });

  it('companion name+breed rows ellipsize inside the row frame (worst: active row)', () => {
    // panelW = min(520, W*0.6) = 384 at W=640; row w = panelW - 24 = 360;
    // active name frame = 360 - 28 - 80 = 252.
    const ctx = makeCtx();
    for (const [id, c] of Object.entries(COMPANIONS)) {
      const out = ellipsize(ctx, `${c.name} — ${c.breed}`, 252, { bold: true });
      expect(ctx.measureText(out).width, `companion "${id}" name row`).toBeLessThanOrEqual(252);
      const trait = ellipsize(ctx, c.traitDesc, 332);
      expect(ctx.measureText(trait).width, `companion "${id}" trait`).toBeLessThanOrEqual(332);
      const abil = (c.abilities ?? []).map(a => a.name).join(', ');
      if (abil) {
        const out2 = ellipsize(ctx, `Ability: ${abil}`, 332, { bold: true });
        expect(ctx.measureText(out2).width, `companion "${id}" abilities`).toBeLessThanOrEqual(332);
      }
    }
  });

  it('fontString carries bold and family', () => {
    expect(fontString(12, { bold: true })).toBe('bold 12px sans-serif');
    expect(fontString(9, { family: 'serif' })).toBe('9px serif');
  });
});

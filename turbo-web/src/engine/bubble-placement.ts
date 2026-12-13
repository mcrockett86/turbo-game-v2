/**
 * Bubble placement — pure geometry for the dialogue overlay.
 *
 * The dialogue bubble must never cover gameplay: the player dog and the
 * exits (gates/doors) are obstacles in screen space; the bubble starts at
 * its classic bottom-center anchor and escapes horizontally, then
 * vertically, always staying inside the canvas. Pure functions — no DOM,
 * no canvas — so the placement contract is unit-testable.
 */

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function rectsIntersect(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

export interface PlacementInput {
  /** Canvas size in CSS pixels. */
  W: number;
  H: number;
  bubbleW: number;
  bubbleH: number;
  /** Reserved bottom band (hint rows / onboarding bar) the bubble must clear. */
  clearance: number;
  /** Screen-space rects the bubble must not cover (player, exits). */
  obstacles: Rect[];
}

const EDGE = 8;
const TOP = 70;

/**
 * Pick a bubble top-left corner that clears every obstacle.
 * Preference order: bottom-center (classic), left of the blocked band,
 * right of the blocked band, above the blocked band, clamped bottom-center
 * (best effort — never off-canvas).
 */
export function computeBubblePlacement(c: PlacementInput): { x: number; y: number } {
  const clampX = (x: number) =>
    Math.min(Math.max(EDGE, x), Math.max(EDGE, c.W - c.bubbleW - EDGE));
  const clampY = (y: number) =>
    Math.min(Math.max(TOP, y), Math.max(TOP, c.H - c.clearance - c.bubbleH));
  const overlaps = (r: Rect) => c.obstacles.some((o) => rectsIntersect(r, o));

  const base: Rect = {
    x: clampX((c.W - c.bubbleW) / 2),
    y: clampY(c.H - c.bubbleH - c.clearance),
    w: c.bubbleW,
    h: c.bubbleH,
  };
  if (!overlaps(base)) return { x: base.x, y: base.y };

  const hits = c.obstacles.filter((o) => rectsIntersect(base, o));

  // Horizontal escape: fully left of the leftmost hit, then fully right of
  // the rightmost hit.
  const leftmost = hits.reduce((m, o) => (o.x < m.x ? o : m));
  const rightmost = hits.reduce((m, o) => (o.x + o.w > m.x + m.w ? o : m));

  const left: Rect = { x: clampX(leftmost.x - c.bubbleW - EDGE), y: base.y, w: c.bubbleW, h: c.bubbleH };
  if (!overlaps(left)) return { x: left.x, y: left.y };

  const right: Rect = { x: clampX(rightmost.x + rightmost.w + EDGE), y: base.y, w: c.bubbleW, h: c.bubbleH };
  if (!overlaps(right)) return { x: right.x, y: right.y };

  // Vertical escape: above the topmost hit.
  const topmost = hits.reduce((m, o) => (o.y < m.y ? o : m));
  const up: Rect = { x: base.x, y: clampY(topmost.y - c.bubbleH - EDGE), w: c.bubbleW, h: c.bubbleH };
  if (!overlaps(up)) return { x: up.x, y: up.y };

  // Best effort: the clamped base. The bubble stays on-canvas and the
  // guaranteed dismiss path (click / tap / Esc / Enter) keeps it escapable.
  return { x: base.x, y: base.y };
}

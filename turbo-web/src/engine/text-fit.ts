/**
 * Text fit — measure-and-fit helpers for labels drawn inside frames.
 *
 * The frame set (manga panels, companion rows, threat header, inventory
 * name, feature/exit labels, HUD clue rows) draws DATA strings (threat
 * names, manga SFX text, companion name+breed, item names, zone feature
 * labels) inside fixed-width frames. Unmeasured fillText overflows the
 * frame; mixed textBaseline usage makes labels sit at different heights
 * ("not lining up"). Every frame site uses these helpers:
 *
 *  - fitFont(): shrink the font (measure-and-fit) until the string fits
 *    the frame, clamped at minPx.
 *  - drawFittedCenter(): fit + center + consistent middle baseline, then
 *    restore the context hygiene (align left, baseline alphabetic).
 *  - ellipsize(): keep left-aligned rows inside the frame with '…'.
 *
 * Pure canvas calls — unit-testable with a stubbed measureText.
 */

export interface FitOpts {
  /** Starting font size in px (the frame's design size). */
  basePx: number;
  /** Floor — below this the label ellipsizes instead of shrinking further. */
  minPx?: number;
  bold?: boolean;
  family?: string;
}

const DEFAULT_FAMILY = 'sans-serif';

export function fontString(px: number, o: { bold?: boolean; family?: string }): string {
  return `${o.bold ? 'bold ' : ''}${px}px ${o.family ?? DEFAULT_FAMILY}`;
}

/**
 * Measure-and-fit: set ctx.font to the largest size ≤ basePx (≥ minPx)
 * under which `text` fits `maxWidth`. Returns the font string used.
 */
export function fitFont(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  o: FitOpts,
): string {
  const minPx = o.minPx ?? 8;
  let px = Math.max(minPx, o.basePx);
  for (;;) {
    const font = fontString(px, o);
    ctx.font = font;
    if (px <= minPx || ctx.measureText(text).width <= maxWidth) return font;
    px -= 1;
  }
}

/**
 * Draw `text` centered at (cx, cy) inside a frame of `maxWidth`, fitting
 * the font and using a consistent middle baseline (no baseline drift).
 * Restores textAlign/textBaseline afterwards.
 */
export function drawFittedCenter(
  ctx: CanvasRenderingContext2D,
  text: string,
  cx: number,
  cy: number,
  maxWidth: number,
  o: FitOpts,
): void {
  fitFont(ctx, text, maxWidth, o);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, cx, cy);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
}

/**
 * Truncate `text` with a trailing '…' so it fits `maxWidth` at the given
 * font (for left-aligned rows where shrinking below minPx is worse than
 * an ellipsis).
 */
export function ellipsize(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  o: { bold?: boolean; family?: string } = {},
): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  const ELL = '…';
  let cut = text;
  while (cut.length > 1 && ctx.measureText(cut + ELL).width > maxWidth) {
    cut = cut.slice(0, -1);
  }
  return cut + ELL;
}

// Approximate pixel size of a tile on the display, from the display's resolution (hello) and the
// runtime's fixed geometry (renderer.cpp): page area padding 8, grid gaps 8, tile padding 10,
// and a footer of about 11 % of the height (every layout has one, ADR-0025). Used for the
// wind rose and autopilot size hints; the display decides from the cell it actually gets.
import {
  AUTOPILOT_FIT,
  ENGINE_FIT,
  HVAC_FIT,
  fitPx,
  fitValueText,
  fontSize,
  UNITS,
  WIND_ROSE_FIT,
  type Layout,
  type Tile,
  type ValueTile,
} from '@esphelm/schema';

const AREA_PAD = 8;
const GAP = 8;
const TILE_PAD = 10;
const FOOTER_SHARE = 0.11;

export interface DisplaySize {
  width: number;
  height: number;
}

/** Content width and height of `tile` on page `pageIndex`, in display pixels. */
export function tilePixels(
  display: DisplaySize,
  layout: Layout,
  pageIndex: number,
  tile: Pick<Tile, 'w' | 'h'>,
): { width: number; height: number } {
  const page = layout.pages[pageIndex];
  const cols = page?.kind === 'grid' ? page.grid.cols : 1;
  const rows = page?.kind === 'grid' ? page.grid.rows : 1;
  const height = display.height * (1 - FOOTER_SHARE);
  const cellW = (display.width - 2 * AREA_PAD - GAP * (cols - 1)) / cols;
  const cellH = (height - 2 * AREA_PAD - GAP * (rows - 1)) / rows;
  return {
    width: Math.max(0, Math.floor(cellW * tile.w + GAP * (tile.w - 1) - 2 * TILE_PAD)),
    height: Math.max(0, Math.floor(cellH * tile.h + GAP * (tile.h - 1) - 2 * TILE_PAD)),
  };
}

export type RoseTier = 'full' | 'compact' | 'pointers';

/** The smallest line height of a display's font ladder (hello.fontLineHeights), if any. */
function smallestLine(fontLines: readonly number[] | undefined): number | undefined {
  return fontLines && fontLines.length > 0 ? Math.min(...fontLines) : undefined;
}

/**
 * What the display draws for a wind rose of shorter side `px` (WIND_ROSE_FIT), on a display with
 * the font ladder `fontLines`: the tiers scale with its smallest font (fitPx, ADR-0051).
 */
export function roseTier(px: number, fontLines?: readonly number[]): RoseTier {
  const line = smallestLine(fontLines);
  if (px >= fitPx(WIND_ROSE_FIT.full, line)) return 'full';
  if (px >= fitPx(WIND_ROSE_FIT.compact, line)) return 'compact';
  return 'pointers';
}

/** An engine tile's size tiers (ENGINE_FIT) on a display with the font ladder `fontLines` (ADR-0051). */
export function engineFit(fontLines?: readonly number[]): { slots: number; labels: number } {
  const line = smallestLine(fontLines);
  return { slots: fitPx(ENGINE_FIT.slots, line), labels: fitPx(ENGINE_FIT.labels, line) };
}

export const ROSE_TIER_TEXT: Record<RoseTier, string> = {
  full: 'full: compass card, heading, centre values, and corner values where they fit',
  compact: 'compact: no tick labels or heading; as many centre values as fit',
  pointers: 'pointers only; too small for centre values',
};

/** CSS font sizes for a value tile's preview: min(share of its height, share of its width). */
export interface ValueTextSize {
  value: string;
  caption: string;
}

/**
 * The fonts the display gives a value tile of content size `box` (ADR-0017), from the display's
 * font ladder (hello.fontLineHeights), as shares of the tile height so the preview scales alike.
 * `text` is the value shown: a wider one steps down, as on the display. `digits` are the
 * display's digits-only fonts (hello.digitFontLineHeights), for numeric text only.
 */
export function valueTextSize(
  ladder: readonly number[],
  box: { width: number; height: number },
  tile: ValueTile,
  text?: string,
  digits?: readonly number[],
): ValueTextSize {
  const fit = fitValueText(ladder, box, {
    digits,
    decimals: tile.decimals ?? 1,
    caption: !!tile.label,
    unit: !!tile.unit && UNITS[tile.unit].label !== '',
    text,
  });
  // Scaled by the tile's height or its width, whichever is less: the preview tile's padding is
  // fixed in CSS pixels, so it is a little narrower than the display's in proportion, and a value
  // as wide as the sample (10.7 for 88.8) must still fit it as it fits the display.
  const share = (line: number, side: number) =>
    ((fontSize(line) / Math.max(1, side)) * 100).toFixed(2);
  const css = (line: number) => `min(${share(line, box.height)}cqh, ${share(line, box.width)}cqw)`;
  return { value: css(fit.value), caption: css(fit.caption) };
}

export type AutopilotTier = 'controls' | 'status';

/** Whether the display shows an autopilot's buttons at this content size (AUTOPILOT_FIT). */
export function autopilotTier(px: { width: number; height: number }): AutopilotTier {
  return px.width >= AUTOPILOT_FIT.controlsWidth && px.height >= AUTOPILOT_FIT.controlsHeight
    ? 'controls'
    : 'status';
}

/** Whether the display shows an hvac tile's switch and buttons at this content size (HVAC_FIT). */
export function hvacControls(px: { width: number; height: number }): boolean {
  return px.width >= HVAC_FIT.controlsWidth && px.height >= HVAC_FIT.controlsHeight;
}

export const AUTOPILOT_TIER_TEXT: Record<AutopilotTier, string> = {
  controls: 'course and mode buttons',
  status: 'status only; too small for safe controls (make it bigger to steer from here)',
};

import { LABEL_PATTERN } from './primitives.js';

/**
 * Custom demo displays (ADR-0041): a demo display of the user's size and kind, added in the
 * editor. The plugin builds its hello from one of the font sets real firmware has, so the editor's
 * WebAssembly previews (ADR-0048) draw it like a display.
 */

/** Smallest and largest width and height in pixels. */
export const DEMO_SIZE_MIN = 160;
export const DEMO_SIZE_MAX = 1280;
/** Longest name, in characters. */
export const DEMO_NAME_MAX = 40;
/** Most custom demo displays a plugin keeps. */
export const DEMO_CUSTOM_MAX = 20;

/** The colour font sets: those of the 320x240, 480x480 and 720x720 displays. */
export const DEMO_FONT_SETS = ['small', 'medium', 'large'] as const;
export type DemoFontSet = (typeof DEMO_FONT_SETS)[number];
export type DemoKind = 'color' | 'mono';

export interface CustomDemo {
  name: string;
  width: number;
  height: number;
  kind: DemoKind;
  /** Colour displays only; black and white has one font set. */
  fonts?: DemoFontSet;
}

/** The font set a board of this size would have, by its shorter side, as the real boards go. */
export function demoFontSet(width: number, height: number): DemoFontSet {
  const side = Math.min(width, height);
  if (side < 320) return 'small';
  if (side < 600) return 'medium';
  return 'large';
}

export function demoName(width: number, height: number, kind: DemoKind): string {
  return `Demo ${width}x${height}${kind === 'mono' ? ' black and white' : ''}`;
}

const NAME_RE = new RegExp(LABEL_PATTERN, 'u');

const sizeOk = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= DEMO_SIZE_MIN && v <= DEMO_SIZE_MAX;

/**
 * Check a request for a custom demo display: fields, sizes, kind, the name's charset. A missing
 * name is made from the size, a colour display's missing font set from its size; black and white
 * keeps none.
 */
export function checkCustomDemo(
  input: unknown,
): { ok: true; value: CustomDemo } | { ok: false; error: string } {
  if (typeof input !== 'object' || input === null || Array.isArray(input))
    return { ok: false, error: 'body must be an object' };
  const b = input as Record<string, unknown>;
  const unknown = Object.keys(b).filter(
    (k) => !['name', 'width', 'height', 'kind', 'fonts'].includes(k),
  );
  if (unknown.length > 0) return { ok: false, error: `unknown fields: ${unknown.join(', ')}` };
  if (!sizeOk(b.width) || !sizeOk(b.height))
    return {
      ok: false,
      error: `width and height must be whole pixels from ${DEMO_SIZE_MIN} to ${DEMO_SIZE_MAX}`,
    };
  if (b.kind !== 'color' && b.kind !== 'mono')
    return { ok: false, error: 'kind must be "color" or "mono"' };
  if (b.fonts !== undefined && !(DEMO_FONT_SETS as readonly unknown[]).includes(b.fonts))
    return { ok: false, error: `fonts must be one of ${DEMO_FONT_SETS.join(', ')}` };
  if (b.fonts !== undefined && b.kind === 'mono')
    return { ok: false, error: 'a black and white display has one font set; leave fonts out' };
  let name = demoName(b.width, b.height, b.kind);
  if (b.name !== undefined) {
    if (typeof b.name !== 'string' || !NAME_RE.test(b.name))
      return { ok: false, error: 'name must be ASCII text' };
    const trimmed = b.name.trim();
    if (trimmed.length > DEMO_NAME_MAX)
      return { ok: false, error: `name must be at most ${DEMO_NAME_MAX} characters` };
    if (trimmed !== '') name = trimmed;
  }
  return {
    ok: true,
    value: {
      name,
      width: b.width,
      height: b.height,
      kind: b.kind,
      ...(b.kind === 'color'
        ? { fonts: (b.fonts as DemoFontSet | undefined) ?? demoFontSet(b.width, b.height) }
        : {}),
    },
  };
}

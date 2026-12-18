// The display's own drawing in the editor (ADR-0048): the firmware's layout parser, renderer and
// tile set compiled to WebAssembly, one module per font set (firmware/preview/build.sh). The editor
// picks the module whose fonts are the display's, gives it the layout and values, and copies its
// screen to a canvas.
import manifest from './modules/manifest.json';

export interface PreviewModuleInfo {
  name: string;
  kind: string;
  fontLineHeights: number[];
  digitFontLineHeights: number[];
}

/** What a display reports in hello about its fonts and panel (Hello's fields, all optional). */
export interface DisplayFonts {
  kind?: string;
  fontLineHeights?: readonly number[];
  digitFontLineHeights?: readonly number[];
}

export const PREVIEW_MODULES: readonly PreviewModuleInfo[] = manifest.modules;

const same = (a: readonly number[] | undefined, b: readonly number[]) =>
  (a ?? []).length === b.length && b.every((v, i) => a?.[i] === v);

/** The module that draws like this display: same panel kind and font line heights; none: undefined. */
/**
 * The paths to send among `values`: each exact path that has a value, and for a wildcard such
 * as `notifications.*` (an alarms tile's, ADR-0038) every value under it, plus those `sent`
 * before that are gone, so the module clears them.
 */
export function expandPaths(
  values: ReadonlyMap<string, unknown>,
  paths: readonly string[],
  sent: ReadonlyMap<string, string>,
): string[] {
  const out = new Set<string>();
  for (const path of paths) {
    if (!path.endsWith('.*')) {
      if (values.has(path)) out.add(path);
      continue;
    }
    const prefix = path.slice(0, -1);
    for (const key of values.keys()) if (key.startsWith(prefix)) out.add(key);
    for (const key of sent.keys()) if (key.startsWith(prefix)) out.add(key);
  }
  return [...out];
}

export function pickModule(fonts: DisplayFonts): string | undefined {
  const kind = fonts.kind ?? 'color';
  return PREVIEW_MODULES.find(
    (m) =>
      m.kind === kind &&
      same(fonts.fontLineHeights, m.fontLineHeights) &&
      same(fonts.digitFontLineHeights, m.digitFontLineHeights),
  )?.name;
}

/** The Emscripten module's exports (firmware/preview/harness.cpp). */
interface Exports {
  _ep_init(w: number, h: number): number;
  _ep_set_layout(json: number, len: number, page: number, theme: number): number;
  _ep_error(): number;
  _ep_set_value(path: number, json: number): number;
  _ep_set_meta(path: number, json: number): number;
  _ep_set_forecast(json: number, len: number): number;
  _ep_set_tide(json: number, len: number): number;
  _ep_frame(ms: number): number;
  _ep_page_rect(): number;
  _ep_set_footer(on: number): number;
  _ep_set_sound(on: number): number;
  _free(ptr: number): void;
  stringToNewUTF8(s: string): number;
  UTF8ToString(ptr: number): string;
  HEAPU8: Uint8Array;
  HEAP32: Int32Array;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type LayoutResult = { ok: true } | { ok: false; error: string };

const loaders = import.meta.glob<{ default: (opts: object) => Promise<Exports> }>('./modules/*.js');
const instances = new Map<string, Promise<DisplayPreview>>();

/** One drawing of one display: a module instance and what it was last given. */
export class DisplayPreview {
  private width = 0;
  private height = 0;
  private sent = new Map<string, string>();
  private meta = new Map<string, string>();
  private forecast = '';
  private tide = '';

  private constructor(private readonly m: Exports) {}

  /** The module `name` (from pickModule), loaded once and shared. */
  static load(name: string): Promise<DisplayPreview> {
    let p = instances.get(name);
    if (!p) {
      const loader = loaders[`./modules/${name}.js`];
      if (!loader) return Promise.reject(new Error(`no preview module ${name}`));
      p = loader()
        .then((mod) => mod.default({ print: () => {}, printErr: () => {} }))
        .then((m) => new DisplayPreview(m));
      p.catch(() => instances.delete(name));
      instances.set(name, p);
    }
    return p;
  }

  /** The screen's size in pixels, as the display reports it (after rotation). */
  setSize(width: number, height: number): void {
    if (width === this.width && height === this.height) return;
    if (this.m._ep_init(width, height) !== 0)
      throw new Error(`bad preview size ${width}x${height}`);
    this.width = width;
    this.height = height;
  }

  /** Whether the display shows its footer (displays with touch). */
  setFooter(on: boolean): void {
    this.m._ep_set_footer(on ? 1 : 0);
  }

  /** Whether the display has a speaker: then a muted layout crosses out the footer's speaker. */
  setSound(on: boolean): void {
    this.m._ep_set_sound(on ? 1 : 0);
  }

  /** Parse and show `page` of `layout` with the display's own parser. */
  setLayout(layout: unknown, page: number): LayoutResult {
    const json = JSON.stringify(layout);
    const p = this.m.stringToNewUTF8(json);
    const rc = this.m._ep_set_layout(p, new TextEncoder().encode(json).length, page, -1);
    this.m._free(p);
    if (rc === 0) return { ok: true };
    return { ok: false, error: rc < 0 ? 'out of memory' : this.m.UTF8ToString(this.m._ep_error()) };
  }

  /** Values by SignalK path; only those that changed since the last call are sent. */
  setValues(values: ReadonlyMap<string, unknown>, paths: readonly string[]): void {
    for (const path of expandPaths(values, paths, this.sent)) {
      // A notification no longer among the values (a wildcard matched it before) is cleared.
      const json = JSON.stringify(values.get(path) ?? null);
      if (this.sent.get(path) === json) continue;
      this.sent.set(path, json);
      this.call2('_ep_set_value', path, json);
    }
  }

  /** The server's meta.zones by path (ADR-0020); a path without any: none. */
  setZones(zones: ReadonlyMap<string, unknown>, paths: readonly string[]): void {
    for (const path of paths) {
      const json = JSON.stringify(zones.get(path) ?? null);
      if (this.meta.get(path) === json) continue;
      this.meta.set(path, json);
      this.call2('_ep_set_meta', path, json);
    }
  }

  /** What forecast tiles show (ADR-0055), as the plugin sends it; sent again only when it changed. */
  setForecast(forecast: unknown): void {
    const json = JSON.stringify(forecast);
    if (json === this.forecast) return;
    this.forecast = json;
    const p = this.m.stringToNewUTF8(json);
    this.m._ep_set_forecast(p, new TextEncoder().encode(json).length);
    this.m._free(p);
  }

  /** What tide tiles show (ADR-0057), as the plugin sends it; sent again only when it changed. */
  setTide(tide: unknown): void {
    const json = JSON.stringify(tide);
    if (json === this.tide) return;
    this.tide = json;
    const p = this.m.stringToNewUTF8(json);
    this.m._ep_set_tide(p, new TextEncoder().encode(json).length);
    this.m._free(p);
  }

  /** Move the clock on by `ms` and draw; the screen as RGBA, valid until the next call. */
  frame(ms: number): Uint8ClampedArray {
    const ptr = this.m._ep_frame(ms);
    return new Uint8ClampedArray(this.m.HEAPU8.buffer, ptr, this.width * this.height * 4);
  }

  /** The page area (inside the footer and banner), in screen pixels. */
  pageRect(): Rect {
    const i = this.m._ep_page_rect() >> 2;
    const [x, y, width, height] = this.m.HEAP32.subarray(i, i + 4);
    return { x: x ?? 0, y: y ?? 0, width: width ?? 0, height: height ?? 0 };
  }

  /** A new layout starts over: what was sent before is sent again. */
  forget(): void {
    this.sent.clear();
    this.meta.clear();
    this.forecast = '';
    this.tide = '';
  }

  private call2(fn: '_ep_set_value' | '_ep_set_meta', a: string, b: string): void {
    const pa = this.m.stringToNewUTF8(a);
    const pb = this.m.stringToNewUTF8(b);
    this.m[fn](pa, pb);
    this.m._free(pa);
    this.m._free(pb);
  }
}

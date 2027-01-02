import type { CustomDemo, DemoFontSet, Hello } from '@esphelm/schema';

/**
 * Demo displays (ADR-0041): displays that only exist in the editor, so a boat with SignalK but no
 * ESPHelm display can try it. Their layouts are stored like any other; nothing receives them.
 *
 * The hellos are what real firmware reports. Font ladders were captured from the SDL builds of
 * the same sizes (`firmware/esphelm_sdl*.yaml`). The widget lists are the tile sets' own
 * (`tile_types()` in `esphelm_tiles_color/tiles_color.cpp` and `esphelm_tiles_mono/tiles_mono.cpp`,
 * checked by test/demo.test.ts). The capacity is the runtime's (`compute_capacity_()`).
 * There is no `ota` capability (no firmware updates) and no `build`.
 *
 * Ids are UUID-shaped like real ones, which are derived from MACs and never start like these.
 */
export const DEMO_ID_PREFIX = 'de300000-0000-4000-8000-';

/** The colour tile set: every tile, with chart only on displays with PSRAM (ADR-0030). */
export const COLOR_TILES = [
  'value',
  'gauge',
  'bar',
  'switch',
  'position',
  'wind_rose',
  'autopilot',
  'graph',
  'heading_tape',
  'clock',
  'engine',
  'alarms',
  'battery',
  'tank',
  'weather',
  'forecast',
  'tide',
  'performance',
  'tack',
  'hvac',
  'race_timer',
] as const;
export const MONO_TILES = [
  'value',
  'bar',
  'clock',
  'position',
  'wind_rose',
  'engine',
  'gauge',
  'heading_tape',
  'graph',
  'battery',
  'tank',
  'tide',
  'performance',
  'tack',
  'race_timer',
] as const;

const FONTS = ['value', 'label', 'small'];

/**
 * The font ladders of the firmware's font sets, one per editor preview module (ADR-0048): the
 * CYD's (small), the 480x480 boards' (medium), the 720x720 boards' (large) and the black and white
 * display's. Custom demo displays take one of these, so the previews draw them.
 */
export const FONT_LADDERS: Record<
  DemoFontSet | 'mono',
  Pick<Hello, 'fontLineHeights' | 'digitFontLineHeights'>
> = {
  small: { fontLineHeights: [14, 19, 28, 38, 56], digitFontLineHeights: [75, 113] },
  medium: { fontLineHeights: [26, 38, 56, 75, 113], digitFontLineHeights: [150, 225] },
  large: { fontLineHeights: [33, 49, 75, 113, 169], digitFontLineHeights: [225, 338] },
  mono: { fontLineHeights: [19, 23, 33, 47, 66], digitFontLineHeights: [94, 131] },
};

export interface DemoDisplay {
  name: string;
  hello: Hello;
}

function demo(
  suffix: string,
  name: string,
  hello: Omit<Hello, 'deviceId' | 'fw' | 'schema' | 'board' | 'fonts'>,
): DemoDisplay {
  return {
    name,
    hello: {
      deviceId: `${DEMO_ID_PREFIX}${suffix}`,
      fw: { version: 'demo' },
      schema: { major: 1 },
      board: 'demo',
      fonts: FONTS,
      ...hello,
    },
  };
}

export const DEMO_DISPLAYS: readonly DemoDisplay[] = [
  // Guition 4848S040 / ESP32-S3 class: square, touch, PSRAM.
  demo('000000000480', 'Demo 480x480', {
    display: { width: 480, height: 480, rotation: 0 },
    widgets: [...COLOR_TILES, 'chart'],
    ...FONT_LADDERS.medium,
    capacity: { psram: true, maxLayoutBytes: 262144 },
    capabilities: { touch: true, put: true, backlight: true, rotation: true, darkTheme: true },
  }),
  // Waveshare ESP32-P4-86 class: large, with a speaker.
  demo('000000000720', 'Demo 720x720', {
    display: { width: 720, height: 720, rotation: 0 },
    widgets: [...COLOR_TILES, 'chart'],
    ...FONT_LADDERS.large,
    capacity: { psram: true, maxLayoutBytes: 262144 },
    capabilities: {
      touch: true,
      put: true,
      backlight: true,
      rotation: true,
      sound: true,
      mute: true,
      darkTheme: true,
    },
  }),
  // Wireless-Tag WT32-SC01 class: landscape, ESP32 with PSRAM, the CYD's fonts, no LVGL rotation.
  demo('000000480320', 'Demo 480x320', {
    display: { width: 480, height: 320, rotation: 0 },
    widgets: [...COLOR_TILES, 'chart'],
    ...FONT_LADDERS.small,
    capacity: { psram: true, maxLayoutBytes: 262144 },
    capabilities: { touch: true, put: true, backlight: true, darkTheme: true },
  }),
  // Waveshare ESP32-S3-RLCD-4.2: reflective black and white, buttons instead of touch.
  demo('000000000300', 'Demo 400x300 black and white', {
    display: { width: 400, height: 300, rotation: 0, kind: 'mono' },
    widgets: [...MONO_TILES],
    ...FONT_LADDERS.mono,
    capacity: { psram: true, maxLayoutBytes: 262144 },
    capabilities: { touch: false, put: true, backlight: false, rotation: true, darkTheme: true },
  }),
  // ESP32-2432S028R ("CYD"): small, no PSRAM, so no charts and a small layout budget.
  demo('000000000320', 'Demo 320x240, no PSRAM', {
    display: { width: 320, height: 240, rotation: 0 },
    widgets: [...COLOR_TILES],
    ...FONT_LADDERS.small,
    capacity: { psram: false, maxLayoutBytes: 16384 },
    capabilities: { touch: true, put: true, backlight: true, darkTheme: true },
  }),
];

/** Custom demo displays' ids end in `c` and eleven hex digits; the built-in ones in digits only. */
export const CUSTOM_DEMO_SUFFIX_RE = /^c[0-9a-f]{11}$/;

export interface StoredCustomDemo extends CustomDemo {
  /** The id's last twelve characters (CUSTOM_DEMO_SUFFIX_RE). */
  suffix: string;
}

/**
 * A custom demo display (ADR-0041), a hello as firmware of that size and kind would send it:
 * colour like the 480x480 demo (touch, PSRAM so charts, rotation), black and white like the
 * 400x300 one (buttons, no backlight).
 */
export function customDemo(spec: StoredCustomDemo): DemoDisplay {
  const display = { width: spec.width, height: spec.height, rotation: 0 as const };
  return spec.kind === 'mono'
    ? demo(spec.suffix, spec.name, {
        display: { ...display, kind: 'mono' },
        widgets: [...MONO_TILES],
        ...FONT_LADDERS.mono,
        capacity: { psram: true, maxLayoutBytes: 262144 },
        capabilities: {
          touch: false,
          put: true,
          backlight: false,
          rotation: true,
          darkTheme: true,
        },
      })
    : demo(spec.suffix, spec.name, {
        display,
        widgets: [...COLOR_TILES, 'chart'],
        ...FONT_LADDERS[spec.fonts ?? 'medium'],
        capacity: { psram: true, maxLayoutBytes: 262144 },
        capabilities: { touch: true, put: true, backlight: true, rotation: true, darkTheme: true },
      });
}

export function isCustomDemoId(id: string): boolean {
  return isDemoId(id) && CUSTOM_DEMO_SUFFIX_RE.test(id.slice(DEMO_ID_PREFIX.length));
}

export function isDemoId(id: string): boolean {
  return id.startsWith(DEMO_ID_PREFIX);
}

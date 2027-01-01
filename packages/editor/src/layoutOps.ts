// Pure editing operations on a layout. Every operation returns a new layout and never
// produces overlapping or out-of-grid tiles; `null` means "not possible here". Grid
// operations take the index of the page they work on. Ids are unique across the whole layout
// (pages and tiles share one namespace, like the validator's DUPLICATE_ID check).
import {
  posixTz,
  AUTOPILOT_DEFAULTS,
  ALARMS_DEFAULTS,
  batteryDefaults,
  tankDefaults,
  tankZones,
  TANK_FLUIDS,
  type TankFluid,
  type TankTile,
  PERFORMANCE_DEFAULTS,
  TACK_DEFAULTS,
  RACE_PATHS,
  type PerformanceTile,
  type TackTile,
  FORECAST_DEFAULTS,
  TIDE_DEFAULTS,
  weatherForecastDefaults,
  weatherSensorDefaults,
  WEATHER_FORECAST_PATH,
  type WeatherTile,
  type BatteryTile,
  CHART_DEFAULTS,
  ENGINE_DEFAULTS,
  type EngineSlot,
  type EngineSlotName,
  type EngineCornerName,
  ENGINE_CORNER_SLOTS,
  ENGINE_GAUGE_SLOTS,
  type EngineTile,
  SETTINGS_DEFAULTS,
  POSITION_DEFAULTS,
  WIND_ROSE_DEFAULTS,
  type DataItem,
  type GridPage,
  type Layout,
  type Page,
  type Settings,
  type ChartTile,
  type Tile,
  type TileType,
  type WindRoseTile,
  ROSE_HISTORY_KEYS,
  type RoseHistoryKey,
  HEADING_TAPE_DEFAULTS,
  HEADING_TAPE_MARKERS,
  type HeadingTapeMarker,
  type HeadingTapeTile,
  HVAC_HEATER_PATH,
  hvacHeaterDefaults,
  type HvacTile,
} from '@esphelm/schema';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface DeviceRef {
  id: string;
  name?: string;
}

export type SlotName = keyof WindRoseTile['slots'];
/** Centre stack, top to bottom. */
export const CENTER_SLOTS: readonly SlotName[] = ['center1', 'center2', 'center3'];
/** Tile corners, outside the ring. */
export const CORNER_SLOTS: readonly SlotName[] = [
  'topLeft',
  'topRight',
  'bottomLeft',
  'bottomRight',
];
export const WIND_ROSE_SLOTS: readonly SlotName[] = [...CENTER_SLOTS, ...CORNER_SLOTS];
/** An engine tile's slot gauges (ADR-0032): inside the RPM arc on the left and right, and in its open bottom. */
export const ENGINE_SLOTS: readonly EngineSlotName[] = ENGINE_GAUGE_SLOTS;
/** An engine tile's corner values, outside the RPM arc. */
export const ENGINE_CORNERS: readonly EngineCornerName[] = ENGINE_CORNER_SLOTS;

/** Layout id for a display's own layout (one layout per display). */
export function layoutIdFor(deviceId: string): string {
  return `display-${deviceId.toLowerCase().replace(/[^a-z0-9_-]/g, '')}`;
}

/** A new, empty layout for a display. Invalid until it has a tile (EMPTY_PAGE). */
export function newLayoutFor(device: DeviceRef): Layout {
  return {
    version: 1,
    id: layoutIdFor(device.id),
    ...(device.name ? { name: device.name } : {}),
    theme: 'day',
    pages: [{ kind: 'grid', id: 'main', title: 'Main', grid: { cols: 2, rows: 2 }, tiles: [] }],
  };
}

/** Page `index` if it is a grid page. */
export function gridPage(layout: Layout, index: number): GridPage | undefined {
  const p = layout.pages[index];
  return p?.kind === 'grid' ? p : undefined;
}

function withPage(layout: Layout, index: number, update: (page: Page) => Page): Layout {
  const p = layout.pages[index];
  if (!p) return layout;
  const pages = [...layout.pages];
  pages[index] = update(p);
  return { ...layout, pages };
}

function withGrid(layout: Layout, index: number, update: (page: GridPage) => GridPage): Layout {
  return withPage(layout, index, (p) => (p.kind === 'grid' ? update(p) : p));
}

/** Tiles of a page (none for chart pages). */
export function pageTiles(page: Page | undefined): Tile[] {
  return page?.kind === 'grid' ? page.tiles : [];
}

/** Apply `update` to wind-rose tile `id` on page `index`; other tiles are left alone. */
function withRose(
  layout: Layout,
  index: number,
  id: string,
  update: (tile: WindRoseTile) => WindRoseTile,
): Layout {
  return withGrid(layout, index, (p) => ({
    ...p,
    tiles: p.tiles.map((t) => (t.id === id && t.type === 'wind_rose' ? update(t) : t)),
  }));
}

/** A heading tape's settings with the defaults filled in (HEADING_TAPE_DEFAULTS). */
export function headingTapeSettings(tile: HeadingTapeTile): {
  span: number;
  markers: HeadingTapeMarker[];
  headingPath: string;
  paths: Record<HeadingTapeMarker, string>;
} {
  const d = HEADING_TAPE_DEFAULTS;
  const c = tile.config ?? {};
  return {
    span: tile.span ?? d.span,
    markers: HEADING_TAPE_MARKERS.filter((m) => (tile.markers ?? d.markers).includes(m)),
    headingPath: c.headingPath ?? d.headingPath,
    paths: {
      cog: c.cogPath ?? d.cogPath,
      bearing: c.bearingPath ?? d.bearingPath,
      target: c.targetPath ?? d.targetPath,
    },
  };
}

/** The chart config keys a chart follows: position and heading, the anchor's, the course's. */
export function chartPathKeys(tile: ChartTile) {
  const anchor = tile.anchor ?? CHART_DEFAULTS.anchor;
  const route = tile.route ?? CHART_DEFAULTS.route;
  return [
    ...CHART_PATH_KEYS,
    ...(anchor ? CHART_ANCHOR_PATH_KEYS : []),
    ...(route ? CHART_ROUTE_PATH_KEYS : []),
  ];
}

/** The paths a chart follows (chartPathKeys, defaults filled in). */
function chartPaths(tile: ChartTile): string[] {
  const c = { ...CHART_DEFAULTS, ...tile.config };
  return chartPathKeys(tile).map((k) => c[k]);
}

/** SignalK paths a tile shows (what the live preview subscribes to). */
export function tilePaths(tile: Tile): string[] {
  if (tile.type === 'autopilot') {
    // The adjust path is only written to, never shown.
    const cfg = { ...AUTOPILOT_DEFAULTS, ...tile.config };
    return [cfg.statePath, cfg.targetPath, cfg.headingPath];
  }
  if (tile.type === 'position') return [tile.path ?? POSITION_DEFAULTS.path];
  if (tile.type === 'clock') return []; // the display's own clock
  if (tile.type === 'forecast') return []; // the plugin's forecast (ADR-0055)
  // The plugin's tide (ADR-0057); the tile follows only its keel's depth and speed (ADR-0058).
  if (tile.type === 'tide')
    return tile.depth ? [tile.depth, ...(tile.speed ? [tile.speed] : [])] : [];
  // The display reads the alarm banner's table; the preview follows the notifications under it.
  if (tile.type === 'alarms') return [`${tile.prefix ?? ALARMS_DEFAULTS.prefix}.*`];
  if (tile.type === 'chart') return chartPaths(tile);
  if (tile.type === 'heading_tape') {
    const t = headingTapeSettings(tile);
    return [t.headingPath, ...t.markers.map((m) => t.paths[m])];
  }
  if (tile.type === 'engine') return [tile.path, ...Object.values(tile.slots).map((s) => s.path)];
  if (tile.type === 'battery') return batteryPaths(tile);
  if (tile.type === 'tank')
    return [
      tile.path,
      ...(tile.volume ? [tile.volume.path] : []),
      ...(tile.capacityPath ? [tile.capacityPath] : []),
    ];
  if (tile.type === 'performance' || tile.type === 'tack') return sailingPaths(tile);
  // signalk-racer's (ADR-0063): the preview follows its countdown and line.
  if (tile.type === 'race_timer') return Object.values(RACE_PATHS);
  if (tile.type === 'weather') return weatherPaths(tile);
  if (tile.type === 'hvac') return hvacPathRefs(tile).map((r) => r.path);
  if (tile.type !== 'wind_rose') return [tile.path];
  const cfg = { ...WIND_ROSE_DEFAULTS, ...tile.config };
  return [
    cfg.apparentAngle,
    cfg.trueDirection,
    cfg.heading,
    ...Object.values(tile.slots).map((s) => s.path),
  ];
}

function overlaps(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

/** Whether `rect` lies inside the grid and overlaps no tile except `ignoreId`. */
export function fits(page: GridPage, rect: Rect, ignoreId?: string): boolean {
  if (rect.x < 0 || rect.y < 0 || rect.w < 1 || rect.h < 1) return false;
  if (rect.x + rect.w > page.grid.cols || rect.y + rect.h > page.grid.rows) return false;
  return page.tiles.every((t) => t.id === ignoreId || !overlaps(rect, t));
}

/** First free 1x1 cell, row by row. */
export function firstFreeCell(page: GridPage): { x: number; y: number } | null {
  for (let y = 0; y < page.grid.rows; y++)
    for (let x = 0; x < page.grid.cols; x++) if (fits(page, { x, y, w: 1, h: 1 })) return { x, y };
  return null;
}

function usedIds(layout: Layout): Set<string> {
  return new Set(layout.pages.flatMap((p) => [p.id, ...pageTiles(p).map((t) => t.id)]));
}

function nextId(used: Set<string>, prefix: string): string {
  for (let n = 1; ; n++) if (!used.has(`${prefix}-${n}`)) return `${prefix}-${n}`;
}

/** Defaults for a new tile of each type; the path starts empty (the editor asks for one). */
function newTile(
  type: TileType,
  id: string,
  at: { x: number; y: number },
  opts: AddTileOptions,
): Tile {
  const place = { id, x: at.x, y: at.y, w: 1, h: 1 };
  switch (type) {
    case 'gauge':
      return { type, ...place, path: '', min: 0, max: 100 };
    case 'bar':
      return { type, ...place, path: '', min: 0, max: 100 };
    case 'switch':
      // The whole tile as a button with a status LED (ADR-0065); `toggle` is the older look.
      return { type, ...place, path: '', style: 'button' };
    case 'position':
      // navigation.position by default, so it shows the boat's position at once.
      return { type, ...place, label: 'Position' };
    case 'wind_rose':
      return { type, ...place, slots: {} };
    case 'autopilot':
      return { type, ...place };
    case 'graph':
      return { type, ...place, path: '' };
    case 'heading_tape':
      return { type, ...place };
    case 'clock':
      return { type, ...place, show: 'both' };
    case 'alarms':
      return { type, ...place };
    case 'battery':
      // SignalK's paths of the first battery the server has, so it shows something at once.
      return {
        type,
        ...place,
        ...(structuredClone(batteryDefaults(opts.batteryId ?? 'house')) as Omit<
          BatteryTile,
          'type' | keyof Rect | 'id'
        >),
      };
    case 'tank': {
      // SignalK's paths of the first tank the server has, so it shows something at once.
      const tank = opts.tank ?? { fluid: 'freshWater', id: '0' };
      return {
        type,
        ...place,
        ...(structuredClone(tankDefaults(tank.fluid, tank.id)) as Omit<
          TankTile,
          'type' | keyof Rect | 'id'
        >),
      };
    }
    case 'weather':
      // A forecast plugin's paths when the server has them (openmeteo-signalk), else the boat's sensors.
      return {
        type,
        ...place,
        ...(structuredClone(
          opts.weatherForecast ? weatherForecastDefaults() : weatherSensorDefaults(),
        ) as Omit<WeatherTile, 'type' | keyof Rect | 'id'>),
      };
    case 'forecast':
      return { type, ...place, label: FORECAST_DEFAULTS.label };
    case 'tide':
      return { type, ...place, label: TIDE_DEFAULTS.label };
    case 'performance':
    case 'tack':
      // A polar plugin's paths and the course API's (ADR-0062), so they show something at once.
      return { type, ...place };
    case 'race_timer':
      // signalk-racer's paths, the same on every boat (ADR-0063): nothing to set.
      return { type, ...place };
    case 'hvac':
      // The diesel heater's paths when the server has them (ADR-0053), else a power path to pick.
      return opts.hvacHeater
        ? {
            type,
            ...place,
            ...(structuredClone(hvacHeaterDefaults()) as Omit<
              HvacTile,
              'type' | keyof Rect | 'id'
            >),
          }
        : { type, ...place, label: 'Heating', powerPath: '' };
    case 'chart':
      // The chart starts unset: the validator asks for one until it is picked.
      return { type, ...place, chart: '' };
    case 'engine':
      // The legacy engine screen's values (propulsion.p0), so it shows something at once.
      return {
        type,
        ...place,
        ...(structuredClone(ENGINE_DEFAULTS) as Omit<EngineTile, 'type' | keyof Rect | 'id'>),
      };
    default:
      return { type: 'value', ...place, path: '' };
  }
}

/**
 * What a new tile can start from: the battery a battery tile shows (else "house"); whether an
 * hvac tile starts from the diesel heater's paths (the server has them).
 */
export interface AddTileOptions {
  batteryId?: string;
  /** Tank: the tank it shows (tanks.<fluid>.<id>), else fresh water 0. */
  tank?: TankRef;
  /** Weather: the server has a forecast under environment.forecast (hasWeatherForecast). */
  weatherForecast?: boolean;
  hvacHeater?: boolean;
}

/**
 * Add a tile to page `index` at `at` (or the first free cell). Tiles are 1x1, except wind
 * roses, autopilots, charts, engines, alarms and weather, which take 2x2, forecasts, which take
 * 3x1 (else 2x1), and positions, graphs, heading tapes, batteries and tides, which take 2x1, when that
 * fits there.
 */
export function addTile(
  layout: Layout,
  index: number,
  type: TileType,
  at?: { x: number; y: number },
  opts: AddTileOptions = {},
): { layout: Layout; id: string } | null {
  const page = gridPage(layout, index);
  if (!page) return null;
  const cell = at && fits(page, { ...at, w: 1, h: 1 }) ? at : at ? null : firstFreeCell(page);
  if (!cell) return null;
  const prefix =
    type === 'wind_rose'
      ? 'rose'
      : type === 'autopilot'
        ? 'pilot'
        : type === 'position'
          ? 'pos'
          : type === 'graph'
            ? 'graph'
            : type === 'heading_tape'
              ? 'tape'
              : type === 'clock'
                ? 'clock'
                : type === 'chart'
                  ? 'chart'
                  : type === 'engine'
                    ? 'engine'
                    : type === 'alarms'
                      ? 'alarms'
                      : type === 'battery'
                        ? 'battery'
                        : type === 'tank'
                          ? 'tank'
                          : type === 'weather'
                            ? 'weather'
                            : type === 'forecast'
                              ? 'forecast'
                              : type === 'tide'
                                ? 'tide'
                                : type === 'performance'
                                  ? 'perf'
                                  : type === 'tack'
                                    ? 'tack'
                                    : type === 'hvac'
                                      ? 'hvac'
                                      : type === 'race_timer'
                                        ? 'race'
                                        : 'tile';
  const id = nextId(usedIds(layout), prefix);
  const tile = newTile(type, id, cell, opts);
  const big =
    type === 'wind_rose' ||
    type === 'autopilot' ||
    type === 'chart' ||
    type === 'engine' ||
    type === 'alarms' ||
    type === 'weather' ||
    type === 'hvac' ||
    type === 'race_timer';
  if (big && fits(page, { ...cell, w: 2, h: 2 })) {
    tile.w = 2;
    tile.h = 2;
  } else if (
    (type === 'performance' || type === 'tack' || type === 'tank') &&
    fits(page, { ...cell, w: 1, h: 2 })
  ) {
    tile.h = 2; // a big value over rows of text, or a tank's column, reads better tall
  } else if (type === 'forecast' && fits(page, { ...cell, w: 3, h: 1 })) {
    tile.w = 3; // a row of days
  } else if (
    (type === 'position' ||
      type === 'graph' ||
      type === 'heading_tape' ||
      type === 'battery' ||
      type === 'forecast' ||
      type === 'tide') &&
    fits(page, { ...cell, w: 2, h: 1 })
  ) {
    tile.w = 2; // two text lines, a time axis, a compass strip or a battery read better wide
  }
  return {
    id,
    layout: withGrid(layout, index, (p) => ({ ...p, tiles: [...p.tiles, tile] })),
  };
}

function placeTile(layout: Layout, index: number, id: string, rect: Rect): Layout | null {
  const page = gridPage(layout, index);
  if (!page || !page.tiles.some((t) => t.id === id) || !fits(page, rect, id)) return null;
  return withGrid(layout, index, (p) => ({
    ...p,
    tiles: p.tiles.map((t) => (t.id === id ? { ...t, ...rect } : t)),
  }));
}

export function moveTile(
  layout: Layout,
  index: number,
  id: string,
  x: number,
  y: number,
): Layout | null {
  const t = gridPage(layout, index)?.tiles.find((tile) => tile.id === id);
  return t ? placeTile(layout, index, id, { x, y, w: t.w, h: t.h }) : null;
}

export function resizeTile(
  layout: Layout,
  index: number,
  id: string,
  w: number,
  h: number,
): Layout | null {
  const t = gridPage(layout, index)?.tiles.find((tile) => tile.id === id);
  return t ? placeTile(layout, index, id, { x: t.x, y: t.y, w, h }) : null;
}

export function removeTile(layout: Layout, index: number, id: string): Layout {
  return withGrid(layout, index, (p) => ({ ...p, tiles: p.tiles.filter((t) => t.id !== id) }));
}

/** Merge `patch` into `target`; undefined values remove the field (e.g. clearing the unit). */
function merge<T>(target: T, patch: Record<string, unknown>): T {
  const next: Record<string, unknown> = { ...(target as Record<string, unknown>), ...patch };
  for (const [k, v] of Object.entries(patch)) if (v === undefined) delete next[k];
  return next as T;
}

/** Merge settings into a tile. Undefined values remove the field. */
export function updateTile(
  layout: Layout,
  index: number,
  id: string,
  patch: Record<string, unknown>,
): Layout {
  return withGrid(layout, index, (p) => ({
    ...p,
    tiles: p.tiles.map((t) => (t.id === id ? merge(t, patch) : t)),
  }));
}

/** Change the grid size. Tiles that no longer fit stay, and are reported by the validator. */
export function setGrid(layout: Layout, index: number, cols: number, rows: number): Layout {
  return withGrid(layout, index, (p) => ({ ...p, grid: { cols, rows } }));
}

// ---- pages ----

export type NewPageKind = 'grid' | 'wind_rose' | 'autopilot' | 'chart';

/**
 * Insert a new page after `after` (default: at the end). Returns the new page's index.
 * A wind rose, autopilot or chart page is a 1x1 grid with one such tile filling the screen.
 */
export function addPage(
  layout: Layout,
  kind: NewPageKind,
  after = layout.pages.length - 1,
): { layout: Layout; index: number } {
  const used = usedIds(layout);
  if (kind === 'grid') {
    const page: Page = {
      kind: 'grid',
      id: nextId(used, 'page'),
      title: 'Page',
      grid: { cols: 2, rows: 2 },
      tiles: [],
    };
    return insertPages(layout, [page], after);
  }
  const names = {
    wind_rose: { id: 'wind', suffix: 'rose', title: 'Wind' },
    autopilot: { id: 'pilot', suffix: 'ap', title: 'Autopilot' },
    chart: { id: 'chart', suffix: 'map', title: 'Chart' },
  }[kind];
  const id = nextId(used, names.id);
  used.add(id);
  const tileId = used.has(`${id}-${names.suffix}`)
    ? nextId(used, `${id}-${names.suffix}`)
    : `${id}-${names.suffix}`;
  const place = { id: tileId, x: 0, y: 0, w: 1, h: 1 };
  const tile: Tile =
    kind === 'wind_rose'
      ? { type: 'wind_rose', ...place, config: { showTrueWind: true }, slots: {} }
      : kind === 'chart'
        ? { type: 'chart', ...place, chart: '' }
        : { type: 'autopilot', ...place };
  const page: Page = {
    kind: 'grid',
    id,
    title: names.title,
    grid: { cols: 1, rows: 1 },
    tiles: [tile],
  };
  return insertPages(layout, [page], after);
}

function insertPages(
  layout: Layout,
  pages: Page[],
  after: number,
): { layout: Layout; index: number } {
  const at = Math.max(0, Math.min(layout.pages.length, after + 1));
  const next = [...layout.pages];
  next.splice(at, 0, ...pages);
  return { layout: { ...layout, pages: next }, index: at };
}

/**
 * Copy the pages of a starter layout in after `after`, renaming any page or tile id that is
 * already taken. Returns the index of the first inserted page.
 */
export function addTemplatePages(
  layout: Layout,
  template: Layout,
  after = layout.pages.length - 1,
): { layout: Layout; index: number } {
  const used = usedIds(layout);
  const claim = (id: string) => {
    const free = used.has(id) ? nextId(used, id) : id;
    used.add(free);
    return free;
  };
  const pages = template.pages.map((p): Page =>
    p.kind === 'grid'
      ? { ...p, id: claim(p.id), tiles: p.tiles.map((t) => ({ ...t, id: claim(t.id) })) }
      : { ...p, id: claim(p.id) },
  );
  return insertPages(layout, pages, after);
}

/** Replace all pages (and the theme) with the template's; the layout keeps its id and name. */
export function applyTemplate(layout: Layout, template: Layout): Layout {
  return withValidStartPage({
    ...layout,
    theme: template.theme,
    pages: structuredClone(template.pages),
  });
}

/** Remove a page; the last page cannot be removed (a layout needs one). */
export function removePage(layout: Layout, index: number): Layout | null {
  if (layout.pages.length <= 1 || !layout.pages[index]) return null;
  return withValidStartPage({ ...layout, pages: layout.pages.filter((_, i) => i !== index) });
}

/**
 * Change display settings (ADR-0015). `undefined` removes a field (the display's default
 * applies); a settings block with nothing left is removed, so the layout stays as it was.
 */
/** A settings patch: the nested groups (brightness, sound) merge field by field. */
export type SettingsPatch = Omit<Partial<Settings>, 'brightness' | 'sound'> & {
  brightness?: Partial<NonNullable<Settings['brightness']>>;
  sound?: Partial<NonNullable<Settings['sound']>>;
};

export function updateSettings(layout: Layout, patch: SettingsPatch): Layout {
  const merged: Record<string, unknown> = { ...layout.settings, ...patch };
  for (const group of ['brightness', 'sound'] as const) {
    if (!patch[group]) continue;
    const g: Record<string, unknown> = { ...layout.settings?.[group], ...patch[group] };
    for (const k of Object.keys(g)) if (g[k] === undefined) delete g[k];
    merged[group] = Object.keys(g).length > 0 ? g : undefined;
  }
  for (const k of Object.keys(merged)) if (merged[k] === undefined) delete merged[k];
  const { settings: _old, ...rest } = layout;
  void _old;
  return Object.keys(merged).length > 0 ? { ...rest, settings: merged as Settings } : rest;
}

/** settings.timeZone for IANA zone `name` (ADR-0024): its POSIX rule as of this year. */
export function timeZoneSetting(name: string): NonNullable<Settings['timeZone']> {
  return { name, posix: posixTz(name, new Date().getUTCFullYear()) };
}

/** This computer's IANA zone, or undefined when the browser doesn't say. */
export function browserTimeZone(): string | undefined {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return zone && zone !== 'UTC' && /^[A-Za-z0-9_+/-]{1,64}$/.test(zone) ? zone : undefined;
  } catch {
    return undefined;
  }
}

/** The layout with this computer's time zone if it has none yet (when its first clock is added). */
export function withBrowserTimeZone(layout: Layout): Layout {
  const zone = browserTimeZone();
  if (layout.settings?.timeZone || zone === undefined) return layout;
  return updateSettings(layout, { timeZone: timeZoneSetting(zone) });
}

/** Drop a start page that is no longer a page of the layout (it would be UNKNOWN_PAGE). */
export function withValidStartPage(layout: Layout): Layout {
  const start = layout.settings?.startPage;
  if (start === undefined || layout.pages.some((p) => p.id === start)) return layout;
  return updateSettings(layout, { startPage: undefined });
}

/** Move a page by `delta` places; null at either end. */
export function movePage(layout: Layout, index: number, delta: number): Layout | null {
  const to = index + delta;
  if (!layout.pages[index] || to < 0 || to >= layout.pages.length) return null;
  const pages = [...layout.pages];
  const [p] = pages.splice(index, 1);
  pages.splice(to, 0, p as Page);
  return { ...layout, pages };
}

/** Set the title shown in the display's footer; empty removes it (the id is shown). */
export function renamePage(layout: Layout, index: number, title: string): Layout {
  return withPage(layout, index, (p) => merge(p, { title: title || undefined }));
}

/**
 * Change chart tile `id`: `chart`, `zoom` and `anchor` at the top, path overrides under
 * `config`. Undefined values fall back to the defaults; an empty config is removed.
 */
export function updateChartTile(
  layout: Layout,
  index: number,
  id: string,
  patch: {
    chart?: string;
    zoom?: number;
    anchor?: boolean;
    route?: boolean;
    orientation?: ChartTile['orientation'];
    config?: Record<string, unknown>;
  },
): Layout {
  return withGrid(layout, index, (p) => ({
    ...p,
    tiles: p.tiles.map((t) => {
      if (t.id !== id || t.type !== 'chart') return t;
      const { config, ...top } = patch;
      let next = merge(t, top);
      if (config) {
        const c = merge<Record<string, unknown>>(next.config ?? {}, config);
        next =
          Object.keys(c).length > 0 ? { ...next, config: c } : merge(next, { config: undefined });
      }
      return next;
    }),
  }));
}

/** Merge into a slot of wind-rose tile `id`; `null` empties the slot. New slots start without a path. */
export function updateSlot(
  layout: Layout,
  index: number,
  id: string,
  slot: SlotName,
  patch: Record<string, unknown> | null,
): Layout {
  return withRose(layout, index, id, (t) => {
    const slots = { ...t.slots };
    if (patch === null) delete slots[slot];
    else slots[slot] = merge<DataItem>(slots[slot] ?? { path: '' }, patch);
    // An emptied slot records nothing any more: drop it from the history list too.
    return patch === null ? withHistory({ ...t, slots }, slot, false) : { ...t, slots };
  });
}

/**
 * Merge into a slot of engine tile `id`; `null` empties the slot. A new gauge starts as the
 * default for that place (ENGINE_DEFAULTS), so it has a sensible range and icon; a new corner
 * value starts without a path, as a wind rose's.
 */
export function updateEngineSlot(
  layout: Layout,
  index: number,
  id: string,
  slot: EngineSlotName | EngineCornerName,
  patch: Record<string, unknown> | null,
): Layout {
  return withGrid(layout, index, (p) => ({
    ...p,
    tiles: p.tiles.map((t) => {
      if (t.id !== id || t.type !== 'engine') return t;
      const slots = { ...t.slots };
      if (patch === null) delete slots[slot];
      else if (isEngineCorner(slot))
        slots[slot] = merge<DataItem>(slots[slot] ?? { path: '' }, patch);
      else
        slots[slot] = merge<EngineSlot>(
          slots[slot] ?? (structuredClone(ENGINE_DEFAULTS.slots[slot]) as EngineSlot),
          patch,
        );
      return { ...t, slots };
    }),
  }));
}

export function isEngineCorner(slot: string): slot is EngineCornerName {
  return (ENGINE_CORNERS as readonly string[]).includes(slot);
}

// ---- battery tiles (ADR-0046) ----

/** A weather tile's single values, in the drawer's order (its details are a list). */
export const WEATHER_VALUES = ['temperature', 'low', 'high', 'wind', 'gust'] as const;
export type WeatherValueName = (typeof WEATHER_VALUES)[number];
/** A weather tile's text paths. */
export const WEATHER_TEXT_PATHS = [
  'conditionPath',
  'descriptionPath',
  'windDirectionPath',
] as const;

/** The paths a weather tile follows. */
function weatherPaths(tile: WeatherTile): string[] {
  return [
    ...WEATHER_TEXT_PATHS.map((k) => tile[k]),
    ...WEATHER_VALUES.map((n) => tile[n]?.path),
    ...(tile.details ?? []).map((d) => d.path),
  ].filter((p): p is string => !!p);
}

/** True when the server publishes a forecast the way openmeteo-signalk does. */
export function hasWeatherForecast(paths: readonly string[]): boolean {
  return paths.includes(`${WEATHER_FORECAST_PATH}.temperature`);
}

/** A battery tile's values besides its state of charge, in the drawer's order. */
export const BATTERY_VALUES = ['voltage', 'current', 'power', 'timeRemaining', 'solar'] as const;
export type BatteryValueName = (typeof BATTERY_VALUES)[number];

/** The paths a battery tile follows. */
function batteryPaths(tile: BatteryTile): string[] {
  return [
    tile.path,
    ...BATTERY_VALUES.flatMap((k) => (tile[k] ? [tile[k].path] : [])),
    ...(tile.chargingModePath ? [tile.chargingModePath] : []),
  ];
}

/** The battery ids the server has (electrical.batteries.<id>.…), sorted. */
export function batteryIds(paths: readonly string[]): string[] {
  const ids = new Set<string>();
  for (const p of paths) {
    const m = /^electrical\.batteries\.([A-Za-z0-9_-]+)\./.exec(p);
    if (m) ids.add(m[1]!);
  }
  return [...ids].sort();
}

/** A battery tile's value `name` merged with `patch`, or removed (null). */
export function updateBatteryValue(
  layout: Layout,
  index: number,
  id: string,
  name: BatteryValueName,
  patch: Record<string, unknown> | null,
): Layout {
  return withGrid(layout, index, (p) => ({
    ...p,
    tiles: p.tiles.map((t) => {
      if (t.id !== id || t.type !== 'battery') return t;
      const next = { ...t };
      if (patch === null) delete next[name];
      else next[name] = merge<DataItem>(t[name] ?? { path: '' }, patch);
      return next;
    }),
  }));
}

/**
 * Point a battery tile at battery `batteryId`: the state of charge and SignalK's standard paths
 * of the values it has (voltage, current, time remaining) move there; units, zones and the other
 * values stay. A label that was the old battery's name becomes the new one's.
 */
export function setBattery(layout: Layout, index: number, id: string, batteryId: string): Layout {
  const d = batteryDefaults(batteryId);
  return withGrid(layout, index, (p) => ({
    ...p,
    tiles: p.tiles.map((t) => {
      if (t.id !== id || t.type !== 'battery') return t;
      const old = /^electrical\.batteries\.([A-Za-z0-9_-]+)\./.exec(t.path)?.[1];
      const next: BatteryTile = { ...t, path: d.path };
      if (!t.label || (old && t.label === batteryDefaults(old).label)) next.label = d.label;
      for (const k of ['voltage', 'current', 'timeRemaining'] as const)
        if (t[k]) next[k] = { ...t[k], path: d[k].path };
      return next;
    }),
  }));
}

// ---- tank tiles (ADR-0067) ----

/** A tank on the server: tanks.<fluid>.<id>. */
export interface TankRef {
  fluid: TankFluid;
  id: string;
}

/** The tanks the server has (tanks.<fluid>.<id>.…, SignalK's fluids only), by fluid then id. */
export function tankRefs(paths: readonly string[]): TankRef[] {
  const seen = new Map<string, TankRef>();
  for (const p of paths) {
    const m = /^tanks\.([A-Za-z]+)\.([A-Za-z0-9_-]+)\./.exec(p);
    if (!m || !(TANK_FLUIDS as readonly string[]).includes(m[1]!)) continue;
    seen.set(`${m[1]}.${m[2]}`, { fluid: m[1] as TankFluid, id: m[2]! });
  }
  return [...seen.values()].sort(
    (a, b) =>
      TANK_FLUIDS.indexOf(a.fluid) - TANK_FLUIDS.indexOf(b.fluid) || a.id.localeCompare(b.id),
  );
}

/** The tank a tile's level path names, if it is one of SignalK's. */
export function tankOf(tile: TankTile): TankRef | undefined {
  return tankRefs([tile.path])[0];
}

/**
 * Point a tank tile at `tank`: its level, volume and capacity move to that tank's standard paths
 * (the volume and capacity only where the tile has them); the fluid follows when the tile had the
 * old tank's; a label that was the old tank's name becomes the new one's; zones that were the old
 * fluid's defaults become the new one's. Units, other zones and the colour stay.
 */
export function setTank(layout: Layout, index: number, id: string, tank: TankRef): Layout {
  const d = tankDefaults(tank.fluid, tank.id);
  return withGrid(layout, index, (p) => ({
    ...p,
    tiles: p.tiles.map((t) => {
      if (t.id !== id || t.type !== 'tank') return t;
      const old = tankOf(t);
      const next: TankTile = { ...t, path: d.path };
      const oldDefaults = old ? tankDefaults(old.fluid, old.id) : undefined;
      if (!t.label || t.label === oldDefaults?.label) next.label = d.label;
      if (!t.fluid || t.fluid === old?.fluid) next.fluid = tank.fluid;
      if (t.volume) next.volume = { ...t.volume, path: d.volume.path };
      if (t.capacityPath) next.capacityPath = d.capacityPath;
      // Zones still the old fluid's defaults become the new one's (waste warns when full, fuel when low).
      if (
        JSON.stringify(t.zones ?? []) === JSON.stringify(tankZones(t.fluid ?? old?.fluid ?? null))
      ) {
        const zones = tankZones(next.fluid ?? null);
        if (zones.length > 0) next.zones = zones;
        else delete next.zones;
      }
      return next;
    }),
  }));
}

// ---- hvac tiles (ADR-0053) ----

/** Whether the server has a diesel heater bridged to SignalK (the heater package's paths). */
export function hasHeater(paths: readonly string[]): boolean {
  return paths.includes(`${HVAC_HEATER_PATH}.on`);
}

/** Every path of an hvac tile with where it is in the tile (for tilePaths and layoutPathRefs). */
function hvacPathRefs(tile: HvacTile): { path: string; at: string[] }[] {
  const refs = [{ path: tile.powerPath, at: ['powerPath'] }];
  if (tile.temperature) refs.push({ path: tile.temperature.path, at: ['temperature', 'path'] });
  if (tile.target) refs.push({ path: tile.target.path, at: ['target', 'path'] });
  if (tile.level) refs.push({ path: tile.level.path, at: ['level', 'path'] });
  if (tile.mode) refs.push({ path: tile.mode.path, at: ['mode', 'path'] });
  if (tile.statusPath) refs.push({ path: tile.statusPath, at: ['statusPath'] });
  return refs;
}

/** `tile` with `name` in its history list or not, in ROSE_HISTORY_KEYS order; [] removes it. */
function withHistory(tile: WindRoseTile, name: RoseHistoryKey, on: boolean): WindRoseTile {
  const names = new Set(tile.history ?? []);
  if (on) names.add(name);
  else names.delete(name);
  const history = ROSE_HISTORY_KEYS.filter((k) => names.has(k));
  return history.length > 0 ? { ...tile, history } : merge(tile, { history: undefined });
}

/** Record a value of wind-rose tile `id` (ADR-0019), or stop recording it. */
export function setRoseHistory(
  layout: Layout,
  index: number,
  id: string,
  name: RoseHistoryKey,
  on: boolean,
): Layout {
  return withRose(layout, index, id, (t) => withHistory(t, name, on));
}

/**
 * Merge into the config of tile `id` (wind rose or autopilot); undefined values fall back to
 * the defaults, and an empty config is removed.
 */
export function setTileConfig(
  layout: Layout,
  index: number,
  id: string,
  patch: Record<string, unknown>,
): Layout {
  return withGrid(layout, index, (p) => ({
    ...p,
    tiles: p.tiles.map((t) => {
      if (
        t.id !== id ||
        (t.type !== 'wind_rose' &&
          t.type !== 'autopilot' &&
          t.type !== 'heading_tape' &&
          t.type !== 'performance' &&
          t.type !== 'tack')
      )
        return t;
      const config = merge<Record<string, unknown>>(t.config ?? {}, patch);
      return Object.keys(config).length > 0
        ? ({ ...t, config } as Tile)
        : merge(t, { config: undefined });
    }),
  }));
}

/** A field of a layout that names a SignalK path: the path it uses (defaults filled in) and where it is. */
export interface PathRef {
  path: string;
  /** Keys from the layout down to the field; objects on the way may not exist yet (a default). */
  at: (string | number)[];
}

const CHART_PATH_KEYS = ['positionPath', 'headingPath', 'cogPath', 'sogPath'] as const;
const CHART_ANCHOR_PATH_KEYS = [
  'anchorPositionPath',
  'anchorRadiusPath',
  'anchorAlarmPath',
] as const;
/** The course paths a chart follows while `route` is on (ADR-0037). */
const CHART_ROUTE_PATH_KEYS = [
  'activeRoutePath',
  'nextPointPath',
  'previousPointPath',
  'distancePath',
] as const;
const AUTOPILOT_PATH_KEYS = ['statePath', 'targetPath', 'adjustPath', 'headingPath'] as const;
const WIND_ROSE_PATH_KEYS = ['apparentAngle', 'trueDirection', 'heading'] as const;
/** A rose's performance paths (ADR-0029), used only while their graphic is on. */
const WIND_ROSE_PERFORMANCE_KEYS = {
  showLaylines: ['beatAngle', 'gybeAngle'],
  showWaypoint: ['waypointBearing'],
  showTarget: ['targetAngle'],
} as const;

/**
 * Every SignalK path the layout uses, read or written, with the defaults it relies on: an
 * imported layout's paths can be checked against this server and replaced (replacePath).
 */
export function layoutPathRefs(layout: Layout): PathRef[] {
  const refs: PathRef[] = [];
  const add = (path: string, ...at: (string | number)[]) => refs.push({ path, at });
  layout.pages.forEach((p, pi) => {
    p.tiles.forEach((t, ti) => {
      const at = ['pages', pi, 'tiles', ti];
      switch (t.type) {
        case 'clock':
          return; // the display's own clock (settings.clockPath below)
        case 'forecast':
          return; // the plugin asks the Weather API for the vessel's position (ADR-0055)
        case 'tide':
          // The plugin asks signalk-tides for the vessel's station (ADR-0057); the keel (ADR-0058).
          if (t.depth) add(t.depth, ...at, 'depth');
          if (t.speed) add(t.speed, ...at, 'speed');
          return;
        case 'alarms':
          return; // every notification under its prefix, not one path
        case 'chart': {
          const c = { ...CHART_DEFAULTS, ...t.config };
          for (const k of chartPathKeys(t)) add(c[k], ...at, 'config', k);
          return;
        }
        case 'position':
          return add(t.path ?? POSITION_DEFAULTS.path, ...at, 'path');
        case 'autopilot': {
          const c = { ...AUTOPILOT_DEFAULTS, ...t.config };
          for (const k of AUTOPILOT_PATH_KEYS) add(c[k], ...at, 'config', k);
          return;
        }
        case 'heading_tape': {
          const s = headingTapeSettings(t);
          add(s.headingPath, ...at, 'config', 'headingPath');
          for (const m of s.markers) add(s.paths[m], ...at, 'config', `${m}Path`);
          return;
        }
        case 'wind_rose': {
          const c = { ...WIND_ROSE_DEFAULTS, ...t.config };
          for (const k of WIND_ROSE_PATH_KEYS) add(c[k], ...at, 'config', k);
          for (const [on, keys] of Object.entries(WIND_ROSE_PERFORMANCE_KEYS))
            if (c[on as keyof typeof WIND_ROSE_PERFORMANCE_KEYS])
              for (const k of keys) add(c[k], ...at, 'config', k);
          for (const [name, slot] of Object.entries(t.slots))
            if (slot) add(slot.path, ...at, 'slots', name, 'path');
          return;
        }
        case 'engine':
          add(t.path, ...at, 'path');
          for (const [name, slot] of Object.entries(t.slots))
            if (slot) add(slot.path, ...at, 'slots', name, 'path');
          return;
        case 'hvac':
          for (const r of hvacPathRefs(t)) add(r.path, ...at, ...r.at);
          return;
        case 'battery':
          add(t.path, ...at, 'path');
          for (const name of BATTERY_VALUES) {
            const item = t[name];
            if (item) add(item.path, ...at, name, 'path');
          }
          if (t.chargingModePath) add(t.chargingModePath, ...at, 'chargingModePath');
          return;
        case 'tank':
          add(t.path, ...at, 'path');
          if (t.volume) add(t.volume.path, ...at, 'volume', 'path');
          if (t.capacityPath) add(t.capacityPath, ...at, 'capacityPath');
          return;
        case 'performance':
        case 'tack':
          for (const [k, path] of Object.entries(sailingPathConfig(t)))
            add(path, ...at, 'config', k);
          return;
        case 'race_timer':
          return; // signalk-racer's paths, not the layout's (ADR-0063)
        case 'weather':
          for (const k of WEATHER_TEXT_PATHS) {
            const p = t[k];
            if (p) add(p, ...at, k);
          }
          for (const name of WEATHER_VALUES) {
            const item = t[name];
            if (item) add(item.path, ...at, name, 'path');
          }
          (t.details ?? []).forEach((d, i) => add(d.path, ...at, 'details', i, 'path'));
          return;
        default:
          return add(t.path, ...at, 'path');
      }
    });
  });
  const s = layout.settings;
  if (s?.autoTheme === 'sun')
    add(s.autoThemePath ?? SETTINGS_DEFAULTS.autoThemePath, 'settings', 'autoThemePath');
  const clocks = layout.pages.some((p) => pageTiles(p).some((t) => t.type === 'clock'));
  if (clocks || (s?.screenSaver ?? 'off') !== 'off')
    add(s?.clockPath ?? SETTINGS_DEFAULTS.clockPath, 'settings', 'clockPath');
  return refs.filter((r) => r.path !== ''); // a new tile has no path yet
}

/** Every use of path `from` becomes `to`; where a default was used, the field is written. */
export function replacePath(layout: Layout, from: string, to: string): Layout {
  const next = structuredClone(layout) as unknown as Record<string | number, unknown>;
  for (const ref of layoutPathRefs(layout)) {
    if (ref.path !== from) continue;
    let o = next;
    for (const k of ref.at.slice(0, -1)) {
      o[k] ??= {};
      o = o[k] as Record<string | number, unknown>;
    }
    o[ref.at[ref.at.length - 1]!] = to;
  }
  return next as unknown as Layout;
}

/** Chart tiles showing chart `from` show `to`. */
export function replaceChart(layout: Layout, from: string, to: string): Layout {
  return {
    ...layout,
    pages: layout.pages.map((p) => ({
      ...p,
      tiles: p.tiles.map((t) => (t.type === 'chart' && t.chart === from ? { ...t, chart: to } : t)),
    })),
  };
}

/** The charts a layout shows, one entry per chart tile. */
export function layoutCharts(layout: Layout): string[] {
  return layout.pages.flatMap((p) => p.tiles.flatMap((t) => (t.type === 'chart' ? [t.chart] : [])));
}

/** What a validation error points at (e.g. "/pages/0/tiles/2/label"). */
export interface ProblemTarget {
  page: number;
  tileId?: string;
  slot?: SlotName | EngineSlotName;
}

export function targetForPointer(layout: Layout, pointer: string): ProblemTarget | undefined {
  const m = /^\/pages\/(\d+)(?:\/tiles\/(\d+)(?:\/slots\/([^/]+))?)?(\/|$)/.exec(pointer);
  if (!m) return undefined;
  const index = Number(m[1]);
  const page = layout.pages[index];
  if (!page) return undefined;
  if (m[2] === undefined) return { page: index };
  const tileId = pageTiles(page)[Number(m[2])]?.id;
  const slot = ([...WIND_ROSE_SLOTS, ...ENGINE_SLOTS] as readonly string[]).includes(m[3] ?? '')
    ? (m[3] as SlotName | EngineSlotName)
    : undefined;
  return { page: index, tileId, ...(slot ? { slot } : {}) };
}

// ---- performance and tack tiles (ADR-0062) ----

const PERFORMANCE_PATH_KEYS = Object.keys(
  PERFORMANCE_DEFAULTS,
) as (keyof typeof PERFORMANCE_DEFAULTS)[];
const TACK_PATH_KEYS = [
  'heading',
  'trueDirection',
  'beatAngle',
  'gybeAngle',
  'waypointBearing',
  'waypointDistance',
  'speedOverGround',
] as const;

/** A performance or tack tile's paths by config key, with the defaults filled in. */
export function sailingPathConfig(tile: PerformanceTile | TackTile): Record<string, string> {
  if (tile.type === 'performance') {
    const c = { ...PERFORMANCE_DEFAULTS, ...tile.config };
    return Object.fromEntries(PERFORMANCE_PATH_KEYS.map((k) => [k, c[k]]));
  }
  const c = { ...TACK_DEFAULTS, ...tile.config };
  return Object.fromEntries(TACK_PATH_KEYS.map((k) => [k, c[k]]));
}

/** The paths a performance or tack tile follows. */
function sailingPaths(tile: PerformanceTile | TackTile): string[] {
  return Object.values(sailingPathConfig(tile));
}

// ESPHelm editor: pick a display, edit the pages of its layout with live values (grids of
// tiles; wind roses are tiles with centre slots), Save & send. One layout per display (created
// on first save).
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  DEFAULT_DIGIT_FONT_LINE_HEIGHTS,
  DEFAULT_FONT_LINE_HEIGHTS,
  ALARMS_FIT,
  weatherRows,
  type WeatherTile,
  CHART_DEFAULTS,
  CHART_FIT,
  GRAPH_FIT,
  HVAC_FIT,
  TEMPLATES,
  TILE_TYPES,
  historyCount,
  routeId,
  validateLayout,
  type ChartTile,
  type CustomDemo,
  type Layout,
  type EngineSlotName,
  type Page,
  type Tile,
  type TileType,
} from '@esphelm/schema';
import { ServerHistoryContext, useServerHistoryStore } from './serverHistory';
import { ServerForecastContext, useServerForecastStore } from './serverForecast';
import { ServerTideContext, useServerTideStore } from './serverTide';
import { ApiError, createApi, orderDevices, type Api, type ChartInfo, type Device, type PathInfo } from './api';
import type { SignalkDevice } from './access';
import { formatValue } from './format';
import { createLiveSource, type LiveSource } from './live';
import {
  addPage,
  addTemplatePages,
  addTile,
  applyTemplate,
  layoutIdFor,
  replaceChart,
  replacePath,
  moveTile,
  movePage,
  newLayoutFor,
  removePage,
  removeTile,
  renamePage,
  resizeTile,
  setGrid,
  setRoseHistory,
  setTileConfig,
  targetForPointer,
  tilePaths,
  pageTiles,
  updateChartTile,
  updateSettings,
  withBrowserTimeZone,
  updateSlot,
  updateEngineSlot,
  batteryIds,
  hasWeatherForecast,
  hasHeater,
  setBattery,
  setTank,
  tankRefs,
  updateBatteryValue,
  updateTile,
  type SlotName,
} from './layoutOps';
import { screenShape, shownSize } from './rotation';
import { SettingsDrawer } from './components/SettingsDrawer';
import { GridCanvas, type NewTileDrag } from './components/GridCanvas';
import { DisplayCanvas, type CanvasState } from './components/DisplayCanvas';
import { pickModule } from './preview/displayPreview';
import { capturePage, composePicture, downloadCanvas, pictureFileName, type PicturePage } from './picture';
import { LayoutBar } from './components/LayoutBar';
import { PageTabs, pageWidgets } from './components/PageTabs';
import { ImportConfirm, RemapDialog } from './components/ShareDialogs';
import { IMPORT_MAX_BYTES, IMPORT_TOO_LARGE, exportFile, missingRefs, parseImport, type MissingRef } from './share';
import { FooterPreview, alarmsFit } from './components/Previews';
import { DeviceList, TileLibrary } from './components/Sidebar';
import { FirmwareDialog } from './components/FirmwareDialog';
import { ChartDrawer, SLOT_TITLES, TileDrawer } from './components/TileDrawer';
import {
  AUTOPILOT_TIER_TEXT,
  ROSE_TIER_TEXT,
  autopilotTier,
  hvacControls,
  roseTier,
  tilePixels,
  valueTextSize,
} from './sizing';

export type Theme = 'light' | 'dark' | 'night';

/** The selected tile, and for a wind rose optionally one of its slots. */
interface Selection {
  id: string;
  slot?: SlotName | EngineSlotName;
}

/** SignalK paths a page shows (what the live preview subscribes to). */
function pagePaths(page: Page | undefined): string[] {
  if (!page) return [];
  return page.tiles.flatMap(tilePaths).filter(Boolean);
}

interface Status {
  kind: 'info' | 'ok' | 'error';
  text: string;
}

function initialTheme(): Theme {
  try {
    const saved = localStorage.getItem('esphelm.theme');
    if (saved === 'light' || saved === 'dark' || saved === 'night') return saved;
  } catch {
    // storage unavailable
  }
  return typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches
    ? 'dark'
    : 'light';
}

/** The display theme button's text: a mono display has black on white and inverted. */
function themeLabel(theme: Layout['theme'], mono: boolean): string {
  if (mono) return theme === 'day' ? 'Plain' : 'Inverted';
  return theme === 'day' ? 'Day' : theme === 'dark' ? 'Dark' : 'Night';
}

export function App(props: { api?: Api; live?: () => LiveSource }) {
  const api = useMemo(() => props.api ?? createApi(), [props.api]);
  // The boat's history for the graph and history previews (ADR-0052).
  const serverHistory = useServerHistoryStore(api);
  const [theme, setTheme] = useState<Theme>(initialTheme);
  const [devices, setDevices] = useState<Device[]>([]);
  // SignalK's approved devices (ADR-0044); null while unknown or unreadable (security off).
  const [access, setAccess] = useState<Map<string, SignalkDevice> | null>(null);
  const [paths, setPaths] = useState<PathInfo[]>([]);
  const serverZones = useMemo(() => new Map(paths.map((p) => [p.path, p.zones])), [paths]);
  const [catalog, setCatalog] = useState<string[]>(Object.keys(TILE_TYPES));
  const [charts, setCharts] = useState<ChartInfo[]>([]);
  const [deviceId, setDeviceId] = useState<string | undefined>();
  const [layout, setLayout] = useState<Layout | null>(null);
  const [savedJson, setSavedJson] = useState<string>('');
  const [pageIndex, setPageIndex] = useState(0);
  const [selection, setSelection] = useState<Selection | undefined>();
  const [settingsOpen, setSettingsOpen] = useState(false);
  // One drawer at a time: selecting a tile or page closes the display settings.
  useEffect(() => {
    if (selection) setSettingsOpen(false);
  }, [selection]);
  const [values, setValues] = useState<Map<string, unknown>>(new Map());
  const [status, setStatus] = useState<Status | null>(null);
  const [needsLogin, setNeedsLogin] = useState(false);
  const [saving, setSaving] = useState(false);
  const [newTileDrag, setNewTileDrag] = useState<NewTileDrag | null>(null);
  // The display's own drawing of the page (ADR-0048), when a module draws like this display.
  const [canvasState, setCanvasState] = useState<CanvasState>({ kind: 'loading' });
  // The picture of every page (ADR-0066): each canvas state counted, so it can wait for a page.
  const canvasSeq = useRef<{ n: number; state: CanvasState }>({ n: 0, state: { kind: 'loading' } });
  const onCanvasState = useCallback((state: CanvasState) => {
    canvasSeq.current = { n: canvasSeq.current.n + 1, state };
    setCanvasState(state);
  }, []);
  const screenRef = useRef<HTMLDivElement>(null);
  const [picturing, setPicturing] = useState(false);
  // Layout files (ADR-0027): a checked file waiting for "Replace", then what to remap.
  const [pendingImport, setPendingImport] = useState<{ layout: Layout; name: string; unsupported: string[] } | null>(
    null,
  );
  const [remap, setRemap] = useState<MissingRef[] | null>(null);
  const [firmwareOpen, setFirmwareOpen] = useState(false);

  const device = devices.find((d) => d.id === deviceId);

  const fail = useCallback((e: unknown) => {
    if (e instanceof ApiError && e.needsLogin) setNeedsLogin(true);
    setStatus({ kind: 'error', text: e instanceof Error ? e.message : String(e) });
  }, []);

  // SignalK's device list is extra: a failure (security off, an old server) only hides it.
  const loadAccess = useCallback(
    () =>
      api.signalkDevices().then(
        (list) => {
          const next = Array.isArray(list) ? new Map(list.map((d) => [d.clientId, d])) : null;
          setAccess((cur) =>
            JSON.stringify(cur && [...cur]) === JSON.stringify(next && [...next]) ? cur : next,
          );
          return next;
        },
        () => {
          setAccess(null);
          return null;
        },
      ),
    [api],
  );

  const refreshDevices = useCallback(async () => {
    void loadAccess();
    try {
      const list = orderDevices(await api.devices());
      setDevices(list);
      setNeedsLogin(false);
      return list;
    } catch (e) {
      fail(e);
      return [];
    }
  }, [api, fail, loadAccess]);

  // Initial load; paths refresh every 15 s (new sources appear while the editor is open), the
  // displays every 5 s (new displays appear, and a display turned on its Network tab reports its
  // new size in hello, ADR-0028).
  useEffect(() => {
    void refreshDevices().then((list) => {
      // A real display first (an adopted one, else a pending one), a demo display only without.
      if (list.length > 0)
        setDeviceId((cur) => cur ?? list.find((d) => !d.demo && d.state === 'adopted')?.id ?? list[0]?.id);
    });
    api.widgets().then((w) => setCatalog(w.tiles), () => undefined);
    api.charts().then(setCharts, () => undefined);
    const loadPaths = () => api.paths().then(setPaths, () => undefined);
    void loadPaths();
    const pathsTimer = setInterval(loadPaths, 15000);
    const pollDevices = () => {
      void loadAccess();
      return api.devices().then(
        (all) => {
          const list = orderDevices(all);
          setDevices((cur) => (JSON.stringify(cur) === JSON.stringify(list) ? cur : list));
        },
        () => undefined,
      );
    };
    const devicesTimer = setInterval(pollDevices, 5000);
    return () => {
      clearInterval(pathsTimer);
      clearInterval(devicesTimer);
    };
  }, [api, refreshDevices, loadAccess]);

  // Load (or start) the layout of the selected display.
  useEffect(() => {
    setSelection(undefined);
    setPageIndex(0);
    setPendingImport(null);
    setRemap(null);
    if (!device) {
      setLayout(null);
      return;
    }
    let cancelled = false;
    const start = (l: Layout) => {
      if (cancelled) return;
      setLayout(l);
      setSavedJson(device.layoutId ? JSON.stringify(l) : '');
    };
    if (device.layoutId) api.layout(device.layoutId).then(start, (e) => (fail(e), start(newLayoutFor(device))));
    else start(newLayoutFor({ id: device.id, name: device.name }));
    return () => {
      cancelled = true;
    };
    // Reload only when another display (or its assignment) is selected.
  }, [deviceId, device?.layoutId]);

  // Live preview: subscribe to the paths on the page.
  const [live, setLive] = useState<LiveSource | null>(null);
  useEffect(() => {
    const source = (props.live ?? createLiveSource)();
    setLive(source);
    const off = source.onValue((path, value) =>
      setValues((prev) => {
        const next = new Map(prev);
        next.set(path, value);
        return next;
      }),
    );
    return () => {
      off();
      source.close();
    };
  }, [props.live]);
  const index = layout ? Math.min(pageIndex, layout.pages.length - 1) : 0;
  const page = layout?.pages[index];
  const grid = page;
  const shownPaths = useMemo(() => pagePaths(page), [page]);
  useEffect(() => {
    live?.setPaths(shownPaths);
  }, [live, shownPaths]);
  // Until live values arrive, show the server's latest ones.
  const shownValues = useMemo(() => {
    const m = new Map<string, unknown>(paths.map((p) => [p.path, p.value]));
    values.forEach((v, k) => m.set(k, v));
    return m;
  }, [paths, values]);

  // The active route of the page's chart tiles (ADR-0037), as the display gets it.
  const routeChart = page?.tiles.find(
    (t): t is ChartTile => t.type === 'chart' && (t.route ?? CHART_DEFAULTS.route),
  );
  const activeRoute = routeChart
    ? routeId(
        (shownValues.get(routeChart.config?.activeRoutePath ?? CHART_DEFAULTS.activeRoutePath) as
          | { href?: unknown }
          | null
          | undefined)?.href,
      )
    : undefined;
  const [route, setRoute] = useState<{ id: string; points: [number, number, number][] } | undefined>();
  useEffect(() => {
    if (!activeRoute) return;
    let cancelled = false;
    api.route(activeRoute).then(
      (r) => !cancelled && setRoute({ id: activeRoute, points: r.points }),
      () => !cancelled && setRoute(undefined),
    );
    return () => {
      cancelled = true;
    };
  }, [api, activeRoute]);
  const routePoints = activeRoute && route?.id === activeRoute ? route.points : undefined;

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem('esphelm.theme', theme);
    } catch {
      // storage unavailable
    }
  }, [theme]);

  const validation = useMemo(() => (layout ? validateLayout(layout) : null), [layout]);
  // The forecast for forecast tile previews (ADR-0055), asked while the layout has one.
  const hasForecast = useMemo(
    () => !!layout?.pages.some((p) => p.tiles.some((t) => t.type === 'forecast')),
    [layout],
  );
  const serverForecast = useServerForecastStore(api, hasForecast);
  // The tide for tide tile previews (ADR-0057), asked while the layout has one.
  const hasTide = useMemo(
    () => !!layout?.pages.some((p) => p.tiles.some((t) => t.type === 'tide')),
    [layout],
  );
  const serverTide = useServerTideStore(api, hasTide);
  const problems = validation?.errors ?? [];
  const problemTargets = useMemo(
    () => problems.map((p) => ({ problem: p, target: layout ? targetForPointer(layout, p.pointer) : undefined })),
    [problems, layout],
  );
  const problemTileIds = useMemo(
    () =>
      new Set(
        problemTargets.filter((t) => t.target?.page === index && t.target.tileId).map((t) => t.target!.tileId!),
      ),
    [problemTargets, index],
  );
  const supported = useMemo(() => new Set(device?.hello.widgets ?? []), [device]);
  const dirty = layout !== null && JSON.stringify(layout) !== savedJson;

  const edit = (next: Layout | null, failText?: string) => {
    if (next) {
      setLayout(next);
      setStatus(null);
    } else if (failText) {
      setStatus({ kind: 'info', text: failText });
    }
  };

  const add = (type: TileType, at?: { x: number; y: number }) => {
    if (!layout) return;
    const r = addTile(layout, index, type, at, {
      batteryId: batteryIds(paths.map((p) => p.path))[0],
      tank: tankRefs(paths.map((p) => p.path))[0],
      weatherForecast: hasWeatherForecast(paths.map((p) => p.path)),
      hvacHeater: hasHeater(paths.map((p) => p.path)),
    });
    if (!r) return edit(null, 'No free cell there. Make the grid bigger or move a tile.');
    // A first clock gets this computer's time zone, so it shows what the clock on the wall does.
    // Clocks, forecasts ("Today") and tides need the time zone; the browser's is the best first guess.
    edit(type === 'clock' || type === 'forecast' || type === 'tide' ? withBrowserTimeZone(r.layout) : r.layout);
    setSelection({ id: r.id });
  };

  const showPage = (i: number, sel?: Selection) => {
    setPageIndex(i);
    setSelection(sel);
  };

  const template = (id: string) => Object.values(TEMPLATES).find((t) => t.id === id);

  const adopt = async (id: string) => {
    try {
      await api.updateDevice(id, { state: 'adopted' });
      await refreshDevices();
      setDeviceId(id);
      setStatus({ kind: 'ok', text: 'Display adopted. Design its page and press Save & send.' });
    } catch (e) {
      fail(e);
    }
  };

  // Revoke first, then forget: a display removed only from the plugin would say hello again within
  // seconds with its still valid token (ADR-0044).
  const removeDisplay = async (id: string) => {
    const d = devices.find((x) => x.id === id);
    const name = d?.name ?? d?.hello.board ?? id;
    let revoked = true;
    const known = access ?? (await loadAccess());
    if (known) {
      try {
        await api.revokeSignalkAccess(id);
      } catch (e) {
        // 404: SignalK has no such device any more, which is what revoking wants.
        if (!(e instanceof ApiError && e.status === 404)) revoked = false;
      }
    }
    try {
      await api.deleteDevice(id);
    } catch (e) {
      fail(e);
      return;
    }
    setDeviceId((cur) => (cur === id ? undefined : cur));
    await refreshDevices();
    setStatus(
      revoked
        ? { kind: 'ok', text: known ? `Removed ${name}; its SignalK access is revoked.` : `Removed ${name}.` }
        : {
            kind: 'info',
            text: `Removed ${name} from ESPHelm. Its SignalK access could not be revoked: remove it under Security > Devices in SignalK.`,
          },
    );
  };

  const addDemo = async (spec: Partial<CustomDemo>): Promise<boolean> => {
    try {
      const { device: added } = await api.addDemo(spec);
      await refreshDevices();
      setDeviceId(added.id);
      setStatus({ kind: 'ok', text: `Added ${added.name ?? 'the demo display'}.` });
      return true;
    } catch (e) {
      fail(e);
      return false;
    }
  };

  const deleteDemo = async (id: string) => {
    const name = devices.find((x) => x.id === id)?.name ?? 'the demo display';
    try {
      await api.deleteDevice(id);
    } catch (e) {
      fail(e);
      return;
    }
    setDeviceId((cur) => (cur === id ? undefined : cur));
    await refreshDevices();
    setStatus({ kind: 'ok', text: `Deleted ${name}. Its layout is kept under Layouts.` });
  };

  const rename = async (id: string, name: string | null) => {
    try {
      await api.updateDevice(id, { name });
      await refreshDevices();
      setStatus({ kind: 'ok', text: name === null ? 'Name cleared.' : `Renamed to ${name}.` });
    } catch (e) {
      fail(e);
    }
  };

  const save = async () => {
    if (!layout || !device) return;
    setSaving(true);
    try {
      const saved = await api.saveLayout(layout);
      let warnings = saved.warnings;
      if (device.layoutId !== layout.id) {
        const r = await api.updateDevice(device.id, { layoutId: layout.id });
        warnings = [...warnings, ...r.warnings];
      }
      setSavedJson(JSON.stringify(layout));
      await refreshDevices();
      setStatus({
        kind: warnings.length > 0 ? 'info' : 'ok',
        text:
          (device.demo
            ? `Saved for ${device.name ?? 'the demo display'}. Nothing receives a demo layout.`
            : `Sent to ${device.name ?? device.hello.board}.`) +
          (warnings.length > 0 ? ` Warning: ${warnings.map((w) => w.message).join('; ')}` : ''),
      });
    } catch (e) {
      fail(e);
    } finally {
      setSaving(false);
    }
  };

  // Sharing (ADR-0027).
  const displayName = (d: Device) => d.name ?? d.hello.board ?? d.id;
  const others = device
    ? devices.filter((d) => d.id !== device.id && d.layoutId && d.layoutId !== device.layoutId)
    : [];
  const sharedWith = device?.layoutId
    ? devices.filter((d) => d.id !== device.id && d.layoutId === device.layoutId).map(displayName)
    : [];

  const exportLayout = () => {
    if (!layout) return;
    const { fileName, text } = exportFile(layout);
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.append(a);
    a.click();
    a.remove();
    // Revoked later: the browser reads the URL after click() returns.
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    setStatus({ kind: 'ok', text: `Exported ${fileName}.` });
  };

  /**
   * A picture of every page (ADR-0066): shows each page in turn, copies the display's drawing with
   * the chart and graph previews over it, then lays them out in bezels and downloads one PNG.
   */
  const downloadPicture = async () => {
    if (!layout || picturing) return;
    const back = { page: index, selection };
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const frames = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    setPicturing(true);
    setSettingsOpen(false);
    const pages: PicturePage[] = [];
    let failed = 0;
    let drawn = index;
    try {
      for (let i = 0; i < layout.pages.length; i++) {
        setStatus({ kind: 'info', text: `Making the picture: page ${i + 1} of ${layout.pages.length}…` });
        const seen = canvasSeq.current.n;
        showPage(i);
        // Another page than the one drawn: wait for the display's code to draw it (a new state).
        if (i !== drawn) {
          for (let t = 0; canvasSeq.current.n === seen; t++) {
            if (t > 100) throw new Error('the page took too long to draw');
            await sleep(50);
          }
          drawn = i;
        }
        const state = canvasSeq.current.state;
        if (state.kind === 'refused') throw new Error(`page ${i + 1} is refused by the display: ${state.error}`);
        if (state.kind !== 'ready') throw new Error(`page ${i + 1} could not be drawn`);
        // Chart map tiles and server history load after the page is shown.
        await frames();
        await sleep(700);
        const screen = screenRef.current?.querySelector<HTMLCanvasElement>('canvas.display-canvas');
        if (!screen) throw new Error('the display drawing is not shown');
        const overlays = Array.from(
          screenRef.current?.querySelectorAll<HTMLElement>('.over-canvas .tile:is(.tile-type-chart, .tile-type-graph)') ?? [],
        );
        const shot = await capturePage(screen, overlays);
        failed += shot.failed;
        const p = layout.pages[i]!;
        pages.push({ title: p.title ?? `Page ${i + 1}`, screen: shot.canvas });
      }
      const name = layout.name ?? (device ? displayName(device) : 'ESPHelm');
      const board = device ? `${displayName(device) === name ? device.hello.board : displayName(device)} · ` : '';
      const picture = composePicture(
        pages,
        display.width,
        display.height,
        name,
        `${board}${display.width}×${display.height} · ${pages.length} page${pages.length === 1 ? '' : 's'}`,
        mono ? 'day' : layout.theme,
      );
      const fileName = pictureFileName(name);
      await downloadCanvas(picture, fileName);
      setStatus({
        kind: 'ok',
        text:
          `Saved ${fileName}.` +
          (failed > 0 ? ` This browser could not copy ${failed} chart or graph preview(s); they show the display's drawing.` : ''),
      });
    } catch (e) {
      setStatus({ kind: 'error', text: `No picture: ${e instanceof Error ? e.message : String(e)}` });
    } finally {
      showPage(back.page, back.selection);
      setPicturing(false);
    }
  };

  const importFile = async (file: File) => {
    if (!layout) return;
    // A large file isn't read at all (parseImport checks the size of what it is given too).
    const r =
      file.size > IMPORT_MAX_BYTES
        ? { ok: false as const, errors: [IMPORT_TOO_LARGE] }
        : parseImport(await file.text(), layout);
    if (!r.ok) {
      setStatus({ kind: 'error', text: `${file.name} was not imported. ${r.errors.join('; ')}` });
      return;
    }
    const unsupported = [...new Set(r.layout.pages.flatMap(pageWidgets))].filter((w) => !supported.has(w));
    setPendingImport({ layout: r.layout, name: r.name ?? file.name, unsupported });
  };

  const applyImport = () => {
    if (!pendingImport) return;
    edit(pendingImport.layout);
    showPage(0);
    setPendingImport(null);
    const missing = missingRefs(
      pendingImport.layout,
      new Set(paths.map((p) => p.path)),
      new Set(charts.map((c) => c.identifier)),
    );
    setRemap(missing.length > 0 ? missing : null);
    setStatus({ kind: 'info', text: `Imported “${pendingImport.name}”. ${device?.demo ? 'Press Save to keep it.' : 'Press Save & send to send it to the display.'}` });
  };

  const applyRemap = (replacements: { kind: MissingRef['kind']; from: string; to: string }[]) => {
    if (!layout) return;
    edit(
      replacements.reduce(
        (l, r) => (r.kind === 'path' ? replacePath(l, r.from, r.to) : replaceChart(l, r.from, r.to)),
        layout,
      ),
    );
    setRemap(null);
  };

  const copyFrom = async (otherId: string) => {
    const other = devices.find((d) => d.id === otherId);
    if (!layout || !device || !other?.layoutId) return;
    try {
      const { id: _id, name: _name, ...pages } = await api.layout(other.layoutId);
      void _id;
      void _name;
      edit({
        ...pages,
        id: layoutIdFor(device.id),
        ...(layout.name !== undefined ? { name: layout.name } : {}),
      });
      showPage(0);
      setStatus({ kind: 'info', text: `Copied the layout of ${displayName(other)}. ${device?.demo ? 'Press Save to keep it.' : 'Press Save & send to send it.'}` });
    } catch (e) {
      fail(e);
    }
  };

  const linkTo = async (otherId: string) => {
    const other = devices.find((d) => d.id === otherId);
    if (!device || !other?.layoutId) return;
    try {
      const r = await api.updateDevice(device.id, { layoutId: other.layoutId });
      await refreshDevices();
      setStatus({
        kind: r.warnings.length > 0 ? 'info' : 'ok',
        text:
          `${displayName(device)} now shows the layout of ${displayName(other)}.` +
          (r.warnings.length > 0 ? ` Warning: ${r.warnings.map((w) => w.message).join('; ')}` : ''),
      });
    } catch (e) {
      fail(e);
    }
  };

  const tile = selection ? grid?.tiles.find((t) => t.id === selection.id) : undefined;
  const drawerOpen = !!tile;
  // The screen this layout gets: turned by its settings.rotation where the display can (ADR-0028).
  const display = device ? shownSize(device.hello, layout?.settings?.rotation) : { width: 480, height: 480 };
  const largeDisplay = Math.min(display.width, display.height) >= 600;
  // A black-and-white panel (hello.display.kind, ADR-0035): the preview and the choices follow it.
  const mono = device?.hello.display.kind === 'mono';
  const tileBox = (t: Tile) => (layout ? tilePixels(display, layout, index, t) : { width: 0, height: 0 });
  const tilePx = (t: Tile) => {
    const { width, height } = tileBox(t);
    return Math.min(width, height);
  };
  const fontLines = device?.hello.fontLineHeights ?? DEFAULT_FONT_LINE_HEIGHTS;
  // A display that reports its fonts reports its digits-only fonts too (none if it has none).
  const digitLines = device?.hello.fontLineHeights
    ? (device.hello.digitFontLineHeights ?? [])
    : DEFAULT_DIGIT_FONT_LINE_HEIGHTS;
  const canSave = !!layout && device?.state === 'adopted' && problems.length === 0 && !saving;
  // The display's own drawing (ADR-0048): the module whose fonts are the display's; the HTML
  // preview when there is none, while it loads, if it fails, or while the layout is refused.
  const previewModule = pickModule({
    kind: device?.hello.display.kind,
    fontLineHeights: fontLines,
    digitFontLineHeights: digitLines,
  });
  const overCanvas =
    previewModule && canvasState.kind === 'ready' ? { page: canvasState.page, screen: display } : undefined;
  const renderGrid = (overlay?: typeof overCanvas) =>
    layout && grid ? (
      <GridCanvas
      overlay={overlay}
      page={grid}
      aspect={aspectFor(device ? display : undefined)}
      values={shownValues}
      serverZones={serverZones}
      selectedId={tile?.id}
      selectedSlot={selection?.slot}
      roseTier={(t) => roseTier(tilePx(t), fontLines)}
      autopilotTier={(t) => autopilotTier(tileBox(t))}
      graphAxis={(t) => tileBox(t).height >= GRAPH_FIT.axisHeight}
      tileWidth={(t) => tileBox(t).width}
      timeZone={layout.settings?.timeZone?.posix}
      charts={charts}
      route={routePoints}
      tileSize={tileBox}
      night={layout.theme === 'night'}
      fontLines={fontLines}
      textSize={(t) =>
        t.type === 'value'
          ? valueTextSize(
              fontLines,
              tileBox(t),
              t,
              t.path ? formatValue(shownValues.get(t.path), t.unit, t.decimals) : undefined,
              digitLines,
            )
          : undefined
      }
      problemTileIds={problemTileIds}
      supported={supported}
      newTileDrag={newTileDrag}
      onSelect={(id) => setSelection(id ? { id } : undefined)}
      onSelectSlot={(id, slot) => setSelection({ id, slot })}
      onMove={(id, x, y) => edit(moveTile(layout, index, id, x, y), 'That spot is taken.')}
      onResize={(id, w, h) => edit(resizeTile(layout, index, id, w, h), 'Not enough room to grow there.')}
      onDropNew={(type, cell) => add(type, cell)}
      onDragNewEnd={() => setNewTileDrag(null)}
    />
    ) : null;

  return (
    <ServerHistoryContext.Provider value={serverHistory}>
    <ServerForecastContext.Provider value={serverForecast}>
    <ServerTideContext.Provider value={serverTide}>
    <div className={`app ${drawerOpen ? 'has-drawer' : ''}`}>
      <header className="topbar">
        <h1>ESPHelm</h1>
        <label className="device-select">
          <span className="sr-only">Display</span>
          <select value={deviceId ?? ''} onChange={(e) => setDeviceId(e.target.value || undefined)} aria-label="Display">
            {devices.length === 0 && <option value="">No displays</option>}
            {devices.map((d) => (
              <option key={d.id} value={d.id}>
                {(d.name ?? d.hello.board) + (d.state === 'pending' ? ' (pending)' : '')}
              </option>
            ))}
          </select>
        </label>
        <div className="themes" role="group" aria-label="Editor theme" title="Colours of this editor (this browser only)">
          <span className="themes-label">Editor</span>
          {(['light', 'dark', 'night'] as Theme[]).map((t) => (
            <button
              key={t}
              className={theme === t ? 'on' : ''}
              onClick={() => setTheme(t)}
              aria-pressed={theme === t}
              aria-label={`${t} theme`}
            >
              {t === 'light' ? 'Day' : t === 'dark' ? 'Dark' : 'Night'}
            </button>
          ))}
        </div>
        <button className="primary save" disabled={!canSave} onClick={() => void save()}>
          {device?.demo
            ? saving
              ? 'Saving…'
              : dirty || !device.layoutId
                ? 'Save'
                : 'Saved ✓'
            : saving
              ? 'Sending…'
              : dirty || !device?.layoutId
                ? 'Save & send'
                : 'Sent ✓'}
        </button>
      </header>

      {needsLogin && (
        <div className="banner error">
          Log in to SignalK as an administrator to edit displays.{' '}
          <a href="/admin/#/login" target="_top">
            Log in
          </a>
        </div>
      )}
      {status && <div className={`banner ${status.kind}`} role="status">{status.text}</div>}
      {firmwareOpen && (
        <FirmwareDialog
          api={api}
          devices={devices}
          displayName={displayName}
          onChanged={() => void refreshDevices()}
          onClose={() => setFirmwareOpen(false)}
        />
      )}

      <div className="sidebar">
        <DeviceList
          devices={devices}
          selectedId={deviceId}
          onSelect={setDeviceId}
          onAdopt={(id) => void adopt(id)}
          onRename={(id, name) => void rename(id, name)}
          onFirmware={() => setFirmwareOpen(true)}
          onUpdate={(id, buildId) =>
            void api.requestUpdate(id, buildId).then(() => refreshDevices(), fail)
          }
          onClearUpdate={(id) => void api.clearUpdate(id).then(() => refreshDevices(), fail)}
          onRemove={(id) => void removeDisplay(id)}
          onAddDemo={addDemo}
          onDeleteDemo={(id) => void deleteDemo(id)}
          access={access}
        />
        <TileLibrary
          types={catalog}
          supported={supported}
          onAdd={(t) => add(t)}
          onDragStart={(type, e: ReactPointerEvent) => setNewTileDrag({ type, startX: e.clientX, startY: e.clientY })}
        />
      </div>

      <main className="workspace" style={{ '--ratio': display.width / display.height } as CSSProperties}>
        {device?.state === 'pending' && (
          <div className="banner info">
            This display is waiting to be adopted.{' '}
            <button className="small" onClick={() => void adopt(device.id)}>
              Adopt
            </button>
          </div>
        )}
        {device?.demo && (
          <div className="banner info demo-note">
            Demo display: try the editor here. Nothing receives this layout; when a display arrives, copy
            or link it with <em>Share</em>.
          </div>
        )}
        {layout && page ? (
          <>
            <LayoutBar
              supported={supported}
              largeDisplay={largeDisplay}
              onApplyTemplate={(id) => {
                const t = template(id);
                if (!t) return;
                edit(applyTemplate(layout, t));
                showPage(0);
              }}
              share={{
                others: others.map((d) => {
                  const shape = screenShape(d.hello.display);
                  return {
                    id: d.id,
                    name: displayName(d),
                    ...(shape !== screenShape(display)
                      ? { otherShape: `${shape} (${d.hello.display.width}×${d.hello.display.height})` }
                      : {}),
                  };
                }),
                sharedWith,
                dirty,
                onExport: exportLayout,
                ...(previewModule && canvasState.kind !== 'failed'
                  ? { onPicture: () => void downloadPicture(), picturing }
                  : {}),
                onImportFile: (f) => void importFile(f),
                onCopyFrom: (id) => void copyFrom(id),
                onLinkTo: (id) => void linkTo(id),
                ...(device && layout.id !== layoutIdFor(device.id)
                  ? {
                      onSeparate: () => {
                        edit({ ...layout, id: layoutIdFor(device.id) });
                        setStatus({
                          kind: 'info',
                          text: `Press ${device?.demo ? 'Save' : 'Save & send'} to give this display its own copy of the layout.`,
                        });
                      },
                    }
                  : {}),
              }}
            >
              <div
                className="display-theme"
                role="group"
                aria-label="Display theme"
                title="The display's colours; sent to the display with Save & send"
              >
                <span>Display theme</span>
                {(mono ? (['day', 'dark'] as const) : (['day', 'dark', 'night'] as const)).map((t) => {
                  // Firmware without the dark theme refuses such a layout and keeps its last
                  // good one (ADR-0034), so it isn't offered for that display.
                  const unsupported =
                    t === 'dark' && device !== undefined && device.hello.capabilities.darkTheme !== true;
                  // A mono display has black on white (day) and inverted (dark; night looks the
                  // same there).
                  const on = layout.theme === t || (mono && t === 'dark' && layout.theme === 'night');
                  return (
                    <button
                      key={t}
                      className={`small ${on ? 'on' : ''}`}
                      aria-pressed={on}
                      disabled={unsupported && layout.theme !== t}
                      title={unsupported ? "Update this display's firmware for the Dark theme" : undefined}
                      onClick={() => edit({ ...layout, theme: t })}
                    >
                      {themeLabel(t, mono)}
                    </button>
                  );
                })}
              </div>
              <button
                className={`small ${settingsOpen ? 'on' : ''}`}
                aria-pressed={settingsOpen}
                onClick={() => {
                  setSelection(undefined);
                  setSettingsOpen((open) => !open);
                }}
                title="Brightness, start page, auto day/night, screen timeout"
              >
                Display settings
              </button>
              <span className="device-size">
                {display.width}×{display.height}
              </span>
            </LayoutBar>
            <PageTabs
              layout={layout}
              index={index}
              supported={supported}
              largeDisplay={largeDisplay}
              onSelect={(i) => showPage(i)}
              onAdd={(kind) => {
                const r = addPage(layout, kind, index);
                edit(r.layout);
                const added = r.layout.pages[r.index];
                const first = pageTiles(added)[0];
                showPage(r.index, first ? { id: first.id } : undefined);
              }}
              onAddTemplate={(id) => {
                const t = template(id);
                if (!t) return;
                const r = addTemplatePages(layout, t, index);
                edit(r.layout);
                showPage(r.index);
              }}
              onRename={(title) => edit(renamePage(layout, index, title))}
              onMove={(delta) => {
                const next = movePage(layout, index, delta);
                if (next) {
                  edit(next);
                  setPageIndex(index + delta);
                }
              }}
              onDelete={() => {
                const next = removePage(layout, index);
                if (next) {
                  edit(next);
                  showPage(Math.max(0, index - 1));
                }
              }}
            >
              {grid && (
                <label className="grid-size">
                  grid{' '}
                  <input
                    type="number"
                    min={1}
                    max={8}
                    value={grid.grid.cols}
                    onChange={(e) => edit(setGrid(layout, index, Math.max(1, Number(e.target.value)), grid.grid.rows))}
                    aria-label="Columns"
                  />
                  ×
                  <input
                    type="number"
                    min={1}
                    max={8}
                    value={grid.grid.rows}
                    onChange={(e) => edit(setGrid(layout, index, grid.grid.cols, Math.max(1, Number(e.target.value))))}
                    aria-label="Rows"
                  />
                </label>
              )}
            </PageTabs>
            {pendingImport && (
              <ImportConfirm
                name={pendingImport.name}
                unsupported={pendingImport.unsupported}
                onReplace={applyImport}
                onCancel={() => setPendingImport(null)}
              />
            )}
            {remap && (
              <RemapDialog
                missing={remap}
                paths={paths}
                values={shownValues}
                charts={charts}
                onApply={applyRemap}
                onSkip={() => setRemap(null)}
              />
            )}
            <div
              className={overCanvas ? 'display-frame canvas-mode' : 'display-frame'}
              data-theme-preview={layout.theme}
              data-display-kind={mono ? 'mono' : undefined}
            >
              {previewModule && grid && canvasState.kind !== 'failed' && (
                <div
                  ref={screenRef}
                  className={overCanvas ? 'display-screen' : 'display-screen hidden'}
                  style={{ aspectRatio: `${display.width} / ${display.height}` }}
                >
                  <DisplayCanvas
                    module={previewModule}
                    width={display.width}
                    height={display.height}
                    layout={layout}
                    page={index}
                    paths={shownPaths}
                    values={shownValues}
                    zones={serverZones}
                    footer={device?.hello.capabilities.touch !== false}
                    sound={device?.hello.capabilities.sound === true}
                    forecast={serverForecast.forecast}
                    tide={serverTide.tide}
                    onState={onCanvasState}
                  />
                  {overCanvas && renderGrid(overCanvas)}
                </div>
              )}
              {!overCanvas && renderGrid()}
              {!overCanvas && (
                <FooterPreview
                  layout={layout}
                  index={index}
                  muted={layout.settings?.sound?.mute === true && device?.hello.capabilities.sound === true}
                />
              )}
            </div>
            <section className="problems" aria-label="Problems">
              {problems.length === 0 ? (
                <span className="ok">No problems</span>
              ) : (
                <ul>
                  {problemTargets.map(({ problem: p, target }) => (
                    <li key={`${p.pointer}|${p.code}`}>
                      <button
                        className="link"
                        onClick={() => {
                          if (!target) return;
                          showPage(
                            target.page,
                            target.tileId ? { id: target.tileId, slot: target.slot } : undefined,
                          );
                        }}
                      >
                        {describeProblem(layout, p.code, p.pointer, target)}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </>
        ) : (
          <p className="hint">{devices.length === 0 ? 'Waiting for a display.' : 'Select a display.'}</p>
        )}
      </main>

      {settingsOpen && layout && (
        <SettingsDrawer
          layout={layout}
          backlight={device?.hello.capabilities.backlight === true}
          canRotate={device?.hello.capabilities.rotation === true}
          sound={device?.hello.capabilities.sound === true}
          canMute={device?.hello.capabilities.mute === true}
          paths={paths}
          values={shownValues}
          onChange={(patch) => edit(updateSettings(layout, patch))}
          onClose={() => setSettingsOpen(false)}
        />
      )}
      {tile?.type === 'chart' && layout && (
        <ChartDrawer
          key={tile.id}
          tile={tile}
          charts={charts}
          supported={supported.has('chart')}
          sizeHint={chartSizeHint(tilePx(tile), !!device)}
          paths={paths}
          values={shownValues}
          onChange={(patch) => edit(updateChartTile(layout, index, tile.id, patch))}
          onDelete={() => {
            edit(removeTile(layout, index, tile.id));
            setSelection(undefined);
          }}
          onClose={() => setSelection(undefined)}
        />
      )}
      {tile && tile.type !== 'chart' && layout && (
        <TileDrawer
          key={tile.id}
          tile={tile}
          paths={paths}
          values={shownValues}
          supported={supported.has(tile.type)}
          fontLines={fontLines}
          sizeHint={
            tile.type === 'wind_rose'
              ? sizeHint(tilePx(tile), !!device, fontLines)
              : tile.type === 'autopilot'
                ? autopilotHint(tileBox(tile), !!device)
                : tile.type === 'graph'
                  ? graphHint(tileBox(tile), !!device)
                  : tile.type === 'alarms'
                    ? alarmsHint(tileBox(tile), !!device, fontLines)
                    : tile.type === 'weather'
                      ? weatherHint(tile, tileBox(tile), !!device, fontLines)
                    : tile.type === 'hvac'
                      ? hvacHint(tileBox(tile), !!device)
                      : undefined
          }
          openSlot={selection?.slot}
          theme={layout.theme}
          mono={mono}
          historyCount={historyCount(layout)}
          onRoseHistory={(name, on) => edit(setRoseHistory(layout, index, tile.id, name, on))}
          onChange={(patch) => edit(updateTile(layout, index, tile.id, patch))}
          onConfig={(patch) => edit(setTileConfig(layout, index, tile.id, patch))}
          onSlot={(slot, patch) => edit(updateSlot(layout, index, tile.id, slot, patch))}
          onEngineSlot={(slot, patch) => edit(updateEngineSlot(layout, index, tile.id, slot, patch))}
          onBattery={(id) => edit(setBattery(layout, index, tile.id, id))}
          onBatteryValue={(name, patch) => edit(updateBatteryValue(layout, index, tile.id, name, patch))}
          onTank={(t) => edit(setTank(layout, index, tile.id, t))}
          onDelete={() => {
            edit(removeTile(layout, index, tile.id));
            setSelection(undefined);
          }}
          onClose={() => setSelection(undefined)}
        />
      )}
    </div>
    </ServerTideContext.Provider>
    </ServerForecastContext.Provider>
    </ServerHistoryContext.Provider>
  );
}

function sizeHint(px: number, known: boolean, fontLines: readonly number[]): string {
  const where = known ? 'on this display' : 'on a 480×480 display';
  return `About ${px} px ${where}: ${ROSE_TIER_TEXT[roseTier(px, fontLines)]}.`;
}

function chartSizeHint(px: number, known: boolean): string {
  const where = known ? 'on this display' : 'on a 480×480 display';
  const what =
    px >= CHART_FIT.info
      ? 'the map with zoom buttons, the position line and the distance to the next waypoint'
      : px >= CHART_FIT.buttons
        ? `the map with zoom buttons; ${CHART_FIT.info} px or more adds the position line and the distance to the next waypoint`
        : `the map only (an anchor alarm frames it in red); ${CHART_FIT.buttons} px or more adds zoom buttons`;
  return `About ${px} px ${where}: ${what}.`;
}

function alarmsHint(box: { width: number; height: number }, known: boolean, fontLines: readonly number[]): string {
  const where = known ? 'on this display' : 'on a 480×480 display';
  const fit = alarmsFit(box, fontLines);
  const rows = fit.rows === 0 ? 'no room for a row' : fit.rows === 1 ? 'one alarm' : `${fit.rows} alarms`;
  const ack = fit.ack
    ? 'with an ACK on each'
    : `without ACK buttons (${ALARMS_FIT.ackWidth} px wide or more adds them; the banner's ACK still works)`;
  return `About ${box.width}×${box.height} px ${where}: ${rows}, ${ack}.`;
}

/** Which of a weather tile's rows the display keeps at this size (weatherRows(), ADR-0054). */
function weatherHint(
  tile: WeatherTile,
  box: { width: number; height: number },
  known: boolean,
  fontLines: readonly number[],
): string {
  const where = known ? 'on this display' : 'on a 480×480 display';
  const rows =
    (tile.wind ? 1 : 0) +
    (tile.descriptionPath ? 1 : 0) +
    (tile.low || tile.high ? 1 : 0) +
    (tile.details?.length ?? 0);
  const line = Math.min(...fontLines) + 2;
  const kept = weatherRows(box.height, line, tile.label ? line : 0, rows);
  const text =
    rows === 0
      ? 'the icon and temperature'
      : kept === rows
        ? `every row (${rows})`
        : kept === 0
          ? 'the icon and temperature only; a taller tile adds its rows'
          : `${kept} of its ${rows} rows; a taller tile shows the rest`;
  return `About ${box.width}×${box.height} px ${where}: ${text}.`;
}

function autopilotHint(box: { width: number; height: number }, known: boolean): string {
  const where = known ? 'on this display' : 'on a 480×480 display';
  return `About ${box.width}×${box.height} px ${where}: ${AUTOPILOT_TIER_TEXT[autopilotTier(box)]}.`;
}

function hvacHint(box: { width: number; height: number }, known: boolean): string {
  const where = known ? 'on this display' : 'on a 480×480 display';
  const what = hvacControls(box)
    ? 'the power switch, − / + and the mode buttons'
    : `status only, no controls (${HVAC_FIT.controlsWidth}×${HVAC_FIT.controlsHeight} px or more adds the switch and buttons)`;
  return `About ${box.width}×${box.height} px ${where}: ${what}.`;
}

function graphHint(box: { width: number; height: number }, known: boolean): string {
  const where = known ? 'on this display' : 'on a 480×480 display';
  const what =
    box.height >= GRAPH_FIT.axisHeight
      ? 'the line with its range and time labels'
      : `the line only; ${GRAPH_FIT.axisHeight} px high or more shows its range and time labels`;
  return `About ${box.width}×${box.height} px ${where}: ${what}.`;
}

function aspectFor(display: { width: number; height: number } | undefined) {
  if (!display) return 1;
  // The footer takes a strip at the bottom of the display (ADR-0025: on every layout).
  return display.width / (display.height * 0.89);
}

const PROBLEM_TEXT: Record<string, string> = {
  EMPTY_PAGE: 'Add at least one tile.',
  INVALID_PATH: 'pick a SignalK path',
  INVALID_LABEL: 'the label has characters the display cannot show',
  TILE_OUT_OF_GRID: 'does not fit the grid; move it or make the grid bigger',
  TILE_OVERLAP: 'overlaps another tile',
  UNKNOWN_UNIT: 'unknown unit',
  OUT_OF_RANGE: 'a number is out of range',
  INVALID_RANGE: 'max must be greater than min',
  INVALID_ZONE: 'a zone ends before it starts',
  ZONE_OUT_OF_RANGE: 'a zone lies outside min..max',
  DUPLICATE_ID: 'the same id is used twice',
};

function describeProblem(
  layout: Layout,
  code: string,
  pointer: string,
  target: ReturnType<typeof targetForPointer>,
): string {
  const page = target ? layout.pages[target.page] : undefined;
  const tile = page?.tiles.find((t) => t.id === target?.tileId);
  const text = /^\/pages\/\d+\/tiles\/\d+\/chart$/.test(pointer)
    ? 'choose a chart'
    : pointer.startsWith('/settings/timeZone')
      ? 'the time zone is not one the display can read: pick it again in Display settings'
    : code === 'INVALID_RANGE' && tile?.type === 'graph' && (tile.min === undefined || tile.max === undefined)
      ? 'a fixed range needs both min and max'
      : code === 'INVALID_RANGE' && pointer.endsWith('/min') && 'centerZero' in (tile ?? {})
        ? 'a centre-zero scale needs min below 0 and max above 0'
        : (PROBLEM_TEXT[code] ?? `${code} at ${pointer}`);
  const where = [
    layout.pages.length > 1 && page ? (page.title ?? page.id) : undefined,
    target?.tileId,
    target?.slot ? SLOT_TITLES[target.slot] : undefined,
  ].filter(Boolean);
  return where.length > 0 ? `${where.join(', ')}: ${text}` : text;
}

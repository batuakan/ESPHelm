// Client for the signalk-esphelm editor API (docs/plugin-api.md). Same-origin requests carry
// the SignalK login cookie; the editor API needs an admin login.
import type {
  CustomDemo,
  Forecast,
  Hello,
  HistoryBackfill,
  Layout,
  UnitDef,
  Tide,
  ValidationError,
} from '@esphelm/schema';
import type { SignalkDevice } from './access';

export const API = '/plugins/esphelm/api';
/** signalk-server's own admin REST (its admin UI uses it); the editor's admin login covers it. */
export const SIGNALK_SECURITY = '/skServer/security';

export interface Device {
  id: string;
  state: 'pending' | 'adopted';
  name?: string;
  layoutId?: string;
  hello: Hello;
  firstSeen: string;
  lastSeen: string;
  servedEtag: string | null;
  /** A firmware update asked of the display (ADR-0036). */
  update?: DeviceUpdate;
  /** A demo display (ADR-0041): only in the editor; nothing receives its layout. */
  demo?: boolean;
  /** A demo display added in the editor, which it can delete (ADR-0041). */
  customDemo?: boolean;
  /** The newest uploaded image this display can take that is newer than what it runs. */
  updateAvailable?: { buildId: string; version: string } | null;
}

/** Real displays first, demo displays after, each in the plugin's order. */
export function orderDevices(list: Device[]): Device[] {
  return [...list.filter((d) => !d.demo), ...list.filter((d) => d.demo)];
}

export interface DeviceUpdate {
  request: string;
  buildId: string;
  version: string;
  state: 'requested' | 'downloading' | 'installing' | 'done' | 'failed';
  error?: string;
  at: string;
}

/** A firmware image in the plugin (GET /api/firmware). */
export interface FirmwareImage {
  buildId: string;
  version: string;
  board: string;
  kind: 'color' | 'mono';
  format: 'esp32' | 'elf';
  size: number;
  md5: string;
  sha256: string;
  source: 'upload' | 'github';
  added: string;
  /** Displays that can take it. */
  devices: string[];
}

export interface PathInfo {
  path: string;
  units: string | null;
  description: string | null;
  /** SignalK meta.zones as the server has them (SI); see serverZonesToDisplay. */
  zones: unknown;
  value: unknown;
  timestamp: string | null;
}

/** A chart of the boat's SignalK charts plugin (GET /api/charts). */
export interface ChartInfo {
  identifier: string;
  name: string;
  format: string;
  tilemapUrl?: string;
  bounds?: [[number, number], [number, number]];
  /** Raster PNG/JPEG with a tile URL: displays can show it. */
  supported: boolean;
  /** Why not, when it isn't (e.g. "WMS charts", "webp tiles"). */
  reason?: string;
}

export interface WidgetCatalog {
  tiles: string[];
  pageWidgets: Record<string, { slots: string[] }>;
  units: Record<string, UnitDef>;
}

export interface Problem {
  code: string;
  message: string;
  device?: string;
}

/** A failed call, with what the editor should show. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly errors: ValidationError[] = [],
    readonly problems: Problem[] = [],
  ) {
    super(message);
  }

  /** 401/403: not logged in to SignalK as an admin. */
  get needsLogin(): boolean {
    return this.status === 401 || this.status === 403;
  }
}

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export function createApi(fetchImpl: Fetch = (input, init) => fetch(input, init), base = API) {
  async function call<T>(method: string, path: string, body?: unknown, root = base): Promise<T> {
    const raw = body instanceof Blob;
    const res = await fetchImpl(`${root}${path}`, {
      method,
      credentials: 'same-origin',
      headers:
        body === undefined
          ? {}
          : { 'Content-Type': raw ? 'application/octet-stream' : 'application/json' },
      body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
    });
    const text = await res.text();
    let data: unknown;
    try {
      data = text ? JSON.parse(text) : undefined;
    } catch {
      data = undefined;
    }
    if (!res.ok) {
      const d = (data ?? {}) as {
        error?: string;
        message?: string;
        errors?: ValidationError[];
        devices?: { device: string; errors?: Problem[] }[];
      };
      const problems = (d.devices ?? []).flatMap((x) =>
        (x.errors ?? []).map((e) => ({ ...e, device: x.device })),
      );
      const message =
        res.status === 401 || res.status === 403
          ? 'Log in to SignalK as an administrator to edit displays.'
          : (d.message ?? problems[0]?.message ?? d.error ?? `HTTP ${res.status}`);
      throw new ApiError(
        res.status,
        d.error ?? `HTTP_${res.status}`,
        message,
        d.errors ?? [],
        problems,
      );
    }
    return data as T;
  }

  return {
    devices: () => call<Device[]>('GET', '/devices'),
    updateDevice: (
      id: string,
      patch: { state?: string; name?: string | null; layoutId?: string | null },
    ) =>
      call<{ device: Device; warnings: Problem[] }>(
        'PUT',
        `/devices/${encodeURIComponent(id)}`,
        patch,
      ),
    layout: (id: string) => call<Layout>('GET', `/layouts/${encodeURIComponent(id)}`),
    saveLayout: (layout: Layout) =>
      call<{ id: string; etag: string; bytes: number; warnings: Problem[] }>(
        'PUT',
        `/layouts/${encodeURIComponent(layout.id)}`,
        layout,
      ),
    paths: () => call<PathInfo[]>('GET', '/paths'),
    widgets: () => call<WidgetCatalog>('GET', '/widgets'),
    charts: () => call<ChartInfo[]>('GET', '/charts'),
    /** The active route's points as displays get them: [lat, lon, index in the route] (ADR-0037). */
    route: (id: string) =>
      call<{ points: [number, number, number][] }>('GET', `/routes/${encodeURIComponent(id)}`),
    /** A path's recent history from SignalK, for the previews (ADR-0052); none (204) without one. */
    history: (path: string, unit?: string) =>
      call<HistoryBackfill | undefined>(
        'GET',
        `/history?path=${encodeURIComponent(path)}${unit ? `&unit=${encodeURIComponent(unit)}` : ''}`,
      ),
    /** The forecast as displays get it, for the previews (ADR-0055); none (204) without one. */
    forecast: (days: number) => call<Forecast | undefined>('GET', `/forecast?days=${days}`),
    /** The tide as displays get it, for the previews (ADR-0057); none (204) without one. */
    tide: () => call<Tide | undefined>('GET', '/tide'),
    firmware: () => call<FirmwareImage[]>('GET', '/firmware'),
    uploadFirmware: (file: Blob) =>
      call<FirmwareImage & { removed: string[] }>('POST', '/firmware', file),
    deleteFirmware: (buildId: string) =>
      call<void>('DELETE', `/firmware/${encodeURIComponent(buildId)}`),
    checkGithub: () =>
      call<{
        added: FirmwareImage[];
        skipped: string[];
        errors: { file: string; message: string }[];
      }>('POST', '/firmware/github'),
    requestUpdate: (id: string, buildId: string) =>
      call<{ device: Device }>('POST', `/devices/${encodeURIComponent(id)}/update`, { buildId }),
    clearUpdate: (id: string) => call<void>('DELETE', `/devices/${encodeURIComponent(id)}/update`),
    /** Adds a demo display of this size and kind (ADR-0041). */
    addDemo: (spec: Partial<CustomDemo>) => call<{ device: Device }>('POST', '/demos', spec),
    deleteDevice: (id: string) => call<void>('DELETE', `/devices/${encodeURIComponent(id)}`),
    /** SignalK's approved devices, with their tokens' expiry (ADR-0044). Fails with security off. */
    signalkDevices: () => call<SignalkDevice[]>('GET', '/devices', undefined, SIGNALK_SECURITY),
    /** Deletes the display's device in SignalK: its token stops working (ADR-0044). */
    revokeSignalkAccess: (id: string) =>
      call<unknown>('DELETE', `/devices/${encodeURIComponent(id)}`, undefined, SIGNALK_SECURITY),
  };
}

export type Api = ReturnType<typeof createApi>;

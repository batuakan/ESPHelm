import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Delta, DeltaInputHandler } from '@signalk/server-api';
import express from 'express';
import { registerDeviceApi } from '../src/deviceApi.js';
import { registerEditorApi } from '../src/editorApi.js';
import type { PluginHost } from '../src/host.js';
import { Service } from '../src/service.js';
import type { RouteSource } from '../src/routes.js';
import type { HistorySource } from '../src/history.js';
import type { WeatherSource } from '../src/forecast.js';
import type { TideSource } from '../src/tide.js';
import type { ChartSource } from '../src/tiles.js';

const SCHEMA_FIXTURES = join(dirname(fileURLToPath(import.meta.url)), '../../schema/fixtures');

export function fixture<T = unknown>(rel: string): T {
  return JSON.parse(readFileSync(join(SCHEMA_FIXTURES, rel), 'utf8')) as T;
}

export interface Principal {
  identifier: string;
  permissions: string;
}

export const ADMIN: Principal = { identifier: 'admin', permissions: 'admin' };
/** What signalk-server attaches to anonymous requests when allow_readonly is on. */
export const ANON_AUTO: Principal = { identifier: 'AUTO', permissions: 'readonly' };
export const device = (id: string, permissions = 'readwrite'): Principal => ({
  identifier: id,
  permissions,
});

export interface Harness {
  base: string;
  dataDir: string;
  deltas: Delta[];
  errors: string[];
  service: Service;
  security: { disabled: boolean };
  /** A delta from another source (e.g. an alarm plugin), through the plugin's input handler. */
  publish(delta: Delta): void;
  /** Current value of a self path in the fake data model. */
  value(path: string): unknown;
  /** Set (or with undefined, remove) a self path in the fake data model. */
  setSelf(path: string, value: unknown): void;
  /** fetch with an optional principal (as signalk-server's http_authorize would set it). */
  call(
    method: string,
    path: string,
    opts?: { as?: Principal; body?: unknown; raw?: Uint8Array; headers?: Record<string, string> },
  ): Promise<Response>;
  /** Stop and start the service, optionally with other demo display settings. */
  restart(config?: { demoDisplays?: boolean }): void;
  close(): Promise<void>;
}

/** A server without a history provider. */
export const NO_HISTORY: HistorySource = {
  available: () => Promise.resolve(false),
  values: () => Promise.reject(new Error('no history provider')),
};

/** A server without a weather provider. */
export const NO_WEATHER: WeatherSource = {
  available: () => Promise.resolve(false),
  daily: () => Promise.reject(new Error('no weather provider')),
};

/** A server without signalk-tides. */
export const NO_TIDES: TideSource = {
  available: () => Promise.resolve(false),
  predictions: () => Promise.reject(new Error('no signalk-tides')),
};

/**
 * The real routers in an Express app shaped like signalk-server's: JSON body parsing,
 * device API under /signalk/v1/api, editor API under /plugins/esphelm, plus a fake host.
 */
export async function startHarness(
  opts: {
    dataDir?: string;
    charts?: ChartSource;
    routes?: RouteSource;
    /** The History API (ADR-0049); absent: a server without a history provider. */
    history?: HistorySource;
    /** The Weather API (ADR-0055); absent: a server without a weather provider. */
    weather?: WeatherSource;
    /** signalk-tides' Tides API (ADR-0057); absent: a server without it. */
    tides?: TideSource;
    releasesUrl?: string;
    fetch?: typeof fetch;
    /** Demo displays (ADR-0041); off unless asked for, as Service.start() has them. */
    demoDisplays?: boolean;
  } = {},
): Promise<Harness> {
  const dataDir = opts.dataDir ?? mkdtempSync(join(tmpdir(), 'esphelm-plugin-'));
  const deltas: Delta[] = [];
  const errors: string[] = [];
  const security = { disabled: false };
  // A tiny SignalK data model for /api/paths.
  const skData: Record<string, { value: unknown; timestamp: string; $source?: string }> = {
    'navigation.speedOverGround': { value: 3.19, timestamp: '2026-10-24T12:00:00.000Z' },
    'environment.depth.belowTransducer': { value: 12.4, timestamp: '2026-10-24T12:00:01.000Z' },
    'navigation.position': {
      value: { latitude: 60.15, longitude: 24.95 },
      timestamp: '2026-10-24T12:00:02.000Z',
    },
  };
  const skMeta: Record<string, { units?: string; description?: string; zones?: unknown }> = {
    'navigation.speedOverGround': { units: 'm/s', description: 'Speed over ground' },
    'environment.depth.belowTransducer': { units: 'm', zones: [{ upper: 3, state: 'alarm' }] },
  };
  // Like signalk-server: deltas pass the plugin's input handler before they reach the model.
  // Only notifications are kept in the model, so /api/paths stays as above.
  let inputHandler: DeltaInputHandler | undefined;
  const ingest = (delta: Delta) => {
    const apply = (d: Delta) => {
      deltas.push(d);
      for (const u of d.updates) {
        if (!('values' in u)) continue;
        for (const pv of u.values) {
          if (pv.path.startsWith('notifications.'))
            skData[pv.path] = {
              value: pv.value,
              timestamp: '2026-10-24T12:00:03.000Z',
              ...(typeof u.$source === 'string' ? { $source: u.$source } : {}),
            };
        }
      }
    };
    if (inputHandler) inputHandler(delta, apply);
    else apply(delta);
  };
  const host: PluginHost = {
    getDataDirPath: () => dataDir,
    handleMessage: (_id, delta) => ingest(delta as Delta),
    registerDeltaInputHandler: (handler) => {
      inputHandler = handler;
    },
    selfContext: 'vessels.urn:mrn:imo:mmsi:230000000',
    setPluginStatus: () => {},
    setPluginError: (msg) => {
      errors.push(msg);
    },
    debug: Object.assign(() => {}, { enabled: false }),
    error: () => {},
    securityStrategy: { isDummy: () => security.disabled },
    streambundle: { getAvailablePaths: () => Object.keys(skData) as never },
    getSelfPath: (path: string) => skData[path],
    getMetadata: (path: string) => skMeta[path.replace(/^vessels\.self\./, '')] as never,
  };
  let now = Date.parse('2026-10-24T12:00:00Z');
  const service = new Service(host, {
    now: () => new Date((now += 1000)),
    ...(opts.charts ? { charts: opts.charts } : {}),
    ...(opts.routes ? { routes: opts.routes } : {}),
    // Never the real server's History API on localhost.
    history: opts.history ?? NO_HISTORY,
    weather: opts.weather ?? NO_WEATHER,
    tides: opts.tides ?? NO_TIDES,
    ...(opts.releasesUrl ? { releasesUrl: opts.releasesUrl } : {}),
    ...(opts.fetch ? { fetch: opts.fetch } : {}),
  });
  service.start({ demoDisplays: opts.demoDisplays ?? false });

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const p = req.header('x-test-principal');
    if (p)
      (req as typeof req & { skPrincipal?: Principal }).skPrincipal = JSON.parse(p) as Principal;
    next();
  });
  app.use('/signalk/v1/api', registerDeviceApi(express.Router(), service));
  const editor = express.Router();
  registerEditorApi(editor, service);
  app.use('/plugins/esphelm', editor);

  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    base,
    dataDir,
    deltas,
    errors,
    service,
    security,
    publish: ingest,
    value: (path) => skData[path]?.value,
    setSelf: (path, value) => {
      if (value === undefined) delete skData[path];
      else skData[path] = { value, timestamp: '2026-10-24T12:00:04.000Z' };
    },
    call: (method, path, o = {}) =>
      fetch(base + path, {
        method,
        headers: {
          ...(o.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...(o.raw !== undefined ? { 'Content-Type': 'application/octet-stream' } : {}),
          ...(o.as ? { 'x-test-principal': JSON.stringify(o.as) } : {}),
          ...o.headers,
        },
        body: o.raw ?? (o.body !== undefined ? JSON.stringify(o.body) : undefined),
      }),
    restart: (config) => {
      service.stop();
      service.start({ demoDisplays: config?.demoDisplays ?? opts.demoDisplays ?? false });
    },
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (!opts.dataDir) rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

/** Value of the last version delta emitted for a device. */
export function lastVersion(deltas: Delta[], deviceId: string): unknown {
  return lastValue(deltas, `plugins.esphelm.${deviceId}.version`);
}

/** Value of the last firmware offer delta emitted for a device (ADR-0036). */
export function lastFirmware(deltas: Delta[], deviceId: string): unknown {
  return lastValue(deltas, `plugins.esphelm.${deviceId}.firmware`);
}

function lastValue(deltas: Delta[], path: string): unknown {
  for (let i = deltas.length - 1; i >= 0; i--) {
    for (const u of deltas[i]?.updates ?? []) {
      if ('values' in u) {
        const v = u.values.find((pv) => pv.path === path);
        if (v) return v.value;
      }
    }
  }
  return undefined;
}

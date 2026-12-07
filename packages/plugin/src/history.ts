// History from the server (ADR-0049): a display that records a value (historySeries) asks for
// it once after a layout is applied, and gets it resampled to its own grid (HISTORY: 120 points
// per window), so its graphs and history popups are full right after a boot. The values come
// from SignalK's History API (/signalk/v2/api/history, served by whichever history provider the
// boat runs), asked over HTTP on localhost with the display's own token, as chart tiles are.
import {
  HISTORY,
  historyBackfillEligible,
  historySeries,
  type HistoryBackfill,
  type HistoryBackfillPoint,
  type Layout,
} from '@esphelm/schema';

export const HISTORY_API = '/signalk/v2/api/history';

/** The History API's answer to /values: one column per requested path and method. */
export interface HistoryValues {
  values: { path: string; method: string }[];
  data: unknown[][];
}

export interface HistorySource {
  /** Whether the server has a history provider. */
  available(authorization?: string): Promise<boolean>;
  /** Values of `paths`, each as average, min and max, between from and to. */
  values(
    query: { paths: string[]; from: Date; to: Date; resolutionS: number },
    authorization?: string,
  ): Promise<HistoryValues>;
}

export class HistoryError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const METHODS = ['average', 'min', 'max'] as const;

/** The History API of this server, over HTTP on localhost. */
export function serverHistorySource(port: () => number, timeoutMs = 5000): HistorySource {
  const get = async (rel: string, authorization?: string): Promise<Response> =>
    fetch(`http://127.0.0.1:${port()}${HISTORY_API}${rel}`, {
      headers: authorization ? { Authorization: authorization } : {},
      signal: AbortSignal.timeout(timeoutMs),
    });
  return {
    async available(authorization) {
      // Older servers have no History API (404); a server without a provider lists none.
      const res = await get('/_providers', authorization).catch(() => undefined);
      if (!res?.ok) return false;
      const body = (await res.json().catch(() => null)) as unknown;
      return typeof body === 'object' && body !== null && Object.keys(body).length > 0;
    },
    async values(query, authorization) {
      const params = new URLSearchParams({
        context: 'vessels.self',
        from: query.from.toISOString(),
        to: query.to.toISOString(),
        resolution: String(query.resolutionS),
        paths: query.paths.flatMap((p) => METHODS.map((m) => `${p}:${m}`)).join(','),
      });
      let res: Response;
      try {
        res = await get(`/values?${params.toString()}`, authorization);
      } catch (err) {
        const timeout = err instanceof Error && err.name === 'TimeoutError';
        throw new HistoryError(
          timeout ? 504 : 502,
          timeout ? 'HISTORY_TIMEOUT' : 'HISTORY_FAILED',
          timeout ? 'the history provider did not answer in time' : String(err),
        );
      }
      if (!res.ok)
        throw new HistoryError(502, 'HISTORY_FAILED', `the History API answered ${res.status}`);
      const body = (await res.json().catch(() => null)) as Partial<HistoryValues> | null;
      if (!body || !Array.isArray(body.values) || !Array.isArray(body.data))
        throw new HistoryError(502, 'HISTORY_FAILED', 'the History API answered something else');
      return { values: body.values, data: body.data };
    },
  };
}

/** Six significant digits: the display stores floats, and the body stays small. */
const round = (v: number): number => Number(v.toPrecision(6));

/**
 * Rows of the History API, resampled to `points` points of `stepMs` from `fromMs`, for `path`:
 * each point the mean of the averages, the least min and the greatest max of the rows in it;
 * null where no row has a value. A row without min or max uses its average for them.
 */
export function resample(
  answer: HistoryValues,
  path: string,
  fromMs: number,
  stepMs: number,
  points: number,
): HistoryBackfillPoint[] {
  const col = (method: string): number =>
    answer.values.findIndex((v) => v.path === path && v.method === method) + 1;
  const [avg, min, max] = METHODS.map(col);
  const sum = new Float64Array(points);
  const n = new Uint32Array(points);
  const lo = new Float64Array(points).fill(Infinity);
  const hi = new Float64Array(points).fill(-Infinity);
  if (avg! > 0) {
    for (const row of answer.data) {
      if (!Array.isArray(row) || typeof row[0] !== 'string') continue;
      const t = Date.parse(row[0]);
      const b = Math.floor((t - fromMs) / stepMs);
      if (!(b >= 0 && b < points)) continue;
      const a = row[avg!];
      if (typeof a !== 'number' || !Number.isFinite(a)) continue;
      const num = (i: number): number => {
        const v = i > 0 ? row[i] : undefined;
        return typeof v === 'number' && Number.isFinite(v) ? v : a;
      };
      sum[b]! += a;
      n[b]! += 1;
      lo[b] = Math.min(lo[b]!, num(min!), a);
      hi[b] = Math.max(hi[b]!, num(max!), a);
    }
  }
  return Array.from({ length: points }, (_, b) =>
    n[b]! > 0 ? [round(sum[b]! / n[b]!), round(lo[b]!), round(hi[b]!)] : null,
  );
}

/** How long a provider answer is reused (a display asks for its values one after another). */
const ANSWER_TTL_MS = 15000;
/** How long `available()` is believed. */
const AVAILABLE_TTL_MS = 60000;
/** At most this many questions to the provider at once. */
const MAX_PARALLEL = 2;

interface CachedAnswer {
  at: number;
  answer: Promise<HistoryValues>;
}

export class HistoryService {
  private availableAt = -Infinity;
  private availableValue: Promise<boolean> = Promise.resolve(false);
  private readonly answers = new Map<string, CachedAnswer>();
  private running = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(
    private readonly source: HistorySource,
    private readonly now: () => number = Date.now,
  ) {}

  /** Whether displays are told to ask (the setting, and a provider that answers). */
  async available(enabled: boolean, authorization?: string): Promise<boolean> {
    if (!enabled) return false;
    const t = this.now();
    if (t - this.availableAt > AVAILABLE_TTL_MS) {
      this.availableAt = t;
      this.availableValue = this.source.available(authorization).catch(() => false);
    }
    return this.availableValue;
  }

  /** The history of series `key` of `layout` in its first `windows` windows. */
  async series(
    layout: Layout,
    layoutTag: string,
    key: string,
    windows: number,
    authorization?: string,
  ): Promise<HistoryBackfill> {
    const all = historySeries(layout).filter((s) => historyBackfillEligible(s.unit));
    const series = all.find((s) => s.key === key);
    if (!series)
      throw new HistoryError(404, 'NO_HISTORY', `the layout has no value "${key}" to fill`);
    const paths = [...new Set(all.map((s) => s.path))].sort();
    const out: HistoryBackfillPoint[][] = [];
    for (let w = 0; w < windows; w++) {
      const seconds = HISTORY.windows[w]!.seconds;
      const stepMs = (seconds * 1000) / HISTORY.points;
      const answer = await this.answer(layoutTag, w, paths, seconds, stepMs, authorization);
      // Resampled to the time of this request, so the last point ends now.
      const fromMs = this.now() - seconds * 1000;
      out.push(resample(answer, series.path, fromMs, stepMs, HISTORY.points));
    }
    return { key, windows: out };
  }

  private answer(
    layoutTag: string,
    w: number,
    paths: string[],
    seconds: number,
    stepMs: number,
    authorization?: string,
  ): Promise<HistoryValues> {
    const t = this.now();
    for (const [k, v] of this.answers) if (t - v.at > ANSWER_TTL_MS) this.answers.delete(k);
    const cacheKey = `${layoutTag}|${w}`;
    const hit = this.answers.get(cacheKey);
    if (hit) return hit.answer;
    const answer = this.limited(() =>
      this.source.values(
        // A point more than the window: the newest buckets of a later request still have rows.
        {
          paths,
          from: new Date(t - seconds * 1000 - stepMs),
          to: new Date(t),
          resolutionS: stepMs / 1000,
        },
        authorization,
      ),
    );
    this.answers.set(cacheKey, { at: t, answer });
    answer.catch(() => this.answers.delete(cacheKey));
    return answer;
  }

  private async limited<T>(run: () => Promise<T>): Promise<T> {
    while (this.running >= MAX_PARALLEL) await new Promise<void>((r) => this.waiting.push(r));
    this.running++;
    try {
      return await run();
    } finally {
      this.running--;
      this.waiting.shift()?.();
    }
  }
}

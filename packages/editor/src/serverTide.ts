// The tide for the editor's previews (ADR-0057): tide tiles draw what signalk-tides predicts for
// the vessel's station, through the plugin (GET /plugins/esphelm/api/tide), as displays are sent
// it. Without one (no signalk-tides, no position, no station near) they draw an example tide, so
// the tile still looks as it will.
import { createContext, useContext, useEffect, useState } from 'react';
import { TIDE_FETCH, type Tide, type TideExtreme } from '@esphelm/schema';
import type { Api } from './api';

/** How long an answer (or "none") is shown before it is asked again. */
export const TIDE_TTL_MS = 10 * 60_000;

/** What the previews draw: the server's tide, or the example; `real` says which. */
export interface PreviewTide {
  tide: Tide;
  real: boolean;
}

/** Semi-diurnal example: a principal lunar and solar tide about a mean of 1.6 m. */
function exampleLevel(t: number): number {
  const M2 = 44714;
  const S2 = 43200;
  return 1.6 + 1.1 * Math.cos((2 * Math.PI * t) / M2) + 0.25 * Math.cos((2 * Math.PI * t) / S2);
}

/** An example tide around `now`, on the grid the plugin sends (every 15 min, 12 h back, 48 h on). */
export function exampleTide(now: Date = new Date()): Tide {
  const step = TIDE_FETCH.stepSeconds;
  const nowS = Math.floor(now.getTime() / 1000);
  const start = Math.floor((nowS - TIDE_FETCH.pastHours * 3600) / step) * step;
  const count = Math.floor(((TIDE_FETCH.pastHours + TIDE_FETCH.futureHours) * 3600) / step) + 1;
  const levels: number[] = [];
  for (let i = 0; i < count; i++)
    levels.push(Math.round(exampleLevel(start + i * step) * 1000) / 1000);
  // The highs and lows, to the minute around each turning level.
  const extremes: TideExtreme[] = [];
  for (let i = 1; i + 1 < count && extremes.length < TIDE_FETCH.maxExtremes; i++) {
    const [a, b, c] = [levels[i - 1]!, levels[i]!, levels[i + 1]!];
    const high = b >= a && b > c;
    if (!high && !(b <= a && b < c)) continue;
    const at = start + i * step;
    let best = at;
    for (let t = at - step; t <= at + step; t += 60) {
      const v = exampleLevel(t);
      if (high ? v > exampleLevel(best) : v < exampleLevel(best)) best = t;
    }
    extremes.push({
      time: new Date(best * 1000).toISOString(),
      level: Math.round(exampleLevel(best) * 1000) / 1000,
      high,
    });
  }
  return {
    updated: now.toISOString(),
    // No station: the caption stays the tile's label, as on a display without one.
    datum: 'LAT',
    start: new Date(start * 1000).toISOString(),
    step,
    levels,
    extremes,
  };
}

/**
 * The tide for the previews while `wanted` (the layout has a tide tile): asked when it becomes
 * wanted and again every TIDE_TTL_MS; the example until (or unless) the server has one.
 */
export function useServerTideStore(
  api: Pick<Api, 'tide'> | undefined,
  wanted: boolean,
): PreviewTide {
  const [state, setState] = useState<PreviewTide>(() => ({ tide: exampleTide(), real: false }));
  useEffect(() => {
    if (!api || !wanted) return;
    let live = true;
    const ask = () => {
      api.tide().then(
        (body) => {
          if (!live) return;
          setState(
            body && body.levels.length > 1
              ? { tide: body, real: true }
              : { tide: exampleTide(), real: false },
          );
        },
        () => live && setState({ tide: exampleTide(), real: false }),
      );
    };
    ask();
    const timer = window.setInterval(ask, TIDE_TTL_MS);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [api, wanted]);
  return state;
}

export const ServerTideContext = createContext<PreviewTide>({ tide: exampleTide(), real: false });

/** The tide a preview draws. */
export function useServerTide(): PreviewTide {
  return useContext(ServerTideContext);
}

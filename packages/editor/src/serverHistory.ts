// The boat's real history for the editor's previews (ADR-0052): the graph tile and the history
// popup draw what SignalK's History API has for a path, through the plugin
// (GET /plugins/esphelm/api/history), resampled as a display would be sent it. Without history
// (no provider, turned off, an error) they keep drawing an example curve.
import { createContext, useCallback, useContext, useRef, useState } from 'react';
import type { HistoryBackfillPoint, UnitId } from '@esphelm/schema';
import type { Api } from './api';

/** A path's windows, oldest point first, in SI units. */
export type HistoryWindows = HistoryBackfillPoint[][];

/** The windows of `path` shown in `unit`, once fetched; undefined until then or without history. */
export type ServerHistory = (
  path: string | undefined,
  unit: UnitId | undefined,
) => HistoryWindows | undefined;

/** How long an answer is shown before it is asked again (while it is still on screen). */
export const HISTORY_TTL_MS = 60_000;
/** How long "no history" (or an error) is believed. */
export const NO_HISTORY_TTL_MS = 5 * 60_000;

interface Entry {
  at: number;
  windows: HistoryWindows | null;
  pending: boolean;
}

/**
 * The cache behind ServerHistoryContext: get() returns what is known and, when that is missing
 * or old, asks once in the background; the component re-renders when the answer comes.
 */
export function useServerHistoryStore(
  api: Pick<Api, 'history'> | undefined,
  now: () => number = Date.now,
): ServerHistory {
  const cache = useRef(new Map<string, Entry>());
  // Bumped by every answer: a new get() makes the previews that use it draw again.
  const [version, setVersion] = useState(0);
  return useCallback<ServerHistory>(
    (path, unit) => {
      if (!path || !api) return undefined;
      const key = `${path}|${unit ?? ''}`;
      const entry = cache.current.get(key);
      const t = now();
      const stale = !entry || t - entry.at > (entry.windows ? HISTORY_TTL_MS : NO_HISTORY_TTL_MS);
      if (stale && !entry?.pending) {
        const next: Entry = { at: t, windows: entry?.windows ?? null, pending: true };
        cache.current.set(key, next);
        api
          .history(path, unit)
          .then(
            (body) => ({ at: now(), windows: body?.windows ?? null, pending: false }),
            () => ({ at: now(), windows: null, pending: false }),
          )
          .then((done: Entry) => {
            cache.current.set(key, done);
            setVersion((v) => v + 1);
          });
      }
      return entry?.windows ?? undefined;
    },
    // version: a new function per answer
    [api, now, version],
  );
}

export const ServerHistoryContext = createContext<ServerHistory>(() => undefined);

/** The server's history of `path` in `unit`, for a preview. */
export function useServerHistory(
  path: string | undefined,
  unit: UnitId | undefined,
): HistoryWindows | undefined {
  return useContext(ServerHistoryContext)(path, unit);
}

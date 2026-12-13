# ADR-0049: History from the server

Status: **Accepted** (2026-12-07). *Changed 2026-12-12* by ADR-0052: angles are filled too, the display's gaps are filled and asked again after an outage, and the editor's previews draw the same history.

## Context
- **The problem:** a display records history only from boot (ADR-0018, ADR-0019, ADR-0021). After a restart every graph and history popup shows "Collecting...", and a 6 h window takes 6 h to fill.
- **The opportunity:** signalk-server (2.19 and later) has a History API, `/signalk/v2/api/history`, served by whichever history provider plugin the boat runs: `signalk-to-influxdb2`, signalk-parquet, KIP's own, and so on. `GET …/values?paths=<path>:<method>,…&from=&to=&resolution=<s>` answers `{values: [{path, method}], data: [[time, v1, v2, …], …]}`.

## Decision
- **The plugin asks the provider and resamples; the display only fills slots it hasn't recorded itself.** This keeps the display from parsing ISO times or a large document. Requests use the device token the display already has (ADR-0003), the same pattern as chart routes (ADR-0037: the plugin compacts, the device checks).
- **The device route:** `GET /signalk/v1/api/esphelm/devices/:id/history/:key?windows=N` (`HistoryBackfill` in `packages/schema/src/historyBackfill.ts`).
  - `key` is a series of `historySeries()`: the tile id, or `<tile id>/<name>` for a wind rose value.
  - `N` is the number of windows the display keeps: 3 with PSRAM, 2 without.
  - The body is `{key, windows: [[[mean, min, max] | null] × 120] × N}`, in SI units. The display converts them as it does live values.
- **The plugin** (`packages/plugin/src/history.ts`):
  - **Querying:** it asks the server's own History API over HTTP on localhost, passing on the display's `Authorization`, as it does for chart tiles. Each window is one query, at a resolution of one point (5 s, 30 s, 3 min), for `average`, `min` and `max` of every fillable path in the display's layout.
  - **Caching and limits:** answers are kept 15 s, so the display's values, asked one after another, share them. At most 2 queries run at once, each with a 5 s timeout.
  - **Resampling:** onto the display's grid, with the last point ending at the time of the request. A point takes the mean of the averages, the least min and the greatest max of the rows in it; a point without rows is `null`. Numbers are rounded to 6 significant digits.
  - **Answers:** 404 `NO_HISTORY` (an unknown or angle key, or the setting is off), 400 `INVALID_WINDOWS`, 502 `HISTORY_FAILED` / 504 `HISTORY_TIMEOUT` (no History API, or the provider failed).
  - **Hello:** the response gains `history: true` when the plugin setting `historyBackfill` (default on) is set and the server lists a provider (`/signalk/v2/api/history/_providers`, believed for 60 s). Older firmware ignores the field.
- **Angles are not filled.** Providers average raw radians, so 359° and 1° become 180°. A series whose unit wraps (`deg`, `deg180`) is skipped by both sides: `historyBackfillEligible()` in the plugin, `ValueHistory::wants_backfill()` on the display. A value in `rad`, or without a unit, is recorded linearly on the display too, so it's filled the same way.
- **The display** (`esphelm_runtime`):
  - **When it asks:** after a layout is applied and the hello said `history: true`, it asks for each value that wants it, one at a time, on the HTTP worker. It waits while a hello or layout fetch is due, and doesn't block them.
  - **What it fills:** `ValueHistory::backfill()` writes the server's points only into the slots before the points recorded here (own points always win). The server's last point is the one still open here. The seam can be off by about a point (5 s in the 10 min window), which is accepted.
  - **Asked until filled, within limits:** values kept across a layout change keep their history and aren't asked again. Seeded test curves are never filled.
  - **An empty answer** (nothing older than what the display recorded: a provider that writes late, as `signalk-to-influxdb2` holds back about a minute, or a value new to it) is asked again 2 minutes later, 3 tries in all (`ValueHistory::backfill_later()`).
  - **History comes back:** when a hello turns `history` from false to true (a server or provider still starting when the display said hello), every value not yet filled is asked again at once (`ValueHistory::retry_unfilled()`).
  - **Failures:** a 404, 400, an over-size body or an answer it refuses marks the value done. A transport error, 401 or 5xx is tried once more after a minute, and then the display records on its own until the next layout, boot or the return of history.
  - **Logs:** one info line per layout: "History: N of M values filled from the server".
- **Untrusted input:** the answer is read by a small strict parser (`esphelm_history_backfill.h`), not into a JSON document: 360 points would take about 20 KB of ArduinoJson slots on a board without PSRAM. It reads straight into a temporary point buffer of 2 or 3 × 120 × 12 B, freed afterwards. The whole answer is refused if any of these fails:
  - the exact shape;
  - the asked key;
  - exactly N windows of exactly 120 points;
  - only JSON numbers (no NaN, Infinity, hex or leading `+`), finite;
  - at most `HISTORY.backfillMaxBody` (16 KiB).
- **Shared fixtures:** `fixtures/history-backfill.cases.json` is read by the schema validator test and by the g++ parser test. Both build the same bodies.
- **No schema major change, no layout change.** No `hello` capability is added either: the firmware always has the feature, and an older plugin refuses a hello with fields it doesn't know.

## Consequences
- **What the user sees:** after a restart, a server with history shows full graphs and history popups at once. With no provider, an empty one (a fresh signalk-server bundles KIP, whose provider is the default), an error or no server, everything is as before.
- **Memory on the display:** no new buffers beyond one answer at a time: the body (at most 16 KiB, 2 windows about 10 KiB) and the point buffer (4.3 KB with PSRAM, 2.9 KB without), both freed after parsing.
- **Build size** with this change: P4 flash 3,598,680 B / static RAM 114,648 B; CYD 1,566,043 B (85.3 %); C3 compile check 1,693,190 B (92.3 %); Guition 1,873,995 B; RLCD 1,517,207 B. The difference against `main` wasn't measured (the parser and queue are a few KB of code).
- **Load on the provider:** per display and layout, one query per window, reused for 15 s by every value. A boat whose displays reboot together asks a handful of queries.
- **Known limits:**
  - angles stay empty after a boot;
  - the plugin reaches the History API over plain HTTP on localhost, so on a server with only HTTPS (its plain port only redirects) displays get `history: false`, as chart tiles there need the same path;
  - no new fetch after a long offline gap (only per layout or boot).
- **Tests:**
  - plugin vitest (resampling, the cache, the route);
  - the plugin e2e against a real server with a history provider stand-in (`historySim` in `scripts/sk-harness.ts`), which servers before 2.19 answer with `history: false`;
  - g++ tests of `backfill()` and the parser;
  - the SDL e2e: golden `99-history-backfilled`, a graph added while the display runs, an empty answer asked again, and a failing provider retried.

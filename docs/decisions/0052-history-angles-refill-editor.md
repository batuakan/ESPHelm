# ADR-0052: History from the server: angles, refills after an outage, and the editor

Status: **Accepted** (2026-12-12)

## Context
ADR-0049 fills a display's recorded values from SignalK's History API after a boot or a new layout. It left three gaps:
- **Angles stayed empty.** Providers average raw radians, so 359° and 1° become 180°. Values in `deg` or `deg180` (heading, wind angle and direction, COG) were skipped by both sides, and their graphs showed "Collecting..." after every boot.
- **Outages left holes.** History was asked only per layout or boot, or when the hello's `history` turned true. When Wi-Fi or the server was away for a while, the display recorded gap points, although the provider may well have the values (the boat's server kept running; only the display's network dropped).
- **The editor drew a made-up curve.** The graph tile preview and the history popup mock drew `exampleCurve()` around the live value, not the boat's history.

## Decision
- **Angles are asked as samples and averaged on the circle by the plugin** (`packages/plugin/src/history.ts`):
  - **The query:** a separate query per window for the layout's angle paths, with the method `first` (a real sample; every server with a History API, 2.19 onwards, lists it), at a sixth of a display point (at least 1 s), so each point gets about six samples. The 15 s answer cache and the limit of 2 queries at once cover both kinds.
  - **`resampleAngles()`:** each point's mean is the circular mean of its samples (`circularMean`; samples that cancel give the first one). Min and max are the least and greatest sample unwrapped around that mean, so they may lie outside a turn.
  - **A provider that refuses `first`:** the angle keys answer 404 `NO_HISTORY`, and the display marks them done. The other values are not affected.
  - **Not used:** 2.37's spec says a provider's `average` is circular for `rad` paths, but each provider implements that itself, and older ones don't.
- **The answer shape is unchanged** (`HistoryBackfill`, SI). For an angle, min and max are unwrapped around the mean. The display (`parse_history_backfill`) wraps the mean into the unit's range and moves min and max by the same whole turns, as `ValueHistory` stores what it records. `backfillPointToDisplay()` in `packages/schema` does the same for the editor. Shared cases are in `fixtures/history-backfill.cases.json`. `historyBackfillEligible()` is replaced by `historyIsAngle()`.
- **Gaps are filled too** (`ValueHistory::backfill()`): besides the slots older than what the display recorded, every gap it recorded takes the server's matching point. The display's point of age `a` (0 the newest closed one) matches the server's `118 - a`, the same alignment as before, off by at most a point. A value recorded on the display always wins. This also fills the gaps of the first seconds after a boot, before the stream had values.
- **After an outage, the display asks again** (`ValueHistory::request_refill()`):
  - **When:** the SignalK stream comes back after being down for at least 60 s.
  - **What:** every recorded value with a gap among its points asks again, 90 s later, because providers write late (`signalk-to-influxdb2` holds back about a minute).
  - **How:** through the existing queue, one value at a time. An answer with nothing to fill (the server was down too) uses the existing retry: 3 tries, then given up.
  - **Log:** "History: refilling N values after M s offline", then the usual "History: N of M values filled from the server".
  - **Test hook:** `ESPHELM_TEST_REFILL_MS` on the host build sets both times.
- **The editor draws the boat's history** (`GET /plugins/esphelm/api/history?path=&unit=`):
  - **The route:** admin, like the editor API; every window, as a display would be sent it. 204 without a provider or with the setting off (the usual case, so not a 404, which browsers log as an error); 400 for a bad path or unit.
  - **Auth:** the plugin passes the editor's `Authorization` or session `Cookie` on to the History API on localhost (`historyHeaders()`).
  - **The cache** (`packages/editor/src/serverHistory.ts`): an answer is shown 60 s, then asked again while it stays on screen; "no history" is believed 5 minutes.
  - **Labels:** the graph tile preview and the history popup draw the server's points with "From SignalK", or the example curve with "Example curve" when there is no history or fewer than two points in the window.
  - Demo displays get it too, since the route isn't tied to a display.

## Consequences
- **What the user sees:**
  - after a boot, heading, wind angle and direction graphs are full at once like the others;
  - a display that lost Wi-Fi for a while has the hole filled a minute and a half after it's back;
  - the editor's graph previews show the boat's real curves.
- **Compatibility:** no schema major change, no layout change, no hello capability.
  - An older plugin answers 404 for angles, which the display marks done, as before.
  - Older firmware never asks for angles.
  - An older editor ignores the new route.
- **Load on the provider:**
  - an angle query asks for up to 6 times the rows of a value query: 720 rows per window and path;
  - a refill is one more round of the usual queries per outage;
  - the editor asks per path shown, at most once a minute.
- **Memory on the display:** none new. The refill is a flag per value; the gap fill writes into the existing rings.
- **Known limits:**
  - the seam between the server's points and the display's own may be off by one point;
  - a provider whose `first` isn't a real sample (none known) would make angle means approximate;
  - the editor's previews of tiles other than graphs and the history popup (value tiles' sparkline mark, wind rose) are unchanged.
- **Tests:**
  - **g++:** the parser's angle cases, gap filling, `request_refill()`;
  - **plugin vitest:** `resampleAngles`, the separate angle query, a provider refusing samples, the editor route;
  - **editor vitest:** `previewPoints` with server points, the cache, the source label;
  - **plugin e2e:** a heading across north served near north, the editor route, 204 without a History API;
  - **SDL e2e:** the heading graph filled after a boot (`99-history-backfilled`), and a server restart whose hole is refilled (`99b-history-refilled`).

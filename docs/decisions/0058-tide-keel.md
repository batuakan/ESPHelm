# ADR-0058: The keel and the seabed on the tide curve

Status: **Proposed** (2026-12-18)

## Context
- **What people want to see:** at anchor or on a drying mooring, whether the falling tide will leave enough water under the keel, and if not, when it runs out.
- **What the tide tile has (ADR-0057):** the predicted height above the chart datum (LAT, MLLW) from 6 hours back to 18 hours ahead.
- **What the boat has:** a depth sounder. SignalK gives the water under the keel as `environment.depth.belowKeel` (or `belowTransducer` and a keel offset), in metres.
- **Putting the two together:** the keel's height above the datum is the height now less the water under the keel. Drawn on the curve, the keel is a line. The tide falling below it means the boat touches bottom, at the time the curve crosses it.
- **Where this goes wrong:**
  - Under way, the seabed under the boat changes all the time, so a line projected forward means nothing.
  - One noisy depth reading would move the line.
  - In deep water, a line 20 m below the curve would flatten the curve to nothing.
  - The prediction ignores weather. Wind and pressure move the real level by tens of centimetres.

## Decision
- **Three optional fields on the `tide` tile:**
  - `depth`: the path of the water under the keel.
  - `speed`: the path of the speed over ground.
  - `shallow`: in m, default 2 (`TIDE_KEEL.shallow`).

  The tile follows these two paths, and no others.
- **The editor** offers a *Seabed* section in the tide drawer. One checkbox fills SignalK's `environment.depth.belowKeel` and `navigation.speedOverGround` (`TIDE_KEEL.depthPath`, `speedPath`). There are pickers to change both, a *Shallow below* field in the tile's unit, and a hint that this is a prediction.
- **The maths** (`tideKeel()`, mirrored by `esphelm::tide::keel()`):
  - The keel's level is the height now less the depth.
  - The tile walks the levels and the extremes after now, in time order, with the heights at now and at the curve's end. The boat is assumed to stay where it is.
  - From that walk it finds the least water under the keel, and the first time the water drops below the keel (linear between the points, to the second).
  - The least water and the time aground come from one walk, so they can't disagree. Already less than nothing under the keel means "Aground now".
- **When it shows** (`tideKeelShown()`, `keel_shown()`):
  - the least water ahead is under `shallow`;
  - and the speed is at most 0.5 m/s, about 1 kn (`TIDE_KEEL.maxSpeed`). An absent or stale speed is not checked.

  It doesn't show without a fresh depth, without a tide covering now, with a stale tide, or on text-only tiles.
- **The depth is the mean of the readings since the last redraw** (a minute; `tide::KeelInput`), so one noisy reading doesn't move the line. The first depth draws at once. The depth and the speed count as stale after the display's default stale time.
- **Drawing:**
  - The curve's range takes in the keel's level (`tideRange(…, keel)`, `range(…, keel)`).
  - **Colour:**
    - the water fill stops at the keel;
    - the seabed is a muted band under it;
    - the keel is a 2 px line, warn while the water stays above it and alarm when it won't;
    - the curve below the line is drawn in the alarm colour.
  - **Black and white:** the seabed is hatched every 6 px, the keel is a solid line, and the curve below it is drawn heavier.
  - On a curve tall enough for the times of the highs and lows, the band reads "Least 0.4 m" or "Aground 14:20" (`tideKeelText()`). It goes above the line where the band is too thin.
- **Defined once:** in `tide.ts`, mirrored in `esphelm_tide.h`. `fixtures/tide.cases.json` (`keel`, `keelShown`, `keelText` and the keel cases of `range`) proves the two agree. `TIDE_KEEL` is generated into `esphelm_sizes.h`.

## Consequences
- **It is a guide, not a guarantee.** The editor says so. Its accuracy depends on the sounder's keel offset, the predicted tide against the real one (weather, surge), and the boat swinging at anchor over a sloping seabed.
- **The keel is only shown when it matters.** In deep water and under way the tile looks as before.
- **Memory:** about 60 bytes more per tide tile (`KeelInput`, `Keel`, the paths and the text); no LVGL objects. The drawing reuses the shared plot buffer.
- **Older firmware** ignores the three fields (the parser skips fields it doesn't know) and draws the tide without the keel.
- **The e2e** draws two keel tiles in colour at the fixed tide time: 2.6 m under the keel ("Least") and 1.2 m ("Aground"). It also draws one in black and white (`tide-06-keel`, `tide-07-mono-keel`).
- **Not covered:**
  - an alarm (a SignalK notification) when the boat would touch bottom;
  - a draft setting in place of a depth under the keel;
  - the keel on text-only tiles;
  - a measured tide (the depth's own change over time) in place of the predicted one.

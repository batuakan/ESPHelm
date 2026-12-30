# ADR-0063: Race start timer

Status: **Accepted** (2026-12-30)

## Context
- **What a racing crew needs in the last minutes before a start:**
  - a countdown they can sync to the committee boat's signals;
  - how far the boat is from the line, and how long it takes to get there;
  - how much time to burn;
  - which end of the line is favoured by the wind.
- **signalk-racer already does this on the server.** The [signalk-racer](https://github.com/gregw/signalk-racer) plugin (Apache-2.0, on npm) keeps a start timer and a start line. It publishes them under `navigation.racing`:
  - the time to the start, the start time;
  - the distance to the line (negative when over it), the time to the line and the time to burn;
  - the line's bias, and its ends.

  It takes commands as PUTs: start, sync, adjust and reset the timer; set an end of the line at the bow's position. Its own web app and other displays (Freeboard-SK, KIP) can share the same timer and line.
- **Little maths on the ESP32.** The display should show the plugin's numbers, not compute a line of its own. Then two displays on a boat, and the plugin's own app, all agree.
- **Tiles come and go:** tiles off the page shown are destroyed (on the C3, only the visible page is built). A countdown has to keep running when the crew changes page.

An earlier draft of this ADR had the display ping the line into its own flash and compute everything itself. It was replaced before it shipped.

## Decision
A `race_timer` tile that shows signalk-racer's timer and line and sends it the crew's taps. The countdown on the display belongs to the runtime's `RaceTimer`, not to the tile, so it keeps running (and beeping) across page changes. Every race timer on a display shows the same.

### The countdown
- **Its source:** signalk-racer's `timeToStart` (whole seconds, sent each second while running) and `startTime` (an ISO time, null while not started).
- **Between messages:** the display runs the countdown down on its own `millis()`, anchored to the last `timeToStart`. It ignores corrections under 500 ms, so the seconds don't jitter.
- **Offline:** it keeps counting from the last anchor while the server is away.
- **A display that starts after the gun:** `timeToStart` is 0 then and says nothing of when the gun was, so the race time comes from `startTime` and the display's clock (`on_clock`).
- **The length:** signalk-racer's `timer` option, shown while idle. The layout has none.
- **Buttons** (PUTs to `navigation.racing.setStartTime`):
  - *Start* (`{command: "start"}`) while idle, then *Sync* (`{command: "sync"}`): signalk-racer rounds to the nearest minute;
  - −1 / +1: `{command: "adjust", delta: ∓60}`;
  - *Reset*: `{command: "reset"}`.

  The buttons are dimmed while the display is offline or hasn't heard from signalk-racer.
- **After the gun:** the tile counts the race time up.
- **Colour:** amber in the last minute, red in the last 10 s. On a black-and-white display the last minute is the heavy frame and the last 10 s the inverted tile, as zones are.
- **Beeps** (displays with a speaker, unless `sound` is false):
  - a long beep at each whole minute;
  - a short one every 10 s in the last minute and every second in the last 10;
  - the gun.

  Each beep is a crossing of its mark between two loops, so a slow loop neither misses one nor plays it twice. A jump (Sync, ±1, a correction from the server) never beeps. The display's mute silences them (ADR-0047). An alarm tune wins over a beep. The three tunes are RTTTL strings in the YAML (`race_short`, `race_long`, `race_gun`), as the alarm tunes are (ADR-0033).

### The line
- **Pinging:** *Boat end* and *Pin end* send `navigation.racing.setStartLine` with `{end: "stb" | "port", position: "bow"}`. signalk-racer takes the bow's position itself, so the display needs no GPS. The boat end is signalk-racer's starboard end (the committee boat), the pin its port end.
- **Filled buttons:** a button is filled while signalk-racer has that end (`startLineStb`, `startLinePort`).
- **Rows**, from signalk-racer's values:
  - **the line:** "Line 84 m" and the time to it; "OCS 4 m" in red while `distanceStartline` is negative before the gun;
  - **the burn:** "+2:37", or "-0:12" when late; only while counting;
  - **the favoured end:** from `stbLineBias`: "Boat +4 m", "Pin +12 m", or "Square" when it rounds to nothing.
- **What's missing:** "No signalk-racer" while nothing is heard from it, "Ping both ends" (or one end) until it has the line, "--" for a value it doesn't send.

### Layout
- **Rows,** top to bottom: the caption, the countdown, the buttons, the line, the burn, the favoured end, the ping buttons.
- **Small tiles:** rows drop from the bottom up while the countdown would be shorter than 40 px. The buttons always stay.
- **Displays without touch** (the RLCD, `touch: false`): the ping buttons are left out. The BOOT button starts and syncs the countdown when the page has a race timer and no alarm is shown; otherwise it acknowledges the alarm as before.

### The tile
`distanceUnit` (`m` or `ft`) and `sound`. No paths: signalk-racer's are always the same.

### Companion plugins in the App Store
`signalk-esphelm`'s `package.json` lists the plugins its tiles use under `signalk.recommends`:
- signalk-racer;
- signalk-tides;
- openmeteo-signalk;
- signalk-virtual-weather-sensors;
- signalk-polar-performance-plugin.

The SignalK App Store (signalk-server 2.30 and later) shows them as companions to install with one click. They are not `dependencies`: npm would install them inside the plugin, and the registry scores that down.

## Consequences
- **Shared with every display:** two displays, signalk-racer's web app and anything else reading `navigation.racing` show the same timer and line. A display that reboots during the countdown picks it up again.
- **signalk-racer is needed.** Without it the tile says "No signalk-racer" and its buttons are dimmed.
- **ESPHomeSignalK:** a PUT with an object value needed `put_request_json(path, JsonVariantConst)` (ESPHomeSignalK PR #24).
- **The editor** shows signalk-racer's live values in its preview when the server has them.
- **Memory:** about 22 LVGL objects per tile, plus about 64 bytes for the timer in the runtime. No flash slot.
- **Build size** (ESPHome 2026.12.3, with the tile): P4 3,628,385 B of flash; CYD 90.6 % of its app partition; RLCD 1,538,906 B.
- **The C3 compile check** (91.9 %) leaves the specialist tiles out, this one among them (`esphelm_tiles_color: extra_tiles: false`, ADR-0064).
- **Tests:**
  - the e2e has a signalk-racer stand-in in the harness (`racerSim`) that answers the PUTs and logs them; the test publishes the countdown and the line's numbers;
  - the display's clock is frozen (`ESPHELM_TEST_RACE=frozen`) and moved on with `@race advance:<ms>` taps, so the screenshots are the same every run.

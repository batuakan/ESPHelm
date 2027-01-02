<p align="center"><img width="96px" src="packages/editor/public/icon.svg" alt="ESPHelm"></p>

# ESPHelm

**ESPHelm — Open-source ESP32 multifunction marine displays with native SignalK support.**

ESPHelm is a lightweight, open-source marine display platform built on ESP32.
It connects directly to SignalK (and HomeAssistant) to show real-time vessel data on affordable, customizable hardware, and you design its screens in a web editor that runs inside your SignalK server. No YAML, no recompiling.

---

<p align="center">
 <img width="200px" src="/docs/images/display-wind-day.png">
 <img width="200px" src="/docs/images/display-wind-night.png">
 <img width="200px" src="/docs/images/display-wind-laylines.png">
 <img width="200px" src="/docs/images/display-wind-dark.png">
 <img width="200px" src="/docs/images/display-chart-tiles.png">
 <img width="200px" src="/docs/images/display-chart-route.png">
 <img width="200px" src="/docs/images/display-chart-pan.png">
<img width="200px" src="/docs/images/display-chart-heading-up.png">
 <img width="200px" src="/docs/images/display-engine-day.png">
 <img width="200px" src="/docs/images/display-engine-dark.png">
 <img width="200px" src="/docs/images/display-energy-night.png">
 <img width="200px" src="/docs/images/display-switchboard-day.png">
 <img width="200px" src="/docs/images/display-autopilot-night.png">
 <img width="200px" src="/docs/images/display-grid-day.png">
 <img width="200px" src="/docs/images/display-alarm-night.png">
 <img width="200px" src="/docs/images/display-alarms-day.png">
 <img width="200px" src="/docs/images/display-battery-day.png">
 <img width="200px" src="/docs/images/display-tanks-day.png">
 <img width="200px" src="/docs/images/display-weather-day.png">
 <img width="200px" src="/docs/images/display-forecast-week.png">
 <img width="200px" src="/docs/images/display-tide-day.png">
 <img width="200px" src="/docs/images/display-tide-keel.png">
 <img width="200px" src="/docs/images/display-performance-day.png">
 <img width="200px" src="/docs/images/display-race-timer-day.png">
 <img width="200px" src="/docs/images/display-hvac-day.png">
 <img width="200px" src="/docs/images/display-graph-day.png">
 <img width="200px" src="/docs/images/display-graph-history.png">
 <img width="200px" src="/docs/images/display-heading-tape-night.png">
 <img width="200px" src="/docs/images/display-center-zero-day.png">
 <img width="200px" src="/docs/images/display-clock-day.png">
 <img width="200px" src="/docs/images/display-clock-saver.png">
 <img width="200px" src="/docs/images/display-page-list.png">
 <img width="200px" src="/docs/images/display-settings-day.png">
 <img width="200px" src="/docs/images/display-settings-info.png">
 <img width="200px" src="/docs/images/display-settings-network.png">
 <img width="200px" src="/docs/images/display-sound-muted.png">
 <img width="200px" src="/docs/images/display-setup-wifi.png">
 <img width="200px" src="/docs/images/display-mono-zones.png">
 <img width="200px" src="/docs/images/display-mono-inverted.png">
 <img width="200px" src="/docs/images/display-mono-helm.png">
 <img width="200px" src="/docs/images/display-mono-battery.png">
</p>

<p align="center"><em>Screens rendered by the ESPHelm firmware (desktop build at 480×480) with live SignalK data, in the day, dark and night themes.</em></p>

---

I have always wanted to have a multi function display (MFD) on the electric panel of my sailboat, only to have my jaw drop at the very high prices.

This project started as a collection of ESPHome recipes that together function as an MFD (they live on in the [`ESPHelmv1` tag](https://github.com/batuakan/ESPHelm/tree/ESPHelmv1/legacy), see [the original apps](#the-original-static-apps) below). It has since grown into a display whose screens you can change at any time from a browser, on the boat, from your phone.

For this project I have chosen the [ESP32-P4 Smart 86 display from Waveshare](https://www.waveshare.com/esp32-p4-wifi6-touch-lcd-4b.htm) for its "classic" square look and its high resolution, high-performance, dual-core RISC-V architecture. Ready-made configs exist for these boards:

| Board | Screen | Notes |
|---|---|---|
| [Waveshare ESP32-P4-86](https://www.waveshare.com/esp32-p4-wifi6-touch-lcd-4b.htm) | 4", 720×720 | The reference board, tested on hardware; has a speaker |
| [Waveshare ESP32-P4-WIFI6-Touch-LCD-4.3](https://docs.waveshare.com/ESP32-P4-WIFI6-Touch-LCD-4.3) | 4.3", 480×800 | Standard (SKU 33874). Portrait, with landscape rotation in the editor. Speaker connector |
| [Waveshare ESP32-P4-WIFI6-Touch-LCD-7](https://docs.waveshare.com/ESP32-P4-WIFI6-Touch-LCD-X) | 7", 720×1280 | Portrait; turn the layout for landscape. Has a speaker |
| [Guition ESP32-S3-4848S040](https://community.home-assistant.io/t/guition-4-480x480-esp32-s3-4848s040-smart-display-with-lvgl/729271) | 4", 480×480 | |
| Waveshare ESP32-S3-Touch-LCD-4 | 4", 480×480 | Both revisions |
| Wireless-Tag WT32-SC01 | 3.5", 480×320 | |
| ESP32-2432S028R ("cheap yellow display") | 2.8", 320×240 | No PSRAM: no charts, no HTTPS |
| [Waveshare ESP32-S3-RLCD-4.2](https://docs.waveshare.com/ESP32-S3-RLCD-4.2) | 4.2", 400×300 | Reflective black and white LCD, reads in full sunlight without a backlight; two buttons instead of touch |

ESP32-S3 boards with PSRAM and the smaller ESP32-C3 and C6 boards are targets too (the C3 build compiles; charts need PSRAM).

## 🧭 How it works

```
SignalK server
 └─ signalk-esphelm plugin ── stores your layouts, serves them to displays, hosts the editor
        ▲  layout (JSON), chart tiles, alarm acknowledge
        │
ESP32 display (ESPHome + esphelm_runtime) ── renders the layout with LVGL, live values over the SignalK WebSocket
```

1. Flash the ESPHelm firmware once. On first boot the display asks SignalK for access; approve it under *Security → Access Requests*.
2. Open the **ESPHelm editor** in the SignalK web apps, adopt the display, and build its pages: drag tiles from the library onto a grid, pick SignalK paths, units and labels, or start from a template.
3. Press **Save & send**. The display picks the new layout up within seconds, caches it and keeps showing it even when the server is down.

### The editor

<p align="center">
 <img width="800px" src="/docs/images/editor-desktop.png">
</p>

The page is drawn by the display's own code, compiled to WebAssembly, so the editor shows exactly what the display will. Pages side by side, live values in the preview, and a drawer with the settings of whatever you tap: here a wind rose's centre values.

<p align="center">
 <img width="800px" src="/docs/images/editor-wind-rose-drawer.png">
</p>

Layouts can be shared: export one as a file and import it on another display, or on another boat. Paths that boat's server doesn't have are listed with a picker, so nothing has to be edited by hand. On the same boat, a display can copy another display's layout or link to it, so both show one layout.

<p align="center">
 <img width="800px" src="/docs/images/editor-share.png">
</p>

*Share → Picture of all pages* downloads one image of every page, in display bezels with their names, to post or show off:

<p align="center">
 <img width="800px" src="/docs/images/editor-pages-picture.png">
</p>

A display mounted sideways or upside down is set up in the editor (*Display settings → Mounted*): the display turns its picture and touch, and you design the pages for the turned screen. A portrait display gets a tall canvas, a landscape one a wide canvas.

<p align="center">
 <img width="800px" src="/docs/images/editor-portrait.png">
</p>

No display yet? The editor lists demo displays of five sizes, black and white among them, and you can add your own of any size, in colour or black and white. Design pages on one with your boat's live values, and copy or link the layout to a real display when it arrives.

<p align="center">
 <img width="800px" src="/docs/images/editor-demo.png">
</p>

<p align="center">
 <img width="800px" src="/docs/images/editor-demo-custom.png">
</p>

New firmware installs from the editor too: upload an update image or fetch the latest release, and the display list offers *Update* on each display that can take it.

<p align="center">
 <img width="800px" src="/docs/images/editor-firmware.png">
</p>

It works on a phone too, and has day, dark and night (red) themes of its own, separate from the display's theme.

<p align="center">
 <img width="260px" src="/docs/images/editor-phone.png">
 <img width="520px" src="/docs/images/editor-night-settings.png">
</p>

## 🌊 Features

### Tiles

Drag these onto a page in the editor. Every tile takes its values from SignalK paths you pick, in the units you choose.

| Tile | What it shows | Highlights | B&W |
|---|---|---|:-:|
| **Value** | One number with its label and unit | A fixed colour or colours by thresholds; the text grows and shrinks with the tile; tap for its history graph | ✓ |
| **Gauge** | A value on an arc | Coloured zones; can be centre zero (rudder, heel, rate of turn) | ✓ |
| **Bar** | A value as a filled bar | Coloured zones; can be centre zero (e.g. battery current: red to port, green to starboard, or plus and minus) | ✓ |
| **Switch** | A button for a SignalK switch | The whole tile as a button with its label and a status light (green on, amber while waiting for the switch to answer, red when it didn't), or a classic toggle; sends a SignalK PUT | |
| **Position** | GPS position as text | Four formats | ✓ |
| **Wind rose** | Apparent and true wind around a compass card | Up to seven values of your choice; laylines for both tacks upwind and downwind (from a polar plugin or angles you set), the bearing to the next waypoint and the polar's target angle | ✓ |
| **Heading tape** | A compass strip that scrolls with the heading | Markers for COG, the next waypoint and the autopilot target | ✓ |
| **Autopilot** | Autopilot status and controls | Safe controls: tap to arm, confirm to engage, one-tap STANDBY; course changes only while engaged | |
| **Graph** | A line graph of a value | The last 10 min, 1 h or 6 h; optional fixed range and zone bands | ✓ |
| **Engine** | A classic tachometer | A large RPM arc with three small gauges inside (oil pressure, fuel, coolant to start), each with its own range, zones and icon; up to four corner values (engine hours, alternator voltage, ...) | ✓ |
| **Battery** | A battery filled to its state of charge | Voltage, current, power, time left ("14 h 20 left") or charging mode ("Charging: Bulk"), and solar; the editor finds your batteries and fills in their paths | ✓ |
| **Tank** | A tank as a column filled to its level | In the colour of what it holds (fresh water teal, fuel orange, waste brown), the % over it and the volume in litres or gallons; warns when fresh water or fuel runs low and when waste is nearly full; the editor finds your tanks and fills in their paths | ✓ |
| **Weather** | Conditions, temperature and wind | An icon for the sky (13, day and night), today's low and high, the wind with its direction and gust, up to three more values; from a forecast plugin such as openmeteo-signalk or your own sensors, and the editor fills in the forecast's paths | |
| **Weather forecast** | The next days | Up to seven days with an icon, the high and low, and the wind (an arrow, speed and gust) or the rain; from SignalK's Weather API for the boat's position (a weather provider plugin such as signalk-virtual-weather-sensors), kept for when the display is offline | |
| **Tide** | The tide as a curve | Six hours back to eighteen ahead with now marked, the height now and whether it's rising, the next high and low water; from the signalk-tides plugin for the boat's position, kept for when the display is offline; with a depth sounder, the keel and the seabed in shallow water and when you'd touch bottom | ✓ |
| **Performance** | Boat speed as a % of the polar | Coloured by how close you are; speed, VMG and true wind angle against their targets, and "Head up" or "Bear away"; from a polar plugin (signalk-polar-performance-plugin), and without one still the speed, wind angle and VMG | ✓ |
| **Tack helper** | The heading after the tack or gybe | The same as the wind rose's laylines; with an active waypoint the distance and time to the layline, then "Tack now", or "Laying the mark" | ✓ |
| **Race timer** | A start countdown and the start line | From the signalk-racer plugin: Sync to the minute, −1 / +1, beeps on a speaker, the race time after the gun; set the line's ends from the display, and see the distance and time to the line, the time to burn, the favoured end and OCS | ✓ |
| **HVAC** | A heater, air conditioner or fridge | Power on and off, the temperature, and − / + for a target temperature or a power level, sent as one SignalK PUT after your last tap; 2 to 4 modes (e.g. *Level* / *Auto*) and a status text; the editor fills in a diesel heater's paths | |
| **Clock** | Time and/or date | Your time zone with summer time, or UTC; set from GPS time through SignalK or NTP, keeps running offline | ✓ |
| **Chart** | A SignalK chart around the boat | Anchor watch and the active route; the next waypoint as a ring, or an edge arrow with its distance when it's off the chart; north up, heading up or course up (a compass button switches); drag it to look around and pinch to zoom, with empty squares where map tiles are still on their way, and back to the boat with a button or by itself; several charts share their map tiles. PSRAM boards only | |
| **Alarms** | Every active SignalK alarm | Worst first, how long each has been on, an ACK per row; optionally one branch (e.g. electrical) | |

**B&W:** the tile is also available on black-and-white (reflective) displays, drawn as outlined frames.

**Zones from SignalK:** zones in a path's SignalK metadata replace a value, gauge, bar or graph tile's own zones (and an engine's RPM zones, a battery's charge zones, a tank's level zones). The display follows them when they change on the server.

### History graphs

- **Tap a value** that records to see its last 10 min, 1 h or 6 h. A wind rose can record any of its values, with buttons in the graph to switch between them.
- **You choose what records,** per value, in the editor, so values nobody looks at take no memory. The editor counts what a layout records against the board's limit (48 values with PSRAM, 6 without; the 6 h graph needs PSRAM).
- **Angles** such as the heading are averaged on the circle, so a graph across north has no jump.
- **Filled from the server:** when SignalK keeps history (a history provider plugin such as `signalk-to-influxdb2`), graphs are full straight after a restart, and a hole left while the display was offline is filled once it's back. The editor's graph previews show the same history.

### Pages and layouts

- **Pages:** as many as you like, with page buttons in the footer; tap the page name for a list of them all.
- **Templates** porting the original apps (wind, speeds, energy, engine, switchboard, autopilot, chart), a page of tanks, and denser layouts for 720×720 displays.
- **Sharing:** export a layout as a file and import it on any display, here or on another boat, with a list to replace the SignalK paths and charts that server doesn't have. Displays on one boat can copy another's layout, or link to it so both show one layout.
- **A picture of every page:** *Share → Picture of all pages* downloads one PNG of the layout's pages in display bezels, with their live values, charts and graphs, to post or show off.
- **What you see is what the display draws:** the editor draws each page with the firmware's own code compiled to WebAssembly, in the display's fonts and at its size.
- **Resolution agnostic:** layouts are grids, so the same layout works on 480×480 and 720×720.
- **Try it without a display:** demo displays (480×480, 720×720, 480×320, 400×300 black and white, and a small one without PSRAM, plus any size you add, colour or black and white) let you design with your boat's live values before you have one. Turn them off in the plugin's settings.

### Alarms and sound

- **Alarm banner:** every SignalK notification shows at the top of the display, worst first. **ACK** silences it through the plugin; an escalation sounds again.
- **Alarm tones** play through a connected speaker once for an alert or warning, every 5 s for an alarm and continuously for an emergency until acknowledged.
- **Touch sounds:** a short click when you press a button or tile, with volume and on/off in the editor and on the display.
- **Mute:** one switch turns all sound off, emergencies included. The banner still shows every alarm, the footer shows a crossed-out speaker, and unmuting plays any alarm still waiting.

### Themes and displays

- **Three themes:** *Day* (light, for sunlight), *Dark* (full colours on a dark page) and *Night* (red on black, for night vision). Automatic day/night switches between Night and your Day or Dark.
- **Black-and-white displays:** reflective LCDs, readable in full sun without a backlight. A warning shows as a heavy frame and an alarm as an inverted tile; the editor previews them in black and white with *Plain* and *Inverted* themes. A display without touch uses its buttons: next page, Plain or Inverted, and acknowledge.
- **Mounted any way:** a display turned sideways or upside down is set up in the editor, and you design for the turned screen.
- **Display settings** in the editor: day and night brightness, start page, automatic day/night from the sun, and a screen timeout whose waking touch never presses a button. Instead of going dark, the screen can show a faint clock.
- **Settings on the display:** the menu button in the footer opens *Settings*, *Network* and *Info* tabs (see [On the display](#-on-the-display)).

### Setup, security and updates

- **No configuration in the firmware:** a new display opens its own setup network with a QR code; join it from your phone and pick the boat's Wi-Fi. It then finds the SignalK server by itself (mDNS) and stays with it (see [Setting up a display](#-setting-up-a-display)).
- **HTTPS and WSS:** a server with SSL is preferred. The display remembers its certificate the first time and refuses another one later, so its token can't go to a machine posing as the server. (Not on the CYD, which has no PSRAM to spare.)
- **Display access:** the editor warns when a display's SignalK access is about to run out, and *Remove display* revokes it, so a lost display can't read or change anything on the boat.
- **Firmware updates from the editor:** upload an image or fetch the latest release from GitHub, then press *Update*. The display downloads it from your SignalK server over the LAN and restarts; a firmware that doesn't start gives way to the old one. Only the first install is over USB.

### Reliability

- **Offline first:** the last layout is cached on the display and shown at boot without a network; stale values are marked, not frozen.
- **Safe with bad layouts:** every layout is validated on the device, and one that crashes the display is skipped at the next boot in favour of the last one that worked.
- **Everything stays on the boat's LAN:** no cloud, no telemetry.

<p align="center">
 <img width="360px" src="/docs/images/display-sailing-720-night.png">
</p>
<p align="center"><em>The "Sailing" template on a 720×720 display, switched to the night theme.</em></p>

## 👆 On the display

- **Change page:** the **<** and **>** buttons in the footer, or tap the page name in the footer and pick a page from the list.
- **Settings:** the button with three bars in the footer (every layout has one) opens the settings panel, on its *Settings* tab.
  - **Brightness:** a slider for the theme shown (night is kept separately; Day and Dark share one).
  - **Theme:** *Day*, *Dark*, *Night*, or *Auto* (the layout's theme, or the sun's with automatic day/night). With automatic day/night on, Day or Dark is what comes back at sunrise; a choice of Night holds until the next sunrise or sunset.
  - **Screen off,** when the layout has a screen timeout.
  - **Saved on the display:** what you choose survives a restart. When you change the same setting in the editor and send the layout, the editor's value wins.
  - **Network tab:** the Wi-Fi network, signal and IP, and the SignalK server. *Change server* lists the servers on the network; *Forget server* drops the server and its approval. At the bottom, *Factory reset* is ESPHome's factory reset: the display forgets Wi-Fi, its server and approval, its cached layout and its settings, and restarts into its setup network. *Forget server* and *Factory reset* ask *Yes* first.
  - **Info tab:** the display (id, firmware, uptime, free memory), SignalK (server, connection, deltas received and dropped, the last delta's age), the layout and the clock.
  - **Closing:** only the **X** closes it.
- **Alarms:** tap the banner to see the next alarm, **ACK** to acknowledge it.
- **Screen off** (screen timeout): the first touch only wakes the display, it never presses a button.

## 🚀 Getting started

> **Status:** the runtime-configurable ESPHelm is tested end to end on the desktop build and against real signalk-server versions, and runs on the Waveshare ESP32-P4-86. The 4.3-inch and 7-inch P4 displays, the S3 and C3/C6 boards, the Guition 4848S040, the Waveshare S3-Touch-LCD-4, the cheap yellow display and the RLCD-4.2 aren't tested on hardware yet (their builds compile). Expect rough edges, and please report them.

You need a SignalK server, Node 22, and [ESPHome](https://esphome.io/) 2026.12 or later for the firmware.

```bash
git clone https://github.com/batuakan/ESPHelm.git
cd ESPHelm
npm ci
npm run build
```

**Plugin and editor:** install *ESPHelm* from your SignalK server's *Appstore* (the npm package [`signalk-esphelm`](https://www.npmjs.com/package/signalk-esphelm)), restart SignalK and enable *ESPHelm* under *Server → Plugin Config*. The editor is then at `/signalk-esphelm/` on your server. No display yet? Pick one of the demo displays there to try it. Some tiles use another plugin (signalk-racer for the race timer, signalk-tides for tides, a weather or polar plugin); the Appstore offers them alongside ESPHelm. To run this checkout instead, symlink `packages/plugin` into your SignalK config dir as `node_modules/signalk-esphelm` and add `"signalk-esphelm": "*"` to that dir's `package.json` dependencies.

What changed in each release: [CHANGELOG.md](CHANGELOG.md).

**Firmware** comes ready to install for each board. If you have the **Waveshare P4 4.3-inch Standard**, [check the chip revision](https://docs.waveshare.com/ESP32-P4-WIFI6-Touch-LCD-4.3/FAQ) first. Use `esphelm-p4-lcd43` for rev 3.2 and `esphelm-p4-lcd43-rev1` for rev 1.3. The two images are incompatible. For landscape, set *Display settings → Mounted* to 90° or 270° in the editor.

Download your board's `esphelm-<board>-<version>.factory.bin` from [Releases](https://github.com/batuakan/ESPHelm/releases) and write it over USB with `esptool.py write_flash 0x0 <file>`. Install later versions from the editor (*Firmware* above the display list) by uploading an `.ota.bin` or selecting *Check GitHub for updates*.

Or build it yourself: the [EspHomeSignalK](https://github.com/batuakan/ESPHomeSignalK) component is fetched from GitHub when you build. The P4 boards also need their Wi-Fi co-processor firmware, `firmware/network_adapter_esp32c6.bin`, from [esphome/esp-hosted-firmware v2.9.3](https://github.com/esphome/esp-hosted-firmware/releases/tag/v2.9.3) (the release matching its pinned checksum; it is not in this repository). Then:

```bash
esphome run firmware/esphelm_p4.yaml                # Waveshare ESP32-P4-86
esphome run firmware/esphelm_waveshare_p4_lcd43.yaml      # Waveshare P4 LCD 4.3 Standard, chip rev 3.2
esphome run firmware/esphelm_waveshare_p4_lcd43_rev1.yaml # Waveshare P4 LCD 4.3 Standard, chip rev 1.3
esphome run firmware/esphelm_waveshare_p4_lcd7.yaml # Waveshare ESP32-P4-WIFI6-Touch-LCD-7
esphome run firmware/esphelm_guition_4848s040.yaml  # Guition ESP32-S3-4848S040
esphome run firmware/esphelm_waveshare_s3_lcd4.yaml # Waveshare ESP32-S3-Touch-LCD-4 (before V4)
esphome run firmware/esphelm_waveshare_s3_lcd4v4.yaml # Waveshare ESP32-S3-Touch-LCD-4, revision V4
esphome run firmware/esphelm_cyd.yaml               # ESP32-2432S028R (cheap yellow display)
esphome run firmware/esphelm_wt32sc01.yaml          # Wireless-Tag WT32-SC01 (not the Plus)
esphome run firmware/esphelm_rlcd.yaml              # Waveshare ESP32-S3-RLCD-4.2 (black and white)
```

### 📶 Setting up a display

1. **Join its setup network.** A display without a saved network shows *Set up Wi-Fi* with a QR code, its network's name (`esphelm-p4-`, `esphelm-p4-lcd43-`, `esphelm-p4-lcd43-rev1-`, `esphelm-p4-lcd7-`, `esphelm-guition-`, `esphelm-ws-lcd4-`, `esphelm-ws-lcd4v4-`, `esphelm-cyd-`, `esphelm-wt32sc01-` or `esphelm-rlcd-` and six characters) and a password made for that display. Scan the QR code with your phone's camera, or type the password.
2. **Pick the boat's Wi-Fi** on the page that opens (or at http://192.168.4.1). The display joins it and closes its setup network.
3. **Approve it in SignalK.** The display finds the server with mDNS and asks for access: grant read/write under *Security → Access Requests*. It stays with that server from then on, also after a restart.
4. **Adopt it in the editor**, name it (*Rename*; the end of its id on the display's *Info* tab tells two of the same board apart) and assign a layout.

Mistyped the password? Power-cycle the display: when it finds no Wi-Fi for 2 minutes after a power-up, it opens its setup network again (for the first 10 minutes after power-up). Once connected, losing the network never opens it, so switching the router off doesn't expose the display. To move to another network, use *Factory reset* at the bottom of the *Network* tab, then approve the display again in SignalK; the plugin gives it its layout back. More in [ADR-0026](docs/decisions/0026-zero-config-setup.md).

The firmware also builds for your desktop (`firmware/esphelm_sdl.yaml`), which is handy for trying layouts without a display. More in [`docs/firmware-runtime.md`](docs/firmware-runtime.md), [`docs/editor.md`](docs/editor.md) and [`docs/plugin-api.md`](docs/plugin-api.md).

## 🛠️ Development

```bash
npm test               # schema, plugin, editor and firmware parser tests (needs g++ and git)
npm run typecheck
npm run lint
npm run e2e:sdl        # the firmware on your desktop against a real signalk-server, 193 golden screenshots
npm run e2e:editor     # the editor in Chrome
npm run e2e -w signalk-esphelm   # the plugin against a real signalk-server
```

CI (`.github/workflows/ci.yml`) runs all of these on GitHub. Images are in Git LFS, so clone with `git-lfs` installed. The firmware's desktop build needs SDL2, OpenSSL, zlib and [IXWebSocket](https://github.com/machinezone/IXWebSocket) in `/usr/local`.

The first `npm test` downloads ArduinoJson 7.4.3 into `firmware/test/.cache/` (set `ESPHELM_ARDUINOJSON` to a copy to work offline). The schema in `packages/schema` is the contract between plugin, editor and firmware; decisions are recorded in [`docs/decisions/`](docs/decisions/) and the layout format in [`docs/layout-schema.md`](docs/layout-schema.md).

## Credits

The RLCD-4.2's panel driver is [ESPHome-ST7305-RLCD](https://github.com/kylehase/ESPHome-ST7305-RLCD) by Kyle Hase (Apache License 2.0), fetched at build time.

The engine tile's oil, fuel, coolant and battery icons and the weather tile's icons are from [Material Design Icons](https://pictogrammers.com/library/mdi/) by Pictogrammers, used under the [Apache License 2.0](https://pictogrammers.com/docs/general/license/).

## 🧭 Project Goals

- Affordable DIY multifunction displays
- Clean, hackable embedded architecture
- Easy to develop new applications
- Simple integration with existing SignalK setups
- Easy customization for different vessels and layouts

## Design Goals

This project uses ESPHome as the "programming environment", a proven environment for embedded IoT devices with HomeAssistant integration and support for thousands of sensors. Integration with SignalK is handled by the [EspHomeSignalK](https://github.com/batuakan/ESPHomeSignalK) external component, which subscribes to SignalK data paths and handles PUT requests.

- The display renders a fixed catalog of widgets; layouts, pages, paths, units, labels and themes change at runtime without a firmware build
- Widgets should not depend on each other
- Everything should be screen resolution agnostic, at least for 480x480 and 720x720 displays
- Reusable components are always preferred



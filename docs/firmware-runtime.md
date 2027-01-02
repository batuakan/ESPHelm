# esphelm_runtime: firmware reference

ESPHome external component in `firmware/components/esphelm_runtime/`. It shows layouts from the signalk-esphelm plugin on an LVGL display. Architecture: ADR-0007.

The tiles come from a **tile set**, a component of its own (ADR-0035). A firmware is built with exactly one: `esphelm_tiles_color` (`firmware/components/esphelm_tiles_color/`) for the colour displays, or `esphelm_tiles_mono` (`firmware/components/esphelm_tiles_mono/`) for black-and-white panels. The core is everything else: the client, cache, parser, prefs, alarm banner, footer, settings panel and history popup.

**Scope:** every page of the layout: grid pages with every tile type of the catalog, `chart` only with PSRAM. `hello.widgets` lists exactly these, so the plugin refuses to assign a layout that needs anything else.

## Configuration

```yaml
external_components:
  - source: { type: git, url: https://github.com/batuakan/ESPHomeSignalK, ref: main, path: components }
    components: [signalk]
  - source: { type: local, path: components }
    components: [esphelm_runtime, esphelm_tiles_color]

signalk:                          # no host: found with mDNS (ADR-0026); update_interval defaults to 1s

lvgl:
  pages:
    - id: esphelm_page
      widgets:
        - obj: { id: esphelm_container, width: 100%, height: 100% }

esphelm_tiles_color:              # the tile set (ADR-0035): exactly one per firmware
  extra_tiles: true               # false leaves the specialist tiles out (weather, forecast, tide,
                                  # performance, tack, hvac, race_timer; the C3, ADR-0064)

esphelm_runtime:
  container: esphelm_container    # LVGL obj the runtime owns (required)
  fonts:                          # ESPHome font ids (required); see firmware/fonts.yaml
    value: esphelm_font_value
    label: esphelm_font_label
    small: esphelm_font_small
    extra: [esphelm_font_medium, esphelm_font_huge]   # optional: more sizes for tile text
    digits: [esphelm_font_digits_large, esphelm_font_digits_huge]  # optional: glyphs "0123456789.-:" only
  board: waveshare-esp32-p4-86    # reported in hello
  touch: true
  stale_after: 15s                # default when a tile sets no staleAfter
  # max_layout_bytes: 65536       # override the computed capacity
  # store_dir: "."                # host build only: where the cache files go
  # backlight: display_backlight  # a dimmable light: layout brightness and screen timeout
  # time_id: sntp_time            # an ESPHome time source for the clock when SignalK has none
  # sound:                        # alarm tones and touch clicks (ADR-0033)
  #   rtttl: board_rtttl          # ESPHome's rtttl component (required)
  #   speaker: board_speaker      # its speaker, for the volume (else rtttl's gain)
  #   click: "click:d=32,o=7,b=250:c"   # optional: replace a tune (click, alert, warn, alarm, emergency)
```

All the fonts form one ladder, sorted by line height. Tile text picks the largest size that fits the tile (ADR-0017). `firmware/fonts.yaml` sets the sizes by substitution: P4 and the 720 SDL build use 28 / 42 / 64 / 96 / 144 px, the default 480 build 22 / 32 / 48 / 64 / 96, and the C3 14 / 20 / 28 / 40 / 56. The `digits` fonts (192 / 288, 128 / 192 and 80 / 112) have only the glyphs a number needs, so they're cheap even that large. Only a value tile's number uses them, while its text is numeric. The hello reports the ladder as `fontLineHeights` and `digitFontLineHeights`.

`backlight` is optional (ADR-0015). Without it, brightness is only logged, and the screen timeout covers the screen with black instead of switching the light off. The P4 config sets it and removes the hardware package's fixed `lvgl.on_idle`, so the layout's `screenTimeout` decides.

**Rotation** (ADR-0028): the layout's `settings.rotation` turns the display just before the layout's page is built (`rotate_()`, ESPHome's `LvglComponent::set_rotation()`, picture and touch), so a cached layout boots turned and a layout without it turns it back to 0. A change closes the panel and the history popup, the alarm banner cuts its text for the new width, and a `hello` with the turned size follows. A board allows it with `lvgl: rotation: 0`, which sets `USE_ESPHELM_ROTATION` and `capabilities.rotation`; elsewhere the setting is logged once and ignored.

**Sound** (ADR-0033): with `sound:`, the runtime plays alarm tones and touch clicks through ESPHome's `rtttl` (`sound.cpp`, `SoundPlayer`). An alarm sounds when its notification's `method` contains `"sound"` and it isn't acknowledged: `alert` and `warn` once, `alarm` every 5 s, `emergency` back to back (`esphelm_sound.h`, shared with `packages/schema/src/sound.ts`), stopped by an acknowledgement, the alarm clearing or the server going offline. A click plays when a touch lands on something with an event handler (one LVGL input-device callback), never over an alarm tune or on a wake touch. Volume, touch clicks and the mute come from the layout's `settings.sound` and the *Settings* tab. Muted (ADR-0047), nothing plays: a playing tune stops, no alarm starts (emergencies included) and no click; switched back on, the worst alarm still asking for sound plays at once. The footer shows a crossed-out speaker in the warn colour while muted (`Renderer::mute_icon_()`, drawn, no glyphs). The P4's hardware package wires the ES8311, the I2S speaker, the amplifier (GPIO53) and `rtttl`. `rtttl` plays through a `mixer` into an I2S speaker that never stops, warmed up by a silent tune at boot with the amplifier still off, so the codec doesn't pop when its clock starts. The other boards have no speaker, compile no sound code and leave `capabilities.sound` out of `hello`.

**The clock** (ADR-0024) is set from the layout's `clockPath` (default `navigation.datetime`, GPS time), and runs on `millis()` in between, so it keeps time offline. It's subscribed only when the layout has a clock tile or a clock screen saver. `time_id` is optional: any ESPHome `time:` component, used when SignalK hasn't sent a time for ten minutes: `homeassistant`, or `sntp` with `servers:` on the boat's LAN (its defaults are internet pool servers, and ESPHelm doesn't depend on the internet). No ready-made config sets it. A time before 2020 (a GPS without a fix) is ignored. With the layout's `screenSaver` set, the screen timeout dims the backlight to `screenSaverBrightness` and shows the time and/or date faintly instead of going dark; until the display knows the time it goes dark as before. The digits fonts need `:` for the time; a font without it is skipped for clocks.

Ready-made configs:

| File | Target | Status |
|---|---|---|
| `firmware/esphelm_sdl.yaml` | desktop, 480×480 | compile, run, e2e test. Test hooks: `esphelm_shot_request <file>`, `esphelm_page_request <n>`, `esphelm_tap_request <tile> [button]` (autopilot buttons: `-10 -1 +1 +10 auto wind route standby`; a value tile or a wind rose that records opens its history, `@history close\|10m\|1h\|6h\|<rose value name>` works its popup), `esphelm_exit_request`. `ESPHELM_TEST_HISTORY=<key>[,<key>…]` (a tile id, or `<rose id>/<name>`) seeds those values with a fixed curve, across north for angles, and keeps them still (goldens) |
| `firmware/esphelm_sdl_720.yaml` | desktop, 720×720 with the P4-86 font sizes | compile, 720 renders in the e2e test. It repeats `signalk_host`/`signalk_port` because `-s` on the command line does not override substitutions of the included `esphelm_sdl.yaml`; the e2e test refuses to run a build that isn't compiled for its test port |
| `firmware/esphelm_sdl_wide.yaml` | desktop, 1280×800 with the P4-86 font sizes | compile, renders in the e2e test: a square layout stretched to a landscape screen, the panel, and a layout with `settings.rotation: 90` turning it to 800×1280 |
| `firmware/esphelm_sdl_cyd.yaml` | desktop, 320×240 with the CYD font sizes | compile; a preview of layouts on the CYD (not in the e2e test) |
| `firmware/esphelm_sdl_mono.yaml` | desktop, 400×300 in black and white: the mono tile set (ADR-0035), 1-bit fonts | compile, e2e test against its own server: the `display.kind` in hello, a refused layout, zones, the panel, the inverted theme, an alarm, a gauge, heading tape and graph, a tile it doesn't have; every screenshot checked to hold only black and white |
| `firmware/esphelm_p4.yaml` | Waveshare ESP32-P4-86, 720×720 | compiles, checked on hardware |
| `firmware/esphelm_waveshare_p4_lcd43.yaml` | Waveshare ESP32-P4-WIFI6-Touch-LCD-4.3 Standard (SKU 33874), chip rev 3.2. The 480×800 portrait ST7701 panel uses custom MIPI-DSI timings and register settings in `hardware/waveshare-esp32-p4-wifi6-touch-lcd-4.3.yaml`. Reset on GPIO27, active-low backlight on GPIO26 at 5 kHz. Default 480 fonts, editor preview `color-480` | Compiles (3,218,083 B flash, 118,112 B static RAM). **Not yet run on hardware** |
| `firmware/esphelm_waveshare_p4_lcd43_rev1.yaml` | Same 4.3-inch Standard display with chip rev 1.3. ESP-IDF links a separate image for early silicon. Its board ID ends in `-rev1` so updates match the chip revision (ADR-0036) | Compiles (3,226,809 B flash, 117,918 B static RAM). **Not yet run on hardware** |
| `firmware/esphelm_waveshare_p4_lcd7.yaml` | Waveshare ESP32-P4-WIFI6-Touch-LCD-7, 7" 720×1280 portrait (`hardware/waveshare-esp32-p4-wifi6-touch-lcd-7.yaml`: ESPHome's `mipi_dsi` model `WAVESHARE-7-DSI-TOUCH-A`, the ILI9881C panel, reset GPIO27; GT911 touch; backlight PWM GPIO26, active high; the P4-86's C6 Wi-Fi, ES8311 speaker and amplifier pins). The P4-86's font sizes. Landscape through the layout's rotation (ADR-0028) | compiles (flash 3,630,505 B of 32 MB, static RAM 117,910 B); **not yet run on hardware** |
| `firmware/esphelm_guition_4848s040.yaml` | Guition ESP32-S3-4848S040, 4" 480×480, S3 with PSRAM (`hardware/guition-esp32-s3-4848s040.yaml`: ESPHome's `mipi_rgb` model `GUITION-4848S040`, GT911 touch, backlight GPIO38). The 480 font sizes of the SDL build | compiles (flash 1,799,787 B of 8 MB, static RAM 121,647 B); **not yet run on hardware** |
| `firmware/esphelm_waveshare_s3_lcd4.yaml` | Waveshare ESP32-S3-Touch-LCD-4, 4" 480×480, S3 with 8 MB PSRAM (`hardware/waveshare-esp32-s3-touch-lcd-4.yaml`: ESPHome's `mipi_rgb` model `WAVESHARE-4-480X480`, GT911 touch, a TCA9554 expander at 0x20 resetting the panel (pin 2) and touch (pin 0), inverted backlight PWM on GPIO44). Its buzzer (on/off only) isn't used, so no sound. The 480 font sizes of the SDL build | compiles (flash 1,866,431 B of 8 MB, static RAM 123,367 B); **not yet run on hardware** |
| `firmware/esphelm_waveshare_s3_lcd4v4.yaml` | Waveshare ESP32-S3-Touch-LCD-4, revision V4 (`hardware/waveshare-esp32-s3-touch-lcd-4-v4.yaml`): as above, but a CH32V003 at 0x24 (ESPHome's `waveshare_io_ch32v003`) resets the panel (pin 3) and touch (pin 1), carries the touch interrupt (pin 2), drives the backlight PWM and holds the buzzer (pin 6) off. No sound. The 480 font sizes of the SDL build | compiles (flash 1,860,439 B of 8 MB, static RAM 122,827 B); **not yet run on hardware** |
| `firmware/esphelm_cyd.yaml` | ESP32-2432S028R "cheap yellow display", 2.8" 320×240, ESP32 without PSRAM (`hardware/esp32-2432s028r.yaml`: ESPHome's `mipi_spi` model `ESP32-2432S028`, the micro-USB ILI9341 revision, turned to landscape by the panel; XPT2046 resistive touch, backlight GPIO21). No chart pages, 6 recorded values; dense layouts need bigger tiles at this size | compiles (flash 1,491,819 B, 81 % of its 1.75 MB app partition; static RAM 55,524 B); **not yet run on hardware**, touch calibration and orientation unchecked |
| `firmware/esphelm_wt32sc01.yaml` | Wireless-Tag WT32-SC01 (not the Plus), 3.5" 480×320, ESP32-WROVER-B: ESP32 with PSRAM and 4 MB flash (`hardware/wt32-sc01.yaml`: ESPHome's generic `mipi_spi` model `ST7796`, turned to landscape by the panel (MADCTL MV), backlight GPIO23; FT6336U capacitive touch on I2C GPIO18/19 with ESPHome's `ft63x6`, turned with the picture). The CYD's font sizes (previewed with `color-cyd`). PSRAM, so chart tiles and TLS (mbedTLS buffers in PSRAM); no LVGL rotation (its second buffer would be internal RAM). LVGL buffer 10 % in internal RAM (about 30 KB), where SPI DMA reaches it | compiles (flash 1,630,347 B, 89 % of its 1.75 MB app partition; static RAM 57,524 B); **not yet run on hardware**, orientation, touch mapping and colour order unchecked |
| `firmware/esphelm_rlcd.yaml` | Waveshare ESP32-S3-RLCD-4.2, 4.2" 400×300 reflective LCD, black and white, no touch, no backlight, S3 with PSRAM (`hardware/waveshare-esp32-s3-rlcd-42.yaml`: kylehase's `st7305_rlcd` driver, pinned to a commit, an ESPHome binary display, so `esphelm_tiles_mono: ink_on: true`; LVGL's `on_draw_end` sends each frame (not `update_when_display_idle`: since ESPHome 2026.10 that pauses LVGL's refresh timer for 5 minutes while the display's `is_idle()` is false, and this driver never disables its loop); PCF85063 clock as `time_id`; ES8311 speaker like the P4). Buttons: KEY is the next page (`@next`, a long press `@theme`), BOOT acknowledges (`@alarm ack`) | compiles; **not yet run on hardware** |
| `firmware/esphelm_c3_compile_check.yaml` | ESP32-C3 + 240×240 GC9A01A (placeholder pins) | compile-only check |

The device configs have no secrets (ADR-0026): `firmware/wifi.yaml` compiles in no network, only the setup network and its captive portal, and the SignalK server is found with mDNS. The SDL configs set `signalk_host`/`signalk_port` (the e2e passes them with `-s`); `firmware/esphelm_sdl_tls.yaml` reaches its server over HTTPS and WSS (`tls: true`).

**HTTPS and WSS (ADR-0043).** ESPHomeSignalK's `tls:` option: with mDNS (no `host:`), servers with SSL (`_signalk-https._tcp`) are found and preferred. The server's certificate is pinned on first use (SHA-256 of its DER, preference 10004) and required on every connection after; a changed certificate is refused until *Forget server*. The runtime's own clients (layout, hello, firmware, metadata, chart tiles) use the same base URL and pin (`server_tls.h`). The CYD and C3 set `tls: false` (no PSRAM); the WT32-SC01 has PSRAM and keeps TLS.

## What the display does

| Situation | Screen |
|---|---|
| Boot with a cached layout | the cached layout (`cur`, else `lkg`), before any network traffic |
| The setup network is up (ADR-0026) | "Set up Wi-Fi": a QR code to join it, its name and this display's password, then "choose the boat's network" (on a display at least 5:4 wide, such as the 400×300 RLCD, the code is on the left with the text beside it, and the footer is dropped if the text still does not fit: `esphelm_status_layout.h`); the menu button is in the corner |
| Wi-Fi not connected | "Joining Wi-Fi" |
| No server found yet (mDNS) | "Looking for a SignalK server" |
| No SignalK connection or token yet | "Connecting to SignalK" + host:port |
| Access request pending | "Approve this display in SignalK": *Security → Access Requests*, grant **read/write** |
| Approved, not adopted | "Adopt this display in ESPHelm" + device id |
| Adopted, no layout | "No layout assigned" |
| Layout rejected | "Layout rejected", with the first error code and pointer (only when nothing else is shown) |
| Value not updated within `staleAfter` | `--`, dimmed (gauge and bar keep their last position, dimmed; wind pointers dim) |
| Any layout | a footer with the page title and the settings menu button (ADR-0025); with more than one page also `<` and `>` (disabled at the ends) and "n/m" |
| The footer's title, on a layout with several pages (ADR-0056) | the page list below the banner: one row per page, the shown one highlighted; a row shows that page, `X` closes it |
| The footer's menu button (ADR-0025), or the status page's | the settings panel below the banner, in three tabs: *Settings* (brightness, Day / Dark / Night / Auto, *Screen off* with a screen timeout), *Network* (Wi-Fi and the SignalK server, ADR-0026) and *Info* (the display, SignalK, the layout and the clock); only its close button closes it |
| Zones change in the server's metadata (ADR-0020) | within seconds (at most about a minute) the visible tiles use them, replacing their own; the page is rebuilt once, without a new layout |
| A boot or a new layout, with a server that has history (ADR-0049) | graphs and history popups full at once: what the display hasn't recorded, and the gaps it recorded, are filled from the server's History API, angles too (ADR-0052); "History: N of M values filled from the server" in the log |
| The stream back after a minute or more offline, with a server that has history (ADR-0052) | "History: refilling N values after M s offline"; 90 s later the holes in the graphs are filled from the server |
| A tap on a value tile or wind rose that records (ADR-0018, ADR-0019) | its history popup below the banner: a button per value for a rose, live value, min/max, a line graph of the last 10 min / 1 h / 6 h (6 h with PSRAM only; angles drawn around their mean so north doesn't jump), "Collecting..." until there are two points; only its close button closes it |
| An active SignalK notification (`alert` … `emergency`) | the alarm banner at the top, which pushes the page down (ADR-0014): the worst unacknowledged alarm, "+N", ACK; a thin strip once acknowledged; "(offline)" without a server. An `alarms` tile on the page lists all of them from the same table, each with its age and ACK (ADR-0038) |
| Layout `settings` (ADR-0015) | the start page at boot and when the start page changes; the night theme while `environment.sun` is dusk or night, the day-side theme (day or dark, ADR-0034) otherwise (`autoTheme: sun`, the page is rebuilt); day/night brightness (dark uses the day one); after `screenTimeout` s without a touch (at least 10) the backlight goes off under a black cover that swallows the waking touch. An `alarm`/`emergency` switches it back on |
| A layout crashed the display (boot guard, ADR-0013) | the last known good layout (else the status page); the crashing layout is refused until a changed one is sent |
| A firmware update (ADR-0036) | the panel and popup close; full screen *Updating firmware* / *to X.Y.Z* with a progress bar, always in the day theme; *Restarting*, then the new firmware. On a failure *Update failed* and why, for 10 s, then the page again on the old firmware |

**Protocol** (`docs/plugin-api.md`):
1. After the token is approved and on every stream (re)connect, send `POST …/devices/hello`.
2. Subscribe to `plugins.esphelm.<deviceId>.version`. When it differs from the shown layout's ETag, `GET …/layout` with `If-None-Match`.
3. Run a fallback poll every 5 minutes.
4. If the plugin answers that the device is pending or has no layout, the screen clears.
5. If the plugin is unreachable, the cached layout stays up.
5a. When the hello response says `history: true`: after each applied layout, `GET …/devices/:id/history/<key>?windows=N` for every recorded value that wants it (not already filled; angles too since ADR-0052), one at a time, never while a hello or layout fetch is due. A 404, 400 or a refused answer marks the value done; an answer with nothing to fill is asked again after 2 minutes (3 tries); a 5xx or transport error is tried once more after a minute; a hello that turns `history` back on asks again for every value not yet filled (ADR-0049). When the stream comes back after at least 60 s down, every value with a gap asks again 90 s later (`request_refill()`, ADR-0052); the server's points fill the display's gaps as well as what it hasn't recorded.
6. With `ota: - platform: esphelm_runtime` (`firmware/ota.yaml`): subscribe to `plugins.esphelm.<deviceId>.firmware`; on an offer, download `GET …/devices/:id/firmware?request=` with the token, write it through ESPHome's OTA backend (MD5 checked) and restart; on a failure post `…/firmware/result` (ADR-0036).

**Subscriptions** are derived from the **visible page** (one listener per unique path of its tiles, including each wind rose's sources and slots), plus the layout version path and `notifications.*` for the alarm banner. ESPHomeSignalK batches changes: additions are an incremental subscribe; a removal is unsubscribe-all followed by a full resubscribe, and the server replays cached values, but only of the paths it newly subscribes. The runtime therefore keeps the last value of each subscribed path (as JSON, with the time it came) and hands it to the tiles of a page when it is built; values of paths no longer followed are dropped. So a page shows the latest values as soon as it is opened, including those sent only when they change (the course, a switch state, the anchor position), and a value that was stale stays stale.

## Pages and the footer (ADR-0009, ADR-0025)
- **Only the visible page exists.** Changing page deletes its LVGL objects and widgets and builds the next one, so memory stays at one page's worth (matters on C3/C6 without PSRAM).
- Every layout has a footer (since ADR-0025; before, only layouts with more than one page): the page title, the settings menu button and, with several pages, `<`, `>` and "n/m". Its height is 2.2 × the small font's line height (52 px with the 480² fonts). Presses are applied from `loop()`, never inside the LVGL event, because rebuilding the page deletes the button that was pressed.
- **The page list** (ADR-0056): on layouts with several pages, a tap on the footer's title opens `PageList` (`page_list.{h,cpp}`) on LVGL's top layer, below the alarm banner: *Pages* with a close button, then one row per page ("n  title", the shown page in the accent colour and scrolled into view), scrolling when they don't fit. A row shows its page and closes the list; `X` keeps the page. A new layout, the screen timeout, a rotation, a firmware update and the settings panel close it, and tiles under it can't be tapped. Test hook: `@pages` opens it, `@pages close` and `@pages page=<n>` (0-based) press its buttons.
- The page index survives a layout update with the same layout id (clamped if pages were removed). A new layout id starts at page 1. A reboot starts at page 1.
- There is no swiping; the legacy apps keep theirs.

## Settings panel (ADR-0025)
- **Opening and closing:** the footer's menu button (or the status page's, before there is a layout) opens `SettingsPanel` on LVGL's top layer, below the alarm banner, on its *Settings* tab; *Network* and *Info* are the others. Only the tab shown is built. Only its close button closes it; the screen timeout and losing the layout (e.g. the device is unassigned) close it too.
- **Brightness** is a slider for the theme shown: day and dark 5–100 %, night 1–100 %. It dims live and is saved when let go. On a board without a backlight it is only logged.
- **Theme:** *Day*, *Dark* and *Night* override the layout's theme and the sun; *Auto* hands it back. Day or Dark also becomes the day-side theme, which Auto comes back to at sunrise (ADR-0034); in two rows of two where four buttons don't fit.
- **Sound** (ADR-0033, only with `sound:`): a *Sound: on / off* button (ADR-0047), a *Volume* slider (10–100 %, saved when let go, with a click at the new volume) and a *Touch sounds* button (tap parts `mute`, `volume=<10-100>`, `touch-sounds`). While the sound is off, *Volume* and *Touch sounds* are greyed and do nothing. The host build has no speaker; `ESPHELM_TEST_SOUND=1` shows these rows and the footer's mute icon anyway, for screenshots.
- **Screen off,** shown when the layout has a screen timeout, switches off (or to the screen saver) at once.
- **Saved choices** are kept in `Slot::PREFS` (NVS key `prefs`; `esphelm_prefs.bin` on the host) by `display_prefs.cpp`.
  - **Format:** a self-checking record, `v=2;th=…;bd=…;bn=…;vo=…;to=…` plus the layout values they were chosen against. A `v=1` record (before sound) still reads, with no sound overrides.
  - **Read:** before the first layout, so they survive a reboot. A record that doesn't parse or has a value out of range is ignored.
  - **Dropped:** when a layout brings a different `theme`/`autoTheme` (theme choice), `brightness.day`/`.night` or `sound.volume`/`.touch` (that override), and a theme choice (not the day side) when the sun changes. The first sun value after a boot is not a change.
  - **Record:** `v=4;th=…;ds=…;bd=…;…;mu=…;…;Bm=…` (`ds`: the day side, -1 for the layout's; `mu`: the mute, ADR-0047); records `v=1` (before sound), `v=2` (before the dark theme) and `v=3` (before the mute) still read.
- **Information** (the *Info* tab, one column of sections that scrolls) is refreshed once a second while it shows.
  - **Display:** id, board, firmware, screen, uptime, free memory (internal, and PSRAM). Free memory is not on the host.
  - **SignalK:** server, stream, security (`HTTP`, `HTTPS, pinning`, `HTTPS`, `HTTPS, refused`; ADR-0043), deltas received and messages dropped, the last delta's age, subscribed paths. The counters come from ESPHomeSignalK.
  - **Layout:** name, version, where it came from (fetched, cached, last known good), pages, the plugin's state for the device.
  - **Clock:** UTC, its source, the time zone.
  - **Long values** are shortened with "..". Each section is a box with three labels (heading, names, values), so the row count of a section is fixed.
- **Network tab** (ADR-0026), rows refreshed like *Info*, with controls below each section:
  - **Wi-Fi:** network and signal (`USE_WIFI`), IP (`USE_NETWORK`), whether the setup network is on. While it is, its QR code, name and password.
  - **SignalK server:** address, host name, stream, security and the start of the pinned certificate's SHA-256 (ADR-0043). When the server presents another certificate, a note says so with its fingerprint; *Forget server* trusts the next one. *Change server* runs `SignalK::scan_servers()` and lists up to 6 of `servers_found()`; a tap calls `choose_server()`. *Forget server* asks *Yes* and calls `forget_server()`. With `host:` in the YAML: "Set in the firmware".
  - **Factory reset:** last, under its own heading (with `USE_ESPHELM_WIFI_SETUP`: no network in the YAML; tap part `factory-reset`). It asks *Yes*, then runs ESPHome's factory reset (`global_preferences->reset()`, which erases the whole NVS partition: Wi-Fi, token, server, cached layouts, the display's choices) and restarts into the setup network.

## Setup without configuration (ADR-0026)
- **Setup network password:** made once per display in `setup_ap_()` (before Wi-Fi starts: the runtime's setup priority is higher), 10 characters of `esphelm_wifi_setup.h`'s alphabet from the hardware RNG with `bootloader_random_enable()`, saved in `Slot::AP` (NVS key `ap`), checked on load. `__init__.py` refuses a `password` under `wifi: ap:`.
- **When it opens:** ESPHome's rules with `ap_timeout: 2min` and `provisioning: timeout: 10min` (`firmware/wifi.yaml`); after the first connection the runtime sets the AP timeout to 0, so it never opens again until a power-up.
- **Server binding:** ESPHomeSignalK saves the server it uses (ESPHome preference 10003, on the host build too: a file in `ESPHOME_PREFDIR`, default `~/.esphome/prefs/`) and accepts only that one after a restart; see its `server_discovery.h`.

## Widgets
All widgets are pure functions of (config, latest value, theme), redraw at most every 250 ms and only when something changed. Colours come from the theme (`colors_for`): **day** is light for sunlight (white page, light grey tiles `#E6EAEE`, dark text, white controls; the wind rose keeps the legacy red/green/orange/purple with a dark card), **night** is red on black with zones differing in brightness, not hue, and **dark** (ADR-0034) is the editor's dark theme: a `#0E141A` page, `#17202A` tiles, light text and full colours. `red_only()` (night) and `dark_page()` (night or dark) in `layout_model.h` say which a widget means.

**Where the code is** (ADR-0035):
- **The contract**, in the core: `widgets.h`. A tile set defines `colors_for()`, `make_tile_widget()`, `tile_types()` (the list `hello.widgets` sends) and `display_kind()` (`hello.display.kind`, sent only for `mono`).
- **Helpers every tile set uses**, also in the core: `widget_base.h/.cpp`, covering labels, font fitting (ADR-0017), value formatting, `Binding` (throttling and staleness) and scale steps.
- **The colour tile set** (`esphelm_tiles_color/`):
  - one file per tile type, `widget_<type>.cpp`, with its class and factory;
  - `tiles_color.cpp`: the theme colours, the tile list and `make_tile_widget()`, which picks the factory;
  - `widget_common.h`: the colour-only helpers (zone styles, the cell style, the history mark, `CornerValues`).

  A new tile type adds a file there, a case in the factory and a name in `tile_types()`.
- **Header-only geometry** (`esphelm_wind_rose.h`, `esphelm_engine.h` and the like) stays in the core, so a mono tile set can use it too.
- **The mono tile set** (`esphelm_tiles_mono/`): `value`, `bar`, `clock` and `position`, each an outlined frame (`mono_common.h`, `Frame`), `gauge`, `heading_tape` and `graph` (ADR-0042), each framed too, and `wind_rose` (ADR-0039) and `engine` (ADR-0040), each without a frame. The tiles drawn in a callback share `mono_draw.h` (arcs, flat lines, zone bands, wedges, centred text). Warn shows as a heavy frame, alarm and emergency as an inverted tile. Two colours: black on white by day, white on black for dark and night.
  - **The mono engine tile** (`mono_engine.cpp`, geometry and icons from the core's `esphelm_engine.h`, `esphelm_engine_shapes.h` and `esphelm_icon_raster.h`): the values, units, zones, redraw throttle and stale tracking are the colour tile's; only the drawing differs. Zones are in the ink only (normal a thin line, warn a dashed band, alarm and emergency a solid heavy band, ticks in an alarm zone a pixel heavier), the needles are black wedges (a stale gauge loses its needle), the icons are at least 24 px, the text is upright in the smallest font that fits. The tick numbers come from 160 px, the three small gauges and the corner values (`mono_corner_values.h`) from 180 px (`SLOTS_FROM`; the colour tile needs 260). Not drawn: the history popup (no touch).
  - **The mono wind rose** (`mono_wind_rose.cpp`, geometry in the core's `esphelm_rose_geometry.h`): the values, units, redraw throttle and stale tracking are the colour rose's (`Binding`, `paths()`, `on_value()`, `tick()`); only the drawing differs. A ring of ticks with the close-hauled sectors (starboard in solid blocks, port outlined), a compass card (an ink band with the points in the page colour, drawn as strokes and turned by the heading), the markers A (solid) and T (outlined) with their letters drawn as strokes so they turn with the marker, up to three values in the middle, and the corner values (`topLeft` to `bottomRight`, a copy of the colour set's `CornerValues`). Sizes: the heading in the middle from the colour rose's full tier (`WIND_ROSE_FIT`, 190 px with the 400×300 fonts, ADR-0051), the corner values from the compact tier (110 px), and the finer ticks, the eight compass points and the marker letters from 180 px (`DETAIL_FROM`), as a rose beside the page footer on the 400×300 display is only about 215 px. A stale marker is left out, as there is no grey to dim it. Not drawn: laylines, the target angle, the waypoint and the history popup (no touch).
  - **The mono gauge, heading tape and graph** (`mono_gauge.cpp`, `mono_heading_tape.cpp`, `mono_graph.cpp`, ADR-0042): the colour tiles' values, sizes and geometry, drawn in the ink. The gauge's zones are bands along its scale (normal a thin line, warn dashes, alarm and emergency solid), its needle a black wedge, centre zero a solid band from zero; the heading tape's strip has an outline, its markers keep their shapes and letters, a stale heading empties it; the graph's line and dashed grid are in the ink and its zones are a ruler beside the plot (dashes warn, solid alarm). The live value's zone shows on the frame of the gauge and the graph. No history popup.
  - **Pure black and white:** the core thresholds each flushed area to black or white (`esphelm_mono.h`, `USE_ESPHELM_MONO`), since LVGL anti-aliases rounded corners regardless. The fonts use `font_bpp: 1`.
  - **The settings panel** offers *Plain*, *Inverted* and *Auto*.
  - **`ink_on: true`** flips the pixels for an ESPHome binary display driver, which draws any colour but black in ink.
  - **The desktop build:** `firmware/esphelm_sdl_mono.yaml`, 400×300.
  - **Displays without touch** call `tap()` from their buttons: `@next` (the next page, round; the first press wakes a switched-off screen), `@theme` and `@alarm ack`.

| Widget | Drawn with | Notes |
|---|---|---|
| `value` | labels | the number in the largest font whose sample ("88" plus the decimals) fits the tile, with the caption and unit scaled alongside; a wider live value steps it down (ADR-0017). Coloured by `color` or `zones` (ADR-0016). With `history: true`, the tile records, is tappable and shows a small sparkline mark bottom-left (ADR-0018) |
| `gauge` | `lv_scale` (270°, round inner), zone sections, line needle | the value and unit sit in the open bottom of the arc, in the largest font that fits there (ADR-0017); below 160 px tick labels and the unit are dropped |
| `bar` | `lv_bar` | indicator colour follows the zone the value is in; vertical bars put the unit under the value. The value takes the largest font that fits beside or above the bar |
| `switch` | `lv_switch` | a tap sends a PUT of the new boolean (needs the read/write token). The switch shows the requested state at once and then follows the path's value; without a confirming value within 5 s it reverts and shows `!` |
| `switch` with `style: button` (ADR-0065) | the cell itself, a label and a round object | the whole tile is the button (darker while pressed). The text (`esphelm_switch.h`) in the largest font of the ladder at most `SWITCH_BUTTON_MAX_LINE_PERCENT` of the tile's height (never ruling out the smallest) in which it breaks at spaces into at most 3 lines, measured once at layout; else the smallest, a word too wide cut with "...", centred. Tiles under 128 px get 4 to 10 px of padding instead of 10. The LED top right, sized to the tile: green with a glow and the tile tinted (on), dark (off), amber blinking (a tap waiting, redrawn only when the blink flips), red with `!` (no confirmation within 5 s), a hollow ring (unknown or offline). Offline a tap is not sent |
| `position` | labels | latitude over longitude, formatted by `esphelm_position.h` (the same text as the editor, checked against `fixtures/position.cases.json`). The largest font of the ladder in which the widest text of the chosen format fits; it's chosen again when the page is laid out anew (alarm banner). Anything but two numbers in range shows `--` |
| `wind_rose` | two `lv_scale`s and a drawn overlay | the legacy wind page: a fixed ring relative to the bow (thick ticks every 30°, thin every 5°, wide red/green close-hauled sectors at 20–60°), a compass card inside it turning with the heading (the 16 points written along the band), triangle markers on the ring (orange A for apparent wind, purple T for true wind = `trueDirection − heading`), the heading ("12°T", or °M for a magnetic path) and big centre values. Night uses reds only. When any value in its `history` records, the whole rose is tappable and shows the mark in a free bottom corner (ADR-0019). Size tiers below |
| `autopilot` | labels and `lv_button`s | state (AUTO / WIND / TRACK / STANDBY), "TGT x°" and "HDG x°"; course buttons −10/−1/+1/+10, the configured mode buttons and STANDBY (on its own wide row when it wouldn't fit a quarter of the width). Rules below |
| `engine` | one object drawn in its draw callback (`widget_engine.cpp`, ADR-0032) | the legacy engine screen: a 240° RPM arc (zone bands outside the ticks, ticks red in an alarm zone, labels in hundreds with "x100" from 1000) and the `left`, `right` and `bottom` slot gauges with icons (SVG paths filled into an A8 mask at layout time by `esphelm_icon_raster.h`, drawn in the theme colour), red wedge needles, and up to four corner values (`CornerValues` in `corner_values.cpp`, shared with the wind rose; a bottom corner may sit in the arc's open bottom). Geometry and icon polygons from `esphelm_engine_shapes.h` (generated) and `esphelm_engine.h` (checked against `fixtures/engine.cases.json`). On the page background, like the rose. Slots from 260 px, labels from 160 px (`ENGINE_FIT`; sooner with smaller fonts, `fit_px`, ADR-0051); a stale value mutes its needle and icon |

**Wind rose size tiers** (`esphelm_sizes.h`, generated from `WIND_ROSE_FIT` in `packages/schema`, ADR-0010). The rose measures the shorter side of its cell after layout. The numbers below are for the 480 and 720 fonts; with smaller fonts each tier starts at `sizes::fit_px(px, fonts.smallest_line())`, e.g. 140 and 81 px with the CYD's fonts (ADR-0051):
- **full** (≥ 260 px): every tick, all 16 compass points, heading, slots. Slot values use the biggest font at which all of them fit inside the card: the value font, else the next full font of the ladder (ADR-0017), down to the small font. So a slightly smaller rose, e.g. while the alarm banner pushes the page down, steps down one size instead of straight to the label font.
- **compact** (≥ 150 px): ticks every 30°, only N/E/S/W on the card, no heading; as many slots as fit.
- **pointers** (< 150 px): ring, sectors and markers only.

**Performance graphics** (ADR-0029, `esphelm_wind_rose.h`): laylines, the waypoint W and the target angle bar are drawn on the markers overlay before the T and A markers, in every tier. Laylines run from the edge of the centre values (a sixth of the rose in the pointers tier) across the ring, `d/60` wide (the target bar half as wide again, across the ring only). Each graphic needs all its values fresh, else it isn't drawn; a SignalK beat or gybe angle that is stale or implausible gives way to the tile's fixed one. The rose subscribes to the extra paths only for the graphics that are on.

**Corner values** (`topLeft`, `topRight`, `bottomLeft`, `bottomRight`): a value over its caption, pushed into the tile's corner and aligned to its side. Each shows only in the full tier and when its box (value in the label font, else the small font, and the caption) lies outside the ring; otherwise it's hidden.

Ring, band and marker sizes scale with the rose (ring ≈ d/15, as on the legacy page). The rose tile uses the page background instead of the tile colour. Zone styles are kept per (state, arc width), so a gauge and a rose on the same page keep their own arc widths.

**Autopilot rules** (ADR-0011):
- **Engage:** the first tap on AUTO / WIND / TRACK arms it ("AUTO?", accent colour, "tap AUTO again to engage"). A second tap within 3 s sends a PUT of the mode to `statePath`. The arm expires after 3 s, and any other button cancels it. The request shows as "sending …" until the state value matches; after 5 s it shows "no response from the autopilot".
- **STANDBY** PUTs `standby` on one tap.
- **Course buttons** PUT ±1 / ±10 (a number, degrees) to `adjustPath`. They're enabled only while the state is fresh (within the default stale time) and not `standby` / `off` / `disabled`.
- **Offline** (no SignalK connection): every button is disabled, and the tile says "offline".
- **Size:** below `AUTOPILOT_FIT` (260×220 px of content) the tile shows status only, with no buttons. In narrow tiles TGT and HDG stack; in tiny ones HDG is dropped.
- Disabled buttons use the theme's dark colours (LVGL's grey recolour is turned off; this applies to the footer buttons too).

**Chart tiles** (`chart.cpp` in the colour tile set, and the core's `chart_store.cpp`, compiled with the colour set's `USE_ESPHELM_CHARTS`; ADR-0012 and ADR-0030; Web-Mercator maths ported from ESPTiles, MIT):
- **One store for every chart** (`ChartTileStore`, owned by the runtime): 256 px RGB565 map tiles (131,072 bytes each) in PSRAM, keyed by chart, zoom and tile. Charts are centred on the vessel, so charts of the same chart and zoom need the same tiles, and each is fetched and kept once.
  - **Budget:** set when the first tile is needed: 40 % of the free PSRAM, between 16 and 48 tiles (2–6 MB; logged as "Chart tiles: up to N"). Memory is allocated per tile as it arrives and reused.
  - **Wanting:** every tick, each chart tells the store which tiles cover its view, nearest to the vessel first. A tile wanted in the last second is never evicted; when the budget is full the least recently wanted other tile makes room, and if every tile is on screen, nothing more is fetched (the edges stay blank).
  - **Fetching:** the store alone uses the second HTTP worker (`GET …/esphelm/tiles/<chart>/<z>/<x>/<y>`, so tiles never delay hellos and layout fetches), one tile at a time, the most wanted first. A body must be exactly 131,072 bytes; anything else is dropped. 404 tiles stay blank; other failures are retried after 30 s. Each loaded tile is logged at debug level ("Chart tile … loaded").
  - **Lifetime:** kept across page changes while the layout has charts, so a chart page you come back to draws at once; freed when a layout without charts is applied.
- **Drawing:** each chart draws the store's tiles that cover its cell straight from the store in its draw callback (no image of its own), then the overlay: a vessel arrow along the heading, the anchor marker and the alarm radius (metres → pixels at the latitude and zoom). Without PSRAM it shows a message instead.
- **The active route (ADR-0037):** a chart following `navigation.course.activeRoute` tells the store the route id; the store fetches its points from the plugin (`GET /routes/<id>`, on the tile worker, before any map tile, If-None-Match so an unchanged route is a 304) on every course delta, checks every field (2–500 points, finite, |lat| ≤ 85, increasing indexes, body ≤ 16 KB) and keeps one copy for every chart. A refused or missing route draws nothing; the next waypoint still shows. Each chart draws the legs clipped to its view (sailed legs faint), a dot per point, the leg from the previous to the next waypoint bold, a thin line to the next waypoint, and the waypoint as a ring or, off the chart, an arrow at the edge (`esphelm_chart_route.h`) with the distance in nm from 260 px.
- **Panning (ADR-0059):** a drag on a chart with buttons moves the view: the LVGL events add up the finger's movement, `tick()` moves the middle of the view (kept as a position, so zooming keeps it), redrawing every 30 ms while the finger is down and asking for no tiles until it is lifted. Map tiles not in the store are drawn as empty squares (top and left edge, 2 px in the muted colour), so a drag shows how far the map moved. While panned the vessel is drawn where it is, or as a red arrow at the edge; a third button (the vessel's arrowhead) centres the chart on the vessel, as do 2 minutes without a touch (`ESPHELM_TEST_PAN_RETURN_MS` in the e2e) and an anchor alarm starting; the position line shows the middle of the view and "view <distance> nm". Logged as "Chart <id>: panned to …" and "centred on the vessel". Two fingers pinch to zoom: the runtime registers a listener on the board's `touchscreen:` (found from the config, no YAML; ESPHome's LVGL gets only the first finger) and keeps the first two in `Fingers`, turned with the rotation. While two fingers are on a visible chart the map is drawn scaled by their distance (tiles through LVGL's image scaling); when one lifts, the chart takes the nearest zoom (`esphelm_chart_view.h`). A chart following the vessel zooms about it and keeps following; a panned one zooms about the fingers. A drag starts after 8 px, so a second finger landing doesn't pan first. `tap("pan:<dx>,<dy>")`, `tap("centre")`, `tap("pinch:<scale>[:hold]")` and `tap("pinch:end")` for the e2e.
- **Heading up and course up (ADR-0060):** `orientation` (`north`, `heading`, `course`) picks which way is up; a compass button top left (a north needle and N, H or C) cycles it, kept in the map tile store per tile until a new layout. Heading up follows the heading, course up COG (holding its angle below 1 kn over ground, `cogPath`/`sogPath`), each while fresh; without it the chart shows north up, the letter muted and "no heading" / "no course" on the position line. The map turns when the direction moved 2° or more, at most every 250 ms, not while fingers are down. A turned chart draws its tiles and grid north up into one RGB565 buffer the view's diagonal on a side (a hidden `lv_canvas`, PSRAM, about 0.9 MB at 480×480 and 2 MB at 720×720, freed in north up), redrawn only when the map changes, and draws that turned in one pass (no seams between tiles); the overlay turns through `view_point_()`, drags and pinches are turned back into map directions (`esphelm_chart_view.h`). Logged as "Chart <id>: heading up" / "course up" / "north up" and "turned" / "shown north up". `tap("orientation")` for the e2e.
- **Size tiers** (`CHART_FIT` in `esphelm_sizes.h`): zoom + / − buttons (applied in the next tick, each chart keeps its own zoom) from 200 px on the shorter side; the bottom label "lat lon z" (with "position stale" when the position is older than the stale time) from 260 px; an ANCHOR ALARM banner when the anchor notification's `state` isn't `normal`/`nominal`, or below 200 px a red frame.
- **Night:** the map is darkened and tinted red (a recolour on each drawn tile).
- **Offline:** tiles already in the store stay; nothing is stored on flash, so a reboot without the server shows placeholders.

The PUT goes through ESPHomeSignalK `put_request`; signalk-server answers it only if a provider handles that path (e.g. a digital-switching plugin). The firmware does not read the PUT response, it trusts the value stream.

**Value formatting:**
- Numbers are converted with the shared unit table (`esphelm_units.h`, generated from `packages/schema/units.json`) and shown with `decimals` (default 1).
- Booleans show as `on` / `off`.
- Strings keep ASCII and `°`; any other character becomes `?`.
- Each tile redraws at most 4 times per second, and only when the text changes. The layout is never rebuilt on a value change.

## Untrusted input: capacity guards and fallback
The parser (`layout_parser.cpp`) validates the full v1 contract with the same codes as `validateLayout` (ADR-0007), plus these device-only guards:

| Guard | Value |
|---|---|
| Body size | 256 KiB with PSRAM; otherwise 16 KiB or a quarter of the largest free block, whichever is smaller (`max_layout_bytes` overrides). Checked from `Content-Length` before reading, and again while reading. |
| String length | 128 bytes |
| JSON nesting | 12 |
| Errors kept | first 16 |
| Free heap while building tiles | stop below 32 KiB (ESP-IDF) |

**History answers** (ADR-0049, `esphelm_history_backfill.h`): at most `HISTORY_BACKFILL_MAX_BODY` (16 KiB), read by a strict parser straight into a temporary point buffer (4.3 KB with PSRAM, 2.9 KB without; no JSON document). Exactly the asked key, N windows of 120 points, finite JSON numbers; anything else refuses the whole answer, logged, and the value records on its own. Angles (ADR-0052): the mean is wrapped into the unit's range, min and max moved by the same whole turns.

Any refusal keeps the current layout on screen and is logged with its code. A layout is written to `cur` only after it parsed **and** rendered, and is promoted to `lkg` after 30 s on screen.

**Persistence** (ADR-0002):
- **Storage:** NVS namespace `esphelm`, blobs `cur` and `lkg` on ESP-IDF. On the host: `esphelm_cur.bin` and `esphelm_lkg.bin` in `store_dir`.
- **Record format:** `magic | body_len | crc32 | etag_len | etag | body`. A torn or corrupted record is detected and ignored.
- **Boot guard** (ADR-0013): a third record, `boot` (`esphelm_boot.bin` on the host), holds the etag being shown, the crash count and a skipped etag. It's written before a layout is built and cleared after 30 s on screen. After a crash reset (panic or watchdog; on the host, any exit but a clean one), a fetched layout that never got cached is skipped at once, and a cached one after its second crash. The hello reports it as `recovery.skippedLayoutEtag`.

## Threading
- LVGL, SignalK callbacks and all runtime state live on the ESPHome main loop.
- HTTP runs on a worker (FreeRTOS task with 8 KB stack on ESP-IDF; `std::thread` on host). Only requests and results cross over, through a mutex-protected queue.
- ESPHomeSignalK's WebSocket task only queues complete messages.

## Memory

| Item | Measured |
|---|---|
| `value` tile (LVGL objects) | **≈1.8–2.0 KB** on the 64-bit host build (24 tiles = 49,136 B; 4 tiles = 7,136 B). |
| `switch` tile | ≈2.6 KB (8 tiles = 20,992 B) |
| `switch` button (ADR-0065) | ≈2.4 KB (seven buttons and a toggle = 19,232 B on the host build); its text kept once, nothing allocated per value |
| `gauge`, `bar` tiles | ≈2–2.7 KB each (energy page: gauge + bar + value = 6,416 B; engine page: 2 gauges + bar = 6,544 B) |
| `wind_rose` tile | ≈6.7–6.9 KB in full (full screen: 6,720 B at 720, 6,864 B at 480); 720 page with a 2x2 rose and five tiles: 23,936 B |
| `autopilot` tile | ≈11 KB with its 11 buttons (full screen at 480: 10,992 B); a status-only tile builds the same objects and hides the buttons |
| `position` tile | ≈1.7 KB (four tiles = 6,640 B) |
| `alarms` tiles (ADR-0038) | no table of its own (it reads the banner's, 16 or 8 entries); up to 8 rows of six LVGL objects each, made once with the tile (≈3 KB); a list of row indices per redraw; redrawn only when the table changes, or every 30 s for the ages |
| `chart` tiles (ADR-0030) | the shared store: up to its budget of 131,072 B map tiles in PSRAM (16–48, 2–6 MB), whatever the number of chart tiles, plus ≈80 B per slot; per chart tile ≈5 KB of LVGL objects and a few hundred bytes of state; up to one tile body (131 KB) in flight; an 8 KB second HTTP worker task; the active route: 12 B per point (up to 500, 6 KB), and up to 16 KB of body and its JSON document while it is read |
| Last values (page changes) | one map entry per subscribed path: the path, the value as JSON (tens of bytes; a position or course object about 100 B) and its time; the string keeps its capacity between updates, so a delta allocates nothing once the path is known |
| Zones from the server (ADR-0020) | 24 B per zone per tile that uses them, a second list of the layout's own zones, and one map entry per path with zones (SI, up to 16 zones); a transient 4 KB body per read. Nothing per value, nothing in flash |
| Value history (ADR-0018, ADR-0019) | per recorded value (a value tile, or one wind rose value), allocated when a layout is applied: 4,320 B with PSRAM (three windows × 120 points × 12 B, in PSRAM, up to 48 values), 2,880 B without (two windows, up to 6 values, only while 48 KB of internal RAM stay free); angles add 16 B of sums per window |
| `graph` tile (ADR-0021) | its recorded value (the row below) and, while its page is shown, ≈8.8 KB of LVGL objects with its 1.9 KB point buffer (four graphs with two zones = 35,152 B) |
| centre-zero gauge / bar (ADR-0023) | one more LVGL arc (gauge) or line (bar) and two labels for the ends |
| `clock` tile (ADR-0024) | up to four labels and a few bytes of state; nothing per update. The screen saver adds two labels to the sleep cover, created on first use |
| Wind rose performance graphics (ADR-0029) | four more bindings per rose (about 4 × 60 B plus their path strings), always made, subscribed only when their graphic is on; no LVGL objects (drawn on the markers overlay), nothing per update |
| `engine` tile (ADR-0032) | one LVGL object (≈5.2 KB with its cell on the host build, a full-screen tile), its RPM ticks worked out at layout time (≤ 81 ticks, ≈1.3 KB), four bindings, the slots' zones and an A8 mask per icon (side², ≈3.7 KB each at a full 720 tile, ≈1.7 KB at 480); nothing per update |
| `tank` tile (ADR-0067) | 11 LVGL objects in both sets, made once whatever rows show; three bindings and a few bytes of state; nothing per update (the fill is resized, two clipped labels moved, the labels set) |
| `battery` tile (ADR-0046) | 13 LVGL objects (12 mono), made once whatever rows show: ≈7 KB on the host build (a 2x1 tile and two 1x1 tiles = 21,600 B); six bindings and a few bytes of state; nothing per update (the fill is resized, the labels set) |
| `weather` tile (ADR-0054) | 7 LVGL objects plus 2 per detail row (at most 13), made once; the shown icon filled into an A8 mask at its size (side² bytes: at most 45 % of the tile's width squared, about 40 KB on a full 480×480 tile), again only when the icon or the size changes; the 13 icons are about 20 KB of flash; nothing per update (labels set) |
| `forecast` tile (ADR-0055) | 4 LVGL objects per day (at most 7), made once; an A8 mask per icon shown at the tile's icon size (side² bytes, about 1 KB for a 32 px icon), filled when that icon first appears; the runtime's last answer (`forecast::Data`, about 450 bytes) and its JSON in flash (`Slot::FORECAST`, under 1.5 KB); nothing per update (labels set) |
| `tide` tile (ADR-0057) | the keel (ADR-0058): about 60 bytes more per tile (the depth's running mean, the keel, its paths and text), no objects; 7 LVGL objects, made once; the runtime's last answer (`tide::Data`, fixed arrays, about 1.3 KB, one for all tide tiles) and its JSON in flash (`Slot::TIDE`, under 6 KB, written only when it changed); one static plot buffer (`tide::Plot`, about 2.4 KB) shared by every tide tile; the curve drawn in the plot's draw event, once a minute or when the answer changes |
| `performance` and `tack` tiles (ADR-0062) | 12 LVGL objects per performance tile, 9 per tack tile (colour and mono), made once whatever rows show; eight and seven bindings and their texts in fixed 16-byte buffers; nothing per update: the texts are recomputed at most four times a second and once a second for stale values, and a label is set only when its text changed |
| `race_timer` tile (ADR-0063) | 22 LVGL objects per tile (colour and mono), made once whatever rows show; signalk-racer's four numbers and two ends bound per tile, their texts each under 24 bytes; the countdown text is recomputed only when its second changes, the rest at most four times a second and once a second for stale values; the runtime's `RaceTimer` (about 64 bytes, one per display) and two listeners for `timeToStart` and `startTime`; no flash |
| `hvac` tile (ADR-0053) | 11 LVGL objects plus 2 per mode button (at most 19), made once whatever the size (the controls are hidden on small tiles); one binding (the temperature), up to five subscribed paths and a few bytes of pending state; nothing per update (labels set, states toggled) |
| `heading_tape` tile (ADR-0022) | four LVGL objects; the ticks are drawn in its draw callback from a stack list (at most 37) |
| History popup | about 25 LVGL objects while open (plus one button per wind rose value), none when closed; a 2 KB point buffer inside the runtime |
| Alarm banner | a fixed table (16 entries with PSRAM, 8 without; under 200 B each) and six LVGL objects, created on the first alarm |
| Footer | not counted above (built before the measurement starts); a few hundred bytes, now on every layout, with the menu button's three bars |
| Page list (ADR-0056) | 4 LVGL objects plus 2 per page while open, and the titles copied; none when closed |
| Settings panel (ADR-0025) | about 20 LVGL objects with the *Settings* tab, about 30 with *Info* (four per section), none when closed; the saved choices are one record of under 100 B in NVS |
| Sound (ADR-0033) | the five tune strings (under 200 B) and a few words of state in the runtime, one LVGL input-device callback; the I2S speaker's buffer (100 ms at 16 kHz, 16 bit: 3.2 KB), the mixer's buffers and ESPHome's speaker and mixer tasks, only with `sound:` (the P4); I2S writes silence all the time |
| Firmware updates (ADR-0036) | 6–7 KB of flash on every board; while an update runs, an 8 KB worker task, a 4 KB buffer, the HTTP client and four LVGL objects; nothing otherwise. The host build reads the whole image (its program, about 19 MB) |
| HTTPS and WSS (ADR-0043) | no measurable internal RAM on the PSRAM boards, whose mbedTLS buffers go to PSRAM (`CONFIG_MBEDTLS_EXTERNAL_MEM_ALLOC` in their hardware files; on the P4 342 KB free with TLS against 340 KB plain); about 22 KB of internal RAM with them inside (318 KB); 68 B of preferences; about 220 ms per HTTPS request (a handshake each). Off on the CYD and C3 |
| Rotation (ADR-0028) | a second LVGL draw buffer as large as the first while rotation is enabled in the YAML (in PSRAM on the P4 and the Guition); nothing per layout |
| Layout JSON | transient: body + ArduinoJson document, freed after parsing; the model keeps its own compact copies. Only wind rose tiles carry a `RoseConfig` |
| P4 runtime firmware, static | RAM 98,742 B (17.1 %), flash 3.37 MB (20.4 %; the settings panel with LVGL's slider and the delta counters 15.5 KB, the history popup, its circular maths and LVGL's chart widget about 40 KB of it, the graph tile 6.5 KB, the heading tape 7.1 KB, centre zero with LVGL's arc 9.8 KB, the clock and its screen saver 14.8 KB); the five full fonts (up to 144 px) are about 0.6 MB of that, the two digit fonts 197 KB |
| C3 compile check, static | RAM 112,768 B of 321,296 B (35.1 %), flash 1.48 MB of 1.8 MB (80.7 %) |

Widget figures are logged at DEBUG by the renderer per page (`Page n/m "id": k widgets, N bytes`) on the 64-bit host; on ESP32 pointers are half the size, so expect less.

The heap left on a C3 at runtime (after Wi-Fi and the 10 % LVGL buffer) hasn't been measured, because there's no C3 hardware yet.

## The editor's preview modules (ADR-0048)
`firmware/preview/` compiles the parser, renderer, `widget_base`, `value_history`, `alarms`, `chart_store` and one tile set to WebAssembly with Emscripten 4.0.10, together with LVGL, ArduinoJson, `lv_conf.h` and the rasterised fonts of an SDL build (`extract_fonts.py` copies the glyph arrays from its `main.cpp`). `shim/` stands in for the few ESPHome core headers the runtime includes. `harness.cpp` fills the widgets' inputs as `EsphelmRuntime::build_page_()` does and draws into an RGB565 framebuffer (LVGL's direct mode, `LV_COLOR_16_SWAP 0`), copied out as RGBA; the mono module thresholds each pixel as `esphelm_mono.h` does. Server zones go through `esphelm_apply_zones.h`, and which values record (for the history mark) through `esphelm_history_series.h`, both shared with the runtime. Values under `notifications.` also go into the alarm table, as the runtime's `notifications.*` listener does, so alarms tiles list them; the banner is never ticked, so it isn't drawn.

| Module | SDL build | Tile set |
|---|---|---|
| `color-480` | `esphelm_sdl.yaml` | colour |
| `color-720` | `esphelm_sdl_720.yaml` | colour |
| `color-cyd` | `esphelm_sdl_cyd.yaml` | colour |
| `mono-400` | `esphelm_sdl_mono.yaml` | mono |

`npm run generate:preview` builds all four into `packages/editor/src/preview/modules/` with a `manifest.json` read from the modules (kind and font line heights). Paths are mapped away (`-ffile-prefix-map`), so the bytes don't depend on the checkout. Change the parser, the renderer or a tile and the modules must be rebuilt: CI checks they're current.

## Tests
- `npm test` includes `firmware/test/parser.cpp.test.ts`. It compiles the parser with g++ (`-Wall -Wextra -Werror`) against ArduinoJson 7.4.3 (MIT), fetched from GitHub on first run into the git-ignored `firmware/test/.cache/` (`firmware/test/arduinojson.ts`; `ESPHELM_ARDUINOJSON=<dir with ArduinoJson.h>` for offline runs) and compares it with `validateLayout` on every fixture and on mutations. It also covers the device-only guards.
- `npm test` includes `firmware/test/preview.wasm.test.ts`: the committed preview modules render fixtures with the SDL e2e's values and are compared with its goldens (480, 720 and mono), with the tolerance of `compare_images.py`.
- `npm run build && npm run e2e:sdl` compiles `esphelm_sdl.yaml` for a test port (3993) and runs it against a real security-enabled signalk-server with the plugin. It checks:
  1. the access request asks for read/write
  2. the approval and adoption screens
  3. the assigned layout renders
  4. live SI values are shown converted (5.0 m/s → 9.7 kn)
  5. an edit is picked up via the version delta
  6. unsubscribe-all + resubscribe happens on the same socket
  7. stale values after the server stops
  8. a four-page layout (`fixtures/valid/multi-page-widgets-480.json`: value, gauge, bar, a full-screen rose, vertical bar, switch, and a Helm page with a 2x2 and a 1x1 rose next to engine tiles) renders with the footer; every page is shown through the page hook with live values
  9. tapping the switch (tap hook) sends a PUT, which a PUT-echo test plugin (`startSignalK({ putEcho })`) answers with a delta; the server has the new value and the switch follows
  10. stale values after the server stops
  11. the cached multi-page layout appears on a reboot without a server
  12. the 720×720 build (`esphelm_sdl_720.yaml`) starts offline from a seeded cache record (`firmware/test/cache_record.ts`) and renders `fixtures/valid/rose-and-engine-720.json` and the `helm-720` starter layout (rose and autopilot side by side)
  13. **the autopilot**, against the stand-in from `startSignalK({ autopilotSim: true })` (classic PUT interface; adjustHeading moves the target only while engaged):
      - +10 in standby does nothing
      - the first AUTO tap only arms; the second engages, and the server's state becomes `auto`
      - +10 moves the target by exactly 10°
      - an armed WIND expires after 3 s without sending
      - STANDBY is one tap
      - offline, even STANDBY is refused
  14. **chart tiles**, with the charts stand-in from `startSignalK({ chartSim: true })` (generated PNG tiles):
      - a chart filling its page: tiles through the plugin, the anchor and its radius
      - recentring after a 350 m move
      - zoom in through the hook (`esphelm_tap_request map zoom_in`)
      - the anchor alarm
      - panning (ADR-0059): a drag 300 px left with the vessel's edge arrow and the centre button (`18a-chart-panned`), the button back on the vessel (`18b-chart-centred`), a pinch held at 1.6× (`18c-chart-pinching`) then lifted to zoom 17, and a pinch in back to 16, still following the vessel, heading up (ADR-0060: waiting for a fresh heading, then turned 60°, `18d-chart-heading-up`; a drag while turned), course up (`18e-chart-course-up`) and north up again, the return by itself (20 s in the e2e), an anchor alarm centring a panned chart
      - a page whose chart the server doesn't have, and its grid of missing tiles panned (`20a-chart-grid`)
      - a 2x2 chart beside a rose and a 1x1 chart of the same chart (`fixtures/valid/chart-tiles.json`): each map tile fetched once, the small chart without buttons; zooming the big one fetches only its new zoom; leaving the page and coming back fetches nothing
  15. **the boot guard** (`ESPHELM_TEST_CRASH_ON=<tile id>` makes the host build abort while building that tile):
      - a fetched layout that crashes the display is skipped after one crash, refused when fetched again, and reported in the hello
      - offline, a cached layout that crashes is tried twice, then the last known good layout is shown, also after a normal restart
  16. **battery tiles** (`fixtures/valid/battery.json`, ADR-0046): the house battery discharging with every row ("14 h 20 left"), a 1x1 start battery in its alarm zone and an inverted BMS charging (`95-battery`); the house charging in bulk in its warn zone (`96`); its state of charge stale while the other values stay fresh (`97`); the night theme (`98`); the energy template at 720 offline (`720-05-energy`); the mono set's battery, alarm inverted and warn as a heavy frame (`mono-13`, `mono-14`)
  16b. **weather tiles** (`fixtures/valid/weather.json`, ADR-0054): the next hour from a forecast plugin's paths, an OpenWeather icon id `02d` with every row (`weather-01-day`); page 2 with the boat's sensors, a WMO code (63, rain) and a group text ("Clouds") (`weather-02-wmo`); the temperature stale after its 3 s while the rest stays fresh (`weather-03-stale`); a 1x1 tile on a 3x3 grid (`weather-04-small`); the night theme with `10n` (rain at night) (`weather-05-night-rain`)
  16c. **forecast tiles** (`fixtures/valid/forecast.json`, ADR-0055, against the harness's stand-in weather provider with fixed dates in 2030, the display's clock not set yet): five days in columns, three with rain in °F, seven in rows and two without a third line (`forecast-01-days`); the night theme (`forecast-02-night`); a full page of seven days (`forecast-03-week`); the provider failing at a new position and the display restarted, showing the answer kept in flash (`forecast-04-kept`)
  16d. **tide tiles** (`fixtures/valid/tide.json`, ADR-0057, against the harness's stand-in for signalk-tides, `tideSim`, with `navigation.datetime` 2030-01-07 10:00 UTC and the clock frozen with `ESPHELM_TEST_CLOCK=frozen`): a wide curve, a 1x1 tile with text only and one in feet with 12-hour times (`tide-01-day`); night (`tide-02-night`); the stand-in failing and the display restarted, showing the answer kept in flash and retrying in 10 minutes (`tide-03-kept`); no station near asks again in 6 hours, the last answer greyed out with "No station near" in the caption (`tide-08-no-station`) and still so after a restart; offline at 720 from flash with `ESPHELM_TEST_CLOCK=frozen@2030-01-07T10:00:00Z` (`tide-04-720`); the mono build's tiles (`tide-05-mono`); the keel on the curve (`fixtures/valid/tide-keel.json`, ADR-0058) with 2.6 m and 1.2 m under the keel, the boat still (`tide-06-keel`), and in the mono build with 1.2 m (`tide-07-mono-keel`)
  16e. **performance and tack tiles** (`fixtures/valid/sailing.json`, ADR-0062): a boat without a polar plugin or a waypoint, the speed, TWA and a VMG from them, "No waypoint" (`99a-sailing-no-polar`); upwind on starboard at 90 % (warn) with "Head up" and the layline 9 min on (`99b`); on the layline, on target: "Tack now" (`99c`); downwind on port gybe in the alarm zone (`99d`); the mono set's, the zone as the frame and "Tack now" inverted (`mono-15-sailing`, `mono-16-sailing-tack-now`)
  16e2. **race timer** (`fixtures/valid/race-timer.json` with a second page, ADR-0063; the harness's signalk-racer stand-in (`racerSim`), which answers and logs the PUTs but doesn't tick: the test publishes `navigation.racing.*`; the display's clock frozen with `ESPHELM_TEST_RACE=frozen` and moved on by `@race advance:<ms>`): idle, "Ping both ends" (`99e-race-idle`); *Boat end* and *Pin end* send `setStartLine` stb and port at the bow; *Start*, *Sync*, +1 and −1 send `setStartTime` start, sync and adjust ±60; the last minute in amber with the line 48 m, 19 s to it, the burn and "Pin +12 m" (`99f-race-last-minute`); over the line with 8 s left, after a page change and back, red with OCS (`99g-race-ocs`); after the gun (`99h-race-racing`); a restart after the gun with the clock at 12:07:30 counts the race from signalk-racer's start time 12:05:00 (`99i-race-restarted`); the mono set's, the last minute as the heavy frame (`mono-16b-race`)
  16e3. **switch buttons** (`fixtures/valid/switch-buttons.json`, ADR-0065; the harness echoes the boiler's and anchor light's PUTs, not the shore limit's): seven buttons with long labels, one named from its path and one with no value (a hollow LED), beside a toggle (`99s-switch-buttons`); a tap turns the boiler on, a tap on the shore limit is reported unconfirmed after 5 s, red with "!" (`99t-switch-buttons-tapped`); night (`99u-switch-buttons-night`); 1x1 buttons in a 4x4 grid, centred, "Omvormer" cut with "..." at 480 (`99v-switch-buttons-small`); offline at 720, every LED a ring (`720-switch-buttons-offline`)
  16f. **hvac tiles** (`fixtures/valid/hvac.json`, ADR-0053; the harness echoes the heater's PUTs, not the fridge's): off (`hvac-01-off`); a tap on power sends one PUT; three + taps send one PUT of level 6 (`hvac-02-level`); *Auto* sends the mode as a string and + then the target in kelvin, 296.15 (`hvac-03-auto`); the fridge's + shows 4.5 pending (`hvac-04-pending`), goes out as 277.65 and is reported unconfirmed after 5 s; a 3x3 grid shows status only and ignores taps (`hvac-05-small`); night (`hvac-06-night`)
  16b. **tank tiles** (`fixtures/valid/tank.json`, ADR-0067): fresh water, fuel in gallons, black water and ballast (its volume from level × capacity) at normal levels in their colours, the number changing colour at the fill (`98c-tanks`); fresh water low and black water nearly full in their alarm zones, filled and framed red, ballast's volume from its capacity (`98d`); fresh water stale while the others stay fresh (`98e`); the night theme (`98f`); offline at 720 (`720-tanks-offline`); the mono set's tanks, alarms inverted (`mono-13b`, `mono-13c`)
  17. **alarms**: a depth alarm and a battery warning show in the banner (worst first, "+1"); tapping shows the next; ACK goes to the plugin, which silences the alarm on the server; both acknowledged give the strip; an escalation to `emergency` shows the full banner again; back to `normal` clears it

  18. **display settings**: a layout with `startPage`, `autoTheme: sun` and a 10 s `screenTimeout` opens on its start page; `environment.sun` = dusk switches to night with the night brightness; the screen goes off after 10 s, an alarm switches it on, and so does a touch (`esphelm_tap_request @screen`); switching the theme on the display (`esphelm_tap_request @theme`) from night to day holds while the sun stays down and is handed back to `autoTheme` at sunrise

  17a. **page list** (ADR-0056): a layout of nine pages; `@pages` opens the list (screenshots at 480, at 720 and on the mono build), `@pages page=7` shows page 8, a tile under the list isn't tapped, `X` keeps the page and a new layout closes the list
  17b. **settings panel** (ADR-0025): the footer's menu button (`@menu`) opens it on *Settings* (screenshots by day and at night, at 720 too), and `@settings tab-info` shows *Info* (by day, and at 720); `@settings tab-network` shows *Network* ("Set in the firmware" at 480; at 720 with `ESPHELM_TEST_SERVERS=fixed`: the server buttons, the list of two made-up servers, picking one, the *Forget server* question, *Cancel* and *Yes*); *Night* and the slider (`@settings night`, `@settings brightness=15`) are applied and saved, come back after a restart (the sun's first value doesn't undo them), and another night brightness from the editor replaces the display's; *Auto* hands the theme back; *Screen off* switches off at once; *Dark* (ADR-0034, screenshots of the panel and of the page with an alarm) keeps the day brightness, becomes the day side so dusk shows night and sunrise dark again, and the footer toggle goes dark to night and back to automatic (dark); a saved record that is not valid is ignored. `ESPHELM_TEST_INFO=fixed` writes "test" for the values that change by themselves

  19. **position tiles**: the four formats of one live position (two wide tiles, two single cells in a smaller font), then a value that isn't a position (`--`)

  20. **value tile colours**: six fixed colours, a depth in its warn zone, a voltage in its alarm zone over the tile's own blue, an engine temperature in a normal zone; by day, at night and in the dark theme

  21. **text sizes** (`fixtures/valid/value-sizes.json`): a full-width, a 2x2 and four single-cell value tiles at 480 with live values (a temperature of "500" steps down a size), and the same layout offline at 720

  22. **value history**: a tile without `history` opens nothing; a tile on page 2 without values shows "Collecting..."; the close button closes the popup; a live SOG sent every second becomes points of the graph; with a seeded curve (`ESPHELM_TEST_HISTORY`): the page with the marks, the 10 min and 1 h windows, an alarm banner over the popup, night, and the page unchanged after closing; the wind roses (a mark on the one that records, a tap on the other does nothing, its first value recording live, the popup's value buttons, the apparent wind angle and a heading tile across north without a jump); the popup and a rose's popup at 720
  21b. **zones from the server** (ADR-0020): zones put on the server replace a value tile's and a gauge's own and reach a bar without any, with no new layout fetched; a changed zone is followed; rubbish and an emptied list bring the tile's own back, pixel for pixel.
  21c. **graph tiles** (ADR-0021, `fixtures/valid/graph.json`): a live SOG becomes a line on its tile; with seeded curves, a 2x2 depth graph with a zone band, a fixed-range SOG, a heading across north and a 6 h barometer without axis labels, by day and at night; a tap opens the popup on its value; the same page offline at 720, and in the dark theme
  21d. **heading tapes** (ADR-0022, `fixtures/valid/heading-tape.json`): three tapes at 480 with live values (across north, COG right of centre, the target left, the waypoint bearing off the left edge; a magnetic 60° tape; a 1x1 tape without markers), a turn to 20°, a marker gone stale on its own, night; and offline at 720 (muted, "--", no markers)
  21e. **centre-zero gauges and bars** (ADR-0023, `fixtures/valid/center-zero.json`): a rudder and a rate of turn (port/starboard), a house current (−50…20, plus/minus) and a vertical start current, with live values one way, then the other way round, and at night; offline at 720 (no fill, "--")

  21g. **setup** (ADR-0026, offline from an empty flash, `ESPHELM_TEST_SETUP=ap|joining` standing in for Wi-Fi): the *Set up Wi-Fi* screen with its QR code, the status page's menu button opening the panel, the *Network* tab with the setup network, and "Joining Wi-Fi"
  21f. **clocks** (ADR-0024, `fixtures/valid/clock.json`, clock frozen with `ESPHELM_TEST_CLOCK=frozen`): "--" before a time arrives; `navigation.datetime` 09:05 UTC in July shown as 11:05 in Stockholm summer time, 12-hour with seconds, UTC with a dmy date, and a weekday date; night; the screen saver with the time and date after a 10 s timeout, and a touch waking it; a 2015 GPS date is ignored; offline at 720 ("--")
  21h. **mounting rotation** (ADR-0028, `fixtures/valid/rotation.json`): at 480 online, a layout with `settings.rotation: 90` turns the display and the plugin's device list shows the new `hello` (rotation 90); after a restart the cached layout turns it before its page is built; a layout without it turns it back. The 1280×800 build offline: a square layout stretched to it, the panel, then the rotation layout turns it to 800×1280 (portrait page and panel)
  21i. **wind rose performance** (ADR-0029, `fixtures/valid/rose-performance.json`): at 480 with live values, upwind on starboard tack with the laylines at the fixed beat angle and the waypoint W; SignalK's beat angle moves them and the target bar appears; downwind on port at SignalK's gybe angle; the true wind gone stale: the laylines and the bar go, A and W stay; then upwind again in the dark theme
  21j. **engine tiles** (ADR-0032, `fixtures/valid/engine.json`): at 480 with live values (1800 rpm, 3.5 bar, 40 % fuel, 85 °C, and engine hours, alternator, exhaust and fuel rate in the corners where they fit), then every needle in an alarm zone, night, the fuel level gone stale (its icon and needle muted) while the others stay live, and page 2's smaller tiles without their gauges, then page 1 in the dark theme; offline at 720 the full tile and page 2's 2x2 tiles with their gauges (labels instead of icons, a battery icon)
  21k. **firmware update** (ADR-0036): a copy of the SDL program says hello with `capabilities.ota` and its build (the program's sha256); the program with bytes appended is uploaded, the plugin reads it as `sdl-480`, the display downloads it, ESPHome's host backend replaces the program and starts it, and the next hello completes the update; then an image damaged on the server: the display refuses it (MD5), shows why (`87-update-failed`), tells the plugin and carries on
  The screenshots are compared with `firmware/test/golden/*.png` (`UPDATE_GOLDEN=1` re-records them; review them by eye before committing). It needs an X display, the ESPHome CLI (`ESPHOME`), and Python with Pillow (`PYTHON`). `ESPHELM_SIGNALK_REF=<branch or sha>` builds against another ESPHomeSignalK ref than `main`, to try a change there before it is merged. Each SDL build has its own device id, made by ESPHomeSignalK from the node name and host MAC; the e2e computes the same (`hostDeviceId`).

## Releases (ADR-0031)
`.github/workflows/release.yml` builds the P4-86, P4 4.3-inch (both chip revisions), P4 7-inch, Guition 4848S040, Waveshare S3-Touch-LCD-4, CYD, WT32-SC01 and RLCD firmware on a pushed tag and creates a **draft** GitHub release with each board's `.factory.bin` (esptool, at 0x0) and `.ota.bin` (for updates from the editor, ADR-0036, or the captive portal's upload), `manifest.json` (board, tile set, version, size, md5 and sha256 of each `.ota.bin`, read from its image marker; what the plugin's *Check GitHub* reads) and `SHA256SUMS`. `.github/workflows/firmware-boards.yml` compiles the same boards and the C3 compile check after each merge to main that touches `firmware/` (or by hand, *Run workflow*), publishing nothing; each build's flash and RAM use is in the run's summary.

1. Bump `ESPHELM_FIRMWARE_VERSION` in `esphelm_runtime.h` in a PR, and `signalk-esphelm` and `@esphelm/editor` to the same version (ADR-0050; `firmware/test/versions.test.ts` checks it), with the release's section in `CHANGELOG.md` (from `## Unreleased`, ADR-0045), and merge it.
2. Tag the merge commit and push the tag: `git tag v0.5.0 && git push origin v0.5.0`. A tag that doesn't match `ESPHELM_FIRMWARE_VERSION` fails before building; `v0.5.0-rc.1` makes a draft prerelease.
3. The notes start with *What changed*, the release's section of `CHANGELOG.md` (a tag without one fails; a prerelease may use *Unreleased*); the SignalK App Store shows them as the plugin's changelog. The run pins ESPHomeSignalK's `main` to one commit for every board (`-s signalk_ref <sha>`; the board files default to `main`) and names it in the notes. All P4 builds get esp-hosted-firmware v2.9.3, checked against the sha256 in `hardware/waveshare-esp32-p4-86.yaml`. When that pin changes, change `ESP_HOSTED_VERSION` in the workflow with it.
4. Flash the draft's files on hardware, then publish the release.

## Hardware check (Waveshare ESP32-P4-WIFI6-Touch-LCD-4.3 Standard)

The 4.3-inch and 7-inch boards share C6 Wi-Fi, GT911 touch, ES8311 audio and LVGL settings in `hardware/waveshare-esp32-p4-wifi6-touch-lcd-common.yaml`. The [4.3-inch panel settings](https://github.com/waveshareteam/ESP32-P4-WIFI6-Touch-LCD-4.3/tree/da28106077ef6c514b75948d07173a9f218a9050/examples/arduino/libraries/board_config) include a different backlight polarity and ST7701 initialization sequence.

1. Connect the USB-to-UART port and [check the chip revision](https://docs.waveshare.com/ESP32-P4-WIFI6-Touch-LCD-4.3/FAQ). With `firmware/network_adapter_esp32c6.bin` in place, run `esphome run firmware/esphelm_waveshare_p4_lcd43.yaml` for rev 3.2 or `esphome run firmware/esphelm_waveshare_p4_lcd43_rev1.yaml` for rev 1.3.
2. Check the I2C scan for the GT911 at 0x5D or 0x14 and the ES8311 at 0x18. The *Set up Wi-Fi* screen should fill the 480×800 panel in portrait with no stripes or colour swaps.
3. Join the setup network, approve the display in SignalK and send a layout. Check that the editor reports 480×800 and offers updates for the correct revision.
4. Tap all four corners, then set *Display settings → Mounted* to 90° or 270°. The picture and touch should rotate together to 800×480.
5. Increase *Brightness* and check that the panel gets brighter. Use *Screen off* and tap once to wake it. Test a click or alarm with a speaker connected.

## Hardware check (Waveshare ESP32-P4-WIFI6-Touch-LCD-7)
1. Flash over USB: `~/venv/bin/esphome run firmware/esphelm_waveshare_p4_lcd7.yaml` (with `firmware/network_adapter_esp32c6.bin` in place, as for the P4-86).
2. The log's I2C scan shows 0x5D or 0x14 (the GT911) and 0x18 (the ES8311).
3. *Set up Wi-Fi* shows upright in portrait, with correct colours, no shifted or torn picture (the panel's timings are ESPHome's for the 7-DSI-TOUCH-A).
4. Touch lands where you tap, in all four corners.
5. *Settings → Brightness* dims the backlight, not the reverse (else set `inverted: true` on the backlight output); *Screen off*, then a tap wakes it.
6. A layout with *Mounted* at 90° in the editor turns to landscape, and touch follows.
7. A touch click or an alarm tone plays on a speaker on the 2-pin connector.
8. After setup the server is found, a layout shows, and the picture doesn't jump when a layout is saved.

## Hardware check (Waveshare ESP32-S3-Touch-LCD-4)
1. Flash over USB: `~/venv/bin/esphome run firmware/esphelm_waveshare_s3_lcd4.yaml`.
2. The log's I2C scan shows 0x20 (the TCA9554) and 0x5D or 0x14 (the GT911). 0x24 instead means revision V4 (a CH32V003): flash `esphelm_waveshare_s3_lcd4v4.yaml`. 0x38 means the older CH422G revision, which neither file drives.
3. *Set up Wi-Fi* shows upright, with correct colours (not inverted, red and blue not swapped).
4. Touch lands where you tap, in all four corners.
5. *Settings → Brightness* dims the backlight, not the reverse; *Screen off*, then a tap wakes it.
6. After setup the server is found, a layout shows, and the picture doesn't jump when a layout is saved.

## Hardware check (Waveshare ESP32-S3-Touch-LCD-4, revision V4)
1. Flash over USB: `~/venv/bin/esphome run firmware/esphelm_waveshare_s3_lcd4v4.yaml`.
2. The log's I2C scan shows 0x24 (the CH32V003) and 0x5D or 0x14 (the GT911); the buzzer stays silent after boot.
3. Then steps 3 to 6 of the check above.

## Hardware check (P4-86)
All steps below were checked on the P4-86 (2026-11-05). Keep them for new boards and for changes that touch them.

Flash with `~/venv/bin/esphome run firmware/esphelm_p4.yaml`, then check:
1. The display shows **"Approve this display in SignalK"**. In the SignalK admin UI, *Security → Access Requests* lists "ESPHome device: esphelm-p4" asking for read/write. Approve it.
2. Within a few seconds the screen shows **"Adopt this display in ESPHelm"** with the device id. `GET /plugins/esphelm/api/devices` lists it as pending.
3. Adopt it and assign a layout (e.g. `packages/schema/fixtures/valid/grid-2x2-values-480.json`). The grid appears without a reboot, and the values update and are converted.
4. Unplug the SignalK server's network. After `staleAfter` the values show `--`, and the layout stays up.
5. Power-cycle the display with the server still unreachable. The same layout comes back immediately.
6. Watch the log for `Page n/m "…": k widgets, N bytes of LVGL objects`; that's the real per-page memory on the P4.
7. Assign `packages/schema/fixtures/valid/multi-page-widgets-480.json` (or a template from the editor). The footer is at the bottom; `<` and `>` change pages, and are greyed out at the ends. Check that the buttons are easy to hit with a finger.
8. Gauges, bars and the wind rose look right at 720×720 (label sizes, needle length, sectors at ±20–60°). Assign the *Sailing (large display)* template from the editor: a 3x3 rose next to SOG/STW/depth with engine tiles below. All three centre values should be readable at a glance.
9. A switch tile on a path with a real PUT handler toggles the device; on a path without one it reverts after 5 s with `!`.
10. **Autopilot** (at the dock, or with the pilot's drive disconnected first). Assign the *Autopilot* or *Helm (large display)* starter layout.
    - With the pilot in standby, ±1/±10 are greyed out and do nothing.
    - One tap on AUTO shows "AUTO?" and nothing happens. Tapping AUTO again within 3 s engages the pilot, and the display shows AUTO.
    - +10 moves the pilot's target 10° to starboard. STANDBY disengages on one tap.
    - Check that the buttons are easy to hit and that you can't engage by brushing the screen.
    - If your pilot only implements SignalK's v2 Autopilot API, nothing will respond (no bridge yet); say so and I'll add it.
11. **Chart** (needs a SignalK charts plugin with a raster PNG/JPEG chart, e.g. MBTiles). Add a chart page (or a chart tile) in the editor, pick the chart, and Save & send.
    - Tiles appear around the vessel within a few seconds, and the vessel arrow points along the heading.
    - Zoom + / − refetch the map. Moving (or a changing position) recentres it without blank flashes for tiles that stay in view.
    - With the anchor alarm plugin: the anchor and the circle match its radius, and the circle and banner turn red when it alarms.
    - Check the log for "Chart …" warnings, and how long a full screen of tiles takes.
12. **Alarms.** Raise a notification, e.g. set a shallow-depth alarm in the zones of `environment.depth.belowTransducer`, or use the anchor alarm plugin with a small radius.
    - The banner appears at the top within a second and pushes the page down; nothing on the page is hidden under it.
    - ACK is easy to hit. After ACK, apps that play sounds (e.g. the SignalK admin's notification sound, or KIP) go quiet, and the banner shrinks to a strip.
    - Make the alarm worse (`alarm` → `emergency`): the full banner comes back.
    - At night, the banner is dark with red text, with no bright area.
13. **Battery.** Add a *Battery* tile in the editor; it should pick your battery by itself (check the paths in its drawer). Save & send.
    - The fill follows the state of charge, and its colour changes at 40 % and 20 % (or at your server's zones).
    - The current's sign: while charging, the state line says *Charging* (with the charger's mode if you set its path). If it says *Discharging* while the charger runs, tick *Invert current*.
    - The time left looks like your battery monitor's. Without a power path, the power is voltage times current.
    - The text fits at the tile sizes you use, 1x1 included (it keeps the battery and its % only when short).
    - On the RLCD: the fill and the inverted alarm tile read well in sunlight.
13a. **Tanks** (needs tank senders on the server, `tanks.<fluid>.<id>.currentLevel`). Add a *Tank* tile per tank in the editor, or *Add page → Tanks*; pick each tank in its drawer. Save & send.
    - The fill follows the level, in the fluid's colour (fresh water teal, fuel orange, waste brown).
    - The number reads over the fill: white on the coloured part, the theme's text above it, with no ragged edge where the level crosses it.
    - Low fresh water or fuel (below 25 %, 10 %) and a nearly full waste tank (above 75 %, 90 %) fill amber or red and frame the column.
    - The volume matches your tank monitor's; without a volume path it is the level times the capacity.
    - At night the fill is red and the number on it black.
13b. **Weather** (needs a forecast on the server, e.g. openmeteo-signalk, or outside sensors). Add a *Weather* tile; with a forecast it fills its paths by itself. Save & send.
    - The icon matches the sky (and is a moon at night with an icon id ending in `n`).
    - The temperature, low and high and wind agree with `environment.forecast.*` in the SignalK data browser.
    - Nothing greys out between the hourly refreshes; with the server off for more than two hours, the values go "--" and the icon muted.
13c. **Forecast** (needs a weather provider for SignalK's Weather API, e.g. the signalk-virtual-weather-sensors plugin, and a position). Add a *Forecast* tile; the drawer says when the server has no forecast. Save & send.
    - The days match `/signalk/v2/api/weather/forecasts/daily?lat=…&lon=…` (the provider's highs and lows, its descriptions as icons), the first one "Today".
    - Unplug the network and power-cycle: the forecast is still shown (from flash), and drawn muted after 12 hours.
13d. **Tide** (needs the signalk-tides plugin and a position within 100 km of a tide station). Add a *Tide* tile; the drawer names the station, or says why the preview shows an example. Save & send.
    - The highs and lows on the curve and under it match signalk-tides' own app (times in the layout's time zone).
    - The dot at "now" moves along the curve over an hour, and the triangle points up while the tide rises.
    - The caption names the station signalk-tides picked (the one the drawer names), not "Tide".
    - Unplug the network and power-cycle: the curve is still shown (from flash), and drawn muted after 36 hours.
13e. **The keel on the tide** (ADR-0058; needs 13d and a depth sounder publishing `environment.depth.belowKeel`). In the tide drawer tick *Seabed* and set *Shallow below* to 20 m, so it shows at any depth. Save & send.
    - At rest, within a minute the keel shows as a line with the seabed under it, and the text reads "Least …" with the water you'd have at the next low (the depth now less the tide's fall to that low).
    - Under way above 1 kn the keel disappears within a minute; it comes back when you stop.
    - Disconnect the sounder: the keel disappears after the stale time.
13f. **HVAC** (needs something publishing heater paths, e.g. the local heater package on the P4). Add an *HVAC* tile; with the heater on the server it fills its paths by itself. Save & send.
    - Power: one tap switches the heater; the switch shows the state the heater reports (a "..." while waiting, "!" if it never answers).
    - In *Level* mode, + / − change the level at once in the accent colour; one change reaches the heater a second after your last tap, and the number turns normal when the heater reports it.
    - Tap *Auto*: the row becomes the target temperature; set it and check the heater follows.
    - Pull the network (or stop the server): the controls stop reacting, the values go stale.
14. **Display settings.** In the editor's display settings, set day brightness 100 %, night 10 %, a 30 s screen timeout and *Auto day/night*. Save & send.
    - Without touching, the backlight turns off after 30 s. One tap turns it on again **without** pressing anything under your finger (try it over a switch tile).
    - A new alarm turns the screen on.
    - Switch the display theme (or wait for dusk with the derived-data plugin's `environment.sun`): night is clearly dimmer, and day goes back to full brightness. Check that 10 % is still readable in the dark and that the backlight doesn't flicker at low brightness (the LEDC runs at 100 Hz).
15. **Position tile.** Add a *Position* tile (it uses `navigation.position`) and try each format in the drawer; the display should show the same text as the editor's preview. Check that a 1×1 tile on the 720×720 display is still readable, and that unplugging the GPS turns it to `--` after the stale time.
16. **Day/night on the display.** Replaced by step 25 (the settings panel, ADR-0025); holding the page title does nothing any more.
17. **Value tile colours.** Give a few value tiles a colour, and a depth tile zones such as "3 or less warn, 2 or less alarm".
    - By day, check that every colour is readable in sunlight, yellow in particular.
    - At night everything is red; check that a warn and an alarm value can still be told apart from normal.
18. **Text sizes.** Assign `packages/schema/fixtures/valid/value-sizes.json`.
    - The full-width SOG and the 2x2 depth use the large digit fonts, and the captions grow with the numbers.
    - A value tile on a boolean path shows "on"/"off" in a full font (the digit fonts have no letters).
    - In the single cells nothing is clipped. An RPM in the thousands or a 3-digit heading may shrink one size when its first value arrives.
    - Captions and units are readable at arm's length, and the editor's preview shows the same proportions.
19. **Value history.** Assign `packages/schema/fixtures/valid/value-history.json` with a live SOG, depth, wind and heading.
    - Value tiles with `history: true` show a small sparkline mark bottom-left; the HDG tile (no `history`) has none.
    - Tap SOG: the popup opens below any alarm banner. Touching the graph or the empty space does nothing; only **X** closes it, and the page is as before.
    - Over 10 minutes the 10 min graph fills from the right; switch to 1 h and 6 h. A steady value draws a flat line, not gaps.
    - Raise an alarm while it's open: the banner stays on top and the popup moves down.
    - Page 3: the large rose shows the mark bottom-right (its bottom-left corner holds SOG); the small rose has none and a tap does nothing. Tap the large rose: buttons AWS, SOG, AWA; each switches the graph.
    - Sail or turn across north: the AWA and HDG2 graphs stay smooth, their labels read e.g. 350, 0, 10.
    - Check the log for `History: N values, 3 windows, … bytes` and that the free heap stays healthy.

20. **Zones from the server (ADR-0020).** Show a value tile and a gauge with live values, then edit their path's zones in the SignalK admin UI (*Data Browser → Meta Data*).
    - Within a few seconds, or about a minute at most, the tile's colour and the gauge's bands follow. The page redraws once; check that this isn't disturbing.
    - The log says `Tile <id>: <n> zones, from the server`. No `Showing fetched layout` line comes with it.
    - A value inside an alarm zone also brings the alarm banner, from the server's own notification.
    - Remove the zones: the tile's own come back.

21. **Graph tiles (ADR-0021).** Assign `packages/schema/fixtures/valid/graph.json` with a live depth, SOG, heading and pressure.
    - Each graph shows "Collecting..." for about 10 s after the layout arrives, then its line fills from the right. The page doesn't stutter every 5 s when points close.
    - The depth graph has its y range, "-10 m" and "now"; the small HDG and Baro tiles show the line only.
    - Turning across north, the HDG line stays smooth.
    - Tap a graph: the history popup opens on that value.

22. **Heading tapes (ADR-0022).** Assign `packages/schema/fixtures/valid/heading-tape.json` with a live heading, COG and, if you have them, a route and an autopilot.
    - Turning the boat scrolls the tape smoothly, without tearing, and the number matches the chart plotter's heading.
    - The COG triangle sits where the plotter draws COG. With a route active, the waypoint diamond points the way to steer; off the tape it's an arrow at the edge on the side of the shorter turn.
    - The magnetic tape shows "M" after its number.
    - At night all markers are red; check that their shapes can still be told apart.

23. **Centre-zero gauges and bars (ADR-0023).** Assign `packages/schema/fixtures/valid/center-zero.json` with a live rudder angle and battery currents if you have them.
    - The rudder needle and its fill follow the helm smoothly; the fill is red to port and green to starboard, and the value reads e.g. "12 ° P".
    - The house current bar fills left of the middle when discharging ("-30.0 A") and right when charging, and never past 20.
    - At night all fills are red; check that P and S (and − and +) can still be told apart.

24. **Clocks and the screen saver (ADR-0024).** Assign `packages/schema/fixtures/valid/clock.json` (Stockholm time, the screen saver with the time and date after 30 s) with a GPS sending `navigation.datetime`; pick your own zone in the editor's display settings first if you like.
    - The Local and 12 h tiles match your phone's clock, the UTC tile is your phone's time minus your zone's offset, and the seconds tick evenly.
    - Without touching it, after 30 s the screen dims to a faint time and date that are readable up close and change each minute; the rest of the screen is black.
    - One touch wakes it at full brightness without pressing anything under your finger.
    - Unplug the network: the clocks keep running. Reboot without the network: they show "--" until a time arrives (no clock without a source).
24b. **The page list (ADR-0056).** On a layout with several pages, tap the footer's title (the page name in the middle).
    - A list of every page opens, with the page you're on highlighted. On a layout with more pages than fit, drag the list with a finger: it scrolls, and lifting the finger after a drag doesn't pick a page.
    - Tap a page: it shows, and the footer reads its "n/m". Open the list again and tap **X**: you stay where you were.
25. **The settings panel (ADR-0025).** On any layout (a one-page one too), the footer has a button with three bars on the right, left of **>**.
    - A tap opens the panel on its *Settings* tab, with *Info* beside it. Drag the brightness slider: the backlight follows while you drag. Let go, close the panel, and reboot: the brightness stays.
    - *Night* switches to the red theme at once and *Auto* back to the layout's (or the sun's). The night brightness slider is separate from the day one.
    - The *Info* tab shows the display's IP and Wi-Fi signal (check them against your router), the SignalK server's address, and a *Deltas* count that rises while you watch.
    - Change the night brightness in the editor and Save & send: the display takes the editor's value.
    - Check that the menu button, the slider and the three theme buttons are easy to hit with a wet thumb, and that the panel is readable at night.
26. **Setup without configuration (ADR-0026).** Erase the flash first (`esptool.py erase_flash`, or `esphome run` after an erase): this wipes the token and the layout, so the display has to be approved and adopted again.
    - **Setup screen:** it shows *Set up Wi-Fi* with a QR code, the network `esphelm-p4-` + six characters and a password. Scan the QR code with a phone camera: the phone joins, and the portal page opens (else go to http://192.168.4.1). Pick your network.
    - **Server:** the display joins, finds your SignalK server ("Looking for a SignalK server", then "Approve this display") and, once approved and adopted, shows its layout.
    - **Reboot:** it rejoins and goes back to the same server without asking for approval again.
    - **Router off:** switch the router off for 5 minutes or more after the display has connected. No `esphelm-p4-…` network appears on your phone, and the display keeps its pages with stale values.
    - **Mistyped password:** at the bottom of the panel's *Network* tab, *Factory reset* → *Yes*: the display restarts into its setup network (and must be approved again in SignalK afterwards). Enter a wrong password in the portal. Power-cycle: within about 2 minutes the setup network is back; it disappears 10 minutes after power-up.
    - **Server list:** *Change server* lists your server(s) (with the address and port); *Forget server* → *Yes* makes the display ask for approval again (new entry under *Access Requests*).
    - Check that the QR code scans from about 30 cm by day and at night.
27. **Rotation (ADR-0028).** In the editor, *Display settings → Mounted → Turned 90° clockwise*, then *Save & send*:
    - The display's picture turns clockwise and touch follows it (the buttons react where you press).
    - The editor showed the turned screen as soon as you picked it, and its size stays so after the display's next hello.
    - Power-cycle: the display starts turned, before the page appears. Set *As built (0°)* and *Save & send* to go back.
28. **Wind rose performance (ADR-0029).** Give a wind rose *Laylines* and *Waypoint* in the editor's *Performance* section (the *Wind* starter has them), with live wind and heading, and a route if you have one:
    - Close-hauled, the line for your tack (green on starboard tack, red on port) lies on the bow, and the other one shows the heading after a tack, about twice the beat angle away.
    - Bear away past the beam: the lines jump to the gybe angle, behind the beam.
    - Without a polar plugin they use the fixed angles (45° / 150°, or the ones set in the drawer); with one, they follow `performance.beatAngle` / `gybeAngle`.
    - W points at the active waypoint, as on the heading tape. Unplug the wind sensor: within 15 s the laylines go, and the rose doesn't show stale guidance.
29. **Chart tiles (ADR-0030).** Put a chart tile beside the rose (2x2) and a small one elsewhere, of the same chart:
    - Both draw around the vessel; the small one has no zoom buttons, and with anchor watch on it is framed red in an alarm.
    - Zoom the big one: only it changes, and its new zoom fills in; the small one stays.
    - Move (or drive the position): both pan smoothly, without blank flashes for tiles that stay in view. Note how a full screen of tiles draws compared with the old chart page.
    - Info tab: free PSRAM after switching between pages a few times stays put (the store keeps its tiles, it doesn't grow).
30. **Engine tile (ADR-0032).** Apply the *Engine* starter (one engine tile) with a running engine, or live `propulsion.p0.*` and `tanks.fuel.0.currentLevel`:
    - It looks like the editor's preview: the RPM arc with its coloured band, "RPM" and "x100" in the centre, oil on the left, fuel on the right, coolant at the bottom.
    - The needles follow the values smoothly; the RPM needle crosses the labels without leaving marks.
    - The icons are clear at full size; at night everything is red.
    - Unplug a sensor (or stop its value): after its stale time its needle and icon turn dim, the others carry on.
31. **Sound (ADR-0033).** Connect an 8 Ω speaker to the speaker connector (MX1.25):
    - **Touch:** a tile that opens its history, the footer's buttons and the settings panel's controls click; an empty page background doesn't, and neither does the touch that wakes a dark screen. *Settings → Touch sounds: off* silences them (and survives a reboot).
    - **Alarms:** publish `notifications.test` with `{"state":"alarm","method":["visual","sound"],"message":"Test"}`: a tone at once, then every 5 s; *ACK* stops it. `emergency` repeats without a pause; `warn` beeps twice, once. With `method: ["visual"]` it stays silent.
    - **Volume:** the *Volume* slider changes the loudness and clicks at the new volume when let go; the editor's *Display settings → Sound → Volume* applies after *Save & send* (and drops the display's own choice).
    - **Mute (ADR-0047):** with the test alarm sounding, *Settings → Sound: off*: the tone stops at once, the footer shows an amber crossed-out speaker, the banner stays. Publish an `emergency`: no tone. Touch a tile: no click. Restart: still muted. *Sound: on*: the emergency's tone starts at once. Then the editor's *Mute all sound* and *Save & send*: muted again, and unticking it brings the sound back.
    - **Noise:** no hiss or hum from the speaker while nothing plays (the amplifier is always on). If nothing sounds at all, the pins are the first suspect (logged: `esphelm.sound` and `i2s_audio`).
32. **Firmware updates (ADR-0036).** Flash the build with OTA over USB once (`esphome run firmware/esphelm_p4.yaml`), and remove any bare `ota:` from the hardware file first. Then build again with a change (bump `ESPHELM_FIRMWARE_VERSION`, e.g. to 0.4.1) and upload `firmware/.esphome/build/esphelm-p4/build/firmware.ota.bin` in the editor (*Firmware* → *Upload .bin*):
    - **Update:** the display shows *Update to 0.4.1*; press it and confirm. The panel closes, *Updating firmware* counts up to 100 %, *Restarting*, and within about a minute the new version is on the Info tab and in the editor (*Updated to 0.4.1*). The log shows `Firmware update written`.
    - **A factory image** (`firmware.factory.bin`) is refused at upload with a hint.
    - **Rollback:** build once with an `on_boot:` lambda that crashes (`- lambda: 'abort();'`, priority 600), upload it and update. The display restarts into it, crashes, and the bootloader starts the old firmware again; the editor says *came back on its old firmware*. Remove the lambda afterwards.
    - **Server gone mid-download:** pull the server's network during *Updating firmware*: after up to 10 s *Update failed*, then the page again on the old firmware.
33. **Route on the chart (ADR-0037).** Activate a route in Freeboard-SK (or another plotter that uses SignalK's course API) with a chart tile on screen:
    - The route shows in magenta (red at night), a dot at each point; legs already sailed are faint, the leg being sailed bold, with a thin line from the vessel to the next waypoint.
    - Zoom in until the next waypoint leaves the chart: a small arrow at the edge points at it, with the distance in nm on a chart of 260 px or more.
    - Advance to the next point (or reverse the route): the bold leg moves; the log shows no new `Route ...: N points` unless the route itself changed.
    - Clear the course: the route and the arrow go.
34. **Panning and pinching the chart (ADR-0059).** On a chart tile of 200 px or more:
    - Drag it: the map follows the finger smoothly. Missing map tiles are empty squares with a thin edge, moving with the finger; after you lift it, tiles fill in nearest the middle first.
    - Drag the boat off the chart: a red arrow at the edge points to it, the position line says "view … nm", and a button with the boat appears under −. Press it: the chart is back on the boat.
    - Zoom while panned: the same place stays in the middle.
    - Leave it panned without touching: after 2 minutes it returns to the boat. With anchor watch on, an anchor alarm while panned centres it at once.
    - A drag on the chart doesn't change the page or move anything else on it.
    - Pinch out and in with two fingers: the map grows and shrinks between them and, when you lift a finger, snaps to the nearest zoom level (the log shows "Chart …: zoom N"). A chart following the boat stays on it; a panned one zooms where your fingers are. Lifting one finger first doesn't make the map jump. Note how smooth it is: the scaled tiles are the slowest part. On the WT32-SC01 too if you have one (FT6336, two fingers); the CYD's resistive touch has one finger and keeps the buttons.
35. **Heading up and course up (ADR-0060).** On a chart tile of 200 px or more, with a compass on SignalK (`navigation.headingTrue`) and a GPS (COG, SOG):
    - Press the compass button (top left): its letter becomes H, the map turns so the boat points up, and the needle points to north. Turn the boat (or change the heading): the map turns with it, in small steps, without seams between map tiles. Note how smooth it is, on the P4 and on an S3 board if you have one: the software rotation of the whole view is the slowest part.
    - Press again: C, the map turns to the course over ground; stopped (under 1 kn) it holds still instead of wandering.
    - Press again: N, north up. Change page and come back: the chart keeps the mode picked; a new layout from the editor brings back the editor's.
    - Turned: drag the map (it moves with the finger), pinch (it zooms between the fingers), and check the anchor ring, route and waypoint arrow sit where they should.
    - Stop the heading (unplug the compass): after the stale time the chart shows north up, the H muted and "no heading" on the position line.
    - On the *Info* tab, free PSRAM drops by about 1 MB (2 MB at 720×720) while a chart is turned.
36. **Performance and tack tiles (ADR-0062).** Install signalk-polar-performance-plugin with your boat's polar, and add a *Performance* tile (1x2) and a *Tack helper* tile beside a wind rose with laylines. Sail upwind, or feed STW, true wind and a heading:
    - The % matches the plugin's `performance.polarSpeedRatio`, green above 95, amber 85 to 95, red under 85; the bar fills to it.
    - The speed, VMG and TWA rows show their targets; "Head up" while the TWA is more than 2° over the target angle, "Bear away" more than 2° under it, nothing in between.
    - The tack helper's big heading is where the rose's other layline points; downwind it says *After gybe*.
    - Activate a waypoint upwind (Freeboard-SK): "Layline 0.8 nm, 6 min" and "then … on port/stbd"; sail past the layline and "Tack now" stands out (amber; inverted on the RLCD); on the layline "Laying the mark".
    - Stop the plugin: the targets and the % show `--` and the hint goes, the speed, TWA and VMG stay. Stop the wind: the tack helper shows `--`.
    - On the RLCD (mono): the % zone shows as the frame (heavy for warn, inverted for alarm), and the text stays readable at 1x1.
37. **Race timer (ADR-0063).** Install signalk-racer on the server (it's in the App Store as a companion of signalk-esphelm) with the GPS live. Add a *Race timer* tile (2x2); on the P4 turn the volume up.
    - Without signalk-racer the tile says "No signalk-racer" and its buttons are dimmed.
    - *Start*: the countdown runs from signalk-racer's length (5:00 by default); a long beep at each minute, short ones every 10 s in the last minute and every second in the last 10, a long tone at the gun; then it counts the race time up. signalk-racer's web app shows the same countdown.
    - *Sync* at 4:58 goes to 5:00, at 4:20 to 4:00; −1 / +1 move it a minute. Change page and come back: it kept running. Stop the server for a minute: it keeps counting, and agrees with signalk-racer when the server is back.
    - Mute the display (footer speaker): no beeps; an alarm tone wins over a beep.
    - Motor to one end and press *Boat end*, to the other and *Pin end* (they fill; signalk-racer's app shows the line). Below the line, "Line … m" and the time to it; the burn; the favoured end changes side as the wind veers past square. Cross the line before the gun: "OCS" in red.
    - Power the display off and on during the countdown: it picks the countdown up again; after the gun it shows the race time (with the clock set).
    - On the RLCD (no touch): BOOT starts the countdown, then syncs it; with an alarm showing it acknowledges the alarm instead; no ping buttons. The last minute shows as the heavy frame, the last 10 s inverted.
38. **Switch buttons (ADR-0065).** Add a page of switches from the editor (new switches are buttons; or the *Switchboard* template) on paths with a real PUT handler (a digital-switching plugin).
    - Labels like "Omvormer" or "Limiet walstroom" are readable from arm's length, wrapped onto two lines where needed, and the buttons on a page look the same size.
    - A tap anywhere on a tile switches it: the tile darkens under the finger, the LED blinks amber until the device reports the new state, then turns green (the tile tinted) or dark. A click plays on the P4.
    - A path without a PUT handler: the LED blinks amber for 5 s, then turns red with "!".
    - Unplug the server: every LED becomes a hollow ring and taps do nothing; they come back with the connection.
    - Night theme: the LEDs and tint are reds; nothing glares.

# Changelog

What changed in each ESPHelm release: the display firmware, the SignalK plugin `signalk-esphelm` with its editor, and the layout contract `@esphelm/schema`. They are released together. Each GitHub release starts with its section from this file, and the SignalK App Store shows those notes on the plugin's *Changelog* tab.

## Unreleased

### New
- **Demo displays of your own size.** Under *Demo* in the editor, *Add demo display* makes a demo display of any size from 160 to 1280 pixels a side, in colour or black and white, with small, medium or large text. Try a layout for a display you're thinking of buying; the preview draws it as the display would. Delete it when you're done; its layout is kept.

### Changed
- **Fewer built-in demo displays.** The 480×480 and 480×320 demo displays are gone; add a demo of any size instead. If you had saved a layout on one of them, it is now a demo display of your own of the same size, with its layout.
- **The tide station on the tide tile.** The tide tile's caption names the station its tide is for ("Euro Platform") in place of "Tide", on the display and in the editor's preview.

### Fixed
- **A tide for somewhere else.** When the boat has moved out of reach of every tide station, signalk-tides finds none, and the tide tile went on showing the last station's tide as if it were current (for up to a day and a half). It now greys out at once and says "No station near", also after a restart, until signalk-tides finds a station again.

## 0.9.0 (2027-01-01)
Firmware and signalk-esphelm 0.9.0 · @esphelm/schema 1.6.0

Tanks, tides, racing and sailing performance, heating and big switch buttons, charts you can drag, pinch and turn, and two more Waveshare P4 displays.

### New
- **Tank tile.** A tank as a tall column filled to its level in the colour of what it holds (fresh water teal, fuel orange, waste brown), the % large over it, its name above and the volume below (from the tank's volume, or the level times its capacity, in litres or gallons). It warns when fresh water or fuel runs low and when waste is nearly full, filling amber or red and framing the column. In the editor, pick a tank the server has and its paths fill in; a new *Tanks* starter puts three side by side. A tap shows the level's history. Colour and black-and-white displays, the C3 included.
- **A picture of all your pages.** *Share → Picture of all pages* in the editor downloads one image of every page of a display, each in a display bezel with its name, three to a row, with the live values, charts and graphs as the editor shows them. Made for posting on a forum or showing your crew.
- **Switches as big buttons.** A switch tile can be one big button: tap anywhere on the tile, its label written large on it (over up to three lines, so "Limiet walstroom" fits), and a status light in the corner: green when on, dark when off, amber while the device hasn't answered the tap yet, red if it never did. A page full of switches is much easier to read and hit. New switches in the editor are buttons, and so is the *Switchboard* template; existing switches keep their toggle until you pick *Button* under *Look*. Colour displays.
- **Tide tile.** The tide as a curve from six hours back to eighteen ahead, with now marked on it, the height now and whether it's rising, and the next high and low water. From the signalk-tides plugin for the boat's position, through this plugin; the display keeps the last two days of tide for when it's offline. Colour and black-and-white displays.
- **Move the chart around, pinch to zoom.** Drag a chart tile to look around, and pinch it with two fingers to zoom on displays whose touch takes two fingers (all but the cheap yellow display): map tiles that haven't arrived yet show as empty squares, so you see how far you've moved. A button with the boat brings it back, and it returns by itself after two minutes without a touch or when the anchor alarm goes off. Charts big enough for the zoom buttons.
- **Heading up and course up charts.** A chart tile can turn so the boat's heading, or its course over ground, points up, set in the editor and switched with a compass button on the display. Course up holds still when the boat is stopped, and without a heading or course the chart shows north up.
- **The keel on the tide.** With a depth sounder, the tide tile can show your keel and the seabed on the curve when the water gets shallow: the least water you'll have under the keel over the next eighteen hours, or the time you'd touch bottom. Only while the boat is still; set it in the tide tile's *Seabed* section.
- **Performance tile.** How fast you sail against your boat's polar, as a big %, coloured green, amber or red, with the speed, VMG and true wind angle against their targets and "Head up" or "Bear away" to reach the target angle. From a polar plugin such as signalk-polar-performance-plugin; without one it still shows the speed, the wind angle and the VMG. Colour and black-and-white displays.
- **Tack helper tile.** The heading you'll sail after the tack (or the gybe downwind), the same as the wind rose's laylines, and with an active waypoint how far to the layline and how long ("Layline 0.8 nm, 6 min"), then "Tack now" when you're there, or "Laying the mark". Colour and black-and-white displays.
- **Race timer.** The start countdown and start line of the [signalk-racer](https://github.com/gregw/signalk-racer) plugin on the display: Start, Sync to the nearest minute, −1 / +1 and Reset, counting the race time up after the gun, with beeps on a display with a speaker. Sail to each end of the start line and press *Boat end* and *Pin end*: signalk-racer works out how far you are from the line and how long it takes to get there, the time to burn, which end is favoured and OCS when you're over early, and the display shows them. Every display and signalk-racer's own app share the same countdown and line; the countdown keeps running when you change page or the server is away. Colour and black-and-white displays (on the reflective display without touch, the BOOT button starts and syncs).
- **Companion plugins in the App Store.** signalk-esphelm now recommends the plugins its tiles use (signalk-racer, signalk-tides, openmeteo-signalk, signalk-virtual-weather-sensors and signalk-polar-performance-plugin), so the SignalK App Store (server 2.30 and later) offers them with it, one click each.
- **HVAC tile.** Switch a heater, air conditioner or fridge on and off and set its temperature or power level from the display, through SignalK. Taps on − / + go out as one change a second after the last; the number stays highlighted until the device reports it, and shows "!" when it doesn't. Optional modes (such as *Level* and *Auto*) pick what − / + adjust. The editor fills in a diesel heater's paths when the server has one. Colour displays.
- **Waveshare ESP32-P4-WIFI6-Touch-LCD-4.3 Standard.** The 480×800 display supports touch, brightness control, rotation and sound through an attached speaker. [Check the chip revision](https://docs.waveshare.com/ESP32-P4-WIFI6-Touch-LCD-4.3/FAQ) before flashing. Use `esphelm-p4-lcd43` for rev 3.2 or `esphelm-p4-lcd43-rev1` for rev 1.3. Both builds still need hardware testing.
- **Waveshare ESP32-P4-WIFI6-Touch-LCD-7.** Firmware for the 7-inch, 720×1280 P4 display (`esphelm-p4-lcd7-<version>.factory.bin`), upright in portrait; turn the layout to 90° in the editor's *Display settings → Mounted* to use it in landscape. Not yet tested on hardware.

### Changed
- **Built with ESPHome 2026.12.** The firmware images are built with ESPHome 2026.12.3 (LVGL 9.6, ESP-IDF 6.1). If you compile your own, use 2026.12.3 or later: older ESPHome can't build the firmware any more and says so; ESPHome 2026.12 builds failed on displays with an error about `mbedtls/sha256.h`, which the matching ESPHomeSignalK fixes. Black-and-white displays built with 2026.12 showed grey edges; they are black and white again.

### Fixed
- **The editor's display in a short window.** In a window not quite tall enough, the editor squashed the display's picture (a square display showed slightly flattened, and the grid with it). It keeps the display's shape now, and the page scrolls.
- **Why an update failed.** When a display refused a firmware update (a damaged download) and its connection to SignalK dropped during the download, the editor could say it "came back on its old firmware" instead of the display's own reason. The display's reason is shown now.

## 0.8.0 (2026-12-16)
Firmware and signalk-esphelm 0.8.0 · @esphelm/schema 1.5.0

Two weather tiles, a list of pages behind the footer, and history that fills itself back in.

### Changed
- **More on small screens.** On displays with small fonts (the 320×240 CYD, the 480×320 WT32-SC01, the 400×300 black-and-white display) a wind rose shows its compass card, heading and corner values, and an engine tile its small gauges and corner values, at a smaller size than before. A wind rose or engine tile filling the height of a 480×320 screen now shows its corners. Larger displays are unchanged.

### New
- **Page list.** Tap the page name in the footer for a list of every page, and tap one to go straight to it; no more stepping through with **<** and **>**. On every display with touch.
- **Weather tile.** The conditions as an icon, the temperature, today's low and high, the wind and up to three more values (rain chance, pressure), from a forecast plugin such as openmeteo-signalk or the boat's own sensors. The editor fills in the forecast's paths when the server has one, and the tile doesn't grey out between hourly updates. Colour displays.
- **Weather forecast tile.** The next days (up to seven) with an icon, the high and low, and the wind (an arrow the way it blows, the speed and the gust) or the rain, from SignalK's Weather API for the boat's position, through the plugin. Needs a weather provider plugin such as signalk-virtual-weather-sensors; the display keeps the last forecast for when it's offline. Colour displays.
- **Headings and wind angles from the server's history.** When the SignalK server keeps history, graphs of a heading, wind angle or wind direction are full at once after a restart too, like the other values.
- **Holes filled after an outage.** When a display was offline for a minute or more, the gap in its graphs is filled from the server's history about a minute and a half after it's back.
- **Real history in the editor.** The graph tile preview and the history popup draw the boat's history from SignalK (*From SignalK*), or an example curve when the server keeps none (*Example curve*).
- **A 480×320 demo display** in the editor, the size of the WT32-SC01: design a page for a small landscape screen before you have one.

## 0.7.1 (2026-12-10)
Firmware and signalk-esphelm 0.7.1 · @esphelm/schema 1.4.0

**One version number from now on:** the firmware and the SignalK plugin (with its editor) are both 0.7.1, so a display on 0.7.1 goes with the editor 0.7.1 in the App Store. The plugin skips from 0.5.0 to 0.7.1 to catch up. The layout format (`@esphelm/schema`) keeps its own number and hasn't changed.

### Fixed
- **Editor icons.** The editor's icon (browser tab, and on a phone's home screen) was missing in earlier plugin versions: the files in the package were placeholders.
- **No more restarts while the SignalK server is away.** A display without an approved token (new, or after its token was removed or expired) restarted every half minute when the server it belongs to was switched off or off the network: asking that server for access blocked the display until the watchdog restarted it. The display now asks in the background, shows *Connecting to SignalK* and keeps asking until the server is back. The screen also no longer freezes for a moment while it waits on a slow server.

### Changed
- **In the SignalK App Store:** the plugin now has its icon and screenshots there, and passes the App Store's own tests.
- **Setup and update screens in day colours.** The *Set up Wi-Fi* screen with its QR code, the other status pages (such as *Approve this display in SignalK*) and the firmware update screen were shown in the red night colours, which are hard to read and to scan. They are now always dark text on a light background, whatever the layout's theme.

## 0.7.0 (2026-12-08)
Firmware 0.7.0 · signalk-esphelm 0.5.0 · @esphelm/schema 1.4.0

### Fixed
- **Chart page no longer restarts the display.** Sometimes paging to a chart showed a cyan screen and the display restarted: a map tile was downloaded into memory that can run out on the P4 (256 KB in one piece). Map tiles now go straight into PSRAM, and a display short of memory skips an answer and asks again later instead of restarting.
- **Editor on a phone:** the tile strip above the page scrolls sideways again. Before, a swipe on it did nothing, so only the first tiles could be picked.

### New
- **Wireless-Tag WT32-SC01.** A firmware for this 3.5" 480×320 touch display (the original ESP32 one, not the Plus), built with every release (`esphelm-wt32sc01-<version>.factory.bin`). It has PSRAM, so chart tiles and HTTPS work; the fonts are the cheap yellow display's. Not yet tested on hardware.
- **Waveshare ESP32-S3-Touch-LCD-4.** A firmware for this 4" 480×480 touch display, built with every release (`esphelm-ws-lcd4-<version>.factory.bin`). Same tiles and fonts as the Guition 4848S040; its buzzer isn't used, so no alarm tones. Not yet tested on hardware.
- **Waveshare ESP32-S3-Touch-LCD-4, revision V4.** Its own firmware (`esphelm-ws-lcd4v4-<version>.factory.bin`): the V4 board has a different chip for its reset lines, touch interrupt and backlight, so the earlier revision's firmware doesn't drive it. Not yet tested on hardware.
- **Graphs are full right after a restart.** When the SignalK server keeps history (a history provider such as `signalk-to-influxdb2`), a display fills its graphs and history popups from it after a boot or a new layout, instead of "Collecting..." for up to 6 hours. A graph added in the editor is filled as soon as the layout arrives, and a display asks again later when the server has nothing yet. Headings and other angles still start empty. The plugin setting *Fill displays' graphs from the server's history* turns it off. Needs this firmware and plugin.
- **The editor shows the page exactly as the display draws it.** The display's own drawing code runs in the browser (compiled to WebAssembly), with the display's fonts and at its size: what fits, the rounding and the colours are the display's. Colour displays of every size and black-and-white ones. Editing works as before, on top of it.

## 0.6.0 (2026-11-25)
Firmware 0.6.0 · signalk-esphelm 0.4.0 · @esphelm/schema 1.3.0

### New
- **Battery tile.** A battery filled to its state of charge, with the % beside it, the voltage, current and power, the time left or the charger's mode ("Charging: Bulk") and solar. In the editor, pick a battery the server has and its paths fill in; each stays editable. Zones colour the fill, and a tap shows the charge's history. On colour and black-and-white displays. The *Energy* starter layout now uses it, with a graph of the voltage.
- **HTTPS and WSS to the SignalK server.** A server with SSL is found and preferred. The display trusts the server's certificate the first time it connects, and refuses another one later, so its token can't go to a machine posing as the server. The *Network* tab shows the certificate's fingerprint. A server that really got a new certificate is trusted again with *Forget server*. Not on the cheap yellow display (CYD), which has no PSRAM to spare.
- **Display access in the editor.** The editor warns when a display's SignalK access is about to run out (when it was approved with an expiration). *Remove display* removes a display from ESPHelm and revokes its SignalK access, so a lost display can't read or change anything on the boat.
- **Mute all sound.** One switch, on the display (*Settings → Sound*) or in the editor (*Display settings → Sound*), silences every alarm tone, emergencies included, and the touch clicks. The alarm banner still shows every alarm, the footer shows a crossed-out speaker, and switching the sound back on plays any alarm still waiting at once. Needs this firmware; the editor offers it only to displays that have it.

### Changed
- The starter layouts, and new layouts, start on the **Day** theme. Night (red on black, dimmed) looked like a dead screen in daylight. It's one tap away in the editor.
- On displays with PSRAM, the encryption buffers live in PSRAM, so HTTPS costs no extra internal memory.

## 0.5.0 (2026-11-20)
Firmware 0.5.0 · signalk-esphelm 0.3.0 · @esphelm/schema 1.2.0

### New
- **Alarms panel tile:** every active SignalK alarm at once, worst first, with how long each has been on and an ACK per row. It can show one branch only, e.g. the electrical alarms.
- **Route on the chart:** the active route and the next waypoint from SignalK's course API. When the waypoint is off the chart, an arrow at the edge shows its direction and distance.
- **Black-and-white displays** gain the wind rose, engine, gauge, heading tape and graph tiles.
- **Demo displays** in the editor (480×480, 720×720, 400×300 black and white, 320×240 without PSRAM): try the editor with your boat's live values before you have a display. Turn them off in the plugin's settings.
- **Display names:** name each display in the editor. The end of its id is shown to tell two displays of one board apart.
- On the Waveshare RLCD, a long press on BOOT hides the page footer.

### Fixed
- The RLCD redraws after every frame, and its setup screen puts the QR code beside the text.

## 0.4.0 (2026-11-14)
Firmware 0.4.0 · signalk-esphelm 0.2.0 · @esphelm/schema 1.1.0

The first release with firmware images on GitHub. Highlights:
- **Firmware updates from the editor:** upload an image or fetch the latest release, and press *Update* on a display. Only the first install is over USB.
- **Boards:** the Waveshare ESP32-P4-86, the Guition ESP32-S3-4848S040, the cheap yellow display (ESP32-2432S028R) and the Waveshare ESP32-S3-RLCD-4.2 (black and white, with its own tile set).
- **Tiles:** value, gauge, bar, switch, position, wind rose (laylines, waypoint, target angle), autopilot, graph, heading tape, centre-zero gauges and bars, clock, engine and chart (anchor watch).
- **Display:** a settings and information panel, a Dark theme next to Day and Night, alarm tones and touch clicks on the P4, mounting rotation, and setup without configuration (Wi-Fi from the display's own setup network, the server found by itself).
- **Editor:** layouts shared as files and between displays, zones from SignalK metadata.

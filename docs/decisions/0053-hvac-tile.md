# ADR-0053: Hvac tile

Status: **Accepted** (2026-12-15)

## Context
- **Before:** a display could switch a heater on and off with a `switch` tile, but nothing could **set a number**: a target temperature, a power level.
- **The first user:** a diesel heater bridged to SignalK over BLE by a local ESPHome package. It publishes under `environment.inside.heater`:
  - `on`, `mode` (`level` / `automatic`), `level` (1..10), `targetTemperature` (K), all accepting PUTs;
  - `temperature` and `phase` (text), read only.
- **Other devices** have the same shape: air conditioners, fridges and water heaters have power, a current temperature, something to adjust and sometimes modes. SignalK has no standard paths for any of them.
- **PUTs from a display are slow and can fail.** A heater answers in a second or two over BLE. Ten taps on + must not become ten PUTs racing each other.

## Decision
- **One generic `hvac` tile**, with every path given in the layout; nothing is derived from a device id.
  - `powerPath`: a boolean.
  - `temperature`: an optional read-only DataItem.
  - `target` and `level`: optional setpoints (`path`, `unit`, `decimals`, `min`, `max`, `step`), in the display unit.
  - `mode`: optional, a string path and 2 to 4 options `{ value, label?, adjusts }`. `adjusts` says which − / + row the mode shows: `target`, `level` or `none`.
  - `statusPath`: an optional text, such as the heater's phase.
- **The editor fills the heater's paths** when the server has `environment.inside.heater.on` (*Use the diesel heater*), as the battery tile finds batteries (ADR-0046). Every field stays editable.
- **Controls:**
  - **Power** is one tap, a boolean PUT.
  - **− / +** change the shown number at once, in the accent colour, snapped to the step and clamped to the range.
    - One PUT goes out a second after the last tap, converted to SI with the units table (°C to K).
    - The number stays in the accent colour until the path reports it within half a step.
  - **A mode** is one tap, a string PUT.
  - **No confirmation:** power, mode and setpoint PUTs that nothing confirms within 5 s show "!", and the reported value comes back.
  - No confirm dialog, unlike the autopilot (ADR-0011): a heater set wrong is not a safety matter, and the confirmation shows on the tile.
- **Offline**, the controls don't react: a PUT can't be sent, and queuing one for later would surprise.
- **Small tiles** (content box under `HVAC_FIT`, 200×170 px) show status only: power, temperature, the target or level. The buttons need finger-sized room.
- **Arithmetic and text defined once:**
  - `hvac.ts` holds the step, decimals, which row shows, the setpoint text and the mode title.
  - `esphelm_hvac.h` mirrors them, and `fixtures/hvac.cases.json` proves the two agree.
- **Validation:**
  - `min` < `max`;
  - `step` > 0;
  - at most 1000 steps from `min` to `max` (`HVAC_MAX_STEPS`);
  - 2 to 4 modes, their values ASCII.
  - The TS validator and the firmware parser give the same codes.
- **Colour displays only** for now. The mono tile set doesn't list `hvac` in `hello.widgets`; given one anyway, it shows its placeholder for a tile it can't draw.

## Consequences
- **Memory:** 11 to 19 LVGL objects per tile (11 without modes, 2 more per mode button), made once; no allocation per update. Value changes set texts and states.
- **Older firmware** refuses a layout with an hvac tile (`UNKNOWN_TILE_TYPE`), and the plugin doesn't send one to a display that doesn't list `hvac` in `hello.widgets`.
- **The heater package stays out of ESPHelm.** It is a local ESPHome package on the display's own build; the tile only knows SignalK paths, so another bridge (a Raspberry Pi, a plugin) works the same.
- **Not covered:**
  - a schedule or timer;
  - fan speed as its own control;
  - several zones in one tile (two tiles do it);
  - black-and-white displays.

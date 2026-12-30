# ADR-0065: Switch tiles as buttons

Status: **Accepted** (2026-12-30)

## Context
- **A page of switches is hard to use today:**
  - each switch tile is a small toggle under a one-line caption in the small font;
  - on a 3x4 page at 480×480 the captions are cut to "Omvor…" and "Limiet …";
  - the target to hit is the toggle, not the tile.
- **Switch panels on boats** are rows of big buttons, each with its name on it and a light that shows whether the circuit is on.
- **Widgets stand alone:** a widget must not depend on another widget, so tiles can't agree on one font for a page.

## Decision
A switch tile gets `style`: `toggle` (the default, as before) or `button`.

### The button
- **The whole tile is the button:**
  - a tap anywhere sends the PUT;
  - the tile darkens under the finger while pressed;
  - the PUT, the 5 s wait for confirmation and the "!" are as for the toggle.
- **Offline:** a tap is not sent.
- **The text:**
  - **Source:** the label. Without one, a name made from the path: its last part that isn't `state` or `value`, split into words, lower case except words in capitals ("anchorLight" is "Anchor light", "AIS" stays "AIS"). Defined in `switchButton.ts`, mirrored in `esphelm_switch.h`, with shared cases.
  - **Font:** the largest of the display's ladder (ADR-0017) that fits the tile in at most 3 lines, breaking only at spaces. Its line height is at most 24 % of the tile's height, so short labels like "AIS" don't come out much larger than their neighbours and a page reads evenly without the tiles knowing about each other. The cap never rules out the smallest font.
  - **When nothing fits** (a 1x1 tile in a 4x4 grid at 480×480): the smallest font, broken at spaces, a word wider than the tile cut with "..." rather than broken in the middle, the label only as tall as its lines so it stays centred.
  - **Small tiles** (under 128 px) keep less padding for the text: 4 px at 104 px and below instead of the usual 10.
  - **Measuring:** done once when the page is laid out.
- **The status LED**, top right, 12 % of the tile's shorter side (8 to 22 px):

  | State | LED |
  |---|---|
  | on | green with a soft glow, the tile tinted green |
  | off | dark |
  | a tap waiting for the path to confirm it | amber, blinking every 400 ms |
  | the tap was never confirmed | red, with "!" beside it |
  | no value yet, or the display offline | a hollow ring, the text greyed |

  At night the green is the night red and the others are reds (the theme's palette).

### Defaults
- **The editor:** new switches are buttons, and the *Switchboard* starter layout uses buttons. Existing layouts keep their toggles until changed (*Look* in the drawer).
- **Old firmware:** it ignores the unknown field and shows a toggle.

### Scope
- **Colour tile set only.** The black-and-white set has no switch tile.
- **No icons yet:** a set of flattened icons (as the weather tile's) could follow as a separate field.

## Consequences
- **Readable panels:** "Limiet walstroom" and "Orion <-> service" fit at 480×480 on a 3x3 page, and every button is a large target.
- **Memory:** about 2.4 KB of LVGL objects per button on the host build, slightly less than a toggle; the text is kept once, and nothing is allocated per value.
- **Redraws:** only on a state change, a change of connection, or a flip of the blink.
- **Tests:**
  - shared cases (`switch-button.cases.json`) for the text and the LED, in TS and with g++;
  - SDL goldens of a panel of buttons, a confirmed and an unconfirmed tap, night, 1x1 buttons in a 4x4 grid, and 720 offline.

import Type from 'typebox';
import { CLOCK_DATE_FORMATS } from './clock.js';
import {
  ChartId,
  DataItem,
  Decimals,
  Id,
  Label,
  LABEL_PATTERN,
  SkPath,
  UnitId,
} from './primitives.js';

/** Placement of a tile on its page grid, in cells (0-based; a tile may span several cells). */
const Placement = {
  id: Id,
  x: Type.Integer({ minimum: 0 }),
  y: Type.Integer({ minimum: 0 }),
  w: Type.Integer({ minimum: 1 }),
  h: Type.Integer({ minimum: 1 }),
};

/** Alert state of a range; colours come from the theme, not from the layout. */
export const ZoneState = Type.Union([
  Type.Literal('normal'),
  Type.Literal('warn'),
  Type.Literal('alarm'),
  Type.Literal('emergency'),
]);

/** A coloured range on a gauge or bar, in display units. */
export const Zone = Type.Object(
  {
    from: Type.Number(),
    to: Type.Number(),
    state: ZoneState,
  },
  { additionalProperties: false },
);
export type Zone = Type.Static<typeof Zone>;

/**
 * Colour names for value tiles. The display theme decides the actual colour: distinct colours
 * by day, the night text colour at night (night vision). Layouts never carry hex colours.
 */
export const VALUE_COLORS = ['blue', 'green', 'yellow', 'orange', 'red', 'purple'] as const;
export const ValueColor = Type.Union(VALUE_COLORS.map((c) => Type.Literal(c)));
export type ValueColor = (typeof VALUE_COLORS)[number];

/**
 * A range of a value tile, in display units, that colours the number. A value tile has no
 * min/max, so either end may be left open; at least one is required.
 */
export const ValueZone = Type.Object(
  {
    from: Type.Optional(Type.Number()),
    to: Type.Optional(Type.Number()),
    state: ZoneState,
  },
  { additionalProperties: false },
);
export type ValueZone = Type.Static<typeof ValueZone>;

/** Shows one value with label and unit; optionally coloured (fixed, or by value). */
export const ValueTile = Type.Object(
  {
    type: Type.Literal('value'),
    ...Placement,
    ...DataItem.properties,
    color: Type.Optional(ValueColor),
    zones: Type.Optional(Type.Array(ValueZone)),
    history: Type.Optional(
      Type.Boolean({
        description:
          'Record the value; a tap on the tile shows a graph of its recent values (ADR-0018, ADR-0019). Absent means false.',
      }),
    ),
  },
  { additionalProperties: false },
);

/** What the two sides of a centre-zero scale mean (ADR-0023). */
export const CenterZeroSides = Type.Union([
  Type.Literal('portStarboard'),
  Type.Literal('plusMinus'),
]);
export type CenterZeroSides = Type.Static<typeof CenterZeroSides>;

const Scale = {
  min: Type.Number({ description: 'Scale start, in display units.' }),
  max: Type.Number({ description: 'Scale end, in display units; must be greater than min.' }),
  zones: Type.Optional(Type.Array(Zone)),
  centerZero: Type.Optional(
    Type.Boolean({
      description:
        'Centre the scale on zero and fill from zero to the value (ADR-0023); needs min < 0 < max.',
    }),
  ),
  sides: Type.Optional(
    Type.Union(CenterZeroSides.anyOf, {
      description:
        'With centerZero: portStarboard (P/S, red/green; the default) or plusMinus (signed, one colour). Without centerZero it has no effect.',
    }),
  ),
};

/** Round gauge with a needle and optional zones. */
export const GaugeTile = Type.Object(
  {
    type: Type.Literal('gauge'),
    ...Placement,
    ...DataItem.properties,
    ...Scale,
  },
  { additionalProperties: false },
);

/** Linear bar (e.g. tank level, state of charge). */
export const BarTile = Type.Object(
  {
    type: Type.Literal('bar'),
    ...Placement,
    ...DataItem.properties,
    ...Scale,
    orientation: Type.Optional(Type.Union([Type.Literal('horizontal'), Type.Literal('vertical')])),
  },
  { additionalProperties: false },
);

/**
 * Graph windows, the keys of HISTORY.windows in order (the popup's buttons use the same keys).
 * Boards without PSRAM keep only the first HISTORY.noPsramWindows; a longer window falls back to
 * the longest they keep.
 */
export const GraphWindow = Type.Union(
  [Type.Literal('10m'), Type.Literal('1h'), Type.Literal('6h')],
  { description: 'The time the graph covers. Absent: 10m. 6h only with PSRAM, else 1h.' },
);
export type GraphWindow = Type.Static<typeof GraphWindow>;
export const GRAPH_WINDOWS = GraphWindow.anyOf.map((l) => l.const) as GraphWindow[];

/**
 * Line graph of a value's recent history (ADR-0021). It always records: the value counts against
 * HISTORY's limits like a value tile with `history: true`. A tap opens the history popup.
 */
export const GraphTile = Type.Object(
  {
    type: Type.Literal('graph'),
    ...Placement,
    ...DataItem.properties,
    window: Type.Optional(GraphWindow),
    min: Type.Optional(
      Type.Number({ description: 'Fixed bottom of the y axis, in display units; needs max.' }),
    ),
    max: Type.Optional(
      Type.Number({
        description:
          'Fixed top of the y axis; needs min, must be greater. Absent: follows the data.',
      }),
    ),
    zones: Type.Optional(Type.Array(ValueZone)),
  },
  { additionalProperties: false },
);

/** What a heading tape can mark besides the heading (ADR-0022). */
export const HeadingTapeMarker = Type.Union([
  Type.Literal('cog'),
  Type.Literal('bearing'),
  Type.Literal('target'),
]);
export type HeadingTapeMarker = Type.Static<typeof HeadingTapeMarker>;
export const HEADING_TAPE_MARKERS = HeadingTapeMarker.anyOf.map(
  (l) => l.const,
) as HeadingTapeMarker[];

/**
 * Heading tape (ADR-0022): a compass strip that scrolls with the heading under a fixed centre
 * line, with markers for course over ground, the bearing to the next waypoint and the autopilot
 * target. Whole degrees, so it takes no unit or decimals.
 */
export const HeadingTapeTile = Type.Object(
  {
    type: Type.Literal('heading_tape'),
    ...Placement,
    label: Type.Optional(Label),
    span: Type.Optional(
      Type.Integer({
        minimum: 30,
        maximum: 180,
        description: 'Degrees visible across the tape. Absent: 90.',
      }),
    ),
    markers: Type.Optional(
      Type.Array(HeadingTapeMarker, {
        uniqueItems: true,
        description: 'Which markers it draws (each only while fresh). Absent: all three.',
      }),
    ),
    config: Type.Optional(
      Type.Object(
        {
          headingPath: Type.Optional(SkPath),
          cogPath: Type.Optional(SkPath),
          bearingPath: Type.Optional(SkPath),
          targetPath: Type.Optional(SkPath),
        },
        { additionalProperties: false },
      ),
    ),
    staleAfter: DataItem.properties.staleAfter,
  },
  { additionalProperties: false },
);

/** Defaults for omitted heading tape fields (standard SignalK paths, all true). */
export const HEADING_TAPE_DEFAULTS = {
  span: 90,
  markers: ['cog', 'bearing', 'target'] as readonly HeadingTapeMarker[],
  headingPath: 'navigation.headingTrue',
  cogPath: 'navigation.courseOverGroundTrue',
  bearingPath: 'navigation.course.calcValues.bearingTrue',
  targetPath: 'steering.autopilot.target',
} as const;

/** What a clock tile shows (ADR-0024). */
export const ClockShow = Type.Union([
  Type.Literal('time'),
  Type.Literal('date'),
  Type.Literal('both'),
]);
export type ClockShow = Type.Static<typeof ClockShow>;

/**
 * Clock (ADR-0024): the display's own time and/or date in the layout's time zone
 * (settings.timeZone), or in UTC. The display sets its clock from settings.clockPath (GPS time)
 * or the board's time source and keeps it running offline; it shows "--" until it has one.
 * clock.ts defines the text; the firmware mirrors it.
 */
export const ClockTile = Type.Object(
  {
    type: Type.Literal('clock'),
    ...Placement,
    label: Type.Optional(Label),
    show: Type.Optional(Type.Union(ClockShow.anyOf, { description: 'Absent: time.' })),
    hour12: Type.Optional(
      Type.Boolean({ description: '12-hour time with AM/PM. Absent: 24-hour.' }),
    ),
    seconds: Type.Optional(Type.Boolean({ description: 'Show seconds. Absent: false.' })),
    dateFormat: Type.Optional(
      Type.Union(
        CLOCK_DATE_FORMATS.map((f) => Type.Literal(f)),
        {
          description:
            'ymd: 2026-11-04; dmy: 04.11.2026; mdy: 11/04/2026; weekday: Wed 4 Nov. Absent: ymd.',
        },
      ),
    ),
    utc: Type.Optional(
      Type.Boolean({ description: 'Show UTC instead of the layout time zone. Absent: false.' }),
    ),
  },
  { additionalProperties: false },
);

/** Defaults for omitted clock tile fields. */
export const CLOCK_DEFAULTS = {
  show: 'time',
  hour12: false,
  seconds: false,
  dateFormat: 'ymd',
  utc: false,
} as const;

/** Boolean SignalK path: shows its state and sends a PUT to the same path when tapped. */
export const SwitchTile = Type.Object(
  {
    type: Type.Literal('switch'),
    ...Placement,
    path: SkPath,
    label: Type.Optional(Label),
    style: Type.Optional(
      Type.Union([Type.Literal('toggle'), Type.Literal('button')], {
        description:
          'toggle (default): a caption, a toggle and on/off; button: the whole tile is the button, ' +
          'its label on it and a status LED in the corner (ADR-0065).',
      }),
    ),
  },
  { additionalProperties: false },
);

/**
 * Switch buttons (ADR-0065): the label's font is the largest of the display's, its line height at
 * most `maxLinePercent` % of the tile's height (so a panel of buttons reads evenly), that fits the
 * tile in at most `maxLines` lines without breaking a word (the cap never rules out the smallest
 * font; when nothing fits, the smallest, a word too wide cut with "..."); the
 * status LED's diameter is `ledPercent` % of the tile's shorter side, from `ledMin` to `ledMax`
 * px, inset by half of it; while a tap waits for confirmation it blinks every `blinkMs`.
 */
export const SWITCH_BUTTON_FIT = {
  maxLines: 3,
  maxLinePercent: 24,
  ledPercent: 12,
  ledMin: 8,
  ledMax: 22,
  blinkMs: 400,
} as const;

/**
 * GPS position: latitude over longitude, as text in one of the POSITION_FORMATS (position.ts
 * defines the text; the firmware mirrors it). The device picks the largest font that fits.
 */
export const PositionTile = Type.Object(
  {
    type: Type.Literal('position'),
    ...Placement,
    path: Type.Optional(SkPath),
    label: Type.Optional(Label),
    format: Type.Optional(
      Type.Union(
        [Type.Literal('ddm'), Type.Literal('dms'), Type.Literal('dd'), Type.Literal('decimal')],
        {
          description:
            "ddm: 60° 09.000' N; dms: 60° 09' 00.0\" N; dd: 60.15000° N; decimal: 60.150000 (signed).",
        },
      ),
    ),
    decimals: Type.Optional(Decimals),
    staleAfter: DataItem.properties.staleAfter,
  },
  { additionalProperties: false },
);

/** Defaults for omitted position tile fields (decimals: POSITION_DEFAULT_DECIMALS per format). */
export const POSITION_DEFAULTS = {
  path: 'navigation.position',
  format: 'ddm',
} as const;

/** A notifications path, or a prefix of one: `notifications` and its branches (ADR-0038). */
export const NotificationPrefix = Type.String({
  pattern: '^notifications(\\.[A-Za-z0-9_-]+)*$',
  maxLength: 96,
  errorCode: 'INVALID_PATH',
  description: 'notifications, or a branch of it such as notifications.electrical.',
});

/**
 * Alarms panel (ADR-0038): every active SignalK notification (`notifications.*` in a state above
 * normal), worst first, with its state, message and age and an ACK per row. The display reads the
 * alarm banner's table (ADR-0014), so the tile follows no paths of its own; the banner stays.
 */
export const AlarmsTile = Type.Object(
  {
    type: Type.Literal('alarms'),
    ...Placement,
    label: Type.Optional(Label),
    prefix: Type.Optional(NotificationPrefix),
    showAcknowledged: Type.Optional(
      Type.Boolean({ description: 'List acknowledged alarms too (dimmed). Absent: true.' }),
    ),
  },
  { additionalProperties: false },
);

/** Defaults for omitted alarms tile fields. */
export const ALARMS_DEFAULTS = {
  label: 'Alarms',
  prefix: 'notifications',
  showAcknowledged: true,
} as const;

/**
 * What an alarms tile draws (ADR-0038), in device pixels: rows `rowHeight` tall (a touch target),
 * as many as fit under the title; an ACK button per row from `ackWidth` of content width.
 * Generated into esphelm_sizes.h.
 */
export const ALARMS_FIT = { rowHeight: 48, ackWidth: 220 } as const;

/**
 * Wind rose: apparent and true wind pointers relative to the bow, heading, and named slots at
 * predetermined positions in the centre, each showing a user-chosen DataItem.
 */
const WindRoseSlots = Type.Object(
  {
    // stacked in the middle of the rose
    center1: Type.Optional(DataItem),
    center2: Type.Optional(DataItem),
    center3: Type.Optional(DataItem),
    // in the tile's corners, outside the ring (shown when there is room)
    topLeft: Type.Optional(DataItem),
    topRight: Type.Optional(DataItem),
    bottomLeft: Type.Optional(DataItem),
    bottomRight: Type.Optional(DataItem),
  },
  { additionalProperties: false, errorCode: 'UNKNOWN_SLOT' },
);

/**
 * What a wind rose can record (ADR-0019): its slots, then the three angles it draws. The order
 * is the order of the popup's buttons and of the editor's checkboxes.
 */
export const RoseHistoryKey = Type.Union([
  Type.Literal('center1'),
  Type.Literal('center2'),
  Type.Literal('center3'),
  Type.Literal('topLeft'),
  Type.Literal('topRight'),
  Type.Literal('bottomLeft'),
  Type.Literal('bottomRight'),
  Type.Literal('apparentAngle'),
  Type.Literal('trueDirection'),
  Type.Literal('heading'),
]);
export type RoseHistoryKey = Type.Static<typeof RoseHistoryKey>;
export const ROSE_HISTORY_KEYS = RoseHistoryKey.anyOf.map((l) => l.const) as RoseHistoryKey[];

/**
 * Wind rose laylines (ADR-0029): a beat or gybe angle from SignalK outside min..max degrees is
 * ignored and the tile's fixed angle (absent: `fixed`) used instead. min/max also bound the
 * tile's fixedBeat/fixedGybe. Generated into the firmware's esphelm_sizes.h.
 */
export const WIND_ROSE_TACK = {
  beat: { min: 20, max: 80, fixed: 45 },
  gybe: { min: 100, max: 175, fixed: 150 },
} as const;

export const WindRoseTile = Type.Object(
  {
    type: Type.Literal('wind_rose'),
    ...Placement,
    config: Type.Optional(
      Type.Object(
        {
          apparentAngle: Type.Optional(SkPath),
          trueDirection: Type.Optional(SkPath),
          heading: Type.Optional(SkPath),
          showTrueWind: Type.Optional(Type.Boolean()),
          // Performance graphics (ADR-0029), each off when absent.
          showLaylines: Type.Optional(
            Type.Boolean({
              description:
                'Laylines: the heading on each tack at the beat angle (upwind) or gybe angle (downwind).',
            }),
          ),
          showWaypoint: Type.Optional(
            Type.Boolean({ description: 'A W marker at the bearing to the next waypoint.' }),
          ),
          showTarget: Type.Optional(
            Type.Boolean({ description: "A bar at the polar's target true wind angle." }),
          ),
          beatAngle: Type.Optional(SkPath),
          gybeAngle: Type.Optional(SkPath),
          targetAngle: Type.Optional(SkPath),
          waypointBearing: Type.Optional(SkPath),
          fixedBeat: Type.Optional(
            Type.Integer({
              minimum: WIND_ROSE_TACK.beat.min,
              maximum: WIND_ROSE_TACK.beat.max,
              description: `Beat angle in degrees when SignalK has none. Absent: ${WIND_ROSE_TACK.beat.fixed}.`,
            }),
          ),
          fixedGybe: Type.Optional(
            Type.Integer({
              minimum: WIND_ROSE_TACK.gybe.min,
              maximum: WIND_ROSE_TACK.gybe.max,
              description: `Gybe angle in degrees when SignalK has none. Absent: ${WIND_ROSE_TACK.gybe.fixed}.`,
            }),
          ),
        },
        { additionalProperties: false },
      ),
    ),
    slots: WindRoseSlots,
    history: Type.Optional(
      Type.Array(RoseHistoryKey, {
        uniqueItems: true,
        description:
          'The values that record; a tap on the rose shows their graphs (ADR-0019). Absent: none. A name whose slot is empty records nothing.',
      }),
    ),
  },
  { additionalProperties: false },
);

/** Defaults for omitted wind_rose config fields (standard SignalK paths). */
export const WIND_ROSE_DEFAULTS = {
  apparentAngle: 'environment.wind.angleApparent',
  trueDirection: 'environment.wind.directionTrue',
  heading: 'navigation.headingTrue',
  showTrueWind: true,
  showLaylines: false,
  showWaypoint: false,
  showTarget: false,
  beatAngle: 'performance.beatAngle',
  gybeAngle: 'performance.gybeAngle',
  targetAngle: 'performance.targetAngle',
  waypointBearing: 'navigation.course.calcValues.bearingTrue',
  fixedBeat: WIND_ROSE_TACK.beat.fixed,
  fixedGybe: WIND_ROSE_TACK.gybe.fixed,
} as const;

/**
 * What a wind rose draws for the shorter side of its cell, in device pixels. The device picks
 * the tier from the cell it actually got; the editor uses the same numbers for its size hint.
 * Generated into the firmware's esphelm_sizes.h.
 */
export const WIND_ROSE_FIT = {
  /** At least this: tick labels, heading and every slot that fits. */
  full: 260,
  /** At least this: no tick labels or heading; slots as far as they fit. Below: pointers only. */
  compact: 150,
} as const;

/**
 * Size tiers that scale with the display's fonts (ADR-0051). WIND_ROSE_FIT and ENGINE_FIT's
 * `slots` and `labels` are set for displays whose smallest font has this line height (the
 * 480x480 builds); a display with smaller fonts (the CYD's, the WT32-SC01's, the black-and-white
 * ones) reaches each tier at a proportionally smaller size, so a 320 px high screen can show a
 * wind rose's corner values. Larger fonts never raise a tier. Generated into esphelm_sizes.h.
 */
export const FONT_FIT = { referenceLine: 26 } as const;

/**
 * A size tier `px` for a display whose smallest font has line height `smallestLine` (the first of
 * hello.fontLineHeights): min(px, round(px * smallestLine / FONT_FIT.referenceLine)). Without a
 * ladder, `px` itself. Mirrored by fit_px() in esphelm_sizes.h.
 */
export function fitPx(px: number, smallestLine: number | undefined): number {
  if (smallestLine === undefined || !(smallestLine > 0)) return px;
  return Math.min(
    px,
    Math.floor(
      (px * smallestLine + Math.floor(FONT_FIT.referenceLine / 2)) / FONT_FIT.referenceLine,
    ),
  );
}

/** Autopilot modes the tile can engage (steering.autopilot.state values); `standby` is always there. */
export const AutopilotMode = Type.Union([
  Type.Literal('auto'),
  Type.Literal('wind'),
  Type.Literal('route'),
]);
export type AutopilotMode = Type.Static<typeof AutopilotMode>;

/**
 * Autopilot: state, target and heading, plus course and mode buttons that send PUTs (classic
 * SignalK autopilot paths, as the legacy app). Safety rules (ADR-0011): engaging needs a tap and a
 * confirming tap, standby is one tap, course changes only while engaged, no controls when the
 * cell is too small (AUTOPILOT_FIT) or the display is offline.
 */
export const AutopilotTile = Type.Object(
  {
    type: Type.Literal('autopilot'),
    ...Placement,
    label: Type.Optional(Label),
    modes: Type.Optional(Type.Array(AutopilotMode, { uniqueItems: true })),
    config: Type.Optional(
      Type.Object(
        {
          statePath: Type.Optional(SkPath),
          targetPath: Type.Optional(SkPath),
          adjustPath: Type.Optional(SkPath),
          headingPath: Type.Optional(SkPath),
        },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
);

/** Defaults for omitted autopilot fields (the paths the legacy autopilot app uses). */
export const AUTOPILOT_DEFAULTS = {
  modes: ['auto', 'wind', 'route'] as readonly AutopilotMode[],
  statePath: 'steering.autopilot.state',
  targetPath: 'steering.autopilot.target',
  adjustPath: 'steering.autopilot.actions.adjustHeading',
  headingPath: 'navigation.headingMagnetic',
} as const;

/**
 * Smallest content box (device pixels) in which an autopilot tile shows its buttons (about
 * 56 px each, a finger-sized target). Smaller tiles show status only. Generated into
 * esphelm_sizes.h; the editor uses the same numbers for its size hint.
 */
export const AUTOPILOT_FIT = { controlsWidth: 260, controlsHeight: 220 } as const;

/**
 * How tile text follows the tile size (ADR-0017). The device has a ladder of compiled fonts and
 * gives each tile's number the largest one whose sample text ("88" plus the tile's decimals)
 * fits; captions and units take the largest font at most `companionPercent` of the number's line
 * height (never below the smallest). Generated into esphelm_sizes.h.
 */
export const TEXT_FIT = { companionPercent: 40, sampleDigits: 2 } as const;

/**
 * Value history (ADR-0018, ADR-0019). The display records every value switched on (value tiles
 * with `history: true`, the wind rose's `history` names), from boot, into one ring of `points`
 * points per window (each point: mean, min and max of its values). Boards without PSRAM keep
 * only the first `noPsramWindows` windows and fewer values. Generated into esphelm_sizes.h; the
 * editor's mock popup and its memory counter use the same numbers.
 */
export const HISTORY = {
  points: 120,
  windows: [
    { label: '10 min', seconds: 600 },
    { label: '1 h', seconds: 3600 },
    { label: '6 h', seconds: 21600 },
  ],
  noPsramWindows: 2,
  maxValuesPsram: 48,
  maxValuesNoPsram: 6,
  /** Largest history response from the server the display reads (ADR-0049), in bytes. */
  backfillMaxBody: 16384,
} as const;

/**
 * Graph tile (ADR-0021): content box height in device pixels from which it shows its y labels
 * and time label (else only the header and the line). Generated into esphelm_sizes.h; the
 * editor's preview uses the same number.
 */
export const GRAPH_FIT = { axisHeight: 120 } as const;

/**
 * Heading tape (ADR-0022), in device pixels: minor (5°) ticks are drawn when they are at least
 * `minorTickPx` apart, and every 10° is labelled when 10° is at least `label10Px` (else every
 * 30°). Generated into esphelm_sizes.h; headingTape.ts and the editor's preview use them.
 */
export const HEADING_TAPE_FIT = { minorTickPx: 6, label10Px: 40 } as const;

/** Zones read from SignalK metadata (ADR-0020): how many of a path's zones are used. */
export const SERVER_ZONES = {
  maxPerPath: 16,
} as const;

/**
 * Chart (ADR-0030, before that a page kind, ADR-0012): map tiles of a SignalK chart centred on
 * the vessel, north up, with the vessel, the anchor position and alarm radius when `anchor` is
 * on, and the active route and next waypoint when `route` is on (ADR-0037). Charts on one display share their map tiles. Only displays with PSRAM render it (they
 * list "chart" in hello.widgets). `orientation` turns the map heading up or course up (ADR-0060).
 */
/** Chart orientations (ADR-0060): north up, heading up (the vessel's heading), course up (COG). */
export const CHART_ORIENTATIONS = ['north', 'heading', 'course'] as const;
export type ChartOrientationName = (typeof CHART_ORIENTATIONS)[number];
export const ChartOrientation = Type.Union(
  [Type.Literal('north'), Type.Literal('heading'), Type.Literal('course')],
  { description: 'Which way is up: north, the heading or the course over ground.' },
);

export const ChartTile = Type.Object(
  {
    type: Type.Literal('chart'),
    ...Placement,
    chart: ChartId,
    zoom: Type.Optional(Type.Integer({ minimum: 1, maximum: 20 })),
    anchor: Type.Optional(Type.Boolean()),
    /** The active route and the next waypoint (ADR-0037); on when omitted. */
    route: Type.Optional(Type.Boolean()),
    /** Which way is up (ADR-0060); north when omitted. A button on the display cycles it. */
    orientation: Type.Optional(ChartOrientation),
    config: Type.Optional(
      Type.Object(
        {
          positionPath: Type.Optional(SkPath),
          headingPath: Type.Optional(SkPath),
          /** Course and speed over ground, for course up (ADR-0060). */
          cogPath: Type.Optional(SkPath),
          sogPath: Type.Optional(SkPath),
          anchorPositionPath: Type.Optional(SkPath),
          anchorRadiusPath: Type.Optional(SkPath),
          anchorAlarmPath: Type.Optional(SkPath),
          activeRoutePath: Type.Optional(SkPath),
          nextPointPath: Type.Optional(SkPath),
          previousPointPath: Type.Optional(SkPath),
          distancePath: Type.Optional(SkPath),
        },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
);

/** Defaults for omitted chart fields (the paths the legacy chart app uses). */
export const CHART_DEFAULTS = {
  zoom: 15,
  anchor: true,
  orientation: 'north',
  positionPath: 'navigation.position',
  headingPath: 'navigation.headingTrue',
  cogPath: 'navigation.courseOverGroundTrue',
  sogPath: 'navigation.speedOverGround',
  anchorPositionPath: 'navigation.anchor.position',
  anchorRadiusPath: 'navigation.anchor.maxRadius',
  anchorAlarmPath: 'notifications.navigation.anchor',
  // SignalK's course API (v2): the route, the waypoints of the leg sailed, the distance to go.
  route: true,
  activeRoutePath: 'navigation.course.activeRoute',
  nextPointPath: 'navigation.course.nextPoint',
  previousPointPath: 'navigation.course.previousPoint',
  distancePath: 'navigation.course.calcValues.distance',
} as const;

/**
 * What a chart draws for the shorter side of its cell, in device pixels (ADR-0030): the zoom
 * buttons from `buttons`, the position line from `info`; below `buttons` an anchor alarm is a
 * red border instead of a banner. Generated into esphelm_sizes.h; the editor's size hint uses it.
 */
export const CHART_FIT = { buttons: 200, info: 260 } as const;

/** Icons an engine slot can show (ADR-0032), drawn by the firmware and the editor from ENGINE_ICONS. */
export const ENGINE_ICON_NAMES = ['oil', 'fuel', 'temperature', 'battery'] as const;
export type EngineIconName = (typeof ENGINE_ICON_NAMES)[number];
export const EngineIcon = Type.Union(
  [
    Type.Literal('oil'),
    Type.Literal('fuel'),
    Type.Literal('temperature'),
    Type.Literal('battery'),
    Type.Literal('none'),
  ],
  { description: 'The icon beside the slot. Absent or none: the label in small text instead.' },
);

/** One of an engine tile's small gauges: a value on its own scale, with zones and an icon. */
export const EngineSlot = Type.Object(
  {
    ...DataItem.properties,
    min: Type.Number({ description: 'Scale start, in display units.' }),
    max: Type.Number({ description: 'Scale end, in display units; must be greater than min.' }),
    zones: Type.Optional(Type.Array(Zone)),
    icon: Type.Optional(EngineIcon),
  },
  { additionalProperties: false },
);
export type EngineSlot = Type.Static<typeof EngineSlot>;

const EngineSlots = Type.Object(
  {
    // inside the RPM arc on the left and the right, rising upward
    left: Type.Optional(EngineSlot),
    right: Type.Optional(EngineSlot),
    // in the RPM arc's open bottom, rising left to right
    bottom: Type.Optional(EngineSlot),
    // values in the tile's corners, outside the RPM arc (shown when there is room), as on a wind rose
    topLeft: Type.Optional(DataItem),
    topRight: Type.Optional(DataItem),
    bottomLeft: Type.Optional(DataItem),
    bottomRight: Type.Optional(DataItem),
  },
  { additionalProperties: false, errorCode: 'UNKNOWN_SLOT' },
);
/** An engine tile's small gauges (ADR-0032). */
export const ENGINE_GAUGE_SLOTS = ['left', 'right', 'bottom'] as const;
export type EngineSlotName = (typeof ENGINE_GAUGE_SLOTS)[number];
/** An engine tile's corner values, in the tile's corners outside the RPM arc. */
export const ENGINE_CORNER_SLOTS = ['topLeft', 'topRight', 'bottomLeft', 'bottomRight'] as const;
export type EngineCornerName = (typeof ENGINE_CORNER_SLOTS)[number];

/**
 * Engine (ADR-0032): a large RPM arc (the tile's own path, unit, range and zones, as a gauge's,
 * so the server's zones apply to it) with three small gauges inside it, each a free slot, and up to
 * four values in the tile's corners.
 */
export const EngineTile = Type.Object(
  {
    type: Type.Literal('engine'),
    ...Placement,
    ...DataItem.properties,
    min: Scale.min,
    max: Scale.max,
    zones: Scale.zones,
    slots: EngineSlots,
  },
  { additionalProperties: false },
);

/** A new engine tile in the editor: the legacy engine screen's values (propulsion.p0). */
export const ENGINE_DEFAULTS = {
  path: 'propulsion.p0.revolutions',
  unit: 'rpm',
  decimals: 0,
  label: 'RPM',
  min: 0,
  max: 5000,
  zones: [
    { from: 0, to: 1500, state: 'warn' },
    { from: 1500, to: 3500, state: 'normal' },
    { from: 3500, to: 5000, state: 'alarm' },
  ],
  slots: {
    left: {
      path: 'propulsion.p0.oilPressure',
      unit: 'bar',
      decimals: 1,
      label: 'Oil',
      min: 0,
      max: 6,
      zones: [
        { from: 0, to: 1, state: 'alarm' },
        { from: 2, to: 5, state: 'normal' },
      ],
      icon: 'oil',
    },
    right: {
      path: 'tanks.fuel.0.currentLevel',
      unit: 'pct',
      decimals: 0,
      label: 'Fuel',
      min: 0,
      max: 100,
      zones: [{ from: 0, to: 15, state: 'alarm' }],
      icon: 'fuel',
    },
    bottom: {
      path: 'propulsion.p0.temperature',
      unit: 'degC',
      decimals: 0,
      label: 'Coolant',
      min: 40,
      max: 120,
      zones: [{ from: 95, to: 120, state: 'alarm' }],
      icon: 'temperature',
    },
  },
} as const satisfies Omit<Type.Static<typeof EngineTile>, 'type' | 'id' | 'x' | 'y' | 'w' | 'h'>;

/**
 * What an engine tile draws for the shorter side of its cell, in device pixels (ADR-0032): the
 * slots from `slots`, the tick labels and unit from `labels`, below that the RPM arc alone. Minor
 * ticks only where they are `minorTickPx` apart. Generated into esphelm_sizes.h.
 */
export const ENGINE_FIT = { slots: 260, labels: 160, minorTickPx: 5 } as const;

/**
 * Battery (ADR-0046): a battery outline filled to the state of charge, the % beside it, and below
 * it the current and power, what the battery is doing ("14 h 20 left", "Charging: Bulk") and solar.
 * The tile's own DataItem is the state of charge, a SignalK ratio (0..1; the fill uses it as such,
 * the number is shown in its unit, % by default); its zones colour the fill and the server's zones
 * replace them (ADR-0020), as on a value tile. Positive current means charging (Victron and most
 * BMSes); `invertCurrent` turns that round. battery.ts defines the text; the firmware mirrors it.
 */
export const BatteryTile = Type.Object(
  {
    type: Type.Literal('battery'),
    ...Placement,
    ...DataItem.properties,
    zones: Type.Optional(Type.Array(ValueZone)),
    history: Type.Optional(
      Type.Boolean({
        description:
          'Record the state of charge; a tap on the tile shows its graph (ADR-0018). Absent means false.',
      }),
    ),
    voltage: Type.Optional(DataItem),
    current: Type.Optional(DataItem),
    // absent: voltage times current, while both are fresh
    power: Type.Optional(DataItem),
    // seconds until empty (capacity.timeRemaining), shown as "14 h 20 left"; no unit or decimals
    timeRemaining: Type.Optional(DataItem),
    solar: Type.Optional(DataItem),
    // a text path such as electrical.chargers.<id>.chargingMode: "bulk" shows as "Charging: Bulk"
    chargingModePath: Type.Optional(SkPath),
    invertCurrent: Type.Optional(
      Type.Boolean({
        description:
          'Negative current (and power) means charging. Absent: false, positive is charging.',
      }),
    ),
  },
  { additionalProperties: false },
);

/** The fields a new battery tile gets for battery `id` (electrical.batteries.<id>, SignalK's paths). */
export function batteryDefaults(id: string) {
  const base = `electrical.batteries.${id}`;
  return {
    path: `${base}.capacity.stateOfCharge`,
    unit: 'pct',
    decimals: 0,
    label: id.charAt(0).toUpperCase() + id.slice(1),
    zones: [
      { to: 20, state: 'alarm' },
      { from: 20, to: 40, state: 'warn' },
    ],
    voltage: { path: `${base}.voltage`, unit: 'V', decimals: 1 },
    current: { path: `${base}.current`, unit: 'A', decimals: 1 },
    timeRemaining: { path: `${base}.capacity.timeRemaining` },
  } as const satisfies Omit<Type.Static<typeof BatteryTile>, 'type' | 'id' | 'x' | 'y' | 'w' | 'h'>;
}

/**
 * How a battery tile shares its content height (ADR-0046), in device pixels: its text lines use the
 * largest font at most `linePercent` % of the height whose line height fits `lineWidths` times in
 * the width; a row is dropped (solar, then the state, the current and power, the caption) while the
 * battery would be less than `minBody` tall. Generated into esphelm_sizes.h; battery.ts batteryRows().
 */
export const BATTERY_FIT = { linePercent: 15, lineWidths: 8, minBody: 40 } as const;

/**
 * SignalK's tank types (tanks.<fluid>.<id>), in the order of the tank tile's colours
 * (tank.ts TANK_COLORS, esphelm_tank.h).
 */
export const TANK_FLUIDS = [
  'freshWater',
  'wasteWater',
  'blackWater',
  'fuel',
  'lubrication',
  'liveWell',
  'baitWell',
  'gas',
  'ballast',
] as const;
export type TankFluid = (typeof TANK_FLUIDS)[number];
// What the tank holds, SignalK's tank type; it picks the fill colour. Absent on a tile: from the
// path (tanks.<fluid>.…), else grey.
export const TankFluid = Type.Union([
  Type.Literal('freshWater'),
  Type.Literal('wasteWater'),
  Type.Literal('blackWater'),
  Type.Literal('fuel'),
  Type.Literal('lubrication'),
  Type.Literal('liveWell'),
  Type.Literal('baitWell'),
  Type.Literal('gas'),
  Type.Literal('ballast'),
]);

/** The editor's name for each fluid, a new tank tile's label. */
export const TANK_FLUID_NAMES: Record<TankFluid, string> = {
  freshWater: 'Fresh water',
  wasteWater: 'Waste water',
  blackWater: 'Black water',
  fuel: 'Fuel',
  lubrication: 'Lubrication',
  liveWell: 'Live well',
  baitWell: 'Bait well',
  gas: 'Gas',
  ballast: 'Ballast',
};

/**
 * Tank (ADR-0067): a column filled to the tank's level in the fluid's colour, the % large over it,
 * the label above and the volume below. The tile's own DataItem is the level, a SignalK ratio
 * (0..1; the fill uses it as such, the number is shown in its unit, % by default); its zones colour
 * the fill (warn and alarm) and the server's zones replace them (ADR-0020), as on a battery tile.
 * The volume is `volume` (currentVolume), else the level times `capacityPath`. tank.ts defines the
 * colours, text and rows; the firmware mirrors it.
 */
export const TankTile = Type.Object(
  {
    type: Type.Literal('tank'),
    ...Placement,
    ...DataItem.properties,
    fluid: Type.Optional(TankFluid),
    color: Type.Optional(
      Type.Union(ValueColor.anyOf, {
        description: "A named colour for the fill in place of the fluid's (normal level only).",
      }),
    ),
    zones: Type.Optional(Type.Array(ValueZone)),
    history: Type.Optional(
      Type.Boolean({
        description:
          'Record the level; a tap on the tile shows its graph (ADR-0018). Absent means false.',
      }),
    ),
    // tanks.<fluid>.<id>.currentVolume, m3, shown in its unit (L by default)
    volume: Type.Optional(DataItem),
    // tanks.<fluid>.<id>.capacity, m3: without `volume`, the volume is the level times this,
    // shown in the volume's unit when there is one, else litres
    capacityPath: Type.Optional(SkPath),
  },
  { additionalProperties: false },
);

/** A tank tile's zones when the editor makes one, by what it holds (on the %). */
export function tankZones(fluid: TankFluid | null): ValueZone[] {
  switch (fluid) {
    case 'wasteWater':
    case 'blackWater':
      // Full is the problem.
      return [
        { from: 75, to: 90, state: 'warn' },
        { from: 90, state: 'alarm' },
      ];
    case 'freshWater':
    case 'fuel':
    case 'lubrication':
    case 'gas':
      return [
        { to: 10, state: 'alarm' },
        { from: 10, to: 25, state: 'warn' },
      ];
    default:
      return [];
  }
}

/** The fields a new tank tile gets for tank `id` of `fluid` (tanks.<fluid>.<id>, SignalK's paths). */
export function tankDefaults(fluid: TankFluid, id: string) {
  const base = `tanks.${fluid}.${id}`;
  const name = TANK_FLUID_NAMES[fluid];
  const zones = tankZones(fluid);
  return {
    path: `${base}.currentLevel`,
    unit: 'pct' as const,
    decimals: 0,
    label: id === '0' ? name : `${name} ${id}`,
    fluid,
    ...(zones.length > 0 ? { zones } : {}),
    volume: { path: `${base}.currentVolume`, unit: 'L' as const, decimals: 0 },
    capacityPath: `${base}.capacity`,
  } satisfies Omit<Type.Static<typeof TankTile>, 'type' | 'id' | 'x' | 'y' | 'w' | 'h'>;
}

/**
 * How a tank tile shares its content (ADR-0067), in device pixels: its text lines (label, volume)
 * use the largest font at most `linePercent` % of the height whose line height fits `lineWidths`
 * times in the width; a row is dropped (the volume, then the label) while the column would be less
 * than `minBody` tall. The column is at most `columnAspect` % of its height wide, centred.
 * Generated into esphelm_sizes.h; tank.ts tankRows().
 */
export const TANK_FIT = { linePercent: 14, lineWidths: 6, minBody: 48, columnAspect: 80 } as const;

/**
 * Weather (ADR-0054): the conditions as an icon, the temperature, today's low and high, the wind
 * and up to three more values, from SignalK paths (a forecast plugin such as openmeteo-signalk, or
 * the boat's own sensors). `conditionPath` is read as an OpenWeather icon id ("04n"), a WMO code
 * or a group text ("Clouds"); weather.ts maps it to an icon and writes the text, the firmware
 * mirrors it. Every field is optional: a tile shows what it is given.
 */
export const WeatherTile = Type.Object(
  {
    type: Type.Literal('weather'),
    ...Placement,
    label: Type.Optional(Label),
    conditionPath: Type.Optional(SkPath),
    descriptionPath: Type.Optional(SkPath),
    temperature: Type.Optional(DataItem),
    low: Type.Optional(DataItem),
    high: Type.Optional(DataItem),
    wind: Type.Optional(DataItem),
    // radians, where the wind comes from; shown as one of 16 compass points beside the wind speed
    windDirectionPath: Type.Optional(SkPath),
    gust: Type.Optional(DataItem),
    details: Type.Optional(Type.Array(DataItem, { maxItems: 3 })),
  },
  { additionalProperties: false },
);

/** Where openmeteo-signalk publishes the next hour's forecast, and today's. */
export const WEATHER_FORECAST_PATH = 'environment.forecast';

/**
 * The fields a new weather tile gets from a forecast published under `base` the way
 * openmeteo-signalk does (ADR-0054). Its values come hourly, so each stays fresh for two hours.
 */
export function weatherForecastDefaults(base: string = WEATHER_FORECAST_PATH) {
  const hourly = 7200;
  return {
    label: 'Weather',
    conditionPath: `${base}.weather.icon`,
    descriptionPath: `${base}.description`,
    temperature: { path: `${base}.temperature`, unit: 'degC', decimals: 0, staleAfter: hourly },
    low: {
      path: `${base}.today.temperature.minimum`,
      unit: 'degC',
      decimals: 0,
      staleAfter: hourly,
    },
    high: {
      path: `${base}.today.temperature.maximum`,
      unit: 'degC',
      decimals: 0,
      staleAfter: hourly,
    },
    wind: { path: `${base}.wind.speed`, unit: 'kn', decimals: 0, staleAfter: hourly },
    windDirectionPath: `${base}.wind.direction`,
    gust: { path: `${base}.wind.gust`, unit: 'kn', decimals: 0, staleAfter: hourly },
    details: [
      {
        path: `${base}.precipitation.probability`,
        unit: 'pct',
        decimals: 0,
        label: 'Rain',
        staleAfter: hourly,
      },
      {
        path: `${base}.pressure`,
        unit: 'hPa',
        decimals: 0,
        label: 'Pressure',
        staleAfter: hourly,
      },
    ],
  } as const satisfies Omit<Type.Static<typeof WeatherTile>, 'type' | 'id' | 'x' | 'y' | 'w' | 'h'>;
}

/** The fields a new weather tile gets from the boat's own sensors (no forecast on the server). */
export function weatherSensorDefaults() {
  return {
    label: 'Weather',
    temperature: { path: 'environment.outside.temperature', unit: 'degC', decimals: 0 },
    wind: { path: 'environment.wind.speedTrue', unit: 'kn', decimals: 0 },
    windDirectionPath: 'environment.wind.directionTrue',
    details: [
      { path: 'environment.outside.pressure', unit: 'hPa', decimals: 0, label: 'Pressure' },
    ],
  } as const satisfies Omit<Type.Static<typeof WeatherTile>, 'type' | 'id' | 'x' | 'y' | 'w' | 'h'>;
}

/**
 * How a weather tile shares its content height (ADR-0054), in device pixels: the icon and
 * temperature take what the text rows leave, at least `minMain` and `mainPercent` % of the height;
 * rows are dropped (the details from the last, then low and high, the description, the wind)
 * until it does. The icon is at most `iconPercent` % of the width. Generated into esphelm_sizes.h;
 * weather.ts weatherRows().
 */
export const WEATHER_FIT = { minMain: 40, mainPercent: 40, iconPercent: 45 } as const;

/** The most days a forecast tile shows (ADR-0055). */
export const FORECAST_MAX_DAYS = 7;

/** The line under each day's temperatures (ADR-0055). */
export const ForecastShow = Type.Union([
  Type.Literal('wind'),
  Type.Literal('rain'),
  Type.Literal('none'),
]);
export type ForecastShow = Type.Static<typeof ForecastShow>;

/**
 * Forecast (ADR-0055): the next days from SignalK's Weather API (a provider plugin such as
 * signalk-virtual-weather-sensors), asked by the plugin for the vessel's position and sent to the
 * display in forecast.ts's compact shape. Each day: weekday, icon, high and low, and the wind or
 * the rain. Follows no paths; the display keeps the last answer for offline use.
 */
export const ForecastTile = Type.Object(
  {
    type: Type.Literal('forecast'),
    ...Placement,
    label: Type.Optional(Label),
    days: Type.Optional(
      Type.Integer({
        minimum: 1,
        maximum: FORECAST_MAX_DAYS,
        description: 'How many days, today first. Absent: 5.',
      }),
    ),
    temperatureUnit: Type.Optional(
      Type.Union([Type.Literal('degC'), Type.Literal('degF')], { description: 'Absent: degC.' }),
    ),
    windUnit: Type.Optional(
      Type.Union(
        [Type.Literal('kn'), Type.Literal('mps'), Type.Literal('kmh'), Type.Literal('mph')],
        { description: 'Absent: kn.' },
      ),
    ),
    show: Type.Optional(Type.Union(ForecastShow.anyOf, { description: 'Absent: wind.' })),
  },
  { additionalProperties: false },
);

/**
 * A number an hvac tile sets with − / + (ADR-0053): a target temperature or a power level. `min`,
 * `max` and `step` are in the display unit (`unit`, else the SignalK value as it is); the PUT is
 * converted back to SI. At most HVAC_MAX_STEPS steps from min to max.
 */
export const HvacSetpoint = Type.Object(
  {
    path: SkPath,
    unit: Type.Optional(UnitId),
    decimals: Type.Optional(Decimals),
    min: Type.Number(),
    max: Type.Number(),
    step: Type.Optional(
      Type.Number({ exclusiveMinimum: 0, description: 'One − / + tap. Absent: 1.' }),
    ),
  },
  { additionalProperties: false },
);
export type HvacSetpoint = Type.Static<typeof HvacSetpoint>;

/** The − / + row an hvac mode shows: the target, the level, or none. */
export const HVAC_ADJUSTS = ['target', 'level', 'none'] as const;
export type HvacAdjusts = (typeof HVAC_ADJUSTS)[number];

/** One of an hvac tile's modes: the mode path's value, its button text, the − / + row it shows. */
export const HvacMode = Type.Object(
  {
    value: Type.String({
      pattern: LABEL_PATTERN,
      minLength: 1,
      maxLength: 32,
      errorCode: 'INVALID_LABEL',
      description: 'The mode path\'s value for this mode, e.g. "automatic".',
    }),
    label: Type.Optional(Label),
    adjusts: Type.Union([Type.Literal('target'), Type.Literal('level'), Type.Literal('none')]),
  },
  { additionalProperties: false },
);
export type HvacMode = Type.Static<typeof HvacMode>;

/**
 * Heating or climate control (ADR-0053): a power switch, the current temperature, and − / + for a
 * target temperature and/or a power level, all through SignalK paths and PUTs. Optional modes (a
 * string path and 2 to 4 of its values) pick which − / + row shows; an optional status text path
 * (a heater's phase). Taps on − / + send one PUT a second after the last; no controls offline.
 */
export const HvacTile = Type.Object(
  {
    type: Type.Literal('hvac'),
    ...Placement,
    label: Type.Optional(Label),
    powerPath: SkPath,
    temperature: Type.Optional(DataItem),
    target: Type.Optional(HvacSetpoint),
    level: Type.Optional(HvacSetpoint),
    mode: Type.Optional(
      Type.Object(
        {
          path: SkPath,
          options: Type.Array(HvacMode, { minItems: 2, maxItems: 4 }),
        },
        { additionalProperties: false },
      ),
    ),
    statusPath: Type.Optional(SkPath),
  },
  { additionalProperties: false },
);

/** Defaults for omitted forecast tile fields. */
export const FORECAST_DEFAULTS = {
  label: 'Weather forecast',
  days: 5,
  temperatureUnit: 'degC',
  windUnit: 'kn',
  show: 'wind',
} as const;

/**
 * How a forecast tile lays out its days (ADR-0055), in device pixels: in columns at least
 * `minColumn` wide when the tile is wider than tall, else in rows at least `minRow` tall; days
 * that don't fit are dropped from the end. A column's icon is at most `iconPercent` % of its width
 * and is dropped below `minIcon`; the third line (wind or rain) goes before the icon would. Rows
 * show the third line from `rowThirdWidth`. Generated into esphelm_sizes.h; forecast.ts
 * forecastFit().
 */
export const FORECAST_FIT = {
  minColumn: 56,
  minRow: 32,
  minIcon: 20,
  iconPercent: 60,
  rowThirdWidth: 220,
} as const;

/**
 * How the display asks for the forecast (ADR-0055): every `refreshMinutes`, again after
 * `retryMinutes` when it failed; an answer older than `staleHours` is drawn muted; answers above
 * `maxBody` bytes are refused. Generated into esphelm_sizes.h.
 */
export const FORECAST_FETCH = {
  refreshMinutes: 60,
  retryMinutes: 5,
  staleHours: 12,
  maxBody: 4096,
  maxDays: FORECAST_MAX_DAYS,
} as const;

/**
 * Tide (ADR-0057): the tide's curve from 6 h back to 18 h ahead with now marked on it, the height
 * now and whether it rises, and the next high and low water. From signalk-tides' Tides API, asked
 * by the plugin for the vessel's station and sent to the display in tide.ts's compact shape.
 * Follows no paths; the display keeps the last answer for offline use.
 */
export const TideTile = Type.Object(
  {
    type: Type.Literal('tide'),
    ...Placement,
    label: Type.Optional(Label),
    unit: Type.Optional(
      Type.Union([Type.Literal('m'), Type.Literal('ft')], { description: 'Heights. Absent: m.' }),
    ),
    hour12: Type.Optional(
      Type.Boolean({ description: '12-hour times with AM/PM. Absent: 24-hour.' }),
    ),
    // The water under the keel, m (environment.depth.belowKeel): with it the curve shows the
    // keel's level when the water ahead gets shallow (ADR-0058).
    depth: Type.Optional(SkPath),
    // Speed over ground, m/s (navigation.speedOverGround): the keel isn't shown while the boat
    // moves faster than TIDE_KEEL.maxSpeed. Absent: not checked.
    speed: Type.Optional(SkPath),
    shallow: Type.Optional(
      Type.Number({
        exclusiveMinimum: 0,
        maximum: 100,
        description:
          'm: the keel shows when the least water under it in the hours ahead would be under this. Absent: 2.',
      }),
    ),
  },
  { additionalProperties: false },
);

/** Defaults for omitted tide tile fields. */
export const TIDE_DEFAULTS = {
  label: 'Tide',
  unit: 'm',
  hour12: false,
} as const;

/**
 * The keel on a tide tile's curve (ADR-0058): shown when the least water under it from now to the
 * curve's end would be under `shallow` m (the tile's `shallow` overrides it), not while the speed
 * over ground is above `maxSpeed` m/s (about 1 kn: under way the seabed under the boat changes).
 * Generated into esphelm_sizes.h.
 */
export const TIDE_KEEL = {
  shallow: 2,
  maxSpeed: 0.5,
  // the paths the editor fills in: SignalK's depth under the keel and speed over ground
  depthPath: 'environment.depth.belowKeel',
  speedPath: 'navigation.speedOverGround',
} as const;

/** The time a tide tile's curve spans (ADR-0057): `backHours` before now, `aheadHours` after. */
export const TIDE_WINDOW = { backHours: 6, aheadHours: 18 } as const;

/**
 * How a tide tile lays out its content box (ADR-0057), in device pixels: the curve keeps at least
 * `minPlot` px of height or the tile shows text only; the next high and low go in one row from
 * `oneRowWidth`, else in two, and in long form ("High 14:32 2.1 m") from `longTextWidth`, else
 * short ("H 14:32"); the times of the highs and lows on the curve from `labelsPlot` px of curve
 * and `labelsWidth` of width. Generated into esphelm_sizes.h; tide.ts tideFit().
 */
export const TIDE_FIT = {
  minPlot: 40,
  oneRowWidth: 300,
  longTextWidth: 150,
  labelsPlot: 90,
  labelsWidth: 160,
} as const;

/**
 * How the tide is asked for and sent (ADR-0057): the plugin sends levels every `stepSeconds` from
 * `pastHours` back to `futureHours` ahead (241), at most `maxLevels`, and at most `maxExtremes`
 * highs and lows; the display asks every `refreshHours`, again after `retryMinutes` when it failed,
 * draws an answer older than `staleHours` muted, and refuses answers above `maxBody` bytes.
 * Generated into esphelm_sizes.h.
 */
export const TIDE_FETCH = {
  stepSeconds: 900,
  pastHours: 12,
  futureHours: 48,
  maxLevels: 256,
  maxExtremes: 16,
  refreshHours: 6,
  retryMinutes: 10,
  staleHours: 36,
  maxBody: 6144,
  stationMax: 24,
} as const;
/** Where a diesel heater bridged to SignalK publishes (the heater package's default prefix). */
export const HVAC_HEATER_PATH = 'environment.inside.heater';

/**
 * The fields a new hvac tile gets for a diesel heater publishing under `base` (ADR-0053): power,
 * cabin temperature, target 8..36 °C, level 1..10, the level / automatic modes and its phase.
 */
export function hvacHeaterDefaults(base: string = HVAC_HEATER_PATH) {
  return {
    label: 'Heater',
    powerPath: `${base}.on`,
    temperature: { path: `${base}.temperature`, unit: 'degC', decimals: 0, label: 'Cabin' },
    target: { path: `${base}.targetTemperature`, unit: 'degC', min: 8, max: 36 },
    level: { path: `${base}.level`, min: 1, max: 10 },
    mode: {
      path: `${base}.mode`,
      options: [
        { value: 'level', label: 'Level', adjusts: 'level' },
        { value: 'automatic', label: 'Auto', adjusts: 'target' },
      ],
    },
    statusPath: `${base}.phase`,
  } as const satisfies Omit<Type.Static<typeof HvacTile>, 'type' | 'id' | 'x' | 'y' | 'w' | 'h'>;
}

/** Most steps from a setpoint's min to its max (a step of 0.001 over 0..100 is a mistake). */
export const HVAC_MAX_STEPS = 1000;

/**
 * Smallest content box (device pixels) in which an hvac tile shows its power switch and − / +
 * buttons (finger-sized); smaller tiles show status only. Generated into esphelm_sizes.h.
 */
export const HVAC_FIT = { controlsWidth: 200, controlsHeight: 170 } as const;

/** The speed units a performance or tack tile can show (ADR-0062). */
export const SAILING_SPEED_UNITS = ['kn', 'mps', 'kmh', 'mph'] as const;
export const SailingSpeedUnit = Type.Union(SAILING_SPEED_UNITS.map((u) => Type.Literal(u)));
/** The distance units a tack tile can show (ADR-0062). */
export const SAILING_DISTANCE_UNITS = ['nmi', 'km'] as const;
export const SailingDistanceUnit = Type.Union(SAILING_DISTANCE_UNITS.map((u) => Type.Literal(u)));

/**
 * Performance (ADR-0062): the boat speed as a % of the polar, big and coloured by `zones` (in %),
 * a bar under it, and rows for the speed, VMG and true wind angle against their targets with a
 * steering hint ("Head up", "Bear away"). The values come from a polar plugin (such as
 * signalk-polar-performance-plugin); without one the tile still shows the speed, the true wind
 * angle and a VMG from them. performance.ts defines the text; the firmware mirrors it.
 */
export const PerformanceTile = Type.Object(
  {
    type: Type.Literal('performance'),
    ...Placement,
    label: Type.Optional(Label),
    speedUnit: Type.Optional(SailingSpeedUnit),
    zones: Type.Optional(
      Type.Array(ValueZone, {
        description: 'Ranges of the polar %. Absent or empty: alarm under 85, warn under 95.',
      }),
    ),
    config: Type.Optional(
      Type.Object(
        {
          ratio: Type.Optional(SkPath),
          polarSpeed: Type.Optional(SkPath),
          speed: Type.Optional(SkPath),
          targetSpeed: Type.Optional(SkPath),
          vmg: Type.Optional(SkPath),
          targetVmg: Type.Optional(SkPath),
          trueWindAngle: Type.Optional(SkPath),
          targetAngle: Type.Optional(SkPath),
        },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
);

/** Defaults for omitted performance config fields: signalk-polar-performance-plugin's paths. */
export const PERFORMANCE_DEFAULTS = {
  ratio: 'performance.polarSpeedRatio',
  polarSpeed: 'performance.polarSpeed',
  speed: 'navigation.speedThroughWater',
  targetSpeed: 'performance.targetSpeed',
  vmg: 'performance.velocityMadeGood',
  targetVmg: 'performance.targetVelocityMadeGood',
  trueWindAngle: 'environment.wind.angleTrueWater',
  targetAngle: 'performance.targetAngle',
} as const;

/** A performance tile's zones when it has none, in %. */
export const PERFORMANCE_ZONES = [
  { to: 85, state: 'alarm' },
  { from: 85, to: 95, state: 'warn' },
] as const satisfies readonly ValueZone[];

/**
 * How a performance or tack tile shares its content height (ADR-0062), in device pixels, as the
 * battery's (BATTERY_FIT): the rows' font is the largest at most `linePercent` % of the height
 * whose line height fits `lineWidths` times in the width; rows are dropped while the big value's
 * band would be under `minBody`. The performance tile's steering hint shows outside `deadband`
 * degrees of the target angle. The tack tile says "Tack now" within `nowSeconds` of the layline
 * and gives no time below `minSpeed` m/s. Generated into esphelm_sizes.h.
 */
export const SAILING_FIT = {
  linePercent: 14,
  lineWidths: 9,
  minBody: 36,
  deadband: 2,
  nowSeconds: 30,
  minSpeed: 0.25,
} as const;

/**
 * Tack and gybe helper (ADR-0062): the heading after a tack (upwind) or gybe (downwind), big, by
 * the wind rose's laylines (ADR-0029: SignalK's beat or gybe angle, else the fixed one); with an
 * active waypoint, how far to sail before tacking onto its layline, how long that takes, how far
 * after, and "Tack now" once the layline is reached. tack.ts defines the maths and text; the
 * firmware mirrors it.
 */
export const TackTile = Type.Object(
  {
    type: Type.Literal('tack'),
    ...Placement,
    speedUnit: Type.Optional(SailingSpeedUnit),
    distanceUnit: Type.Optional(SailingDistanceUnit),
    config: Type.Optional(
      Type.Object(
        {
          heading: Type.Optional(SkPath),
          trueDirection: Type.Optional(SkPath),
          beatAngle: Type.Optional(SkPath),
          gybeAngle: Type.Optional(SkPath),
          waypointBearing: Type.Optional(SkPath),
          waypointDistance: Type.Optional(SkPath),
          speedOverGround: Type.Optional(SkPath),
          fixedBeat: Type.Optional(
            Type.Integer({
              minimum: WIND_ROSE_TACK.beat.min,
              maximum: WIND_ROSE_TACK.beat.max,
              description: `Beat angle in degrees when SignalK has none. Absent: ${WIND_ROSE_TACK.beat.fixed}.`,
            }),
          ),
          fixedGybe: Type.Optional(
            Type.Integer({
              minimum: WIND_ROSE_TACK.gybe.min,
              maximum: WIND_ROSE_TACK.gybe.max,
              description: `Gybe angle in degrees when SignalK has none. Absent: ${WIND_ROSE_TACK.gybe.fixed}.`,
            }),
          ),
        },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
);

/** Defaults for omitted tack config fields: the wind rose's paths and the course API's. */
export const TACK_DEFAULTS = {
  heading: WIND_ROSE_DEFAULTS.heading,
  trueDirection: WIND_ROSE_DEFAULTS.trueDirection,
  beatAngle: WIND_ROSE_DEFAULTS.beatAngle,
  gybeAngle: WIND_ROSE_DEFAULTS.gybeAngle,
  waypointBearing: WIND_ROSE_DEFAULTS.waypointBearing,
  waypointDistance: 'navigation.course.calcValues.distance',
  speedOverGround: 'navigation.speedOverGround',
  fixedBeat: WIND_ROSE_TACK.beat.fixed,
  fixedGybe: WIND_ROSE_TACK.gybe.fixed,
} as const;

/** The distance units a race timer can show (ADR-0063): start lines are a few hundred metres. */
export const RACE_DISTANCE_UNITS = ['m', 'ft'] as const;
export const RaceDistanceUnit = Type.Union(RACE_DISTANCE_UNITS.map((u) => Type.Literal(u)));

/**
 * Race start timer (ADR-0063), for the signalk-racer plugin: its countdown with Start, Sync (to the
 * nearest minute), −1 / +1 min and Reset, counting the race time up after the gun; beeps on a
 * display with a speaker unless `sound` is false. Boat end / Pin end set the start line's ends at
 * the bow (signalk-racer keeps them), and signalk-racer's distance and time to the line, time to
 * burn and line bias show below. The countdown's length is signalk-racer's setting. No paths: the
 * tile reads signalk-racer's `navigation.racing.*` (RACE_PATHS in race.ts). The countdown belongs
 * to the display, not the tile: every race timer on it shows the same, and it keeps counting while
 * the server is away. race.ts defines the text; the firmware mirrors it.
 */
export const RaceTimerTile = Type.Object(
  {
    type: Type.Literal('race_timer'),
    ...Placement,
    distanceUnit: Type.Optional(RaceDistanceUnit),
    sound: Type.Optional(
      Type.Boolean({
        description: 'Beep the countdown on a display with a speaker. Absent: true.',
      }),
    ),
  },
  { additionalProperties: false },
);

/**
 * How a race timer shares its content height (ADR-0063), in device pixels: the rows' font is the
 * largest at most `linePercent` % of the height whose line height fits `lineWidths` times in the
 * width; a button row is `buttonLines` / 10 line heights, at least `minButton`; rows are dropped
 * while the countdown's band would be under `minBody`. Generated into esphelm_sizes.h.
 */
export const RACE_FIT = {
  linePercent: 9,
  lineWidths: 14,
  buttonLines: 18,
  minButton: 30,
  minBody: 40,
} as const;

/** Every grid tile type, keyed by its `type` value. Used by the validator to dispatch. */
export const TILE_TYPES = {
  value: ValueTile,
  gauge: GaugeTile,
  bar: BarTile,
  switch: SwitchTile,
  position: PositionTile,
  wind_rose: WindRoseTile,
  autopilot: AutopilotTile,
  graph: GraphTile,
  heading_tape: HeadingTapeTile,
  clock: ClockTile,
  chart: ChartTile,
  engine: EngineTile,
  alarms: AlarmsTile,
  battery: BatteryTile,
  tank: TankTile,
  weather: WeatherTile,
  forecast: ForecastTile,
  tide: TideTile,
  performance: PerformanceTile,
  tack: TackTile,
  hvac: HvacTile,
  race_timer: RaceTimerTile,
} as const;
export type TileType = keyof typeof TILE_TYPES;

/** Named slots of the tile types that have them. */
export const TILE_SLOTS = {
  wind_rose: Object.keys(WindRoseSlots.properties) as (keyof Type.Static<typeof WindRoseSlots>)[],
  engine: Object.keys(EngineSlots.properties) as (EngineSlotName | EngineCornerName)[],
} as const;

export const Tile = Type.Union([
  ValueTile,
  GaugeTile,
  BarTile,
  SwitchTile,
  PositionTile,
  WindRoseTile,
  AutopilotTile,
  GraphTile,
  HeadingTapeTile,
  ClockTile,
  ChartTile,
  EngineTile,
  AlarmsTile,
  BatteryTile,
  TankTile,
  WeatherTile,
  ForecastTile,
  TideTile,
  PerformanceTile,
  TackTile,
  HvacTile,
  RaceTimerTile,
]);
export type ValueTile = Type.Static<typeof ValueTile>;
export type GaugeTile = Type.Static<typeof GaugeTile>;
export type BarTile = Type.Static<typeof BarTile>;
export type SwitchTile = Type.Static<typeof SwitchTile>;
export type PositionTile = Type.Static<typeof PositionTile>;
export type WindRoseTile = Type.Static<typeof WindRoseTile>;
export type AutopilotTile = Type.Static<typeof AutopilotTile>;
export type GraphTile = Type.Static<typeof GraphTile>;
export type HeadingTapeTile = Type.Static<typeof HeadingTapeTile>;
export type ClockTile = Type.Static<typeof ClockTile>;
export type ChartTile = Type.Static<typeof ChartTile>;
export type EngineTile = Type.Static<typeof EngineTile>;
export type AlarmsTile = Type.Static<typeof AlarmsTile>;
export type BatteryTile = Type.Static<typeof BatteryTile>;
export type TankTile = Type.Static<typeof TankTile>;
export type WeatherTile = Type.Static<typeof WeatherTile>;
export type ForecastTile = Type.Static<typeof ForecastTile>;
export type TideTile = Type.Static<typeof TideTile>;
export type PerformanceTile = Type.Static<typeof PerformanceTile>;
export type TackTile = Type.Static<typeof TackTile>;
export type HvacTile = Type.Static<typeof HvacTile>;
export type RaceTimerTile = Type.Static<typeof RaceTimerTile>;
export type Tile = Type.Static<typeof Tile>;

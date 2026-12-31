// Tile settings drawer. A DataItem (a tile or a wind-rose slot) gets: SignalK path (searchable,
// with live value and SI units), display unit (only units that fit the path's quantity),
// decimals, label, stale timeout. Gauges and bars add range, zones, centre zero (ADR-0023) and orientation; wind roses
// have their slots, source paths and the true-wind toggle. Value tiles and wind rose values can
// record their history (ADR-0018, ADR-0019), with a count of what the layout records. Graph
// tiles (ADR-0021) add their window, an optional fixed range and zones; they always record. Heading
// tapes (ADR-0022) have their span, markers and paths.
import { useMemo, useState, type ReactNode } from 'react';
import {
  CLOCK_DATE_FORMATS,
  CLOCK_DEFAULTS,
  clockDate,
  clockTime,
  type ClockDateFormat,
  type ClockShow,
  type ClockTile,
  AUTOPILOT_DEFAULTS,
  ALARMS_DEFAULTS,
  FORECAST_DEFAULTS,
  FORECAST_MAX_DAYS,
  type ForecastShow,
  type ForecastTile,
  TIDE_DEFAULTS,
  TIDE_KEEL,
  TIDE_WINDOW,
  type TideTile,
  CHART_DEFAULTS,
  LABEL_PATTERN,
  POSITION_DEFAULT_DECIMALS,
  POSITION_DEFAULTS,
  POSITION_FORMAT_NAMES,
  POSITION_FORMATS,
  formatPosition,
  GRAPH_WINDOWS,
  HEADING_TAPE_DEFAULTS,
  HEADING_TAPE_MARKERS,
  HISTORY,
  historyEnabled,
  roseHistorySeries,
  serverZonesToDisplay,
  UNIT_IDS,
  UNITS,
  WIND_ROSE_DEFAULTS,
  WIND_ROSE_TACK,
  quantityForSignalKUnits,
  unitsForSignalKUnits,
  type AutopilotMode,
  type AutopilotTile,
  type ChartTile,
  type ChartOrientationName,
  type DataItem,
  type BarTile,
  type EngineSlotName,
  type EngineCornerName,
  type EngineTile,
  type GaugeTile,
  ENGINE_ICON_NAMES,
  type GraphTile,
  type GraphWindow,
  type HeadingTapeMarker,
  type HeadingTapeTile,
  type Layout,
  type PositionFormat,
  type PositionTile,
  type AlarmsTile,
  type BatteryTile,
  type TankTile,
  TANK_FLUIDS,
  TANK_FLUID_NAMES,
  tankZones,
  type WeatherTile,
  weatherForecastDefaults,
  HVAC_ADJUSTS,
  hvacHeaterDefaults,
  hvacModeTitle,
  type HvacAdjusts,
  type HvacMode,
  type HvacSetpoint,
  type HvacTile,
  type RoseHistoryKey,
  type Tile,
  type UnitId,
  type ValueColor,
  type ValueTile,
  type ValueZone,
  VALUE_COLORS,
  type WindRoseTile,
  type Zone,
  PERFORMANCE_DEFAULTS,
  PERFORMANCE_ZONES,
  TACK_DEFAULTS,
  RACE_DISTANCE_UNITS,
  SAILING_SPEED_UNITS,
  SAILING_DISTANCE_UNITS,
  type PerformanceTile,
  type TackTile,
  type RaceTimerTile,
} from '@esphelm/schema';
import type { ChartInfo, PathInfo } from '../api';
import { preferredUnit } from '../format';
import {
  BATTERY_VALUES,
  batteryIds,
  tankRefs,
  tankOf,
  type TankRef,
  hasWeatherForecast,
  WEATHER_VALUES,
  type WeatherValueName,
  hasHeater,
  ENGINE_CORNERS,
  ENGINE_SLOTS,
  headingTapeSettings,
  WIND_ROSE_SLOTS,
  type BatteryValueName,
  type SlotName,
} from '../layoutOps';
import { engineFit } from '../sizing';
import { useServerForecast } from '../serverForecast';
import { useServerTide } from '../serverTide';
import { HistoryPreview, type PreviewSeries } from './HistoryPreview';
import { withServerZones } from './Previews';

const LABEL_RE = new RegExp(LABEL_PATTERN, 'u');
const ZONE_STATES: Zone['state'][] = ['normal', 'warn', 'alarm', 'emergency'];

type Patch = Record<string, unknown>;

function describe(value: unknown, units: string | null): string {
  if (value === undefined || value === null) return 'no value yet';
  if (typeof value === 'number') return `${Number(value.toPrecision(4))} ${units ?? ''}`.trim();
  if (typeof value === 'object') return 'object';
  return String(value);
}

/** Optional number input: empty clears the field. */
function numberOrUndefined(text: string): number | undefined {
  return text === '' ? undefined : Number(text);
}

/** A latitude/longitude object, as navigation.position has. */
const isPosition = (v: unknown) =>
  typeof v === 'object' && v !== null && 'latitude' in v && 'longitude' in v;

/**
 * Searchable SignalK path field. `prefer` lists matching paths first: on/off values (switches)
 * or positions (position tiles).
 */
export function PathPicker(props: {
  path: string;
  paths: PathInfo[];
  values: Map<string, unknown>;
  label?: string;
  placeholder?: string;
  prefer?: 'boolean' | 'position';
  onPick(path: string, info: PathInfo | undefined): void;
}) {
  const { path, paths, values } = props;
  const [query, setQuery] = useState('');
  const [picking, setPicking] = useState(!path);
  const info = paths.find((p) => p.path === path);
  const label = props.label ?? 'SignalK path';

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    const found = paths.filter(
      (p) => !q || p.path.toLowerCase().includes(q) || p.description?.toLowerCase().includes(q),
    );
    const preferred =
      props.prefer === 'boolean'
        ? (v: unknown) => typeof v === 'boolean'
        : props.prefer === 'position'
          ? isPosition
          : undefined;
    if (preferred) found.sort((a, b) => Number(preferred(b.value)) - Number(preferred(a.value)));
    return found.slice(0, 40);
  }, [paths, query, props.prefer]);

  const pick = (p: PathInfo | undefined, text: string) => {
    props.onPick(text, p);
    setPicking(false);
    setQuery('');
  };

  return (
    <label className="field">
      <span>{label}</span>
      {picking ? (
        <>
          <input
            autoFocus={!path}
            placeholder={props.placeholder ?? 'Search paths, e.g. speed'}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              const text = query.trim();
              if (e.key === 'Enter' && text)
                pick(
                  paths.find((p) => p.path === text),
                  text,
                );
              if (e.key === 'Escape' && path) setPicking(false);
            }}
            aria-label={props.label ? `Search ${props.label}` : 'Search SignalK paths'}
          />
          <ul className="path-list" role="listbox">
            {matches.map((p) => (
              <li key={p.path}>
                <button
                  role="option"
                  aria-selected={p.path === path}
                  onClick={(e) => {
                    e.preventDefault();
                    pick(p, p.path);
                  }}
                >
                  <span className="path">{p.path}</span>
                  <span className="now">{describe(values.get(p.path) ?? p.value, p.units)}</span>
                </button>
              </li>
            ))}
            {matches.length === 0 && (
              <li className="empty">No matching paths. Press Enter to use it anyway.</li>
            )}
          </ul>
        </>
      ) : (
        <button
          className="path-button"
          onClick={(e) => {
            e.preventDefault();
            setPicking(true);
          }}
          aria-label={`${label}: ${path || 'none'}`}
        >
          <span className="path">{path || props.placeholder || 'Pick a path'}</span>
          <span className="now">
            now {describe(values.get(path) ?? info?.value, info?.units ?? null)}
          </span>
        </button>
      )}
    </label>
  );
}

/** Path, unit, decimals, label and stale timeout of a DataItem. */
function DataItemFields(props: {
  item: DataItem;
  paths: PathInfo[];
  values: Map<string, unknown>;
  showFormat: boolean;
  prefer?: 'boolean';
  onChange(patch: Patch): void;
}) {
  const { item, paths, onChange } = props;
  const info = paths.find((p) => p.path === item.path);
  const fitting = unitsForSignalKUnits(info?.units ?? undefined);
  const unitChoices: readonly UnitId[] = fitting.length > 0 ? fitting : UNIT_IDS;
  const label = item.label ?? '';

  const pick = (path: string, p: PathInfo | undefined) => {
    if (!props.showFormat || !p) return onChange({ path });
    const quantity = quantityForSignalKUnits(p.units ?? undefined);
    const keepUnit = item.unit && unitsForSignalKUnits(p.units ?? undefined).includes(item.unit);
    onChange({ path, unit: keepUnit ? item.unit : preferredUnit(quantity) });
  };

  return (
    <>
      <PathPicker
        path={item.path}
        paths={paths}
        values={props.values}
        prefer={props.prefer}
        onPick={pick}
      />
      {props.showFormat && (
        <>
          <label className="field">
            <span>Unit</span>
            <select
              value={item.unit ?? ''}
              onChange={(e) => onChange({ unit: e.target.value || undefined })}
              aria-label="Display unit"
            >
              <option value="">as received{info?.units ? ` (${info.units})` : ''}</option>
              {unitChoices.map((u) => (
                <option key={u} value={u}>
                  {UNITS[u].label || u} ({u})
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Decimals</span>
            <input
              type="number"
              min={0}
              max={6}
              placeholder="1"
              value={item.decimals !== undefined ? String(item.decimals) : ''}
              onChange={(e) => onChange({ decimals: numberOrUndefined(e.target.value) })}
              aria-label="Decimals"
            />
          </label>
        </>
      )}
      <LabelField label={label} placeholder="e.g. SOG" onChange={onChange} />
      {props.showFormat && <StaleField staleAfter={item.staleAfter} onChange={onChange} />}
    </>
  );
}

function LabelField(props: { label: string; placeholder: string; onChange(patch: Patch): void }) {
  const { label } = props;
  return (
    <label className="field">
      <span>Label</span>
      <input
        value={label}
        placeholder={props.placeholder}
        onChange={(e) => props.onChange({ label: e.target.value || undefined })}
        aria-label="Label"
        aria-invalid={!LABEL_RE.test(label)}
      />
      {!LABEL_RE.test(label) && (
        <small className="error">Only letters A-Z, digits, punctuation and ° can be shown.</small>
      )}
    </label>
  );
}

function StaleField(props: { staleAfter: number | undefined; onChange(patch: Patch): void }) {
  return (
    <label className="field">
      <span>Stale after (s)</span>
      <input
        type="number"
        min={1}
        placeholder="15"
        value={props.staleAfter !== undefined ? String(props.staleAfter) : ''}
        onChange={(e) => props.onChange({ staleAfter: numberOrUndefined(e.target.value) })}
        aria-label="Stale after seconds"
      />
    </label>
  );
}

/** Shown in the format choices until the path has a value. */
const SAMPLE_POSITION = { latitude: 60.15, longitude: 24.95 };

/** Path, text format (each with an example from the live value), decimals, label, stale time. */
function PositionFields(props: Common & { tile: PositionTile; onChange(patch: Patch): void }) {
  const { tile, onChange } = props;
  const path = tile.path ?? POSITION_DEFAULTS.path;
  const format: PositionFormat = tile.format ?? POSITION_DEFAULTS.format;
  const live = props.values.get(path);
  const example = (f: PositionFormat) => {
    const decimals = f === format ? tile.decimals : undefined;
    return formatPosition(live, f, decimals) ?? formatPosition(SAMPLE_POSITION, f, decimals)!;
  };
  return (
    <>
      <PathPicker
        path={path}
        paths={props.paths}
        values={props.values}
        prefer="position"
        onPick={(p) => onChange({ path: p && p !== POSITION_DEFAULTS.path ? p : undefined })}
      />
      <fieldset className="settings-group" role="radiogroup" aria-label="Format">
        <legend>Format</legend>
        {POSITION_FORMATS.map((f) => {
          const ex = example(f);
          return (
            <label key={f} className="check format-choice">
              <input
                type="radio"
                name={`format-${tile.id}`}
                checked={format === f}
                onChange={() =>
                  onChange({
                    format: f === POSITION_DEFAULTS.format ? undefined : f,
                    // decimals belong to a format: the new one starts at its default
                    decimals: undefined,
                  })
                }
                aria-label={POSITION_FORMAT_NAMES[f]}
              />
              <span>
                {POSITION_FORMAT_NAMES[f]}
                <small className="format-example">
                  {ex.lat}
                  {'  '}
                  {ex.lon}
                </small>
              </span>
            </label>
          );
        })}
      </fieldset>
      <label className="field">
        <span>Decimals</span>
        <input
          type="number"
          min={0}
          max={6}
          placeholder={String(POSITION_DEFAULT_DECIMALS[format])}
          value={tile.decimals !== undefined ? String(tile.decimals) : ''}
          onChange={(e) => onChange({ decimals: numberOrUndefined(e.target.value) })}
          aria-label="Decimals"
        />
        <small className="hint">
          Of the {format === 'ddm' ? 'minutes' : format === 'dms' ? 'seconds' : 'degrees'}.
        </small>
      </label>
      <LabelField label={tile.label ?? ''} placeholder="e.g. Position" onChange={onChange} />
      <StaleField staleAfter={tile.staleAfter} onChange={onChange} />
    </>
  );
}

/**
 * Zone rows (from, to, state). With `openEnds` (value tiles) a blank bound means no limit;
 * otherwise both bounds are numbers (gauge and bar zones lie within min..max).
 */
function ZoneList(props: {
  zones: ValueZone[];
  openEnds?: boolean;
  onChange(next: ValueZone[]): void;
  newZone(): ValueZone;
}) {
  const { zones, openEnds, onChange } = props;
  const setZone = (i: number, patch: Partial<ValueZone>) =>
    onChange(
      zones.map((z, k) => {
        if (k !== i) return z;
        const next: ValueZone = { ...z, ...patch };
        // Drop a cleared bound instead of keeping `undefined` in the layout.
        if (next.from === undefined) delete next.from;
        if (next.to === undefined) delete next.to;
        return next;
      }),
    );
  const bound = (v: string) => (openEnds && v.trim() === '' ? undefined : Number(v));
  return (
    <>
      {zones.map((z, i) => (
        <div className="zone-row" key={i}>
          <input
            type="number"
            value={z.from === undefined ? '' : String(z.from)}
            placeholder={openEnds ? 'no limit' : undefined}
            onChange={(e) => setZone(i, { from: bound(e.target.value) })}
            aria-label={`Zone ${i + 1} from`}
          />
          <input
            type="number"
            value={z.to === undefined ? '' : String(z.to)}
            placeholder={openEnds ? 'no limit' : undefined}
            onChange={(e) => setZone(i, { to: bound(e.target.value) })}
            aria-label={`Zone ${i + 1} to`}
          />
          <select
            value={z.state}
            onChange={(e) => setZone(i, { state: e.target.value as Zone['state'] })}
            aria-label={`Zone ${i + 1} state`}
            className={`zone-${z.state}`}
          >
            {ZONE_STATES.map((st) => (
              <option key={st} value={st}>
                {st}
              </option>
            ))}
          </select>
          <button
            className="icon"
            onClick={() => onChange(zones.filter((_, k) => k !== i))}
            aria-label={`Remove zone ${i + 1}`}
          >
            ✕
          </button>
        </div>
      ))}
      <button className="small" onClick={() => onChange([...zones, props.newZone()])}>
        Add zone
      </button>
    </>
  );
}

/** Day colours of the value colour names, for the swatch (the display's own, ADR-0016). */
const COLOR_SWATCH: Record<ValueColor, string> = {
  blue: '#0a6cd6',
  green: '#1d8a4f',
  yellow: '#a68a00',
  orange: '#d96c00',
  red: '#d32f2f',
  purple: '#8e24aa',
};

/** How many values the layout records, against both kinds of display (historyCount()). */
export interface HistoryCount {
  count: number;
  fitsPsram: boolean;
  fitsNoPsram: boolean;
}

/** What the layout's history costs: a warning once a kind of display can't record it all. */
function HistoryCounter(props: { count: HistoryCount }) {
  const { count, fitsPsram, fitsNoPsram } = props.count;
  const what = `Recording ${count} ${count === 1 ? 'value' : 'values'} in this layout`;
  const text = !fitsPsram
    ? `${what}: too many for any display (${HISTORY.maxValuesPsram} with PSRAM, ${HISTORY.maxValuesNoPsram} on C3/C6). The rest won't record.`
    : !fitsNoPsram
      ? `${what}: fits displays with PSRAM (${HISTORY.maxValuesPsram}), too many for C3/C6 (${HISTORY.maxValuesNoPsram}).`
      : `${what}: fits every display (${HISTORY.maxValuesNoPsram} on C3/C6, ${HISTORY.maxValuesPsram} with PSRAM).`;
  return (
    <p className={fitsNoPsram ? 'hint history-count' : 'warn history-count'} role="status">
      {text}
    </p>
  );
}

/** "Preview graph" and the mock popup it opens. */
function HistoryPreviewButton(props: { series: PreviewSeries[]; theme: Layout['theme'] }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className="small" disabled={props.series.length === 0} onClick={() => setOpen(true)}>
        Preview graph
      </button>
      {open && (
        <HistoryPreview
          series={props.series}
          theme={props.theme}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

/** Whether the value tile records, so a tap opens its graph on the display (ADR-0018). */
function ValueHistoryField(props: {
  tile: ValueTile | BatteryTile | TankTile;
  value: unknown;
  theme: Layout['theme'];
  count: HistoryCount;
  serverZones: Map<string, unknown>;
  onChange(p: Patch): void;
}) {
  const { tile } = props;
  const on = historyEnabled(tile);
  return (
    <>
      <label className="check">
        <input
          type="checkbox"
          checked={on}
          onChange={(e) => props.onChange({ history: e.target.checked ? true : undefined })}
          aria-label="Tap for history"
        />
        Tap for history: record a graph of the last 10 min, 1 h or 6 h
      </label>
      <HistoryCounter count={props.count} />
      <HistoryPreviewButton
        theme={props.theme}
        series={
          on
            ? [
                {
                  key: tile.id,
                  title: tile.label || tile.path,
                  caption: tile.label || tile.path,
                  path: tile.path,
                  unit: tile.unit,
                  decimals: tile.decimals,
                  zones: withServerZones(tile, props.serverZones).zones,
                  value: props.value,
                },
              ]
            : []
        }
      />
    </>
  );
}

/** The zones the display takes from the server for this tile (ADR-0020); nothing if none. */
function ServerZones(props: { zones: ValueZone[]; unit?: string }) {
  if (props.zones.length === 0) return null;
  const bound = (v: number | undefined) => (v === undefined ? 'no limit' : String(Math.round(v * 100) / 100));
  return (
    <div className="server-zones" role="group" aria-label="Zones from the SignalK server">
      <small className="hint">From the SignalK server, these replace the zones below:</small>
      <ul>
        {props.zones.map((z, i) => (
          <li key={i}>
            {bound(z.from)} to {bound(z.to)} {props.unit ?? ''}: {z.state}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** A value tile's fixed colour and its colour-by-value zones (display units). */
function ValueColorFields(props: {
  tile: ValueTile;
  /** A black-and-white display: no colour, and zones show as a style. */
  mono: boolean;
  serverZones: unknown;
  onChange(p: Patch): void;
}) {
  const { tile, onChange } = props;
  const zones = tile.zones ?? [];
  return (
    <>
      {!props.mono && (
        <label className="field">
          <span>Colour</span>
          <span className="field-row color-field">
            <select
              value={tile.color ?? ''}
              onChange={(e) => onChange({ color: e.target.value === '' ? undefined : e.target.value })}
              aria-label="Colour"
            >
              <option value="">theme default</option>
              {VALUE_COLORS.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
            <span
              className="color-swatch"
              style={{ background: tile.color ? COLOR_SWATCH[tile.color] : 'transparent' }}
              aria-hidden
            />
          </span>
          <small className="hint">At night every colour shows in the night red.</small>
        </label>
      )}
      <fieldset className="zones">
        <legend>{props.mono ? 'Zones by value' : 'Colour by value'}</legend>
        <small className="hint">
          In {tile.unit ?? 'the value as received'}; leave a bound empty for no limit. The last
          matching row wins
          {props.mono
            ? '. This display is black and white: a zone shows as a style, not a colour.'
            : ', over the colour above.'}
        </small>
        <ServerZones zones={serverZonesToDisplay(props.serverZones, tile.unit)} unit={tile.unit} />
        <ZoneList
          zones={zones}
          openEnds
          onChange={(next) => onChange({ zones: next.length > 0 ? next : undefined })}
          newZone={() => ({ to: 0, state: 'alarm' })}
        />
      </fieldset>
    </>
  );
}

const GRAPH_WINDOW_TEXT: Record<GraphWindow, string> = {
  '10m': '10 min',
  '1h': '1 h',
  '6h': '6 h (displays with PSRAM; 1 h on C3/C6)',
};

/**
 * A graph's window, its optional fixed y axis and its zones (ADR-0021). It always records, so it
 * counts against the history limits.
 */
function GraphFields(props: {
  tile: GraphTile;
  value: unknown;
  theme: Layout['theme'];
  count: HistoryCount;
  serverZones: Map<string, unknown>;
  onChange(p: Patch): void;
}) {
  const { tile, onChange } = props;
  const fixed = tile.min !== undefined || tile.max !== undefined;
  return (
    <>
      <label className="field">
        <span>Window</span>
        <select
          value={tile.window ?? '10m'}
          onChange={(e) => onChange({ window: e.target.value === '10m' ? undefined : e.target.value })}
          aria-label="Window"
        >
          {GRAPH_WINDOWS.map((w) => (
            <option key={w} value={w}>
              {GRAPH_WINDOW_TEXT[w]}
            </option>
          ))}
        </select>
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={fixed}
          onChange={(e) =>
            onChange(e.target.checked ? { min: 0, max: 10 } : { min: undefined, max: undefined })
          }
          aria-label="Fixed range"
        />
        Fixed range (else it follows the values)
      </label>
      {fixed && (
        <div className="field-row">
          <label className="field">
            <span>Min</span>
            <input
              type="number"
              value={tile.min === undefined ? '' : String(tile.min)}
              onChange={(e) => onChange({ min: numberOrUndefined(e.target.value) })}
              aria-label="Minimum"
            />
          </label>
          <label className="field">
            <span>Max</span>
            <input
              type="number"
              value={tile.max === undefined ? '' : String(tile.max)}
              onChange={(e) => onChange({ max: numberOrUndefined(e.target.value) })}
              aria-label="Maximum"
            />
          </label>
        </div>
      )}
      <fieldset className="zones">
        <legend>Zones</legend>
        <small className="hint">
          In {tile.unit ?? 'the value as received'}; shown as bands behind the line, and they colour
          the value. Leave a bound empty for no limit.
        </small>
        <ServerZones
          zones={serverZonesToDisplay(props.serverZones.get(tile.path), tile.unit)}
          unit={tile.unit}
        />
        <ZoneList
          zones={tile.zones ?? []}
          openEnds
          onChange={(next) => onChange({ zones: next.length > 0 ? next : undefined })}
          newZone={() => ({ to: 0, state: 'alarm' })}
        />
      </fieldset>
      <p className="hint">The display records this value from the moment it starts.</p>
      <HistoryCounter count={props.count} />
      <HistoryPreviewButton
        theme={props.theme}
        series={[
          {
            key: tile.id,
            title: tile.label || tile.path,
            caption: tile.label || tile.path,
            path: tile.path,
            unit: tile.unit,
            decimals: tile.decimals,
            zones: withServerZones(tile, props.serverZones).zones,
            value: props.value,
          },
        ]}
      />
    </>
  );
}

/**
 * A scale's min/max and zones, in display units: gauges, bars, an engine's RPM and its slots.
 * `serverZones` (the path's zones from SignalK metadata, ADR-0020) are shown when given.
 */
function ScaleFields(props: {
  scale: { min: number; max: number; zones?: Zone[]; unit?: UnitId };
  serverZones?: unknown;
  onChange(p: Patch): void;
}) {
  const { scale, onChange } = props;
  const setZones = (next: Zone[]) => onChange({ zones: next.length > 0 ? next : undefined });
  return (
    <>
      <div className="field-row">
        <label className="field">
          <span>Min</span>
          <input
            type="number"
            value={String(scale.min)}
            onChange={(e) => onChange({ min: Number(e.target.value) })}
            aria-label="Minimum"
          />
        </label>
        <label className="field">
          <span>Max</span>
          <input
            type="number"
            value={String(scale.max)}
            onChange={(e) => onChange({ max: Number(e.target.value) })}
            aria-label="Maximum"
          />
        </label>
      </div>
      <fieldset className="zones">
        <legend>Zones</legend>
        {props.serverZones !== undefined && (
          <ServerZones
            zones={serverZonesToDisplay(props.serverZones, scale.unit, { min: scale.min, max: scale.max })}
            unit={scale.unit}
          />
        )}
        <ZoneList
          zones={scale.zones ?? []}
          onChange={(next) => setZones(next as Zone[])}
          newZone={() => ({ from: scale.max - (scale.max - scale.min) / 5, to: scale.max, state: 'alarm' })}
        />
      </fieldset>
    </>
  );
}

/** Min/max, zones and (bars) orientation, in display units. */
function RangeFields(props: {
  tile: GaugeTile | BarTile;
  serverZones: unknown;
  onChange(p: Patch): void;
}) {
  const { tile, onChange } = props;
  return (
    <>
      <ScaleFields scale={tile} serverZones={props.serverZones} onChange={onChange} />
      <label className="check">
        <input
          type="checkbox"
          checked={tile.centerZero === true}
          onChange={(e) =>
            onChange(
              e.target.checked
                ? {
                    centerZero: true,
                    // A centre-zero scale crosses zero; an angle needs -180..180 to go negative.
                    ...(tile.min >= 0 ? { min: -Math.abs(tile.max) } : {}),
                    ...(tile.unit === 'deg' ? { unit: 'deg180' } : {}),
                  }
                : { centerZero: undefined, sides: undefined },
            )
          }
          aria-label="Centre zero"
        />
        Centre zero: fill from zero, for values either side of it (rudder, heel, current)
      </label>
      {tile.centerZero && (
        <label className="field">
          <span>Sides</span>
          <select
            value={tile.sides ?? 'portStarboard'}
            onChange={(e) =>
              onChange({ sides: e.target.value === 'portStarboard' ? undefined : e.target.value })
            }
            aria-label="Sides"
          >
            <option value="portStarboard">Port / starboard (P and S, red and green)</option>
            <option value="plusMinus">Plus / minus (signed)</option>
          </select>
          <small className="hint">
            The scale is drawn symmetric around zero, out to the larger of min and max.
          </small>
        </label>
      )}
      {tile.type === 'bar' && (
        <label className="field">
          <span>Orientation</span>
          <select
            value={tile.orientation ?? 'horizontal'}
            onChange={(e) => onChange({ orientation: e.target.value })}
            aria-label="Orientation"
          >
            <option value="horizontal">horizontal</option>
            <option value="vertical">vertical</option>
          </select>
        </label>
      )}
    </>
  );
}

export function Drawer(props: { title: string; label: string; onClose(): void; children: ReactNode }) {
  return (
    <aside className="drawer" aria-label={props.label}>
      <header className="drawer-head">
        <strong>{props.title}</strong>
        <button className="icon" onClick={props.onClose} aria-label="Close settings">
          ✕
        </button>
      </header>
      {props.children}
    </aside>
  );
}

interface Common {
  paths: PathInfo[];
  values: Map<string, unknown>;
  onClose(): void;
}

export const SLOT_TITLES: Record<SlotName | EngineSlotName, string> = {
  left: 'Left gauge',
  right: 'Right gauge',
  bottom: 'Bottom gauge',
  center1: 'Centre, top',
  center2: 'Centre, middle',
  center3: 'Centre, bottom',
  topLeft: 'Top left corner',
  topRight: 'Top right corner',
  bottomLeft: 'Bottom left corner',
  bottomRight: 'Bottom right corner',
};

const ROSE_PATHS: { key: 'apparentAngle' | 'trueDirection' | 'heading'; label: string }[] = [
  { key: 'apparentAngle', label: 'Apparent wind angle' },
  { key: 'trueDirection', label: 'True wind direction' },
  { key: 'heading', label: 'Heading' },
];

type RosePerformancePath = 'beatAngle' | 'gybeAngle' | 'waypointBearing' | 'targetAngle';

/** The rose's performance graphics (ADR-0029), each with the paths it reads. */
const ROSE_PERFORMANCE: {
  key: 'showLaylines' | 'showWaypoint' | 'showTarget';
  name: string;
  shape: string;
  paths: { key: RosePerformancePath; label: string }[];
}[] = [
  {
    key: 'showLaylines',
    name: 'Laylines',
    shape: 'green and red lines',
    paths: [
      { key: 'beatAngle', label: 'Beat angle' },
      { key: 'gybeAngle', label: 'Gybe angle' },
    ],
  },
  {
    key: 'showWaypoint',
    name: 'Waypoint',
    shape: 'W marker',
    paths: [{ key: 'waypointBearing', label: 'Bearing to the waypoint' }],
  },
  {
    key: 'showTarget',
    name: 'Target angle',
    shape: 'bar on the ring',
    paths: [{ key: 'targetAngle', label: 'Target true wind angle' }],
  },
];

/** A "record history" checkbox for one wind rose value. */
function RoseHistoryCheck(props: {
  tile: WindRoseTile;
  name: RoseHistoryKey;
  title: string;
  /** Visible text; the slot sections say what the checkbox does instead. */
  text?: string;
  onHistory(name: RoseHistoryKey, on: boolean): void;
}) {
  return (
    <label className="check">
      <input
        type="checkbox"
        checked={(props.tile.history ?? []).includes(props.name)}
        onChange={(e) => props.onHistory(props.name, e.target.checked)}
        aria-label={`History of ${props.title}`}
      />
      {props.text ?? 'Record history (tap the rose for a graph)'}
    </label>
  );
}

/** Wind rose tile: its slots, source paths, true-wind pointer, and which values record. */
function RoseFields(
  props: Common & {
    tile: WindRoseTile;
    openSlot: SlotName | undefined;
    theme: Layout['theme'];
    count: HistoryCount;
    onConfig(patch: Patch): void;
    onSlot(slot: SlotName, patch: Patch | null): void;
    onHistory(name: RoseHistoryKey, on: boolean): void;
  },
) {
  const { tile } = props;
  const config = tile.config ?? {};
  const showTrue = config.showTrueWind ?? WIND_ROSE_DEFAULTS.showTrueWind;
  const recorded: PreviewSeries[] = roseHistorySeries(tile).map((s) => {
    const item = s.name ? tile.slots[s.name as SlotName] : undefined;
    return {
      key: s.key,
      title: s.title,
      caption: s.title,
      path: s.path,
      unit: s.unit,
      decimals: item ? item.decimals : 0,
      value: props.values.get(s.path),
    };
  });
  return (
    <>
      {WIND_ROSE_SLOTS.map((slot) => {
        const item = tile.slots[slot];
        return (
          <details
            key={slot}
            className="slot-section"
            open={slot === props.openSlot}
            data-testid={`slot-section-${slot}`}
          >
            <summary>
              {SLOT_TITLES[slot]}
              <span className="now">{item ? item.label || item.path || 'no path yet' : 'empty'}</span>
            </summary>
            <DataItemFields
              item={item ?? { path: '' }}
              paths={props.paths}
              values={props.values}
              showFormat
              onChange={(patch) => props.onSlot(slot, patch)}
            />
            {item && (
              <RoseHistoryCheck
                tile={tile}
                name={slot}
                title={SLOT_TITLES[slot]}
                onHistory={props.onHistory}
              />
            )}
            {item && (
              <button className="small" onClick={() => props.onSlot(slot, null)}>
                Empty this slot
              </button>
            )}
          </details>
        );
      })}
      <details className="slot-section">
        <summary>Wind and heading sources</summary>
        {ROSE_PATHS.map(({ key, label }) => (
          <div key={key}>
            <PathPicker
              path={config[key] ?? ''}
              paths={props.paths}
              values={props.values}
              label={label}
              placeholder={`default: ${WIND_ROSE_DEFAULTS[key]}`}
              onPick={(path) => props.onConfig({ [key]: path || undefined })}
            />
            {config[key] && (
              <button className="link" onClick={() => props.onConfig({ [key]: undefined })}>
                use the default ({WIND_ROSE_DEFAULTS[key]})
              </button>
            )}
          </div>
        ))}
      </details>
      <label className="check">
        <input
          type="checkbox"
          checked={showTrue}
          onChange={(e) => props.onConfig({ showTrueWind: e.target.checked })}
        />
        Show the true wind pointer
      </label>
      <fieldset className="modes" data-testid="rose-performance">
        <legend>Performance</legend>
        {ROSE_PERFORMANCE.map(({ key, name, shape }) => (
          <div key={key}>
            <label className="check">
              <input
                type="checkbox"
                checked={config[key] ?? WIND_ROSE_DEFAULTS[key]}
                onChange={(e) => props.onConfig({ [key]: e.target.checked || undefined })}
                aria-label={name}
              />
              {name} ({shape})
            </label>
            {config[key] && key === 'showLaylines' && (
              <>
                <label className="field">
                  <span>Beat angle when SignalK has none (degrees)</span>
                  <input
                    type="number"
                    min={WIND_ROSE_TACK.beat.min}
                    max={WIND_ROSE_TACK.beat.max}
                    placeholder={String(WIND_ROSE_DEFAULTS.fixedBeat)}
                    value={config.fixedBeat !== undefined ? String(config.fixedBeat) : ''}
                    onChange={(e) => props.onConfig({ fixedBeat: numberOrUndefined(e.target.value) })}
                    aria-label="Fixed beat angle"
                  />
                </label>
                <label className="field">
                  <span>Gybe angle when SignalK has none (degrees)</span>
                  <input
                    type="number"
                    min={WIND_ROSE_TACK.gybe.min}
                    max={WIND_ROSE_TACK.gybe.max}
                    placeholder={String(WIND_ROSE_DEFAULTS.fixedGybe)}
                    value={config.fixedGybe !== undefined ? String(config.fixedGybe) : ''}
                    onChange={(e) => props.onConfig({ fixedGybe: numberOrUndefined(e.target.value) })}
                    aria-label="Fixed gybe angle"
                  />
                </label>
              </>
            )}
          </div>
        ))}
        <small className="hint">
          Laylines show the heading on each tack: the beat angle upwind, the gybe angle downwind.
          The angles come from a polar plugin (performance.beatAngle) when one runs. Each graphic
          shows only while its values are fresh.
        </small>
      </fieldset>
      {ROSE_PERFORMANCE.some(({ key }) => config[key]) && (
        <details className="slot-section" data-testid="rose-performance-sources">
          <summary>Performance sources</summary>
          {ROSE_PERFORMANCE.filter(({ key }) => config[key])
            .flatMap(({ paths }) => paths)
            .map((p) => (
              <div key={p.key}>
                <PathPicker
                  path={config[p.key] ?? ''}
                  paths={props.paths}
                  values={props.values}
                  label={p.label}
                  placeholder={`default: ${WIND_ROSE_DEFAULTS[p.key]}`}
                  onPick={(path) => props.onConfig({ [p.key]: path || undefined })}
                />
                {config[p.key] && (
                  <button className="link" onClick={() => props.onConfig({ [p.key]: undefined })}>
                    use the default ({WIND_ROSE_DEFAULTS[p.key]})
                  </button>
                )}
              </div>
            ))}
        </details>
      )}
      {config.showWaypoint &&
        (() => {
          const h = north(config.heading ?? WIND_ROSE_DEFAULTS.heading);
          const b = north(config.waypointBearing ?? WIND_ROSE_DEFAULTS.waypointBearing);
          return h !== undefined && b !== undefined && h !== b ? (
            <p className="warn rose-north">
              The heading is {h}; the waypoint bearing isn't, so the W marker will be off by the
              magnetic variation.
            </p>
          ) : null;
        })()}
      <details className="slot-section" data-testid="rose-history">
        <summary>
          History
          <span className="now">
            {recorded.length === 0 ? 'none' : recorded.map((s) => s.title).join(', ')}
          </span>
        </summary>
        {ROSE_PATHS.map(({ key, label }) => (
          <RoseHistoryCheck
            key={key}
            tile={tile}
            name={key}
            title={label}
            text={label}
            onHistory={props.onHistory}
          />
        ))}
        <p className="hint">
          Tap the rose on the display for their graphs. The slots record from their own sections.
        </p>
      </details>
      <HistoryCounter count={props.count} />
      <HistoryPreviewButton series={recorded} theme={props.theme} />
    </>
  );
}

const AUTOPILOT_PATHS: { key: 'statePath' | 'targetPath' | 'adjustPath' | 'headingPath'; label: string }[] = [
  { key: 'statePath', label: 'State (auto, wind, route, standby)' },
  { key: 'targetPath', label: 'Target course' },
  { key: 'adjustPath', label: 'Course adjustment (PUT, degrees)' },
  { key: 'headingPath', label: 'Heading' },
];
const MODE_TITLES: Record<AutopilotMode, string> = { auto: 'AUTO', wind: 'WIND', route: 'TRACK' };

/** Autopilot tile: which modes it offers, its caption, and the SignalK paths it uses. */
function AutopilotFields(
  props: Common & { tile: AutopilotTile; onChange(patch: Patch): void; onConfig(patch: Patch): void },
) {
  const { tile } = props;
  const modes = tile.modes ?? AUTOPILOT_DEFAULTS.modes;
  const config = tile.config ?? {};
  const label = tile.label ?? '';
  const toggle = (m: AutopilotMode, on: boolean) => {
    // Keep the canonical order; the default (all three) is stored as "no modes field".
    const next = (['auto', 'wind', 'route'] as AutopilotMode[]).filter((x) => (x === m ? on : modes.includes(x)));
    props.onChange({ modes: next.length === 3 ? undefined : next });
  };
  return (
    <>
      <fieldset className="modes">
        <legend>Modes it can engage</legend>
        {(['auto', 'wind', 'route'] as AutopilotMode[]).map((m) => (
          <label key={m} className="check">
            <input type="checkbox" checked={modes.includes(m)} onChange={(e) => toggle(m, e.target.checked)} />
            {MODE_TITLES[m]}
          </label>
        ))}
        <small className="hint">STANDBY is always there. Engaging needs a second, confirming tap on the display.</small>
      </fieldset>
      <label className="field">
        <span>Label</span>
        <input
          value={label}
          placeholder="e.g. Pilot"
          onChange={(e) => props.onChange({ label: e.target.value || undefined })}
          aria-label="Label"
          aria-invalid={!LABEL_RE.test(label)}
        />
        {!LABEL_RE.test(label) && (
          <small className="error">Only letters A-Z, digits, punctuation and ° can be shown.</small>
        )}
      </label>
      <details className="slot-section">
        <summary>Autopilot paths</summary>
        {AUTOPILOT_PATHS.map(({ key, label: title }) => (
          <div key={key}>
            <PathPicker
              path={config[key] ?? ''}
              paths={props.paths}
              values={props.values}
              label={title}
              placeholder={`default: ${AUTOPILOT_DEFAULTS[key]}`}
              onPick={(path) => props.onConfig({ [key]: path || undefined })}
            />
            {config[key] && (
              <button className="link" onClick={() => props.onConfig({ [key]: undefined })}>
                use the default ({AUTOPILOT_DEFAULTS[key]})
              </button>
            )}
          </div>
        ))}
      </details>
    </>
  );
}

const CLOCK_SHOWS: { key: ClockShow; name: string }[] = [
  { key: 'time', name: 'Time' },
  { key: 'date', name: 'Date' },
  { key: 'both', name: 'Time and date' },
];

/** The examples' instant: Wednesday 4 November 2026, 14:05:09. */
const CLOCK_EXAMPLE = Date.UTC(2026, 10, 4, 14, 5, 9) / 1000;

/** A clock's caption, what it shows and how it writes it (ADR-0024). */
/**
 * Alarms panel settings (ADR-0038): its title, which notifications it lists (a branch such as
 * notifications.electrical, picked from the server's or typed) and whether acknowledged ones stay.
 */
function AlarmsFields(props: Common & { tile: AlarmsTile; sizeHint?: string; onChange(patch: Patch): void }) {
  const { tile, onChange } = props;
  // The notification branches the server has, for the prefix's suggestions.
  const branches = [
    ...new Set(
      props.paths
        .map((p) => p.path)
        .filter((p) => p.startsWith('notifications.'))
        .flatMap((p) => {
          const parts = p.split('.');
          return parts.slice(2).map((_, i) => parts.slice(0, i + 2).join('.'));
        }),
    ),
  ].sort();
  return (
    <>
      {props.sizeHint && <p className="hint size-hint">{props.sizeHint}</p>}
      <LabelField label={tile.label ?? ''} placeholder={ALARMS_DEFAULTS.label} onChange={onChange} />
      <label className="field">
        <span>Only notifications under</span>
        <input
          value={tile.prefix ?? ''}
          placeholder={`${ALARMS_DEFAULTS.prefix} (all)`}
          list={`alarm-branches-${tile.id}`}
          onChange={(e) => onChange({ prefix: e.target.value.trim() || undefined })}
          aria-label="Only notifications under"
        />
        <datalist id={`alarm-branches-${tile.id}`}>
          {branches.map((b) => (
            <option key={b} value={b} />
          ))}
        </datalist>
        <small className="hint">e.g. notifications.electrical for an engine-room panel</small>
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={tile.showAcknowledged ?? ALARMS_DEFAULTS.showAcknowledged}
          onChange={(e) => onChange({ showAcknowledged: e.target.checked ? undefined : false })}
          aria-label="Show acknowledged"
        />
        Show acknowledged alarms (dimmed) until they clear
      </label>
      <p className="hint">
        The alarm banner above the page stays; this tile lists every active alarm at once, each with its own ACK.
      </p>
    </>
  );
}

const FORECAST_SHOWS: { key: ForecastShow; name: string }[] = [
  { key: 'wind', name: 'Wind' },
  { key: 'rain', name: 'Rain' },
  { key: 'none', name: 'Nothing' },
];
const FORECAST_WIND_UNITS = ['kn', 'mps', 'kmh', 'mph'] as const;

/** Forecast tiles (ADR-0055): days, units and the line under the temperatures; no paths. */
function ForecastFields(
  props: Common & { tile: ForecastTile; sizeHint?: string; onChange(patch: Patch): void },
) {
  const { tile, onChange } = props;
  const { real } = useServerForecast();
  const show = tile.show ?? FORECAST_DEFAULTS.show;
  const days = tile.days ?? FORECAST_DEFAULTS.days;
  const temperature = tile.temperatureUnit ?? FORECAST_DEFAULTS.temperatureUnit;
  const wind = tile.windUnit ?? FORECAST_DEFAULTS.windUnit;
  return (
    <>
      {props.sizeHint && <p className="hint size-hint">{props.sizeHint}</p>}
      {!real && (
        <p className="hint" data-testid="forecast-example">
          The server has no forecast, so the preview shows an example. Forecast tiles need a weather
          provider for SignalK's Weather API, such as the signalk-virtual-weather-sensors plugin, and
          the vessel's position.
        </p>
      )}
      <LabelField label={tile.label ?? ''} placeholder={FORECAST_DEFAULTS.label} onChange={onChange} />
      <label className="field">
        <span>Days</span>
        <select
          value={days}
          onChange={(e) => {
            const n = Number(e.target.value);
            onChange({ days: n === FORECAST_DEFAULTS.days ? undefined : n });
          }}
          aria-label="Days"
        >
          {Array.from({ length: FORECAST_MAX_DAYS }, (_, i) => i + 1).map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
        <small className="hint">Today first. Days that don't fit the tile are left out.</small>
      </label>
      <label className="field">
        <span>Temperature</span>
        <select
          value={temperature}
          onChange={(e) =>
            onChange({
              temperatureUnit:
                e.target.value === FORECAST_DEFAULTS.temperatureUnit ? undefined : e.target.value,
            })
          }
          aria-label="Temperature unit"
        >
          <option value="degC">{UNITS.degC.label}</option>
          <option value="degF">{UNITS.degF.label}</option>
        </select>
      </label>
      <fieldset className="settings-group" role="radiogroup" aria-label="Under the temperatures">
        <legend>Under the temperatures</legend>
        {FORECAST_SHOWS.map(({ key, name }) => (
          <label key={key} className="check">
            <input
              type="radio"
              name={`forecast-show-${tile.id}`}
              checked={show === key}
              onChange={() => onChange({ show: key === FORECAST_DEFAULTS.show ? undefined : key })}
              aria-label={name}
            />
            {name}
          </label>
        ))}
      </fieldset>
      {show === 'wind' && (
        <label className="field">
          <span>Wind</span>
          <select
            value={wind}
            onChange={(e) =>
              onChange({
                windUnit: e.target.value === FORECAST_DEFAULTS.windUnit ? undefined : e.target.value,
              })
            }
            aria-label="Wind unit"
          >
            {FORECAST_WIND_UNITS.map((u) => (
              <option key={u} value={u}>
                {UNITS[u].label}
              </option>
            ))}
          </select>
        </label>
      )}
    </>
  );
}

/** Tide tiles (ADR-0057): label, height unit and 12-hour times; no paths. */
/** Performance (ADR-0062): label, speed unit, zones of the polar % and its paths. */
const PERFORMANCE_PATHS: { key: keyof typeof PERFORMANCE_DEFAULTS; label: string }[] = [
  { key: 'ratio', label: 'Polar speed ratio' },
  { key: 'polarSpeed', label: 'Polar speed (when there is no ratio)' },
  { key: 'speed', label: 'Speed through water' },
  { key: 'targetSpeed', label: 'Target speed' },
  { key: 'vmg', label: 'VMG' },
  { key: 'targetVmg', label: 'Target VMG' },
  { key: 'trueWindAngle', label: 'True wind angle' },
  { key: 'targetAngle', label: 'Target true wind angle' },
];
const TACK_PATHS: { key: Exclude<keyof typeof TACK_DEFAULTS, 'fixedBeat' | 'fixedGybe'>; label: string }[] = [
  { key: 'heading', label: 'Heading (true)' },
  { key: 'trueDirection', label: 'True wind direction' },
  { key: 'beatAngle', label: 'Beat angle' },
  { key: 'gybeAngle', label: 'Gybe angle' },
  { key: 'waypointBearing', label: 'Bearing to the waypoint (true)' },
  { key: 'waypointDistance', label: 'Distance to the waypoint' },
  { key: 'speedOverGround', label: 'Speed over ground' },
];

/** Config paths with their defaults, each with a "use the default" link once changed. */
function SailingPathFields<K extends string>(
  props: Common & {
    title: string;
    testId: string;
    list: { key: K; label: string }[];
    config: Partial<Record<K, string>>;
    defaults: Record<K, string>;
    onConfig(patch: Patch): void;
  },
) {
  return (
    <details className="slot-section" data-testid={props.testId}>
      <summary>{props.title}</summary>
      {props.list.map(({ key, label }) => (
        <div key={key}>
          <PathPicker
            path={props.config[key] ?? ''}
            paths={props.paths}
            values={props.values}
            label={label}
            placeholder={`default: ${props.defaults[key]}`}
            onPick={(path) => props.onConfig({ [key]: path || undefined })}
          />
          {props.config[key] && (
            <button className="link" onClick={() => props.onConfig({ [key]: undefined })}>
              use the default ({props.defaults[key]})
            </button>
          )}
        </div>
      ))}
    </details>
  );
}

function SpeedUnitField(props: { unit?: string; onChange(patch: Patch): void }) {
  return (
    <label className="field">
      <span>Speed</span>
      <select
        value={props.unit ?? 'kn'}
        onChange={(e) =>
          props.onChange({ speedUnit: e.target.value === 'kn' ? undefined : e.target.value })
        }
        aria-label="Speed unit"
      >
        {SAILING_SPEED_UNITS.map((u) => (
          <option key={u} value={u}>
            {UNITS[u].label}
          </option>
        ))}
      </select>
    </label>
  );
}

function PerformanceFields(
  props: Common & {
    tile: PerformanceTile;
    onChange(patch: Patch): void;
    onConfig(patch: Patch): void;
  },
) {
  const { tile, onChange } = props;
  return (
    <>
      <p className="hint">
        The boat speed as a % of the polar, with the targets and which way to steer. The values come
        from a polar plugin such as signalk-polar-performance-plugin; without one the tile shows the
        speed, the true wind angle and a VMG from them.
      </p>
      <LabelField label={tile.label ?? ''} placeholder="Polar" onChange={onChange} />
      <SpeedUnitField unit={tile.speedUnit} onChange={onChange} />
      <fieldset className="zones">
        <legend>Zones</legend>
        <small className="hint">
          Of the polar %. Without zones: alarm under {PERFORMANCE_ZONES[0].to} %, warn under{' '}
          {PERFORMANCE_ZONES[1].to} %.
        </small>
        <ZoneList
          zones={tile.zones ?? []}
          openEnds
          onChange={(next) => onChange({ zones: next.length > 0 ? next : undefined })}
          newZone={() => ({ to: 85, state: 'alarm' })}
        />
      </fieldset>
      <SailingPathFields
        {...props}
        title="Sources"
        testId="performance-sources"
        list={PERFORMANCE_PATHS}
        config={tile.config ?? {}}
        defaults={PERFORMANCE_DEFAULTS}
      />
    </>
  );
}

function TackFields(
  props: Common & { tile: TackTile; onChange(patch: Patch): void; onConfig(patch: Patch): void },
) {
  const { tile, onChange } = props;
  const config = tile.config ?? {};
  return (
    <>
      <p className="hint">
        The heading after a tack (upwind) or gybe (downwind), from the true wind and the beat or gybe
        angle, as the wind rose's laylines. With an active waypoint: how far to the layline, and
        "Tack now" once you reach it.
      </p>
      <SpeedUnitField unit={tile.speedUnit} onChange={onChange} />
      <label className="field">
        <span>Distance</span>
        <select
          value={tile.distanceUnit ?? 'nmi'}
          onChange={(e) =>
            onChange({ distanceUnit: e.target.value === 'nmi' ? undefined : e.target.value })
          }
          aria-label="Distance unit"
        >
          {SAILING_DISTANCE_UNITS.map((u) => (
            <option key={u} value={u}>
              {UNITS[u].label}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span>Beat angle when SignalK has none (degrees)</span>
        <input
          type="number"
          min={WIND_ROSE_TACK.beat.min}
          max={WIND_ROSE_TACK.beat.max}
          placeholder={String(TACK_DEFAULTS.fixedBeat)}
          value={config.fixedBeat !== undefined ? String(config.fixedBeat) : ''}
          onChange={(e) => props.onConfig({ fixedBeat: numberOrUndefined(e.target.value) })}
          aria-label="Fixed beat angle"
        />
      </label>
      <label className="field">
        <span>Gybe angle when SignalK has none (degrees)</span>
        <input
          type="number"
          min={WIND_ROSE_TACK.gybe.min}
          max={WIND_ROSE_TACK.gybe.max}
          placeholder={String(TACK_DEFAULTS.fixedGybe)}
          value={config.fixedGybe !== undefined ? String(config.fixedGybe) : ''}
          onChange={(e) => props.onConfig({ fixedGybe: numberOrUndefined(e.target.value) })}
          aria-label="Fixed gybe angle"
        />
      </label>
      <SailingPathFields
        {...props}
        title="Sources"
        testId="tack-sources"
        list={TACK_PATHS}
        config={config}
        defaults={TACK_DEFAULTS}
      />
    </>
  );
}

function RaceFields(
  props: Common & {
    tile: RaceTimerTile;
    onChange(patch: Patch): void;
    onConfig(patch: Patch): void;
  },
) {
  const { tile, onChange } = props;
  return (
    <>
      <p className="hint">
        For the{' '}
        <a href="https://github.com/gregw/signalk-racer" target="_blank" rel="noreferrer">
          signalk-racer
        </a>{' '}
        plugin, which keeps the start timer and the line: Start, Sync, -1 / +1 min and Reset drive
        its countdown, and the race time counts up after the gun. Sail to each end of the start line
        and press <em>Boat end</em> or <em>Pin end</em> on the display: signalk-racer sets that end
        at the bow, and the display shows its distance and time to the line, time to burn and line
        bias. The countdown&apos;s length is a signalk-racer setting.
      </p>
      <label className="field">
        <span>Distance</span>
        <select
          value={tile.distanceUnit ?? 'm'}
          onChange={(e) =>
            onChange({ distanceUnit: e.target.value === 'm' ? undefined : e.target.value })
          }
          aria-label="Distance unit"
        >
          {RACE_DISTANCE_UNITS.map((u) => (
            <option key={u} value={u}>
              {UNITS[u].label}
            </option>
          ))}
        </select>
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={tile.sound ?? true}
          onChange={(e) => onChange({ sound: e.target.checked ? undefined : false })}
          aria-label="Beep the countdown"
        />
        Beep the countdown (displays with a speaker)
      </label>
    </>
  );
}

function TideFields(
  props: Common & { tile: TideTile; sizeHint?: string; onChange(patch: Patch): void },
) {
  const { tile, onChange } = props;
  const { tide, real } = useServerTide();
  const unit = tile.unit ?? TIDE_DEFAULTS.unit;
  return (
    <>
      {props.sizeHint && <p className="hint size-hint">{props.sizeHint}</p>}
      {real ? (
        <p className="hint" data-testid="tide-station">
          {`Station: ${tide.station ?? 'unnamed'}${tide.datum ? `, heights above ${tide.datum}` : ''}.`}
        </p>
      ) : (
        <p className="hint" data-testid="tide-example">
          The server has no tide, so the preview shows an example. Tide tiles need the signalk-tides
          plugin, the vessel's position and a tide station within 100 km of it.
        </p>
      )}
      <LabelField label={tile.label ?? ''} placeholder={TIDE_DEFAULTS.label} onChange={onChange} />
      <label className="field">
        <span>Height</span>
        <select
          value={unit}
          onChange={(e) =>
            onChange({ unit: e.target.value === TIDE_DEFAULTS.unit ? undefined : e.target.value })
          }
          aria-label="Height unit"
        >
          <option value="m">m</option>
          <option value="ft">ft</option>
        </select>
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={tile.hour12 ?? false}
          onChange={(e) => onChange({ hour12: e.target.checked || undefined })}
          aria-label="12-hour times"
        />
        12-hour times (AM/PM)
      </label>
      <SeabedFields {...props} />
    </>
  );
}

/** Metres in the tile's unit and back, for the shallow limit. */
const FEET_PER_METRE = 3.280839895013123;

/** The keel on the curve (ADR-0058): its depth and speed paths and the shallow limit. */
function SeabedFields(
  props: Common & { tile: TideTile; onChange(patch: Patch): void },
) {
  const { tile, onChange } = props;
  const unit = tile.unit ?? TIDE_DEFAULTS.unit;
  const per = unit === 'ft' ? FEET_PER_METRE : 1;
  const shallow = tile.shallow ?? TIDE_KEEL.shallow;
  return (
    <details className="slot-section" data-testid="tide-seabed" open={!!tile.depth}>
      <summary>
        Seabed
        <span className="now">{tile.depth ? 'in shallow water' : 'not shown'}</span>
      </summary>
      <label className="check">
        <input
          type="checkbox"
          checked={!!tile.depth}
          onChange={(e) =>
            onChange(
              e.target.checked
                ? { depth: TIDE_KEEL.depthPath, speed: TIDE_KEEL.speedPath }
                : { depth: undefined, speed: undefined, shallow: undefined },
            )
          }
          aria-label="Show the seabed"
        />
        Show the keel and the seabed on the curve in shallow water
      </label>
      {tile.depth && (
        <>
          <PathPicker
            path={tile.depth}
            paths={props.paths}
            values={props.values}
            label="Depth under the keel path"
            placeholder={TIDE_KEEL.depthPath}
            onPick={(path) => onChange({ depth: path || TIDE_KEEL.depthPath })}
          />
          <PathPicker
            path={tile.speed ?? ''}
            paths={props.paths}
            values={props.values}
            label="Speed over ground path"
            placeholder={TIDE_KEEL.speedPath}
            onPick={(path) => onChange({ speed: path || undefined })}
          />
          {tile.speed && (
            <button className="small" onClick={() => onChange({ speed: undefined })}>
              Don't check the speed
            </button>
          )}
          <label className="field">
            <span>Shallow below ({unit})</span>
            <input
              type="number"
              min={0.1}
              step={0.1}
              value={Number((shallow * per).toFixed(1))}
              onChange={(e) => {
                const v = Number(e.target.value) / per;
                if (!(v > 0 && v <= 100)) return;
                const m = Math.round(v * 100) / 100;
                onChange({ shallow: m === TIDE_KEEL.shallow ? undefined : m });
              }}
              aria-label="Shallow below"
            />
          </label>
          <small className="hint">
            The keel's line and the seabed under it show when the least water under the keel in the
            next {TIDE_WINDOW.aheadHours} h would be under this, while the boat is still (
            {tile.speed ? 'under 1 kn' : 'the speed is not checked'}). The tide is predicted and the
            weather can change it by tens of centimetres: a guide, not a guarantee.
          </small>
        </>
      )}
    </details>
  );
}

function ClockFields(props: Common & { tile: ClockTile; onChange(patch: Patch): void }) {
  const { tile, onChange } = props;
  const show = tile.show ?? CLOCK_DEFAULTS.show;
  const format = tile.dateFormat ?? CLOCK_DEFAULTS.dateFormat;
  const time = clockTime(CLOCK_EXAMPLE, tile.hour12 ?? false, tile.seconds ?? false);
  return (
    <>
      <LabelField label={tile.label ?? ''} placeholder="e.g. Local time" onChange={onChange} />
      <fieldset className="settings-group" role="radiogroup" aria-label="Shows">
        <legend>Shows</legend>
        {CLOCK_SHOWS.map(({ key, name }) => (
          <label key={key} className="check">
            <input
              type="radio"
              name={`clock-show-${tile.id}`}
              checked={show === key}
              onChange={() => onChange({ show: key === CLOCK_DEFAULTS.show ? undefined : key })}
              aria-label={name}
            />
            {name}
          </label>
        ))}
      </fieldset>
      {show !== 'date' && (
        <fieldset className="settings-group" aria-label="Time">
          <legend>
            Time <small className="format-example">{`${time.text} ${time.suffix}`.trim()}</small>
          </legend>
          <label className="check">
            <input
              type="checkbox"
              checked={tile.hour12 ?? false}
              onChange={(e) => onChange({ hour12: e.target.checked || undefined })}
              aria-label="12-hour clock"
            />
            12-hour clock (AM/PM)
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={tile.seconds ?? false}
              onChange={(e) => onChange({ seconds: e.target.checked || undefined })}
              aria-label="Seconds"
            />
            Seconds
          </label>
        </fieldset>
      )}
      {show !== 'time' && (
        <fieldset className="settings-group" role="radiogroup" aria-label="Date format">
          <legend>Date format</legend>
          {CLOCK_DATE_FORMATS.map((f: ClockDateFormat) => (
            <label key={f} className="check">
              <input
                type="radio"
                name={`clock-date-${tile.id}`}
                checked={format === f}
                onChange={() => onChange({ dateFormat: f === CLOCK_DEFAULTS.dateFormat ? undefined : f })}
                aria-label={clockDate(CLOCK_EXAMPLE, f)}
              />
              {clockDate(CLOCK_EXAMPLE, f)}
            </label>
          ))}
        </fieldset>
      )}
      <label className="check">
        <input
          type="checkbox"
          checked={tile.utc ?? false}
          onChange={(e) => onChange({ utc: e.target.checked || undefined })}
          aria-label="UTC"
        />
        UTC instead of the layout's time zone
      </label>
      <p className="hint">
        The display sets its clock from SignalK (navigation.datetime, from a GPS) or, if its firmware has one,
        from NTP or HomeAssistant, and keeps time offline. The time zone is in Display settings.
      </p>
    </>
  );
}

const TAPE_MARKERS: {
  key: HeadingTapeMarker;
  name: string;
  shape: string;
  path: 'cogPath' | 'bearingPath' | 'targetPath';
}[] = [
  { key: 'cog', name: 'Course over ground', shape: 'triangle, C', path: 'cogPath' },
  { key: 'bearing', name: 'Bearing to the next waypoint', shape: 'diamond, W', path: 'bearingPath' },
  { key: 'target', name: 'Autopilot target', shape: 'notch, A', path: 'targetPath' },
];

/** True or magnetic, from a path's name; undefined when it doesn't say. */
const north = (path: string) => (/Magnetic/.test(path) ? 'magnetic' : /True/.test(path) ? 'true' : undefined);

/** A heading tape's caption, heading path, span and markers (ADR-0022). */
function HeadingTapeFields(
  props: Common & { tile: HeadingTapeTile; onChange(patch: Patch): void; onConfig(patch: Patch): void },
) {
  const { tile } = props;
  const t = headingTapeSettings(tile);
  const config = tile.config ?? {};
  const toggle = (m: HeadingTapeMarker, on: boolean) => {
    // Keep the canonical order; all three (the default) is stored as "no markers field".
    const next = HEADING_TAPE_MARKERS.filter((x) => (x === m ? on : t.markers.includes(x)));
    props.onChange({ markers: next.length === HEADING_TAPE_MARKERS.length ? undefined : next });
  };
  const headingNorth = north(t.headingPath);
  const mixed = t.markers.filter((m) => {
    const n = north(t.paths[m]);
    return n !== undefined && headingNorth !== undefined && n !== headingNorth;
  });
  return (
    <>
      <LabelField label={tile.label ?? ''} placeholder="e.g. Heading" onChange={props.onChange} />
      <PathPicker
        path={config.headingPath ?? ''}
        paths={props.paths}
        values={props.values}
        label="Heading"
        placeholder={`default: ${HEADING_TAPE_DEFAULTS.headingPath}`}
        onPick={(path) => props.onConfig({ headingPath: path || undefined })}
      />
      <label className="field">
        <span>Span (degrees across the tape)</span>
        <input
          type="number"
          min={30}
          max={180}
          step={10}
          placeholder={String(HEADING_TAPE_DEFAULTS.span)}
          value={tile.span !== undefined ? String(tile.span) : ''}
          onChange={(e) => props.onChange({ span: numberOrUndefined(e.target.value) })}
          aria-label="Span"
        />
      </label>
      <fieldset className="modes">
        <legend>Markers</legend>
        {TAPE_MARKERS.map(({ key, name, shape, path }) => (
          <div key={key}>
            <label className="check">
              <input
                type="checkbox"
                checked={t.markers.includes(key)}
                onChange={(e) => toggle(key, e.target.checked)}
                aria-label={name}
              />
              {name} ({shape})
            </label>
            {t.markers.includes(key) && (
              <PathPicker
                path={config[path] ?? ''}
                paths={props.paths}
                values={props.values}
                label={`${name} path`}
                placeholder={`default: ${HEADING_TAPE_DEFAULTS[path]}`}
                onPick={(p) => props.onConfig({ [path]: p || undefined })}
              />
            )}
          </div>
        ))}
        <small className="hint">A marker shows only while its value is fresh, and as an arrow at the edge when it's off the tape.</small>
      </fieldset>
      {mixed.length > 0 && (
        <p className="warn tape-north">
          The heading is {headingNorth}; the{' '}
          {mixed.map((m) => TAPE_MARKERS.find((x) => x.key === m)?.name.toLowerCase()).join(' and ')} isn't, so
          it will be off by the magnetic variation.
        </p>
      )}
      <StaleField staleAfter={tile.staleAfter} onChange={props.onChange} />
    </>
  );
}

const CHART_PATHS: {
  key: keyof Omit<typeof CHART_DEFAULTS, 'zoom' | 'anchor' | 'route' | 'orientation'>;
  label: string;
  anchor?: boolean;
  route?: boolean;
}[] = [
  { key: 'positionPath', label: 'Position' },
  { key: 'headingPath', label: 'Heading' },
  { key: 'cogPath', label: 'Course over ground (course up)' },
  { key: 'sogPath', label: 'Speed over ground (course up holds below 1 kn)' },
  { key: 'anchorPositionPath', label: 'Anchor position', anchor: true },
  { key: 'anchorRadiusPath', label: 'Anchor alarm radius (m)', anchor: true },
  { key: 'anchorAlarmPath', label: 'Anchor alarm notification', anchor: true },
  { key: 'activeRoutePath', label: 'Active route', route: true },
  { key: 'nextPointPath', label: 'Next waypoint', route: true },
  { key: 'previousPointPath', label: 'Previous waypoint', route: true },
  { key: 'distancePath', label: 'Distance to the next waypoint (m)', route: true },
];

/**
 * Chart tile settings (ADR-0030): which chart, zoom, anchor watch, and the paths it follows.
 * Charts on one display share their map tiles, so a second chart of the same chart and zoom
 * costs the display no memory.
 */
export function ChartDrawer(
  props: Common & {
    tile: ChartTile;
    charts: ChartInfo[];
    supported: boolean;
    /** What the display will draw at this size (CHART_FIT). */
    sizeHint: string;
    onChange(patch: {
      chart?: string;
      zoom?: number;
      anchor?: boolean;
      route?: boolean;
      orientation?: ChartOrientationName;
      config?: Patch;
    }): void;
    onDelete(): void;
  },
) {
  const { tile: page, charts } = props;
  const config = page.config ?? {};
  const anchor = page.anchor ?? CHART_DEFAULTS.anchor;
  const route = page.route ?? CHART_DEFAULTS.route;
  const known = charts.some((c) => c.identifier === page.chart);
  return (
    <Drawer title="Chart" label="Tile settings" onClose={props.onClose}>
      {!props.supported && <p className="warn">This display can't show charts (it needs PSRAM).</p>}
      <p className="size-hint">{props.sizeHint}</p>
      <label className="field">
        <span>Chart</span>
        <select
          value={page.chart}
          onChange={(e) => props.onChange({ chart: e.target.value })}
          aria-label="Chart"
        >
          <option value="" disabled>
            {charts.length === 0 ? 'No charts on this SignalK server' : 'Choose a chart'}
          </option>
          {!known && page.chart && <option value={page.chart}>{page.chart} (not on this server)</option>}
          {charts.map((c) => (
            <option key={c.identifier} value={c.identifier} disabled={!c.supported}>
              {c.name}
              {c.supported ? '' : ` (${c.reason ?? `${c.format || 'unknown'} tiles`}, not supported)`}
            </option>
          ))}
        </select>
        {charts.length === 0 && (
          <small className="hint">Install a SignalK charts plugin with raster (PNG/JPEG) charts.</small>
        )}
      </label>
      <label className="field">
        <span>Zoom (1 to 20)</span>
        <input
          type="number"
          min={1}
          max={20}
          placeholder={String(CHART_DEFAULTS.zoom)}
          value={page.zoom !== undefined ? String(page.zoom) : ''}
          onChange={(e) => props.onChange({ zoom: e.target.value === '' ? undefined : Number(e.target.value) })}
          aria-label="Zoom"
        />
      </label>
      <label className="field">
        <span>Orientation</span>
        <select
          value={page.orientation ?? CHART_DEFAULTS.orientation}
          onChange={(e) => {
            const o = e.target.value as ChartOrientationName;
            props.onChange({ orientation: o === CHART_DEFAULTS.orientation ? undefined : o });
          }}
          aria-label="Orientation"
        >
          <option value="north">North up</option>
          <option value="heading">Heading up</option>
          <option value="course">Course up (COG)</option>
        </select>
        <small className="hint">
          The compass button on the display switches between them. Without a heading or course the
          display shows north up.
        </small>
      </label>
      <label className="check">
        <input type="checkbox" checked={anchor} onChange={(e) => props.onChange({ anchor: e.target.checked })} />
        Anchor watch (anchor position, alarm radius, alarm)
      </label>
      <label className="check">
        <input type="checkbox" checked={route} onChange={(e) => props.onChange({ route: e.target.checked ? undefined : false })} />
        Route and next waypoint (SignalK&apos;s active route, and an arrow at the edge when the waypoint is out of
        view)
      </label>
      <details className="slot-section">
        <summary>SignalK paths</summary>
        {CHART_PATHS.filter((p) => (anchor || !p.anchor) && (route || !p.route)).map(({ key, label }) => (
          <div key={key}>
            <PathPicker
              path={config[key] ?? ''}
              paths={props.paths}
              values={props.values}
              label={label}
              placeholder={`default: ${CHART_DEFAULTS[key]}`}
              onPick={(path) => props.onChange({ config: { [key]: path || undefined } })}
            />
            {config[key] && (
              <button className="link" onClick={() => props.onChange({ config: { [key]: undefined } })}>
                use the default ({CHART_DEFAULTS[key]})
              </button>
            )}
          </div>
        ))}
      </details>
      <button className="danger" onClick={props.onDelete}>
        Delete tile
      </button>
    </Drawer>
  );
}

/** The engine tile's slot places, in drawer order (ADR-0032). */
const ENGINE_SLOT_TITLES: Record<EngineSlotName, string> = {
  left: 'Left gauge',
  right: 'Right gauge',
  bottom: 'Bottom gauge',
};

const ENGINE_ICON_TITLES: Record<string, string> = {
  oil: 'Oil can',
  fuel: 'Fuel pump',
  temperature: 'Thermometer',
  battery: 'Battery',
  none: 'None: show the label',
};

/** Engine tile (ADR-0032): the RPM (path, unit, range, zones), its three slot gauges, then its corner values. */
function EngineFields(
  props: Common & {
    tile: EngineTile;
    openSlot: EngineSlotName | EngineCornerName | undefined;
    serverZones: unknown;
    fontLines?: readonly number[];
    onChange(patch: Patch): void;
    onSlot(slot: EngineSlotName | EngineCornerName, patch: Patch | null): void;
  },
) {
  const { tile } = props;
  const fit = engineFit(props.fontLines);
  return (
    <>
      <details className="slot-section" open={props.openSlot === undefined} data-testid="engine-rpm">
        <summary>
          Revolutions (the large arc)
          <span className="now">{tile.label || tile.path || 'no path yet'}</span>
        </summary>
        <DataItemFields item={tile} paths={props.paths} values={props.values} showFormat onChange={props.onChange} />
        <ScaleFields scale={tile} serverZones={props.serverZones} onChange={props.onChange} />
        <small className="hint">
          Scales from 1000 up are labelled in hundreds ("x100"). Zones colour the band outside the
          ticks; ticks in an alarm zone turn red.
        </small>
      </details>
      {ENGINE_SLOTS.map((slot) => {
        const item = tile.slots[slot];
        return (
          <details
            key={slot}
            className="slot-section"
            open={slot === props.openSlot}
            data-testid={`slot-section-${slot}`}
          >
            <summary>
              {ENGINE_SLOT_TITLES[slot]}
              <span className="now">{item ? item.label || item.path || 'no path yet' : 'empty'}</span>
            </summary>
            {item ? (
              <>
                <DataItemFields
                  item={item}
                  paths={props.paths}
                  values={props.values}
                  showFormat
                  onChange={(patch) => props.onSlot(slot, patch)}
                />
                <ScaleFields scale={item} onChange={(patch) => props.onSlot(slot, patch)} />
                <label className="field">
                  <span>Icon</span>
                  <select
                    value={item.icon ?? 'none'}
                    onChange={(e) => props.onSlot(slot, { icon: e.target.value === 'none' ? undefined : e.target.value })}
                    aria-label={`Icon of the ${ENGINE_SLOT_TITLES[slot].toLowerCase()}`}
                  >
                    {[...ENGINE_ICON_NAMES, 'none'].map((n) => (
                      <option key={n} value={n}>
                        {ENGINE_ICON_TITLES[n]}
                      </option>
                    ))}
                  </select>
                </label>
                <button className="small" onClick={() => props.onSlot(slot, null)}>
                  Empty this slot
                </button>
              </>
            ) : (
              <button className="small" onClick={() => props.onSlot(slot, {})}>
                Add a gauge here
              </button>
            )}
          </details>
        );
      })}
      {ENGINE_CORNERS.map((slot) => {
        const item = tile.slots[slot];
        return (
          <details
            key={slot}
            className="slot-section"
            open={slot === props.openSlot}
            data-testid={`slot-section-${slot}`}
          >
            <summary>
              {SLOT_TITLES[slot]}
              <span className="now">{item ? item.label || item.path || 'no path yet' : 'empty'}</span>
            </summary>
            <DataItemFields
              item={item ?? { path: '' }}
              paths={props.paths}
              values={props.values}
              showFormat
              onChange={(patch) => props.onSlot(slot, patch)}
            />
            {item && (
              <button className="small" onClick={() => props.onSlot(slot, null)}>
                Empty this slot
              </button>
            )}
          </details>
        );
      })}
      <small className="hint">
        The small gauges show from {fit.slots} px, the labels from {fit.labels} px on
        the display. A corner value shows with the small gauges, where it fits outside the large
        arc (a tile wider or taller than square has room). Zones from the SignalK server apply to
        the revolutions only.
      </small>
    </>
  );
}

const BATTERY_VALUE_TITLES: Record<BatteryValueName, string> = {
  voltage: 'Voltage',
  current: 'Current',
  power: 'Power',
  timeRemaining: 'Time remaining',
  solar: 'Solar',
};
const BATTERY_VALUE_HINTS: Record<BatteryValueName, string> = {
  voltage: 'Shown at the top right.',
  current: 'Below the battery, and whether it charges or discharges.',
  power: 'Without one, the display shows voltage times current.',
  timeRemaining: 'Seconds until empty, shown as "14 h 20 left" while discharging.',
  solar: 'A solar charger, e.g. electrical.solar.<id>.panelPower, shown on the last row.',
};

/** Battery tiles (ADR-0046): the battery, its state of charge with zones, and its other values. */
function BatteryFields(
  props: Common & {
    tile: BatteryTile;
    mono: boolean;
    theme: Layout['theme'];
    count: HistoryCount;
    serverZones: unknown;
    onChange(patch: Patch): void;
    onBattery(batteryId: string): void;
    onValue(name: BatteryValueName, patch: Patch | null): void;
  },
) {
  const { tile } = props;
  const ids = batteryIds(props.paths.map((p) => p.path));
  const current = /^electrical\.batteries\.([A-Za-z0-9_-]+)\./.exec(tile.path)?.[1] ?? '';
  const zones = tile.zones ?? [];
  return (
    <>
      <label className="field">
        <span>Battery</span>
        <select
          value={ids.includes(current) ? current : ''}
          onChange={(e) => e.target.value && props.onBattery(e.target.value)}
          aria-label="Battery"
        >
          <option value="">{ids.length > 0 ? 'other paths' : 'none on this server'}</option>
          {ids.map((id) => (
            <option key={id} value={id}>
              {id}
            </option>
          ))}
        </select>
        <small className="hint">
          Picks SignalK's paths under electrical.batteries.&lt;id&gt;; each one can be changed below.
        </small>
      </label>
      <details className="slot-section" open data-testid="battery-soc">
        <summary>
          State of charge
          <span className="now">{tile.path || 'no path yet'}</span>
        </summary>
        <DataItemFields item={tile} paths={props.paths} values={props.values} showFormat onChange={props.onChange} />
        <fieldset className="zones">
          <legend>{props.mono ? 'Zones' : 'Fill colour by charge'}</legend>
          <small className="hint">
            In {tile.unit ?? 'the value as received'}; leave a bound empty for no limit.
            {props.mono ? ' Warn shows as a heavy frame, alarm as an inverted tile.' : ''}
          </small>
          <ServerZones zones={serverZonesToDisplay(props.serverZones, tile.unit)} unit={tile.unit} />
          <ZoneList
            zones={zones}
            openEnds
            onChange={(next) => props.onChange({ zones: next.length > 0 ? next : undefined })}
            newZone={() => ({ to: 20, state: 'alarm' })}
          />
        </fieldset>
        {!props.mono && (
          <ValueHistoryField
            tile={tile}
            value={tile.path ? props.values.get(tile.path) : undefined}
            theme={props.theme}
            count={props.count}
            serverZones={new Map(props.paths.map((p) => [p.path, p.zones]))}
            onChange={props.onChange}
          />
        )}
      </details>
      {BATTERY_VALUES.map((name) => {
        const item = tile[name];
        return (
          <details key={name} className="slot-section" data-testid={`battery-${name}`}>
            <summary>
              {BATTERY_VALUE_TITLES[name]}
              <span className="now">{item ? item.path || 'no path yet' : 'not shown'}</span>
            </summary>
            <small className="hint">{BATTERY_VALUE_HINTS[name]}</small>
            {item ? (
              <>
                <DataItemFields
                  item={item}
                  paths={props.paths}
                  values={props.values}
                  showFormat={name !== 'timeRemaining'}
                  onChange={(patch) => props.onValue(name, patch)}
                />
                <button className="small" onClick={() => props.onValue(name, null)}>
                  Don't show {BATTERY_VALUE_TITLES[name].toLowerCase()}
                </button>
              </>
            ) : (
              <button className="small" onClick={() => props.onValue(name, {})}>
                Show {BATTERY_VALUE_TITLES[name].toLowerCase()}
              </button>
            )}
          </details>
        );
      })}
      <details className="slot-section" data-testid="battery-mode">
        <summary>
          Charging mode
          <span className="now">{tile.chargingModePath ?? 'not shown'}</span>
        </summary>
        <PathPicker
          path={tile.chargingModePath ?? ''}
          paths={props.paths}
          values={props.values}
          label="Charging mode path"
          placeholder="e.g. electrical.chargers.<id>.chargingMode"
          onPick={(path) => props.onChange({ chargingModePath: path || undefined })}
        />
        <small className="hint">Text such as "bulk" or "float": shown as "Charging: Bulk".</small>
        {tile.chargingModePath && (
          <button className="small" onClick={() => props.onChange({ chargingModePath: undefined })}>
            Don't show the charging mode
          </button>
        )}
      </details>
      <label className="check">
        <input
          type="checkbox"
          checked={tile.invertCurrent === true}
          onChange={(e) => props.onChange({ invertCurrent: e.target.checked ? true : undefined })}
          aria-label="Invert current"
        />
        Invert current: negative means charging (most publishers send positive while charging)
      </label>
    </>
  );
}

/** Tank tiles (ADR-0067): the tank, what it holds, the level with zones and colour, the volume. */
function TankFields(
  props: Common & {
    tile: TankTile;
    mono: boolean;
    theme: Layout['theme'];
    count: HistoryCount;
    serverZones: unknown;
    onChange(patch: Patch): void;
    onTank(tank: TankRef): void;
  },
) {
  const { tile } = props;
  const tanks = tankRefs(props.paths.map((p) => p.path));
  const key = (t: TankRef | undefined) => (t ? `${t.fluid}.${t.id}` : '');
  const current = key(tankOf(tile));
  const zones = tile.zones ?? [];
  const fluid = tile.fluid ?? tankOf(tile)?.fluid ?? null;
  return (
    <>
      <label className="field">
        <span>Tank</span>
        <select
          value={tanks.some((t) => key(t) === current) ? current : ''}
          onChange={(e) => {
            const t = tanks.find((x) => key(x) === e.target.value);
            if (t) props.onTank(t);
          }}
          aria-label="Tank"
        >
          <option value="">{tanks.length > 0 ? 'other paths' : 'none on this server'}</option>
          {tanks.map((t) => (
            <option key={key(t)} value={key(t)}>
              {TANK_FLUID_NAMES[t.fluid]} {t.id}
            </option>
          ))}
        </select>
        <small className="hint">
          Picks SignalK's paths under tanks.&lt;fluid&gt;.&lt;id&gt;; each one can be changed below.
        </small>
      </label>
      {!props.mono && (
        <label className="field">
          <span>Holds</span>
          <select
            value={tile.fluid ?? ''}
            onChange={(e) => props.onChange({ fluid: e.target.value === '' ? undefined : e.target.value })}
            aria-label="Holds"
          >
            <option value="">from the path{tankOf(tile) ? ` (${TANK_FLUID_NAMES[tankOf(tile)!.fluid]})` : ''}</option>
            {TANK_FLUIDS.map((f) => (
              <option key={f} value={f}>
                {TANK_FLUID_NAMES[f]}
              </option>
            ))}
          </select>
          <small className="hint">Picks the fill colour: fresh water teal, fuel orange, waste brown.</small>
        </label>
      )}
      {!props.mono && (
        <label className="field">
          <span>Colour</span>
          <span className="field-row color-field">
            <select
              value={tile.color ?? ''}
              onChange={(e) => props.onChange({ color: e.target.value === '' ? undefined : e.target.value })}
              aria-label="Colour"
            >
              <option value="">the fluid's</option>
              {VALUE_COLORS.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
            <span
              className="color-swatch"
              style={{ background: tile.color ? COLOR_SWATCH[tile.color] : 'transparent' }}
              aria-hidden
            />
          </span>
          <small className="hint">At a normal level; warn and alarm fill with their colour. At night every fill is red.</small>
        </label>
      )}
      <details className="slot-section" open data-testid="tank-level">
        <summary>
          Level
          <span className="now">{tile.path || 'no path yet'}</span>
        </summary>
        <DataItemFields item={tile} paths={props.paths} values={props.values} showFormat onChange={props.onChange} />
        <fieldset className="zones">
          <legend>{props.mono ? 'Zones' : 'Warn and alarm levels'}</legend>
          <small className="hint">
            In {tile.unit ?? 'the value as received'}; leave a bound empty for no limit.
            {props.mono
              ? ' Warn shows as a heavy frame, alarm as an inverted tile.'
              : ' The fill takes the zone colour and the column a frame.'}
          </small>
          <ServerZones zones={serverZonesToDisplay(props.serverZones, tile.unit)} unit={tile.unit} />
          <ZoneList
            zones={zones}
            openEnds
            onChange={(next) => props.onChange({ zones: next.length > 0 ? next : undefined })}
            newZone={() => tankZones(fluid)[0] ?? { to: 10, state: 'alarm' }}
          />
        </fieldset>
        {!props.mono && (
          <ValueHistoryField
            tile={tile}
            value={tile.path ? props.values.get(tile.path) : undefined}
            theme={props.theme}
            count={props.count}
            serverZones={new Map(props.paths.map((p) => [p.path, p.zones]))}
            onChange={props.onChange}
          />
        )}
      </details>
      <details className="slot-section" data-testid="tank-volume">
        <summary>
          Volume
          <span className="now">{tile.volume ? tile.volume.path || 'no path yet' : 'not shown'}</span>
        </summary>
        <small className="hint">
          Under the column, e.g. tanks.&lt;fluid&gt;.&lt;id&gt;.currentVolume in L or gal.
        </small>
        {tile.volume ? (
          <>
            <DataItemFields
              item={tile.volume}
              paths={props.paths}
              values={props.values}
              showFormat
              onChange={(patch) => props.onChange({ volume: { ...tile.volume!, ...patch } })}
            />
            <button className="small" onClick={() => props.onChange({ volume: undefined })}>
              Don't show the volume
            </button>
          </>
        ) : (
          <button
            className="small"
            onClick={() =>
              props.onChange({
                volume: { path: tile.path.replace(/currentLevel$/, 'currentVolume'), unit: 'L', decimals: 0 },
              })
            }
          >
            Show the volume
          </button>
        )}
      </details>
      <details className="slot-section" data-testid="tank-capacity">
        <summary>
          Capacity
          <span className="now">{tile.capacityPath ?? 'not used'}</span>
        </summary>
        <PathPicker
          path={tile.capacityPath ?? ''}
          paths={props.paths}
          values={props.values}
          label="Capacity path"
          placeholder="e.g. tanks.<fluid>.<id>.capacity"
          onPick={(path) => props.onChange({ capacityPath: path || undefined })}
        />
        <small className="hint">
          In m3. Without a volume path, or while it sends nothing, the volume is the level times this.
        </small>
        {tile.capacityPath && (
          <button className="small" onClick={() => props.onChange({ capacityPath: undefined })}>
            Don't use a capacity
          </button>
        )}
      </details>
    </>
  );
}

const WEATHER_VALUE_TITLES: Record<WeatherValueName, string> = {
  temperature: 'Temperature',
  low: "Today's low",
  high: "Today's high",
  wind: 'Wind',
  gust: 'Gust',
};
const WEATHER_VALUE_HINTS: Record<WeatherValueName, string> = {
  temperature: 'Large, beside the icon.',
  low: 'On one row with the high: "L 3°  H 5°".',
  high: 'On one row with the low.',
  wind: 'The wind row: "18 kn SW, gust 24".',
  gust: 'At the end of the wind row, shown only with a wind speed.',
};

/** Weather tiles (ADR-0054): the condition and description paths, its values and up to three details. */
function WeatherFields(
  props: Common & {
    tile: WeatherTile;
    sizeHint?: string;
    onChange(patch: Patch): void;
  },
) {
  const { tile, onChange } = props;
  const forecast = hasWeatherForecast(props.paths.map((p) => p.path));
  const details = tile.details ?? [];
  const text = (
    key: 'conditionPath' | 'descriptionPath' | 'windDirectionPath',
    title: string,
    placeholder: string,
    hint: string,
  ) => (
    <details className="slot-section" data-testid={`weather-${key}`}>
      <summary>
        {title}
        <span className="now">{tile[key] ?? 'not shown'}</span>
      </summary>
      <PathPicker
        path={tile[key] ?? ''}
        paths={props.paths}
        values={props.values}
        label={`${title} path`}
        placeholder={placeholder}
        onPick={(path) => onChange({ [key]: path || undefined })}
      />
      <small className="hint">{hint}</small>
    </details>
  );
  return (
    <>
      {props.sizeHint && <p className="hint size-hint">{props.sizeHint}</p>}
      {forecast && (
        <button
          className="small"
          onClick={() => onChange(structuredClone(weatherForecastDefaults()) as unknown as Patch)}
        >
          Use the forecast (environment.forecast)
        </button>
      )}
      <LabelField label={tile.label ?? ''} placeholder="Weather" onChange={onChange} />
      {text(
        'conditionPath',
        'Conditions',
        'e.g. environment.forecast.weather.icon',
        'An OpenWeather icon id ("04n"), a WMO code or a group such as "Clouds": shown as an icon.',
      )}
      {text(
        'descriptionPath',
        'Description',
        'e.g. environment.forecast.description',
        'Text under the icon, such as "overcast".',
      )}
      {WEATHER_VALUES.map((name) => {
        const item = tile[name];
        return (
          <details key={name} className="slot-section" data-testid={`weather-${name}`}>
            <summary>
              {WEATHER_VALUE_TITLES[name]}
              <span className="now">{item ? item.path || 'no path yet' : 'not shown'}</span>
            </summary>
            <small className="hint">{WEATHER_VALUE_HINTS[name]}</small>
            {item ? (
              <>
                <DataItemFields
                  item={item}
                  paths={props.paths}
                  values={props.values}
                  showFormat
                  onChange={(patch) => onChange({ [name]: { ...item, ...patch } })}
                />
                <button className="small" onClick={() => onChange({ [name]: undefined })}>
                  Don't show {WEATHER_VALUE_TITLES[name].toLowerCase()}
                </button>
              </>
            ) : (
              <button className="small" onClick={() => onChange({ [name]: { path: '' } })}>
                Show {WEATHER_VALUE_TITLES[name].toLowerCase()}
              </button>
            )}
          </details>
        );
      })}
      {text(
        'windDirectionPath',
        'Wind direction',
        'e.g. environment.forecast.wind.direction',
        'Radians, where the wind comes from: shown as a compass point ("SW") after the speed.',
      )}
      <details className="slot-section" data-testid="weather-details">
        <summary>
          More values
          <span className="now">{details.length > 0 ? `${details.length} of 3` : 'none'}</span>
        </summary>
        <small className="hint">Up to three rows with their label, such as rain chance or pressure.</small>
        {details.map((d, i) => (
          <fieldset key={i} className="weather-detail">
            <legend>Row {i + 1}</legend>
            <DataItemFields
              item={d}
              paths={props.paths}
              values={props.values}
              showFormat
              onChange={(patch) =>
                onChange({ details: details.map((x, k) => (k === i ? { ...x, ...patch } : x)) })
              }
            />
            <button
              className="small"
              onClick={() => {
                const next = details.filter((_, k) => k !== i);
                onChange({ details: next.length > 0 ? next : undefined });
              }}
            >
              Remove row {i + 1}
            </button>
          </fieldset>
        ))}
        {details.length < 3 && (
          <button className="small" onClick={() => onChange({ details: [...details, { path: '' }] })}>
            Add a row
          </button>
        )}
      </details>
    </>
  );
}

const HVAC_ADJUSTS_TITLES: Record<HvacAdjusts, string> = {
  target: 'the target',
  level: 'the level',
  none: 'nothing',
};

/** `obj` with `patch` merged in; undefined values remove the field. */
function patched<T>(obj: T, patch: Patch): T {
  const next: Record<string, unknown> = { ...(obj as Record<string, unknown>), ...patch };
  for (const [k, v] of Object.entries(patch)) if (v === undefined) delete next[k];
  return next as T;
}

/** A setpoint's path, unit (`withUnit`), range, step and decimals (ADR-0053). */
function SetpointFields(props: {
  sp: HvacSetpoint;
  name: string;
  withUnit: boolean;
  paths: PathInfo[];
  values: Map<string, unknown>;
  onChange(patch: Patch): void;
}) {
  const { sp, onChange } = props;
  const info = props.paths.find((p) => p.path === sp.path);
  const fitting = unitsForSignalKUnits(info?.units ?? undefined);
  const unitChoices: readonly UnitId[] = fitting.length > 0 ? fitting : UNIT_IDS;
  const num = (key: 'min' | 'max' | 'step', text: string) => {
    const v = numberOrUndefined(text);
    onChange({ [key]: key === 'step' ? v : (v ?? 0) });
  };
  return (
    <>
      <PathPicker
        path={sp.path}
        paths={props.paths}
        values={props.values}
        label={`${props.name} path`}
        onPick={(path, p) => {
          if (!props.withUnit || !p) return onChange({ path });
          const keep = sp.unit && unitsForSignalKUnits(p.units ?? undefined).includes(sp.unit);
          onChange({ path, unit: keep ? sp.unit : preferredUnit(quantityForSignalKUnits(p.units ?? undefined)) });
        }}
      />
      {props.withUnit && (
        <label className="field">
          <span>Unit</span>
          <select
            value={sp.unit ?? ''}
            onChange={(e) => onChange({ unit: e.target.value || undefined })}
            aria-label={`${props.name} unit`}
          >
            <option value="">as received{info?.units ? ` (${info.units})` : ''}</option>
            {unitChoices.map((u) => (
              <option key={u} value={u}>
                {UNITS[u].label || u} ({u})
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="field-row">
        <label className="field">
          <span>Min</span>
          <input type="number" value={String(sp.min)} onChange={(e) => num('min', e.target.value)} aria-label={`${props.name} min`} />
        </label>
        <label className="field">
          <span>Max</span>
          <input type="number" value={String(sp.max)} onChange={(e) => num('max', e.target.value)} aria-label={`${props.name} max`} />
        </label>
        <label className="field">
          <span>Step</span>
          <input
            type="number"
            min={0}
            placeholder="1"
            value={sp.step !== undefined ? String(sp.step) : ''}
            onChange={(e) => num('step', e.target.value)}
            aria-label={`${props.name} step`}
          />
        </label>
      </div>
      <small className="hint">
        In {sp.unit ? UNITS[sp.unit].label : 'the value as received'}. One tap on − or + is one step; the
        display sends the new value a second after the last tap.
      </small>
    </>
  );
}

/**
 * Hvac settings (ADR-0053): the diesel heater's paths in one go when the server has them; the
 * power path; the temperature, target, level, modes and status, each optional.
 */
function HvacFields(props: Common & { tile: HvacTile; sizeHint?: string; onChange(patch: Patch): void }) {
  const { tile, onChange } = props;
  const label = tile.label ?? '';
  const heater = hasHeater(props.paths.map((p) => p.path));
  const setpoint = (key: 'target' | 'level', name: string, withUnit: boolean) => {
    const sp = tile[key];
    return (
      <details className="slot-section" data-testid={`hvac-${key}`}>
        <summary>
          {name}
          <span className="now">{sp ? sp.path || 'no path yet' : 'not shown'}</span>
        </summary>
        {sp ? (
          <>
            <SetpointFields
              sp={sp}
              name={name}
              withUnit={withUnit}
              paths={props.paths}
              values={props.values}
              onChange={(patch) => onChange({ [key]: patched(sp, patch) })}
            />
            <button className="small" onClick={() => onChange({ [key]: undefined })}>
              No {name.toLowerCase()}
            </button>
          </>
        ) : (
          <button
            className="small"
            onClick={() =>
              onChange({
                [key]: key === 'target' ? { path: '', unit: 'degC', min: 8, max: 30 } : { path: '', min: 1, max: 10 },
              })
            }
          >
            Add a {name.toLowerCase()}
          </button>
        )}
      </details>
    );
  };
  const options = tile.mode?.options ?? [];
  const setOptions = (next: HvacMode[]) =>
    tile.mode && onChange({ mode: { ...tile.mode, options: next } });
  return (
    <>
      {props.sizeHint && <p className="hint size-hint">{props.sizeHint}</p>}
      {heater && (
        <p className="hint">
          This server has a diesel heater.{' '}
          <button
            className="small"
            onClick={() => onChange({ ...structuredClone(hvacHeaterDefaults()), label: tile.label ?? 'Heater' })}
          >
            Use the diesel heater
          </button>
        </p>
      )}
      <label className="field">
        <span>Label</span>
        <input
          value={label}
          placeholder="e.g. Heater"
          onChange={(e) => onChange({ label: e.target.value || undefined })}
          aria-label="Label"
          aria-invalid={!LABEL_RE.test(label)}
        />
        {!LABEL_RE.test(label) && (
          <small className="error">Only letters A-Z, digits, punctuation and ° can be shown.</small>
        )}
      </label>
      <PathPicker
        path={tile.powerPath}
        paths={props.paths}
        values={props.values}
        label="Power path (on / off)"
        prefer="boolean"
        onPick={(path) => onChange({ powerPath: path })}
      />
      <small className="hint">A tap on the switch sends true or false to this path (a SignalK PUT).</small>
      <details className="slot-section" data-testid="hvac-temperature">
        <summary>
          Temperature
          <span className="now">{tile.temperature ? tile.temperature.path || 'no path yet' : 'not shown'}</span>
        </summary>
        {tile.temperature ? (
          <>
            <DataItemFields
              item={tile.temperature}
              paths={props.paths}
              values={props.values}
              showFormat
              onChange={(patch) => onChange({ temperature: patched(tile.temperature!, patch) })}
            />
            <button className="small" onClick={() => onChange({ temperature: undefined })}>
              Don't show the temperature
            </button>
          </>
        ) : (
          <button className="small" onClick={() => onChange({ temperature: { path: '', unit: 'degC', decimals: 0 } })}>
            Show a temperature
          </button>
        )}
      </details>
      {setpoint('target', 'Target', true)}
      {setpoint('level', 'Level', false)}
      <details className="slot-section" data-testid="hvac-mode">
        <summary>
          Modes
          <span className="now">{tile.mode ? `${options.length} modes` : 'none'}</span>
        </summary>
        {tile.mode ? (
          <>
            <PathPicker
              path={tile.mode.path}
              paths={props.paths}
              values={props.values}
              label="Mode path"
              onPick={(path) => tile.mode && onChange({ mode: { ...tile.mode, path } })}
            />
            <small className="hint">
              Text such as "level" or "automatic". A tap on a mode button sends its value; the mode
              picks which − / + row shows.
            </small>
            {options.map((o, i) => (
              <fieldset key={i} className="hvac-mode">
                <legend>{hvacModeTitle(o) || `Mode ${i + 1}`}</legend>
                <label className="field">
                  <span>Value</span>
                  <input
                    value={o.value}
                    onChange={(e) => setOptions(options.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))}
                    aria-label={`Mode ${i + 1} value`}
                  />
                </label>
                <label className="field">
                  <span>Button text</span>
                  <input
                    value={o.label ?? ''}
                    placeholder={hvacModeTitle({ value: o.value })}
                    onChange={(e) =>
                      setOptions(options.map((x, j) => (j === i ? patched(x, { label: e.target.value || undefined }) : x)))
                    }
                    aria-label={`Mode ${i + 1} button text`}
                  />
                </label>
                <label className="field">
                  <span>− / + set</span>
                  <select
                    value={o.adjusts}
                    onChange={(e) =>
                      setOptions(options.map((x, j) => (j === i ? { ...x, adjusts: e.target.value as HvacAdjusts } : x)))
                    }
                    aria-label={`Mode ${i + 1} adjusts`}
                  >
                    {HVAC_ADJUSTS.map((a) => (
                      <option key={a} value={a}>
                        {HVAC_ADJUSTS_TITLES[a]}
                      </option>
                    ))}
                  </select>
                </label>
                {options.length > 2 && (
                  <button className="small" onClick={() => setOptions(options.filter((_, j) => j !== i))}>
                    Remove this mode
                  </button>
                )}
              </fieldset>
            ))}
            {options.length < 4 && (
              <button className="small" onClick={() => setOptions([...options, { value: '', adjusts: 'none' }])}>
                Add a mode
              </button>
            )}
            <button className="small" onClick={() => onChange({ mode: undefined })}>
              No modes
            </button>
          </>
        ) : (
          <button
            className="small"
            onClick={() =>
              onChange({
                mode: {
                  path: '',
                  options: [
                    { value: 'level', label: 'Level', adjusts: 'level' },
                    { value: 'automatic', label: 'Auto', adjusts: 'target' },
                  ],
                },
              })
            }
          >
            Add modes
          </button>
        )}
      </details>
      <details className="slot-section" data-testid="hvac-status">
        <summary>
          Status
          <span className="now">{tile.statusPath ?? 'not shown'}</span>
        </summary>
        <PathPicker
          path={tile.statusPath ?? ''}
          paths={props.paths}
          values={props.values}
          label="Status path"
          placeholder="e.g. environment.inside.heater.phase"
          onPick={(path) => onChange({ statusPath: path || undefined })}
        />
        <small className="hint">Text shown under the temperature, such as "Heating".</small>
        {tile.statusPath && (
          <button className="small" onClick={() => onChange({ statusPath: undefined })}>
            Don't show a status
          </button>
        )}
      </details>
    </>
  );
}

export function TileDrawer(
  props: Common & {
    /** Any tile but a chart (ChartDrawer). */
    tile: Exclude<Tile, ChartTile>;
    supported: boolean;
    /** Wind rose only: how the display will draw it at this size. */
    sizeHint?: string;
    /** The display's font ladder (hello.fontLineHeights): the engine's size tiers follow it. */
    fontLines?: readonly number[];
    openSlot?: SlotName | EngineSlotName;
    /** The layout's display theme (the history mock follows it). */
    theme?: Layout['theme'];
    /** The display is black and white (hello.display.kind 'mono'): no colour choices. */
    mono?: boolean;
    /** What the whole layout records (the history memory counter). */
    historyCount: HistoryCount;
    onRoseHistory(name: RoseHistoryKey, on: boolean): void;
    onChange(patch: Patch): void;
    onConfig(patch: Patch): void;
    onSlot(slot: SlotName, patch: Patch | null): void;
    onEngineSlot(slot: EngineSlotName | EngineCornerName, patch: Patch | null): void;
    onBattery?(batteryId: string): void;
    onBatteryValue?(name: BatteryValueName, patch: Patch | null): void;
    onTank?(tank: TankRef): void;
    onDelete(): void;
  },
) {
  const { tile, onChange } = props;
  const title =
    tile.type === 'wind_rose'
      ? 'Wind rose'
      : tile.type === 'engine'
        ? 'Engine'
        : tile.type === 'autopilot'
        ? 'Autopilot'
        : tile.type === 'alarms'
        ? tile.label || 'Alarms'
        : tile.type === 'battery'
        ? tile.label || 'Battery'
        : tile.type === 'tank'
        ? tile.label || 'Tank'
        : tile.type === 'weather'
        ? tile.label || 'Weather'
        : tile.type === 'forecast'
        ? tile.label || 'Weather forecast'
        : tile.type === 'tide'
        ? tile.label || 'Tide'
        : tile.type === 'performance'
        ? tile.label || 'Performance'
        : tile.type === 'tack'
        ? 'Tack helper'
        : tile.type === 'race_timer'
        ? 'Race timer'
        : tile.type === 'hvac'
        ? tile.label || 'Heating'
        : tile.label ||
          (tile.type === 'position' ? 'Position' : tile.type === 'clock' ? 'Clock' : tile.id);
  return (
    <Drawer title={title} label="Tile settings" onClose={props.onClose}>
      {!props.supported && (
        <p className="warn">This display's firmware cannot show {tile.type} tiles yet.</p>
      )}
      {tile.type === 'autopilot' ? (
        <>
          {props.sizeHint && <p className="hint size-hint">{props.sizeHint}</p>}
          <AutopilotFields
            tile={tile}
            paths={props.paths}
            values={props.values}
            onChange={onChange}
            onConfig={props.onConfig}
            onClose={props.onClose}
          />
        </>
      ) : tile.type === 'position' ? (
        <PositionFields
          tile={tile}
          paths={props.paths}
          values={props.values}
          onChange={onChange}
          onClose={props.onClose}
        />
      ) : tile.type === 'alarms' ? (
        <AlarmsFields
          tile={tile}
          paths={props.paths}
          values={props.values}
          sizeHint={props.sizeHint}
          onChange={onChange}
          onClose={props.onClose}
        />
      ) : tile.type === 'hvac' ? (
        <HvacFields
          tile={tile}
          paths={props.paths}
          values={props.values}
          sizeHint={props.sizeHint}
          onChange={onChange}
          onClose={props.onClose}
        />
      ) : tile.type === 'battery' ? (
        <BatteryFields
          tile={tile}
          paths={props.paths}
          values={props.values}
          mono={props.mono === true}
          theme={props.theme ?? 'day'}
          count={props.historyCount}
          serverZones={props.paths.find((p) => p.path === tile.path)?.zones}
          onChange={onChange}
          onBattery={(id) => props.onBattery?.(id)}
          onValue={(name, patch) => props.onBatteryValue?.(name, patch)}
          onClose={props.onClose}
        />
      ) : tile.type === 'tank' ? (
        <TankFields
          tile={tile}
          paths={props.paths}
          values={props.values}
          mono={props.mono === true}
          theme={props.theme ?? 'day'}
          count={props.historyCount}
          serverZones={props.paths.find((p) => p.path === tile.path)?.zones}
          onChange={onChange}
          onTank={(t) => props.onTank?.(t)}
          onClose={props.onClose}
        />
      ) : tile.type === 'weather' ? (
        <WeatherFields
          tile={tile}
          paths={props.paths}
          values={props.values}
          sizeHint={props.sizeHint}
          onChange={onChange}
          onClose={props.onClose}
        />
      ) : tile.type === 'forecast' ? (
        <ForecastFields
          tile={tile}
          paths={props.paths}
          values={props.values}
          sizeHint={props.sizeHint}
          onChange={onChange}
          onClose={props.onClose}
        />
      ) : tile.type === 'performance' ? (
        <PerformanceFields
          tile={tile}
          paths={props.paths}
          values={props.values}
          onChange={onChange}
          onConfig={props.onConfig}
          onClose={props.onClose}
        />
      ) : tile.type === 'tack' ? (
        <TackFields
          tile={tile}
          paths={props.paths}
          values={props.values}
          onChange={onChange}
          onConfig={props.onConfig}
          onClose={props.onClose}
        />
      ) : tile.type === 'race_timer' ? (
        <RaceFields
          tile={tile}
          paths={props.paths}
          values={props.values}
          onChange={onChange}
          onConfig={props.onConfig}
          onClose={props.onClose}
        />
      ) : tile.type === 'tide' ? (
        <TideFields
          tile={tile}
          paths={props.paths}
          values={props.values}
          sizeHint={props.sizeHint}
          onChange={onChange}
          onClose={props.onClose}
        />
      ) : tile.type === 'clock' ? (
        <ClockFields
          tile={tile}
          paths={props.paths}
          values={props.values}
          onChange={onChange}
          onClose={props.onClose}
        />
      ) : tile.type === 'heading_tape' ? (
        <HeadingTapeFields
          tile={tile}
          paths={props.paths}
          values={props.values}
          onChange={onChange}
          onConfig={props.onConfig}
          onClose={props.onClose}
        />
      ) : tile.type === 'engine' ? (
        <EngineFields
          tile={tile}
          paths={props.paths}
          values={props.values}
          openSlot={
            ([...ENGINE_SLOTS, ...ENGINE_CORNERS] as readonly string[]).includes(props.openSlot ?? '')
              ? (props.openSlot as EngineSlotName | EngineCornerName)
              : undefined
          }
          serverZones={props.paths.find((p) => p.path === tile.path)?.zones}
          fontLines={props.fontLines}
          onChange={onChange}
          onSlot={props.onEngineSlot}
          onClose={props.onClose}
        />
      ) : tile.type === 'wind_rose' ? (
        <>
          {props.sizeHint && <p className="hint size-hint">{props.sizeHint}</p>}
          <RoseFields
            tile={tile}
            paths={props.paths}
            values={props.values}
            openSlot={(WIND_ROSE_SLOTS as readonly string[]).includes(props.openSlot ?? '') ? (props.openSlot as SlotName) : undefined}
            theme={props.theme ?? 'day'}
            count={props.historyCount}
            onConfig={props.onConfig}
            onSlot={props.onSlot}
            onHistory={props.onRoseHistory}
            onClose={props.onClose}
          />
        </>
      ) : (
        <>
          <DataItemFields
            item={tile}
            paths={props.paths}
            values={props.values}
            showFormat={tile.type !== 'switch'}
            prefer={tile.type === 'switch' ? 'boolean' : undefined}
            onChange={onChange}
          />
          {tile.type === 'switch' && (
            <label className="field">
              <span>Look</span>
              <select
                value={tile.style ?? 'toggle'}
                onChange={(e) => onChange({ style: e.target.value })}
                aria-label="Switch look"
              >
                <option value="button">Button: the whole tile, a status light</option>
                <option value="toggle">Toggle: a caption and a toggle</option>
              </select>
            </label>
          )}
          {(tile.type === 'gauge' || tile.type === 'bar') && (
            <RangeFields
              tile={tile}
              serverZones={props.paths.find((p) => p.path === tile.path)?.zones}
              onChange={onChange}
            />
          )}
          {tile.type === 'value' && (
            <ValueColorFields
              tile={tile}
              mono={props.mono === true}
              serverZones={props.paths.find((p) => p.path === tile.path)?.zones}
              onChange={onChange}
            />
          )}
          {tile.type === 'graph' && (
            <>
              {props.sizeHint && <p className="hint size-hint">{props.sizeHint}</p>}
              <GraphFields
                tile={tile}
                value={tile.path ? props.values.get(tile.path) : undefined}
                theme={props.theme ?? 'day'}
                count={props.historyCount}
                serverZones={new Map(props.paths.map((p) => [p.path, p.zones]))}
                onChange={onChange}
              />
            </>
          )}
          {tile.type === 'value' && (
            <ValueHistoryField
              tile={tile}
              value={tile.path ? props.values.get(tile.path) : undefined}
              theme={props.theme ?? 'day'}
              count={props.historyCount}
              serverZones={new Map(props.paths.map((p) => [p.path, p.zones]))}
              onChange={onChange}
            />
          )}
        </>
      )}
      <button className="danger" onClick={props.onDelete}>
        Delete tile
      </button>
    </Drawer>
  );
}

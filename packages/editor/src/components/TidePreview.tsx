// Tide tile preview (ADR-0057), where no WebAssembly module draws the page: drawn in the display's
// pixels as widget_tide.cpp draws it, with the layout tideFit() gives and the text tide.ts writes.
import {
  DEFAULT_FONT_LINE_HEIGHTS,
  localOffset,
  TIDE_DEFAULTS,
  TIDE_KEEL,
  TIDE_WINDOW,
  tideCaption,
  tideExtremeText,
  tideFit,
  tideHeight,
  tideKeel,
  tideKeelShown,
  tideKeelText,
  tideLevelAt,
  tideNext,
  tideRange,
  tideRising,
  tideTime,
  type Tide,
  type TideMark,
  type TideSeries,
  type TideTile,
} from '@esphelm/schema';
import { useServerTide } from '../serverTide';
import { elide, LINE_PER_SIZE, measure, useDisplayFont } from './Previews';

const seconds = (iso: string) => Math.floor(Date.parse(iso) / 1000);

/** The answer as numbers. */
export function tideSeries(tide: Tide): { series: TideSeries; extremes: TideMark[] } {
  return {
    series: { start: seconds(tide.start), step: tide.step, levels: tide.levels },
    extremes: tide.extremes.map((e) => ({ time: seconds(e.time), level: e.level, high: e.high })),
  };
}

/** The two rows' texts: the sooner of the next high and low first. */
export function tideRows(
  tile: TideTile,
  extremes: TideMark[],
  now: number,
  offset: number,
  long: boolean,
): string[] {
  const unit = tile.unit ?? TIDE_DEFAULTS.unit;
  const hour12 = tile.hour12 ?? TIDE_DEFAULTS.hour12;
  const { high, low } = tideNext(extremes, now);
  return [high, low]
    .filter((e): e is TideMark => e !== null)
    .sort((a, b) => a.time - b.time)
    .map((e) => tideExtremeText(e.high, tideTime(e.time, offset, hour12), tideHeight(e.level, unit), long));
}

export function TidePreview(props: {
  tile: TideTile;
  box: { width: number; height: number };
  fontLines?: readonly number[];
  /** The layout's time zone (POSIX rule); UTC without one, as on the display. */
  timeZone?: string;
  now?: number;
  /** Live values: the keel's depth and speed (ADR-0058). */
  values?: Map<string, unknown>;
}) {
  useDisplayFont();
  const { tile } = props;
  const { tide, real } = useServerTide();
  const W = Math.max(1, props.box.width);
  const H = Math.max(1, props.box.height);
  const small = Math.min(...(props.fontLines ?? DEFAULT_FONT_LINE_HEIGHTS));
  const line = small + 2;
  const size = small / LINE_PER_SIZE;
  const fit = tideFit(W, H, line, line);
  const now = Math.floor((props.now ?? Date.now()) / 1000);
  const offset = props.timeZone ? localOffset(props.timeZone, now) : 0;
  const unit = tile.unit ?? TIDE_DEFAULTS.unit;
  const hour12 = tile.hour12 ?? TIDE_DEFAULTS.hour12;
  const { series, extremes } = tideSeries(tide);
  const level = tideLevelAt(series, now);
  const rising = level === null ? null : tideRising(series, extremes, now);
  const rows = level === null ? [] : tideRows(tile, extremes, now, offset, fit.long);
  const avail = Math.max(0, H - line);
  const tri = Math.max(6, Math.floor(small / 2));
  const nowText = level === null ? '' : tideHeight(level, unit);
  const nowW = measure('-88.8 ft', small);

  // The curve from TIDE_WINDOW back to ahead, scaled to the range of what it shows.
  const from = now - TIDE_WINDOW.backHours * 3600;
  const to = now + TIDE_WINDOW.aheadHours * 3600;
  // The keel (ADR-0058), from the depth under it now, while the boat is still.
  const num = (path: string | undefined) => {
    const v = path ? props.values?.get(path) : undefined;
    return typeof v === 'number' && Number.isFinite(v) ? v : null;
  };
  const depth = num(tile.depth);
  const keelAt = depth === null ? null : tideKeel(series, extremes, now, to, depth);
  const keel = tideKeelShown(keelAt, tile.shallow ?? TIDE_KEEL.shallow, num(tile.speed)) ? keelAt : null;
  const range =
    fit.plot > 0 && level !== null ? tideRange(series, extremes, from, to, keel?.level) : null;
  const top = line;
  const pad = fit.labels ? line : 3;
  const px = (t: number) => ((t - from) / (to - from)) * (W - 1);
  const py = (v: number) =>
    range ? top + pad + (1 - (v - range.lo) / (range.hi - range.lo)) * (fit.plot - 2 * pad) : 0;
  const curve: [number, number][] = [];
  if (range) {
    for (let t = from; t <= to; t += Math.max(60, Math.floor((to - from) / W) * 2)) {
      const v = tideLevelAt(series, t);
      if (v !== null) curve.push([px(t), py(v)]);
    }
  }
  const nowX = px(now);
  const path = (pts: [number, number][]) => pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x} ${y}`).join('');
  const past = curve.filter(([x]) => x <= nowX);
  const ahead = curve.filter(([x]) => x >= nowX);
  const bottom = top + fit.plot;
  const keelY = keel && range ? py(keel.level) : null;
  // Water down to the seabed when the keel is shown.
  const floor = keelY ?? bottom;
  const water = (pts: [number, number][]) =>
    pts.length > 1 ? `${path(pts)}L${pts[pts.length - 1]![0]} ${floor}L${pts[0]![0]} ${floor}Z` : '';
  const keelColor = keel?.dry !== null && keel ? 'var(--zone-alarm)' : 'var(--zone-warn)';
  const rowsY = fit.plot > 0 ? top + fit.plot : top + Math.max(0, (avail - fit.rows * line) / 2);
  const shownRows =
    fit.plot === 0 && fit.rows === 1
      ? [rows.join('  ')]
      : rows.slice(0, fit.oneRow ? 2 : fit.rows); // one row holds both side by side

  return (
    <span className="tile-graphic weather-preview" data-testid={`tide-${tile.id}`}>
      <svg viewBox={`0 0 ${W} ${H}`}>
        <text x={0} y={small / 2} fontSize={size} className="weather-muted">
          {elide(
            tideCaption(tile.label ?? '', real ? tide.station : undefined, false),
            Math.max(10, W - tri - 8 - nowW),
            small,
          )}
        </text>
        <text x={W - tri - 4} y={small / 2} fontSize={size} textAnchor="end"
          className="weather-text"
          data-testid="tide-now"
        >
          {nowText}
        </text>
        {rising !== null && (
          <path
            d={
              rising
                ? `M${W - tri} ${small / 2 + tri / 2}h${tri}l${-tri / 2} ${-tri}Z`
                : `M${W - tri} ${small / 2 - tri / 2}h${tri}l${-tri / 2} ${tri}Z`
            }
            fill="var(--tile-accent)"
            data-testid="tide-trend"
            data-rising={rising}
          />
        )}
        {level === null && (
          <text x={W / 2} y={line + avail / 2} fontSize={size} textAnchor="middle" className="weather-muted">
            No tide
          </text>
        )}
        {range && (
          <g data-testid="tide-curve">
            <path d={water(past)} fill="var(--tile-accent)" opacity={0.2} />
            <path d={water(ahead)} fill="var(--tile-accent)" opacity={0.4} />
            <path d={path(past)} fill="none" stroke="var(--tile-muted)" strokeWidth={2} />
            <path d={path(ahead)} fill="none" stroke="var(--tile-accent)" strokeWidth={2} />
            {keel && keelY !== null && (
              <g data-testid="tide-keel" data-dry={keel.dry !== null}>
                <rect x={0} y={keelY} width={W} height={bottom - keelY} fill="var(--tile-muted)" opacity={0.5} />
                <clipPath id={`tide-bed-${tile.id}`}>
                  <rect x={0} y={keelY} width={W} height={bottom - keelY} />
                </clipPath>
                <path
                  d={path(curve)}
                  fill="none"
                  stroke="var(--zone-alarm)"
                  strokeWidth={2}
                  clipPath={`url(#tide-bed-${tile.id})`}
                />
                <line x1={0} x2={W} y1={keelY} y2={keelY} stroke={keelColor} strokeWidth={2} />
                {fit.labels && (
                  <text
                    x={4}
                    y={keelY + 2 + small <= bottom ? keelY + 2 + small / 2 : keelY - 2 - small / 2}
                    fontSize={size}
                    fill={keel.dry !== null ? keelColor : undefined}
                    className={keel.dry !== null ? undefined : 'weather-text'}
                    data-testid="tide-keel-text"
                  >
                    {tideKeelText(keel, now, offset, hour12, unit)}
                  </text>
                )}
              </g>
            )}
            <line
              x1={nowX}
              x2={nowX}
              y1={top}
              y2={bottom}
              stroke="var(--tile-text)"
              strokeDasharray="3 3"
              strokeWidth={1}
            />
            {level !== null && <circle cx={nowX} cy={py(level)} r={4} fill="var(--tile-text)" />}
            {fit.labels &&
              extremes
                .filter((e) => e.time >= from && e.time <= to)
                .map((e) => {
                  const text = tideTime(e.time, offset, hour12);
                  const tw = measure(text, small);
                  const cx = Math.min(W - tw / 2, Math.max(tw / 2, px(e.time)));
                  const my = py(e.level);
                  return (
                    <text
                      key={e.time}
                      x={cx}
                      y={e.high ? my - 3 - small / 2 : my + 4 + small / 2}
                      fontSize={size}
                      textAnchor="middle"
                      className={e.high ? 'weather-muted' : 'weather-text'}
                    >
                      {text}
                    </text>
                  );
                })}
          </g>
        )}
        {shownRows.map((r, i) => {
          const half = fit.oneRow && shownRows.length > 1;
          return (
            <text
              key={i}
              x={half && i === 1 ? W : 0}
              textAnchor={half && i === 1 ? 'end' : 'start'}
              y={rowsY + 1 + (half ? 0 : i * line) + small / 2}
              fontSize={size}
              className="weather-text"
              data-testid={`tide-row-${i}`}
            >
              {elide(r, half ? Math.floor(W / 2) : W, small)}
            </text>
          );
        })}
      </svg>
    </span>
  );
}

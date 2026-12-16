// Forecast tile preview (ADR-0055): drawn in the display's pixels as widget_forecast.cpp draws it,
// with the layout forecastFit() gives, the text forecast.ts writes and the weather icons.
import {
  DEFAULT_FONT_LINE_HEIGHTS,
  FORECAST_DEFAULTS,
  FORECAST_FIT,
  forecastDateDays,
  forecastArrowDegrees,
  forecastFit,
  forecastRain,
  forecastTemps,
  forecastWeekday,
  forecastWind,
  localOffset,
  UNITS,
  WEATHER_ICONS,
  type Forecast,
  type ForecastDay,
  type ForecastTile,
} from '@esphelm/schema';
import { formatValue } from '../format';
import { useServerForecast } from '../serverForecast';
import { elide, LINE_PER_SIZE, measure, useDisplayFont } from './Previews';

const GAP = 6;
const ARROW_GAP = 3;

/** The days a tile shows on local day `today` (days before it skipped), at most `count`. */
export function forecastShown(forecast: Forecast, today: number, count: number): ForecastDay[] {
  return forecast.days
    .filter((d) => {
      const n = forecastDateDays(d.date);
      return n === null || n >= today;
    })
    .slice(0, count);
}

/**
 * What a day's lines say on a tile (widget_forecast.cpp). The wind comes in forms: 0 "12-18 kn",
 * 1 "12-18", 2 "12"; the tile picks one for all its days.
 */
export function forecastTexts(
  tile: ForecastTile,
  day: ForecastDay,
  today: number | null,
  windForm = 0,
) {
  const t = tile.temperatureUnit ?? FORECAST_DEFAULTS.temperatureUnit;
  const w = tile.windUnit ?? FORECAST_DEFAULTS.windUnit;
  const show = tile.show ?? FORECAST_DEFAULTS.show;
  const num = (si: number | undefined, unit: typeof t | typeof w) =>
    si === undefined ? '' : formatValue(si, unit, 0);
  return {
    day: forecastWeekday(day.date, today),
    temps: forecastTemps(num(day.high, t), num(day.low, t), UNITS[t].label),
    third:
      show === 'wind'
        ? windForm >= 2
          ? num(day.wind, w)
          : forecastWind(num(day.wind, w), num(day.gust, w), windForm === 0 ? UNITS[w].label : '')
        : show === 'rain'
          ? forecastRain(day.rain)
          : '',
  };
}

export function ForecastPreview(props: {
  tile: ForecastTile;
  box: { width: number; height: number };
  fontLines?: readonly number[];
  /** The layout's time zone (POSIX rule); UTC without one, as on the display. */
  timeZone?: string;
  now?: number;
}) {
  useDisplayFont();
  const { tile } = props;
  const { forecast } = useServerForecast();
  const W = Math.max(1, props.box.width);
  const H = Math.max(1, props.box.height);
  const ladder = props.fontLines ?? DEFAULT_FONT_LINE_HEIGHTS;
  const small = Math.min(...ladder);
  const line = small + 2;
  const header = tile.label ? line : 0;
  const days = tile.days ?? FORECAST_DEFAULTS.days;
  const show = tile.show ?? FORECAST_DEFAULTS.show;
  const fitted = forecastFit(W, H, line, header, days, show !== 'none');
  // A row gives the weekday and the temperatures their width first; the icon gets what is left.
  const arrowSide = Math.max(8, Math.floor((small * 3) / 4));
  const dayW = measure('Today', small) + GAP;
  const tempsW = measure('88°/8°', small) + GAP;
  const rowIcon = (() => {
    if (!fitted.vertical || fitted.icon <= 0) return fitted.icon;
    const room =
      W - dayW - tempsW - (fitted.third ? measure('88 kn', small) + arrowSide + ARROW_GAP : 0) - GAP;
    const icon = Math.min(fitted.icon, room);
    return icon < FORECAST_FIT.minIcon ? 0 : icon;
  })();
  const fit = { ...fitted, icon: rowIcon };
  const utc = Math.floor((props.now ?? Date.now()) / 1000);
  const today = Math.floor((utc + (props.timeZone ? localOffset(props.timeZone, utc) : 0)) / 86400);
  const shown = forecastShown(forecast, today, fit.count);
  const size = (l: number) => l / LINE_PER_SIZE;
  const avail = Math.max(0, H - header);

  const icon = (day: ForecastDay, x: number, y: number) => {
    const shape = day.icon && fit.icon > 0 ? WEATHER_ICONS[day.icon] : undefined;
    if (!shape) return null;
    const d = shape
      .map((c) => {
        const pts: string[] = [];
        for (let i = 0; i + 1 < c.length; i += 2)
          pts.push(`${x + c[i]! * fit.icon} ${y + c[i + 1]! * fit.icon}`);
        return `M${pts.join('L')}Z`;
      })
      .join('');
    return <path d={d} fillRule="nonzero" className="weather-text" />;
  };

  // The third line's width: a row's after the temperatures, a column's.
  const thirdW = fit.vertical
    ? Math.max(10, W - dayW - (fit.icon > 0 ? fit.icon + GAP : 0) - tempsW)
    : Math.floor(W / Math.max(1, fit.count)) - 2;
  // Columns too narrow for the arrow and "88-88 kn" on one line put the arrow on its own line
  // above the text when the tile has a line to spare, so the gust stays.
  const windLines =
    !fit.vertical &&
    fit.third &&
    show === 'wind' &&
    measure('88-88 kn', small) + arrowSide + ARROW_GAP > thirdW &&
    avail - (4 * line + fit.icon) >= 0
      ? 2
      : 1;
  const windWidth = (day: ForecastDay, text: string) =>
    measure(text, small) +
    (windLines === 1 && forecastArrowDegrees(day.dir) !== null ? arrowSide + ARROW_GAP : 0);
  // Narrow days drop the wind's unit, then the gust: one form for every day shown.
  let windForm = 0;
  if (show === 'wind')
    for (const day of shown)
      while (windForm < 2 && windWidth(day, forecastTexts(tile, day, today, windForm).third) > thirdW)
        windForm++;

  /**
   * The wind: an arrow the way it blows, then its text; centred, or ending at `x`. With two lines
   * the arrow is centred on `arrowY` and the text under it.
   */
  const wind = (
    day: ForecastDay,
    text: string,
    x: number,
    width: number,
    y: number,
    anchor: 'middle' | 'end',
    arrowY = y,
  ) => {
    if (show !== 'wind') {
      return (
        <text x={x} y={y} fontSize={size(small)} textAnchor={anchor} className="weather-muted">
          {elide(text, width, small)}
        </text>
      );
    }
    const deg = text ? forecastArrowDegrees(day.dir) : null;
    const tw = Math.min(width, measure(text, small) + 2);
    const own = windLines === 2;
    const group = own ? tw : Math.min(width, tw + (deg === null ? 0 : arrowSide + ARROW_GAP));
    const gx = anchor === 'end' ? x - group : x - group / 2;
    const ax = own ? x - arrowSide / 2 : gx;
    const r = arrowSide / 2;
    return (
      <g data-testid="forecast-wind">
        {deg !== null && (
          <g
            transform={`translate(${ax + r} ${own ? arrowY : y}) rotate(${deg})`}
            className="weather-muted"
            data-testid="forecast-arrow"
            data-degrees={deg}
          >
            <line x1={0} y1={r} x2={0} y2={-r * 0.3} strokeWidth={Math.max(2, r / 4)} stroke="var(--tile-muted)" />
            <path d={`M0 ${-r}L${r * 0.6} ${-r * 0.1}L${-r * 0.6} ${-r * 0.1}Z`} />
          </g>
        )}
        <text x={gx + group - tw} y={y} fontSize={size(small)} className="weather-muted">
          {elide(text, tw, small)}
        </text>
      </g>
    );
  };

  return (
    <span className="tile-graphic weather-preview" data-testid={`forecast-${tile.id}`}>
      <svg viewBox={`0 0 ${W} ${H}`}>
        {tile.label && (
          <text x={0} y={small / 2} fontSize={size(small)} className="weather-muted">
            {elide(tile.label, W, small)}
          </text>
        )}
        {shown.length === 0 && (
          <text
            x={W / 2}
            y={header + avail / 2}
            fontSize={size(small)}
            textAnchor="middle"
            className="weather-muted"
          >
            No forecast
          </text>
        )}
        {shown.map((day, i) => {
          const t = forecastTexts(tile, day, today, windForm);
          if (fit.vertical) {
            const row = Math.floor(avail / fit.count);
            const mid = header + i * row + row / 2;
            const textX = dayW + (fit.icon > 0 ? fit.icon + GAP : 0);
            const rest = Math.max(10, W - textX);
            const temps = fit.third ? Math.min(tempsW, rest) : rest;
            return (
              <g key={day.date} data-testid={`forecast-day-${i}`}>
                <text x={0} y={mid} fontSize={size(small)} className="weather-text">
                  {t.day}
                </text>
                {icon(day, dayW, mid - fit.icon / 2)}
                <text
                  x={fit.third ? textX : W}
                  y={mid}
                  fontSize={size(small)}
                  textAnchor={fit.third ? 'start' : 'end'}
                  className="weather-text"
                >
                  {elide(t.temps, temps, small)}
                </text>
                {fit.third && wind(day, t.third, W, rest - temps, mid, 'end')}
              </g>
            );
          }
          const column = Math.floor(W / fit.count);
          const cx = i * column + column / 2;
          const lines = 2 + (fit.third ? windLines : 0);
          let y = header + Math.max(0, Math.floor((avail - lines * line - fit.icon) / 2));
          const dayY = y + small / 2;
          y += line;
          const iconY = y;
          y += fit.icon;
          const tempsY = y + small / 2;
          y += line;
          const arrowY = y + small / 2;
          if (windLines === 2) y += line;
          const thirdY = y + small / 2;
          return (
            <g key={day.date} data-testid={`forecast-day-${i}`}>
              <text x={cx} y={dayY} fontSize={size(small)} textAnchor="middle" className="weather-text">
                {elide(t.day, column - 2, small)}
              </text>
              {icon(day, cx - fit.icon / 2, iconY)}
              <text x={cx} y={tempsY} fontSize={size(small)} textAnchor="middle" className="weather-text">
                {elide(t.temps, column - 2, small)}
              </text>
              {fit.third && wind(day, t.third, cx, column - 2, thirdY, 'middle', arrowY)}
            </g>
          );
        })}
      </svg>
    </span>
  );
}

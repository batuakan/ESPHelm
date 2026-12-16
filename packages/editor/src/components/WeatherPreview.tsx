// Weather tile preview (ADR-0054): drawn in the display's pixels as widget_weather.cpp draws it,
// with the rows weatherRows() keeps, the text weather.ts writes and the icons it flattens.
import {
  compassPoint,
  DEFAULT_FONT_LINE_HEIGHTS,
  UNITS,
  WEATHER_FIT,
  WEATHER_ICONS,
  weatherDescription,
  weatherIcon,
  weatherLowHigh,
  weatherRows,
  weatherWind,
  type DataItem,
  type WeatherTile,
} from '@esphelm/schema';
import { formatValue } from '../format';
import { elide, LINE_PER_SIZE, measure, useDisplayFont } from './Previews';

const unitLabel = (item: DataItem | undefined) => (item?.unit ? UNITS[item.unit].label : '');
const suffix = (item: DataItem | undefined) => (unitLabel(item) ? ` ${unitLabel(item)}` : '');

/** A value's number as the display formats it; "" when the server has none. */
function number(item: DataItem | undefined, values: Map<string, unknown>): string {
  const v = item?.path ? values.get(item.path) : undefined;
  return typeof v === 'number' && Number.isFinite(v) ? formatValue(v, item?.unit, item?.decimals) : '';
}

/** What a weather tile shows for these values (widget_weather.cpp). */
export function weatherTexts(tile: WeatherTile, values: Map<string, unknown>) {
  const temp = number(tile.temperature, values);
  const unit = unitLabel(tile.low) || unitLabel(tile.high);
  const speed = number(tile.wind, values);
  return {
    icon: tile.conditionPath ? weatherIcon(values.get(tile.conditionPath)) : null,
    temperature: temp ? `${temp}${suffix(tile.temperature)}` : '--',
    description: tile.descriptionPath ? weatherDescription(values.get(tile.descriptionPath)) : '',
    lowHigh: weatherLowHigh(number(tile.low, values), number(tile.high, values), unit),
    wind: weatherWind(
      speed || '--',
      unitLabel(tile.wind),
      tile.windDirectionPath ? compassPoint(values.get(tile.windDirectionPath)) : '',
      number(tile.gust, values),
    ),
    details: (tile.details ?? []).map((d) => {
      const n = number(d, values);
      return { label: d.label ?? '', value: n ? `${n}${suffix(d)}` : '--' };
    }),
  };
}

/** The largest font of line height at most `h` in which `text` is at most `w` wide (fit_font). */
function fitLine(ladder: readonly number[], text: string, w: number, h: number): number {
  const sorted = [...ladder].sort((x, y) => x - y);
  for (let i = sorted.length - 1; i >= 0; i--) {
    const l = sorted[i]!;
    if (l <= h && measure(text, l) <= w) return l;
  }
  return sorted[0] ?? 26;
}

export function WeatherPreview(props: {
  tile: WeatherTile;
  values: Map<string, unknown>;
  box: { width: number; height: number };
  fontLines?: readonly number[];
}) {
  useDisplayFont();
  const { tile } = props;
  const W = Math.max(1, props.box.width);
  const H = Math.max(1, props.box.height);
  const ladder = props.fontLines ?? DEFAULT_FONT_LINE_HEIGHTS;
  const small = Math.min(...ladder);
  const line = small + 2;
  const t = weatherTexts(tile, props.values);
  const header = tile.label ? line : 0;
  // Rows in priority order (widget_weather.cpp), then shown in reading order.
  type Row = { key: string; left?: string; right?: string; center?: string };
  const byPriority: Row[] = [];
  if (tile.wind) byPriority.push({ key: 'wind', center: t.wind });
  if (tile.descriptionPath) byPriority.push({ key: 'description', center: t.description });
  if (tile.low || tile.high) byPriority.push({ key: 'lowHigh', center: t.lowHigh });
  t.details.forEach((d, i) => byPriority.push({ key: `detail-${i}`, left: d.label, right: d.value }));
  const kept = byPriority.slice(0, weatherRows(H, line, header, byPriority.length));
  const order = ['description', 'lowHigh', 'wind'];
  const rows = [
    ...order.map((k) => kept.find((r) => r.key === k)).filter((r): r is Row => !!r),
    ...kept.filter((r) => r.key.startsWith('detail-')),
  ];
  const mainH = Math.max(0, H - header - kept.length * line);
  const hasIcon = !!tile.conditionPath;
  const side = hasIcon
    ? Math.max(0, Math.min(mainH, tile.temperature ? Math.floor((W * WEATHER_FIT.iconPercent) / 100) : W))
    : 0;
  const iconX = tile.temperature ? 0 : (W - side) / 2;
  const iconY = header + (mainH - side) / 2;
  const tw = Math.max(0, W - (hasIcon ? side + 6 : 0));
  const sample = `88${tile.temperature?.decimals ? `.${'8'.repeat(tile.temperature.decimals)}` : ''}${suffix(tile.temperature)}`;
  const tl = fitLine(ladder, sample, tw, mainH);
  const size = (l: number) => l / LINE_PER_SIZE;
  const shape = t.icon ? WEATHER_ICONS[t.icon] : undefined;
  const d = shape
    ?.map((c) => {
      const pts: string[] = [];
      for (let i = 0; i + 1 < c.length; i += 2)
        pts.push(`${iconX + c[i]! * side} ${iconY + c[i + 1]! * side}`);
      return `M${pts.join('L')}Z`;
    })
    .join('');
  return (
    <span className="tile-graphic weather-preview" data-testid={`weather-${tile.id}`}>
      <svg viewBox={`0 0 ${W} ${H}`}>
        {tile.label && (
          <text x={0} y={small / 2} fontSize={size(small)} className="weather-muted">
            {elide(tile.label, W, small)}
          </text>
        )}
        {d && side > 0 && <path d={d} fillRule="nonzero" className="weather-text" />}
        {tile.temperature && (
          <text
            x={W - tw / 2}
            y={header + mainH / 2}
            fontSize={size(tl)}
            textAnchor="middle"
            className={t.temperature === '--' ? 'weather-muted' : 'weather-text'}
          >
            {t.temperature}
          </text>
        )}
        {rows.map((r, i) => {
          const y = header + mainH + i * line + small / 2;
          return r.center !== undefined ? (
            <text key={r.key} x={W / 2} y={y} fontSize={size(small)} textAnchor="middle" className="weather-text">
              {elide(r.center, W, small)}
            </text>
          ) : (
            <g key={r.key}>
              <text x={0} y={y} fontSize={size(small)} className="weather-muted">
                {elide(r.left ?? '', W / 2, small)}
              </text>
              <text x={W} y={y} fontSize={size(small)} textAnchor="end" className="weather-text">
                {r.right}
              </text>
            </g>
          );
        })}
      </svg>
    </span>
  );
}

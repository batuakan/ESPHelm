// The hvac tile (ADR-0053) as the display draws it, for when the editor has no WebAssembly preview
// module for the display. The switch and buttons are drawings only: the editor never sends a PUT.
// Text from hvac.ts, which the firmware mirrors (esphelm_hvac.h).
import {
  hvacAdjusts,
  hvacModeTitle,
  hvacSetpointText,
  toDisplay,
  UNITS,
  type HvacTile,
} from '@esphelm/schema';
import { formatValue } from '../format';

export function HvacPreview(props: {
  tile: HvacTile;
  values: Map<string, unknown>;
  /** The tile is large enough for the switch and buttons (HVAC_FIT); else status only. */
  controls: boolean;
}) {
  const { tile, values } = props;
  const power = values.get(tile.powerPath);
  const powerText = typeof power === 'boolean' ? (power ? 'On' : 'Off') : '--';
  const mode = tile.mode ? values.get(tile.mode.path) : undefined;
  const modeValue = typeof mode === 'string' ? mode : null;
  const row = hvacAdjusts(!!tile.target, !!tile.level, tile.mode?.options, modeValue);
  const sp = row === 'target' ? tile.target : row === 'level' ? tile.level : undefined;
  const spRaw = sp ? values.get(sp.path) : undefined;
  const spText =
    sp && typeof spRaw === 'number' && Number.isFinite(spRaw)
      ? hvacSetpointText(sp.unit ? toDisplay(spRaw, sp.unit) : spRaw, sp)
      : '--';
  const caption = row === 'target' ? 'Target' : row === 'level' ? 'Level' : '';
  const temp = tile.temperature;
  const tempValue = temp ? values.get(temp.path) : undefined;
  const tempText = temp
    ? `${formatValue(tempValue, temp.unit, temp.decimals)}${temp.unit && typeof tempValue === 'number' ? ` ${UNITS[temp.unit].label}` : ''}`
    : '';
  const status = tile.statusPath ? values.get(tile.statusPath) : undefined;
  const sub = [temp?.label, typeof status === 'string' ? status.slice(0, 24) : undefined]
    .filter(Boolean)
    .join(' - ');
  return (
    <span
      className={`tile-graphic hvac ${props.controls ? 'hvac-controls' : 'hvac-status'}`}
      data-testid={`hvac-${tile.id}`}
    >
      <span className="hvac-power">
        <span className={`hvac-power-text ${power === true ? 'on' : ''}`}>{powerText}</span>
        {props.controls && <span className={`toggle ${power === true ? 'on' : ''}`} aria-hidden />}
      </span>
      {temp && <span className="hvac-temp">{tempText}</span>}
      {sub && <span className="hvac-sub">{sub}</span>}
      {props.controls && sp ? (
        <span className="hvac-row" aria-hidden>
          <span className="ap-btn">-</span>
          <span className="hvac-setpoint">
            <span className="hvac-caption">{caption}</span>
            <span className="hvac-value">{spText}</span>
          </span>
          <span className="ap-btn">+</span>
        </span>
      ) : (
        sp && <span className="hvac-sub">{`${caption} ${spText}`}</span>
      )}
      {props.controls && tile.mode && (
        <span className="ap-row hvac-modes" aria-hidden>
          {tile.mode.options.map((o) => (
            <span key={o.value} className={`ap-btn ${o.value === modeValue ? 'current' : ''}`}>
              {hvacModeTitle(o)}
            </span>
          ))}
        </span>
      )}
    </span>
  );
}

// Race timer preview (ADR-0063), the HTML fallback where no preview module draws the page
// (ADR-0048): the tile with signalk-racer's values from the server, with the texts race_values.h
// writes (race.ts). The countdown shows as signalk-racer last sent it (the display runs it on).
import {
  RACE_PATHS,
  burnText,
  countdownText,
  favouredText,
  lineTexts,
  raceCaption,
  type LineStatus,
  type RacePhase,
  type RaceTimerTile,
} from '@esphelm/schema';

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const isPosition = (v: unknown) =>
  typeof v === 'object' && v !== null && typeof (v as { latitude?: unknown }).latitude === 'number';

export function RacePreview(props: { tile: RaceTimerTile; values: Map<string, unknown> }) {
  const { values } = props;
  const unit = props.tile.distanceUnit ?? 'm';
  const tts = num(values.get(RACE_PATHS.timeToStart));
  const started = typeof values.get(RACE_PATHS.startTime) === 'string';
  const phase: RacePhase = !started ? 'idle' : tts !== null && tts > 0 ? 'counting' : 'racing';
  const heard = values.has(RACE_PATHS.timeToStart) || values.has(RACE_PATHS.startTime);
  const boat = isPosition(values.get(RACE_PATHS.startLineStb));
  const pin = isPosition(values.get(RACE_PATHS.startLinePort));
  const status: LineStatus = !heard
    ? 'no_racer'
    : !boat && !pin
      ? 'ping_both'
      : !boat
        ? 'ping_boat'
        : !pin
          ? 'ping_pin'
          : 'ok';
  const line = lineTexts(
    status,
    phase,
    num(values.get(RACE_PATHS.distanceStartline)),
    num(values.get(RACE_PATHS.timeToLine)),
    unit,
  );
  const off = heard ? '' : 'off';
  return (
    <div className="sailing-preview race-preview" data-testid="race-preview">
      <div className="sailing-caption">{raceCaption(phase)}</div>
      <div className="sailing-big">
        {countdownText(phase, phase === 'counting' && tts !== null ? tts * 1000 : null, tts)}
      </div>
      <div className="race-buttons">
        <span className={off}>{phase === 'idle' ? 'Start' : 'Sync'}</span>
        <span className={off}>-1</span>
        <span className={off}>+1</span>
        <span className={heard && phase !== 'idle' ? '' : 'off'}>Reset</span>
      </div>
      <div className="sailing-row">
        <span>{line.left}</span>
        <span className="sailing-right">{line.right}</span>
      </div>
      <div className="sailing-row muted">
        <span>Burn</span>
        <span className="sailing-right">
          {burnText(phase, num(values.get(RACE_PATHS.timeToBurn)))}
        </span>
      </div>
      <div className="sailing-row muted">
        <span>Favoured</span>
        <span className="sailing-right">
          {favouredText(status === 'ok' ? num(values.get(RACE_PATHS.stbLineBias)) : null, unit)}
        </span>
      </div>
      <div className="race-buttons">
        <span className={off}>Boat end</span>
        <span className={off}>Pin end</span>
      </div>
    </div>
  );
}

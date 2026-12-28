// Performance and tack tile previews (ADR-0062), the HTML fallback where no preview module draws
// the page (ADR-0048): the texts sailing_values.h writes, from sailing.ts, as rows of text.
import {
  PERFORMANCE_DEFAULTS,
  PERFORMANCE_ZONES,
  TACK_DEFAULTS,
  adviceTexts,
  afterText,
  angleText,
  distanceText,
  fallbackVmg,
  headingText,
  laylineLegs,
  percentText,
  polarPercent,
  speedText,
  steerHint,
  steerText,
  tackAdvice,
  tackCaption,
  tackHeadings,
  UNITS,
  valueZoneState,
  type PerformanceTile,
  type TackTile,
  type ValueZone,
} from '@esphelm/schema';

const num = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null;
const DEG = 180 / Math.PI;

/** What a performance tile shows for these values (PerformanceValues in sailing_values.h). */
export function performanceTexts(tile: PerformanceTile, values: Map<string, unknown>) {
  const c = { ...PERFORMANCE_DEFAULTS, ...tile.config };
  const unit = tile.speedUnit ?? 'kn';
  const get = (p: string) => num(values.get(p));
  const speed = get(c.speed);
  const twa = get(c.trueWindAngle);
  const target = get(c.targetAngle);
  const p = polarPercent(get(c.ratio), speed, get(c.polarSpeed));
  let vmg = get(c.vmg);
  if (vmg === null && speed !== null && twa !== null) vmg = fallbackVmg(speed, twa);
  const tgt = (si: number | null) =>
    si === null ? UNITS[unit].label : `tgt ${speedText(si, unit)} ${UNITS[unit].label}`;
  const zones: readonly ValueZone[] = tile.zones?.length ? tile.zones : PERFORMANCE_ZONES;
  return {
    caption: tile.label || 'Polar',
    live: p !== null,
    fraction: p === null ? 0 : Math.min(1, Math.max(0, p / 100)),
    zone: p === null ? undefined : valueZoneState(p, zones),
    percent: percentText(p),
    speed: `STW ${speedText(speed, unit)}`,
    speedTarget: tgt(get(c.targetSpeed)),
    vmg: `VMG ${speedText(vmg, unit)}`,
    vmgTarget: tgt(get(c.targetVmg)),
    angle: `TWA ${angleText(twa === null ? null : twa * DEG)}`,
    angleTarget: target === null ? '' : `tgt ${angleText(target * DEG)}`,
    hint: steerText(steerHint(twa === null ? null : twa * DEG, target === null ? null : target * DEG)),
  };
}

/** What a tack tile shows for these values (TackValues in sailing_values.h). */
export function tackTexts(tile: TackTile, values: Map<string, unknown>) {
  const c = { ...TACK_DEFAULTS, ...tile.config };
  const unit = tile.distanceUnit ?? 'nmi';
  const get = (p: string) => num(values.get(p));
  const hdg = get(c.heading);
  const twd = get(c.trueDirection);
  const none = { advice: '', adviceRight: '', after: '', mark: '', markBearing: '', now: false };
  if (hdg === null || twd === null)
    return { caption: 'After tack', heading: '--', live: false, ...none, advice: '--' };
  const beat = get(c.beatAngle);
  const gybe = get(c.gybeAngle);
  const h = tackHeadings(
    twd * DEG,
    hdg * DEG,
    beat === null ? undefined : beat * DEG,
    gybe === null ? undefined : gybe * DEG,
    { beat: c.fixedBeat, gybe: c.fixedGybe },
  );
  const base = { caption: tackCaption(h.upwind), heading: headingText(h.next), live: true };
  const brg = get(c.waypointBearing);
  const dist = get(c.waypointDistance);
  if (brg === null || dist === null || !(dist > 0))
    return { ...base, ...none, advice: 'No waypoint' };
  const advice = tackAdvice(laylineLegs(brg * DEG, dist, h.current, h.next), get(c.speedOverGround));
  const a = adviceTexts(advice, h.upwind, unit);
  return {
    ...base,
    advice: a.left,
    adviceRight: a.right,
    after: afterText(advice, h.starboard, unit),
    mark: `Mark ${distanceText(dist, unit)}`,
    markBearing: headingText(brg * DEG),
    now: advice.state === 'now',
  };
}

function Row(props: { left: string; right?: string; className?: string }) {
  return (
    <div className={`sailing-row ${props.className ?? ''}`}>
      <span>{props.left}</span>
      {props.right ? <span className="sailing-right">{props.right}</span> : null}
    </div>
  );
}

export function PerformancePreview(props: { tile: PerformanceTile; values: Map<string, unknown> }) {
  const t = performanceTexts(props.tile, props.values);
  return (
    <div className="sailing-preview" data-testid="performance-preview">
      <div className="sailing-caption">{t.caption}</div>
      <div className={`sailing-big ${t.live ? '' : 'stale'}`}>{t.percent}</div>
      <div className="sailing-bar">
        <div
          className={`sailing-fill zone-${t.zone ?? 'normal'}`}
          style={{ width: `${Math.round(t.fraction * 100)}%` }}
        />
      </div>
      <Row left={t.speed} right={t.speedTarget} />
      <Row left={t.vmg} right={t.vmgTarget} />
      <Row left={t.angle} right={t.angleTarget} />
      <div className="sailing-hint">{t.hint}</div>
    </div>
  );
}

export function TackPreview(props: { tile: TackTile; values: Map<string, unknown> }) {
  const t = tackTexts(props.tile, props.values);
  return (
    <div className="sailing-preview" data-testid="tack-preview">
      <div className="sailing-caption">{t.caption}</div>
      <div className={`sailing-big ${t.live ? '' : 'stale'}`}>{t.heading}</div>
      <Row left={t.advice} right={t.adviceRight} className={t.now ? 'sailing-now' : ''} />
      {t.after ? <Row left={t.after} className="muted" /> : null}
      {t.mark ? <Row left={t.mark} right={t.markBearing} className="muted" /> : null}
    </div>
  );
}

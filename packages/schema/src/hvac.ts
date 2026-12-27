/**
 * Hvac tile arithmetic and text (ADR-0053), the one definition shared by the editor preview and the
 * firmware (firmware/components/esphelm_runtime/esphelm_hvac.h mirrors it;
 * fixtures/hvac.cases.json proves they agree).
 */
import type { HvacAdjusts, HvacMode, HvacSetpoint } from './tiles.js';
import { UNITS } from './generated/units.js';

/** One step of a setpoint. */
export function hvacStepSize(sp: Pick<HvacSetpoint, 'step'>): number {
  return sp.step ?? 1;
}

/** Decimals a setpoint shows: its own, else as many as its step needs (1, 0.5, 0.25: 0, 1, 2). */
export function hvacDecimals(sp: Pick<HvacSetpoint, 'step' | 'decimals'>): number {
  if (sp.decimals !== undefined) return sp.decimals;
  const step = hvacStepSize(sp);
  for (let d = 0; d < 3; d++) {
    const scaled = step * 10 ** d;
    if (Math.abs(scaled - Math.floor(scaled + 0.5)) < 1e-9) return d;
  }
  return 3;
}

/**
 * `value` moved `delta` steps (−1 or +1), on the step grid from `min`, kept within min..max and
 * rounded to the setpoint's decimals (so 0.1 steps don't drift).
 */
export function hvacStep(
  value: number,
  delta: number,
  sp: Pick<HvacSetpoint, 'min' | 'max' | 'step' | 'decimals'>,
): number {
  const step = hvacStepSize(sp);
  const clamp = (v: number) => Math.min(sp.max, Math.max(sp.min, v));
  const moved = clamp(value + delta * step);
  const snapped = clamp(sp.min + Math.floor((moved - sp.min) / step + 0.5) * step);
  const f = 10 ** hvacDecimals(sp);
  return Math.floor(snapped * f + 0.5) / f;
}

/**
 * The − / + row a tile shows: the current mode's (an unknown mode value, or no mode yet, falls
 * back), else the target if the tile has one, else the level, else none. A row whose setpoint the
 * tile lacks is none.
 */
export function hvacAdjusts(
  hasTarget: boolean,
  hasLevel: boolean,
  options: readonly Pick<HvacMode, 'value' | 'adjusts'>[] | undefined,
  mode: string | null | undefined,
): HvacAdjusts {
  const picked = options?.find((o) => o.value === mode)?.adjusts;
  const want: HvacAdjusts = picked ?? (hasTarget ? 'target' : hasLevel ? 'level' : 'none');
  if (want === 'target' && !hasTarget) return 'none';
  if (want === 'level' && !hasLevel) return 'none';
  return want;
}

/**
 * A setpoint's text: "22 °C", "21.5 °C", "5"; with its unit's label when it has a unit. Rounded
 * half up first, the same on the display (printf alone rounds 22.5 to "22").
 */
export function hvacSetpointText(
  value: number,
  sp: Pick<HvacSetpoint, 'unit' | 'step' | 'decimals'>,
): string {
  const d = hvacDecimals(sp);
  const f = 10 ** d;
  const text = (Math.floor(value * f + 0.5) / f).toFixed(d);
  const label = sp.unit ? UNITS[sp.unit].label : '';
  return label ? `${text} ${label}` : text;
}

/** A mode's button text: its label, else its value with a capital first letter. */
export function hvacModeTitle(mode: Pick<HvacMode, 'value' | 'label'>): string {
  if (mode.label) return mode.label;
  return mode.value.charAt(0).toUpperCase() + mode.value.slice(1);
}

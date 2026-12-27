import { describe, expect, it } from 'vitest';
import {
  hvacAdjusts,
  hvacDecimals,
  hvacModeTitle,
  hvacSetpointText,
  hvacStep,
} from '../src/hvac.js';
import { isUnitId } from '../src/index.js';
import { HVAC_CASES } from './fixtures.js';

const opt = <T>(v: T | null) => v ?? undefined;

describe('hvac tile arithmetic (ADR-0053)', () => {
  for (const c of HVAC_CASES.decimals)
    it(`step ${c.step} decimals ${c.decimals} shows ${c.expected} decimals`, () =>
      expect(hvacDecimals({ step: opt(c.step), decimals: opt(c.decimals) })).toBe(c.expected));
  for (const c of HVAC_CASES.steps)
    it(`${c.value} ${c.delta > 0 ? '+' : '-'} on ${c.min}..${c.max} step ${c.step} is ${c.expected}`, () =>
      expect(
        hvacStep(c.value, c.delta, {
          min: c.min,
          max: c.max,
          step: opt(c.step),
          decimals: opt(c.decimals),
        }),
      ).toBe(c.expected));
  for (const c of HVAC_CASES.adjusts)
    it(`mode ${c.mode} adjusts ${c.expected}`, () =>
      expect(hvacAdjusts(c.hasTarget, c.hasLevel, opt(c.options), c.mode)).toBe(c.expected));
});

describe('hvac tile text (ADR-0053)', () => {
  for (const c of HVAC_CASES.text)
    it(`${c.value} ${c.unit} is "${c.expected}"`, () => {
      const unit = c.unit !== null && isUnitId(c.unit) ? c.unit : undefined;
      expect(
        hvacSetpointText(c.value, { unit, step: opt(c.step), decimals: opt(c.decimals) }),
      ).toBe(c.expected);
    });
  for (const c of HVAC_CASES.titles)
    it(`mode ${c.value} is "${c.expected}"`, () =>
      expect(hvacModeTitle({ value: c.value, label: opt(c.label) })).toBe(c.expected));
});

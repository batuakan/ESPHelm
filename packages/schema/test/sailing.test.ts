// Performance and tack tiles (ADR-0062): sailing.ts must reproduce fixtures/sailing.cases.json,
// as esphelm_sailing.h must (sailing.cpp.test.ts).
import { describe, expect, it } from 'vitest';
import {
  PERFORMANCE_DROP,
  TACK_DROP,
  adviceTexts,
  afterText,
  angleText,
  distanceText,
  fallbackVmg,
  headingText,
  laylineLegs,
  percentText,
  polarPercent,
  sailingRows,
  speedText,
  steerHint,
  steerText,
  tackAdvice,
  tackCaption,
  tackHeadings,
} from '../src/index.js';
import { SAILING_CASES as C } from './fixtures.js';

describe('performance tile', () => {
  it('works out the polar %', () => {
    for (const c of C.polarPercent) {
      const p = polarPercent(c.ratio, c.speed, c.polarSpeed);
      if (c.expected === null) expect(p).toBeNull();
      else expect(p).toBeCloseTo(c.expected, 6);
      expect(percentText(p)).toBe(c.text);
    }
  });
  it('hints which way to steer', () => {
    for (const c of C.steerHint) {
      expect(steerHint(c.twa, c.target), JSON.stringify(c)).toBe(c.expected);
      expect(steerText(steerHint(c.twa, c.target))).toBe(c.text);
    }
  });
  it('falls back to a VMG from speed and angle', () => {
    for (const c of C.fallbackVmg) expect(fallbackVmg(c.speed, c.twa)).toBeCloseTo(c.expected, 6);
  });
  it('formats speeds and angles', () => {
    for (const c of C.speedText) expect(speedText(c.si, c.unit)).toBe(c.expected);
    for (const c of C.angleText) expect(angleText(c.deg)).toBe(c.expected);
  });
});

describe('tack tile', () => {
  it('finds the headings on both tacks', () => {
    for (const c of C.tackHeadings) {
      const h = tackHeadings(c.twd, c.heading, c.beat ?? undefined, c.gybe ?? undefined);
      expect(h.upwind).toBe(c.expected.upwind);
      expect(h.starboard).toBe(c.expected.starboard);
      expect(h.angle).toBeCloseTo(c.expected.angle, 6);
      expect(h.current).toBeCloseTo(c.expected.current, 6);
      expect(h.next).toBeCloseTo(c.expected.next, 6);
    }
  });
  it('splits the way to the mark along both tacks', () => {
    for (const c of C.laylineLegs) {
      const l = laylineLegs(c.bearing, c.distance, c.current, c.next);
      expect(l.a).toBeCloseTo(c.expected.a, 4);
      expect(l.b).toBeCloseTo(c.expected.b, 4);
    }
  });
  it('a mark on the layline means tacking now', () => {
    const legs = laylineLegs(42, 1852, 318, 42);
    expect(tackAdvice(legs, 3).state).toBe('now');
  });
  it('advises', () => {
    for (const c of C.tackAdvice) {
      const a = tackAdvice({ a: c.a, b: c.b }, c.sog);
      expect(a.state, JSON.stringify(c)).toBe(c.expected.state);
      expect(a.toLayline).toBe(c.expected.toLayline);
      expect(a.after).toBe(c.expected.after);
      if (c.expected.seconds === null) expect(a.seconds).toBeNull();
      else expect(a.seconds).toBeCloseTo(c.expected.seconds, 6);
    }
  });
  it('says it in text', () => {
    for (const c of C.headingText) expect(headingText(c.deg)).toBe(c.expected);
    for (const c of C.distanceText) expect(distanceText(c.m, c.unit)).toBe(c.expected);
    for (const c of C.texts) {
      expect(tackCaption(c.upwind)).toBe(c.caption);
      expect(adviceTexts(c.advice, c.upwind, c.unit)).toEqual(c.advice_texts);
      expect(afterText(c.advice, c.starboard, c.unit)).toBe(c.after);
    }
  });
});

describe('rows', () => {
  it('drops rows while the big value is short of room', () => {
    for (const c of C.rows) {
      const drop = c.tile === 'performance' ? PERFORMANCE_DROP : TACK_DROP;
      expect(sailingRows(c.width, c.height, c.ladder, c.want, drop), JSON.stringify(c)).toEqual(
        c.expected,
      );
    }
  });
});

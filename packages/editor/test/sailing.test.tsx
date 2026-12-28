// @vitest-environment jsdom
import {
  PERFORMANCE_DEFAULTS,
  TACK_DEFAULTS,
  validateLayout,
  type GridPage,
  type PerformanceTile,
  type TackTile,
} from '@esphelm/schema';
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  PerformancePreview,
  TackPreview,
  performanceTexts,
  tackTexts,
} from '../src/components/SailingPreview';
import { addTile, gridPage, layoutPathRefs, newLayoutFor, setGrid, tilePaths } from '../src/layoutOps';

const device = { id: '3A2B1C0D-ef01-2345-0ba2-a1b2c3d4e5f6', name: 'Helm' };
const rad = (deg: number) => (deg * Math.PI) / 180;

// The e2e's upwind case (firmware/test/e2e_sdl.ts SAILING_UPWIND), so the HTML fallback writes
// what the display's goldens show.
const UPWIND = new Map<string, unknown>([
  ['navigation.headingTrue', rad(315)],
  ['environment.wind.directionTrue', 0],
  ['environment.wind.angleTrueWater', rad(44)],
  ['navigation.speedThroughWater', 3.29],
  ['navigation.speedOverGround', 3.2],
  ['performance.polarSpeedRatio', 0.9],
  ['performance.targetSpeed', 3.4],
  ['performance.velocityMadeGood', 2.37],
  ['performance.targetVelocityMadeGood', 2.47],
  ['performance.targetAngle', rad(41)],
  ['performance.beatAngle', rad(42)],
  ['navigation.course.calcValues.bearingTrue', rad(10)],
  ['navigation.course.calcValues.distance', 3500],
]);

describe('performance and tack tiles in the editor (ADR-0062)', () => {
  it('are added with the polar plugin paths and validate', () => {
    let l = newLayoutFor(device);
    l = setGrid(l, 0, 3, 3)!;
    let r = addTile(l, 0, 'performance')!;
    r = addTile(r.layout, 0, 'tack')!;
    const [perf, tack] = (gridPage(r.layout, 0) as GridPage).tiles as [PerformanceTile, TackTile];
    expect(perf).toMatchObject({ type: 'performance', h: 2 });
    expect(tack).toMatchObject({ type: 'tack' });
    expect(tilePaths(perf).sort()).toEqual(Object.values(PERFORMANCE_DEFAULTS).sort());
    expect(tilePaths(tack)).toContain(TACK_DEFAULTS.waypointDistance);
    expect(layoutPathRefs(r.layout).some((p) => p.path === 'performance.polarSpeedRatio')).toBe(
      true,
    );
    expect(validateLayout(r.layout).ok).toBe(true);
  });

  it('write the display texts upwind', () => {
    const perf: PerformanceTile = { type: 'performance', id: 'p', x: 0, y: 0, w: 1, h: 2 };
    const p = performanceTexts(perf, UPWIND);
    expect(p).toMatchObject({ percent: '90%', zone: 'warn', hint: 'Head up', live: true });
    expect(p.speed).toBe('STW 6.4');
    const tack: TackTile = { type: 'tack', id: 't', x: 0, y: 0, w: 1, h: 1 };
    const t = tackTexts(tack, UPWIND);
    expect(t).toMatchObject({ caption: 'After tack', heading: '042°', now: false });
    expect(t.advice).toMatch(/^Layline/);
    expect(t.after).toMatch(/on port$/);
  });

  it('show what they can without a polar plugin or a waypoint', () => {
    const bare = new Map<string, unknown>([
      ['navigation.headingTrue', rad(315)],
      ['environment.wind.directionTrue', 0],
      ['environment.wind.angleTrueWater', rad(44)],
      ['navigation.speedThroughWater', 3.29],
    ]);
    const perf: PerformanceTile = { type: 'performance', id: 'p', x: 0, y: 0, w: 1, h: 2 };
    const p = performanceTexts(perf, bare);
    expect(p).toMatchObject({ percent: '--%', live: false, hint: '' });
    expect(p.vmg).toBe('VMG 4.6');
    const tack: TackTile = { type: 'tack', id: 't', x: 0, y: 0, w: 1, h: 1 };
    expect(tackTexts(tack, bare).advice).toBe('No waypoint');
    expect(tackTexts(tack, new Map()).heading).toBe('--');
  });

  it('render the HTML fallback previews', () => {
    const perf: PerformanceTile = { type: 'performance', id: 'p', x: 0, y: 0, w: 1, h: 2 };
    const tack: TackTile = { type: 'tack', id: 't', x: 0, y: 0, w: 1, h: 1 };
    const a = render(<PerformancePreview tile={perf} values={UPWIND} />);
    expect(a.container.textContent).toContain('90%');
    const b = render(<TackPreview tile={tack} values={UPWIND} />);
    expect(b.container.textContent).toContain('042°');
  });
});

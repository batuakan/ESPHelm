// @vitest-environment jsdom
import { RACE_PATHS, validateLayout, type GridPage, type RaceTimerTile } from '@esphelm/schema';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { RacePreview } from '../src/components/RacePreview';
import { addTile, gridPage, layoutPathRefs, newLayoutFor, setGrid, tilePaths } from '../src/layoutOps';

const device = { id: '3A2B1C0D-ef01-2345-0ba2-a1b2c3d4e5f6', name: 'Helm' };
const tile: RaceTimerTile = { type: 'race_timer', id: 'r', x: 0, y: 0, w: 2, h: 2 };
const text = (values: Record<string, unknown>) => {
  const r = render(<RacePreview tile={tile} values={new Map(Object.entries(values))} />);
  const t = r.getByTestId('race-preview').textContent ?? '';
  r.unmount();
  return t;
};

describe('race timer in the editor (ADR-0063)', () => {
  afterEach(cleanup);

  it("is added 2x2, follows signalk-racer's paths and validates", () => {
    let l = newLayoutFor(device);
    l = setGrid(l, 0, 3, 3)!;
    const r = addTile(l, 0, 'race_timer')!;
    const t = (gridPage(r.layout, 0) as GridPage).tiles[0] as RaceTimerTile;
    expect(t).toMatchObject({ type: 'race_timer', id: 'race-1', w: 2, h: 2 });
    expect(tilePaths(t).sort()).toEqual(Object.values(RACE_PATHS).sort());
    // signalk-racer's paths are not the layout's: nothing to replace on import.
    expect(layoutPathRefs(r.layout)).toEqual([]);
    expect(validateLayout(r.layout).ok).toBe(true);
  });

  it('says when signalk-racer is not there', () => {
    const t = text({});
    expect(t).toContain('--:--');
    expect(t).toContain('No signalk-racer');
  });

  it("previews signalk-racer's countdown and line", () => {
    expect(text({ [RACE_PATHS.timeToStart]: 300, [RACE_PATHS.startTime]: null })).toContain(
      'Ping both ends',
    );
    const t = text({
      [RACE_PATHS.timeToStart]: 222,
      [RACE_PATHS.startTime]: '2026-12-30T12:00:00Z',
      [RACE_PATHS.startLineStb]: { latitude: 60.15, longitude: 24.95 },
      [RACE_PATHS.startLinePort]: { latitude: 60.151, longitude: 24.95 },
      [RACE_PATHS.distanceStartline]: 84.4,
      [RACE_PATHS.timeToLine]: 65.4,
      [RACE_PATHS.timeToBurn]: 157,
      [RACE_PATHS.stbLineBias]: -12.3,
    });
    expect(t).toContain('Start in');
    expect(t).toContain('3:42');
    expect(t).toContain('Line 84 m');
    expect(t).toContain('1:05');
    expect(t).toContain('+2:37');
    expect(t).toContain('Pin +12 m');
    expect(t).toContain('Sync');
  });
});

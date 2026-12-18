// @vitest-environment jsdom
import {
  tideKeel,
  tideLevelAt,
  validateLayout,
  validateTide,
  type GridPage,
  type TideTile,
} from '@esphelm/schema';
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { TidePreview, tideRows, tideSeries } from '../src/components/TidePreview';
import {
  addTile,
  gridPage,
  layoutPathRefs,
  newLayoutFor,
  setGrid,
  tilePaths,
} from '../src/layoutOps';
import { exampleTide, ServerTideContext } from '../src/serverTide';

const device = { id: '3A2B1C0D-ef01-2345-0ba2-a1b2c3d4e5f6', name: 'Helm' };

describe('tide tiles in the editor (ADR-0057)', () => {
  it('are added 2x1 where that fits, follow no paths and validate', () => {
    let l = newLayoutFor(device);
    l = setGrid(l, 0, 3, 3)!;
    const r = addTile(l, 0, 'tide')!;
    const tile = (gridPage(r.layout, 0) as GridPage).tiles[0] as TideTile;
    expect(tile).toMatchObject({ type: 'tide', id: 'tide-1', w: 2, h: 1, label: 'Tide' });
    expect(tilePaths(tile)).toEqual([]);
    expect(layoutPathRefs(r.layout)).toEqual([]);
    expect(validateLayout(r.layout).ok).toBe(true);
  });

  it('preview an example tide the display would take', () => {
    const now = new Date(Date.UTC(2026, 11, 18, 12, 7));
    const tide = exampleTide(now);
    expect(validateTide(tide).ok).toBe(true);
    expect(tide.levels).toHaveLength(241);
    expect(tide.start).toBe('2026-12-18T00:00:00.000Z');
    // Semi-diurnal: about four highs and lows a day, alternating.
    expect(tide.extremes.length).toBeGreaterThanOrEqual(8);
    tide.extremes.forEach((e, i) => i && expect(e.high).toBe(!tide.extremes[i - 1]!.high));
  });

  it('write the next high and low, sooner first', () => {
    const now = Date.UTC(2026, 11, 18, 12, 7) / 1000;
    const { extremes } = tideSeries(exampleTide(new Date(now * 1000)));
    const tile: TideTile = { type: 'tide', id: 't', x: 0, y: 0, w: 2, h: 1 };
    const rows = tideRows(tile, extremes, now, 0, true);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatch(/^(High|Low) \d\d:\d\d \d+\.\d m$/);
    expect(rows[0]!.split(' ')[0]).not.toBe(rows[1]!.split(' ')[0]);
    expect(tideRows({ ...tile, unit: 'ft', hour12: true }, extremes, now, 0, false)[0]).toMatch(
      /^[HL] \d{1,2}:\d\d (AM|PM)$/,
    );
  });

  it('draw the curve when it fits, the text alone when small, or "No tide"', () => {
    const now = Date.UTC(2026, 11, 18, 12, 7);
    const tide = exampleTide(new Date(now));
    const tile: TideTile = { type: 'tide', id: 't', x: 0, y: 0, w: 2, h: 1 };
    const wrap = (box: { width: number; height: number }, t = tide) => (
      <ServerTideContext.Provider value={{ tide: t, real: true }}>
        <TidePreview tile={tile} box={box} now={now} />
      </ServerTideContext.Provider>
    );
    const { getByTestId, queryByTestId, queryAllByTestId, rerender } = render(
      wrap({ width: 464, height: 220 }),
    );
    expect(getByTestId('tide-curve')).toBeTruthy();
    expect(queryAllByTestId(/^tide-row-/)).toHaveLength(2);
    expect(getByTestId('tide-trend')).toBeTruthy();
    rerender(wrap({ width: 140, height: 120 }));
    expect(queryByTestId('tide-curve')).toBeNull();
    expect(queryAllByTestId(/^tide-row-/).length).toBeGreaterThan(0);
    rerender(wrap({ width: 464, height: 220 }, exampleTide(new Date(now - 5 * 86400000))));
    expect(getByTestId('tide-t').textContent).toContain('No tide');
  });

  it('follow the keel paths and draw the seabed in shallow water (ADR-0058)', () => {
    const now = Date.UTC(2026, 11, 18, 12, 7);
    const tide = exampleTide(new Date(now));
    const tile: TideTile = {
      type: 'tide',
      id: 't',
      x: 0,
      y: 0,
      w: 2,
      h: 1,
      depth: 'environment.depth.belowKeel',
      speed: 'navigation.speedOverGround',
    };
    expect(tilePaths(tile)).toEqual(['environment.depth.belowKeel', 'navigation.speedOverGround']);
    const { series } = tideSeries(tide);
    const t = Math.floor(now / 1000);
    // How far the tide falls from now within the curve: with that much water under the keel it
    // would just touch bottom.
    const { extremes } = tideSeries(tide);
    const drop = -tideKeel(series, extremes, t, t + 18 * 3600, 0)!.least;
    expect(drop).toBeGreaterThan(0.5);
    const wrap = (values: Map<string, unknown>) => (
      <ServerTideContext.Provider value={{ tide, real: true }}>
        <TidePreview tile={tile} box={{ width: 464, height: 260 }} now={now} values={values} />
      </ServerTideContext.Provider>
    );
    const depth = (d: number, speed = 0) =>
      new Map<string, unknown>([
        ['environment.depth.belowKeel', d],
        ['navigation.speedOverGround', speed],
      ]);
    // Deep water: no keel.
    const { queryByTestId, getByTestId, rerender } = render(wrap(depth(drop + 5)));
    expect(queryByTestId('tide-keel')).toBeNull();
    // Shallow and still: the keel, clear of the seabed.
    expect(tideLevelAt(series, t)).not.toBeNull();
    rerender(wrap(depth(drop + 0.5)));
    expect(getByTestId('tide-keel').getAttribute('data-dry')).toBe('false');
    expect(getByTestId('tide-keel-text').textContent).toBe('Least 0.5 m');
    // Under way: hidden.
    rerender(wrap(depth(drop + 0.5, 3)));
    expect(queryByTestId('tide-keel')).toBeNull();
    // Too little water for the low ahead: aground at a time.
    rerender(wrap(depth(drop - 0.3)));
    expect(getByTestId('tide-keel').getAttribute('data-dry')).toBe('true');
    expect(getByTestId('tide-keel-text').textContent).toMatch(/^Aground (\d\d:\d\d|now)$/);
  });
});

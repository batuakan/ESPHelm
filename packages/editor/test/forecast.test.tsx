// @vitest-environment jsdom
import {
  forecastArrowDegrees,
  forecastDateDays, validateLayout, type ForecastTile, type GridPage } from '@esphelm/schema';
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { forecastShown, forecastTexts, ForecastPreview } from '../src/components/ForecastPreview';
import { addTile, gridPage, layoutPathRefs, newLayoutFor, setGrid, tilePaths } from '../src/layoutOps';
import { exampleForecast, ServerForecastContext } from '../src/serverForecast';

const device = { id: '3A2B1C0D-ef01-2345-0ba2-a1b2c3d4e5f6', name: 'Helm' };

describe('forecast tiles in the editor (ADR-0055)', () => {
  it('are added 3x1 where that fits, follow no paths and validate', () => {
    let l = newLayoutFor(device);
    l = setGrid(l, 0, 3, 3)!;
    const r = addTile(l, 0, 'forecast')!;
    const tile = (gridPage(r.layout, 0) as GridPage).tiles[0] as ForecastTile;
    expect(tile).toMatchObject({ type: 'forecast', id: 'forecast-1', w: 3, h: 1, label: 'Weather forecast' });
    expect(tilePaths(tile)).toEqual([]);
    expect(layoutPathRefs(r.layout)).toEqual([]);
    expect(validateLayout(r.layout).ok).toBe(true);
  });

  it('show the days from today with the text the display writes', () => {
    const f = exampleForecast(new Date(2026, 11, 16, 12));
    const today = forecastDateDays('2026-12-17')!;
    const shown = forecastShown(f, today, 3);
    expect(shown.map((d) => d.date)).toEqual(['2026-12-17', '2026-12-18', '2026-12-19']);
    const tile: ForecastTile = { type: 'forecast', id: 'f', x: 0, y: 0, w: 3, h: 1 };
    expect(forecastTexts(tile, shown[0]!, today)).toEqual({
      day: 'Today',
      temps: '10°/6°',
      third: '17-26 kn',
    });
    expect(
      forecastTexts({ ...tile, show: 'rain', temperatureUnit: 'degF' }, shown[1]!, today),
    ).toEqual({ day: 'Fri', temps: '52°/45°', third: '18 mm' });
  });

  it('draw as many days as fit the tile, or "No forecast"', () => {
    const tile: ForecastTile = { type: 'forecast', id: 'f', x: 0, y: 0, w: 3, h: 1, label: 'Week' };
    const now = Date.UTC(2026, 11, 16, 12);
    const forecast = exampleForecast(new Date(2026, 11, 16, 12));
    const { getByTestId, queryAllByTestId, rerender } = render(
      <ServerForecastContext.Provider value={{ forecast, real: true }}>
        <ForecastPreview tile={tile} box={{ width: 464, height: 140 }} now={now} />
      </ServerForecastContext.Provider>,
    );
    expect(getByTestId('forecast-f')).toBeTruthy();
    expect(queryAllByTestId(/^forecast-day-/)).toHaveLength(5);
    // The wind arrows point downwind: the first example day's wind comes from 225° (SW).
    rerender(
      <ServerForecastContext.Provider value={{ forecast, real: true }}>
        <ForecastPreview tile={tile} box={{ width: 464, height: 200 }} now={now} />
      </ServerForecastContext.Provider>,
    );
    const arrows = queryAllByTestId('forecast-arrow');
    expect(arrows.length).toBeGreaterThan(0);
    expect(arrows[0]!.getAttribute('data-degrees')).toBe(String(forecastArrowDegrees(forecast.days[0]!.dir)));
    rerender(
      <ServerForecastContext.Provider value={{ forecast, real: true }}>
        <ForecastPreview tile={tile} box={{ width: 150, height: 140 }} now={now} />
      </ServerForecastContext.Provider>,
    );
    expect(queryAllByTestId(/^forecast-day-/)).toHaveLength(2);
    rerender(
      <ServerForecastContext.Provider value={{ forecast: { updated: '', days: [] }, real: true }}>
        <ForecastPreview tile={tile} box={{ width: 464, height: 140 }} now={now} />
      </ServerForecastContext.Provider>,
    );
    expect(getByTestId('forecast-f').textContent).toContain('No forecast');
  });
});

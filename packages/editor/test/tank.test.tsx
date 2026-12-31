// @vitest-environment jsdom
import { validateLayout, type GridPage, type TankTile } from '@esphelm/schema';
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { TankPreview, tankTexts } from '../src/components/TankPreview';
import {
  addTile,
  gridPage,
  layoutPathRefs,
  newLayoutFor,
  setGrid,
  setTank,
  tankRefs,
  tilePaths,
  updateTile,
} from '../src/layoutOps';

const device = { id: '3A2B1C0D-ef01-2345-0ba2-a1b2c3d4e5f6', name: 'Helm' };

const tank = (l: ReturnType<typeof newLayoutFor>) =>
  (gridPage(l, 0) as GridPage).tiles[0] as TankTile;

describe('tank tiles in the editor (ADR-0067)', () => {
  it("find the server's tanks, SignalK's fluids only, by fluid then id", () => {
    expect(
      tankRefs([
        'tanks.fuel.1.currentLevel',
        'tanks.freshWater.0.currentLevel',
        'tanks.freshWater.0.capacity',
        'tanks.fuel.0.currentVolume',
        'tanks.diesel.0.currentLevel',
        'tanks.blackWater',
        'electrical.batteries.house.voltage',
      ]),
    ).toEqual([
      { fluid: 'freshWater', id: '0' },
      { fluid: 'fuel', id: '0' },
      { fluid: 'fuel', id: '1' },
    ]);
  });

  it('are added tall for the first tank, with its paths, and validate', () => {
    let l = setGrid(newLayoutFor(device), 0, 3, 3)!;
    const r = addTile(l, 0, 'tank', undefined, { tank: { fluid: 'fuel', id: '0' } })!;
    l = r.layout;
    expect(r.id).toBe('tank-1');
    const t = tank(l);
    expect(t).toMatchObject({
      type: 'tank',
      w: 1,
      h: 2,
      path: 'tanks.fuel.0.currentLevel',
      label: 'Fuel',
      fluid: 'fuel',
      zones: [
        { to: 10, state: 'alarm' },
        { from: 10, to: 25, state: 'warn' },
      ],
    });
    expect(tilePaths(t)).toEqual([
      'tanks.fuel.0.currentLevel',
      'tanks.fuel.0.currentVolume',
      'tanks.fuel.0.capacity',
    ]);
    expect(layoutPathRefs(l).map((p) => p.at.join('/'))).toEqual([
      'pages/0/tiles/0/path',
      'pages/0/tiles/0/volume/path',
      'pages/0/tiles/0/capacityPath',
    ]);
    expect(validateLayout(l).errors).toEqual([]);
  });

  it('move to another tank: paths, fluid, label and default zones follow; own ones stay', () => {
    let l = setGrid(newLayoutFor(device), 0, 3, 3)!;
    const { layout, id } = addTile(l, 0, 'tank')!;
    l = setTank(layout, 0, id, { fluid: 'blackWater', id: '0' });
    expect(tank(l)).toMatchObject({
      path: 'tanks.blackWater.0.currentLevel',
      fluid: 'blackWater',
      label: 'Black water',
      volume: { path: 'tanks.blackWater.0.currentVolume' },
      capacityPath: 'tanks.blackWater.0.capacity',
      zones: [
        { from: 75, to: 90, state: 'warn' },
        { from: 90, state: 'alarm' },
      ],
    });
    l = updateTile(l, 0, id, { label: 'Holding', zones: [{ from: 50, state: 'warn' }] });
    l = setTank(l, 0, id, { fluid: 'ballast', id: 'port' });
    expect(tank(l)).toMatchObject({
      path: 'tanks.ballast.port.currentLevel',
      fluid: 'ballast',
      label: 'Holding',
      zones: [{ from: 50, state: 'warn' }],
    });
    expect(validateLayout(l).errors).toEqual([]);
  });

  it('write the volume from currentVolume, else level times capacity, as the display does', () => {
    const t: TankTile = {
      type: 'tank',
      id: 't',
      x: 0,
      y: 0,
      w: 1,
      h: 2,
      path: 'tanks.freshWater.0.currentLevel',
      unit: 'pct',
      decimals: 0,
      volume: { path: 'tanks.freshWater.0.currentVolume', unit: 'L', decimals: 0 },
      capacityPath: 'tanks.freshWater.0.capacity',
    };
    const values = new Map<string, unknown>([
      ['tanks.freshWater.0.currentLevel', 0.654],
      ['tanks.freshWater.0.capacity', 0.15],
    ]);
    expect(tankTexts(t, values)).toMatchObject({ number: '65', suffix: '%', volume: '98 L' });
    values.set('tanks.freshWater.0.currentVolume', 0.102);
    expect(tankTexts(t, values).volume).toBe('102 L');
    expect(tankTexts(t, new Map()).number).toBe('--');
    expect(tankTexts(t, new Map()).volume).toBe('--');
  });

  it('preview the column filled to the level, in the warn zone when low', () => {
    const t: TankTile = {
      type: 'tank',
      id: 'fuel',
      x: 0,
      y: 0,
      w: 1,
      h: 2,
      path: 'tanks.fuel.0.currentLevel',
      unit: 'pct',
      label: 'Fuel',
      zones: [{ to: 25, state: 'warn' }],
    };
    const { getByTestId } = render(
      <TankPreview
        tile={t}
        values={new Map([['tanks.fuel.0.currentLevel', 0.2]])}
        box={{ width: 200, height: 400 }}
      />,
    );
    expect(getByTestId('tank-fuel').classList.contains('tank-zone-warn')).toBe(true);
    const fill = getByTestId('tank-fill-fuel');
    const column = Number(fill.getAttribute('y')) + Number(fill.getAttribute('height'));
    expect(Number(fill.getAttribute('height'))).toBeGreaterThan(0);
    expect(column).toBeGreaterThan(Number(fill.getAttribute('y')));
  });
});

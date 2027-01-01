import { describe, expect, it } from 'vitest';
import {
  tankColor,
  tankDefaults,
  tankFluid,
  tankFraction,
  tankRows,
  tankVolume,
  tankZones,
  textOnFill,
  validateLayout,
  volumeText,
  TANK_FLUIDS,
  TankFluid,
} from '../src/index.js';
import { TANK_CASES } from './fixtures.js';

describe('tank tile colours and text (ADR-0067)', () => {
  for (const c of TANK_CASES.fluids)
    it(`${c.path} ${c.fluid ?? ''} is ${c.expected}`, () =>
      expect(tankFluid(c.path, c.fluid)).toBe(c.expected));
  for (const c of TANK_CASES.colors)
    it(`${c.fluid} fills ${c.expected.toString(16)}`, () =>
      expect(tankColor(c.fluid)).toBe(c.expected));
  for (const c of TANK_CASES.textOnFill)
    it(`text on ${c.rgb.toString(16)} is ${c.expected}`, () =>
      expect(textOnFill(c.rgb)).toBe(c.expected));
  for (const c of TANK_CASES.fractions)
    it(`level ${c.level} fills ${c.expected}`, () =>
      expect(tankFraction(c.level)).toBe(c.expected));
  for (const c of TANK_CASES.volumes)
    it(`level ${c.level}, volume ${c.volume}, capacity ${c.capacity}`, () => {
      const v = tankVolume(c.level, c.volume, c.capacity);
      if (c.expected === null) expect(v).toBeNull();
      else expect(v).toBeCloseTo(c.expected, 12);
    });
  for (const c of TANK_CASES.volumeText)
    it(`${c.m3} m3 in ${c.unit} is "${c.expected}"`, () =>
      expect(volumeText(c.m3, c.unit, c.decimals ?? undefined)).toBe(c.expected));
});

describe('tank tile rows (ADR-0067)', () => {
  for (const c of TANK_CASES.rows)
    it(`${c.width}x${c.height}`, () =>
      expect(tankRows(c.width, c.height, c.ladder, c.want)).toEqual(c.expected));
});

describe('tank defaults', () => {
  it('list the same fluids in the schema as in TANK_FLUIDS', () => {
    expect(TankFluid.anyOf.map((l) => (l as { const: string }).const)).toEqual([...TANK_FLUIDS]);
  });

  it('give every fluid a colour of its own', () => {
    const colours = new Set(TANK_FLUIDS.map((f) => tankColor(f)));
    expect(colours.size).toBe(TANK_FLUIDS.length);
    expect(colours.has(tankColor(null))).toBe(false);
  });

  it('warn when waste is full and fuel is low', () => {
    expect(tankZones('blackWater').map((z) => z.state)).toEqual(['warn', 'alarm']);
    expect(tankZones('blackWater')[1]).toEqual({ from: 90, state: 'alarm' });
    expect(tankZones('fuel')[0]).toEqual({ to: 10, state: 'alarm' });
    expect(tankZones('ballast')).toEqual([]);
  });

  it('fill a valid tile from a tank', () => {
    for (const fluid of TANK_FLUIDS) {
      for (const id of ['0', 'forward']) {
        const tile = { type: 'tank', id: 't', x: 0, y: 0, w: 1, h: 1, ...tankDefaults(fluid, id) };
        expect(tile.path).toBe(`tanks.${fluid}.${id}.currentLevel`);
        const layout = {
          version: 1,
          id: 'l',
          theme: 'day',
          pages: [{ kind: 'grid', id: 'p', grid: { cols: 1, rows: 1 }, tiles: [tile] }],
        };
        expect(validateLayout(layout).errors).toEqual([]);
      }
    }
    expect(tankDefaults('fuel', '0').label).toBe('Fuel');
    expect(tankDefaults('freshWater', 'forward').label).toBe('Fresh water forward');
  });
});

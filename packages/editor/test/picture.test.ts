import { describe, expect, it } from 'vitest';
import { PICTURE_COLUMNS, pictureFileName, pictureGeometry } from '../src/pictureGeometry';

describe('pictureGeometry (ADR-0066)', () => {
  it('puts up to three pages in a row and wraps the rest, the last row centred', () => {
    const g = pictureGeometry(5, 480, 480);
    expect(PICTURE_COLUMNS).toBe(3);
    const ys = [...new Set(g.screens.map((s) => s.y))];
    expect(ys).toHaveLength(2);
    expect(g.screens.slice(0, 3).every((s) => s.y === ys[0])).toBe(true);
    // The two pages of the last row sit centred under the three above.
    const mid = (s: { x: number }) => s.x + 240;
    expect(mid(g.screens[3]!) + mid(g.screens[4]!)).toBeCloseTo(
      mid(g.screens[0]!) + mid(g.screens[2]!),
      0,
    );
  });

  it('keeps every bezel inside the picture, with no overlap', () => {
    for (const [n, w, h] of [
      [1, 480, 480],
      [4, 720, 1280],
      [7, 320, 240],
    ] as const) {
      const g = pictureGeometry(n, w, h);
      for (const s of g.screens) {
        expect(s.x - g.bezel).toBeGreaterThanOrEqual(0);
        expect(s.y - g.bezel).toBeGreaterThan(g.headerHeight - 1);
        expect(s.x + w + g.bezel).toBeLessThanOrEqual(g.width);
        expect(s.y + h + g.bezel).toBeLessThanOrEqual(g.height);
      }
      for (let i = 1; i < g.screens.length; i++) {
        const a = g.screens[i - 1]!;
        const b = g.screens[i]!;
        if (a.y === b.y) expect(b.x - a.x).toBeGreaterThan(w + 2 * g.bezel);
      }
    }
  });

  it('is one row for up to three pages', () => {
    const g = pictureGeometry(3, 720, 720);
    expect(new Set(g.screens.map((s) => s.y)).size).toBe(1);
    expect(g.width).toBeGreaterThan(3 * 720);
    expect(g.height).toBeLessThan(2 * 720);
  });
});

describe('pictureFileName', () => {
  it('makes a file name from the layout name', () => {
    expect(pictureFileName('Wind & speeds')).toBe('wind-speeds-pages.png');
    expect(pictureFileName('  ')).toBe('esphelm-pages.png');
  });
});

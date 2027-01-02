import { describe, expect, it } from 'vitest';
import {
  DEMO_NAME_MAX,
  DEMO_SIZE_MAX,
  DEMO_SIZE_MIN,
  checkCustomDemo,
  demoFontSet,
  demoName,
} from '../src/index.js';

describe('custom demo displays (ADR-0041)', () => {
  it('pick the font set of a board that size by its shorter side', () => {
    expect(demoFontSet(320, 240)).toBe('small');
    expect(demoFontSet(240, 320)).toBe('small');
    expect(demoFontSet(480, 320)).toBe('medium');
    expect(demoFontSet(480, 480)).toBe('medium');
    expect(demoFontSet(1024, 600)).toBe('large');
    expect(demoFontSet(720, 720)).toBe('large');
    expect(demoFontSet(1280, 599)).toBe('medium');
  });

  it('are named after their size and kind', () => {
    expect(demoName(1024, 600, 'color')).toBe('Demo 1024x600');
    expect(demoName(400, 300, 'mono')).toBe('Demo 400x300 black and white');
  });

  it('fill in a name and a colour font set, and keep none for black and white', () => {
    expect(checkCustomDemo({ width: 1024, height: 600, kind: 'color' })).toEqual({
      ok: true,
      value: { name: 'Demo 1024x600', width: 1024, height: 600, kind: 'color', fonts: 'large' },
    });
    expect(
      checkCustomDemo({ name: '  Nav  ', width: 800, height: 480, kind: 'color', fonts: 'small' }),
    ).toMatchObject({ ok: true, value: { name: 'Nav', fonts: 'small' } });
    expect(checkCustomDemo({ name: '', width: 200, height: 200, kind: 'mono' })).toEqual({
      ok: true,
      value: { name: 'Demo 200x200 black and white', width: 200, height: 200, kind: 'mono' },
    });
  });

  it('refuse what no display could be', () => {
    const bad = [
      null,
      [],
      'x',
      { width: 480, height: 480 },
      { width: 480, height: 480, kind: 'grey' },
      { width: DEMO_SIZE_MIN - 1, height: 480, kind: 'color' },
      { width: 480, height: DEMO_SIZE_MAX + 1, kind: 'color' },
      { width: 480.5, height: 480, kind: 'color' },
      { width: '480', height: 480, kind: 'color' },
      { width: 480, height: 480, kind: 'color', fonts: 'huge' },
      { width: 480, height: 480, kind: 'mono', fonts: 'small' },
      { width: 480, height: 480, kind: 'color', name: 'Bü' },
      { width: 480, height: 480, kind: 'color', name: 7 },
      { width: 480, height: 480, kind: 'color', name: 'x'.repeat(DEMO_NAME_MAX + 1) },
      { width: 480, height: 480, kind: 'color', board: 'p4' },
    ];
    for (const b of bad) expect(checkCustomDemo(b).ok, JSON.stringify(b)).toBe(false);
  });
});

// The editor picks the preview module whose fonts are the display's (ADR-0048).
import { describe, expect, it } from 'vitest';
import { DEMO_DISPLAYS } from '../../plugin/src/demo';
import { PREVIEW_MODULES, expandPaths, pickModule } from '../src/preview/displayPreview';

describe('pickModule', () => {
  it('finds a module for each demo display, as their firmware reports its fonts', () => {
    const picked = DEMO_DISPLAYS.map((d) =>
      pickModule({
        kind: d.hello.display.kind,
        fontLineHeights: d.hello.fontLineHeights,
        digitFontLineHeights: d.hello.digitFontLineHeights,
      }),
    );
    expect(picked).toEqual(['color-480', 'color-720', 'color-cyd', 'mono-400', 'color-cyd']);
  });

  it('has none for fonts no module has, or the right fonts on the other kind of panel', () => {
    expect(pickModule({ fontLineHeights: [10, 20], digitFontLineHeights: [] })).toBeUndefined();
    const colour = PREVIEW_MODULES.find((m) => m.name === 'color-480')!;
    expect(pickModule({ ...colour, kind: 'mono' })).toBeUndefined();
    expect(pickModule({ fontLineHeights: colour.fontLineHeights })).toBeUndefined();
  });
});

describe('expandPaths', () => {
  const values = new Map<string, unknown>([
    ['navigation.speedOverGround', 3.1],
    ['notifications.electrical.batteries.house.voltage', { state: 'warn' }],
    ['notifications.environment.depth.belowTransducer', { state: 'alarm' }],
  ]);

  it('sends exact paths that have a value and every value under a wildcard', () => {
    expect(
      expandPaths(
        values,
        [
          'navigation.speedOverGround',
          'environment.wind.angleApparent',
          'notifications.electrical.*',
        ],
        new Map(),
      ),
    ).toEqual(['navigation.speedOverGround', 'notifications.electrical.batteries.house.voltage']);
    expect(expandPaths(values, ['notifications.*'], new Map())).toHaveLength(2);
  });

  it('sends a notification sent before and now gone, so the module clears it', () => {
    const sent = new Map([['notifications.electrical.alternator', '{"state":"alert"}']]);
    expect(expandPaths(values, ['notifications.electrical.*'], sent)).toEqual([
      'notifications.electrical.batteries.house.voltage',
      'notifications.electrical.alternator',
    ]);
  });
});

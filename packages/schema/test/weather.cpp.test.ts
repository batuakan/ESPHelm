// The firmware's weather tile text and rows (esphelm_weather.h) must reproduce
// fixtures/weather.cases.json, like weather.ts does (weather.test.ts).
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { PACKAGE_ROOT } from '../scripts/render.js';
import { WEATHER_CASES } from './fixtures.js';

const RUNTIME = join(PACKAGE_ROOT, '../../firmware/components/esphelm_runtime');

function hasCompiler(): boolean {
  try {
    execFileSync('g++', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}
const compiler = hasCompiler();
if (!compiler) {
  console.warn(
    '\n*** g++ not found: SKIPPING the C++ weather tile test (TS/C++ agreement NOT verified) ***\n',
  );
}

const icon = (name: string | null) =>
  name === null ? 'weather_shapes::NONE' : `weather_shapes::${name.toUpperCase()}`;
const str = (v: string) => JSON.stringify(v);

describe.skipIf(!compiler)('firmware weather tile (esphelm_weather.h)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'esphelm-weather-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('reproduces every shared case', () => {
    const lines = [
      // The widget reads a number as a WMO code and text as an id or group; anything else is no icon.
      ...WEATHER_CASES.icons.map((c, i) =>
        typeof c.value === 'number'
          ? `check_icon(${i}, icon_from_number(${c.value}), ${icon(c.expected)});`
          : typeof c.value === 'string'
            ? `check_icon(${i}, icon_from_text(${str(c.value)}), ${icon(c.expected)});`
            : `check_icon(${i}, weather_shapes::NONE, ${icon(c.expected)});`,
      ),
      ...WEATHER_CASES.compass
        .filter((c) => typeof c.rad === 'number')
        .map((c) => `check_str("compass", compass_point(${c.rad as number}), ${str(c.expected)});`),
      ...WEATHER_CASES.descriptions.map(
        (c) =>
          `check_str("description", description(${typeof c.text === 'string' ? str(c.text) : 'nullptr'}), ${str(c.expected)});`,
      ),
      ...WEATHER_CASES.lowHigh.map(
        (c) =>
          `check_str("lowHigh", low_high(${str(c.low)}, ${str(c.high)}, ${str(c.unit)}), ${str(c.expected)});`,
      ),
      ...WEATHER_CASES.wind.map(
        (c) =>
          `check_str("wind", wind(${str(c.speed)}, ${str(c.unit)}, ${str(c.point)}, ${str(c.gust)}), ${str(c.expected)});`,
      ),
      ...WEATHER_CASES.rows.map(
        (c, i) =>
          `check_int(${i}, rows(${c.height}, ${c.line}, ${c.header}, ${c.rows}), ${c.expected});`,
      ),
    ];
    const src = join(dir, 'weather_test.cpp');
    writeFileSync(
      src,
      `#include <cstdio>
#include <string>
#include "esphelm_weather.h"
using namespace esphelm;
using namespace esphelm::weather;
static int failures = 0;
static void check_icon(int i, int got, int want) {
  if (got != want) { std::printf("FAIL icon %d: %d, want %d\\n", i, got, want); failures++; }
}
static void check_str(const char *what, const std::string &got, const char *want) {
  if (got != want) { std::printf("FAIL %s: \\"%s\\", want \\"%s\\"\\n", what, got.c_str(), want); failures++; }
}
static void check_int(int i, int got, int want) {
  if (got != want) { std::printf("FAIL rows %d: %d, want %d\\n", i, got, want); failures++; }
}
int main() {
  ${lines.join('\n  ')}
  std::printf("%d failures\\n", failures);
  return failures == 0 ? 0 : 1;
}
`,
    );
    const exe = join(dir, 'weather_test');
    execFileSync('g++', [
      '-std=c++17',
      '-Wall',
      '-Wextra',
      '-Werror',
      '-O2',
      `-I${RUNTIME}`,
      src,
      '-o',
      exe,
    ]);
    let out: string;
    try {
      out = execFileSync(exe, { encoding: 'utf8' });
    } catch (e) {
      out = String((e as { stdout?: string }).stdout ?? e);
    }
    expect(out).toMatch(/^0 failures/m);
  });
});

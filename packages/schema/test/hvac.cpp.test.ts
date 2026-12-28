// The firmware's hvac tile arithmetic and text (esphelm_hvac.h) must reproduce
// fixtures/hvac.cases.json, like hvac.ts does (hvac.test.ts).
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { PACKAGE_ROOT } from '../scripts/render.js';
import { UNITS, isUnitId } from '../src/index.js';
import { HVAC_CASES } from './fixtures.js';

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
    '\n*** g++ not found: SKIPPING the C++ hvac tile test (TS/C++ agreement NOT verified) ***\n',
  );
}

const ADJUSTS = { target: 'Adjusts::TARGET', level: 'Adjusts::LEVEL', none: 'Adjusts::NONE' };
const b = (v: boolean) => (v ? 'true' : 'false');

describe.skipIf(!compiler)('firmware hvac tile (esphelm_hvac.h)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'esphelm-hvac-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('reproduces every shared case', () => {
    const lines = [
      ...HVAC_CASES.decimals.map(
        (c) => `check_decimals(${c.step ?? 1}, ${c.decimals ?? -1}, ${c.expected});`,
      ),
      ...HVAC_CASES.steps.map((c) => {
        const step = c.step ?? 1;
        return `check_step(${c.value}, ${c.delta}, ${c.min}, ${c.max}, ${step}, decimals(${step}, ${c.decimals ?? -1}), ${c.expected});`;
      }),
      // The display looks the mode up among the tile's options itself and passes what it found.
      ...HVAC_CASES.adjusts.map((c) => {
        const picked = c.options?.find((o) => o.value === c.mode);
        return `check_adjusts(${b(c.hasTarget)}, ${b(c.hasLevel)}, ${b(picked !== undefined)}, ${ADJUSTS[picked?.adjusts ?? 'none']}, ${ADJUSTS[c.expected]});`;
      }),
      ...HVAC_CASES.text.map((c) => {
        const label = c.unit !== null && isUnitId(c.unit) ? UNITS[c.unit].label : '';
        return `check_text(${c.value}, ${JSON.stringify(label)}, decimals(${c.step ?? 1}, ${c.decimals ?? -1}), ${JSON.stringify(c.expected)});`;
      }),
      ...HVAC_CASES.titles.map(
        (c) =>
          `check_title(${JSON.stringify(c.value)}, ${c.label === null ? 'nullptr' : JSON.stringify(c.label)}, ${JSON.stringify(c.expected)});`,
      ),
    ];
    const src = join(dir, 'hvac_test.cpp');
    writeFileSync(
      src,
      `#include <cstdio>
#include <cstring>
#include "esphelm_hvac.h"
using namespace esphelm::hvac;
static int failures = 0;
static void check_decimals(double step, int d, int want) {
  if (decimals(step, d) != want) { std::printf("FAIL decimals %g %d\\n", step, d); failures++; }
}
static void check_step(double v, int delta, double min, double max, double s, int d, double want) {
  const double got = step(v, delta, min, max, s, d);
  if (got != want) { std::printf("FAIL step %g %+d: %.17g\\n", v, delta, got); failures++; }
}
static void check_adjusts(bool t, bool l, bool has, Adjusts picked, Adjusts want) {
  if (adjusts(t, l, has, picked) != want) { std::printf("FAIL adjusts\\n"); failures++; }
}
static void check_text(double v, const char *label, int d, const char *want) {
  char out[32];
  setpoint_text(v, label, d, out, sizeof(out));
  if (std::strcmp(out, want) != 0) { std::printf("FAIL text %g: %s\\n", v, out); failures++; }
}
static void check_title(const char *value, const char *label, const char *want) {
  char out[40];
  mode_title(value, label, out, sizeof(out));
  if (std::strcmp(out, want) != 0) { std::printf("FAIL title %s: %s\\n", value, out); failures++; }
}
int main() {
  ${lines.join('\n  ')}
  std::printf("%d failures\\n", failures);
  return failures == 0 ? 0 : 1;
}
`,
    );
    const exe = join(dir, 'hvac_test');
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

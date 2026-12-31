// The firmware's tank tile colours, text and rows (esphelm_tank.h) must reproduce
// fixtures/tank.cases.json, like tank.ts does (tank.test.ts).
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { PACKAGE_ROOT } from '../scripts/render.js';
import { TANK_FLUIDS } from '../src/index.js';
import { TANK_CASES } from './fixtures.js';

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
    '\n*** g++ not found: SKIPPING the C++ tank tile test (TS/C++ agreement NOT verified) ***\n',
  );
}

const fluid = (f: string | null | undefined) =>
  f == null ? 'Fluid::UNKNOWN' : `static_cast<Fluid>(${TANK_FLUIDS.indexOf(f as never)})`;
const num = (v: number | null) => (v === null ? 'false, 0' : `true, ${v}`);
const b = (v: boolean) => (v ? 'true' : 'false');

describe.skipIf(!compiler)('firmware tank tile (esphelm_tank.h)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'esphelm-tank-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('reproduces every shared case', () => {
    const lines = [
      `if (FLUIDS != ${TANK_FLUIDS.length}) { std::printf("FAIL fluid count\\n"); failures++; }`,
      ...TANK_FLUIDS.map(
        (f, i) =>
          `if (std::strcmp(FLUID_NAMES[${i}], ${JSON.stringify(f)}) != 0) { std::printf("FAIL name ${i}\\n"); failures++; }`,
      ),
      ...TANK_CASES.fluids.map(
        (c) => `check_fluid(${JSON.stringify(c.path)}, ${fluid(c.fluid)}, ${fluid(c.expected)});`,
      ),
      ...TANK_CASES.colors.map((c) => `check_color(${fluid(c.fluid)}, ${c.expected}u);`),
      ...TANK_CASES.textOnFill.map((c) => `check_black(${c.rgb}u, ${b(c.expected === 'black')});`),
      ...TANK_CASES.fractions.map((c) => `check_fraction(${num(c.level)}, ${num(c.expected)});`),
      ...TANK_CASES.volumes.map(
        (c) =>
          `check_volume(${num(c.level)}, ${num(c.volume)}, ${num(c.capacity)}, ${num(c.expected)});`,
      ),
      ...TANK_CASES.volumeText.map(
        (c) =>
          `check_text(${c.m3}, ${JSON.stringify(c.unit)}, ${c.decimals ?? -1}, ${JSON.stringify(c.expected)});`,
      ),
      ...TANK_CASES.rows.map((c, i) => {
        const e = c.expected;
        return `{ const int l[] = {${c.ladder.join(', ')}}; check_rows(${i}, rows(${c.width}, ${c.height}, l, ${c.ladder.length}, ${b(c.want.label)}, ${b(c.want.volume)}), ${e.line}, ${b(e.label)}, ${b(e.volume)}, ${e.top}, ${e.height}, ${e.width}, ${e.left}); }`;
      }),
    ];
    const src = join(dir, 'tank_test.cpp');
    writeFileSync(
      src,
      `#include <cmath>
#include <cstdio>
#include <cstring>
#include "esphelm_tank.h"
using namespace esphelm::tank;
static int failures = 0;
static void check_fluid(const char *path, Fluid f, Fluid want) {
  if (fluid_of(path, f) != want) { std::printf("FAIL fluid %s\\n", path); failures++; }
}
static void check_color(Fluid f, uint32_t want) {
  if (color(f) != want) { std::printf("FAIL color %d\\n", (int) f); failures++; }
}
static void check_black(uint32_t rgb, bool want) {
  if (black_on(rgb) != want) { std::printf("FAIL text on %06x\\n", (unsigned) rgb); failures++; }
}
static void check_fraction(bool has, double level, bool want_has, double want) {
  double out = -1;
  const bool got = fraction(has, level, out);
  if (got != want_has || (got && std::fabs(out - want) > 1e-12)) { std::printf("FAIL fraction %g\\n", level); failures++; }
}
static void check_volume(bool hl, double l, bool hv, double v, bool hc, double c, bool want_has, double want) {
  double out = -1;
  const bool got = volume(hl, l, hv, v, hc, c, out);
  if (got != want_has || (got && std::fabs(out - want) > 1e-12)) { std::printf("FAIL volume %g %g %g\\n", l, v, c); failures++; }
}
static void check_text(double m3, const char *unit, int decimals, const char *want) {
  char out[24];
  volume_text(m3, *esphelm::units::find_unit(unit), decimals, out, sizeof(out));
  if (std::strcmp(out, want) != 0) { std::printf("FAIL text %g %s: %s\\n", m3, unit, out); failures++; }
}
static void check_rows(int i, Rows r, int line, bool label, bool volume, int top, int height, int width, int left) {
  if (r.line != line || r.label != label || r.volume != volume || r.top != top || r.height != height ||
      r.width != width || r.left != left) {
    std::printf("FAIL rows %d: %d %d%d %d %d %d %d\\n", i, r.line, r.label, r.volume, r.top, r.height, r.width, r.left);
    failures++;
  }
}
int main() {
  ${lines.join('\n  ')}
  std::printf("%d failures\\n", failures);
  return failures == 0 ? 0 : 1;
}
`,
    );
    const exe = join(dir, 'tank_test');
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

// Size tiers that scale with the display's fonts (ADR-0051): fitPx() and the firmware's
// sizes::fit_px() (esphelm_sizes.h) must agree.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { PACKAGE_ROOT } from '../scripts/render.js';
import { ENGINE_FIT, FONT_FIT, WIND_ROSE_FIT, fitPx } from '../src/tiles.js';

const RUNTIME = join(PACKAGE_ROOT, '../../firmware/components/esphelm_runtime');
const TIERS = [WIND_ROSE_FIT.full, WIND_ROSE_FIT.compact, ENGINE_FIT.slots, ENGINE_FIT.labels];
// The smallest fonts' line heights of the builds: CYD and WT32-SC01, 400x300 mono, 480, 720.
const LINES = [0, 1, 14, 19, 26, 33, 100];

describe('fitPx (ADR-0051)', () => {
  it('keeps the tiers on the reference fonts and on larger ones', () => {
    for (const px of TIERS) {
      expect(fitPx(px, FONT_FIT.referenceLine)).toBe(px);
      expect(fitPx(px, 33)).toBe(px);
      expect(fitPx(px, undefined)).toBe(px);
      expect(fitPx(px, 0)).toBe(px);
    }
  });

  it('scales them down with smaller fonts, rounded', () => {
    expect(fitPx(260, 14)).toBe(140); // CYD and WT32-SC01: full rose, engine slots
    expect(fitPx(150, 14)).toBe(81);
    expect(fitPx(160, 14)).toBe(86);
    expect(fitPx(260, 19)).toBe(190); // 400x300 black and white
    expect(fitPx(150, 19)).toBe(110);
  });
});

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
    '\n*** g++ not found: SKIPPING the C++ fit_px test (TS/C++ agreement NOT verified) ***\n',
  );
}

describe.skipIf(!compiler)('firmware fit_px (esphelm_sizes.h)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'esphelm-fit-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('matches fitPx for every tier and font', () => {
    const checks = TIERS.flatMap((px) =>
      LINES.map((line) => `check(${px}, ${line}, ${fitPx(px, line)});`),
    );
    const src = join(dir, 'fit_test.cpp');
    writeFileSync(
      src,
      `#include <cstdio>
#include "esphelm_sizes.h"
static int failures = 0;
static void check(int px, int line, int want) {
  const int got = esphelm::sizes::fit_px(px, line);
  if (got != want) {
    std::printf("FAIL fit_px(%d, %d) = %d, want %d\\n", px, line, got, want);
    failures++;
  }
}
static_assert(esphelm::sizes::fit_px(260, 26) == 260, "constexpr");
int main() {
  ${checks.join('\n  ')}
  return failures == 0 ? 0 : 1;
}
`,
    );
    const bin = join(dir, 'fit_test');
    execFileSync('g++', ['-std=c++17', '-Wall', '-Werror', `-I${RUNTIME}`, src, '-o', bin]);
    expect(execFileSync(bin, { encoding: 'utf8' })).toBe('');
  });
});

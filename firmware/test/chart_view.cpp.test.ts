/**
 * The chart tile's pinch to zoom maths (esphelm_chart_view.h, ADR-0059): the zoom a pinch ends
 * at, how far it may scale, and the middle of the view that keeps the map under the fingers.
 * Built with g++.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

const RUNTIME = join(dirname(fileURLToPath(import.meta.url)), '../components/esphelm_runtime');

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
  console.warn('\n*** g++ not found: SKIPPING the firmware chart view test ***\n');
}

describe.skipIf(!compiler)('firmware chart pinch (esphelm_chart_view.h)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'esphelm-chart-view-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  function run(body: string): string {
    const src = join(dir, 'chart_view_test.cpp');
    writeFileSync(
      src,
      `#include <cmath>
#include <cstdio>
#include <limits>
#include "esphelm_chart_view.h"
using namespace esphelm::chart_view;
int main() {
${body}
  return 0;
}
`,
    );
    const bin = join(dir, 'chart_view_test');
    execFileSync('g++', ['-std=c++17', '-Wall', '-Werror', '-I', RUNTIME, src, '-o', bin]);
    return execFileSync(bin, { encoding: 'utf8' });
  }

  it('ends a pinch at the nearest zoom level, within 1 to 20', () => {
    const cases: [number, string, number][] = [
      [16, '1.6', 17],
      [16, '0.4', 15],
      [16, '1.4', 16], // log2 0.49: stays
      [16, '1.42', 17], // log2 0.51: one in
      [16, '0.7', 15], // log2 -0.51: one out
      [16, '8', 19],
      [20, '4', 20],
      [1, '0.1', 1],
      [16, '0', 16],
      [16, '-2', 16],
      [16, 'std::numeric_limits<double>::quiet_NaN()', 16],
      [16, 'std::numeric_limits<double>::infinity()', 16],
    ];
    const out = run(
      cases.map(([z, s]) => `  std::printf("%d\\n", zoom_after(${z}, ${s}));`).join('\n'),
    );
    expect(out.trim().split('\n').map(Number)).toEqual(cases.map((c) => c[2]));
  });

  it('keeps the scale within the zoom limits', () => {
    const out = run(
      [
        '  std::printf("%g\\n", clamp_scale(18, 16));',
        '  std::printf("%g\\n", clamp_scale(2, 0.1));',
        '  std::printf("%g\\n", clamp_scale(10, 3));',
      ].join('\n'),
    );
    expect(out.trim().split('\n').map(Number)).toEqual([4, 0.5, 3]);
  });

  it('keeps the map point under the fingers under them', () => {
    // Started with the view's middle at tile (100.5, 200.25), the fingers 64 px right of and 32 px
    // above it; now scaled 2x with the fingers moved 40 px left and 10 px down.
    const out = run(
      [
        '  double cx, cy;',
        '  focus_centre(100.5, 200.25, 64, -32, 24, -22, 2.0, 256, cx, cy);',
        '  std::printf("%.6f %.6f\\n", cx, cy);',
        // The point under the fingers now, seen from the new middle, is the one under them first.
        '  std::printf("%.6f %.6f\\n", cx + 24 / (256 * 2.0), cy - 22 / (256 * 2.0));',
        // Not moved and not scaled: the middle stays.
        '  focus_centre(100.5, 200.25, 64, -32, 64, -32, 1.0, 256, cx, cy);',
        '  std::printf("%.6f %.6f\\n", cx, cy);',
      ].join('\n'),
    );
    const [moved, under, still] = out
      .trim()
      .split('\n')
      .map((l) => l.split(' ').map(Number));
    expect(moved).toEqual([100.703125, 200.167969]);
    expect(under).toEqual([100.75, 200.125]);
    expect(still).toEqual([100.5, 200.25]);
  });
});

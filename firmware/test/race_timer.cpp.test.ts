/**
 * Host test of the display's race start timer (race_timer.cpp, ADR-0063), built with g++.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

const FIRMWARE = join(dirname(fileURLToPath(import.meta.url)), '..');
const RUNTIME = join(FIRMWARE, 'components/esphelm_runtime');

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
  console.warn('\n*** g++ not found: SKIPPING the firmware race timer test ***\n');
}

describe.skipIf(!compiler)('firmware race timer', () => {
  const dir = mkdtempSync(join(tmpdir(), 'esphelm-race-timer-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('follows signalk-racer, counts on between messages and beeps', () => {
    const exe = join(dir, 'race_timer_test');
    execFileSync('g++', [
      '-std=c++17',
      '-Wall',
      '-Wextra',
      '-Werror',
      '-O1',
      '-fsanitize=address,undefined',
      `-I${RUNTIME}`,
      join(RUNTIME, 'race_timer.cpp'),
      join(FIRMWARE, 'test/cpp/race_timer_test.cpp'),
      '-o',
      exe,
    ]);
    const out = execFileSync(exe, { encoding: 'utf8' });
    expect(out).toMatch(/^0 failures/m);
  }, 60000);
});

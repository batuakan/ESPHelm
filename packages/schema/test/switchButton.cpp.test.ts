// The firmware's switch button text and LED (esphelm_switch.h) must reproduce
// fixtures/switch-button.cases.json, like switchButton.ts does (switchButton.test.ts).
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { PACKAGE_ROOT } from '../scripts/render.js';
import { SWITCH_BUTTON_CASES } from './fixtures.js';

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
    '\n*** g++ not found: SKIPPING the C++ switch button test (TS/C++ agreement NOT verified) ***\n',
  );
}

const LED = {
  unknown: 'Led::UNKNOWN',
  off: 'Led::OFF',
  on: 'Led::ON',
  pending: 'Led::PENDING',
  failed: 'Led::FAILED',
};
const b = (v: boolean) => (v ? 'true' : 'false');

describe.skipIf(!compiler)('firmware switch buttons (esphelm_switch.h)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'esphelm-switch-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('reproduces every shared case', () => {
    const lines = [
      ...SWITCH_BUTTON_CASES.text.map(
        (c) =>
          `check_text(${JSON.stringify(c.label ?? '')}, ${JSON.stringify(c.path)}, ${JSON.stringify(c.expected)});`,
      ),
      ...SWITCH_BUTTON_CASES.led.map(
        (c) =>
          `check_led(${b(c.online)}, ${b(c.known)}, ${b(c.on)}, ${b(c.pending)}, ${b(c.failed)}, ${LED[c.expected]});`,
      ),
    ];
    const src = join(dir, 'switch_test.cpp');
    writeFileSync(
      src,
      `#include <cstdio>
#include "esphelm_switch.h"
using namespace esphelm::switch_button;
static int failures = 0;
static void check_text(const char *label, const char *path, const char *want) {
  const std::string got = text(label, path);
  if (got != want) { std::printf("FAIL text %s: %s\\n", path, got.c_str()); failures++; }
}
static void check_led(bool online, bool known, bool on, bool pending, bool failed, Led want) {
  if (led(online, known, on, pending, failed) != want) { std::printf("FAIL led\\n"); failures++; }
}
int main() {
${lines.map((l) => `  ${l}`).join('\n')}
  return failures == 0 ? 0 : 1;
}
`,
    );
    const bin = join(dir, 'switch_test');
    execFileSync('g++', [
      '-std=c++17',
      '-Wall',
      '-Wextra',
      '-Werror',
      '-I',
      RUNTIME,
      src,
      '-o',
      bin,
    ]);
    expect(execFileSync(bin, { encoding: 'utf8' })).toBe('');
  });
});

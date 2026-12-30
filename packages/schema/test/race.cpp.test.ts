// The firmware's race timer maths and text (esphelm_race.h) must reproduce
// fixtures/race.cases.json, like race.ts does (race.test.ts).
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { PACKAGE_ROOT } from '../scripts/render.js';
import { RACE_CASES as C } from './fixtures.js';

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
    '\n*** g++ not found: SKIPPING the C++ race timer test (TS/C++ agreement NOT verified) ***\n',
  );
}

const b = (v: boolean) => (v ? 'true' : 'false');
const opt = (v: number | null) => (v === null ? 'false, 0' : `true, ${v}`);
const str = (v: string) => JSON.stringify(v);
const PHASE = {
  idle: 'Phase::IDLE',
  counting: 'Phase::COUNTING',
  racing: 'Phase::RACING',
} as const;
const BEEP = {
  none: 'Beep::NONE',
  short: 'Beep::SHORT',
  long: 'Beep::LONG',
  gun: 'Beep::GUN',
} as const;
const STATUS = {
  no_racer: 'LineStatus::NO_RACER',
  ping_both: 'LineStatus::PING_BOTH',
  ping_boat: 'LineStatus::PING_BOAT',
  ping_pin: 'LineStatus::PING_PIN',
  ok: 'LineStatus::OK',
} as const;

describe.skipIf(!compiler)('firmware race timer (esphelm_race.h)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'esphelm-race-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('reproduces every shared case', () => {
    const lines = [
      ...C.clockText.map((c) => `check_clock(${c.seconds}, ${str(c.expected)});`),
      ...C.countdownText.map(
        (c) =>
          `check_countdown(${PHASE[c.phase]}, ${opt(c.leftMs)}, ${opt(c.idleSeconds)}, ${str(c.expected)});`,
      ),
      ...C.caption.map(
        (c) => `check_text("caption", caption(${PHASE[c.phase]}), ${str(c.expected)});`,
      ),
      ...C.beep.map(
        (c) =>
          `check_int("beep", static_cast<int>(beep(${c.prevMs}, ${c.leftMs})), static_cast<int>(${BEEP[c.expected]}));`,
      ),
      ...C.distanceText.map((c) => `check_distance(${c.m}, "${c.unit}", ${str(c.expected)});`),
      ...C.lineTexts.map(
        (c) =>
          `check_line_texts(${STATUS[c.status]}, ${PHASE[c.phase]}, ${opt(c.distance)}, ${opt(c.seconds)}, "${c.unit}", ${str(c.expected.left)}, ${str(c.expected.right)}, ${b(c.ocs)});`,
      ),
      ...C.burnText.map(
        (c) => `check_burn(${PHASE[c.phase]}, ${opt(c.seconds)}, ${str(c.expected)});`,
      ),
      ...C.favouredText.map(
        (c) => `check_favoured(${opt(c.bias)}, "${c.unit}", ${str(c.expected)});`,
      ),
      ...C.rows.map((c, i) => {
        const e = c.expected;
        return `{ const int l[] = {${c.ladder.join(', ')}}; const bool w[] = {${c.want.map(b).join(', ')}}; const bool s[] = {${e.show.map(b).join(', ')}}; check_rows(${i}, rows(${c.width}, ${c.height}, l, ${c.ladder.length}, w), ${e.line}, ${e.button}, s, ${e.top}, ${e.height}); }`;
      }),
    ];
    const src = join(dir, 'race_test.cpp');
    writeFileSync(
      src,
      `#include <cmath>
#include <cstdio>
#include <cstring>
#include "esphelm_race.h"
using namespace esphelm::race;
static int failures = 0;
static void fail(const char *what, const char *got) { std::printf("FAIL %s: %s\\n", what, got); failures++; }
static void check_text(const char *what, const char *got, const char *want) {
  if (std::strcmp(got, want) != 0) fail(what, got);
}
static void check_int(const char *what, long long got, long long want) {
  if (got != want) { char t[32]; std::snprintf(t, sizeof(t), "%lld", got); fail(what, t); }
}
static const esphelm::units::UnitDef &unit(const char *id) { return *esphelm::units::find_unit(id); }
static void check_clock(double s, const char *want) { char t[16]; clock_text(s, t, sizeof(t)); check_text("clock", t, want); }
static void check_countdown(Phase p, bool hl, long long left, bool hi, double idle, const char *want) {
  char t[16]; countdown_text(p, hl, left, hi, idle, t, sizeof(t)); check_text("countdown", t, want);
}
static void check_favoured(bool hb, double bias, const char *u, const char *want) {
  char t[32]; favoured_text(hb, bias, unit(u), t, sizeof(t)); check_text("favoured", t, want);
}
static void check_distance(double m, const char *u, const char *want) {
  char t[24]; distance_text(m, unit(u), t, sizeof(t)); check_text("distance", t, want);
}
static void check_line_texts(LineStatus st, Phase p, bool hd, double distance, bool hs, double sec, const char *u,
                             const char *left, const char *right, bool want_ocs) {
  char a[40], c[40];
  line_texts(st, p, hd, distance, hs, sec, unit(u), a, c, sizeof(a));
  check_text("line left", a, left);
  check_text("line right", c, right);
  if (ocs(st, p, hd, distance) != want_ocs) fail("ocs", left);
}
static void check_burn(Phase p, bool hs, double s, const char *want) {
  char t[24]; burn_text(p, hs, s, t, sizeof(t)); check_text("burn", t, want);
}
static void check_rows(int i, Rows r, int line, int button, const bool *show, int top, int height) {
  bool ok = r.line == line && r.button == button && r.top == top && r.height == height;
  for (int k = 0; k < ROWS; k++) ok = ok && r.show[k] == show[k];
  if (!ok) { std::printf("FAIL rows %d: %d %d %d %d\\n", i, r.line, r.button, r.top, r.height); failures++; }
}
int main() {
  ${lines.join('\n  ')}
  std::printf("%d failures\\n", failures);
  return failures == 0 ? 0 : 1;
}
`,
    );
    const exe = join(dir, 'race_test');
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

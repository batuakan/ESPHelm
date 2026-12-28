// The firmware's performance and tack tile maths and text (esphelm_sailing.h) must reproduce
// fixtures/sailing.cases.json, like sailing.ts does (sailing.test.ts).
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { PACKAGE_ROOT } from '../scripts/render.js';
import { PERFORMANCE_ZONES } from '../src/index.js';
import { SAILING_CASES as C } from './fixtures.js';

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
    '\n*** g++ not found: SKIPPING the C++ sailing tiles test (TS/C++ agreement NOT verified) ***\n',
  );
}

const b = (v: boolean) => (v ? 'true' : 'false');
const opt = (v: number | null) => (v === null ? 'false, 0' : `true, ${v}`);
const str = (v: string) => JSON.stringify(v).replace(/°/g, '\\xC2\\xB0" "');
const STEER: Record<string, string> = { up: 'Steer::UP', down: 'Steer::DOWN' };
const STATE: Record<string, string> = {
  sail: 'TackState::SAIL',
  laying: 'TackState::LAYING',
  now: 'TackState::NOW',
  off: 'TackState::OFF',
};

describe.skipIf(!compiler)('firmware sailing tiles (esphelm_sailing.h)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'esphelm-sailing-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('reproduces every shared case', () => {
    const lines = [
      // The default zones (PERFORMANCE_ZONES): alarm to the first bound, warn to the second.
      `if (DEFAULT_ALARM_BELOW != ${PERFORMANCE_ZONES[0].to} || DEFAULT_WARN_BELOW != ${PERFORMANCE_ZONES[1].to}) fail("default zones", "");`,
      ...C.polarPercent.map(
        (c) =>
          `check_percent(${opt(c.ratio)}, ${opt(c.speed)}, ${opt(c.polarSpeed)}, ${b(c.expected !== null)}, ${c.expected ?? 0}, ${str(c.text)});`,
      ),
      ...C.steerHint.map(
        (c) =>
          `check_steer(${opt(c.twa)}, ${opt(c.target)}, ${c.expected === null ? 'Steer::NONE' : STEER[c.expected]}, ${str(c.text)});`,
      ),
      ...C.fallbackVmg.map(
        (c) => `check_near("vmg", fallback_vmg(${c.speed}, ${c.twa}), ${c.expected});`,
      ),
      ...C.speedText.map((c) => `check_speed(${opt(c.si)}, "${c.unit}", ${str(c.expected)});`),
      ...C.angleText.map((c) => `check_angle(${opt(c.deg)}, ${str(c.expected)});`),
      ...C.tackHeadings.map(
        (c) =>
          `check_headings(${c.twd}, ${c.heading}, ${opt(c.beat)}, ${opt(c.gybe)}, ${b(c.expected.upwind)}, ${b(c.expected.starboard)}, ${c.expected.angle}, ${c.expected.current}, ${c.expected.next});`,
      ),
      ...C.laylineLegs.map(
        (c) =>
          `check_legs(${c.bearing}, ${c.distance}, ${c.current}, ${c.next}, ${c.expected.a}, ${c.expected.b});`,
      ),
      ...C.tackAdvice.map(
        (c) =>
          `check_advice(${c.a}, ${c.b}, ${opt(c.sog)}, ${STATE[c.expected.state]}, ${c.expected.toLayline}, ${c.expected.after}, ${opt(c.expected.seconds)});`,
      ),
      ...C.headingText.map((c) => `check_heading(${opt(c.deg)}, ${str(c.expected)});`),
      ...C.distanceText.map((c) => `check_distance(${c.m}, "${c.unit}", ${str(c.expected)});`),
      ...C.texts.map((c) => {
        const a = c.advice;
        return `check_texts(${STATE[a.state]}, ${a.toLayline}, ${a.after}, ${opt(a.seconds)}, ${b(c.upwind)}, ${b(c.starboard)}, "${c.unit}", ${str(c.caption)}, ${str(c.advice_texts.left)}, ${str(c.advice_texts.right)}, ${str(c.after)});`;
      }),
      ...C.rows.map((c, i) => {
        const e = c.expected;
        const drop = c.tile === 'performance' ? 'PERFORMANCE_DROP' : 'TACK_DROP';
        return `{ const int l[] = {${c.ladder.join(', ')}}; const bool w[] = {${c.want.map(b).join(', ')}}; const bool s[] = {${e.show.map(b).join(', ')}}; check_rows(${i}, rows(${c.width}, ${c.height}, l, ${c.ladder.length}, w, ${drop}, ${c.want.length}), ${e.line}, s, ${c.want.length}, ${e.top}, ${e.height}); }`;
      }),
    ];
    const src = join(dir, 'sailing_test.cpp');
    writeFileSync(
      src,
      `#include <cmath>
#include <cstdio>
#include <cstring>
#include "esphelm_sailing.h"
using namespace esphelm::sailing;
static int failures = 0;
static void fail(const char *what, const char *got) { std::printf("FAIL %s: %s\\n", what, got); failures++; }
static void check_text(const char *what, const char *got, const char *want) {
  if (std::strcmp(got, want) != 0) fail(what, got);
}
static void check_near(const char *what, double got, double want) {
  if (std::fabs(got - want) > 1e-4) { char b[32]; std::snprintf(b, sizeof(b), "%f", got); fail(what, b); }
}
static const esphelm::units::UnitDef &unit(const char *id) { return *esphelm::units::find_unit(id); }
static void check_percent(bool hr, double r, bool hs, double s, bool hp, double p, bool has, double want, const char *text) {
  double out = 0;
  const bool got = polar_percent(hr, r, hs, s, hp, p, out);
  if (got != has) fail("percent has", "");
  if (has) check_near("percent", out, want);
  char t[16];
  percent_text(got, out, t, sizeof(t));
  check_text("percent text", t, text);
}
static void check_steer(bool ha, double a, bool ht, double t, Steer want, const char *text) {
  const Steer s = steer_hint(ha, a, ht, t);
  if (s != want) fail("steer", "");
  check_text("steer text", steer_text(s), text);
}
static void check_speed(bool has, double si, const char *u, const char *want) {
  char t[16];
  speed_text(has, si, unit(u), t, sizeof(t));
  check_text("speed", t, want);
}
static void check_angle(bool has, double deg, const char *want) {
  char t[16];
  angle_text(has, deg, t, sizeof(t));
  check_text("angle", t, want);
}
static void check_headings(double twd, double hdg, bool hb, double beat, bool hg, double gybe, bool up, bool stbd,
                           double angle, double cur, double next) {
  const TackHeadings h = tack_headings(twd, hdg, hb, beat, hg, gybe);
  if (h.upwind != up || h.starboard != stbd) fail("headings side", "");
  check_near("angle", h.angle, angle);
  check_near("current", h.current, cur);
  check_near("next", h.next, next);
}
static void check_legs(double brg, double d, double cur, double next, double a, double b) {
  double ga, gb;
  layline_legs(brg, d, cur, next, ga, gb);
  check_near("leg a", ga, a);
  check_near("leg b", gb, b);
}
static void check_advice(double a, double b, bool hs, double sog, TackState st, double to, double after, bool hsec,
                         double sec) {
  const TackAdvice t = tack_advice(a, b, hs, sog);
  if (t.state != st) fail("advice state", "");
  check_near("to layline", t.to_layline, to);
  check_near("after", t.after, after);
  if (t.has_seconds != hsec) fail("advice seconds", "");
  if (hsec) check_near("seconds", t.seconds, sec);
}
static void check_heading(bool has, double deg, const char *want) {
  char t[16];
  heading_text(has, deg, t, sizeof(t));
  check_text("heading", t, want);
}
static void check_distance(double m, const char *u, const char *want) {
  char t[24];
  distance_text(m, unit(u), t, sizeof(t));
  check_text("distance", t, want);
}
static void check_texts(TackState st, double to, double after, bool hsec, double sec, bool up, bool stbd, const char *u,
                        const char *caption, const char *left, const char *right, const char *then) {
  TackAdvice a;
  a.state = st;
  a.to_layline = to;
  a.after = after;
  a.has_seconds = hsec;
  a.seconds = sec;
  check_text("caption", tack_caption(up), caption);
  char l[40], r[40], t[40];
  advice_texts(a, up, unit(u), l, r, sizeof(l));
  check_text("advice left", l, left);
  check_text("advice right", r, right);
  after_text(a, stbd, unit(u), t, sizeof(t));
  check_text("after", t, then);
}
static void check_rows(int i, Rows r, int line, const bool *show, int n, int top, int height) {
  bool ok = r.line == line && r.top == top && r.height == height;
  for (int k = 0; k < n; k++) ok = ok && r.show[k] == show[k];
  if (!ok) { std::printf("FAIL rows %d: %d %d %d\\n", i, r.line, r.top, r.height); failures++; }
}
int main() {
  ${lines.join('\n  ')}
  std::printf("%d failures\\n", failures);
  return failures == 0 ? 0 : 1;
}
`,
    );
    const exe = join(dir, 'sailing_test');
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

/**
 * The firmware's tide tile maths, text and layout (esphelm_tide.h) and its answer parser
 * (tide_parse.h, ADR-0057) must reproduce packages/schema/fixtures/tide.cases.json, as tide.ts and
 * validateTide() do (packages/schema/test/tide.test.ts). Built with g++.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { TIDE_CASES } from '../../packages/schema/test/fixtures.js';
import { TIDE_FETCH } from '../../packages/schema/src/index.js';
import { arduinoJsonSrc } from './arduinojson.js';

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
  console.warn('\n*** g++ not found: SKIPPING the firmware tide test ***\n');
}

const str = (v: string) => JSON.stringify(v);
/** A C++ string literal for any bytes (JSON escapes are not all valid in C++). */
const bytes = (v: string) =>
  `std::string(${JSON.stringify(Buffer.from(v, 'utf8').toString('base64'))})`;

describe.skipIf(!compiler)('firmware tide tile (esphelm_tide.h, tide_parse.h)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'esphelm-tide-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  function build(body: string[]): string {
    const src = join(dir, 'tide_test.cpp');
    const { series, extremes } = TIDE_CASES;
    writeFileSync(
      src,
      `#include <cstdio>
#include <memory>
#include <string>
#include "tide_parse.h"
using namespace esphelm;
using namespace esphelm::tide;
static int failures = 0;
static std::string b64(const std::string &in) {
  static const std::string A = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  std::string out; int val = 0, bits = -8;
  for (char c : in) { if (c == '=') break; val = (val << 6) + (int) A.find(c); bits += 6;
    if (bits >= 0) { out.push_back(char((val >> bits) & 0xFF)); bits -= 8; } }
  return out;
}
[[maybe_unused]] static void check_str(const char *what, const std::string &got, const char *want) {
  if (got != want) { std::printf("FAIL %s: \\"%s\\", want \\"%s\\"\\n", what, got.c_str(), want); failures++; }
}
[[maybe_unused]] static void check_int(const char *what, long long got, long long want) {
  if (got != want) { std::printf("FAIL %s: %lld, want %lld\\n", what, got, want); failures++; }
}
[[maybe_unused]] static void check_num(const char *what, double got, double want) {
  if (std::fabs(got - want) > 1e-5) { std::printf("FAIL %s: %.9g, want %.9g\\n", what, got, want); failures++; }
}
static const float LEVELS[] = {${series.levels.join(', ')}};
static const Series S = {${series.start}LL, ${series.step}, LEVELS, ${series.levels.length}};
static const Extreme E[] = {${extremes.map((e) => `{${e.time}LL, ${e.level}f, ${e.high}}`).join(', ')}};
static const int EN = ${extremes.length};
int main() {
${body.join('\n')}
  std::printf("%d failures\\n", failures);
  return failures == 0 ? 0 : 1;
}
`,
    );
    const exe = join(dir, 'tide_test');
    execFileSync('g++', [
      '-std=c++17',
      '-Wall',
      '-Wextra',
      '-Werror',
      '-O1',
      `-I${RUNTIME}`,
      `-I${arduinoJsonSrc()}`,
      src,
      '-o',
      exe,
    ]);
    try {
      return execFileSync(exe, { encoding: 'utf8' });
    } catch (e) {
      return (e as { stdout: string }).stdout;
    }
  }

  it('reproduces every shared case', () => {
    const lines: string[] = [
      ...TIDE_CASES.levelAt.map((c) =>
        c.expected === null
          ? `{ double v; check_int("levelAt ${c.t} outside", level_at(S, ${c.t}, v), 0); }`
          : `{ double v = NAN; check_int("levelAt ${c.t}", level_at(S, ${c.t}, v), 1); check_num("levelAt ${c.t}", v, ${c.expected}); }`,
      ),
      ...TIDE_CASES.next.map(
        (c) => `{ const Extreme *h, *l; next(E, EN, ${c.t}, h, l);
  check_int("next high ${c.t}", h ? h->time : -1, ${c.high ?? -1}LL); check_int("next low ${c.t}", l ? l->time : -1, ${c.low ?? -1}LL); }`,
      ),
      ...TIDE_CASES.rising.map(
        (c) =>
          `check_int("rising ${c.t}", rising(S, E, EN, ${c.t}), ${c.expected === null ? -1 : Number(c.expected)});`,
      ),
      ...TIDE_CASES.range.map((c) => {
        const keel = c.keel ?? 'NAN';
        return c.expected === null
          ? `{ double lo, hi; check_int("range ${c.from} none", range(S, E, EN, ${c.from}, ${c.to}, lo, hi, ${keel}), 0); }`
          : `{ double lo = 0, hi = 0; check_int("range ${c.from}", range(S, E, EN, ${c.from}, ${c.to}, lo, hi, ${keel}), 1);
  check_num("range lo ${c.from} ${keel}", lo, ${c.expected.lo}); check_num("range hi ${c.from} ${keel}", hi, ${c.expected.hi}); }`;
      }),
      ...TIDE_CASES.keel.map((c) => {
        const head = `{ Keel k; const bool ok = keel(S, E, EN, ${c.now}, ${c.to}, ${c.underKeel}, k);
  check_int("keel ${c.note}", ok, ${c.expected !== null});`;
        if (c.expected === null) return head + ' }';
        return `${head}
  check_num("keel level ${c.note}", k.level, ${c.expected.level}); check_num("keel least ${c.note}", k.least, ${c.expected.least});
  check_int("keel dry ${c.note}", k.has_dry ? k.dry : -1, ${c.expected.dry ?? -1}LL); }`;
      }),
      ...TIDE_CASES.keelShown.map(
        (c, i) => `{ Keel k; k.least = ${c.least};
  check_int("keelShown ${i}", keel_shown(k, ${c.shallow}, ${c.speed ?? 'NAN'}), ${c.expected}); }`,
      ),
      ...TIDE_CASES.keelText.map(
        (
          c,
        ) => `{ Keel k; k.least = ${c.least}; k.has_dry = ${c.dry !== null}; k.dry = ${c.dry ?? 0}LL;
  check_str("keelText ${c.expected}", keel_text(k, ${c.now}LL, ${c.offset}, ${c.hour12}, ${c.unit === 'ft'}), ${str(c.expected)}); }`,
      ),
      ...TIDE_CASES.fit.map((c, i) => {
        const e = c.expected;
        return `{ const Fit f = fit(${c.width}, ${c.height}, ${c.line}, ${c.header});
  check_int("fit ${i} plot", f.plot, ${e.plot}); check_int("fit ${i} rows", f.rows, ${e.rows});
  check_int("fit ${i} oneRow", f.one_row, ${e.oneRow}); check_int("fit ${i} long", f.long_text, ${e.long});
  check_int("fit ${i} labels", f.labels, ${e.labels}); }`;
      }),
      ...TIDE_CASES.height.map(
        (c) =>
          `check_str("height ${c.m} ${c.unit}", height(${c.m ?? 'NAN'}, ${c.unit === 'ft'}), ${str(c.expected)});`,
      ),
      ...TIDE_CASES.time.map(
        (c) =>
          `check_str("time ${c.utc} ${c.offset}", time(${c.utc}LL, ${c.offset}, ${c.hour12}), ${str(c.expected)});`,
      ),
      ...TIDE_CASES.extremeText.map(
        (c) =>
          `check_str("extreme ${c.expected}", extreme_text(${c.high}, ${str(c.time)}, ${str(c.height)}, ${c.long}), ${str(c.expected)});`,
      ),
      ...TIDE_CASES.caption.map(
        (c) =>
          `check_str("caption ${c.expected}", caption(${str(c.label)}, ${c.station === null ? 'nullptr' : str(c.station)}, ${c.noStation}), ${str(c.expected)});`,
      ),
      ...TIDE_CASES.answers.map((c) => {
        const head = `{ auto d = std::make_unique<Data>(); const char *why = ""; const std::string body = b64(${bytes(c.raw)});
  const bool ok = parse(body.data(), body.size(), *d, why);
  if (ok != ${c.ok}) { std::printf("FAIL answer ${c.note}: %d (%s)\\n", ok, why); failures++; }`;
        if (!c.ok) return head + ' }';
        return `${head}
  if (ok) { check_int("levels ${c.note}", d->count, ${c.levels}); check_int("extremes ${c.note}", d->extreme_count, ${c.extremes}); } }`;
      }),
    ];
    const out = build(lines);
    expect(out.trim().split('\n').pop()).toBe('0 failures');
    expect(out).not.toContain('FAIL');
  }, 120_000);

  it('refuses a body over the limit, ignores fields it does not know', () => {
    const big = `{"updated":"x","levels":[]}${' '.repeat(TIDE_FETCH.maxBody)}`;
    const extra = JSON.stringify({
      updated: '2030-01-07T10:00:00Z',
      start: '2030-01-06T22:00:00Z',
      step: 900,
      levels: [1, 2],
      extremes: [],
      later: 1,
    });
    const out = build([
      `{ auto d = std::make_unique<Data>(); const char *why = ""; const std::string body = b64(${bytes(big)});
  check_int("big", parse(body.data(), body.size(), *d, why), 0); check_str("why", why, "too large"); }`,
      `{ auto d = std::make_unique<Data>(); const char *why = ""; const std::string body = b64(${bytes(extra)});
  check_int("extra field", parse(body.data(), body.size(), *d, why), 1);
  check_int("start", d->start, 1894010400LL - 12 * 3600); check_int("step", d->step, 900); }`,
    ]);
    expect(out).not.toContain('FAIL');
  }, 120_000);
});

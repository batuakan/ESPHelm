/**
 * The firmware's forecast tile text and layout (esphelm_forecast.h) and its answer parser
 * (forecast_parse.h, ADR-0055) must reproduce packages/schema/fixtures/forecast.cases.json, as
 * forecast.ts and validateForecast() do (packages/schema/test/forecast.test.ts). Built with g++.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { FORECAST_CASES } from '../../packages/schema/test/fixtures.js';
import { FORECAST_FETCH } from '../../packages/schema/src/index.js';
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
  console.warn('\n*** g++ not found: SKIPPING the firmware forecast test ***\n');
}

const str = (v: string) => JSON.stringify(v);
/** A C++ string literal for any bytes (JSON escapes are not all valid in C++). */
const bytes = (v: string) =>
  `std::string(${JSON.stringify(Buffer.from(v, 'utf8').toString('base64'))})`;

describe.skipIf(!compiler)('firmware forecast tile (esphelm_forecast.h, forecast_parse.h)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'esphelm-forecast-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  function build(body: string[]): string {
    const src = join(dir, 'forecast_test.cpp');
    writeFileSync(
      src,
      `#include <cstdio>
#include <string>
#include "forecast_parse.h"
using namespace esphelm;
using namespace esphelm::forecast;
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
[[maybe_unused]] static void check_int(const char *what, long got, long want) {
  if (got != want) { std::printf("FAIL %s: %ld, want %ld\\n", what, got, want); failures++; }
}
[[maybe_unused]] static void check_num(const char *what, float got, double want) {
  if (std::isnan(want) ? !std::isnan(got) : std::fabs(got - want) > 1e-4) {
    std::printf("FAIL %s: %g, want %g\\n", what, got, want); failures++; }
}
int main() {
${body.join('\n')}
  std::printf("%d failures\\n", failures);
  return failures == 0 ? 0 : 1;
}
`,
    );
    const exe = join(dir, 'forecast_test');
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
      ...FORECAST_CASES.weekdays.map(
        (c) =>
          `check_str("weekday ${c.date}", weekday_text(${str(c.date)}, ${c.today ?? 0}, ${c.today !== null}), ${str(c.expected)});`,
      ),
      ...FORECAST_CASES.temps.map(
        (c) =>
          `check_str("temps", temps(${str(c.high)}, ${str(c.low)}, ${str(c.unit)}), ${str(c.expected)});`,
      ),
      ...FORECAST_CASES.rain.map(
        (c) => `check_str("rain ${c.m}", rain(${c.m ?? 'NAN'}), ${str(c.expected)});`,
      ),
      ...FORECAST_CASES.wind.map(
        (c) =>
          `check_str("wind", wind(${str(c.speed)}, ${str(c.gust)}, ${str(c.unit)}), ${str(c.expected)});`,
      ),
      ...FORECAST_CASES.arrow.map(
        (c, i) =>
          `{ const double a = arrow_degrees(${c.dir ?? 'NAN'}); check_int("arrow ${i}", std::isnan(a) ? -1 : static_cast<int>(std::lround(a * 10)), ${c.expected === null ? -1 : Math.round(c.expected * 10)}); }`,
      ),
      ...FORECAST_CASES.fit.map((c, i) => {
        const e = c.expected;
        return `{ const Fit f = fit(${c.width}, ${c.height}, ${c.line}, ${c.header}, ${c.days}, ${c.third});
  check_int("fit ${i} count", f.count, ${e.count}); check_int("fit ${i} vertical", f.vertical, ${e.vertical});
  check_int("fit ${i} third", f.third, ${e.third}); check_int("fit ${i} icon", f.icon, ${e.icon}); }`;
      }),
      ...FORECAST_CASES.answers.map((c) => {
        const head = `{ Data d; const char *why = ""; const std::string body = b64(${bytes(c.raw)});
  const bool ok = parse(body.data(), body.size(), d, why);
  if (ok != ${c.ok}) { std::printf("FAIL answer ${c.note}: %d (%s)\\n", ok, why); failures++; }`;
        if (!c.ok) return head + ' }';
        const lines = [head, `  check_int("days ${c.note}", d.count, ${c.days});`];
        const f = c.first;
        if (f) {
          lines.push(`  check_str("date", d.days[0].date, ${str(String(f.date))});`);
          const icon =
            f.icon === null ? 'weather_shapes::NONE' : `icon_named(${str(String(f.icon))})`;
          lines.push(`  check_int("icon", d.days[0].icon, ${icon});`);
          lines.push(`  check_str("text", d.days[0].text, ${str(String(f.text ?? ''))});`);
          for (const k of ['low', 'high', 'wind', 'gust', 'dir', 'rain'])
            lines.push(
              `  check_num("${k}", d.days[0].${k}, ${typeof f[k] === 'number' ? f[k] : 'NAN'});`,
            );
        }
        return lines.join('\n') + ' }';
      }),
    ];
    const out = build(lines);
    expect(out.trim().split('\n').pop()).toBe('0 failures');
    expect(out).not.toContain('FAIL');
  }, 120_000);

  it('refuses a body over the limit and keeps the last answer', () => {
    const big = `{"updated":"x","days":[]}${' '.repeat(FORECAST_FETCH.maxBody)}`;
    const out = build([
      `{ Data d; d.count = 3; const char *why = ""; const std::string body = b64(${bytes(big)});
  check_int("big", parse(body.data(), body.size(), d, why), 0); check_int("kept", d.count, 3); }`,
      `{ Data d; const char *why = ""; const std::string body = "{\\"updated\\":\\"2026-12-16T09:00:00Z\\",\\"days\\":[],\\"later\\":1}";
  check_int("extra field", parse(body.data(), body.size(), d, why), 1); check_int("updated", (long) d.updated, 1797411600); }`,
    ]);
    expect(out).not.toContain('FAIL');
  }, 120_000);
});

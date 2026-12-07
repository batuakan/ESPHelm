/**
 * The firmware's history answer parser (esphelm_history_backfill.h, ADR-0049) must accept
 * exactly the answers fixtures/history-backfill.cases.json says a display accepts, built as the
 * schema test builds them, and convert them to display units. Built with g++.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  HISTORY_BACKFILL_CASES,
  historyBackfillBody,
} from '../../packages/schema/test/fixtures.js';
import { HISTORY } from '../../packages/schema/src/index.js';
import { arduinoJsonSrc } from './arduinojson.js';

const FIRMWARE = join(dirname(fileURLToPath(import.meta.url)), '..');
const RUNTIME = join(FIRMWARE, 'components/esphelm_runtime');

interface DriverLine {
  ok: boolean;
  why: string;
  first?: [number, number, number] | null;
  gaps?: number;
}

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
  console.warn('\n*** g++ not found: SKIPPING the firmware history answer test ***\n');
}

describe.skipIf(!compiler)('firmware history answer parser', () => {
  const dir = mkdtempSync(join(tmpdir(), 'esphelm-history-backfill-'));
  const exe = join(dir, 'history_backfill_driver');
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  beforeAll(() => {
    execFileSync('g++', [
      '-std=c++17',
      '-Wall',
      '-Wextra',
      '-Werror',
      '-O1',
      `-I${RUNTIME}`,
      `-I${arduinoJsonSrc()}`,
      join(RUNTIME, 'value_history.cpp'),
      join(FIRMWARE, 'test/cpp/history_backfill_driver.cpp'),
      '-o',
      exe,
    ]);
  }, 120_000);

  function run(entries: { body: string; key: string; windows: number; unit?: string }[]) {
    const file = join(dir, 'in.json');
    writeFileSync(file, JSON.stringify(entries));
    return execFileSync(exe, [file], { encoding: 'utf8', maxBuffer: 1 << 24 })
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as DriverLine);
  }

  it('agrees with the shared cases', () => {
    const lines = run(
      HISTORY_BACKFILL_CASES.map((c) => ({
        body: historyBackfillBody(c),
        key: c.key,
        windows: c.windows,
        ...(c.unit ? { unit: c.unit } : {}),
      })),
    );
    HISTORY_BACKFILL_CASES.forEach((c, i) => {
      const line = lines[i]!;
      expect(line.ok, `${c.note}: ${line.why}`).toBe(c.expected.ok);
      if (!c.expected.ok) return;
      expect(line.gaps, c.note).toBe(c.expected.gaps);
      if (c.expected.first === null) expect(line.first, c.note).toBeNull();
      else c.expected.first!.forEach((v, k) => expect(line.first![k], c.note).toBeCloseTo(v, 3));
    });
  });

  it('takes whitespace and either field order, refuses an oversized or trailing body', () => {
    const point = '[ 1 , 2 , 3 ]';
    const window = `[ ${Array<string>(HISTORY.points).fill(point).join(' ,\n ')} ]`;
    const lines = run([
      { body: ` { "windows" : [ ${window} ] , "key" : "a" } `, key: 'a', windows: 1 },
      { body: `{"key":"a","windows":[${window}]} x`, key: 'a', windows: 1 },
      {
        body: `{"key":"a","windows":[${window}]}${' '.repeat(HISTORY.backfillMaxBody)}`,
        key: 'a',
        windows: 1,
      },
      { body: `{"key":"a","key":"a","windows":[${window}]}`, key: 'a', windows: 1 },
      { body: `{"key":"a"}`, key: 'a', windows: 1 },
      { body: `{"key":"a","windows":[${window.replace('1 ', '0x1 ')}]}`, key: 'a', windows: 1 },
      { body: `{"key":"a","windows":[${window.replace('1 ', '1e999 ')}]}`, key: 'a', windows: 1 },
      { body: `{"key":"a","windows":[${window.replace('1 ', '+1 ')}]}`, key: 'a', windows: 1 },
      { body: `{"key":"a","windows":[${window.replace('1 ', '-0.5e-3 ')}]}`, key: 'a', windows: 1 },
      { body: '', key: 'a', windows: 1 },
    ]);
    expect(lines.map((l) => l.ok)).toEqual([
      true,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      true,
      false,
    ]);
    expect(lines[0]!.first).toEqual([1, 2, 3]);
  });
});

// One version for the firmware, the plugin and its editor (ADR-0050): what a display reports, what
// the SignalK App Store lists and what the editor ships are the same number. @esphelm/schema keeps its
// own (the layout contract; its major version says when layouts stop being compatible).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const pkg = (ws: string) =>
  (JSON.parse(readFileSync(join(root, ws, 'package.json'), 'utf8')) as { version: string }).version;

function firmwareVersion(): string {
  const header = readFileSync(
    join(root, 'firmware/components/esphelm_runtime/esphelm_runtime.h'),
    'utf8',
  );
  const version = /#define ESPHELM_FIRMWARE_VERSION "([^"]+)"/.exec(header)?.[1];
  if (!version) throw new Error('ESPHELM_FIRMWARE_VERSION not found in esphelm_runtime.h');
  return version;
}

describe('release versions (ADR-0050)', () => {
  it('the plugin has the firmware version', () => {
    expect(pkg('packages/plugin')).toBe(firmwareVersion());
  });
  it('the editor has the firmware version', () => {
    expect(pkg('packages/editor')).toBe(firmwareVersion());
  });
});

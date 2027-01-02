import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LABEL_PATTERN, validateHello, type Hello, type Layout } from '@esphelm/schema';
import { afterEach, describe, expect, it } from 'vitest';
import {
  COLOR_TILES,
  DEMO_DISPLAYS,
  FONT_LADDERS,
  MONO_TILES,
  isCustomDemoId,
  isDemoId,
} from '../src/demo.js';
import { ADMIN, device, fixture, startHarness, type Harness } from './harness.js';

const COMPONENTS = join(dirname(fileURLToPath(import.meta.url)), '../../../firmware/components');
const minimal = fixture<Layout>('valid/minimal.json');
const p4 = fixture<Hello>('hello/valid/p4.json');
const [d720, dMono, dCyd] = DEMO_DISPLAYS.map((d) => d.hello);

/**
 * The tile names a tile set's tile_types() lists first, in the C++ source, then those behind a
 * build option on by default (`#ifdef USE_ESPHELM_…`: the specialist tiles, ADR-0064).
 */
function tileTypes(file: string): string[] {
  const src = readFileSync(join(COMPONENTS, file), 'utf8');
  const list = /tile_types\([^)]*\)\s*\{\s*for \(const char \*t : \{([^}]*)\}/.exec(src)?.[1];
  const optional =
    /#ifdef USE_ESPHELM_\w+\s+(?:\/\/[^\n]*\s+)*for \(const char \*t : \{([^}]*)\}/.exec(src)?.[1];
  return [...`${list ?? ''} ${optional ?? ''}`.matchAll(/"([a-z_]+)"/g)].map((m) => m[1]!);
}

describe('demo displays (ADR-0041)', () => {
  let h: Harness;
  afterEach(() => h?.close());
  const api = (method: string, path: string, body?: unknown) =>
    h.call(method, `/plugins/esphelm/api${path}`, { as: ADMIN, body });
  const devices = async () =>
    (await (await api('GET', '/devices')).json()) as {
      id: string;
      name?: string;
      state: string;
      demo?: boolean;
      customDemo?: boolean;
      layoutId?: string;
      hello: Hello;
    }[];

  it('have valid hellos and list the tile sets the firmware has', () => {
    for (const d of DEMO_DISPLAYS) {
      expect(validateHello(d.hello).ok, d.name).toBe(true);
      expect(isDemoId(d.hello.deviceId)).toBe(true);
      expect(d.hello.capabilities.ota).toBeUndefined();
      // The editor names a new layout after its display; layout names are display text.
      expect(new RegExp(LABEL_PATTERN, 'u').test(d.name), d.name).toBe(true);
    }
    expect(tileTypes('esphelm_tiles_color/tiles_color.cpp')).toEqual([...COLOR_TILES]);
    expect(tileTypes('esphelm_tiles_mono/tiles_mono.cpp')).toEqual([...MONO_TILES]);
    expect(dCyd!.widgets).not.toContain('chart');
    expect(d720!.widgets).toContain('chart');
    expect(d720!.display).toMatchObject({ width: 720, height: 720 });
    expect(dMono!.display.kind).toBe('mono');
    expect(isDemoId(p4.deviceId)).toBe(false);
  });

  it('are listed adopted when on, keep their name and layout, and go when turned off', async () => {
    h = await startHarness({ demoDisplays: true });
    const list = await devices();
    expect(list.map((d) => [d.name, d.state, d.demo])).toEqual(
      DEMO_DISPLAYS.map((d) => [d.name, 'adopted', true]),
    );
    expect((await api('PUT', '/layouts/minimal', minimal)).status).toBe(200);
    const put = await api('PUT', `/devices/${d720!.deviceId}`, {
      layoutId: 'minimal',
      name: 'Mine',
    });
    expect(put.status).toBe(200);
    // Saving a demo's layout publishes no version: nothing subscribes to it.
    expect(h.deltas.some((x) => JSON.stringify(x).includes(d720!.deviceId))).toBe(false);

    h.restart();
    const again = (await devices()).find((d) => d.id === d720!.deviceId);
    expect(again).toMatchObject({ name: 'Mine', layoutId: 'minimal', demo: true });

    h.restart({ demoDisplays: false });
    expect(await devices()).toEqual([]);
    expect((await api('GET', '/layouts/minimal')).status).toBe(200);
  });

  it('never reach the device side and cannot be deleted or updated', async () => {
    h = await startHarness({ demoDisplays: true });
    const id = d720!.deviceId;
    const hello = await h.call('POST', '/signalk/v1/api/esphelm/devices/hello', {
      as: ADMIN,
      body: d720,
    });
    expect(hello.status).toBe(403);
    expect(await hello.json()).toMatchObject({ error: 'DEMO_DEVICE' });
    await api('PUT', '/layouts/minimal', minimal);
    await api('PUT', `/devices/${id}`, { layoutId: 'minimal' });
    const layout = await h.call('GET', `/signalk/v1/api/esphelm/devices/${id}/layout`, {
      as: device(id),
    });
    expect(layout.status).toBe(404);
    const del = await api('DELETE', `/devices/${id}`);
    expect(del.status).toBe(409);
    expect(await del.json()).toMatchObject({ error: 'DEMO_DEVICE' });
    const update = await api('POST', `/devices/${id}/update`, { buildId: 'x' });
    expect(update.status).toBe(409);
    expect(await update.json()).toMatchObject({ error: 'DEMO_DEVICE' });
  });

  it('get the same compatibility checks as real displays', async () => {
    h = await startHarness({ demoDisplays: true });
    const chart = fixture<Layout>('valid/chart-tiles.json');
    expect((await api('PUT', `/layouts/${chart.id}`, chart)).status).toBe(200);
    const res = await api('PUT', `/devices/${dCyd!.deviceId}`, { layoutId: chart.id });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: 'INCOMPATIBLE' });
  });

  it('are off unless the service is started with them', async () => {
    h = await startHarness();
    expect(await devices()).toEqual([]);
  });

  it('of your own size and kind are added, kept, renamed and deleted', async () => {
    h = await startHarness({ demoDisplays: true });
    const add = await api('POST', '/demos', { width: 1024, height: 600, kind: 'color' });
    expect(add.status).toBe(201);
    const { device: wide } = (await add.json()) as {
      device: { id: string; name: string; customDemo?: boolean; hello: Hello };
    };
    expect(isCustomDemoId(wide.id)).toBe(true);
    expect(wide).toMatchObject({ name: 'Demo 1024x600', customDemo: true, state: 'adopted' });
    expect(validateHello(wide.hello).ok).toBe(true);
    expect(wide.hello.display).toMatchObject({ width: 1024, height: 600 });
    expect(wide.hello.fontLineHeights).toEqual(FONT_LADDERS.large.fontLineHeights);
    expect(wide.hello.widgets).toContain('chart');

    const mono = (await (
      await api('POST', '/demos', { name: 'Chart table', width: 200, height: 200, kind: 'mono' })
    ).json()) as { device: { id: string; hello: Hello } };
    expect(mono.device.hello.display.kind).toBe('mono');
    expect(mono.device.hello.fontLineHeights).toEqual(FONT_LADDERS.mono.fontLineHeights);
    expect(mono.device.hello.capabilities.touch).toBe(false);

    // Built-in demos first, then the custom ones in the order added.
    expect((await devices()).map((d) => d.name)).toEqual([
      ...DEMO_DISPLAYS.map((d) => d.name),
      'Demo 1024x600',
      'Chart table',
    ]);
    expect((await devices()).filter((d) => d.customDemo).length).toBe(2);

    // A custom demo's layout is stored like any demo's, and its name can change.
    await api('PUT', '/layouts/minimal', minimal);
    expect(
      (await api('PUT', `/devices/${wide.id}`, { layoutId: 'minimal', name: 'Wide' })).status,
    ).toBe(200);
    const hello = await h.call('POST', '/signalk/v1/api/esphelm/devices/hello', {
      as: ADMIN,
      body: wide.hello,
    });
    expect(hello.status).toBe(403);

    // Kept over a restart and while demo displays are off.
    h.restart();
    expect((await devices()).find((d) => d.id === wide.id)).toMatchObject({
      name: 'Wide',
      layoutId: 'minimal',
    });
    h.restart({ demoDisplays: false });
    expect(await devices()).toEqual([]);
    expect((await api('POST', '/demos', { width: 480, height: 480, kind: 'color' })).status).toBe(
      409,
    );
    h.restart({ demoDisplays: true });
    expect((await devices()).map((d) => d.id)).toContain(mono.device.id);

    // Deleted, its layout stays; built-in ones still refuse.
    expect((await api('DELETE', `/devices/${wide.id}`)).status).toBe(204);
    expect((await devices()).map((d) => d.id)).not.toContain(wide.id);
    expect((await api('GET', '/layouts/minimal')).status).toBe(200);
    h.restart();
    expect((await devices()).map((d) => d.id)).not.toContain(wide.id);
    expect((await api('DELETE', `/devices/${d720!.deviceId}`)).status).toBe(409);
  });

  it('of your own are checked', async () => {
    h = await startHarness({ demoDisplays: true });
    for (const body of [
      { width: 100, height: 480, kind: 'color' },
      { width: 480, height: 480, kind: 'grey' },
      { width: 480, height: 480, kind: 'mono', fonts: 'large' },
      { width: 480, height: 480, kind: 'color', name: 'Bü' },
    ]) {
      const res = await api('POST', '/demos', body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(await res.json()).toMatchObject({ error: 'INVALID_DEMO' });
    }
    for (let i = 0; i < 20; i++)
      expect((await api('POST', '/demos', { width: 480, height: 480, kind: 'color' })).status).toBe(
        201,
      );
    const over = await api('POST', '/demos', { width: 480, height: 480, kind: 'color' });
    expect(over.status).toBe(409);
    expect(await over.json()).toMatchObject({ error: 'TOO_MANY_DEMOS' });
  });

  it('retired built-in demos with a layout become custom ones of their size, keeping it', async () => {
    h = await startHarness({ demoDisplays: true });
    await api('PUT', '/layouts/minimal', minimal);
    const file = join(h.dataDir, 'devices.json');
    const devicesJson = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    const old = (suffix: string, width: number, height: number, extra: object) => {
      const id = `de300000-0000-4000-8000-${suffix}`;
      devicesJson[id] = {
        id,
        state: 'adopted',
        name: `Demo ${width}x${height}`,
        hello: { ...d720!, deviceId: id, display: { width, height, rotation: 0 } },
        firstSeen: '2027-01-01T00:00:00.000Z',
        lastSeen: '2027-01-01T00:00:00.000Z',
        demo: true,
        ...extra,
      };
    };
    old('000000000480', 480, 480, { name: 'Mine', layoutId: 'minimal' });
    old('000000480320', 480, 320, {});
    writeFileSync(file, JSON.stringify(devicesJson));
    h.restart();
    const list = await devices();
    expect(list.some((d) => d.id.endsWith('000000000480') || d.id.endsWith('000000480320'))).toBe(
      false,
    );
    const mine = list.find((d) => d.name === 'Mine');
    expect(mine).toMatchObject({ customDemo: true, layoutId: 'minimal' });
    expect(mine!.hello.display).toMatchObject({ width: 480, height: 480 });
    expect(mine!.hello.fontLineHeights).toEqual(FONT_LADDERS.medium.fontLineHeights);
    // The one without a layout is simply gone, and nothing moves twice.
    expect(list.filter((d) => d.customDemo).length).toBe(1);
    h.restart();
    expect((await devices()).filter((d) => d.customDemo).length).toBe(1);
  });
});

/**
 * End-to-end check of signalk-esphelm inside a real signalk-server (security enabled):
 *   npm run build && npm run e2e -w signalk-esphelm
 * Needs `signalk-server` on PATH (or SIGNALK_SERVER=/path/to/bin/signalk-server). Uses a
 * throwaway config dir and free ports (scripts/sk-harness.ts); never touches ~/.signalk.
 * Tokens come from the real login and access-request flows.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PLUGIN_DIR, startSignalK, waitFor } from './sk-harness.js';
import { validateForecast, validateHistoryBackfill, validateTide } from '@esphelm/schema';

const SCHEMA_FIXTURES = join(PLUGIN_DIR, '../schema/fixtures');
const DEVICE_ID = '0b0b0b0b-1111-2222-0ba2-0000e2e00001';
const RO_DEVICE_ID = '0b0b0b0b-1111-2222-0ba2-0000e2e00002';

let failures = 0;
function check(label: string, ok: boolean, detail = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`);
  if (!ok) failures++;
}

const fixture = (rel: string): Record<string, unknown> =>
  JSON.parse(readFileSync(join(SCHEMA_FIXTURES, rel), 'utf8')) as Record<string, unknown>;

async function main(): Promise<void> {
  const sk = await startSignalK({
    chartSim: true,
    historySim: true,
    weatherSim: true,
    tideSim: true,
  });
  try {
    console.log(`signalk-server ${sk.version} (${sk.bin}) on ${sk.base}\n`);
    const { json, admin } = sk;

    const rw = await sk.deviceToken(DEVICE_ID, 'readwrite');
    const ro = await sk.deviceToken(RO_DEVICE_ID, 'readonly');
    check(
      'obtained admin and device tokens',
      admin.length > 20 && rw.length > 20 && ro.length > 20,
    );

    const hello = { ...fixture('hello/valid/p4.json'), deviceId: DEVICE_ID };
    const layout = fixture('valid/grid-2x2-values-480.json');
    const layoutPath = `/signalk/v1/api/esphelm/devices/${DEVICE_ID}/layout`;

    let r = await json('POST', '/signalk/v1/api/esphelm/devices/hello', undefined, hello);
    check('anonymous hello is rejected', r.status === 401, `${r.status} ${String(r.body?.error)}`);
    r = await json('POST', '/signalk/v1/api/esphelm/devices/hello', ro, {
      ...hello,
      deviceId: RO_DEVICE_ID,
    });
    check(
      'read-only device token is rejected',
      r.status === 403,
      `${r.status} ${String(r.body?.error)}`,
    );
    r = await json('POST', '/signalk/v1/api/esphelm/devices/hello', rw, hello);
    check(
      'read/write device hello registers a pending device',
      r.status === 200 && r.body.state === 'pending',
      JSON.stringify(r.body),
    );
    r = await json('GET', layoutPath, rw);
    check(
      'layout before adoption is 404 NOT_ADOPTED',
      r.status === 404 && r.body.error === 'NOT_ADOPTED',
    );
    r = await json('GET', '/plugins/esphelm/api/devices', rw);
    check('device token cannot use the editor API', r.status === 401, String(r.status));

    r = await json('PUT', `/plugins/esphelm/api/layouts/${String(layout.id)}`, admin, layout);
    check('admin saves a layout', r.status === 200, JSON.stringify(r.body));

    // Zones in SignalK metadata reach the editor's path list (ADR-0020), and a device can read them.
    const zones = [{ upper: 3, state: 'alarm' }];
    r = await json('PUT', '/signalk/v1/api/vessels/self/environment/depth/belowKeel/meta', admin, {
      value: { units: 'm', zones },
    });
    check('the server takes zones for a path', r.status === 202, String(r.status));
    // signalk-server 2.30+ only lists paths that have had a value (getAvailablePaths), as on a
    // boat with a depth sounder: send one.
    const depthSource = await sk.stream(admin);
    depthSource.ws.send(
      JSON.stringify({
        context: 'vessels.self',
        updates: [{ values: [{ path: 'environment.depth.belowKeel', value: 4.2 }] }],
      }),
    );
    await new Promise((res) => setTimeout(res, 500));
    depthSource.ws.close();
    r = await json('GET', '/plugins/esphelm/api/paths', admin);
    const listed = (r.body as unknown as { path: string; zones: unknown }[]).find(
      (p) => p.path === 'environment.depth.belowKeel',
    );
    check(
      "/api/paths carries a path's zones",
      JSON.stringify(listed?.zones) === JSON.stringify(zones),
      JSON.stringify(listed),
    );
    r = await json('GET', '/signalk/v1/api/vessels/self/environment/depth/belowKeel/meta', rw);
    check(
      'a device token reads the metadata',
      r.status === 200 && JSON.stringify(r.body.zones) === JSON.stringify(zones),
      `${r.status}`,
    );
    r = await json('PUT', `/plugins/esphelm/api/layouts/${String(layout.id)}`, admin, {
      ...layout,
      theme: 'dusk',
    });
    check(
      'invalid layout is rejected with error codes',
      r.status === 400 && JSON.stringify(r.body).includes('"pointer":"/theme"'),
      JSON.stringify(r.body),
    );
    r = await json('PUT', `/plugins/esphelm/api/devices/${DEVICE_ID}`, admin, {
      state: 'adopted',
      layoutId: layout.id,
      name: 'E2E display',
    });
    check(
      'admin adopts the device and assigns the layout',
      r.status === 200,
      JSON.stringify(r.body).slice(0, 120),
    );

    // Subscribe to the version path as the device would
    const { ws, messages } = await sk.stream(rw);
    const versionPath = `plugins.esphelm.${DEVICE_ID}.version`;
    const versions = () =>
      messages.flatMap((m) =>
        ((m as { updates?: { values?: { path: string; value: unknown }[] }[] }).updates ?? [])
          .flatMap((u) => u.values ?? [])
          .filter((v) => v.path === versionPath)
          .map((v) => v.value),
      );
    ws.send(
      JSON.stringify({
        context: 'vessels.self',
        subscribe: [{ path: versionPath, policy: 'instant' }],
      }),
    );

    r = await json('GET', layoutPath, rw);
    const etag = r.headers.get('etag');
    check(
      'adopted device gets its layout with an ETag',
      r.status === 200 && !!etag && JSON.stringify(r.body) === JSON.stringify(layout),
      String(etag),
    );
    check(
      'subscription replays the current version (= ETag)',
      await waitFor(() => versions().includes(etag)),
      JSON.stringify(versions()),
    );
    r = await json('GET', layoutPath, rw, undefined, { 'If-None-Match': etag ?? '' });
    check('If-None-Match with the current ETag gives 304', r.status === 304);
    r = await json('GET', layoutPath, undefined);
    check('anonymous layout request is rejected', r.status === 401);
    r = await json('GET', layoutPath, ro);
    check("another device's token cannot read this layout", r.status === 403);

    await json('PUT', `/plugins/esphelm/api/layouts/${String(layout.id)}`, admin, {
      ...layout,
      theme: 'night',
    });
    r = await json('GET', layoutPath, rw, undefined, { 'If-None-Match': etag ?? '' });
    const newEtag = r.headers.get('etag');
    check(
      'after an edit the device gets 200 with a new ETag',
      r.status === 200 && !!newEtag && newEtag !== etag,
      String(newEtag),
    );
    check(
      'the edit is pushed as a version delta',
      await waitFor(() => versions().includes(newEtag)),
      JSON.stringify(versions()),
    );
    r = await json('GET', '/signalk/v1/api/vessels/self', rw);
    check(
      'the SignalK data API still works next to the plugin routes',
      r.status === 200 && typeof r.body === 'object',
      String(r.status),
    );

    // Chart tiles (ADR-0012): the charts stand-in serves PNG tiles; displays get RGB565.
    r = await json('GET', '/plugins/esphelm/api/charts', admin);
    check(
      'the editor lists the charts of the charts plugin',
      Array.isArray(r.body) &&
        (r.body as unknown as { identifier: string; supported: boolean }[]).some(
          (c) => c.identifier === 'test-chart' && c.supported,
        ),
      JSON.stringify(r.body),
    );
    const tilePath = '/signalk/v1/api/esphelm/tiles/test-chart/12/2200/1300';
    const tile = await fetch(sk.base + tilePath, { headers: { Authorization: `Bearer ${rw}` } });
    const bytes = Buffer.from(await tile.arrayBuffer());
    check(
      'a device gets a 256x256 RGB565 tile',
      tile.status === 200 && bytes.length === 256 * 256 * 2,
      `${tile.status} ${bytes.length} bytes`,
    );
    const tileEtag = tile.headers.get('etag') ?? '';
    const again = await fetch(sk.base + tilePath, {
      headers: { Authorization: `Bearer ${rw}`, 'If-None-Match': tileEtag },
    });
    check('the same tile again with its ETag is 304', again.status === 304, String(again.status));
    const anon = await fetch(sk.base + tilePath);
    check('tiles need a device token', anon.status === 401, String(anon.status));
    const unknown = await fetch(sk.base + '/signalk/v1/api/esphelm/tiles/nope/1/0/0', {
      headers: { Authorization: `Bearer ${rw}` },
    });
    check('an unknown chart is 404', unknown.status === 404, String(unknown.status));

    // The active route for chart tiles (ADR-0037): the stand-in's route through the resources API.
    const routePath = '/signalk/v1/api/esphelm/routes/e2e-route';
    const route = await fetch(sk.base + routePath, { headers: { Authorization: `Bearer ${rw}` } });
    const routeBody = (await route.json().catch(() => ({}))) as { points?: number[][] };
    check(
      'a device gets the route compact, [lat, lon, index]',
      route.status === 200 &&
        routeBody.points?.length === 5 &&
        JSON.stringify(routeBody.points[0]) === '[60.145,24.94,0]',
      `${route.status} ${JSON.stringify(routeBody).slice(0, 120)}`,
    );
    const routeAgain = await fetch(sk.base + routePath, {
      headers: { Authorization: `Bearer ${rw}`, 'If-None-Match': route.headers.get('etag') ?? '' },
    });
    check(
      'the same route again with its ETag is 304',
      routeAgain.status === 304,
      String(routeAgain.status),
    );
    const routeUnknown = await fetch(sk.base + '/signalk/v1/api/esphelm/routes/nope', {
      headers: { Authorization: `Bearer ${rw}` },
    });
    check('an unknown route is 404', routeUnknown.status === 404, String(routeUnknown.status));
    check('routes need a device token', (await fetch(sk.base + routePath)).status === 401);

    // Alarms (ADR-0014): another source raises a notification with sound; a display
    // acknowledges it; the plugin silences it, and keeps it silent when it is sent again.
    const notifPath = 'notifications.environment.depth.belowTransducer';
    const restPath = `/signalk/v1/api/vessels/self/${notifPath.replace(/\./g, '/')}`;
    const alarmSource = await sk.stream(admin);
    const raise = (state: string) =>
      alarmSource.ws.send(
        JSON.stringify({
          context: 'vessels.self',
          updates: [
            {
              values: [
                {
                  path: notifPath,
                  value: { state, method: ['visual', 'sound'], message: 'Shallow water' },
                },
              ],
            },
          ],
        }),
      );
    const methodNow = async () =>
      ((await json('GET', restPath, admin)).body as { value?: { method?: string[] } } | undefined)
        ?.value?.method;
    raise('alarm');
    await new Promise((res) => setTimeout(res, 300));
    check(
      'the alarm reaches the server with sound',
      (await methodNow())?.includes('sound') === true,
    );
    r = await json('POST', '/signalk/v1/api/esphelm/notifications/ack', ro, { path: notifPath });
    check('a read-only token cannot acknowledge', r.status === 403, String(r.status));
    r = await json('POST', '/signalk/v1/api/esphelm/notifications/ack', rw, { path: notifPath });
    check('the display acknowledges the alarm', r.status === 200, JSON.stringify(r.body));
    await new Promise((res) => setTimeout(res, 300));
    let method = await methodNow();
    check(
      'the alarm is silenced (method without sound)',
      JSON.stringify(method) === '["visual"]',
      JSON.stringify(method),
    );
    raise('alarm');
    await new Promise((res) => setTimeout(res, 300));
    method = await methodNow();
    check(
      'sent again with sound, it stays silent',
      JSON.stringify(method) === '["visual"]',
      JSON.stringify(method),
    );
    raise('emergency');
    await new Promise((res) => setTimeout(res, 300));
    method = await methodNow();
    check('an escalation sounds again', method?.includes('sound') === true, JSON.stringify(method));
    // The same alarm comes back later: a display that (re)subscribes must not be replayed a
    // silenced copy from the earlier acknowledgement (it would show the new alarm as acknowledged).
    raise('normal');
    await new Promise((res) => setTimeout(res, 300));
    raise('alarm');
    await new Promise((res) => setTimeout(res, 300));
    const node = (await json('GET', restPath, admin)).body as { values?: Record<string, unknown> };
    check(
      'one source holds the notification (no silenced copy beside it)',
      !node.values || Object.keys(node.values).length === 1,
      JSON.stringify(node.values ?? {}),
    );
    const display = await sk.stream(rw);
    display.ws.send(
      JSON.stringify({
        context: 'vessels.self',
        subscribe: [{ path: 'notifications.*', policy: 'instant' }],
      }),
    );
    await new Promise((res) => setTimeout(res, 800));
    const replayed = display.messages.flatMap((m) =>
      (
        (m as { updates?: { values?: { path: string; value: { method?: string[] } }[] }[] })
          .updates ?? []
      )
        .flatMap((u) => u.values ?? [])
        .filter((v) => v.path === notifPath)
        .map((v) => v.value.method),
    );
    check(
      'a new subscriber is replayed only the sounding alarm',
      replayed.length > 0 && replayed.every((m) => m?.includes('sound')),
      JSON.stringify(replayed),
    );
    display.ws.close();
    alarmSource.ws.close();

    // Firmware updates from the editor (ADR-0036): an image through the real server's body
    // handling, the offer over a real WebSocket, the one-shot download with the device token.
    const helloOta = {
      ...fixture('hello/valid/p4-ota.json'),
      deviceId: DEVICE_ID,
    } as typeof hello & { board: string; fw: { version: string; build: string } };
    r = await json('POST', '/signalk/v1/api/esphelm/devices/hello', rw, helloOta);
    check('hello with fw.build and capabilities.ota', r.status === 200, String(r.status));
    const image = Buffer.alloc(4 * 1024 * 1024, 0x5a);
    image[0] = 0xe9;
    image.writeUInt32LE(0xabcd5432, 0x20);
    const newBuild = 'e2'.repeat(32);
    Buffer.from(newBuild, 'hex').copy(image, 0x20 + 0x90);
    image.write(
      `ESPHELM-IMAGE/1 fw=0.9.0 board=${String(helloOta.board)} kind=color\0`,
      1 << 20,
      'latin1',
    );
    const upload = (token: string | undefined) =>
      fetch(`${sk.base}/plugins/esphelm/api/firmware`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: image,
      });
    check('a device token cannot upload firmware', (await upload(rw)).status === 401);
    const up = await upload(admin);
    const upBody = (await up.json()) as { buildId?: string; version?: string };
    check(
      'admin uploads a 4 MB image; the plugin reads its build and version',
      up.status === 201 && upBody.buildId === newBuild && upBody.version === '0.9.0',
      `${up.status} ${JSON.stringify(upBody).slice(0, 160)}`,
    );
    r = await json('GET', '/plugins/esphelm/api/devices', admin);
    const offered = (
      r.body as unknown as { id: string; updateAvailable?: { version: string } }[]
    ).find((d) => d.id === DEVICE_ID);
    check(
      'the editor sees an update for the display',
      offered?.updateAvailable?.version === '0.9.0',
    );

    const fwStream = await sk.stream(rw);
    const fwPath = `plugins.esphelm.${DEVICE_ID}.firmware`;
    const offers = () =>
      fwStream.messages.flatMap((m) =>
        ((m as { updates?: { values?: { path: string; value: unknown }[] }[] }).updates ?? [])
          .flatMap((u) => u.values ?? [])
          .filter((v) => v.path === fwPath)
          .map((v) => v.value as { request?: string; size?: number; md5?: string } | null),
      );
    fwStream.ws.send(
      JSON.stringify({ context: 'vessels.self', subscribe: [{ path: fwPath, policy: 'instant' }] }),
    );
    r = await json('POST', `/plugins/esphelm/api/devices/${DEVICE_ID}/update`, admin, {
      buildId: newBuild,
    });
    check(
      'admin asks the display to update',
      r.status === 202,
      `${r.status} ${JSON.stringify(r.body)}`,
    );
    const md5 = createHash('md5').update(image).digest('hex');
    check(
      'the display is offered the image over its stream (an object value)',
      await waitFor(() => offers().some((o) => o?.size === image.length && o.md5 === md5)),
      JSON.stringify(offers()).slice(0, 200),
    );
    const request = offers().find((o) => o?.request)?.request ?? '';
    const fwUrl = `/signalk/v1/api/esphelm/devices/${DEVICE_ID}/firmware?request=${request}`;
    r = await json('GET', fwUrl, ro);
    check("another device's token cannot download it", r.status === 403, String(r.status));
    const dl = await fetch(sk.base + fwUrl, { headers: { Authorization: `Bearer ${rw}` } });
    const got = Buffer.from(await dl.arrayBuffer());
    check(
      'the display downloads the image with Content-Length',
      dl.status === 200 &&
        dl.headers.get('content-length') === String(image.length) &&
        got.equals(image),
      `${dl.status} ${dl.headers.get('content-length')} ${got.length}`,
    );
    check('the offer is withdrawn once downloading', await waitFor(() => offers().at(-1) === null));
    r = await json('GET', fwUrl, rw);
    check('a second download of the same request is refused (409)', r.status === 409);
    r = await json('POST', `/signalk/v1/api/esphelm/devices/${DEVICE_ID}/firmware/result`, rw, {
      request,
      error: 'the image is damaged (MD5 mismatch)',
    });
    check('the display reports a failure', r.status === 200 && r.body.state === 'failed');
    r = await json('GET', '/plugins/esphelm/api/devices', admin);
    const failedDev = (
      r.body as unknown as { id: string; update?: { state: string; error?: string } }[]
    ).find((d) => d.id === DEVICE_ID);
    check(
      'the editor shows why',
      failedDev?.update?.state === 'failed' && /MD5/.test(failedDev.update.error ?? ''),
      JSON.stringify(failedDev?.update),
    );
    // Again, and this time the display comes back on the new build.
    await json('POST', `/plugins/esphelm/api/devices/${DEVICE_ID}/update`, admin, {
      buildId: newBuild,
    });
    await waitFor(() => offers().filter((o) => o?.request && o.request !== request).length > 0);
    const request2 =
      offers()
        .filter((o) => o?.request && o.request !== request)
        .at(-1)?.request ?? '';
    await (
      await fetch(
        `${sk.base}/signalk/v1/api/esphelm/devices/${DEVICE_ID}/firmware?request=${request2}`,
        {
          headers: { Authorization: `Bearer ${rw}` },
        },
      )
    ).arrayBuffer();
    await json('POST', '/signalk/v1/api/esphelm/devices/hello', rw, {
      ...helloOta,
      fw: { version: '0.9.0', build: newBuild },
    });
    r = await json('GET', '/plugins/esphelm/api/devices', admin);
    const doneDev = (r.body as unknown as { id: string; update?: { state: string } }[]).find(
      (d) => d.id === DEVICE_ID,
    );
    check('a hello with the new build completes the update', doneDev?.update?.state === 'done');
    fwStream.ws.close();

    // Demo displays (ADR-0041): on with the plugin's default settings, only in the editor.
    r = await json('GET', '/plugins/esphelm/api/devices', admin);
    const demos = (
      r.body as unknown as { id: string; name?: string; state: string; demo?: boolean }[]
    ).filter((d) => d.demo);
    check(
      'the editor lists three adopted demo displays',
      demos.length === 3 && demos.every((d) => d.state === 'adopted'),
      JSON.stringify(demos.map((d) => d.name)),
    );
    const demoId = demos[0]?.id ?? '';
    const demoLayout = { ...(layout as object), id: 'demo-e2e' };
    await json('PUT', '/plugins/esphelm/api/layouts/demo-e2e', admin, demoLayout);
    r = await json('PUT', `/plugins/esphelm/api/devices/${demoId}`, admin, {
      layoutId: 'demo-e2e',
    });
    check('a demo display takes a layout', r.status === 200, JSON.stringify(r.body));
    r = await json('GET', `/signalk/v1/api/vessels/self/plugins/esphelm/${demoId}/version`, admin);
    check('and no version is published for it', r.status === 404, `${r.status}`);
    r = await json('POST', '/signalk/v1/api/esphelm/devices/hello', admin, {
      ...hello,
      deviceId: demoId,
    });
    check(
      'a hello with a demo id is refused (403 DEMO_DEVICE)',
      r.status === 403 && r.body.error === 'DEMO_DEVICE',
    );

    // History from the server (ADR-0049): the stand-in provider's values through the plugin.
    // signalk-server before 2.19 has no History API: then hello says false and that's all.
    const [major, minor] = sk.version.split('.').map(Number) as [number, number];
    const hasHistoryApi = major > 2 || (major === 2 && minor >= 19);
    const graph = { ...fixture('valid/graph.json'), id: 'history-e2e' };
    await json('PUT', '/plugins/esphelm/api/layouts/history-e2e', admin, graph);
    await json('PUT', `/plugins/esphelm/api/devices/${DEVICE_ID}`, admin, {
      layoutId: 'history-e2e',
    });
    r = await json('POST', '/signalk/v1/api/esphelm/devices/hello', rw, hello);
    check(
      `hello says history ${hasHistoryApi} (signalk-server ${sk.version})`,
      r.body.history === hasHistoryApi,
      JSON.stringify(r.body),
    );
    const historyPath = (key: string, windows = 3) =>
      `/signalk/v1/api/esphelm/devices/${DEVICE_ID}/history/${encodeURIComponent(key)}?windows=${windows}`;
    if (hasHistoryApi) {
      r = await json('GET', historyPath('sog'), rw);
      const sog = r.body as unknown as {
        key: string;
        windows: ([number, number, number] | null)[][];
      };
      const filled = sog.windows?.[0]?.filter((p) => p !== null).length ?? 0;
      check(
        'a device gets a recorded value, three windows of 120 points',
        r.status === 200 &&
          validateHistoryBackfill(r.body).ok &&
          sog.windows.length === 3 &&
          filled >= 110,
        `${r.status} ${filled} points filled`,
      );
      const first = sog.windows?.[0]?.find((p) => p !== null);
      check(
        'in SI units, as the provider has them (3 ± 1.2 m/s)',
        first !== undefined && first !== null && first[0] > 1.7 && first[0] < 4.3,
        JSON.stringify(first),
      );
      r = await json('GET', historyPath('sog', 2), rw);
      check(
        'a display without PSRAM asks for two windows',
        r.status === 200 && (r.body.windows as unknown[]).length === 2,
      );
      r = await json('GET', historyPath('hdg'), rw);
      const hdg = (r.body.windows as ([number, number, number] | null)[][] | undefined)?.[0] ?? [];
      const hdgPoints = hdg.filter((p): p is [number, number, number] => p !== null);
      // The heading swings ±0.35 rad across north: every mean is near north, none near south.
      check(
        'an angle is served, averaged on the circle (ADR-0052)',
        r.status === 200 &&
          hdgPoints.length >= 110 &&
          hdgPoints.every((p) => Math.cos(p[0]) > 0.9 && p[1] <= p[0] && p[0] <= p[2]),
        `${r.status} ${hdgPoints.length} points, first ${JSON.stringify(hdgPoints[0])}`,
      );
      r = await json('GET', historyPath('sog'), ro);
      check('another device cannot read it', r.status === 403, `${r.status}`);
      // A tile added in the editor right after (the previous layout's answers still cached).
      const withStw = {
        ...graph,
        pages: (
          (graph as Record<string, unknown>).pages as { tiles: Record<string, unknown>[] }[]
        ).map((p) => ({
          ...p,
          tiles: p.tiles.map((t) =>
            t.id === 'hdg'
              ? { ...t, id: 'stw', path: 'navigation.speedThroughWater', unit: 'kn' }
              : t,
          ),
        })),
      };
      await json('PUT', '/plugins/esphelm/api/layouts/history-e2e', admin, withStw);
      r = await json('GET', historyPath('stw'), rw);
      const stwFilled =
        (r.body.windows as (unknown[] | undefined)[] | undefined)?.[0]?.filter((p) => p !== null)
          .length ?? 0;
      check(
        'a tile added to the layout gets its history at once',
        r.status === 200 && stwFilled >= 110,
        `${r.status} ${stwFilled} points filled`,
      );
      // The editor's previews (ADR-0052): a path's history in every window, admin only.
      r = await json(
        'GET',
        `/plugins/esphelm/api/history?path=navigation.speedOverGround&unit=kn`,
        admin,
      );
      const editorFilled =
        (r.body.windows as (unknown[] | undefined)[] | undefined)?.[2]?.filter((p) => p !== null)
          .length ?? 0;
      check(
        'the editor gets a path in all three windows',
        r.status === 200 && validateHistoryBackfill(r.body).ok && editorFilled >= 110,
        `${r.status} ${editorFilled} points in the 6 h window`,
      );
      r = await json(
        'GET',
        `/plugins/esphelm/api/history?path=navigation.headingTrue&unit=deg`,
        admin,
      );
      check('and an angle', r.status === 200, `${r.status}`);
      r = await json('GET', `/plugins/esphelm/api/history?path=navigation.speedOverGround`, rw);
      check(
        'a display cannot use the editor route',
        r.status === 401 || r.status === 403,
        `${r.status}`,
      );
      // A failing provider: the next layout version asks it again.
      sk.historySim.mode('fail');
      await json('PUT', '/plugins/esphelm/api/layouts/history-e2e', admin, {
        ...graph,
        theme: 'night',
      });
      r = await json('GET', historyPath('depth'), rw);
      check(
        'a failing provider answers 502, nothing else',
        r.status === 502 && r.body.error === 'HISTORY_FAILED',
        `${r.status} ${JSON.stringify(r.body)}`,
      );
      sk.historySim.mode('ok');
    } else {
      r = await json('GET', historyPath('sog'), rw);
      check('without a History API the route answers 502', r.status === 502, `${r.status}`);
      r = await json('GET', `/plugins/esphelm/api/history?path=navigation.speedOverGround`, admin);
      check('and the editor route has none (204)', r.status === 204, `${r.status}`);
    }

    // The forecast (ADR-0055): the stand-in weather provider's daily forecasts through the plugin,
    // asked for the vessel's position with the display's own token.
    const forecastPath = (days: number) =>
      `/signalk/v1/api/esphelm/devices/${DEVICE_ID}/forecast?days=${days}`;
    r = await json('GET', forecastPath(5), rw);
    check(
      'without a position the forecast answers 409 NO_POSITION',
      r.status === 409 && r.body.error === 'NO_POSITION',
      `${r.status} ${JSON.stringify(r.body)}`,
    );
    const { ws: positionWs } = await sk.stream(admin);
    positionWs.send(
      JSON.stringify({
        context: 'vessels.self',
        updates: [
          {
            values: [{ path: 'navigation.position', value: { latitude: 60.15, longitude: 24.95 } }],
          },
        ],
      }),
    );
    for (let i = 0; i < 50; i++) {
      const p = await json('GET', '/signalk/v1/api/vessels/self/navigation/position', admin);
      if (p.status === 200) break;
      await new Promise((res) => setTimeout(res, 100));
    }
    r = await json('POST', '/signalk/v1/api/esphelm/devices/hello', rw, hello);
    check('hello says forecast true', r.body.forecast === true, JSON.stringify(r.body));
    r = await json('GET', forecastPath(5), rw);
    const days =
      (r.body.days as { date: string; icon?: string; high?: number }[] | undefined) ?? [];
    check(
      'a device gets the next days, a day more than asked, with icons',
      r.status === 200 &&
        validateForecast(r.body).ok &&
        days.length === 6 &&
        days[0]!.date === '2030-01-07' &&
        days[1]!.icon === 'rainy' &&
        Math.abs((days[0]!.high ?? 0) - 282.15) < 0.01,
      `${r.status} ${JSON.stringify(r.body).slice(0, 300)}`,
    );
    const asked = JSON.parse(readFileSync(join(sk.config, 'weather-sim-position'), 'utf8')) as {
      latitude: number;
      longitude: number;
    };
    check(
      "at the vessel's position",
      asked.latitude === 60.15 && asked.longitude === 24.95,
      JSON.stringify(asked),
    );
    r = await json('GET', forecastPath(7), rw);
    check('seven days at most', r.status === 200 && (r.body.days as unknown[]).length === 7);
    check('one provider answer shared', sk.weatherSim.count() === 1, `${sk.weatherSim.count()}`);
    r = await json('GET', forecastPath(5), ro);
    check('another device cannot read it', r.status === 403, `${r.status}`);
    r = await json('GET', forecastPath(9), rw);
    check('more than 7 days is refused (400)', r.status === 400, `${r.status}`);
    r = await json('GET', '/plugins/esphelm/api/forecast?days=5', admin);
    check(
      'the editor gets the same forecast',
      r.status === 200 && validateForecast(r.body).ok,
      `${r.status}`,
    );
    r = await json('GET', '/plugins/esphelm/api/forecast?days=5', rw);
    check(
      'a display cannot use the editor route',
      r.status === 401 || r.status === 403,
      `${r.status}`,
    );

    // The tide (ADR-0057): the signalk-tides stand-in's predictions through the plugin, with the
    // display's own token, resampled onto 15 minutes from 12 h back to 48 h ahead.
    const tidePath = `/signalk/v1/api/esphelm/devices/${DEVICE_ID}/tide`;
    r = await json('POST', '/signalk/v1/api/esphelm/devices/hello', rw, hello);
    check('hello says tide true', r.body.tide === true, JSON.stringify(r.body));
    r = await json('GET', tidePath, rw);
    const tide = r.body as {
      station?: string;
      datum?: string;
      step?: number;
      levels?: number[];
      extremes?: { high: boolean }[];
    };
    check(
      'a device gets the tide: 241 levels, the station and its highs and lows',
      r.status === 200 &&
        validateTide(r.body).ok &&
        tide.station === 'Test Harbour' &&
        tide.datum === 'LAT' &&
        tide.step === 900 &&
        tide.levels?.length === 241 &&
        (tide.extremes ?? []).some((e) => e.high) &&
        (tide.extremes ?? []).some((e) => !e.high),
      `${r.status} ${JSON.stringify(r.body).slice(0, 300)}`,
    );
    const tideAsked = sk.tideSim.count();
    r = await json('GET', tidePath, rw);
    check(
      'one answer kept for a while',
      r.status === 200 && sk.tideSim.count() === tideAsked,
      `${sk.tideSim.count()}`,
    );
    r = await json('GET', tidePath, ro);
    check('another device cannot read the tide', r.status === 403, `${r.status}`);
    r = await json('GET', '/plugins/esphelm/api/tide', admin);
    check(
      'the editor gets the same tide',
      r.status === 200 && validateTide(r.body).ok,
      `${r.status}`,
    );
    r = await json('GET', '/plugins/esphelm/api/tide', rw);
    check(
      'a display cannot use the editor tide route',
      r.status === 401 || r.status === 403,
      `${r.status}`,
    );
    // The vessel's time a day on (navigation.datetime) is asked again: no station near, then no
    // position, as signalk-tides answers them.
    const vesselTime = async (iso: string) => {
      positionWs.send(
        JSON.stringify({
          context: 'vessels.self',
          updates: [{ values: [{ path: 'navigation.datetime', value: iso }] }],
        }),
      );
      for (let i = 0; i < 50; i++) {
        const p = await json(
          'GET',
          '/signalk/v1/api/vessels/self/navigation/datetime/value',
          admin,
        );
        if ((p.body as unknown) === iso) break;
        await new Promise((res) => setTimeout(res, 100));
      }
    };
    sk.tideSim.mode('nostation');
    await vesselTime(new Date(Date.now() + 86400_000).toISOString());
    r = await json('GET', tidePath, rw);
    check(
      'no station near the vessel answers 404 NO_STATION',
      r.status === 404 && r.body.error === 'NO_STATION',
      `${r.status} ${JSON.stringify(r.body)}`,
    );
    r = await json('GET', '/plugins/esphelm/api/tide', admin);
    check('and the editor route has none (204)', r.status === 204, `${r.status}`);
    sk.tideSim.mode('noposition');
    await vesselTime(new Date(Date.now() + 2 * 86400_000).toISOString());
    r = await json('GET', tidePath, rw);
    check(
      'no position answers 409 NO_POSITION',
      r.status === 409 && r.body.error === 'NO_POSITION',
      `${r.status} ${JSON.stringify(r.body)}`,
    );
    sk.tideSim.mode('ok');
  } finally {
    await sk.stop();
  }
  if (failures > 0) {
    console.log(`\n${failures} check(s) failed. Server log:\n${sk.log().slice(-3000)}`);
    process.exitCode = 1;
  } else {
    console.log('\nall checks passed');
  }
}

await main();

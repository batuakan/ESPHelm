/**
 * Real-browser test of the editor inside a real signalk-server (security on, sample NMEA data,
 * the built signalk-esphelm plugin + editor webapp):
 *   npm run build && npm run e2e:editor
 * Drives the installed Google Chrome headless through playwright-core (CHROME=... to pick a
 * binary). Screenshots go to a temp dir (printed). Never touches ~/.signalk.
 */
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TEMPLATES } from '@esphelm/schema';
import { pictureGeometry } from '../src/pictureGeometry.js';
import { chromium, type Page } from 'playwright-core';
import { PLUGIN_DIR, startSignalK, waitFor } from '../../plugin/scripts/sk-harness.js';

const FIXTURES = join(PLUGIN_DIR, '../schema/fixtures');
const DEVICE_ID = '0b0b0b0b-1111-2222-0ba2-0000ed170001';
const SHOTS = mkdtempSync(join(tmpdir(), 'esphelm-editor-shots-'));

let failures = 0;
function check(label: string, ok: boolean, detail = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`);
  if (!ok) failures++;
}

async function shot(page: Page, name: string): Promise<void> {
  await page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: false });
}

/** The bottom `rows` pixel rows of the display canvas, as a string to compare (the footer). */
async function canvasFooter(page: Page, rows: number): Promise<string> {
  await page.waitForTimeout(500);
  return page.getByTestId('display-canvas').evaluate((el, rows) => {
    // The e2e build has no DOM lib: the canvas as far as this check uses it.
    const c = el as unknown as {
      width: number;
      height: number;
      getContext(kind: '2d'): {
        getImageData(x: number, y: number, w: number, h: number): { data: Uint8ClampedArray };
      };
    };
    return Array.from(c.getContext('2d').getImageData(0, c.height - rows, c.width, rows).data).join(
      ',',
    );
  }, rows);
}

/** Pixel rows `y0` to `y1` of the display canvas, as a string to compare. */
async function canvasRows(page: Page, y0: number, y1: number): Promise<string> {
  return page.getByTestId('display-canvas').evaluate(
    (el, [y0, y1]) => {
      // The e2e build has no DOM lib: the canvas as far as this check uses it.
      const c = el as unknown as {
        width: number;
        getContext(kind: '2d'): {
          getImageData(x: number, y: number, w: number, h: number): { data: Uint8ClampedArray };
        };
      };
      return Array.from(c.getContext('2d').getImageData(0, y0, c.width, y1 - y0).data).join(',');
    },
    [y0, y1] as const,
  );
}

/** The display's own drawing (ADR-0048): its canvas size and the colours it holds. */
type CanvasInfo = { width: number; height: number; colours: number; blackAndWhite: boolean };

async function canvasInfo(
  page: Page,
  done: (info: CanvasInfo) => boolean = () => true,
): Promise<CanvasInfo> {
  const canvas = page.getByTestId('display-canvas');
  await canvas.waitFor({ timeout: 15000 });
  await page.locator('.display-frame.canvas-mode').waitFor({ timeout: 15000 });
  // Right after switching displays the canvas can still be in canvas mode from the one before:
  // cleared for the new size while the new module loads (a blank canvas is one colour), or still
  // holding the previous module's drawing. Wait until it holds a drawing that `done` accepts.
  let info = await readCanvas(canvas);
  for (let i = 0; i < 30 && (info.colours <= 1 || !done(info)); i++) {
    await page.waitForTimeout(500);
    info = await readCanvas(canvas);
  }
  return info;
}

async function readCanvas(
  canvas: ReturnType<Page['getByTestId']>,
): Promise<{ width: number; height: number; colours: number; blackAndWhite: boolean }> {
  return canvas.evaluate((el) => {
    // The e2e build has no DOM lib: the canvas as far as this check uses it.
    const c = el as unknown as {
      width: number;
      height: number;
      getContext(kind: '2d'): {
        getImageData(x: number, y: number, w: number, h: number): { data: Uint8ClampedArray };
      };
    };
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    const colours = new Set<number>();
    for (let i = 0; i < d.length; i += 4) colours.add((d[i]! << 16) | (d[i + 1]! << 8) | d[i + 2]!);
    return {
      width: c.width,
      height: c.height,
      colours: colours.size,
      blackAndWhite: [...colours].every((v) => v === 0 || v === 0xffffff),
    };
  });
}

/** Center of grid cell (x, y) in page coordinates. */
async function cellCenter(page: Page, x: number, y: number, cols: number, rows: number) {
  const box = await page.getByTestId('grid').boundingBox();
  if (!box) throw new Error('grid not visible');
  return { x: box.x + ((x + 0.5) * box.width) / cols, y: box.y + ((y + 0.5) * box.height) / rows };
}

async function main(): Promise<void> {
  if (!existsSync(join(PLUGIN_DIR, 'public/index.html')))
    throw new Error('run `npm run build` first');
  const sk = await startSignalK({ sampleData: true, chartSim: true });
  const browser = await chromium.launch({
    headless: true,
    ...(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' }),
  });
  try {
    console.log(`signalk-server ${sk.version} on ${sk.base}; screenshots in ${SHOTS}\n`);
    const editorUrl = `${sk.base}/signalk-esphelm/`;

    // A display says hello (as the firmware would) and is pending.
    const deviceToken = await sk.deviceToken(DEVICE_ID, 'readwrite');
    const hello = {
      ...(JSON.parse(readFileSync(join(FIXTURES, 'hello/valid/p4.json'), 'utf8')) as object),
      deviceId: DEVICE_ID,
    };
    const helloRes = await sk.json(
      'POST',
      '/signalk/v1/api/esphelm/devices/hello',
      deviceToken,
      hello,
    );
    check(
      'display registers via hello',
      helloRes.status === 200 && helloRes.body.state === 'pending',
    );

    // Not logged in: the editor explains what to do.
    const anon = await browser.newPage();
    await anon.goto(editorUrl);
    const loginLink = anon.getByRole('link', { name: 'Log in' });
    const hinted = await loginLink.waitFor({ timeout: 10000 }).then(
      () => true,
      () => false,
    );
    check('without a login the editor shows a login hint', hinted);
    await shot(anon, '00-not-logged-in');
    await anon.close();

    // Logged in as admin (the SignalK login cookie).
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await context.addCookies([{ name: 'JAUTHENTICATION', value: sk.admin, url: sk.base }]);
    const page = await context.newPage();
    const consoleErrors: string[] = [];
    page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()));
    await page.goto(editorUrl);
    await page
      .getByRole('region', { name: 'Displays' })
      .getByRole('button', { name: 'Adopt' })
      .click();
    await page.getByRole('status').filter({ hasText: 'adopted' }).waitFor();
    check('admin adopts the display', true);

    // Name the display; the plugin keeps it.
    const displays = page.getByRole('region', { name: 'Displays' });
    await displays.getByRole('button', { name: 'Rename' }).click();
    await displays.getByRole('textbox', { name: 'Display name' }).fill('Nav station');
    await displays.getByRole('button', { name: 'Save' }).click();
    await page.getByRole('status').filter({ hasText: 'Renamed to Nav station' }).waitFor();
    const named = (await (
      await fetch(`${sk.base}/plugins/esphelm/api/devices`, {
        headers: { Authorization: `Bearer ${sk.admin}` },
      })
    ).json()) as { id: string; name?: string }[];
    check('the display is renamed', named.find((d) => d.id === DEVICE_ID)?.name === 'Nav station');
    check(
      'the display list shows the end of its id',
      await displays
        .getByText(`…${DEVICE_ID.replace(/[^0-9a-zA-Z]/g, '').slice(-4)}`, { exact: false })
        .isVisible(),
    );
    await page.emulateMedia({ colorScheme: 'light' });
    await page.getByRole('button', { name: 'light theme' }).click();

    // Add a tile by clicking, pick a path, see a live converted value.
    await page
      .getByRole('region', { name: 'Tiles' })
      .getByRole('button', { name: /Value/ })
      .click();
    // A value tile without a path: the display's parser refuses the layout, so the HTML preview
    // stands in until it's fixed (ADR-0048).
    check(
      'a layout the display would refuse falls back to the HTML preview',
      (await page.locator('.display-frame.canvas-mode').count()) === 0 &&
        (await page.getByTestId('tile-tile-1').locator('.tile-label').textContent()) ===
          'Pick a path',
    );
    await page.getByLabel('Search SignalK paths').fill('speedOverGround');
    await page.getByRole('option', { name: /^navigation\.speedOverGround/ }).click();
    const drawn = await canvasInfo(page);
    check(
      "the page is drawn by the display's own code, at its size (720x720)",
      drawn.width === 720 && drawn.height === 720 && drawn.colours > 8,
      JSON.stringify(drawn),
    );
    check(
      'picking a speed path selects knots',
      (await page.getByLabel('Display unit').inputValue()) === 'kn',
    );
    await page.getByLabel('Label').fill('SOG');
    const tile1Value = page.getByTestId('tile-tile-1').locator('.tile-value');
    let live = false;
    for (let i = 0; i < 40 && !live; i++) {
      live = /^\d+\.\d$/.test((await tile1Value.textContent()) ?? '');
      if (!live) await page.waitForTimeout(250);
    }
    check(
      'tile shows a live value converted to knots',
      live,
      (await tile1Value.textContent()) ?? '',
    );
    // Colour (ADR-0016): blue, then a zone with no lower bound ("1000 kn or less") over it.
    const tileDrawer = page.getByRole('complementary', { name: 'Tile settings' });
    await tileDrawer.getByLabel('Colour').selectOption('blue');
    const blue = /value-color-blue/.test((await tile1Value.getAttribute('class')) ?? '');
    await tileDrawer.getByRole('button', { name: 'Add zone' }).click();
    await tileDrawer.getByLabel('Zone 1 to').fill('1000');
    await tileDrawer.getByLabel('Zone 1 state').selectOption('warn');
    check(
      'value colour and an open-ended zone colour the preview',
      blue && /value-zone-warn/.test((await tile1Value.getAttribute('class')) ?? ''),
      (await tile1Value.getAttribute('class')) ?? '',
    );
    // Zones in the server's metadata (ADR-0020) replace the tile's own in the preview, and the
    // drawer lists them. The editor refreshes its paths every 15 s. The server also raises its
    // own notification for a value in such a zone, so path pickers list that path from here on.
    const sogMeta = '/signalk/v1/api/vessels/self/navigation/speedOverGround/meta';
    const putSogZones = async (zones: unknown[]) =>
      (await sk.json('PUT', sogMeta, sk.admin, { value: { units: 'm/s', zones } })).status;
    check(
      'the server takes zones for SOG',
      (await putSogZones([{ lower: 0, state: 'alarm' }])) === 202,
    );
    const serverZoneList = tileDrawer.getByRole('group', { name: 'Zones from the SignalK server' });
    check(
      'the drawer lists the zones from the server',
      await serverZoneList
        .waitFor({ timeout: 20000 })
        .then(() => true)
        .catch(() => false),
      (await serverZoneList.textContent().catch(() => '')) ?? '',
    );
    check(
      "the server's zones replace the tile's own in the preview",
      /value-zone-alarm/.test((await tile1Value.getAttribute('class')) ?? ''),
      (await tile1Value.getAttribute('class')) ?? '',
    );
    await putSogZones([]);
    check(
      "emptied on the server: the tile's own zone is back",
      await serverZoneList
        .waitFor({ state: 'detached', timeout: 20000 })
        .then(() => true)
        .catch(() => false),
    );
    check(
      "the tile's own zone colours the preview again",
      /value-zone-warn/.test((await tile1Value.getAttribute('class')) ?? ''),
      (await tile1Value.getAttribute('class')) ?? '',
    );

    // History (ADR-0018, ADR-0019): off until switched on; then the tile shows the "tap for
    // history" mark, the drawer counts what the layout records, and previews the display's
    // popup in its windows.
    const mark = page.getByTestId('tile-tile-1').locator('.tile-history-mark');
    const markBefore = await mark.count();
    await tileDrawer.getByLabel('Tap for history').check();
    const counted = (await tileDrawer.locator('.history-count').textContent()) ?? '';
    check(
      'history is off until switched on, then counted for the layout',
      markBefore === 0 && /^Recording 1 value in this layout: fits every display/.test(counted),
      counted,
    );
    await tileDrawer.getByRole('button', { name: 'Preview graph' }).click();
    const popup = page.getByRole('dialog', { name: 'History preview' });
    await popup.waitFor();
    await popup.getByRole('button', { name: '1 h' }).click();
    const oneHour = await popup.getByText('-60 m').isVisible();
    await shot(page, '03-history-preview');
    await popup.getByRole('button', { name: 'Close history' }).click();
    check(
      'a value tile has the history mark and previews its graph',
      // Over the canvas the display draws its own mark; the editor's stays in place, hidden.
      (await mark.count()) === 1 && oneHour && (await popup.count()) === 0,
    );

    // Add a second tile by dragging the library item onto cell (1,0); make tile-1 two rows tall.
    const libraryValue = page
      .getByRole('region', { name: 'Tiles' })
      .getByRole('button', { name: /Value/ });
    const from = await libraryValue.boundingBox();
    const to = await cellCenter(page, 1, 0, 2, 2);
    if (from) {
      await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
      await page.mouse.down();
      await page.mouse.move(to.x, to.y, { steps: 12 });
      await page.mouse.up();
    }
    check(
      'dragging from the library places a tile',
      await page.getByTestId('tile-tile-2').isVisible(),
    );
    await page.getByLabel('Search SignalK paths').fill('speedApparent');
    await page.getByRole('option', { name: /environment\.wind\.speedApparent/ }).click();
    await page.getByLabel('Label').fill('AWS');
    check(
      'a new value tile records nothing',
      (await page.getByTestId('tile-tile-2').locator('.tile-history-mark').count()) === 0 &&
        !(await page.getByLabel('Tap for history').isChecked()),
    );

    const handle = page.getByTestId('tile-tile-1').getByLabel('Resize');
    const hb = await handle.boundingBox();
    const down = await cellCenter(page, 0, 1, 2, 2);
    if (hb) {
      await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
      await page.mouse.down();
      await page.mouse.move(down.x, down.y, { steps: 12 });
      await page.mouse.up();
    }

    // Value tiles show the text sizes the display picks for them (ADR-0017).
    const tile1 = page.getByTestId('tile-tile-1');
    const fontPx = async (selector: string) =>
      parseFloat(
        await tile1
          .locator(selector)
          .evaluate((el) => el.ownerDocument.defaultView!.getComputedStyle(el).fontSize),
      );
    const text = {
      style: (await tile1.getAttribute('style')) ?? '',
      value: await fontPx('.tile-value'),
      caption: await fontPx('.tile-label'),
    };
    check(
      "a value tile previews the display's text size",
      /--tile-value-size: min\([\d.]+cqh, [\d.]+cqw\)/.test(text.style) &&
        text.value > 2 * text.caption,
      JSON.stringify(text),
    );

    // An invalid label is flagged and blocks Save & send.
    await page.getByTestId('tile-tile-2').click();
    await page.getByLabel('Label').fill('Wind ä');
    const save = page.getByRole('button', { name: 'Save & send' });
    await page.getByText(/tile-2: the label has characters/).waitFor();
    check('invalid label blocks Save & send', await save.isDisabled());
    await shot(page, '01-desktop-light-problem');
    await page.getByLabel('Label').fill('AWS');
    await page.getByText('No problems').waitFor();

    await page.getByRole('button', { name: 'night theme' }).click();
    await page.waitForTimeout(500);
    await shot(page, '02-desktop-night');

    // Save & send, then check what the display would download.
    await save.click();
    await page.getByRole('status').filter({ hasText: 'Sent to' }).waitFor();
    check('Save & send reports success', true);
    const served = await sk.json(
      'GET',
      `/signalk/v1/api/esphelm/devices/${DEVICE_ID}/layout`,
      deviceToken,
    );
    const tiles =
      (served.body.pages as { tiles: Record<string, unknown>[] }[] | undefined)?.[0]?.tiles ?? [];
    check(
      'the display now gets the layout made in the editor',
      served.status === 200 &&
        JSON.stringify(tiles.map((t) => [t.id, t.x, t.y, t.w, t.h, t.path, t.unit, t.label])) ===
          JSON.stringify([
            ['tile-1', 0, 0, 1, 2, 'navigation.speedOverGround', 'kn', 'SOG'],
            ['tile-2', 1, 0, 1, 1, 'environment.wind.speedApparent', 'kn', 'AWS'],
          ]),
      JSON.stringify(tiles.map((t) => [t.id, t.x, t.y, t.w, t.h, t.label])),
    );
    const { ws, messages } = await sk.stream(deviceToken);
    const versionPath = `plugins.esphelm.${DEVICE_ID}.version`;
    ws.send(
      JSON.stringify({
        context: 'vessels.self',
        subscribe: [{ path: versionPath, policy: 'instant' }],
      }),
    );
    // A battery on the server (ADR-0046), for the battery tile further down to find.
    ws.send(
      JSON.stringify({
        context: 'vessels.self',
        updates: [
          {
            values: [
              { path: 'electrical.batteries.dock.capacity.stateOfCharge', value: 0.64 },
              { path: 'electrical.batteries.dock.voltage', value: 12.9 },
              { path: 'electrical.batteries.dock.current', value: -4.5 },
              // A tank (ADR-0067), for the tank tile further down to find.
              { path: 'tanks.fuel.1.currentLevel', value: 0.42 },
              { path: 'tanks.fuel.1.currentVolume', value: 0.05 },
            ],
          },
        ],
      }),
    );
    const etag = served.headers.get('etag');
    const gotVersion = await waitFor(
      () => JSON.stringify(messages).includes(JSON.stringify(etag).slice(1, -1)),
      5000,
    );
    check(
      'the display gets the colour and the open-ended zone',
      JSON.stringify([tiles[0]?.color, tiles[0]?.zones]) ===
        JSON.stringify(['blue', [{ to: 1000, state: 'warn' }]]),
      JSON.stringify([tiles[0]?.color, tiles[0]?.zones]),
    );
    check(
      'the display gets history on for the SOG tile only',
      tiles[0]?.history === true && tiles[1]?.history === undefined,
      JSON.stringify([tiles[0]?.history, tiles[1]?.history]),
    );
    check('the display is notified with the new version', gotVersion, String(etag));
    // Pages: a wind page from a template (a 1x1 grid with a rose tile, slots prefilled), a new
    // grid page with a gauge, a zone and a small rose tile next to it; then the wind page moves
    // to the front. Save & send delivers all three.
    await page.getByRole('button', { name: 'Add page' }).click();
    await page.getByRole('menuitem', { name: 'Starter: Wind', exact: true }).click();
    await page.getByTestId('slot-wind-rose-center3').click();
    const drawer = page.getByRole('complementary', { name: 'Tile settings' });
    const center3 = drawer.getByTestId('slot-section-center3');
    await center3.getByRole('button', { name: /SignalK path:/ }).click();
    await center3.getByLabel('Search SignalK paths').fill('belowTransducer');
    await center3.getByRole('option', { name: /environment\.depth\.belowTransducer/ }).click();
    await center3.getByLabel('Label').fill('Depth');
    check(
      'a full-screen rose on the 720 display is drawn in full',
      /: full/.test((await drawer.locator('.size-hint').textContent()) ?? ''),
      (await drawer.locator('.size-hint').textContent()) ?? '',
    );
    let roseLive = false;
    for (let i = 0; i < 40 && !roseLive; i++) {
      roseLive =
        (await page.locator('.marker.apparent').count()) > 0 &&
        /^\d+\.\d$/.test(
          (await page.getByTestId('slot-wind-rose-center3').locator('.slot-value').textContent()) ??
            '',
        );
      if (!roseLive) await page.waitForTimeout(250);
    }
    check('wind rose tile shows the live apparent wind and slot values', roseLive);
    // The template records three of the rose's values; switch the depth corner off and the
    // heading on. All four corners hold values, so there's no free corner for the mark (as on
    // the display); the rose is still tappable. The preview has a button per recorded value.
    await drawer.getByTestId('slot-section-topLeft').locator('summary').click();
    await drawer.getByLabel('History of Top left corner').uncheck();
    await drawer.getByTestId('rose-history').locator('summary').click();
    const awaOn = await drawer.getByLabel('History of Apparent wind angle').isChecked();
    await drawer.getByLabel('History of Heading').check();
    const roseCount = (await drawer.locator('.history-count').textContent()) ?? '';
    const roseMarks = await page
      .getByTestId('rose-wind-rose')
      .locator('.tile-history-mark')
      .count();
    check(
      'the wind rose records the values switched on, counted with the rest',
      awaOn &&
        roseMarks === 0 &&
        /^Recording 4 values in this layout: fits every display/.test(roseCount),
      JSON.stringify({ awaOn, roseMarks, roseCount }),
    );
    await drawer.getByRole('button', { name: 'Preview graph' }).click();
    const rosePopup = page.getByRole('dialog', { name: 'History preview' });
    const valueButtons = await rosePopup
      .getByRole('group', { name: 'Recorded values' })
      .getByRole('button')
      .allTextContents();
    await rosePopup.getByRole('button', { name: 'HDG' }).click();
    const hdgShown = (await rosePopup.locator('.history-caption').textContent()) === 'HDG';
    await shot(page, '06-history-preview-rose');
    await rosePopup.getByRole('button', { name: 'Close history' }).click();
    check(
      'the rose preview has a button per recorded value',
      valueButtons.join('|') === 'Depth|AWA|HDG' && hdgShown,
      valueButtons.join('|'),
    );
    await shot(page, '04-desktop-night-wind-rose');

    await page.getByRole('button', { name: 'Add page' }).click();
    await page.getByRole('menuitem', { name: 'Grid page' }).click();
    await page.getByLabel('Page title').fill('Gauges');
    const library = page.getByRole('region', { name: 'Tiles' });
    await library.getByRole('button', { name: /Gauge/ }).click();
    await page.getByLabel('Search SignalK paths').fill('speedOverGround');
    await page.getByRole('option', { name: /^navigation\.speedOverGround/ }).click();
    await page.getByLabel('Label').fill('SOG');
    await page.getByLabel('Maximum').fill('12');
    await page.getByRole('button', { name: 'Add zone' }).click();
    await page.getByLabel('Zone 1 state').selectOption('warn');
    await library.getByRole('button', { name: /Wind rose/ }).click();
    const hint = (await drawer.locator('.size-hint').textContent()) ?? '';
    check('one cell of a 2x2 grid on 720 still gets a full rose', /: full/.test(hint), hint);
    // Recording its heading gives the rose the mark, at the same small size as on value tiles.
    await drawer.getByTestId('rose-history').locator('summary').click();
    await drawer.getByLabel('History of Heading').check();
    const roseMark = await page
      .getByTestId('rose-rose-1')
      .locator('.tile-history-mark')
      .boundingBox();
    check(
      'a wind rose that records shows the small history mark',
      roseMark !== null && roseMark.width <= 24 && roseMark.height <= 12,
      JSON.stringify(roseMark),
    );
    // Performance (ADR-0029): laylines at a fixed beat angle, drawn from the live true wind
    // direction (the sample data has none, so the test sends one) and heading.
    await drawer.getByLabel('Laylines').check();
    await drawer.getByLabel('Fixed beat angle').fill('40');
    const roseOne = page.getByTestId('rose-rose-1');
    const sendTrueWind = () =>
      ws.send(
        JSON.stringify({
          context: 'vessels.self',
          updates: [
            {
              values: [
                { path: 'environment.wind.directionTrue', value: 1.0 },
                { path: 'navigation.headingTrue', value: 0.3 },
              ],
            },
          ],
        }),
      );
    sendTrueWind();
    const windTimer = setInterval(sendTrueWind, 1000);
    let laylinesShown = false;
    for (let i = 0; i < 40 && !laylinesShown; i++) {
      laylinesShown = (await roseOne.locator('.layline').count()) === 2;
      if (!laylinesShown) await page.waitForTimeout(250);
    }
    clearInterval(windTimer);
    check(
      'the rose previews two laylines from the live true wind',
      laylinesShown && (await roseOne.locator('.marker.true').count()) === 1,
      String(await roseOne.locator('.layline').count()),
    );
    await page.getByText('No problems').waitFor();
    await shot(page, '05-desktop-night-gauge-and-rose');
    // Over the canvas (ADR-0048) every tile is see-through, the rose too: the display's drawing
    // shows through the editing grid.
    const roseBackground = await page
      .getByTestId('tile-rose-1')
      .evaluate((el) => el.ownerDocument.defaultView!.getComputedStyle(el).backgroundColor);
    check(
      'over the canvas the rose tile lets the display drawing through',
      roseBackground === 'rgba(0, 0, 0, 0)',
      roseBackground,
    );

    await page.getByRole('tab', { name: /Wind/ }).click();
    await page.getByRole('button', { name: 'Move page left' }).click();
    const tabs = await page.getByRole('tab').allTextContents();
    check('pages can be reordered', tabs.join('|') === 'Wind|Main|Gauges', tabs.join('|'));
    await save.click();
    await page.getByRole('status').filter({ hasText: 'Sent to' }).waitFor();
    const served3 = await sk.json(
      'GET',
      `/signalk/v1/api/esphelm/devices/${DEVICE_ID}/layout`,
      deviceToken,
    );
    type ServedPage = { title?: string; tiles: Record<string, unknown>[] };
    const pages = (served3.body.pages ?? []) as ServedPage[];
    const [gauge, rose] = pages[2]?.tiles ?? [];
    check(
      'the display gets the three pages in the edited order',
      JSON.stringify(pages.map((p) => [p.title, p.tiles.map((t) => t.type)])) ===
        JSON.stringify([
          ['Wind', ['wind_rose']],
          ['Main', ['value', 'value']],
          ['Gauges', ['gauge', 'wind_rose']],
        ]) &&
        JSON.stringify((pages[0]?.tiles[0]?.slots as Record<string, unknown>)?.center3) ===
          JSON.stringify({
            path: 'environment.depth.belowTransducer',
            unit: 'm',
            decimals: 1,
            label: 'Depth',
          }) &&
        JSON.stringify(gauge) ===
          JSON.stringify({
            type: 'gauge',
            id: 'tile-3',
            x: 0,
            y: 0,
            w: 1,
            h: 1,
            path: 'navigation.speedOverGround',
            min: 0,
            max: 12,
            unit: 'kn',
            label: 'SOG',
            zones: [{ from: 9.6, to: 12, state: 'warn' }],
          }) &&
        JSON.stringify({ ...rose, config: undefined }) ===
          JSON.stringify({
            type: 'wind_rose',
            id: 'rose-1',
            x: 1,
            y: 0,
            w: 1,
            h: 1,
            slots: {},
            history: ['heading'],
          }),
      JSON.stringify(pages),
    );
    check(
      'the display gets the laylines and the fixed beat angle',
      JSON.stringify(rose?.config) === JSON.stringify({ showLaylines: true, fixedBeat: 40 }),
      JSON.stringify(rose?.config),
    );
    check(
      "the display gets the wind rose's recorded values in their order",
      JSON.stringify(pages[0]?.tiles[0]?.history) ===
        JSON.stringify(['center3', 'apparentAngle', 'heading']),
      JSON.stringify(pages[0]?.tiles[0]?.history),
    );

    // Start over from the large-display template: listed first for this 720x720 display.
    await page.getByRole('button', { name: 'Templates' }).click();
    const first = await page
      .getByRole('menu', { name: 'Start from template' })
      .getByRole('menuitem')
      .first()
      .textContent();
    check(
      'large-display templates come first on a 720 display',
      /large display/.test(first ?? ''),
      first ?? '',
    );
    await page.getByRole('menuitem', { name: 'Sailing (large display)' }).click();
    await page.getByRole('button', { name: 'Replace' }).click();
    await page.getByText('No problems').waitFor();
    await page.waitForTimeout(1500); // live values
    await shot(page, '06-desktop-night-sailing-720');
    await save.click();
    await page.getByRole('status').filter({ hasText: 'Sent to' }).waitFor();
    const sailing = await sk.json(
      'GET',
      `/signalk/v1/api/esphelm/devices/${DEVICE_ID}/layout`,
      deviceToken,
    );
    check(
      'the display gets the Sailing template as it is',
      JSON.stringify(sailing.body.pages) === JSON.stringify(TEMPLATES['sailing-720']?.pages),
    );

    // The Helm layout puts the autopilot next to the wind rose. Drop WIND from its modes,
    // check the size hint, send it.
    await page.getByRole('button', { name: 'Templates' }).click();
    await page.getByRole('menuitem', { name: 'Helm (large display)' }).click();
    await page.getByRole('button', { name: 'Replace' }).click();
    await page.getByTestId('tile-autopilot').click();
    const apDrawer = page.getByRole('complementary', { name: 'Tile settings' });
    const apHint = (await apDrawer.locator('.size-hint').textContent()) ?? '';
    check(
      'the 2x2 autopilot on 720 gets its buttons',
      /course and mode buttons/.test(apHint),
      apHint,
    );
    await apDrawer.getByRole('checkbox', { name: 'WIND' }).uncheck();
    await page.getByText('No problems').waitFor();
    await page.waitForTimeout(1000);
    await shot(page, '07-desktop-night-helm-autopilot');
    await save.click();
    await page.getByRole('status').filter({ hasText: 'Sent to' }).waitFor();
    const helm = await sk.json(
      'GET',
      `/signalk/v1/api/esphelm/devices/${DEVICE_ID}/layout`,
      deviceToken,
    );
    const ap = ((helm.body.pages as ServedPage[] | undefined)?.[0]?.tiles ?? []).find(
      (t) => t.type === 'autopilot',
    );
    check(
      'the display gets the autopilot without WIND',
      JSON.stringify(ap) ===
        JSON.stringify({
          type: 'autopilot',
          id: 'autopilot',
          x: 2,
          y: 0,
          w: 2,
          h: 2,
          modes: ['auto', 'route'],
        }),
      JSON.stringify(ap),
    );

    // A chart page (a 1x1 grid with a chart tile, ADR-0030): the test chart from the charts
    // stand-in, previewed with its real tiles at the sample data's position. Then a second
    // column with a value beside the chart.
    await page.getByRole('button', { name: 'Add page' }).click();
    await page.getByRole('menuitem', { name: 'Chart page', exact: true }).click();
    const chartDrawer = page.getByRole('complementary', { name: 'Tile settings' });
    await chartDrawer.getByLabel('Chart').selectOption('test-chart');
    await chartDrawer.getByLabel('Zoom').fill('14');
    let chartTiles = 0;
    for (let i = 0; i < 40 && chartTiles === 0; i++) {
      chartTiles = await page.locator('[data-testid^="chart-"] image').count();
      if (chartTiles === 0) await page.waitForTimeout(250);
    }
    check(
      'the chart preview shows tiles around the live position',
      chartTiles > 0,
      `${chartTiles} tiles`,
    );
    await page.waitForTimeout(1500); // tile images load
    await shot(page, '07c-desktop-night-chart');
    await chartDrawer.getByRole('button', { name: 'Close settings' }).click();
    await page.getByLabel('Columns').fill('2');
    await page
      .getByRole('region', { name: 'Tiles' })
      .getByRole('button', { name: /^Value/ })
      .click();
    await page.getByLabel('Search SignalK paths').fill('speedOverGround');
    await page.getByRole('option', { name: /^navigation\.speedOverGround/ }).click();
    await page.waitForTimeout(1000);
    await shot(page, '07d-desktop-night-chart-beside-value');

    // An engine tile on a new page: its empty corners are hinted with a "+", as on a wind rose,
    // and one opens that corner in the drawer.
    await page.getByRole('button', { name: 'Add page' }).click();
    await page.getByRole('menuitem', { name: 'Grid page', exact: true }).click();
    await page
      .getByRole('region', { name: 'Tiles' })
      .getByRole('button', { name: /^Engine/ })
      .click();
    const engineCorners = page.locator('[data-testid^="engine-"] button.rose-slot.corner');
    await engineCorners.first().waitFor();
    check(
      'an engine tile hints its four empty corners with a +',
      (await engineCorners.count()) === 4 &&
        (await engineCorners.allTextContents()).every((t) => t === '+'),
      String(await engineCorners.allTextContents()),
    );
    // The bottom-right one too, clear of the tile's resize handle.
    await page.getByTestId('slot-engine-1-bottomRight').click({ timeout: 5000 });
    const engineDrawer = page.getByRole('complementary', { name: 'Tile settings' });
    check(
      "a corner's + opens that corner in the drawer",
      (await engineDrawer
        .locator('[data-testid="slot-section-bottomRight"]')
        .getAttribute('open')) !== null,
    );
    await shot(page, '07e-desktop-night-engine-corners');
    await engineDrawer.getByRole('button', { name: 'Close settings' }).click();

    // A battery tile (ADR-0046) on its own page: the drawer offers the server's battery, picking
    // it fills SignalK's paths, and the preview shows its live charge.
    await page.getByRole('button', { name: 'Add page' }).click();
    await page.getByRole('menuitem', { name: 'Grid page', exact: true }).click();
    await page
      .getByRole('region', { name: 'Tiles' })
      .getByRole('button', { name: /^Battery/ })
      .click();
    const batteryDrawer = page.getByRole('complementary', { name: 'Tile settings' });
    const batteryPick = batteryDrawer.getByLabel('Battery', { exact: true });
    // The editor refreshes the server's paths every 15 s.
    await batteryPick
      .locator('option[value="dock"]')
      .waitFor({ state: 'attached', timeout: 20000 });
    await batteryPick.selectOption('dock');
    const batteryPreview = page.locator('[data-testid^="battery-battery-"]').first();
    let batteryShown = '';
    for (let i = 0; i < 40 && !batteryShown.includes('64%'); i++) {
      batteryShown = (await batteryPreview.textContent()) ?? '';
      if (!batteryShown.includes('64%')) await page.waitForTimeout(250);
    }
    check(
      "the battery preview shows the server's battery",
      batteryShown.includes('64%') &&
        batteryShown.includes('12.9 V') &&
        batteryShown.includes('-4.5 A'),
      batteryShown,
    );
    await shot(page, '07f-desktop-night-battery');
    // A tank tile (ADR-0067) beside it: the drawer offers the server's tank, picking it fills
    // SignalK's paths, the fluid and the label, and the preview shows its level and volume.
    await page
      .getByRole('region', { name: 'Tiles' })
      .getByRole('button', { name: /^Tank/ })
      .click();
    const tankDrawer = page.getByRole('complementary', { name: 'Tile settings' });
    const tankPick = tankDrawer.getByLabel('Tank', { exact: true });
    await tankPick.locator('option[value="fuel.1"]').waitFor({ state: 'attached', timeout: 20000 });
    await tankPick.selectOption('fuel.1');
    const tankPreview = page.locator('[data-testid^="tank-tank-"]').first();
    let tankShown = '';
    for (let i = 0; i < 40 && !tankShown.includes('50 L'); i++) {
      tankShown = (await tankPreview.textContent()) ?? '';
      if (!tankShown.includes('50 L')) await page.waitForTimeout(250);
    }
    check(
      "the tank preview shows the server's tank",
      tankShown.includes('42') && tankShown.includes('50 L') && tankShown.includes('Fuel 1'),
      tankShown,
    );
    // A forecast tile (ADR-0055): this server has no weather provider, so the drawer says so and
    // the preview draws the example week, as many days as fit. Deleted again before saving.
    await page
      .getByRole('region', { name: 'Tiles' })
      .getByRole('button', { name: /^Weather forecast/ })
      .click();
    const forecastDrawer = page.getByRole('complementary', { name: 'Tile settings' });
    await forecastDrawer.getByTestId('forecast-example').waitFor();
    const forecastDays = await page.locator('[data-testid^="forecast-day-"]').count();
    check(
      'a forecast tile previews an example week and says the server has none',
      forecastDays >= 2,
      `${forecastDays} days`,
    );
    await forecastDrawer.getByRole('button', { name: 'Delete tile' }).click();
    // A tide tile (ADR-0057): no signalk-tides here, so the drawer says so and the preview draws
    // the example tide; feet show in the height now (the rows are elided to the tile's width, so
    // their " ft" depends on the clock). Deleted again before saving.
    await page
      .getByRole('region', { name: 'Tiles' })
      .getByRole('button', { name: /^Tide/ })
      .click();
    const tideDrawer = page.getByRole('complementary', { name: 'Tile settings' });
    await tideDrawer.getByTestId('tide-example').waitFor();
    await tideDrawer.getByLabel('Height unit').selectOption('ft');
    const tideCurve = await page.locator('[data-testid="tide-curve"]').count();
    const tideNow = (await page.locator('[data-testid="tide-now"]').first().textContent()) ?? '';
    check(
      'a tide tile previews an example tide in feet and says the server has none',
      tideCurve === 1 && tideNow.endsWith(' ft'),
      `${tideCurve} curve, now ${tideNow}`,
    );
    // The keel (ADR-0058): the Seabed checkbox fills the depth and speed paths.
    await tideDrawer.getByTestId('tide-seabed').locator('summary').click();
    await tideDrawer.getByLabel('Show the seabed').check();
    const seabed = await tideDrawer.getByTestId('tide-seabed').textContent();
    check(
      'the tide drawer fills the keel paths and the shallow limit in feet',
      (seabed ?? '').includes('environment.depth.belowKeel') &&
        (seabed ?? '').includes('navigation.speedOverGround') &&
        (await tideDrawer.getByLabel('Shallow below').inputValue()) === '6.6',
      (seabed ?? '').slice(0, 300),
    );
    await tideDrawer.getByRole('button', { name: 'Delete tile' }).click();
    await page.getByText('No problems').waitFor();
    await save.click();
    await page.getByRole('status').filter({ hasText: 'Sent to' }).waitFor();
    const withChart = await sk.json(
      'GET',
      `/signalk/v1/api/esphelm/devices/${DEVICE_ID}/layout`,
      deviceToken,
    );
    const chartPageServed = (withChart.body.pages as Record<string, unknown>[] | undefined)?.find(
      (p) => p.id === 'chart-1',
    );
    const [chartServed, besideServed] = (chartPageServed?.tiles ?? []) as Record<string, unknown>[];
    check(
      'the display gets the chart tile beside a value',
      JSON.stringify(chartPageServed?.grid) === JSON.stringify({ cols: 2, rows: 1 }) &&
        JSON.stringify(chartServed) ===
          JSON.stringify({
            type: 'chart',
            id: 'chart-1-map',
            x: 0,
            y: 0,
            w: 1,
            h: 1,
            chart: 'test-chart',
            zoom: 14,
          }) &&
        besideServed?.type === 'value' &&
        besideServed.x === 1 &&
        besideServed.path === 'navigation.speedOverGround',
      JSON.stringify(chartPageServed),
    );
    const batteryServed = (withChart.body.pages as { tiles: Record<string, unknown>[] }[])
      .flatMap((p) => p.tiles)
      .find((t) => t.type === 'battery');
    check(
      'the display gets the battery tile with the paths of the battery picked',
      batteryServed?.path === 'electrical.batteries.dock.capacity.stateOfCharge' &&
        batteryServed.label === 'Dock' &&
        JSON.stringify(batteryServed.voltage) ===
          JSON.stringify({ path: 'electrical.batteries.dock.voltage', unit: 'V', decimals: 1 }),
      JSON.stringify(batteryServed),
    );
    const tankServed = (withChart.body.pages as { tiles: Record<string, unknown>[] }[])
      .flatMap((p) => p.tiles)
      .find((t) => t.type === 'tank');
    check(
      'the display gets the tank tile with the paths of the tank picked',
      tankServed?.path === 'tanks.fuel.1.currentLevel' &&
        tankServed.label === 'Fuel 1' &&
        tankServed.fluid === 'fuel' &&
        tankServed.capacityPath === 'tanks.fuel.1.capacity' &&
        JSON.stringify(tankServed.volume) ===
          JSON.stringify({ path: 'tanks.fuel.1.currentVolume', unit: 'L', decimals: 0 }),
      JSON.stringify(tankServed),
    );
    await page.getByRole('tab', { name: 'Helm' }).click();

    // The display theme is part of the layout (the editor's own theme is not).
    await page
      .getByRole('group', { name: 'Display theme' })
      .getByRole('button', { name: 'Night' })
      .click();
    await page.waitForTimeout(500);
    await shot(page, '07b-desktop-night-editor-night-display');
    await save.click();
    await page.getByRole('status').filter({ hasText: 'Sent to' }).waitFor();
    const nightLayout = await sk.json(
      'GET',
      `/signalk/v1/api/esphelm/devices/${DEVICE_ID}/layout`,
      deviceToken,
    );
    check(
      'the display gets the night theme',
      nightLayout.body.theme === 'night',
      String(nightLayout.body.theme),
    );

    // Display settings (ADR-0015) travel with the layout too.
    await page.getByRole('button', { name: 'Display settings' }).click();
    const settingsDrawer = page.getByRole('complementary', { name: 'Display settings' });
    const startSelect = settingsDrawer.getByLabel('Start page');
    const helmId = await startSelect
      .locator('option')
      .filter({ hasText: /\. Helm$/ })
      .first()
      .getAttribute('value');
    await startSelect.selectOption(helmId ?? '');
    await settingsDrawer.getByLabel('Auto day/night').check();
    await settingsDrawer.getByLabel('Screen timeout').selectOption({ label: '5 min' });
    await settingsDrawer.getByLabel('Night brightness').fill('15');
    await page.waitForTimeout(500);
    await shot(page, '09-desktop-display-settings');
    await save.click();
    await page.getByRole('status').filter({ hasText: 'Sent to' }).last().waitFor();
    const withSettings = await sk.json(
      'GET',
      `/signalk/v1/api/esphelm/devices/${DEVICE_ID}/layout`,
      deviceToken,
    );
    // The forecast tile added above brought the browser's time zone (as a clock does); the zone
    // is checked with the clock below.
    const sentSettings = { ...(withSettings.body.settings as Record<string, unknown>) };
    delete sentSettings.timeZone;
    check(
      'the display gets its settings',
      JSON.stringify(sentSettings) ===
        JSON.stringify({
          startPage: helmId,
          autoTheme: 'sun',
          screenTimeout: 300,
          brightness: { night: 15 },
        }),
      JSON.stringify(withSettings.body.settings),
    );

    // Mute (ADR-0047): the display reports it takes the mute; muted, the footer shows it and the
    // display gets sound.mute; unmuted, the field is gone again.
    // In canvas mode the display's own footer is drawn (ADR-0048): its speaker shows as pixels.
    const mute = settingsDrawer.getByLabel('Mute all sound');
    const footerBefore = await canvasFooter(page, 48);
    await mute.check();
    check(
      'muted: the footer the display draws shows it',
      (await canvasFooter(page, 48)) !== footerBefore,
    );
    await page.waitForTimeout(300);
    await shot(page, '09b-desktop-sound-muted');
    await save.click();
    let muted = await sk.json(
      'GET',
      `/signalk/v1/api/esphelm/devices/${DEVICE_ID}/layout`,
      deviceToken,
    );
    for (
      let i = 0;
      i < 20 && !(muted.body.settings as { sound?: unknown } | undefined)?.sound;
      i++
    ) {
      await page.waitForTimeout(250);
      muted = await sk.json(
        'GET',
        `/signalk/v1/api/esphelm/devices/${DEVICE_ID}/layout`,
        deviceToken,
      );
    }
    const mutedSound = (muted.body.settings as { sound?: unknown } | undefined)?.sound;
    check(
      'the display gets the mute, and the footer preview shows it',
      JSON.stringify(mutedSound) === JSON.stringify({ mute: true }),
      JSON.stringify(mutedSound),
    );
    await mute.uncheck();
    await save.click();
    let unmuted = await sk.json(
      'GET',
      `/signalk/v1/api/esphelm/devices/${DEVICE_ID}/layout`,
      deviceToken,
    );
    for (
      let i = 0;
      i < 20 && (unmuted.body.settings as { sound?: unknown } | undefined)?.sound;
      i++
    ) {
      await page.waitForTimeout(250);
      unmuted = await sk.json(
        'GET',
        `/signalk/v1/api/esphelm/devices/${DEVICE_ID}/layout`,
        deviceToken,
      );
    }
    check(
      'unmuted, the layout has no sound settings again',
      (unmuted.body.settings as { sound?: unknown } | undefined)?.sound === undefined &&
        (await canvasFooter(page, 48)) === footerBefore,
      JSON.stringify(unmuted.body.settings),
    );

    // A position tile on a new page, in degrees, minutes and seconds.
    await page.getByRole('button', { name: 'Close settings' }).click();
    await page.getByRole('button', { name: 'Add page' }).click();
    await page.getByRole('menuitem', { name: 'Grid page' }).click();
    await page.getByRole('button', { name: /^Position/ }).click();
    const posDrawer = page.getByRole('complementary', { name: 'Tile settings' });
    await posDrawer.getByLabel('Degrees, minutes and seconds').check();
    await page.waitForTimeout(1500); // the sample data's position arrives
    await shot(page, '10-desktop-position-tile');
    await save.click();
    await page.getByRole('status').filter({ hasText: 'Sent to' }).last().waitFor();
    const withPosition = await sk.json(
      'GET',
      `/signalk/v1/api/esphelm/devices/${DEVICE_ID}/layout`,
      deviceToken,
    );
    const positionTile = (
      withPosition.body.pages as { tiles?: { type: string; format?: string }[] }[]
    )
      .flatMap((p) => p.tiles ?? [])
      .find((t) => t.type === 'position');
    check(
      'the display gets the position tile in DMS',
      positionTile?.format === 'dms',
      JSON.stringify(positionTile),
    );
    const posText = await page
      .getByTestId(/^position-/)
      .first()
      .textContent();
    check(
      'the preview shows the live position in DMS',
      /\d+° \d\d' \d\d\.\d" [NS]/.test(posText ?? ''),
      String(posText),
    );

    // A graph tile (ADR-0021) next to it: the live SOG, its 1 h window, sent to the display.
    await page.getByRole('button', { name: /^Graph/ }).click();
    const graphDrawer = page.getByRole('complementary', { name: 'Tile settings' });
    await graphDrawer.getByLabel('Search SignalK paths').fill('speedOverGround');
    await page.getByRole('option', { name: /^navigation\.speedOverGround/ }).click();
    await graphDrawer.getByLabel('Window').selectOption('1h');
    await page.waitForTimeout(1500); // live values
    const graphTile = page.getByTestId(/^tile-graph-/).first();
    const graphHint = (await graphDrawer.locator('.size-hint').textContent()) ?? '';
    check(
      'a graph tile previews its line and says what fits',
      (await graphTile.getByRole('img', { name: 'Graph' }).isVisible()) &&
        /^About \d+×\d+ px on this display: the line/.test(graphHint),
      graphHint,
    );
    await shot(page, '11-desktop-graph-tile');
    await save.click();
    await page.getByRole('status').filter({ hasText: 'Sent to' }).last().waitFor();
    const withGraph = await sk.json(
      'GET',
      `/signalk/v1/api/esphelm/devices/${DEVICE_ID}/layout`,
      deviceToken,
    );
    const servedGraph = (withGraph.body.pages as { tiles?: Record<string, unknown>[] }[])
      .flatMap((p) => p.tiles ?? [])
      .find((t) => t.type === 'graph');
    check(
      'the display gets the graph tile with its window',
      servedGraph?.path === 'navigation.speedOverGround' && servedGraph.window === '1h',
      JSON.stringify(servedGraph),
    );

    // A heading tape (ADR-0022) on a new page: the sample data's heading on the tape, COG only.
    await page.getByRole('button', { name: 'Add page' }).click();
    await page.getByRole('menuitem', { name: 'Grid page' }).click();
    await page.getByRole('button', { name: /^Heading tape/ }).click();
    const tapeDrawer = page.getByRole('complementary', { name: 'Tile settings' });
    await tapeDrawer.getByRole('checkbox', { name: 'Bearing to the next waypoint' }).uncheck();
    await tapeDrawer.getByRole('checkbox', { name: 'Autopilot target' }).uncheck();
    await page.waitForTimeout(1500); // live values
    const tapeText =
      (await page
        .getByTestId(/^tape-/)
        .first()
        .locator('.tape-number')
        .textContent()) ?? '';
    await shot(page, '12-desktop-heading-tape');
    await save.click();
    await page.getByRole('status').filter({ hasText: 'Sent to' }).last().waitFor();
    const withTape = await sk.json(
      'GET',
      `/signalk/v1/api/esphelm/devices/${DEVICE_ID}/layout`,
      deviceToken,
    );
    const servedTape = (withTape.body.pages as { tiles?: Record<string, unknown>[] }[])
      .flatMap((p) => p.tiles ?? [])
      .find((t) => t.type === 'heading_tape');
    check(
      'a heading tape previews the heading and the display gets it with COG only',
      /^(\d+°T|--)$/.test(tapeText) && JSON.stringify(servedTape?.markers) === '["cog"]',
      `${tapeText} ${JSON.stringify(servedTape)}`,
    );

    // A centre-zero gauge (ADR-0023) on a new page: plus/minus, sent to the display.
    await page.getByRole('button', { name: 'Add page' }).click();
    await page.getByRole('menuitem', { name: 'Grid page' }).click();
    await page.getByRole('button', { name: /^Gauge/ }).click();
    const czDrawer = page.getByRole('complementary', { name: 'Tile settings' });
    await czDrawer.getByLabel('Search SignalK paths').fill('speedOverGround');
    await page.getByRole('option', { name: /^navigation\.speedOverGround/ }).click();
    await czDrawer.getByLabel('Centre zero').check();
    await czDrawer.getByLabel('Sides').selectOption('plusMinus');
    await page.waitForTimeout(1500); // live values
    await shot(page, '13-desktop-center-zero');
    await save.click();
    await page.getByRole('status').filter({ hasText: 'Sent to' }).last().waitFor();
    const withCz = await sk.json(
      'GET',
      `/signalk/v1/api/esphelm/devices/${DEVICE_ID}/layout`,
      deviceToken,
    );
    const servedCz = (withCz.body.pages as { tiles?: Record<string, unknown>[] }[])
      .flatMap((p) => p.tiles ?? [])
      .find((t) => t.type === 'gauge' && t.centerZero === true);
    check(
      'a centre-zero gauge reaches the display with a symmetric range and plus/minus',
      servedCz?.sides === 'plusMinus' && Number(servedCz.min) < 0 && Number(servedCz.max) > 0,
      JSON.stringify(servedCz),
    );

    // A clock (ADR-0024) on a new page, Stockholm time and the clock screen saver.
    await page.getByRole('button', { name: 'Add page' }).click();
    await page.getByRole('menuitem', { name: 'Grid page' }).click();
    await page.getByRole('button', { name: /^Clock/ }).click();
    const clockDrawer = page.getByRole('complementary', { name: 'Tile settings' });
    await clockDrawer.getByRole('checkbox', { name: '12-hour clock' }).check();
    const clockText =
      (await page
        .getByTestId(/^clock-/)
        .first()
        .textContent()) ?? '';
    await page.getByRole('button', { name: 'Display settings' }).click();
    const clockSettings = page.getByRole('complementary', { name: 'Display settings' });
    await clockSettings.getByLabel('Time zone').selectOption('Europe/Stockholm');
    await clockSettings.getByLabel('Screen timeout').selectOption('300');
    await clockSettings.getByLabel('Screen saver', { exact: true }).selectOption('both');
    await shot(page, '14-desktop-clock-settings');
    await save.click();
    await page.getByRole('status').filter({ hasText: 'Sent to' }).last().waitFor();
    const withClock = await sk.json(
      'GET',
      `/signalk/v1/api/esphelm/devices/${DEVICE_ID}/layout`,
      deviceToken,
    );
    const servedClock = (withClock.body.pages as { tiles?: Record<string, unknown>[] }[])
      .flatMap((p) => p.tiles ?? [])
      .find((t) => t.type === 'clock');
    const servedSettings = withClock.body.settings as Record<string, unknown> | undefined;
    check(
      'a clock previews the time and the display gets it with the zone rule and the screen saver',
      /\d{1,2}:\d\d(AM|PM)/.test(clockText) &&
        servedClock?.hour12 === true &&
        JSON.stringify(servedSettings?.timeZone) ===
          '{"name":"Europe/Stockholm","posix":"<+01>-1<+02>,M3.5.0,M10.5.0/3"}' &&
        servedSettings?.screenSaver === 'both' &&
        servedSettings.screenTimeout === 300,
      `${clockText} ${JSON.stringify(servedClock)} ${JSON.stringify(servedSettings)}`,
    );

    // An alarms tile (ADR-0038) on the canvas lists the server's notifications, as the display's
    // does: SOG in an alarm zone of its metadata makes the server raise one, and clearing the
    // zone ends it. The page area above the footer is compared.
    await page.getByRole('button', { name: 'Add page' }).click();
    await page.getByRole('menuitem', { name: 'Grid page' }).click();
    await page.getByRole('button', { name: /^Alarms/ }).click();
    const alarmsCanvas = await canvasInfo(page);
    const alarmRows = async () => canvasRows(page, 0, alarmsCanvas.height - 64);
    const noAlarms = await alarmRows();
    const sogMetaUrl = '/signalk/v1/api/vessels/self/navigation/speedOverGround/meta';
    await sk.json('PUT', sogMetaUrl, sk.admin, {
      value: { units: 'm/s', zones: [{ lower: 0, state: 'alarm' }] },
    });
    let listed = false;
    for (let i = 0; i < 40 && !listed; i++) {
      await page.waitForTimeout(500);
      listed = (await alarmRows()) !== noAlarms;
    }
    await shot(page, '14b-desktop-alarms-canvas');
    check("the alarms tile on the canvas lists the server's notification", listed);
    await sk.json('PUT', sogMetaUrl, sk.admin, { value: { units: 'm/s', zones: [] } });
    let gone = false;
    for (let i = 0; i < 40 && !gone; i++) {
      await page.waitForTimeout(500);
      gone = (await alarmRows()) === noAlarms;
    }
    check('cleared on the server, the alarms tile on the canvas is empty again', gone);
    await save.click();
    await page.getByRole('status').filter({ hasText: 'Sent to' }).last().waitFor();

    // Sharing (ADR-0027): a second display, export, import with a remapped path, link, separate.
    const DEVICE_ID2 = '0b0b0b0b-1111-2222-0ba2-0000ed170002';
    const token2 = await sk.deviceToken(DEVICE_ID2, 'readwrite');
    await sk.json('POST', '/signalk/v1/api/esphelm/devices/hello', token2, {
      ...hello,
      deviceId: DEVICE_ID2,
    });
    await sk.json('PUT', `/plugins/esphelm/api/devices/${DEVICE_ID2}`, sk.admin, {
      state: 'adopted',
      name: 'Cockpit',
    });
    const helmLayout = await sk.json(
      'GET',
      `/signalk/v1/api/esphelm/devices/${DEVICE_ID}/layout`,
      deviceToken,
    );
    await page.reload();
    await page.getByRole('button', { name: 'light theme' }).click();
    await page.getByRole('button', { name: 'Share', exact: true }).click();
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('menuitem', { name: /^Export file/ }).click(),
    ]);
    const exported = join(SHOTS, download.suggestedFilename());
    await download.saveAs(exported);
    const exportedText = readFileSync(exported, 'utf8');
    check(
      'Export file downloads the layout',
      /^esphelm-.+\.json$/.test(download.suggestedFilename()) &&
        JSON.stringify(JSON.parse(exportedText)) === JSON.stringify(helmLayout.body),
      download.suggestedFilename(),
    );

    // A picture of every page (ADR-0066): the pages in bezels, rows of up to three, one PNG.
    const canvasSize = await page
      .getByTestId('display-canvas')
      .evaluate((el) => [
        (el as unknown as { width: number }).width,
        (el as unknown as { height: number }).height,
      ]);
    const shownTab = await page
      .locator('.page-tabs [role="tab"][aria-selected="true"]')
      .first()
      .textContent();
    await page.getByRole('button', { name: 'Share', exact: true }).click();
    const [picture] = await Promise.all([
      page.waitForEvent('download', { timeout: 60000 }),
      page.getByRole('menuitem', { name: /^Picture of all pages/ }).click(),
    ]);
    const picturePath = join(SHOTS, 'picture-all-pages.png');
    await picture.saveAs(picturePath);
    const png = readFileSync(picturePath);
    const pageCount = (helmLayout.body as { pages: unknown[] }).pages.length;
    const want = pictureGeometry(pageCount, canvasSize[0]!, canvasSize[1]!);
    const pictureStatus = await page
      .getByRole('status')
      .filter({ hasText: /Saved .*-pages\.png/ })
      .last()
      .textContent();
    check(
      'Picture of all pages downloads one PNG of every page in rows of up to three',
      png.readUInt32BE(0) === 0x89504e47 &&
        png.readUInt32BE(16) === want.width &&
        png.readUInt32BE(20) === want.height &&
        /-pages\.png$/.test(picture.suggestedFilename()),
      `${picture.suggestedFilename()} ${png.readUInt32BE(16)}x${png.readUInt32BE(20)}, want ${want.width}x${want.height} for ${pageCount} pages`,
    );
    check(
      'the chart and graph previews were copied into the picture',
      !!pictureStatus && !pictureStatus.includes('could not copy'),
      pictureStatus ?? '',
    );
    check(
      'after the picture the editor shows the page it showed before',
      (await page
        .locator('.page-tabs [role="tab"][aria-selected="true"]')
        .first()
        .textContent()) === shownTab,
      shownTab ?? '',
    );

    // Another boat's file: SOG is on a path this server doesn't have.
    const foreign = join(SHOTS, 'foreign.json');
    writeFileSync(
      foreign,
      exportedText.replaceAll('"navigation.speedOverGround"', '"electrical.batteries.e2e.voltage"'),
    );
    await page.getByRole('combobox', { name: 'Display', exact: true }).selectOption(DEVICE_ID2);
    await page.getByRole('button', { name: 'Share', exact: true }).click();
    await page.getByLabel('Layout file').setInputFiles(foreign);
    await page
      .getByRole('dialog', { name: 'Import layout' })
      .getByRole('button', { name: 'Replace' })
      .click();
    const remap = page.getByRole('dialog', { name: 'Replace paths' });
    const row = remap.getByRole('listitem').filter({ hasText: 'electrical.batteries.e2e.voltage' });
    await row.getByRole('button', { name: /^Replace with: / }).click();
    await row.getByLabel('Search Replace with').fill('speedOverGround');
    await row.getByRole('option', { name: /^navigation\.speedOverGround/ }).click();
    await shot(page, '15-desktop-import-remap');
    await remap.getByRole('button', { name: /^Replace \d/ }).click();
    await page.getByRole('button', { name: 'Save & send' }).click();
    await page.getByRole('status').filter({ hasText: 'Sent to Cockpit' }).waitFor();
    const cockpitServed = await sk.json(
      'GET',
      `/signalk/v1/api/esphelm/devices/${DEVICE_ID2}/layout`,
      token2,
    );
    const cockpitText = JSON.stringify(cockpitServed.body);
    check(
      'an imported layout gets the display’s own id, with the missing path replaced',
      cockpitServed.status === 200 &&
        (cockpitServed.body.id as string).endsWith(DEVICE_ID2.replace(/[^a-z0-9_-]/g, '')) &&
        cockpitText.includes('"navigation.speedOverGround"') &&
        !cockpitText.includes('electrical.batteries.e2e.voltage'),
      `${String(cockpitServed.body.id)}`,
    );

    // Link the cockpit display to the helm's layout, then give it its own copy again.
    const helmName = (await sk.json('GET', '/plugins/esphelm/api/devices', sk.admin))
      .body as unknown as {
      id: string;
      name?: string;
      hello: { board?: string };
    }[];
    const helmDevice = helmName.find((d) => d.id === DEVICE_ID)!;
    await page.getByRole('button', { name: 'Share', exact: true }).click();
    await page
      .getByRole('menuitem', { name: helmDevice.name ?? helmDevice.hello.board ?? DEVICE_ID })
      .click();
    await page.getByRole('button', { name: 'Link', exact: true }).click();
    await page.getByText(/^Shared with /).waitFor();
    const devicesLinked = (await sk.json('GET', '/plugins/esphelm/api/devices', sk.admin))
      .body as unknown as { id: string; layoutId?: string }[];
    const ids = (list: { id: string; layoutId?: string }[]) =>
      [DEVICE_ID, DEVICE_ID2].map((id) => list.find((d) => d.id === id)?.layoutId);
    const [sharedId, linkedId] = ids(devicesLinked);
    check(
      'Link gives both displays one layout',
      !!sharedId && sharedId === linkedId,
      `${sharedId} ${linkedId}`,
    );
    await page.getByRole('button', { name: 'Share', exact: true }).click();
    await shot(page, '16-desktop-share-linked');
    await page.getByRole('menuitem', { name: /^Make a separate copy/ }).click();
    await page.getByRole('button', { name: 'Save & send' }).click();
    await page.getByRole('status').filter({ hasText: 'Sent to Cockpit' }).waitFor();
    const [helmAfter, ownAfter] = ids(
      (await sk.json('GET', '/plugins/esphelm/api/devices', sk.admin)).body as unknown as {
        id: string;
        layoutId?: string;
      }[],
    );
    check(
      'Make a separate copy gives the display its own layout again',
      helmAfter === sharedId && !!ownAfter && ownAfter !== helmAfter,
      `${helmAfter} ${ownAfter}`,
    );
    await page.getByRole('combobox', { name: 'Display', exact: true }).selectOption(DEVICE_ID);

    // Mounting rotation (ADR-0028): the helm display says hello as a 1280x800 panel that can turn.
    // The editor follows without a reload; Display settings > Mounted > 90 degrees previews it as
    // 800x1280 at once and Save & send puts the rotation in the layout. Linking a square display
    // to it warns.
    const frame = page.locator('.display-frame');
    const viewport = page.viewportSize();
    const sizeShown = (text: string) =>
      page
        .locator('.device-size')
        .getByText(text, { exact: true })
        .waitFor({ timeout: 15000 })
        .then(
          () => true,
          () => false,
        );
    await sk.json('POST', '/signalk/v1/api/esphelm/devices/hello', deviceToken, {
      ...hello,
      display: { width: 1280, height: 800, rotation: 0 },
    });
    check(
      'rotation: the editor follows a new display size without a reload',
      await sizeShown('1280×800'),
    );
    await page.waitForTimeout(300);
    const wide = await frame.boundingBox();
    check(
      'rotation: a landscape preview is wider than a square one',
      !!wide && !!viewport && wide.width > 600 && wide.y + wide.height <= viewport.height,
      JSON.stringify(wide),
    );
    await shot(page, '17-desktop-landscape');
    await page.getByRole('button', { name: 'Display settings' }).click();
    const mounting = page.getByRole('complementary', { name: 'Display settings' });
    await mounting.getByLabel('Rotation').selectOption('90');
    check(
      'rotation: Mounted turned 90 degrees previews the turned screen',
      await sizeShown('800×1280'),
    );
    await page.getByRole('button', { name: 'Display settings' }).click();
    await page.waitForTimeout(300);
    const tall = await frame.boundingBox();
    check(
      'rotation: a portrait preview fits the window',
      !!tall && !!viewport && tall.y + tall.height <= viewport.height && tall.height > tall.width,
      JSON.stringify(tall),
    );
    await shot(page, '18-desktop-portrait');
    await page.getByRole('button', { name: 'Save & send' }).click();
    await page.getByRole('status').filter({ hasText: /^Sent/ }).waitFor();
    const turnedLayout = await sk.json(
      'GET',
      `/signalk/v1/api/esphelm/devices/${DEVICE_ID}/layout`,
      deviceToken,
    );
    check(
      'rotation: Save & send puts it in the layout',
      (turnedLayout.body.settings as { rotation?: number } | undefined)?.rotation === 90,
      JSON.stringify(turnedLayout.body.settings),
    );
    await page.getByRole('combobox', { name: 'Display', exact: true }).selectOption(DEVICE_ID2);
    await page.getByRole('button', { name: 'Share', exact: true }).click();
    await page
      .getByRole('menuitem', { name: helmDevice.name ?? helmDevice.hello.board ?? DEVICE_ID })
      .click();
    check(
      'rotation: linking displays of different shapes warns',
      await page
        .getByText(/Its screen is landscape \(1280×800\)/)
        .waitFor({ timeout: 5000 })
        .then(
          () => true,
          () => false,
        ),
    );
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.keyboard.press('Escape');
    // Back as it was for the rest: not turned, the display's own size.
    await page.getByRole('combobox', { name: 'Display', exact: true }).selectOption(DEVICE_ID);
    await page.getByRole('button', { name: 'Display settings' }).click();
    await mounting.getByLabel('Rotation').selectOption('0');
    await page.getByRole('button', { name: 'Display settings' }).click();
    await page.getByRole('button', { name: 'Save & send' }).click();
    await page.getByRole('status').filter({ hasText: /^Sent/ }).waitFor();
    await sk.json('POST', '/signalk/v1/api/esphelm/devices/hello', deviceToken, hello);
    await sizeShown('720×720');

    // Firmware updates (ADR-0036): the display reports updates; an image is uploaded in the
    // dialog and installed, and the display is offered it.
    await sk.json('POST', '/signalk/v1/api/esphelm/devices/hello', deviceToken, {
      ...hello,
      fw: { version: '0.4.0', build: 'aa'.repeat(32) },
      capabilities: { ...(hello as unknown as { capabilities: object }).capabilities, ota: true },
    });
    const image = Buffer.alloc(64 * 1024, 0x5a);
    image[0] = 0xe9;
    image.writeUInt32LE(0xabcd5432, 0x20);
    Buffer.from('bb'.repeat(32), 'hex').copy(image, 0x20 + 0x90);
    image.write(
      `ESPHELM-IMAGE/1 fw=0.5.0 board=${(hello as unknown as { board: string }).board} kind=color\0`,
      4096,
      'latin1',
    );
    await page.getByRole('button', { name: 'Firmware', exact: true }).click();
    const fwDialog = page.getByRole('dialog', { name: 'Firmware' });
    await fwDialog.getByLabel('Firmware image').setInputFiles({
      name: 'esphelm-p4-0.5.0.ota.bin',
      mimeType: 'application/octet-stream',
      buffer: image,
    });
    check(
      'firmware: an uploaded image is read and listed',
      await fwDialog
        .getByText(/Added 0\.5\.0 for/)
        .waitFor({ timeout: 10000 })
        .then(
          () => true,
          () => false,
        ),
    );
    await shot(page, '19-desktop-firmware');
    await fwDialog.getByRole('button', { name: 'Install' }).click();
    await fwDialog.getByRole('button', { name: 'Update', exact: true }).click();
    await fwDialog.getByText(/is updating to 0\.5\.0/).waitFor({ timeout: 10000 });
    const fwDevices = await sk.json('GET', '/plugins/esphelm/api/devices', sk.admin);
    const fwDevice = (
      fwDevices.body as unknown as { id: string; update?: { state: string; version: string } }[]
    ).find((d) => d.id === DEVICE_ID);
    check(
      'firmware: Install asks the display to update',
      fwDevice?.update?.state === 'requested' && fwDevice.update.version === '0.5.0',
      JSON.stringify(fwDevice?.update),
    );
    await fwDialog.getByRole('button', { name: 'Close' }).click();
    check(
      'firmware: the display list shows the update waiting',
      await page
        .getByText('Update to 0.5.0 waits for the display')
        .waitFor({ timeout: 10000 })
        .then(
          () => true,
          () => false,
        ),
    );
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await sk.json('POST', '/signalk/v1/api/esphelm/devices/hello', deviceToken, hello);

    // Display access (ADR-0044): a spare display approved for 20 days is flagged, then removed in
    // the editor, which revokes its SignalK access too.
    const SPARE_ID = '0b0b0b0b-1111-2222-0ba2-0000ed170003';
    const spareToken = await sk.deviceToken(SPARE_ID, 'readwrite', '20d');
    await sk.json('POST', '/signalk/v1/api/esphelm/devices/hello', spareToken, {
      ...hello,
      deviceId: SPARE_ID,
    });
    await sk.json('PUT', `/plugins/esphelm/api/devices/${SPARE_ID}`, sk.admin, {
      state: 'adopted',
      name: 'Spare',
    });
    const skDevices = async () =>
      ((await sk.json('GET', '/skServer/security/devices', sk.admin)).body as unknown as {
        clientId: string;
        tokenExpiry?: number;
      }[]) ?? [];
    // 2.17 and 2.19 don't record a token's expiry; then the editor has nothing to show.
    const recordsExpiry = (await skDevices()).some(
      (d) => d.clientId === SPARE_ID && typeof d.tokenExpiry === 'number',
    );
    await page.reload();
    const spareRow = displays.getByRole('listitem').filter({ hasText: 'Spare' });
    await spareRow.waitFor();
    const warned = await spareRow
      .getByText(/SignalK access ends in (19|20) days/)
      .waitFor({ timeout: 10000 })
      .then(
        () => true,
        () => false,
      );
    check(
      recordsExpiry
        ? 'access: a display approved for 20 days is warned about'
        : `access: no expiry shown (SignalK ${sk.version} records none)`,
      warned === recordsExpiry,
      `recordsExpiry=${recordsExpiry} warned=${warned}`,
    );
    // The other two were approved with no expiration: only the spare has a line.
    const accessLines = await displays.getByText(/SignalK access/).allInnerTexts();
    check(
      'access: displays approved with no expiration show no access line',
      accessLines.length === (recordsExpiry ? 1 : 0),
      accessLines.join(' | '),
    );
    await spareRow.locator('button.device').click();
    await spareRow.getByRole('button', { name: 'Remove display' }).click();
    await shot(page, '16-desktop-remove-display');
    await spareRow
      .getByRole('group', { name: 'Remove display' })
      .getByRole('button', { name: 'Remove', exact: true })
      .click();
    await page.getByRole('status').filter({ hasText: 'Removed Spare' }).waitFor();
    const statusText = (
      await page.getByRole('status').filter({ hasText: 'Removed Spare' }).innerText()
    ).trim();
    const pluginDevices = (await sk.json('GET', '/plugins/esphelm/api/devices', sk.admin))
      .body as unknown as { id: string }[];
    check(
      'access: Remove forgets the display and revokes its SignalK access',
      /its SignalK access is revoked/.test(statusText) &&
        !pluginDevices.some((d) => d.id === SPARE_ID) &&
        !(await skDevices()).some((d) => d.clientId === SPARE_ID),
      statusText,
    );
    const afterRevoke = await sk.json('POST', '/signalk/v1/api/esphelm/devices/hello', spareToken, {
      ...hello,
      deviceId: SPARE_ID,
    });
    check(
      "access: the removed display's token is refused",
      afterRevoke.status === 401,
      String(afterRevoke.status),
    );
    check(
      'access: the other displays stay',
      pluginDevices.some((d) => d.id === DEVICE_ID) &&
        pluginDevices.some((d) => d.id === DEVICE_ID2),
    );

    check(
      'no errors in the browser console',
      consoleErrors.length === 0,
      consoleErrors.join(' | '),
    );

    // Phone size with touch, drawer as a bottom sheet.
    const phone = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
    });
    await phone.addCookies([{ name: 'JAUTHENTICATION', value: sk.admin, url: sk.base }]);
    const mobile = await phone.newPage();
    await mobile.goto(editorUrl);
    await mobile.getByTestId('tile-sog').waitFor();
    const phoneCanvas = await canvasInfo(mobile);
    check('phone: the display canvas shows', phoneCanvas.colours > 8, JSON.stringify(phoneCanvas));
    await mobile.getByRole('button', { name: 'dark theme' }).click();
    await mobile.getByTestId('tile-sog').tap();
    await mobile.getByRole('complementary', { name: 'Tile settings' }).waitFor();
    await mobile.waitForTimeout(500);
    await shot(mobile, '03-phone-dark-drawer');
    check('phone layout opens the tile drawer', true);
    await mobile.getByRole('button', { name: 'Close settings' }).tap();
    await mobile.getByTestId('slot-rose-center1').tap();
    const open = await mobile
      .getByRole('complementary', { name: 'Tile settings' })
      .getByTestId('slot-section-center1')
      .evaluate((el) => el.hasAttribute('open'));
    await mobile.waitForTimeout(500);
    await shot(mobile, '08-phone-dark-rose-slot');
    check('phone: tapping a rose slot opens it in the tile drawer', open);
    // The library is a sideways strip on a phone: a touch swipe on its buttons scrolls it.
    await mobile.getByRole('button', { name: 'Close settings' }).tap();
    const strip = mobile.getByRole('region', { name: 'Tiles' }).locator('ul');
    const box = await strip.boundingBox();
    const cdp = await phone.newCDPSession(mobile);
    if (box) {
      // Raw touch events: Chrome's synthesizeScrollGesture doesn't scroll even a plain list headless.
      const y = Math.round(box.y + box.height / 2);
      const at = (x: number) => [{ x: Math.round(x), y }];
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: at(box.x + box.width * 0.8),
      });
      for (let f = 0.75; f >= 0.2; f -= 0.05) {
        await cdp.send('Input.dispatchTouchEvent', {
          type: 'touchMove',
          touchPoints: at(box.x + box.width * f),
        });
      }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await mobile.waitForTimeout(300);
    }
    const scrolled = await strip.evaluate((el) => el.scrollLeft);
    check('phone: a swipe scrolls the tile library', scrolled > 0, `scrollLeft ${scrolled}`);
    await phone.close();

    // Demo displays (ADR-0041): listed after the real one; a layout is saved, never sent.
    const demoPage = await context.newPage();
    await demoPage.goto(editorUrl);
    const demoList = demoPage.getByRole('region', { name: 'Displays' });
    // A real display is registered, so the demo group starts collapsed.
    const demoToggle = demoList.getByRole('button', { name: /^Demo \(5\)/ });
    check(
      'demo displays start collapsed next to a real display',
      (await demoToggle.getAttribute('aria-expanded')) === 'false' &&
        (await demoList.getByRole('button', { name: /Demo 480x480/ }).count()) === 0,
    );
    await shot(demoPage, '19-demo-collapsed');
    await demoToggle.click();
    await demoList.getByRole('button', { name: /Demo 480x480/ }).click();
    await demoPage.getByText(/Demo display: try the editor here/).waitFor();
    await demoPage
      .getByRole('region', { name: 'Tiles' })
      .getByRole('button', { name: /Value/ })
      .click();
    await demoPage.getByLabel('Search SignalK paths').fill('speedOverGround');
    await demoPage.getByRole('option', { name: /^navigation\.speedOverGround/ }).click();
    await demoPage.getByText('No problems').waitFor();
    await demoPage.getByRole('button', { name: 'Save', exact: true }).first().click();
    await demoPage
      .getByRole('status')
      .filter({ hasText: 'Nothing receives a demo layout' })
      .waitFor();
    await demoPage.getByRole('button', { name: 'Saved ✓' }).waitFor();
    const demoDevices = (await (
      await fetch(`${sk.base}/plugins/esphelm/api/devices`, {
        headers: { Authorization: `Bearer ${sk.admin}` },
      })
    ).json()) as { id: string; demo?: boolean; layoutId?: string }[];
    check(
      'a demo display saves its layout with Save',
      demoDevices.some((d) => d.demo && d.layoutId !== undefined),
    );
    await demoPage.waitForTimeout(500);
    await shot(demoPage, '20-demo-display');
    const demo480 = await canvasInfo(demoPage);
    check(
      'demo 480x480: drawn by the 480 module',
      demo480.width === 480 && demo480.height === 480,
      JSON.stringify(demo480),
    );
    // Each demo display gets the module of its fonts (ADR-0048): one value tile on each.
    for (const [name, size, mono] of [
      [/Demo 720x720/, [720, 720], false],
      [/Demo 480x320/, [480, 320], false],
      [/Demo 400x300 black and white/, [400, 300], true],
      [/Demo 320x240/, [320, 240], false],
    ] as const) {
      // The editor keeps the previous display's layout on screen until this one's has loaded:
      // count its tiles only after that (a display without a saved layout has none to load).
      const loaded = demoPage
        .waitForResponse((r) => /\/layouts\//.test(r.url()) && r.request().method() === 'GET', {
          timeout: 5000,
        })
        .catch(() => null);
      await demoList.getByRole('button', { name }).click();
      await demoPage.getByText(/Demo display: try the editor here/).waitFor();
      await demoPage
        .locator('.device-size', { hasText: `${size[0]}×${size[1]}` })
        .waitFor({ timeout: 15000 });
      await loaded;
      if (
        (await demoPage.getByTestId('grid').count()) === 0 ||
        (await demoPage.locator('.tile').count()) === 0
      ) {
        await demoPage
          .getByRole('region', { name: 'Tiles' })
          .getByRole('button', { name: /Value/ })
          .click();
        await demoPage.getByLabel('Search SignalK paths').fill('speedOverGround');
        await demoPage.getByRole('option', { name: /^navigation\.speedOverGround/ }).click();
      }
      const info = await canvasInfo(
        demoPage,
        (i) => i.width === size[0] && i.height === size[1] && (!mono || i.blackAndWhite),
      );
      check(
        `${name.source.replace(/\\/g, '')}: drawn at ${size[0]}x${size[1]}${mono ? ' in black and white only' : ''}`,
        info.width === size[0] &&
          info.height === size[1] &&
          info.colours > 1 &&
          (!mono || info.blackAndWhite),
        JSON.stringify(info),
      );
      await shot(demoPage, `21-demo-${size[0]}x${size[1]}`);
    }

    // A demo display of your own size and kind (ADR-0041): added, drawn, deleted.
    await demoList.getByRole('button', { name: 'Add demo display' }).click();
    const form = demoPage.getByRole('form', { name: 'Add demo display' });
    await form.getByLabel('Width').fill('100');
    check(
      'add demo display: a size no display has is refused in the form',
      (await form.getByRole('button', { name: 'Add' }).isDisabled()) &&
        (await form.getByText(/from 160 to 1280/).count()) === 1,
    );
    await form.getByLabel('Width').fill('1024');
    await form.getByLabel('Height').fill('600');
    await form.locator('option', { hasText: /Automatic: Large/ }).waitFor({ state: 'attached' });
    await shot(demoPage, '22-add-demo-form');
    await form.getByRole('button', { name: 'Add' }).click();
    await demoList.getByRole('button', { name: /Demo 1024x600/ }).waitFor();
    await demoPage.getByText('No problems').or(demoPage.getByTestId('grid')).first().waitFor();
    await demoPage
      .getByRole('region', { name: 'Tiles' })
      .getByRole('button', { name: /Value/ })
      .click();
    await demoPage.getByLabel('Search SignalK paths').fill('speedOverGround');
    await demoPage.getByRole('option', { name: /^navigation\.speedOverGround/ }).click();
    const custom = await canvasInfo(demoPage, (i) => i.width === 1024 && i.height === 600);
    check(
      'a custom 1024x600 demo is drawn by the 720 module at its size',
      custom.width === 1024 && custom.height === 600 && custom.colours > 1,
      JSON.stringify(custom),
    );
    // The form again beside the new demo's canvas: the README's picture.
    await demoList.getByRole('button', { name: 'Add demo display' }).click();
    await form.getByLabel('Width').fill('800');
    await form.getByLabel('Height').fill('480');
    await form.getByLabel('Black and white').check();
    await form.scrollIntoViewIfNeeded();
    await shot(demoPage, '23-demo-custom');
    await form.getByRole('button', { name: 'Cancel' }).click();
    await demoList.getByRole('button', { name: 'Delete demo display' }).click();
    await demoList.getByRole('button', { name: 'Delete', exact: true }).click();
    await demoPage.getByText(/Deleted Demo 1024x600/).waitFor();
    check(
      'a custom demo display is deleted; the built-in ones have no delete',
      (await demoList.getByRole('button', { name: /Demo 1024x600/ }).count()) === 0 &&
        (await demoList.getByRole('button', { name: 'Delete demo display' }).count()) === 0,
    );
    await demoPage.close();
  } finally {
    await browser.close();
    await sk.stop();
  }
  console.log(failures > 0 ? `\n${failures} check(s) failed` : '\nall checks passed');
  if (failures > 0) process.exitCode = 1;
}

await main();

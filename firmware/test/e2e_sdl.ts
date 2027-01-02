/**
 * End-to-end test of the runtime firmware (SDL host build) against a real signalk-server with
 * the signalk-esphelm plugin:
 *   npm run build && npm run e2e:sdl            (UPDATE_GOLDEN=1 to regenerate golden images)
 * Needs: signalk-server (SIGNALK_SERVER=...), the ESPHome CLI (ESPHOME=..., default
 * ~/venv/bin/esphome), an X display for SDL, and Python with Pillow (PYTHON=..., default
 * ~/venv/bin/python). Uses throwaway directories; never touches ~/.signalk.
 */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createHash, X509Certificate } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  startSignalK,
  waitFor,
  type SignalKHarness,
} from '../../packages/plugin/scripts/sk-harness.js';
import { cacheRecord } from './cache_record.js';

const FIRMWARE = join(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = join(FIRMWARE, '..');
const GOLDEN = join(FIRMWARE, 'test/golden');
const FIXTURES = join(REPO, 'packages/schema/fixtures');
const ESPHOME = process.env.ESPHOME ?? join(homedir(), 'venv/bin/esphome');
const PYTHON = process.env.PYTHON ?? join(homedir(), 'venv/bin/python');
const PORT = Number(process.env.ESPHELM_E2E_PORT ?? 3993);
const UPDATE = process.env.UPDATE_GOLDEN === '1';
const binary = (name: string) => join(FIRMWARE, `.esphome/build/${name}/.pioenvs/${name}/program`);
// ESPHomeSignalK's ref for the builds (default: main, as in the YAML).
const SIGNALK_REF = process.env.ESPHELM_SIGNALK_REF;

/**
 * A host build's device id, as ESPHomeSignalK makes it (components/signalk/host_device_id.h): a
 * version 8 UUID from FNV-1a 64 over the ESPHome node name and the host MAC (ESPHome's default).
 */
function hostDeviceId(name: string, mac = [0x98, 0x35, 0x69, 0xab, 0xf6, 0x79]): string {
  const MASK = (1n << 64n) - 1n;
  const bytes = [...Buffer.from(name, 'utf8'), ...mac];
  const fnv = (start: bigint) =>
    bytes.reduce((h, b) => ((h ^ BigInt(b)) * 0x100000001b3n) & MASK, start);
  const hi = fnv(0xcbf29ce484222325n);
  const lo = fnv(hi);
  const hex = (v: bigint, n: number) => v.toString(16).padStart(n, '0');
  return [
    hex(hi >> 32n, 8),
    hex((hi >> 16n) & 0xffffn, 4),
    hex(0x8000n | (hi & 0x0fffn), 4),
    hex(0x8000n | ((lo >> 48n) & 0x3fffn), 4),
    hex(lo & 0xffffffffffffn, 12),
  ].join('-');
}
const DEVICE_ID = hostDeviceId('esphelm-sdl');
const MONO_ID = hostDeviceId('esphelm-sdl-mono');
const TLS_ID = hostDeviceId('esphelm-sdl-tls');

let failures = 0;
function check(label: string, ok: boolean, detail = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`);
  if (!ok) failures++;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitForAsync(pred: () => Promise<boolean>, ms: number): Promise<boolean> {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await pred()) return true;
    await sleep(250);
  }
  return pred();
}
const fixture = (rel: string) =>
  JSON.parse(readFileSync(join(FIXTURES, rel), 'utf8')) as Record<string, unknown> & {
    pages: { tiles: Record<string, unknown>[] }[];
  };

/**
 * The battery fixture (ADR-0046) for the e2e: the house battery with every value (its state of
 * charge going stale after 3 s), a start battery in % with an alarm zone, and an inverted BMS.
 */
function batteryLayout(id: string) {
  const l = fixture('valid/battery.json');
  const [house, start, bms] = l.pages[0]!.tiles;
  return {
    ...l,
    id,
    pages: [
      {
        ...l.pages[0]!,
        tiles: [
          { ...house, staleAfter: 3 },
          {
            ...start,
            unit: 'pct',
            decimals: 0,
            label: 'Start',
            zones: [{ to: 20, state: 'alarm' }],
          },
          { ...bms, label: 'BMS' },
        ],
      },
    ],
  };
}
/** Battery values: the house discharging with 14 h 20 left, the start battery low, the BMS charging. */
const BATTERY_VALUES: Record<string, number | string> = {
  'electrical.batteries.house.capacity.stateOfCharge': 0.78,
  'electrical.batteries.house.voltage': 12.8,
  'electrical.batteries.house.current': -8.2,
  'electrical.batteries.house.power': -105,
  'electrical.batteries.house.capacity.timeRemaining': 51600,
  'electrical.solar.main.panelPower': 120,
  'electrical.chargers.main.chargingMode': 'float',
  'electrical.batteries.start.capacity.stateOfCharge': 0.15,
  'electrical.batteries.bms.capacity.stateOfCharge': 0.55,
  'electrical.batteries.bms.current': -12, // inverted: charging
};
/** The house battery charging in bulk, with more sun. */
const BATTERY_CHARGING: Record<string, number | string> = {
  ...BATTERY_VALUES,
  'electrical.batteries.house.capacity.stateOfCharge': 0.32, // warn
  'electrical.batteries.house.voltage': 13.9,
  'electrical.batteries.house.current': 15.3,
  'electrical.batteries.house.power': 213,
  'electrical.solar.main.panelPower': 240,
  'electrical.chargers.main.chargingMode': 'bulk',
};

/**
 * The tank fixture (ADR-0067) for the e2e: fresh water (volume, capacity, history, zones, its level
 * going stale after 3 s), fuel in gallons, black water with high zones, and ballast in blue.
 */
function tankLayout(id: string) {
  const l = fixture('valid/tank.json');
  const [fresh, ...rest] = l.pages[0]!.tiles;
  return { ...l, id, pages: [{ ...l.pages[0]!, tiles: [{ ...fresh, staleAfter: 3 }, ...rest] }] };
}
/** Tank values: every tank at a normal level, fuel's volume from SignalK. */
const TANK_VALUES: Record<string, number> = {
  'tanks.freshWater.0.currentLevel': 0.65,
  'tanks.freshWater.0.currentVolume': 0.102,
  'tanks.freshWater.0.capacity': 0.16,
  'tanks.fuel.0.currentLevel': 0.29,
  'tanks.fuel.0.currentVolume': 0.0341,
  'tanks.blackWater.0.currentLevel': 0.07,
  'tanks.ballast.port.currentLevel': 0.5,
  'tanks.ballast.port.capacity': 0.4, // no volume path: 200 L from level x capacity
};
/** Fresh water low (alarm), black water nearly full (alarm), more ballast (320 L). */
const TANK_ALARMS: Record<string, number> = {
  'tanks.freshWater.0.currentLevel': 0.08,
  'tanks.freshWater.0.currentVolume': 0.0128,
  'tanks.freshWater.0.capacity': 0.16,
  'tanks.fuel.0.currentLevel': 0.2,
  'tanks.blackWater.0.currentLevel': 0.95,
  'tanks.ballast.port.currentLevel': 0.8,
};

/** Degrees to SignalK radians, for the sailing values. */
const rad = (deg: number) => (deg * Math.PI) / 180;
/**
 * Performance and tack tiles (ADR-0062), on starboard tack upwind: heading 315, wind from 0, TWA
 * 44 against a target of 41 (so "Head up"), 6.4 kn at 90 % of the polar (warn), the mark 1.9 nm
 * away on 010 (the layline 1865 m on, 9 min at 3.2 m/s).
 */
const SAILING_UPWIND: Record<string, number> = {
  'navigation.headingTrue': rad(315),
  'environment.wind.directionTrue': 0,
  'environment.wind.angleTrueWater': rad(44),
  'navigation.speedThroughWater': 3.29,
  'navigation.speedOverGround': 3.2,
  'performance.polarSpeedRatio': 0.9,
  'performance.polarSpeed': 3.66,
  'performance.targetSpeed': 3.4,
  'performance.velocityMadeGood': 2.37,
  'performance.targetVelocityMadeGood': 2.47,
  'performance.targetAngle': rad(41),
  'performance.beatAngle': rad(42),
  'performance.gybeAngle': rad(150),
  'navigation.course.calcValues.bearingTrue': rad(10),
  'navigation.course.calcValues.distance': 3500,
};

class Firmware {
  private proc: ChildProcess | undefined;
  private out = '';
  constructor(
    private readonly work: string,
    private readonly program = binary('esphelm-sdl'),
  ) {}

  get workDir(): string {
    return this.work;
  }

  private runs = 0;

  start(env: Record<string, string> = {}): void {
    if (this.out) writeFileSync(join(this.work, `firmware-${this.runs}.log`), this.log());
    this.runs++;
    this.out = '';
    this.proc = spawn(this.program, [], {
      cwd: this.work,
      stdio: ['ignore', 'pipe', 'pipe'],
      // The settings panel's values that change by themselves (uptime, deltas, ...) read "test".
      // ESPHome's preferences (the saved server, a pending access request) stay in the working
      // directory, not in ~/.esphome/prefs where they would outlive the run.
      env: { ...process.env, ESPHELM_TEST_INFO: 'fixed', ESPHOME_PREFDIR: this.work, ...env },
    });
    this.proc.stdout?.on('data', (d: Buffer) => (this.out += d.toString()));
    this.proc.stderr?.on('data', (d: Buffer) => (this.out += d.toString()));
  }

  log(): string {
    // Strip ANSI colour codes from the ESPHome logger.
    return this.out.replace(/\x1b\[[0-9;]*m/g, '');
  }

  count(re: RegExp): number {
    return (this.log().match(new RegExp(re.source, 'g')) ?? []).length;
  }

  async waitLog(re: RegExp, ms = 15000, atLeast = 1): Promise<boolean> {
    return waitFor(() => this.count(re) >= atLeast, ms);
  }

  async screenshot(name: string, outDir: string): Promise<void> {
    const bmp = join(outDir, `${name}.bmp`);
    writeFileSync(join(this.work, 'esphelm_shot_request'), bmp);
    const taken = await waitFor(() => existsSync(bmp), 5000);
    if (!taken) {
      check(`screenshot ${name}`, false, 'not taken');
      return;
    }
    await sleep(200);
    const args = ['-I', join(FIRMWARE, 'test/compare_images.py'), bmp, join(GOLDEN, `${name}.png`)];
    if (UPDATE) args.push('--update');
    let result: string;
    try {
      result = execFileSync(PYTHON, args, { encoding: 'utf8' }).trim();
    } catch (e) {
      result = String((e as { stdout?: string }).stdout ?? e).trim();
    }
    const status = (JSON.parse(result) as { status: string }).status;
    check(`screenshot ${name} matches golden`, status === 'match' || status === 'created', result);
  }

  saveLog(): void {
    writeFileSync(join(this.work, `firmware-${this.runs}.log`), this.log());
  }

  /** Waits for the program to end by itself (e.g. the boot guard's test crash). */
  async waitExit(ms = 15000): Promise<boolean> {
    return waitFor(() => this.proc?.exitCode !== null || this.proc?.signalCode !== null, ms);
  }

  async stop(): Promise<void> {
    if (!this.proc || this.proc.exitCode !== null) return;
    writeFileSync(join(this.work, 'esphelm_exit_request'), '');
    const exited = await waitFor(() => this.proc?.exitCode !== null, 5000);
    if (!exited) this.proc.kill('SIGKILL');
  }
}

/** A panned chart returns to the vessel after 20 s in the e2e (2 min on a display, ADR-0059). */
const PAN_RETURN = { ESPHELM_TEST_PAN_RETURN_MS: '20000' };

async function main(): Promise<void> {
  if (!process.env.DISPLAY) throw new Error('SDL needs an X display (DISPLAY is not set)');
  for (const config of [
    'firmware/esphelm_sdl.yaml',
    'firmware/esphelm_sdl_720.yaml',
    'firmware/esphelm_sdl_wide.yaml',
    'firmware/esphelm_sdl_mono.yaml',
    'firmware/esphelm_sdl_tls.yaml',
  ]) {
    console.log(`compiling ${config} for SignalK at 127.0.0.1:${PORT} ...`);
    execFileSync(
      ESPHOME,
      [
        '-s',
        'signalk_host',
        '127.0.0.1',
        '-s',
        'signalk_port',
        String(PORT),
        ...(SIGNALK_REF ? ['-s', 'signalk_ref', SIGNALK_REF] : []),
        'compile',
        config,
      ],
      { cwd: REPO, stdio: ['ignore', 'ignore', 'inherit'], timeout: 30 * 60 * 1000 },
    );
  }
  // Never let a test build talk to a real SignalK server (e.g. the default :3000): check that
  // the compiled code really uses the test port before starting any firmware.
  for (const name of [
    'esphelm-sdl',
    'esphelm-sdl-720',
    'esphelm-sdl-wide',
    'esphelm-sdl-mono',
    'esphelm-sdl-tls',
  ]) {
    const main = readFileSync(join(FIRMWARE, `.esphome/build/${name}/src/main.cpp`), 'utf8');
    if (!main.includes(`set_port(${PORT});`) || !main.includes('set_host("127.0.0.1");'))
      throw new Error(`${name} was not built for 127.0.0.1:${PORT}; refusing to run it`);
  }

  const work = mkdtempSync(join(tmpdir(), 'esphelm-fw-'));
  const shots = join(work, 'shots');
  mkdirSync(shots);
  let sk: SignalKHarness | undefined;
  const fw = new Firmware(work);
  const work720 = join(work, '720');
  mkdirSync(work720);
  const fw720 = new Firmware(work720, binary('esphelm-sdl-720'));
  const workWide = join(work, 'wide');
  mkdirSync(workWide);
  const fwWide = new Firmware(workWide, binary('esphelm-sdl-wide'));
  const workBoot = join(work, 'boot');
  mkdirSync(workBoot);
  const fwBoot = new Firmware(workBoot);
  const workSetup = join(work, 'setup');
  mkdirSync(workSetup);
  const fwSetup = new Firmware(workSetup);
  const workMono = join(work, 'mono');
  mkdirSync(workMono);
  const fwMono = new Firmware(workMono, binary('esphelm-sdl-mono'));
  const workTls = join(work, 'tls');
  mkdirSync(workTls);
  const fwTls = new Firmware(workTls, binary('esphelm-sdl-tls'));
  try {
    sk = await startSignalK({
      port: PORT,
      putEcho: [
        'electrical.switches.bilgePump.state',
        // Switch buttons (9b3c); shoreLimit is left unanswered on purpose.
        'electrical.switches.boiler.state',
        'electrical.switches.anchorLight.state',
        // The hvac tile's heater (9b4); the fridge's target is left unanswered on purpose.
        'environment.inside.heater.on',
        'environment.inside.heater.mode',
        'environment.inside.heater.level',
        'environment.inside.heater.targetTemperature',
      ],
      autopilotSim: true,
      chartSim: true,
      historySim: true,
      weatherSim: true,
      tideSim: true,
      racerSim: true,
    });
    // History from the server (ADR-0049) only where it is tested (9h2): elsewhere the provider
    // has nothing, so recorded values start empty as in every golden.
    sk.historySim.mode('empty');
    console.log(`signalk-server ${sk.version} on ${sk.base}; firmware working dir ${work}\n`);
    const { json, admin } = sk;

    // 1. First boot: the firmware asks SignalK for access (read/write) and says so on screen.
    fw.start(PAN_RETURN);
    const requested = await waitFor(
      () => fw.count(/Access request is pending approval/) > 0,
      20000,
    );
    const requests = await json('GET', '/skServer/security/access/requests', admin);
    const mine = (
      requests.body as unknown as { accessIdentifier: string; permissions: string }[]
    ).find((r) => r.accessIdentifier === DEVICE_ID);
    check(
      'firmware sends an access request asking for read/write',
      requested && mine?.permissions === 'readwrite',
      JSON.stringify(mine),
    );
    await sleep(1500);
    await fw.screenshot('01-waiting-for-approval', shots);

    // A restart while waiting asks the same request again: SignalK refuses a second request from
    // the same device while the first is pending, and the refusal never gets a token.
    await fw.stop();
    fw.start(PAN_RETURN);
    check(
      'after a restart the firmware waits for its first access request',
      await fw.waitLog(/Waiting for the access request \/signalk\/v1\/requests\//, 20000),
    );
    await sleep(1500);
    check(
      'and sends no second request',
      fw.count(/Trying to request access/) === 0,
      String(fw.count(/Trying to request access/)),
    );

    // 2. Approve it: the firmware gets its token, says hello and waits for adoption.
    await sk.approve(DEVICE_ID, 'readwrite');
    check(
      'firmware registers as pending after approval',
      await fw.waitLog(/pending adoption/, 20000),
    );
    await sleep(700);
    await fw.screenshot('02-adopt-this-display', shots);

    // 3. Adopt and assign a layout: the version delta makes the firmware fetch and render it.
    const layout = fixture('valid/grid-2x2-values-480.json');
    await json('PUT', `/plugins/esphelm/api/layouts/${String(layout.id)}`, admin, layout);
    await json('PUT', `/plugins/esphelm/api/devices/${DEVICE_ID}`, admin, {
      state: 'adopted',
      layoutId: layout.id,
    });
    check(
      'firmware fetches and renders the assigned layout',
      await fw.waitLog(/Showing fetched layout "grid-480" \(1 pages/),
    );

    // 4. Live values (SI) arrive via the layout-derived subscription and are shown converted.
    // `let`: the history step restarts the server, which closes this socket (reopened there).
    let { ws } = await sk.stream(admin);
    const publish = (values: Record<string, number | boolean | string | object | null>) =>
      ws.send(
        JSON.stringify({
          context: 'vessels.self',
          updates: [{ values: Object.entries(values).map(([path, value]) => ({ path, value })) }],
        }),
      );
    await sleep(1000);
    publish({
      'navigation.speedOverGround': 5.0, // 9.7 kn
      'environment.wind.speedApparent': 7.2, // 14.0 kn
      'environment.wind.speedTrue': 6.0, // 11.7 kn
      'navigation.speedThroughWater': 4.8, // 9.3 kn
    });
    await sleep(1500);
    await fw.screenshot('03-live-values', shots);

    // 5. Edit the layout (drop STW, relabel, short staleAfter): the path set shrinks, so the
    //    firmware must resubscribe (unsubscribe-all + full subscribe) and keep its socket.
    const tiles = layout.pages[0]?.tiles ?? [];
    const edited = {
      ...layout,
      pages: [
        {
          ...layout.pages[0],
          tiles: [
            { ...tiles[0], label: 'Speed', staleAfter: 6, w: 2 },
            { ...tiles[1], x: 0, y: 1, staleAfter: 6 },
            { ...tiles[2], x: 1, y: 1, staleAfter: 6 },
          ],
        },
      ],
    };
    const saved = await json(
      'PUT',
      `/plugins/esphelm/api/layouts/${String(layout.id)}`,
      admin,
      edited,
    );
    check(
      'edited layout is accepted by the plugin',
      saved.status === 200,
      JSON.stringify(saved.body),
    );
    check(
      'firmware picks up the edit',
      await fw.waitLog(/Showing fetched layout "grid-480"/, 15000, 2),
    );
    // 3 tile paths, the layout version and firmware offer paths, and notifications.* (the alarm
    // banner).
    check(
      'firmware resubscribes when paths are removed',
      await fw.waitLog(/Resubscribing to 6 paths/),
    );
    check(
      'the SignalK socket stays connected',
      fw.count(/Connected to SignalK stream/) === 1,
      `${fw.count(/Connected to SignalK stream/)} connects`,
    );
    await sleep(1500);
    await fw.screenshot('04-edited-layout', shots);

    // 6. A layout with several pages and every widget: a footer appears, only the visible page
    //    is built, and changing page resubscribes to that page's paths (the server replays the
    //    cached values, so the new page shows them at once).
    const multi = fixture('valid/multi-page-widgets-480.json');
    await json('PUT', `/plugins/esphelm/api/layouts/${String(multi.id)}`, admin, multi);
    await json('PUT', `/plugins/esphelm/api/devices/${DEVICE_ID}`, admin, { layoutId: multi.id });
    check(
      'firmware renders the multi-page layout',
      await fw.waitLog(/Showing fetched layout "multi-480" \(5 pages/),
    );
    publish({
      'navigation.speedOverGround': 3.2, // 6.2 kn
      'electrical.batteries.house.capacity.stateOfCharge': 0.82, // 82 %
      'electrical.batteries.house.voltage': 12.6,
      'environment.wind.angleApparent': -0.6, // 34 deg to port
      'environment.wind.speedApparent': 7.0, // 13.6 kn
      'environment.wind.speedTrue': 5.0, // 9.7 kn
      'environment.wind.directionTrue': 0.4,
      'navigation.headingTrue': 1.2, // 69 deg; true wind 46 deg to port
      'propulsion.main.revolutions': 40, // 2400 rpm
      'propulsion.main.oilPressure': 350000, // 3.5 bar
      'electrical.switches.bilgePump.state': false,
    });
    await sleep(1500);
    await fw.screenshot('05-multi-mixed', shots);

    const goTo = async (index: number, title: string) => {
      writeFileSync(join(fw.workDir, 'esphelm_page_request'), String(index));
      const shown = await fw.waitLog(new RegExp(`Page ${index + 1}/5 "${title}"`));
      check(`page hook shows page ${index + 1} (${title})`, shown);
      await sleep(1500);
    };
    await goTo(1, 'Wind');
    await fw.screenshot('06-multi-wind', shots);
    await goTo(2, 'Engine');
    await fw.screenshot('07-multi-engine', shots);

    // 7. Tapping the switch sends a PUT; the echo plugin answers with a delta and the switch
    //    follows the path's value.
    writeFileSync(join(fw.workDir, 'esphelm_tap_request'), 'bilge');
    check(
      'switch tap sends a PUT',
      await fw.waitLog(/Put request: .*electrical\.switches\.bilgePump\.state.*true/),
    );
    let switched = false;
    for (let i = 0; i < 20 && !switched; i++) {
      const got = await json(
        'GET',
        '/signalk/v1/api/vessels/self/electrical/switches/bilgePump/state',
        admin,
      );
      switched = got.body?.value === true;
      if (!switched) await sleep(250);
    }
    check('the server has the new switch value', switched);
    await sleep(1500);
    await fw.screenshot('08-switch-on', shots);

    // 8. Wind roses as tiles next to other tiles: a 2x2 rose (about 250 px: compact, two slots),
    //    a 1x1 rose (about 120 px: pointers only) and a 1x1 autopilot (status only), live.
    publish({
      'steering.autopilot.state': 'standby',
      'steering.autopilot.target': 3.0, // 172 deg
      'navigation.headingMagnetic': 3.05, // 175 deg
    });
    await goTo(3, 'Helm');
    await fw.screenshot('09-multi-helm', shots);

    // 8b. A chart filling its page (ADR-0012, a tile since ADR-0030): tiles of the charts
    //     stand-in through the plugin, the vessel in the middle, the anchor and its alarm radius.
    const charts = fixture('valid/chart-page.json');
    await json('PUT', `/plugins/esphelm/api/layouts/${String(charts.id)}`, admin, charts);
    await json('PUT', `/plugins/esphelm/api/devices/${DEVICE_ID}`, admin, { layoutId: charts.id });
    check(
      'firmware renders the chart layout',
      await fw.waitLog(/Showing fetched layout "chart" \(3 pages/),
    );
    publish({
      'navigation.position': { latitude: 60.15, longitude: 24.95 },
      'navigation.headingTrue': 0.8,
      'navigation.anchor.position': { latitude: 60.1506, longitude: 24.9488 },
      'navigation.anchor.maxRadius': 60,
      'notifications.navigation.anchor': { state: 'normal', message: 'Anchor watch' },
    });
    await sleep(6000); // 25 tiles, one at a time
    await fw.screenshot('16-chart', shots);
    // About 350 m north: the vessel moves into the next tile row and the grid recentres.
    publish({ 'navigation.position': { latitude: 60.1532, longitude: 24.95 } });
    await sleep(4000);
    await fw.screenshot('17-chart-moved', shots);
    writeFileSync(join(fw.workDir, 'esphelm_tap_request'), 'map zoom_in');
    check('chart zooms in through its + button', await fw.waitLog(/Chart map: zoom 16/));
    await sleep(6000);
    await fw.screenshot('18-chart-zoomed', shots);
    // ADR-0059: a drag pans the chart. The vessel off screen is an arrow at the edge, the centre
    // button shows, and the new view's tiles come once the finger is lifted.
    const tapChart = (part: string) =>
      writeFileSync(join(fw.workDir, 'esphelm_tap_request'), `map ${part}`);
    tapChart('pan:-300,120');
    check('the chart pans with a drag', await fw.waitLog(/Chart map: panned to 60\.\d+ 24\.\d+/));
    await sleep(6000);
    await fw.screenshot('18a-chart-panned', shots);
    const centred = /Chart map: centred on the vessel/;
    tapChart('centre');
    check('the centre button returns the chart to the vessel', await fw.waitLog(centred));
    await sleep(1500);
    await fw.screenshot('18b-chart-centred', shots);
    // Pinch to zoom (ADR-0059): held at 1.6x the map is drawn larger about the vessel; lifted it
    // takes the nearest zoom level, and a chart following the vessel keeps following it.
    tapChart('pinch:1.6:hold');
    await sleep(1500);
    await fw.screenshot('18c-chart-pinching', shots);
    tapChart('pinch:end');
    check('a pinch out zooms in a level', await fw.waitLog(/Chart map: zoom 17/));
    tapChart('pinch:0.4');
    check('a pinch in zooms out a level', await fw.waitLog(/Chart map: zoom 16/, 15000, 2));
    check(
      'a pinch keeps a chart following the vessel',
      fw.count(/Chart map: panned to/) === 1 && fw.count(centred) === 1,
    );
    // ADR-0060: the compass button turns the chart heading up, then course up, then north up
    // again. Heading up waits for a fresh heading, north up meanwhile.
    tapChart('orientation');
    check('the compass button picks heading up', await fw.waitLog(/Chart map: heading up/));
    check('heading up waits for a fresh heading', !(await fw.waitLog(/Chart map: turned/, 2000)));
    publish({
      'navigation.headingTrue': 1.05, // 60 deg
      'navigation.courseOverGroundTrue': 1.75, // 100 deg
      'navigation.speedOverGround': 2.6,
    });
    check('a fresh heading turns the map', await fw.waitLog(/Chart map: turned/));
    await sleep(6000); // the tiles of the circle around the view
    await fw.screenshot('18d-chart-heading-up', shots);
    tapChart('pan:0,100');
    check(
      'a turned chart pans with a drag',
      await fw.waitLog(/Chart map: panned to 60\.\d+ 24\.\d+/, 5000, 2),
    );
    tapChart('centre');
    check('and returns to the vessel', await fw.waitLog(centred, 5000, 2));
    publish({
      'navigation.headingTrue': 1.05,
      'navigation.courseOverGroundTrue': 1.75,
      'navigation.speedOverGround': 2.6,
    });
    tapChart('orientation');
    check('the compass button picks course up', await fw.waitLog(/Chart map: course up/));
    await sleep(3000);
    await fw.screenshot('18e-chart-course-up', shots);
    tapChart('orientation');
    check('and north up again', await fw.waitLog(/Chart map: north up/));
    check('the map is shown north up', await fw.waitLog(/Chart map: shown north up/));
    publish({ 'navigation.headingTrue': 0.8 });
    tapChart('pan:0,200');
    await fw.waitLog(/Chart map: panned to/, 5000, 3);
    check(
      'a panned chart returns to the vessel by itself',
      !(await fw.waitLog(centred, 15000, 3)) && (await fw.waitLog(centred, 15000, 3)),
    );
    // An anchor alarm that starts while panned shows the vessel at once.
    tapChart('pan:200,0');
    await fw.waitLog(/Chart map: panned to/, 5000, 4);
    publish({
      'navigation.position': { latitude: 60.1508, longitude: 24.9497 },
      'notifications.navigation.anchor': { state: 'alarm', message: 'Anchor dragging' },
    });
    check(
      'an anchor alarm centres a panned chart on the vessel',
      await fw.waitLog(centred, 3000, 4),
    );
    await sleep(4000);
    await fw.screenshot('19-chart-anchor-alarm', shots);
    // A chart the server doesn't have: placeholder tiles, the overlay still works.
    writeFileSync(join(fw.workDir, 'esphelm_page_request'), '1');
    check('chart page with an unknown chart shows', await fw.waitLog(/Page 2\/3 "Anchor"/));
    await sleep(2500);
    await fw.screenshot('20-chart-unknown', shots);
    check(
      'the plugin answered the unknown chart with 404 (no tiles drawn, no crash)',
      fw.count(/tile .* failed/) === 0,
    );
    // The grid of missing map tiles moves with a drag (ADR-0059).
    writeFileSync(join(fw.workDir, 'esphelm_tap_request'), 'anchor-map pan:100,60');
    check('the unknown chart pans', await fw.waitLog(/Chart anchor-map: panned to/));
    await sleep(1500);
    await fw.screenshot('20a-chart-grid', shots);
    // The anchor alarm also raised the alarm banner (ADR-0014); clear it for the next steps.
    publish({ 'notifications.navigation.anchor': { state: 'normal', message: 'Anchor watch' } });
    check(
      'the anchor alarm clears the banner',
      await fw.waitLog(/notifications\.navigation\.anchor cleared/),
    );

    // 8b2. Chart tiles (ADR-0030): a 2x2 chart beside a rose and a 1x1 chart of the same chart
    //      and zoom. They share their map tiles: each is fetched once, and the small chart, which
    //      shows the middle of the big one, costs nothing. Zooming the big one fetches only its
    //      new zoom; leaving the page and coming back fetches nothing.
    const chartTiles = fixture('valid/chart-tiles.json');
    await json('PUT', `/plugins/esphelm/api/layouts/${String(chartTiles.id)}`, admin, chartTiles);
    await json('PUT', `/plugins/esphelm/api/devices/${DEVICE_ID}`, admin, {
      layoutId: chartTiles.id,
    });
    check(
      'chart tiles: the layout renders',
      await fw.waitLog(/Showing fetched layout "chart-tiles" \(2 pages/),
    );
    const loaded = (zoom: number) =>
      [
        ...fw.log().matchAll(new RegExp(`Chart tile test-chart/${zoom}/(\\d+/\\d+) loaded`, 'g')),
      ].map((m) => m[1]);
    const before15 = loaded(15).length;
    const before16 = loaded(16).length;
    // Away from where 8b fetched: the store keeps map tiles across layouts that have charts.
    publish({
      'navigation.position': { latitude: 60.2, longitude: 25.05 },
      'navigation.headingTrue': 0.8,
      'environment.wind.angleApparent': -0.6,
      'environment.wind.directionTrue': 0.4,
    });
    await sleep(5000);
    await fw.screenshot('74-chart-tiles', shots);
    const shared = loaded(15).slice(before15);
    check(
      'chart tiles: two charts of one chart and zoom fetch each map tile once',
      shared.length > 0 && shared.length <= 9 && new Set(shared).size === shared.length,
      shared.join(' '),
    );
    writeFileSync(join(fw.workDir, 'esphelm_tap_request'), 'big zoom_in');
    check('chart tiles: the big chart zooms in', await fw.waitLog(/Chart big: zoom 16/));
    await sleep(5000);
    await fw.screenshot('75-chart-tiles-zoomed', shots);
    check(
      'chart tiles: zooming one chart fetches its new zoom, the other keeps its tiles',
      loaded(16).length > before16 && loaded(15).length === before15 + shared.length,
      `z15 ${loaded(15).length - before15}, z16 ${loaded(16).length - before16}`,
    );
    const beforeTrip = loaded(15).length + loaded(16).length;
    writeFileSync(join(fw.workDir, 'esphelm_page_request'), '1');
    await fw.waitLog(/Page 2\/2 "Depth"/);
    writeFileSync(join(fw.workDir, 'esphelm_page_request'), '0');
    await fw.waitLog(/Page 1\/2 "Helm"/, 15000, 2);
    await sleep(2000);
    check(
      'chart tiles: back on the page, the charts draw from the store without fetching',
      loaded(15).length + loaded(16).length === beforeTrip,
      String(loaded(15).length + loaded(16).length - beforeTrip),
    );

    // 8b3. The active route on a chart (ADR-0037): the route's points come from the plugin
    //      (the stand-in's route through the resources API), the course from deltas. The whole
    //      route with the sailed legs faint and the next waypoint as a ring, then a close-up where
    //      the waypoint is off the chart: an arrow at the edge with the distance to go.
    const routeLayout = fixture('valid/chart-route.json');
    await json('PUT', `/plugins/esphelm/api/layouts/${String(routeLayout.id)}`, admin, routeLayout);
    await json('PUT', `/plugins/esphelm/api/devices/${DEVICE_ID}`, admin, {
      layoutId: routeLayout.id,
    });
    check(
      'chart route: the layout renders',
      await fw.waitLog(/Showing fetched layout "chart-route" \(3 pages/),
    );
    publish({
      'navigation.position': { latitude: 60.1505, longitude: 24.9505 },
      'navigation.headingTrue': 0.9,
      'navigation.course.activeRoute': {
        href: '/resources/routes/e2e-route',
        name: 'E2E route',
        pointIndex: 2,
        pointTotal: 5,
        reverse: false,
      },
      'navigation.course.previousPoint': {
        position: { latitude: 60.149, longitude: 24.948 },
        type: 'RoutePoint',
      },
      'navigation.course.nextPoint': {
        position: { latitude: 60.153, longitude: 24.955 },
        type: 'RoutePoint',
      },
      'navigation.course.calcValues.distance': 370,
    });
    check(
      'chart route: the display fetches the route',
      await fw.waitLog(/Route e2e-route: 5 points/),
    );
    await sleep(5000);
    await fw.screenshot('88-chart-route', shots);
    writeFileSync(join(fw.workDir, 'esphelm_page_request'), '1');
    await fw.waitLog(/Page 2\/3 "Close"/);
    await sleep(5000);
    await fw.screenshot('89-chart-route-arrow', shots);
    // Night: red, like the rest of the page.
    await json('PUT', `/plugins/esphelm/api/layouts/${String(routeLayout.id)}`, admin, {
      ...routeLayout,
      theme: 'night',
    });
    check(
      'chart route: the night layout renders',
      await fw.waitLog(/Showing fetched layout "chart-route" \(3 pages/, 15000, 2),
    );
    // Fresh position and course again: the time since the last ones made them stale.
    publish({
      'navigation.position': { latitude: 60.1505, longitude: 24.9505 },
      'navigation.course.nextPoint': {
        position: { latitude: 60.153, longitude: 24.955 },
        type: 'RoutePoint',
      },
    });
    await sleep(3000);
    await fw.screenshot('90-chart-route-night', shots);
    // The course ends: route and waypoint go.
    const routeFetches = fw.count(/Route e2e-route: 5 points/);
    publish({ 'navigation.course.activeRoute': null, 'navigation.course.nextPoint': null });
    await sleep(1500);
    check(
      'chart route: a cleared course draws nothing and fetches nothing',
      fw.count(/Route e2e-route: 5 points/) === routeFetches && fw.count(/Route .* refused/) === 0,
    );
    publish({
      'navigation.course.previousPoint': null,
      'navigation.course.calcValues.distance': null,
    });

    await json('PUT', `/plugins/esphelm/api/devices/${DEVICE_ID}`, admin, { layoutId: multi.id });
    check(
      'back to the multi-page layout',
      await fw.waitLog(/Showing fetched layout "multi-480" \(5 pages/, 15000, 2),
    );

    // 8c. Boot guard (ADR-0013): a fetched layout that crashes the display while it is built
    //     (ESPHELM_TEST_CRASH_ON aborts at that tile) is skipped after the crash, refused when
    //     fetched again, and reported in the hello.
    await fw.stop();
    const crashEnv = { ESPHELM_TEST_CRASH_ON: 'crash-me' };
    fw.start(crashEnv);
    check(
      'boot guard: restarted on the cached layout',
      await fw.waitLog(/Showing cached layout "multi-480"/),
    );
    await fw.waitLog(/Sending hello/, 15000);
    const crashing = fixture('valid/grid-2x2-values-480.json');
    crashing.id = 'crashing';
    const victim = crashing.pages[0]?.tiles[0];
    if (victim) victim.id = 'crash-me';
    await json('PUT', '/plugins/esphelm/api/layouts/crashing', admin, crashing);
    await json('PUT', `/plugins/esphelm/api/devices/${DEVICE_ID}`, admin, { layoutId: 'crashing' });
    check(
      'boot guard: the new layout crashes the display while it is built',
      (await fw.waitExit(20000)) && fw.count(/crashing at tile crash-me/) === 1,
    );
    fw.start(crashEnv);
    check(
      'boot guard: after the crash the fetched layout is skipped, the cached one shown',
      (await fw.waitLog(/crashed the display \(1 attempt\); skipping it/)) &&
        (await fw.waitLog(/Showing cached layout "multi-480"/)),
    );
    check(
      'boot guard: the layout is refused when fetched again (no second crash)',
      (await fw.waitLog(/fetched layout .* skipped: it crashed the display before/, 20000)) &&
        fw.count(/crashing at tile/) === 0,
    );
    const devices = (await json('GET', '/plugins/esphelm/api/devices', admin)).body as unknown as {
      id: string;
      hello: { recovery?: { skippedLayoutEtag: string } };
    }[];
    check(
      'boot guard: the hello reports the skipped layout',
      !!devices.find((d) => d.id === DEVICE_ID)?.hello.recovery?.skippedLayoutEtag,
      JSON.stringify(devices.find((d) => d.id === DEVICE_ID)?.hello.recovery),
    );
    await json('PUT', `/plugins/esphelm/api/devices/${DEVICE_ID}`, admin, { layoutId: multi.id });
    await fw.stop();
    fw.start();
    check(
      'boot guard: back to the multi-page layout',
      await fw.waitLog(/Showing cached layout "multi-480" \(5 pages/),
    );
    await sleep(1500);

    // 9. The autopilot (ADR-0011), against the autopilot stand-in in the harness.
    const pilot = (part: string) =>
      writeFileSync(join(fw.workDir, 'esphelm_tap_request'), `pilot-ap ${part}`);
    const stateNow = async () =>
      (await json('GET', '/signalk/v1/api/vessels/self/steering/autopilot/state', admin)).body
        ?.value;
    const targetNow = async () =>
      Number(
        (await json('GET', '/signalk/v1/api/vessels/self/steering/autopilot/target', admin)).body
          ?.value,
      );
    const waitState = async (want: string) => {
      for (let i = 0; i < 20; i++) {
        if ((await stateNow()) === want) return true;
        await sleep(250);
      }
      return false;
    };
    const puts = () => fw.count(/Autopilot pilot-ap: PUT /);
    await goTo(4, 'Pilot');
    await fw.screenshot('10-pilot-standby', shots);

    pilot('+10');
    check(
      'autopilot: course buttons do nothing in standby',
      (await fw.waitLog(/pilot-ap: \+10 ignored \(not engaged\)/)) && puts() === 0,
    );
    pilot('auto');
    check('autopilot: first tap on AUTO only arms it', await fw.waitLog(/pilot-ap: armed auto/));
    await sleep(600);
    check(
      'autopilot: no PUT before the confirming tap',
      puts() === 0 && (await stateNow()) === 'standby',
    );
    await fw.screenshot('11-pilot-armed', shots);
    pilot('auto');
    check(
      'autopilot: second tap engages AUTO',
      (await fw.waitLog(/pilot-ap: PUT steering\.autopilot\.state = auto/)) &&
        (await waitState('auto')),
    );
    await sleep(1200);
    await fw.screenshot('12-pilot-auto', shots);

    const before = await targetNow();
    pilot('+10');
    await fw.waitLog(/pilot-ap: PUT steering\.autopilot\.actions\.adjustHeading = \+10/);
    let after = before;
    for (let i = 0; i < 20 && Math.abs(after - before) < 0.1; i++) {
      await sleep(250);
      after = await targetNow();
    }
    check(
      'autopilot: +10 moves the target by 10 degrees',
      Math.abs(((after - before) * 180) / Math.PI - 10) < 0.01,
      `${before} -> ${after}`,
    );
    await sleep(1200);
    await fw.screenshot('13-pilot-adjusted', shots);

    pilot('wind');
    await fw.waitLog(/pilot-ap: armed wind/);
    check(
      'autopilot: an armed mode expires after 3 s without sending',
      (await fw.waitLog(/pilot-ap: arm expired \(wind\)/, 5000)) &&
        fw.count(/pilot-ap: PUT steering\.autopilot\.state = wind/) === 0,
    );
    pilot('standby');
    check(
      'autopilot: STANDBY is one tap',
      (await fw.waitLog(/pilot-ap: PUT steering\.autopilot\.state = standby/)) &&
        (await waitState('standby')),
    );

    // 9b. Alarms (ADR-0014): notifications from any source show in a banner above the page,
    //     worst first; ACK silences them through the plugin and they shrink to a strip; an
    //     escalation shows the full banner again.
    const DEPTH = 'notifications.environment.depth.belowTransducer';
    const BATTERY = 'notifications.electrical.batteries.house.voltage';
    const banner = (part = '') =>
      writeFileSync(join(fw.workDir, 'esphelm_tap_request'), `@alarm ${part}`.trim());
    const notify = (path: string, state: string, message: string, method = ['visual', 'sound']) =>
      publish({ [path]: { state, method, message } });
    await goTo(0, 'Mixed');
    notify(BATTERY, 'warn', 'House battery low', ['visual']);
    notify(DEPTH, 'alarm', 'Shallow water: 2.1 m');
    check(
      'alarms: both notifications reach the display',
      (await fw.waitLog(/ALARM notifications\.environment\.depth\.belowTransducer/)) &&
        (await fw.waitLog(/WARN notifications\.electrical\.batteries\.house\.voltage/)),
    );
    await sleep(1000);
    await fw.screenshot('21-alarm-banner', shots);
    banner(); // show the next one (the battery warning)
    await sleep(800);
    await fw.screenshot('22-alarm-next', shots);
    banner(); // back to the depth alarm
    await sleep(500);
    banner('ack');
    check(
      'alarms: ACK goes to the plugin',
      await fw.waitLog(/Acknowledging notifications\.environment\.depth\.belowTransducer/),
    );
    const methodOf = async (path: string) =>
      (
        (await json('GET', `/signalk/v1/api/vessels/self/${path.replace(/\./g, '/')}`, admin))
          .body as { value?: { method?: string[] } } | undefined
      )?.value?.method;
    let silenced = false;
    for (let i = 0; i < 20 && !silenced; i++) {
      silenced = JSON.stringify(await methodOf(DEPTH)) === '["visual"]';
      if (!silenced) await sleep(250);
    }
    check('alarms: the plugin silenced the depth alarm', silenced);
    banner('ack'); // the battery warning is shown now
    check(
      'alarms: the second alarm is acknowledged too',
      await fw.waitLog(/Acknowledging notifications\.electrical\.batteries\.house\.voltage/),
    );
    const live = () =>
      publish({
        'navigation.speedOverGround': 3.2,
        'electrical.batteries.house.capacity.stateOfCharge': 0.82,
        'electrical.batteries.house.voltage': 12.6,
      });
    live();
    await sleep(1200);
    await fw.screenshot('23-alarm-acknowledged', shots);
    notify(DEPTH, 'emergency', 'Aground?');
    check(
      'alarms: an escalation shows the full banner again',
      await fw.waitLog(/EMERGENCY notifications\.environment\.depth\.belowTransducer/),
    );
    live();
    await sleep(1000);
    await fw.screenshot('24-alarm-escalated', shots);
    notify(DEPTH, 'normal', '', []);
    notify(BATTERY, 'normal', '', []);
    check(
      'alarms: back to normal, the banner goes away',
      (await fw.waitLog(/belowTransducer cleared/)) && (await fw.waitLog(/house\.voltage cleared/)),
    );

    // 9b2. Alarms panel (ADR-0038): a tile listing every active notification worst first, each
    //      with its ACK, beside a narrow one that lists only the electrical branch and drops
    //      acknowledged alarms. The banner stays above the page.
    const ALTERNATOR = 'notifications.electrical.alternator';
    const alarmsLayout = fixture('valid/alarms.json');
    await json(
      'PUT',
      `/plugins/esphelm/api/layouts/${String(alarmsLayout.id)}`,
      admin,
      alarmsLayout,
    );
    await json('PUT', `/plugins/esphelm/api/devices/${DEVICE_ID}`, admin, {
      layoutId: alarmsLayout.id,
    });
    check(
      'alarms panel: the layout renders',
      await fw.waitLog(/Showing fetched layout "alarms" \(1 pages/),
    );
    notify(BATTERY, 'warn', 'House battery low', ['visual']);
    notify(DEPTH, 'alarm', 'Shallow water: 2.1 m');
    notify(ALTERNATOR, 'alert', 'Alternator not charging', ['visual']);
    publish({ 'environment.depth.belowTransducer': 2.1 });
    check(
      'alarms panel: the three alarms reach the display',
      (await fw.waitLog(/ALERT notifications\.electrical\.alternator/)) &&
        (await fw.waitLog(/ALARM notifications\.environment\.depth\.belowTransducer/, 15000, 2)),
    );
    await sleep(1500);
    await fw.screenshot('91-alarms-panel', shots);
    writeFileSync(join(fw.workDir, 'esphelm_tap_request'), 'all ack:0');
    check(
      "alarms panel: a row's ACK acknowledges that alarm (the worst, first row)",
      await fw.waitLog(
        /Acknowledging notifications\.environment\.depth\.belowTransducer/,
        15000,
        2,
      ),
    );
    let panelSilenced = false;
    for (let i = 0; i < 20 && !panelSilenced; i++) {
      panelSilenced = JSON.stringify(await methodOf(DEPTH)) === '["visual"]';
      if (!panelSilenced) await sleep(250);
    }
    check('alarms panel: the plugin silenced it', panelSilenced);
    await sleep(1500);
    await fw.screenshot('92-alarms-acked', shots);
    await json('PUT', `/plugins/esphelm/api/layouts/${String(alarmsLayout.id)}`, admin, {
      ...alarmsLayout,
      theme: 'night',
    });
    check(
      'alarms panel: the night layout renders',
      await fw.waitLog(/Showing fetched layout "alarms" \(1 pages/, 15000, 2),
    );
    publish({ 'environment.depth.belowTransducer': 2.1 });
    await sleep(1500);
    await fw.screenshot('93-alarms-night', shots);
    notify(DEPTH, 'normal', '', []);
    notify(BATTERY, 'normal', '', []);
    notify(ALTERNATOR, 'normal', '', []);
    check(
      'alarms panel: all clear',
      (await fw.waitLog(/belowTransducer cleared/, 15000, 2)) &&
        (await fw.waitLog(/alternator cleared/)),
    );
    publish({ 'environment.depth.belowTransducer': 4.6 });
    await sleep(1500);
    await fw.screenshot('94-alarms-none', shots);

    // 9b3. Battery tiles (ADR-0046): the house battery discharging with every row, a start battery
    //      in its alarm zone (1x1), an inverted BMS charging; then the house charging in bulk in
    //      its warn zone, its state of charge going stale, and the night theme.
    const battery = batteryLayout('battery');
    await json('PUT', '/plugins/esphelm/api/layouts/battery', admin, battery);
    await json('PUT', `/plugins/esphelm/api/devices/${DEVICE_ID}`, admin, { layoutId: 'battery' });
    check(
      'battery: the layout renders',
      await fw.waitLog(/Showing fetched layout "battery" \(1 pages/),
    );
    await sleep(1500); // subscribed
    publish(BATTERY_VALUES);
    await sleep(1500);
    await fw.screenshot('95-battery', shots);
    publish(BATTERY_CHARGING);
    await sleep(1500);
    await fw.screenshot('96-battery-charging', shots);
    const withoutSoc = Object.fromEntries(
      Object.entries(BATTERY_CHARGING).filter(
        ([path]) => path !== 'electrical.batteries.house.capacity.stateOfCharge',
      ),
    );
    publish(withoutSoc);
    await sleep(2000);
    publish(withoutSoc); // the rest stays fresh while the house's charge goes stale (3 s)
    await sleep(2000);
    await fw.screenshot('97-battery-stale', shots);
    await json('PUT', '/plugins/esphelm/api/layouts/battery', admin, {
      ...battery,
      theme: 'night',
    });
    check(
      'battery: the night layout renders',
      await fw.waitLog(/Showing fetched layout "battery" \(1 pages/, 15000, 2),
    );
    await sleep(1500);
    publish(BATTERY_VALUES);
    await sleep(1500);
    await fw.screenshot('98-battery-night', shots);

    // 9b3a. Tank tiles (ADR-0067): every tank at a normal level in its fluid's colour, the level's
    //       text changing colour at the fill; then fresh water low and black water nearly full in
    //       their alarm zones, ballast's volume from its capacity; fresh water going stale; night.
    const tanks = tankLayout('tanks');
    await json('PUT', '/plugins/esphelm/api/layouts/tanks', admin, tanks);
    await json('PUT', `/plugins/esphelm/api/devices/${DEVICE_ID}`, admin, { layoutId: 'tanks' });
    check(
      'tanks: the layout renders',
      await fw.waitLog(/Showing fetched layout "tanks" \(1 pages/),
    );
    await sleep(1500); // subscribed
    publish(TANK_VALUES);
    await sleep(1500);
    await fw.screenshot('98c-tanks', shots);
    publish(TANK_ALARMS);
    await sleep(1500);
    await fw.screenshot('98d-tanks-alarm', shots);
    const withoutFresh = Object.fromEntries(
      Object.entries(TANK_ALARMS).filter(([path]) => !path.startsWith('tanks.freshWater.')),
    );
    publish(withoutFresh);
    await sleep(2000);
    publish(withoutFresh); // the rest stays fresh while fresh water's level goes stale (3 s)
    await sleep(2000);
    await fw.screenshot('98e-tanks-stale', shots);
    await json('PUT', '/plugins/esphelm/api/layouts/tanks', admin, { ...tanks, theme: 'night' });
    check(
      'tanks: the night layout renders',
      await fw.waitLog(/Showing fetched layout "tanks" \(1 pages/, 15000, 2),
    );
    await sleep(1500);
    publish(TANK_VALUES);
    await sleep(1500);
    await fw.screenshot('98f-tanks-night', shots);

    // 9b3b. Performance and tack tiles (ADR-0062): first a boat without a polar plugin or a
    //       waypoint (STW, TWA and a VMG from them; "No waypoint"); then upwind below target with
    //       the layline 9 min on; on the layline ("Tack now", on target); downwind on port gybe.
    const sailing = { ...fixture('valid/sailing.json'), id: 'sailing' };
    await json('PUT', '/plugins/esphelm/api/layouts/sailing', admin, sailing);
    await json('PUT', `/plugins/esphelm/api/devices/${DEVICE_ID}`, admin, { layoutId: 'sailing' });
    check(
      'sailing: the layout renders',
      await fw.waitLog(/Showing fetched layout "sailing" \(1 pages/),
    );
    await sleep(1500); // subscribed
    publish({
      'navigation.headingTrue': rad(315),
      'environment.wind.directionTrue': 0,
      'environment.wind.angleTrueWater': rad(44),
      'navigation.speedThroughWater': 3.29,
    });
    await sleep(1500);
    await fw.screenshot('99a-sailing-no-polar', shots);
    publish(SAILING_UPWIND);
    await sleep(1500);
    await fw.screenshot('99b-sailing-upwind', shots);
    publish({
      ...SAILING_UPWIND,
      'environment.wind.angleTrueWater': rad(41),
      'performance.polarSpeedRatio': 1.01,
      'navigation.course.calcValues.bearingTrue': rad(41), // 61 m from the layline: 19 s
    });
    await sleep(1500);
    await fw.screenshot('99c-sailing-tack-now', shots);
    publish({
      ...SAILING_UPWIND,
      'navigation.headingTrue': rad(160), // port gybe, TWA -160
      'environment.wind.angleTrueWater': rad(-160),
      'performance.targetAngle': rad(150),
      'performance.polarSpeedRatio': 0.8, // alarm
      'navigation.course.calcValues.bearingTrue': rad(175),
      'navigation.course.calcValues.distance': 5000,
    });
    await sleep(1500);
    await fw.screenshot('99d-sailing-downwind', shots);

    // 9b3c. Race start timer (ADR-0063) on signalk-racer (a stand-in in the harness that doesn't
    //       tick: the test publishes the countdown and the line's numbers as signalk-racer would).
    //       The display's clock is frozen (ESPHELM_TEST_RACE) and moved on by "@race advance:<ms>"
    //       so every run draws the same seconds. Idle with no line; both ends pinged (signalk-racer
    //       takes the bow position); Start, Sync, +1 and -1 as PUTs; the last minute (amber, burn,
    //       the pin favoured); over the line in the last 10 s (red, OCS) after a page change and
    //       back; the gun; a restart after the gun counts the race from the start time and clock.
    const raceLayout = {
      ...fixture('valid/race-timer.json'),
      pages: [
        fixture('valid/race-timer.json').pages[0],
        {
          kind: 'grid',
          id: 'other',
          title: 'Other',
          grid: { cols: 1, rows: 1 },
          tiles: [
            {
              type: 'value',
              id: 'sog',
              x: 0,
              y: 0,
              w: 1,
              h: 1,
              path: 'navigation.speedOverGround',
            },
          ],
        },
      ],
    };
    const tapRace = async (tile: string, part: string) => {
      writeFileSync(join(fw.workDir, 'esphelm_tap_request'), `${tile} ${part}`);
      await sleep(600);
    };
    const racer = sk.racerSim;
    // What signalk-racer would publish, through the stand-in (one source per path, as the real one).
    const racerSet = async (values: Record<string, number | string | null>) => {
      const got = await json(
        'PUT',
        '/signalk/v1/api/vessels/self/navigation/racing/esphelmTestSet',
        admin,
        { value: values },
      );
      if (got.status !== 200) throw new Error(`racer stand-in: ${got.status}`);
      await sleep(300);
    };
    const racerSaw = (command: string) => racer.commands().some((line) => line === command);
    await fw.stop();
    fw.start({ ESPHELM_TEST_RACE: 'frozen' });
    await fw.waitLog(/Sending hello/, 15000);
    await json('PUT', '/plugins/esphelm/api/layouts/race-timer', admin, raceLayout);
    await json('PUT', `/plugins/esphelm/api/devices/${DEVICE_ID}`, admin, {
      layoutId: 'race-timer',
    });
    check(
      'race: the layout renders',
      await fw.waitLog(/Showing fetched layout "race-timer" \(2 pages/),
    );
    await sleep(1500); // subscribed
    await fw.screenshot('99e-race-idle', shots);
    await tapRace('r', 'boat');
    await tapRace('r', 'pin');
    await sleep(600);
    check(
      'race: the boat and pin ends are pinged through signalk-racer',
      racerSaw('navigation.racing.setStartLine {"end":"stb","position":"bow"}') &&
        racerSaw('navigation.racing.setStartLine {"end":"port","position":"bow"}'),
    );
    await tapRace('r', 'sync'); // Start: 5:00
    check(
      'race: Start while idle starts signalk-racer',
      racerSaw('navigation.racing.setStartTime {"command":"start"}'),
    );
    await tapRace('@race', 'advance:236000'); // 1:04
    await racerSet({ timeToStart: 64 });
    await sleep(600);
    await tapRace('r', 'sync'); // to the nearest minute: 1:00
    await tapRace('r', 'plus'); // 2:00
    await tapRace('r', 'minus'); // 1:00
    check(
      'race: Sync, +1 and -1 are sent to signalk-racer',
      racerSaw('navigation.racing.setStartTime {"command":"sync"}') &&
        racerSaw('navigation.racing.setStartTime {"command":"adjust","delta":60}') &&
        racerSaw('navigation.racing.setStartTime {"command":"adjust","delta":-60}'),
    );
    await tapRace('@race', 'advance:4000'); // 0:56
    await racerSet({
      timeToStart: 56,
      distanceStartline: 48,
      timeToLine: 19,
      timeToBurn: 37,
      stbLineBias: -12,
    });
    await sleep(1200);
    await fw.screenshot('99f-race-last-minute', shots);
    writeFileSync(join(fw.workDir, 'esphelm_page_request'), '1');
    await sleep(800);
    await tapRace('@race', 'advance:48000'); // 0:08, on the other page
    await racerSet({
      timeToStart: 8,
      distanceStartline: -4,
      timeToLine: null,
      timeToBurn: null,
    });
    writeFileSync(join(fw.workDir, 'esphelm_page_request'), '0');
    await sleep(1500);
    await fw.screenshot('99g-race-ocs', shots);
    await tapRace('@race', 'advance:9000'); // the gun, then 0:01
    await racerSet({
      timeToStart: 0,
      distanceStartline: 120,
    });
    await sleep(800);
    await fw.screenshot('99h-race-racing', shots);
    // Late to the race: started at 12:05:00, the display's clock 12:07:30, timeToStart already 0.
    await racerSet({ startTime: '2030-01-07T12:05:00.000Z' });
    await fw.stop();
    fw.start({ ESPHELM_TEST_RACE: 'frozen', ESPHELM_TEST_CLOCK: 'frozen@2030-01-07T12:07:30Z' });
    check('race: the cached layout shows', await fw.waitLog(/race-timer/, 15000));
    await fw.waitLog(/Sending hello/, 15000);
    await sleep(2500);
    await fw.screenshot('99i-race-restarted', shots);
    await fw.stop();
    fw.start();
    await fw.waitLog(/Sending hello/, 15000);
    await sleep(1000);
    // 9b3d. Switch buttons (ADR-0065): a panel of switches as whole-tile buttons with long
    //       labels, one named from its path and one with no value yet (a hollow LED), beside a
    //       toggle; a tap turns the boiler on (green, the tile tinted); a tap the server never
    //       confirms ends red with "!"; the night theme.
    const switchButtons = fixture('valid/switch-buttons.json');
    publish({
      'electrical.switches.inverter.state': true,
      'electrical.switches.shoreLimit.state': false,
      'electrical.switches.boiler.state': false,
      'electrical.switches.starterCharger.state': true,
      'electrical.switches.AIS.state': true,
      'electrical.switches.anchorLight.state': false,
      'electrical.switches.deckWash.state': false,
    });
    await json('PUT', '/plugins/esphelm/api/layouts/switch-buttons', admin, switchButtons);
    await json('PUT', `/plugins/esphelm/api/devices/${DEVICE_ID}`, admin, {
      layoutId: 'switch-buttons',
    });
    check(
      'switch buttons: the layout renders',
      await fw.waitLog(/Showing fetched layout "switch-buttons" \(1 pages/),
    );
    await sleep(1500); // subscribed
    await fw.screenshot('99s-switch-buttons', shots);
    writeFileSync(join(fw.workDir, 'esphelm_tap_request'), 's2');
    check(
      'switch buttons: a tap sends a PUT',
      await fw.waitLog(/Put request: .*electrical\.switches\.boiler\.state.*true/),
    );
    writeFileSync(join(fw.workDir, 'esphelm_tap_request'), 's1');
    check(
      'switch buttons: an unconfirmed tap is flagged',
      await fw.waitLog(/No confirmation for PUT electrical\.switches\.shoreLimit\.state/, 10000),
    );
    await sleep(800);
    await fw.screenshot('99t-switch-buttons-tapped', shots);
    await json('PUT', '/plugins/esphelm/api/layouts/switch-buttons', admin, {
      ...switchButtons,
      theme: 'night',
    });
    check(
      'switch buttons: the night layout renders',
      await fw.waitLog(/Showing fetched layout "switch-buttons" \(1 pages/, 15000, 2),
    );
    await sleep(1500);
    await fw.screenshot('99u-switch-buttons-night', shots);
    // 1x1 buttons in a 4x4 grid: less padding, the smallest font, every label centred, a word too
    // wide for the tile cut with "..." rather than broken.
    const smallButtons = {
      ...switchButtons,
      pages: [
        {
          ...switchButtons.pages[0],
          grid: { cols: 4, rows: 4 },
          tiles: (switchButtons.pages[0]?.tiles ?? [])
            .filter((t) => t.style === 'button')
            .map((t, i) => ({ ...t, x: i % 4, y: Math.floor(i / 4), w: 1, h: 1 })),
        },
      ],
    };
    await json('PUT', '/plugins/esphelm/api/layouts/switch-buttons', admin, smallButtons);
    check(
      'switch buttons: the 4x4 layout renders',
      await fw.waitLog(/Showing fetched layout "switch-buttons" \(1 pages/, 15000, 3),
    );
    await sleep(1500);
    await fw.screenshot('99v-switch-buttons-small', shots);

    // 9b4. Weather tiles (ADR-0054): the next hour from a forecast plugin's paths (an OpenWeather
    //      icon id) with every row, then a page of a WMO code, a group text and the boat's own
    //      sensors; the temperature gone stale; a small tile; the night theme with rain at night.
    const weather = fixture('valid/weather.json');
    const putWeather = async (layout: unknown, n: number) => {
      await json('PUT', '/plugins/esphelm/api/layouts/weather', admin, layout);
      return fw.waitLog(/Showing fetched layout "weather" \(\d pages/, 15000, n);
    };
    await json('PUT', '/plugins/esphelm/api/layouts/weather', admin, weather);
    await json('PUT', `/plugins/esphelm/api/devices/${DEVICE_ID}`, admin, { layoutId: 'weather' });
    check(
      'weather: the layout renders',
      await fw.waitLog(/Showing fetched layout "weather" \(2 pages/),
    );
    await sleep(1500); // subscribed
    const WEATHER_VALUES = {
      'environment.forecast.weather': 'Clouds',
      'environment.forecast.weather.icon': '02d',
      'environment.forecast.weather.code': 2,
      'environment.forecast.description': 'partly cloudy',
      'environment.forecast.temperature': 291.65,
      'environment.forecast.temperature.feelslike': 289.15,
      'environment.forecast.today.temperature.minimum': 285.15,
      'environment.forecast.today.temperature.maximum': 293.15,
      'environment.forecast.wind.speed': 7.2,
      'environment.forecast.wind.direction': 3.93,
      'environment.forecast.wind.gust': 11.3,
      'environment.forecast.precipitation.probability': 0.2,
      'environment.forecast.pressure': 101320,
      'environment.forecast.today.weather.code': 63,
      'environment.forecast.today.description': 'moderate rain',
      'environment.forecast.today.wind.gust': 14.5,
      'environment.outside.temperature': 290.15,
      'environment.outside.pressure': 101250,
      'environment.wind.speedTrue': 6.1,
      'environment.wind.directionTrue': 4.2,
    };
    publish(WEATHER_VALUES);
    await sleep(1500);
    await fw.screenshot('weather-01-day', shots);
    writeFileSync(join(fw.workDir, 'esphelm_page_request'), '1');
    check('weather: page 2', await fw.waitLog(/Page 2\/2 "Outside"/));
    await sleep(1000);
    await fw.screenshot('weather-02-wmo', shots);
    writeFileSync(join(fw.workDir, 'esphelm_page_request'), '0');
    // The temperature stale after 3 s while the rest stays fresh (hourly values: 2 h).
    const quick = structuredClone(weather);
    (quick.pages[0]!.tiles[0] as { temperature: { staleAfter: number } }).temperature.staleAfter =
      3;
    check('weather: the stale layout renders', await putWeather(quick, 2));
    await sleep(1500);
    publish(WEATHER_VALUES);
    await sleep(4500);
    await fw.screenshot('weather-03-stale', shots);
    // A 1x1 tile on a 3x3 grid: the icon and temperature, and the rows that fit.
    const small = structuredClone(weather);
    Object.assign(small.pages[0]!, { grid: { cols: 3, rows: 3 } });
    Object.assign(small.pages[0]!.tiles[0]!, { w: 1, h: 1 });
    check('weather: the small layout renders', await putWeather(small, 3));
    await sleep(1500);
    publish(WEATHER_VALUES);
    await sleep(1500);
    await fw.screenshot('weather-04-small', shots);
    check('weather: the night layout renders', await putWeather({ ...weather, theme: 'night' }, 4));
    await sleep(1500);
    publish({
      ...WEATHER_VALUES,
      'environment.forecast.weather.icon': '10n',
      'environment.forecast.description': 'light rain',
    });
    await sleep(1500);
    await fw.screenshot('weather-05-night-rain', shots);

    // 9b5. Forecast tiles (ADR-0055): the next days from the stand-in weather provider through the
    //      plugin (fixed dates in 2030, and the display has no clock yet: weekdays, no "Today").
    //      Five days in columns, three with rain in °F, seven in rows, two without a third line;
    //      night; a page of seven days with the wind (arrows, gusts) over five with rain; then
    //      a restart that can't reach the provider shows the answer kept in flash.
    // Nine pages with a value tile each (the page list, 9b6); page ids double as titles' fallback.
    const PAGE_TITLES = [
      'Wind',
      'Speeds',
      '',
      'Engine room temperatures and pressures',
      'Batteries',
      'Tanks',
      'Anchor watch',
      'Sail trim',
      'Weather',
    ];
    const PAGE_IDS = [
      'wind',
      'speeds',
      'depth',
      'engine',
      'batteries',
      'tanks',
      'anchor',
      'trim',
      'weather',
    ];
    const pagesLayout = {
      version: 1,
      id: 'pages',
      theme: 'day',
      pages: PAGE_IDS.map((id, i) => ({
        kind: 'grid',
        id,
        ...(PAGE_TITLES[i] ? { title: PAGE_TITLES[i] } : {}),
        grid: { cols: 1, rows: 1 },
        tiles: [
          {
            type: 'value',
            id: `${id}-v`,
            x: 0,
            y: 0,
            w: 1,
            h: 1,
            path: 'navigation.speedOverGround',
          },
        ],
      })),
    };
    const putPages = async (layout: unknown, n: number, pages = 9) => {
      await json('PUT', '/plugins/esphelm/api/layouts/pages', admin, layout);
      await json('PUT', `/plugins/esphelm/api/devices/${DEVICE_ID}`, admin, { layoutId: 'pages' });
      return fw.waitLog(new RegExp(`Showing fetched layout "pages" \\(${pages} pages`), 15000, n);
    };
    const forecastLayout = fixture('valid/forecast.json');
    const putForecast = async (layout: unknown, n: number) => {
      await json('PUT', '/plugins/esphelm/api/layouts/forecast', admin, layout);
      return fw.waitLog(/Showing fetched layout "forecast" \(1 pages/, 15000, n);
    };
    await json('PUT', '/plugins/esphelm/api/layouts/forecast', admin, forecastLayout);
    await json('PUT', `/plugins/esphelm/api/devices/${DEVICE_ID}`, admin, { layoutId: 'forecast' });
    check(
      'forecast: the layout renders',
      await fw.waitLog(/Showing fetched layout "forecast" \(1 pages/),
    );
    check('forecast: seven days from the plugin', await fw.waitLog(/Forecast: 7 days/, 15000));
    await sleep(1500);
    await fw.screenshot('forecast-01-days', shots);
    check(
      'forecast: the night layout renders',
      await putForecast({ ...forecastLayout, theme: 'night' }, 2),
    );
    await sleep(2500);
    await fw.screenshot('forecast-02-night', shots);
    const week = structuredClone(forecastLayout);
    Object.assign(week.pages[0]!, { grid: { cols: 1, rows: 2 } });
    week.pages[0]!.tiles = [
      { type: 'forecast', id: 'seven', x: 0, y: 0, w: 1, h: 1, label: 'Week', days: 7 },
      { type: 'forecast', id: 'wet', x: 0, y: 1, w: 1, h: 1, label: 'Rain', show: 'rain' },
    ];
    check('forecast: a page of seven days renders', await putForecast(week, 3));
    await sleep(2500);
    await fw.screenshot('forecast-03-week', shots);
    // Somewhere the provider fails, then a restart: the answer kept in flash is shown at boot and
    // stays when the new question fails.
    const lastPosition = (
      await json('GET', '/signalk/v1/api/vessels/self/navigation/position', admin)
    ).body.value as { latitude: number; longitude: number };
    sk.weatherSim.mode('fail');
    publish({ 'navigation.position': { latitude: 10.5, longitude: -61.4 } });
    await sleep(500);
    await fw.stop();
    fw.start();
    check('forecast: the kept answer at boot', await fw.waitLog(/Forecast: 7 days from flash/));
    check(
      'forecast: the provider failing keeps it',
      await fw.waitLog(/Forecast not read \(HTTP 502\)/, 30000),
    );
    await sleep(1500);
    await fw.screenshot('forecast-04-kept', shots);
    sk.weatherSim.mode('ok');
    publish({ 'navigation.position': lastPosition });

    // 9b6. The page list (ADR-0056): the footer's title opens a list of every page, scrolled to
    //      the one shown; a tap on a row shows that page, X keeps the page, tiles under the list
    //      can't be tapped, and a new layout closes it.
    check('page list: the many-pages layout renders', await putPages(pagesLayout, 1));
    const pagesTap = (part = '') =>
      writeFileSync(join(fw.workDir, 'esphelm_tap_request'), part ? `@pages ${part}` : '@pages');
    const pagesNext = (re: RegExp, ms = 15000) => fw.waitLog(re, ms, fw.count(re) + 1);
    pagesTap();
    check('page list: the footer title opens it', await pagesNext(/Page list opened \(9 pages\)/));
    await sleep(1000);
    await fw.screenshot('pages-01-list', shots);
    pagesTap('page=7');
    check('page list: a row shows its page', await pagesNext(/Page 8\/9 "trim"/));
    await sleep(1000);
    await fw.screenshot('pages-02-chosen', shots);
    pagesTap();
    await pagesNext(/Page list opened/);
    const pagesShown = fw.count(/Page \d+\/9 /);
    writeFileSync(join(fw.workDir, 'esphelm_tap_request'), 'trim-v');
    check(
      'page list: tiles under it are not tapped',
      await pagesNext(/trim-v is under the page list/),
    );
    pagesTap('close');
    check('page list: X closes it', await pagesNext(/Page list closed/));
    await sleep(500);
    check('page list: X keeps the page', fw.count(/Page \d+\/9 /) === pagesShown);
    pagesTap();
    await pagesNext(/Page list opened/);
    check(
      'page list: a new layout closes it',
      await putPages({ ...pagesLayout, pages: pagesLayout.pages.slice(0, 8) }, 1, 8),
    );
    writeFileSync(join(fw.workDir, 'esphelm_tap_request'), 'trim-v');
    await sleep(1000);
    check('page list: tiles answer again', fw.count(/is under the page list/) === 1);

    // 9b7. Tide tiles (ADR-0057): the tide from the signalk-tides stand-in through the plugin, at
    //      a vessel time fixed by navigation.datetime (the plugin's window and the display's now,
    //      the clock frozen there, so every run draws the same curve). A wide tile with the times
    //      of the highs and lows, a single cell, and one in feet and 12-hour time; night; then a
    //      restart where signalk-tides fails shows the answer kept in flash, and a station that
    //      can't be found is asked for again later, the last answer drawn stale meanwhile and
    //      kept so over a restart. Its answer seeds the offline 720 render (12h3).
    //      The plugin keeps an answer for half an hour unless the vessel's time jumps: the later
    //      steps move it on a few minutes so signalk-tides is asked again.
    const TIDE_TIME = '2030-01-07T10:00:00.000Z';
    await fw.stop();
    fw.start({ ESPHELM_TEST_CLOCK: 'frozen' });
    await fw.waitLog(/Sending hello/, 15000);
    publish({ 'navigation.datetime': TIDE_TIME });
    const tideLayout = fixture('valid/tide.json');
    const putTide = async (layout: unknown, n: number) => {
      await json('PUT', '/plugins/esphelm/api/layouts/tide', admin, layout);
      return fw.waitLog(/Showing fetched layout "tide" \(1 pages/, 15000, n);
    };
    await json('PUT', '/plugins/esphelm/api/layouts/tide', admin, tideLayout);
    await json('PUT', `/plugins/esphelm/api/devices/${DEVICE_ID}`, admin, { layoutId: 'tide' });
    check('tide: the layout renders', await fw.waitLog(/Showing fetched layout "tide" \(1 pages/));
    check('tide: the plugin has signalk-tides', fw.count(/Tide from the server: available/) > 0);
    await sleep(1000); // following navigation.datetime now
    publish({ 'navigation.datetime': TIDE_TIME });
    check(
      'tide: the clock from navigation.datetime',
      await fw.waitLog(/Clock set from navigation\.datetime: 2030-01-07 10:00:00 UTC/),
    );
    check(
      'tide: 241 levels from the plugin',
      await fw.waitLog(/Tide: 241 levels, \d+ highs and lows/, 15000),
    );
    const tideAnswer = (await json('GET', '/plugins/esphelm/api/tide', admin)).body;
    check(
      'tide: the editor gets the same answer',
      (tideAnswer as { start?: string }).start === '2030-01-06T22:00:00.000Z',
      JSON.stringify(tideAnswer).slice(0, 200),
    );
    await sleep(1500);
    await fw.screenshot('tide-01-day', shots);
    check('tide: the night layout renders', await putTide({ ...tideLayout, theme: 'night' }, 2));
    await sleep(2500);
    await fw.screenshot('tide-02-night', shots);
    // 9b7a. The keel on the curve (ADR-0058): two tides in full width at the same time, one with
    //       2.6 m under the keel (it clears the low: "Least"), one with 1.2 m (it would touch
    //       bottom before the low: "Aground"), the boat still. The speed and the depths go in one
    //       delta: the server's cached speed is from under way (3.2 m/s), which hides the keel.
    const keelLayout = fixture('valid/tide-keel.json');
    check('tide: the keel layout renders', await putTide(keelLayout, 3));
    await sleep(1000);
    publish({
      'navigation.speedOverGround': 0.1,
      'environment.depth.belowKeel': 2.6,
      'environment.depth.testShallow': 1.2,
    });
    await sleep(2500);
    await fw.screenshot('tide-06-keel', shots);
    // Back to the night layout: the restart below shows it from flash (tide-03-kept).
    check('tide: the night layout again', await putTide({ ...tideLayout, theme: 'night' }, 4));
    await sleep(1000);
    sk.tideSim.mode('fail');
    publish({ 'navigation.datetime': '2030-01-07T10:05:00.000Z' });
    await sleep(500);
    await fw.stop();
    fw.start({ ESPHELM_TEST_CLOCK: 'frozen' });
    check('tide: the kept answer at boot', await fw.waitLog(/Tide: 241 levels from flash/));
    check(
      'tide: signalk-tides failing keeps it',
      await fw.waitLog(/Tide not read \(HTTP 502\); trying again in 10 min/, 30000),
    );
    check(
      'tide: the clock from navigation.datetime again',
      await fw.waitLog(/Clock set from navigation\.datetime: 2030-01-07 10:05:00 UTC/),
    );
    await sleep(1500);
    await fw.screenshot('tide-03-kept', shots);
    sk.tideSim.mode('nostation');
    publish({ 'navigation.datetime': '2030-01-07T10:10:00.000Z' });
    await sleep(500);
    check('tide: the layout saved again', await putTide({ ...tideLayout, name: 'Tide again' }, 1));
    check(
      'tide: no station near is asked for again later',
      await fw.waitLog(/Tide: no station near the vessel; trying again in 6 h/, 15000),
    );
    check('tide: and still shows the last answer', fw.count(/Tide not available/) === 0);
    // The last answer is for somewhere else now: drawn stale, "No station near" in the caption.
    await sleep(1500);
    await fw.screenshot('tide-08-no-station', shots);
    // Marked so in flash: a restart (signalk-tides failing) keeps it stale.
    sk.tideSim.mode('fail');
    await fw.stop();
    fw.start({ ESPHELM_TEST_CLOCK: 'frozen' });
    check(
      'tide: still no station after a restart',
      await fw.waitLog(/Tide: 241 levels from flash, no station near the vessel/),
    );
    sk.tideSim.mode('ok');
    await fw.stop();
    fw.start();
    await fw.waitLog(/Sending hello/, 15000);
    // 9b8. Hvac tiles (ADR-0053): a diesel heater (echoed by the harness) and a fridge whose
    //      target nobody answers. Power on, a batched level change, a mode change, a target
    //      change, the fridge's unconfirmed target, a small tile without controls, night.
    const hvac = fixture('valid/hvac.json');
    await json('PUT', '/plugins/esphelm/api/layouts/hvac', admin, hvac);
    await json('PUT', `/plugins/esphelm/api/devices/${DEVICE_ID}`, admin, { layoutId: 'hvac' });
    check('hvac: the layout renders', await fw.waitLog(/Showing fetched layout "hvac" \(1 pages/));
    await sleep(1500); // subscribed
    const HVAC_VALUES = {
      'environment.inside.heater.on': false,
      'environment.inside.heater.mode': 'level',
      'environment.inside.heater.level': 3,
      'environment.inside.heater.targetTemperature': 295.15,
      'environment.inside.heater.temperature': 290.65,
      'environment.inside.heater.phase': 'Off',
      'electrical.switches.fridge.state': true,
      'environment.inside.refrigerator.temperature': 278.35,
      'environment.inside.refrigerator.targetTemperature': 277.15,
    };
    publish(HVAC_VALUES);
    await sleep(1500);
    await fw.screenshot('hvac-01-off', shots);
    const hvacTap = async (tile: string, part = '') => {
      writeFileSync(join(fw.workDir, 'esphelm_tap_request'), `${tile} ${part}`.trim());
      await sleep(400); // the hook reads the file every 250 ms
    };
    const hvacNext = (re: RegExp, ms = 15000) => fw.waitLog(re, ms, fw.count(re) + 1);
    const powerOn = hvacNext(/Hvac heater: PUT environment\.inside\.heater\.on = true/);
    await hvacTap('heater', 'power');
    check('hvac: a tap on power sends one PUT', await powerOn);
    publish({ 'environment.inside.heater.phase': 'Heating' });
    const levelPut = /Hvac heater: PUT environment\.inside\.heater\.level = /;
    const levelsBefore = fw.count(levelPut);
    await hvacTap('heater', 'plus');
    await hvacTap('heater', 'plus');
    await hvacTap('heater', 'plus');
    check(
      'hvac: three + taps send one PUT of level 6',
      await fw.waitLog(/Hvac heater: PUT environment\.inside\.heater\.level = 6 \(6 shown\)/),
    );
    await sleep(1500);
    check('hvac: only one level PUT', fw.count(levelPut) === levelsBefore + 1);
    await fw.screenshot('hvac-02-level', shots);
    const modePut = hvacNext(/Hvac heater: PUT environment\.inside\.heater\.mode = automatic/);
    await hvacTap('heater', 'mode:automatic');
    check('hvac: a mode tap sends the mode as a string', await modePut);
    await sleep(1000);
    const targetPut = hvacNext(
      /Hvac heater: PUT environment\.inside\.heater\.targetTemperature = 296\.15 \(23 shown\)/,
    );
    await hvacTap('heater', 'plus');
    check('hvac: in Auto, + sets the target in kelvin', await targetPut);
    await sleep(1500);
    await fw.screenshot('hvac-03-auto', shots);
    // The fridge's target: shown pending at once, sent after a second, never confirmed.
    await hvacTap('fridge', 'plus');
    await fw.screenshot('hvac-04-pending', shots);
    check(
      'hvac: the fridge target goes out half a degree up',
      await fw.waitLog(
        /Hvac fridge: PUT environment\.inside\.refrigerator\.targetTemperature = 277\.65 \(4\.5 shown\)/,
      ),
    );
    check(
      'hvac: an unanswered target is reported',
      await fw.waitLog(
        /Hvac fridge: no confirmation for environment\.inside\.refrigerator\.targetTemperature/,
      ),
    );
    // Small tiles: status only, and taps on controls are ignored.
    const hvacSmall = {
      ...hvac,
      pages: hvac.pages.map((p) => ({ ...p, grid: { cols: 3, rows: 3 } })),
    };
    await json('PUT', '/plugins/esphelm/api/layouts/hvac', admin, hvacSmall);
    check(
      'hvac: the small layout renders',
      await fw.waitLog(/Showing fetched layout "hvac" \(1 pages/, 15000, 2),
    );
    await sleep(1500);
    publish({
      ...HVAC_VALUES,
      'environment.inside.heater.on': true,
      'environment.inside.heater.phase': 'Heating',
    });
    await sleep(1500);
    await fw.screenshot('hvac-05-small', shots);
    const ignored = hvacNext(/Hvac heater: \+ ignored \(tile too small for controls\)/);
    await hvacTap('heater', 'plus');
    check('hvac: a small tile ignores + taps', await ignored);
    await json('PUT', '/plugins/esphelm/api/layouts/hvac', admin, { ...hvac, theme: 'night' });
    check(
      'hvac: the night layout renders',
      await fw.waitLog(/Showing fetched layout "hvac" \(1 pages/, 15000, 3),
    );
    await sleep(1500);
    publish({
      ...HVAC_VALUES,
      'environment.inside.heater.on': true,
      'environment.inside.heater.phase': 'Heating',
    });
    await sleep(1500);
    await fw.screenshot('hvac-06-night', shots);

    // 9c. Display settings (ADR-0015): the start page, day/night by environment.sun, and the
    //     screen switching off without a touch (woken by an alarm and by a touch). The SDL
    //     build has no backlight, so brightness is only logged.
    const settings = fixture('valid/settings.json');
    settings.theme = 'day';
    settings.settings = {
      brightness: { day: 90, night: 12 },
      startPage: 'second',
      autoTheme: 'sun',
      screenTimeout: 10,
    };
    publish({ 'environment.sun': 'day' });
    await json('PUT', '/plugins/esphelm/api/layouts/settings', admin, settings);
    await json('PUT', `/plugins/esphelm/api/devices/${DEVICE_ID}`, admin, { layoutId: 'settings' });
    check(
      'settings: the layout opens on its start page',
      (await fw.waitLog(/Showing fetched layout "settings"/)) &&
        (await fw.waitLog(/Page 2\/2 "Second"/)),
    );
    publish({ 'navigation.speedThroughWater': 2.4 });
    notify(DEPTH, 'alarm', 'Shallow water: 2.1 m');
    await sleep(1500);
    await fw.screenshot('25-settings-day-alarm', shots);
    publish({ 'environment.sun': 'dusk' });
    check(
      'settings: dusk switches to the night theme',
      await fw.waitLog(/Sun: dusk, switching to the night theme/),
    );
    publish({ 'navigation.speedThroughWater': 2.4 });
    await sleep(1500);
    await fw.screenshot('26-settings-night-alarm', shots);
    check(
      'settings: night brightness is applied',
      fw.count(/Brightness 12 % \(no backlight configured\)/) >= 1,
    );
    // The layout can already switch the screen off as it arrives (nothing was touched for 10 s;
    // the alarm then wakes it), so wait for the next switch-off, not any.
    const screenOff = /Screen off after 10 s without a touch/;
    const offBefore = fw.count(screenOff);
    notify(DEPTH, 'normal', '', []);
    check(
      'settings: the screen switches off after 10 s without a touch',
      await fw.waitLog(screenOff, 20000, offBefore + 1),
    );
    await sleep(500);
    await fw.screenshot('27-settings-screen-off', shots);
    const alarmOn = /Screen on \(alarm\)/;
    const onBefore = fw.count(alarmOn);
    notify(DEPTH, 'alarm', 'Shallow water: 2.0 m');
    check(
      'settings: an alarm switches the screen on',
      await fw.waitLog(alarmOn, 15000, onBefore + 1),
    );
    notify(DEPTH, 'normal', '', []);
    check('settings: off again without a touch', await fw.waitLog(screenOff, 20000, offBefore + 2));
    writeFileSync(join(fw.workDir, 'esphelm_tap_request'), '@screen');
    check('settings: a touch switches it on', await fw.waitLog(/Screen on \(touch\)/));
    // Day/night chosen on the display (the footer title held down): kept while the sun stays
    // the same, handed back to autoTheme when it changes.
    writeFileSync(join(fw.workDir, 'esphelm_tap_request'), '@theme');
    check(
      'theme: holding the footer title switches night to day',
      (await fw.waitLog(/Theme switched on the display: day/)) &&
        (await fw.waitLog(/Brightness 90 % \(no backlight configured\)/)),
    );
    publish({ 'environment.sun': 'night' });
    await sleep(1500);
    check(
      'theme: the choice holds while the sun stays down',
      fw.count(/back to the automatic theme/) === 0 &&
        fw.count(/switching to the night theme/) === 1,
    );
    publish({ 'environment.sun': 'day' });
    check(
      'theme: sunrise hands it back to the automatic theme',
      await fw.waitLog(/Sun: day, back to the automatic theme/),
    );

    // 9c2. The settings panel (ADR-0025): the footer's menu button opens it. Brightness and
    //      day/night chosen there are saved on the display and come back after a restart,
    //      until the editor sends other values for them.
    const settingsTap = (part: string) =>
      writeFileSync(join(fw.workDir, 'esphelm_tap_request'), `@settings ${part}`);
    const waitNext = (re: RegExp, ms = 15000) => fw.waitLog(re, ms, fw.count(re) + 1);
    writeFileSync(join(fw.workDir, 'esphelm_tap_request'), '@menu');
    check('panel: the footer menu button opens the settings', await fw.waitLog(/Settings opened/));
    await sleep(1000);
    await fw.screenshot('64-settings-panel', shots);
    settingsTap('tab-info');
    check('panel: the Info tab shows the information', await waitNext(/Settings: information tab/));
    await sleep(1500);
    await fw.screenshot('66-settings-info', shots);
    // The Network tab (ADR-0026): this build's server is set in the firmware, so no server buttons.
    settingsTap('tab-network');
    check(
      'panel: the Network tab shows Wi-Fi and the server',
      await waitNext(/Settings: network tab/),
    );
    await sleep(1500);
    await fw.screenshot('67-settings-network', shots);
    settingsTap('change-server');
    await sleep(500);
    check(
      'panel: a server set in the firmware is not changed',
      fw.count(/Server chosen in the settings/) === 0,
    );
    settingsTap('tab-settings');
    check('panel: back to the Settings tab', await waitNext(/Settings: settings tab/));
    settingsTap('night');
    check(
      'panel: Night switches the theme',
      await waitNext(/Theme switched on the display: night/),
    );
    await sleep(1000);
    await fw.screenshot('65-settings-panel-night', shots);
    settingsTap('brightness=15');
    check(
      'panel: the slider sets the night brightness and saves it',
      (await waitNext(/Brightness chosen on the display: 15 % \(night\)/)) &&
        fw.count(/Brightness 15 % \(no backlight configured\)/) >= 1,
    );
    settingsTap('close');
    check('panel: the close button closes it', await waitNext(/Settings closed/));
    await fw.stop();
    fw.start();
    check(
      'panel: the choices come back after a restart',
      (await fw.waitLog(/Display choices: v=4;th=1;ds=0;bd=-1;bn=15;vo=-1;to=-1;mu=-1;/)) &&
        (await fw.waitLog(/Showing cached layout "settings"/)) &&
        (await fw.waitLog(/Brightness 15 % \(no backlight configured\)/)),
    );
    await fw.waitLog(/Sending hello/, 15000);
    publish({ 'environment.sun': 'day' });
    await sleep(1500);
    check(
      "panel: the sun's first value after a boot keeps the saved choice",
      fw.count(/back to the automatic theme/) === 0,
    );
    settings.settings = {
      ...(settings.settings as Record<string, unknown>),
      brightness: { day: 90, night: 20 },
    };
    await json('PUT', '/plugins/esphelm/api/layouts/settings', admin, settings);
    check(
      "panel: another night brightness from the editor replaces the display's",
      (await fw.waitLog(/dropping what was chosen on the display/)) &&
        (await fw.waitLog(/Brightness 20 % \(no backlight configured\)/)),
    );
    writeFileSync(join(fw.workDir, 'esphelm_tap_request'), '@menu');
    await waitNext(/Settings opened/);
    settingsTap('auto');
    check(
      'panel: Auto hands the theme back to the layout',
      await waitNext(/Theme on the display: automatic \(day\)/),
    );
    // Both lines are waited for: "Settings closed" follows the screen off, sometimes in a later
    // chunk of the firmware's output.
    const closedBefore = fw.count(/Settings closed/);
    settingsTap('sleep');
    check(
      'panel: Screen off switches the screen off at once',
      (await waitNext(/Screen off from the settings/)) &&
        (await fw.waitLog(/Settings closed/, 5000, closedBefore + 1)),
    );
    writeFileSync(join(fw.workDir, 'esphelm_tap_request'), '@screen');
    check('panel: a touch switches it on again', await waitNext(/Screen on \(touch\)/));
    // The dark theme (ADR-0034): picked on the display, it becomes the day side of Auto: night
    // at dusk, dark again at sunrise; the footer toggles night and dark. Day brightness.
    writeFileSync(join(fw.workDir, 'esphelm_tap_request'), '@menu');
    await waitNext(/Settings opened/);
    const brightnessLogs = fw.count(/Brightness \d+ % \(no backlight configured\)/);
    settingsTap('dark');
    check(
      'dark: Dark in the panel switches the theme',
      await waitNext(/Theme switched on the display: dark/),
    );
    await sleep(1000);
    check(
      'dark: it keeps the day brightness (90 %, no change)',
      fw.count(/Brightness \d+ % \(no backlight configured\)/) === brightnessLogs,
    );
    await fw.screenshot('86-settings-panel-dark', shots);
    settingsTap('close');
    await waitNext(/Settings closed/);
    publish({ 'navigation.speedThroughWater': 2.4 });
    notify(DEPTH, 'alarm', 'Shallow water: 2.1 m');
    await sleep(1500);
    await fw.screenshot('85-settings-dark-alarm', shots);
    notify(DEPTH, 'normal', '', []);
    publish({ 'environment.sun': 'dusk' });
    check(
      'dark: dusk switches to night',
      await waitNext(/Sun: dusk, switching to the night theme/),
    );
    await sleep(1500); // SignalK drops an update sooner than the subscription's minPeriod
    publish({ 'environment.sun': 'day' });
    check(
      'dark: sunrise comes back to the dark theme picked before',
      await waitNext(/Sun: day, switching to the dark theme/),
    );
    writeFileSync(join(fw.workDir, 'esphelm_tap_request'), '@theme');
    check(
      'dark: the footer toggle switches dark to night',
      await waitNext(/Theme switched on the display: night/),
    );
    writeFileSync(join(fw.workDir, 'esphelm_tap_request'), '@theme');
    check(
      'dark: and back to dark, the automatic theme by day',
      await waitNext(/Theme on the display: automatic \(dark\)/),
    );
    // 9c3. Mute (ADR-0047): the host build has no speaker, so ESPHELM_TEST_SOUND=1 shows the
    //      settings and footer of one that has. Sound: off greys Volume and Touch sounds, the
    //      footer shows a crossed-out speaker, the choice survives a restart, and the editor
    //      setting mute itself replaces it.
    await fw.stop();
    fw.start({ ESPHELM_TEST_SOUND: '1' });
    await fw.waitLog(/Showing cached layout "settings"/);
    await fw.waitLog(/Sending hello/, 15000);
    await sleep(1500);
    const soundDevices = (await json('GET', '/plugins/esphelm/api/devices', admin))
      .body as unknown as {
      id: string;
      hello: { capabilities: { sound?: boolean; mute?: boolean } };
    }[];
    const soundCaps = soundDevices.find((d) => d.id === DEVICE_ID)?.hello.capabilities;
    check(
      'mute: hello says the firmware takes the mute',
      soundCaps?.sound === true && soundCaps.mute === true,
      JSON.stringify(soundCaps),
    );
    writeFileSync(join(fw.workDir, 'esphelm_tap_request'), '@menu');
    check('mute: the settings open on a display with a speaker', await waitNext(/Settings opened/));
    await sleep(1000);
    await fw.screenshot('mute-01-settings-sound-on', shots);
    settingsTap('mute');
    check('mute: Sound: off mutes the display', await waitNext(/Sound off on the display/));
    await sleep(1000);
    await fw.screenshot('mute-02-settings-sound-off', shots);
    const volumes = fw.count(/Volume chosen on the display/);
    settingsTap('volume=50');
    settingsTap('touch-sounds');
    await sleep(500);
    check(
      'mute: Volume and Touch sounds do nothing while muted',
      fw.count(/Volume chosen on the display/) === volumes &&
        fw.count(/Touch sounds (on|off) on the display/) === 0,
    );
    settingsTap('close');
    await waitNext(/Settings closed/);
    await sleep(1000);
    await fw.screenshot('mute-03-footer-muted', shots);
    await fw.stop();
    fw.start({ ESPHELM_TEST_SOUND: '1' });
    check(
      'mute: the choice comes back after a restart',
      (await fw.waitLog(/Display choices: v=4;.*;mu=1;/)) &&
        (await fw.waitLog(/Showing cached layout "settings"/)),
    );
    await fw.waitLog(/Sending hello/, 15000);
    const muteSettings = settings.settings as Record<string, unknown>;
    settings.settings = { ...muteSettings, sound: { mute: true } };
    const drops = fw.count(/dropping what was chosen on the display/);
    await json('PUT', '/plugins/esphelm/api/layouts/settings', admin, settings);
    check(
      "mute: the editor muting the layout replaces the display's choice",
      await fw.waitLog(/dropping what was chosen on the display/, 15000, drops + 1),
    );
    settings.settings = muteSettings;
    await json('PUT', '/plugins/esphelm/api/layouts/settings', admin, settings);
    await fw.waitLog(
      /Showing fetched layout "settings"/,
      15000,
      fw.count(/Showing fetched layout "settings"/) + 1,
    );
    await fw.stop();
    writeFileSync(join(fw.workDir, 'esphelm_prefs.bin'), cacheRecord('v=1;th=5', 'prefs'));
    fw.start();
    check(
      'panel: a saved record that is not valid is ignored',
      (await fw.waitLog(/Saved display choices are not valid; ignoring them/)) &&
        (await fw.waitLog(/Showing cached layout "settings"/)),
    );
    rmSync(join(fw.workDir, 'esphelm_prefs.bin'), { force: true });
    await fw.waitLog(/Sending hello/, 15000);

    // 9d. Position tiles: the four text formats of one live position (two wide tiles, two
    //     single cells that fall back to a smaller font), then a value that isn't a position.
    const position = fixture('valid/position.json');
    await json('PUT', '/plugins/esphelm/api/layouts/position', admin, position);
    await json('PUT', `/plugins/esphelm/api/devices/${DEVICE_ID}`, admin, { layoutId: 'position' });
    check(
      'position: the layout with four position tiles renders',
      await fw.waitLog(/Showing fetched layout "position" \(1 pages/),
    );
    publish({ 'navigation.position': { latitude: -33.858131, longitude: 151.214512 } });
    await sleep(1500);
    await fw.screenshot('28-position-formats', shots);
    publish({ 'navigation.position': { latitude: 'here', longitude: 151.2 } });
    await sleep(1200);
    await fw.screenshot('29-position-not-a-position', shots);

    // 9e. Value tile colours (ADR-0016): six fixed colours, and colour by value (depth in its
    //     warn zone, house voltage in its alarm zone over the tile's own blue, engine temperature
    //     in a normal zone), by day and at night.
    const colors = fixture('valid/value-colors.json');
    await json('PUT', '/plugins/esphelm/api/layouts/value-colors', admin, colors);
    await json('PUT', `/plugins/esphelm/api/devices/${DEVICE_ID}`, admin, {
      layoutId: 'value-colors',
    });
    check(
      'colours: the value colour layout renders',
      await fw.waitLog(/Showing fetched layout "value-colors" \(1 pages/),
    );
    const colourValues = {
      'navigation.speedOverGround': 3.1, // 6.0 kn
      'environment.depth.belowTransducer': 2.6, // warn (3 or less)
      'electrical.batteries.house.voltage': 11.5, // alarm (11.8 or less), over the tile's blue
      'propulsion.p0.temperature': 353.15, // 80 °C, normal (0..95)
    };
    publish(colourValues);
    await sleep(1500);
    await fw.screenshot('30-value-colors-day', shots);
    await json('PUT', '/plugins/esphelm/api/layouts/value-colors', admin, {
      ...colors,
      theme: 'night',
    });
    check(
      'colours: the same layout at night',
      await fw.waitLog(/Showing fetched layout "value-colors" \(1 pages/, 15000, 2),
    );
    publish(colourValues);
    await sleep(1500);
    await fw.screenshot('31-value-colors-night', shots);
    await json('PUT', '/plugins/esphelm/api/layouts/value-colors', admin, {
      ...colors,
      theme: 'dark',
    });
    check(
      'colours: the same layout in the dark theme',
      await fw.waitLog(/Showing fetched layout "value-colors" \(1 pages/, 15000, 3),
    );
    publish(colourValues);
    await sleep(1500);
    await fw.screenshot('82-value-colors-dark', shots);

    // 9e2. Zones from the server's metadata (ADR-0020): they replace a tile's own and follow the
    //      server without a new layout. A value tile and a gauge with their own zones, a bar with
    //      none. A read happens at most 60 s after a change even when the meta delta was dropped.
    const zoneTiles = {
      depth: 'environment.depth.belowTransducer',
      sog: 'navigation.speedOverGround',
      soc: 'electrical.batteries.house.capacity.stateOfCharge',
    };
    await json('PUT', '/plugins/esphelm/api/layouts/server-zones', admin, {
      version: 1,
      id: 'server-zones',
      name: 'Server zones',
      theme: 'day',
      pages: [
        {
          kind: 'grid',
          id: 'main',
          title: 'Server zones',
          grid: { cols: 2, rows: 2 },
          tiles: [
            {
              id: 'depth',
              type: 'value',
              x: 0,
              y: 0,
              w: 1,
              h: 1,
              path: zoneTiles.depth,
              unit: 'm',
              label: 'Depth',
              decimals: 1,
              zones: [{ to: 1, state: 'warn' }],
            },
            {
              id: 'sog',
              type: 'gauge',
              x: 1,
              y: 0,
              w: 1,
              h: 2,
              path: zoneTiles.sog,
              unit: 'kn',
              label: 'SOG',
              decimals: 1,
              min: 0,
              max: 20,
              zones: [{ from: 16, to: 20, state: 'alarm' }],
            },
            {
              id: 'soc',
              type: 'bar',
              x: 0,
              y: 1,
              w: 1,
              h: 1,
              path: zoneTiles.soc,
              unit: 'pct',
              label: 'House',
              decimals: 0,
              min: 0,
              max: 100,
            },
          ],
        },
      ],
    });
    await json('PUT', `/plugins/esphelm/api/devices/${DEVICE_ID}`, admin, {
      layoutId: 'server-zones',
    });
    check(
      'server zones: the layout renders',
      await fw.waitLog(/Showing fetched layout "server-zones"/),
    );
    const zoneValues = { [zoneTiles.depth]: 2.5, [zoneTiles.sog]: 5.0, [zoneTiles.soc]: 0.15 };
    publish(zoneValues);
    await sleep(2500);
    check(
      'server zones: none on the server, the tiles keep their own',
      fw.count(/Tile (depth|sog|soc): \d+ zones/) === 0,
    );
    await fw.screenshot('49-server-zones-own', shots);
    const metaOf = (path: string) =>
      `/signalk/v1/api/vessels/self/${path.replaceAll('.', '/')}/meta`;
    const putZones = async (path: string, units: string, zones: unknown[]) =>
      (await json('PUT', metaOf(path), admin, { value: { units, zones } })).status;
    const fetchedBefore = fw.count(/Showing fetched layout/);
    check(
      'server zones: the server takes them',
      (await putZones(zoneTiles.depth, 'm', [
        { upper: 3, state: 'alarm', message: 'Shallow water' },
      ])) === 202 &&
        (await putZones(zoneTiles.sog, 'm/s', [
          { upper: 5.14, state: 'nominal' },
          { lower: 5.14, upper: 7.72, state: 'alert' },
          { lower: 7.72, state: 'alarm' },
        ])) === 202 &&
        (await putZones(zoneTiles.soc, 'ratio', [
          { upper: 0.2, state: 'alarm', message: 'House battery low' },
          { lower: 0.2, state: 'nominal' },
        ])) === 202,
    );
    check(
      'server zones: the value tile follows the server',
      await fw.waitLog(/Tile depth: 1 zones, from the server/, 70000),
    );
    check(
      'server zones: the gauge follows, clipped to its scale',
      await fw.waitLog(/Tile sog: 3 zones, from the server/, 70000),
    );
    check(
      'server zones: the bar without zones of its own follows too',
      await fw.waitLog(/Tile soc: 2 zones, from the server/, 70000),
    );
    check(
      'server zones: no new layout was fetched for that',
      fw.count(/Showing fetched layout/) === fetchedBefore,
    );
    publish(zoneValues);
    await sleep(2500);
    await fw.screenshot('50-server-zones', shots);
    // Changed on the server: followed again.
    await putZones(zoneTiles.depth, 'm', [{ upper: 3, state: 'warn' }]);
    check(
      'server zones: a changed zone is followed',
      await waitFor(() => fw.count(/Tile depth: 1 zones, from the server/) >= 2, 70000),
    );
    // Rubbish on the server (a meta delta is not validated): the tile's own zones, no crash.
    ws.send(
      JSON.stringify({
        context: 'vessels.self',
        updates: [
          {
            meta: [
              { path: zoneTiles.depth, value: { zones: [{ lower: 'x', state: 'panic' }, 7] } },
            ],
          },
        ],
      }),
    );
    check(
      "server zones: rubbish means the tile's own",
      await fw.waitLog(/Tile depth: 1 zones, its own/, 70000),
    );
    // Emptied on the server (it stores null): the tile's own again. A clean server for what follows.
    await putZones(zoneTiles.depth, 'm', []);
    await putZones(zoneTiles.sog, 'm/s', []);
    await putZones(zoneTiles.soc, 'ratio', []);
    check(
      "server zones: emptied means the tile's own",
      (await fw.waitLog(/Tile sog: 1 zones, its own/, 70000)) &&
        (await fw.waitLog(/Tile soc: 0 zones, its own/, 70000)),
    );
    publish(zoneValues);
    await sleep(2500);
    await fw.screenshot('49-server-zones-own', shots);

    // 9f. Text follows the tile size (ADR-0017): a full-width, a 2x2 and four single-cell value
    //     tiles; the RPM is wider than its sample ("88"), so it steps down a size.
    const sizes = fixture('valid/value-sizes.json');
    await json('PUT', '/plugins/esphelm/api/layouts/value-sizes', admin, sizes);
    await json('PUT', `/plugins/esphelm/api/devices/${DEVICE_ID}`, admin, {
      layoutId: 'value-sizes',
    });
    check(
      'sizes: the value sizes layout renders',
      await fw.waitLog(/Showing fetched layout "value-sizes" \(1 pages/),
    );
    publish({
      'navigation.speedOverGround': 3.1, // 6.0 kn
      'environment.depth.belowTransducer': 12.4,
      'propulsion.p0.revolutions': 40, // 2400 rpm
      'electrical.batteries.house.voltage': 12.75,
      // 500 °C: three digits are wider than the sample ("88") in the captionless cell's font.
      // (Since ADR-0025 the footer makes the cells shorter, so the RPM's "2400" fits as it is.)
      'propulsion.p0.temperature': 773.15,
      'navigation.headingTrue': 4.2, // 241°
    });
    check(
      'sizes: a value wider than the sample steps down a font size',
      await fw.waitLog(/Value temp: smaller font \(line \d+ px\) for "500"/),
    );
    await sleep(1500);
    await fw.screenshot('32-value-sizes', shots);

    // 9g. Value history (ADR-0018, ADR-0019): a tap on a tile that records opens a graph of its
    //     recent values; its close button brings the page back. Values record from boot on every
    //     page, only when switched on (value tiles: history true; a wind rose: its history names).
    const history = fixture('valid/value-history.json');
    await json('PUT', '/plugins/esphelm/api/layouts/value-history', admin, history);
    await json('PUT', `/plugins/esphelm/api/devices/${DEVICE_ID}`, admin, {
      layoutId: 'value-history',
    });
    check(
      'history: the value history layout renders',
      await fw.waitLog(/Showing fetched layout "value-history" \(3 pages/),
    );
    const tapTile = (tile: string, part = '') =>
      writeFileSync(join(fw.workDir, 'esphelm_tap_request'), `${tile} ${part}`.trim());
    tapTile('hdg');
    await sleep(800);
    check('history: a tile without history opens nothing', fw.count(/History of hdg opened/) === 0);
    // The water temperature (page 2) never had a value: nothing to draw yet.
    writeFileSync(join(fw.workDir, 'esphelm_page_request'), '1');
    check('history: page 2', await fw.waitLog(/Page 2\/3 "Other"/));
    tapTile('water');
    check(
      'history: a tap on a value tile opens its history',
      await fw.waitLog(/History of water opened/),
    );
    await sleep(800);
    await fw.screenshot('33-history-collecting', shots);
    tapTile('@history', 'close');
    check('history: the close button closes it', await fw.waitLog(/History of water closed/));
    writeFileSync(join(fw.workDir, 'esphelm_page_request'), '0');
    await fw.waitLog(/Page 1\/3 "History"/, 15000, 2);
    // Live recording: the SOG, sent every second, fills 5 s points while the popup is open.
    tapTile('sog');
    await fw.waitLog(/History of sog opened/);
    const sogTimer = setInterval(() => publish({ 'navigation.speedOverGround': 3.1 }), 1000);
    check(
      'history: live values become points of the graph',
      await fw.waitLog(/History of sog, 10 min: \d+ points, [2-9]\d* with values/, 20000),
    );
    clearInterval(sogTimer);
    tapTile('@history', 'close');
    await fw.waitLog(/History of sog closed/);
    // The wind rose records the values it names, the same way.
    writeFileSync(join(fw.workDir, 'esphelm_page_request'), '2');
    check('history: page 3, the wind roses', await fw.waitLog(/Page 3\/3 "Rose"/));
    tapTile('wind2');
    await sleep(800);
    check('history: a wind rose without history opens nothing', fw.count(/History of wind2/) === 0);
    tapTile('wind');
    check(
      'history: a tap on a wind rose opens its first recorded value',
      await fw.waitLog(/History of wind\/center1 opened/),
    );
    const awsTimer = setInterval(() => publish({ 'environment.wind.speedApparent': 3.2 }), 1000);
    check(
      'history: the wind rose value records live values',
      await fw.waitLog(/History of wind\/center1, 10 min: \d+ points, [2-9]\d* with values/, 20000),
    );
    clearInterval(awsTimer);
    tapTile('@history', 'close');
    await fw.waitLog(/History of wind\/center1 closed/);

    // Goldens need a fixed curve: restart with the test hook seeding the SOG's history.
    await fw.stop();
    fw.start({ ESPHELM_TEST_HISTORY: 'sog,hdg2,wind/center1,wind/apparentAngle' });
    check(
      'history: restarted with seeded histories',
      (await fw.waitLog(/Showing cached layout "value-history"/)) &&
        (await fw.waitLog(/ESPHELM_TEST_HISTORY: seeded sog/)),
    );
    await fw.waitLog(/Sending hello/, 15000);
    const historyPage = {
      'navigation.speedOverGround': 3.1, // 6.0 kn
      'environment.depth.belowTransducer': 12.4,
      'navigation.headingTrue': 4.2, // 241°
    };
    publish(historyPage); // fixed values: SignalK would replay older ones, or none
    await sleep(1500);
    await fw.screenshot('34-history-page', shots);
    tapTile('sog');
    await fw.waitLog(/History of sog opened/);
    publish({ 'navigation.speedOverGround': 3.1 });
    await sleep(1000);
    await fw.screenshot('35-history-10min', shots);
    tapTile('@history', '1h');
    check('history: the 1 h window', await fw.waitLog(/History of sog, 1 h: 120 points/));
    publish({ 'navigation.speedOverGround': 3.1 });
    await sleep(1000);
    await fw.screenshot('36-history-1h', shots);
    // An alarm appears: the banner stays in front, the popup moves below it.
    notify(DEPTH, 'alarm', 'Shallow water: 2.1 m');
    await fw.waitLog(/ALARM notifications\.environment\.depth\.belowTransducer/);
    publish({ 'navigation.speedOverGround': 3.1 });
    await sleep(1200);
    await fw.screenshot('37-history-alarm', shots);
    notify(DEPTH, 'normal', '', []);
    await fw.waitLog(/belowTransducer cleared/);
    // Night: the popup follows the theme (red only).
    tapTile('@theme');
    publish({ 'navigation.speedOverGround': 3.1 });
    await sleep(1500);
    await fw.screenshot('38-history-night', shots);
    tapTile('@theme');
    await sleep(800);
    tapTile('@history', 'close');
    await fw.waitLog(/History of sog closed/);
    publish(historyPage);
    await sleep(1500);
    await fw.screenshot('34-history-page', shots); // the page as before the tap
    // The wind rose: a mark on the one that records, none on the other; its popup has a button
    // per recorded value, and the angles run across north without a jump.
    writeFileSync(join(fw.workDir, 'esphelm_page_request'), '2');
    await fw.waitLog(/Page 3\/3 "Rose"/);
    const rosePage = {
      'environment.wind.angleApparent': -0.3, // 343°
      'environment.wind.directionTrue': 5.0,
      'navigation.headingTrue': 6.2, // 355°
      'environment.wind.speedApparent': 6.2,
      'environment.wind.speedTrue': 5.1,
      'navigation.speedOverGround': 3.1,
    };
    publish(rosePage);
    await sleep(1500);
    await fw.screenshot('39-history-rose-page', shots);
    tapTile('wind');
    await fw.waitLog(/History of wind\/center1 opened/);
    publish(rosePage);
    await sleep(1000);
    await fw.screenshot('40-history-rose', shots);
    tapTile('@history', 'apparentAngle');
    check(
      'history: a wind rose value button shows that value',
      await fw.waitLog(/History of wind\/apparentAngle, 10 min: 120 points/),
    );
    publish(rosePage);
    await sleep(1000);
    await fw.screenshot('41-history-rose-angle', shots);
    tapTile('@history', 'close');
    await fw.waitLog(/History of wind\/apparentAngle closed/);
    tapTile('hdg2');
    check(
      'history: a heading across north',
      await fw.waitLog(/History of hdg2, 10 min: 120 points/),
    );
    publish(rosePage);
    await sleep(1000);
    await fw.screenshot('42-history-heading', shots);
    tapTile('@history', 'close');
    await fw.waitLog(/History of hdg2 closed/);
    await fw.stop();
    fw.start(); // without the seeded (frozen) histories
    await fw.waitLog(/Showing cached layout "value-history"/);
    await fw.waitLog(/Sending hello/, 15000);

    // 9h. Graph tiles (ADR-0021): they always record, draw their window on the page and open the
    //     popup on a tap. Live first: depth (10 min window, 5 s points) sent every second becomes
    //     a line on its tile.
    const graphs = fixture('valid/graph.json');
    await json('PUT', '/plugins/esphelm/api/layouts/graph', admin, graphs);
    await json('PUT', `/plugins/esphelm/api/devices/${DEVICE_ID}`, admin, { layoutId: 'graph' });
    check(
      'graph: the graph layout renders',
      await fw.waitLog(/Showing fetched layout "graph" \(1 pages/),
    );
    const graphTimer = setInterval(
      () => publish({ 'environment.depth.belowTransducer': 4.2 }),
      1000,
    );
    check(
      'graph: live values become a line on the tile',
      await fw.waitLog(/Graph depth: drawing \d+ points, [2-9]\d* with values/, 25000),
    );
    clearInterval(graphTimer);
    // Goldens need fixed curves: restart with the test hook seeding every graph.
    await fw.stop();
    fw.start({ ESPHELM_TEST_HISTORY: 'depth,sog,hdg,baro' });
    check(
      'graph: restarted with seeded graphs',
      (await fw.waitLog(/Showing cached layout "graph"/)) &&
        (await fw.waitLog(/ESPHELM_TEST_HISTORY: seeded baro/)),
    );
    await fw.waitLog(/Sending hello/, 15000);
    const graphPage = {
      'environment.depth.belowTransducer': 4.2, // in the warn zone (3..5)
      'navigation.speedOverGround': 3.1, // 6.0 kn
      'navigation.headingTrue': 0.05, // 3°
      'environment.outside.pressure': 101320, // 1013 hPa
    };
    publish(graphPage);
    await sleep(1500);
    await fw.screenshot('51-graph-page', shots);
    tapTile('sog');
    check(
      'graph: a tap opens the history popup on its value',
      await fw.waitLog(/History of sog opened/),
    );
    tapTile('@history', 'close');
    await fw.waitLog(/History of sog closed/);
    tapTile('@theme');
    await sleep(800); // the page is rebuilt in the new theme before the values come
    publish(graphPage);
    await sleep(1500);
    await fw.screenshot('52-graph-night', shots);
    tapTile('@theme');
    await sleep(800);

    // 9h2. History from the server (ADR-0049): restarted without the seeded curves, the graphs
    //      come up full from the history stand-in (depth 10 min, SOG 1 h, pressure 6 h), the
    //      heading too, an angle averaged on the circle by the plugin (ADR-0052). Then the server
    //      goes away and comes back: the hole the outage left is filled from the server
    //      (ADR-0052; ESPHELM_TEST_REFILL_MS shortens the outage and the wait). Then a failing
    //      provider: asked once more after a minute, the display records on its own meanwhile.
    sk.historySim.mode('ok');
    await fw.stop();
    fw.start({ ESPHELM_TEST_REFILL_MS: '3000' });
    check(
      'history: the plugin says it has history',
      await fw.waitLog(/History from the server: available/, 20000),
    );
    check(
      'history: all four graphs filled from the server, the heading too (ADR-0052)',
      (await fw.waitLog(/History: 4 of 4 values filled from the server/, 20000)) &&
        fw.count(/History of hdg: \d+ points from the server/) === 1,
    );
    publish(graphPage);
    // 99b is taken a fixed time after this publish: the outage's dip and the curves then sit at
    // the same place on the graphs whatever the server's restart and the refill took.
    const filledAt = Date.now();
    await sleep(1500);
    await fw.screenshot('99-history-backfilled', shots);
    // The values were published once, so the points since are gaps by now (stale): the server
    // goes away and comes back, and the display asks again for what it missed.
    await sleep(20000);
    const refillsBefore = fw.count(/History: \d+ of \d+ values filled from the server/);
    await sk.restart();
    ({ ws } = await sk.stream(admin));
    check(
      'history: back after an outage, the values with gaps ask the server again',
      await fw.waitLog(/History: refilling [1-4] values after \d+ s offline/, 30000),
    );
    check(
      'history: and are filled',
      await fw.waitLog(
        /History: [1-4] of [1-4] values filled from the server/,
        30000,
        refillsBefore + 1,
      ),
    );
    const REFILLED_SHOT_MS = 60000;
    const refilledIn = Date.now() - filledAt;
    check(
      `history: refilled within ${REFILLED_SHOT_MS / 1000} s of the first fill (${Math.round(refilledIn / 1000)} s)`,
      refilledIn < REFILLED_SHOT_MS,
    );
    await sleep(Math.max(0, REFILLED_SHOT_MS - refilledIn));
    publish(graphPage);
    await sleep(1500);
    await fw.screenshot('99b-history-refilled', shots);
    // A graph tile added in the editor while the display runs (the same layout, saved again):
    // the new value is asked for at once, without a restart; the others keep their history.
    {
      const added = fixture('valid/graph.json') as {
        pages: { tiles: Record<string, unknown>[] }[];
      };
      added.pages[0]!.tiles = added.pages[0]!.tiles.map((t) =>
        t.id === 'hdg'
          ? {
              ...t,
              id: 'stw',
              path: 'navigation.speedThroughWater',
              unit: 'kn',
              label: 'STW',
              decimals: 1,
            }
          : t,
      );
      const filledBefore = fw.count(/History: \d+ of \d+ values filled from the server/);
      await json('PUT', '/plugins/esphelm/api/layouts/graph', admin, added);
      await fw.waitLog(
        /Showing fetched layout "graph"/,
        15000,
        fw.count(/Showing fetched layout "graph"/) + 1,
      );
      check(
        'history: a graph added while the display runs is filled at once',
        (await fw.waitLog(/History: 1 of 1 values filled from the server/, 20000, 1)) &&
          fw.count(/History: \d+ of \d+ values filled from the server/) > filledBefore,
      );
      // Another, while the provider has nothing yet (it writes late): asked again later, not
      // given up (ValueHistory::backfill_later; the timing is in the g++ test).
      sk.historySim.mode('empty');
      added.pages[0]!.tiles = added.pages[0]!.tiles.map((t) =>
        t.id === 'stw'
          ? { ...t, id: 'aws', path: 'environment.wind.speedApparent', label: 'AWS' }
          : t,
      );
      await json('PUT', '/plugins/esphelm/api/layouts/graph', admin, added);
      check(
        'history: an empty answer is asked again later',
        await fw.waitLog(
          /History of aws: nothing from the server yet; asking again in 2 min/,
          20000,
        ),
      );
      sk.historySim.mode('ok');
    }
    sk.historySim.mode('fail');
    // Another layout version, so the plugin asks the provider again rather than reuse its answer.
    const failing = { ...fixture('valid/graph.json'), id: 'graph-failing' };
    await json('PUT', '/plugins/esphelm/api/layouts/graph-failing', admin, failing);
    await json('PUT', `/plugins/esphelm/api/devices/${DEVICE_ID}`, admin, {
      layoutId: 'graph-failing',
    });
    await fw.waitLog(/Showing fetched layout "graph-failing"/);
    await fw.stop();
    fw.start();
    check(
      'history: a failing provider is asked again in a minute, nothing breaks',
      (await fw.waitLog(
        /History of depth not read \(HTTP 502\); trying again in a minute/,
        20000,
      )) && (await fw.waitLog(/Page 1\/1 "Graphs"/)),
    );
    sk.historySim.mode('empty');

    // 9i. Heading tapes (ADR-0022): a tape across north with COG right of centre, the autopilot
    //     target left of it and the waypoint bearing beyond the left edge; a magnetic tape with a
    //     60 degree span; a 1x1 tape with no markers. Then a turn, a stale marker, and night.
    const tapes = fixture('valid/heading-tape.json');
    await json('PUT', '/plugins/esphelm/api/layouts/heading-tape', admin, tapes);
    await json('PUT', `/plugins/esphelm/api/devices/${DEVICE_ID}`, admin, {
      layoutId: 'heading-tape',
    });
    check(
      'heading tape: the layout renders',
      await fw.waitLog(/Showing fetched layout "heading-tape" \(1 pages/),
    );
    const tapeValues = (heading: number) => ({
      'navigation.headingTrue': rad(heading),
      'navigation.headingMagnetic': rad(heading - 3),
      'navigation.courseOverGroundTrue': rad(heading + 15),
      'navigation.course.calcValues.bearingTrue': rad(heading - 60),
      'steering.autopilot.target': rad(heading - 10),
    });
    publish(tapeValues(355));
    await sleep(1500);
    await fw.screenshot('53-heading-tape', shots);
    publish(tapeValues(20));
    await sleep(1500);
    await fw.screenshot('54-heading-tape-turned', shots);
    // The 'wide' tape goes stale after 10 s: keep its heading and COG fresh, not its target.
    const freshTimer = setInterval(() => {
      const v = tapeValues(20);
      publish({
        'navigation.headingTrue': v['navigation.headingTrue'],
        'navigation.headingMagnetic': v['navigation.headingMagnetic'],
        'navigation.courseOverGroundTrue': v['navigation.courseOverGroundTrue'],
        'navigation.course.calcValues.bearingTrue': v['navigation.course.calcValues.bearingTrue'],
      });
    }, 1000);
    await sleep(12000);
    await fw.screenshot('55-heading-tape-stale-target', shots);
    clearInterval(freshTimer);
    tapTile('@theme');
    await sleep(800);
    publish(tapeValues(355));
    await sleep(1500);
    await fw.screenshot('56-heading-tape-night', shots);
    tapTile('@theme');
    await sleep(800);

    // 9j. Centre-zero gauges and bars (ADR-0023): a rudder and a rate of turn (port/starboard),
    //     a house current and a vertical start current (plus/minus); then the other way round,
    //     and night. The house bar's scale is -50..50 although its max is 20.
    const centerZero = fixture('valid/center-zero.json');
    await json('PUT', '/plugins/esphelm/api/layouts/center-zero', admin, centerZero);
    await json('PUT', `/plugins/esphelm/api/devices/${DEVICE_ID}`, admin, {
      layoutId: 'center-zero',
    });
    check(
      'centre zero: the layout renders',
      await fw.waitLog(/Showing fetched layout "center-zero" \(1 pages/),
    );
    const czValues = (rudder: number, rotPerMin: number, house: number, start: number) => ({
      'steering.rudderAngle': rad(rudder),
      'navigation.rateOfTurn': rad(rotPerMin) / 60,
      'electrical.batteries.house.current': house,
      'electrical.batteries.start.current': start,
    });
    publish(czValues(-12, 20, 8, -3.2));
    await sleep(1500);
    await fw.screenshot('57-center-zero', shots);
    publish(czValues(25, -45, -30, 6.5));
    await sleep(1500);
    await fw.screenshot('58-center-zero-other-side', shots);
    tapTile('@theme');
    await sleep(800);
    publish(czValues(-12, 20, 8, -3.2));
    await sleep(1500);
    await fw.screenshot('59-center-zero-night', shots);
    tapTile('@theme');
    await sleep(800);

    // 9k. Clocks (ADR-0024): "--" until a time arrives, then local time in the layout's zone
    //     (Stockholm, summer time), 12 h with seconds, UTC and a weekday date; night; and the
    //     screen saver showing the time and date instead of a black screen. The clock is frozen
    //     (ESPHELM_TEST_CLOCK) so the screenshots don't depend on when they are taken.
    await fw.stop();
    fw.start({ ESPHELM_TEST_CLOCK: 'frozen' });
    await fw.waitLog(/Sending hello/, 15000);
    const clock = fixture('valid/clock.json');
    (clock.settings as Record<string, unknown>).screenTimeout = 10;
    await json('PUT', '/plugins/esphelm/api/layouts/clock', admin, clock);
    await json('PUT', `/plugins/esphelm/api/devices/${DEVICE_ID}`, admin, { layoutId: 'clock' });
    check('clock: the layout renders', await fw.waitLog(/Showing fetched layout "clock"/));
    publish({ 'navigation.speedOverGround': 3.1 });
    await sleep(1500);
    await fw.screenshot('60-clock-unset', shots);
    publish({ 'navigation.datetime': '2026-07-14T09:05:00.000Z' });
    check(
      'clock: set from navigation.datetime',
      await fw.waitLog(/Clock set from navigation\.datetime: 2026-07-14 09:05:00 UTC/),
    );
    await sleep(1000);
    await fw.screenshot('61-clock', shots);
    tapTile('@theme');
    await sleep(800);
    await fw.screenshot('62-clock-night', shots);
    tapTile('@theme');
    check(
      'clock: the screen saver shows the clock after the timeout',
      (await fw.waitLog(/Screen off after 10 s without a touch/, 20000)) &&
        (await fw.waitLog(/Screen saver: the clock, backlight 30 %/)),
    );
    await sleep(800);
    await fw.screenshot('63-clock-screen-saver', shots);
    writeFileSync(join(fw.workDir, 'esphelm_tap_request'), '@screen');
    check('clock: a touch wakes the screen', await fw.waitLog(/Screen on \(touch\)/));
    publish({ 'navigation.datetime': '2015-03-01T10:00:00Z' });
    check(
      'clock: a date before 2020 (a GPS without a fix) is ignored',
      await fw.waitLog(/Clock: ignoring 2015-03-01T10:00:00Z/),
    );

    // 9m. Performance on the wind rose (ADR-0029): laylines at the tile's fixed beat angle (42)
    //     with the waypoint (W), then at SignalK's beat angle with the target bar, downwind at
    //     the gybe angle; with the true wind stale the laylines and the bar go, A and W stay.
    const perf = fixture('valid/rose-performance.json');
    await json('PUT', `/plugins/esphelm/api/layouts/${String(perf.id)}`, admin, perf);
    await json('PUT', `/plugins/esphelm/api/devices/${DEVICE_ID}`, admin, { layoutId: perf.id });
    check(
      'rose performance: the layout renders',
      await fw.waitLog(/Showing fetched layout "rose-performance" \(1 pages/),
    );
    const roseWind = (heading: number, twd: number, awa: number) => ({
      'navigation.headingTrue': rad(heading),
      'environment.wind.directionTrue': rad(twd),
      'environment.wind.angleApparent': rad(awa),
      'environment.wind.speedApparent': 7.0, // 13.6 kn
      'performance.velocityMadeGood': 2.6, // 5.1 kn
      'navigation.course.calcValues.bearingTrue': rad(heading - 25),
    });
    // Starboard tack, true wind 45 degrees on the bow: its layline 3 degrees right of the bow.
    publish(roseWind(20, 65, 38));
    await sleep(1500);
    await fw.screenshot('70-rose-laylines-fixed', shots);
    publish({ 'performance.beatAngle': rad(36), 'performance.targetAngle': rad(55) });
    await sleep(1500);
    await fw.screenshot('71-rose-laylines-polar', shots);
    // Downwind on port: true wind 160 degrees to port, the gybe angle from SignalK.
    publish({
      ...roseWind(20, 220, -150),
      'performance.gybeAngle': rad(145),
      'performance.targetAngle': rad(135),
    });
    await sleep(1500);
    await fw.screenshot('72-rose-laylines-downwind', shots);
    // The true wind goes stale (15 s); the heading, apparent wind and bearing stay fresh.
    const roseTimer = setInterval(() => {
      const fresh = Object.entries(roseWind(20, 220, -150)).filter(
        ([path]) => path !== 'environment.wind.directionTrue',
      );
      publish(Object.fromEntries(fresh));
    }, 1000);
    await sleep(17000);
    clearInterval(roseTimer);
    await fw.screenshot('73-rose-laylines-stale', shots);
    // Under the alarm banner the rose is a little smaller: its three values step down one font
    // size (the ladder, ADR-0017), not straight to the label font.
    const depthAlarm = /ALARM notifications\.environment\.depth\.belowTransducer/;
    const depthCleared = /belowTransducer cleared/;
    const alarmsBefore = fw.count(depthAlarm);
    const clearsBefore = fw.count(depthCleared);
    publish({ ...roseWind(20, 65, 38), 'environment.depth.belowTransducer': 4.2 });
    publish({
      'notifications.environment.depth.belowTransducer': {
        state: 'alarm',
        method: ['visual'],
        message: 'Shallow water',
      },
    });
    await fw.waitLog(depthAlarm, 15000, alarmsBefore + 1);
    await sleep(1500);
    await fw.screenshot('76-rose-under-banner', shots);
    publish({
      'notifications.environment.depth.belowTransducer': { state: 'normal', message: 'Depth ok' },
    });
    await fw.waitLog(depthCleared, 15000, clearsBefore + 1);
    await json('PUT', `/plugins/esphelm/api/layouts/${String(perf.id)}`, admin, {
      ...perf,
      theme: 'dark',
    });
    check(
      'rose performance: the dark theme',
      await fw.waitLog(/Showing fetched layout "rose-performance" \(1 pages/, 15000, 2),
    );
    publish(roseWind(20, 65, 38));
    await sleep(1500);
    await fw.screenshot('83-rose-dark', shots);

    // 9n. Engine tile (ADR-0032): the RPM arc with oil, fuel and coolant gauges and their
    //     needles, and engine hours, alternator, exhaust and fuel rate in the corners; in the
    //     alarm zones; night; the fuel gone stale (muted icon and needle, the others live); then
    //     smaller engine tiles without their gauges or corners (page 2).
    const engine = fixture('valid/engine.json');
    const enginePages = engine.pages as {
      tiles: { slots: Record<string, Record<string, unknown>> }[];
    }[];
    enginePages[0]!.tiles[0]!.slots.right!.staleAfter = 3;
    await json('PUT', '/plugins/esphelm/api/layouts/engine', admin, engine);
    await json('PUT', `/plugins/esphelm/api/devices/${DEVICE_ID}`, admin, { layoutId: 'engine' });
    check(
      'engine: the layout renders',
      await fw.waitLog(/Showing fetched layout "engine" \(2 pages/),
    );
    const engineValues = (rpm: number, bar: number, degC: number) => ({
      'propulsion.p0.revolutions': rpm / 60,
      'propulsion.p0.oilPressure': bar * 1e5,
      'propulsion.p0.temperature': degC + 273.15,
      // The corners
      'propulsion.p0.runTime': 1234 * 3600,
      'electrical.alternators.0.voltage': 14.2,
      'propulsion.p0.exhaustTemperature': 310 + 273.15,
      'propulsion.p0.fuel.rate': 6.5 / 1000 / 3600,
    });
    publish({ ...engineValues(1800, 3.5, 85), 'tanks.fuel.0.currentLevel': 0.4 });
    await sleep(1500);
    await fw.screenshot('77-engine', shots);
    publish({ ...engineValues(4200, 0.6, 104), 'tanks.fuel.0.currentLevel': 0.1 });
    await sleep(1500);
    await fw.screenshot('78-engine-alarm', shots);
    tapTile('@theme');
    await sleep(800);
    // The theme rebuilds the page: the values come again with the next deltas.
    publish({ ...engineValues(4200, 0.6, 104), 'tanks.fuel.0.currentLevel': 0.1 });
    await sleep(1500);
    await fw.screenshot('79-engine-night', shots);
    tapTile('@theme');
    // The fuel level stops (stale after 3 s); the others keep coming.
    for (let i = 0; i < 3; i++) {
      publish(engineValues(2000 + i * 100, 3.2, 86));
      await sleep(1500);
    }
    await fw.screenshot('80-engine-stale', shots);
    writeFileSync(join(fw.workDir, 'esphelm_page_request'), '1');
    check('engine: page 2 with the smaller tiles', await fw.waitLog(/Page 2\/2 "Engines"/));
    publish({
      'propulsion.p1.revolutions': 2400 / 60,
      'propulsion.p1.oilPressure': 4e5,
      'propulsion.p1.temperature': 80 + 273.15,
      'electrical.batteries.0.voltage': 12.6,
      'navigation.speedOverGround': 3.2,
    });
    await sleep(1500);
    await fw.screenshot('81-engine-small', shots);
    await json('PUT', '/plugins/esphelm/api/layouts/engine', admin, { ...engine, theme: 'dark' });
    check(
      'engine: the dark theme',
      await fw.waitLog(/Showing fetched layout "engine" \(2 pages/, 15000, 2),
    );
    writeFileSync(join(fw.workDir, 'esphelm_page_request'), '0');
    await sleep(800);
    publish({ ...engineValues(4200, 0.6, 104), 'tanks.fuel.0.currentLevel': 0.1 });
    await sleep(1500);
    await fw.screenshot('84-engine-dark', shots);

    // 9l. Mounting rotation (ADR-0028): a layout designed for a display mounted sideways
    //     (settings.rotation 90) turns it before its page is built, and the display says hello
    //     again with its rotation, so the editor knows. Kept with the cached layout over a
    //     restart; a layout without it turns the display back.
    const helloRotation = async () => {
      const devices = (await json('GET', '/plugins/esphelm/api/devices', admin))
        .body as unknown as {
        id: string;
        hello: { display: { width: number; height: number; rotation: number } };
      }[];
      return devices.find((d) => d.id === DEVICE_ID)?.hello.display;
    };
    const helloTurnedTo = async (degrees: number) => {
      for (let t0 = Date.now(); Date.now() - t0 < 15000; await sleep(250)) {
        if ((await helloRotation())?.rotation === degrees) return true;
      }
      return false;
    };
    const rotated = fixture('valid/rotation.json');
    await json('PUT', `/plugins/esphelm/api/layouts/${String(rotated.id)}`, admin, rotated);
    await json('PUT', `/plugins/esphelm/api/devices/${DEVICE_ID}`, admin, {
      layoutId: rotated.id,
    });
    check(
      'rotation: a layout with settings.rotation 90 turns the display',
      (await fw.waitLog(/Showing fetched layout "rotation"/)) &&
        (await fw.waitLog(/Rotation: 90 degrees, 480 x 480/)),
    );
    check(
      'rotation: the hello tells the plugin',
      await helloTurnedTo(90),
      JSON.stringify(await helloRotation()),
    );

    await fw.stop();
    fw.start();
    await fw.waitLog(/Showing cached layout "rotation"/);
    check(
      'rotation: the cached layout turns the display at boot, before its page is built',
      fw.log().indexOf('Rotation: 90 degrees') >= 0 &&
        fw.log().indexOf('Rotation: 90 degrees') <
          fw.log().indexOf('Showing cached layout "rotation"'),
    );
    await fw.waitLog(/Sending hello/, 15000);
    await json('PUT', `/plugins/esphelm/api/devices/${DEVICE_ID}`, admin, { layoutId: multi.id });
    check(
      'settings: back to the multi-page layout (no settings: its first page, never off)',
      await fw.waitLog(/Showing fetched layout "multi-480"/, 15000, 1),
    );
    check(
      'rotation: a layout without it turns the display back',
      (await fw.waitLog(/Rotation: 0 degrees, 480 x 480/)) && (await helloTurnedTo(0)),
    );
    // Firmware updates from the editor (ADR-0036). A copy of the program in its own directory
    // (ESPHome's host backend replaces the running program and starts it again), the same
    // display (its preferences, so its token). The update is the program with bytes appended:
    // still the same ELF, another build id.
    await fw.stop();
    {
      const workOta = join(work, 'ota');
      mkdirSync(workOta);
      const otaProgram = join(workOta, 'program');
      copyFileSync(binary('esphelm-sdl'), otaProgram);
      chmodSync(otaProgram, 0o755);
      const fwOta = new Firmware(workOta, otaProgram);
      const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex');
      const original = readFileSync(otaProgram);
      const deviceNow = async () =>
        (
          (await json('GET', '/plugins/esphelm/api/devices', admin)).body as unknown as {
            id: string;
            hello: { fw: { version: string; build?: string }; capabilities: { ota?: boolean } };
            update?: { state: string; error?: string };
          }[]
        ).find((d) => d.id === DEVICE_ID);
      fwOta.start({ ESPHOME_PREFDIR: fw.workDir });
      await fwOta.waitLog(/Showing fetched layout "multi-480"/, 20000);
      await waitForAsync(
        async () => (await deviceNow())?.hello.fw.build === sha256(original),
        10000,
      );
      const before = await deviceNow();
      check(
        'ota: hello reports updates and the build (the sha256 of the program)',
        before?.hello.capabilities.ota === true && before.hello.fw.build === sha256(original),
        JSON.stringify(before?.hello.fw),
      );
      const uploadImage = async (bytes: Buffer) => {
        const res = await fetch(`${sk!.base}/plugins/esphelm/api/firmware`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream', Authorization: `Bearer ${admin}` },
          body: bytes,
        });
        return {
          status: res.status,
          body: (await res.json()) as { buildId?: string; board?: string },
        };
      };
      const updated = Buffer.concat([original, Buffer.alloc(4096)]);
      const up = await uploadImage(updated);
      check(
        'ota: the plugin takes the SDL program as an image for sdl-480',
        up.status === 201 && up.body.buildId === sha256(updated) && up.body.board === 'sdl-480',
        JSON.stringify(up),
      );
      await json('POST', `/plugins/esphelm/api/devices/${DEVICE_ID}/update`, admin, {
        buildId: sha256(updated),
      });
      check(
        'ota: the display downloads and writes the update, then restarts',
        (await fwOta.waitLog(
          new RegExp(`Updating the firmware to ${before!.hello.fw.version.replaceAll('.', '\\.')}`),
          15000,
        )) && (await fwOta.waitLog(/Firmware update written/, 30000)),
      );
      check(
        'ota: the restarted display reports the new build; the update is done',
        await waitForAsync(async () => (await deviceNow())?.update?.state === 'done', 30000),
        JSON.stringify((await deviceNow())?.update),
      );
      check(
        'ota: the program was replaced',
        sha256(readFileSync(otaProgram)) === sha256(updated) &&
          (await fwOta.waitLog(/Showing (cached|fetched) layout "multi-480"/, 20000, 2)),
      );

      // A damaged download: the display checks the MD5, keeps its firmware and says why.
      const damaged = Buffer.concat([original, Buffer.alloc(8192)]);
      await uploadImage(damaged);
      const stored = join(
        sk.config,
        'plugin-config-data',
        'esphelm',
        'firmware',
        `${sha256(damaged)}.bin`,
      );
      const bytes = readFileSync(stored);
      bytes[bytes.length - 1] = 0xff; // same size, another MD5
      writeFileSync(stored, bytes);
      await json('POST', `/plugins/esphelm/api/devices/${DEVICE_ID}/update`, admin, {
        buildId: sha256(damaged),
      });
      check(
        'ota: a damaged image is refused on the display',
        await fwOta.waitLog(/Firmware update failed: the image is damaged \(MD5 mismatch\)/, 30000),
      );
      await sleep(800);
      await fwOta.screenshot('87-update-failed', shots);
      check(
        'ota: the plugin hears why',
        await waitForAsync(async () => /MD5/.test((await deviceNow())?.update?.error ?? ''), 10000),
        JSON.stringify((await deviceNow())?.update),
      );
      check(
        'ota: the display keeps the program it runs',
        sha256(readFileSync(otaProgram)) === sha256(updated),
      );
      await sleep(10500); // the message shows for 10 s, then the page comes back
      check('ota: and carries on', fwOta.count(/Firmware update written/) === 1);
      await fwOta.stop();
      fwOta.saveLog();
    }
    fw.start();
    await fw.waitLog(/Showing cached layout "multi-480"/, 15000);
    await fw.waitLog(/Sending hello/, 15000);

    writeFileSync(join(fw.workDir, 'esphelm_page_request'), '4');
    await fw.waitLog(/Page 5\/5 "Pilot"/, 15000, 1);
    await sleep(1500);

    // 9o. Access revoked in SignalK (ADR-0044: the editor's Remove deletes the display's device
    //     there): the open stream is closed at its next token check (once a minute), the token is
    //     refused, and the display drops it and asks for access again by itself. Approving again
    //     brings it back on the same page.
    const requestsBefore = fw.count(/Access request is pending approval/);
    const streamsBefore = fw.count(/Connected to SignalK stream/);
    const revoked = await sk.json('DELETE', `/skServer/security/devices/${DEVICE_ID}`, sk.admin);
    check(
      "revoke: SignalK deletes the display's device",
      revoked.status === 200,
      String(revoked.status),
    );
    // signalk-server checks a stream's token when it delivers a delta; on a boat they never stop,
    // here the test sends them (a path no tile shows).
    let tick = 0;
    const ticker = setInterval(() => publish({ 'environment.e2e.tick': tick++ }), 2000);
    const askedAgain = await waitFor(
      () => fw.count(/Access request is pending approval/) > requestsBefore,
      100000,
    );
    clearInterval(ticker);
    check(
      'revoke: the display drops its token and asks for access again',
      askedAgain,
      `token validation failed ${fw.count(/Token validation failed/)} times`,
    );
    await sk.approve(DEVICE_ID, 'readwrite');
    check(
      'revoke: approved again, it reconnects',
      await waitFor(() => fw.count(/Connected to SignalK stream/) > streamsBefore, 30000),
    );
    await sleep(1500);

    // 10. Server gone: values and needles go stale, and the autopilot shows "offline" with
    //     every button disabled.
    await sk.stop();
    sk = undefined;
    await sleep(16000); // > every staleAfter (6 s on tiles, the 15 s default on the autopilot)
    await fw.screenshot('14-stale-offline', shots);
    pilot('standby');
    check(
      'autopilot: offline, even STANDBY is refused (nothing could be sent)',
      await fw.waitLog(/pilot-ap: standby ignored \(offline\)/),
    );

    // 10. Reboot without a server: the cached multi-page layout comes back on its first page.
    await fw.stop();
    fw.start();
    check(
      'reboot without server shows the cached multi-page layout',
      await fw.waitLog(/Showing cached layout "multi-480" \(5 pages/),
    );
    await sleep(1500);
    await fw.screenshot('15-offline-cached', shots);
    await fw.stop();

    // 11. The 720x720 build (P4-86 fonts), started offline from a seeded cache: a full-size rose
    //     with engine tiles, then a compact and a medium rose.
    const layout720 = readFileSync(join(FIXTURES, 'valid/rose-and-engine-720.json'), 'utf8');
    writeFileSync(join(work720, 'esphelm_cur.bin'), cacheRecord(layout720, '"seed-720"'));
    fw720.start();
    check(
      '720 build shows the seeded layout',
      await fw720.waitLog(/Showing cached layout "rose-engine-720" \(2 pages/),
    );
    await sleep(1500);
    await fw720.screenshot('720-01-helm', shots);
    writeFileSync(join(work720, 'esphelm_page_request'), '1');
    check('720 page hook', await fw720.waitLog(/Page 2\/2 "Small roses"/));
    await sleep(1500);
    await fw720.screenshot('720-02-small-roses', shots);
    await fw720.stop();
    // Switch buttons (ADR-0065) at 720 with the larger fonts, offline: every LED a hollow ring.
    writeFileSync(
      join(work720, 'esphelm_cur.bin'),
      cacheRecord(
        readFileSync(join(FIXTURES, 'valid/switch-buttons.json'), 'utf8'),
        '"seed-switches"',
      ),
    );
    fw720.start();
    check(
      '720 build shows the switch buttons',
      await fw720.waitLog(/Showing cached layout "switch-buttons" \(1 pages/),
    );
    await sleep(1500);
    await fw720.screenshot('720-switch-buttons-offline', shots);
    await fw720.stop();
    // Tank tiles (ADR-0067) at 720, offline: every column empty, "--", in the muted colour.
    writeFileSync(
      join(work720, 'esphelm_cur.bin'),
      cacheRecord(readFileSync(join(FIXTURES, 'valid/tank.json'), 'utf8'), '"seed-tanks"'),
    );
    fw720.start();
    check(
      '720 build shows the tanks',
      await fw720.waitLog(/Showing cached layout "tank" \(1 pages/),
    );
    await sleep(1500);
    await fw720.screenshot('720-tanks-offline', shots);
    await fw720.stop();

    // 12. The same 720 build with the Helm starter layout: a wind rose and the autopilot side by
    //     side (offline, so the autopilot buttons are disabled).
    const helm720 = readFileSync(join(REPO, 'packages/schema/templates/helm-720.json'), 'utf8');
    writeFileSync(join(work720, 'esphelm_cur.bin'), cacheRecord(helm720, '"seed-helm"'));
    fw720.start();
    check(
      '720 build shows the Helm template',
      await fw720.waitLog(/Showing cached layout "template-helm-720" \(1 pages/),
    );
    await sleep(1500);
    await fw720.screenshot('720-03-helm-autopilot', shots);
    await fw720.stop();

    // 12b. The value sizes layout at 720 (P4-86 fonts, offline): the full-width tile gets the
    //      largest font.
    const sizes720 = readFileSync(join(FIXTURES, 'valid/value-sizes.json'), 'utf8');
    writeFileSync(join(work720, 'esphelm_cur.bin'), cacheRecord(sizes720, '"seed-sizes"'));
    fw720.start();
    check(
      '720 build shows the value sizes layout',
      await fw720.waitLog(/Showing cached layout "value-sizes" \(1 pages/),
    );
    await sleep(1500);
    await fw720.screenshot('720-04-value-sizes', shots);
    await fw720.stop();

    // 12b2. The energy starter layout at 720 (offline): the battery tile's outline and rows at
    //       the P4-86's fonts, every value "--" without a server.
    const energy720 = readFileSync(join(REPO, 'packages/schema/templates/energy.json'), 'utf8');
    writeFileSync(join(work720, 'esphelm_cur.bin'), cacheRecord(energy720, '"seed-energy"'));
    fw720.start();
    check(
      '720 build shows the energy template',
      await fw720.waitLog(/Showing cached layout "template-energy" \(1 pages/),
    );
    await sleep(1500);
    await fw720.screenshot('720-05-energy', shots);
    await fw720.stop();

    // 12c. The history popup at 720 (offline, seeded SOG history).
    const history720 = readFileSync(join(FIXTURES, 'valid/value-history.json'), 'utf8');
    writeFileSync(join(work720, 'esphelm_cur.bin'), cacheRecord(history720, '"seed-history"'));
    fw720.start({ ESPHELM_TEST_HISTORY: 'sog,wind/center1,wind/apparentAngle' });
    check(
      '720 build shows the value history layout',
      await fw720.waitLog(/Showing cached layout "value-history" \(3 pages/),
    );
    await sleep(1000);
    writeFileSync(join(work720, 'esphelm_tap_request'), 'sog');
    check('720 history popup opens', await fw720.waitLog(/History of sog opened/));
    await sleep(1000);
    await fw720.screenshot('720-05-history', shots);
    writeFileSync(join(work720, 'esphelm_tap_request'), '@history close');
    await fw720.waitLog(/History of sog closed/);
    writeFileSync(join(work720, 'esphelm_page_request'), '2');
    await fw720.waitLog(/Page 3\/3 "Rose"/);
    writeFileSync(join(work720, 'esphelm_tap_request'), 'wind');
    check('720 wind rose history opens', await fw720.waitLog(/History of wind\/center1 opened/));
    await sleep(1000);
    await fw720.screenshot('720-06-history-rose', shots);
    await fw720.stop();

    // 12d. Graph tiles at 720 (offline, seeded): larger header and labels, the same curves.
    const graph720 = readFileSync(join(FIXTURES, 'valid/graph.json'), 'utf8');
    writeFileSync(join(work720, 'esphelm_cur.bin'), cacheRecord(graph720, '"seed-graph"'));
    fw720.start({ ESPHELM_TEST_HISTORY: 'depth,sog,hdg,baro' });
    check(
      '720 build shows the graph layout',
      await fw720.waitLog(/Showing cached layout "graph" \(1 pages/),
    );
    await sleep(1500);
    await fw720.screenshot('720-07-graph', shots);
    await fw720.stop();
    writeFileSync(
      join(work720, 'esphelm_cur.bin'),
      cacheRecord(JSON.stringify({ ...JSON.parse(graph720), theme: 'dark' }), '"seed-graph-dark"'),
    );
    fw720.start({ ESPHELM_TEST_HISTORY: 'depth,sog,hdg,baro' });
    check(
      '720 build shows the graph layout in the dark theme',
      await fw720.waitLog(/Showing cached layout "graph" \(1 pages/),
    );
    await sleep(1500);
    await fw720.screenshot('720-18-graph-dark', shots);
    await fw720.stop();

    // 12e. Heading tapes at 720, offline: stale, so muted, "--" and no markers.
    const tape720 = readFileSync(join(FIXTURES, 'valid/heading-tape.json'), 'utf8');
    writeFileSync(join(work720, 'esphelm_cur.bin'), cacheRecord(tape720, '"seed-tape"'));
    fw720.start();
    check(
      '720 build shows the heading tape layout',
      await fw720.waitLog(/Showing cached layout "heading-tape" \(1 pages/),
    );
    await sleep(1500);
    await fw720.screenshot('720-08-heading-tape', shots);
    await fw720.stop();

    // 12f. Centre-zero gauges and bars at 720, offline: stale, so no fill and "--".
    const cz720 = readFileSync(join(FIXTURES, 'valid/center-zero.json'), 'utf8');
    writeFileSync(join(work720, 'esphelm_cur.bin'), cacheRecord(cz720, '"seed-cz"'));
    fw720.start();
    check(
      '720 build shows the centre-zero layout',
      await fw720.waitLog(/Showing cached layout "center-zero" \(1 pages/),
    );
    await sleep(1500);
    await fw720.screenshot('720-09-center-zero', shots);
    await fw720.stop();

    // 12f2. Engine tiles at 720, offline (stale: muted icons, no needles): the full tile, then
    //      the second page's 2x2 tiles, big enough here for their gauges, one with labels and
    //      a battery icon.
    const engine720 = JSON.parse(
      readFileSync(join(FIXTURES, 'valid/engine.json'), 'utf8'),
    ) as Record<string, unknown>;
    writeFileSync(
      join(work720, 'esphelm_cur.bin'),
      cacheRecord(JSON.stringify(engine720), '"seed-engine"'),
    );
    fw720.start();
    check(
      '720 build shows the engine layout',
      await fw720.waitLog(/Showing cached layout "engine" \(2 pages/),
    );
    await sleep(1500);
    await fw720.screenshot('720-16-engine', shots);
    await fw720.stop();
    engine720.settings = { startPage: 'engines' };
    writeFileSync(
      join(work720, 'esphelm_cur.bin'),
      cacheRecord(JSON.stringify(engine720), '"seed-engines"'),
    );
    fw720.start();
    check('720 build shows the second engine page', await fw720.waitLog(/Page 2\/2 "Engines"/));
    await sleep(1500);
    await fw720.screenshot('720-17-engines', shots);
    await fw720.stop();

    // 12g. Clocks at 720, offline before any time arrived: "--", muted.
    const clock720 = readFileSync(join(FIXTURES, 'valid/clock.json'), 'utf8');
    writeFileSync(join(work720, 'esphelm_cur.bin'), cacheRecord(clock720, '"seed-clock"'));
    // Two made-up servers for the Network tab's list (12h); the LAN is never searched.
    fw720.start({ ESPHELM_TEST_SERVERS: 'fixed' });
    check(
      '720 build shows the clock layout',
      await fw720.waitLog(/Showing cached layout "clock" \(1 pages/),
    );
    await sleep(1500);
    await fw720.screenshot('720-10-clock', shots);

    // 12h. The settings panel at 720: its Settings tab, and the Info tab.
    writeFileSync(join(work720, 'esphelm_tap_request'), '@menu');
    check('720 build opens the settings panel', await fw720.waitLog(/Settings opened/));
    await sleep(1000);
    await fw720.screenshot('720-11-settings-panel', shots);
    writeFileSync(join(work720, 'esphelm_tap_request'), '@settings tab-info');
    check('720 build shows the Info tab', await fw720.waitLog(/Settings: information tab/));
    await sleep(1500);
    await fw720.screenshot('720-12-settings-info', shots);
    // The Network tab with a server found with mDNS (ADR-0026): change it from a list, or forget it.
    const tap720 = (part: string) =>
      writeFileSync(join(work720, 'esphelm_tap_request'), `@settings ${part}`);
    tap720('tab-network');
    check('720 build shows the Network tab', await fw720.waitLog(/Settings: network tab/));
    await sleep(1500);
    await fw720.screenshot('720-13-settings-network', shots);
    tap720('change-server');
    await sleep(1500);
    await fw720.screenshot('720-14-server-list', shots);
    tap720('server=1');
    check(
      'Network tab: a server picked from the list is used',
      await fw720.waitLog(/Server chosen in the settings: 192\.168\.1\.31:3443/),
    );
    tap720('forget-server');
    await sleep(1000);
    await fw720.screenshot('720-15-forget-server', shots);
    tap720('cancel');
    await sleep(500);
    check(
      'Network tab: Cancel forgets nothing',
      fw720.count(/Forget server from the settings/) === 0,
    );
    tap720('forget-server');
    await sleep(500);
    tap720('confirm');
    check(
      'Network tab: Yes forgets the server',
      await fw720.waitLog(/Forget server from the settings/),
    );
    await fw720.stop();

    // 12h2. The page list at 720 (ADR-0056), from a seeded layout of nine pages.
    writeFileSync(
      join(work720, 'esphelm_cur.bin'),
      cacheRecord(JSON.stringify(pagesLayout), '"seed-pages"'),
    );
    fw720.start();
    check(
      '720 build shows the many-pages layout',
      await fw720.waitLog(/Showing cached layout "pages" \(9 pages/),
    );
    writeFileSync(join(work720, 'esphelm_tap_request'), '@pages');
    check('720 build opens the page list', await fw720.waitLog(/Page list opened \(9 pages\)/));
    await sleep(1000);
    await fw720.screenshot('pages-03-list-720', shots);
    await fw720.stop();

    // 12h3. Tide tiles at 720 (ADR-0057), offline: the layout and the answer from 9b7 seeded, the
    //       clock set and frozen at the same time.
    writeFileSync(
      join(work720, 'esphelm_cur.bin'),
      cacheRecord(JSON.stringify(tideLayout), '"seed-tide"'),
    );
    writeFileSync(
      join(work720, 'esphelm_tide.bin'),
      cacheRecord(JSON.stringify(tideAnswer), 'tide'),
    );
    fw720.start({ ESPHELM_TEST_CLOCK: `frozen@${TIDE_TIME}` });
    check(
      '720 build shows the tide layout',
      (await fw720.waitLog(/Showing cached layout "tide" \(1 pages/)) &&
        (await fw720.waitLog(/Tide: 241 levels from flash/)),
    );
    await sleep(1500);
    await fw720.screenshot('tide-04-720', shots);
    await fw720.stop();

    // 12i. Screens that aren't square (ADR-0028), the 1280x800 build offline from seeded caches:
    //      a square layout stretched to it and the settings panel; then a layout designed for
    //      the screen mounted sideways (settings.rotation 90): turned to 800x1280 before its page
    //      is built.
    const wideLayout = readFileSync(join(FIXTURES, 'valid/rose-and-engine-720.json'), 'utf8');
    writeFileSync(join(workWide, 'esphelm_cur.bin'), cacheRecord(wideLayout, '"seed-wide"'));
    const tapWide = (target: string) =>
      writeFileSync(join(workWide, 'esphelm_tap_request'), target);
    fwWide.start();
    check(
      'wide: the 1280x800 build shows the seeded layout',
      await fwWide.waitLog(/Showing cached layout "rose-engine-720" \(2 pages/),
    );
    await sleep(1500);
    await fwWide.screenshot('wide-01-landscape', shots);
    tapWide('@menu');
    check('wide: the settings panel opens', await fwWide.waitLog(/Settings opened/));
    await sleep(1000);
    await fwWide.screenshot('wide-02-settings-panel', shots);
    await fwWide.stop();
    const portrait = readFileSync(join(FIXTURES, 'valid/rotation.json'), 'utf8');
    writeFileSync(join(workWide, 'esphelm_cur.bin'), cacheRecord(portrait, '"seed-portrait"'));
    fwWide.start();
    check(
      'rotation: a layout turned 90 degrees makes the wide screen portrait before its page is built',
      (await fwWide.waitLog(/Showing cached layout "rotation"/)) &&
        fwWide.log().indexOf('Rotation: 90 degrees, 800 x 1280') >= 0 &&
        fwWide.log().indexOf('Rotation: 90 degrees, 800 x 1280') <
          fwWide.log().indexOf('Showing cached layout "rotation"'),
    );
    await sleep(1500);
    await fwWide.screenshot('wide-03-portrait', shots);
    tapWide('@menu');
    await fwWide.waitLog(/Settings opened/, 15000, 1);
    await sleep(1000);
    await fwWide.screenshot('wide-04-settings-portrait', shots);
    await fwWide.stop();

    // 13. Boot guard, offline: a cached layout that crashes the display is tried twice, then the
    //     last known good one is shown, and it stays skipped after a normal restart.
    const good = readFileSync(join(FIXTURES, 'valid/minimal.json'), 'utf8');
    writeFileSync(
      join(workBoot, 'esphelm_cur.bin'),
      cacheRecord(JSON.stringify(crashing), '"bad"'),
    );
    writeFileSync(join(workBoot, 'esphelm_lkg.bin'), cacheRecord(good, '"good"'));
    fwBoot.start(crashEnv);
    check('boot guard: first boot crashes', await fwBoot.waitExit());
    fwBoot.start(crashEnv);
    check(
      'boot guard: second boot tries the layout once more and crashes',
      (await fwBoot.waitLog(/trying it once more/)) && (await fwBoot.waitExit()),
    );
    fwBoot.start(crashEnv);
    check(
      'boot guard: third boot skips it and shows the last known good layout',
      (await fwBoot.waitLog(/crashed the display \(2 attempts\); skipping it/)) &&
        (await fwBoot.waitLog(/Showing last known good layout/)) &&
        fwBoot.count(/crashing at tile/) === 0,
    );
    await fwBoot.stop();
    fwBoot.start();
    check(
      'boot guard: a normal restart keeps skipping it',
      (await fwBoot.waitLog(/cached layout "bad" skipped/)) &&
        (await fwBoot.waitLog(/Showing last known good layout/)),
    );

    // 14. Setup without configuration (ADR-0026), offline and from an empty flash. The host build
    //     has no Wi-Fi, so ESPHELM_TEST_SETUP stands in for it: the setup network's screen with
    //     its QR code, the same network in the Network tab (the status page has the menu
    //     button too), and the screen while joining.
    fwSetup.start({ ESPHELM_TEST_SETUP: 'ap' });
    check('setup: the setup network screen', await fwSetup.waitLog(/Status: Set up Wi-Fi/));
    await sleep(1000);
    await fwSetup.screenshot('68-setup-wifi', shots);
    writeFileSync(join(workSetup, 'esphelm_tap_request'), '@menu');
    check(
      'setup: the status page menu opens the settings',
      await fwSetup.waitLog(/Settings opened/),
    );
    writeFileSync(join(workSetup, 'esphelm_tap_request'), '@settings tab-network');
    await fwSetup.waitLog(/Settings: network tab/);
    await sleep(1500);
    await fwSetup.screenshot('69-setup-network', shots);
    await fwSetup.stop();
    fwSetup.start({ ESPHELM_TEST_SETUP: 'joining' });
    check('setup: joining the saved network', await fwSetup.waitLog(/Status: Joining Wi-Fi/));
    await fwSetup.stop();
    // Every other build stops first: they share the device id and would answer the new server.
    await fwBoot.stop();

    // 15. The black-and-white build (ADR-0035): the mono tile set at 400x300 with 1-bit fonts,
    //     against a fresh server. It says it is mono, gets only layouts it can draw, shows zones
    //     as a heavy frame (warn) or an inverted tile (alarm), and every pixel is black or white.
    sk = await startSignalK({ port: PORT, tideSim: true, racerSim: true });
    const mono = sk;
    const twoColours = (name: string) => {
      const out = execFileSync(
        PYTHON,
        [
          '-I',
          '-c',
          'import sys; from PIL import Image; im = Image.open(sys.argv[1]).convert("RGB"); ' +
            'print(sorted(set(c for _, c in im.getcolors(1 << 20))))',
          join(shots, `${name}.bmp`),
        ],
        { encoding: 'utf8' },
      ).trim();
      check(`${name}: only black and white`, out === '[(0, 0, 0), (255, 255, 255)]', out);
    };
    const monoShot = async (name: string) => {
      await fwMono.screenshot(name, shots);
      twoColours(name);
    };
    const tapMono = (target: string) =>
      writeFileSync(join(workMono, 'esphelm_tap_request'), target);
    const monoNext = (re: RegExp, ms = 15000) => fwMono.waitLog(re, ms, fwMono.count(re) + 1);
    fwMono.start({ ESPHELM_TEST_CLOCK: 'frozen' });
    check(
      'mono: asks for access',
      await waitFor(() => fwMono.count(/Access request is pending approval/) > 0, 20000),
    );
    await mono.approve(MONO_ID, 'readwrite');
    check('mono: registers as pending', await fwMono.waitLog(/pending adoption/, 20000));
    const monoDevices = (await mono.json('GET', '/plugins/esphelm/api/devices', mono.admin))
      .body as unknown as {
      id: string;
      hello: { display: { kind?: string }; widgets: string[] };
    }[];
    const monoHello = monoDevices.find((d) => d.id === MONO_ID)?.hello;
    check(
      'mono: hello says mono and lists its fifteen tile types',
      monoHello?.display.kind === 'mono' &&
        JSON.stringify(monoHello.widgets) ===
          '["value","bar","clock","position","wind_rose","engine","gauge","heading_tape","graph","battery","tank","tide","performance","tack","race_timer"]',
      JSON.stringify(monoHello),
    );
    const monoLayout = fixture('valid/mono-400.json');
    await mono.json('PUT', '/plugins/esphelm/api/layouts/mono-400', mono.admin, monoLayout);
    const refused = await mono.json('PUT', `/plugins/esphelm/api/devices/${MONO_ID}`, mono.admin, {
      state: 'adopted',
      layoutId: 'mono-400',
    });
    check(
      'mono: the plugin refuses a layout with a switch',
      refused.status === 409 && JSON.stringify(refused.body).includes('switch'),
      JSON.stringify(refused.body),
    );
    const monoOnly = { ...monoLayout, id: 'mono-boat', pages: monoLayout.pages.slice(0, 1) };
    await mono.json('PUT', '/plugins/esphelm/api/layouts/mono-boat', mono.admin, monoOnly);
    await mono.json('PUT', `/plugins/esphelm/api/devices/${MONO_ID}`, mono.admin, {
      state: 'adopted',
      layoutId: 'mono-boat',
    });
    check(
      'mono: shows the layout it can draw',
      await fwMono.waitLog(/Showing fetched layout "mono-boat" \(1 pages/),
    );
    const { ws: monoWs } = await mono.stream(mono.admin);
    const publishMono = (values: Record<string, number | string | object>) =>
      monoWs.send(
        JSON.stringify({
          context: 'vessels.self',
          updates: [{ values: Object.entries(values).map(([path, value]) => ({ path, value })) }],
        }),
      );
    await sleep(1000);
    publishMono({
      'navigation.datetime': '2026-07-14T09:05:00.000Z',
      'navigation.speedOverGround': 3.2, // 6.2 kn
      'environment.depth.belowTransducer': 2.4, // alarm: inverted
      'environment.water.temperature': 300.15, // 27.0 °C, warn: heavy frame
      'navigation.position': { latitude: 60.1508, longitude: 24.9497 },
      'electrical.batteries.house.voltage': 11.5, // alarm: inverted
      'electrical.batteries.house.current': -12.4,
    });
    await sleep(2000);
    await monoShot('mono-01-zones');
    publishMono({
      'environment.depth.belowTransducer': 4.2, // warn
      'environment.water.temperature': 293.15, // 20 °C, no zone
      'electrical.batteries.house.voltage': 12.8,
    });
    await sleep(2000);
    await monoShot('mono-02-warn');
    tapMono('@menu');
    check('mono: the settings panel opens', await monoNext(/Settings opened/));
    await sleep(1000);
    await monoShot('mono-03-settings');
    tapMono('@settings dark');
    check(
      'mono: Inverted is the dark theme',
      await monoNext(/Theme switched on the display: dark/),
    );
    tapMono('@settings close');
    await monoNext(/Settings closed/);
    // A button for the footer (displays without touch): hidden, and back again.
    tapMono('@footer');
    check('mono: the footer button hides the footer', await monoNext(/Footer hidden/));
    tapMono('@footer');
    check('mono: and shows it again', await monoNext(/Footer shown/));
    // Fresh values (the earlier ones went stale while the panel was open).
    const monoLive = {
      'navigation.speedOverGround': 3.2,
      'environment.depth.belowTransducer': 2.4,
      'environment.water.temperature': 300.15,
      'navigation.position': { latitude: 60.1508, longitude: 24.9497 },
      'electrical.batteries.house.voltage': 11.5,
      'electrical.batteries.house.current': -12.4,
    };
    publishMono(monoLive);
    await sleep(2000);
    await monoShot('mono-04-inverted');
    publishMono({
      ...monoLive,
      'notifications.electrical.batteries.house': { state: 'alarm', message: 'House battery low' },
    });
    await sleep(2000);
    await monoShot('mono-05-alarm');
    // 15a. The mono wind rose (ADR-0039) and engine (ADR-0040) with live values, a page each so
    //      they draw their detail (from 180 px): the rose's card turned by the heading, the A and T
    //      markers, centre and corner values; the engine's RPM arc with its zones, the slot gauges
    //      with icons and the corner values, then its alarm zones. Plain theme again for them.
    publishMono({ 'notifications.electrical.batteries.house': { state: 'normal', message: '' } });
    tapMono('@menu');
    await monoNext(/Settings opened/);
    tapMono('@settings day');
    check('mono: Plain is the day theme', await monoNext(/Theme switched on the display: day/));
    tapMono('@settings close');
    await monoNext(/Settings closed/);
    const engineFixture = fixture('valid/engine.json') as {
      pages: { tiles: Record<string, unknown>[] }[];
    };
    const onePage = (id: string, title: string, tile: Record<string, unknown>) => ({
      kind: 'grid',
      id,
      title,
      grid: { cols: 1, rows: 1 },
      tiles: [{ ...tile, x: 0, y: 0, w: 1, h: 1 }],
    });
    const instruments = {
      ...monoOnly,
      id: 'mono-instruments',
      theme: 'day',
      pages: [
        onePage('wind-page', 'Wind', {
          type: 'wind_rose',
          id: 'rose',
          slots: {
            center1: {
              path: 'environment.wind.speedApparent',
              unit: 'kn',
              decimals: 1,
              label: 'AWS',
            },
            center2: { path: 'environment.wind.speedTrue', unit: 'kn', decimals: 1, label: 'TWS' },
            topLeft: { path: 'navigation.speedOverGround', unit: 'kn', decimals: 1, label: 'SOG' },
            topRight: {
              path: 'environment.depth.belowTransducer',
              unit: 'm',
              decimals: 1,
              label: 'Depth',
            },
            bottomLeft: {
              path: 'environment.wind.angleApparent',
              unit: 'deg',
              decimals: 0,
              label: 'AWA',
            },
            bottomRight: { path: 'navigation.headingTrue', unit: 'deg', decimals: 0, label: 'HDG' },
          },
        }),
        onePage('engine-page', 'Engine', { ...engineFixture.pages[0]!.tiles[0]!, id: 'engine' }),
      ],
    };
    const instrumentsSaved = await mono.json(
      'PUT',
      '/plugins/esphelm/api/layouts/mono-instruments',
      mono.admin,
      instruments,
    );
    const instrumentsLinked = await mono.json(
      'PUT',
      `/plugins/esphelm/api/devices/${MONO_ID}`,
      mono.admin,
      {
        state: 'adopted',
        layoutId: 'mono-instruments',
      },
    );
    check(
      'mono: the plugin takes a layout with a wind rose and an engine for the mono display',
      instrumentsSaved.status === 200 && instrumentsLinked.status === 200,
      JSON.stringify([instrumentsSaved.body, instrumentsLinked.body]).slice(0, 300),
    );
    check(
      'mono: the wind rose and engine layout is shown',
      await fwMono.waitLog(/Showing fetched layout "mono-instruments" \(2 pages/),
    );
    const instrumentValues: Record<string, number> = {
      'navigation.headingTrue': 0.52, // 30 degrees: the card turns
      'environment.wind.angleApparent': 0.61, // 35 degrees to starboard
      'environment.wind.directionTrue': 1.4, // 80 degrees: 50 degrees off the bow
      'environment.wind.speedApparent': 7.2,
      'environment.wind.speedTrue': 5.4,
      'navigation.speedOverGround': 3.2,
      'environment.depth.belowTransducer': 8.4,
      'propulsion.p0.revolutions': 36.7, // 2200 rpm
      'propulsion.p0.oilPressure': 380000, // 3.8 bar
      'tanks.fuel.0.currentLevel': 0.62,
      'propulsion.p0.temperature': 355.15, // 82 degC
      'propulsion.p0.runTime': 4636800, // 1288 h
      'electrical.alternators.0.voltage': 14.1,
      'propulsion.p0.exhaustTemperature': 333.15,
      'propulsion.p0.fuel.rate': 0.00000083, // about 3 L/h
    };
    publishMono(instrumentValues);
    await sleep(2500);
    await monoShot('mono-07-rose');
    writeFileSync(join(workMono, 'esphelm_page_request'), '1');
    check('mono: the engine page shows', await monoNext(/Page 2\/2 "Engine"/));
    publishMono(instrumentValues);
    await sleep(2500);
    await monoShot('mono-08-engine');
    // The page list (ADR-0056) in black and white.
    tapMono('@pages');
    check(
      'mono: the footer title opens the page list',
      await monoNext(/Page list opened \(2 pages\)/),
    );
    await sleep(1000);
    await monoShot('pages-04-list-mono');
    tapMono('@pages close');
    await monoNext(/Page list closed/);
    publishMono({
      ...instrumentValues,
      'propulsion.p0.revolutions': 70, // 4200 rpm: the alarm zone
      'propulsion.p0.oilPressure': 60000, // 0.6 bar: alarm
      'propulsion.p0.temperature': 375.15, // 102 degC: alarm
      'tanks.fuel.0.currentLevel': 0.1, // alarm
    });
    await sleep(2500);
    await monoShot('mono-09-engine-alarm');

    // 15a. Gauge, heading tape and graph in the mono set (ADR-0042): zones in the ink, the
    //      graph's zones as a ruler beside its line, a marker beyond the tape's edge.
    const helm = {
      ...monoOnly,
      id: 'mono-helm',
      theme: 'day',
      pages: [
        {
          kind: 'grid',
          id: 'helm',
          title: 'Helm',
          grid: { cols: 2, rows: 3 },
          tiles: [
            {
              type: 'gauge',
              id: 'volts',
              x: 0,
              y: 0,
              w: 1,
              h: 2,
              path: 'electrical.batteries.0.voltage',
              unit: 'V',
              decimals: 1,
              label: 'Battery',
              min: 10,
              max: 16,
              zones: [
                { from: 10, to: 11.5, state: 'alarm' },
                { from: 11.5, to: 12.2, state: 'warn' },
                { from: 15, to: 16, state: 'alarm' },
              ],
            },
            {
              type: 'graph',
              id: 'depth',
              x: 1,
              y: 0,
              w: 1,
              h: 2,
              path: 'environment.depth.belowTransducer',
              unit: 'm',
              decimals: 1,
              label: 'Depth',
              zones: [
                { to: 4.6, state: 'alarm' },
                { from: 4.6, to: 5.5, state: 'warn' },
              ],
            },
            { type: 'heading_tape', id: 'tape', x: 0, y: 2, w: 2, h: 1, label: 'HDG' },
          ],
        },
      ],
    };
    const helmSaved = await mono.json(
      'PUT',
      '/plugins/esphelm/api/layouts/mono-helm',
      mono.admin,
      helm,
    );
    const helmLinked = await mono.json(
      'PUT',
      `/plugins/esphelm/api/devices/${MONO_ID}`,
      mono.admin,
      {
        state: 'adopted',
        layoutId: 'mono-helm',
      },
    );
    check(
      'mono: the plugin takes a layout with a gauge, a heading tape and a graph',
      helmSaved.status === 200 && helmLinked.status === 200,
      JSON.stringify([helmSaved.body, helmLinked.body]).slice(0, 300),
    );
    check(
      'mono: the helm layout is shown',
      await fwMono.waitLog(/Showing fetched layout "mono-helm" \(1 pages/),
    );
    // Goldens need a fixed curve: restart with the test hook seeding the graph.
    await fwMono.stop();
    fwMono.start({
      ESPHELM_TEST_CLOCK: 'frozen',
      ESPHELM_TEST_HISTORY: 'depth',
      ESPHELM_TEST_RACE: 'frozen',
    });
    check(
      'mono: restarted with a seeded graph',
      (await fwMono.waitLog(/Showing cached layout "mono-helm"/)) &&
        (await fwMono.waitLog(/ESPHELM_TEST_HISTORY: seeded depth/)),
    );
    await fwMono.waitLog(/Sending hello/, 15000);
    await sleep(1500); // subscribed
    const helmValues: Record<string, number> = {
      'electrical.batteries.0.voltage': 12.8,
      'environment.depth.belowTransducer': 6.3,
      'navigation.headingTrue': 0.52, // 30 degrees
      'navigation.courseOverGroundTrue': 0.61, // 35 degrees
      'navigation.course.calcValues.bearingTrue': 0.35, // 20 degrees
      'steering.autopilot.target': 0.44, // 25 degrees
    };
    publishMono(helmValues);
    await sleep(2500);
    await monoShot('mono-11-helm');
    publishMono({
      ...helmValues,
      'electrical.batteries.0.voltage': 11.2, // alarm: the gauge inverted
      'environment.depth.belowTransducer': 5.1, // warn: the graph's heavy frame
      'navigation.course.calcValues.bearingTrue': 2.6, // 149 degrees: an arrow at the right edge
    });
    await sleep(2500);
    await monoShot('mono-12-helm-alarm');

    // 15a2. The mono battery tile (ADR-0046): the start battery's alarm zone inverted, then the
    //       house charging in its warn zone with a heavy frame.
    const monoBattery = { ...batteryLayout('mono-battery'), theme: 'day' };
    await mono.json('PUT', '/plugins/esphelm/api/layouts/mono-battery', mono.admin, monoBattery);
    const batteryLinked = await mono.json(
      'PUT',
      `/plugins/esphelm/api/devices/${MONO_ID}`,
      mono.admin,
      { state: 'adopted', layoutId: 'mono-battery' },
    );
    check(
      'mono: the plugin takes a layout with battery tiles',
      batteryLinked.status === 200,
      JSON.stringify(batteryLinked.body).slice(0, 300),
    );
    check(
      'mono: the battery layout is shown',
      await fwMono.waitLog(/Showing fetched layout "mono-battery" \(1 pages/),
    );
    await sleep(1500); // subscribed
    publishMono(BATTERY_VALUES);
    await sleep(2500);
    await monoShot('mono-13-battery');
    publishMono(BATTERY_CHARGING);
    await sleep(2500);
    await monoShot('mono-14-battery-charging');

    // 15a2a. The mono tank tile (ADR-0067): normal levels, the level's text in the page colour on
    //        the fill; then fresh water and black water in their alarm zones, inverted.
    await mono.json('PUT', '/plugins/esphelm/api/layouts/mono-tanks', mono.admin, {
      ...tankLayout('mono-tanks'),
      theme: 'day',
    });
    await mono.json('PUT', `/plugins/esphelm/api/devices/${MONO_ID}`, mono.admin, {
      layoutId: 'mono-tanks',
    });
    check(
      'mono: the tank layout is shown',
      await fwMono.waitLog(/Showing fetched layout "mono-tanks" \(1 pages/),
    );
    await sleep(1500); // subscribed
    publishMono(TANK_VALUES);
    await sleep(2500);
    await monoShot('mono-13b-tanks');
    publishMono(TANK_ALARMS);
    await sleep(2500);
    await monoShot('mono-13c-tanks-alarm');

    // 15a2b. The mono performance and tack tiles (ADR-0062): upwind below target (a heavy frame
    //        for the warn zone), then "Tack now" inverted.
    await mono.json('PUT', '/plugins/esphelm/api/layouts/mono-sailing', mono.admin, {
      ...fixture('valid/sailing.json'),
      id: 'mono-sailing',
    });
    await mono.json('PUT', `/plugins/esphelm/api/devices/${MONO_ID}`, mono.admin, {
      layoutId: 'mono-sailing',
    });
    check(
      'mono: the sailing layout is shown',
      await fwMono.waitLog(/Showing fetched layout "mono-sailing" \(1 pages/),
    );
    await sleep(1500); // subscribed
    publishMono(SAILING_UPWIND);
    await sleep(2500);
    await monoShot('mono-15-sailing');
    publishMono({
      ...SAILING_UPWIND,
      'navigation.course.calcValues.bearingTrue': rad(41),
    });
    await sleep(2500);
    await monoShot('mono-16-sailing-tack-now');

    // 15a2c. The mono race timer (ADR-0063): both ends set, the last minute as the heavy frame.
    await mono.json('PUT', '/plugins/esphelm/api/layouts/mono-race', mono.admin, {
      ...fixture('valid/race-timer.json'),
      id: 'mono-race',
    });
    await mono.json('PUT', `/plugins/esphelm/api/devices/${MONO_ID}`, mono.admin, {
      layoutId: 'mono-race',
    });
    check(
      'mono: the race timer layout is shown',
      await fwMono.waitLog(/Showing fetched layout "mono-race" \(1 pages/),
    );
    await sleep(1500); // subscribed
    const tapMonoRace = async (part: string) => {
      tapMono(`${part.startsWith('advance:') ? '@race' : 'r'} ${part}`);
      await sleep(600);
    };
    await tapMonoRace('boat');
    await tapMonoRace('pin');
    await tapMonoRace('sync');
    await tapMonoRace('advance:244000'); // 0:56
    await mono.json(
      'PUT',
      '/signalk/v1/api/vessels/self/navigation/racing/esphelmTestSet',
      mono.admin,
      {
        value: {
          timeToStart: 56,
          distanceStartline: 48,
          timeToLine: 19,
          timeToBurn: 37,
          stbLineBias: -12,
        },
      },
    );
    await sleep(1500);
    await monoShot('mono-16b-race');

    // 15a3. The mono tide tile (ADR-0057): the same tide at the same fixed time, in the ink. The
    // vessel's time first, so the plugin's answer is for it (the clock tests left July 2026).
    publishMono({ 'navigation.datetime': TIDE_TIME });
    await sleep(500);
    await mono.json('PUT', '/plugins/esphelm/api/layouts/mono-tide', mono.admin, {
      ...tideLayout,
      id: 'mono-tide',
    });
    await mono.json('PUT', `/plugins/esphelm/api/devices/${MONO_ID}`, mono.admin, {
      layoutId: 'mono-tide',
    });
    check(
      'mono: the tide layout is shown',
      await fwMono.waitLog(/Showing fetched layout "mono-tide" \(1 pages/),
    );
    check('mono: the tide from the plugin', await fwMono.waitLog(/Tide: 241 levels/, 20000));
    check(
      'mono: the clock at the tide time',
      await fwMono.waitLog(/Clock set from navigation.datetime: 2030-01-07 10:00:00 UTC/, 10000),
    );
    await sleep(1500);
    await monoShot('tide-05-mono');
    // The keel in the ink (ADR-0058): hatched seabed, 1.2 m under the keel, so it would touch.
    await mono.json('PUT', '/plugins/esphelm/api/layouts/mono-tide', mono.admin, {
      ...tideLayout,
      id: 'mono-tide',
      name: 'Mono keel',
      pages: [
        {
          ...(tideLayout as { pages: object[] }).pages[0]!,
          grid: { cols: 1, rows: 1 },
          tiles: [
            {
              type: 'tide',
              id: 'keel',
              x: 0,
              y: 0,
              w: 1,
              h: 1,
              label: 'Depth 1.2 m',
              depth: 'environment.depth.belowKeel',
            },
          ],
        },
      ],
    });
    check(
      'mono: the keel layout is shown',
      await fwMono.waitLog(/Showing fetched layout "mono-tide" \(1 pages/, 15000, 2),
    );
    await sleep(1000);
    publishMono({ 'environment.depth.belowKeel': 1.2 });
    await sleep(2500);
    await monoShot('tide-07-mono-keel');
    await fwMono.stop();
    await mono.stop();
    sk = undefined;

    // 15b. Offline, a cached layout with a tile the mono set doesn't have (a switch): a
    //      placeholder in its place, the rest of the page (and the wind rose) as usual.
    writeFileSync(
      join(workMono, 'esphelm_cur.bin'),
      cacheRecord(JSON.stringify({ ...monoLayout, theme: 'day' }), '"seed-mono"'),
    );
    rmSync(join(workMono, 'esphelm_prefs.bin'), { force: true });
    fwMono.start();
    check(
      'mono: the cached layout with a switch loads',
      await fwMono.waitLog(/Showing cached layout "mono-400" \(2 pages/),
    );
    // A button for the next page (displays without touch): page 2, then round to page 1.
    tapMono('@next');
    check(
      'mono: the next-page button shows the wind page',
      await fwMono.waitLog(/Page 2\/2 "Wind"/),
    );
    await sleep(1500);
    await monoShot('mono-06-unsupported');
    const firstPage = /Page 1\/2 "Boat"/;
    const shownBefore = fwMono.count(firstPage);
    tapMono('@next');
    check(
      'mono: and goes round to the first page',
      await fwMono.waitLog(firstPage, 15000, shownBefore + 1),
    );
    await fwMono.stop();

    // 16. HTTPS and WSS (ADR-0043): a server with SSL and its own self-signed certificate. The
    //     display pins that certificate on first use, gets its token, says hello, fetches its layout
    //     and streams over TLS; then the server gets another certificate, and the display refuses
    //     it: nothing is sent, the cached layout stays, and the Network tab says why.
    sk = await startSignalK({ port: PORT, ssl: true });
    const tls = sk;
    const certificate = () =>
      new X509Certificate(readFileSync(join(tls.config, 'ssl-cert.pem'))).fingerprint256;
    const tlsTap = (target: string) => writeFileSync(join(workTls, 'esphelm_tap_request'), target);
    const tlsNext = (re: RegExp, ms = 15000) => fwTls.waitLog(re, ms, fwTls.count(re) + 1);
    fwTls.start();
    const pinned =
      /Pinned the certificate of SignalK server 127\.0\.0\.1:\d+, SHA-256 ([0-9A-F:]+)/;
    check('tls: pins the server certificate on first use', await fwTls.waitLog(pinned, 20000));
    check(
      'tls: the pin is the server certificate',
      pinned.exec(fwTls.log())?.[1] === certificate(),
      `${pinned.exec(fwTls.log())?.[1]} vs ${certificate()}`,
    );
    check(
      'tls: asks for access over HTTPS',
      await waitFor(() => fwTls.count(/Access request is pending approval/) > 0, 20000),
    );
    await tls.approve(TLS_ID, 'readwrite');
    check('tls: says hello over HTTPS', await fwTls.waitLog(/pending adoption/, 20000));
    const tlsLayout = fixture('valid/grid-2x2-values-480.json');
    await tls.json(
      'PUT',
      `/plugins/esphelm/api/layouts/${String(tlsLayout.id)}`,
      tls.admin,
      tlsLayout,
    );
    await tls.json('PUT', `/plugins/esphelm/api/devices/${TLS_ID}`, tls.admin, {
      state: 'adopted',
      layoutId: tlsLayout.id,
    });
    check(
      'tls: the version delta over WSS fetches the layout over HTTPS',
      await fwTls.waitLog(/Showing fetched layout "grid-480" \(1 pages/),
    );
    const { ws: tlsWs } = await tls.stream(tls.admin);
    await sleep(1000);
    tlsWs.send(
      JSON.stringify({
        context: 'vessels.self',
        updates: [
          {
            values: [
              { path: 'navigation.speedOverGround', value: 5.0 },
              { path: 'environment.wind.speedApparent', value: 7.2 },
              { path: 'environment.wind.speedTrue', value: 6.0 },
              { path: 'navigation.speedThroughWater', value: 4.8 },
            ],
          },
        ],
      }),
    );
    await sleep(1500);
    await fwTls.screenshot('tls-01-values', shots);
    tlsTap('@menu');
    check('tls: the settings panel opens', await tlsNext(/Settings opened/));
    tlsTap('@settings tab-network');
    check('tls: the Network tab', await tlsNext(/Settings: network tab/));
    await sleep(1500);
    await fwTls.screenshot('tls-02-network', shots);
    await fwTls.stop();

    // The server gets another certificate (signalk-server makes one when it has none).
    rmSync(join(tls.config, 'ssl-cert.pem'));
    rmSync(join(tls.config, 'ssl-key.pem'));
    await tls.restart();
    fwTls.start();
    check(
      'tls: the cached layout comes back',
      await fwTls.waitLog(/Showing cached layout "grid-480"/),
    );
    check(
      'tls: refuses the new certificate',
      await fwTls.waitLog(/presented another certificate: SHA-256 [0-9A-F:]+, pinned/, 20000),
    );
    await sleep(3000);
    check(
      'tls: and sends it nothing',
      fwTls.count(/Showing fetched layout|pending adoption|Pinned the certificate/) === 0,
    );
    tlsTap('@menu');
    check('tls: the settings panel opens again', await tlsNext(/Settings opened/));
    tlsTap('@settings tab-network');
    check('tls: the Network tab', await tlsNext(/Settings: network tab/));
    await sleep(1500);
    await fwTls.screenshot('tls-03-refused', shots);
    await fwTls.stop();
    await tls.stop();
    sk = undefined;
  } finally {
    await fw.stop();
    await fw720.stop();
    await fwWide.stop();
    await fwBoot.stop();
    await fwSetup.stop();
    await fwMono.stop();
    await fwTls.stop();
    if (sk) await sk.stop();
    if (failures > 0) {
      fw.saveLog();
      fw720.saveLog();
      fwWide.saveLog();
      fwBoot.saveLog();
      fwSetup.saveLog();
      fwMono.saveLog();
      fwTls.saveLog();
      console.log(`\nkept ${work} (screenshots, firmware-*.log)`);
    } else {
      rmSync(work, { recursive: true, force: true });
    }
  }
  console.log(failures > 0 ? `\n${failures} check(s) failed` : '\nall checks passed');
  if (failures > 0) process.exitCode = 1;
}

await main();

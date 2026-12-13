// @vitest-environment jsdom
import { HISTORY, type HistoryBackfill, type HistoryBackfillPoint } from '@esphelm/schema';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { previewPoints, serverPoints } from '../src/components/HistoryPreview';
import { GraphPreview } from '../src/components/Previews';
import {
  HISTORY_TTL_MS,
  NO_HISTORY_TTL_MS,
  ServerHistoryContext,
  useServerHistoryStore,
  type ServerHistory,
} from '../src/serverHistory';

afterEach(cleanup);

const window = (f: (k: number) => HistoryBackfillPoint): HistoryBackfillPoint[] =>
  Array.from({ length: HISTORY.points }, (_, k) => f(k));
const body = (path: string, f: (k: number) => HistoryBackfillPoint): HistoryBackfill => ({
  key: path,
  windows: HISTORY.windows.map(() => window(f)),
});

describe('previewPoints with the server history (ADR-0052)', () => {
  it('converts the server points to the unit, and needs two with a value', () => {
    const server = body('sog', (k) => [k / 10, k / 10, k / 10]).windows;
    const pts = previewPoints({ key: 's', title: '', caption: '', unit: 'kn', value: 1 }, 0, server);
    expect(pts[10]).toBeCloseTo(1.9438, 3);
    const one = [window((k) => (k === 5 ? [1, 1, 1] : null))];
    expect(serverPoints({ unit: 'kn' }, 0, one)).toBeUndefined();
    expect(serverPoints({ unit: 'kn' }, 1, one)).toBeUndefined(); // no such window
  });

  it('draws an angle across north around its mean, without a jump', () => {
    const deg = Math.PI / 180;
    const server = [window((k) => [(k % 2 === 0 ? 355 : 5) * deg, 0, 0])];
    const pts = previewPoints({ key: 'h', title: '', caption: '', unit: 'deg', value: 0 }, 0, server);
    const shown = pts.filter((p): p is number => p !== null);
    expect(Math.max(...shown) - Math.min(...shown)).toBeCloseTo(10, 6);
  });
});

function Probe(props: { path: string; unit?: 'kn'; store: (h: ServerHistory) => void }) {
  return (
    <ServerHistoryContext.Consumer>
      {(get) => {
        props.store(get);
        const w = get(props.path, props.unit);
        return <span data-testid="state">{w ? `windows ${w.length}` : 'none'}</span>;
      }}
    </ServerHistoryContext.Consumer>
  );
}

function Harness(props: {
  api: { history(path: string, unit?: string): Promise<HistoryBackfill | undefined> };
  now: () => number;
  path: string;
}) {
  const get = useServerHistoryStore(props.api, props.now);
  return (
    <ServerHistoryContext.Provider value={get}>
      <Probe path={props.path} unit="kn" store={() => undefined} />
    </ServerHistoryContext.Provider>
  );
}

describe('useServerHistoryStore', () => {
  it('asks once, shows the answer, and asks again only when it is old', async () => {
    let t = 1000;
    const asked: string[] = [];
    const api = {
      history: (path: string, unit?: string) => {
        asked.push(`${path} ${unit}`);
        return Promise.resolve(body(path, () => [1, 1, 1]));
      },
    };
    const { rerender } = render(<Harness api={api} now={() => t} path="p" />);
    expect(screen.getByTestId('state').textContent).toBe('none');
    await act(async () => undefined);
    expect(screen.getByTestId('state').textContent).toBe(`windows ${HISTORY.windows.length}`);
    rerender(<Harness api={api} now={() => t} path="p" />);
    expect(asked).toEqual(['p kn']);
    t += HISTORY_TTL_MS + 1;
    rerender(<Harness api={api} now={() => t} path="p" />);
    await act(async () => undefined);
    expect(asked).toHaveLength(2);
  });

  it('believes "no history" for a while', async () => {
    let t = 0;
    let asked = 0;
    const api = {
      history: () => {
        asked++;
        return Promise.resolve(undefined); // 204: the server has no history
      },
    };
    const { rerender } = render(<Harness api={api} now={() => t} path="p" />);
    await act(async () => undefined);
    t += HISTORY_TTL_MS + 1;
    rerender(<Harness api={api} now={() => t} path="p" />);
    await act(async () => undefined);
    expect(asked).toBe(1);
    expect(screen.getByTestId('state').textContent).toBe('none');
    t += NO_HISTORY_TTL_MS;
    rerender(<Harness api={api} now={() => t} path="p" />);
    await act(async () => undefined);
    expect(asked).toBe(2);
  });
});

describe('GraphPreview source', () => {
  it('says "From SignalK" with the server history and "Example curve" without', () => {
    const tile = {
      type: 'graph' as const,
      id: 'g',
      x: 0,
      y: 0,
      w: 1,
      h: 1,
      path: 'navigation.speedOverGround',
      unit: 'kn' as const,
    };
    const server = body(tile.path, (k) => [k / 10, k / 10, k / 10]).windows;
    render(
      <ServerHistoryContext.Provider value={() => server}>
        <GraphPreview tile={tile} values={new Map()} axis />
      </ServerHistoryContext.Provider>,
    );
    expect(screen.getByTestId('history-source').textContent).toBe('From SignalK');
    cleanup();
    render(<GraphPreview tile={tile} values={new Map()} axis />);
    expect(screen.getByTestId('history-source').textContent).toBe('Example curve');
  });
});

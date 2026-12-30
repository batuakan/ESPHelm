// @vitest-environment jsdom
import { validateLayout, type GridPage, type SwitchTile } from '@esphelm/schema';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { TilePreview } from '../src/components/Previews';
import { addTile, gridPage, newLayoutFor } from '../src/layoutOps';

const device = { id: '3A2B1C0D-ef01-2345-0ba2-a1b2c3d4e5f6', name: 'Helm' };
const PATH = 'electrical.switches.anchorLight.state';

afterEach(cleanup);

describe('switch buttons in the editor (ADR-0065)', () => {
  it('starts a new switch as a button', () => {
    const r = addTile(newLayoutFor(device), 0, 'switch')!;
    const tile = (gridPage(r.layout, 0) as GridPage).tiles.find((t) => t.type === 'switch');
    expect(tile).toMatchObject({ type: 'switch', style: 'button' });
    expect(validateLayout({ ...r.layout }).errors.every((e) => !e.pointer.endsWith('/style'))).toBe(true);
  });

  const tile = (patch: Partial<SwitchTile>): SwitchTile => ({
    type: 'switch',
    id: 's',
    x: 0,
    y: 0,
    w: 1,
    h: 1,
    path: PATH,
    style: 'button',
    ...patch,
  });

  it('writes the label, or a name from the path, with the LED of the value', () => {
    const on = render(<TilePreview tile={tile({})} values={new Map([[PATH, true]])} />);
    expect(on.container.textContent).toBe('Anchor light');
    expect(on.container.querySelector('.switch-button.led-on')).not.toBeNull();
    on.unmount();
    const off = render(
      <TilePreview tile={tile({ label: 'AIS TX' })} values={new Map([[PATH, false]])} />,
    );
    expect(off.container.textContent).toBe('AIS TX');
    expect(off.container.querySelector('.switch-button.led-off')).not.toBeNull();
    off.unmount();
    const unknown = render(<TilePreview tile={tile({})} values={new Map()} />);
    expect(unknown.container.querySelector('.switch-button.led-unknown')).not.toBeNull();
  });

  it('keeps the toggle without a style', () => {
    const r = render(<TilePreview tile={tile({ style: undefined })} values={new Map([[PATH, true]])} />);
    expect(r.container.querySelector('.switch-button')).toBeNull();
    expect(r.container.querySelector('.toggle.on')).not.toBeNull();
  });
});

// The page as the display draws it (ADR-0048): the firmware's own drawing code, compiled to
// WebAssembly, copied to a canvas at the display's pixel size. The editing grid lies over it.
import { useEffect, useRef, useState } from 'react';
import type { Forecast, Tide } from '@esphelm/schema';
import { DisplayPreview, type Rect } from '../preview/displayPreview';

/** Redraws a second while shown: values arrive a few times a second at most. */
const FRAME_MS = 200;

export type CanvasState =
  | { kind: 'loading' }
  | { kind: 'ready'; page: Rect }
  | { kind: 'refused'; error: string }
  | { kind: 'failed' };

interface Props {
  module: string;
  width: number;
  height: number;
  layout: unknown;
  page: number;
  /** Paths the page shows: the values and zones the module is given. */
  paths: readonly string[];
  values: ReadonlyMap<string, unknown>;
  /** meta.zones by path (ADR-0020). */
  zones: ReadonlyMap<string, unknown>;
  footer: boolean;
  /** The display has a speaker (hello capabilities.sound): the footer shows a mute. */
  sound: boolean;
  /** What forecast tiles show (ADR-0055): the server's forecast, or the example. */
  forecast?: Forecast;
  /** What tide tiles show (ADR-0057): the server's tide, or the example. */
  tide?: Tide;
  onState(state: CanvasState): void;
}

/** jsdom has no canvas drawing (getContext returns null and logs), so tests use the HTML preview. */
const isJsdom = () => typeof navigator !== 'undefined' && navigator.userAgent.includes('jsdom');

export function DisplayCanvas(props: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [preview, setPreview] = useState<DisplayPreview | null>(null);
  const { module, width, height, layout, page, paths, values, zones, footer, sound, forecast, tide, onState } =
    props;
  const onStateRef = useRef(onState);
  onStateRef.current = onState;

  useEffect(() => {
    let live = true;
    setPreview(null);
    // Without WebAssembly or a 2D canvas (old browsers, jsdom in the unit tests) the editor keeps
    // its HTML preview.
    if (typeof WebAssembly === 'undefined' || typeof ImageData === 'undefined' || isJsdom()) {
      onStateRef.current({ kind: 'failed' });
      return;
    }
    onStateRef.current({ kind: 'loading' });
    DisplayPreview.load(module).then(
      (p) => live && setPreview(p),
      () => live && onStateRef.current({ kind: 'failed' }),
    );
    return () => {
      live = false;
    };
  }, [module]);

  const draw = (p: DisplayPreview, ms: number) => {
    const ctx = canvasRef.current?.getContext('2d');
    if (!ctx) return;
    ctx.putImageData(new ImageData(new Uint8ClampedArray(p.frame(ms)), width, height), 0, 0);
  };

  // A new layout, page or screen: build the page again, then hand it the values.
  useEffect(() => {
    if (!preview) return;
    try {
      preview.setSize(width, height);
      preview.setFooter(footer);
      preview.setSound(sound);
      preview.forget();
      preview.setZones(zones, paths);
      if (forecast) preview.setForecast(forecast);
      if (tide) preview.setTide(tide);
      const r = preview.setLayout(layout, page);
      if (!r.ok) {
        onStateRef.current({ kind: 'refused', error: r.error });
        return;
      }
      preview.setValues(values, paths);
      draw(preview, 0);
      onStateRef.current({ kind: 'ready', page: preview.pageRect() });
    } catch {
      onStateRef.current({ kind: 'failed' });
    }
    // Values and zones changing alone are sent by the effects below, without a rebuild.
  }, [preview, layout, page, width, height, footer, sound]);

  useEffect(() => {
    preview?.setValues(values, paths);
  }, [preview, values, paths]);

  useEffect(() => {
    preview?.setZones(zones, paths);
  }, [preview, zones, paths]);

  useEffect(() => {
    if (forecast) preview?.setForecast(forecast);
  }, [preview, forecast]);

  useEffect(() => {
    if (tide) preview?.setTide(tide);
  }, [preview, tide]);

  useEffect(() => {
    if (!preview) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') draw(preview, FRAME_MS);
    }, FRAME_MS);
    return () => window.clearInterval(timer);
  }, [preview, width, height]);

  return (
    <canvas
      ref={canvasRef}
      className="display-canvas"
      width={width}
      height={height}
      aria-label="The page as the display draws it"
      data-testid="display-canvas"
    />
  );
}

// A picture of every page of a layout, for sharing (ADR-0066): each page as the editor shows it
// (the display's own drawing, ADR-0048, with the chart and graph previews over it), in a display
// bezel with its name, in rows of up to three, saved as one PNG.

import { pictureGeometry } from './pictureGeometry';

export { PICTURE_COLUMNS, pictureFileName, pictureGeometry } from './pictureGeometry';

export interface PicturePage {
  title: string;
  screen: HTMLCanvasElement;
}

/** The picture's colours: a dark background for the dark and night themes. */
const COLOURS = {
  light: { bg: '#e8ecf0', bezel: '#111418', rim: '', text: '#1d242b', muted: '#5b6670' },
  dark: { bg: '#101317', bezel: '#000000', rim: '#3a434d', text: '#e6ebf0', muted: '#8a96a2' },
  night: { bg: '#000000', bezel: '#0d0202', rim: '#4a1414', text: '#d23c3c', muted: '#7a2a2a' },
};

const FONT = "'ESPHelm Display', Roboto, system-ui, sans-serif";

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

/** Draws the pages in their bezels with their names and the title above. */
export function composePicture(
  pages: readonly PicturePage[],
  w: number,
  h: number,
  title: string,
  subtitle: string,
  theme: 'day' | 'dark' | 'night',
): HTMLCanvasElement {
  const g = pictureGeometry(pages.length, w, h);
  const c = COLOURS[theme === 'day' ? 'light' : theme];
  const canvas = document.createElement('canvas');
  canvas.width = g.width;
  canvas.height = g.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('no 2D canvas');
  ctx.fillStyle = c.bg;
  ctx.fillRect(0, 0, g.width, g.height);

  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  ctx.fillStyle = c.text;
  ctx.font = `500 ${g.titleSize}px ${FONT}`;
  const titleY = g.margin + g.titleSize;
  ctx.fillText(title, g.margin, titleY);
  ctx.fillStyle = c.muted;
  ctx.font = `${g.captionSize}px ${FONT}`;
  ctx.fillText(subtitle, g.margin, titleY + Math.round(g.captionSize * 1.5));
  ctx.textAlign = 'right';
  ctx.fillText('ESPHelm', g.width - g.margin, titleY);

  pages.forEach((page, i) => {
    const s = g.screens[i]!;
    const cap = g.captions[i]!;
    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.35)';
    ctx.shadowBlur = g.bezel;
    ctx.shadowOffsetY = Math.round(g.bezel / 3);
    ctx.fillStyle = c.bezel;
    roundRect(ctx, s.x - g.bezel, s.y - g.bezel, w + 2 * g.bezel, h + 2 * g.bezel, g.radius);
    ctx.fill();
    ctx.restore();
    // On a dark background a faint rim shows where the bezel ends.
    if (c.rim) {
      ctx.strokeStyle = c.rim;
      ctx.lineWidth = Math.max(1, Math.round(g.bezel / 8));
      roundRect(ctx, s.x - g.bezel, s.y - g.bezel, w + 2 * g.bezel, h + 2 * g.bezel, g.radius);
      ctx.stroke();
    }
    ctx.save();
    roundRect(ctx, s.x, s.y, w, h, Math.round(g.radius / 3));
    ctx.clip();
    ctx.drawImage(page.screen, s.x, s.y, w, h);
    ctx.restore();
    ctx.fillStyle = c.text;
    ctx.textAlign = 'center';
    ctx.font = `${g.captionSize}px ${FONT}`;
    ctx.fillText(page.title, cap.x, cap.y, w);
  });
  return canvas;
}

// --- Copying HTML previews (chart and graph tiles) into the picture ---------------------------

const toDataUrl = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error ?? new Error('read failed'));
    r.readAsDataURL(blob);
  });

const inlined = new Map<string, Promise<string>>();

/** A resource (a map tile, the font) as a data: URL, so the picture holds no outside references. */
function inline(url: string): Promise<string> {
  let p = inlined.get(url);
  if (!p) {
    p = fetch(url, { credentials: 'same-origin' }).then((r) => {
      if (!r.ok) throw new Error(`${r.status} ${url}`);
      return r.blob().then(toDataUrl);
    });
    p.catch(() => inlined.delete(url));
    inlined.set(url, p);
  }
  return p;
}

/** The display font's @font-face, its file inlined, so text in copied previews keeps its shape. */
async function fontFaceCss(): Promise<string> {
  for (const sheet of Array.from(document.styleSheets)) {
    let rules: CSSRuleList;
    try {
      rules = sheet.cssRules;
    } catch {
      continue; // another origin's sheet
    }
    for (const rule of Array.from(rules)) {
      if (!(rule instanceof CSSFontFaceRule)) continue;
      if (!rule.style.getPropertyValue('font-family').includes('ESPHelm Display')) continue;
      const m = /url\(["']?([^"')]+)["']?\)/.exec(rule.style.getPropertyValue('src'));
      if (!m?.[1]) continue;
      try {
        const data = await inline(new URL(m[1], sheet.href ?? document.baseURI).href);
        return `@font-face{font-family:'ESPHelm Display';src:url(${data}) format('truetype');}`;
      } catch {
        return '';
      }
    }
  }
  return '';
}

/** Copies every computed style of `from` (and its children) onto `to`, so it draws alone. */
function inlineStyles(from: Element, to: Element) {
  const cs = getComputedStyle(from);
  const parts: string[] = [];
  for (let i = 0; i < cs.length; i++) {
    const name = cs.item(i);
    parts.push(`${name}:${cs.getPropertyValue(name)}`);
  }
  (to as HTMLElement | SVGElement).setAttribute('style', parts.join(';'));
  const a = from.children;
  const b = to.children;
  for (let i = 0; i < a.length && i < b.length; i++) inlineStyles(a[i]!, b[i]!);
}

const loadImage = (src: string) =>
  new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('image failed'));
    img.src = src;
  });

/**
 * `el` drawn at `sx` × `sy` (display pixels per CSS pixel, across and down), through an SVG foreignObject with its
 * styles, images and font inlined. Throws when the browser refuses or the result can't be read
 * back (a tainted canvas), so the caller keeps the display's drawing there.
 */
export async function renderElement(
  el: HTMLElement,
  sx: number,
  sy: number,
): Promise<HTMLCanvasElement> {
  const rect = el.getBoundingClientRect();
  const clone = el.cloneNode(true) as HTMLElement;
  inlineStyles(el, clone);
  // Selection and problem marks are the editor's, not the display's.
  clone.style.outline = 'none';
  clone.style.boxShadow = 'none';
  clone.style.margin = '0';
  clone.style.position = 'static';
  clone.style.width = `${rect.width}px`;
  clone.style.height = `${rect.height}px`;
  for (const node of Array.from(clone.querySelectorAll('.resize-handle'))) node.remove();
  const images = Array.from(clone.querySelectorAll('image'));
  await Promise.all(
    images.map(async (img) => {
      const href = img.getAttribute('href') ?? img.getAttribute('xlink:href');
      if (!href || href.startsWith('data:')) return;
      try {
        img.setAttribute('href', await inline(new URL(href, document.baseURI).href));
        img.removeAttribute('xlink:href');
      } catch {
        img.remove(); // a map tile that didn't load: an empty square, as on the display
      }
    }),
  );
  const width = Math.max(1, Math.round(rect.width * sx));
  const height = Math.max(1, Math.round(rect.height * sy));
  const wrapper = document.createElement('div');
  wrapper.setAttribute('xmlns', 'http://www.w3.org/1999/xhtml');
  wrapper.setAttribute(
    'style',
    `width:${rect.width}px;height:${rect.height}px;transform:scale(${sx},${sy});transform-origin:0 0`,
  );
  wrapper.append(clone);
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">` +
    `<style>${await fontFaceCss()}</style>` +
    `<foreignObject x="0" y="0" width="${width}" height="${height}">` +
    new XMLSerializer().serializeToString(wrapper) +
    '</foreignObject></svg>';
  const img = await loadImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('no 2D canvas');
  ctx.drawImage(img, 0, 0, width, height);
  ctx.getImageData(0, 0, 1, 1); // throws on a tainted canvas (some browsers taint foreignObject)
  return canvas;
}

/**
 * The page as the editor shows it: the display's drawing (`screen`, a canvas of w×h) with the
 * HTML previews in `overlays` drawn where they lie over it. Returns how many previews could not
 * be copied (their spot keeps the display's own drawing).
 */
export async function capturePage(
  screen: HTMLCanvasElement,
  overlays: readonly HTMLElement[],
): Promise<{ canvas: HTMLCanvasElement; failed: number }> {
  const canvas = document.createElement('canvas');
  canvas.width = screen.width;
  canvas.height = screen.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('no 2D canvas');
  ctx.drawImage(screen, 0, 0);
  const box = screen.getBoundingClientRect();
  // Across and down apart: the canvas is shown at the display's shape, but a rounding of the
  // page's layout must not move the previews.
  const sx = box.width > 0 ? screen.width / box.width : 1;
  const sy = box.height > 0 ? screen.height / box.height : sx;
  let failed = 0;
  for (const el of overlays) {
    const r = el.getBoundingClientRect();
    try {
      const shot = await renderElement(el, sx, sy);
      ctx.drawImage(shot, Math.round((r.left - box.left) * sx), Math.round((r.top - box.top) * sy));
    } catch {
      failed++;
    }
  }
  return { canvas, failed };
}

/** Saves `canvas` as a PNG download named `fileName`. */
export function downloadCanvas(canvas: HTMLCanvasElement, fileName: string): Promise<void> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) return reject(new Error('the picture could not be made'));
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      resolve();
    }, 'image/png');
  });
}

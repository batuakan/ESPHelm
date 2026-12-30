// Where each page goes in the picture of every page (ADR-0066), and its file name: plain maths,
// no DOM, so the browser e2e can check the picture's size.

/** Pages per row. */
export const PICTURE_COLUMNS = 3;

/** The picture's measures, in the display's pixels (scaled with the screen's shorter side). */
export interface PictureGeometry {
  width: number;
  height: number;
  /** Where each screen goes (its top-left corner); the bezel lies `bezel` around it. */
  screens: { x: number; y: number }[];
  /** The baseline of each page's name, under its bezel (centre x). */
  captions: { x: number; y: number }[];
  bezel: number;
  radius: number;
  margin: number;
  headerHeight: number;
  captionSize: number;
  titleSize: number;
}

/** Where every page goes for `count` screens of `w`×`h`: rows of up to PICTURE_COLUMNS, centred. */
export function pictureGeometry(count: number, w: number, h: number): PictureGeometry {
  const unit = Math.max(1, Math.min(w, h) / 480);
  const bezel = Math.round(18 * unit);
  const radius = Math.round(28 * unit);
  const gap = Math.round(48 * unit);
  const margin = Math.round(56 * unit);
  const captionSize = Math.round(26 * unit);
  const titleSize = Math.round(36 * unit);
  const headerHeight = Math.round(titleSize * 2.6);
  const captionHeight = Math.round(captionSize * 2.4);
  const cols = Math.max(1, Math.min(PICTURE_COLUMNS, count));
  const rows = Math.max(1, Math.ceil(count / cols));
  const cellW = w + 2 * bezel;
  const cellH = h + 2 * bezel + captionHeight;
  const width = 2 * margin + cols * cellW + (cols - 1) * gap;
  const height = margin + headerHeight + rows * cellH + (rows - 1) * gap + margin;
  const screens: PictureGeometry['screens'] = [];
  const captions: PictureGeometry['captions'] = [];
  for (let i = 0; i < count; i++) {
    const row = Math.floor(i / cols);
    const inRow = Math.min(cols, count - row * cols);
    // A last row with fewer pages is centred.
    const left = margin + ((cols - inRow) * (cellW + gap)) / 2;
    const x = Math.round(left + (i - row * cols) * (cellW + gap) + bezel);
    const y = Math.round(margin + headerHeight + row * (cellH + gap) + bezel);
    screens.push({ x, y });
    captions.push({ x: x + w / 2, y: y + h + bezel + Math.round(captionSize * 1.5) });
  }
  return {
    width,
    height,
    screens,
    captions,
    bezel,
    radius,
    margin,
    headerHeight,
    captionSize,
    titleSize,
  };
}

/** A file name from the layout's or display's name: "Wind and speeds" gives "wind-and-speeds-pages.png". */
export function pictureFileName(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return `${base || 'esphelm'}-pages.png`;
}

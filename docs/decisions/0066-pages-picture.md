# ADR-0066: A picture of every page

Status: **Accepted** (2026-12-30)

## Context
- **What people want:** one image of a display's pages, to post on a forum or show other sailors.
- **What they do today:** screenshots of the editor, one page at a time, editing grid and all.
- **What the editor draws:**
  - every page with the display's own drawing code compiled to WebAssembly (ADR-0048), at the display's pixel size;
  - chart and graph tiles as HTML previews over that canvas, since the editor has the map tiles and the server's history and the module has neither.
- **One page at a time:** only the page shown is mounted, and one module instance draws one page.

## Decision
*Share → Picture of all pages (PNG)* downloads one PNG of every page of the layout. It is offered when the display's own drawing is shown.

### How it is made
- **Page by page:** the editor shows each page in turn and waits for the module to draw it.
- **Loading time:** it then waits 0.7 s for map tiles and server history to arrive.
- **The copy:** the canvas, at the display's pixels.
- **Chart and graph previews:** drawn over the copy where they lie on the canvas:
  - **How:** each preview is cloned with its computed styles inlined, its map tiles and the display font turned into `data:` URLs, and drawn through an SVG `foreignObject` at the display's scale (`picture.ts`).
  - **Where a browser refuses this** (a tainted canvas): that spot keeps the display's own drawing, and the status line says how many previews it couldn't copy.
- **Scale:** across and down are measured apart (display pixels per CSS pixel of the canvas). The display frame no longer shrinks in a short window (`flex-shrink: 0`): it used to squash the canvas, so a 720×720 display was shown at 560×505, and the editor's grid with it.
- **Afterwards:** the editor returns to the page and selection it showed before.
- **Errors:** a page the display refuses stops the picture with the display's error, and nothing is downloaded.

### The picture
- **Arrangement:** rows of up to three pages, the last row centred (`pictureGeometry.ts`, unit tested).
- **Each page:**
  - in a dark rounded bezel with a shadow, at the display's own pixel size;
  - its title under it.
- **At the top:**
  - the layout's name (else the display's);
  - the display's name or board, its size and the number of pages;
  - "ESPHelm" on the right.
- **Background:**
  - light for the day theme and mono displays;
  - dark for the dark theme;
  - black with red text for night.
- **Theme:** the layout's own, as the editor shows it.
- **File:** `<name>-pages.png`.

## Consequences
- **What the picture shows:** exactly what the editor shows, live values and chart tiles included. Pages flip on screen for a moment while it is made.
- **No new dependency:** the HTML copy is about 100 lines of our own, not a DOM-to-image library.
- **Fonts:** text in copied previews keeps the display font, since the font is embedded.
- **No display drawing:** displays without one (no matching module, or the module failed) get no picture. The menu item says why.
- **Size:** about 2.4k × 3.2k px for six pages at 720×1280, which every current browser's canvas allows.

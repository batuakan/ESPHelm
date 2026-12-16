# ADR-0056: Page list from the footer

Status: **Accepted** (2026-12-16)

## Context
- **The problem:** layouts have grown to many pages. On the display, the footer's `<` and `>` buttons (ADR-0009, ADR-0025) step one page at a time, so reaching a page far away takes many taps.
- **Why not swiping:** ADR-0009 ruled it out, because a swipe on a wet screen is unreliable and fights with tiles that react to touch.

## Decision
- **The footer's title opens a list of every page.** This applies only on layouts with more than one page.
  - The title sits inside an invisible, clickable object the height of the footer's buttons, so the footer looks as it did.
- **The list is an overlay owned by the runtime** (`PageList`, `page_list.{h,cpp}`), like the settings panel:
  - It sits on LVGL's top layer, below the alarm banner.
  - A header has *Pages* and a close button `X`.
  - Below it is a scrolling column with one wide row per page, "n  title" (the page id when there is no title).
  - The page shown is in the accent colour and scrolled into view.
  - Rows are as tall as the panel's buttons (at least 48 px) for a finger on a boat.
- **A tap on a row shows that page and closes the list.** `X` closes it and keeps the page.
  - Presses are only recorded in the LVGL event and applied in `loop()`, as the footer's are.
  - A new layout, the screen timeout, a rotation, a firmware update and the settings panel opening also close it.
  - While it is open, tiles under it can't be tapped.
- **Test hook:** `@pages` opens it; `@pages close` and `@pages page=<n>` (0-based) press its buttons.
- **Nothing changes in the layout contract.** The list is built from `pages[]` at the moment it opens.

## Consequences
- **Memory:** 4 LVGL objects plus 2 per page while open, none when closed. The titles are copied while it is open.
- **Mono displays:** the list draws in black and white like the panel. The RLCD has no touch, so it keeps its hardware buttons (`@next`, `@footer`).
- **The editor is unchanged:** its preview footer isn't interactive.

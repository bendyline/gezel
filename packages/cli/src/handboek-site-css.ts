import { CATALOG_GROUND_TONES, type CatalogGroundTone } from '@bendyline/gezel';

/**
 * The colored paper behind each craftbook mark, the same values as the app's
 * `--gezel-ground-<tone>` in packages/ui/src/styles/foundation.css. A test
 * holds the two equal, so retune a tone there and copy it here.
 */
export const SITE_GROUND_COLORS: Readonly<
  Record<CatalogGroundTone, { light: string; dark: string }>
> = {
  indigo: { light: '#4f5d7e', dark: '#3e4961' },
  slate: { light: '#6f8aa0', dark: '#576b7b' },
  teal: { light: '#5f8a86', dark: '#4b6b67' },
  sage: { light: '#8a9a76', dark: '#6b775b' },
  forest: { light: '#4f6249', dark: '#3e4c39' },
  ochre: { light: '#c49a45', dark: '#977736' },
  terracotta: { light: '#b0724c', dark: '#88593b' },
  rose: { light: '#c08a86', dark: '#946b67' },
  plum: { light: '#7d6378', dark: '#614d5d' },
};

const groundTokens = (scheme: 'light' | 'dark', indent: string): string =>
  CATALOG_GROUND_TONES.map(
    (tone) => `${indent}--hb-ground-${tone}: ${SITE_GROUND_COLORS[tone][scheme]};`,
  ).join('\n');

const groundRules = CATALOG_GROUND_TONES.map(
  (tone) => `[data-ground="${tone}"] { --hb-mark-ground: var(--hb-ground-${tone}); }`,
).join('\n');

/**
 * Baseline stylesheet shipped with the static Handboek export, written to
 * `<out>/assets/handboek.css` and linked first on every page.
 *
 * Tokens follow docs/design-guidelines.md: parchment canvas, warm ink, sage
 * as the identity color, terracotta as the action color, mostly-square
 * corners. The two brand faces are named first in each stack and fall back
 * to system equivalents — the export ships no fonts, and the guidelines rule
 * out loading them from a CDN, so a host site that self-hosts the WOFF2
 * files gets them automatically and everyone else gets a sane substitute.
 *
 * Every rule is single-class or element scoped so a host stylesheet linked
 * after this one can override it without fighting specificity.
 */
export const BASELINE_CSS = `:root {
  --hb-canvas: #eae5d6;
  --hb-panel: #f3eddf;
  --hb-reading: #f1e9e1;
  --hb-inset: #ddd3bd;
  --hb-ink: #1c1c1c;
  --hb-ink-warm: #2a2520;
  --hb-ink-muted: #5a4f42;
  --hb-ink-quiet: #8b7e6b;
  --hb-sage: #5c6a4a;
  --hb-sage-forest: #3d4d3a;
  --hb-cream-ink: #f3ede0;
  --hb-accent: #b0724c;
  --hb-accent-hover: #996142;
  --hb-border: rgba(127, 127, 127, 0.25);
  --hb-radius-sm: 4px;
  --hb-radius-md: 6px;
  --hb-radius-lg: 10px;
  --hb-font-display: 'PT Serif', Georgia, 'Times New Roman', serif;
  --hb-font-ui: 'Hanken Grotesk', system-ui, -apple-system, 'Segoe UI', sans-serif;
  --hb-font-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  --hb-shadow: 0 1px 2px rgba(0, 0, 0, 0.05), 0 6px 18px rgba(0, 0, 0, 0.06);
  --hb-measure: 42rem;
${groundTokens('light', '  ')}
}

@media (prefers-color-scheme: dark) {
  :root {
${groundTokens('dark', '    ')}
    --hb-canvas: #141517;
    --hb-panel: #1c1d20;
    --hb-reading: #1a1b1e;
    --hb-inset: #1f2124;
    --hb-ink: #f0f0f0;
    --hb-ink-warm: #ececec;
    --hb-ink-muted: #999999;
    --hb-ink-quiet: #808080;
    --hb-sage: #4d6149;
    --hb-accent: #c0875d;
    --hb-accent-hover: #d5a07a;
    --hb-shadow: 0 1px 2px rgba(0, 0, 0, 0.3), 0 6px 18px rgba(0, 0, 0, 0.36);
  }
}

*, *::before, *::after { box-sizing: border-box; }

body.hb {
  margin: 0;
  background: var(--hb-canvas);
  color: var(--hb-ink);
  font-family: var(--hb-font-ui);
  font-size: 1rem;
  line-height: 1.6;
  -webkit-font-smoothing: antialiased;
}

.hb a { color: var(--hb-accent); text-decoration: none; }
.hb a:hover { color: var(--hb-accent-hover); text-decoration: underline; }
.hb a:focus-visible {
  outline: 2px solid var(--hb-accent);
  outline-offset: 2px;
  border-radius: var(--hb-radius-sm);
}

/* Masthead — sage is a place, never a control. */
.hb-masthead {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0.5rem 1.5rem;
  padding: 0.85rem 1.5rem;
  background: var(--hb-sage);
  color: var(--hb-cream-ink);
}
.hb-brand {
  font-family: var(--hb-font-display);
  font-size: 1.15rem;
  font-weight: 700;
}

/* The product wordmark, back out to the surrounding site. Lowercase italic
   serif at PT Serif's natural 400 — the family ships only 400 and 700, so
   anything between synthesizes a weight. Set apart from the Handboek title
   by a hairline rule rather than by size. */
.hb-wordmark {
  font-family: var(--hb-font-display);
  font-style: italic;
  font-weight: 400;
  font-size: 1.15rem;
  text-transform: lowercase;
  padding-right: 0.6rem;
  margin-right: 0.1rem;
  border-right: 1px solid rgba(243, 237, 224, 0.35);
  opacity: 0.9;
}
.hb-wordmark:hover { opacity: 1; }
.hb-masthead a, .hb-masthead a:hover { color: var(--hb-cream-ink); }
.hb-areanav { display: flex; flex-wrap: wrap; gap: 0.25rem 1rem; font-size: 0.9rem; }
.hb-areanav a { opacity: 0.85; }
.hb-areanav a:hover, .hb-areanav a[aria-current='true'] { opacity: 1; }
.hb-areanav a[aria-current='true'] { text-decoration: underline; text-underline-offset: 4px; }

/* Three-column reading layout: nav, article, on-this-page.
   The third column is reserved even on the ~300 generated catalog articles
   that carry too few headings to warrant a list, so the article body holds
   the same position as you click between pages instead of jumping. */
.hb-layout {
  display: grid;
  grid-template-columns: 15rem minmax(0, 1fr) 13rem;
  gap: 2.5rem;
  align-items: start;
  max-width: 84rem;
  margin: 0 auto;
  padding: 2rem 1.5rem 4rem;
}

/* A sticky panel taller than the window pins its top and leaves the rest
   unreachable until the page ends, so each side panel is capped at the
   viewport and scrolls on its own. The left padding, cancelled by the
   negative margin, keeps the current-page marker (which sits 0.6rem
   outside the list) and focus rings inside the scroll box, which would
   otherwise clip them. */
.hb-sidebar, .hb-onthispage {
  position: sticky;
  top: 1.5rem;
  max-height: calc(100vh - 3rem);
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  margin-left: -0.6rem;
  padding: 0 0.25rem 1rem 0.6rem;
  font-size: 0.9rem;
}
.hb-sidebar section { margin-bottom: 1.5rem; }
.hb-sidebar h2, .hb-onthispage h2 {
  margin: 0 0 0.5rem;
  font-family: var(--hb-font-ui);
  font-size: 0.72rem;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--hb-ink-quiet);
}
.hb-sidebar h2 a { color: inherit; }
.hb-sidebar h2.hb-current { color: var(--hb-ink-warm); }
.hb-sidebar ul, .hb-onthispage ul { list-style: none; margin: 0; padding: 0; }
.hb-sidebar li { margin: 0.15rem 0; }
.hb-sidebar .hb-sidebar-subcategory { margin-top: 0.8rem; }
.hb-sidebar .hb-sidebar-subcategory:first-child { margin-top: 0; }
.hb-sidebar .hb-sidebar-subcategory-title {
  margin: 0 0 0.25rem;
  font-family: var(--hb-font-ui);
  font-size: 0.68rem;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--hb-ink-quiet);
}
.hb-sidebar .hb-sidebar-subcategory ul { padding-left: 0.45rem; }
.hb-sidebar a, .hb-onthispage a { color: var(--hb-ink-muted); }
.hb-sidebar a:hover, .hb-onthispage a:hover { color: var(--hb-accent); }
.hb-sidebar a.hb-current {
  color: var(--hb-accent);
  font-weight: 600;
  border-left: 2px solid var(--hb-accent);
  margin-left: -0.6rem;
  padding-left: 0.45rem;
}
.hb-onthispage li { margin: 0.2rem 0; }
.hb-onthispage .hb-h3 { padding-left: 0.75rem; font-size: 0.85rem; }
.hb-more { margin: 0.4rem 0 0; font-size: 0.85rem; }

.hb-breadcrumb { font-size: 0.85rem; color: var(--hb-ink-quiet); margin-bottom: 1rem; }
.hb-breadcrumb a { color: var(--hb-ink-muted); }
.hb-breadcrumb span { margin: 0 0.35rem; }

/* Article — the editorial register. Headings serif, everything else sans. */
.hb-article {
  max-width: var(--hb-measure);
  background: var(--hb-reading);
  border: 1px solid var(--hb-border);
  border-radius: var(--hb-radius-lg);
  box-shadow: var(--hb-shadow);
  padding: 2.5rem 2.75rem 3rem;
  color: var(--hb-ink-warm);
}
.hb-article h1, .hb-article h2, .hb-article h3,
.hb-article h4, .hb-article h5, .hb-article h6 {
  font-family: var(--hb-font-display);
  font-weight: 700;
  line-height: 1.25;
  color: var(--hb-ink-warm);
  margin: 2rem 0 0.75rem;
}
.hb-article a { font-family: var(--hb-font-ui); }
.hb-article h1 { font-size: 2rem; margin-top: 0; }
.hb-article h2 {
  font-size: 1.4rem;
  padding-bottom: 0.3rem;
  border-bottom: 1px solid var(--hb-border);
}
.hb-article h3 { font-size: 1.1rem; }
.hb-article p, .hb-article li { font-size: 1rem; }
.hb-article p { margin: 0 0 1rem; }
.hb-article ul, .hb-article ol { margin: 0 0 1rem; padding-left: 1.35rem; }
.hb-article li { margin: 0.3rem 0; }
.hb-article li > p { margin: 0; }
.hb-article img { max-width: 100%; height: auto; border-radius: var(--hb-radius-md); }
.hb-article hr { border: 0; border-top: 1px solid var(--hb-border); margin: 2rem 0; }
.hb-article blockquote {
  margin: 0 0 1rem;
  padding: 0.25rem 0 0.25rem 1rem;
  border-left: 3px solid var(--hb-accent);
  color: var(--hb-ink-muted);
}
.hb-article code {
  font-family: var(--hb-font-mono);
  font-size: 0.875em;
  background: var(--hb-inset);
  border-radius: var(--hb-radius-sm);
  padding: 0.1em 0.35em;
}
.hb-article pre {
  background: var(--hb-inset);
  border: 1px solid var(--hb-border);
  border-radius: var(--hb-radius-md);
  padding: 0.9rem 1.1rem;
  overflow-x: auto;
  margin: 0 0 1rem;
}
.hb-article pre code { background: none; padding: 0; font-size: 0.85rem; }

/* Wide content scrolls inside its own box; the page never scrolls sideways.
   The scroll lives on a wrapper, not on the table itself: display:block
   on a table makes it shrink-to-content and stop filling the column. */
.hb-table-scroll {
  overflow-x: auto;
  max-width: 100%;
  margin: 0 0 1.25rem;
}
/* A step down from body copy: the model scorecard puts eight columns of
   figures inside a 42rem reading measure, and at prose size the numbers get
   less room than the words around them. */
.hb-article table {
  border-collapse: collapse;
  width: 100%;
  font-size: 0.82rem;
  line-height: 1.45;
}
/* Prose cells wrap. Catalog tables pair a short name against a full sentence
   of description, so white-space:nowrap would push the description off the
   page and force a horizontal scroll to read every row.

   break-word, not anywhere: both keep an over-long token from spilling out
   of the table, but "anywhere" also lets the browser count a single
   character as a column's minimum width, so a squeezed table shreds its
   headings mid-word ("Rea" / "ds" / "at"). With break-word a column never
   narrows past its longest word, and the excess goes to the scroller. */
.hb-article th, .hb-article td {
  border: 1px solid var(--hb-border);
  padding: 0.4rem 0.45rem;
  text-align: left;
  vertical-align: top;
  overflow-wrap: break-word;
  min-width: 3rem;
}
.hb-article th { background: var(--hb-inset); font-weight: 600; }
/* Keep the leading label column from collapsing to one word per line while
   the description column takes the slack. */
.hb-article tbody td:first-child { min-width: 6rem; }

/* Sidecar data tables (handboek-data-tables.ts): a file the article links,
   drawn once by the squisq player in static mode and then handed to
   assets/data-table.js, which keeps a copy it can sort and filter. Hundreds
   of rows scroll inside a box with the header row (names, sort buttons,
   filter boxes) and the naming first column pinned, rather than pushing the
   rest of the article down a screen per dozen rows. The table takes its
   content's width (max-content), so these rows of figures read across on
   one line and the box scrolls sideways — unlike the catalog tables above,
   whose prose cells must wrap. */
.hb-data-table { margin: 0 0 1.5rem; }
/* Out of sight while the player draws. */
.hb-data-table-stage {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
}
/* Should the hand-off never happen, the player's own table stands, reset to
   sit in the article without a second heading. The player paints its theme
   background as an inline style, which only !important outranks. */
.hb-article .hb-data-table :is(.squisq-linear, .squisq-linear-content, .squisq-page-section, .squisq-page-section-inner) {
  background: none;
  color: inherit;
  font-family: var(--hb-font-ui);
  max-width: none;
  min-height: 0;
  margin: 0;
  padding: 0;
}
.hb-article .hb-data-table .squisq-linear { background: transparent !important; }
.hb-article .hb-data-table .squisq-page-table-title { display: none; }
.hb-article .hb-data-table :is(.hb-data-table-scroll, .squisq-page-table-scroll) {
  max-height: 70vh;
  overflow: auto;
  border: 1px solid var(--hb-border);
  border-radius: var(--hb-radius-md);
  background: var(--hb-panel);
  box-shadow: none;
}
.hb-data-table-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.4rem 1rem;
  margin: 0 0 0.5rem;
}
.hb-article .hb-data-table-status { margin: 0; font-size: 0.85rem; color: var(--hb-ink-muted); }
.hb-data-table-clear {
  font: inherit;
  font-size: 0.8rem;
  padding: 0.2rem 0.6rem;
  border: 1px solid var(--hb-border);
  border-radius: var(--hb-radius-sm);
  background: var(--hb-panel);
  color: var(--hb-ink);
  cursor: pointer;
}
.hb-data-table-clear:hover { border-color: var(--hb-accent); }
.hb-data-table-clear[hidden] { display: none; }
.hb-article .hb-data-table table {
  border-collapse: separate;
  border-spacing: 0;
  width: max-content;
  min-width: 100%;
  margin: 0;
  font-size: 0.78rem;
  line-height: 1.4;
  font-variant-numeric: tabular-nums;
}
.hb-article .hb-data-table tr { background: none; }
.hb-article .hb-data-table :is(th, td) {
  border: 0;
  border-bottom: 1px solid var(--hb-border);
  padding: 0.35rem 0.6rem;
  min-width: 0;
  color: var(--hb-ink);
}
.hb-article .hb-data-table thead th {
  position: sticky;
  top: 0;
  z-index: 3;
  background: var(--hb-inset);
  font-weight: 600;
  vertical-align: bottom;
}
/* The first column names the row, so it stays put while the figures scroll
   past it; its header cell is pinned both ways and sits above the rest. */
.hb-article .hb-data-table td:first-child {
  position: sticky;
  left: 0;
  z-index: 1;
  background: var(--hb-panel);
  font-weight: 600;
}
.hb-article .hb-data-table thead th:first-child { left: 0; z-index: 4; }
.hb-article .hb-data-table tbody tr:hover td { background: var(--hb-reading); }
/* A heading row per group (the scorecard's rounds). Its cell spans the whole
   table, so the label itself is pinned to stay readable while it scrolls. */
.hb-article .hb-data-table .hb-data-table-group th {
  padding: 0.55rem 0.6rem 0.3rem;
  background: var(--hb-reading);
  color: var(--hb-ink-muted);
  font-weight: 600;
  text-align: left;
}
.hb-data-table-group-label { position: sticky; left: 0.6rem; }
.hb-data-table-sort {
  display: block;
  width: 100%;
  margin: 0;
  padding: 0;
  border: 0;
  background: none;
  font: inherit;
  font-weight: 600;
  color: inherit;
  text-align: inherit;
  cursor: pointer;
}
.hb-data-table-sort:hover { color: var(--hb-accent); }
.hb-data-table-sort::after { content: ' ↕'; opacity: 0.35; }
th[aria-sort='ascending'] .hb-data-table-sort::after { content: ' ↑'; opacity: 1; }
th[aria-sort='descending'] .hb-data-table-sort::after { content: ' ↓'; opacity: 1; }
.hb-data-table-filter {
  display: block;
  box-sizing: border-box;
  width: 100%;
  min-width: 5.5rem;
  margin: 0.3rem 0 0;
  padding: 0.15rem 0.35rem;
  border: 1px solid var(--hb-border);
  border-radius: var(--hb-radius-sm);
  background: var(--hb-panel);
  color: var(--hb-ink);
  font: inherit;
  font-size: 0.75rem;
  font-weight: 400;
}
.hb-data-table-filter:focus { outline: 2px solid var(--hb-accent); outline-offset: -1px; }

/* Model comparison charts under the scorecard table, one squisq canvas per
   measure. The player measures the canvas box to size the chart, so the box
   itself carries no padding or border; its frame does. */
.hb-compare { margin: 1.25rem 0 0; }
.hb-compare[hidden] { display: none; }
.hb-compare-head {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  justify-content: space-between;
  gap: 0.5rem 1rem;
  margin: 0 0 0.75rem;
}
.hb-article .hb-compare-lead {
  flex: 1 1 18rem;
  margin: 0;
  font-size: 0.9rem;
  color: var(--hb-ink-muted);
}
.hb-compare-field { display: flex; flex-direction: column; gap: 0.25rem; flex: 0 1 14rem; }
.hb-compare-chart {
  margin: 0 0 1rem;
  padding: 0.65rem 0.75rem 0.5rem;
  background: var(--hb-panel);
  border: 1px solid var(--hb-border);
  border-radius: var(--hb-radius-md);
}
.hb-compare-title {
  margin: 0 0 0.35rem;
  font-family: var(--hb-font-display);
  font-size: 0.95rem;
  font-weight: 700;
  color: var(--hb-ink-warm);
}
.hb-compare-unit {
  margin-left: 0.5rem;
  font-family: var(--hb-font-ui);
  font-size: 0.8rem;
  font-weight: 400;
  color: var(--hb-ink-muted);
}
.hb-compare-canvas { width: 100%; overflow: hidden; }
.hb-article .hb-compare-note { font-size: 0.82rem; color: var(--hb-ink-muted); margin: 0; }
/* The table's download link, under the table and its charts. */
.hb-data-table-foot { margin: 1rem 0 0; }
.hb-article .hb-data-table-foot p { font-size: 0.9rem; color: var(--hb-ink-muted); margin: 0; }

/* The scorecard dashboard: pickers, the all-results table, and its charts,
   gathered by assets/data-table.js under one square key that gives them the
   whole window and gives it back (Esc does too). Maximized, the page behind
   is held still, the table's scroll box takes most of the window's height,
   and the charts sit two abreast once there is room. */
.hb-board-tools {
  display: flex;
  justify-content: flex-end;
  margin: 0 0 0.4rem;
  pointer-events: none;
}
.hb-board-toggle {
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 2rem;
  height: 2rem;
  padding: 0;
  border: 1px solid var(--hb-border);
  border-radius: var(--hb-radius-md);
  background: var(--hb-panel);
  color: var(--hb-ink-muted);
  cursor: pointer;
}
.hb-board-toggle:hover { color: var(--hb-accent); border-color: var(--hb-accent); }
.hb-board-toggle:focus-visible { outline: 2px solid var(--hb-accent); outline-offset: 2px; }
.hb-board-toggle svg {
  width: 1rem;
  height: 1rem;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.7;
  stroke-linecap: round;
  stroke-linejoin: round;
}
html.hb-board-open { overflow: hidden; }
.hb-board.hb-board-max {
  position: fixed;
  inset: 0;
  z-index: 100;
  overflow: auto;
  overscroll-behavior: contain;
  padding: 0.75rem 1.5rem 2rem;
  background: var(--hb-reading);
}
/* Floats at the top while the charts scroll under it. */
.hb-board-max .hb-board-tools { position: sticky; top: 0; z-index: 5; }
.hb-article .hb-board-max .hb-data-table-scroll { max-height: calc(100vh - 11rem); }
.hb-board-max .hb-compare:not([hidden]) {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 30rem), 1fr));
  gap: 1rem;
  align-items: start;
}
.hb-board-max :is(.hb-compare-head, .hb-compare-note) { grid-column: 1 / -1; }
.hb-board-max .hb-compare-head { margin: 0; }
.hb-board-max .hb-compare-chart { margin: 0; }

/* Model scorecard.

   The stack of test rounds is complete in the markup; assets/scorecard.js
   narrows it. Everything here has to read correctly before that script runs
   and after it hides most of the page, so the rounds are self-describing
   panels rather than a run of headings, and the control bar reserves its own
   height instead of appearing under the reader's first paragraph. */
.hb-scorecard { margin: 0 0 1.5rem; }
.hb-scorecard [hidden] { display: none !important; }
.hb-scorecard-controls:empty { display: none; }
.hb-scorecard-controlbar {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 0.6rem;
  padding: 0.8rem 0.9rem;
  background: var(--hb-inset);
  border: 1px solid var(--hb-border);
  border-radius: var(--hb-radius-lg);
}
.hb-scorecard-field {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  min-width: 0;
  /* Grows to share a row, but never to the whole bar: the round picker wraps
     onto its own line inside the reading measure, and a full-width control
     there reads as a search field rather than as one key of four. */
  flex: 1 1 9rem;
  max-width: 14rem;
}
.hb-scorecard-field-label {
  font-family: var(--hb-font-ui);
  font-size: 0.72rem;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--hb-ink-muted);
}
/* Keys, not capsules: --radius-md inside a --radius-lg tray, matching the
   app's choice-control recipe in docs/ux.md. */
.hb-scorecard-select {
  font-family: var(--hb-font-ui);
  font-size: 0.9rem;
  color: var(--hb-ink-warm);
  background: var(--hb-panel);
  border: 1px solid var(--hb-border);
  border-radius: var(--hb-radius-md);
  padding: 0.35rem 0.5rem;
  max-width: 100%;
}
.hb-scorecard-select:hover { border-color: var(--hb-ink-quiet); }
.hb-scorecard-reset {
  font-family: var(--hb-font-ui);
  font-size: 0.85rem;
  color: var(--hb-ink-warm);
  background: var(--hb-panel);
  border: 1px solid var(--hb-border);
  border-radius: var(--hb-radius-md);
  padding: 0.4rem 0.7rem;
  cursor: pointer;
}
.hb-scorecard-reset:hover { color: var(--hb-accent); border-color: var(--hb-accent); }
.hb-scorecard-status {
  font-family: var(--hb-font-ui);
  font-size: 0.85rem;
  color: var(--hb-ink-muted);
  margin: 0.55rem 0 0;
}
/* On the site the round count sits on the list of rounds it counts. */
.hb-article .hb-scorecard-runs-title + .hb-scorecard-status { margin: -0.2rem 0 0.35rem; }
.hb-scorecard-round { margin: 1.75rem 0 0; }
/* On the site each round is a line in a list, linking to its own page; the
   page itself opens straight into the stamp under its title. */
.hb-article .hb-scorecard-runs-title { font-size: 1.05rem; margin: 1.5rem 0 0.5rem; }
.hb-article .hb-scorecard-runs { list-style: none; margin: 0 0 1.5rem; padding: 0; }
.hb-scorecard-round.hb-scorecard-run {
  margin: 0;
  padding: 0.55rem 0;
  border-bottom: 1px solid var(--hb-border);
}
.hb-scorecard-run-link { font-weight: 600; }
.hb-scorecard-run-meta {
  display: block;
  margin-top: 0.15rem;
  font-size: 0.82rem;
  color: var(--hb-ink-muted);
}
.hb-scorecard-round.hb-scorecard-round-page { margin-top: 0.5rem; }
.hb-article .hb-scorecard-round-title { font-size: 1.1rem; margin-top: 0; }
.hb-article .hb-scorecard-suite-title { font-size: 0.95rem; margin: 1.25rem 0 0.5rem; }
.hb-scorecard-stamp { font-size: 0.85rem; margin: 0 0 0.75rem; }
.hb-article .hb-scorecard-withheld,
.hb-article .hb-scorecard-memory-note,
.hb-article .hb-scorecard-taskcount {
  font-size: 0.82rem;
  color: var(--hb-ink-muted);
  margin: 0 0 0.75rem;
}

.hb-watch { max-width: var(--hb-measure); margin: 1.25rem 0 0; font-size: 0.9rem; }

/* A project type's page demo, framed like a window onto the room. */
.hb-demo-frame {
  border: 1px solid var(--hb-border);
  border-radius: var(--hb-radius-lg);
  background: var(--hb-panel);
  box-shadow: var(--hb-shadow);
  padding: 6px;
}
.hb-demo-frame iframe {
  display: block;
  width: 100%;
  height: 34rem;
  border: 0;
  border-radius: var(--hb-radius-md);
  background: #fff;
}
.hb-demo-open { font-size: 0.9rem; }

/* "Run this in Gezel": a gezel:// link under a craftbook's or app's title.
   Hidden until open-in-gezel.js shows it, on computers only. */
.hb-open { margin: 0 0 1.5rem; }
.open-in-gezel { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 0.5rem 0.9rem; }
.open-in-gezel[hidden], .hb-open-note[hidden] { display: none; }
.hb-open-button {
  display: inline-flex;
  align-items: center;
  min-height: 40px;
  padding: 0 1rem;
  border-radius: var(--hb-radius-sm);
  background: var(--hb-accent);
  color: #fff;
  font-family: var(--hb-font-ui);
  font-weight: 600;
  text-decoration: none;
}
.hb-open-button:hover { background: var(--hb-accent-hover); color: #fff; }
.hb-open-note { flex-basis: 100%; font-size: 0.86rem; color: var(--hb-ink-muted); }

/* Craftbook marks: one under each craftbook's title, and a gallery shelf.
   Marks are transparent cut-outs, so the image's own background is the
   colored paper the app paints behind them, picked by data-ground. Cream
   stays as the fallback for a mark that names no ground. */
${groundRules}
.hb-craftbook-art {
  display: block;
  width: 160px;
  height: 160px;
  margin: 0 0 1.25rem;
  border-radius: var(--hb-radius-md);
  background: var(--hb-mark-ground, #e8dec7);
}
.hb-article .hb-gallery {
  list-style: none;
  margin: 0 0 2rem;
  padding: 0;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(11rem, 1fr));
  gap: 0.75rem;
}
.hb-article .hb-gallery li { margin: 0; font-size: inherit; }
.hb-gallery a {
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
  height: 100%;
  padding: 0.75rem;
  border: 1px solid var(--hb-border);
  border-radius: var(--hb-radius-lg);
  background: var(--hb-panel);
  color: var(--hb-ink);
  text-decoration: none;
  box-shadow: var(--hb-shadow);
}
.hb-gallery a:hover { border-color: var(--hb-accent); }
.hb-gallery img {
  width: 96px;
  height: 96px;
  border-radius: var(--hb-radius-md);
  background: var(--hb-mark-ground, #e8dec7);
}
.hb-gallery-title { font-family: var(--hb-font-display); font-weight: 700; color: var(--hb-sage); }
.hb-gallery-summary { font-size: 0.85rem; line-height: 1.4; color: var(--hb-ink-muted); }

/* Home */
.hb-home-main { max-width: 62rem; margin: 0 auto; padding: 3rem 1.5rem 4rem; }
.hb-hero { max-width: var(--hb-measure); margin-bottom: 3rem; }
.hb-hero h1 {
  font-family: var(--hb-font-display);
  font-size: 2.6rem;
  line-height: 1.15;
  margin: 0 0 1rem;
  color: var(--hb-sage-forest);
}
@media (prefers-color-scheme: dark) {
  .hb-hero h1 { color: var(--hb-ink-warm); }
}
.hb-lede { font-size: 1.15rem; line-height: 1.6; color: var(--hb-ink-muted); margin: 0; }

.hb-home h2 {
  font-family: var(--hb-font-display);
  font-size: 1.3rem;
  margin: 0 0 0.75rem;
  color: var(--hb-ink-warm);
}
.hb-home h2 a { color: inherit; }
.hb-home h2 a:hover { color: var(--hb-accent); }

.hb-cards { list-style: none; margin: 0 0 3rem; padding: 0; display: grid; gap: 0.75rem;
  grid-template-columns: repeat(auto-fit, minmax(15rem, 1fr)); }
.hb-cards a {
  display: block;
  height: 100%;
  padding: 1rem 1.1rem;
  background: var(--hb-panel);
  border: 1px solid var(--hb-border);
  border-radius: var(--hb-radius-lg);
  box-shadow: var(--hb-shadow);
  color: var(--hb-ink-warm);
  text-decoration: none;
}
.hb-cards a:hover { border-color: var(--hb-accent); text-decoration: none; }
.hb-card-title { display: block; font-weight: 600; margin-bottom: 0.25rem; }
.hb-card-summary { display: block; font-size: 0.9rem; color: var(--hb-ink-muted); }

.hb-areas { display: grid; gap: 2rem; grid-template-columns: repeat(auto-fit, minmax(17rem, 1fr)); }
.hb-area-blurb { color: var(--hb-ink-muted); margin: 0 0 0.6rem; font-size: 0.95rem; }
.hb-arealist { list-style: none; margin: 0 0 0.5rem; padding: 0; font-size: 0.95rem; }
.hb-arealist li { margin: 0.2rem 0; }

.hb-footer {
  border-top: 1px solid var(--hb-border);
  padding: 1.5rem;
  text-align: center;
  font-size: 0.85rem;
  color: var(--hb-ink-quiet);
}
.hb-footer p { margin: 0; }

@media (max-width: 68rem) {
  .hb-layout { grid-template-columns: 13rem minmax(0, 1fr); }
  .hb-onthispage { display: none; }
}
@media (max-width: 48rem) {
  .hb-layout { grid-template-columns: minmax(0, 1fr); gap: 1.5rem; padding: 1.25rem 1rem 3rem; }
  .hb-sidebar { position: static; max-height: none; overflow: visible; }
  .hb-article { padding: 1.5rem 1.25rem 2rem; }
  .hb-hero h1 { font-size: 2rem; }
}
`;

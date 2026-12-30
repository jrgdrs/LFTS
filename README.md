# Libre Fonts Type Specimen 2026

Two printed volumes of the Google Fonts catalogue: every family that carries the
`latin extended` set, one entry after another, black on white.

**Volume one — Sans Serif**: 642 families, 4164 cuts, 459 sheets of entries.
**Volume two — Serif, Display, Handwriting, Monospace**: 286 + 358 + 197 + 48
families, 2978 cuts, 458 sheets. Together 1531 families, 7142 cuts, 936 sheets,
468 printed pages per volume.

This repository holds everything the two books are made of: the catalogue data,
the builder, the toolchain, the assets that cannot be derived from the catalogue,
the audit tools, the finished files as they went to the printer, and the
marketing page under [`pages/`](pages/) that is served as a static site.

Nothing in the books is redrawn and nothing is guessed. Every figure on a sheet —
coverage, cuts, cap height, x-height, ascender, descender, OpenType features —
is measured from the font binary itself. The sheets are set from the fonts as
they were published, and every family keeps the licence it was published under.

---

## 1. The pipeline

```mermaid
flowchart TD
    GF["google/fonts<br/>METADATA.pb per family"] --> CAT
    API["Google Fonts catalogue<br/>(families, categories, repositories)"] --> CAT
    POP["popularity list<br/>(rank, views)"] --> CAT
    CAT["metadata/families.json<br/>one record per family:<br/>class, cuts, licence, repository"] --> PLAN

    PLAN["chapters<br/>Sans Serif · Serif · Display<br/>Handwriting · Monospace"] --> SHEET

    subgraph SHEET["one sheet of the book — 7 × 10 in"]
        S1["strip: year, designer"] --> S2["band: family name"]
        S2 --> S3["character set of the master cut<br/>at 9.6 pt measured cap height"]
        S3 --> S4["every cut as running text<br/>upright and italic, legend and Lorem"]
        S4 --> S5["coverage, metrics, features, licence"]
        S5 --> S6["5 mm clear space ·<br/>run-on to the next sheet if the entry is taller"]
    end

    SHEET --> RULE{"letters drawn from<br/>hundreds of contours?"}
    RULE -->|no| HTML["sheet as type"]
    RULE -->|yes| RASTER["draw the block in the browser<br/>at 600 dpi → 1 bit DeviceGray picture<br/>placed on the text's exact measure"]
    RASTER --> HTML

    HTML --> PRINT["Chrome print → 7 parts per chapter → merge<br/>with pdf-lib"]
    PRINT --> CHPDF["chapter PDF + chapter HTML"]
    CHPDF --> FRONT["front matter<br/>half title · blank · title page · imprint · preface"]
    CHPDF --> BIND["bind the two volumes<br/>chapters in the order of the register slots"]
    FRONT --> BIND
    BIND --> BOOK["book PDF 468 pages<br/>blank sheets to divide by four"]
    BIND --> BW["--bw: every fill and stroke rewritten<br/>as DeviceGray for the monochrome twin"]
    BOOK --> COVER["cover sheets<br/>back, spine, front · CMYK ground drawn in PDF"]
    BW --> AUDIT
    BOOK --> AUDIT["tools/audit: pages, images, alpha,<br/>colour operators, Type3 load, fonts"]
    COVER --> AUDIT
    AUDIT --> KDP["Amazon KDP"]
    BOOK --> VIEWS["--views: the volumes as CSS 3D<br/>→ PNG simulations"]
    VIEWS --> SITE["pages/ — the static site"]
    COVER --> SITE
    AUDIT --> SITE
```

The same pipeline as commands, in the order it is run:

```bash
npm install
node tools/metadata.mjs                      # 1  catalogue and METADATA.pb → metadata/
node latin-ext/build.mjs --plan              # 2  how the catalogue falls into chapters
node latin-ext/build.mjs --all               # 3  five chapters: sheets → HTML → raster → PDF
node latin-ext/build.mjs --front             # 4  the two front matters
node latin-ext/build.mjs --books --bw        # 5  the two volumes and their monochrome twins
node latin-ext/build.mjs --covers            # 6  the two cover sheets
node latin-ext/build.mjs --views             # 7  the simulations for the site
node tools/excerpts.mjs                      # 8  the two previews → pages/preview-*.pdf
node tools/audit/kdp-audit.mjs dist/libre-fonts-type-specimen-2026-sans-serif.bw.pdf
node tools/audit/kdp-colour.mjs dist/libre-fonts-type-specimen-2026-sans-serif.bw.pdf
node tools/audit/kdp-type3.mjs  dist/libre-fonts-type-specimen-2026-sans-serif.bw.pdf
```

Steps 3 to 6 account for the volume of the work; step 3 is the only expensive
one. Everything the network provides — the catalogue, the `METADATA.pb` corpus,
the web fonts, the Google Sans title face, the Inter legend face — is cached
under `build/` after the first run, and every cache is content-addressed, so a
second run of the same catalogue renders nothing again.

---

## 2. The software modules

| Module | What it is for |
|---|---|
| `latin-ext/build.mjs` | The builder of the two books. Chapters, sheets, the picture rule, printing, binding, front matter, covers, monochrome twins, simulations. Every other module here serves it. |
| `tools/metadata.mjs` | Replicates the Google Fonts metadata: the catalogue export, the popularity list, and the `METADATA.pb` of every family from `google/fonts`. This is what makes the books repeatable a year later: the catalogue moves, the script does not. |
| `tools/lib/googlefonts.mjs` | Reads `METADATA.pb` (families, cuts, styles, axes, filenames, licences) and fetches over HTTPS with retries — the catalogue, the `METADATA.pb` files, the web-font CSS and the font files. |
| `tools/lib/pdf.mjs` | Drives Chrome: prints an HTML page to PDF (`printToPdf`), takes a PNG of a page (`screenshotPng`), and reads back what a PDF contains (`pdfInfo`). This is the only place a browser is used for printing a page. |
| `tools/lib/hb.mjs` | HarfBuzz through WebAssembly: shapes a string in a font and measures it, and detects the OpenType features a face really has by shaping a sample with and without each feature. This is where the metrics on a sheet come from. |
| `tools/lib/analytics.mjs`, `metadata/analytics.json` | The popularity list — rank, views, change — that gives the catalogue its order. `pool()` is the concurrency helper the builder runs its fonts through. |
| `tools/lib/design.mjs` | The page geometry and the HTML escaping the sheets are built with. |
| `tools/lib/cli.mjs` | Flag parsing for every entry point (`--chapter`, `--all`, `--books`, `--bw`, `--front`, `--covers`, `--views`, `--plan`, `--raster-min`, `--raster-weight`, …). |
| `tools/lib/spread.mjs`, `leftpage.mjs`, `diagram.mjs`, `analysis.mjs`, `build.mjs`, `tools/build-book.mjs`, `build-spread.mjs`, `print-pdf.mjs`, `publish.mjs` | The earlier work of this project: the single-spread specimen (one opened double page per family, 14 × 10 in, with metrics diagram and feature samples) and the year books. They share the metadata and the PDF machinery with the two volumes and are kept so the same catalogue can be set in that form again. |
| `tools/svg-to-eps.mjs` | Converts an outline from SVG to EPS, one SVG unit to one point — used for the print preparation of the house's own shapes. |
| `tools/excerpts.mjs` | Cuts the site's two previews out of the bound volumes in `dist/` — four pages each, cropped to the trimmed sheet, written to `pages/preview-*.pdf`. |
| `tools/audit/*.mjs` | The checks that stand between a build and an upload: page count and rotation, image filters, bit depth and colour space, soft masks and alpha, colour operators, Type3 glyph procedures and their inflated weight, embedded versus missing fonts, and the largest streams in the file. |
| `assets/Empty-Regular.ttf` | The empty face (`Leer`). It stands at the end of every font stack, so a character a family does not have stays empty instead of being drawn in a fallback face. |
| `build/meta-font/`, `build/google-sans/` | The two faces the *books* are set in around the specimens: Inter (the legend, the strips, the imprint) and Google Sans (the title pages and the covers). They are fetched once and kept here so a rebuild works offline. |
| `pages/` | The marketing page, a static site (HTML, CSS, self-hosted woff2, no JavaScript). |

---

## 3. What went wrong, and what fixed it

Everything below was found while making these books, and every one of them is
answered in the code of this repository.

| # | Symptom | Root cause | Fix |
|---|---|---|---|
| 1 | Times letterforms and wrong sizes appeared among the specimen characters; some blocks stood empty | When a family's subset has no glyph for a character, the browser draws it in a fallback face — Times — at a size of its own choosing | `assets/Empty-Regular.ttf` is declared as the last family of every font stack (`'Meta', 'Leer'`), with `font-display: block`. A character the family lacks now stays empty; the sheet shows the family's coverage, not the browser's |
| 2 | Sheets whose letters are drawn from hundreds of contours put an immense drawing load on a print processor | On the outline route every glyph is inlined as a Type3 procedure: 77266 procedures over the book, 117.1 MB inflated, up to 35 KB for a single glyph | Such families are drawn as pictures: the character set and each running text are rendered by the same browser at 600 dpi on the text's exact measure and placed as one bit DeviceGray, Flate. 218 sheets in the Display chapter; the strip, band, legend and coverage block stay type |
| 3 | The first picture rule caught the wrong families in both directions: repetitive faces stayed type, and families whose glyphs are all distinct became pictures without benefit | A single size threshold cannot separate the two cases, and the *compressed* weight is blind: a pixel face presses to a tenth of itself in woff2 | The rule uses two measures of the *uncompressed* subset — more than 40 KB **and** more than 400 bytes per glyph of outline — and both are flags (`--raster-min`, `--raster-weight`). An ordinary latin cut sits near 100 bytes per glyph, a pixel or patterned face between 400 and 6000. `--plan` prints which families would be drawn before anything is rendered |
| 4 | The pictures themselves were wrong: fallback letterforms, cut-off lines, empty blocks | The page that was rendered carried only the block's inner markup — no `.cut` wrapper, no family `@font-face` rules, no `padding-bottom` — so the block fell back to the browser's default face and size | The raster page is built with the wrapper, the `.cut` rules and the family faces, exactly as the sheet has them |
| 5 | Pictures sat displaced in the sheet, the head of a block was cut off | The image was placed at the *pixel* size of the render window instead of the *point* size of the block | The image is placed at the block's own point measure. Verified against the browser: the computed height of a block matches the box the browser renders to within 0.013 pt |
| 6 | A single volume would have exceeded the 828-page limit Amazon KDP allows for a paperback | 1531 families come to 936 sheets — more than the limit, and an imposition also wants the page count divisible by four | The work is bound as two volumes of 468 pages each; blank sheets fill the end of each book and every chapter begins on a right-hand page |
| 7 | A black-and-white interior still carried colour operators, which slows the print pipeline and draws warnings from the printer | The pages hold RGB fill and stroke operators even where the colour is black | `--books --bw` rewrites every fill and stroke in the interior as DeviceGray (`0.299 r + 0.587 g + 0.114 b`): 21385 `rg`/`RG` pairs become `g`/`G` in the volume measured. The pictures, the type and every number stay untouched |
| 8 | The cover ground must be device CMYK, which a browser cannot produce | CSS has no CMYK; a screen ground would be converted from RGB by the printer | The ground is drawn in PDF (`cmyk(0.7, 0, 0, 1)`), not in the page. The HTML stays a preview; the file the printer gets carries the CMYK fill |
| 9 | Trimming can run a little off at the outer edge | A thumb index flush with the trimmed edge would lose depth if the trim moved | The index bar carries a second element that runs onto the untrimmed edge, so the bar keeps its full 5 mm |
| 10 | The back cover must keep the barcode area free | KDP prints its own barcode there | 6.35 mm to the edges of the back cover stay clear of type and ground |
| 11 | A family taller than the type area cannot be cut off, and a family that fits only barely would leave a sheet almost empty | Entries are of very different lengths: 1 to more than 40 cut rows | A family runs on: the remaining cut rows continue on the next sheet with strip and band repeated. A family only starts on a fresh sheet when more than a third of it is free; below that it moves on whole, so no entry begins as a stub |
| 12 | 28 of 1969 families in the list produce nothing | 9 icon fonts (not specimens), 14 script-only families (no Latin letters), 5 "Edu … Hand" variants whose directory in `google/fonts` could not be resolved because the catalogue name and the repository name differ | They are recorded with their reason in `latin-ext/out/manifest.json` instead of failing the build or disappearing silently |
| 13 | Rebuilding one chapter took hours, and a second run repeated all of it | Every font subset and every picture was recomputed from scratch | Both caches are content-addressed over the block, the faces, the measure and the resolution (`build/subsets`, `build/raster`). A rebuild of the Display chapter after the fix took 3:18 instead of about two hours |
| 14 | Two books built at once filled the disk and every core; a parallel print run stopped with the disk full | Each volume merges 468 pages and prints in parts; the raster pass keeps one core busy for hours | The book builds are sequenced, the chapters may still be printed in parallel, and the caches are pruned. The raster pass is the one slow step and is now bounded by the picture rule instead of the whole catalogue |
| 15 | Chrome processes accumulated over a long run, and some were still alive hours later | Printing, rasterising and measuring each start a browser; a killed shell leaves its children | The runs are staged, stale browsers are killed by command pattern, and a chapter is printed in parts (7 per chapter) that are merged afterwards — a crash costs one part, not the book |
| 16 | There was no way to tell whether a picture really stands where the text stood | Measuring a page from a PDF tells nothing about the intended box | A box probe: the browser's own `getBoundingClientRect` for a text block against the height the builder computes. The two agree to 0.013 pt; separately, sheets of the picture and the text version of the same page were rendered and compared side by side — identical, except that the glyphs are images |
| 17 | Superseded experimental files sat beside the products (`.sw2.pdf`, `.sw2ef.pdf`, 91 MB each) | Runs from the grayscale work left their intermediates in the output directory | Only the products are kept in `dist/`; the intermediates are regenerated by the build and are not part of the repository |
| 18 | The audit scripts only ran on the machine they were written on | `tools/audit/*.mjs` resolved `pdf-lib` through an absolute path into the author's working copy of the parent project | `createRequire(new URL('../../package.json', import.meta.url))`: every path is resolved from the file that uses it, so the repository runs on its own |

### Found earlier, while the first version of these sheets was made

The rows above come from the session that produced the files in `dist/`. The
rows below come from the earlier sessions of this project, in which the sheet
was designed; between the two, the table is the whole defect history of the
book. The wording in brackets is the instruction that caused each fix.

| # | Symptom | Root cause | Fix |
|---|---|---|---|
| 18 | Chrome wrote a **0-byte PDF** for a whole chapter | 21 MB of HTML with 1523 font subsets in one print job is more than the headless browser will finish writing | A chapter is printed in parts (24 sheets, about 4.5 MB each) and merged with pdf-lib. A part that comes back empty raises instead of being left as a 0-byte file — the same part scheme the picture pass uses |
| 19 | The disk filled up twice, once while writing `manifest.json` (`ENOSPC`) | The font cache grew to 330 MB while a chapter with 1500 subsets was loaded, and two sizes of the same book stood side by side | Fonts are loaded, subset and deleted family by family, so a chapter keeps the space of a handful of files; the caches are pruned; manifest and book are written to a temporary name and renamed — a full disk cannot leave a broken file |
| 20 | A run died with `ENOENT` right after the loader had been changed | The chapter title read its font out of the cache *after* the loader had already deleted the family's files | The title's subset is cut in the same pass, from memory |
| 21 | Descenders were cut off at the foot of a sheet (seen on `Zen Antique Soft`) | The block ended at the foot of the type area with no room for the descender of the face itself | Every character set and every running text carries a descender room measured from the cut, and the last row of a sheet reserves it |
| 22 | Crop marks stood on the sheet | An early version carried pass marks in the bleed | No marks. The sheet is 7.118 × 10.236 in untrimmed around a 7 × 10 in trim: 3 mm of bleed at the outer edge, head and foot, and none at the spine — a bleed at the spine would only be trimmed away |
| 23 | The binding eats into the inner margin | The gutter allowance has to hold on both sides of a spread, and mirrored | 12 mm extra at the spine on **both** pages, and no part of the setting reaches into that strip |
| 24 | What a face contains was reported as one long line | — | The block closes with three lines: `Coverage:`, `Metrics:` (characters, UPM, ascender/descender/gap) and `Features:` — the last only where the face has any |
| 25 | Chapter title page, blank leaf and running head | They were in the first version | Removed. Every sheet carries entries only; the chapter name lives in the thumb index alone. This grew the type area from 615 to 635 pt |
| 26 | Italic cuts were missing from the book | The first plan of the entries read only the upright cuts | `cutsOf` collects upright and italic and sorts by weight with upright before italic (Regular, Italic, Bold, Bold Italic) |
| 27 | The band with the family name and the space beneath it | First version was set too tight and the name was not always bold | The name is always semibold, the band carries 2 pt of padding at the left and 3 pt below, and 1 mm separates the band from the character set |

### Open

- Volume two is bound and printed; its Amazon listing is not up yet (the series
  shows one book).
- `Bitcount Grid Double` keeps its **character set** as type while its running
  texts are pictures: its outlines are already small (about 100 bytes per glyph
  uncompressed), so the picture rule leaves the block alone. This is the intended
  behaviour of the rule, not an oversight.
- The raster step is single-threaded per chapter. A full rebuild of all five
  chapters from an empty cache is a matter of hours, most of it rasterising.

---

## 4. Rebuilding it for a later edition

The scripts read the catalogue, not a fixed list, so a rebuild in a later year
follows the catalogue as it then stands: families that were added since are set,
families that were removed disappear, licences and designers come along with the
metadata.

```bash
git clone https://github.com/jrgdrs/LFTS && cd LFTS
npm install

node tools/metadata.mjs            # refreshes metadata/ from google/fonts (network)
node latin-ext/build.mjs --plan    # prints the fall of the catalogue into chapters
node latin-ext/build.mjs --all     # the five chapters (HTML + PDF, picture rule applied)
node latin-ext/build.mjs --front
node latin-ext/build.mjs --books --bw
node latin-ext/build.mjs --covers
node latin-ext/build.mjs --views
node tools/excerpts.mjs            # the site's previews, cut from dist/
```

Then check the files before they are uploaded:

```bash
node tools/audit/kdp-audit.mjs  out/libre-fonts-type-specimen-2026-*.bw.pdf   # pages, images, alpha, fonts
node tools/audit/kdp-colour.mjs out/libre-fonts-type-specimen-2026-*.bw.pdf   # colour operators (expect g/G only)
node tools/audit/kdp-type3.mjs  out/libre-fonts-type-specimen-2026-*.bw.pdf   # glyph procedures and their weight
node tools/audit/kdp-fonts.mjs  out/libre-fonts-type-specimen-2026-*.bw.pdf   # embedded fonts, missing ones
```

What to set for a new edition: the year in the book titles and the edition date
in `latin-ext/build.mjs` (`BOOKS`, `EDITION_DATE`). Everything else follows the
catalogue. The numbers on the marketing page — families, cuts, sheets, pages —
come from `latin-ext/out/manifest.json` and have to be carried over by hand.

The build needs Node.js 20 or newer, Google Chrome, and — for the first run —
network access. `gs`, `sips` or any PDF rasteriser is only needed if the site
images are to be regenerated.

---

## 5. What is in this repository

```
LFTS/
├── README.md                   this file
├── LICENSE                     MIT for the scripts, the sheets and the layout
├── package.json                the three runtime dependencies
├── latin-ext/
│   └── build.mjs               the builder of the two books
├── tools/
│   ├── metadata.mjs            catalogue replication
│   ├── build-book.mjs          the earlier single-spread book
│   ├── build-spread.mjs        one spread
│   ├── print-pdf.mjs           reprint PDFs from existing pages
│   ├── publish.mjs             year books
│   ├── svg-to-eps.mjs          outlines for print
│   ├── lib/                    googlefonts, hb, pdf, design, analytics, cli, …
│   └── audit/                  the KDP checks (pages, colour, Type3, fonts, streams)
├── metadata/
│   ├── families.json           one record per family: class, cuts, licence, repository
│   ├── google-fonts.json       the catalogue export
│   ├── analytics.json          the popularity list
│   └── metadata-pb/            the METADATA.pb of every family from google/fonts
├── assets/Empty-Regular.ttf    the empty face
├── build/                      caches (subsets, pictures) — generated
├── dist/                       the products, as they went to the printer
│   ├── …-sans-serif.pdf                     volume one
│   ├── …-sans-serif.bw.pdf                  volume one, monochrome interior
│   ├── …-serif-display-handwriting-monospace.pdf
│   ├── …-serif-display-handwriting-monospace.bw.pdf
│   ├── …-front.pdf                          the two front matters
│   └── …-cover.pdf, …-cover.cmyk.pdf        the two covers
└── pages/                      the static site (see below)
```

The chapter files (`sans-serif.html`, `serif.pdf`, …) and the simulations are
written to `out/` and are not part of the repository — they are regenerated by
the build.

`dist/` holds the finished books: 468 pages each, 7.12 × 10.24 in, 69.6 to 74.2
MB per file, every family's specimen drawn either as type or as a one-bit
picture.

---

## 6. The site

`pages/` is a static site with no build step and no JavaScript: one HTML file,
one stylesheet, two self-hosted Inter subsets, an SVG favicon and the images.
It is served by GitHub Pages from this folder — **https://jrgdrs.github.io/LFTS/** —
by the workflow in `.github/workflows/pages.yml`, which publishes it on every
push that touches `pages/`.

Its styling follows the print title page: white paper, ink `#202124`, the four
hues of the year, a rule of four segments, a label in letterspaced capitals
above a black band for the name — the same devices the sheets use. The dark
ground of the hero is the cover's ground, measured from the cover file as
`rgb(0, 11, 20)`.

The page keeps to what a buyer asks: the two volumes with their covers and their
numbers, a sheet from each class, the object itself in three views, and the way
to the paperback on Amazon. It carries no build notes — how the sheets are set
and where the pictures come from stands in this file, not on the page.

Two previews are handed out: `pages/preview-*.pdf`, four pages out of each
volume — the title page and the opening sheets of the chapters — cut from `dist/`
by `tools/excerpts.mjs` and cropped to the trimmed sheet, so what a visitor reads
is the page as it is printed.

Note on the Amazon link: Amazon offers **no oEmbed endpoint**, so the product
cannot be embedded as a card by URL. The page links it instead, with the ASIN
(`B0HXZVH921`) written beside the button.

---

## 7. Licences

The scripts, the sheets and the layout are the work of this edition (MIT, see
`LICENSE`).

The specimen sets subsets of the fonts it shows; they are embedded in the
`dist/` files as they are in the sheets. Every family keeps its own licence —
OFL, Apache, UFL or CC0 — taken from its `METADATA.pb` and its repository, and
listed per family in `metadata/families.json` and on the imprint page of each
volume. The catalogue metadata is published by Google; the `METADATA.pb` files
in `metadata/metadata-pb/` are theirs. Inter, used for the legend and on the
site, is under the SIL Open Font License; Google Sans, used for the title pages
and the covers, is fetched from Google's font service as the book's title face.

---

## 8. Colophon

Libre Fonts Type Specimen 2026 — Jörg Drees, first edition.
Notes, additions and contributions: github.com/jrgdrs/LFTS

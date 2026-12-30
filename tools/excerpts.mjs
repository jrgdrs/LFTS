#!/usr/bin/env node
// The two preview excerpts the site hands out: four pages out of each volume,
// cut from the bound PDFs in dist/ and written into pages/.
//
// The pages are this edition's. Both volumes open with five sheets — half title,
// its blank back, the title page, the imprint, the preface — so the title page
// is the third; the chapters then begin where the binding puts them (Sans Serif
// 7–465; Serif 7–189, Display 191–349, Handwriting 351–431, Monospace 433–467).
// The excerpt of a volume is its title page and the opening sheet of three of
// its chapters: volume one has a single chapter, so three sheets are taken from
// it; volume two shows Serif, Display and Handwriting.
//
// Every page is cropped to the trimmed sheet, so the preview shows the page as
// it is printed and not the print file's 3 mm of bleed — which sits on the outer
// edge, head and foot, and on the spine side of a recto not at all.
//
//   node tools/excerpts.mjs            # → pages/preview-<volume>.pdf

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument } from 'pdf-lib';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const OUT = path.join(ROOT, 'pages');

const TRIM_IN = { w: 7, h: 10 };
const BLEED_PT = 3 / 25.4 * 72; // 3 mm, as the sheet carries it

const EXCERPTS = [
  {
    volume: 'sans-serif',
    file: 'preview-sans-serif.pdf',
    title: 'Libre Fonts Type Specimen 2026 — Sans Serif',
    pages: [3, 7, 100, 300],
  },
  {
    volume: 'serif-display-handwriting-monospace',
    file: 'preview-serif-display-handwriting-monospace.pdf',
    title: 'Libre Fonts Type Specimen 2026 — Serif, Display, Handwriting, Monospace',
    pages: [3, 7, 191, 351],
  },
];

/** The trimmed sheet of a book page, as `x, y, width, height`: odd numbers are
 *  recto (no bleed at the spine, so the trim starts at the left edge), even are
 *  verso (the trim starts one bleed in). */
const cropBox = (pageNumber) => [
  pageNumber % 2 === 1 ? 0 : BLEED_PT,
  BLEED_PT,
  TRIM_IN.w * 72,
  TRIM_IN.h * 72,
];

fs.mkdirSync(OUT, { recursive: true });
for (const excerpt of EXCERPTS) {
  const book = path.join(DIST, `libre-fonts-type-specimen-2026-${excerpt.volume}.pdf`);
  if (!fs.existsSync(book)) throw new Error(`${path.relative(ROOT, book)} is missing — bind the volumes first`);
  const source = await PDFDocument.load(fs.readFileSync(book), { updateMetadata: false });
  if (source.getPageCount() < Math.max(...excerpt.pages)) {
    throw new Error(`${path.relative(ROOT, book)} has ${source.getPageCount()} pages, the excerpt asks for ${Math.max(...excerpt.pages)}`);
  }
  const doc = await PDFDocument.create();
  doc.setTitle(`${excerpt.title} — preview`);
  doc.setAuthor('Jörg Drees');
  doc.setSubject('Four pages from the volume');
  for (const number of excerpt.pages) {
    const [page] = await doc.copyPages(source, [number - 1]);
    page.setCropBox(...cropBox(number));
    doc.addPage(page);
  }
  const target = path.join(OUT, excerpt.file);
  fs.writeFileSync(target, await doc.save());
  const { size } = fs.statSync(target);
  console.log(`${path.relative(ROOT, target)} — ${doc.getPageCount()} pages from ${path.relative(ROOT, book)} (${excerpt.pages.join(', ')}), ${(size / 1024).toFixed(0)} KB`);
}

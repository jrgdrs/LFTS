#!/usr/bin/env node
// The latin-ext book: every family of the Google Fonts catalogue that carries
// the latin-ext subset, in a continuous stream, broken only at the class
// chapters (Sans Serif, Serif, Display, Handwriting, Monospace).
//
//   node latin-ext/build.mjs --plan               how the book falls into pages
//   node latin-ext/build.mjs --chapter Serif      one chapter, HTML and PDF
//   node latin-ext/build.mjs --all                the whole book
//   node latin-ext/build.mjs --books              the two books, front matter included
//   node latin-ext/build.mjs --books --bw         the same, each with its monochrome twin
//   node latin-ext/build.mjs --front              only the two front matters
//   node latin-ext/build.mjs --covers             the two covers, back, spine and front
//   node latin-ext/build.mjs --views              the two books as simulations, PNG
//
// The trimmed page is 7 x 10 in; the sheet carries a bleed of 3 mm at the outer
// edge and at head and foot, and none at the spine, so the untrimmed sheet
// measures 7.118 x 10.236 in (18.08 x 26 cm) and carries no marks. Black on
// white, no folios and no running head. The outer edge carries a thumb index: a
// 5 mm black bar, flush with the trimmed edge, whose slot follows the chapter
// order, with the chapter name in letterspaced capitals reading upwards; a
// second element carries the same black on to the untrimmed edge, so a trim
// that runs a little off leaves the bar at its full depth.
//
// One family is one entry: a hairline strip with the year and the designer, the
// family name in a black band, the character set of its master cut (the upright
// cut nearest 400) at a cap height of 9.6 pt, every cut — upright and italic —
// as running text, and the coverage, metrics and features block to close the
// entry, with 5 mm of clear space below it. A filled arrow marks the cut whose
// character set stands above, an open arrow a cut that appears as text only.
//
// A family whose letters are drawn from hundreds of contours — Rubik Pixels,
// Jacquard 24 Charted, Splash, Jersey 20 Charted … — is set as a picture: its
// character set and each running text are drawn by the same browser at 600 dpi
// and stand in the page at exactly the size the text had, as one bit black and
// white, so the processor images them instead of halftoning them. Strip, band,
// legend and coverage block of such a family stay text, and no other family is
// touched. A family is drawn this way when its uncompressed subset passes
// --raster-min <bytes> (40 KB) and its outlines weigh more than
// --raster-weight <bytes> per glyph (400): size alone would catch an ordinary
// script family, density alone a small family with one heavy letter.
//
// A family taller than the type area is not cut off at the foot: its remaining
// cut rows run on the sheet after it. A family that does not fit the rest of a
// sheet still begins there once more than a third of the sheet is free; below
// that share it moves to the next sheet whole, so no entry starts as a stub.
// The display and handwriting chapters set a family that comes in a single
// weight with a doubled character set and without the lorem texts.
//
// The five chapters are bound into two books, each behind a title page set in
// Google Sans over a mosaic of the house's own shapes. Each book has a cover
// sheet, and the two volumes are shown as simulations: as boxes of six faces in
// CSS 3D, drawn from the same title block, spine and page block, and shot as
// PNG — lying side by side, from the side over the block, standing and stacked.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';
import subsetFont from 'subset-font';
import { PDFDocument, PDFName, PDFDict, PDFNumber, PDFRawStream, cmyk } from 'pdf-lib';

import { parseFlags } from '../tools/lib/cli.mjs';
import { PAGE, escapeHtml } from '../tools/lib/design.mjs';
import { parseMetadataPb, fetchBuffer, fetchText } from '../tools/lib/googlefonts.mjs';
import {
  openFont, faceFromBuffer, instance, advance, metric, inkExtents, hExtents, featureTags, hasGlyph, MetricsTag,
} from '../tools/lib/hb.mjs';
import { printToPdf, pdfInfo, screenshotPng } from '../tools/lib/pdf.mjs';
import { pool } from '../tools/lib/analytics.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const REPO = 'https://raw.githubusercontent.com/google/fonts/main';
const CACHE = path.join(ROOT, 'build');

/** Page, bleed, grid and type sizes of this book. */
export const CAP_PT = 0.6 * 16; // every character set is set at this cap height
export const BLEED_MM = 3; // outer edge, head and foot; the spine needs none
export const BLEED_IN = BLEED_MM / 25.4; // 0.11811 in
export const SHEET_IN = { w: PAGE.w + BLEED_IN, h: PAGE.h + 2 * BLEED_IN }; // 7.118 × 10.236 in
const STRIP_PT = 7;
const STRIP_LEADING = 9;
const LABEL_LEADING = STRIP_LEADING + 1; // 1 pt more leading under the legends
const BAND_PT = 8;
const BAND_PADDING = 1; // pt at the top, at the right and at the bottom left
const BAND_TOP_PT = 3; // from the strip to the black band, as asked
const BAND_HEIGHT = 13; // 12 pt line plus the 1 pt padding
const BAND_MARGIN_PT = 3; // on top of the 1 mm below the band
const LEGEND_GAP_MM = 1; // between the band and the character set
const INFO_PT = 7;
const INFO_LEADING = 9;
const INFO_WEIGHT = 300; // the coverage block is set light, not regular
const META_WEIGHT = '300..600'; // the Inter range the legend is cut from
const META_RANGE = META_WEIGHT.replace('..', ' '); // the same range as @font-face wants it
const INFO_FOOT_MM = 5; // clear space under the coverage/metrics/features block
/** Subsets that are no script alphabet: no line is set for them. */
const NO_SCRIPT = new Set(['menu', 'latin', 'latin-ext', 'math', 'symbols', 'symbols2', 'emoji', 'braille']);
const CHARSET_LEADING = 0.2; // pt added to the size, as in Lino.html
const CHARSET_DURCHSCHUSS = 2; // pt more, as asked
const INNER_MM = 12; // extra distance from the binding, on both sides
const INNER_IN = PAGE.gutter + INNER_MM / 25.4;
export const COLUMN_PT = (PAGE.w - PAGE.outer - INNER_IN) * 72;
export const AVAILABLE_PT = (PAGE.h - PAGE.top - PAGE.bottom) * 72;
const MM = 72 / 25.4;
const LEGEND_GAP_PT = LEGEND_GAP_MM * MM + BAND_MARGIN_PT;
const UNIT_GAP_PT = 16;
const INDEX_MM = 5; // depth of the thumb index
const PAGES_PER_PRINT = 24; // pages per part; a part carries only its own faces

/** The running text of every cut: four lines, 10 pt, set solid, two columns. */
const SAMPLE_PT = 10;
const SAMPLE_LINES = 4;
const GRID_COLUMNS = 2;
const GRID_GAP = 15;
const GRID_ROW_GAP = 8;
export const CELL_PT = (COLUMN_PT - GRID_GAP) / GRID_COLUMNS;
/** One row of the cut grid: the legend and the four lines of its sample. A cut
 *  whose sample texts are left out is only as tall as its legend. */
const ROW_PT = LABEL_LEADING + SAMPLE_LINES * SAMPLE_PT;
const LEGEND_ONLY_PT = LABEL_LEADING;
const GRID_GAP_PT = 8; // above the cut grid, and above the coverage block

// A handful of display families (Rubik Pixels, Jacquard 24 Charted, Splash …)
// draw their letters from hundreds of contours: 447 glyphs weigh 2.4 MB, one
// single letter is a 100 KB glyph procedure, and the page's own glyph programs
// then run into the hundreds of megabytes — which is what a print processor
// chokes on. Such a family is set as a picture instead of as text: the same
// blocks, drawn by the same browser at 600 dpi, placed at exactly the size the
// text had. The subset is still declared, so nothing else about the page moves;
// it is simply no longer used, and so no longer embedded.
// Both measures have to be passed, on the uncompressed subset: an ordinary
// latin cut weighs 20–60 KB at ~100 bytes per glyph, a pixel or patterned face
// (Handjet, Bitcount, Geist Pixel, Jacquard 24 Charted) 100–600 KB at 400 to
// 6000. A big script family — many letters, ordinary outlines — stays text, and
// neither is a small family with one heavy letter turned into a picture.
const RASTER_MIN_SUBSET_BYTES = 40 * 1024;
const RASTER_MIN_BYTES_PER_GLYPH = 400;
// A face whose letters are squares and straight lines presses to a fifth of
// itself or less; ordinary outlines stay between two and four. This is the only
// measure that catches a pixel font whose axes reshape the glyphs at setting
// time — Handjet carries element-shape and grid axes, so its default outlines
// look small while the sheet is made of thousands of them.
const RASTER_MIN_COMPRESSION = 5;
let rasterMinBytes = RASTER_MIN_SUBSET_BYTES; // --raster-min
let rasterMinWeight = RASTER_MIN_BYTES_PER_GLYPH; // --raster-weight
/**
 * Subsetting is the slow part of a build, and what comes out depends only on the
 * font file and the text it has to carry. Both the woff2 the page embeds and the
 * numbers that decide the pictures are kept, so a rebuild — and every chapter
 * that shares a family — costs a read.
 */
const SUBSET_DIR = path.join(CACHE, 'subsets');
const SUBSET_METRICS = path.join(SUBSET_DIR, 'metrics.json');
let subsetMetrics = null;
function subsetCache() {
  if (!subsetMetrics) {
    try {
      subsetMetrics = JSON.parse(fs.readFileSync(SUBSET_METRICS, 'utf8'));
    } catch {
      subsetMetrics = {};
    }
  }
  return subsetMetrics;
}
function saveSubsetCache() {
  if (!subsetMetrics) return;
  fs.mkdirSync(SUBSET_DIR, { recursive: true });
  fs.writeFileSync(SUBSET_METRICS, JSON.stringify(subsetMetrics));
}

const RASTER_DPI = 600;
const RASTER_SCALE = RASTER_DPI / 96; // device pixels per CSS pixel
const RASTER_DIR = path.join(CACHE, 'raster');
/** Height of `rows` grid rows, the gaps between them included. */
const rowBlockPt = (rows, rowPt = ROW_PT) => rows * rowPt + Math.max(0, rows - 1) * GRID_ROW_GAP;
/** Clear space below the coverage/metrics/features block, always this much. */
const INFO_FOOT_PT = INFO_FOOT_MM * MM;
/** A family that does not fit the rest of a sheet begins there all the same
 *  once this much of the sheet is still free; below that it moves to the next
 *  sheet instead of starting a stub. */
const START_SHARE = 0.33;
/** Every character the Meta legend can meet: the coverage names, the metrics
 *  line and the tags are ASCII, the metrics line adds the middle dot. */
const MEASURE_TEXT = [...Array(95)].map((_, i) => String.fromCharCode(32 + i)).join('') + '\u00b7';
const LOREM =
  'Lorem ipsum dolor sit amet, consectetuer adipiscing elit. Aenean commodo ligula eget dolor. ' +
  'Aenean massa. Cum sociis natoque penatibus et magnis dis parturient montes, nascetur ridiculus mus. ' +
  'Donec quam felis, ultricies nec, pellentesque eu, pretium quis, sem. Nulla consequat massa quis enim.';

export const CHAPTERS = ['Sans Serif', 'Serif', 'Display', 'Handwriting', 'Monospace'];

/**
 * The character set of this book, after the reference specimen: the ASCII
 * alphabet, with the latin-ext characters the catalogue is about in brackets
 * (lower case in [], capitals in {}), figures and punctuation in between.
 */
const EXTRA_LOWER = '\u0101\u010d\u010f\u0119\u011b\u011f\u0142\u0144\u0159\u0161\u017e'; // āčďęěğłńřšž
const EXTRA_UPPER = '\u0100\u010c\u010e\u0118\u011a\u011e\u0141\u0143\u0158\u0160\u017d'; // ĀČĎĘĚĞŁŃŘŠŽ
const CHARSET_LINES = [
  `abcdefghijklmnopqrstuvwxyz[${EXTRA_LOWER}]`,
  'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
  `1234567890(.,;:?!$&-*){${EXTRA_UPPER}}`,
];

const WEIGHT_NAMES = {
  100: 'Thin', 200: 'ExtraLight', 300: 'Light', 400: 'Regular', 500: 'Medium',
  600: 'SemiBold', 700: 'Bold', 800: 'ExtraBold', 900: 'Black',
};

/** Local directory of a family's downloaded binaries. */
const fontDir = (family) => path.join(CACHE, family.replace(/[^\w]+/g, '-'));
const slug = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-');

const catalog = () =>
  JSON.parse(fs.readFileSync(path.join(ROOT, 'metadata', 'families.json'), 'utf8')).families;

/**
 * Every cut of one family — upright and italic — ascending, with the file each
 * cut is set from. Variable families report every file as weight 400 in
 * METADATA.pb, so their cuts come from the wght axis and all of them are set
 * from one file per style; a variable family without a wght axis keeps its
 * single cut per style.
 */
export function cutsOf(record) {
  const rel = record.repository?.file; // "metadata-pb/ofl-roboto.pb"
  const metaFile = rel ? path.join(ROOT, 'metadata', rel) : null;
  if (!metaFile || !fs.existsSync(metaFile)) return null;
  const pb = parseMetadataPb(fs.readFileSync(metaFile, 'utf8'));
  const axis = pb.axes.find((a) => a.tag === 'wght');
  const axisWeights = axis ? steps(axis.min, axis.max) : [];
  // A face with a width axis is set at Chrome's `font-stretch: normal`, which
  // is 100 % clamped into the axis — not at whatever width the file happens to
  // default to. Georama is 62.5 % wide in the file, so measuring the default
  // would undershoot the set line by a third.
  const wdth = pb.axes.find((a) => a.tag === 'wdth');
  const width = wdth ? Math.min(Math.max(100, wdth.min), wdth.max) : null;
  const cuts = [];
  for (const style of ['normal', 'italic']) {
    const files = pb.files.filter((f) => f.style === style);
    if (!files.length) continue;
    const fileWeights = [...new Set(files.map((f) => f.weight))].sort((a, b) => a - b);
    const weights = axisWeights.length ? axisWeights : fileWeights;
    for (const weight of weights) {
      const file = axisWeights.length ? files[0] : (files.find((f) => f.weight === weight) ?? files[0]);
      cuts.push({ weight, style, filename: file.filename, width });
    }
  }
  if (!cuts.length) return null;
  // By weight, upright before italic — Regular, Italic, Bold, Bold Italic.
  cuts.sort((a, b) => a.weight - b.weight || (a.style === 'italic' ? 1 : -1));
  return {
    dir: record.repository.dir,
    license: pb.license,
    variable: pb.axes.length > 0,
    axis: axis ? { min: axis.min, max: axis.max } : null,
    cuts,
  };
}

/**
 * The axis coordinates a cut is set and measured at. The CSS sets the weight
 * and, where the face has a width axis, Chrome's `font-stretch: normal`; the
 * other axes keep their file default there, because the specimens turn optical
 * sizing off. Measuring without them was what let set lines run past the cell.
 */
export const cutVariations = (cut) => ({
  ...(cut.variable ? { wght: cut.weight } : {}),
  ...(cut.width != null ? { wdth: cut.width } : {}),
});

function steps(min, max) {
  const out = [];
  for (let v = Math.round(min); v <= max + 0.001; v += 100) out.push(Math.round(v));
  return out.length > 1 ? out : [];
}

/** The stream: chapters, families alphabetically, cuts in ascending weight. */
export function planBook(families = catalog()) {
  const collator = new Intl.Collator('en');
  const settable = families.filter((f) => (f.subsets ?? []).includes('latin-ext'));
  const skipped = [];
  const chapters = [];
  for (const category of CHAPTERS) {
    const blocks = [];
    const names = new Set();
    const ofChapter = settable
      .filter((f) => f.category === category)
      .sort((a, b) => collator.compare(a.family, b.family));
    for (const record of ofChapter) {
      const cuts = cutsOf(record);
      if (!cuts) {
        skipped.push({ family: record.family, reason: 'no METADATA.pb in google/fonts' });
        continue;
      }
      names.add(record.family);
      for (const cut of cuts.cuts) {
        blocks.push({
          family: record.family,
          category,
          weight: cut.weight,
          style: cut.style,
          italic: cut.style === 'italic',
          weightName: `${WEIGHT_NAMES[cut.weight] ?? cut.weight}${cut.style === 'italic' ? ' Italic' : ''}`,
          designers: (record.designers ?? []).join(', '),
          year: (record.dateAdded ?? '').slice(0, 4),
          subsets: record.subsets ?? [],
          dir: cuts.dir,
          filename: cut.filename,
          width: cut.width,
          license: cuts.license,
          variable: cuts.variable,
          axis: cuts.axis,
        });
      }
    }
    if (blocks.length) chapters.push({ category, families: names.size, blocks });
  }
  return { chapters, skipped, blocks: chapters.reduce((a, c) => a + c.blocks.length, 0) };
}

// ------------------------------------------------------------------ measuring

/** Cap height of a cut, declared in OS/2 or measured from the H. */
function capHeightOf(font, upem) {
  const declared = metric(font, MetricsTag.CAP_HEIGHT);
  if (declared) return declared;
  return inkExtents(font, 'H')?.top ?? upem * 0.7;
}

/**
 * Lines a text needs in a face at a size, wrapped at a measure. Chrome breaks
 * at the spaces, which is what this counts; kerning is ignored, so the count is
 * never short.
 */
function wrappedLineCount({ font, upem }, text, sizePt, widthPt) {
  let lines = 1;
  let line = '';
  for (const word of text.split(/\s+/)) {
    const candidate = line ? `${line} ${word}` : word;
    if ((advance(font, candidate) / upem) * sizePt <= widthPt) line = candidate;
    else {
      lines += 1;
      line = word;
    }
  }
  return lines;
}

/** Wrap text to a measure, at most `lines` lines, in this cut. */
function wrapText(font, upem, text, widthPt, lines) {
  const out = [];
  let line = '';
  for (const word of text.split(/\s+/)) {
    const candidate = line ? `${line} ${word}` : word;
    if ((advance(font, candidate) / upem) * SAMPLE_PT <= widthPt) line = candidate;
    else {
      if (line) out.push(line);
      line = word;
    }
    if (out.length === lines) break;
  }
  if (out.length < lines && line) out.push(line);
  return out.slice(0, lines);
}

/** Ink box of a whole string, in font units (y up): glyph by glyph. */
function inkOf(font, text) {
  let top = 0;
  let bottom = 0;
  for (const ch of text) {
    const e = inkExtents(font, ch);
    if (!e) continue;
    top = Math.max(top, e.top);
    bottom = Math.min(bottom, e.bottom);
  }
  return { top, bottom };
}

/**
 * How far the ink of the last line of a block reaches below the block's box.
 * A line box is `leading` tall and the glyphs are centred in it, so a font whose
 * ascent plus descent is wider than the leading hangs over both edges; at the
 * foot of a sheet that overhang is what the page edge would cut off. Reserving
 * it in the entry keeps every descender inside the trim.
 */
function overhangBelow({ font, upem, text, sizePt, leadingPt }) {
  const extents = hExtents(font);
  const ink = inkOf(font, text);
  const ascent = ((extents?.ascender ?? ink.top) / upem) * sizePt;
  const descent = (-(extents?.descender ?? ink.bottom) / upem) * sizePt;
  const inkDown = (-ink.bottom / upem) * sizePt;
  return (leadingPt - ascent - descent) / 2 + ascent + inkDown - leadingPt;
}

/**
 * The same measurement mirrored: how far the ink of the first line of a block
 * reaches above the block's box. The sheet sets the text and lets that ink stand
 * over the box; a picture of the block is drawn in a window the size of the box,
 * so without the room the window would cut the top of a tall ascender off.
 */
function overhangAbove({ font, upem, text, sizePt, leadingPt }) {
  const extents = hExtents(font);
  const ink = inkOf(font, text);
  const ascent = ((extents?.ascender ?? ink.top) / upem) * sizePt;
  const descent = (-(extents?.descender ?? ink.bottom) / upem) * sizePt;
  const inkUp = (ink.top / upem) * sizePt;
  return inkUp - (leadingPt - ascent - descent) / 2 - ascent;
}

/** Coverage, metrics, features and licence of one cut, one line each. */
function infoLines({ font, upem, face, subsets, license }) {
  const extents = hExtents(font);
  const features = [...new Set([...featureTags(face, 'GSUB'), ...featureTags(face, 'GPOS')])];
  const lines = [
    `Coverage: ${subsets.length ? subsets.join(', ') : 'no subsets listed'}`,
    `Metrics: ${face.collectUnicodes().length} characters · UPM ${upem}` +
      (extents ? ` · asc ${Math.round(extents.ascender)} desc ${Math.round(extents.descender)} gap ${Math.round(extents.lineGap ?? 0)}` : ''),
  ];
  if (features.length) lines.push(`Features: ${features.join(', ')}`);
  lines.push(`License: ${LICENSE_NAMES[license] ?? license ?? 'not declared'}`);
  return lines;
}

/**
 * One family as one entry: the master upright cut carries the character set,
 * every cut appears as running text below it, and the coverage, metrics and
 * features block closes the entry. All cuts are measured from their own binary,
 * nothing is guessed; only that block is set in the Meta face, so only its
 * wrapping is measured from `meta`. `largeCharset` doubles the character set and
 * `noSample` leaves the lorem texts out — the display and handwriting chapters
 * ask for both in families that come in a single weight.
 */
export function unitOf(family, cuts, opened, subsets, meta, { largeCharset = false, noSample = false, ranges = null, license = null } = {}) {
  const capPt = largeCharset ? CAP_PT * 2 : CAP_PT;
  const measured = cuts.map((cut) => {
    const { font, upem, face } = opened(cut);
    const capRatio = capHeightOf(font, upem) / upem;
    const widthAt = (size) => Math.max(...CHARSET_LINES.map((line) => (advance(font, line) / upem) * size));
    let size = +(capPt / capRatio).toFixed(2);
    let widest = widthAt(size);
    let shrunk = false;
    if (widest > COLUMN_PT) {
      size = +(size * (COLUMN_PT / widest)).toFixed(2);
      widest = widthAt(size);
      shrunk = true;
    }
    const leading = +(size + CHARSET_LEADING + CHARSET_DURCHSCHUSS).toFixed(2);
    const sampleLines = noSample ? [] : wrapText(font, upem, LOREM, CELL_PT, SAMPLE_LINES);
    return {
      ...cut,
      font,
      upem,
      size,
      leading,
      widestPt: +widest.toFixed(1),
      shrunk,
      sampleLines,
      info: infoLines({ font, upem, face, subsets, license }),
      charsetOverhang: overhangBelow({ font, upem, text: CHARSET_LINES[CHARSET_LINES.length - 1], sizePt: size, leadingPt: leading }),
      textOverhang: sampleLines.length
        ? overhangBelow({ font, upem, text: sampleLines[sampleLines.length - 1], sizePt: SAMPLE_PT, leadingPt: SAMPLE_PT })
        : 0,
      textOverhangTop: sampleLines.length
        ? overhangAbove({ font, upem, text: sampleLines[0], sizePt: SAMPLE_PT, leadingPt: SAMPLE_PT })
        : 0,
    };
  });
  // The master is the upright cut nearest 400 — Molle has no upright cut at all,
  // so a family that only comes in italic sets its character set from that.
  const upright = measured.filter((c) => !c.italic);
  const masterCut = (upright.length ? upright : measured)
    .reduce((a, b) => (Math.abs(b.weight - 400) < Math.abs(a.weight - 400) ? b : a));
  for (const cut of measured) cut.master = cut === masterCut;
  const rows = Math.ceil(measured.length / GRID_COLUMNS);
  // Only the last line of a block can be cut by the foot of the sheet, so only
  // the master character set and the lorem texts of the last row are measured.
  const lastRow = measured.slice((rows - 1) * GRID_COLUMNS);
  const descenderRoom = {
    charset: +Math.max(0, masterCut.charsetOverhang).toFixed(2),
    text: +Math.max(0, ...lastRow.map((c) => c.textOverhang)).toFixed(2),
  };
  // The coverage block wraps on the measure: its own line count, not the number
  // of its strings, is the height it takes.
  const infoCount = meta
    ? masterCut.info.reduce((sum, line) => sum + wrappedLineCount(meta, line, INFO_PT, COLUMN_PT), 0)
    : masterCut.info.length;
  // Every further script of the coverage opens the character set: the beginning
  // of its alphabet, one line each, cut where it would leave the column.
  const scriptLines = [];
  for (const name of subsets) {
    if (NO_SCRIPT.has(name) || !ranges?.[name]) continue;
    const characters = scriptCharacters({ font: masterCut.font, upem: masterCut.upem, ranges: ranges[name] });
    // A handful of odd signs is not the beginning of an alphabet: leave the
    // line out rather than set a stub.
    if (characters.length < SCRIPT_MIN_LETTERS) continue;
    const line = scriptLine({ font: masterCut.font, upem: masterCut.upem, size: masterCut.size, characters });
    if (line.length >= SCRIPT_MIN_LETTERS) scriptLines.push(line);
  }
  const charsetLines = [...scriptLines, ...CHARSET_LINES];
  // The character set opens the entry, so its first line is the one whose
  // ascenders can reach above the block — and the sheet's character set is set
  // without a top reserve. A picture of it is drawn in a window the size of the
  // block, so that room has to be carried by the picture itself.
  const ascenderRoom = {
    charset: +Math.max(0, overhangAbove({
      font: masterCut.font, upem: masterCut.upem, text: charsetLines[0],
      sizePt: masterCut.size, leadingPt: masterCut.leading,
    })).toFixed(2),
  };
  const rowPt = noSample ? LEGEND_ONLY_PT : ROW_PT;
  // What every sheet of this entry carries: strip, band and character set, down
  // to where the first grid row begins.
  const headHeight = STRIP_LEADING + BAND_TOP_PT + BAND_HEIGHT + LEGEND_GAP_PT
    + charsetLines.length * masterCut.leading + GRID_GAP_PT + descenderRoom.charset;
  // A block continued on the next sheet repeats the strip and the band; under
  // the band the grid's own margin stands, not the legend's gap.
  const contHead = STRIP_LEADING + BAND_TOP_PT + BAND_HEIGHT + GRID_GAP_PT;
  // What only the sheet carries on which the entry ends: the ink room below the
  // last grid row, the coverage block and the 5 mm of clear space under it.
  const footHeight = descenderRoom.text + GRID_GAP_PT + infoCount * INFO_LEADING + INFO_FOOT_PT;
  const height = headHeight + rowBlockPt(rows, rowPt) + footHeight;
  return {
    family,
    rowPt,
    noSample,
    charsetLines,
    scriptLines,
    year: masterCut.year,
    designers: masterCut.designers,
    master: masterCut,
    rows,
    height,
    headHeight,
    contHead,
    footHeight,
    descenderRoom,
    ascenderRoom,
    cuts: measured,
    widestPt: Math.max(...measured.map((c) => c.widestPt)),
    shrunk: measured.filter((c) => c.shrunk),
    italics: measured.filter((c) => c.italic).length,
  };
}

/**
 * Greedy packing. A family that fits the rest of the sheet is set whole. One
 * that does not fit still begins on this sheet once more than a third of it is
 * free: its first rows stand here, the rest runs on the sheets after it, strip
 * and band repeated. Below that share it moves to the next sheet whole, so no
 * entry starts as a stub. Every block is `{ unit, from, rows, height }`: the grid
 * rows `from … from + rows` of that family; `from` 0 carries the character set,
 * the block that ends the entry carries the coverage block with its clearance.
 */
export function paginate(units) {
  const pages = [];
  let page = null;
  const open = () => { page = { blocks: [], height: 0 }; pages.push(page); return page; };
  const room = () => AVAILABLE_PT - page.height - (page.blocks.length ? UNIT_GAP_PT : 0);
  const add = (block) => {
    page.height += (page.blocks.length ? UNIT_GAP_PT : 0) + block.height;
    page.blocks.push(block);
  };
  const fragment = (unit, head, rows, last) =>
    head + rowBlockPt(rows, unit.rowPt) + (last ? unit.footHeight : 0);
  for (const unit of units) {
    if (!page) open();
    if (unit.height <= room()) {
      add({ unit, from: 0, rows: unit.rows, height: unit.height });
      continue;
    }
    if (page.blocks.length && room() < START_SHARE * AVAILABLE_PT) open();
    let from = 0;
    while (from < unit.rows) {
      const head = from === 0 ? unit.headHeight : unit.contHead;
      let take = 0;
      while (from + take < unit.rows) {
        const last = from + take + 1 === unit.rows;
        if (fragment(unit, head, take + 1, last) > room()) break;
        take += 1;
      }
      if (!take) {
        if (page.blocks.length) { open(); continue; }
        take = 1; // a sheet always carries a row, a fragment is never empty
      }
      const last = from + take === unit.rows;
      add({ unit, from, rows: take, height: fragment(unit, head, take, last) });
      from += take;
    }
  }
  pages.forEach((p, i) => { p.number = i + 1; p.side = i % 2 === 0 ? 'recto' : 'verso'; });
  return pages;
}

// ------------------------------------------------------------------ rendering

const trimBox = (side) => (side === 'recto'
  ? `${PAGE.top}in ${PAGE.outer}in ${PAGE.bottom}in ${INNER_IN.toFixed(4)}in` // recto: binding left
  : `${PAGE.top}in ${INNER_IN.toFixed(4)}in ${PAGE.bottom}in ${PAGE.outer}in`); // verso: binding right

const css = (chapterIndex) => {
  const slot = AVAILABLE_PT / CHAPTERS.length;
  const bleed = BLEED_IN * 72; // 8.5 pt
  const indexTop = (PAGE.top * 72 + chapterIndex * slot).toFixed(2);
  return `
  @page { size: ${SHEET_IN.w}in ${SHEET_IN.h}in; margin: 0; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  /* Optical sizing off: the opsz axis stays at the file's default, which is
     where the measurement of every cut leaves it. */
  body { background: #8f8f8f; font-optical-sizing: none; }
  .sheet { position: relative; width: ${SHEET_IN.w}in; height: ${SHEET_IN.h}in;
    overflow: hidden; background: #fff; color: #000;
    -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .sheet.recto { padding: ${bleed}pt ${bleed}pt ${bleed}pt 0; } /* outer edge right */
  .sheet.verso { padding: ${bleed}pt 0 ${bleed}pt ${bleed}pt; } /* outer edge left */
  .trim { position: relative; width: ${PAGE.w}in; height: ${PAGE.h}in; }
  .sheet.recto .trim { padding: ${trimBox('recto')}; }
  .sheet.verso .trim { padding: ${trimBox('verso')}; }
  .unit { margin-bottom: ${UNIT_GAP_PT}pt; }
  .strip { font-family: 'Meta', 'Leer', sans-serif; font-weight: 400; font-size: ${STRIP_PT}pt;
    line-height: ${STRIP_LEADING}pt; height: ${STRIP_LEADING}pt; color: #000; white-space: nowrap; overflow: hidden; }
  .band { background: #000; color: #fff; font-family: 'Meta', 'Leer', sans-serif; font-weight: 600;
    font-size: ${BAND_PT}pt; line-height: ${BAND_HEIGHT - BAND_PADDING}pt; height: ${BAND_HEIGHT}pt;
    padding: ${BAND_PADDING}pt ${BAND_PADDING}pt 0 ${BAND_PADDING + 1}pt;
    white-space: nowrap; overflow: hidden; margin-top: ${BAND_TOP_PT}pt;
    margin-bottom: ${LEGEND_GAP_PT.toFixed(3)}pt; }
  .alphabet { white-space: nowrap; font-feature-settings: 'kern' 1, 'liga' 1; }
  /* A block of a heavy family's own glyphs, drawn at 600 dpi and placed here */
  .raster { display: block; }
  .info { font-family: 'Meta', 'Leer', sans-serif; font-weight: ${INFO_WEIGHT};
    font-size: ${INFO_PT}pt; line-height: ${INFO_LEADING}pt;
    margin-top: ${GRID_GAP_PT}pt; margin-bottom: ${INFO_FOOT_PT.toFixed(2)}pt; }
  .grid { display: grid; grid-template-columns: repeat(${GRID_COLUMNS}, 1fr);
    column-gap: ${GRID_GAP}pt; row-gap: ${GRID_ROW_GAP}pt; margin-top: ${GRID_GAP_PT}pt; }
  .cut { min-width: 0; }
  .cutlabel { display: flex; align-items: baseline; gap: 3pt; font-family: 'Meta', 'Leer', sans-serif;
    font-size: ${STRIP_PT}pt; line-height: ${STRIP_LEADING}pt; height: ${LABEL_LEADING}pt;
    padding-bottom: ${LABEL_LEADING - STRIP_LEADING}pt; color: #000; }
  .arrow { width: 4pt; height: 4.7pt; flex: none; }
  .cut .text { font-size: ${SAMPLE_PT}pt; line-height: ${SAMPLE_PT}pt; }
  /* Every line is wrapped at the cell width and set unwrapped; the clip is the
     last guard, so no line can ever reach into the neighbouring column — and it
     is horizontal only. The line is set solid, so its ascenders and descenders
     stand above and below the 1 em line box; a clip on both axes would cut them
     off at the box edge, which is exactly where the line above ends. */
  .cut .text div { white-space: nowrap; overflow-x: clip; overflow-y: visible; }
  /* The register sits on the trimmed edge; .indexbleed carries the same black
     on to the untrimmed edge, so a trim that runs a little off still leaves the
     bar at its full depth. */
  .index { position: absolute; top: ${indexTop}pt; height: ${slot.toFixed(2)}pt;
    width: ${INDEX_MM}mm; background: #000; }
  .sheet.recto .index { right: 0; }
  .sheet.verso .index { left: 0; }
  .indexbleed { position: absolute; top: ${indexTop}pt; height: ${slot.toFixed(2)}pt;
    width: ${(bleed + 0.5).toFixed(2)}pt; background: #000; }
  .sheet.recto .indexbleed { right: ${(-bleed).toFixed(2)}pt; }
  .sheet.verso .indexbleed { left: ${(-bleed).toFixed(2)}pt; }
  .index span { display: block; writing-mode: vertical-rl; transform: rotate(180deg);
    font-family: 'Meta', 'Leer', sans-serif; font-weight: 600; font-size: 6.5pt; letter-spacing: .18em;
    text-transform: uppercase; color: #fff; text-align: center; line-height: ${INDEX_MM}mm;
    width: ${INDEX_MM}mm; height: 100%; }
  @media screen { body { padding: 24px 0; } .sheet { margin: 0 auto 24px; box-shadow: 0 6px 28px rgba(0,0,0,.35); } }
  @media print { body { background: none; padding: 0; } .sheet { margin: 0; box-shadow: none; }
    .sheet + .sheet { break-before: page; } }
`;
};

const arrow = (filled) =>
  `<svg class="arrow" viewBox="0 0 6 7" aria-hidden="true"><path d="M0.5 0.5 L5.5 3.5 L0.5 6.5 Z"` +
  ` fill="${filled ? '#000' : 'none'}" stroke="#000" stroke-width="${filled ? 1 : 0.5}"/></svg>`;

const cutLabel = (cut, filled) =>
  `<div class="cutlabel">${arrow(filled)}${escapeHtml(cut.weightName)}</div>`;

/** A block of a heavy family's own glyphs as a picture: it stands in the page at
 *  exactly the size the text took, so the sheet's layout does not move. The room
 *  the text's ink stands over and under its box is part of the picture and is
 *  taken back out of the flow with a negative margin, exactly where the ink of
 *  the text would have stood. */
const rasterMarkup = (image, cls) =>
  `<img class="raster${cls ? ` ${cls}` : ''}" src="${pathToFileURL(image.file).href}"` +
  ` style="width:${image.wPt}pt;height:${image.hPt}pt` +
  `${image.topPt ? `;margin-top:-${image.topPt}pt` : ''}` +
  `${image.botPt ? `;margin-bottom:-${image.botPt}pt` : ''}" alt="">`;

/** The character set of a cut: the scripts it carries, then the alphabet. */
const charsetBlock = (cut, descenderRoom, lines) =>
  `<div class="alphabet" style="font-family:'${cut.face}', 'Leer'; font-weight:${cut.weight};` +
  ` font-style:${cut.italic ? 'italic' : 'normal'}; font-size:${cut.size}pt; line-height:${cut.leading}pt;` +
  ` padding-bottom:${descenderRoom.toFixed(2)}pt">` +
  lines.map((line) => `<div>${escapeHtml(line)}</div>`).join('') +
  '</div>';

// A cut can stand twice in an entry — as the character set and as running text —
// so the two pictures are kept apart: one property could only hold one of them.
const alphabet = (cut, descenderRoom, lines) =>
  cut.charsetImage ? rasterMarkup(cut.charsetImage, 'alphabet') : charsetBlock(cut, descenderRoom, lines);

/** The running text of one cut, already wrapped to the cell by the measurement. */
const sampleBlock = (cut) =>
  `<div class="text" style="font-family:'${cut.face}', 'Leer'; font-weight:${cut.weight};` +
  ` font-style:${cut.italic ? 'italic' : 'normal'}">` +
  cut.sampleLines.map((line) => `<div>${escapeHtml(line)}</div>`).join('') +
  '</div>';

const cutCell = (cut) =>
  `<div class="cut">${cutLabel(cut, cut.master)}` +
  (cut.image ? rasterMarkup(cut.image) : cut.sampleLines.length ? sampleBlock(cut) : '') +
  '</div>';

/**
 * One block of a family: strip and band always, so a continuation reads as the
 * same entry; the character set and the legend only on the sheet the entry
 * starts on. Then the grid rows this sheet carries.
 */
const unitMarkup = (block) => {
  const { unit, from, rows } = block;
  const cuts = unit.cuts.slice(from * GRID_COLUMNS, (from + rows) * GRID_COLUMNS);
  const head = from === 0 ? `\n  ${alphabet(unit.master, unit.descenderRoom.charset, unit.charsetLines)}` : '';
  const foot = from + rows === unit.rows
    ? `\n  <div class="info">${unit.master.info.map((line) => `<div>${escapeHtml(line)}</div>`).join('')}</div>`
    : '';
  return `<div class="unit">
  <div class="strip">${escapeHtml(unit.year)}: ${escapeHtml(unit.designers || 'unknown')}</div>
  <div class="band">${escapeHtml(unit.family)}</div>${head}
  <div class="grid" style="padding-bottom:${unit.descenderRoom.text.toFixed(2)}pt">${cuts.map(cutCell).join('')}</div>${foot}
</div>`;
};

function pageMarkup(page, chapter) {
  return `<div class="sheet ${page.side}">
  <div class="trim">
    <div class="index"><span>${escapeHtml(chapter.category)}</span></div>
    <div class="indexbleed"></div>
    ${page.blocks.map(unitMarkup).join('\n')}
  </div>
</div>`;
}

// ------------------------------------------------------------------ building

/**
 * How heavy a letter is: the bytes the glyph outlines take, divided by the
 * glyphs they are divided among. An ordinary latin cut sits near 100, a pixel
 * or patterned face at 800 to 6000 — and it is that density, not the size of
 * the file, that decides how much work a sheet of it is.
 */
function outlineWeight(subset) {
  const data = Buffer.from(subset);
  if (data.length < 12) return null;
  const numTables = data.readUInt16BE(4);
  if (12 + numTables * 16 > data.length) return null;
  const tables = new Map();
  for (let i = 0; i < numTables; i += 1) {
    const o = 12 + i * 16;
    const tag = data.subarray(o, o + 4).toString('latin1');
    const offset = data.readUInt32BE(o + 8);
    const length = data.readUInt32BE(o + 12);
    if (offset + length > data.length) return null;
    tables.set(tag, { offset, length });
  }
  const glyf = tables.get('glyf');
  const maxp = tables.get('maxp');
  if (!glyf || !maxp) return null;
  const glyphs = data.readUInt16BE(maxp.offset + 4);
  return glyphs ? glyf.length / glyphs : null;
}

/**
 * Inter's latin and latin-ext subsets for the labels, so designer names keep
 * their diacritics (Łukasz, Schröder, Öztürk) instead of falling back. The
 * latin subset is also opened for measuring: the legend wraps in Inter, so its
 * line count has to come from Inter's own advances.
 */
async function loadMetaSubsets(cacheDir) {
  const dir = path.join(cacheDir, 'meta-font');
  // The coverage block is set in the light cut, so the family is asked for that
  // step as well and the cache file is named after the range it holds.
  const cssPath = path.join(dir, `inter-${META_WEIGHT.replace(/\W+/g, '-')}.css`);
  const css = fs.existsSync(cssPath)
    ? fs.readFileSync(cssPath, 'utf8')
    : await fetchText(`https://fonts.googleapis.com/css2?family=Inter:wght@${META_WEIGHT}&display=swap`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(cssPath, css);
  const subsets = [];
  for (const [name, file] of [['latin', 'inter-latin.woff2'], ['latin-ext', 'inter-latin-ext.woff2']]) {
    const chunk = css.split('/*').find((c) => c.startsWith(` ${name} */`));
    const url = chunk?.match(/url\((https:[^)]+)\)/)?.[1];
    if (!url) continue;
    const local = path.join(dir, file);
    await fetchBuffer(url, local);
    subsets.push({ name, data: fs.readFileSync(local) });
  }
  if (!subsets.length) throw new Error('no Inter subset in the CSS');
  const latin = (subsets.find((s) => s.name === 'latin') ?? subsets[0]).data;
  const face = faceFromBuffer(await subsetFont(latin, MEASURE_TEXT, { targetFormat: 'truetype', noHinting: true }));
  const font = instance(face.face, face.upem, { wght: INFO_WEIGHT });
  return { subsets, meta: { font, upem: face.upem } };
}

/**
 * The unicode ranges every Google Fonts subset stands for, taken from the CSS
 * the API hands out — a family's stylesheet names every subset it carries with
 * its range. The families of the catalogue that carry the most subsets are
 * asked first, so a handful of requests fill the table; it is cached beside the
 * fonts. Subsets that are not a script alphabet are left out.
 */
async function loadSubsetRanges(cacheDir, needed) {
  const cacheFile = path.join(cacheDir, 'subset-ranges.json');
  const table = fs.existsSync(cacheFile) ? JSON.parse(fs.readFileSync(cacheFile, 'utf8')) : {};
  const missing = () => [...needed].filter((name) => !table[name] && !NO_SCRIPT.has(name));
  if (missing().length) {
    const families = catalog()
      .filter((f) => (f.subsets ?? []).length > 1 && f.repository?.file)
      .sort((a, b) => b.subsets.length - a.subsets.length);
    for (const record of families) {
      if (!missing().length) break;
      let css = null;
      try {
        css = await fetchText(`https://fonts.googleapis.com/css2?family=${encodeURIComponent(record.family)}&display=block`);
      } catch {
        continue; // the API name of a family may differ from the catalogue's
      }
      for (const part of css.split('/*').slice(1)) {
        const name = part.slice(0, part.indexOf('*/')).trim();
        const list = part.match(/unicode-range:\s*([^;]+);/)?.[1];
        if (name && list) table[name] = parseUnicodeRanges(list);
      }
    }
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(cacheFile, JSON.stringify(table, null, 0));
  }
  return table;
}

/** "U+0460-052F, U+1C80-1C88" as pairs of code points. */
function parseUnicodeRanges(list) {
  return list.split(',').map((item) => {
    const [from, to] = item.trim().replace(/^U\+/i, '').split('-');
    return [parseInt(from, 16), parseInt(to ?? from, 16)];
  }).filter(([from, to]) => Number.isFinite(from) && Number.isFinite(to));
}

/** Characters of a further script that are kept per family for one line. */
const SCRIPT_CHARS = 96;
/** A script line is only set when this many letters of it come together. */
const SCRIPT_MIN_LETTERS = 4;

/** A letter of any script — the class a script line is built from. Punctuation,
 *  signs, symbols and the combining marks that open many a subset's range are
 *  no letter, so a line never begins with a floating accent. */
const LETTER = /^\p{L}$/u;
const isLetter = (code) => LETTER.test(String.fromCodePoint(code));

/**
 * The beginning of a subset's alphabet as this cut carries it: the covered code
 * points of the subset's ranges, in order, at most `limit` of them. Zero width
 * code points — the combining marks a range often starts with — are passed
 * over. The same set is put into the subset of the family, so a script line can
 * never ask for a character that was cut away.
 */
function scriptCharacters({ font, upem, ranges, limit = SCRIPT_CHARS }) {
  const chars = [];
  let scanned = 0;
  for (const [from, to] of ranges) {
    for (let code = from; code <= to; code += 1) {
      if (scanned++ > 4096 || chars.length >= limit) return chars.join('');
      if (!isLetter(code)) continue;
      const ch = String.fromCodePoint(code);
      if (!hasGlyph(font, ch)) continue;
      if (!advance(font, ch)) continue;
      chars.push(ch);
    }
  }
  return chars.join('');
}

/** That beginning, cut where the next character would leave the column. */
function scriptLine({ font, upem, size, characters }) {
  let line = '';
  for (const ch of characters) {
    if ((advance(font, line + ch) / upem) * size > COLUMN_PT) break;
    line += ch;
  }
  return line;
}

/**
 * Download, open and subset the files of one family, then drop the binaries
 * again: a chapter of a thousand cuts needs no more scratch space than the few
 * files of the family at hand, and nothing is left in the cache afterwards.
 * The characters of the further scripts are collected from the files first and
 * added to the subset text — a script line whose characters had been cut away
 * would set blank.
 */
async function loadFamilyFiles(family, cuts, text, ranges) {
  const wanted = new Map(); // local path → source URL
  for (const cut of cuts) {
    const local = path.join(fontDir(family), cut.filename);
    if (!wanted.has(local)) wanted.set(local, `${REPO}/${cut.dir}/${encodeURIComponent(cut.filename)}`);
  }
  const opened = new Map(); // local path → { data, face, upem }
  await pool([...wanted], 6, async ([local, url]) => {
    await fetchBuffer(url, local);
    opened.set(local, openFont(local));
  });
  const scripts = [...new Set(cuts.flatMap((c) => c.subsets ?? []))]
    .filter((name) => !NO_SCRIPT.has(name) && ranges?.[name]);
  const extra = new Set();
  if (scripts.length) {
    // Only the cut that carries the character set needs them — it is the one the
    // script lines are found on — so one file per family is scanned, not every
    // cut of it.
    const upright = cuts.filter((c) => !c.italic);
    const master = (upright.length ? upright : cuts)
      .reduce((a, b) => (Math.abs(b.weight - 400) < Math.abs(a.weight - 400) ? b : a));
    const face = opened.get(path.join(fontDir(family), master.filename));
    const font = instance(face.face, face.upem, cutVariations(master));
    for (const name of scripts) {
      for (const ch of scriptCharacters({ font, upem: face.upem, ranges: ranges[name] })) extra.add(ch);
    }
  }
  const subsetText = text + [...extra].join('');
  const files = new Map(); // local path → { base64, bytes, woff2, opened }
  await pool([...opened], 6, async ([local, face]) => {
    const cache = subsetCache();
    const key = crypto.createHash('sha1')
      .update(`${local}\u0000${fs.statSync(local).size}\u0000${subsetText}`)
      .digest('hex').slice(0, 32);
    const known = cache[key];
    if (known) {
      const woff2 = fs.readFileSync(path.join(SUBSET_DIR, `${key}.woff2`));
      files.set(local, { base64: woff2.toString('base64'), ...known, opened: face });
      return;
    }
    const source = fs.readFileSync(local);
    const woff2 = await subsetFont(source, subsetText, { targetFormat: 'woff2', noHinting: true });
    // The compressed subset hides the weight: a pixel face (Handjet, Bitcount,
    // Geist Pixel) presses to a tenth of itself, because its letters are made of
    // straight lines. So the uncompressed subset is weighed as well, and how far
    // it pressed is kept as a third measure.
    const raw = await subsetFont(source, subsetText, { targetFormat: 'truetype', noHinting: true });
    const entry = {
      bytes: raw.length,
      woff2: woff2.length,
      weight: outlineWeight(raw),
      ratio: raw.length / woff2.length,
    };
    cache[key] = entry;
    fs.mkdirSync(SUBSET_DIR, { recursive: true });
    fs.writeFileSync(path.join(SUBSET_DIR, `${key}.woff2`), woff2);
    files.set(local, { base64: woff2.toString('base64'), ...entry, opened: face });
  });
  fs.rmSync(fontDir(family), { recursive: true, force: true });
  // The heaviest cut decides, on both counts: a family whose subset is large
  // *and* whose letters carry many contours is the one that costs a page.
  const values = [...files.values()];
  return {
    files,
    bytes: Math.max(...values.map((f) => f.bytes)),
    weight: Math.max(...values.map((f) => f.weight ?? 0)),
    ratio: Math.max(...values.map((f) => f.ratio ?? 1)),
  };
}

/**
 * Chrome quantises the @page box to whole CSS pixels and lays the sheet out at
 * the size asked for, so a printed sheet comes back a fraction of a millimetre
 * wider than it was set. The page box is what the printer measures, so every
 * sheet is set to the sheet's own size — a whole book, title page included, has
 * to carry one box. Anything more than a point off means the layout is not the
 * sheet and must not be cropped silently.
 */
function setSheetBoxes(doc) {
  const sheetW = SHEET_IN.w * 72;
  const sheetH = SHEET_IN.h * 72;
  for (const page of doc.getPages()) {
    const box = page.getMediaBox();
    if (Math.abs(box.width - sheetW) > 1 || Math.abs(box.height - sheetH) > 1) {
      throw new Error(`page box ${box.width.toFixed(2)} × ${box.height.toFixed(2)} pt, expected ${sheetW.toFixed(2)} × ${sheetH.toFixed(2)} pt`);
    }
    page.setMediaBox(0, 0, sheetW, sheetH);
  }
  return doc;
}

/** One part of a chapter to PDF. Chrome gives up on a part now and then, so a
 *  part is asked a second time before the chapter counts as failed. */
async function printPart(htmlFile, pdfFile, index) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await printToPdf(htmlFile, pdfFile, { virtualTimeBudget: 240000, timeout: 600000 });
    } catch (error) {
      if (attempt >= 2) throw error;
      console.log(`  part ${index + 1} failed (${String(error.message).split('\n')[0].slice(0, 120)}) — trying again`);
    }
  }
}

// ------------------------------------------------------------ glyph pictures

/**
 * The page one block is drawn on: the chapter's own CSS and faces, the block at
 * the top left, on white — a picture of the text, not of a sheet.
 */
function rasterPage(block, cssText, faces, widthPt, topPt = 0) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>glyph block</title>
<style>
  * { box-sizing: border-box; }
${cssText}${faces}
  /* Everything after the chapter's own CSS says what a picture of a block needs
     and what the sheet would have given it anyway: no screen padding (the
     chapter adds 24px above the sheets, which would push the block down a whole
     line), white ground, the optical size at the file's default — and the same
     .cut wrapper the sheet uses, without which the rules that carry .cut (the
     10pt leading of the running text and its nowrap) never apply. */
  html, body { margin: 0; padding: 0; background: #fff; }
  body { font-optical-sizing: none; }
  /* The room the first line's ink stands over the block is given to the page as
     padding, so the block sits that much lower in the window and the ink that
     reaches over it is inside the picture instead of on its top edge. */
  .block { width: ${widthPt.toFixed(3)}pt; padding-top: ${topPt.toFixed(3)}pt; }
</style>
</head>
<body><div class="block"><div class="cut">${block}</div></div></body>
</html>
`;
}

/**
 * The character set and every running text of a heavy family as pictures at
 * RASTER_DPI, placed at exactly the size the text had: strip, band, legend and
 * coverage block stay text, and nothing on the sheet moves. The subset is left
 * declared but unused, so Chrome never embeds it and the contours of its letters
 * never reach the PDF.
 */
async function rasteriseUnit(unit, { name, cssText, faces }) {
  const jobs = [];
  // `topPt` and `botPt` are the room the block's first and last line stand over
  // and under its box: the window is that much taller, and the picture is set
  // back into the flow by the same amount, so the block keeps the height the
  // text had while its ink is no longer cut off at the box edge.
  const render = async (id, block, widthPt, heightPt, topPt = 0, botPt = 0) => {
    // The chapter's CSS is part of the key: the page the block is drawn on is
    // the sheet's CSS plus the little the picture needs, so a change to either
    // makes every picture drawn under it stale.
    const key = crypto.createHash('sha1')
      .update(`${block}\u0000${faces}\u0000${cssText}\u0000${widthPt.toFixed(3)}\u0000${heightPt.toFixed(3)}\u0000${topPt.toFixed(3)}\u0000${botPt.toFixed(3)}\u0000${RASTER_DPI}`)
      .digest('hex').slice(0, 16);
    const png = path.join(RASTER_DIR, `${name}-${id}-${key}.png`);
    const wPx = Math.ceil(widthPt * (96 / 72));
    const hPx = Math.ceil(heightPt * (96 / 72));
    if (!fs.existsSync(png)) {
      fs.mkdirSync(RASTER_DIR, { recursive: true });
      const htmlFile = `${png}.html`;
      fs.writeFileSync(htmlFile, rasterPage(block, cssText, faces, widthPt, topPt));
      try {
        // The faces are data URIs and the page has no work to wait for, so the
        // virtual clock is only there to let the font be parsed: a long budget
        // is spent waiting, not rendering — thirty seconds a picture is the
        // difference between three minutes and an hour for a chapter.
        await screenshotPng(htmlFile, png, {
          width: wPx,
          height: hPx,
          scale: RASTER_SCALE,
          virtualTimeBudget: 2000,
          timeout: 120000,
        });
      } finally {
        fs.rmSync(htmlFile, { force: true });
      }
      // A picture of text that compresses below this has lost its glyphs: better
      // to stop than to set a blank block into the book.
      const bytes = fs.statSync(png).size;
      if (bytes < 1500) {
        fs.rmSync(png, { force: true });
        throw new Error(`picture ${name}-${id} is ${bytes} B, which is no text — the block was not drawn`);
      }
    }
    const image = {
      file: png,
      // the picture is referenced by its path, not carried in the page: a
      // chapter's HTML would otherwise grow by a hundred megabytes, and Chrome
      // gives up on that long before it prints
      // The picture stands at exactly the size the block had. The window was
      // rounded up to whole CSS pixels, so the browser scales it back by a
      // fraction of a percent — better than letting a part of a point per block
      // add up: eight blocks would eat the reserve that keeps descenders off
      // the foot of the sheet.
      wPt: +widthPt.toFixed(3),
      hPt: +heightPt.toFixed(3),
      topPt: +topPt.toFixed(3),
      botPt: +botPt.toFixed(3),
      px: [wPx * RASTER_SCALE, hPx * RASTER_SCALE],
    };
    return image;
  };
  jobs.push(async () => {
    // The block the picture stands in for carries the descender room as its own
    // padding, so that room is part of the height; the ascender room of its
    // first line the text block does not carry, so the picture holds it and
    // gives it back to the flow with a negative margin.
    const top = unit.ascenderRoom.charset;
    unit.master.charsetImage = await render('charset', charsetBlock(unit.master, unit.descenderRoom.charset, unit.charsetLines),
      COLUMN_PT, top + unit.charsetLines.length * unit.master.leading + unit.descenderRoom.charset, top);
  });
  for (const [index, cut] of unit.cuts.entries()) {
    if (!cut.sampleLines.length) continue;
    jobs.push(async () => {
      // The sheet's running text is set solid and carries no room of its own:
      // its first line stands over the block and its last under it, into the
      // descender room the grid reserves. The picture holds both.
      const top = Math.max(0, cut.textOverhangTop);
      const bottom = Math.max(0, cut.textOverhang);
      cut.image = await render(`cut${index}`, sampleBlock(cut), CELL_PT,
        top + cut.sampleLines.length * SAMPLE_PT + bottom, top, bottom);
    });
  }
  // Eight at a time, the same number of Chrome processes the PDF helper allows:
  // a picture is a browser start, not a computation.
  await pool(jobs, 8, (job) => job());
  const images = [unit.master.charsetImage, ...unit.cuts.map((c) => c.image)].filter(Boolean);
  return {
    family: unit.family,
    images: images.length,
    pixels: images.reduce((a, i) => a + i.px[0] * i.px[1], 0),
    bytes: images.reduce((a, i) => a + fs.statSync(i.file).size, 0),
  };
}

/**
 * Chrome writes every picture at eight bits per channel. A print file wants the
 * sheet's glyph pictures as one bit, black on white, so the processor images
 * them instead of halftoning them: each picture is decoded, thresholded and
 * written back as DeviceGray at one bit per pixel — the same pixels, an eighth
 * of the samples. Nothing about the placement changes.
 */
function bilevelImages(doc, threshold = 128) {
  const ctx = doc.context;
  let count = 0;
  let pixels = 0;
  let totalInk = 0;
  let before = 0;
  let after = 0;
  for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
    const dict = obj && typeof obj === 'object' ? obj.dict : null;
    if (!(dict instanceof PDFDict)) continue;
    if (dict.get(PDFName.of('Subtype'))?.asString?.() !== '/Image') continue;
    const width = dict.get(PDFName.of('Width'))?.asNumber?.();
    const height = dict.get(PDFName.of('Height'))?.asNumber?.();
    if (!width || !height) continue;
    const bits = dict.get(PDFName.of('BitsPerComponent'))?.asNumber?.() ?? 8;
    const space = dict.get(PDFName.of('ColorSpace'));
    const spaceName = space?.asString?.();
    if (bits === 1 && spaceName === '/DeviceGray') continue; // already one bit
    const filter = dict.get(PDFName.of('Filter'))?.asString?.();
    if (filter !== '/FlateDecode') throw new Error(`image ${ref.objectNumber}: filter ${filter} cannot be set to one bit`);
    let components = null;
    if (space?.asArray) {
      const array = space.asArray();
      if (array[0]?.asString?.() === '/ICCBased') {
        components = ctx.lookup(array[1])?.dict?.get(PDFName.of('N'))?.asNumber?.() ?? null;
      }
    } else if (spaceName === '/DeviceRGB' || spaceName === '/CalRGB') components = 3;
    else if (spaceName === '/DeviceGray' || spaceName === '/CalGray') components = 1;
    else if (spaceName === '/DeviceCMYK') components = 4;
    if (!components) throw new Error(`image ${ref.objectNumber}: colour space ${spaceName ?? '(array)'} not handled`);
    const data = zlib.inflateSync(Buffer.from(obj.contents));
    const stride = width * components;
    if (data.length < stride * height) throw new Error(`image ${ref.objectNumber}: ${data.length} B is less than ${width}×${height}×${components}`);
    const rowBytes = (width + 7) >> 3;
    const packed = Buffer.alloc(rowBytes * height, 0xff); // white by default
    let ink = 0;
    for (let y = 0; y < height; y += 1) {
      const src = y * stride;
      const dst = y * rowBytes;
      for (let x = 0; x < width; x += 1) {
        const i = src + x * components;
        const value = components === 1 ? data[i]
          : components === 3 ? (data[i] * 299 + data[i + 1] * 587 + data[i + 2] * 114) / 1000
            : 255 * (1 - Math.min(1, data[i] / 255 + data[i + 3] / 255));
        if (value < threshold) {
          packed[dst + (x >> 3)] &= ~(0x80 >> (x & 7)); // 0 is black
          ink += 1;
        }
      }
    }
    // A sheet's glyph picture always carries letters; an empty one means the
    // block was never drawn, and that must stop the build, not print.
    if (!ink) throw new Error(`picture ${ref.objectNumber}: ${width}×${height} px without a single black pixel`);
    totalInk += ink;
    const stream = zlib.deflateSync(packed, { level: 9 });
    // PDFDict has no bare constructor: without the context its internal map is
    // missing and the first set() throws.
    const out = PDFDict.withContext(ctx);
    out.set(PDFName.of('Type'), PDFName.of('XObject'));
    out.set(PDFName.of('Subtype'), PDFName.of('Image'));
    out.set(PDFName.of('Width'), PDFNumber.of(width));
    out.set(PDFName.of('Height'), PDFNumber.of(height));
    out.set(PDFName.of('ColorSpace'), PDFName.of('DeviceGray'));
    out.set(PDFName.of('BitsPerComponent'), PDFNumber.of(1));
    out.set(PDFName.of('Filter'), PDFName.of('FlateDecode'));
    out.set(PDFName.of('Length'), PDFNumber.of(stream.length));
    before += obj.contents.length;
    after += stream.length;
    pixels += width * height;
    count += 1;
    ctx.assign(ref, PDFRawStream.of(out, stream));
  }
  return { count, pixels, ink: totalInk, coverage: pixels ? totalInk / pixels : 0, before, after };
}

/**
 * Chrome cannot print a whole chapter in one go — 21 MB of HTML and fifteen
 * hundred font subsets come out as an empty file — so the chapter goes to press
 * in parts, which are merged into one PDF afterwards.
 */
async function printChapter(headOf, pages, chapter, pdfFile) {
  const sheet = (page) => pageMarkup(page, chapter);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'latin-ext-'));
  try {
    const parts = [];
    const partsOfPages = Math.ceil(pages.length / PAGES_PER_PRINT);
    for (let i = 0; i < pages.length; i += PAGES_PER_PRINT) {
      const chunk = pages.slice(i, i + PAGES_PER_PRINT);
      const htmlFile = path.join(tmp, `chunk-${parts.length}.html`);
      const partFile = path.join(tmp, `chunk-${parts.length}.pdf`);
      console.log(`  part ${parts.length + 1} of ${partsOfPages}: pages ${i + 1}–${i + chunk.length}`);
      fs.writeFileSync(htmlFile, `${headOf(chunk)}\n${chunk.map(sheet).join('\n')}\n</body>\n</html>\n`);
      const info = await printPart(htmlFile, partFile, parts.length);
      if (!info.pages) throw new Error(`chunk ${parts.length} printed empty`);
      parts.push({ file: partFile, pages: info.pages });
      fs.rmSync(htmlFile, { force: true });
    }
    const merged = await PDFDocument.create();
    for (const part of parts) {
      const doc = await PDFDocument.load(fs.readFileSync(part.file));
      const copied = await merged.copyPages(doc, doc.getPageIndices());
      for (const page of copied) merged.addPage(page);
    }
    setSheetBoxes(merged);
    // The sheet's glyph pictures are set to one bit before the file is written,
    // so the processor images them instead of halftoning them.
    const images = bilevelImages(merged);
    fs.writeFileSync(pdfFile, await merged.save());
    return { parts: parts.length, images };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function buildChapter(chapter, outDir, { withPdf = true, noPrint = false } = {}) {
  const { subsets: metaSubsets, meta } = await loadMetaSubsets(CACHE);
  const text = `${CHARSET_LINES.join('')}${LOREM}`;
  // The unicode ranges of every subset this chapter meets, so the character set
  // of a family can open with the beginnings of the scripts it carries.
  const ranges = await loadSubsetRanges(CACHE, new Set(chapter.blocks.flatMap((b) => b.subsets ?? [])));
  const byFamily = new Map();
  for (const block of chapter.blocks) {
    if (!byFamily.has(block.family)) byFamily.set(block.family, []);
    byFamily.get(block.family).push(block);
  }

  const cssText = css(CHAPTERS.indexOf(chapter.category));
  // The label faces and the blank fallback are declared for the sheet below; the
  // pictures need them as well — without 'Leer' a character the family does not
  // carry falls back to the browser's Times instead of staying empty.
  const metaFaces = metaSubsets.map((s) => `  @font-face { font-family: 'Meta'; src: url(data:font/woff2;base64,${s.data.toString('base64')}) format('woff2'); font-weight: ${META_RANGE}; font-style: normal; font-display: block; }`).join('\n');
  const leer = fs.readFileSync(path.join(ROOT, 'assets', 'Empty-Regular.ttf')).toString('base64');
  const leerFace = `  @font-face { font-family: 'Leer'; src: url(data:font/ttf;base64,${leer}) format('truetype'); font-weight: 100 900; font-style: normal; font-display: block; }`;
  const faceRules = new Map(); // face key → the @font-face rules of that family
  const faceOrder = []; // the keys, in the order the families are set
  const units = [];
  const rasterised = [];
  const rasterDry = [];
  for (const [family, cuts] of byFamily) {
    const key = `F${units.length}`;
    faceOrder.push(key);
    faceRules.set(key, []);
    const { files, bytes: subsetBytes, weight: outline, ratio } = await loadFamilyFiles(family, cuts, text, ranges);
    saveSubsetCache(); // survives a kill: the next run reads instead of subsetting
    const seen = new Set();
    for (const cut of cuts) {
      const local = path.join(fontDir(family), cut.filename);
      if (seen.has(local)) continue;
      seen.add(local);
      faceRules.get(key).push(`  @font-face { font-family: '${key}'; src: url(data:font/woff2;base64,${files.get(local).base64}) format('woff2'); font-weight: ${cut.variable ? `${cut.axis?.min ?? 100} ${cut.axis?.max ?? 900}` : cut.weight}; font-style: ${cut.italic ? 'italic' : 'normal'}; font-display: block; }`);
    }
    const opened = (cut) => {
      const face = files.get(path.join(fontDir(family), cut.filename)).opened;
      return {
        font: instance(face.face, face.upem, cutVariations(cut)),
        upem: face.upem,
        face: face.face,
      };
    };
    // Display and handwriting set a family that comes in a single weight with a
    // doubled character set and without the lorem texts.
    const singleWeight = new Set(cuts.map((c) => c.weight)).size === 1;
    const showcase = singleWeight && (chapter.category === 'Display' || chapter.category === 'Handwriting');
    const unit = unitOf(family, cuts.map((c) => ({ ...c, face: key })), opened, cuts[0].subsets, meta,
      { largeCharset: showcase, noSample: showcase, ranges, license: cuts[0].license });
    units.push(unit);
    const dense = outline > rasterMinWeight || ratio >= RASTER_MIN_COMPRESSION;
    if (subsetBytes > rasterMinBytes && dense) {
      const summary = `${(subsetBytes / 1024).toFixed(0).padStart(5)} KB raw, ${Math.round(outline).toString().padStart(5)} B/glyph, ${ratio.toFixed(1)}×  ${family}`;
      if (flags.has('raster-dry')) {
        rasterDry.push(summary);
        continue;
      }
      console.log(`  pictures: ${family} — ${(subsetBytes / 1024).toFixed(0)} KB uncompressed, ${Math.round(outline)} B per glyph, ${ratio.toFixed(1)}× compression`);
      rasterised.push(await rasteriseUnit(unit, {
        name: `${slug(chapter.category)}-${slug(family)}`,
        cssText,
        faces: [faceRules.get(key).join('\n'), metaFaces, leerFace].join('\n'),
      }));
    }
  }

  if (flags.has('raster-dry')) {
    rasterDry.sort();
    console.log(`  ${rasterDry.length} families would be drawn as pictures (over ${(rasterMinBytes / 1024).toFixed(0)} KB uncompressed and ${rasterMinWeight} bytes per glyph):`);
    for (const line of rasterDry) console.log(`    ${line}`);
    process.exit(0);
  }

  const pages = paginate(units);
  // The licence kinds of this chapter's families, one count per family, for the
  // imprint of the book the chapter is bound into.
  const licenses = {};
  for (const blocks of byFamily.values()) {
    const code = blocks[0].license ?? 'unknown';
    licenses[code] = (licenses[code] ?? 0) + 1;
  }
  const continued = [...new Set(pages.flatMap((p) => p.blocks.filter((b) => b.from > 0).map((b) => b.unit.family)))];
  const sheetOf = new Map(); // family → the sheets its entry runs over
  for (const page of pages) {
    for (const block of page.blocks) {
      const sheets = sheetOf.get(block.unit.family) ?? [];
      if (sheets[sheets.length - 1] !== page.number) sheets.push(page.number);
      sheetOf.set(block.unit.family, sheets);
    }
  }
  // Lino.html's trick: a blank font as the last family in every stack, so a
  // character the specimen does not carry stays empty instead of turning into
  // Times. Its glyphs are all zero ink and zero advance.

  /**
   * The head of one part: only the faces of the families that stand on its
   * sheets. A part that carried the whole chapter's fonts ran to seventy
   * megabytes and made Chrome give up on it.
   */
  const headOf = (partPages) => {
    const used = new Set();
    for (const page of partPages) {
      for (const block of page.blocks) for (const cut of block.unit.cuts) used.add(cut.face);
    }
    const fonts = faceOrder.filter((key) => used.has(key)).flatMap((key) => faceRules.get(key));
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>latin-ext · ${escapeHtml(chapter.category)}</title>
<style>${cssText}${fonts.join('\n')}
${metaFaces}
  @font-face { font-family: 'Leer'; src: url(data:font/ttf;base64,${leer}) format('truetype'); font-weight: 100 900; font-style: normal; font-display: block; }
</style>
</head>
<body>`;
  };
  fs.mkdirSync(outDir, { recursive: true });
  const name = slug(chapter.category);
  const htmlFile = path.join(outDir, `${name}.html`);
  const html = `${headOf(pages)}\n${pages.map((page) => pageMarkup(page, chapter)).join('\n')}\n</body>\n</html>\n`;
  fs.writeFileSync(htmlFile, html);

  const pdfFile = path.join(outDir, `${name}.pdf`);
  let pdf = null;
  let pdfWarning = null;
  let chunks = 0;
  let images = null;
  if (withPdf && !noPrint) {
    const result = await printChapter(headOf, pages, chapter, pdfFile);
    chunks = result.parts;
    images = result.images;
    pdf = await pdfInfo(pdfFile);
    if (pdf.pages !== pages.length) pdfWarning = `PDF has ${pdf.pages} pages, expected ${pages.length}`;
  } else if (fs.existsSync(pdfFile)) pdf = await pdfInfo(pdfFile);

  const shrunk = units.flatMap((u) => u.shrunk.map((c) => `${c.family} ${c.weightName} → ${c.size} pt`));
  return {
    category: chapter.category,
    families: chapter.families,
    cuts: chapter.blocks.length,
    entries: units.length,
    italics: units.reduce((a, u) => a + u.italics, 0),
    pages: pages.length,
    licenses,
    continued: continued.map((family) => ({ family, sheets: sheetOf.get(family) })),
    chunks,
    raster: rasterised,
    images,
    capPt: CAP_PT,
    html: htmlFile,
    bytes: html.length,
    pdf: pdf ? { file: pdf.file, pages: pdf.pages, sizes: pdf.sizes, bytes: pdf.bytes } : null,
    pdfWarning,
    descenderRoom: {
      charset: Math.max(...units.map((u) => u.descenderRoom.charset)),
      text: Math.max(...units.map((u) => u.descenderRoom.text)),
    },
    widestPt: Math.max(...units.map((u) => u.widestPt)),
    widestFamily: units.reduce((a, b) => (a.widestPt >= b.widestPt ? a : b)).family,
    shrunk,
    tallest: units.reduce((a, b) => (a.height >= b.height ? a : b)),
  };
}

// ------------------------------------------------------------------ title pages

/** The characters a title page sets, for the subset of the title face: the
 *  author's name carries an umlaut, the imprint a middle dot. */
const TITLE_TEXT = [...Array(95)].map((_, i) => String.fromCharCode(32 + i)).join('')
  + '\u00b7\u2013\u2014\u00e4\u00f6\u00fc\u00c4\u00d6\u00dc\u00df';
/** The golden section; its powers carry every proportion of the title page. */
const PHI = 1.618033988749895;
const PHI2 = PHI * PHI;
const PHI4 = PHI2 * PHI2;
/** The four hues the year and the rule are set in. */
const HUES = ['#4285F4', '#EA4335', '#FBBC05', '#34A853'];
/** The licence kinds the catalogue uses, as the imprint names them. */
const LICENSE_NAMES = {
  OFL: 'SIL Open Font License 1.1',
  APACHE2: 'Apache License 2.0',
  UFL: 'Ubuntu Font Licence 1.0',
  CC0: 'CC0 1.0 Universal',
  MIT: 'MIT License',
};

/** The date and the place the edition is signed with. */
const EDITION_DATE = '27 December 2026';

/** The preface, in English, as asked: how the overview is made, whom it thanks
 *  and where the next edition is worked on. */
const PREFACE = [
  'This is my favourite overview.',
  'Every family in this book is set the same way: the coverage the family declares, the cuts it ships, a character set at a measured cap height, and the beginning of every further script it carries. Nothing is redrawn and nothing is guessed — each entry is measured from the font binary itself, the sheets are set from the fonts as they were published, and the pages are printed in black on white, so that the letterforms and not the layout carry the sheet.',
  'I call it an overview because that is what it wants to be: all families that carry the latin extended set, in the order of their class, one entry after another, with the year, the designers and the licence of each. It comes from the fonts’ own metadata, their repositories and their licence files, and from a great many hours of looking at letters.',
  'What I like most about this work is how much it owes to others. The families in it come from hundreds of designers, type foundries and volunteers, and from many traditions of writing — Latin, Greek, Cyrillic, Devanagari, Arabic, Hebrew, Ethiopic, Adlam, Tifinagh, CJK and more. Each of them is an invitation to pick up an idea one had not thought of before, and I thank everyone who drew, engineered, corrected and published them.',
  'A catalogue like this is needed in such clarity: to leaf through, to browse, to be enriched by new ideas — and to find quiet in the observation of details.',
  'Notes and additions for next year’s edition are welcome, and so is everyone who wants to work on it: the project lives at github.com/jrgdrs/LFTS. A new edition of the annual overview is announced for next year.',
];

/**
 * The front matter of one book: half title, its blank back, the title page, the
 * imprint and the preface — one sheet each, so the chapter behind it begins on a
 * right hand page. Type and the four hues, no ornaments.
 */
function frontMatterMarkup(book, manifest, faces, leer) {
  const W = PAGE.w * 72;
  const H = PAGE.h * 72;
  const bleed = BLEED_IN * 72;
  const m = +(W / PHI4).toFixed(2); // 73.5 pt of side margin
  const head = +(H / PHI4).toFixed(2); // 105.1 pt of head and foot margin
  const gap = +(m / PHI).toFixed(2);
  const size = (n) => +(8 * Math.pow(PHI, n)).toFixed(2); // 8 pt, one golden step at a time
  const body = size(0.5); // 10.17 pt: the preface
  const leading = +(body * 1.5).toFixed(2);
  const chapters = book.chapters.map((category) => manifest.chapters[category]);
  const parts = book.chapters.map((category, i) => [`<b>${category}</b>`, `${chapters[i].families} families`,
    `${chapters[i].cuts} cuts`, `${chapters[i].pages} pages`]);
  const line = (i) => parts.map((p) => `<span>${p[i]}</span>`).join('');
  const title = book.name.replace(/^Libre Fonts Type Specimen 2026 - /, '');
  const hue = (i) => HUES[i % HUES.length];
  const digits = '2026'.split('').map((d, i) => `<span style="color:${hue(i)}">${d}</span>`).join('');
  const bars = [0, 1, 2, 3].map((i) => `<i style="background:${hue(i)}"></i>`).join('');
  const imprint = [
    `Libre Fonts Type Specimen 2026 — ${title}`,
    'Jörg Drees',
    `First edition, ${EDITION_DATE}`,
    'Notes, additions and contributions: github.com/jrgdrs/LFTS',
  ];
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${escapeHtml(book.name)}</title>
<style>
  @page { size: ${SHEET_IN.w}in ${SHEET_IN.h}in; margin: 0; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  body { background: #8f8f8f; font-optical-sizing: none;
    font-family: 'Title', 'Leer', sans-serif; color: #202124; }
  .sheet { position: relative; width: ${SHEET_IN.w}in; height: ${SHEET_IN.h}in;
    overflow: hidden; background: #fff;
    -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .sheet.recto { padding: ${bleed}pt ${bleed}pt ${bleed}pt 0; }
  .sheet.verso { padding: ${bleed}pt 0 ${bleed}pt ${bleed}pt; }
  .type { position: absolute; top: ${bleed + head}pt; bottom: ${bleed + head}pt;
    display: flex; flex-direction: column; justify-content: space-between; }
  .recto > .type { left: ${m}pt; right: ${bleed + m}pt; }
  .verso > .type { left: ${bleed + m}pt; right: ${m}pt; }
  .type.foot { justify-content: flex-end; }
  .label { font-size: ${size(1)}pt; font-weight: 500; letter-spacing: .16em; text-transform: uppercase; }
  .year { font-size: ${size(5)}pt; font-weight: 500; line-height: ${size(5)}pt; letter-spacing: -.02em; }
  .rule { display: flex; height: ${size(0)}pt; margin: ${+(gap / PHI).toFixed(2)}pt 0 0; }
  .rule i { flex: 1; }
  .headline { font-size: ${size(3)}pt; font-weight: 700; line-height: ${+(size(3) * 1.04).toFixed(2)}pt;
    letter-spacing: -.01em; margin-top: ${+(gap / PHI).toFixed(2)}pt; }
  .list { display: grid; grid-template-columns: repeat(${book.chapters.length}, 1fr);
    gap: 0 ${size(1)}pt; font-size: ${size(1)}pt; line-height: ${(size(1) * PHI).toFixed(2)}pt; }
  .list b { font-weight: 700; }
  .list span { display: block; }
  .list { margin-top: ${gap}pt; }
  .imprint { font-size: ${size(1)}pt; line-height: ${(size(1) * PHI).toFixed(2)}pt; }
  .imprint .licence { color: #5f6368; font-size: ${size(0)}pt; line-height: ${(size(0) * PHI).toFixed(2)}pt; }
  .half { font-size: ${size(1)}pt; font-weight: 500; letter-spacing: .16em; text-transform: uppercase; }
  .preface { font-size: ${body}pt; line-height: ${leading}pt; }
  .preface .label { margin-bottom: ${+(gap / PHI).toFixed(2)}pt; }
  .preface p { margin: 0 0 ${+(body * 0.8).toFixed(2)}pt; }
  .preface .sign { margin-top: ${+(gap / PHI).toFixed(2)}pt; font-style: italic; }
  .imprint-block { font-size: ${size(0)}pt; line-height: ${(size(0) * PHI).toFixed(2)}pt; }
  .imprint-block .head { text-transform: uppercase; letter-spacing: .16em; font-weight: 500;
    margin-bottom: ${+(gap / PHI).toFixed(2)}pt; }
  @media screen { body { padding: 24px 0; } .sheet { margin: 0 auto 24px; box-shadow: 0 6px 28px rgba(0,0,0,.35); } }
  @media print { body { background: none; padding: 0; } .sheet { margin: 0; box-shadow: none; }
    .sheet + .sheet { break-before: page; } }
${faces.map((f) => `  @font-face { font-family: 'Title'; src: url(data:font/woff2;base64,${f.data}) format('woff2'); font-weight: 400 700; font-style: ${f.style}; font-display: block; }`).join('\n')}
  @font-face { font-family: 'Leer'; src: url(data:font/ttf;base64,${leer}) format('truetype'); font-weight: 100 900; font-display: block; }
</style>
</head>
<body>
<div class="sheet recto">
  <div class="type"><div class="half">Libre Fonts Type Specimen</div></div>
</div>
<div class="sheet verso"></div>
<div class="sheet recto">
  <div class="type">
    <div>
      <div class="label">Libre Fonts Type Specimen</div>
      <div class="year">${digits}</div>
      <div class="rule">${bars}</div>
      <div class="headline">${escapeHtml(title)}</div>
      <div class="list">${[line(0), line(1), line(2), line(3)].map((l) => `<div>${l}</div>`).join('')}</div>
    </div>
    <div class="imprint">
      <div>Compiled by Jörg Drees</div>
    </div>
  </div>
</div>
<div class="sheet verso">
  <div class="type foot">
    <div class="imprint-block">
      <div class="head">Impressum</div>
      ${imprint.map((line) => `<div>${escapeHtml(line)}</div>`).join('\n      ')}
    </div>
  </div>
</div>
<div class="sheet recto">
  <div class="type">
    <div class="preface">
      <div class="label">Preface</div>
      ${PREFACE.map((paragraph) => `<p>${escapeHtml(paragraph)}</p>`).join('\n      ')}
      <div class="sign">Jörg Drees, ${EDITION_DATE}</div>
    </div>
  </div>
</div>
</body>
</html>
`;
}

/** Google Sans, subset to what a title page sets, as the two styles. */
async function loadTitleFonts(cacheDir) {
  const dir = path.join(cacheDir, 'google-sans');
  fs.mkdirSync(dir, { recursive: true });
  const faces = [];
  for (const [style, file] of [['normal', 'GoogleSans[GRAD,opsz,wght].ttf'], ['italic', 'GoogleSans-Italic[GRAD,opsz,wght].ttf']]) {
    const local = path.join(dir, file.replace(/[^\w.]+/g, '-'));
    await fetchBuffer(`${REPO}/ofl/googlesans/${encodeURIComponent(file)}`, local);
    const woff2 = await subsetFont(fs.readFileSync(local), TITLE_TEXT, { targetFormat: 'woff2', noHinting: true });
    faces.push({ style, data: woff2.toString('base64') });
  }
  return faces;
}

/** How many sheets the front matter holds: half title, its blank back, the
 *  title page, the imprint, the preface. */
const FRONT_SHEETS = 5;

/** The front matter of one book, printed as one document. */
async function renderFrontMatter(book, manifest, outDir) {
  const faces = await loadTitleFonts(CACHE);
  const leer = fs.readFileSync(path.join(ROOT, 'assets', 'Empty-Regular.ttf')).toString('base64');
  const htmlFile = path.join(outDir, `${book.file}-front.html`);
  fs.writeFileSync(htmlFile, frontMatterMarkup(book, manifest, faces, leer));
  const pdfFile = path.join(outDir, `${book.file}-front.pdf`);
  const info = await printToPdf(htmlFile, pdfFile, { virtualTimeBudget: 240000, timeout: 600000 });
  if (info.pages !== FRONT_SHEETS) throw new Error(`front matter printed ${info.pages} pages, expected ${FRONT_SHEETS}`);
  fs.writeFileSync(pdfFile, await setSheetBoxes(await PDFDocument.load(fs.readFileSync(pdfFile))).save());
  return { file: pdfFile, pages: info.pages };
}

/** The cover sheet in millimetres, as the printer measured it: back, spine and
 *  front on one untrimmed sheet, the bleed included. */
const COVER = {
  full: { w: 388.72, h: 260.35 },
  page: { w: 177.8, h: 254 }, // front and back, trimmed
  safe: { w: 174.62, h: 247.65 }, // inset 1.59 mm across, 3.175 mm up and down
  spine: { w: 26.77 },
  spineSafe: { w: 23.59, h: 247.65 },
  bleed: 3.17,
  padding: 12, // clear space the type keeps to the trim, on every side
  barcode: 6.35, // kept free on the back cover for the barcode
};
const MM_PT = 72 / 25.4;
/** The ground of the cover: CMYK 70/0/0/100, as the printer asked for it. */
const COVER_INK = [0.7, 0, 0, 1];
/** The spine of a book is set smaller than the title: 10 pt, letterspaced. */
const SPINE_PT = 10;

const BOOKS = [
  {
    name: 'Libre Fonts Type Specimen 2026 - Sans Serif',
    file: 'libre-fonts-type-specimen-2026-sans-serif',
    spine: 'Libre Fonts 2026 - Sans',
    chapters: ['Sans Serif'],
  },
  {
    name: 'Libre Fonts Type Specimen 2026 - Serif, Display, Handwriting, Monospace',
    file: 'libre-fonts-type-specimen-2026-serif-display-handwriting-monospace',
    spine: 'Libre Fonts 2026 - Serif, Display, Handwriting, Monospace',
    chapters: ['Serif', 'Display', 'Handwriting', 'Monospace'],
  },
];

/** Millimetres as the PDF measures them. */
const mm = (value) => +(value * MM_PT).toFixed(3);

/** The type ladder of a title block: 8 pt, stepped by the golden ratio. */
const titleSize = (n) => +(8 * Math.pow(PHI, n)).toFixed(2);
/** The air between the groups of that block: 28.08 pt. */
const TITLE_GAP_PT = +(+(PAGE.w * 72 / PHI4).toFixed(2) / PHI).toFixed(2);

/**
 * The title block: the work's name, the year in the four hues, the rule, the
 * chapter line and the chapter table. The title page, the front cover and the
 * simulations all set the same one.
 */
function titleBlockMarkup(book, manifest) {
  const chapters = book.chapters.map((category) => manifest.chapters[category]);
  const parts = book.chapters.map((category, i) => [`<b>${category}</b>`, `${chapters[i].families} families`,
    `${chapters[i].cuts} cuts`, `${chapters[i].pages} pages`]);
  const line = (i) => parts.map((p) => `<span>${p[i]}</span>`).join('');
  const hue = (i) => HUES[i % HUES.length];
  const digits = '2026'.split('').map((d, i) => `<span style="color:${hue(i)}">${d}</span>`).join('');
  const bars = [0, 1, 2, 3].map((i) => `<i style="background:${hue(i)}"></i>`).join('');
  const title = book.name.replace(/^Libre Fonts Type Specimen 2026 - /, '');
  return {
    digits,
    bars,
    title,
    // the year on the spine is in the four hues, as it is on the front
    spineText: escapeHtml(book.spine).replace('2026', digits),
    markup: `<div class="label">Libre Fonts Type Specimen</div>
      <div class="year">${digits}</div>
      <div class="rule">${bars}</div>
      <div class="headline">${escapeHtml(title)}</div>
      <div class="list">${[line(0), line(1), line(2), line(3)].map((l) => `<div>${l}</div>`).join('')}</div>`,
  };
}

/** What that block needs — the same numbers on the page, on the cover and in
 *  the simulations. The width of its table comes from `--chapters`. */
const titleBlockCss = `
  .label { font-size: ${titleSize(1)}pt; font-weight: 500; letter-spacing: .16em; text-transform: uppercase; }
  .year { font-size: ${titleSize(5)}pt; font-weight: 500; line-height: ${titleSize(5)}pt; letter-spacing: -.02em; }
  .rule { display: flex; height: ${titleSize(0)}pt; margin: ${TITLE_GAP_PT}pt 0 0; }
  .rule i { flex: 1; }
  .headline { font-size: ${titleSize(3)}pt; font-weight: 700; line-height: ${+(titleSize(3) * 1.04).toFixed(2)}pt;
    letter-spacing: -.01em; margin-top: ${TITLE_GAP_PT}pt; }
  .list { display: grid; grid-template-columns: repeat(var(--chapters, 1), 1fr); gap: 0 ${titleSize(1)}pt;
    font-size: ${titleSize(1)}pt; line-height: ${(titleSize(1) * PHI).toFixed(2)}pt;
    margin-top: ${+(TITLE_GAP_PT * PHI).toFixed(2)}pt; }
  .list b { font-weight: 700; }
  .list span { display: block; }
  .compiled { font-size: ${titleSize(1)}pt; }`;

/**
 * The cover of one book on one sheet: the back cover carrying the imprint, the
 * spine running upwards, and the title page of the book block on the front.
 * Everything is set white on the dark ground; the four hues stay as in the book.
 * The ground itself is not drawn here — it is the CMYK fill the cover is laid on.
 */
function coverMarkup(book, manifest, faces, leer) {
  const { full, page, spine, spineSafe, bleed } = COVER;
  const block = titleBlockMarkup(book, manifest);
  // the trimmed areas side by side: back, spine, front
  const spineLeft = bleed + page.w;
  const frontLeft = bleed + page.w + spine.w;
  // the type keeps this much clear space to the trim on every side; the spine
  // text sits centred in the spine's own safe width, which the padding cannot
  // hold, and keeps the same clearance at head and foot
  const pad = COVER.padding;
  const spineAcross = (spine.w - spineSafe.w) / 2;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${escapeHtml(book.name)} — cover</title>
<style>
  @page { size: ${full.w}mm ${full.h}mm; margin: 0; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; background: none; }
  .cover { position: relative; width: ${full.w}mm; height: ${full.h}mm; overflow: hidden;
    background: none; color: #fff; font-optical-sizing: none;
    font-family: 'Title', 'Leer', sans-serif;
    -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .zone { position: absolute; display: flex; flex-direction: column; }
  .front { left: ${(frontLeft + pad).toFixed(2)}mm; top: ${(bleed + pad).toFixed(2)}mm;
    width: ${(page.w - 2 * pad).toFixed(2)}mm; height: ${(page.h - 2 * pad).toFixed(2)}mm;
    justify-content: space-between; }
  .spine { left: ${(spineLeft + spineAcross).toFixed(2)}mm; top: ${(bleed + pad).toFixed(2)}mm;
    width: ${spineSafe.w}mm; height: ${(page.h - 2 * pad).toFixed(2)}mm;
    align-items: center; justify-content: center; }
  .spine span { writing-mode: vertical-rl; transform: rotate(180deg); text-align: center;
    font-size: ${SPINE_PT}pt; font-weight: 500; letter-spacing: .14em; text-transform: uppercase; }
  .spine i { font-style: normal; }
${titleBlockCss}
  @media print { body { background: none; padding: 0; } .cover { margin: 0; } }
  @media screen { body { background: #8f8f8f; padding: 24px 0; } .cover { margin: 0 auto; } }
${faces.map((f) => `  @font-face { font-family: 'Title'; src: url(data:font/woff2;base64,${f.data}) format('woff2'); font-weight: 400 700; font-style: ${f.style}; font-display: block; }`).join('\n')}
  @font-face { font-family: 'Leer'; src: url(data:font/ttf;base64,${leer}) format('truetype'); font-weight: 100 900; font-display: block; }
</style>
</head>
<body>
<div class="cover">
  <div class="zone spine"><span>${block.spineText}</span></div>
  <div class="zone front" style="--chapters:${book.chapters.length}">
    <div>${block.markup}</div>
    <div class="compiled">Compiled by Jörg Drees</div>
  </div>
</div>
</body>
</html>
`;
}

/**
 * The cover as one PDF: the printed type — drawn on nothing — laid over the
 * ground, a DeviceCMYK fill of 70/0/0/100 over the whole sheet. Drawing the
 * ground here instead of in the page keeps it CMYK in the file the printer gets.
 */
async function renderCover(book, manifest, outDir) {
  const faces = await loadTitleFonts(CACHE);
  const leer = fs.readFileSync(path.join(ROOT, 'assets', 'Empty-Regular.ttf')).toString('base64');
  const htmlFile = path.join(outDir, `${book.file}-cover.html`);
  fs.writeFileSync(htmlFile, coverMarkup(book, manifest, faces, leer));
  const content = path.join(outDir, `${book.file}-cover-type.pdf`);
  const printed = await printToPdf(htmlFile, content, { virtualTimeBudget: 240000, timeout: 600000 });
  if (printed.pages !== 1) throw new Error(`cover printed ${printed.pages} pages, expected one`);
  const width = mm(COVER.full.w);
  const height = mm(COVER.full.h);
  const doc = await PDFDocument.create();
  const page = doc.addPage([width, height]);
  page.drawRectangle({ x: 0, y: 0, width, height, color: cmyk(...COVER_INK) });
  const source = await PDFDocument.load(fs.readFileSync(content));
  page.drawPage(await doc.embedPage(source.getPages()[0]), { x: 0, y: 0, width, height });
  const pdfFile = path.join(outDir, `${book.file}-cover.pdf`);
  fs.writeFileSync(pdfFile, await doc.save());
  fs.rmSync(content, { force: true });
  const info = await pdfInfo(pdfFile);
  return { file: pdfFile, pdf: path.relative(ROOT, pdfFile), html: path.relative(ROOT, htmlFile), pages: info.pages, sizes: info.sizes, mm: COVER.full, ink: COVER_INK, bytes: info.bytes };
}

/** The two books: title page, blank back, chapters each beginning on a right
 *  hand page, and blank sheets at the end until the count divides by four. */
/**
 * The interior as a monochrome file: every fill and stroke written as
 * DeviceGray, so no colour operator reaches a black-and-white press. Only the
 * title page and the imprint carry colour at all — the sheets themselves are
 * black on white — so the pass is light, and it leaves the pictures, the type
 * and every number in place.
 */
function grayContent(doc) {
  const ctx = doc.context;
  const tone = (r, g, b) => +(0.299 * r + 0.587 * g + 0.114 * b).toFixed(4);
  let streams = 0;
  let operators = 0;
  const skipped = [];
  for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
    const dict = obj && typeof obj === 'object' ? obj.dict : null;
    if (!(dict instanceof PDFDict)) continue;
    if (dict.get(PDFName.of('Subtype'))?.asString?.() === '/Image') continue;
    if (dict.get(PDFName.of('Length1')) !== undefined) continue; // a font program
    const filter = dict.get(PDFName.of('Filter'))?.asString?.();
    const raw = obj.contents;
    if (!raw) continue;
    let data;
    try {
      data = filter === '/FlateDecode' ? zlib.inflateSync(Buffer.from(raw)) : Buffer.from(raw);
    } catch {
      continue;
    }
    const text = data.toString('latin1');
    if (!/\brg\b|\bRG\b/.test(text)) continue;
    if (filter !== '/FlateDecode') {
      skipped.push(`${ref.objectNumber} (${filter ?? 'no filter'})`);
      continue;
    }
    const out = text.replace(/([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+(rg|RG)\b/g, (all, r, g, b, op) => {
      operators += 1;
      return `${tone(Number(r), Number(g), Number(b))} ${op === 'rg' ? 'g' : 'G'}`;
    });
    const stream = zlib.deflateSync(Buffer.from(out, 'latin1'), { level: 9 });
    const fresh = PDFDict.withContext(ctx);
    for (const [key, value] of dict.entries()) {
      const name = key.asString();
      if (name === '/Length' || name === '/Filter' || name === '/DecodeParms') continue;
      fresh.set(key, value);
    }
    fresh.set(PDFName.of('Filter'), PDFName.of('FlateDecode'));
    fresh.set(PDFName.of('Length'), PDFNumber.of(stream.length));
    ctx.assign(ref, PDFRawStream.of(fresh, stream));
    streams += 1;
  }
  return { streams, operators, skipped };
}

async function bindBooks(outDir) {
  const manifestFile = path.join(outDir, 'manifest.json');
  if (!fs.existsSync(manifestFile)) throw new Error(`${path.relative(ROOT, manifestFile)} is missing — build the chapters first`);
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  const sheet = [SHEET_IN.w * 72, SHEET_IN.h * 72];
  const books = {};
  for (const book of BOOKS) {
    const front = await renderFrontMatter(book, manifest, outDir);
    const doc = await PDFDocument.create();
    const addBlank = () => { doc.addPage(sheet); };
    const addPdf = async (file) => {
      const source = await PDFDocument.load(fs.readFileSync(file));
      for (const page of await doc.copyPages(source, source.getPageIndices())) doc.addPage(page);
      return source.getPageCount();
    };
    await addPdf(front.file); // half title, blank, title page, imprint, preface
    const parts = [];
    for (const category of book.chapters) {
      const chapter = manifest.chapters?.[category];
      if (!chapter?.pdf) throw new Error(`${category}: no PDF in the manifest`);
      const file = path.join(ROOT, chapter.pdf);
      if (!fs.existsSync(file)) throw new Error(`${category}: ${chapter.pdf} is missing`);
      // A chapter always begins on a right hand page, so an odd page number.
      if (doc.getPageCount() % 2 === 1) addBlank();
      const from = doc.getPageCount() + 1;
      const pages = await addPdf(file);
      parts.push({ category, pdf: chapter.pdf, pages, from, to: from + pages - 1 });
    }
    const filled = doc.getPageCount();
    while (doc.getPageCount() % 4 !== 0) addBlank();
    const pdfFile = path.join(outDir, `${book.file}.pdf`);
    fs.writeFileSync(pdfFile, await doc.save());
    const info = await pdfInfo(pdfFile);
    // The monochrome twin: the same book with every fill and stroke written as
    // DeviceGray, which is what a black-and-white press is fed.
    let bw = null;
    if (flags.has('bw')) {
      const gray = grayContent(doc);
      const bwFile = path.join(outDir, `${book.file}.bw.pdf`);
      fs.writeFileSync(bwFile, await doc.save());
      const bwInfo = await pdfInfo(bwFile);
      bw = {
        file: path.relative(ROOT, bwFile),
        pages: bwInfo.pages,
        bytes: bwInfo.bytes,
        streams: gray.streams,
        operators: gray.operators,
        skipped: gray.skipped,
      };
      console.log(`  monochrome ${book.file}.bw.pdf: ${(bwInfo.bytes / 1048576).toFixed(1)} MB, ${gray.operators} colour operators in ${gray.streams} streams${gray.skipped.length ? `, ${gray.skipped.length} streams skipped (${gray.skipped.slice(0, 3).join(', ')})` : ''}`);
    }
    books[book.name] = {
      file: path.relative(ROOT, pdfFile),
      pages: info.pages,
      sizes: info.sizes,
      bytes: info.bytes,
      bw,
      front: {
        file: path.relative(ROOT, front.file),
        pages: front.pages,
        sheets: ['half title', 'blank back', 'title page', 'imprint', 'preface'],
      },
      order: book.chapters,
      chapters: parts,
      blank: info.pages - filled,
    };
    for (const part of parts) {
      console.log(`${part.category.padEnd(12)} ${String(part.pages).padStart(4)} pages  ${String(part.from).padStart(4)}–${String(part.to).padEnd(4)}`);
    }
    console.log(`${book.name}: ${info.pages} pages (front matter ${front.pages} sheets, ${info.pages - filled} blank at the end), ${info.sizes.join(', ')}, ${(info.bytes / 1048576).toFixed(1)} MB`);
  }
  manifest.books = books;
  delete manifest.bound; // the single volume of an earlier run is superseded
  fs.writeFileSync(`${manifestFile}.tmp`, JSON.stringify(manifest, null, 1));
  fs.renameSync(`${manifestFile}.tmp`, manifestFile);
  return books;
}

// -------------------------------------------------------------- simulationen

/**
 * The views the two books are shown in: lying side by side, the side over the
 * page block, and two perspectives. Dimensions are the book's own: 177.8 mm
 * wide, 254 mm tall, the spine 26.77 mm.
 */
const SIMULATIONS = [
  { name: 'liegend', title: 'Beide Bände nebeneinander, liegend', scene: 'rotateX(-50deg) rotateZ(-14deg)', books: 'lying', scale: 0.95, width: 1900, height: 1300 },
  { name: 'isoschnitt', title: 'Isoschnitt von der Seite über den Buchblock', scene: 'rotateX(-22deg) rotateY(-46deg)', books: 'one', scale: 1.25, width: 1500, height: 1600 },
  { name: 'stehend', title: 'Perspektive: beide Bände stehend', scene: 'rotateY(36deg) rotateX(-8deg)', books: 'standing', scale: 0.95, width: 1900, height: 1400 },
  { name: 'gestapelt', title: 'Perspektive: beide Bände übereinander', scene: 'rotateX(-34deg) rotateZ(8deg)', books: 'stacked', scale: 1.05, width: 1900, height: 1400 },
];

/** One book as a box of six faces: the cover, the back, the spine, the page
 *  block at the fore-edge, at the head and at the foot. */
function bookMarkup(book, manifest, transform, shadow) {
  const block = titleBlockMarkup(book, manifest);
  const pool = shadow
    ? `<div class="shadow" style="--floor:${shadow.floor}mm; --sw:${shadow.w}mm; --sh:${shadow.h}mm"></div>`
    : '';
  return `<div class="book" style="transform:${transform}">
  ${pool}
  <div class="face back"></div>
  <div class="face head pages"></div>
  <div class="face foot pages"></div>
  <div class="face fore pages"></div>
  <div class="face spine"><span>${block.spineText}</span></div>
  <div class="face front" style="--chapters:${book.chapters.length}">
    <div>${block.markup}</div>
    <div class="compiled">Compiled by Jörg Drees</div>
  </div>
</div>`;
}

/** The books of one view, placed the way that view shows them. */
function simulationMarkup(view, books, manifest, faces, leer) {
  const W = COVER.page.w;
  const H = COVER.page.h;
  const D = COVER.spine.w;
  const gap = 26;
  // in the row the flex flow already sets the two books side by side; the stack
  // lays them on the same spot and lifts the upper one onto the lower. The pool
  // lies 1.5 mm under the lower cover; the upper book of the stack casts its own
  // on to the cover it rests on.
  const pool = (scale) => ({
    floor: (-(D / 2) - 1.5).toFixed(2),
    w: (W * 1.12 * scale).toFixed(1),
    h: (H * 1.06 * scale).toFixed(1),
  });
  const placements = {
    lying: () => ({ transform: 'rotateX(90deg)', shadow: pool(1) }),
    one: () => ({ transform: '', shadow: pool(1) }),
    standing: () => ({ transform: '', shadow: pool(1) }),
    stacked: (i) => ({
      transform: `rotateX(90deg)${i === 0 ? '' : ` translateZ(${D.toFixed(2)}mm) translateX(${(W * 0.32).toFixed(1)}mm) rotateZ(-8deg)`}`,
      shadow: i === 0 ? pool(1) : { floor: (0.4 - D / 2).toFixed(2), w: (W * 1.05).toFixed(1), h: (H * 1.02).toFixed(1) },
    }),
  };
  const shown = view.books === 'one' ? books.slice(0, 1) : books;
  const body = shown
    .map((book, i) => {
      const place = placements[view.books](i);
      return bookMarkup(book, manifest, place.transform, place.shadow);
    })
    .join('\n  ');
  return `<!DOCTYPE html>
<html lang="de">
<head>
<meta charset="utf-8">
<title>${escapeHtml(view.title)}</title>
<style>
  * { box-sizing: border-box; }
  html, body { margin: 0; height: 100%; }
  /* the same type as the printed matter: Google Sans at its default optical
     size, the book's own fonts as the fallback */
  body { background: radial-gradient(120% 95% at 50% 18%, #fcfcfc 0%, #e9e9e9 52%, #c9c9c9 100%);
    font-optical-sizing: none; font-family: 'Title', 'Leer', sans-serif; color: #202124; }
  .stage { width: 100vw; height: 100vh; display: flex; align-items: center; justify-content: center; overflow: hidden; }
  .scene { position: relative; display: flex; align-items: center; justify-content: center;
    transform-style: preserve-3d;
    transform: perspective(12000px) scale3d(${view.scale}, ${view.scale}, ${view.scale}) ${view.scene}; }
  .book { position: relative; flex: none; width: ${W}mm; height: ${H}mm; transform-style: preserve-3d; }
  .scene.stack { display: block; width: ${W}mm; height: ${H}mm; }
  .scene.stack .book { position: absolute; left: 0; top: 0; }
  .face { position: absolute; left: 0; top: 0; right: 0; bottom: 0; margin: auto; }
  .front, .back { width: ${W}mm; height: ${H}mm; background: #0a1217; }
  .front { transform: translateZ(${(D / 2).toFixed(3)}mm); display: flex; flex-direction: column;
    justify-content: space-between; padding: ${COVER.padding}mm; color: #fff;
    box-shadow: inset .45mm 0 0 rgba(255,255,255,.07), inset 0 0 0 .2mm rgba(255,255,255,.1); }
  .back { transform: rotateY(180deg) translateZ(${(D / 2).toFixed(3)}mm); }
  .spine, .fore { width: ${D}mm; height: ${H}mm; background: #0a1217; }
  .spine { transform: rotateY(-90deg) translateZ(${(W / 2).toFixed(3)}mm); display: flex;
    align-items: center; justify-content: center; color: #fff;
    background-image: linear-gradient(to right, rgba(0,0,0,.35), rgba(255,255,255,.07)); }
  .spine span { writing-mode: vertical-rl; transform: rotate(180deg); text-align: center;
    font-size: ${SPINE_PT}pt; font-weight: 500; letter-spacing: .14em; text-transform: uppercase; }
  .spine i { font-style: normal; }
  .fore { transform: rotateY(90deg) translateZ(${(W / 2).toFixed(3)}mm); }
  .head, .foot { width: ${W}mm; height: ${D}mm; background: #f5f2ea; }
  .head { transform: rotateX(90deg) translateZ(${(H / 2).toFixed(3)}mm); }
  .foot { transform: rotateX(-90deg) translateZ(${(H / 2).toFixed(3)}mm); }
  /* the page block: the cut edges of five hundred sheets */
  .pages { background-color: #f5f2ea;
    background-image: repeating-linear-gradient(to bottom, rgba(0,0,0,.13) 0 .12mm, rgba(255,255,255,0) .12mm .42mm); }
  /* The pool holds the book down: one tight ellipse that stays dark out to the
     footprint and falls off in a short penumbra just outside it — in the book's
     own plane when it lies, on the floor at the foot when it stands. */
  .shadow { position: absolute; left: 50%; top: 50%; }
  /* the light stands above and to the left, so the pool is thrown to the lower
     right; on the lit side it pulls back from the edge, on the other it runs out */
  .scene.flat .shadow { width: var(--sw); height: var(--sh);
    background: radial-gradient(ellipse 50% 50% at 50% 50%,
      rgba(0,0,0,.5) 0%, rgba(0,0,0,.44) 78%, rgba(0,0,0,0) 100%);
    transform: translate(calc(-50% + ${(W * 0.035).toFixed(1)}mm), calc(-50% + ${(H * 0.07).toFixed(1)}mm))
      translateZ(var(--floor)); }
  .scene.upright .shadow { width: ${(W * 1.06).toFixed(1)}mm; height: ${(D * 3.2).toFixed(1)}mm;
    background: radial-gradient(ellipse 50% 50% at 50% 50%,
      rgba(0,0,0,.5) 0%, rgba(0,0,0,.4) 78%, rgba(0,0,0,0) 100%);
    transform: translate(calc(-50% + ${(W * 0.05).toFixed(1)}mm), -50%) rotateX(90deg)
      translateZ(${(-H / 2 - 1).toFixed(2)}mm); }
${titleBlockCss}
${faces.map((f) => `  @font-face { font-family: 'Title'; src: url(data:font/woff2;base64,${f.data}) format('woff2'); font-weight: 400 700; font-style: ${f.style}; font-display: block; }`).join('\n')}
  @font-face { font-family: 'Leer'; src: url(data:font/ttf;base64,${leer}) format('truetype'); font-weight: 100 900; font-display: block; }
</style>
</head>
<body>
<div class="stage">
  <div class="scene ${view.books === 'standing' || view.books === 'one' ? 'upright' : 'flat'}${view.books === 'stacked' ? ' stack' : ''}" style="gap:${gap}mm">
  ${body}
  </div>
</div>
</body>
</html>
`;
}

/** The four simulations as PNG, each with the HTML it was drawn from. */
async function renderSimulations(outDir) {
  const manifest = JSON.parse(fs.readFileSync(path.join(outDir, 'manifest.json'), 'utf8'));
  const faces = await loadTitleFonts(CACHE);
  const leer = fs.readFileSync(path.join(ROOT, 'assets', 'Empty-Regular.ttf')).toString('base64');
  const views = [];
  for (const view of SIMULATIONS) {
    const htmlFile = path.join(outDir, `simulation-${view.name}.html`);
    fs.writeFileSync(htmlFile, simulationMarkup(view, BOOKS, manifest, faces, leer));
    const pngFile = path.join(outDir, `simulation-${view.name}.png`);
    const shot = await screenshotPng(htmlFile, pngFile, { width: view.width, height: view.height, virtualTimeBudget: 30000 });
    views.push({ view: view.name, title: view.title, scene: view.scene, books: view.books, html: path.relative(ROOT, htmlFile), png: path.relative(ROOT, pngFile), bytes: shot.bytes });
  }
  return views;
}

// ----------------------------------------------------------------------- cli

const { flags } = parseFlags(process.argv.slice(2));
const outDir = path.resolve(HERE, String(flags.get('out') ?? 'out'));
const withPdf = !flags.has('no-pdf');
if (flags.has('raster-min')) rasterMinBytes = Number(flags.get('raster-min'));
if (flags.has('raster-weight')) rasterMinWeight = Number(flags.get('raster-weight'));

if (flags.has('covers')) {
  try {
    const manifestFile = path.join(outDir, 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
    const covers = {};
    for (const book of BOOKS) {
      const cover = await renderCover(book, manifest, outDir);
      covers[book.name] = cover;
      console.log(`${book.name}: ${cover.pdf} — ${cover.mm.w} × ${cover.mm.h} mm, ground CMYK ${cover.ink.join('/')}`);
    }
    manifest.covers = covers;
    fs.writeFileSync(`${manifestFile}.tmp`, JSON.stringify(manifest, null, 1));
    fs.renameSync(`${manifestFile}.tmp`, manifestFile);
  } catch (error) {
    console.log(`covers: FEHLER — ${error.message}`);
    process.exitCode = 1;
  }
  process.exit();
}

if (flags.has('views')) {
  try {
    const views = await renderSimulations(outDir);
    const manifestFile = path.join(outDir, 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
    manifest.simulations = views;
    fs.writeFileSync(`${manifestFile}.tmp`, JSON.stringify(manifest, null, 1));
    fs.renameSync(`${manifestFile}.tmp`, manifestFile);
    for (const v of views) console.log(`${v.view}: ${v.title} — ${v.png} (${(v.bytes / 1024).toFixed(0)} KB)`);
  } catch (error) {
    console.log(`views: FEHLER — ${error.message}`);
    process.exitCode = 1;
  }
  process.exit();
}

if (flags.has('books') || flags.has('front')) {
  try {
    if (flags.has('front')) {
      const manifest = JSON.parse(fs.readFileSync(path.join(outDir, 'manifest.json'), 'utf8'));
      for (const book of BOOKS) {
        const front = await renderFrontMatter(book, manifest, outDir);
        console.log(front.file.replace(`${ROOT}/`, ''));
      }
    } else {
      await bindBooks(outDir);
    }
  } catch (error) {
    console.log(`books: FEHLER — ${error.message}`);
    process.exitCode = 1;
  }
  process.exit();
}

const book = planBook();
const wanted = flags.has('all')
  ? book.chapters
  : flags.has('chapter')
    ? book.chapters.filter((c) => slug(c.category) === slug(String(flags.get('chapter'))))
    : null;

if (flags.has('plan') || !wanted) {
  const familyCount = book.chapters.reduce((a, c) => a + c.families, 0);
  console.log(`latin-ext · ${familyCount} families · ${book.blocks} cuts · cap ${CAP_PT} pt · column ${COLUMN_PT.toFixed(1)} pt · cell ${CELL_PT.toFixed(1)} pt · ${AVAILABLE_PT.toFixed(1)} pt per page`);
  console.log(`  sheet ${SHEET_IN.w.toFixed(4)} × ${SHEET_IN.h.toFixed(4)} in (${(SHEET_IN.w * 2.54).toFixed(2)} × ${(SHEET_IN.h * 2.54).toFixed(2)} cm), trim ${PAGE.w} × ${PAGE.h} in, bleed ${BLEED_MM} mm at the outer edge, head and foot, none at the spine, no marks`);
  console.log(`  one entry per family: strip, band, master character set, coverage/metrics/features, all cuts (upright and italic) as text`);
  for (const chapter of book.chapters) {
    console.log(`  ${chapter.category.padEnd(12)} ${String(chapter.families).padStart(5)} families ${String(chapter.blocks.length).padStart(6)} cuts`);
  }
  if (book.skipped.length) console.log(`  not buildable (${book.skipped.length}): ${book.skipped.map((s) => s.family).join(', ')}`);
  if (!wanted) process.exit(0);
}

const noPrint = flags.has('no-print');
const results = await pool(wanted, 2, (chapter) =>
  buildChapter(chapter, outDir, { withPdf, noPrint })
    .catch((error) => ({ category: chapter.category, error: process.env.LATIN_EXT_TRACE ? error.stack : error.message })));

for (const r of results) {
  if (r.error) {
    console.log(`${r.category}: FEHLER — ${r.error}`);
    continue;
  }
  console.log(`${r.category}: ${r.families} families · ${r.cuts} cuts (${r.italics} italic) · ${r.entries} entries · ${r.pages} pages`);
  console.log(`  widest character set line ${r.widestPt} pt of ${COLUMN_PT.toFixed(1)} pt (${r.widestFamily}) · tallest entry ${r.tallest.family} ${r.tallest.height.toFixed(1)} pt of ${AVAILABLE_PT.toFixed(1)} pt`);
  console.log(`  descenders: ${r.descenderRoom.charset.toFixed(2)} pt below the character set, ${r.descenderRoom.text.toFixed(2)} pt below the lorem texts reserved`);
  if (r.continued.length) console.log(`  continued on the sheet after: ${r.continued.map((c) => `${c.family} (${c.sheets.join(' → ')})`).join(', ')}`);
  if (r.shrunk.length) console.log(`  shrunk below ${CAP_PT} pt cap: ${r.shrunk.join(', ')}`);
  if (r.raster?.length) {
    const pictures = r.raster.reduce((a, x) => a + x.images, 0);
    const bytes = r.raster.reduce((a, x) => a + x.bytes, 0);
    console.log(`  raster: ${r.raster.length} families, ${pictures} pictures, ${(bytes / 1048576).toFixed(1)} MB — ${r.raster.map((x) => x.family).join(', ')}`);
  }
  if (r.images?.count) {
    console.log(`  pictures: ${r.images.count} one bit gray, ${(r.images.pixels / 1e6).toFixed(1)} Mpx, ink ${(r.images.coverage * 100).toFixed(1)} %, ${(r.images.before / 1048576).toFixed(1)} MB → ${(r.images.after / 1048576).toFixed(1)} MB`);
  }
  if (r.pdfWarning) console.log(`  WARNUNG: ${r.pdfWarning}`);
  console.log(`  → ${path.relative(ROOT, r.html)}${r.pdf ? ` + ${path.relative(ROOT, r.pdf.file)} (${r.pdf.pages} pages, ${(r.pdf.bytes / 1048576).toFixed(1)} MB, ${r.chunks} chunks merged)` : ''}`);
}

const manifestFile = path.join(outDir, 'manifest.json');
const previous = fs.existsSync(manifestFile) ? JSON.parse(fs.readFileSync(manifestFile, 'utf8')) : {};
const manifestBody = JSON.stringify({
  book: 'latin-ext',
  sheet: {
    w: +SHEET_IN.w.toFixed(4),
    h: +SHEET_IN.h.toFixed(4),
    cm: [+(SHEET_IN.w * 2.54).toFixed(2), +(SHEET_IN.h * 2.54).toFixed(2)],
    note: 'untrimmed, no marks',
  },
  trim: {
    w: PAGE.w,
    h: PAGE.h,
    bleed: `${BLEED_MM} mm at the outer edge, head and foot; none at the spine`,
  },
  margins: { outer: PAGE.outer, inner: +INNER_IN.toFixed(4), innerExtra: `${INNER_MM} mm on both sides`, top: PAGE.top, bottom: PAGE.bottom },
  entry: 'one family: strip (year: designer), band (family), master cut as character set, every cut as running text, and the coverage/metrics/features block to close it',
  clearance: `the coverage block closes the entry, ${INFO_FOOT_MM} mm of clear space below it`,
  characterSet: {
    capPt: CAP_PT,
    leading: CHARSET_LEADING,
    durchschuss: CHARSET_DURCHSCHUSS,
    lines: CHARSET_LINES,
    scriptLines: 'every further script of the family opens the character set: one line of the beginning of its alphabet, same size and leading as the latin lines, cut where it would leave the column',
  },
  info: ['Coverage: subsets', 'Metrics: characters, UPM, asc/desc/gap', 'Features: GSUB and GPOS, only when the cut has any', 'License: the licence of the family as its METADATA.pb declares it'],
  infoWeight: INFO_WEIGHT,
  bandGapPt: BAND_TOP_PT,
  sample: {
    pt: SAMPLE_PT,
    leading: SAMPLE_PT,
    lines: SAMPLE_LINES,
    columns: GRID_COLUMNS,
    cellPt: +CELL_PT.toFixed(1),
    text: 'lorem ipsum, set solid',
    legendLeading: LABEL_LEADING,
    legendDurchschuss: LABEL_LEADING - STRIP_LEADING,
  },
  arrows: { filled: 'cut whose character set stands above', open: 'cut shown as running text only, half stroke' },
  thumbIndex: {
    depthMm: INDEX_MM,
    slots: CHAPTERS.length,
    order: CHAPTERS,
    position: 'flush with the trimmed edge, black carried on to the untrimmed edge by a second element',
    text: 'chapter name, letterspaced capitals, Inter semibold, reading upwards',
  },
  descenders: 'the ink overhang of the last line of every block is reserved, so no descender is cut at the foot',
  continuation: 'a family taller than the type area keeps its strip, band, character set and legend on the sheet it starts on and runs its remaining cut rows on the sheet after it',
  startShare: `a family that does not fit the rest of a sheet still begins there once more than ${START_SHARE * 100} % of the sheet is free, and runs on`,
  showcase: 'display and handwriting: a family that comes in a single weight is set with a character set at twice the cap height and without the lorem texts',
  italics: 'included wherever the family has them',
  frontMatter: 'every book opens with five sheets: the half title, its blank back, the title page (name in steps of the golden ratio from 8 pt, the year in the four hues, the chapters with their counts, compiled by the author), the imprint (edition, author, project address) and the preface — no ornaments, no copyright line; each entry carries the licence of its own family',
  covers: {
    sheetMm: [COVER.full.w, COVER.full.h],
    pageMm: [COVER.page.w, COVER.page.h],
    safeMm: [COVER.safe.w, COVER.safe.h],
    spineMm: [COVER.spine.w, COVER.page.h],
    spineSafeMm: [COVER.spineSafe.w, COVER.spineSafe.h],
    bleedMm: COVER.bleed,
    barcodeMm: COVER.barcode,
    paddingMm: COVER.padding,
    ground: `CMYK ${COVER_INK.join('/')} over the whole sheet, back, spine and front; the type white, the year in the four hues`,
    spine: 'caps, letterspaced, reading upwards from the foot, the year in the four hues',
    back: 'the back cover stays bare; the barcode area at its foot is kept free',
  },
  printing: `Chrome prints ${PAGES_PER_PRINT} pages at a time, the parts are merged with pdf-lib`,
  order: 'alphabetical within chapter',
  skipped: book.skipped,
  chapters: {
    // an older manifest kept the chapters as a list, whose spread would leave
    // numbered keys behind: only real chapter names carry over
    ...Object.fromEntries(Object.entries(previous.chapters ?? {}).filter(([name]) => CHAPTERS.includes(name))),
    ...Object.fromEntries(results.filter((r) => !r.error).map((r) => [r.category, {
      families: r.families,
      cuts: r.cuts,
      italics: r.italics,
      entries: r.entries,
      pages: r.pages,
      pictures: r.raster?.length ? {
        families: r.raster.map((x) => x.family),
        images: r.raster.reduce((a, x) => a + x.images, 0),
        bytes: r.raster.reduce((a, x) => a + x.bytes, 0),
        inPdf: r.images ? {
          count: r.images.count,
          px: r.images.pixels,
          ink: r.images.ink,
          coverage: +r.images.coverage.toFixed(5),
          bytesAtOneBit: r.images.after,
        } : null,
      } : null,
      licenses: r.licenses,
      continued: r.continued,
      html: path.relative(ROOT, r.html),
      pdf: r.pdf ? path.relative(ROOT, r.pdf.file) : null,
      widestPt: r.widestPt,
      shrunk: r.shrunk,
      descenderRoomPt: r.descenderRoom,
    }])),
  },
}, null, 1);
try {
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(`${manifestFile}.tmp`, manifestBody);
  fs.renameSync(`${manifestFile}.tmp`, manifestFile); // a full disk never leaves a broken manifest
  console.log(`manifest: ${path.relative(ROOT, manifestFile)}`);
} catch (error) {
  console.log(`manifest not written: ${error.message}`);
}

#!/usr/bin/env node
// Validate every embedded font program: Length1 against the inflated size, the
// sfnt table directory, the glyph count, and list the biggest programs with the
// family they belong to. node only.
import fs from 'node:fs';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';

const require = createRequire('/Users/jdrees/orca/projects/Google Font Specimen/package.json');
const { PDFDocument, PDFName, PDFDict } = require('pdf-lib');

const file = process.argv[2];
const doc = await PDFDocument.load(fs.readFileSync(file), { updateMetadata: false, throwOnInvalidObject: false });
const ctx = doc.context;
const name = (o) => (o && typeof o.asString === 'function' ? o.asString().replace(/^\//, '') : undefined);
const dictOf = (o) => (o instanceof PDFDict ? o : o && typeof o === 'object' && o.dict instanceof PDFDict ? o.dict : null);
const resolve = (o) => (o && typeof o === 'object' && 'tag' in o ? ctx.lookup(o) : o);

// font name by embedded program reference
const owner = new Map();
for (const [, obj] of ctx.enumerateIndirectObjects()) {
  const d = dictOf(obj);
  if (!d || name(d.get(PDFName.of('Type'))) !== 'Font') continue;
  const sub = name(d.get(PDFName.of('Subtype')));
  const holder = sub === 'Type0' ? dictOf(resolve(d.get(PDFName.of('DescendantFonts'))?.[0])) : d;
  const desc = dictOf(resolve(holder?.get(PDFName.of('FontDescriptor'))));
  if (!desc) continue;
  const base = name(d.get(PDFName.of('BaseFont'))) ?? '?';
  for (const key of ['FontFile', 'FontFile2', 'FontFile3']) {
    const r = desc.get(PDFName.of(key));
    if (r && r.objectNumber !== undefined) owner.set(`${r.objectNumber}`, `${base} (${key})`);
  }
}

const stats = { files: 0, truetype: 0, cff: 0, other: 0, bad: [], lengthMismatch: [], noGlyf: [], rows: [] };
for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
  if (!obj || typeof obj !== 'object' || !obj.dict) continue;
  const d = obj.dict;
  const filters = (() => {
    const f = d.get(PDFName.of('Filter'));
    return (Array.isArray(f) ? f : f ? [f] : []).map(name);
  })();
  const subtype = name(d.get(PDFName.of('Subtype')));
  const isFontFile = d.get(PDFName.of('Length1')) !== undefined || (subtype && /Type1C|CIDFontType0C|OpenType/.test(subtype));
  if (!isFontFile) continue;
  stats.files += 1;
  const who = owner.get(`${ref.objectNumber}`) ?? `? /${subtype ?? '-'}`;
  const raw = obj.contents ?? obj.getContents?.();
  let data;
  try {
    data = filters[0] === 'FlateDecode' ? zlib.inflateSync(Buffer.from(raw)) : Buffer.from(raw);
  } catch (error) {
    stats.bad.push(`#${ref.objectNumber} ${who}: inflate ${error.code}`);
    continue;
  }
  const length1 = d.get(PDFName.of('Length1'))?.asNumber?.();
  if (length1 !== undefined && length1 !== data.length) {
    stats.lengthMismatch.push(`#${ref.objectNumber} ${who}: Length1 ${length1} ≠ inflated ${data.length}`);
  }
  const row = { id: ref.objectNumber, who, raw: raw.length, size: data.length, glyphs: null };
  const tag = data.subarray(0, 4).toString('latin1');
  if (tag === '\u0000\u0001\u0000\u0000' || tag === 'true' || tag === 'OTTO' || tag === 'ttcf') {
    stats.truetype += 1;
    if (data.length < 12) {
      stats.bad.push(`#${ref.objectNumber} ${who}: sfnt header truncated`);
      continue;
    }
    const numTables = data.readUInt16BE(4);
    if (12 + numTables * 16 > data.length) {
      stats.bad.push(`#${ref.objectNumber} ${who}: table directory ${numTables} tables overruns ${data.length} B`);
      continue;
    }
    let worst = null;
    const tables = new Map();
    for (let i = 0; i < numTables; i += 1) {
      const o = 12 + i * 16;
      const t = data.subarray(o, o + 4).toString('latin1');
      const off = data.readUInt32BE(o + 8);
      const len = data.readUInt32BE(o + 12);
      tables.set(t, { off, len });
      if (off + len > data.length) worst = `${t}@${off}+${len}`;
    }
    if (worst) {
      stats.bad.push(`#${ref.objectNumber} ${who}: table ${worst} past the end of ${data.length} B`);
      continue;
    }
    const head = tables.get('head');
    const maxp = tables.get('maxp');
    if (head) {
      const magic = data.readUInt32BE(head.off + 12);
      if (magic !== 0x5f0f3cf5) stats.bad.push(`#${ref.objectNumber} ${who}: head magicNumber ${magic.toString(16)}`);
      if (data.readUInt16BE(head.off + 18) === 0) stats.bad.push(`#${ref.objectNumber} ${who}: unitsPerEm 0`);
    }
    if (maxp) row.glyphs = data.readUInt16BE(maxp.off + 4);
    row.tables = [...tables.keys()].join(' ');
    row.colour = ['COLR', 'CPAL', 'SVG ', 'sbix', 'CBDT', 'CBLC', 'CFF2'].filter((t) => tables.has(t));
    const loca = tables.get('loca');
    const glyf = tables.get('glyf');
    if (!loca || !glyf) {
      stats.noGlyf.push(`#${ref.objectNumber} ${who}: ${loca ? '' : 'no loca '}${glyf ? '' : 'no glyf'}`);
    } else if (maxp && head) {
      const entry = data.readInt16BE(head.off + 50) ? 4 : 2;
      if (loca.len < (row.glyphs + 1) * entry) stats.bad.push(`#${ref.objectNumber} ${who}: loca too short for ${row.glyphs} glyphs`);
    }
  } else if (data.length > 4 && data[0] === 1) {
    stats.cff += 1;
  } else {
    stats.other += 1;
    stats.bad.push(`#${ref.objectNumber} ${who}: unknown program ${JSON.stringify(tag)} (${data.length} B)`);
  }
  stats.rows.push(row);
}

stats.rows.sort((a, b) => b.size - a.size);
const total = stats.rows.reduce((a, r) => a + r.size, 0);
const huge = stats.rows.filter((r) => (r.glyphs ?? 0) > 2500);
console.log(`file ${file}`);
console.log(`font programs ${stats.files}: truetype ${stats.truetype}, cff ${stats.cff}, other ${stats.other}; inflated total ${(total / 1048576).toFixed(1)} MB, biggest ${(stats.rows[0]?.size / 1048576).toFixed(2)} MB`);
console.log(`with more than 2500 glyphs: ${huge.length}${huge.length ? ' (' + huge.slice(0, 6).map((r) => `${r.glyphs}g ${(r.size / 1024).toFixed(0)}KB`).join(', ') + ')' : ''}`);
const colour = stats.rows.filter((r) => r.colour?.length);
const colourBytes = colour.reduce((a, r) => a + r.size, 0);
console.log(`colour/bitmap font programs: ${colour.length} (${(colourBytes / 1048576).toFixed(1)} MB inflated)${colour.length ? ': ' + [...new Set(colour.map((r) => r.who.split(' ')[0]))].slice(0, 12).join(', ') : ''}`);
const heavy = stats.rows.filter((r) => r.size > 120 * 1024);
console.log(`programs over 120 KB inflated: ${heavy.length}${heavy.length ? ' (' + [...new Set(heavy.map((r) => r.who.split('+')[1] ?? r.who))].slice(0, 24).join(', ') + ')' : ''}`);
console.log(`top by size:`);
for (const r of stats.rows.slice(0, 10)) {
  console.log(`  #${String(r.id).padStart(7)} ${(r.size / 1024).toFixed(0).padStart(6)} KB inflated / ${(r.raw / 1024).toFixed(0).padStart(5)} KB stored  ${String(r.glyphs ?? '?').padStart(6)} glyphs  ${r.who}${r.colour?.length ? '  [' + r.colour.join('+') + ']' : ''}`);
}
const per = stats.rows.filter((r) => r.glyphs).map((r) => ({ ...r, bpg: r.size / r.glyphs }));
per.sort((a, b) => b.bpg - a.bpg);
console.log(`bytes per glyph — heaviest:`);
for (const r of per.slice(0, 14)) {
  console.log(`  ${String(Math.round(r.bpg)).padStart(7)} B/glyph ${String(r.glyphs).padStart(6)} glyphs ${(r.size / 1024).toFixed(0).padStart(5)} KB  ${r.who}`);
}
const buckets = [200, 400, 800, 1600, 3200, 100000];
const hist = buckets.map(() => 0);
for (const r of per) {
  const index = buckets.findIndex((b) => r.bpg < b);
  hist[index < 0 ? hist.length - 1 : index] += 1;
}
console.log(`histogram: ${buckets.map((b, i) => `${b === 100000 ? '>' + buckets[buckets.length - 2] : '<' + b}:${hist[i]}`).join('  ')}`);
console.log(`Length1 mismatch ${stats.lengthMismatch.length}${stats.lengthMismatch.length ? ': ' + stats.lengthMismatch.slice(0, 4).join(' | ') : ''}`);
console.log(`missing loca/glyf ${stats.noGlyf.length}${stats.noGlyf.length ? ': ' + stats.noGlyf.slice(0, 4).join(' | ') : ''}`);
console.log(`broken ${stats.bad.length}${stats.bad.length ? ':\n  ' + stats.bad.slice(0, 8).join('\n  ') : ''}`);

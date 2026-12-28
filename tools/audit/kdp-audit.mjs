#!/usr/bin/env node
// Pre-flight audit of one print PDF, node only: pages, boxes, fonts (embedded?),
// transparency, images, annotations, form fields, output intents.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire('/Users/jdrees/orca/projects/Google Font Specimen/package.json');
const { PDFDocument, PDFName, PDFDict } = require('pdf-lib');

const file = process.argv[2];
const buf = fs.readFileSync(file);
const doc = await PDFDocument.load(buf, { updateMetadata: false, throwOnInvalidObject: false });
const ctx = doc.context;

const header = /^%PDF-(\d+\.\d+)/.exec(buf.subarray(0, 1024).toString('latin1'))?.[1] ?? '?';
const pages = doc.getPages();
const boxes = new Map();
const rotations = new Map();
const boxOf = (p, getter) => {
  try {
    const b = p[getter]?.();
    return b ? `${b.x.toFixed(1)},${b.y.toFixed(1)},${b.width.toFixed(1)},${b.height.toFixed(1)}` : null;
  } catch {
    return null;
  }
};
const extra = { trim: new Map(), bleed: new Map(), crop: new Map(), art: new Map() };
for (const p of pages) {
  const b = p.getMediaBox();
  const key = `${b.x.toFixed(1)},${b.y.toFixed(1)},${b.width.toFixed(1)},${b.height.toFixed(1)}`;
  boxes.set(key, (boxes.get(key) ?? 0) + 1);
  const r = p.getRotation().angle;
  rotations.set(r, (rotations.get(r) ?? 0) + 1);
  for (const [name, getter] of [['trim', 'getTrimBox'], ['bleed', 'getBleedBox'], ['crop', 'getCropBox'], ['art', 'getArtBox']]) {
    const k = boxOf(p, getter);
    if (k) extra[name].set(k, (extra[name].get(k) ?? 0) + 1);
  }
}

const name = (o) => (o && typeof o.asString === 'function' ? o.asString().replace(/^\//, '') : undefined);
const num = (o) => (o && typeof o.asNumber === 'function' ? o.asNumber() : undefined);
const resolve = (o) => (o && typeof o === 'object' && 'tag' in o ? ctx.lookup(o) : o);
const dictOf = (o) => (o instanceof PDFDict ? o : o && typeof o === 'object' && o.dict instanceof PDFDict ? o.dict : null);

const t = {
  objects: 0, fonts: 0, fontsEmbedded: 0, notEmbedded: new Set(), baseFonts: new Set(),
  extGState: 0, alphaBelowOne: 0, softMasks: 0, transparencyGroups: 0,
  images: 0, imageFilters: new Map(), imageCS: new Set(), imageBpc: new Set(), imageShapes: new Map(),
  annots: 0, acroForm: 0, ocProperties: 0, outputIntents: 0, patterns: 0, shadings: 0,
  formXObjects: 0, groups: 0, embeddedFiles: 0, javascript: 0,
};
for (const [, obj] of ctx.enumerateIndirectObjects()) {
  t.objects += 1;
  const d = dictOf(obj);
  if (!d) continue;
  const type = name(d.get(PDFName.of('Type')));
  const subtype = name(d.get(PDFName.of('Subtype')));
  if (type === 'Font') {
    t.fonts += 1;
    const bf = name(d.get(PDFName.of('BaseFont')));
    if (bf) t.baseFonts.add(bf);
    const fontType = name(d.get(PDFName.of('Subtype')));
    // a Type0 font carries its descriptor on the descendant, a Type3 font is
    // made of its own glyph procedures and needs no font file at all
    const descendants = d.get(PDFName.of('DescendantFonts'));
    const first = descendants?.get?.(0) ?? descendants?.[0];
    const holder = fontType === 'Type0' ? dictOf(resolve(first)) : d;
    const desc = dictOf(resolve(holder?.get(PDFName.of('FontDescriptor')))) ?? holder;
    const embedded = fontType === 'Type3'
      || Boolean(desc?.get(PDFName.of('FontFile')) || desc?.get(PDFName.of('FontFile2')) || desc?.get(PDFName.of('FontFile3')));
    if (embedded) t.fontsEmbedded += 1;
    else t.notEmbedded.add(`${bf ?? '(no name)'} [${fontType ?? '?'}]`);
  }
  if (type === 'ExtGState') {
    t.extGState += 1;
    const ca = num(d.get(PDFName.of('ca')));
    const CA = num(d.get(PDFName.of('CA')));
    if ((ca !== undefined && ca < 1) || (CA !== undefined && CA < 1)) t.alphaBelowOne += 1;
    if (d.get(PDFName.of('SMask'))) t.softMasks += 1;
  }
  if (subtype === 'Image') {
    t.images += 1;
    const f = d.get(PDFName.of('Filter'));
    const list = Array.isArray(f) ? f : f ? [f] : [];
    for (const x of list) {
      const k = name(x) ?? '(none)';
      t.imageFilters.set(k, (t.imageFilters.get(k) ?? 0) + 1);
    }
    const cs = d.get(PDFName.of('ColorSpace'));
    const csName = name(cs) ?? (cs?.asArray ? `array[${name(cs.asArray()[0]) ?? '?'}]` : '(none)');
    const bpc = num(d.get(PDFName.of('BitsPerComponent'))) ?? '(none)';
    t.imageCS.add(csName);
    t.imageBpc.add(bpc);
    const w = num(d.get(PDFName.of('Width')));
    const h = num(d.get(PDFName.of('Height')));
    const key = `${w}×${h} px · ${bpc} bit · ${csName} · ${list.join('+') || 'none'}${d.get(PDFName.of('SMask')) ? ' · SMask' : ''}`;
    t.imageShapes.set(key, (t.imageShapes.get(key) ?? 0) + 1);
  }
  if (subtype === 'Form') t.formXObjects += 1;
  if (type === 'Pattern') t.patterns += 1;
  if (type === 'Shading') t.shadings += 1;
  if (type === 'Filespec') t.embeddedFiles += 1;
  const g = dictOf(resolve(d.get(PDFName.of('Group'))));
  if (g) {
    t.groups += 1;
    if (name(g.get(PDFName.of('S'))) === 'Transparency') t.transparencyGroups += 1;
  }
  const a = d.get(PDFName.of('Annots'));
  if (a) t.annots += (a.size?.() ?? 1);
  if (type === 'Catalog') {
    if (d.get(PDFName.of('AcroForm'))) t.acroForm = 1;
    if (d.get(PDFName.of('OCProperties'))) t.ocProperties = 1;
    if (d.get(PDFName.of('OutputIntents'))) t.outputIntents = d.get(PDFName.of('OutputIntents')).size?.() ?? 1;
    if (d.get(PDFName.of('Names'))) {
      const n = dictOf(resolve(d.get(PDFName.of('Names'))));
      if (n?.get(PDFName.of('JavaScript'))) t.javascript = 1;
      if (n?.get(PDFName.of('EmbeddedFiles'))) t.embeddedFiles += 1;
    }
  }
}

const fmtMap = (m, limit = 8) => [...m.entries()].slice(0, limit).map(([k, v]) => `${k}×${v}`).join(' ') || '—';
const trim = extra.trim.size ? fmtMap(extra.trim) : '(none)';
const kept = [...t.baseFonts].filter((f) => !/^[A-Z]{6}\+/.test(f));

console.log(`file      ${file}`);
console.log(`sha256    ${crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16)}  ${(buf.length / 1048576).toFixed(1)} MB  %PDF-${header}`);
console.log(`producer  ${doc.getProducer() ?? '?'} | creator ${doc.getCreator() ?? '?'}`);
console.log(`pages     ${pages.length}   rotate ${fmtMap(rotations)}`);
console.log(`mediabox  ${fmtMap(boxes)}   in: ${[...boxes.keys()].map((k) => { const [, , w, h] = k.split(',').map(Number); return `${(w / 72).toFixed(2)}×${(h / 72).toFixed(2)}`; }).join(' ')}`);
console.log(`boxes     trim ${trim}  crop ${extra.crop.size ? fmtMap(extra.crop) : '(none)'}  bleed ${extra.bleed.size ? fmtMap(extra.bleed) : '(none)'}`);
console.log(`objects   ${t.objects}  forms ${t.formXObjects}  groups ${t.groups} (transparency ${t.transparencyGroups})`);
console.log(`fonts     ${t.fonts} dicts, embedded ${t.fontsEmbedded}, not embedded: ${t.notEmbedded.size ? [...t.notEmbedded].join(', ') : 'none'}`);
console.log(`          non-subset names: ${kept.length ? kept.slice(0, 6).join(', ') : 'none'} (${t.baseFonts.size} distinct)`);
console.log(`alpha     ExtGState ${t.extGState}, with ca/CA<1 ${t.alphaBelowOne}, soft masks ${t.softMasks}`);
console.log(`images    ${t.images}  filters ${fmtMap(t.imageFilters)}  bpc ${[...t.imageBpc].join('/')}`);
for (const [k, v] of [...t.imageShapes.entries()].slice(0, 10)) console.log(`          ${String(v).padStart(4)}× ${k}`);
// The placed size comes from the page content: the cm matrix before each Do
// gives the rectangle the unit square is mapped to, so the dpi is a fact.
const zlib = require('node:zlib');
const dpi = new Map();
const textOf = (o) => {
  const raw = o?.contents;
  if (!raw) return '';
  const f = o?.dict?.get(PDFName.of('Filter'))?.asString?.();
  try {
    return (f === '/FlateDecode' ? zlib.inflateSync(Buffer.from(raw)) : Buffer.from(raw)).toString('latin1');
  } catch {
    return '';
  }
};
const scan = (resources, text) => {
  const xo = resources ? doc.context.lookup(resources.get(PDFName.of('XObject'))) : null;
  if (!xo?.entries) return;
  const byName = new Map();
  for (const [k, v] of xo.entries()) {
    const d = doc.context.lookup(v)?.dict;
    if (d?.get(PDFName.of('Subtype'))?.asString?.() === '/Image') byName.set(k.asString().replace(/^\//, ''), d);
  }
  if (!byName.size) return;
  for (const m of text.matchAll(/([-\d.]+) ([-\d.]+) ([-\d.]+) ([-\d.]+) ([-\d.]+) ([-\d.]+) cm\s*\/([A-Za-z0-9]+) Do/g)) {
    const d = byName.get(m[7]);
    if (!d) continue;
    const w = d.get(PDFName.of('Width'))?.asNumber?.();
    const h = d.get(PDFName.of('Height'))?.asNumber?.();
    const placedW = Math.abs(Number(m[1]));
    const placedH = Math.abs(Number(m[4]));
    if (!w || !placedW) continue;
    const key = `${(w / (placedW / 72)).toFixed(0)} × ${(h / (placedH / 72)).toFixed(0)} dpi at ${placedW.toFixed(1)} × ${placedH.toFixed(1)} pt`;
    dpi.set(key, (dpi.get(key) ?? 0) + 1);
  }
};
for (const page of doc.getPages()) {
  const resources = doc.context.lookup(page.node.get(PDFName.of('Resources')));
  const contents = page.node.get(PDFName.of('Contents'));
  const refs = Array.isArray(contents) ? contents : contents ? [contents] : [];
  scan(resources, refs.map((r) => textOf(doc.context.lookup(r))).join('\n'));
  // Chrome keeps the sheet inside a form, so the forms are scanned as well
  const xo = resources ? doc.context.lookup(resources.get(PDFName.of('XObject'))) : null;
  if (!xo?.entries) continue;
  for (const [, v] of xo.entries()) {
    const o = doc.context.lookup(v);
    if (o?.dict?.get(PDFName.of('Subtype'))?.asString?.() !== '/Form') continue;
    scan(doc.context.lookup(o.dict.get(PDFName.of('Resources'))), textOf(o));
  }
}
for (const [k, v] of [...dpi.entries()].slice(0, 6)) console.log(`          placed ${String(v).padStart(4)}× ${k}`);
console.log(`extras    annots ${t.annots}  acroform ${t.acroForm}  ocproperties ${t.ocProperties}  outputintents ${t.outputIntents}  patterns ${t.patterns}  shadings ${t.shadings}  files ${t.embeddedFiles}  javascript ${t.javascript}`);
console.log(`encrypt   ${ctx.trailerInfo?.Encrypt ? 'yes' : 'no'}   xref ${doc.isEncrypted ? 'encrypted' : 'plain'}`);

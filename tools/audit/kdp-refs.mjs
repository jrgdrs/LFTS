#!/usr/bin/env node
// Every indirect reference must resolve; the page tree must agree with itself.
// node only.
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire('/Users/jdrees/orca/projects/Google Font Specimen/package.json');
const { PDFDocument, PDFName, PDFDict, PDFArray } = require('pdf-lib');

const file = process.argv[2];
const doc = await PDFDocument.load(fs.readFileSync(file), { updateMetadata: false, throwOnInvalidObject: false });
const ctx = doc.context;
const name = (o) => (o && typeof o.asString === 'function' ? o.asString().replace(/^\//, '') : undefined);

const objects = new Map();
for (const [ref, obj] of ctx.enumerateIndirectObjects()) objects.set(`${ref.objectNumber} ${ref.generationNumber}`, obj);

const dangling = [];
let refs = 0;
const walk = (o, path) => {
  if (!o || typeof o !== 'object') return;
  if (typeof o.objectNumber === 'number' && typeof o.tag === 'string') {
    refs += 1;
    if (!objects.has(`${o.objectNumber} ${o.generationNumber ?? 0}`)) dangling.push(`${path} → ${o.objectNumber} ${o.generationNumber ?? 0}`);
    return;
  }
  if (o instanceof PDFDict || (o && typeof o.dict === 'object' && o.dict)) {
    const d = o instanceof PDFDict ? o : o.dict;
    for (const [k, v] of d.entries()) walk(v, `${path}/${k.asString().replace(/^\//, '')}`);
    return;
  }
  if (o instanceof PDFArray || Array.isArray(o)) {
    const list = o instanceof PDFArray ? o.asArray() : o;
    list.forEach((v, i) => walk(v, `${path}[${i}]`));
  }
};
for (const [key, obj] of objects) walk(obj, key);

// page tree agreement
const root = ctx.lookup(ctx.trailerInfo.Root);
const pagesDict = root ? ctx.lookup(root.get(PDFName.of('Pages'))) : null;
const declared = pagesDict?.get(PDFName.of('Count'))?.asNumber?.();
const actual = doc.getPages().length;

console.log(`file ${file}`);
console.log(`references ${refs} indirect, dangling ${dangling.length}${dangling.length ? ':\n  ' + dangling.slice(0, 10).join('\n  ') : ''}`);
console.log(`page tree /Count ${declared} vs pages ${actual} ${declared === actual ? 'ok' : 'MISMATCH'}`);

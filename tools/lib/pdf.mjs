// Printing the spreads through headless Chrome, so the print CSS (sheet size,
// no margins, full colour) is what the printer gets.
//
// Every call gets its own throwaway profile: several Chrome instances sharing
// the default profile block each other on the profile lock, which makes a
// whole book take hours instead of minutes.

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { PDFDocument } from 'pdf-lib';

const run = promisify(execFile);

const CHROME_CANDIDATES = [
  process.env.CHROME,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].filter(Boolean);

const MAX_CONCURRENT = 8;
let active = 0;
const waiting = [];

export const findChrome = () => CHROME_CANDIDATES.find((p) => fs.existsSync(p)) ?? null;

function acquire() {
  if (active < MAX_CONCURRENT) {
    active += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => waiting.push(resolve));
}

function release() {
  const next = waiting.shift();
  if (next) next();
  else active -= 1;
}

/** Page count, page sizes and byte size of a written PDF. The pages are read
 *  with pdf-lib: the raw bytes keep them in object streams, where a regex for
 *  /MediaBox finds nothing and every PDF would look empty. */
export async function pdfInfo(pdfPath) {
  const doc = await PDFDocument.load(fs.readFileSync(pdfPath));
  const sizes = doc.getPages().map((page) => {
    const box = page.getMediaBox();
    return `${(box.width / 72).toFixed(2)} × ${(box.height / 72).toFixed(2)} in`;
  });
  return {
    file: pdfPath,
    pages: sizes.length,
    sizes: [...new Set(sizes)],
    bytes: fs.statSync(pdfPath).size,
  };
}

/** Render one HTML document to PNG with headless Chrome, at a window size —
 *  for the simulations, whose 3D scenes are looked at, not printed. */
export async function screenshotPng(htmlPath, pngPath, { width = 1800, height = 1300, scale = 1, virtualTimeBudget = 60000, timeout = 180000 } = {}) {
  const chrome = findChrome();
  if (!chrome) throw new Error('no Chrome/Chromium found (set CHROME=/path/to/chrome)');

  await acquire();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'shot-'));
  try {
    fs.mkdirSync(path.dirname(pngPath), { recursive: true });
    fs.rmSync(pngPath, { force: true });
    await run(
      chrome,
      ['--headless', '--disable-gpu', '--no-first-run', '--hide-scrollbars', `--force-device-scale-factor=${scale}`,
        `--user-data-dir=${profile}`, `--virtual-time-budget=${virtualTimeBudget}`,
        `--window-size=${width},${height}`, `--screenshot=${path.resolve(pngPath)}`,
        `file://${path.resolve(htmlPath)}`],
      { maxBuffer: 64 * 1024 * 1024, timeout, killSignal: 'SIGKILL' }
    );
    if (!fs.existsSync(pngPath) || fs.statSync(pngPath).size === 0) throw new Error('no screenshot written');
    return { file: pngPath, width, height, bytes: fs.statSync(pngPath).size };
  } finally {
    release();
    fs.rmSync(profile, { recursive: true, force: true });
  }
}

/** Print one HTML document to PDF; returns the page count and page sizes.
 *  Multi-page documents (a whole chapter) need a longer budget than a spread. */
export async function printToPdf(htmlPath, pdfPath, { virtualTimeBudget = 800, timeout = 30000 } = {}) {
  const chrome = findChrome();
  if (!chrome) throw new Error('no Chrome/Chromium found (set CHROME=/path/to/chrome)');

  await acquire();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'spread-pdf-'));
  try {
    fs.mkdirSync(path.dirname(pdfPath), { recursive: true });
    fs.rmSync(pdfPath, { force: true });
    try {
      await run(
        chrome,
        ['--headless', '--disable-gpu', '--no-first-run', '--no-pdf-header-footer',
          `--user-data-dir=${profile}`, `--virtual-time-budget=${virtualTimeBudget}`,
          `--print-to-pdf=${path.resolve(pdfPath)}`, `file://${path.resolve(htmlPath)}`],
        { maxBuffer: 64 * 1024 * 1024, timeout, killSignal: 'SIGKILL' }
      );
    } catch (error) {
      // Chrome sometimes writes the PDF but never exits; keep a written file,
      // and only fail when there is nothing to keep.
      if (!fs.existsSync(pdfPath) || fs.statSync(pdfPath).size === 0) throw error;
    }
    return pdfInfo(pdfPath);
  } finally {
    release();
    fs.rmSync(profile, { recursive: true, force: true });
  }
}

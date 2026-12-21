import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pdfjsRoot = resolve(rootDir, 'node_modules/pdfjs-dist');
const destRoot = resolve(rootDir, 'public/pdfjs');

if (!existsSync(pdfjsRoot)) {
  console.error('Missing node_modules/pdfjs-dist. Run npm install first.');
  process.exit(1);
}

rmSync(destRoot, { recursive: true, force: true });
mkdirSync(destRoot, { recursive: true });

const legacyWorkerMin = resolve(pdfjsRoot, 'legacy/build/pdf.worker.min.mjs');
const legacyWorker = resolve(pdfjsRoot, 'legacy/build/pdf.worker.mjs');
const workerSrc = existsSync(legacyWorkerMin) ? legacyWorkerMin : legacyWorker;

cpSync(workerSrc, resolve(destRoot, 'pdf.worker.min.mjs'));
cpSync(resolve(pdfjsRoot, 'cmaps'), resolve(destRoot, 'cmaps'), { recursive: true });
cpSync(resolve(pdfjsRoot, 'standard_fonts'), resolve(destRoot, 'standard_fonts'), { recursive: true });

console.log('Copied pdfjs-dist legacy worker, cmaps, and standard_fonts to public/pdfjs');

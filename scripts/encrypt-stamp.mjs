#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import readline from 'node:readline';

const MAGIC = Buffer.from('JDSTAMP1', 'ascii');
const ITERATIONS = 600_000;
const MIN_LEN = 16;

function createNonTtyReader() {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  const lines = [];
  const waiters = [];
  let closed = false;

  rl.on('line', (line) => {
    if (waiters.length > 0) waiters.shift()(line);
    else lines.push(line);
  });
  rl.on('close', () => {
    closed = true;
    while (waiters.length > 0) waiters.shift()('');
  });

  return (question) => {
    process.stdout.write(question);
    if (lines.length > 0) return Promise.resolve(lines.shift());
    if (closed) return Promise.resolve('');
    return new Promise((resolve) => waiters.push(resolve));
  };
}

let readNonTtyLine = null;

function promptHidden(question) {
  if (!process.stdin.isTTY) {
    readNonTtyLine ??= createNonTtyReader();
    return readNonTtyLine(question);
  }

  return new Promise((resolve) => {
    process.stdout.write(question);
    const stdin = process.stdin;
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');

    let value = '';
    const onData = (ch) => {
      if (ch === '\r' || ch === '\n' || ch === '\u0004') {
        stdin.setRawMode(false);
        stdin.pause();
        stdin.removeListener('data', onData);
        process.stdout.write('\n');
        resolve(value);
      } else if (ch === '\u0003') {
        stdin.setRawMode(false);
        process.stdout.write('\n');
        process.exit(130);
      } else if (ch === '\u007f' || ch === '\b') {
        if (value.length > 0) value = value.slice(0, -1);
      } else {
        value += ch;
      }
    };
    stdin.on('data', onData);
  });
}

function validateBasicStampContract(svgText) {
  if (!svgText.includes('<svg') || !svgText.includes('id="date"')) {
    throw new Error('SVG must contain an <svg> root and <g id="date" ...>.');
  }
  for (let i = 0; i <= 9; i++) {
    if (!svgText.includes(`id="d-${i}"`)) {
      throw new Error(`Stamp SVG is missing glyph id="d-${i}".`);
    }
  }
  for (let c = 65; c <= 90; c++) {
    const ch = String.fromCharCode(c);
    if (!svgText.includes(`id="d-${ch}"`)) {
      throw new Error(`Stamp SVG is missing glyph id="d-${ch}".`);
    }
  }
}

async function main() {
  const inputArg = process.argv[2];
  if (!inputArg) {
    console.error('Usage: npm run encrypt-stamp -- <path-to-stamp.svg>');
    process.exit(1);
  }

  const stampPath = path.resolve(process.cwd(), inputArg);
  if (!fs.existsSync(stampPath)) {
    console.error(`File not found: ${stampPath}`);
    process.exit(1);
  }

  const svgText = fs.readFileSync(stampPath, 'utf8');
  validateBasicStampContract(svgText);

  const pass1 = await promptHidden('Enter passphrase (at least 16 characters): ');
  if (pass1.length < MIN_LEN) {
    console.error(`Passphrase is too short (${pass1.length} chars). Minimum is ${MIN_LEN} characters.`);
    process.exit(1);
  }

  const pass2 = await promptHidden('Confirm passphrase: ');
  if (pass1 !== pass2) {
    console.error('Passphrases do not match.');
    process.exit(1);
  }

  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = crypto.pbkdf2Sync(pass1, salt, ITERATIONS, 32, 'sha256');
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(svgText, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();

  const headerIter = Buffer.alloc(4);
  headerIter.writeUInt32BE(ITERATIONS, 0);

  const outBytes = Buffer.concat([MAGIC, headerIter, salt, iv, encrypted, tag]);
  const outPath = path.resolve(process.cwd(), 'public', 'stamp.enc');
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, outBytes);

  console.log(`Encrypted stamp written to public/stamp.enc (${outBytes.length} bytes).`);
  console.log('Keep your plain .stamp.svg and passphrase private; commit only public/stamp.enc.');
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});

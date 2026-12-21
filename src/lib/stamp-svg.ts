const SVG_NS = 'http://www.w3.org/2000/svg';
export const RASTER_WIDTH_PX = 1400;

const REQUIRED_GLYPHS = [
  '0', '1', '2', '3', '4', '5', '6', '7', '8', '9',
  'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J',
  'K', 'L', 'M', 'N', 'O', 'P', 'Q', 'R', 'S', 'T',
  'U', 'V', 'W', 'X', 'Y', 'Z',
] as const;

export interface DateSlotConfig {
  cx: number;
  y: number;
  size: number;
  space: number;
  dayGap: number;
  color: string;
}

export interface ParsedStampContract {
  viewBoxWidth: number;
  viewBoxHeight: number;
  widthMm: number;
  heightMm: number;
  dateSlot: DateSlotConfig;
  glyphAdvances: Map<string, number>;
}

export interface RenderedStampPng {
  blob: Blob;
  bytes: Uint8Array;
  objectUrl: string;
  width: number;
  height: number;
}

export function mulberry32(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t = (t + 0x6d2b79f5) >>> 0;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

function parseSvgDocument(svgText: string): XMLDocument {
  const parser = new DOMParser();
  const doc = parser.parseFromString(svgText, 'image/svg+xml');
  const parserError = doc.querySelector('parsererror');
  if (parserError) {
    throw new Error('This stamp file could not be read. Make sure it is a valid *.stamp.svg file.');
  }
  const root = doc.documentElement;
  if (!root || root.localName.toLowerCase() !== 'svg') {
    throw new Error('This file does not contain an <svg> stamp image.');
  }
  return doc;
}

function sanitizeSvgTree(doc: XMLDocument): void {
  const scripts = doc.querySelectorAll('script, foreignObject');
  scripts.forEach((el) => el.remove());

  const all = doc.querySelectorAll('*');
  all.forEach((el) => {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      if (name.startsWith('on')) {
        el.removeAttribute(attr.name);
        continue;
      }
      if ((name === 'href' || name === 'xlink:href') && !attr.value.trim().startsWith('#')) {
        el.removeAttribute(attr.name);
      }
    }
  });
}

function parseNumberAttr(el: Element, attrName: string): number {
  const raw = el.getAttribute(attrName);
  if (raw === null || raw.trim() === '') {
    throw new Error(`Stamp file is missing required attribute "${attrName}" on #${el.id || el.tagName}.`);
  }
  const val = Number(raw);
  if (!Number.isFinite(val)) {
    throw new Error(`Stamp attribute "${attrName}" on #${el.id || el.tagName} must be a number.`);
  }
  return val;
}

function parseOptionalPositiveNumber(el: Element, attrName: string): number | null {
  const raw = el.getAttribute(attrName);
  if (raw === null || raw.trim() === '') return null;
  const val = Number(raw);
  if (!Number.isFinite(val) || val <= 0) {
    throw new Error(`Stamp attribute "${attrName}" must be a positive number.`);
  }
  return val;
}

export function inspectStampSvg(svgText: string): ParsedStampContract {
  const doc = parseSvgDocument(svgText);
  const root = doc.documentElement;

  const viewBoxRaw = root.getAttribute('viewBox');
  if (!viewBoxRaw) {
    throw new Error('Stamp SVG is missing a viewBox attribute (expected e.g. "0 0 700 449").');
  }
  const vbParts = viewBoxRaw
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  if (vbParts.length !== 4 || vbParts.some((n) => !Number.isFinite(n)) || vbParts[2] <= 0 || vbParts[3] <= 0) {
    throw new Error(`Invalid viewBox "${viewBoxRaw}" in stamp SVG.`);
  }

  const viewBoxWidth = vbParts[2];
  const viewBoxHeight = vbParts[3];
  const widthMmAttr = parseOptionalPositiveNumber(root, 'data-width-mm');
  const heightMmAttr = parseOptionalPositiveNumber(root, 'data-height-mm');
  const widthMm = widthMmAttr ?? (heightMmAttr ? (heightMmAttr * viewBoxWidth) / viewBoxHeight : 53);
  const heightMm = heightMmAttr ?? (widthMm * viewBoxHeight) / viewBoxWidth;

  const dateEl = doc.getElementById('date');
  if (!dateEl) {
    throw new Error('Stamp SVG is missing the <g id="date"> container.');
  }

  const cx = parseNumberAttr(dateEl, 'data-cx');
  const y = parseNumberAttr(dateEl, 'data-y');
  const size = parseNumberAttr(dateEl, 'data-size');
  const space = parseNumberAttr(dateEl, 'data-space');
  const dayGapRaw = dateEl.getAttribute('data-day-gap');
  const dayGap = dayGapRaw !== null && dayGapRaw.trim() !== '' ? Number(dayGapRaw) : 0;
  if (!Number.isFinite(dayGap)) {
    throw new Error('Stamp attribute "data-day-gap" on #date must be a number.');
  }

  const color = dateEl.getAttribute('data-color')?.trim();
  if (!color) {
    throw new Error('Missing required attribute "data-color" on #date.');
  }

  const glyphAdvances = new Map<string, number>();
  for (const ch of REQUIRED_GLYPHS) {
    const glyphEl = doc.getElementById(`d-${ch}`);
    if (!glyphEl) {
      throw new Error(`Stamp SVG is missing required glyph path id="d-${ch}".`);
    }
    const adv = parseNumberAttr(glyphEl, 'data-adv');
    glyphAdvances.set(ch, adv);
  }

  return {
    viewBoxWidth,
    viewBoxHeight,
    widthMm,
    heightMm,
    dateSlot: { cx, y, size, space, dayGap, color },
    glyphAdvances,
  };
}

function hasTwoDigitDayPrefix(dateText: string): boolean {
  return dateText.length >= 2 && dateText[0] >= '0' && dateText[0] <= '9' && dateText[1] >= '0' && dateText[1] <= '9';
}

/**
 * Parses the stamp SVG with DOMParser, injects centered date `<use>` glyphs into `#date`,
 * applies `data-day-gap` after the first day digit, sets 1400px width preserving aspect ratio,
 * and serializes without ever touching the live DOM.
 */
export function renderStampSvgWithDate(svgText: string, dateText: string): {
  svgString: string;
  width: number;
  height: number;
  contract: ParsedStampContract;
} {
  const contract = inspectStampSvg(svgText);
  const doc = parseSvgDocument(svgText);
  sanitizeSvgTree(doc);

  const root = doc.documentElement;
  if (!root.getAttribute('xmlns')) {
    root.setAttribute('xmlns', SVG_NS);
  }

  const outWidth = RASTER_WIDTH_PX;
  const aspect = contract.heightMm > 0 && contract.widthMm > 0
    ? contract.heightMm / contract.widthMm
    : contract.viewBoxHeight / contract.viewBoxWidth;
  const outHeight = Math.round(RASTER_WIDTH_PX * aspect);
  root.setAttribute('width', String(outWidth));
  root.setAttribute('height', String(outHeight));

  const dateEl = doc.getElementById('date');
  if (!dateEl) {
    throw new Error('Stamp SVG is missing #date.');
  }

  while (dateEl.firstChild) {
    dateEl.removeChild(dateEl.firstChild);
  }

  const { cx, y, size, space, dayGap, color } = contract.dateSlot;
  dateEl.setAttribute('fill', color);

  const normalizedDate = dateText.toUpperCase();
  const applyDayGap = dayGap !== 0 && hasTwoDigitDayPrefix(normalizedDate);

  let totalAdvance = 0;
  for (let i = 0; i < normalizedDate.length; i++) {
    const ch = normalizedDate[i];
    if (ch === ' ') {
      totalAdvance += space;
    } else {
      const adv = contract.glyphAdvances.get(ch);
      if (adv === undefined) {
        throw new Error(`Unsupported character "${ch}" in stamp date "${dateText}".`);
      }
      totalAdvance += adv;
    }
    if (i === 0 && applyDayGap) {
      totalAdvance += dayGap;
    }
  }

  let x = cx - (totalAdvance * size) / 2;
  for (let i = 0; i < normalizedDate.length; i++) {
    const ch = normalizedDate[i];
    if (ch === ' ') {
      x += space * size;
    } else {
      const adv = contract.glyphAdvances.get(ch)!;
      const useEl = doc.createElementNS(SVG_NS, 'use');
      useEl.setAttribute('href', `#d-${ch}`);
      useEl.setAttribute('transform', `translate(${x} ${y}) scale(${size})`);
      dateEl.appendChild(useEl);
      x += adv * size;
    }
    if (i === 0 && applyDayGap) {
      x += dayGap * size;
    }
  }

  const serializer = new XMLSerializer();
  return {
    svgString: serializer.serializeToString(doc),
    width: outWidth,
    height: outHeight,
    contract,
  };
}

/**
 * Applies deterministic uneven ink pressure and fine micro-speckling to RGBA pixel data.
 * Non-transparent inked pixels keep ~93% average opacity; fully transparent pixels stay 0.
 */
export function applyNaturalInkToRgba(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  seed: number,
): void {
  const rand = mulberry32(seed || 1);
  const p1 = rand() * Math.PI * 2;
  const p2 = rand() * Math.PI * 2;
  const p3 = rand() * Math.PI * 2;
  const p4 = rand() * Math.PI * 2;

  // Integer LCG state for ultra-fast deterministic per-pixel speckle across ~1.25M pixels
  let rng = (seed ^ 0x9e3779b9) >>> 0 || 1;
  const invW = 1 / Math.max(1, width);
  const invH = 1 / Math.max(1, height);

  // Precompute smooth low-frequency trigonometric components per row/col
  const colCos1 = new Float32Array(width);
  const colSin2 = new Float32Array(width);
  for (let x = 0; x < width; x++) {
    const nx = x * invW;
    colCos1[x] = Math.cos(nx * 5.2 + p1);
    colSin2[x] = Math.sin(nx * 11.4 + p3);
  }

  for (let y = 0; y < height; y++) {
    const ny = y * invH;
    const rowWave = Math.sin(ny * 4.7 + p2);
    const rowWave2 = Math.cos(ny * 10.3 + p4);
    const rowOffset = y * width * 4;

    for (let x = 0; x < width; x++) {
      const aIdx = rowOffset + x * 4 + 3;
      const a = data[aIdx];
      if (a === 0) continue;

      // Soft uneven rubber-stamp pad pressure centered around 0.96
      const pressure = 0.955 + 0.042 * (colCos1[x] * rowWave) + 0.024 * (colSin2[x] * rowWave2);

      // Fast deterministic micro-speckle (mean ~ 0.975)
      rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
      const u = (rng >>> 8) / 16777216;

      let grain: number;
      if (u < 0.032) {
        // Fine paper fiber pinhole speckle (~3.2% of pixels)
        grain = 0.42 + u * 10;
      } else {
        // Gentle ink density micro-texture
        grain = 0.935 + u * 0.095;
      }

      const scaled = a * Math.min(1, Math.max(0.15, pressure * grain));
      data[aIdx] = Math.min(255, Math.max(0, Math.round(scaled)));
    }
  }
}

export async function rasterizeStampPng(
  svgText: string,
  dateText: string,
  options: { naturalInk?: boolean; seed?: number } = {},
): Promise<RenderedStampPng> {
  const { svgString, width, height } = renderStampSvgWithDate(svgText, dateText);
  const svgBlob = new Blob([svgString], { type: 'image/svg+xml;charset=utf-8' });
  const svgUrl = URL.createObjectURL(svgBlob);

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not render stamp SVG image.'));
      el.src = svgUrl;
    });

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Could not create canvas context to render stamp.');
    }
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);

    if (options.naturalInk) {
      const imgData = ctx.getImageData(0, 0, width, height);
      applyNaturalInkToRgba(imgData.data, width, height, options.seed ?? 1);
      ctx.putImageData(imgData, 0, 0);
    }

    const pngBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error('Could not encode stamp PNG.'));
      }, 'image/png');
    });

    // Release canvas backing memory immediately
    canvas.width = 0;
    canvas.height = 0;

    const bytes = new Uint8Array(await pngBlob.arrayBuffer());
    const objectUrl = URL.createObjectURL(pngBlob);
    return {
      blob: pngBlob,
      bytes,
      objectUrl,
      width,
      height,
    };
  } finally {
    URL.revokeObjectURL(svgUrl);
  }
}

export class StampRenderCache {
  private readonly entries = new Map<string, Promise<RenderedStampPng>>();
  private readonly resolved = new Map<string, RenderedStampPng>();

  private static makeKey(stampKey: string, dateText: string, naturalInk: boolean, seed: number): string {
    return `${stampKey}|${dateText}|${naturalInk ? `ink:${seed}` : 'clean'}`;
  }

  getOrRender(
    stampKey: string,
    svgText: string,
    dateText: string,
    options: { naturalInk?: boolean; seed?: number } = {},
  ): Promise<RenderedStampPng> {
    const naturalInk = options.naturalInk ?? true;
    const seed = options.seed ?? 1;
    const cacheKey = StampRenderCache.makeKey(stampKey, dateText, naturalInk, seed);
    const existing = this.entries.get(cacheKey);
    if (existing) {
      return existing;
    }

    const promise = rasterizeStampPng(svgText, dateText, { naturalInk, seed })
      .then((rendered) => {
        this.resolved.set(cacheKey, rendered);
        return rendered;
      })
      .catch((err) => {
        this.entries.delete(cacheKey);
        throw err;
      });

    this.entries.set(cacheKey, promise);
    return promise;
  }

  getCached(stampKey: string, dateText: string, naturalInk = true, seed = 1): RenderedStampPng | undefined {
    return this.resolved.get(StampRenderCache.makeKey(stampKey, dateText, naturalInk, seed));
  }

  clear(): void {
    for (const item of this.resolved.values()) {
      URL.revokeObjectURL(item.objectUrl);
    }
    this.resolved.clear();
    this.entries.clear();
  }
}

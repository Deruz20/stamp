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
  color: string;
}

export interface ParsedStampContract {
  viewBoxWidth: number;
  viewBoxHeight: number;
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

function parseSvgDocument(svgText: string): XMLDocument {
  const parser = new DOMParser();
  const doc = parser.parseFromString(svgText, 'image/svg+xml');
  const parserError = doc.querySelector('parsererror');
  if (parserError) {
    throw new Error('The selected file is not valid SVG XML.');
  }
  const root = doc.documentElement;
  if (!root || root.localName.toLowerCase() !== 'svg') {
    throw new Error('The selected file does not contain an <svg> root element.');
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
    throw new Error(`Missing required attribute "${attrName}" on #${el.id || el.tagName}.`);
  }
  const val = Number(raw);
  if (!Number.isFinite(val)) {
    throw new Error(`Attribute "${attrName}" on #${el.id || el.tagName} must be a number.`);
  }
  return val;
}

export function inspectStampSvg(svgText: string): ParsedStampContract {
  const doc = parseSvgDocument(svgText);
  const root = doc.documentElement;

  const viewBoxRaw = root.getAttribute('viewBox');
  if (!viewBoxRaw) {
    throw new Error('Stamp SVG is missing a viewBox attribute (expected "0 0 700 460").');
  }
  const vbParts = viewBoxRaw
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  if (vbParts.length !== 4 || vbParts.some((n) => !Number.isFinite(n)) || vbParts[2] <= 0 || vbParts[3] <= 0) {
    throw new Error(`Invalid viewBox "${viewBoxRaw}" in stamp SVG.`);
  }

  const dateEl = doc.getElementById('date');
  if (!dateEl) {
    throw new Error('Stamp SVG is missing the <g id="date"> container.');
  }

  const cx = parseNumberAttr(dateEl, 'data-cx');
  const y = parseNumberAttr(dateEl, 'data-y');
  const size = parseNumberAttr(dateEl, 'data-size');
  const space = parseNumberAttr(dateEl, 'data-space');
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
    viewBoxWidth: vbParts[2],
    viewBoxHeight: vbParts[3],
    dateSlot: { cx, y, size, space, color },
    glyphAdvances,
  };
}

/**
 * Parses the stamp SVG with DOMParser, injects date `<use>` glyphs into `#date`,
 * sets pixel output dimensions (1400px wide keeping aspect ratio), and returns serialized SVG.
 * Never touches the live document DOM.
 */
export function renderStampSvgWithDate(svgText: string, dateText: string): {
  svgString: string;
  width: number;
  height: number;
} {
  const contract = inspectStampSvg(svgText);
  const doc = parseSvgDocument(svgText);
  sanitizeSvgTree(doc);

  const root = doc.documentElement;
  if (!root.getAttribute('xmlns')) {
    root.setAttribute('xmlns', SVG_NS);
  }

  const outWidth = RASTER_WIDTH_PX;
  const outHeight = Math.round((RASTER_WIDTH_PX * contract.viewBoxHeight) / contract.viewBoxWidth);
  root.setAttribute('width', String(outWidth));
  root.setAttribute('height', String(outHeight));

  const dateEl = doc.getElementById('date');
  if (!dateEl) {
    throw new Error('Stamp SVG is missing #date.');
  }

  // Clear existing nodes inside #date
  while (dateEl.firstChild) {
    dateEl.removeChild(dateEl.firstChild);
  }

  const { cx, y, size, space, color } = contract.dateSlot;
  dateEl.setAttribute('fill', color);

  const normalizedDate = dateText.toUpperCase();
  let totalAdvance = 0;
  for (const ch of normalizedDate) {
    if (ch === ' ') {
      totalAdvance += space;
    } else {
      const adv = contract.glyphAdvances.get(ch);
      if (adv === undefined) {
        throw new Error(`Unsupported character "${ch}" in stamp date "${dateText}".`);
      }
      totalAdvance += adv;
    }
  }

  let x = cx - (totalAdvance * size) / 2;
  for (const ch of normalizedDate) {
    if (ch === ' ') {
      x += space * size;
      continue;
    }
    const adv = contract.glyphAdvances.get(ch)!;
    const useEl = doc.createElementNS(SVG_NS, 'use');
    useEl.setAttribute('href', `#d-${ch}`);
    useEl.setAttribute('transform', `translate(${x} ${y}) scale(${size})`);
    dateEl.appendChild(useEl);
    x += adv * size;
  }

  const serializer = new XMLSerializer();
  return {
    svgString: serializer.serializeToString(doc),
    width: outWidth,
    height: outHeight,
  };
}

export async function rasterizeStampPng(svgText: string, dateText: string): Promise<RenderedStampPng> {
  const { svgString, width, height } = renderStampSvgWithDate(svgText, dateText);
  const svgBlob = new Blob([svgString], { type: 'image/svg+xml;charset=utf-8' });
  const svgUrl = URL.createObjectURL(svgBlob);

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not rasterize stamp SVG image.'));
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

    const pngBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error('Could not encode stamp PNG.'));
      }, 'image/png');
    });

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

  getOrRender(stampKey: string, svgText: string, dateText: string): Promise<RenderedStampPng> {
    const cacheKey = `${stampKey}|${dateText}`;
    const existing = this.entries.get(cacheKey);
    if (existing) {
      return existing;
    }

    const promise = rasterizeStampPng(svgText, dateText)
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

  getCached(stampKey: string, dateText: string): RenderedStampPng | undefined {
    return this.resolved.get(`${stampKey}|${dateText}`);
  }

  clear(): void {
    for (const item of this.resolved.values()) {
      URL.revokeObjectURL(item.objectUrl);
    }
    this.resolved.clear();
    this.entries.clear();
  }
}

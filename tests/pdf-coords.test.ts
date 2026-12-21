import { describe, expect, it } from 'vitest';
import { BlendMode, PDFDocument, degrees } from '@cantoo/pdf-lib';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import { computePdfDrawPlacement, computePdfOverlayBox, mmToPt } from '../src/lib/pdf-coords';

/** Minimal valid uncompressed zlib stream (RFC 1950 + stored DEFLATE block). */
function zlibStore(raw: Uint8Array): Uint8Array {
  const out = new Uint8Array(2 + 5 + raw.length + 4);
  out[0] = 0x78;
  out[1] = 0x01;
  out[2] = 0x01;
  out[3] = raw.length & 0xff;
  out[4] = (raw.length >>> 8) & 0xff;
  const nlen = ~raw.length & 0xffff;
  out[5] = nlen & 0xff;
  out[6] = (nlen >>> 8) & 0xff;
  out.set(raw, 7);

  let s1 = 1;
  let s2 = 0;
  for (const b of raw) {
    s1 = (s1 + b) % 65521;
    s2 = (s2 + s1) % 65521;
  }
  const adler = ((s2 << 16) | s1) >>> 0;
  const dv = new DataView(out.buffer);
  dv.setUint32(7 + raw.length, adler, false);
  return out;
}

function createSolidPng(width = 2, height = 2): Uint8Array {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf: Uint8Array): number => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Uint8Array): Uint8Array => {
    const out = new Uint8Array(12 + data.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, data.length, false);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(data, 8);
    view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)), false);
    return out;
  };

  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdr[8] = 8;
  ihdr[9] = 6;

  const stride = 1 + width * 4;
  const raw = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0;
    for (let x = 0; x < width; x++) {
      const i = y * stride + 1 + x * 4;
      raw[i] = 10;
      raw[i + 1] = 152;
      raw[i + 2] = 71;
      raw[i + 3] = 255;
    }
  }
  const idat = zlibStore(raw);

  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const c1 = chunk('IHDR', ihdr);
  const c2 = chunk('IDAT', idat);
  const c3 = chunk('IEND', new Uint8Array(0));

  const png = new Uint8Array(sig.length + c1.length + c2.length + c3.length);
  let pos = 0;
  for (const part of [sig, c1, c2, c3]) {
    png.set(part, pos);
    pos += part.length;
  }
  return png;
}

function multiplyMatrices(a: number[], b: number[]): number[] {
  return [
    a[0] * b[0] + a[2] * b[1],
    a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3],
    a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4],
    a[1] * b[4] + a[3] * b[5] + a[5],
  ];
}

function applyMatrix(m: number[], x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

describe('PDF 53x34 mm sizing, rotation, tilt, and Multiply blend mapping', () => {
  it('converts 53 mm width and 34 mm height to exact PDF points (150.24 x 96.38 pt)', () => {
    const wPt = mmToPt(53);
    const hPt = mmToPt(34);
    expect(wPt).toBeCloseTo(150.236, 2);
    expect(hPt).toBeCloseTo(96.378, 2);

    const a4WidthPt = 595.28;
    const a4HeightPt = 841.89;
    const aspect = 34 / 53;
    const box = computePdfOverlayBox(0.5, 0.5, 53, aspect, a4WidthPt, a4HeightPt);

    expect(box.widthFrac * a4WidthPt).toBeCloseTo(wPt, 4);
    expect(box.heightFrac * a4HeightPt).toBeCloseTo(hPt, 4);
  });

  it('places stamps at exact 53x34 mm rotated screen corners across 0, 90, 180, 270 deg, CropBox, and slight tilt', async () => {
    const pageConfigs = [
      { rot: 0, tilt: 0 },
      { rot: 90, tilt: 1.5 },
      { rot: 180, tilt: -1.4 },
      { rot: 270, tilt: 1.2 },
      { rot: 90, tilt: -1.5, crop: [45, 70, 420, 610] as const },
    ];
    const stampAspect = 34 / 53;
    const widthMm = 53;
    const widthPt = mmToPt(widthMm);
    const heightPt = widthPt * stampAspect;
    const targetNormX = 0.34;
    const targetNormY = 0.65;

    const srcDoc = await PDFDocument.create();
    for (const cfg of pageConfigs) {
      const p = srcDoc.addPage([595, 842]);
      p.setRotation(degrees(cfg.rot));
      if (cfg.crop) {
        p.setCropBox(cfg.crop[0], cfg.crop[1], cfg.crop[2], cfg.crop[3]);
      }
    }
    const srcBytes = await srcDoc.save();

    const jsSrcDoc = await pdfjsLib.getDocument({
      data: srcBytes.slice(),
      useWorkerFetch: false,
      isEvalSupported: false,
    }).promise;

    const outDoc = await PDFDocument.load(srcBytes);
    const embeddedPng = await outDoc.embedPng(createSolidPng(14, 9));
    const expectations: Array<{ cx: number; cy: number; w: number; h: number; tilt: number }> = [];

    for (let i = 0; i < outDoc.getPageCount(); i++) {
      const cfg = pageConfigs[i];
      const pageProxy = await jsSrcDoc.getPage(i + 1);
      const viewport = pageProxy.getViewport({ scale: 1 });
      const pdfPage = outDoc.getPage(i);
      const placement = computePdfDrawPlacement(
        {
          normCenterX: targetNormX,
          normCenterY: targetNormY,
          widthMm,
          stampAspectRatio: stampAspect,
          pageRotateDeg: pageProxy.rotate,
          tiltDeg: cfg.tilt,
        },
        viewport,
      );

      expect(placement.width).toBeCloseTo(mmToPt(53), 4);
      expect(placement.height).toBeCloseTo(mmToPt(34), 4);

      pdfPage.drawImage(embeddedPng, {
        x: placement.x,
        y: placement.y,
        width: placement.width,
        height: placement.height,
        rotate: degrees(placement.rotateDeg),
        blendMode: BlendMode.Multiply,
      });

      expectations.push({
        cx: targetNormX * viewport.width,
        cy: targetNormY * viewport.height,
        w: widthPt,
        h: heightPt,
        tilt: cfg.tilt,
      });
    }

    await jsSrcDoc.destroy();
    const stampedBytes = await outDoc.save();

    const pdfLatin1 = new TextDecoder('latin1').decode(stampedBytes);
    expect(pdfLatin1).toMatch(/\/BM\s*\/Multiply/);

    const jsOutDoc = await pdfjsLib.getDocument({
      data: stampedBytes.slice(),
      useWorkerFetch: false,
      isEvalSupported: false,
    }).promise;
    const OPS = pdfjsLib.OPS;

    for (let i = 0; i < jsOutDoc.numPages; i++) {
      const pageProxy = await jsOutDoc.getPage(i + 1);
      const viewport = pageProxy.getViewport({ scale: 1 });
      const opList = await pageProxy.getOperatorList();

      const ctmStack: number[][] = [];
      let ctm = [1, 0, 0, 1, 0, 0];
      let imageCtm: number[] | null = null;

      for (let k = 0; k < opList.fnArray.length; k++) {
        const fn = opList.fnArray[k];
        const args = opList.argsArray[k];
        if (fn === OPS.save) ctmStack.push([...ctm]);
        else if (fn === OPS.restore) ctm = ctmStack.pop() ?? [1, 0, 0, 1, 0, 0];
        else if (fn === OPS.transform) ctm = multiplyMatrices(ctm, args as number[]);
        else if (fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject) {
          imageCtm = [...ctm];
        }
      }

      expect(imageCtm).not.toBeNull();
      const toScreen = (ux: number, uy: number): [number, number] => {
        const [px, py] = applyMatrix(imageCtm!, ux, uy);
        return viewport.convertToViewportPoint(px, py) as [number, number];
      };

      const exp = expectations[i];
      const rad = (exp.tilt * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const expectedScreenCorner = (lx: number, ly: number): [number, number] => [
        exp.cx + (lx * cos - ly * sin),
        exp.cy + (lx * sin + ly * cos),
      ];

      const bl = toScreen(0, 0);
      const br = toScreen(1, 0);
      const tl = toScreen(0, 1);
      const tr = toScreen(1, 1);

      const expTl = expectedScreenCorner(-exp.w / 2, -exp.h / 2);
      const expTr = expectedScreenCorner(exp.w / 2, -exp.h / 2);
      const expBl = expectedScreenCorner(-exp.w / 2, exp.h / 2);
      const expBr = expectedScreenCorner(exp.w / 2, exp.h / 2);

      expect(tl[0]).toBeCloseTo(expTl[0], 2);
      expect(tl[1]).toBeCloseTo(expTl[1], 2);
      expect(tr[0]).toBeCloseTo(expTr[0], 2);
      expect(tr[1]).toBeCloseTo(expTr[1], 2);
      expect(bl[0]).toBeCloseTo(expBl[0], 2);
      expect(bl[1]).toBeCloseTo(expBl[1], 2);
      expect(br[0]).toBeCloseTo(expBr[0], 2);
      expect(br[1]).toBeCloseTo(expBr[1], 2);
    }

    await jsOutDoc.destroy();
  });
});

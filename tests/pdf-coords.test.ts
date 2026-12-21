import { describe, expect, it } from 'vitest';
import { PDFDocument, degrees } from '@cantoo/pdf-lib';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import { computePdfDrawPlacement, computePdfOverlayBox, mmToPt } from '../src/lib/pdf-coords';

/** Minimal valid uncompressed zlib stream (RFC 1950 + stored DEFLATE block). */
function zlibStore(raw: Uint8Array): Uint8Array {
  const out = new Uint8Array(2 + 5 + raw.length + 4);
  out[0] = 0x78; // CMF
  out[1] = 0x01; // FLG (check bits: (0x78*256 + 1) % 31 === 0)
  out[2] = 0x01; // BFINAL=1, BTYPE=00 (stored)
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

/** Minimal valid RGBA PNG builder with zero Node-only imports. */
function createSolidPng(width = 2, height = 2): Uint8Array {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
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
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = 1 + width * 4;
  const raw = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0; // filter 0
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
  // 2D affine [a, b, c, d, e, f] -> [[a, c, e], [b, d, f], [0, 0, 1]]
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

describe('PDF physical sizing and rotation coordinate mapping', () => {
  it('converts 45 mm default stamp width to ~127.6 pt and computes overlay fractions', () => {
    expect(mmToPt(45)).toBeCloseTo(127.559, 2);

    const a4WidthPt = 595.28;
    const a4HeightPt = 841.89;
    const aspect = 460 / 700;
    const box = computePdfOverlayBox(0.5, 0.5, 45, aspect, a4WidthPt, a4HeightPt);

    expect(box.widthFrac * a4WidthPt).toBeCloseTo(mmToPt(45), 4);
    expect(box.heightFrac * a4HeightPt).toBeCloseTo(mmToPt(45) * aspect, 4);
    expect(box.leftFrac + box.widthFrac / 2).toBeCloseTo(0.5, 6);
    expect(box.topFrac + box.heightFrac / 2).toBeCloseTo(0.5, 6);
  });

  it('places an upright stamp at exact preview coordinates across 0, 90, 180, 270 deg and non-zero CropBox', async () => {
    const rotations = [0, 90, 180, 270];
    const stampAspect = 460 / 700;
    const widthMm = 45;
    const widthPt = mmToPt(widthMm);
    const heightPt = widthPt * stampAspect;
    const targetNormX = 0.31;
    const targetNormY = 0.68;

    // 1. Build a 5-page PDF: rotations 0, 90, 180, 270, plus 90 with custom CropBox
    const srcDoc = await PDFDocument.create();
    for (const rot of rotations) {
      const p = srcDoc.addPage([595, 842]);
      p.setRotation(degrees(rot));
    }
    const cropped = srcDoc.addPage([595, 842]);
    cropped.setRotation(degrees(90));
    cropped.setCropBox(45, 70, 420, 610);

    const srcBytes = await srcDoc.save();

    // 2. Inspect viewports with pdfjs-dist and compute placements
    const loadingSrc = pdfjsLib.getDocument({
      data: srcBytes.slice(),
      useWorkerFetch: false,
      isEvalSupported: false,
    });
    const jsSrcDoc = await loadingSrc.promise;

    const outDoc = await PDFDocument.load(srcBytes);
    const pngBytes = createSolidPng(14, 9);
    const embeddedPng = await outDoc.embedPng(pngBytes);

    const expectedScreenCenters: Array<{ cx: number; cy: number; w: number; h: number }> = [];

    for (let i = 0; i < outDoc.getPageCount(); i++) {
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
        },
        viewport,
      );

      pdfPage.drawImage(embeddedPng, {
        x: placement.x,
        y: placement.y,
        width: placement.width,
        height: placement.height,
        rotate: degrees(placement.rotateDeg),
      });

      expectedScreenCenters.push({
        cx: targetNormX * viewport.width,
        cy: targetNormY * viewport.height,
        w: widthPt,
        h: heightPt,
      });
    }

    await jsSrcDoc.destroy();
    const stampedBytes = await outDoc.save();

    // 3. Re-read stamped PDF via pdfjs-dist operator list and verify final viewport coordinates of image corners!
    const loadingOut = pdfjsLib.getDocument({
      data: stampedBytes.slice(),
      useWorkerFetch: false,
      isEvalSupported: false,
    });
    const jsOutDoc = await loadingOut.promise;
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
        if (fn === OPS.save) {
          ctmStack.push([...ctm]);
        } else if (fn === OPS.restore) {
          ctm = ctmStack.pop() ?? [1, 0, 0, 1, 0, 0];
        } else if (fn === OPS.transform) {
          ctm = multiplyMatrices(ctm, args as number[]);
        } else if (fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject) {
          imageCtm = [...ctm];
        }
      }

      expect(imageCtm).not.toBeNull();

      // Unit square of image in PDF space: (0,0)=bottom-left, (1,0)=bottom-right, (0,1)=top-left, (1,1)=top-right
      const toScreen = (ux: number, uy: number): [number, number] => {
        const [px, py] = applyMatrix(imageCtm!, ux, uy);
        return viewport.convertToViewportPoint(px, py) as [number, number];
      };

      const bl = toScreen(0, 0);
      const br = toScreen(1, 0);
      const tl = toScreen(0, 1);
      const tr = toScreen(1, 1);

      const expected = expectedScreenCenters[i];
      const expectedLeft = expected.cx - expected.w / 2;
      const expectedRight = expected.cx + expected.w / 2;
      const expectedTop = expected.cy - expected.h / 2;
      const expectedBottom = expected.cy + expected.h / 2;

      // Upright orientation: TL top-left, TR top-right, BL bottom-left, BR bottom-right
      expect(tl[0]).toBeCloseTo(expectedLeft, 2);
      expect(tl[1]).toBeCloseTo(expectedTop, 2);

      expect(tr[0]).toBeCloseTo(expectedRight, 2);
      expect(tr[1]).toBeCloseTo(expectedTop, 2);

      expect(bl[0]).toBeCloseTo(expectedLeft, 2);
      expect(bl[1]).toBeCloseTo(expectedBottom, 2);

      expect(br[0]).toBeCloseTo(expectedRight, 2);
      expect(br[1]).toBeCloseTo(expectedBottom, 2);
    }

    await jsOutDoc.destroy();
  });
});

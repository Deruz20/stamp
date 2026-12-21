export const PT_PER_INCH = 72;
export const MM_PER_INCH = 25.4;
export const DEFAULT_STAMP_MM = 53;
export const MIN_STAMP_MM = 40;
export const MAX_STAMP_MM = 65;

export interface PdfViewportLike {
  width: number;
  height: number;
  scale: number;
  rotation: number;
  convertToPdfPoint(x: number, y: number): [number, number] | number[];
}

export interface PdfStampInput {
  normCenterX: number;
  normCenterY: number;
  widthMm: number;
  stampAspectRatio: number; // height / width
  pageRotateDeg: number;
  tiltDeg?: number; // CW degrees in screen preview space (default 0)
}

export interface PdfDrawPlacement {
  x: number;
  y: number;
  width: number;
  height: number;
  rotateDeg: number;
  screenBottomLeft: { x: number; y: number };
}

export function mmToPt(mm: number): number {
  return (mm * PT_PER_INCH) / MM_PER_INCH;
}

export function normalizePdfRotation(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

export function detectDigitalSignatureInBytes(bytes: Uint8Array): boolean {
  const decoder = new TextDecoder('latin1');
  const text = decoder.decode(bytes);
  const hasSigType = /\/Type\s*\/Sig\b/.test(text);
  const hasSigField = /\/FT\s*\/Sig\b/.test(text);
  const hasByteRange = /\/ByteRange\s*\[/.test(text);
  return (hasSigType || hasSigField) && hasByteRange;
}

/**
 * Given a normalized center position on screen, stamp width in mm, and optional CSS CW tiltDeg,
 * computes the on-screen bottom-left point of the rotated stamp, maps it through pdf.js
 * `viewport.convertToPdfPoint`, and returns `{ x, y, width, height, rotateDeg }`
 * for `@cantoo/pdf-lib`'s `page.drawImage(..., { rotate: degrees(rotateDeg) })`.
 */
export function computePdfDrawPlacement(
  input: PdfStampInput,
  viewport: PdfViewportLike,
): PdfDrawPlacement {
  const widthPt = mmToPt(input.widthMm);
  const heightPt = widthPt * input.stampAspectRatio;
  const tiltDeg = input.tiltDeg ?? 0;

  const stampWidthPx = widthPt * viewport.scale;
  const stampHeightPx = heightPt * viewport.scale;

  const centerPxX = input.normCenterX * viewport.width;
  const centerPxY = input.normCenterY * viewport.height;

  // Unrotated screen bottom-left vector from center is (-w/2, +h/2) (screen Y points down).
  // Rotating clockwise around center by tiltDeg moves that corner to:
  const rad = (tiltDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const ux = -stampWidthPx / 2;
  const uy = stampHeightPx / 2;
  const screenBottomLeftX = centerPxX + (ux * cos - uy * sin);
  const screenBottomLeftY = centerPxY + (ux * sin + uy * cos);

  const [pdfX, pdfY] = viewport.convertToPdfPoint(screenBottomLeftX, screenBottomLeftY);

  return {
    x: pdfX,
    y: pdfY,
    width: widthPt,
    height: heightPt,
    rotateDeg: normalizePdfRotation(input.pageRotateDeg) - tiltDeg,
    screenBottomLeft: {
      x: screenBottomLeftX,
      y: screenBottomLeftY,
    },
  };
}

/**
 * Computes fractional CSS box (0..1 of page display dimensions) so the on-screen
 * preview sits at the exact physical scale & center of the PDF page.
 */
export function computePdfOverlayBox(
  normCenterX: number,
  normCenterY: number,
  widthMm: number,
  stampAspectRatio: number,
  pageWidthPt: number,
  pageHeightPt: number,
): {
  leftFrac: number;
  topFrac: number;
  widthFrac: number;
  heightFrac: number;
} {
  const widthPt = mmToPt(widthMm);
  const heightPt = widthPt * stampAspectRatio;
  const widthFrac = pageWidthPt > 0 ? widthPt / pageWidthPt : 0.25;
  const heightFrac = pageHeightPt > 0 ? heightPt / pageHeightPt : widthFrac * stampAspectRatio;

  return {
    leftFrac: normCenterX - widthFrac / 2,
    topFrac: normCenterY - heightFrac / 2,
    widthFrac,
    heightFrac,
  };
}

export const PT_PER_INCH = 72;
export const MM_PER_INCH = 25.4;
export const DEFAULT_STAMP_MM = 45;
export const MIN_STAMP_MM = 25;
export const MAX_STAMP_MM = 70;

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
  const mod = ((Math.round(deg) % 360) + 360) % 360;
  return mod;
}

/**
 * Given a normalized center position on screen and stamp width in mm,
 * computes the on-screen bottom-left point, maps it through pdf.js
 * `viewport.convertToPdfPoint`, and returns `{ x, y, width, height, rotateDeg }`
 * for `@cantoo/pdf-lib`'s `page.drawImage(..., { rotate: degrees(rotateDeg) })`.
 */
export function computePdfDrawPlacement(
  input: PdfStampInput,
  viewport: PdfViewportLike,
): PdfDrawPlacement {
  const widthPt = mmToPt(input.widthMm);
  const heightPt = widthPt * input.stampAspectRatio;

  const stampWidthPx = widthPt * viewport.scale;
  const stampHeightPx = heightPt * viewport.scale;

  const centerPxX = input.normCenterX * viewport.width;
  const centerPxY = input.normCenterY * viewport.height;

  const screenBottomLeftX = centerPxX - stampWidthPx / 2;
  const screenBottomLeftY = centerPxY + stampHeightPx / 2;

  const [pdfX, pdfY] = viewport.convertToPdfPoint(screenBottomLeftX, screenBottomLeftY);

  return {
    x: pdfX,
    y: pdfY,
    width: widthPt,
    height: heightPt,
    rotateDeg: normalizePdfRotation(input.pageRotateDeg),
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
  const widthFrac = pageWidthPt > 0 ? widthPt / pageWidthPt : 0.22;
  const heightFrac = pageHeightPt > 0 ? heightPt / pageHeightPt : widthFrac * stampAspectRatio;

  return {
    leftFrac: normCenterX - widthFrac / 2,
    topFrac: normCenterY - heightFrac / 2,
    widthFrac,
    heightFrac,
  };
}

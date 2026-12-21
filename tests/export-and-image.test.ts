import { describe, expect, it } from 'vitest';
import { classifyStorageError, friendlyErrorMessage } from '../src/lib/errors';
import { buildStampedFileName, isWordDocument } from '../src/lib/export-file';
import { computeImageDrawRect, computeImageOverlayBox, readJpegExifOrientation } from '../src/lib/image-engine';
import { detectDigitalSignatureInBytes } from '../src/lib/pdf-coords';

function buildMinimalExifJpeg(orientation: number, littleEndian: boolean): Uint8Array {
  const buf = new Uint8Array(40);
  const view = new DataView(buf.buffer);
  buf[0] = 0xff;
  buf[1] = 0xd8;
  buf[2] = 0xff;
  buf[3] = 0xe1;
  view.setUint16(4, 36, false);
  buf.set([0x45, 0x78, 0x69, 0x66, 0x00, 0x00], 6);

  const tiff = 12;
  if (littleEndian) {
    buf[tiff] = 0x49;
    buf[tiff + 1] = 0x49;
  } else {
    buf[tiff] = 0x4d;
    buf[tiff + 1] = 0x4d;
  }
  view.setUint16(tiff + 2, 42, littleEndian);
  view.setUint32(tiff + 4, 8, littleEndian);

  const ifd = tiff + 8;
  view.setUint16(ifd, 1, littleEndian);
  view.setUint16(ifd + 2, 0x0112, littleEndian);
  view.setUint16(ifd + 4, 3, littleEndian);
  view.setUint32(ifd + 6, 1, littleEndian);
  view.setUint16(ifd + 10, orientation, littleEndian);

  return buf;
}

describe('file naming, Word guard, EXIF orientation, signatures, and plain error messages', () => {
  it('builds <name>-stamped.<ext> filenames cleanly', () => {
    expect(buildStampedFileName('letter.pdf', 'pdf')).toBe('letter-stamped.pdf');
    expect(buildStampedFileName('photo.v2.JPG', 'jpg')).toBe('photo.v2-stamped.jpg');
    expect(buildStampedFileName('scan', 'png')).toBe('scan-stamped.png');
  });

  it('rejects Word files while accepting PDF and images', () => {
    expect(isWordDocument('memo.docx', '')).toBe(true);
    expect(isWordDocument('memo.doc', '')).toBe(true);
    expect(
      isWordDocument('upload', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'),
    ).toBe(true);
    expect(isWordDocument('memo.pdf', 'application/pdf')).toBe(false);
    expect(isWordDocument('photo.png', 'image/png')).toBe(false);
  });

  it('reads EXIF orientation from both little-endian and big-endian JPEGs', () => {
    expect(readJpegExifOrientation(buildMinimalExifJpeg(6, true))).toBe(6);
    expect(readJpegExifOrientation(buildMinimalExifJpeg(8, false))).toBe(8);
    expect(readJpegExifOrientation(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBe(1);
  });

  it('matches image overlay fractions with original-resolution draw rectangle', () => {
    const imgW = 2000;
    const imgH = 1000;
    const aspect = 34 / 53;
    const box = computeImageOverlayBox(0.5, 0.5, 22, aspect, imgW, imgH);
    const rect = computeImageDrawRect(0.5, 0.5, 22, aspect, imgW, imgH);

    expect(rect.width).toBeCloseTo(box.widthFrac * imgW, 4);
    expect(rect.height).toBeCloseTo(box.heightFrac * imgH, 4);
    expect(rect.x).toBeCloseTo(box.leftFrac * imgW, 4);
    expect(rect.y).toBeCloseTo(box.topFrac * imgH, 4);
  });

  it('detects signed PDFs by dictionary tokens', () => {
    const enc = new TextEncoder();
    expect(
      detectDigitalSignatureInBytes(enc.encode('%PDF-1.7\n1 0 obj<</Type/Sig/ByteRange[0 100 200 300]>>endobj')),
    ).toBe(true);
    expect(detectDigitalSignatureInBytes(enc.encode('%PDF-1.7\n1 0 obj<</Type/Page>>endobj'))).toBe(false);
  });

  it('provides actionable plain-language errors for every required failure mode', () => {
    expect(friendlyErrorMessage('word-file')).toBe('Save it as PDF first, then open it here.');
    expect(friendlyErrorMessage('wrong-passphrase')).toMatch(/caps lock|typos/i);
    expect(friendlyErrorMessage('password-pdf')).toMatch(/password/i);
    expect(friendlyErrorMessage('signed-pdf')).toMatch(/invalidate/i);
    expect(friendlyErrorMessage('too-large')).toMatch(/smaller file/i);
    expect(friendlyErrorMessage('save-failed')).toMatch(/free space/i);
    expect(friendlyErrorMessage('share-failed')).toMatch(/Save instead/i);

    const quotaErr = new DOMException('Quota exceeded', 'QuotaExceededError');
    expect(classifyStorageError(quotaErr)).toMatch(/storage is blocked or full/i);
  });
});

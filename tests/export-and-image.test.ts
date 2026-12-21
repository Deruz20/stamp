import { describe, expect, it } from 'vitest';
import { buildStampedFileName, isWordDocument } from '../src/lib/export-file';
import { computeImageDrawRect, computeImageOverlayBox, readJpegExifOrientation } from '../src/lib/image-engine';
import { detectDigitalSignatureInBytes } from '../src/lib/pdf-engine';

function buildMinimalExifJpeg(orientation: number, littleEndian: boolean): Uint8Array {
  // SOI + APP1 ("Exif\0\0" + TIFF header + 1 IFD0 entry for 0x0112)
  const buf = new Uint8Array(40);
  const view = new DataView(buf.buffer);
  // SOI
  buf[0] = 0xff;
  buf[1] = 0xd8;
  // APP1 marker
  buf[2] = 0xff;
  buf[3] = 0xe1;
  // Segment length (from offset 4..39 = 36 bytes)
  view.setUint16(4, 36, false);
  // "Exif\0\0" at offset 6..11
  buf.set([0x45, 0x78, 0x69, 0x66, 0x00, 0x00], 6);

  // TIFF start = offset 12
  const tiff = 12;
  if (littleEndian) {
    buf[tiff] = 0x49;
    buf[tiff + 1] = 0x49;
  } else {
    buf[tiff] = 0x4d;
    buf[tiff + 1] = 0x4d;
  }
  view.setUint16(tiff + 2, 42, littleEndian);
  view.setUint32(tiff + 4, 8, littleEndian); // IFD0 starts at tiff + 8

  const ifd = tiff + 8;
  view.setUint16(ifd, 1, littleEndian); // 1 entry
  view.setUint16(ifd + 2, 0x0112, littleEndian); // Orientation tag
  view.setUint16(ifd + 4, 3, littleEndian); // SHORT
  view.setUint32(ifd + 6, 1, littleEndian); // count = 1
  view.setUint16(ifd + 10, orientation, littleEndian); // value

  return buf;
}

describe('file naming, Word guard, EXIF orientation, and PDF signature detection', () => {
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
    const aspect = 460 / 700;
    const box = computeImageOverlayBox(0.5, 0.5, 22, aspect, imgW, imgH);
    const rect = computeImageDrawRect(0.5, 0.5, 22, aspect, imgW, imgH);

    expect(rect.width).toBeCloseTo(box.widthFrac * imgW, 4);
    expect(rect.height).toBeCloseTo(box.heightFrac * imgH, 4);
    expect(rect.x).toBeCloseTo(box.leftFrac * imgW, 4);
    expect(rect.y).toBeCloseTo(box.topFrac * imgH, 4);
  });

  it('detects signed PDFs by dictionary tokens and skips unsigned ones', () => {
    const enc = new TextEncoder();
    expect(
      detectDigitalSignatureInBytes(enc.encode('%PDF-1.7\n1 0 obj<</Type/Sig/ByteRange[0 100 200 300]>>endobj')),
    ).toBe(true);
    expect(detectDigitalSignatureInBytes(enc.encode('%PDF-1.7\n1 0 obj<</Type/Page>>endobj'))).toBe(false);
  });
});

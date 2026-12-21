import type { PlacedStamp, SavedStampRecord } from '../types';
import type { StampRenderCache } from './stamp-svg';

export const DEFAULT_IMAGE_PCT = 22;
export const MIN_IMAGE_PCT = 10;
export const MAX_IMAGE_PCT = 50;

export interface LoadedImageSession {
  blob: Blob;
  objectUrl: string;
  width: number;
  height: number;
  exifOrientation: number;
  mimeType: 'image/jpeg' | 'image/png';
  destroy: () => void;
}

/**
 * Reads EXIF Orientation tag (0x0112) from a JPEG byte buffer (returns 1..8, defaults to 1).
 */
export function readJpegExifOrientation(bytes: Uint8Array): number {
  if (bytes.length < 12 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    return 1;
  }

  let offset = 2;
  while (offset + 4 < bytes.length) {
    if (bytes[offset] !== 0xff) break;
    const marker = bytes[offset + 1];
    if (marker === 0xda || marker === 0xd9) break; // SOS / EOI
    const segLen = (bytes[offset + 2] << 8) | bytes[offset + 3];
    if (segLen < 2 || offset + 2 + segLen > bytes.length) break;

    if (marker === 0xe1 && segLen >= 14) {
      // Check "Exif\0\0"
      if (
        bytes[offset + 4] === 0x45 &&
        bytes[offset + 5] === 0x78 &&
        bytes[offset + 6] === 0x69 &&
        bytes[offset + 7] === 0x66 &&
        bytes[offset + 8] === 0x00 &&
        bytes[offset + 9] === 0x00
      ) {
        const tiffStart = offset + 10;
        const littleEndian = bytes[tiffStart] === 0x49 && bytes[tiffStart + 1] === 0x49;
        const bigEndian = bytes[tiffStart] === 0x4d && bytes[tiffStart + 1] === 0x4d;
        if (!littleEndian && !bigEndian) return 1;

        const view = new DataView(bytes.buffer, bytes.byteOffset + tiffStart, segLen - 8);
        const firstIfdOffset = view.getUint32(4, littleEndian);
        if (firstIfdOffset + 2 > view.byteLength) return 1;
        const numEntries = view.getUint16(firstIfdOffset, littleEndian);

        for (let i = 0; i < numEntries; i++) {
          const entryOffset = firstIfdOffset + 2 + i * 12;
          if (entryOffset + 12 > view.byteLength) break;
          const tag = view.getUint16(entryOffset, littleEndian);
          if (tag === 0x0112) {
            const val = view.getUint16(entryOffset + 8, littleEndian);
            return val >= 1 && val <= 8 ? val : 1;
          }
        }
        return 1;
      }
    }

    offset += 2 + segLen;
  }

  return 1;
}

export function computeImageOverlayBox(
  normCenterX: number,
  normCenterY: number,
  widthPercent: number,
  stampAspectRatio: number,
  imageWidth: number,
  imageHeight: number,
): {
  leftFrac: number;
  topFrac: number;
  widthFrac: number;
  heightFrac: number;
} {
  const widthFrac = widthPercent / 100;
  const imgAspect = imageWidth > 0 ? imageHeight / imageWidth : 1;
  const heightFrac = widthFrac * (stampAspectRatio / imgAspect);

  return {
    leftFrac: normCenterX - widthFrac / 2,
    topFrac: normCenterY - heightFrac / 2,
    widthFrac,
    heightFrac,
  };
}

export function computeImageDrawRect(
  normCenterX: number,
  normCenterY: number,
  widthPercent: number,
  stampAspectRatio: number,
  imageWidth: number,
  imageHeight: number,
): { x: number; y: number; width: number; height: number } {
  const width = (widthPercent / 100) * imageWidth;
  const height = width * stampAspectRatio;
  const x = normCenterX * imageWidth - width / 2;
  const y = normCenterY * imageHeight - height / 2;
  return { x, y, width, height };
}

export async function openImageSession(
  file: Blob,
  mimeType: 'image/jpeg' | 'image/png',
): Promise<LoadedImageSession> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const exifOrientation = mimeType === 'image/jpeg' ? readJpegExifOrientation(bytes) : 1;
  const objectUrl = URL.createObjectURL(file);

  try {
    let width = 0;
    let height = 0;

    if (typeof createImageBitmap === 'function') {
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
      width = bitmap.width;
      height = bitmap.height;
      bitmap.close();
    } else {
      const img = await loadHtmlImage(objectUrl);
      width = img.naturalWidth;
      height = img.naturalHeight;
    }

    if (width <= 0 || height <= 0) {
      throw new Error('Image has invalid dimensions.');
    }

    return {
      blob: file,
      objectUrl,
      width,
      height,
      exifOrientation,
      mimeType,
      destroy: () => {
        URL.revokeObjectURL(objectUrl);
      },
    };
  } catch (err) {
    URL.revokeObjectURL(objectUrl);
    throw err;
  }
}

function loadHtmlImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not decode this image file.'));
    img.src = src;
  });
}

export async function exportStampedImage(
  session: LoadedImageSession,
  stamps: PlacedStamp[],
  savedStamp: SavedStampRecord,
  renderCache: StampRenderCache,
): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = session.width;
  canvas.height = session.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Could not create canvas context for image export.');
  }

  if (session.mimeType === 'image/jpeg') {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }

  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(session.blob, { imageOrientation: 'from-image' });
    ctx.drawImage(bitmap, 0, 0, session.width, session.height);
    bitmap.close();
  } else {
    const img = await loadHtmlImage(session.objectUrl);
    ctx.drawImage(img, 0, 0, session.width, session.height);
  }

  const stampAspectRatio = savedStamp.viewBoxHeight / savedStamp.viewBoxWidth;
  const loadedStampImages = new Map<string, HTMLImageElement>();

  for (const stamp of stamps) {
    let stampImg = loadedStampImages.get(stamp.dateLabel);
    if (!stampImg) {
      const rendered = await renderCache.getOrRender(
        `${savedStamp.updatedAt}`,
        savedStamp.svgText,
        stamp.dateLabel,
      );
      stampImg = await loadHtmlImage(rendered.objectUrl);
      loadedStampImages.set(stamp.dateLabel, stampImg);
    }

    const rect = computeImageDrawRect(
      stamp.normCenterX,
      stamp.normCenterY,
      stamp.sizeValue,
      stampAspectRatio,
      session.width,
      session.height,
    );

    ctx.drawImage(stampImg, rect.x, rect.y, rect.width, rect.height);
  }

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error('Failed to encode stamped image.'));
      },
      session.mimeType,
      session.mimeType === 'image/jpeg' ? 0.94 : undefined,
    );
  });
}

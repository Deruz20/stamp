import { friendlyErrorMessage, MAX_IOS_CANVAS_PIXELS } from './errors';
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
    if (marker === 0xda || marker === 0xd9) break;
    const segLen = (bytes[offset + 2] << 8) | bytes[offset + 3];
    if (segLen < 2 || offset + 2 + segLen > bytes.length) break;

    if (marker === 0xe1 && segLen >= 14) {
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
      throw new Error(friendlyErrorMessage('corrupt-file'));
    }

    if (width * height > MAX_IOS_CANVAS_PIXELS) {
      throw new Error(friendlyErrorMessage('too-large'));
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
    if (err instanceof Error && err.message.includes('too large')) {
      throw err;
    }
    throw new Error(friendlyErrorMessage('corrupt-file'));
  }
}

function loadHtmlImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(friendlyErrorMessage('corrupt-file')));
    img.src = src;
  });
}

export async function exportStampedImage(
  session: LoadedImageSession,
  stamps: PlacedStamp[],
  savedStamp: SavedStampRecord,
  renderCache: StampRenderCache,
  naturalInk = true,
): Promise<Blob> {
  if (session.width * session.height > MAX_IOS_CANVAS_PIXELS) {
    throw new Error(friendlyErrorMessage('too-large'));
  }

  const canvas = document.createElement('canvas');
  canvas.width = session.width;
  canvas.height = session.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error(friendlyErrorMessage('too-large'));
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

  const stampAspectRatio = savedStamp.heightMm > 0 && savedStamp.widthMm > 0
    ? savedStamp.heightMm / savedStamp.widthMm
    : savedStamp.viewBoxHeight / savedStamp.viewBoxWidth;
  const loadedStampImages = new Map<string, HTMLImageElement>();

  for (const stamp of stamps) {
    const key = `${stamp.dateLabel}|${naturalInk ? stamp.seed : 'clean'}`;
    let stampImg = loadedStampImages.get(key);
    if (!stampImg) {
      const rendered = await renderCache.getOrRender(
        `${savedStamp.updatedAt}`,
        savedStamp.svgText,
        stamp.dateLabel,
        { naturalInk, seed: stamp.seed },
      );
      stampImg = await loadHtmlImage(rendered.objectUrl);
      loadedStampImages.set(key, stampImg);
    }

    const rect = computeImageDrawRect(
      stamp.normCenterX,
      stamp.normCenterY,
      stamp.sizeValue,
      stampAspectRatio,
      session.width,
      session.height,
    );

    ctx.save();
    ctx.globalCompositeOperation = 'multiply';
    const cx = rect.x + rect.width / 2;
    const cy = rect.y + rect.height / 2;
    ctx.translate(cx, cy);
    if (stamp.tiltDeg !== 0) {
      ctx.rotate((stamp.tiltDeg * Math.PI) / 180);
    }
    ctx.drawImage(stampImg, -rect.width / 2, -rect.height / 2, rect.width, rect.height);
    ctx.restore();
  }

  try {
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (blob) => {
          if (blob) resolve(blob);
          else reject(new Error(friendlyErrorMessage('save-failed')));
        },
        session.mimeType,
        session.mimeType === 'image/jpeg' ? 0.94 : undefined,
      );
    });
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

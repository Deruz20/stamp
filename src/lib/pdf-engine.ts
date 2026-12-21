import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist/types/src/display/api';
import { PDFContentStream, PDFDocument, degrees, pushGraphicsState, popGraphicsState } from '@cantoo/pdf-lib';
import { computePdfDrawPlacement } from './pdf-coords';
import type { PlacedStamp, SavedStampRecord } from '../types';
import type { StampRenderCache } from './stamp-svg';

export type PdfViewport = ReturnType<PDFPageProxy['getViewport']>;

let workerConfigured = false;

export function ensurePdfJsWorker(): void {
  if (workerConfigured) return;
  const baseUrl = import.meta.env.BASE_URL || './';
  const normalizedBase = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  pdfjsLib.GlobalWorkerOptions.workerSrc = `${normalizedBase}pdfjs/pdf.worker.min.mjs`;
  workerConfigured = true;
}

export interface LoadedPdfPageMeta {
  pageIndex: number; // 0-based
  pageNumber: number; // 1-based
  widthPt: number;
  heightPt: number;
  rotateDeg: number;
  viewportAt1: PdfViewport;
  proxy: PDFPageProxy;
}

export interface LoadedPdfSession {
  bytes: Uint8Array;
  numPages: number;
  isDigitallySigned: boolean;
  pdfDoc: PDFDocumentProxy;
  pages: LoadedPdfPageMeta[];
  destroy: () => Promise<void>;
}

export function detectDigitalSignatureInBytes(bytes: Uint8Array): boolean {
  // Scan ASCII tokens commonly present in PDF signature dictionaries (/FT /Sig, /Type /Sig, /ByteRange)
  const decoder = new TextDecoder('latin1');
  const text = decoder.decode(bytes);
  const hasSigType = /\/Type\s*\/Sig\b/.test(text);
  const hasSigField = /\/FT\s*\/Sig\b/.test(text);
  const hasByteRange = /\/ByteRange\s*\[/.test(text);
  return (hasSigType || hasSigField) && hasByteRange;
}

export async function openPdfSession(rawBytes: Uint8Array): Promise<LoadedPdfSession> {
  ensurePdfJsWorker();
  const baseUrl = import.meta.env.BASE_URL || './';
  const normalizedBase = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;

  // Pass a copy to pdfjs because pdfjs may transfer/detach the buffer to the worker
  const pdfJsBytes = rawBytes.slice();
  const loadingTask = pdfjsLib.getDocument({
    data: pdfJsBytes,
    cMapUrl: `${normalizedBase}pdfjs/cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${normalizedBase}pdfjs/standard_fonts/`,
    useWorkerFetch: false,
    isEvalSupported: false,
  });

  let pdfDoc: PDFDocumentProxy;
  try {
    pdfDoc = await loadingTask.promise;
  } catch (err: unknown) {
    const anyErr = err as { name?: string; message?: string };
    const name = anyErr?.name ?? '';
    const msg = (anyErr?.message ?? '').toLowerCase();
    if (name === 'PasswordException' || msg.includes('password') || msg.includes('encrypted')) {
      throw new Error('This PDF is encrypted or password-protected. Remove the password first, then open it here.');
    }
    throw new Error(anyErr?.message || 'Could not open this PDF file.');
  }

  let hasSigField = false;
  try {
    const fieldObjects = await pdfDoc.getFieldObjects();
    if (fieldObjects) {
      for (const fieldList of Object.values(fieldObjects)) {
        if (
          Array.isArray(fieldList) &&
          fieldList.some(
            (f) => f !== null && typeof f === 'object' && 'type' in f && (f as { type?: string }).type === 'signature',
          )
        ) {
          hasSigField = true;
          break;
        }
      }
    }
  } catch {
    // Non-fatal; fallback byte scanner still inspects /ByteRange + /Sig
  }

  const isDigitallySigned = hasSigField || detectDigitalSignatureInBytes(rawBytes);

  const pages: LoadedPdfPageMeta[] = [];
  for (let i = 1; i <= pdfDoc.numPages; i++) {
    const proxy = await pdfDoc.getPage(i);
    const viewportAt1 = proxy.getViewport({ scale: 1 });
    pages.push({
      pageIndex: i - 1,
      pageNumber: i,
      widthPt: viewportAt1.width,
      heightPt: viewportAt1.height,
      rotateDeg: proxy.rotate ?? 0,
      viewportAt1,
      proxy,
    });
  }

  return {
    bytes: rawBytes,
    numPages: pdfDoc.numPages,
    isDigitallySigned,
    pdfDoc,
    pages,
    destroy: async () => {
      await pdfDoc.destroy();
    },
  };
}

export async function renderPdfPageToCanvas(
  pageMeta: LoadedPdfPageMeta,
  canvas: HTMLCanvasElement,
  cssWidth: number,
  devicePixelRatio: number = Math.min(window.devicePixelRatio || 1, 2),
): Promise<void> {
  const scale = (cssWidth / pageMeta.widthPt) * devicePixelRatio;
  const viewport = pageMeta.proxy.getViewport({ scale });

  canvas.width = Math.max(1, Math.floor(viewport.width));
  canvas.height = Math.max(1, Math.floor(viewport.height));

  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const task = pageMeta.proxy.render({
    canvasContext: ctx,
    viewport,
  });
  await task.promise;
}

export async function exportStampedPdf(
  session: LoadedPdfSession,
  stamps: PlacedStamp[],
  savedStamp: SavedStampRecord,
  renderCache: StampRenderCache,
): Promise<Uint8Array> {
  let pdfDoc: PDFDocument;
  try {
    pdfDoc = await PDFDocument.load(session.bytes, { ignoreEncryption: false });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message.toLowerCase() : '';
    if (msg.includes('encrypt') || msg.includes('password')) {
      throw new Error('This PDF is encrypted or password-protected and cannot be saved.');
    }
    throw err;
  }

  const pdfPages = pdfDoc.getPages();
  const stampAspectRatio = savedStamp.viewBoxHeight / savedStamp.viewBoxWidth;
  const embeddedByDate = new Map<string, Awaited<ReturnType<PDFDocument['embedPng']>>>();

  // Wrap pre-existing content streams on stamped pages so unbalanced CTM states cannot shift our stamps
  const wrappedPages = new Set<number>();

  for (const stamp of stamps) {
    const pageMeta = session.pages[stamp.pageIndex];
    const pdfPage = pdfPages[stamp.pageIndex];
    if (!pageMeta || !pdfPage) continue;

    if (!wrappedPages.has(stamp.pageIndex)) {
      wrappedPages.add(stamp.pageIndex);
      if (pdfPage.node.Contents()) {
        pdfPage.node.normalize();
        const start = PDFContentStream.of(pdfDoc.context.obj({}), [pushGraphicsState()]);
        const end = PDFContentStream.of(pdfDoc.context.obj({}), [popGraphicsState()]);
        const startRef = pdfDoc.context.register(start);
        const endRef = pdfDoc.context.register(end);
        pdfPage.node.wrapContentStreams(startRef, endRef);
      }
    }

    let embeddedPng = embeddedByDate.get(stamp.dateLabel);
    if (!embeddedPng) {
      const rendered = await renderCache.getOrRender(
        `${savedStamp.updatedAt}`,
        savedStamp.svgText,
        stamp.dateLabel,
      );
      embeddedPng = await pdfDoc.embedPng(rendered.bytes);
      embeddedByDate.set(stamp.dateLabel, embeddedPng);
    }

    const placement = computePdfDrawPlacement(
      {
        normCenterX: stamp.normCenterX,
        normCenterY: stamp.normCenterY,
        widthMm: stamp.sizeValue,
        stampAspectRatio,
        pageRotateDeg: pageMeta.rotateDeg,
      },
      pageMeta.viewportAt1,
    );

    pdfPage.drawImage(embeddedPng, {
      x: placement.x,
      y: placement.y,
      width: placement.width,
      height: placement.height,
      rotate: degrees(placement.rotateDeg),
    });
  }

  return pdfDoc.save();
}

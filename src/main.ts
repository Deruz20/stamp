import './style.css';
import { formatStampDate, todayLocalIso } from './lib/date';
import {
  buildStampedFileName,
  canShareFilesInBrowser,
  isWordDocument,
  shareExportedFile,
  splitFileName,
  triggerBlobDownload,
} from './lib/export-file';
import {
  computeImageOverlayBox,
  DEFAULT_IMAGE_PCT,
  exportStampedImage,
  MAX_IMAGE_PCT,
  MIN_IMAGE_PCT,
  openImageSession,
  type LoadedImageSession,
} from './lib/image-engine';
import { computePdfOverlayBox, DEFAULT_STAMP_MM, MAX_STAMP_MM, MIN_STAMP_MM } from './lib/pdf-coords';
import {
  exportStampedPdf,
  openPdfSession,
  renderPdfPageToCanvas,
  type LoadedPdfSession,
} from './lib/pdf-engine';
import { getSavedStamp, removeStamp, saveStamp } from './lib/stamp-store';
import { registerOfflinePwa } from './lib/pwa';
import { inspectStampSvg, StampRenderCache } from './lib/stamp-svg';
import type { OpenedDocument, PlacedStamp, SavedStampRecord } from './types';

const appRoot = document.querySelector<HTMLDivElement>('#app')!;
const renderCache = new StampRenderCache();

let savedStamp: SavedStampRecord | null = null;
let stampPreviewUrl = '';
let selectedDateIso = todayLocalIso();
let defaultPdfMm = DEFAULT_STAMP_MM;
let defaultImagePct = DEFAULT_IMAGE_PCT;

let currentDoc: OpenedDocument | null = null;
let pdfSession: LoadedPdfSession | null = null;
let imageSession: LoadedImageSession | null = null;
let placedStamps: PlacedStamp[] = [];
let selectedStampId: string | null = null;
let undoStack: PlacedStamp[][] = [];
let bannerMessage: { kind: 'error' | 'warn' | 'info'; text: string } | null = null;
let isExporting = false;
let liveAnnouncement = '';

let pageObserver: IntersectionObserver | null = null;
const renderedPages = new Set<number>();

function esc(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function pushUndoSnapshot(): void {
  undoStack.push(placedStamps.map((s) => ({ ...s })));
  if (undoStack.length > 50) undoStack.shift();
}

function announce(text: string): void {
  liveAnnouncement = text;
  const region = appRoot.querySelector<HTMLDivElement>('#live-region');
  if (region) region.textContent = text;
}

function clearObserver(): void {
  if (pageObserver) {
    pageObserver.disconnect();
    pageObserver = null;
  }
  renderedPages.clear();
}

async function closeCurrentDocument(): Promise<void> {
  clearObserver();
  if (pdfSession) {
    await pdfSession.destroy();
    pdfSession = null;
  }
  if (imageSession) {
    imageSession.destroy();
    imageSession = null;
  }
  currentDoc = null;
  placedStamps = [];
  selectedStampId = null;
  undoStack = [];
}

async function refreshStampPreview(): Promise<void> {
  if (!savedStamp) {
    stampPreviewUrl = '';
    return;
  }
  const label = formatStampDate(selectedDateIso);
  const rendered = await renderCache.getOrRender(
    `${savedStamp.updatedAt}`,
    savedStamp.svgText,
    label,
  );
  stampPreviewUrl = rendered.objectUrl;
}

async function handleStampFile(file: File): Promise<void> {
  try {
    const svgText = await file.text();
    const parsed = inspectStampSvg(svgText);
    const record: SavedStampRecord = {
      id: 'active',
      name: file.name,
      svgText,
      viewBoxWidth: parsed.viewBoxWidth,
      viewBoxHeight: parsed.viewBoxHeight,
      updatedAt: Date.now(),
    };
    await saveStamp(record);
    renderCache.clear();
    savedStamp = record;
    bannerMessage = null;
    await refreshStampPreview();
    renderApp();
  } catch (err) {
    bannerMessage = {
      kind: 'error',
      text: err instanceof Error ? err.message : 'Could not import stamp file.',
    };
    renderApp();
  }
}

async function handleRemoveStamp(): Promise<void> {
  await removeStamp();
  renderCache.clear();
  savedStamp = null;
  stampPreviewUrl = '';
  placedStamps = [];
  selectedStampId = null;
  undoStack = [];
  bannerMessage = null;
  renderApp();
}

async function handleDocumentFile(file: File): Promise<void> {
  if (isWordDocument(file.name, file.type)) {
    bannerMessage = {
      kind: 'warn',
      text: 'Save it as PDF first, then open it here.',
    };
    renderApp();
    return;
  }

  const { baseName, extension } = splitFileName(file.name);
  const lowerMime = file.type.toLowerCase();
  const isPdf = extension === 'pdf' || lowerMime === 'application/pdf';
  const isPng = extension === 'png' || lowerMime === 'image/png';
  const isJpeg = extension === 'jpg' || extension === 'jpeg' || lowerMime === 'image/jpeg';

  if (!isPdf && !isPng && !isJpeg) {
    bannerMessage = {
      kind: 'error',
      text: 'Unsupported file type. Open a PDF, JPG, or PNG.',
    };
    renderApp();
    return;
  }

  try {
    await closeCurrentDocument();

    if (isPdf) {
      const rawBytes = new Uint8Array(await file.arrayBuffer());
      const session = await openPdfSession(rawBytes);
      pdfSession = session;
      currentDoc = {
        kind: 'pdf',
        name: file.name,
        baseName,
        extension: 'pdf',
        mimeType: 'application/pdf',
      };
      bannerMessage = session.isDigitallySigned
        ? {
            kind: 'warn',
            text: 'This PDF has a digital signature. Stamping and saving will invalidate the signature.',
          }
        : null;
    } else {
      const mimeType: 'image/jpeg' | 'image/png' = isPng ? 'image/png' : 'image/jpeg';
      const imgSess = await openImageSession(file, mimeType);
      imageSession = imgSess;
      currentDoc = {
        kind: 'image',
        name: file.name,
        baseName,
        extension: extension || (isPng ? 'png' : 'jpg'),
        mimeType,
      };
      bannerMessage = null;
    }

    renderApp();
  } catch (err) {
    await closeCurrentDocument();
    bannerMessage = {
      kind: 'error',
      text: err instanceof Error ? err.message : 'Could not open this document.',
    };
    renderApp();
  }
}

function getSelectedStamp(): PlacedStamp | undefined {
  return placedStamps.find((s) => s.id === selectedStampId);
}

function getDefaultSizeForCurrentDoc(): number {
  return currentDoc?.kind === 'image' ? defaultImagePct : defaultPdfMm;
}

function computeOverlayBoxForCurrentDoc(
  stamp: PlacedStamp,
  pageWidth: number,
  pageHeight: number,
): { leftFrac: number; topFrac: number; widthFrac: number; heightFrac: number } {
  if (!savedStamp) {
    return { leftFrac: 0, topFrac: 0, widthFrac: 0.2, heightFrac: 0.13 };
  }
  const aspectRatio = savedStamp.viewBoxHeight / savedStamp.viewBoxWidth;
  if (currentDoc?.kind === 'image') {
    return computeImageOverlayBox(
      stamp.normCenterX,
      stamp.normCenterY,
      stamp.sizeValue,
      aspectRatio,
      pageWidth,
      pageHeight,
    );
  }
  return computePdfOverlayBox(
    stamp.normCenterX,
    stamp.normCenterY,
    stamp.sizeValue,
    aspectRatio,
    pageWidth,
    pageHeight,
  );
}

async function placeStampOnPage(pageIndex: number, normCenterX: number, normCenterY: number): Promise<void> {
  if (!savedStamp) {
    bannerMessage = { kind: 'warn', text: 'Import a stamp (.stamp.svg) first.' };
    renderApp();
    return;
  }
  const dateLabel = formatStampDate(selectedDateIso);
  await renderCache.getOrRender(`${savedStamp.updatedAt}`, savedStamp.svgText, dateLabel);

  pushUndoSnapshot();
  const id = `stamp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const newStamp: PlacedStamp = {
    id,
    pageIndex,
    normCenterX: clamp(normCenterX, 0.02, 0.98),
    normCenterY: clamp(normCenterY, 0.02, 0.98),
    sizeValue: getDefaultSizeForCurrentDoc(),
    dateIso: selectedDateIso,
    dateLabel,
  };
  placedStamps.push(newStamp);
  selectedStampId = id;
  announce(`Placed stamp dated ${dateLabel}`);
  renderApp();
}

function deleteSelectedStamp(): void {
  if (!selectedStampId) return;
  const target = getSelectedStamp();
  if (!target) return;
  pushUndoSnapshot();
  placedStamps = placedStamps.filter((s) => s.id !== selectedStampId);
  selectedStampId = placedStamps.at(-1)?.id ?? null;
  announce(`Deleted stamp dated ${target.dateLabel}`);
  renderApp();
}

function undoLastChange(): void {
  const prev = undoStack.pop();
  if (!prev) return;
  placedStamps = prev;
  if (selectedStampId && !placedStamps.some((s) => s.id === selectedStampId)) {
    selectedStampId = placedStamps.at(-1)?.id ?? null;
  }
  announce('Undid last stamp change');
  renderApp();
}

async function exportCurrentDocument(shareAfter: boolean): Promise<void> {
  if (!currentDoc || !savedStamp || placedStamps.length === 0 || isExporting) return;
  isExporting = true;
  renderApp();

  try {
    let outBlob: Blob;
    let outName: string;

    if (currentDoc.kind === 'pdf' && pdfSession) {
      const outBytes = await exportStampedPdf(pdfSession, placedStamps, savedStamp, renderCache);
      outBlob = new Blob([outBytes.buffer as ArrayBuffer], { type: 'application/pdf' });
      outName = buildStampedFileName(currentDoc.name, 'pdf');
    } else if (currentDoc.kind === 'image' && imageSession) {
      outBlob = await exportStampedImage(imageSession, placedStamps, savedStamp, renderCache);
      outName = buildStampedFileName(currentDoc.name, currentDoc.extension);
    } else {
      return;
    }

    if (shareAfter) {
      await shareExportedFile(outBlob, outName, currentDoc.mimeType);
    } else {
      triggerBlobDownload(outBlob, outName);
      bannerMessage = {
        kind: 'info',
        text: `Saved ${outName}`,
      };
    }
  } catch (err) {
    bannerMessage = {
      kind: 'error',
      text: err instanceof Error ? err.message : 'Failed to save stamped document.',
    };
  } finally {
    isExporting = false;
    renderApp();
  }
}

function attachStampOverlays(
  frame: HTMLElement,
  pageIndex: number,
  pageWidth: number,
  pageHeight: number,
  pageLabel: string,
): void {
  if (!savedStamp) return;

  const pageStamps = placedStamps.filter((s) => s.pageIndex === pageIndex);
  for (const stamp of pageStamps) {
    const box = computeOverlayBoxForCurrentDoc(stamp, pageWidth, pageHeight);

    const overlay = document.createElement('div');
    overlay.className = `stamp-overlay${stamp.id === selectedStampId ? ' selected' : ''}`;
    overlay.tabIndex = 0;
    overlay.setAttribute('role', 'button');
    overlay.setAttribute(
      'aria-label',
      `Stamp ${stamp.dateLabel} on ${pageLabel}. Drag or use arrow keys to move.`,
    );
    overlay.style.left = `${box.leftFrac * 100}%`;
    overlay.style.top = `${box.topFrac * 100}%`;
    overlay.style.width = `${box.widthFrac * 100}%`;
    overlay.style.height = `${box.heightFrac * 100}%`;

    const img = document.createElement('img');
    const cached = renderCache.getCached(`${savedStamp.updatedAt}`, stamp.dateLabel);
    if (cached) {
      img.src = cached.objectUrl;
    } else {
      void renderCache
        .getOrRender(`${savedStamp.updatedAt}`, savedStamp.svgText, stamp.dateLabel)
        .then((res) => {
          img.src = res.objectUrl;
        });
    }
    img.alt = '';
    overlay.appendChild(img);

    const tag = document.createElement('span');
    tag.className = 'stamp-date-tag';
    tag.textContent = stamp.dateLabel;
    overlay.appendChild(tag);

    let dragging = false;
    let moved = false;
    let startX = 0;
    let startY = 0;
    let startCenterX = stamp.normCenterX;
    let startCenterY = stamp.normCenterY;
    let preDragSnapshot: PlacedStamp[] | null = null;

    overlay.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.stopPropagation();
      selectedStampId = stamp.id;
      preDragSnapshot = placedStamps.map((s) => ({ ...s }));
      startX = e.clientX;
      startY = e.clientY;
      startCenterX = stamp.normCenterX;
      startCenterY = stamp.normCenterY;
      dragging = true;
      moved = false;
      overlay.setPointerCapture(e.pointerId);
    });

    overlay.addEventListener('pointermove', (e) => {
      if (!dragging || !overlay.hasPointerCapture(e.pointerId)) return;
      const rect = frame.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      if (!moved && Math.hypot(dx, dy) < 3) return;
      moved = true;
      overlay.classList.add('dragging');
      stamp.normCenterX = clamp(startCenterX + dx / rect.width, 0.02, 0.98);
      stamp.normCenterY = clamp(startCenterY + dy / rect.height, 0.02, 0.98);

      const updatedBox = computeOverlayBoxForCurrentDoc(stamp, pageWidth, pageHeight);
      overlay.style.left = `${updatedBox.leftFrac * 100}%`;
      overlay.style.top = `${updatedBox.topFrac * 100}%`;
    });

    const endDrag = () => {
      if (!dragging) return;
      dragging = false;
      overlay.classList.remove('dragging');
      if (moved && preDragSnapshot) {
        undoStack.push(preDragSnapshot);
        if (undoStack.length > 50) undoStack.shift();
        announce(`Moved stamp dated ${stamp.dateLabel}`);
      } else {
        renderApp();
      }
      preDragSnapshot = null;
    };

    overlay.addEventListener('pointerup', endDrag);
    overlay.addEventListener('pointercancel', endDrag);
    overlay.addEventListener('lostpointercapture', endDrag);

    overlay.addEventListener('click', (e) => {
      e.stopPropagation();
    });

    overlay.addEventListener('keydown', (e) => {
      const step = e.shiftKey ? 0.002 : 0.01;
      let dx = 0;
      let dy = 0;
      if (e.key === 'ArrowLeft') dx = -step;
      else if (e.key === 'ArrowRight') dx = step;
      else if (e.key === 'ArrowUp') dy = -step;
      else if (e.key === 'ArrowDown') dy = step;
      else if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        selectedStampId = stamp.id;
        deleteSelectedStamp();
        return;
      } else {
        return;
      }
      e.preventDefault();
      pushUndoSnapshot();
      stamp.normCenterX = clamp(stamp.normCenterX + dx, 0.02, 0.98);
      stamp.normCenterY = clamp(stamp.normCenterY + dy, 0.02, 0.98);
      announce(`Moved stamp dated ${stamp.dateLabel}`);
      renderApp();
    });

    frame.appendChild(overlay);
  }
}

function renderPdfStage(stageEl: HTMLElement): void {
  if (!pdfSession || !savedStamp) return;
  clearObserver();

  const containerWidth = Math.min(stageEl.clientWidth || 780, 780);

  for (const pageMeta of pdfSession.pages) {
    const frame = document.createElement('div');
    frame.className = 'page-frame';
    frame.dataset.pageIndex = String(pageMeta.pageIndex);
    frame.style.aspectRatio = `${pageMeta.widthPt} / ${pageMeta.heightPt}`;

    const canvas = document.createElement('canvas');
    frame.appendChild(canvas);

    const badge = document.createElement('span');
    badge.className = 'page-badge';
    badge.textContent = `Page ${pageMeta.pageNumber} / ${pdfSession.numPages}`;
    frame.appendChild(badge);

    frame.addEventListener('click', (event) => {
      if ((event.target as HTMLElement).closest('.stamp-overlay')) return;
      const rect = frame.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const nx = (event.clientX - rect.left) / rect.width;
      const ny = (event.clientY - rect.top) / rect.height;
      void placeStampOnPage(pageMeta.pageIndex, nx, ny);
    });

    attachStampOverlays(
      frame,
      pageMeta.pageIndex,
      pageMeta.widthPt,
      pageMeta.heightPt,
      `page ${pageMeta.pageNumber}`,
    );

    stageEl.appendChild(frame);
  }

  pageObserver = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const frame = entry.target as HTMLElement;
        const pageIndex = Number(frame.dataset.pageIndex);
        const pageMeta = pdfSession?.pages[pageIndex];
        const canvas = frame.querySelector<HTMLCanvasElement>('canvas');
        if (!pageMeta || !canvas) continue;

        if (entry.isIntersecting) {
          if (!renderedPages.has(pageIndex)) {
            renderedPages.add(pageIndex);
            const width = Math.max(300, Math.min(frame.clientWidth || containerWidth, 780));
            void renderPdfPageToCanvas(pageMeta, canvas, width);
          }
        } else if (renderedPages.has(pageIndex)) {
          const viewportMid = window.innerHeight / 2;
          const rect = entry.boundingClientRect;
          if (Math.abs(rect.top + rect.height / 2 - viewportMid) > window.innerHeight * 3) {
            renderedPages.delete(pageIndex);
            canvas.width = 0;
            canvas.height = 0;
          }
        }
      }
    },
    { rootMargin: '300px 0px' },
  );

  stageEl.querySelectorAll<HTMLElement>('.page-frame').forEach((el) => pageObserver?.observe(el));
}

function renderImageStage(stageEl: HTMLElement): void {
  if (!imageSession || !savedStamp) return;

  const frame = document.createElement('div');
  frame.className = 'page-frame';
  frame.dataset.pageIndex = '0';
  frame.style.aspectRatio = `${imageSession.width} / ${imageSession.height}`;

  const img = document.createElement('img');
  img.className = 'doc-image';
  img.src = imageSession.objectUrl;
  img.alt = currentDoc?.name || 'Opened image';
  frame.appendChild(img);

  frame.addEventListener('click', (event) => {
    if ((event.target as HTMLElement).closest('.stamp-overlay')) return;
    const rect = frame.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const nx = (event.clientX - rect.left) / rect.width;
    const ny = (event.clientY - rect.top) / rect.height;
    void placeStampOnPage(0, nx, ny);
  });

  attachStampOverlays(frame, 0, imageSession.width, imageSession.height, 'image');
  stageEl.appendChild(frame);
}

function renderApp(): void {
  const dateLabel = formatStampDate(selectedDateIso);
  const selectedStamp = getSelectedStamp();
  const isImage = currentDoc?.kind === 'image';
  const sliderMin = isImage ? MIN_IMAGE_PCT : MIN_STAMP_MM;
  const sliderMax = isImage ? MAX_IMAGE_PCT : MAX_STAMP_MM;
  const sliderUnit = isImage ? '%' : ' mm';
  const activeSize = selectedStamp ? selectedStamp.sizeValue : getDefaultSizeForCurrentDoc();
  const showShare = currentDoc !== null && canShareFilesInBrowser(currentDoc.mimeType);

  appRoot.innerHTML = `
    <div class="app-shell">
      <div id="live-region" class="visually-hidden" aria-live="polite">${esc(liveAnnouncement)}</div>
      <header class="topbar">
        <div class="brand">
          <img src="./icon.svg" alt="" />
          <span>Jiddah Stamp</span>
        </div>
        <div class="topbar-actions">
          <label class="btn btn-sm" for="stamp-file-input">
            ${savedStamp ? 'Change stamp' : 'Import stamp'}
          </label>
          <input id="stamp-file-input" class="visually-hidden" type="file" accept=".svg,image/svg+xml" />
          ${
            savedStamp
              ? `<label class="btn btn-sm btn-primary" for="doc-file-input">${currentDoc ? 'Open another' : 'Open PDF / Image'}</label>
                 <input id="doc-file-input" class="visually-hidden" type="file" accept=".pdf,.jpg,.jpeg,.png,.doc,.docx,application/pdf,image/jpeg,image/png" />`
              : ''
          }
        </div>
      </header>

      ${
        savedStamp
          ? `<div class="date-bar">
              <div class="date-group">
                <label for="stamp-date-input" class="status-meta">Date:</label>
                <input id="stamp-date-input" class="date-input" type="date" value="${esc(selectedDateIso)}" />
                <span class="date-pill">${esc(dateLabel)}</span>
              </div>
              <div class="date-group">
                <button id="undo-btn" type="button" class="btn btn-sm" ${undoStack.length === 0 ? 'disabled' : ''}>Undo</button>
                ${selectedStamp ? '<button id="apply-date-btn" type="button" class="btn btn-sm" title="Apply current date to selected stamp">Set selected date</button>' : ''}
                ${selectedStamp ? '<button id="delete-btn" type="button" class="btn btn-sm btn-danger">Delete</button>' : ''}
              </div>
            </div>`
          : ''
      }

      ${bannerMessage ? `<div class="banner banner-${bannerMessage.kind}" role="status"><span>${esc(bannerMessage.text)}</span></div>` : ''}

      <main class="main-area">
        ${
          !currentDoc
            ? `<div class="setup-grid">
                <section class="card">
                  <h2>${savedStamp ? `Saved stamp: ${esc(savedStamp.name)}` : '1. Import your stamp file'}</h2>
                  <p>${savedStamp ? `Saved on this device (${esc(dateLabel)}). You can replace or remove it anytime.` : 'Import a .stamp.svg file. It stays saved on your device in IndexedDB.'}</p>
                  ${stampPreviewUrl ? `<div class="stamp-preview-box"><img src="${stampPreviewUrl}" alt="Stamp preview for ${esc(dateLabel)}" /></div>` : ''}
                  <div style="display:flex; gap:8px; flex-wrap:wrap;">
                    <label class="btn btn-sm ${savedStamp ? '' : 'btn-primary'}" for="stamp-file-input-card">
                      ${savedStamp ? 'Replace stamp' : 'Choose .stamp.svg'}
                    </label>
                    <input id="stamp-file-input-card" class="visually-hidden" type="file" accept=".svg,image/svg+xml" />
                    ${savedStamp ? '<button id="remove-stamp-btn" type="button" class="btn btn-sm btn-danger">Remove stamp</button>' : ''}
                  </div>
                </section>
                <section class="card">
                  <h2>2. Open a PDF or image</h2>
                  <p>Select a PDF, JPG, or PNG from your device. Documents stay completely offline on your device.</p>
                  <div>
                    <label class="btn btn-sm ${savedStamp ? 'btn-primary' : ''}" for="doc-file-input-card">Open PDF / JPG / PNG</label>
                    <input id="doc-file-input-card" class="visually-hidden" type="file" accept=".pdf,.jpg,.jpeg,.png,.doc,.docx,application/pdf,image/jpeg,image/png" />
                  </div>
                </section>
              </div>`
            : `<p class="stage-hint">Tap the ${isImage ? 'image' : 'page'} to place the stamp (${esc(dateLabel)}). Drag to move.</p>
               <div id="document-stage" class="document-stage"></div>`
        }
      </main>

      ${
        currentDoc
          ? `<footer class="bottom-dock">
              <div class="dock-row">
                <div class="slider-wrap">
                  <label for="size-slider">Size: <span id="size-readout">${activeSize}${sliderUnit}</span></label>
                  <input id="size-slider" type="range" min="${sliderMin}" max="${sliderMax}" step="1" value="${activeSize}" />
                </div>
                <div class="topbar-actions">
                  <button id="save-btn" type="button" class="btn btn-primary" ${placedStamps.length === 0 || isExporting ? 'disabled' : ''}>
                    ${isExporting ? 'Saving...' : 'Save'}
                  </button>
                  ${
                    showShare
                      ? `<button id="share-btn" type="button" class="btn" ${placedStamps.length === 0 || isExporting ? 'disabled' : ''}>Share</button>`
                      : ''
                  }
                </div>
              </div>
            </footer>`
          : ''
      }
    </div>
  `;

  for (const id of ['stamp-file-input', 'stamp-file-input-card']) {
    const input = appRoot.querySelector<HTMLInputElement>(`#${id}`);
    input?.addEventListener('change', () => {
      const file = input.files?.[0];
      if (file) void handleStampFile(file);
    });
  }

  for (const id of ['doc-file-input', 'doc-file-input-card']) {
    const input = appRoot.querySelector<HTMLInputElement>(`#${id}`);
    input?.addEventListener('change', () => {
      const file = input.files?.[0];
      if (file) void handleDocumentFile(file);
    });
  }

  appRoot.querySelector<HTMLButtonElement>('#remove-stamp-btn')?.addEventListener('click', () => {
    void handleRemoveStamp();
  });

  appRoot.querySelector<HTMLInputElement>('#stamp-date-input')?.addEventListener('change', (e) => {
    const val = (e.currentTarget as HTMLInputElement).value;
    if (!val) return;
    selectedDateIso = val;
    void refreshStampPreview().then(renderApp);
  });

  appRoot.querySelector<HTMLButtonElement>('#apply-date-btn')?.addEventListener('click', async () => {
    const sel = getSelectedStamp();
    if (!sel || !savedStamp) return;
    const label = formatStampDate(selectedDateIso);
    await renderCache.getOrRender(`${savedStamp.updatedAt}`, savedStamp.svgText, label);
    pushUndoSnapshot();
    sel.dateIso = selectedDateIso;
    sel.dateLabel = label;
    announce(`Updated selected stamp date to ${label}`);
    renderApp();
  });

  appRoot.querySelector<HTMLButtonElement>('#delete-btn')?.addEventListener('click', deleteSelectedStamp);
  appRoot.querySelector<HTMLButtonElement>('#undo-btn')?.addEventListener('click', undoLastChange);

  const slider = appRoot.querySelector<HTMLInputElement>('#size-slider');
  const sizeReadout = appRoot.querySelector<HTMLElement>('#size-readout');
  let sliderUndoCaptured = false;

  slider?.addEventListener('pointerdown', () => {
    sliderUndoCaptured = false;
  });

  slider?.addEventListener('input', () => {
    const val = Number(slider.value);
    if (isImage) defaultImagePct = val;
    else defaultPdfMm = val;
    if (sizeReadout) sizeReadout.textContent = `${val}${sliderUnit}`;

    const sel = getSelectedStamp();
    if (sel && savedStamp) {
      if (!sliderUndoCaptured) {
        pushUndoSnapshot();
        sliderUndoCaptured = true;
      }
      sel.sizeValue = val;
      const frame = appRoot.querySelector<HTMLElement>(`.page-frame[data-page-index="${sel.pageIndex}"]`);
      const overlay = frame?.querySelector<HTMLElement>('.stamp-overlay.selected');
      const dims = isImage
        ? imageSession && { w: imageSession.width, h: imageSession.height }
        : pdfSession?.pages[sel.pageIndex] && {
            w: pdfSession.pages[sel.pageIndex].widthPt,
            h: pdfSession.pages[sel.pageIndex].heightPt,
          };

      if (overlay && dims) {
        const box = computeOverlayBoxForCurrentDoc(sel, dims.w, dims.h);
        overlay.style.left = `${box.leftFrac * 100}%`;
        overlay.style.top = `${box.topFrac * 100}%`;
        overlay.style.width = `${box.widthFrac * 100}%`;
        overlay.style.height = `${box.heightFrac * 100}%`;
      }
    }
  });

  appRoot.querySelector<HTMLButtonElement>('#save-btn')?.addEventListener('click', () => {
    void exportCurrentDocument(false);
  });

  appRoot.querySelector<HTMLButtonElement>('#share-btn')?.addEventListener('click', () => {
    void exportCurrentDocument(true);
  });

  const stage = appRoot.querySelector<HTMLElement>('#document-stage');
  if (stage) {
    if (currentDoc?.kind === 'pdf') renderPdfStage(stage);
    else if (currentDoc?.kind === 'image') renderImageStage(stage);
  }
}

async function init(): Promise<void> {
  registerOfflinePwa(() => {
    if (!bannerMessage) {
      bannerMessage = { kind: 'info', text: 'Ready to work offline.' };
      renderApp();
    }
  });
  savedStamp = await getSavedStamp();
  if (savedStamp) {
    await refreshStampPreview();
  }
  renderApp();
}

void init();

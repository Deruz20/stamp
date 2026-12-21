import './style.css';
import { formatStampDate, todayLocalIso, yesterdayLocalIso } from './lib/date';
import {
  classifyStorageError,
  friendlyErrorMessage,
  MAX_DOCUMENT_BYTES,
} from './lib/errors';
import {
  buildStampedFileName,
  canShareFilesInBrowser,
  isWordDocument,
  shareExportedFile,
  splitFileName,
  triggerBlobDownload,
} from './lib/export-file';
import { icons } from './lib/icons';
import {
  computeImageOverlayBox,
  DEFAULT_IMAGE_PCT,
  exportStampedImage,
  MAX_IMAGE_PCT,
  MIN_IMAGE_PCT,
  openImageSession,
  type LoadedImageSession,
} from './lib/image-engine';
import {
  computePdfOverlayBox,
  DEFAULT_STAMP_MM,
  MAX_STAMP_MM,
  MIN_STAMP_MM,
} from './lib/pdf-coords';
import type { LoadedPdfSession } from './lib/pdf-engine';
import { registerOfflinePwa } from './lib/pwa';
import {
  isOnboardingDone,
  loadLastPosition,
  loadSettings,
  markOnboardingDone,
  saveLastPosition,
  saveSettings,
  type SavedPosition,
} from './lib/settings-store';
import { consumeSharedDocument, registerFileLaunchConsumer } from './lib/shared-file';
import { decryptStampEnvelope, MIN_PASSPHRASE_LENGTH } from './lib/stamp-crypto';
import { getSavedStamp, removeStamp, saveStamp } from './lib/stamp-store';
import { inspectStampSvg, StampRenderCache } from './lib/stamp-svg';
import type { OpenedDocument, PlacedStamp, SavedStampRecord, StampSettings } from './types';

type PdfEngineModule = typeof import('./lib/pdf-engine');

const APP_VERSION = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '1.1.0';
const ONBOARDING_CARDS = [
  {
    title: '1. Ready right away',
    body: 'Unlock your school stamp once with the school passphrase. It stays saved on this device and works with no internet.',
  },
  {
    title: '2. Open and tap to stamp',
    body: 'Open any PDF or photo (or share straight from WhatsApp). Tap a page to stamp, drag to move, and resize with the slider.',
  },
  {
    title: '3. Save or share cleanly',
    body: 'Stamps print at true physical size with natural ink blend. Save a finished PDF or photo, or share it right back.',
  },
] as const;

const appRoot = document.querySelector<HTMLDivElement>('#app')!;
const renderCache = new StampRenderCache();

let pdfEnginePromise: Promise<PdfEngineModule> | null = null;
function loadPdfEngine(): Promise<PdfEngineModule> {
  pdfEnginePromise ??= import('./lib/pdf-engine');
  return pdfEnginePromise;
}

let savedStamp: SavedStampRecord | null = null;
let bundledEncryptedBytes: Uint8Array | null = null;
let settings: StampSettings = loadSettings();
let lastPosition: SavedPosition | null = loadLastPosition();

let selectedDateIso = todayLocalIso();
let defaultPdfMm = DEFAULT_STAMP_MM;
let defaultImagePct = DEFAULT_IMAGE_PCT;

let currentDoc: OpenedDocument | null = null;
let pdfSession: LoadedPdfSession | null = null;
let imageSession: LoadedImageSession | null = null;
let placedStamps: PlacedStamp[] = [];
let selectedStampId: string | null = null;
let undoStack: PlacedStamp[][] = [];
let hasUnsavedChanges = false;
let isExporting = false;
let isUnlocking = false;
let liveAnnouncement = '';
let offlineReady = false;
let pendingUpdateFn: (() => void) | null = null;
let menuOpen = false;

let bannerMessage: { kind: 'error' | 'warn' | 'info'; text: string } | null = null;
let unlockError: string | null = null;

let onboardingStep: number | null = null;
let activeDialog: 'settings' | 'confirm-every-page' | 'confirm-discard' | 'confirm-remove' | null = null;
let pendingActionAfterDiscard: (() => void) | null = null;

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

function randomSeed(): number {
  if (globalThis.crypto?.getRandomValues) {
    const arr = new Uint32Array(1);
    globalThis.crypto.getRandomValues(arr);
    return arr[0] || 1;
  }
  return Math.floor(Math.random() * 0xffffffff) || 1;
}

function nextTiltDeg(): number {
  if (!settings.slightTilt) return 0;
  return Number(((Math.random() * 3) - 1.5).toFixed(2));
}

function stampAspectRatio(record: SavedStampRecord): number {
  if (record.heightMm > 0 && record.widthMm > 0) {
    return record.heightMm / record.widthMm;
  }
  return record.viewBoxHeight / record.viewBoxWidth;
}

function pdfSizeBounds(record: SavedStampRecord | null): { min: number; max: number; real: number } {
  const real = record?.widthMm ? Math.round(record.widthMm) : DEFAULT_STAMP_MM;
  return {
    min: Math.min(MIN_STAMP_MM, real),
    max: Math.max(MAX_STAMP_MM, real),
    real,
  };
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
  hasUnsavedChanges = false;
}

function guardUnsaved(action: () => void): void {
  if (currentDoc && placedStamps.length > 0 && hasUnsavedChanges) {
    pendingActionAfterDiscard = action;
    activeDialog = 'confirm-discard';
    renderApp();
    return;
  }
  action();
}

async function fetchBundledEncryptedStamp(): Promise<Uint8Array | null> {
  try {
    const res = await fetch('./stamp.enc');
    if (!res.ok) return null;
    const buf = new Uint8Array(await res.arrayBuffer());
    const header = new TextDecoder('ascii').decode(buf.subarray(0, 8));
    return header === 'JDSTAMP1' ? buf : null;
  } catch {
    return null;
  }
}

async function saveParsedStamp(name: string, svgText: string): Promise<void> {
  const parsed = inspectStampSvg(svgText);
  const record: SavedStampRecord = {
    id: 'active',
    name,
    svgText,
    viewBoxWidth: parsed.viewBoxWidth,
    viewBoxHeight: parsed.viewBoxHeight,
    widthMm: parsed.widthMm,
    heightMm: parsed.heightMm,
    updatedAt: Date.now(),
  };

  try {
    await saveStamp(record);
  } catch (err) {
    throw new Error(classifyStorageError(err));
  }

  renderCache.clear();
  savedStamp = record;
  defaultPdfMm = Math.round(record.widthMm);
  unlockError = null;
  bannerMessage = null;
  if (!isOnboardingDone()) {
    onboardingStep = 0;
  }
}

async function handlePassphraseSubmit(passphrase: string): Promise<void> {
  if (!bundledEncryptedBytes) {
    bundledEncryptedBytes = await fetchBundledEncryptedStamp();
  }
  if (!bundledEncryptedBytes) {
    unlockError = 'No bundled stamp.enc file was found. Use Import stamp below.';
    renderApp();
    return;
  }
  if (passphrase.length < MIN_PASSPHRASE_LENGTH) {
    unlockError = `Passphrase must be at least ${MIN_PASSPHRASE_LENGTH} characters.`;
    renderApp();
    return;
  }

  isUnlocking = true;
  unlockError = null;
  renderApp();

  try {
    const svgText = await decryptStampEnvelope(bundledEncryptedBytes, passphrase);
    await saveParsedStamp('School stamp', svgText);
    announce('Stamp unlocked and saved on this device.');
  } catch (err) {
    unlockError = err instanceof Error ? err.message : friendlyErrorMessage('wrong-passphrase');
  } finally {
    isUnlocking = false;
    renderApp();
  }
}

async function handleStampFile(file: File): Promise<void> {
  try {
    const svgText = await file.text();
    await saveParsedStamp(file.name, svgText);
    activeDialog = null;
    announce(`Loaded stamp ${file.name}`);
    renderApp();
  } catch (err) {
    bannerMessage = {
      kind: 'error',
      text: err instanceof Error ? err.message : friendlyErrorMessage('corrupt-file'),
    };
    renderApp();
  }
}

async function handleRemoveStampConfirmed(): Promise<void> {
  try {
    await removeStamp();
  } catch (err) {
    bannerMessage = { kind: 'error', text: classifyStorageError(err) };
    renderApp();
    return;
  }
  renderCache.clear();
  savedStamp = null;
  await closeCurrentDocument();
  activeDialog = null;
  bannerMessage = { kind: 'info', text: 'Stamp removed from this device.' };
  renderApp();
}

async function openDocumentNow(file: File): Promise<void> {
  if (!savedStamp) {
    bannerMessage = { kind: 'warn', text: 'Unlock or import a stamp first before opening a document.' };
    renderApp();
    return;
  }

  if (isWordDocument(file.name, file.type)) {
    bannerMessage = { kind: 'warn', text: friendlyErrorMessage('word-file') };
    renderApp();
    return;
  }

  if (file.size > MAX_DOCUMENT_BYTES) {
    bannerMessage = { kind: 'error', text: friendlyErrorMessage('too-large') };
    renderApp();
    return;
  }

  const { baseName, extension } = splitFileName(file.name);
  const lowerMime = file.type.toLowerCase();
  const isPdf = extension === 'pdf' || lowerMime === 'application/pdf';
  const isPng = extension === 'png' || lowerMime === 'image/png';
  const isJpeg = extension === 'jpg' || extension === 'jpeg' || lowerMime === 'image/jpeg';

  if (!isPdf && !isPng && !isJpeg) {
    bannerMessage = { kind: 'error', text: friendlyErrorMessage('unsupported-file') };
    renderApp();
    return;
  }

  try {
    await closeCurrentDocument();

    if (isPdf) {
      const rawBytes = new Uint8Array(await file.arrayBuffer());
      const pdfEngine = await loadPdfEngine();
      const session = await pdfEngine.openPdfSession(rawBytes);
      pdfSession = session;
      currentDoc = {
        kind: 'pdf',
        name: file.name,
        baseName,
        extension: 'pdf',
        mimeType: 'application/pdf',
      };
      bannerMessage = session.isDigitallySigned
        ? { kind: 'warn', text: friendlyErrorMessage('signed-pdf') }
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
      text: err instanceof Error ? err.message : friendlyErrorMessage('corrupt-file'),
    };
    renderApp();
  }
}

function handleDocumentFile(file: File): void {
  menuOpen = false;
  guardUnsaved(() => {
    void openDocumentNow(file);
  });
}

function getSelectedStamp(): PlacedStamp | undefined {
  return placedStamps.find((s) => s.id === selectedStampId);
}

function getDefaultSizeForCurrentDoc(): number {
  return currentDoc?.kind === 'image' ? defaultImagePct : defaultPdfMm;
}

/**
 * Updates stamp overlays & toolbar controls in-place without rebuilding `#document-stage`,
 * preserving exact scroll position, focus, and rendered PDF canvases.
 */
function syncWorkspaceInPlace(): void {
  if (!currentDoc || !savedStamp) return;

  const isImage = currentDoc.kind === 'image';
  const today = todayLocalIso();
  const yesterday = yesterdayLocalIso();
  const dateLabel = formatStampDate(selectedDateIso);
  const sel = getSelectedStamp();
  const unit = isImage ? '%' : ' mm';
  const activeSize = Math.round(sel ? sel.sizeValue : getDefaultSizeForCurrentDoc());

  // Sync date segmented controls & labels (desktop topbar + mobile dock)
  appRoot.querySelectorAll<HTMLElement>('[data-role="date-today"]').forEach((el) => {
    el.classList.toggle('active', selectedDateIso === today);
  });
  appRoot.querySelectorAll<HTMLElement>('[data-role="date-yest"]').forEach((el) => {
    el.classList.toggle('active', selectedDateIso === yesterday);
  });
  appRoot.querySelectorAll<HTMLElement>('[data-role="date-pick"]').forEach((el) => {
    el.classList.toggle('active', selectedDateIso !== today && selectedDateIso !== yesterday);
  });
  appRoot.querySelectorAll<HTMLElement>('[data-role="date-label"]').forEach((el) => {
    el.textContent = dateLabel;
  });
  appRoot.querySelectorAll<HTMLInputElement>('[data-role="date-input"]').forEach((el) => {
    el.value = selectedDateIso;
  });

  // Sync size sliders & readouts
  appRoot.querySelectorAll<HTMLInputElement>('[data-role="size-slider"]').forEach((el) => {
    el.value = String(activeSize);
  });
  appRoot.querySelectorAll<HTMLElement>('[data-role="size-readout"]').forEach((el) => {
    el.textContent = `${activeSize}${unit}`;
  });

  // Sync undo / delete / save / share button states
  appRoot.querySelectorAll<HTMLButtonElement>('[data-role="undo-btn"]').forEach((el) => {
    el.disabled = undoStack.length === 0;
  });
  appRoot.querySelectorAll<HTMLButtonElement>('[data-role="delete-btn"]').forEach((el) => {
    el.disabled = !sel;
  });
  appRoot.querySelectorAll<HTMLButtonElement>('[data-role="save-btn"]').forEach((el) => {
    el.disabled = placedStamps.length === 0 || isExporting;
    const span = el.querySelector('span');
    if (span) span.textContent = isExporting ? 'Saving…' : 'Save';
  });
  appRoot.querySelectorAll<HTMLButtonElement>('[data-role="share-btn"]').forEach((el) => {
    el.disabled = placedStamps.length === 0 || isExporting;
  });

  const hintEl = appRoot.querySelector<HTMLElement>('#stage-hint');
  if (hintEl) {
    hintEl.textContent =
      placedStamps.length === 0
        ? `Tap the page to place ${dateLabel}.`
        : 'Drag to move · Arrow keys to nudge · Resize in toolbar';
  }

  // Re-sync overlays per page without touching <canvas> or scroll position
  const frames = appRoot.querySelectorAll<HTMLElement>('.page-frame');
  frames.forEach((frame) => {
    const pageIndex = Number(frame.dataset.pageIndex ?? '0');
    const w = isImage ? (imageSession?.width ?? 1) : (pdfSession?.pages[pageIndex]?.widthPt ?? 1);
    const h = isImage ? (imageSession?.height ?? 1) : (pdfSession?.pages[pageIndex]?.heightPt ?? 1);
    const pageLabel = isImage ? 'image' : `page ${pageIndex + 1}`;

    frame.querySelectorAll('.stamp-overlay').forEach((node) => node.remove());
    attachStampOverlays(frame, pageIndex, w, h, pageLabel);
  });
}

async function placeStampAt(pageIndex: number, normX: number, normY: number): Promise<void> {
  if (!savedStamp || !currentDoc) return;
  const dateLabel = formatStampDate(selectedDateIso);
  const seed = randomSeed();
  const nx = clamp(normX, 0.04, 0.96);
  const ny = clamp(normY, 0.04, 0.96);

  await renderCache.getOrRender(
    `${savedStamp.updatedAt}`,
    savedStamp.svgText,
    dateLabel,
    { naturalInk: settings.naturalInk, seed },
  );

  pushUndoSnapshot();
  const id = `st-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  placedStamps.push({
    id,
    pageIndex,
    normCenterX: nx,
    normCenterY: ny,
    sizeValue: getDefaultSizeForCurrentDoc(),
    dateIso: selectedDateIso,
    dateLabel,
    seed,
    tiltDeg: nextTiltDeg(),
  });
  selectedStampId = id;
  hasUnsavedChanges = true;

  if (settings.rememberPosition) {
    lastPosition = { normCenterX: nx, normCenterY: ny };
    saveLastPosition(lastPosition);
  }

  announce(`Placed stamp dated ${dateLabel}`);
  syncWorkspaceInPlace();
}

function findMostVisiblePageIndex(): number {
  const frames = Array.from(appRoot.querySelectorAll<HTMLElement>('.page-frame'));
  if (frames.length === 0) return 0;
  const mid = window.innerHeight / 2;
  let bestIdx = 0;
  let bestDist = Infinity;
  for (const frame of frames) {
    const r = frame.getBoundingClientRect();
    const center = r.top + r.height / 2;
    const dist = Math.abs(center - mid);
    if (dist < bestDist) {
      bestDist = dist;
      bestIdx = Number(frame.dataset.pageIndex ?? '0');
    }
  }
  return bestIdx;
}

async function placeSamePlaceAsLastTime(): Promise<void> {
  menuOpen = false;
  if (!lastPosition) return;
  const pageIdx = currentDoc?.kind === 'pdf' ? findMostVisiblePageIndex() : 0;
  await placeStampAt(pageIdx, lastPosition.normCenterX, lastPosition.normCenterY);
}

async function stampEveryPageConfirmed(): Promise<void> {
  if (!savedStamp || !pdfSession) return;
  const dateLabel = formatStampDate(selectedDateIso);
  const sel = getSelectedStamp();
  const targetX = sel?.normCenterX ?? lastPosition?.normCenterX ?? 0.78;
  const targetY = sel?.normCenterY ?? lastPosition?.normCenterY ?? 0.84;
  const sizeVal = defaultPdfMm;

  const variantCount = settings.naturalInk ? Math.min(6, pdfSession.numPages) : 1;
  const variantSeeds: number[] = [];
  for (let v = 0; v < variantCount; v++) {
    const s = randomSeed();
    variantSeeds.push(s);
    await renderCache.getOrRender(
      `${savedStamp.updatedAt}`,
      savedStamp.svgText,
      dateLabel,
      { naturalInk: settings.naturalInk, seed: s },
    );
  }

  pushUndoSnapshot();
  for (let i = 0; i < pdfSession.numPages; i++) {
    const id = `st-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 6)}`;
    placedStamps.push({
      id,
      pageIndex: i,
      normCenterX: targetX,
      normCenterY: targetY,
      sizeValue: sizeVal,
      dateIso: selectedDateIso,
      dateLabel,
      seed: variantSeeds[i % variantSeeds.length],
      tiltDeg: nextTiltDeg(),
    });
    selectedStampId = id;
  }

  hasUnsavedChanges = true;
  if (settings.rememberPosition) {
    lastPosition = { normCenterX: targetX, normCenterY: targetY };
    saveLastPosition(lastPosition);
  }
  activeDialog = null;
  announce(`Stamped all ${pdfSession.numPages} pages with ${dateLabel}`);
  renderApp();
}

function undoLastChange(): void {
  const prev = undoStack.pop();
  if (!prev) return;
  placedStamps = prev;
  if (!placedStamps.some((s) => s.id === selectedStampId)) {
    selectedStampId = placedStamps.at(-1)?.id ?? null;
  }
  hasUnsavedChanges = placedStamps.length > 0;
  announce('Undid last stamp action');
  syncWorkspaceInPlace();
}

function deleteSelectedStamp(): void {
  if (!selectedStampId) return;
  pushUndoSnapshot();
  placedStamps = placedStamps.filter((s) => s.id !== selectedStampId);
  selectedStampId = placedStamps.at(-1)?.id ?? null;
  hasUnsavedChanges = placedStamps.length > 0;
  announce('Removed selected stamp');
  syncWorkspaceInPlace();
}

async function buildExportPayload(): Promise<{ blob: Blob; fileName: string; mimeType: string }> {
  if (!currentDoc || !savedStamp) {
    throw new Error('Open a document and place a stamp first.');
  }
  if (currentDoc.kind === 'pdf' && pdfSession) {
    const pdfEngine = await loadPdfEngine();
    const outBytes = await pdfEngine.exportStampedPdf(
      pdfSession,
      placedStamps,
      savedStamp,
      renderCache,
      settings.naturalInk,
    );
    const ab = new ArrayBuffer(outBytes.byteLength);
    new Uint8Array(ab).set(outBytes);
    return {
      blob: new Blob([ab], { type: 'application/pdf' }),
      fileName: buildStampedFileName(currentDoc.name, 'pdf'),
      mimeType: 'application/pdf',
    };
  }
  if (currentDoc.kind === 'image' && imageSession) {
    const blob = await exportStampedImage(
      imageSession,
      placedStamps,
      savedStamp,
      renderCache,
      settings.naturalInk,
    );
    return {
      blob,
      fileName: buildStampedFileName(currentDoc.name, currentDoc.extension),
      mimeType: currentDoc.mimeType,
    };
  }
  throw new Error('No document open.');
}

async function handleSaveOrShare(mode: 'save' | 'share'): Promise<void> {
  if (placedStamps.length === 0 || isExporting) return;
  isExporting = true;
  syncWorkspaceInPlace();
  try {
    const { blob, fileName, mimeType } = await buildExportPayload();
    if (mode === 'share') {
      await shareExportedFile(blob, fileName, mimeType);
      hasUnsavedChanges = false;
      bannerMessage = { kind: 'info', text: `Shared ${fileName}` };
    } else {
      triggerBlobDownload(blob, fileName);
      hasUnsavedChanges = false;
      bannerMessage = { kind: 'info', text: `Saved ${fileName}` };
    }
    renderApp();
  } catch (err) {
    if (mode === 'share' && err instanceof Error && err.name === 'AbortError') {
      // User cancelled share sheet
    } else if (err instanceof Error && err.message.includes('too large')) {
      bannerMessage = { kind: 'error', text: err.message };
      renderApp();
    } else {
      bannerMessage = {
        kind: 'error',
        text: friendlyErrorMessage(mode === 'share' ? 'share-failed' : 'save-failed'),
      };
      renderApp();
    }
  } finally {
    isExporting = false;
    syncWorkspaceInPlace();
  }
}

function positionStampElement(
  el: HTMLElement,
  stamp: PlacedStamp,
  pageWidthUnit: number,
  pageHeightUnit: number,
): void {
  if (!savedStamp) return;
  const aspect = stampAspectRatio(savedStamp);
  const box =
    currentDoc?.kind === 'image'
      ? computeImageOverlayBox(
          stamp.normCenterX,
          stamp.normCenterY,
          stamp.sizeValue,
          aspect,
          pageWidthUnit,
          pageHeightUnit,
        )
      : computePdfOverlayBox(
          stamp.normCenterX,
          stamp.normCenterY,
          stamp.sizeValue,
          aspect,
          pageWidthUnit,
          pageHeightUnit,
        );

  el.style.left = `${box.leftFrac * 100}%`;
  el.style.top = `${box.topFrac * 100}%`;
  el.style.width = `${box.widthFrac * 100}%`;
  el.style.height = `${box.heightFrac * 100}%`;
  el.style.transform = stamp.tiltDeg !== 0 ? `rotate(${stamp.tiltDeg}deg)` : '';
}

function attachStampOverlays(
  frame: HTMLElement,
  pageIndex: number,
  pageWidthUnit: number,
  pageHeightUnit: number,
  pageLabel: string,
): void {
  if (!savedStamp) return;
  const pageStamps = placedStamps.filter((s) => s.pageIndex === pageIndex);

  for (const stamp of pageStamps) {
    const isSelected = stamp.id === selectedStampId;
    const overlay = document.createElement('button');
    overlay.type = 'button';
    overlay.className = `stamp-overlay${isSelected ? ' selected' : ''}`;
    overlay.dataset.stampId = stamp.id;
    overlay.setAttribute(
      'aria-label',
      `Stamp dated ${stamp.dateLabel} on ${pageLabel}. Drag or use arrow keys to move.`,
    );
    positionStampElement(overlay, stamp, pageWidthUnit, pageHeightUnit);

    const img = document.createElement('img');
    img.alt = '';
    const cached = renderCache.getCached(
      `${savedStamp.updatedAt}`,
      stamp.dateLabel,
      settings.naturalInk,
      stamp.seed,
    );
    if (cached) {
      img.src = cached.objectUrl;
    } else {
      void renderCache
        .getOrRender(`${savedStamp.updatedAt}`, savedStamp.svgText, stamp.dateLabel, {
          naturalInk: settings.naturalInk,
          seed: stamp.seed,
        })
        .then((res) => {
          img.src = res.objectUrl;
        });
    }
    overlay.appendChild(img);

    const tag = document.createElement('span');
    tag.className = 'stamp-date-tag';
    tag.textContent = stamp.dateLabel;
    overlay.appendChild(tag);

    let dragState: {
      pointerId: number;
      startX: number;
      startY: number;
      origNormX: number;
      origNormY: number;
      moved: boolean;
    } | null = null;

    overlay.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      overlay.setPointerCapture(e.pointerId);
      overlay.classList.add('dragging');
      selectedStampId = stamp.id;

      // Update selection UI in-place without calling renderApp()
      appRoot.querySelectorAll('.stamp-overlay.selected').forEach((node) => {
        if (node !== overlay) node.classList.remove('selected');
      });
      overlay.classList.add('selected');
      appRoot.querySelectorAll<HTMLButtonElement>('[data-role="delete-btn"]').forEach((btn) => {
        btn.disabled = false;
      });
      const activeSize = Math.round(stamp.sizeValue);
      const unit = currentDoc?.kind === 'image' ? '%' : ' mm';
      appRoot.querySelectorAll<HTMLInputElement>('[data-role="size-slider"]').forEach((s) => {
        s.value = String(activeSize);
      });
      appRoot.querySelectorAll<HTMLElement>('[data-role="size-readout"]').forEach((r) => {
        r.textContent = `${activeSize}${unit}`;
      });

      dragState = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        origNormX: stamp.normCenterX,
        origNormY: stamp.normCenterY,
        moved: false,
      };
    });

    overlay.addEventListener('pointermove', (e) => {
      if (!dragState || e.pointerId !== dragState.pointerId) return;
      const rect = frame.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;

      const dx = e.clientX - dragState.startX;
      const dy = e.clientY - dragState.startY;
      if (!dragState.moved && Math.hypot(dx, dy) > 3) {
        dragState.moved = true;
        pushUndoSnapshot();
        appRoot.querySelectorAll<HTMLButtonElement>('[data-role="undo-btn"]').forEach((b) => {
          b.disabled = false;
        });
      }
      if (!dragState.moved) return;

      stamp.normCenterX = clamp(dragState.origNormX + dx / rect.width, 0.02, 0.98);
      stamp.normCenterY = clamp(dragState.origNormY + dy / rect.height, 0.02, 0.98);
      hasUnsavedChanges = true;
      positionStampElement(overlay, stamp, pageWidthUnit, pageHeightUnit);
    });

    const endDrag = (e: PointerEvent) => {
      if (!dragState || e.pointerId !== dragState.pointerId) return;
      if (overlay.hasPointerCapture(e.pointerId)) {
        overlay.releasePointerCapture(e.pointerId);
      }
      overlay.classList.remove('dragging');
      const didMove = dragState.moved;
      dragState = null;
      if (didMove) {
        if (settings.rememberPosition) {
          lastPosition = { normCenterX: stamp.normCenterX, normCenterY: stamp.normCenterY };
          saveLastPosition(lastPosition);
        }
        announce(`Moved stamp dated ${stamp.dateLabel}`);
      }
    };

    overlay.addEventListener('pointerup', endDrag);
    overlay.addEventListener('pointercancel', endDrag);

    overlay.addEventListener('keydown', (e) => {
      const step = e.shiftKey ? 0.03 : 0.01;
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
      hasUnsavedChanges = true;
      if (settings.rememberPosition) {
        lastPosition = { normCenterX: stamp.normCenterX, normCenterY: stamp.normCenterY };
        saveLastPosition(lastPosition);
      }
      positionStampElement(overlay, stamp, pageWidthUnit, pageHeightUnit);
      announce(`Moved stamp dated ${stamp.dateLabel}`);
    });

    frame.appendChild(overlay);
  }
}

function renderPdfStage(stageEl: HTMLElement): void {
  if (!pdfSession || !savedStamp) return;
  clearObserver();

  const viewportRoot = appRoot.querySelector<HTMLElement>('.stage-viewport');

  for (const pageMeta of pdfSession.pages) {
    const frame = document.createElement('div');
    frame.className = 'page-frame';
    frame.dataset.pageIndex = String(pageMeta.pageIndex);
    const aspect = pageMeta.widthPt / pageMeta.heightPt;
    frame.style.aspectRatio = `${pageMeta.widthPt} / ${pageMeta.heightPt}`;
    frame.style.setProperty('--page-aspect', String(aspect));

    const canvas = document.createElement('canvas');
    frame.appendChild(canvas);

    if (pdfSession.numPages > 1) {
      const badge = document.createElement('span');
      badge.className = 'page-badge';
      badge.textContent = `${pageMeta.pageNumber} / ${pdfSession.numPages}`;
      frame.appendChild(badge);
    }

    frame.addEventListener('click', (event) => {
      if ((event.target as HTMLElement).closest('.stamp-overlay')) return;
      const rect = frame.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const nx = (event.clientX - rect.left) / rect.width;
      const ny = (event.clientY - rect.top) / rect.height;
      void placeStampAt(pageMeta.pageIndex, nx, ny);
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
        const pageIndex = Number(frame.dataset.pageIndex ?? '-1');
        const pageMeta = pdfSession?.pages[pageIndex];
        const canvas = frame.querySelector('canvas');
        if (!pageMeta || !canvas) continue;

        if (entry.isIntersecting) {
          if (!renderedPages.has(pageIndex)) {
            renderedPages.add(pageIndex);
            const targetW = frame.clientWidth || 720;
            void loadPdfEngine().then((pdfEngine) =>
              pdfEngine.renderPdfPageToCanvas(pageMeta, canvas, targetW),
            );
          }
        } else {
          const viewportMid = window.innerHeight / 2;
          const rect = entry.boundingClientRect;
          if (Math.abs(rect.top + rect.height / 2 - viewportMid) > window.innerHeight * 1.8) {
            renderedPages.delete(pageIndex);
            canvas.width = 0;
            canvas.height = 0;
          }
        }
      }
    },
    { root: viewportRoot, rootMargin: '250px 0px' },
  );

  stageEl.querySelectorAll<HTMLElement>('.page-frame').forEach((el) => pageObserver?.observe(el));
}

function renderImageStage(stageEl: HTMLElement): void {
  if (!imageSession || !savedStamp) return;

  const frame = document.createElement('div');
  frame.className = 'page-frame';
  frame.dataset.pageIndex = '0';
  const aspect = imageSession.width / imageSession.height;
  frame.style.aspectRatio = `${imageSession.width} / ${imageSession.height}`;
  frame.style.setProperty('--page-aspect', String(aspect));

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
    void placeStampAt(0, nx, ny);
  });

  attachStampOverlays(frame, 0, imageSession.width, imageSession.height, 'image');
  stageEl.appendChild(frame);
}

function renderDateGroupHtml(): string {
  const today = todayLocalIso();
  const yesterday = yesterdayLocalIso();
  const dateLabel = formatStampDate(selectedDateIso);
  const isCustom = selectedDateIso !== today && selectedDateIso !== yesterday;
  return `
    <div class="seg-group" role="group" aria-label="Stamp date">
      <button data-role="date-today" type="button" class="seg-btn${selectedDateIso === today ? ' active' : ''}">Today</button>
      <button data-role="date-yest" type="button" class="seg-btn${selectedDateIso === yesterday ? ' active' : ''}">Yesterday</button>
      <label data-role="date-pick" class="seg-btn date-pick-label${isCustom ? ' active' : ''}">
        ${icons.calendar}
        <span data-role="date-label">${esc(dateLabel)}</span>
        <input data-role="date-input" class="date-input-native" type="date" value="${esc(selectedDateIso)}" aria-label="Pick stamp date" />
      </label>
    </div>
  `;
}

function renderDialogsHtml(): string {
  if (onboardingStep !== null) {
    const card = ONBOARDING_CARDS[onboardingStep];
    const isLast = onboardingStep === ONBOARDING_CARDS.length - 1;
    const dots = ONBOARDING_CARDS.map(
      (_, i) => `<span class="onboarding-dot${i <= onboardingStep! ? ' active' : ''}"></span>`,
    ).join('');
    return `
      <dialog id="active-dialog" class="app-dialog" closedby="any" aria-labelledby="dialog-title">
        <div class="dialog-head">
          <h1 id="dialog-title">${esc(card.title)}</h1>
          <button id="onboarding-skip" type="button" class="btn btn-chip">Skip</button>
        </div>
        <div class="dialog-body">
          <div class="onboarding-steps" aria-hidden="true">${dots}</div>
          <p>${esc(card.body)}</p>
          <div class="btn-row">
            ${onboardingStep > 0 ? '<button id="onboarding-back" type="button" class="btn">Back</button>' : ''}
            <button id="onboarding-next" type="button" class="btn btn-primary" autofocus>
              ${isLast ? 'Start stamping' : 'Next'}
            </button>
          </div>
        </div>
      </dialog>
    `;
  }

  if (activeDialog === 'settings') {
    return `
      <dialog id="active-dialog" class="app-dialog" closedby="any" aria-labelledby="dialog-title">
        <div class="dialog-head">
          <h1 id="dialog-title">Settings</h1>
          <button id="dialog-close-btn" type="button" class="btn btn-icon" aria-label="Close settings">${icons.close}</button>
        </div>
        <div class="dialog-body">
          <label class="switch-row">
            <span>Natural ink</span>
            <input id="opt-natural-ink" type="checkbox" ${settings.naturalInk ? 'checked' : ''} />
          </label>
          <label class="switch-row">
            <span>Slight tilt (±1.5°)</span>
            <input id="opt-slight-tilt" type="checkbox" ${settings.slightTilt ? 'checked' : ''} />
          </label>
          <label class="switch-row">
            <span>Remember stamp position</span>
            <input id="opt-remember-pos" type="checkbox" ${settings.rememberPosition ? 'checked' : ''} />
          </label>
          <hr class="setting-divider" />
          <label class="btn" for="settings-stamp-file">
            ${icons.fileOpen}
            <span>Replace stamp (.stamp.svg)</span>
          </label>
          <input id="settings-stamp-file" class="visually-hidden" type="file" accept=".svg,image/svg+xml" />
          <button id="opt-remove-stamp" type="button" class="btn btn-danger" ${savedStamp ? '' : 'disabled'}>
            ${icons.trash}
            <span>Remove stamp from this device</span>
          </button>
          <button id="opt-show-tutorial" type="button" class="btn">Show tutorial</button>
          <div class="version-row">
            <span>App version</span>
            <span>v${esc(APP_VERSION)}</span>
          </div>
        </div>
      </dialog>
    `;
  }

  if (activeDialog === 'confirm-every-page' && pdfSession) {
    const label = formatStampDate(selectedDateIso);
    return `
      <dialog id="active-dialog" class="app-dialog" closedby="closerequest" aria-labelledby="dialog-title">
        <div class="dialog-head">
          <h1 id="dialog-title">Stamp all ${pdfSession.numPages} pages?</h1>
        </div>
        <div class="dialog-body">
          <p>Places a <strong>${esc(label)}</strong> stamp in the same spot on every page of ${esc(currentDoc?.name || 'this PDF')}.</p>
          <div class="btn-row">
            <button id="confirm-cancel-btn" type="button" class="btn" autofocus>Cancel</button>
            <button id="confirm-every-page-go" type="button" class="btn btn-primary">${icons.check} Stamp all pages</button>
          </div>
        </div>
      </dialog>
    `;
  }

  if (activeDialog === 'confirm-discard') {
    return `
      <dialog id="active-dialog" class="app-dialog" closedby="closerequest" aria-labelledby="dialog-title">
        <div class="dialog-head">
          <h1 id="dialog-title">Unsaved stamps</h1>
        </div>
        <div class="dialog-body">
          <p>You have unsaved stamps on this document. Save before opening another file, or discard them.</p>
          <div class="btn-row">
            <button id="confirm-discard-go" type="button" class="btn btn-danger">Discard stamps</button>
            <button id="confirm-cancel-btn" type="button" class="btn btn-primary" autofocus>Keep editing</button>
          </div>
        </div>
      </dialog>
    `;
  }

  if (activeDialog === 'confirm-remove') {
    return `
      <dialog id="active-dialog" class="app-dialog" closedby="closerequest" aria-labelledby="dialog-title">
        <div class="dialog-head">
          <h1 id="dialog-title">Remove stamp from this device?</h1>
        </div>
        <div class="dialog-body">
          <p>You will need the passphrase or a stamp file again before you can stamp documents here.</p>
          <div class="btn-row">
            <button id="confirm-remove-go" type="button" class="btn btn-danger">Remove</button>
            <button id="confirm-cancel-btn" type="button" class="btn" autofocus>Cancel</button>
          </div>
        </div>
      </dialog>
    `;
  }

  return '';
}

function renderMainContent(): string {
  if (!savedStamp) {
    if (bundledEncryptedBytes) {
      return `
        <section class="hero-card">
          <h1>Unlock school stamp</h1>
          <p>Enter the school passphrase once to decrypt and save the stamp on this device.</p>
          ${unlockError ? `<div class="banner banner-error" style="border-radius:10px">${esc(unlockError)}</div>` : ''}
          <form id="unlock-form" class="field-group">
            <label for="passphrase-input">Passphrase</label>
            <input
              id="passphrase-input"
              class="text-input"
              type="password"
              autocomplete="off"
              minlength="${MIN_PASSPHRASE_LENGTH}"
              placeholder="Enter 16+ character passphrase"
              autofocus
              required
            />
            <button id="unlock-submit" type="submit" class="btn btn-primary" ${isUnlocking ? 'disabled' : ''}>
              ${icons.lock}
              <span>${isUnlocking ? 'Unlocking…' : 'Unlock stamp'}</span>
            </button>
          </form>
          <label class="btn" for="stamp-file-input-fallback">
            ${icons.fileOpen}
            <span>Import *.stamp.svg instead</span>
          </label>
          <input id="stamp-file-input-fallback" class="visually-hidden" type="file" accept=".svg,image/svg+xml" />
        </section>
      `;
    }

    return `
      <section class="hero-card">
        <h1>Import school stamp</h1>
        <p>Import your <code>*.stamp.svg</code> file once. It stays stored offline on this device.</p>
        <label class="btn btn-primary" for="stamp-file-input-fallback">
          ${icons.fileOpen}
          <span>Import *.stamp.svg</span>
        </label>
        <input id="stamp-file-input-fallback" class="visually-hidden" type="file" accept=".svg,image/svg+xml" />
      </section>
    `;
  }

  if (!currentDoc) {
    return `
      <section id="drop-zone" class="hero-card drop-card">
        <h1>Open document</h1>
        <p>Choose a PDF, JPG, or PNG file — or drop, paste, or take a photo. Nothing leaves this device.</p>
        <div class="btn-row">
          <label class="btn btn-primary" for="doc-file-input">
            ${icons.fileOpen}
            <span>Open document</span>
          </label>
          <label class="btn" for="camera-file-input">
            ${icons.camera}
            <span>Take photo</span>
          </label>
        </div>
        <p class="stage-hint">Supports Ctrl+O, Ctrl+V paste, and WhatsApp Share.</p>
      </section>
    `;
  }

  const dateLabel = formatStampDate(selectedDateIso);
  return `
    <p id="stage-hint" class="stage-hint">
      ${placedStamps.length === 0 ? `Tap the page to place ${esc(dateLabel)}.` : 'Drag to move · Arrow keys to nudge · Resize in toolbar'}
    </p>
    <div id="document-stage" class="document-stage"></div>
  `;
}

function renderApp(): void {
  const selectedStamp = getSelectedStamp();
  const isImage = currentDoc?.kind === 'image';
  const pdfBounds = pdfSizeBounds(savedStamp);
  const sliderMin = isImage ? MIN_IMAGE_PCT : pdfBounds.min;
  const sliderMax = isImage ? MAX_IMAGE_PCT : pdfBounds.max;
  const sliderUnit = isImage ? '%' : ' mm';
  const activeSize = Math.round(selectedStamp ? selectedStamp.sizeValue : getDefaultSizeForCurrentDoc());
  const showShare = currentDoc !== null && canShareFilesInBrowser(currentDoc.mimeType);
  const canSamePlace = currentDoc !== null && lastPosition !== null;
  const isMultiPdf = currentDoc?.kind === 'pdf' && (pdfSession?.numPages ?? 0) > 1;

  appRoot.innerHTML = `
    <div id="app-shell" class="app-shell">
      <div id="live-region" class="visually-hidden" aria-live="polite">${esc(liveAnnouncement)}</div>
      <header class="topbar">
        <div class="brand">
          <img src="./icon.svg" alt="" />
          <span>Jiddah Stamp</span>
          ${currentDoc ? `<span class="brand-meta" title="${esc(currentDoc.name)}">· ${esc(currentDoc.name)}</span>` : ''}
        </div>

        ${
          currentDoc
            ? `<div class="topbar-center">
                 ${renderDateGroupHtml()}
                 <div class="size-inline">
                   <span data-role="size-readout" class="size-inline-val">${activeSize}${sliderUnit}</span>
                   <input data-role="size-slider" type="range" min="${sliderMin}" max="${sliderMax}" step="1" value="${activeSize}" aria-label="Stamp size" />
                   <button data-role="real-size-btn" type="button" class="btn btn-chip" title="Reset to real size">Real</button>
                 </div>
                 <button data-role="undo-btn" type="button" class="btn btn-icon" aria-label="Undo" title="Undo (Ctrl+Z)" ${undoStack.length === 0 ? 'disabled' : ''}>${icons.undo}</button>
                 <button data-role="delete-btn" type="button" class="btn btn-icon btn-danger" aria-label="Delete selected stamp" title="Delete" ${!selectedStamp ? 'disabled' : ''}>${icons.trash}</button>
               </div>`
            : ''
        }

        <div class="topbar-right">
          ${
            currentDoc
              ? `
                ${
                  showShare
                    ? `<button data-role="share-btn" type="button" class="btn btn-icon" aria-label="Share" title="Share" ${placedStamps.length === 0 || isExporting ? 'disabled' : ''}>${icons.share}</button>`
                    : ''
                }
                <button data-role="save-btn" type="button" class="btn btn-primary" ${placedStamps.length === 0 || isExporting ? 'disabled' : ''}>
                  ${icons.save}
                  <span>${isExporting ? 'Saving…' : 'Save'}</span>
                </button>
                `
              : savedStamp
                ? `<label class="btn btn-primary" for="doc-file-input">
                     ${icons.fileOpen}
                     <span>Open document</span>
                   </label>`
                : ''
          }
          <div class="menu-wrap">
            <button id="more-menu-btn" type="button" class="btn btn-icon" aria-label="More options" aria-expanded="${menuOpen ? 'true' : 'false'}" aria-haspopup="menu">
              ${icons.more}
            </button>
            <div id="more-menu-panel" class="menu-panel" role="menu" ${menuOpen ? '' : 'hidden'}>
              ${
                currentDoc
                  ? `
                    <label class="menu-item" role="menuitem" for="doc-file-input">
                      ${icons.fileOpen}
                      <span>Open another document</span>
                    </label>
                    <label class="menu-item" role="menuitem" for="camera-file-input">
                      ${icons.camera}
                      <span>Take photo</span>
                    </label>
                    <button id="same-place-btn" type="button" class="menu-item" role="menuitem" ${canSamePlace ? '' : 'disabled'}>
                      ${icons.pin}
                      <span>Same place as last time</span>
                    </button>
                    ${
                      isMultiPdf
                        ? `<button id="every-page-btn" type="button" class="menu-item" role="menuitem">
                             ${icons.layers}
                             <span>Stamp every page</span>
                           </button>`
                        : ''
                    }
                    <hr class="menu-sep" />
                    `
                  : ''
              }
              <button id="settings-btn" type="button" class="menu-item" role="menuitem">
                ${icons.settings}
                <span>Settings</span>
              </button>
            </div>
          </div>
          <input id="doc-file-input" class="visually-hidden" type="file" accept=".pdf,.jpg,.jpeg,.png,.doc,.docx,application/pdf,image/jpeg,image/png" />
          <input id="camera-file-input" class="visually-hidden" type="file" accept="image/*" capture="environment" />
        </div>
      </header>

      ${
        pendingUpdateFn
          ? `<div class="banner banner-info" role="status">
               <span>${currentDoc && hasUnsavedChanges ? 'New version ready — save your stamps before refreshing.' : 'New version ready.'}</span>
               <button id="apply-update-btn" type="button" class="btn btn-chip">${icons.refresh} <span>New version, refresh</span></button>
             </div>`
          : ''
      }

      ${
        bannerMessage
          ? `<div class="banner banner-${bannerMessage.kind}" role="status">
               <span>${esc(bannerMessage.text)}</span>
               <button id="dismiss-banner-btn" type="button" class="btn btn-icon" aria-label="Dismiss message">${icons.close}</button>
             </div>`
          : ''
      }

      <main class="stage-viewport">${renderMainContent()}</main>

      ${
        currentDoc
          ? `<footer class="mobile-dock">
               <div class="mobile-dock-row">
                 ${renderDateGroupHtml()}
                 <button data-role="undo-btn" type="button" class="btn btn-icon" aria-label="Undo" ${undoStack.length === 0 ? 'disabled' : ''}>${icons.undo}</button>
                 <button data-role="delete-btn" type="button" class="btn btn-icon btn-danger" aria-label="Delete selected stamp" ${!selectedStamp ? 'disabled' : ''}>${icons.trash}</button>
               </div>
               <div class="mobile-dock-row">
                 <div class="slider-wrap">
                   <span data-role="size-readout" class="size-inline-val">${activeSize}${sliderUnit}</span>
                   <input data-role="size-slider" type="range" min="${sliderMin}" max="${sliderMax}" step="1" value="${activeSize}" aria-label="Stamp size" />
                   <button data-role="real-size-btn" type="button" class="btn btn-chip">Real</button>
                 </div>
               </div>
             </footer>`
          : ''
      }
      ${renderDialogsHtml()}
    </div>
  `;

  wireDomHandlers();

  const stageEl = appRoot.querySelector<HTMLElement>('#document-stage');
  if (stageEl && savedStamp && currentDoc) {
    if (currentDoc.kind === 'pdf' && pdfSession) renderPdfStage(stageEl);
    else if (currentDoc.kind === 'image' && imageSession) renderImageStage(stageEl);
  }
}

function wireDomHandlers(): void {
  appRoot.querySelector<HTMLInputElement>('#doc-file-input')?.addEventListener('change', (e) => {
    const file = (e.currentTarget as HTMLInputElement).files?.[0];
    if (file) handleDocumentFile(file);
  });

  appRoot.querySelector<HTMLInputElement>('#camera-file-input')?.addEventListener('change', (e) => {
    const file = (e.currentTarget as HTMLInputElement).files?.[0];
    if (file) handleDocumentFile(file);
  });

  appRoot.querySelector<HTMLInputElement>('#stamp-file-input-fallback')?.addEventListener('change', (e) => {
    const file = (e.currentTarget as HTMLInputElement).files?.[0];
    if (file) void handleStampFile(file);
  });

  appRoot.querySelector<HTMLInputElement>('#settings-stamp-file')?.addEventListener('change', (e) => {
    const file = (e.currentTarget as HTMLInputElement).files?.[0];
    if (file) void handleStampFile(file);
  });

  appRoot.querySelector<HTMLFormElement>('#unlock-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const val = appRoot.querySelector<HTMLInputElement>('#passphrase-input')?.value ?? '';
    void handlePassphraseSubmit(val);
  });

  const menuBtn = appRoot.querySelector<HTMLButtonElement>('#more-menu-btn');
  const menuPanel = appRoot.querySelector<HTMLElement>('#more-menu-panel');
  menuBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    menuOpen = !menuOpen;
    menuBtn.setAttribute('aria-expanded', menuOpen ? 'true' : 'false');
    if (menuPanel) menuPanel.hidden = !menuOpen;
  });

  appRoot.querySelector('#settings-btn')?.addEventListener('click', () => {
    menuOpen = false;
    activeDialog = 'settings';
    renderApp();
  });

  appRoot.querySelector('#dismiss-banner-btn')?.addEventListener('click', () => {
    bannerMessage = null;
    renderApp();
  });

  appRoot.querySelector('#apply-update-btn')?.addEventListener('click', () => {
    if (currentDoc && placedStamps.length > 0 && hasUnsavedChanges) {
      bannerMessage = { kind: 'warn', text: 'Save your stamps before refreshing to the new version.' };
      renderApp();
      return;
    }
    pendingUpdateFn?.();
  });

  appRoot.querySelector('#same-place-btn')?.addEventListener('click', () => {
    if (menuPanel) menuPanel.hidden = true;
    void placeSamePlaceAsLastTime();
  });

  appRoot.querySelector('#every-page-btn')?.addEventListener('click', () => {
    menuOpen = false;
    activeDialog = 'confirm-every-page';
    renderApp();
  });

  appRoot.querySelectorAll('[data-role="date-today"]').forEach((el) => {
    el.addEventListener('click', () => {
      selectedDateIso = todayLocalIso();
      syncWorkspaceInPlace();
    });
  });

  appRoot.querySelectorAll('[data-role="date-yest"]').forEach((el) => {
    el.addEventListener('click', () => {
      selectedDateIso = yesterdayLocalIso();
      syncWorkspaceInPlace();
    });
  });

  appRoot.querySelectorAll<HTMLInputElement>('[data-role="date-input"]').forEach((input) => {
    input.addEventListener('change', (e) => {
      const val = (e.currentTarget as HTMLInputElement).value;
      if (!val) return;
      selectedDateIso = val;
      syncWorkspaceInPlace();
    });
  });

  appRoot.querySelectorAll('[data-role="undo-btn"]').forEach((el) => {
    el.addEventListener('click', undoLastChange);
  });

  appRoot.querySelectorAll('[data-role="delete-btn"]').forEach((el) => {
    el.addEventListener('click', deleteSelectedStamp);
  });

  const isImage = currentDoc?.kind === 'image';
  const unit = isImage ? '%' : ' mm';
  let sliderUndoCaptured = false;

  appRoot.querySelectorAll<HTMLInputElement>('[data-role="size-slider"]').forEach((slider) => {
    slider.addEventListener('pointerdown', () => {
      sliderUndoCaptured = false;
    });

    slider.addEventListener('input', () => {
      const val = Number(slider.value);
      if (isImage) defaultImagePct = val;
      else defaultPdfMm = val;

      appRoot.querySelectorAll<HTMLInputElement>('[data-role="size-slider"]').forEach((s) => {
        if (s !== slider) s.value = String(val);
      });
      appRoot.querySelectorAll<HTMLElement>('[data-role="size-readout"]').forEach((r) => {
        r.textContent = `${val}${unit}`;
      });

      const sel = getSelectedStamp();
      if (sel && savedStamp) {
        if (!sliderUndoCaptured) {
          pushUndoSnapshot();
          sliderUndoCaptured = true;
          appRoot.querySelectorAll<HTMLButtonElement>('[data-role="undo-btn"]').forEach((b) => {
            b.disabled = false;
          });
        }
        sel.sizeValue = val;
        hasUnsavedChanges = true;
        const frame = appRoot.querySelector<HTMLElement>(`.page-frame[data-page-index="${sel.pageIndex}"]`);
        const overlay = frame?.querySelector<HTMLElement>('.stamp-overlay.selected');
        const dims = isImage
          ? imageSession && { w: imageSession.width, h: imageSession.height }
          : pdfSession?.pages[sel.pageIndex] && {
              w: pdfSession.pages[sel.pageIndex].widthPt,
              h: pdfSession.pages[sel.pageIndex].heightPt,
            };
        if (overlay && dims) positionStampElement(overlay, sel, dims.w, dims.h);
      }
    });
  });

  appRoot.querySelectorAll('[data-role="real-size-btn"]').forEach((el) => {
    el.addEventListener('click', () => {
      const resetVal = isImage ? DEFAULT_IMAGE_PCT : pdfSizeBounds(savedStamp).real;
      if (isImage) defaultImagePct = resetVal;
      else defaultPdfMm = resetVal;
      const sel = getSelectedStamp();
      if (sel) {
        pushUndoSnapshot();
        sel.sizeValue = resetVal;
        hasUnsavedChanges = true;
      }
      syncWorkspaceInPlace();
    });
  });

  appRoot.querySelectorAll('[data-role="save-btn"]').forEach((el) => {
    el.addEventListener('click', () => void handleSaveOrShare('save'));
  });
  appRoot.querySelectorAll('[data-role="share-btn"]').forEach((el) => {
    el.addEventListener('click', () => void handleSaveOrShare('share'));
  });

  const dialogEl = appRoot.querySelector<HTMLDialogElement>('#active-dialog');
  if (dialogEl && !dialogEl.open) {
    dialogEl.showModal();
    dialogEl.addEventListener('close', () => {
      dialogEl.returnValue = '';
      if (onboardingStep !== null) {
        markOnboardingDone();
        onboardingStep = null;
      }
      activeDialog = null;
      pendingActionAfterDiscard = null;
      renderApp();
    });

    if (!('closedBy' in HTMLDialogElement.prototype) && dialogEl.getAttribute('closedby') === 'any') {
      let pressedOutside = false;
      const outside = (e: PointerEvent) => {
        const r = dialogEl.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      dialogEl.addEventListener('pointerdown', (e) => {
        pressedOutside = outside(e);
      });
      dialogEl.addEventListener('pointerup', (e) => {
        if (pressedOutside && outside(e)) dialogEl.close();
      });
    }
  }

  appRoot.querySelector('#dialog-close-btn')?.addEventListener('click', () => dialogEl?.close());
  appRoot.querySelector('#confirm-cancel-btn')?.addEventListener('click', () => dialogEl?.close());

  appRoot.querySelector('#onboarding-skip')?.addEventListener('click', () => dialogEl?.close());
  appRoot.querySelector('#onboarding-back')?.addEventListener('click', () => {
    if (onboardingStep !== null && onboardingStep > 0) {
      onboardingStep -= 1;
      renderApp();
    }
  });
  appRoot.querySelector('#onboarding-next')?.addEventListener('click', () => {
    if (onboardingStep === null) return;
    if (onboardingStep >= ONBOARDING_CARDS.length - 1) {
      dialogEl?.close();
    } else {
      onboardingStep += 1;
      renderApp();
    }
  });

  appRoot.querySelector('#confirm-every-page-go')?.addEventListener('click', () => {
    void stampEveryPageConfirmed();
  });
  appRoot.querySelector('#confirm-discard-go')?.addEventListener('click', () => {
    const fn = pendingActionAfterDiscard;
    pendingActionAfterDiscard = null;
    hasUnsavedChanges = false;
    activeDialog = null;
    fn?.();
  });
  appRoot.querySelector('#confirm-remove-go')?.addEventListener('click', () => {
    void handleRemoveStampConfirmed();
  });

  appRoot.querySelector<HTMLInputElement>('#opt-natural-ink')?.addEventListener('change', (e) => {
    settings.naturalInk = (e.currentTarget as HTMLInputElement).checked;
    saveSettings(settings);
    syncWorkspaceInPlace();
  });
  appRoot.querySelector<HTMLInputElement>('#opt-slight-tilt')?.addEventListener('change', (e) => {
    settings.slightTilt = (e.currentTarget as HTMLInputElement).checked;
    saveSettings(settings);
  });
  appRoot.querySelector<HTMLInputElement>('#opt-remember-pos')?.addEventListener('change', (e) => {
    settings.rememberPosition = (e.currentTarget as HTMLInputElement).checked;
    saveSettings(settings);
  });
  appRoot.querySelector('#opt-remove-stamp')?.addEventListener('click', () => {
    activeDialog = 'confirm-remove';
    renderApp();
  });
  appRoot.querySelector('#opt-show-tutorial')?.addEventListener('click', () => {
    activeDialog = null;
    onboardingStep = 0;
    renderApp();
  });
}

// Close three-dot menu on outside click / Escape
window.addEventListener('click', (e) => {
  if (!menuOpen) return;
  const target = e.target as HTMLElement | null;
  if (target?.closest('.menu-wrap')) return;
  menuOpen = false;
  const menuBtn = appRoot.querySelector<HTMLButtonElement>('#more-menu-btn');
  const menuPanel = appRoot.querySelector<HTMLElement>('#more-menu-panel');
  menuBtn?.setAttribute('aria-expanded', 'false');
  if (menuPanel) menuPanel.hidden = true;
});

window.addEventListener('dragover', (e) => {
  e.preventDefault();
  appRoot.querySelector('#app-shell')?.classList.add('drag-active');
});

window.addEventListener('dragleave', (e) => {
  if (e.relatedTarget === null) {
    appRoot.querySelector('#app-shell')?.classList.remove('drag-active');
  }
});

window.addEventListener('drop', (e) => {
  e.preventDefault();
  appRoot.querySelector('#app-shell')?.classList.remove('drag-active');
  const file = e.dataTransfer?.files?.[0];
  if (file) handleDocumentFile(file);
});

window.addEventListener('paste', (e) => {
  const target = e.target as HTMLElement | null;
  if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
  const items = e.clipboardData?.items;
  if (!items) return;
  for (const item of items) {
    if (item.kind === 'file') {
      const file = item.getAsFile();
      if (file) {
        handleDocumentFile(file);
        return;
      }
    }
  }
});

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && menuOpen) {
    menuOpen = false;
    const menuBtn = appRoot.querySelector<HTMLButtonElement>('#more-menu-btn');
    const menuPanel = appRoot.querySelector<HTMLElement>('#more-menu-panel');
    menuBtn?.setAttribute('aria-expanded', 'false');
    if (menuPanel) menuPanel.hidden = true;
    return;
  }

  const target = e.target as HTMLElement | null;
  const inField = target !== null && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA');
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === 'o') {
    e.preventDefault();
    appRoot.querySelector<HTMLInputElement>('#doc-file-input')?.click();
    return;
  }
  if (mod && e.key.toLowerCase() === 's') {
    if (currentDoc && placedStamps.length > 0 && !isExporting) {
      e.preventDefault();
      void handleSaveOrShare('save');
    }
    return;
  }
  if (mod && e.key.toLowerCase() === 'z') {
    if (inField) return;
    if (undoStack.length > 0) {
      e.preventDefault();
      undoLastChange();
    }
    return;
  }
  if (inField || activeDialog !== null || onboardingStep !== null) return;
  const sel = getSelectedStamp();
  if (!sel) return;

  if ((e.key === 'Delete' || e.key === 'Backspace') && !target?.closest('.stamp-overlay')) {
    e.preventDefault();
    deleteSelectedStamp();
    return;
  }
  if (!target?.closest('.stamp-overlay') && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) {
    const step = e.shiftKey ? 0.03 : 0.01;
    let dx = 0;
    let dy = 0;
    if (e.key === 'ArrowLeft') dx = -step;
    else if (e.key === 'ArrowRight') dx = step;
    else if (e.key === 'ArrowUp') dy = -step;
    else if (e.key === 'ArrowDown') dy = step;
    e.preventDefault();
    pushUndoSnapshot();
    sel.normCenterX = clamp(sel.normCenterX + dx, 0.02, 0.98);
    sel.normCenterY = clamp(sel.normCenterY + dy, 0.02, 0.98);
    hasUnsavedChanges = true;
    if (settings.rememberPosition) {
      lastPosition = { normCenterX: sel.normCenterX, normCenterY: sel.normCenterY };
      saveLastPosition(lastPosition);
    }
    syncWorkspaceInPlace();
    announce(`Moved stamp dated ${sel.dateLabel}`);
  }
});

window.addEventListener('beforeunload', (e) => {
  if (currentDoc && placedStamps.length > 0 && hasUnsavedChanges) {
    e.preventDefault();
    e.returnValue = '';
  }
});

async function bootstrap(): Promise<void> {
  registerOfflinePwa({
    onOfflineReady() {
      offlineReady = true;
      if (!bannerMessage && savedStamp && !currentDoc) {
        bannerMessage = { kind: 'info', text: 'Ready to use offline.' };
        renderApp();
      }
    },
    onNeedRefresh(applyFn) {
      pendingUpdateFn = applyFn;
      renderApp();
    },
  });

  try {
    savedStamp = await getSavedStamp();
  } catch (err) {
    bannerMessage = { kind: 'error', text: classifyStorageError(err) };
  }

  if (savedStamp) {
    if (!savedStamp.widthMm || !savedStamp.heightMm) {
      const parsed = inspectStampSvg(savedStamp.svgText);
      savedStamp.widthMm = parsed.widthMm;
      savedStamp.heightMm = parsed.heightMm;
    }
    defaultPdfMm = Math.round(savedStamp.widthMm);
    if (!isOnboardingDone()) onboardingStep = 0;
  } else {
    bundledEncryptedBytes = await fetchBundledEncryptedStamp();
  }

  if (offlineReady && !bannerMessage && savedStamp) {
    bannerMessage = { kind: 'info', text: 'Ready to use offline.' };
  }

  registerFileLaunchConsumer((file) => {
    handleDocumentFile(file);
  });

  renderApp();

  if (window.location.search.includes('shared=1')) {
    const sharedFile = await consumeSharedDocument();
    if (sharedFile) {
      if (savedStamp) {
        void openDocumentNow(sharedFile);
      } else {
        bannerMessage = { kind: 'warn', text: 'Unlock the stamp first, then open your shared document.' };
        renderApp();
      }
    }
  }
}

void bootstrap();

import './style.css';
import { formatStampDate, todayLocalIso } from './lib/date';
import { getSavedStamp, removeStamp, saveStamp } from './lib/stamp-store';
import { inspectStampSvg, StampRenderCache } from './lib/stamp-svg';
import type { SavedStampRecord } from './types';

const appRoot = document.querySelector<HTMLDivElement>('#app')!;
const renderCache = new StampRenderCache();

let savedStamp: SavedStampRecord | null = null;
let selectedDateIso = todayLocalIso();
let bannerMessage: { kind: 'error' | 'warn' | 'info'; text: string } | null = null;

function setBanner(kind: 'error' | 'warn' | 'info', text: string): void {
  bannerMessage = { kind, text };
  renderApp();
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
    await renderStampPreview();
    renderApp();
  } catch (err) {
    setBanner('error', err instanceof Error ? err.message : 'Could not import stamp file.');
  }
}

async function handleRemoveStamp(): Promise<void> {
  await removeStamp();
  renderCache.clear();
  savedStamp = null;
  bannerMessage = null;
  renderApp();
}

let previewUrl = '';
async function renderStampPreview(): Promise<void> {
  if (!savedStamp) {
    previewUrl = '';
    return;
  }
  const dateLabel = formatStampDate(selectedDateIso);
  const rendered = await renderCache.getOrRender(
    `${savedStamp.updatedAt}`,
    savedStamp.svgText,
    dateLabel,
  );
  previewUrl = rendered.objectUrl;
}

function renderApp(): void {
  const dateLabel = formatStampDate(selectedDateIso);
  appRoot.innerHTML = `
    <div class="app-shell">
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
        </div>
      </header>
      ${bannerMessage ? `<div class="banner banner-${bannerMessage.kind}" role="status"><span>${bannerMessage.text}</span></div>` : ''}
      <main class="main-area">
        <section class="card">
          <h2>${savedStamp ? `Saved stamp: ${savedStamp.name}` : '1. Import your stamp file'}</h2>
          <p>${savedStamp ? `Saved on this device. Date preview: ${dateLabel}` : 'Choose a .stamp.svg file. It stays saved on your device.'}</p>
          ${previewUrl ? `<img src="${previewUrl}" alt="Stamp preview for ${dateLabel}" style="max-width: 240px; height: auto;" />` : ''}
          <div style="display:flex; gap:8px; flex-wrap:wrap;">
            <input id="stamp-date-input" type="date" value="${selectedDateIso}" class="btn btn-sm" aria-label="Stamp date" />
            ${savedStamp ? '<button id="remove-stamp-btn" type="button" class="btn btn-sm btn-danger">Remove stamp</button>' : ''}
          </div>
        </section>
      </main>
    </div>
  `;

  const stampInput = appRoot.querySelector<HTMLInputElement>('#stamp-file-input');
  stampInput?.addEventListener('change', () => {
    const file = stampInput.files?.[0];
    if (file) void handleStampFile(file);
  });

  const dateInput = appRoot.querySelector<HTMLInputElement>('#stamp-date-input');
  dateInput?.addEventListener('change', () => {
    if (!dateInput.value) return;
    selectedDateIso = dateInput.value;
    void renderStampPreview().then(renderApp);
  });

  const removeBtn = appRoot.querySelector<HTMLButtonElement>('#remove-stamp-btn');
  removeBtn?.addEventListener('click', () => {
    void handleRemoveStamp();
  });
}

async function init(): Promise<void> {
  savedStamp = await getSavedStamp();
  if (savedStamp) {
    await renderStampPreview();
  }
  renderApp();
}

void init();

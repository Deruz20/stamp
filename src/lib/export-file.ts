export function splitFileName(fileName: string): { baseName: string; extension: string } {
  const trimmed = fileName.trim() || 'document';
  const dotIdx = trimmed.lastIndexOf('.');
  if (dotIdx <= 0 || dotIdx === trimmed.length - 1) {
    return { baseName: trimmed, extension: '' };
  }
  return {
    baseName: trimmed.slice(0, dotIdx),
    extension: trimmed.slice(dotIdx + 1).toLowerCase(),
  };
}

export function buildStampedFileName(originalName: string, fallbackExt: string): string {
  const { baseName, extension } = splitFileName(originalName);
  const ext = extension || fallbackExt.replace(/^\./, '').toLowerCase();
  return `${baseName}-stamped.${ext}`;
}

export function isWordDocument(fileName: string, mimeType: string): boolean {
  const lowerName = fileName.toLowerCase();
  const lowerMime = mimeType.toLowerCase();
  return (
    lowerName.endsWith('.doc') ||
    lowerName.endsWith('.docx') ||
    lowerMime === 'application/msword' ||
    lowerMime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  );
}

export function canShareFilesInBrowser(sampleMime = 'application/pdf'): boolean {
  if (typeof navigator === 'undefined' || typeof navigator.canShare !== 'function' || typeof File === 'undefined') {
    return false;
  }
  try {
    const probe = new File([new Uint8Array([0])], `probe.${sampleMime === 'application/pdf' ? 'pdf' : 'png'}`, {
      type: sampleMime,
    });
    return navigator.canShare({ files: [probe] });
  } catch {
    return false;
  }
}

export function triggerBlobDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export async function shareExportedFile(blob: Blob, fileName: string, mimeType: string): Promise<void> {
  const file = new File([blob], fileName, { type: mimeType });
  if (typeof navigator.canShare !== 'function' || !navigator.canShare({ files: [file] })) {
    throw new Error('File sharing is not supported on this browser.');
  }
  await navigator.share({
    files: [file],
    title: fileName,
  });
}

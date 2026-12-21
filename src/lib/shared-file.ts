export const SHARED_CACHE_NAME = 'jiddah-shared-files';
export const SHARED_CACHE_KEY = '/__shared_document__';

export async function consumeSharedDocument(): Promise<File | null> {
  if (typeof caches === 'undefined') return null;
  try {
    const cache = await caches.open(SHARED_CACHE_NAME);
    const reqUrl = new URL(SHARED_CACHE_KEY, window.location.origin).href;
    const response = await cache.match(reqUrl);
    if (!response) return null;

    const rawName = response.headers.get('X-File-Name') || 'shared-document';
    const fileName = decodeURIComponent(rawName);
    const mimeType = response.headers.get('Content-Type') || 'application/octet-stream';
    const blob = await response.blob();
    await cache.delete(reqUrl);
    return new File([blob], fileName, { type: mimeType });
  } catch {
    return null;
  }
}

export function registerFileLaunchConsumer(onFile: (file: File) => void): void {
  const win = window as unknown as {
    launchQueue?: {
      setConsumer: (cb: (params: { files?: Array<{ getFile: () => Promise<File> }> }) => void) => void;
    };
  };
  if (!win.launchQueue || typeof win.launchQueue.setConsumer !== 'function') return;

  win.launchQueue.setConsumer(async (launchParams) => {
    const handle = launchParams.files?.[0];
    if (!handle) return;
    try {
      const file = await handle.getFile();
      onFile(file);
    } catch {
      // Ignore unreadable launch handles
    }
  });
}

import { cleanupOutdatedCaches, createHandlerBoundToURL, precacheAndRoute } from 'workbox-precaching';
import { NavigationRoute, registerRoute } from 'workbox-routing';

const SHARED_CACHE_NAME = 'jiddah-shared-files';
const SHARED_CACHE_KEY = '/__shared_document__';

interface PrecacheEntry {
  url: string;
  revision: string | null;
}

interface SwScopeLike {
  __WB_MANIFEST: PrecacheEntry[];
  location: Location;
  registration: { scope: string };
  clients: { claim: () => Promise<void> };
  skipWaiting: () => Promise<void>;
  addEventListener: (type: string, listener: (event: unknown) => void) => void;
}

const sw = self as unknown as SwScopeLike;

precacheAndRoute((self as unknown as SwScopeLike).__WB_MANIFEST);
cleanupOutdatedCaches();

// SPA navigation fallback cached from precache
registerRoute(new NavigationRoute(createHandlerBoundToURL('index.html')));

// Receive SKIP_WAITING message only when user clicks "New version, refresh"
sw.addEventListener('message', (rawEvent: unknown) => {
  const event = rawEvent as { data?: { type?: string } };
  if (event.data?.type === 'SKIP_WAITING') {
    void sw.skipWaiting();
  }
});

sw.addEventListener('activate', (rawEvent: unknown) => {
  const event = rawEvent as { waitUntil: (p: Promise<unknown>) => void };
  event.waitUntil(sw.clients.claim());
});

// Intercept Android Web Share Target POST uploads completely offline/in-browser
sw.addEventListener('fetch', (rawEvent: unknown) => {
  const event = rawEvent as {
    request: Request;
    respondWith: (r: Promise<Response>) => void;
  };
  const { request } = event;
  if (request.method !== 'POST') return;

  const url = new URL(request.url);
  if (!url.href.startsWith(sw.registration.scope)) return;

  event.respondWith(
    (async () => {
      try {
        const formData = await request.formData();
        const file = formData.get('document');
        if (file && typeof (file as File).arrayBuffer === 'function') {
          const docFile = file as File;
          const cache = await caches.open(SHARED_CACHE_NAME);
          const headers = new Headers({
            'Content-Type': docFile.type || 'application/octet-stream',
            'X-File-Name': encodeURIComponent(docFile.name || 'shared-document'),
          });
          await cache.put(
            new URL(SHARED_CACHE_KEY, sw.location.origin).href,
            new Response(docFile, { headers }),
          );
        }
      } catch {
        // Ignore malformed share payloads and redirect cleanly
      }
      return Response.redirect(new URL('./?shared=1', sw.registration.scope).href, 303);
    })(),
  );
});

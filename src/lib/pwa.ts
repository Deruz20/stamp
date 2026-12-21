import { registerSW } from 'virtual:pwa-register';

export interface PwaRegistrationCallbacks {
  onOfflineReady?: () => void;
  onNeedRefresh?: (applyUpdate: () => void) => void;
}

export function registerOfflinePwa(callbacks: PwaRegistrationCallbacks = {}): void {
  if (!('serviceWorker' in navigator)) return;
  const updateSW = registerSW({
    immediate: true,
    onOfflineReady() {
      callbacks.onOfflineReady?.();
    },
    onNeedRefresh() {
      callbacks.onNeedRefresh?.(() => {
        void updateSW(true);
      });
    },
  });
}

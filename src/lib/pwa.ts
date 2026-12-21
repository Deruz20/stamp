import { registerSW } from 'virtual:pwa-register';

export function registerOfflinePwa(onOfflineReady?: () => void): void {
  if (!('serviceWorker' in navigator)) return;
  registerSW({
    immediate: true,
    onOfflineReady() {
      onOfflineReady?.();
    },
  });
}

import './utils/esNextPolyfills';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App.tsx';
import './index.css';

declare global {
  interface Window {
    __PORTAL_SW_OFFLINE_READY__?: boolean;
    __PORTAL_SW_UPDATE__?: () => Promise<void>;
  }
}

if (import.meta.env.DEV) {
  if ('serviceWorker' in navigator) {
    void navigator.serviceWorker
      .getRegistrations()
      .then((regs) => Promise.all(regs.map((r) => r.unregister())))
      .catch(() => undefined);
  }
} else if ('serviceWorker' in navigator) {
  const updateSW = registerSW({
    immediate: true,
    onRegisteredSW(_swUrl, registration) {
      if (!registration) return;
      const checkUpdate = () => {
        if (navigator.onLine) {
          void registration.update().catch(() => undefined);
        }
      };
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') checkUpdate();
      });
      window.addEventListener('focus', checkUpdate);
    },
    onOfflineReady() {
      window.__PORTAL_SW_OFFLINE_READY__ = true;
      window.dispatchEvent(new CustomEvent('portal-sw-offline-ready'));
    },
    onNeedRefresh() {
      window.dispatchEvent(new CustomEvent('portal-sw-update-available'));
    },
    onNeedReload() {
      window.dispatchEvent(new CustomEvent('portal-sw-update-available'));
    },
  });

  window.__PORTAL_SW_UPDATE__ = async () => {
    try {
      if ('caches' in window) {
        const names = await caches.keys();
        await Promise.all(
          names
            .filter((n) => n === 'portal-ss9-app-assets' || n === 'portal-ss9-app-assets-v2' || n === 'portal-ss9-pages-cache')
            .map((n) => caches.delete(n))
        );
      }
    } catch {
      // ignore cache cleanup failures
    }
    await updateSW(true);
    window.location.reload();
  };
}

createRoot(document.getElementById('root')!).render(<App />);

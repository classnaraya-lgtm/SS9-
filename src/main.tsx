import './utils/esNextPolyfills';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App.tsx';
import './index.css';

declare global {
  interface Window {
    __PORTAL_SW_OFFLINE_READY__?: boolean;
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
  registerSW({
    immediate: true,
    onOfflineReady() {
      window.__PORTAL_SW_OFFLINE_READY__ = true;
      window.dispatchEvent(new CustomEvent('portal-sw-offline-ready'));
    },
    onNeedRefresh() {
      window.dispatchEvent(new CustomEvent('portal-sw-update-available'));
    },
    onNeedReload() {
      // Keep active user session intact; updated SW activates cleanly on next cold launch
    },
  });
}

createRoot(document.getElementById('root')!).render(<App />);

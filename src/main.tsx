import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import { initAndroidTouchClickFix } from './utils/androidTouchFix';

if (import.meta.env.DEV && typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
  navigator.serviceWorker.getRegistrations().then((regs) => {
    for (const reg of regs) {
      void reg.unregister();
    }
  }).catch(() => {});
  if (typeof caches !== 'undefined') {
    caches.keys().then((keys) => {
      for (const k of keys) {
        void caches.delete(k);
      }
    }).catch(() => {});
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('vite:preloadError', (event) => {
    event.preventDefault();
    try {
      const guardKey = 'aria48_preload_recover_v1';
      if (sessionStorage.getItem(guardKey)) return;
      sessionStorage.setItem(guardKey, '1');
      if ('serviceWorker' in navigator) {
        void navigator.serviceWorker.getRegistrations().then((regs) => {
          for (const reg of regs) void reg.unregister();
        }).catch(() => {});
      }
      if (typeof caches !== 'undefined') {
        void caches.keys().then((keys) => {
          for (const k of keys) void caches.delete(k);
        }).catch(() => {});
      }
      window.location.reload();
    } catch {
      // Ignore storage restrictions
    }
  });
}

initAndroidTouchClickFix();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

(window as any).__ARIA48_BOOT_OK__ = true;

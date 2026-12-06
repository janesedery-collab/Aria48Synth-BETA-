import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import { initAndroidTouchClickFix } from './utils/androidTouchFix';

initAndroidTouchClickFix();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

(window as any).__ARIA48_BOOT_OK__ = true;

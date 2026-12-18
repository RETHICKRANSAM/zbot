import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './index.css';

function addPreconnect(rawUrl: string | undefined) {
  if (!rawUrl || typeof document === 'undefined') return;
  try {
    const origin = new URL(rawUrl).origin;
    if (origin === window.location.origin) return;
    if (document.head.querySelector(`link[rel="preconnect"][href="${origin}"]`)) return;
    const link = document.createElement('link');
    link.rel = 'preconnect';
    link.href = origin;
    link.crossOrigin = 'anonymous';
    document.head.appendChild(link);
  } catch {
    // ignore malformed URL
  }
}

addPreconnect(import.meta.env.VITE_API_BASE_URL as string | undefined);
addPreconnect(import.meta.env.VITE_SUPABASE_URL as string | undefined);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import { LanguageProvider } from './i18n/LanguageContext';

// Tier 1: Google Maps Platform Demo Key Quota Defense (Maps JavaScript API)
const dispatchQuotaExceeded = () => {
  window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
};

(window as any).gm_authFailure = () => {
  dispatchQuotaExceeded();
};

const originalConsoleError = console.error.bind(console);
console.error = (...args: any[]) => {
  const joined = args
    .map((a) => (typeof a === 'string' ? a : a?.message || ''))
    .join(' ');
  if (/OverQuotaMapError|QuotaExceededError|OVER_QUERY_LIMIT|RESOURCE_EXHAUSTED/i.test(joined)) {
    dispatchQuotaExceeded();
  }
  originalConsoleError(...args);
};

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <LanguageProvider>
      <App />
    </LanguageProvider>
  </StrictMode>,
);

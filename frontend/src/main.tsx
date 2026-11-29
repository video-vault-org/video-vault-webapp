import { createRoot } from 'react-dom/client';
import App from './App';
import { applyTheme, getTheme } from './lib/theme';
import './styles.css';
import { registerWorker } from './lib/workerRegistration';

applyTheme(getTheme());
createRoot(document.getElementById('root')!).render(<App />);
if ('serviceWorker' in navigator && import.meta.env.PROD)
  registerWorker().catch((error: unknown) => {
    console.error('Service worker registration failed:', error);
    window.dispatchEvent(new Event('vault:worker-error'));
  });

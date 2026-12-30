import './lib/liquid-glass/glass.css';
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter/700.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { startInitialRouteLoad } from './routes';
import './styles.css';

// Inicia rota e abertura de sala em paralelo antes do primeiro render React.
void startInitialRouteLoad().catch(() => {});

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

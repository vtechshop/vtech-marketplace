import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
// Self-hosted variable fonts: bundled by Vite, no third-party font request.
import '@fontsource-variable/figtree';
import '@fontsource-variable/bricolage-grotesque';
import './styles/index.css';

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

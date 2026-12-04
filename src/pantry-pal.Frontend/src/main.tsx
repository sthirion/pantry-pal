import './zodConfig';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter } from 'react-router';
import { App } from './App';
import './i18n';
import { registerServiceWorker } from './registerServiceWorker';
import { initDeviceTheme } from './services/deviceTheme';
import './styles/global.css';

const queryClient = new QueryClient();

const root = document.getElementById('root');
if (!root) throw new Error('Root element #root not found');

initDeviceTheme();

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);

registerServiceWorker();

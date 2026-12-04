import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// `/api` is proxied to WireMock (stubs in ./wiremock) unless API_PROXY_TARGET points at the real API.
const apiTarget = process.env.API_PROXY_TARGET ?? 'http://localhost:8080';

export default defineConfig({
  plugins: [react()],
  build: {
    // Lists the files of this build; the service worker drops cached assets that are not on it (public/sw.js).
    manifest: 'asset-manifest.json',
  },
  server: {
    proxy: {
      '/api': { target: apiTarget, changeOrigin: true },
    },
  },
});

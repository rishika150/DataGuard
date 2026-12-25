import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: { '@dataguard/contracts': fileURLToPath(new URL('../../packages/contracts/src/browser.ts', import.meta.url)) },
  },
  // Bundling drops licence comments, so the notices of bundled packages are published next to the font's.
  build: { license: { fileName: 'licenses/packages.md' } },
  // For UI work only: set PUBLIC_ORIGIN=http://localhost:5173 on the API so its same-origin check matches.
  server: { port: 5173, strictPort: true, proxy: { '/api': 'http://localhost:8080', '/health': 'http://localhost:8080' } },
});

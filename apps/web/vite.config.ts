import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const backend = process.env.WEBOTS_SERVER_URL ?? 'http://127.0.0.1:18090';

export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      '/api': backend,
      '/auth': backend,
      '/healthz': backend,
      '/readyz': backend,
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
  },
});

import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * Hydra is a LOCAL tool. The dev server binds to 127.0.0.1 only — never 0.0.0.0.
 * `strictPort` makes an occupied port a hard failure rather than silently
 * moving to another one, which would break the proxy contract below.
 */
export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5273,
    strictPort: true,
    proxy: {
      '/api': { target: 'http://127.0.0.1:5274', changeOrigin: false },
      '/ws': { target: 'ws://127.0.0.1:5274', ws: true, changeOrigin: false },
    },
  },
  preview: {
    host: '127.0.0.1',
    port: 5273,
    strictPort: true,
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
  },
});

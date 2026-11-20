import preact from '@preact/preset-vite';
import { defineConfig } from 'vite';

// Run with web/ as the Vite root (`vite web`, `vite build web`), so the build
// lands in web/dist/, where the daemon serves it from.
export default defineConfig({
  plugins: [preact()],
  server: {
    proxy: {
      '/api': 'http://127.0.0.1:4777',
    },
  },
});

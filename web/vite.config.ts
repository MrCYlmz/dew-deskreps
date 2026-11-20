import preact from '@preact/preset-vite';
import { defineConfig } from 'vite';

const daemonOrigin = 'http://127.0.0.1:4777';

// Run with web/ as the Vite root (`vite web`, `vite build web`), so the build
// lands in web/dist/, where the daemon serves it from.
export default defineConfig({
  plugins: [preact()],
  server: {
    proxy: {
      // The daemon accepts only its own Host and, on writes, its own Origin,
      // and has no dev bypass, so the proxy presents both as the daemon's.
      '/api': {
        target: daemonOrigin,
        changeOrigin: true,
        configure: (proxy) => {
          proxy.on('proxyReq', (proxyReq) => {
            if (proxyReq.hasHeader('origin')) {
              proxyReq.setHeader('origin', daemonOrigin);
            }
          });
        },
      },
    },
  },
});

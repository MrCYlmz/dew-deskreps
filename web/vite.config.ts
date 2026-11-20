import preact from '@preact/preset-vite';
import { defineConfig } from 'vite';

const daemonOrigin = 'http://127.0.0.1:4777';

// Run with web/ as the Vite root (`vite web`, `vite build web`), so the build
// lands in web/dist/, where the daemon serves it from.
export default defineConfig({
  plugins: [preact()],
  server: {
    // Vite's default CORS allows every loopback origin and answers before the
    // proxy, which would let other local pages read /api through it (SR-2).
    cors: false,
    proxy: {
      // The daemon accepts only its own Host and, on writes, its own Origin,
      // and has no dev bypass, so the proxy presents both as the daemon's.
      // Only the dev server's own pages get the daemon's Origin; any other
      // Origin is passed on for the daemon to reject.
      '/api': {
        target: daemonOrigin,
        changeOrigin: true,
        configure: (proxy) => {
          proxy.on('proxyReq', (proxyReq, req) => {
            const devServerOrigin = `http://${req.headers.host ?? ''}`;
            if (req.headers.origin === devServerOrigin) {
              proxyReq.setHeader('origin', daemonOrigin);
            }
          });
        },
      },
    },
  },
});

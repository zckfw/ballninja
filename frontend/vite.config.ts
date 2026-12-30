import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const apiPort = process.env.BALLNINJA_API_PORT ?? '8788';

function controllerBootRoutePlugin(): Plugin {
  return {
    name: 'ballninja-controller-boot-route',
    transformIndexHtml(html, ctx) {
      const pathname = (ctx.originalUrl ?? '').split('?')[0]?.split('#')[0] ?? '';
      if (pathname === '/c' || pathname === '/c/' || pathname === '/control') {
        return html
          .replace('<html lang="en">', '<html lang="en" data-route="controller">')
          .replace(
            '<meta name="theme-color" content="#2a75cf" />',
            '<meta name="theme-color" content="#0a0b0e" />',
          );
      }
      return html;
    },
  };
}

export default defineConfig({
  root: 'frontend',
  plugins: [react(), controllerBootRoutePlugin()],
  server: {
    host: process.env.BALLNINJA_WEB_HOST ?? '127.0.0.1',
    port: Number(process.env.BALLNINJA_WEB_PORT ?? '8787'),
    strictPort: true,
    allowedHosts: ['.trycloudflare.com'],
    proxy: {
      '/api': {
        target: `http://127.0.0.1:${apiPort}`,
        changeOrigin: false,
        ws: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
  },
});

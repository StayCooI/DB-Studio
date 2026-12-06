import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { createRequire } from 'node:module';
import path, { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBundledDocsHandler } from './scripts/bundled-docs-server.mjs';

const require = createRequire(import.meta.url);
const rootDir = dirname(fileURLToPath(import.meta.url));

function bundledDocsPlugin(): Plugin {
  const handler = createBundledDocsHandler(path.join(rootDir, 'bundled-docs'));
  const attach = (middlewares: { use: (fn: (req: unknown, res: unknown, next: () => void) => void) => void }) => {
    middlewares.use((req, res, next) => {
      if (handler(req as never, res as never)) return;
      next();
    });
  };
  return {
    name: 'db-studio-bundled-docs',
    configureServer(server) {
      attach(server.middlewares);
    },
    configurePreviewServer(server) {
      attach(server.middlewares);
    },
  };
}

export default defineConfig({
  // The legacy AMD copy in public/monaco embeds its own, older DOMPurify.
  publicDir: false,
  plugins: [react(), bundledDocsPlugin()],
  resolve: {
    alias: {
      './dompurify/dompurify.js': join(dirname(require.resolve('dompurify')), 'purify.es.mjs'),
      '@': new URL('./src', import.meta.url).pathname,
      '@data': new URL('./data', import.meta.url).pathname,
      '@shared': new URL('./shared', import.meta.url).pathname,
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
  },
  preview: {
    host: '127.0.0.1',
    port: 4173,
  },
});

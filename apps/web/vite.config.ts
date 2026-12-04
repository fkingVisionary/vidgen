import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import { PRODUCT_NAME } from './src/product.ts';

/**
 * Writes the product's name (src/product.ts, its only home) into index.html and public/manifest.webmanifest, which
 * carry `%PRODUCT_NAME%` where it goes: in the dev server as they are served, in the build as they are written.
 */
function productName(): Plugin {
  const fill = (text: string) => text.replaceAll('%PRODUCT_NAME%', PRODUCT_NAME);
  let publicDir = '';
  let outDir = '';
  return {
    name: 'product-name',
    configResolved(config) {
      publicDir = config.publicDir;
      outDir = resolve(config.root, config.build.outDir);
    },
    transformIndexHtml: fill,
    configureServer(server) {
      server.middlewares.use('/manifest.webmanifest', (_req, res) => {
        res.setHeader('content-type', 'application/manifest+json');
        res.end(fill(readFileSync(join(publicDir, 'manifest.webmanifest'), 'utf8')));
      });
    },
    writeBundle() {
      const file = join(outDir, 'manifest.webmanifest');
      if (!existsSync(file)) return;
      writeFileSync(file, fill(readFileSync(file, 'utf8')));
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), productName()],
  server: {
    port: 5173,
    // In development the API runs separately on :3000 (`pnpm dev` starts both).
    proxy: { '/api': 'http://localhost:3000' },
  },
  build: { outDir: 'dist', emptyOutDir: true },
});

import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'astro/config';

const repoRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));

export default defineConfig({
  site: 'https://shop.weftale.cbnv.me',
  base: '/',
  output: 'static',
  trailingSlash: 'always',
  build: {
    format: 'directory',
    inlineStylesheets: 'never',
  },
  vite: {
    server: {
      fs: {
        allow: [repoRoot],
      },
    },
  },
});

#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCliBundle } from './build-cli.mjs';
import { generateDemoV1Tree } from './generate-demo-v1.mjs';

const REPO_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const SITE_DIR = join(REPO_ROOT, 'site');
const DEMO_DIR = join(SITE_DIR, '.demo-v1');
const DIST_DIR = join(SITE_DIR, 'dist');

async function main() {
  const res = await generateDemoV1Tree(DEMO_DIR);
  execFileSync('pnpm', ['exec', 'astro', 'build'], {
    cwd: SITE_DIR,
    stdio: 'inherit',
    env: {
      ...process.env,
      SHOP_DIST_V1_DIR: res.v1Dir,
      SHOP_DEMO_MODE: '1',
      SHOP_REPO_SLUG: process.env.SHOP_REPO_SLUG || 'CyberNova2333/weftale-extension-shop',
    },
  });

  const targetV1 = join(DIST_DIR, 'v1');
  if (existsSync(targetV1)) {
    rmSync(targetV1, { recursive: true, force: true });
  }
  cpSync(res.v1Dir, targetV1, { recursive: true });
  const cliOut = await buildCliBundle({ outDir: join(DIST_DIR, 'cli') });
  writeFileSync(join(DIST_DIR, '.nojekyll'), '', 'utf8');
  writeFileSync(join(DIST_DIR, 'CNAME'), 'shop.weftale.cbnv.me\n', 'utf8');
  process.stdout.write(`Built demo Astro site into ${DIST_DIR} (catalog #${res.nextLedger.catalogSequence}, revocation #${res.nextLedger.revocationSequence}, cli ${cliOut.bytes} bytes)\n`);
}

main().catch(err => {
  console.error(err);
  process.exitCode = 1;
});

#!/usr/bin/env node
/**
 * 复用 site/ 已锁定的 rolldown，将零第三方运行库依赖的 src/cli/weftale-shop.mjs
 * 打包为单文件独立可执行 ESM（dist/cli/weftale-shop.mjs 与 .sha256），随 Pages 分发实现免克隆使用。
 */
import { createHash } from 'node:crypto';
import { chmod, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));

async function loadRolldown() {
  const astroPkg = await realpath(resolve(REPO_ROOT, 'site/node_modules/astro/package.json'));
  const astroRequire = createRequire(astroPkg);
  const rolldownPkgPath = astroRequire.resolve('rolldown/package.json');
  const rolldownPkg = JSON.parse(await readFile(rolldownPkgPath, 'utf8'));
  const exportEntry = typeof rolldownPkg.exports?.['.'] === 'string'
    ? rolldownPkg.exports['.']
    : (rolldownPkg.exports?.['.']?.import?.default ?? rolldownPkg.exports?.['.']?.import);
  if (typeof exportEntry !== 'string') {
    throw new Error('无法定位 site/node_modules 中的 rolldown ESM 入口');
  }
  const entryPath = resolve(dirname(rolldownPkgPath), exportEntry);
  const mod = await import(entryPath);
  if (typeof mod.rolldown !== 'function') {
    throw new Error('已解析的 rolldown 模块未导出 rolldown()');
  }
  return mod.rolldown;
}

export async function buildCliBundle({
  outDir = resolve(REPO_ROOT, 'site/dist/cli'),
} = {}) {
  const targetDir = resolve(outDir);
  await mkdir(targetDir, { recursive: true });

  const rolldown = await loadRolldown();
  const bundle = await rolldown({
    input: resolve(REPO_ROOT, 'src/cli/weftale-shop.mjs'),
    platform: 'node',
    external: [/^node:/],
  });

  let generated;
  try {
    generated = await bundle.generate({
      format: 'esm',
      codeSplitting: false,
    });
  } finally {
    await bundle.close();
  }

  const chunk = generated.output.find(item => item.type === 'chunk');
  if (!chunk || typeof chunk.code !== 'string') {
    throw new Error('rolldown 未产出单文件 CLI chunk');
  }

  // 严格规范化文件头：仅保留唯一一个 #!/usr/bin/env node\n。
  let body = chunk.code;
  while (body.startsWith('#!')) {
    const nl = body.indexOf('\n');
    body = nl === -1 ? '' : body.slice(nl + 1);
  }
  body = body.replace(/^\s+/, '');
  const finalCode = `#!/usr/bin/env node\n${body}`;
  const outBytes = Buffer.from(finalCode, 'utf8');
  const hex = createHash('sha256').update(outBytes).digest('hex');

  const outPath = join(targetDir, 'weftale-shop.mjs');
  const sha256Path = join(targetDir, 'weftale-shop.mjs.sha256');
  await writeFile(outPath, outBytes);
  await chmod(outPath, 0o755);
  await writeFile(sha256Path, `${hex}  weftale-shop.mjs\n`, 'utf8');

  return {
    outPath,
    sha256Path,
    sha256: `sha256:${hex}`,
    hex,
    bytes: outBytes.byteLength,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const outArgIdx = process.argv.indexOf('--out-dir');
  const outDir = outArgIdx !== -1 && process.argv[outArgIdx + 1]
    ? process.argv[outArgIdx + 1]
    : undefined;
  buildCliBundle({ outDir })
    .then(res => {
      process.stdout.write(JSON.stringify({ ok: true, ...res }, null, 2) + '\n');
    })
    .catch(err => {
      console.error(err);
      process.exitCode = 1;
    });
}

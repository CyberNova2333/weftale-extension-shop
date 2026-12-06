#!/usr/bin/env node
/**
 * 商店上线起步示例扩展打包器（纯原创最小 Datapack，无任何外部作品或版权资源）。
 * 用法：node examples/starter-datapack/build-sample-zip.mjs [--out <path>] [--force]
 */
import { constants } from 'node:fs';
import { mkdir, open, rm } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalize } from '../../src/protocol/json.mjs';
import { fail } from '../../src/protocol/errors.mjs';
import { sha256Digest } from '../../src/cli/crypto.mjs';
import { inspectWeftaleZip } from '../../src/cli/pack-inspect.mjs';
import { writeZip } from '../../src/cli/zip.mjs';

const REPO_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));

export function createStarterDatapackBytes() {
  const scenarioBytes = Buffer.from(
    JSON.stringify(
      {
        schema: 1,
        chapters: [
          {
            id: 'opening',
            title: 'First Light in the Observatory',
            nodes: [
              { id: 'n1', speaker: 'Narrator', text: 'Signal verified. Welcome to the Weftale showcase story.' },
              { id: 'n2', speaker: 'Narrator', text: 'All content inside this starter archive is original and MIT-licensed.' },
            ],
          },
        ],
      },
      null,
      2,
    ),
    'utf8',
  );

  const packObj = {
    format: 1,
    id: 'starter.hello-chronicle',
    version: '1.0.0',
    name: 'Hello Chronicle 演示剧本包',
    publisher: 'Starter Showcase Guild',
    kind: 'datapack',
    ir: '1.0',
    targets: ['script:chapter@1'],
    caps: [],
    registers: [],
    files: {
      'data/opening.json': sha256Digest(scenarioBytes),
    },
  };

  const zipBytes = writeZip({
    'pack.json': Buffer.from(canonicalize(packObj), 'utf8'),
    'data/opening.json': scenarioBytes,
  });
  const summary = inspectWeftaleZip(zipBytes, { environments: ['browser', 'desktop'] });
  return { zipBytes, summary };
}

async function main() {
  const args = process.argv.slice(2);
  let outPath = null;
  let force = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--force') force = true;
    else if (args[i] === '--out') outPath = args[++i];
    else fail('CLI_USAGE', `未知参数：${args[i]}`);
  }
  if (!outPath) {
    fail('CLI_USAGE', '请通过 --out <path> 指定 ZIP 输出路径（推荐写到仓库外临时或发版目录）');
  }

  const resolved = resolve(REPO_ROOT, outPath);
  const { zipBytes, summary } = createStarterDatapackBytes();
  await mkdir(dirname(resolved), { recursive: true });
  if (force) await rm(resolved, { force: true });
  const fh = await open(resolved, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o644);
  try {
    await fh.writeFile(zipBytes);
  } finally {
    await fh.close();
  }

  process.stdout.write(
    JSON.stringify(
      {
        ok: true,
        outPath: resolved,
        packageId: summary.packageId,
        version: summary.packageVersion,
        zipSha256: summary.zipSha256,
        zipBytes: summary.zipBytes,
        archiveHash: summary.units[0].archiveHash,
      },
      null,
      2,
    ) + '\n',
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(err => {
    process.stderr.write(JSON.stringify({ ok: false, error: err?.message ?? String(err) }) + '\n');
    process.exitCode = 1;
  });
}

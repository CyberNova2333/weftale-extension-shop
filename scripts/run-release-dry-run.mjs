#!/usr/bin/env node
/**
 * 生产上线全流程干跑预演（完全隔离在临时目录，不写入工作区任何私钥、Git 对象或变更）：
 * 1. weftale-shop keygen 生成 3 把离线 SLH-DSA-SHA2-192s 根密钥、3 把分角色 ML-DSA-65 在线密钥与开发者密钥（加密 PEM）；
 * 2. weftale-shop root init 签发 2-of-3 Root v1；
 * 3. 构建合法原创数据包 ZIP -> inspect-zip -> propose -> pr-validate 审查；
 * 4. 严格隔离单环境密钥逐段调用 tools/pipeline/ci-stage.mjs (sign-release -> sign-revocation -> sign-catalog)；
 * 5. 纯生产模式构建 Astro 静态前端（禁 SHOP_DEMO_MODE，验证零演示横幅），执行 merge-site；
 * 6. 本地 HTTP 实网样式服务端启动并跑通 tools/pipeline/probe-live.mjs；
 * 7. 模拟紧急 fast-revoke（由 site-bundle 还原 Astro HTML 后重签 revocation seq+1）再次探活通过。
 */
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalize } from '../src/protocol/json.mjs';
import { sha256Digest } from '../src/cli/crypto.mjs';
import { writeZip } from '../src/cli/zip.mjs';
import { runPrCheck } from '../tools/pipeline/pr-validate.mjs';
import { probeLiveSite } from '../tools/pipeline/probe-live.mjs';
import { writeDistTree } from '../tools/pipeline/catalog-builder.mjs';
import { unpackSiteBundle } from '../tools/pipeline/ci-stage.mjs';

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const SITE_DIR = join(REPO_ROOT, 'site');
const PASS = 'dry-run-ephemeral-passphrase-2026';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
};

function runShop(args, extraEnv = {}) {
  const out = execFileSync(process.execPath, ['src/cli/weftale-shop.mjs', ...args], {
    cwd: REPO_ROOT,
    env: { ...process.env, WEFTALE_SHOP_KEY_PASSPHRASE: PASS, ...extraEnv },
    encoding: 'utf8',
  });
  return JSON.parse(out);
}

function runCiStage(args, extraEnv = {}) {
  const out = execFileSync(process.execPath, ['tools/pipeline/ci-stage.mjs', ...args], {
    cwd: REPO_ROOT,
    env: { ...process.env, WEFTALE_SHOP_KEY_PASSPHRASE: PASS, ...extraEnv },
    encoding: 'utf8',
  });
  return JSON.parse(out);
}

async function serveDir(distDir) {
  const server = createServer(async (req, res) => {
    const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    const rel = decodeURIComponent(reqUrl.pathname).replace(/^\/+/, '');
    const clean = normalize(join(distDir, rel));
    if (!clean.startsWith(distDir)) {
      res.writeHead(403);
      res.end();
      return;
    }
    let chosen = null;
    let bytes = null;
    for (const candidate of [clean, join(clean, 'index.html')]) {
      try {
        bytes = await readFile(candidate);
        chosen = candidate;
        break;
      } catch {}
    }
    if (!chosen || !bytes) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[extname(chosen)] ?? 'application/octet-stream',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-cache',
    });
    res.end(bytes);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const addr = server.address();
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () => new Promise(r => server.close(r)),
  };
}

async function run() {
  const tmp = await mkdtemp(join(tmpdir(), 'weftale-shop-dryrun-'));
  const keysDir = join(tmp, 'keys');
  const pubDir = join(tmp, 'pub');
  const repoTmp = join(tmp, 'repo');
  const workDir = join(tmp, 'work');
  const siteOutBase = join(SITE_DIR, '.demo-v1', `dryrun-${process.pid}-${Date.now()}`);
  const siteOutDir = join(siteOutBase, 'dist');
  await mkdir(keysDir, { recursive: true });
  await mkdir(pubDir, { recursive: true });
  await mkdir(join(repoTmp, 'trust/roots'), { recursive: true });
  await mkdir(join(repoTmp, 'policy/owners'), { recursive: true });
  await mkdir(join(repoTmp, 'submissions/starter'), { recursive: true });
  await mkdir(join(workDir, 'dist'), { recursive: true });
  await mkdir(join(workDir, 'zips'), { recursive: true });
  await mkdir(siteOutBase, { recursive: true });

  await cp(join(REPO_ROOT, 'policy/admission'), join(repoTmp, 'policy/admission'), { recursive: true });
  await cp(join(REPO_ROOT, 'policy/taxonomy'), join(repoTmp, 'policy/taxonomy'), { recursive: true });

  let liveServer;
  try {
    // 1. 生成 3 离线根 + 3 在线角色 + 1 开发者私钥（全量加密货币 PEM）
    const rootKeys = [];
    for (let i = 1; i <= 3; i++) {
      const k = runShop(['keygen', '--root', '--out', join(keysDir, `root-${i}.pem`)]);
      const pFile = join(pubDir, `root-${i}.pub.json`);
      await writeFile(pFile, JSON.stringify(k.publicKey), 'utf8');
      rootKeys.push({ pem: k.outPath, pubFile: pFile, desc: k.publicKey });
    }
    const online = {};
    for (const role of ['release', 'catalog', 'revocation']) {
      const k = runShop(['keygen', '--out', join(keysDir, `${role}.pem`)]);
      const pFile = join(pubDir, `${role}.pub.json`);
      await writeFile(pFile, JSON.stringify(k.publicKey), 'utf8');
      online[role] = {
        pem: k.outPath,
        pemText: await readFile(k.outPath, 'utf8'),
        pubFile: pFile,
        desc: k.publicKey,
      };
    }
    const devKey = runShop(['keygen', '--out', join(keysDir, 'dev-starter.pem')]);

    // 2. 2-of-3 SLH-DSA 初始化 Root v1
    const rootPath = join(repoTmp, 'trust/roots/1.json');
    runShop([
      'root', 'init',
      '--root-pubs', `${rootKeys[0].pubFile},${rootKeys[1].pubFile},${rootKeys[2].pubFile}`,
      '--root-keys', `${rootKeys[0].pem},${rootKeys[1].pem}`,
      '--release-pub', online.release.pubFile,
      '--catalog-pub', online.catalog.pubFile,
      '--revocation-pub', online.revocation.pubFile,
      '--threshold', '2',
      '--days', '365',
      '--out', rootPath,
    ]);
    const rootDoc = JSON.parse(await readFile(rootPath, 'utf8'));

    // 3. 构造原创合规 datapack -> inspect-zip -> propose -> PR 检查
    const chapterBytes = Buffer.from('{"nodes":[{"id":"entry","text":"Hello Shop"}]}', 'utf8');
    const packObj = {
      format: 1,
      id: 'starter.first-story',
      version: '1.0.0',
      name: 'First Official Chronicle',
      publisher: 'Starter Guild',
      kind: 'datapack',
      ir: '1.0',
      targets: ['script:chapter@1'],
      caps: [],
      registers: [],
      files: { 'data/intro.json': sha256Digest(chapterBytes) },
    };
    const zipBytes = writeZip({
      'pack.json': Buffer.from(canonicalize(packObj), 'utf8'),
      'data/intro.json': chapterBytes,
    });
    const zipPath = join(tmp, 'starter.zip');
    await writeFile(zipPath, zipBytes);

    const inspected = runShop(['inspect-zip', zipPath, '--environments', 'browser,desktop']);
    if (!inspected.ok) throw new Error('inspect-zip failed');

    const submissionPath = 'submissions/starter/starter.first-story-1.0.0.json';
    const prebuiltUrl = 'https://github.com/CyberNova2333/starter-story/releases/download/v1.0.0/starter.zip';
    const commitSha = 'a1'.repeat(20);
    runShop([
      'propose', zipPath,
      '--key', devKey.outPath,
      '--publisher-name', 'Starter Guild',
      '--category', 'story',
      '--license', 'CC-BY-4.0',
      '--host-range', '>=0.1.0 <1.0.0',
      '--environments', 'browser,desktop',
      '--repo', 'https://github.com/CyberNova2333/starter-story',
      '--commit', commitSha,
      '--prebuilt-url', prebuiltUrl,
      '--summary', 'Dry-run verified starter scenario datapack.',
      '--tags', 'starter,story',
      '--out', join(repoTmp, submissionPath),
    ]);

    const ownerRecord = {
      schema: 1,
      namespace: 'starter',
      owners: [{ githubId: 424242, githubLogin: 'starter-bot', keys: [devKey.publicKey] }],
    };
    await writeFile(join(repoTmp, 'policy/owners/starter.json'), JSON.stringify(ownerRecord, null, 2), 'utf8');

    const subBytes = new Uint8Array(await readFile(join(repoTmp, submissionPath)));
    const prCheck = await runPrCheck({
      filePath: submissionPath,
      submissionBytes: subBytes,
      ownerRecord,
      actorId: 424242,
      policy: JSON.parse(await readFile(join(repoTmp, 'policy/admission/limits.json'), 'utf8')),
      taxonomy: JSON.parse(await readFile(join(repoTmp, 'policy/taxonomy/categories.json'), 'utf8')),
      dnsLookupImpl: async () => [{ address: '151.101.1.1', family: 4 }],
      fetchImpl: async () => new Response(zipBytes, { status: 200 }),
    });
    if (prCheck.action !== 'publish') throw new Error('prCheck failed');

    // 4. 分阶段隔离角色加签（模仿 stage-submissions -> sign-release -> sign-revocation -> sign-catalog）
    const staged = [{ filePath: submissionPath, action: 'publish', submission: prCheck.submission }];
    await writeFile(join(workDir, 'staged.json'), JSON.stringify(staged), 'utf8');
    await writeFile(
      join(workDir, 'zips', `${prCheck.submission.proposal.signed.artifact.sha256.slice(7)}.zip`),
      zipBytes,
    );
    await writeFile(join(workDir, 'previous-ledger.json'), 'null', 'utf8');
    await writeFile(join(workDir, 'live-watermark.json'), 'null', 'utf8');

    const relStage = runCiStage(
      ['sign-release', '--work-dir', workDir, '--repo-root', repoTmp],
      { WEFTALE_SHOP_RELEASE_KEY_PEM: online.release.pemText },
    );
    if (!relStage.ok || relStage.signedCount !== 1) throw new Error('sign-release failed');

    const revStage = runCiStage(
      ['sign-revocation', '--work-dir', workDir, '--repo-root', repoTmp],
      { WEFTALE_SHOP_REVOCATION_KEY_PEM: online.revocation.pemText },
    );
    if (!revStage.ok || revStage.revocationSequence !== 1) throw new Error('sign-revocation failed');

    const catStage = runCiStage(
      ['sign-catalog', '--work-dir', workDir, '--repo-root', repoTmp, '--commit', commitSha],
      { WEFTALE_SHOP_CATALOG_KEY_PEM: online.catalog.pemText },
    );
    if (!catStage.ok || catStage.catalogSequence !== 1) throw new Error('sign-catalog failed');

    // 5. 纯生产模式 Astro 构建（不设 SHOP_DEMO_MODE！）与 merge-site
    execFileSync('pnpm', ['exec', 'astro', 'build', '--outDir', siteOutDir], {
      cwd: SITE_DIR,
      stdio: 'pipe',
      env: {
        ...process.env,
        SHOP_DIST_V1_DIR: join(workDir, 'dist/v1'),
        SHOP_REPO_SLUG: 'CyberNova2333/weftale-extension-shop',
      },
    });
    const prodHtml = await readFile(join(siteOutDir, 'zh/index.html'), 'utf8');
    if (prodHtml.includes('demo-strip')) {
      throw new Error('Production Astro build unexpectedly rendered demo-strip banner');
    }

    const mergeRes = runCiStage(['merge-site', '--work-dir', workDir, '--site-dist', siteOutDir]);
    if (!mergeRes.ok || !mergeRes.siteBundle?.assetName) throw new Error('merge-site failed');

    // 6. 启本地公网等价物，执行 probeLiveSite（简单 CORS GET + ACAO:* + 双签验证）
    liveServer = await serveDir(join(workDir, 'dist'));
    const probe1 = await probeLiveSite({
      baseUrl: liveServer.baseUrl,
      trustedRoot: rootDoc,
      samplePackageId: 'starter.first-story',
      minRevocationTtlSeconds: 18000,
    });
    if (!probe1.ok || probe1.listedCount !== 1 || probe1.head.sequence !== 1) {
      throw new Error(`Initial live probe failed: ${JSON.stringify(probe1)}`);
    }
    await liveServer.close();
    liveServer = null;

    // 7. 模拟 emergency revoke-fast：新建干净工作区，从 site-bundle 还原前端与只读 /v1/，再快速吊销
    const fastWork = join(tmp, 'fast-work');
    await mkdir(join(fastWork, 'dist'), { recursive: true });
    const nextLedger = JSON.parse(await readFile(join(workDir, 'next-ledger.json'), 'utf8'));
    const bundleBytes = new Uint8Array(await readFile(join(workDir, mergeRes.siteBundle.assetName)));
    const restoredMap = unpackSiteBundle(bundleBytes, mergeRes.siteBundle);
    const { readDistTree } = await import('../tools/pipeline/catalog-builder.mjs');
    const currentDist = await readDistTree(join(workDir, 'dist'));
    const fastDistMap = new Map(restoredMap);
    for (const [k, v] of currentDist.entries()) {
      if (k.startsWith('v1/')) fastDistMap.set(k, v);
    }
    await writeDistTree(join(fastWork, 'dist'), fastDistMap);
    await writeFile(join(fastWork, 'previous-ledger.json'), JSON.stringify(nextLedger), 'utf8');
    await writeFile(join(fastWork, 'live-watermark.json'), JSON.stringify({
      catalogSequence: nextLedger.catalogSequence,
      revocationSequence: nextLedger.revocationSequence,
      headSha256: nextLedger.headSha256,
      revocationSha256: nextLedger.revocationSha256,
    }), 'utf8');
    const emergencyRules = [{
      ruleId: 'rev-dryrun-001',
      selector: { kind: 'id', id: 'starter.first-story' },
      reason: 'vulnerability',
      notice: 'Dry-run emergency revocation test.',
      issuedAt: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    }];
    await writeFile(join(fastWork, 'rules.json'), JSON.stringify(emergencyRules), 'utf8');

    const fastRes = runCiStage(
      ['sign-revocation', '--work-dir', fastWork, '--repo-root', repoTmp, '--revocations-file', join(fastWork, 'rules.json')],
      { WEFTALE_SHOP_REVOCATION_KEY_PEM: online.revocation.pemText },
    );
    if (!fastRes.ok || fastRes.revocationSequence !== 2) throw new Error('fast-revoke failed');

    // 验证 Astro HTML 仍在 dist 内未被抹除
    const preservedHtml = await readFile(join(fastWork, 'dist/zh/index.html'), 'utf8');
    if (!preservedHtml.includes('Weftale')) throw new Error('fast-revoke did not preserve Astro HTML');
    const preservedCname = await readFile(join(fastWork, 'dist/CNAME'), 'utf8');
    if (preservedCname !== 'shop.weftale.cbnv.me\n') throw new Error('CNAME missing after fast-revoke');

    liveServer = await serveDir(join(fastWork, 'dist'));
    const probe2 = await probeLiveSite({
      baseUrl: liveServer.baseUrl,
      trustedRoot: rootDoc,
      samplePackageId: 'starter.first-story',
      minRevocationTtlSeconds: 18000,
    });
    if (!probe2.ok || probe2.revocations.sequence !== 2) {
      throw new Error(`Post-revoke probe failed: ${JSON.stringify(probe2)}`);
    }

    process.stdout.write(JSON.stringify({
      ok: true,
      dryRunAt: new Date().toISOString(),
      rootVersion: 1,
      initialProbe: { headSeq: probe1.head.sequence, revSeq: probe1.revocations.sequence, listedCount: probe1.listedCount },
      postFastRevokeProbe: { headSeq: probe2.head.sequence, revSeq: probe2.revocations.sequence, preservedAstroHtml: true },
    }, null, 2) + '\n');
  } finally {
    if (liveServer) await liveServer.close().catch(() => {});
    await rm(siteOutBase, { recursive: true, force: true });
    await rm(tmp, { recursive: true, force: true });
  }
}

run().catch(err => {
  console.error(err);
  process.exitCode = 1;
});

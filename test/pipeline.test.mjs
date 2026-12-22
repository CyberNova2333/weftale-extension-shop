import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalize } from '../src/protocol/json.mjs';
import { acceptCatalogHead, acceptRevocationList, verifyManifest } from '../src/protocol/verify.mjs';
import {
  nodeVerifyFallback, publicKeyDescriptor, sha256Digest, signPackManifest, signRegistryBody,
} from '../src/cli/crypto.mjs';
import { writeZip } from '../src/cli/zip.mjs';
import {
  checkReleaseAssetQuota, compareLedgerReleaseTags, ledgerReleaseTag, parsePluginReleaseTag,
  pluginAssetName, pluginReleaseDownloadUrl, pluginReleaseTag,
} from '../tools/pipeline/release-naming.mjs';
import {
  acquireArtifact, isPrivateOrReservedIp, loadAdmissionPolicy, runPrCheck, validateSubmissionFile,
} from '../tools/pipeline/pr-validate.mjs';
import { validateDocument } from '../src/protocol/validate.mjs';
import {
  buildCatalogRelease, buildFastRevocation, readDistTree, verifyPreservationGate, writeDistTree,
} from '../tools/pipeline/catalog-builder.mjs';
import {
  listAllReleases, loadRepoRevocationRules, selectLatestLedgerManifestAsset, selectLedgerUploadAssets,
} from '../tools/pipeline/ci-stage.mjs';
import {
  ensurePluginReleaseAndUploadAsset, uploadLedgerAssets,
} from '../tools/pipeline/github-release.mjs';
import { probeLiveSite } from '../tools/pipeline/probe-live.mjs';

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

function makeRootAndKeys(nowMs) {
  const roots = Array.from({ length: 3 }, () => generateKeyPairSync('slh-dsa-sha2-192s'));
  const online = {
    release: generateKeyPairSync('ml-dsa-65'),
    catalog: generateKeyPairSync('ml-dsa-65'),
    revocation: generateKeyPairSync('ml-dsa-65'),
  };
  const rootDescs = roots.map(k => publicKeyDescriptor(k.publicKey));
  const relDesc = publicKeyDescriptor(online.release.publicKey);
  const catDesc = publicKeyDescriptor(online.catalog.publicKey);
  const revDesc = publicKeyDescriptor(online.revocation.publicKey);
  const issued = new Date(nowMs - 3600_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const expires = new Date(nowMs + 30 * 86400_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const body = {
    schema: 1, registry: 'weftale.official', type: 'root', version: 1,
    issuedAt: issued, expiresAt: expires,
    keys: [...rootDescs, relDesc, catDesc, revDesc],
    roles: {
      root: { threshold: 2, keyIds: rootDescs.map(d => d.keyId) },
      release: { threshold: 1, keyIds: [relDesc.keyId] },
      catalog: { threshold: 1, keyIds: [catDesc.keyId] },
      revocation: { threshold: 1, keyIds: [revDesc.keyId] },
    },
    retiredReleaseKeys: [], minCatalogSequence: 1, minRevocationSequence: 1,
  };
  const rootDocument = {
    signed: body,
    signatures: roots.slice(0, 2).map(k => signRegistryBody(body, 'root', k.privateKey)),
  };
  return {
    rootDocument,
    keys: {
      release: online.release.privateKey,
      catalog: online.catalog.privateKey,
      revocation: online.revocation.privateKey,
    },
  };
}

function makeSignedPluginSubmission({ id, version, category, publisherKeyPair, actorId = 1001, sourceUrl }) {
  const pubDesc = publicKeyDescriptor(publisherKeyPair.publicKey);
  const code = Buffer.from(`export const ver = "${version}";`, 'utf8');
  const packObj = {
    format: 1, id, version, name: `扩展 ${id}`, publisher: '测试工坊',
    kind: 'plugin', entry: 'code/index.mjs', persistence: 'none',
    targets: ['stage@1'], caps: [], budget: { archiveBytes: 1024 * 1024 },
    registers: [{ slot: 'stage:fx@1', name: `${id}.fx` }],
    writes: { hooks: [], intercepts: [], isolateProvides: [], invokes: [] },
    files: { 'code/index.mjs': sha256Digest(code) },
  };
  const sigObj = signPackManifest(packObj, publisherKeyPair.privateKey);
  const zipBytes = writeZip({
    'pack.json': Buffer.from(canonicalize(packObj)),
    'signature.json': Buffer.from(canonicalize(sigObj)),
    'code/index.mjs': code,
  });
  const zipSha = sha256Digest(zipBytes);
  const { sha256Digest: _ignored, ..._ } = { sha256Digest };
  void _; void _ignored;

  // 计算同口径 archiveHash
  const archiveTable = {
    'code/index.mjs': sha256Digest(code),
    'pack.json': sha256Digest(Buffer.from(canonicalize(packObj))),
    'signature.json': sha256Digest(Buffer.from(canonicalize(sigObj))),
  };
  const archiveHash = sha256Digest(Buffer.from(canonicalize(archiveTable), 'utf8'));

  const manifestBody = {
    schema: 1, registry: 'weftale.official', type: 'manifest',
    id, version, kind: 'plugin', name: `扩展 ${id}`, summary: '管线集成测试插件',
    category, tags: ['test'], license: 'AGPL-3.0-only',
    publisher: { name: '测试工坊', key: pubDesc },
    hostRange: '>=0.1.0 <1.0.0', environments: ['browser', 'desktop'],
    units: [{
      dir: '.', id, version, kind: 'plugin', execution: 'trusted-realm', entry: 'code/index.mjs',
      targets: ['stage@1'], archiveHash,
      permissions: {
        caps: [], registers: [{ slot: 'stage:fx@1', name: `${id}.fx` }],
        writes: { hooks: [], intercepts: [], isolateProvides: [], invokes: [] },
        flagNamespaces: [], persistence: 'none',
      },
    }],
    dependencies: [],
    artifact: { url: `/v1/blobs/sha256/${zipSha.slice(7)}.zip`, mediaType: 'application/zip', bytes: zipBytes.length, sha256: zipSha },
    source: { mode: 'prebuilt', repository: 'https://github.com/example/plugin', commit: 'b'.repeat(40), url: sourceUrl },
  };
  const submission = {
    action: 'publish',
    proposal: { signed: manifestBody, signatures: [signRegistryBody(manifestBody, 'publisher', publisherKeyPair.privateKey)] },
  };
  const ownerRecord = {
    schema: 1,
    namespace: id.split('.')[0],
    owners: [{ githubId: actorId, githubLogin: 'tester', keys: [pubDesc] }],
    transfers: [],
  };
  return { submission, zipBytes, ownerRecord };
}

function createMockGitHubApi() {
  const releases = new Map();
  let nextAssetId = 1;
  return async function fetchMock(url, init = {}) {
    const parsed = new URL(url);
    const method = (init.method ?? 'GET').toUpperCase();
    // GET /repos/:owner/:repo/releases/tags/:tag
    const tagMatch = /^\/repos\/[^/]+\/[^/]+\/releases\/tags\/([^/]+)$/.exec(parsed.pathname);
    if (tagMatch && method === 'GET') {
      const tag = decodeURIComponent(tagMatch[1]);
      const rel = releases.get(tag);
      if (!rel) return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
      return new Response(JSON.stringify(rel), { status: 200 });
    }
    // POST /repos/:owner/:repo/releases
    if (/^\/repos\/[^/]+\/[^/]+\/releases$/.test(parsed.pathname) && method === 'POST') {
      const body = JSON.parse(init.body);
      const rel = {
        tag_name: body.tag_name,
        upload_url: `https://uploads.github.com/repos/test/repo/releases/${body.tag_name}/assets{?name,label}`,
        assets: [],
      };
      releases.set(body.tag_name, rel);
      return new Response(JSON.stringify(rel), { status: 201 });
    }
    // POST upload asset
    const upMatch = /^\/repos\/test\/repo\/releases\/([^/]+)\/assets$/.exec(parsed.pathname);
    if (upMatch && method === 'POST') {
      const tag = decodeURIComponent(upMatch[1]);
      const rel = releases.get(tag);
      const name = parsed.searchParams.get('name');
      const data = new Uint8Array(init.body);
      const id = nextAssetId++;
      const asset = {
        id, name, size: data.length,
        url: `https://api.github.com/repos/test/repo/releases/assets/${id}`,
        _bytes: data,
      };
      rel.assets.push(asset);
      return new Response(JSON.stringify({ id, name, size: data.length, url: asset.url }), { status: 201 });
    }
    // GET asset bytes
    const dlMatch = /^\/repos\/test\/repo\/releases\/assets\/(\d+)$/.exec(parsed.pathname);
    if (dlMatch && method === 'GET') {
      const id = Number(dlMatch[1]);
      for (const rel of releases.values()) {
        const asset = rel.assets.find(a => a.id === id);
        if (asset) return new Response(asset._bytes, { status: 200 });
      }
      return new Response(null, { status: 404 });
    }
    throw new Error(`未预期的模拟 GitHub API 请求: ${method} ${url}`);
  };
}

describe('控制面与 GitHub Pages 发布管线', () => {
  it('Release 命名契约与配额预警/熔断检查', () => {
    const longId = 'a'.repeat(40) + '.' + 'b'.repeat(40) + '.' + 'c'.repeat(46); // 128 chars
    const tag = pluginReleaseTag(longId);
    assert.equal(parsePluginReleaseTag(tag), longId);
    assert.ok(tag.length <= 140);

    const sha = 'sha256:' + 'f'.repeat(64);
    assert.equal(pluginAssetName(sha), 'f'.repeat(64) + '.zip');
    assert.equal(pluginAssetName(sha).length, 68);
    assert.equal(
      pluginReleaseDownloadUrl('CyberNova2333/weftale-extension-shop', 'paper.skin', sha),
      `https://github.com/CyberNova2333/weftale-extension-shop/releases/download/ext-paper.skin-release/${'f'.repeat(64)}.zip`,
    );
    assert.throws(() => pluginReleaseTag('bad.lock'), /Git Ref/);
    assert.equal(ledgerReleaseTag('2026-12-06T15:00:00Z'), 'ledger-2026-12');
    assert.equal(ledgerReleaseTag('2026-12-06T15:00:00Z', 2), 'ledger-2026-12-p2');

    assert.equal(checkReleaseAssetQuota(899).warning, false);
    assert.equal(checkReleaseAssetQuota(900).warning, true);
    assert.throws(() => checkReleaseAssetQuota(1001, {}, { strict: true }), err => err.code === 'RELEASE_QUOTA_EXCEEDED');
  });

  it('PR 检查器拦截未授权用户、私网/重定向 SSRF、保留/RPM 冲突与摘要篡改', async () => {
    const { limits, taxonomy } = await loadAdmissionPolicy(REPO_ROOT);
    const devKey = generateKeyPairSync('ml-dsa-65');
    const url = 'https://downloads.example.invalid/plugin.zip';
    const { submission, zipBytes, ownerRecord } = makeSignedPluginSubmission({
      id: 'paper.valid-ext', version: '1.0.0', category: 'command',
      publisherKeyPair: devKey, actorId: 4242, sourceUrl: url,
    });
    const subBytes = Buffer.from(canonicalize(submission), 'utf8');

    const okReport = await runPrCheck({
      filePath: 'submissions/paper/req-1.json',
      submissionBytes: subBytes,
      actorId: 4242,
      ownerRecord,
      policy: limits,
      taxonomy,
      lookupImpl: async () => [{ address: '93.184.216.34', family: 4 }],
      fetchImpl: async () => new Response(zipBytes, { status: 200 }),
    });
    assert.equal(okReport.id, 'paper.valid-ext');
    assert.match(okReport.previewMarkdown, /ext-paper\.valid-ext-release/);

    // 越权 GitHub 数字 ID
    await assert.rejects(() => runPrCheck({
      filePath: 'submissions/paper/req-1.json',
      submissionBytes: subBytes,
      actorId: 9999,
      ownerRecord, policy: limits, taxonomy,
    }), err => err.code === 'OWNER_UNAUTHORIZED');

    // 保留前缀与核心插件 RPM ID 碰撞
    for (const badId of ['weftale.fake', 'kernel.hook']) {
      const bad = makeSignedPluginSubmission({
        id: badId, version: '1.0.0', category: 'command', publisherKeyPair: devKey, actorId: 4242, sourceUrl: url,
      });
      await assert.rejects(() => runPrCheck({
        filePath: `submissions/${badId.split('.')[0]}/bad.json`,
        submissionBytes: Buffer.from(canonicalize(bad.submission), 'utf8'),
        actorId: 4242,
        ownerRecord: bad.ownerRecord, policy: limits, taxonomy,
      }), err => err.code === 'RESERVED_ID');
    }

    // DNS 解析到内网 IP 拒绝
    await assert.rejects(() => acquireArtifact(
      submission.proposal.signed.source,
      submission.proposal.signed.artifact,
      {
        lookupImpl: async () => [{ address: '10.0.0.8', family: 4 }],
        fetchImpl: async () => new Response(zipBytes, { status: 200 }),
      },
    ), err => err.code === 'SOURCE_URL_FORBIDDEN');

    // HTTP 302 跳转到环回 IP 拒绝
    await assert.rejects(() => acquireArtifact(
      submission.proposal.signed.source,
      submission.proposal.signed.artifact,
      {
        lookupImpl: async host => host === 'downloads.example.invalid'
          ? [{ address: '93.184.216.34', family: 4 }]
          : [{ address: '127.0.0.1', family: 4 }],
        fetchImpl: async reqUrl => reqUrl === url
          ? new Response(null, { status: 302, headers: { location: 'https://127.0.0.1/evil.zip' } })
          : new Response(zipBytes, { status: 200 }),
      },
    ), err => err.code === 'SOURCE_URL_FORBIDDEN');

    // 上游文件篡改拒绝
    const tamperedZip = new Uint8Array(zipBytes);
    tamperedZip[tamperedZip.length - 1] ^= 1;
    await assert.rejects(() => acquireArtifact(
      submission.proposal.signed.source,
      submission.proposal.signed.artifact,
      {
        lookupImpl: async () => [{ address: '93.184.216.34', family: 4 }],
        fetchImpl: async () => new Response(tamperedZip, { status: 200 }),
      },
    ), err => err.code === 'HASH_MISMATCH');
  });

  it('全流程端到端：Release 幂等上传与冲突拒绝 -> 月度账本 -> 目录发布与保留门禁 -> 撤架 -> 快速吊销 -> 跨 Origin 探活', async () => {
    const now = Date.parse('2026-12-06T12:00:00Z');
    const { rootDocument, keys } = makeRootAndKeys(now);
    const devKey = generateKeyPairSync('ml-dsa-65');
    const item1 = makeSignedPluginSubmission({
      id: 'paper.alpha', version: '1.0.0', category: 'command',
      publisherKeyPair: devKey, sourceUrl: 'https://downloads.example.invalid/alpha.zip',
    });

    // 1. 单插件 Release 幂等上传与异文冲突测试
    const mockGh = createMockGitHubApi();
    const up1 = await ensurePluginReleaseAndUploadAsset({
      repoSlug: 'CyberNova2333/weftale-extension-shop',
      token: 'tok',
      id: 'paper.alpha',
      sha256: item1.submission.proposal.signed.artifact.sha256,
      zipBytes: item1.zipBytes,
      fetchImpl: mockGh,
    });
    assert.equal(up1.status, 'uploaded-verified');
    const up2 = await ensurePluginReleaseAndUploadAsset({
      repoSlug: 'CyberNova2333/weftale-extension-shop',
      token: 'tok',
      id: 'paper.alpha',
      sha256: item1.submission.proposal.signed.artifact.sha256,
      zipBytes: item1.zipBytes,
      fetchImpl: mockGh,
    });
    assert.equal(up2.status, 'idempotent-verified');

    // 若 Release 中同名资产被他人篡改且重新上传不同字节，或重跑遇到不符资产应拒
    const fakeMutant = new Uint8Array(item1.zipBytes);
    fakeMutant[0] ^= 0xff;
    await assert.rejects(() => ensurePluginReleaseAndUploadAsset({
      repoSlug: 'CyberNova2333/weftale-extension-shop',
      token: 'tok',
      id: 'paper.alpha',
      sha256: item1.submission.proposal.signed.artifact.sha256,
      zipBytes: fakeMutant,
      fetchImpl: mockGh,
    }), err => err.code === 'HASH_MISMATCH');

    // 2. 构建首版 Pages 静态树（含前置 Astro 页面壳体文件模拟）
    const initialDist = new Map([
      ['zh/index.html', Buffer.from('<!doctype html><html><body>zh</body></html>')],
      ['en/index.html', Buffer.from('<!doctype html><html><body>en</body></html>')],
    ]);
    const rel1 = await buildCatalogRelease({
      rootDocument,
      submissions: [item1.submission],
      keys,
      now,
      existingFiles: initialDist,
    });
    assert.equal(rel1.nextLedger.catalogSequence, 1);
    assert.equal(rel1.nextLedger.revocationSequence, 1);
    assert.ok(rel1.files.has('v1/head.json'));
    assert.ok(rel1.files.has('v1/revocations.json'));
    assert.ok(rel1.files.has('v1/bindings/paper.alpha/1.0.0.json'));
    assert.ok(rel1.files.has('v1/units/paper.alpha/1.0.0.json'));

    // 账本分片上传
    const ledgerUpload = await uploadLedgerAssets({
      repoSlug: 'CyberNova2333/weftale-extension-shop',
      token: 'tok',
      utcIso: '2026-12-06T12:00:00Z',
      assetsMap: { 'ledger-manifest-1-1.json': JSON.stringify(rel1.nextLedger) },
      fetchImpl: mockGh,
    });
    assert.equal(ledgerUpload.tag, 'ledger-2026-12');

    // 3. 验证保留门禁与三方水位防覆盖
    const missingFiles = new Map(rel1.files);
    missingFiles.delete('v1/bindings/paper.alpha/1.0.0.json');
    assert.throws(() => verifyPreservationGate({
      previousLedger: rel1.nextLedger,
      liveWatermark: {
        catalogSequence: 1, revocationSequence: 1,
        headSha256: rel1.headSha256, revocationSha256: rel1.revocationSha256,
      },
      nextLedger: { ...rel1.nextLedger, catalogSequence: 2 },
      nextFiles: missingFiles,
    }), err => err.code === 'PRESERVATION_VIOLATION');

    assert.throws(() => verifyPreservationGate({
      previousLedger: rel1.nextLedger,
      liveWatermark: {
        catalogSequence: 99, revocationSequence: 1,
        headSha256: rel1.headSha256, revocationSha256: rel1.revocationSha256,
      },
      nextLedger: { ...rel1.nextLedger, catalogSequence: 2 },
      nextFiles: rel1.files,
    }), err => err.code === 'WATERMARK_MISMATCH');

    // 4. 撤架 -> 验证卡片列出状态归零
    const yankBody = { schema: 1, registry: 'weftale.official', type: 'yank', id: 'paper.alpha', versions: ['1.0.0'], reason: 'author-retired' };
    const yankSub = { action: 'yank', request: { signed: yankBody, signatures: [signRegistryBody(yankBody, 'publisher', devKey.privateKey)] } };
    const rel2 = await buildCatalogRelease({
      previousLedger: rel1.nextLedger,
      liveWatermark: {
        catalogSequence: 1, revocationSequence: 1,
        headSha256: rel1.headSha256, revocationSha256: rel1.revocationSha256,
      },
      rootDocument,
      submissions: [yankSub],
      keys,
      now: now + 60_000,
      existingFiles: rel1.files,
    });
    assert.equal(rel2.nextLedger.catalogSequence, 2);

    // 5. 快速紧急吊销（不重建 Astro 页面，保留 zh/index.html 逐字节不变）
    const tmp = await mkdtemp(join(tmpdir(), 'weftale-dist-'));
    let server;
    try {
      await writeDistTree(tmp, rel2.files);
      const loadedDist = await readDistTree(tmp);
      const revRule = {
        ruleId: 'sec-2026-001',
        selector: { kind: 'id', id: 'paper.alpha' },
        reason: 'vulnerability',
        notice: '测试安全阻断',
        issuedAt: '2026-12-06T12:02:00Z',
      };
      const fast = await buildFastRevocation({
        previousLedger: rel2.nextLedger,
        liveWatermark: {
          catalogSequence: 2, revocationSequence: rel2.nextLedger.revocationSequence,
          headSha256: rel2.headSha256, revocationSha256: rel2.revocationSha256,
        },
        rootDocument,
        revocationsAdd: [revRule],
        revocationKey: keys.revocation,
        now: now + 120_000,
        existingFiles: loadedDist,
      });
      assert.equal(fast.nextLedger.revocationSequence, 3);
      assert.equal(Buffer.from(fast.files.get('zh/index.html')).toString('utf8'), '<!doctype html><html><body>zh</body></html>');
      await writeDistTree(tmp, fast.files);

      // 6. 用真实 HTTP 服务模拟 GitHub Pages 响应并运行 probeLiveSite
      let sendAcao = true;
      server = createServer((req, res) => {
        const cleanPath = req.url.split('?')[0].replace(/^\/+/, '');
        const body = fast.files.get(cleanPath);
        if (!body) { res.writeHead(404).end(); return; }
        res.writeHead(200, {
          'content-type': 'application/json',
          ...(sendAcao ? { 'access-control-allow-origin': '*' } : {}),
        });
        res.end(body);
      });
      await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen));
      const baseUrl = `http://127.0.0.1:${server.address().port}`;

      const probeOk = await probeLiveSite({
        baseUrl,
        trustedRoot: rootDocument,
        expectedHeadSha256: rel2.headSha256,
        expectedRevocationSha256: fast.revocationSha256,
        samplePackageId: 'paper.alpha',
        minRevocationTtlSeconds: 18_000,
        now: now + 120_000,
      });
      assert.equal(probeOk.ok, true);
      assert.equal(probeOk.listedCount, 0);
      assert.equal(probeOk.sampled.id, 'paper.alpha');

      // 吊销快过期时触发 cron 停用告警阈值
      await assert.rejects(() => probeLiveSite({
        baseUrl,
        trustedRoot: rootDocument,
        minRevocationTtlSeconds: 21_599,
        now: now + 180_000,
      }), err => err.code === 'REVOCATION_TTL_LOW');

      // 缺少 ACAO 头时探活拒绝
      sendAcao = false;
      await assert.rejects(() => probeLiveSite({
        baseUrl, trustedRoot: rootDocument, now: now + 120_000,
      }), err => err.code === 'PROBE_CORS_MISSING');

      // 交叉核验协议原语可直接读懂生成的头、吊销和清单
      const headChecked = await acceptCatalogHead(fast.files.get('v1/head.json'), {
        trustedRoot: rootDocument, now: now + 120_000, fallback: nodeVerifyFallback,
      });
      assert.equal(headChecked.watermark.sequence, 2);
      const revChecked = await acceptRevocationList(fast.files.get('v1/revocations.json'), {
        trustedRoot: rootDocument, now: now + 120_000, fallback: nodeVerifyFallback,
      });
      assert.equal(revChecked.document.signed.entries.length, 1);
      const manifestChecked = await verifyManifest(
        fast.files.get(`v1/objects/sha256/${probeOk.sampled.manifestSha256.slice(7)}.json`),
        { trustedRoot: rootDocument, now: now + 120_000, fallback: nodeVerifyFallback },
      );
      assert.equal(manifestChecked.document.signed.id, 'paper.alpha');
    } finally {
      server?.close();
      await rm(tmp, { recursive: true, force: true });
    }
  });

  it('ci-stage fetch-state succeeds cleanly on initial bootstrap when baseUrl is unreachable and no previous ledger exists', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'shop-fetch-bootstrap-'));
    try {
      const repoRoot = join(tmp, 'repo');
      const workDir = join(tmp, 'work');
      await mkdir(join(repoRoot, 'trust/roots'), { recursive: true });
      const { rootDocument } = makeRootAndKeys(Date.now());
      await writeFile(join(repoRoot, 'trust/roots/1.json'), canonicalize(rootDocument), 'utf8');

      // 获取一个已关闭的回环端口以确保 fetch 触发网络错误
      const closedPort = await new Promise((resolvePort, rejectPort) => {
        const s = createServer();
        s.once('error', rejectPort);
        s.listen(0, '127.0.0.1', () => {
          const { port } = s.address();
          s.close(() => resolvePort(port));
        });
      });

      const env = { ...process.env };
      delete env.GITHUB_REPOSITORY;
      delete env.GH_TOKEN;
      delete env.GITHUB_TOKEN;
      const execFileAsync = promisify(execFile);
      const { stdout } = await execFileAsync(
        process.execPath,
        [
          resolve(REPO_ROOT, 'tools/pipeline/ci-stage.mjs'),
          'fetch-state',
          '--repo-root',
          repoRoot,
          '--work-dir',
          workDir,
          '--base-url',
          `http://127.0.0.1:${closedPort}`,
        ],
        { env },
      );
      const res = JSON.parse(stdout);
      assert.equal(res.ok, true);
      assert.equal(res.hasPreviousLedger, false);
      assert.equal(res.hasLive, false);
      assert.equal(res.renewCatalog, true);
      assert.equal(JSON.parse(await readFile(join(workDir, 'previous-ledger.json'), 'utf8')), null);
      assert.equal(JSON.parse(await readFile(join(workDir, 'live-watermark.json'), 'utf8')), null);
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });

  it('ci-stage fetch-state extracts verified watermarks when live revocations expired and rejects tampered docs', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'shop-fetch-expired-'));
    let server = null;
    try {
      const repoRoot = join(tmp, 'repo');
      const workOk = join(tmp, 'work-ok');
      const workTampered = join(tmp, 'work-tampered');
      await mkdir(join(repoRoot, 'trust/roots'), { recursive: true });
      const pastNow = Math.floor((Date.now() - 8 * 3600_000) / 1000) * 1000;
      const { rootDocument, keys } = makeRootAndKeys(pastNow);
      await writeFile(join(repoRoot, 'trust/roots/1.json'), canonicalize(rootDocument), 'utf8');

      const rel = await buildCatalogRelease({
        rootDocument,
        submissions: [],
        keys,
        now: pastNow,
        existingFiles: new Map(),
      });
      const headBytes = rel.files.get('v1/head.json');
      const revBytes = rel.files.get('v1/revocations.json');
      const revParsed = JSON.parse(Buffer.from(revBytes).toString('utf8'));
      revParsed.signatures[0].value =
        (revParsed.signatures[0].value.startsWith('A') ? 'B' : 'A') +
        revParsed.signatures[0].value.slice(1);
      const tamperedRevBytes = Buffer.from(canonicalize(revParsed), 'utf8');

      let serveTampered = false;
      server = createServer((req, res) => {
        if (req.url === '/v1/head.json') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(headBytes);
        } else if (req.url === '/v1/revocations.json') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(serveTampered ? tamperedRevBytes : revBytes);
        } else {
          res.writeHead(404);
          res.end();
        }
      });
      await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen));
      const { port } = server.address();

      const env = { ...process.env };
      delete env.GITHUB_REPOSITORY;
      delete env.GH_TOKEN;
      delete env.GITHUB_TOKEN;
      const execFileAsync = promisify(execFile);

      const { stdout: okOut } = await execFileAsync(
        process.execPath,
        [
          resolve(REPO_ROOT, 'tools/pipeline/ci-stage.mjs'),
          'fetch-state',
          '--repo-root',
          repoRoot,
          '--work-dir',
          workOk,
          '--base-url',
          `http://127.0.0.1:${port}`,
        ],
        { env },
      );
      const okRes = JSON.parse(okOut);
      assert.equal(okRes.ok, true);
      assert.equal(okRes.hasLive, true);
      assert.deepEqual(JSON.parse(await readFile(join(workOk, 'live-watermark.json'), 'utf8')), {
        catalogSequence: rel.nextLedger.catalogSequence,
        revocationSequence: rel.nextLedger.revocationSequence,
        headSha256: rel.headSha256,
        revocationSha256: rel.revocationSha256,
      });

      serveTampered = true;
      const { stdout: badOut } = await execFileAsync(
        process.execPath,
        [
          resolve(REPO_ROOT, 'tools/pipeline/ci-stage.mjs'),
          'fetch-state',
          '--repo-root',
          repoRoot,
          '--work-dir',
          workTampered,
          '--base-url',
          `http://127.0.0.1:${port}`,
        ],
        { env },
      );
      const badRes = JSON.parse(badOut);
      assert.equal(badRes.ok, true);
      assert.equal(badRes.hasLive, false);
      assert.equal(JSON.parse(await readFile(join(workTampered, 'live-watermark.json'), 'utf8')), null);
    } finally {
      server?.close();
      await rm(tmp, { recursive: true, force: true });
    }
  });

  it('C-3: PR 检查与账本构建阻断组合包跨命名空间、保留子单元与跨发布者/跨包单元抢注', async () => {
    const nowMs = Math.floor(Date.now() / 1000) * 1000;
    const { limits, taxonomy } = await loadAdmissionPolicy(REPO_ROOT);
    const ownerA = generateKeyPairSync('ml-dsa-65');
    const ownerB = generateKeyPairSync('ml-dsa-65');
    const pubDescA = publicKeyDescriptor(ownerA.publicKey);
    const pubDescB = publicKeyDescriptor(ownerB.publicKey);

    const { submission: pkgASub, ownerRecord: ownerRecA } = makeSignedPluginSubmission({
      id: 'paper.alpha',
      version: '1.0.0',
      category: 'command',
      publisherKeyPair: ownerA,
      actorId: 1001,
      sourceUrl: 'https://downloads.example.invalid/alpha.zip',
    });

    const { rootDocument, keys } = makeRootAndKeys(nowMs);
    const ledgerAfterA = await buildCatalogRelease({
      rootDocument,
      submissions: [pkgASub],
      keys,
      now: nowMs,
    });
    assert.deepEqual(ledgerAfterA.nextLedger.unitOwners['paper.alpha'], {
      packageId: 'paper.alpha',
      publisherKeyId: pubDescA.keyId,
    });

    const makeBundleSub = (pkgId, unitIds, kp, actorId) => {
      const pubDesc = publicKeyDescriptor(kp.publicKey);
      const fakeZip = Buffer.from(`${pkgId}-zip`, 'utf8');
      const zipSha = sha256Digest(fakeZip);
      const units = unitIds.map((uid, idx) => ({
        dir: `u${idx}`,
        id: uid,
        version: '1.0.0',
        kind: 'datapack',
        execution: 'data',
        ir: '^1',
        targets: [],
        archiveHash: sha256Digest(Buffer.from(`${uid}-${idx}`, 'utf8')),
        permissions: {
          caps: [],
          registers: [],
          writes: { hooks: [], intercepts: [], isolateProvides: [], invokes: [] },
          flagNamespaces: [],
          persistence: null,
        },
      }));
      const body = {
        schema: 1,
        registry: 'weftale.official',
        type: 'manifest',
        id: pkgId,
        version: '1.0.0',
        kind: 'bundle',
        name: `Bundle ${pkgId}`,
        summary: 'Bundle test',
        category: 'story',
        tags: ['test'],
        license: 'MIT',
        publisher: { name: 'Tester', key: pubDesc },
        hostRange: '>=0.1.0 <1.0.0',
        environments: ['browser'],
        units,
        dependencies: [],
        artifact: { url: `/v1/blobs/sha256/${zipSha.slice(7)}.zip`, mediaType: 'application/zip', bytes: fakeZip.length, sha256: zipSha },
        source: { mode: 'prebuilt', repository: 'https://github.com/example/bundle', commit: 'c'.repeat(40), url: 'https://downloads.example.invalid/bundle.zip' },
      };
      return {
        action: 'publish',
        proposal: { signed: body, signatures: [signRegistryBody(body, 'publisher', kp.privateKey)] },
      };
    };

    // 同一发布者用另一组合包抢占既有包 paper.alpha 的单元 ID
    const hijackSameOwner = makeBundleSub('paper.bundle-hijack', ['paper.alpha'], ownerA, 1001);
    await assert.rejects(
      () => validateSubmissionFile({
        filePath: 'submissions/paper/paper.bundle-hijack.json',
        submissionBytes: Buffer.from(canonicalize(hijackSameOwner), 'utf8'),
        actorId: 1001,
        ownerRecord: ownerRecA,
        policy: limits,
        taxonomy,
        existingLedger: ledgerAfterA.nextLedger,
        now: nowMs,
      }),
      err => err.code === 'UNIT_ID_CONFLICT',
    );
    await assert.rejects(
      () => buildCatalogRelease({
        previousLedger: ledgerAfterA.nextLedger,
        rootDocument,
        submissions: [hijackSameOwner],
        keys,
        now: nowMs + 1000,
        existingFiles: ledgerAfterA.files,
      }),
      err => err.code === 'UNIT_BINDING_CONFLICT',
    );

    // 组合包试图用保留子单元 ID（先经结构命名空间一致性拦截，同命名空间下的保留单元 ID 由 PR 保留策略拦截）
    const reservedChild = makeBundleSub('other.bundle-ok', ['other.ok', 'weftale.reserved-child'], ownerB, 2002);
    const ownerRecB = { namespace: 'other', owners: [{ githubId: 2002, keys: [pubDescB] }] };
    await assert.rejects(
      () => validateSubmissionFile({
        filePath: 'submissions/other/other.bundle-ok.json',
        submissionBytes: Buffer.from(canonicalize(reservedChild), 'utf8'),
        actorId: 2002,
        ownerRecord: ownerRecB,
        policy: limits,
        taxonomy,
        now: nowMs,
      }),
      err => err.code === 'INVALID_DOCUMENT' || err.code === 'NAMESPACE_MISMATCH' || err.code === 'RESERVED_ID',
    );

    const reservedSameNs = makeBundleSub('paper.bundle-res', ['paper.reserved-unit'], ownerA, 1001);
    await assert.rejects(
      () => validateSubmissionFile({
        filePath: 'submissions/paper/paper.bundle-res.json',
        submissionBytes: Buffer.from(canonicalize(reservedSameNs), 'utf8'),
        actorId: 1001,
        ownerRecord: ownerRecA,
        policy: { ...limits, reservedRootPluginIds: [...limits.reservedRootPluginIds, 'paper.reserved-unit'] },
        taxonomy,
        now: nowMs,
      }),
      err => err.code === 'RESERVED_ID',
    );
    await assert.rejects(
      () => validateSubmissionFile({
        filePath: 'submissions/paper/paper.bundle-res.json',
        submissionBytes: Buffer.from(canonicalize(reservedSameNs), 'utf8'),
        actorId: 1001,
        ownerRecord: ownerRecA,
        policy: limits,
        taxonomy,
        existingUnitOwners: { 'paper.reserved-unit': { packageId: 'other.holder', publisherKeyId: pubDescB.keyId } },
        now: nowMs,
      }),
      err => err.code === 'UNIT_ID_CONFLICT',
    );
  });

  it('H-14: 分页抓取全部 Release、数值排序账本分片、合并仓库吊销规则且先部署 Pages 再归档账本', async () => {
    const tags = ['ledger-2026-12-p2', 'ledger-2026-12-p10', 'ledger-2026-11-p3', 'ledger-2026-12'];
    tags.sort((a, b) => compareLedgerReleaseTags(b, a));
    assert.deepEqual(tags, ['ledger-2026-12-p10', 'ledger-2026-12-p2', 'ledger-2026-12', 'ledger-2026-11-p3']);

    const picked = selectLatestLedgerManifestAsset([
      { tag_name: 'ledger-2026-12-p2', assets: [{ name: 'ledger-manifest-10-10.json', url: 'u2' }] },
      { tag_name: 'ledger-2026-12-p10', assets: [{ name: 'ledger-manifest-11-11.json', url: 'u10' }] },
    ]);
    assert.equal(picked?.name, 'ledger-manifest-11-11.json');

    const requestedUrls = [];
    const pagedReleases = await listAllReleases({
      repoSlug: 'CyberNova2333/weftale-extension-shop',
      token: 'dummy-token',
      perPage: 2,
      fetchImpl: async (url) => {
        requestedUrls.push(url);
        if (new URL(url).searchParams.get('page') !== '2') {
          return new Response(JSON.stringify([{ id: 1 }, { id: 2 }]), {
            status: 200,
            headers: {
              link: '<https://api.github.com/repos/CyberNova2333/weftale-extension-shop/releases?per_page=2&page=2>; rel="next"',
            },
          });
        }
        return new Response(JSON.stringify([{ id: 3 }]), { status: 200 });
      },
    });
    assert.equal(requestedUrls.length, 2);
    assert.deepEqual(pagedReleases.map(r => r.id), [1, 2, 3]);

    const tmp = await mkdtemp(join(tmpdir(), 'weftale-h14-'));
    try {
      await mkdir(join(tmp, 'security/revocations'), { recursive: true });
      await writeFile(join(tmp, 'security/revocations/01.json'), JSON.stringify([
        { ruleId: 'rev-a', selector: { kind: 'id', id: 'paper.bad' }, reason: 'abuse', notice: 'a', issuedAt: '2026-12-17T00:00:00Z' },
      ]));
      const rules = await loadRepoRevocationRules(tmp);
      assert.equal(rules.length, 1);
      assert.equal(rules[0].ruleId, 'rev-a');
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }

    const releaseYml = await readFile(resolve(REPO_ROOT, '.github/workflows/release-pages.yml'), 'utf8');
    const revokeYml = await readFile(resolve(REPO_ROOT, '.github/workflows/revoke-fast.yml'), 'utf8');
    const renewYml = await readFile(resolve(REPO_ROOT, '.github/workflows/renew-metadata.yml'), 'utf8');
    assert.match(releaseYml, /['"]security\/revocations\/\*\*['"]/);
    for (const [name, yml] of [['release-pages.yml', releaseYml], ['revoke-fast.yml', revokeYml], ['renew-metadata.yml', renewYml]]) {
      assert.ok(yml.includes('deploy-pages:'), `${name} 缺少 deploy-pages`);
      assert.ok(yml.includes('archive-ledger:'), `${name} 缺少 archive-ledger`);
      assert.ok(yml.indexOf('deploy-pages:') < yml.indexOf('archive-ledger:'), `${name} deploy-pages 须先于 archive-ledger`);
      assert.match(yml, /archive-ledger:\s*\n(?:\s+[^\n]*\n)*?\s+needs:\s*deploy-pages\b/, `${name} archive-ledger 须依赖 deploy-pages`);
    }
    // renew-metadata.yml 中 renew-catalog-if-due 可被跳过，下游作业必须显式判断直接前置成功以避免被传递跳过
    assert.match(renewYml, /deploy-pages:\s*\n(?:\s+[^\n]*\n)*?\s+if:\s*\$\{\{\s*!cancelled\(\)\s*&&\s*needs\.assemble-and-gate\.result == 'success'\s*\}\}/);
    assert.match(renewYml, /archive-ledger:\s*\n(?:\s+[^\n]*\n)*?\s+if:\s*\$\{\{\s*!cancelled\(\)\s*&&\s*needs\.deploy-pages\.result == 'success'\s*\}\}/);
    assert.match(renewYml, /probe-live:\s*\n(?:\s+[^\n]*\n)*?\s+if:\s*\$\{\{\s*!cancelled\(\)\s*&&\s*needs\.archive-ledger\.result == 'success'\s*\}\}/);
  });

  it('安全向 Medium: 完整 IPv6 私网/NAT64/展开映射拦截、发布者 Bidi/混排拒止与 pr-check.yml 防重命名绕过', async () => {
    for (const priv of [
      '0:0:0:0:0:ffff:127.0.0.1',
      '0000:0000:0000:0000:0000:ffff:7f00:0001',
      '0:0:0:0:0:0:0:1',
      '::127.0.0.1',
      '64:ff9b::127.0.0.1',
      '64:ff9b:1::1',
      '100::1',
      '2001:0db8::1',
      '2001::1',
      '2002:7f00:0001::1',
      'fec0::1',
    ]) {
      assert.equal(isPrivateOrReservedIp(priv), true, `应拦截私网/保留 IPv6: ${priv}`);
    }
    assert.equal(isPrivateOrReservedIp('2606:4700:4700::1111'), false);

    // acquireArtifact 在无自定义 fetchImpl 时直接拒绝解析到展开映射 IPv6 的目标
    await assert.rejects(
      acquireArtifact(
        { mode: 'prebuilt', repository: 'https://github.com/example/a', commit: 'a'.repeat(40), url: 'https://rebind.example/pack.zip' },
        { bytes: 10, sha256: 'sha256:' + '0'.repeat(64) },
        { lookupImpl: async () => [{ address: '0:0:0:0:0:ffff:127.0.0.1', family: 6 }] },
      ),
      err => err.code === 'SOURCE_URL_FORBIDDEN',
    );

    // validateDocument 拒绝 signed.publisher.name 中的 Bidi 控制符与拉丁+西里尔混排，及展开映射 IPv6 来源
    const kp = generateKeyPairSync('ml-dsa-65');
    const { submission } = makeSignedPluginSubmission({
      id: 'paper.bidi-check', version: '1.0.0', category: 'utility',
      publisherKeyPair: kp, sourceUrl: 'https://example.com/a.zip',
    });
    const withBidi = structuredClone(submission);
    withBidi.proposal.signed.publisher.name = 'Weftale\u202eAdmin';
    assert.throws(() => validateDocument(withBidi, { kind: 'submission' }), err => err.code === 'INVALID_DOCUMENT');

    const withMixedScript = structuredClone(submission);
    withMixedScript.proposal.signed.publisher.name = 'Weft\u0430le'; // 西里尔 а 混入拉丁
    assert.throws(() => validateDocument(withMixedScript, { kind: 'submission' }), err => err.code === 'INVALID_DOCUMENT');

    const withExpandedV6 = structuredClone(submission);
    withExpandedV6.proposal.signed.source.url = 'https://[0:0:0:0:0:ffff:7f00:1]/a.zip';
    assert.throws(() => validateDocument(withExpandedV6, { kind: 'submission' }), err => err.code === 'INVALID_DOCUMENT');

    // pr-check.yml 必须使用 --no-renames --no-copies -z 防止重命名绕过提单校验
    const prCheckYml = await readFile(resolve(REPO_ROOT, '.github/workflows/pr-check.yml'), 'utf8');
    assert.match(prCheckYml, /diff --no-renames --no-copies -z --name-status/);
  });

  it('性能向 Medium: archiveLedger 仅增量归档新增不可变对象，且 uploadLedgerAssets 并发复用并按长度快失败', async () => {
    const oldBytes = new Uint8Array(Buffer.from('{"old":1}', 'utf8'));
    const newBytes = new Uint8Array(Buffer.from('{"new":2}', 'utf8'));
    const oldSha = sha256Digest(oldBytes);
    const newSha = sha256Digest(newBytes);
    const files = new Map([
      ['v1/objects/sha256/old.json', oldBytes],
      ['v1/objects/sha256/new.json', newBytes],
    ]);
    const prevLedger = {
      immutableFiles: {
        'v1/objects/sha256/old.json': { sha256: oldSha, bytes: oldBytes.length },
      },
    };
    const nextLedger = {
      immutableFiles: {
        'v1/objects/sha256/old.json': { sha256: oldSha, bytes: oldBytes.length },
        'v1/objects/sha256/new.json': { sha256: newSha, bytes: newBytes.length },
      },
    };
    const delta = selectLedgerUploadAssets(nextLedger, files, prevLedger);
    assert.deepEqual([...delta.keys()], ['v1__objects__sha256__new.json']);

    // uploadLedgerAssets 并发幂等复核并按长度冲突快速失败（无需下载大文件）
    const fetchMock = createMockGitHubApi();
    const first = await uploadLedgerAssets({
      repoSlug: 'test/repo',
      token: 'tok',
      utcIso: '2026-12-22T00:00:00Z',
      assetsMap: new Map([
        ['v1__a.json', '{"a":1}'],
        ['v1__b.json', '{"b":2}'],
        ['v1__c.json', '{"c":3}'],
      ]),
      fetchImpl: fetchMock,
      concurrency: 3,
    });
    assert.deepEqual(first.uploaded, ['v1__a.json', 'v1__b.json', 'v1__c.json']);

    const second = await uploadLedgerAssets({
      repoSlug: 'test/repo',
      token: 'tok',
      utcIso: '2026-12-22T00:00:00Z',
      assetsMap: new Map([
        ['v1__a.json', '{"a":1}'],
        ['v1__b.json', '{"b":2}'],
        ['v1__d.json', '{"d":4}'],
      ]),
      fetchImpl: fetchMock,
      concurrency: 3,
    });
    assert.deepEqual(second.reused, ['v1__a.json', 'v1__b.json']);
    assert.deepEqual(second.uploaded, ['v1__d.json']);

    await assert.rejects(
      uploadLedgerAssets({
        repoSlug: 'test/repo',
        token: 'tok',
        utcIso: '2026-12-22T00:00:00Z',
        assetsMap: new Map([['v1__a.json', '{"a":123456}']]),
        fetchImpl: fetchMock,
      }),
      err => err.code === 'ASSET_CONFLICT',
    );
  });
});

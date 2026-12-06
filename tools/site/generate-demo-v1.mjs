import { generateKeyPairSync } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { canonicalize } from '../../src/protocol/json.mjs';
import { inspectWeftaleZip } from '../../src/cli/pack-inspect.mjs';
import {
  nodeVerifyFallback, publicKeyDescriptor, sha256Digest, signPackManifest, signRegistryBody,
} from '../../src/cli/crypto.mjs';
import { writeZip } from '../../src/cli/zip.mjs';
import { buildCatalogRelease, buildFastRevocation, writeDistTree } from '../pipeline/catalog-builder.mjs';

function makeRootAndRoleKeys(nowMs) {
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

  const issuedAt = new Date(nowMs - 3600_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const expiresAt = new Date(nowMs + 30 * 86400_000).toISOString().replace(/\.\d{3}Z$/, 'Z');

  const body = {
    schema: 1,
    registry: 'weftale.official',
    type: 'root',
    version: 1,
    issuedAt,
    expiresAt,
    keys: [...rootDescs, relDesc, catDesc, revDesc],
    roles: {
      root: { threshold: 2, keyIds: rootDescs.map(d => d.keyId) },
      release: { threshold: 1, keyIds: [relDesc.keyId] },
      catalog: { threshold: 1, keyIds: [catDesc.keyId] },
      revocation: { threshold: 1, keyIds: [revDesc.keyId] },
    },
    retiredReleaseKeys: [],
    minCatalogSequence: 1,
    minRevocationSequence: 1,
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

function buildSingleUnitFiles(spec, publisherKeyPair) {
  const fileEntries = Object.entries(spec.files);
  const filesHash = {};
  const map = {};
  for (const [rel, text] of fileEntries) {
    const bytes = Buffer.from(text, 'utf8');
    filesHash[rel] = sha256Digest(bytes);
    map[rel] = bytes;
  }
  const packObj = {
    format: 1,
    id: spec.id,
    version: spec.version,
    name: spec.name,
    publisher: spec.publisherName,
    kind: spec.kind,
    ...(spec.kind === 'datapack' || spec.kind === 'resourcepack'
      ? { ir: spec.ir ?? '1.0' }
      : { entry: spec.entry, budget: { archiveBytes: 8 * 1024 * 1024 } }),
    targets: spec.targets ?? [],
    caps: spec.caps ?? [],
    registers: spec.registers ?? [],
    ...(spec.writes ? { writes: spec.writes } : {}),
    ...(spec.flagNamespaces ? { flagNamespaces: spec.flagNamespaces } : {}),
    ...(spec.persistence ? { persistence: spec.persistence } : {}),
    files: filesHash,
  };
  map['pack.json'] = Buffer.from(canonicalize(packObj), 'utf8');
  if (spec.kind === 'plugin' || spec.kind === 'mod') {
    const sigObj = signPackManifest(packObj, publisherKeyPair.privateKey);
    map['signature.json'] = Buffer.from(canonicalize(sigObj), 'utf8');
  }
  return map;
}

function makeProposalSubmission({
  id,
  version,
  kind,
  name,
  summary,
  category,
  tags,
  license,
  publisherName,
  publisherKeyPair,
  environments,
  dependencies = [],
  unitSpecs,
  commitSeed,
}) {
  const pubDesc = publicKeyDescriptor(publisherKeyPair.publicKey);
  let zipFileMap = {};
  if (kind === 'bundle') {
    const rootPack = {
      format: 1,
      id,
      version,
      name,
      publisher: publisherName,
      kind: 'bundle',
      units: unitSpecs.map(u => u.dir),
    };
    zipFileMap['pack.json'] = Buffer.from(canonicalize(rootPack), 'utf8');
    for (const u of unitSpecs) {
      const subMap = buildSingleUnitFiles(u, publisherKeyPair);
      for (const [rel, bytes] of Object.entries(subMap)) {
        zipFileMap[`${u.dir}/${rel}`] = bytes;
      }
    }
  } else {
    zipFileMap = buildSingleUnitFiles({ id, version, kind, name, publisherName, ...unitSpecs[0] }, publisherKeyPair);
  }

  const zipBytes = writeZip(zipFileMap);
  const inspection = inspectWeftaleZip(zipBytes, {
    environments,
    expectedPublisherKeyId: pubDesc.keyId,
  });

  const manifestBody = {
    schema: 1,
    registry: 'weftale.official',
    type: 'manifest',
    id,
    version,
    kind,
    name,
    summary,
    category,
    tags,
    license,
    publisher: { name: publisherName, key: pubDesc },
    hostRange: '>=0.1.0 <1.0.0',
    environments,
    units: inspection.units,
    dependencies,
    artifact: {
      url: `/v1/blobs/sha256/${inspection.zipSha256.slice(7)}.zip`,
      mediaType: 'application/zip',
      bytes: inspection.zipBytes,
      sha256: inspection.zipSha256,
    },
    source: {
      mode: 'prebuilt',
      repository: `https://github.com/CyberNova2333/${id.replaceAll('.', '-')}`,
      commit: commitSeed.repeat(40),
      url: `https://github.com/CyberNova2333/${id.replaceAll('.', '-')}/releases/download/v${version}/pack.zip`,
    },
  };

  const proposal = {
    signed: manifestBody,
    signatures: [signRegistryBody(manifestBody, 'publisher', publisherKeyPair.privateKey)],
  };

  return {
    submission: { action: 'publish', proposal },
    proposal,
    proposalSha256: sha256Digest(Buffer.from(canonicalize(proposal), 'utf8')),
  };
}

/**
 * 在 outDir 下生成通过全量协议验证与双签的合成演示 /v1/ 静态目录树。
 */
export async function generateDemoV1Tree(outDir, options = {}) {
  const rootDir = resolve(outDir);
  await rm(rootDir, { recursive: true, force: true });
  await mkdir(rootDir, { recursive: true });

  const now = options.now ?? Math.floor(Date.now() / 1000) * 1000;
  const { rootDocument, keys } = makeRootAndRoleKeys(now);
  const pubAtelier = generateKeyPairSync('ml-dsa-65');
  const pubChronicle = generateKeyPairSync('ml-dsa-65');
  const pubLoom = generateKeyPairSync('ml-dsa-65');

  // 1. atelier.amber-folio (resourcepack): v1.1.0 + v1.2.0 (v1.1.0 将随后撤架)
  const amber110 = makeProposalSubmission({
    id: 'atelier.amber-folio',
    version: '1.1.0',
    kind: 'resourcepack',
    name: 'Amber Folio 暖金纸页皮肤',
    summary: '高对比羊皮纸阅读板式与冷轧金属弹窗皮肤资源包（含暗夜对照主题）。',
    category: 'theme',
    tags: ['skin', 'typography', 'dark-mode', '皮肤'],
    license: 'CC-BY-4.0',
    publisherName: 'Atelier Paperworks',
    publisherKeyPair: pubAtelier,
    environments: ['browser', 'desktop'],
    commitSeed: '1',
    unitSpecs: [{
      files: { 'assets/tokens.json': '{"surface":"#fffbf2","accent":"#0969da"}' },
      targets: ['stage:theme@1'],
    }],
  });

  const amber120 = makeProposalSubmission({
    id: 'atelier.amber-folio',
    version: '1.2.0',
    kind: 'resourcepack',
    name: 'Amber Folio 暖金纸页皮肤',
    summary: '高对比羊皮纸阅读板式与冷轧金属弹窗皮肤资源包（含暗夜对照主题与 WCAG AAA 对比度）。',
    category: 'theme',
    tags: ['skin', 'typography', 'dark-mode', '皮肤'],
    license: 'CC-BY-4.0',
    publisherName: 'Atelier Paperworks',
    publisherKeyPair: pubAtelier,
    environments: ['browser', 'desktop'],
    commitSeed: '2',
    unitSpecs: [{
      files: { 'assets/tokens.json': '{"surface":"#ffffff","accent":"#0969da","contrast":"AAA"}' },
      targets: ['stage:theme@1'],
    }],
  });

  // 先签出第 1 批以获取 amber 1.2.0 的双签清单引用（供 chronicle 声明真实依赖）
  const wave1 = await buildCatalogRelease({
    previousLedger: null,
    rootDocument,
    submissions: [amber110.submission, amber120.submission],
    keys,
    now: now - 120_000,
    mergeCommit: 'a'.repeat(40),
  });
  const amberPkg = wave1.nextLedger.packages['atelier.amber-folio'];
  const amber120Entry = amberPkg.versions.find(v => v.version === '1.2.0');
  const amber120ManifestRef = amber120Entry.manifestRef;

  // 2. chronicle.starlight-prologue (datapack with dependency on amber-folio)
  const starlight201 = makeProposalSubmission({
    id: 'chronicle.starlight-prologue',
    version: '2.0.1',
    kind: 'datapack',
    name: '星轨序章 Starlight Prologue',
    summary: '多分支硬科幻互动序章剧本数据包，展示分支图谱与多结局持久化旗标。',
    category: 'story',
    tags: ['sci-fi', 'interactive', '剧情'],
    license: 'CC-BY-SA-4.0',
    publisherName: 'Chronicle Narrative Lab',
    publisherKeyPair: pubChronicle,
    environments: ['browser', 'desktop'],
    dependencies: [{
      id: 'atelier.amber-folio',
      range: '>=1.2.0 <2.0.0',
      version: '1.2.0',
      manifest: amber120ManifestRef,
      environments: ['browser', 'desktop'],
      optional: false,
    }],
    commitSeed: '3',
    unitSpecs: [{
      files: { 'data/chapter-01.json': '{"nodes":[{"id":"start","title":"Orbit"}]}' },
      targets: ['script:chapter@1'],
    }],
  });

  // 3. loom.ink-codec (isolated-codec plugin)
  const loom094 = makeProposalSubmission({
    id: 'loom.ink-codec',
    version: '0.9.4',
    kind: 'plugin',
    name: 'Loom Ink Format Codec',
    summary: 'Run-time isolated codec translator converting external Ink/Markdown dialogue files into Weftale IR.',
    category: 'codec',
    tags: ['codec', 'markdown', 'translator'],
    license: 'AGPL-3.0-only',
    publisherName: 'Loom Systems',
    publisherKeyPair: pubLoom,
    environments: ['browser', 'desktop'],
    commitSeed: '4',
    unitSpecs: [{
      entry: 'code/index.mjs',
      persistence: 'none',
      files: { 'code/index.mjs': 'export function decodeInk(src){ return { nodes: [], rawLen: src.length }; }' },
      targets: ['translate:codec@1'],
      registers: [{ slot: 'translate:codec@1', name: 'loom.ink-v1', formats: ['ink', 'md-dialogue'] }],
    }],
  });

  // 4. stagecraft.camera-rig (trusted-realm plugin with rich caps/registers/invokes/flagNamespaces)
  const camera140 = makeProposalSubmission({
    id: 'stagecraft.camera-rig',
    version: '1.4.0',
    kind: 'plugin',
    name: 'StageCraft 镜头运镜插件',
    summary: '提供声明式推拉摇移镜头调度能力，演示高信任同 Realm 插件的多维权限矩阵审计。',
    category: 'command',
    tags: ['camera', 'cinematic', 'plugin'],
    license: 'MIT',
    publisherName: 'StageCraft Guild',
    publisherKeyPair: pubLoom,
    environments: ['browser', 'desktop'],
    commitSeed: '5',
    unitSpecs: [{
      entry: 'code/index.mjs',
      persistence: 'public',
      files: { 'code/index.mjs': 'export function stepCamera(pos){ return { x: pos.x, y: pos.y }; }' },
      targets: ['script:presentation@1'],
      caps: [
        { name: 'caps:stage-viewport', optional: false },
        { name: 'caps:audio-ducking', optional: true },
      ],
      registers: [{ slot: 'script:presentation@1', name: 'stagecraft:pan-zoom' }],
      writes: {
        hooks: [],
        intercepts: [],
        isolateProvides: [],
        invokes: ['stage:camera-step', 'audio:fade'],
      },
      flagNamespaces: ['stagecraft.camera'],
    }],
  });

  // 5. studio.desktop-bridge (desktop-only mod with writes.hooks & writes.intercepts)
  const bridge102 = makeProposalSubmission({
    id: 'studio.desktop-bridge',
    version: '1.0.2',
    kind: 'mod',
    name: 'Author 桌面双向联调桥接 Mod',
    summary: '仅限 Tauri 桌面端使用的同 Realm 创作工坊 Mod，提供本地文件热重载钩子（浏览器端不可装载）。',
    category: 'editor',
    tags: ['author', 'desktop', 'hot-reload'],
    license: 'AGPL-3.0-only',
    publisherName: 'Studio Toolsmiths',
    publisherKeyPair: pubChronicle,
    environments: ['desktop'],
    commitSeed: '6',
    unitSpecs: [{
      entry: 'code/index.mjs',
      persistence: 'closed',
      files: { 'code/index.mjs': 'export function attachDesktopBridge(){ return "tauri-bridge-ready"; }' },
      targets: ['author:inspector@1'],
      caps: [{ name: 'caps:local-project-watch', optional: false }],
      registers: [{ slot: 'author:inspector@1', name: 'studio.bridge-panel' }],
      writes: {
        hooks: [{ slot: 'author:save@1', phase: 'after' }],
        intercepts: ['project.export'],
        isolateProvides: [],
        invokes: ['author:refresh'],
      },
      flagNamespaces: ['studio.bridge'],
    }],
  });

  // 6. expedition.complete-edition (bundle with 0.9.0 revoked and 1.0.0 listed)
  const exp090 = makeProposalSubmission({
    id: 'expedition.complete-edition',
    version: '0.9.0',
    kind: 'bundle',
    name: '远征合集完整包 Expedition Bundle',
    summary: '组合剧情剧本、皮肤资源与轻量相机扩展的一体化分发归档（0.9.0 含演示安全吊销规则）。',
    category: 'bundle',
    tags: ['bundle', 'expedition', '合集'],
    license: 'MIT',
    publisherName: 'Expedition Collective',
    publisherKeyPair: pubAtelier,
    environments: ['browser', 'desktop'],
    commitSeed: '7',
    unitSpecs: [
      {
        dir: 'story-unit',
        id: 'expedition.story',
        version: '0.9.0',
        kind: 'datapack',
        name: 'Expedition Story',
        publisherName: 'Expedition Collective',
        files: { 'data/intro.json': '{"scene":"camp-old"}' },
        targets: ['script:chapter@1'],
      },
      {
        dir: 'skin-unit',
        id: 'expedition.skin',
        version: '0.9.0',
        kind: 'resourcepack',
        name: 'Expedition Theme',
        publisherName: 'Expedition Collective',
        files: { 'assets/palette.json': '{"slate":"#334155"}' },
        targets: ['stage:theme@1'],
      },
    ],
  });

  const exp100 = makeProposalSubmission({
    id: 'expedition.complete-edition',
    version: '1.0.0',
    kind: 'bundle',
    name: '远征合集完整包 Expedition Bundle',
    summary: '组合剧情剧本、皮肤资源与相机扩展的一体化分发归档（1.0.0 已修复解析边界）。',
    category: 'bundle',
    tags: ['bundle', 'expedition', '合集'],
    license: 'MIT',
    publisherName: 'Expedition Collective',
    publisherKeyPair: pubAtelier,
    environments: ['browser', 'desktop'],
    commitSeed: '8',
    unitSpecs: [
      {
        dir: 'story-unit',
        id: 'expedition.story',
        version: '1.0.0',
        kind: 'datapack',
        name: 'Expedition Story',
        publisherName: 'Expedition Collective',
        files: { 'data/intro.json': '{"scene":"camp-fixed"}' },
        targets: ['script:chapter@1'],
      },
      {
        dir: 'skin-unit',
        id: 'expedition.skin',
        version: '1.0.0',
        kind: 'resourcepack',
        name: 'Expedition Theme',
        publisherName: 'Expedition Collective',
        files: { 'assets/palette.json': '{"slate":"#1e293b"}' },
        targets: ['stage:theme@1'],
      },
    ],
  });

  // 也构建一份独立撤架提单给 amber-folio@1.1.0
  const yankBody = {
    schema: 1,
    registry: 'weftale.official',
    type: 'yank',
    id: 'atelier.amber-folio',
    versions: ['1.1.0'],
    reason: 'Replaced by 1.2.0 with improved dark-mode contrast.',
  };
  const yankSubmission = {
    action: 'yank',
    request: {
      signed: yankBody,
      signatures: [signRegistryBody(yankBody, 'publisher', pubAtelier.privateKey)],
    },
  };

  // 第 2 批正式组装完整目录树并包含 1 条演示吊销规则
  const demoRevocationRule = {
    ruleId: 'rev-2026-demo-001',
    selector: { kind: 'versions', id: 'expedition.complete-edition', range: '>=0.9.0 <1.0.0' },
    reason: 'vulnerability',
    notice: 'Demo revocation: 0.9.0 parser edge case resolved in 1.0.0.',
    issuedAt: new Date(now - 30_000).toISOString().replace(/\.\d{3}Z$/, 'Z'),
  };

  const wave2 = await buildCatalogRelease({
    previousLedger: wave1.nextLedger,
    liveWatermark: {
      catalogSequence: wave1.nextLedger.catalogSequence,
      revocationSequence: wave1.nextLedger.revocationSequence,
      headSha256: wave1.headSha256,
      revocationSha256: wave1.revocationSha256,
    },
    rootDocument,
    submissions: [
      yankSubmission,
      starlight201.submission,
      loom094.submission,
      camera140.submission,
      bridge102.submission,
      exp090.submission,
      exp100.submission,
    ],
    revocationsAdd: [demoRevocationRule],
    featuredIds: [
      'atelier.amber-folio',
      'chronicle.starlight-prologue',
      'loom.ink-codec',
      'stagecraft.camera-rig',
      'studio.desktop-bridge',
      'expedition.complete-edition',
    ],
    keys,
    now,
    mergeCommit: 'b'.repeat(40),
    existingFiles: wave1.files,
  });

  await writeDistTree(rootDir, wave2.files);

  return {
    outDir: rootDir,
    v1Dir: join(rootDir, 'v1'),
    rootDocument,
    keys,
    nextLedger: wave2.nextLedger,
    liveWatermark: {
      catalogSequence: wave2.nextLedger.catalogSequence,
      revocationSequence: wave2.nextLedger.revocationSequence,
      headSha256: wave2.headSha256,
      revocationSha256: wave2.revocationSha256,
    },
    files: wave2.files,
    sampleSubmission: starlight201.submission,
    sampleProposal: starlight201.proposal,
    signExtraRevocation: async (rule) => {
      const signNow = Math.max(now + 1000, Math.floor(Date.now() / 1000) * 1000);
      const fast = await buildFastRevocation({
        previousLedger: wave2.nextLedger,
        liveWatermark: {
          catalogSequence: wave2.nextLedger.catalogSequence,
          revocationSequence: wave2.nextLedger.revocationSequence,
          headSha256: wave2.headSha256,
          revocationSha256: wave2.revocationSha256,
        },
        rootDocument,
        revocationsAdd: [rule],
        revocationKey: keys.revocation,
        now: signNow,
        existingFiles: wave2.files,
      });
      return {
        signedRevocationList: fast.signedRevocationList,
        bytes: fast.files.get('v1/revocations.json'),
        nextLedger: fast.nextLedger,
      };
    },
    verifyHelper: nodeVerifyFallback,
  };
}

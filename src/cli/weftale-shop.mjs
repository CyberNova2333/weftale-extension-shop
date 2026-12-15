#!/usr/bin/env node
/**
 * weftale-shop：Weftale 扩展商店统一 CLI（开发者与维护者工具）。
 * 默认提供安全的后量子默认配置（ML-DSA-65 日常 / SLH-DSA-SHA2-192s 离线根）；
 * 严禁使用 RSA、ECC 或静默降级，所有输出均经协议校验与规范 JCS 序列化。
 */
import { constants, existsSync } from 'node:fs';
import { open, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DOCUMENT_KINDS, JSON_LIMITS, RegistryError,
  acceptCatalogHead, acceptRevocationList, canonicalize,
  parseStrictJSON, sha256, validateDocument, verifyManifest,
  verifyProposal, verifyReference, verifyRoot, verifySignature,
} from '../protocol/index.mjs';
import { fail } from '../protocol/errors.mjs';
import { verifyRecoveryBaseline } from '../state/recovery.mjs';
import {
  assertOutsideRepo, generateKeyFile, loadPrivateKey, nodeVerifyFallback,
  publicKeyDescriptor, runSelfTest, sha256Digest, signRegistryBody,
} from './crypto.mjs';
import { inspectWeftaleZip } from './pack-inspect.mjs';
import { DEFAULT_SHOP_REPO, deriveSubmissionTarget } from './submission-path.mjs';
import { submitSubmission } from './submit.mjs';

const HELP = [
  '用法：weftale-shop <子命令> [选项]',
  '',
  '子命令：',
  '  keygen        生成后量子私钥（默认 ML-DSA-65；--root 使用 SLH-DSA-SHA2-192s）',
  '  inspect-zip   解包取证 Weftale 扩展 ZIP，输出结构与单元摘要',
  '  propose       从已打包 ZIP 生成规范 JCS ReleaseProposal 提交单',
  '  yank          生成开发者签名的 YankRequest 撤架提交单',
  '  submit        免克隆通过 GitHub API 上传单文件提单并发起 Pull Request',
  '  verify        校验规范 JSON 或执行 --self-test 标准向量与密码自检',
  '  root init     用离线 SLH-DSA 根密钥签发首版 Root v1',
  '  root rotate   连续换根（支持 --dry-run 演练与 --recovery-revocations）',
  '',
  '环境变量：',
  '  WEFTALE_SHOP_KEY_PASSPHRASE   用于加解密 PKCS#8 PEM 私钥文件的口令',
  '  GH_TOKEN / GITHUB_TOKEN       submit 使用的 GitHub 令牌（未设时自动读取 gh auth login）',
].join('\n');

function detectGitRoot(startDir) {
  let current = resolve(startDir);
  for (;;) {
    if (existsSync(join(current, '.git'))) {
      return current;
    }
    const parent = dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
}

function detectSourceRepoRoot() {
  const candidate = resolve(fileURLToPath(new URL('../..', import.meta.url)));
  if (
    existsSync(join(candidate, 'src', 'cli', 'weftale-shop.mjs')) &&
    existsSync(join(candidate, 'package.json'))
  ) {
    return candidate;
  }
  return undefined;
}

function enforceOutsideGitOrSourceRepo(outPath, allowInsideRepo) {
  if (allowInsideRepo) return undefined;
  const resolved = resolve(outPath);
  const gitRoot = detectGitRoot(dirname(resolved));
  if (gitRoot) {
    assertOutsideRepo(resolved, gitRoot);
  }
  const sourceRoot = detectSourceRepoRoot();
  if (sourceRoot) {
    assertOutsideRepo(resolved, sourceRoot);
  }
  return gitRoot ?? sourceRoot;
}

function utcIso(ms) {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function parseUtcSeconds(text, label = '--now') {
  if (typeof text !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(text)) {
    fail('CLI_USAGE', `${label} 必须是 UTC 整秒时间（YYYY-MM-DDTHH:mm:ssZ）`);
  }
  const ms = Date.parse(text);
  if (!Number.isSafeInteger(ms) || ms < 0 || utcIso(ms) !== text) {
    fail('CLI_USAGE', `${label} 不是有效的日历时刻`);
  }
  return ms;
}

async function readBoundedFile(filePath, maxBytes = 256 * 1024 * 1024) {
  let handle;
  try {
    handle = await open(resolve(filePath), constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    const stat = await handle.stat();
    if (!stat.isFile()) fail('FILE_READ', `输入必须是普通文件：${filePath}`);
    if (stat.size > maxBytes) fail('SIZE_LIMIT', `输入文件超出字节预算 (${maxBytes} bytes)：${filePath}`);
    const chunks = [];
    let total = 0;
    for (;;) {
      const buf = Buffer.allocUnsafe(Math.min(65536, maxBytes - total + 1));
      const { bytesRead } = await handle.read(buf, 0, buf.length, null);
      if (bytesRead === 0) break;
      total += bytesRead;
      if (total > maxBytes) fail('SIZE_LIMIT', `读取中文件超出字节预算：${filePath}`);
      chunks.push(buf.subarray(0, bytesRead));
    }
    return new Uint8Array(Buffer.concat(chunks, total));
  } catch (err) {
    if (err instanceof RegistryError) throw err;
    fail('FILE_READ', `无法读取文件：${filePath}`);
  } finally {
    if (handle) await handle.close();
  }
}

function parseCliFlags(args, spec) {
  const out = { _: [] };
  const multi = new Set(spec.multi ?? []);
  const bools = new Set(spec.bools ?? []);
  const values = new Set(spec.values ?? []);
  const seen = new Set();

  for (let i = 0; i < args.length; i++) {
    const token = args[i];
    if (token === '--') {
      out._.push(...args.slice(i + 1));
      break;
    }
    if (!token.startsWith('-')) {
      out._.push(token);
      continue;
    }
    if (bools.has(token)) {
      if (seen.has(token)) fail('CLI_USAGE', `选项不能重复：${token}`);
      seen.add(token);
      out[token.slice(2)] = true;
    } else if (values.has(token) || multi.has(token)) {
      if (values.has(token) && seen.has(token)) fail('CLI_USAGE', `选项不能重复：${token}`);
      seen.add(token);
      const val = args[++i];
      if (val === undefined || val.startsWith('--')) fail('CLI_USAGE', `选项缺少值：${token}`);
      const key = token.slice(2);
      if (multi.has(token)) {
        out[key] ??= [];
        out[key].push(val);
      } else {
        out[key] = val;
      }
    } else {
      fail('CLI_USAGE', `未知选项：${token}`);
    }
  }
  return out;
}

function passphrase() {
  return process.env.WEFTALE_SHOP_KEY_PASSPHRASE;
}

function splitList(raw) {
  if (!raw) return [];
  return raw.split(',').map(s => s.trim()).filter(Boolean);
}

async function readPubDescriptor(inputPath) {
  const bytes = await readBoundedFile(inputPath, 64 * 1024);
  const parsed = parseStrictJSON(bytes, { maxBytes: 64 * 1024 });
  const desc = parsed && parsed.publicKey && typeof parsed.publicKey === 'object' && !Array.isArray(parsed.publicKey)
    ? parsed.publicKey
    : parsed;
  if (!desc || typeof desc !== 'object' || typeof desc.keyId !== 'string' || typeof desc.alg !== 'string' || typeof desc.publicKey !== 'string') {
    fail('CLI_USAGE', `公钥描述符文件格式无效：${inputPath}`);
  }
  return desc;
}

async function cmdKeygen(args) {
  const opts = parseCliFlags(args, {
    bools: ['--root', '--allow-inside-repo'],
    values: ['--alg', '--out'],
  });
  let algorithm = opts.alg ?? (opts.root ? 'slh-dsa-sha2-192s' : 'ml-dsa-65');
  if (opts.root && opts.alg && opts.alg !== 'slh-dsa-sha2-192s') {
    fail('CLI_USAGE', '--root 仅可搭配 slh-dsa-sha2-192s');
  }
  const allowInside = Boolean(opts['allow-inside-repo']);
  const protectedRoot = opts.out ? enforceOutsideGitOrSourceRepo(opts.out, allowInside) : undefined;
  const result = generateKeyFile({
    algorithm,
    outPath: opts.out,
    passphrase: passphrase(),
    repoRoot: protectedRoot,
    allowInsideRepo: allowInside,
  });
  return {
    ok: true,
    outPath: result.outPath,
    encrypted: result.encrypted,
    publicKey: result.descriptor,
  };
}

async function cmdInspectZip(args) {
  const opts = parseCliFlags(args, { values: ['--environments'] });
  if (opts._.length !== 1) fail('CLI_USAGE', 'inspect-zip 需要恰好一个 ZIP 路径参数');
  const environments = opts.environments ? splitList(opts.environments) : ['browser'];
  const zipBytes = await readBoundedFile(opts._[0]);
  const summary = inspectWeftaleZip(zipBytes, { environments });
  return { ok: true, ...summary };
}

async function cmdPropose(args) {
  const opts = parseCliFlags(args, {
    values: [
      '--key', '--publisher-name', '--category', '--license', '--host-range',
      '--environments', '--repo', '--commit', '--prebuilt-url', '--recipe',
      '--lockfile-sha256', '--name', '--summary', '--tags', '--out',
    ],
    multi: ['--dependency'],
  });
  if (opts._.length !== 1) fail('CLI_USAGE', 'propose 需要恰好一个 ZIP 路径参数');
  for (const req of ['key', 'publisher-name', 'category', 'license', 'host-range', 'environments', 'repo', 'commit']) {
    if (!opts[req]) fail('CLI_USAGE', `propose 缺少必需选项 --${req}`);
  }
  const hasPrebuilt = opts['prebuilt-url'] !== undefined;
  const hasBuild = opts.recipe !== undefined || opts['lockfile-sha256'] !== undefined;
  if (hasPrebuilt === hasBuild || (hasBuild && (!opts.recipe || !opts['lockfile-sha256']))) {
    fail('CLI_USAGE', '来源须为 --prebuilt-url 或 (--recipe 与 --lockfile-sha256) 二选一');
  }

  const privateKey = loadPrivateKey(opts.key, passphrase());
  if (privateKey.asymmetricKeyType !== 'ml-dsa-65') {
    fail('ROLE_ALGORITHM_MISMATCH', '发布者提案签名必须使用 ml-dsa-65 密钥');
  }
  const publisherDescriptor = publicKeyDescriptor(privateKey);
  const environments = splitList(opts.environments);
  const zipBytes = await readBoundedFile(opts._[0]);
  const inspected = inspectWeftaleZip(zipBytes, {
    environments,
    expectedPublisherKeyId: publisherDescriptor.keyId,
  });

  const dependencies = [];
  for (const depPath of opts.dependency ?? []) {
    const depBytes = await readBoundedFile(depPath, 1024 * 1024);
    dependencies.push(parseStrictJSON(depBytes, { maxBytes: 1024 * 1024 }));
  }

  const zipHex = inspected.zipSha256.slice(7);
  const source = hasPrebuilt
    ? { mode: 'prebuilt', repository: opts.repo, commit: opts.commit, url: opts['prebuilt-url'] }
    : { mode: 'build', repository: opts.repo, commit: opts.commit, recipeId: opts.recipe, lockfileSha256: opts['lockfile-sha256'] };

  const body = {
    schema: 1,
    registry: 'weftale.official',
    type: 'manifest',
    id: inspected.packageId,
    version: inspected.packageVersion,
    kind: inspected.packageKind,
    name: opts.name ?? inspected.packageName,
    summary: opts.summary ?? '',
    category: opts.category,
    tags: opts.tags ? splitList(opts.tags) : [],
    license: opts.license,
    publisher: { name: opts['publisher-name'], key: publisherDescriptor },
    hostRange: opts['host-range'],
    environments,
    units: inspected.units,
    dependencies,
    artifact: {
      url: `/v1/blobs/sha256/${zipHex}.zip`,
      mediaType: 'application/zip',
      bytes: inspected.zipBytes,
      sha256: inspected.zipSha256,
    },
    source,
  };

  const sig = signRegistryBody(body, 'publisher', privateKey);
  const submission = {
    action: 'publish',
    proposal: { signed: body, signatures: [sig] },
  };
  validateDocument(submission, { kind: 'submission' });
  await verifyProposal(submission.proposal, { fallback: nodeVerifyFallback });

  const canonical = canonicalize(submission);
  const proposalSha256 = sha256Digest(Buffer.from(canonicalize(submission.proposal), 'utf8'));
  const submissionSha256 = sha256Digest(Buffer.from(canonical, 'utf8'));
  const suggestedPath = deriveSubmissionTarget(submission, { hashHex: submissionSha256.slice(7) }).targetPath;
  if (opts.out) {
    const outPath = resolve(opts.out);
    await writeFile(outPath, canonical, 'utf8');
    return {
      ok: true,
      outPath,
      suggestedPath,
      id: body.id,
      version: body.version,
      zipSha256: body.artifact.sha256,
      proposalSha256,
      publisherKeyId: publisherDescriptor.keyId,
      codeFindings: inspected.codeFindings,
    };
  }
  return submission;
}

async function cmdYank(args) {
  const opts = parseCliFlags(args, { values: ['--versions', '--reason', '--key', '--out'] });
  if (opts._.length !== 1) fail('CLI_USAGE', 'yank 需要恰好一个扩展 ID 参数');
  for (const req of ['versions', 'reason', 'key']) {
    if (!opts[req]) fail('CLI_USAGE', `yank 缺少必需选项 --${req}`);
  }
  const privateKey = loadPrivateKey(opts.key, passphrase());
  if (privateKey.asymmetricKeyType !== 'ml-dsa-65') {
    fail('ROLE_ALGORITHM_MISMATCH', '撤架请求签名必须使用 ml-dsa-65 密钥');
  }
  const pub = publicKeyDescriptor(privateKey);
  const body = {
    schema: 1,
    registry: 'weftale.official',
    type: 'yank',
    id: opts._[0],
    versions: splitList(opts.versions),
    reason: opts.reason,
  };
  const sig = signRegistryBody(body, 'publisher', privateKey);
  const submission = {
    action: 'yank',
    request: { signed: body, signatures: [sig] },
  };
  validateDocument(submission, { kind: 'submission' });
  await verifySignature(body, sig, pub, { fallback: nodeVerifyFallback });

  if (opts.out) {
    const outPath = resolve(opts.out);
    const canonical = canonicalize(submission);
    const submissionSha256 = sha256Digest(Buffer.from(canonical, 'utf8'));
    const suggestedPath = deriveSubmissionTarget(submission, { hashHex: submissionSha256.slice(7) }).targetPath;
    await writeFile(outPath, canonical, 'utf8');
    return { ok: true, outPath, suggestedPath, id: body.id, versions: body.versions, publisherKeyId: pub.keyId };
  }
  return submission;
}

async function cmdSubmit(args) {
  const opts = parseCliFlags(args, {
    bools: ['--dry-run', '--direct'],
    values: ['--repo', '--base', '--request-id', '--branch', '--title', '--api-base'],
  });
  if (opts._.length !== 1) fail('CLI_USAGE', 'submit 需要恰好一个提单 JSON 文件路径参数');
  const submissionBytes = await readBoundedFile(opts._[0], JSON_LIMITS.maxBytes);
  return submitSubmission({
    submissionBytes,
    repo: opts.repo ?? DEFAULT_SHOP_REPO,
    base: opts.base ?? 'main',
    requestId: opts['request-id'],
    branch: opts.branch,
    title: opts.title,
    direct: Boolean(opts.direct),
    dryRun: Boolean(opts['dry-run']),
    apiBaseUrl: opts['api-base'],
  });
}

function inferredKind(document) {
  if (Object.hasOwn(document, 'action')) return 'submission';
  if (Object.hasOwn(document, 'signed')) {
    if (document.signed.type === 'manifest' && document.signatures.length === 1) return 'proposal';
    return document.signed.type;
  }
  return document.type ?? 'install-receipt';
}

async function cmdVerify(args) {
  const opts = parseCliFlags(args, {
    bools: ['--self-test', '--verify', '--allow-node-pq'],
    values: ['--kind', '--trusted-root', '--trusted-root-sha256', '--previous', '--now'],
    multi: ['--retired-approvals'],
  });
  if (opts['self-test']) {
    if (opts._.length > 0 || opts.verify) fail('CLI_USAGE', '--self-test 不接受额外文件参数');
    return runSelfTest();
  }
  if (opts._.length !== 1) fail('CLI_USAGE', 'verify 需要指定待检查文件（或 --self-test）');
  if (opts.kind !== undefined && !DOCUMENT_KINDS.includes(opts.kind)) {
    fail('CLI_USAGE', `未知对象类型：${opts.kind}`);
  }
  const hasRoot = opts['trusted-root'] !== undefined || opts['trusted-root-sha256'] !== undefined;
  if (hasRoot && (!opts['trusted-root'] || !opts['trusted-root-sha256'])) {
    fail('CLI_USAGE', '可信根路径与独立指纹必须同时提供');
  }
  if (!opts.verify && (hasRoot || opts.previous || opts.now || opts['retired-approvals']?.length || opts['allow-node-pq'])) {
    fail('CLI_USAGE', '验签选项必须配合 --verify');
  }

  const data = await readBoundedFile(opts._[0], JSON_LIMITS.maxBytes);
  const document = parseStrictJSON(data, { canonical: true });
  validateDocument(document, { kind: opts.kind });
  const kind = opts.kind ?? inferredKind(document);

  if (!opts.verify) {
    return {
      ok: true,
      kind,
      checks: ['canonical-json', 'structure'],
      signatureStatus: 'not-checked',
      bytes: data.length,
      sha256: await sha256(data),
    };
  }
  if (!['proposal', 'manifest', 'root', 'catalog-head', 'revocation-list'].includes(kind)) {
    fail('CLI_USAGE', `类型 ${kind} 不支持 --verify`);
  }
  if (kind === 'proposal' && hasRoot) fail('CLI_USAGE', '提案仅校验自带开发者公钥，不需要可信根');
  if (kind !== 'proposal' && !hasRoot) fail('CLI_USAGE', '该类型验签必须提供 --trusted-root 与 --trusted-root-sha256');

  const now = opts.now ? parseUtcSeconds(opts.now, '--now') : Date.now();
  const verification = {
    now,
    ...(opts['allow-node-pq'] ? { fallback: nodeVerifyFallback } : {}),
  };
  if (hasRoot) {
    const rootData = await readBoundedFile(opts['trusted-root'], 256 * 1024);
    await verifyReference(rootData, { sha256: opts['trusted-root-sha256'], bytes: rootData.length }, { maxBytes: 256 * 1024 });
    verification.trustedRoot = parseStrictJSON(rootData, { canonical: true, maxBytes: 256 * 1024 });
    validateDocument(verification.trustedRoot, { kind: 'root' });
  }
  if (opts.previous) {
    verification.previous = await readBoundedFile(opts.previous, kind === 'catalog-head' ? 32 * 1024 : JSON_LIMITS.maxBytes);
  }
  if (opts['retired-approvals']?.length) {
    verification.retiredApprovals = [];
    for (const p of opts['retired-approvals']) {
      verification.retiredApprovals.push(await readBoundedFile(p, JSON_LIMITS.maxBytes));
    }
  }

  const verifyFn = {
    proposal: verifyProposal,
    manifest: verifyManifest,
    root: verifyRoot,
    'catalog-head': acceptCatalogHead,
    'revocation-list': acceptRevocationList,
  }[kind];
  const result = await verifyFn(data, verification);
  return {
    ok: true,
    kind,
    checks: ['canonical-json', 'structure', 'signature'],
    signatureStatus: kind === 'proposal' ? 'publisher-key-only' : 'root-authorized',
    usedNodeFallback: Boolean(opts['allow-node-pq']),
    bytes: result.bytes,
    sha256: result.sha256,
    ...(result.watermark ? { candidateWatermark: result.watermark } : {}),
    ...(result.transition ? { transition: result.transition, recoveryRequired: result.recoveryRequired } : {}),
  };
}

async function cmdRootInit(args) {
  const opts = parseCliFlags(args, {
    values: [
      '--root-keys', '--root-pubs', '--threshold', '--release-pub',
      '--catalog-pub', '--revocation-pub', '--days', '--now',
      '--min-catalog-seq', '--min-revocation-seq', '--out',
    ],
  });
  for (const req of ['root-keys', 'threshold', 'release-pub', 'catalog-pub', 'revocation-pub', 'days', 'out']) {
    if (!opts[req]) fail('CLI_USAGE', `root init 缺少必需选项 --${req}`);
  }
  const threshold = Number(opts.threshold);
  const days = Number(opts.days);
  const minCatalogSequence = opts['min-catalog-seq'] !== undefined ? Number(opts['min-catalog-seq']) : 1;
  const minRevocationSequence = opts['min-revocation-seq'] !== undefined ? Number(opts['min-revocation-seq']) : 1;
  if (!Number.isSafeInteger(threshold) || threshold < 1) fail('CLI_USAGE', '--threshold 须为正整数');
  if (!Number.isSafeInteger(days) || days < 1) fail('CLI_USAGE', '--days 须为正整数');

  const signers = splitList(opts['root-keys']).map(p => loadPrivateKey(p, passphrase()));
  for (const k of signers) {
    if (k.asymmetricKeyType !== 'slh-dsa-sha2-192s') fail('ROLE_ALGORITHM_MISMATCH', '根签名密钥必须为 slh-dsa-sha2-192s');
  }
  const rootPubs = opts['root-pubs']
    ? await Promise.all(splitList(opts['root-pubs']).map(readPubDescriptor))
    : signers.map(publicKeyDescriptor);
  const releasePub = await readPubDescriptor(opts['release-pub']);
  const catalogPub = await readPubDescriptor(opts['catalog-pub']);
  const revocationPub = await readPubDescriptor(opts['revocation-pub']);

  const nowMs = opts.now ? parseUtcSeconds(opts.now, '--now') : Math.floor(Date.now() / 1000) * 1000;
  const expiresMs = nowMs + days * 86400 * 1000;
  const body = {
    schema: 1,
    registry: 'weftale.official',
    type: 'root',
    version: 1,
    issuedAt: utcIso(nowMs),
    expiresAt: utcIso(expiresMs),
    keys: [...rootPubs, releasePub, catalogPub, revocationPub],
    roles: {
      root: { threshold, keyIds: rootPubs.map(k => k.keyId) },
      release: { threshold: 1, keyIds: [releasePub.keyId] },
      catalog: { threshold: 1, keyIds: [catalogPub.keyId] },
      revocation: { threshold: 1, keyIds: [revocationPub.keyId] },
    },
    retiredReleaseKeys: [],
    minCatalogSequence,
    minRevocationSequence,
  };

  const uniqueSigners = new Map();
  for (const k of signers) uniqueSigners.set(publicKeyDescriptor(k).keyId, k);
  const signatures = [...uniqueSigners.values()].map(k => signRegistryBody(body, 'root', k));
  const rootDoc = { signed: body, signatures };

  validateDocument(rootDoc, { kind: 'root' });
  const verified = await verifyRoot(rootDoc, { trustedRoot: rootDoc, now: nowMs, fallback: nodeVerifyFallback });
  const outPath = resolve(opts.out);
  await writeFile(outPath, canonicalize(rootDoc), 'utf8');
  return { ok: true, outPath, version: 1, sha256: verified.sha256, bytes: verified.bytes };
}

async function cmdRootRotate(args) {
  const opts = parseCliFlags(args, {
    bools: ['--dry-run'],
    values: [
      '--previous-root', '--sign-keys', '--root-pubs', '--threshold',
      '--release-pub', '--catalog-pub', '--revocation-pub', '--days',
      '--min-catalog-seq', '--min-revocation-seq', '--recovery-revocations',
      '--retired-release-keys', '--now', '--out',
    ],
  });
  for (const req of ['previous-root', 'sign-keys', 'root-pubs', 'threshold', 'release-pub', 'catalog-pub', 'revocation-pub', 'days']) {
    if (!opts[req]) fail('CLI_USAGE', `root rotate 缺少必需选项 --${req}`);
  }
  if (!opts['dry-run'] && !opts.out) fail('CLI_USAGE', 'root rotate 非演练模式必须指定 --out');

  const threshold = Number(opts.threshold);
  const days = Number(opts.days);
  if (!Number.isSafeInteger(threshold) || threshold < 1) fail('CLI_USAGE', '--threshold 须为正整数');
  if (!Number.isSafeInteger(days) || days < 1) fail('CLI_USAGE', '--days 须为正整数');

  const prevBytes = await readBoundedFile(opts['previous-root'], 256 * 1024);
  const prevRoot = parseStrictJSON(prevBytes, { canonical: true, maxBytes: 256 * 1024 });
  validateDocument(prevRoot, { kind: 'root' });

  const signers = splitList(opts['sign-keys']).map(p => loadPrivateKey(p, passphrase()));
  for (const k of signers) {
    if (k.asymmetricKeyType !== 'slh-dsa-sha2-192s') fail('ROLE_ALGORITHM_MISMATCH', '根轮换签名密钥必须为 slh-dsa-sha2-192s');
  }
  const rootPubs = await Promise.all(splitList(opts['root-pubs']).map(readPubDescriptor));
  const releasePub = await readPubDescriptor(opts['release-pub']);
  const catalogPub = await readPubDescriptor(opts['catalog-pub']);
  const revocationPub = await readPubDescriptor(opts['revocation-pub']);

  const nextVersion = prevRoot.signed.version + 1;
  const minCatalogSequence = opts['min-catalog-seq'] !== undefined
    ? Number(opts['min-catalog-seq'])
    : prevRoot.signed.minCatalogSequence;
  const minRevocationSequence = opts['min-revocation-seq'] !== undefined
    ? Number(opts['min-revocation-seq'])
    : prevRoot.signed.minRevocationSequence;

  let retiredReleaseKeys = prevRoot.signed.retiredReleaseKeys;
  if (opts['retired-release-keys']) {
    const rawRetired = await readBoundedFile(opts['retired-release-keys'], 1024 * 1024);
    retiredReleaseKeys = parseStrictJSON(rawRetired, { maxBytes: 1024 * 1024 });
  }

  let recoveryRef;
  let recoveryBaselineDoc;
  if (opts['recovery-revocations']) {
    const revBytes = await readBoundedFile(opts['recovery-revocations'], JSON_LIMITS.maxBytes);
    recoveryBaselineDoc = parseStrictJSON(revBytes, { canonical: true });
    validateDocument(recoveryBaselineDoc, { kind: 'revocation-list' });
    recoveryRef = { sha256: sha256Digest(revBytes), bytes: revBytes.length };
  }

  const nowMs = opts.now ? parseUtcSeconds(opts.now, '--now') : Math.floor(Date.now() / 1000) * 1000;
  const body = {
    schema: 1,
    registry: 'weftale.official',
    type: 'root',
    version: nextVersion,
    issuedAt: utcIso(nowMs),
    expiresAt: utcIso(nowMs + days * 86400 * 1000),
    keys: [...rootPubs, releasePub, catalogPub, revocationPub],
    roles: {
      root: { threshold, keyIds: rootPubs.map(k => k.keyId) },
      release: { threshold: 1, keyIds: [releasePub.keyId] },
      catalog: { threshold: 1, keyIds: [catalogPub.keyId] },
      revocation: { threshold: 1, keyIds: [revocationPub.keyId] },
    },
    retiredReleaseKeys,
    minCatalogSequence,
    minRevocationSequence,
    ...(recoveryRef ? { recoveryRevocations: recoveryRef } : {}),
  };

  const uniqueSigners = new Map();
  for (const k of signers) uniqueSigners.set(publicKeyDescriptor(k).keyId, k);
  const signatures = [...uniqueSigners.values()].map(k => signRegistryBody(body, 'root', k));
  const nextRoot = { signed: body, signatures };

  validateDocument(nextRoot, { kind: 'root' });
  const verified = await verifyRoot(nextRoot, {
    trustedRoot: prevRoot,
    now: nowMs,
    allowExpiredIntermediate: true,
    fallback: nodeVerifyFallback,
  });
  if (recoveryBaselineDoc) {
    await verifyRecoveryBaseline(recoveryBaselineDoc, {
      trustedRoot: nextRoot,
      expectedReference: recoveryRef,
      expectedSequence: minRevocationSequence,
      now: nowMs,
      fallback: nodeVerifyFallback,
    });
  }

  if (opts['dry-run']) {
    return {
      ok: true,
      dryRun: true,
      version: nextVersion,
      transition: verified.transition,
      recoveryRequired: verified.recoveryRequired,
      sha256: verified.sha256,
      bytes: verified.bytes,
    };
  }
  const outPath = resolve(opts.out);
  await writeFile(outPath, canonicalize(nextRoot), 'utf8');
  return {
    ok: true,
    outPath,
    version: nextVersion,
    transition: verified.transition,
    recoveryRequired: verified.recoveryRequired,
    sha256: verified.sha256,
    bytes: verified.bytes,
  };
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
    process.stdout.write(HELP + '\n');
    return;
  }
  const [cmd, ...rest] = args;
  let result;
  if (cmd === 'keygen') result = await cmdKeygen(rest);
  else if (cmd === 'inspect-zip') result = await cmdInspectZip(rest);
  else if (cmd === 'propose') result = await cmdPropose(rest);
  else if (cmd === 'yank') result = await cmdYank(rest);
  else if (cmd === 'submit') result = await cmdSubmit(rest);
  else if (cmd === 'verify') result = await cmdVerify(rest);
  else if (cmd === 'root') {
    const [sub, ...subRest] = rest;
    if (sub === 'init') result = await cmdRootInit(subRest);
    else if (sub === 'rotate') result = await cmdRootRotate(subRest);
    else fail('CLI_USAGE', `未知 root 子命令：${sub ?? '(空)'}`);
  } else {
    fail('CLI_USAGE', `未知子命令：${cmd}`);
  }
  const serialized = result && typeof result === 'object' && !Object.hasOwn(result, 'ok') && Object.hasOwn(result, 'action')
    ? canonicalize(result)
    : JSON.stringify(result, null, 2);
  process.stdout.write(serialized + '\n');
}

main().catch(err => {
  const safe = err instanceof RegistryError
    ? err
    : new RegistryError('INTERNAL_ERROR', String(err?.message ?? err));
  process.stderr.write(JSON.stringify({
    ok: false,
    error: { code: safe.code, message: safe.message, path: safe.path },
  }) + '\n');
  process.exitCode = 1;
});

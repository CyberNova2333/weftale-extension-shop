#!/usr/bin/env node
/**
 * GitHub Actions 控制面分作业入口：配合 Protected Environments 隔离不同在线签名私钥。
 * 支持：stage-submissions、sign-release、archive-extensions、fetch-state、
 *       sign-revocation、sign-catalog、merge-site、archive-ledger。
 */
import { createPrivateKey } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';
import {
  RegistryError, acceptCatalogHead, acceptRevocationList, canonicalize,
  parseStrictJSON, validateDocument, verifyManifest,
} from '../../src/protocol/index.mjs';
import { fail } from '../../src/protocol/errors.mjs';
import { nodeVerifyFallback, requireAllowedAlgorithm, sha256Digest, signRegistryBody } from '../../src/cli/crypto.mjs';
import {
  buildCatalogRelease, buildFastRevocation, readDistTree, verifyPreservationGate, writeDistTree,
} from './catalog-builder.mjs';
import { compareLedgerReleaseTags } from './release-naming.mjs';
import { ensurePluginReleaseAndUploadAsset, uploadLedgerAssets } from './github-release.mjs';
import { loadAdmissionPolicy, runPrCheck } from './pr-validate.mjs';

const REPO_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));

function loadEnvKey(varName, expectedRole) {
  const pem = process.env[varName];
  if (!pem) fail('KEY_REQUIRED', `缺少受保护环境私钥变量：${varName}`);
  const key = createPrivateKey({
    key: pem,
    format: 'pem',
    ...(process.env.WEFTALE_SHOP_KEY_PASSPHRASE ? { passphrase: process.env.WEFTALE_SHOP_KEY_PASSPHRASE } : {}),
  });
  requireAllowedAlgorithm(key.asymmetricKeyType);
  if (expectedRole && key.asymmetricKeyType !== 'ml-dsa-65') {
    fail('ROLE_ALGORITHM_MISMATCH', `${expectedRole} 环境私钥必须为 ml-dsa-65`);
  }
  return key;
}

function parseArgs(argv) {
  const cmd = argv[0];
  const opts = { _: [] };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const v = argv[++i];
      if (v === undefined) fail('CLI_USAGE', `选项缺少参数值：${a}`);
      opts[a.slice(2)] = v;
    } else {
      opts._.push(a);
    }
  }
  return { cmd, opts };
}

function isSafeSiteRelativePath(relPath) {
  if (typeof relPath !== 'string' || !relPath || relPath.startsWith('/') || relPath.includes('\\')) {
    return false;
  }
  const segs = relPath.split('/');
  if (segs.some(s => !s || s === '.' || s === '..')) return false;
  if (relPath === 'v1' || relPath.startsWith('v1/')) return false;
  return true;
}

/**
 * 将非 v1/ 的静态前端产物打包为确定性 gzip JSON 资产，供快速吊销与续签流水线原子还原。
 */
export function packSiteBundle(siteFilesMap) {
  const entries = [];
  const sortedPaths = [...siteFilesMap.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  for (const rel of sortedPaths) {
    if (!isSafeSiteRelativePath(rel)) {
      fail('SITE_BUNDLE_INVALID_PATH', `前端产物不得包含危险路径或覆盖 /v1/：${rel}`);
    }
    const bytes = siteFilesMap.get(rel);
    entries.push({
      path: rel,
      base64: Buffer.from(bytes).toString('base64'),
    });
  }
  const jsonText = JSON.stringify({ schema: 1, files: entries });
  const gzBytes = new Uint8Array(gzipSync(Buffer.from(jsonText, 'utf8'), { level: 9, mtime: 0 }));
  const digest = sha256Digest(gzBytes);
  const assetName = `site-bundle-${digest.slice(7)}.json.gz`;
  return {
    bytes: gzBytes,
    meta: {
      assetName,
      sha256: digest,
      bytes: gzBytes.length,
    },
  };
}

/**
 * 校验并解包月度账本中的前端构建产物映射。
 */
export function unpackSiteBundle(gzBytes, expectedMeta) {
  const view = gzBytes instanceof Uint8Array ? gzBytes : new Uint8Array(gzBytes);
  if (expectedMeta) {
    if (view.length !== expectedMeta.bytes || sha256Digest(view) !== expectedMeta.sha256) {
      fail('SITE_BUNDLE_HASH_MISMATCH', '月度账本中还原的前端构建包与记录摘要不一致');
    }
  }
  const text = gunzipSync(Buffer.from(view)).toString('utf8');
  const parsed = JSON.parse(text);
  if (!parsed || parsed.schema !== 1 || !Array.isArray(parsed.files)) {
    fail('SITE_BUNDLE_INVALID', '前端构建包结构无效');
  }
  const out = new Map();
  for (const item of parsed.files) {
    if (!item || typeof item.base64 !== 'string' || !isSafeSiteRelativePath(item.path)) {
      fail('SITE_BUNDLE_INVALID_PATH', `前端构建包内含非法路径：${item?.path}`);
    }
    out.set(item.path, new Uint8Array(Buffer.from(item.base64, 'base64')));
  }
  return out;
}

/**
 * 将 Astro 静态输出合并到已有 dist/（保留全部 v1/ 对象并核对只增不可变门禁）。
 */
export async function mergeSiteIntoDist({ workDir, siteDistDir }) {
  const work = resolve(workDir);
  const distDir = join(work, 'dist');
  const existingFiles = await readDistTree(distDir);
  const siteFiles = await readDistTree(resolve(siteDistDir));

  // 先提取既有全部 v1/ 文件，并拒绝 siteDistDir 中的任何 v1/ 冲突文件
  const merged = new Map();
  for (const [k, v] of existingFiles.entries()) {
    if (k === 'v1' || k.startsWith('v1/')) {
      merged.set(k, v);
    }
  }

  const bundleInput = new Map();
  for (const [k, v] of siteFiles.entries()) {
    const clean = k.replaceAll('\\', '/').replace(/^\/+/, '');
    if (clean === 'v1' || clean.startsWith('v1/')) {
      fail('SITE_DIST_CONFLICT', `Astro 前端输出不允许写入保留前缀 v1/：${clean}`);
    }
    if (!isSafeSiteRelativePath(clean)) {
      fail('SITE_BUNDLE_INVALID_PATH', `前端输出含危险路径：${clean}`);
    }
    merged.set(clean, v);
    bundleInput.set(clean, v);
  }

  // 强制写入自定义域 CNAME、.nojekyll 与 robots.txt（确保 _astro/ 不被 Jekyll 忽略，且禁止 Anthropic/Claude 抓取）
  const cnameBytes = new Uint8Array(Buffer.from('shop.weftale.cbnv.me\n', 'utf8'));
  const nojekyllBytes = new Uint8Array(0);
  const robotsBytes = new Uint8Array(Buffer.from('User-agent: ClaudeBot\nDisallow: /\n\nUser-agent: Claude-SearchBot\nDisallow: /\n\nUser-agent: Claude-User\nDisallow: /\n\nUser-agent: Claude-Web\nDisallow: /\n\nUser-agent: anthropic-ai\nDisallow: /\n\nUser-agent: *\nAllow: /\n', 'utf8'));
  merged.set('CNAME', cnameBytes);
  merged.set('.nojekyll', nojekyllBytes);
  merged.set('robots.txt', robotsBytes);
  bundleInput.set('CNAME', cnameBytes);
  bundleInput.set('.nojekyll', nojekyllBytes);
  bundleInput.set('robots.txt', robotsBytes);

  const prevLedger = JSON.parse(await readFile(join(work, 'previous-ledger.json'), 'utf8'));
  const nextLedger = JSON.parse(await readFile(join(work, 'next-ledger.json'), 'utf8'));
  const liveRaw = await readFile(join(work, 'live-watermark.json'), 'utf8');
  const liveWatermark = JSON.parse(liveRaw);

  verifyPreservationGate({
    previousLedger: prevLedger,
    liveWatermark,
    nextLedger,
    nextFiles: merged,
  });

  const bundle = packSiteBundle(bundleInput);
  nextLedger.siteBundle = bundle.meta;

  await writeDistTree(distDir, merged);
  await writeFile(join(work, bundle.meta.assetName), bundle.bytes);
  await writeFile(join(work, 'next-ledger.json'), JSON.stringify(nextLedger, null, 2), 'utf8');

  return { ok: true, siteFiles: bundleInput.size, siteBundle: bundle.meta };
}

async function loadLatestRoot(repoRoot) {
  const rootsDir = resolve(repoRoot, 'trust/roots');
  let entries;
  try { entries = await readdir(rootsDir); }
  catch { fail('ROOT_MISSING', 'trust/roots 目录不存在'); }
  const versions = entries
    .map(name => /^(\d+)\.json$/.exec(name))
    .filter(Boolean)
    .map(m => Number(m[1]))
    .sort((a, b) => b - a);
  if (versions.length === 0) fail('ROOT_MISSING', 'trust/roots 中尚未配置根文件');
  const bytes = new Uint8Array(await readFile(join(rootsDir, `${versions[0]}.json`)));
  const root = parseStrictJSON(bytes, { canonical: true, maxBytes: 256 * 1024 });
  validateDocument(root, { kind: 'root' });
  return root;
}

async function stageSubmissions(opts) {
  const repoRoot = opts['repo-root'] ? resolve(opts['repo-root']) : REPO_ROOT;
  const workDir = resolve(opts['work-dir']);
  await mkdir(join(workDir, 'zips'), { recursive: true });
  const files = opts.files ? opts.files.split(',').map(s => s.trim()).filter(Boolean) : [];
  const { limits, taxonomy } = await loadAdmissionPolicy(repoRoot);
  const staged = [];

  for (const rel of files) {
    if (!rel.startsWith('submissions/')) continue;
    const ns = rel.split('/')[1];
    const ownerRaw = await readFile(resolve(repoRoot, `policy/owners/${ns}.json`), 'utf8');
    const ownerRecord = JSON.parse(ownerRaw);
    const submissionBytes = new Uint8Array(await readFile(resolve(repoRoot, rel)));
    const result = await runPrCheck({
      filePath: rel,
      submissionBytes,
      ownerRecord,
      policy: limits,
      taxonomy,
    });
    if (result.action === 'publish') {
      const zipBytes = await (await import('./pr-validate.mjs')).acquireArtifact(
        result.submission.proposal.signed.source,
        result.submission.proposal.signed.artifact,
      );
      const hex = result.submission.proposal.signed.artifact.sha256.slice(7);
      await writeFile(join(workDir, 'zips', `${hex}.zip`), zipBytes);
    }
    staged.push({ filePath: rel, action: result.action, submission: result.submission });
  }
  await writeFile(join(workDir, 'staged.json'), JSON.stringify(staged), 'utf8');
  return { ok: true, stagedCount: staged.length };
}

async function signReleaseCmd(opts) {
  const repoRoot = opts['repo-root'] ? resolve(opts['repo-root']) : REPO_ROOT;
  const workDir = resolve(opts['work-dir']);
  const releaseKey = loadEnvKey('WEFTALE_SHOP_RELEASE_KEY_PEM', 'release');
  const root = await loadLatestRoot(repoRoot);
  const staged = JSON.parse(await readFile(join(workDir, 'staged.json'), 'utf8'));
  const now = Math.floor(Date.now() / 1000) * 1000;
  const signedItems = [];

  for (const item of staged) {
    if (item.action === 'publish') {
      const proposal = item.submission.proposal;
      const releaseSig = signRegistryBody(proposal.signed, 'release', releaseKey);
      const manifest = { signed: proposal.signed, signatures: [proposal.signatures[0], releaseSig] };
      await verifyManifest(manifest, { trustedRoot: root, now, fallback: nodeVerifyFallback });
      signedItems.push({ ...item, manifest });
    } else {
      signedItems.push(item);
    }
  }
  await writeFile(join(workDir, 'signed-items.json'), JSON.stringify(signedItems), 'utf8');
  return { ok: true, signedCount: signedItems.length };
}

async function archiveExtensionsCmd(opts) {
  const workDir = resolve(opts['work-dir']);
  const repoSlug = opts.repo ?? process.env.GITHUB_REPOSITORY;
  const token = process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN;
  if (!repoSlug || !token) fail('CONFIG_MISSING', '缺少仓库标识或 GitHub 令牌');
  const signedItems = JSON.parse(await readFile(join(workDir, 'signed-items.json'), 'utf8'));
  const results = [];
  for (const item of signedItems) {
    if (item.action !== 'publish') continue;
    const art = item.manifest.signed.artifact;
    const zipPath = join(workDir, 'zips', `${art.sha256.slice(7)}.zip`);
    const zipBytes = new Uint8Array(await readFile(zipPath));
    const res = await ensurePluginReleaseAndUploadAsset({
      repoSlug,
      token,
      id: item.manifest.signed.id,
      sha256: art.sha256,
      zipBytes,
    });
    results.push(res);
  }
  await writeFile(join(workDir, 'archive-results.json'), JSON.stringify(results, null, 2), 'utf8');
  return { ok: true, uploaded: results.length };
}

async function acceptLiveWatermarkDoc(bytes, acceptFn, opts, now) {
  try {
    return await acceptFn(bytes, { ...opts, now });
  } catch (err) {
    if (err?.code !== 'METADATA_EXPIRED') throw err;
    const rootExpiresMs = Date.parse(opts.trustedRoot?.signed?.expiresAt);
    if (!Number.isFinite(rootExpiresMs) || rootExpiresMs <= now) throw err;
    const parsed = parseStrictJSON(bytes, { canonical: true });
    const issuedMs = Date.parse(parsed?.signed?.issuedAt);
    const expiresMs = Date.parse(parsed?.signed?.expiresAt);
    if (!Number.isFinite(issuedMs) || !Number.isFinite(expiresMs) || issuedMs > now || expiresMs > now || expiresMs <= issuedMs) {
      throw err;
    }
    return await acceptFn(bytes, { ...opts, now: expiresMs - 1 });
  }
}

function parseNextLinkHeader(linkHeader) {
  if (typeof linkHeader !== 'string' || !linkHeader) return null;
  for (const part of linkHeader.split(',')) {
    const match = /<([^>]+)>;\s*rel="next"/i.exec(part.trim());
    if (match) return match[1];
  }
  return null;
}

export async function listAllReleases({
  repoSlug,
  token,
  fetchImpl = globalThis.fetch,
  apiBaseUrl = 'https://api.github.com',
  perPage = 100,
  maxPages = 100,
}) {
  if (!repoSlug || !token) fail('CONFIG_MISSING', '缺少仓库标识或 GitHub 令牌');
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'weftale-extension-shop-pipeline',
  };
  let nextUrl = `${apiBaseUrl}/repos/${repoSlug}/releases?per_page=${perPage}`;
  const all = [];
  let page = 0;
  while (nextUrl) {
    if (++page > maxPages) {
      fail('GITHUB_API_ERROR', `分页抓取 GitHub Releases 超出上限 (${maxPages} 页)`);
    }
    const res = await fetchImpl(nextUrl, { headers });
    if (!res.ok) {
      fail('GITHUB_API_ERROR', `列举 GitHub Releases 失败 (${res.status})`);
    }
    const batch = await res.json();
    if (!Array.isArray(batch)) {
      fail('GITHUB_API_ERROR', 'GitHub Releases 返回结构无效');
    }
    all.push(...batch);
    const linkHeader = typeof res.headers?.get === 'function' ? res.headers.get('link') : null;
    const nextFromLink = parseNextLinkHeader(linkHeader);
    if (nextFromLink) {
      nextUrl = nextFromLink;
    } else if (batch.length === perPage) {
      const parsed = new URL(nextUrl);
      parsed.searchParams.set('page', String(page + 1));
      nextUrl = parsed.href;
    } else {
      nextUrl = null;
    }
  }
  return all;
}

function parseLedgerManifestCoords(name) {
  const m = /^ledger-manifest-(\d+)-(\d+)\.json$/.exec(name ?? '');
  if (!m) return null;
  return { catalogSequence: Number(m[1]), revocationSequence: Number(m[2]) };
}

export function selectLatestLedgerManifestAsset(ledgerRels) {
  const sortedRels = [...(ledgerRels ?? [])]
    .filter(r => /^ledger-\d{4}-\d{2}(?:-p\d+)?$/.test(r?.tag_name ?? ''))
    .sort((a, b) => compareLedgerReleaseTags(b.tag_name, a.tag_name));
  for (const rel of sortedRels) {
    const manifests = (rel.assets ?? []).filter(a => /^ledger-manifest.*\.json$/.test(a.name));
    if (manifests.length === 0) continue;
    manifests.sort((a, b) => {
      const ca = parseLedgerManifestCoords(a.name);
      const cb = parseLedgerManifestCoords(b.name);
      if (ca && cb) {
        if (cb.catalogSequence !== ca.catalogSequence) return cb.catalogSequence - ca.catalogSequence;
        if (cb.revocationSequence !== ca.revocationSequence) return cb.revocationSequence - ca.revocationSequence;
      } else if (cb && !ca) {
        return 1;
      } else if (ca && !cb) {
        return -1;
      }
      return String(a.created_at ?? '') < String(b.created_at ?? '') ? 1 : -1;
    });
    return manifests[0];
  }
  return null;
}

export async function loadRepoRevocationRules(repoRoot = REPO_ROOT) {
  const revDir = resolve(repoRoot, 'security/revocations');
  let entries;
  try {
    entries = await readdir(revDir);
  } catch (err) {
    if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') return [];
    throw err;
  }
  const rules = [];
  for (const name of [...entries].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (!name.endsWith('.json')) continue;
    const raw = await readFile(join(revDir, name), 'utf8');
    const parsed = parseStrictJSON(raw, { canonical: false });
    if (Array.isArray(parsed)) rules.push(...parsed);
    else if (parsed && typeof parsed === 'object') rules.push(parsed);
  }
  return rules;
}

export async function fetchStateCmd(opts) {
  const repoRoot = opts['repo-root'] ? resolve(opts['repo-root']) : REPO_ROOT;
  const workDir = resolve(opts['work-dir']);
  const baseUrl = opts['base-url'];
  const repoSlug = opts.repo ?? process.env.GITHUB_REPOSITORY;
  const token = process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN;
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
  const apiBaseUrl = opts.apiBaseUrl ?? 'https://api.github.com';
  await mkdir(join(workDir, 'dist'), { recursive: true });

  const root = await loadLatestRoot(repoRoot);
  const now = Date.now();
  let previousLedger = null;
  const existingFiles = new Map();
  let ledgerRels = [];
  if (repoSlug && token) {
    const releases = await listAllReleases({ repoSlug, token, fetchImpl, apiBaseUrl });
    ledgerRels = releases
      .filter(r => /^ledger-\d{4}-\d{2}(?:-p\d+)?$/.test(r?.tag_name ?? ''))
      .sort((a, b) => compareLedgerReleaseTags(b.tag_name, a.tag_name));
    const latestManifest = selectLatestLedgerManifestAsset(ledgerRels);
    if (latestManifest) {
      const mRes = await fetchImpl(latestManifest.url, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/octet-stream' },
      });
      if (!mRes.ok) {
        fail('GITHUB_API_ERROR', `读取最新账本清单失败 (${mRes.status}): ${latestManifest.name}`);
      }
      previousLedger = await mRes.json();
    }
    const toFetch = [];
    const seenRelPaths = new Set();
    for (const rel of ledgerRels) {
      for (const asset of rel.assets ?? []) {
        if (asset.name.startsWith('v1__')) {
          const relPath = asset.name.replaceAll('__', '/');
          if (!seenRelPaths.has(relPath)) {
            seenRelPaths.add(relPath);
            toFetch.push({ relPath, asset });
          }
        }
      }
    }
    let fetchCursor = 0;
    const workerCount = Math.min(6, toFetch.length);
    await Promise.all(
      Array.from({ length: workerCount }, async () => {
        while (fetchCursor < toFetch.length) {
          const { relPath, asset } = toFetch[fetchCursor++];
          const aRes = await fetchImpl(asset.url, {
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/octet-stream' },
          });
          if (!aRes.ok) {
            fail('GITHUB_API_ERROR', `读取不可变账本资产失败 (${aRes.status}): ${asset.name}`);
          }
          existingFiles.set(relPath, new Uint8Array(await aRes.arrayBuffer()));
        }
      }),
    );

    // 优先还原 prebuilt Astro 静态前端，以免 fast-revoke / renew-metadata 丢失前端页面
    if (previousLedger?.siteBundle?.assetName) {
      let restoredBundle = false;
      for (const rel of ledgerRels) {
        const bundleAsset = (rel.assets ?? []).find(a => a.name === previousLedger.siteBundle.assetName);
        if (!bundleAsset) continue;
        const bRes = await fetchImpl(bundleAsset.url, {
          headers: { Authorization: `Bearer ${token}`, Accept: 'application/octet-stream' },
        });
        if (!bRes.ok) {
          fail('GITHUB_API_ERROR', `读取前端静态包失败 (${bRes.status}): ${bundleAsset.name}`);
        }
        const bundleFiles = unpackSiteBundle(
          new Uint8Array(await bRes.arrayBuffer()),
          previousLedger.siteBundle,
        );
        for (const [sitePath, siteBytes] of bundleFiles.entries()) {
          if (!existingFiles.has(sitePath)) existingFiles.set(sitePath, siteBytes);
        }
        restoredBundle = true;
        break;
      }
      if (!restoredBundle) {
        fail('LEDGER_CORRUPT', `缺少记录中的前端静态包资产：${previousLedger.siteBundle.assetName}`);
      }
    }
  }

  let liveWatermark = null;
  let headExpiresMs = 0;

  if (baseUrl) {
    try {
      const headRes = await fetchImpl(new URL('/v1/head.json', baseUrl).href, { cache: 'no-cache', redirect: 'error' });
      const revRes = await fetchImpl(new URL('/v1/revocations.json', baseUrl).href, { cache: 'no-cache', redirect: 'error' });
      if (headRes.status === 200 && revRes.status === 200) {
        const headBytes = new Uint8Array(await headRes.arrayBuffer());
        const revBytes = new Uint8Array(await revRes.arrayBuffer());
        const head = await acceptLiveWatermarkDoc(
          headBytes,
          acceptCatalogHead,
          { trustedRoot: root, fallback: nodeVerifyFallback },
          now,
        );
        const rev = await acceptLiveWatermarkDoc(
          revBytes,
          acceptRevocationList,
          { trustedRoot: root, minSequence: head.document.signed.minRevocationSequence, fallback: nodeVerifyFallback },
          now,
        );
        headExpiresMs = Date.parse(head.document.signed.expiresAt);
        liveWatermark = {
          catalogSequence: head.watermark.sequence,
          revocationSequence: rev.watermark.sequence,
          headSha256: head.sha256,
          revocationSha256: rev.sha256,
        };
      }
    } catch (err) {
      // 首次引导阶段（尚无任何历史账本）允许公网域名或 Pages 尚未就绪；已有历史账本时必须严格 fail-closed
      if (previousLedger !== null) throw err;
    }
  }

  await writeDistTree(join(workDir, 'dist'), existingFiles);
  await writeFile(join(workDir, 'previous-ledger.json'), JSON.stringify(previousLedger), 'utf8');
  await writeFile(join(workDir, 'live-watermark.json'), JSON.stringify(liveWatermark), 'utf8');
  const renewCatalog = !liveWatermark || (headExpiresMs - now < 18 * 3600 * 1000);
  return { ok: true, hasPreviousLedger: Boolean(previousLedger), hasLive: Boolean(liveWatermark), renewCatalog };
}

export async function signRevocationCmd(opts) {
  const repoRoot = opts['repo-root'] ? resolve(opts['repo-root']) : REPO_ROOT;
  const workDir = resolve(opts['work-dir']);
  const revKey = loadEnvKey('WEFTALE_SHOP_REVOCATION_KEY_PEM', 'revocation');
  const root = await loadLatestRoot(repoRoot);
  const previousLedger = JSON.parse(await readFile(join(workDir, 'previous-ledger.json'), 'utf8'));
  const liveWatermark = JSON.parse(await readFile(join(workDir, 'live-watermark.json'), 'utf8'));
  const repoRules = await loadRepoRevocationRules(repoRoot);
  const extraRules = opts['revocations-file']
    ? JSON.parse(await readFile(resolve(opts['revocations-file']), 'utf8'))
    : [];
  const mergedRulesMap = new Map();
  const revocationsAdd = [];
  for (const rule of [...repoRules, ...(Array.isArray(extraRules) ? extraRules : [extraRules])]) {
    if (!rule || typeof rule !== 'object') continue;
    const canon = canonicalize(rule);
    const existing = mergedRulesMap.get(rule.ruleId);
    if (existing !== undefined) {
      if (existing !== canon) {
        fail('REVOCATION_MUTATION_FORBIDDEN', `吊销规则 ${rule.ruleId} 内容冲突，禁止改写`);
      }
      continue;
    }
    mergedRulesMap.set(rule.ruleId, canon);
    revocationsAdd.push(rule);
  }
  const existingFiles = await readDistTree(join(workDir, 'dist'));
  const now = Math.floor(Date.now() / 1000) * 1000;

  let res;
  if (previousLedger) {
    res = await buildFastRevocation({
      previousLedger,
      liveWatermark,
      rootDocument: root,
      revocationsAdd,
      revocationKey: revKey,
      now,
      existingFiles,
    });
  } else {
    const seq = root.signed.minRevocationSequence;
    const revBody = {
      schema: 1,
      registry: 'weftale.official',
      type: 'revocation-list',
      sequence: seq,
      rootVersion: root.signed.version,
      issuedAt: new Date(now).toISOString().replace(/\.\d{3}Z$/, 'Z'),
      expiresAt: new Date(now + 6 * 3600 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z'),
      entries: revocationsAdd,
    };
    const signed = { signed: revBody, signatures: [signRegistryBody(revBody, 'revocation', revKey)] };
    const bytes = new Uint8Array(Buffer.from(canonicalize(signed), 'utf8'));
    await acceptRevocationList(bytes, { trustedRoot: root, minSequence: seq, now, fallback: nodeVerifyFallback });
    existingFiles.set('v1/revocations.json', bytes);
    existingFiles.set(`v1/history/revocation/${root.signed.version}/${seq}.json`, bytes);
    await writeDistTree(join(workDir, 'dist'), existingFiles);
    await writeFile(join(workDir, 'signed-revocation.json'), canonicalize(signed), 'utf8');
    return { ok: true, revocationSequence: seq, revocationSha256: sha256Digest(bytes) };
  }

  await writeDistTree(join(workDir, 'dist'), res.files);
  await writeFile(join(workDir, 'next-ledger.json'), JSON.stringify(res.nextLedger), 'utf8');
  await writeFile(join(workDir, 'signed-revocation.json'), canonicalize(res.signedRevocationList), 'utf8');
  return { ok: true, revocationSequence: res.nextLedger.revocationSequence, revocationSha256: res.revocationSha256 };
}

async function signCatalogCmd(opts) {
  const repoRoot = opts['repo-root'] ? resolve(opts['repo-root']) : REPO_ROOT;
  const workDir = resolve(opts['work-dir']);
  const catalogKey = loadEnvKey('WEFTALE_SHOP_CATALOG_KEY_PEM', 'catalog');
  const root = await loadLatestRoot(repoRoot);
  const previousLedger = JSON.parse(await readFile(join(workDir, 'previous-ledger.json'), 'utf8'));
  const liveWatermark = JSON.parse(await readFile(join(workDir, 'live-watermark.json'), 'utf8'));
  const existingFiles = await readDistTree(join(workDir, 'dist'));

  const revRaw = new Uint8Array(await readFile(join(workDir, 'dist/v1/revocations.json')));
  const signedRev = parseStrictJSON(revRaw, { canonical: true });
  const now = Date.parse(signedRev.signed.issuedAt);

  const itemsPath = join(workDir, 'signed-items.json');
  let signedItems = [];
  try { signedItems = JSON.parse(await readFile(itemsPath, 'utf8')); } catch {}

  const submissions = signedItems.map(item => {
    if (item.action === 'publish' && item.manifest) {
      return {
        action: 'publish-signed',
        manifest: item.manifest,
        proposalSha256: sha256Digest(Buffer.from(canonicalize(item.submission.proposal), 'utf8')),
        mergeCommit: opts.commit ?? '0'.repeat(40),
      };
    }
    return item.submission;
  });

  const res = await buildCatalogRelease({
    previousLedger,
    liveWatermark,
    rootDocument: root,
    submissions,
    keys: { catalog: catalogKey },
    now,
    mergeCommit: opts.commit ?? '0'.repeat(40),
    existingFiles,
    preserveExistingRevocation: true,
  });

  await writeDistTree(join(workDir, 'dist'), res.files);
  await writeFile(join(workDir, 'next-ledger.json'), JSON.stringify(res.nextLedger, null, 2), 'utf8');
  return { ok: true, catalogSequence: res.nextLedger.catalogSequence, revocationSequence: res.nextLedger.revocationSequence };
}

async function mergeSiteCmd(opts) {
  if (!opts['work-dir'] || !opts['site-dist']) {
    fail('CLI_USAGE', 'merge-site 需要 --work-dir 与 --site-dist');
  }
  return mergeSiteIntoDist({ workDir: opts['work-dir'], siteDistDir: opts['site-dist'] });
}

/**
 * 增量筛选本次需要写入月度账本的新增不可变资产，跳过已在 previousLedger 中以完全一致摘要归档的历史文件，
 * 避免随历史对象累积而在每次发版时全量串行重验历史资产导致 CI 超时。
 */
export function selectLedgerUploadAssets(nextLedger, files, previousLedger = null) {
  const prevImm = previousLedger?.immutableFiles ?? {};
  const uploadMap = new Map();
  for (const [relPath, meta] of Object.entries(nextLedger.immutableFiles ?? {})) {
    const prev = prevImm[relPath];
    if (prev && prev.sha256 === meta?.sha256 && prev.bytes === meta?.bytes) {
      continue;
    }
    const bytes = files.get(relPath);
    if (bytes) uploadMap.set(relPath.replaceAll('/', '__'), bytes);
  }
  return uploadMap;
}

async function archiveLedgerCmd(opts) {
  const workDir = resolve(opts['work-dir']);
  const repoSlug = opts.repo ?? process.env.GITHUB_REPOSITORY;
  const token = process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN;
  if (!repoSlug || !token) fail('CONFIG_MISSING', '缺少仓库标识或 GitHub 令牌');
  const nextLedger = JSON.parse(await readFile(join(workDir, 'next-ledger.json'), 'utf8'));
  let previousLedger = null;
  try {
    previousLedger = JSON.parse(await readFile(join(workDir, 'previous-ledger.json'), 'utf8'));
  } catch {
    previousLedger = null;
  }
  const files = await readDistTree(join(workDir, 'dist'));
  const uploadMap = selectLedgerUploadAssets(nextLedger, files, previousLedger);
  if (nextLedger.siteBundle?.assetName && nextLedger.siteBundle.sha256 !== previousLedger?.siteBundle?.sha256) {
    try {
      const bundleBytes = new Uint8Array(await readFile(join(workDir, nextLedger.siteBundle.assetName)));
      uploadMap.set(nextLedger.siteBundle.assetName, bundleBytes);
    } catch {
      // Fast revoke / renew-metadata flows reuse an already-archived bundle asset
    }
  }
  const manifestName = `ledger-manifest-${nextLedger.catalogSequence}-${nextLedger.revocationSequence}.json`;
  uploadMap.set(manifestName, JSON.stringify(nextLedger));
  const res = await uploadLedgerAssets({
    repoSlug,
    token,
    utcIso: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    assetsMap: uploadMap,
  });
  return { ok: true, ...res };
}

async function main() {
  const { cmd, opts } = parseArgs(process.argv.slice(2));
  let res;
  if (cmd === 'stage-submissions') res = await stageSubmissions(opts);
  else if (cmd === 'sign-release') res = await signReleaseCmd(opts);
  else if (cmd === 'archive-extensions') res = await archiveExtensionsCmd(opts);
  else if (cmd === 'fetch-state') res = await fetchStateCmd(opts);
  else if (cmd === 'sign-revocation') res = await signRevocationCmd(opts);
  else if (cmd === 'sign-catalog') res = await signCatalogCmd(opts);
  else if (cmd === 'merge-site') res = await mergeSiteCmd(opts);
  else if (cmd === 'archive-ledger') res = await archiveLedgerCmd(opts);
  else fail('CLI_USAGE', `未知控制面指令：${cmd ?? '(空)'}`);
  process.stdout.write(JSON.stringify(res, null, 2) + '\n');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(err => {
    const safe = err instanceof RegistryError ? err : new RegistryError('INTERNAL_ERROR', String(err?.message ?? err));
    process.stderr.write(JSON.stringify({ ok: false, error: { code: safe.code, message: safe.message, path: safe.path } }) + '\n');
    process.exitCode = 1;
  });
}

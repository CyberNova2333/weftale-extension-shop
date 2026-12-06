#!/usr/bin/env node
/**
 * 公网 / 本地静态站点跨 Origin 实网探活工具：
 * - 仅发无自定义预检头的简单 GET（mode='cors', credentials='omit', redirect='error'）；
 * - 核对 ACAO: *、验证 head.json / revocations.json / index / directory 及抽样详情清单签名与摘要；
 * - 检测吊销列表剩余寿命，防范 GitHub 60 天无提交自动停用 cron 风险。
 */
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  RegistryError, acceptCatalogHead, acceptRevocationList, parseStrictJSON,
  validateDocument, verifyManifest, verifyReference, verifyRoot,
} from '../../src/protocol/index.mjs';
import { fail } from '../../src/protocol/errors.mjs';
import { nodeVerifyFallback, sha256Digest } from '../../src/cli/crypto.mjs';

async function fetchSimple(url, fetchImpl) {
  const res = await fetchImpl(url, {
    method: 'GET',
    mode: 'cors',
    credentials: 'omit',
    cache: 'no-cache',
    redirect: 'error',
  });
  if (res.status !== 200) {
    fail('PROBE_HTTP_ERROR', `请求 ${url} 返回非 200 状态：${res.status}`);
  }
  const acao = res.headers?.get?.('access-control-allow-origin');
  if (acao !== '*') {
    fail('PROBE_CORS_MISSING', `响应 ${url} 缺少 Access-Control-Allow-Origin: *（实际：${acao ?? '无'}）`);
  }
  return new Uint8Array(await res.arrayBuffer());
}

export async function probeLiveSite({
  baseUrl,
  trustedRoot,
  expectedHeadSha256,
  expectedRevocationSha256,
  samplePackageId,
  minRevocationTtlSeconds = 0,
  now = Date.now(),
  fetchImpl = globalThis.fetch,
}) {
  if (!baseUrl || !trustedRoot) fail('INVALID_INPUT', 'probeLiveSite 需要 baseUrl 与 trustedRoot');
  const originUrl = new URL(baseUrl);
  await verifyRoot(trustedRoot, { trustedRoot, now, fallback: nodeVerifyFallback });

  const urlFor = rel => new URL(rel, originUrl).href;
  const headBytes = await fetchSimple(urlFor('/v1/head.json'), fetchImpl);
  const revBytes = await fetchSimple(urlFor('/v1/revocations.json'), fetchImpl);

  const headRes = await acceptCatalogHead(headBytes, { trustedRoot, now, fallback: nodeVerifyFallback });
  const revRes = await acceptRevocationList(revBytes, {
    trustedRoot,
    minSequence: headRes.document.signed.minRevocationSequence,
    now,
    fallback: nodeVerifyFallback,
  });

  if (expectedHeadSha256 && headRes.sha256 !== expectedHeadSha256) {
    fail('PROBE_MISMATCH', `线上 head.json 摘要 (${headRes.sha256}) 与期望 (${expectedHeadSha256}) 不一致`);
  }
  if (expectedRevocationSha256 && revRes.sha256 !== expectedRevocationSha256) {
    fail('PROBE_MISMATCH', `线上 revocations.json 摘要 (${revRes.sha256}) 与期望 (${expectedRevocationSha256}) 不一致`);
  }

  const revExpiresMs = Date.parse(revRes.document.signed.expiresAt);
  const revTtlSec = Math.floor((revExpiresMs - now) / 1000);
  if (revTtlSec < minRevocationTtlSeconds) {
    fail('REVOCATION_TTL_LOW', `吊销列表剩余寿命 (${revTtlSec}s) 低于监控阈值 (${minRevocationTtlSeconds}s)，请检查续签任务`);
  }

  const idxRef = headRes.document.signed.index;
  const idxBytes = await fetchSimple(urlFor(`/v1/objects/sha256/${idxRef.sha256.slice(7)}.json`), fetchImpl);
  await verifyReference(idxBytes, idxRef);
  const idxDoc = parseStrictJSON(idxBytes, { canonical: true, maxBytes: 32 * 1024 });
  validateDocument(idxDoc, { kind: 'catalog-index' });

  const dirRef = idxDoc.directory;
  const dirBytes = await fetchSimple(urlFor(`/v1/objects/sha256/${dirRef.sha256.slice(7)}.json`), fetchImpl);
  await verifyReference(dirBytes, dirRef);
  const dirDoc = parseStrictJSON(dirBytes, { canonical: true });
  validateDocument(dirDoc, { kind: 'catalog-directory' });

  let sampled = null;
  if (samplePackageId) {
    const pageEntry = dirDoc.pages.find(p => p.firstId <= samplePackageId && samplePackageId <= p.lastId);
    if (!pageEntry) fail('PROBE_NOT_FOUND', `目录分片中未覆盖目标扩展：${samplePackageId}`);
    const pageBytes = await fetchSimple(urlFor(`/v1/objects/sha256/${pageEntry.page.sha256.slice(7)}.json`), fetchImpl);
    await verifyReference(pageBytes, pageEntry.page);
    const pageDoc = parseStrictJSON(pageBytes, { canonical: true, maxBytes: 128 * 1024 });
    validateDocument(pageDoc, { kind: 'catalog-page' });
    const card = pageDoc.items.find(c => c.id === samplePackageId);
    if (!card) fail('PROBE_NOT_FOUND', `分页中未找到扩展卡片：${samplePackageId}`);
    const detailBytes = await fetchSimple(urlFor(`/v1/objects/sha256/${card.detail.sha256.slice(7)}.json`), fetchImpl);
    await verifyReference(detailBytes, card.detail);
    const detailDoc = parseStrictJSON(detailBytes, { canonical: true });
    validateDocument(detailDoc, { kind: 'catalog-detail' });
    const topVer = detailDoc.versions[0];
    const mBytes = await fetchSimple(urlFor(`/v1/objects/sha256/${topVer.manifest.sha256.slice(7)}.json`), fetchImpl);
    await verifyReference(mBytes, topVer.manifest);
    const mRes = await verifyManifest(mBytes, { trustedRoot, now, fallback: nodeVerifyFallback });
    sampled = {
      id: samplePackageId,
      version: topVer.version,
      manifestSha256: mRes.sha256,
      zipSha256: mRes.document.signed.artifact.sha256,
    };
  }

  return {
    ok: true,
    baseUrl: originUrl.origin,
    head: headRes.watermark,
    revocations: revRes.watermark,
    revocationTtlSeconds: revTtlSec,
    listedCount: idxDoc.listedCount,
    pageCount: dirDoc.pages.length,
    sampled,
  };
}

async function runCli() {
  const args = process.argv.slice(2);
  const opts = {};
  for (let i = 0; i < args.length; i += 2) {
    const k = args[i], v = args[i + 1];
    if (!k?.startsWith('--') || !v) fail('CLI_USAGE', '用法: probe-live --url <origin> --trusted-root <root.json> [--min-revocation-ttl-seconds <n>] [--sample-id <id>]');
    opts[k.slice(2)] = v;
  }
  if (!opts.url || !opts['trusted-root']) fail('CLI_USAGE', '缺少 --url 或 --trusted-root 参数');
  const rootBytes = new Uint8Array(await readFile(resolve(opts['trusted-root'])));
  const trustedRoot = parseStrictJSON(rootBytes, { canonical: true, maxBytes: 256 * 1024 });
  const report = await probeLiveSite({
    baseUrl: opts.url,
    trustedRoot,
    expectedHeadSha256: opts['expected-head-sha256'],
    expectedRevocationSha256: opts['expected-revocation-sha256'],
    samplePackageId: opts['sample-id'],
    minRevocationTtlSeconds: opts['min-revocation-ttl-seconds'] ? Number(opts['min-revocation-ttl-seconds']) : 0,
  });
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli().catch(err => {
    const safe = err instanceof RegistryError ? err : new RegistryError('INTERNAL_ERROR', String(err?.message ?? err));
    process.stderr.write(JSON.stringify({ ok: false, error: { code: safe.code, message: safe.message, path: safe.path } }) + '\n');
    process.exitCode = 1;
  });
}

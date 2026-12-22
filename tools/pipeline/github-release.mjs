/**
 * GitHub Release（单插件 ext-<id>-release 与月度账本 ledger-YYYY-MM）幂等上传器。
 * 绝不删除或覆盖同名不可变资产；已存在资产必须下载并逐字节校验 SHA-256 一致才判幂等成功。
 */
import { fail } from '../../src/protocol/errors.mjs';
import { sha256Digest } from '../../src/cli/crypto.mjs';
import {
  checkReleaseAssetQuota, ledgerReleaseTag, pluginAssetName, pluginReleaseTag,
} from './release-naming.mjs';

function apiHeaders(token, extra = {}) {
  return {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'weftale-extension-shop-pipeline',
    ...extra,
  };
}

async function getOrCreateRelease({ repoSlug, token, tag, name, body, fetchImpl, apiBaseUrl }) {
  const getUrl = `${apiBaseUrl}/repos/${repoSlug}/releases/tags/${encodeURIComponent(tag)}`;
  const getRes = await fetchImpl(getUrl, { method: 'GET', headers: apiHeaders(token) });
  if (getRes.status === 200) {
    return await getRes.json();
  }
  if (getRes.status !== 404) {
    fail('GITHUB_API_ERROR', `查询 Release ${tag} 失败 (${getRes.status})`);
  }
  const createUrl = `${apiBaseUrl}/repos/${repoSlug}/releases`;
  const createRes = await fetchImpl(createUrl, {
    method: 'POST',
    headers: apiHeaders(token, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      tag_name: tag,
      name: name ?? tag,
      body: body ?? `Managed release ${tag}`,
      draft: false,
      prerelease: false,
    }),
  });
  if (createRes.status !== 201 && createRes.status !== 200) {
    fail('GITHUB_API_ERROR', `创建 Release ${tag} 失败 (${createRes.status})`);
  }
  return await createRes.json();
}

async function downloadAssetBytes(asset, token, fetchImpl) {
  const url = asset.url ?? asset.browser_download_url;
  const res = await fetchImpl(url, {
    method: 'GET',
    headers: apiHeaders(token, { Accept: 'application/octet-stream' }),
  });
  if (!res.ok) fail('GITHUB_API_ERROR', `读回 Release 资产失败 (${res.status}): ${asset.name}`);
  return new Uint8Array(await res.arrayBuffer());
}

async function uploadSingleAsset({ release, token, assetName, bytes, contentType, fetchImpl }) {
  const baseUpload = String(release.upload_url).replace(/\{.*$/, '');
  const uploadUrl = `${baseUpload}?name=${encodeURIComponent(assetName)}`;
  const res = await fetchImpl(uploadUrl, {
    method: 'POST',
    headers: apiHeaders(token, {
      'Content-Type': contentType,
      'Content-Length': String(bytes.byteLength),
    }),
    body: bytes,
  });
  if (res.status !== 201 && res.status !== 200) {
    fail('GITHUB_UPLOAD_ERROR', `上传资产 ${assetName} 失败 (${res.status})`);
  }
  const created = await res.json();
  if (created.size !== undefined && created.size !== bytes.byteLength) {
    fail('HASH_MISMATCH', `服务端记录资产长度 (${created.size}) 与上传长度 (${bytes.byteLength}) 不符`);
  }
  // 上传后强制读回核对字节与 SHA-256。
  const readback = await downloadAssetBytes(created, token, fetchImpl);
  if (readback.byteLength !== bytes.byteLength || sha256Digest(readback) !== sha256Digest(bytes)) {
    fail('HASH_MISMATCH', `上传后读回校验失败：${assetName}`);
  }
  return created;
}

export async function ensurePluginReleaseAndUploadAsset({
  repoSlug,
  token,
  id,
  sha256,
  zipBytes,
  fetchImpl = globalThis.fetch,
  apiBaseUrl = 'https://api.github.com',
  limits,
}) {
  const bytes = zipBytes instanceof Uint8Array ? zipBytes : new Uint8Array(zipBytes);
  const actualSha = sha256Digest(bytes);
  if (actualSha !== sha256) {
    fail('HASH_MISMATCH', `待上传 ZIP 摘要 (${actualSha}) 与清单声明 (${sha256}) 不符`);
  }

  const tag = pluginReleaseTag(id);
  const assetName = pluginAssetName(sha256);
  const release = await getOrCreateRelease({
    repoSlug,
    token,
    tag,
    name: `${id} Releases`,
    body: `Extension archive storage for \`${id}\`. Verified by dual ML-DSA-65 signatures.`,
    fetchImpl,
    apiBaseUrl,
  });

  const assets = Array.isArray(release.assets) ? release.assets : [];
  const existing = assets.find(a => a.name === assetName);
  if (existing) {
    const readback = await downloadAssetBytes(existing, token, fetchImpl);
    if (readback.byteLength !== bytes.byteLength || sha256Digest(readback) !== sha256) {
      fail('ASSET_CONFLICT', `Release ${tag} 中已存在同名资产 ${assetName}，但内容字节与本次审核归档不一致`);
    }
    return {
      status: 'idempotent-verified',
      tag,
      assetName,
      sha256,
      bytes: bytes.byteLength,
      quota: checkReleaseAssetQuota(assets.length, limits),
    };
  }

  const quota = checkReleaseAssetQuota(assets.length + 1, limits, { strict: true });
  await uploadSingleAsset({
    release,
    token,
    assetName,
    bytes,
    contentType: 'application/zip',
    fetchImpl,
  });
  return {
    status: 'uploaded-verified',
    tag,
    assetName,
    sha256,
    bytes: bytes.byteLength,
    quota,
  };
}

async function runWithConcurrency(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  const workerCount = Math.max(1, Math.min(limit, items.length));
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (cursor < items.length) {
        const idx = cursor++;
        results[idx] = await worker(items[idx], idx);
      }
    }),
  );
  return results;
}

export async function uploadLedgerAssets({
  repoSlug,
  token,
  utcIso,
  assetsMap,
  fetchImpl = globalThis.fetch,
  apiBaseUrl = 'https://api.github.com',
  splitThreshold = 900,
  concurrency = 6,
}) {
  const entries = assetsMap instanceof Map ? [...assetsMap.entries()] : Object.entries(assetsMap);
  let part = 1;
  let release;
  for (;;) {
    const tag = ledgerReleaseTag(utcIso, part);
    release = await getOrCreateRelease({
      repoSlug,
      token,
      tag,
      name: `Registry Ledger ${tag.slice(7)}`,
      body: `Monthly append-only ledger archive (${tag}).`,
      fetchImpl,
      apiBaseUrl,
    });
    const currentCount = Array.isArray(release.assets) ? release.assets.length : 0;
    if (currentCount + entries.length <= splitThreshold || currentCount === 0) break;
    part++;
  }

  const existingByName = new Map((release.assets ?? []).map(a => [a.name, a]));
  const toVerify = [];
  const toUpload = [];
  for (const [assetName, raw] of entries) {
    const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(Buffer.from(raw, 'utf8'));
    const expectedSha = sha256Digest(bytes);
    const existing = existingByName.get(assetName);
    if (existing) {
      if (assetName === 'ledger-manifest.json') {
        // 账本汇总指针由每次发布推进；若同名仅作不可变归档检查应使用带序号名 `ledger-manifest-<cat>-<rev>.json`。
        fail('ASSET_CONFLICT', '不可变 Release 账本不得覆盖无序号的 ledger-manifest.json');
      }
      if (existing.size !== undefined && existing.size !== bytes.byteLength) {
        fail('ASSET_CONFLICT', `账本资产冲突：${assetName} 与既有不可变记录长度不同`);
      }
      toVerify.push({ assetName, bytes, expectedSha, existing });
    } else {
      toUpload.push({ assetName, bytes });
    }
  }

  const reused = await runWithConcurrency(toVerify, concurrency, async ({ assetName, bytes, expectedSha, existing }) => {
    const readback = await downloadAssetBytes(existing, token, fetchImpl);
    if (readback.byteLength !== bytes.byteLength || sha256Digest(readback) !== expectedSha) {
      fail('ASSET_CONFLICT', `账本资产冲突：${assetName} 与既有不可变记录不同`);
    }
    return assetName;
  });

  const uploaded = await runWithConcurrency(toUpload, Math.min(concurrency, 4), async ({ assetName, bytes }) => {
    await uploadSingleAsset({
      release,
      token,
      assetName,
      bytes,
      contentType: 'application/json',
      fetchImpl,
    });
    return assetName;
  });

  return { tag: release.tag_name, uploaded, reused };
}

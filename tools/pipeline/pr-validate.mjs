#!/usr/bin/env node
/**
 * 无特权 PR 检查核心：验证提单路径、命名空间所有权、开发签名、来源下载（禁私网/DNS 绕过）、
 * ZIP 解包取证与逐单元对比，并输出结构化转义预览。
 */
import { lookup as dnsLookup } from 'node:dns/promises';
import { readFile } from 'node:fs/promises';
import https from 'node:https';
import { isIP } from 'node:net';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  RegistryError, canonicalize, parseStrictJSON, validateDocument, verifyProposal, verifySignature,
} from '../../src/protocol/index.mjs';
import { fail } from '../../src/protocol/errors.mjs';
import { nodeVerifyFallback, sha256Digest } from '../../src/cli/crypto.mjs';
import { inspectWeftaleZip } from '../../src/cli/pack-inspect.mjs';
import { pluginAssetName, pluginReleaseTag } from './release-naming.mjs';

const REPO_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const SUBMISSION_PATH = /^submissions\/([a-z0-9]+(?:-[a-z0-9]+)*)\/([a-z0-9][a-z0-9._-]{0,127})\.json$/;

export async function loadAdmissionPolicy(repoRoot = REPO_ROOT) {
  const limitsRaw = await readFile(resolve(repoRoot, 'policy/admission/limits.json'), 'utf8');
  const catsRaw = await readFile(resolve(repoRoot, 'policy/taxonomy/categories.json'), 'utf8');
  return {
    limits: JSON.parse(limitsRaw),
    taxonomy: JSON.parse(catsRaw),
  };
}

export function isReservedExtensionId(id, limits) {
  const firstSegment = id.split('.')[0];
  const reservedNs = new Set(limits?.reservedNamespaces ?? []);
  const reservedRpm = new Set(limits?.reservedRootPluginIds ?? []);
  if (reservedNs.has(firstSegment) || reservedRpm.has(firstSegment) || reservedRpm.has(id)) {
    return true;
  }
  return false;
}

function parseIPv6Hextets(raw) {
  const ip = raw.toLowerCase().split('%')[0];
  const doubleColon = ip.indexOf('::');
  if (doubleColon !== -1 && ip.indexOf('::', doubleColon + 2) !== -1) return null;
  const expandSide = (part) => {
    if (!part) return [];
    const pieces = part.split(':');
    const out = [];
    for (let i = 0; i < pieces.length; i++) {
      const piece = pieces[i];
      if (i === pieces.length - 1 && piece.includes('.')) {
        if (isIP(piece) !== 4) return null;
        const octets = piece.split('.').map(Number);
        out.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(piece)) return null;
        out.push(Number.parseInt(piece, 16));
      }
    }
    return out;
  };
  if (doubleColon === -1) {
    const groups = expandSide(ip);
    return groups && groups.length === 8 ? groups : null;
  }
  const left = expandSide(ip.slice(0, doubleColon));
  const right = expandSide(ip.slice(doubleColon + 2));
  if (!left || !right || left.length + right.length >= 8) return null;
  return [...left, ...new Array(8 - left.length - right.length).fill(0), ...right];
}

export function isPrivateOrReservedIp(ip) {
  const kind = isIP(ip);
  if (kind === 4) {
    const [a, b, c] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)))) ||
      (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
      (a === 203 && b === 0 && c === 113);
  }
  if (kind === 6) {
    const groups = parseIPv6Hextets(ip);
    if (!groups) return true;
    const g0 = groups[0], g1 = groups[1], g2 = groups[2], g3 = groups[3], g4 = groups[4], g5 = groups[5], g6 = groups[6], g7 = groups[7];
    const v4From = (hi, lo) => `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`;
    // 未指定 (::)、回环 (::1) 及 IPv4-compatible (::/96)
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
      if (g6 === 0 && (g7 === 0 || g7 === 1)) return true;
      return true;
    }
    // IPv4-mapped (::ffff:0:0/96，含完全展开形式)
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
      return isPrivateOrReservedIp(v4From(g6, g7));
    }
    // IPv4-translated (::ffff:0:0:0/96)
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0xffff && g5 === 0) {
      return isPrivateOrReservedIp(v4From(g6, g7));
    }
    // NAT64 well-known (64:ff9b::/96) 与 local-use (64:ff9b:1::/48)
    if (g0 === 0x0064 && g1 === 0xff9b) {
      if (g2 === 1) return true;
      if (g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
        return isPrivateOrReservedIp(v4From(g6, g7));
      }
    }
    // Discard (100::/64)
    if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) return true;
    // Teredo (2001::/32)、Benchmarking (2001:2::/48)、Documentation (2001:db8::/32)
    if (g0 === 0x2001 && (g1 === 0x0000 || g1 === 0x0db8 || (g1 === 0x0002 && g2 === 0x0000))) return true;
    // 6to4 (2002::/16) 内嵌私网 IPv4
    if (g0 === 0x2002 && isPrivateOrReservedIp(v4From(g1, g2))) return true;
    // ULA (fc00::/7)、Link-local (fe80::/10)、Site-local (fec0::/10)、Multicast (ff00::/8)
    if ((g0 & 0xfe00) === 0xfc00 || (g0 & 0xffc0) === 0xfe80 || (g0 & 0xffc0) === 0xfec0 || (g0 & 0xff00) === 0xff00) {
      return true;
    }
    return false;
  }
  return true;
}

async function assertPublicHttpsDestination(rawUrl, lookupImpl) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    fail('SOURCE_URL_INVALID', `来源 URL 格式无效：${rawUrl}`);
  }
  if (url.protocol !== 'https:' || url.username || url.password || !url.hostname) {
    fail('SOURCE_URL_INVALID', '仅允许无凭据公共 HTTPS URL');
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.$/, '');
  if (!hostname || hostname === 'localhost' || hostname.endsWith('.localhost')) {
    fail('SOURCE_URL_FORBIDDEN', `禁止访问本机主机名：${hostname}`);
  }
  if (isIP(hostname) !== 0) {
    if (isPrivateOrReservedIp(hostname)) {
      fail('SOURCE_URL_FORBIDDEN', `禁止访问私网或保留 IP 地址：${hostname}`);
    }
    return [{ address: hostname, family: isIP(hostname) }];
  }
  let resolved;
  try {
    resolved = await lookupImpl(hostname, { all: true, verbatim: true });
  } catch {
    fail('SOURCE_FETCH_FAILED', `无法解析来源域名：${hostname}`);
  }
  if (!Array.isArray(resolved) || resolved.length === 0) {
    fail('SOURCE_FETCH_FAILED', `来源域名未返回任何地址：${hostname}`);
  }
  for (const record of resolved) {
    if (!record?.address || isPrivateOrReservedIp(record.address)) {
      fail('SOURCE_URL_FORBIDDEN', `来源域名解析到禁止的私网或保留地址：${hostname}`);
    }
  }
  return resolved;
}

function normalizeOwnerEntry(raw) {
  if (!raw) return null;
  if (typeof raw === 'string') return { packageId: raw, publisherKeyId: undefined };
  if (typeof raw === 'object') {
    return {
      packageId: typeof raw.packageId === 'string' ? raw.packageId : undefined,
      publisherKeyId: typeof raw.publisherKeyId === 'string' ? raw.publisherKeyId : undefined,
    };
  }
  return null;
}

function buildExistingUnitOwnerMap(existingUnitOwners, existingLedger) {
  const map = new Map();
  if (existingLedger?.unitOwners && typeof existingLedger.unitOwners === 'object') {
    for (const [uid, entry] of Object.entries(existingLedger.unitOwners)) {
      const norm = normalizeOwnerEntry(entry);
      if (norm) map.set(uid, norm);
    }
  }
  if (existingLedger?.packages && typeof existingLedger.packages === 'object') {
    for (const pkgId of Object.keys(existingLedger.packages)) {
      if (!map.has(pkgId)) map.set(pkgId, { packageId: pkgId, publisherKeyId: undefined });
    }
  }
  if (existingUnitOwners instanceof Map) {
    for (const [uid, entry] of existingUnitOwners.entries()) {
      const norm = normalizeOwnerEntry(entry);
      if (norm) map.set(uid, norm);
    }
  } else if (existingUnitOwners && typeof existingUnitOwners === 'object') {
    for (const [uid, entry] of Object.entries(existingUnitOwners)) {
      const norm = normalizeOwnerEntry(entry);
      if (norm) map.set(uid, norm);
    }
  }
  return map;
}

export async function validateSubmissionFile({
  filePath,
  submissionBytes,
  actorId,
  ownerRecord,
  policy,
  taxonomy,
  existingVersions,
  existingLedger,
  existingUnitOwners,
  now = Date.now(),
}) {
  const pathMatch = typeof filePath === 'string' ? SUBMISSION_PATH.exec(filePath) : null;
  if (!pathMatch) {
    fail('SUBMISSION_PATH_INVALID', `提单路径须符合 submissions/<namespace>/<id>.json：${filePath}`);
  }
  const pathNamespace = pathMatch[1];

  const doc = parseStrictJSON(submissionBytes, { canonical: true });
  validateDocument(doc, { kind: 'submission' });

  const id = doc.action === 'publish' ? doc.proposal.signed.id : doc.request.signed.id;
  const idNamespace = id.split('.')[0];
  if (idNamespace !== pathNamespace) {
    fail('NAMESPACE_MISMATCH', `提单路径命名空间 (${pathNamespace}) 与扩展 ID 首段 (${idNamespace}) 不一致`);
  }
  if (isReservedExtensionId(id, policy)) {
    fail('RESERVED_ID', `扩展 ID 命中保留前缀或核心插件名：${id}`);
  }

  if (!ownerRecord || ownerRecord.namespace !== pathNamespace || !Array.isArray(ownerRecord.owners)) {
    fail('OWNER_NOT_REGISTERED', `命名空间 ${pathNamespace} 尚未登记所有权记录`);
  }

  const sig = doc.action === 'publish' ? doc.proposal.signatures[0] : doc.request.signatures[0];
  let matchedOwner = null;
  if (actorId !== undefined) {
    if (!Number.isSafeInteger(actorId) || actorId <= 0) {
      fail('INVALID_ACTOR', 'GitHub 数字主体 actorId 无效');
    }
    matchedOwner = ownerRecord.owners.find(o => o.githubId === actorId);
    if (!matchedOwner) {
      fail('OWNER_UNAUTHORIZED', `提交者 GitHub ID (${actorId}) 不在命名空间 ${pathNamespace} 授权名单中`);
    }
  } else {
    matchedOwner = ownerRecord.owners.find(o => Array.isArray(o.keys) && o.keys.some(k => k.keyId === sig.keyId));
    if (!matchedOwner) {
      fail('OWNER_KEY_UNAUTHORIZED', `签名密钥 ${sig.keyId} 未获命名空间 ${pathNamespace} 授权`);
    }
  }

  const registeredKey = (matchedOwner.keys ?? []).find(k => k.keyId === sig.keyId);
  if (!registeredKey) {
    fail('OWNER_KEY_UNAUTHORIZED', `签名密钥 ${sig.keyId} 未在操作者名下登记`);
  }

  if (doc.action === 'publish') {
    const manifestBody = doc.proposal.signed;
    if (canonicalize(registeredKey) !== canonicalize(manifestBody.publisher.key)) {
      fail('OWNER_KEY_MISMATCH', '提案内公钥字节与已登记所有者公钥不一致');
    }
    const ownerLookup = buildExistingUnitOwnerMap(existingUnitOwners, existingLedger);
    const outerOwner = ownerLookup.get(id);
    if (outerOwner) {
      if (outerOwner.publisherKeyId && outerOwner.publisherKeyId !== registeredKey.keyId) {
        fail('UNIT_ID_CONFLICT', `扩展 ID (${id}) 已被另一发布者密钥占用`);
      }
      if (outerOwner.packageId && outerOwner.packageId !== id) {
        fail('UNIT_ID_CONFLICT', `扩展 ID (${id}) 已被其他组合包 (${outerOwner.packageId}) 作为子单元占用`);
      }
    }
    for (const u of manifestBody.units ?? []) {
      const unitNamespace = u.id.split('.')[0];
      if (unitNamespace !== pathNamespace) {
        fail('NAMESPACE_MISMATCH', `子单元 ID (${u.id}) 命名空间与提单命名空间 (${pathNamespace}) 不一致`);
      }
      if (isReservedExtensionId(u.id, policy)) {
        fail('RESERVED_ID', `子单元 ID (${u.id}) 命中保留前缀或核心插件名`);
      }
      const unitOwner = ownerLookup.get(u.id);
      if (unitOwner) {
        if (unitOwner.publisherKeyId && unitOwner.publisherKeyId !== registeredKey.keyId) {
          fail('UNIT_ID_CONFLICT', `单元 ID (${u.id}) 已被另一发布者密钥占用`);
        }
        if (unitOwner.packageId && unitOwner.packageId !== id) {
          fail('UNIT_ID_CONFLICT', `单元 ID (${u.id}) 已被其他扩展 (${unitOwner.packageId}) 占用`);
        }
      }
    }
    await verifyProposal(doc.proposal, { now, fallback: nodeVerifyFallback });

    const validCategories = new Set((taxonomy?.categories ?? []).map(c => c.id));
    if (!validCategories.has(manifestBody.category)) {
      fail('INVALID_CATEGORY', `未知分类词表项：${manifestBody.category}`);
    }
    const maxZip = manifestBody.environments.includes('browser')
      ? (policy?.zip?.browserMaxZipBytes ?? 64 * 1024 * 1024)
      : (policy?.zip?.desktopMaxZipBytes ?? 256 * 1024 * 1024);
    if (manifestBody.artifact.bytes > maxZip) {
      fail('ZIP_BUDGET', `提案宣称包体积 (${manifestBody.artifact.bytes}) 超出环境上限 (${maxZip})`);
    }
    if (existingVersions instanceof Set && existingVersions.has(manifestBody.version)) {
      fail('VERSION_EXISTS', `版本 ${id}@${manifestBody.version} 已存在，不可重复上架`);
    }
    return {
      action: 'publish',
      id,
      version: manifestBody.version,
      namespace: pathNamespace,
      publisherKeyId: registeredKey.keyId,
      proposalSha256: sha256Digest(Buffer.from(canonicalize(doc.proposal), 'utf8')),
      submission: doc,
    };
  }

  // yank 提单核验
  await verifySignature(doc.request.signed, sig, registeredKey, { now, fallback: nodeVerifyFallback });
  if (existingVersions instanceof Set) {
    for (const v of doc.request.signed.versions) {
      if (!existingVersions.has(v)) {
        fail('VERSION_NOT_FOUND', `撤架请求指定的版本不存在：${id}@${v}`);
      }
    }
  }
  return {
    action: 'yank',
    id,
    versions: [...doc.request.signed.versions],
    reason: doc.request.signed.reason,
    namespace: pathNamespace,
    publisherKeyId: registeredKey.keyId,
    submission: doc,
  };
}

/**
 * 使用已核验的固定 IP 列表建立 HTTPS 请求，TLS 仍校原始主机名，消除校验与连接之间的 DNS 重绑定 TOCTOU。
 */
function pinnedHttpsGet(urlStr, pinnedRecords, timeoutMs, maxBytes) {
  return new Promise((resolvePromise, rejectPromise) => {
    const parsed = new URL(urlStr);
    const records = pinnedRecords.map((r) => ({ address: r.address, family: r.family }));
    const req = https.request(
      parsed,
      {
        method: 'GET',
        timeout: timeoutMs,
        headers: { host: parsed.host },
        lookup: (_hostname, opts, cb) => {
          const callback = typeof opts === 'function' ? opts : cb;
          const wantAll = typeof opts === 'object' && opts !== null && opts.all === true;
          if (wantAll) callback(null, records);
          else callback(null, records[0].address, records[0].family);
        },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const headers = {
          get(name) {
            const val = res.headers[String(name).toLowerCase()];
            return Array.isArray(val) ? val.join(', ') : (val ?? null);
          },
        };
        if (status >= 300 && status < 400) {
          res.resume();
          resolvePromise({ status, headers, bytes: null });
          return;
        }
        if (status < 200 || status >= 300) {
          res.resume();
          resolvePromise({ status, headers, bytes: null });
          return;
        }
        const chunks = [];
        let received = 0;
        res.on('data', (chunk) => {
          received += chunk.length;
          if (received > maxBytes) {
            res.destroy();
            rejectPromise(new RegistryError('HASH_MISMATCH', '来源响应实际字节数超过提案声明长度'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          const buf = Buffer.concat(chunks, received);
          resolvePromise({ status, headers, bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength) });
        });
        res.on('error', (err) => rejectPromise(err));
      },
    );
    req.on('timeout', () => {
      req.destroy(new RegistryError('SOURCE_FETCH_FAILED', '抓取来源压缩包超时'));
    });
    req.on('error', (err) => rejectPromise(err));
    req.end();
  });
}

export async function acquireArtifact(source, expectedArtifact, options = {}) {
  const customFetch = options.fetchImpl;
  const lookupImpl = options.lookupImpl ?? dnsLookup;
  const maxRedirects = options.maxRedirects ?? 5;
  const timeoutMs = options.timeoutMs ?? 60_000;

  if (source.mode === 'build') {
    if (typeof options.recipeRunner !== 'function') {
      fail('BUILD_UNAVAILABLE', `源码构建配方 ${source.recipeId} 需要配置隔离构建执行器`);
    }
    const builtRaw = await options.recipeRunner(source);
    const builtBytes = builtRaw instanceof Uint8Array ? new Uint8Array(builtRaw) : new Uint8Array(builtRaw);
    if (builtBytes.length !== expectedArtifact.bytes) {
      fail('HASH_MISMATCH', `构建产物字节数 (${builtBytes.length}) 与提案声明 (${expectedArtifact.bytes}) 不符`);
    }
    const actualSha = sha256Digest(builtBytes);
    if (actualSha !== expectedArtifact.sha256) {
      fail('HASH_MISMATCH', `构建产物摘要 (${actualSha}) 与提案声明 (${expectedArtifact.sha256}) 不符`);
    }
    return builtBytes;
  }

  if (source.mode !== 'prebuilt') fail('INVALID_SOURCE', `不支持的来源模式：${source.mode}`);

  let currentUrl = source.url;
  let response;
  let pinnedBytes = null;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const pinned = await assertPublicHttpsDestination(currentUrl, lookupImpl);
    if (customFetch) {
      response = await customFetch(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        credentials: 'omit',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } else {
      const pinnedRes = await pinnedHttpsGet(currentUrl, pinned, timeoutMs, expectedArtifact.bytes);
      response = pinnedRes;
      pinnedBytes = pinnedRes.bytes;
    }
    if (response.status >= 300 && response.status < 400) {
      if (hop === maxRedirects) {
        fail('SOURCE_FETCH_FAILED', `来源重定向次数超过上限 (${maxRedirects})`);
      }
      const location = response.headers?.get?.('location');
      if (!location) fail('SOURCE_FETCH_FAILED', '来源服务器返回重定向但缺少 Location 头');
      currentUrl = new URL(location, currentUrl).href;
      continue;
    }
    break;
  }
  if (!response || response.status < 200 || response.status >= 300) {
    fail('SOURCE_FETCH_FAILED', `抓取来源压缩包失败，HTTP 状态：${response?.status ?? 'unknown'}`);
  }

  let bytes;
  if (pinnedBytes !== null) {
    if (pinnedBytes.byteLength !== expectedArtifact.bytes) {
      fail('HASH_MISMATCH', `来源响应长度 (${pinnedBytes.byteLength}) 与提案声明 (${expectedArtifact.bytes}) 不符`);
    }
    bytes = pinnedBytes;
  } else if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const out = new Uint8Array(expectedArtifact.bytes);
    let offset = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value?.byteLength) continue;
        if (offset + value.byteLength > expectedArtifact.bytes) {
          fail('HASH_MISMATCH', '来源响应实际字节数超过提案声明长度');
        }
        out.set(value, offset);
        offset += value.byteLength;
      }
    } finally {
      reader.releaseLock();
    }
    if (offset !== expectedArtifact.bytes) {
      fail('HASH_MISMATCH', `来源响应长度 (${offset}) 与提案声明 (${expectedArtifact.bytes}) 不符`);
    }
    bytes = out;
  } else {
    const buf = new Uint8Array(await response.arrayBuffer());
    if (buf.byteLength !== expectedArtifact.bytes) {
      fail('HASH_MISMATCH', `来源响应长度 (${buf.byteLength}) 与提案声明 (${expectedArtifact.bytes}) 不符`);
    }
    bytes = buf;
  }

  const actualSha = sha256Digest(bytes);
  if (actualSha !== expectedArtifact.sha256) {
    fail('HASH_MISMATCH', `来源归档 SHA-256 (${actualSha}) 与提案声明 (${expectedArtifact.sha256}) 不符`);
  }
  return bytes;
}

export function inspectAndMatchProposal(proposal, zipBytes, options = {}) {
  const signed = proposal.signed;
  const inspected = inspectWeftaleZip(zipBytes, {
    environments: signed.environments,
    expectedPublisherKeyId: signed.publisher.key.keyId,
    limits: options.limits,
  });
  if (inspected.packageId !== signed.id ||
      inspected.packageVersion !== signed.version ||
      inspected.packageKind !== signed.kind) {
    fail('PACK_PROPOSAL_MISMATCH', 'ZIP 内包身份（id/version/kind）与提案外层不一致');
  }
  if (inspected.zipBytes !== signed.artifact.bytes || inspected.zipSha256 !== signed.artifact.sha256) {
    fail('HASH_MISMATCH', 'ZIP 实际长度或摘要与提案声明不一致');
  }
  if (canonicalize(inspected.units) !== canonicalize(signed.units)) {
    fail('PACK_PROPOSAL_MISMATCH', 'ZIP 解包后推导的单元列表、archiveHash 或权限投影与提案声明不一致');
  }
  return { inspected, codeFindings: inspected.codeFindings };
}

function escapeMd(text) {
  return String(text ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('|', '\\|')
    .replaceAll('\r', ' ')
    .replaceAll('\n', ' ');
}

export function renderPreviewMarkdown(report) {
  if (report.action === 'yank') {
    return [
      `### 撤架提单预检通过 · \`${escapeMd(report.id)}\``,
      '',
      `- **版本集合**：${report.versions.map(v => `\`${escapeMd(v)}\``).join(', ')}`,
      `- **发布者密钥指纹**：\`${escapeMd(report.publisherKeyId)}\``,
      `- **撤架原因**：${escapeMd(report.reason)}`,
    ].join('\n');
  }

  const p = report.submission.proposal.signed;
  const tiers = [...new Set(p.units.map(u => u.execution))];
  const lines = [
    `### 上架提单预检通过 · \`${escapeMd(p.id)}@${escapeMd(p.version)}\``,
    '',
    '| 检查项 | 值 |',
    '| --- | --- |',
    `| 包类型 / 分类 | \`${escapeMd(p.kind)}\` / \`${escapeMd(p.category)}\` |`,
    `| 适用环境 / 宿主范围 | ${p.environments.map(e => `\`${escapeMd(e)}\``).join(', ')} / \`${escapeMd(p.hostRange)}\` |`,
    `| 发布者 / 指纹 | ${escapeMd(p.publisher.name)} / \`${escapeMd(p.publisher.key.keyId)}\` |`,
    `| ZIP 摘要 / 字节数 | \`${escapeMd(p.artifact.sha256)}\` (${p.artifact.bytes} B) |`,
    `| 提案规范摘要 | \`${escapeMd(report.proposalSha256)}\` |`,
    `| 目标 Release / 资产 | \`${escapeMd(pluginReleaseTag(p.id))}\` / \`${escapeMd(pluginAssetName(p.artifact.sha256))}\` |`,
    `| 执行等级 | ${tiers.map(t => `\`${escapeMd(t)}\``).join(', ')} |`,
    `| 来源 Commit | \`${escapeMd(p.source.commit)}\` (${escapeMd(p.source.repository)}) |`,
    '',
    `**内含单元（${p.units.length}）**：`,
    ...p.units.map(u => `- \`${escapeMd(u.dir)}\`: \`${escapeMd(u.id)}@${escapeMd(u.version)}\` (${escapeMd(u.kind)} / \`${escapeMd(u.execution)}\` · \`${escapeMd(u.archiveHash)}\`)`),
  ];
  if (report.codeFindings?.length) {
    lines.push('', '**需人工复核的代码扫描提示**：');
    for (const f of report.codeFindings) {
      lines.push(`- [${escapeMd(f.code)}] \`${escapeMd(f.path)}\`: ${escapeMd(f.message)}`);
    }
  }
  return lines.join('\n');
}

export async function runPrCheck({
  filePath,
  submissionBytes,
  actorId,
  ownerRecord,
  policy,
  taxonomy,
  existingVersions,
  existingLedger,
  existingUnitOwners,
  fetchImpl,
  lookupImpl,
  recipeRunner,
  now = Date.now(),
}) {
  const validated = await validateSubmissionFile({
    filePath,
    submissionBytes,
    actorId,
    ownerRecord,
    policy,
    taxonomy,
    existingVersions,
    existingLedger,
    existingUnitOwners,
    now,
  });
  if (validated.action === 'yank') {
    return {
      ...validated,
      codeFindings: [],
      previewMarkdown: renderPreviewMarkdown(validated),
    };
  }
  const zipBytes = await acquireArtifact(
    validated.submission.proposal.signed.source,
    validated.submission.proposal.signed.artifact,
    { fetchImpl, lookupImpl, recipeRunner },
  );
  const { inspected, codeFindings } = inspectAndMatchProposal(validated.submission.proposal, zipBytes, {
    limits: policy?.zip ? {
      extractedBytes: policy.zip.maxExtractedBytes,
      fileBytes: policy.zip.maxFileBytes,
      fileCount: policy.zip.maxFileCount,
      ratio: policy.zip.maxRatio,
    } : undefined,
  });
  const report = { ...validated, inspected, codeFindings };
  return {
    ...report,
    previewMarkdown: renderPreviewMarkdown(report),
  };
}

async function runCli() {
  const args = process.argv.slice(2);
  const opts = {};
  for (let i = 0; i < args.length; i += 2) {
    const k = args[i], v = args[i + 1];
    if (!k?.startsWith('--') || !v) fail('CLI_USAGE', '用法: pr-validate --submission <submissions/...> [--submission-file <path>] [--actor-id <num>] [--repo-root <dir>]');
    opts[k.slice(2)] = v;
  }
  if (!opts.submission) fail('CLI_USAGE', '缺少 --submission 参数');
  const repoRoot = opts['repo-root'] ? resolve(opts['repo-root']) : REPO_ROOT;
  const relPath = opts.submission.replaceAll('\\', '/');
  const nsMatch = SUBMISSION_PATH.exec(relPath);
  if (!nsMatch) fail('SUBMISSION_PATH_INVALID', `提单路径须符合 submissions/<namespace>/<id>.json：${relPath}`);

  const { limits, taxonomy } = await loadAdmissionPolicy(repoRoot);
  const actualFile = opts['submission-file'] ? resolve(opts['submission-file']) : resolve(repoRoot, relPath);
  const submissionBytes = new Uint8Array(await readFile(actualFile));
  let ownerRecord;
  try {
    ownerRecord = JSON.parse(await readFile(resolve(repoRoot, `policy/owners/${nsMatch[1]}.json`), 'utf8'));
  } catch {
    fail('OWNER_NOT_REGISTERED', `未找到命名空间所有者文件：policy/owners/${nsMatch[1]}.json`);
  }
  const actorId = opts['actor-id'] !== undefined ? Number(opts['actor-id']) : undefined;
  const result = await runPrCheck({
    filePath: relPath,
    submissionBytes,
    actorId,
    ownerRecord,
    policy: limits,
    taxonomy,
  });
  process.stdout.write(JSON.stringify({ ok: true, id: result.id, action: result.action, previewMarkdown: result.previewMarkdown }, null, 2) + '\n');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli().catch(err => {
    const safe = err instanceof RegistryError ? err : new RegistryError('INTERNAL_ERROR', String(err?.message ?? err));
    process.stderr.write(JSON.stringify({ ok: false, error: { code: safe.code, message: safe.message, path: safe.path } }) + '\n');
    process.exitCode = 1;
  });
}

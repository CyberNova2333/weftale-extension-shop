import {
  acceptCatalogHead, acceptRevocationList, parseStrictJSON, satisfiesRange,
  validateDocument, verifyManifest, verifyReference,
} from '../protocol/index.mjs';
import { fail } from '../protocol/errors.mjs';
import { highestExecutionTier, matchRevocation } from './revocation.mjs';

export const MAX_CLOSURE_PACKAGES = 128;
export const MAX_CLOSURE_DEPTH = 16;

/**
 * 在已排序的不重叠 CatalogDirectory.pages 闭区间上二分查找目标扩展 ID 所属分片。
 */
export function findCatalogPageForId(directory, id) {
  const pages = directory?.pages ?? [];
  let lo = 0;
  let hi = pages.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const entry = pages[mid];
    if (id < entry.firstId) {
      hi = mid - 1;
    } else if (id > entry.lastId) {
      lo = mid + 1;
    } else {
      return entry.page;
    }
  }
  return null;
}

async function loadVerifiedObject({ fetchObject, ref, kind, subtle }) {
  const bytes = await fetchObject(ref, kind);
  await verifyReference(bytes, ref, { subtle });
  const doc = parseStrictJSON(bytes, { canonical: true, maxBytes: Math.max(ref.bytes, 1024) });
  return validateDocument(doc, { kind });
}

/**
 * 从已签目录、吊销列表和内容寻址清单全量验证并求解当前宿主环境下的精确依赖闭包。
 */
export async function resolveInstallClosure({
  target,
  environment,
  hostVersion,
  trustedRoot,
  retiredApprovals = [],
  signedHead,
  signedRevocationList,
  fetchObject,
  existingUnitOwners,
  existingPackageSpecs,
  now = Date.now(),
  subtle,
  fallback,
}) {
  if (environment !== 'browser' && environment !== 'desktop') {
    fail('UNSUPPORTED_ENV', `不支持的目标宿主环境：${environment}`);
  }
  if (typeof hostVersion !== 'string' || !hostVersion) {
    fail('UNSUPPORTED_ENV', '必须提供有效的宿主版本号');
  }
  if (typeof fetchObject !== 'function') {
    fail('INVALID_INPUT', '缺少 fetchObject(ref, kind) 获取回调函数');
  }

  const intent = validateDocument(target, { kind: 'install-intent' });

  // 1. 复核目录头与独立吊销全集签名及水位
  const headAccepted = await acceptCatalogHead(signedHead, {
    trustedRoot,
    now,
    subtle,
    fallback,
  });
  const revAccepted = await acceptRevocationList(signedRevocationList, {
    trustedRoot,
    minSequence: headAccepted.document.signed.minRevocationSequence,
    now,
    subtle,
    fallback,
  });

  const revocations = revAccepted.document.signed.entries;
  const rootVersion = headAccepted.document.signed.rootVersion;
  const catalogSequence = headAccepted.document.signed.sequence;
  const revocationSequence = revAccepted.document.signed.sequence;

  // 2. 沿已验证索引 -> 目录 -> 二分分片 -> 详情逐层取证
  const indexDoc = await loadVerifiedObject({
    fetchObject,
    ref: headAccepted.document.signed.index,
    kind: 'catalog-index',
    subtle,
  });
  const dirDoc = await loadVerifiedObject({
    fetchObject,
    ref: indexDoc.directory,
    kind: 'catalog-directory',
    subtle,
  });

  const pageCache = new Map();
  const detailCache = new Map();

  async function lookupCatalogVersionRow(pkgId, version) {
    const pageRef = findCatalogPageForId(dirDoc, pkgId);
    if (!pageRef) return { status: 'no-page', row: null };
    let pageDoc = pageCache.get(pageRef.sha256);
    if (!pageDoc) {
      pageDoc = await loadVerifiedObject({
        fetchObject,
        ref: pageRef,
        kind: 'catalog-page',
        subtle,
      });
      pageCache.set(pageRef.sha256, pageDoc);
    }
    const card = pageDoc.items.find(item => item.id === pkgId);
    if (!card) return { status: 'no-card', row: null };
    let detailDoc = detailCache.get(card.detail.sha256);
    if (!detailDoc) {
      detailDoc = await loadVerifiedObject({
        fetchObject,
        ref: card.detail,
        kind: 'catalog-detail',
        subtle,
      });
      if (detailDoc.id !== pkgId) {
        fail('HASH_MISMATCH', `目录详情 ID (${detailDoc.id}) 与预期 ${pkgId} 不符`);
      }
      detailCache.set(card.detail.sha256, detailDoc);
    }
    const row = detailDoc.versions.find(v => v.version === version) ?? null;
    return { status: row ? 'found' : 'no-version', row };
  }

  const rootLookup = await lookupCatalogVersionRow(intent.id, intent.version);
  if (rootLookup.status === 'no-page') {
    fail('HOST_REJECTED', `目录中不存在扩展：${intent.id}`);
  }
  if (rootLookup.status === 'no-card') {
    fail('HOST_REJECTED', `对应分片中不存在扩展卡片：${intent.id}`);
  }
  const versionRow = rootLookup.row;
  if (!versionRow) {
    fail('HOST_REJECTED', `详情中不存在目标版本：${intent.id}@${intent.version}`);
  }
  if (versionRow.state !== 'listed') {
    fail('HOST_REJECTED', `目标版本 ${intent.id}@${intent.version} 已被撤架（${versionRow.state}）`);
  }
  if (intent.manifestSha256 && versionRow.manifest.sha256 !== intent.manifestSha256) {
    fail('HASH_MISMATCH', '安装意图携带的清单摘要与当前签名快照不符');
  }
  if (!versionRow.environments.includes(environment) || !satisfiesRange(hostVersion, versionRow.hostRange)) {
    fail('UNSUPPORTED_ENV', `目标版本不支持当前 ${environment} 宿主版本 ${hostVersion}`);
  }

  // 3. 验证根清单与递推闭包
  async function loadAndVerifyManifest(ref, expectedId, expectedVersion) {
    const bytes = await fetchObject(ref, 'manifest');
    await verifyReference(bytes, ref, { subtle });
    const verified = await verifyManifest(bytes, {
      trustedRoot,
      retiredApprovals,
      now,
      subtle,
      fallback,
    });
    const body = verified.document.signed;
    if (expectedId && body.id !== expectedId) {
      fail('HASH_MISMATCH', `清单 ID (${body.id}) 与预期 ${expectedId} 不符`);
    }
    if (expectedVersion && body.version !== expectedVersion) {
      fail('HASH_MISMATCH', `清单版本 (${body.version}) 与预期 ${expectedVersion} 不符`);
    }
    return { manifest: verified.document, manifestRef: ref };
  }

  const rootLoaded = await loadAndVerifyManifest(versionRow.manifest, intent.id, intent.version);
  const rootBody = rootLoaded.manifest.signed;
  if (!rootBody.environments.includes(environment) || !satisfiesRange(hostVersion, rootBody.hostRange)) {
    fail('UNSUPPORTED_ENV', `清单声明不支持当前宿主 ${environment}@${hostVersion}`);
  }
  const rootRevocations = matchRevocation(rootLoaded.manifest, revocations);
  if (rootRevocations.length > 0) {
    fail('REVOKED', `目标包命中安全吊销规则：${rootRevocations.map(r => r.ruleId).join(', ')}`);
  }

  const resolvedNodes = new Map();
  const visiting = new Set();
  const activeUnitOwners = new Map();
  if (existingUnitOwners instanceof Map) {
    for (const [uid, owner] of existingUnitOwners.entries()) {
      activeUnitOwners.set(uid, owner);
    }
  } else if (existingUnitOwners && typeof existingUnitOwners === 'object') {
    for (const [uid, owner] of Object.entries(existingUnitOwners)) {
      if (typeof owner === 'string') activeUnitOwners.set(uid, owner);
    }
  }
  const existingSpecMap = new Map();
  if (existingPackageSpecs instanceof Map) {
    for (const [pid, spec] of existingPackageSpecs.entries()) {
      existingSpecMap.set(pid, spec);
    }
  } else if (existingPackageSpecs && typeof existingPackageSpecs === 'object') {
    for (const [pid, spec] of Object.entries(existingPackageSpecs)) {
      if (spec && typeof spec === 'object') existingSpecMap.set(pid, spec);
    }
  }
  const droppedOptional = [];
  const loadOrder = [];

  async function resolveNode(loaded, depth) {
    if (depth > MAX_CLOSURE_DEPTH) {
      fail('DEPENDENCY_CONFLICT', `依赖闭包深度超过上限 ${MAX_CLOSURE_DEPTH}`);
    }
    const body = loaded.manifest.signed;
    const pkgId = body.id;

    if (visiting.has(pkgId)) {
      fail('DEPENDENCY_CONFLICT', `依赖闭包存在环：${pkgId}`);
    }

    if (pkgId !== intent.id) {
      const installedSpec = existingSpecMap.get(pkgId);
      if (installedSpec && (installedSpec.version !== body.version || installedSpec.manifestSha256 !== loaded.manifestRef.sha256)) {
        fail('DEPENDENCY_CONFLICT', `扩展 ${pkgId}@${body.version} 与已安装版本 ${installedSpec.version} 冲突`);
      }
    }

    const existing = resolvedNodes.get(pkgId);
    if (existing) {
      if (existing.version !== body.version || existing.manifestRef.sha256 !== loaded.manifestRef.sha256) {
        fail('DEPENDENCY_CONFLICT', `扩展 ${pkgId} 在同一闭包中出现版本冲突 (${existing.version} vs ${body.version})`);
      }
      return existing;
    }

    if (resolvedNodes.size >= MAX_CLOSURE_PACKAGES) {
      fail('DEPENDENCY_CONFLICT', `依赖闭包总包数超过上限 ${MAX_CLOSURE_PACKAGES}`);
    }

    // 校验跨包活动单元 ID 不得重复
    for (const unit of body.units) {
      const prevOwner = activeUnitOwners.get(unit.id);
      if (prevOwner && prevOwner !== pkgId) {
        fail('DEPENDENCY_CONFLICT', `活动单元 ID (${unit.id}) 在不同包 (${prevOwner}, ${pkgId}) 之间重复`);
      }
      activeUnitOwners.set(unit.id, pkgId);
    }

    visiting.add(pkgId);
    const chosenDepIds = [];

    for (const dep of body.dependencies) {
      if (!dep.environments.includes(environment)) continue;

      const depLookup = await lookupCatalogVersionRow(dep.id, dep.version);
      if (!depLookup.row) {
        if (dep.optional) {
          droppedOptional.push({
            id: dep.id,
            version: dep.version,
            reason: 'UNLISTED',
          });
          continue;
        }
        fail('HOST_REJECTED', `目录中不存在必需依赖：${dep.id}@${dep.version}`);
      }
      if (depLookup.row.manifest.sha256 !== dep.manifest.sha256 ||
          depLookup.row.manifest.bytes !== dep.manifest.bytes) {
        fail('HASH_MISMATCH', `依赖 ${dep.id}@${dep.version} 的清单引用与当前目录快照不符`);
      }
      if (depLookup.row.state !== 'listed') {
        if (dep.optional) {
          droppedOptional.push({
            id: dep.id,
            version: dep.version,
            reason: 'YANKED',
          });
          continue;
        }
        fail('HOST_REJECTED', `必需依赖 ${dep.id}@${dep.version} 已被撤架（${depLookup.row.state}）`);
      }

      const depLoaded = await loadAndVerifyManifest(dep.manifest, dep.id, dep.version);
      const depBody = depLoaded.manifest.signed;

      if (!satisfiesRange(depBody.version, dep.range)) {
        fail('DEPENDENCY_CONFLICT', `依赖 ${dep.id}@${depBody.version} 不满足声明区间 ${dep.range}`);
      }

      if (!depBody.environments.includes(environment) || !satisfiesRange(hostVersion, depBody.hostRange)) {
        if (dep.optional) {
          droppedOptional.push({
            id: dep.id,
            version: dep.version,
            reason: 'UNSUPPORTED_ENV',
          });
          continue;
        }
        fail('UNSUPPORTED_ENV', `必需依赖 ${dep.id}@${depBody.version} 不兼容当前宿主 ${environment}@${hostVersion}`);
      }

      const depRevs = matchRevocation(depLoaded.manifest, revocations);
      if (depRevs.length > 0) {
        if (dep.optional) {
          droppedOptional.push({
            id: dep.id,
            version: dep.version,
            reason: 'REVOKED',
            ruleIds: depRevs.map(r => r.ruleId),
          });
          continue;
        }
        fail('REVOKED', `必需依赖 ${dep.id}@${dep.version} 命中安全吊销规则：${depRevs.map(r => r.ruleId).join(', ')}`);
      }

      if (!chosenDepIds.includes(dep.id)) {
        chosenDepIds.push(dep.id);
      }
      await resolveNode(depLoaded, depth + 1);
    }

    visiting.delete(pkgId);

    const record = {
      id: pkgId,
      version: body.version,
      manifestRef: loaded.manifestRef,
      manifest: loaded.manifest,
      executionTier: highestExecutionTier(loaded.manifest),
      zipSha256: body.artifact.sha256,
      zipBytes: body.artifact.bytes,
      dependencies: chosenDepIds,
    };
    resolvedNodes.set(pkgId, record);
    loadOrder.push(record);
    return record;
  }

  await resolveNode(rootLoaded, 1);

  const graph = loadOrder.map(item => ({
    id: item.id,
    version: item.version,
    manifest: item.manifestRef,
    zipSha256: item.zipSha256,
    dependencies: item.dependencies,
  }));

  const manifestsById = Object.fromEntries(loadOrder.map(item => [item.id, item.manifest]));
  const requiresTrustedRealm = loadOrder.some(item => item.executionTier === 'trusted-realm');

  return Object.freeze({
    packageId: intent.id,
    version: intent.version,
    environment,
    hostVersion,
    rootVersion,
    catalogSequence,
    revocationSequence,
    requiresTrustedRealm,
    loadOrder: Object.freeze(loadOrder),
    unloadOrder: Object.freeze([...loadOrder].reverse()),
    graph: Object.freeze(graph),
    manifestsById: Object.freeze(manifestsById),
    droppedOptional: Object.freeze(droppedOptional),
  });
}

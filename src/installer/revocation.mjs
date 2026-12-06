import { satisfiesRange } from '../protocol/index.mjs';

const TIER_RANK = Object.freeze({
  data: 0,
  'isolated-codec': 1,
  'trusted-realm': 2,
});

function selectorMatchesManifest(manifest, selector) {
  const body = manifest?.signed;
  if (!body || !selector) return false;
  const units = Array.isArray(body.units) ? body.units : [];

  if (selector.kind === 'id') {
    if (body.id === selector.id) return true;
    return units.some(u => u.id === selector.id);
  }
  if (selector.kind === 'versions') {
    if (body.id === selector.id) {
      try {
        if (satisfiesRange(body.version, selector.range)) return true;
      } catch {
        // 防御性忽略非法 SemVer
      }
    }
    return units.some(u => {
      if (u.id !== selector.id) return false;
      try {
        return satisfiesRange(u.version, selector.range);
      } catch {
        return false;
      }
    });
  }
  if (selector.kind === 'zip') {
    return body.artifact?.sha256 === selector.sha256;
  }
  if (selector.kind === 'unit-hash') {
    return units.some(u => u.archiveHash === selector.archiveHash);
  }
  if (selector.kind === 'key') {
    if (selector.role === 'publisher') {
      const pubSigKey = Array.isArray(manifest.signatures) ? manifest.signatures[0]?.keyId : undefined;
      return body.publisher?.key?.keyId === selector.keyId || pubSigKey === selector.keyId;
    }
    if (selector.role === 'release') {
      const relSigKey = Array.isArray(manifest.signatures) ? manifest.signatures[1]?.keyId : undefined;
      return relSigKey === selector.keyId;
    }
  }
  return false;
}

/**
 * 依据 Registry v1 吊销判定语义，对比外层包、所有内嵌单元、ZIP 摘要、归档摘要与发布/发行密钥。
 */
export function matchRevocation(manifest, revocations = []) {
  if (!manifest || !Array.isArray(revocations) || revocations.length === 0) return [];
  const matched = [];
  const seenIds = new Set();
  for (const rule of revocations) {
    if (!rule || !selectorMatchesManifest(manifest, rule.selector)) continue;
    const dedupKey = rule.ruleId ?? JSON.stringify(rule);
    if (seenIds.has(dedupKey)) continue;
    seenIds.add(dedupKey);
    matched.push(rule);
  }
  return matched;
}

/**
 * 根据清单真实单元声明推算归档包的最高执行级别（不允许下调）。
 */
export function highestExecutionTier(manifest) {
  let highest = 'data';
  for (const unit of manifest?.signed?.units ?? []) {
    const tier = unit?.execution;
    if (tier && Object.hasOwn(TIER_RANK, tier) && TIER_RANK[tier] > TIER_RANK[highest]) {
      highest = tier;
    }
  }
  return highest;
}

/**
 * 巡检商店托管的已激活 InstallReceipt 图：识别直接或经依赖命中吊销规则的活动 root，
 * 并判定是否存在运行中 trusted-realm 代码单元（须隔离并要求从干净外壳重启）。
 */
export function evaluateRuntimeRevocations({ activeReceipts = [], manifestsByKey, revocations = [] }) {
  const affectedPackages = [];
  let requiresCleanRestart = false;

  for (const receipt of activeReceipts) {
    const graph = Array.isArray(receipt?.graph) ? receipt.graph : [];
    const matchedNodes = [];
    let rootHasTrustedRealm = false;

    for (const node of graph) {
      const key = `${node.id}@${node.version}`;
      const manifest = manifestsByKey instanceof Map
        ? manifestsByKey.get(key) ?? manifestsByKey.get(node.manifest?.sha256)
        : manifestsByKey?.[key] ?? manifestsByKey?.[node.manifest?.sha256];
      if (!manifest) continue;
      if (highestExecutionTier(manifest) === 'trusted-realm') {
        rootHasTrustedRealm = true;
      }
      const matched = matchRevocation(manifest, revocations);
      if (matched.length > 0) {
        matchedNodes.push({
          id: node.id,
          version: node.version,
          executionTier: highestExecutionTier(manifest),
          rules: matched,
        });
      }
    }

    if (matchedNodes.length > 0) {
      const nodeHasTrusted = matchedNodes.some(n => n.executionTier === 'trusted-realm') || rootHasTrustedRealm;
      if (nodeHasTrusted) requiresCleanRestart = true;
      affectedPackages.push({
        packageId: receipt.packageId,
        environment: receipt.environment,
        generation: receipt.generation,
        requiresCleanRestart: nodeHasTrusted,
        matchedNodes,
      });
    }
  }

  return Object.freeze({
    affectedPackages: Object.freeze(affectedPackages),
    requiresCleanRestart,
  });
}

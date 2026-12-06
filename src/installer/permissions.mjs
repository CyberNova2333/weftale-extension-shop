import { canonicalize, sha256 } from '../protocol/index.mjs';
import { highestExecutionTier } from './revocation.mjs';

const TIER_RANK = Object.freeze({
  data: 0,
  'isolated-codec': 1,
  'trusted-realm': 2,
});

function sortStrings(arr) {
  return [...(arr ?? [])].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function summarizeUnit(unit) {
  const perms = unit.permissions ?? {};
  const writes = perms.writes ?? {};
  return {
    id: unit.id,
    dir: unit.dir,
    kind: unit.kind,
    execution: unit.execution,
    archiveHash: unit.archiveHash,
    permissions: {
      caps: [...(perms.caps ?? [])]
        .map(c => ({ name: c.name, optional: Boolean(c.optional) }))
        .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
      registers: [...(perms.registers ?? [])]
        .map(r => ({
          slot: r.slot,
          name: r.name,
          ...(r.formats ? { formats: sortStrings(r.formats) } : {}),
        }))
        .sort((a, b) => (`${a.slot}\0${a.name}` < `${b.slot}\0${b.name}` ? -1 : 1)),
      writes: {
        hooks: [...(writes.hooks ?? [])]
          .map(h => ({ slot: h.slot, phase: h.phase }))
          .sort((a, b) => (`${a.slot}\0${a.phase}` < `${b.slot}\0${b.phase}` ? -1 : 1)),
        intercepts: sortStrings(writes.intercepts),
        isolateProvides: sortStrings(writes.isolateProvides),
        invokes: sortStrings(writes.invokes),
      },
      flagNamespaces: sortStrings(perms.flagNamespaces),
      persistence: perms.persistence ?? null,
    },
  };
}

/**
 * 为已解出的闭包构造按包与单元严格排序的静态权限视图。
 */
export function summarizeClosurePermissions(closure) {
  const packages = [...(closure?.loadOrder ?? [])]
    .map(node => {
      const signed = node.manifest.signed;
      const tier = highestExecutionTier(node.manifest);
      const units = [...signed.units]
        .map(summarizeUnit)
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      return {
        id: signed.id,
        version: signed.version,
        publisherName: signed.publisher.name,
        publisherKeyId: signed.publisher.key.keyId,
        executionTier: tier,
        units,
      };
    })
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  return Object.freeze({
    schema: 1,
    requiresTrustedRealm: packages.some(p => p.executionTier === 'trusted-realm'),
    packages: Object.freeze(packages),
  });
}

const encoder = new TextEncoder();

/**
 * 计算授权摘要 `grantedPermissionsSha256`（绑定 InstallReceipt 与单次操作批准）。
 */
export async function computeGrantedPermissionsDigest(summary, options = {}) {
  const bytes = encoder.encode(canonicalize(summary));
  return sha256(bytes, options);
}

function diffLists(prevArr, nextArr, keyFn = item => item) {
  const prevMap = new Map(prevArr.map(item => [keyFn(item), item]));
  const nextMap = new Map(nextArr.map(item => [keyFn(item), item]));
  const added = [];
  const removed = [];
  for (const [k, v] of nextMap.entries()) {
    if (!prevMap.has(k)) added.push(v);
  }
  for (const [k, v] of prevMap.entries()) {
    if (!nextMap.has(k)) removed.push(v);
  }
  return { added, removed };
}

/**
 * 计算更新/重装前后两个闭包权限摘要的结构化差异与风险升级提示。
 */
export function diffClosurePermissions(previousSummary, nextSummary) {
  const prevPkgs = new Map((previousSummary?.packages ?? []).map(p => [p.id, p]));
  const nextPkgs = new Map((nextSummary?.packages ?? []).map(p => [p.id, p]));

  const addedPackages = [];
  const removedPackages = [];
  const tierEscalations = [];
  const publisherChanges = [];
  const unitChanges = [];

  for (const [id, nextPkg] of nextPkgs.entries()) {
    const prevPkg = prevPkgs.get(id);
    if (!prevPkg) {
      addedPackages.push({
        id,
        version: nextPkg.version,
        executionTier: nextPkg.executionTier,
        publisherKeyId: nextPkg.publisherKeyId,
      });
    } else {
      if (TIER_RANK[nextPkg.executionTier] > TIER_RANK[prevPkg.executionTier]) {
        tierEscalations.push({
          id,
          from: prevPkg.executionTier,
          to: nextPkg.executionTier,
        });
      }
      if (prevPkg.publisherKeyId !== nextPkg.publisherKeyId) {
        publisherChanges.push({
          id,
          fromKeyId: prevPkg.publisherKeyId,
          toKeyId: nextPkg.publisherKeyId,
        });
      }
    }

    const prevUnits = new Map((prevPkg?.units ?? []).map(u => [u.id, u]));
    const nextUnits = new Map((nextPkg.units ?? []).map(u => [u.id, u]));

    for (const [uid, nu] of nextUnits.entries()) {
      const pu = prevUnits.get(uid);
      if (!pu) {
        unitChanges.push({
          packageId: id,
          unitId: uid,
          change: 'added',
          permissions: nu.permissions,
        });
        continue;
      }

      const caps = diffLists(pu.permissions.caps, nu.permissions.caps, c => `${c.name}:${c.optional}`);
      const registers = diffLists(
        pu.permissions.registers,
        nu.permissions.registers,
        r => `${r.slot}\0${r.name}\0${(r.formats ?? []).join(',')}`,
      );
      const hooks = diffLists(
        pu.permissions.writes.hooks,
        nu.permissions.writes.hooks,
        h => `${h.slot}\0${h.phase}`,
      );
      const intercepts = diffLists(pu.permissions.writes.intercepts, nu.permissions.writes.intercepts);
      const isolateProvides = diffLists(pu.permissions.writes.isolateProvides, nu.permissions.writes.isolateProvides);
      const invokes = diffLists(pu.permissions.writes.invokes, nu.permissions.writes.invokes);
      const flagNamespaces = diffLists(pu.permissions.flagNamespaces, nu.permissions.flagNamespaces);
      const persistenceChanged = pu.permissions.persistence !== nu.permissions.persistence
        ? { from: pu.permissions.persistence, to: nu.permissions.persistence }
        : null;

      if (caps.added.length || caps.removed.length ||
          registers.added.length || registers.removed.length ||
          hooks.added.length || hooks.removed.length ||
          intercepts.added.length || intercepts.removed.length ||
          isolateProvides.added.length || isolateProvides.removed.length ||
          invokes.added.length || invokes.removed.length ||
          flagNamespaces.added.length || flagNamespaces.removed.length ||
          persistenceChanged) {
        unitChanges.push({
          packageId: id,
          unitId: uid,
          change: 'modified',
          caps,
          registers,
          hooks,
          intercepts,
          isolateProvides,
          invokes,
          flagNamespaces,
          persistenceChanged,
        });
      }
    }
  }

  for (const [id, prevPkg] of prevPkgs.entries()) {
    if (!nextPkgs.has(id)) {
      removedPackages.push({ id, version: prevPkg.version });
    }
  }

  return Object.freeze({
    hasEscalation: addedPackages.length > 0 || tierEscalations.length > 0 || publisherChanges.length > 0 || unitChanges.length > 0,
    addedPackages: Object.freeze(addedPackages),
    removedPackages: Object.freeze(removedPackages),
    tierEscalations: Object.freeze(tierEscalations),
    publisherChanges: Object.freeze(publisherChanges),
    unitChanges: Object.freeze(unitChanges),
  });
}

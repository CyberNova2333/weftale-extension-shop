/**
 * GitHub Pages 静态目录树与月度状态账本构建器：
 * - 从不可变账本与审核提单生成完整规范 JCS /v1/ 静态元数据树；
 * - 执行三方水位对账与全量不可变只增保留门禁；
 * - 支持紧急吊销快速通道（复用既有前端与目录对象，仅重签 /v1/revocations.json）。
 */
import { createPrivateKey } from 'node:crypto';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  RegistryError, acceptCatalogHead, acceptRevocationList, canonicalize, compareVersions,
  isStableVersion, parseStrictJSON, validateDocument, verifyManifest, verifyRoot,
} from '../../src/protocol/index.mjs';
import { fail } from '../../src/protocol/errors.mjs';
import { nodeVerifyFallback, requireAllowedAlgorithm, sha256Digest, signRegistryBody } from '../../src/cli/crypto.mjs';

const MAX_INDEX_BYTES = 32 * 1024;
const MAX_PAGE_BYTES = 128 * 1024;
const MAX_FEATURED = 12;
const HEAD_TTL_MS = 24 * 60 * 60 * 1000;
const REVOCATION_TTL_MS = 6 * 60 * 60 * 1000;

function utcIso(ms) {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function emptyLedger(rootVersion) {
  return {
    schema: 1,
    rootVersion,
    catalogSequence: 0,
    revocationSequence: 0,
    headSha256: null,
    revocationSha256: null,
    packages: {},
    featuredIds: [],
    versionBindings: {},
    unitBindings: {},
    unitOwners: {},
    revocations: [],
    immutableFiles: {},
    siteBundle: null,
  };
}

function jsonRecord(obj) {
  const text = canonicalize(obj);
  const bytes = new Uint8Array(Buffer.from(text, 'utf8'));
  const sha256 = sha256Digest(bytes);
  return { text, bytes, sha256, ref: { sha256, bytes: bytes.length } };
}

function isImmutablePath(relPath) {
  return relPath.startsWith('v1/roots/') ||
    relPath.startsWith('v1/bindings/') ||
    relPath.startsWith('v1/units/') ||
    relPath.startsWith('v1/history/') ||
    relPath.startsWith('v1/objects/sha256/');
}

function normalizeExistingMap(existingFiles) {
  const out = new Map();
  if (!existingFiles) return out;
  const entries = existingFiles instanceof Map ? existingFiles.entries() : Object.entries(existingFiles);
  for (const [k, v] of entries) {
    const clean = k.replaceAll('\\', '/').replace(/^\/+/, '');
    out.set(clean, v instanceof Uint8Array ? new Uint8Array(v) : new Uint8Array(v));
  }
  return out;
}

/**
 * 不可变只增保留门禁 + 三方水位一致性门禁：
 * 1. 若存在在线水位，要求 previousLedger === liveWatermark < nextLedger。
 * 2. 历史上已公开的所有不可变文件（roots/bindings/units/history/objects）必须 100% 存在且逐字节一致。
 */
export function verifyPreservationGate({ previousLedger, liveWatermark, nextLedger, nextFiles }) {
  if (previousLedger && previousLedger.catalogSequence > 0 && liveWatermark) {
    if (previousLedger.catalogSequence !== liveWatermark.catalogSequence ||
        previousLedger.revocationSequence !== liveWatermark.revocationSequence ||
        previousLedger.headSha256 !== liveWatermark.headSha256 ||
        previousLedger.revocationSha256 !== liveWatermark.revocationSha256) {
      fail('WATERMARK_MISMATCH', '三方水位对账失败：账本记录与当前公网在线头或吊销水位不一致');
    }
  }
  if (previousLedger) {
    if (nextLedger.catalogSequence < previousLedger.catalogSequence ||
        nextLedger.revocationSequence < previousLedger.revocationSequence) {
      fail('WATERMARK_ROLLBACK', '新快照序号低于既有账本水位');
    }
    for (const [relPath, expected] of Object.entries(previousLedger.immutableFiles ?? {})) {
      const actualBytes = nextFiles.get(relPath);
      if (!actualBytes) {
        fail('PRESERVATION_VIOLATION', `不可变历史对象缺失，拒绝部署：${relPath}`);
      }
      if (actualBytes.length !== expected.bytes || sha256Digest(actualBytes) !== expected.sha256) {
        fail('PRESERVATION_VIOLATION', `不可变历史对象发生字节变化，拒绝部署：${relPath}`);
      }
    }
  }
  return true;
}

function buildCardForPackage(pkg, detailRef) {
  const sorted = [...pkg.versions].sort((a, b) => compareVersions(b.version, a.version));
  const listed = sorted.filter(v => v.state === 'listed');
  const stableListed = listed.find(v => isStableVersion(v.version));
  const display = stableListed ?? listed[0] ?? sorted[0];
  const envSet = new Set();
  if (listed.length > 0) {
    for (const item of listed) {
      for (const env of item.environments) envSet.add(env);
    }
  }
  const environments = ['browser', 'desktop'].filter(e => envSet.has(e));
  return {
    id: pkg.id,
    name: display.name,
    summary: display.summary,
    kind: display.kind,
    category: display.category,
    tags: [...display.tags],
    environments,
    latestStable: stableListed ? stableListed.version : null,
    listed: listed.length > 0,
    detail: detailRef,
  };
}

function paginateCards(cards) {
  if (cards.length === 0) return [];
  const pages = [];
  let bucket = [];

  for (const card of cards) {
    const candidate = [...bucket, card];
    const doc = { schema: 1, registry: 'weftale.official', type: 'catalog-page', items: candidate };
    const size = Buffer.byteLength(canonicalize(doc), 'utf8');
    if (size <= MAX_PAGE_BYTES) {
      bucket = candidate;
      continue;
    }
    if (bucket.length === 0) {
      fail('CATALOG_LIMIT', `单张卡片超出 128 KiB 分页预算：${card.id}`);
    }
    pages.push({ schema: 1, registry: 'weftale.official', type: 'catalog-page', items: bucket });
    bucket = [card];
  }
  if (bucket.length > 0) {
    pages.push({ schema: 1, registry: 'weftale.official', type: 'catalog-page', items: bucket });
  }
  return pages;
}

function resolveUnitOwnerMap(ledger, files) {
  const owners = {};
  if (ledger?.unitOwners && typeof ledger.unitOwners === 'object') {
    for (const [uid, entry] of Object.entries(ledger.unitOwners)) {
      if (entry && typeof entry.packageId === 'string' && typeof entry.publisherKeyId === 'string') {
        owners[uid] = { packageId: entry.packageId, publisherKeyId: entry.publisherKeyId };
      }
    }
  }
  if (ledger?.packages && files instanceof Map) {
    for (const [pkgId, pkg] of Object.entries(ledger.packages)) {
      for (const ver of pkg.versions ?? []) {
        const mSha = ver.manifestRef?.sha256;
        if (!mSha) continue;
        const mBytes = files.get(`v1/objects/sha256/${mSha.slice(7)}.json`);
        if (!mBytes) continue;
        const mDoc = parseStrictJSON(mBytes, { canonical: true });
        const pubKeyId = mDoc?.signed?.publisher?.key?.keyId;
        if (!pubKeyId) continue;
        for (const u of mDoc?.signed?.units ?? []) {
          if (!Object.hasOwn(owners, u.id)) {
            owners[u.id] = { packageId: pkgId, publisherKeyId: pubKeyId };
          }
        }
      }
    }
  }
  return owners;
}

export async function buildCatalogRelease({
  previousLedger,
  liveWatermark,
  rootDocument,
  submissions = [],
  revocationsAdd = [],
  featuredIds,
  keys,
  now = Math.floor(Date.now() / 1000) * 1000,
  mergeCommit = '0'.repeat(40),
  existingFiles,
  preserveExistingRevocation = false,
}) {
  const nowSecMs = Math.floor(now / 1000) * 1000;
  const rootRec = jsonRecord(rootDocument);
  validateDocument(rootDocument, { kind: 'root' });
  await verifyRoot(rootRec.bytes, { trustedRoot: rootDocument, now: nowSecMs, fallback: nodeVerifyFallback });
  const rootVersion = rootDocument.signed.version;

  const ledgerPrev = previousLedger ? clone(previousLedger) : emptyLedger(rootVersion);
  const nextLedger = clone(ledgerPrev);
  nextLedger.rootVersion = rootVersion;
  const files = normalizeExistingMap(existingFiles);
  nextLedger.unitOwners = resolveUnitOwnerMap(nextLedger, files);

  // 写入并记录当前可信根。
  const rootRelPath = `v1/roots/${rootVersion}.json`;
  files.set(rootRelPath, rootRec.bytes);
  nextLedger.immutableFiles[rootRelPath] = { sha256: rootRec.sha256, bytes: rootRec.bytes.length };

  // 1. 合并审定后的上架（待签或已由隔离 release-signing 环境预签）/ 撤架提单
  for (const sub of submissions) {
    if (sub.action === 'publish' || sub.action === 'publish-signed') {
      const preSigned = sub.action === 'publish-signed';
      if (!preSigned) validateDocument(sub, { kind: 'submission' });
      const manifestInput = preSigned ? sub.manifest : null;
      const proposal = preSigned ? null : sub.proposal;
      const body = preSigned ? manifestInput.signed : proposal.signed;
      const proposalSha256 = preSigned
        ? sub.proposalSha256
        : sha256Digest(Buffer.from(canonicalize(proposal), 'utf8'));
      const vbKey = `${body.id}@${body.version}`;
      const vbPath = `v1/bindings/${body.id}/${body.version}.json`;

      let manifestBytes;
      let manifestRef;
      if (Object.hasOwn(nextLedger.versionBindings, vbKey)) {
        const existingVbRaw = files.get(vbPath);
        if (!existingVbRaw) fail('LEDGER_CORRUPT', `缺少既有 VersionBinding 文件：${vbPath}`);
        const existingVb = parseStrictJSON(existingVbRaw, { canonical: true });
        if (existingVb.proposalSha256 !== proposalSha256) {
          fail('VERSION_BINDING_CONFLICT', `坐标 ${vbKey} 已被另一份不同提案绑定`);
        }
        manifestRef = existingVb.manifest;
        const manifestPath = `v1/objects/sha256/${manifestRef.sha256.slice(7)}.json`;
        manifestBytes = files.get(manifestPath);
        if (!manifestBytes) fail('LEDGER_CORRUPT', `缺少既有双签清单对象：${manifestPath}`);
      } else {
        let manifest;
        if (preSigned) {
          manifest = manifestInput;
        } else {
          if (!keys?.release) fail('KEY_REQUIRED', '缺少 release 角色签名私钥');
          const releaseSig = signRegistryBody(body, 'release', keys.release);
          manifest = { signed: body, signatures: [proposal.signatures[0], releaseSig] };
        }
        const mRec = jsonRecord(manifest);
        await verifyManifest(mRec.bytes, { trustedRoot: rootDocument, now: nowSecMs, fallback: nodeVerifyFallback });
        const mPath = `v1/objects/sha256/${mRec.sha256.slice(7)}.json`;
        files.set(mPath, mRec.bytes);
        nextLedger.immutableFiles[mPath] = { sha256: mRec.sha256, bytes: mRec.bytes.length };
        manifestBytes = mRec.bytes;
        manifestRef = mRec.ref;

        const existingPkgOwner = nextLedger.unitOwners[body.id];
        if (existingPkgOwner && existingPkgOwner.packageId !== body.id) {
          fail('UNIT_BINDING_CONFLICT', `扩展 ID ${body.id} 已被组合包 ${existingPkgOwner.packageId} 作为子单元占用`);
        }

        for (const unit of body.units) {
          if (Object.hasOwn(nextLedger.packages, unit.id) && unit.id !== body.id) {
            fail('UNIT_BINDING_CONFLICT', `子单元 ${unit.id} 与既有外层包同名冲突`);
          }
          const unitOwner = nextLedger.unitOwners[unit.id];
          if (unitOwner && (unitOwner.packageId !== body.id || unitOwner.publisherKeyId !== body.publisher.key.keyId)) {
            fail('UNIT_BINDING_CONFLICT', `单元 ${unit.id} 已归属扩展 ${unitOwner.packageId} 或另一发布者，禁止抢注或复用`);
          }
          nextLedger.unitOwners[unit.id] = {
            packageId: body.id,
            publisherKeyId: body.publisher.key.keyId,
          };

          const ubKey = `${unit.id}@${unit.version}`;
          const ubPath = `v1/units/${unit.id}/${unit.version}.json`;
          const unitBinding = {
            schema: 1,
            registry: 'weftale.official',
            type: 'unit-binding',
            id: unit.id,
            version: unit.version,
            archiveHash: unit.archiveHash,
            publisherKeyId: body.publisher.key.keyId,
          };
          if (Object.hasOwn(nextLedger.unitBindings, ubKey)) {
            const oldRaw = files.get(ubPath);
            if (!oldRaw) fail('LEDGER_CORRUPT', `缺少既有 UnitBinding：${ubPath}`);
            const oldUb = parseStrictJSON(oldRaw, { canonical: true });
            if (oldUb.archiveHash !== unitBinding.archiveHash || oldUb.publisherKeyId !== unitBinding.publisherKeyId) {
              fail('UNIT_BINDING_CONFLICT', `单元 ${ubKey} 被另一发布者或不同内容占用`);
            }
          } else {
            const ubRec = jsonRecord(unitBinding);
            validateDocument(unitBinding, { kind: 'unit-binding' });
            files.set(ubPath, ubRec.bytes);
            nextLedger.unitBindings[ubKey] = ubRec.ref;
            nextLedger.immutableFiles[ubPath] = { sha256: ubRec.sha256, bytes: ubRec.bytes.length };
          }
        }

        const versionBinding = {
          schema: 1,
          registry: 'weftale.official',
          type: 'version-binding',
          id: body.id,
          version: body.version,
          proposalSha256,
          manifest: manifestRef,
          mergeCommit: sub.mergeCommit ?? mergeCommit,
        };
        validateDocument(versionBinding, { kind: 'version-binding' });
        const vbRec = jsonRecord(versionBinding);
        files.set(vbPath, vbRec.bytes);
        nextLedger.versionBindings[vbKey] = vbRec.ref;
        nextLedger.immutableFiles[vbPath] = { sha256: vbRec.sha256, bytes: vbRec.bytes.length };
      }

      const pkg = nextLedger.packages[body.id] ?? { id: body.id, versions: [] };
      if (!pkg.versions.some(v => v.version === body.version)) {
        pkg.versions.push({
          version: body.version,
          state: 'listed',
          manifestRef,
          environments: [...body.environments],
          hostRange: body.hostRange,
          kind: body.kind,
          name: body.name,
          summary: body.summary,
          category: body.category,
          tags: [...body.tags],
        });
      }
      pkg.versions.sort((a, b) => compareVersions(b.version, a.version));
      nextLedger.packages[body.id] = pkg;
      void manifestBytes;
    } else if (sub.action === 'yank') {
      validateDocument(sub, { kind: 'submission' });
      const req = sub.request.signed;
      const pkg = nextLedger.packages[req.id];
      if (!pkg) fail('PACKAGE_NOT_FOUND', `撤架目标扩展不存在：${req.id}`);
      for (const targetVer of req.versions) {
        const row = pkg.versions.find(v => v.version === targetVer);
        if (!row) fail('VERSION_NOT_FOUND', `撤架目标版本不存在：${req.id}@${targetVer}`);
        row.state = 'yanked';
        row.reason = req.reason;
      }
    } else {
      fail('INVALID_INPUT', `不支持的发布项动作：${sub.action}`);
    }
  }

  // 2. 吊销列表（新建签发，或沿用独立 revocation-signing 环境刚签发的文件）
  let nextRevSeq;
  let signedRev;
  let revRec;
  if (preserveExistingRevocation) {
    const existingRevBytes = files.get('v1/revocations.json');
    if (!existingRevBytes) fail('REVOCATION_REQUIRED', '缺少已签发的 v1/revocations.json');
    const verifiedRev = await acceptRevocationList(existingRevBytes, {
      trustedRoot: rootDocument,
      minSequence: rootDocument.signed.minRevocationSequence,
      now: nowSecMs,
      fallback: nodeVerifyFallback,
    });
    signedRev = verifiedRev.document;
    nextRevSeq = signedRev.signed.sequence;
    revRec = { bytes: existingRevBytes, sha256: verifiedRev.sha256 };
    nextLedger.revocations = clone(signedRev.signed.entries);
    const revHistPath = `v1/history/revocation/${rootVersion}/${nextRevSeq}.json`;
    files.set(revHistPath, existingRevBytes);
    nextLedger.immutableFiles[revHistPath] = { sha256: verifiedRev.sha256, bytes: existingRevBytes.length };
    nextLedger.revocationSequence = nextRevSeq;
    nextLedger.revocationSha256 = verifiedRev.sha256;
  } else {
    if (!keys?.revocation) fail('KEY_REQUIRED', '缺少 revocation 角色签名私钥');
    const existingRules = new Map(nextLedger.revocations.map(r => [r.ruleId, canonicalize(r)]));
    for (const rule of revocationsAdd) {
      const canon = canonicalize(rule);
      if (existingRules.has(rule.ruleId)) {
        if (existingRules.get(rule.ruleId) !== canon) {
          fail('REVOCATION_MUTATION_FORBIDDEN', `吊销规则 ${rule.ruleId} 内容固定，不可改写`);
        }
        continue;
      }
      existingRules.set(rule.ruleId, canon);
      nextLedger.revocations.push(clone(rule));
    }

    nextRevSeq = Math.max(rootDocument.signed.minRevocationSequence, ledgerPrev.revocationSequence + 1);
    const revBody = {
      schema: 1,
      registry: 'weftale.official',
      type: 'revocation-list',
      sequence: nextRevSeq,
      rootVersion,
      issuedAt: utcIso(nowSecMs),
      expiresAt: utcIso(nowSecMs + REVOCATION_TTL_MS),
      entries: nextLedger.revocations,
    };
    const revSig = signRegistryBody(revBody, 'revocation', keys.revocation);
    signedRev = { signed: revBody, signatures: [revSig] };
    revRec = jsonRecord(signedRev);
    const prevRevBytes = files.get('v1/revocations.json');
    await acceptRevocationList(revRec.bytes, {
      trustedRoot: rootDocument,
      ...(prevRevBytes ? { previous: prevRevBytes } : {}),
      minSequence: rootDocument.signed.minRevocationSequence,
      now: nowSecMs,
      fallback: nodeVerifyFallback,
    });
    files.set('v1/revocations.json', revRec.bytes);
    const revHistPath = `v1/history/revocation/${rootVersion}/${nextRevSeq}.json`;
    files.set(revHistPath, revRec.bytes);
    nextLedger.immutableFiles[revHistPath] = { sha256: revRec.sha256, bytes: revRec.bytes.length };
    nextLedger.revocationSequence = nextRevSeq;
    nextLedger.revocationSha256 = revRec.sha256;
  }

  // 3. 构建详情、卡片、分页、目录与轻索引
  const sortedIds = Object.keys(nextLedger.packages).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const cards = [];
  for (const id of sortedIds) {
    const pkg = nextLedger.packages[id];
    const sortedVersions = [...pkg.versions].sort((a, b) => compareVersions(b.version, a.version));
    const detailDoc = {
      schema: 1,
      registry: 'weftale.official',
      type: 'catalog-detail',
      id,
      versions: sortedVersions.map(v => ({
        state: v.state,
        ...(v.state === 'yanked' ? { reason: v.reason } : {}),
        version: v.version,
        environments: v.environments,
        hostRange: v.hostRange,
        manifest: v.manifestRef,
      })),
    };
    validateDocument(detailDoc, { kind: 'catalog-detail' });
    const dRec = jsonRecord(detailDoc);
    const dPath = `v1/objects/sha256/${dRec.sha256.slice(7)}.json`;
    files.set(dPath, dRec.bytes);
    nextLedger.immutableFiles[dPath] = { sha256: dRec.sha256, bytes: dRec.bytes.length };
    cards.push(buildCardForPackage(pkg, dRec.ref));
  }

  const pageDocs = paginateCards(cards);
  const directoryEntries = [];
  for (const pageDoc of pageDocs) {
    validateDocument(pageDoc, { kind: 'catalog-page' });
    const pRec = jsonRecord(pageDoc);
    const pPath = `v1/objects/sha256/${pRec.sha256.slice(7)}.json`;
    files.set(pPath, pRec.bytes);
    nextLedger.immutableFiles[pPath] = { sha256: pRec.sha256, bytes: pRec.bytes.length };
    directoryEntries.push({
      firstId: pageDoc.items[0].id,
      lastId: pageDoc.items[pageDoc.items.length - 1].id,
      page: pRec.ref,
    });
  }

  const directoryDoc = {
    schema: 1,
    registry: 'weftale.official',
    type: 'catalog-directory',
    pages: directoryEntries,
  };
  validateDocument(directoryDoc, { kind: 'catalog-directory' });
  const dirRec = jsonRecord(directoryDoc);
  const dirPath = `v1/objects/sha256/${dirRec.sha256.slice(7)}.json`;
  files.set(dirPath, dirRec.bytes);
  nextLedger.immutableFiles[dirPath] = { sha256: dirRec.sha256, bytes: dirRec.bytes.length };

  const cardById = new Map(cards.map(c => [c.id, c]));
  const desiredFeatured = featuredIds ?? (nextLedger.featuredIds.length ? nextLedger.featuredIds : sortedIds);
  const featuredCards = [];
  for (const fid of desiredFeatured) {
    const card = cardById.get(fid);
    if (card && card.listed && !featuredCards.includes(card) && featuredCards.length < MAX_FEATURED) {
      featuredCards.push(card);
    }
  }
  nextLedger.featuredIds = featuredCards.map(c => c.id);

  let indexDoc = {
    schema: 1,
    registry: 'weftale.official',
    type: 'catalog-index',
    listedCount: cards.filter(c => c.listed).length,
    featured: featuredCards,
    directory: dirRec.ref,
  };
  while (Buffer.byteLength(canonicalize(indexDoc), 'utf8') > MAX_INDEX_BYTES && indexDoc.featured.length > 0) {
    indexDoc = { ...indexDoc, featured: indexDoc.featured.slice(0, -1) };
  }
  validateDocument(indexDoc, { kind: 'catalog-index' });
  const idxRec = jsonRecord(indexDoc);
  const idxPath = `v1/objects/sha256/${idxRec.sha256.slice(7)}.json`;
  files.set(idxPath, idxRec.bytes);
  nextLedger.immutableFiles[idxPath] = { sha256: idxRec.sha256, bytes: idxRec.bytes.length };

  // 4. 签发目录头
  if (!keys?.catalog) fail('KEY_REQUIRED', '缺少 catalog 角色签名私钥');
  const nextCatSeq = Math.max(rootDocument.signed.minCatalogSequence, ledgerPrev.catalogSequence + 1);
  const headBody = {
    schema: 1,
    registry: 'weftale.official',
    type: 'catalog-head',
    sequence: nextCatSeq,
    rootVersion,
    issuedAt: utcIso(nowSecMs),
    expiresAt: utcIso(nowSecMs + HEAD_TTL_MS),
    minRevocationSequence: nextRevSeq,
    index: idxRec.ref,
  };
  const headSig = signRegistryBody(headBody, 'catalog', keys.catalog);
  const signedHead = { signed: headBody, signatures: [headSig] };
  const headRec = jsonRecord(signedHead);
  const prevHeadBytes = files.get('v1/head.json');
  await acceptCatalogHead(headRec.bytes, {
    trustedRoot: rootDocument,
    ...(prevHeadBytes ? { previous: prevHeadBytes } : {}),
    minSequence: rootDocument.signed.minCatalogSequence,
    now: nowSecMs,
    fallback: nodeVerifyFallback,
  });
  files.set('v1/head.json', headRec.bytes);
  const catHistPath = `v1/history/catalog/${rootVersion}/${nextCatSeq}.json`;
  files.set(catHistPath, headRec.bytes);
  nextLedger.immutableFiles[catHistPath] = { sha256: headRec.sha256, bytes: headRec.bytes.length };
  nextLedger.catalogSequence = nextCatSeq;
  nextLedger.headSha256 = headRec.sha256;

  verifyPreservationGate({ previousLedger: ledgerPrev, liveWatermark, nextLedger, nextFiles: files });
  return {
    files,
    nextLedger,
    signedHead,
    signedRevocationList: signedRev,
    headSha256: headRec.sha256,
    revocationSha256: revRec.sha256,
  };
}

/**
 * 紧急吊销快速通道：直接复用既有的静态目录与前端产物，仅重新签发 /v1/revocations.json 与账本快照。
 */
export async function buildFastRevocation({
  previousLedger,
  liveWatermark,
  rootDocument,
  revocationsAdd = [],
  revocationKey,
  now = Math.floor(Date.now() / 1000) * 1000,
  existingFiles,
}) {
  if (!previousLedger || previousLedger.revocationSequence < 1) {
    fail('LEDGER_REQUIRED', '快速吊销需要存在已初始化的账本状态');
  }
  const nowSecMs = Math.floor(now / 1000) * 1000;
  validateDocument(rootDocument, { kind: 'root' });
  await verifyRoot(jsonRecord(rootDocument).bytes, { trustedRoot: rootDocument, now: nowSecMs, fallback: nodeVerifyFallback });

  const ledgerPrev = clone(previousLedger);
  const nextLedger = clone(ledgerPrev);
  const files = normalizeExistingMap(existingFiles);

  const existingRules = new Map(nextLedger.revocations.map(r => [r.ruleId, canonicalize(r)]));
  for (const rule of revocationsAdd) {
    const canon = canonicalize(rule);
    if (existingRules.has(rule.ruleId)) {
      if (existingRules.get(rule.ruleId) !== canon) {
        fail('REVOCATION_MUTATION_FORBIDDEN', `吊销规则 ${rule.ruleId} 内容固定，不可改写`);
      }
      continue;
    }
    existingRules.set(rule.ruleId, canon);
    nextLedger.revocations.push(clone(rule));
  }

  const rootVersion = rootDocument.signed.version;
  const nextRevSeq = Math.max(rootDocument.signed.minRevocationSequence, ledgerPrev.revocationSequence + 1);
  const revBody = {
    schema: 1,
    registry: 'weftale.official',
    type: 'revocation-list',
    sequence: nextRevSeq,
    rootVersion,
    issuedAt: utcIso(nowSecMs),
    expiresAt: utcIso(nowSecMs + REVOCATION_TTL_MS),
    entries: nextLedger.revocations,
  };
  const revSig = signRegistryBody(revBody, 'revocation', revocationKey);
  const signedRev = { signed: revBody, signatures: [revSig] };
  const revRec = jsonRecord(signedRev);
  const prevRevBytes = files.get('v1/revocations.json');
  await acceptRevocationList(revRec.bytes, {
    trustedRoot: rootDocument,
    ...(prevRevBytes ? { previous: prevRevBytes } : {}),
    minSequence: rootDocument.signed.minRevocationSequence,
    now: nowSecMs,
    fallback: nodeVerifyFallback,
  });

  files.set('v1/revocations.json', revRec.bytes);
  const revHistPath = `v1/history/revocation/${rootVersion}/${nextRevSeq}.json`;
  files.set(revHistPath, revRec.bytes);
  nextLedger.immutableFiles[revHistPath] = { sha256: revRec.sha256, bytes: revRec.bytes.length };
  nextLedger.revocationSequence = nextRevSeq;
  nextLedger.revocationSha256 = revRec.sha256;

  verifyPreservationGate({ previousLedger: ledgerPrev, liveWatermark, nextLedger, nextFiles: files });
  return {
    files,
    nextLedger,
    signedRevocationList: signedRev,
    revocationSha256: revRec.sha256,
  };
}

export async function writeDistTree(destDir, filesMap) {
  const root = resolve(destDir);
  await rm(root, { recursive: true, force: true });
  await mkdir(root, { recursive: true });
  for (const [relPath, bytes] of [...filesMap.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const clean = relPath.replaceAll('\\', '/').replace(/^\/+/, '');
    if (clean.split('/').some(seg => !seg || seg === '.' || seg === '..')) {
      fail('INVALID_PATH', `拒绝写出危险相对路径：${relPath}`);
    }
    const target = join(root, clean);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, bytes);
  }
}

export async function readDistTree(srcDir) {
  const root = resolve(srcDir);
  const files = new Map();
  async function walk(dir) {
    let entries;
    try { entries = await readdir(dir, { withFileTypes: true }); }
    catch { return; }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isSymbolicLink()) fail('INVALID_FILE', `静态输出目录不允许符号链接：${full}`);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile()) {
        const rel = relative(root, full).split(sep).join('/');
        files.set(rel, new Uint8Array(await readFile(full)));
      }
    }
  }
  await walk(root);
  return files;
}

export { isImmutablePath };

async function runCli() {
  const args = process.argv.slice(2);
  const cmd = args[0];
  const opts = {};
  for (let i = 1; i < args.length; i += 2) {
    const k = args[i], v = args[i + 1];
    if (!k?.startsWith('--') || !v) fail('CLI_USAGE', '用法: catalog-builder <verify-gate|fast-revoke> [选项]');
    opts[k.slice(2)] = v;
  }
  if (cmd === 'verify-gate') {
    if (!opts['previous-ledger'] || !opts['next-ledger'] || !opts['dist-dir']) {
      fail('CLI_USAGE', 'verify-gate 需要 --previous-ledger、--next-ledger 与 --dist-dir');
    }
    const prev = JSON.parse(await readFile(resolve(opts['previous-ledger']), 'utf8'));
    const next = JSON.parse(await readFile(resolve(opts['next-ledger']), 'utf8'));
    const live = opts['live-watermark'] ? JSON.parse(await readFile(resolve(opts['live-watermark']), 'utf8')) : undefined;
    const files = await readDistTree(resolve(opts['dist-dir']));
    verifyPreservationGate({ previousLedger: prev, liveWatermark: live, nextLedger: next, nextFiles: files });
    process.stdout.write(JSON.stringify({ ok: true, preserved: Object.keys(prev.immutableFiles ?? {}).length }) + '\n');
    return;
  }
  if (cmd === 'fast-revoke') {
    if (!opts['previous-ledger'] || !opts['root'] || !opts['revocations'] || !opts['dist-dir'] || !opts['out-ledger']) {
      fail('CLI_USAGE', 'fast-revoke 需要 --previous-ledger、--root、--revocations、--dist-dir、--out-ledger');
    }
    const keyPem = process.env.WEFTALE_SHOP_REVOCATION_KEY_PEM;
    if (!keyPem) fail('KEY_REQUIRED', '环境变量 WEFTALE_SHOP_REVOCATION_KEY_PEM 未设置');
    const revKey = createPrivateKey({
      key: keyPem,
      format: 'pem',
      ...(process.env.WEFTALE_SHOP_KEY_PASSPHRASE ? { passphrase: process.env.WEFTALE_SHOP_KEY_PASSPHRASE } : {}),
    });
    requireAllowedAlgorithm(revKey.asymmetricKeyType);
    const prev = JSON.parse(await readFile(resolve(opts['previous-ledger']), 'utf8'));
    const rootDocument = parseStrictJSON(new Uint8Array(await readFile(resolve(opts.root))), { canonical: true, maxBytes: 256 * 1024 });
    const revocationsAdd = JSON.parse(await readFile(resolve(opts.revocations), 'utf8'));
    const live = opts['live-watermark'] ? JSON.parse(await readFile(resolve(opts['live-watermark']), 'utf8')) : undefined;
    const existingFiles = await readDistTree(resolve(opts['dist-dir']));
    const res = await buildFastRevocation({
      previousLedger: prev,
      liveWatermark: live,
      rootDocument,
      revocationsAdd,
      revocationKey: revKey,
      existingFiles,
    });
    await writeDistTree(resolve(opts['dist-dir']), res.files);
    await writeFile(resolve(opts['out-ledger']), JSON.stringify(res.nextLedger, null, 2), 'utf8');
    process.stdout.write(JSON.stringify({ ok: true, revocationSequence: res.nextLedger.revocationSequence, revocationSha256: res.revocationSha256 }) + '\n');
    return;
  }
  fail('CLI_USAGE', `未知子命令：${cmd ?? '(空)'}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli().catch(err => {
    const safe = err instanceof RegistryError ? err : new RegistryError('INTERNAL_ERROR', String(err?.message ?? err));
    process.stderr.write(JSON.stringify({ ok: false, error: { code: safe.code, message: safe.message, path: safe.path } }) + '\n');
    process.exitCode = 1;
  });
}

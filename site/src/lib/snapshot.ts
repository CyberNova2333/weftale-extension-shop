import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  acceptCatalogHead,
  acceptRevocationList,
  parseStrictJSON,
  validateDocument,
  verifyManifest,
  verifyReference,
  verifyRoot,
} from '../../../src/protocol/index.mjs';
import { nodeVerifyFallback } from '../../../src/cli/crypto.mjs';
import type {
  CatalogCard,
  CatalogDetail,
  CatalogDirectory,
  CatalogIndex,
  CatalogPage,
  Manifest,
  RetiredApprovals,
  Revocation,
  Root,
  SignedCatalogHead,
  SignedRevocationList,
} from '../../../spec/registry-v1.d.ts';
import { highestExecutionTier, matchRevocation } from './revocation-match.mjs';
import { buildReleaseDownloadUrl, DEFAULT_REPO_SLUG } from './handoff.mjs';

export interface EnrichedVersionEntry {
  version: string;
  state: 'listed' | 'yanked';
  yankedReason?: string;
  environments: readonly ('browser' | 'desktop')[];
  hostRange: string;
  manifestSha256: string;
  manifest: Manifest;
  executionTier: 'data' | 'isolated-codec' | 'trusted-realm';
  revocations: Revocation[];
  downloadUrl: string;
}

export interface EnrichedPackage {
  id: string;
  card: CatalogCard;
  detail: CatalogDetail;
  versions: EnrichedVersionEntry[];
}

export interface VerifiedShopSnapshot {
  v1Dir: string;
  demoMode: boolean;
  repoSlug: string;
  trustedRoot: Root;
  rootChain: Root[];
  retiredApprovals: RetiredApprovals[];
  signedHead: SignedCatalogHead;
  headSha256: string;
  signedRevocationList: SignedRevocationList;
  revocationSha256: string;
  index: CatalogIndex;
  directory: CatalogDirectory;
  directoryRef: { sha256: string; bytes: number };
  pages: CatalogPage[];
  cards: CatalogCard[];
  packages: EnrichedPackage[];
  packageMap: Map<string, EnrichedPackage>;
  allTags: string[];
  bootstrapPayload: {
    trustedRoot: Root;
    buildCatalogSequence: number;
    buildRevocationSequence: number;
    buildHeadSha256: string;
    buildRevocationSha256: string;
    directoryRef: { sha256: string; bytes: number };
    indexListedCount: number;
    demoMode: boolean;
    repoSlug: string;
  };
}

let cachedKey: string | null = null;
let cachedSnapshot: VerifiedShopSnapshot | null = null;

function readBytes(filePath: string): Uint8Array {
  return new Uint8Array(readFileSync(filePath));
}

async function readVerifiedJsonRef<T>(
  v1Dir: string,
  ref: { sha256: string; bytes: number },
  kind: string,
): Promise<T> {
  const hex = ref.sha256.slice(7);
  const bytes = readBytes(join(v1Dir, 'objects', 'sha256', `${hex}.json`));
  await verifyReference(bytes, ref);
  const doc = parseStrictJSON(bytes, { canonical: true, maxBytes: Math.max(ref.bytes, 1024) });
  validateDocument(doc, { kind });
  return doc as T;
}

async function loadSnapshotUncached(v1Dir: string): Promise<VerifiedShopSnapshot> {
  const rootsDir = join(v1Dir, 'roots');
  const rootFiles = readdirSync(rootsDir)
    .map(name => /^(\d+)\.json$/.exec(name))
    .filter((m): m is RegExpExecArray => Boolean(m))
    .map(m => ({ version: Number(m[1]), name: m[0] }))
    .sort((a, b) => a.version - b.version);

  if (rootFiles.length === 0) {
    throw new Error(`SHOP_SNAPSHOT_ROOT_MISSING: No roots/<n>.json found under ${rootsDir}`);
  }

  const now = Date.now();
  const rootChain: Root[] = [];
  let trustedRoot: Root | null = null;

  for (let i = 0; i < rootFiles.length; i++) {
    const bytes = readBytes(join(rootsDir, rootFiles[i].name));
    const doc = parseStrictJSON(bytes, { canonical: true, maxBytes: 256 * 1024 }) as Root;
    const isLast = i === rootFiles.length - 1;
    if (!trustedRoot) {
      await verifyRoot(bytes, {
        trustedRoot: doc,
        now,
        allowExpiredIntermediate: !isLast,
        fallback: nodeVerifyFallback,
      });
      trustedRoot = doc;
    } else {
      await verifyRoot(bytes, {
        trustedRoot,
        now,
        allowExpiredIntermediate: !isLast,
        fallback: nodeVerifyFallback,
      });
      trustedRoot = doc;
    }
    rootChain.push(doc);
  }

  if (!trustedRoot) {
    throw new Error('SHOP_SNAPSHOT_ROOT_INVALID');
  }

  const retiredApprovals: RetiredApprovals[] = [];
  for (const retired of trustedRoot.signed.retiredReleaseKeys) {
    const appDoc = await readVerifiedJsonRef<RetiredApprovals>(v1Dir, retired.accepted, 'retired-approvals');
    retiredApprovals.push(appDoc);
  }

  const headBytes = readBytes(join(v1Dir, 'head.json'));
  const headAccepted = await acceptCatalogHead(headBytes, {
    trustedRoot,
    now,
    fallback: nodeVerifyFallback,
  });
  const signedHead = headAccepted.document as SignedCatalogHead;

  const revBytes = readBytes(join(v1Dir, 'revocations.json'));
  const revAccepted = await acceptRevocationList(revBytes, {
    trustedRoot,
    minSequence: signedHead.signed.minRevocationSequence,
    now,
    fallback: nodeVerifyFallback,
  });
  const signedRevocationList = revAccepted.document as SignedRevocationList;

  const index = await readVerifiedJsonRef<CatalogIndex>(v1Dir, signedHead.signed.index, 'catalog-index');
  const directory = await readVerifiedJsonRef<CatalogDirectory>(v1Dir, index.directory, 'catalog-directory');

  const pages: CatalogPage[] = [];
  const cards: CatalogCard[] = [];
  for (const entry of directory.pages) {
    const page = await readVerifiedJsonRef<CatalogPage>(v1Dir, entry.page, 'catalog-page');
    pages.push(page);
    for (const card of page.items) cards.push(card);
  }

  const repoSlug = process.env.SHOP_REPO_SLUG || DEFAULT_REPO_SLUG;
  const demoMode = process.env.SHOP_DEMO_MODE === '1';
  const packages: EnrichedPackage[] = [];
  const packageMap = new Map<string, EnrichedPackage>();
  const tagSet = new Set<string>();

  for (const card of cards) {
    for (const t of card.tags) tagSet.add(t);
    const detail = await readVerifiedJsonRef<CatalogDetail>(v1Dir, card.detail, 'catalog-detail');
    const versions: EnrichedVersionEntry[] = [];

    for (const ver of detail.versions) {
      const manifest = await readVerifiedJsonRef<Manifest>(v1Dir, ver.manifest, 'manifest');
      await verifyManifest(manifest, {
        trustedRoot,
        retiredApprovals,
        now,
        fallback: nodeVerifyFallback,
      });
      const revMatches = matchRevocation(manifest, signedRevocationList.signed.entries);
      versions.push({
        version: ver.version,
        state: ver.state,
        yankedReason: ver.state === 'yanked' ? ver.reason : undefined,
        environments: ver.environments,
        hostRange: ver.hostRange,
        manifestSha256: ver.manifest.sha256,
        manifest,
        executionTier: highestExecutionTier(manifest),
        revocations: revMatches,
        downloadUrl: buildReleaseDownloadUrl(repoSlug, manifest.signed.id, manifest.signed.artifact.sha256),
      });
    }

    const pkg: EnrichedPackage = { id: card.id, card, detail, versions };
    packages.push(pkg);
    packageMap.set(card.id, pkg);
  }

  const allTags = [...tagSet].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  return {
    v1Dir,
    demoMode,
    repoSlug,
    trustedRoot,
    rootChain,
    retiredApprovals,
    signedHead,
    headSha256: headAccepted.sha256,
    signedRevocationList,
    revocationSha256: revAccepted.sha256,
    index,
    directory,
    directoryRef: signedHead.signed.index ? index.directory : index.directory,
    pages,
    cards,
    packages,
    packageMap,
    allTags,
    bootstrapPayload: {
      trustedRoot,
      buildCatalogSequence: signedHead.signed.sequence,
      buildRevocationSequence: signedRevocationList.signed.sequence,
      buildHeadSha256: headAccepted.sha256,
      buildRevocationSha256: revAccepted.sha256,
      directoryRef: index.directory,
      indexListedCount: index.listedCount,
      demoMode,
      repoSlug,
    },
  };
}

/**
 * 构建期静态数据加载器：读取 SHOP_DIST_V1_DIR 并以 Node 26 原生+兼容后量子验签严格校准全站快照。
 */
export async function getVerifiedShopSnapshot(): Promise<VerifiedShopSnapshot> {
  const rawDir = process.env.SHOP_DIST_V1_DIR;
  if (!rawDir) {
    throw new Error(
      'SHOP_DIST_V1_DIR environment variable is required to build site/. Pass a verified /v1/ directory or run `pnpm --dir site build:demo`.',
    );
  }
  const absDir = resolve(rawDir);
  const key = `${absDir}|${process.env.SHOP_DEMO_MODE ?? ''}|${process.env.SHOP_REPO_SLUG ?? ''}`;
  if (cachedSnapshot && cachedKey === key) {
    return cachedSnapshot;
  }
  const snapshot = await loadSnapshotUncached(absDir);
  cachedKey = key;
  cachedSnapshot = snapshot;
  return snapshot;
}

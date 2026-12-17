import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes as nodeRandomBytes } from 'node:crypto';
import { canonicalize } from '../src/protocol/json.mjs';
import { validateDocument } from '../src/protocol/validate.mjs';
import { nodeVerifyFallback, publicKeyDescriptor, sha256Digest, signRegistryBody } from '../src/cli/crypto.mjs';
import {
  MAX_CLOSURE_DEPTH,
  computeGrantedPermissionsDigest,
  createChallengeBroker,
  createOperationApproval,
  diffClosurePermissions,
  evaluateRuntimeRevocations,
  executeManagedActivation,
  findCatalogPageForId,
  parseInstallIntentUrl,
  planUninstall,
  resolveInstallClosure,
  summarizeClosurePermissions,
} from '../src/installer/index.mjs';

function makeEnvKeys(nowMs) {
  const roots = Array.from({ length: 3 }, () => generateKeyPairSync('slh-dsa-sha2-192s'));
  const rel = generateKeyPairSync('ml-dsa-65');
  const cat = generateKeyPairSync('ml-dsa-65');
  const rev = generateKeyPairSync('ml-dsa-65');
  const rootDescs = roots.map(k => publicKeyDescriptor(k.publicKey));
  const relDesc = publicKeyDescriptor(rel.publicKey);
  const catDesc = publicKeyDescriptor(cat.publicKey);
  const revDesc = publicKeyDescriptor(rev.publicKey);

  const rootBody = {
    schema: 1,
    registry: 'weftale.official',
    type: 'root',
    version: 1,
    issuedAt: new Date(nowMs - 60_000).toISOString().replace(/\.\d{3}Z$/, 'Z'),
    expiresAt: new Date(nowMs + 30 * 86400_000).toISOString().replace(/\.\d{3}Z$/, 'Z'),
    keys: [...rootDescs, relDesc, catDesc, revDesc],
    roles: {
      root: { threshold: 2, keyIds: rootDescs.map(d => d.keyId) },
      release: { threshold: 1, keyIds: [relDesc.keyId] },
      catalog: { threshold: 1, keyIds: [catDesc.keyId] },
      revocation: { threshold: 1, keyIds: [revDesc.keyId] },
    },
    retiredReleaseKeys: [],
    minCatalogSequence: 1,
    minRevocationSequence: 1,
  };
  const rootDoc = {
    signed: rootBody,
    signatures: roots.slice(0, 2).map(k => signRegistryBody(rootBody, 'root', k.privateKey)),
  };
  return { rootDoc, roots, rel, cat, rev };
}

function makeSignedManifest({
  id,
  version,
  kind = 'datapack',
  environments = ['browser', 'desktop'],
  hostRange = '>=0.1.0 <1.0.0',
  dependencies = [],
  publisherKeyPair,
  releaseKeyPair,
  unitOverrides = {},
  zipBytes,
}) {
  const pubDesc = publicKeyDescriptor(publisherKeyPair.publicKey);
  const actualZip = zipBytes ?? Buffer.from(`${id}@${version}-zip`, 'utf8');
  const zipSha = sha256Digest(actualZip);
  const unitSha = 'sha256:' + sha256Digest(Buffer.from(`${id}@${version}-unit`, 'utf8')).slice(7);
  const unitKind = kind === 'bundle' ? 'datapack' : kind;
  const execution = unitKind === 'plugin' ? 'trusted-realm' : unitKind === 'mod' ? 'trusted-realm' : 'data';
  const unit = {
    dir: kind === 'bundle' ? 'main' : '.',
    id: unitOverrides.unitId ?? id,
    version,
    kind: unitKind,
    execution,
    ...(execution === 'data' ? { ir: '1.0' } : { entry: 'code/index.mjs' }),
    targets: ['script:chapter@1'],
    archiveHash: unitSha,
    permissions: unitOverrides.permissions ?? {
      caps: [],
      registers: [],
      writes: { hooks: [], intercepts: [], isolateProvides: [], invokes: [] },
      flagNamespaces: [],
      persistence: execution === 'data' ? null : 'none',
    },
  };
  const body = {
    schema: 1,
    registry: 'weftale.official',
    type: 'manifest',
    id,
    version,
    kind,
    name: `Pkg ${id}`,
    summary: `Summary for ${id}@${version}`,
    category: 'story',
    tags: ['test'],
    license: 'MIT',
    publisher: { name: 'Tester', key: pubDesc },
    hostRange,
    environments,
    units: [unit],
    dependencies,
    artifact: {
      url: `/v1/blobs/sha256/${zipSha.slice(7)}.zip`,
      mediaType: 'application/zip',
      bytes: actualZip.length,
      sha256: zipSha,
    },
    source: {
      mode: 'prebuilt',
      repository: 'https://github.com/example/ext',
      commit: 'a'.repeat(40),
      url: 'https://github.com/example/ext/releases/download/v1.0.0/ext.zip',
    },
  };
  const manifest = {
    signed: body,
    signatures: [
      signRegistryBody(body, 'publisher', publisherKeyPair.privateKey),
      signRegistryBody(body, 'release', releaseKeyPair.privateKey),
    ],
  };
  const bytes = new Uint8Array(Buffer.from(canonicalize(manifest), 'utf8'));
  return {
    manifest,
    bytes,
    ref: { sha256: sha256Digest(bytes), bytes: bytes.length },
  };
}

function storeJsonObj(store, obj) {
  const bytes = new Uint8Array(Buffer.from(canonicalize(obj), 'utf8'));
  const ref = { sha256: sha256Digest(bytes), bytes: bytes.length };
  store.set(ref.sha256, bytes);
  return ref;
}

function makeCatalogSnapshot({ env, detailsById, manifests = [], revocations = [], nowMs }) {
  const store = new Map();
  for (const m of manifests) store.set(m.ref.sha256, m.bytes);

  const cards = [];
  for (const [id, versions] of Object.entries(detailsById).sort(([a], [b]) => (a < b ? -1 : 1))) {
    const detailRef = storeJsonObj(store, {
      schema: 1,
      registry: 'weftale.official',
      type: 'catalog-detail',
      id,
      versions,
    });
    const listed = versions.filter(v => v.state === 'listed');
    cards.push({
      id,
      name: `Pkg ${id}`,
      summary: `Summary ${id}`,
      kind: 'datapack',
      category: 'story',
      tags: ['test'],
      environments: listed.length > 0 ? [...new Set(listed.flatMap(v => v.environments))] : [],
      latestStable: listed[0]?.version ?? null,
      listed: listed.length > 0,
      detail: detailRef,
    });
  }

  const pageRef = storeJsonObj(store, {
    schema: 1,
    registry: 'weftale.official',
    type: 'catalog-page',
    items: cards,
  });
  const dirRef = storeJsonObj(store, {
    schema: 1,
    registry: 'weftale.official',
    type: 'catalog-directory',
    pages: [{ firstId: cards[0].id, lastId: cards[cards.length - 1].id, page: pageRef }],
  });
  const idxRef = storeJsonObj(store, {
    schema: 1,
    registry: 'weftale.official',
    type: 'catalog-index',
    listedCount: cards.filter(c => c.listed).length,
    featured: cards.filter(c => c.listed).slice(0, 12),
    directory: dirRef,
  });

  const headBody = {
    schema: 1,
    registry: 'weftale.official',
    type: 'catalog-head',
    sequence: 1,
    rootVersion: 1,
    issuedAt: new Date(nowMs).toISOString().replace(/\.\d{3}Z$/, 'Z'),
    expiresAt: new Date(nowMs + 12 * 3600_000).toISOString().replace(/\.\d{3}Z$/, 'Z'),
    minRevocationSequence: 1,
    index: idxRef,
  };
  const signedHead = {
    signed: headBody,
    signatures: [signRegistryBody(headBody, 'catalog', env.cat.privateKey)],
  };

  const revBody = {
    schema: 1,
    registry: 'weftale.official',
    type: 'revocation-list',
    sequence: 1,
    rootVersion: 1,
    issuedAt: new Date(nowMs).toISOString().replace(/\.\d{3}Z$/, 'Z'),
    expiresAt: new Date(nowMs + 5 * 3600_000).toISOString().replace(/\.\d{3}Z$/, 'Z'),
    entries: revocations,
  };
  const signedRevocationList = {
    signed: revBody,
    signatures: [signRegistryBody(revBody, 'revocation', env.rev.privateKey)],
  };

  return {
    signedHead,
    signedRevocationList,
    fetchObject: async (ref) => {
      const b = store.get(ref.sha256);
      if (!b) throw new Error(`Object missing: ${ref.sha256}`);
      return b;
    },
  };
}

describe('P3 intent & challenge broker', () => {
  it('parses strict HTTPS #InstallIntent and weftale:// deep links while rejecting duplicate/unknown keys', () => {
    const sha = 'sha256:' + 'a'.repeat(64);
    const webIntent = parseInstallIntentUrl(
      `https://weftale.cbnv.me/install#v=1&registry=weftale.official&id=atelier.amber-folio&version=1.2.0&manifestSha256=${encodeURIComponent(sha)}`,
    );
    assert.equal(webIntent.id, 'atelier.amber-folio');
    assert.equal(webIntent.version, '1.2.0');
    assert.equal(webIntent.manifestSha256, sha);
    assert.ok(Object.isFrozen(webIntent));

    const deepIntent = parseInstallIntentUrl(
      'weftale://install?v=1&registry=weftale.official&id=atelier.amber-folio&version=1.2.0',
    );
    assert.equal(deepIntent.id, 'atelier.amber-folio');
    const deepSlashIntent = parseInstallIntentUrl(
      'weftale://install/?v=1&registry=weftale.official&id=atelier.amber-folio&version=1.2.0',
    );
    assert.equal(deepSlashIntent.id, 'atelier.amber-folio');

    assert.throws(() => parseInstallIntentUrl('http://weftale.cbnv.me/install#v=1&registry=weftale.official&id=a.b&version=1.0.0'), { code: 'INVALID_INTENT' });
    assert.throws(() => parseInstallIntentUrl('https://weftale.cbnv.me/install#v=1&registry=weftale.official&id=a.b&version=1.0.0&version=2.0.0'), { code: 'INVALID_INTENT' });
    assert.throws(() => parseInstallIntentUrl('https://weftale.cbnv.me/install#v=1&registry=weftale.official&id=a.b&version=1.0.0&redirect=https://evil.test'), { code: 'INVALID_INTENT' });
    assert.throws(() => parseInstallIntentUrl('https://user:pw@weftale.cbnv.me/install#v=1&registry=weftale.official&id=a.b&version=1.0.0'), { code: 'INVALID_INTENT' });
    assert.throws(() => parseInstallIntentUrl('weftale://install?v=1&registry=weftale.official&id=a.b&version=1.0.0&pad=' + 'x'.repeat(2050)), { code: 'INVALID_INTENT' });
    assert.throws(() => parseInstallIntentUrl('weftale://install:8080?v=1&registry=weftale.official&id=a.b&version=1.0.0'), { code: 'INVALID_INTENT' });
    assert.throws(() => parseInstallIntentUrl('weftale://user:pw@install?v=1&registry=weftale.official&id=a.b&version=1.0.0'), { code: 'INVALID_INTENT' });
    assert.throws(() => parseInstallIntentUrl('weftale://install/extra?v=1&registry=weftale.official&id=a.b&version=1.0.0'), { code: 'INVALID_INTENT' });
    assert.throws(() => parseInstallIntentUrl('weftale:///install?v=1&registry=weftale.official&id=a.b&version=1.0.0'), { code: 'INVALID_INTENT' });
    assert.throws(() => parseInstallIntentUrl('weftale://install?v=1&registry=weftale.official&id=a.b&version=1.0.0#frag'), { code: 'INVALID_INTENT' });
  });

  it('supports legacy Chromium <130 opaque non-special weftale:// URL parsing while still rejecting invalid shapes', () => {
    const RealURL = globalThis.URL;
    globalThis.URL = class LegacyOpaqueURL {
      constructor(input) {
        const real = new RealURL(input);
        const searchIdx = input.indexOf('?');
        const hashIdx = input.indexOf('#');
        let rest = input.slice('weftale:'.length);
        if (hashIdx !== -1) rest = input.slice('weftale:'.length, hashIdx);
        else if (searchIdx !== -1) rest = input.slice('weftale:'.length, searchIdx);
        this.protocol = real.protocol;
        this.username = real.username;
        this.password = real.password;
        this.hostname = '';
        this.port = '';
        this.pathname = rest;
        if (rest.startsWith('//install:8080')) {
          this.port = '8080';
          this.pathname = rest.replace(':8080', '');
        }
        this.search = real.search;
        this.hash = real.hash;
      }
    };
    try {
      const legacy = parseInstallIntentUrl(
        'weftale://install?v=1&registry=weftale.official&id=atelier.amber-folio&version=1.2.0',
      );
      assert.equal(legacy.id, 'atelier.amber-folio');
      assert.ok(Object.isFrozen(legacy));

      const legacySlash = parseInstallIntentUrl(
        'weftale://install/?v=1&registry=weftale.official&id=atelier.amber-folio&version=1.2.0',
      );
      assert.equal(legacySlash.id, 'atelier.amber-folio');

      assert.throws(() => parseInstallIntentUrl('weftale://install:8080?v=1&registry=weftale.official&id=a.b&version=1.0.0'), { code: 'INVALID_INTENT' });
      assert.throws(() => parseInstallIntentUrl('weftale:///install?v=1&registry=weftale.official&id=a.b&version=1.0.0'), { code: 'INVALID_INTENT' });
      assert.throws(() => parseInstallIntentUrl('weftale://install/extra?v=1&registry=weftale.official&id=a.b&version=1.0.0'), { code: 'INVALID_INTENT' });
      assert.throws(() => parseInstallIntentUrl('weftale://install?v=1&registry=weftale.official&id=a.b&version=1.0.0#frag'), { code: 'INVALID_INTENT' });
    } finally {
      globalThis.URL = RealURL;
    }
  });

  it('enforces 128-bit single-use challenge origin/source binding and expiry', () => {
    let clockMs = 1_765_000_000_000;
    const broker = createChallengeBroker({
      allowedOrigin: 'https://shop.weftale.cbnv.me',
      randomBytes: n => new Uint8Array(nodeRandomBytes(n)),
      now: () => clockMs,
    });

    const ch = broker.issueChallenge();
    assert.equal(ch.requestId.length, 22);
    assert.ok(ch.challenge.length >= 22);

    const req = {
      schema: 1,
      registry: 'weftale.official',
      type: 'install-request',
      requestId: ch.requestId,
      challenge: ch.challenge,
      intent: parseInstallIntentUrl('https://weftale.cbnv.me/install#v=1&registry=weftale.official&id=a.b&version=1.0.0'),
    };

    // Wrong origin or window source mismatch rejected WITHOUT consuming? Wait - origin check happens before delete
    assert.throws(() => broker.verifyReply(req, { origin: 'https://evil.example', sourceMatches: true }), { code: 'INVALID_INTENT' });
    assert.throws(() => broker.verifyReply(req, { origin: 'https://shop.weftale.cbnv.me', sourceMatches: false }), { code: 'INVALID_INTENT' });

    const verified = broker.verifyReply(req, { origin: 'https://shop.weftale.cbnv.me', sourceMatches: true });
    assert.equal(verified.intent.id, 'a.b');

    // Replay rejected
    assert.throws(() => broker.verifyReply(req, { origin: 'https://shop.weftale.cbnv.me', sourceMatches: true }), { code: 'INVALID_INTENT' });

    // Expired challenge rejected after 60s
    const ch2 = broker.issueChallenge(clockMs);
    clockMs += 60_001;
    assert.throws(
      () => broker.verifyReply({ ...req, requestId: ch2.requestId, challenge: ch2.challenge }, { origin: 'https://shop.weftale.cbnv.me', sourceMatches: true }),
      { code: 'INVALID_INTENT' },
    );

    const resMsg = broker.buildResultMessage(ch.requestId, { status: 'failed', code: 'REVOKED' });
    assert.equal(resMsg.status, 'failed');
    assert.equal(resMsg.code, 'REVOKED');
  });
});

describe('P3 closure resolution, permissions, transaction & runtime revocations', () => {
  it('resolves DAG topological order, drops optional revoked deps, rejects required revocations/conflicts/duplicate units', async () => {
    const nowMs = Math.floor(Date.now() / 1000) * 1000;
    const env = makeEnvKeys(nowMs);
    const pub = generateKeyPairSync('ml-dsa-65');

    const depBase = makeSignedManifest({ id: 'pkg.base', version: '1.0.0', publisherKeyPair: pub, releaseKeyPair: env.rel.key ? env.rel : env.rel });
    const depOptBad = makeSignedManifest({ id: 'pkg.optrev', version: '0.1.0', publisherKeyPair: pub, releaseKeyPair: env.rel });
    const rootPkg = makeSignedManifest({
      id: 'pkg.app',
      version: '2.0.0',
      kind: 'plugin',
      publisherKeyPair: pub,
      releaseKeyPair: env.rel,
      dependencies: [
        { id: 'pkg.base', range: '>=1.0.0 <2.0.0', version: '1.0.0', manifest: depBase.ref, environments: ['browser', 'desktop'], optional: false },
        { id: 'pkg.optrev', range: '0.1.0', version: '0.1.0', manifest: depOptBad.ref, environments: ['browser'], optional: true },
      ],
      unitOverrides: {
        permissions: {
          caps: [{ name: 'caps:audio-duck', optional: false }],
          registers: [{ slot: 'script:presentation@1', name: 'pkg:cmd' }],
          writes: { hooks: [], intercepts: [], isolateProvides: [], invokes: [] },
          flagNamespaces: ['pkg.app'],
          persistence: 'public',
        },
      },
    });

    const snap = makeCatalogSnapshot({
      env,
      nowMs,
      manifests: [depBase, depOptBad, rootPkg],
      revocations: [{
        ruleId: 'rev-opt-1',
        selector: { kind: 'id', id: 'pkg.optrev' },
        reason: 'vulnerability',
        notice: 'Optional dep revoked',
        issuedAt: new Date(nowMs - 10_000).toISOString().replace(/\.\d{3}Z$/, 'Z'),
      }],
      detailsById: {
        'pkg.app': [{ state: 'listed', version: '2.0.0', environments: ['browser', 'desktop'], hostRange: '>=0.1.0 <1.0.0', manifest: rootPkg.ref }],
        'pkg.base': [{ state: 'listed', version: '1.0.0', environments: ['browser', 'desktop'], hostRange: '>=0.1.0 <1.0.0', manifest: depBase.ref }],
        'pkg.optrev': [{ state: 'listed', version: '0.1.0', environments: ['browser'], hostRange: '>=0.1.0 <1.0.0', manifest: depOptBad.ref }],
      },
    });

    // Check binary search helper
    const dirBytes = await snap.fetchObject(snap.signedHead.signed.index);
    const idxDoc = JSON.parse(Buffer.from(dirBytes).toString('utf8'));
    const dirDoc = JSON.parse(Buffer.from(await snap.fetchObject(idxDoc.directory)).toString('utf8'));
    assert.ok(findCatalogPageForId(dirDoc, 'pkg.app'));
    assert.equal(findCatalogPageForId(dirDoc, 'zzz.missing'), null);

    const closure = await resolveInstallClosure({
      target: { schema: 1, registry: 'weftale.official', type: 'install-intent', id: 'pkg.app', version: '2.0.0' },
      environment: 'browser',
      hostVersion: '0.1.0',
      trustedRoot: env.rootDoc,
      signedHead: snap.signedHead,
      signedRevocationList: snap.signedRevocationList,
      fetchObject: snap.fetchObject,
      now: nowMs,
      fallback: nodeVerifyFallback,
    });

    assert.deepEqual(closure.loadOrder.map(n => n.id), ['pkg.base', 'pkg.app']);
    assert.equal(closure.requiresTrustedRealm, true);
    assert.equal(closure.droppedOptional.length, 1);
    assert.equal(closure.droppedOptional[0].reason, 'REVOKED');

    // Duplicate unit ID across packages must reject
    const dupA = makeSignedManifest({ id: 'pkg.dup-a', version: '1.0.0', publisherKeyPair: pub, releaseKeyPair: env.rel });
    const dupRoot = makeSignedManifest({
      id: 'pkg.dup-root',
      version: '1.0.0',
      kind: 'bundle',
      publisherKeyPair: pub,
      releaseKeyPair: env.rel,
      dependencies: [{ id: 'pkg.dup-a', range: '1.0.0', version: '1.0.0', manifest: dupA.ref, environments: ['browser'], optional: false }],
      unitOverrides: { unitId: 'pkg.dup-a' },
    });
    const dupSnap = makeCatalogSnapshot({
      env,
      nowMs,
      manifests: [dupA, dupRoot],
      detailsById: {
        'pkg.dup-a': [{ state: 'listed', version: '1.0.0', environments: ['browser'], hostRange: '>=0.1.0 <1.0.0', manifest: dupA.ref }],
        'pkg.dup-root': [{ state: 'listed', version: '1.0.0', environments: ['browser'], hostRange: '>=0.1.0 <1.0.0', manifest: dupRoot.ref }],
      },
    });
    await assert.rejects(
      () => resolveInstallClosure({
        target: { schema: 1, registry: 'weftale.official', type: 'install-intent', id: 'pkg.dup-root', version: '1.0.0' },
        environment: 'browser',
        hostVersion: '0.1.0',
        trustedRoot: env.rootDoc,
        signedHead: dupSnap.signedHead,
        signedRevocationList: dupSnap.signedRevocationList,
        fetchObject: dupSnap.fetchObject,
        now: nowMs,
        fallback: nodeVerifyFallback,
      }),
      { code: 'DEPENDENCY_CONFLICT' },
    );

    // Permissions summary + digest + diff
    const summary1 = summarizeClosurePermissions(closure);
    const digest1 = await computeGrantedPermissionsDigest(summary1);
    assert.match(digest1, /^sha256:[0-9a-f]{64}$/);
    const diff = diffClosurePermissions(
      { schema: 1, requiresTrustedRealm: false, packages: [] },
      summary1,
    );
    assert.equal(diff.hasEscalation, true);
    assert.equal(diff.addedPackages.length, 2);
  });

  it('enforces approval single-use, execution lock deferral, mid-load rollback, uninstall deps & runtime revocation sweep', async () => {
    const nowMs = Math.floor(Date.now() / 1000) * 1000;
    const env = makeEnvKeys(nowMs);
    const pub = generateKeyPairSync('ml-dsa-65');

    const realZips = new Map([
      ['pkg.base', new Uint8Array(512).fill(1)],
      ['pkg.app', new Uint8Array(512).fill(2)],
    ]);
    const depBase = makeSignedManifest({
      id: 'pkg.base',
      version: '1.0.0',
      publisherKeyPair: pub,
      releaseKeyPair: env.rel,
      zipBytes: realZips.get('pkg.base'),
    });
    const rootPkg = makeSignedManifest({
      id: 'pkg.app',
      version: '2.0.0',
      kind: 'plugin',
      publisherKeyPair: pub,
      releaseKeyPair: env.rel,
      dependencies: [{ id: 'pkg.base', range: '1.0.0', version: '1.0.0', manifest: depBase.ref, environments: ['browser'], optional: false }],
      zipBytes: realZips.get('pkg.app'),
    });

    const snap = makeCatalogSnapshot({
      env,
      nowMs,
      manifests: [depBase, rootPkg],
      detailsById: {
        'pkg.app': [{ state: 'listed', version: '2.0.0', environments: ['browser'], hostRange: '>=0.1.0 <1.0.0', manifest: rootPkg.ref }],
        'pkg.base': [{ state: 'listed', version: '1.0.0', environments: ['browser'], hostRange: '>=0.1.0 <1.0.0', manifest: depBase.ref }],
      },
    });
    const closure = await resolveInstallClosure({
      target: { schema: 1, registry: 'weftale.official', type: 'install-intent', id: 'pkg.app', version: '2.0.0' },
      environment: 'browser',
      hostVersion: '0.1.0',
      trustedRoot: env.rootDoc,
      signedHead: snap.signedHead,
      signedRevocationList: snap.signedRevocationList,
      fetchObject: snap.fetchObject,
      now: nowMs,
      fallback: nodeVerifyFallback,
    });
    const permDigest = await computeGrantedPermissionsDigest(summarizeClosurePermissions(closure));

    // 1. Missing trustedRealmApproved rejected
    const untrustedApproval = createOperationApproval({
      operation: 'install',
      packageId: closure.packageId,
      version: closure.version,
      graph: closure.graph,
      grantedPermissionsSha256: permDigest,
      securityGeneration: 1,
      trustedRealmApproved: false,
      now: nowMs,
    });
    await assert.rejects(
      () => executeManagedActivation({
        operation: 'install',
        closure,
        grantedPermissionsSha256: permDigest,
        approval: untrustedApproval,
        securityGeneration: 1,
        acquireExclusiveLock: async () => ({ release: async () => {} }),
        stageAndVerifyZip: async n => realZips.get(n.id),
        kernelLoadManaged: async () => ({ outcome: 'loaded' }),
        recheckSecurity: async () => {},
        commitPointer: async () => {},
        now: () => nowMs,
      }),
      { code: 'TRUSTED_REALM_REQUIRED' },
    );

    // 2. Lock unavailable returns ACTIVATION_DEFERRED without loading modules
    let loadCalls = 0;
    const deferApproval = createOperationApproval({
      operation: 'install',
      packageId: closure.packageId,
      version: closure.version,
      graph: closure.graph,
      grantedPermissionsSha256: permDigest,
      securityGeneration: 1,
      trustedRealmApproved: true,
      now: nowMs,
    });
    const deferred = await executeManagedActivation({
      operation: 'install',
      closure,
      grantedPermissionsSha256: permDigest,
      approval: deferApproval,
      securityGeneration: 1,
      acquireExclusiveLock: async () => null,
      stageAndVerifyZip: async n => realZips.get(n.id),
      kernelLoadManaged: async () => { loadCalls++; return { outcome: 'loaded' }; },
      recheckSecurity: async () => {},
      commitPointer: async () => { throw new Error('Should not commit'); },
      now: () => nowMs,
    });
    assert.equal(deferred.status, 'deferred');
    assert.equal(deferred.code, 'ACTIVATION_DEFERRED');
    assert.equal(loadCalls, 0);

    // 3. Partial failure rolls back loaded nodes in reverse order and does NOT commit
    const ops = [];
    const failApproval = createOperationApproval({
      operation: 'install',
      packageId: closure.packageId,
      version: closure.version,
      graph: closure.graph,
      grantedPermissionsSha256: permDigest,
      securityGeneration: 1,
      trustedRealmApproved: true,
      now: nowMs,
    });
    await assert.rejects(
      () => executeManagedActivation({
        operation: 'install',
        closure,
        grantedPermissionsSha256: permDigest,
        approval: failApproval,
        securityGeneration: 1,
        acquireExclusiveLock: async () => ({ release: () => ops.push('release') }),
        stageAndVerifyZip: async n => realZips.get(n.id),
        kernelLoadManaged: async n => {
          ops.push(`load:${n.id}`);
          if (n.id === 'pkg.app') return { outcome: 'rejected', code: 'HOST_REJECTED', reason: 'test abort' };
          return { outcome: 'loaded' };
        },
        kernelUnload: async n => ops.push(`unload:${n.id}`),
        recheckSecurity: async () => {},
        commitPointer: async () => ops.push('commit'),
        now: () => nowMs,
      }),
      { code: 'HOST_REJECTED' },
    );
    assert.deepEqual(ops, ['load:pkg.base', 'load:pkg.app', 'unload:pkg.base', 'release']);

    // 4. Clean install commits receipt + uninstall dependency blocking + runtime revocation check
    let committed = null;
    const okApproval = createOperationApproval({
      operation: 'install',
      packageId: closure.packageId,
      version: closure.version,
      graph: closure.graph,
      grantedPermissionsSha256: permDigest,
      securityGeneration: 1,
      trustedRealmApproved: true,
      now: nowMs,
    });
    const res = await executeManagedActivation({
      operation: 'install',
      closure,
      grantedPermissionsSha256: permDigest,
      approval: okApproval,
      securityGeneration: 1,
      acquireExclusiveLock: async () => ({ release: async () => {} }),
      stageAndVerifyZip: async n => realZips.get(n.id),
      kernelLoadManaged: async () => ({ outcome: 'loaded' }),
      kernelUnload: async () => {},
      recheckSecurity: async () => {},
      commitPointer: async tx => { committed = tx; },
      now: () => nowMs,
    });
    assert.equal(res.status, 'installed');
    assert.equal(committed.receipt.generation, 1);
    validateDocument(res.receipt, { kind: 'install-receipt' });

    // Reusing consumed approval must throw PERMISSION_DENIED
    assert.throws(() => okApproval.consume({
      operation: 'install',
      packageId: closure.packageId,
      version: closure.version,
      graph: closure.graph,
      grantedPermissionsSha256: permDigest,
      securityGeneration: 1,
      now: nowMs,
    }), { code: 'PERMISSION_DENIED' });

    // Uninstall reverse dependency blocking
    const independentBaseReceipt = {
      registry: 'weftale.official',
      packageId: 'pkg.base',
      generation: 1,
      environment: 'browser',
      graph: [{
        id: 'pkg.base',
        version: '1.0.0',
        manifest: depBase.ref,
        zipSha256: depBase.manifest.signed.artifact.sha256,
        dependencies: [],
      }],
      grantedPermissionsSha256: permDigest,
      rootVersion: 1,
      catalogSequence: 1,
      revocationSequence: 1,
    };
    assert.throws(
      () => planUninstall({ packageId: 'pkg.base', activeReceipts: [independentBaseReceipt, res.receipt] }),
      { code: 'DEPENDENCY_CONFLICT' },
    );
    const cascade = planUninstall({
      packageId: 'pkg.base',
      activeReceipts: [independentBaseReceipt, res.receipt],
      cascadeApproved: true,
    });
    assert.deepEqual(cascade.removedRootIds, ['pkg.base', 'pkg.app']);
    assert.equal(cascade.remainingReceipts.length, 0);

    // Runtime revocation sweep detecting trusted-realm code -> requiresCleanRestart = true
    const manifestsByKey = new Map([
      ['pkg.base@1.0.0', depBase.manifest],
      ['pkg.app@2.0.0', rootPkg.manifest],
    ]);
    const rtReport = evaluateRuntimeRevocations({
      activeReceipts: [res.receipt],
      manifestsByKey,
      revocations: [{
        ruleId: 'rev-runtime-1',
        selector: { kind: 'id', id: 'pkg.base' },
        reason: 'malware',
        notice: 'Base compromised',
        issuedAt: new Date(nowMs).toISOString().replace(/\.\d{3}Z$/, 'Z'),
      }],
    });
    assert.equal(rtReport.requiresCleanRestart, true);
    assert.equal(rtReport.affectedPackages[0].packageId, 'pkg.app');
  });

  it('enforces max depth limit cleanly in resolveInstallClosure', async () => {
    const nowMs = Math.floor(Date.now() / 1000) * 1000;
    const env = makeEnvKeys(nowMs);
    const pub = generateKeyPairSync('ml-dsa-65');
    let child = makeSignedManifest({ id: 'chain.n0', version: '1.0.0', publisherKeyPair: pub, releaseKeyPair: env.rel });
    const all = [child];
    for (let i = 1; i <= MAX_CLOSURE_DEPTH; i++) {
      child = makeSignedManifest({
        id: `chain.n${i}`,
        version: '1.0.0',
        publisherKeyPair: pub,
        releaseKeyPair: env.rel,
        dependencies: [{
          id: `chain.n${i - 1}`,
          range: '1.0.0',
          version: '1.0.0',
          manifest: child.ref,
          environments: ['browser'],
          optional: false,
        }],
      });
      all.push(child);
    }
    const snap = makeCatalogSnapshot({
      env,
      nowMs,
      manifests: all,
      detailsById: Object.fromEntries(all.map((pkg) => [
        pkg.manifest.signed.id,
        [{
          state: 'listed',
          version: '1.0.0',
          environments: ['browser'],
          hostRange: '>=0.1.0 <1.0.0',
          manifest: pkg.ref,
        }],
      ])),
    });
    await assert.rejects(
      () => resolveInstallClosure({
        target: { schema: 1, registry: 'weftale.official', type: 'install-intent', id: `chain.n${MAX_CLOSURE_DEPTH}`, version: '1.0.0' },
        environment: 'browser',
        hostVersion: '0.1.0',
        trustedRoot: env.rootDoc,
        signedHead: snap.signedHead,
        signedRevocationList: snap.signedRevocationList,
        fetchObject: snap.fetchObject,
        now: nowMs,
        fallback: nodeVerifyFallback,
      }),
      { code: 'DEPENDENCY_CONFLICT' },
    );
  });

  it('C-3/C-4: rejects cross-root existingUnitOwners conflict, rejects required yanked deps, drops optional yanked deps, and rejects dep manifest mismatch', async () => {
    const nowMs = Math.floor(Date.now() / 1000) * 1000;
    const env = makeEnvKeys(nowMs);
    const pub = generateKeyPairSync('ml-dsa-65');

    // C-3: cross-root unit ownership conflict
    const conflictPkg = makeSignedManifest({
      id: 'pkg.new-bundle',
      version: '1.0.0',
      kind: 'bundle',
      publisherKeyPair: pub,
      releaseKeyPair: env.rel,
      unitOverrides: { unitId: 'pkg.shared-unit' },
    });
    const conflictSnap = makeCatalogSnapshot({
      env,
      nowMs,
      manifests: [conflictPkg],
      detailsById: {
        'pkg.new-bundle': [{ state: 'listed', version: '1.0.0', environments: ['browser'], hostRange: '>=0.1.0 <1.0.0', manifest: conflictPkg.ref }],
      },
    });
    await assert.rejects(
      () => resolveInstallClosure({
        target: { schema: 1, registry: 'weftale.official', type: 'install-intent', id: 'pkg.new-bundle', version: '1.0.0' },
        environment: 'browser',
        hostVersion: '0.1.0',
        trustedRoot: env.rootDoc,
        signedHead: conflictSnap.signedHead,
        signedRevocationList: conflictSnap.signedRevocationList,
        fetchObject: conflictSnap.fetchObject,
        now: nowMs,
        fallback: nodeVerifyFallback,
        existingUnitOwners: { 'pkg.shared-unit': 'pkg.existing-bundle' },
      }),
      { code: 'DEPENDENCY_CONFLICT' },
    );

    // C-4: yanked required dependency vs yanked optional dependency vs mismatched detail manifest ref
    const yankedReq = makeSignedManifest({ id: 'pkg.yanked-req', version: '1.0.0', publisherKeyPair: pub, releaseKeyPair: env.rel });
    const yankedOpt = makeSignedManifest({ id: 'pkg.yanked-opt', version: '1.0.0', publisherKeyPair: pub, releaseKeyPair: env.rel });
    const listedDep = makeSignedManifest({ id: 'pkg.listed-dep', version: '1.0.0', publisherKeyPair: pub, releaseKeyPair: env.rel });

    const rootReqYanked = makeSignedManifest({
      id: 'pkg.root-req-yanked',
      version: '1.0.0',
      kind: 'datapack',
      publisherKeyPair: pub,
      releaseKeyPair: env.rel,
      dependencies: [
        { id: 'pkg.yanked-req', range: '1.0.0', version: '1.0.0', manifest: yankedReq.ref, environments: ['browser'], optional: false },
      ],
    });
    const rootOptYanked = makeSignedManifest({
      id: 'pkg.root-opt-yanked',
      version: '1.0.0',
      kind: 'datapack',
      publisherKeyPair: pub,
      releaseKeyPair: env.rel,
      dependencies: [
        { id: 'pkg.listed-dep', range: '1.0.0', version: '1.0.0', manifest: listedDep.ref, environments: ['browser'], optional: false },
        { id: 'pkg.yanked-opt', range: '1.0.0', version: '1.0.0', manifest: yankedOpt.ref, environments: ['browser'], optional: true },
      ],
    });
    const altListed = makeSignedManifest({ id: 'pkg.listed-dep', version: '1.0.0', publisherKeyPair: pub, releaseKeyPair: env.rel, zipBytes: Buffer.from('alt', 'utf8') });
    const rootRefMismatch = makeSignedManifest({
      id: 'pkg.root-ref-mismatch',
      version: '1.0.0',
      kind: 'datapack',
      publisherKeyPair: pub,
      releaseKeyPair: env.rel,
      dependencies: [
        { id: 'pkg.listed-dep', range: '1.0.0', version: '1.0.0', manifest: altListed.ref, environments: ['browser'], optional: false },
      ],
    });

    const yankedSnap = makeCatalogSnapshot({
      env,
      nowMs,
      manifests: [yankedReq, yankedOpt, listedDep, rootReqYanked, rootOptYanked, rootRefMismatch],
      detailsById: {
        'pkg.yanked-req': [{ state: 'yanked', version: '1.0.0', environments: ['browser'], hostRange: '>=0.1.0 <1.0.0', manifest: yankedReq.ref, reason: 'yanked for test' }],
        'pkg.yanked-opt': [{ state: 'yanked', version: '1.0.0', environments: ['browser'], hostRange: '>=0.1.0 <1.0.0', manifest: yankedOpt.ref, reason: 'yanked opt' }],
        'pkg.listed-dep': [{ state: 'listed', version: '1.0.0', environments: ['browser'], hostRange: '>=0.1.0 <1.0.0', manifest: listedDep.ref }],
        'pkg.root-req-yanked': [{ state: 'listed', version: '1.0.0', environments: ['browser'], hostRange: '>=0.1.0 <1.0.0', manifest: rootReqYanked.ref }],
        'pkg.root-opt-yanked': [{ state: 'listed', version: '1.0.0', environments: ['browser'], hostRange: '>=0.1.0 <1.0.0', manifest: rootOptYanked.ref }],
        'pkg.root-ref-mismatch': [{ state: 'listed', version: '1.0.0', environments: ['browser'], hostRange: '>=0.1.0 <1.0.0', manifest: rootRefMismatch.ref }],
      },
    });

    await assert.rejects(
      () => resolveInstallClosure({
        target: { schema: 1, registry: 'weftale.official', type: 'install-intent', id: 'pkg.root-req-yanked', version: '1.0.0' },
        environment: 'browser',
        hostVersion: '0.1.0',
        trustedRoot: env.rootDoc,
        signedHead: yankedSnap.signedHead,
        signedRevocationList: yankedSnap.signedRevocationList,
        fetchObject: yankedSnap.fetchObject,
        now: nowMs,
        fallback: nodeVerifyFallback,
      }),
      { code: 'HOST_REJECTED' },
    );

    const optClosure = await resolveInstallClosure({
      target: { schema: 1, registry: 'weftale.official', type: 'install-intent', id: 'pkg.root-opt-yanked', version: '1.0.0' },
      environment: 'browser',
      hostVersion: '0.1.0',
      trustedRoot: env.rootDoc,
      signedHead: yankedSnap.signedHead,
      signedRevocationList: yankedSnap.signedRevocationList,
      fetchObject: yankedSnap.fetchObject,
      now: nowMs,
      fallback: nodeVerifyFallback,
    });
    assert.deepEqual(optClosure.loadOrder.map(n => n.id), ['pkg.listed-dep', 'pkg.root-opt-yanked']);
    assert.deepEqual(optClosure.droppedOptional, [{
      id: 'pkg.yanked-opt',
      version: '1.0.0',
      reason: 'YANKED',
    }]);

    await assert.rejects(
      () => resolveInstallClosure({
        target: { schema: 1, registry: 'weftale.official', type: 'install-intent', id: 'pkg.root-ref-mismatch', version: '1.0.0' },
        environment: 'browser',
        hostVersion: '0.1.0',
        trustedRoot: env.rootDoc,
        signedHead: yankedSnap.signedHead,
        signedRevocationList: yankedSnap.signedRevocationList,
        fetchObject: yankedSnap.fetchObject,
        now: nowMs,
        fallback: nodeVerifyFallback,
      }),
      { code: 'HASH_MISMATCH' },
    );
  });
});

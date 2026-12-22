import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateKeyPairSync } from 'node:crypto';
import { acceptCatalogHead, acceptRevocationList, verifyManifest, verifyRoot } from '../src/protocol/verify.mjs';
import { nodeVerifyFallback, publicKeyDescriptor, sha256Digest, signRegistryBody } from '../src/cli/crypto.mjs';
import { canonicalize } from '../src/protocol/json.mjs';
import {
  filterAndRankCards, matchesFilters, mergeScoredLists, normalizeSearchText,
  prepareCardIndex, prepareSearchPlan, scoreCard, scoreIndexedCards, tokenizeText,
} from '../site/src/lib/search-core.mjs';
import {
  findDirectoryPageForPackage, reconcileDetailVersions, verifyDetailAgainstLiveCatalog,
} from '../site/src/lib/detail-verify.mjs';
import { highestExecutionTier, matchRevocation } from '../site/src/lib/revocation-match.mjs';
import {
  DEFAULT_WEB_HOST, buildDesktopDeepLink, buildReleaseDownloadUrl, buildWebInstallUrl, validateWebHostOrigin,
} from '../site/src/lib/handoff.mjs';
import { generateDemoV1Tree } from '../tools/site/generate-demo-v1.mjs';
import { buildFastRevocation, readDistTree } from '../tools/pipeline/catalog-builder.mjs';
import { mergeSiteIntoDist, packSiteBundle, unpackSiteBundle } from '../tools/pipeline/ci-stage.mjs';

describe('Phase 2 pure search-core', () => {
  const sampleCards = [
    {
      id: 'atelier.amber-folio',
      name: 'Amber Folio 暖金纸页皮肤',
      summary: '高对比羊皮纸阅读主题。',
      kind: 'resourcepack',
      category: 'theme',
      tags: ['skin', 'dark-mode', '皮肤'],
      environments: ['browser', 'desktop'],
      latestStable: '1.2.0',
      listed: true,
    },
    {
      id: 'atelier.amber-notes',
      name: 'Amber Notes 笔记本',
      summary: '剧情批注与人物手账扩展。',
      kind: 'datapack',
      category: 'story',
      tags: ['notes', 'story', '皮肤'],
      environments: ['browser'],
      latestStable: '0.5.0',
      listed: true,
    },
    {
      id: 'studio.desktop-bridge',
      name: 'Author Desktop Bridge',
      summary: 'Only runs inside Tauri desktop workspace.',
      kind: 'mod',
      category: 'editor',
      tags: ['author', 'desktop'],
      environments: ['desktop'],
      latestStable: '1.0.2',
      listed: true,
    },
    {
      id: 'legacy.retired-pack',
      name: 'Retired Old Pack',
      summary: 'Historical yanked extension.',
      kind: 'datapack',
      category: 'story',
      tags: ['old'],
      environments: ['browser'],
      latestStable: null,
      listed: false,
    },
  ];

  it('normalizes full-width NFKC Unicode and extracts CJK bigrams + single CJK chars', () => {
    assert.equal(normalizeSearchText('Ａｍｂｅｒ　Ｓｋｉｎ'), 'amber skin');
    const tok1 = tokenizeText('皮肤主题');
    assert.deepEqual(tok1.bigramsAndLatin, ['皮肤', '肤主', '主题']);
    const tok2 = tokenizeText('剧');
    assert.deepEqual(tok2.singleCjk, ['剧']);
  });

  it('ranks exact ID > ID prefix > name prefix > tag/token similarity with ASCII tie-break', () => {
    const exact = filterAndRankCards(sampleCards, { query: 'ＡＴＥＬＩＥＲ．amber-folio' });
    assert.equal(exact[0].id, 'atelier.amber-folio');

    const byPrefix = filterAndRankCards(sampleCards, { query: 'atelier.' });
    assert.deepEqual(byPrefix.map(c => c.id), ['atelier.amber-folio', 'atelier.amber-notes']);

    const singleCjk = filterAndRankCards(sampleCards, { query: '剧' });
    assert.deepEqual(singleCjk.map(c => c.id), ['atelier.amber-notes']);
  });

  it('applies union within groups, intersection across groups, all-match tags, and unlisted exact-ID visibility', () => {
    // Union within categories, intersection with environment
    const res1 = filterAndRankCards(sampleCards, {
      filters: {
        categories: ['theme', 'editor'],
        environments: ['desktop'],
      },
    });
    assert.deepEqual(res1.map(c => c.id), ['atelier.amber-folio', 'studio.desktop-bridge']);

    // Multi-tag all-match: both 'skin' and '皮肤' required -> only amber-folio matches
    const res2 = filterAndRankCards(sampleCards, {
      filters: { tags: ['skin', '皮肤'] },
    });
    assert.deepEqual(res2.map(c => c.id), ['atelier.amber-folio']);

    // Unlisted hidden unless includeUnlisted OR exact ID query
    assert.equal(matchesFilters(sampleCards[3], { includeUnlisted: false }, ''), false);
    assert.equal(matchesFilters(sampleCards[3], { includeUnlisted: false }, 'legacy.retired-pack'), true);
    assert.equal(matchesFilters(sampleCards[3], { includeUnlisted: true }, ''), true);
    assert.ok(scoreCard(sampleCards[3], 'legacy.retired-pack') >= 10000);
  });

  it('produces identical ranking via incremental indexed shard scoring + linear two-way merge', () => {
    const shards = [
      [sampleCards[0], sampleCards[2]].map(prepareCardIndex),
      [sampleCards[1], sampleCards[3]].map(prepareCardIndex),
    ];
    for (const opts of [
      { query: 'amber', filters: {} },
      { query: '皮肤', filters: { categories: ['theme', 'story'] } },
      { query: '', filters: { includeUnlisted: true } },
      { query: 'legacy.retired-pack', filters: { includeUnlisted: false } },
    ]) {
      const plan = prepareSearchPlan(opts);
      let acc = [];
      for (const shard of shards) {
        acc = mergeScoredLists(acc, scoreIndexedCards(shard, plan));
      }
      assert.deepEqual(
        acc.map(x => x.card.id),
        filterAndRankCards(sampleCards, opts).map(c => c.id),
      );
    }
  });

  it('cross-checks static detail versions against live verified catalog-directory/page/detail', async () => {
    const dirRef = { sha256: 'sha256:' + '1'.repeat(64), bytes: 120 };
    const page1Ref = { sha256: 'sha256:' + '2'.repeat(64), bytes: 120 };
    const page2Ref = { sha256: 'sha256:' + '3'.repeat(64), bytes: 120 };
    const detailRef = { sha256: 'sha256:' + '4'.repeat(64), bytes: 120 };
    const goodSha = 'sha256:' + 'a'.repeat(64);
    const tamperedSha = 'sha256:' + 'b'.repeat(64);

    const fetchedKinds = [];
    const store = new Map([
      [dirRef.sha256, {
        pages: [
          { firstId: 'alpha.one', lastId: 'alpha.zzz', page: page1Ref },
          { firstId: 'atelier.amber-folio', lastId: 'studio.desktop-bridge', page: page2Ref },
        ],
      }],
      [page2Ref.sha256, { items: [{ id: 'atelier.amber-folio', detail: detailRef }] }],
      [detailRef.sha256, {
        id: 'atelier.amber-folio',
        versions: [
          { version: '1.2.0', state: 'yanked', reason: 'superseded', manifest: { sha256: goodSha, bytes: 100 } },
          { version: '1.1.0', state: 'listed', manifest: { sha256: goodSha, bytes: 100 } },
        ],
      }],
    ]);
    const fetchVerifiedJson = async (ref, kind) => {
      fetchedKinds.push(`${kind}:${ref.sha256.slice(7, 10)}`);
      const doc = store.get(ref.sha256);
      if (!doc) throw new Error(`unexpected fetch ${ref.sha256}`);
      return doc;
    };

    // Binary search skips page1Ref and only fetches page2Ref + detailRef
    assert.equal(findDirectoryPageForPackage(store.get(dirRef.sha256).pages, 'atelier.amber-folio').page.sha256, page2Ref.sha256);

    const res = await verifyDetailAgainstLiveCatalog({
      pkgId: 'atelier.amber-folio',
      versions: [
        { version: '1.2.0', manifestSha256: goodSha },
        { version: '1.1.0', manifestSha256: tamperedSha },
        { version: '0.9.0', manifestSha256: goodSha },
      ],
      directoryRef: dirRef,
      fetchVerifiedJson,
    });
    assert.deepEqual(fetchedKinds, ['catalog-directory:111', 'catalog-page:333', 'catalog-detail:444']);
    assert.equal(res.status, 'mismatch');
    assert.deepEqual(res.byVersion.get('1.2.0'), { matched: true, state: 'yanked', yankedReason: 'superseded' });
    assert.deepEqual(res.byVersion.get('1.1.0'), { matched: false, reason: 'MANIFEST_SHA256_MISMATCH' });
    assert.deepEqual(res.byVersion.get('0.9.0'), { matched: false, reason: 'VERSION_MISSING_IN_LIVE' });

    const okRec = reconcileDetailVersions([{ version: '1.2.0', manifestSha256: goodSha }], store.get(detailRef.sha256));
    assert.equal(okRec.status, 'matched');
  });
});

describe('Phase 2 revocation matching and execution tier derivation', () => {
  const kp1 = generateKeyPairSync('ml-dsa-65');
  const kpRel = generateKeyPairSync('ml-dsa-65');
  const pubDesc = publicKeyDescriptor(kp1.publicKey);
  const relDesc = publicKeyDescriptor(kpRel.publicKey);

  const sampleManifest = {
    signed: {
      schema: 1,
      registry: 'weftale.official',
      type: 'manifest',
      id: 'bundle.example',
      version: '1.2.0',
      kind: 'bundle',
      name: 'Example Bundle',
      summary: 'Bundle test',
      category: 'bundle',
      tags: ['bundle'],
      license: 'MIT',
      publisher: { name: 'Tester', key: pubDesc },
      hostRange: '>=0.1.0 <1.0.0',
      environments: ['browser', 'desktop'],
      units: [
        {
          dir: 'story',
          id: 'example.story',
          version: '1.2.0',
          kind: 'datapack',
          execution: 'data',
          ir: '1.0',
          targets: ['script:chapter@1'],
          archiveHash: 'sha256:' + 'a'.repeat(64),
          permissions: {
            caps: [], registers: [],
            writes: { hooks: [], intercepts: [], isolateProvides: [], invokes: [] },
            flagNamespaces: [], persistence: null,
          },
        },
        {
          dir: 'codec',
          id: 'example.codec',
          version: '0.4.0',
          kind: 'plugin',
          execution: 'isolated-codec',
          entry: 'code/index.mjs',
          targets: ['translate:codec@1'],
          archiveHash: 'sha256:' + 'b'.repeat(64),
          permissions: {
            caps: [], registers: [{ slot: 'translate:codec@1', name: 'codec', formats: ['txt'] }],
            writes: { hooks: [], intercepts: [], isolateProvides: [], invokes: [] },
            flagNamespaces: [], persistence: 'none',
          },
        },
      ],
      dependencies: [],
      artifact: {
        url: `/v1/blobs/sha256/${'c'.repeat(64)}.zip`,
        mediaType: 'application/zip',
        bytes: 1234,
        sha256: 'sha256:' + 'c'.repeat(64),
      },
      source: {
        mode: 'prebuilt',
        repository: 'https://github.com/example/repo',
        commit: 'd'.repeat(40),
        url: 'https://github.com/example/repo/releases/download/v1.2.0/pack.zip',
      },
    },
    signatures: [
      { role: 'publisher', keyId: pubDesc.keyId, alg: 'ml-dsa-65', value: 'A' },
      { role: 'release', keyId: relDesc.keyId, alg: 'ml-dsa-65', value: 'B' },
    ],
  };

  it('matches all 5 RevocationSelector variants across outer package and nested child units', () => {
    assert.equal(highestExecutionTier(sampleManifest), 'isolated-codec');

    const rules = [
      { ruleId: 'r-id-unit', selector: { kind: 'id', id: 'example.story' }, reason: 'malware', notice: 'n1', issuedAt: '2026-12-06T00:00:00Z' },
      { ruleId: 'r-ver-outer', selector: { kind: 'versions', id: 'bundle.example', range: '>=1.0.0 <2.0.0' }, reason: 'vulnerability', notice: 'n2', issuedAt: '2026-12-06T00:00:00Z' },
      { ruleId: 'r-ver-unit', selector: { kind: 'versions', id: 'example.codec', range: '0.4.0' }, reason: 'integrity', notice: 'n3', issuedAt: '2026-12-06T00:00:00Z' },
      { ruleId: 'r-zip', selector: { kind: 'zip', sha256: 'sha256:' + 'c'.repeat(64) }, reason: 'integrity', notice: 'n4', issuedAt: '2026-12-06T00:00:00Z' },
      { ruleId: 'r-unit-hash', selector: { kind: 'unit-hash', archiveHash: 'sha256:' + 'b'.repeat(64) }, reason: 'malware', notice: 'n5', issuedAt: '2026-12-06T00:00:00Z' },
      { ruleId: 'r-pub-key', selector: { kind: 'key', role: 'publisher', keyId: pubDesc.keyId }, reason: 'key-compromise', notice: 'n6', issuedAt: '2026-12-06T00:00:00Z' },
      { ruleId: 'r-rel-key', selector: { kind: 'key', role: 'release', keyId: relDesc.keyId }, reason: 'key-compromise', notice: 'n7', issuedAt: '2026-12-06T00:00:00Z' },
      { ruleId: 'r-unrelated', selector: { kind: 'id', id: 'other.pkg' }, reason: 'malware', notice: 'nope', issuedAt: '2026-12-06T00:00:00Z' },
    ];

    const matched = matchRevocation(sampleManifest, rules);
    assert.deepEqual(
      matched.map(r => r.ruleId),
      ['r-id-unit', 'r-ver-outer', 'r-ver-unit', 'r-zip', 'r-unit-hash', 'r-pub-key', 'r-rel-key'],
    );
  });
});

describe('Phase 2 handoff URL & Release builder', () => {
  it('accepts strict HTTPS root origins only and constructs canonical intent links', () => {
    assert.equal(validateWebHostOrigin('https://weftale.cbnv.me/'), DEFAULT_WEB_HOST);
    assert.equal(validateWebHostOrigin('https://play.example.org:8443'), 'https://play.example.org:8443');

    assert.throws(() => validateWebHostOrigin('http://weftale.cbnv.me'), /HOST_ORIGIN_NOT_HTTPS/);
    assert.throws(() => validateWebHostOrigin('javascript:alert(1)'), /HOST_ORIGIN_NOT_HTTPS/);
    assert.throws(() => validateWebHostOrigin('https://user:pass@weftale.cbnv.me'), /HOST_ORIGIN_HAS_CREDENTIALS/);
    assert.throws(() => validateWebHostOrigin('https://weftale.cbnv.me/subpath'), /HOST_ORIGIN_HAS_PATH/);
    assert.throws(() => validateWebHostOrigin('https://weftale.cbnv.me/?q=1'), /HOST_ORIGIN_HAS_QUERY_OR_HASH/);

    const digest = 'sha256:' + 'e'.repeat(64);
    assert.equal(
      buildWebInstallUrl('https://weftale.cbnv.me/', { id: 'atelier.amber-folio', version: '1.2.0', manifestSha256: digest }),
      `https://weftale.cbnv.me/install#v=1&registry=weftale.official&id=atelier.amber-folio&version=1.2.0&manifestSha256=${encodeURIComponent(digest)}`,
    );
    assert.equal(
      buildDesktopDeepLink({ id: 'studio.desktop-bridge', version: '1.0.2', manifestSha256: digest }),
      `weftale://install?v=1&registry=weftale.official&id=studio.desktop-bridge&version=1.0.2&manifestSha256=${encodeURIComponent(digest)}`,
    );
    assert.equal(
      buildReleaseDownloadUrl('CyberNova2333/weftale-extension-shop', 'atelier.amber-folio', 'sha256:' + 'f'.repeat(64)),
      `https://github.com/CyberNova2333/weftale-extension-shop/releases/download/ext-atelier.amber-folio-release/${'f'.repeat(64)}.zip`,
    );

    // 拒绝非法 repoSlug、非稳定扩展 ID 与畸形 manifestSha256
    assert.throws(() => buildReleaseDownloadUrl('../evil/repo', 'atelier.amber-folio', 'sha256:' + 'f'.repeat(64)), /REPO_SLUG_INVALID/);
    assert.throws(() => buildReleaseDownloadUrl('owner/..', 'atelier.amber-folio', 'sha256:' + 'f'.repeat(64)), /REPO_SLUG_INVALID/);
    assert.throws(() => buildReleaseDownloadUrl('owner/repo/extra', 'atelier.amber-folio', 'sha256:' + 'f'.repeat(64)), /REPO_SLUG_INVALID/);
    assert.throws(() => buildReleaseDownloadUrl('CyberNova2333/weftale-extension-shop', '../bad', 'sha256:' + 'f'.repeat(64)), /EXTENSION_ID_INVALID/);
    assert.throws(() => buildWebInstallUrl('https://weftale.cbnv.me', { id: 'bad id', version: '1.0.0' }), /EXTENSION_ID_INVALID/);
    assert.throws(() => buildDesktopDeepLink({ id: 'atelier.amber-folio', version: '1.0.0', manifestSha256: 'md5:1234' }), /MANIFEST_SHA256_INVALID/);
  });
});

describe('Phase 2 demo /v1/ generator and siteBundle merge pipeline', () => {
  it('generates verifiable 6-package /v1/ tree, merges Astro output cleanly, and preserves siteBundle across fast revocation', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'weftale-shop-p2-'));
    try {
      const genDir = join(tmp, 'gen');
      const demo = await generateDemoV1Tree(genDir);

      // Verify root, head, revocations, and one detail/manifest end-to-end
      const rootBytes = new Uint8Array(await readFile(join(demo.v1Dir, 'roots/1.json')));
      await verifyRoot(rootBytes, { trustedRoot: demo.rootDocument, fallback: nodeVerifyFallback });

      const headBytes = new Uint8Array(await readFile(join(demo.v1Dir, 'head.json')));
      const head = await acceptCatalogHead(headBytes, { trustedRoot: demo.rootDocument, fallback: nodeVerifyFallback });
      assert.equal(head.document.signed.sequence, 2);

      const revBytes = new Uint8Array(await readFile(join(demo.v1Dir, 'revocations.json')));
      const rev = await acceptRevocationList(revBytes, {
        trustedRoot: demo.rootDocument,
        minSequence: head.document.signed.minRevocationSequence,
        fallback: nodeVerifyFallback,
      });
      assert.equal(rev.document.signed.entries.length, 1);
      assert.equal(rev.document.signed.entries[0].ruleId, 'rev-2026-demo-001');

      // Simulate CI workDir + siteDist merge
      const workDir = join(tmp, 'work');
      const distDir = join(workDir, 'dist');
      const v1Target = join(distDir, 'v1');
      await mkdir(v1Target, { recursive: true });
      const tree = await readDistTree(genDir);
      // Put files under workDir/dist
      const { writeDistTree } = await import('../tools/pipeline/catalog-builder.mjs');
      await writeDistTree(distDir, tree);
      await writeFile(join(workDir, 'previous-ledger.json'), JSON.stringify(null), 'utf8');
      await writeFile(join(workDir, 'next-ledger.json'), JSON.stringify(demo.nextLedger), 'utf8');
      await writeFile(join(workDir, 'live-watermark.json'), JSON.stringify(demo.liveWatermark), 'utf8');

      // Clean siteDist
      const siteDist = join(tmp, 'site-dist');
      await mkdir(join(siteDist, 'zh'), { recursive: true });
      await writeFile(join(siteDist, 'zh/index.html'), '<h1>Shop</h1>', 'utf8');

      const mergedRes = await mergeSiteIntoDist({ workDir, siteDistDir: siteDist });
      assert.equal(mergedRes.ok, true);
      assert.ok(mergedRes.siteBundle.assetName.startsWith('site-bundle-'));

      const mergedDist = await readDistTree(distDir);
      assert.equal(Buffer.from(mergedDist.get('CNAME')).toString('utf8'), 'shop.weftale.cbnv.me\n');
      assert.equal(mergedDist.get('.nojekyll').length, 0);
      assert.ok(mergedDist.has('v1/head.json'));

      // Verify siteBundle pack/unpack integrity & tamper rejection
      const bundleBytes = new Uint8Array(await readFile(join(workDir, mergedRes.siteBundle.assetName)));
      const unpacked = unpackSiteBundle(bundleBytes, mergedRes.siteBundle);
      assert.equal(Buffer.from(unpacked.get('zh/index.html')).toString('utf8'), '<h1>Shop</h1>');

      const tampered = new Uint8Array(bundleBytes);
      tampered[tampered.length - 1] ^= 0xff;
      assert.throws(() => unpackSiteBundle(tampered, mergedRes.siteBundle), { code: 'SITE_BUNDLE_HASH_MISMATCH' });

      // Reject conflicting v1/ path in siteDistDir
      const badSiteDist = join(tmp, 'bad-site');
      await mkdir(join(badSiteDist, 'v1'), { recursive: true });
      await writeFile(join(badSiteDist, 'v1/head.json'), '{}', 'utf8');
      await assert.rejects(() => mergeSiteIntoDist({ workDir, siteDistDir: badSiteDist }), { code: 'SITE_DIST_CONFLICT' });

      // Verify buildFastRevocation preserves siteBundle on nextLedger
      const updatedLedger = JSON.parse(await readFile(join(workDir, 'next-ledger.json'), 'utf8'));
      const fast = await buildFastRevocation({
        previousLedger: updatedLedger,
        liveWatermark: demo.liveWatermark,
        rootDocument: demo.rootDocument,
        revocationsAdd: [{
          ruleId: 'rev-2026-demo-002',
          selector: { kind: 'id', id: 'atelier.amber-folio' },
          reason: 'integrity',
          notice: 'Follow-up revocation test',
          issuedAt: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
        }],
        revocationKey: demo.keys.revocation,
        existingFiles: mergedDist,
      });
      assert.deepEqual(fast.nextLedger.siteBundle, updatedLedger.siteBundle);
      assert.ok(fast.files.has('zh/index.html'));
      assert.ok(fast.files.has('CNAME'));
      assert.ok(fast.files.has('.nojekyll'));
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });

  it('builds a valid original starter datapack ZIP passing inspectWeftaleZip', async () => {
    const { execFileSync } = await import('node:child_process');
    const { inspectWeftaleZip } = await import('../src/cli/pack-inspect.mjs');
    const tmp = await mkdtemp(join(tmpdir(), 'weftale-starter-'));
    try {
      const zipOut = join(tmp, 'starter.zip');
      const out = JSON.parse(
        execFileSync(
          process.execPath,
          ['examples/starter-datapack/build-sample-zip.mjs', '--out', zipOut],
          { encoding: 'utf8' },
        ),
      );
      assert.equal(out.ok, true);
      assert.equal(out.packageId, 'starter.hello-chronicle');
      assert.equal(out.version, '1.0.0');
      const inspected = inspectWeftaleZip(new Uint8Array(await readFile(zipOut)), {
        environments: ['browser', 'desktop'],
      });
      assert.equal(inspected.packageKind, 'datapack');
      assert.equal(inspected.units[0].execution, 'data');
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });
});

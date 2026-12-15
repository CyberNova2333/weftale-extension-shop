import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { canonicalize } from '../src/protocol/json.mjs';
import { loadPrivateKey, publicKeyDescriptor, sha256Digest, signPackManifest, signRegistryBody } from '../src/cli/crypto.mjs';
import {
  SUBMISSION_PATH_RE, buildGitHubWebNewFileUrl, deriveSubmissionTarget,
} from '../src/cli/submission-path.mjs';
import { resolveGitHubToken, submitSubmission } from '../src/cli/submit.mjs';
import { writeZip } from '../src/cli/zip.mjs';
import { buildCliBundle } from '../tools/site/build-cli.mjs';

const execFileAsync = promisify(execFile);
const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const CLI_PATH = resolve(REPO_ROOT, 'src/cli/weftale-shop.mjs');

async function runCli(args, envExtra = {}) {
  return execFileAsync(process.execPath, [CLI_PATH, ...args], {
    cwd: REPO_ROOT,
    env: { ...process.env, ...envExtra },
  });
}

describe('weftale-shop 统一 CLI', () => {
  it('支持 --help 与 verify --self-test 标准向量密码学自检', async () => {
    const help = await runCli(['--help']);
    assert.match(help.stdout, /keygen/);
    assert.match(help.stdout, /propose/);
    assert.match(help.stdout, /root rotate/);

    const selfTest = await runCli(['verify', '--self-test']);
    const parsed = JSON.parse(selfTest.stdout);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.calibrationBytes, 209);
    assert.equal(parsed.calibrationSha256, 'sha256:13ccbc963b8eb68cc5f2ab9687dcc154ddf71f50fcf3bab69f68a6cd158b63a3');
    assert.equal(parsed.algorithms['ml-dsa-65'].valid, true);
    assert.equal(parsed.algorithms['slh-dsa-sha2-192s'].tamperedRejected, true);
  });

  it('keygen 支持口令加密输出且禁止把私钥写入仓库内部', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'weftale-cli-'));
    try {
      const inside = join(REPO_ROOT, 'forbidden-key.pem');
      await assert.rejects(
        () => runCli(['keygen', '--out', inside]),
        err => /PRIVATE_KEY_PATH/.test(err.stderr),
      );

      const encKeyPath = join(tmp, 'publisher.pem');
      const res = await runCli(['keygen', '--out', encKeyPath], { WEFTALE_SHOP_KEY_PASSPHRASE: 'test-passphrase-123' });
      const info = JSON.parse(res.stdout);
      assert.equal(info.ok, true);
      assert.equal(info.encrypted, true);
      assert.equal(info.publicKey.alg, 'ml-dsa-65');
      assert.doesNotMatch(res.stdout, /PRIVATE KEY/);

      const pem = await readFile(encKeyPath, 'utf8');
      assert.match(pem, /BEGIN ENCRYPTED PRIVATE KEY/);

      await writeFile(join(tmp, 'publisher.pub.json'), JSON.stringify(info.publicKey), 'utf8');
      assert.throws(() => loadPrivateKey(encKeyPath, 'wrong-pass'), err => err.code === 'KEY_DECRYPT_FAILED');
      const loaded = loadPrivateKey(encKeyPath, 'test-passphrase-123');
      assert.equal(loaded.asymmetricKeyType, 'ml-dsa-65');
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });

  it('完整端到端演练：keygen -> root init -> propose -> verify -> yank -> root rotate (--dry-run 与实际换根)', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'weftale-e2e-cli-'));
    try {
      // 1. 生成 3 把离线根 + 3 把在线角色 + 1 把开发者密钥
      const rootKeys = [join(tmp, 'r1.pem'), join(tmp, 'r2.pem'), join(tmp, 'r3.pem'), join(tmp, 'r4.pem')];
      const rootPubFiles = [join(tmp, 'r1.pub.json'), join(tmp, 'r2.pub.json'), join(tmp, 'r3.pub.json'), join(tmp, 'r4.pub.json')];
      for (let i = 0; i < 4; i++) {
        const out = JSON.parse((await runCli(['keygen', '--root', '--out', rootKeys[i]])).stdout);
        await writeFile(rootPubFiles[i], JSON.stringify(out.publicKey), 'utf8');
      }
      const roleKeys = {};
      const rolePubFiles = {};
      for (const role of ['release', 'catalog', 'revocation', 'publisher']) {
        roleKeys[role] = join(tmp, `${role}.pem`);
        rolePubFiles[role] = join(tmp, `${role}.pub.json`);
        const out = JSON.parse((await runCli(['keygen', '--out', roleKeys[role]])).stdout);
        await writeFile(rolePubFiles[role], JSON.stringify(out.publicKey), 'utf8');
      }

      // 2. root init (2-of-3)
      const root1Path = join(tmp, 'root-1.json');
      const initOut = JSON.parse((await runCli([
        'root', 'init',
        '--root-keys', `${rootKeys[0]},${rootKeys[1]}`,
        '--root-pubs', `${rootPubFiles[0]},${rootPubFiles[1]},${rootPubFiles[2]}`,
        '--threshold', '2',
        '--release-pub', rolePubFiles.release,
        '--catalog-pub', rolePubFiles.catalog,
        '--revocation-pub', rolePubFiles.revocation,
        '--days', '365',
        '--now', '2026-12-06T00:00:00Z',
        '--out', root1Path,
      ])).stdout);
      assert.equal(initOut.ok, true);
      assert.equal(initOut.version, 1);

      // 不允许静默回退：未加 --allow-node-pq 验证 SLH-DSA 根应报 CRYPTO_UNAVAILABLE
      await assert.rejects(
        () => runCli(['verify', root1Path, '--verify', '--trusted-root', root1Path, '--trusted-root-sha256', initOut.sha256, '--now', '2026-12-06T01:00:00Z']),
        err => /CRYPTO_UNAVAILABLE/.test(err.stderr),
      );
      const verifiedRoot = JSON.parse((await runCli([
        'verify', root1Path, '--verify',
        '--trusted-root', root1Path,
        '--trusted-root-sha256', initOut.sha256,
        '--now', '2026-12-06T01:00:00Z',
        '--allow-node-pq',
      ])).stdout);
      assert.equal(verifiedRoot.ok, true);
      assert.equal(verifiedRoot.usedNodeFallback, true);

      // 3. 打包并运行 propose -> verify -> yank
      const pubPriv = loadPrivateKey(roleKeys.publisher);
      const pubDesc = publicKeyDescriptor(pubPriv);
      const codeBytes = Buffer.from('export function apply() { return true; }', 'utf8');
      const packObj = {
        format: 1, id: 'paper.cli-plugin', version: '1.0.0', name: 'CLI 插件', publisher: '纸艺工坊',
        kind: 'plugin', entry: 'code/main.mjs', persistence: 'none',
        targets: ['stage@1'], caps: [], budget: { archiveBytes: 1024 * 1024 },
        registers: [{ slot: 'stage:fx@1', name: 'paper.glow' }],
        writes: { hooks: [], intercepts: [], isolateProvides: [], invokes: [] },
        files: { 'code/main.mjs': sha256Digest(codeBytes) },
      };
      const zipBytes = writeZip({
        'pack.json': Buffer.from(canonicalize(packObj), 'utf8'),
        'signature.json': Buffer.from(canonicalize(signPackManifest(packObj, pubPriv)), 'utf8'),
        'code/main.mjs': codeBytes,
      });
      const zipPath = join(tmp, 'plugin.zip');
      await writeFile(zipPath, zipBytes);

      const subPath = join(tmp, 'submission.json');
      const propOut = JSON.parse((await runCli([
        'propose', zipPath,
        '--key', roleKeys.publisher,
        '--publisher-name', '纸艺工坊',
        '--category', 'command',
        '--license', 'AGPL-3.0-only',
        '--host-range', '>=0.1.0 <1.0.0',
        '--environments', 'browser,desktop',
        '--repo', 'https://github.com/example/paper-cli-plugin',
        '--commit', 'a'.repeat(40),
        '--prebuilt-url', 'https://github.com/example/paper-cli-plugin/releases/download/v1.0.0/plugin.zip',
        '--out', subPath,
      ])).stdout);
      assert.equal(propOut.ok, true);
      assert.equal(propOut.publisherKeyId, pubDesc.keyId);

      // 校验提取出的 proposal
      const subObj = JSON.parse(await readFile(subPath, 'utf8'));
      const propOnlyPath = join(tmp, 'proposal.json');
      await writeFile(propOnlyPath, canonicalize(subObj.proposal), 'utf8');
      const verifiedProp = JSON.parse((await runCli(['verify', propOnlyPath, '--verify'])).stdout);
      assert.equal(verifiedProp.signatureStatus, 'publisher-key-only');

      const yankPath = join(tmp, 'yank.json');
      const yankRes = JSON.parse((await runCli([
        'yank', 'paper.cli-plugin',
        '--versions', '1.0.0',
        '--reason', 'superseded',
        '--key', roleKeys.publisher,
        '--out', yankPath,
      ])).stdout);
      assert.equal(yankRes.ok, true);

      // 4. 演练连续换根 (r1/r2/r3 -> r2/r3/r4, 需同时满足旧根与新根 2-of-3)
      const dryRun = JSON.parse((await runCli([
        'root', 'rotate',
        '--previous-root', root1Path,
        '--sign-keys', `${rootKeys[0]},${rootKeys[1]},${rootKeys[3]}`,
        '--root-pubs', `${rootPubFiles[1]},${rootPubFiles[2]},${rootPubFiles[3]}`,
        '--threshold', '2',
        '--release-pub', rolePubFiles.release,
        '--catalog-pub', rolePubFiles.catalog,
        '--revocation-pub', rolePubFiles.revocation,
        '--days', '365',
        '--now', '2026-12-06T02:00:00Z',
        '--dry-run',
      ])).stdout);
      assert.equal(dryRun.dryRun, true);
      assert.equal(dryRun.transition, 'rotation');
      assert.equal(dryRun.version, 2);

      const root2Path = join(tmp, 'root-2.json');
      const rotOut = JSON.parse((await runCli([
        'root', 'rotate',
        '--previous-root', root1Path,
        '--sign-keys', `${rootKeys[0]},${rootKeys[1]},${rootKeys[3]}`,
        '--root-pubs', `${rootPubFiles[1]},${rootPubFiles[2]},${rootPubFiles[3]}`,
        '--threshold', '2',
        '--release-pub', rolePubFiles.release,
        '--catalog-pub', rolePubFiles.catalog,
        '--revocation-pub', rolePubFiles.revocation,
        '--days', '365',
        '--now', '2026-12-06T02:00:00Z',
        '--out', root2Path,
      ])).stdout);
      assert.equal(rotOut.version, 2);

      const verifyRot = JSON.parse((await runCli([
        'verify', root2Path, '--verify',
        '--trusted-root', root1Path,
        '--trusted-root-sha256', initOut.sha256,
        '--now', '2026-12-06T02:10:00Z',
        '--allow-node-pq',
      ])).stdout);
      assert.equal(verifyRot.transition, 'rotation');
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });

  it('deriveSubmissionTarget 与 buildGitHubWebNewFileUrl 兼容常规、预发行截断与 yank 规则', () => {
    const pubUpper = {
      action: 'publish',
      proposal: { signed: { id: 'paper.alpha-ui', version: '1.2.0-RC.1' } },
    };
    const resUpper = deriveSubmissionTarget(pubUpper, { hashHex: '0123456789abcdef' });
    assert.equal(resUpper.namespace, 'paper');
    assert.equal(resUpper.requestId, 'paper.alpha-ui-1.2.0-rc.1');
    assert.equal(resUpper.targetPath, 'submissions/paper/paper.alpha-ui-1.2.0-rc.1.json');
    assert.match(resUpper.targetPath, SUBMISSION_PATH_RE);

    const url = buildGitHubWebNewFileUrl('CyberNova2333/weftale-extension-shop', resUpper.targetPath);
    assert.equal(
      url,
      'https://github.com/CyberNova2333/weftale-extension-shop/new/main?filename=submissions%2Fpaper%2Fpaper.alpha-ui-1.2.0-rc.1.json',
    );
    assert.ok(!url.includes('value='));

    const longId = `paper.${'very-long-segment-'.repeat(8)}end`;
    const resLong = deriveSubmissionTarget(
      { action: 'publish', proposal: { signed: { id: longId, version: '2.0.0-alpha.12345' } } },
      { hashHex: 'abcdef0123456789' },
    );
    assert.ok(resLong.requestId.length <= 128);
    assert.ok(resLong.requestId.endsWith('-abcdef01'));
    assert.match(resLong.targetPath, SUBMISSION_PATH_RE);

    const resYank = deriveSubmissionTarget(
      { action: 'yank', request: { signed: { id: 'paper.alpha-ui', versions: ['1.0.0', '1.0.1'] } } },
      { hashHex: 'fedcba9876543210' },
    );
    assert.equal(resYank.requestId, 'yank-paper.alpha-ui-fedcba987654');
    assert.match(resYank.targetPath, SUBMISSION_PATH_RE);

    assert.throws(() => deriveSubmissionTarget({ signed: { type: 'manifest' } }), err => err.code === 'INVALID_SUBMISSION');
    assert.throws(() => buildGitHubWebNewFileUrl('bad slug', resUpper.targetPath), err => err.code === 'CLI_USAGE');
    assert.throws(() => buildGitHubWebNewFileUrl('CyberNova2333/weftale-extension-shop', 'submissions/paper/../x.json'), err => err.code === 'SUBMISSION_PATH_INVALID');
  });

  it('submitSubmission 覆盖 dry-run、Fork API 开 PR、同仓直接开 PR、并发重试、防覆盖、缺失凭据与篡改拒绝', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'weftale-submit-'));
    try {
      const keyPath = join(tmp, 'dev.pem');
      const pubOut = JSON.parse((await runCli(['keygen', '--out', keyPath])).stdout);
      const priv = loadPrivateKey(keyPath);
      const codeBytes = Buffer.from('export const ok = true;\n', 'utf8');
      const packObj = {
        format: 1, id: 'paper.zero-clone', version: '1.0.0', name: 'Zero Clone Demo', publisher: 'Workshop',
        kind: 'plugin', entry: 'code/main.mjs', persistence: 'none',
        targets: ['stage@1'], caps: [], budget: { archiveBytes: 1024 * 1024 },
        registers: [{ slot: 'stage:fx@1', name: 'paper.fx' }],
        writes: { hooks: [], intercepts: [], isolateProvides: [], invokes: [] },
        files: { 'code/main.mjs': sha256Digest(codeBytes) },
      };
      const zipPath = join(tmp, 'pack.zip');
      await writeFile(zipPath, writeZip({
        'pack.json': Buffer.from(canonicalize(packObj), 'utf8'),
        'signature.json': Buffer.from(canonicalize(signPackManifest(packObj, priv)), 'utf8'),
        'code/main.mjs': codeBytes,
      }));
      const subPath = join(tmp, 'sub.json');
      await runCli([
        'propose', zipPath,
        '--key', keyPath,
        '--publisher-name', 'Workshop',
        '--category', 'command',
        '--license', 'MIT',
        '--host-range', '>=0.1.0 <1.0.0',
        '--environments', 'browser,desktop',
        '--repo', 'https://github.com/example/zero-clone',
        '--commit', 'b'.repeat(40),
        '--prebuilt-url', 'https://github.com/example/zero-clone/releases/download/v1.0.0/pack.zip',
        '--out', subPath,
      ]);
      const subBytes = await readFile(subPath);
      const subObj = JSON.parse(subBytes.toString('utf8'));
      const canonText = canonicalize(subObj);

      // 1. CLI --dry-run (without GH_TOKEN / gh)
      const dryOut = JSON.parse((await runCli(['submit', subPath, '--dry-run'], { GH_TOKEN: '', GITHUB_TOKEN: '', PATH: '/nonexistent' })).stdout);
      assert.equal(dryOut.ok, true);
      assert.equal(dryOut.dryRun, true);
      assert.equal(dryOut.targetPath, 'submissions/paper/paper.zero-clone-1.0.0.json');
      assert.equal(dryOut.action, 'publish');

      // Reject bare proposal
      const barePath = join(tmp, 'bare-proposal.json');
      await writeFile(barePath, canonicalize(subObj.proposal), 'utf8');
      await assert.rejects(() => runCli(['submit', barePath, '--dry-run']), err => /INVALID_SUBMISSION/.test(err.stderr));

      // Missing auth error test & verify token helper rejects empty
      assert.throws(() => resolveGitHubToken({ env: {}, execFileSyncImpl: () => { throw new Error('missing'); } }), err => err.code === 'AUTH_REQUIRED');

      // 2. Full mock Fork PR workflow (including polling + merge-upstream + branch 422 retry + exact canonical JCS content check)
      const calls = [];
      let pollCount = 0;
      let refCreateCount = 0;
      const ownerJsonB64 = Buffer.from(JSON.stringify({
        schema: 1,
        namespace: 'paper',
        owners: [{ githubId: 4242, githubLogin: 'dev-user', keys: [pubOut.publicKey] }],
        transfers: [],
      }), 'utf8').toString('base64');

      const mockJson = (status, data) => new Response(JSON.stringify(data), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });

      const forkFetch = async (url, init = {}) => {
        const u = new URL(url);
        const key = `${init.method ?? 'GET'} ${u.pathname}`;
        const body = init.body ? JSON.parse(init.body) : undefined;
        calls.push({ key, body, redirect: init.redirect });
        if (key === 'GET /user') return mockJson(200, { id: 4242, login: 'dev-user' });
        if (key === 'GET /repos/CyberNova2333/weftale-extension-shop') return mockJson(200, { full_name: 'CyberNova2333/weftale-extension-shop' });
        if (key === 'GET /repos/CyberNova2333/weftale-extension-shop/contents/submissions/paper/paper.zero-clone-1.0.0.json') return mockJson(404, { message: 'Not Found' });
        if (key === 'GET /repos/CyberNova2333/weftale-extension-shop/contents/policy/owners/paper.json') return mockJson(200, { content: ownerJsonB64 });
        if (key === 'GET /repos/dev-user/weftale-extension-shop') return mockJson(404, { message: 'Not Found' });
        if (key === 'POST /repos/CyberNova2333/weftale-extension-shop/forks') return mockJson(202, { name: 'weftale-extension-shop' });
        if (key === 'GET /repos/dev-user/weftale-extension-shop/git/ref/heads/main') {
          pollCount++;
          if (pollCount === 1) return mockJson(409, { message: 'Git Repository is empty.' });
          return mockJson(200, { object: { sha: 'c'.repeat(40) } });
        }
        if (key === 'POST /repos/dev-user/weftale-extension-shop/merge-upstream') return mockJson(200, { message: 'Merged' });
        if (key === 'POST /repos/dev-user/weftale-extension-shop/git/refs') {
          refCreateCount++;
          if (refCreateCount === 1) return mockJson(422, { message: 'Reference already exists' });
          return mockJson(201, { ref: body.ref });
        }
        if (key === 'PUT /repos/dev-user/weftale-extension-shop/contents/submissions/paper/paper.zero-clone-1.0.0.json') {
          const uploaded = Buffer.from(body.content, 'base64').toString('utf8');
          assert.equal(uploaded, canonText);
          assert.ok(!uploaded.endsWith('\n'));
          return mockJson(201, { content: { path: 'submissions/paper/paper.zero-clone-1.0.0.json' } });
        }
        if (key === 'POST /repos/CyberNova2333/weftale-extension-shop/pulls') {
          assert.ok(body.head.startsWith('dev-user:'));
          return mockJson(201, { number: 77, html_url: 'https://github.com/CyberNova2333/weftale-extension-shop/pull/77' });
        }
        throw new Error(`Unexpected mock call: ${key}`);
      };

      const resFork = await submitSubmission({
        submissionBytes: subBytes,
        token: 'ghp_secret_must_never_leak',
        fetchImpl: forkFetch,
        sleepImpl: async () => {},
      });
      assert.equal(resFork.ok, true);
      assert.equal(resFork.usedFork, true);
      assert.equal(resFork.prNumber, 77);
      assert.equal(resFork.ownerCheck.actorMatched, true);
      assert.equal(resFork.ownerCheck.keyMatched, true);
      assert.ok(calls.every(c => c.redirect === 'error'));
      assert.ok(!JSON.stringify(resFork).includes('ghp_secret_must_never_leak'));

      // 3. Direct same-repo PR when actor owns upstream or direct: true
      const directFetch = async (url, init = {}) => {
        const u = new URL(url);
        const key = `${init.method ?? 'GET'} ${u.pathname}`;
        const body = init.body ? JSON.parse(init.body) : undefined;
        if (key === 'GET /user') return mockJson(200, { id: 1, login: 'CyberNova2333' });
        if (key === 'GET /repos/CyberNova2333/weftale-extension-shop') return mockJson(200, { full_name: 'CyberNova2333/weftale-extension-shop' });
        if (key === 'GET /repos/CyberNova2333/weftale-extension-shop/contents/submissions/paper/paper.zero-clone-1.0.0.json') return mockJson(404, {});
        if (key === 'GET /repos/CyberNova2333/weftale-extension-shop/contents/policy/owners/paper.json') return mockJson(404, {});
        if (key === 'GET /repos/CyberNova2333/weftale-extension-shop/git/ref/heads/main') return mockJson(200, { object: { sha: 'd'.repeat(40) } });
        if (key === 'POST /repos/CyberNova2333/weftale-extension-shop/git/refs') return mockJson(201, { ref: body.ref });
        if (key === 'PUT /repos/CyberNova2333/weftale-extension-shop/contents/submissions/paper/paper.zero-clone-1.0.0.json') return mockJson(201, {});
        if (key === 'POST /repos/CyberNova2333/weftale-extension-shop/pulls') {
          assert.ok(!body.head.includes(':'));
          return mockJson(201, { number: 78, html_url: 'https://github.com/CyberNova2333/weftale-extension-shop/pull/78' });
        }
        throw new Error(`Unexpected direct mock call: ${key}`);
      };
      const resDirect = await submitSubmission({
        submissionBytes: subBytes,
        token: 'ghp_direct',
        fetchImpl: directFetch,
      });
      assert.equal(resDirect.usedFork, false);
      assert.equal(resDirect.prNumber, 78);

      // 4. Reject overwriting existing submission
      await assert.rejects(
        () => submitSubmission({
          submissionBytes: subBytes,
          token: 'ghp_exists',
          fetchImpl: async url => {
            const p = new URL(url).pathname;
            if (p === '/user') return mockJson(200, { id: 4242, login: 'dev-user' });
            if (p === '/repos/CyberNova2333/weftale-extension-shop') return mockJson(200, {});
            if (p.endsWith('paper.zero-clone-1.0.0.json')) return mockJson(200, { sha: 'abc' });
            throw new Error(`Should have aborted before ${p}`);
          },
        }),
        err => err.code === 'SUBMISSION_EXISTS',
      );

      // 5. Reject tampered publish signature BEFORE network calls
      const badSub = structuredClone(subObj);
      badSub.proposal.signed.summary = 'tampered';
      let netCalled = false;
      await assert.rejects(
        () => submitSubmission({
          submissionBytes: JSON.stringify(badSub),
          token: 'ghp_bad',
          fetchImpl: async () => { netCalled = true; throw new Error('Should not reach network'); },
        }),
        err => err.code === 'SIGNATURE_INVALID',
      );
      assert.equal(netCalled, false);

      // 6. Reject yank with mismatched signature against registered owner key
      const yankBody = { schema: 1, registry: 'weftale.official', type: 'yank', id: 'paper.zero-clone', versions: ['1.0.0'], reason: 'superseded' };
      const yankSub = { action: 'yank', request: { signed: yankBody, signatures: [signRegistryBody(yankBody, 'publisher', priv)] } };
      yankSub.request.signed.reason = 'vulnerability';
      await assert.rejects(
        () => submitSubmission({
          submissionBytes: JSON.stringify(yankSub),
          token: 'ghp_yank',
          fetchImpl: async url => {
            const p = new URL(url).pathname;
            if (p === '/user') return mockJson(200, { id: 4242, login: 'dev-user' });
            if (p === '/repos/CyberNova2333/weftale-extension-shop') return mockJson(200, {});
            if (p.endsWith('.json') && p.includes('submissions/')) return mockJson(404, {});
            if (p.endsWith('/policy/owners/paper.json')) return mockJson(200, { content: ownerJsonB64 });
            throw new Error(`Should have stopped at signature verification before ${p}`);
          },
        }),
        err => err.code === 'SIGNATURE_INVALID',
      );
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });

  it('脱离本仓库运行时 keygen 放行仓库外路径且守卫任意外部 Git 仓库', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'weftale-detached-cli-'));
    try {
      const detachedSrc = join(tmp, 'detached-app');
      await cp(resolve(REPO_ROOT, 'src'), join(detachedSrc, 'src'), { recursive: true });
      const detachedCli = join(detachedSrc, 'src', 'cli', 'weftale-shop.mjs');
      const runDetached = (args, cwd = tmp) => execFileAsync(process.execPath, [detachedCli, ...args], { cwd });

      const devKeyPath = join(tmp, 'outside-keys', 'dev.pem');
      const keyRes = JSON.parse((await runDetached(['keygen', '--out', devKeyPath])).stdout);
      assert.equal(keyRes.ok, true);

      const fakeRepo = join(tmp, 'other-repo');
      await mkdir(join(fakeRepo, '.git'), { recursive: true });
      await assert.rejects(
        () => runDetached(['keygen', '--out', join(fakeRepo, 'secrets', 'bad.pem')]),
        err => /PRIVATE_KEY_PATH/.test(err.stderr),
      );
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });

  const hasSiteDeps = existsSync(resolve(REPO_ROOT, 'site/node_modules/astro/package.json'));

  it('单文件打包后的 weftale-shop.mjs 可在隔离目录独立执行且 keygen 正确守卫外部 Git 仓库', { skip: !hasSiteDeps }, async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'weftale-bundled-cli-'));
    try {
      const cliDir = join(tmp, 'dist-cli');
      const built = await buildCliBundle({ outDir: cliDir });
      const bundleText = await readFile(built.outPath, 'utf8');
      assert.ok(bundleText.startsWith('#!/usr/bin/env node\n'));
      assert.ok(!bundleText.slice('#!/usr/bin/env node\n'.length).trimStart().startsWith('#!'));

      const shaFile = await readFile(built.sha256Path, 'utf8');
      const actualHex = createHash('sha256').update(Buffer.from(bundleText, 'utf8')).digest('hex');
      assert.equal(shaFile, `${actualHex}  weftale-shop.mjs\n`);

      const runBundled = (args, cwd = tmp) => execFileAsync(process.execPath, [built.outPath, ...args], { cwd });

      const helpOut = await runBundled(['--help']);
      assert.match(helpOut.stdout, /submit/);

      const selfOut = await runBundled(['verify', '--self-test']);
      assert.equal(JSON.parse(selfOut.stdout).ok, true);

      // Outside any git repository -> succeeds!
      const devKeyPath = join(tmp, 'outside-keys', 'dev.pem');
      const keyRes = JSON.parse((await runBundled(['keygen', '--out', devKeyPath])).stdout);
      assert.equal(keyRes.ok, true);

      // Inside a git repository -> blocked!
      const fakeRepo = join(tmp, 'other-repo');
      await mkdir(join(fakeRepo, '.git'), { recursive: true });
      await assert.rejects(
        () => runBundled(['keygen', '--out', join(fakeRepo, 'secrets', 'bad.pem')]),
        err => /PRIVATE_KEY_PATH/.test(err.stderr),
      );

      // Standalone propose + submit --dry-run
      const priv = loadPrivateKey(devKeyPath);
      const codeBytes = Buffer.from('export const standalone = 1;\n', 'utf8');
      const packObj = {
        format: 1, id: 'paper.standalone', version: '1.0.0', name: 'Standalone Test', publisher: 'Workshop',
        kind: 'plugin', entry: 'code/main.mjs', persistence: 'none',
        targets: ['stage@1'], caps: [], budget: { archiveBytes: 1024 * 1024 },
        registers: [{ slot: 'stage:fx@1', name: 'paper.solo' }],
        writes: { hooks: [], intercepts: [], isolateProvides: [], invokes: [] },
        files: { 'code/main.mjs': sha256Digest(codeBytes) },
      };
      const zipPath = join(tmp, 'solo.zip');
      await writeFile(zipPath, writeZip({
        'pack.json': Buffer.from(canonicalize(packObj), 'utf8'),
        'signature.json': Buffer.from(canonicalize(signPackManifest(packObj, priv)), 'utf8'),
        'code/main.mjs': codeBytes,
      }));
      const outJson = join(tmp, 'solo-sub.json');
      const prop = JSON.parse((await runBundled([
        'propose', zipPath,
        '--key', devKeyPath,
        '--publisher-name', 'Workshop',
        '--category', 'command',
        '--license', 'MIT',
        '--host-range', '>=0.1.0 <1.0.0',
        '--environments', 'browser,desktop',
        '--repo', 'https://github.com/example/solo',
        '--commit', 'e'.repeat(40),
        '--prebuilt-url', 'https://github.com/example/solo/releases/download/v1.0.0/solo.zip',
        '--out', outJson,
      ])).stdout);
      assert.equal(prop.suggestedPath, 'submissions/paper/paper.standalone-1.0.0.json');

      const dry = JSON.parse((await runBundled(['submit', outJson, '--dry-run'])).stdout);
      assert.equal(dry.ok, true);
      assert.equal(dry.dryRun, true);
      assert.equal(dry.targetPath, 'submissions/paper/paper.standalone-1.0.0.json');
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });
});

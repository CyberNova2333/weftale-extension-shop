import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { canonicalize } from '../src/protocol/json.mjs';
import { loadPrivateKey, publicKeyDescriptor, sha256Digest, signPackManifest } from '../src/cli/crypto.mjs';
import { writeZip } from '../src/cli/zip.mjs';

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
});

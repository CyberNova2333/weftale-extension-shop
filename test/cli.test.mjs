import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm, truncate, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { canonicalize, signatureMessage } from '../src/protocol/index.mjs';
import { fixture, proposal, root } from './fixtures.mjs';

const script = fileURLToPath(new URL('../scripts/registry-check.mjs', import.meta.url));
function run(args) {
  const result = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', timeout: 15000, maxBuffer: 1024 * 1024 });
  assert.equal(result.error, undefined);
  return result;
}
async function temporary(fn) {
  const directory = await mkdtemp(join(tmpdir(), 'weftale-registry-cli-'));
  try { await fn(directory); } finally { await rm(directory, { recursive: true, force: true }); }
}
async function documentFile(directory, name, document) {
  const path = join(directory, name);
  await writeFile(path, canonicalize(document));
  return path;
}
function failure(result, code) {
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  const error = JSON.parse(result.stderr);
  assert.equal(error.ok, false);
  assert.equal(error.error.code, code);
  return error;
}
test('CLI：规范对象默认只报告结构合法，不声称验签或安装成功', () => temporary(async directory => {
  const file = await documentFile(directory, 'intent.json', fixture('install-intent'));
  const result = run([file]);
  assert.equal(result.status, 0);
  const output = JSON.parse(result.stdout);
  assert.equal(output.kind, 'install-intent');
  assert.equal(output.signatureStatus, 'not-checked');
  assert.deepEqual(output.checks, ['canonical-json', 'structure']);
}));
test('CLI：拒绝非规范字节和重复键', () => temporary(async directory => {
  const file = join(directory, 'bad.json');
  await writeFile(file, canonicalize(fixture('install-intent')) + '\n');
  failure(run([file]), 'NON_CANONICAL');
  await writeFile(file, '{"a":1,"a":2}');
  failure(run([file]), 'DUPLICATE_KEY');
}));
test('CLI：显式manifest类型不能把proposal降级通过', () => temporary(async directory => {
  const file = await documentFile(directory, 'proposal.json', proposal());
  failure(run([file, '--kind', 'manifest']), 'INVALID_DOCUMENT');
}));
test('CLI：拒绝无根锚、无独立指纹和错误根指纹', () => temporary(async directory => {
  const file = await documentFile(directory, 'manifest.json', fixture('manifest'));
  const anchor = await documentFile(directory, 'root.json', root());
  failure(run([file, '--verify']), 'CLI_USAGE');
  failure(run([file, '--verify', '--trusted-root', anchor]), 'CLI_USAGE');
  failure(run([file, '--verify', '--trusted-root', anchor, '--trusted-root-sha256', 'sha256:' + '0'.repeat(64)]), 'HASH_MISMATCH');
}));
test('CLI：被明确pin的根也不能使无效发行签名通过', () => temporary(async directory => {
  const document = root();
  const pin = 'sha256:' + createHash('sha256').update(canonicalize(document)).digest('hex');
  const anchor = await documentFile(directory, 'root.json', document);
  const file = await documentFile(directory, 'manifest.json', fixture('manifest'));
  failure(run([file, '--verify', '--trusted-root', anchor, '--trusted-root-sha256', pin, '--now', '2026-12-04T01:00:00Z']), 'SIGNATURE_INVALID');
}));
test('CLI：真实ML-DSA提案签名可验，仍只说明开发者密钥签名', () => temporary(async directory => {
  const document = proposal();
  const pair = generateKeyPairSync('ml-dsa-65');
  const raw = pair.publicKey.export({ format: 'jwk' }).pub;
  const publicBytes = Buffer.from(raw, 'base64url');
  const keyId = 'sha256:' + createHash('sha256').update(publicBytes).digest('hex');
  document.signed.publisher.key = { keyId, alg: 'ml-dsa-65', publicKey: publicBytes.toString('base64url') };
  document.signatures = [{ role: 'publisher', keyId, alg: 'ml-dsa-65', value: sign(null, signatureMessage('publisher', document.signed), pair.privateKey).toString('base64url') }];
  const file = await documentFile(directory, 'proposal.json', document);
  const result = run([file, '--verify']);
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.signatureStatus, 'publisher-key-only');
  document.signed.summary = '签名后被改写';
  await writeFile(file, canonicalize(document));
  failure(run([file, '--verify']), 'SIGNATURE_INVALID');
}));
test('CLI：缺失文件、目录和超预算稀疏文件明确失败', () => temporary(async directory => {
  failure(run([join(directory, 'missing.json')]), 'FILE_READ');
  const child = join(directory, 'folder');
  await mkdir(child);
  failure(run([child]), 'FILE_READ');
  const large = join(directory, 'large.json');
  await writeFile(large, '');
  await truncate(large, 8 * 1024 * 1024 + 1);
  failure(run([large]), 'JSON_LIMIT');
}));
test('CLI：无效选项、重复选项、不适用的验签选项和无效时钟被拒绝', () => temporary(async directory => {
  const file = await documentFile(directory, 'intent.json', fixture('install-intent'));
  for (const extra of [
    ['--unknown'], ['--kind'], ['--kind', 'install-intent', '--kind', 'install-intent'],
    ['--now', '2026-12-04T01:00:00Z'], ['--verify'], ['--verify', '--now', '2026-02-30T00:00:00Z'],
    ['--verify', '--now', '2026-12-04T01:00:00Z', '--verify'],
  ]) failure(run([file, ...extra]), 'CLI_USAGE');
}));
test('CLI：帮助入口说明信任边界并列出类型', () => {
  const result = run(['--help']);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /结构/);
  assert.match(result.stdout, /trusted-root-sha256/);
  assert.match(result.stdout, /install-receipt/);
});

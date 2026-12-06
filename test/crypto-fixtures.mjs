/**
 * 测试专用：一次性密钥只驻留内存，使用 Node 自带密码库产生真实签名。
 * 不属于浏览器生产模块，也不作为默认兼容后端发布。
 */
import { createHash, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import { canonicalize } from '../src/protocol/json.mjs';

export const NOW = Date.parse('2026-12-04T12:00:00Z');
export const REGISTRY = 'weftale.official';
export const ZERO_DIGEST = 'sha256:' + '0'.repeat(64);
const DER_PREFIXES = new Map();

export function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

export function hash(data) {
  return 'sha256:' + createHash('sha256').update(data).digest('hex');
}

export function jsonBytes(value) {
  return Buffer.from(canonicalize(value), 'utf8');
}

export function jsonRef(value) {
  const data = jsonBytes(value);
  return { sha256: hash(data), bytes: data.length };
}

export function createKey(algorithm = 'ml-dsa-65') {
  const pair = generateKeyPairSync(algorithm);
  const spki = pair.publicKey.export({ type: 'spki', format: 'der' });
  const length = algorithm === 'ml-dsa-65' ? 1952 : 48;
  const raw = spki.subarray(spki.length - length);
  DER_PREFIXES.set(algorithm, spki.subarray(0, spki.length - length));
  return {
    privateKey: pair.privateKey,
    publicKey: pair.publicKey,
    descriptor: { keyId: hash(raw), alg: algorithm, publicKey: raw.toString('base64url') },
  };
}

export function signBody(body, role, key) {
  const message = Buffer.concat([
    Buffer.from('weftale.registry/v1/' + role + '\0', 'utf8'),
    jsonBytes(body),
  ]);
  return {
    role,
    keyId: key.descriptor.keyId,
    alg: key.descriptor.alg,
    value: sign(null, message, key.privateKey).toString('base64url'),
  };
}

export function envelope(body, role, key) {
  return { signed: clone(body), signatures: [signBody(body, role, key)] };
}

/** 真实 Node 密码库验签，仅由测试显式注入到 NotSupportedError 回退路径。 */
export async function nodeFallback({ algorithm, publicKey, signature, message }) {
  const prefix = DER_PREFIXES.get(algorithm);
  if (!prefix) throw new Error('测试没有为此算法登记公钥编码');
  const key = createPublicKey({
    key: Buffer.concat([prefix, Buffer.from(publicKey)]),
    type: 'spki',
    format: 'der',
  });
  return verify(null, message, key, signature);
}

export function createFixtures() {
  const roots = Array.from({ length: 3 }, () => createKey('slh-dsa-sha2-192s'));
  const keys = {
    publisher: createKey(),
    release: createKey(),
    catalog: createKey(),
    revocation: createKey(),
  };
  const rootBody = {
    schema: 1, registry: REGISTRY, type: 'root',
    version: 1, issuedAt: '2026-12-04T00:00:00Z', expiresAt: '2027-01-04T00:00:00Z',
    keys: [...roots.map(key => key.descriptor), keys.release.descriptor, keys.catalog.descriptor, keys.revocation.descriptor],
    roles: {
      root: { threshold: 2, keyIds: roots.map(key => key.descriptor.keyId) },
      release: { threshold: 1, keyIds: [keys.release.descriptor.keyId] },
      catalog: { threshold: 1, keyIds: [keys.catalog.descriptor.keyId] },
      revocation: { threshold: 1, keyIds: [keys.revocation.descriptor.keyId] },
    },
    retiredReleaseKeys: [], minCatalogSequence: 1, minRevocationSequence: 1,
  };
  const root = {
    signed: rootBody,
    signatures: roots.slice(0, 2).map(key => signBody(rootBody, 'root', key)),
  };
  const manifestBody = {
    schema: 1, registry: REGISTRY, type: 'manifest',
    id: 'paper.sample', version: '1.0.0', kind: 'resourcepack',
    name: '测试资源包', summary: '用于协议测试的原创最小元数据。',
    category: 'theme', tags: [], license: 'MIT',
    publisher: { name: '测试发布者', key: keys.publisher.descriptor },
    hostRange: '>=1.0.0 <2.0.0', environments: ['browser'],
    units: [{
      dir: '.', id: 'paper.sample', version: '1.0.0', kind: 'resourcepack', execution: 'data',
      ir: 'adv@1', targets: ['stage@1'], archiveHash: ZERO_DIGEST,
      permissions: {
        caps: [], registers: [],
        writes: { hooks: [], intercepts: [], isolateProvides: [], invokes: [] },
        flagNamespaces: [], persistence: null,
      },
    }],
    dependencies: [],
    artifact: { url: '/v1/blobs/sha256/' + '0'.repeat(64) + '.zip', mediaType: 'application/zip', bytes: 3, sha256: ZERO_DIGEST },
    source: { mode: 'prebuilt', repository: 'https://github.com/example/sample', commit: 'a'.repeat(40), url: 'https://example.com/sample.zip' },
  };
  const manifest = {
    signed: clone(manifestBody),
    signatures: [signBody(manifestBody, 'publisher', keys.publisher), signBody(manifestBody, 'release', keys.release)],
  };
  const headBody = {
    schema: 1, registry: REGISTRY, type: 'catalog-head',
    rootVersion: 1, sequence: 1, issuedAt: '2026-12-04T11:00:00Z', expiresAt: '2026-12-05T11:00:00Z',
    minRevocationSequence: 1, index: { sha256: ZERO_DIGEST, bytes: 3 },
  };
  const revocationBody = {
    schema: 1, registry: REGISTRY, type: 'revocation-list',
    rootVersion: 1, sequence: 1, issuedAt: '2026-12-04T11:00:00Z', expiresAt: '2026-12-04T17:00:00Z',
    entries: [],
  };
  return {
    roots, keys, root, manifest, manifestBody, headBody, revocationBody,
    head: envelope(headBody, 'catalog', keys.catalog),
    revocation: envelope(revocationBody, 'revocation', keys.revocation),
  };
}

/**
 * 阶段 1 CLI 与控制面共用的原生后量子密码原语（Node 26 `node:crypto`）。
 * 严禁引入 RSA 或独立 ECC；仅支持 ML-DSA-65 与 SLH-DSA-SHA2-192s。
 */
import {
  createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify,
} from 'node:crypto';
import {
  chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fail } from '../protocol/errors.mjs';
import { canonicalize, decodeBase64Url, encodeBase64Url } from '../protocol/json.mjs';
import { signatureMessage } from '../protocol/verify.mjs';

export const KEY_PROFILES = Object.freeze({
  'ml-dsa-65': Object.freeze({
    alg: 'ml-dsa-65',
    publicKeyBytes: 1952,
    signatureBytes: 3309,
    spkiPrefixHex: '308207b2300b0609608648016503040312038207a100',
  }),
  'slh-dsa-sha2-192s': Object.freeze({
    alg: 'slh-dsa-sha2-192s',
    publicKeyBytes: 48,
    signatureBytes: 16224,
    spkiPrefixHex: '3040300b0609608648016503040316033100',
  }),
});

export const ALLOWED_ALGORITHMS = Object.freeze(Object.keys(KEY_PROFILES));

export const CALIBRATION_BODY = Object.freeze({
  entries: Object.freeze([]),
  expiresAt: '2026-12-04T06:00:00Z',
  issuedAt: '2026-12-04T00:00:00Z',
  registry: 'weftale.official',
  rootVersion: 1,
  schema: 1,
  sequence: 7,
  type: 'revocation-list',
});
export const CALIBRATION_BYTES = 209;
export const CALIBRATION_SHA256 = 'sha256:13ccbc963b8eb68cc5f2ab9687dcc154ddf71f50fcf3bab69f68a6cd158b63a3';

export function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

export function sha256Digest(bytes) {
  return 'sha256:' + sha256Hex(bytes);
}

export function requireAllowedAlgorithm(algorithm) {
  if (typeof algorithm !== 'string' || !Object.hasOwn(KEY_PROFILES, algorithm)) {
    fail('UNSUPPORTED_ALGORITHM', `仅允许 ${ALLOWED_ALGORITHMS.join(' / ')}；禁止使用 RSA、ECC 或 Ed25519`);
  }
  return KEY_PROFILES[algorithm];
}

export function rawPublicKey(keyObject) {
  const pub = keyObject.type === 'public' ? keyObject : createPublicKey(keyObject);
  const profile = requireAllowedAlgorithm(pub.asymmetricKeyType);
  const spki = pub.export({ format: 'der', type: 'spki' });
  const prefixLen = spki.length - profile.publicKeyBytes;
  if (prefixLen <= 0 || spki.subarray(0, prefixLen).toString('hex') !== profile.spkiPrefixHex) {
    fail('KEY_FORMAT_INVALID', 'SPKI DER 编码与已登记后量子算法前缀不符');
  }
  return new Uint8Array(spki.subarray(prefixLen));
}

export function publicKeyFromRaw(algorithm, rawBytes) {
  const profile = requireAllowedAlgorithm(algorithm);
  const view = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes);
  if (view.byteLength !== profile.publicKeyBytes) {
    fail('KEY_FORMAT_INVALID', `${algorithm} 公钥字节长度必须为 ${profile.publicKeyBytes}`);
  }
  const der = Buffer.concat([Buffer.from(profile.spkiPrefixHex, 'hex'), Buffer.from(view)]);
  return createPublicKey({ key: der, format: 'der', type: 'spki' });
}

export function publicKeyDescriptor(keyObject) {
  const pub = keyObject.type === 'public' ? keyObject : createPublicKey(keyObject);
  const alg = pub.asymmetricKeyType;
  const raw = rawPublicKey(pub);
  return Object.freeze({
    keyId: sha256Digest(raw),
    alg,
    publicKey: encodeBase64Url(raw),
  });
}

export function assertOutsideRepo(filePath, repoRoot) {
  function physical(targetPath) {
    const abs = resolve(targetPath);
    if (existsSync(abs)) return realpathSync(abs);
    const parent = dirname(abs);
    if (parent === abs) return abs;
    return resolve(physical(parent), relative(parent, abs));
  }
  const rel = relative(physical(repoRoot), physical(filePath));
  if (rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep))) {
    fail('PRIVATE_KEY_PATH', '私钥文件禁止保存在仓库目录内部');
  }
}

export function generateKeyFile(options = {}) {
  const algorithm = options.algorithm ?? 'ml-dsa-65';
  requireAllowedAlgorithm(algorithm);
  if (typeof options.outPath !== 'string' || !options.outPath.trim()) {
    fail('CLI_USAGE', '必须指定 --out 私钥输出路径');
  }
  const resolved = resolve(options.outPath);
  if (!options.allowInsideRepo && options.repoRoot) {
    assertOutsideRepo(resolved, options.repoRoot);
  }
  if (existsSync(resolved)) {
    fail('FILE_EXISTS', `目标私钥文件已存在，拒绝覆盖：${resolved}`);
  }
  const { publicKey, privateKey } = generateKeyPairSync(algorithm);
  const descriptor = publicKeyDescriptor(publicKey);

  // 落盘前执行真实签名/验签自检，确认本地密钥与 SPKI 往返一致。
  const testMessage = algorithm === 'ml-dsa-65'
    ? signatureMessage('revocation', CALIBRATION_BODY)
    : Buffer.from('weftale.registry/v1/root-self-check\0' + canonicalize(CALIBRATION_BODY), 'utf8');
  const testSig = sign(null, Buffer.from(testMessage), privateKey);
  const reconstructed = publicKeyFromRaw(algorithm, decodeBase64Url(descriptor.publicKey));
  if (!verify(null, Buffer.from(testMessage), reconstructed, testSig)) {
    fail('CRYPTO_SELF_TEST', '新生成密钥未能通过自检验签');
  }

  const passphrase = typeof options.passphrase === 'string' && options.passphrase.length > 0
    ? options.passphrase
    : undefined;
  const pem = privateKey.export({
    type: 'pkcs8',
    format: 'pem',
    ...(passphrase ? { cipher: 'aes-256-cbc', passphrase } : {}),
  });
  mkdirSync(dirname(resolved), { recursive: true, mode: 0o700 });
  writeFileSync(resolved, pem, { mode: 0o600, flag: 'wx' });
  try { chmodSync(resolved, 0o600); } catch {}
  return { outPath: resolved, descriptor, encrypted: Boolean(passphrase) };
}

export function loadPrivateKey(keyPath, passphrase) {
  let pem;
  try {
    pem = readFileSync(resolve(keyPath), 'utf8');
  } catch {
    fail('FILE_READ', `无法读取私钥文件：${keyPath}`);
  }
  let key;
  try {
    key = createPrivateKey({
      key: pem,
      format: 'pem',
      ...(typeof passphrase === 'string' && passphrase.length > 0 ? { passphrase } : {}),
    });
  } catch {
    fail('KEY_DECRYPT_FAILED', '无法解析私钥（口令缺失、口令错误或格式无效）');
  }
  requireAllowedAlgorithm(key.asymmetricKeyType);
  return key;
}

export function signRegistryBody(body, role, privateKey) {
  const expectedAlg = role === 'root' ? 'slh-dsa-sha2-192s' : 'ml-dsa-65';
  const actualAlg = privateKey.asymmetricKeyType;
  requireAllowedAlgorithm(actualAlg);
  if (actualAlg !== expectedAlg) {
    fail('ROLE_ALGORITHM_MISMATCH', `角色 ${role} 需要 ${expectedAlg} 密钥，当前为 ${actualAlg}`);
  }
  const message = signatureMessage(role, body);
  const descriptor = publicKeyDescriptor(privateKey);
  const rawSig = sign(null, Buffer.from(message), privateKey);
  if (rawSig.length !== KEY_PROFILES[expectedAlg].signatureBytes) {
    fail('SIGNATURE_INVALID', '生成签名长度与协议参数不符');
  }
  return {
    role,
    keyId: descriptor.keyId,
    alg: descriptor.alg,
    value: encodeBase64Url(new Uint8Array(rawSig)),
  };
}

/** 供 verifyRoot / verifyManifest 等协议原语使用的 Node 原生 PQ 兼容验签器。 */
export async function nodeVerifyFallback({ algorithm, publicKey, signature, message }) {
  try {
    const profile = KEY_PROFILES[algorithm];
    if (!profile) return false;
    const pubBytes = publicKey instanceof Uint8Array ? publicKey : new Uint8Array(publicKey);
    const sigBytes = signature instanceof Uint8Array ? signature : new Uint8Array(signature);
    const msgBytes = message instanceof Uint8Array ? message : new Uint8Array(message);
    if (pubBytes.byteLength !== profile.publicKeyBytes || sigBytes.byteLength !== profile.signatureBytes) {
      return false;
    }
    const pubKey = publicKeyFromRaw(algorithm, pubBytes);
    return verify(null, Buffer.from(msgBytes), pubKey, Buffer.from(sigBytes)) === true;
  } catch {
    return false;
  }
}

/** 生成与 weftale 原生 inspect.ts 一致的包内 signature.json（仅接受后量子算法）。 */
export function signPackManifest(packJsonObject, privateKey) {
  const alg = privateKey.asymmetricKeyType;
  requireAllowedAlgorithm(alg);
  const rawPub = rawPublicKey(privateKey);
  const payload = Buffer.from(canonicalize(packJsonObject), 'utf8');
  const sig = sign(null, payload, privateKey);
  return {
    alg,
    publicKey: Buffer.from(rawPub).toString('base64'),
    signature: Buffer.from(sig).toString('base64'),
  };
}

/** 核验包内 signature.json（显式拒绝 Ed25519、RSA 与独立 ECC）。 */
export function verifyPackSignature(signatureObj, packJsonObject) {
  if (!signatureObj || typeof signatureObj !== 'object' || Array.isArray(signatureObj)) {
    return { ok: false, reason: 'signature.json 必须是 JSON 对象' };
  }
  const keys = Object.keys(signatureObj);
  if (keys.length !== 3 || !keys.every(k => ['alg', 'publicKey', 'signature'].includes(k))) {
    return { ok: false, reason: 'signature.json 字段集合不符合协议' };
  }
  const { alg, publicKey: pubB64, signature: sigB64 } = signatureObj;
  if (typeof alg !== 'string' || typeof pubB64 !== 'string' || typeof sigB64 !== 'string') {
    return { ok: false, reason: 'signature.json 字段类型无效' };
  }
  if (!Object.hasOwn(KEY_PROFILES, alg)) {
    return { ok: false, reason: `商店新上架拒绝算法 ${alg}，仅接受 ${ALLOWED_ALGORITHMS.join(' / ')}` };
  }
  const profile = KEY_PROFILES[alg];
  const decodeStrictB64 = (text, expectedBytes) => {
    const clean = text.replace(/=+$/, '');
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(text) || text.length % 4 !== 0) return null;
    const bytes = Buffer.from(text, 'base64');
    if (bytes.length !== expectedBytes || bytes.toString('base64') !== text) return null;
    void clean;
    return bytes;
  };
  const pubBytes = decodeStrictB64(pubB64, profile.publicKeyBytes);
  const sigBytes = decodeStrictB64(sigB64, profile.signatureBytes);
  if (!pubBytes || !sigBytes) {
    return { ok: false, reason: 'signature.json 公钥或签名编码长度无效' };
  }
  try {
    const pubKey = publicKeyFromRaw(alg, pubBytes);
    const msg = Buffer.from(canonicalize(packJsonObject), 'utf8');
    if (verify(null, msg, pubKey, sigBytes) !== true) {
      return { ok: false, reason: '包内签名验证未通过' };
    }
    return {
      ok: true,
      alg,
      fingerprint: sha256Digest(pubBytes),
      publicKeyBytes: new Uint8Array(pubBytes),
    };
  } catch {
    return { ok: false, reason: '包内签名验证异常' };
  }
}

export function runSelfTest() {
  const vectorBytes = signatureMessage('revocation', CALIBRATION_BODY);
  const vectorSha = sha256Digest(vectorBytes);
  if (vectorBytes.byteLength !== CALIBRATION_BYTES || vectorSha !== CALIBRATION_SHA256) {
    fail('SELF_TEST_FAILED', `校准向量不匹配: bytes=${vectorBytes.byteLength} sha256=${vectorSha}`);
  }
  const results = {};
  for (const alg of ALLOWED_ALGORITHMS) {
    const { publicKey, privateKey } = generateKeyPairSync(alg);
    const descriptor = publicKeyDescriptor(publicKey);
    const msg = Buffer.from(vectorBytes);
    const sig = sign(null, msg, privateKey);
    const tampered = Buffer.from(msg);
    tampered[tampered.length - 1] ^= 0xff;
    const pubReconstructed = publicKeyFromRaw(alg, decodeBase64Url(descriptor.publicKey));
    const okValid = verify(null, msg, pubReconstructed, sig) === true;
    const okTamper = verify(null, tampered, pubReconstructed, sig) === true;
    if (!okValid || okTamper) {
      fail('SELF_TEST_FAILED', `${alg} 原语签验自检失败`);
    }
    results[alg] = { keyId: descriptor.keyId, valid: true, tamperedRejected: true };
  }
  return {
    ok: true,
    calibrationBytes: vectorBytes.byteLength,
    calibrationSha256: vectorSha,
    algorithms: results,
  };
}

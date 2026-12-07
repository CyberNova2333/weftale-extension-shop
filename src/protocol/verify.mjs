/**
 * Registry v1 的纯验证原语。输入先复制并冻结；返回值只是待提交的验证结果。
 * trustedRoot、previous 和 fallback 必须由可信调用方提供，本模块不获取网络资源或修改存储。
 */
import { fail } from './errors.mjs';
import { strictByteView } from './bytes.mjs';
import { canonicalize, parseStrictJSON, decodeBase64Url } from './json.mjs';
import { validateDocument } from './validate.mjs';

const encoder = new TextEncoder();
const MIB = 1024 * 1024;
const CLOCK_SKEW_MS = 5 * 60 * 1000;
const PROFILES = Object.freeze({
  'ml-dsa-65': Object.freeze({ name: 'ML-DSA-65', keyBytes: 1952, signatureBytes: 3309 }),
  'slh-dsa-sha2-192s': Object.freeze({ name: 'SLH-DSA-SHA2-192s', keyBytes: 48, signatureBytes: 16224 }),
});
const ROLE_TYPES = Object.freeze({
  root: ['root'],
  publisher: ['manifest', 'yank'],
  release: ['manifest'],
  catalog: ['catalog-head'],
  revocation: ['revocation-list'],
});

const byteView = strictByteView;

function byteCopy(input, maxBytes = Infinity) {
  const view = byteView(input);
  if (view.byteLength > maxBytes) fail('INVALID_INPUT', '输入超过字节预算');
  return new Uint8Array(view);
}

function freezeJSON(value) {
  if (value && typeof value === 'object') {
    for (const item of Object.values(value)) freezeJSON(item);
    Object.freeze(value);
  }
  return value;
}

function documentBudget(kind) {
  if (kind === 'root') return 256 * 1024;
  if (kind === 'catalog-head' || kind === 'catalog-index') return 32 * 1024;
  if (kind === 'catalog-page') return 128 * 1024;
  return 8 * MIB;
}

function plainSnapshot(input, maxBytes = 8 * MIB) {
  let document;
  if (typeof input === 'string') {
    document = parseStrictJSON(input, { canonical: true, maxBytes, maxDepth: 64, maxNodes: 200000 });
  } else if (input instanceof ArrayBuffer || ArrayBuffer.isView(input)) {
    document = parseStrictJSON(byteCopy(input, maxBytes), { canonical: true, maxBytes, maxDepth: 64, maxNodes: 200000 });
  } else {
    const text = canonicalize(input, { maxBytes, maxDepth: 64, maxNodes: 200000 });
    document = parseStrictJSON(text, { canonical: true, maxBytes, maxDepth: 64, maxNodes: 200000 });
  }
  return freezeJSON(document);
}

function prepare(input, kind) {
  const document = plainSnapshot(input, documentBudget(kind));
  validateDocument(document, { kind });
  const text = canonicalize(document, { maxBytes: documentBudget(kind) });
  return { document, text, data: encoder.encode(text) };
}

function environment(options = {}) {
  const subtle = options.subtle ?? globalThis.crypto?.subtle;
  const fallback = options.fallback;
  if (fallback !== undefined && typeof fallback !== 'function') fail('INVALID_INPUT', '兼容验签器必须是可信调用方提供的函数');
  return { subtle, fallback };
}

function clock(options) {
  const now = options.now ?? Date.now();
  if (!Number.isSafeInteger(now) || now < 0) fail('INVALID_INPUT', '当前时间必须是有效的毫秒整数');
  return now;
}

function assertTime(body, now, maxLifetime = Infinity, allowExpired = false) {
  const issued = Date.parse(body.issuedAt);
  const expires = Date.parse(body.expiresAt);
  if (!Number.isFinite(issued) || !Number.isFinite(expires) || expires <= issued || expires - issued > maxLifetime) {
    fail('METADATA_INVALID', '元数据有效期不符合协议');
  }
  if (issued > now + CLOCK_SKEW_MS) fail('METADATA_INVALID', '元数据签发时间超前');
  if (!allowExpired && expires <= now) fail('METADATA_EXPIRED', '元数据已经到期');
}

function roleAlgorithm(role) {
  if (!Object.hasOwn(ROLE_TYPES, role)) fail('SIGNATURE_INVALID', '未知签名角色');
  return role === 'root' ? 'slh-dsa-sha2-192s' : 'ml-dsa-65';
}

function assertRoleBody(role, body) {
  roleAlgorithm(role);
  if (!body || body.schema !== 1 || body.registry !== 'weftale.official' || !ROLE_TYPES[role].includes(body.type)) {
    fail('SIGNATURE_INVALID', '签名角色与正文类型不一致');
  }
}

function exactRecord(value, keys, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).length !== keys.length || keys.some(key => !Object.hasOwn(value, key))) {
    fail('SIGNATURE_INVALID', label + '的字段不符合协议');
  }
}

function signatureParts(signature, key, role) {
  exactRecord(signature, ['role', 'keyId', 'alg', 'value'], '签名');
  exactRecord(key, ['keyId', 'alg', 'publicKey'], '公钥');
  const algorithm = roleAlgorithm(role);
  if (signature.role !== role || signature.alg !== algorithm || key.alg !== algorithm ||
      signature.keyId !== key.keyId || !/^sha256:[0-9a-f]{64}$/.test(key.keyId)) {
    fail('SIGNATURE_INVALID', '签名算法、角色或公钥指纹不一致');
  }
  const profile = PROFILES[algorithm];
  return {
    algorithm,
    profile,
    publicKey: decodeBase64Url(key.publicKey, profile.keyBytes),
    signature: decodeBase64Url(signature.value, profile.signatureBytes),
  };
}

async function digestCopy(data, env) {
  if (!env.subtle || typeof env.subtle.digest !== 'function') fail('CRYPTO_UNAVAILABLE', '当前环境没有可信 SHA-256 实现');
  let result;
  try {
    result = new Uint8Array(await env.subtle.digest('SHA-256', data));
  } catch {
    fail('CRYPTO_UNAVAILABLE', 'SHA-256 计算失败');
  }
  if (result.byteLength !== 32) fail('CRYPTO_UNAVAILABLE', 'SHA-256 返回了错误长度');
  return 'sha256:' + Array.from(result, item => item.toString(16).padStart(2, '0')).join('');
}

async function fingerprint(key, env) {
  exactRecord(key, ['keyId', 'alg', 'publicKey'], '公钥');
  if (!Object.hasOwn(PROFILES, key.alg) || !/^sha256:[0-9a-f]{64}$/.test(key.keyId)) {
    fail('SIGNATURE_INVALID', '公钥算法或指纹不符合协议');
  }
  const bytes = decodeBase64Url(key.publicKey, PROFILES[key.alg].keyBytes);
  if (await digestCopy(bytes, env) !== key.keyId) fail('SIGNATURE_INVALID', '公钥字节与指纹不一致');
}

function messageFor(role, signed) {
  assertRoleBody(role, signed);
  const prefix = encoder.encode('weftale.registry/v1/' + role + '\0');
  const body = encoder.encode(canonicalize(signed));
  const result = new Uint8Array(prefix.length + body.length);
  result.set(prefix);
  result.set(body, prefix.length);
  return result;
}

async function verifyOne(signed, signature, key, role, env) {
  const parts = signatureParts(signature, key, role);
  assertRoleBody(role, signed);
  if (await digestCopy(parts.publicKey, env) !== key.keyId) fail('SIGNATURE_INVALID', '公钥字节与指纹不一致');
  const message = messageFor(role, signed);
  if (!env.subtle || typeof env.subtle.importKey !== 'function' || typeof env.subtle.verify !== 'function') {
    fail('CRYPTO_UNAVAILABLE', '当前环境没有原生验签接口');
  }
  let nativeKey;
  let unsupported = false;
  try {
    nativeKey = await env.subtle.importKey('raw-public', parts.publicKey, { name: parts.profile.name }, false, ['verify']);
  } catch (error) {
    if (error?.name === 'NotSupportedError') {
      unsupported = true;
    } else if (error?.name === 'TypeError') {
      // WebKit / Safari 在 WebIDL KeyFormat 枚举校验阶段即因不认识 raw-public 抛出 TypeError；
      // 仅当以标准 raw 格式二次探测明确返回 NotSupportedError 时，才确认为引擎不支持该后量子算法。
      let probeUnsupported = false;
      try {
        await env.subtle.importKey('raw', parts.publicKey, { name: parts.profile.name }, false, ['verify']);
      } catch (probeError) {
        if (probeError?.name === 'NotSupportedError') probeUnsupported = true;
      }
      if (probeUnsupported) unsupported = true;
      else fail('SIGNATURE_INVALID', '原生验签失败');
    } else {
      fail('SIGNATURE_INVALID', '原生验签失败');
    }
  }

  let valid;
  if (!unsupported) {
    try {
      valid = await env.subtle.verify({ name: parts.profile.name }, nativeKey, parts.signature, message);
    } catch (error) {
      if (error?.name === 'NotSupportedError') {
        unsupported = true;
      } else {
        fail('SIGNATURE_INVALID', '原生验签失败');
      }
    }
  }

  if (unsupported) {
    if (!env.fallback) fail('CRYPTO_UNAVAILABLE', '当前环境不支持指定算法，且未配置可信兼容验签器');
    try {
      valid = await env.fallback({
        algorithm: parts.algorithm,
        publicKey: new Uint8Array(parts.publicKey),
        signature: new Uint8Array(parts.signature),
        message: new Uint8Array(message),
      });
    } catch {
      fail('SIGNATURE_INVALID', '兼容验签失败');
    }
  }
  if (valid !== true) fail('SIGNATURE_INVALID', '签名无效');
}

async function rootKeys(root, env) {
  for (const key of root.signed.keys) await fingerprint(key, env);
  for (const retired of root.signed.retiredReleaseKeys) await fingerprint(retired.key, env);
}

function roleKey(root, role, keyId) {
  if (!root.signed.roles[role].keyIds.includes(keyId)) fail('SIGNATURE_INVALID', '该公钥未获指定角色授权');
  const key = root.signed.keys.find(item => item.keyId === keyId);
  if (!key) fail('SIGNATURE_INVALID', '根缺少指定角色的公钥');
  return key;
}

async function threshold(document, authority, env) {
  const policy = authority.signed.roles.root;
  const seen = new Set();
  for (const signature of document.signatures) {
    if (!policy.keyIds.includes(signature.keyId)) continue;
    if (seen.has(signature.keyId)) fail('SIGNATURE_INVALID', '同一公钥不能重复计入阈值');
    await verifyOne(document.signed, signature, roleKey(authority, 'root', signature.keyId), 'root', env);
    seen.add(signature.keyId);
  }
  if (seen.size < policy.threshold) fail('SIGNATURE_INVALID', '未满足根签名阈值');
}

function trustedInput(options) {
  if (options.trustedRoot === undefined) fail('TRUST_REQUIRED', '必须显式提供可信根锚或已接受的根状态');
  return prepare(options.trustedRoot, 'root');
}

async function proof(prepared, env, extra = {}) {
  return Object.freeze({
    document: prepared.document,
    sha256: await digestCopy(prepared.data, env),
    bytes: prepared.data.length,
    ...extra,
  });
}

/** 生成有角色域分离的完整签名消息；不预哈希、不采用其它算法模式。 */
export function signatureMessage(role, signed) {
  return messageFor(role, plainSnapshot(signed));
}

/** 对调用瞬间复制的字节做 SHA-256，返回带标签摘要。 */
export async function sha256(input, options = {}) {
  const data = byteCopy(input);
  const env = environment(options);
  return digestCopy(data, env);
}

/** 只证明所复制字节的长度和摘要；不下载、不解析，也不使调用方原始缓冲区变为不可变。 */
export async function verifyReference(input, reference, options = {}) {
  const ref = plainSnapshot(reference, 8192);
  const env = environment(options);
  const allowed = ['sha256', 'bytes', 'url', 'mediaType'];
  if (!ref || typeof ref !== 'object' || Array.isArray(ref) ||
      Object.keys(ref).some(key => !allowed.includes(key)) ||
      !/^sha256:[0-9a-f]{64}$/.test(ref.sha256) || !Number.isSafeInteger(ref.bytes) || ref.bytes < 1) {
    fail('HASH_MISMATCH', '内容引用不符合协议');
  }
  if (Object.hasOwn(ref, 'url') || Object.hasOwn(ref, 'mediaType')) {
    if (ref.mediaType !== 'application/zip' || ref.url !== '/v1/blobs/sha256/' + ref.sha256.slice(7) + '.zip') {
      fail('HASH_MISMATCH', 'ZIP 位置与内容摘要不一致');
    }
  }
  const limit = options.maxBytes ?? (ref.mediaType === 'application/zip' ? 256 * MIB : 8 * MIB);
  const view = byteView(input);
  if (!Number.isSafeInteger(limit) || limit < 1 || view.byteLength > limit || view.byteLength !== ref.bytes) {
    fail('HASH_MISMATCH', '实际字节数与引用或预算不一致');
  }
  const data = new Uint8Array(view);
  const digest = await digestCopy(data, env);
  if (digest !== ref.sha256) fail('HASH_MISMATCH', '实际字节与内容摘要不一致');
  return Object.freeze({ sha256: digest, bytes: data.length });
}

/** 此原语验证指定密钥的签名，不证明密钥的命名空间所有权或根信任。 */
export async function verifySignature(signed, signature, key, options = {}) {
  const body = plainSnapshot(signed);
  const sig = plainSnapshot(signature, 64 * 1024);
  const pub = plainSnapshot(key, 8192);
  const env = environment(options);
  await verifyOne(body, sig, pub, sig.role, env);
  return true;
}

/** 开发者签名通过仍须由 Registry 单独核对命名空间及提单权限。 */
export async function verifyProposal(input, options = {}) {
  const prepared = prepare(input, 'proposal');
  const env = environment(options);
  await verifyOne(prepared.document.signed, prepared.document.signatures[0], prepared.document.signed.publisher.key, 'publisher', env);
  return proof(prepared, env);
}

/**
 * trustedRoot 是调用方已接受的信任锚；同版本输入须与锚的完整规范字节一致。
 * 轮换只允许下一版本，并分别满足旧根和新根阈值。恢复字段不在此函数中落盘或执行。
 */
export async function verifyRoot(input, options = {}) {
  const prepared = prepare(input, 'root');
  const anchor = trustedInput(options);
  const env = environment(options);
  const now = clock(options);
  const intermediate = options.allowExpiredIntermediate === true;
  const root = prepared.document;
  const trusted = anchor.document;
  if (root.signed.version === trusted.signed.version) {
    if (prepared.text !== anchor.text) fail('METADATA_ROLLBACK', '同版本根与可信锚不一致');
  } else if (root.signed.version !== trusted.signed.version + 1) {
    fail('METADATA_ROLLBACK', '根更新必须逐代连续验证');
  }
  const rotation = root.signed.version !== trusted.signed.version;
  const recoveryRequired = rotation && Object.hasOwn(root.signed, 'recoveryRevocations');
  if (rotation && !recoveryRequired && (root.signed.minCatalogSequence < trusted.signed.minCatalogSequence ||
      root.signed.minRevocationSequence < trusted.signed.minRevocationSequence)) {
    fail('METADATA_ROLLBACK', '常规换根不能降低既有序号下限');
  }
  assertTime(root.signed, now, Infinity, intermediate);
  await rootKeys(trusted, env);
  await rootKeys(root, env);
  const allowed = new Set([...trusted.signed.roles.root.keyIds, ...root.signed.roles.root.keyIds]);
  for (const signature of root.signatures) {
    if (rotation && !allowed.has(signature.keyId)) fail('SIGNATURE_INVALID', '根签名不属于旧根或新根的根角色');
  }
  await threshold(root, trusted, env);
  await threshold(root, root, env);
  return proof(prepared, env, { transition: rotation ? 'rotation' : 'anchor', recoveryRequired });
}

/** 只验证发行双签；目录状态、吊销、ZIP 内容和宿主准入仍由对应层验证。 */
export async function verifyManifest(input, options = {}) {
  const prepared = prepare(input, 'manifest');
  const trusted = trustedInput(options);
  const approvalsInput = options.retiredApprovals ?? [];
  if (!Array.isArray(approvalsInput) || approvalsInput.length > trusted.document.signed.retiredReleaseKeys.length) {
    fail('INVALID_INPUT', '历史审批对象数量不符合根配置');
  }
  const approvals = approvalsInput.map(value => prepare(value, 'retired-approvals'));
  const env = environment(options);
  const now = clock(options);
  const root = trusted.document;
  const manifest = prepared.document;
  const publisherId = manifest.signed.publisher.key.keyId;
  if (root.signed.keys.some(key => key.keyId === publisherId) ||
      root.signed.retiredReleaseKeys.some(item => item.key.keyId === publisherId)) {
    fail('SIGNATURE_INVALID', '开发者密钥不能复用商店信任角色密钥');
  }
  assertTime(root.signed, now);
  await rootKeys(root, env);
  await verifyOne(manifest.signed, manifest.signatures[0], manifest.signed.publisher.key, 'publisher', env);
  const release = manifest.signatures[1];
  let key;
  if (root.signed.roles.release.keyIds.includes(release.keyId)) {
    key = roleKey(root, 'release', release.keyId);
  } else {
    const retired = root.signed.retiredReleaseKeys.find(item => item.key.keyId === release.keyId);
    if (!retired) fail('SIGNATURE_INVALID', '发行密钥未获当前根或历史审批授权');
    const approval = approvals.find(item => item.document.keyId === release.keyId);
    if (!approval || approval.data.length !== retired.accepted.bytes ||
        await digestCopy(approval.data, env) !== retired.accepted.sha256) {
      fail('SIGNATURE_INVALID', '历史审批对象与可信根引用不一致');
    }
    if (!approval.document.manifestDigests.includes(await digestCopy(prepared.data, env))) {
      fail('SIGNATURE_INVALID', '该完整清单未被历史审批固定');
    }
    key = retired.key;
  }
  await verifyOne(manifest.signed, release, key, 'release', env);
  return proof(prepared, env);
}

function previousInput(options, kind) {
  return options.previous === undefined ? undefined : prepare(options.previous, kind);
}

async function online(input, options, kind, role, lifetime) {
  // 所有可变输入在第一处 await 之前复制。previous 必须来自可信已接受状态。
  const prepared = prepare(input, kind);
  const trusted = trustedInput(options);
  const previous = previousInput(options, kind);
  const env = environment(options);
  const now = clock(options);
  const minimum = options.minSequence ?? 0;
  if (!Number.isSafeInteger(minimum) || minimum < 0) fail('INVALID_INPUT', '序号下限必须是非负安全整数');
  const root = trusted.document;
  const document = prepared.document;
  const body = document.signed;
  assertTime(root.signed, now);
  assertTime(body, now, lifetime);
  if (body.rootVersion !== root.signed.version) fail('METADATA_ROLLBACK', '在线元数据不属于当前可信根');
  const floor = role === 'catalog' ? root.signed.minCatalogSequence : root.signed.minRevocationSequence;
  if (body.sequence < Math.max(floor, minimum)) fail('METADATA_ROLLBACK', '在线元数据低于规定水位');
  if (previous) {
    const old = previous.document.signed;
    if (old.rootVersion > body.rootVersion || body.sequence < old.sequence ||
        (body.sequence === old.sequence && prepared.text !== previous.text)) {
      fail('METADATA_ROLLBACK', '在线元数据回退或出现同序异文');
    }
    if (role === 'revocation') {
      const rules = new Map(body.entries.map(rule => [rule.ruleId, canonicalize(rule)]));
      for (const rule of old.entries) {
        if (rules.get(rule.ruleId) !== canonicalize(rule)) fail('METADATA_ROLLBACK', '日常吊销列表不能删除或改写已接受规则');
      }
    }
  }
  await rootKeys(root, env);
  await verifyOne(body, document.signatures[0], roleKey(root, role, document.signatures[0].keyId), role, env);
  const digest = await digestCopy(prepared.data, env);
  return Object.freeze({
    document,
    sha256: digest,
    bytes: prepared.data.length,
    watermark: Object.freeze({ rootVersion: body.rootVersion, sequence: body.sequence, sha256: digest }),
  });
}

/** 目录验收结果不代表依赖、吊销或安装状态已经满足；调用方须原子比较并提交候选水位。 */
export async function acceptCatalogHead(input, options = {}) {
  return online(input, options, 'catalog-head', 'catalog', 24 * 60 * 60 * 1000);
}

/** minSequence 可取已验证目录头指定的吊销下限；事故恢复不能用参数绕过规则单调性。 */
export async function acceptRevocationList(input, options = {}) {
  return online(input, options, 'revocation-list', 'revocation', 6 * 60 * 60 * 1000);
}

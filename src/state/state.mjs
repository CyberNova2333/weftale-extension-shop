/**
 * Registry 独立持久状态的结构与不可变快照。
 * 存储必须位于受信 Origin；摘要校验不是对攻击者可写数据库的真实性认证。
 * 单文稿沿用 P1 的预算，组合状态单独限制 16 MiB；不把 CAS 当执行锁。
 */
import { fail } from '../protocol/errors.mjs';
import { canonicalize, parseStrictJSON } from '../protocol/json.mjs';
import { strictByteView } from '../protocol/bytes.mjs';
import { validateDocument } from '../protocol/validate.mjs';
import { verifyReference } from '../protocol/verify.mjs';

export const REGISTRY_STATE_LIMITS = Object.freeze({
  maxBytes: 16 * 1024 * 1024,
  maxAttempts: 8,
  maxRoots: 32,
  clockSkewMs: 5 * 60 * 1000,
});
export const REGISTRY_ID = 'weftale.official';
const encoder = new TextEncoder();
const DIGEST = /^sha256:[0-9a-f]{64}$/;

export function freezeJSON(value) {
  if (value && typeof value === 'object') {
    for (const item of Object.values(value)) freezeJSON(item);
    Object.freeze(value);
  }
  return value;
}

/** 校验自有数据属性，拒绝访问器、符号、未知键和不普通的对象。 */
export function exactRecord(value, keys, path) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) {
    fail('STATE_INVALID', '状态字段必须是普通数据对象', path);
  }
  const own = Reflect.ownKeys(value);
  if (own.length !== keys.length || own.some(key => typeof key !== 'string' || !keys.includes(key))) {
    fail('STATE_INVALID', '状态字段不符合约定', path);
  }
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !Object.hasOwn(descriptor, 'value') || !descriptor.enumerable) {
      fail('STATE_INVALID', '状态字段不能使用访问器或隐藏属性', path + '.' + key);
    }
  }
  return value;
}

export function safeInteger(value, minimum, path) {
  if (!Number.isSafeInteger(value) || value < minimum) fail('STATE_INVALID', '需要有界安全整数', path);
  return value;
}

export function readClock(now) {
  const value = now();
  if (!Number.isSafeInteger(value) || value < 0) fail('INVALID_INPUT', '当前时间必须是有效毫秒整数');
  return value;
}

export function assertClock(state, now) {
  if (now < state.clockHighWater - REGISTRY_STATE_LIMITS.clockSkewMs) {
    fail('CLOCK_ROLLBACK', '本机时间明显早于已记录时间，暂停新的安全状态接受');
  }
}

export function assertTime(body, now, maxLifetime = Infinity, allowExpired = false) {
  const issued = Date.parse(body.issuedAt);
  const expires = Date.parse(body.expiresAt);
  if (!Number.isFinite(issued) || !Number.isFinite(expires) || expires <= issued || expires - issued > maxLifetime) {
    fail('METADATA_INVALID', '元数据有效期不符合协议');
  }
  if (issued > now + REGISTRY_STATE_LIMITS.clockSkewMs) fail('METADATA_INVALID', '元数据签发时间超前');
  if (!allowExpired && expires <= now) fail('METADATA_EXPIRED', '元数据已经到期');
}

export function documentBudget(kind) {
  return kind === 'root' ? 256 * 1024 : kind === 'catalog-head' ? 32 * 1024 : 8 * 1024 * 1024;
}

/** 在任何 await 前复制；字节输入须已是 JCS，不能经解析吞掉原文差异。 */
export function prepareDocument(input, kind) {
  const maxBytes = documentBudget(kind);
  let document;
  if (typeof input === 'string') {
    document = parseStrictJSON(input, { canonical: true, maxBytes });
  } else if (input instanceof ArrayBuffer || ArrayBuffer.isView(input)) {
    const view = strictByteView(input);
    if (view.byteLength > maxBytes) fail('JSON_LIMIT', '文稿超过字节预算');
    document = parseStrictJSON(new Uint8Array(view), { canonical: true, maxBytes });
  } else {
    const text = canonicalize(input, { maxBytes });
    document = parseStrictJSON(text, { canonical: true, maxBytes });
  }
  validateDocument(document, { kind });
  const text = canonicalize(document, { maxBytes });
  return Object.freeze({ document: freezeJSON(document), text, bytes: encoder.encode(text).length });
}

export function documentRecord(proof, metadata = false) {
  const record = { document: proof.document, sha256: proof.sha256, bytes: proof.bytes };
  if (metadata) record.watermark = { ...proof.watermark };
  if (proof.document.signed.type === 'revocation-list') record.recoveryOnly = proof.recoveryOnly === true;
  return freezeJSON(record);
}

function storedRecord(input, kind, path) {
  const metadata = kind !== 'root';
  const revocation = kind === 'revocation-list';
  const fields = metadata ? ['document', 'sha256', 'bytes', 'watermark'] : ['document', 'sha256', 'bytes'];
  if (revocation) fields.push('recoveryOnly');
  exactRecord(input, fields, path);
  if (typeof input.sha256 !== 'string' || !DIGEST.test(input.sha256)) fail('STATE_INVALID', '状态摘要格式错误', path);
  const prepared = prepareDocument(input.document, kind);
  if (input.bytes !== prepared.bytes) fail('STATE_INVALID', '状态长度与文稿不符', path);
  const output = { document: prepared.document, sha256: input.sha256, bytes: prepared.bytes };
  if (revocation) {
    if (typeof input.recoveryOnly !== 'boolean') fail('STATE_INVALID', '吊销记录必须明确是否仅为恢复基线', path);
    output.recoveryOnly = input.recoveryOnly;
  }
  let watermarkText;
  if (metadata) {
    exactRecord(input.watermark, ['rootVersion', 'sequence', 'sha256'], path + '.watermark');
    const body = prepared.document.signed;
    if (input.watermark.rootVersion !== body.rootVersion || input.watermark.sequence !== body.sequence ||
        input.watermark.sha256 !== input.sha256) fail('STATE_INVALID', '外置水位与完整文稿不符', path);
    output.watermark = { rootVersion: body.rootVersion, sequence: body.sequence, sha256: input.sha256 };
    watermarkText = canonicalize(output.watermark);
  }
  // 固定字段本身按 JCS 顺序组合，文稿只编码一次。
  const text = '{"bytes":' + prepared.bytes + ',"document":' + prepared.text +
    (revocation ? ',"recoveryOnly":' + output.recoveryOnly : '') +
    ',"sha256":' + JSON.stringify(input.sha256) + (metadata ? ',"watermark":' + watermarkText : '') + '}';
  return { record: freezeJSON(output), text };
}

/** 内部存储原语：返回完整稳定比较文本与深冻结副本，不授予根信任。 */
export function normalizeRegistryState(input) {
  exactRecord(input, ['format', 'registry', 'revision', 'clockHighWater', 'root', 'catalog', 'revocations', 'lastRecovery'], '$');
  if (input.format !== 1 || input.registry !== REGISTRY_ID) fail('STATE_INVALID', '不是本 Registry 的状态');
  safeInteger(input.revision, 1, '$.revision');
  safeInteger(input.clockHighWater, 0, '$.clockHighWater');
  const root = storedRecord(input.root, 'root', '$.root');
  const catalog = input.catalog === null ? null : storedRecord(input.catalog, 'catalog-head', '$.catalog');
  const revocations = input.revocations === null ? null : storedRecord(input.revocations, 'revocation-list', '$.revocations');
  const version = root.record.document.signed.version;
  for (const [item, floor] of [[catalog, root.record.document.signed.minCatalogSequence],
    [revocations, root.record.document.signed.minRevocationSequence]]) {
    if (item && item.record.watermark.rootVersion > version) fail('STATE_INVALID', '在线文稿来自尚未接受的未来根');
    if (item && item.record.watermark.rootVersion === version && item.record.watermark.sequence < floor) {
      fail('STATE_INVALID', '当前根的已接受文稿不能低于该根下限');
    }
  }
  let lastRecovery = null;
  if (input.lastRecovery !== null) {
    exactRecord(input.lastRecovery, ['rootVersion', 'rootSha256', 'baselineSha256'], '$.lastRecovery');
    safeInteger(input.lastRecovery.rootVersion, 1, '$.lastRecovery.rootVersion');
    if (input.lastRecovery.rootVersion > version ||
        typeof input.lastRecovery.rootSha256 !== 'string' || typeof input.lastRecovery.baselineSha256 !== 'string' ||
        !DIGEST.test(input.lastRecovery.rootSha256) || !DIGEST.test(input.lastRecovery.baselineSha256)) {
      fail('STATE_INVALID', '恢复标记无效');
    }
    if (!revocations || revocations.record.watermark.rootVersion < input.lastRecovery.rootVersion ||
        (catalog && catalog.record.watermark.rootVersion < input.lastRecovery.rootVersion)) {
      fail('STATE_INVALID', '恢复后不能重现旧根下的在线状态');
    }
    if (version === input.lastRecovery.rootVersion &&
        (!root.record.document.signed.recoveryRevocations ||
         input.lastRecovery.rootSha256 !== root.record.sha256 ||
         input.lastRecovery.baselineSha256 !== root.record.document.signed.recoveryRevocations.sha256)) {
      fail('STATE_INVALID', '恢复标记与当前恢复根不一致');
    }
    lastRecovery = { ...input.lastRecovery };
  }
  if (root.record.document.signed.recoveryRevocations &&
      (!lastRecovery || lastRecovery.rootVersion !== version || lastRecovery.rootSha256 !== root.record.sha256 ||
       lastRecovery.baselineSha256 !== root.record.document.signed.recoveryRevocations.sha256)) {
    fail('STATE_INVALID', '当前恢复根缺少完整的原子恢复标记');
  }
  if (root.record.document.signed.recoveryRevocations && revocations &&
      revocations.record.watermark.sequence === root.record.document.signed.minRevocationSequence &&
      revocations.record.sha256 !== lastRecovery.baselineSha256) {
    fail('STATE_INVALID', '恢复初始序号必须保留根固定的完整基线');
  }
  if (revocations?.record.recoveryOnly &&
      (!lastRecovery || lastRecovery.rootVersion !== revocations.record.watermark.rootVersion ||
       lastRecovery.baselineSha256 !== revocations.record.sha256)) {
    fail('STATE_INVALID', '仅恢复吊销记录必须绑定已提交的恢复标记');
  }
  const state = freezeJSON({
    format: 1, registry: REGISTRY_ID, revision: input.revision, clockHighWater: input.clockHighWater,
    root: root.record, catalog: catalog?.record ?? null, revocations: revocations?.record ?? null, lastRecovery,
  });
  const canonical = '{"catalog":' + (catalog?.text ?? 'null') + ',"clockHighWater":' + state.clockHighWater +
    ',"format":1,"lastRecovery":' + canonicalize(lastRecovery) + ',"registry":' + JSON.stringify(REGISTRY_ID) +
    ',"revision":' + state.revision + ',"revocations":' + (revocations?.text ?? 'null') + ',"root":' + root.text + '}';
  if (encoder.encode(canonical).length > REGISTRY_STATE_LIMITS.maxBytes) fail('STATE_LIMIT', '完整 Registry 状态超过 16 MiB');
  return Object.freeze({ state, canonical });
}

/** 重新计算存储文稿摘要；校验失败绝不能当作首次启动。 */
export async function verifyStateIntegrity(state, crypto) {
  for (const record of [state.root, state.catalog, state.revocations]) {
    if (record) await verifyReference(encoder.encode(canonicalize(record.document)), {
      sha256: record.sha256, bytes: record.bytes,
    }, crypto);
  }
  return state;
}

export function nextState(previous, patch, now) {
  if (previous.revision === Number.MAX_SAFE_INTEGER) fail('STATE_REVISION_EXHAUSTED', '状态版本已达安全整数上限');
  return normalizeRegistryState({
    ...previous, ...patch, revision: previous.revision + 1,
    clockHighWater: Math.max(previous.clockHighWater, now),
  }).state;
}

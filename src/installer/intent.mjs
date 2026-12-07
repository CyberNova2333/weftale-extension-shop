import {
  RegistryError, canonicalize, encodeBase64Url, parseStrictJSON, validateDocument,
} from '../protocol/index.mjs';
import { fail } from '../protocol/errors.mjs';

const MAX_INTENT_URL_BYTES = 2048;
const ALLOWED_INTENT_PARAMS = new Set(['v', 'registry', 'id', 'version', 'manifestSha256']);
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;
const encoder = new TextEncoder();

function deepFreeze(value) {
  if (value && typeof value === 'object') {
    for (const v of Object.values(value)) deepFreeze(v);
    Object.freeze(value);
  }
  return value;
}

function parseStrictPairs(rawQuery) {
  const clean = rawQuery.startsWith('#') || rawQuery.startsWith('?') ? rawQuery.slice(1) : rawQuery;
  if (!clean) fail('INVALID_INTENT', '安装意图参数不能为空');
  const map = new Map();
  for (const segment of clean.split('&')) {
    if (!segment) fail('INVALID_INTENT', '安装意图存在空参数段');
    const eq = segment.indexOf('=');
    if (eq <= 0) fail('INVALID_INTENT', '安装意图参数缺少键值分隔符');
    const rawKey = segment.slice(0, eq);
    const rawVal = segment.slice(eq + 1);
    let key;
    let val;
    try {
      key = decodeURIComponent(rawKey.replaceAll('+', ' '));
      val = decodeURIComponent(rawVal.replaceAll('+', ' '));
    } catch {
      fail('INVALID_INTENT', '安装意图参数 URI 编码无效');
    }
    if (!ALLOWED_INTENT_PARAMS.has(key)) {
      fail('INVALID_INTENT', `安装意图包含未授权参数：${key}`);
    }
    if (map.has(key)) {
      fail('INVALID_INTENT', `安装意图不允许重复参数键：${key}`);
    }
    map.set(key, val);
  }
  return map;
}

/**
 * 严格解析跨 Origin HTTPS fragment（`<origin>/install#...`）或 `weftale://install?...` 安装意图；
 * 拒绝重复键、未知参数、凭据、控制字符与超长输入，返回深冻结的只读定位意图。
 */
export function parseInstallIntentUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl || CONTROL_CHAR_PATTERN.test(rawUrl)) {
    fail('INVALID_INTENT', '安装链接格式非法');
  }
  if (encoder.encode(rawUrl).byteLength > MAX_INTENT_URL_BYTES) {
    fail('INVALID_INTENT', '安装链接超过最大长度限制');
  }

  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    fail('INVALID_INTENT', '无法解析安装链接 URL');
  }
  if (parsed.username || parsed.password) {
    fail('INVALID_INTENT', '安装链接不得包含用户信息凭据');
  }

  let paramText;
  if (parsed.protocol === 'https:') {
    if (parsed.pathname !== '/install') {
      fail('INVALID_INTENT', 'HTTPS 安装入口路径必须为 /install');
    }
    if (parsed.search) {
      fail('INVALID_INTENT', 'HTTPS 安装入口不得把参数放入查询串');
    }
    paramText = parsed.hash;
  } else if (parsed.protocol === 'weftale:') {
    const modernOk =
      parsed.hostname === 'install' && !parsed.port && (parsed.pathname === '' || parsed.pathname === '/');
    const legacyOpaqueOk =
      parsed.hostname === '' &&
      !parsed.port &&
      (parsed.pathname === '//install' || parsed.pathname === '//install/');
    if (!modernOk && !legacyOpaqueOk) {
      fail('INVALID_INTENT', 'weftale:// 深链入口必须为 install');
    }
    if (parsed.hash) {
      fail('INVALID_INTENT', 'weftale:// 深链不得附加 fragment');
    }
    paramText = parsed.search;
  } else {
    fail('INVALID_INTENT', `不支持的安装链接协议：${parsed.protocol}`);
  }

  const pairs = parseStrictPairs(paramText);
  if (pairs.get('v') !== '1') {
    fail('INVALID_INTENT', '仅支持 v=1 安装意图格式');
  }
  if (pairs.get('registry') !== 'weftale.official') {
    fail('INVALID_INTENT', '未登记或不受支持的 Registry 标识');
  }

  const id = pairs.get('id');
  const version = pairs.get('version');
  if (!id || !version) {
    fail('INVALID_INTENT', '安装意图缺少 id 或 version');
  }

  const intent = {
    schema: 1,
    registry: 'weftale.official',
    type: 'install-intent',
    id,
    version,
    ...(pairs.has('manifestSha256') ? { manifestSha256: pairs.get('manifestSha256') } : {}),
  };

  try {
    validateDocument(intent, { kind: 'install-intent' });
  } catch (err) {
    if (err instanceof RegistryError) {
      fail('INVALID_INTENT', err.message, err.path);
    }
    throw err;
  }

  return deepFreeze(intent);
}

/**
 * 校验并标准化用于 postMessage 通信的 HTTPS Origin。
 */
function normalizeHttpsOrigin(originText) {
  let url;
  try {
    url = new URL(String(originText ?? ''));
  } catch {
    fail('INVALID_INTENT', '通信对端 Origin 非法');
  }
  if (url.protocol !== 'https:' || url.username || url.password ||
      (url.pathname !== '/' && url.pathname !== '') || url.search || url.hash) {
    fail('INVALID_INTENT', 'postMessage 对端必须是纯净的 https:// Origin');
  }
  return url.origin;
}

function defaultRandomBytes(len) {
  const cryptoObj = globalThis.crypto;
  if (!cryptoObj || typeof cryptoObj.getRandomValues !== 'function') {
    fail('CRYPTO_UNAVAILABLE', '当前环境缺少安全随机数生成器');
  }
  return cryptoObj.getRandomValues(new Uint8Array(len));
}

/**
 * 为已嵌入/打开的商店窗口签发一次性 >=128 位随机 challenge（默认 60 秒过期，单次消费即销毁）。
 * challenge 仅验证通信上下文与防重放，绝不代表安装授权。
 */
export function createChallengeBroker({ allowedOrigin, ttlMs = 60_000, randomBytes = defaultRandomBytes, now = () => Date.now() }) {
  const originExpected = normalizeHttpsOrigin(allowedOrigin);
  if (!Number.isSafeInteger(ttlMs) || ttlMs < 1000 || ttlMs > 10 * 60_000) {
    fail('INVALID_INPUT', 'challenge 有效期参数不合理');
  }

  const pending = new Map();

  function pruneExpired(nowMs) {
    for (const [reqId, record] of pending.entries()) {
      if (record.expiresAt <= nowMs) pending.delete(reqId);
    }
  }

  return Object.freeze({
    allowedOrigin: originExpected,

    issueChallenge(nowMs = now()) {
      pruneExpired(nowMs);
      const reqRaw = new Uint8Array(randomBytes(16));
      const chRaw = new Uint8Array(randomBytes(16));
      if (reqRaw.byteLength !== 16 || chRaw.byteLength < 16) {
        fail('CRYPTO_UNAVAILABLE', '随机数生成字节长度不足 128 位');
      }
      const requestId = encodeBase64Url(reqRaw);
      const challenge = encodeBase64Url(chRaw);
      if (requestId === challenge) {
        fail('CRYPTO_UNAVAILABLE', 'requestId 与 challenge 必须独立生成');
      }
      const msg = {
        schema: 1,
        registry: 'weftale.official',
        type: 'install-challenge',
        requestId,
        challenge,
      };
      validateDocument(msg, { kind: 'install-challenge' });
      pending.set(requestId, { challenge, expiresAt: nowMs + ttlMs });
      return deepFreeze(msg);
    },

    verifyReply(rawMessage, { origin, sourceMatches, now: nowMs = now() } = {}) {
      pruneExpired(nowMs);
      if (origin !== originExpected || sourceMatches !== true) {
        fail('INVALID_INTENT', 'postMessage 发送方 Origin 或窗口句柄校验未通过');
      }
      let msg;
      try {
        const snapshot = parseStrictJSON(canonicalize(rawMessage), { canonical: true, maxBytes: 32 * 1024 });
        msg = validateDocument(snapshot, { kind: 'install-request' });
      } catch (err) {
        if (err instanceof RegistryError) fail('INVALID_INTENT', err.message, err.path);
        throw err;
      }

      const record = pending.get(msg.requestId);
      if (!record) {
        fail('INVALID_INTENT', 'requestId 不存在、已过期或已消费');
      }
      pending.delete(msg.requestId);
      if (record.expiresAt <= nowMs) {
        fail('INVALID_INTENT', 'challenge 已超过 60 秒有效期');
      }
      if (record.challenge !== msg.challenge) {
        fail('INVALID_INTENT', 'challenge 值不匹配');
      }

      return deepFreeze({
        requestId: msg.requestId,
        intent: msg.intent,
      });
    },

    buildResultMessage(requestId, outcome) {
      const msg = outcome?.status === 'failed'
        ? {
            schema: 1,
            registry: 'weftale.official',
            type: 'install-result',
            requestId,
            status: 'failed',
            code: outcome.code,
          }
        : {
            schema: 1,
            registry: 'weftale.official',
            type: 'install-result',
            requestId,
            status: outcome?.status,
          };
      validateDocument(msg, { kind: 'install-result' });
      return deepFreeze(msg);
    },
  });
}

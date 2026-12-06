import { fail } from './errors.mjs';
import { strictByteView } from './bytes.mjs';

export const JSON_LIMITS = Object.freeze({ maxBytes: 8 * 1024 * 1024, maxDepth: 64, maxNodes: 200000 });
const encoder = new TextEncoder();
function limits(options = {}) {
  const out = { ...JSON_LIMITS };
  for (const key of Object.keys(out)) {
    if (options[key] !== undefined) {
      if (!Number.isSafeInteger(options[key]) || options[key] < 1 || options[key] > JSON_LIMITS[key]) {
        fail('INVALID_LIMIT', '预算须为正安全整数且不得超过协议硬上限');
      }
      out[key] = options[key];
    }
  }
  return out;
}
function validString(value) {
  for (let i = 0; i < value.length; i++) {
    const ch = value.charCodeAt(i);
    if (ch >= 0xd800 && ch <= 0xdbff) {
      const next = value.charCodeAt(++i);
      if (!(next >= 0xdc00 && next <= 0xdfff)) fail('INVALID_UNICODE', '字符串含孤立代理字符');
    } else if (ch >= 0xdc00 && ch <= 0xdfff) fail('INVALID_UNICODE', '字符串含孤立代理字符');
  }
}
function checkedNumber(value) {
  if (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value))) {
    fail('INVALID_NUMBER', '不允许非有限数或不安全整数');
  }
}
function textInput(input, maxBytes) {
  if (typeof input === 'string') {
    if (input.length > maxBytes) fail('JSON_LIMIT', 'JSON 超过字节预算');
    validString(input);
    if (encoder.encode(input).byteLength > maxBytes) fail('JSON_LIMIT', 'JSON 超过字节预算');
    if (input.charCodeAt(0) === 0xfeff) fail('INVALID_UTF8', 'JSON 不允许 BOM');
    return input;
  }
  if (!(input instanceof Uint8Array)) fail('INVALID_INPUT', '输入须为字符串或 UTF-8 字节');
  const view = strictByteView(input);
  if (view.byteLength > maxBytes) fail('JSON_LIMIT', 'JSON 超过字节预算');
  const bytes = new Uint8Array(view);
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) fail('INVALID_UTF8', 'JSON 不允许 BOM');
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    fail('INVALID_UTF8', '输入不是合法 UTF-8');
  }
}

/** 有界 JSON 解析；在解码后的属性名上检查重复，不执行原型 setter。 */
export function parseStrictJSON(input, options = {}) {
  const budget = limits(options);
  const text = textInput(input, budget.maxBytes);
  let position = 0;
  let nodes = 0;
  const bad = () => fail('INVALID_JSON', 'JSON 语法无效', '$@' + position);
  const whitespace = () => {
    while (position < text.length && ' \t\r\n'.includes(text[position])) position++;
  };
  function string() {
    if (text[position] !== '"') bad();
    const start = position++;
    while (position < text.length) {
      const ch = text.charCodeAt(position++);
      if (ch === 34) {
        let value;
        try { value = JSON.parse(text.slice(start, position)); } catch { bad(); }
        validString(value);
        return value;
      }
      if (ch < 32) bad();
      if (ch === 92) {
        if (position >= text.length) bad();
        const escaped = text[position++];
        if (escaped === 'u') {
          if (!/^[0-9a-fA-F]{4}$/.test(text.slice(position, position + 4))) bad();
          position += 4;
        } else if (!'"\\/bfnrt'.includes(escaped)) bad();
      }
    }
    bad();
  }
  function value(depth) {
    if (++nodes > budget.maxNodes) fail('JSON_LIMIT', 'JSON 超过节点预算');
    whitespace();
    const ch = text[position];
    if (ch === '"') return string();
    if (ch === '{' || ch === '[') {
      if (depth + 1 > budget.maxDepth) fail('JSON_LIMIT', 'JSON 超过嵌套深度');
      const object = ch === '{';
      const result = object ? Object.create(null) : [];
      const names = object ? new Set() : null;
      position++;
      whitespace();
      const closing = object ? '}' : ']';
      if (text[position] === closing) { position++; return result; }
      while (position < text.length) {
        if (object) {
          whitespace();
          const key = string();
          if (++nodes > budget.maxNodes) fail('JSON_LIMIT', 'JSON 超过节点预算');
          if (names.has(key)) fail('DUPLICATE_KEY', 'JSON 含重复属性名', '$@' + position);
          names.add(key);
          whitespace();
          if (text[position++] !== ':') bad();
          result[key] = value(depth + 1);
        } else {
          result.push(value(depth + 1));
        }
        whitespace();
        if (text[position] === closing) { position++; return result; }
        if (text[position++] !== ',') bad();
      }
      bad();
    }
    for (const [literal, primitive] of [['true', true], ['false', false], ['null', null]]) {
      if (text.startsWith(literal, position)) { position += literal.length; return primitive; }
    }
    const start = position;
    if (text[position] === '-') position++;
    if (text[position] === '0') position++;
    else {
      if (!/[1-9]/.test(text[position] ?? '')) bad();
      while (/[0-9]/.test(text[position] ?? '')) position++;
    }
    if (text[position] === '.') {
      position++;
      if (!/[0-9]/.test(text[position] ?? '')) bad();
      while (/[0-9]/.test(text[position] ?? '')) position++;
    }
    if (text[position] === 'e' || text[position] === 'E') {
      position++;
      if (text[position] === '+' || text[position] === '-') position++;
      if (!/[0-9]/.test(text[position] ?? '')) bad();
      while (/[0-9]/.test(text[position] ?? '')) position++;
    }
    if (position === start) bad();
    const number = Number(text.slice(start, position));
    checkedNumber(number);
    return number;
  }
  const result = value(0);
  whitespace();
  if (position !== text.length) bad();
  if (options.canonical === true && canonicalize(result, budget) !== text) {
    fail('NON_CANONICAL', '公共 JSON 必须使用规范编码且不得含空白或尾换行');
  }
  return result;
}

/** 协议允许的 JSON 值按 JCS 序列化；拒绝可执行属性和无损表示以外的数值。 */
export function canonicalize(input, options = {}) {
  const budget = limits(options);
  const ancestors = new Set();
  const chunks = [];
  let byteCount = 0;
  let nodes = 0;
  function emit(part) {
    byteCount += encoder.encode(part).byteLength;
    if (byteCount > budget.maxBytes) fail('JSON_LIMIT', 'JSON 超过字节预算');
    chunks.push(part);
  }
  function visit(value, depth) {
    if (++nodes > budget.maxNodes) fail('JSON_LIMIT', 'JSON 超过节点预算');
    if (value === null) { emit('null'); return; }
    if (typeof value === 'string') { validString(value); emit(JSON.stringify(value)); return; }
    if (typeof value === 'number') { checkedNumber(value); emit(JSON.stringify(value)); return; }
    if (typeof value === 'boolean') { emit(value ? 'true' : 'false'); return; }
    if (typeof value !== 'object') fail('INVALID_JSON_VALUE', '值不属于 JSON 数据模型');
    if (depth + 1 > budget.maxDepth) fail('JSON_LIMIT', 'JSON 超过嵌套深度');
    if (ancestors.has(value)) fail('INVALID_JSON_VALUE', 'JSON 不允许循环引用');
    ancestors.add(value);
    const array = Array.isArray(value);
    const prototype = Object.getPrototypeOf(value);
    if (!array && prototype !== Object.prototype && prototype !== null) {
      fail('INVALID_JSON_VALUE', '只接受普通 JSON 对象');
    }
    const keys = Reflect.ownKeys(value);
    if (keys.some(key => typeof key !== 'string')) fail('INVALID_JSON_VALUE', 'JSON 不允许 Symbol 属性');
    if (array) {
      if (value.length > budget.maxNodes - nodes || keys.length !== value.length + 1) {
        fail('INVALID_JSON_VALUE', '数组须稠密且不得附加属性');
      }
      emit('[');
      for (let i = 0; i < value.length; i++) {
        const descriptor = Object.getOwnPropertyDescriptor(value, String(i));
        if (!descriptor || !Object.hasOwn(descriptor, 'value') || !descriptor.enumerable) {
          fail('INVALID_JSON_VALUE', '数组元素须为可枚举数据属性');
        }
        if (i) emit(',');
        visit(descriptor.value, depth + 1);
      }
      emit(']');
    } else {
      if (keys.length > budget.maxNodes - nodes) fail('JSON_LIMIT', 'JSON 超过节点预算');
      keys.sort();
      emit('{');
      for (let i = 0; i < keys.length; i++) {
        const key = keys[i];
        if (++nodes > budget.maxNodes) fail('JSON_LIMIT', 'JSON 超过节点预算');
        validString(key);
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        if (!descriptor || !Object.hasOwn(descriptor, 'value') || !descriptor.enumerable) {
          fail('INVALID_JSON_VALUE', '对象属性须为可枚举数据属性');
        }
        if (i) emit(',');
        emit(JSON.stringify(key));
        emit(':');
        visit(descriptor.value, depth + 1);
      }
      emit('}');
    }
    ancestors.delete(value);
  }
  visit(input, 0);
  return chunks.join('');
}

export function encodeBase64Url(bytes) {
  if (!(bytes instanceof Uint8Array)) fail('INVALID_ENCODING', '须提供字节数组');
  bytes = strictByteView(bytes);
  if (bytes.byteLength > JSON_LIMITS.maxBytes) fail('JSON_LIMIT', '编码超过字节预算');
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  }
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}
export function decodeBase64Url(value, expectedBytes) {
  if (expectedBytes !== undefined && (!Number.isSafeInteger(expectedBytes) || expectedBytes < 0 || expectedBytes > JSON_LIMITS.maxBytes)) {
    fail('INVALID_LIMIT', '编码长度约束无效');
  }
  if (typeof value !== 'string' || value.length > Math.ceil(JSON_LIMITS.maxBytes * 4 / 3) ||
      !/^[A-Za-z0-9_-]*$/.test(value) || value.length % 4 === 1) {
    fail('INVALID_ENCODING', 'Base64url 编码无效');
  }
  if (expectedBytes !== undefined && value.length !== Math.ceil(expectedBytes * 8 / 6)) {
    fail('INVALID_ENCODING', '编码长度不符合所选参数');
  }
  let binary;
  try { binary = atob(value.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat((4 - value.length % 4) % 4)); }
  catch { fail('INVALID_ENCODING', 'Base64url 编码无效'); }
  const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
  if ((expectedBytes !== undefined && bytes.length !== expectedBytes) || encodeBase64Url(bytes) !== value) {
    fail('INVALID_ENCODING', 'Base64url 非规范编码');
  }
  return bytes;
}

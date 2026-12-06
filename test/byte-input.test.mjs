import test from 'node:test';
import assert from 'node:assert/strict';
import { parseStrictJSON, encodeBase64Url } from '../src/protocol/json.mjs';
import { sha256 } from '../src/protocol/verify.mjs';
import { strictByteView } from '../src/protocol/bytes.mjs';

const encoder = new TextEncoder();
const code = expected => error => error?.name === 'RegistryError' && error.code === expected;

test('JSON读取实际字节，遮蔽属性或迭代器不能替换重复键原文', () => {
  const bytes = encoder.encode('{"a":1,"a":2}');
  let touched = 0;
  for (const key of ['buffer', 'byteOffset', 'byteLength']) {
    Object.defineProperty(bytes, key, { get() { touched++; throw new Error('不应读取实例属性'); } });
  }
  bytes[Symbol.iterator] = function* () { yield* encoder.encode('{}'); };
  assert.throws(() => parseStrictJSON(bytes));
  assert.equal(touched, 0);
});

test('哈希使用TypedArray和DataView真实片段，忽略伪造buffer及偏移', async () => {
  const whole = Uint8Array.of(0, 1, 2, 3, 4, 5);
  const expected = await sha256(Uint8Array.of(2, 3, 4));
  for (const view of [whole.subarray(2, 5), new DataView(whole.buffer, 2, 3)]) {
    let touched = 0;
    for (const key of ['buffer', 'byteOffset', 'byteLength']) {
      Object.defineProperty(view, key, { get() { touched++; return key === 'buffer' ? new ArrayBuffer(1) : 0; } });
    }
    assert.equal(await sha256(view), expected);
    assert.equal(touched, 0);
  }
});

test('真实长度在复制前执行预算，伪造短byteLength不绕过限制', () => {
  const bytes = encoder.encode('{"a":12345}');
  Object.defineProperty(bytes, 'byteLength', { value: 1 });
  assert.throws(() => parseStrictJSON(bytes, { maxBytes: 4 }), code('JSON_LIMIT'));
});

test('伪装普通buffer的共享输入在解析、编码与哈希均拒绝', async () => {
  for (const view of [new Uint8Array(new SharedArrayBuffer(3)), new DataView(new SharedArrayBuffer(3))]) {
    let touched = 0;
    Object.defineProperty(view, 'buffer', { get() { touched++; return new ArrayBuffer(3); } });
    assert.throws(() => strictByteView(view), code('INVALID_INPUT'));
    await assert.rejects(sha256(view), code('INVALID_INPUT'));
    if (view instanceof Uint8Array) {
      assert.throws(() => parseStrictJSON(view), code('INVALID_INPUT'));
      assert.throws(() => encodeBase64Url(view), code('INVALID_INPUT'));
    }
    assert.equal(touched, 0);
  }
});

test('编码读取真实字节，不能被subarray或length方法替换', () => {
  const bytes = Uint8Array.of(1, 2, 3);
  bytes.subarray = () => Uint8Array.of(9);
  Object.defineProperty(bytes, 'length', { value: 1 });
  assert.equal(encodeBase64Url(bytes), 'AQID');
});

test('分离后的ArrayBuffer和视图均明确拒绝', async () => {
  const buffer = new ArrayBuffer(8);
  const view = new Uint8Array(buffer);
  structuredClone(buffer, { transfer: [buffer] });
  assert.throws(() => strictByteView(buffer), code('INVALID_INPUT'));
  assert.throws(() => strictByteView(view), code('INVALID_INPUT'));
  await assert.rejects(sha256(view), code('INVALID_INPUT'));
});

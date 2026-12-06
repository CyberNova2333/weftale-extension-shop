/** 内部字节视图：只读内建槽位，不信任可遮蔽的 buffer/长度/偏移或迭代器。 */
import { fail } from './errors.mjs';

const typed = Object.getPrototypeOf(Uint8Array.prototype);
const getter = (prototype, name) => Object.getOwnPropertyDescriptor(prototype, name).get;
const typedBuffer = getter(typed, 'buffer');
const typedOffset = getter(typed, 'byteOffset');
const typedLength = getter(typed, 'byteLength');
const dataBuffer = getter(DataView.prototype, 'buffer');
const dataOffset = getter(DataView.prototype, 'byteOffset');
const dataLength = getter(DataView.prototype, 'byteLength');
const arrayLength = getter(ArrayBuffer.prototype, 'byteLength');

/** 返回同内存的普通 Uint8Array；调用方须在任何 await 前自行复制。 */
export function strictByteView(input) {
  try {
    if (!ArrayBuffer.isView(input)) {
      // 真实 ArrayBuffer 的内建品牌检查；SharedArrayBuffer 和伪装对象均会失败。
      return new Uint8Array(input, 0, arrayLength.call(input));
    }
    let buffer, offset, length;
    try {
      buffer = typedBuffer.call(input);
      offset = typedOffset.call(input);
      length = typedLength.call(input);
    } catch {
      buffer = dataBuffer.call(input);
      offset = dataOffset.call(input);
      length = dataLength.call(input);
    }
    arrayLength.call(buffer); // 不依赖 instanceof，也不读取实例自有属性。
    return new Uint8Array(buffer, offset, length);
  } catch {
    fail('INVALID_INPUT', '输入须为未分离的 ArrayBuffer 或非共享字节视图');
  }
}

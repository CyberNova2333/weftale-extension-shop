/** 协议错误只包含公开原因与有限路径，不回显输入正文。 */
export class RegistryError extends Error {
  constructor(code, message, path = '$') {
    super(String(message).slice(0, 240));
    this.name = 'RegistryError';
    this.code = String(code).slice(0, 64);
    this.path = String(path).slice(0, 180);
  }
}
export function fail(code, message, path = '$') {
  throw new RegistryError(code, message, path);
}

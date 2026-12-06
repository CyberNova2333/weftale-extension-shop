/** 在真实浏览器中加载生产 ESM；只消费公开测试向量，绝不注入假验签器。 */
import * as protocol from '../src/protocol/index.mjs';

const output = document.querySelector('#results');
const encoder = new TextEncoder();
const report = {
  checkedAt: new Date().toISOString(),
  userAgent: navigator.userAgent,
  secureContext: isSecureContext,
  moduleEntrypoint: '/src/protocol/index.mjs',
  checks: [],
  nativeSignatures: [],
};
function ensure(condition, message) { if (!condition) throw new Error(message); }
function errorRecord(error) {
  return { name: error?.name ?? 'Error', code: error?.code ?? null, message: String(error?.message ?? error).slice(0, 240) };
}
async function check(name, operation) {
  try { await operation(); report.checks.push({ name, status: 'passed' }); }
  catch (error) { report.checks.push({ name, status: 'failed', error: errorRecord(error) }); }
}
async function mustReject(operation, code) {
  let caught;
  try { await operation(); } catch (error) { caught = error; }
  ensure(caught instanceof protocol.RegistryError, '未抛出协议拒绝错误');
  if (code) ensure(caught.code === code, '协议错误码不符合预期');
}
async function nativeProbe(vector) {
  const name = vector.algorithm === 'ml-dsa-65' ? 'ML-DSA-65' : 'SLH-DSA-SHA2-192s';
  try {
    await crypto.subtle.importKey('raw-public', protocol.decodeBase64Url(vector.key.publicKey), { name }, false, ['verify']);
    return { importKey: 'supported', algorithm: name, format: 'raw-public' };
  } catch (error) {
    return { importKey: 'rejected', algorithm: name, format: 'raw-public', error: errorRecord(error) };
  }
}
async function verifyNativeVector(vector) {
  const result = {
    algorithm: vector.algorithm,
    backend: 'browser-native-default',
    positiveVerified: false,
    modifiedBodyRejected: null,
    modifiedSignatureRejected: null,
    probe: await nativeProbe(vector),
  };
  try {
    ensure(await protocol.verifySignature(vector.signed, vector.signature, vector.key) === true, '正确签名没有被验证为真');
    result.positiveVerified = true;
    const changedBody = structuredClone(vector.signed);
    if (changedBody.type === 'manifest') changedBody.summary += ' changed';
    else changedBody.version += 1;
    await mustReject(() => protocol.verifySignature(changedBody, vector.signature, vector.key), 'SIGNATURE_INVALID');
    result.modifiedBodyRejected = true;
    const changedSignature = structuredClone(vector.signature);
    const bytes = protocol.decodeBase64Url(changedSignature.value);
    bytes[0] ^= 1;
    changedSignature.value = protocol.encodeBase64Url(bytes);
    await mustReject(() => protocol.verifySignature(vector.signed, changedSignature, vector.key), 'SIGNATURE_INVALID');
    result.modifiedSignatureRejected = true;
    result.status = 'verified';
  } catch (error) {
    if (error instanceof protocol.RegistryError && error.code === 'CRYPTO_UNAVAILABLE' && !result.positiveVerified) {
      result.status = 'unsupported';
      result.reason = errorRecord(error);
      result.note = '实际浏览器不支持；正例和篡改验签均未记为通过';
    } else {
      result.status = 'failed';
      result.error = errorRecord(error);
    }
  }
  report.nativeSignatures.push(result);
}
try {
  if (navigator.userAgentData?.getHighEntropyValues) {
    try { report.browserVersions = await navigator.userAgentData.getHighEntropyValues(['fullVersionList', 'platformVersion']); }
    catch { report.browserVersions = { available: false }; }
  }
  const response = await fetch('./browser-vectors.json', { credentials: 'omit', cache: 'no-store' });
  ensure(response.ok, '公开测试向量获取失败');
  const vectors = protocol.parseStrictJSON(new Uint8Array(await response.arrayBuffer()));
  report.vectorProducer = vectors.producer;
  report.vectorGeneratedAt = vectors.generatedAt;
  await check('原生 ESM 入口与安全上下文', () => {
    ensure(isSecureContext && typeof crypto?.subtle?.digest === 'function', '缺少安全上下文或 WebCrypto');
    ensure(protocol.DOCUMENT_KINDS.length === 18, '公开结构入口数量错误');
  });
  await check('严格 JSON 与规范序列化', async () => {
    const value = protocol.parseStrictJSON('{"b":2,"a":"测试"}');
    ensure(protocol.canonicalize(value) === '{"a":"测试","b":2}', '规范序列化错误');
    await mustReject(() => protocol.parseStrictJSON('{"a":1,"\\u0061":2}'));
    await mustReject(() => protocol.parseStrictJSON(new Uint8Array([0xc0, 0xaf])));
  });
  await check('Base64url 编码与尾位拒绝', async () => {
    const bytes = new Uint8Array([0, 1, 127, 255]);
    ensure([...protocol.decodeBase64Url(protocol.encodeBase64Url(bytes))].join() === [...bytes].join(), 'Base64url 往返失败');
    await mustReject(() => protocol.decodeBase64Url('AB'));
  });
  await check('SemVer 大数字与版本区间', () => {
    ensure(protocol.compareVersions('999999999999999999999.0.0', '999999999999999999998.0.0') > 0, '大整数比较错误');
    ensure(protocol.satisfiesRange('1.0.0-rc.2', '>=1.0.0-rc.1 <1.0.0'), '版本区间比较错误');
  });
  await check('发行清单与根的结构验证', async () => {
    protocol.validateDocument(vectors.documents.manifest, { kind: 'manifest' });
    protocol.validateDocument(vectors.documents.root, { kind: 'root' });
    const invalid = structuredClone(vectors.documents.manifest);
    invalid.signed.units[0].execution = 'trusted-realm';
    await mustReject(() => protocol.validateDocument(invalid), 'INVALID_DOCUMENT');
  });
  const abc = encoder.encode('abc');
  const abcDigest = 'sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
  await check('浏览器原生 SHA-256 标准向量', async () => {
    ensure(await protocol.sha256(abc) === abcDigest, 'SHA-256 标准向量不符');
  });
  await check('内容引用长度与摘要验证', async () => {
    const reference = { bytes: 3, sha256: abcDigest };
    const proof = await protocol.verifyReference(abc, reference);
    ensure(proof.bytes === 3 && proof.sha256 === abcDigest, '内容引用正例错误');
    await mustReject(() => protocol.verifyReference(encoder.encode('abd'), reference), 'HASH_MISMATCH');
  });
  await check('签名角色域分离的 209 字节校准向量', async () => {
    const expected = vectors.calibration;
    const message = protocol.signatureMessage(expected.role, expected.signed);
    ensure(message.byteLength === expected.messageBytes, '签名消息长度不符');
    ensure(await protocol.sha256(message) === expected.messageSha256, '签名消息摘要不符');
    await mustReject(() => protocol.signatureMessage('catalog', expected.signed), 'SIGNATURE_INVALID');
  });
  for (const vector of vectors.signatureVectors) await verifyNativeVector(vector);
} catch (error) {
  report.checks.push({ name: '测试启动', status: 'failed', error: errorRecord(error) });
}
report.summary = {
  checksPassed: report.checks.filter(item => item.status === 'passed').length,
  checksFailed: report.checks.filter(item => item.status === 'failed').length,
  nativeVerified: report.nativeSignatures.filter(item => item.status === 'verified').length,
  nativeUnsupported: report.nativeSignatures.filter(item => item.status === 'unsupported').length,
  nativeFailed: report.nativeSignatures.filter(item => item.status === 'failed').length,
};
report.status = report.summary.checksFailed || report.summary.nativeFailed ? 'failed' : 'completed';
output.textContent = JSON.stringify(report, null, 2);
output.dataset.state = report.status;
document.title = report.status === 'completed' ? 'Registry 浏览器验证已完成' : 'Registry 浏览器验证失败';

/**
 * 恢复基线专用验证：允许存档过期，不接受任何日常更新绕过。
 * trustedRoot 必须是控制器已按连续根链验证的恢复候选；本函数不自行引导根信任。
 * 返回值仅能用于原子恢复，不能替代新鲜在线吊销文稿。
 */
import { fail } from '../protocol/errors.mjs';
import { verifyReference, verifySignature } from '../protocol/verify.mjs';
import { prepareDocument, readClock, assertTime, freezeJSON } from './state.mjs';

const encoder = new TextEncoder();

export async function verifyRecoveryBaseline(input, options = {}) {
  // 候选、根、配置均在第一处 await 前固定。
  const prepared = prepareDocument(input, 'revocation-list');
  if (options.trustedRoot === undefined) fail('TRUST_REQUIRED', '恢复基线需要已验证的恢复根候选');
  const root = prepareDocument(options.trustedRoot, 'root').document;
  const crypto = { subtle: options.subtle, fallback: options.fallback };
  const now = readClock(() => options.now ?? Date.now());
  const reference = root.signed.recoveryRevocations;
  if (!reference) fail('RECOVERY_REQUIRED', '该根未授权恢复基线');
  const document = prepared.document;
  const body = document.signed;
  if (body.rootVersion !== root.signed.version ||
      body.sequence < 1 || body.sequence !== root.signed.minRevocationSequence) {
    fail('RECOVERY_INVALID', '恢复基线须属于该根且序号精确等于其正整数下限');
  }
  // 中间根及基线均可以归档过期，但签发时间和期限形状不得异常。
  assertTime(root.signed, now, Infinity, true);
  assertTime(body, now, 6 * 60 * 60 * 1000, true);
  const signature = document.signatures[0];
  if (!root.signed.roles.revocation.keyIds.includes(signature.keyId)) {
    fail('SIGNATURE_INVALID', '恢复基线没有使用新根的吊销角色');
  }
  const key = root.signed.keys.find(item => item.keyId === signature.keyId);
  if (!key) fail('SIGNATURE_INVALID', '恢复根缺少对应吊销公钥');
  const checked = await verifyReference(encoder.encode(prepared.text), reference, crypto);
  await verifySignature(body, signature, key, crypto);
  return freezeJSON({
    document, sha256: checked.sha256, bytes: checked.bytes,
    watermark: { rootVersion: body.rootVersion, sequence: body.sequence, sha256: checked.sha256 },
    recoveryOnly: true,
  });
}

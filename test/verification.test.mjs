import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import {
  acceptCatalogHead, acceptRevocationList, sha256, signatureMessage,
  verifyManifest, verifyProposal, verifyReference, verifyRoot, verifySignature,
} from '../src/protocol/verify.mjs';
import {
  NOW, REGISTRY, ZERO_DIGEST, clone, createFixtures, createKey, envelope,
  hash, jsonBytes, jsonRef, nodeFallback, signBody,
} from './crypto-fixtures.mjs';

let f;
before(() => { f = createFixtures(); });

function options(extra = {}) {
  return { trustedRoot: f.root, now: NOW, subtle: webcrypto.subtle, fallback: nodeFallback, ...extra };
}
function nativeWith(overrides = {}) {
  return {
    digest: webcrypto.subtle.digest.bind(webcrypto.subtle),
    importKey: webcrypto.subtle.importKey.bind(webcrypto.subtle),
    verify: webcrypto.subtle.verify.bind(webcrypto.subtle),
    ...overrides,
  };
}
function errorCode(code) {
  return error => error?.name === 'RegistryError' && error.code === code;
}
function protocolError(error) {
  return error?.name === 'RegistryError';
}
function signedHead(patch = {}) {
  return envelope({ ...clone(f.headBody), ...patch }, 'catalog', f.keys.catalog);
}
function signedRevocations(patch = {}) {
  return envelope({ ...clone(f.revocationBody), ...patch }, 'revocation', f.keys.revocation);
}
function rule(notice = '测试封禁') {
  return {
    ruleId: 'rule-one', selector: { kind: 'id', id: 'paper.blocked' },
    reason: 'malware', notice, issuedAt: '2026-12-04T10:00:00Z',
  };
}

test('标准签名字节向量固定角色前缀、NUL、JCS及完整消息长度', () => {
  const body = {
    entries: [], expiresAt: '2026-12-04T06:00:00Z', issuedAt: '2026-12-04T00:00:00Z',
    registry: REGISTRY, rootVersion: 1, schema: 1, sequence: 7, type: 'revocation-list',
  };
  const message = signatureMessage('revocation', body);
  assert.equal(message.length, 209);
  assert.equal(hash(message), 'sha256:13ccbc963b8eb68cc5f2ab9687dcc154ddf71f50fcf3bab69f68a6cd158b63a3');
  assert.throws(() => signatureMessage('catalog', body), errorCode('SIGNATURE_INVALID'));
});

test('SHA-256与引用校验使用实际字节并拒绝错误长度/摘要/ZIP位置', async () => {
  const bytes = new TextEncoder().encode('abc');
  const digest = await sha256(bytes);
  assert.equal(digest, 'sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.deepEqual(await verifyReference(bytes, { bytes: 3, sha256: digest }), { bytes: 3, sha256: digest });
  await assert.rejects(verifyReference(bytes, { bytes: 2, sha256: digest }), errorCode('HASH_MISMATCH'));
  await assert.rejects(verifyReference(bytes, { bytes: 3, sha256: ZERO_DIGEST }), errorCode('HASH_MISMATCH'));
  await assert.rejects(verifyReference(bytes, { bytes: 3, sha256: digest }, { maxBytes: 2 }), errorCode('HASH_MISMATCH'));
  await assert.rejects(verifyReference(bytes, { bytes: 3, sha256: digest, mediaType: 'application/zip', url: '/wrong.zip' }), errorCode('HASH_MISMATCH'));
});

test('哈希输入在await前复制，不受调用方随后改写影响', async () => {
  const data = new Uint8Array([1, 2, 3]);
  let resume;
  const gate = new Promise(resolve => { resume = resolve; });
  const pending = sha256(data, {
    subtle: nativeWith({ digest: async (algorithm, bytes) => { await gate; return webcrypto.subtle.digest(algorithm, bytes); } }),
  });
  data.fill(9);
  resume();
  assert.equal(await pending, hash(new Uint8Array([1, 2, 3])));
});

test('真实ML-DSA开发者与发行双签通过，返回深冻结快照', async () => {
  let calls = 0;
  const proof = await verifyManifest(f.manifest, options({ fallback: async (...args) => { calls++; return nodeFallback(...args); } }));
  assert.equal(proof.sha256, hash(jsonBytes(f.manifest)));
  assert.equal(proof.bytes, jsonBytes(f.manifest).length);
  assert.equal(calls, 0);
  assert.equal(Object.isFrozen(proof), true);
  assert.equal(Object.isFrozen(proof.document.signed.units[0].permissions.writes), true);
  const proposal = { signed: f.manifest.signed, signatures: [f.manifest.signatures[0]] };
  assert.equal((await verifyProposal(proposal)).sha256, hash(jsonBytes(proposal)));
});

test('改变签署来源而保持ZIP不变仍会使真实签名失败', async () => {
  const changed = clone(f.manifest);
  changed.signed.source.commit = 'b'.repeat(40);
  await assert.rejects(verifyManifest(changed, options()), errorCode('SIGNATURE_INVALID'));
});

test('拒绝错角色、错公钥指纹、错误签名长度与旧算法', async () => {
  const signature = f.manifest.signatures[0];
  const key = f.keys.publisher.descriptor;
  await assert.rejects(verifySignature(f.manifest.signed, { ...signature, role: 'catalog' }, key), errorCode('SIGNATURE_INVALID'));
  const wrongId = 'sha256:' + '1'.repeat(64);
  await assert.rejects(verifySignature(f.manifest.signed, { ...signature, keyId: wrongId }, { ...key, keyId: wrongId }), errorCode('SIGNATURE_INVALID'));
  await assert.rejects(verifySignature(f.manifest.signed, { ...signature, value: 'AA' }, key), protocolError);
  await assert.rejects(verifySignature(f.manifest.signed, { ...signature, alg: 'ed25519' }, { ...key, alg: 'ed25519' }), errorCode('SIGNATURE_INVALID'));
});

test('原生false或非NotSupportedError永不调用兼容后端', async () => {
  const cases = [
    nativeWith({ verify: async () => false }),
    nativeWith({ importKey: async () => { throw new DOMException('bad key', 'DataError'); } }),
    nativeWith({ verify: async () => { throw new DOMException('bad signature', 'OperationError'); } }),
  ];
  for (const subtle of cases) {
    let calls = 0;
    await assert.rejects(verifySignature(f.manifest.signed, f.manifest.signatures[0], f.keys.publisher.descriptor, {
      subtle, fallback: async () => { calls++; return true; },
    }), errorCode('SIGNATURE_INVALID'));
    assert.equal(calls, 0);
  }
});

test('NotSupportedError才可调用可信后端，缺后端或非true结果拒绝', async () => {
  const subtle = nativeWith({ importKey: async () => { throw new DOMException('unsupported', 'NotSupportedError'); } });
  const args = [f.manifest.signed, f.manifest.signatures[0], f.keys.publisher.descriptor];
  await assert.rejects(verifySignature(...args, { subtle }), errorCode('CRYPTO_UNAVAILABLE'));
  assert.equal(await verifySignature(...args, { subtle, fallback: nodeFallback }), true);
  await assert.rejects(verifySignature(...args, { subtle, fallback: async () => 'true' }), errorCode('SIGNATURE_INVALID'));
  await assert.rejects(verifySignature(...args, { subtle, fallback: async () => false }), errorCode('SIGNATURE_INVALID'));
});

test('WebKit raw-public TypeError经raw二次探测确认NotSupportedError后才回退，通用TypeError永不回退', async () => {
  const args = [f.manifest.signed, f.manifest.signatures[0], f.keys.publisher.descriptor];
  const webkitSubtle = nativeWith({
    importKey: async (format) => {
      if (format === 'raw-public') throw new TypeError('Invalid keyFormat raw-public');
      throw new DOMException('unsupported algorithm', 'NotSupportedError');
    },
  });
  await assert.rejects(verifySignature(...args, { subtle: webkitSubtle }), errorCode('CRYPTO_UNAVAILABLE'));
  assert.equal(await verifySignature(...args, { subtle: webkitSubtle, fallback: nodeFallback }), true);

  const tampered = clone(f.manifest.signatures[0]);
  const rawSig = Buffer.from(tampered.value, 'base64url');
  rawSig[0] ^= 1;
  tampered.value = rawSig.toString('base64url');
  await assert.rejects(
    verifySignature(f.manifest.signed, tampered, f.keys.publisher.descriptor, { subtle: webkitSubtle, fallback: nodeFallback }),
    errorCode('SIGNATURE_INVALID'),
  );

  const genericTypeErrorSubtle = nativeWith({
    importKey: async () => { throw new TypeError('unexpected generic type error'); },
  });
  let calls = 0;
  await assert.rejects(
    verifySignature(...args, {
      subtle: genericTypeErrorSubtle,
      fallback: async () => { calls++; return true; },
    }),
    errorCode('SIGNATURE_INVALID'),
  );
  assert.equal(calls, 0);
});

test('可信回退用真实密码库拒绝被篡改的ML-DSA签名', async () => {
  const signature = clone(f.manifest.signatures[0]);
  const bytes = Buffer.from(signature.value, 'base64url');
  bytes[0] ^= 1;
  signature.value = bytes.toString('base64url');
  await assert.rejects(verifySignature(f.manifest.signed, signature, f.keys.publisher.descriptor, {
    subtle: nativeWith({ importKey: async () => { throw new DOMException('unsupported', 'NotSupportedError'); } }),
    fallback: nodeFallback,
  }), errorCode('SIGNATURE_INVALID'));
});

test('await期间修改正文、签名和可信根不会改变已复制输入', async () => {
  const manifest = clone(f.manifest);
  const root = clone(f.root);
  let resume;
  const gate = new Promise(resolve => { resume = resolve; });
  let paused = false;
  const pending = verifyManifest(manifest, options({
    trustedRoot: root,
    subtle: nativeWith({
      digest: async (algorithm, data) => {
        if (!paused) { paused = true; await gate; }
        return webcrypto.subtle.digest(algorithm, data);
      },
    }),
  }));
  manifest.signed.source.commit = 'b'.repeat(40);
  manifest.signatures.length = 0;
  root.signed.keys.length = 0;
  resume();
  const accepted = await pending;
  assert.equal(accepted.document.signed.source.commit, f.manifest.signed.source.commit);
  assert.equal(accepted.document.signatures.length, 2);
});

test('线上JSON必须是规范字节，不能容忍尾换行或重复键', async () => {
  const data = jsonBytes(f.manifest);
  assert.equal((await verifyManifest(data, options())).sha256, hash(data));
  await assert.rejects(verifyManifest(Buffer.concat([data, Buffer.from('\n')]), options()), protocolError);
  await assert.rejects(verifyManifest('{"signed":{},"signed":{},"signatures":[]}', options()), protocolError);
});

test('根自签不是可信来源，必须显式提供可信锚且满足真实SLH阈值', async () => {
  await assert.rejects(verifyRoot(f.root, { now: NOW, fallback: nodeFallback }), errorCode('TRUST_REQUIRED'));
  const proof = await verifyRoot(f.root, options());
  assert.equal(proof.transition, 'anchor');
  assert.equal(proof.recoveryRequired, false);
  const insufficient = clone(f.root);
  insufficient.signatures.pop();
  await assert.rejects(verifyRoot(insufficient, options({ trustedRoot: insufficient })), errorCode('SIGNATURE_INVALID'));
  const duplicate = clone(f.root);
  duplicate.signatures = [duplicate.signatures[0], duplicate.signatures[0]];
  await assert.rejects(verifyRoot(duplicate, options({ trustedRoot: duplicate })), protocolError);
});

test('根同版本异文、跳代、常规降低序号下限均拒绝', async () => {
  const changed = clone(f.root);
  changed.signed.expiresAt = '2027-02-04T00:00:00Z';
  await assert.rejects(verifyRoot(changed, options()), errorCode('METADATA_ROLLBACK'));
  const skipped = clone(f.root);
  skipped.signed.version = 3;
  await assert.rejects(verifyRoot(skipped, options()), errorCode('METADATA_ROLLBACK'));
  const lowered = clone(f.root);
  lowered.signed.version = 2;
  lowered.signed.minCatalogSequence = 0;
  await assert.rejects(verifyRoot(lowered, options()), errorCode('METADATA_ROLLBACK'));
});

test('旧新根使用不同根公钥时，连续轮换必须同时获得两边阈值', async () => {
  const nextKeys = Array.from({ length: 3 }, () => createKey('slh-dsa-sha2-192s'));
  const body = clone(f.root.signed);
  body.version = 2;
  body.keys = [...nextKeys.map(key => key.descriptor), ...body.keys.filter(key => key.alg === 'ml-dsa-65')];
  body.roles.root.keyIds = nextKeys.map(key => key.descriptor.keyId);
  const signatures = [
    ...f.roots.slice(0, 2).map(key => signBody(body, 'root', key)),
    ...nextKeys.slice(0, 2).map(key => signBody(body, 'root', key)),
  ];
  const next = { signed: body, signatures };
  const proof = await verifyRoot(next, options());
  assert.equal(proof.transition, 'rotation');
  // 固定的新根文件仍含历史见证签名；作为可信锚复核时只按当前角色计票。
  assert.equal((await verifyRoot(next, options({ trustedRoot: next }))).transition, 'anchor');
  await assert.rejects(verifyRoot({ signed: body, signatures: signatures.slice(2) }, options()), errorCode('SIGNATURE_INVALID'));
  await assert.rejects(verifyRoot({ signed: body, signatures: signatures.slice(0, 2) }, options()), errorCode('SIGNATURE_INVALID'));
});

test('恢复根可降低水位但只返回待恢复候选，不能宣称完成存储事务', async () => {
  const anchor = clone(f.root);
  anchor.signed.minCatalogSequence = Number.MAX_SAFE_INTEGER;
  anchor.signed.minRevocationSequence = Number.MAX_SAFE_INTEGER;
  const body = clone(f.root.signed);
  body.version = 2;
  body.recoveryRevocations = { sha256: ZERO_DIGEST, bytes: 3 };
  const candidate = { signed: body, signatures: f.roots.slice(0, 2).map(key => signBody(body, 'root', key)) };
  const beforeState = jsonBytes(anchor).toString();
  const proof = await verifyRoot(candidate, options({ trustedRoot: anchor }));
  assert.equal(proof.recoveryRequired, true);
  assert.equal(jsonBytes(anchor).toString(), beforeState);
});

test('已过期根不可用于当前在线元数据；中间根过期选项不改变默认行为', async () => {
  const expired = clone(f.root);
  expired.signed.expiresAt = '2026-12-04T11:30:00Z';
  await assert.rejects(verifyRoot(expired, options({ trustedRoot: expired })), errorCode('METADATA_EXPIRED'));
  await assert.rejects(acceptCatalogHead(f.head, options({ trustedRoot: expired })), errorCode('METADATA_EXPIRED'));
});

test('在线目录验收真实签名、到期、最长寿命、未来签发与根版本', async () => {
  const proof = await acceptCatalogHead(f.head, options());
  assert.deepEqual(proof.watermark, { rootVersion: 1, sequence: 1, sha256: hash(jsonBytes(f.head)) });
  assert.equal(Object.isFrozen(proof.watermark), true);
  await assert.rejects(acceptCatalogHead(signedHead({ expiresAt: '2026-12-04T12:00:00Z' }), options()), errorCode('METADATA_EXPIRED'));
  await assert.rejects(acceptCatalogHead(signedHead({ expiresAt: '2026-12-05T11:00:01Z' }), options()), errorCode('INVALID_DOCUMENT'));
  await assert.rejects(acceptCatalogHead(signedHead({ issuedAt: '2026-12-04T12:05:01Z', expiresAt: '2026-12-05T12:05:01Z' }), options()), errorCode('METADATA_INVALID'));
  await assert.rejects(acceptCatalogHead(signedHead({ rootVersion: 2 }), options()), errorCode('METADATA_ROLLBACK'));
});

test('在线目录拒绝低序号和同序异文，允许同一原文重验', async () => {
  const previous = signedHead({ sequence: 2 });
  await assert.rejects(acceptCatalogHead(f.head, options({ previous })), errorCode('METADATA_ROLLBACK'));
  const different = signedHead({ sequence: 2, minRevocationSequence: 2 });
  await assert.rejects(acceptCatalogHead(different, options({ previous })), errorCode('METADATA_ROLLBACK'));
  assert.equal((await acceptCatalogHead(previous, options({ previous }))).document.signed.sequence, 2);
  await assert.rejects(acceptCatalogHead(previous, options({ minSequence: 3 })), errorCode('METADATA_ROLLBACK'));
});

test('目录与吊销签名角色不能互换，未授权公钥不能获得在线角色', async () => {
  const changed = clone(f.head);
  changed.signatures = [signBody(changed.signed, 'catalog', f.keys.publisher)];
  await assert.rejects(acceptCatalogHead(changed, options()), errorCode('SIGNATURE_INVALID'));
  const wrongSlot = clone(f.head);
  wrongSlot.signatures[0].role = 'revocation';
  await assert.rejects(acceptCatalogHead(wrongSlot, options()), protocolError);
});

test('吊销列表独立满足六小时寿命及目录要求的水位', async () => {
  assert.equal((await acceptRevocationList(f.revocation, options())).document.signed.sequence, 1);
  await assert.rejects(acceptRevocationList(f.revocation, options({ minSequence: 2 })), errorCode('METADATA_ROLLBACK'));
  await assert.rejects(acceptRevocationList(signedRevocations({ expiresAt: '2026-12-04T17:00:01Z' }), options()), errorCode('INVALID_DOCUMENT'));
});

test('吊销规则只能追加，删除或改写旧规则即使重新真实签名仍拒绝', async () => {
  const previous = signedRevocations({ entries: [rule()] });
  await assert.rejects(acceptRevocationList(signedRevocations({ sequence: 2 }), options({ previous })), errorCode('METADATA_ROLLBACK'));
  await assert.rejects(acceptRevocationList(signedRevocations({ sequence: 2, entries: [rule('改写旧规则')] }), options({ previous })), errorCode('METADATA_ROLLBACK'));
  const added = rule();
  added.ruleId = 'rule-two';
  added.selector.id = 'paper.another';
  const next = signedRevocations({ sequence: 2, entries: [rule(), added] });
  assert.equal((await acceptRevocationList(next, options({ previous }))).document.signed.entries.length, 2);
});

test('常规换根后仍拒绝低于旧根已接受的在线水位及封禁丢失', async () => {
  const trustedRoot = clone(f.root);
  trustedRoot.signed.version = 2;
  const previous = signedRevocations({ sequence: 50, entries: [rule()] });
  const low = signedRevocations({ rootVersion: 2, sequence: 2, entries: [rule()] });
  await assert.rejects(acceptRevocationList(low, options({ trustedRoot, previous })), errorCode('METADATA_ROLLBACK'));
  const deleted = signedRevocations({ rootVersion: 2, sequence: 51 });
  await assert.rejects(acceptRevocationList(deleted, options({ trustedRoot, previous })), errorCode('METADATA_ROLLBACK'));
});

test('退役发行公钥只能验证被当前根固定的完整清单', async () => {
  const replacement = createKey();
  const approval = {
    schema: 1, registry: REGISTRY, type: 'retired-approvals',
    keyId: f.keys.release.descriptor.keyId,
    manifestDigests: [hash(jsonBytes(f.manifest))],
  };
  const trustedRoot = clone(f.root);
  trustedRoot.signed.keys = trustedRoot.signed.keys.filter(key => key.keyId !== f.keys.release.descriptor.keyId);
  trustedRoot.signed.keys.push(replacement.descriptor);
  trustedRoot.signed.roles.release.keyIds = [replacement.descriptor.keyId];
  trustedRoot.signed.retiredReleaseKeys = [{ key: f.keys.release.descriptor, accepted: jsonRef(approval) }];
  assert.equal((await verifyManifest(f.manifest, options({ trustedRoot, retiredApprovals: [approval] }))).sha256, hash(jsonBytes(f.manifest)));
  await assert.rejects(verifyManifest(f.manifest, options({ trustedRoot })), errorCode('SIGNATURE_INVALID'));
  const changed = clone(f.manifest);
  changed.signed.summary = '新的合法双签正文，不属于历史摘要集合。';
  changed.signatures = [signBody(changed.signed, 'publisher', f.keys.publisher), signBody(changed.signed, 'release', f.keys.release)];
  await assert.rejects(verifyManifest(changed, options({ trustedRoot, retiredApprovals: [approval] })), errorCode('SIGNATURE_INVALID'));
});

test('不允许用deprecatedAlgorithms字段放宽根算法配置', async () => {
  const root = clone(f.root);
  root.signed.deprecatedAlgorithms = ['ed25519'];
  await assert.rejects(verifyRoot(root, options({ trustedRoot: root })), protocolError);
});

test('发布者不能复用目录或吊销角色密钥，即使双签均真实有效', async () => {
  for (const role of ['catalog', 'revocation']) {
    const body = clone(f.manifestBody);
    body.publisher.key = f.keys[role].descriptor;
    const manifest = {
      signed: body,
      signatures: [signBody(body, 'publisher', f.keys[role]), signBody(body, 'release', f.keys.release)],
    };
    await assert.rejects(verifyManifest(manifest, options()), errorCode('SIGNATURE_INVALID'));
  }
});

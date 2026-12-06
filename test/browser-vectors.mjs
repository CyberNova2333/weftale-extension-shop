/** 测试专用公开向量生成器；私钥只由 crypto-fixtures 在内存创建，从不返回或写盘。 */
import { createFixtures } from './crypto-fixtures.mjs';

export function createBrowserVectors() {
  const fixture = createFixtures();
  const rootSignature = fixture.root.signatures[0];
  return {
    generatedAt: new Date().toISOString(),
    producer: 'Node ' + process.versions.node,
    documents: { root: fixture.root, manifest: fixture.manifest },
    signatureVectors: [
      { algorithm: 'ml-dsa-65', signed: fixture.manifest.signed, signature: fixture.manifest.signatures[0], key: fixture.manifest.signed.publisher.key },
      { algorithm: 'slh-dsa-sha2-192s', signed: fixture.root.signed, signature: rootSignature, key: fixture.root.signed.keys.find(key => key.keyId === rootSignature.keyId) },
    ],
    calibration: {
      role: 'revocation',
      signed: { entries: [], expiresAt: '2026-12-04T06:00:00Z', issuedAt: '2026-12-04T00:00:00Z', registry: 'weftale.official', rootVersion: 1, schema: 1, sequence: 7, type: 'revocation-list' },
      messageBytes: 209,
      messageSha256: 'sha256:13ccbc963b8eb68cc5f2ab9687dcc154ddf71f50fcf3bab69f68a6cd158b63a3',
    },
  };
}

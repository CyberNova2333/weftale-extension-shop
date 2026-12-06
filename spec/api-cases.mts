/** 可编译的调用方示例；不会执行验签或修改宿主。 */
import {
  parseStrictJSON, validateDocument, verifyManifest, verifyRoot, verifyProposal,
  type Manifest, type Root, type CryptoOptions,
} from '../src/protocol/index.mjs';

declare const wire: string;
declare const trustedRoot: Root;
declare const manifest: Manifest;
const parsed = parseStrictJSON(wire, { canonical: true });
const intent = validateDocument(parsed, { kind: 'install-intent' });
const version: string = intent.version;
void version;
void verifyManifest(manifest, { trustedRoot });
// @ts-expect-error 缺少可信根，不把清单自带签名当根授权。
void verifyManifest(manifest, {});
// @ts-expect-error 验签不能省略信任上下文。
void verifyRoot(trustedRoot);
const fallback: CryptoOptions['fallback'] = async ({ message }) => message.byteLength > 0;
void fallback;
// @ts-expect-error 非布尔值不得被当作有效签名。
const invalidFallback: CryptoOptions['fallback'] = async () => 1;
void invalidFallback;
const proposal = validateDocument(parsed, { kind: 'proposal' });
void verifyProposal(proposal);
const rootCandidate = await verifyRoot(trustedRoot, { trustedRoot });
// 以下仅证明类型可组合；实际升级须先按 recoveryRequired 与事务规则提交。
void verifyManifest(manifest, { trustedRoot: rootCandidate.document });
const verified = await verifyManifest(manifest, { trustedRoot });
// @ts-expect-error 返回的验证快照不可由调用方改写。
verified.document.signed.version = '2.0.0';

import {
  createRegistryTrust, indexedDbRegistryStorage, verifyRecoveryBaseline,
  type RegistryState, type RegistryStorage, type RegistryRootUpdate,
} from '../src/protocol/index.mjs';

const registryStorage: RegistryStorage = indexedDbRegistryStorage();
const registry = createRegistryTrust({ storage: registryStorage, anchor: trustedRoot, crypto: { fallback } });
const state: RegistryState = await registry.snapshot();
void registry.acceptRoots([{ root: rootCandidate.document }] satisfies readonly RegistryRootUpdate[]);
const registryStatus = await registry.status();
const ready: boolean = registryStatus.metadataReady;
void ready;
// @ts-expect-error 状态是只读深快照，不能改写持久根。
state.root.document.signed.version = 2;
// @ts-expect-error 不能省略受信存储边界。
createRegistryTrust({ anchor: trustedRoot });
// @ts-expect-error 恢复专用验证仍必须提供受信根。
void verifyRecoveryBaseline(wire, {});
// @ts-expect-error 元数据就绪不是一次安装的执行许可。
const installPermit: object = registryStatus.metadataReady;
void installPermit;

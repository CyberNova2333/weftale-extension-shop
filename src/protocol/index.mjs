/** 浏览器和 Node 共用入口；宿主能力、网络与存储由调用方提供。 */
export { RegistryError } from './errors.mjs';
export { JSON_LIMITS, parseStrictJSON, canonicalize, encodeBase64Url, decodeBase64Url } from './json.mjs';
export { parseVersion, compareVersions, validateRange, satisfiesRange, isStableVersion } from './semver.mjs';
export { DOCUMENT_KINDS, validateDocument } from './validate.mjs';
export {
  signatureMessage, sha256, verifyReference, verifySignature,
  verifyProposal, verifyManifest, verifyRoot, acceptCatalogHead, acceptRevocationList,
} from './verify.mjs';

/** P2：独立可信 Origin 内的状态控制器；生产 trust-frame/Native 桥另行接入。 */
export { createRegistryTrust } from '../state/controller.mjs';
export { verifyRecoveryBaseline } from '../state/recovery.mjs';
export { REGISTRY_STATE_LIMITS } from '../state/state.mjs';
export { indexedDbRegistryStorage } from '../storage/indexeddb.mjs';

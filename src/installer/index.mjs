/** P3 商店侧纯粹浏览器/Node 安装器核心：零依赖，只消费 src/protocol 原语。 */
export {
  matchRevocation,
  highestExecutionTier,
  evaluateRuntimeRevocations,
} from './revocation.mjs';
export {
  parseInstallIntentUrl,
  createChallengeBroker,
} from './intent.mjs';
export {
  MAX_CLOSURE_PACKAGES,
  MAX_CLOSURE_DEPTH,
  findCatalogPageForId,
  resolveInstallClosure,
} from './closure.mjs';
export {
  summarizeClosurePermissions,
  computeGrantedPermissionsDigest,
  diffClosurePermissions,
} from './permissions.mjs';
export {
  createOperationApproval,
  executeManagedActivation,
  planUninstall,
} from './transaction.mjs';

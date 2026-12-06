/** weftale 静态扩展商店 v1 评审稿。线上的 JSON 约束与校验顺序见配套规范。 */
export type NonEmpty<T> = readonly [T, ...T[]];
export type Digest = `sha256:${string}`; // 64 位小写十六进制
export type Base64Url = string; // RFC 4648 URL 字母表，无填充
export type UTC = string; // YYYY-MM-DDTHH:mm:ssZ
export type StableId = string;
export type SemVer = string;
export type VersionRange = string; // 精确版本，或 >=下界 <上界
export type Environment = "browser" | "desktop";
export type UnitKind = "datapack" | "resourcepack" | "plugin" | "mod";
export type PackageKind = UnitKind | "bundle";
export type DailyAlgorithm = "ml-dsa-65";
export type RootAlgorithm = "slh-dsa-sha2-192s";
export type Algorithm = DailyAlgorithm | RootAlgorithm;

export interface Header<K extends string> {
  schema: 1;
  registry: "weftale.official";
  type: K;
}

/** JSON 对象的位置由摘要推导，bytes 为 HTTP 内容解码后的字节数。 */
export interface JsonRef {
  sha256: Digest;
  bytes: number;
}

export interface ZipRef extends JsonRef {
  url: `/v1/blobs/sha256/${string}.zip`;
  mediaType: "application/zip";
}

export interface PublicKey<A extends Algorithm = Algorithm> {
  keyId: Digest; // 原始公钥字节的 SHA-256，和宿主指纹同口径
  alg: A;
  publicKey: Base64Url;
}

export type Role = "root" | "publisher" | "release" | "catalog" | "revocation";
export interface Signature<R extends Role> {
  role: R;
  keyId: Digest;
  alg: R extends "root" ? RootAlgorithm : DailyAlgorithm;
  value: Base64Url;
}

/** v1 在线对象各自只有一个对应签名槽；提高阈值需要新的协议版本。 */
export interface OnlineRolePolicy {
  threshold: 1;
  keyIds: NonEmpty<Digest>;
}

export interface RootRolePolicy {
  threshold: number; // 正安全整数，不超过不同公钥数
  keyIds: NonEmpty<Digest>;
}

export interface RootBody extends Header<"root"> {
  version: number;
  issuedAt: UTC;
  expiresAt: UTC;
  keys: NonEmpty<PublicKey>;
  roles: {
    root: RootRolePolicy;
    release: OnlineRolePolicy;
    catalog: OnlineRolePolicy;
    revocation: OnlineRolePolicy;
  };
  retiredReleaseKeys: readonly {
    key: PublicKey<DailyAlgorithm>;
    accepted: JsonRef;
  }[];
  minCatalogSequence: number;
  minRevocationSequence: number;
  /**
   * 离线根批准的事故恢复：与新根、目录下限、吊销水位及规则基线一起原子接受。
   * 指向新根下签名、序号等于 minRevocationSequence 的基准吊销全集。
   * 同时清除旧目录缓存水位，以 minCatalogSequence 为新下限；正常换根不得重置。
   */
  recoveryRevocations?: JsonRef;
}

export interface Root {
  signed: RootBody;
  signatures: NonEmpty<Signature<"root">>;
}

export interface RetiredApprovals extends Header<"retired-approvals"> {
  keyId: Digest;
  manifestDigests: readonly Digest[];
}

/** 各单元由原生 pack.json 提取的权限和作用域，供预览与装载前复核。 */
export interface UnitPermissions {
  caps: readonly { name: string; optional: boolean }[];
  registers: readonly { slot: string; name: string; formats?: NonEmpty<string> }[];
  writes: {
    hooks: readonly { slot: string; phase: "before" | "after" | "replace" }[];
    intercepts: readonly string[];
    isolateProvides: readonly string[];
    invokes: readonly string[];
  };
  flagNamespaces: readonly string[];
  persistence: "none" | "closed" | "public" | null;
}

interface UnitBase {
  dir: string; // 独立单元取 "."，组合包取 pack.json 的 units 目录名
  id: StableId;
  version: SemVer;
  targets: readonly string[];
  archiveHash: Digest; // 宿主逐文件归档摘要
  permissions: UnitPermissions;
}

export type Unit = UnitBase & (
  | { kind: "datapack" | "resourcepack"; execution: "data"; ir: string }
  | { kind: "plugin"; execution: "isolated-codec"; entry: string }
  | {
      kind: "plugin" | "mod";
      execution: "trusted-realm";
      entry: string;
    }
);

export interface Dependency {
  id: StableId;
  range: VersionRange;
  version: SemVer;
  manifest: JsonRef; // 已发布、双签后的完整清单
  environments: NonEmpty<Environment>;
  optional: boolean;
}

export interface ManifestBody extends Header<"manifest"> {
  id: StableId;
  version: SemVer;
  kind: PackageKind;
  name: string;
  summary: string;
  category: string;
  tags: readonly string[];
  license: string;
  publisher: { name: string; key: PublicKey<DailyAlgorithm> };
  hostRange: VersionRange;
  environments: NonEmpty<Environment>;
  units: NonEmpty<Unit>;
  dependencies: readonly Dependency[];
  artifact: ZipRef;
  /** 开发者与商店共同签署的来源声明；宿主不得据此抓取或执行代码。 */
  source: CandidateSource;
}

/** PR 保留开发者签名。商店审核后在同一正文上追加 release 角色的签名。 */
export interface ReleaseProposal {
  signed: ManifestBody;
  signatures: readonly [Signature<"publisher">];
}

export interface Manifest {
  signed: ManifestBody;
  signatures: readonly [Signature<"publisher">, Signature<"release">];
}

interface SourceRevision {
  repository: string; // HTTPS 仓库地址
  commit: string; // 完整 Git 对象 ID
}

export type CandidateSource = SourceRevision & (
  | { mode: "prebuilt"; url: string }
  | { mode: "build"; recipeId: string; lockfileSha256: Digest }
);

export interface YankRequest {
  signed: Header<"yank"> & { id: StableId; versions: NonEmpty<SemVer>; reason: string };
  signatures: readonly [Signature<"publisher">];
}

export type Submission =
  | { action: "publish"; proposal: ReleaseProposal }
  | { action: "yank"; request: YankRequest };

export interface CatalogHead extends Header<"catalog-head"> {
  sequence: number;
  rootVersion: number;
  issuedAt: UTC;
  expiresAt: UTC;
  minRevocationSequence: number;
  index: JsonRef;
}

export interface SignedCatalogHead {
  signed: CatalogHead;
  signatures: readonly [Signature<"catalog">];
}

export interface CatalogCard {
  id: StableId;
  name: string;
  summary: string;
  kind: PackageKind;
  category: string;
  tags: readonly string[];
  environments: readonly Environment[];
  latestStable: SemVer | null;
  listed: boolean;
  detail: JsonRef;
}

export interface CatalogIndex extends Header<"catalog-index"> {
  listedCount: number;
  featured: readonly CatalogCard[];
  directory: JsonRef;
}

export interface CatalogDirectory extends Header<"catalog-directory"> {
  pages: readonly { firstId: StableId; lastId: StableId; page: JsonRef }[];
}

export interface CatalogPage extends Header<"catalog-page"> {
  items: NonEmpty<CatalogCard>;
}

export type ListingState =
  | { state: "listed" }
  | { state: "yanked"; reason: string };

export interface CatalogDetail extends Header<"catalog-detail"> {
  id: StableId;
  versions: NonEmpty<ListingState & {
    version: SemVer;
    environments: NonEmpty<Environment>;
    hostRange: VersionRange;
    manifest: JsonRef;
  }>;
}

/** WORM 版本占位，便于对账与确定失败重跑应复用哪份双签字节。 */
export interface VersionBinding extends Header<"version-binding"> {
  id: StableId;
  version: SemVer;
  proposalSha256: Digest;
  manifest: JsonRef;
  mergeCommit: string;
}

export interface UnitBinding extends Header<"unit-binding"> {
  id: StableId;
  version: SemVer;
  archiveHash: Digest;
  publisherKeyId: Digest;
}

export type RevocationSelector =
  | { kind: "id"; id: StableId }
  | { kind: "versions"; id: StableId; range: VersionRange }
  | { kind: "zip"; sha256: Digest }
  | { kind: "unit-hash"; archiveHash: Digest }
  | { kind: "key"; role: "publisher" | "release"; keyId: Digest };

export interface Revocation {
  ruleId: string;
  selector: RevocationSelector;
  reason: "malware" | "vulnerability" | "key-compromise" | "integrity";
  notice: string;
  issuedAt: UTC;
}

export interface RevocationList extends Header<"revocation-list"> {
  sequence: number;
  rootVersion: number;
  issuedAt: UTC;
  expiresAt: UTC;
  entries: readonly Revocation[];
}

export interface SignedRevocationList {
  signed: RevocationList;
  signatures: readonly [Signature<"revocation">];
}

/** URL 与可选窗口消息只传定位信息，不能代表本次安装授权。 */
export interface InstallIntent extends Header<"install-intent"> {
  id: StableId;
  version: SemVer;
  manifestSha256?: Digest;
}

/** 宿主生成的 128 位随机值，无填充 Base64url 编码为 22 字符。 */
export type RequestId = string;

export interface InstallChallengeMessage extends Header<"install-challenge"> {
  requestId: RequestId;
  challenge: Base64Url; // 独立的至少 128 位随机值；宿主本地记录 60 秒到期时间
}

/** 只能提交待确认意图，challenge 和请求 ID 不代表安装授权。 */
export interface InstallIntentMessage extends Header<"install-request"> {
  requestId: RequestId;
  challenge: Base64Url;
  intent: InstallIntent;
}

/** 向商店窗口返回的公开原因；宿主详细 guard 结果留在受信界面。 */
export type InstallFailureCode =
  | "INVALID_INTENT" | "UNSUPPORTED_ENV" | "CRYPTO_UNAVAILABLE"
  | "METADATA_EXPIRED" | "METADATA_ROLLBACK" | "HASH_MISMATCH"
  | "SIGNATURE_INVALID" | "REVOKED" | "PERMISSION_DENIED"
  | "TRUSTED_REALM_REQUIRED" | "DEPENDENCY_CONFLICT" | "STORAGE_FULL"
  | "NETWORK_ERROR" | "HOST_REJECTED" | "HOST_INTEGRATION_REQUIRED"
  | "ACTIVATION_DEFERRED";

export type InstallResultMessage = Header<"install-result"> & {
  requestId: RequestId;
} & (
  | { status: "awaiting-confirmation" | "installed" | "cancelled" }
  | { status: "failed"; code: InstallFailureCode }
);

export interface LockedRelease {
  id: StableId;
  version: SemVer;
  manifest: JsonRef;
  zipSha256: Digest;
  dependencies: readonly StableId[]; // 当前环境实际选择的直接依赖
}

/** 一次成功激活的本地回执，graph 是本次依赖闭包实际采用的精确版本。 */
export interface InstallReceipt {
  registry: "weftale.official";
  packageId: StableId;
  generation: number;
  environment: Environment;
  graph: NonEmpty<LockedRelease>;
  grantedPermissionsSha256: Digest;
  rootVersion: number;
  catalogSequence: number;
  revocationSequence: number;
}

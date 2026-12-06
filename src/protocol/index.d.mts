import type {
  Digest, JsonRef, ZipRef, Role, Algorithm, PublicKey, Signature,
  ManifestBody, Manifest, ReleaseProposal, Submission, Root, RetiredApprovals,
  SignedCatalogHead, SignedRevocationList, CatalogIndex, CatalogDirectory,
  CatalogPage, CatalogDetail, VersionBinding, UnitBinding, InstallIntent,
  InstallChallengeMessage, InstallIntentMessage, InstallResultMessage, InstallReceipt,
} from '../../spec/registry-v1.js';
export type * from '../../spec/registry-v1.js';

export class RegistryError extends Error {
  constructor(code: string, message: string, path?: string);
  readonly code: string;
  readonly path: string;
}
export type JSONValue = null | boolean | number | string | readonly JSONValue[] | { readonly [key: string]: JSONValue };
export interface JSONOptions {
  /** 只能收紧硬上限：8 MiB、64 层、200000 节点。 */
  maxBytes?: number;
  maxDepth?: number;
  maxNodes?: number;
}
export const JSON_LIMITS: Readonly<{ maxBytes: number; maxDepth: number; maxNodes: number }>;
export function parseStrictJSON(input: string | Uint8Array, options?: JSONOptions & { canonical?: boolean }): JSONValue;
export function canonicalize(input: unknown, options?: JSONOptions): string;
export function encodeBase64Url(input: Uint8Array): string;
export function decodeBase64Url(input: string, expectedBytes?: number): Uint8Array<ArrayBuffer>;

export interface ParsedVersion {
  readonly major: string;
  readonly minor: string;
  readonly patch: string;
  readonly prerelease: readonly string[];
}
export function parseVersion(input: string): ParsedVersion;
export function compareVersions(left: string, right: string): -1 | 0 | 1;
export function validateRange(input: string): string;
export function satisfiesRange(version: string, range: string): boolean;
export function isStableVersion(input: string): boolean;

export interface DocumentMap {
  manifest: Manifest;
  proposal: ReleaseProposal;
  submission: Submission;
  root: Root;
  'catalog-head': SignedCatalogHead;
  'revocation-list': SignedRevocationList;
  'catalog-index': CatalogIndex;
  'catalog-directory': CatalogDirectory;
  'catalog-page': CatalogPage;
  'catalog-detail': CatalogDetail;
  'retired-approvals': RetiredApprovals;
  'version-binding': VersionBinding;
  'unit-binding': UnitBinding;
  'install-intent': InstallIntent;
  'install-challenge': InstallChallengeMessage;
  'install-request': InstallIntentMessage;
  'install-result': InstallResultMessage;
  'install-receipt': InstallReceipt;
}
export type DocumentKind = keyof DocumentMap;
export const DOCUMENT_KINDS: readonly DocumentKind[];
/** 只验证结构并返回同一对象；不授予信任，也不冻结调用方对象。 */
export function validateDocument<K extends DocumentKind>(value: unknown, options: { kind: K }): DocumentMap[K];
export function validateDocument(value: unknown, options?: { kind?: DocumentKind }): DocumentMap[DocumentKind];

export type ByteInput = ArrayBuffer | ArrayBufferView;
export type DocumentInput<T> = T | string | ByteInput;
/** 映射类型保留 NonEmpty/双签元组，使已验证根可继续作为可信输入。 */
export type DeepReadonly<T> = T extends object ? { readonly [Key in keyof T]: DeepReadonly<T[Key]> } : T;
export interface CryptoOptions {
  subtle?: Pick<SubtleCrypto, 'digest' | 'importKey' | 'verify'>;
  /** 仅供可信宿主注入；原生 NotSupportedError 才会调用，必须严格返回 true。 */
  fallback?: (input: {
    algorithm: Algorithm;
    publicKey: Uint8Array<ArrayBuffer>;
    signature: Uint8Array<ArrayBuffer>;
    message: Uint8Array<ArrayBuffer>;
  }) => boolean | Promise<boolean>;
}
export interface Verification<T> {
  readonly document: DeepReadonly<T>;
  readonly sha256: Digest;
  readonly bytes: number;
}
export interface TrustedOptions extends CryptoOptions {
  /** 必须是预置锚或此前已接受的根，不能是网络直接取得的陌生自签根。 */
  trustedRoot: DocumentInput<Root>;
  now?: number;
}
export interface Watermark {
  readonly rootVersion: number;
  readonly sequence: number;
  readonly sha256: Digest;
}
export interface MetadataVerification<T> extends Verification<T> {
  /** 仅候选水位；调用方仍须在事务内重新比较并提交。 */
  readonly watermark: Watermark;
}
export function signatureMessage(role: Role, signed: unknown): Uint8Array<ArrayBuffer>;
export function sha256(input: ByteInput, options?: CryptoOptions): Promise<Digest>;
export function verifyReference(input: ByteInput, reference: JsonRef | ZipRef, options?: CryptoOptions & { maxBytes?: number }): Promise<Readonly<JsonRef>>;
export function verifySignature<R extends Role>(signed: unknown, signature: Signature<R>, key: PublicKey, options?: CryptoOptions): Promise<true>;
export function verifyProposal(input: DocumentInput<ReleaseProposal>, options?: CryptoOptions): Promise<Verification<ReleaseProposal>>;
export function verifyManifest(input: DocumentInput<Manifest>, options: TrustedOptions & { retiredApprovals?: readonly DocumentInput<RetiredApprovals>[] }): Promise<Verification<Manifest>>;
export function verifyRoot(input: DocumentInput<Root>, options: TrustedOptions & {
  /** 只供连续根链中间节点；最终当前根必须仍在有效期内。 */
  allowExpiredIntermediate?: boolean;
}): Promise<Verification<Root> & {
  readonly transition: 'anchor' | 'rotation';
  /** 连续换根遇到恢复引用时产生待恢复候选；同版本已接受锚不重复恢复。 */
  readonly recoveryRequired: boolean;
}>;
export function acceptCatalogHead(input: DocumentInput<SignedCatalogHead>, options: TrustedOptions & {
  previous?: DocumentInput<SignedCatalogHead>;
  minSequence?: number;
}): Promise<MetadataVerification<SignedCatalogHead>>;
export function acceptRevocationList(input: DocumentInput<SignedRevocationList>, options: TrustedOptions & {
  previous?: DocumentInput<SignedRevocationList>;
  minSequence?: number;
}): Promise<MetadataVerification<SignedRevocationList>>;

/** Registry 独立持久状态；摘要完整性不能替代受信存储边界。 */
export interface RegistryState {
  readonly format: 1;
  readonly registry: 'weftale.official';
  readonly revision: number;
  readonly clockHighWater: number;
  readonly root: Verification<Root>;
  readonly catalog: MetadataVerification<SignedCatalogHead> | null;
  readonly revocations: (MetadataVerification<SignedRevocationList> & { readonly recoveryOnly: boolean }) | null;
  readonly lastRecovery: Readonly<{
    rootVersion: number;
    rootSha256: Digest;
    baselineSha256: Digest;
  }> | null;
}
export interface RegistryStorage {
  load(): Promise<RegistryState | null>;
  /** 同一事务核对完整旧状态和 revision；冲突返回 false，存储故障拒绝。 */
  compareExchange(expected: RegistryState | null, next: RegistryState): Promise<boolean>;
}
export interface RegistryStatus {
  /** 仅元数据当前就绪；不代表 ZIP、依赖、权限或本次安装获准。 */
  readonly metadataReady: boolean;
  readonly reasons: readonly string[];
  readonly revision: number;
  readonly rootVersion: number;
  readonly observedAt: number;
  readonly clockHighWater: number;
}
export interface RegistryRootUpdate {
  readonly root: DocumentInput<Root>;
  readonly recoveryBaseline?: DocumentInput<SignedRevocationList>;
}
export interface RegistryTrust {
  /** 可能以 CAS 推进安全时钟及 revision；不更改角色水位。 */
  snapshot(): Promise<RegistryState>;
  /** 时钟回拨报告 CLOCK_ROLLBACK；损坏状态或存储故障仍拒绝。 */
  status(): Promise<RegistryStatus>;
  acceptCatalog(input: DocumentInput<SignedCatalogHead>): Promise<RegistryState>;
  acceptRevocations(input: DocumentInput<SignedRevocationList>): Promise<RegistryState>;
  /** 连续 1..32 个候选一次提交；恢复候选必须附其精确基线。 */
  acceptRoots(inputs: readonly RegistryRootUpdate[]): Promise<RegistryState>;
}
export const REGISTRY_STATE_LIMITS: Readonly<{
  maxBytes: number;
  maxAttempts: number;
  maxRoots: number;
  clockSkewMs: number;
}>;
export function createRegistryTrust(options: {
  storage: RegistryStorage;
  /** 只允许可信预置锚；空库不允许省略恢复锚对应的基线事务。 */
  anchor: DocumentInput<Root>;
  crypto?: CryptoOptions;
  now?: () => number;
}): RegistryTrust;
export function indexedDbRegistryStorage(options?: {
  indexedDB?: IDBFactory;
  databaseName?: string;
}): RegistryStorage;
/** 专用于根恢复：允许过期存档，不能作为当前在线新鲜性证明。 */
export function verifyRecoveryBaseline(
  input: DocumentInput<SignedRevocationList>,
  options: TrustedOptions,
): Promise<MetadataVerification<SignedRevocationList> & { readonly recoveryOnly: true }>;

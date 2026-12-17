import type {
  CryptoOptions, Digest, Environment, InstallChallengeMessage, InstallFailureCode,
  InstallIntent, InstallIntentMessage, InstallReceipt, InstallResultMessage, JsonRef,
  LockedRelease, Manifest, RetiredApprovals, Revocation, Root, SignedCatalogHead,
  SignedRevocationList, UnitPermissions, VersionRange,
} from '../protocol/index.mjs';

export function matchRevocation(manifest: Manifest, revocations?: readonly Revocation[]): Revocation[];
export function highestExecutionTier(manifest: Manifest): 'data' | 'isolated-codec' | 'trusted-realm';

export interface RuntimeRevocationReport {
  readonly affectedPackages: readonly {
    readonly packageId: string;
    readonly environment: Environment;
    readonly generation: number;
    readonly requiresCleanRestart: boolean;
    readonly matchedNodes: readonly {
      readonly id: string;
      readonly version: string;
      readonly executionTier: 'data' | 'isolated-codec' | 'trusted-realm';
      readonly rules: readonly Revocation[];
    }[];
  }[];
  readonly requiresCleanRestart: boolean;
}

export function evaluateRuntimeRevocations(input: {
  activeReceipts?: readonly InstallReceipt[];
  manifestsByKey: ReadonlyMap<string, Manifest> | Readonly<Record<string, Manifest>>;
  revocations?: readonly Revocation[];
}): RuntimeRevocationReport;

export function parseInstallIntentUrl(rawUrl: string): Readonly<InstallIntent>;

export interface ChallengeBroker {
  readonly allowedOrigin: string;
  issueChallenge(nowMs?: number): Readonly<InstallChallengeMessage>;
  verifyReply(
    rawMessage: unknown,
    context: { origin: string; sourceMatches: boolean; now?: number },
  ): Readonly<{ readonly requestId: string; readonly intent: Readonly<InstallIntent> }>;
  buildResultMessage(
    requestId: string,
    outcome:
      | { status: 'awaiting-confirmation' | 'installed' | 'cancelled' }
      | { status: 'failed'; code: InstallFailureCode },
  ): Readonly<InstallResultMessage>;
}

export function createChallengeBroker(options: {
  allowedOrigin: string;
  ttlMs?: number;
  randomBytes?: (len: number) => Uint8Array;
  now?: () => number;
}): Readonly<ChallengeBroker>;

export const MAX_CLOSURE_PACKAGES = 128;
export const MAX_CLOSURE_DEPTH = 16;

export function findCatalogPageForId(
  directory: { pages: readonly { firstId: string; lastId: string; page: JsonRef }[] },
  id: string,
): JsonRef | null;

export interface ResolvedNode {
  readonly id: string;
  readonly version: string;
  readonly manifestRef: JsonRef;
  readonly manifest: Manifest;
  readonly executionTier: 'data' | 'isolated-codec' | 'trusted-realm';
  readonly zipSha256: Digest;
  readonly zipBytes: number;
  readonly dependencies: readonly string[];
}

export interface InstallClosure {
  readonly packageId: string;
  readonly version: string;
  readonly environment: Environment;
  readonly hostVersion: string;
  readonly rootVersion: number;
  readonly catalogSequence: number;
  readonly revocationSequence: number;
  readonly requiresTrustedRealm: boolean;
  readonly loadOrder: readonly ResolvedNode[];
  readonly unloadOrder: readonly ResolvedNode[];
  readonly graph: readonly LockedRelease[];
  readonly manifestsById: Readonly<Record<string, Manifest>>;
  readonly droppedOptional: readonly { readonly id: string; readonly version: string; readonly reason: string; readonly ruleIds?: readonly string[] }[];
}

export function resolveInstallClosure(options: CryptoOptions & {
  target: InstallIntent;
  environment: Environment;
  hostVersion: string;
  trustedRoot: Root | string | ArrayBufferView;
  retiredApprovals?: readonly RetiredApprovals[];
  signedHead: SignedCatalogHead | string | ArrayBufferView;
  signedRevocationList: SignedRevocationList | string | ArrayBufferView;
  fetchObject: (ref: JsonRef, kind: string) => Promise<Uint8Array>;
  existingUnitOwners?: ReadonlyMap<string, string> | Readonly<Record<string, string>>;
  existingPackageSpecs?: ReadonlyMap<string, { version: string; manifestSha256: Digest }> | Readonly<Record<string, { version: string; manifestSha256: Digest }>>;
  now?: number;
}): Promise<Readonly<InstallClosure>>;

export interface ClosurePermissionSummary {
  readonly schema: 1;
  readonly requiresTrustedRealm: boolean;
  readonly packages: readonly {
    readonly id: string;
    readonly version: string;
    readonly publisherName: string;
    readonly publisherKeyId: Digest;
    readonly executionTier: 'data' | 'isolated-codec' | 'trusted-realm';
    readonly units: readonly {
      readonly id: string;
      readonly dir: string;
      readonly kind: string;
      readonly execution: string;
      readonly archiveHash: Digest;
      readonly permissions: UnitPermissions;
    }[];
  }[];
}

export function summarizeClosurePermissions(closure: InstallClosure): Readonly<ClosurePermissionSummary>;
export function computeGrantedPermissionsDigest(summary: ClosurePermissionSummary, options?: CryptoOptions): Promise<Digest>;
export function diffClosurePermissions(
  previousSummary: ClosurePermissionSummary | null | undefined,
  nextSummary: ClosurePermissionSummary,
): Readonly<{
  readonly hasEscalation: boolean;
  readonly addedPackages: readonly unknown[];
  readonly removedPackages: readonly unknown[];
  readonly tierEscalations: readonly unknown[];
  readonly publisherChanges: readonly unknown[];
  readonly unitChanges: readonly unknown[];
}>;

export interface OperationApproval {
  readonly operation: 'install' | 'update' | 'rollback' | 're-enable';
  readonly packageId: string;
  readonly version: string;
  readonly grantedPermissionsSha256: Digest;
  readonly securityGeneration: number;
  readonly trustedRealmApproved: boolean;
  readonly expiresAt: number;
  isConsumed(): boolean;
  consume(check: {
    operation: string;
    packageId: string;
    version: string;
    graph: readonly LockedRelease[];
    grantedPermissionsSha256: Digest;
    securityGeneration: number;
    now?: number;
  }): true;
}

export function createOperationApproval(options: {
  operation: 'install' | 'update' | 'rollback' | 're-enable';
  packageId: string;
  version: string;
  graph: readonly LockedRelease[];
  grantedPermissionsSha256: Digest;
  securityGeneration: number;
  trustedRealmApproved?: boolean;
  ttlMs?: number;
  now?: number;
}): Readonly<OperationApproval>;

export function executeManagedActivation(options: {
  operation: 'install' | 'update' | 'rollback' | 're-enable';
  closure: InstallClosure;
  grantedPermissionsSha256: Digest;
  approval: OperationApproval;
  existingReceipt?: InstallReceipt | null;
  securityGeneration: number;
  acquireExclusiveLock: () => Promise<{ release?: () => Promise<void> | void } | null>;
  stageAndVerifyZip: (node: LockedRelease | ResolvedNode) => Promise<Uint8Array>;
  kernelLoadManaged: (node: ResolvedNode | LockedRelease, bytes: Uint8Array) => Promise<{ outcome: string; code?: string; reason?: string }>;
  kernelUnload?: (node: LockedRelease | ResolvedNode) => Promise<void>;
  recheckSecurity: () => Promise<void> | void;
  commitPointer: (tx: {
    expectedGeneration: number;
    securityGeneration: number;
    receipt: InstallReceipt;
    previousReceipt: InstallReceipt | null;
  }) => Promise<void> | void;
  now?: () => number;
}): Promise<
  | Readonly<{ readonly status: 'installed'; readonly receipt: Readonly<InstallReceipt> }>
  | Readonly<{ readonly status: 'deferred'; readonly code: 'ACTIVATION_DEFERRED' }>
>;

export function planUninstall(options: {
  packageId: string;
  activeReceipts?: readonly InstallReceipt[];
  cascadeApproved?: boolean;
}): Readonly<{
  readonly removedRootIds: readonly string[];
  readonly blockedByRootIds: readonly string[];
  readonly unloadOrder: readonly LockedRelease[];
  readonly remainingReceipts: readonly InstallReceipt[];
  readonly reclaimableZipShas: readonly Digest[];
}>;

import {
  RegistryError,
  acceptCatalogHead,
  acceptRevocationList,
  parseStrictJSON,
  validateDocument,
  verifyReference,
} from '../../../src/protocol/index.mjs';
import { browserPqVerifyFallback } from '../lib/pq-fallback';

export type LiveTrustStatus =
  | 'checking'
  | 'verified'
  | 'crypto-unavailable'
  | 'offline'
  | 'expired'
  | 'invalid';

export interface LiveVerificationState {
  status: LiveTrustStatus;
  rootVersion: number;
  catalogSequence: number;
  revocationSequence: number;
  headExpiresAt?: string;
  headSha256?: string;
  listedCount?: number;
  directoryRef?: { sha256: string; bytes: number };
  revocationList?: any;
  errorCode?: string;
}

declare global {
  interface Window {
    __weftaleLiveState?: LiveVerificationState;
  }
}

function publishState(state: LiveVerificationState): void {
  window.__weftaleLiveState = state;
  window.dispatchEvent(new CustomEvent('weftale:live-verified', { detail: state }));
}

async function fetchSimpleBytes(url: string, cache: RequestCache): Promise<Uint8Array> {
  const res = await fetch(url, {
    mode: 'cors',
    credentials: 'omit',
    cache,
    redirect: 'error',
  });
  if (!res.ok) {
    throw new RegistryError('NETWORK_ERROR', `HTTP ${res.status} (${url})`);
  }
  return new Uint8Array(await res.arrayBuffer());
}

async function runLiveVerification(): Promise<void> {
  const bootEl = document.getElementById('shop-bootstrap');
  if (!bootEl?.textContent) return;

  const bootstrap = JSON.parse(bootEl.textContent);
  const baseState: LiveVerificationState = {
    status: 'checking',
    rootVersion: bootstrap.trustedRoot.signed.version,
    catalogSequence: bootstrap.buildCatalogSequence,
    revocationSequence: bootstrap.buildRevocationSequence,
    directoryRef: bootstrap.directoryRef,
    listedCount: bootstrap.indexListedCount,
  };
  publishState(baseState);

  let headBytes: Uint8Array;
  let revBytes: Uint8Array;
  try {
    [headBytes, revBytes] = await Promise.all([
      fetchSimpleBytes('/v1/head.json', 'no-cache'),
      fetchSimpleBytes('/v1/revocations.json', 'no-cache'),
    ]);
  } catch {
    const offlineState: LiveVerificationState = { ...baseState, status: 'offline', errorCode: 'NETWORK_ERROR' };
    publishState(offlineState);
    return;
  }

  try {
    const now = Date.now();
    const headAccepted = await acceptCatalogHead(headBytes, {
      trustedRoot: bootstrap.trustedRoot,
      minSequence: bootstrap.buildCatalogSequence,
      now,
      fallback: browserPqVerifyFallback,
    });
    const minRev = Math.max(
      bootstrap.buildRevocationSequence,
      headAccepted.document.signed.minRevocationSequence,
    );
    const revAccepted = await acceptRevocationList(revBytes, {
      trustedRoot: bootstrap.trustedRoot,
      minSequence: minRev,
      now,
      fallback: browserPqVerifyFallback,
    });

    const indexRef = headAccepted.document.signed.index;
    const indexHex = indexRef.sha256.slice(7);
    const indexBytes = await fetchSimpleBytes(`/v1/objects/sha256/${indexHex}.json`, 'force-cache');
    await verifyReference(indexBytes, indexRef);
    const indexDoc = parseStrictJSON(indexBytes, { canonical: true, maxBytes: 32 * 1024 });
    validateDocument(indexDoc, { kind: 'catalog-index' });

    const verifiedState: LiveVerificationState = {
      status: 'verified',
      rootVersion: headAccepted.document.signed.rootVersion,
      catalogSequence: headAccepted.document.signed.sequence,
      revocationSequence: revAccepted.document.signed.sequence,
      headExpiresAt: headAccepted.document.signed.expiresAt,
      headSha256: headAccepted.sha256,
      listedCount: indexDoc.listedCount,
      directoryRef: indexDoc.directory,
      revocationList: revAccepted.document.signed,
    };
    publishState(verifiedState);
  } catch (err) {
    const regErr = err instanceof RegistryError ? err : new RegistryError('INTERNAL_ERROR', String(err));
    const status: LiveTrustStatus =
      regErr.code === 'CRYPTO_UNAVAILABLE'
        ? 'crypto-unavailable'
        : regErr.code === 'METADATA_EXPIRED'
          ? 'expired'
          : regErr.code === 'NETWORK_ERROR'
            ? 'offline'
            : 'invalid';
    const failState: LiveVerificationState = {
      ...baseState,
      status,
      errorCode: regErr.code,
    };
    publishState(failState);
  }
}

void runLiveVerification();

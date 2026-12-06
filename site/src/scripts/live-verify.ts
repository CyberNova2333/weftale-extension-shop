import {
  RegistryError,
  acceptCatalogHead,
  acceptRevocationList,
  parseStrictJSON,
  validateDocument,
  verifyReference,
} from '../../../src/protocol/index.mjs';
import { MESSAGES, type Locale } from '../lib/i18n';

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

function updateDom(state: LiveVerificationState, locale: Locale): void {
  const t = MESSAGES[locale];
  const bar = document.getElementById('live-trust-bar');
  const textEl = document.getElementById('live-trust-text');

  if (bar) bar.setAttribute('data-trust-state', state.status);
  if (textEl) {
    if (state.status === 'verified') {
      textEl.textContent = t.trustBar.verified(
        state.rootVersion,
        state.catalogSequence,
        state.revocationSequence,
      );
    } else if (state.status === 'crypto-unavailable') {
      textEl.textContent = t.trustBar.cryptoUnavailable;
    } else if (state.status === 'offline') {
      textEl.textContent = t.trustBar.offline(state.catalogSequence, state.revocationSequence);
    } else if (state.status === 'expired') {
      textEl.textContent = t.trustBar.expired;
    } else if (state.status === 'invalid') {
      textEl.textContent = t.trustBar.invalid(state.errorCode ?? 'INVALID');
    } else {
      textEl.textContent = t.trustBar.checking;
    }
  }

  // Synchronize home verification plate if present
  const badge = document.getElementById('live-plate-badge');
  const rootEl = document.getElementById('live-plate-root');
  const catEl = document.getElementById('live-plate-cat');
  const revEl = document.getElementById('live-plate-rev');
  const expEl = document.getElementById('live-plate-exp');
  const countEl = document.getElementById('live-plate-count');
  const shaWellCode = document.querySelector<HTMLElement>('.audit-plate .digest-well code');
  const shaCopyBtn = document.querySelector<HTMLButtonElement>('.audit-plate [data-copy-value]');

  if (badge) {
    badge.className = 'badge';
    if (state.status === 'verified') {
      badge.classList.add('badge-success');
      badge.textContent = 'ML-DSA-65 OK';
    } else if (state.status === 'crypto-unavailable' || state.status === 'offline') {
      badge.classList.add('badge-warning');
      badge.textContent = state.status === 'crypto-unavailable' ? 'CRYPTO_UNAVAILABLE' : 'OFFLINE';
    } else if (state.status === 'expired' || state.status === 'invalid') {
      badge.classList.add('badge-danger');
      badge.textContent = state.errorCode ?? state.status.toUpperCase();
    } else {
      badge.classList.add('badge-accent');
      badge.textContent = 'SSG';
    }
  }

  if (rootEl) rootEl.textContent = `v${state.rootVersion}`;
  if (catEl) catEl.textContent = `#${state.catalogSequence}`;
  if (revEl) revEl.textContent = `#${state.revocationSequence}`;
  if (expEl && state.headExpiresAt) expEl.textContent = state.headExpiresAt;
  if (countEl && typeof state.listedCount === 'number') {
    countEl.textContent = String(state.listedCount);
  }
  if (state.headSha256 && shaWellCode && shaCopyBtn && document.getElementById('home-verify-plate-title')) {
    shaWellCode.textContent = state.headSha256;
    shaCopyBtn.dataset.copyValue = state.headSha256;
  }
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
  const locale: Locale = bootstrap.locale === 'en' ? 'en' : 'zh';
  const baseState: LiveVerificationState = {
    status: 'checking',
    rootVersion: bootstrap.trustedRoot.signed.version,
    catalogSequence: bootstrap.buildCatalogSequence,
    revocationSequence: bootstrap.buildRevocationSequence,
    directoryRef: bootstrap.directoryRef,
    listedCount: bootstrap.indexListedCount,
  };
  publishState(baseState);
  updateDom(baseState, locale);

  let headBytes: Uint8Array;
  let revBytes: Uint8Array;
  try {
    [headBytes, revBytes] = await Promise.all([
      fetchSimpleBytes('/v1/head.json', 'no-cache'),
      fetchSimpleBytes('/v1/revocations.json', 'no-cache'),
    ]);
  } catch {
    const offlineState: LiveVerificationState = { ...baseState, status: 'offline', errorCode: 'NETWORK_ERROR' };
    updateDom(offlineState, locale);
    publishState(offlineState);
    return;
  }

  try {
    const now = Date.now();
    const headAccepted = await acceptCatalogHead(headBytes, {
      trustedRoot: bootstrap.trustedRoot,
      minSequence: bootstrap.buildCatalogSequence,
      now,
    });
    const minRev = Math.max(
      bootstrap.buildRevocationSequence,
      headAccepted.document.signed.minRevocationSequence,
    );
    const revAccepted = await acceptRevocationList(revBytes, {
      trustedRoot: bootstrap.trustedRoot,
      minSequence: minRev,
      now,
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
    updateDom(verifiedState, locale);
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
    updateDom(failState, locale);
    publishState(failState);
  }
}

void runLiveVerification();

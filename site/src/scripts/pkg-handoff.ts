import {
  RegistryError,
  canonicalize,
  parseStrictJSON,
  validateDocument,
  verifyReference,
} from '../../../src/protocol/index.mjs';
import { MESSAGES, type Locale } from '../lib/i18n';
import {
  DEFAULT_WEB_HOST,
  HOST_STORAGE_KEY,
  buildDesktopDeepLink,
  buildWebInstallUrl,
  validateWebHostOrigin,
} from '../lib/handoff.mjs';
import { matchRevocation } from '../lib/revocation-match.mjs';
import { verifyDetailAgainstLiveCatalog } from '../lib/detail-verify.mjs';
import type { LiveVerificationState } from './live-verify';

interface DetailVersionRecord {
  version: string;
  state: 'listed' | 'yanked';
  yankedReason: string | null;
  environments: ('browser' | 'desktop')[];
  hostRange: string;
  manifestSha256: string;
  executionTier: string;
  downloadUrl: string;
  manifest: any;
  buildRevocations: any[];
}

interface DetailBootData {
  locale: Locale;
  id: string;
  repoSlug: string;
  defaultVersion: string;
  versions: DetailVersionRecord[];
}

function setAnchorState(el: HTMLAnchorElement | null, href: string | null): void {
  if (!el) return;
  if (href) {
    el.href = href;
    el.removeAttribute('aria-disabled');
    el.removeAttribute('tabindex');
  } else {
    el.removeAttribute('href');
    el.setAttribute('aria-disabled', 'true');
    el.setAttribute('tabindex', '-1');
  }
}

function updateWell(container: HTMLElement | null, value: string): void {
  if (!container) return;
  const code = container.querySelector('code');
  const btn = container.querySelector<HTMLButtonElement>('[data-copy-value]');
  if (code) code.textContent = value;
  if (btn) btn.dataset.copyValue = value;
}

function readSavedHost(): string {
  try {
    const saved = localStorage.getItem(HOST_STORAGE_KEY);
    if (saved) return validateWebHostOrigin(saved);
  } catch {
    // Fallback to default host
  }
  return DEFAULT_WEB_HOST;
}

function saveHost(origin: string): void {
  try {
    localStorage.setItem(HOST_STORAGE_KEY, origin);
  } catch {
    // Ignore storage restriction
  }
}

function initPkgHandoff(): void {
  const dataEl = document.getElementById('pkg-detail-data');
  if (!dataEl?.textContent) return;

  const data = JSON.parse(dataEl.textContent) as DetailBootData;
  const t = MESSAGES[data.locale];

  const versionSelect = document.getElementById('handoff-version-select') as HTMLSelectElement | null;
  const hostInput = document.getElementById('handoff-host-input') as HTMLInputElement | null;
  const hostSaveBtn = document.getElementById('handoff-host-save') as HTMLButtonElement | null;
  const hostResetBtn = document.getElementById('handoff-host-reset') as HTMLButtonElement | null;
  const hostFeedback = document.getElementById('handoff-host-feedback') as HTMLElement | null;
  const guardBanner = document.getElementById('handoff-guard-banner') as HTMLElement | null;

  const webBtn = document.getElementById('handoff-web-btn') as HTMLAnchorElement | null;
  const dlBtn = document.getElementById('handoff-download-btn') as HTMLAnchorElement | null;
  const desktopBtn = document.getElementById('handoff-desktop-btn') as HTMLAnchorElement | null;

  const revokedBanner = document.getElementById('detail-revoked-banner') as HTMLElement | null;
  const revokedDetails = document.getElementById('detail-revoked-details') as HTMLElement | null;
  const yankedBanner = document.getElementById('detail-yanked-banner') as HTMLElement | null;
  const yankedReasonEl = document.getElementById('detail-yanked-reason') as HTMLElement | null;
  const activeVerEl = document.getElementById('detail-active-ver') as HTMLElement | null;
  const hostRangeEl = document.getElementById('detail-host-range') as HTMLElement | null;
  const manifestWrap = document.getElementById('audit-manifest-sha-wrap');
  const zipWrap = document.getElementById('audit-zip-sha-wrap');
  const zipBytesEl = document.getElementById('audit-zip-bytes');

  if (!versionSelect || !hostInput || !guardBanner) return;

  let currentHost = readSavedHost();
  hostInput.value = currentHost;

  let liveState: LiveVerificationState | undefined = window.__weftaleLiveState;
  let checkedDirectorySha: string | null = null;
  let detailCheckSeq = 0;
  let detailCheckStatus: 'idle' | 'checking' | 'verified' | 'error' = 'idle';
  let detailVersionChecks = new Map<string, { matched: boolean; state?: 'listed' | 'yanked'; yankedReason?: string | null; reason?: string }>();
  let heldChallenge: {
    requestId: string;
    challenge: string;
    source: MessageEventSource;
    receivedAt: number;
  } | null = null;
  let hostFeedbackState: { kind: 'info' | 'danger'; text: string } | null = null;

  async function fetchVerifiedJson(ref: { sha256: string; bytes: number }, kind: string): Promise<any> {
    const hex = ref.sha256.slice(7);
    const res = await fetch(`/v1/objects/sha256/${hex}.json`, {
      mode: 'cors',
      credentials: 'omit',
      cache: 'force-cache',
      redirect: 'error',
    });
    if (!res.ok) {
      throw new RegistryError('NETWORK_ERROR', `HTTP ${res.status} fetching ${kind}`);
    }
    const bytes = new Uint8Array(await res.arrayBuffer());
    await verifyReference(bytes, ref);
    const doc = parseStrictJSON(bytes, { canonical: true, maxBytes: Math.max(ref.bytes, 1024) });
    validateDocument(doc, { kind });
    return doc;
  }

  function triggerDetailLiveCheck(): void {
    const dirRef = liveState?.status === 'verified' ? liveState.directoryRef : undefined;
    if (!dirRef?.sha256) {
      checkedDirectorySha = null;
      detailCheckStatus = 'idle';
      detailVersionChecks = new Map();
      return;
    }
    if (checkedDirectorySha === dirRef.sha256 && (detailCheckStatus === 'checking' || detailCheckStatus === 'verified')) {
      return;
    }
    checkedDirectorySha = dirRef.sha256;
    detailCheckStatus = 'checking';
    const seq = ++detailCheckSeq;
    void verifyDetailAgainstLiveCatalog({
      pkgId: data.id,
      versions: data.versions,
      directoryRef: dirRef,
      fetchVerifiedJson,
    }).then(
      res => {
        if (seq !== detailCheckSeq) return;
        detailVersionChecks = res.byVersion;
        for (const verRec of data.versions) {
          const check = res.byVersion.get(verRec.version);
          if (check?.matched && check.state) {
            verRec.state = check.state;
            verRec.yankedReason = check.yankedReason ?? null;
          }
        }
        detailCheckStatus = 'verified';
        refreshView();
      },
      () => {
        if (seq !== detailCheckSeq) return;
        detailCheckStatus = 'error';
        detailVersionChecks = new Map();
        refreshView();
      },
    );
  }

  function activeRevocationsFor(verRec: DetailVersionRecord): any[] {
    if (liveState?.status === 'verified' && Array.isArray(liveState.revocationList?.entries)) {
      return matchRevocation(verRec.manifest, liveState.revocationList.entries);
    }
    return verRec.buildRevocations ?? [];
  }

  function syncTimelineRows(selectedVersion: string): void {
    for (const verRec of data.versions) {
      const revs = activeRevocationsFor(verRec);
      const isRevoked = revs.length > 0;
      const isSelected = verRec.version === selectedVersion;
      const row = document.querySelector<HTMLElement>(`[data-version-row="${CSS.escape(verRec.version)}"]`);
      const badge = document.querySelector<HTMLElement>(`[data-version-badge="${CSS.escape(verRec.version)}"]`);
      const noteEl = document.querySelector<HTMLElement>(`[data-version-rev-note="${CSS.escape(verRec.version)}"]`);
      const selectBtn = document.querySelector<HTMLButtonElement>(`[data-select-version="${CSS.escape(verRec.version)}"]`);
      const opt = versionSelect?.querySelector<HTMLOptionElement>(`option[value="${CSS.escape(verRec.version)}"]`);

      if (row) {
        row.classList.toggle('is-selected', isSelected);
      }
      if (selectBtn) {
        selectBtn.textContent = isSelected ? t.detail.selectedVersionBtn : t.detail.selectVersionBtn;
        selectBtn.disabled = isSelected;
      }
      if (badge) {
        badge.className = isRevoked
          ? 'badge badge-danger'
          : verRec.state === 'yanked'
            ? 'badge badge-warning'
            : 'badge badge-success';
        badge.textContent = isRevoked
          ? t.detail.revokedVersion
          : verRec.state === 'yanked'
            ? t.detail.yankedVersion
            : t.detail.listedVersion;
      }
      if (opt) {
        const statusText = isRevoked
          ? t.detail.revokedVersion
          : verRec.state === 'yanked'
            ? t.detail.yankedVersion
            : t.detail.listedVersion;
        opt.textContent = `v${verRec.version} (${statusText})`;
      }
      if (noteEl) {
        noteEl.hidden = !isRevoked;
        if (isRevoked) {
          noteEl.replaceChildren(
            ...revs.map(r => {
              const row = document.createElement('div');
              const code = document.createElement('code');
              code.textContent = r.ruleId;
              const reasonText =
                (t.revocationReasons as Record<string, string>)[r.reason] ?? r.reason;
              row.appendChild(code);
              row.appendChild(document.createTextNode(` · ${reasonText} — ${r.notice}`));
              return row;
            }),
          );
        }
      }
    }
  }

  function refreshView(): void {
    const selectedVer = versionSelect!.value;
    syncTimelineRows(selectedVer);

    const verRec = data.versions.find(v => v.version === selectedVer) ?? data.versions[0];
    if (!verRec) return;

    if (activeVerEl) activeVerEl.textContent = verRec.version;
    if (hostRangeEl) hostRangeEl.textContent = verRec.hostRange;
    updateWell(manifestWrap, verRec.manifestSha256);
    updateWell(zipWrap, verRec.manifest.signed.artifact.sha256);
    if (zipBytesEl) zipBytesEl.textContent = `${verRec.manifest.signed.artifact.bytes} bytes`;

    const revs = activeRevocationsFor(verRec);
    const isRevoked = revs.length > 0;
    const isVerifiedLive = liveState?.status === 'verified';
    const isBlockedHard = liveState?.status === 'expired' || liveState?.status === 'invalid';
    const detailCheck = detailVersionChecks.get(verRec.version);
    const isDetailMismatch =
      isVerifiedLive &&
      (detailCheckStatus === 'error' || (detailCheckStatus === 'verified' && detailCheck?.matched !== true));
    const isDetailReady = !isVerifiedLive || (detailCheckStatus === 'verified' && detailCheck?.matched === true);

    if (revokedBanner && revokedDetails) {
      revokedBanner.hidden = !isRevoked;
      if (isRevoked) {
        revokedDetails.replaceChildren(
          ...revs.map(r => {
            const div = document.createElement('div');
            const code = document.createElement('code');
            code.textContent = r.ruleId;
            const reasonText =
              (t.revocationReasons as Record<string, string>)[r.reason] ?? r.reason;
            div.appendChild(code);
            div.appendChild(document.createTextNode(` · ${reasonText} — ${r.notice}`));
            return div;
          }),
        );
      }
    }

    if (yankedBanner && yankedReasonEl) {
      yankedBanner.hidden = verRec.state !== 'yanked';
      yankedReasonEl.textContent = verRec.yankedReason ?? '';
    }

    const supportsBrowser = verRec.environments.includes('browser');
    const supportsDesktop = verRec.environments.includes('desktop');

    if (isRevoked) {
      guardBanner!.className = 'alert-box alert-danger';
      guardBanner!.hidden = false;
      guardBanner!.textContent = t.detail.revokedDisableReason;
      setAnchorState(webBtn, null);
      setAnchorState(dlBtn, null);
      setAnchorState(desktopBtn, null);
      return;
    }

    if (isBlockedHard || isDetailMismatch) {
      guardBanner!.className = 'alert-box alert-danger';
      guardBanner!.hidden = false;
      guardBanner!.textContent = isDetailMismatch ? t.detail.liveMismatchReason : t.detail.unverifiedDisableReason;
      setAnchorState(webBtn, null);
      setAnchorState(dlBtn, null);
      setAnchorState(desktopBtn, null);
      return;
    }

    if (!isVerifiedLive || !isDetailReady) {
      guardBanner!.className = 'alert-box alert-warning';
      guardBanner!.hidden = false;
      guardBanner!.textContent = t.detail.unverifiedDisableReason;
      setAnchorState(webBtn, null);
      setAnchorState(desktopBtn, null);
      setAnchorState(dlBtn, verRec.downloadUrl);
      return;
    }

    const intent = {
      id: data.id,
      version: verRec.version,
      manifestSha256: verRec.manifestSha256,
    };

    if (!supportsBrowser) {
      guardBanner!.className = 'alert-box alert-warning';
      guardBanner!.hidden = false;
      guardBanner!.textContent = t.detail.desktopOnlyNotice;
      setAnchorState(webBtn, null);
    } else {
      setAnchorState(webBtn, buildWebInstallUrl(currentHost, intent));
      if (verRec.state === 'yanked') {
        guardBanner!.className = 'alert-box alert-warning';
        guardBanner!.hidden = false;
        guardBanner!.textContent = t.detail.yankedNotice;
      } else {
        guardBanner!.hidden = true;
      }
    }

    setAnchorState(dlBtn, verRec.downloadUrl);
    setAnchorState(desktopBtn, supportsDesktop ? buildDesktopDeepLink(intent) : null);
  }

  versionSelect.addEventListener('change', refreshView);

  for (const btn of document.querySelectorAll<HTMLButtonElement>('[data-select-version]')) {
    btn.addEventListener('click', () => {
      const target = btn.dataset.selectVersion;
      if (!target) return;
      versionSelect.value = target;
      refreshView();
    });
  }

  const tabs = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-detail-tab]'));
  const panels = Array.from(document.querySelectorAll<HTMLElement>('[data-detail-panel]'));
  function activateTab(targetId: string): void {
    for (const tab of tabs) {
      const active = tab.dataset.detailTab === targetId;
      tab.setAttribute('aria-selected', String(active));
    }
    for (const panel of panels) {
      panel.hidden = panel.dataset.detailPanel !== targetId;
    }
  }
  if (tabs.length > 0 && panels.length > 0) {
    activateTab('overview');
    for (const tab of tabs) {
      tab.addEventListener('click', () => {
        if (tab.dataset.detailTab) activateTab(tab.dataset.detailTab);
      });
    }
  }

  hostSaveBtn?.addEventListener('click', () => {
    try {
      const origin = validateWebHostOrigin(hostInput.value);
      currentHost = origin;
      hostInput.value = origin;
      saveHost(origin);
      if (hostFeedback) {
        hostFeedback.hidden = false;
        hostFeedback.textContent = t.detail.hostSavedMsg;
      }
      refreshView();
    } catch {
      if (hostFeedback) {
        hostFeedback.hidden = false;
        hostFeedback.textContent = t.detail.hostErrorInvalid;
      }
    }
  });

  hostResetBtn?.addEventListener('click', () => {
    currentHost = DEFAULT_WEB_HOST;
    hostInput.value = DEFAULT_WEB_HOST;
    saveHost(DEFAULT_WEB_HOST);
    if (hostFeedback) {
      hostFeedback.hidden = false;
      hostFeedback.textContent = t.detail.hostSavedMsg;
    }
    refreshView();
  });

  window.addEventListener('weftale:live-verified', (event: Event) => {
    liveState = (event as CustomEvent).detail as LiveVerificationState;
    triggerDetailLiveCheck();
    refreshView();
  });

  // 支持嵌入/弹窗版 Weftale 宿主的单次 128 位 challenge postMessage 交接
  window.addEventListener('message', (event: MessageEvent) => {
    if (event.origin !== currentHost) return;
    if (!event.source || event.source === window) return;
    if (event.source !== window.opener && event.source !== window.parent) return;

    let msg: any;
    try {
      msg = parseStrictJSON(canonicalize(event.data), { canonical: true, maxBytes: 16 * 1024 });
    } catch {
      return;
    }

    if (msg?.type === 'install-challenge') {
      try {
        const ch = validateDocument(msg, { kind: 'install-challenge' });
        heldChallenge = {
          requestId: ch.requestId,
          challenge: ch.challenge,
          source: event.source,
          receivedAt: Date.now(),
        };
      } catch {
        // 忽略格式不合规的 challenge
      }
      return;
    }

    if (msg?.type === 'install-result') {
      try {
        const res = validateDocument(msg, { kind: 'install-result' });
        if (res.status === 'awaiting-confirmation') {
          hostFeedbackState = { kind: 'info', text: t.detail.challengeAwaiting };
        } else if (res.status === 'installed') {
          hostFeedbackState = { kind: 'info', text: t.detail.challengeInstalled };
        } else if (res.status === 'cancelled') {
          hostFeedbackState = { kind: 'info', text: t.detail.challengeCancelled };
        } else if (res.status === 'failed') {
          hostFeedbackState = { kind: 'danger', text: t.detail.challengeFailed(res.code) };
        }
        if (hostFeedback && hostFeedbackState) {
          hostFeedback.hidden = false;
          hostFeedback.textContent = hostFeedbackState.text;
        }
      } catch {
        // 忽略非法回执消息
      }
    }
  });

  webBtn?.addEventListener('click', (event: MouseEvent) => {
    if (!heldChallenge) return;
    if (Date.now() - heldChallenge.receivedAt >= 60_000) {
      heldChallenge = null;
      return;
    }
    const verRec = data.versions.find(v => v.version === versionSelect.value) ?? data.versions[0];
    if (!verRec) return;
    const revs = activeRevocationsFor(verRec);
    const detailCheck = detailVersionChecks.get(verRec.version);
    if (
      liveState?.status !== 'verified' ||
      detailCheckStatus !== 'verified' ||
      detailCheck?.matched !== true ||
      revs.length > 0 ||
      !verRec.environments.includes('browser')
    ) {
      event.preventDefault();
      return;
    }

    event.preventDefault();
    const challengeSnapshot = heldChallenge;
    heldChallenge = null;

    const reqMsg = validateDocument(
      {
        schema: 1,
        registry: 'weftale.official',
        type: 'install-request',
        requestId: challengeSnapshot.requestId,
        challenge: challengeSnapshot.challenge,
        intent: {
          schema: 1,
          registry: 'weftale.official',
          type: 'install-intent',
          id: data.id,
          version: verRec.version,
          manifestSha256: verRec.manifestSha256,
        },
      },
      { kind: 'install-request' },
    );

    (challengeSnapshot.source as Window).postMessage(reqMsg, currentHost);
    if (hostFeedback) {
      hostFeedback.hidden = false;
      hostFeedback.textContent = t.detail.challengeAwaiting;
    }
  });

  triggerDetailLiveCheck();
  refreshView();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initPkgHandoff, { once: true });
} else {
  initPkgHandoff();
}

import {
  RegistryError,
  canonicalize,
  parseStrictJSON,
  validateDocument,
  verifyProposal,
  verifySignature,
} from '../../../src/protocol/index.mjs';
import {
  DEFAULT_SHOP_REPO,
  buildGitHubWebNewFileUrl,
  deriveSubmissionTarget,
} from '../../../src/cli/submission-path.mjs';
import { MESSAGES, type Locale } from '../lib/i18n';
import { browserPqVerifyFallback } from '../lib/pq-fallback';
import { highestExecutionTier } from '../lib/revocation-match.mjs';
import { bindCopyButtons } from './theme-controls';

interface PublishPolicyData {
  locale: Locale;
  repoSlug?: string;
  limits: {
    zip: {
      browserMaxZipBytes: number;
      desktopMaxZipBytes: number;
    };
    closure: {
      maxPackages: number;
    };
    reservedNamespaces: string[];
    reservedRootPluginIds: string[];
    reservedFlagNamespaces: string[];
  };
  categories: string[];
}

interface DiagItem {
  ok: boolean;
  label: string;
  detail: string;
}

async function computeSha256Hex(text: string): Promise<string | undefined> {
  try {
    const subtle = globalThis.crypto?.subtle;
    if (!subtle) return undefined;
    const digest = await subtle.digest('SHA-256', new TextEncoder().encode(text));
    return Array.from(new Uint8Array(digest))
      .map(b => b.toString(16).padStart(2, '0'))
      .join('');
  } catch {
    return undefined;
  }
}

function addDiag(listEl: HTMLElement, item: DiagItem): void {
  const li = document.createElement('li');
  li.className = 'diag-item';
  const head = document.createElement('div');
  const badge = document.createElement('span');
  badge.className = item.ok ? 'badge badge-success' : 'badge badge-danger';
  badge.textContent = item.ok ? 'PASS' : 'FAIL';
  const title = document.createElement('strong');
  title.textContent = ` ${item.label}`;
  head.append(badge, title);

  const detail = document.createElement('span');
  detail.className = 'mono';
  detail.textContent = item.detail;
  li.append(head, detail);
  listEl.appendChild(li);
}

function initPublishValidator(): void {
  const dataEl = document.getElementById('publish-policy-data');
  if (!dataEl?.textContent) return;

  const policy = JSON.parse(dataEl.textContent) as PublishPolicyData;
  const repoSlug = policy.repoSlug || DEFAULT_SHOP_REPO;
  const t = MESSAGES[policy.locale];

  const dropzone = document.getElementById('publish-dropzone');
  const fileInput = document.getElementById('publish-file-input') as HTMLInputElement | null;
  const textarea = document.getElementById('publish-json-input') as HTMLTextAreaElement | null;
  const validateBtn = document.getElementById('publish-validate-btn') as HTMLButtonElement | null;
  const clearBtn = document.getElementById('publish-clear-btn') as HTMLButtonElement | null;
  const statusBadge = document.getElementById('publish-status-badge');
  const resultBox = document.getElementById('publish-result-box');
  const resultTitle = document.getElementById('publish-result-title');
  const diagList = document.getElementById('publish-diagnostics');

  const submitPanel = document.getElementById('publish-submit-panel') as HTMLElement | null;
  const submitPathCode = document.getElementById('publish-submit-path-code') as HTMLElement | null;
  const submitCryptoWarn = document.getElementById('publish-submit-crypto-warn') as HTMLElement | null;
  const copyCanonicalBtn = document.getElementById('publish-copy-canonical-btn') as HTMLButtonElement | null;
  const githubNewLink = document.getElementById('publish-github-new-link') as HTMLAnchorElement | null;
  const submitCliCode = document.getElementById('publish-submit-cli-code') as HTMLElement | null;
  const submitCliCopyBtn = document.getElementById('publish-submit-cli-copy') as HTMLButtonElement | null;

  if (!textarea || !validateBtn || !resultBox || !resultTitle || !diagList || !statusBadge) return;

  function hideSubmitPanel(): void {
    if (!submitPanel) return;
    submitPanel.hidden = true;
    if (submitPathCode) submitPathCode.textContent = '';
    if (submitCryptoWarn) submitCryptoWarn.hidden = true;
    if (copyCanonicalBtn) {
      copyCanonicalBtn.dataset.copyValue = '';
      copyCanonicalBtn.textContent = t.publish.copyCanonicalBtn;
    }
    if (githubNewLink) githubNewLink.href = '#';
    if (submitCliCopyBtn) submitCliCopyBtn.dataset.copyValue = '';
  }

  async function showSubmitPanel(submissionObj: any, cryptoUnavailable: boolean): Promise<void> {
    if (!submitPanel) return;
    try {
      validateDocument(submissionObj, { kind: 'submission' });
      const canonJson = canonicalize(submissionObj);
      const hashHex = await computeSha256Hex(canonJson);
      const target = deriveSubmissionTarget(submissionObj, { hashHex });
      const ghUrl = buildGitHubWebNewFileUrl(repoSlug, target.targetPath);
      const cliCmd = `node ./weftale-shop.mjs submit ./${target.requestId}.json --repo ${repoSlug}`;

      if (submitPathCode) submitPathCode.textContent = target.targetPath;
      if (submitCryptoWarn) submitCryptoWarn.hidden = !cryptoUnavailable;
      if (copyCanonicalBtn) {
        copyCanonicalBtn.dataset.copyValue = canonJson;
        copyCanonicalBtn.textContent = t.publish.copyCanonicalBtn;
      }
      if (githubNewLink) githubNewLink.href = ghUrl;
      if (submitCliCode) submitCliCode.textContent = cliCmd;
      if (submitCliCopyBtn) submitCliCopyBtn.dataset.copyValue = cliCmd;

      submitPanel.hidden = false;
      bindCopyButtons(submitPanel);
    } catch {
      hideSubmitPanel();
    }
  }

  async function runValidation(): Promise<void> {
    const raw = textarea!.value.trim();
    diagList!.replaceChildren();
    resultBox!.hidden = false;
    hideSubmitPanel();

    if (!raw) {
      resultBox!.className = 'alert-box alert-warning';
      resultTitle!.textContent = t.publish.resultFailTitle;
      statusBadge!.className = 'badge badge-danger';
      statusBadge!.textContent = 'EMPTY_INPUT';
      addDiag(diagList!, { ok: false, label: t.publish.checkCanonical, detail: 'Empty JSON input' });
      return;
    }

    const items: DiagItem[] = [];
    let allOk = true;
    let parsed: any;

    try {
      parsed = parseStrictJSON(raw, { canonical: false, maxBytes: 8 * 1024 * 1024 });
      const canon = canonicalize(parsed);
      items.push({
        ok: true,
        label: t.publish.checkCanonical,
        detail: `${new TextEncoder().encode(canon).length} bytes canonical JSON`,
      });
    } catch (err) {
      allOk = false;
      const code = err instanceof RegistryError ? err.code : 'INVALID_JSON';
      items.push({
        ok: false,
        label: t.publish.checkCanonical,
        detail: `${code}: ${err instanceof Error ? err.message : String(err)}`,
      });
      renderOutcome(false, items, code);
      return;
    }

    // Support both Submission ({ action: 'publish' | 'yank', ... }) and bare ReleaseProposal / YankRequest
    let mode: 'publish' | 'yank' = 'publish';
    let proposalOrYank: any = parsed;

    if (parsed && typeof parsed === 'object' && typeof parsed.action === 'string') {
      if (parsed.action === 'publish' && parsed.proposal) {
        mode = 'publish';
        proposalOrYank = parsed.proposal;
      } else if (parsed.action === 'yank' && parsed.request) {
        mode = 'yank';
        proposalOrYank = parsed.request;
      } else {
        allOk = false;
        items.push({
          ok: false,
          label: t.publish.checkSchema,
          detail: 'INVALID_SUBMISSION: Unsupported submission action',
        });
        renderOutcome(false, items, 'INVALID_SUBMISSION');
        return;
      }
    } else if (parsed?.signed?.type === 'yank') {
      mode = 'yank';
    }

    try {
      if (mode === 'publish') {
        validateDocument(proposalOrYank, { kind: 'proposal' });
        items.push({
          ok: true,
          label: t.publish.checkSchema,
          detail: `${proposalOrYank.signed.id}@${proposalOrYank.signed.version} (${proposalOrYank.signed.kind}, tier=${highestExecutionTier(proposalOrYank)})`,
        });
      } else {
        validateDocument({ action: 'yank', request: proposalOrYank }, { kind: 'submission' });
        items.push({
          ok: true,
          label: t.publish.checkSchema,
          detail: `yank ${proposalOrYank.signed.id} [${proposalOrYank.signed.versions.join(', ')}]`,
        });
      }
    } catch (err) {
      allOk = false;
      const code = err instanceof RegistryError ? err.code : 'SCHEMA_INVALID';
      items.push({
        ok: false,
        label: t.publish.checkSchema,
        detail: `${code}: ${err instanceof Error ? err.message : String(err)}`,
      });
      renderOutcome(false, items, code);
      return;
    }

    let summaryBadge = 'VERIFIED';
    let policyPassed = true;
    let cryptoUnavailableOnly = false;

    if (mode === 'publish') {
      let sigErrorCode: string | null = null;
      try {
        const proof = await verifyProposal(proposalOrYank, { fallback: browserPqVerifyFallback });
        items.push({
          ok: true,
          label: t.publish.checkSignature,
          detail: `ML-DSA-65 OK · proposalSha256=${proof.sha256} · keyId=${proposalOrYank.signed.publisher.key.keyId.slice(0, 24)}…`,
        });
      } catch (err) {
        allOk = false;
        const code = err instanceof RegistryError ? err.code : 'SIGNATURE_INVALID';
        sigErrorCode = code;
        items.push({
          ok: false,
          label: t.publish.checkSignature,
          detail: `${code}: ${err instanceof Error ? err.message : String(err)}`,
        });
      }

      // Admission policy checks
      const body = proposalOrYank.signed;
      const policyIssues: string[] = [];
      const ns = String(body.id).split('.')[0];
      if (policy.limits.reservedNamespaces.includes(ns)) {
        policyIssues.push(`Reserved namespace: ${ns}`);
      }
      if (policy.limits.reservedRootPluginIds.includes(ns)) {
        policyIssues.push(`Reserved RPM root plugin namespace: ${ns}`);
      }
      if (!policy.categories.includes(body.category)) {
        policyIssues.push(`Unknown category: ${body.category}`);
      }
      const maxZip = body.environments.includes('browser')
        ? policy.limits.zip.browserMaxZipBytes
        : policy.limits.zip.desktopMaxZipBytes;
      if (body.artifact.bytes > maxZip) {
        policyIssues.push(`Archive size ${body.artifact.bytes} exceeds budget ${maxZip}`);
      }
      for (const u of body.units ?? []) {
        for (const fns of u.permissions?.flagNamespaces ?? []) {
          if (policy.limits.reservedFlagNamespaces.includes(fns)) {
            policyIssues.push(`Reserved flagNamespace: ${fns}`);
          }
        }
      }

      if (policyIssues.length > 0) {
        allOk = false;
        policyPassed = false;
        summaryBadge = 'BLOCKED';
        items.push({
          ok: false,
          label: t.publish.checkPolicy,
          detail: policyIssues.join('; '),
        });
      } else {
        if (!allOk) {
          summaryBadge = sigErrorCode === 'CRYPTO_UNAVAILABLE' ? 'CRYPTO_UNAVAILABLE' : 'BLOCKED';
          cryptoUnavailableOnly = sigErrorCode === 'CRYPTO_UNAVAILABLE';
        }
        items.push({
          ok: true,
          label: t.publish.checkPolicy,
          detail: `category=${body.category}, bytes=${body.artifact.bytes}/${maxZip}`,
        });
      }
    } else {
      // Check Yank signature structural consistency
      try {
        const sig = proposalOrYank.signatures[0];
        if (sig.alg !== 'ml-dsa-65' || sig.role !== 'publisher') {
          throw new RegistryError('SIGNATURE_INVALID', 'Yank signature must use ML-DSA-65 publisher role');
        }
        items.push({
          ok: true,
          label: t.publish.checkSignature,
          detail: `${t.publish.sigSkippedForYankNote} (keyId=${sig.keyId.slice(0, 24)}…)`,
        });
      } catch (err) {
        allOk = false;
        policyPassed = false;
        summaryBadge = 'BLOCKED';
        const code = err instanceof RegistryError ? err.code : 'SIGNATURE_INVALID';
        items.push({ ok: false, label: t.publish.checkSignature, detail: `${code}: ${String(err)}` });
      }
      void verifySignature;
    }

    renderOutcome(allOk, items, allOk ? 'VERIFIED' : summaryBadge);

    if (policyPassed && (allOk || cryptoUnavailableOnly)) {
      const canonicalSubmission =
        mode === 'publish'
          ? (typeof parsed.action === 'string' ? parsed : { action: 'publish', proposal: proposalOrYank })
          : (typeof parsed.action === 'string' ? parsed : { action: 'yank', request: proposalOrYank });
      await showSubmitPanel(canonicalSubmission, cryptoUnavailableOnly);
    }
  }

  function renderOutcome(ok: boolean, items: DiagItem[], badgeLabel: string): void {
    resultBox!.className = ok ? 'alert-box alert-success' : 'alert-box alert-danger';
    resultTitle!.textContent = ok ? t.publish.resultPassTitle : t.publish.resultFailTitle;
    statusBadge!.className = ok ? 'badge badge-success' : 'badge badge-danger';
    statusBadge!.textContent = badgeLabel;
    for (const item of items) addDiag(diagList!, item);
  }

  validateBtn.addEventListener('click', () => {
    void runValidation();
  });

  clearBtn?.addEventListener('click', () => {
    textarea.value = '';
    diagList.replaceChildren();
    resultBox.hidden = true;
    hideSubmitPanel();
    statusBadge.className = 'badge';
    statusBadge.textContent = t.publish.resultIdle;
  });

  fileInput?.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    textarea.value = await file.text();
    await runValidation();
  });

  if (dropzone) {
    dropzone.addEventListener('dragover', (event) => {
      event.preventDefault();
      dropzone.classList.add('is-dragover');
    });
    dropzone.addEventListener('dragleave', () => {
      dropzone.classList.remove('is-dragover');
    });
    dropzone.addEventListener('drop', async (event) => {
      event.preventDefault();
      dropzone.classList.remove('is-dragover');
      const file = event.dataTransfer?.files?.[0];
      if (!file) return;
      textarea.value = await file.text();
      await runValidation();
    });
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initPublishValidator, { once: true });
} else {
  initPublishValidator();
}

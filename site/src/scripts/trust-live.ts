import { MESSAGES, type Locale } from '../lib/i18n';
import type { LiveVerificationState } from './live-verify';

function formatSelector(sel: any): string {
  if (!sel) return '-';
  if (sel.kind === 'id') return `id = ${sel.id}`;
  if (sel.kind === 'versions') return `versions = ${sel.id} (${sel.range})`;
  if (sel.kind === 'zip') return `zip = ${sel.sha256}`;
  if (sel.kind === 'unit-hash') return `unit-hash = ${sel.archiveHash}`;
  if (sel.kind === 'key') return `key (${sel.role}) = ${sel.keyId}`;
  return JSON.stringify(sel);
}

function initTrustLive(): void {
  const dataEl = document.getElementById('trust-page-data');
  const tbody = document.getElementById('trust-revocations-body');
  const badge = document.getElementById('trust-rev-seq-badge');
  if (!dataEl?.textContent || !tbody) return;

  const data = JSON.parse(dataEl.textContent) as {
    locale: Locale;
    revocationReasons: Record<string, string>;
  };
  const t = MESSAGES[data.locale];

  function applyState(state?: LiveVerificationState): void {
    if (!state || state.status !== 'verified' || !state.revocationList) return;
    if (badge) badge.textContent = `#${state.revocationList.sequence}`;

    const entries = state.revocationList.entries ?? [];
    if (entries.length === 0) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 5;
      td.textContent = t.trust.revocationsEmpty;
      tr.appendChild(td);
      tbody!.replaceChildren(tr);
      return;
    }

    const rows = entries.map((rule: any) => {
      const tr = document.createElement('tr');

      const tdId = document.createElement('td');
      tdId.className = 'mono';
      tdId.textContent = rule.ruleId;

      const tdReason = document.createElement('td');
      const rBadge = document.createElement('span');
      rBadge.className = 'badge badge-danger';
      rBadge.textContent = data.revocationReasons[rule.reason] ?? rule.reason;
      tdReason.appendChild(rBadge);

      const tdSel = document.createElement('td');
      tdSel.className = 'mono';
      tdSel.textContent = formatSelector(rule.selector);

      const tdNotice = document.createElement('td');
      tdNotice.textContent = rule.notice;

      const tdIssued = document.createElement('td');
      tdIssued.className = 'mono';
      tdIssued.textContent = rule.issuedAt;

      tr.append(tdId, tdReason, tdSel, tdNotice, tdIssued);
      return tr;
    });
    tbody!.replaceChildren(...rows);
  }

  window.addEventListener('weftale:live-verified', (event: Event) => {
    applyState((event as CustomEvent).detail as LiveVerificationState);
  });

  applyState(window.__weftaleLiveState);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initTrustLive, { once: true });
} else {
  initTrustLive();
}

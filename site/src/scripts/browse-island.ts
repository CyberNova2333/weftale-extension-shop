import { MESSAGES, type Locale } from '../lib/i18n';
import { filterAndRankCards } from '../lib/search-core.mjs';

interface BrowseBootData {
  locale: Locale;
  initialCards: any[];
  categoryLabels: Record<string, string>;
}

function getCheckedValues(name: string): string[] {
  return Array.from(document.querySelectorAll<HTMLInputElement>(`input[name="${name}"]:checked`)).map(
    el => el.value,
  );
}

function getSelectedTags(): string[] {
  return Array.from(
    document.querySelectorAll<HTMLButtonElement>('#browse-tag-cloud [aria-pressed="true"]'),
  )
    .map(el => el.dataset.filterTag ?? '')
    .filter(Boolean);
}

function renderCardElement(card: any, locale: Locale, categoryLabels: Record<string, string>): HTMLElement {
  const t = MESSAGES[locale];
  const article = document.createElement('article');
  article.className = 'pkg-card';
  article.dataset.pkgId = card.id;

  const top = document.createElement('div');
  top.className = 'pkg-card-top';

  const titleWrap = document.createElement('div');
  const h3 = document.createElement('h3');
  h3.className = 'pkg-card-title';
  const titleLink = document.createElement('a');
  const detailHref = `/${locale}/pkg/${encodeURIComponent(card.id)}/`;
  titleLink.href = detailHref;
  titleLink.textContent = card.name;
  h3.appendChild(titleLink);

  const idDiv = document.createElement('div');
  idDiv.className = 'pkg-card-id';
  idDiv.textContent = card.id;

  titleWrap.appendChild(h3);
  titleWrap.appendChild(idDiv);

  const kindBadge = document.createElement('span');
  kindBadge.className = 'badge badge-accent';
  const kindInfo = (t.kinds as Record<string, { label: string }>)[card.kind];
  kindBadge.textContent = kindInfo ? kindInfo.label : card.kind;

  top.appendChild(titleWrap);
  top.appendChild(kindBadge);
  article.appendChild(top);

  const summary = document.createElement('p');
  summary.className = 'pkg-card-summary';
  summary.textContent = card.summary;
  article.appendChild(summary);

  const badges = document.createElement('div');
  badges.className = 'pkg-card-badges';

  const catBadge = document.createElement('span');
  catBadge.className = 'badge';
  catBadge.textContent = categoryLabels[card.category] ?? card.category;
  badges.appendChild(catBadge);

  for (const env of card.environments ?? []) {
    const envBadge = document.createElement('span');
    envBadge.className = 'badge';
    envBadge.textContent = (t.environments as Record<string, string>)[env] ?? env;
    badges.appendChild(envBadge);
  }

  if (!card.listed) {
    const unlistedBadge = document.createElement('span');
    unlistedBadge.className = 'badge badge-danger';
    unlistedBadge.textContent = t.browse.unlistedBadge;
    badges.appendChild(unlistedBadge);
  }

  for (const tag of (card.tags ?? []).slice(0, 3)) {
    const tagBadge = document.createElement('span');
    tagBadge.className = 'badge';
    tagBadge.textContent = `#${tag}`;
    badges.appendChild(tagBadge);
  }
  article.appendChild(badges);

  const footer = document.createElement('div');
  footer.className = 'pkg-card-footer';

  const verSpan = document.createElement('span');
  verSpan.textContent = card.latestStable
    ? `${t.browse.latestStable} v${card.latestStable}`
    : t.browse.noStableVersion;

  const link = document.createElement('a');
  link.className = 'pkg-card-link';
  link.href = detailHref;
  link.textContent = t.browse.viewAudit;

  footer.appendChild(verSpan);
  footer.appendChild(link);
  article.appendChild(footer);

  return article;
}

function initBrowseIsland(): void {
  const bootEl = document.getElementById('browse-boot-data');
  const shopBootEl = document.getElementById('shop-bootstrap');
  if (!bootEl?.textContent || !shopBootEl?.textContent) return;

  const boot = JSON.parse(bootEl.textContent) as BrowseBootData;
  const shopBoot = JSON.parse(shopBootEl.textContent);
  const locale = boot.locale;
  const t = MESSAGES[locale];

  const queryInput = document.getElementById('browse-query') as HTMLInputElement | null;
  const includeUnlistedInput = document.getElementById('browse-include-unlisted') as HTMLInputElement | null;
  const resetBtn = document.getElementById('browse-reset-btn') as HTMLButtonElement | null;
  const resultsEl = document.getElementById('browse-results');
  const emptyEl = document.getElementById('browse-empty');
  const statusEl = document.getElementById('shard-status-text');
  const progressEl = document.getElementById('shard-progress') as HTMLProgressElement | null;
  if (!queryInput || !resultsEl || !emptyEl || !statusEl || !progressEl) return;

  // Apply URL query parameters on initial load
  const params = new URLSearchParams(window.location.search);
  const qParam = params.get('q');
  if (qParam) queryInput.value = qParam;

  const selectByParam = (name: string, paramKey: string) => {
    const vals = new Set(params.getAll(paramKey).flatMap(v => v.split(',')).filter(Boolean));
    for (const box of document.querySelectorAll<HTMLInputElement>(`input[name="${name}"]`)) {
      if (vals.has(box.value)) box.checked = true;
    }
  };
  selectByParam('category', 'category');
  selectByParam('kind', 'kind');
  selectByParam('env', 'env');

  const tagVals = new Set(params.getAll('tag').flatMap(v => v.split(',')).filter(Boolean));
  for (const chip of document.querySelectorAll<HTMLButtonElement>('#browse-tag-cloud [data-filter-tag]')) {
    if (chip.dataset.filterTag && tagVals.has(chip.dataset.filterTag)) {
      chip.setAttribute('aria-pressed', 'true');
    }
  }
  if (includeUnlistedInput && params.get('unlisted') === '1') {
    includeUnlistedInput.checked = true;
  }

  let directoryRef = window.__weftaleLiveState?.directoryRef ?? shopBoot.directoryRef;
  let requestId = 0;

  let worker: Worker | null = null;
  try {
    worker = new Worker(new URL('./search-worker.ts', import.meta.url), { type: 'module' });
  } catch {
    worker = null;
  }

  function currentOptions() {
    return {
      query: queryInput!.value,
      filters: {
        categories: getCheckedValues('category'),
        kinds: getCheckedValues('kind'),
        environments: getCheckedValues('env'),
        tags: getSelectedTags(),
        includeUnlisted: Boolean(includeUnlistedInput?.checked),
      },
    };
  }

  function syncUrlQuery(): void {
    const opts = currentOptions();
    const nextParams = new URLSearchParams();
    if (opts.query.trim()) nextParams.set('q', opts.query.trim());
    for (const c of opts.filters.categories) nextParams.append('category', c);
    for (const k of opts.filters.kinds) nextParams.append('kind', k);
    for (const e of opts.filters.environments) nextParams.append('env', e);
    for (const tg of opts.filters.tags) nextParams.append('tag', tg);
    if (opts.filters.includeUnlisted) nextParams.set('unlisted', '1');
    const qs = nextParams.toString();
    const nextUrl = qs ? `${window.location.pathname}?${qs}` : window.location.pathname;
    window.history.replaceState(null, '', nextUrl);
  }

  function paintCards(cards: any[], scanned: number, total: number, complete: boolean): void {
    resultsEl!.replaceChildren(
      ...cards.map(card => renderCardElement(card, locale, boot.categoryLabels)),
    );
    progressEl!.max = Math.max(total, 1);
    progressEl!.value = scanned;
    statusEl!.textContent = complete
      ? t.browse.shardProgressDone(total, cards.length)
      : t.browse.shardProgressLoading(scanned, total, cards.length);
    emptyEl!.hidden = !(complete && cards.length === 0);
  }

  function triggerSearch(): void {
    syncUrlQuery();
    const opts = currentOptions();
    if (worker) {
      const id = ++requestId;
      emptyEl!.hidden = true;
      worker.postMessage({
        type: 'search',
        requestId: id,
        directoryRef,
        query: opts.query,
        filters: opts.filters,
      });
      return;
    }

    const fallback = filterAndRankCards(boot.initialCards, opts);
    paintCards(fallback, 1, 1, true);
  }

  if (worker) {
    worker.addEventListener('message', (event: MessageEvent<any>) => {
      const msg = event.data;
      if (!msg || msg.requestId !== requestId) return;
      if (msg.type === 'progress') {
        paintCards(msg.items, msg.scannedShards, msg.totalShards, msg.complete);
      } else if (msg.type === 'error') {
        const opts = currentOptions();
        const fallback = filterAndRankCards(boot.initialCards, opts);
        paintCards(fallback, 1, 1, true);
      }
    });
  }

  queryInput.addEventListener('input', triggerSearch);
  includeUnlistedInput?.addEventListener('change', triggerSearch);

  for (const box of document.querySelectorAll<HTMLInputElement>(
    'input[name="category"], input[name="kind"], input[name="env"]',
  )) {
    box.addEventListener('change', triggerSearch);
  }

  for (const chip of document.querySelectorAll<HTMLButtonElement>('#browse-tag-cloud [data-filter-tag]')) {
    chip.addEventListener('click', () => {
      const pressed = chip.getAttribute('aria-pressed') === 'true';
      chip.setAttribute('aria-pressed', String(!pressed));
      triggerSearch();
    });
  }

  resetBtn?.addEventListener('click', () => {
    queryInput.value = '';
    if (includeUnlistedInput) includeUnlistedInput.checked = false;
    for (const box of document.querySelectorAll<HTMLInputElement>(
      'input[name="category"], input[name="kind"], input[name="env"]',
    )) {
      box.checked = false;
    }
    for (const chip of document.querySelectorAll<HTMLButtonElement>('#browse-tag-cloud [data-filter-tag]')) {
      chip.setAttribute('aria-pressed', 'false');
    }
    triggerSearch();
  });

  window.addEventListener('weftale:live-verified', (event: Event) => {
    const detail = (event as CustomEvent).detail;
    if (detail?.status === 'verified' && detail.directoryRef?.sha256 &&
        detail.directoryRef.sha256 !== directoryRef.sha256) {
      directoryRef = detail.directoryRef;
      triggerSearch();
    }
  });

  triggerSearch();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initBrowseIsland, { once: true });
} else {
  initBrowseIsland();
}

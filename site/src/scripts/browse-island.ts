import { MESSAGES, type Locale } from '../lib/i18n';
import {
  ENV_ICON_PATHS,
  createPackageIconElement,
  createSmallIconSvg,
} from '../lib/pkg-icon';
import { filterAndRankCards } from '../lib/search-core.mjs';

interface BrowseBootData {
  locale: Locale;
  initialCards: any[];
  categoryLabels: Record<string, string>;
}

type SortMode = 'relevance' | 'name' | 'id';
type ViewMode = 'list' | 'grid';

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

function sortCards(cards: any[], mode: SortMode, locale: Locale): any[] {
  if (mode === 'relevance') return cards;
  const copy = [...cards];
  if (mode === 'id') {
    copy.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return copy;
  }
  const collator = new Intl.Collator(locale === 'zh' ? 'zh-CN' : 'en', { sensitivity: 'base' });
  copy.sort((a, b) => {
    const cmp = collator.compare(String(a.name ?? ''), String(b.name ?? ''));
    if (cmp !== 0) return cmp;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  return copy;
}

function renderCardElement(card: any, locale: Locale, categoryLabels: Record<string, string>): HTMLElement {
  const t = MESSAGES[locale];
  const detailHref = `/${locale}/pkg/${encodeURIComponent(card.id)}/`;
  const namespace = String(card.id).includes('.') ? String(card.id).split('.')[0] : String(card.id);

  const article = document.createElement('article');
  article.className = 'pkg-card';
  article.dataset.pkgId = card.id;

  const iconLink = document.createElement('a');
  iconLink.className = 'pkg-card-icon-link';
  iconLink.href = detailHref;
  iconLink.setAttribute('aria-label', card.name);
  iconLink.appendChild(createPackageIconElement(card.id, card.kind, card.category));
  article.appendChild(iconLink);

  const main = document.createElement('div');
  main.className = 'pkg-card-main';

  const headline = document.createElement('div');
  headline.className = 'pkg-card-headline';

  const h3 = document.createElement('h3');
  h3.className = 'pkg-card-title';
  const titleLink = document.createElement('a');
  titleLink.href = detailHref;
  titleLink.textContent = card.name;
  h3.appendChild(titleLink);

  const authorSpan = document.createElement('span');
  authorSpan.className = 'pkg-card-author';
  authorSpan.textContent = `@${namespace}`;

  headline.append(h3, authorSpan);

  const summary = document.createElement('p');
  summary.className = 'pkg-card-summary';
  summary.textContent = card.summary;

  main.append(headline, summary);
  article.appendChild(main);

  const badges = document.createElement('div');
  badges.className = 'pkg-card-badges';

  const kindBadge = document.createElement('span');
  kindBadge.className = 'badge badge-accent';
  const kindInfo = (t.kinds as Record<string, { label: string }>)[card.kind];
  kindBadge.textContent = kindInfo ? kindInfo.label : card.kind;
  badges.appendChild(kindBadge);

  const catBadge = document.createElement('span');
  catBadge.className = 'badge';
  catBadge.textContent = categoryLabels[card.category] ?? card.category;
  badges.appendChild(catBadge);

  for (const env of card.environments ?? []) {
    const envBadge = document.createElement('span');
    envBadge.className = 'badge';
    const envPaths = ENV_ICON_PATHS[env];
    if (envPaths) envBadge.appendChild(createSmallIconSvg(envPaths));
    const envText = document.createElement('span');
    envText.textContent = (t.environments as Record<string, string>)[env] ?? env;
    envBadge.appendChild(envText);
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

  const side = document.createElement('div');
  side.className = 'pkg-card-side';

  const metaRight = document.createElement('div');
  metaRight.className = 'pkg-card-meta-right';

  const verSpan = document.createElement('span');
  verSpan.className = 'pkg-card-version';
  verSpan.textContent = card.latestStable ? `v${card.latestStable}` : t.browse.noStableVersion;

  const idSpan = document.createElement('span');
  idSpan.className = 'pkg-card-id';
  idSpan.textContent = card.id;

  metaRight.append(verSpan, idSpan);

  const link = document.createElement('a');
  link.className = 'pkg-card-link';
  link.href = detailHref;
  const linkSpan = document.createElement('span');
  linkSpan.textContent = t.browse.viewAudit;
  link.appendChild(linkSpan);

  side.append(metaRight, link);
  article.appendChild(side);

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
  const sortSelect = document.getElementById('browse-sort') as HTMLSelectElement | null;
  const viewListBtn = document.getElementById('browse-view-list') as HTMLButtonElement | null;
  const viewGridBtn = document.getElementById('browse-view-grid') as HTMLButtonElement | null;
  const includeUnlistedInput = document.getElementById('browse-include-unlisted') as HTMLInputElement | null;
  const resetBtn = document.getElementById('browse-reset-btn') as HTMLButtonElement | null;
  const emptyResetBtn = document.getElementById('browse-empty-reset') as HTMLButtonElement | null;
  const activeFiltersEl = document.getElementById('browse-active-filters');
  const resultsEl = document.getElementById('browse-results');
  const emptyEl = document.getElementById('browse-empty');
  const statusEl = document.getElementById('shard-status-text');
  const progressEl = document.getElementById('shard-progress') as HTMLProgressElement | null;
  const kindTabs = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-kind-tab]'));
  if (!queryInput || !resultsEl || !emptyEl || !statusEl || !progressEl) return;

  let viewMode: ViewMode = 'list';
  let lastRawCards: any[] = boot.initialCards;
  let lastMeta = { scanned: 1, total: 1, complete: true };

  // Apply URL query parameters on initial load
  const params = new URLSearchParams(window.location.search);
  const qParam = params.get('q');
  if (qParam) queryInput.value = qParam;

  const sortParam = params.get('sort');
  if (sortSelect && (sortParam === 'relevance' || sortParam === 'name' || sortParam === 'id')) {
    sortSelect.value = sortParam;
  }

  if (params.get('view') === 'grid') {
    viewMode = 'grid';
  }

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
  let inputDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  const INPUT_DEBOUNCE_MS = 150;

  let worker: Worker | null = null;
  try {
    worker = new Worker(new URL('./search-worker.ts', import.meta.url), { type: 'module' });
  } catch {
    worker = null;
  }

  function currentSort(): SortMode {
    const val = sortSelect?.value;
    if (val === 'name' || val === 'id') return val;
    return 'relevance';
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

  function syncKindTabs(): void {
    const selectedKinds = getCheckedValues('kind');
    const activeTarget = selectedKinds.length === 0 ? 'all' : selectedKinds.length === 1 ? selectedKinds[0] : '';
    for (const tab of kindTabs) {
      const pressed = Boolean(activeTarget && tab.dataset.kindTab === activeTarget);
      tab.setAttribute('aria-pressed', String(pressed));
    }
  }

  function syncViewMode(): void {
    resultsEl!.className = viewMode === 'grid' ? 'pkg-grid' : 'pkg-list';
    viewListBtn?.setAttribute('aria-pressed', String(viewMode === 'list'));
    viewGridBtn?.setAttribute('aria-pressed', String(viewMode === 'grid'));
  }

  function syncActiveFilterChips(): void {
    if (!activeFiltersEl) return;
    const opts = currentOptions();
    const chips: { label: string; remove: () => void }[] = [];

    if (opts.query.trim()) {
      chips.push({
        label: `"${opts.query.trim()}" ×`,
        remove: () => {
          queryInput!.value = '';
        },
      });
    }
    for (const k of opts.filters.kinds) {
      const label = (t.kinds as Record<string, { label: string }>)[k]?.label ?? k;
      chips.push({
        label: `${label} ×`,
        remove: () => {
          const box = document.querySelector<HTMLInputElement>(`input[name="kind"][value="${CSS.escape(k)}"]`);
          if (box) box.checked = false;
        },
      });
    }
    for (const c of opts.filters.categories) {
      chips.push({
        label: `${boot.categoryLabels[c] ?? c} ×`,
        remove: () => {
          const box = document.querySelector<HTMLInputElement>(`input[name="category"][value="${CSS.escape(c)}"]`);
          if (box) box.checked = false;
        },
      });
    }
    for (const e of opts.filters.environments) {
      const label = (t.environments as Record<string, string>)[e] ?? e;
      chips.push({
        label: `${label} ×`,
        remove: () => {
          const box = document.querySelector<HTMLInputElement>(`input[name="env"][value="${CSS.escape(e)}"]`);
          if (box) box.checked = false;
        },
      });
    }
    for (const tg of opts.filters.tags) {
      chips.push({
        label: `#${tg} ×`,
        remove: () => {
          const btn = document.querySelector<HTMLButtonElement>(`#browse-tag-cloud [data-filter-tag="${CSS.escape(tg)}"]`);
          btn?.setAttribute('aria-pressed', 'false');
        },
      });
    }
    if (opts.filters.includeUnlisted) {
      chips.push({
        label: `${t.browse.unlistedBadge} ×`,
        remove: () => {
          if (includeUnlistedInput) includeUnlistedInput.checked = false;
        },
      });
    }

    if (chips.length === 0) {
      activeFiltersEl.hidden = true;
      activeFiltersEl.replaceChildren();
      return;
    }

    activeFiltersEl.hidden = false;
    const nodes = chips.map(ch => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'active-filter-chip';
      btn.textContent = ch.label;
      btn.addEventListener('click', () => {
        ch.remove();
        triggerSearch();
      });
      return btn;
    });

    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'active-filter-chip';
    clearBtn.textContent = t.browse.clearAllBtn;
    clearBtn.addEventListener('click', resetAllFilters);
    nodes.push(clearBtn);

    activeFiltersEl.replaceChildren(...nodes);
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
    if (currentSort() !== 'relevance') nextParams.set('sort', currentSort());
    if (viewMode === 'grid') nextParams.set('view', 'grid');
    const qs = nextParams.toString();
    const nextUrl = qs ? `${window.location.pathname}?${qs}` : window.location.pathname;
    window.history.replaceState(null, '', nextUrl);
  }

  function paintCards(cards: any[], scanned: number, total: number, complete: boolean): void {
    lastRawCards = cards;
    lastMeta = { scanned, total, complete };
    const sorted = sortCards(cards, currentSort(), locale);
    resultsEl!.replaceChildren(
      ...sorted.map(card => renderCardElement(card, locale, boot.categoryLabels)),
    );
    progressEl!.max = Math.max(total, 1);
    progressEl!.value = scanned;
    progressEl!.hidden = complete;
    statusEl!.textContent = complete
      ? t.browse.shardProgressDone(total, sorted.length)
      : t.browse.shardProgressLoading(scanned, total, sorted.length);
    emptyEl!.hidden = !(complete && sorted.length === 0);
  }

  function cancelPendingInputDebounce(): void {
    if (inputDebounceTimer !== null) {
      clearTimeout(inputDebounceTimer);
      inputDebounceTimer = null;
    }
  }

  function triggerSearch(): void {
    cancelPendingInputDebounce();
    syncKindTabs();
    syncViewMode();
    syncActiveFilterChips();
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

  function scheduleDebouncedSearch(): void {
    cancelPendingInputDebounce();
    inputDebounceTimer = setTimeout(() => {
      inputDebounceTimer = null;
      triggerSearch();
    }, INPUT_DEBOUNCE_MS);
  }

  function resetAllFilters(): void {
    queryInput!.value = '';
    if (includeUnlistedInput) includeUnlistedInput.checked = false;
    if (sortSelect) sortSelect.value = 'relevance';
    for (const box of document.querySelectorAll<HTMLInputElement>(
      'input[name="category"], input[name="kind"], input[name="env"]',
    )) {
      box.checked = false;
    }
    for (const chip of document.querySelectorAll<HTMLButtonElement>('#browse-tag-cloud [data-filter-tag]')) {
      chip.setAttribute('aria-pressed', 'false');
    }
    triggerSearch();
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

  for (const tab of kindTabs) {
    tab.addEventListener('click', () => {
      const target = tab.dataset.kindTab;
      const boxes = Array.from(document.querySelectorAll<HTMLInputElement>('input[name="kind"]'));
      for (const box of boxes) {
        box.checked = Boolean(target && target !== 'all' && box.value === target);
      }
      triggerSearch();
    });
  }

  sortSelect?.addEventListener('change', () => {
    syncUrlQuery();
    paintCards(lastRawCards, lastMeta.scanned, lastMeta.total, lastMeta.complete);
  });

  viewListBtn?.addEventListener('click', () => {
    viewMode = 'list';
    syncViewMode();
    syncUrlQuery();
  });

  viewGridBtn?.addEventListener('click', () => {
    viewMode = 'grid';
    syncViewMode();
    syncUrlQuery();
  });

  queryInput.addEventListener('input', scheduleDebouncedSearch);
  queryInput.addEventListener('keydown', (event: KeyboardEvent) => {
    if (event.key === 'Enter') triggerSearch();
  });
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

  resetBtn?.addEventListener('click', resetAllFilters);
  emptyResetBtn?.addEventListener('click', resetAllFilters);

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
const APPEARANCE_KEY = 'weftale-shop-appearance';
const EFFECTS_KEY = 'weftale-shop-effects';
const LOCALE_KEY = 'weftale-shop-locale';

function savePref(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Ignore storage denial in restricted private browsing
  }
}

function readPref(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function syncControls(): void {
  const root = document.documentElement;
  const isDark = root.classList.contains('dark');
  const isSimple = root.classList.contains('serious-mode');

  for (const btn of document.querySelectorAll<HTMLButtonElement>('[data-theme-toggle]')) {
    btn.setAttribute('aria-pressed', String(isDark));
    const label = isDark ? btn.dataset.ariaToLight : btn.dataset.ariaToDark;
    if (label) {
      btn.setAttribute('aria-label', label);
      btn.title = label;
    }
    const icon = btn.querySelector<HTMLElement>('[data-theme-icon]');
    if (icon) icon.textContent = isDark ? '☾' : '☀';
  }

  for (const btn of document.querySelectorAll<HTMLButtonElement>('[data-effects-toggle]')) {
    btn.setAttribute('aria-pressed', String(isSimple));
    const label = isSimple ? btn.dataset.ariaToTactile : btn.dataset.ariaToSimple;
    if (label) btn.setAttribute('aria-label', label);
    const textEl = btn.querySelector<HTMLElement>('[data-effects-text]');
    if (textEl) {
      textEl.textContent = isSimple
        ? (btn.dataset.labelSimple ?? 'Simple')
        : (btn.dataset.labelTactile ?? 'Tactile');
    }
  }
}

export function bindCopyButtons(scope: ParentNode = document): void {
  for (const btn of scope.querySelectorAll<HTMLButtonElement>('[data-copy-value]')) {
    if (btn.dataset.copyBound === '1') continue;
    btn.dataset.copyBound = '1';
    btn.addEventListener('click', async () => {
      const value = btn.dataset.copyValue ?? '';
      const origLabel = btn.dataset.copyLabel ?? 'Copy';
      const copiedLabel = btn.dataset.copiedLabel ?? 'Copied';
      try {
        await navigator.clipboard.writeText(value);
        btn.textContent = copiedLabel;
        window.setTimeout(() => {
          btn.textContent = origLabel;
        }, 1600);
      } catch {
        // Fallback when clipboard permission is unavailable
        btn.textContent = origLabel;
      }
    });
  }
}

function initThemeControls(): void {
  const root = document.documentElement;
  const media = window.matchMedia('(prefers-color-scheme: dark)');

  for (const btn of document.querySelectorAll<HTMLButtonElement>('[data-theme-toggle]')) {
    btn.addEventListener('click', () => {
      const nextDark = !root.classList.contains('dark');
      root.classList.toggle('dark', nextDark);
      savePref(APPEARANCE_KEY, nextDark ? 'dark' : 'light');
      syncControls();
    });
  }

  for (const btn of document.querySelectorAll<HTMLButtonElement>('[data-effects-toggle]')) {
    btn.addEventListener('click', () => {
      const nextSimple = !root.classList.contains('serious-mode');
      root.classList.toggle('serious-mode', nextSimple);
      savePref(EFFECTS_KEY, nextSimple ? 'simple' : 'full');
      syncControls();
    });
  }

  for (const link of document.querySelectorAll<HTMLAnchorElement>('[data-locale-switch]')) {
    link.addEventListener('click', () => {
      const target = link.dataset.localeSwitch;
      if (target === 'zh' || target === 'en') {
        savePref(LOCALE_KEY, target);
      }
    });
  }

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    for (const menu of document.querySelectorAll<HTMLDetailsElement>('.mobile-menu[open]')) {
      menu.open = false;
      menu.querySelector<HTMLElement>('summary')?.focus();
    }
  });

  media.addEventListener('change', () => {
    const saved = readPref(APPEARANCE_KEY);
    if (saved === 'light' || saved === 'dark') return;
    root.classList.toggle('dark', media.matches);
    syncControls();
  });

  syncControls();
  bindCopyButtons(document);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initThemeControls, { once: true });
} else {
  initThemeControls();
}

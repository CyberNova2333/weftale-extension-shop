#!/usr/bin/env node
/**
 * 阶段 2/3 多引擎真实浏览器验证（Linux WebKitGTK / MiniBrowser W3C WebDriver）：
 * 零第三方依赖，经 Node 26 内置 HTTP 驱动本机 WebKitWebDriver + MiniBrowser，
 * 实测双语路由、主题持久化、Web Worker 搜索、WebKit 原生 ML-DSA-65 支持度与 fail-closed 护栏。
 */
import { execFileSync, spawn } from 'node:child_process';
import { createServer as createHttpServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateDemoV1Tree } from '../tools/site/generate-demo-v1.mjs';

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const SITE_DIR = join(REPO_ROOT, 'site');
const MINIBROWSER_BIN =
  process.env.WEBKIT_MINIBROWSER_BIN ?? '/usr/lib/x86_64-linux-gnu/webkit2gtk-4.1/MiniBrowser';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.png': 'image/png',
};

function freePort() {
  return new Promise((resolvePort, reject) => {
    const server = createNetServer();
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      server.close(err => (err ? reject(err) : resolvePort(addr.port)));
    });
    server.on('error', reject);
  });
}

async function waitForWebDriverStatus(baseUrl, driverProc, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (driverProc.exitCode !== null) {
      throw new Error(`WebKitWebDriver exited early with code ${driverProc.exitCode}`);
    }
    try {
      const res = await fetch(`${baseUrl}/status`);
      if (res.ok) return;
    } catch {
      // driver starting
    }
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error(`WebKitWebDriver /status did not become ready within ${timeoutMs}ms`);
}

async function startStaticServer({ siteDistDir, v1Dir }) {
  let overrideRevocations = null;

  const server = createHttpServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
      const rel = decodeURIComponent(reqUrl.pathname).replace(/^\/+/, '');
      if (rel === 'v1/revocations.json' && overrideRevocations) {
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Access-Control-Allow-Origin': '*',
          'Cache-Control': 'no-cache',
        });
        res.end(overrideRevocations);
        return;
      }

      const roots = rel.startsWith('v1/')
        ? [join(v1Dir, rel.slice(3)), join(siteDistDir, rel)]
        : [join(siteDistDir, rel)];

      let chosen = null;
      let bytes = null;
      for (const candidate of roots) {
        const clean = normalize(candidate);
        if (!clean.startsWith(siteDistDir) && !clean.startsWith(v1Dir)) continue;
        for (const attempt of [clean, join(clean, 'index.html')]) {
          try {
            bytes = await readFile(attempt);
            chosen = attempt;
            break;
          } catch {}
        }
        if (chosen) break;
      }

      if (!chosen || !bytes) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }

      res.writeHead(200, {
        'Content-Type': MIME_TYPES[extname(chosen)] ?? 'application/octet-stream',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': chosen.endsWith('head.json') || chosen.endsWith('revocations.json')
          ? 'no-cache'
          : 'public, max-age=60',
      });
      res.end(bytes);
    } catch (err) {
      res.writeHead(500);
      res.end(String(err));
    }
  });

  await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen));
  const addr = server.address();
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    setRevocationsOverride(bytes) {
      overrideRevocations = bytes;
    },
    async close() {
      await new Promise(resolveClose => server.close(resolveClose));
    },
  };
}

class ClassicWebDriver {
  #baseUrl;
  #sessionId = '';
  #browserVersion = null;

  constructor(baseUrl) {
    this.#baseUrl = baseUrl.replace(/\/$/, '');
  }

  get browserVersion() {
    return this.#browserVersion;
  }

  async #req(method, path, body) {
    const res = await fetch(`${this.#baseUrl}${path}`, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(25_000),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || json.value?.error) {
      const code = json.value?.error ?? `HTTP_${res.status}`;
      const msg = json.value?.message ?? JSON.stringify(json);
      throw new Error(`WebKitWebDriver ${method} ${path} failed: ${code} (${msg})`);
    }
    return json.value;
  }

  async start(binary) {
    const session = await this.#req('POST', '/session', {
      capabilities: {
        alwaysMatch: {
          'webkitgtk:browserOptions': {
            binary,
            args: ['--automation'],
          },
        },
      },
    });
    this.#sessionId = session?.sessionId ?? '';
    this.#browserVersion = session?.capabilities?.browserVersion ?? null;
    if (!this.#sessionId) {
      throw new Error(`WebKitWebDriver did not return sessionId: ${JSON.stringify(session)}`);
    }
    await this.#req('POST', `/session/${this.#sessionId}/timeouts`, {
      script: 30_000,
      pageLoad: 30_000,
      implicit: 0,
    });
  }

  async close() {
    if (!this.#sessionId) return;
    const id = this.#sessionId;
    this.#sessionId = '';
    await this.#req('DELETE', `/session/${id}`).catch(() => {});
  }

  async setWindowRect(width, height) {
    return this.#req('POST', `/session/${this.#sessionId}/window/rect`, { width, height });
  }

  async navigate(url) {
    await this.#req('POST', `/session/${this.#sessionId}/url`, { url });
    await this.waitUntil(`document.readyState === 'complete'`, `page load complete: ${url}`);
  }

  async evalJson(expr) {
    const raw = await this.#req('POST', `/session/${this.#sessionId}/execute/sync`, {
      script: `return JSON.stringify((() => { return (${expr}); })());`,
      args: [],
    });
    if (typeof raw !== 'string') return null;
    return JSON.parse(raw);
  }

  async waitUntil(expr, label, timeoutMs = 15_000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const val = await this.evalJson(expr).catch(() => null);
      if (val) return val;
      await new Promise(r => setTimeout(r, 100));
    }
    throw new Error(`Timed out waiting in WebKitGTK: ${label}`);
  }
}

async function run() {
  const workDir = await mkdtemp(join(tmpdir(), 'weftale-shop-wk-'));
  const demoDir = join(workDir, 'demo');
  const xdgData = join(workDir, 'data');
  const xdgConfig = join(workDir, 'config');
  const xdgCache = join(workDir, 'cache');
  const distBase = join(SITE_DIR, '.demo-v1', `wk-${process.pid}-${Date.now()}`);
  const distDir = join(distBase, 'dist');
  await mkdir(xdgData, { recursive: true });
  await mkdir(xdgConfig, { recursive: true });
  await mkdir(xdgCache, { recursive: true });
  await mkdir(distBase, { recursive: true });

  let server;
  let driverProc;
  let wd;
  const assertions = [];

  try {
    const demo = await generateDemoV1Tree(demoDir);
    execFileSync('pnpm', ['exec', 'astro', 'build', '--outDir', distDir], {
      cwd: SITE_DIR,
      stdio: 'pipe',
      env: {
        ...process.env,
        SHOP_DIST_V1_DIR: demo.v1Dir,
        SHOP_DEMO_MODE: '1',
        SHOP_REPO_SLUG: 'CyberNova2333/weftale-extension-shop',
      },
    });

    server = await startStaticServer({ siteDistDir: distDir, v1Dir: demo.v1Dir });

    const port = await freePort();
    const driverBase = `http://127.0.0.1:${port}`;
    driverProc = spawn(
      'xvfb-run',
      ['-a', '-s', '-screen 0 1600x1000x24', 'WebKitWebDriver', '--host=127.0.0.1', `--port=${port}`],
      {
        cwd: REPO_ROOT,
        detached: true,
        env: {
          ...process.env,
          XDG_DATA_HOME: xdgData,
          XDG_CONFIG_HOME: xdgConfig,
          XDG_CACHE_HOME: xdgCache,
          WEBKIT_DISABLE_DMABUF_RENDERER: '1',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );

    await waitForWebDriverStatus(driverBase, driverProc);
    wd = new ClassicWebDriver(driverBase);
    await wd.start(MINIBROWSER_BIN);
    await wd.setWindowRect(1440, 900);

    // 1. Root redirect + /zh/ initial verification state
    await wd.navigate(`${server.baseUrl}/`);
    await wd.waitUntil(`location.pathname === '/zh/' || location.pathname === '/en/'`, 'root locale redirect');

    await wd.navigate(`${server.baseUrl}/zh/`);
    const trustState = await wd.waitUntil(
      `(() => {
        const bar = document.getElementById('live-trust-bar');
        const st = bar?.getAttribute('data-trust-state');
        if (!st || st === 'checking') return null;
        return {
          status: st,
          text: document.getElementById('live-trust-text')?.textContent ?? '',
          liveState: window.__weftaleLiveState ?? null,
        };
      })()`,
      'WebKitGTK live-trust-bar terminal state',
    );
    if (trustState.status !== 'verified' && trustState.status !== 'crypto-unavailable') {
      throw new Error(`Unexpected WebKitGTK trust state: ${JSON.stringify(trustState)}`);
    }
    const nativeMlDsaSupported = trustState.status === 'verified';
    assertions.push({ check: 'webkit-live-trust-state', status: 'pass', detail: trustState });

    // 2. Theme + serious-mode persistence & locale subpath switch
    await wd.evalJson(`(() => {
      document.querySelector('[data-theme-toggle]').click();
      document.querySelector('[data-effects-toggle]').click();
      return true;
    })()`);
    await wd.navigate(`${server.baseUrl}/zh/pkg/atelier.amber-folio/`);
    const persisted = await wd.evalJson(`({
      dark: document.documentElement.classList.contains('dark'),
      simple: document.documentElement.classList.contains('serious-mode')
    })`);
    if (!persisted.dark || !persisted.simple) {
      throw new Error(`WebKitGTK theme/serious-mode did not persist: ${JSON.stringify(persisted)}`);
    }

    const enHref = await wd.evalJson(`document.querySelector('[data-locale-switch="en"]').href`);
    await wd.navigate(enHref);
    const enState = await wd.evalJson(`({
      path: location.pathname,
      h1: document.querySelector('h1')?.textContent
    })`);
    if (enState.path !== '/en/pkg/atelier.amber-folio/' || enState.h1 !== 'Amber Folio 暖金纸页皮肤') {
      throw new Error(`WebKitGTK locale switch mismatch: ${JSON.stringify(enState)}`);
    }
    assertions.push({ check: 'webkit-locale-and-theme', status: 'pass', detail: enState.path });

    // 3. Web Worker progressive shard search & filtering
    await wd.navigate(`${server.baseUrl}/zh/browse/`);
    await wd.waitUntil(
      `document.getElementById('shard-status-text')?.textContent?.includes('1 / 1')`,
      'WebKitGTK worker scan complete',
    );

    await wd.evalJson(`(() => {
      const inp = document.getElementById('browse-query');
      inp.value = '暖金';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`);
    const wkCjk = await wd.waitUntil(
      `(() => {
        const cards = [...document.querySelectorAll('#browse-results [data-pkg-id]')].map(e => e.dataset.pkgId);
        return cards.length === 1 && cards[0] === 'atelier.amber-folio' ? cards : null;
      })()`,
      'WebKitGTK CJK worker search',
    );

    await wd.evalJson(`(() => {
      document.getElementById('browse-reset-btn').click();
      document.querySelector('input[name="kind"][value="mod"]').click();
      document.querySelector('input[name="env"][value="desktop"]').click();
      return true;
    })()`);
    const wkMod = await wd.waitUntil(
      `(() => {
        const cards = [...document.querySelectorAll('#browse-results [data-pkg-id]')].map(e => e.dataset.pkgId);
        return cards.length === 1 && cards[0] === 'studio.desktop-bridge' ? cards : null;
      })()`,
      'WebKitGTK filter intersection',
    );
    assertions.push({ check: 'webkit-worker-search', status: 'pass', detail: { wkCjk, wkMod } });

    // 4. Live revocation interception OR CRYPTO_UNAVAILABLE fail-closed handoff lock
    if (nativeMlDsaSupported) {
      const extraRev = await demo.signExtraRevocation({
        ruleId: 'rev-2026-wk-live-099',
        selector: { kind: 'id', id: 'atelier.amber-folio' },
        reason: 'vulnerability',
        notice: 'Post-build emergency revocation verified live in WebKitGTK.',
        issuedAt: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
      });
      server.setRevocationsOverride(extraRev.bytes);

      await wd.navigate(`${server.baseUrl}/zh/pkg/atelier.amber-folio/`);
      const wkRev = await wd.waitUntil(
        `(() => {
          const b = document.getElementById('detail-revoked-banner');
          const webBtn = document.getElementById('handoff-web-btn');
          if (!b || b.hidden || !b.textContent.includes('rev-2026-wk-live-099')) return null;
          if (webBtn.getAttribute('aria-disabled') !== 'true' || webBtn.hasAttribute('href')) return null;
          return true;
        })()`,
        'WebKitGTK live revocation block',
      );
      assertions.push({ check: 'webkit-mldsa65-live-revocation', status: 'pass', detail: wkRev });
    } else {
      await wd.navigate(`${server.baseUrl}/zh/pkg/atelier.amber-folio/`);
      const lockedState = await wd.waitUntil(
        `(() => {
          const bar = document.getElementById('live-trust-bar');
          const webBtn = document.getElementById('handoff-web-btn');
          const deskBtn = document.getElementById('handoff-desktop-btn');
          if (bar?.getAttribute('data-trust-state') !== 'crypto-unavailable') return null;
          if (webBtn.getAttribute('aria-disabled') !== 'true' || webBtn.hasAttribute('href')) return null;
          if (deskBtn.getAttribute('aria-disabled') !== 'true' || deskBtn.hasAttribute('href')) return null;
          return true;
        })()`,
        'WebKitGTK fail-closed handoff lock under CRYPTO_UNAVAILABLE',
      );
      assertions.push({ check: 'webkit-fail-closed-crypto-unavailable', status: 'pass', detail: lockedState });
    }

    // 5. Offline publish validator check in WebKitGTK
    await wd.navigate(`${server.baseUrl}/zh/publish/`);
    await wd.evalJson(`(() => {
      document.getElementById('publish-json-input').value = ${JSON.stringify(JSON.stringify(demo.sampleSubmission))};
      document.getElementById('publish-validate-btn').click();
      return true;
    })()`);
    const pubRes = await wd.waitUntil(
      `(() => {
        const box = document.getElementById('publish-result-box');
        const b = document.getElementById('publish-status-badge')?.textContent?.trim();
        if (!box || box.hidden) return null;
        return {
          badge: b ?? null,
          diag: document.getElementById('publish-diagnostics')?.textContent ?? '',
        };
      })()`,
      'WebKitGTK publish validator status',
    );
    const expectedPub = nativeMlDsaSupported ? 'VERIFIED' : 'CRYPTO_UNAVAILABLE';
    if (pubRes.badge !== expectedPub) {
      throw new Error(`Expected WebKitGTK publish badge ${expectedPub}, got ${JSON.stringify(pubRes)}`);
    }
    assertions.push({ check: 'webkit-publish-validator', status: 'pass', detail: pubRes.badge });

    // 6. Narrow viewport layout check (recording exact innerWidth & scrollWidth)
    await wd.setWindowRect(390, 844);
    await new Promise(r => setTimeout(r, 150));
    const mobileLayouts = [];
    for (const path of ['/zh/', '/zh/browse/', '/zh/pkg/stagecraft.camera-rig/', '/zh/trust/', '/zh/publish/']) {
      await wd.navigate(`${server.baseUrl}${path}`);
      const metrics = await wd.evalJson(`({
        path: ${JSON.stringify(path)},
        innerWidth: window.innerWidth,
        scrollWidth: document.documentElement.scrollWidth
      })`);
      if (!metrics || metrics.scrollWidth > metrics.innerWidth) {
        throw new Error(`WebKitGTK narrow viewport overflow: ${JSON.stringify(metrics)}`);
      }
      mobileLayouts.push(metrics);
    }
    assertions.push({ check: 'webkit-mobile-no-overflow', status: 'pass', detail: mobileLayouts });

    const ua = await wd.evalJson(`navigator.userAgent`);
    process.stdout.write(JSON.stringify({
      ok: true,
      checkedAt: new Date().toISOString(),
      browserVersion: wd.browserVersion,
      userAgent: ua,
      nativeMlDsaSupported,
      assertions,
    }, null, 2) + '\n');
  } finally {
    await wd?.close();
    if (driverProc?.pid) {
      try { process.kill(-driverProc.pid, 'SIGKILL'); } catch {}
    }
    await server?.close();
    await rm(distBase, { recursive: true, force: true });
    await rm(workDir, { recursive: true, force: true });
  }
}

run().catch(err => {
  console.error(err);
  process.exitCode = 1;
});

#!/usr/bin/env node
/**
 * 阶段 2 真实浏览器端到端验收：
 * 在隔离临时 Edge 资料目录中经 CDP 驱动实机验证 Astro 双语商店的：
 * 1. 中英路由跳转与子路径切换；
 * 2. 昼夜/质感模式切换与刷新持久化；
 * 3. 原生 WebCrypto ML-DSA-65 实时验签；
 * 4. Web Worker 分片渐进搜索与组内并集/跨组交集/多标签过滤；
 * 5. 构建后新增实时吊销立即标红禁用安装入口；
 * 6. 安全透明中心实时吊销表更新；
 * 7. 纯本地 /publish/ 提案 ML-DSA-65 签名与篡改拦截；
 * 8. Desktop (1440x900) & Mobile (390x844) 零横向溢出及视觉截图采样。
 */
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateDemoV1Tree } from '../tools/site/generate-demo-v1.mjs';

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const SITE_DIR = join(REPO_ROOT, 'site');
const EDGE_BIN = process.env.EDGE_BIN ?? '/usr/bin/microsoft-edge';
const SCRATCH_DIR = process.env.SHOP_VERIFY_SCREENSHOT_DIR ?? '';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.png': 'image/png',
};

function readLines(stream, onLine) {
  let buffer = '';
  stream.setEncoding('utf8');
  stream.on('data', chunk => {
    buffer += chunk;
    for (;;) {
      const idx = buffer.indexOf('\n');
      if (idx < 0) break;
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (line) onLine(line);
    }
  });
}

async function stopChild(child) {
  if (!child || child.exitCode !== null) return;
  child.kill('SIGTERM');
  await new Promise(resolveExit => {
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch {}
      resolveExit();
    }, 3000);
    child.once('exit', () => { clearTimeout(timer); resolveExit(); });
  });
}

async function connectCdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', () => rej(new Error('CDP WebSocket connection failed')), { once: true });
  });
  let nextId = 0;
  const pending = new Map();
  const listeners = new Map();
  const consoleErrors = [];
  const uncaughtExceptions = [];

  ws.addEventListener('message', event => {
    const data = JSON.parse(String(event.data));
    if (data.id !== undefined) {
      const item = pending.get(data.id);
      if (!item) return;
      pending.delete(data.id);
      if (data.error) item.reject(new Error(`CDP ${data.error.code}: ${data.error.message}`));
      else item.resolve(data.result);
      return;
    }
    if (data.method === 'Runtime.consoleAPICalled' && data.params?.type === 'error') {
      const txt = (data.params.args ?? []).map(a => a.value ?? a.description ?? '').join(' ');
      consoleErrors.push(txt);
    }
    if (data.method === 'Runtime.exceptionThrown') {
      const d = data.params?.exceptionDetails;
      uncaughtExceptions.push(d?.exception?.description ?? d?.text ?? 'Unknown exception');
    }
    if (data.method) {
      const set = listeners.get(data.method);
      if (set) for (const fn of [...set]) fn(data.params);
    }
  });

  function call(method, params = {}) {
    const id = ++nextId;
    return new Promise((res, rej) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        rej(new Error(`CDP timeout: ${method}`));
      }, 15_000);
      pending.set(id, {
        resolve: v => { clearTimeout(timer); res(v); },
        reject: err => { clearTimeout(timer); rej(err); },
      });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }

  function waitEvent(method, timeoutMs = 15_000) {
    return new Promise((res, rej) => {
      const set = listeners.get(method) ?? new Set();
      listeners.set(method, set);
      const timer = setTimeout(() => {
        set.delete(onEvt);
        rej(new Error(`CDP event timeout: ${method}`));
      }, timeoutMs);
      function onEvt(params) {
        clearTimeout(timer);
        set.delete(onEvt);
        res(params);
      }
      set.add(onEvt);
    });
  }

  return {
    call,
    waitEvent,
    consoleErrors,
    uncaughtExceptions,
    close() {
      for (const p of pending.values()) p.reject(new Error('CDP closed'));
      pending.clear();
      try { ws.close(); } catch {}
    },
  };
}

async function evalJs(cdp, expression) {
  const res = await cdp.call('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (res.exceptionDetails) {
    throw new Error(`Eval error: ${res.exceptionDetails.exception?.description ?? res.exceptionDetails.text}`);
  }
  return res.result?.value;
}

async function waitUntil(cdp, predicateExpr, label, timeoutMs = 12_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const val = await evalJs(cdp, predicateExpr);
    if (val) return val;
    await new Promise(r => setTimeout(r, 80));
  }
  throw new Error(`Timed out waiting for condition: ${label}`);
}

async function navigate(cdp, url) {
  const loaded = cdp.waitEvent('Page.loadEventFired', 15_000);
  await cdp.call('Page.navigate', { url });
  await loaded;
}

async function captureScreenshot(cdp, fileName) {
  if (!SCRATCH_DIR) return null;
  await mkdir(SCRATCH_DIR, { recursive: true });
  const { data } = await cdp.call('Page.captureScreenshot', { format: 'png' });
  const out = join(SCRATCH_DIR, fileName);
  await writeFile(out, Buffer.from(data, 'base64'));
  return out;
}

async function startStaticServer({ siteDistDir, v1Dir }) {
  let overrideRevocations = null;

  const server = createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
      let rel = decodeURIComponent(reqUrl.pathname).replace(/^\/+/, '');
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

      const mime = MIME_TYPES[extname(chosen)] ?? 'application/octet-stream';
      res.writeHead(200, {
        'Content-Type': mime,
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

async function run() {
  const workDir = await mkdtemp(join(tmpdir(), 'weftale-shop-e2e-'));
  const demoDir = join(workDir, 'demo');
  const distBase = join(SITE_DIR, '.demo-v1', `e2e-${process.pid}-${Date.now()}`);
  const distDir = join(distBase, 'dist');
  const edgeUserDir = join(workDir, 'edge-profile');
  await mkdir(edgeUserDir, { recursive: true });
  await mkdir(distBase, { recursive: true });

  let server;
  let edgeProc;
  let cdp;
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

    const wsUrl = await new Promise((res, rej) => {
      edgeProc = spawn(EDGE_BIN, [
        '--headless=new',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-popup-blocking',
        '--disable-extensions',
        '--remote-debugging-port=0',
        `--user-data-dir=${edgeUserDir}`,
        'about:blank',
      ], { stdio: ['ignore', 'pipe', 'pipe'] });
      edgeProc.once('exit', code => rej(new Error(`Edge exited early: ${code}`)));
      readLines(edgeProc.stderr, line => {
        const m = /DevTools listening on (ws:\/\/[^\s]+)/.exec(line);
        if (m) res(m[1]);
      });
    });

    const host = new URL(wsUrl).host;
    let targets = await fetch(`http://${host}/json/list`).then(r => r.json());
    let target = targets.find(t => t.type === 'page' && t.webSocketDebuggerUrl);
    if (!target) {
      target = await fetch(`http://${host}/json/new?about:blank`, { method: 'PUT' }).then(r => r.json());
    }
    cdp = await connectCdp(target.webSocketDebuggerUrl);
    await cdp.call('Page.enable');
    await cdp.call('Runtime.enable');
    await cdp.call('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });

    // Check 1: Root gateway redirects cleanly to /zh/ or /en/ and /zh/ live ML-DSA-65 verifies
    await navigate(cdp, `${server.baseUrl}/`);
    await waitUntil(cdp, `location.pathname === '/zh/' || location.pathname === '/en/'`, 'root locale redirect');

    await navigate(cdp, `${server.baseUrl}/zh/`);
    const trustOk = await waitUntil(
      cdp,
      `(() => {
        const bar = document.getElementById('live-trust-bar');
        return bar && bar.getAttribute('data-trust-state') === 'verified' ? bar.textContent : null;
      })()`,
      'home live ML-DSA-65 verification',
    );
    assertions.push({ check: 'home-live-mldsa65', status: 'pass', detail: trustOk });

    const homeShot = await captureScreenshot(cdp, 'home-zh-desktop.png');

    // Check 2: Theme & Serious-Mode toggle persistence + subpath bilingual switching
    await evalJs(cdp, `(() => {
      document.querySelector('[data-theme-toggle]').click();
      document.querySelector('[data-effects-toggle]').click();
    })()`);
    await navigate(cdp, `${server.baseUrl}/zh/pkg/atelier.amber-folio/`);
    const persisted = await evalJs(cdp, `({
      dark: document.documentElement.classList.contains('dark'),
      simple: document.documentElement.classList.contains('serious-mode')
    })`);
    if (!persisted.dark || !persisted.simple) throw new Error('Theme/serious-mode did not persist across navigation');

    await Promise.all([
      cdp.waitEvent('Page.loadEventFired', 10_000),
      evalJs(cdp, `document.querySelector('[data-locale-switch="en"]').click()`),
    ]);
    const switchedPath = await evalJs(cdp, `({ path: location.pathname, h1: document.querySelector('h1')?.textContent })`);
    if (switchedPath.path !== '/en/pkg/atelier.amber-folio/' || switchedPath.h1 !== 'Amber Folio 暖金纸页皮肤') {
      throw new Error(`Locale switch mismatch: ${JSON.stringify(switchedPath)}`);
    }
    assertions.push({ check: 'locale-switch-and-theme-persist', status: 'pass', detail: switchedPath.path });

    // Restore light + tactile mode for screenshot readability
    await evalJs(cdp, `(() => {
      if (document.documentElement.classList.contains('dark')) document.querySelector('[data-theme-toggle]').click();
      if (document.documentElement.classList.contains('serious-mode')) document.querySelector('[data-effects-toggle]').click();
    })()`);

    // Check 3: Web Worker shard search & multi-filter logic on /zh/browse/
    await navigate(cdp, `${server.baseUrl}/zh/browse/`);
    await waitUntil(cdp, `document.getElementById('shard-status-text')?.textContent?.includes('1 / 1')`, 'worker scan complete');

    // Search CJK term "皮肤" (ranked: name+tag match amber-folio ahead of summary-only expedition)
    await evalJs(cdp, `(() => {
      const inp = document.getElementById('browse-query');
      inp.value = '皮肤';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    const cjkIds = await waitUntil(
      cdp,
      `(() => {
        const cards = [...document.querySelectorAll('#browse-results [data-pkg-id]')].map(e => e.dataset.pkgId);
        return cards.length === 2 && cards[0] === 'atelier.amber-folio' ? cards : null;
      })()`,
      'CJK search filter',
    );

    // Search narrower CJK term "暖金" (unique to atelier.amber-folio)
    await evalJs(cdp, `(() => {
      const inp = document.getElementById('browse-query');
      inp.value = '暖金';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    const cjkUnique = await waitUntil(
      cdp,
      `(() => {
        const cards = [...document.querySelectorAll('#browse-results [data-pkg-id]')].map(e => e.dataset.pkgId);
        return cards.length === 1 && cards[0] === 'atelier.amber-folio' ? cards : null;
      })()`,
      'CJK unique search filter',
    );
    void cjkUnique;

    // Clear query and filter mod + desktop
    await evalJs(cdp, `(() => {
      document.getElementById('browse-reset-btn').click();
      document.querySelector('input[name="kind"][value="mod"]').click();
      document.querySelector('input[name="env"][value="desktop"]').click();
    })()`);
    const modIds = await waitUntil(
      cdp,
      `(() => {
        const cards = [...document.querySelectorAll('#browse-results [data-pkg-id]')].map(e => e.dataset.pkgId);
        return cards.length === 1 && cards[0] === 'studio.desktop-bridge' ? cards : null;
      })()`,
      'kind+env intersection filter',
    );
    await evalJs(cdp, `document.getElementById('browse-reset-btn').click()`);
    await waitUntil(cdp, `document.querySelectorAll('#browse-results [data-pkg-id]').length === 6`, 'reset shows all 6 listed packages');
    const browseShot = await captureScreenshot(cdp, 'browse-zh-desktop.png');
    assertions.push({ check: 'worker-search-and-filters', status: 'pass', detail: { cjkIds, modIds } });

    // Check 4: Capture package audit plate screenshot on stagecraft.camera-rig before live revocation flip
    await navigate(cdp, `${server.baseUrl}/zh/pkg/stagecraft.camera-rig/`);
    await waitUntil(cdp, `document.getElementById('live-trust-bar')?.getAttribute('data-trust-state') === 'verified'`, 'detail live verified');
    const webHrefBefore = await evalJs(cdp, `document.getElementById('handoff-web-btn')?.getAttribute('href')`);
    if (!webHrefBefore || !webHrefBefore.startsWith('https://weftale.cbnv.me/install#')) {
      throw new Error(`Expected verified #InstallIntent link, got: ${webHrefBefore}`);
    }
    const detailShot = await captureScreenshot(cdp, 'detail-camera-rig-desktop.png');

    // Check 5: Post-SSG live revocation interception disables install actions on /zh/pkg/atelier.amber-folio/
    const extraRev = await demo.signExtraRevocation({
      ruleId: 'rev-2026-live-099',
      selector: { kind: 'id', id: 'atelier.amber-folio' },
      reason: 'vulnerability',
      notice: 'Post-build emergency revocation verified live in Edge.',
      issuedAt: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    });
    server.setRevocationsOverride(extraRev.bytes);

    await navigate(cdp, `${server.baseUrl}/zh/pkg/atelier.amber-folio/`);
    const revIntercept = await waitUntil(
      cdp,
      `(() => {
        const banner = document.getElementById('detail-revoked-banner');
        const webBtn = document.getElementById('handoff-web-btn');
        const dlBtn = document.getElementById('handoff-download-btn');
        const deskBtn = document.getElementById('handoff-desktop-btn');
        if (!banner || banner.hidden) return null;
        if (!banner.textContent.includes('rev-2026-live-099')) return null;
        if (webBtn.getAttribute('aria-disabled') !== 'true' || webBtn.hasAttribute('href')) return null;
        if (dlBtn.getAttribute('aria-disabled') !== 'true' || dlBtn.hasAttribute('href')) return null;
        if (deskBtn.getAttribute('aria-disabled') !== 'true' || deskBtn.hasAttribute('href')) return null;
        return banner.textContent.trim();
      })()`,
      'post-SSG live revocation blocking install',
    );
    assertions.push({ check: 'post-ssg-live-revocation-block', status: 'pass', detail: revIntercept });

    // Check 6: /zh/trust/ displays dynamic live revocation rule
    await navigate(cdp, `${server.baseUrl}/zh/trust/`);
    const trustTableText = await waitUntil(
      cdp,
      `(() => {
        const tbody = document.getElementById('trust-revocations-body');
        return tbody && tbody.textContent.includes('rev-2026-live-099') ? tbody.textContent : null;
      })()`,
      'trust live revocation table update',
    );
    assertions.push({ check: 'trust-live-table', status: 'pass', detail: 'rev-2026-live-099 rendered' });
    void trustTableText;

    // Check 7: /zh/publish/ offline native WebCrypto ML-DSA-65 proposal validator (valid + tampered)
    await navigate(cdp, `${server.baseUrl}/zh/publish/`);
    const validJson = JSON.stringify(demo.sampleSubmission);
    await evalJs(cdp, `(() => {
      document.getElementById('publish-json-input').value = ${JSON.stringify(validJson)};
      document.getElementById('publish-validate-btn').click();
    })()`);
    const pubPass = await waitUntil(
      cdp,
      `(() => {
        const b = document.getElementById('publish-status-badge');
        return b && b.textContent === 'VERIFIED' ? b.textContent : null;
      })()`,
      'offline valid proposal verification',
    );

    const tamperedSub = structuredClone(demo.sampleSubmission);
    tamperedSub.proposal.signed.summary = `${tamperedSub.proposal.signed.summary} [tampered]`;
    await evalJs(cdp, `(() => {
      document.getElementById('publish-json-input').value = ${JSON.stringify(JSON.stringify(tamperedSub))};
      document.getElementById('publish-validate-btn').click();
    })()`);
    const pubFail = await waitUntil(
      cdp,
      `(() => {
        const b = document.getElementById('publish-status-badge');
        const list = document.getElementById('publish-diagnostics');
        if (b && b.textContent === 'BLOCKED' && list?.textContent?.includes('SIGNATURE_INVALID')) {
          return b.textContent;
        }
        return null;
      })()`,
      'offline tampered proposal rejection',
    );
    assertions.push({ check: 'publish-offline-mldsa65', status: 'pass', detail: { pubPass, pubFail } });

    // Check 8: Responsive zero horizontal overflow at Desktop (1440px) and Mobile (390px)
    const desktopOverflow = await evalJs(cdp, `document.documentElement.scrollWidth > window.innerWidth`);
    if (desktopOverflow) throw new Error('Desktop 1440px horizontal overflow detected');

    await cdp.call('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    });
    for (const path of ['/zh/', '/zh/browse/', '/zh/pkg/stagecraft.camera-rig/', '/zh/trust/', '/zh/publish/']) {
      await navigate(cdp, `${server.baseUrl}${path}`);
      const overflow = await evalJs(cdp, `document.documentElement.scrollWidth > window.innerWidth`);
      if (overflow) throw new Error(`Mobile 390px horizontal overflow on ${path}`);
    }
    const mobilePublishShot = await captureScreenshot(cdp, 'publish-zh-mobile.png');
    await navigate(cdp, `${server.baseUrl}/zh/`);
    const mobileHomeShot = await captureScreenshot(cdp, 'home-zh-mobile.png');
    assertions.push({ check: 'responsive-no-overflow', status: 'pass' });

    if (cdp.consoleErrors.length > 0 || cdp.uncaughtExceptions.length > 0) {
      throw new Error(
        `Browser console/page errors: ${JSON.stringify({ consoleErrors: cdp.consoleErrors, uncaughtExceptions: cdp.uncaughtExceptions })}`,
      );
    }

    const ua = await evalJs(cdp, 'navigator.userAgent');
    process.stdout.write(JSON.stringify({
      ok: true,
      checkedAt: new Date().toISOString(),
      userAgent: ua,
      assertions,
      screenshots: [homeShot, browseShot, detailShot, mobilePublishShot, mobileHomeShot].filter(Boolean),
    }, null, 2) + '\n');
  } finally {
    cdp?.close();
    await stopChild(edgeProc);
    if (server) await server.close();
    await rm(distBase, { recursive: true, force: true });
    await rm(workDir, { recursive: true, force: true });
  }
}

run().catch(err => {
  console.error(err);
  process.exitCode = 1;
});

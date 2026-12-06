#!/usr/bin/env node
/**
 * 阶段 2/3 多引擎真实浏览器验证（Mozilla Firefox 无头 WebDriver BiDi）：
 * 零第三方依赖，经 Node 26 原生 WebSocket 驱动本机 /usr/bin/firefox 161.0.1，
 * 实测双语路由、主题持久化、Web Worker 搜索，以及实证探测 Firefox 原生 ML-DSA-65 支持度与 fail-closed 护栏。
 */
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateDemoV1Tree } from '../tools/site/generate-demo-v1.mjs';

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const SITE_DIR = join(REPO_ROOT, 'site');
const FIREFOX_BIN = process.env.FIREFOX_BIN ?? '/usr/bin/firefox';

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

async function startStaticServer({ siteDistDir, v1Dir }) {
  let overrideRevocations = null;

  const server = createServer(async (req, res) => {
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

async function connectBiDi(wsBaseUrl) {
  const ws = new WebSocket(`${wsBaseUrl}/session`);
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', () => rej(new Error('Firefox WebDriver BiDi connection failed')), { once: true });
  });

  let nextId = 0;
  const pending = new Map();
  const consoleErrors = [];

  ws.addEventListener('message', event => {
    const data = JSON.parse(String(event.data));
    if (data.id !== undefined) {
      const p = pending.get(data.id);
      if (!p) return;
      pending.delete(data.id);
      if (data.type === 'error' || data.error) {
        p.reject(new Error(`BiDi ${data.error ?? 'error'}: ${data.message ?? JSON.stringify(data)}`));
      } else {
        p.resolve(data.result);
      }
      return;
    }
    if (data.method === 'log.entryAdded' && data.params?.level === 'error') {
      consoleErrors.push(data.params.text ?? JSON.stringify(data.params));
    }
  });

  function send(method, params = {}) {
    const id = ++nextId;
    return new Promise((res, rej) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        rej(new Error(`BiDi timeout: ${method}`));
      }, 15_000);
      pending.set(id, {
        resolve: v => { clearTimeout(timer); res(v); },
        reject: err => { clearTimeout(timer); rej(err); },
      });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }

  return {
    send,
    consoleErrors,
    close() {
      for (const p of pending.values()) p.reject(new Error('BiDi closed'));
      pending.clear();
      try { ws.close(); } catch {}
    },
  };
}

async function evalJson(bidi, context, expr) {
  const res = await bidi.send('script.evaluate', {
    expression: `JSON.stringify((() => { return (${expr}); })())`,
    target: { context },
    awaitPromise: true,
    resultOwnership: 'none',
  });
  if (res.type === 'exception') {
    throw new Error(`Firefox JS exception: ${res.exceptionDetails?.text ?? JSON.stringify(res)}`);
  }
  if (!res.result || res.result.type !== 'string') return null;
  return JSON.parse(res.result.value);
}

async function waitUntil(bidi, context, expr, label, timeoutMs = 15_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const val = await evalJson(bidi, context, expr);
    if (val) return val;
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error(`Timed out waiting in Firefox: ${label}`);
}

async function navigate(bidi, context, url) {
  await bidi.send('browsingContext.navigate', {
    context,
    url,
    wait: 'complete',
  });
}

async function run() {
  const workDir = await mkdtemp(join(tmpdir(), 'weftale-shop-ff-'));
  const demoDir = join(workDir, 'demo');
  const profileDir = join(workDir, 'ff-profile');
  const distBase = join(SITE_DIR, '.demo-v1', `ff-${process.pid}-${Date.now()}`);
  const distDir = join(distBase, 'dist');
  await mkdir(profileDir, { recursive: true });
  await mkdir(distBase, { recursive: true });

  let server;
  let ffProc;
  let bidi;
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

    const wsBase = await new Promise((res, rej) => {
      ffProc = spawn(FIREFOX_BIN, [
        '--headless',
        '--profile',
        profileDir,
        '--remote-debugging-port',
        '0',
        'about:blank',
      ], { stdio: ['ignore', 'pipe', 'pipe'] });
      ffProc.once('exit', code => rej(new Error(`Firefox exited early: ${code}`)));
      const onLine = line => {
        const m = /WebDriver BiDi listening on (ws:\/\/[^\s]+)/.exec(line);
        if (m) res(m[1]);
      };
      readLines(ffProc.stderr, onLine);
      readLines(ffProc.stdout, onLine);
    });

    bidi = await connectBiDi(wsBase);
    await bidi.send('session.new', { capabilities: { alwaysMatch: { acceptInsecureCerts: true } } });
    await bidi.send('session.subscribe', { events: ['log.entryAdded'] });
    const tree = await bidi.send('browsingContext.getTree', {});
    const context = tree.contexts[0].context;

    await bidi.send('browsingContext.setViewport', {
      context,
      viewport: { width: 1440, height: 900 },
    });

    // 1. Root redirect + /zh/ initial verification state
    await navigate(bidi, context, `${server.baseUrl}/`);
    await waitUntil(bidi, context, `location.pathname === '/zh/' || location.pathname === '/en/'`, 'root locale redirect');

    await navigate(bidi, context, `${server.baseUrl}/zh/`);
    const trustState = await waitUntil(
      bidi,
      context,
      `(() => {
        const bar = document.getElementById('live-trust-bar');
        const st = bar?.getAttribute('data-trust-state');
        if (!st || st === 'checking') return null;
        return { status: st, text: document.getElementById('live-trust-text')?.textContent ?? '' };
      })()`,
      'Firefox live-trust-bar terminal state',
    );
    const nativeMlDsaSupported = trustState.status === 'verified';
    assertions.push({ check: 'firefox-live-trust-state', status: 'pass', detail: trustState });

    // 2. Theme + serious-mode persistence & locale subpath switch
    await evalJson(bidi, context, `(() => {
      document.querySelector('[data-theme-toggle]').click();
      document.querySelector('[data-effects-toggle]').click();
      return true;
    })()`);
    await navigate(bidi, context, `${server.baseUrl}/zh/pkg/atelier.amber-folio/`);
    const persisted = await evalJson(bidi, context, `({
      dark: document.documentElement.classList.contains('dark'),
      simple: document.documentElement.classList.contains('serious-mode')
    })`);
    if (!persisted.dark || !persisted.simple) {
      throw new Error(`Firefox theme/serious-mode did not persist: ${JSON.stringify(persisted)}`);
    }

    const enHref = await evalJson(bidi, context, `document.querySelector('[data-locale-switch="en"]').href`);
    await navigate(bidi, context, enHref);
    const enState = await evalJson(bidi, context, `({
      path: location.pathname,
      h1: document.querySelector('h1')?.textContent
    })`);
    if (enState.path !== '/en/pkg/atelier.amber-folio/' || enState.h1 !== 'Amber Folio 暖金纸页皮肤') {
      throw new Error(`Firefox locale switch mismatch: ${JSON.stringify(enState)}`);
    }
    assertions.push({ check: 'firefox-locale-and-theme', status: 'pass', detail: enState.path });

    // 3. Web Worker progressive shard search & filtering
    await navigate(bidi, context, `${server.baseUrl}/zh/browse/`);
    await waitUntil(bidi, context, `document.getElementById('shard-status-text')?.textContent?.includes('1 / 1')`, 'Firefox worker scan complete');

    await evalJson(bidi, context, `(() => {
      const inp = document.getElementById('browse-query');
      inp.value = '暖金';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`);
    const ffCjk = await waitUntil(
      bidi,
      context,
      `(() => {
        const cards = [...document.querySelectorAll('#browse-results [data-pkg-id]')].map(e => e.dataset.pkgId);
        return cards.length === 1 && cards[0] === 'atelier.amber-folio' ? cards : null;
      })()`,
      'Firefox CJK worker search',
    );

    await evalJson(bidi, context, `(() => {
      document.getElementById('browse-reset-btn').click();
      document.querySelector('input[name="kind"][value="mod"]').click();
      document.querySelector('input[name="env"][value="desktop"]').click();
      return true;
    })()`);
    const ffMod = await waitUntil(
      bidi,
      context,
      `(() => {
        const cards = [...document.querySelectorAll('#browse-results [data-pkg-id]')].map(e => e.dataset.pkgId);
        return cards.length === 1 && cards[0] === 'studio.desktop-bridge' ? cards : null;
      })()`,
      'Firefox filter intersection',
    );
    assertions.push({ check: 'firefox-worker-search', status: 'pass', detail: { ffCjk, ffMod } });

    // 4. Live revocation interception OR CRYPTO_UNAVAILABLE fail-closed check
    if (nativeMlDsaSupported) {
      const extraRev = await demo.signExtraRevocation({
        ruleId: 'rev-2026-ff-live-099',
        selector: { kind: 'id', id: 'atelier.amber-folio' },
        reason: 'vulnerability',
        notice: 'Post-build emergency revocation verified live in Firefox.',
        issuedAt: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
      });
      server.setRevocationsOverride(extraRev.bytes);

      await navigate(bidi, context, `${server.baseUrl}/zh/pkg/atelier.amber-folio/`);
      const ffRev = await waitUntil(
        bidi,
        context,
        `(() => {
          const b = document.getElementById('detail-revoked-banner');
          const webBtn = document.getElementById('handoff-web-btn');
          if (!b || b.hidden || !b.textContent.includes('rev-2026-ff-live-099')) return null;
          if (webBtn.getAttribute('aria-disabled') !== 'true' || webBtn.hasAttribute('href')) return null;
          return true;
        })()`,
        'Firefox live revocation block',
      );
      assertions.push({ check: 'firefox-mldsa65-live-revocation', status: 'pass', detail: ffRev });
    } else {
      await navigate(bidi, context, `${server.baseUrl}/zh/pkg/atelier.amber-folio/`);
      const lockedState = await waitUntil(
        bidi,
        context,
        `(() => {
          const bar = document.getElementById('live-trust-bar');
          const webBtn = document.getElementById('handoff-web-btn');
          const deskBtn = document.getElementById('handoff-desktop-btn');
          if (bar?.getAttribute('data-trust-state') !== 'crypto-unavailable') return null;
          if (webBtn.getAttribute('aria-disabled') !== 'true' || webBtn.hasAttribute('href')) return null;
          if (deskBtn.getAttribute('aria-disabled') !== 'true' || deskBtn.hasAttribute('href')) return null;
          return true;
        })()`,
        'Firefox fail-closed handoff lock under CRYPTO_UNAVAILABLE',
      );
      assertions.push({ check: 'firefox-fail-closed-crypto-unavailable', status: 'pass', detail: lockedState });
    }

    // 5. Offline publish validator check in Firefox
    await navigate(bidi, context, `${server.baseUrl}/zh/publish/`);
    await evalJson(bidi, context, `(() => {
      document.getElementById('publish-json-input').value = ${JSON.stringify(JSON.stringify(demo.sampleSubmission))};
      document.getElementById('publish-validate-btn').click();
      return true;
    })()`);
    const pubBadge = await waitUntil(
      bidi,
      context,
      `(() => {
        const b = document.getElementById('publish-status-badge')?.textContent;
        return b === 'VERIFIED' || b === 'CRYPTO_UNAVAILABLE' || b === 'BLOCKED' ? b : null;
      })()`,
      'Firefox publish validator status',
    );
    const expectedPub = nativeMlDsaSupported ? 'VERIFIED' : 'CRYPTO_UNAVAILABLE';
    if (pubBadge !== expectedPub) {
      throw new Error(`Expected Firefox publish badge ${expectedPub}, got ${pubBadge}`);
    }
    assertions.push({ check: 'firefox-publish-validator', status: 'pass', detail: pubBadge });

    // 6. Responsive desktop + 390px mobile zero overflow
    await bidi.send('browsingContext.setViewport', {
      context,
      viewport: { width: 390, height: 844 },
    });
    for (const path of ['/zh/', '/zh/browse/', '/zh/pkg/stagecraft.camera-rig/', '/zh/trust/', '/zh/publish/']) {
      await navigate(bidi, context, `${server.baseUrl}${path}`);
      const overflow = await evalJson(bidi, context, `document.documentElement.scrollWidth > window.innerWidth`);
      if (overflow) throw new Error(`Firefox mobile 390px overflow on ${path}`);
    }
    assertions.push({ check: 'firefox-mobile-no-overflow', status: 'pass' });

    if (bidi.consoleErrors.length > 0) {
      throw new Error(`Firefox console errors: ${JSON.stringify(bidi.consoleErrors)}`);
    }

    const ua = await evalJson(bidi, context, `navigator.userAgent`);
    process.stdout.write(JSON.stringify({
      ok: true,
      checkedAt: new Date().toISOString(),
      userAgent: ua,
      nativeMlDsaSupported,
      assertions,
    }, null, 2) + '\n');
  } finally {
    try { await bidi?.send('session.end', {}); } catch {}
    bidi?.close();
    await stopChild(ffProc);
    if (server) await server.close();
    await rm(distBase, { recursive: true, force: true });
    await rm(workDir, { recursive: true, force: true });
  }
}

run().catch(err => {
  console.error(err);
  process.exitCode = 1;
});

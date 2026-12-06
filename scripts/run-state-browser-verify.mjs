#!/usr/bin/env node
/**
 * 阶段 0：在隔离临时 Edge 资料目录中执行双页面 IndexedDB CAS 浏览器实测。
 * 零第三方依赖，使用 Node 26 原生 WebSocket 与 fetch 经 CDP 驱动真实用户手势点击。
 */
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const EDGE_BIN = process.env.EDGE_BIN ?? '/usr/bin/microsoft-edge';
const TIMEOUT_MS = 30_000;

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
  await new Promise((resolveOpen, rejectOpen) => {
    ws.addEventListener('open', resolveOpen, { once: true });
    ws.addEventListener('error', () => rejectOpen(new Error('CDP WebSocket 连接失败')), { once: true });
  });
  let nextId = 0;
  const pending = new Map();
  const eventWaiters = new Map();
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
    if (data.method) {
      const listeners = eventWaiters.get(data.method);
      if (listeners) {
        for (const fn of [...listeners]) fn(data.params);
      }
    }
  });
  function call(method, params = {}) {
    const id = ++nextId;
    return new Promise((resolveCall, rejectCall) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        rejectCall(new Error(`CDP 调用超时: ${method}`));
      }, 10_000);
      pending.set(id, {
        resolve: res => { clearTimeout(timer); resolveCall(res); },
        reject: err => { clearTimeout(timer); rejectCall(err); },
      });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }
  function waitEvent(method, timeoutMs = 10_000) {
    return new Promise((resolveEvt, rejectEvt) => {
      const listeners = eventWaiters.get(method) ?? new Set();
      eventWaiters.set(method, listeners);
      const timer = setTimeout(() => {
        listeners.delete(onEvent);
        rejectEvt(new Error(`等待 CDP 事件超时: ${method}`));
      }, timeoutMs);
      function onEvent(params) {
        clearTimeout(timer);
        listeners.delete(onEvent);
        resolveEvt(params);
      }
      listeners.add(onEvent);
    });
  }
  return {
    call,
    waitEvent,
    close() {
      for (const item of pending.values()) item.reject(new Error('CDP 连接已关闭'));
      pending.clear();
      try { ws.close(); } catch {}
    },
  };
}

async function run() {
  const userDataDir = await mkdtemp(join(tmpdir(), 'weftale-shop-edge-'));
  let serverProc;
  let edgeProc;
  let cdp;
  try {
    let resolveUrl, resolveReport, rejectServer;
    const urlPromise = new Promise((res, rej) => { resolveUrl = res; rejectServer = rej; });
    const reportPromise = new Promise(res => { resolveReport = res; });

    serverProc = spawn(process.execPath, ['scripts/state-browser-server.mjs'], {
      cwd: ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    serverProc.once('exit', code => rejectServer(new Error(`验证服务器提前退出: ${code}`)));
    readLines(serverProc.stdout, line => {
      try {
        const parsed = JSON.parse(line);
        if (parsed.url) resolveUrl(parsed.url);
        if (parsed.browserReport) resolveReport(parsed.browserReport);
      } catch {}
    });

    const targetUrl = await Promise.race([
      urlPromise,
      new Promise((_, rej) => setTimeout(() => rej(new Error('等待本地验证服务器 URL 超时')), 10_000)),
    ]);

    let resolveWs;
    const browserWsPromise = new Promise((res, rej) => {
      resolveWs = res;
      edgeProc = spawn(EDGE_BIN, [
        '--headless=new',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-popup-blocking',
        '--disable-extensions',
        '--remote-debugging-port=0',
        `--user-data-dir=${userDataDir}`,
        'about:blank',
      ], { stdio: ['ignore', 'pipe', 'pipe'] });
      edgeProc.once('exit', code => rej(new Error(`Edge 提前退出: ${code}`)));
      readLines(edgeProc.stderr, line => {
        const match = /DevTools listening on (ws:\/\/[^\s]+)/.exec(line);
        if (match) res(match[1]);
      });
    });

    const browserWsUrl = await Promise.race([
      browserWsPromise,
      new Promise((_, rej) => setTimeout(() => rej(new Error('等待 Edge DevTools 端口超时')), 15_000)),
    ]);
    const cdpOrigin = new URL(browserWsUrl).host;
    let targets = await fetch(`http://${cdpOrigin}/json/list`).then(r => r.json());
    let pageTarget = targets.find(t => t.type === 'page' && t.webSocketDebuggerUrl);
    if (!pageTarget) {
      pageTarget = await fetch(`http://${cdpOrigin}/json/new?about:blank`, { method: 'PUT' }).then(r => r.json());
    }
    if (!pageTarget?.webSocketDebuggerUrl) throw new Error('无法获取 Edge 页面调试端点');

    cdp = await connectCdp(pageTarget.webSocketDebuggerUrl);
    await cdp.call('Page.enable');
    await cdp.call('Runtime.enable');

    const loadDone = cdp.waitEvent('Page.loadEventFired', 10_000);
    await cdp.call('Page.navigate', { url: targetUrl });
    await loadDone;

    const rectEval = await cdp.call('Runtime.evaluate', {
      expression: `(() => {
        const btn = document.querySelector('#start');
        if (!btn) return null;
        const r = btn.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, width: r.width, height: r.height };
      })()`,
      returnByValue: true,
    });
    const rect = rectEval?.result?.value;
    if (!rect || rect.width <= 0 || rect.height <= 0) {
      throw new Error('页面未渲染可点击的 #start 按钮');
    }

    await cdp.call('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: rect.x,
      y: rect.y,
      button: 'left',
      clickCount: 1,
    });
    await cdp.call('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: rect.x,
      y: rect.y,
      button: 'left',
      clickCount: 1,
    });

    const report = await Promise.race([
      reportPromise,
      new Promise((_, rej) => setTimeout(() => rej(new Error('等待双页面 IndexedDB 验证报告超时')), TIMEOUT_MS)),
    ]);

    if (report?.status !== 'passed' || !Array.isArray(report.checks) ||
        report.checks.length !== 7 || !report.checks.every(c => c.status === 'passed') ||
        report.databaseDeleted !== true) {
      throw new Error(`双页面浏览器验收未满足通过条件: ${JSON.stringify(report)}`);
    }

    process.stdout.write(JSON.stringify({ ok: true, targetUrl, report }, null, 2) + '\n');
  } finally {
    cdp?.close();
    await stopChild(edgeProc);
    await stopChild(serverProc);
    await rm(userDataDir, { recursive: true, force: true });
  }
}

run().catch(error => {
  process.stderr.write(JSON.stringify({ ok: false, error: String(error?.message ?? error) }) + '\n');
  process.exitCode = 1;
});

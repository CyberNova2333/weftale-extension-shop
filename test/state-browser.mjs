import { indexedDbRegistryStorage } from '../src/storage/indexeddb.mjs';
import { normalizeRegistryState } from '../src/state/state.mjs';

const output = document.querySelector('#results');
const start = document.querySelector('#start');
const parameters = new URLSearchParams(location.search);
const isWorker = parameters.get('worker') === '1';
function ensure(value, message) { if (!value) throw new Error(message); }
function problem(error) { return { name: error?.name, code: error?.code, message: String(error?.message ?? error) }; }

if (isWorker) {
  start.hidden = true;
  document.title = 'Registry CAS 第二页面';
  output.textContent = '第二页面已启动，使用独立 IndexedDB 连接。';
  const storage = indexedDbRegistryStorage({ databaseName: parameters.get('database') });
  window.addEventListener('message', async event => {
    if (event.source !== window.opener || event.origin !== location.origin || event.data?.type !== 'registry-storage-test') return;
    const { id, method, expected, next } = event.data;
    try {
      let result;
      if (method === 'load') result = await storage.load();
      else if (method === 'cas') result = await storage.compareExchange(expected, next);
      else throw new Error('未知测试请求');
      event.source.postMessage({ type: 'registry-storage-answer', id, result }, location.origin);
    } catch (error) {
      event.source.postMessage({ type: 'registry-storage-answer', id, error: problem(error) }, location.origin);
    }
  });
  window.opener?.postMessage({ type: 'registry-storage-ready' }, location.origin);
} else {
  start.addEventListener('click', () => { start.disabled = true; void run(); }, { once: true });
}

async function run() {
  const databaseName = 'adv-registry-smoke-' + crypto.randomUUID();
  const report = {
    checkedAt: new Date().toISOString(), userAgent: navigator.userAgent,
    secureContext: isSecureContext, contexts: '两个独立顶层 Window，同源且同存储分区',
    scope: '真实 IndexedDB 完整状态 CAS；密码学控制器另由 Node 真实签名测试覆盖',
    checks: [], databaseDeleted: false,
  };
  let other;
  let sequence = 0;
  let ready;
  let readyTimer;
  const waiting = new Map();
  const onMessage = event => {
    if (event.origin !== location.origin || event.source !== other) return;
    if (event.data?.type === 'registry-storage-ready') { clearTimeout(readyTimer); ready?.(); }
    if (event.data?.type === 'registry-storage-answer') {
      const pending = waiting.get(event.data.id);
      if (!pending) return;
      waiting.delete(event.data.id);
      clearTimeout(pending.timer);
      if (event.data.error) pending.reject(Object.assign(new Error(event.data.error.message), event.data.error));
      else pending.resolve(event.data.result);
    }
  };
  const waitReady = () => new Promise((resolve, reject) => {
    ready = resolve;
    readyTimer = setTimeout(() => reject(new Error('第二页面未应答')), 10000);
  });
  const remote = (method, expected, next) => new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => { waiting.delete(id); reject(new Error('第二页面请求超时')); }, 10000);
    waiting.set(id, { resolve, reject, timer });
    other.postMessage({ type: 'registry-storage-test', id, method, expected, next }, location.origin);
  });
  const check = async (name, operation) => {
    await operation();
    report.checks.push({ name, status: 'passed' });
    output.textContent = JSON.stringify(report, null, 2);
  };
  async function mustReject(operation, code) {
    let error;
    try { await operation(); } catch (caught) { error = caught; }
    ensure(error?.code === code, '未按预期拒绝：' + code);
  }
  const raw = operation => new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName, 1);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const transaction = db.transaction('state', 'readwrite');
      operation(transaction.objectStore('state'));
      transaction.oncomplete = () => { db.close(); resolve(); };
      transaction.onerror = transaction.onabort = () => { db.close(); reject(transaction.error); };
    };
  });
  try {
    ensure(isSecureContext, '需要安全上下文');
    window.addEventListener('message', onMessage);
    const started = waitReady();
    other = window.open('./state-browser.html?worker=1&database=' + encodeURIComponent(databaseName), '_blank');
    ensure(other, '浏览器阻止第二页面；须由按钮的真实点击触发');
    await started;
    const storage = indexedDbRegistryStorage({ databaseName });
    const response = await fetch('./state-browser-fixtures.json', { cache: 'no-store', credentials: 'omit' });
    ensure(response.ok, '公开状态夹具读取失败');
    const initial = await response.json();
    let committed;
    await check('两个页面从空库并发初始化，恰有一次提交', async () => {
      const outcomes = await Promise.all([storage.compareExchange(null, initial), remote('cas', null, initial)]);
      ensure(outcomes.filter(Boolean).length === 1, '初始化没有形成真实 CAS');
      ensure((await storage.load()).revision === 1, '初始状态未持久化');
    });
    await check('相同旧快照、不同完整状态并发提交，恰有一方成功', async () => {
      const [a, b] = await Promise.all([storage.load(), remote('load')]);
      const nextA = { ...a, revision: 2, clockHighWater: a.clockHighWater + 1 };
      const nextB = { ...b, revision: 2, clockHighWater: b.clockHighWater + 2 };
      const outcomes = await Promise.all([storage.compareExchange(a, nextA), remote('cas', b, nextB)]);
      ensure(outcomes.filter(Boolean).length === 1, '两个窗口同时写入成功');
      committed = await storage.load();
      ensure(committed.clockHighWater === (outcomes[0] ? nextA : nextB).clockHighWater, '失败的一方覆盖了获胜状态');
    });
    await check('revision 相同但完整旧状态不同，仍拒绝比较保存', async () => {
      const wrong = structuredClone(committed);
      wrong.clockHighWater++;
      ensure(!await storage.compareExchange(wrong, { ...wrong, revision: wrong.revision + 1 }), '只比较 revision 而遗漏完整状态');
      ensure(normalizeRegistryState(await storage.load()).canonical === normalizeRegistryState(committed).canonical, '冲突改变了状态');
    });
    await check('错误 revision 与降低时钟高水位在写入前拒绝', async () => {
      await mustReject(() => storage.compareExchange(committed, committed), 'STATE_INVALID');
      await mustReject(() => storage.compareExchange(committed, { ...committed, revision: committed.revision + 1, clockHighWater: 0 }), 'STATE_INVALID');
    });
    await check('适配器 await 前复制输入，随后突变不能替换待提交内容', async () => {
      const expected = structuredClone(committed);
      const next = structuredClone(committed);
      next.revision++;
      next.clockHighWater++;
      const preserved = normalizeRegistryState(next).canonical;
      const pending = storage.compareExchange(expected, next);
      expected.clockHighWater += 1000;
      next.root.document.signed.version = 999;
      ensure(await pending, '正确快照没有成功写入');
      committed = await storage.load();
      ensure(normalizeRegistryState(committed).canonical === preserved, '调用者改写渗入了待提交内容');
    });
    await check('第二页面重新读取后可重试，页面重载仍保留完成的提交', async () => {
      const latest = await remote('load');
      ensure(await remote('cas', latest, { ...latest, revision: latest.revision + 1, clockHighWater: latest.clockHighWater + 1 }), '冲突后的重读重试失败');
      committed = await storage.load();
      const restarted = waitReady();
      other.location.reload();
      await restarted;
      ensure(normalizeRegistryState(await remote('load')).canonical === normalizeRegistryState(committed).canonical, '重载丢失状态');
    });
    await check('损坏持久状态不会降级成空库或被 CAS 覆盖', async () => {
      const corrupt = structuredClone(committed);
      delete corrupt.revocations.recoveryOnly;
      await raw(store => store.put(corrupt, 'weftale.official'));
      await mustReject(() => storage.load(), 'STATE_INVALID');
      await mustReject(() => remote('cas', null, initial), 'STATE_INVALID');
      await raw(store => store.put(committed, 'weftale.official'));
    });
    report.status = 'passed';
  } catch (error) {
    report.status = 'failed';
    report.error = problem(error);
  } finally {
    clearTimeout(readyTimer);
    window.removeEventListener('message', onMessage);
    other?.close();
    for (const pending of waiting.values()) { clearTimeout(pending.timer); pending.reject(new Error('测试结束')); }
    waiting.clear();
    try {
      await new Promise((resolve, reject) => {
        const request = indexedDB.deleteDatabase(databaseName);
        request.onsuccess = resolve;
        request.onerror = () => reject(request.error);
        request.onblocked = () => reject(new Error('测试数据库删除被阻挡'));
      });
      report.databaseDeleted = true;
    } catch (error) { report.cleanupError = problem(error); report.status = 'failed'; }
  }
  output.textContent = JSON.stringify(report, null, 2);
  output.dataset.state = report.status;
  document.title = report.status === 'passed' ? 'Registry 双页面 CAS 验证通过' : 'Registry 双页面 CAS 验证失败';
  try { await fetch('./state-browser-report', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(report) }); }
  catch {}
}

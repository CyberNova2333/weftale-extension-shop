import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { createRegistryTrust } from '../src/state/controller.mjs';
import { verifyRecoveryBaseline } from '../src/state/recovery.mjs';
import { normalizeRegistryState, REGISTRY_STATE_LIMITS } from '../src/state/state.mjs';
import { canonicalize } from '../src/protocol/json.mjs';
import { acceptRevocationList } from '../src/protocol/verify.mjs';
import {
  NOW, clone, createFixtures, envelope, hash, jsonBytes, jsonRef, nodeFallback, signBody,
} from './crypto-fixtures.mjs';

let f;
before(() => { f = createFixtures(); });
const crypto = { subtle: webcrypto.subtle, fallback: nodeFallback };
const code = value => error => error?.name === 'RegistryError' && error.code === value;

/** 只用于控制器事务测试；真实 IndexedDB 的跨页面行为由 state-browser 覆盖。 */
function memory(initial = null) {
  const cell = { value: initial ? clone(initial) : null, saves: [], attempts: 0, beforeSave: null, afterSave: null, beforeLoad: null };
  cell.storage = {
    async load() {
      if (cell.beforeLoad) await cell.beforeLoad();
      return cell.value === null ? null : clone(cell.value);
    },
    async compareExchange(expected, next) {
      const a = expected === null ? null : normalizeRegistryState(expected);
      const b = normalizeRegistryState(next);
      cell.attempts++;
      if (cell.beforeSave) await cell.beforeSave(a?.state ?? null, b.state);
      const current = cell.value === null ? null : normalizeRegistryState(cell.value);
      if ((current?.canonical ?? null) !== (a?.canonical ?? null)) return false;
      assert.equal(b.state.revision, (a?.state.revision ?? 0) + 1);
      cell.value = clone(b.state);
      cell.saves.push(clone(b.state));
      if (cell.afterSave) await cell.afterSave(b.state);
      return true;
    },
  };
  return cell;
}
function controller(cell, clock = { now: NOW }, anchor = f.root) {
  return createRegistryTrust({ storage: cell.storage, anchor, crypto, now: () => clock.now });
}
const signedHead = (patch = {}) => envelope({ ...clone(f.headBody), ...patch }, 'catalog', f.keys.catalog);
const signedRev = (patch = {}) => envelope({ ...clone(f.revocationBody), ...patch }, 'revocation', f.keys.revocation);
function rule(id = 'rule-one', notice = '已确认恶意包', issuedAt = '2026-12-04T10:00:00Z') {
  return { ruleId: id, selector: { kind: 'id', id: 'paper.blocked' }, reason: 'malware', notice, issuedAt };
}
function signedRoot(version, patch = {}) {
  const body = { ...clone(f.root.signed), version, ...patch };
  return { signed: body, signatures: f.roots.slice(0, 2).map(key => signBody(body, 'root', key)) };
}
function recovery(version = 2, entries = [rule('reconstructed', '独立日志重建', '2026-12-04T00:00:00Z')], patch = {}) {
  const baseline = signedRev({
    rootVersion: version, sequence: 2, entries,
    issuedAt: '2026-12-04T00:00:00Z', expiresAt: '2026-12-04T06:00:00Z',
  });
  const root = signedRoot(version, { recoveryRevocations: jsonRef(baseline), minRevocationSequence: 2, ...patch });
  return { root, recoveryBaseline: baseline };
}
function gate() {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
}

test('初始化只持久化真实可信锚；状态与返回值冻结且没有安装授权', async () => {
  const cell = memory(), trust = controller(cell);
  const snapshot = await trust.snapshot();
  assert.equal(snapshot.revision, 1);
  assert.equal(snapshot.root.sha256, hash(jsonBytes(f.root)));
  assert.equal(Object.isFrozen(snapshot.root.document.signed.roles.root.keyIds), true);
  const status = await trust.status();
  assert.equal(status.metadataReady, false);
  assert.deepEqual(status.reasons, ['CATALOG_MISSING', 'REVOCATIONS_MISSING']);
  assert.equal(Object.hasOwn(status, 'permit'), false);
  assert.equal(cell.saves.length, 1);
});

test('目录与新鲜吊销齐全才就绪；过期保留水位且状态转为不可用', async () => {
  const cell = memory(), clock = { now: NOW }, trust = controller(cell, clock);
  await trust.acceptCatalog(f.head);
  await trust.acceptRevocations(f.revocation);
  assert.equal((await trust.status()).metadataReady, true);
  clock.now = Date.parse('2026-12-04T17:00:00Z');
  const status = await trust.status();
  assert.equal(status.metadataReady, false);
  assert.ok(status.reasons.includes('REVOCATIONS_EXPIRED'));
  assert.equal(cell.value.revocations.watermark.sequence, 1);
  assert.equal(cell.value.clockHighWater, clock.now);
});

test('同一空存储并发初始化及并发目录更新不会覆盖较高序号', async () => {
  const cell = memory(), a = controller(cell), b = controller(cell);
  await Promise.all([a.snapshot(), b.snapshot()]);
  assert.equal(cell.saves.length, 1);
  const results = await Promise.allSettled([a.acceptCatalog(signedHead({ sequence: 2 })), b.acceptCatalog(signedHead({ sequence: 3 }))]);
  assert.equal(results[1].status, 'fulfilled');
  assert.equal(cell.value.catalog.watermark.sequence, 3);
  if (results[0].status === 'rejected') assert.equal(results[0].reason.code, 'METADATA_ROLLBACK');
});

test('CAS 冲突后重新验收，不能提交验证期间已经陈旧的目录', async () => {
  const cell = memory(), a = controller(cell), b = controller(cell);
  await a.snapshot();
  let once = true;
  cell.beforeSave = async (_old, next) => {
    if (once && next.catalog?.watermark.sequence === 2) {
      once = false;
      await b.acceptCatalog(signedHead({ sequence: 3 }));
    }
  };
  await assert.rejects(a.acceptCatalog(signedHead({ sequence: 2 })), code('METADATA_ROLLBACK'));
  assert.equal(cell.value.catalog.watermark.sequence, 3);
});

test('冲突期间增加的吊销不可由旧候选丢掉；日常删除/修改规则均拒绝', async () => {
  const cell = memory(), a = controller(cell), b = controller(cell);
  await a.acceptRevocations(f.revocation);
  let once = true;
  cell.beforeSave = async (_old, next) => {
    if (once && next.revocations?.watermark.sequence === 2) {
      once = false;
      await b.acceptRevocations(signedRev({ sequence: 3, entries: [rule()] }));
    }
  };
  await assert.rejects(a.acceptRevocations(signedRev({ sequence: 2 })), code('METADATA_ROLLBACK'));
  await assert.rejects(a.acceptRevocations(signedRev({ sequence: 4 })), code('METADATA_ROLLBACK'));
  await assert.rejects(a.acceptRevocations(signedRev({ sequence: 4, entries: [rule('rule-one', '被篡改')] })), code('METADATA_ROLLBACK'));
  await a.acceptRevocations(signedRev({ sequence: 4, entries: [rule(), rule('rule-two')] }));
  assert.equal(cell.value.revocations.document.signed.entries.length, 2);
});

test('目录下限约束吊销验收和就绪；不能只看根下限', async () => {
  const cell = memory(), trust = controller(cell);
  await trust.acceptRevocations(f.revocation);
  await trust.acceptCatalog(signedHead({ minRevocationSequence: 3 }));
  assert.ok((await trust.status()).reasons.includes('REVOCATIONS_BELOW_CATALOG_FLOOR'));
  await assert.rejects(trust.acceptRevocations(signedRev({ sequence: 2 })), code('METADATA_ROLLBACK'));
  await trust.acceptRevocations(signedRev({ sequence: 3 }));
  assert.equal((await trust.status()).metadataReady, true);
});

test('常规换根保留全部水位和规则，但历史根在线文稿不算当前就绪', async () => {
  const cell = memory(), trust = controller(cell);
  await trust.acceptCatalog(signedHead({ sequence: 42 }));
  await trust.acceptRevocations(signedRev({ sequence: 9, entries: [rule()] }));
  await trust.acceptRoots([{ root: signedRoot(2) }]);
  assert.equal(cell.value.catalog.watermark.sequence, 42);
  assert.equal(cell.value.revocations.document.signed.entries.length, 1);
  assert.ok((await trust.status()).reasons.includes('REVOCATIONS_ROOT_MISMATCH'));
  await assert.rejects(trust.acceptRevocations(signedRev({ rootVersion: 2, sequence: 9, entries: [rule()] })), code('METADATA_ROLLBACK'));
  await assert.rejects(trust.acceptRevocations(signedRev({ rootVersion: 2, sequence: 10 })), code('METADATA_ROLLBACK'));
  await trust.acceptRevocations(signedRev({ rootVersion: 2, sequence: 10, entries: [rule()] }));
  await trust.acceptCatalog(signedHead({ rootVersion: 2, sequence: 43 }));
  assert.equal((await trust.status()).metadataReady, true);
});

test('跳根、同版本异文与常规下限回退不改变旧状态', async () => {
  const cell = memory(), trust = controller(cell);
  const initial = await trust.snapshot();
  for (const root of [signedRoot(3), signedRoot(1, { minCatalogSequence: 2 }), signedRoot(2, { minCatalogSequence: 0 })]) {
    await assert.rejects(trust.acceptRoots([{ root }]), code('METADATA_ROLLBACK'));
  }
  assert.equal(normalizeRegistryState(cell.value).canonical, normalizeRegistryState(initial).canonical);
});

test('恢复原子重设超大旧水位和伪封禁，存档基线不能充当新鲜在线文稿', async () => {
  const cell = memory(), trust = controller(cell), update = recovery();
  await trust.acceptCatalog(signedHead({ sequence: 7000 }));
  await trust.acceptRevocations(signedRev({ sequence: 5000, entries: [rule('false-ban')] }));
  const before = cell.saves.length;
  const saved = await trust.acceptRoots([update]);
  assert.equal(cell.saves.length, before + 1);
  assert.equal(saved.root.document.signed.version, 2);
  assert.equal(saved.catalog, null);
  assert.equal(saved.revocations.watermark.sequence, 2);
  assert.equal(saved.lastRecovery.baselineSha256, update.root.signed.recoveryRevocations.sha256);
  assert.equal(saved.revocations.document.signed.entries[0].ruleId, 'reconstructed');
  const status = await trust.status();
  assert.ok(status.reasons.includes('REVOCATIONS_EXPIRED'));
  await assert.rejects(acceptRevocationList(update.recoveryBaseline, {
    ...crypto, now: NOW, trustedRoot: update.root,
  }), code('METADATA_EXPIRED'));
  await assert.rejects(trust.acceptRevocations(signedRev({ sequence: 5001 })), code('METADATA_ROLLBACK'));
});

test('同恢复根重交不清空后来已接受的目录和吊销；重新创建控制器仍保留', async () => {
  const cell = memory(), trust = controller(cell), update = recovery();
  await trust.acceptRoots([update]);
  const entries = update.recoveryBaseline.signed.entries;
  await trust.acceptRevocations(signedRev({ rootVersion: 2, sequence: 3, entries }));
  await trust.acceptCatalog(signedHead({ rootVersion: 2, sequence: 8, minRevocationSequence: 3 }));
  await trust.acceptRoots([update]);
  const restarted = controller(cell);
  assert.equal((await restarted.status()).metadataReady, true);
  assert.equal(cell.value.catalog.watermark.sequence, 8);
  assert.equal(cell.value.revocations.watermark.sequence, 3);
});

test('空库恢复锚拒绝；已有完整恢复状态可由相同锚继续读取', async () => {
  const update = recovery(), empty = memory();
  await assert.rejects(controller(empty, { now: NOW }, update.root).snapshot(), code('RECOVERY_REQUIRED'));
  assert.equal(empty.value, null);
  const cell = memory(), trust = controller(cell);
  await trust.acceptRoots([update]);
  const sameAnchor = controller(cell, { now: NOW }, update.root);
  assert.equal((await sameAnchor.snapshot()).lastRecovery.rootVersion, 2);
});

test('当前恢复根缺失/陈旧标记或基线水位均作为损坏状态拒绝', async () => {
  const cell = memory(), trust = controller(cell), update = recovery();
  await trust.acceptRoots([update]);
  const saved = clone(cell.value);
  for (const mutate of [
    state => { state.lastRecovery = null; },
    state => { state.lastRecovery.rootVersion = 1; },
    state => { state.revocations = null; },
  ]) {
    cell.value = clone(saved);
    mutate(cell.value);
    await assert.rejects(trust.snapshot(), code('STATE_INVALID'));
  }
});

test('恢复缺材料、引用错误、精确序号不匹配时旧状态完整', async () => {
  const cell = memory(), trust = controller(cell), update = recovery();
  const old = await trust.snapshot();
  await assert.rejects(trust.acceptRoots([{ root: update.root }]), code('RECOVERY_REQUIRED'));
  const wrong = clone(update.recoveryBaseline);
  wrong.signed.entries[0].notice = '被替换';
  await assert.rejects(trust.acceptRoots([{ root: update.root, recoveryBaseline: wrong }]), code('HASH_MISMATCH'));
  const seq = signedRev({ rootVersion: 2, sequence: 3 });
  const seqRoot = signedRoot(2, { recoveryRevocations: jsonRef(seq), minRevocationSequence: 2 });
  await assert.rejects(trust.acceptRoots([{ root: seqRoot, recoveryBaseline: seq }]), code('RECOVERY_INVALID'));
  assert.equal(normalizeRegistryState(cell.value).canonical, normalizeRegistryState(old).canonical);
});

test('恢复专用原语仍拒新根未授权角色、未来签发和无恢复指令', async () => {
  const update = recovery();
  const body = clone(update.recoveryBaseline.signed);
  const wrongRoleKey = envelope(body, 'revocation', f.keys.release);
  const root = signedRoot(2, { recoveryRevocations: jsonRef(wrongRoleKey), minRevocationSequence: 2 });
  await assert.rejects(verifyRecoveryBaseline(wrongRoleKey, { ...crypto, trustedRoot: root, now: NOW }), code('SIGNATURE_INVALID'));
  const future = signedRev({ rootVersion: 2, sequence: 2, issuedAt: '2026-12-04T13:00:00Z', expiresAt: '2026-12-04T18:00:00Z' });
  const futureRoot = signedRoot(2, { recoveryRevocations: jsonRef(future), minRevocationSequence: 2 });
  await assert.rejects(verifyRecoveryBaseline(future, { ...crypto, trustedRoot: futureRoot, now: NOW }), code('METADATA_INVALID'));
  await assert.rejects(verifyRecoveryBaseline(update.recoveryBaseline, { ...crypto, trustedRoot: f.root, now: NOW }), code('RECOVERY_REQUIRED'));
});

test('过期中间恢复根与最终有效根整链只提交一次，最后一步失败不留半状态', async () => {
  const cell = memory(), trust = controller(cell);
  const initial = await trust.snapshot();
  const update = recovery(2, undefined, { expiresAt: '2026-12-04T06:00:00Z' });
  await assert.rejects(trust.acceptRoots([update, { root: signedRoot(4) }]), code('METADATA_ROLLBACK'));
  assert.equal(normalizeRegistryState(cell.value).canonical, normalizeRegistryState(initial).canonical);
  await assert.rejects(trust.acceptRoots([update]), code('METADATA_EXPIRED'));
  const before = cell.saves.length;
  const saved = await trust.acceptRoots([update, { root: signedRoot(3, { minRevocationSequence: 2 }) }]);
  assert.equal(cell.saves.length, before + 1);
  assert.equal(saved.root.document.signed.version, 3);
  assert.equal(saved.lastRecovery.rootVersion, 2);
  assert.equal(saved.revocations.watermark.rootVersion, 2);
  assert.equal((await trust.status()).metadataReady, false);
});

test('恢复 CAS 失败后重读；他方已完成恢复和新目录时不得再次清空', async () => {
  const cell = memory(), a = controller(cell), b = controller(cell), update = recovery();
  await a.snapshot();
  let once = true;
  cell.beforeSave = async (_old, next) => {
    if (once && next.root.document.signed.version === 2) {
      once = false;
      await b.acceptRoots([update]);
      await b.acceptRevocations(signedRev({ rootVersion: 2, sequence: 3, entries: update.recoveryBaseline.signed.entries }));
      await b.acceptCatalog(signedHead({ rootVersion: 2, sequence: 10 }));
    }
  };
  await a.acceptRoots([update]);
  assert.equal(cell.value.catalog.watermark.sequence, 10);
  assert.equal(cell.value.revocations.watermark.sequence, 3);
});

test('持久化异常不报告接受且完整旧状态保留', async () => {
  const cell = memory(), trust = controller(cell), update = recovery();
  const old = await trust.snapshot();
  cell.beforeSave = async () => { throw new Error('disk full'); };
  await assert.rejects(trust.acceptRoots([update]), /disk full/);
  assert.equal(normalizeRegistryState(cell.value).canonical, normalizeRegistryState(old).canonical);
});

test('明显时钟回拨拒绝；小回拨不能降低已记忆高水位', async () => {
  const cell = memory(), clock = { now: NOW }, trust = controller(cell, clock);
  await trust.snapshot();
  clock.now -= 2 * 60 * 1000;
  await trust.acceptCatalog(f.head);
  assert.equal(cell.value.clockHighWater, NOW);
  clock.now = NOW - 300001;
  await assert.rejects(trust.snapshot(), code('CLOCK_ROLLBACK'));
  assert.ok((await trust.status()).reasons.includes('CLOCK_ROLLBACK'));
  await assert.rejects(trust.acceptRevocations(f.revocation), code('CLOCK_ROLLBACK'));
});

test('读取等待期间大幅前跳会再次持久化，之后回拨不能漏检', async () => {
  const cell = memory(), clock = { now: NOW }, trust = controller(cell, clock);
  await trust.snapshot();
  clock.now += 1;
  let once = true;
  cell.afterSave = async () => {
    if (once) { once = false; await Promise.resolve(); clock.now += 600000; }
  };
  const snapshot = await trust.snapshot();
  assert.equal(snapshot.clockHighWater, clock.now);
  clock.now = NOW;
  await assert.rejects(trust.snapshot(), code('CLOCK_ROLLBACK'));
});

test('写入等待期间大幅前跳也持久化；过期拒绝仍不回滚安全水位', async () => {
  const cell = memory(), clock = { now: NOW }, trust = controller(cell, clock);
  await trust.snapshot();
  let once = true;
  cell.afterSave = async next => {
    if (once && next.catalog) { once = false; clock.now += 600000; }
  };
  await trust.acceptCatalog(f.head);
  assert.equal(cell.value.clockHighWater, clock.now);
  clock.now = NOW;
  await assert.rejects(trust.snapshot(), code('CLOCK_ROLLBACK'));
});

test('观察时钟持续前跳和持续 CAS 冲突都有明确预算', async () => {
  const cell = memory(), clock = { now: NOW }, trust = controller(cell, clock);
  await trust.snapshot();
  clock.now++;
  const before = cell.attempts;
  cell.afterSave = async () => { clock.now += 600000; };
  await assert.rejects(trust.snapshot(), code('STATE_CONFLICT'));
  assert.equal(cell.attempts - before, REGISTRY_STATE_LIMITS.maxAttempts);
  cell.afterSave = null;
  const stuck = createRegistryTrust({
    anchor: f.root, crypto, now: () => clock.now,
    storage: { load: cell.storage.load, compareExchange: async () => false },
  });
  await assert.rejects(stuck.acceptCatalog(f.head), code('STATE_CONFLICT'));
});

test('文稿和根链在首次 await 前复制，等待时替换原始输入无效', async () => {
  const cell = memory(), trust = controller(cell);
  await trust.snapshot();
  const wait = gate();
  cell.beforeLoad = () => wait.promise;
  const input = signedHead({ sequence: 2 });
  const pending = trust.acceptCatalog(input);
  input.signed.sequence = 99;
  wait.resolve();
  await pending;
  assert.equal(cell.value.catalog.watermark.sequence, 2);
  const wait2 = gate();
  cell.beforeLoad = () => wait2.promise;
  const update = recovery();
  const expected = hash(jsonBytes(update.recoveryBaseline));
  const pendingRoot = trust.acceptRoots([update]);
  update.root.signed.version = 77;
  update.recoveryBaseline.signed.entries = [];
  wait2.resolve();
  await pendingRoot;
  assert.equal(cell.value.root.document.signed.version, 2);
  assert.equal(cell.value.revocations.sha256, expected);
});

test('严格原文、共享缓冲、访问器和根链超预算在任何存储接触前拒绝', async () => {
  const cell = memory(), trust = controller(cell);
  await assert.rejects(trust.acceptCatalog('{"signed":{},"signed":{}}'), code('DUPLICATE_KEY'));
  await assert.rejects(trust.acceptRoots(Array(33).fill({ root: f.root })), code('INVALID_INPUT'));
  let calls = 0;
  const inputs = [];
  Object.defineProperty(inputs, '0', { enumerable: true, get() { calls++; return { root: f.root }; } });
  await assert.rejects(trust.acceptRoots(inputs), code('INVALID_INPUT'));
  assert.equal(calls, 0);
  if (typeof SharedArrayBuffer !== 'undefined') {
    await assert.rejects(trust.acceptCatalog(new Uint8Array(new SharedArrayBuffer(2))), code('INVALID_INPUT'));
  }
  assert.equal(cell.value, null);
});

test('损坏摘要、外置水位、访问器和不匹配锚不能退为空库', async () => {
  const cell = memory(), trust = controller(cell);
  await trust.acceptCatalog(f.head);
  const saved = clone(cell.value);
  cell.value.catalog.sha256 = 'sha256:' + '0'.repeat(64);
  cell.value.catalog.watermark.sha256 = cell.value.catalog.sha256;
  await assert.rejects(trust.snapshot(), code('HASH_MISMATCH'));
  cell.value = clone(saved);
  cell.value.catalog.watermark.sequence++;
  await assert.rejects(trust.snapshot(), code('STATE_INVALID'));
  cell.value = clone(saved);
  await assert.rejects(controller(cell, { now: NOW }, signedRoot(1, { minCatalogSequence: 2 })).snapshot(), code('STATE_ANCHOR_MISMATCH'));
  let reads = 0;
  const bad = clone(saved);
  Object.defineProperty(bad, 'clockHighWater', { enumerable: true, get() { reads++; return NOW; } });
  assert.throws(() => normalizeRegistryState(bad), code('STATE_INVALID'));
  assert.equal(reads, 0);
});

test('revision 溢出拒绝，不能环回或重置高水位', async () => {
  const cell = memory(), trust = controller(cell);
  await trust.snapshot();
  cell.value.revision = Number.MAX_SAFE_INTEGER;
  await assert.rejects(trust.acceptCatalog(f.head), code('STATE_REVISION_EXHAUSTED'));
  assert.equal(cell.value.revision, Number.MAX_SAFE_INTEGER);
});

test('组合状态可以超过 P1 单文稿 8 MiB，但每份文稿仍受原预算限制', async () => {
  const cell = memory(), trust = controller(cell);
  const initial = await trust.snapshot();
  const large = signedRev({ entries: [rule('large', 'x'.repeat(8 * 1024 * 1024 - 7000))] });
  const bytes = jsonBytes(large);
  assert.ok(bytes.length < 8 * 1024 * 1024);
  const digest = hash(bytes);
  const state = { ...initial, revocations: {
    document: large, sha256: digest, bytes: bytes.length, recoveryOnly: false,
    watermark: { rootVersion: 1, sequence: 1, sha256: digest },
  } };
  const normalized = normalizeRegistryState(state);
  assert.ok(Buffer.byteLength(normalized.canonical) > 8 * 1024 * 1024);
  assert.ok(Buffer.byteLength(normalized.canonical) < REGISTRY_STATE_LIMITS.maxBytes);
  assert.throws(() => canonicalize(state), code('JSON_LIMIT'));
  large.signed.entries[0].notice += 'x'.repeat(10000);
  assert.throws(() => normalizeRegistryState(state), code('JSON_LIMIT'));
});

test('状态入口从内建槽位读取字节切片，实例 getter 和迭代器不能替换输入', async () => {
  const cell = memory(), trust = controller(cell);
  const bytes = jsonBytes(signedHead({ sequence: 2 }));
  const backing = new Uint8Array(bytes.length + 16);
  backing.set(bytes, 8);
  const input = new Uint8Array(backing.buffer, 8, bytes.length);
  let reads = 0;
  for (const key of ['buffer', 'byteOffset', 'byteLength']) {
    Object.defineProperty(input, key, { get() { reads++; throw new Error('不应读取实例属性'); } });
  }
  Object.defineProperty(input, Symbol.iterator, { value() { throw new Error('不应调用输入迭代器'); } });
  await trust.acceptCatalog(input);
  assert.equal(reads, 0);
  assert.equal(cell.value.catalog.watermark.sequence, 2);
  assert.equal(cell.value.catalog.sha256, hash(bytes));
  const nextBytes = jsonBytes(signedHead({ sequence: 3 }));
  const view = new DataView(nextBytes.buffer, nextBytes.byteOffset, nextBytes.byteLength);
  Object.defineProperty(view, 'buffer', { get() { reads++; throw new Error('不应读取DataView实例'); } });
  await trust.acceptCatalog(view);
  assert.equal(reads, 0);
  assert.equal(cell.value.catalog.watermark.sequence, 3);
});

test('遮蔽 backing 属性不能把 SharedArrayBuffer 或已分离输入伪装成安全文稿', async () => {
  const cell = memory(), trust = controller(cell), bytes = jsonBytes(f.head);
  let reads = 0;
  if (typeof SharedArrayBuffer !== 'undefined') {
    const shared = new Uint8Array(new SharedArrayBuffer(bytes.length));
    shared.set(bytes);
    Object.defineProperty(shared, 'buffer', { get() { reads++; return bytes.buffer; } });
    Object.defineProperty(shared, 'byteOffset', { value: bytes.byteOffset });
    Object.defineProperty(shared, 'byteLength', { value: bytes.byteLength });
    await assert.rejects(trust.acceptCatalog(shared), code('INVALID_INPUT'));
  }
  const detachedBuffer = new ArrayBuffer(bytes.length);
  const detached = new Uint8Array(detachedBuffer);
  detached.set(bytes);
  structuredClone(detachedBuffer, { transfer: [detachedBuffer] });
  Object.defineProperty(detached, 'buffer', { get() { reads++; return bytes.buffer; } });
  Object.defineProperty(detached, 'byteOffset', { value: bytes.byteOffset });
  Object.defineProperty(detached, 'byteLength', { value: bytes.byteLength });
  await assert.rejects(trust.acceptCatalog(detached), code('INVALID_INPUT'));
  assert.equal(reads, 0);
  assert.equal(cell.value, null);
});

test('验签等待期间过期则不提交，落盘等待后过期则保留水位但拒绝报告成功', async () => {
  const cell = memory(), clock = { now: NOW }, trust = controller(cell, clock);
  const initial = await trust.snapshot();
  const native = webcrypto.subtle;
  let armed = false;
  const delayed = createRegistryTrust({
    storage: cell.storage, anchor: f.root, now: () => clock.now,
    crypto: {
      fallback: nodeFallback,
      subtle: {
        digest: native.digest.bind(native), importKey: native.importKey.bind(native),
        async verify(...args) {
          const result = await native.verify(...args);
          if (armed) clock.now = NOW + 2 * 86400000;
          return result;
        },
      },
    },
  });
  armed = true;
  await assert.rejects(delayed.acceptCatalog(f.head), code('METADATA_EXPIRED'));
  assert.equal(normalizeRegistryState(cell.value).canonical, normalizeRegistryState(initial).canonical);
  clock.now = NOW;
  let once = true;
  cell.afterSave = async next => {
    if (once && next.catalog) { once = false; clock.now = NOW + 2 * 86400000; }
  };
  await assert.rejects(trust.acceptCatalog(f.head), code('METADATA_EXPIRED'));
  assert.equal(cell.value.catalog.watermark.sequence, 1);
  assert.equal(cell.value.clockHighWater, clock.now);
  assert.equal((await trust.status()).metadataReady, false);
});

test('恢复序号与根基线摘要是持久状态不变量，不能存入同序另一份列表', async () => {
  const cell = memory(), trust = controller(cell), update = recovery();
  await trust.acceptRoots([update]);
  const state = clone(cell.value);
  const forgedBaseline = signedRev({
    rootVersion: 2, sequence: 2,
    issuedAt: update.recoveryBaseline.signed.issuedAt, expiresAt: update.recoveryBaseline.signed.expiresAt,
  });
  const bytes = jsonBytes(forgedBaseline);
  const digest = hash(bytes);
  state.revocations = {
    document: forgedBaseline, bytes: bytes.length, sha256: digest, recoveryOnly: true,
    watermark: { rootVersion: 2, sequence: 2, sha256: digest },
  };
  assert.throws(() => normalizeRegistryState(state), code('STATE_INVALID'));
});

test('未过期的恢复基线仍不是在线就绪证明，须显式经过日常验收', async () => {
  const cell = memory(), trust = controller(cell);
  const baseline = signedRev({ rootVersion: 2, sequence: 2, entries: [rule()] });
  const root = signedRoot(2, { recoveryRevocations: jsonRef(baseline), minRevocationSequence: 2 });
  await trust.acceptRoots([{ root, recoveryBaseline: baseline }]);
  await trust.acceptCatalog(signedHead({ rootVersion: 2, minRevocationSequence: 2 }));
  assert.equal(cell.value.revocations.recoveryOnly, true);
  assert.ok((await trust.status()).reasons.includes('REVOCATIONS_RECOVERY_ONLY'));
  // 同序同文合法幂等；经普通验收完成根/时间/累计规则检查才转换用途。
  await trust.acceptRevocations(baseline);
  assert.equal(cell.value.revocations.recoveryOnly, false);
  assert.equal((await trust.status()).metadataReady, true);
});

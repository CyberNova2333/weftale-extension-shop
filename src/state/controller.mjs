/**
 * 独立 Registry 信任控制器；没有网络、用户批准、安装或执行副作用。
 * storage/anchor/crypto/now 均属于可信调用方配置。生产跨源和 Native 桥尚未接入。
 */
import { fail } from '../protocol/errors.mjs';
import { verifyRoot, acceptCatalogHead, acceptRevocationList } from '../protocol/verify.mjs';
import { verifyRecoveryBaseline } from './recovery.mjs';
import {
  REGISTRY_ID, REGISTRY_STATE_LIMITS, assertClock, assertTime, documentRecord, exactRecord,
  freezeJSON, nextState, normalizeRegistryState, prepareDocument, readClock, verifyStateIntegrity,
} from './state.mjs';

function rootUpdates(inputs) {
  if (!Array.isArray(inputs) || inputs.length < 1 || inputs.length > REGISTRY_STATE_LIMITS.maxRoots) {
    fail('INVALID_INPUT', '根链必须包含 1 至 32 个连续候选');
  }
  const descriptors = Object.getOwnPropertyDescriptors(inputs);
  if (Reflect.ownKeys(inputs).length !== inputs.length + 1) fail('INVALID_INPUT', '根链必须是无额外属性的稠密数组');
  let bytes = 0;
  const copies = [];
  for (let index = 0; index < inputs.length; index++) {
    const descriptor = descriptors[index];
    if (!descriptor || !Object.hasOwn(descriptor, 'value') || !descriptor.enumerable) fail('INVALID_INPUT', '根链不能使用空洞或访问器');
    const item = descriptor.value;
    const hasBaseline = item && Object.hasOwn(item, 'recoveryBaseline');
    exactRecord(item, hasBaseline ? ['root', 'recoveryBaseline'] : ['root'], '$.roots[' + index + ']');
    const root = prepareDocument(item.root, 'root');
    const baseline = hasBaseline ? prepareDocument(item.recoveryBaseline, 'revocation-list') : undefined;
    bytes += root.bytes + (baseline?.bytes ?? 0);
    if (bytes > REGISTRY_STATE_LIMITS.maxBytes) fail('STATE_LIMIT', '单次根链准备超过 16 MiB');
    copies.push(Object.freeze({ root: root.document, ...(baseline ? { baseline: baseline.document } : {}) }));
  }
  return Object.freeze(copies);
}

export function createRegistryTrust(options = {}) {
  const anchor = prepareDocument(options.anchor, 'root');
  const storage = options.storage;
  if (!storage || typeof storage.load !== 'function' || typeof storage.compareExchange !== 'function') {
    fail('INVALID_INPUT', '需要真实比较后保存的 Registry 存储');
  }
  const load = storage.load.bind(storage);
  const compareExchange = storage.compareExchange.bind(storage);
  const now = options.now ?? Date.now;
  if (typeof now !== 'function') fail('INVALID_INPUT', 'now 必须是可信时钟函数');
  const crypto = Object.freeze({ subtle: options.crypto?.subtle, fallback: options.crypto?.fallback });

  async function readState() {
    for (let attempt = 0; attempt < REGISTRY_STATE_LIMITS.maxAttempts; attempt++) {
      const raw = await load();
      if (raw !== null) {
        const state = normalizeRegistryState(raw).state;
        const version = state.root.document.signed.version;
        if (version < anchor.document.signed.version ||
            (version === anchor.document.signed.version && prepareDocument(state.root.document, 'root').text !== anchor.text)) {
          fail('STATE_ANCHOR_MISMATCH', '持久状态与配置的可信锚冲突；不能自动重置');
        }
        return verifyStateIntegrity(state, crypto);
      }
      // 空库无法把恢复标志当作已执行；必须从恢复前锚经完整恢复事务建立状态。
      if (anchor.document.signed.recoveryRevocations) fail('RECOVERY_REQUIRED', '首次启动的恢复根必须同时取得并原子接受基线');
      const started = readClock(now);
      const proof = await verifyRoot(anchor.document, {
        ...crypto, trustedRoot: anchor.document, now: started, allowExpiredIntermediate: true,
      });
      const observed = readClock(now);
      if (observed < started - REGISTRY_STATE_LIMITS.clockSkewMs) fail('CLOCK_ROLLBACK', '初始化期间本机时间明显回拨');
      assertTime(proof.document.signed, observed, Infinity, true);
      const initial = normalizeRegistryState({
        format: 1, registry: REGISTRY_ID, revision: 1, clockHighWater: Math.max(started, observed),
        root: documentRecord(proof), catalog: null, revocations: null, lastRecovery: null,
      }).state;
      if (await compareExchange(null, initial)) return initial;
    }
    fail('STATE_CONFLICT', '初始化竞争超过重试预算，请重新读取');
  }

  // 读取也记住已观察的时间，避免仅浏览状态后回拨时遗漏高水位。
  // 这会推进 revision，但绝不更改角色水位或文稿。
  async function observe() {
    for (let attempt = 0; attempt < REGISTRY_STATE_LIMITS.maxAttempts; attempt++) {
      const state = await readState();
      const time = readClock(now);
      if (time < state.clockHighWater - REGISTRY_STATE_LIMITS.clockSkewMs || time <= state.clockHighWater) return { state, time };
      const next = nextState(state, {}, time);
      if (await compareExchange(state, next)) {
        const completedAt = readClock(now);
        if (completedAt > next.clockHighWater + REGISTRY_STATE_LIMITS.clockSkewMs) continue;
        return { state: next, time: completedAt };
      }
    }
    fail('STATE_CONFLICT', '安全时间观察竞争超过重试预算，请重试');
  }

  async function mutate(prepare) {
    for (let attempt = 0; attempt < REGISTRY_STATE_LIMITS.maxAttempts; attempt++) {
      const previous = await readState();
      const started = readClock(now);
      assertClock(previous, started);
      const candidate = await prepare(previous, started);
      const committedAt = readClock(now);
      assertClock(previous, committedAt);
      if (committedAt < started - REGISTRY_STATE_LIMITS.clockSkewMs) fail('CLOCK_ROLLBACK', '验证期间本机时间明显回拨');
      candidate.check(committedAt);
      const next = nextState(previous, candidate.patch, Math.max(started, committedAt));
      if (await compareExchange(previous, next)) {
        // CAS 不授予持续的新鲜性：排队期间过期或回拨仍拒绝报告成功。
        // 已提交的安全水位保留，不能因时间问题再回滚数据库。
        const completedAt = readClock(now);
        assertClock(next, completedAt);
        if (completedAt > next.clockHighWater + REGISTRY_STATE_LIMITS.clockSkewMs) {
          const observed = await observe();
          assertClock(observed.state, observed.time);
          candidate.check(observed.time);
          return observed.state;
        }
        candidate.check(completedAt);
        return next;
      }
    }
    fail('STATE_CONFLICT', '安全状态竞争超过重试预算，请重新取得当前状态');
  }

  return Object.freeze({
    /** 冻结历史安全快照；记录观察时间，不代表元数据当前有效或扩展获准安装。 */
    async snapshot() {
      const { state, time } = await observe();
      assertClock(state, time);
      return state;
    },

    /** 只报告安全元数据就绪；既不验证 ZIP、依赖与权限，也不授予执行许可。 */
    async status() {
      const { state, time } = await observe();
      const reasons = [];
      if (time < state.clockHighWater - REGISTRY_STATE_LIMITS.clockSkewMs) reasons.push('CLOCK_ROLLBACK');
      const root = state.root.document.signed;
      const checkTime = (body, label, lifetime) => {
        try { assertTime(body, time, lifetime); }
        catch (error) { reasons.push(label + (error.code === 'METADATA_EXPIRED' ? '_EXPIRED' : '_TIME_INVALID')); }
      };
      checkTime(root, 'ROOT', Infinity);
      for (const [record, label, lifetime, floor] of [
        [state.catalog, 'CATALOG', 24 * 60 * 60 * 1000, root.minCatalogSequence],
        [state.revocations, 'REVOCATIONS', 6 * 60 * 60 * 1000, root.minRevocationSequence],
      ]) {
        if (!record) { reasons.push(label + '_MISSING'); continue; }
        const body = record.document.signed;
        if (body.rootVersion !== root.version) reasons.push(label + '_ROOT_MISMATCH');
        if (body.sequence < floor) reasons.push(label + '_BELOW_FLOOR');
        checkTime(body, label, lifetime);
      }
      if (state.revocations?.recoveryOnly) reasons.push('REVOCATIONS_RECOVERY_ONLY');
      if (state.catalog?.document.signed.rootVersion === root.version && state.revocations &&
          state.revocations.document.signed.sequence < state.catalog.document.signed.minRevocationSequence) {
        reasons.push('REVOCATIONS_BELOW_CATALOG_FLOOR');
      }
      return freezeJSON({
        metadataReady: reasons.length === 0, reasons, revision: state.revision,
        rootVersion: root.version, observedAt: time, clockHighWater: state.clockHighWater,
      });
    },

    async acceptCatalog(input) {
      const candidate = prepareDocument(input, 'catalog-head').document;
      return mutate(async (previous, time) => {
        const root = previous.root.document;
        const proof = await acceptCatalogHead(candidate, {
          ...crypto, trustedRoot: root, now: time, previous: previous.catalog?.document,
        });
        return {
          patch: { catalog: documentRecord(proof, true) },
          check: at => { assertTime(root.signed, at); assertTime(proof.document.signed, at, 24 * 60 * 60 * 1000); },
        };
      });
    },

    async acceptRevocations(input) {
      const candidate = prepareDocument(input, 'revocation-list').document;
      return mutate(async (previous, time) => {
        const root = previous.root.document;
        const catalog = previous.catalog?.document.signed;
        const proof = await acceptRevocationList(candidate, {
          ...crypto, trustedRoot: root, now: time, previous: previous.revocations?.document,
          minSequence: catalog?.rootVersion === root.signed.version ? catalog.minRevocationSequence : 0,
        });
        return {
          patch: { revocations: documentRecord(proof, true) },
          check: at => { assertTime(root.signed, at); assertTime(proof.document.signed, at, 6 * 60 * 60 * 1000); },
        };
      });
    },

    async acceptRoots(inputs) {
      const candidates = rootUpdates(inputs);
      return mutate(async (previous, time) => {
        const patch = {
          root: previous.root, catalog: previous.catalog,
          revocations: previous.revocations, lastRecovery: previous.lastRecovery,
        };
        for (let index = 0; index < candidates.length; index++) {
          const candidate = candidates[index];
          const proof = await verifyRoot(candidate.root, {
            ...crypto, trustedRoot: patch.root.document, now: time,
            allowExpiredIntermediate: index < candidates.length - 1,
          });
          if (proof.recoveryRequired) {
            if (!candidate.baseline) fail('RECOVERY_REQUIRED', '恢复根必须随附精确基线才能提交');
            const baseline = await verifyRecoveryBaseline(candidate.baseline, { ...crypto, trustedRoot: proof.document, now: time });
            patch.catalog = null;
            patch.revocations = documentRecord(baseline, true);
            patch.lastRecovery = {
              rootVersion: proof.document.signed.version, rootSha256: proof.sha256, baselineSha256: baseline.sha256,
            };
          } else if (candidate.baseline) {
            if (proof.transition !== 'anchor' || !proof.document.signed.recoveryRevocations) {
              fail('RECOVERY_INVALID', '没有对应根恢复授权的多余基线');
            }
            // 同版本重交同一恢复请求仅核验材料；不再清空目录或重置吊销状态。
            await verifyRecoveryBaseline(candidate.baseline, { ...crypto, trustedRoot: proof.document, now: time });
          }
          patch.root = documentRecord(proof);
        }
        return { patch, check: at => assertTime(patch.root.document.signed, at) };
      });
    },
  });
}

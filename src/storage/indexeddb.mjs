/**
 * 可信 Origin 内真实 IndexedDB CAS；不接入现有宿主 trust-frame，也不提供执行互斥。
 * 不应在商店展示 Origin 上部署后就把它当作宿主信任存储。
 */
import { RegistryError, fail } from '../protocol/errors.mjs';
import { REGISTRY_ID, normalizeRegistryState } from '../state/state.mjs';

const STORE = 'state';

function storageError(error) {
  if (error instanceof RegistryError) return error;
  return new RegistryError(error?.name === 'QuotaExceededError' ? 'STORAGE_QUOTA' : 'STORAGE_ERROR',
    'Registry 持久化失败：' + (error?.name ?? 'unknown'));
}

export function indexedDbRegistryStorage(options = {}) {
  const factory = options.indexedDB ?? globalThis.indexedDB;
  const databaseName = options.databaseName ?? 'adv-registry-v1';
  if (!factory || typeof factory.open !== 'function') fail('STORAGE_UNAVAILABLE', '当前环境没有 IndexedDB');
  if (typeof databaseName !== 'string' || !/^[a-zA-Z0-9._:-]{1,128}$/.test(databaseName)) {
    fail('INVALID_INPUT', '数据库名必须是有界 ASCII 标识符');
  }

  function open() {
    return new Promise((resolve, reject) => {
      let rejected = false;
      let request;
      try { request = factory.open(databaseName, 1); }
      catch (error) { reject(storageError(error)); return; }
      request.onupgradeneeded = () => {
        try {
          if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE);
        } catch (error) {
          request.transaction?.abort();
          rejected = true;
          reject(storageError(error));
        }
      };
      request.onerror = () => { rejected = true; reject(storageError(request.error)); };
      request.onblocked = () => { rejected = true; reject(new RegistryError('STORAGE_BLOCKED', '数据库升级被其它连接阻挡')); };
      request.onsuccess = () => {
        const db = request.result;
        if (rejected) { db.close(); return; }
        db.onversionchange = () => db.close();
        resolve(db);
      };
    });
  }

  return Object.freeze({
    async load() {
      const db = await open();
      try {
        return await new Promise((resolve, reject) => {
          let result = null;
          let failure;
          let transaction;
          try { transaction = db.transaction(STORE, 'readonly'); }
          catch (error) { reject(storageError(error)); return; }
          const request = transaction.objectStore(STORE).get(REGISTRY_ID);
          request.onsuccess = () => {
            try { result = request.result === undefined ? null : normalizeRegistryState(request.result).state; }
            catch (error) { failure = error; transaction.abort(); }
          };
          transaction.oncomplete = () => resolve(result);
          transaction.onabort = transaction.onerror = () => reject(storageError(failure ?? transaction.error));
        });
      } finally { db.close(); }
    },

    async compareExchange(expected, next) {
      // 在打开数据库的 await 前复制两个快照；调用方后续修改不能换掉待写状态。
      const old = expected === null ? null : normalizeRegistryState(expected);
      const replacement = normalizeRegistryState(next);
      const previousRevision = old?.state.revision ?? 0;
      if (previousRevision === Number.MAX_SAFE_INTEGER) fail('STATE_REVISION_EXHAUSTED', '状态版本已达安全整数上限');
      if (replacement.state.revision !== previousRevision + 1) fail('STATE_INVALID', 'CAS 新版本须恰为旧版本加一');
      if (old && replacement.state.clockHighWater < old.state.clockHighWater) fail('STATE_INVALID', '时钟高水位不能降低');
      const db = await open();
      try {
        return await new Promise((resolve, reject) => {
          let saved = false;
          let failure;
          let transaction;
          try { transaction = db.transaction(STORE, 'readwrite'); }
          catch (error) { reject(storageError(error)); return; }
          const state = transaction.objectStore(STORE);
          const request = state.get(REGISTRY_ID);
          request.onsuccess = () => {
            try {
              const current = request.result === undefined ? null : normalizeRegistryState(request.result);
              if ((current?.state.revision ?? 0) !== previousRevision ||
                  (current?.canonical ?? null) !== (old?.canonical ?? null)) return;
              // 同一 readwrite 事务内完成完整旧状态比较及写入，不插入异步密码学工作。
              state.put(replacement.state, REGISTRY_ID);
              saved = true;
            } catch (error) { failure = error; transaction.abort(); }
          };
          transaction.oncomplete = () => resolve(saved);
          transaction.onabort = transaction.onerror = () => reject(storageError(failure ?? transaction.error));
        });
      } finally { db.close(); }
    },
  });
}

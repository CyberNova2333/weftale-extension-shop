import { canonicalize, validateDocument, verifyReference } from '../protocol/index.mjs';
import { fail } from '../protocol/errors.mjs';

/**
 * 为可信确认界面生成短时、单次消费的操作批准票据。
 * 严格绑定操作类型、目标包坐标、完整依赖图、权限摘要与当前安全代次；任一因子变化即失效率。
 */
export function createOperationApproval({
  operation,
  packageId,
  version,
  graph,
  grantedPermissionsSha256,
  securityGeneration,
  trustedRealmApproved = false,
  ttlMs = 120_000,
  now = Date.now(),
}) {
  if (!['install', 'update', 'rollback', 're-enable'].includes(operation)) {
    fail('INVALID_INPUT', `不支持的操作批准类型：${operation}`);
  }
  if (!Number.isSafeInteger(securityGeneration) || securityGeneration < 0) {
    fail('INVALID_INPUT', '安全代次必须是非负安全整数');
  }
  if (!Number.isSafeInteger(ttlMs) || ttlMs < 1000 || ttlMs > 15 * 60_000) {
    fail('INVALID_INPUT', '操作批准有效期不合理');
  }

  const boundGraphCanon = canonicalize(graph);
  const expiresAt = now + ttlMs;
  let consumed = false;

  return Object.freeze({
    operation,
    packageId,
    version,
    grantedPermissionsSha256,
    securityGeneration,
    trustedRealmApproved: Boolean(trustedRealmApproved),
    expiresAt,

    isConsumed() {
      return consumed;
    },

    consume(check = {}) {
      const checkNow = check.now ?? Date.now();
      if (consumed) {
        fail('PERMISSION_DENIED', '本次安装/更新批准仅可消费一次，禁止重放');
      }
      if (checkNow >= expiresAt) {
        fail('PERMISSION_DENIED', '本次安装/更新批准已过期，请重新确认');
      }
      if (check.operation !== operation ||
          check.packageId !== packageId ||
          check.version !== version ||
          check.grantedPermissionsSha256 !== grantedPermissionsSha256 ||
          check.securityGeneration !== securityGeneration ||
          canonicalize(check.graph) !== boundGraphCanon) {
        fail('PERMISSION_DENIED', '目标坐标、闭包、权限摘要或安全代次已改变，原批准已失效');
      }
      consumed = true;
      return true;
    },
  });
}

/**
 * 协调一次完整的受管安装/更新/回滚事务：
 * 持有独占执行互斥、校验 ZIP 字节、按拓扑序加载（失败逆序回滚并恢复旧图）并在最终前重核安全水位与提交指针。
 */
export async function executeManagedActivation({
  operation,
  closure,
  grantedPermissionsSha256,
  approval,
  existingReceipt = null,
  securityGeneration,
  acquireExclusiveLock,
  stageAndVerifyZip,
  kernelLoadManaged,
  kernelUnload,
  recheckSecurity,
  commitPointer,
  now = () => Date.now(),
}) {
  if (!closure || !Array.isArray(closure.loadOrder) || closure.loadOrder.length === 0) {
    fail('INVALID_INPUT', '缺少已求解的依赖闭包');
  }
  if (typeof recheckSecurity !== 'function' || typeof commitPointer !== 'function' ||
      typeof acquireExclusiveLock !== 'function' || typeof stageAndVerifyZip !== 'function' ||
      typeof kernelLoadManaged !== 'function') {
    fail('INVALID_INPUT', '缺少执行激活必需的宿主回调');
  }

  // 1. 装载前重核新鲜安全水位并原子消费本次批准
  await recheckSecurity();
  if (!approval || typeof approval.consume !== 'function') {
    fail('PERMISSION_DENIED', '缺少有效的用户本次操作批准');
  }
  if (closure.requiresTrustedRealm && approval.trustedRealmApproved !== true) {
    fail('TRUSTED_REALM_REQUIRED', '闭包包含 trusted-realm 代码单元，必须单独取得高信任批准');
  }

  approval.consume({
    operation,
    packageId: closure.packageId,
    version: closure.version,
    graph: closure.graph,
    grantedPermissionsSha256,
    securityGeneration,
    now: now(),
  });

  // 2. 获取独占执行互斥（不以 IDB CAS 或租约替代执行锁）
  const lockHandle = await acquireExclusiveLock();
  if (!lockHandle) {
    return Object.freeze({
      status: 'deferred',
      code: 'ACTIVATION_DEFERRED',
    });
  }

  try {
    // 3. 暂存并逐包核验完整 ZIP 长度与 sha256
    const stagedBytes = new Map();
    for (const node of closure.loadOrder) {
      const zipBytes = await stageAndVerifyZip(node);
      await verifyReference(zipBytes, node.manifest.signed.artifact);
      stagedBytes.set(node.id, new Uint8Array(zipBytes));
    }

    // 4. 若为更新或回滚且存在旧闭包，先逆序卸载不再保留或版本变更的旧包
    const nextMap = new Map(closure.loadOrder.map(n => [n.id, n]));
    const unloadedOld = [];
    if (existingReceipt && typeof kernelUnload === 'function') {
      for (const oldNode of [...existingReceipt.graph].reverse()) {
        const nextNode = nextMap.get(oldNode.id);
        if (!nextNode || nextNode.version !== oldNode.version || nextNode.zipSha256 !== oldNode.zipSha256) {
          await kernelUnload(oldNode);
          unloadedOld.push(oldNode);
        }
      }
    }

    // 5. 按拓扑序装载，任一单元失败立即逆序卸载本次已加载单元并尝试安全恢复旧图
    const loadedNew = [];
    try {
      for (const node of closure.loadOrder) {
        if (existingReceipt) {
          const oldMatch = existingReceipt.graph.find(
            o => o.id === node.id && o.version === node.version && o.zipSha256 === node.zipSha256,
          );
          if (oldMatch && !unloadedOld.includes(oldMatch)) {
            continue;
          }
        }
        await recheckSecurity();
        const bytes = stagedBytes.get(node.id);
        const result = await kernelLoadManaged(node, new Uint8Array(bytes));
        if (!result || result.outcome !== 'loaded') {
          fail(result?.code ?? 'HOST_REJECTED', result?.reason ?? `单元 ${node.id} 装载返回 ${result?.outcome ?? 'unknown'}`);
        }
        loadedNew.push(node);
      }

      const prevGen = existingReceipt ? existingReceipt.generation : 0;
      const receipt = {
        registry: 'weftale.official',
        packageId: closure.packageId,
        generation: prevGen + 1,
        environment: closure.environment,
        graph: closure.graph.map(g => ({
          id: g.id,
          version: g.version,
          manifest: g.manifest,
          zipSha256: g.zipSha256,
          dependencies: [...g.dependencies],
        })),
        grantedPermissionsSha256,
        rootVersion: closure.rootVersion,
        catalogSequence: closure.catalogSequence,
        revocationSequence: closure.revocationSequence,
      };
      validateDocument(receipt, { kind: 'install-receipt' });

      // 6. 提交前最终重核安全水位、吊销及代次
      await recheckSecurity();
      await commitPointer({
        expectedGeneration: prevGen,
        securityGeneration,
        receipt,
        previousReceipt: existingReceipt,
      });

      return Object.freeze({
        status: 'installed',
        receipt: Object.freeze(receipt),
      });
    } catch (loadErr) {
      if (typeof kernelUnload === 'function') {
        for (const node of [...loadedNew].reverse()) {
          try {
            await kernelUnload(node);
          } catch {
            // 尽最大努力回滚已装载单元
          }
        }
        if (existingReceipt && unloadedOld.length > 0) {
          try {
            await recheckSecurity();
            for (const oldNode of [...unloadedOld].reverse()) {
              const oldBytes = await stageAndVerifyZip(oldNode);
              await kernelLoadManaged(oldNode, new Uint8Array(oldBytes));
            }
          } catch {
            // 若旧版已不再安全则保持停用隔离，不恢复不安全状态
          }
        }
      }
      throw loadErr;
    }
  } finally {
    await lockHandle.release?.();
  }
}

/**
 * 规划卸载：核对反向依赖，默认阻止破坏其他活动 root；确认成组卸载后输出逆序卸载顺序、保留根列表与可回收的零引用 ZIP 摘要。
 */
export function planUninstall({ packageId, activeReceipts = [], cascadeApproved = false }) {
  const directDependents = [];
  for (const r of activeReceipts) {
    if (r.packageId === packageId) continue;
    if (r.graph.some(node => node.id === packageId)) {
      directDependents.push(r.packageId);
    }
  }

  if (directDependents.length > 0 && !cascadeApproved) {
    fail(
      'DEPENDENCY_CONFLICT',
      `扩展 ${packageId} 仍被以下已启用扩展依赖：${directDependents.join(', ')}`,
    );
  }

  const removedRoots = new Set([packageId, ...(cascadeApproved ? directDependents : [])]);
  const remainingReceipts = activeReceipts.filter(r => !removedRoots.has(r.packageId));

  const remainingZipShas = new Set();
  const remainingPkgVersions = new Set();
  for (const r of remainingReceipts) {
    for (const node of r.graph) {
      remainingZipShas.add(node.zipSha256);
      remainingPkgVersions.add(`${node.id}@${node.version}`);
    }
  }

  const unloadTargets = [];
  const seenUnload = new Set();
  const reclaimableZipShas = new Set();

  for (const r of activeReceipts) {
    if (!removedRoots.has(r.packageId)) continue;
    for (const node of [...r.graph].reverse()) {
      const key = `${node.id}@${node.version}`;
      if (!remainingPkgVersions.has(key) && !seenUnload.has(key)) {
        seenUnload.add(key);
        unloadTargets.push(node);
      }
      if (!remainingZipShas.has(node.zipSha256)) {
        reclaimableZipShas.add(node.zipSha256);
      }
    }
  }

  return Object.freeze({
    removedRootIds: Object.freeze([...removedRoots]),
    blockedByRootIds: Object.freeze(directDependents),
    unloadOrder: Object.freeze(unloadTargets),
    remainingReceipts: Object.freeze(remainingReceipts),
    reclaimableZipShas: Object.freeze([...reclaimableZipShas]),
  });
}

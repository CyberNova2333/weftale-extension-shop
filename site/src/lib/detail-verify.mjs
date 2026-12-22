/**
 * 详情页静态构建数据与实时验签目录树（catalog-directory -> catalog-page -> catalog-detail）的交叉复核。
 * 确保静态 HTML 携带的 manifestSha256 未遭篡改或与实时目录漂移，并同步最新撤架（yanked）状态。
 */

/**
 * 在有序不重叠的 catalog-directory.pages 中二分定位可能包含 pkgId 的分片项。
 */
export function findDirectoryPageForPackage(pages, pkgId) {
  if (!Array.isArray(pages) || pages.length === 0) return null;
  let lo = 0;
  let hi = pages.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const entry = pages[mid];
    if (pkgId < entry.firstId) {
      hi = mid - 1;
    } else if (pkgId > entry.lastId) {
      lo = mid + 1;
    } else {
      return entry;
    }
  }
  return null;
}

/**
 * 将静态烘焙的版本列表与实时验签的 catalog-detail 比对，逐版本产出核验结论与实时状态。
 */
export function reconcileDetailVersions(bakedVersions, liveDetail) {
  const liveByVersion = new Map();
  for (const entry of liveDetail?.versions ?? []) {
    liveByVersion.set(entry.version, entry);
  }

  const byVersion = new Map();
  let allMatched = true;
  for (const verRec of bakedVersions ?? []) {
    const live = liveByVersion.get(verRec.version);
    if (!live) {
      allMatched = false;
      byVersion.set(verRec.version, { matched: false, reason: 'VERSION_MISSING_IN_LIVE' });
      continue;
    }
    if (live.manifest?.sha256 !== verRec.manifestSha256) {
      allMatched = false;
      byVersion.set(verRec.version, { matched: false, reason: 'MANIFEST_SHA256_MISMATCH' });
      continue;
    }
    byVersion.set(verRec.version, {
      matched: true,
      state: live.state,
      yankedReason: live.state === 'yanked' ? (live.reason ?? null) : null,
    });
  }
  return { status: allMatched ? 'matched' : 'mismatch', byVersion };
}

/**
 * 顺着实时验签得到的 directoryRef，仅拉取命中分片与该包的 catalog-detail 完成详情页实时复核。
 */
export async function verifyDetailAgainstLiveCatalog({
  pkgId,
  versions,
  directoryRef,
  fetchVerifiedJson,
}) {
  const directory = await fetchVerifiedJson(directoryRef, 'catalog-directory');
  const pageEntry = findDirectoryPageForPackage(directory.pages, pkgId);
  if (!pageEntry) {
    return {
      status: 'missing',
      byVersion: new Map((versions ?? []).map(v => [v.version, { matched: false, reason: 'PACKAGE_MISSING_IN_LIVE' }])),
    };
  }
  const page = await fetchVerifiedJson(pageEntry.page, 'catalog-page');
  const card = (page.items ?? []).find(item => item.id === pkgId);
  if (!card?.detail) {
    return {
      status: 'missing',
      byVersion: new Map((versions ?? []).map(v => [v.version, { matched: false, reason: 'PACKAGE_MISSING_IN_LIVE' }])),
    };
  }
  const liveDetail = await fetchVerifiedJson(card.detail, 'catalog-detail');
  if (liveDetail.id !== pkgId) {
    return {
      status: 'mismatch',
      byVersion: new Map((versions ?? []).map(v => [v.version, { matched: false, reason: 'DETAIL_ID_MISMATCH' }])),
    };
  }
  return reconcileDetailVersions(versions, liveDetail);
}

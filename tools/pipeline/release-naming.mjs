/**
 * GitHub Release 标签、资产名与配额命名契约（严格保持与 P1 StableId 及 255 字节文件名上限兼容）。
 */
import { fail } from '../../src/protocol/errors.mjs';

const STABLE_ID = /^(?:[a-z0-9]+(?:-[a-z0-9]+)*\.)+[a-z0-9]+(?:-[a-z0-9]+)*$/;
const DIGEST = /^sha256:([0-9a-f]{64})$/;
const REPO_SLUG = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const UTC_SECOND = /^(\d{4}-\d{2})-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

export function assertStableId(id) {
  if (typeof id !== 'string' || id.length < 3 || id.length > 128 || !STABLE_ID.test(id)) {
    fail('INVALID_ID', `无效的扩展 StableId：${id}`);
  }
  if (id.endsWith('.lock') || id.includes('/') || id.includes('..')) {
    fail('INVALID_ID', `扩展 ID 触发 Git Ref 安全禁止模式：${id}`);
  }
  return id;
}

export function pluginReleaseTag(id) {
  assertStableId(id);
  const tag = `ext-${id}-release`;
  if (tag.length > 140) fail('INVALID_ID', `Release 标签超过 140 字符限制：${tag}`);
  return tag;
}

export function parsePluginReleaseTag(tag) {
  if (typeof tag !== 'string') fail('INVALID_TAG', 'Release 标签须为字符串');
  const m = /^ext-(.+)-release$/.exec(tag);
  if (!m) fail('INVALID_TAG', `不是规范的单插件 Release 标签：${tag}`);
  return assertStableId(m[1]);
}

export function pluginAssetName(sha256Digest) {
  const m = typeof sha256Digest === 'string' ? DIGEST.exec(sha256Digest) : null;
  if (!m) fail('INVALID_DIGEST', `无效的 sha256 摘要：${sha256Digest}`);
  return `${m[1]}.zip`;
}

export function pluginReleaseDownloadUrl(repoSlug, id, sha256Digest) {
  if (typeof repoSlug !== 'string' || !REPO_SLUG.test(repoSlug)) {
    fail('INVALID_REPO', `无效的 GitHub 仓库路径：${repoSlug}`);
  }
  const tag = pluginReleaseTag(id);
  const asset = pluginAssetName(sha256Digest);
  return `https://github.com/${repoSlug}/releases/download/${tag}/${asset}`;
}

export function ledgerReleaseTag(utcIsoOrYm, part = 1) {
  let ym;
  if (typeof utcIsoOrYm === 'string' && /^\d{4}-\d{2}$/.test(utcIsoOrYm)) {
    ym = utcIsoOrYm;
  } else if (typeof utcIsoOrYm === 'string') {
    const m = UTC_SECOND.exec(utcIsoOrYm);
    if (!m) fail('INVALID_TIME', `无法解析账本月份：${utcIsoOrYm}`);
    ym = m[1];
  } else {
    fail('INVALID_TIME', '账本时间必须为字符串');
  }
  if (!Number.isSafeInteger(part) || part < 1) {
    fail('INVALID_PART', '账本分片序号须为正整数');
  }
  return part === 1 ? `ledger-${ym}` : `ledger-${ym}-p${part}`;
}

export function parseLedgerReleaseTag(tag) {
  if (typeof tag !== 'string') fail('INVALID_TAG', '月度账本标签须为字符串');
  const m = /^ledger-(\d{4}-\d{2})(?:-p(\d+))?$/.exec(tag);
  if (!m) fail('INVALID_TAG', `不是规范的月度账本标签：${tag}`);
  const part = m[2] === undefined ? 1 : Number(m[2]);
  if (!Number.isSafeInteger(part) || part < 1) {
    fail('INVALID_PART', `月度账本分片序号无效：${tag}`);
  }
  return { ym: m[1], part };
}

export function compareLedgerReleaseTags(a, b) {
  const pa = parseLedgerReleaseTag(a);
  const pb = parseLedgerReleaseTag(b);
  if (pa.ym !== pb.ym) return pa.ym < pb.ym ? -1 : 1;
  return pa.part - pb.part;
}

export function checkReleaseAssetQuota(count, limits = {}, options = {}) {
  if (!Number.isSafeInteger(count) || count < 0) {
    fail('INVALID_INPUT', '资产计数须为非负整数');
  }
  const warn = limits.pluginReleaseWarnAssets ?? 900;
  const max = limits.pluginReleaseMaxAssets ?? 1000;
  const ok = count <= max;
  const warning = count >= warn && count <= max;
  if (options.strict && !ok) {
    fail('RELEASE_QUOTA_EXCEEDED', `单插件 Release 资产数 (${count}) 已超出 GitHub ${max} 上限`);
  }
  return { ok, warning, count, warn, max };
}

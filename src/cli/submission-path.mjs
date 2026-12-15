/**
 * 浏览器与 Node CLI 共用的提单目标路径推导与 GitHub 网页直建 PR URL 构造器。
 * 严禁引入任何 `node:*` 模块，确保客户端浏览器可直接复用。
 */
import { fail } from '../protocol/errors.mjs';

export const DEFAULT_SHOP_REPO = 'CyberNova2333/weftale-extension-shop';
export const SUBMISSION_NAMESPACE_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const SUBMISSION_REQUEST_ID_RE = /^[a-z0-9][a-z0-9._-]{0,127}$/;
export const SUBMISSION_PATH_RE = /^submissions\/([a-z0-9]+(?:-[a-z0-9]+)*)\/([a-z0-9][a-z0-9._-]{0,127})\.json$/;
export const REPO_SLUG_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
export const BRANCH_NAME_RE = /^(?!\/)(?!.*\.\.)[A-Za-z0-9._/-]{1,128}(?<!\/)$/;

function fallbackHex(text, length) {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (code + i), 0x85ebca6b) >>> 0;
  }
  const combined = h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
  return combined.slice(0, length);
}

function pickHashSuffix(hashHex, seedText, length) {
  if (typeof hashHex === 'string' && /^[0-9a-f]{8,}$/i.test(hashHex) && hashHex.length >= length) {
    return hashHex.toLowerCase().slice(0, length);
  }
  return fallbackHex(seedText, length);
}

export function deriveSubmissionTarget(submission, options = {}) {
  if (!submission || typeof submission !== 'object' || Array.isArray(submission)) {
    fail('INVALID_SUBMISSION', '提单必须是包含 action 字段的 JSON 对象');
  }

  let action;
  let id;
  let version;
  let versions;

  if (submission.action === 'publish') {
    const signed = submission.proposal?.signed;
    if (!signed || typeof signed !== 'object' || typeof signed.id !== 'string' || typeof signed.version !== 'string') {
      fail('INVALID_SUBMISSION', 'publish 提单缺少 proposal.signed.id 或 proposal.signed.version');
    }
    action = 'publish';
    id = signed.id;
    version = signed.version;
  } else if (submission.action === 'yank') {
    const signed = submission.request?.signed;
    if (!signed || typeof signed !== 'object' || typeof signed.id !== 'string' || !Array.isArray(signed.versions) || signed.versions.length === 0) {
      fail('INVALID_SUBMISSION', 'yank 提单缺少 request.signed.id 或 request.signed.versions');
    }
    action = 'yank';
    id = signed.id;
    versions = [...signed.versions];
  } else {
    fail('INVALID_SUBMISSION', '提单 action 必须为 "publish" 或 "yank"');
  }

  const namespace = id.split('.')[0];
  if (!SUBMISSION_NAMESPACE_RE.test(namespace)) {
    fail('NAMESPACE_INVALID', `扩展命名空间格式无效：${namespace}`);
  }

  let requestId;
  if (options.requestId !== undefined) {
    if (typeof options.requestId !== 'string' || !SUBMISSION_REQUEST_ID_RE.test(options.requestId)) {
      fail('SUBMISSION_PATH_INVALID', `--request-id 须匹配 ${SUBMISSION_REQUEST_ID_RE.source}`);
    }
    requestId = options.requestId;
  } else if (action === 'publish') {
    const raw = `${id}-${version}`.toLowerCase();
    if (raw.length <= 128) {
      requestId = raw;
    } else {
      const suffix = pickHashSuffix(options.hashHex, raw, 8);
      requestId = `${raw.slice(0, 119).replace(/[^a-z0-9._-]+$/, '')}-${suffix}`;
    }
  } else {
    const seed = `${id}:${versions.join(',')}`;
    const suffix = pickHashSuffix(options.hashHex, seed, 12);
    const maxIdLen = 128 - 'yank-'.length - 1 - suffix.length;
    const clippedId = id.toLowerCase().slice(0, maxIdLen).replace(/[.-]+$/, '') || 'ext';
    requestId = `yank-${clippedId}-${suffix}`;
  }

  if (!SUBMISSION_REQUEST_ID_RE.test(requestId)) {
    fail('SUBMISSION_PATH_INVALID', `无法推导合法提单文件名：${requestId}`);
  }

  const targetPath = `submissions/${namespace}/${requestId}.json`;
  if (!SUBMISSION_PATH_RE.test(targetPath)) {
    fail('SUBMISSION_PATH_INVALID', `提单路径不符合规范：${targetPath}`);
  }

  return {
    action,
    namespace,
    requestId,
    targetPath,
    id,
    ...(version !== undefined ? { version } : {}),
    ...(versions !== undefined ? { versions } : {}),
  };
}

export function buildGitHubWebNewFileUrl(repoSlug, targetPath, baseBranch = 'main') {
  if (typeof repoSlug !== 'string' || !REPO_SLUG_RE.test(repoSlug)) {
    fail('CLI_USAGE', `仓库标识格式无效：${String(repoSlug)}`);
  }
  if (typeof targetPath !== 'string' || !SUBMISSION_PATH_RE.test(targetPath)) {
    fail('SUBMISSION_PATH_INVALID', `提单路径不符合规范：${String(targetPath)}`);
  }
  if (typeof baseBranch !== 'string' || !BRANCH_NAME_RE.test(baseBranch)) {
    fail('CLI_USAGE', `分支名格式无效：${String(baseBranch)}`);
  }
  return `https://github.com/${repoSlug}/new/${encodeURIComponent(baseBranch)}?filename=${encodeURIComponent(targetPath)}`;
}

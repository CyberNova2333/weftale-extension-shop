export const DEFAULT_WEB_HOST = 'https://weftale.cbnv.me';
export const DEFAULT_REPO_SLUG = 'CyberNova2333/weftale-extension-shop';
export const HOST_STORAGE_KEY = 'weftale-shop-host-origin';
const REGISTRY_ID = 'weftale.official';
const STABLE_ID_RE = /^(?:[a-z0-9]+(?:-[a-z0-9]+)*\.)+[a-z0-9]+(?:-[a-z0-9]+)*$/;
const REPO_SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,38}\/[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const SHA256_DIGEST_RE = /^sha256:[0-9a-f]{64}$/;

function assertStableId(raw) {
  const id = String(raw ?? '');
  if (id.length < 3 || id.length > 128 || !STABLE_ID_RE.test(id)) {
    throw new Error('EXTENSION_ID_INVALID');
  }
  return id;
}

function assertRepoSlug(raw) {
  const slug = String(raw || DEFAULT_REPO_SLUG).replace(/^\/+|\/+$/g, '');
  if (!REPO_SLUG_RE.test(slug)) {
    throw new Error('REPO_SLUG_INVALID');
  }
  const [owner, repo] = slug.split('/');
  if (owner === '.' || owner === '..' || repo === '.' || repo === '..' || owner.includes('..') || repo.includes('..')) {
    throw new Error('REPO_SLUG_INVALID');
  }
  return slug;
}

/**
 * 校验并返回纯净的 HTTPS Weftale Web 宿主 Origin（拒绝凭据、非根路径、查询与片段）。
 */
export function validateWebHostOrigin(raw) {
  const value = String(raw ?? '').trim();
  if (!value) {
    throw new Error('HOST_ORIGIN_EMPTY');
  }
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('HOST_ORIGIN_INVALID_URL');
  }
  if (url.protocol !== 'https:') {
    throw new Error('HOST_ORIGIN_NOT_HTTPS');
  }
  if (url.username || url.password) {
    throw new Error('HOST_ORIGIN_HAS_CREDENTIALS');
  }
  if (url.pathname !== '/' && url.pathname !== '') {
    throw new Error('HOST_ORIGIN_HAS_PATH');
  }
  if (url.search || url.hash) {
    throw new Error('HOST_ORIGIN_HAS_QUERY_OR_HASH');
  }
  return url.origin;
}

function buildIntentParams({ id, version, manifestSha256 }) {
  const validId = assertStableId(id);
  const validVersion = String(version ?? '').trim();
  if (!validVersion || /[\u0000-\u0020\u007f]/.test(validVersion)) {
    throw new Error('EXTENSION_VERSION_INVALID');
  }
  const parts = [
    'v=1',
    `registry=${encodeURIComponent(REGISTRY_ID)}`,
    `id=${encodeURIComponent(validId)}`,
    `version=${encodeURIComponent(validVersion)}`,
  ];
  if (manifestSha256 !== undefined && manifestSha256 !== null && manifestSha256 !== '') {
    const sha = String(manifestSha256);
    if (!SHA256_DIGEST_RE.test(sha)) {
      throw new Error('MANIFEST_SHA256_INVALID');
    }
    parts.push(`manifestSha256=${encodeURIComponent(sha)}`);
  }
  return parts.join('&');
}

/**
 * 生成跨 Origin Web 安装意图导航链接（通过 URI fragment 传递无授权定位信息）。
 */
export function buildWebInstallUrl(hostOrigin, intent) {
  const origin = validateWebHostOrigin(hostOrigin || DEFAULT_WEB_HOST);
  return `${origin}/install#${buildIntentParams(intent)}`;
}

/**
 * 生成 Tauri 桌面端 deep link（weftale://install?...）。
 */
export function buildDesktopDeepLink(intent) {
  return `weftale://install?${buildIntentParams(intent)}`;
}

/**
 * 生成单插件独立 GitHub Release 中的内容寻址 ZIP 下载链接。
 */
export function buildReleaseDownloadUrl(repoSlug, id, artifactSha256) {
  const slug = assertRepoSlug(repoSlug);
  const validId = assertStableId(id);
  const sha = String(artifactSha256 ?? '');
  const hex = sha.startsWith('sha256:') ? sha.slice(7) : sha;
  if (!/^[0-9a-f]{64}$/.test(hex)) {
    throw new Error('ARTIFACT_SHA256_INVALID');
  }
  return `https://github.com/${slug}/releases/download/ext-${encodeURIComponent(validId)}-release/${hex}.zip`;
}

export const DEFAULT_WEB_HOST = 'https://weftale.cbnv.me';
export const DEFAULT_REPO_SLUG = 'CyberNova2333/weftale-extension-shop';
export const HOST_STORAGE_KEY = 'weftale-shop-host-origin';
const REGISTRY_ID = 'weftale.official';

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
  const parts = [
    'v=1',
    `registry=${encodeURIComponent(REGISTRY_ID)}`,
    `id=${encodeURIComponent(String(id ?? ''))}`,
    `version=${encodeURIComponent(String(version ?? ''))}`,
  ];
  if (manifestSha256) {
    parts.push(`manifestSha256=${encodeURIComponent(String(manifestSha256))}`);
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
  const slug = String(repoSlug || DEFAULT_REPO_SLUG).replace(/^\/+|\/+$/g, '');
  const sha = String(artifactSha256 ?? '');
  const hex = sha.startsWith('sha256:') ? sha.slice(7) : sha;
  if (!/^[0-9a-f]{64}$/.test(hex)) {
    throw new Error('ARTIFACT_SHA256_INVALID');
  }
  return `https://github.com/${slug}/releases/download/ext-${encodeURIComponent(id)}-release/${hex}.zip`;
}

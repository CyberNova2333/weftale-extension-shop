import { fail } from './errors.mjs';

const VERSION = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
export function parseVersion(value) {
  if (typeof value !== 'string' || value.length > 256) fail('INVALID_VERSION', '版本须为有界 SemVer 字符串');
  const match = VERSION.exec(value);
  if (!match) fail('INVALID_VERSION', '版本须为完整 SemVer 且不含构建后缀');
  const prerelease = match[4] ? match[4].split('.') : [];
  if (prerelease.some(part => /^[0-9]+$/.test(part) && part.length > 1 && part[0] === '0')) {
    fail('INVALID_VERSION', '预发行数字标识不得含前导零');
  }
  return Object.freeze({ major: match[1], minor: match[2], patch: match[3], prerelease: Object.freeze(prerelease) });
}
function numeric(a, b) { return a.length === b.length ? (a === b ? 0 : a < b ? -1 : 1) : a.length < b.length ? -1 : 1; }
export function compareVersions(left, right) {
  const a = parseVersion(left), b = parseVersion(right);
  for (const key of ['major', 'minor', 'patch']) {
    const cmp = numeric(a[key], b[key]);
    if (cmp) return cmp;
  }
  if (!a.prerelease.length || !b.prerelease.length) return a.prerelease.length ? -1 : b.prerelease.length ? 1 : 0;
  for (let i = 0; i < Math.max(a.prerelease.length, b.prerelease.length); i++) {
    if (a.prerelease[i] === undefined) return -1;
    if (b.prerelease[i] === undefined) return 1;
    const x = a.prerelease[i], y = b.prerelease[i];
    if (x === y) continue;
    const xn = /^[0-9]+$/.test(x), yn = /^[0-9]+$/.test(y);
    if (xn && yn) return numeric(x, y);
    if (xn !== yn) return xn ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return 0;
}
export function validateRange(range) {
  if (typeof range !== 'string' || range.length > 518) fail('INVALID_RANGE', '版本区间无效');
  if (!range.startsWith('>=')) { parseVersion(range); return range; }
  const match = /^>=([^ ]+) <([^ ]+)$/.exec(range);
  if (!match || compareVersions(match[1], match[2]) >= 0) fail('INVALID_RANGE', '版本区间须为递增的闭开区间');
  return range;
}
export function satisfiesRange(version, range) {
  parseVersion(version);
  validateRange(range);
  if (!range.startsWith('>=')) return compareVersions(version, range) === 0;
  const [lower, upper] = range.slice(2).split(' <');
  return compareVersions(version, lower) >= 0 && compareVersions(version, upper) < 0;
}
export function isStableVersion(value) { return parseVersion(value).prerelease.length === 0; }

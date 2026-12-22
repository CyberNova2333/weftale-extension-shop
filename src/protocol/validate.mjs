/** Registry v1 的结构与本对象语义校验；不代替验签、网络取证或安装授权。 */
import { RegistryError, fail } from './errors.mjs';
import { canonicalize, decodeBase64Url } from './json.mjs';
import { parseVersion, compareVersions, satisfiesRange, validateRange, isStableVersion } from './semver.mjs';

const REGISTRY = 'weftale.official';
const DIGEST = /^sha256:[0-9a-f]{64}$/;
const ID = /^(?:[a-z0-9]+(?:-[a-z0-9]+)*\.)+[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ENVIRONMENTS = ['browser', 'desktop'];
const UNITS = ['datapack', 'resourcepack', 'plugin', 'mod'];
const KINDS = [...UNITS, 'bundle'];
const DAILY = 'ml-dsa-65';
const OFFLINE = 'slh-dsa-sha2-192s';
const ROLES = ['root', 'release', 'catalog', 'revocation'];
const KEY_BYTES = { [DAILY]: 1952, [OFFLINE]: 48 };
const SIGNATURE_BYTES = { [DAILY]: 3309, [OFFLINE]: 16224 };
const FAILURES = [
  'INVALID_INTENT', 'UNSUPPORTED_ENV', 'CRYPTO_UNAVAILABLE', 'METADATA_EXPIRED',
  'METADATA_ROLLBACK', 'HASH_MISMATCH', 'SIGNATURE_INVALID', 'REVOKED',
  'PERMISSION_DENIED', 'TRUSTED_REALM_REQUIRED', 'DEPENDENCY_CONFLICT',
  'STORAGE_FULL', 'NETWORK_ERROR', 'HOST_REJECTED', 'HOST_INTEGRATION_REQUIRED',
  'ACTIVATION_DEFERRED',
];
const LIMITS = { 'catalog-head': 32768, 'catalog-index': 32768, root: 262144, 'catalog-page': 131072 };
const encoder = new TextEncoder();

function invalid(message, path) { fail('INVALID_DOCUMENT', message, path); }
function requireValue(condition, message, path) {
  if (!condition) invalid(message, path);
}
function object(value, path) {
  requireValue(value !== null && typeof value === 'object' && !Array.isArray(value), '须为对象', path);
  const proto = Object.getPrototypeOf(value);
  requireValue(proto === Object.prototype || proto === null, '须为普通数据对象', path);
}
function shape(value, required, optional = [], path = '$') {
  object(value, path);
  const allowed = new Set([...required, ...optional]);
  requireValue(Object.keys(value).every((key) => allowed.has(key)), '出现未知字段', path);
  for (const key of required) {
    requireValue(Object.hasOwn(value, key), '缺少必需字段', path + '.' + key);
  }
}
function header(value, type, required, optional = [], path = '$') {
  shape(value, ['schema', 'registry', 'type', ...required], optional, path);
  requireValue(value.schema === 1, '协议版本不受支持', path + '.schema');
  requireValue(value.registry === REGISTRY, 'Registry 标识不匹配', path + '.registry');
  requireValue(value.type === type, '对象类型不匹配', path + '.type');
}
function text(value, path, minimum = 1) {
  requireValue(typeof value === 'string' && value.length >= minimum, '须为有效字符串', path);
}
function integer(value, path, minimum = 0) {
  requireValue(Number.isSafeInteger(value) && value >= minimum, '须为允许范围内的安全整数', path);
}
function boolean(value, path) { requireValue(typeof value === 'boolean', '须为布尔值', path); }
function choice(value, values, path) { requireValue(values.includes(value), '枚举值不受支持', path); }
function list(value, path, minimum = 0, maximum = Infinity) {
  requireValue(Array.isArray(value) && value.length >= minimum && value.length <= maximum, '数组长度不符合约束', path);
}
function unique(value, key, path) {
  const seen = new Set();
  for (let i = 0; i < value.length; i++) {
    const id = key(value[i]);
    requireValue(!seen.has(id), '集合出现重复项', path + '[' + i + ']');
    seen.add(id);
  }
}
function strings(value, path, minimum = 0) {
  list(value, path, minimum);
  value.forEach((item, i) => text(item, path + '[' + i + ']'));
  unique(value, (item) => item, path);
}
function digest(value, path) { requireValue(typeof value === 'string' && DIGEST.test(value), '摘要格式不符合协议', path); }
function id(value, path) {
  requireValue(typeof value === 'string' && value.length >= 3 && value.length <= 128 && ID.test(value), '发行 ID 格式不符合协议', path);
}
function checked(operation, message, path) {
  try { return operation(); } catch (error) {
    if (error instanceof RegistryError) invalid(message, path);
    throw error;
  }
}
function version(value, path) { checked(() => parseVersion(value), '版本格式不符合协议', path); }
function range(value, path) { checked(() => validateRange(value), '版本区间不符合协议', path); }
function timestamp(value, path) {
  requireValue(typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value), '时间须为 UTC 整秒', path);
  const milliseconds = Date.parse(value);
  requireValue(Number.isFinite(milliseconds) && new Date(milliseconds).toISOString() === value.slice(0, -1) + '.000Z', '时间不是有效日历时刻', path);
  return milliseconds;
}
function validity(value, path, maximum = Infinity) {
  const issued = timestamp(value.issuedAt, path + '.issuedAt');
  const expires = timestamp(value.expiresAt, path + '.expiresAt');
  requireValue(expires > issued && expires - issued <= maximum, '有效期不符合协议', path + '.expiresAt');
}
function environments(value, path, minimum = 1) {
  list(value, path, minimum, 2);
  value.forEach((item, i) => choice(item, ENVIRONMENTS, path + '[' + i + ']'));
  unique(value, (item) => item, path);
}
function ref(value, path) {
  shape(value, ['sha256', 'bytes'], [], path);
  digest(value.sha256, path + '.sha256');
  integer(value.bytes, path + '.bytes', 1);
}
function zip(value, path) {
  shape(value, ['sha256', 'bytes', 'url', 'mediaType'], [], path);
  digest(value.sha256, path + '.sha256');
  integer(value.bytes, path + '.bytes', 1);
  requireValue(value.mediaType === 'application/zip', '归档媒体类型不匹配', path + '.mediaType');
  requireValue(value.url === '/v1/blobs/sha256/' + value.sha256.slice(7) + '.zip', '归档 URL 必须由自身摘要唯一推导', path + '.url');
}
function base64(value, path, expected) {
  return checked(() => decodeBase64Url(value, expected), 'Base64url 编码或字节长度不符合协议', path);
}
function publicKey(value, path, expectedAlgorithm) {
  shape(value, ['keyId', 'alg', 'publicKey'], [], path);
  digest(value.keyId, path + '.keyId');
  choice(value.alg, expectedAlgorithm ? [expectedAlgorithm] : [DAILY, OFFLINE], path + '.alg');
  base64(value.publicKey, path + '.publicKey', KEY_BYTES[value.alg]);
}
function signature(value, role, path) {
  shape(value, ['role', 'keyId', 'alg', 'value'], [], path);
  requireValue(value.role === role, '签名角色不匹配', path + '.role');
  const algorithm = role === 'root' ? OFFLINE : DAILY;
  requireValue(value.alg === algorithm, '角色签名算法不匹配', path + '.alg');
  digest(value.keyId, path + '.keyId');
  base64(value.value, path + '.value', SIGNATURE_BYTES[algorithm]);
}
function envelope(value, path) { shape(value, ['signed', 'signatures'], [], path); }
function oneSignature(value, role, path) {
  list(value, path, 1, 1);
  signature(value[0], role, path + '[0]');
}
function commit(value, path) {
  requireValue(typeof value === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value), '须为完整 Git 对象 ID', path);
}
function isPrivateIPv4(hostname) {
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(hostname)) return false;
  const [a, b, c] = hostname.split('.').map(Number);
  return a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)))) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113);
}
const FORBIDDEN_DISPLAY_CHARS = /[\p{Cc}\p{Cf}\p{Cn}\p{Co}\p{Zl}\p{Zp}]/u;
const HAS_LATIN = /\p{Script=Latin}/u;
const HAS_CYRILLIC = /\p{Script=Cyrillic}/u;
const HAS_GREEK = /\p{Script=Greek}/u;

function safeDisplayName(value, path, maxLen = 128) {
  text(value, path);
  requireValue(value.length <= maxLen, `展示名长度不得超过 ${maxLen} 字符`, path);
  const normalized = value.normalize('NFC');
  requireValue(normalized === normalized.trim(), '展示名不得含首尾空白', path);
  requireValue(!FORBIDDEN_DISPLAY_CHARS.test(normalized), '展示名不得含 Bidi、零宽、控制或私用区字符', path);
  const hasLatin = HAS_LATIN.test(normalized);
  const hasCyrillic = HAS_CYRILLIC.test(normalized);
  const hasGreek = HAS_GREEK.test(normalized);
  requireValue(
    (hasLatin ? 1 : 0) + (hasCyrillic ? 1 : 0) + (hasGreek ? 1 : 0) <= 1,
    '展示名不得混用拉丁／西里尔／希腊易混淆脚本',
    path,
  );
}

function parseIPv6Hextets(raw) {
  const ip = raw.toLowerCase().split('%')[0];
  const doubleColon = ip.indexOf('::');
  if (doubleColon !== -1 && ip.indexOf('::', doubleColon + 2) !== -1) return null;
  const expandSide = (part) => {
    if (!part) return [];
    const pieces = part.split(':');
    const out = [];
    for (let i = 0; i < pieces.length; i++) {
      const piece = pieces[i];
      if (i === pieces.length - 1 && piece.includes('.')) {
        if (!/^\d+\.\d+\.\d+\.\d+$/.test(piece)) return null;
        const octets = piece.split('.').map(Number);
        if (octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
        out.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(piece)) return null;
        out.push(Number.parseInt(piece, 16));
      }
    }
    return out;
  };
  if (doubleColon === -1) {
    const groups = expandSide(ip);
    return groups && groups.length === 8 ? groups : null;
  }
  const left = expandSide(ip.slice(0, doubleColon));
  const right = expandSide(ip.slice(doubleColon + 2));
  if (!left || !right || left.length + right.length >= 8) return null;
  return [...left, ...new Array(8 - left.length - right.length).fill(0), ...right];
}

function isPrivateIPv6(hostname) {
  if (!hostname.startsWith('[')) return false;
  const groups = parseIPv6Hextets(hostname.slice(1, -1));
  if (!groups) return true;
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups;
  const v4From = (hi, lo) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) return true;
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
    return isPrivateIPv4(v4From(g6, g7));
  }
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0xffff && g5 === 0) {
    return isPrivateIPv4(v4From(g6, g7));
  }
  if (g0 === 0x0064 && g1 === 0xff9b) {
    if (g2 === 1) return true;
    if (g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) return isPrivateIPv4(v4From(g6, g7));
  }
  if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) return true;
  if (g0 === 0x2001 && (g1 === 0x0000 || g1 === 0x0db8 || (g1 === 0x0002 && g2 === 0x0000))) return true;
  if (g0 === 0x2002 && isPrivateIPv4(v4From(g1, g2))) return true;
  if ((g0 & 0xfe00) === 0xfc00 || (g0 & 0xffc0) === 0xfe80 || (g0 & 0xffc0) === 0xfec0 || (g0 & 0xff00) === 0xff00) return true;
  return false;
}
function sourceURL(value, path) {
  text(value, path);
  requireValue(value === value.trim() && !/[\u0000-\u0020\u007f\\\\]/.test(value), '来源 URL 不得包含空白、控制字符或反斜线', path);
  let url;
  try { url = new URL(value); } catch { invalid('来源须为有效 HTTPS URL', path); }
  requireValue(url.protocol === 'https:' && !url.username && !url.password && !!url.hostname, '来源须为无凭据 HTTPS URL', path);
  const hostname = url.hostname.toLowerCase().replace(/\.$/, '');
  requireValue(hostname !== 'localhost' && !hostname.endsWith('.localhost') && !isPrivateIPv4(hostname) && !isPrivateIPv6(hostname), '来源不得指向字面本机或非公开地址', path);
  // 域名解析、地址固定及每次重定向仍须由无特权获取阶段独立校验。
}
function source(value, path) {
  object(value, path);
  choice(value.mode, ['prebuilt', 'build'], path + '.mode');
  shape(value, ['mode', 'repository', 'commit', ...(value.mode === 'prebuilt' ? ['url'] : ['recipeId', 'lockfileSha256'])], [], path);
  sourceURL(value.repository, path + '.repository');
  commit(value.commit, path + '.commit');
  if (value.mode === 'prebuilt') sourceURL(value.url, path + '.url');
  else {
    text(value.recipeId, path + '.recipeId');
    digest(value.lockfileSha256, path + '.lockfileSha256');
  }
}
function relativePath(value, path, allowDot = false) {
  text(value, path);
  if (allowDot && value === '.') return;
  requireValue(!/[\u0000-\u001f\u007f\\]/.test(value) && !value.startsWith('/') &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..') &&
    !/^[A-Za-z]:/.test(value), '须为安全的相对归档路径', path);
}
function permissions(value, path) {
  shape(value, ['caps', 'registers', 'writes', 'flagNamespaces', 'persistence'], [], path);
  list(value.caps, path + '.caps');
  value.caps.forEach((item, i) => {
    const p = path + '.caps[' + i + ']';
    shape(item, ['name', 'optional'], [], p);
    text(item.name, p + '.name');
    boolean(item.optional, p + '.optional');
  });
  unique(value.caps, (item) => item.name, path + '.caps');
  list(value.registers, path + '.registers');
  value.registers.forEach((item, i) => {
    const p = path + '.registers[' + i + ']';
    shape(item, ['slot', 'name'], ['formats'], p);
    text(item.slot, p + '.slot');
    text(item.name, p + '.name');
    if (Object.hasOwn(item, 'formats')) strings(item.formats, p + '.formats', 1);
  });
  unique(value.registers, (item) => item.slot + '\0' + item.name, path + '.registers');
  shape(value.writes, ['hooks', 'intercepts', 'isolateProvides', 'invokes'], [], path + '.writes');
  list(value.writes.hooks, path + '.writes.hooks');
  value.writes.hooks.forEach((item, i) => {
    const p = path + '.writes.hooks[' + i + ']';
    shape(item, ['slot', 'phase'], [], p);
    text(item.slot, p + '.slot');
    choice(item.phase, ['before', 'after', 'replace'], p + '.phase');
  });
  unique(value.writes.hooks, (item) => item.slot + '\0' + item.phase, path + '.writes.hooks');
  for (const field of ['intercepts', 'isolateProvides', 'invokes']) strings(value.writes[field], path + '.writes.' + field);
  strings(value.flagNamespaces, path + '.flagNamespaces');
  choice(value.persistence, ['none', 'closed', 'public', null], path + '.persistence');
}
function unit(value, path) {
  object(value, path);
  choice(value.kind, UNITS, path + '.kind');
  const isData = value.kind === 'datapack' || value.kind === 'resourcepack';
  shape(value, ['dir', 'id', 'version', 'targets', 'archiveHash', 'permissions', 'kind', 'execution', isData ? 'ir' : 'entry'], [], path);
  relativePath(value.dir, path + '.dir', true);
  id(value.id, path + '.id');
  version(value.version, path + '.version');
  strings(value.targets, path + '.targets');
  digest(value.archiveHash, path + '.archiveHash');
  permissions(value.permissions, path + '.permissions');
  if (isData) {
    requireValue(value.execution === 'data', '声明式单元不得采用代码执行等级', path + '.execution');
    text(value.ir, path + '.ir');
    requireValue(value.permissions.caps.length === 0 && value.permissions.registers.length === 0, '数据单元不得声明代码能力或登记位', path + '.permissions');
    for (const field of ['hooks', 'intercepts', 'isolateProvides', 'invokes']) {
      requireValue(value.permissions.writes[field].length === 0, '数据单元不得声明代码写边或受控调用', path + '.permissions.writes.' + field);
    }
  } else {
    choice(value.execution, value.kind === 'plugin' ? ['isolated-codec', 'trusted-realm'] : ['trusted-realm'], path + '.execution');
    relativePath(value.entry, path + '.entry');
    requireValue(value.entry.startsWith('code/') && value.entry.length > 5, '代码入口须在 code 目录内', path + '.entry');
    requireValue(value.permissions.persistence !== null, '代码单元须明确持久化声明', path + '.permissions.persistence');
    const hasWrites = ['hooks', 'intercepts', 'isolateProvides'].some((field) => value.permissions.writes[field].length > 0);
    requireValue(value.kind === (hasWrites ? 'mod' : 'plugin'), '代码档位与宿主写边推导不一致', path + '.kind');
    const hasCodec = value.permissions.registers.some((item) => item.slot === 'translate:codec@1');
    requireValue((value.execution === 'isolated-codec') === hasCodec, '执行等级与宿主 codec 装载路径不一致', path + '.execution');
    if (value.execution === 'isolated-codec') {
      requireValue(value.permissions.registers.length > 0, '隔离 codec 须声明格式登记', path + '.permissions.registers');
      value.permissions.registers.forEach((item, i) => {
        const p = path + '.permissions.registers[' + i + ']';
        requireValue(item.slot === 'translate:codec@1', '隔离 codec 不得声明其它登记位', p + '.slot');
        strings(item.formats, p + '.formats', 1);
      });
      for (const field of ['hooks', 'intercepts', 'isolateProvides']) {
        requireValue(value.permissions.writes[field].length === 0, '隔离 codec 不得声明该写边', path + '.permissions.writes.' + field);
      }
    }
  }
}
function dependency(value, path) {
  shape(value, ['id', 'range', 'version', 'manifest', 'environments', 'optional'], [], path);
  id(value.id, path + '.id');
  range(value.range, path + '.range');
  version(value.version, path + '.version');
  requireValue(satisfiesRange(value.version, value.range), '锁定版本不在声明区间内', path + '.version');
  ref(value.manifest, path + '.manifest');
  environments(value.environments, path + '.environments');
  boolean(value.optional, path + '.optional');
}
function manifestBody(value, path) {
  header(value, 'manifest', ['id', 'version', 'kind', 'name', 'summary', 'category', 'tags', 'license', 'publisher', 'hostRange', 'environments', 'units', 'dependencies', 'artifact', 'source'], [], path);
  id(value.id, path + '.id');
  version(value.version, path + '.version');
  choice(value.kind, KINDS, path + '.kind');
  safeDisplayName(value.name, path + '.name');
  for (const field of ['category', 'license']) text(value[field], path + '.' + field);
  text(value.summary, path + '.summary', 0);
  strings(value.tags, path + '.tags');
  shape(value.publisher, ['name', 'key'], [], path + '.publisher');
  safeDisplayName(value.publisher.name, path + '.publisher.name');
  publicKey(value.publisher.key, path + '.publisher.key', DAILY);
  range(value.hostRange, path + '.hostRange');
  environments(value.environments, path + '.environments');
  list(value.units, path + '.units', 1);
  value.units.forEach((item, i) => unit(item, path + '.units[' + i + ']'));
  unique(value.units, (item) => item.id, path + '.units');
  unique(value.units, (item) => item.dir, path + '.units');
  if (value.kind !== 'bundle') {
    requireValue(value.units.length === 1, '独立单元包只能包含一个单元', path + '.units');
    const only = value.units[0];
    requireValue(only.dir === '.' && only.id === value.id && only.version === value.version && only.kind === value.kind, '独立单元与外层发行身份不一致', path + '.units[0]');
  } else {
    const pkgNs = value.id.split('.')[0];
    value.units.forEach((item, i) => {
      requireValue(item.id.split('.')[0] === pkgNs, '组合包所有子单元 ID 必须与外层包同属同一命名空间', `${path}.units[${i}].id`);
    });
    // NUL 不允许出现在原路径中；以它替换分隔符，使所有子项紧随父项排列。
    // 避免对一个超长多段路径反复 slice/join 导致平方级时间。
    const dirs = value.units.map((item) => item.dir.replaceAll('/', '\0')).sort();
    dirs.forEach((dir, i) => {
      requireValue(dir !== '.', '组合包单元须处于独立子目录', path + '.units');
      requireValue(i === 0 || !dir.startsWith(dirs[i - 1] + '\0'), '组合包单元目录不得相互包含', path + '.units');
    });
  }
  list(value.dependencies, path + '.dependencies');
  const used = new Set();
  const counts = new Map(ENVIRONMENTS.map((environment) => [environment, 0]));
  value.dependencies.forEach((item, i) => {
    const p = path + '.dependencies[' + i + ']';
    dependency(item, p);
    requireValue(item.id !== value.id, '包不得依赖自身', p + '.id');
    for (const environment of item.environments) {
      requireValue(value.environments.includes(environment), '依赖环境超出当前发行环境', p + '.environments');
      const coordinate = item.id + '\0' + environment;
      requireValue(!used.has(coordinate), '同环境出现重复依赖 ID', p + '.id');
      used.add(coordinate);
      counts.set(environment, counts.get(environment) + 1);
      requireValue(counts.get(environment) < 128, '单环境直接依赖已超出闭包预算', p + '.environments');
    }
  });
  zip(value.artifact, path + '.artifact');
  source(value.source, path + '.source');
}
function manifest(value, proposal, path) {
  envelope(value, path);
  manifestBody(value.signed, path + '.signed');
  list(value.signatures, path + '.signatures', proposal ? 1 : 2, proposal ? 1 : 2);
  signature(value.signatures[0], 'publisher', path + '.signatures[0]');
  requireValue(value.signatures[0].keyId === value.signed.publisher.key.keyId, '发布者签名指纹与正文公钥不一致', path + '.signatures[0].keyId');
  if (!proposal) {
    signature(value.signatures[1], 'release', path + '.signatures[1]');
    requireValue(value.signatures[0].keyId !== value.signatures[1].keyId, '发布者与商店发行角色不得复用密钥', path + '.signatures');
  }
}
function yank(value, path) {
  envelope(value, path);
  header(value.signed, 'yank', ['id', 'versions', 'reason'], [], path + '.signed');
  id(value.signed.id, path + '.signed.id');
  list(value.signed.versions, path + '.signed.versions', 1);
  value.signed.versions.forEach((item, i) => version(item, path + '.signed.versions[' + i + ']'));
  unique(value.signed.versions, (item) => item, path + '.signed.versions');
  text(value.signed.reason, path + '.signed.reason');
  oneSignature(value.signatures, 'publisher', path + '.signatures');
}
function submission(value, path) {
  object(value, path);
  choice(value.action, ['publish', 'yank'], path + '.action');
  shape(value, ['action', value.action === 'publish' ? 'proposal' : 'request'], [], path);
  if (value.action === 'publish') manifest(value.proposal, true, path + '.proposal');
  else yank(value.request, path + '.request');
}
function root(value, path) {
  envelope(value, path);
  const body = value.signed, p = path + '.signed';
  header(body, 'root', ['version', 'issuedAt', 'expiresAt', 'keys', 'roles', 'retiredReleaseKeys', 'minCatalogSequence', 'minRevocationSequence'], ['recoveryRevocations'], p);
  integer(body.version, p + '.version', 1);
  validity(body, p);
  list(body.keys, p + '.keys', 1);
  body.keys.forEach((item, i) => publicKey(item, p + '.keys[' + i + ']'));
  unique(body.keys, (item) => item.keyId, p + '.keys');
  const keys = new Map(body.keys.map((item) => [item.keyId, item]));
  shape(body.roles, ROLES, [], p + '.roles');
  const assigned = new Set();
  for (const role of ROLES) {
    const policy = body.roles[role], rp = p + '.roles.' + role;
    shape(policy, ['threshold', 'keyIds'], [], rp);
    integer(policy.threshold, rp + '.threshold', 1);
    if (role !== 'root') requireValue(policy.threshold === 1, 'v1 在线角色阈值固定为 1', rp + '.threshold');
    list(policy.keyIds, rp + '.keyIds', 1);
    policy.keyIds.forEach((item, i) => {
      const kp = rp + '.keyIds[' + i + ']';
      digest(item, kp);
      requireValue(keys.has(item), '角色引用未登记公钥', kp);
      requireValue(!assigned.has(item), '角色不得重复或跨角色复用公钥', kp);
      requireValue(keys.get(item).alg === (role === 'root' ? OFFLINE : DAILY), '公钥算法与根角色不匹配', kp);
      assigned.add(item);
    });
    requireValue(policy.threshold <= policy.keyIds.length, '根阈值超过可用公钥数', rp + '.threshold');
  }
  list(body.retiredReleaseKeys, p + '.retiredReleaseKeys');
  body.retiredReleaseKeys.forEach((item, i) => {
    const rp = p + '.retiredReleaseKeys[' + i + ']';
    shape(item, ['key', 'accepted'], [], rp);
    publicKey(item.key, rp + '.key', DAILY);
    ref(item.accepted, rp + '.accepted');
    requireValue(!assigned.has(item.key.keyId), '退役发行密钥不得仍获当前角色授权', rp + '.key.keyId');
  });
  unique(body.retiredReleaseKeys, (item) => item.key.keyId, p + '.retiredReleaseKeys');
  integer(body.minCatalogSequence, p + '.minCatalogSequence');
  integer(body.minRevocationSequence, p + '.minRevocationSequence');
  if (Object.hasOwn(body, 'recoveryRevocations')) {
    ref(body.recoveryRevocations, p + '.recoveryRevocations');
    requireValue(body.minRevocationSequence >= 1, '恢复基线序号必须至少为 1', p + '.minRevocationSequence');
  }
  list(value.signatures, path + '.signatures', 1);
  value.signatures.forEach((item, i) => signature(item, 'root', path + '.signatures[' + i + ']'));
  unique(value.signatures, (item) => item.keyId, path + '.signatures');
  // 换根允许携带旧根签名；旧、新阈值与公钥指纹由密码学验收器分别验证。
}
function catalogHead(value, path) {
  envelope(value, path);
  const body = value.signed, p = path + '.signed';
  header(body, 'catalog-head', ['sequence', 'rootVersion', 'issuedAt', 'expiresAt', 'minRevocationSequence', 'index'], [], p);
  integer(body.sequence, p + '.sequence', 1);
  integer(body.rootVersion, p + '.rootVersion', 1);
  integer(body.minRevocationSequence, p + '.minRevocationSequence');
  validity(body, p, 86400000);
  ref(body.index, p + '.index');
  oneSignature(value.signatures, 'catalog', path + '.signatures');
}
function selector(value, path) {
  object(value, path);
  choice(value.kind, ['id', 'versions', 'zip', 'unit-hash', 'key'], path + '.kind');
  const fields = { id: ['id'], versions: ['id', 'range'], zip: ['sha256'], 'unit-hash': ['archiveHash'], key: ['role', 'keyId'] };
  shape(value, ['kind', ...fields[value.kind]], [], path);
  if (value.kind === 'id' || value.kind === 'versions') id(value.id, path + '.id');
  if (value.kind === 'versions') range(value.range, path + '.range');
  if (value.kind === 'zip') digest(value.sha256, path + '.sha256');
  if (value.kind === 'unit-hash') digest(value.archiveHash, path + '.archiveHash');
  if (value.kind === 'key') {
    choice(value.role, ['publisher', 'release'], path + '.role');
    digest(value.keyId, path + '.keyId');
  }
}
function revocations(value, path) {
  envelope(value, path);
  const body = value.signed, p = path + '.signed';
  header(body, 'revocation-list', ['sequence', 'rootVersion', 'issuedAt', 'expiresAt', 'entries'], [], p);
  integer(body.sequence, p + '.sequence', 1);
  integer(body.rootVersion, p + '.rootVersion', 1);
  validity(body, p, 21600000);
  list(body.entries, p + '.entries');
  body.entries.forEach((item, i) => {
    const ep = p + '.entries[' + i + ']';
    shape(item, ['ruleId', 'selector', 'reason', 'notice', 'issuedAt'], [], ep);
    text(item.ruleId, ep + '.ruleId');
    selector(item.selector, ep + '.selector');
    choice(item.reason, ['malware', 'vulnerability', 'key-compromise', 'integrity'], ep + '.reason');
    text(item.notice, ep + '.notice');
    requireValue(timestamp(item.issuedAt, ep + '.issuedAt') <= Date.parse(body.issuedAt), '吊销规则签发时间不得晚于列表', ep + '.issuedAt');
  });
  unique(body.entries, (item) => item.ruleId, p + '.entries');
  oneSignature(value.signatures, 'revocation', path + '.signatures');
}
function card(value, path) {
  shape(value, ['id', 'name', 'summary', 'kind', 'category', 'tags', 'environments', 'latestStable', 'listed', 'detail'], [], path);
  id(value.id, path + '.id');
  text(value.name, path + '.name');
  text(value.summary, path + '.summary', 0);
  choice(value.kind, KINDS, path + '.kind');
  text(value.category, path + '.category');
  strings(value.tags, path + '.tags');
  boolean(value.listed, path + '.listed');
  environments(value.environments, path + '.environments', value.listed ? 1 : 0);
  if (value.latestStable !== null) {
    version(value.latestStable, path + '.latestStable');
    requireValue(isStableVersion(value.latestStable), '稳定版字段不得指向预发行版', path + '.latestStable');
  }
  requireValue(value.listed || (value.environments.length === 0 && value.latestStable === null), '全撤架卡片不得保留可装环境或稳定版', path);
  ref(value.detail, path + '.detail');
}
function catalogIndex(value, path) {
  header(value, 'catalog-index', ['listedCount', 'featured', 'directory'], [], path);
  integer(value.listedCount, path + '.listedCount');
  list(value.featured, path + '.featured', 0, 12);
  value.featured.forEach((item, i) => {
    card(item, path + '.featured[' + i + ']');
    requireValue(item.listed, '精选卡片必须仍在架', path + '.featured[' + i + '].listed');
  });
  unique(value.featured, (item) => item.id, path + '.featured');
  requireValue(value.listedCount >= value.featured.length, '在架数量少于精选卡片数', path + '.listedCount');
  ref(value.directory, path + '.directory');
}
function catalogDirectory(value, path) {
  header(value, 'catalog-directory', ['pages'], [], path);
  list(value.pages, path + '.pages');
  value.pages.forEach((item, i) => {
    const p = path + '.pages[' + i + ']';
    shape(item, ['firstId', 'lastId', 'page'], [], p);
    id(item.firstId, p + '.firstId');
    id(item.lastId, p + '.lastId');
    requireValue(item.firstId <= item.lastId, '分页区间必须正向', p);
    requireValue(i === 0 || value.pages[i - 1].lastId < item.firstId, '分页区间必须有序且不重叠', p);
    ref(item.page, p + '.page');
  });
  unique(value.pages, (item) => item.page.sha256, path + '.pages');
}
function catalogPage(value, path) {
  header(value, 'catalog-page', ['items'], [], path);
  list(value.items, path + '.items', 1);
  value.items.forEach((item, i) => {
    card(item, path + '.items[' + i + ']');
    requireValue(i === 0 || value.items[i - 1].id < item.id, '卡片必须按唯一 ID 升序排列', path + '.items[' + i + ']');
  });
}
function catalogDetail(value, path) {
  header(value, 'catalog-detail', ['id', 'versions'], [], path);
  id(value.id, path + '.id');
  list(value.versions, path + '.versions', 1);
  value.versions.forEach((item, i) => {
    const p = path + '.versions[' + i + ']';
    object(item, p);
    choice(item.state, ['listed', 'yanked'], p + '.state');
    shape(item, ['state', 'version', 'environments', 'hostRange', 'manifest', ...(item.state === 'yanked' ? ['reason'] : [])], [], p);
    version(item.version, p + '.version');
    requireValue(i === 0 || compareVersions(value.versions[i - 1].version, item.version) > 0, '历史版本必须按 SemVer 严格降序排列', p + '.version');
    environments(item.environments, p + '.environments');
    range(item.hostRange, p + '.hostRange');
    ref(item.manifest, p + '.manifest');
    if (item.state === 'yanked') text(item.reason, p + '.reason');
  });
}
function approvals(value, path) {
  header(value, 'retired-approvals', ['keyId', 'manifestDigests'], [], path);
  digest(value.keyId, path + '.keyId');
  list(value.manifestDigests, path + '.manifestDigests');
  value.manifestDigests.forEach((item, i) => digest(item, path + '.manifestDigests[' + i + ']'));
  unique(value.manifestDigests, (item) => item, path + '.manifestDigests');
}
function versionBinding(value, path) {
  header(value, 'version-binding', ['id', 'version', 'proposalSha256', 'manifest', 'mergeCommit'], [], path);
  id(value.id, path + '.id');
  version(value.version, path + '.version');
  digest(value.proposalSha256, path + '.proposalSha256');
  ref(value.manifest, path + '.manifest');
  commit(value.mergeCommit, path + '.mergeCommit');
}
function unitBinding(value, path) {
  header(value, 'unit-binding', ['id', 'version', 'archiveHash', 'publisherKeyId'], [], path);
  id(value.id, path + '.id');
  version(value.version, path + '.version');
  digest(value.archiveHash, path + '.archiveHash');
  digest(value.publisherKeyId, path + '.publisherKeyId');
}
function intent(value, path) {
  header(value, 'install-intent', ['id', 'version'], ['manifestSha256'], path);
  id(value.id, path + '.id');
  version(value.version, path + '.version');
  if (Object.hasOwn(value, 'manifestSha256')) digest(value.manifestSha256, path + '.manifestSha256');
}
function message(value, type, path) {
  if (type === 'install-result') {
    object(value, path);
    choice(value.status, ['awaiting-confirmation', 'installed', 'cancelled', 'failed'], path + '.status');
    header(value, type, ['requestId', 'status', ...(value.status === 'failed' ? ['code'] : [])], [], path);
    base64(value.requestId, path + '.requestId', 16);
    if (value.status === 'failed') choice(value.code, FAILURES, path + '.code');
    return;
  }
  header(value, type, ['requestId', 'challenge', ...(type === 'install-request' ? ['intent'] : [])], [], path);
  base64(value.requestId, path + '.requestId', 16);
  requireValue(base64(value.challenge, path + '.challenge').length >= 16, 'challenge 随机值至少需要 128 位', path + '.challenge');
  requireValue(value.challenge !== value.requestId, 'challenge 与请求 ID 须独立生成', path + '.challenge');
  if (type === 'install-request') intent(value.intent, path + '.intent');
}
function receipt(value, path) {
  shape(value, ['registry', 'packageId', 'generation', 'environment', 'graph', 'grantedPermissionsSha256', 'rootVersion', 'catalogSequence', 'revocationSequence'], [], path);
  requireValue(value.registry === REGISTRY, 'Registry 标识不匹配', path + '.registry');
  id(value.packageId, path + '.packageId');
  integer(value.generation, path + '.generation', 1);
  choice(value.environment, ENVIRONMENTS, path + '.environment');
  for (const field of ['rootVersion', 'catalogSequence', 'revocationSequence']) integer(value[field], path + '.' + field, 1);
  digest(value.grantedPermissionsSha256, path + '.grantedPermissionsSha256');
  list(value.graph, path + '.graph', 1, 128);
  value.graph.forEach((item, i) => {
    const p = path + '.graph[' + i + ']';
    shape(item, ['id', 'version', 'manifest', 'zipSha256', 'dependencies'], [], p);
    id(item.id, p + '.id');
    version(item.version, p + '.version');
    ref(item.manifest, p + '.manifest');
    digest(item.zipSha256, p + '.zipSha256');
    list(item.dependencies, p + '.dependencies', 0, 128);
    item.dependencies.forEach((dep, j) => id(dep, p + '.dependencies[' + j + ']'));
    unique(item.dependencies, (dep) => dep, p + '.dependencies');
  });
  unique(value.graph, (item) => item.id, path + '.graph');
  const graph = new Map(value.graph.map((item) => [item.id, item]));
  requireValue(graph.has(value.packageId), '回执图缺少根包', path + '.packageId');
  for (const item of value.graph) {
    for (const dep of item.dependencies) requireValue(graph.has(dep), '回执依赖不在闭包内', path + '.graph');
  }
  const visiting = new Set(), heights = new Map();
  function visit(current, depth) {
    requireValue(depth <= 16, '回执依赖深度超过预算', path + '.graph');
    requireValue(!visiting.has(current), '回执依赖出现环', path + '.graph');
    if (heights.has(current)) {
      requireValue(depth + heights.get(current) - 1 <= 16, '回执依赖深度超过预算', path + '.graph');
      return heights.get(current);
    }
    visiting.add(current);
    let height = 1;
    for (const child of graph.get(current).dependencies) height = Math.max(height, 1 + visit(child, depth + 1));
    visiting.delete(current);
    heights.set(current, height);
    return height;
  }
  visit(value.packageId, 1);
  requireValue(heights.size === graph.size, '回执图包含根包不可达的单元', path + '.graph');
}
const VALIDATORS = {
  manifest: (value, path) => manifest(value, false, path),
  proposal: (value, path) => manifest(value, true, path),
  submission, root,
  'catalog-head': catalogHead, 'revocation-list': revocations,
  'catalog-index': catalogIndex, 'catalog-directory': catalogDirectory,
  'catalog-page': catalogPage, 'catalog-detail': catalogDetail,
  'retired-approvals': approvals, 'version-binding': versionBinding,
  'unit-binding': unitBinding, 'install-intent': intent,
  'install-challenge': (value, path) => message(value, 'install-challenge', path),
  'install-request': (value, path) => message(value, 'install-request', path),
  'install-result': (value, path) => message(value, 'install-result', path),
  'install-receipt': receipt,
};

export const DOCUMENT_KINDS = Object.freeze(Object.keys(VALIDATORS));

/** 成功只说明本对象通过结构和语义检查，返回同一值；不创建授权或可信标记。 */
export function validateDocument(value, { kind } = {}) {
  // 同时覆盖直接传入对象的非 JSON 值、访问器、孤立代理字符和解析预算。
  const serialized = canonicalize(value);
  object(value, '$');
  if (kind === undefined) {
    if (Object.hasOwn(value, 'action')) kind = 'submission';
    else if (Object.hasOwn(value, 'signed')) {
      const type = value.signed?.type;
      kind = type === 'manifest' && Array.isArray(value.signatures) && value.signatures.length === 1 ? 'proposal' : type;
    } else if (Object.hasOwn(value, 'type')) kind = value.type;
    else if (Object.hasOwn(value, 'packageId') && Object.hasOwn(value, 'graph')) kind = 'install-receipt';
  }
  if (typeof kind !== 'string' || !Object.hasOwn(VALIDATORS, kind)) {
    fail('INVALID_KIND', '对象类型无法识别或不受支持', '$');
  }
  requireValue(encoder.encode(serialized).byteLength <= (LIMITS[kind] ?? 8388608), '对象超过该类型的字节预算', '$');
  VALIDATORS[kind](value, '$');
  return value;
}

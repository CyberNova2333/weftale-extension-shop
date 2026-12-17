import test from 'node:test';
import assert from 'node:assert/strict';
import { RegistryError } from '../src/protocol/errors.mjs';
import { validateDocument, DOCUMENT_KINDS } from '../src/protocol/validate.mjs';
import { fixture, clone, manifest, root, key, signature, ref, digest, card } from './fixtures.mjs';

function rejects(value, kind) {
  assert.throws(() => validateDocument(value, kind ? { kind } : {}), error => error instanceof RegistryError);
}
function changed(kind, mutate) {
  const value = fixture(kind);
  mutate(value);
  rejects(value, kind);
}
function dependency(id = 'paper.shared', environments = ['browser'], version = '1.0.0') {
  return { id, range: '>=1.0.0 <3.0.0', version, manifest: ref('b'), environments, optional: false };
}
function chain(length) {
  const value = fixture('install-receipt'), template = value.graph[0];
  const names = Array.from({ length }, (_, i) => i ? 'paper.node-' + i : 'paper.demo');
  value.graph = names.map((id, i) => ({ ...clone(template), id, dependencies: i + 1 < names.length ? [names[i + 1]] : [] }));
  return value;
}

for (const kind of DOCUMENT_KINDS) {
  test('结构入口接受 ' + kind + ' 并保持对象身份', () => {
    const value = fixture(kind);
    assert.equal(validateDocument(value, { kind }), value);
    assert.equal(validateDocument(value), value);
  });
}
test('所有顶层对象拒绝未知字段和缺失字段', () => {
  for (const kind of DOCUMENT_KINDS) {
    changed(kind, value => { value.unexpected = true; });
    changed(kind, value => { delete value[Object.keys(value)[0]]; });
  }
});
test('显式类型不按签名数量降级，未定义的正文入口不放行', () => {
  rejects(fixture('proposal'), 'manifest');
  rejects(fixture('manifest'), 'proposal');
  changed('manifest', value => value.signatures.reverse());
  assert.throws(() => validateDocument(fixture('manifest'), { kind: 'manifest-body' }), error => error.code === 'INVALID_KIND');
});
test('签名角色、公钥关联与嵌套字段严格检查', () => {
  changed('manifest', value => { value.signed.publisher.key.secret = 'placeholder'; });
  changed('manifest', value => { value.signatures[0].keyId = digest('d'); });
  changed('manifest', value => { value.signatures[1].role = 'catalog'; });
  changed('manifest', value => { value.signatures[1].keyId = value.signatures[0].keyId; });
  changed('manifest', value => { value.signatures[1].value = value.signatures[1].value.slice(1); });
});
test('摘要与下载路径绑定，长度不得溢出安全整数', () => {
  changed('manifest', value => { value.signed.artifact.sha256 = 'sha256:' + 'A'.repeat(64); });
  changed('manifest', value => { value.signed.artifact.url += '?download=1'; });
  changed('manifest', value => { value.signed.artifact.bytes = 0; });
  changed('manifest', value => { value.signed.artifact.bytes = Number.MAX_SAFE_INTEGER + 1; });
});
test('发行 ID 与版本范围拒绝混淆值', () => {
  for (const id of ['Paper.demo', 'paper', 'paper..demo', 'paper.demo/other', 'paper.演示']) {
    changed('manifest', value => { value.signed.id = id; });
  }
  for (const version of ['1.0', '01.0.0', '1.0.0+build', '1.0.0-01']) {
    changed('manifest', value => { value.signed.version = version; });
  }
  changed('manifest', value => { value.signed.hostRange = '>=2.0.0 <1.0.0'; });
});
test('来源须在签名正文，预构建与配方不混用', () => {
  const value = fixture('proposal');
  value.signed.source = { mode: 'build', repository: 'https://example.com/source.git', commit: 'b'.repeat(64), recipeId: 'static-esm-v1', lockfileSha256: digest('a') };
  assert.doesNotThrow(() => validateDocument(value));
  changed('submission', value => { value.source = value.proposal.signed.source; });
  changed('manifest', value => { delete value.signed.source; });
  changed('manifest', value => { value.signed.source.mode = 'build'; });
  changed('manifest', value => { value.signed.source.commit = 'a'.repeat(7); });
});
test('环境不相交时允许独立锁版，同环境重复边和区间错配拒绝', () => {
  const value = manifest();
  value.signed.dependencies = [dependency(), dependency('paper.shared', ['desktop'], '2.0.0')];
  assert.doesNotThrow(() => validateDocument(value));
  const overlap = clone(value);
  overlap.signed.dependencies[1].environments = ['browser', 'desktop'];
  rejects(overlap);
  const outside = clone(value);
  outside.signed.dependencies[1].version = '3.0.0';
  rejects(outside);
  changed('manifest', value => { value.signed.dependencies = [dependency('paper.demo')]; });
  changed('manifest', value => { value.signed.environments = ['browser', 'browser']; });
});
test('依赖预算按单环境计数且包含根包', () => {
  const value = manifest();
  for (let i = 0; i < 127; i++) {
    value.signed.dependencies.push(dependency('paper.dep-' + i, ['browser']));
    value.signed.dependencies.push(dependency('paper.dep-' + i, ['desktop'], '2.0.0'));
  }
  assert.doesNotThrow(() => validateDocument(value));
  value.signed.dependencies.push(dependency('paper.extra', ['browser']));
  rejects(value);
});
test('根角色恢复字段与旧根签名保持兼容', () => {
  const value = root();
  value.signatures.push(signature('root', key('slh-dsa-sha2-192s', 99).keyId));
  assert.doesNotThrow(() => validateDocument(value));
  value.signatures.push(clone(value.signatures[0]));
  rejects(value);
  changed('root', value => { value.signed.recoveryRevocations = ref('b'); });
  const recovery = root();
  recovery.signed.recoveryRevocations = ref('b');
  recovery.signed.minRevocationSequence = 1;
  assert.doesNotThrow(() => validateDocument(recovery));
});
test('在线对象序号与最大有效期约束', () => {
  changed('catalog-head', value => { value.signed.sequence = 0; });
  changed('catalog-head', value => { value.signed.expiresAt = '2026-12-05T00:00:01Z'; });
  changed('revocation-list', value => { value.signed.expiresAt = '2026-12-04T06:00:01Z'; });
  changed('root', value => { value.signed.expiresAt = value.signed.issuedAt; });
});
test('吊销选择器不混用字段，规则 ID 与签发时间自洽', () => {
  const value = fixture('revocation-list');
  const rule = { ruleId: 'incident-1', selector: { kind: 'versions', id: 'paper.demo', range: '>=1.0.0 <2.0.0' }, reason: 'vulnerability', notice: '测试通知', issuedAt: '2026-12-03T23:59:59Z' };
  value.signed.entries = [rule];
  assert.doesNotThrow(() => validateDocument(value));
  const duplicate = clone(value);
  duplicate.signed.entries.push(clone(rule));
  rejects(duplicate);
  const mixed = clone(value);
  mixed.signed.entries[0].selector.sha256 = digest('f');
  rejects(mixed);
  value.signed.entries[0].issuedAt = '2026-12-04T01:00:00Z';
  rejects(value);
});
test('分页区间不重叠，卡片严格有序且去重', () => {
  changed('catalog-directory', value => { value.pages.push({ firstId: 'paper.demo', lastId: 'paper.next', page: ref('b') }); });
  changed('catalog-directory', value => { value.pages[0].lastId = 'paper.aaa'; });
  changed('catalog-page', value => { value.items.push(clone(value.items[0])); });
  const value = fixture('catalog-page'), first = card();
  first.id = 'paper.aaa';
  value.items.unshift(first);
  assert.doesNotThrow(() => validateDocument(value));
});
test('详情按 SemVer 排序，撤架必须提供原因', () => {
  const value = fixture('catalog-detail'), base = value.versions[0];
  value.versions = [
    { ...clone(base), version: '10.0.0' },
    { ...clone(base), version: '2.0.0', state: 'yanked', reason: '测试撤架' },
    { ...clone(base), version: '1.0.0' },
    { ...clone(base), version: '1.0.0-rc.1' },
  ];
  assert.doesNotThrow(() => validateDocument(value));
  const reversed = clone(value);
  reversed.versions.reverse();
  rejects(reversed);
  delete value.versions[1].reason;
  rejects(value);
});
test('全撤架卡片不得保留可安装环境或稳定版', () => {
  const value = fixture('catalog-page');
  Object.assign(value.items[0], { listed: false, latestStable: null, environments: [] });
  assert.doesNotThrow(() => validateDocument(value));
  value.items[0].latestStable = '1.0.0';
  rejects(value);
  changed('catalog-index', value => { value.listedCount = 0; });
  changed('catalog-index', value => { value.featured[0].latestStable = '1.0.0-rc.1'; });
});
test('字节预算使用 UTF-8，不能按字符数量绕过', () => {
  const value = fixture('catalog-index');
  value.featured[0].summary = '字'.repeat(11000);
  assert.ok(JSON.stringify(value).length < 32768);
  rejects(value);
  changed('catalog-page', value => { value.items[0].summary = 'x'.repeat(131072); });
});
test('窗口消息不能夹带批准，失败状态必须有公开原因', () => {
  changed('install-request', value => { value.intent.approved = true; });
  changed('install-request', value => { value.intent.registry = 'untrusted'; });
  changed('install-challenge', value => { value.challenge = value.requestId; });
  changed('install-challenge', value => { value.requestId += '='; });
  changed('install-result', value => { value.status = 'failed'; });
  changed('install-result', value => { value.code = 'REVOKED'; });
  const value = fixture('install-result');
  value.status = 'failed';
  value.code = 'REVOKED';
  assert.doesNotThrow(() => validateDocument(value));
});
test('回执图拒绝缺边、环、孤立分量和重复坐标', () => {
  const value = chain(3);
  assert.doesNotThrow(() => validateDocument(value));
  for (const mutate of [
    v => { v.graph[0].dependencies = ['paper.absent']; },
    v => { v.graph.at(-1).dependencies = [v.packageId]; },
    v => { v.graph[0].dependencies = []; },
    v => { v.graph.push(clone(v.graph[0])); },
    v => { v.packageId = 'paper.absent'; },
  ]) {
    const changed = clone(value);
    mutate(changed);
    rejects(changed);
  }
});
test('共享依赖不误判为环，回执深度超限拒绝', () => {
  const value = chain(4);
  value.graph[0].dependencies = [value.graph[1].id, value.graph[2].id];
  value.graph[1].dependencies = [value.graph[3].id];
  value.graph[2].dependencies = [value.graph[3].id];
  assert.doesNotThrow(() => validateDocument(value));
  assert.doesNotThrow(() => validateDocument(chain(16)));
  rejects(chain(17));
});
test('直接对象的访问器、稀疏数组和未知原型仍须经过 JSON 护栏', () => {
  const value = fixture('install-intent');
  let invoked = false;
  Object.defineProperty(value, 'version', { enumerable: true, get() { invoked = true; return '1.0.0'; } });
  rejects(value);
  assert.equal(invoked, false);
  changed('manifest', value => { value.signed.tags = new Array(1); });
  rejects(Object.assign(Object.create({ inherited: true }), fixture('install-intent')));
  assert.doesNotThrow(() => validateDocument(Object.assign(Object.create(null), fixture('install-intent'))));
});
test('错误消息不回显来源凭据或未知字段内容', () => {
  const value = manifest(), marker = 'placeholder-do-not-echo';
  value.signed.source.url = 'https://user:' + marker + '@example.com/';
  assert.throws(() => validateDocument(value), error => error instanceof RegistryError && !error.message.includes(marker));
  const unknown = fixture('install-intent');
  unknown[marker] = true;
  assert.throws(() => validateDocument(unknown), error => error instanceof RegistryError && !error.message.includes(marker) && !String(error.path).includes(marker));
});
test('C-3/H-13：组合包限制子单元同命名空间，datapack 禁 invokes 而 plugin/isolated-codec 保留 invokes', () => {
  const pkg = manifest();
  pkg.signed.kind = 'bundle';
  const baseUnit = clone(pkg.signed.units[0]);
  pkg.signed.units = [
    { ...clone(baseUnit), dir: 'a', id: 'paper.unit-a' },
    { ...clone(baseUnit), dir: 'b', id: 'other.unit-b' },
  ];
  rejects(pkg, 'manifest');

  pkg.signed.units[1].id = 'paper.unit-b';
  assert.doesNotThrow(() => validateDocument(pkg, { kind: 'manifest' }));

  const dataWithInvokes = manifest();
  dataWithInvokes.signed.units[0].permissions.writes.invokes = ['platform:settings#read'];
  rejects(dataWithInvokes, 'manifest');
});

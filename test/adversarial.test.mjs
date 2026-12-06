import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { RegistryError } from "../src/protocol/errors.mjs";
import {
  parseStrictJSON, canonicalize, encodeBase64Url, decodeBase64Url,
} from "../src/protocol/json.mjs";
import {
  parseVersion, compareVersions, satisfiesRange, validateRange, isStableVersion,
} from "../src/protocol/semver.mjs";
import { validateDocument } from "../src/protocol/validate.mjs";
import { fixture, clone } from "./fixtures.mjs";

const encoder = new TextEncoder();
const rejected = (action, message) => assert.throws(action, (error) =>
  error instanceof RegistryError && typeof error.code === "string" && error.code.length > 0, message);
const validFixture = (kind) => {
  const value = fixture(kind);
  assert.doesNotThrow(() => validateDocument(value, { kind }), `合法的 ${kind} 基线须先通过`);
  return value;
};

describe("攻击：严格 JSON 的不同表示不能绕过同一约束", () => {
  it("拒绝转义后相同的对象键，包括嵌套和代理字符对", () => {
    for (const raw of [
      '{"a":1,"a":2}',
      '{"a":1,"\\u0061":2}',
      '{"x":{"name":1,"na\\u006de":2}}',
      '{"😀":1,"\\ud83d\\ude00":2}',
      '{"__proto__":1,"\\u005f_proto__":2}',
    ]) {
      rejected(() => parseStrictJSON(raw), raw);
      rejected(() => parseStrictJSON(encoder.encode(raw)), raw);
    }
  });

  it("允许不同对象使用同名键，不把键集合错误地提升到全局", () => {
    const result = parseStrictJSON('{"a":{"x":1},"b":{"x":2}}');
    assert.equal(result.a.x, 1);
    assert.equal(result.b.x, 2);
  });

  it("危险属性名只作为自有数据保存，不污染任何原型", () => {
    const value = parseStrictJSON(
      '{"__proto__":{"polluted":"yes"},"constructor":{"prototype":{"polluted":"also"}},"prototype":3}',
    );
    assert.equal(Object.getPrototypeOf(value), null);
    assert.equal(Object.hasOwn(value, "__proto__"), true);
    assert.equal(value.__proto__.polluted, "yes");
    assert.equal(value.constructor.prototype.polluted, "also");
    assert.equal(Object.getPrototypeOf(value.__proto__), null);
    assert.equal({}.polluted, undefined);
    assert.equal(Object.prototype.polluted, undefined);
    const again = parseStrictJSON(canonicalize(value), { canonical: true });
    assert.equal(Object.hasOwn(again, "__proto__"), true);
    assert.equal({}.polluted, undefined);
  });

  it("拒绝 BOM、尾随数据、注释、尾逗号和非 JSON 数字", () => {
    for (const raw of [
      "\ufeff{}", '{}\ufeff', "{} {}", '{"x":1,}', '{"x":NaN}', '{"x":Infinity}',
      '{"x":+1}', '{"x":01}', '{"x":.1}', '{"x":1.}', "/*正文*/{}", "[1,]",
    ]) rejected(() => parseStrictJSON(raw), raw);
    rejected(() => parseStrictJSON(new Uint8Array([0xef, 0xbb, 0xbf, 0x7b, 0x7d])));
  });

  it("对 UTF-8 非最短编码、代理编码、越界码点和截断采用致命错误", () => {
    for (const bytes of [
      [0x22, 0xc0, 0xaf, 0x22],
      [0x22, 0x80, 0x22],
      [0x22, 0xed, 0xa0, 0x80, 0x22],
      [0x22, 0xf4, 0x90, 0x80, 0x80, 0x22],
      [0x22, 0xe4, 0xb8],
    ]) rejected(() => parseStrictJSON(new Uint8Array(bytes)));
  });

  it("拒绝字符串与对象键中的孤立代理，接受完整非 BMP 字符", () => {
    for (const raw of [
      '"\\ud800"', '"\\udfff"', '"\\ud800x"', '{"\\ud800":1}',
      `"${String.fromCharCode(0xd800)}"`,
      `{"${String.fromCharCode(0xdfff)}":1}`,
    ]) rejected(() => parseStrictJSON(raw), raw);
    assert.equal(parseStrictJSON('"\\ud834\\udd1e"'), "𝄞");
    assert.equal(parseStrictJSON(encoder.encode('"𝄞"')), "𝄞");
  });

  it("拒绝不安全整数和溢出，不舍入成可接受的安全序号", () => {
    for (const raw of [
      "9007199254740992", "9007199254740993", "-9007199254740992",
      "9.007199254740992e15", "9007199254740992.0", "1e400",
    ]) rejected(() => parseStrictJSON(raw), raw);
    assert.equal(parseStrictJSON("9007199254740991"), Number.MAX_SAFE_INTEGER);
    assert.equal(parseStrictJSON("-9007199254740991"), Number.MIN_SAFE_INTEGER);
    assert.equal(parseStrictJSON("1.25"), 1.25);
  });


  it("拒绝共享可变字节视图，普通私有字节副本仍可解析", () => {
    const bytes = encoder.encode('{"safe":true}');
    const shared = new Uint8Array(new SharedArrayBuffer(bytes.byteLength));
    shared.set(bytes);
    assert.throws(() => parseStrictJSON(shared), (error) =>
      error instanceof RegistryError && error.code === "INVALID_INPUT");
    assert.equal(parseStrictJSON(new Uint8Array(shared)).safe, true);
  });

  it("字节预算计算 UTF-8 长度而非 JavaScript 字符串长度", () => {
    rejected(() => parseStrictJSON('"é"', { maxBytes: 3 }));
    assert.equal(parseStrictJSON('"é"', { maxBytes: 4 }), "é");
    rejected(() => parseStrictJSON(encoder.encode('"é"'), { maxBytes: 3 }));
  });

  it("深度预算和节点预算在进入超限值时停止", () => {
    rejected(() => parseStrictJSON("[".repeat(65) + "0" + "]".repeat(65)));
    assert.doesNotThrow(() => parseStrictJSON("[".repeat(4) + "0" + "]".repeat(4), { maxDepth: 4 }));
    rejected(() => parseStrictJSON("[[[[0]]]]", { maxDepth: 3 }));
    rejected(() => parseStrictJSON('{"a":[1,2,3,4]}', { maxNodes: 3 }));
    assert.doesNotThrow(() => parseStrictJSON("[1]", { maxNodes: 10 }));
  });


  it("攻击者不能放宽硬预算或传无效限制", () => {
    for (const options of [
      { maxBytes: Infinity }, { maxBytes: 0 }, { maxDepth: -1 },
      { maxNodes: NaN }, { maxBytes: 8 * 1024 * 1024 + 1 }, { maxDepth: 65 },
    ]) rejected(() => parseStrictJSON("{}", options));
  });

  it("规范模式拒绝签名字节以外的等义空白、转义与数字表示", () => {
    for (const raw of [
      ' {"a":1}', '{"a":1}\n', '{"a":1.0}', '{"a":1e0}', '{"a":-0}',
      '{"b":1,"a":2}', '{"\\u0061":1}', '{"a":"\\u00e9"}',
    ]) rejected(() => parseStrictJSON(raw, { canonical: true }), raw);
    assert.doesNotThrow(() => parseStrictJSON('{"a":1,"b":"é"}', { canonical: true }));
  });
});

describe("攻击：规范序列化与编码不执行对象行为", () => {
  it("JCS 按 UTF-16 码元排序，递归排序对象并保留数组顺序", () => {
    const object = { "\ue000": 6, "😀": 5, "€": 4, "é": 3, a: 2, "\r": 1 };
    assert.deepEqual(Object.keys(JSON.parse(canonicalize(object))), ["\r", "a", "é", "€", "😀", "\ue000"]);
    assert.equal(canonicalize({ z: [{ b: 2, a: 1 }, 3], a: -0 }), '{"a":0,"z":[{"a":1,"b":2},3]}');
  });

  it("不调用对象或数组访问器，也不调用 toJSON", () => {
    let invoked = 0;
    const object = Object.defineProperty({}, "a", { enumerable: true, get() { invoked += 1; return 1; } });
    rejected(() => canonicalize(object));
    const array = [];
    Object.defineProperty(array, "0", { enumerable: true, get() { invoked += 1; return 1; } });
    rejected(() => canonicalize(array));
    rejected(() => canonicalize({ toJSON() { invoked += 1; return {}; } }));
    assert.equal(invoked, 0);
  });

  it("拒绝循环、稀疏数组、宿主对象和非 JSON 值", () => {
    const cyclicObject = {};
    cyclicObject.self = cyclicObject;
    const cyclicArray = [];
    cyclicArray.push(cyclicArray);
    for (const value of [
      cyclicObject, cyclicArray, Array(2), new Date(0), new Map(), new Set(),
      { value: undefined }, { value: () => 1 }, { value: Symbol("x") },
      { value: 1n }, { value: Infinity }, { value: Number.MAX_SAFE_INTEGER + 1 },
      { value: String.fromCharCode(0xd800) },
    ]) rejected(() => canonicalize(value));
    const symbolKey = { [Symbol("hidden")]: "value" };
    rejected(() => canonicalize(symbolKey));
  });

  it("重用同一普通对象不是循环，且规范化不修改原对象", () => {
    const shared = Object.freeze({ z: 1, a: 2 });
    const value = Object.freeze({ right: shared, left: shared });
    assert.equal(canonicalize(value), '{"left":{"a":2,"z":1},"right":{"a":2,"z":1}}');
    assert.deepEqual(Object.keys(shared), ["z", "a"]);
  });

  it("Base64url 验证编码唯一性，拒绝填充、非法字符与未清零尾位", () => {
    const cases = [[[], ""], [[0], "AA"], [[102], "Zg"], [[102, 111], "Zm8"], [[251, 255], "-_8"]];
    for (const [bytes, encoded] of cases) {
      assert.equal(encodeBase64Url(new Uint8Array(bytes)), encoded);
      assert.deepEqual([...decodeBase64Url(encoded)], bytes);
    }
    for (const raw of ["Zg=", "Zg==", "Zg\n", "Zg ", "Zg+", "Zg/", "A", "_", "é", "AA\0", "AB", "Zh", "Zm9"]) {
      rejected(() => decodeBase64Url(raw), raw);
    }
  });
});

describe("攻击：SemVer 的字符串数值比较与严格区间", () => {
  it("大整数主版本与数字预发行标识不会发生浮点合并", () => {
    const ordered = [
      "9007199254740992.0.0", "9007199254740993.0.0", "10000000000000000.0.0",
      "1" + "0".repeat(100) + ".0.0",
    ];
    for (let i = 1; i < ordered.length; i += 1) {
      assert.equal(Math.sign(compareVersions(ordered[i - 1], ordered[i])), -1);
      assert.equal(Math.sign(compareVersions(ordered[i], ordered[i - 1])), 1);
    }
    assert.equal(Math.sign(compareVersions("1.0.0-9007199254740992", "1.0.0-9007199254740993")), -1);
  });

  it("遵循数字标识、文本标识、标识长度及正式版优先级", () => {
    const ordered = [
      "1.0.0-alpha", "1.0.0-alpha.1", "1.0.0-alpha.beta", "1.0.0-beta",
      "1.0.0-beta.2", "1.0.0-beta.11", "1.0.0-rc.1", "1.0.0",
    ];
    for (let i = 1; i < ordered.length; i += 1) {
      assert.equal(Math.sign(compareVersions(ordered[i - 1], ordered[i])), -1);
    }
    assert.equal(Math.sign(compareVersions("1.0.0-9", "1.0.0-a")), -1);
    assert.equal(compareVersions("1.0.0", "1.0.0"), 0);
    assert.equal(isStableVersion("1.0.0"), true);
    assert.equal(isStableVersion("1.0.0-rc.1"), false);
  });

  it("拒绝伪 SemVer、前导零、空标识和超长输入", () => {
    for (const value of [
      "01.0.0", "1.00.0", "1.0.00", "1.0", "v1.0.0", "1.0.0-01",
      "1.0.0-", "1.0.0-a..b", "1.0.0+a", "1.0.0\n", " 1.0.0",
      "1.0.0-中文", "1" + "0".repeat(252) + ".0.0",
    ]) rejected(() => parseVersion(value), value);
    assert.doesNotThrow(() => parseVersion("1.0.0-01a"));
  });

  it("范围包含下界、排除上界，预发行版仍按数值次序判断", () => {
    const range = ">=1.0.0 <2.0.0";
    assert.equal(satisfiesRange("1.0.0", range), true);
    assert.equal(satisfiesRange("1.5.0-rc.1", range), true);
    assert.equal(satisfiesRange("1.0.0-rc.1", range), false);
    assert.equal(satisfiesRange("2.0.0", range), false);
    assert.equal(satisfiesRange("2.0.0-alpha", range), true);
    assert.equal(satisfiesRange("1.0.0", "1.0.0"), true);
    assert.equal(satisfiesRange("1.0.1", "1.0.0"), false);
    assert.equal(satisfiesRange("9007199254740993.0.0", ">=9007199254740992.0.0 <9007199254740994.0.0"), true);
    for (const bad of ["*", "^1.0.0", "~1.0.0", ">=1.0.0 <=2.0.0", ">=1.0.0  <2.0.0",
      ">=1.0.0\t<2.0.0", ">=2.0.0 <1.0.0", ">=1.0.0 <1.0.0", "1.0.0 || 2.0.0"]) {
      rejected(() => validateRange(bad), bad);
    }
  });
});

describe("攻击：已签结构必须拒绝危险字段与自相矛盾的身份", () => {
  it("明确要求发行清单时，单签提案不得降级通过", () => {
    const proposal = validFixture("proposal");
    rejected(() => validateDocument(proposal, { kind: "manifest" }));
  });

  it("原型类字段在协议对象中是未知字段，不得被放入可信对象", () => {
    const original = validFixture("proposal");
    for (const field of ["__proto__", "constructor", "prototype"]) {
      const value = clone(original);
      Object.defineProperty(value.signed, field, { value: { polluted: true }, enumerable: true });
      rejected(() => validateDocument(value, { kind: "proposal" }), field);
    }
    assert.equal({}.polluted, undefined);
  });

  it("来源地址拒绝命令、非 HTTPS、凭据、控制字符和直接私网地址", () => {
    const original = validFixture("proposal");
    for (const address of [
      "javascript:alert(1)", "data:text/javascript,export default 1", "file:///etc/passwd",
      "git+ssh://git@example.org/repo", "//example.org/a.zip", "http://example.org/a.zip",
      "https://user:password@example.org/a.zip", "https://localhost/a.zip",
      "https://127.0.0.1/a.zip", "https://2130706433/a.zip", "https://0x7f000001/a.zip",
      "https://[::1]/a.zip", "https://[::ffff:127.0.0.1]/a.zip",
      "https://10.0.0.1/a.zip", "https://169.254.169.254/latest/meta-data/",
      "https://example.org/a.zip\n;echo unsafe",
    ]) {
      const value = clone(original);
      value.signed.source = {
        mode: "prebuilt", repository: "https://example.org/repository", commit: "a".repeat(40), url: address,
      };
      rejected(() => validateDocument(value, { kind: "proposal" }), address);
    }
  });

  it("提单外部来源不能取代已签来源，构建模式不能混入下载 URL", () => {
    const value = validFixture("submission");
    value.source = { mode: "prebuilt", repository: "https://example.org/another", commit: "b".repeat(40), url: "https://example.org/a.zip" };
    rejected(() => validateDocument(value, { kind: "submission" }));
    const proposal = validFixture("proposal");
    proposal.signed.source = {
      mode: "build", repository: "https://example.org/repository", commit: "a".repeat(40),
      recipeId: "fixed-build", lockfileSha256: "sha256:" + "a".repeat(64), url: "https://example.org/a.zip",
    };
    rejected(() => validateDocument(proposal, { kind: "proposal" }));
  });

  it("Root 拒绝跨角色复用、错误算法、重复公钥和阈值夸大", () => {
    const original = validFixture("root");
    const mutations = [
      (x) => { x.signed.roles.catalog.keyIds = [...x.signed.roles.release.keyIds]; },
      (x) => { x.signed.roles.root.keyIds = [...x.signed.roles.release.keyIds]; x.signed.roles.root.threshold = 1; },
      (x) => { x.signed.keys.push(clone(x.signed.keys[0])); },
      (x) => { x.signed.roles.root.keyIds.push(x.signed.roles.root.keyIds[0]); },
      (x) => { x.signed.roles.root.threshold = x.signed.roles.root.keyIds.length + 1; },
      (x) => { x.signed.roles.catalog.threshold = 2; },
      (x) => { x.signed.roles.release.keyIds = ["sha256:" + "f".repeat(64)]; },
    ];
    for (const mutate of mutations) {
      const value = clone(original);
      mutate(value);
      rejected(() => validateDocument(value, { kind: "root" }));
    }
  });

  it("数据类型与执行类型矛盾、伪装成隔离 codec 的 Mod 都须拒绝", () => {
    const original = validFixture("proposal");
    for (const [kind, execution] of [
      ["mod", "isolated-codec"], ["datapack", "trusted-realm"], ["resourcepack", "isolated-codec"],
    ]) {
      const value = clone(original);
      value.signed.kind = kind;
      Object.assign(value.signed.units[0], { kind, execution, entry: "code/index.js" });
      rejected(() => validateDocument(value, { kind: "proposal" }), `${kind}/${execution}`);
    }
  });



  it("四档声明与实际写边分类一致，invokes 不被误当成 Mod 写边", () => {
    const data = validFixture("proposal");
    for (const mutate of [
      (x) => { x.signed.units[0].permissions.caps = [{ name: "caps:fs-read", optional: true }]; },
      (x) => { x.signed.units[0].permissions.registers = [{ slot: "stage:renderer@1", name: "extra" }]; },
      (x) => { x.signed.units[0].permissions.writes.hooks = [{ slot: "sample:resolve", phase: "before" }]; },
      (x) => { x.signed.units[0].permissions.writes.intercepts = ["sample:service"]; },
      (x) => { x.signed.units[0].permissions.writes.isolateProvides = ["sample:service"]; },
    ]) {
      const value = clone(data);
      mutate(value);
      rejected(() => validateDocument(value, { kind: "proposal" }));
    }
    const code = clone(data);
    code.signed.kind = "plugin";
    const unit = code.signed.units[0];
    delete unit.ir;
    Object.assign(unit, { kind: "plugin", execution: "trusted-realm", entry: "code/index.js" });
    unit.permissions.persistence = "none";
    unit.permissions.writes.invokes = ["platform:settings#read"];
    assert.doesNotThrow(() => validateDocument(code, { kind: "proposal" }));
    unit.permissions.writes.hooks = [{ slot: "sample:resolve", phase: "before" }];
    rejected(() => validateDocument(code, { kind: "proposal" }));
    code.signed.kind = "mod";
    unit.kind = "mod";
    assert.doesNotThrow(() => validateDocument(code, { kind: "proposal" }));
    unit.permissions.writes.hooks = [];
    rejected(() => validateDocument(code, { kind: "proposal" }));
  });

  it("合法 codec 保留 invokes 声明，混合写边和普通登记位被拒绝", () => {
    const original = validFixture("proposal");
    original.signed.kind = "plugin";
    const unit = original.signed.units[0];
    delete unit.ir;
    Object.assign(unit, { kind: "plugin", execution: "isolated-codec", entry: "code/index.js" });
    unit.permissions.persistence = "none";
    unit.permissions.registers = [{ slot: "translate:codec@1", name: "test-codec", formats: ["test"] }];
    unit.permissions.writes.invokes = ["platform:settings#read"];
    assert.doesNotThrow(() => validateDocument(original, { kind: "proposal" }), "合法 invokes 不能仅因非空被误禁");
    for (const mutate of [
      (x) => { x.signed.units[0].permissions.registers.push({ slot: "stage:renderer@1", name: "extra" }); },
      (x) => { x.signed.units[0].permissions.registers[0].formats = []; },
      (x) => { x.signed.units[0].permissions.registers[0].formats = ["test", "test"]; },
      (x) => { x.signed.units[0].permissions.writes.hooks = [{ slot: "sample:resolve", phase: "before" }]; },
      (x) => { x.signed.units[0].permissions.writes.intercepts = ["sample:service"]; },
      (x) => { x.signed.units[0].permissions.writes.isolateProvides = ["sample:service"]; },
      (x) => { x.signed.units[0].entry = "code/../entry.js"; },
      (x) => { x.signed.units[0].execution = "trusted-realm"; },
    ]) {
      const value = clone(original);
      mutate(value);
      rejected(() => validateDocument(value, { kind: "proposal" }));
    }
  });

  it("日期规范拒绝无效日历、闰秒和时区替换，不靠 Date 自动归一化", () => {
    const original = validFixture("catalog-head");
    for (const timestamp of ["2026-02-29T00:00:00Z", "2026-13-01T00:00:00Z",
      "2026-12-04T24:00:00Z", "2026-12-04T00:00:60Z", "2026-12-04T00:00:00+00:00",
      "2026-12-04T00:00:00.000Z"]) {
      const value = clone(original);
      value.signed.issuedAt = timestamp;
      rejected(() => validateDocument(value, { kind: "catalog-head" }), timestamp);
    }
  });


  it("组合包目录祖先不能被排序中间项遮挡", () => {
    const value = validFixture("proposal");
    value.signed.kind = "bundle";
    const base = value.signed.units[0];
    value.signed.units = ["units/a", "units/a-b", "units/a/b"].map((dir, index) => ({
      ...clone(base), id: "paper.item-" + index, dir,
      archiveHash: "sha256:" + String(index + 1).repeat(64),
    }));
    rejected(() => validateDocument(value, { kind: "proposal" }));
    value.signed.units[2].dir = "units/c";
    assert.doesNotThrow(() => validateDocument(value, { kind: "proposal" }), "相邻但无包含关系的目录必须保留");
  });

  it("单包的版本、ID 和摘要路径不能和内部或自身引用矛盾", () => {
    const original = validFixture("proposal");
    for (const mutate of [
      (x) => { x.signed.units[0].id = "another.unit"; },
      (x) => { x.signed.units[0].version = "9.9.9"; },
      (x) => { x.signed.artifact.url = "/v1/blobs/sha256/" + "f".repeat(64) + ".zip"; },
      (x) => { x.signed.artifact.url += "?redirect=https://example.org"; },
      (x) => { x.signed.units[0].dir = "../outside"; },
    ]) {
      const value = clone(original);
      mutate(value);
      rejected(() => validateDocument(value, { kind: "proposal" }));
    }
  });
});

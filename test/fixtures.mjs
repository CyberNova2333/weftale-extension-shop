/** 仅供结构测试的原创夹具；公钥/签名字节为固定占位，不能用来证明密码学验证成功。 */
import { createHash } from "node:crypto";

export const clone = (value) => structuredClone(value);
export const digest = (hex = "a") => `sha256:${hex.repeat(64)}`;
export const ref = (hex = "a", bytes = 128) => ({ sha256: digest(hex), bytes });
const header = (type) => ({ schema: 1, registry: "weftale.official", type });
const publicSizes = { "ml-dsa-65": 1952, "slh-dsa-sha2-192s": 48 };
const roleSeeds = { publisher: 1, release: 2, catalog: 3, revocation: 4, root: 11 };

export function key(alg = "ml-dsa-65", seed = 1) {
  const bytes = Buffer.alloc(publicSizes[alg], seed);
  return {
    keyId: `sha256:${createHash("sha256").update(bytes).digest("hex")}`,
    alg,
    publicKey: bytes.toString("base64url"),
  };
}

export function signature(role, keyId) {
  const alg = role === "root" ? "slh-dsa-sha2-192s" : "ml-dsa-65";
  return {
    role, keyId: keyId ?? key(alg, roleSeeds[role]).keyId, alg,
    value: Buffer.alloc(role === "root" ? 16224 : 3309, 83).toString("base64url"),
  };
}

export function permissions() {
  return {
    caps: [], registers: [],
    writes: { hooks: [], intercepts: [], isolateProvides: [], invokes: [] },
    flagNamespaces: [], persistence: null,
  };
}

export function manifest() {
  return {
    signed: {
      ...header("manifest"), id: "paper.demo", version: "1.0.0", kind: "resourcepack",
      name: "测试资源包", summary: "原创最小测试数据", category: "theme", tags: ["sample"],
      license: "MIT", publisher: { name: "测试作者", key: key() },
      hostRange: ">=1.0.0 <2.0.0", environments: ["browser", "desktop"],
      units: [{
        dir: ".", id: "paper.demo", version: "1.0.0", kind: "resourcepack",
        targets: [], archiveHash: digest("8"), permissions: permissions(),
        execution: "data", ir: "1",
      }],
      dependencies: [],
      artifact: { ...ref("9"), url: `/v1/blobs/sha256/${"9".repeat(64)}.zip`, mediaType: "application/zip" },
      source: { mode: "prebuilt", repository: "https://example.com/source.git", commit: "a".repeat(40), url: "https://example.com/package.zip" },
    },
    signatures: [signature("publisher"), signature("release")],
  };
}

export function proposal() {
  const value = manifest();
  value.signatures = [value.signatures[0]];
  return value;
}

export function submission() {
  return { action: "publish", proposal: proposal() };
}

export function root() {
  const roots = [11, 12, 13].map((seed) => key("slh-dsa-sha2-192s", seed));
  const daily = [2, 3, 4].map((seed) => key("ml-dsa-65", seed));
  return {
    signed: {
      ...header("root"), version: 1, issuedAt: "2026-12-04T00:00:00Z", expiresAt: "2027-12-04T00:00:00Z",
      keys: [...roots, ...daily],
      roles: {
        root: { threshold: 2, keyIds: roots.map((item) => item.keyId) },
        release: { threshold: 1, keyIds: [daily[0].keyId] },
        catalog: { threshold: 1, keyIds: [daily[1].keyId] },
        revocation: { threshold: 1, keyIds: [daily[2].keyId] },
      },
      retiredReleaseKeys: [], minCatalogSequence: 0, minRevocationSequence: 0,
    },
    signatures: [signature("root", roots[0].keyId), signature("root", roots[1].keyId)],
  };
}

export function card() {
  return {
    id: "paper.demo", name: "测试资源包", summary: "原创最小测试数据",
    kind: "resourcepack", category: "theme", tags: ["sample"],
    environments: ["browser", "desktop"], latestStable: "1.0.0", listed: true, detail: ref("1"),
  };
}

export function fixture(kind) {
  switch (kind) {
    case "manifest": return manifest();
    case "proposal": return proposal();
    case "submission": return submission();
    case "root": return root();
    case "catalog-head": return {
      signed: { ...header(kind), sequence: 1, rootVersion: 1, issuedAt: "2026-12-04T00:00:00Z", expiresAt: "2026-12-05T00:00:00Z", minRevocationSequence: 0, index: ref("2") },
      signatures: [signature("catalog")],
    };
    case "revocation-list": return {
      signed: { ...header(kind), sequence: 1, rootVersion: 1, issuedAt: "2026-12-04T00:00:00Z", expiresAt: "2026-12-04T06:00:00Z", entries: [] },
      signatures: [signature("revocation")],
    };
    case "catalog-index": return { ...header(kind), listedCount: 1, featured: [card()], directory: ref("3") };
    case "catalog-directory": return { ...header(kind), pages: [{ firstId: "paper.demo", lastId: "paper.demo", page: ref("4") }] };
    case "catalog-page": return { ...header(kind), items: [card()] };
    case "catalog-detail": return { ...header(kind), id: "paper.demo", versions: [{ state: "listed", version: "1.0.0", environments: ["browser"], hostRange: ">=1.0.0 <2.0.0", manifest: ref("5") }] };
    case "retired-approvals": return { ...header(kind), keyId: key().keyId, manifestDigests: [digest("a")] };
    case "version-binding": return { ...header(kind), id: "paper.demo", version: "1.0.0", proposalSha256: digest("a"), manifest: ref("5"), mergeCommit: "a".repeat(40) };
    case "unit-binding": return { ...header(kind), id: "paper.demo", version: "1.0.0", archiveHash: digest("8"), publisherKeyId: key().keyId };
    case "install-intent": return { ...header(kind), id: "paper.demo", version: "1.0.0" };
    case "install-challenge": return { ...header(kind), requestId: Buffer.alloc(16, 42).toString("base64url"), challenge: Buffer.alloc(16, 43).toString("base64url") };
    case "install-request": return { ...header(kind), requestId: Buffer.alloc(16, 42).toString("base64url"), challenge: Buffer.alloc(16, 43).toString("base64url"), intent: fixture("install-intent") };
    case "install-result": return { ...header(kind), requestId: Buffer.alloc(16, 42).toString("base64url"), status: "installed" };
    case "install-receipt": return {
      registry: "weftale.official", packageId: "paper.demo", generation: 1, environment: "browser",
      graph: [{ id: "paper.demo", version: "1.0.0", manifest: ref("5"), zipSha256: digest("9"), dependencies: [] }],
      grantedPermissionsSha256: digest("c"), rootVersion: 1, catalogSequence: 1, revocationSequence: 1,
    };
    default: throw new Error("未知测试夹具");
  }
}

<p align="center">
  <img src="site/public/favicon.svg" alt="Weftale Extension Shop" width="76" height="76" />
</p>

<h1 align="center">Weftale Extension Shop (<code>weftale-extension-shop</code>)</h1>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-AGPL--3.0--only-blue.svg" alt="License: AGPL-3.0-only" /></a>
  <a href="https://shop.weftale.cbnv.me/"><img src="https://img.shields.io/badge/Shop-shop.weftale.cbnv.me-0969da.svg" alt="Shop" /></a>
  <a href="https://github.com/CyberNova2333/weftale-extension-shop/actions/workflows/release-pages.yml"><img src="https://github.com/CyberNova2333/weftale-extension-shop/actions/workflows/release-pages.yml/badge.svg" alt="Deploy Pages" /></a>
  <a href="package.json"><img src="https://img.shields.io/badge/Node-%3E%3D26.14.0-339933.svg" alt="Node &gt;= 26.14.0" /></a>
</p>

<p align="center">
  <a href="README.md">简体中文</a> | <strong>English</strong>
</p>

<p align="center">
  <a href="https://shop.weftale.cbnv.me/">Live Extension Shop</a> · <a href="#core-capabilities--trust-flow">Capabilities</a> · <a href="#quick-start">Quick Start</a> · <a href="#pre-adoption-faq">FAQ</a> · <a href="#reading-paths">Reading Paths</a> · <a href="#license--licensing-boundaries">License</a>
</p>

Official extension registry protocol, pure installer core, CI release pipeline, and bilingual static storefront for [Weftale](https://github.com/CyberNova2333/weftale). The registry combines **GitHub Pages (`https://shop.weftale.cbnv.me/`, Astro 7 zh-CN/en static storefront + `/v1/` signed static metadata JSON)** with **per-extension GitHub Releases (`ext-<id>-release/<sha256hex>.zip`)**, immutable monthly state ledgers (`ledger-YYYY-MM`), the unified [`weftale-shop`](src/cli/weftale-shop.mjs) CLI, and zero-dependency post-quantum verification and installation primitives.

The protocol and state core, pure installer primitives, offline `Root v1` trust anchor ([`trust/roots/1.json`](trust/roots/1.json)), GitHub Actions signing pipelines, and live `https://shop.weftale.cbnv.me/` deployment are operational (`167` passing Node tests, verified across Chromium/Edge, Firefox 161, and Linux WebKitGTK). Host-side managed installation and activation execute in [Weftale](https://github.com/CyberNova2333/weftale)'s isolated trust origin (`https://trust.weftale.cbnv.me`) and Tauri 2 native host per [`docs/p3-host-integration-spec.md`](docs/p3-host-integration-spec.md).

## Core Capabilities & Trust Flow

- **Strict JSON / JCS & 18 Schema-Validated Objects**: Zero-dependency strict UTF-8 JSON parser (rejecting duplicate keys, lone surrogates, non-canonical whitespace, and prototype keys), RFC 8785 JCS canonicalization, build-free exact SemVer and half-open range matching, and schema/semantic validation across all 18 public registry objects ([`src/protocol/`](src/protocol/index.mjs)).
- **Post-Quantum Dual Signatures & Anti-Rollback Watermarks**: Supports role-separated `ML-DSA-65` developer/release/catalog/revocation signatures alongside 2-of-3 offline `SLH-DSA-SHA2-192s` roots (including continuous and recovery root rotation), enforcing expiration bounds, monotonic sequences, append-only revocation lists, and defensive pre-`await` byte copying.
- **Four-Origin Serverless CI Control Plane**: [GitHub Actions](.github/workflows/release-pages.yml) separates unprivileged PR checks ([`pr-check.yml`](.github/workflows/pr-check.yml)) from three isolated Protected Environments (`release-signing`, `revocation-signing`, `catalog-signing`), backed by an append-only catalog preservation gate and per-extension `ext-<id>-release` ZIP archives.
- **Zero-Dependency Installer Core (`@weftale-shop/installer`)**: Exports strict `#InstallIntent` and `weftale://install` (including Chromium `< 130` URL form) parsing, single-use 128-bit `postMessage` challenge mediation, DAG closure resolution (`<=16` depth / `<=128` packs), canonical permission diffing, lock-guarded activation with reverse rollback, and runtime revocation sweeps ([`src/installer/`](src/installer/index.mjs)).
- **Strict-CSP Bilingual Static Storefront (`site/`)**: Isolated **Astro 7.4.14** (`output: 'static'`) storefront with zero inline scripts/styles, unified animated day/night scene toggle, symmetric `zh`/`en` routing, live browser-side `ML-DSA-65` verification, same-origin module Web Worker search, and local offline ZIP/proposal inspection tools.

## Capabilities & Explicit Non-Goals

| Area | What Is Implemented | Explicit Non-Goals & Hard Bounds |
| :--- | :--- | :--- |
| Protocol, State & Installer Core | Strict JSON/JCS, 18 object validators, PQ verification, IndexedDB CAS controller (`adv-registry-v1`), and pure P3 closure/permission/activation primitives with **zero third-party runtime dependencies** | **Never** trusts self-signed roots or silent fallbacks; invokes an explicit trusted fallback only on `NotSupportedError` (including WebKit `'raw-public'` probe); primitives never replace live host consent UI |
| Static Hosting & Release Control Plane | `shop.weftale.cbnv.me/v1/` serves `/v1/head.json`, `revocations.json`, `roots/`, `objects/sha256/`, and Astro UI; extension ZIPs publish to per-ID `ext-<id>-release`, refreshed every 3 hours by [`renew-metadata.yml`](.github/workflows/renew-metadata.yml) | GitHub Pages never hosts extension binary ZIPs; `SLH-DSA` root private keys stay strictly offline (never uploaded to CI); historical `submissions/` files cannot be edited or deleted in PRs |
| Storefront & Browser Verification | Modern Chromium/Edge builds with native `ML-DSA-65` WebCrypto verify live catalog state and unlock install handoff triggers; no-JS detail pages still render full permissions, source URLs, commits, and fingerprints | Storefront pages **hold zero host keys or install authority**; browsers without native `ML-DSA-65` (e.g., Firefox 161 / WebKit without host fallback) honestly report `CRYPTO_UNAVAILABLE` and **lock one-click install actions** |
| Extension Ownership & License Isolation | Each extension retains its author-declared license (`MIT`, `AGPL-3.0-only`, `CC-BY-4.0`, etc.) in both its signed manifest and its dedicated `ext-<id>-release` | **Does NOT apply repo-wide AGPLv3 relicensing to external extension Releases**; live listed extensions depend on merged `submissions/` PRs (local preview uses synthetic data via `pnpm --dir site build:demo`) |

```mermaid
flowchart LR
  Submit["Author Submission (submissions/)"] --> PR["pr-check.yml Unprivileged Gate"]
  PR --> Stage["Protected Environments Role Signing"]
  Stage --> Rel["ext-&lt;id&gt;-release + ledger-YYYY-MM"]
  Stage --> Pages["GitHub Pages (shop.weftale.cbnv.me/v1/ + Astro UI)"]
  Pages --> Shop["Storefront Browse & Live Client ML-DSA-65 Verify"]
  Shop -->|"Read-only InstallIntent / challenge"| Host["Weftale Trust Origin (trust.weftale.cbnv.me / Tauri 2)"]
  Rel -->|"Download & Verify &lt;sha256hex&gt;.zip SHA-256"| Host
```

## Quick Start

### For Extension Publishers: Zero-Clone Standalone CLI (Recommended)

Extension authors do not need to clone the repository or download historical submission trees. Download the standalone single-file [`weftale-shop.mjs`](https://shop.weftale.cbnv.me/cli/weftale-shop.mjs) CLI (requires **Node.js `>=26.14.0`**):

```sh
curl -fsSLO https://shop.weftale.cbnv.me/cli/weftale-shop.mjs
curl -fsSLO https://shop.weftale.cbnv.me/cli/weftale-shop.mjs.sha256
sha256sum -c weftale-shop.mjs.sha256

# Inspect archive, sign canonical proposal, and open a single-file PR via GitHub API
node ./weftale-shop.mjs inspect-zip ./my-pack.zip --environments browser,desktop
node ./weftale-shop.mjs propose ./my-pack.zip --key ~/keys/pub.pem ... --out ./proposal.json
node ./weftale-shop.mjs submit ./proposal.json
```

Alternatively, drop your `proposal.json` into [Publish & Offline Validator](https://shop.weftale.cbnv.me/en/publish/) to verify locally, copy canonical JCS JSON, and jump directly to GitHub Web New File.

### For Maintainers & Contributors: Full Development & Sparse Shallow Clone

The core protocol, installer, CLI, and unit tests run on **Node.js `>=26.14.0`** with zero third-party npm dependencies. The static storefront package lives in [`site/package.json`](site/package.json) and uses **pnpm `12.x`** with **Astro `7.4.14`**. To clone repo code while skipping historical extension submissions, use a sparse partial clone:

```sh
git clone --filter=blob:none --depth=1 --sparse https://github.com/CyberNova2333/weftale-extension-shop.git
cd weftale-extension-shop
git sparse-checkout set --no-cone '/*' '!/submissions/**' '!/policy/owners/**'

# 1. Run full core & pipeline unit tests and crypto self-test
npm test
npm run shop -- verify --self-test

# 2. Build and preview the bilingual storefront locally (also outputs dist/cli/weftale-shop.mjs)
pnpm --dir site install --frozen-lockfile --ignore-scripts
pnpm --dir site build:demo
pnpm --dir site preview --host 127.0.0.1 --port 4321
```

Common verification, build, and submission commands:

| Scenario / Target | Command | Notes & References |
| :--- | :--- | :--- |
| CLI inspection, signing & zero-clone PRs | `npm run shop -- --help` / `npm run build:cli` | Supports `keygen`, `inspect-zip`, `propose`, `yank`, `submit`, `verify`, and single-file bundling; see [`src/cli/weftale-shop.mjs`](src/cli/weftale-shop.mjs) |
| Strict TypeScript contract check | `tsc --ignoreConfig --strict --noEmit --target es2022 --lib es2023,dom --module nodenext --moduleResolution nodenext spec/contract-cases.ts spec/api-cases.mts spec/installer-cases.mts` | Checks positive and negative type contracts across protocol, state, and installer APIs |
| Cross-engine browser verification | `node scripts/run-site-browser-verify.mjs` / `run-site-firefox-verify.mjs` / `run-site-webkit-verify.mjs` | Covers Chromium/Edge, Firefox WebDriver BiDi, and WebKitWebDriver; see [`docs/phase3-shop-readiness-report.md`](docs/phase3-shop-readiness-report.md) |
| End-to-end offline release dry run | `node scripts/run-release-dry-run.mjs` | Simulates `keygen` -> `root init` -> `propose` -> release -> `fast-revoke` in an isolated temp workspace |
| Package starter pack & submit PR | `node examples/starter-datapack/build-sample-zip.mjs` | Original minimal datapack generator and PR walkthrough in [`examples/starter-datapack/README.md`](examples/starter-datapack/README.md) |

Minimal browser ESM verification snippet ([`src/protocol/index.mjs`](src/protocol/index.mjs)):

```js
import { parseStrictJSON, validateDocument, verifyManifest } from './src/protocol/index.mjs';

const intent = validateDocument(
  parseStrictJSON(bytes, { canonical: true }),
  { kind: 'install-intent' },
);

// trustedRoot must come from host-established root anchor state
const candidate = await verifyManifest(manifestBytes, { trustedRoot, now: Date.now() });
```

`validateDocument` only validates structure, and `verifyManifest` returns a deeply frozen candidate snapshot; complete installation safety requires checking the signed catalog head, revocation list, exact artifact `SHA-256`, `InstallClosure`, and user consent in an isolated trust origin.

## Pre-Adoption FAQ

### Why host the shop on GitHub Pages + per-extension Releases instead of a custom backend?

GitHub Pages serves only the Astro static storefront and small content-addressed `/v1/` JSON documents, avoiding the 1 GiB Pages site budget while storing arbitrarily large extension archives and immutable history in `ext-<id>-release/<sha256hex>.zip` with full GitHub Actions auditability.

### Can the storefront install extensions directly, and what happens if Firefox or WebKit lacks native `ML-DSA-65`?

No. `https://shop.weftale.cbnv.me` is an unprivileged discovery origin that only hands read-only `InstallIntent` payloads to `https://trust.weftale.cbnv.me` or `weftale://install`. If the browser's WebCrypto implementation lacks `ML-DSA-65`, verification honestly reports `CRYPTO_UNAVAILABLE` and disables one-click install buttons rather than downgrading silently; explicit `verifyFallback` injection belongs inside [Weftale](https://github.com/CyberNova2333/weftale)'s trust origin.

### Why does the root package have zero runtime dependencies while `site/` uses `Astro`?

`src/protocol/`, `src/state/`, `src/storage/`, `src/installer/`, and `src/cli/` are shared across Node CLI tools, browser verification, and host integration, so keeping zero third-party runtime dependencies minimizes supply-chain risk. [`site/`](site/package.json) isolates `Astro` strictly as a static build-time generator.

### Does publishing an extension through this shop relicense that extension under AGPLv3?

No. Pure AGPLv3 governs only this repository's own source code and never imposes relicensing on extension archives released under `ext-<id>-release`; each extension retains the license declared by its publisher.

### Do extension authors have to run a full `git clone` of this repository to submit an update?

No. Authors can download the standalone [`weftale-shop.mjs`](https://shop.weftale.cbnv.me/cli/weftale-shop.mjs) bundle and run `weftale-shop submit` to open a single-file PR via the GitHub API, or use the `/en/publish/` validator to copy canonical JSON directly into GitHub Web New File. Maintainers and code contributors can also clone without `submissions/` or `policy/owners/` via `git clone --filter=blob:none --depth=1 --sparse`.

## Reading Paths

| Goal | Primary Docs & Entrypoints | Notes |
| :--- | :--- | :--- |
| Understand the 4-origin architecture & ops SOP | [`docs/github-pages-architecture.md`](docs/github-pages-architecture.md) · [`docs/launch-runbook.md`](docs/launch-runbook.md) | Protected Environments, Rulesets, custom domains, root rotation, and fast revocation (ZH) |
| Inspect protocol schemas & verification rules | [`docs/registry-v1.md`](docs/registry-v1.md) · [`spec/registry-v1.d.ts`](spec/registry-v1.d.ts) | 18 public JSON objects, signature domain separation, and anti-rollback invariants |
| Integrate Phase 3 into the Weftale host | [`docs/p3-host-integration-spec.md`](docs/p3-host-integration-spec.md) · [`src/installer/index.mjs`](src/installer/index.mjs) | `RegistryCoordinator`, Web Locks / native mutex, and 5 Tauri allowlisted routes (ZH) |
| Review cross-engine verification & audit logs | [`docs/phase3-shop-readiness-report.md`](docs/phase3-shop-readiness-report.md) · [`docs/phase2-implementation-report.md`](docs/phase2-implementation-report.md) | Chromium/Firefox/WebKit results, dry-run checks, and strict `<meta>` CSP review (ZH) |
| Submit a new extension PR | [`examples/starter-datapack/README.md`](examples/starter-datapack/README.md) · [`policy/owners/README.md`](policy/owners/README.md) | Packaging `starter.hello-chronicle`, key generation, and owner registration (ZH) |

## License & Licensing Boundaries

- **Repository Source Code (Pure AGPLv3)**: All original source code in this repository (including `src/` protocol, installer primitives, and CLI; `tools/` pipeline automation; `site/` static storefront source; and repository documentation) is distributed strictly under **[GNU Affero General Public License v3.0](LICENSE)** (`AGPL-3.0-only`), **without additional Section 7 terms and without attempting to impose repo-wide relicensing over extension Releases**.
- **Per-Extension Release Licensing**: Individual extension packages indexed by the catalog or archived in per-extension GitHub Releases (`ext-<id>-release`) **are NOT overridden by this repository's AGPLv3 license; each extension remains governed solely by the license declared in its signed manifest (`manifest.signed.license`) and included package notices**.
- **Dependencies & Acknowledgements**: Root [`package.json`](package.json) carries zero third-party runtime dependencies; the isolated static site subpackage [`site/`](site/package.json) uses [Astro](https://astro.build/) (`7.4.14`, MIT License) at build time only. Built for [Weftale](https://github.com/CyberNova2333/weftale), containing no third-party commercial scripts or media assets.

# 上线起步示例数据包（`starter.hello-chronicle`）

本目录提供可复用、纯原创、可直接经 [`weftale-shop`](../../src/cli/weftale-shop.mjs) 校验并生成首条商店提单的最小 Datapack 示例（不含任何私钥文件或预编译二进制）。

## 从生成样例包到提交首个 PR 的完整步骤

1. **在仓库外部工作目录生成开发者 `ML-DSA-65` 私钥与示例 ZIP**：
   ```sh
   export WEFTALE_SHOP_KEY_PASSPHRASE='<开发者口令>'
   mkdir -p ~/weftale-starter-work
   npm run shop -- keygen --out ~/weftale-starter-work/starter-publisher.pem
   node examples/starter-datapack/build-sample-zip.mjs --out ~/weftale-starter-work/starter-hello-chronicle-1.0.0.zip
   ```

2. **用统一 CLI 本地检查四档结构与预算**：
   ```sh
   npm run shop -- inspect-zip ~/weftale-starter-work/starter-hello-chronicle-1.0.0.zip --environments browser,desktop
   ```

3. **在示例源仓上传发布该 ZIP 后，生成并签名商店上架提单 JSON**：
   ```sh
   npm run shop -- propose ~/weftale-starter-work/starter-hello-chronicle-1.0.0.zip \
     --key ~/weftale-starter-work/starter-publisher.pem \
     --publisher-name 'Starter Showcase Guild' \
     --category story \
     --license MIT \
     --host-range '>=0.1.0 <1.0.0' \
     --environments browser,desktop \
     --repo https://github.com/<your-org>/starter-hello-chronicle \
     --commit <40位完整CommitSHA> \
     --prebuilt-url https://github.com/<your-org>/starter-hello-chronicle/releases/download/v1.0.0/starter-hello-chronicle-1.0.0.zip \
     --summary 'Minimal original Weftale starter showcase datapack.' \
     --tags 'starter,story' \
     --out ./submissions/starter/starter.hello-chronicle-1.0.0.json
   ```

4. **本地通过浏览器 `/publish/` 校验器或 CLI 核对规范签名后发起 Pull Request**：
   - 同时由维护者在 [`policy/owners/`](../../policy/owners/README.md) 登记 `starter.json`（含 `githubId`、`githubLogin` 与上述公钥描述符），PR 通过 [`pr-check.yml`](../../.github/workflows/pr-check.yml) 并合并后即自动发布至 Pages 目录与 `ext-starter.hello-chronicle-release`。

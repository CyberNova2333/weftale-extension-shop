# 上线起步示例数据包（`starter.hello-chronicle`）

本目录提供可复用、纯原创、可直接经 [`weftale-shop`](../../src/cli/weftale-shop.mjs) 校验并生成首条商店提单的最小 Datapack 示例（不含任何私钥文件或预编译二进制）。

## 免克隆从零打包到发起首个 PR（推荐）

扩展创作者无需克隆本仓库及历史提单目录，直接下载独立单文件 CLI 即可在外部工作目录完成全流程：

```sh
mkdir -p ~/weftale-starter-work && cd ~/weftale-starter-work
curl -fsSLO https://shop.weftale.cbnv.me/cli/weftale-shop.mjs
curl -fsSLO https://shop.weftale.cbnv.me/cli/weftale-shop.mjs.sha256
sha256sum -c weftale-shop.mjs.sha256
```

1. **在独立工作目录生成开发者 `ML-DSA-65` 私钥并准备已打包扩展 ZIP**：
   ```sh
   export WEFTALE_SHOP_KEY_PASSPHRASE='<开发者口令>'
   node ./weftale-shop.mjs keygen --out ~/weftale-starter-work/starter-publisher.pem
   # 若在本地已克隆仓库测试样例生成器，可执行：
   # node examples/starter-datapack/build-sample-zip.mjs --out ~/weftale-starter-work/starter-hello-chronicle-1.0.0.zip
   ```

2. **用独立 CLI 本地检查四档结构与预算**：
   ```sh
   node ./weftale-shop.mjs inspect-zip ~/weftale-starter-work/starter-hello-chronicle-1.0.0.zip --environments browser,desktop
   ```

3. **在扩展源仓 Release 上传 ZIP 后，生成并签名商店上架提单 JSON**：
   ```sh
   node ./weftale-shop.mjs propose ~/weftale-starter-work/starter-hello-chronicle-1.0.0.zip \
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
     --out ~/weftale-starter-work/starter.hello-chronicle-1.0.0.json
   ```

4. **本地核验并通过 API 或网页直提 Pull Request（零克隆）**：
   - 在命令行直接提交（自动复用本机 `gh auth login` 或 `GH_TOKEN`，经个人 Fork 只传单文件开 PR）：
     ```sh
     node ./weftale-shop.mjs submit ~/weftale-starter-work/starter.hello-chronicle-1.0.0.json --dry-run
     node ./weftale-shop.mjs submit ~/weftale-starter-work/starter.hello-chronicle-1.0.0.json
     ```
   - 或访问 [开发者发布校验页](https://shop.weftale.cbnv.me/zh/publish/) 本地拖入提单文件核验，核验通过后点击页面生成的「复制规范 JCS JSON」与「前往 GitHub 新建文件并开 PR」。
   - 同时由维护者在 [`policy/owners/`](../../policy/owners/README.md) 登记 `starter.json`（含 `githubId`、`githubLogin` 与上述公钥描述符），PR 通过 [`pr-check.yml`](../../.github/workflows/pr-check.yml) 并合并后即自动发布至 Pages 目录与 `ext-starter.hello-chronicle-release`。

> 若已克隆本仓库进行开发，以上 `node ./weftale-shop.mjs ...` 命令均等价于 `npm run shop -- ...`。

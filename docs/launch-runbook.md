# Weftale Extension Shop 首次上线与运维手册

本手册记录将 [`weftale-extension-shop`](../README.md) 仓库首次初始化并部署到 **GitHub Pages (`https://shop.weftale.cbnv.me`) + 单插件独立 GitHub Release** 的完整操作步骤、关键门禁与应急处置规程。

> **安全铁律**：严禁将任何 `.pem` 私钥、未加密密钥或 GitHub Token 写入仓库工作区或提交历史；所有私钥口令建议仅在离线仪式环境或受保护环境输入。

---

## 1. 仓库初始化与推送前准备

1. **在离线/本机目录核对无私钥残留与工作区状态**：
   ```sh
   find . -name '*.pem'
   npm test
   npm run shop -- verify --self-test
   pnpm --dir site install --frozen-lockfile --ignore-scripts
   pnpm --dir site build:demo
   node scripts/run-release-dry-run.mjs
   ```
2. **初始化 Git 仓库并首次提交（仅当开发者显式决定上线时手动执行）**：
   - 将默认分支设为 `main`；
   - 根据实际作者邮箱启用人类 SSH Commit 签名；
   - 推送至 `CyberNova2333/weftale-extension-shop`。

---

## 2. 离线根仪式（2-of-3 `SLH-DSA-SHA2-192s`）与在线角色密钥生成

> 建议在干净离线系统或专用密钥介质完成以下操作，工作目录必须**在仓库外部**（CLI 内置 `assertOutsideRepo` 会主动拦截仓内写入）：

```sh
export WEFTALE_SHOP_KEY_PASSPHRASE='<强口令>'
mkdir -p ~/weftale-shop-ceremony/roots ~/weftale-shop-ceremony/online ~/weftale-shop-ceremony/pub

# 1. 生成 3 把离线根私钥（SLH-DSA-SHA2-192s，永不上传 GitHub）
for i in 1 2 3; do
  npm run shop -- keygen --root --out ~/weftale-shop-ceremony/roots/root-$i.pem \
    | node -e 'const fs=require("fs"); const j=JSON.parse(fs.readFileSync(0,"utf8")); fs.writeFileSync(process.argv[1], JSON.stringify(j.publicKey));' \
      ~/weftale-shop-ceremony/pub/root-$i.pub.json
done

# 2. 生成 3 把彼此独立的在线角色私钥（ML-DSA-65）
for role in release catalog revocation; do
  npm run shop -- keygen --out ~/weftale-shop-ceremony/online/$role.pem \
    | node -e 'const fs=require("fs"); const j=JSON.parse(fs.readFileSync(0,"utf8")); fs.writeFileSync(process.argv[1], JSON.stringify(j.publicKey));' \
      ~/weftale-shop-ceremony/pub/$role.pub.json
done

# 3. 使用第 1、2 把离线根签署 Root v1，并提交公钥根文件 trust/roots/1.json 进仓库
npm run shop -- root init \
  --root-pubs ~/weftale-shop-ceremony/pub/root-1.pub.json,~/weftale-shop-ceremony/pub/root-2.pub.json,~/weftale-shop-ceremony/pub/root-3.pub.json \
  --root-keys ~/weftale-shop-ceremony/roots/root-1.pem,~/weftale-shop-ceremony/roots/root-2.pem \
  --release-pub ~/weftale-shop-ceremony/pub/release.pub.json \
  --catalog-pub ~/weftale-shop-ceremony/pub/catalog.pub.json \
  --revocation-pub ~/weftale-shop-ceremony/pub/revocation.pub.json \
  --threshold 2 \
  --days 365 \
  --out ./trust/roots/1.json

# 4. 计算独立的 Root v1 规范 SHA-256 指纹并固定给客户端/探活使用
npm run shop -- verify ./trust/roots/1.json
```

---

## 3. GitHub 仓库治理与 Protected Environments 配置

### 3.1 三个隔离 GitHub Protected Environments

在仓库 `Settings -> Environments` 建立三个严格隔离的环境，每个环境**仅允许 `main` 分支触发**，且按以下对应关系设置 Environment Secrets：

| 环境名称 | 必需 Environment Secrets | 推荐保护策略 | 允许访问的工作流角色 |
| --- | --- | --- | --- |
| `release-signing` | `WEFTALE_SHOP_RELEASE_KEY_PEM`<br>`WEFTALE_SHOP_KEY_PASSPHRASE` | Limited to `main`；建议启用至少 1 名审阅者审批 | [`release-pages.yml`](../.github/workflows/release-pages.yml) (`sign-release`) |
| `catalog-signing` | `WEFTALE_SHOP_CATALOG_KEY_PEM`<br>`WEFTALE_SHOP_KEY_PASSPHRASE` | Limited to `main`；供定时续签自动调度 | [`release-pages.yml`](../.github/workflows/release-pages.yml)、[`renew-metadata.yml`](../.github/workflows/renew-metadata.yml) |
| `revocation-signing` | `WEFTALE_SHOP_REVOCATION_KEY_PEM`<br>`WEFTALE_SHOP_KEY_PASSPHRASE` | Limited to `main`；供快速安全通道与 2 小时续签使用 | [`release-pages.yml`](../.github/workflows/release-pages.yml)、[`revoke-fast.yml`](../.github/workflows/revoke-fast.yml)、[`renew-metadata.yml`](../.github/workflows/renew-metadata.yml) |

> **能力与信任边界声明**：GitHub Protected Environments 起步方案依赖 GitHub 仓库/组织管理员与 GitHub Actions 环境隔离边界（不宣称物理 HSM）。如需撤离在线私钥，请在阶段 4 将三个 `sign-*` 步骤替换为调用外部 OIDC 硬件签名服务（TLS 强制 `X25519MLKEM768`）。

### 3.2 分支保护与 Rulesets

1. **`main` 分支保护**：要求 Pull Request 合并、必须通过 [`pr-check.yml`](../.github/workflows/pr-check.yml) 全量检查（`validate-and-test` + `site-demo-check`）、启用 [`.github/CODEOWNERS`](../.github/CODEOWNERS) 审核、禁止 force-push / 删除分支。
2. **Release Tag Rulesets**：保护 `ext-*-release` 与 `ledger-*` 标签图案，禁止人工删除或 force-update；**请勿开启仓库级 GitHub Immutable Releases**，以免阻断同一插件后续版本 ZIP 追加上传至 `ext-<id>-release`。

### 3.3 GitHub Pages 与自定义域

1. 在 DNS 为 `shop.weftale.cbnv.me` 添加 CNAME 指向 `<owner>.github.io`；
2. 在 GitHub `Settings -> Pages` 选择 Source = **GitHub Actions**，填入 Custom Domain `shop.weftale.cbnv.me` 并开启 **Enforce HTTPS**；
3. 部署前首次引导：由有权限的管理员手动触发 `workflow_dispatch` 运行 [`release-pages.yml`](../.github/workflows/release-pages.yml) 完成首个目录头、吊销全集与 Astro 前端上线，随后由 `probe-live` 自动校验证明。

---

## 4. 日常运维与应急处置 SOP

### 4.1 注册新作者命名空间

1. 让作者本地执行 `npm run shop -- keygen` 并提交自己的 `ML-DSA-65` 公钥 JSON；
2. 维护者在 [`policy/owners/`](../policy/owners/README.md) 添加 `<namespace>.json`，绑定作者 GitHub 数字 ID（`githubId`、`githubLogin`）与公钥列表，通过 PR 审核合并。

### 4.2 紧急安全吊销（目标生效链路不改动前端 HTML）

1. 在 [`security/revocations/`](../security/revocations/README.md) 新增只增规则 JSON 文件（使用固定唯一 `ruleId`）；
2. 推送至 `main` 后，[`revoke-fast.yml`](../.github/workflows/revoke-fast.yml) 自动从最近月度 `ledger-*` Release 解包既有的 `site-bundle-<sha256>.json.gz` 与 `/v1/` 对象，**仅用 `revocation-signing` 环境重签 `v1/revocations.json`（序号 +1）并直接重推 Pages**；
3. 全流程跳过重编译，并在末尾运行 [`probe-live.mjs`](../tools/pipeline/probe-live.mjs) 验证全链生效与 ≥5 小时剩余寿命；客户端浏览器打开详情页时通过实时验签立即拦截被封禁版本并禁用安装按钮。

### 4.3 根轮换演练与实际换根

1. 本地使用 `--dry-run` 预演：
   ```sh
   npm run shop -- root rotate \
     --previous-root ./trust/roots/1.json \
     --sign-keys ~/weftale-shop-ceremony/roots/root-1.pem,~/weftale-shop-ceremony/roots/root-2.pem,~/weftale-shop-ceremony/roots/next-root-1.pem,~/weftale-shop-ceremony/roots/next-root-2.pem \
     --root-pubs ~/weftale-shop-ceremony/pub/next-root-1.pub.json,~/weftale-shop-ceremony/pub/next-root-2.pub.json,~/weftale-shop-ceremony/pub/next-root-3.pub.json \
     --release-pub ~/weftale-shop-ceremony/pub/next-release.pub.json \
     --catalog-pub ~/weftale-shop-ceremony/pub/next-catalog.pub.json \
     --revocation-pub ~/weftale-shop-ceremony/pub/next-revocation.pub.json \
     --threshold 2 \
     --days 365 \
     --dry-run
   ```
2. 如须将历史旧发行公钥移入 `retiredReleaseKeys`，须同时收集所有历史在架有效清单元摘要生成 `RetiredApprovals` JSON，经离线 2-of-3 根一并签署锁定。

---

## 5. 上线起步示例数据包

可直接使用 [`examples/starter-datapack/`](../examples/starter-datapack/README.md) 的原创示例脚本快速生成商店首包 ZIP 并完成本地签名提单演练，详见该目录说明。

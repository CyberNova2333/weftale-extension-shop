# 开发者上架与撤架提单（`submissions/`）

开发者通过 Pull Request 在 `submissions/<namespace>/<request-id>.json` 追加提交经过本地签名的规范 JCS JSON：

- `<namespace>` 必须与扩展 `id` 第一段（点分隔首段）完全一致；
- 每个文件仅限追加新增，禁止修改或删除历史已合并提单；
- 使用 `weftale-shop propose ...` 生成 `action: "publish"` 提单；
- 使用 `weftale-shop yank ...` 生成 `action: "yank"` 撤架提单；
- **推荐免克隆提单**：直接下载 [`https://shop.weftale.cbnv.me/cli/weftale-shop.mjs`](https://shop.weftale.cbnv.me/cli/weftale-shop.mjs) 后运行 `node ./weftale-shop.mjs submit <proposal.json>` 经 GitHub API 单文件发起 PR，或在 [`/zh/publish/`](https://shop.weftale.cbnv.me/zh/publish/) 本地核验后一键跳转 GitHub 网页建文件开 PR；
- **稀疏浅克隆（仅限需拉取仓库源码时）**：
  ```sh
  git clone --filter=blob:none --depth=1 --sparse https://github.com/CyberNova2333/weftale-extension-shop.git
  cd weftale-extension-shop
  git sparse-checkout set --no-cone '/*' '!/submissions/**' '!/policy/owners/**'
  ```

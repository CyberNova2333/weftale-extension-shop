# 开发者上架与撤架提单（`submissions/`）

开发者通过 Pull Request 在 `submissions/<namespace>/<request-id>.json` 追加提交经过本地签名的规范 JCS JSON：

- `<namespace>` 必须与扩展 `id` 第一段（点分隔首段）完全一致；
- 每个文件仅限追加新增，禁止修改或删除历史已合并提单；
- 使用 `npm run shop -- propose ...` 生成 `action: "publish"` 提单；
- 使用 `npm run shop -- yank ...` 生成 `action: "yank"` 撤架提单。

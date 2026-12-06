# 安全维护者吊销请求（`security/revocations/`）

本目录保存由安全维护者复核追加的 `Revocation` 规则（禁止修改或删减已生效 `ruleId`）：

- 规则必须包含唯一的 `ruleId`、`selector`（支持 `id` / `versions` / `zip` / `unit-hash` / `key`）、`reason`（`malware` | `vulnerability` | `key-compromise` | `integrity`）、`notice` 与 UTC 秒级 `issuedAt`；
- 合并到 `main` 后将触发 `.github/workflows/revoke-fast.yml` 快速通道，跳过前端重建直接重签 `/v1/revocations.json` 并原子部署至 GitHub Pages。

# 受控源码构建配方（`policy/recipes/`）

当提案的 `source.mode === "build"` 时，CI 依据本目录登记的 `<recipeId>.json` 在锁定镜像摘要与离线环境中按固定锁文件构建包，且最终 ZIP 字节和 `artifact.sha256` 必须与开发者已签提案完全一致。

每个配方文件至少包含 `recipeId`、锁定容器镜像的 `imageDigest`、构建工具版本与确定性归档校验策略；任何配方变更均须由 `CODEOWNERS` 复核后合并。

# 命名空间归属登记（`policy/owners/`）

本目录按顶层命名空间（扩展 ID 第一段，如 `paper`）保存受保护的所有权文件 `<namespace>.json`。

## 文件格式

```json
{
  "schema": 1,
  "namespace": "paper",
  "owners": [
    {
      "githubId": 12345678,
      "githubLogin": "example-user",
      "keys": [
        {
          "keyId": "sha256:...",
          "alg": "ml-dsa-65",
          "publicKey": "<base64url>"
        }
      ]
    }
  ],
  "transfers": []
}
```

## 审核规则

1. 首登同时核验提交者的 GitHub 数字主体 ID（`githubId`）、命名空间声明及 `ML-DSA-65` 公钥指纹。
2. 拒绝 `policy/admission/limits.json` 所列保留前缀、宿主 16 个根插件 RPM ID 及易混淆名称。
3. 所有权转移必须包含原、新持有人双签记录并由 `CODEOWNERS` 人工复核。
4. 严禁在本目录存放任何私钥。

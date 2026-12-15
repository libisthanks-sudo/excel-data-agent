# vendor 依赖说明

本目录存放固定版本、可离线复现的第三方依赖产物。

## SheetJS 社区版（`xlsx`）

- 文件：`xlsx-0.20.3.tgz`
- 版本：`0.20.3`（满足 `>=0.20.2`，包含已知原型污染与 ReDoS 修复）
- 官方来源：`https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz`
- 获取日期：2026-12-15
- SHA-256：`8dc73fc3b00203e72d176e85b50938627c7b086e607c682e8d3c22c02bb99fe8`
- 许可证：Apache-2.0（tarball 内 `package/LICENSE`）
- 引用方式：`package.json` 中 `"xlsx": "file:vendor/xlsx-0.20.3.tgz"`，由 `package-lock.json` 锁定完整性。

`scripts/verify-deps.mjs` 在 CI 与本机校验上述 SHA-256、版本号与 LICENSE，并确认发布包保留 `THIRD_PARTY_NOTICES.md`。
升级该依赖必须人工复核官方发布说明、更新本文件与校验值，并重跑全部解析单测与黄金样例。

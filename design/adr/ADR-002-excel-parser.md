# ADR-002：Excel 解析选型 SheetJS ≥0.20.2（vendor 固定归档、离线打包）

- 状态：建议（复审版）
- 日期：2026-12-15
- 关联：PRD v0.6 文件输入（`.xlsx`/`.xls`、≤20 MB、多 Sheet）；data-model.md §3；nfr.md §3.2；评审 P2-6；ADR-005

## 背景

需在浏览器内解析 `.xlsx`（OOXML/ZIP）与 `.xls`（BIFF/OLE）两种格式，支持多 Sheet、日期格式识别、空行/空列与公式缓存值读取；运行时不联网、不安装额外本地工具，且输入文件可能损坏或来自不可信来源。评审 P2-6 指出：若从官方 tarball 临时下载安装，`npm ci` 依赖外部主机可用、`npm audit` 不覆盖，来源可复现性不足；另需在完整解析前拦截压缩炸弹/超大表（ADR-005）。

## 决策

- 使用 **SheetJS（`xlsx`）社区版 ≥0.20.2** 作为唯一 Excel 解析库，构建期打包进 Worker 产物，运行时完全离线。
- **依赖来源可复现（评审 P2-6）**：
  - 将固定版本的官方分发归档（tarball，要求 ≥0.20.2 以包含已知原型污染与 ReDoS 修复）或其解包产物**纳入仓库 `vendor/`**（例如 `vendor/xlsx-<version>.tgz`）；`package.json` 以 `file:vendor/xlsx-<version>.tgz` 引用，`package-lock.json` 锁定完整性；`npm ci` 不再访问外部主机获取 SheetJS。
  - `vendor/README.md` 记录：官方来源 URL、版本号、获取日期、SHA-256、许可证（Apache-2.0）；新增 `scripts/verify-deps.mjs` 在 CI 校验 `vendor/` 文件 SHA-256、版本号 ≥0.20.2 并确认 `dist/` 保留 LICENSE/第三方声明（`THIRD_PARTY_NOTICES.md`）。
  - 因 `npm audit` 不覆盖 file/tarball 依赖，升级版本须人工复核官方发布说明与变更记录，并重跑全部解析单测与黄金样例。
- **解析前护栏依赖**：新增 `fflate`（小型纯 JS、MIT、零依赖）用于读取 ZIP 中央目录与流式解压 worksheet 元数据（`<dimension>` / `<c` 计数），在 `XLSX.read` 前估算解压体积与单元格数（ADR-005）；`fflate` 走 npm 并锁定版本，纳入 `npm audit` 与许可证清单。
- 解析在 Web Worker 中执行，使用 `{ type: 'array', dense: true, cellDates: false, cellNF: true, raw: true }`；只读缓存值、不计算公式/宏/外链；只有解析前护栏通过后才调用 `XLSX.read`。
- 日期格式识别：保留 `cellNF`，用 `SSF.is_date(cell.z)` 识别日期格式的数值单元格，并以 UTC 方式还原序列号，避免 `cellDates: true` 的本地时区偏移问题。

## 备选方案对比

| 方案 | 优点 | 缺点 | 结论 |
| --- | --- | --- | --- |
| **SheetJS ≥0.20.2（vendor 归档）**（选定） | 同时支持 `.xlsx` 与 `.xls`；浏览器/Node 通用；支持类型、格式、合并单元格元数据；tarball 入仓后安装可复现、CI 可校验 | 体积较大（打包后约数百 KB）；新版不在 npm registry 默认分发，需人工升级与记录；历史上存在原型污染/DoS 公告，必须用修复版本并隔离解析 | **采用** |
| SheetJS 从官方 CDN URL 安装 | 不需要提交归档 | `npm ci` 依赖外部主机、不可离线复现，`npm audit` 不覆盖（评审 P2-6） | 不采用 |
| ExcelJS | 维护活跃、API 现代 | **不支持 `.xls`（BIFF）**，仅 `.xlsx`；不满足 PRD 的 `.xls` 要求 | 不采用 |
| 自研 ZIP + XML 解析（仅 xlsx） | 依赖少、可控 | 不支持 `.xls`；需处理共享字符串、样式/日期格式、合并单元格、多种边界；成本高、风险大 | 不采用 |
| 将解析交给本机 Node/Python 服务 | 可选择服务端库 | 与 ADR-001 的纯前端隐私边界冲突，增加服务与文件传输；没有显著性能优势 | 不采用 |

## 后果

**正面**：满足 `.xlsx`/`.xls` 双格式；可在 Worker 内离线运行；可读取日期格式与合并表头元信息；依赖来源可复现且 CI 可验证。

**负面/风险与缓解**：
- 依赖安全 → 锁定 ≥0.20.2、`vendor/` 归档 + SHA-256、CI `verify-deps.mjs`、Worker 隔离、不执行公式、`npm audit`、禁止依赖 postinstall 外部脚本。
- 压缩炸弹/超大膨胀 → 解析前护栏（ZIP 中央目录 + 流式 `<dimension>`/`<c` 计数；xls OLE/BIFF 估算），超限 `FILE_TOO_COMPLEX` 且不调用 `XLSX.read`（ADR-005）。
- 许可证 → SheetJS 社区版为 Apache-2.0，随 `dist/` 与发布包保留 `THIRD_PARTY_NOTICES.md`。
- 日期时区 → 不使用 `cellDates` 本地时区转换，按 `SSF.parse_date_code`/UTC 处理并写跨时区单测。
- 库升级 → 固定版本归档；升级须核对来源记录、更新 SHA-256、重跑解析单测与黄金样例。

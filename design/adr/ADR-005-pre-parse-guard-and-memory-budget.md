# ADR-005：解析前护栏、内存/性能验收与真实规模夹具

- 状态：建议（复审版）
- 日期：2026-12-15
- 关联：PRD v0.6 AC14；评审 P1-1/P1-2/P1-3 与 PM Q3 决定；nfr.md §2；architecture.md §3.1；test-strategy.md §5.4

## 背景

初版设计存在三个闭环缺口（评审 P1-1~P1-3）：

1. 性能阶段预算加总接近 SLA（5 MB 14 s/15 s、20 MB 57 s/60 s），与「留 ~30% 余量」矛盾；参考环境不具体；未采集峰值内存；未评估 `big.js` 逐单元格成本。
2. 护栏「解压 >512 MB 或**解析后**单元格 >20,000,000」在 `XLSX.read` 之后才检查，且阈值远超 1 GB 内存目标——畸形文件可能在护栏触发前 OOM/崩溃；`.xls` 无解析前检查；阈值未按合法 20 MB 报表校准。
3. 性能夹具靠长文本放大体积，绕开真实逐单元格解析/统计/累加，无法代表 20 MB 真实负载。

PM 对评审 Q3 的决定（PRD v0.6 AC14）：5–20 MB 在约定参考环境（写明 CPU/内存型号与单核基准并记入 `report.json`）下 ≤60 s 出结果、无崩溃、峰值内存纳入验收且不超过约定护栏；45–60 s 进入优化路径；>60 s 必须暂停并同步 PM 决策；90 s 仅为硬超时，不可作 SLA 余量；夹具按真实行列规模构造并记录元数据，长文本形态单独计时。

## 决策

### 1. 解析前护栏（在 `XLSX.read` 之前执行）

- **xlsx**：自研 ZIP 中央目录解析（校验 EOCD/条目/边界/ZIP64/加密标志）汇总声明未压缩体积 upfront 拒绝；随后逐条目流式解压（`fflate` `Inflate`、小块缓冲）累计**实际解压字节数**并超限即中止（评审 P2-5：不只信任中央目录声明值）。对 `xl/worksheets/sheet*.xml` 读取开头 `<dimension ref>` 估算单元格数；**交叉校验使用该条目流式解压后的实测解压字节数（finalizeDimensionReliability），不信任可由文件构造者伪造的 ZIP 中央目录 `uncompressedSize`**（实测 XML 体积不足以容纳 dimension 单元格 → 视为夸大；远大于可容纳 → 视为低估；不可靠则不采用 dimension）。始终流式计数 `<c` 起始标签（不误计 `<cols>`）并跟踪实际坐标；Sheet 估算取 `max(actualCellCount, 可信 dimensionCells)`，**跨 Sheet 累加执行 6,000,000 总预算并在扫描中按当前累计 + actualCellCount 尽早中止**。**BIGDATA-3 包围盒约束**：`MAX_BOUNDING_CELLS = 6,000,000`；dimension 声明的 `maxCol × maxRow` 无论 XML 体积大小超限即拒；同时始终流式解析实际 `<c ... r="...">` 坐标跟踪真实包围盒，超限立即中止（覆盖 `<dimension>` 缺失/低估/伪造与稀疏远列 A+XFD）；`extractSheet` 仅对实际出现的列分配列存储。**BIGDATA-4**：`guardWorkbook` 顶层将 fflate 解压原始异常（invalid distance/length/literal/unexpected EOF/invalid block type 等）统一包装为不可重试的 `CORRUPT_FILE`，保留已有 `AppError` 分类。`decompressedBytes > MAX_DECOMPRESSED_BYTES`、`estimatedCells > MAX_ESTIMATED_CELLS` 或 `boundingCells > MAX_BOUNDING_CELLS` → `FILE_TOO_COMPLEX`，**不调用 `XLSX.read`**。
- **xls（P2-7 简化）**：解析 OLE CFB 头/目录链并检测 `EncryptedPackage`/`EncryptionInfo` 加密标记 → `ENCRYPTED_FILE`；定位 `Workbook`/`Book` 流并校验流大小 ≤ 文件大小与解压上限 → 超限 `FILE_TOO_COMPLEX`；**不做 BIFF 记录扫描**（`.xls` 未压缩且 ≤20 MB，无解压炸弹；单元格数依赖解析后兜底断言），结构损坏 → `CORRUPT_FILE`。
- **初始阈值（A9，集中常量）**：`MAX_DECOMPRESSED_BYTES = 200 MB`、`MAX_ESTIMATED_CELLS = 6,000,000`、`MAX_BOUNDING_CELLS = 6,000,000`；另在解析后保留实际单元格数兜底断言（正常不触发）。T7 实测校准 + BIGDATA-3 回归：真实夹具护栏冒烟全部通过（5 MB 35.45 MiB / 1,100,010；18 MB 131.96 MiB / 4,000,010；20 MB 144.61 MiB / 4,380,010，占用约 72%/73%；长文本 35.79 MiB / 200,010），稀疏远列 A+XFD（6000 行，包围盒 98,304,000）在 `XLSX.read` 前被拒；**阈值保留不改**，记录于 `tests/perf/report.json` 的 `guardSmoke` 与 nfr.md §2.5。
- **测试约束**：护栏边界单测使用 spy 断言超限时 `XLSX.read` 未被调用；覆盖 ZIP 中央目录异常、`<dimension>` 缺失、`<c` 计数提前中止、xls BIFF 维度估算与损坏 OLE。
- **内存释放**：逐 Sheet 提取后立即释放工作表引用与原始格网，只保留列级统计与行级 D/M 所需最小值。

### 2. 性能与内存验收口径

- **约定参考环境（基线）**：Apple M1 级（8 核 CPU / 16 GB 内存）macOS + Chrome 最新稳定版 + Node.js 20+，空闲系统。`tests/perf/report.json` 必须记录：实际 CPU 型号（brand string）、物理/逻辑核数、内存容量、OS 版本、Chrome 版本、Node 版本，以及固定负载单核基准分（`scripts/cpu-bench.mjs` 输出 `singleCoreScore` 与 `durationMs`）。实际测试机与基线不同时须记录差异并确认同档（A11）。
- **内部预算（告警线）**：
  - ≤5 MB：`read ≤4 s`、`parse_sheet ≤5 s`、`overview+insights ≤1 s`、`render ≤0.5 s`，合计 `10.5 s`（相对 15 s SLA 留 30% 余量）。
  - 5–20 MB：`read ≤22 s`、`parse_sheet ≤15 s`、`overview+insights ≤2 s`、`render ≤1 s`，合计 `40 s`（≤45 s 目标线，相对 60 s SLA 留 20 s 余量）。
  - 阶段预算作为优化告警线，端到端门禁为：≤5 MB ≤15 s；5–20 MB ≤60 s。
- **判定规则（PM Q3）**：≤45 s 正常；45–60 s 满足 SLA 但必须进入优化路径（记录并复测）；>60 s 必须暂停并同步 PM 决策；90 s 仅为硬超时；不得把 90 s 计入 SLA 余量。
- **夹具**：按真实行列规模构造（记录 `rows, cols, totalCells, fileBytes, decompressedBytes, sheetCount, form`）：
  - 5 MB 级：约 100k–150k 行 × 10 列（约 1.0–1.5M 单元格），业务字段 10 列；
  - 18 MB 级：约 400k 行 × 10 列（约 4.0M 单元格）；
  - 20 MB 级：约 450k 行 × 10 列（约 4.5M 单元格，文件 ≤20 MiB 上限）；
  - 长文本形态（单独计时）：较少行数 + 长备注文本达到约 18 MB，记录同样元数据。
  - 60 s SLA 以真实行列规模形态判定；长文本形态单独报告，若 >60 s 同样进入优化路径并同步 PM。
- **峰值内存采集与护栏**：Playwright CDP 轮询 `Performance.getMetrics`（`JSHeapUsedSize`/`JSHeapTotalSize`，页面与 Worker target）并采样浏览器进程树 RSS；`report.json` 记录 `jsHeapPeakMB`、`browserRssPeakMB`。验收护栏（初值）：页面+Worker JS 堆峰值 ≤1024 MB、浏览器 RSS 峰值 ≤2048 MB、全程无页面崩溃/OOM（`page.on('crash')` 断言）；超限即验收失败。
- **big.js 微基准门禁（T7 前）**：`scripts/bench-numeric.mjs` 测 1,000,000 个数值单元格（解析十进制字符串 + 列合计/最小/最大），参考环境门禁 ≤3.0 s。若超标，切换为**列级最大小数位缩放 BigInt 累加**（精确整数累加后转 Big 字符串，对外统计字符串与 `ROUND_HALF_UP` 语义完全一致），重跑全部黄金测试与性能测试。

## 备选方案对比

| 方案 | 优点 | 缺点 | 结论 |
| --- | --- | --- | --- |
| **解析前流式元数据护栏 + 真实规模夹具 + 内存验收**（选定） | OOM 前拦截；`XLSX.read` 不接触超限文件；内存/时间指标可复现 | 新增 `fflate` 依赖与 ZIP/BIFF 元数据解析代码，需处理缺失 `<dimension>` 等退化情况 | **采用** |
| 仅解析后检查单元格计数 | 实现简单 | 检查发生前可能已 OOM/崩溃；阈值不可控 | 不采用 |
| 仅按文件大小/压缩比粗判 | 零解析成本 | 无法识别高压缩比/多 Sheet 畸形文件，容易误杀或漏放 | 不采用 |
| 仅靠超时终止处理 OOM | 无额外代码 | OOM 直接崩标签页，无法给错误与重试；不满足「无崩溃、明确错误」 | 不采用 |
| 换本机后端解析以获取更强内存控制 | 服务端内存管理 | 违背纯浏览器隐私边界（ADR-001），增加系统复杂度 | 不采用 |

## 后果

**正面**：护栏在 `XLSX.read` 前生效，避免 OOM；性能预算与 SLA 分离、有 ≥30% 阶段余量；内存与真实规模夹具纳入可复现报告；big.js 性能风险有量化门禁与回退路径。

**负面/风险与缓解**：
- `fflate` 增加依赖面 → 小型纯 JS MIT 库，锁定版本并纳入 `npm audit` 与许可证清单。
- `<dimension>` 可能缺失/不准确 → 回退流式 `<c` 计数，流式读取提前中止；解析后仍有兜底断言。
- 峰值内存阈值可能需调整 → T7 实测校准并同步 PM（A9）；合法 20 MB 夹具必须通过；超限阈值变更必须记录理由。
- 长文本形态与真实形态差异 → 两种形态独立报告；真实形态为 SLA 判定依据。

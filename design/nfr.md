# 非功能设计（nfr.md）

## 1. 概述与度量总表

| 维度 | 目标 | 度量方式 | 验证阶段 |
| --- | --- | --- | --- |
| 性能 | ≤5 MB 端到端 ≤15 s；5–20 MB 在约定参考环境 ≤60 s；45–60 s 进入优化路径；>60 s 暂停并同步 PM；90 s 仅硬超时；无崩溃 | 参考环境 Playwright 计时（选择文件→结果渲染完成），3 次中位数，各阶段耗时写入 `report.json`；`page.on('crash')` 监听 | 性能测试（`test:perf`） |
| 内存 | 页面+Worker JS 堆峰值 ≤1 GB；浏览器 RSS 峰值 ≤2 GB（初值，T7 校准）；无 OOM/崩溃 | Playwright CDP `Performance.getMetrics`（页面与 Worker target）+ 进程树 RSS 采样，写入 `report.json` | 性能测试 |
| 隐私 | 运行时零外部网络请求；零持久化写入（含 Worker 作用域）；文件不离开浏览器 | 静态门禁（ESLint/源码扫描）+ 离线模式 E2E + 请求拦截 + Worker 响应 CSP 断言 + 存储 API spy + 产物 URL 扫描 | 静态门禁 / E2E / CI |
| 可靠性 | 所有失败路径有明确错误与下一步；无部分结果展示；可重试免重选 | 错误码/状态机单测 + E2E 故障注入（损坏/加密/0 字节/超 20 MB/超护栏/超时/Worker 崩溃） | 单测 + E2E |
| 安全 | 解析前护栏拦截异常膨胀；依赖来源可复现；CSP 收紧；仅本机回环 | 依赖完整性校验 + 护栏单测（断言未调用 `XLSX.read`）+ 响应头断言 + 魔数/加密测试 | CI + E2E |
| 启动体验 | 预构建发布包 + 双平台一键脚本；缺 Node 可操作提示；端口顺延；自动打开；固定地址模式 | 干净目录发布包测试 + 脚本模拟测试（见 §8、test-strategy.md §5.6） | `tests/launcher` + T9/T8 |
| 可维护性 | 解析/分析/格式化纯函数、规则集中；核心逻辑单测覆盖率 ≥85% | Vitest 覆盖率报告；代码评审 | CI |
| 兼容性 | 桌面最新两大版本 Chrome/Edge/Safari/Firefox；验收以 Chromium 为准 | Playwright Chromium 全量；其余浏览器冒烟 | E2E |
| 可访问性（基础） | 阶段与错误使用 `aria-live`/`role=alert`；控件可键盘操作并有 label | 组件测试 + axe/Lighthouse 抽查（非阻断项） | 组件测试 |

## 2. 性能、内存与护栏

### 2.1 目标与判定规则（PRD v0.6 AC10/AC14 + PM 评审 Q3 决定)

| 文件档位 | 端到端目标（SLA） | 内部优化目标/告警线 | 判定规则 |
| --- | --- | --- | --- |
| ≤5 MB | ≤15 s（AC10），无崩溃/OOM | 阶段预算合计 ≤10.5 s（30% 余量） | 超过 15 s 即验收失败，进入优化/修复 |
| 5–20 MB（真实行列规模形态） | ≤60 s（AC14），无崩溃，峰值内存不超护栏 | 阶段预算合计 ≤40 s（≤45 s） | **≤45 s 正常；45–60 s 满足 SLA 但必须进入优化路径（记录、建优化项、复测）；>60 s 必须暂停并同步 PM 决策**；90 s 仅硬超时，**不可用作 SLA 余量** |
| 超时 | 自派发 `ANALYZE` 起 90 s 未完成 → 中止、无部分结果、保留文件重试 | — | 硬超时，不等于性能通过 |

- 性能验收同时包含：端到端时间、**无崩溃/OOM**（`page.on('crash')` 未触发、页面可继续交互）、峰值内存不超过 §2.5 护栏；任一不满足即 AC14/AC10 不通过。
- 长文本形态（长备注字符串放大体积）**单独计时并记录**；60 s SLA 判定以真实行列规模形态为准；长文本形态若 >60 s 同样按优化路径/PM 同步处理（A11）。

### 2.2 约定参考环境与 `report.json` 记录字段

- **约定参考环境（验收基线，A11）**：**Apple M1 级（8 核 CPU / 16 GB 内存）macOS 笔记本/台式机**，macOS 14+，Chrome 最新稳定版，Node.js ≥20，空闲系统（无并行重负载），单标签页冷/热各测一次取规则见下。
- **`tests/perf/report.json` 必须记录**：
  - 机器信息：CPU 型号（如 `sysctl -n machdep.cpu.brand_string` / `/proc/cpuinfo`）、物理/逻辑核数、内存容量、OS 版本、Chrome 版本、Node 版本；
  - **单核基准**：运行 `scripts/cpu-bench.mjs`（固定确定性 CPU 负载，输出 `singleCoreScore` 与 `durationMs`）；
  - 每个夹具元数据：`fixture, form(realistic|long_text), rows, cols, totalCells, fileBytes, decompressedBytes, sheetCount`；
  - 每次运行：总耗时、阶段 `timings`（`arrayBufferMs / guardMs / xlsxReadMs / parseSheetsMs / overviewMs / insightsMs`，P2-4）、主线程渲染耗时、`jsHeapPeakMB`（页面+Worker JS 堆，另记 `pageJsHeapPeakMB` / `workerJsHeapPeakMB`）、`browserRssPeakMB`、`crashed: boolean`、是否触发 45–60 s 优化路径/是否 >60 s。
- 若实际测试机与基线不同（如 x86 4 核 8 GB），必须记录差异，由架构师/PM 确认是否同档可比较（单核基准分作为参考）。
- 计时起点：用户确认选择文件（`setInputFiles` 完成）→ `requestAnimationFrame` 后 `data-testid="analysis-result"` 与洞察列表渲染完成。每档样例至少 3 次取中位数，并报告最小值/最大值。

### 2.3 性能夹具（真实行列规模 + 长文本形态）

所有夹具由 `scripts/gen-fixtures.mjs` 用确定性 seed 生成，生成时即记录元数据；大文件不入库，运行时生成到临时目录。

| 夹具 | 构造方式 | 目标大小 | SLA 判定 |
| --- | --- | --- | --- |
| `perf-5mb-realistic` | 约 **100k–150k 行 × 10 列**（约 1.0–1.5M 单元格），业务字段（日期/区域/门店/品类/销量/销售额/成本/利润率/负责人/备注），按目标文件大小校准行数 | 4–5 MiB | ≤15 s |
| `perf-18mb-realistic` | 约 **400k 行 × 10 列**（约 4.0M 单元格），同结构 | 17–18.5 MiB | ≤60 s（45–60 s 优化路径） |
| `perf-20mb-realistic` | 约 **450k 行 × 10 列**（约 4.5M 单元格），同结构；文件必须 ≤20 MiB 上限 | 19.5–20.0 MiB（≤ MAX_FILE_BYTES） | ≤60 s（45–60 s 优化路径） |
| `perf-18mb-longtext` | 较少行数（如 20k 行 × 10 列）但备注列为长文本（每行数百字符）达到约 18 MiB | ≈18 MiB | **单独计时并报告**，不替代真实形态 SLA；>60 s 同样优化/同步 PM |

- 报告必须同时列出 `rows × cols`、`totalCells`、`fileBytes`、`decompressedBytes`；**禁止仅用长文本列放大体积冒充真实规模夹具**（评审 P1-3）。
- 夹具的设计单元格数（约 4.5M）须低于解析前护栏估算阈值（A9 初值 6,000,000），`decompressedBytes` 须低于 200 MB；若实测触发护栏，调整夹具/阈值并在文档记录。

### 2.4 阶段性能预算（告警线，与 SLA 分离）

| 阶段 | 5 MB 预算 | 20 MB 预算 | 说明与手段 |
| --- | --- | --- | --- |
| `read`（`arrayBuffer` + 魔数/加密 + 解析前护栏 + `XLSX.read`） | ≤4.0 s | ≤22.0 s | dense 模式；不计算公式；护栏流式读元数据不整份解压；报告中拆分为 `guardMs` 与 `xlsxReadMs` |
| `parse_sheet`（各 Sheet 提取/表头/分类/类型/统计） | ≤5.0 s | ≤15.0 s | 单次遍历生成精简格网；`big.js` 微基准门禁；逐 Sheet 后释放原始引用 |
| `overview` + `insights` | ≤1.0 s | ≤2.0 s | 线性聚合；洞察最多 3 条；比例用 `Ratio` |
| 主线程渲染 | ≤0.5 s | ≤1.0 s | 只渲染聚合结果与 Top3，不渲染原始数据行 |
| **合计** | **≤10.5 s**（15 s SLA 留 4.5 s / 30% 余量） | **≤40.0 s**（≤45 s 目标线；60 s SLA 留 20 s 余量） | 阶段预算为优化告警线；端到端门禁见 §2.1；预算加总本身不超 45 s 并显著低于 SLA |

> 注：阶段预算用于提前定位瓶颈与触发优化，不替代端到端验收；若某阶段超告警线但端到端仍 ≤45 s，记录并在报告中说明；若阶段加总预估逼近 45 s，按 §2.6/§2.7 优化。

### 2.5 内存与解析前护栏（ADR-005）

| 项 | 值/规则 |
| --- | --- |
| 解析前护栏（xlsx） | 自研 ZIP 中央目录解析汇总声明未压缩大小 upfront 拒绝；逐条目流式解压（`fflate` `Inflate`、小块缓冲）累计**实际解压字节数**并超限即中止；worksheet XML 读取 `<dimension>` 并用**条目实测解压字节**做交叉校验（不信任中央目录声明值；夸大/低估/缺失则不采用 dimension，以实际 `<c>` 计数为准）；Sheet 估算取 `max(actualCellCount, 可信 dimensionCells)`，**跨 Sheet 强制执行 6,000,000 总预算并在扫描中尽早中止**；**包围盒约束（BIGDATA-3）**：dimension 与实际 `<c r>` 坐标的 `maxCol × maxRow` 均 ≤ `MAX_BOUNDING_CELLS = 6,000,000`，超限在 `XLSX.read` 前返回 `FILE_TOO_COMPLEX`；底层 fflate 解压异常统一包装为 `CORRUPT_FILE`（BIGDATA-4） |
| 解析前护栏（xls，P2-7 简化） | 解析 OLE CFB 头/目录链完整性；检测 `EncryptedPackage`/`EncryptionInfo` → `ENCRYPTED_FILE`；定位 `Workbook`/`Book` 流校验流大小 ≤ 文件大小与解压上限；不做 BIFF 扫描，单元格数依赖解析后兜底；结构损坏 → `CORRUPT_FILE` |
| 护栏阈值（A9 实测校准后保留） | 解压后 > **200 MB**、估算单元格 > **6,000,000** 或包围盒 `maxCol × maxRow` > **6,000,000**（`MAX_BOUNDING_CELLS`）→ `FILE_TOO_COMPLEX`，**不调用 `XLSX.read`**；解析后保留实际单元格数兜底断言 |
| 阈值校准（T7 实测 + BIGDATA-3 回归） | 合法夹具护栏冒烟全部通过（`boundingCells` 与估算单元格一致）：5 MB 夹具 35.45 MiB / 1,100,010；18 MB 夹具 131.96 MiB / 4,000,010；20 MB 夹具 144.61 MiB / 4,380,010（阈值占用 72%/73%）；18 MB 长文本 35.79 MiB / 200,010。**200 MB / 6M / 包围盒 6M 阈值保留不改**，稀疏远列（A+XFD，6000 行，包围盒 98,304,000）在 `XLSX.read` 前被拒（见 `tests/perf/report.json` 的 `guardSmoke` 与 `tests/unit/sparse-and-corrupt.test.ts`） |
| 峰值内存采集 | Playwright CDP：轮询 `Performance.getMetrics` 获取页面与 Worker target 的 `JSHeapUsedSize`/`JSHeapTotalSize`（建议 200 ms 间隔），记录峰值 `jsHeapPeakMB`；采样浏览器进程树 RSS 峰值 `browserRssPeakMB` |
| 验收护栏（初值，T7 校准） | 页面+Worker JS 堆峰值 ≤ **1024 MB**；浏览器 RSS 峰值 ≤ **2048 MB**；全程无 crash/OOM。超限即 AC10/AC14 性能验收失败 |
| 内存释放 | 逐 Sheet 提取后释放 SheetJS 工作表引用与原始格网；不长期持有整本 workbook 完整 cell 对象；每次运行结束/超时/重置 `terminate()` Worker |
| 单测约束 | 护栏超限时必须断言 `XLSX.read` 未被调用；覆盖 ZIP 中央目录异常、无 `<dimension>`、`<c` 计数超限提前停止、`<dimension>` 交叉校验（夸大/低估回退、基于实测解压字节而非伪造中央目录声明值）、多 Sheet 低估 dimension + 伪造中央目录大小触发跨 Sheet 总预算（扫描中提前中止）、实际解压字节上限、OLE 加密标记/FilePass 加密 xls 映射与损坏 OLE |

### 2.6 big.js 微基准与回退（T7 前置门禁）

- 脚本 `scripts/bench-numeric.mjs`：对 **1,000,000 个数值单元格**执行十进制字符串解析 + 列合计/最小/最大（与 `stats.ts` 同路径），输出耗时与吞吐。
- 门禁：参考环境 **≤3.0 s**（占 20 MB `parse_sheet` 预算 15 s 的 20% 以内）。
- 超标回退：切换为**列级缩放 BigInt 累加**（确定列最大小数位 d，将值精确缩放为 BigInt 累加/比较，结束时转回规范十进制字符串），必须通过全部黄金样例与舍入边界测试；在 T7 前完成并记录结果（ADR-003）。
- 微基准结果写入 `report.json`（`numericBench1MCellsMs`）。

### 2.7 优化路径与阶段粒度（评审 P1-1 / P2-7）

- **优化触发**：5–20 MB 实测进入 45–60 s → 验收仍通过但必须进入优化路径（在报告与任务中记录，优化后复测）；>60 s → 立即暂停该验收项并同步 PM 决策，不得以 90 s 超时作为可接受结果。
- **优化顺序**：① 用 `timings` 定位 guard/read/parse_sheets/overview+insights/render；② 减少格网/单元格对象分配与字符串拷贝、避免不必要的格式化、必要时按 Sheet 丢弃原始格网；③ 数值统计路径切换 BigInt 缩放；④ 仍不达标 → 同步 PM 评估拆分文件或调整暂定 SLA。
- **阶段粒度与等待提示**：SheetJS `XLSX.read` 为一次性同步整本解析，`read` 阶段无法在库内部再细分进度；`read` 期间 UI 保持「读取文件」进行中并展示等待提示：「文件越大处理时间越长，请耐心等待（最长等待 90 秒）；超时可重试或拆分文件。」；报告中单独计量 `guardMs`、`xlsxReadMs` 与 `parseSheetsMs` 以便定位。
- **实测结果（T7，`tests/perf/report.json`，参考环境 Apple M1 / 8 核 / 16 GB / Darwin 27.2.0 / Chrome 140.0.7339.186 / Node v24.6.0；3 次中位数）**：

| 夹具 | 形态 | 行数×列数 | 单元格数 | 文件 / 解压 | 目标 | 实测端到端中位数（min/max） | 峰值 JS 堆 / RSS | 阶段耗时中位数（arrayBuffer/guard/read/parse/overview+insights/render） |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 5 MB 真实 | realistic | 110,000×10 | 1,100,000 | 4.95 MiB / 35.45 MiB | ≤15 s | **2,781.1 ms**（2,773.5/2,804.9） | 96.4 MB / 586 MB | 2.4 / 351.3 / 1,261.7 / 241.1 / 33.8 / 896.2 ms |
| 18 MB 真实 | realistic | 400,000×10 | 4,000,000 | 18.10 MiB / 131.96 MiB | ≤60 s | **8,447 ms**（8,430.5/8,458） | 290.5 MB / 947.2 MB | 8.8 / 1,203.1 / 4,632.8 / 821.1 / 122.5 / 1,646.3 ms |
| 20 MB 真实 | realistic | 438,000×10 | 4,380,000 | 19.85 MiB / 144.61 MiB | ≤60 s | **9,510.3 ms**（9,464.3/9,610.3） | 305.5 MB / 978.2 MB | 8.7 / 1,304.6 / 5,089.4 / 902.5 / 134 / 2,062.9 ms |
| 18 MB 长文本 | long_text | 20,000×10 | 200,000 | 18.53 MiB / 35.79 MiB | 单独计时 | **4,630.7 ms**（4,611.8/4,650.5） | 303.5 MB / 830.6 MB | 8.9 / 459.5 / 2,020 / 59.7 / 7.9 / 2,091.4 ms |

判读：真实行列规模 18/20 MB 端到端中位数约 8.4–9.5 s（≤45 s 正常区间），无 45–60 s 优化触发，无 >60 s 暂停项；全程无崩溃/OOM；JS 堆与 RSS 峰值均显著低于 1024 MB / 2048 MB 护栏（BIGDATA-3 增加了实际 `<c r>` 坐标流式扫描，guardMs 约 0.35–1.30 s，仍在 read 阶段预算内；护栏冒烟 20 MB 夹具 boundingCells = 4,380,010 ≤ 6,000,000）。`bench-numeric.mjs` 1M 单元格 big.js 耗时 ≤3.0 s 门禁，单核基准分见 `report.json`。

### 2.8 实现侧性能准则

- Worker 隔离：解析与分析全部在 Worker，主线程只做状态与渲染；保证进度文案与按钮在长任务期间可响应。
- 单次读取、最小拷贝：`File` 克隆给 Worker 后 Worker 内 `arrayBuffer()`；不在主线程读大文件、不来回传输大数组；`RESULT` 只回传列统计 + 洞察（KB 级），不含原始数据。
- 不渲染原始数据表：概览仅展示聚合指标，避免 DOM 爆炸。
- 逐 Sheet 让出事件循环（`await yieldToEventLoop()`），确保阶段进度可上报、超时/取消不延迟。
- 护栏流式检查只保留小块缓冲，不整份解压 XML 到内存。

## 3. 隐私与安全设计

### 3.1 隐私约束（对 PRD「数据与隐私」的可验证实现）

| 要求 | 实现机制 | 自动化验证（覆盖 Worker 作用域，评审 P1-5） |
| --- | --- | --- |
| 解析/概览/洞察全部本机完成，不发送外部服务或模型 | 纯前端 SPA；无网络调用代码；依赖全部构建期打包进 `dist/`；无远程字体/CDN/埋点/分析 SDK；无外部 API | **静态门禁**：ESLint `no-restricted-globals`/`no-restricted-properties` + 源码扫描单测（覆盖 `src/` 含 `src/worker/`）禁止 `localStorage`、`sessionStorage`、`indexedDB`、`caches`、`document.cookie`、`fetch`、`XMLHttpRequest`、`WebSocket`、`EventSource`、`sendBeacon`、`importScripts`、远程动态 `import()`、`eval`/`new Function`；**运行时**：`context.route` 拦截所有请求（含 Worker 发起）断言仅同源静态 GET；E2E 显式断言 Worker 脚本响应头含 `connect-src 'none'`；`securitypolicyviolation` 数为 0；离线模式（**页面加载完成后**切换 `context.setOffline(true)`）走通全流程（AC12）；`dist/` 扫描无外部 `http(s)://` 资源引用 |
| 不持久化保存用户文件 | 仅内存状态；不使用 `localStorage`/`sessionStorage`/`indexedDB`/`document.cookie`/`caches`/Service Worker；不向静态服务器 POST 文件；静态服务器无写操作 | 静态门禁（同上，含 Worker）；Playwright `addInitScript` 对页面上下文存储 API 打点断言零调用；Worker 作用域由静态门禁 + 源码审计兜底（`addInitScript` 不注入 dedicated Worker，不再作为唯一依据）；服务器仅 GET/HEAD |
| 重新开始/上传新文件清除并确认 | 确认弹窗 → 清计时器、`terminate()` Worker、丢弃 File/结果/错误引用 → 空白初始页 + 「已清除 / 已重新开始」提示 | E2E：确认框、取消不丢失、确认后无旧结果残留与提示文案（AC11） |
| 关闭/刷新后数据清除 | 无持久化，内存态随页面卸载释放；重新打开为 idle 初始页 | E2E `page.reload()` 后断言初始页、无旧结果（AC15） |
| 不做后台数据上传/遥测 | 无任何埋点；测试与验收过程中不采集用户数据；`elapsedMs`/`timings` 仅留本地内存/测试报告 | 网络请求白名单断言 + 构建产物扫描 + 静态门禁 |

> 清除语义说明：不写入任何持久化存储；浏览器对已释放内存的回收时机由运行时决定，应用不保证物理擦除时刻，但保证页面刷新/关闭/确认清除后无法再读取旧数据。

### 3.2 不可信文件解析安全与供应链

- **隔离**：所有护栏/SheetJS 解析与单元格处理在 Web Worker 中；主线程不执行解析库代码。
- **解析前拦截**：魔数/加密检测 + 解压体积/估算单元格护栏先于 `XLSX.read`（§2.5），防压缩炸弹/异常大表 OOM。
- **不执行内容**：不计算 Excel 公式（只读缓存值）、不执行宏、不解析外部链接、不渲染 HTML（所有文本以 React 文本节点渲染，禁用 `dangerouslySetInnerHTML`，防 XSS/公式注入式文本）。
- **依赖来源与完整性（评审 P2-6）**：
  - SheetJS 固定版本（≥0.20.2）tarball/解包产物纳入 `vendor/`，`package.json` 使用 `file:vendor/...`，`package-lock.json` 锁定；`vendor/README.md` 记录来源 URL、版本、获取日期、SHA-256、许可证（Apache-2.0）；
  - CI 执行 `scripts/verify-deps.mjs`：校验文件 SHA-256、版本 ≥0.20.2、`THIRD_PARTY_NOTICES.md` 与 `dist/` 中保留 SheetJS LICENSE；版本升级需人工复核并记录；
  - 护栏新增 `fflate`（小型 MIT 纯 JS）走 npm 并锁定，纳入 `npm audit` 与许可证清单；
  - 仅必需依赖（`react`、`react-dom`、`big.js`、`xlsx`、`fflate`）；CI `npm audit --omit=dev` 无未处置高危；禁用依赖 postinstall 外部脚本；构建产物无 source map 泄露内部路径（或按需关闭）。
- **Worker 消息校验**：Worker `onmessage` 只接受白名单 `type`；主线程忽略未知/过期 `runId` 消息。
- **CSP**：见 api.md §1.1（`connect-src 'none'`、`object-src 'none'`、`frame-ancestors 'none'`、`base-uri 'none'`、`form-action 'none'`），服务器对所有响应（含 Worker JS）统一附加。
- **生产构建校验（BIGDATA-5）**：`vite.config.ts` 在 `build` 命令强制 `NODE_ENV=production`（即使测试/CI 继承 `NODE_ENV=test`）；`scripts/release-checks.mjs` 校验 `dist/` 无 `react.development`/`jsxDEV`、无构建机绝对路径、无 `.map`、HTML 无内联脚本/外链，`scripts/package-release.mjs` 不通过即拒绝打包；`tests/launcher/release.test.ts` 在 `NODE_ENV=test` 下构建并断言生产特征。

### 3.3 本机服务与启动器安全

- 静态服务器与启动器只绑定 `127.0.0.1`（无对外监听参数）；仅支持 GET/HEAD，仅服务 `dist/` 内文件（规范化路径防目录穿越），带 `nosniff`、`DENY` 等响应头。
- 启动器不访问网络、不读用户文件、不写文件；自动打开浏览器仅调用本机 OS 命令并传入本地 URL；不执行 `dist/` 之外的脚本。
- 无用户输入到达服务器（无 query 处理、无上传接口），攻击面仅为静态资源分发。

## 4. 可靠性与失败模式

- **确定性**：同输入同输出（规则固定排序与并列处理、十进制运算与 `Ratio`、固定 locale 格式）；不使用随机、当前时间影响结果。
- **无部分结果**：`RESULT` 仅在全部 Sheet 概览/洞察组装完成后发送一次；任意阶段失败/超时/取消都不向 UI 暴露部分 `WorkbookAnalysis`。
- **重试幂等**：重试以同一 File 新建 Worker 与 `runId`，不改变用户已选文件与当前表头行；无服务端副作用；不可重试错误（类型/大小/0 字节/损坏/加密/超复杂）要求重新选择文件。
- **错误边界**：React Error Boundary 捕获渲染异常，显示可重试/重新开始页面（不白屏）；Worker 内异常均映射为错误码。
- **取消/竞态**：所有异步事件按 `runId` 过滤；终止 Worker 后其迟到消息丢弃；计时器在成功/失败/重置后清理，避免误触发。
- **兼容降级**：若浏览器不支持 module Worker（超出支持范围时），页面给出明确环境提示（需现代浏览器）；不静默失败。
- **启动失败**：缺 Node/版本过低、缺 `dist/`、端口顺延均有明确中文提示与下一步（§8）。

## 5. 可观测性

- MVP-0 **不做远程遥测/日志上报**（与隐私约束一致）。
- 本地可观测手段：
  - UI 阶段步骤（含大文件等待提示）与错误码展示，用户可据此反馈问题；
  - 开发/测试模式 `console.debug` 输出阶段耗时（仅 `import.meta.env.DEV` 或测试构建启用，生产构建剔除）；
  - `RESULT.elapsedMs` 与 `timings{arrayBufferMs,guardMs,xlsxReadMs,parseSheetsMs,overviewMs,insightsMs}` 在性能测试中采集输出到 `report.json`；
  - 全局未捕获异常在 UI 显示 `INTERNAL_ERROR` 边界提示，不暴露堆栈。

## 6. 兼容性与可维护性

- **依赖最小集**：运行时 `react`、`react-dom`、`big.js`、`xlsx`（`vendor/`）、`fflate`；开发 `vite`、`typescript`、`vitest`、`@testing-library/react`、`playwright`、ESLint（含隐私静态门禁规则）。无 UI 组件库/状态管理库/CDN。
- **浏览器**：桌面最新两个大版本 Chrome/Edge/Safari/Firefox；验收以 Chromium 最新版（Playwright 自带）执行全部 E2E；其余浏览器做核心路径冒烟。模块 Worker 由 Vite 打包（如需兼容旧版可用 `worker.format: 'iife'`）。
- **代码质量**：TypeScript `strict`；ESLint（无未使用、无隐式 any + 隐私禁用规则）；`npm run typecheck` 零错误；核心规则模块（parse/analyze/format）单测行覆盖 ≥85%；PR 模板要求附 AC 验证说明与 `verify-deps` 结果。
- **文档**：`README.md` 说明业务用户启动（发布包/一键脚本）、开发/构建/固定地址模式、离线说明、验收对照与已知限制；`启动说明.txt` 面向业务用户；`design/` 为单一事实源，接口/口径变更先改设计再改实现与测试。

## 7. 容量与增长假设

- 单文件 ≤20 MB（A1：20 MiB）、单 Sheet 通常 1000–5000 行 × 8–12 列（PRD 场景），但性能设计覆盖至约 45 万行 × 10 列（约 450 万单元格）的合法 20 MB 报表；
- 解析前护栏（解压 ≤200 MB、估算单元格 ≤6,000,000）保护异常文件；阈值 T7 校准；
- 多 Sheet 数量未设产品上限，解析按 Sheet 顺序处理并释放原始格网，结果对象仅含列级聚合；
- 本应用无服务端与存储，不存在并发/容量扩容问题；仅受浏览器单标签页内存与 CPU 约束，由内存护栏与超时保护。

## 8. 启动体验与发布交付（PRD v0.6；ADR-006）

| 要求 | 实现 | 验证（test-strategy.md §5.6、T9/T8） |
| --- | --- | --- |
| 预构建产物 + 一键启动脚本（macOS/Windows），业务用户无需命令行 | `npm run release` 生成 `release/excel-data-agent/`（`dist/` + `server/` + `start.command` + `start.bat` + `启动说明.txt` + 第三方声明）；脚本直接 `node server/launch.mjs`，无需 npm/构建/网络 | 干净目录、无 `node_modules`、断网下运行发布包；macOS 实测 `./start.command`；`tests/launcher` 含 Windows-only 实测用例（`cmd.exe /c start.bat`：缺 Node/18.x 桩/缺 dist/正常启动参数转发，由 CI `windows-latest` job 执行）；本机 macOS 无法执行 Windows 用例 |
| 启动后自动打开浏览器 | `launch.mjs` 用 OS 默认打开命令打开**实际地址**；`--no-open` 可关闭 | mock opener 记录打开 URL 与实际监听端口一致；`--no-open` 不调用 opener |
| 缺 Node（≥20）给出可操作提示 | `start.command`/`start.bat` 检查 `node` 存在与主版本 ≥20；缺失/过低显示中文提示（需 Node.js 20 LTS+、安装后重试或联系技术同事）并暂停；无内部堆栈 | PATH 去除 node 运行脚本断言提示与暂停文案；假 node（报告 18.x）触发版本提示；退出码非 0 |
| 端口占用自动顺延并展示实际地址 | `launch.mjs` 从期望端口（默认 4173）顺延，绑定 `127.0.0.1`，打印并打开实际 URL；提示已顺延 | 先占用 4173 再启动 → 断言实际端口 4174、输出含实际地址与顺延提示、浏览器打开 URL 为 4174 |
| 技术同事安装一次，业务用户直接打开固定地址 | `node server/launch.mjs --port 4173 --no-open`（或 `npm start -- --port 4173`）常驻；终端显示地址；同一台机器浏览器打开 | 启动后断言监听 `127.0.0.1`、输出 URL、未自动打开浏览器；README 写明测试方式 |
| 离线 | 发布包不含运行时外部依赖与网络请求 | 释放到干净目录断网启动 + AC12 离线流程 |

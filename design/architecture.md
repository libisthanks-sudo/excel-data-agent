# 系统架构设计（architecture.md）

## 1. 架构总览与约束

MVP-0 是一个**纯浏览器端单页应用**：构建产物为静态文件（HTML/JS/CSS/Worker chunk），由本机零依赖 Node 静态服务器绑定 `127.0.0.1` 提供访问。页面加载后，文件读取、Excel 解析、统计、洞察与渲染全部在浏览器内完成，**不存在上传接口、后端业务服务、数据库或任何外部网络调用**。

面向业务用户的启动路径：交付**预构建发布包**（`dist/` + `server/` + 一键启动脚本），双击 `start.command`（macOS）或 `start.bat`（Windows）即可，无需命令行、无需 `npm install`/构建；启动器检测 Node.js ≥20、端口被占用自动顺延、打开默认浏览器并显示实际地址；同时支持技术同事以固定端口 `--port <n> --no-open` 方式常驻启动，业务用户直接打开固定地址（PRD v0.6 启动体验）。

| 约束 | 架构响应 |
| --- | --- |
| 全程本机、断网可用（AC12） | 无后端、无外部资源；依赖全部构建期打包；静态服务器仅本机回环；生产 CSP `connect-src 'none'` 覆盖所有响应含 Worker 脚本（nfr.md §3.1） |
| 不持久化、刷新/关闭即清除（AC15） | 仅内存状态；禁用 localStorage/sessionStorage/IndexedDB/Cookie/Service Worker；静态门禁覆盖 Worker 作用域 |
| 非技术用户可用（PRD v0.6 启动体验） | 预构建发布包 + 双平台一键启动脚本；缺 Node 可操作提示；端口顺延与自动打开；固定地址测试模式（§7.3、ADR-006） |
| 20 MB 文件不卡死界面、90 s 可中止、不 OOM 崩溃 | 解析前护栏在 `XLSX.read` 前拦截解压膨胀/超大单元格文件；解析与分析在独立 Web Worker；主线程硬超时 `terminate()` Worker；峰值内存纳入验收（§3.1、nfr.md §2） |
| 结果可人工复核 | 核心算法纯函数、十进制运算与整数比、确定性排序与并列规则；重复列名以 Excel 列字母消歧；洞察文本由分析层生成 |

## 2. 系统组件与模块划分

```mermaid
flowchart TB
  subgraph Launch["启动层 server/ + 脚本"]
    L1["start.command（macOS）"]
    L2["start.bat（Windows）"]
    L3["launch.mjs：Node 检测/参数、端口顺延、自动打开浏览器、--port/--no-open"]
    L4["serve.mjs：127.0.0.1 静态资源 + CSP/安全头（含 Worker JS）"]
    L1 --> L3
    L2 --> L3
    L3 --> L4
  end

  subgraph Browser["浏览器（主线程）"]
    subgraph UI["UI 层 src/ui"]
      U1["FileUploader 上传入口"]
      U2["PhaseProgress 阶段反馈 + 大文件等待提示"]
      U3["OverviewPanel / SheetCard / ColumnTable 概览"]
      U4["InsightList 洞察展示"]
      U5["HeaderRowControl 表头行 1–10"]
      U6["ConfirmDialog / Toast 重置确认与清除提示"]
      U7["ErrorPanel 错误提示与重试"]
    end
    subgraph State["状态层 src/state"]
      S1["analysisReducer 单页状态机"]
      S2["analysisController 启动/重试/超时/取消"]
      S3["workerClient 协议封装"]
    end
    C1["core/types.ts 数据模型"]
    C2["core/errors.ts 错误码"]
    C3["copy/zh-CN.ts 用户文案"]
  end

  subgraph W["Web Worker src/worker/excel.worker.ts"]
    P1["pipeline/runPipeline 阶段编排 + timings"]
    G1["parse/guard 解析前护栏：魔数/加密/ZIP 或 OLE-BIFF 元数据估算"]
    PR1["parse/workbook SheetJS 读取（vendor xlsx）"]
    PR2["parse/sheet 表头/空行空列/合并表头/扫描范围"]
    PR3["parse/cells 单元格分类（空/数值/日期/文本）"]
    A1["analyze/infer 列类型与列统计"]
    A2["analyze/select 指标 M / 维度 D1,D2"]
    A3["analyze/insights 洞察规则引擎"]
    F1["format/numbers big.js + Ratio 格式化"]
    P1 --> G1 --> PR1 --> PR2 --> PR3 --> A1 --> A2 --> A3
    A1 --> F1
    A3 --> F1
  end

  UI --> State
  State --> C1
  S3 -->|"postMessage ANALYZE"| P1
  P1 -->|"PHASE / RESULT(timings) / ERROR"| S3
  State --> UI
  Browser -.->|"加载页面与静态资源（仅同源 GET）"| L4
```

### 2.1 模块职责与依赖方向

| 模块 | 路径（目标仓库） | 职责 | 依赖规则 |
| --- | --- | --- | --- |
| 启动脚本 | `start.command`、`start.bat` | 检查 Node.js 是否存在且主版本 ≥20，缺失/过低时展示可操作提示并暂停；转交 `server/launch.mjs` | 仅 shell/bat 内建命令 + node |
| 启动器 | `server/launch.mjs` | 解析 `--port`/`--no-open`；端口占用自动顺延；绑定 `127.0.0.1`；打印并打开实际 URL；零第三方依赖 | Node 内置模块 + `serve.mjs` |
| 静态服务器 | `server/serve.mjs` | 仅提供 `dist/` 静态资源与安全头（含 Worker 脚本响应带 CSP），只接受 GET/HEAD | Node 内置模块，零第三方依赖 |
| UI 组件 | `src/ui/` | 渲染上传、阶段（含大文件等待提示）、概览、洞察、错误、确认框；只读状态并发意图事件 | 依赖 `state` 与 `core/types`；不含业务算法 |
| 状态与控制器 | `src/state/` | 单页状态机、File 持有、runId 关联、90 s 超时、Worker 生命周期、重试与重置 | 可依赖 `core/types`、`core/errors`、`copy`；不依赖 UI |
| Worker 入口与编排 | `src/worker/excel.worker.ts`、`src/core/pipeline/` | 接收请求、执行阶段并上报 `PHASE`、收集 `timings`、异常映射 `ERROR`、返回 `RESULT` | 不访问 DOM |
| 解析层 | `src/core/parse/` | 解析前护栏（魔数/加密/解压体积/单元格估算）、SheetJS 读取、表头/空行/空列/合并表头处理、单元格分类 | 可依赖 SheetJS、`fflate`（流式 ZIP 元数据）、`errors`；不依赖分析层 |
| 分析层 | `src/core/analyze/` | 列类型推断、数值/文本统计、M/D 选择、洞察生成、显示名消歧 | **纯函数**，仅依赖 `core/types`、`format`；无浏览器 API |
| 格式化 | `src/core/format/numbers.ts` | 十进制运算、`ROUND_HALF_UP`、千分位、`Ratio` 百分比、计数格式化 | 纯函数，依赖 `big.js` |
| 文案 | `src/copy/zh-CN.ts` | 所有用户可见文案（阶段、等待提示、警示、错误、提示、清除确认） | 纯常量 |
| 测试/脚本 | `scripts/`、`tests/` | 夹具生成、CPU 单核基准、big.js 微基准、依赖完整性校验、发布包打包、E2E/性能/隐私测试 | — |
| 交付文档 | `design/` | 本套 SDD（含 `golden-cases.md`） | — |

**原则**：解析/分析/格式化不依赖 React 或 DOM，可在 Vitest（Node）中直接单测；Worker 只做 I/O 与编排；UI 不做计算，确保展示与黄金样例可验证。

## 3. 主流程与数据流

```mermaid
sequenceDiagram
  actor User as 用户
  participant UI as 主线程 UI/Controller
  participant W as Web Worker
  participant P as Pipeline/Guard/Parse/Analyze
  participant S as 本机静态服务器

  User->>UI: 选择/拖入文件
  UI->>UI: 校验扩展名(.xlsx/.xls)、size>0、size ≤ 20 MiB
  alt 校验失败
    UI-->>User: 错误提示与下一步指引（不进入处理）
  else 校验通过
    UI->>UI: 保存 File（内存）、启动 90s 计时器、state=processing
    UI->>W: ANALYZE {runId, file, options:{headerRow:1}}
    W->>P: PHASE read start
    P->>P: arrayBuffer()（timings.arrayBufferMs）→ 魔数/加密检测 → 解析前护栏（流式实际解压字节/单元格估算，超限即 ERROR；guardMs）
    P->>P: SheetJS 读取工作簿（timings.xlsxReadMs）
    P->>W: PHASE read end
    loop 每个 Sheet（i=1..y）
      W->>P: PHASE parse_sheet(i/y) start
      P->>P: 表头行解析、扫描范围/空行空列、单元格分类、类型推断、数值/文本统计、警告
      W-->>UI: PHASE parse_sheet(i/y) end（每个 Sheet 后释放原始格网引用）
    end
    W->>P: PHASE overview start → 组装各 Sheet 概览 → PHASE overview end
    W->>P: PHASE insights start → 选 M/D、洞察生成、显示名消歧 → PHASE insights end
    alt 成功且未超时
      W->>UI: RESULT {runId, analysis, elapsedMs, timings}
      UI->>UI: 清除计时器、terminate Worker、state=result、渲染概览与洞察
    else 任意阶段抛错（含解析前护栏超限）
      W->>UI: ERROR {runId, code, message}
      UI->>UI: 清除计时器、terminate、丢弃结果、state=error（保留 File 可重试，按错误码）
    end
  end
  Note over UI: 主线程 90s 未收到 RESULT/ERROR → terminate Worker、丢弃中间消息、state=error(TIMEOUT)、保留 File
```

### 3.1 上传与文件校验（含解析前护栏）

1. **主线程快速校验**（不启动 Worker）：
   - 单个文件；扩展名（大小写不敏感）为 `.xlsx` 或 `.xls`，否则 `UNSUPPORTED_FILE_TYPE`；
   - `file.size === 0` → `CORRUPT_FILE`（空文件不是有效 Excel，明确指出并重新选择）；
   - `file.size > 20 * 1024 * 1024`（A1 默认 20 MiB，常量 `MAX_FILE_BYTES`）→ `FILE_TOO_LARGE`。
2. **Worker 内解析前护栏（`src/core/parse/guard.ts`，必须在 `XLSX.read` 之前完成）**：
   - `arrayBuffer()` 后检查魔数：ZIP `PK\x03\x04` 或 OLE CFB `D0 CF 11 E0 A1 B1 1A E1`；否则 `UNSUPPORTED_FILE_TYPE` / `CORRUPT_FILE`。
   - **加密检测**：OLE 容器识别 `EncryptedPackage` / `EncryptionInfo` 等加密标记，或 SheetJS 抛出的已知加密错误签名 → `ENCRYPTED_FILE`。
   - **xlsx 估算**（不完整解压整个工作簿）：
     - 用 `fflate` 读取 ZIP 中央目录，累加所有条目的未压缩大小 → `decompressedBytes`；超过 `MAX_DECOMPRESSED_BYTES`（初值 200 MB）→ `FILE_TOO_COMPLEX`；
     - 对 `xl/worksheets/sheet*.xml` 流式解压：先尝试读取开头的 `<dimension ref="...">` 计算行列范围估算单元格数；若无 `<dimension>` 或不可靠，则流式计数 `<c` 起始标签并在超过上限时立即停止；估算 `estimatedCells > MAX_ESTIMATED_CELLS`（初值 6,000,000）→ `FILE_TOO_COMPLEX`。流式读取仅保留小块缓冲，不把整份 XML 解压到内存。
   - **xls 校验（P2-7 简化）**：解析 OLE CFB 头/目录链完整性，检测 `EncryptedPackage`/`EncryptionInfo` 加密标记 → `ENCRYPTED_FILE`；定位 `Workbook`/`Book` 流，校验流大小 ≤ 文件大小与解压上限（超限 → `FILE_TOO_COMPLEX`）；不做 BIFF 记录扫描，单元格数依赖解析后兜底断言。OLE 结构损坏 → `CORRUPT_FILE`。
   - **解析后兜底断言**：实际解析得到的工作表总单元格数若仍超过 `MAX_ESTIMATED_CELLS` → `FILE_TOO_COMPLEX`（正常情况下解析前已拦截）。
   - 阈值（A9）定义为集中常量并在 T7 用真实行列规模的 18–20 MB 夹具实测峰值内存后校准，记录于 `tests/perf/report.json` 与 nfr.md §2.5；标准是「合法 20 MB 销售表不误杀、超限/畸形文件不触发 OOM」。
3. 通过护栏后进入 `read` 阶段读取工作簿；工作簿 0 个 Sheet → `EMPTY_WORKBOOK`。每个 Sheet 提取后仅保留列级统计与行级 D/M 所需的最小值，**解析完成后释放 SheetJS 工作表引用与原始格网**，控制内存峰值。
4. 单位/边界测试必须用 spy 断言：护栏超限时 **`XLSX.read` 未被调用**（ADR-005）。

### 3.2 阶段反馈（与 PRD 一致）

阶段与顺序固定：`read（读取文件）` → `parse_sheet（解析 Sheet i/y）` × Sheet 数 → `overview（生成概览）` → `insights（生成洞察）`。每个阶段开始/结束各发一条 `PHASE` 事件，UI 以步骤列表展示「等待 / 进行中 / 已完成 / 失败」。`parse_sheet` 附带 `sheetIndex`、`sheetCount`、`sheetName`。超时或错误后 UI 显示错误态，不展示任何部分概览/洞察。

**大文件等待说明（P2-7）**：SheetJS `XLSX.read` 为一次性同步解析整本工作簿，`read` 阶段无法在库内部再细分进度；因此：
- `read` 阶段期间持续显示「读取文件」进行中状态；UI 在阶段区补充等待提示文案：「文件越大处理时间越长，请耐心等待（最长等待 90 秒）；若超时可重试或拆分文件」。
- `read` 阶段内部在开发/性能报告中拆分为 `arrayBufferMs`、`guardMs`、`xlsxReadMs` 分别计量（P2-4）；`parse_sheet` 等后续统计阶段按 Sheet 上报进度并让出事件循环。

**Worker chunk 预加载（评审 P2-2）**：`src/main.tsx` 在页面加载时调用 `preloadWorker()` 创建一个空闲 Worker（不发送消息），Vite 随页面加载立即请求同源 Worker chunk；首次分析取用该空闲 Worker，之后每次运行仍创建新 Worker 并在结束/失败/超时/重置时 `terminate()`。这样「页面加载完成后切换离线」的 AC12 验证无需任何离线后的网络请求，同时保持每次运行独立 Worker 的内存清理语义。

### 3.3 表头行重新解析

结果页提供表头行下拉（1–10）与「重新解析」按钮；当前值默认 1（每个 Sheet 展示实际生效的表头行号）。触发后：
- 终止旧 Worker（如有），以同一内存中的 `File` 和新的 `headerRow` 启动新的 `runId` 与 90 s 计时器；
- 重新走完整管线（阶段列表重置）；
- 失败/超时同样进入错误态并保留文件；成功后用新解析结果完整替换旧结果（不残留旧 Sheet 数据）。
- 新表头行大于 Sheet 实际行数时，该 Sheet 判定 `no_data`（不报错）。

### 3.4 重新开始 / 上传新文件（清除）

任意状态（处理中、结果、错误）均显示「重新开始 / 上传新文件」入口：
1. 若当前存在已加载文件或结果/处理中，先弹确认框：「将清除当前数据，是否继续？」（确认 / 取消）；
2. 确认后：`terminate()` Worker、清除 90 s 计时器、作废当前 `runId`、清空主线程中的 File、结果、错误与进度状态，回到空白初始态，并显示「已清除 / 已重新开始」确认提示（Toast），随后可重新选择文件；
3. 取消则保持原状；处理中取消不影响当前处理。

**刷新/关闭页面**：不使用任何持久化 API，页面重载后所有内存状态消失，直接呈现空白初始页（AC15）。

## 4. 并发、超时与取消模型

| 机制 | 设计 |
| --- | --- |
| 单任务串行 | 主线程同时只允许一个活跃 `runId`；新运行（重解析/重试/重新上传）前先终止旧 Worker，旧消息按 `runId` 丢弃 |
| Worker 生命周期 | 每次处理运行创建**新 Worker**，结束（成功/失败/超时/取消）立即 `terminate()`；不做 Worker 复用，避免残留状态与内存泄漏 |
| 硬超时 | `TIMEOUT_MS = 90_000`，从主线程派发 `ANALYZE`（用户确认文件后）开始计时；收到当前 `runId` 的 `RESULT` 或 `ERROR` 时清除计时器。超时后 `terminate()` Worker，丢弃其后续任何消息，显示 `TIMEOUT` 错误与重试入口，保留 File 对象（重试无需重新选择，AC10/AC14）。**90 s 仅为中止阈值，不是 SLA 余量或性能目标** |
| 失败处理 | Worker 内异常（含解析前护栏超限）在管线边界统一映射为 `ERROR{code}`；Worker `onerror` / `onmessageerror` / 意外退出映射 `WORKER_FAILED`；任何失败均不展示部分结果 |
| OOM 防护 | 解析前护栏限制解压体积与估算单元格数；逐 Sheet 提取后释放原始引用；性能验收监控 JS 堆峰值与浏览器 RSS 峰值、断言无崩溃（nfr.md §2.5） |
| 重试 | 使用保留的同一 `File` 重新发起 `ANALYZE`（新 runId、新 Worker、重置计时器与阶段列表）；不触发文件选择器 |
| 手动重置 | 任意时点可触发；确认后如 §3.4 清理 |

**为什么超时在主线程而不是 Worker 内**：Worker 一旦卡在同步解析（SheetJS 解析为同步 CPU 密集操作），自身定时器无法可靠打断；主线程定时器 + `terminate()` 是唯一可靠的中止手段。Worker 内在 Sheet 之间让出事件循环（`await yieldToEventLoop()`），确保 `parse_sheet` 与后续阶段事件及时送达。

## 5. 单页 UI 结构与状态机

```mermaid
stateDiagram-v2
  [*] --> idle: 首次打开 / 刷新 / 清除
  idle --> processing: 选择合法文件(扩展名+大小)
  idle --> error: 文件校验失败(类型/超限/0字节)
  processing --> result: RESULT(当前 runId)
  processing --> error: ERROR / WORKER_FAILED / TIMEOUT(90s)
  processing --> idle: 重新开始确认
  processing --> processing: 重新开始取消(无变化)
  result --> processing: 修改表头行重新解析
  result --> idle: 重新开始确认
  result --> processing: 上传新文件确认并选择
  error --> processing: 重试(保留 File，无需重选)
  error --> processing: 修改表头行重新解析(可重试错误)
  error --> idle: 重新开始确认
  error --> processing: 上传新文件确认并选择
```

- **idle**：空白初始页，仅上传入口与简要说明（未识别到文件/结果时无残留）。
- **processing**：文件名、阶段步骤列表（含大文件等待提示）、重新开始/上传新文件入口（带确认）。
- **result**：顶部文件信息 + 全局操作（重新开始/上传新文件）；每个 Sheet 独立区块：Sheet 名称、识别到的表头行、行数/列数、跳过空行数/无列名空列数、列概览表（列显示名、类型、缺失数与占比、参与统计行数、数值统计或 Top3、空列/占位标记）、数据质量警示区、洞察区；表头行选择控件（1–10）与重新解析按钮。
- **error**：错误标题、用户可理解的说明与下一步指引、重试按钮（可重试错误）、重新开始/上传新文件入口；上传前校验错误（类型/大小/0 字节）与无法重试的解析错误不保留 File，仅提供重新上传。

### 5.1 概览展示字段（每 Sheet）

- Sheet 名、生效表头行（1-based）、数据行数（有效行，排除完全空行）、列数（含命名空列）、跳过空行数、已跳过 `N` 列无列名空列、是否「无数据」。
- `no_data` Sheet：仅展示 Sheet 名与「无数据」提示，不展示列概览表、不显示「空列」标记、不计算缺失率（data-model.md §3.3-7）。
- 列概览：列显示名（同 Sheet 内重复列名按 `{列名}（{列字母}列）` 消歧，见 data-model.md §4.5）、推断类型（文本/数值/日期/空列）、缺失值数量与占比（ratio 经 `formatRatioPercent`）、数值列参与统计行数；数值列显示总和/均值/最小/最大（2 位小数 + 千分位），文本列显示常见取值 Top 3 与占比（1 位小数）；命名空列标注「空列」。
- 警示区（始终展示，不占洞察名额）：`疑似表头识别异常`（含触发条件与实际表头行）、`检测到多级合并表头，本期不支持`（若有）、`数值列混入非数值`（列名、数量、示例≤3）、`空值占比超过 30%`（列名与占比）、占位列提示（若有）。

### 5.2 洞察区展示

- 每个 Sheet 独立展示：有指标列时展示 1–3 条（洞察 1/2/3 顺序）；无指标列但有 D1 时展示 1 条类别分布；无指标列且无候选维度列时展示固定文案「未识别到可汇总的数值指标或可分组维度，仅展示概览」；无数据 Sheet 展示「无数据」且不展示洞察区内容。
- 每条洞察文本由分析层按 PRD 模板生成并原样渲染，列名使用与概览一致的列显示名，避免 UI 二次拼接导致口径漂移；重复列名场景用户可凭列字母区分来源列。

## 6. 隐私与数据流边界

- **文件数据**：仅在浏览器进程内存中流转（主线程持有 `File` 引用 → 结构化克隆给 Worker → Worker 内 `arrayBuffer()` → 护栏/SheetJS 解析到内存对象 → 分析 → 结果对象回传主线程）。不经过 HTTP、不落盘、不写入任何浏览器存储 API、不发送到外部服务或模型。
- **网络边界**：页面只向 `127.0.0.1` 静态服务器请求 HTML/JS/CSS/Worker 资源；生产 CSP 设 `connect-src 'none'`，**对包括 Worker 脚本在内的所有静态响应生效**；无字体/CDN/埋点/外部图片。
- **静态门禁**：源码（含 Worker）禁止出现存储/网络 API 调用（`localStorage`、`sessionStorage`、`indexedDB`、`caches`、`document.cookie`、`fetch`、`XMLHttpRequest`、`WebSocket`、`EventSource`、`sendBeacon`、`importScripts`、远程动态 `import()`），由 ESLint 规则 + 源码扫描单测双重把关（nfr.md §3.1）。
- **清除语义**：重新开始/上传新文件确认后，取消计时器、终止 Worker、丢弃 File 与结果引用、清空 UI；页面刷新或关闭时浏览器回收全部内存。GC 时机由浏览器决定，本设计不声称即时物理擦除内存，但保证不写入任何持久化介质；验收以「静态/运行时零持久化 API 调用 + 刷新后空白初始页」为准（AC15）。
- **文件来源不可信**：所有解析在 Worker 中隔离运行；解析前护栏先于 `XLSX.read` 拦截异常膨胀文件；不执行 Excel 宏/公式求值（只读缓存值）；依赖锁定并校验完整性（nfr.md §3.2）。

## 7. 代码交付结构与空仓库处理

### 7.1 目标仓库目录结构

```text
excel-data-agent/
├── design/                      # 本套 SDD（summary/architecture/api/data-model/nfr/test-strategy/tasks/golden-cases/adr）
├── .github/
│   └── workflows/ci.yml         # CI：typecheck/lint/隐私静态门禁/单测/构建/E2E/依赖完整性校验
├── .gitignore
├── index.html                   # Vite 入口
├── package.json                 # 脚本：dev / build / start / serve / release / test / test:e2e / test:perf / typecheck / lint / verify:deps
├── package-lock.json            # 锁定依赖（SheetJS 指向 vendor/ 本地 tarball）
├── tsconfig.json
├── vite.config.ts
├── playwright.config.ts
├── vitest.config.ts
├── start.command                # macOS 一键启动脚本（检测 Node ≥20 → server/launch.mjs）
├── start.bat                    # Windows 一键启动脚本（同上）
├── 启动说明.txt                 # 面向业务用户的简明启动/故障说明（随发布包）
├── README.md                    # 环境、开发/构建/启动、固定地址模式、离线说明、限制、验收对照
├── server/
│   ├── serve.mjs                # 零依赖 loopback 静态服务器（含 CSP/安全头，覆盖 Worker JS）
│   └── launch.mjs               # 零依赖启动器：Node 版本校验兜底、端口顺延、自动打开浏览器、--port/--no-open
├── vendor/
│   ├── xlsx-<version>.tgz       # 官方分发的 SheetJS（≥0.20.2）固定版本归档
│   └── README.md                # 来源 URL、版本、获取日期、SHA-256、许可证（Apache-2.0）
├── src/
│   ├── main.tsx
│   ├── app/App.tsx
│   ├── ui/                      # FileUploader / PhaseProgress / OverviewPanel / InsightList / HeaderRowControl / ErrorPanel / ConfirmDialog / Toast
│   ├── state/                   # analysisReducer / analysisController / workerClient
│   ├── core/
│   │   ├── types.ts / errors.ts
│   │   ├── format/numbers.ts
│   │   ├── parse/               # guard.ts / sniff.ts / workbook.ts / cells.ts / sheet.ts
│   │   ├── analyze/             # infer.ts / stats.ts / select.ts / insights.ts / analyzeWorkbook.ts
│   │   └── pipeline/            # protocol.ts / runPipeline.ts
│   ├── worker/excel.worker.ts
│   └── copy/zh-CN.ts
├── scripts/
│   ├── gen-fixtures.mjs         # 生成 AC 样例、真实行列性能样例与手算黄金样例夹具
│   ├── cpu-bench.mjs            # 单核基准（写入 report.json）
│   ├── bench-numeric.mjs        # big.js 1M 数值单元格微基准（T7 前置门禁）
│   ├── verify-deps.mjs          # 校验 vendor/ SheetJS 版本与 SHA-256、LICENSE
│   ├── package-release.mjs      # 组装预构建发布包 release/excel-data-agent/
│   └── perf-bench.mjs           # Playwright 性能/内存基准脚本
└── tests/
    ├── unit/                    # Vitest：解析/护栏/推断/选择/洞察/格式化/静态隐私门禁
    ├── component/               # Testing Library：状态机与页面组件
    ├── e2e/                     # Playwright：AC 全流程、离线/隐私/重置/超时
    ├── perf/                    # 性能阈值/内存用例（参考环境执行，输出 report.json）
    ├── launcher/                # 启动脚本/启动器行为测试（端口顺延、--no-open、缺 Node 提示）
    └── fixtures/                # 提交的小体积样例 + 期望 JSON；大文件由脚本生成到临时目录
```

### 7.2 空仓库初始化与交付流程（详见 ADR-004）

当前远端 `https://github.com/libisthanks-sudo/excel-data-agent` 无可用分支（bare cache 无 refs，`multica repo checkout` 失败），疑似空仓库。实现阶段按以下顺序处理：

1. **权限预检（T0 第一步）**：在干净目录 `git clone` 仓库（不使用/不手动删除共享 bare cache 目录）；确认本地 git 凭据可推送（如检查 credential helper / 尝试空仓库首提交 push）。若无法推送，立即同步 PM/owner，不创建无意义分支。
2. **建库**：若为空仓库，`git checkout -b main`，写入 T0 骨架（`README.md`、`design/`、`package.json`、`vendor/`、启动脚本、`server/`、`src/` 占位、CI 配置、`.gitignore`），首次提交并 `git push -u origin main`。
3. **后续开发**：按 `tasks.md` 从 `main` 建特性分支（如 `feat/parse-core`、`feat/insights`、`feat/ui-pipeline`），每任务一个 PR 合入 `main`；每次合入需通过 lint/类型检查/隐私静态门禁/单测/E2E。
4. **权限受限兜底**：不阻塞逻辑开发；在本地分支完成并通过全部测试，通过 `multica issue comment add --attachment` 交付源码压缩包与 `release` 发布包，待权限恢复后补推，不阻塞逻辑开发与验收。
5. **运行交付**：`npm run release` 生成 `release/excel-data-agent/`（含 `dist/`、`server/`、`start.command`、`start.bat`、`启动说明.txt`、第三方许可声明），离线拷贝给业务用户双击脚本运行（仅需 Node.js ≥20，无需 `npm install`/构建/网络）。

### 7.3 启动体验与发布包（PRD v0.6；详见 ADR-006、api.md §1.3）

| 场景 | 行为 |
| --- | --- |
| 业务用户（macOS/Windows） | 解压发布包 → 双击 `start.command` / `start.bat` → 脚本检查 Node.js 是否存在且 ≥20（缺失/过低时显示可操作中文提示并暂停，等待用户确认）→ 启动 `server/launch.mjs` → 自动打开默认浏览器到实际地址；终端/窗口保持显示实际 URL |
| 端口占用 | 默认从 `4173` 开始尝试；被占用则自动顺延（+1 至 +50，仍占用则由系统分配临时端口），绑定 `127.0.0.1`，打印并打开实际地址（提示已顺延） |
| 技术同事安装一次，业务用户直接打开固定地址（用户测试方式） | 技术同事运行 `node server/launch.mjs --port 4173 --no-open`（或 `npm start -- --port 4173`）常驻；终端显示实际 URL；业务用户在同一台机器浏览器直接打开该固定地址；不自动弹浏览器 |
| 离线 | 发布包预构建、无外部依赖安装；构建完成后运行全程离线（页面不请求任何外部地址） |
| 固定端口被其他程序占用 | 启动器仍按规则顺延并明确打印实际地址；技术同事以实际地址为准或先释放端口 |

**边界说明**：启动器与静态服务器始终只绑定 `127.0.0.1`（不开放局域网/公网）；固定地址测试模式面向同一台机器上的浏览器访问（A12）。

## 8. 运行环境要求

| 项 | 业务用户（发布包） | 开发/测试（源码） |
| --- | --- | --- |
| Node.js | **仅需 Node.js ≥20 LTS**（用于本机静态服务与启动器；不处理用户文件、无需 npm install） | Node.js ≥20 LTS + npm |
| 浏览器 | 桌面版最新两个大版本的 Chrome / Edge / Safari / Firefox；验收以 Chromium 最新版为准 | 同左 + Playwright 浏览器 |
| 操作系统 | macOS / Windows / Linux（首次启动脚本交付 macOS `start.command` 与 Windows `start.bat`） | 同左 + CI（Linux；Windows job 验证 `start.bat` 逻辑） |
| 网络 | 完全离线可用（发布包已含 `dist/` 与全部依赖） | `npm ci` 需一次性获取 npm 依赖；SheetJS 由仓库 `vendor/` 提供 |
| 硬件（性能验收参考环境） | 基线：Apple M1 级（8 核 CPU / 16 GB 内存）macOS + Chrome 最新稳定版；实际测试机 CPU/内存型号、核数、单核基准分记入 `report.json`（nfr.md §2.2） | 同左 |

## 9. 失败模式、降级与回滚

| 失败模式 | 行为 |
| --- | --- |
| 缺 Node.js / 版本过低 | 启动脚本展示可操作中文提示（需 Node.js ≥20，安装方式/联系技术同事）并暂停，不启动服务 |
| 端口占用 | 自动顺延并展示实际地址，不报错退出 |
| 非 Excel / 0 字节 / 损坏 / 加密 / 超 20 MB / 空工作簿 / 超护栏文件 | 明确错误码与下一步指引，不进入或终止处理，不展示任何分析结果 |
| 解析过程中异常 | Worker 捕获映射错误码，主线程显示错误 + 重试（按错误码保留或要求重选文件），不展示部分结果 |
| 90 s 超时 | 主线程硬中止 Worker，显示超时错误 + 重试 + 建议拆分文件；保留文件可重试 |
| Worker 崩溃 / OOM | 解析前护栏降低 OOM 概率；Worker 崩溃映射 `WORKER_FAILED`，显示错误 + 重试；性能测试将崩溃/内存超护栏视为失败 |
| 性能不达标 | ≤45 s 正常；45–60 s 满足 SLA 但必须进入优化路径并记录；>60 s 必须暂停并同步 PM 决策（不得用 90 s 超时兜底）；优化手段见 nfr.md §2.4 |
| 释放/回滚 | 无服务端与持久化数据，回滚即回退静态发布包版本；用户可随时确认清除会话；开发可回退 git 提交/发布包版本 |

# 接口契约（api.md）

> MVP-0 **没有对外 HTTP API、没有后端业务接口**。本文件定义：① 本机静态服务器与启动器契约；② 主线程 ↔ Worker 协议；③ 错误码与用户文案；④ 核心纯函数模块接口；⑤ UI 交互/状态契约；⑥ 数值格式契约。所有接口均为内部契约，变更须同步 `design/data-model.md` 与测试。

## 1. 本机静态服务器与启动路径

### 1.1 静态服务器（`server/serve.mjs`）

仅提供构建产物 `dist/` 的静态资源，**不接收上传、不解析文件、无状态**。

| 方法 | 路径 | 响应 | 说明 |
| --- | --- | --- | --- |
| GET / HEAD | `/`、`/index.html` | 200 `text/html; charset=utf-8` | SPA 入口；`Cache-Control: no-store` |
| GET / HEAD | `/assets/*`、`/worker-*.js` 等构建产物 | 200，按扩展名 `Content-Type` | 仅限 `dist/` 内真实存在的文件；带内容哈希的资源可设置 `immutable` 长缓存（缓存的是应用代码，不含用户数据）；**JS（含 Worker 脚本）响应同样带完整安全头与 CSP** |
| GET / HEAD | 其他路径 | 404 | 单页无前端路由，不做任意路径回退；拒绝目录遍历（规范化路径必须位于 `dist/` 内） |
| 其他方法 | `*` | 405 | 不接受 POST/PUT 等 |

**绑定**：仅监听 `127.0.0.1`（IPv4 回环）；禁止绑定 `0.0.0.0`/外网接口。默认端口 `4173`（启动器负责顺延）。

**必带响应头（所有响应，包括 Worker JS）**：
```text
Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'none'; worker-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'
X-Content-Type-Options: nosniff
Referrer-Policy: no-referrer
X-Frame-Options: DENY
```
- 生产构建禁止内联脚本/内联样式（Vite `modulePreload.polyfill=false`，构建产物无内联脚本/样式，验收以浏览器无 CSP 违规为准）。
- **Worker chunk 预加载（评审 P2-2 方案①）**：`main.tsx` 在页面加载时创建并保活一个空闲 Worker（`preloadWorker()`），Vite 随即请求同源 Worker chunk；首次运行取用该 Worker，之后每次运行仍新建独立 Worker 并在结束/失败/超时/重置时 `terminate()`。因此「页面加载完成后切换离线」的 AC12 流程中 Worker 脚本已加载，不依赖离线后的新网络请求。
- `connect-src 'none'` 阻断一切 `fetch`/XHR/WebSocket/EventSource/`sendBeacon`/字体外链；E2E 显式断言 Worker 脚本响应头包含该 CSP，并通过 `context.route` 确认 Worker 无网络请求。

### 1.2 启动器（`server/launch.mjs`，零第三方依赖）

| 参数 | 默认 | 语义 |
| --- | --- | --- |
| `--port <n>` | `4173` | 期望起始端口（0–65535）：**`0` 合法，表示直接由系统分配可用端口**（评审 P2-3）；`1–65535` 被占用时自动顺延（`n+1`…`n+50`），仍占用则由系统分配可用端口；非法值（非整数/超范围）回退默认 `4173` 并打印提示 |
| `--no-open` | 关 | 不自动打开浏览器（固定地址/服务模式与自动化测试使用） |
| `PORT`（环境变量，可选） | — | 未传 `--port` 时的起始端口；非法值回退 4173 |
| 其他参数 | — | 忽略并打印用法提示 |

**行为**：
1. 绑定 `127.0.0.1`（始终回环；不提供对外监听参数），监听成功后立即打印实际地址：`在浏览器中打开: http://127.0.0.1:{actualPort}`；若发生端口顺延，额外打印 `端口 {preferred} 已被占用，已改用 {actualPort}`。
2. 未传 `--no-open` 时，自动用操作系统默认浏览器打开实际地址：macOS `open <url>`、Windows `cmd /c start "" <url>`、Linux `xdg-open <url>`（异步、失败不影响服务，终端仍显示 URL）。
3. 打印 `按 Ctrl+C 停止服务`；收到 SIGINT/SIGTERM 优雅关闭服务器。
4. 不访问网络、不写文件、不读取用户数据；仅提供 `dist/` 静态资源。
5. 可编程导出 `startServer({ distDir, preferredPort, host='127.0.0.1' }) → Promise<{ port, close }>` 供测试使用（与 CLI 行为一致）。

### 1.3 一键启动脚本（`start.command` / `start.bat`）与发布包

| 平台 | 脚本 | 行为 |
| --- | --- | --- |
| macOS | `start.command`（可执行位） | `cd` 到脚本所在目录；检查 `node` 存在且主版本 ≥20；缺失/过低 → 中文可操作提示（说明需 Node.js 20 LTS 或更高，可安装后重试或联系技术同事）并等待用户确认（macOS 可用 `osascript` 弹窗，失败时终端 `read`）；通过则 `exec node server/launch.mjs "$@"` |
| Windows | `start.bat`（UTF-8 `chcp 65001`） | 同上：`where node` 与 `node -p "process.versions.node.split('.')[0]"` 检查 ≥20；失败显示中文提示并 `pause`；通过则 `node server\launch.mjs %*` |
| 通用（开发/技术同事） | `npm start -- --port 4173` | 等价 `node server/launch.mjs --no-open --port 4173`（`npm start` 默认带 `--no-open`；业务用户使用一键脚本自动打开浏览器），适用于「技术同事安装一次，业务用户直接打开固定地址」 |

- **发布包**（`npm run release` 生成 `release/excel-data-agent/`）：包含预构建 `dist/`、`server/serve.mjs`、`server/launch.mjs`、`start.command`、`start.bat`、`启动说明.txt`、`THIRD_PARTY_NOTICES.md`（含 SheetJS LICENSE）。业务用户解压后直接双击脚本，**无需 npm / 构建 / 网络**，仅需 Node.js ≥20。
- **缺少 `dist/` 时**（在源码仓库直接双击但尚未构建）：脚本提示「未找到构建产物，请使用发布包，或在开发机运行 npm ci && npm run build」并暂停。
- 启动脚本输出仅面向用户，不展示内部堆栈；脚本退出码非 0 表示启动失败。

## 2. Worker 通信协议（`src/core/pipeline/protocol.ts`）

主线程每次处理创建独立 Worker（`new Worker(new URL('../worker/excel.worker.ts', import.meta.url), { type: 'module' })`），使用标准 `postMessage`（结构化克隆）；**不传输 Transferable**，避免主线程保留的 File 被 detach 影响重试。

### 2.1 请求（主线程 → Worker）

```ts
interface AnalyzeRequest {
  type: 'ANALYZE';
  runId: string;                 // 每次运行唯一（crypto.randomUUID()）
  file: File;                    // 结构化克隆；Worker 内 await file.arrayBuffer() 读取，不改动主线程文件
  options: {
    headerRow: number;           // 1..10，整数；主线程保证范围合法
  };
}
```

### 2.2 事件（Worker → 主线程）

```ts
type WorkerEvent =
  | {
      runId: string;
      type: 'PHASE';
      phase: 'read' | 'parse_sheet' | 'overview' | 'insights';
      status: 'start' | 'end';
      sheetIndex?: number;       // parse_sheet 时 0-based
      sheetCount?: number;       // parse_sheet 时总 Sheet 数
      sheetName?: string;        // parse_sheet 时
    }
  | {
      runId: string;
      type: 'RESULT';
      analysis: WorkbookAnalysis;
      elapsedMs: number;         // Worker 内管线总耗时（不含文件选择前的时间）
      timings: {                 // 阶段耗时拆分（ms），用于性能报告与开发诊断，不展示在 UI
        arrayBufferMs: number;   // File.arrayBuffer() 读取字节（评审 P2-4 单列，避免与 guard/read 重复或遗漏）
        guardMs: number;         // 魔数/加密/解析前护栏（ZIP/OLE 元数据与估算、实际解压字节累计）
        xlsxReadMs: number;      // SheetJS XLSX.read（不含 arrayBuffer 与 guard）
        parseSheetsMs: number;   // 各 Sheet 提取/分类/类型/统计（累计）
        overviewMs: number;      // 概览组装
        insightsMs: number;      // M/D 选择与洞察生成
      };
    }
  | {
      runId: string;
      type: 'ERROR';
      error: SerializedError;    // { code, message, detail? }
    };
```

**事件顺序保证**：
1. `PHASE read start` → `PHASE read end`（`read` 为 SheetJS 同步整体解析，期间不再细分 `PHASE`；包含 `guardMs + xlsxReadMs`）
2. 对每个 Sheet 顺序：`PHASE parse_sheet start {sheetIndex, sheetCount, sheetName}` → `PHASE parse_sheet end {...}`
3. `PHASE overview start` → `PHASE overview end`
4. `PHASE insights start` → `PHASE insights end`
5. 最后恰好一条 `RESULT` 或 `ERROR`（仅当未超时/未被取消）。

**约束**：主线程仅处理 `runId === activeRunId` 的消息；不匹配的一律丢弃。Worker 内每个 Sheet 解析后让出事件循环一次（`await yieldToEventLoop()`），保证阶段事件及时投递与可取消性。多 Sheet 解析中途失败时直接发 `ERROR`，不发送已完成 Sheet 的部分结果（PRD：不展示部分解析结果）。

### 2.3 主线程超时与取消

| 触发 | 主线程动作 | UI 结果 |
| --- | --- | --- |
| 派发 `ANALYZE` 后超过 `TIMEOUT_MS = 90_000` 未收到当前 `runId` 的 `RESULT`/`ERROR` | 置 `terminated`、`worker.terminate()`、清计时器、作废旧 `runId`、保留 `File` | `state = error`，`code = TIMEOUT`，提供「重试」（直接复用 File）与「重新开始/上传新文件」 |
| Worker `onerror` / `onmessageerror` / 异常退出 | 同上清理 | `state = error`，`code = WORKER_FAILED` |
| 收到 `ERROR`（含解析前护栏超限） | 清计时器、`terminate()` Worker、按错误码保留或清空 `File` | `state = error`，展示对应文案与下一步；可重试错误提供重试 |
| 重新开始确认 / 上传新文件确认 | 清计时器、`terminate()` Worker、清空所有状态（含 File 引用） | `state = idle` + Toast「已清除 / 已重新开始」 |
| 表头行重新解析 | 终止旧 Worker、`headerRow = 新值`、新 `runId` 重新派发 | `state = processing`（阶段重置）→ 成功替换 / 失败 error |

## 3. 错误码与用户文案（`src/copy/zh-CN.ts`）

所有用户可见错误均包含「发生了什么 + 下一步指引」，不展示内部堆栈/文件内容。

| 错误码 | 触发条件 | 用户文案（示例，最终以 copy 文件为准） | 可重试 | 保留 File |
| --- | --- | --- | --- | --- |
| `UNSUPPORTED_FILE_TYPE` | 扩展名非 `.xlsx`/`.xls`（主线程），或魔数非 ZIP/OLE（Worker） | 请上传未加密的 .xlsx 或 .xls 文件，大小不超过 20 MB。 | 否（需重新选择） | 否 |
| `FILE_TOO_LARGE` | `file.size > 20 × 1024 × 1024`（主线程，AC9） | 文件超过 20 MB 上限，请拆分文件后重新上传。 | 否 | 否 |
| `ENCRYPTED_FILE` | 检测为加密工作簿（AC7） | 该文件已加密，无法解析。请上传未加密的 .xlsx 或 .xls 文件，大小不超过 20 MB。 | 否 | 否 |
| `CORRUPT_FILE` | `file.size === 0`（主线程）；空/损坏结构、护栏元数据解析失败、**护栏流式解压底层异常（fflate invalid distance / invalid length/literal / unexpected EOF / invalid block type 等，BIGDATA-4 由 `guardWorkbook` 顶层统一包装）**、SheetJS 解析抛错且非加密（AC7） | 文件内容为空、损坏或不是有效的 Excel 文件。请检查文件后重新上传未加密的 .xlsx 或 .xls 文件。 | 否 | 否 |
| `EMPTY_WORKBOOK` | 工作簿无任何 Sheet（AC8；有 Sheet 但无数据按 `no_data` 结果页展示） | 工作簿中没有任何数据。请上传包含数据行的 Excel 文件。 | 否 | 否 |
| `FILE_TOO_COMPLEX` | **解析前护栏**：解压后体积 >200 MB、估算单元格数 >6,000,000 或 **稀疏远列包围盒 `maxCol × maxRow > 6,000,000`（BIGDATA-3）**；解析后兜底计数超限（正常不触发） | 文件内容过大或结构过于复杂，无法在本机完成解析。请拆分文件后重新上传。 | 否 | 否 |
| `TIMEOUT` | 主线程 90 s 硬超时（AC10/AC14） | 处理超时（超过 90 秒），已停止处理。请重试，或将文件拆分为更小的文件后重新上传。 | 是（复用 File） | 是 |
| `WORKER_FAILED` | Worker 崩溃/消息通道异常 | 处理过程中发生意外错误，请重试。 | 是 | 是 |
| `INTERNAL_ERROR` | 管线内未预期异常 | 处理过程中发生错误，请重试；如仍失败请重新开始并上传文件。 | 是 | 是 |

> 空 Sheet / 仅有表头的 Sheet **不是错误**：该 Sheet 在概览标注「无数据」、不输出洞察（AC8）；工作簿存在 Sheet 时展示结果页并逐 Sheet 标注无数据；仅 0 个 Sheet 时 `EMPTY_WORKBOOK`。

## 4. 核心纯函数模块接口

```ts
// src/core/parse/guard.ts（解析前护栏；失败抛 AppError，不调用 XLSX.read）
export function guardWorkbook(bytes: ArrayBuffer): GuardResult;
// GuardResult: { container: 'zip' | 'ole'; encrypted: boolean; decompressedBytes?: number; estimatedCells?: number }

// src/core/parse/workbook.ts
export function loadWorkbook(bytes: ArrayBuffer): WorkBook; // 内部先调用 guardWorkbook，再 SheetJS 读取与解析后兜底计数

// src/core/parse/sheet.ts
export function extractSheet(
  ws: WorkSheet,
  meta: { sheetIndex: number; name: string; headerRow: number }
): RawSheet;                     // 表头、扫描范围、数据行、空行/空列统计、合并表头信息、单元格分类

// src/core/analyze/infer.ts
export function inferColumnType(cells: ClassifiedCell[]): {
  type: ColumnType; counts: { numeric: number; date: number; text: number; nonEmpty: number };
};
export function buildColumnAnalysis(rawCol: RawColumn, dataRowCount: number): ColumnAnalysis;
export function assignDisplayNames(columns: ColumnAnalysis[]): ColumnAnalysis[]; // 重复列名消歧（§4.5）

// src/core/analyze/select.ts
export function selectMetric(columns: ColumnAnalysis[]): MetricSelection | null;
export function selectDimensions(columns: ColumnAnalysis[]): DimensionSelection;

// src/core/analyze/insights.ts
export function generateInsights(input: {
  sheetName: string; sheetIndex: number;
  dataRowCount: number; headerRow: number; status: 'has_data' | 'no_data';
  columns: ColumnAnalysis[];
  rows: RowSource;               // Row 级 D/M 取值访问器（基于紧凑列存储，避免保留完整行对象）
  metric: MetricSelection | null;
  dimensions: DimensionSelection;
}): { insights: Insight[]; insightStatus: SheetAnalysis['insightStatus'] };

// src/core/analyze/analyzeWorkbook.ts
export function analyzeWorkbook(parsed: ParsedWorkbook, options: { headerRow: number }): WorkbookAnalysis;

// src/core/format/numbers.ts
export function formatNumber(value: BigSource): string;                  // 2 位小数 + 千分位，ROUND_HALF_UP
export function formatRatioPercent(ratio: Ratio): string;                // Big 计算 ×100，1 位小数，返回纯数值字符串（不含 %）；ROUND_HALF_UP（P2-1 方案 B）
export function formatPercentRatio(numerator: BigSource, denominator: BigSource): string; // 分组占比（分子/分母可为小数合计），返回纯数值字符串
export function formatCount(n: number): string;                          // 整数
```

- 所有模块抛出的预期错误统一为 `AppError`（含 `ErrorCode` 与用户文案）；管线边界捕获并序列化为 `SerializedError`。
- `generateInsights` 的文本模板与 `data-model.md §5` 一一对应，是**唯一**产出洞察文本的位置；测试直接对 `text` 做黄金断言。
- 比例参数一律为 `Ratio`（或经 `formatPercentRatio` 传入十进制合计值），禁止调用方传入浮点比值；`formatRatioPercent` / `formatPercentRatio` 返回**纯数值字符串**（如 `"7.5"`），洞察模板保留 `%`（P2-1 方案 B：`占 {p}%`）。

## 5. UI 交互与状态契约（`src/state/analysisReducer.ts`）

### 5.1 状态

```ts
type AppState =
  | { status: 'idle' }
  | {
      status: 'processing';
      file: File;
      runId: string;
      headerRow: number;         // 1..10
      phases: PhaseState[];      // 按契约顺序展示
    }
  | {
      status: 'result';
      file: File;
      analysis: WorkbookAnalysis;
      headerRow: number;
    }
  | {
      status: 'error';
      file: File | null;         // 可重试错误保留；上传前校验/不可重试解析错误为 null
      error: SerializedError;
      headerRow: number;
      canRetry: boolean;
      phases?: PhaseState[];     // 展示失败位置（不展示部分结果）
    };

interface PhaseState {
  key: 'read' | 'parse_sheet' | 'overview' | 'insights';
  label: string;                 // 读取文件 / 解析 Sheet x/y / 生成概览 / 生成洞察
  sheetIndex?: number; sheetCount?: number; sheetName?: string;
  status: 'pending' | 'running' | 'done' | 'failed';
}
```

### 5.2 动作（UI → Controller）

| 动作 | 触发 | 前置/校验 | 结果 |
| --- | --- | --- | --- |
| `SELECT_FILE(file)` | 选择/拖入文件 | 扩展名、`size>0`、`size≤20MiB` 校验 | 合法 → `processing`（headerRow 重置为 1）；`0 字节`/非法类型/超限 → `error`（`CORRUPT_FILE`/`UNSUPPORTED_FILE_TYPE`/`FILE_TOO_LARGE`，`canRetry=false`，`file=null`） |
| `REPARSE_HEADER(headerRow)` | 结果/可重试错误页选择 1–10 并点「重新解析」 | 1–10 整数；存在 file | 终止旧 Worker，`processing`，新 runId |
| `RETRY()` | 错误页「重试」 | `canRetry && file` | `processing`，复用 File，不打开文件选择器 |
| `REQUEST_RESTART()` / `REQUEST_NEW_FILE()` | 顶部/任意状态入口 | 若当前非 idle → 弹确认框 | 弹确认框「将清除当前数据，是否继续？」；取消 → 无状态变化 |
| `CONFIRM_CLEAR()` | 确认框「确认」 | — | 清计时器、终止 Worker、丢弃 File/结果/错误、`state=idle`、Toast「已清除 / 已重新开始」 |
| `CANCEL_CLEAR()` | 确认框「取消」 | — | 关闭确认框，无状态变化 |
| `PHASE_EVENT(evt)` | Worker 消息 | `runId` 匹配 | 更新阶段列表 |
| `RESULT(evt)` | Worker 消息 | `runId` 匹配且未超时 | 清计时器、terminate、`result` |
| `ERROR(evt)` | Worker 消息 | `runId` 匹配 | 清计时器、terminate、`error`（按错误码定 `canRetry` 与是否保留 File） |
| `TIMEOUT(runId)` | 主线程计时器 | `runId` 匹配 | terminate、`error(TIMEOUT)`、保留 File |
| `WORKER_CRASH(runId)` | Worker onerror | `runId` 匹配 | terminate、`error(WORKER_FAILED)`、保留 File |

- 每个动作对当前 `status` 非法时为空操作（reducer 防呆）；确认框状态属于 UI 局部状态，不写入持久化。
- 任意 `processing/result/error` 状态下都渲染「重新开始 / 上传新文件」入口；`processing` 中点击同样先确认再中止。

### 5.3 用户可见文本契约

- 阶段标签：`读取文件`、`解析 Sheet {i}/{y}`、`生成概览`、`生成洞察`；每个阶段显示等待/进行中/完成/失败状态。
- 大文件等待提示（处理期间展示于阶段区下方，P2-7）：`文件越大处理时间越长，请耐心等待（最长等待 90 秒）；超时可重试或拆分文件。`
- 洞察/未识别/无数据文案严格遵循 `data-model.md §5`：
  - 未识别：`未识别到可汇总的数值指标或可分组维度，仅展示概览`
  - 无数据：`无数据`
  - 清除确认提示：确认框 `将清除当前数据，是否继续？`；清除成功后显示 `已清除 / 已重新开始`
  - 表头警示：`疑似表头识别异常`（同时展示当前识别表头行与列名）
  - 混入非数值：展示列名（displayName）、数量与示例（≤3）
  - 空值占比 >30%：展示列名与占比（formatRatioPercent）
  - 空列标注：`空列`；跳过提示：`已跳过 {N} 列无列名空列`、`已跳过 {N} 行空行`
  - 重复列名展示：按 `data-model.md §4.5` 的 `displayName`（`{列名}（{列字母}列）`）
- 启动页/初始页：空白初始页，无历史结果；页面仅加载同源静态资源。

## 6. 数值展示契约（AC13）

| 类型 | 规则 | 示例 |
| --- | --- | --- |
| 金额 / 统计值（合计、均值、最小、最大、分组合计） | 2 位小数 + 千分位，`ROUND_HALF_UP` | `1,280,500.00`、`3,940.00`、`-1,234.50` |
| 百分比（占比、缺失率、Top3 占比） | 由 `Ratio` 经 Big 计算 ×100 后 1 位小数；`formatRatioPercent` 返回纯数值，模板拼接 `%` | `32.5%`、`5.0%`、`7.5%` |
| 计数（行数、缺失行数、非数值数、参与统计行数） | 整数，无小数位 | `1000`、`50`、`10` |
| 占比分母（M 合计）≤0（洞察 1/3c） | `占全部 {M} 合计的 —`（`—` 后不带 `%`，A7） | `…合计的 — —— 区域分组对比` |

- 所有展示文本由 `format/numbers.ts` 生成；UI 组件不得使用 `toFixed`/`toLocaleString` 直接格式化统计值或比例。
- 隐藏的 `trace` 字段不展示在 UI，仅用于测试断言与人工复核依据。

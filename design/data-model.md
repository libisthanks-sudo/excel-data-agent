# 数据模型与解析/洞察算法口径（data-model.md）

本应用**没有任何持久化存储**（无数据库、无 localStorage / sessionStorage / IndexedDB / Cookie / Cache Storage / Service Worker）。以下「数据模型」全部是浏览器运行时内存中的数据结构与不可变结果对象；「表结构/索引/迁移」不适用，本文件用**类型契约、不变量与算法口径**替代。本文档是解析、洞察与展示口径的单一事实源；手算样例见 `golden-cases.md`。

## 1. 核心类型契约（`src/core/types.ts`）

> 跨 Worker 边界只传可结构化克隆的对象；所有统计数值以**规范十进制字符串**（如 `"1280500.00"`、`"-12.5"`）传输与存储，禁止用 JS `number` 承载金额/合计/均值；所有比例使用**整数比 `Ratio`**（禁止用浮点 `ratio: number` 跨层传递后再乘 100 舍入），展示统一经 `format/numbers.ts` 的 `big.js` + `ROUND_HALF_UP` 计算（见 ADR-003）。

```ts
type ColumnType = 'numeric' | 'date' | 'text' | 'empty';

// 精确比例：numerator / denominator（均为整数计数）；denominator 恒 > 0（调用方保证）
interface Ratio { numerator: number; denominator: number; }

type ErrorCode =
  | 'UNSUPPORTED_FILE_TYPE'
  | 'FILE_TOO_LARGE'
  | 'ENCRYPTED_FILE'
  | 'CORRUPT_FILE'
  | 'EMPTY_WORKBOOK'
  | 'FILE_TOO_COMPLEX'
  | 'TIMEOUT'
  | 'WORKER_FAILED'
  | 'INTERNAL_ERROR';

interface WorkbookAnalysis {
  fileName: string;
  fileSize: number;              // bytes
  sheetCount: number;
  sheets: SheetAnalysis[];       // 与工作簿 Sheet 顺序一致，不跨 Sheet 合并
}

interface SheetAnalysis {
  sheetIndex: number;            // 0-based
  name: string;
  status: 'has_data' | 'no_data';
  headerRow: number;             // 本 Sheet 实际使用的表头行（Excel 1-based，1..10）
  dataRowCount: number;          // 有效数据行数（剔除完全空行）；no_data 时为 0
  skippedEmptyRows: number;      // 数据区内跳过的完全空行数；no_data 时为 0
  skippedUnnamedEmptyCols: number; // 扫描范围内被跳过的无列名空列数；no_data 时为 0
  columns: ColumnAnalysis[];     // no_data 时为 []
  metric: MetricSelection | null;
  dimensions: DimensionSelection;
  warnings: Warning[];
  insights: Insight[];
  insightStatus: 'ok' | 'no_metric_no_dimension' | 'no_data';
}

interface ColumnAnalysis {
  index: number;                 // 0-based，包含列内的顺序
  excelLetter: string;           // 原始 Excel 列字母，如 "D"（列号 28 = "AB"）
  name: string;                  // 表头列名（占位列名为 `列{excelLetter}`）
  displayName: string;           // 展示/洞察用列名：同 Sheet 唯一时等于 name；重复时 `{name}（{excelLetter}列）`（§4.5）
  type: ColumnType;
  isNamedEmpty: boolean;         // 有列名且整列为空（仅 has_data 可置 true）
  nonEmptyCount: number;         // 非空单元格数（trim 后非空）
  missingCount: number;          // dataRowCount - nonEmptyCount
  missingRate: Ratio | null;     // {numerator: missingCount, denominator: dataRowCount}；no_data 时为 null
  numeric: NumericStats | null;  // type === 'numeric' 时存在
  topValues: TopValue[] | null;  // type === 'text' 时存在（≤3）
  uniqueCount: number;           // 非空取值去重数量（text 列精确计数；维度候选判定 uniqueCount ∈ [2,50] 使用；其它类型为 0）
}

interface NumericStats {
  sum: string;                   // 十进制字符串
  mean: string;                  // 规范十进制字符串（由合计 ÷ 参与行数在 Big.DP=40 下计算，不提前舍入；展示经 formatNumber 保留 2 位）
  min: string;
  max: string;
  participatingRows: number;     // 有效数值单元格数
  nonNumericCount: number;       // 非空但不可解析为数值的单元格数
  nonNumericExamples: string[];  // 前 3 个不同值（首次出现顺序），≤3
}

interface TopValue {
  value: string;
  count: number;
  ratio: Ratio;                  // {numerator: count, denominator: nonEmptyCount}
}

interface MetricSelection {
  columnIndex: number;           // columns[].index
  columnName: string;            // 原始列名
  displayName: string;           // 消歧后的展示列名
  reason: 'keyword' | 'fallback';
  keywordGroup: 1 | 2 | 3 | null;
}

interface DimensionSelection {
  candidates: number[];          // 候选列索引（列顺序）
  d1: number | null;
  d2: number | null;
  reason: 'keyword' | 'fallback' | 'none';
}

type WarningCode =
  | 'HEADER_ANOMALY'            // 疑似表头识别异常（附触发条件 1/2/3）
  | 'MERGED_HEADER_UNSUPPORTED' // 检测到多级合并表头
  | 'MIXED_NON_NUMERIC'         // 数值列混入非数值
  | 'MISSING_RATE_HIGH'         // 空值占比 > 30%
  | 'EMPTY_COLUMN'              // 命名空列
  | 'PLACEHOLDER_COLUMN';       // 空表头但有数据的占位列（A3）

interface Warning {
  code: WarningCode;
  columnIndex?: number;
  message: string;               // 已本地化用户文案
  meta?: Record<string, string | number>;
}

interface Insight {
  kind:
    | 'best_group' | 'overall_scale' | 'missing_quality'
    | 'non_numeric_quality' | 'secondary_group' | 'category_distribution';
  order: 1 | 2 | 3;              // 展示顺序（连续编号）
  sheetIndex: number;
  sheetName: string;
  text: string;                  // 最终展示文本（严格按 PRD 模板 + 本文档口径）
  trace: Record<string, string | number | string[]>; // 可复核来源值（列名/displayName/分组值/k/N/合计/分母等）
}

interface SerializedError {
  code: ErrorCode;
  message: string;               // 用户可见文案（copy/zh-CN.ts）
  detail?: string;               // 仅开发/测试使用，不直接展示
}
```

### 1.1 纯函数模块接口（`api.md §4` 给出完整签名）

- `parseWorkbook(bytes, options) → ParsedWorkbook`（`src/core/parse/`，含解析前护栏 `guard.ts`）
- `analyzeSheet(sheet, options) → SheetAnalysis`（`src/core/analyze/`）
- `selectMetric(columns) → MetricSelection | null`
- `selectDimensions(columns) → DimensionSelection`
- `generateInsights(sheet, metric, dimensions) → { insights, insightStatus }`
- `assignDisplayNames(columns) → ColumnAnalysis[]`（§4.5）
- `formatNumber / formatCount / formatRatioPercent / formatPercentRatio`（`src/core/format/numbers.ts`）
- 洞察行级访问器 `RowSource { rowCount; getNumeric(row, col); getText(row, col) }`（基于 `RawSheet` 紧凑列存储，避免保留完整行对象）

## 2. 全局不变量（单测必须断言）

1. **不跨 Sheet 合并**：每个 Sheet 的列、统计、M/D 选择与洞察完全独立；`WorkbookAnalysis.sheets` 顺序与工作簿顺序一致。
2. **列一致性（has_data）**：`missingCount = dataRowCount - nonEmptyCount`；`missingRate = {numerator: missingCount, denominator: dataRowCount}`（`dataRowCount > 0`）；`nonEmptyCount >= 0`。
3. **类型与统计**：`type === 'numeric'` ⇔ `nonEmptyCount > 0` 且数值可解析比例 ≥ 0.8；此时 `numeric != null`、`participatingRows = numericCount`、`nonNumericCount = nonEmptyCount - participatingRows`、`sum/mean/min/max` 仅基于有效数值。`type === 'empty'` ⇔ `nonEmptyCount === 0`。
4. **无数据 Sheet**：`status === 'no_data'` ⇒ `dataRowCount === 0`、`columns === []`、`metric === null`、`dimensions === {candidates: [], d1: null, d2: null, reason: 'none'}`、`warnings === []`、`insights === []`、`insightStatus === 'no_data'`；不出现除零、不标「空列」。
5. **洞察条数口径**：
   - `status === 'no_data'` → `insights.length === 0`，`insightStatus === 'no_data'`。
   - `status === 'has_data'` 且 `metric != null` → `1 ≤ insights.length ≤ 3`，其中**必含** `kind === 'overall_scale'`；顺序先生成 `best_group`（若可用）再 `overall_scale`，最后最多 1 条洞察 3。
   - `status === 'has_data'` 且 `metric == null` 且 `dimensions.d1 != null` → `insights.length === 1`，`kind === 'category_distribution'`。
   - `status === 'has_data'` 且 `metric == null` 且 `dimensions.d1 == null` → `insights.length === 0`，`insightStatus === 'no_metric_no_dimension'`。
6. **洞察文本可复核**：`text` 含 `[Sheet]`、列显示名、具体数值；数值格式满足 AC13；`trace` 记录生成该文本的全部关键输入，便于测试与人工核对；同 Sheet 重复列名的 `displayName` 必须互不相同（§4.5）。
7. **比例与阈值**：所有比例以 `Ratio` 传递；阈值判定用整数交叉相乘（如缺失率 ≥5% ⇔ `missingCount * 20 >= dataRowCount`；>30% ⇔ `missingCount * 10 > dataRowCount * 3`；数值/日期 ≥80% ⇔ `count * 5 >= nonEmptyCount * 4`），不依赖浮点比较。
8. **无持久化**：任何模块（含 Worker）不得调用 `localStorage`、`sessionStorage`、`indexedDB`、`document.cookie`、`caches`、`fetch`、`XMLHttpRequest`、`WebSocket`、`EventSource`、`navigator.sendBeacon`、`importScripts`、远程动态 `import()`（nfr.md §3.1 静态门禁 + 测试）。

## 3. Excel 解析口径（`src/core/parse/`）

### 3.1 解析前护栏与工作簿读取

**顺序固定：魔数/加密检查 → 解析前护栏 → `XLSX.read` → 解析后兜底校验。**

1. **主线程已校验**：单文件、扩展名 `.xlsx`/`.xls`、`0 < size ≤ MAX_FILE_BYTES`（A1：20 × 1024 × 1024）；`size === 0` 已在主线程映射 `CORRUPT_FILE`。
2. **魔数与加密（Worker，`guard.ts`/`sniff.ts`）**：
   - `PK\x03\x04` → ZIP（xlsx）；`D0 CF 11 E0 A1 B1 1A E1` → OLE CFB（xls，或加密 xlsx 容器）；其他 → `UNSUPPORTED_FILE_TYPE` / `CORRUPT_FILE`；
   - OLE 目录检测到 `EncryptedPackage` / `EncryptionInfo` 等加密标记（或 SheetJS 已知加密错误签名）→ `ENCRYPTED_FILE`。
3. **解析前护栏（必须在调用 `XLSX.read` 之前完成）**：
   - **xlsx**：自研 ZIP 中央目录解析器（校验 EOCD/条目签名/边界，ZIP64 视为 `FILE_TOO_COMPLEX`/`CORRUPT_FILE`，加密标志位 → `ENCRYPTED_FILE`）汇总声明未压缩大小 upfront 超限即拒绝；随后**逐条目流式解压**（`fflate` `Inflate`，不保留完整内容），累计**实际解压字节数**并在超过 `MAX_DECOMPRESSED_BYTES` 时立即中止（不只信任中央目录声明值）。对 `xl/worksheets/sheet*.xml` 读取开头 `<dimension ref="...">` 估算单元格数并做**包围盒约束（BIGDATA-3）**：dimension 声明的 `(maxCol × maxRow) > MAX_BOUNDING_CELLS`（默认 6,000,000，与 `MAX_ESTIMATED_CELLS` 同值）**不论 XML 体积大小**立即抛 `FILE_TOO_COMPLEX`；同时始终流式解析每个 `<c ... r="A1">` 标签坐标，统计**实际包围盒** `(maxCol × maxRow)`，超限同样立即中止（覆盖无 `<dimension>`、dimension 低估或伪造的情形，稀疏远列如 A+XFD 小文件无法绕过）。`<dimension>` 交叉校验使用条目**实测解压字节数**（不信任中央目录声明值）：XML 体积不足以容纳 dimension 单元格 → 视为夸大；远大于可容纳 → 视为低估；不可靠时不采用 dimension。每个 Sheet 估算取 `max(actualCellCount, 可信 dimensionCells)`；跨 Sheet 累加执行 `MAX_ESTIMATED_CELLS = 6,000,000` 总预算并在扫描中（已完成 Sheet 估算 + 当前 actualCellCount）超限时尽早抛 `FILE_TOO_COMPLEX`。`estimatedCells > MAX_ESTIMATED_CELLS` 或 `boundingCells > MAX_BOUNDING_CELLS` → `FILE_TOO_COMPLEX`。流式检查只保留小块缓冲，不把整份 XML 驻留内存。
   - **底层解压异常映射（BIGDATA-4）**：`guardWorkbook` 对非 `AppError` 异常（fflate 的 `invalid distance` / `invalid length/literal` / `unexpected EOF` / `invalid block type` 等）统一包装为 `new AppError('CORRUPT_FILE', detail)`，`AppError` 已有分类（`FILE_TOO_COMPLEX` 等）保持原样；`CORRUPT_FILE` 不可重试且不保留 File。
   - **xls（P2-7 简化）**：解析 OLE CFB 头与目录（校验 sector/FAT/DIFAT 与目录链完整性），检测 `EncryptedPackage`/`EncryptionInfo` 加密标记 → `ENCRYPTED_FILE`；定位 `Workbook`/`Book` 流并校验流大小 ≤ 文件大小与解压上限（`.xls` 未压缩且 ≤20 MB，不存在解压炸弹；不做 BIFF 记录扫描，单元格数依赖解析后兜底断言）；OLE 结构损坏 → `CORRUPT_FILE`。
   - 阈值初值与校准：A9 定义为集中常量，T7 使用真实行列规模的 18–20 MB 夹具实测峰值内存后校准并回填 nfr.md §2.5 与 `report.json`；准则：合法 20 MB 销售表不被误杀，超限/畸形文件在 `XLSX.read` 前被拦截、不触发 OOM。
4. **工作簿读取**：护栏通过后，使用 SheetJS（`xlsx` ≥0.20.2，来源为仓库 `vendor/`，见 ADR-002）以 `{ type: 'array', dense: true, cellDates: false, cellNF: true, cellText: false, raw: true }` 读取；只读取单元格**缓存值**，不计算公式、不执行宏、不读取外部链接。工作簿 0 个 Sheet → `EMPTY_WORKBOOK`。
5. **解析后兜底与内存释放**：实际解析得到的总单元格数再次与 `MAX_ESTIMATED_CELLS` 比较（超限 → `FILE_TOO_COMPLEX`，正常不应触发）；逐 Sheet 提取后立即释放工作表引用与原始格网，不长期持有整本 workbook 的完整 cell 对象。
6. 工作表列表来自 `workbook.SheetNames`，按原顺序；隐藏 Sheet 正常解析（PRD 未要求忽略）。
7. 单元格值来源：数字型取数值；字符串型取原字符串；布尔型按文本处理（`TRUE`/`FALSE`，不计数值）；错误值（`#N/A`、`#REF!` 等）视为非空文本/不可解析；公式单元格取缓存结果，无缓存结果视为空单元格；日期序列号保留原数值并记录其日期格式标记（由 `cell.z` 经 `SSF.is_date` 判断）。

### 3.2 单元格分类（`cells.ts`）

对每个非表头单元格先判断是否为空，再按 **日期 → 数值 → 文本** 排他分类：

| 类别 | 判定规则 |
| --- | --- |
| 空值（missing） | `null` / `undefined` / 空字符串 / 仅空白字符（`trim() === ''`） |
| 日期可解析 | ① 数值型且具备日期数字格式（`SSF.is_date(cell.z)`），按 Excel 1900 日期系统序列号还原日期（UTC 计算避免时区偏移）；或 ② 字符串 trim 后匹配明确日期格式：`YYYY-MM-DD`、`YYYY/M/D`、`YYYY年M月D日`、上述后接可选时间 `HH:mm(:ss)`。不猜测 `MM/DD/YYYY` 等歧义格式（视为文本） |
| 数值可解析 | 数值型有限数（排除 NaN/±Infinity）；或字符串 trim 后匹配 `^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$`（允许千分位逗号；允许可选前导 `+`/`-`；不接受货币符号、百分号、括号负数、`N/A`、`—`、`-` 等文本）。**日期单元格不计为数值** |
| 文本 | 其余所有非空值（保持 trim 后的原文本用于分组与展示） |

- 数值解析结果保存为规范十进制字符串（去除千分位逗号与首尾空白），交给 `big.js` 运算；如 T7 微基准触发回退（ADR-003），可解析为列级缩放的 BigInt 进行精确累加，但对外字符串结果与舍入语义必须完全一致。
- 上述日期/数值字符串格式属于 PRD「可解析为数值/日期」的实现细则；如需支持货币符号等格式，仅扩展 `cells.ts` 单点并补测试。

### 3.3 表头行、数据区与空行/空列（`sheet.ts`）

输入：`headerRow`（1-based，范围 1–10，默认 1；A2 全局作用于所有 Sheet）。

1. **数据区**：扫描 `headerRow + 1` 到该 Sheet 最后一个包含任意非空单元格的行；其中完全没有任何非空单元格的行（任意列）为**空行**，跳过并计入 `skippedEmptyRows`，不计入 `dataRowCount`。数据区末尾之后的空白行不算跳过行。`dataRowCount` = 非空行数；`headerRow` 大于等于 Sheet 最大非空行时 `dataRowCount = 0`。
2. **扫描范围与列（PRD v0.6 AC16 / PM 评审 Q2 方案 B）**：
   - **扫描范围** = 从第 1 列到**最右非空列**：该列在表头行或数据区中存在至少一个非空单元格。**扫描范围之外**（更右侧）仅带格式、无数据的空尾列全部忽略：不计入列数、不计入 `skippedUnnamedEmptyCols`、不提示（即使 SheetJS `!ref`/`<dimension>` 覆盖这些列也不扩展扫描范围）。
   - 对扫描范围内每个列读取表头单元格的显示文本（trim；数值/日期表头先格式化为字符串；空 → 空字符串）：
     - **有列名**：纳入 `columns`，计入列数。若整列无任何非空数据 → `type: 'empty'`、`isNamedEmpty: true`，概览标注「空列」，不参与缺失率排名、不进入洞察（AC16）。
     - **无列名且整列无数据**（位于扫描范围内，例如列 B 与列 D 之间的空列）：不纳入列数，计入 `skippedUnnamedEmptyCols`；概览显示「已跳过 N 列无列名空列」（AC16）。
     - **无列名但有数据**：纳入 `columns`（计入列数），列名使用占位名 `列{excelLetter}`（如 `列D`），并产生 `PLACEHOLDER_COLUMN` 概览提示（PRD 未覆盖，A3）。
   - 列数为纳入 `columns` 的数量（含命名空列与占位列）；扫描范围内无列名空列不计入列数、单独计数展示。
   - **内存分配约束（BIGDATA-3）**：`extractSheet` 先扫描收集数据区实际出现非空单元格的列与表头有列名的列，仅对实际数据列按行分配紧凑列存储；命名空列使用零长度列存储；连续空列（如 A 与 XFD 之间的 16,382 列）只按数量计入 `skippedUnnamedEmptyCols`，不逐列分配 `O(dataRowCount)` 缓冲。解析前护栏的包围盒上限同时保证 `(maxCol × maxRow)` 有界。
3. **每列统计基础（仅 `dataRowCount > 0`，即 has_data）**：
   - `nonEmptyCount` = 该列在 `dataRowCount` 行中非空单元格数；
   - `missingCount = dataRowCount - nonEmptyCount`；`missingRate = { numerator: missingCount, denominator: dataRowCount }`（不出现除零）；展示时由 `formatRatioPercent` 计算；
   - 类型推断见 §4.1；显示名消歧见 §4.5。
4. **空值占比警示**：对有数据列（`nonEmptyCount > 0`）且 `missingRate > 0.30`（严格大于 30%，整数比较 `missingCount * 10 > dataRowCount * 3`）产生 `MISSING_RATE_HIGH` 警示；命名空列仅标注「空列」，不再重复产生 >30% 警示。
5. **表头异常检测**（对**当前生效的表头行** `h`，以及其下一行 `h+1` 计算；均按原始单元格非空/可解析判断）：
   - 条件 1：第 `h` 行非空单元格数 = 1；
   - 条件 2：第 `h` 行可解析为数值的单元格数 ÷ 第 `h` 行非空单元格数 ≥ 50%（第 `h` 行非空数为 0 时不触发）；
   - 条件 3：第 `h+1` 行非空单元格数 > 0 且 第 `h` 行非空单元格数 ≤ 第 `h+1` 行非空单元格数 × 50%（「比第 2 行少 ≥50%」）。
   - 满足任一 → `HEADER_ANOMALY` 警示（展示当前识别表头行与实际列名），不阻断解析。用户改表头行后按新 `h` 重新判定（AC5：改为第 2 行后条件不再命中）。
6. **多级合并表头**：若 `worksheet['!merges']` 中存在跨越 ≥2 行的合并区域，且该区域覆盖当前表头行或表头行上方 1–10 行 → `MERGED_HEADER_UNSUPPORTED` 警示「检测到多级合并表头，本期不支持；请将表头整理为单行或手动指定表头行」，不阻断解析（A10）。
7. **无数据**：`dataRowCount === 0` → `status: 'no_data'`：`columns = []`、`metric = null`、`dimensions = {candidates: [], d1: null, d2: null, reason: 'none'}`、`warnings = []`、`insights = []`、`insightStatus = 'no_data'`、`skippedEmptyRows = 0`、`skippedUnnamedEmptyCols = 0`；概览仅展示 Sheet 名、生效表头行与「无数据」，不展示列概览/空列标记/缺失率（避免与「空列」混淆），不生成洞察（AC8）。

## 4. 列类型、统计与识别规则

### 4.1 列类型推断（`infer.ts`）

对 `nonEmptyCount > 0` 的列，统计三个互斥计数：`numericCount`、`dateCount`、`textCount`（三者之和 = `nonEmptyCount`）：

```text
if nonEmptyCount == 0:                      type = 'empty'
elif numericCount / nonEmptyCount >= 0.8:   type = 'numeric'   // 参与统计行数 = numericCount
elif dateCount / nonEmptyCount >= 0.8:      type = 'date'
else:                                       type = 'text'
```

- 阈值判定用精确整数比较：`numericCount * 5 >= nonEmptyCount * 4`（恰好 80% 命中）。
- 数值列中 `nonNumericCount = nonEmptyCount - numericCount`（包括文本与日期单元格）；`nonNumericExamples` 取前 3 个**不同**非数值文本（按行顺序首次出现），用于概览与洞察 3b。
- 数值列统计（`stats.ts`）：对全部有效数值使用 `big.js`（`Big.DP ≥ 20`、`Big.RM = roundHalfUp`）计算 `sum`、`mean = sum / participatingRows`、`min`、`max`；`participatingRows = numericCount`。空值与非数值均不参与。若 T7 的 1M 数值单元格微基准超门禁，改用「列级最大小数位缩放 BigInt 累加 → 转 Big 字符串」的精确回退路径（对外结果不变，见 ADR-003）。
- 文本列 Top 3：按 trim 后完整文本精确匹配计数（不做大小写合并），按出现次数降序、并列按首次出现顺序，取前 3；`ratio = { numerator: count, denominator: nonEmptyCount }`（A4 默认分母为该列非空值个数），展示 `formatRatioPercent(ratio)`。
- 日期列/空列不计算数值统计与 Top 3。
- 数值列 `nonNumericCount > 0` → 概览产生 `MIXED_NON_NUMERIC` 警示（列名、数量、示例≤3），且不影响统计（统计已剔除）。

### 4.2 指标列 M 选择（`select.ts` → `selectMetric`）

仅从 `type === 'numeric'` 的列中选；列顺序按 `columns[].index`。

1. **排除项（先于关键词匹配，任一命中即排除）**：对列名 trim 后（拉丁字母大小写不敏感）：
   - 比率型：含 `率`、`占比`、`百分比`、`比例`；
   - 单价型：含 `单价`、`价格`、`均价`；
   - 成本型：含 `成本`、`费用`；
   - 标识型：含 `日期`、`时间`、`编号`、`序号`、`id`（ASCII 词匹配），或去除空白后整名属于 `{年, 月, 日, 年份, 月份, 日期, 时间, 编号, 序号, id}` 或匹配 `^\d{4}年?$`。
   - 排除项优先于关键词：例如「利润率」含「率」→ 排除（不会命中「利润」组）；「销售成本」含「成本」→ 排除。
2. **关键词组（按优先级 1→2→3）**：列名包含组内任一关键词即命中：
   1. `销售额`、`金额`、`收入`、`营收`
   2. `利润`、`毛利`
   3. `销量`、`数量`
   先按组优先级，再同组按列顺序取第一个未被排除的数值列；`reason = 'keyword'`。
3. **无关键词命中回退**：在未排除的数值列中取 `nonEmptyCount` 最大者，并列取列顺序靠前；`reason = 'fallback'`。若无未排除的数值列 → `metric = null`。
4. **有效性校验**：候选列 `participatingRows === 0` → `metric = null`（按 PRD 字面「候选 M 的参与统计行数为 0 → 无指标列」）。若 `metric` 存在且 `participatingRows > 0`，洞察 2 必输出。

### 4.3 维度列 D 选择（`select.ts` → `selectDimensions`）

1. **候选列**（满足全部条件）：
   - `type === 'text'`；
   - `nonEmptyCount >= 1`；
   - 去重后的非空取值数 `uniqueCount ∈ [2, 50]`（含边界；按 trim 后文本精确匹配）；
   - 列名不含 `日期`、`时间`、`编号`、`id`（大小写不敏感）、`序号`、`年`、`月`、`日`（按 PRD 字面 contains 匹配）；
   - 非「每行唯一」：`uniqueCount !== nonEmptyCount`（若所有非空行取值互不相同，视为行标识列退出候选）。
2. **排序与取前 2（D1、D2）**：
   - 关键词组优先级：
     1. `区域`、`地区`、`省份`、`城市`
     2. `品类`、`类别`、`产品`、`系列`
     3. `门店`、`店铺`、`渠道`、`部门`、`客户`、`负责人`、`行业`
   - 命中关键词的候选按「组优先级 → 列顺序」排在前面；未命中关键词的候选按列顺序排在后面（A5 默认：仅 1 个命中时由未命中候选按列顺序补足 D2）。
   - `d1 = 排序后第 1 个`，`d2 = 排序后第 2 个（无则 null）`；`reason` 为 `'keyword'`（有任一命中）或 `'fallback'`（全未命中，纯列顺序）；无候选列时 `d1 = d2 = null`，`reason = 'none'`。

### 4.4 格式化规则（`format/numbers.ts`，AC13）

- 统一使用 `big.js` + `Big.RM = Big.roundHalfUp`（四舍五入，对绝对值远离零方向进位；例如 `1.005 → 1.01`、`-1.005 → -1.01`），中间计算不提前舍入，展示时才舍入。
- **数值/金额（合计、均值、最小、最大、分组合计）**：保留 2 位小数，千分位逗号分组（`1,280,500.00`；`-1,234.50`）。
- **百分比（`formatRatioPercent(ratio: Ratio)`，P2-1 方案 B）**：`Big(numerator).times(100).div(denominator)` 后按 `ROUND_HALF_UP` 保留 1 位小数并返回**纯数值字符串**（如 `3/40 → "7.5"`、`7/200 → "3.5"`），**不含 `%`**；所有洞察模板在占位符后自行写 `%`（`占 {p}%`），避免出现 `%%`。分组占比（合计/合计）由 `formatPercentRatio(numerator, denominator)` 返回同样风格的纯数值字符串。禁止先用 JS 浮点除法再乘 100 舍入。
- **计数**（行数、缺失行数、非数值个数、参与行数）：整数，不加小数位（按 PRD 示例 `1000` 不加逗号）。
- 输入为规范十进制字符串、`Ratio` 或 `Big`；禁止把 `NaN`、`Infinity`、`undefined` 渲染到界面（异常由解析/校验层拦截）。
- **占比分母 ≤0 的专用规则**：当 `totalM <= 0` 时，洞察 1/3c 的占比子句固定为 `占全部 {M列显示名} 合计的 —`（`—` 后**不带 `%`**，见 §5.1）；不得出现 `NaN`、`Infinity`、`-0.0%` 或 `—%`。

### 4.5 重复列名消歧（`assignDisplayNames`，P2-4）

- 同一 Sheet 内，纳入 `columns` 的原始列名（trim 后，含占位列名）若只出现 1 次 → `displayName = name`。
- 若某名称出现 ≥2 次（区分大小写精确匹配）→ 该名称的所有列 `displayName = "{name}（{excelLetter}列）"`，例如两列都叫「销售额」且位于 C、F 列 → `销售额（C列）`、`销售额（F列）`。
- `displayName` 必须在同 Sheet 内唯一；概览列头、警示、覆盖率提示、洞察模板中的 `{列名}`、`trace` 全部使用 `displayName`。原始 `name` 保留在数据结构与 `trace` 中；不重复的列（含 AC1/AC19 全部样例）`displayName` 与原列名一致，PRD 文本模板不变。
- 占位列 `列{excelLetter}` 本身天然唯一，不追加后缀。

## 5. 洞察计算口径（`insights.ts`）

**输入**：单个 `SheetAnalysis` 的列统计与 M/D 选择结果；**确定性**：相同输入必得相同文本与顺序；不使用随机数、时间、locale 依赖。

通用记号：
- `dataRows` = `dataRowCount`（有效数据行集合）；
- 数值列 M 的「有效 M 行」= 该行 M 单元格可解析为数值（空/非数值剔除）；
- `totalM` = 该 Sheet **全部**有效 M 值之和（**含 D1/D2 为空的行**，分母固定）；
- 分组：按 D 列 trim 后文本精确匹配，空值分组不参与排名；分组顺序为在数据行中**首次出现顺序**；
- 文中 `{列名}` 均指 `displayName`（§4.5）；所有除法/百分数用 `big.js` 与 `Ratio`，展示按 §4.4 舍入。

### 5.1 洞察 1【最佳分组】（`kind: best_group`，order 1）

**前置条件**：`M` 存在且 `D1` 存在，且至少一个非空 D1 分组内存在有效 M 值。否则**跳过洞察 1**（不占位、不报错，洞察 3 顺序不变）。

**计算**：
1. 遍历数据行（行顺序），对每行若 D1 非空且 M 为有效数值：将该行 M 累加到 `sumByGroup[D1]`（`big.js`），并记录分组首次出现顺序；D1 为空的行不计入任何分组（不参与排名），但其 M 已计入 `totalM`。
2. 取合计最大的分组；若并列，取首次出现顺序最早的分组（首次出现顺序按数据行中 D1 首次出现计，即使该行 M 无效也不影响分组出现顺序记录）。
3. **文本模板（严格匹配 PRD；列名为 `displayName`）**：
   - 当 `totalM > 0`：
     ```text
     [{SheetName}] {D1列名}：按 {M列名} 合计最高的是「{分组值}」，{M列名} 合计 {groupSum 2位小数千分位}，占全部 {M列名} 合计的 {占比 1位小数}% —— {D1列名}分组对比
     ```
   - 当 `totalM <= 0`（A7/P2-2）：占比子句为 `占全部 {M列名} 合计的 —`（**`—` 后不带 `%`**）：
     ```text
     [{SheetName}] {D1列名}：按 {M列名} 合计最高的是「{分组值}」，{M列名} 合计 {groupSum 2位小数千分位}，占全部 {M列名} 合计的 — —— {D1列名}分组对比
     ```
   - 示例（手算见 `golden-cases.md` G3）：`[退货明细] 区域：按销售额合计最高的是「华东」，销售额合计 100.00，占全部销售额合计的 — —— 区域分组对比`。
4. `trace` 记录：`sheetName, dimension (displayName), dimensionValue, metric (displayName), groupSum, totalM, percentage`（可计算时）/`percentage: '—'`（totalM≤0 时）、`emptyDimRowsM: string, groupFirstSeenIndex`。

### 5.2 洞察 2【整体规模】（`kind: overall_scale`，order 2）

**前置条件**：`M` 存在且 `participatingRows > 0` → **每个有指标列的 Sheet 必输出**。

**计算**：`合计 = M.sum`，`均值 = M.sum / M.participatingRows`，`N = M.participatingRows`。

**文本模板**（`{M列名}` = `displayName`）：
```text
[{SheetName}] {M列名}：整体合计 {合计 2位小数千分位}，均值 {均值 2位小数千分位}，参与统计 {N} 行 —— 整体规模
```

### 5.3 洞察 3【质量提示或次选维度】（最多 1 条，按 a → b → c → d 取第一个可用）

仅在 `M` 存在时执行（无指标列时与兜底互斥，不执行 a/b/c）。

| 顺序 | 条件 | 选取 | 文本模板（列名 = displayName） |
| --- | --- | --- | --- |
| a 缺失提示 | 存在「有数据列」（`nonEmptyCount >= 1`，**排除命名空列**）且 `missingRate >= 0.05`（整数比较 `missingCount * 20 >= dataRowCount`） | 缺失率最高的一列（比较 `Ratio` 交叉相乘，不用浮点）；并列按列顺序靠前 | `[{Sheet}] {列名}：缺失 {k} 行，占 {p}%（总 {N} 行）—— 数据完整性需关注`，`k = missingCount`、`p = formatRatioPercent({numerator: k, denominator: N})`（1 位小数）、`N = dataRowCount` |
| b 非数值提示 | 存在数值列满足 `nonNumericCount >= 5` 且 `participatingRows > 0` | `nonNumericCount` 最大的一列；并列按列顺序靠前（A8） | `[{Sheet}] {列名}：含 {k} 个非数值内容（如 {examples}），未计入统计 —— 数据格式需关注`，`k = nonNumericCount`，`examples` 为前 ≤3 个不同值（首次出现顺序，`、` 连接） |
| c 次选维度 | `D2` 与 `M` 存在，且至少一个非空 D2 分组有有效 M 值 | 同洞察 1 规则与同一分母 `totalM`，分组维度换为 D2（`totalM<=0` 时同样输出 `—` 不带 `%`） | `[{Sheet}] {D2列名}：按 {M列名} 合计最高的是「{X}」，{M列名} 合计 {值}，占全部 {M列名} 合计的 {占比}% —— {D2列名}分组对比` |
| d 不适用 | 以上均不满足 | 不输出第 3 条（允许仅洞察 2 一条，AC20） | — |

- 洞察 1 被跳过时，洞察 3 仍按 a→b→c 独立尝试递补（不因洞察 1 跳过而禁用 3c）。
- 低于门槛（缺失率 <5%、非数值 <5 个）的数据质量信息只在概览展示，不占洞察名额（AC3b、AC4）。
- 命名空列只在概览标注「空列」，不参与 a 的缺失率排名、不进入洞察（AC16、AC17）。
- a 命中后不再检查 b/c（同理 b 命中不再检查 c）；「同时有缺失 ≥5% 与非数值 ≥5 个」→ 洞察 3 输出 a，非数值提示仅在概览（AC3+AC4 叠加样例）。

### 5.4 无指标列兜底（`M == null`，与洞察 3 互斥）

1. 若存在候选维度列 D1（§4.3 规则）：
   - 统计数据行中 D1 非空取值的出现行次数（按 trim 后文本精确匹配）；取出现次数最多的分组，并列按首次出现顺序（A6 默认）。
   - `k` = 该分组值的有效数据行数；`分母 = dataRowCount`（剔除完全空行；**D1 为空的行不计入 k，但计入分母**）；`p = formatRatioPercent({numerator: k, denominator: dataRowCount})`。
   - **只输出 1 条**：`kind: 'category_distribution'`：
     ```text
     [{Sheet}] {D1列名}：出现次数最多的是「{X}」（{k} 行，占 {p}%）—— 类别分布
     ```
   - 不输出任何数值合计/均值（即使存在被排除的数值列，如成本/利润率/单价），也不执行洞察 3 a/b/c；所有质量提示仅在概览展示（AC17、AC19）。
2. 若不存在候选维度列 D1：
   - 不输出洞察，`insightStatus = 'no_metric_no_dimension'`；洞察区展示固定文案：`未识别到可汇总的数值指标或可分组维度，仅展示概览`（AC19「仅利润率一列」；AC20 有 M 输出洞察 2，不适用此文案）。

### 5.5 无数据 Sheet

`status === 'no_data'`：`insights = []`、`insightStatus = 'no_data'`；概览标注「无数据」且不展示列概览/空列标记；不输出兜底或未识别文案（AC8）。

### 5.6 输出顺序与编号

- 有 M：按 `best_group`（若存在）→ `overall_scale` → 洞察 3（若存在）顺序赋 `order = 1,2,3`（跳过洞察 1 时 `overall_scale` 成为第 1 条，`order` 从 1 起连续编号，展示顺序即为数组顺序；页面不显示固定编号缺口）。
- 无 M 兜底：`order = 1`。
- 无洞察：空数组。

## 6. 规则判定优先级总表（实现时集中在一个模块，禁止散落）

| 优先级 | 判定 | 结果 |
| --- | --- | --- |
| 1 | 扩展名非法 / 0 字节 / >20 MiB（主线程） | 上传前错误，不进入 Worker（0 字节 `CORRUPT_FILE`） |
| 2 | 魔数/加密/损坏/空工作簿/解析前护栏超限 | 处理错误，无结果（护栏超限不调用 `XLSX.read`） |
| 3 | 90 s 超时 | `TIMEOUT`，终止 Worker，无部分结果 |
| 4 | Sheet `dataRowCount === 0` | `no_data`：概览仅「无数据」，`columns=[]`，0 洞察 |
| 5 | `metric === null` | 与洞察 3 互斥：有 D1 → 1 条类别分布；无 D1 → 0 条 + 未识别文案 |
| 6 | `metric != null` | 洞察 1（可用才输出）→ 洞察 2（必输出）→ 洞察 3 a→b→c→d；最多 3 条、至少 1 条 |

## 7. 存储与迁移

- **无表/集合/索引/迁移**；所有数据为单次会话内存对象，`WorkbookAnalysis` 生成后视为不可变（UI 只读渲染）。
- 清除（重新开始确认/刷新/关闭）即丢弃引用并终止 Worker；不做任何磁盘或浏览器存储写入。
- 版本演进：若未来 Schema 变更（例如 MVP-1），仅涉及内部 TypeScript 类型与测试期望更新，无数据迁移成本。

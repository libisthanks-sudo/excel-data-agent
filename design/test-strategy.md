# 测试策略（test-strategy.md）

## 1. 测试目标与分层

| 层级 | 工具 | 范围 | 运行时机 |
| --- | --- | --- | --- |
| 单元测试 | Vitest（Node 环境） | 解析前护栏、魔数/加密、单元格分类、类型推断阈值、统计、M/D 选择、洞察全部规则、显示名消歧、`Ratio`/格式化、错误映射、空行/空列/表头条件/合并表头、静态隐私门禁 | 每次提交 / CI |
| 组件与状态机测试 | Vitest + Testing Library + jsdom | reducer 状态迁移、控制器超时/重试/重置、页面组件渲染（概览/洞察/错误/确认框/阶段/等待提示） | 每次提交 / CI |
| 端到端测试 | Playwright（Chromium，生产构建 + `server/launch.mjs --no-open` 或 `serve.mjs`） | AC1–AC20 用户流程、文件上传与错误、离线隐私、刷新清空、CSP、超时与失败注入 | 每次 PR / CI |
| 启动/发布包测试 | Node 测试（`tests/launcher`）+ shell/bat 实测 | 发布包离线运行、缺 Node/低版本提示、端口顺延、自动打开、`--no-open` 固定地址模式、`start.command`（POSIX 实测，Windows 跳过）、`start.bat`（Windows `cmd.exe` 实测：缺 Node/18.x 桩/缺 dist/正常启动参数转发；POSIX 跳过）、生产构建校验 | PR / CI（macOS 实测 POSIX；`windows-latest` job 执行 Windows 实测用例） |
| 性能与内存基准 | Playwright + CDP + `scripts/perf-bench.mjs`、`scripts/cpu-bench.mjs`、`scripts/bench-numeric.mjs` | 真实行列规模 5/18/20 MB 样例、长文本形态、端到端耗时、阶段耗时、峰值内存、无崩溃、big.js 1M 微基准 | 参考环境（发布前 + T7 验收） |
| 隐私专项 | 静态门禁（ESLint + 源码扫描）+ Playwright + 构建产物扫描 | 网络白名单、存储 API 零调用（含 Worker 静态门禁）、离线模式、Worker 响应 CSP、CSP 违规 | 每次 PR / CI |

**原则**：
- 规则口径的**单一事实源**是 `design/data-model.md`；单测直接断言 `Insight.text`、`trace` 与 `SheetAnalysis` 数值，防止 UI 层二次拼接。
- 黄金样例期望值分两层独立来源：① `design/golden-cases.md` 的 **G1–G3 手算样例**（期望硬编码在单测，不调用实现或生成器）；② `scripts/gen-fixtures.mjs` 生成 AC 夹具时以**独立于被测实现的累计逻辑**写入 `expected.json` 并提交；两层互相交叉校验。
- 大文件（>5 MB）与护栏超限夹具不提交仓库，由生成器按确定性 seed 在测试运行时生成到临时目录。

## 2. 测试夹具（`tests/fixtures/` 与 `scripts/gen-fixtures.mjs`）

| 夹具 | 构造要点 | 对应 AC |
| --- | --- | --- |
| `ac1-sales-1000.xlsx` | 单 Sheet「销售明细」，1000 数据行 × 10 列（日期、区域、门店、品类、销量、销售额、成本、利润率、负责人、备注）；区域 华东/华北/华南/西南；品类 数码/家居/服饰/食品；无缺失率 ≥5% 列、无混入非数值；确定性 seed 使合计/均值/各区域与品类占比固定 | AC1、AC2、AC13 |
| `ac1-sales-1000-expected.json` | 生成器独立累计的每列统计、Top3、洞察期望文本与数值 | AC1、AC2 |
| `golden-g1.xlsx`、`golden-g2.xlsx`、`golden-g3.xlsx` | 按 `design/golden-cases.md` 手工构造（G1 10 行覆盖 80% 阈值/并列/D1 为空/混合非数值；G2 20 行覆盖 5% 缺失边界；G3 5 行覆盖 `totalM==0` 的 `—` 文案） | 规则边界黄金断言（P2-5） |
| `ac3a-missing-5pct.xlsx` | AC1 基础上「备注」列缺 50 行（5.0%） | AC3a |
| `ac3b-missing-lt5pct.xlsx` | AC1 基础上某列缺 49 行（4.9%） | AC3b |
| `ac4-nonnumeric-10.xlsx` | AC1 基础上销售额列混入 10 个 `N/A`/`—`（数值仍 ≥80%） | AC4 |
| `ac3-ac4-combined.xlsx` | 同时缺失 5% 与 10 个非数值（洞察 3 输出 a，非数值仅概览） | AC3a+AC4 叠加样例 |
| `ac5-title-row.xlsx` | 第 1 行单格标题，第 2 行为真实表头，第 3 行起数据（条件 1） | AC5 |
| `ac5-description-row.xlsx` | 第 1 行说明文字，非空单元格数 ≤ 第 2 行非空数的 50%（条件 3）；指定第 2 行为表头后统计正确 | AC5 |
| `ac5-numeric-header.xlsx` | 首行 ≥50% 为数值（条件 2） | AC5（条件 2 单测/E2E） |
| `ac6-multi-sheet.xlsx` | 两个 Sheet 均含「销售额」「区域」，数值与分组不同 | AC6 |
| `ac7-not-excel.txt`、`ac7-corrupt.xlsx`（损坏字节）、`ac7-empty.xlsx`（0 字节）、`ac7-encrypted.xlsx`（加密样本，一次性构造后提交，不含真实数据） | 非 Excel / 损坏 / 0 字节 / 加密 | AC7（0 字节映射 `CORRUPT_FILE`） |
| `ac8-empty-workbook.xlsx`、`ac8-header-only.xlsx`、`ac8-empty-sheet-multi.xlsx` | 无数据 Sheet / 仅表头 / 有数据 Sheet + 空 Sheet | AC8、AC6 |
| `ac9-over-20mb.xlsx` | 运行时生成 >20 MiB 文件（临时目录，不提交） | AC9 |
| `ac14-5mb-realistic.xlsx`、`ac14-18mb-realistic.xlsx`、`ac14-20mb-realistic.xlsx` | 按 §5.4 定义的真实行列规模构造（约 100k–150k / 400k / 450k 行 × 10 列；记录 rows×cols/totalCells/fileBytes/decompressedBytes）；不提交，运行时生成 | AC14、AC10（5 MB 档）、性能 |
| `ac14-18mb-longtext.xlsx` | 较少行数（如 20k 行 × 10 列）+ 长备注文本达到约 18 MiB；**单独计时** | AC14 性能报告（长文本形态） |
| `ac16-empty-cols.xlsx` | 按 PM Q2 方案 B：A=区域、B=品类、**C=无列名空列（位于列 B 与列 D 之间，扫描范围内）**、D=销售额、E=备注（有列名但整列为空 → 空列）、**F=仅带格式、无数据的空尾列（最右侧，超出扫描范围）**；另可用 `!ref`/样式扩展至 F 验证忽略规则 | AC16 |
| `ac17-text-only.xlsx` | 仅文本列（无合格指标列）+ 一个命名空列 + 某列缺失 ≥5% | AC17 |
| `ac18-empty-d1.xlsx` | 1000 行中 5 行区域为空、销售额有值；其余 995 行区域非空 | AC18 |
| `ac19-region-cost.xlsx`、`ac19-region-ratio.xlsx`、`ac19-region-price.xlsx`、`ac19-ratio-only.xlsx` | 分别仅含「区域+成本」「区域+利润率」「区域+单价」「仅利润率一列」 | AC19 |
| `ac20-numeric-only.xlsx` | 仅含「销售额」「成本」两列 | AC20 |
| `dup-columns.xlsx` | 同 Sheet 两列同名「销售额」（如 C 列与 F 列，均可加总/不同数值），验证展示名 `销售额（C列）` / `销售额（F列）` 与洞察消歧 | 重复列名可复核（P2-4） |
| `totalm-negative.xlsx` | totalM < 0 的销售/退货列，验证占比 `—` 不带 `%` | A7/P2-2 |
| 护栏夹具（测试运行时生成/内存构造） | ZIP 中央目录解压总和超限（高压缩比 XML）、`<dimension>` 缺失且 `<c` 计数超阈值（不误计 `<cols>`）、`<dimension>` 交叉校验（夸大/低估回退 `<c` 计数；基于条目**实测解压字节**而非伪造中央目录声明值）、实际流式解压字节上限、**稀疏远列包围盒（A+XFD 6000 行：dimension 声明/缺失/低估三种变体，`maxCol×maxRow` 超 6M 在 `XLSX.read` 前返回 `FILE_TOO_COMPLEX`）**、**多 Sheet 低估 dimension + 伪造中央目录大小触发 6M 总预算（扫描中提前中止）**、**损坏 deflate 数据（`ac7-corrupt-deflate.xlsx` 映射 `CORRUPT_FILE` 不可重试）**、xls 加密 OLE 标记/FilePass 加密 BIFF8 xls（`ENCRYPTED_FILE`）/损坏 OLE/流大小校验（P2-7 简化不做 BIFF 扫描）、损坏 ZIP；断言超限时 `XLSX.read` 未被调用 | 解析前护栏（P1-2/P2-5/P2-7/BIGDATA-3/BIGDATA-4/审查 P2-2/P3-3） |
| 其他规则边界（内存构造） | 80% 类型阈值（4/5、8/10、3/5 对照）、日期列/日期字符串/时区边界、`01/02/2024` 视为文本、`0 字节`、`totalM<0`、并列、空表头有数据占位列、表头行 1–10、`.xls` 样本、跨行合并表头、单列缺失 >30% 警示、命名空列不触发缺失率/洞察 | 单测/组件 |

## 3. 单元测试清单（Vitest）

### 3.1 解析前护栏与解析（`parse/`）
- **护栏前移（P1-2/P2-5/P2-7）**：对 `XLSX.read` 使用模块 mock/spy，断言以下情况抛 `FILE_TOO_COMPLEX`/`CORRUPT_FILE` 且 **`XLSX.read` 调用次数为 0**：ZIP 声明/实际解压总和超限；`<dimension>` 估算单元格超限；`<dimension>` 缺失时流式 `<c` 计数超限提前中止；`<dimension>` 夸大/低估时交叉校验回退 `<c` 计数；实际解压字节超上限；xls 加密 OLE 标记/损坏 OLE/流大小校验。边界：等于阈值通过（由小阈值注入测试）。fixture 实测：`tests/perf/guard-smoke.ts` 对真实 5/18/20 MB 与长文本夹具执行护栏冒烟并写入 `report.json`。
- 魔数与加密：ZIP/OLE/未知魔数；加密 OLE → `ENCRYPTED_FILE`；0 字节在主线程映射 `CORRUPT_FILE`。
- 空值判定：`null`/`""`/纯空白/空单元格；`N/A`、`—`、`-` 不是空值，是文本且非数值。
- 数值解析：整数、小数、负数、千分位、前后空白；拒绝货币符号、百分号、括号负数、`abc`；数值单元格 `NaN/Infinity` 不参与。
- 日期解析：日期格式数值单元格（Excel 序列号，UTC 日期边界不偏移一天）→ 日期；字符串 `2024-01-05`、`2024/1/5`、`2024年1月5日` 及带时间 → 日期；`01/02/2024` 视为文本；日期单元格不计入数值比例。
- 列类型阈值：恰好 80% 命中 numeric（整数比较）；低于 80% 且日期 ≥80% → date；否则 text；全空 → empty；空列 → `isNamedEmpty`。
- **扫描范围（AC16 方案 B）**：最右非空列之外的仅格式空尾列（即使 `!ref`/样式扩展）完全忽略（不计列数、不计 skipped、不提示）；扫描范围内无列名空列计入 `skippedUnnamedEmptyCols` 且不计入列数；命名空列计入列数并标「空列」、不参与缺失率排名/洞察；空表头有数据 → 占位名 `列D` + 提示。
- 空行：数据区空行跳过并计数、末尾空行不计；`headerRow` 超出最大非空行 → `no_data`。
- 表头异常三条件：条件 1（单格）、条件 2（数值占比 ≥50%，恰好 50% 命中）、条件 3（行 1 非空数 ≤ 行 2 的 50%，恰好 50% 命中）；改为第 2 行后不再命中；表头行 1–10 生效。
- 合并表头检测：跨行 merged range 触发 `MERGED_HEADER_UNSUPPORTED`；单行合并（横向）不触发。
- 重复列名：`assignDisplayNames` 唯一名保持原样、重复名全部追加 `（{列字母}列）` 且互不重复；占位列不加后缀。
- 稀疏远列（BIGDATA-3）：A1:XFD5 小规模稀疏可通过护栏，`extractSheet` 仅对实际列分配存储、`skippedUnnamedEmptyCols=16382`；A1:XFD6001 在 `XLSX.read` 前 `FILE_TOO_COMPLEX`。
- 底层解压异常（BIGDATA-4）：破坏 deflate 压缩数据（`ac7-corrupt-deflate.xlsx` 与随机位翻转变体）抛 `AppError('CORRUPT_FILE')`，`XLSX.read` 零调用、不可重试、UI 无重试按钮。
- 多 Sheet 顺序与独立；`.xls` 样本可解析；公式缓存值读取、无缓存值视为空。

### 3.2 统计、选择、格式化（`analyze/`、`format/`）
- 数值统计：sum/mean/min/max 精确十进制；排除空值与非数值；`participatingRows`、`nonNumericCount`、示例前 3 个不同值保序；1M 数值单元格 BigInt 回退（如启用）与 big.js 结果逐字一致。
- Top3：次数降序、并列首次出现顺序、取前 3；`ratio` 为 `{numerator: count, denominator: nonEmptyCount}`。
- `Ratio` 与格式化：`formatRatioPercent` 处理 `3/40 → 7.5%`、`7/200 → 3.5%`、`1/20 → 5.0%`、`1/3 → 33.3%`；`formatNumber` `ROUND_HALF_UP` 边界（`1.005 → 1.01`、`-1.005 → -1.01`、`2.675 → 2.68`）、千分位、计数整数；禁止出现 `NaN`/`Infinity`/`—%`。
- M 选择：关键词组优先级 1→2→3；同组列顺序；排除项优先于关键词（利润率、销售成本、销售单价、订单编号、日期/时间等）；无关键词回退取 `nonEmptyCount` 最大且未排除，并列列顺序；无合格列 → null；候选参与行数 0 → null。
- D 选择：候选条件（text、unique 2–50 含边界、非全行唯一、非标识列名）；唯一值=1 或 51 不入选；关键词组优先级与列顺序；仅 1 个关键词命中时由未命中候选补足 D2（A5）；全未命中按列顺序取前 2；无候选 → null。
- `no_data`：`columns=[]`、无除零、`missingRate` 不计算、不标空列、0 洞察、`insightStatus='no_data'`。

### 3.3 洞察规则矩阵（`analyze/insights.ts`）
逐条断言 `kind`、`order`、`text`、`trace` 与条数：
- **手算黄金 G1–G3**：精确断言 `golden-cases.md` 中 G1/G2/G3 的完整文本与统计（含 80% 阈值、并列、D1 为空分母、5% 边界、`totalM==0` 的 `—` 无 `%`）。
- 洞察 1：最高分组、并列首次出现顺序；D1 为空行不参与排名但计入 `totalM` 分母；仅 D1 为空/无非空分组有有效 M → 跳过洞察 1，3c 可递补；`totalM > 0` 正常百分比、`totalM <= 0`（0 与负数）输出 `占全部 {M} 合计的 —`（无 `%`）。
- 洞察 2：必输出；均值 = 合计 ÷ 参与行数；列名为 `displayName`。
- 洞察 3：a 缺失率 ≥5%（恰好 5% 命中、4.8% 不命中；整数比较；并列列顺序；排除命名空列；`Ratio` 交叉相乘排序）；b 非数值 ≥5 且参与行数 >0（恰好 5 命中、4 不命中；取数量最多，并列列顺序；示例≤3 去重保序）；c D2 分组同洞察 1 口径与分母（含 totalM≤0 规则）；d 无第 3 条；a/b/c 优先级（a 命中不输出 b/c，b 命中不输出 c；缺失+非数值叠加时 a 胜出）。
- 无指标兜底：有 D1 → 恰好 1 条 `category_distribution`，`k` 与分母（含空 D1 行）口径正确、并列首次出现顺序；无 D1 → 0 条 + `insightStatus='no_metric_no_dimension'`；不执行洞察 3 a/b/c；成本/利润率/单价文件不产生数值合计/均值洞察。
- 重复列名：洞察 1/2/3 与兜底文本中的列名均使用 `displayName`（`销售额（C列）` 等），且同 Sheet 重复列展示名互异。
- 条数不变量：有 M 时 1–3 条且必含洞察 2（仅数值列 AC20 仅 1 条）；无 M 有 D1 时 1 条；无 M 无 D1 时 0 条；多 Sheet 独立且 `sheetName` 正确。

### 3.4 静态隐私门禁（P1-5）
- **源码扫描单测**（覆盖 `src/**`，含 `src/worker/**`）：解析 AST/正则扫描禁止出现对 `localStorage`、`sessionStorage`、`indexedDB`、`caches`、`document.cookie`、`fetch`、`XMLHttpRequest`、`WebSocket`、`EventSource`、`navigator.sendBeacon`、`importScripts`、动态 `import()` 非字面量/远程 URL、`eval`、`new Function` 的调用或引用（允许注释与测试桩白名单文件明确排除）。
- **ESLint 规则**：`no-restricted-globals`/`no-restricted-properties`/`no-restricted-syntax` 同步配置，`npm run lint` 失败即阻断。
- 依赖与构建产物：`verify-deps.mjs` 校验 `vendor/` SheetJS 版本（≥0.20.2）与 SHA-256、LICENSE 存在；扫描 `dist/**/*.{html,js,css}` 不含外部 `http(s)://` 资源引用（允许许可证/本地地址）。

## 4. 验收标准（AC）→ 测试映射（PRD v0.6）

| AC | 场景 | 测试层与断言 | 夹具 |
| --- | --- | --- | --- |
| AC1 | 上传 AC1 样例 | E2E+单测：文件名、Sheet 列表、1000 行/10 列、列名与类型、空值数、跳过空行数、参与统计行数；数值统计与 Top3 与 `expected.json` 一致；洞察恰为 3 条，顺序/字段/结构/口径与 PRD 样例推演一致，数值与期望一致 | `ac1-sales-1000.xlsx` + expected |
| AC2 | 洞察可复核 | 单测+E2E：每条洞察含来源 Sheet、列名（displayName）、具体数值；`trace` 可回溯到源数据；无「表现最好」等价值判断或不可复核表述；重复列名场景凭列字母区分 | AC1、AC3a、AC4、AC18、AC19、`dup-columns` |
| AC3a | 有数据列缺失率 ≥5% | 单测+E2E：洞察 3 为缺失提示（50 行/5.0%/总 1000 行）；概览空值数与参与统计行数已剔除空值 | `ac3a-missing-5pct.xlsx` |
| AC3b | 有数据列缺失率 <5% | 单测+E2E：概览显示空值数与占比；洞察区无该缺失提示、不占洞察名额 | `ac3b-missing-lt5pct.xlsx` |
| AC4 | 数值列混入 10 个 N/A/— | 单测+E2E：概览警示该列 10 个非数值已排除、统计不受影响；无 ≥5% 缺失列时洞察 3 输出非数值提示（示例≤3）；同时有缺失 ≥5% 列时洞察 3 为缺失提示、非数值仅在概览；参与统计行数减少 10 | `ac4-nonnumeric-10.xlsx`、`ac3-ac4-combined.xlsx` |
| AC5 | 表头异常文件 | 单测+E2E：单格标题样例与说明行样例均提示「疑似表头识别异常」并展示识别表头行；指定第 2 行为表头重新解析后列名与统计正确（警示消失）；条件 2 数值标题行单测覆盖 | `ac5-*` |
| AC6 | 多 Sheet 均有销售额/区域 | 单测+E2E：概览分别展示两 Sheet；每个 Sheet 各自洞察并标注来源 Sheet；不合并统计 | `ac6-multi-sheet.xlsx` |
| AC7 | `.txt`、损坏、加密文件 | E2E+单测：明确错误文案与下一步指引，无任何分析结果区域；0 字节文件同样给出 `CORRUPT_FILE` 提示且无部分状态 | `ac7-*`（含 0 字节） |
| AC8 | 空工作簿/仅表头 | E2E+单测：提示无数据、不输出洞察、不标「空列」；多 Sheet 中空 Sheet 标注「无数据」且有数据 Sheet 正常 | `ac8-*` |
| AC9 | >20 MB 文件 | E2E：上传前即报超限并建议拆分，不进入处理、不展示结果 | `ac9-over-20mb.xlsx`（运行时生成） |
| AC10 | ≤5 MB 计时、阶段反馈、中断/失败 | E2E+性能：阶段按顺序可见（read→parse_sheet→overview→insights 开始/结束）与等待提示；≤5 MB 端到端 ≤15 s；**无崩溃/OOM**（`page.on('crash')` 未触发、峰值内存不超护栏）；注入 Worker 失败/超时后显示错误与重试入口，重试无需重选文件；无部分结果 | `ac10-flow.xlsx`、`ac14-5mb-realistic.xlsx` |
| AC11 | 重新开始 / 上传新文件 | E2E：先弹确认；取消保持原状态；确认后页面回到空白初始页、无旧结果残留、显示「已清除 / 已重新开始」确认；处理中同样可触发并中止 | AC1 文件 |
| AC12 | 断网使用 | E2E：**页面加载完成后** `context.setOffline(true)`，上传—解析—概览—洞察全流程可用；断言零外部请求（含 Worker 发起）；无 CSP 违规 | AC1 文件 |
| AC13 | 数值格式 | 单测+E2E：金额/统计值 2 位小数+千分位；百分比 1 位小数（经 `Ratio`）；计数整数；`totalM<=0` 占比 `—` 无 `%` | AC1、AC3a、golden G1–G3 |
| AC14 | 5–20 MB 真实行列规模文件 | 性能+E2E（参考环境，见 §5.4）：夹具为真实行列规模（18 MB 档约 400k×10，记录 rows×cols/totalCells/fileBytes/decompressedBytes；20 MB 档 ≤20 MiB）；阶段可见；≤45 s 正常、45–60 s 记录并进入优化路径、>60 s 暂停并同步 PM（测试在 >60 s 时标记失败/阻断并输出报告）；≤60 s 展示结果且无崩溃；峰值 JS 堆/RSS 不超护栏并写入 `report.json`；90 s 硬超时路径用 Playwright clock 注入验证错误与重试、无部分结果；长文本夹具单独计时并报告 | `ac14-18mb-realistic`、`ac14-20mb-realistic`、`ac14-18mb-longtext` |
| AC15 | 关闭/刷新后重新打开 | E2E：结果页 `page.reload()` 后为空白初始页，无旧结果、无旧文件信息；存储 API 零调用 | AC1 文件 |
| AC16 | 扫描范围内无列名空列 + 最右仅格式空尾列 | 单测+E2E：fixture 含 A 区域、B 品类、C 无列名空列（B 与 D 之间）、D 销售额、E 备注（有列名整列为空）、F 仅格式空尾列；断言：C 不计入列数、`skippedUnnamedEmptyCols=1` 并展示「已跳过 1 列无列名空列」；F 忽略（不计数、不提示，即使 `!ref` 扩展）；E 计入列数并标注「空列」、不参与缺失率排名、不进入洞察 | `ac16-empty-cols.xlsx` |
| AC17 | 纯文本无指标列 + 命名空列/缺失 ≥5% | 单测+E2E：只输出 1 条类别分布兜底；命名空列/缺失提示仅在概览；不输出数值类洞察 | `ac17-text-only.xlsx` |
| AC18 | D1 为空的 5 行 | 单测+E2E：空 D1 行不参与最高分组排名但计入洞察 1 占比分母；占比与全量销售额合计人工复核一致（期望 JSON 精确断言） | `ac18-empty-d1.xlsx` |
| AC19 | 仅区域+成本 / 区域+利润率 / 区域+单价 / 仅利润率 | 单测+E2E：前三种无成本/比率/单价的合计、均值或「表现最好」结论，仅输出 1 条类别分布兜底；仅利润率单列不输出洞察且洞察区显示「未识别到可汇总的数值指标或可分组维度，仅展示概览」 | `ac19-*` |
| AC20 | 仅销售额+成本两列 | 单测+E2E：洞察 1 跳过、仅输出洞察 2 一条（销售额合计、均值、参与行数）；页面正常展示、不报错、无空洞察区 | `ac20-numeric-only.xlsx` |

## 5. 关键专项测试设计

### 5.1 组件与状态机测试
- reducer：每个动作在合法/非法状态下的迁移；`runId` 不匹配事件丢弃；超时定时器在成功/错误/重置后清理；重试复用 File（不触发选择器）；不可重试错误不保留 File；`CONFIRM_CLEAR` 后状态完全为 `idle`。
- 组件：结果页按 Sheet 渲染概览/警示/洞察；无指标无维度显示未识别文案；无数据显示「无数据」且无列概览/空列标记；命名空列「空列」标记与跳过 N 列提示；重复列名展示 `displayName`；大文件等待提示文案；确认框文案与按钮；错误页展示文案+下一步+重试按钮（按错误码）；Toast「已清除 / 已重新开始」；所有用户文本均来自 `copy/zh-CN.ts`。

### 5.2 超时与失败注入（无需生产测试后门）
- **超时**：E2E 用 Playwright `page.clock.install()` 控制 90 s 计时器；`page.addInitScript` 将 `Worker` 替换为不发送任何消息的桩，推进 90 s 后断言：显示超时错误、重试按钮出现、无部分概览/洞察；重试时恢复真实 Worker 并复用同一文件（记录 filechooser 未再次触发）。
- **Worker 失败**：`addInitScript` 让 Worker 立即 `postMessage` 错误或触发 `error` 事件，断言 `WORKER_FAILED` 错误与重试；损坏/加密/0 字节/超护栏文件走对应错误码且不展示部分结果。
- **重试**：E2E 监听 filechooser / `setInputFiles` 次数，重试后仍为 1 次；成功后展示结果。

### 5.3 隐私与离线专项（覆盖 Worker 作用域，P1-5）
1. 生产构建（`npm run build`）由 `server/launch.mjs --no-open --port 0`（`--port 0` 合法=系统分配端口，P2-3）启动于 `127.0.0.1`；
2. 静态门禁（§3.4）：ESLint + 源码扫描单测覆盖 `src/`（含 `src/worker/`）禁止存储/网络/动态导入 API；
3. Playwright `context.route` 监听/记录所有请求（含 Worker 发起的网络请求）：只允许 `http://127.0.0.1:{port}` 下的同源静态资源 GET；任何其他 URL/协议/方法即失败；
4. 显式请求 Worker 脚本并断言其响应头含 `Content-Security-Policy` 且包含 `connect-src 'none'`、`worker-src 'self'`；页面与 Worker 加载后 `securitypolicyviolation` 数为 0；
5. `addInitScript` 对页面上下文 `localStorage.setItem`、`sessionStorage.setItem`、`indexedDB.open`、`document.cookie` setter、`caches.open`、`navigator.sendBeacon`、`fetch`、`XMLHttpRequest.prototype.open`、`WebSocket` 打点，断言应用代码路径零调用（`addInitScript` 不注入 dedicated Worker，Worker 侧由静态门禁 + 构建产物扫描 + `context.route` 兜底）；
6. **离线步骤（P2-2 方案①：页面加载预加载 Worker chunk）**：先加载页面与静态资源（等待 Worker chunk `excel.worker-*.js` 响应完成，断言其响应头 CSP 含 `connect-src 'none'` 与 `worker-src 'self'`）→ 再 `context.setOffline(true)` → 上传 AC1 文件完成解析/概览/洞察，断言成功（AC12）；Worker 发起的任何外部请求会被 `context.route` 与 CSP 双重拦截；
7. 刷新/关闭重新打开为空白初始页（AC15）；
8. 构建产物扫描：`dist/**/*.{html,js,css}` 无外部 `http(s)://` 资源引用；`scripts/release-checks.mjs` + `release.test.ts` 断言生产构建特征（无 `react.development`/`jsxDEV`/构建机绝对路径/`.map`，且在 `NODE_ENV=test` 下构建仍为生产构建，BIGDATA-5）；静态服务器仅响应 GET/HEAD（POST 返回 405）；`verify-deps.mjs` 通过。

### 5.4 性能与内存测试（`npm run test:perf`；参考环境，PM Q3）
- **前置门禁**（T7 前）：
  1. `scripts/verify-deps.mjs` 通过（SheetJS 版本/哈希/LICENSE）；
  2. `scripts/bench-numeric.mjs`：1M 数值单元格解析+合计/min/max ≤3.0 s（否则切换 BigInt 缩放回退并全量回归）。
- **环境记录**：运行 `scripts/cpu-bench.mjs` 并采集 CPU 型号、核数、内存、OS、Chrome、Node 版本，写入 `tests/perf/report.json`；参考基线为 Apple M1 级（8 核/16 GB）macOS + Chrome 最新稳定版。
- **夹具**：`scripts/gen-fixtures.mjs` 生成真实行列规模夹具并输出元数据（rows、cols、totalCells、fileBytes、decompressedBytes、sheetCount、form）：
  - 5 MB 档约 100k–150k 行 × 10 列（≤15 s）；
  - 18 MB 档约 400k 行 × 10 列、20 MB 档约 450k 行 × 10 列（≤60 s，≤45 s 理想；文件 ≤20 MiB）；
  - 长文本形态约 18 MiB（较少行数 + 长备注）**单独计时并报告**。
- **测量**：生产构建 + Playwright Chromium；从文件选择确认到 `analysis-result`/洞察渲染完成；每档 3 次取中位数并记录 min/max；采集阶段 `timings`（arrayBufferMs/guardMs/xlsxReadMs/parseSheetsMs/overviewMs/insightsMs，P2-4）、主线程渲染耗时；页面 JS 堆经 CDP `Performance.getMetrics`、Worker JS 堆经 `Target.attachToTarget` + `Runtime.getHeapUsage` 采样合并为 `jsHeapPeakMB`，并采样浏览器进程树 RSS 峰值；监听 `page.on('crash')`。
- **断言**：
  - 真实形态：5 MB ≤15 s；18/20 MB ≤60 s；**45–60 s 标记 `needsOptimization=true` 并在报告/验收中触发优化路径（不得静默通过）；>60 s 测试失败并提示必须暂停并同步 PM**；
  - 全程 `crashed=false`；`jsHeapPeakMB ≤ 1024`（初值，T7 校准后以校准值为准）；`browserRssPeakMB ≤ 2048`；解析前护栏未被合法夹具触发（元数据 `decompressedBytes < 200 MB`、`totalCells < 6,000,000`）；
  - 长文本形态：单独记录耗时/内存/是否崩溃，若 >60 s 同样进入优化路径并同步 PM；
  - 报告写入 `tests/perf/report.json`（含环境、元数据、各阶段耗时、峰值内存、是否触发优化路径）并回填 nfr.md §2.7 实测表。
- 性能测试不放进普通 CI 必过门禁（机器抖动），在参考环境于 T7/发布前执行；CI 仅对 AC1 小文件冒烟（<15 s 的宽松断言）。

### 5.5 确定性/幂等测试
- 同一输入连续运行两次，`WorkbookAnalysis` 深度相等（忽略 `elapsedMs`/`timings`）；`runId`、时间不影响结果；
- 重试/重新解析同表头行得到相同结果；比例舍入与 `ROUND_HALF_UP` 边界跨平台一致。

### 5.6 启动与发布包测试（`tests/launcher` + T9/T8，PRD v0.6 启动体验）
1. **发布包离线运行**：`npm run release` 生成 `release/excel-data-agent/`；复制到干净临时目录（无 `node_modules`、无源码），断网下运行 `node server/launch.mjs --no-open --port 0` 或脚本，页面可加载并完成 AC1；断言包内含 `dist/`、`server/`、`start.command`、`start.bat`、`启动说明.txt`、`THIRD_PARTY_NOTICES.md`。
2. **`launch.mjs` 单测（可编程接口 + CLI 子进程）**：
   - 端口顺延：先占用 `4173`，启动器输出实际端口 `4174`、stdout 含实际地址与顺延提示；绑定地址为 `127.0.0.1`；
   - 连续占用：占用 4173–4174 → 选 4175；全部不可用时由系统分配；
   - `--no-open`：不调用 opener（通过 mock PATH 中的 `open`/`start`/`xdg-open` 桩断言零调用）；
   - 自动打开：未传 `--no-open` 时 opener 收到实际 URL（与监听端口一致）；
   - 非法 `--port` 回退默认；SIGINT 优雅退出。
3. **一键脚本**：
   - macOS：干净目录直接运行 `./start.command`（测试中传 `--no-open`）可启动；PATH 去除 node 时输出含「Node.js」与版本要求的可操作中文提示、非 0 退出并等待确认（测试注入非交互环境跳过 `read` 或超时断言）；假 node（报告 18.x）触发低版本提示；
   - Windows：`start.bat` 逻辑用 `cmd.exe` 在 CI `windows-latest`（若 Actions 可用）或人工 Windows 环境验证：缺 node/低版本提示与 `pause`、正常启动；静态检查脚本包含 `chcp 65001`、版本检查与 `pause`；
   - 缺少 `dist/` 时给出使用发布包/构建提示。
4. **README/T8 验收**：README 与 `启动说明.txt` 按业务用户步骤可照做完成：解压 → 双击 → 自动打开浏览器 → 上传 AC1 → 结果展示；固定地址模式 `--port 4173 --no-open` 文档与实测一致。

## 6. CI 门禁

1. `npm run verify:deps`（`vendor/` SheetJS 哈希/版本/LICENSE）
2. `npm run typecheck`（TS strict 零错误）
3. `npm run lint`（含隐私禁用 API 规则）
4. `npm run test`（单元 + 组件 + 静态隐私门禁 + 启动器单测；核心逻辑覆盖率 ≥85%）
5. `npm run build`
6. `npm run test:e2e`（启动生产构建服务器；含隐私/离线/AC 流程）
7. `npm audit --omit=dev`（无未处置高危）
8. 发布前/T7：`npm run test:perf` 于参考环境执行，输出 `tests/perf/report.json` 并回填 nfr.md §2.7；`scripts/bench-numeric.mjs` 通过门禁
9. 可选 Windows job（若 Actions 可用）：运行 `start.bat` 逻辑验证与单测

## 7. 缺陷分级与回归基线

- 任一 AC 失败、出现外部请求/持久化写入（含 Worker）、错误路径展示部分结果或崩溃/OOM、解析前护栏失效（`XLSX.read` 被调用）→ 阻断（P0）。
- 洞察文本与 PRD 模板/口径不一致（含重复列名、`totalM<=0`、`Ratio` 舍入）、并列与分母错误 → 阻断（P0）。
- 启动脚本缺失 Node 提示/端口顺延/自动打开异常 → 阻断（P0，PRD v0.6 启动体验）。
- 任何规则/口径修复必须补充对应单测夹具与黄金断言，防止回归；`tests/fixtures/expected.json`、`design/golden-cases.md` 与 `design/data-model.md` 同步更新。

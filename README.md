# Excel Data Agent（MVP-0）

面向业务用户的**本机浏览器端** Excel 数据洞察工具：上传单个 `.xlsx` / `.xls`（≤20 MB，多 Sheet）后，在本机完成解析、数据概览与确定性规则洞察；**文件不上传、不调用外部服务或模型、无遥测、断网可用、不持久化**。

- 设计文档（单一事实源）：`design/`（含 `golden-cases.md`、评审修订对照、`adr/`）
- 实现与评审 P2 闭环记录：`design/summary.md §9`
- 性能与内存报告：`tests/perf/report.json`、`tests/perf/latest-summary.md`

## 功能概览

1. **一键启动体验**：`npm run release` 生成预构建发布包 `release/excel-data-agent/`，业务用户解压后双击 `start.command`（macOS）或 `start.bat`（Windows）即可，启动后自动打开浏览器；缺 Node.js（≥20）给出可操作中文提示；端口占用自动顺延并展示实际地址。
2. **文件输入**：`.xlsx` / `.xls`，大小上限 20 MiB（`20 × 1024 × 1024` 字节）；支持多 Sheet；默认首行为表头，支持指定表头行 1–10 重新解析。
3. **数据概览**：文件名、Sheet 列表、行数/列数、列显示名（重复列名按 `{列名}（{列字母}列）` 消歧）、推断类型（数值/日期/文本/空列）、缺失数量与占比、数值统计（合计/均值/最小/最大/参与统计行数）、文本 Top 3、跳过空行数、跳过的无列名空列数、数据质量警示。
4. **自动洞察**（每 Sheet 独立、确定性、可人工复核）：
   - 有指标列时最多 3 条（最佳分组 → 整体规模 → 质量提示或次选维度），至少 1 条（整体规模）；
   - 无指标列时最多 1 条类别分布兜底，或显示「未识别到可汇总的数值指标或可分组维度，仅展示概览」；
   - 无数据 Sheet 标注「无数据」，不输出洞察。
5. **等待反馈与恢复**：阶段进度（读取文件 → 解析 Sheet x/y → 生成概览 → 生成洞察）+ 大文件等待提示；90 秒硬超时中止并保留文件可重试；任意时点「重新开始 / 上传新文件」确认清除。
6. **隐私与安全**：纯浏览器 SPA + Web Worker；静态服务器仅绑定 `127.0.0.1`、仅 GET/HEAD、所有响应（含 Worker 脚本）带 CSP（`connect-src 'none'`、`worker-src 'self'` 等）；源码静态门禁 + ESLint 规则禁止存储/网络/动态执行 API（含 `src/worker/`）；不持久化任何用户数据，刷新/关闭即清空。

## 快速开始

### 方式 A：业务用户（发布包，无需命令行）

```bash
npm ci
npm run build
npm run release        # 生成 release/excel-data-agent/
```

将 `release/excel-data-agent/` 复制到目标机器（仅需 Node.js ≥20，无需 `node_modules`、构建或网络）：

- **macOS**：双击 `start.command`。首次运行若提示「无法打开…」/「已损坏」：右键 → 打开 → 仍要打开，或终端执行 `xattr -d com.apple.quarantine start.command`。
- **Windows**：双击 `start.bat`。若弹出 SmartScreen：点击「更多信息」→「仍要运行」。
- 详细说明见 `启动说明.txt`。

### 方式 B：技术同事固定地址模式（供用户测试）

```bash
npm ci
npm run build
node server/launch.mjs --port 4173 --no-open
# 或：npm start -- --port 4173 （npm start 默认带 --no-open）
```

终端会显示实际地址（如 `http://127.0.0.1:4173`）；业务用户在同一台机器浏览器直接打开该地址。服务仅监听 `127.0.0.1`，跨机器访问不在本期范围。

### 方式 C：开发模式

```bash
npm ci
npm run dev            # Vite 开发服务器
```

## 开发与测试命令

| 命令 | 说明 |
| --- | --- |
| `npm run dev` | Vite 开发服务器 |
| `npm run build` | 生产构建到 `dist/`（无 source map、无内联脚本/样式，复制 `THIRD_PARTY_NOTICES.md`） |
| `npm run typecheck` | TypeScript strict 类型检查 |
| `npm run lint` | ESLint（含隐私禁用 API 规则） |
| `npm test` | Vitest 单元/组件/静态隐私门禁/启动器/发布包测试 |
| `npm run test:coverage` | 覆盖率（核心 `src/core/**` 阈值 ≥80%） |
| `npm run test:e2e` | Playwright Chromium E2E（AC1–AC20、隐私/离线/超时/重置/启动器发布包） |
| `npm run test:perf` | 性能与内存基准（`scripts/perf-bench.mjs`，生成 `tests/perf/report.json`） |
| `npm run verify:deps` | 校验 `vendor/` SheetJS 版本/SHA-256/LICENSE 与第三方声明 |
| `npm run bench:numeric` | big.js 1M 数值单元格微基准（门禁 ≤3.0 s） |
| `npm run cpu:bench` | 确定性单核基准（写入性能报告） |
| `npm run fixtures` | 生成 AC/黄金样例夹具与独立期望 `tests/fixtures/expected.json` |
| `npm run release` | 组装发布包 `release/excel-data-agent/` |

> E2E 首次使用需安装 Playwright 浏览器：`npx playwright install chromium`。

### 性能夹具生成与基准

```bash
node scripts/gen-fixtures.mjs --perf tests/perf/generated   # 生成 5/18/20 MB 与长文本夹具（未提交）
npx vite-node tests/perf/guard-smoke.ts tests/perf/generated # 解析前护栏冒烟
npm run build && npm run test:perf                           # 3 次中位数 → tests/perf/report.json
```

实测（参考环境 Apple M1 / 8 核 / 16 GB / macOS / Chrome 140 / Node 24；详见 `tests/perf/latest-summary.md`）：

| 夹具 | 行×列 | 文件 MiB | 端到端中位数 | JS 堆峰值 | RSS 峰值 | 结果 |
| --- | --- | --- | --- | --- | --- | --- |
| 5 MB 真实 | 110,000×10 | 4.95 | 2,781.1 ms（≤15 s） | 96.4 MB | 586 MB | 通过 |
| 18 MB 真实 | 400,000×10 | 18.10 | 8,447 ms（≤60 s） | 290.5 MB | 947.2 MB | 通过 |
| 20 MB 真实 | 438,000×10 | 19.85 | 9,510.3 ms（≤60 s） | 305.5 MB | 978.2 MB | 通过 |
| 18 MB 长文本 | 20,000×10 | 18.53 | 4,630.7 ms（单独计时） | 303.5 MB | 830.6 MB | 通过 |

- 护栏阈值（集中常量）：解压 > **200 MB**、估算单元格 > **6,000,000** 或稀疏远列包围盒 `maxCol × maxRow > 6,000,000`（`MAX_BOUNDING_CELLS`）→ `FILE_TOO_COMPLEX`，且不调用 `XLSX.read`；实测合法夹具全部通过（20 MB 夹具解压 144.61 MiB / 4,380,010 单元格 / 包围盒 4,380,010），阈值保留；稀疏远列 A+XFD（6000 行）在 `XLSX.read` 前被拒。
- 内存验收护栏：页面+Worker JS 堆 ≤1024 MB、浏览器 RSS ≤2048 MB、无崩溃；均满足。
- big.js 1M 微基准 ≤ 3.0 s 门禁（未启用 BigInt 回退）。
- 发布包生产校验：`scripts/release-checks.mjs` 检查 dist 无 `react.development`/`jsxDEV`/构建机绝对路径/source map；`vite.config.ts` 在 `NODE_ENV=test` 下仍强制 production 构建。

## 架构与目录

```text
├── design/                  # SDD 文档（summary/architecture/api/data-model/nfr/test-strategy/tasks/golden-cases/adr）
├── server/{serve.mjs, launch.mjs}  # 零依赖回环静态服务器（CSP）与启动器（端口顺延/自动打开/--port/--no-open）
├── src/
│   ├── core/                # 纯函数核心：types/errors/format/parse/analyze/pipeline（不依赖 DOM/React）
│   ├── worker/excel.worker.ts       # Worker 入口（护栏→解析→统计→洞察）
│   ├── state/               # analysisReducer / analysisController / workerClient
│   ├── ui/ + app/           # React 展示组件（仅渲染状态，不做统计/格式化计算）
│   └── copy/zh-CN.ts        # 所有用户可见文案（错误/提示/等待/清除确认）
├── scripts/                 # 夹具生成/单核基准/数值微基准/依赖校验/发布包/性能基准
├── tests/{unit,component,e2e,launcher,perf,fixtures}
├── vendor/xlsx-0.20.3.tgz   # SheetJS 固定版本归档（SHA-256 记录于 vendor/README.md）
├── start.command / start.bat / 启动说明.txt / THIRD_PARTY_NOTICES.md
└── .github/workflows/ci.yml
```

关键设计要点：

- **解析前护栏**（`src/core/parse/guard.ts`）：压缩包中央目录 + 逐条目流式解压累计实际解压字节；`<dimension>` 与中央目录未压缩大小交叉校验，不可靠时流式 `<c` 计数；`.xls` 校验 OLE CFB 目录/加密标记/流大小；超限不调用 SheetJS。
- **数值精度**（`src/core/format/numbers.ts`、`src/core/analyze/stats.ts`）：`big.js` + `ROUND_HALF_UP`，统计值以规范十进制字符串传递，比例使用整数比 `Ratio`；`formatRatioPercent` / `formatPercentRatio` 返回纯数值字符串，洞察模板保留 `%`（评审 P2-1 方案 B）。
- **确定性洞察**（`src/core/analyze/insights.ts`）：唯一生成洞察文本的位置；模板与 `design/data-model.md §5` 逐字一致；手算黄金样例 `golden-cases.md` G1–G3 在 `tests/unit/golden.test.ts` 硬编码全等断言。
- **Worker 预加载**（评审 P2-2）：页面加载时预创建空闲 Worker → 立即请求同源 Worker chunk，确保「页面加载后切换离线」的 AC12 流程可用；首次运行使用该 Worker，之后每次运行新建并 `terminate()`。
- **超时与重试**：主线程 90 s 定时器 + `terminate()`；可重试错误（`TIMEOUT`/`WORKER_FAILED`/`INTERNAL_ERROR`）保留 `File`，重试无需重新选择。

## 验收对照（AC1–AC20）

| AC | 测试覆盖 |
| --- | --- |
| AC1 / AC2 / AC13 | `tests/e2e/ac.spec.ts`（AC1、AC13、AC18、负数占比）、`tests/unit/pipeline.test.ts`（expected.json 交叉校验）、`tests/unit/format.test.ts` |
| AC3a / AC3b / AC4 | `tests/e2e/ac.spec.ts` + `tests/unit/pipeline.test.ts`（夹具 `ac3a-*`、`ac3b-*`、`ac4-*`、`ac3-ac4-combined`） |
| AC5 | `tests/unit/parse.test.ts`（表头异常三条件、合并表头）、`tests/e2e/ac.spec.ts`（重新解析） |
| AC6 | `tests/unit/parse.test.ts`、`tests/e2e/ac.spec.ts`（多 Sheet 独立） |
| AC7 | `tests/unit/parse.test.ts`、`tests/unit/guard.test.ts`、`tests/e2e/ac.spec.ts`（非 Excel/损坏/加密/0 字节） |
| AC8 | `tests/unit/parse.test.ts`、`tests/e2e/ac.spec.ts`（空工作簿/仅表头/多 Sheet 空 Sheet） |
| AC9 | `tests/component/reducer.test.ts`、`tests/e2e/ac.spec.ts`（>20 MB 上传前报错） |
| AC10 / AC14 | `tests/e2e/ac.spec.ts`（阶段可见、Worker 崩溃、90 s 超时注入）、`scripts/perf-bench.mjs` + `tests/perf/report.json`（5/18/20 MB 与长文本性能/内存） |
| AC11 / AC15 | `tests/component/reducer.test.ts`、`tests/component/app.test.tsx`、`tests/e2e/ac.spec.ts`（确认清除、刷新清空） |
| AC12 | `tests/e2e/ac.spec.ts`（离线、请求白名单、Worker 响应头 CSP、存储打点、CSP 违规=0）、`tests/unit/privacy-static.test.ts`、ESLint 规则 |
| AC16 | `tests/unit/parse.test.ts`、`tests/e2e/ac.spec.ts`、`tests/component/app.test.tsx` |
| AC17 / AC18 / AC19 / AC20 | `tests/unit/pipeline.test.ts`、`tests/unit/insights-edge.test.ts`、`tests/e2e/ac.spec.ts` |
| 黄金样例 G1–G3 | `tests/unit/golden.test.ts`（硬编码手算期望全等） |
| 启动/发布包 | `tests/launcher/launcher.test.ts`、`tests/launcher/release.test.ts` |

## 已知限制

- 运行发布包需要系统已安装 **Node.js ≥20**（不处理用户文件，仅提供本机静态服务）；跨机器访问不在本期（仅绑定 `127.0.0.1`）。
- 多级合并表头仅提示不解析；同一工作簿所有 Sheet 共用指定表头行（1–10，A2 默认口径）。
- 单文件上限 20 MiB；超过护栏（解压 >200 MiB、估算 >600 万单元格或包围盒 `maxCol × maxRow` >600 万）返回 `FILE_TOO_COMPLEX` 并提示拆分文件。
- `start.bat` 无法在 macOS/Linux 本地执行：`tests/launcher/launcher.test.ts` 含 Windows-only 实测用例（`cmd.exe /c start.bat` 的缺 Node/18.x 桩/缺 dist/正常启动，POSIX 上跳过），由 `.github/workflows/ci.yml` 的 `windows-scripts` job 在 `windows-latest` 执行；`start.command` 用例在 Windows 上跳过。
- 设计默认口径 A1、A3–A13 如需变更，应先修改 `design/` 再同步代码与测试。

## 第三方许可

见 `THIRD_PARTY_NOTICES.md`（SheetJS 0.20.3 Apache-2.0、big.js MIT、fflate MIT、React MIT）。`vendor/README.md` 记录 SheetJS 来源与 SHA-256。

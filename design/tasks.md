# 实现任务拆解（tasks.md）

## 0. 启动门禁与交付顺序

**门禁（按 PM 指示）**：架构评审复审通过前，**不进入 T2 解析层实现与 T7 性能验收**；T0/T1 可在复审通过后启动（T0 第一步先做 push 权限预检）。本修订已按 PRD v0.6 与评审 P1-1~P1-6、P2-1~P2-8 更新设计。

```mermaid
flowchart LR
  T0["T0 仓库初始化与工程骨架<br/>(push 权限预检 + vendor/CI)"] --> T1["T1 类型/错误/格式化<br/>(Ratio + big.js)"]
  T1 --> T2["T2 解析层<br/>(解析前护栏 + SheetJS + 表头/列)"]
  T1 --> T3["T3 分析与洞察规则<br/>(M/D + 洞察 + 消歧 + no_data)"]
  T2 --> T4["T4 Worker 管线与控制器<br/>(timings/超时/重试/重置)"]
  T3 --> T4
  T4 --> T5["T5 单页 UI 与交互<br/>(等待提示/重复列名/no_data)"]
  T5 --> T6["T6 静态服务器与隐私加固<br/>(CSP 覆盖 Worker + 静态门禁)"]
  T5 --> T9["T9 发布包与一键启动<br/>(start.command/bat/launch.mjs)"]
  T6 --> T9
  T4 --> T7["T7 夹具/单测/E2E/性能验收<br/>(真实规模+内存+big.js 门禁+启动器测试)"]
  T3 --> T7
  T5 --> T7
  T9 --> T7
  T6 --> T7
  T7 --> T8["T8 文档、验收报告与交付"]
  T9 --> T8
```

- **M1 核心规则可验证**：T1–T3 完成，单测覆盖解析/护栏/类型/选择/洞察规则与 G1–G3 手算黄金样例，big.js 1M 微基准通过或已切换 BigInt 回退。
- **M2 端到端可用**：T4–T6、T9 完成，浏览器可完整走通一键启动→上传→阶段→概览→洞察→重解析→重置，发布包离线可运行。
- **M3 验收就绪**：T7–T8 完成，AC1–AC20 E2E、隐私（含 Worker）/离线、真实规模性能/内存验收与文档交付完成。

## 1. 任务清单

| ID | 任务 | 主要产出 | 依赖 | 验收标准 | 对应 PRD / AC |
| --- | --- | --- | --- | --- | --- |
| **T0** | 仓库初始化与工程骨架 | ① 在干净目录 clone 并**预检 git push 权限**（不手动删除共享缓存；失败走 ADR-004 兜底并同步 PM/owner）；② 建 `main` 首提交：`design/`（含 golden-cases）、`README.md`、`package.json`/lock、tsconfig、vite/vitest/playwright 配置、`.gitignore`、`.github/workflows/ci.yml`、`vendor/`（SheetJS ≥0.20.2 归档 + `vendor/README.md` 记录来源/版本/SHA-256/LICENSE）、`scripts/verify-deps.mjs`、启动脚本占位、`server/`/`src/` 占位；配置脚本 `dev/build/start/serve/release/typecheck/lint/test/test:e2e/test:perf/verify:deps` | — | push 权限验证结论已记录；空仓库可按 ADR-004 建 `main` 并推送（或已启动兜底）；`npm ci` 不访问外部主机获取 SheetJS、`verify:deps` 通过；`npm run build && npm start` 返回空白初始页；CI 骨架可运行 | 代码交付结构、环境要求、P2-6/P2-8 |
| **T1** | 类型、错误码、文案与数值格式化 | `src/core/types.ts`（含 `Ratio`、`displayName`、`timings` 等）、`src/core/errors.ts`、`src/copy/zh-CN.ts`、`src/core/format/numbers.ts`（`big.js`、`ROUND_HALF_UP`、`formatRatioPercent(Ratio)`）；引入 `big.js` | T0 | 类型与 data-model.md 一致；错误码/文案表完整（含 0 字节 `CORRUPT_FILE`、`FILE_TOO_COMPLEX`、等待提示）；格式化单测通过：半值进位、负数、千分位、`Ratio`（3/40→7.5%、7/200→3.5%）、计数整数、无 `NaN`/`—%` | AC13、P2-1、P2-3、错误提示 |
| **T2** | 解析层（解析前护栏、读取、表头与行列） | `src/core/parse/guard.ts`、`sniff.ts`、`workbook.ts`、`cells.ts`、`sheet.ts`：魔数/加密检测；**解析前护栏**（xlsx `fflate` ZIP 中央目录解压汇总 + 流式 `<dimension>`/`<c` 估算；xls OLE CFB 目录/流大小/加密标记校验（P2-7 简化不做 BIFF 扫描）；超限 `FILE_TOO_COMPLEX` 且不调用 `XLSX.read`）；SheetJS 读取（xlsx/xls）；表头行 1–10；**扫描范围（AC16 方案 B）**；空行/空列/占位列；表头异常三条件；合并表头检测；单元格分类；逐 Sheet 释放引用 | T1（T2 开始以复审通过为前提） | 解析层单测全部通过（data-model.md §3、§4.1）；护栏边界测试断言 `XLSX.read` 未调用；加密/损坏/空工作簿/超复杂文件对应错误码；`.xls`/多 Sheet 正确；AC16 扫描范围与忽略规则正确；所有构造性能夹具不被护栏误杀（阈值在 T7 校准） | 文件输入、AC5、AC7、AC8、AC9、AC16、P1-2、P1-4 |
| **T3** | 分析层（推断、统计、M/D 选择、洞察、消歧） | `infer.ts`、`stats.ts`、`select.ts`、`insights.ts`（含 `totalM<=0` 文案、displayName 模板）、`analyzeWorkbook.ts`、`assignDisplayNames`；数值累加实现与 1M 微基准预跑（不达标切 BigInt 回退） | T1、T2（类型依赖；可用手算夹具先行） | 单测覆盖 data-model.md §4–§6 全部规则与边界；**G1–G3 手算黄金断言**、AC1/AC3a/AC3b/AC4/AC6/AC16/AC17/AC18/AC19/AC20 黄金断言通过；`dup-columns`、`totalM<=0`、`no_data` 断言通过；`scripts/bench-numeric.mjs` 结果 ≤3.0 s 或已切换精确 BigInt 回退并通过全部黄金测试 | 自动洞察全部规则、P1-1/P2-1/P2-2/P2-3/P2-4/P2-5 |
| **T4** | Worker 管线与主线程控制器 | `src/core/pipeline/protocol.ts`（含 `RESULT.timings`）、`runPipeline.ts`、`src/worker/excel.worker.ts`、`src/state/analysisReducer.ts`、`analysisController.ts`、`workerClient.ts`：阶段事件、阶段耗时、错误映射（按码定 `canRetry`/保留 File）、90 s 超时与 Worker 终止、重试复用 File、表头重解析、重置清理、runId 过滤 | T1, T2, T3 | reducer/控制器单测（假计时器）通过：阶段顺序、超时终止、失败无部分结果、重试不重选、不可重试错误清空 File、重置清零、过期事件丢弃；Worker 协议与 api.md §2 一致 | 等待反馈、超时、重试、恢复路径（AC10、AC11、AC14、AC15） |
| **T5** | 单页 UI 与交互 | `src/app/App.tsx` + `src/ui/*`：上传入口、阶段进度与**大文件等待提示**、概览（Sheet 卡、列概览表含 displayName/空列标注/跳过 N 列提示、警示区）、洞察区、表头行 1–10 控件、错误面板与重试、确认弹窗、Toast、顶部「重新开始/上传新文件」入口；no_data 展示 | T4 | 组件测试通过：各状态渲染正确、文案来自 copy、确认/取消/清除正确、无残留；no_data 不显示列概览/空列；重复列名 displayName 展示；界面不做统计/格式化计算 | 交互形态、概览、洞察、等待/恢复（AC10–AC15、AC16、AC8） |
| **T6** | 本机静态服务器与隐私加固 | `server/serve.mjs`（loopback、GET/HEAD only、CSP 与安全头**覆盖含 Worker JS 的所有响应**、`no-store`、路径防穿越、零依赖）；ESLint 隐私禁用规则 + 源码扫描单测；生产构建移除内联脚本/外链；`npm audit` 检查 | T0, T5 | 响应头/CSP 断言通过（含 Worker 脚本响应）；源码静态门禁（含 `src/worker`）零违规；`dist/` 无外链；POST 返回 405；依赖审计无未处置高危 | 隐私 AC12、AC15；安全与运行环境；P1-5 |
| **T7** | 夹具、单测、E2E、隐私与性能/内存验收（**性能验收需复审后启动**） | `scripts/gen-fixtures.mjs`（含独立期望 `expected.json` 与真实行列规模夹具元数据）、`scripts/cpu-bench.mjs`、`scripts/bench-numeric.mjs`、`scripts/perf-bench.mjs`、`tests/unit`、`tests/component`、`tests/e2e`、`tests/perf`、`tests/launcher`；AC1–AC20（v0.6）全流程；隐私专项（静态门禁/Worker CSP/`context.route`/离线加载后切换/存储打点）；超时与失败注入；5/18/20 MB 真实规模 + 长文本性能/内存报告；G1–G3 手算断言 | T3, T4, T5, T6, T9 | `npm test` 全绿且核心覆盖率 ≥85%；E2E 覆盖 test-strategy.md §4 全部 AC 与 §5.3、§5.6 启动器测试；参考环境性能报告写入 `tests/perf/report.json`（含环境、单核基准、夹具元数据、阶段耗时、峰值内存、无崩溃）；满足 AC10/AC14 判定（45–60 s 进入优化路径并记录，>60 s 暂停并同步 PM）；实测回填 nfr.md §2.7 | AC1–AC20、性能与内存目标、测试策略 |
| **T9** | 发布包与一键启动体验（PRD v0.6；可先于 T7 完成） | `start.command`、`start.bat`、`server/launch.mjs`（`--port`/`--no-open`、端口顺延 +50/系统分配、绑定 `127.0.0.1`、打印并自动打开实际 URL、可编程导出）、`scripts/package-release.mjs`（`npm run release` 生成 `release/excel-data-agent/` 含预构建 `dist/`、`server/`、启动脚本、`启动说明.txt`、`THIRD_PARTY_NOTICES.md`）、缺 Node/低版本/缺 `dist/` 提示 | T5, T6 | 干净临时目录（无 `node_modules`、断网）运行发布包成功；缺 Node/18.x 模拟显示可操作中文提示并暂停；占用 4173 时顺延至 4174 并输出实际地址且浏览器打开实际 URL（opener mock 验证）；`--no-open` 不打开且固定地址模式可用；`start.bat` 在 Windows CI/人工环境验证；测试见 test-strategy.md §5.6 | PRD v0.6 启动体验、评审 Q1/P1-6、ADR-006 |
| **T8** | 文档、验收报告与交付 | `README.md`（业务用户启动步骤、固定地址模式、开发/构建、离线说明、限制）、`启动说明.txt`、`tests/perf/report.json` 与 `tests/perf/latest-summary.md`、AC 逐条验证记录、复审问题闭环记录、发布包交付（附件或 repo release） | T6, T7, T9 | README/启动说明可按步骤完成「解压→双击→自动打开→上传 AC1→结果」；AC 对照表全部有证据（用例/报告）；设计文档与实现一致；发布包与源码可复现 | 全部、T8 验证 |

## 2. 任务执行说明

### T0 空仓库初始化步骤（落实 ADR-004，P2-8）
1. 在干净目录 `git clone https://github.com/libisthanks-sudo/excel-data-agent.git`（**不手动删除/修改共享 bare cache 目录**；`multica repo checkout` 若持续因 bare cache 无 refs 失败，直接使用干净 clone 或请 owner 处理）。
2. **预检 push 权限**：确认本机 git 凭据可用（检查 credential helper / 试推首提交）；若无权限立即同步 PM/owner，不创建无效分支，走附件交付兜底。
3. 若为空仓库：`git checkout -b main`，写入 T0 骨架与 `design/`，首次提交并 `git push -u origin main`。
4. 后续每个任务分支从 `main` 切出（`feat/t0-...`、`feat/t1-core`、`feat/t2-parse`、`feat/t3-analyze`、`feat/t4-pipeline`、`feat/t5-ui`、`feat/t6-server`、`feat/t9-startup`、`feat/t7-tests`），PR 合入 `main`。

### 实现约束（必须遵守）
- 不新增 PRD 范围外功能；不引入外部网络调用、埋点、持久化 API（含 Worker）、UI 框架/远程资源。
- **解析前护栏必须先于 `XLSX.read`**；护栏阈值与内存护栏为集中常量（T7 校准后更新文档与测试）。
- 比例严禁用浮点 `number` 跨层传递；统计值用规范十进制字符串 + `big.js`（或经批准并全量回归的 BigInt 缩放回退）。
- 洞察文本只在 `insights.ts` 生成；列名一律使用 `displayName`；统计/比例只用 `format/numbers.ts` 格式化；错误与提示文案集中在 `copy/zh-CN.ts`；不展示堆栈、不渲染原始 HTML。
- 启动器/静态服务器始终只绑定 `127.0.0.1`；发布包不依赖 `npm install` 或构建。
- 任何规则修复必须同步 `golden-cases.md`/夹具期望与单测（回归保护）；设计口径变更先改 `design/` 再改代码。

## 3. 待确认与默认口径（交付前同步 PM）

| 编号 | 事项 | 默认处理 | Owner |
| --- | --- | --- | --- |
| A1 | 20 MB 口径（MiB vs MB） | 20 × 1024 × 1024 字节（常量可改） | 架构师/PM 确认 |
| A3 | 空表头有数据列 | 占位名 `列{列字母}` + 概览提示 | PM 确认 |
| A4–A8 | 边界默认口径（Top3 分母、D2 补齐、并列、totalM≤0 文案、示例去重） | 按 summary.md §6.2 默认值实现 | 架构师/PM 确认 |
| A9 | 解析前护栏阈值与内存护栏（初值 200 MB / 6,000,000 单元格；JS 堆 ≤1 GB / RSS ≤2 GB） | 已实测校准：阈值保留 200 MB/6M（合法夹具护栏冒烟全部通过，20MB 夹具占用 72%/73%）；真实规模 18/20MB 端到端 ~9.1–9.2s、JS 堆 ≤303MB、RSS ≤985MB，均满足护栏，详见 `tests/perf/report.json` 与 nfr.md §2.7 | 实现/测试/架构师/PM |
| A10 | 多级合并表头是否阻断 | 仅警示不阻断，可改表头行 | PM 确认 |
| A11 | 参考环境基线与长文本形态口径 | 基线 Apple M1 级（8 核/16 GB）macOS + Chrome 最新；`report.json` 记录实际型号/核数/内存/单核基准；长文本单独计时，>60 s 同样优化/同步 PM | 架构师/PM 确认 |
| A12 | 固定地址模式范围 | 同机回环 `--port <n> --no-open`；跨机器不在本期 | PM/用户测试确认 |
| A13 | 空仓库初始化与推送权限 | T0 预检；失败 owner 介入或附件交付源码/发布包 | PM/owner |
| 性能 | 18–20 MB 实测是否满足判定规则 | ≤45 s 正常；45–60 s 记录并进入优化路径；>60 s 暂停并同步 PM；实测回填 `report.json` 与 nfr.md §2.7 | 实现/测试/架构师/PM |

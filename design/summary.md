# 技术设计概述（SDD Summary）— Excel Data Agent MVP-0

- **需求依据**：issue 描述中的 PRD **v0.6**（2026-12-15，按架构评审 Q1/Q2/Q3 决定补充启动体验、空列口径与 AC14；需求范围不变）
- **改动等级**：L3（从零新建应用，含解析引擎、规则洞察、隐私与性能约束，交付完整 SDD）
- **文档范围**：MVP-0「本机 Web 单页：一键启动 → 上传 Excel → 数据概览 → 规则化洞察」；不含 MVP-1 自然语言问答
- **本轮修订**：按架构评审「有条件通过（无 P0）」的 P1-1~P1-6、P2-1~P2-8 与 PM 对评审 Q1~Q3 的决定修订（见 §8 修订对照）

## 1. 目标与非目标

### 目标（与 PRD v0.6 对齐）

1. 业务用户无需命令行：交付**预构建产物 + 一键启动脚本**（macOS `start.command` / Windows `start.bat`），启动后自动打开浏览器；缺 Node.js（≥20）给出可操作提示；默认端口被占用自动顺延并展示实际地址；同时支持「技术同事启动一次，业务用户直接打开固定地址」。
2. 浏览器内上传单个 `.xlsx` / `.xls`（≤20 MB，多 Sheet），自动解析并展示每个 Sheet 的数据概览；支持指定表头行 1–10 重新解析。
3. 按 PRD 的确定性规则生成可人工复核的洞察（每条含来源 Sheet、列名与具体数值），格式与口径可验收（AC1–AC20）。
4. 全程在本机浏览器内完成：不上传、不调用外部服务或模型、无遥测，断网可用；不持久化用户数据，刷新/关闭即清空。
5. 阶段反馈、90 秒硬超时中止与重试（保留文件免重选）、任意时点确认清除。
6. 性能验收（约束强度按 PM 决定）：在约定参考环境（明确 CPU/内存型号与单核基准并记入 `report.json`）下，≤5 MB 端到端 ≤15 s；5–20 MB ≤60 s、无崩溃、峰值内存不超过约定护栏；**45–60 s 进入优化路径，>60 s 暂停并同步 PM 决策**；90 s 仅为硬超时，不可用作 SLA 余量。性能夹具按真实行列规模构造并记录行数×列数/总单元格数/解压后字节，长文本形态单独计时。

### 非目标（PRD 明确延后）

- 自然语言问答 / 多轮对话（MVP-1 候选）
- 图表、导出、写回 Excel、多文件对比、外部数据源、账号/权限/协作
- 超过 20 MB 文件、多级合并表头、统计意义上的异常值检测（3σ/IQR）
- 产品侧用户测试与成功度量记录（仅保证不做后台数据上传）

## 2. 关键决策摘要

| # | 决策 | 核心取舍 | 详见 |
| --- | --- | --- | --- |
| D1 | **纯浏览器端 SPA + Web Worker，无本机后端** | 文件不上传、不经 HTTP；刷新即清空；相比本机服务端少一层状态与接口。代价是 20 MB 解析受浏览器内存/算力约束，以解析前护栏、Worker、阶段进度与上限护栏缓解 | ADR-001、architecture.md |
| D2 | **Vite + React + TypeScript 静态站点**，零依赖 Node 静态服务器仅绑定 `127.0.0.1` | 单页状态机清晰、组件可测；静态服务只做 loopback 资源分发，不接收文件 | architecture.md、api.md |
| D3 | **SheetJS ≥0.20.2 解析 xlsx/xls，tarball 纳入仓库 `vendor/` 锁定 SHA-256，构建期离线打包** | 唯一同时稳定覆盖 `.xlsx`/`.xls` 的成熟库；来源可复现、CI 校验完整性；Worker 隔离 + 护栏控制不可信文件风险 | ADR-002、nfr.md |
| D4 | **`big.js` 十进制运算 + `ROUND_HALF_UP`；比例以精确整数比 `Ratio` 存储** | 金额/占比与人工复核一致，杜绝 JS 浮点与 `toFixed` 舍入差异；1M 数值单元格微基准不达标时切换 BigInt 缩放累加 | ADR-003、data-model.md |
| D5 | **主线程硬超时 90 s + 每次运行独立 Worker，超时/失败终止并丢弃中间结果** | 简单可靠、不留部分结果；文件对象保留在主线程内存以支持重试免重选 | architecture.md、api.md |
| D6 | **解析前护栏**：xlsx 用流式 ZIP/XML 元数据、xls 用 OLE/BIFF 元数据在 `XLSX.read` 前估算解压体积与单元格数；超限直接 `FILE_TOO_COMPLEX` | 避免解析后才检查、OOM 前无法返回错误；阈值按真实 20 MB 夹具实测峰值反推与校准 | ADR-005、nfr.md §2 |
| D7 | **无外部 API；Worker 协议 + 纯函数核心 + UI 状态机作为契约；隐私静态门禁覆盖 Worker** | 核心算法单测锁定；隐私可用静态禁用 API（含 Worker）+ CSP + 网络拦截 + 存储打点自动验证 | api.md、nfr.md §3 |
| D8 | **预构建发布包 + 一键启动脚本（`start.command` / `start.bat` + `server/launch.mjs`）**，端口自动顺延、自动打开浏览器、缺 Node 给出操作提示；支持 `--port/--no-open` 固定地址测试模式 | 满足非技术用户启动体验；零 `npm install`、零网络运行；发布包为构建产物而非源码运行 | ADR-006、architecture.md §7.3 |
| D9 | **单仓交付结构固定**（`design/`、`server/`、`src/`、`scripts/`、`tests/`、`vendor/`、启动脚本），空仓库先验证 push 权限再建 `main` 首提交 | 以最小流程解除空仓库阻塞；不使用共享缓存删除操作；推送受限升级 owner 或附件交付源码/发布包 | ADR-004、tasks.md T0/T9 |

## 3. 模块划分总览

```mermaid
flowchart LR
  subgraph Launch["启动路径（业务用户）"]
    SC["start.command / start.bat<br/>检测 Node ≥20"] --> LN["server/launch.mjs<br/>端口顺延 + 自动打开浏览器"]
    LN --> SRV["server/serve.mjs<br/>127.0.0.1 静态资源 + CSP"]
  end
  subgraph Main["主线程（UI 与状态）"]
    UI["React 页面组件"] --> ST["应用状态机 / Controller"]
    ST -->|"ANALYZE(runId, File, headerRow)"| WCLIENT["Worker 客户端（90s 超时）"]
  end
  subgraph Worker["Web Worker（独立线程）"]
    WCLIENT --> PIPE["Pipeline 编排"]
    PIPE --> GUARD["魔数/加密/解压体积/单元格估算护栏（解析前）"]
    GUARD --> PARSE["SheetJS 解析 / 表头与列处理"]
    PARSE --> ANALYZE["类型推断 / 统计（Big）/ 指标与维度识别 / 洞察生成"]
    ANALYZE --> FMT["十进制运算与格式化"]
  end
  PIPE -->|"PHASE / RESULT / ERROR"| ST
  ST --> RENDER["概览 / 洞察 / 阶段反馈 / 错误与重试 / 重置确认"]
  SRV -.->|"仅同源静态资源"| Main
```

- **启动层**：预构建 `dist/` + 一键脚本 + 启动器（Node 检测、端口顺延、自动打开浏览器、固定地址模式）。
- **解析层**：解析前护栏（魔数/加密/ZIP 或 OLE-BIFF 元数据估算）、SheetJS 读取、空行/空列与表头行处理、列类型推断、数值/文本统计。
- **分析层（纯函数）**：M / D1/D2 选择、洞察 1/2/3、无指标兜底、重复列名消歧、格式化（`big.js` + 比例 `Ratio`）。
- **编排层**：阶段事件（读取文件 → 解析 Sheet x/y → 生成概览 → 生成洞察）、阶段耗时 `timings` 与错误码。
- **展示层**：上传、进度（含大文件等待提示）、概览、洞察、表头行重解析、错误/重试、重置确认与清除提示。

## 4. PRD v0.6 需求 → 设计追溯

| PRD 需求 / AC | 设计落点 |
| --- | --- |
| 交互形态：本机 Web 单页，不做 CLI | architecture.md §2、§5；ADR-001 |
| 启动体验：预构建 + 一键启动脚本、缺 Node 提示、端口顺延与自动打开、固定地址模式 | architecture.md §7.3、§8；api.md §1；ADR-006；tasks.md T9/T8；test-strategy.md §5.6 |
| 文件输入：xlsx/xls、≤20 MB、多 Sheet、表头行 1–10 可改、空行/空列 | architecture.md §3；data-model.md §3；api.md §4 |
| 自动解析与数据概览、异常警示 | data-model.md §3、§4；api.md §4 |
| 自动洞察规则、条数口径、占比分母、兜底、重复列名可复核 | data-model.md §5、§6；手算黄金样例 golden-cases.md |
| 多 Sheet 独立计算 | data-model.md §2、§6 |
| 等待反馈、90 s 超时、失败/重试、大文件等待提示 | architecture.md §4；api.md §2、§3；nfr.md §2.7 |
| 数据与隐私（本机、断网、不持久化、清除确认） | architecture.md §2、§6；nfr.md §3–§4；ADR-001 |
| 边界与异常（AC5/AC7/AC8/AC9/AC16） | data-model.md §3；api.md §3 错误码表 |
| AC1–AC20 验收口径（含 AC10/AC14/AC16 v0.6 更新） | test-strategy.md §4（逐条映射测试层与样例） |
| 性能：≤15 s / ≤60 s、45–60 s 优化路径、>60 s 同步 PM、峰值内存护栏、真实行列夹具 | nfr.md §2；ADR-005；test-strategy.md §5.4 |
| 代码交付（仓库为空）与发布包 | ADR-004、ADR-006；architecture.md §7；tasks.md T0/T9 |

## 5. 主要风险与缓解

| 风险 | 影响 | 缓解 |
| --- | --- | --- |
| 20 MB 真实行列文件在浏览器解析超 60 s | 违反 SLA | 预算目标 ≤40 s（阶段合计，≤45 s 优化触发线）；真实 450k 行×10 列夹具实测；big.js 1M 微基准与 BigInt 回退；read 阶段单独计时；45–60 s 优化、>60 s 暂停并同步 PM |
| 大文件内存超限或 OOM | 标签页崩溃、无错误返回 | 解析前护栏（解压 ≤200 MB / 估算单元格 ≤6,000,000）避免进入完整解析；逐 Sheet 提取并释放引用；性能验收采集 JS 堆峰值（≤1 GB）与浏览器 RSS 峰值（≤2 GB）并断言无崩溃；阈值按实测校准 |
| 压缩炸弹/畸形文件绕过护栏 | 资源耗尽 | xlsx 流式读 ZIP 中央目录与 worksheet 元数据；xls 读 OLE/BIFF 元数据；护栏失败单测断言未调用 `XLSX.read` |
| SheetJS 非 npm 分发来源不可复现/含漏洞 | 供应链风险 | `vendor/` 纳入固定版本 tarball + SHA-256 + 来源记录，CI `verify-deps.mjs` 校验；锁定 ≥0.20.2；Worker 隔离；保留 LICENSE |
| 隐藏隐私违规（尤其 Worker 作用域） | 信任破坏 | 静态门禁禁止一切存储/网络 API（含 Worker）；CSP 覆盖含 Worker 的所有响应；E2E 断言 Worker 响应头与请求；离线测试在页面加载后切换离线 |
| 非技术用户启动失败 | 用户无法使用 | 预构建发布包 + 双平台一键脚本；缺 Node/版本过低给可操作提示；端口占用顺延并展示实际地址；自动打开浏览器；T9 在干净目录验证 |
| 洞察边界口径遗漏（重复列名、totalM≤0、无数据 Sheet、比例精度） | 验收争议/不可复核 | 统一 `Ratio` 整数比、`totalM<=0` 明确文案、重复列名带 Excel 列字母、no_data 不标空列；附手算黄金样例 `golden-cases.md` |
| 空仓库无法 checkout/push | 阻断开发交付 | T0 先验证 push 权限（干净 clone，不手动删共享缓存）；受限时 owner 介入或附件交付源码/发布包 |
| 参考环境与测试机不同 | 性能结论不可比 | 约定基线环境 + `report.json` 记录实际 CPU/内存型号、核数、OS、Chrome/Node 版本与单核基准分；不同档需确认 |

## 6. 已确认决策与剩余假设

### 6.1 已由 PM 决定（PRD v0.6）

| 决定 | 内容 | 设计落点 |
| --- | --- | --- |
| 评审 Q1 运行方式 | 启动路径纳入本期：预构建产物 + 一键启动脚本（macOS/Windows），业务用户无需命令行，自动打开浏览器；缺 Node（≥20）给可操作提示；端口占用自动顺延并展示实际地址；同时支持「技术同事安装一次，业务用户直接打开固定地址」 | architecture.md §7.3、§8；api.md §1.3；ADR-006；tasks T9 |
| 评审 Q2 AC16 空列 | 方案 B：扫描范围 = 表头行或数据区存在非空单元格的最右列；范围内无列名空列计入 skipped 并展示「已跳过 N 列无列名空列」；范围外仅带格式的空尾列忽略（不计数、不提示）；fixture 为列 B 与列 D 之间无列名空列 + 最右仅格式空尾列 | data-model.md §3.3；test-strategy.md §2 |
| 评审 Q3 20 MB 约束 | 参考环境（写明 CPU/内存型号与单核基准并记入 `report.json`）下 ≤60 s、无崩溃、峰值内存纳入验收且不超护栏；45–60 s 进入优化路径；>60 s 必须暂停并同步 PM；90 s 仅硬超时不可作 SLA 余量；夹具按真实行列规模并记录元数据，长文本形态单独计时 | nfr.md §2；ADR-005；test-strategy.md §5.4 |

### 6.2 设计默认口径（A 编号，待确认但不阻塞实现，集中在常量/规则模块）

| # | 待确认点 | 本设计默认口径 | 影响 |
| --- | --- | --- | --- |
| A1 | 20 MB 按十进制还是二进制 | `20 × 1024 × 1024` 字节（20 MiB），常量 `MAX_FILE_BYTES` 可改 | AC9 边界 |
| A2 | 表头行指定作用范围 | 全局应用于工作簿所有 Sheet；界面展示每个 Sheet 生效的表头行 | 多 Sheet 不同表头行时需逐 Sheet 配置（MVP 未要求） |
| A3 | 有数据但表头为空白的列 | 计入列数，显示占位列名 `列{Excel列字母}`，并列入概览提示 | PRD 未覆盖 |
| A4 | 文本 Top 3 占比分母 | 该列非空值个数；并列按首次出现顺序 | 概览展示口径 |
| A5 | 维度候选不足 2 个 / 仅 1 个命中关键词 | 按「关键词组优先级 + 列顺序」排序后取前 2，未命中关键词的候选按列顺序补入；无 D2 时洞察 3c 跳过 | 多候选文件 |
| A6 | 类别分布兜底并列最大值 | 取首次出现顺序的第一个分组 | 无指标列文件 |
| A7 | 占比分母（M 合计）≤0 | 占比子句输出 `占全部 {M} 合计的 — —— {D}分组对比`（`—` 后不带 `%`；`totalM<=0` 统一处理） | 含负数/抵消数据 |
| A8 | 非数值示例选择 | 取前 3 个不同值（首次出现顺序），以 `、` 连接 | 洞察 3b 展示 |
| A9 | 护栏阈值与内存护栏（初值，T7 校准后回填） | 解析前：解压后 >200 MB 或估算单元格 >6,000,000 → `FILE_TOO_COMPLEX`；验收护栏：页面+Worker JS 堆峰值 ≤1 GB、浏览器 RSS 峰值 ≤2 GB | 安全与性能验收，PRD 验收外，阈值/文案经 T7 校准并同步 PM |
| A10 | 多级合并表头 | 检测到跨行合并表头时给出「不支持多级合并表头」提示，不阻断解析，用户可改表头行 | PRD 写「提示不支持」 |
| A11 | 参考环境基线 / 长文本形态口径 | 基线：Apple M1 级（8 核 CPU / 16 GB 内存）macOS + Chrome 最新稳定版，单核基准分记入 `report.json`；实际机器不同需记录并确认同档。60 s SLA 以真实行列规模形态判定，长文本形态单独计时，>60 s 同样进入优化路径并同步 PM | 性能验收可比性 |
| A12 | 固定地址测试模式范围 | `--port <n> --no-open` 在测试机作为常驻服务；业务用户在同一台机器打开 `http://127.0.0.1:<port>`；跨机器访问不在本期（仍仅绑定回环） | 用户测试部署方式 |
| A13 | 空仓库初始化/推送权限 | T0 先验证 push 权限；按 ADR-004 建 `main`；若推送受限由 owner 介入或以附件交付源码/发布包 | 交付阻塞点 |

## 7. 下一步

1. 架构评审师复审修订后的 SDD（重点核对 P1-1~P1-6、P2-1~P2-8 是否闭环，以及 Q1/Q2/Q3 与 PRD v0.6 对齐）。
2. 复审通过前不进入 T2 解析层实现与 T7 性能验收；T0/T1 可在复审通过后启动（T0 先做 push 权限预检）。
3. 复审通过后由高级程序猿按 `design/tasks.md` 实现、测试按 `design/test-strategy.md` 验收；性能实测（含峰值内存、单核基准、big.js 微基准）回填 `report.json` 与 nfr.md §2。

## 8. 架构评审问题修订对照

| 评审项 | 修订内容 | 修订落点 |
| --- | --- | --- |
| P1-1 20 MB 预算自相矛盾、缺内存指标 | 预算重算：5 MB 阶段合计 10.5 s（30% 余量）、20 MB 阶段合计 40 s（≤45 s 目标，20 s 余量至 60 s）；写明 45–60 s 优化路径、>60 s 暂停同步 PM、90 s 仅硬超时；参考环境基线 + 单核基准记入 report.json；峰值内存采集（JS 堆 + RSS）与无崩溃断言；big.js 1M 微基准与 BigInt 回退路径 | nfr.md §2；ADR-003/005；test-strategy.md §5.4 |
| P1-2 护栏阈值与 1 GB 不匹配、解析后检查 | 新增解析前护栏（xlsx 流式 ZIP/XML 元数据、xls OLE/BIFF 元数据），阈值初值解压 ≤200 MB / 估算单元格 ≤6,000,000（T7 按实测校准）；逐 Sheet 提取释放；单测断言超限时不调用 `XLSX.read` | data-model.md §3.1；api.md §3；nfr.md §2.5；ADR-005 |
| P1-3 性能夹具非真实负载 | 夹具按真实行列规模构造并记录行数×列数/总单元格数/解压后字节；新增长文本形态单独计时；元数据写入 report.json | nfr.md §2.2；test-strategy.md §2、§5.4 |
| P1-4 AC16 列范围冲突 | 采用 PM 方案 B：扫描范围 = 表头行或数据区存在非空单元格的最右列；范围内无名空列计入 skipped；范围外仅格式尾列忽略；fixture 改为列 B 与列 D 之间无名空列 + 最右仅格式空尾列 | data-model.md §3.3；test-strategy.md §2、§4 AC16 |
| P1-5 Worker 作用域隐私盲区 | 新增静态门禁（ESLint/源码扫描禁止存储/网络/动态导入 API，覆盖 Worker）；CSP 覆盖所有响应含 Worker JS 并在 E2E 断言；`context.route` 拦截 Worker 请求；离线测试在页面加载后切换 | nfr.md §3.1；test-strategy.md §5.3；api.md §1 |
| P1-6 启动门槛 | 纳入本期交付：预构建发布包 + `start.command`/`start.bat` + `server/launch.mjs`（Node 检测/端口顺延/自动打开/固定地址模式）；新增 T9；README/T8 验证 | architecture.md §7.3；api.md §1.3；ADR-006；tasks.md T9/T8 |
| P2-1 比例用 number | `missingRate`、`TopValue.ratio` 改为整数比 `Ratio {numerator, denominator}`（或 null），展示统一 `formatRatioPercent`（Big、ROUND_HALF_UP）；阈值比较保持整数交叉相乘 | data-model.md §1、§4.4；api.md §4、§6 |
| P2-2 totalM≤0 文案 | 明确 `totalM<=0` 时占比子句为 `占全部 {M} 合计的 —`（无 `%`），洞察模板给出完整示例 | data-model.md §5.1、§5.3；golden-cases.md G3 |
| P2-3 无数据 Sheet/0 字节 | `no_data` Sheet `columns=[]`、`missingRate` 不计算、不标空列；`missingRate: Ratio | null`；0 字节文件映射 `CORRUPT_FILE` | data-model.md §1、§3.3；api.md §3 |
| P2-4 重复列名 | 同 Sheet 内重复列名的展示名统一加 Excel 列字母 `{列名}（{列字母}列）`（仅重复时加后缀，唯一名保持原样）；概览/警示/洞察/trace 统一使用 | data-model.md §4.5、§5；api.md §4 |
| P2-5 独立期望有限 | 新增 `design/golden-cases.md` 手算黄金样例 G1–G3（80% 阈值、并列、D1 为空、5% 边界、totalM=0），含逐行数据与手算推导 | golden-cases.md；test-strategy.md §2、§3 |
| P2-6 SheetJS 来源可复现 | `vendor/` 纳入固定版本 tarball/解包产物 + SHA-256 + 来源说明；CI `scripts/verify-deps.mjs` 校验；`dist/` 保留 LICENSE；新增流式 ZIP 护栏依赖 `fflate`（并纳入审计） | ADR-002；nfr.md §3.2；tasks T0/T2 |
| P2-7 大文件阶段粒度 | 性能测量区分 guard/xlsxRead/postProcess；RESULT 增加 `timings`；UI 新增大文件等待提示；文档说明 `read` 阶段为 SheetJS 整体同步解析限制 | nfr.md §2.7；api.md §2.2、§5.3；architecture.md §3.2 |
| P2-8 空仓库与文档一致性 | ADR-004 改为 T0 先验证 push 权限、不手动删除共享缓存、说明 git 认证依赖；修正预算余量、交叉引用（nfr.md §3.1/test-strategy.md §5.3）；architecture.md 目录树补 CI 配置、`.gitignore`、启动脚本、vendor | ADR-004；nfr.md；architecture.md §7.1；各文档交叉引用 |

## 9. 实现落地记录与评审 P2 闭环（2026-12-15）

本节记录实现阶段对架构评审 7 条 P2 的落地方式与证据，作为设计文档与实现的对照。

| 评审 P2 | 落地方式 | 代码 / 测试 / 证据 |
| --- | --- | --- |
| P2-1 `formatRatioPercent` 与模板 `%` 契约 | 采用**方案 B**：`formatRatioPercent` / `formatPercentRatio` 返回纯数值字符串（如 `"7.5"`、`"40.0"`），所有洞察模板保留 `%`（`占 {p}%`）；`totalM<=0` 时占比子句为 `占全部{M}合计的 —`（不带 `%`） | `src/core/format/numbers.ts`、`src/core/analyze/insights.ts`；`tests/unit/format.test.ts`、`tests/unit/golden.test.ts`（G1–G3 全等断言） |
| P2-2 离线 E2E 与 Worker chunk 加载 | 采用**方案①**：`src/main.tsx` 页面加载时调用 `preloadWorker()` 创建空闲 Worker，Vite 立即请求同源 Worker chunk；首次分析取用该 Worker，之后每次运行仍新建并 `terminate()`；E2E 等待 Worker chunk 响应后切离线 | `src/state/workerClient.ts`、`src/main.tsx`；`tests/e2e/ac.spec.ts`（AC12 离线 + Worker 响应头 CSP 断言） |
| P2-3 `--port 0` 契约 | `api.md §1.2` 明确 `--port 0` 合法（系统分配端口）；`parseLaunchArgs` 接受 0–65535，非法值回退 4173；测试统一覆盖 `--port 0`、顺延、`--no-open` 与 opener mock | `server/launch.mjs`；`tests/launcher/launcher.test.ts` |
| P2-4 `timings` 口径 | 新增 `arrayBufferMs` 单列：`arrayBufferMs`（File.arrayBuffer）→ `guardMs`（魔数/加密/护栏）→ `xlsxReadMs`（XLSX.read）→ `parseSheetsMs` → `overviewMs` → `insightsMs`；`report.json` 与 UI 诊断口径一致 | `src/core/types.ts`、`src/core/pipeline/runPipeline.ts`、`src/worker/excel.worker.ts`；`tests/unit/pipeline.test.ts` |
| P2-5 护栏阈值校准、`<dimension>` 交叉校验与实际解压字节上限 | 实现 ZIP 中央目录自研解析 + 逐条目流式解压累计**实际解压字节**并超限即中止；`<dimension>` 与中央目录未压缩大小交叉校验，夸大/低估/缺失时回退流式 `<c` 计数（不误计 `<cols>`）；真实夹具护栏冒烟：20 MB 夹具解压 144.61 MiB / 4,380,010 单元格（阈值占用 72%/73%），全部合法夹具通过，阈值保留 **200 MB / 6,000,000** 并记录于 `tests/perf/report.json` 的 `guardSmoke` | `src/core/parse/guard.ts`；`tests/unit/guard.test.ts`；`tests/perf/guard-smoke.ts` |
| P2-6 首次启动系统安全拦截与 Windows 脚本验证 | `启动说明.txt` 补充 macOS 隔离属性（右键打开/仍要打开、`xattr -d com.apple.quarantine`）与 Windows SmartScreen（更多信息→仍要运行）；`tests/launcher` 覆盖干净目录发布包离线运行、缺 Node/18.x 桩、缺 dist、`--no-open` 固定地址；`start.bat` 静态断言 + CI `windows-latest` job（或人工 Windows 记录） | `启动说明.txt`、`start.command`、`start.bat`；`tests/launcher/launcher.test.ts`、`tests/launcher/release.test.ts`；`.github/workflows/ci.yml` |
| P2-7 简化 xls 解析前估算 | xls 护栏收敛为：OLE CFB 头/目录完整性 + `EncryptedPackage`/`EncryptionInfo` 加密标记检测 + `Workbook`/`Book` 流大小 ≤ 文件大小与解压上限；不做 BIFF 记录扫描，单元格数依赖解析后兜底断言 | `src/core/parse/guard.ts`（`guardOle`）；`tests/unit/guard.test.ts`、`tests/unit/parse.test.ts`（BIFF8 `.xls` 解析） |

**实现期内部约定（与设计契约兼容的补充）**：
- `ColumnAnalysis.uniqueCount` 记录非空取值去重数（text 列用于维度候选 `∈ [2,50]` 与「非每行唯一」判定；其它类型为 0）。
- `NumericStats.mean` 保存 `Big.DP=40` 除法的规范十进制字符串（不提前舍入），展示时统一经 `formatNumber` 保留 2 位；`sum/min/max` 同为规范十进制字符串。
- 洞察行级数据通过 `RowSource` 访问器读取紧凑列存储（`Uint8Array` 类型 + `Float64Array` 数值 + 文本引用），不保留完整行对象；逐 Sheet 提取后释放 SheetJS 引用。
- 性能夹具按目标体积校准：5 MB 真实 110,000 行×10 列、18 MB 真实 400,000 行×10 列、20 MB 真实 438,000 行×10 列（≤20 MiB 上限）、长文本 20,000 行×10 列（约 18.5 MiB）；全部记录 `rows/cols/totalCells/fileBytes/decompressedBytes` 于 `tests/perf/report.json`。
- 实测性能（Apple M1 / 8 核 / 16 GB / Chrome 140，BIGDATA-3 回归后）：5 MB 中位数 2,781.1 ms（≤15 s）；18 MB 8,447 ms、20 MB 9,510.3 ms（≤45 s 正常区间）；长文本 4,630.7 ms；JS 堆峰值 ≤305.5 MB（护栏 1024 MB）、RSS ≤978.2 MB（护栏 2048 MB）、无崩溃；`bench-numeric` 1M 单元格 big.js ≤3.0 s 门禁（无需 BigInt 回退）。
- 仓库为空仓库：T0 已按 ADR-004 在干净 clone 中首提交并验证 `git push -u origin main` 权限成功；本实现提交直接落在 `main`（单代理串行交付，未走独立 PR 流程），测试专家可在 `main` 上直接验收。

## 10. 测试回归修复记录（BIGDATA-3 ~ BIGDATA-7）

| 工单 | 修复内容 | 代码 / 测试 / 文档 |
| --- | --- | --- |
| **BIGDATA-3（P1）** | 护栏新增 `MAX_BOUNDING_CELLS = 6,000,000` 包围盒约束：dimension 声明的 `maxCol × maxRow` 无论 XML 体积大小立即判定；同时始终流式解析 `<c ... r="A1">` 坐标跟踪实际包围盒（覆盖 dimension 缺失/低估/伪造），超限在 `XLSX.read` 前返回 `FILE_TOO_COMPLEX`；`extractSheet` 改为仅对实际出现列分配列存储、命名空列使用零长度存储、连续空列只计数不分配，`skippedUnnamedEmptyCols` 按数量计算 | `src/core/parse/guard.ts`（`MAX_BOUNDING_CELLS`、`scanCellTags`、`evaluateSheetScan`）、`src/core/parse/sheet.ts`（按实际列分配）、`src/core/analyze/insights.ts`（RowView 空列访问）；`tests/unit/sparse-and-corrupt.test.ts`；护栏冒烟 + 5/18/20 MB 夹具复测通过（阈值保留） |
| **BIGDATA-4（P2）** | `guardWorkbook` 顶层捕获非 `AppError` 异常（fflate `invalid distance` / `invalid length/literal` / `unexpected EOF` / `invalid block type` 等）统一包装为 `AppError('CORRUPT_FILE', detail)`；已有 `AppError` 分类保持；`CORRUPT_FILE` 保持不可重试、不保留 File、UI 无重试按钮 | `src/core/parse/guard.ts`；新夹具 `tests/fixtures/ac7-corrupt-deflate.xlsx`（生成器派生）、`tests/unit/sparse-and-corrupt.test.ts`、`tests/component/app.test.tsx`、`tests/e2e/ac.spec.ts`（AC7 损坏 deflate 无重试按钮） |
| **BIGDATA-5（P2）** | `vite.config.ts` 在 `build` 命令强制 `NODE_ENV=production` 并 `define` 注入生产环境（避免 Vitest `NODE_ENV=test` 继承导致 React 开发构建）；新增 `scripts/release-checks.mjs` 生产构建校验（禁止 `react.development`/`jsxDEV`/绝对源码路径/`.map`/内联脚本/外链），`package-release.mjs` 不通过即拒绝打包；`release.test.ts` 以 `NODE_ENV=test` 显式回归并断言生产特征；重新 `npm run build && npm run release` 产出生产构建发布包（主 chunk 约 220.8 KB，0 处开发标记/绝对路径），更新附件并记录 SHA-256 | `vite.config.ts`、`scripts/release-checks.mjs`、`scripts/package-release.mjs`、`tests/launcher/release.test.ts`、`README.md` |
| **BIGDATA-6（P2）** | `start.command` 用例加 `describe.skipIf(process.platform === 'win32')` 平台保护；`release.test.ts` Windows 通过 `cmd.exe /d /s /c npm run ...`（跨平台 npm，规避 `npm.cmd` 直接 execFile 失败）；新增 Windows-only `start.bat` 实测用例（`cmd.exe` 运行：缺 Node、18.x 桩、缺 dist、正常启动 `--no-open --port 0` 并验证 HTTP 200），CI `windows-scripts` job 执行 `npm test` 覆盖这些用例并保留静态检查 | `tests/launcher/launcher.test.ts`、`tests/launcher/release.test.ts`、`.github/workflows/ci.yml`、`README.md` |
| **BIGDATA-7（P3）** | `makeDist` 改为 `<tests/.tmp-launcher-*>/dist/` 结构，越界 `secret.txt` 写入临时根目录同级并由 `afterEach` 随根目录清理；`git rm tests/secret.txt` 移除已提交残留 | `tests/launcher/launcher.test.ts`、删除 `tests/secret.txt` |

### CI 绿灯修复（GitHub Actions run 49507085418 之后）

- **Linux job**：`ubuntu-latest` 已指向 ubuntu26.04，Playwright 1.55.1 不支持 `chromium on ubuntu26.04-x64`；`.github/workflows/ci.yml` 将 `verify-and-test` 固定为 `ubuntu-24.04`（Playwright 1.55.1 受支持版本），其余步骤（verify:deps/typecheck/lint/test/build/playwright/e2e/audit）不变。
- **Windows job**：根因是 `server/launch.mjs` 首行 shebang 在 Windows 检出时被转换为 CRLF，Vite/Vitest 的 SSR 转换解析带 CRLF 的 hashbang 失败（`SyntaxError: Invalid or unexpected token` 指向测试文件 import 行）。修复：新增 `.gitattributes`（源码/脚本/测试统一 LF，`*.bat` CRLF），并移除 `server/launch.mjs` 的 shebang（启动脚本始终通过 `node server/launch.mjs` 调用）；`tests/launcher/launcher.test.ts` 同时改为静态 import（配合 `server/launch.d.mts`、`server/serve.d.mts` 类型声明）；Windows-only `start.bat` 实测用例得以执行。
- 同步完善 `scripts/release-checks.mjs` 对 Windows 构建机路径（`<drive>:/Users|home|a/`）的检测。

- **Windows 实测补齐**：`start.bat` 缺 dist 提示中的 `&&` 改为 `^&^&`（cmd 中未转义 `&&` 会被当作命令分隔符导致提示截断并误执行 `npm run build`）；拉取/清理临时目录的 `fs.rmSync` 增加 `maxRetries/retryDelay` 以应对 Windows 文件句柄释放延迟（ENOTEMPTY）。

### BIGDATA-8（发布包 start.bat 换行可复现）

- `scripts/package-release.mjs` 复制 `.bat`（/`.cmd`）时确定性将换行统一规范化为 CRLF（`replace(/\r\n|\r|\n/g, '\r\n')`），不依赖工作区 `.gitattributes` 是否已生效；`start.command` 等其他文件按字节复制。
- `tests/launcher/release.test.ts` 新增断言：发布包 `start.bat` 含 CRLF、无裸 LF、无孤立 CR，且与源文件仅换行符差异（LF 或 CRLF 源均得到一致产物）；`start.command` 保持 LF。
- 从干净检出重新 `npm run build && npm run release` 打包替换附件；发布包内 `start.bat` 为 CRLF（与 Windows CI 实测版本一致）。

### 最终代码审查修复（P2-1 / P2-2 / P3-1 / P3-2 / P3-3）

- **P2-1（数值前导 `+`）**：`parseNumericString` 去除可选前导 `+` 输出规范十进制字符串（`+3 → "3"`、`+1,234.50 → "1234.50"`），避免 `big.js` `Invalid number` 导致合法文件解析失败；`tests/unit/cells.test.ts` 与 `tests/unit/parse.test.ts` 增加单测与 `+5`/`+1,234.50` 集成回归（正确计入统计、无混入非数值警示）；`scripts/gen-fixtures.mjs` 独立期望口径同步。
- **P2-2（护栏交叉校验与跨 Sheet 预算）**：`evaluateSheetScan` 仅解析 dimension 并做包围盒上限检查；新增 `finalizeDimensionReliability` 在条目结束时用**实测解压字节**（`stats.actualBytes` 差值）做 `<dimension>` 交叉校验，不信任中央目录 `uncompressedSize`；Sheet 估算取 `max(actualCellCount, 可信 dimensionCells)`；`scanCellTags` 以 `已完成 Sheet 估算 + 当前 actualCellCount` 对比 `MAX_ESTIMATED_CELLS` 在扫描中尽早中止；`loadWorkbook(bytes, limits?)` 支持测试注入阈值。新增 3 个护栏单测（两 Sheet 低估 dimension + 伪造中央目录大小 → `FILE_TOO_COMPLEX` 且 `XLSX.read` 零调用；预算充足时估算 2000 而非 2；实测字节 vs 伪造声明值交叉校验）；阈值 200 MB / 6M / 包围盒 6M 不变，guard-smoke 复测 5/18/20MB 与长文本均通过。
- **P3-1（预加载 Worker 失败处理）**：`preloadWorker` 挂 `onerror`/`onmessageerror`，加载失败即丢弃并 `terminate()` 失效实例，后续 `defaultWorkerFactory` 新建 Worker；新增 `tests/component/workerClient.test.ts`（失败丢弃、首次分析正常完成不挂起、构造抛错不污染状态）。
- **P3-2（维度 `id` 词边界）**：`isExcludedDimensionName` 对 `id` 改用 ASCII 词边界 `/(?:^|[^a-z])id(?:[^a-z]|$)/i`，`Paid/Valid/Video/Provider/width` 不再误排除，`ID/user_id/Order ID/订单id` 仍排除；`tests/unit/select.test.ts` 增加对照。
- **P3-3（旧版加密 `.xls`）**：用合成 BIFF8 FilePass（0x002F，XOR）OLE 夹具验证：`guardWorkbook` 识别 OLE 通过，`loadWorkbook` 由 SheetJS `File is password-protected` 映射为不可重试的 `ENCRYPTED_FILE`（新增单测）。
- `README.md` 已知限制补充 `MAX_BOUNDING_CELLS` 包围盒上限说明。

# ADR-004：代码交付结构、空仓库初始化与发布包

- 状态：建议（复审版）
- 日期：2026-12-15
- 关联：PM 触发评论（仓库 checkout 失败，疑似空仓库）；评审 P1-6、P2-8；PRD v0.6 启动体验；architecture.md §7；tasks.md T0/T9；ADR-006

## 背景

项目仓库 `https://github.com/libisthanks-sudo/excel-data-agent` 当前无法 `multica repo checkout`：本地 bare cache 无可用 refs（`origin/*` 为空且 `bare HEAD` 无匹配），结合 PM 反馈「无可用分支、疑似空仓库」，判断远端尚无任何提交/默认分支。评审 P2-8 指出：① 未说明 `git push` 认证方式，`git clone` 后能否推送未验证；② 不应建议手动清理共享仓库缓存目录，以免影响其他任务；③ 目录树缺少 CI 配置与 `.gitignore`。同时 PRD v0.6 要求交付预构建发布包与一键启动脚本（ADR-006）。

## 决策

### 1. 仓库结构（单仓单包前端工程）

```text
excel-data-agent/
├── design/                  # SDD 文档（含 golden-cases.md、adr/）
├── .github/workflows/ci.yml
├── .gitignore
├── index.html
├── package.json / package-lock.json / tsconfig.json / vite.config.ts / vitest.config.ts / playwright.config.ts
├── start.command / start.bat / 启动说明.txt
├── README.md
├── server/{serve.mjs, launch.mjs}
├── vendor/{xlsx-<version>.tgz, README.md}   # 来源/版本/SHA-256/许可证记录
├── src/{main.tsx,app,ui,state,core/{types,errors,format,parse,analyze,pipeline},worker,copy}
├── scripts/{gen-fixtures,cpu-bench,bench-numeric,verify-deps,package-release,perf-bench}.mjs
└── tests/{unit,component,e2e,perf,launcher,fixtures}
```

完整文件清单见 architecture.md §7.1。规则引擎（`src/core`）、UI（`src/ui`）、状态控制（`src/state`）、静态服务器与启动器（`server/`）、脚本与测试边界固定，便于按 tasks.md 并行实现与评审。

### 2. 空仓库初始化与推送权限预检（评审 P2-8）

1. **权限预检（T0 第一步）**：在干净目录 `git clone https://github.com/libisthanks-sudo/excel-data-agent.git`（若使用 `multica repo checkout` 仍因 bare cache 无 refs 失败，直接改用干净目录 clone；**不手动删除/修改共享缓存目录**，如需修复请 owner 处理）。克隆后确认本地 git 凭据可推送（如检查 credential helper 或执行首提交试推）；若确认无权限，立即同步 PM/workspace owner，不创建无效分支。
2. **建库**：若为空仓库，本地 `git checkout -b main`，提交首 commit（`design/`、`README.md`、工程骨架、`vendor/`、启动脚本、`server/`、`src/` 占位、CI 配置、`.gitignore`），执行 `git push -u origin main` 建立默认分支。
3. **后续开发**：从 `main` 按 tasks.md 建特性分支（`feat/t1-core` …），每任务一个 PR 合入 `main`；PR 附验收证据（单测/E2E/性能/隐私门禁结果）；不直接推 `main`。
4. **认证方式说明**：`multica repo checkout` 依赖平台运行时提供的 git 凭据；裸 `git clone` 推送依赖本机 git 凭据（credential helper / token 环境），T0 必须实测确认，不得假设可用。
5. **设计文档与实现同仓**；接口/口径变更先改 `design/` 再改代码与测试。

### 3. 权限受限/建库失败时的兜底

1. push 失败（无写权限、仓库归档/禁用、默认分支策略限制）→ 立即在 issue 评论同步 PM/owner，请求初始化仓库或授予写权限。
2. 不阻塞逻辑开发：在本地分支完成实现与测试；通过 `multica issue comment add --attachment` 交付源码压缩包（`git archive`）、发布包 `release/excel-data-agent/`、测试/性能报告。
3. 权限恢复后补推 `main`、特性分支与 PR；如需迁移仓库，按同一结构迁移。

### 4. 交付与运行形态（PRD v0.6；ADR-006）

- 开发/测试：`npm ci` → `npm test` / `npm run test:e2e` / `npm run test:perf`。
- 业务用户（发布包）：`npm run release` 生成 `release/excel-data-agent/`（`dist/` + `server/` + `start.command` + `start.bat` + `启动说明.txt` + 第三方声明）；离线拷贝后双击脚本启动，仅需 Node.js ≥20，无需 `npm install`/构建/网络；脚本自动打开浏览器，端口占用自动顺延并展示实际地址。
- 技术同事固定地址模式：`node server/launch.mjs --port 4173 --no-open`（或 `npm start -- --port 4173`）常驻，业务用户在同一台机器打开固定地址。
- 源码开发启动：`npm install` 后 `npm run build && npm start`（`npm start` 默认 `--no-open`）。

## 备选方案对比

| 方案 | 优点 | 缺点 | 结论 |
| --- | --- | --- | --- |
| **单仓单包前端工程 + 发布包**（选定） | 与纯静态 SPA 匹配、结构简单、单套测试与 CI；设计文档同仓可追溯；发布包满足非技术用户启动 | 无后端/多包扩展性（当前不需要） | **采用** |
| Monorepo（core/ui/server 分包） | 边界显式、可独立发布 | 对 MVP-0 引入构建/依赖管理复杂度，收益低 | 不采用 |
| 设计与代码分仓 | 文档独立维护 | 评审与实现易脱节，空仓库先要建两个库，流程更重 | 不采用 |
| 等待 owner 手动初始化后再开始 | 避免建库操作 | 阻塞整个 MVP 交付；空仓库初始化成本低且可逆 | 不采用（仅作权限兜底） |

## 后果

**正面**：解除空仓库阻塞且有权限预检与兜底；目录结构与 tasks/测试映射一致；预构建发布包让业务用户无需命令行；无服务端运维与迁移成本。

**负面/风险与缓解**：
- 建库权限不确定 → T0 首步验证 push 权限；失败走兜底（owner 介入/附件交付），issue 记录状态。
- 本地缓存误判 → 区分「git clone 真实为空」与「multica bare cache 无 refs」；不手动删除共享缓存，使用干净目录或请 owner 处理。
- 默认分支保护/PR 规则未知 → 若无法建 PR，按任务分支交付并同步 PM，由 owner 确认合入规则。
- `npm ci` 仍需 npm registry 获取除 SheetJS 外的依赖 → 运行发布包不需要安装；若开发机需完全离线，可另用内部 npm 镜像/离线缓存（评审 Q1 已确认用户侧用发布包）。

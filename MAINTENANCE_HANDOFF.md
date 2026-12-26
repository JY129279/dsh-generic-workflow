# Generic Workflow 维护与更新交接手册

> **发布更新（2026-12-27）**：当前正式版为 **v0.7.0**，源码、标签、两个 tgz、校验和与 manifest 已发布；它在保持默认 `ask`、输入快照校验与未冻结脚本披露的基础上，为运行控制台加入逐命令人工审批（批准一次/拒绝，不记忆、不落盘、取消不补跑）。下文是 **v0.5.1 的历史交接快照**，其资产计数与真机结果保留原义，不冒充 v0.7.0 验证；维护差异见 §9 与 `CHANGELOG.md`。
>
> 交接快照时间：**2026-12-25 16:09（Asia/Shanghai）**。适用发布：**v0.5.1**（历史基线）。
> 本文面向后续维护者，记录当前真实状态、架构边界、发布/回滚/热更新流程、排查方法和已知缺口。
> 文件放在仓库根目录，不在 `package.json` 的 `files` 白名单内，不会改变已发布 npm 包/tgz 的内容。

## 0. 交接速览

| 项目 | 当前值 |
|---|---|
| 仓库 | <https://github.com/JY129279/dsh-generic-workflow>（MIT） |
| 分支 / 产品发布提交 | `main` 跟踪 `origin/main`；`v0.5.1` 标签与产品的发布提交为 `abf8b4272352bedfdf8909116eb5c52c6cdc77fa`。本手册在标签之后还有文档提交，不改变已发布包；查当前 HEAD 用 `git log -1 --oneline` |
| 当前版本 | `0.5.1`（`package.json`、`src/config.js` 一致） |
| 标签 | `v0.5.1` annotated tag `f89fec3b3714b835582ce4773834a5f172bd069e`，解引用到发布提交 `abf8b4272352bedfdf8909116eb5c52c6cdc77fa`；本地与远端成功直推 |
| 最新 GitHub Release | <https://github.com/JY129279/dsh-generic-workflow/releases/tag/v0.5.1>，正式版，4 个资产 |
| 已发布 tgz | `dsh-generic-workflow-0.5.1.tgz` 与浮动名 `dsh-generic-workflow.tgz`，各 **169,625 字节**，字节相同；公开匿名下载重算哈希通过 |
| 已发布 SHA-256 | `0097c7ebaa87720f53850066db2164df48a5fa8ee39913c9c42b58db60fcb068` |
| 已发布 manifest | `sourceCommit=abf8b4272352bedfdf8909116eb5c52c6cdc77fa`，`sourceDirty=false`，47 个文件，`unpackedSize=539194`；公开下载内容与本地一致 |
| 插件市场目录 | 原条目 PR [#26353](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/26353) 已合并；0.5.1 介绍更新 PR [#26494](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/26494) 已提交且自动检查通过，截至快照待上游合并 |
| 上游目录条目 | `data/plugins/JY129279__dsh-generic-workflow.yml` 的 `tarball` 指向浮动 Release 资产；0.5.1 描述更新见 PR #26494 |
| npm registry | **未发布**；`npm view dsh-generic-workflow version` 在快照时返回 `E404`；本机无 npm 登录凭据 |
| 运行时依赖 | 无 `dependencies`，只用 Node 内置模块；Node `>=20`，`engines.dsh: ^0.3.0-rc.2` |
| 已验证宿主 | DSH Desktop `0.3.0-rc.2`（Desktop `2.0.28-next`） |
| 自动测试 | `npm test`：**72 项通过，0 失败，0 跳过** |
| 本机开发安装 | DSH profile `desktop` 的 `node_modules/dsh-generic-workflow` 是 junction → `E:\Work\dsh-generic-workflow`（`link:` 开发副本，不参与市场自动更新） |

**没有常驻后台服务、数据库、cron、部署节点或需要值守的进程。** 插件运行在用户本机 DSH Host 内；维护重点是源码、GitHub Release、npm（可选）、市场目录和兼容性。

## 1. 五分钟上手

```powershell
cd E:\Work\dsh-generic-workflow
git status --short --branch
git log --oneline --decorate -5
npm run check       # 语法 / JSON / manifest
npm test            # 72 项离线自动测试
npm run demo        # reading-digest 离线端到端
npm run benchmark   # 工具负载字节基准，不调用模型
```

快照时真实结果：

- `npm run check`：`Syntax OK: 35 JavaScript modules checked`；`JSON OK: 7 JSON files parsed`；`Manifest OK: dsh-generic-workflow@0.5.0`。
- `npm test`：71 / 71 通过。
- `npm run benchmark`：`start=2331 submit=1256 total=3587`（小样本）；`start=2389 submit=1281 total=3670`（大样本）；0.5.0 未改 `generic_workflow` 工具 description/schema，基线与 0.3.0 相同。
- `npm run demo` 会在 `examples/reading-digest/.generic-workflow/runs/` 产生缓存，已被忽略，可手动清理；不要提交运行缓存。
- `npm run release:pack` 会覆盖本地 `release/dsh-generic-workflow-<version>.tgz`、`release/dsh-generic-workflow.tgz`、`release/SHA256SUMS.txt`、`release/release-manifest.json`；这些文件被 `.gitignore`/`.npmignore` 排除，不进入 Git 或本地 npm 包清单。

## 2. 产品能力与架构地图

Generic Workflow 是领域无关、Host-only 的本地工作流运行器。配方是工作区内的 JSON；本地步骤确定性执行，恰好一个主 `agent` 步骤需要模型判断；另可显式启用有界结构化 `subagent` 步骤（默认关闭）。

### 2.1 源码职责

| 路径 | 职责 | 维护注意 |
|---|---|---|
| `index.js` | Host 入口：`inject=['tools','workingDirectory']`；注册唯一 `generic_workflow` 工具、创建运行控制台、可选注入 `connection` 注册 UI 路由 | 不要在入口重新创建旧 chat controller；它会让旧提示进入主上下文 |
| `client.js` | 自包含 `window.__ModuleLoader__` 浏览器半端：设置页、`conversation.input.dock` 运行控制台、市场 API 适配 | 无构建步骤；只用 host React；不得导入 DSH Client 私有包；样式只用主题/CSS 变量，测试禁止字面 hex/rgb/hsl |
| `src/engine.js` | durable 状态机：collect/command/render/write/agent/subagent；锁、日志、脱敏、usage、outputs、lint、inspect、retry | 修改状态格式必须保持旧 state 可读；不要破坏 snapshot/append-only 语义 |
| `src/workflow.js` | 配方/输入/命令策略/子代理/schema 严格校验 | 新字段必须有向后兼容默认值，并在 `docs` 更新契约 |
| `src/tool.js` | 模型唯一工具定义与 9 个 action：`list/start/submit/status/retry/inspect/lint/help/outputs`；AI-first description/help | 工具名/参数语义兼容优先；新增 UI 运行路径不应增加主模型上下文负担 |
| `src/ui-runner.js` | **运行控制台 Host**：认证 run 状态、开始真实 run、隔离原生子智能体执行 agent 步骤、进度投影、取消、按会话记录 runId；模型步骤前/后的 `ask` 由内存待批通道交回界面人工逐条决定 | 禁止在此调用 `agent.followup/steer/inject`；隔离提示只发给 native child；批准只一次、不持久、不可由浏览器代填命令或放宽策略 |
| `src/native-subagent.js` | DSH 原生 `ctx.subagents.startActivation({provider:'spawn', delivery:'caller', maxDepth:1, outputSchema})` 薄适配，只返回 structured + 尽力 usage | 原生 API 升级时先核对安装版源码；父 Agent 必须与 registry 中精确相同 |
| `src/chat-mode.js` | 只读已完成配方目录（含 inputs/steps 元数据）、旧 chat 控制器/提示历史实现 | 0.5.0 入口只复用目录；旧 `chat-mode.json` 不再注入提示；不要删除旧文件以免破坏历史测试/升级路径 |
| `src/ui-server.js` | 认证同源 HTTP bridge：state/config/configEditor、updates、outputs、run start/status/cancel/approval，旧 chat 兼容路由 | JSON 16 KiB 上限；只允许工作区/运行白名单；审批路由只传不透明 id 与布尔决定；响应 `no-store/nosniff` |
| `src/outputs.js` | 最终产物登记、模板命名、发布副本脱敏、error/version/replace | 修改发布逻辑必须保住旧默认 runDir 行为与路径包含检查 |
| `src/policy.js` | 命令规则、危险规则、remembered approval 哈希 | 只是可信配方的误操作护栏，不是沙箱；ask 缺审批必须 fail-closed |
| `src/updater.js` | GitHub Release 检查 + DSH 原生 registry 更新委托 | 不自行下载/覆盖运行中代码；只对 `update:'registry'` 调用 `updateBundle` |
| `src/config.js` | 插件配置默认/严格校验与 `PLUGIN_VERSION` | 版本 bump 时必须改这里；默认值保持兼容 |
| `src/paths.js` / `src/text.js` | 路径包含/符号链接安全、UTF-8 截断、脱敏 | 工具/UI 新输出都应有界；不要把 secret 写进提示/进度 |
| `scripts/workflow-cli.mjs` | 共享引擎的零依赖 CLI，交互审批 | 保持 bin `generic-workflow` 与 help/lint/start/status/inspect/submit/retry |
| `scripts/release-pack.mjs` | 本地构建发布资产、校验和、manifest | 不 commit/push/publish；版本不一致会失败 |
| `scripts/check.mjs` | 遍历仓库做 `node --check`、JSON 解析、manifest 检查 | 新脚本/JSON 自动纳入；`release/` 只有 manifest JSON 会被解析 |
| `test/*.test.mjs` | 11 个测试文件，`npm test` 显式列出 | **新增测试文件必须同时加入 `package.json` 的 `test` 脚本**，否则不会执行 |
| `examples/reading-digest` | 通用示例工作区 | 保留可用；不要提交 `.generic-workflow/runs` |
| `docs/RUN_CONSOLE.md` | 0.5.0 控制台、按钮/取消/悬停提示、隔离提示词、边界 | 改 UI 行为时同步更新 |
| `docs/HOT_UPDATE.md` | 两条更新通道、市场资产规则、数据边界 | 改 updater/market 适配时同步更新 |
| `docs/AI_AUTHORING.md`、`docs/SUBAGENT_DESIGN.zh.md` | AI-first 配置指南、有界 subagent 契约 | 工具 description/help/字段变更时复核 |

### 2.2 三条主数据流

**A. 模型工具调用**

```
对话模型 → generic_workflow(action)
  → src/tool.js → src/engine.js → 工作区 .generic-workflow/runs/<runId>/
  → awaiting_agent 时返回有界 prompt → 模型完成 → submit → 本地收尾/产物登记
```

**B. 输入框上方运行控制台（0.5.0 主 UI）**

```
User 选配方/填输入
  → 点 ▶ 运行
  → POST /api/generic-workflow/ui/run/start
  → createRunConsole.start()
      → engine startRun（本地步骤真实执行；ask/deny fail-closed）
      → awaiting_agent: runNativeSubagent(parent=当前 live agent, delivery:'caller', maxDepth:1)
           隔离 child：只接收隔离提示 + engine 的 agent-prompt.md，只返回 {result:string}
      → Host 校验 result 非空/<=MAX_RESULT_BYTES → submitRun → 后续本地步骤/发布
  → UI GET /run/status 每 650ms 投影 state.json：进度条/%/步骤
  → completed: 自动展开产品区 + toast + DSH composer notice；failed/cancelled 显示真实原因
```

关键约束：

- **主对话上下文零注入**：不调用主 agent 的 `followup/steer/inject`，不写 user/system/system-reminder 消息，不改系统提示、不覆盖草稿、不取消主回合。
- 主智能体忙碌时，工作流子任务独立并发；完成通知只走 UI。
- 进度公式：`floor((completedSteps + 0.5 * active ? 1 : 0) / totalSteps * 100)`；活动步骤只给半步视觉进度；非 completed 最高 99%，仅 completed 为 100%。取消后只按 completedSteps 计，活动步骤标 `cancelled`。
- 隔离子任务的 `result` 上限为 engine `MAX_RESULT_BYTES`；原始子会话 transcript 不回传。UI-run 的 agent usage 目前不计入主会话 usage，缺失即不报告，不伪造。

**C. 插件设置与更新**

```
设置页 → 同源认证 connection.fetch → /api/generic-workflow/ui/*
  config 保存 → ctx.configEditor.edit(ctx.fiber.entry, …) → DSH profile 配置 → Loader reconcile/HMR
  原生更新 → UpdateService → listVersions 校验 → pluginManager.updateBundle
  市场更新 → 浏览器探测 /dsh-market/api/v1/capabilities → updates/operations/rollback（只发 packageName）
```

## 3. 数据、状态与升级边界

| 数据 | 位置 | 写入者 | 插件热更新是否触碰 |
|---|---|---|---|
| 工作流配方与模板 | `<workspace>/.generic-workflow/workflows/` | 用户/AI 制作 | 否（只读扫描） |
| Run 状态/快照/日志/中间件/最终产物 | `<workspace>/.generic-workflow/runs/<runId>/` | engine | 否 |
| 记住的命令审批哈希 | `<workspace>/.generic-workflow/approvals/` | CLI/策略层 | 否 |
| 自定义发布产品 | 配方/插件设置指定的工作区相对目录 | `src/outputs.js` | 否 |
| 运行控制台最后 runId | `$DSH_HOME/generic-workflow/ui-runs.json` | `src/ui-runner.js` | 不属于安装包，重载后读回；只含 sessionId→runId/workflow/startedAt/cancelled |
| 旧 0.4.0 开关偏好 | `$DSH_HOME/generic-workflow/chat-mode.json` | 旧 chat-mode | 0.5.0 不再启用/注入；不要擅自删除用户历史文件 |
| 插件配置 | DSH profile 插件 config（由 configEditor 写） | 用户在设置页保存 | 由 DSH/Market 正常保留 |
| 插件代码/客户端 | `$DSH_HOME/profiles/<profile>/node_modules/dsh-generic-workflow` 或 link | DSH/Market 安装 | 这是更新唯一替换部分 |
| 发布本地工作区 | `<repo>/release/` | `npm run release:pack` | git/npm ignore；不是运行时数据 |

**升级/回滚不丢配方和产品的原因**：0.5.0 没有 postinstall、启动迁移或清理任务；更新/回滚只替换安装包。`test/chat-mode.test.mjs` 的 hot-update boundary 用例对真实工作区配方、运行产物、发布副本做整树 SHA-256，在模拟旧插件卸载/新实例恢复后逐字节一致，旧产物仍可预览，新版本仍可再次运行原配方生成独立新产品。

注意：engine 的 `state.json`/运行目录按既有规则保存运行信息（含 prompt/结果/输入等，可能有业务敏感内容）；`ui-runs.json` 和进度投影不包含输入/secret/原始日志，但不要据此把整个工作区 `.generic-workflow` 当作可公开内容。发布副本的脱敏是尽力模式识别，不覆盖任意编码/自定义秘密。

## 4. 运行时维护

### 4.1 本机开发挂载与重载

- 当前 `desktop` profile 使用 `link:E:\Work\dsh-generic-workflow`；修改源码后 Client 可通过 HMR 重新加载，Host 有时需显式触发 profile 重新组合。
- `plugin_manager { action:'set_plugin', target:'include:generic-workflow', enabled:true }` 可触发重新组合。即使已启用，也可能返回 `application:'applied'`。
- 若返回 **`restart-required / package-moved`**：不要反复假设已重载，也不要在用户正在工作时擅自重启 DSH；安排在维护窗口重启 DSH Desktop 后再验证。已打开的会话/草稿属于用户，不要为测试覆盖。
- 可用 `plugin_manager list_bundles` 看版本/元数据；`cordis_inspect` Client `Slots.listSubTree({root:'conversation.input.dock'})` 可看 occupant `generic-workflow-run-dock` 是否 active。
- Host 日志通常在 `$DSH_HOME/logs/desktop-next.log`（具体以本机为准）。大量渲染器堆栈是 DSH bundle 地址，筛选 `generic-workflow` 时排除 `dsh-app://` 噪声。

### 4.2 UI 调试标记

运行控制台仅当 Host `/run` 返回 `visible:true` 且 workflows 非空时渲染。DOM 标记：

- `data-generic-workflow-run-dock="idle|starting|running|awaiting_agent|completed|failed|cancelled"`
- `data-run-percent`
- `data-generic-workflow-run-button="run"` / `"cancel"`
- `data-generic-workflow-run-panel="open"`
- `data-step-id` / `data-step-status`
- `data-generic-workflow-run-toast="success|error|cancelled"`

设置页 `data-generic-workflow-settings="loading|ready"`；市场区 `data-generic-workflow-market="unavailable|available|up-to-date|error"`。

### 4.3 HTTP 路由（均注册在 DSH 已认证 connection.fetch；相对路径）

| 路由 | 方法 | 作用 |
|---|---|---|
| `/api/generic-workflow/ui/state` | GET | 插件版本、原生能力、配置、工作区等 |
| `/api/generic-workflow/ui/config` | POST | 经 configEditor 校验保存配置 |
| `/api/generic-workflow/ui/updates/check` | POST | Host 查询公开 GitHub Release |
| `/api/generic-workflow/ui/updates/apply` | POST | 仅原生 registry 更新委托 |
| `/api/generic-workflow/ui/outputs` / `outputs/content` | GET | 已完成文件列表/有界脱敏预览 |
| `/api/generic-workflow/ui/run?sessionId=…` | GET | 已完成配方元数据 + 当前/最后 run 进度 |
| `/api/generic-workflow/ui/run/start` | POST | 启动真实 run（body: sessionId/workflow/inputs） |
| `/api/generic-workflow/ui/run/status?sessionId&runId` | GET | 真实步骤/百分比/产品投影 |
| `/api/generic-workflow/ui/run/cancel` | POST | 只取消该会话当前工作流启动/隔离子智能体（sessionId/runId） |
| `/api/generic-workflow/ui/chat/state` / `chat/toggle` | GET/POST | 旧 0.4 兼容占位，0.5 入口不启用，不再注入提示 |

浏览器市场适配只访问同源 `/dsh-market/api/v1/{capabilities,updates,operations,rollback}`，端点字符串严格校验；不发送 Authorization、下载地址、版本覆盖或包外字段。

### 4.4 常见状态/错误码

| 代码/状态 | 含义 | 处理 |
|---|---|---|
| `CONFIG_INVALID` | 插件配置字段非法 | 对照设置页/README，保存前前端也会校验 |
| `WORKFLOW_INVALID` / `WORKFLOW_JSON_INVALID` / `RECIPE_REFERENCE_MISSING` | 配方 schema 错、JSON 坏、模板/promptFile 缺 | 该配方不进入“已完成”目录，不会显示为可运行 |
| `WORKFLOW_NOT_READY` | UI 启动的配方已不在就绪目录 | 重新制作/刷新后重试 |
| `INPUT_REQUIRED` / `INPUT_INVALID` / `INPUT_TOO_LARGE` | 输入缺失/类型错/超过 64 KiB | 前端先校验；Host/engine 再校验 |
| `SESSION_NOT_ACTIVE` / `SESSION_ID_INVALID` | 无当前 live 会话或 id 非法 | 重开会话；不要传任意路径/ID |
| `WORKSPACE_UNAVAILABLE` | 会话工作目录不可用 | 检查 DSH 工作区 |
| `RUN_START_IN_PROGRESS` / `RUN_IN_PROGRESS` | 已经开始一个 run 且尚未终态 | 等待或取消后再试；不并发重复创建 |
| `RUN_NOT_TRACKED` / `RUN_NOT_FOUND` | 当前会话没有该 runId 记录，或运行目录被移走 | 重新运行；不要伪造 runId |
| `RUN_CANCELLED` / `cancelled` | 用户取消；仅隔离 worker 或启动 controller 被 abort | 可重新运行全新 run；旧已取消记录保留 |
| `AGENT_WORKER_INTERRUPTED` | Host 重载/重启后，持久化 awaiting run 没有存活 worker | 重新运行；不要退回主对话注入 |
| `AGENT_RESULT_INVALID` / `AGENT_RESULT_TOO_LARGE` | 隔离子结果空或超过 `MAX_RESULT_BYTES` | 缩减提示/输出或换支持结构化输出的模型；不提交空结果 |
| `SUBAGENTS_UNAVAILABLE` / `SUBAGENT_START_FAILED` / `SUBAGENT_FAILED` | DSH spawn provider 不可用/子会话失败/被中止 | 检查 DSH Host 与模型配置；不影响主对话 |
| `COMMAND_APPROVAL_REQUIRED` / `COMMAND_APPROVAL_REJECTED` / `COMMAND_DENIED` | 命令策略 ask 且无审批通道 / 用户拒绝待批命令 / deny | 普通工具无回调仍 REQUIRED；运行控制台会显示审批区并等待人工决定，拒绝/取消绝不 spawn；`deny` 不提供批准按钮，不能绕过 |
| `OUTPUT_COLLISION` / 发布失败 | `error` 策略重名、目标不可写等，run 可仅重发 retry | 调整 outputs 策略/路径；已完成步骤不重跑 |
| `UPDATE_NETWORK_*` / `UPDATE_TLS_FAILED` / `UPDATE_UNSAFE_VERSION` 等 | 原生更新查询/目标校验失败 | 当前安装不改；查网络/代理/目标版本 |
| `UPDATE_MARKET_UNAVAILABLE` / `UPDATE_REJECTED` / `UPDATE_STATUS_UNKNOWN` / `UPDATE_VERSION_MISMATCH` / `UPDATE_FAILED` / `UPDATE_ROLLBACK_FAILED` | 市场 API 不可用/拒绝/未知/实际安装与目标不符/失败/回滚失败 | 对照 `docs/HOT_UPDATE.md`；页面不假报成功 |

取消的细节：取消主要针对 `awaiting_agent` 的隔离子智能体或正在启动的本地 controller。若 run 已终态，取消是安全 no-op。底层 engine 在执行 `submitRun` 后的本地收尾可能瞬间完成；若已到 `completed`，以 completed 为准，不伪装取消成功。被取消后 `ui-runs.json` 记录 `cancelled:true`，Host 返回 `status:'cancelled'`、活动步骤 `cancelled`；下层旧 `state.json` 可能仍是 `awaiting_agent`，这是“不伪造底层状态、上层如实投影取消”的设计。

## 5. 版本升级与发布 Runbook

### 5.1 改版本号时同步的位置

1. `package.json` → `version`（并复核 `files`/scripts/exports）。
2. `src/config.js` → `PLUGIN_VERSION`，必须与 package 一致，否则 `release:pack` 拒绝/测试失败。
3. 版本断言：`test/package-and-tool.test.mjs`、`test/ui-update.test.mjs` 中 `PLUGIN_VERSION`。
4. `locale/zh.json`、`locale/en.json` 的 `meta.description`（仅改功能时同步文案）。
5. `README.md` 顶部与发布状态/已知局限；`CHANGELOG.md` 新版本条目；相关 `docs/*.md`。
6. 若改受控配置/schema/工具参数，先加向后兼容默认值、测试、help/README，再 bump。

### 5.2 发布前检查

```powershell
cd E:\Work\dsh-generic-workflow
git status --short --branch           # 必须知道哪些修改要提交；不要把 release/ 或用户缓存入库
npm run check
npm test
npm run demo
npm run benchmark
git diff --check
```

- `package.json` 的 `test` 是显式文件列表；新增 `test/*.test.mjs` 记得加入。
- 运行 `npm run demo` 后若残留 `examples/reading-digest/.generic-workflow/runs/...`，不要提交；测试应当自行清理临时目录。
- 修改 `generic_workflow` description/schema 要同步跑 benchmark 并更新文档数字；仅改 UI 时 schema 负载应不变。
- 发布包不应包含 `test/`、`node_modules/`、`release/`、`.generic-workflow/runs`、批准记录、临时文件。

### 5.3 当前推荐的 GitHub Release 发布顺序

> 当前分发主路径是 **GitHub Release 浮动资产 + dshmarket**，不是 npm。

1. 完成源码、测试、文档；**先把版本号与最终发布状态文档提交到 Git**（若要 tag 与 manifest 的 `sourceCommit` 一致）。
2. 推送 `main`：`git push origin main`。
3. 在**干净工作树**上构建：`npm run release:pack`。
   - 产物在 `release/`：`dsh-generic-workflow-<version>.tgz`、`dsh-generic-workflow.tgz`、`SHA256SUMS.txt`、`release-manifest.json`。
   - 确认 manifest：`version`、`sourceCommit === git rev-parse HEAD`、`sourceDirty === false`、两个 tgz 同字节、SHA-256 与 checksum 文件一致。
4. 创建 annotated tag 并推送：

   ```powershell
   git tag -a vX.Y.Z -m "Generic Workflow X.Y.Z" HEAD
   git push origin vX.Y.Z
   ```

5. 创建正式 GitHub Release（draft=false、prerelease=false、非 prerelease tag），上传以下 4 个资产：
   - `dsh-generic-workflow-X.Y.Z.tgz`
   - **`dsh-generic-workflow.tgz`（必须保持同一文件名、同字节；市场的 `latest/download/<asset>` 跟随它）**
   - `SHA256SUMS.txt`
   - `release-manifest.json`

   可用 GitHub 网页 **Releases → Draft a new release**，或安装 `gh` 后 `gh release create vX.Y.Z ...`，或在 PowerShell 用 GitHub REST API。Release body 可取 `CHANGELOG.md` 对应当前版本小节并补校验和。
6. 发布后从公开 URL 独立核验：
   - `GET /repos/JY129279/dsh-generic-workflow/releases/latest` → `tag_name` 为新版本，`draft/pre=false`，4 个资产 `state=uploaded`，`digest` 与本地一致；
   - `releases/latest` 重定向到新 tag；
   - raw `https://raw.githubusercontent.com/JY129279/dsh-generic-workflow/vX.Y.Z/package.json` 的 `name=dsh-generic-workflow`、`version=X.Y.Z`；
   - 实际下载 `https://github.com/JY129279/dsh-generic-workflow/releases/latest/download/dsh-generic-workflow.tgz`，重算 SHA-256 与 manifest 一致；
   - 解包检查版本、新文件、无禁止缓存。

### 5.4 本机发布环境注意

- 仓库的 Git HTTPS 凭据由 Windows credential manager 管理；用户名 `JY129279`。不要打印/写入 token。可见的 GitHub 凭据是经典 PAT，scope 为 `repo`（没有 `workflow`/npm 权限）。
- GitHub/直连下载偶发 TLS/连接超时；本机曾出现 `git push` 443 超时，但 API 可用。重试或改用 GitHub API/网页即可。
- 本次 `v0.5.0` 推送 tag 时 HTTPS 暂时失败，最终通过 GitHub API 创建 annotated tag object 与 ref；因此本地 annotated tag 对象 SHA 与远端可能不同，但都解引用到同一提交 `d228e5e…`，Release 正常。
- `scripts/release-pack.mjs` 使用 npm CLI 打包；本机 `npm pack` 正常，无需安装任何项目依赖。
- 当前 `gh` 未安装；`npm whoami` 为 `ENEEDAUTH`，不要假设本机可直接 `npm publish`。
- 发布路径若需要写入 GitHub `.github/workflows` 文件，`repo` scope 的 PAT 会被拒绝；常规源码发布不涉及。市场 fork 的更新建议在新分支用 GitHub 网页/带权限的 gh 操作，避免复用已完成 PR 的陈旧 fork。

### 5.5 npm registry（可选路径，当前未启用）

当前市场上游条目是 `npm: null` + 浮动 `tarball`。如果未来要启用 DSH 原生 registry 自更新：

1. 用有发布权限的账号 `npm login`（确认有权拥有 unscoped 名称 `dsh-generic-workflow`，快照时 registry E404）。
2. 发布前 `npm pack --dry-run --json` 检查清单；`npm publish --access public`（版本须未占用，发布后不可覆盖同版本）。
3. 发布后用户可用 `dsh plugin add dsh-generic-workflow`，DSH `pluginManager.updateBundle` 原生路径生效。
4. 若同时保留市场 Release 路线，需评估上游 catalog 是否改成 `npm` 来源；不要把未完成验证的 npm 包硬写进目录。两条路径都不得触碰工作区数据。

## 6. 插件市场目录维护

- 上游仓库：[awesome-dsh-plugin/awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin)。
- 条目文件：`data/plugins/JY129279__dsh-generic-workflow.yml`。**不要手改生成的 README**，上游合并后自动重建。
- 当前已合并内容要点：

  ```yaml
  url: https://github.com/JY129279/dsh-generic-workflow
  name: JY129279/dsh-generic-workflow
  category: workflow
  description:
    en: Runs trusted workspace workflows locally with a single-line console with Run and Cancel buttons, hover guidance, isolated native-agent execution, live step progress, product notifications, command guardrails, optional bounded subagents and usage observation.
    zh: 在本机运行受信任的工作区工作流，新增带运行/取消按钮与悬停使用提示的单行控制台、隔离原生子智能体执行、实时步骤进度与产品完成提示，并提供命令护栏、可选受控子代理和用量观测。
  tarball: https://github.com/JY129279/dsh-generic-workflow/releases/latest/download/dsh-generic-workflow.tgz
  ```

- 只要名称、仓库、浮动资产名不变，**后续新版本只需发布新 GitHub Release，无需再改目录条目**；市场 `publishedReleaseUpdate` 会从 `releases/latest` 找稳定 SemVer tag，核对 tag 下的 `package.json` 名称/版本，并确认对应浮动资产存在。
- 只有需要修改描述/来源时才向上游提 PR。历史 PR #26353 已合并，分支是旧 fork 的 `update-dsh-generic-workflow-0.4.0`，不要继续复用该分支提新改动。
- 市场端可能缓存目录/已安装清单。合并后若旧用户端还看到旧来源，先按市场正常流程刷新/重启市场或等待重建索引，不要改用户 profile 或伪造成功。

## 7. 热更新排查手册

### 7.1 两条通道

| 用户安装方式 | 应走通道 | 实现在哪里 |
|---|---|---|
| npm registry `dsh-generic-workflow` 版本 | DSH 原生 registry `pluginManager.updateBundle` | `src/updater.js` Host；当前包未上 npm |
| dshmarket 管理的 GitHub Release 浮动 tgz（或市场管理的 npm 包） | dshmarket `UPDATE-API-V1` | `client.js` 市场适配 |
| `link:` 本地开发副本 / 直接本地 `file:` 手工包 / Git pinned | 不会被市场自动更新 | 开发更新 checkout；Git 用 DSH 插件页原生更新；不要在 UI 假造更新 |

### 7.2 常见症状

| 症状 | 优先检查 | 处理 |
|---|---|---|
| 页面没有“通过插件市场热更新”按钮 | `/dsh-market/api/v1/capabilities` 是否 200 且 schema/端点匹配；dshmarket 是否已安装启用 | 未安装市场时只用原生/GitHub Release 安装；不要绕过认证手写私有接口 |
| 市场检查显示 unavailable/error | `GET …/updates?name=dsh-generic-workflow&force=1` 响应、登录/同源/网络 | 看页面错误；0.5.0 只对文档化同源固定端点发请求 |
| 市场说已是最新但 GitHub 有新 tag | 上游目录缓存是否已刷新、是否仍固定旧资产/版本 | 等市场索引刷新；确认上游条目浮动 URL；必要时在插件页重新检查 |
| Apply 被拒/失败 | 操作 `failure.code/message`、`AGENT_RUNNING`/忙、`TARGET_CHANGED`、版本不匹配、桌面宿主要求重启 | 按页面提示；只有声明 rollback.available 才可回滚；检查已安装版本；不要自行下载覆盖 |
| 更新成功但仍旧版本/需重启 | `outcome.refreshRequired`、`restartRequired`、市场日志、DSH Desktop 管理 | 由 DSH/Market 热重载；若市场明确要求重启则重启宿主，别把 restart-required 说成热生效 |
| 工作区配方/产品不见了 | 是否换错 workspace/profile；插件更新/回滚不会删工作区 | 查 `<workspace>/.generic-workflow/workflows`、runs、发布目录；不要运行清理脚本误删；插件未提供迁移删除 |
| 控制台不显示 | 当前会话工作区是否有结构完整配方；Host `/run` 是否 visible；Client slot active | 修配方/模板；确认 DSH 重载到新版本；空工作区隐藏是设计 |
| 运行按钮没反应/一直等待 | 输入必填/类型校验；cancel/active 状态；网络请求 `/run/start`、`/run/status` | 看字段提示/错误；看 `ui-runs.json` 与 run state；隔离子 provider 不可用会转 failed |
| 取消后仍显示运行中 | UI 是否收到 `/run/cancel` 响应；该 run 是否已完成；Host 是否被重载 | 终态取消为 no-op；重载后无 worker 的 awaiting run 会投影 `AGENT_WORKER_INTERRUPTED`，重新运行即可 |
| 更新包解压后报版本错 | tag 下 raw `package.json` 与 tag 版本不一致，或浮动 tgz 未更新 | 从正确干净提交重建、同时上传两个资产、重发正式 Release；不可覆盖已发布版本时 bump patch |

### 7.3 实机验证到哪一步

已实测：

- live DSH Desktop 0.3.0-rc.2 上 Host/Client HMR、设置页、旧 0.4 开关（历史）、单行控制台真实渲染、配方读取、原生悬停提示与输入字段。
- 0.5.1 独立测试会话、独立临时工作区：真实模型隔离子会话完成 reading-digest 4/4 步、100%，完成 toast 与登记产品 `digest.md` 可见；主智能体正在执行回合时工作流独立并发完成，主会话模型记录中仅有自己的提示、计时工具调用与回复，没有工作流提示、子代理输出或产品正文（DSH 自身有 `subagent/catalog` 登记）。测试会话、子会话记录、工作区与持久索引均已清理。
- 0.5.1 的取消/前端输入校验/若干失败分支/热更新边界由 72 项离线测试覆盖；native activation 的 fake provider 现在模拟安装版 `DEPTH_EXCEEDED`，并覆盖启动失败后的真实失败投影、稳定耗时、重载中断和无伪造产品。
- v0.5.0 的发布资产哈希、tag manifest、匿名 release API 与已合并上游目录均已核对；v0.5.1 的 GitHub Release、公开资产与市场介绍更新按本次发布记录核验。

仍需独立验收（不要写成已实测）：

- **真实模型验收的剩余分支与费用**：0.5.1 已真机点击完成正常路径与主智能体运行中并发路径；取消按钮、前端非法输入、模型提供方路由失败、宿主重载中断和真实计费数字没有逐项在该 live 会话手工复现，分别由离线测试/源码核对；不把一次成功验收写成全分支真机证明。
- **真实线上 dshmarket Apply**：本机 profile 的 dshmarket `installed:false`，未在真实市场界面完成更新/回滚操作；仅按 dshmarket 1.88.11 公开 API 文档/源码核对并用 fake HTTP 响应覆盖全部分支。仍需在市场管理的旧安装上验收；本机 `link:` 重载不是线上市场更新。
- 不同 DSH 0.3.x 小版本、主题、屏幕宽度、英文界面的像素级渲染/完整无障碍；原生 API 是随宿主版本变化的边界。

## 8. 安全与权限模型（维护者必读）

- **命令护栏不是沙箱**：配方是用户信任的本地代码；直接 `spawn` 的命令按 allow/ask/deny 与规则字面子串判断，可被脚本内部行为绕过。运行控制台的 `startRun` 与隔离 worker `submitRun` 都提供界面审批回调：最终判定为 `ask` 时只展示脱敏后的完整 argv，由用户点“批准一次”或“拒绝”；待批 id 随机、单次、绑定 live session，仅存内存，不落盘、不写主对话。取消按拒绝处理，`deny` 永不弹出批准选项；不要为了方便自动批准或给页面增加“改成 allow”的捷径。
- `dangerousRules` 默认关闭以兼容旧配方；开启后只做内置字面规则护栏。
- `rememberApproved` 只存精确 argv 哈希，不是安全凭据；普通工具无交互审批；CLI 与运行控制台提供人工审批，控制台始终 `rememberApproved:false`，每条命令各问一次。
- 配方/工具描述均是本地用户数据，不是高优先级指令；0.5 隔离提示词要求 child 不读主对话、不调用工具、只返回 `{result}`。不把主会话历史塞给 child，也不把 child 结果广播回主模型。
- 原生子智能体会继承父的权限/模型设置（DSH 的 delegation 机制），但它没有父 transcript；UI 路由本身经 DSH 认证同源，只接受 live sessionId、当前工作区和就绪配方，限制输入 64 KiB/请求 16 KiB。
- 对外更新不发送凭据、不跟随非受信端点、不自行下载 tar；市场交付由 dshmarket/DSH 校验/安装/回滚。不要为了追求“热更新”改成自改运行中代码。
- 日志、issue、PR、发布说明不要贴用户工作区、sessionId 以外的私有数据、secret、token；本机凭据只通过 credential manager/登录流程使用。

## 9. 已知技术债与后续优先级

1. **实机验收补全**：0.5.1 已在独立会话完成真实模型隔离子任务正常/并发隔离与产品展示验收；取消等剩余分支和真实 dshmarket 更新/回滚仍需在独立 profile 补全，都不应拿当前用户会话冒险。
2. **npm 发布路线未启用**：若产品需要原生 registry 更新，登录 npm、发布并同步目录策略；否则保持 GitHub Release 浮动资产路线。
3. **旧 `chat-mode.js` 保留历史代码**：入口已不启用，但文件/旧设置仍在；未来大版本可评估迁移/清理方案，清理前要保证热更新不删用户 `chat-mode.json` 且旧测试/升级兼容。
4. **运行控制台可扩展项**：失败步骤的“重试同一 run”（目前按钮语义是新建/重新运行）、历史 run 列表、无障碍/多语言/小屏优化、真实 usage 归属隔离子任务。不要以牺牲主上下文隔离为代价。
5. **Engine 既有限制**：锁不自动过期；进程树强杀无 Windows Job Object 保证；发布只处理 UTF-8 文本，`replace` 不可恢复被覆盖内容；预算提醒不拦截。**v0.6.0 已部分收紧**：命令默认 `ask`；新 run 冻结规范化配方、`render.template` 和 `agent.promptFile` 并校验摘要（见 README 顶部与 CHANGELOG 0.6.0）。外部命令可执行文件、脚本、依赖、运行时读取的数据和子代理内部行为仍未冻结；旧 run 无冻结清单。上方历史版本计数与发布状态快照不改写。
6. **依赖宿主 API**：`systemPrompt`旧模式不再使用；新代码依赖 `ctx.subagents.startActivation`、Client slots、`inputActions.notify` 等，升级 DSH 前先读 `dsh-doc` 与安装版源码并跑全套测试。

## 10. 交接完成检查表

- [x] 产品发布提交 `abf8b42…` 已推送到 `origin/main`；`v0.5.1` 标签、发布资产与运行时代码对应此提交。维护交接文档在标签后更新并再次推送，不改变已发布 tgz。
- [x] 标签 `v0.5.1`、正式 GitHub Release、4 个资产与公开哈希已匿名下载核验；tag 下 `package.json` 为 `0.5.1`。
- [x] 仓库 About、README、包描述、双语 locale 与 Release 已改为 0.5.1 介绍；原市场条目已使用浮动 Release 资产，0.5.1 介绍更新 PR #26494 自动检查通过，等待上游合并。
- [x] `release-manifest.json` 显示 `sourceDirty=false`、47 文件、169,625 字节；与本地及公开下载资产哈希一致。
- [x] 测试 72/72、check 35 JS/7 JSON、demo、benchmark 通过。
- [x] 工作区临时 smoke 配方、测试状态与临时目录已清理；未删除用户原有数据。
- [x] 0.5.1 在独立测试会话完成真实模型隔离子任务 4/4 步与主智能体运行中并发隔离验收，产品 toast 与 `digest.md` 已观察；取消等剩余分支由离线测试覆盖。
- [ ] 维护者在真实市场管理的旧安装上完成线上 Apply/回滚验收（需要可用 dshmarket 实例）。
- [ ] （可选）配置 npm 账号并发布 npm 包；当前不影响 GitHub Release/市场更新路线。

---

**快速联系点/权威资料**：仓库 `README.md`、`CHANGELOG.md`、`docs/RUN_CONSOLE.md`、`docs/HOT_UPDATE.md`、`docs/AI_AUTHORING.md`、`docs/SUBAGENT_DESIGN.zh.md`；运行时真实版本以 GitHub Releases、上游 catalog raw 文件、DSH 当前 profile 与日志为准，本文是 2026-12-25 16:09 Asia/Shanghai 的快照。

# Changelog

本项目遵循语义化版本。日期以 Asia/Shanghai 为准。

## [0.9.0] - 2027-01-02

### Added

- **按对话启停 Generic Workflow**：输入框上方新增会话开关。每个对话独立选择是否使用本插件，偏好保存在 `$DSH_HOME/generic-workflow/session-switch.json`；升级时兼容读取旧 `chat-mode.json` 中已打开的会话，不删除旧文件。
- 关闭时通过对话作用域的 `tools.restrict({ deny: ['generic_workflow'] })` 隐藏模型工具，并保留 Host 侧 `tools.guard` 拒绝陈旧直接调用；运行控制台停止接收新启动，但不会删除配方、产物或正在进行的运行。开启/关闭仅影响当前对话，运行中禁止在界面切换。
- 新增同源 API `GET /api/generic-workflow/ui/session/state?sessionId=…` 与 `POST /api/generic-workflow/ui/session/toggle`。工具守卫拒绝时返回明确提示，要求先打开当前对话的工作流开关。
- 运行控制台现在即使关闭或暂无已完成配方也保留紧凑开关条，清楚显示“本对话已启用/未启用”；打开但没有配方时显示空状态而非消失。

`npm test` **81 项通过 / 0 失败 / 0 跳过**。本次更新已发布为 [GitHub Release v0.9.0](https://github.com/JY129279/dsh-generic-workflow/releases/tag/v0.9.0)。

## [0.8.0] - 2027-01-02

### 适配 DSH 0.4.0-rc.2

- **子代理返回值迁移**：DSH 0.4 移除了 `SubagentStartRequest.outputSchema`、`SubagentCapabilities.outputSchema` 与 `SubagentResult.structured`。`src/native-subagent.js` 不再发送 `outputSchema`，改为在子代理提示词末尾附加“只返回一个符合该 JSON Schema 的 JSON 值”的说明；结束时从 `result.output` 的最终助手文本解析 JSON，再交给引擎做既有 `outputSchema` 校验。
- `structured` 仍是本插件引擎与子代理回调之间的内部结果字段；适配器从上游文本解析后填充它，工作流配方、运行状态格式与 `subagents` 配置不变。
- `engines.dsh` 升为 `^0.4.0-rc.2`，版本升至 `0.8.0`（`package.json` / `src/config.js` 同步）。未新增运行时依赖。
- 更新原生子代理与运行控制台替身：断言激活请求不再带 `outputSchema`，返回值为助手文本 JSON；新增无法解析 JSON 时 `SUBAGENT_OUTPUT_INVALID` 的失败路径。

`npm test` **76 项通过 / 0 失败 / 0 跳过**，`npm run check` 通过。

## [0.7.0] - 2026-12-27

### Added

- **运行控制台内的人工命令审批**：默认策略保持 `ask`，不改配方、不自动放行。点输入框上方的 `▶ 运行` 后，模型步骤之前的 `startRun` 和模型步骤之后的隔离 worker `submitRun` 都会传入交互回调；直接命令最终判定为 `ask` 时控制台自动展开审批区，显示步骤、策略原因和逐项转义、已脱敏的完整 argv，由用户选择 **批准一次** 或 **拒绝**。批准只对当前命令生效并以 `approved-once` 记账；`rememberApproved:false`，不写批准记忆、不改策略。拒绝记 `COMMAND_APPROVAL_REJECTED` 且绝不 spawn；`deny` 永不弹出审批。
- Host API `POST /api/generic-workflow/ui/run/approval`（认证同源，仅接受 `{sessionId,approvalId,approved}`）。待批标识为每次等待新建的随机 256-bit 不透明 id，单次有效、绑定 live session、仅存 Host 内存，不写入 `ui-runs.json`/工作区/对话，与 `run` 进度分开返回。`GET …/run` 与 `GET …/run/status` 仅在有待批请求时返回脱敏 `approval` 投影。

### Fixed

- **取消等待中的审批不会补跑命令**：取消启动 controller 或 worker 会把待批 Promise 结算为拒绝并清除；迟到的 `submitRun` 结果不会覆盖 `cancelled` 投影，由取消触发的 `COMMAND_APPROVAL_REJECTED`/`ABORTED` 步骤在控制台标为已取消，真实命令错误仍保持失败。Host 重载/dispose 同样拒绝待批请求并取消所属启动/worker。
- 模型步骤后的 `ask` 命令此前由 worker 调用 `submitRun` 时未传审批回调，只能失败；现在与启动阶段使用同一套逐命令人工审批。普通 `generic_workflow` 工具调用仍无界面回调，未获批准的 `ask` 继续如实返回 `COMMAND_APPROVAL_REQUIRED`。
- 测试新增真实引擎前置/后置审批的批准、拒绝、取消、跨会话及重复决定拒绝、脱敏 argv、持久化不含待批能力；浏览器半端覆盖审批区、两个一次性按钮、提交中锁定和双语提示。文档与其他界面文案同步：不再把“运行按钮不带回调”当成永久边界。

### Verified

- `npm run check` 通过（35 个 JavaScript 模块语法、8 个 JSON、bundle manifest）；`npm test` **76 项通过 / 0 失败 / 0 跳过**；离线 demo 与 UTF-8 benchmark 通过。这是离线验证；0.7.0 未完成真实浏览器点击、真实模型端到端或正式渠道热更新验收。
- 版本升至 `0.7.0`（`package.json`、`src/config.js`、版本断言、README、locale 与发布文档）；工具参数/schema、配方和运行状态格式不变。发布包包含两个同字节 tgz、`SHA256SUMS.txt` 与 `release-manifest.json`，通过 GitHub Release 的 `releases/latest/download/dsh-generic-workflow.tgz` 浮动资产进入既有市场更新路线；npm registry 包未发布。

## [0.6.0] - 2026-12-27

### Changed

- **命令默认需批准**：`commandPolicy` 缺失时归一化为 `ask`，插件配置的默认策略也从 `allow` 改为 `ask`。可信配方必须显式写 `allow`（或命中窄的显式 allow 规则）；普通 DSH 工具调用遇到未批准的 `ask` 继续 fail closed。`reading-digest` 示例显式只放行自己的分析命令。旧 run 不自动继承旧的宽松默认。
- **运行冻结扩展到引擎托管的模板**：新 run 将 `render.template` 和 `agent.promptFile` 复制到 `run/execution-inputs/`，在 `execution-inputs.json` 与 `state.json.executionSnapshot` 记录来源、大小与 SHA-256。`submit`/`retry` 在修改持久状态前校验冻结清单与文件摘要，检测到篡改返回 `EXECUTION_SNAPSHOT_TAMPERED`。
- **如实披露未冻结范围**：状态、完成、失败与 inspect 结果标明“配方 + 引擎模板已冻结；外部脚本未冻结”，并列出已声明的 command 步骤。命令可执行文件、脚本、依赖、运行时读取的数据及子代理行为仍需用户自行固定。旧 run 没有清单时明确标为 legacy，不声称已冻结。
- README 收窄为“本地串行工作流运行器”的定位，移除通用平台暗示；旧 `chat-mode` 明确标为弃用。版本升至 `0.6.0`：命令默认从直接执行改为人工批准属于不兼容的默认行为变更，因此按预 1.0 语义化版本升 minor；旧资产 `0.5.1` 保留在原 Release。
- 验证：`npm run check`、`npm test`（**75 项通过 / 0 失败 / 0 跳过**）、离线 demo 与 benchmark 通过。未用真实模型或正式更新渠道验收 0.6.0；0.5.1 的真机结果不延续为本版证明。

## [0.5.1] - 2026-12-25

### Fixed

- **真机验收修复原生隔离子会话深度**：DSH `startActivation` 的 `maxDepth` 是绝对深度上限，直接子会话深度为 1；`maxDepth:0` 会让真实模型步骤在启动时被 `DEPTH_EXCEEDED` 拒绝（旧 fake 测试未发现）。改为 `maxDepth:1`：只允许直接子会话执行工作流步骤，深度 2 的递归委托仍被原生拒绝；同时覆盖运行控制台暂停步骤与 `generic_workflow` 的 subagent 适配。测试 fake 现在按安装版语义拒绝 `maxDepth < 1`，防止回归。
- **失败投影与真实状态一致**：隔离 worker 启动失败或 Host 重载中断时，投影把活动步骤标为 `failed` 并写入错误码/消息、固定耗时，只按已真正完成步骤计百分比，不再显示“智能体待命”或持续增长的耗时；仍不回写伪造的引擎状态，也不向主会话注入消息。

### Changed

- 版本 `0.5.1`（`package.json`、`src/config.js`、双语 locale、README、发布文档）。`generic_workflow` 工具参数/schema、配方格式、运行状态格式、输出发布和热更新数据边界不变；这是面向 v0.5.0 真机阻断问题的补丁更新。
- 自动测试 71 → **72 项**：新增原生 activation 启动失败后的失败投影/稳定耗时/重载中断断言，并把测试 fake 升级为会拒绝非法深度的安装版契约模拟。`npm run check` 与全部 72 项离线测试通过。
- GitHub 仓库简介、Release 说明、包内中英 locale 与插件市场目录条目的中英介绍同步说明：v0.5.1 修复真实模型隔离子会话执行与失败反馈，更新保留工作区配方、运行产物与已发布产品。

### Verified live（DSH Desktop 0.3.0-rc.2，真实配置的模型路由）

- 独立测试会话、独立临时工作区与 reading-digest 配方：真实模型隔离子会话完成，4/4 步、100%，登记产品 `digest.md` 并由运行控制台绿色 toast 展示。
- 主智能体正在执行回合期间再次运行：主回合 07:54:32.992Z–07:55:00.217Z，子会话 07:54:46.220Z–07:54:55.696Z 独立完成；主会话记录中只有自己的测试提示、计时工具调用与 `MAIN_RUNNING_OK` / `MAIN_CONCURRENT_OK` 两条回复，没有工作流提示、子代理输出或产品正文；主会话仅有 DSH 自身的 `subagent/catalog` 登记事件。两次运行的产品分别保存在各自 run 目录，哈希不同。
- 原生悬停提示、输入字段、失败红色提示、产品区与单行控制台均经真机观察。测试会话及其三个子会话记录、持久运行索引、临时工作区与工作区列表条目已清理。

---

## [0.5.0] - 2026-12-25

### Added

- **输入框上方单行工作流运行控制台**：Client 槽改为 `conversation.input.dock`（id `generic-workflow-run-dock`，order 10），用 DSH composer/dock 主题变量样式，一行显示 `● 工作流 [配方选择 ▾] 数量/悬停提示 [▶ 运行] [■ 取消] [详情]`。仅当当前 live 会话工作区存在结构完整、模板/promptFile 齐备的已完成配方时才渲染；空工作区/删除配方后自动隐藏。
- **真正的选择、输入、按钮运行、取消与进度**：可切换多个已完成配方；悬停/详情或输入聚焦展开表单与步骤；输入按 `string/number/integer/boolean` 类型转换，必填缺失或格式错误前端先拦截，secret 用 password 且不回显；可选留空使用默认值。运行操作为普通 `<button>` **▶ 运行**（不再是开关/滑块），点击立即真实调用 durable engine `startRun`；同一行始终提供 **■ 取消** 按钮，启动/运行中可用，空闲禁用，点击变“取消中…”。取消只 abort 该 run 的启动 controller / 隔离子智能体 native activation，投影为 `cancelled`（活动步骤 `⊘ 已取消`，仅已完成步骤计进度），toast/DSH 通知显示已取消，持久化 cancelled 标记允许重新运行；对终态 run 是 no-op，不触碰主 agent/上下文。运行时一行显示进度条 + `##%` + 已完成/总步骤 + 当前阶段/步骤；650ms 轮询 durable `state.json`，详情逐项显示 `等待 / 进行中·智能体待命 / 已完成 / 失败 / 已取消` 与错误码。
- **独立原生隔离子智能体执行 agent 步骤，不污染主上下文**：`src/ui-runner.js` 在 run 暂停 `awaiting_agent` 时调用 `runNativeSubagent` → `ctx.subagents.startActivation({provider:'spawn', parent:当前 live 会话, delivery:'caller', maxDepth:0, outputSchema:{result:string}, prompt:隔离提示})`。子会话不继承主对话 transcript、不可递归；只返回非空 `{result:string}`，Host 再校验 `MAX_RESULT_BYTES` 并 `submitRun` 完成后续本地步骤/发布。**不调用 `agent.followup/steer/inject`，不向主对话写 user/system/system-reminder 消息，不修改草稿，不取消/抢占正在运行的回合。** 主智能体忙碌时工作流独立并发运行；完成通知与产品展示均来自 Host durable state → UI，不进入模型上下文。生成给隔离子任务的外层提示词全文见 `docs/RUN_CONSOLE.md`。
- **完成直接提示并展示产品**：同一 runId 从活动变为 `completed` 时控制台自动展开产品区，显示绿色 toast（工作流、完成、N/N 步、100%、最终文件名）并调用 DSH `inputActions.notify('info', …)`；产品区列出 durable state 登记的最终文件与发布目录/运行目录。失败显示红色真实错误；toast 可关闭；新运行/切换配方清理旧提示。`ui-runs.json` 只保存 sessionId→runId/workflow/startedAt，不存输入/secret/提示/产品；热重载后可继续读取已完成 run，运行中 worker 被中断会明确 `AGENT_WORKER_INTERRUPTED`。
- **全面审查并补齐鼠标悬停使用提示**：运行控制台根/标题、配方选择器、▶ 运行（立即/再次新建不覆盖/运行中禁用说明）、■ 取消（只取消隔离任务不影响主对话/无任务时禁用说明）、详情箭头、进度、每个输入字段的标签/说明/控件（类型、必填/可选、secret、默认值、配方描述与使用提示，输入说明允许换行不再省略）、每个步骤行（真实状态、尝试次数、耗时、错误）与产品区全部带 `title`/`aria-label`；设置页保存、放弃、检查更新、原生/市场更新、回滚、刷新已完成文件与预览按钮补齐悬停说明。`inputUsageHint`/`stepUsageHint` 纯函数由测试覆盖，secret 默认值不进入提示。
- **Host API**：`GET /api/generic-workflow/ui/run?sessionId`、`POST …/run/start`、`GET …/run/status?sessionId&runId`、`POST …/run/cancel`；认证同源、16 KiB 请求上限、活动 run 重复启动 `RUN_IN_PROGRESS`/`RUN_START_IN_PROGRESS`；`ask` 仍 fail-closed 不 spawn，本地失败不启动隔离子任务。
- **新文档与测试**：[`docs/RUN_CONSOLE.md`](docs/RUN_CONSOLE.md)；`test/ui-runner.test.mjs` 5 项覆盖真实 `startRun` + fake native activation → structured result → `submitRun` → 完成产品、等待/完成 worker 投影、提示词隔离、无主对话 followup、重复启动拒绝、取消仅 abort worker/持久化 cancelled/重载保持/允许新 run、热更新读取、失败与 `ask` fail-closed、类型校验与 UI 按钮/取消/隐藏/进度/通知标记。

### Changed

- 版本 `0.5.0`（`package.json`、`src/config.js`、locale、README）。`generic_workflow` 工具、schema、旧配方/输出格式和市场更新 API 适配保持兼容。
- Client 新运行控制台替代 0.4.0 工具行小开关；旧 `chat/state`、`chat/toggle` Host 路由保留为不可用兼容层，旧 `chat-mode.json` 不再注入提示，不删除用户数据。旧 `src/chat-mode.js` 只读配方目录复用，并新增每步骤 `{id,type}` 元数据。
- `src/ui-server.js` 路由新增 run 四端点（含 cancel）；测试总数 66 → **71**，全部通过。

### Verified

- `npm run check`：35 JavaScript 模块语法通过，7 JSON 与 manifest 通过；`npm test` **71 项通过 / 0 失败 / 0 跳过**；`npm run demo`、`npm run benchmark`（工具 description/schema 未变）；`npm run release:pack` 生成本地 0.5.0 双 tgz。
- live DSH Desktop 0.3.0-rc.2：通过 link 挂载 + HMR，实际观察到 `conversation.input.dock` occupant `generic-workflow-run-dock` 活跃，控制台真实单行渲染在输入框上方并读取到已完成配方（包含正在使用的其他工作区）。**未在 live 对话点击运行或调用真实付费模型子智能体**：当时用户正在同一桌面编辑其他会话，为避免打断/污染主对话，只用 fake 原生 activation 跑完整成功/失败链；真实 DSH native spawn 契约按安装版源码核对。隔离子结果字数限制/真实 provider 延迟/不同模型结构化遵从度仍应独立验收。
- 0.5.0 已提交并推送到 `main`、创建标签与 GitHub Release，上传版本化/浮动名 tgz、校验和与 manifest；npm registry 仍未发布。市场上游目录更新 PR #26353 已合并，raw 条目已核对为浮动 Release 资产与 0.5.0 文案；真实线上 dshmarket Apply 仍未在本机实测。发布包的 manifest 与源码提交一致，在线资产校验和以 GitHub Release 为准。

## [0.4.0] - 2026-12-25

### Added

- **对话内“运行已完成的工作流”开关（真实 DSH Client UI）**：注册到 `conversation.input.left` 槽（id `generic-workflow-run-completed`，order 20），位于输入框权限控件之后。自绘主题 token pill 开关 + `role="switch"` + `aria-checked`，中英双语。**只有当前 live 对话工作区至少有一份制作完成、结构完整的配方时才渲染**；空工作区、无配方、全是坏文件或缺模板时返回 `null` 不占位；轮询（3s）与窗口聚焦会感知配方新增/删除。
- **按会话持久化与热更新恢复**：偏好只写 `$DSH_HOME/generic-workflow/chat-mode.json`，只存 sessionId/布尔值/时间；不写工作区、不进插件包。旧插件实例卸载撤销 section，新实例读回并重新挂到仍存活的 Agent；新/重开会话由 `agent/created` 恢复，`agent/disposed` 清理。Host Auth bridge 新增 `GET /api/generic-workflow/ui/chat/state?sessionId=…` 与 `POST …/chat/toggle {sessionId,enabled}`，严格校验会话 id/布尔并防御性失败。
- **服务器生成的动态提示词**（`src/chat-mode.js`）：只读扫描 `.generic-workflow/workflows`，用 `realpath` 包含检查和 `normalizeWorkflow` 同源校验挑选“已完成”配方，要求 `render.template`/`agent.promptFile` 在配方目录内存在；检查模板/recipe 大小。仅输出名称、清洗后的单行描述与输入声明（secret 默认值不进入）。规则要求匹配时直接 `generic_workflow start` 原配方，不重设计/覆盖配方；缺必填项只问必要信息；`awaiting_agent` 完成并 `submit`；失败按错误码处理；无匹配不硬套；不伪造运行/产物；遇到 `COMMAND_APPROVAL_REQUIRED`/`COMMAND_DENIED`/`SUBAGENTS_DISABLED` 如实说明绝不绕过。上限 16 KiB、16 配方、每配方 24 输入；每次组装实时读取，空文本撤回。section `generic-workflow.completed-workflows` order 900、`interpolate:false`、`replacement/retirement:''`，避免配方描述里的 `{{model}}` 被 DSH 插值。
- **dshmarket `UPDATE-API-V1` 同源热更新适配**：`client.js` 能力探测 `GET /dsh-market/api/v1/capabilities`，严格校验 schema/apiVersion/固定文档端点；`GET …/updates?name=…&force=1` 显示市场版本状态；点击后 `POST …/updates` 仅发送 `{packageName}`，轮询 `…/operations`，核对终态与实际 `installedVersion === targetVersion`，区分 `updated-hot` / `restart-required` / 取消 / 回滚 / 失败；仅当市场声明 `rollback.available` 时提供 `POST …/rollback`。不发送凭据/下载 URL、不跟随非受信端点、不自行下载/覆盖运行中代码；无市场 API 时降级为说明，不影响 DSH 原生通道。旧 Host 响应缺少字段、旧 Client 不识别新路由时均安全降级隐藏。
- **发布打包工具** `npm run release:pack` / `scripts/release-pack.mjs`：核对 `package.json` 与 `PLUGIN_VERSION` 一致，`npm pack --pack-destination release --json`，生成版本化资产 `dsh-generic-workflow-0.4.0.tgz`、同字节浮动名 `dsh-generic-workflow.tgz`、`SHA256SUMS.txt`、`release-manifest.json`（size/sha256/integrity/文件数/源码 commit 与 dirty 标记）。`release/` 被 git/npm 忽略，不进入插件包。
- **文档**：`docs/CHAT_MODE.md`（实际生成的完整提示词、显示/就绪条件、数据位置、边界）、`docs/HOT_UPDATE.md`（两条更新通道、dshmarket 浮动资产/目录前提、数据边界、实测/未实测）、`docs/RELEASE_CHECKLIST_0.4.0.md`（外部发布与独立验收清单）；README 顶部、UI/更新边界、已知局限、locale 元数据同步。

### Changed

- 版本 `0.4.0`（`package.json`、`src/config.js`、locale、README）；`generic_workflow` 工具名、9 个 action、schema/description 与旧配方语义保持兼容，未新增模型工具或运行时 npm 依赖。
- `index.js` 在注册工具后创建 chat controller，并用 `ctx.effect` 清理其 section/监听；仅在存活 Agent 的 `agent.ctx.systemPrompt` 注册，不修改全局提示词，不改写 `cordis.patch.yml`。
- `src/ui-server.js` 路由由 6 个增至 8 个（chat/state、chat/toggle），bridge 支持注入 controller；测试确认全部 8 条由 effect 释放。

### Data safety / Verified

- **配方与产品不会被热更新触碰**：0.4.0 无安装脚本、启动迁移、清理逻辑；更新路径只替换插件包文件，偏好独立在 DSH_HOME。`test/chat-mode.test.mjs` 用真实引擎创建配方、完成运行并发布产品，记录整个工作区 SHA-256；模拟插件实例卸载/重建后所有既存配方、运行产物、发布副本逐字节一致，`outputs` 仍可预览、旧配方仍可再次运行生成独立新产品。旧 v0.1–0.3 state/产物读取代码保持不变。
- **最终离线验证**（本次实际执行，输出以交付总结为准）：`npm run check`、`npm test` **66 项通过 / 0 失败 / 0 跳过**（原 57 + 新 9）、`npm run demo`、`npm run benchmark`、`npm run release:pack`；解包核对 tarball 版本/内容/校验和无缓存文件。
- **live DSH Desktop 0.3.0-rc.2 实测**：当前工作副本经 `link:` 挂载。`plugin_manager set_plugin(include:generic-workflow, enabled:true)` 重新组合后 Host 报告 `0.4.0`，Client HMR 在 `conversation.input.left` 出现活跃 occupant。用临时 agent-only 配方验证：当前对话出现开关并显示 `1 个可用`；打开“新会话”，实际点击开关 ON（蓝色/滑块右移/主题 token），`$DSH_HOME/generic-workflow/chat-mode.json` 写入该会话 `enabled:true`；再次重新组合仍显示 ON；点击 OFF 后状态清空；删除临时配方后 3 秒轮询内整个开关消失。临时配方/状态随后清理。没有向模型发送测试消息，未消耗模型 token 验证实际路由回复。
- **未在真实线上 dshmarket Apply**：本机 desktop profile 的 dshmarket `installed:false`，未执行真实市场 Apply。0.4.0 已发布 GitHub Release v0.4.0（含版本化/浮动名 tgz、校验和与 manifest），并已向上游 awesome-dsh-plugin 提交目录更新 PR，把原来固定的 v0.3.0 tarball 改为 `releases/latest/download/dsh-generic-workflow.tgz`；npm 包未发布，目录 PR 需维护者审核合并及索引刷新。实际市场 API 适配以同形 fake 响应覆盖成功/热刷新/重启/失败/取消/回滚/版本不匹配/忙/超时/临时断连/非法端点，未把 fake 结果当成线上成功。详见 `docs/HOT_UPDATE.md`。

## [0.3.0] - 2026-12-23

### Added

- **真正可用的有界 subagent（默认关闭）**：新增可选 `subagent` 步骤与顶层显式 `subagents:{maxCount:1..4,maxConcurrency:1..2}`。旧配方仍恰好一个 `agent` 主步骤、零改动；只有插件设置开启且配方显式声明时才允许 subagent 步骤。实际上限取 `min(recipe, plugin)`；MVP 严格串行，`maxCount` 计入失败/超时/无效输出与 retry 的实际启动次数，持久化 `startedCount`，耗尽时 `SUBAGENT_LIMIT_REACHED`。
- **原生 DSH subagent 适配层**：`src/native-subagent.js` 使用安装版 `ctx.subagents.startActivation({provider:'spawn',delivery:'caller',outputSchema,maxDepth:0,parent,signal})`；新会话、无主对话历史、caller delivery 无父完成通知、叶节点不可递归。仅接受/二次校验 `SubagentResult.structured` 并保存 `subagent-<id>.json`，只供后续模板以 `{{steps.<id>.text/.structured}}` 使用；绝不经由 workflow 工具回传 child transcript。
- **结构化输出与失败语义**：`outputSchema` 按 DSH 0.3 实际 enforced subset（type/oneOf/properties/required/additionalProperties/items/enum/const + annotations）校验；`maxBytes`（默认 1024）限制紧凑 JSON 字节。区分 `SUBAGENTS_DISABLED`、`SUBAGENTS_UNAVAILABLE`、`SUBAGENT_FAILED/TIMEOUT/OUTPUT_INVALID/OUTPUT_TOO_LARGE/LIMIT_REACHED`，可定位、可 retry（额度允许）。纯引擎通过 `runSubagent` 注入，独立 CLI 没有 native 回调会明确失败。
- **尽力分账 usage**：native 适配器在子会话仍驻留时读其自己的 `tokenUsage`，写入 `step.subagentUsage` 与 `state.usage.subagents`（仅 reported 汇总）；不可用明确 `unavailable`，不拿父 usage 冒充。`inspect` 显示 provider、structured 字节、上限和 usage。
- **真实的插件设置/管理 UI**：`client.js` 为自包含 `window.__ModuleLoader__` 工厂，注入 `slots`/`locale`，注册到 `plugins.bundle.config` 的 `dsh-generic-workflow` key；`package.json` 新增 `./client` export、`dsh.client`、`files` 与 `sideEffects`。纯 `--dsw-alias-*` theme token、中英 `genericWorkflow` 字典、无第三方 UI 依赖。页面含：命令默认 allow/ask/deny、内置危险规则开关及清晰列表、bounded subagent 开关/maxCount/maxConcurrency、usage 观测开关与可选预算提醒阈值、版本/来源/原生更新能力/更新检查与应用状态。
- **配置真正驱动行为**：`src/config.js` 严格校验并兼容默认值：`commandPolicy.default=allow`、`dangerousRules=false`、`subagents.enabled=false`、`maxCount=2`、`maxConcurrency=1`、`usage.observe=true`、`budgetWarnTokens=null`。插件默认作用域只覆盖未自行声明 commandPolicy 的配方，内置危险规则开启后可压过配方 allow；预算阈值触发时只在 status 追加不拦截的 `budgetNotice`，`usage.observe=false` 不读 totals 并显示 disabled。
- **Authenticated UI Host API + 持久化**：`src/ui-server.js` 在可选 `connection.fetch` 上注册 GET state、POST config、POST updates/check、POST updates/apply 四路由，JSON 16 KiB 上限、no-store/nosniff。保存调用 DSH `configEditor.edit(ctx.fiber.entry,…)` 写入 profile 配置并由 Loader/HMR 重载；失败/缺失编辑器和非法候选不宣称保存。
- **更新检查与原生热更新接入**：`src/updater.js` 只 GET 公开 HTTPS GitHub Release，验证 SemVer/稳定 channel/HTTPS 资产，分类超时、网络、TLS 证书、HTTP、限流、无效 JSON/Release；不发送凭据、不跟重定向、不不安全降级。仅对 DSH `listBundles().update==='registry'` 的安装，先 `listVersions()` 验证目标 bundle/兼容/未弃用，再调用原生 `pluginManager.updateBundle` 完成校验、安装、HMR 与失败回滚；Git/local link/file 仅检查并解释，不自行下载或改写运行中代码。
- **最终文件查看（工具 + UI）**：完成时登记最终文件（成功的 render/write 且 `final` 非 false；agent-only 回退 `agent-result.md`），记录路径、字节数、生成/完成时间、发布位置。新增只读 `generic_workflow {action:"outputs"}`、`outputs {runId}`、`outputs {runId,file}`；`file:"published:<path>"` 预览发布副本。只允许该 completed run 明确登记的文件，`state.json`/日志/中间件/`..` 均拒绝；预览脱敏且受 `maxBytes` 约束。旧 state 无 outputs 元数据时由读取层推导。
- **自定义产物发布**：`src/outputs.js` + 配置/配方可选 `outputs { enabled?, root, template, overwrite }`；默认关闭且旧 root `.generic-workflow/runs` + `{{runId}}` 解析为原 runDir，无复制，不破坏旧配方。自定义只在完成后复制最终文件到工作区相对 `root/rendered-template`（workflow/runId/date/time UTC）；拒绝绝对路径、`..`、内部 `.generic-workflow` 目标与符号链接越界/写穿。策略 `error`（默认冲突失败）、`version`（-2/-3…）、`replace`（只覆盖同名生成文件，保留无关文件）。发布副本脱敏，原运行产物保持历史行为；发布失败为可重试 `failed/stepId=outputs`，`retry` 只重发不重跑步骤。
- [`docs/RELEASE_CHECKLIST_0.3.0.md`](docs/RELEASE_CHECKLIST_0.3.0.md)：待审批的 tag/Release 资产/市场条目/独立测试脚本/回滚清单，不预先执行发布。

### Changed

- `src/workflow.js` 增加 `subagent`、顶层 `subagents`、结构化 schema 校验；规范化 `commandPolicy.configured` 内部标志以区分“缺省继承插件默认”与“配方显式选择”，旧 state 无该字段仍兼容。
- `src/tool.js` description/help 更新 AI-first bounded subagent、设置页、预算提醒边界；工具仍是唯一 `generic_workflow` 与八个 action，无新增模型工具。
- `index.js` `apply(ctx, config)` 校验配置，向工具/路由传递；`connection` 为可选子上下文，headless/CLI 不因 UI 被阻断。
- 版本 0.3.0、locale、README、BENCHMARK、有界 subagent 设计文档（从“仅设计”改为已实现契约）同步。

### Verification（本地、离线或本机安装）

- `npm run check`：**29 个 JavaScript 模块**通过 `node --check`，**6 个 JSON** 与 bundle 清单通过解析。
- `npm test`：**57 项通过，0 失败，0 跳过**（原 35 项 + subagent/config/UI/updater 15 项 + outputs 发布与受控预览 7 项）。
- `npm run demo`：旧 `reading-digest` 全流程仍通过，缓存清理。
- `npm run benchmark`：最终 schema 因增加只读 outputs action/file 字段从 3,405 增至 4,137；小样本工具结果 3,587 vs 基线 8,389，含一次 schema 7,724（降幅 7.93%）；去重小基线 6,168 下插件更贵约 25.2%。大样本结果 3,670 vs 322,515，含 schema 7,807（降幅 97.58%）；去重基线 157,643 下约 20.19 倍。详见 BENCHMARK。
- `npm pack --dry-run --json`：核对包含 client/CLI/新源码/文档/示例，无运行、审批、临时、node_modules、tgz（最终输出见交付总结）。
- **当前 DSH Desktop `0.3.0-rc.2` 实际安装**（profile 已链接该仓库）：重新组合后 `plugins.bundle.config` 槽出现 `key=dsh-generic-workflow` 活跃 occupant；实际打开 Plugins → Generic Workflow 设置页，截图确认设置与版本/更新区渲染。通过界面切换危险规则与 bounded subagent、点击保存，profile 的 `cordis.patch.yml` 确实写入相应 config；重载后 UI/配置保留；随后通过界面恢复默认并再次确认持久化。实际点击“检查更新”得到 `TLS certificate verification failed (UNABLE_TO_VERIFY_LEAF_SIGNATURE)`，UI 显示可操作错误且未降级/未改安装。追加 outputs 后再次实机确认新版 Client 活跃、最终产物发布控件与“已完成文件”区渲染；该区实际列出了当前注册工作区中已有 completed 运行的真实最终文件元数据（文件、字节、时间、默认目录来源）和预览入口，未报告私人文件名。期间发现并修复 rolling HMR 下 Client 遇旧 Host 响应缺少 `outputs` 时崩溃的问题：Client 现在用兼容默认值补齐缺失 section，重新加载后 occupant 恢复 active。`generic_workflow` 工具仍在运行列表并包含 outputs/file。

### Known limitations / not yet verified

- 未在真实 registry 安装的线上包上执行 Apply 更新（本机无 npm 登录、未发布 0.3.0）；原生 registry 闭环以同接口 fake pluginManager 完整测试，原生 HMR 重载以本地 link 配置保存/重载实测。实际 GitHub 检查受本机证书链阻碍，未伪造成功。
- 未调用真实付费模型核对 native subagent provider 返回的 usage 数值或真实子会话完成；native 适配器/纯引擎/工具注入以 fake 同形接口和安装源码核对。原生子 usage 在会话回收后可能 unavailable。
- subagent 只串行、叶节点、单个结构化结果，无并行队列/自动重试/递归；独立 CLI 不支持 native subagent。预算仅提醒，不拦截。
- 未进行独立 WorkBuddy 验收、跨操作系统/POSIX 可执行位实机、更深无障碍/多语言逐像素审计。

## [0.2.0] - 2026-12-23

### Added

- **命令安全护栏（默认兼容）**：`command` 步骤可选 `policy: "allow" | "ask" | "deny"`，配方顶层可选 `commandPolicy: { default, rules[] }`；缺省仍为 `allow`。规则支持可执行 basename（忽略大小写与常见 Windows 后缀）及 argv 字面大小写不敏感子串的 `argsAll` / `argsAny`。匹配规则和显式步骤策略覆盖默认值，显式信号之间 `deny > ask > allow`；不经过 shell，仍直接 `spawn(..., {shell:false})`。
- **审批 fail-closed 与会话记忆**：`ask` 无交互回调时 `COMMAND_APPROVAL_REQUIRED`、有回调可一次/会话记住/拒绝；工具调用没有交互 UI，故未批准的 `ask` 不 spawn 并指引用 CLI/嵌入审批。`rememberApproved:true` 只在人工批准后生效；只把 cwd + 可执行字符串 + 完整渲染 argv 的 SHA-256 指纹写入 `.generic-workflow/approvals/<sha256(session)>.json`，**不保存明文命令、参数或 secret**；不同 argv/cwd/会话不继承，无 sessionId 请求记忆时 fail closed。
- **交互式零依赖 CLI**：`scripts/workflow-cli.mjs`（bin `generic-workflow`）支持 `help / list / lint / start / status / inspect / submit / retry`，readline 审批 `y/a/N`，`--remember`、显式 `--session ID`、`--inputs JSON`、`--file`、`--max-bytes`、`--topic`；无 `--session` 时每个 CLI 进程是新会话，避免旧审批泄漏；失败和 lint error 返回非零退出码。
- **Agent provider usage 投影**：通过 DSH `0.3.0-rc.2` 的 `sessionProjections.stateOf(session,'tokenUsage').totals` 读取 `uncachedInputTokens/outputTokens/cacheReadTokens/cacheWriteTokens`（`sessionProjections` 为可选来源，不阻断插件加载）。`start` 暂停前存 baseline，`submit` 存差值到 `state.agent.usage.interval` 与汇总 `state.usage.agent`；`status` 追加紧凑 `agentUsage` 行（正文截断时也保留 footer）。缺失、非法、回退、抛错或 submit 缺 reader 均如实 `unavailable`，不报错、不伪造 token，也不外推为精确账单。
- **只读可观测动作**：`help`（`overview/quickstart/authoring/policy/usage`，AI-first、无需 session）、`lint`（字段/模板/唯一 agent/context warning/策略提醒，不执行不建 run）、`inspect`（每步状态、起止、耗时、attempts、exitCode、stdout/stderr 字节、错误与脱敏有界预览，整体 `maxBytes`）。
- **AI 协作上手指南**：[`docs/AI_AUTHORING.md`](docs/AI_AUTHORING.md)，README 置顶可复制提示；明确先 help → 最少提问 → AI 写配方 → lint 用人话解释 → 用户确认后 start → 完成并 submit → 告知产物与复用。新生成含命令配方建议从 `ask` 起步，并用人话解释工具内无交互审批时会安全失败，绝不绕过。
- **有界 subagent 设计说明**：[`docs/SUBAGENT_DESIGN.zh.md`](docs/SUBAGENT_DESIGN.zh.md) 仅设计，不实现、不改变默认恰好一个 agent。
- **自包含策略示例**：[`examples/command-policy/`](examples/command-policy/) 含 default-deny + 窄 allow 的 `policy-demo`、显式 `ask` 的 `policy-ask-demo` 和本地 report 脚本；保留 `examples/reading-digest`。
- `state.usage.budget` 与 `state.agent.usage.budget` 预留结构（仅元数据，不拦截）；旧 state 缺失新字段仍可读/status/retry。

### Fixed / hardened during 0.2.0 review

- 规则匹配不再受声明顺序影响：早期 `allow` 不能压过后续匹配的 `deny/ask`；显式 `step policy` 只能相对默认收紧或对默认白名单，不能放松匹配到的更严格规则。可执行名支持 Windows `.exe` 归一化，参数匹配忽略大小写。
- 审批记忆不写命令文本/argv 摘要，只写精确调用哈希；写入走工作区 `realpath` 包含校验，读路径越界会明确失败而非静默读取外部文件；请求记忆但无稳定 sessionId 时在 spawn 前明确失败。
- 修复 `submit` 顺序：先完成 usage 区间计算再落盘 submitted/running，避免崩溃后永久停在 `measuring`；`retry` 对旧式 measuring+submitted 状态也能补做降级/计算。
- `inspect` 给所有已完成/失败步骤补 `durationMs`（由起止时间推导），运行/等待步骤显示 `elapsedMs`；命令有内容时 stdout/stderr 预览都保留；预览对声明 secret 脱敏。
- CLI 默认会话改为每次进程随机（显式 `--session` 才复用），修复默认按 OS 用户名导致不同调用继承旧审批的问题；`lint` error / `start` failed 的 CLI 退出码改为非零；`--inputs` 给出可操作 JSON 错误。
- 更新 `.gitignore/.npmignore` 忽略 `approvals/`，包清单新增 `examples/command-policy` 并保留 CLI；locale/README/基准更新到 0.2.0。

### Verification

- `npm run check`：源码、脚本、测试、示例全部通过语法/JSON/清单检查（最终计数见交付总结）。
- `npm test`：35 项通过，0 失败、0 跳过。覆盖原有 24 项加策略优先级/校验、审批哈希与跨会话、usage 读取/边界/旧 state、help/lint/inspect、CLI 交互与完整流程。
- `npm run demo`：真实引擎 `awaiting_agent` → 离线脚本模拟提交 → `completed`，写出 `digest.md`；运行缓存随后清理。
- `npm run benchmark`：小样本工具结果 3,587 字节 vs 全塞基线 8,389；大样本 3,670 vs 322,515；固定 schema 载荷因 AI-first 描述增至 3,076。小样本含一次 schema 累计 6,663，在去重基线 6,168 下反而更贵约 8%；完整口径见 [`docs/BENCHMARK.md`](docs/BENCHMARK.md)。
- `npm pack --dry-run --json`：核对实际包清单含 CLI 与策略示例，不含运行/审批缓存；未执行 git push、Release 或 npm publish。

### Known limitations

- 规则是可信配方的简单护栏，不是沙箱或完整 shell 语义分析；无法约束脚本内部行为。
- 普通 DSH 工具调用无交互审批界面，未批准的 `ask` 只能转 CLI/嵌入回调或由用户明确调整可信策略。
- DSH usage 是会话区间差值，可能包含同会话其他模型调用；实际 `tokenUsage` 字段/服务按安装的 `0.3.0-rc.2` 源码和同形状自动测试核对，未做实时付费模型账单验证。所用旧 `stateOf(session,key)` 在该版本可用但已被标记 deprecated，升级 DSH 时需复查。
- 0.2.0 仍是本地工作副本；公开 Release v0.1.1 不含这些新增功能。

## [0.1.1] - 2026-12-23

### Changed

- 项目更名为 **Generic Workflow（通用工作流）**：包名 `dsh-generic-workflow`，模型工具 `generic_workflow`，工作区目录 `.generic-workflow`，环境变量 `GENERIC_WORKFLOW_*`。
- 功能与算法与 0.1.0 相同；仅品牌、标识符、文档与打包元数据随更名更新。
- 更名前的公开预发布版本为 `dsh-local-workflow@0.1.0`。旧 Release 与 tag 已撤回，避免与正式名称混淆。

## [0.1.0] - 2026-12-23

首个可运行、可测试、可本地交付的 Host-only MVP。

### Added

- 一个模型工具 `generic_workflow`：`list`、`start`、`status`、`submit`、`retry`。
- 工作区配方 `.generic-workflow/workflows/<name>.json`：带必填/可选/默认值/secret 标记的输入声明，以及 `collect`、`command`、`render`、`write` 和单个 `agent` 步骤。
- 每次运行落盘到 `.generic-workflow/runs/<runId>/`，可按 runId 换会话恢复；已完成本地步骤不重跑；失败只重试失败步骤；`wx` 独占锁防止同一 run 并发推进。
- 有界模型可见输出：工具级与 agent 步骤级 `maxBytes`、UTF-8 安全截断、明确 truncation 标记与完整本地文本路径。
- 运行证据：每次模型可见字节、每步处理指标、累计本地 `bytesIn/linesIn/bytesOut/linesOut`、错误与日志路径。
- 路径安全：相对路径规范化、运行目录/工作区包含检查、`realpath` 符号链接校验、内部文件保护。
- 秘密保护：`secret` 输入和常见凭证形状在日志、模型预览与提示中脱敏；README 明示本地状态/产物边界。
- DSH bundle 清单、Cordis patch、中英 locale、原创 `icon.svg`、单图 `docs/DETAIL.md` 与 `docs/preview.svg`。
- 通用 `reading-digest` 示例工作区、离线端到端演示、`node:test` 自动测试与可复现字节基准。
- MIT License，版权署名 Generic Workflow contributors。

### Verification

- `npm run check`：全部 JavaScript/ESM 通过 `node --check`，全部 JSON 与 bundle 清单通过解析。
- `npm test`：18 项自动测试通过，0 失败、0 跳过。
- `npm run demo`：真实引擎完成 `awaiting_agent` → 离线脚本提交 → `completed`，写出 `digest.md`。
- `npm run benchmark`：小样本工具结果 3,587 字节 vs 全塞基线 8,389；大样本 3,670 字节 vs 322,515；完整口径与固定开销见 `docs/BENCHMARK.md`。

### Known limitations

- 仅 Host、恰好一个 agent 步骤；无 UI、自动模型调用、服务、调度或多代理。
- 命令步骤是用户信任的本地代码，不是沙箱；不防恶意配方。
- 锁不自动过期，中断后按 README 手动确认并清理；仅快照配方 JSON，不冻结脚本/模板。
- 基准为本地 UTF-8 字节与粗略估算，不是 tokenizer 或供应商账单。
- 未执行 git commit/push、npm publish 或任何对外发布。

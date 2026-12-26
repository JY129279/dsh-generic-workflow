# 工作流运行控制台（0.5.0 引入，0.5.1 修复稳定，0.7.0 加入按钮内审批）

0.5.0 把 0.4.0 输入框工具行里的小开关，升级为**输入框卡片上方的一条运行控制台**。运行操作使用明确的 **▶ 运行按钮**，旁边提供 **■ 取消按钮**；它不再只是给主对话加一段路由提示，而是可以真正选择、启动、取消已完成配方，实时显示步骤和进度，并在完成时直接向用户提示和展示产品。**0.5.1** 修复了直接原生隔离子会话的深度参数（`maxDepth:1`，按绝对深度计数；深度 2 的递归仍被拒绝），并让 worker 启动失败或宿主重载中断时的活动步骤如实变为 `failed`、写入固定耗时，只按已完成步骤计进度。

**0.7.0：运行按钮内的逐命令人工审批。** 默认 `ask` 不再意味着按钮只能失败：按钮路径为模型步骤前后的命令都注入交互回调，遇到未获批准的 `ask` 会停住并在控制台显示审批区，由用户亲自选择“批准一次”或“拒绝”。普通 `generic_workflow` 工具调用仍无此回调，继续以 `COMMAND_APPROVAL_REQUIRED` fail closed。

## 界面与交互

- **位置**：`conversation.input.dock`（输入框卡片上方，与原生任务/队列 dock 同一区域），id `generic-workflow-run-dock`，order `10`。宽度沿用 DSH composer/dock 的 CSS 变量与主题 token，不再挤占权限、模型选择器所在的一行。
- **条件显示**：当前 live 会话的工作区没有任何“结构完整的已完成配方”时，组件直接返回 `null`，不占位。坏 JSON、缺模板、未完成配方不会出现。
- **空闲时一行**：`● 工作流 [选择配方 ▾]   N 个已完成 · 悬停查看输入与步骤   [▶ 运行] [■ 取消] ▾`
  - 带箭头的选择框切换有限配方；原生 `<select>` 支持键盘、触屏。
  - **▶ 运行是普通按钮**（`<button type="button">`，带 `aria-label`/`title`），不再是开关/滑块。空闲时点击即开始运行所选配方；运行时按钮禁用。完成后文案为“再次运行”，失败或取消后为“重新运行”。
  - **■ 取消按钮**始终在运行按钮旁；空闲/完成时禁用置灰，启动中或运行中可用。点击后变为“取消中…”，并调用 `POST /api/generic-workflow/ui/run/cancel`。取消只中止该工作流自己的启动 controller / 隔离子智能体，不触碰主智能体或主对话。
  - `▾` 可固定/收起详情；鼠标移入整条控制台或聚焦任意输入框时详情展开并保持可编辑，移出后若未固定则收起。
- **人工审批区**：`ask` 的直接命令到达 spawn 边界时，运行仍保持活动，控制台自动展开并用警示色显示“需要你的批准”、步骤 id、一行摘要、策略来源与原因，以及逐项转义的完整 argv（如 `"C:\Program Files\node.exe" "-e" "two words"`），参数边界和含空格的值不会糊在一起。已声明的 secret 及常见凭证形状由引擎既有脱敏替换为 `[REDACTED]`；待批内容不写入运行记录、状态文件或主对话。两个按钮是 **批准一次** 与 **拒绝**，没有“始终允许”或“改成 allow”快捷项。提交决定时两个按钮一起锁定；批准后审批区消失、命令继续执行，拒绝后审批区消失、该步骤以 `COMMAND_APPROVAL_REJECTED` 失败并显示真实错误。每条 `ask` 命令各问一次，每次运行/重试都不继承上次批准。
- **悬停/展开详情**：显示所选配方描述、真正的输入表单和全部步骤（序号、id、type、状态）。
  - 输入按配方声明的类型转换：`string`、`number`、`integer`、`boolean`；`secret` 使用密码输入框且不回显。
  - 必填项为空会在前端提示具体字段，不发送启动请求；非法数字/整数/布尔值也在前端拦截，后端引擎仍再校验一遍。
  - 可选项留空会被省略，由配方默认值生效。
  - 密码字段不进入 UI 的提示、进度或 toast。
- **运行时**：选择器、输入、运行按钮禁用；取消按钮启用。一行显示进度条 + `##%` + 已完成/总步骤 + 当前阶段，例如 `62% · 2/4 步 · 智能体待命 think`。后端轮询真实 run 状态，每 650ms 刷新；详情自动展开，逐项显示每步 `○ 等待 / ● 进行中或智能体待命 / ✓ 已完成 / ✕ 失败 / ⊘ 已取消`，失败步骤显示错误码与消息。底部注明“独立智能体执行 · 不改动当前对话上下文”。
- **完成时直接提示用户**：
  - 当 Host 观察到同一个 runId 从活动状态进入 `completed`，控制台自动展开产品区，显示绿色 toast，例如 `account-review · 已完成 · 4/4 步 · 100% · report.md · review.json`，同时通过 DSH 的 `inputActions.notify('info', …)` 显示宿主内通知。
  - 产品区显示该 run 在 durable state 登记的最终文件与发布目录（已发布时标注发布位置，否则说明保存在运行目录）。
  - 失败进入 `failed` 时用红色提示显示真实失败步骤/错误码；不伪装成功。
  - 点击取消后进入 `cancelled`：活动步骤标为 `⊘ 已取消`，不再算活动进度，只显示已完成步骤的比例；toast/DSH 通知显示“已取消”。可重新运行创建全新 run；旧取消 run 与已产生内容保留，不覆盖、不伪造完成。取消状态写入 `ui-runs.json` 的 `cancelled` 标记，Host 重载后仍显示已取消。
  - toast 可手动关闭；选择其他配方或开始新运行时清除旧提示。

### 鼠标悬停使用提示（已审查补齐）

所有容易误解或可能被截断的位置都有原生 `title` 悬停说明，并保留 `aria-label`：

- 整条控制台/“工作流”标题：说明“选配方、填必填项、点运行；悬停看输入和步骤”；空闲右侧文字也保留可见的悬停提示。
- 配方选择器：悬停显示当前配方名称、完整描述和“点击切换、运行时不能切换”。
- **▶ 运行**：悬停说明当前动作（立即运行/再次运行新建且不覆盖旧产品/运行中禁用请点取消）、隔离执行不改主对话，以及当前进度。
- **■ 取消**：可用时说明只取消当前工作流启动或隔离子智能体，不影响主智能体/主对话/草稿；禁用时说明当前没有可取消的运行。
- 详情箭头：说明固定/收起及输入聚焦保持展开的行为。
- **每个输入字段**（行、标签、说明、输入框/下拉框统一 `title`）：完整显示 `名称 — 类型 · 必填/可选 · secret?`、配方原始描述（不再单行省略，允许换行）、非 secret 默认值，以及使用提示：必填留空不会启动；可选留空使用默认或省略；secret 不回显在界面提示/进度/toast。
- 进度文字：说明进度来自真实状态，并附当前阶段/步骤。
- **每个步骤行**：显示序号、id、type、真实状态；有 attempts、耗时/已耗时时显示，失败时附错误码与消息。
- 最终产品区：说明来自本次登记的最终文件与发布位置，悬停列出完整文件名和目录。
- 设置页主要操作也补齐：保存、放弃修改、检查更新、DSH 原生更新、市场热更新、回滚、刷新已完成文件、预览文件。原有可见说明全部保留。

## 点击运行后发生什么

1. 浏览器调用插件自己的认证同源路由 `POST /api/generic-workflow/ui/run/start`，只带 `sessionId`、所选 `workflow` 与已校验类型的 `inputs`。
2. Host `createRunConsole` 解析当前 live 会话的工作目录，确认配方仍在本次“已完成”目录中，**直接调用与工具相同的 durable engine `startRun`**，并注入绑定本会话、本次启动 controller 的 `approve` 回调。本地步骤（collect/render/write 等）按序执行；`allow` 直接执行，`deny` 仍在到达审批前拒绝。直接 `command` 的最终策略为 `ask` 时，`startRun` 在创建待批请求后等待；此时不 spawn，浏览器轮询 `GET …/run?sessionId=…` 看到 `approval` 后显示审批区。
3. `startRun` 暂停在唯一的 `agent` 步骤时，Host 启动一个**独立的 DSH 原生隔离子智能体**：
   - `ctx.subagents.startActivation({provider:'spawn', parent:当前会话 agent, delivery:'caller', maxDepth:1, outputSchema:{result:string}, prompt:隔离提示+该步骤的真实受限提示})`；
   - 新子会话、不继承主对话历史；只处理这一工作流步骤；不能递归委托；没有主对话完成通知；
   - 子智能体只返回结构化 `{result: string}`；Host 再校验非空与 `MAX_RESULT_BYTES`，然后调用同一个 `submitRun({workspace,runId,result})`，后续本地步骤与发布继续执行。`submitRun` 同样携带本隔离 worker 的审批回调，所以**模型步骤之后的 `ask` 命令也会停下等待界面决定**；`GET …/run/status?sessionId=…&runId=…` 返回当前 `approval`，650ms 轮询照常展示活动步骤。
4. UI 的 650ms 轮询读取同一 run 的真实状态；完成事件来自 durable state，不依赖模型在对话里自报。

### 审批决定如何生效

- `POST /api/generic-workflow/ui/run/approval` 只接受 `{sessionId, approvalId, approved: true|false}`。`approvalId` 是 Host 为这一次等待随机生成的 256-bit 不透明标识，单次有效并绑定 live `sessionId`；浏览器只提交“对哪个待批请求作什么决定”，不提交命令、可执行文件、策略或任意放宽选项。跨会话、过期或重复的决定返回 `APPROVAL_NOT_PENDING`，不会生效；畸形 id/非布尔决定直接被拒绝。
- 引擎产生待批请求时已经完成模板渲染和策略判定，Host 只暂存并展示引擎传入的脱敏 `executable`、`args`、策略来源/原因，不重新解释命令。用户在界面选择 **批准一次** 才以 `true` 结算该 Promise，循环中下一条 `ask` 仍需再次批准；选择 **拒绝** 以 `false` 结算，引擎记 `COMMAND_APPROVAL_REJECTED` 且绝不调用 `runProcess`。运行控制台始终以 `rememberApproved:false` 调用引擎，不写 `.generic-workflow/approvals`。
- 等待期间点 **取消**：启动中取消 `startController`，模型步骤后取消隔离 worker controller；abort 监听器把待批 Promise 结算为拒绝并立即清除内存记录，因此命令不会在取消后补跑。若引擎已因拒绝/中止写下失败步骤，控制台对由取消触发的 `COMMAND_APPROVAL_REJECTED`/`ABORTED` 仍如实投影为 `cancelled`，且迟到的 `submitRun` 结果不会覆盖用户取消。真实命令错误不会被伪装成取消。
- 待批请求和决定不写入 `ui-runs.json`，Host 重载/dispose 会结算为拒绝并取消所属启动/worker；不会自动批准或在重启后恢复成待批准。已声明的 secret 只以 `[REDACTED]` 出现在审批响应；原始 argv 仅由引擎用于真实 spawn 和精确调用指纹，不进入控制台投影。
- `deny` 永远先于人工审批生效；需要人工确认的只有最终判定为 `ask` 且尚未命中会话批准记忆的命令。该界面审批不是命令沙箱，也不能限制脚本内部行为。

### 为什么不向主智能体发消息

0.4.0 的尝试是把提示说给主对话模型，让主模型调用工具；这会把工作流指令放进主对话上下文。0.5.0 明确改为：

- **不调用 `agent.followup()` / `steer()` / `inject()` 向主对话发送工作流指令**；
- 不向主智能体写入 user-role 消息、不追加系统提示、不修改它的草稿、不会取消/抢占正在运行的回合；
- 主智能体正在处理别的任务时，工作流子智能体独立并发运行，互不阻塞；完成通知只走 UI toast / DSH composer notice，产品列表由 Host durable state 投影，不进入模型上下文；
- 子智能体仅作为 DSH 原生 subagent 记录存在，不继承父会话 transcript，只把短结构化结论交给 Host 用于 `submit`，不把子会话内容回灌主对话；
- 主对话的草稿、消息、工具调用与上下文均保持原样。自动测试断言 fake 主 agent 的 `followup` 调用次数始终为 `0`，唯一 native activation 的 `parent` 用于 DSH 归属与权限继承，未向其投递任何消息。

这比“向正在运行的智能体追加一条用户命令”更克制：追加到主对话的指令必然改变上下文或插入待办，所以这里把执行和通知都隔离在独立子智能体与 UI 层。

## 真实进度口径

`summarizeRunState(state)` 只投影 engine `state.json` 的非敏感字段：

- 每步：序号、id、type、status、attempts、开始/完成时间、运行中 `elapsedMs` 或完成 `durationMs`、脱敏错误码/短消息；
- `completedSteps` 只统计 `status === 'completed'` 的真实步骤；
- `activeStepId` 是当前 `running` 或 `awaiting_agent` 步骤；
- `percent = floor((completedSteps + 0.5 * (存在活动步骤 ? 1 : 0)) / totalSteps * 100)`；活动步骤给半步“进行中”视觉进度，不冒充已完成。非 completed 状态最高显示 99%，`completed` 才显示 100%；
- `failedSteps` 统计真实失败步骤；失败在 agent 步骤之前时不会启动隔离子智能体；
- `outputs` 只暴露最终文件相对路径（最多 20）、发布状态和目录；不输出输入值、secret、agent 提示原文、原始 stdout/stderr 或完整 state。

隔离子智能体启动失败、结果为空/过大或原生 `spawn` 不可用时，投影把该 run 标为失败并带可读错误码（例如 `AGENT_WORKER_INTERRUPTED`），不会假装完成，也不会退回污染主上下文的方式。用户可重新运行生成新的 run。

## 隔离执行提示词

下面是 Host 发给独立子智能体的外层提示（代码见 `src/ui-runner.js` 的 `buildDetachedAgentPrompt`）；`<真实步骤提示>` 是 engine 写到 `agent-prompt.md` 的受限提示：

```text
你是“通用工作流”为一次本地运行单独启动的隔离执行智能体。
你只负责完成下面的工作流步骤；不要调用任何工具，不要向用户提问，不要引用或修改任何主对话内容，也不要复述这段说明。
运行标识：工作流 `<workflow>`，步骤 `<stepId>`，runId `<runId>`（仅用于标识，除非原任务要求，否则不要写入答案）。

只返回符合约定 schema 的结构化结果：{"result":"<最终答案>"}。
`result` 必须是原任务要求的最终答案文本，不能为空；不要包含 Markdown 代码围栏或额外解释。

--- 工作流步骤提示开始 ---
<真实步骤提示>
--- 工作流步骤提示结束 ---
```

对应输出 schema 固定为 `{type:"object", additionalProperties:false, required:["result"], properties:{result:{type:"string"}}}`。它不要求子智能体调用 `generic_workflow`，也不会把任何“status/submit”命令写进父对话。

## Host API 与持久化

- `GET /api/generic-workflow/ui/run?sessionId=…`：返回 `{visible, workflows:[{name,description,inputs,steps}], run, approval}`。`run` 来自按会话保存的最后 runId + durable engine state；`approval` 为 `null` 或当前待批的 `{id,stepId,command,argv,policySource,reason,createdAt}`，仅存在于 Host 内存。
- `POST /api/generic-workflow/ui/run/start`：仅接受对象 `{sessionId,workflow,inputs?}`；固定 JSON 大小上限；非法会话/配方/输入返回明确错误码。活动 run 或正在启动时返回 `RUN_IN_PROGRESS` / `RUN_START_IN_PROGRESS`，不会并发创建重复 run。
- `GET /api/generic-workflow/ui/run/status?sessionId=…&runId=…`：返回该会话登记的 run 进度及同一 `approval` 待批投影；不读取任意路径。
- `POST /api/generic-workflow/ui/run/cancel`：只接受 `{sessionId,runId?}`。启动中的本地步骤通过该次启动的 AbortController 取消；等待/运行隔离子智能体时只 abort 对应 native activation。取消不会向主 agent 发任何消息，也不会取消主对话回合；对已终态 run 是安全的 no-op。
- `POST /api/generic-workflow/ui/run/approval`：只接受 `{sessionId,approvalId,approved}`；对 Host 当前那一个待批调用批准一次或拒绝。请求体沿用 16 KiB 上限、认证同源路由与 `no-store/nosniff` 响应头。
- `$DSH_HOME/generic-workflow/ui-runs.json` 只保存 `{version,plugin,sessions:{sessionId:{runId,workflow,startedAt}}}`，不保存输入、secret、提示或产品内容。热更新后新实例读回 runId 并继续投影完成状态；运行中的隔离子 worker 若因 Host 重载被中止，run 明确标为 `AGENT_WORKER_INTERRUPTED`，不静默伪造成功。
- 0.4.0 的 `chat-mode.json`/旧 chat 路由不再由入口启用，也不会自动注入旧提示。

## 边界与真机验收记录

- 自动测试覆盖真实 `startRun` + fake native activation 的完成/取消/失败投影，并模拟安装版 `DEPTH_EXCEEDED` 约束。0.7.0 共 **76 项通过**；其中 `test/ui-runner.test.mjs` 覆盖模型步骤前/后待批、脱敏 argv、跨会话/重复/非法决定、批准一次、拒绝、取消与迟到提交、无记忆及不落盘；`test/ui-update.test.mjs` 覆盖新增认证路由与内联审批区。fake 用于分支回归，真实 DSH Host/浏览器点击验收需单独记录，不能由这些离线测试冒充。
- 2026-12-25 在 DSH Desktop 0.3.0-rc.2 的独立测试会话中完成真机验收。首次运行暴露了 `maxDepth:0` 与 DSH 绝对深度语义不符，真实子会话启动被 `DEPTH_EXCEEDED` 拒绝；修为 `maxDepth:1` 后，真实模型子会话成功完成 4/4 步、100%，控制台展示绿色完成 toast 与登记产品 `digest.md`，另观察到原生悬停 `title`、输入字段和失败红色错误。
- 并发隔离验收：主智能体回合运行期间再次点击运行，主回合 07:54:32.992Z–07:55:00.217Z 与隔离子会话 07:54:46.220Z–07:54:55.696Z 重叠；子会话独立完成并登记产品，主会话仅保留自己的提示、计时工具调用与回复，没有工作流提示、子代理输出或产品正文进入模型消息。DSH 自身会把子会话登记为 `subagent/catalog` 事件。
- 取消按钮、输入前端校验、内部工具调用失败和真实线上 dshmarket Apply/回滚仍主要由自动测试/源码核对覆盖；上述真实模型点击验收不等同于对每个分支都做了真机操作。

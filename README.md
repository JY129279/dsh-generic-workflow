# Generic Workflow（通用工作流）

一个 DeepSeek Harness（DSH）本地串行工作流运行器：确定性步骤在工作区执行，唯一的主 `agent` 步骤负责需要模型判断或创作的部分。它适合步骤已经明确的本地材料处理，不是通用自动化平台、操作系统沙箱或任意任务编排系统。

> 当前版本 **0.9.0**（[GitHub Release v0.9.0](https://github.com/JY129279/dsh-generic-workflow/releases/tag/v0.9.0)，新增按对话启停 Generic Workflow 的开关）。这是零运行时 npm 依赖、默认恰好一个主 agent 步骤的本地串行工作流运行器，保留旧配方、运行产物与热更新路径。命令默认仍是人工批准 `ask`，只有可信配方显式 `allow` 才直接执行；新 run 快照规范化配方与引擎读取的模板，提交/重试前校验摘要，并明确披露未冻结的外部脚本。**输入框上方的单行运行控制台**在打开当前对话开关且工作区有结构完整的已完成配方时出现，提供配方选择、悬停说明、▶ 运行、■ 取消、进度与产品展示；**0.7.0 起，点运行后遇到 `ask` 命令会在控制台内停下来，由你逐条选择“批准一次”或“拒绝”**，批准不记入配方或会话记忆，取消也不会补跑。隔离子智能体不向主对话注入提示、输出或完成通知。**0.8.0 适配 DSH 0.4.0-rc.2：子代理不再使用 `outputSchema` 结构化返回，改为从最终助手文本解析 JSON 后校验。** 完整行为见下文；历史真机验收属于对应版本，不代替 0.9.0 的实机验收。

> **0.8.0 发布边界：** `commandPolicy` 缺失时默认 `ask`。输入框上方的运行控制台对模型步骤前后的直接命令都提供逐命令人工审批；普通 DSH 工具调用没有交互审批界面，遇到未批准命令仍 fail closed，可用随包 CLI 或注入审批回调。新 run 冻结规范化配方、`render.template`、`agent.promptFile` 并在提交/重试前校验；命令可执行文件、脚本、依赖、运行时读取的数据与子代理内部行为**不在冻结范围**，需要自行固定版本或校验哈希。结果会披露冻结范围与未冻结的外部脚本；极小 `maxBytes` 可能省略披露行，完整记录见 `state.json` 与 `execution-inputs.json`。旧 `chat-mode` 入口已弃用，仅保留兼容测试。


![Generic Workflow 示意图：厚重的本地资料经确定性漏斗变成一张小提示卡，只为模型判断暂停，随后生成并保存结果](docs/preview.svg)

## 把这段话直接发给你的 AI（AI-first 上手）

普通用户不需要先背 action、字段名或 JSON。把下面这段复制给已经安装本插件的 AI 助手：

```text
我在 DeepSeek Harness 里装了 Generic Workflow（工具名 generic_workflow）。
请先调用 {"action":"help","topic":"overview"} 和 {"action":"help","topic":"authoring"} 了解它，然后帮我配置：
1. 先听我描述我要重复做的事情，只问我必须由我回答的业务问题（材料在哪、想要什么输出、哪些步骤绝不能做），不要让我选字段名或手写 JSON。
2. 帮我在当前工作区的 .generic-workflow/workflows/<取个名字>.json 起草一份配方；命令只用本机已有的可信程序，不拼 shell、不联网上传我的文件。新生成的配方只要有命令，就先把该命令步骤设为 policy:"ask"。
3. 写好后先调用 {"action":"lint","workflow":"<名字>"}，用人话告诉我：会读哪些文件、会运行什么命令、哪一步才调用模型、结果保存到哪、有没有需要我审批的命令。我确认后再 start。
4. 如果命令处于 ask，而普通 DSH 工具调用里没有交互审批界面，请直接用人话告诉我“这条命令还没获批，所以不会运行”，并说明我可以自己用随包 CLI 审批、在输入框上方的运行控制台点运行并逐条选择“批准一次/拒绝”，或在我明确确认后才调整可信配方策略；你绝不能绕过、自己批准或偷偷改成 allow。
5. 完成后调用 {"action":"outputs"} / {"action":"outputs","runId":"…"} 核对最终文件、大小、时间与发布位置，需要时用 file 查看有界预览；最后用一句话告诉我结果文件在哪、下次怎么再次运行。
```

AI 的推荐工作流、最少提问模板和配方约定见 [`docs/AI_AUTHORING.md`](docs/AI_AUTHORING.md)。工具 description 与 `help` 都按“AI 是第一读者”编写；人只需确认方案、提供文件、必要时审批命令。

## 输入框上方的工作流运行控制台（0.5.0 引入，0.5.1 修复稳定）

- **位置与排版**：注册到 `conversation.input.dock`（输入框卡片上方），一条紧凑单行：`● 工作流 [选择配方 ▾]  N 个已完成 · 悬停查看输入与步骤  [▶ 运行] [■ 取消] ▾`。沿用 DSH composer/dock/CSS 主题变量，不再挤进工具行。
- **条件显示**：当前 live 会话工作区没有结构完整的已完成配方时组件返回 `null`；坏 JSON、缺模板或半成品被排除。选择框可切换多个配方；悬停/聚焦详情按钮/运行中会展开输入表单与步骤列表，已填输入按配方保留，可选项留空用默认值，secret 字段不回显。
- **按按钮直接运行/取消**：`▶ 运行` 是普通 `<button>`（不再是开关/滑块），点击后 Host 直接调用真实 durable engine `startRun` 执行本地步骤；遇到 `agent` 步骤时启动独立原生隔离子智能体完成受限提示，Host 校验非空且不超过 `MAX_RESULT_BYTES` 的结构化 `result` 后调用 `submitRun` 继续本地收尾/发布。0.5.1 按 DSH 的绝对深度语义传 `maxDepth:1`，允许直接隔离子会话执行，同时继续禁止它向深度 2 递归委托。整个过程不向主智能体追加消息或命令。`■ 取消` 始终在旁，启动中/运行中可用：只 abort 当前启动或隔离子智能体，run 投影为 `cancelled`、活动步骤 `⊘ 已取消`、停止计入活动进度；不触碰主 agent/主对话，可重新运行新 run，取消标记跨 Host 重载保留。
- **`ask` 命令在按钮运行中由你亲自审批**：默认策略仍是 `ask`，不会为了按钮自动放行。`startRun`（模型步骤之前）和隔离 worker 的 `submitRun`（模型步骤之后）遇到需要人工批准的直接命令时都会先停住，在控制台内显示待批步骤、策略原因与逐项转义的完整 argv（已声明的 secret 脱敏）；在你选择 **批准一次** 或 **拒绝** 之前绝不 spawn。批准只对这一次调用有效，不改配方/默认策略、不记住批准；拒绝使该步骤以 `COMMAND_APPROVAL_REJECTED` 失败。等待期间点取消按拒绝处理并投影为 `cancelled`。这与普通 `generic_workflow` 工具调用仍无交互审批界面、`ask` 会以 `COMMAND_APPROVAL_REQUIRED` fail closed 是两条不同路径。
- **进度与步骤**：运行行实时显示进度条与 `##%`、`completed/total 步`、当前阶段/活动步骤；详情逐项显示 `等待 / 进行中·智能体待命 / 已完成 / 失败` 与错误码。进度来自 engine `state.json`：已完成步骤计 1，活动步骤计 0.5，向下取整，非 completed 最高 99%，仅 completed 为 100%。轮询 650ms，不编造进度。**若隔离子 worker 启动失败或 Host 重载将其中断，投影把活动步骤标为 `failed` 并写入真实错误码、消息和固定耗时，只按已完成步骤计百分比，不再显示“待命”或持续计时；不伪造引擎终态。**
- **完成提示与产品**：Host 观察到同一 runId 进入 `completed` 后，控制台自动展开产品区并显示 toast + DSH composer 通知（`inputActions.notify`），列出登记的最终文件/发布目录；失败提示真实失败步骤与错误码。轮询状态保存在 `$DSH_HOME/generic-workflow/ui-runs.json`，只存 runId/workflow/启动时间，不含输入或 secret。
- **鼠标悬停使用提示**：选择器、运行/取消按钮、详情箭头、进度、每个输入字段与步骤行、产品区以及设置页主要操作都有 `title` 悬停说明和 `aria-label`。输入说明不再单行省略，悬停完整显示名称/类型/必填或可选/默认值/配方描述/使用提示；secret 不显示默认值，提示只用于本次运行且不会回显。运行中可悬停取消按钮确认只取消工作流隔离任务、不影响主智能体。
- **不影响主智能体工作、不污染上下文**：工作流不在主对话里注入 system prompt/user message/followup；主智能体忙碌时，独立隔离子任务可并发运行，不抢占、不取消、不覆盖草稿。完成通知是 UI 层提示，不同步给主模型。0.5.1 真机验收中，主智能体回合与隔离子会话实际重叠运行，子会话独立完成并产出 `digest.md`；主会话模型消息中没有工作流提示、子代理输出或产品正文（DSH 自身仍会写入 `subagent/catalog` 登记事件）。生成给隔离子智能体的外层提示词与边界全文见 [`docs/RUN_CONSOLE.md`](docs/RUN_CONSOLE.md)。0.4.0 的旧开关/旧提示文档仅作历史实现参考，入口已不再启用。

## 按对话启停（0.9.0）

- 每个对话在输入框上方都有自己的「本对话已启用 / 未启用」开关，默认关闭。打开后当前对话才能看到 `generic_workflow` 工具并使用运行控制台；关闭后工具从该对话的模型工具集中隐藏，Host 侧仍以 `tools.guard` 拒绝陈旧直接调用。
- 开关只影响当前对话，不删除配方、运行产物或正在跑的运行；运行中界面禁止切换。关闭或暂无配方的对话仍保留紧凑开关条，不会让入口消失。
- 偏好写入 `$DSH_HOME/generic-workflow/session-switch.json`，热更新和重启后恢复；升级时兼容读取旧 `chat-mode.json` 中已打开的会话，不删除旧文件。运行中的工作流不会因切换开关被自动取消。

## 安装与运行

需要 DeepSeek Harness `0.4.0-rc.2` 和 Node.js `>=20`。运行时只用 Node 内置模块，`dependencies` 为空，不需要构建、API Key、数据库或额外服务。

- **DSH 插件管理**：在插件页选择本地目录，或让 `plugin_manager` 的 `install_bundle` 指向本仓库目录。
- **GitHub 源码**：`dsh plugin --profile <你的profile> add github:JY129279/dsh-generic-workflow`。
- **预构建包与更新包**：GitHub 已发布 [v0.9.0](https://github.com/JY129279/dsh-generic-workflow/releases/tag/v0.9.0)，新增按对话启停开关。安装或升级到该 Release：

  ```sh
  dsh plugin --profile <你的profile> add https://github.com/JY129279/dsh-generic-workflow/releases/download/v0.9.0/dsh-generic-workflow-0.9.0.tgz
  ```

  已发布资产为 `dsh-generic-workflow-0.9.0.tgz`、同字节浮动名 `dsh-generic-workflow.tgz`、`SHA256SUMS.txt`、`release-manifest.json`。**npm registry 包 `dsh-generic-workflow` 未发布**；市场目录继续使用 `releases/latest/download/dsh-generic-workflow.tgz` 浮动资产，旧客户端缓存可能需要刷新或重启（[`docs/HOT_UPDATE.md`](docs/HOT_UPDATE.md)）。本地产物 `release/` 被忽略，不进插件包。

安装后只注册一个模型工具 `generic_workflow`，并在 DSH 插件详情页的 **Plugins → 已安装 → Generic Workflow** 内提供真实设置/管理页，在对话输入框上方提供上述条件显示的单行运行控制台。`sessionProjections` 是**可选** usage 来源，不是加载硬依赖。

## 跑通自带示例

### 1. 离线演示与开发校验

```sh
npm run check       # node --check 全部源码/测试/脚本，并解析 JSON 与 bundle 清单
npm test            # node:test，全部离线
npm run demo        # reading-digest 端到端：本地步骤 -> 暂停 -> 离线脚本模拟提交 -> 本地收尾
npm run benchmark   # 可复现的 UTF-8 字节对照，自动清理 bench/.work
```

`npm run demo` 提交的是写死的示例答案，用来代替模型回答，不调用任何付费模型。真实引擎输出以 `status: awaiting_agent` 开始，以 `status: completed` 和保存好的 `digest.md` 结束。演示会在 `examples/reading-digest/.generic-workflow/runs/` 留下缓存；它被 `.gitignore` / `.npmignore` 忽略，可删除。

### 2. 在 DSH 里

把 [`examples/reading-digest`](examples/reading-digest) 作为工作区打开（自带 4 篇合成笔记、分析脚本、模板和配方），然后直接说：

> 请先用 generic_workflow 的 list 看看有哪些工作流，再启动 digest，标题用「Calm software notes」，读者是 team leads。按暂停时给你的提示写摘要并提交。

模型会 `list` → `start`（本地收集、分析后暂停，只返回有界提示）→ 完成提示并 `submit`（本地渲染并保存 `digest.md`）。产物在 `.generic-workflow/runs/<runId>/digest.md`；换会话后可凭 `runId` 调 `status` 取回当前有界提示，再 `submit`。`status` 还会附一行紧凑的 `agentUsage`。

### 3. 用 CLI 体验（也可在终端里交互审批）

仓库自带零依赖 CLI `scripts/workflow-cli.mjs`，安装包后 bin 名为 `generic-workflow`。它也支持 `list / lint / help / start / status / inspect / submit / retry`。

```sh
# 只读检查与 AI 指南
node scripts/workflow-cli.mjs help policy
node scripts/workflow-cli.mjs lint policy-demo --workspace examples/command-policy
node scripts/workflow-cli.mjs lint policy-ask-demo --workspace examples/command-policy

# 默认拒绝、仅放行一条窄规则的示例：不需要审批
node scripts/workflow-cli.mjs start policy-demo --workspace examples/command-policy --inputs '{"topic":"weekly ops"}'

# 交互审批示例：需要审批的命令步骤会显示完整调用并问 [y]一次 / [a]本CLI会话记住 / [N]拒绝
node scripts/workflow-cli.mjs start policy-ask-demo --workspace examples/command-policy --remember --session my-cli-session
```

`start` 暂停后，把回答写入文件，再执行 `generic-workflow submit <runId> --workspace <工作区> --file answer.md`；`inspect <runId>` 查看每步状态、耗时、退出码与有界预览。`--session ID` 必须由调用者显式提供，才能让**明确的同一 CLI 会话**在多次进程调用间复用已有人工批准的哈希；不传时每次 CLI 进程都是新会话，不继承。

`examples/command-policy` 是自包含的示例工作区：`policy-demo.json` 用 `commandPolicy.default:"deny"` 加一条仅匹配 `node ... scripts/report.mjs` 的 allow 规则；`policy-ask-demo.json` 给同一条命令显式加 `policy:"ask"`，用 CLI 可以看到审批提示。两个配方都只运行本地的 [`scripts/report.mjs`](examples/command-policy/scripts/report.mjs)，不联网。

## 工具：`generic_workflow`

只注册一个工具，`action` 有九个。前五个与 0.1.x 语义兼容；`inspect`/`lint`/`help`/`outputs` 都是只读、不执行配方、不创建 run。

| `action` | 必填参数 | 行为 |
|---|---|---|
| `help` | 无 | AI 第一读者的短说明。`topic` 可选 `overview`（默认）、`quickstart`、`authoring`、`policy`、`usage`；不需要 agent session，只受 `maxBytes` 约束。 |
| `list` | 无 | 只读列出工作区配方与输入声明（类型、必填/可选、默认值、secret）。 |
| `lint` | `workflow` | 只读静态校验：JSON、字段、类型、唯一 agent、模板/`promptFile` 是否存在与大小、context 是否由前面声明为产物（否则 warning）、命令策略静态提醒。错误定位到具体字段，不执行命令、不建 run。 |
| `inspect` | `runId` | 只读有界执行轨迹：每步状态、起止时间、耗时（命令为实测 `durationMs`，其他步骤由起止时间推导；运行中显示 `elapsedMs`）、attempts、命令 exitCode/stdoutBytes/stderrBytes/policy、错误码/消息和脱敏后的输出/日志预览；整体受 `maxBytes` 截断并指向完整本地文件。 |
| `outputs` | 无 / `runId` / `runId`+`file` | 只读查看完成产物。无参数列出最近完成的 runs、最终文件名、字节数、生成时间、完成状态、发布状态/路径；给 `runId` 列出该 run 的最终文件元数据；再给 `file` 返回该受控文件的有界脱敏预览（`file="published:digest.md"` 查看脱敏发布副本）。只接受该 run 明确登记的最终文件，不接受任意工作区路径；未完成/缺失/未登记都明确报错，总输出受 `maxBytes` 约束。 |
| `start` | `workflow` | 校验输入，创建新 run，执行本地步骤直到 agent 暂停、失败或完成。`inputs` 可省略可选/有默认值的输入。 |
| `status` | `runId` | 读取落盘状态；`awaiting_agent` 时重发当前那一步的有界提示，已完成/失败时给短状态；末尾始终尽量保留紧凑 `agentUsage` 行（正文截断也不丢 footer）。 |
| `submit` | `runId`, `result` | 仅接受停在 agent 的 run。保存答案，取 usage 区间差值，继续后续本地步骤。已完成的重复提交幂等，忽略新答案并说明。 |
| `retry` | `runId` | 只重置并重跑失败的步骤；已完成本地步骤和已提交的 agent 答案保留。 |

额外参数：

- `maxBytes`：单次工具结果文本 UTF-8 上限，默认 `4096`，范围 `256..65536`；agent 步骤自己的 `maxBytes` 同样生效，取更严格值。超限用 UTF-8 安全截断，带 `truncated` 标记与全文路径。
- `rememberApproved`（`start`/`submit`/`retry`，默认 `false`）：**仅在本次命令已经由交互回调明确批准之后**，才尝试为该 DSH 会话记住精确调用哈希；它绝不会自行批准。工具调用本身不提供交互审批回调，所以第一次遇到 `ask` 会安全失败并提示用 CLI/嵌入回调；人工批准后再次调用时可复用同会话记忆。
- `topic`：仅用于 `help`，默认 `overview`。

工具结果是短状态、下一步、必要的工作区相对路径和有界片段；不会回灌原始长日志。失败时给错误码、失败步骤、日志路径和有界预览。

## 配方格式

配方是 `.generic-workflow/workflows/<name>.json`。`name` 匹配 `[a-z0-9][a-z0-9_-]{0,63}` 且与文件名一致；`version` 只能是 `1`；未知字段会被拒绝。完整样例：[`digest.json`](examples/reading-digest/.generic-workflow/workflows/digest.json)、[`policy-demo.json`](examples/command-policy/.generic-workflow/workflows/policy-demo.json)。

```json
{
  "name": "digest",
  "version": 1,
  "description": "可选说明，会出现在 list 中",
  "commandPolicy": {
    "default": "deny",
    "rules": [
      { "decision": "allow", "executable": "node", "argsAll": ["scripts/extract.mjs"] },
      { "decision": "ask", "executable": ["git", "npm"], "argsAny": ["push", "publish"] },
      { "decision": "deny", "executable": ["rm", "del"], "argsAny": ["-rf", "--force", "/s"] }
    ]
  },
  "outputs": { "root": "deliveries", "template": "{{workflow}}/{{date}}/{{runId}}", "overwrite": "version" },
  "inputs": {
    "title": { "type": "string", "required": true, "description": "标题" },
    "period": { "type": "string", "default": "this week" },
    "access_token": { "type": "string", "secret": true }
  },
  "steps": [
    { "id": "collect", "type": "collect", "from": "notes", "to": "collected.md", "extensions": [".md"] },
    { "id": "extract", "type": "command", "command": ["node", "scripts/extract.mjs"],
      "args": ["--input", "{{runDir}}/collected.md", "--output", "{{runDir}}/facts.json"] },
    { "id": "compose", "type": "agent", "promptFile": "templates/compose.md", "context": ["facts.json"], "maxBytes": 3072 },
    { "id": "render", "type": "render", "template": "templates/final.md", "to": "final.md" }
  ]
}
```

### 输入声明

- `type`：`string`（缺省）、`number`、`integer`、`boolean`；`required` 缺省 `false`；`default` 必须符合类型，不能与 `required:true` 同时出现。
- 缺省且无 `default` 的可选输入会省略；模板引用不存在的变量显式报错。未声明输入、类型不符、缺必填项都在建 run 前拒绝。
- `secret:true` 的值会在日志、模型可见文本和提示中替换为 `[REDACTED]`；见安全边界。

### 步骤类型

默认必须有且只有一个 `agent` 步骤，最多 64 步。步骤 `id` 匹配 `[A-Za-z_][A-Za-z0-9_-]{0,63}` 且不重复。

| `type` | 字段 | 作用 |
|---|---|---|
| `collect` | `from`, `to`, `extensions?`, `recursive?`（默认 true）, `maxFiles?`（默认 500，最大 10000）, `maxFileBytes?`（默认 8 MiB） | 收集工作区内普通文本文件，按相对路径排序写成带 `===== FILE: … =====` 分节的文件。跳过符号链接；不收集 `.generic-workflow` 内部；无匹配文件报错。 |
| `command` | `command`（非空数组：可执行文件 + 固定参数）, `args?`（可模板化的字符串数组）, `cwd?`（默认 `.`）, `timeoutMs?`（默认 30000，100..300000）, `policy?`（`allow`/`ask`/`deny`，缺省继承配方） | `spawn(..., {shell:false})` 直接执行，不拼 shell。stdout/stderr 原始字节与行数计入指标；每流最多 4 MiB，超限终止并失败；脱敏日志落盘 `logs/`。非零退出、超时、启动失败、取消、策略拒绝/未批准都进入可恢复的 `failed`。 |
| `render` | `template`（相对**配方目录**）, `to`（相对运行目录）, `final?`（默认 true） | 替换模板变量并保存到运行目录；模板最大 1 MiB。成功且 `final` 非 false 时列为最终文件，完成后可发布。 |
| `write` | `to`, `content`（字符串模板）, `final?`（默认 true） | 写模板化内容到运行目录。成功且 `final` 非 false 时列为最终文件；中间事实/调试可设 `final:false`。 |
| `agent` | `prompt` 或 `promptFile` 二选一, `context?`（运行目录文件数组）, `maxBytes?`（默认 4096，256..65536） | 渲染提示、附加少量上下文、脱敏保存为 `agent-prompt.md`，返回有界提示并暂停。每个 context 文件最大 8 MiB；不能指向状态/日志等内部文件。 |

子进程继承环境变量并额外得到 `GENERIC_WORKFLOW_RUN_ID`、`GENERIC_WORKFLOW_NAME`、`GENERIC_WORKFLOW_RUN_DIR`、`GENERIC_WORKFLOW_WORKSPACE`。新 run 启动时会把规范化配方 JSON 和引擎托管的模板文件（`render.template`、`agent.promptFile`）复制到运行目录并登记 SHA-256；提交、重试前校验冻结副本，因此工作区之后修改模板不会改变该 run 的渲染结果。**命令可执行文件、脚本、依赖和运行时读取的数据不在冻结范围**；`retry` 仍会调用工作区当前的脚本，作者需要自行固定版本。旧 run 没有冻结清单时继续按历史方式读取工作区模板。

### 模板变量

只识别 `{{ dotted.name }}`，不做表达式求值。未知或尚未可用变量报错。

| 变量 | 值 |
|---|---|
| `{{inputs.<name>}}` | 解析后的输入。 |
| `{{agent}}` | 已提交的 agent 答案（`submit` 之后的本地步骤可用）。 |
| `{{steps.<id>.text}}` | `collect`/`render`/`write` 的生成物文本；`command` 的 stdout；`agent` 的已提交答案。 |
| `{{steps.<id>.stdout}}`, `{{steps.<id>.stderr}}`, `{{steps.<id>.exitCode}}` | 仅 `command`；stdout/stderr 是脱敏后的日志。 |
| `{{artifacts.<id>}}` | `collect`/`render`/`write` 产物相对运行目录的路径。 |
| `{{runDir}}`, `{{workspace}}`, `{{runId}}`, `{{workflow}}` | 运行目录绝对路径、规范化工作区绝对路径、runId、配方名。 |

需要字面量 `{{` 时目前通过输入或脚本处理。

## 命令安全护栏：`commandPolicy` 与 `policy`

命令默认走人工确认：**配方或插件省略策略时默认 `ask`，不会自动执行。** 直接放行必须显式选择 `allow`，不再依赖全局默认。随包的可信示例 `reading-digest` 用显式规则只放行自己的 `node scripts/analyze.mjs`，其他命令仍需批准；`command-policy` 示例同样显式声明默认拒绝与窄规则。

```json
{
  "commandPolicy": {
    "default": "deny",
    "rules": [
      { "decision": "allow", "executable": "node", "argsAll": ["scripts/report.mjs"] },
      { "decision": "ask", "executable": ["git", "gh", "npm"], "argsAny": ["push", "publish", "delete"] },
      { "decision": "deny", "executable": ["rm", "rmdir", "del", "format"], "argsAny": ["-rf", "--force", "/s", "/q"] }
    ]
  },
  "steps": [
    { "id": "report", "type": "command", "command": ["node", "scripts/report.mjs"], "policy": "ask" }
  ]
}
```

- `commandPolicy.default`：`allow | ask | deny`，缺省 `ask`。`steps[].policy`：可选，仅 `command` 步骤。配方显式写了 `commandPolicy.default:"allow"`（或命中显式 `allow` 规则）才直接放行；插件设置中的默认值只用于没有配置自身策略的配方。
- `rules` 最多 64 条，每条必须有 `decision` 和至少一个匹配器：`executable`（字符串或非空字符串数组）、`argsAll`、`argsAny`（字符串或非空字符串数组）。
- **简单规则，不是正则，也不是沙箱**：`executable` 只按可执行文件名（basename，大小写不敏感，Windows 的 `.exe/.cmd/.bat/.com` 归一化）比较，`"*"` 匹配任意可执行文件；`argsAll`/`argsAny` 对**每个已渲染 argv 参数**做大小写不敏感的**字面子串**匹配。`argsAll` 每个模式都须命中某个参数；`argsAny` 至少一个模式命中。
- **优先级**：匹配到的规则和显式 `steps[].policy` 都会覆盖配方默认值；在这些显式信号之间取最强：**`deny > ask > allow`**。因此一条 `allow` 规则可以在默认 `deny` 下开白名单，但**不会**压过任何匹配到的 `ask/deny` 规则或更严格的步骤策略；规则声明顺序不影响安全性。没有匹配规则、无步骤策略时才用 `default`。
- `deny`：run 失败，`COMMAND_DENIED`，不 spawn；错误提示指出匹配的规则/步骤策略。
- `ask`：有交互审批回调时，显示脱敏后的命令与原因，`y` 一次 / `a` 本 CLI 会话始终 / `N` 拒绝；拒绝得到 `COMMAND_APPROVAL_REJECTED`，不 spawn。回调抛错得到 `COMMAND_APPROVAL_UNAVAILABLE`。**没有回调时得到 `COMMAND_APPROVAL_REQUIRED`，明确失败且绝不 spawn。**
- **当前普通 DSH 工具调用没有交互审批 UI**，所以 `generic_workflow` 内遇到未获批准的 `ask` 会 fail closed。应使用随包 CLI（提供 readline 交互），或在评估过完整命令后由用户显式修改可信配方策略；不要让 AI 自己绕过或批准。
- **会话内 `rememberApproved`**：人工批准后，若 `rememberApproved:true`（或 CLI 选 `a`/返回 `'always'`），只为该会话保存**精确调用的 SHA-256 指纹**：cwd + 可执行字符串 + 完整渲染后的 argv（含固定脚本名）。相同会话、相同 cwd/可执行/argv 才复用；换参数、换 cwd、换会话都需要重新批准。若没有稳定 `sessionId`，需要记忆时 `APPROVAL_MEMORY_UNAVAILABLE` 且不 spawn。保存失败则 `APPROVAL_MEMORY_FAILED` 且不 spawn。
- **只保存哈希**：`.generic-workflow/approvals/<sha256(sessionId)>.json` 里只有 `version/updatedAt` 与 `approved[<fingerprint>] = { approvedAt }`，**不保存命令、可执行文件名、参数或任何明文 secret**。memory 文件在 `.generic-workflow` 内，受路径/符号链接包含校验；建议不提交（已 ignore）。

## 有界 subagent 步骤（0.3.0，默认关闭）

真正实现已落地，详细契约见 [`docs/SUBAGENT_DESIGN.zh.md`](docs/SUBAGENT_DESIGN.zh.md)。要点：

- 插件设置默认 `subagents.enabled=false`；旧配方仍恰好一个 `agent` 步骤，不受影响。含 `subagent` 的配方还必须显式声明顶层 `"subagents":{"maxCount":1..4,"maxConcurrency":1..2}`，否则校验失败。主 `agent` 仍恰好一个。
- 插件设置与配方**共同限制**：`effectiveMaxCount=min(recipe, plugin)`，并发同理。MVP **串行执行**，实际同时最多一个子任务；`maxCount` 计算真实启动次数，失败/超时/无效输出的尝试和 retry 也消耗额度，达到上限明确 `SUBAGENT_LIMIT_REACHED`。插件默认 `maxCount=2` 给单个子任务留一次 retry 余量。
- `subagent` 步骤支持 `task` 模板、`context` 文件、`outputSchema`（必填 object-rooted JSON Schema）以及 `maxBytes`（默认 1024，256..8192）、`timeoutMs`（默认 120000）。Schema 仅接受本插件校验器支持的 `type/oneOf/properties/required/additionalProperties/items/enum/const` + annotations；`maxLength` 会报错而不是假称生效。
- DSH Host 工具调用通过真实 `ctx.subagents.startActivation({provider:'spawn', parent:exec.agent, prompt:[…], signal, delivery:'caller', maxDepth:1})` 启动新会话、无主对话历史、无父完成通知的子代理。0.8.0 起提示词末尾附上“只返回一个符合 outputSchema 的 JSON 值”；子代理结束后从 `result.output` 的最终助手文本解析 JSON（容忍思考段与 Markdown 围栏），引擎按 schema 校验并序列化，解析失败、不合 schema 或超过 `maxBytes` 都失败；child transcript 永不原样回传或落盘到主结果。结果保存为 `subagent-<id>.json`，后续模板可用 `{{steps.<id>.text}}` 或 `{{steps.<id>.structured}}`。
- 失败、超时、无效 schema、超过上限分别有可操作错误码；`retry` 只重跑失败步骤并在额度允许时再次调用。native `spawn` provider、服务或回调缺失时明确 `SUBAGENTS_UNAVAILABLE`，独立 CLI 不做假 native 调用。纯引擎接受注入的 `runSubagent(request)`，自动测试覆盖完整成功/失败/超时/额度链。
- subagent usage 尽量读取子会话自己的 `tokenUsage`，存到 `step.subagentUsage` 和 `state.usage.subagents`；读不到就 `reported:false / unavailable`，绝不用父会话 usage 冒充。

## DSH 插件设置/管理页（真实 UI，0.3.0）

入口：**DSH Desktop/Web → 左侧「插件」→ 已安装 → Generic Workflow**。页面注册在真实 `plugins.bundle.config` 槽（key 为 `dsh-generic-workflow`），不是独立假页面，不替换宿主根节点、不导入 `@deepseek-ai/dsh-client-ui-primitives`、不读其他插件 DOM，只用 `--dsw-alias-*` 主题 token。

页面提供：

1. **命令护栏**：插件默认策略为 `ask`（需人工批准），可在 `allow / ask / deny` 中选择更严格或明确放宽；内置危险规则开关（默认关闭），开启后对直接调用的 `shutdown/diskpart/format/…`、`rm/del/rmdir/…` 的递归/强制参数、常见 shell 删除/格式化字样做 deny。UI 明示字面规则可被脚本内部绕过，不是沙箱；也明示普通工具无交互审批，ask 会 fail closed；输入框上方的运行控制台则会停下来，由用户在界面中批准一次或拒绝。插件默认只用于未显式配置自身 `commandPolicy` 的旧配方或未指定默认值的调用；recipe 明确策略不受覆盖，危险规则开启后可压过配方 `allow`。
2. **有界 subagent**：默认关闭开关、`maxCount`（1–4）、`maxConcurrency`（1–2）；说明串行实际边界与尝试计数规则。
3. **Usage 观测与预算提醒**：`usage.observe` 开关；可选 `budgetWarnTokens` 正整数（留空关闭）。预算仅当已报告 agentUsage 超过阈值时在 `status` 末尾增加 `budgetNotice=above-warn-threshold(N)-not-enforced`，不拦截、不估算 token。
4. **版本与更新**：显示当前版本、安装来源、DSH 原生更新能力和上次检查结果。Host 检查只 GET 公开 `https://api.github.com/repos/JY129279/dsh-generic-workflow/releases/latest`，校验稳定 SemVer 与 HTTPS 字段，不携带凭据、不跟随重定向；网络/证书/HTTP/限流/无效 JSON 都显示明确错误且不改当前安装。页面同时探测同源 `dshmarket` 公开更新 API，独立显示市场的已安装/目标版本、市场热更新按钮与可用的回滚操作（见下）。
5. **产物存放与发布**：完成后复制到自定义位置的开关（默认关闭）、工作区相对根目录（默认 `.generic-workflow/runs`）、命名模板（默认 `{{runId}}`，支持 `{{workflow}}/{{runId}}/{{date}}/{{time}}`，UTC）、重名策略 `error / replace / version`。
6. **已完成文件**：选择已登记的 DSH 工作区，列出最近完成的 runs、最终文件、字节数、生成/完成时间、发布状态与路径；点击“预览”显示有界脱敏内容。没有已完成输出时显示明确空态，不造假数据；源或发布副本丢失会标注并给出错误。
7. **插件市场热更新**：仅在市场能力探测成功后显示真实状态；经 `GET /dsh-market/api/v1/updates?name=…&force=1` 判断是否有新版；点击后走 `POST …/updates`（只发 `packageName`）→ 轮询 `…/operations` → 校验实际安装版本/终态 → 需要时 `POST …/rollback`。不自行下载包、不自行改插件文件。

**保存是真实持久化**：Host 侧经已安装 DSH 的 `configEditor.edit(ctx.fiber.entry, …)` 写入当前 profile 的插件 config（不是插件自己改 `cordis.patch.yml`），随后按 DSH Loader 生命周期 reconciling/HMR；读取也来自重载后的 plugin config。UI 只是草稿，点击“保存设置”才写；校验失败、configEditor 不可用、写入拒绝都会显示原因，不声称成功。浏览器通过同源 fetch 访问插件自己的 Host 路由 `/api/generic-workflow/ui/{state,config,updates/check,updates/apply,outputs,outputs/content,run,run/start,run/status}`（注册在 DSH 已认证的 `connection.fetch` seam，限制 JSON 体积）；旧 `chat/state`、`chat/toggle` 仅为不可用兼容层。`client.js` 是自包含 `window.__ModuleLoader__` 工厂，注册 `plugins.bundle.config` 设置页与 `conversation.input.dock` 运行控制台；locale 字典 `genericWorkflow` 提供中/英，刷新/HMR 后配置与界面保留。

**更新边界（诚实）**：

- 本页的“应用更新（DSH 原生）”只对 DSH `pluginManager.listBundles()` 标记 `update:'registry'` 的安装启用；先 `listVersions()` 验证目标确为新版、bundle=true、未弃用、兼容，再调用原生 `pluginManager.updateBundle(name,version,{})`。包校验、卸载、安装、HMR 重载与失败恢复全部由 DSH 原生流水线完成，本插件不自己下载 tarball 或覆盖运行中的代码。
- **市场热更新**由 `dshmarket` 的公开 `UPDATE-API-V1` 承担：本页只做同源能力发现与状态展示/发起/轮询/呈现回滚结果。页面不发送下载地址或凭据头。它适用于市场/npm 管理的安装；`link:<local-checkout>` 开发副本、直接本地 `file:` 安装、Git 固定提交仍不会被偷偷替换，Git 固定提交由 DSH 插件页原生 Update 处理。市场是否把某个 Release 压缩包安装视为可更新取决于已发布资产与市场上游目录条目，见 [`docs/HOT_UPDATE.md`](docs/HOT_UPDATE.md)。
- 自动测试用同接口 fake `pluginManager` 与 fake `dshmarket UPDATE-API-V1` 覆盖 registry 闭环、`applied/restart-required`、失败恢复、refused/incompatible/deprecated 目标、网络/TLS/限流/无效输出、local/Git 拒绝，以及市场状态/热更新/重启/版本不匹配/失败/取消/超时/回滚/拒绝非受信端点。live DSH 上已实测设置页保存/重载、真实 GitHub Release TLS 失败时不降级、0.4.0 Host/Client HMR、开关显示/隐藏/切换/重载保留；**没有**在真实线上 dshmarket 执行 Apply（本机无已安装的可用市场实例），npm registry 包未发布，不能把 fake 或本地 link 重载说成真实市场 Apply。

## 最终产物查看与自定义存放（0.3.0 追加）

### 哪些算最终文件

- 完成后（且仅在 `completed` 时）登记：所有成功的 `render` / `write` 步骤中 `final` 不是 `false` 的生成物，按配方顺序列出。`final:false` 可把中间事实/调试文件排除在最终列表和发布之外（新字段可选，旧配方默认仍列出其 render/write 文件）。
- 若没有任何合格的 render/write 文件（例如 agent-only 配方），则把 `agent-result.md` 登记为最终文件。
- `collect`、subagent JSON、命令内部自己创建的文件、日志与状态不是自动登记的最终交付物；需要交付请用 render/write 生成，或把命令输出写入后由后续 write 处理。运行目录仍保留全部历史工作文件。

### 发布规则

- **默认完全兼容**：插件 `outputs.enabled=false` 且配方无 `outputs` 时，策略为 `legacy-default`、root `.generic-workflow/runs`、template `{{runId}}`，解析结果就是本次 runDir，标注 `same-as-run`，不复制、不移动、不改动旧的完成路径。
- **插件设置**：`config.outputs = { enabled, root, template, overwrite }`，在插件页保存；对未显式声明 `outputs` 的配方生效。**配方**可写可选顶层 `"outputs": { "root": "deliveries", "template": "{{workflow}}/{{date}}/{{runId}}", "overwrite": "version" }`，显式配方策略覆盖插件设置，即使插件发布开关关闭也会发布。
- 相对工作区的目的地为 `root / rendered-template`；模板只支持 `{{workflow}}`、`{{runId}}`、`{{date}}`、`{{time}}`（UTC）。根/模板必须是工作区相对路径，拒绝绝对路径、盘符/UNC、`..`、尾随点/空格与非法占位符。自定义位置不得位于 `.generic-workflow` 内，只有旧默认 pair 可用。发布前对目标父目录/文件用 `realpath`、`lstat` 包含检查，符号链接越界返回 `PATH_ESCAPE`，目标目录/文件本身是链接时拒绝写穿。
- **重名策略**：`error`（默认）目标目录已存在则 `OUTPUT_COLLISION`；`version` 使用同级的 `-2`、`-3`… 新目录；`replace` 只覆盖目标目录内同名生成文件，保留无关旧文件。不会删除用户其他文件。
- **失败与重试**：最终文件登记或发布失败会使 run 变为可重试的 `failed`，`state.error.stepId="outputs"`，但所有已完成本地/agent 步骤和答案保持 `completed`；修正策略/路径后 `retry` 只重试发布，不重跑步骤。新建目录中途失败会清理本次新建目录中的已写文件。
- **脱敏**：发布副本读取最终文本后，对声明为 `secret:true` 的输入值和常见凭证形状做 `[REDACTED]` 后再写；发布副本字节数/redacted 标记记录在 manifest。原运行目录生成物保持旧行为，不追溯修改；UI/工具对原文件的预览也会脱敏。不要依赖尽力模式识别未声明/编码/分片的秘密。
- 完成后 `state.outputs` 记录 `{finalFiles, policy, published}`；每个最终文件含 `id/type/path/bytes/generatedAt/runPath/publishedPath`，发布记录含状态、目录、每个目标文件、是否脱敏及错误。旧 v0.2/早期 v0.3 无 `outputs` 元数据的 completed state 由读取层按相同规则推导，不回写/不破坏旧状态。
- `generic_workflow {action:"outputs"}` 无参数列出最近完成 runs；`{action:"outputs",runId}` 看该 run 元数据；再加 `file:"deliver.md"` 查看原运行文件的有界脱敏预览，`file:"published:deliver.md"` 查看发布副本。只允许该 run `finalFiles`/published manifest 明确登记的文件，`state.json`、日志、中间件、`../` 等一律 `OUTPUT_NOT_FOUND`。预览超 `maxBytes` 带显式截断标记与受控完整路径，不整文件回灌模型。
- UI 的“已完成文件”只列出 DSH `workspaceRegistry.list()` 中注册的工作区（可下拉选择），Host 不接受任意工作区路径。没有完成输出时显示空态；磁盘文件被移除时显示缺失，不静默用假数据。

## 状态、并发与恢复

每次运行独占 `.generic-workflow/runs/<runId>/`：

```text
.generic-workflow/runs/<runId>/
  state.json          # 输入、pc、状态、步骤指标、错误、usage（含 agent usage）
  workflow.json       # 启动时的规范化配方快照
  execution-inputs.json               # 冻结范围、SHA-256、外部命令未冻结声明
  execution-inputs/templates/...      # 冻结的 render.template 与 agent.promptFile
  lock.json           # 仅调用期间存在，wx 原子创建
  collected.md · notes.json · logs/ · agent-prompt.md · agent-result.md · digest.md ...
```

`state.json` 使用 `schemaVersion: 1`；状态 `running / awaiting_agent / completed / failed`。`pc` 是下一个步骤下标，每步有 status、attempts、起止时间、错误与指标。状态写入是临时文件 + 原子重命名。独立会话的审批记忆位于 `.generic-workflow/approvals/`，不属于某个 run。

同一 run 的 `start/submit/status/retry` 用 `fs.open(lock.json,'wx')` 原子独占锁，跨进程也只有一个推进者；竞争失败 `RUN_BUSY`；`finally` 释放。

- 命令失败或策略拒绝：run `failed`，记录步骤/码/退出码或原因/日志；修正后 `retry` 只重跑失败步骤。
- submit 后后续命令失败：答案保留，`agent.submitted:true`；retry 继续后续步骤，不再次询问模型。
- 强杀进程：不自动抢锁。确认没有 DSH 进程在跑该 run 后，手动删该 run 的 `lock.json`，再 `status`/`retry`；若状态仍 `running` 会转为可重试的 `failed / INTERRUPTED`。
- **旧 state 兼容**：读取旧 state 时容忍缺失的 `agent.usage`、`usage.agent`、`usage.budget`、`executionSnapshot` 以及缺失 `commandPolicy` 的快照；`status` 显示 `unavailable (not measured)` 并标明该 run 没有冻结清单。旧 run 仍可读取；在新默认下，其剩余命令会要求批准或需要显式可信配置才继续，不会自动继承旧的宽松默认。新 run 才预置冻结清单字段。

## 用量：本地字节证据 vs 供应商 agent usage

### 1. 可逐字节核对的本地证据

`state.json` 的 `usage.calls` / `modelVisibleBytes` 记录每次 `generic_workflow` 返回给模型的文本 UTF-8 字节数，与返回值逐字节核对；它不是 token 账单，也不含系统提示、用户请求、模型自己生成的工具参数/答案或供应商工具信封。`local.bytesIn/linesIn/bytesOut/linesOut` 记录运行器可观测的本地处理量：collect 原始文件、render/write 模板、command 捕获 stdout/stderr 与生成物。命令内部文件 IO 不混入。`help/lint/inspect` 是只读诊断，不写入某个 run 的 calls。

### 2. agent 步骤的 provider usage（0.3.0 增强）

安装了 `@deepseek-ai/dsh-token-meter@0.3.0-rc.2` 的源码显示，它向 `ctx.sessionProjections` 注册 unit key `tokenUsage`，状态为：

```json
{ "totals": { "uncachedInputTokens": 0, "outputTokens": 0, "cacheReadTokens": 0, "cacheWriteTokens": 0 }, "last": null }
```

`totals` 是**整个 DSH 会话**的累计 provider-reported buckets。本插件通过 `sessionProjections.stateOf(session,'tokenUsage').totals` 读取；`sessionProjections` 通过可选 `ctx.get` 获取，缺失时如实降级。

- `start` 在 agent 暂停落盘前取 **baseline**，写入 `state.agent.usage.baseline`，状态 `measuring`。
- `submit` 接受答案时再读一次 totals，存各 bucket 的非负差值到 `state.agent.usage.interval`，汇总 `totalTokens = uncachedInput + output + cacheRead + cacheWrite`，状态 `measured`；`state.usage.agent = { reported, totalTokens }`。
- `status` 末尾显示紧凑行，例如：

  ```text
  agentUsage: reported total=46 uncachedInput=30 output=10 cacheRead=5 cacheWrite=1 source=dsh:tokenUsage attribution=session-delta
  ```

  baseline 阶段显示 `measuring`；未测量的旧 state 显示 `unavailable (not measured)`；宿主缺失、字段无效、totals 回退、读取抛错或 submit 时缺少 reader 都显示可读的 `unavailable (原因)`，不报错、不猜 token。
- **口径限制**：这是 **start 暂停时到 submit 接受时的会话累计差值**。同一 DSH 会话在该区间内的其他模型调用、重试或并行任务可能被包含；它不是单步精确归属，也不是供应商账单或财务依据。`source=dsh:tokenUsage` 表示读的是该投影；真实 DSH 服务读取已按安装源码核对，自动测试使用同形状的 fake projection 覆盖读取、差值和降级，本任务没有调用实时付费模型来实测 provider 数值。
- `state.usage.budget = { limitTokens:null, enforced:false }`、`state.agent.usage.budget=null` 仅为未来预算预留；**本版不拦截、不估算预算**。`state.usage.local` 等旧字段保留，`modelVisibleBytes` 与 provider token 不混算。
- 0.3.0 可在设置页关闭 `usage.observe`：不读取 baseline，status 显示 `unavailable (usage observation is disabled in plugin settings)`；可设置 `budgetWarnTokens`，仅展示提醒，`state.agent.usage.budget={warnAtTokens,enforced:false}`，不改变流程成功/失败。

## 实测节省对照

以下数字由本机真实执行 `npm run benchmark` 得出（Windows `win32`，Node.js `v26.15.0`；离线，不调用任何模型）。0.4.0 未改动 `generic_workflow` 工具 description/schema（新功能在对话提示与 UI），因此与 2026-12-23 的 0.3.0 实测基线一致；完整分项与口径见 [`docs/BENCHMARK.md`](docs/BENCHMARK.md)。

同一份 `reading-digest` 配方与脚本；大样本是脚本实际生成并落盘的 240 个确定性合成笔记（153,442 字节原文）。注意工具 description/schema 继续变长（新增 bounded subagent、最终产物 outputs/file 查看指引），固定 schema 载荷由 0.2.0 的 3,076 字节增至 **4,137 字节**，小语料的固定开销更明显，必须诚实展示。

| 输入规模 | 朴素全塞基线（UTF-8 字节） | 插件真实工具结果 `start + submit` | 加一次工具 schema 固定载荷 | 仅工具结果降幅 | 含 schema 一次降幅 |
|---|---:|---:|---:|---:|---:|
| 自带 4 篇笔记（2,031 字节原始资料） | 8,389 | 3,587 | 7,724 | 57.24% | 7.93% |
| 240 篇合成笔记（153,442 字节原始资料） | 322,515 | 3,670 | 7,807 | 98.86% | 97.58% |

怎么诚实理解：

- 主基线包含“原始资料 + 配方/模板说明 2,410 + 本地中间结果”；`collected.md` 又带格式重复了原文，所以基线有意计入这种重复。若只算“原文 + 说明 + 小 facts + 一行 stdout”，大样本基线为 **157,643** 字节，对比插件 + 一次 schema 的 **7,807** 是约 **20.19 倍**，降幅约 **95.05%**；小样本为 **6,168** 字节，对比 **7,724** 插件反而**更贵约 25.2%**——小任务下固定 schema/提示开销可能完全抵消收益。
- 按“三个模型请求的简单工具循环，schema 与上一次结果被重读”的保守模型估算，小样本累计 **18,329** 字节高于 8,389；大样本 **18,470** 低于 322,515。这不是供应商账单。
- 模型可见字节实测：`start` 2,331 / `submit` 1,256（小），2,389 / 1,281（大）；两例提示与预览均未截断。粗略 `ceil(bytes/4)` 仅作量级草估：小样本工具结果约 897、基线约 2,098；大样本约 918、基线约 80,629。**不是 tokenizer 实测，更不是费用。**
- 结论：优势来自“重复执行 + 原始材料远大于模型所需小上下文”；不是任何任务都省，更不是把费用保证降低 98%。

## 安全与边界

**信任模型不变。** `commandPolicy` 是防误操作的配方护栏，不是安全沙箱、权限系统或恶意代码防护。默认 `ask` 只保证未获批准的调用不 spawn；用户一旦显式写 `allow` 或批准，命令及其子进程仍以启动 DSH 用户的权限运行，可访问网络、环境变量和工作区外文件。只运行用户信任的配方。冻结也只覆盖配方与引擎托管的模板文本，不冻结外部脚本，更不是可复现构建环境。

**引擎路径约束。** 引擎管理的 `to/template/from/cwd/context` 拒绝绝对路径、盘符/UNC、`..`、NUL、冒号段、尾随点/空格；读写前用 `realpath` 确保真实目标在工作区/运行目录内，防符号链接带出；`collect` 跳过链接且不收集 `.generic-workflow`。approvals 记忆同样走包含检查。可信命令自身主动写外部文件无法由这些约束阻止。

**秘密。** `secret:true` 输入值与常见凭证形状在命令日志、失败/检查预览、agent 提示和模型可见输出中脱敏；审批记忆只存哈希，CLI/回调看到的是脱敏命令显示。仍需注意：`state.json` 为跨会话恢复会明文保存解析后的输入（包括 secret 输入），最终用户产物不自动改写；脱敏是尽力而为，不识别任意编码/分片。保护 `.generic-workflow/runs` 与 `.generic-workflow/approvals`，不要提交缓存，不要把真实凭据放进配方/提示/产物。

**资源上限。** collect 最多 64 MiB 原始输入，单文件默认 8 MiB；命令 stdout/stderr 每流超过 4 MiB 会终止并失败；模板最大 1 MiB；每个 agent 上下文最大 8 MiB；答案最大 1 MiB。二进制不是 collect 的支持范围。

## 验证与开发

`npm test` 使用 `node:test`，不访问网络、无需安装依赖。当前 **0.8.0 共 76 项通过**：原生子代理与运行控制台替身改用 0.4 的 `result.output` 文本并断言激活请求不再携带 `outputSchema`。`npm run check` 通过，离线 demo 与 benchmark 可运行。0.8.0 的验证为自动测试与离线检查，未执行真实浏览器点击、真实模型端到端或正式渠道热更新验收；历史实机边界见 `CHANGELOG.md` 0.5.1 与 [`docs/RUN_CONSOLE.md`](docs/RUN_CONSOLE.md)。

核心文件：

| 文件 | 作用 |
|---|---|
| `index.js` | Host 入口：`inject = ['tools','workingDirectory']`，`apply(ctx,config)` 校验插件配置、注册一个工具、创建运行控制台并 effect 清理；在可选 `connection` 子上下文注册 UI 路由。 |
| `client.js` | 自包含浏览器半端：`plugins.bundle.config` 设置页 + `conversation.input.dock` 单行运行控制台、主题 token 开关/进度条/悬浮输入与步骤/完成 toast+产品区、市场更新 API 适配。 |
| `src/chat-mode.js` | **已弃用**：只读已完成配方目录与 0.4.0 的旧 chat 控制器/提示，仅为历史兼容与测试保留；0.5.0 起入口不再启用旧注入，不再扩展。 |
| `src/ui-runner.js` | 0.5.0 运行控制台 Host：开始真实 durable run、隔离原生子智能体执行 agent 步骤、结构化结果提交、真实进度投影、按会话 runId 持久化、失败/中断诚实标记。 |
| `src/config.js` | 插件配置默认值与严格校验（护栏、subagent、usage 开关/预算提醒、outputs 发布设置）。 |
| `src/tool.js` | 原始 `ToolDefinition`、AI-first description、9 actions（新增只读 outputs）、help 文本、可选 DSH usage 读取、native subagent 回调注入与有界错误结果；不导入 DSH 内部包。 |
| `src/engine.js` | 状态机、策略/审批调用、collect/command/render/write/agent/subagent 执行、完成产物登记/发布/仅发布重试、受控预览、usage 快照/分账、锁、落盘、恢复、lint、inspect、outputs。 |
| `src/outputs.js` | 输出设置严格校验、命名模板（UTC tokens）、防越界/符号链接发布、三种重名策略、发布副本脱敏、失败清理。 |
| `src/native-subagent.js` | DSH `ctx.subagents.startActivation(spawn, caller, maxDepth:1)` 薄适配器：提示词附 JSON 指令，从最终助手文本解析 JSON 为内部 `structured`，并回传 best-effort child usage；`maxDepth:1` 允许直接子会话并拒绝深度 2 的递归。 |
| `src/policy.js` | 简单规则求值、内置危险规则、精确调用指纹、会话审批哈希读写（不存明文 argv）。 |
| `src/workflow.js` | 配方/输入/`commandPolicy`/`subagents`/结构化输出 schema 严格校验与默认值。 |
| `src/updater.js` | 公开 GitHub Release 检查、SemVer、安全分类与 DSH 原生 registry 更新委托。 |
| `src/ui-server.js` | 认证同源路由：state/config/configEditor 持久化、原生 update check/apply、工作区限定 outputs/预览、run/run-start/run-status/run-cancel；旧 chat 路由保留为不可用兼容层。 |
| `src/paths.js` / `src/text.js` | 路径包含检查、UTF-8 截断、脱敏。 |
| `scripts/workflow-cli.mjs` | 共享引擎的零依赖 CLI：help/list/lint/start/status/inspect/submit/retry，交互审批。 |
| `examples/reading-digest/` | 保留的通用示例工作区。 |
| `examples/command-policy/` | 自包含的策略示例（default-deny + allow 规则、显式 ask 版本、本地 report 脚本）。 |
| `examples/demo.mjs`、`bench/benchmark.mjs` | 离线端到端演示、可复现字节对照。 |
| `docs/AI_AUTHORING.md` | 让 AI 帮人配置/运行的工作方法（含可复制提示）。 |
| `docs/SUBAGENT_DESIGN.zh.md` | 0.3.0 有界 subagent 的已实现契约、真实 DSH 接入与边界。 |
| `docs/RUN_CONSOLE.md` | 0.5.0 单行控制台、输入/进度/步骤/通知、隔离子智能体提示词、不污染上下文保证与边界。 |
| `docs/CHAT_MODE.md` | 0.4.0 旧开关历史实现说明，入口已不再启用。 |
| `docs/HOT_UPDATE.md` | 两条更新通道、dshmarket 真实目录/资产前提、数据不丢失边界与实测范围。 |
| `scripts/release-pack.mjs` | 本地生成 `release/` 两个 tgz、SHA256SUMS 与 release-manifest；不 push/publish。 |

## 已知局限（0.8.0）

- 默认仍恰好一个主 `agent`；可选 `subagent` 仅在插件设置开启且配方显式声明 `subagents` 后允许。MVP 串行、每配方最多 4 个 subagent 步骤/实际调用（含 retry 尝试），没有并行子任务队列、递归委托、自动模型重试或多代理框架。预算只有提醒，不拦截。
- subagent 的真实 native 调用只在 DSH Host 工具或由 Host 承载的运行控制台中可用；独立 CLI 或未注入回调的纯引擎调用会明确失败。0.5.1 的 live 验收已让真实模型完成运行控制台的隔离子 `agent` 步骤；`generic_workflow` 的独立 `subagent` action、native 子 usage 数值、预算提醒与真实计费对照仍主要由 fake provider/callback、安装源码核对和离线测试覆盖；native 子 usage 若在结果结算时已回收则明确 unavailable。
- 设置页是 bundle 详情页里的受控 React 页面，不是独立设置框架；风险规则只是字面护栏，可能误报或被脚本内部行为绕过。DSH 对普通 config 的重启/HMR 可能使一次保存响应短暂断开；权威值以 profile 持久化与重载后的页面为准。未做完整无障碍/多语言逐像素审计，仅实测当前中文 Desktop 页面与静态双语键覆盖。
- 原生“应用更新”只走 DSH registry 包路径（Git 指向插件页原生操作）；市场管理的 Release/npm 安装由 `dshmarket UPDATE-API-V1` 通道更新。`link:` 与直接本地 `file:` 安装仅检查并解释原因，本插件不自行下载覆盖。实际 live GitHub 元数据检查在此机器因操作系统/代理证书链 `UNABLE_TO_VERIFY_LEAF_SIGNATURE` 失败，UI 保留错误、未降级为不安全下载、未改安装；真实 registry 发布安装与真实市场 Apply 的线上更新均未实测。
- 最终文件仅登记成功的 render/write（`final` 非 false）或 agent-only 的 `agent-result.md`；命令直接创建的文件/日志不会自动成为最终交付物。发布只支持工作区相对目标，不支持把产物写到工作区外绝对路径；只处理 UTF-8 文本最终文件。发布副本脱敏依赖声明 secret 和模式识别，不覆盖任意编码/自定义秘密。`replace` 覆盖同名生成文件且无法回滚被覆盖内容；新目录发布中途失败会清理本次写入。旧运行产物保持历史行为，不会追溯脱敏。
- command policy 是简单 basename/argv 字面子串规则，可被可信脚本内部行为绕过；它只守 recipe 直接调用。参数子串 allow/deny 可能误报，不解析 `bash -c`、PowerShell、cmd 或脚本内容；不做 shell 语法分析。
- 普通 DSH 工具无交互审批 UI；`ask` 可由随包 CLI、输入框上方的运行控制台（逐命令批准一次/拒绝）或给 `startRun/submitRun/retryRun` 注入自身 `approve` 回调来人工确认；没有任何回调时 fail closed。运行控制台不写批准记忆；`rememberApproved` 不是安全凭据，只对 CLI `--remember`/`always` 等明确选择生效，同会话同 argv 自动复用，若用户希望每次确认，请不要选择 `always`/`--remember`。默认 CLI 每次新会话；显式 `--session` 才跨进程复用。
- DSH usage 读取使用 `sessionProjections.stateOf(session,'tokenUsage')`。它是会话累计差值，可能含同会话其他调用，不精确归属单步；Host 无投影或字段缺失时只显示 unavailable。未来 DSH 若移除旧 `stateOf`，需要改为持有投影 handle 或上游公开读取接口；本版没有伪造 token。
- 本地步骤失败不自动重试/补偿；锁不自动过期；新 run 冻结配方 JSON、`render.template` 和 `agent.promptFile`，但不冻结命令可执行文件、脚本、依赖、运行时收集的源文件或子代理内部行为；旧 run 无冻结清单；没有 Windows Job Object 进程树终止保证。
- 已在独立测试会话中完成真实模型端到端验收：隔离子会话 4/4 步、100%，完成 toast 与产品 `digest.md` 可见；主智能体正在执行回合时工作流独立并发完成，未向主会话模型上下文写入提示、子代理输出或产品正文。该轮未核对模型账户的实际计费，也未做完整无障碍、所有主题、所有语言或小屏的逐像素审查。取消按钮、输入前端校验、内部工具调用失败和真实线上 dshmarket Apply/回滚仍主要由自动测试或源码核对覆盖；benchmark 只测 UTF-8 字节与离线脚本替身。
- 运行控制台的配方目录只读；坏 JSON/缺模板会被排除，命令策略/有界 subagent 设置仍按运行时护栏成功或 fail closed。UI “运行已完成的工作流”指已完成步骤的已编写配方；是否可运行仍取决于输入、命令 `ask/allow/deny` 和原生隔离子智能体可用性。隔离子任务失败/宿主重载中断会如实显示失败，不自动退回向主对话注入消息。
- 隔离子智能体的 `agent` 步骤走原生 `spawn`，只返回 `{result:string}`；主会话不接收它的 transcript/完成通知，也不在进度/usage 里记账到主模型。若未来 DSH 改动 native subagent API，需要按安装源码复核。
- `dshmarket` 线上 Apply/回滚没有在本机实际执行：本机 desktop profile 的官方市场未安装，当前开发挂载是 `link:` 副本，不参与市场自动更新。已实现并按 dshmarket 1.88.11 源码核对公开 API 契约，用 fake 响应覆盖成功、失败、重启与回滚分支；未把 fake 或本地重载说成真实市场 Apply。真实线上更新需在由市场管理的旧安装上验收（npm registry 包未发布），目录与 Release 的发布状态见下节。

## 发布状态

- **源码**：<https://github.com/JY129279/dsh-generic-workflow>，MIT。0.9.0 源码提交并推送到 `main`，创建标签 `v0.9.0` 与 GitHub Release；`package.json` 与 `src/config.js` 均为 0.9.0。npm registry 包未发布。
- **更新包**：GitHub Release `v0.9.0` 已上传 `dsh-generic-workflow-0.9.0.tgz`、浮动名 `dsh-generic-workflow.tgz`、`SHA256SUMS.txt`、`release-manifest.json`；两 tgz 同字节。`npm run release:pack` 可重建本地 `release/` 产物（被 git/npm ignore，不进插件包）。0.8.0 及更早版本的历史资产保留在原 Release。
- **仓库介绍**：GitHub About、根 README、包的 `description` 与中英 locale 同步为 0.9.0；0.9.0 新增按对话启停 Generic Workflow 的开关。
- **插件市场**：上游条目 `data/plugins/JY129279__dsh-generic-workflow.yml` 指向 `releases/latest/download/dsh-generic-workflow.tgz`；0.9.0 作为最新正式 Release 供市场发现，目录介绍与缓存可能稍后刷新。
- **兼容性**：`engines.dsh: "^0.4.0-rc.2"`；0.5.1 的 `ctx.subagents.startActivation`、`inputActions.notify` 与 `conversation.input.dock` 真机验收属于 DSH 0.3.0-rc.2 历史记录，0.9.0 按 0.4.0-rc.2 源码与安装包类型迁移并做离线回归，未重新真机验收。`client.js` 是自包含浏览器模块，无新增运行时 npm 依赖；命令策略默认保持 `ask`。

## License

[MIT](LICENSE) © 2026 Generic Workflow contributors

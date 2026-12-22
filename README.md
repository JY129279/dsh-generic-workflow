# Local Workflow（本地工作流）

一个**领域无关、Host-only、零运行时依赖**的 DeepSeek Harness（DSH）本地工作流运行器。它把重复、确定性的工作留在工作区执行：收集资料、运行脚本、提取事实、渲染模板、保存文件；只有真正需要判断或创作的那一步才把**有界提示**交给模型。

> 当前版本 **0.1.0（MVP）**。不做客户端 UI、主题、定时器、联网服务、向量数据库、多代理编排，也不会自动调用任何付费模型。

![Local Workflow 示意图：厚重的本地资料经确定性漏斗变成一张小提示卡，只为模型判断暂停，随后生成并保存结果](docs/preview.svg)

## 使用方法（先看这里）

### 1. 安装

需要 DeepSeek Harness `0.3.0-rc.2` 或兼容的 `0.3.x`，以及 Node.js `>=20`。任选一种：

- **DSH 插件市场（上架后）**：打开「插件 → 插件市场」，搜索 **Local Workflow** 或 `dsh-local-workflow`，点安装。
- **GitHub Release 预构建包（推荐，立刻可用）**：在 DSH 的「插件 → 添加插件」里填下面的地址；命令行用户执行：

  ```sh
  dsh plugin --profile <你的profile> add https://github.com/JY129279/dsh-local-workflow/releases/download/v0.1.0/dsh-local-workflow-0.1.0.tgz
  ```

- **GitHub 源码**：`dsh plugin --profile <你的profile> add github:JY129279/dsh-local-workflow`。源码运行不需要构建，也没有运行时 npm 依赖。
- **本地开发目录**：把仓库克隆到本机后，在 DSH 插件管理里添加这个本地目录，或用 `plugin_manager` 的 `install_bundle` 指向该目录。

安装后插件只注册一个模型工具 `local_workflow`，不需要你在 DSH 外再启动服务、配置 API Key 或安装数据库。

### 2. 跑通自带示例（不用写代码）

1. 在 DSH 里把 [`examples/reading-digest`](examples/reading-digest) 文件夹作为工作区打开（它是自包含的：4 篇示例笔记、分析脚本、模板和配方都在里面）。
2. 新开一个对话，直接说：

   > 请先用 local_workflow 的 list 看看有哪些本地工作流，然后启动 digest，标题用「Calm software notes」，读者是 team leads，时间范围 this week。按它给的提示写摘要，最后提交。

3. 会发生什么：`list` 只读列出配方 → `start` 在本机收集 4 篇笔记、运行 `scripts/analyze.mjs` 提取关键词/评分/摘录，然后**停在唯一的 agent 步骤**，只把有界提示和少量事实交给模型 → 模型按提示写摘要并调用 `submit` → 插件在本地用模板渲染并保存 `digest.md`，最后只回一个简短完成预览。
4. 成品在 `examples/reading-digest/.local-workflow/runs/<runId>/digest.md`。即使中途换会话，凭 `runId` 调 `status` 也能取回待办提示，再 `submit` 继续。

也可以直接调工具，参数如下（正常使用时模型会替你填）：

```jsonc
// 1. 看有哪些配方及输入要求
{ "action": "list" }

// 2. 启动：本地步骤先跑，到 agent 步骤暂停并返回 runId + 有界提示
{ "action": "start", "workflow": "digest",
  "inputs": { "title": "Calm software notes", "audience": "team leads" } }

// 3. 模型完成提示里的任务后提交答案；插件继续本地渲染、保存
{ "action": "submit", "runId": "<start 返回的 runId>", "result": "## Highlights\n..." }
```

### 3. 把你自己每天重复的事写成配方

在任意工作区建 `.local-workflow/workflows/<名字>.json`，并把你自己的脚本、模板、资料放在同目录或工作区里。最小骨架：

```jsonc
{
  "name": "my-task",
  "version": 1,
  "description": "一句话说明这个工作流做什么",
  "inputs": {
    "topic": { "type": "string", "required": true, "description": "本次主题" }
  },
  "steps": [
    { "id": "collect", "type": "collect", "from": "data", "to": "collected.md", "extensions": [".md"] },
    { "id": "extract", "type": "command", "command": ["node", "scripts/extract.mjs"],
      "args": ["--input", "{{runDir}}/collected.md", "--output", "{{runDir}}/facts.json"] },
    { "id": "think", "type": "agent", "promptFile": "templates/ask.md",
      "context": ["facts.json"], "maxBytes": 3072 },
    { "id": "save", "type": "render", "template": "templates/final.md", "to": "final.md" }
  ]
}
```

具体字段、模板变量和步骤类型见下方「配方格式」与完整示例 [`digest.json`](examples/reading-digest/.local-workflow/workflows/digest.json)。核心原则只有一条：**能在本地确定性完成的，就别让模型反复读、反复想；只在真正需要判断或创作的那一步调用模型。**

> ⚠️ 只运行你自己写的或可信来源的配方。`command` 步骤会以你的本机权限执行代码，插件不是防恶意配方的安全沙箱。

## 它解决什么

很多日常工作可以拆成两段：

1. **本地可确定的部分**：找文件、读取、清洗、统计、格式化、落盘、更新记录。这些工作重复且不需要模型“再想一遍”。
2. **需要模型的部分**：在少量事实之上做归纳、取舍、措辞或创作。

Local Workflow 用工作区里的 `.local-workflow/workflows/<name>.json` 描述这条流水线。运行到唯一的 `agent` 步骤时，它只返回当前这一步的任务和有界上下文；模型提交答案后，运行器从落盘状态继续做后面的本地步骤，已经完成的步骤不重跑。

**本地步骤零模型调用；模型只负责 `agent` 步骤里的判断或创作。** 插件本身不连接模型 API，也不启动模型；模型何时调用 `local_workflow` 由 DSH 的正常工具循环决定。

## 快速开始

要求：DSH `^0.3.0-rc.2`（在 `0.3.0-rc.2` 上核对过实际 API）和 Node.js `>=20`。运行时只用 Node 内置模块，没有 `dependencies`，不需要先安装任何包。

```sh
npm run check       # node --check 全部模块并解析 JSON / bundle 清单
npm test            # node:test 自动测试
npm run demo        # 示例端到端：暂停给模型 -> 模拟提交 -> 本地收尾
npm run benchmark   # 可复现的真实字节对照，输出 JSON 和摘要
```

`npm run demo` 是**离线演示**：脚本提交的是写死的示例答案，用来代替模型回答，不会调用付费模型。真实输出以 `status: awaiting_agent` 开始，以 `status: completed` 和保存好的 `digest.md` 结束。演示会在 `examples/reading-digest/.local-workflow/runs/` 留下缓存，该目录已被 `.gitignore` 忽略，可随时删除。

### 在 DSH 中作为工具使用

把本目录作为本地 bundle 安装到 DSH profile（DSH 桌面端可在插件管理中选择本地插件目录；有 `plugin_manager` 工具时用 `install_bundle` 指向本目录）。`cordis.patch.yml` 插入一个 Host 行，注册一个模型工具 `local_workflow`。

`examples/reading-digest` 本身就是一个可直接作为工作区打开的示例工作区；也可以把其中的 `.local-workflow/`、`scripts/`、`notes/` 复制到自己的工作区。一次典型调用如下，参数细节由模型根据 `list` 和配方声明处理，普通用户只需描述目标：

```jsonc
// 1. 查看可用配方及输入声明；只读
{ "action": "list" }

// 2. 本地收集 + 分析，到 agent 步骤暂停；返回有界提示和 runId
{
  "action": "start",
  "workflow": "digest",
  "inputs": { "title": "Calm software notes", "audience": "team leads" }
}

// 3. 换会话后也可以只凭 runId 重新取得当前有界提示
{ "action": "status", "runId": "<start 返回的 runId>" }

// 4. 模型完成提示后提交答案；运行器继续剩余本地步骤
{
  "action": "submit",
  "runId": "<start 返回的 runId>",
  "result": "## Highlights\n..."
}
```

配方里的 `command` 是用户信任的本地代码，`local_workflow` 不会替你审查它。**不要安装或运行来源不可信的配方。**

## 工具：`local_workflow`

只注册这一个模型工具，用 `action` 区分五个动作。工具描述明确说明何时该用（已有可复用配方、大部分工作应留在本地）、何时不该用（一次性任务、绕过专用文件/Shell 工具、不可信第三方配方），以及命令步骤拥有本机权限、不是安全沙箱。

| `action` | 必填参数 | 行为 |
|---|---|---|
| `list` | 无 | 只读列出 `.local-workflow/workflows/*.json` 的名称、说明和输入声明（类型、必填/可选、默认值、是否 secret）。 |
| `start` | `workflow` | 校验配方和输入，创建新 run，执行本地步骤直到 `agent` 暂停、失败或完成。`inputs` 可省略可选/有默认值的输入。 |
| `status` | `runId` | 读取落盘状态；若仍在 `awaiting_agent`，重新返回**当前那一步**的有界提示；已完成/失败时返回简短状态。 |
| `submit` | `runId`, `result` | 仅接受停在 agent 步骤的 run。`result` 必须是非空字符串（UTF-8 不超过 1 MiB）。保存答案后继续后面的本地步骤。对已完成 run 重复提交是幂等的，会忽略新答案并说明。 |
| `retry` | `runId` | 只对失败的 run 生效：只重置并重跑失败的步骤，之前完成的本地步骤和已提交的 agent 答案保留。 |

共同参数 `maxBytes`：单次工具结果文本的 UTF-8 字节上限，默认 `4096`，范围 `256..65536`。它约束的是**模型看到的工具结果文本**，不限制本地文件大小。`agent` 步骤自己的 `maxBytes` 同样生效，实际采用两者中更严格的上限。

每次结果以短状态、`runId`、`next` 行动提示、必要的工作区相对路径和有界片段组成；不会回灌命令原始日志或完整大文件。超出上限时用 UTF-8 安全截断（不会切坏多字节字符），结果一定带 `truncated` 说明和完整文本的本地路径。失败时同理，给出错误码、失败步骤、日志路径和有界预览。

正常结果示例（节选）：

```text
status: awaiting_agent
runId: 20261222174755-e7fb07c4
next: Complete the prompt below, then call local_workflow with action "submit", this runId, and result.
---
<渲染后的任务提示 + 必要的小上下文；超限时有明确的 truncated 标记和全文路径>
```

## 配方格式

配方是 `.local-workflow/workflows/<name>.json`。`name` 匹配 `[a-z0-9][a-z0-9_-]{0,63}`，必须与文件名一致；`version` 目前只能是 `1`。未声明的字段会被拒绝，避免拼写错误被静默忽略。完整可运行样例见 [`examples/reading-digest/.local-workflow/workflows/digest.json`](examples/reading-digest/.local-workflow/workflows/digest.json)。

```json
{
  "name": "digest",
  "version": 1,
  "description": "可选说明，会出现在 list 中",
  "inputs": {
    "title": { "type": "string", "required": true, "description": "标题" },
    "period": { "type": "string", "default": "this week" },
    "max_items": { "type": "integer", "default": 3 },
    "access_token": { "type": "string", "secret": true }
  },
  "steps": [
    { "id": "collect", "type": "collect", "from": "notes", "to": "collected.md", "extensions": [".md"] },
    { "id": "extract", "type": "command", "command": ["node", "scripts/extract.mjs"], "args": ["--input", "{{runDir}}/collected.md", "--output", "{{runDir}}/facts.json"] },
    { "id": "compose", "type": "agent", "promptFile": "templates/compose.md", "context": ["facts.json"], "maxBytes": 3072 },
    { "id": "render", "type": "render", "template": "templates/final.md", "to": "final.md" }
  ]
}
```

### 输入声明

- `type`：`string`（缺省）、`number`、`integer`、`boolean`。`required` 缺省 `false`；`default` 必须符合类型；`required: true` 与 `default` 同时出现视为配方错误。
- 缺省且没有 `default` 的可选输入会从解析结果中省略；模板引用不存在的变量会显式报错，不会渲染成空字符串。
- 未声明的输入、类型不符、缺少必填输入均在创建 run 之前拒绝。
- `secret: true` 的值会在日志、模型可见文本和提示中替换为 `[REDACTED]`（另见“安全与边界”）。

### 步骤类型

配方必须有且只有一个 `agent` 步骤（MVP 范围）；最多 64 步。步骤 `id` 匹配 `[A-Za-z_][A-Za-z0-9_-]{0,63}` 且不能重复。

| `type` | 字段 | 作用 |
|---|---|---|
| `collect` | `from`, `to`, `extensions?`, `recursive?`（默认 `true`）, `maxFiles?`（默认 500，最大 10000）, `maxFileBytes?`（默认 8 MiB） | 收集工作区内普通文本文件，按相对路径排序，写成带 `===== FILE: <相对路径> =====` 分节的文本文件到运行目录。只收集普通文件，跳过符号链接；不能从 `.local-workflow` 内部收集；从工作区根收集时也会跳过 `.local-workflow`。没有匹配文件会明确失败。 |
| `command` | `command`（非空字符串数组，第一项是可执行文件，其后是固定参数）, `args?`（可含模板变量的字符串数组）, `cwd?`（相对工作区，默认 `.`）, `timeoutMs?`（默认 30000，范围 100..300000） | 不经过 shell，直接 `spawn` 可执行文件和参数。stdout/stderr 分别捕获（每流最多 4 MiB，超限会终止并失败）。两者原始字节数与行数计入指标；脱敏后的完整日志保存在运行目录 `logs/`。非零退出码、超时、启动失败、被取消都使该步骤和 run 进入 `failed`，不会静默继续。 |
| `render` | `template`（相对**配方所在目录**的模板路径）, `to`（相对运行目录） | 将模板中的变量替换为本地数据，生成文件到运行目录。模板最大 1 MiB。 |
| `write` | `to`, `content`（字符串模板） | 将模板化内容写成运行目录中的文件，适合清单、状态记录、固定格式附加信息。 |
| `agent` | `prompt` 或 `promptFile`（二选一）, `context?`（运行目录内文件路径数组）, `maxBytes?`（默认 4096，范围 256..65536） | 渲染提示，附加指定的少量上下文，脱敏后保存为 `agent-prompt.md`，把提示交给模型并暂停。`promptFile` 相对配方目录；每个上下文文件最大 8 MiB，且不能指向 `state.json`、日志等内部文件。 |

`command` 示例中的 `node` 用运行 DSH 的进程 `PATH` 解析；示例脚本是纯 ESM、只用 Node 内置模块。`cwd` 必须是工作区内真实存在的目录。子进程继承当前环境变量，并额外得到 `LOCAL_WORKFLOW_RUN_ID`、`LOCAL_WORKFLOW_NAME`、`LOCAL_WORKFLOW_RUN_DIR`、`LOCAL_WORKFLOW_WORKSPACE`。配方快照会保存到运行目录；恢复时读取工作区当前的脚本和模板，因此不要在暂停期间改动同一配方的脚本语义。

### 模板变量

模板只识别 `{{ dotted.name }}` 形式。值是字符串、数字或布尔值时按字符串替换；不支持任意表达式或代码执行。未知或尚未可用的变量会报错。

| 变量 | 值 |
|---|---|
| `{{inputs.<name>}}` | 解析后的输入值。 |
| `{{agent}}` | 已提交的 agent 答案（在 `submit` 之后的本地步骤可用）。 |
| `{{steps.<id>.text}}` | 已完成步骤的文本：`collect`/`render`/`write` 是生成文件内容；`command` 等价于 stdout；`agent` 是已提交答案。 |
| `{{steps.<id>.stdout}}`, `{{steps.<id>.stderr}}`, `{{steps.<id>.exitCode}}` | 仅 `command` 步骤；stdout/stderr 是脱敏后保存的日志文本。 |
| `{{artifacts.<id>}}` | `collect`/`render`/`write` 步骤生成物相对运行目录的路径。 |
| `{{runDir}}`, `{{workspace}}`, `{{runId}}`, `{{workflow}}` | 当前运行的绝对目录、规范化的工作区绝对目录、runId、配方名。便于脚本参数使用 `{{runDir}}/facts.json`。 |

如果模板需要字面量 `{{`，目前请通过输入或脚本处理；最小实现不提供转义语法。

## 状态、并发与恢复

每次运行独占 `.local-workflow/runs/<runId>/`：

```text
.local-workflow/runs/<runId>/
  state.json          # 输入、游标 pc、状态、步骤指标、错误、usage
  workflow.json       # 启动时的规范化配方快照（防配方 JSON 中途变化）
  lock.json           # 仅在推进/状态调用期间存在，用 wx 原子创建
  collected.md        # 示例步骤产物
  notes.json          # 本地脚本写入的中间产物
  agent-prompt.md     # 脱敏后的完整当前提示；截断结果会指向它
  agent-result.md     # 模型提交的答案
  digest.md           # 示例最终本地渲染结果
  logs/analyze.stdout.log
  logs/analyze.stderr.log
```

`state.json` 使用 `schemaVersion: 1`，状态为 `running`、`awaiting_agent`、`completed` 或 `failed`。`pc` 是下一个要执行的步骤下标；每个步骤还记录 `status`、`attempts`、时间、错误和指标。入口每次写入状态都是临时文件加原子重命名。

同一 run 的 `start`/`submit`/`status`/`retry` 推进使用独占锁：`fs.open(lock.json, 'wx')` 以原子方式创建锁文件，跨进程也只有一个持有者。竞争失败得到 `RUN_BUSY`，不会重复执行步骤或覆盖答案。调用结束（含失败）在 `finally` 中释放锁。

**失败恢复**

- 命令失败：run 标为 `failed`，记录失败步骤、错误码、退出码/超时原因、日志路径；之前成功步骤保持 `completed`。修正原因后调用 `retry`，只重跑失败步骤。
- `submit` 后发现后续本地命令失败：agent 答案仍在 `agent-result.md`，`agent.submitted` 保持 `true`；`retry` 直接继续失败的后续步骤，不会再次暂停询问模型。
- 进程被强杀：故意不自动抢占遗留的 `lock.json`，避免误删另一个正持有锁的新进程。先确认没有 DSH 进程在跑该 run，再手动删除该 run 的 `lock.json`，然后调用 `status` 或 `retry`。若落盘状态还是 `running`，运行器会把它转成可重试的 `failed` / `INTERRUPTED`，不会把半成品当成功。
- 非法的 `runId`、带 `..` 的路径、指向工作区外的链接、试图覆盖 `state.json` 等内部文件的配方都会得到明确错误，不创建越界生成物。

## 用量记录与 `maxBytes`

`state.json` 的 `usage` 每次调用都会记录真实返回给模型的文本字节数：

```json
{
  "usage": {
    "modelVisibleBytes": 3650,
    "calls": [
      { "at": "2026-12-22T17:50:54.000Z", "action": "start", "bytes": 2384, "truncated": false },
      { "at": "2026-12-22T17:50:54.000Z", "action": "submit", "bytes": 1266, "truncated": false }
    ],
    "local": { "bytesIn": 153774, "linesIn": 2170, "bytesOut": 166019, "linesOut": 2656 }
  }
}
```

- `calls[].bytes` / `modelVisibleBytes`：`local_workflow` 某次调用输出的模型可见文本的 UTF-8 字节数，与实际返回值逐字节核对；不是 token 账单，也不含系统提示、用户请求、模型自己生成的工具参数/答案或供应商工具信封。
- `local.bytesIn` / `linesIn`：运行器实测的本地原始处理量——`collect` 读入的源文件字节/行、`render`/`write` 读入的模板字节/行，以及 `command` 捕获的原始 stdout+stderr 字节/行之和。
- `local.bytesOut` / `linesOut`：`collect`/`render`/`write` 写出的生成物字节/行。命令的内部文件 IO 无法通用观测，因此不混入这个数（其可观测输出已在 stdout/stderr 指标中）。
- 字符数可以用文本 `.length` 得到；粗略 token 估算只能写作“约 bytes/4，仅为估算，不是账单”。本项目没有内置 tokenizer，也不声称账单级节省。

每个步骤还有自己的 `metrics`，例如 `collect` 的 `files/bytesIn/linesIn/bytesOut/linesOut`、`command` 的 `exitCode/durationMs/stdoutBytes/stderrBytes/...`、`agent` 的 `promptBytes/promptLines`。

## 实测节省对照

以下数字来自本机真实执行 `npm run benchmark`（2026-12-23，Windows `win32`，Node.js `v26.15.0`，DSH `0.3.0-rc.2`；离线，不调用任何模型）。完整口径、分项、推导与复现方法见 [`docs/BENCHMARK.md`](docs/BENCHMARK.md)。

同一份示例配方、同一分析脚本；大样本是脚本生成并实际落盘的 240 个确定性合成笔记（共 153,442 字节）。

| 输入规模 | 朴素全塞基线（UTF-8 字节） | 插件真实工具结果 `start + submit` | 加一次工具 schema 固定载荷 | 仅工具结果降幅 | 含 schema 一次降幅 |
|---|---:|---:|---:|---:|---:|
| 自带 4 篇笔记（2,031 字节原始资料） | 8,384 | 3,567 | 5,962 | 57.45% | 28.89% |
| 240 篇合成笔记（153,442 字节原始资料） | 322,510 | 3,650 | 6,045 | 98.87% | 98.13% |

怎么诚实理解这些数字：

- 主基线包含“原始资料 + 配方/模板说明 + 本地中间结果”，其间的 `collected.md` 又把原始资料带格式地保存了一遍，所以基线有意包含了这种重复。若只算“原文 + 说明 + 小事实文件 + 一行 stdout”，大样本仍为 157,638 字节，对比 6,045 是约 26.1 倍；小样本为 6,163 字节，对比 6,045 仅约 1.03 倍，几乎不省。
- 插件实际需要的固定工具定义载荷（紧凑 JSON 的 `name/description/parameters`）实测是 2,395 字节。小输入下，固定开销很显眼；按“三个模型请求的简单工具循环中，schema 和上一次结果会被再次读入”的保守模型估算，小样本累计 13,078 字节，反而高于 8,384 的一次性基线。大样本的同一模型估算是 13,219 字节，低于 322,510。
- 因此本插件不是“任何任务都省 token”。它的优势来自**原始处理量远大于固定提示和 schema 开销**，并且确实只需要模型回答一个短的有界问题。大样本的 98% 是基于上述口径的字节对照，不是供应商账单，也不是对任意真实业务的保证。

## 安全与边界

**信任模型。** 配方是你或你信任的人编写的本地代码。`command` 可以运行任意可执行文件及其子进程，拥有启动 DSH 的用户的权限，可以访问网络、环境变量以及工作区外的文件。Local Workflow 不提供操作系统沙箱、权限隔离或恶意代码防护，也不声称能防恶意配方。请只在可信配方上使用；不要把它当作不可信代码执行器。

**引擎管理的路径。** 所有 `to`、`template`、`from`、`cwd`、`context` 必须是合法的相对路径：拒绝绝对路径、盘符/UNC、`..`、NUL、冒号数据流段、尾随点/空格等。除了字符串层面的包含检查，还在写入前和读取时用 `realpath` 校验真实目标位于工作区/运行目录内，避免符号链接把引擎管理的读写带出去；`collect` 不跟随符号链接，`.local-workflow` 内部状态与日志不允许被收集或作为上下文。命令自身主动写工作区外文件属于可信代码的行为，无法由路径校验阻止。

**秘密。** 把输入标为 `secret: true` 后，引擎会把该值从命令日志、失败预览、agent 提示和模型可见输出中替换掉；同时对常见凭证形状（如 `sk-...`、GitHub/AWS 风格令牌、Bearer 头、`token=/password=` 赋值、私钥块、URL 内嵌密码）做模式脱敏。它仍是尽力而为的文本脱敏，不能识别任意编码、分片或业务自定义格式的秘密。请记住：

- `state.json` 为支持跨会话恢复需要保存解析后的输入，**secret 输入在工作区本地状态中是明文**；请保护 `.local-workflow/runs/`，不要提交运行缓存。
- 最终产物（如 `digest.md`）是用户有意生成的结果，不自动改写或脱敏；配方不要把秘密输出到最终产物里。
- 尽量通过环境变量或本地脚本读取真实凭据，不要将其放进模型提示；`secret` 声明是额外一层保护，不是秘密管理器的替代品。

**资源上限。** 收集最多 64 MiB 原始输入、单文件默认 8 MiB；命令 stdout/stderr 每流超过 4 MiB 会终止并失败（不会静默截断成成功）；模板最大 1 MiB；agent 上下文文件每个最大 8 MiB；模型结果最大 1 MiB。它们是防误用上限，不是无限吞吐承诺。二进制材料不在 MVP 支持范围，`collect` 按 UTF-8 文本读取。

## 验证与开发

`npm test` 用 `node:test` 运行，不访问网络、不需要额外安装。覆盖：完整本地步骤 + 暂停/换调用恢复/提交、已完成步骤不重跑、输入校验、路径与符号链接越界、UTF-8 截断和原文保留、失败状态与只重试失败步骤、并发 `RUN_BUSY`、中断状态恢复、秘密脱敏、bundle 清单/图标/详情文档、注册后的工具结果与错误格式。

核心代码结构：

| 文件 | 作用 |
|---|---|
| `index.js` | Host 入口：`export const inject = ['tools', 'workingDirectory']`，`apply(ctx)` 只注册一个工具。 |
| `src/tool.js` | `local_workflow` 的原始 `ToolDefinition`（名称、描述、JSON Schema、`output.render`、动作分发与错误文本）。不导入任何 DSH 内部包。 |
| `src/engine.js` | 状态机、步骤执行、锁、原子落盘、恢复、格式化有界结果、usage。 |
| `src/workflow.js` | 配方/输入的严格校验与默认值解析。 |
| `src/paths.js` | 相对路径和 `realpath` 包含检查。 |
| `src/text.js` | UTF-8 字节计数、安全截断、脱敏。 |
| `examples/reading-digest/` | 通用示例工作区：配方、两篇模板、4 篇合成笔记、纯本地分析脚本。 |
| `examples/demo.mjs` | 离线端到端演示。 |
| `bench/benchmark.mjs` | 可复现基准，自动清理 `bench/.work`。 |

为其他 DSH 用户二次开发时，可保持引擎纯函数式调用（`startRun`/`submitRun`/`getRunStatus`/`retryRun` 都只依赖传入的工作区和参数，不依赖会话内内存），增加新的步骤类型主要修改 `src/workflow.js` 的校验和 `src/engine.js` 的执行/变量读取。

## 已知局限（0.1.0）

- 一个配方恰好一个 `agent` 步骤；不支持模型在中间动态增减分支或循环。
- 不提供 UI、审批面板、可视化编辑、定时触发、队列调度、远程执行、多代理协作或网络服务。
- 命令非零退出、超时或输出超限后整个 run 停在失败；需要用户/模型显式 `retry`，不会自动重试或补偿事务。本地步骤应是幂等或可重入的。
- 恢复时模板和脚本取自工作区当前文件；只快照了规范化配方 JSON，不冻结脚本/模板版本。
- 锁不自动过期；强杀后的手动解锁步骤见上。没有 Windows Job Object 等进程树终止保证，超时会向直接子进程发送 kill。
- “防越界”针对运行器管理的路径和生成物；不限制可信命令自身行为，不提供沙箱。
- 基准只测字节和少量草稿估算，没有真实模型调用量、缓存命中或账单统计；schema 载荷是紧凑 JSON 字节，不是供应商真实序列化或 tokenizer 结果。

## 发布到插件索引还需要什么

当前交付是**本地开源候选 bundle**，尚未 `git commit/push`、`npm publish` 或对外发布。按 DSH `0.3.0-rc.2` 的实际机制：

1. **npm 包**：本清单声明的包名是 `dsh-local-workflow`，版本 `0.1.0`，没有 `private: true`，并已声明 `dsh.bundle.patch`、`exports`、`files`、`engines.dsh`。上架前需要实际发布到 npm（包名是否已被占用未在本任务中查询），然后用 `npm pack --dry-run` 核对真实打包清单。
2. **公开仓库与元数据**：需要一个公开可访问的源码仓库地址和版本发布记录；`package.json` 目前没有伪造 `repository`/`homepage`，应在真实仓库建立后补上。插件索引的 npm 条目可以只引用 npm 包，但 `repository`/`homepage` 有助于发现页展示和信任。
3. **索引条目**：插件索引是一个 JSON 文件（`format: 1`），`plugins[]` 中写 `name: "dsh-local-workflow"`、标题/描述/作者/图标、仓库和 `versions[]`；每个版本至少写精确 `version`、Unix 秒 `publishTimestamp`、`source: { "type": "npm" }`（或带 40 位 commit 的 Git 来源），并让 `engines.dsh` 与本包一致（`^0.3.0-rc.2`）。索引文件可放在任意静态 HTTPS 主机，或由 DSH 参考生成器从包/仓库列表生成。
4. **被用户发现**：DSH 0.3.0-rc.2 默认不内置任何索引源；用户需启用实验性的“自定义插件索引/发现”并在发现页添加托管索引的 URL，才能搜索并确认安装。若要进入某个具体社区或官方目录，还需要遵循该目录维护者的收录、审核和发布流程（本任务未向任何目录提交）。

## License

[MIT](LICENSE) © 2026 Local Workflow contributors

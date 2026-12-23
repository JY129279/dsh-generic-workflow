# Changelog

本项目遵循语义化版本。日期以 Asia/Shanghai 为准。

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

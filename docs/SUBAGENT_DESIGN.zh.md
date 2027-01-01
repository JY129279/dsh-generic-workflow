# 有界 subagent：实现契约与边界

0.3.0 起，Generic Workflow 不只是有设计稿：**有界、结构化、可选的 subagent 步骤已落地为 MVP**。它不是通用多代理框架，默认关闭，也不改变旧配方“恰好一个 `agent` 主步骤”的语义。

## 开关与上限

- **插件全局开关**（`config.subagents`，在 Plugins → Generic Workflow 设置页编辑并保存到 profile）：

  ```json
  { "enabled": false, "maxCount": 2, "maxConcurrency": 1 }
  ```

  缺省 `enabled:false`，`maxCount` 1–4，`maxConcurrency` 1–2。旧配方与不启用该开关的安装完全保持原行为。
- **配方显式声明**：只有包含 `subagent` 步骤的配方才必须声明顶层

  ```json
  { "subagents": { "maxCount": 2, "maxConcurrency": 1 } }
  ```

  两个字段都必填；没有 `subagent` 步骤却声明该块也是错误。旧配方仍要求且仅允许一个 `agent` 步骤；含 `subagent` 的配方也仍恰好一个主 `agent`。
- **实际上限**：`effectiveMaxCount = min(recipe.maxCount, plugin.maxCount)`，并发同理。MVP **严格串行执行**，同时最多一个子任务，所以 `maxConcurrency` 作为已校验上限保留并参与计算，但不会并发两个。
- `maxCount` 统计**实际启动次数**，包括失败、超时、无效输出的尝试与 retry。达到上限后 `retry` 返回 `SUBAGENT_LIMIT_REACHED`，不再启动；准备启动前的 `startedCount` 已落盘，崩溃也不会白送额度。默认插件 `maxCount=2` 让一个子任务在一次失败后仍可重试一次；若把上限收到 1，失败后不能重试是预期边界。

## 步骤形状

```json
{
  "id": "reviewer",
  "type": "subagent",
  "task": "只根据 facts.json 检查结论，返回简短 verdict 和 reason。",
  "context": ["facts.json"],
  "outputSchema": {
    "type": "object",
    "additionalProperties": false,
    "required": ["verdict", "reason"],
    "properties": {
      "verdict": { "type": "string", "enum": ["pass", "fail"] },
      "reason": { "type": "string", "description": "不超过一两句证据理由" }
    }
  },
  "maxBytes": 1024,
  "timeoutMs": 120000
}
```

- `task`：非空字符串模板，支持与 `agent` 相同的 `{{inputs.*}}`、`{{steps.*.text/structured}}` 等变量；渲染后连同 context 脱敏保存为 `subagent-<id>.prompt.md`，作为子任务唯一输入。
- `context?`：运行目录内文件数组，路径规则与 `agent.context` 相同；每个文件最大 8 MiB。
- `outputSchema`：**必填** object-rooted JSON Schema，必须落在本插件校验器支持的子集：`type`、`oneOf`（至少两个分支，独占）、`properties`、`required`（只能引用已声明属性）、`additionalProperties`（boolean）、`items`、`enum`、`const`，以及 annotation `title/description/default/examples`。不支持 `maxLength`、`pattern` 等；写了会直接校验失败并说明字段。长度由 `maxBytes` 约束。
- `maxBytes?`：结构化结果紧凑 JSON 的 UTF-8 上限，默认 `1024`，范围 `256..8192`。
- `timeoutMs?`：默认 `120000`，范围 `100..600000`。超时会 abort 传给 native provider 的信号，并以 `SUBAGENT_TIMEOUT` 失败。

## DSH 0.4 原生接入

工具层（`src/native-subagent.js`）在真实 `generic_workflow` Host 调用里向纯引擎注入 `runSubagent(request)`；引擎本身不导入 DSH 包，可用 fake callback 完整测试。

真实路径使用安装的 `@deepseek-ai/dsh-subagent` / `@deepseek-ai/dsh-subagent-spawn-in-process`：

- 服务为 `ctx.subagents`，provider 名 `spawn`；调用 `ctx.subagents.startActivation({ provider:'spawn', label, prompt:[{type:'text',text}], parent:exec.agent, signal, delivery:'caller', maxDepth:1 })`。DSH 0.4 已移除 `outputSchema` 参数，因此提示词末尾附加 `structuredOutputInstruction(outputSchema)`，要求子代理只返回一个符合该 Schema 的 JSON 值。
- 子代理是**新会话、无主对话历史**（spawn），**caller delivery** 不向父会话发送完成 notice，因此不污染主上下文；`maxDepth:1` 按 DSH 的绝对深度计数允许直接子会话（深度 1），禁止它继续委托到深度 2；旧值 0 会被原生提供方以 `DEPTH_EXCEEDED` 拒绝。
- 只把从 `SubagentResult.output` 最终助手文本解析出的 JSON 值作为内部 `structured` 交给引擎。解析容忍 `<think>` 段与 Markdown 围栏，找不到可解析 JSON 时以 `SUBAGENT_OUTPUT_INVALID` 失败。引擎按 `outputSchema` 再做一次自己的运行时校验（含 `oneOf`/object/array/enum），转成紧凑 JSON，超过 `maxBytes` 则 `SUBAGENT_OUTPUT_TOO_LARGE`；绝不保存或原样回传 child transcript、reasoning。结果只写入运行目录 `subagent-<id>.json`，后续本地步骤/主 agent 提示只能显式引用这份有界 JSON（`{{steps.<id>.text}}` 或 `.structured`）。
- 子代理停止原因不是 `completed` -> `SUBAGENT_FAILED`；native 启动失败 -> `SUBAGENT_START_FAILED`；provider/服务缺失 -> `SUBAGENTS_UNAVAILABLE`；插件开关关闭 -> `SUBAGENTS_DISABLED`。错误均定位步骤，不伪装成功。
- 结束时 best-effort `activation.dispose()`。不启用 fork，不继承父对话，不连接外部网络 provider，不做递归多代理。
- **独立 CLI 没有 native Host 回调**：含 `subagent` 的配方在 CLI 中会明确得到 `SUBAGENTS_UNAVAILABLE`；这是可测试的纯引擎/嵌入回调能力边界，不是假成功。

## 失败、重试与可观测

- callback 抛错、native stopReason 非 completed、超时、助手文本无 JSON、schema 不匹配、超过 `maxBytes` 都会令该步骤与 run `failed`，错误码分别是 `SUBAGENT_FAILED` / `SUBAGENT_TIMEOUT` / `SUBAGENT_OUTPUT_INVALID` / `SUBAGENT_OUTPUT_TOO_LARGE`，错误消息含失败字段路径或 provider code 摘要。
- 失败的尝试已消耗 `startedCount`；`retry` 只重跑失败的 subagent 步骤，保留之前完成步骤，并在额度允许时再次调用 callback。输出只有校验并写入成功后才算 completed。
- `inspect` 显示子代理步骤的 provider、结构化结果字节、`maxBytes`、usage 状态与有界 JSON 预览；`state.subagents.results` 记录每个成功步骤的输出路径、childSessionId、provider、usage。
- **usage 分账**：native 适配器在子会话仍驻留时读取它自己的 `sessionProjections.stateOf(childSession,'tokenUsage').totals`，标注 `source=dsh:tokenUsage:child`；引擎把每步写入 `step.subagentUsage` 与 `state.usage.subagents`（仅汇总 reported）。子会话已回收、字段缺失/非法或读取失败时明确 `reported:false, status:'unavailable', reason`，total 为 `null`，**不拿父会话 usage 冒充子代理**。该分账为 best-effort，不保证所有 DSH provider/生命周期都可读到。

## 为什么仍然克制

没有并行队列、递归代理、自由文本回传、动态 schema、跨 run 记忆或自动模型重试。若以后确实需要更大并发，仍应沿用这里的“显式上限 + 只回结构化 + 可定位失败”的契约，而不是把它扩张成通用编排框架。

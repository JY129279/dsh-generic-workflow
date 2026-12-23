# 有界 subagent 支持（设计说明，尚未实现）

## 目标与不做的事

Generic Workflow 默认仍是 **恰好一个 `agent` 步骤**的本地工作流运行器，不是通用多代理编排框架。这里只定义未来可选扩展的边界，0.2.0 不实现、不改变现有配方。

## 显式开启

配方顶层可选 `subagents: { maxCount: 1..4, maxConcurrency: 1..2 }`，默认不提供；只有存在 `subagent` 步骤时才允许声明。每配方子任务总调用数不得超过 `maxCount`，同时在跑的不得超过 `maxConcurrency`，超过在 `lint/start` 即报错。

步骤形状草案：

```json
{ "id": "reviewers", "type": "subagent", "task": "...", "context": ["facts.json"], "maxBytes": 1200, "outputSchema": { "type": "object", "required": ["verdict"], "properties": { "verdict": { "type": "string", "enum": ["pass","fail"] }, "reason": { "type": "string", "maxLength": 240 } } } }
```

## 隔离与回传

- 子代理只拿到渲染后的任务与有界 context，不拥有主会话的完整历史；主流程只收到符合 schema 的短结论，不把子代理原文/思维链灌回来。
- 回执上限默认 ≤ 1 KB，失败只返回结构化错误码与可操作原因；子代理不能修改主流程状态、审批记忆或运行目录之外的文件。
- 子代理不能审批 `ask` 命令；需要命令时回一个请求给主流程，由同一策略引擎和用户审批。
- 结果写入运行目录 `subagent-<id>.json`，usage 单独记账失败不回落成猜测值。

## 为什么暂缓

需要 DSH subagent seam、取消传播、预算/并发和结构化输出校验，复杂度和攻击面显著高于当前本地步骤。先稳定 P0/P1 与 usage 观测，确有配方需要再按此契约实现。

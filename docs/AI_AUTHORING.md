# 让 AI 帮你用：AI-first 上手指南

Generic Workflow 的第一读者是 AI 助手。用户只需要说清楚“我反复在做什么”，不必背 action、字段名或写 JSON。

## 直接复制给 AI 的一段话

```text
我在 DeepSeek Harness 里装了 Generic Workflow（generic_workflow）。
请先调用 {"action":"help","topic":"overview"} 和 {"action":"help","topic":"authoring"} 了解它，然后帮我配置：
1. 先听我描述我要重复做的事情，只问我必须由我回答的业务问题（材料在哪、想要什么输出、哪些步骤绝不能做），不要让我选字段名或手写 JSON。
2. 帮我在当前工作区的 .generic-workflow/workflows/<取个名字>.json 起草一份配方；命令只用本机已有的可信程序，不拼 shell、不联网上传我的文件。
3. 写好后先调用 {"action":"lint","workflow":"<名字>"}，用人话告诉我：会读哪些文件、会运行什么命令、哪一步才调用模型、结果保存到哪。我确认后再 start。
4. 如果有命令需要我审批，把完整命令和原因告诉我，绝不能绕过或自己批准。
5. 跑完用一句话告诉我结果文件在哪、下次怎么再次运行。
```
<p></p>

## AI 应该先做什么

1. `{"action":"help"}`：较短的使用说明；`topic` 可选 `overview / quickstart / authoring / policy / usage`。
2. `{"action":"list"}`：只看当前工作区里已有哪些配方、各需要什么输入；空的时候可以直接告诉用户“还没有配方，我可以帮你建一个”。
3. `{"action":"lint","workflow":"name"}`：只读静态检查，不执行命令、不创建 run。错误会指到 `steps.xxx.field`。
4. `{"action":"start",...}` → 若 `awaiting_agent`，认真完成提示并 `{"action":"submit",...}`。不要伪造 runId，不要在未拿到完成回执前声称已完成。
5. `{"action":"inspect","runId":"..."}`（排查某次运行）、`{"action":"status","runId":"..."}`（继续暂停的步骤并查看 agentUsage）。

## 给 AI 的配方约定

- 示例骨架见 README 的「配方格式」，最小可用配方也见 `help topic=authoring`。
- 只有 `agent` 步骤让模型判断/创作；收集、统计、模板渲染、写文件等尽量用本地步骤，省 token。
- `command` 的 `command` 是 argv 数组，不经过 shell。重定向、管道、`&&` 请改写为脚本，而不是塞给 shell。
- `context` 只放当前 agent 真正需要的小文件；大日志/大表格先用本地脚本压成 facts。
- 新配方若由 AI 自动生成并包含命令，优先显式 `policy:"ask"` 或配方 `commandPolicy.default:"ask"`，由用户确认。注意：当前 DSH 工具调用没有交互审批界面，`ask` 在工具中会安全失败；此时应让用户用 `scripts/workflow-cli.mjs`、在输入框上方的运行控制台点 `▶ 运行` 后亲自“批准一次”或“拒绝”，或明确调整可信配方策略，而不是绕过。运行控制台的每个 `ask` 命令各问一次，不改配方也不记批准。
- 0.3.0 的可选有界 subagent **默认关闭**。只有用户明确需要“独立子任务只给主流程一份短结论”时才设计 `subagent` 步骤：配方必须显式写 `subagents:{maxCount:1..4,maxConcurrency:1..2}`，步骤要有 `task`、`context` 和 DSH 支持的 `outputSchema`（不要写 `maxLength` 等不支持的约束），结果上限用 `maxBytes`。先请用户在 **Plugins → Generic Workflow 设置页**启用“有界 subagent”并保存，再 `lint`/`start`。MVP 串行、maxCount 含重试；普通 DSH 工具能用真实 native spawn，独立 CLI 没有回调会明确失败。不要让 AI 自己改 profile 或谎称子代理已运行。
- 命令默认策略、危险规则、usage 观测/预算提醒、subagent 开关与上限都在同一设置页；预算只是提醒不拦截。版本/更新区只对 DSH 原生 registry 安装提供 Apply，本地链接/Release tgz 安装仅检查并解释原因。
- 0.3.0 追加：完成后先用 `{"action":"outputs"}`（可加 `runId`）核对最终文件清单、字节数、生成时间与发布位置，再用 `{"action":"outputs","runId":"...","file":"digest.md"}` 查看**有界脱敏预览**，不要把整个大文件读入上下文；发布副本可用 `file:"published:digest.md"`。只开放该 run 明确登记的最终文件，不要试图用 `../` 或工作区路径绕过。需要把最终文件放到自定义位置时，请用户在设置页配置“产物存放与发布”，或在配方显式写 `outputs:{root,template,overwrite}`；目标必须是工作区相对位置，`error/version/replace` 策略按用户意愿选择，不要静默覆盖已有产物。`final:false` 可排除中间文件；命令内部自己写的文件不会自动登记，需经 render/write 输出。
- 结果保存到运行目录 `.generic-workflow/runs/<runId>/`；需要稳定入口时用最后的 `write` 回执指向成品或用 `command` 调用自己的脚本复制到工作区输出目录。
- 不要把密钥写进配方、模板或输出；声明 `secret:true` 的输入会在日志/提示里打码。仍应只运行用户信任的配方。

## 人类实际看到什么

用户不需要记住 `generic_workflow` 的八个 action。只需像聊天一样说：

> 我每天都要把一堆本地笔记整理成一页摘要，帮我做成一个工作流，以后我说“跑日报”就执行。

AI 负责查 `help/list`、问最少的问题、写配方、`lint`、解释、运行和交付。人只负责提供文件、确认方案、审批命令。

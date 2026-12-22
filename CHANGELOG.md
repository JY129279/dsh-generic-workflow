# Changelog

本项目遵循语义化版本。日期以 Asia/Shanghai 为准。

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

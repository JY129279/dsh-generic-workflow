# Generic Workflow 0.4.0 发布与热更新清单（历史）

> 历史验收快照：0.4.0 发布时目录 PR 尚待审核。后续状态：PR [#26353](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/26353) 已合并，0.5.0 已发布为最新正式版；最新交接状态见根目录 `MAINTENANCE_HANDOFF.md`。

状态：**源码、测试、打包完成；0.4.0 源码已推送，GitHub Release v0.4.0 已发布并上传资产；市场上游目录更新 PR 已提交待审核；npm 未发布；真实线上市场 Apply 留待上游目录生效后独立验收**。2026-12-25（Asia/Shanghai）。

## 本次新增

- 对话内开关“运行已完成的工作流”：只在当前工作区有结构完整的已完成配方时显示；按会话保存；关闭即撤下提示词。
- `src/chat-mode.js`：只读配方目录、动态 system prompt 规则、`$DSH_HOME/generic-workflow/chat-mode.json` 偏好、热重载后重新挂到 live agent。
- `client.js`：`conversation.input.left` 槽的真实 pill 开关；`dshmarket UPDATE-API-V1` 能力探测、状态检查、Apply、轮询、失败/回滚呈现。
- 新测试：`test/chat-mode.test.mjs`、`test/client-chat-market.test.mjs`，覆盖空工作区隐藏/有配方显示、热重载保留开关、配方/产品 SHA-256 不变、市场 API 全部分支。

## 发布执行清单

1. ✅ 复核并提交源码到 `main`，`package.json` 与 `src/config.js` 均为 `0.4.0`。
2. ✅ `npm run check`（33 JS/7 JSON）、`npm test`（66/66）、`npm run demo`、`npm run benchmark`。
3. ✅ `npm run release:pack`，核对 `release/release-manifest.json`、`release/SHA256SUMS.txt`、两 tgz 同字节且为 45 个文件；解包确认含新源码/文档，不含测试、运行缓存、`node_modules`、`release/`。
4. ✅ 创建并 push 标签 `v0.4.0` 与 GitHub Release（正式版）。
5. ✅ 上传 `dsh-generic-workflow-0.4.0.tgz`、`dsh-generic-workflow.tgz`、`SHA256SUMS.txt`、`release-manifest.json` 到 Release，并核对已发布资产的 SHA-256。
6. ✅ **目录升级（市场热更新的关键）**：向上游提交 PR，将 `data/plugins/JY129279__dsh-generic-workflow.yml` 的固定旧资产更新为浮动资产并同步描述：

   ```text
   https://github.com/JY129279/dsh-generic-workflow/releases/latest/download/dsh-generic-workflow.tgz
   ```

   原条目的 `tarball` 固定为 v0.3.0 版本化资产，不符合 dshmarket 对“可自动更新的浮动 Release 资产”的授权条件。PR 合并并重建索引前，旧市场缓存不一定会自动把旧安装识别为可更新。
7. ⏳ （可选、替代路径）发布 npm 包 `dsh-generic-workflow@0.4.0` 并让目录 `npm` 指向它，此时 DSH 原生 registry 更新与市场 npm 路径都可工作。本机 `npm whoami` 未登录，未发布。

## 独立验收（发布后）

1. 准备一个**非开发链接**的旧安装：从市场/Release 安装 `v0.3.0`（或已有市场管理的 0.3.0 副本）。确认是 `dshmarket` 管理的 GitHub Release 资产安装，而非 `link:`/直接本地 `file:`。
2. 在该 profile 准备包含真实配方与已完成产品的测试工作区，记录 `.generic-workflow/workflows`、`.generic-workflow/runs`、自定义发布目录文件 SHA-256。
3. 打开 **插件 → Generic Workflow → 版本与更新 / 插件市场热更新**，应显示 `0.3.0 → 0.4.0`（由市场 API 返回）；点击“通过插件市场热更新”。
4. 观察操作记录到 `succeeded`、`installedVersion=0.4.0`、`outcome.refreshRequired=true`、`restartRequired=false`（取决于实际宿主）；验证页面/插件版本变为 0.4.0、工具 `generic_workflow` 仍可用。
5. 核对第 2 步全部文件 SHA-256 完全一致；在工作区打开发开关可见且能运行旧配方，完成后原产品仍可预览。
6. 重载/重启后开关和设置正常；若更新失败，确认市场恢复旧版本并显示可操作错误；如 `rollback.available`，测试回滚并确认配方/产品仍未被触碰。
7. 补充实际 dshmarket 版本、DSH 版本、执行日志与截图，再移除本清单的“未实测”标记。

## 本地已验收（本次）

- 独立离线测试全部通过（数量以最终运行输出为准）。
- 源码语法与 JSON/manifest 检查通过。
- `demo`、`benchmark` 通过/输出已记录。
- 临时包解包检查通过；release 包逐条目/校验和核对。
- live DSH Desktop：`0.4.0` Host + Client HMR 活跃；临时配方出现开关；新空会话点击开关 ON/OFF 并真实落盘/清空；ON 状态重新组合后仍为 ON；清除配方后开关消失；临时配方和状态已清理。

## 已知外部限制

- 真实线上 dshmarket Apply 未执行：本机没有安装可用的市场运行实例；GitHub Release 已上线，上游目录 PR 是否合并及重建后的索引传播属于外部审核流程。
- 未调用真实付费模型验证“模型遵循提示词去运行配方”的端到端回复；提示词内容、动态 section 注册/撤回、热重载恢复与所有工具语义已测试。
- 若市场/DSH 报告 `restartRequired`，本插件不擅自重启宿主；提示用户按市场/Desktop 指示重启。这是宿主正常语义，不冒充热生效。

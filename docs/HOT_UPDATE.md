# 热更新与数据保护（0.4.0 引入，0.5.1 适用）

本文说明 Generic Workflow 如何通过插件市场/DSH 原生路径热更新，以及为什么工作流配方和已生成产品不会被更新动作删改。更新协议由 0.4.0 引入，0.5.0/0.5.1 保留并继续发布同一浮动资产路线。

> **最新公开状态（2026-12-25，Asia/Shanghai）**：GitHub 最新正式版为 [`v0.5.1`](https://github.com/JY129279/dsh-generic-workflow/releases/tag/v0.5.1)，含修复后的源码、两个 tgz、校验和与 manifest。0.5.1 是补丁版：修复隔离子会话 `maxDepth` 并让启动失败/中断如实显示；包名、稳定资产名和数据边界不变。上游目录条目 `data/plugins/JY129279__dsh-generic-workflow.yml` 的 `tarball` 保持 `https://github.com/JY129279/dsh-generic-workflow/releases/latest/download/dsh-generic-workflow.tgz`；同步 0.5.1 中英介绍的 PR 为 [#26494](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/26494)，是否已合并及线上文件内容以实际核验为准。npm registry 仍未发布；真实线上 dshmarket Apply/回滚仍未在本机实测。最新交接见仓库根目录 `MAINTENANCE_HANDOFF.md`。

## 两条互不替代的更新通道

设置/管理页“版本与更新”同时显示两条通道，各自只在能力真实存在时启用：

### 1. DSH 原生 registry 更新

主机侧 `src/updater.js` 只读公开 GitHub Release 元数据；仅当 `ctx.pluginManager.listBundles()` 报告 `update:'registry'` 时，先用 `listVersions()` 确认目标为新版、`bundle:true`、未弃用、兼容，再调用原生 `pluginManager.updateBundle(name, version, {})`。校验、卸载、安装、HMR、失败自动恢复全部由 DSH 完成。本插件不下载 tarball、不改写运行中的代码。

适用于：从 npm registry 安装的副本（本仓库 0.4.0 目前没有 npm 登录/发布，未做真实线上 registry 更新）。

### 2. dshmarket `UPDATE-API-V1` 热更新

`client.js` 在页面内探测同源 `GET /dsh-market/api/v1/capabilities`：

- 只接受 `schema: "dsh-market/update-api/v1"`、`apiVersion: 1` 且端点仍是文档规定的同一源固定路径；不接受被篡改的 URL。
- 通过 `GET /dsh-market/api/v1/updates?name=dsh-generic-workflow&force=1` 显示市场检查结果（可用/已是最新/未安装/错误）。
- 用户点击“通过插件市场热更新”后，`POST /dsh-market/api/v1/updates` **只发送** `{"packageName":"dsh-generic-workflow"}`；不带 token、Cookie 头、下载地址或版本覆盖。浏览器自带同源凭据，认证由 DSH 市场负责。
- 跟随 `202` 返回的 `operationId`，轮询 `GET /dsh-market/api/v1/operations?operationId=…`，读取进度与终态 `succeeded / failed / cancelled / rolled-back`。
- 成功后要求 `installedVersion === targetVersion`；报告 `refreshRequired` 且 `restartRequired:false` 时显示热更新已触发；市场明确要求重启则如实显示重启提示，不冒充已热生效。
- 失败时显示市场给出的可操作消息；若 `outcome.rollback.available` 为真，提供“回滚此次更新”按钮，调用 `POST /dsh-market/api/v1/rollback`，只有返回 `operation.state === "rolled-back"` 才报告回滚成功。
- 无市场 API（例如当前 desktop profile 中官方 dshmarket `installed:false`）时整段降级为说明文字，原 DSH 原生通道照常。`link:` 本地开发副本不会被市场更新，也不会被本插件偷偷替换。

**包安装、新版本校验、热重载和回滚都由 dshmarket / DSH 负责；本插件不自行下载、解包或覆盖任何运行中文件。**

## 使市场更新真正可用的发布前提（外部步骤）

代码已能消费市场 API，但一个已安装副本能否被市场判定为“可更新”，还取决于发布物和目录条目。根据对 npm `dshmarket@1.88.11` 源码的只读核对：

1. `publishedReleaseUpdate()` 用 `https://github.com/JY129279/dsh-generic-workflow/releases/latest` 找到稳定 SemVer 标签，再读取该标签下 `package.json`，要求 `name === "dsh-generic-workflow"` 且 `version` 与标签一致，然后确认 release 资产存在。
2. 对 GitHub Release 压缩包安装（catalog 中 `npm:null` 且 `tarball` 是资产），`catalogReleaseSourceOf()` 只把目录中 `.../releases/latest/download/<asset>.tgz` 这种**浮动资产**当成在线更新来源。资产固定版本名必须以 `-<version>.tgz` 后缀匹配，否则不授权更新。
3. `pnpm` 安装完成后市场会核对磁盘上的实际版本；不匹配会恢复旧版本并报告 `DOWNGRADE_DETECTED` / `RESOLVED_VERSION_MISMATCH` 等失败。

因此发布 0.4.0 时需要同时满足：

- GitHub Release 标签 `v0.4.0`，该标签的 `package.json` 版本为 `0.4.0`；
- 上传 `release/dsh-generic-workflow-0.4.0.tgz` **和** `release/dsh-generic-workflow.tgz`（两文件字节相同，后者是浮动资产名）；
- 市场上游目录（本机缓存来自 awesome-dsh-plugin）将该插件的 `tarball` 更新为浮动 URL `https://github.com/JY129279/dsh-generic-workflow/releases/latest/download/dsh-generic-workflow.tgz`，`npm` 保持 `null`；已安装的 0.3.0 规格应是该仓库的 Release 压缩包 URL。

> **发布状态（2026-12-25）**：GitHub Release `v0.4.0` 已发布，包含 `dsh-generic-workflow-0.4.0.tgz`、浮动名 `dsh-generic-workflow.tgz`、校验和与 manifest。上游原目录条目的 `tarball` 曾固定在 `.../releases/download/v0.3.0/dsh-generic-workflow-0.3.0.tgz`；已提交 awesome-dsh-plugin PR，将该条目更新为浮动 URL 并同步中英描述。PR 合并并重建目录/缓存前，旧市场安装可能仍看不到新版或仍显示固定来源；npm registry 包未发布，真实线上 dshmarket Apply 仍需在上游目录生效后用市场管理的旧安装独立验收。

本仓库提供 [`docs/RELEASE_CHECKLIST_0.4.0.md`](RELEASE_CHECKLIST_0.4.0.md) 与 `npm run release:pack` 来生成和核对发布物。

## 为什么热更新不会丢失配方与产品

数据边界在 0.4.0 中确立并在 0.5.0/0.5.1 保持如下（0.5.0 引入、0.5.1 修复稳定的运行控制台另用 `ui-runs.json` 记录少量 runId，见 `docs/RUN_CONSOLE.md`）：

| 数据 | 位置 | 更新/回滚是否触碰 |
|---|---|---|
| 已完成/草稿工作流配方与模板 | 用户工作区 `.generic-workflow/workflows/` | 否；本插件更新路径只读 |
| 运行状态、快照、日志、中间产物 | 用户工作区 `.generic-workflow/runs/<runId>/` | 否 |
| 自定义发布的产品 | 用户配置的工作区相对根目录（默认关闭，可配置如 `deliveries/…`） | 否 |
| 会话内开关偏好 | `$DSH_HOME/generic-workflow/chat-mode.json` | 不属于安装包；热更新后由新实例读回并重新关联 live 会话 |
| 插件代码、client、manifest | `$DSH_HOME/profiles/<profile>/node_modules/dsh-generic-workflow`（或链接/官方桌面托管副本） | 这是唯一被 DSH/Market 替换的部分 |
| 插件设置 | profile 的插件 config（由 configEditor 写入） | DSH/Market 正常保留/重载；不属于工作区 |

0.4.0/0.5.0/0.5.1 **没有引入任何启动迁移、清理脚本或安装生命周期脚本**。它们不扫描删除旧运行目录，不重写配方 JSON，不移动已发布文件。0.1–0.3 的配方格式、运行 `schemaVersion:1` 状态、最终文件登记与发布记录读取逻辑保持兼容。

自动测试 `test/chat-mode.test.mjs` 的 “hot update boundary” 用例：用真实引擎创建配方、完成运行并发布产品；记录整个工作区每个文件的 SHA-256；模拟旧插件实例卸载、新实例恢复开关并重新读取配方；核对所有既存配方/运行产物/发布副本逐字节不变，`outputs` 仍能预览发布副本，新版本还能用原配方再次运行并生成独立的新产品。

## 已实测 / 未实测

- **0.4.0 历史 live 实测**：源码以 `link:E:\Work\dsh-generic-workflow` 挂载；通过 DSH 的 `plugin_manager set_plugin(enabled:true)` 重新组合后 Host 版本显示 `0.4.0`；Client HMR 注册的 `conversation.input.left` 槽 occupant `generic-workflow-run-completed` 活跃。用临时合法配方真实显示开关；“新会话”中实际点击开→关，`chat-mode.json` 相应写入/清空；开启状态下再次重新组合插件，界面和持久状态仍保持开启；删除临时配方后开关自动消失。该旧开关/系统提示注入在 0.5.0 入口已不再启用，被输入框上方的运行/取消控制台取代。
- **0.5.0 live 观察**：在中文 DSH Desktop 实际看到 `conversation.input.dock` 的 `generic-workflow-run-dock` 渲染并读取到已完成配方；当时没有在同一应用点击运行。随后独立测试会话暴露了 `maxDepth:0` 的真实启动阻断，0.5.1 修复后完成下列 live 验收。
- **0.5.1 live 验收**：独立测试会话中，真实模型隔离子会话完成 4/4 步、100%，完成 toast 与产品 `digest.md` 可见；主智能体回合运行期间再次运行，主回合与隔离子会话实际重叠并独立完成，主会话模型消息中没有工作流提示、子代理输出或产品正文。验证后测试会话、工作区与持久索引均已清理。取消按钮、输入校验、若干错误分支与真实线上 dshmarket Apply/回滚仍未逐项真机点击，继续由 72 项离线测试及源码核对覆盖。
- **已用同形 fake HTTP 响应自动测试**：capability 发现、状态检查、只发送包名的 POST、轮询、热/重启/版本不一致/失败/取消/回滚超时/临时断连、回滚成功与拒绝、非受信端点拒绝、无凭据头。
- **未能在真实 dshmarket 上执行线上 Apply**：当前 desktop profile 的市场未被安装；GitHub Release/浮动资产与上游目录条目已上线/合并，但 npm 包未发布，实际市场端到端仍需在安装了可用 dshmarket 的环境、对市场管理的旧安装验收；这里不把 fake 测试或本地 link 重载写成已在线市场更新。
- 本机 GitHub API 经 PowerShell/内置 TLS 的证书链可能失败（0.3.0 实测为 `UNABLE_TO_VERIFY_LEAF_SIGNATURE`）；页面会保留原有可操作错误，不降级为不安全下载。Node `npm` 可访问 npm registry 不代表能发布：`npm whoami` 为 `ENEEDAUTH`，没有发布凭据。

# Generic Workflow 0.3.0 发布清单（历史快照）

> 本文件是 0.3.0 发布前的历史清单，不代表当前状态。v0.3.0 后来已发布；当前最新正式版为 v0.5.0，见仓库根目录 `MAINTENANCE_HANDOFF.md`。

状态：**本地实现、测试、安装验证与本地提交阶段；未 push、未创建 tag、未发布 Release/npm、未更新 PR 或市场索引。** 按总控要求，先审批并由 WorkBuddy 独立用户测试；只有确认通过后才执行外部步骤。

## 1. 审批门

- [ ] 总控审阅本地 commit、diff、变更摘要与风险边界。
- [ ] WorkBuddy 按下面的验收脚本完成独立用户测试，记录结果。
- [ ] 确认公开仓库、Release 与市场条目仍不含私人配方/业务数据/密钥；示例仅通用 `reading-digest` 与 `command-policy`。

## 2. 版本与提交

- 建议版本：`0.3.0`（`package.json`、`src/config.js` `PLUGIN_VERSION`、locale、README、CHANGELOG 已统一）。
- 本地 commit：本轮最终提交 hash 见交付报告/`git log -1`（不提前写死尚未生成 hash）。
- 预期 tag：`v0.3.0`。
- 兼容范围：`engines.dsh: "^0.3.0-rc.2"`；仅在当前 DSH `0.3.0-rc.2` 上实测。

## 3. 发布前重验（在待发布 commit）

```sh
npm run check
npm test
npm run demo
npm run benchmark
npm pack --dry-run --json
git status --short --branch
```

- 预期测试：57 项全过（原 35 + subagent/config/UI/updater 15 + outputs 发布/受控查看 7）；以实际输出为准。
- 确认 pack 含 `client.js`、`src/native-subagent.js`、`src/config.js`、`src/outputs.js`、`src/updater.js`、`src/ui-server.js`、`scripts/workflow-cli.mjs`、docs、策略示例；不含 `.work/.tmp/runs/approvals/node_modules/*.tgz`。
- 跑完 demo/手动 UI 测试后清理 `examples/**/.generic-workflow/runs`、`approvals`、`test/.tmp`、`bench/.work`。
- 确认桌面 profile 的 `generic-workflow` config 已恢复/决定最终默认：`default: allow`, `dangerousRules:false`, `subagents.enabled:false`, `observe:true`, `budgetWarnTokens:null`, `outputs.enabled:false`（默认根 `.generic-workflow/runs`，模板 `{{runId}}`，策略 `error`）。本轮实测后已恢复该默认/由插件默认补齐 outputs。

## 4. 推送与发布（审批后执行）

1. 确认 `origin` 为目标公开仓库，执行 `git push origin main`；创建并推送 annotated tag `v0.3.0`。
2. 打包并校验资产：

   ```sh
   npm pack
   # 生成 dsh-generic-workflow-0.3.0.tgz；记录 SHA-256
   ```

3. 创建 GitHub Release `v0.3.0`，上传 `dsh-generic-workflow-0.3.0.tgz`，正文取自 `CHANGELOG.md` 的 0.3.0 段，突出：默认关闭的有界串行 subagent、真实 Plugins 设置页、原生 registry 更新边界、固定 schema 字节成本、升级后检查。**不发布 npm**（当前无登录）。
4. 更新 market/awesome-dsh-plugin 条目（审批后另行 PR）：
   - name `dsh-generic-workflow`，version `0.3.0`，标题/简介中英更新为带“有界 subagent、设置页、原生更新检查”的准确描述；
   - `engines.dsh` `^0.3.0-rc.2`，release/tag 链指向 v0.3.0；若索引要求 npm source，则需先有人完成 npm 发布再切 source，不能伪造 npm 版本；
   - 只使用公开 logo/说明，不含私人配方、截图中的私人会话/工作区名称或本机路径。

## 5. 独立用户验收脚本（WorkBuddy）

1. 在隔离 profile 或授权测试机用 Release/本地目录安装 0.3.0；确认旧配方 `examples/reading-digest` 无需修改即可 `npm run demo` / DSH `list/start/submit`，默认 subagent 关闭。
2. 打开 DSH 左侧“插件”→ 已安装 → Generic Workflow：
   - 见三组设置与版本/更新区，中文/英文可读；
   - 切换危险规则、启用 subagent 并保存；确认 profile 配置持久化，刷新/重载后仍保留，危险提示与展示准确；
   - 把配置恢复默认并确认恢复保存。
3. UI 点“检查更新”：验证 up-to-date / available / 网络失败 / TLS 失败 / 无效 release 的显示，任何失败都不改当前安装；本地 link/file 不出现可点击的假 Apply。
4. 若要测真实 registry Apply：只能由总控在测试 registry/测试 profile 安排，核验成功热重载或失败自动恢复；本轮未执行。
5. 用 DSH Host 工具调用一个显式 `subagents.maxCount=2` 的单步测试配方，确认真实 provider 可用时只回传结构化 JSON、主上下文没有 child transcript；若 provider 不可用，应看到明确错误而非假成功。同时核对 `inspect`/`state.usage.subagents` 是 measured 或 unavailable。
6. CLI 回归：`list/lint/help/start/submit/status/inspect/retry`，策略 `ask` 交互 `y/a/N`，显式 `--session` 才复用记忆。含 subagent 的配方在 CLI 应明确 `SUBAGENTS_UNAVAILABLE`。
7. 原 0.2.0 安全检查仍通过：路径越界、并发锁、截断、旧 state、审批哈希无明文。
8. 追加产物验收：完成一次带 `final:false` 中间件的工作流，工具 `outputs` 与 UI“已完成文件”都只列真实最终文件，显示字节/时间/发布位置；预览有界且对 secret 脱敏，`../state.json` 等被拒绝；空工作区有明确空态。开启自定义发布（如 root `deliveries`、template `{{workflow}}/{{date}}/{{runId}}`）保存并完成一次运行，确认只在完成后复制最终文件、发布副本脱敏、原运行文件保留；分别验证重名 `error` 失败后可 retry、`version` 生成 `-2`、`replace` 保留无关文件。用符号链接父目录验证 `PATH_ESCAPE` 且工作区外无写入。

## 6. 回滚

- 未推送前：无需外部回滚；保留旧 commit `5568a99` 作为 v0.2.0 基线。
- 推送后但用户未升级：撤销 Release/tag 或发布修正版，不修改已发布 tarball。
- registry 原生更新失败时由 DSH `pluginManager.updateBundle` 自动恢复旧版本；若需人工回滚，优先用 DSH 插件页安装已知良好版本，保留 profile 数据备份，不手改运行中插件文件。
- 本地 UI 设置回滚：设置页恢复默认并保存，或由用户在 profile 中移除该插件 config；不要由插件脚本自行改 profile 文件。
- 发布产物回滚：`error`/`version` 失败不会覆盖已有资料；`replace` 会按用户选择覆盖同名生成文件，需在发布前备份重要目录。发布副本可在插件关闭后继续作为普通工作区文件保留；不要在回滚时删除用户目录中无关文件。

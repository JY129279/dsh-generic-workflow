/**
 * Generic Workflow browser half.
 *
 * Plain window.__ModuleLoader__ factory, matching installed DSH 0.4.x Client
 * plugins. It registers one page in `plugins.bundle.config` keyed by this
 * bundle's package name and talks only to the plugin's authenticated Host API.
 * React comes from the host module table; no external module is imported.
 */
window.__ModuleLoader__.load({
  id: 'dsh-generic-workflow',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useRef, useState } = React
    const NS = 'genericWorkflow'
    const API = '/api/generic-workflow/ui'
    const PACKAGE = 'dsh-generic-workflow'
    const MARKET_API = '/dsh-market/api/v1'
    const MARKET_SCHEMA = 'dsh-market/update-api/v1'

    const zh = {
      title: 'Generic Workflow 设置',
      subtitle: '本地工作流护栏、模型观测与更新。只有点击保存才会写入 DSH profile。',
      loading: '正在读取当前配置…',
      loadFailed: '读取配置失败',
      retry: '重试',
      save: '保存设置',
      saving: '保存中…',
      reset: '放弃修改',
      dirty: '有未保存的修改',
      saved: '已保存到 DSH profile。若普通配置字段触发插件重启，页面恢复后新值继续生效。',
      saveFailed: '保存失败',
      configUnavailable: '当前 profile 没有可用的 configEditor，无法从界面保存。',
      commandTitle: '命令护栏',
      commandDesc: '只约束配方直接 spawn 的命令，是可信配方的误操作护栏，不是沙箱；无法阻止脚本内部行为。',
      commandDefault: '默认策略',
      commandDefaultDesc: '用于没有声明自己的 commandPolicy 的旧配方或未显式选择默认值的调用；默认 ask，需人工批准。配方显式写 allow 才直接放行；匹配规则和显式步骤 policy 仍按 deny > ask > allow 生效。',
      allow: 'allow · 直接允许',
      ask: 'ask · 需人工批准',
      deny: 'deny · 默认拒绝',
      dangerousToggle: '启用内置危险命令规则',
      dangerousDesc: '默认关闭以兼容旧配方。开启后会拒绝匹配以下字面模式的直接调用（即使配方写 allow）。',
      dangerousList: 'shutdown / diskpart / format / mkfs / fsck；rm、rmdir、del、erase、rd 带 -rf、--force、--recursive、/s、/q；powershell / cmd 中出现 remove-item、format、clear-disk 等字样。',
      askHint: '默认及未获批准的 ask 都不会自动执行：普通 DSH 工具调用没有交互审批界面，会安全失败且绝不 spawn；输入框上方的“运行”按钮会在命令执行前显示完整调用，由你批准一次或拒绝。也可用随包 CLI 审批，或只对完全可信的配方显式放宽。',
      subagentTitle: '有界 subagent',
      subagentDesc: '默认关闭，不影响旧配方。只有配方显式包含 subagents 限制和 subagent 步骤时才可使用；主 agent 仍恰好一个。',
      subagentEnabled: '启用有界 subagent',
      subagentEnabledDesc: '通过 DSH 原生 spawn 子代理执行独立小任务，只回传符合 outputSchema 的短 JSON；不继承主对话，不向主上下文发送完成通知。',
      maxCount: '每次运行最大调用数（1–4）',
      maxCountDesc: '限制实际启动次数，包含失败尝试与 retry；达到上限后重试会被拒绝。',
      maxConcurrency: '最大并发（1–2）',
      maxConcurrencyDesc: 'MVP 严格串行执行，实际同时只运行 1 个；该值作为上限保留并参与 min(配方, 插件) 计算。',
      serialHint: '真实边界：subagent 仅能在 DSH Host 工具调用里运行；独立 CLI 没有原生回调，会明确失败。',
      usageTitle: '用量观测与预算提醒',
      usageObserve: '读取 provider usage 观测',
      usageObserveDesc: 'start 暂停时取 DSH tokenUsage baseline，submit 时记录会话区间差值；可能包含同会话其他模型调用，不是精确账单。',
      usageBudget: '提醒阈值（tokens，留空关闭）',
      usageBudgetDesc: '仅当已报告的 agentUsage 总量超过阈值时在 status 显示提醒；不拦截、不估算、不产生费用。',
      updateTitle: '版本与更新',
      installed: '当前安装',
      source: '安装来源',
      nativeMode: '原生更新能力',
      localOnly: '本地 / 非 registry 安装',
      registry: 'registry（支持原生更新）',
      git: 'Git 固定提交（由 DSH 插件页更新）',
      none: '无（只支持检查，不自动改写本地副本）',
      check: '检查更新',
      checking: '正在查询 GitHub Release…',
      apply: '应用更新（DSH 原生）',
      applying: 'DSH 正在更新并热重载…',
      upToDate: '已是最新可用稳定版本。',
      available: '发现新版本',
      releaseNotes: '发布说明',
      applyReason: '本页不应用此更新的原因',
      applyDone: '更新完成',
      applyReconnect: '已触发 DSH 原生更新，插件可能正在热重载。页面恢复后请再次检查版本；若失败 DSH 会恢复旧版本。',
      versionInvalid: '当前版本信息不可用。',
      validationCount: 'maxCount 必须是 1 到 4 的整数。',
      validationConcurrency: 'maxConcurrency 必须是 1 到 2 的整数。',
      validationBudget: '预算提醒阈值必须是正整数，或留空关闭。',
      checkingStatus: '尚未检查',
      lastChecked: '上次检查',
      checkFailed: '检查更新失败，当前安装未改变。',
      outputsTitle: '产物存放与发布',
      outputsEnabled: '完成后发布最终文件到自定义位置',
      outputsEnabledDesc: '默认关闭，保持旧行为。开启后仅在工作流 completed 时复制 render/write 最终文件（可用 final:false 排除中间文件）；运行目录中的状态文件保留。',
      outputsRoot: '产物根目录（相对工作区）',
      outputsTemplate: '目录命名模板',
      outputsTemplateDesc: '支持 {{workflow}}、{{runId}}、{{date}}、{{time}}（UTC）；实际目录为“根目录/渲染结果”。默认 .generic-workflow/runs + {{runId}} 等于原运行目录，不复制。',
      outputsOverwrite: '重名覆盖策略',
      overwriteError: 'error · 已存在则失败',
      overwriteReplace: 'replace · 覆盖同目录同名生成文件',
      overwriteVersion: 'version · 自动追加 -2、-3…',
      outputsHint: '根目录只能是工作区相对路径，拒绝绝对路径、../ 和符号链接越界；自定义位置不能在 .generic-workflow 内。发布副本会对声明的 secret 与常见凭证形状脱敏；原运行目录中的文件保持原行为。',
      validationOutputsRoot: '产物根目录必须是非空的相对路径，且不能包含 ..、绝对路径或位于 .generic-workflow 内（默认旧位置除外）。',
      validationOutputsTemplate: '命名模板必须是非空相对路径，只能使用 {{workflow}}、{{runId}}、{{date}}、{{time}}。',
      filesTitle: '已完成文件',
      filesDesc: '查看已登记工作区中已完成工作流的最终文件。只在完成并提交后出现；预览有界且已脱敏，不会把整个大文件灌入上下文。',
      filesWorkspace: '工作区',
      filesRefresh: '刷新',
      filesLoading: '正在读取已完成文件…',
      filesEmpty: '该工作区还没有已完成的工作流输出。完成一次工作流并提交后，这里会列出最终文件和发布位置。',
      filesError: '读取已完成文件失败',
      filesNoneSelected: '从左侧选择最终文件以查看有界预览。',
      filesPreview: '预览',
      filesPreviewing: '正在读取预览…',
      filesRefreshFirst: '刷新列表',
      filesMissing: '源文件已不在磁盘',
      filesPublishedMissing: '发布副本缺失',
      filesPublished: '发布位置',
      filesDefault: '默认运行目录（未复制）',
      filesTruncated: '预览已按字节上限截断；完整内容保留在上面显示的受控路径。',
      filesGenerated: '生成时间',
      filesSize: '大小',
      runBrand: '工作流',
      runSelect: '选择已完成的工作流',
      runReady: '个已完成',
      runHoverHint: '悬停查看输入与步骤',
      runShowDetails: '展开工作流详情',
      runHideDetails: '收起工作流详情',
      runStart: '运行',
      runStartingShort: '启动中',
      runRunningShort: '运行中',
      runAgain: '再次运行',
      runRetry: '重新运行',
      runHintIdle: '点击“运行”立即运行所选工作流；悬停可查看输入和步骤。',
      runStarting: '正在启动并执行本地步骤…',
      runSteps: '步',
      runCompleted: '完成',
      runFailed: '失败',
      runWaitingModel: '智能体待命',
      runStepRunning: '进行中',
      runStepAwaiting: '智能体待命',
      runStepCompleted: '已完成',
      runStepFailed: '失败',
      runStepPending: '等待',
      runInputsTitle: '运行参数',
      runStepsTitle: '步骤进度',
      runNoInputs: '此工作流无需输入，点击“运行”即可。',
      runRequired: '必填',
      runOptional: '可选',
      runDefault: '默认',
      runUseDefault: '留空使用默认值',
      runSecretPlaceholder: '输入敏感值（不会回显）',
      runRequiredMissing: '请先填写必填参数：',
      runInvalidInput: '输入格式不正确：',
      runStartFailed: '启动失败',
      runPollWarning: '进度读取暂时失败，将自动重试。',
      runDescFallback: '（无描述）',
      runOutputs: '最终产物',
      runPublished: '已发布到',
      runDefaultDir: '保存在运行目录',
      runNoOutputs: '尚未登记最终文件',
      runToastDone: '已完成',
      runToastFailed: '运行失败',
      runDismiss: '关闭提示',
      runIsolationHint: '独立智能体执行 · 不改动当前对话上下文',
      runCancel: '取消',
      runCancelling: '取消中…',
      runCancelled: '已取消',
      runStepCancelled: '已取消',
      runCancelHint: '取消当前工作流运行；不会影响主智能体或主对话。',
      runToastCancelled: '已取消',
      runConsoleHint: '已完成工作流运行控制台：选择配方并填好必填项，再点“运行”；鼠标悬停可查看输入和步骤说明。',
      runSessionToggle: '在当前对话启用 Generic Workflow',
      runSessionOn: '本对话已启用',
      runSessionOff: '本对话未启用',
      runSessionToggleHint: '只影响当前对话：关闭后模型工具与运行控制台不可用；已创建的配方、运行产物和正在进行的运行不会被删除。',
      runSessionNoWorkflows: '已启用 · 暂无已完成工作流',
      runSessionOffHint: '插件已在此对话关闭；打开开关后可使用工作流。',
      runSessionSaving: '切换中…',
      runSessionFailed: '切换失败',
      runSessionRunningLocked: '运行中不能关闭；请先完成或取消本次运行。',
      runSelectHint: '点击切换已完成配方。运行时不能切换。',
      runProgressHint: '进度来自真实运行状态；鼠标悬停可查看输入与每一步明细。',
      runRunHintIdle: '点击立即运行所选工作流：先执行本地步骤，需要模型时由独立智能体待命完成。不会改动当前主对话或上下文。',
      runRunHintAgain: '再次运行会创建一个新 run，不覆盖旧配方和旧产品。',
      runRunHintDisabled: '当前工作流正在运行；如需停止请点“取消”。',
      runCancelHintActive: '只取消当前工作流自己的启动或隔离子智能体；等待中的命令批准按拒绝处理，不会在取消后执行。不会取消主智能体，也不会改动主对话或草稿。',
      runCancelHintIdle: '当前没有可取消的运行；只有启动中或运行中可用。',
      runApprovalWaiting: '等待批准',
      runApprovalTitle: '需要你的批准',
      runApprovalStep: '步骤',
      runApprovalReason: '触发原因',
      runApprovalFullCommand: '即将直接执行（不经过 shell）；逐项转义显示完整 argv',
      runApprovalOnce: '批准一次',
      runApprovalReject: '拒绝',
      runApprovalActing: '正在提交决定…',
      runApprovalScope: '仅批准这一次运行中的这一条命令；不会修改配方、默认策略，也不会记住批准。',
      runApprovalSecretNote: '已声明的 secret 会脱敏显示；请在批准前核对完整调用。',
      runApprovalFailed: '提交审批决定失败',
      runApprovalHint: '这是默认 ask 的正常人工审批：命令尚未运行。核对命令后选择“批准一次”或“拒绝”。',
      runRunHintAwaitingApproval: '这条命令正在等待你的批准，当前不会执行。请在下方审批区选择批准一次或拒绝。',
      runDetailsHint: '固定或收起说明面板；聚焦输入框时会自动保持展开。',
      runFieldHintRequired: '使用提示：必填，请输入后点“运行”；留空不会启动。',
      runFieldHintOptional: '使用提示：可选，留空会省略或使用配方默认值。',
      runFieldHintSecret: '使用提示：敏感值只用于本次运行，不会回显在界面提示、进度或 toast 中。',
      runAttempts: '尝试次数',
      runDuration: '耗时',
      runOutputsHint: '最终产品来自本次运行登记的文件；发布位置由配方或插件设置决定。',
      saveHint: '把当前草稿保存到 DSH profile；没有修改或校验未通过时不可保存。',
      resetHint: '放弃未保存的修改，恢复为已加载的配置。',
      checkHint: '查询公开 GitHub Release 与插件市场的版本信息；只检查，不会自动安装或修改当前安装。',
      nativeApplyHint: '仅对 DSH 原生 registry 安装可用：由 DSH 校验、安装、热重载并在失败时恢复旧版本。',
      marketApplyHint: '由 dshmarket 公开更新 API 校验、安装并热重载；本页只发送包名，不自行下载或覆盖运行中代码。',
      rollbackHint: '仅在插件市场声明该操作可回滚时可用；由市场恢复上一版本，不会触碰工作区配方或产品。',
      refreshOutputsHint: '重新读取所选工作区已完成工作流的最终文件元数据。',
      previewFileHint: '查看该最终文件的有界脱敏预览；只在完成并登记的文件中读取。',
      marketTitle: '插件市场热更新',
      marketProbing: '正在探测插件市场…',
      marketUnavailable: '当前未启用提供更新 API 的 dshmarket，或本安装不在其管理范围内；仍可使用上面的 DSH 原生更新。',
      marketUpToDate: '插件市场报告已是最新版本。',
      marketAvailable: '插件市场发现可用更新',
      marketCheckFailed: '插件市场检查失败',
      marketApply: '通过插件市场热更新',
      marketApplying: '插件市场正在更新并热重载…',
      marketStartFailed: '启动插件市场更新失败，当前安装未被该操作更改。',
      marketTimeout: '等待插件市场更新结果超时；市场可能仍在后台安装，请刷新页面后重新检查版本。',
      rollback: '回滚此次更新',
      rollingBack: '正在回滚…',
    }
    const en = {
      title: 'Generic Workflow settings',
      subtitle: 'Local workflow guardrails, model observation and updates. Nothing is written to the DSH profile until you click Save.',
      loading: 'Loading current configuration…',
      loadFailed: 'Could not load configuration',
      retry: 'Retry',
      save: 'Save settings',
      saving: 'Saving…',
      reset: 'Discard changes',
      dirty: 'Unsaved changes',
      saved: 'Saved to the DSH profile. If ordinary config fields restart the plugin entry, the new values apply when it comes back.',
      saveFailed: 'Save failed',
      configUnavailable: 'This profile has no usable configEditor, so the page cannot save.',
      commandTitle: 'Command guardrails',
      commandDesc: 'These guard only direct recipe spawn calls. They are mistake guardrails for trusted recipes, not a sandbox, and cannot constrain code inside a script.',
      commandDefault: 'Default policy',
      commandDefaultDesc: 'Used for legacy recipes without their own commandPolicy or calls without an explicit default. Defaults to ask (human approval). A recipe must explicitly opt into allow; matching rules and explicit step policies still resolve by deny > ask > allow.',
      allow: 'allow · run directly',
      ask: 'ask · require human approval',
      deny: 'deny · block by default',
      dangerousToggle: 'Enable built-in dangerous-command rules',
      dangerousDesc: 'Off by default for compatibility with existing recipes. When on, these literal guardrails deny matching direct invocations even if a recipe says allow.',
      dangerousList: 'shutdown / diskpart / format / mkfs / fsck; rm, rmdir, del, erase or rd with -rf, --force, --recursive, /s or /q; powershell/cmd arguments containing remove-item, format, clear-disk and similar text.',
      askHint: 'Default and unapproved ask commands never run automatically: normal DSH tool calls have no interactive approval UI, so they fail closed and never spawn. The Run button above the composer shows the full invocation before execution and lets you approve once or reject it. You can also approve in the bundled CLI, or explicitly relax only a fully trusted recipe.',
      subagentTitle: 'Bounded subagents',
      subagentDesc: 'Off by default; existing recipes are unchanged. Usable only when a recipe explicitly declares both subagents limits and subagent steps. The main agent stays exactly one.',
      subagentEnabled: 'Enable bounded subagents',
      subagentEnabledDesc: 'Uses the native DSH spawn child for a small independent task and returns only short JSON matching outputSchema. It does not inherit the main conversation and sends no parent completion notice.',
      maxCount: 'Maximum invocations per run (1–4)',
      maxCountDesc: 'Limits actual starts, including failed attempts and retries. Once exhausted, retries are refused.',
      maxConcurrency: 'Maximum concurrency (1–2)',
      maxConcurrencyDesc: 'The MVP runs subagent steps strictly serially, so one is active at a time; this value is retained as a cap in min(recipe, plugin).',
      serialHint: 'Real boundary: subagents run only inside a DSH Host tool call. The standalone CLI has no native callback and fails explicitly.',
      usageTitle: 'Usage observation and budget reminder',
      usageObserve: 'Read provider usage observation',
      usageObserveDesc: 'Captures the DSH tokenUsage baseline at the start pause and records the session interval delta at submit. Other calls in the same session may be included; this is not exact billing.',
      usageBudget: 'Reminder threshold (tokens, blank = off)',
      usageBudgetDesc: 'If reported agentUsage exceeds this threshold, status shows a notice. It never blocks, estimates or bills.',
      updateTitle: 'Version and updates',
      installed: 'Installed',
      source: 'Source',
      nativeMode: 'Native update capability',
      localOnly: 'Local / non-registry install',
      registry: 'registry (native update supported)',
      git: 'Git-pinned (update from DSH Plugins page)',
      none: 'None (check only; local copies are never self-modified)',
      check: 'Check for updates',
      checking: 'Querying the GitHub Release feed…',
      apply: 'Apply update (DSH native)',
      applying: 'DSH is updating and hot reloading…',
      upToDate: 'The latest stable release is already installed.',
      available: 'New version available',
      releaseNotes: 'Release notes',
      applyReason: 'Why this page will not apply it',
      applyDone: 'Update finished',
      applyReconnect: 'Native DSH update was triggered and the bundle may be hot reloading. Check the version again after the page recovers; DSH restores the old version on failure.',
      versionInvalid: 'Current version information is unavailable.',
      validationCount: 'maxCount must be an integer from 1 to 4.',
      validationConcurrency: 'maxConcurrency must be an integer from 1 to 2.',
      validationBudget: 'The budget threshold must be a positive integer, or blank to disable.',
      checkingStatus: 'Not checked yet',
      lastChecked: 'Last checked',
      checkFailed: 'Update check failed; the current installation was not changed.',
      outputsTitle: 'Output location and publishing',
      outputsEnabled: 'Publish final files to a custom location after completion',
      outputsEnabledDesc: 'Off by default for backward compatibility. When on, only a completed run copies its final render/write files (mark intermediate files final:false); run state stays in the run directory.',
      outputsRoot: 'Output root (workspace-relative)',
      outputsTemplate: 'Directory naming template',
      outputsTemplateDesc: 'Supports {{workflow}}, {{runId}}, {{date}}, {{time}} (UTC). The destination is root/rendered-template. The default .generic-workflow/runs + {{runId}} is the existing run directory, so no copy is made.',
      outputsOverwrite: 'Collision policy',
      overwriteError: 'error · fail if the directory exists',
      overwriteReplace: 'replace · overwrite same-named generated files',
      overwriteVersion: 'version · append -2, -3, …',
      outputsHint: 'The root must be workspace-relative; absolute paths, ../ and symlink escapes are rejected. A custom root cannot be inside .generic-workflow. Published copies are redacted for declared secrets and common credential shapes; original run artifacts keep their existing behavior.',
      validationOutputsRoot: 'Output root must be a non-empty relative path without .., absolute prefixes, or a custom location inside .generic-workflow.',
      validationOutputsTemplate: 'Naming template must be a non-empty relative path using only {{workflow}}, {{runId}}, {{date}}, {{time}}.',
      filesTitle: 'Completed files',
      filesDesc: 'Final files from completed workflows in a registered workspace. They appear only after completion and submit; previews are bounded and redacted instead of loading whole large files into context.',
      filesWorkspace: 'Workspace',
      filesRefresh: 'Refresh',
      filesLoading: 'Loading completed files…',
      filesEmpty: 'This workspace has no completed workflow outputs yet. Finish a workflow and submit its answer; final files and publish locations will appear here.',
      filesError: 'Could not load completed files',
      filesNoneSelected: 'Choose a final file on the left to view a bounded preview.',
      filesPreview: 'Preview',
      filesPreviewing: 'Loading preview…',
      filesRefreshFirst: 'Refresh list',
      filesMissing: 'Source file is missing on disk',
      filesPublishedMissing: 'Published copy missing',
      filesPublished: 'Published at',
      filesDefault: 'Default run directory (not copied)',
      filesTruncated: 'The preview was truncated at the byte limit; the full content stays at the controlled path shown above.',
      filesGenerated: 'Generated',
      filesSize: 'Size',
      runBrand: 'Workflows',
      runSelect: 'Choose a finished workflow',
      runReady: 'finished',
      runHoverHint: 'Hover for inputs and steps',
      runShowDetails: 'Show workflow details',
      runHideDetails: 'Hide workflow details',
      runStart: 'Run',
      runStartingShort: 'Starting',
      runRunningShort: 'Running',
      runAgain: 'Run again',
      runRetry: 'Run again',
      runHintIdle: 'Click Run to start the selected workflow now; hover for inputs and steps.',
      runStarting: 'Starting and running local steps…',
      runSteps: 'steps',
      runCompleted: 'Done',
      runFailed: 'Failed',
      runWaitingModel: 'standby agent',
      runStepRunning: 'running',
      runStepAwaiting: 'standby agent',
      runStepCompleted: 'done',
      runStepFailed: 'failed',
      runStepPending: 'pending',
      runInputsTitle: 'Inputs',
      runStepsTitle: 'Steps',
      runNoInputs: 'No inputs required. Click Run to start.',
      runRequired: 'required',
      runOptional: 'optional',
      runDefault: 'default',
      runUseDefault: 'Blank uses the default',
      runSecretPlaceholder: 'Enter secret value (masked)',
      runRequiredMissing: 'Fill in required inputs first: ',
      runInvalidInput: 'Invalid input value: ',
      runStartFailed: 'Could not start',
      runPollWarning: 'Progress refresh failed temporarily; retrying automatically.',
      runDescFallback: '(No description)',
      runOutputs: 'Final outputs',
      runPublished: 'published at',
      runDefaultDir: 'saved in the run directory',
      runNoOutputs: 'No final files registered yet',
      runToastDone: 'completed',
      runToastFailed: 'run failed',
      runDismiss: 'Dismiss notice',
      runIsolationHint: 'Isolated agent · current conversation context stays untouched',
      runCancel: 'Cancel',
      runCancelling: 'Cancelling…',
      runCancelled: 'cancelled',
      runStepCancelled: 'cancelled',
      runCancelHint: 'Cancel this workflow run without affecting the main agent or conversation.',
      runToastCancelled: 'cancelled',
      runConsoleHint: 'Run console for finished workflows: choose a recipe, fill required inputs, then click Run. Hover for input and step help.',
      runSessionToggle: 'Enable Generic Workflow in this conversation',
      runSessionOn: 'Enabled in this conversation',
      runSessionOff: 'Off in this conversation',
      runSessionToggleHint: 'Affects only this conversation: when off, the model tool and run console are unavailable. Existing recipes, run outputs and an active run are not deleted.',
      runSessionNoWorkflows: 'Enabled · no finished workflows yet',
      runSessionOffHint: 'The plugin is off for this conversation. Turn it on to use workflows.',
      runSessionSaving: 'Switching…',
      runSessionFailed: 'Switch failed',
      runSessionRunningLocked: 'Turn off after the current run finishes or is cancelled.',
      runSelectHint: 'Click to switch between finished recipes. Switching is disabled while a run is active.',
      runProgressHint: 'Progress comes from real run state. Hover for inputs and per-step details.',
      runRunHintIdle: 'Click to run the selected workflow now: local steps start first and an isolated standby agent handles the model step. The current conversation and context stay untouched.',
      runRunHintAgain: 'Running again creates a new run and never overwrites old recipes or products.',
      runRunHintDisabled: 'This workflow is running. Click Cancel to stop it.',
      runCancelHintActive: 'Cancels only this workflow launch or its isolated agent; a pending command approval becomes a rejection and never runs afterward. The main agent, conversation and draft stay untouched.',
      runCancelHintIdle: 'Nothing to cancel. Available only while starting or running.',
      runApprovalWaiting: 'Awaiting approval',
      runApprovalTitle: 'Your approval is required',
      runApprovalStep: 'Step',
      runApprovalReason: 'Policy reason',
      runApprovalFullCommand: 'Direct execution, without a shell; escaped argv shows the complete invocation',
      runApprovalOnce: 'Approve once',
      runApprovalReject: 'Reject',
      runApprovalActing: 'Submitting your decision…',
      runApprovalScope: 'Approves only this command in this run. It does not change the recipe or default policy and is not remembered.',
      runApprovalSecretNote: 'Declared secrets are redacted. Review the complete invocation before approving.',
      runApprovalFailed: 'Could not submit the approval decision',
      runApprovalHint: 'This is the normal human approval step for ask: the command has not run. Review it, then choose Approve once or Reject.',
      runRunHintAwaitingApproval: 'This command is waiting for your approval and will not run yet. Use Approve once or Reject in the approval area below.',
      runDetailsHint: 'Pin or collapse the details panel. Focusing an input keeps it open.',
      runFieldHintRequired: 'Usage: required. Enter a value before clicking Run; leaving it blank will not start.',
      runFieldHintOptional: 'Usage: optional. Leave blank to omit it or use the recipe default.',
      runFieldHintSecret: 'Usage: sensitive value used only for this run; never echoed in hints, progress or toasts.',
      runAttempts: 'attempts',
      runDuration: 'duration',
      runOutputsHint: 'Final products come from files registered by this run; the publish location is set by the recipe or plugin settings.',
      saveHint: 'Save the current draft to the DSH profile. Disabled when unchanged or invalid.',
      resetHint: 'Discard unsaved edits and restore the loaded configuration.',
      checkHint: 'Query public GitHub Release and Plugin Market version information. Check only; nothing is installed or changed automatically.',
      nativeApplyHint: 'Available only for a native DSH registry install. DSH verifies, installs, hot reloads and restores the old version on failure.',
      marketApplyHint: 'dshmarket verifies, installs and hot reloads through its public update API. This page sends only the package name and never downloads or overwrites running code.',
      rollbackHint: 'Available only when the market reports this operation can roll back. The market restores the prior version without touching workspace recipes or products.',
      refreshOutputsHint: 'Reload final-file metadata for completed workflows in the selected workspace.',
      previewFileHint: 'View a bounded redacted preview of this registered final file.',
      marketTitle: 'Plugin Market hot updates',
      marketProbing: 'Probing the plugin market…',
      marketUnavailable: 'No dshmarket with the update API is active, or this install is outside its management. DSH native updates above remain available.',
      marketUpToDate: 'The plugin market reports the latest version.',
      marketAvailable: 'The plugin market found an update',
      marketCheckFailed: 'Plugin market check failed',
      marketApply: 'Hot update through Plugin Market',
      marketApplying: 'Plugin Market is updating and hot reloading…',
      marketStartFailed: 'Could not start the Plugin Market update; that operation did not change this installation.',
      marketTimeout: 'Timed out waiting for the market operation; it may still be installing in the background. Refresh and check versions again.',
      rollback: 'Roll back this update',
      rollingBack: 'Rolling back…',
    }

    const C = {
      primary: 'var(--dsw-alias-label-primary)',
      secondary: 'var(--dsw-alias-label-secondary)',
      tertiary: 'var(--dsw-alias-label-tertiary)',
      border: 'var(--dsw-alias-border-l1)',
      borderStrong: 'var(--dsw-alias-border-l2)',
      surface: 'var(--dsw-alias-bg-layer-1)',
      inset: 'var(--dsw-alias-bg-layer-2)',
      brand: 'var(--dsw-alias-brand-primary)',
      error: 'var(--dsw-alias-state-error-primary)',
      success: 'var(--dsw-alias-state-success-primary)',
      warn: 'var(--dsw-alias-state-warn-primary)',
    }
    const styles = {
      root: { color: C.primary, display: 'grid', gap: 14, width: '100%', maxWidth: 820, fontSize: 13, lineHeight: 1.5 },
      subtitle: { color: C.secondary, margin: 0 },
      card: { border: `1px solid ${C.border}`, background: C.surface, borderRadius: 12, padding: '16px 18px', display: 'grid', gap: 12 },
      sectionTitle: { fontSize: 15, fontWeight: 650, margin: 0, color: C.primary },
      sectionDesc: { color: C.secondary, margin: 0 },
      row: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', alignItems: 'center', gap: 16 },
      rowStack: { display: 'grid', gap: 6 },
      label: { fontWeight: 600, color: C.primary },
      desc: { color: C.secondary, fontSize: 12 },
      hint: { color: C.tertiary, fontSize: 12, background: C.inset, border: `1px solid ${C.border}`, borderRadius: 8, padding: '8px 10px' },
      switch: { width: 18, height: 18, accentColor: C.brand, cursor: 'pointer' },
      select: { background: C.inset, color: C.primary, border: `1px solid ${C.borderStrong}`, borderRadius: 8, padding: '7px 10px', minWidth: 220, font: 'inherit' },
      input: { background: C.inset, color: C.primary, border: `1px solid ${C.borderStrong}`, borderRadius: 8, padding: '6px 9px', width: 110, font: 'inherit' },
      actions: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10 },
      button: { border: `1px solid ${C.borderStrong}`, background: C.surface, color: C.primary, borderRadius: 8, padding: '7px 13px', font: 'inherit', fontWeight: 600, cursor: 'pointer' },
      // Use a themed inset surface + accent text/border: brand fills are light in
      // several DSH themes, so filled buttons can lose contrast with surface text.
      primaryButton: { border: `1px solid ${C.brand}`, background: C.inset, color: C.brand, borderRadius: 8, padding: '7px 13px', font: 'inherit', fontWeight: 600, cursor: 'pointer' },
      disabled: { opacity: 0.5, cursor: 'not-allowed' },
      notice: { borderRadius: 8, padding: '9px 11px', border: `1px solid ${C.border}`, background: C.inset, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' },
      error: { color: C.error },
      success: { color: C.success },
      warn: { color: C.warn },
      pre: { margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', font: 'inherit', color: C.secondary, maxHeight: 220, overflow: 'auto' },
      meta: { display: 'grid', gridTemplateColumns: 'max-content minmax(0, 1fr)', columnGap: 14, rowGap: 5 },
      code: { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: 12, color: C.secondary, overflowWrap: 'anywhere' },
      badge: { display: 'inline-flex', alignItems: 'center', borderRadius: 999, padding: '1px 9px', border: `1px solid ${C.border}`, color: C.secondary, fontSize: 12 },
      runRoot: {
        boxSizing: 'border-box', flex: 'none', margin: '0 auto', overflow: 'visible', color: C.primary, fontSize: 13, lineHeight: '20px',
        width: 'calc(100% - var(--dsh-composer-side-clearance, 0px) - var(--dsh-composer-side-clearance, 0px) - var(--dsh-composer-dock-inset, 0px) - var(--dsh-composer-dock-inset, 0px) - var(--dsh-composer-dock-inset, 0px) - var(--dsh-composer-dock-inset, 0px))',
        maxWidth: 'calc(var(--dsh-composer-card-max-width, 860px) - var(--dsh-composer-dock-inset, 0px) - var(--dsh-composer-dock-inset, 0px) - var(--dsh-composer-dock-inset, 0px) - var(--dsh-composer-dock-inset, 0px))',
        background: 'var(--dsw-specific-menu, var(--dsw-alias-bg-layer-1))', backdropFilter: 'var(--dsw-menu-backdrop-filter, none)',
        boxShadow: 'var(--dsw-elevation-panel, none)', borderRadius: 'var(--dsw-radius-lg, 14px)', border: `1px solid ${C.border}`,
      },
      runRow: { display: 'flex', alignItems: 'center', gap: 9, minHeight: 36, padding: '5px 10px', boxSizing: 'border-box', minWidth: 0, whiteSpace: 'nowrap' },
      runBrand: { display: 'inline-flex', alignItems: 'center', gap: 6, flex: 'none', fontWeight: 600, color: C.primary },
      runDot: { display: 'inline-block', width: 7, height: 7, borderRadius: '50%', background: C.brand, boxShadow: `0 0 0 3px ${C.inset}` },
      runSession: { display: 'inline-flex', alignItems: 'center', gap: 6, flex: 'none', color: C.secondary, fontSize: 12, cursor: 'pointer', userSelect: 'none' },
      runSessionText: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
      runSelectWrap: { position: 'relative', display: 'inline-flex', alignItems: 'center', minWidth: 0, maxWidth: 230, flex: '0 1 auto' },
      runSelect: { appearance: 'none', WebkitAppearance: 'none', MozAppearance: 'none', background: C.inset, color: C.primary, border: `1px solid ${C.border}`, borderRadius: 999, padding: '3px 24px 3px 10px', font: 'inherit', fontSize: 13, fontWeight: 600, lineHeight: '18px', height: 26, maxWidth: '100%', minWidth: 0, cursor: 'pointer', outline: 'none', textOverflow: 'ellipsis' },
      runChevron: { position: 'absolute', right: 8, top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none', fontSize: 10, color: C.tertiary },
      runCount: { flex: 'none', color: C.tertiary, fontSize: 12 },
      runSpacer: { flex: '1 1 auto', minWidth: 4 },
      runProgress: { display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 8, flex: '1 1 180px', minWidth: 0, overflow: 'hidden' },
      runTrack: { display: 'flex', alignItems: 'stretch', flex: '0 1 140px', minWidth: 60, height: 7, borderRadius: 999, background: C.inset, border: `1px solid ${C.border}`, overflow: 'hidden', boxSizing: 'border-box' },
      runFill: { display: 'block', height: '100%', borderRadius: 999, background: C.brand, transition: 'width 220ms ease, background 160ms ease' },
      runProgressText: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 12, color: C.secondary, fontVariantNumeric: 'tabular-nums' },
      runButtons: { display: 'inline-flex', alignItems: 'center', gap: 6, flex: 'none' },
      runPrimary: { display: 'inline-flex', alignItems: 'center', gap: 4, flex: 'none', boxSizing: 'border-box', height: 26, padding: '3px 11px', borderRadius: 999, border: `1px solid ${C.brand}`, background: C.inset, color: C.brand, font: 'inherit', fontSize: 12, fontWeight: 650, lineHeight: '18px', whiteSpace: 'nowrap', cursor: 'pointer', userSelect: 'none' },
      runPrimaryDisabled: { opacity: 0.55, cursor: 'default' },
      runCancelButton: { display: 'inline-flex', alignItems: 'center', gap: 4, flex: 'none', boxSizing: 'border-box', height: 26, padding: '3px 10px', borderRadius: 999, border: `1px solid ${C.borderStrong}`, background: 'transparent', color: C.error, font: 'inherit', fontSize: 12, fontWeight: 600, lineHeight: '18px', whiteSpace: 'nowrap', cursor: 'pointer', userSelect: 'none' },
      runCancelIdle: { color: C.tertiary, borderColor: C.border, opacity: 0.55, cursor: 'default' },
      runMore: { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flex: 'none', width: 24, height: 24, padding: 0, border: 'none', borderRadius: 999, background: 'transparent', color: C.tertiary, font: 'inherit', fontSize: 11, cursor: 'pointer' },
      runMoreOpen: { color: C.primary, background: C.inset },
      runPanel: { borderTop: `1px solid ${C.border}`, padding: '9px 12px 11px', display: 'flex', flexWrap: 'wrap', gap: 14, alignItems: 'flex-start' },
      runSection: { flex: '1 1 250px', minWidth: 0, display: 'grid', gap: 6, alignContent: 'start' },
      runSectionTitle: { fontSize: 11, fontWeight: 650, color: C.tertiary, letterSpacing: '0.04em' },
      runDesc: { margin: 0, color: C.secondary, fontSize: 12, lineHeight: '18px', overflowWrap: 'anywhere' },
      runInputRow: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(120px, 190px)', alignItems: 'center', gap: 10, minWidth: 0 },
      runInputMeta: { display: 'grid', gap: 1, minWidth: 0 },
      runInputName: { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: 12, color: C.primary, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
      runInputHint: { fontSize: 11, color: C.tertiary, lineHeight: '15px', overflowWrap: 'anywhere', whiteSpace: 'normal' },
      runField: { boxSizing: 'border-box', width: '100%', minWidth: 0, background: C.inset, color: C.primary, border: `1px solid ${C.borderStrong}`, borderRadius: 7, padding: '4px 8px', font: 'inherit', fontSize: 12, lineHeight: '18px', outline: 'none', height: 28 },
      runStepList: { display: 'grid', gap: 4, margin: 0, padding: 0, listStyle: 'none' },
      runStep: { display: 'flex', alignItems: 'center', gap: 7, minWidth: 0, fontSize: 12, lineHeight: '18px', color: C.secondary },
      runStepGlyph: { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flex: 'none', width: 16, height: 16, fontSize: 12, fontWeight: 700 },
      runStepId: { color: C.primary, fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 },
      runStepType: { flex: 'none', fontSize: 11, color: C.tertiary, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace' },
      runStepStatus: { flex: 'none', marginLeft: 'auto', fontSize: 11, color: C.tertiary },
      runStepError: { fontSize: 11, color: C.error, lineHeight: '16px', marginLeft: 23, overflowWrap: 'anywhere' },
      runWarn: { color: C.warn, fontSize: 11, lineHeight: '16px', overflowWrap: 'anywhere' },
      runError: { color: C.error, fontSize: 12, lineHeight: '18px', overflowWrap: 'anywhere', flexBasis: '100%' },
      runOutput: { fontSize: 11, color: C.secondary, lineHeight: '17px', overflowWrap: 'anywhere' },
      runApproval: { flexBasis: '100%', display: 'grid', gap: 7, minWidth: 0, padding: '10px 11px', border: `1px solid ${C.warn}`, borderRadius: 8, background: C.inset },
      runApprovalHead: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, fontSize: 12, lineHeight: '18px' },
      runApprovalTitle: { fontWeight: 650, color: C.warn },
      runApprovalStep: { color: C.secondary, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace' },
      runApprovalMeta: { display: 'grid', gap: 2, color: C.secondary, fontSize: 12, lineHeight: '18px', overflowWrap: 'anywhere' },
      runApprovalCommand: { margin: 0, padding: '7px 9px', border: `1px solid ${C.border}`, borderRadius: 6, background: C.surface, color: C.primary, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: 12, lineHeight: '18px', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: 180, overflow: 'auto', userSelect: 'text' },
      runApprovalNote: { color: C.tertiary, fontSize: 11, lineHeight: '17px', overflowWrap: 'anywhere' },
      runApprovalActions: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
      runToast: { margin: '0 12px 8px', padding: '5px 8px 5px 10px', borderRadius: 8, background: C.inset, border: `1px solid ${C.border}`, display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, lineHeight: '18px' },
      runToastClose: { flex: 'none', border: 'none', background: 'transparent', color: C.tertiary, cursor: 'pointer', font: 'inherit', fontSize: 14, lineHeight: '18px', padding: '0 3px' },
    }

    function clone(value) {
      return JSON.parse(JSON.stringify(value))
    }

    const DEFAULT_CONFIG = {
      commandPolicy: { default: 'ask', dangerousRules: false },
      subagents: { enabled: false, maxCount: 2, maxConcurrency: 1 },
      usage: { observe: true, budgetWarnTokens: null },
      outputs: { enabled: false, root: '.generic-workflow/runs', template: '{{runId}}', overwrite: 'error' },
    }
    // Rolling HMR can briefly pair a newer Client with an older Host response.
    // Fill missing sections with the same compatibility defaults; never crash
    // the bundle page or mark defaults dirty before the user changes a control.
    function normalizeClientConfig(raw) {
      const value = raw && typeof raw === 'object' ? raw : {}
      return {
        commandPolicy: { ...DEFAULT_CONFIG.commandPolicy, ...(value.commandPolicy && typeof value.commandPolicy === 'object' ? value.commandPolicy : {}) },
        subagents: { ...DEFAULT_CONFIG.subagents, ...(value.subagents && typeof value.subagents === 'object' ? value.subagents : {}) },
        usage: { ...DEFAULT_CONFIG.usage, ...(value.usage && typeof value.usage === 'object' ? value.usage : {}) },
        outputs: { ...DEFAULT_CONFIG.outputs, ...(value.outputs && typeof value.outputs === 'object' ? value.outputs : {}) },
      }
    }

    async function api(path, options = {}) {
      const response = await fetch(API + path, {
        method: options.method ?? 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: options.body === undefined ? undefined : { 'content-type': 'application/json' },
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        signal: options.signal,
      })
      let value
      try {
        value = await response.json()
      } catch {
        throw new Error(`The Generic Workflow Host API returned HTTP ${response.status} with a non-JSON body.`)
      }
      if (!response.ok || value?.ok === false) {
        const error = new Error(value?.error?.message ?? value?.message ?? `HTTP ${response.status}`)
        error.code = value?.error?.code ?? value?.code ?? `HTTP_${response.status}`
        error.payload = value
        throw error
      }
      return value
    }

    // ---- Optional dshmarket UPDATE-API-V1 adapter (same-origin, feature-detected) ----
    // Market-installed tarball builds are not updatable through DSH's native
    // registry path. The Market owns install, rollback and hot reload; this
    // page only discovers capabilities and follows its public v1 contract.
    const MARKET_ENDPOINTS = {
      updates: '/dsh-market/api/v1/updates',
      operations: '/dsh-market/api/v1/operations',
      rollback: '/dsh-market/api/v1/rollback',
    }
    const MARKET_TERMINAL = ['succeeded', 'failed', 'cancelled', 'rolled-back']

    function marketText(value, limit = 420) {
      return typeof value === 'string' ? value.replace(/[\r\n]+/g, ' ').trim().slice(0, limit) : ''
    }

    async function marketJson(response) {
      try { return await response.json() } catch { return null }
    }

    async function marketCapabilities(fetchImpl = globalThis.fetch) {
      try {
        const response = await fetchImpl(`${MARKET_API}/capabilities`, { method: 'GET', credentials: 'same-origin', cache: 'no-store' })
        if (!response.ok) return null
        const value = await marketJson(response)
        if (value?.schema !== MARKET_SCHEMA || value.apiVersion !== 1) return null
        if (!value.features || typeof value.features !== 'object' || !value.endpoints || typeof value.endpoints !== 'object') return null
        for (const key of Object.keys(MARKET_ENDPOINTS)) {
          if (value.endpoints[key] !== MARKET_ENDPOINTS[key]) return null
        }
        return {
          marketVersion: typeof value.marketVersion === 'string' ? value.marketVersion : null,
          runtime: typeof value.runtime === 'string' ? value.runtime : null,
          features: value.features,
          endpoints: MARKET_ENDPOINTS,
        }
      } catch { return null }
    }

    async function marketCheckStatus({ fetchImpl = globalThis.fetch } = {}) {
      const capabilities = await marketCapabilities(fetchImpl)
      if (!capabilities || capabilities.features.check !== true) {
        return { available: false, status: 'unavailable', latestVersion: null, installedVersion: null }
      }
      let response
      try {
        response = await fetchImpl(`${capabilities.endpoints.updates}?name=${encodeURIComponent(PACKAGE)}&force=1`, { method: 'GET', credentials: 'same-origin', cache: 'no-store' })
      } catch (error) {
        return { available: true, status: 'error', latestVersion: null, installedVersion: null, message: marketText(error?.message ?? error) || 'network error' }
      }
      const value = await marketJson(response)
      if (response.status === 404) return { available: false, status: 'unavailable', latestVersion: null, installedVersion: null }
      if (!response.ok) {
        return { available: true, status: 'error', latestVersion: null, installedVersion: null, message: marketText(value?.error ?? value?.failure?.message) || `HTTP ${response.status}` }
      }
      const pkg = value?.package
      if (value?.schema !== MARKET_SCHEMA || !pkg || pkg.name !== PACKAGE) {
        return { available: true, status: 'error', latestVersion: null, installedVersion: null, message: 'invalid response from the market update API' }
      }
      const updateAvailable = pkg.updateAvailable === true
      if (updateAvailable && typeof pkg.latestVersion !== 'string') {
        return { available: true, status: 'error', latestVersion: null, installedVersion: null, message: 'market response has no target version' }
      }
      return {
        available: true,
        status: updateAvailable ? 'available' : 'up-to-date',
        installedVersion: typeof pkg.installedVersion === 'string' ? pkg.installedVersion : null,
        latestVersion: typeof pkg.latestVersion === 'string' ? pkg.latestVersion : null,
        source: typeof pkg.source === 'string' ? pkg.source : null,
        updateAvailable,
      }
    }

    function marketFailure(message, code, extra = {}) {
      return { ok: false, status: 'error', code, message, ...extra }
    }

    function marketOperationResult(operation, { operationId, expectedVersion, targetVersion } = {}) {
      const outcome = operation?.outcome && typeof operation.outcome === 'object' ? operation.outcome : {}
      const rollbackAvailable = outcome.rollback?.available === true
      const extra = { operationId: operationId ?? operation?.operationId ?? null, rollbackAvailable, market: operation }
      const state = operation?.state
      if (state === 'succeeded') {
        const to = typeof operation.installedVersion === 'string' ? operation.installedVersion : null
        if (typeof targetVersion === 'string' && to !== targetVersion) {
          return marketFailure(`The market reported success but installed ${to ?? 'an unknown version'} instead of ${targetVersion}. Check the installed version before retrying.`, 'UPDATE_VERSION_MISMATCH', extra)
        }
        const from = typeof operation.beforeVersion === 'string' ? operation.beforeVersion : (typeof expectedVersion === 'string' ? expectedVersion : null)
        if (outcome.restartRequired === true) {
          return { ok: true, status: 'restart-required', from, to, ...extra, message: `Installed ${PACKAGE} ${from ?? ''} → ${to ?? targetVersion} through dshmarket; the market reports that a restart is required.`.replace(/\s+/g, ' ') }
        }
        const hot = outcome.refreshRequired === true
        return { ok: true, status: 'updated-hot', from, to, ...extra, message: `Updated ${PACKAGE} ${from ?? ''} → ${to ?? targetVersion} through dshmarket${hot ? '; hot reload/refresh was requested and no restart is required' : '; the market reported no restart required'}.`.replace(/\s+/g, ' ') }
      }
      if (state === 'cancelled') return marketFailure('The Plugin Market update was cancelled. Check the installed version before retrying.', 'UPDATE_CANCELLED', { ...extra, rollbackAvailable: false })
      if (state === 'rolled-back') return marketFailure(`The Plugin Market rolled back to ${operation.installedVersion ?? 'the previous version'}; the requested update is not installed.`, 'UPDATE_ROLLED_BACK', extra)
      if (state === 'failed') {
        const failure = operation.failure && typeof operation.failure === 'object' ? operation.failure : {}
        const message = marketText(failure.message) || 'The Plugin Market reported that the update failed.'
        return marketFailure(message, marketText(failure.code, 80) || 'UPDATE_FAILED', { ...extra, retryable: failure.retryable === true })
      }
      return marketFailure(`Unknown market operation state: ${String(state ?? 'missing')}. Check the installed version before retrying.`, 'UPDATE_UNKNOWN_STATE', extra)
    }

    async function marketApplyUpdate({ targetVersion, expectedVersion, fetchImpl = globalThis.fetch, sleepImpl = delay, pollAttempts = 240, pollIntervalMs = 500, onProgress = null } = {}) {
      const capabilities = await marketCapabilities(fetchImpl)
      if (!capabilities || capabilities.features.update !== true) {
        return marketFailure('The Plugin Market update API is unavailable or does not support updates. Nothing was changed by this page.', 'UPDATE_MARKET_UNAVAILABLE')
      }
      let response
      try {
        response = await fetchImpl(capabilities.endpoints.updates, {
          method: 'POST', credentials: 'same-origin', cache: 'no-store',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ packageName: PACKAGE }),
        })
      } catch (error) {
        return marketFailure(`Could not reach the Plugin Market update endpoint: ${marketText(error?.message ?? error) || 'network error'}. Check the Plugins page before retrying.`, 'UPDATE_REQUEST_FAILED')
      }
      const admitted = await marketJson(response)
      const operationId = admitted?.operation?.operationId
      if (!response.ok || typeof operationId !== 'string' || operationId.length === 0) {
        const failure = admitted?.failure && typeof admitted.failure === 'object' ? admitted.failure : {}
        return marketFailure(marketText(failure.message) || marketText(admitted?.error) || `Plugin Market refused the update (HTTP ${response.status}).`, marketText(failure.code, 80) || 'UPDATE_REJECTED', { retryable: failure.retryable === true })
      }
      let operation = admitted.operation
      let idlePolls = 0
      for (let poll = 0; !MARKET_TERMINAL.includes(operation?.state); poll++) {
        if (poll >= pollAttempts) {
          return marketFailure(`Timed out waiting for Plugin Market operation ${operationId}; it may still be running. Refresh and check the installed version before retrying.`, 'UPDATE_STATUS_UNKNOWN', { operationId, rollbackAvailable: false })
        }
        await sleepImpl(pollIntervalMs)
        let progressResponse
        try {
          progressResponse = await fetchImpl(`${capabilities.endpoints.operations}?operationId=${encodeURIComponent(operationId)}`, { method: 'GET', credentials: 'same-origin', cache: 'no-store' })
        } catch {
          idlePolls += 1
          if (idlePolls >= 5) return marketFailure(`Lost contact while polling Plugin Market operation ${operationId}; it may still be running. Refresh and check the installed version.`, 'UPDATE_STATUS_UNKNOWN', { operationId, rollbackAvailable: false })
          continue
        }
        if (progressResponse.status === 404) {
          return marketFailure(`Plugin Market no longer knows operation ${operationId}; the host may have restarted. Check the installed version.`, 'UPDATE_STATUS_UNKNOWN', { operationId, rollbackAvailable: false })
        }
        const progress = await marketJson(progressResponse)
        if (!progressResponse.ok || progress?.schema !== MARKET_SCHEMA || !progress?.operation) {
          idlePolls += 1
          if (idlePolls >= 5) return marketFailure(`Could not read progress for Plugin Market operation ${operationId} (HTTP ${progressResponse.status}). Check the installed version.`, 'UPDATE_STATUS_UNKNOWN', { operationId, rollbackAvailable: false })
          continue
        }
        idlePolls = 0
        operation = progress.operation
        if (typeof onProgress === 'function') { try { onProgress(operation) } catch { /* UI progress is advisory */ } }
      }
      return marketOperationResult(operation, { operationId, expectedVersion, targetVersion })
    }

    async function marketRollback({ operationId, fetchImpl = globalThis.fetch } = {}) {
      if (typeof operationId !== 'string' || operationId.length === 0) return marketFailure('No market operation is available to roll back.', 'UPDATE_ROLLBACK_UNAVAILABLE')
      const capabilities = await marketCapabilities(fetchImpl)
      if (!capabilities || capabilities.features.rollback !== true) return marketFailure('The Plugin Market rollback API is unavailable. Nothing was changed.', 'UPDATE_ROLLBACK_UNAVAILABLE')
      let response
      try {
        response = await fetchImpl(capabilities.endpoints.rollback, {
          method: 'POST', credentials: 'same-origin', cache: 'no-store',
          headers: { 'content-type': 'application/json' }, body: JSON.stringify({ operationId }),
        })
      } catch (error) {
        return marketFailure(`Could not reach the Plugin Market rollback endpoint: ${marketText(error?.message ?? error) || 'network error'}. Check the Plugins page.`, 'UPDATE_ROLLBACK_FAILED')
      }
      const value = await marketJson(response)
      if (!response.ok || value?.operation?.state !== 'rolled-back') {
        return marketFailure(marketText(value?.error) || marketText(value?.operation?.outcome?.rollback?.detail) || `Plugin Market rollback did not complete (HTTP ${response.status}).`, 'UPDATE_ROLLBACK_FAILED', { operationId })
      }
      const installed = typeof value.operation.installedVersion === 'string' ? value.operation.installedVersion : null
      return { ok: true, status: 'rolled-back', rolledBack: true, operationId, installedVersion: installed, rollbackAvailable: false, market: value.operation, message: `Plugin Market rolled back operation ${operationId}${installed ? `; installed version is ${installed}` : ''}.` }
    }

    function draftProblem(draft, t) {
      if (!Number.isInteger(draft.subagents.maxCount) || draft.subagents.maxCount < 1 || draft.subagents.maxCount > 4) return t('validationCount')
      if (!Number.isInteger(draft.subagents.maxConcurrency) || draft.subagents.maxConcurrency < 1 || draft.subagents.maxConcurrency > 2) return t('validationConcurrency')
      const budget = draft.usage.budgetWarnTokens
      if (budget !== null && (!Number.isInteger(budget) || budget < 1 || budget > 100000000)) return t('validationBudget')
      const root = String(draft.outputs?.root ?? '').trim().replaceAll('\\', '/')
      const template = String(draft.outputs?.template ?? '').trim().replaceAll('\\', '/')
      if (!root || !template || root.startsWith('/') || /^[A-Za-z]:/.test(root) || root.split('/').includes('..') || template.startsWith('/') || /^[A-Za-z]:/.test(template) || template.split('/').includes('..')) return t('validationOutputsRoot')
      const legacy = root === '.generic-workflow/runs' && template === '{{runId}}'
      if (!legacy && (root === '.generic-workflow' || root.startsWith('.generic-workflow/'))) return t('validationOutputsRoot')
      const tokens = [...template.matchAll(/\{\{\s*([^{}]*?)\s*\}\}/g)].map(match => match[1])
      if (tokens.some(token => !['workflow', 'runId', 'date', 'time'].includes(token)) || template.replace(/\{\{\s*([^{}]*?)\s*\}\}/g, '').match(/[{}]/)) return t('validationOutputsTemplate')
      return null
    }

    function Toggle({ checked, onChange, disabled, label }) {
      return h('input', {
        type: 'checkbox', role: 'switch', 'aria-label': label, 'aria-checked': checked,
        checked, disabled: Boolean(disabled), style: { ...styles.switch, ...(disabled ? styles.disabled : {}) },
        onChange: event => onChange(event.target.checked),
      })
    }

    /** Pure visibility predicate: the run dock is rendered only for confirmed finished recipes in this conversation. */
    function runDockVisible(state) {
      return Boolean(state && state.visible === true && Array.isArray(state.workflows) && state.workflows.length > 0)
    }

    function isRunActive(run) {
      return Boolean(run && (run.status === 'running' || run.status === 'awaiting_agent'))
    }

    function displayDefault(value) {
      if (typeof value === 'string') return value.length > 0 ? value : '""'
      return JSON.stringify(value)
    }

    /** Convert edited form strings to the recipe's typed inputs; blank optional fields are omitted so defaults apply. */
    function buildWorkflowInputs(workflow, values, tr = key => (zh[key] ?? en[key] ?? key)) {
      const inputs = {}
      const source = values && typeof values === 'object' ? values : {}
      for (const spec of Array.isArray(workflow?.inputs) ? workflow.inputs : []) {
        const raw = source[spec.name]
        const empty = raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')
        if (empty) {
          if (spec.required === true) return { ok: false, code: 'INPUT_REQUIRED', field: spec.name, error: `${tr('runRequiredMissing')}${spec.name}` }
          continue
        }
        let value = raw
        if (spec.type === 'number' || spec.type === 'integer') {
          const parsed = Number(raw)
          if (!Number.isFinite(parsed) || (spec.type === 'integer' && !Number.isInteger(parsed))) {
            return { ok: false, code: 'INPUT_INVALID', field: spec.name, error: `${tr('runInvalidInput')}${spec.name} (${spec.type})` }
          }
          value = parsed
        } else if (spec.type === 'boolean') {
          if (raw !== true && raw !== false && raw !== 'true' && raw !== 'false') {
            return { ok: false, code: 'INPUT_INVALID', field: spec.name, error: `${tr('runInvalidInput')}${spec.name} (boolean)` }
          }
          value = raw === true || raw === 'true'
        } else {
          value = String(raw)
        }
        inputs[spec.name] = value
      }
      return { ok: true, inputs }
    }

    const RUN_STEP_META = {
      completed: { glyph: '✓', color: C.success, label: 'runStepCompleted' },
      failed: { glyph: '✕', color: C.error, label: 'runStepFailed' },
      running: { glyph: '●', color: C.brand, label: 'runStepRunning' },
      awaiting_agent: { glyph: '●', color: C.brand, label: 'runStepAwaiting' },
      cancelled: { glyph: '⊘', color: C.warn, label: 'runStepCancelled' },
      pending: { glyph: '○', color: C.tertiary, label: 'runStepPending' },
    }

    function inputUsageHint(spec, tr) {
      const kind = `${spec.type || 'string'} · ${spec.required ? tr('runRequired') : tr('runOptional')}${spec.secret ? ' · secret' : ''}`
      const lines = [`${spec.name} — ${kind}`]
      if (spec.description) lines.push(spec.description)
      if (Object.hasOwn(spec, 'default') && spec.secret !== true) lines.push(`${tr('runDefault')}: ${displayDefault(spec.default)}`)
      lines.push(spec.required ? tr('runFieldHintRequired') : spec.secret ? tr('runFieldHintSecret') : tr('runFieldHintOptional'))
      return lines.join('\n')
    }

    function stepUsageHint(step, tr) {
      const meta = RUN_STEP_META[step.status] ?? RUN_STEP_META.pending
      const lines = [`${step.index}. ${step.id} (${step.type}) — ${tr(meta.label)}`]
      if (Number.isInteger(step.attempts) && step.attempts > 0) lines.push(`${tr('runAttempts')}: ${step.attempts}`)
      if (Number.isFinite(step.durationMs)) lines.push(`${tr('runDuration')}: ${step.durationMs} ms`)
      else if (Number.isFinite(step.elapsedMs)) lines.push(`${tr('runDuration')}: ${step.elapsedMs} ms`)
      if (step.error) lines.push(`${step.error.code}${step.error.message ? `: ${step.error.message}` : ''}`)
      return lines.join('\n')
    }

    /** Escaped argv keeps argument boundaries visible for the one-shot approval decision. */
    function formatApprovalArgv(approval) {
      const argv = Array.isArray(approval?.argv) ? approval.argv : []
      if (argv.length === 0) return typeof approval?.command === 'string' ? approval.command : ''
      return argv.map(argument => JSON.stringify(String(argument))).join(' ')
    }

    function RunDockPanel({ tr, selected, run, active, busy, formValues, onField, onPin, error, warning, approval, approvalActing, onApprove, onReject }) {
      const inputs = Array.isArray(selected?.inputs) ? selected.inputs : []
      const disabled = Boolean(active || busy)
      const runMatches = Boolean(run && run.workflow === selected?.name && !busy)
      const steps = runMatches && Array.isArray(run.steps) && run.steps.length > 0
        ? run.steps
        : (Array.isArray(selected?.steps) ? selected.steps : []).map((step, index) => ({ index: index + 1, id: step.id, type: step.type, status: 'pending', error: null }))
      const outputs = runMatches && run.status === 'completed' ? run.outputs : null
      return h('div', { style: styles.runPanel, 'data-generic-workflow-run-panel': 'open' },
        approval ? h('div', {
          role: 'alertdialog', 'aria-label': tr('runApprovalTitle'), 'data-generic-workflow-approval': approvalActing ? 'submitting' : 'pending',
          title: tr('runApprovalHint'), style: styles.runApproval,
        },
        h('div', { style: styles.runApprovalHead },
          h('span', { style: styles.runApprovalTitle }, tr('runApprovalTitle')),
          h('span', { style: styles.runApprovalStep }, `${tr('runApprovalStep')} ${approval.stepId}`)),
        h('div', { style: styles.runApprovalMeta },
          h('span', null, approval.command),
          approval.reason || approval.policySource ? h('span', null, `${tr('runApprovalReason')}: ${[approval.policySource, approval.reason].filter(Boolean).join(' — ')}`) : null),
        h('pre', { style: styles.runApprovalCommand, title: tr('runApprovalFullCommand'), 'aria-label': tr('runApprovalFullCommand') }, formatApprovalArgv(approval)),
        h('div', { style: styles.runApprovalNote }, tr('runApprovalSecretNote')),
        h('div', { style: styles.runApprovalNote }, tr('runApprovalScope')),
        h('div', { style: styles.runApprovalActions },
          h('button', {
            type: 'button', 'data-generic-workflow-approval-button': 'approve', disabled: Boolean(approvalActing),
            title: tr('runApprovalScope'), onClick: onApprove, style: { ...styles.runPrimary, ...(approvalActing ? styles.runPrimaryDisabled : {}) },
          }, h('span', { 'aria-hidden': true }, '✓'), h('span', null, approvalActing ? tr('runApprovalActing') : tr('runApprovalOnce'))),
          h('button', {
            type: 'button', 'data-generic-workflow-approval-button': 'reject', disabled: Boolean(approvalActing),
            title: tr('runApprovalReject'), onClick: onReject, style: { ...styles.runCancelButton, ...(approvalActing ? styles.runCancelIdle : {}) },
          }, h('span', { 'aria-hidden': true }, '×'), h('span', null, tr('runApprovalReject'))))) : null,
        h('div', { style: styles.runSection },
          h('div', { style: styles.runSectionTitle }, tr('runInputsTitle')),
          h('p', { style: styles.runDesc }, selected?.description || tr('runDescFallback')),
          inputs.length === 0
            ? h('div', { style: { ...styles.runDesc, color: C.tertiary } }, tr('runNoInputs'))
            : h('div', { style: { display: 'grid', gap: 6 } }, ...inputs.map(spec => {
              const value = formValues?.[spec.name] ?? ''
              const defaultValue = Object.hasOwn(spec, 'default') && spec.secret !== true ? displayDefault(spec.default) : null
              const details = [spec.type || 'string', spec.required ? tr('runRequired') : tr('runOptional')]
              if (spec.secret) details.push('secret')
              else if (defaultValue !== null) details.push(`${tr('runDefault')}: ${defaultValue}`)
              const placeholder = spec.required
                ? `${tr('runRequired')} · ${spec.type || 'string'}`
                : spec.secret
                  ? tr('runSecretPlaceholder')
                  : defaultValue !== null ? `${tr('runDefault')}: ${defaultValue}` : tr('runUseDefault')
              const usage = inputUsageHint(spec, tr)
              const field = spec.type === 'boolean'
                ? h('select', {
                  'aria-label': spec.name, title: usage, disabled, style: styles.runField, value: value === undefined || value === null ? '' : String(value),
                  onFocus: onPin,
                  onChange: event => onField(spec.name, event.target.value),
                },
                h('option', { value: '' }, defaultValue !== null ? `${tr('runDefault')}: ${defaultValue}` : '—'),
                h('option', { value: 'true' }, 'true'),
                h('option', { value: 'false' }, 'false'))
                : h('input', {
                  'aria-label': spec.name, type: spec.secret ? 'password' : (spec.type === 'number' || spec.type === 'integer') ? 'number' : 'text',
                  step: spec.type === 'integer' ? 1 : spec.type === 'number' ? 'any' : undefined,
                  autoComplete: 'off', spellCheck: false, title: usage, disabled, style: styles.runField, value: value === undefined || value === null ? '' : String(value),
                  placeholder, onFocus: onPin,
                  onChange: event => onField(spec.name, event.target.value),
                })
              return h('div', { key: spec.name, title: usage, style: styles.runInputRow },
                h('div', { style: styles.runInputMeta },
                  h('span', { style: styles.runInputName, title: usage }, `${spec.name}${spec.required ? ' *' : ''}`),
                  h('span', { style: styles.runInputHint, title: usage }, [details.join(' · '), spec.description].filter(Boolean).join(' · '))),
                field)
            }))),
        h('div', { style: styles.runSection },
          h('div', { style: styles.runSectionTitle }, tr('runStepsTitle')),
          steps.length === 0
            ? h('div', { style: { ...styles.runDesc, color: C.tertiary } }, '—')
            : h('ul', { style: styles.runStepList }, ...steps.map(step => {
              const meta = RUN_STEP_META[step.status] ?? RUN_STEP_META.pending
              const stepHint = stepUsageHint(step, tr)
              return h('li', { key: `${step.index}-${step.id}`, 'data-step-id': step.id, 'data-step-status': step.status, title: stepHint, style: { display: 'grid', gap: 2 } },
                h('div', { style: styles.runStep, title: stepHint },
                  h('span', { 'aria-hidden': true, style: { ...styles.runStepGlyph, color: meta.color } }, meta.glyph),
                  h('span', { style: styles.runStepId }, `${step.index}. ${step.id}`),
                  h('span', { style: styles.runStepType }, step.type),
                  h('span', { style: { ...styles.runStepStatus, ...(step.status === 'awaiting_agent' || step.status === 'running' ? { color: C.brand } : step.status === 'failed' ? { color: C.error } : step.status === 'completed' ? { color: C.success } : {}) } }, tr(meta.label))),
                step.error ? h('span', { style: styles.runStepError }, [step.error.code, step.error.message].filter(Boolean).join(' · ')) : null)
            })),
          outputs
            ? h('div', { style: { display: 'grid', gap: 2 } },
              h('div', { style: styles.runSectionTitle }, tr('runOutputs')),
              h('div', { style: styles.runOutput, title: `${tr('runOutputsHint')}${outputs.finalFiles.length > 0 ? `\n${outputs.finalFiles.join('\n')}` : ''}${outputs.directory ? `\n${outputs.publishedStatus === 'published' ? tr('runPublished') : tr('runDefaultDir')}: ${outputs.directory}` : ''}` }, outputs.finalFiles.length > 0 ? outputs.finalFiles.join(' · ') : tr('runNoOutputs'),
                outputs.directory ? ` · ${outputs.publishedStatus === 'published' ? tr('runPublished') : tr('runDefaultDir')}: ${outputs.directory}` : ''))
            : null),
        (active || busy) ? h('div', { style: { ...styles.runDesc, flexBasis: '100%', color: C.tertiary } }, tr('runIsolationHint')) : null,
        warning ? h('div', { role: 'status', style: styles.runWarn }, warning) : null,
        error ? h('div', { role: 'alert', style: styles.runError }, error) : null)
    }

    /**
     * Composer run console above the input card. It is completely absent until
     * the Host confirms at least one finished recipe. Selection + run switch
     * start a real durable run; the compact bar shows a bar + percent while a
     * hover/active checklist shows per-step status from actual run state.
     */
    function GenericWorkflowRunDock(props) {
      const tr = typeof props?.t === 'function' ? props.t : key => (zh[key] ?? en[key] ?? key)
      const sessionId = typeof props?.sessionId === 'string' ? props.sessionId : ''
      const [consoleState, setConsoleState] = useState(null)
      const [selectedName, setSelectedName] = useState('')
      const [run, setRun] = useState(null)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState(null)
      const [warning, setWarning] = useState(null)
      const [hovered, setHovered] = useState(false)
      const [pinned, setPinned] = useState(false)
      const [formValues, setFormValues] = useState({})
      const [toast, setToast] = useState(null)
      const [cancelling, setCancelling] = useState(false)
      const [approval, setApproval] = useState(null)
      const [approvalActing, setApprovalActing] = useState(false)
      const [switching, setSwitching] = useState(false)
      const alive = useRef(true)
      const currentSession = useRef(sessionId)
      const lastObserved = useRef(null)
      const cancelRequested = useRef(false)
      const decidedApproval = useRef(null)
      const notify = typeof props?.inputActions?.notify === 'function' ? props.inputActions.notify : null
      // A stale poll can still contain an approval the user just decided.
      // Never resurrect that capability; a later ask gets a fresh random id.
      const observeApproval = (next) => {
        const value = next && typeof next === 'object' ? next : null
        if (value && value.id === decidedApproval.current) return
        setApproval(value)
      }
      const announce = (finished) => {
        const files = Array.isArray(finished.outputs?.finalFiles) ? finished.outputs.finalFiles : []
        const product = files.length > 0 ? ` · ${files.slice(0, 3).join(' · ')}${files.length > 3 ? ` +${files.length - 3}` : ''}` : ''
        const cancelled = finished.status === 'cancelled'
        const text = finished.status === 'completed'
          ? `${finished.workflow} · ${tr('runToastDone')} · ${finished.totalSteps}/${finished.totalSteps} ${tr('runSteps')} · 100%${product}`
          : cancelled
            ? `${finished.workflow} · ${tr('runToastCancelled')} · ${finished.completedSteps}/${finished.totalSteps} ${tr('runSteps')}`
            : `${finished.workflow} · ${tr('runToastFailed')} · ${finished.completedSteps}/${finished.totalSteps} ${tr('runSteps')}${finished.error?.code ? ` · ${finished.error.code}` : ''}`
        setToast({ kind: finished.status === 'completed' ? 'success' : cancelled ? 'cancelled' : 'error', text })
        if (notify) { try { notify(finished.status === 'failed' ? 'error' : 'info', text) } catch { /* shell notices are best-effort */ } }
      }
      useEffect(() => {
        alive.current = true
        currentSession.current = sessionId
        setConsoleState(null)
        setSelectedName('')
        setRun(null)
        setBusy(false)
        setError(null)
        setWarning(null)
        setHovered(false)
        setPinned(false)
        setFormValues({})
        setToast(null)
        setCancelling(false)
        setApproval(null)
        setApprovalActing(false)
        setSwitching(false)
        cancelRequested.current = false
        decidedApproval.current = null
        lastObserved.current = null
        if (!sessionId) return () => { alive.current = false }
        const refresh = async (initial) => {
          try {
            const value = await api(`/run?sessionId=${encodeURIComponent(sessionId)}`)
            if (!alive.current || currentSession.current !== sessionId) return
            setConsoleState(value)
            observeApproval(value.approval ?? null)
            const list = Array.isArray(value.workflows) ? value.workflows : []
            setSelectedName(previous => list.some(item => item.name === previous)
              ? previous
              : (value.run && list.some(item => item.name === value.run.workflow) ? value.run.workflow : (list[0]?.name ?? '')))
            if (value.run) {
              setRun(previous => (!previous || previous.runId === value.run.runId || (!isRunActive(previous) && String(value.run.updatedAt ?? '') >= String(previous.updatedAt ?? ''))) ? value.run : previous)
            } else if (initial) {
              setRun(null)
            }
          } catch { /* transient failures keep the last confirmed dock; never invent progress */ }
        }
        void refresh(true)
        const timer = setInterval(() => {
          if (typeof document === 'undefined' || document.visibilityState !== 'hidden') void refresh(false)
        }, 3000)
        const onFocus = () => { void refresh(false) }
        if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') window.addEventListener('focus', onFocus)
        return () => {
          alive.current = false
          clearInterval(timer)
          if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') window.removeEventListener('focus', onFocus)
        }
      }, [sessionId])
      // Before startRun returns there is no tracked run yet, but a command may
      // already be paused on the Host waiting for the user's decision.
      useEffect(() => {
        if (!sessionId || !busy) return undefined
        let stopped = false
        const poll = async () => {
          try {
            const value = await api(`/run?sessionId=${encodeURIComponent(sessionId)}`)
            if (!stopped && alive.current && currentSession.current === sessionId) observeApproval(value.approval ?? null)
          } catch { /* keep the last confirmed card; the next poll or start response reconciles it */ }
        }
        void poll()
        const timer = setInterval(() => {
          if (typeof document === 'undefined' || document.visibilityState !== 'hidden') void poll()
        }, 250)
        return () => { stopped = true; clearInterval(timer) }
      }, [sessionId, busy])
      useEffect(() => {
        if (!sessionId || !run || !isRunActive(run)) return undefined
        let cancelled = false
        let failures = 0
        const poll = async () => {
          try {
            const value = await api(`/run/status?sessionId=${encodeURIComponent(sessionId)}&runId=${encodeURIComponent(run.runId)}`)
            if (cancelled || !alive.current || currentSession.current !== sessionId) return
            failures = 0
            setWarning(null)
            setRun(previous => previous && previous.runId === run.runId ? value.run : previous)
            if (value.run && !isRunActive(value.run)) observeApproval(null)
            else observeApproval(value.approval ?? null)
          } catch {
            failures += 1
            if (!cancelled && alive.current && failures >= 2) setWarning(tr('runPollWarning'))
          }
        }
        const timer = setInterval(() => {
          if (typeof document === 'undefined' || document.visibilityState !== 'hidden') void poll()
        }, 650)
        return () => { cancelled = true; clearInterval(timer) }
      }, [sessionId, run?.runId, run?.status])
      const toggleSession = async (next) => {
        if (switching) return
        setSwitching(true)
        setError(null)
        setWarning(null)
        try {
          const value = await api('/session/toggle', { method: 'POST', body: { sessionId, enabled: next } })
          if (!alive.current || currentSession.current !== sessionId) return
          if (value?.ok === false) throw new Error(value?.error?.message || tr('runSessionFailed'))
          setConsoleState(previous => ({ ...(previous || {}), ok: true, enabled: value.enabled === true }))
        } catch (failure) {
          if (alive.current && currentSession.current === sessionId) setError(`${tr('runSessionFailed')}: ${failure?.message ?? failure}`)
        } finally {
          if (alive.current && currentSession.current === sessionId) setSwitching(false)
        }
      }
      useEffect(() => {
        const previous = lastObserved.current
        const current = run ? { runId: run.runId, status: run.status } : null
        lastObserved.current = current
        if (!previous || !current || previous.runId !== current.runId || previous.status === current.status) return
        if (current.status === 'completed' || current.status === 'failed' || current.status === 'cancelled') announce(run)
        if (!isRunActive(run)) setCancelling(false)
      }, [run?.runId, run?.status])
      const workflows = Array.isArray(consoleState?.workflows) ? consoleState.workflows : []
      if (!sessionId || !consoleState) return null
      const enabled = consoleState.enabled === true
      const active = isRunActive(run)
      const hasApproval = Boolean(approval)
      const switchLocked = Boolean(busy || active || hasApproval)
      const sessionToggle = h('label', {
        style: { ...styles.runSession, ...((switchLocked || switching) ? styles.disabled : {}) },
        'data-generic-workflow-session-toggle': enabled ? 'on' : 'off',
        title: switchLocked ? tr('runSessionRunningLocked') : tr('runSessionToggleHint'),
      },
      h(Toggle, {
        checked: enabled, disabled: switchLocked || switching, label: tr('runSessionToggle'),
        onChange: value => { void toggleSession(value) },
      }),
      h('span', { style: styles.runSessionText }, switching ? tr('runSessionSaving') : enabled ? tr('runSessionOn') : tr('runSessionOff')))
      if (!enabled || workflows.length === 0) {
        return h('section', {
          style: styles.runRoot, 'data-generic-workflow-run-dock': enabled ? 'enabled-empty' : 'off',
          'aria-label': tr('runBrand'), title: tr('runSessionToggleHint'),
        },
        h('div', { style: styles.runRow },
          h('span', { style: styles.runBrand, title: tr('runConsoleHint') }, h('span', { style: styles.runDot, 'aria-hidden': true }), tr('runBrand')),
          sessionToggle,
          h('span', { style: { ...styles.runProgressText, flex: '1 1 auto', minWidth: 0 } }, enabled ? tr('runSessionNoWorkflows') : tr('runSessionOffHint'))),
        error ? h('div', { role: 'alert', style: styles.runError }, error) : null)
      }
      const selected = workflows.find(item => item.name === selectedName) ?? workflows[0]
      const runMatches = Boolean(run && selected && run.workflow === selected.name)
      const status = active ? run.status : (run?.status === 'completed' || run?.status === 'failed' || run?.status === 'cancelled') && runMatches ? run.status : 'idle'
      const showPanel = hovered || pinned || active || busy || hasApproval || status === 'failed' || status === 'cancelled' || (status === 'completed' && toast !== null)
      const selectedValues = formValues[selected.name] ?? {}
      const onField = (name, value) => {
        setError(null)
        setFormValues(previous => ({ ...previous, [selected.name]: { ...(previous[selected.name] ?? {}), [name]: value } }))
      }
      const startRun = async () => {
        if (busy || active || hasApproval || !selected) return
        const built = buildWorkflowInputs(selected, selectedValues, tr)
        if (!built.ok) {
          setError(built.error)
          setPinned(true)
          return
        }
        setBusy(true)
        setError(null)
        setWarning(null)
        setToast(null)
        setCancelling(false)
        cancelRequested.current = false
        try {
          const value = await api('/run/start', { method: 'POST', body: { sessionId, workflow: selected.name, inputs: built.inputs } })
          if (!alive.current || currentSession.current !== sessionId) return
          if (value.run) {
            setRun(value.run)
            if (value.run.status === 'completed' || value.run.status === 'failed' || value.run.status === 'cancelled') announce(value.run)
          }
          if (value.warning) setWarning(value.warning)
        } catch (failure) {
          if (alive.current) {
            if (cancelRequested.current) {
              setToast({ kind: 'cancelled', text: `${selected.name} · ${tr('runToastCancelled')}` })
            } else {
              setError(`${tr('runStartFailed')}: ${failure?.message ?? failure}`)
              setPinned(true)
            }
          }
        } finally {
          if (alive.current) {
            setBusy(false)
            setCancelling(false)
            cancelRequested.current = false
          }
        }
      }
      const decideApproval = async (approved) => {
        if (!approval || approvalActing) return
        const approvalId = approval.id
        decidedApproval.current = approvalId
        setApprovalActing(true)
        setError(null)
        setPinned(true)
        try {
          await api('/run/approval', { method: 'POST', body: { sessionId, approvalId, approved } })
          if (!alive.current || currentSession.current !== sessionId) return
          setApproval(null)
        } catch (failure) {
          if (!alive.current || currentSession.current !== sessionId) return
          if (failure?.code === 'APPROVAL_NOT_PENDING') {
            setApproval(null)
          } else {
            decidedApproval.current = null
            setError(`${tr('runApprovalFailed')}: ${failure?.message ?? failure}`)
          }
        } finally {
          if (alive.current && currentSession.current === sessionId) setApprovalActing(false)
        }
      }
      const cancelRun = async () => {
        if (cancelling || approvalActing || !(busy || active || hasApproval)) return
        cancelRequested.current = true
        if (approval) decidedApproval.current = approval.id
        setCancelling(true)
        setError(null)
        try {
          const value = await api('/run/cancel', { method: 'POST', body: { sessionId, ...(run?.runId ? { runId: run.runId } : {}) } })
          if (!alive.current || currentSession.current !== sessionId) return
          if (approval) setApproval(null)
          if (value.run) setRun(value.run)
          if (!value.run && !busy) setCancelling(false)
        } catch (failure) {
          if (alive.current) {
            if (approval) decidedApproval.current = null
            cancelRequested.current = false
            setCancelling(false)
            setError(`${tr('runCancel')}: ${failure?.message ?? failure}`)
          }
        }
      }
      const color = hasApproval ? C.warn : busy ? C.brand : status === 'completed' ? C.success : status === 'failed' ? C.error : status === 'cancelled' ? C.warn : C.brand
      let detail = ''
      if (hasApproval) detail = `${tr('runApprovalWaiting')} · ${approval.stepId}`
      else if (busy) detail = tr('runStarting')
      else if (run && active) {
        const prefix = run.workflow !== selected.name ? `${run.workflow} · ` : ''
        detail = `${prefix}${run.percent}% · ${run.completedSteps}/${run.totalSteps} ${tr('runSteps')} · ${run.status === 'awaiting_agent' ? tr('runWaitingModel') : tr('runRunningShort')}${run.activeStepId ? ` ${run.activeStepId}` : ''}`
      } else if (run && (run.status === 'completed' || run.status === 'failed' || run.status === 'cancelled')) {
        const prefix = run.workflow !== selected.name ? `${run.workflow} · ` : ''
        detail = run.status === 'completed'
          ? `${prefix}${tr('runCompleted')} · ${run.totalSteps}/${run.totalSteps} ${tr('runSteps')} · 100%`
          : run.status === 'cancelled'
            ? `${prefix}${run.percent}% · ${run.completedSteps}/${run.totalSteps} ${tr('runSteps')} · ${tr('runCancelled')}`
            : `${prefix}${run.percent}% · ${run.completedSteps}/${run.totalSteps} ${tr('runSteps')} · ${tr('runFailed')}${run.activeStepId ? ` ${run.activeStepId}` : ''}`
      }
      const runLocked = Boolean(busy || active || hasApproval)
      const runLabel = hasApproval ? tr('runApprovalWaiting') : busy ? tr('runStartingShort') : active ? tr('runRunningShort') : status === 'completed' ? tr('runAgain') : status === 'failed' || status === 'cancelled' ? tr('runRetry') : tr('runStart')
      const runHint = hasApproval ? tr('runRunHintAwaitingApproval') : busy || active ? tr('runRunHintDisabled') : status === 'completed' || status === 'failed' || status === 'cancelled' ? tr('runRunHintAgain') : tr('runRunHintIdle')
      const runTitle = `${runLabel}：${selected.name}\n${runHint}${detail ? `\n${detail}` : ''}`
      const cancelable = Boolean(busy || active || hasApproval)
      const cancelTitle = cancelable ? tr('runCancelHintActive') : tr('runCancelHintIdle')
      const selectTitle = `${tr('runSelect')}：${selected.name}\n${selected.description || tr('runDescFallback')}\n${tr('runSelectHint')}`
      const progressTitle = `${detail || tr('runHoverHint')}\n${tr('runProgressHint')}`
      const detailsTitle = `${showPanel ? tr('runHideDetails') : tr('runShowDetails')} — ${tr('runDetailsHint')}`
      const dockState = hasApproval ? 'approval' : busy ? 'starting' : run && (active || runMatches) ? run.status : 'idle'
      const form = selectedValues
      return h('section', {
        style: styles.runRoot, 'data-generic-workflow-run-dock': dockState, 'data-run-percent': run && !busy ? String(run.percent) : '',
        'aria-label': tr('runBrand'), title: tr('runConsoleHint'), onMouseEnter: () => setHovered(true), onMouseLeave: () => setHovered(false),
      },
      h('div', { style: styles.runRow },
        h('span', { style: styles.runBrand, title: tr('runConsoleHint') }, h('span', { style: styles.runDot, 'aria-hidden': true }), tr('runBrand')),
        sessionToggle,
        h('span', { style: styles.runSelectWrap },
          h('select', {
            'aria-label': tr('runSelect'), title: selectTitle, style: styles.runSelect, value: selected.name, disabled: Boolean(busy || active),
            onChange: event => { setSelectedName(event.target.value); setError(null); setWarning(null); setPinned(false); setToast(null) },
          }, ...workflows.map(item => h('option', { key: item.name, value: item.name }, item.name))),
          h('span', { style: styles.runChevron, 'aria-hidden': true }, '▾')),
        hasApproval || busy || (run && !busy)
          ? h('span', { style: styles.runProgress },
            h('span', { style: styles.runTrack, 'aria-hidden': true },
              h('span', { style: { ...styles.runFill, background: color, width: busy || hasApproval ? '32%' : `${run?.percent ?? 0}%` } })),
            h('span', { style: styles.runProgressText, role: 'status', 'aria-live': 'polite', title: progressTitle }, detail))
          : h('span', { style: { ...styles.runProgress, justifyContent: 'flex-start' } },
            h('span', { style: styles.runCount, title: tr('runConsoleHint') }, `${workflows.length} ${tr('runReady')}`),
            h('span', { style: styles.runProgressText, title: tr('runConsoleHint') }, `· ${tr('runHoverHint')}`)),
        h('span', { style: styles.runButtons },
          h('button', {
            type: 'button', 'data-generic-workflow-run-button': 'run',
            'aria-label': `${runLabel} ${selected.name}${active ? ` — ${tr('runRunningShort')}` : ''}`,
            title: runTitle, disabled: runLocked, onClick: () => { void startRun() },
            style: { ...styles.runPrimary, ...(runLocked ? styles.runPrimaryDisabled : {}) },
          }, h('span', { 'aria-hidden': true }, busy || active ? '●' : '▶'), h('span', null, runLabel)),
          h('button', {
            type: 'button', 'data-generic-workflow-run-button': 'cancel',
            'aria-label': tr('runCancel'), title: cancelTitle, disabled: !cancelable || cancelling || approvalActing,
            onClick: () => { void cancelRun() },
            style: { ...styles.runCancelButton, ...(!cancelable || cancelling || approvalActing ? styles.runCancelIdle : {}) },
          }, h('span', { 'aria-hidden': true }, '■'), h('span', null, cancelling ? tr('runCancelling') : tr('runCancel')))),
        h('button', {
          type: 'button', 'aria-expanded': showPanel, 'aria-label': showPanel ? tr('runHideDetails') : tr('runShowDetails'), title: detailsTitle,
          onClick: () => {
            if (pinned) setPinned(false)
            else if (status === 'completed' && toast !== null) setToast(null)
            else if (!active && !busy && status === 'failed') setPinned(false)
            else setPinned(true)
          }, style: { ...styles.runMore, ...(showPanel && pinned ? styles.runMoreOpen : {}) },
        }, showPanel ? '▴' : '▾')),
      toast ? h('div', { role: toast.kind === 'error' ? 'alert' : 'status', 'data-generic-workflow-run-toast': toast.kind, style: { ...styles.runToast, color: toast.kind === 'error' ? C.error : toast.kind === 'cancelled' ? C.warn : C.success } },
        h('span', { style: { flex: '1 1 auto', minWidth: 0 } }, toast.text),
        h('button', { type: 'button', 'aria-label': tr('runDismiss'), title: tr('runDismiss'), style: styles.runToastClose, onClick: () => setToast(null) }, '×')) : null,
      showPanel ? h(RunDockPanel, {
        tr, selected, run, active, busy, formValues: form, onField,
        onPin: () => setPinned(true), error, warning,
        approval, approvalActing,
        onApprove: () => { void decideApproval(true) },
        onReject: () => { void decideApproval(false) },
      }) : null)
    }

    function Card({ title, description, children }) {
      return h('section', { style: styles.card },
        h('div', null, h('h3', { style: styles.sectionTitle }, title), description ? h('p', { style: { ...styles.sectionDesc, marginTop: 4 } }, description) : null),
        children)
    }

    async function delay(milliseconds) {
      await new Promise(resolve => setTimeout(resolve, milliseconds))
    }

    function GenericWorkflowSettings(props) {
      const tr = typeof props?.t === 'function' ? props.t : key => (zh[key] ?? en[key] ?? key)
      const [state, setState] = useState(null)
      const [draft, setDraft] = useState(null)
      const [loadError, setLoadError] = useState(null)
      const [busy, setBusy] = useState(null)
      const [notice, setNotice] = useState(null)
      const [update, setUpdate] = useState(null)
      const [updateResult, setUpdateResult] = useState(null)
      const [market, setMarket] = useState(null)
      const [outputsView, setOutputsView] = useState({ loading: false, loaded: false, error: null, workspace: null, runs: [] })
      const [outputWorkspaceId, setOutputWorkspaceId] = useState('')
      const [preview, setPreview] = useState(null)
      const mounted = useRef(true)
      useEffect(() => {
        mounted.current = true
        return () => { mounted.current = false }
      }, [])
      const loadOutputs = useCallback(async (workspaceId) => {
        setOutputsView(previous => ({ ...previous, loading: true, error: null }))
        setPreview(null)
        try {
          const query = `?limit=8${workspaceId ? `&workspaceId=${encodeURIComponent(workspaceId)}` : ''}`
          const value = await api(`/outputs${query}`)
          if (!mounted.current) return
          setOutputsView({ loading: false, loaded: true, error: null, workspace: value.workspace, runs: value.runs })
          setOutputWorkspaceId(value.workspace?.id ?? '')
        } catch (error) {
          if (mounted.current) setOutputsView(previous => ({ ...previous, loading: false, loaded: true, error: error?.message ?? String(error) }))
        }
      }, [])
      const load = useCallback(async () => {
        setLoadError(null)
        try {
          const value = await api('/state')
          if (!mounted.current) return
          const normalized = normalizeClientConfig(value.config)
          setState({ ...value, config: normalized })
          setDraft(clone(normalized))
          setUpdate(value.update ?? null)
          void marketCheckStatus().then(result => { if (mounted.current) setMarket(result) }).catch(() => { if (mounted.current) setMarket({ available: false, status: 'unavailable' }) })
          void loadOutputs(value.workspaces?.[0]?.id ?? '')
        } catch (error) {
          if (mounted.current) setLoadError(error?.message ?? String(error))
        }
      }, [loadOutputs])
      useEffect(() => { void load() }, [load])
      if (props?.view === 'summary') return null
      if (!state || !draft) {
        return h('div', { style: styles.root, 'data-generic-workflow-settings': 'loading' },
          loadError
            ? h('div', { role: 'alert', style: { ...styles.notice, ...styles.error } }, `${tr('loadFailed')}: ${loadError}`, h('div', { style: { marginTop: 8 } }, h('button', { type: 'button', style: styles.button, onClick: () => { void load() } }, tr('retry'))))
            : h('div', { style: styles.subtitle }, tr('loading')))
      }
      const dirty = JSON.stringify(draft) !== JSON.stringify(state.config)
      const problem = draftProblem(draft, tr)
      const setCommand = patch => setDraft({ ...draft, commandPolicy: { ...draft.commandPolicy, ...patch } })
      const setSubagents = patch => setDraft({ ...draft, subagents: { ...draft.subagents, ...patch } })
      const setUsage = patch => setDraft({ ...draft, usage: { ...draft.usage, ...patch } })
      const setOutputs = patch => setDraft({ ...draft, outputs: { ...draft.outputs, ...patch } })
      const previewOutput = async (runId, file) => {
        const key = `${runId}\u0000${file}`
        setPreview({ key, loading: true, error: null, data: null })
        try {
          const value = await api(`/outputs/content?workspaceId=${encodeURIComponent(outputWorkspaceId)}&runId=${encodeURIComponent(runId)}&file=${encodeURIComponent(file)}&maxBytes=8192`)
          if (mounted.current) setPreview({ key, loading: false, error: null, data: value })
        } catch (error) {
          if (mounted.current) setPreview({ key, loading: false, error: error?.message ?? String(error), data: null })
        }
      }
      const save = async () => {
        if (problem || busy) return
        setBusy('save')
        setNotice(null)
        try {
          const value = await api('/config', { method: 'POST', body: { config: draft } })
          if (!mounted.current) return
          const normalized = normalizeClientConfig(value.config)
          setState(previous => ({ ...previous, config: normalized }))
          setDraft(clone(normalized))
          setNotice({ kind: 'success', text: tr('saved') })
        } catch (error) {
          if (mounted.current) setNotice({ kind: 'error', text: `${tr('saveFailed')}: ${error?.message ?? error}` })
        } finally {
          if (mounted.current) setBusy(null)
        }
      }
      const checkUpdates = async () => {
        setBusy('check')
        setUpdateResult(null)
        const [hostOutcome, marketOutcome] = await Promise.allSettled([
          api('/updates/check', { method: 'POST', body: {} }),
          marketCheckStatus(),
        ])
        if (!mounted.current) return
        setMarket(marketOutcome.status === 'fulfilled' ? marketOutcome.value : { available: false, status: 'unavailable' })
        if (hostOutcome.status === 'fulfilled') {
          const result = hostOutcome.value
          setUpdate(previous => ({ ...(previous ?? {}), currentVersion: result.currentVersion ?? previous?.currentVersion, latestCheck: result, native: result.native ?? previous?.native }))
        } else {
          const error = hostOutcome.reason
          setUpdateResult({ ok: false, status: 'error', message: error?.message ?? String(error) })
          if (error?.payload?.status === 'error' && error.payload.error) {
            setUpdate(previous => ({ ...(previous ?? {}), currentVersion: error.payload.currentVersion ?? previous?.currentVersion, latestCheck: error.payload, native: error.payload.native ?? previous?.native }))
          }
        }
        if (mounted.current) setBusy(null)
      }
      const applyUpdate = async () => {
        setBusy('apply')
        setUpdateResult(null)
        try {
          const result = await api('/updates/apply', { method: 'POST', body: { version: update?.latestCheck?.latestVersion } })
          if (!mounted.current) return
          setUpdateResult(result)
          // A hot update may replace this bundle; refresh non-fatally.
          void load()
        } catch (error) {
          if (!mounted.current) return
          if (error?.payload) {
            setUpdateResult({ ok: false, status: 'error', message: error.payload?.message ?? error.payload?.error?.message ?? error.message })
            return
          }
          // Losing the response is expected when a native hot reload replaces
          // the Host handler. Never claim failure or success without re-reading.
          let recovered = null
          for (let attempt = 0; attempt < 6 && mounted.current; attempt++) {
            await delay(500)
            try { recovered = await api('/state'); break } catch { /* bundle still reloading */ }
          }
          if (!mounted.current) return
          if (recovered) {
            const normalized = normalizeClientConfig(recovered.config)
            setState({ ...recovered, config: normalized })
            setDraft(clone(normalized))
            setUpdate(recovered.update ?? null)
            setUpdateResult({ ok: true, status: 'reconnected', message: `${tr('applyReconnect')} ${tr('installed')}: ${recovered?.meta?.version ?? '?'}` })
          } else {
            setUpdateResult({ ok: false, status: 'disconnected', message: `${error?.message ?? error} · ${tr('applyReconnect')}` })
          }
        } finally {
          if (mounted.current) setBusy(null)
        }
      }
      const applyMarketUpdate = async () => {
        if (busy || !market?.available || market.status !== 'available' || !market.latestVersion) return
        setBusy('market-apply')
        setUpdateResult(null)
        try {
          const result = await marketApplyUpdate({ targetVersion: market.latestVersion, expectedVersion: version })
          if (!mounted.current) return
          setUpdateResult(result)
          if (result.ok) {
            setMarket(previous => ({ ...(previous ?? { available: true }), status: 'up-to-date', installedVersion: result.to ?? previous?.installedVersion, latestVersion: result.to ?? previous?.latestVersion, updateAvailable: false }))
            // The market may replace this client bundle; refresh non-fatally.
            void load()
          }
        } catch (error) {
          if (mounted.current) setUpdateResult({ ok: false, status: 'error', message: `${tr('marketStartFailed')} ${error?.message ?? error}` })
        } finally {
          if (mounted.current) setBusy(null)
        }
      }
      const rollbackMarketUpdate = async () => {
        const operationId = updateResult?.operationId
        if (busy || !operationId) return
        setBusy('rollback')
        try {
          const result = await marketRollback({ operationId })
          if (!mounted.current) return
          setUpdateResult(result)
          if (result.ok) void load()
        } catch (error) {
          if (mounted.current) setUpdateResult({ ok: false, status: 'error', code: 'UPDATE_ROLLBACK_FAILED', message: error?.message ?? String(error) })
        } finally {
          if (mounted.current) setBusy(null)
        }
      }

      const check = update?.latestCheck
      const native = check?.native ?? update?.native
      const version = update?.currentVersion ?? state.meta.version
      const numberValue = (raw, nullable = false) => raw === '' ? (nullable ? null : NaN) : Number(raw)
      const nativeLabel = native?.nativeUpdateMode === 'registry' ? tr('registry') : native?.nativeUpdateMode === 'git' ? tr('git') : tr('none')
      const updateStatusText = !check ? tr('checkingStatus')
        : check.status === 'up-to-date' ? tr('upToDate')
          : check.status === 'available' ? `${tr('available')}: ${check.latestVersion}`
            : check.error?.message ?? check.message ?? tr('checkFailed')
      const marketStatusText = !market ? tr('marketProbing')
        : !market.available ? tr('marketUnavailable')
          : market.status === 'available' ? `${tr('marketAvailable')}: ${market.installedVersion ?? '?'} → ${market.latestVersion}`
            : market.status === 'up-to-date' ? `${tr('marketUpToDate')}${market.installedVersion ? ` (${market.installedVersion})` : ''}`
              : `${tr('marketCheckFailed')}: ${market.message ?? tr('marketUnavailable')}`

      return h('div', { style: styles.root, 'data-generic-workflow-settings': 'ready' },
        h('div', { style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10 } },
          h('strong', { style: { fontSize: 16 } }, tr('title')),
          h('span', { style: styles.badge }, `v${state.meta.version}`)),
        h('p', { style: styles.subtitle }, tr('subtitle')),
        notice ? h('div', { role: notice.kind === 'error' ? 'alert' : 'status', style: { ...styles.notice, ...(notice.kind === 'error' ? styles.error : styles.success) } }, notice.text) : null,

        h(Card, { title: tr('commandTitle'), description: tr('commandDesc') },
          h('div', { style: styles.row },
            h('div', { style: styles.rowStack },
              h('label', { htmlFor: 'gw-command-default', style: styles.label }, tr('commandDefault')),
              h('span', { style: styles.desc }, tr('commandDefaultDesc'))),
            h('select', { id: 'gw-command-default', style: styles.select, value: draft.commandPolicy.default, onChange: event => setCommand({ default: event.target.value }) },
              ...['allow', 'ask', 'deny'].map(value => h('option', { key: value, value }, tr(value))))),
          h('div', { style: styles.row },
            h('div', { style: styles.rowStack },
              h('span', { style: styles.label }, tr('dangerousToggle')),
              h('span', { style: styles.desc }, tr('dangerousDesc')),
              draft.commandPolicy.dangerousRules ? h('span', { style: styles.hint }, tr('dangerousList')) : null),
            h(Toggle, { checked: draft.commandPolicy.dangerousRules, onChange: value => setCommand({ dangerousRules: value }), label: tr('dangerousToggle') })),
          h('div', { style: { ...styles.hint, color: C.warn } }, tr('askHint'))),

        h(Card, { title: tr('subagentTitle'), description: tr('subagentDesc') },
          h('div', { style: styles.row },
            h('div', { style: styles.rowStack }, h('span', { style: styles.label }, tr('subagentEnabled')), h('span', { style: styles.desc }, tr('subagentEnabledDesc'))),
            h(Toggle, { checked: draft.subagents.enabled, onChange: value => setSubagents({ enabled: value }), label: tr('subagentEnabled') })),
          h('div', { style: styles.row },
            h('div', { style: styles.rowStack }, h('label', { htmlFor: 'gw-max-count', style: styles.label }, tr('maxCount')), h('span', { style: styles.desc }, tr('maxCountDesc'))),
            h('input', { id: 'gw-max-count', type: 'number', min: 1, max: 4, step: 1, style: styles.input, value: Number.isFinite(draft.subagents.maxCount) ? draft.subagents.maxCount : '', onChange: event => setSubagents({ maxCount: numberValue(event.target.value) }) })),
          h('div', { style: styles.row },
            h('div', { style: styles.rowStack }, h('label', { htmlFor: 'gw-max-concurrency', style: styles.label }, tr('maxConcurrency')), h('span', { style: styles.desc }, tr('maxConcurrencyDesc'))),
            h('input', { id: 'gw-max-concurrency', type: 'number', min: 1, max: 2, step: 1, style: styles.input, value: Number.isFinite(draft.subagents.maxConcurrency) ? draft.subagents.maxConcurrency : '', onChange: event => setSubagents({ maxConcurrency: numberValue(event.target.value) }) })),
          h('div', { style: styles.hint }, tr('serialHint'))),

        h(Card, { title: tr('usageTitle'), description: null },
          h('div', { style: styles.row },
            h('div', { style: styles.rowStack }, h('span', { style: styles.label }, tr('usageObserve')), h('span', { style: styles.desc }, tr('usageObserveDesc'))),
            h(Toggle, { checked: draft.usage.observe, onChange: value => setUsage({ observe: value }), label: tr('usageObserve') })),
          h('div', { style: styles.row },
            h('div', { style: styles.rowStack }, h('label', { htmlFor: 'gw-budget', style: styles.label }, tr('usageBudget')), h('span', { style: styles.desc }, tr('usageBudgetDesc'))),
            h('input', { id: 'gw-budget', type: 'number', min: 1, step: 1, placeholder: '—', style: styles.input, value: draft.usage.budgetWarnTokens === null ? '' : draft.usage.budgetWarnTokens, onChange: event => setUsage({ budgetWarnTokens: numberValue(event.target.value, true) }) }))),

        h(Card, { title: tr('outputsTitle'), description: null },
          h('div', { style: styles.row },
            h('div', { style: styles.rowStack }, h('span', { style: styles.label }, tr('outputsEnabled')), h('span', { style: styles.desc }, tr('outputsEnabledDesc'))),
            h(Toggle, { checked: draft.outputs.enabled, onChange: value => setOutputs({ enabled: value }), label: tr('outputsEnabled') })),
          h('div', { style: styles.row },
            h('div', { style: styles.rowStack }, h('label', { htmlFor: 'gw-output-root', style: styles.label }, tr('outputsRoot'))),
            h('input', { id: 'gw-output-root', type: 'text', spellCheck: false, placeholder: '.generic-workflow/runs', style: { ...styles.select, minWidth: 300 }, value: draft.outputs.root, onChange: event => setOutputs({ root: event.target.value }) })),
          h('div', { style: styles.row },
            h('div', { style: styles.rowStack }, h('label', { htmlFor: 'gw-output-template', style: styles.label }, tr('outputsTemplate')), h('span', { style: styles.desc }, tr('outputsTemplateDesc'))),
            h('input', { id: 'gw-output-template', type: 'text', spellCheck: false, placeholder: '{{runId}}', style: { ...styles.select, minWidth: 300 }, value: draft.outputs.template, onChange: event => setOutputs({ template: event.target.value }) })),
          h('div', { style: styles.row },
            h('div', { style: styles.rowStack }, h('label', { htmlFor: 'gw-output-overwrite', style: styles.label }, tr('outputsOverwrite'))),
            h('select', { id: 'gw-output-overwrite', style: styles.select, value: draft.outputs.overwrite, onChange: event => setOutputs({ overwrite: event.target.value }) },
              ...['error', 'replace', 'version'].map(value => h('option', { key: value, value }, tr(value === 'error' ? 'overwriteError' : value === 'replace' ? 'overwriteReplace' : 'overwriteVersion'))))),
          h('div', { style: styles.hint }, tr('outputsHint'))),

        problem ? h('div', { role: 'alert', style: { ...styles.notice, ...styles.error } }, problem) : null,
        h('div', { style: styles.actions },
          h('button', { type: 'button', title: tr('saveHint'), style: { ...styles.primaryButton, ...((!dirty || Boolean(problem) || busy) ? styles.disabled : {}) }, disabled: !dirty || Boolean(problem) || Boolean(busy), onClick: () => { void save() } }, busy === 'save' ? tr('saving') : tr('save')),
          h('button', { type: 'button', title: tr('resetHint'), style: { ...styles.button, ...((!dirty || Boolean(busy)) ? styles.disabled : {}) }, disabled: !dirty || Boolean(busy), onClick: () => { setDraft(clone(state.config)); setNotice(null) } }, tr('reset')),
          dirty ? h('span', { style: { ...styles.desc, color: C.warn } }, tr('dirty')) : null),

        h(Card, { title: tr('updateTitle'), description: null },
          h('div', { style: styles.meta },
            h('span', { style: styles.secondaryLabel ?? styles.desc }, tr('installed')), h('code', { style: styles.code }, `v${version}`),
            h('span', { style: styles.desc }, tr('source')), h('code', { style: styles.code }, native?.source ?? '—'),
            h('span', { style: styles.desc }, tr('nativeMode')), h('span', { style: styles.desc }, nativeLabel)),
          check?.checkedAt ? h('div', { style: styles.desc }, `${tr('lastChecked')}: ${check.checkedAt}`) : null,
          h('div', { role: 'status', style: { ...styles.notice, ...(check?.status === 'available' ? styles.warn : check?.status === 'error' ? styles.error : check?.status === 'up-to-date' ? styles.success : {}) } }, updateStatusText),
          check?.status === 'available' && check.releaseUrl ? h('a', { href: check.releaseUrl, target: '_blank', rel: 'noreferrer', style: { color: C.brand } }, `${check.releaseName || check.tag} ↗`) : null,
          check?.status === 'available' && check.notes ? h('div', { style: styles.rowStack }, h('span', { style: styles.label }, tr('releaseNotes')), h('pre', { style: styles.pre }, check.notes)) : null,
          check?.status === 'available' && !check.canApply && check.applyReason ? h('div', { style: styles.rowStack }, h('span', { style: styles.label }, tr('applyReason')), h('div', { style: styles.desc }, check.applyReason)) : null,
          h('div', { style: styles.actions },
            h('button', { type: 'button', title: tr('checkHint'), style: { ...styles.button, ...(busy ? styles.disabled : {}) }, disabled: Boolean(busy), onClick: () => { void checkUpdates() } }, busy === 'check' ? tr('checking') : tr('check')),
            check?.status === 'available' && check.canApply ? h('button', { type: 'button', title: tr('nativeApplyHint'), style: { ...styles.primaryButton, ...(busy ? styles.disabled : {}) }, disabled: Boolean(busy), onClick: () => { void applyUpdate() } }, busy === 'apply' ? tr('applying') : tr('apply')) : null),
          h('div', { 'data-generic-workflow-market': market?.available ? market.status : 'unavailable', style: { borderTop: `1px solid ${C.border}`, paddingTop: 10, display: 'grid', gap: 8 } },
            h('span', { style: styles.label }, tr('marketTitle')),
            h('div', { role: 'status', style: { ...styles.desc, ...(market?.status === 'available' ? styles.warn : market?.status === 'error' ? styles.error : {}) } }, marketStatusText),
            market?.available && market.status === 'available' && market.latestVersion ? h('div', { style: styles.actions },
              h('button', { type: 'button', title: tr('marketApplyHint'), style: { ...styles.primaryButton, ...(busy ? styles.disabled : {}) }, disabled: Boolean(busy), onClick: () => { void applyMarketUpdate() } }, busy === 'market-apply' ? tr('marketApplying') : tr('marketApply'))) : null),
          updateResult ? h('div', { role: updateResult.ok ? 'status' : 'alert', style: { ...styles.notice, ...(updateResult.ok ? styles.success : styles.error) } },
            updateResult.ok ? `${updateResult.message ?? tr('applyDone')}${updateResult.from ? ` (${updateResult.from} → ${updateResult.to})` : ''}` : (updateResult.message ?? updateResult.error?.message ?? 'Update failed.'),
            updateResult.rollbackAvailable && updateResult.operationId && updateResult.status !== 'rolled-back' ? h('div', { style: { marginTop: 8 } },
              h('button', { type: 'button', title: tr('rollbackHint'), style: { ...styles.button, ...(busy ? styles.disabled : {}) }, disabled: Boolean(busy), onClick: () => { void rollbackMarketUpdate() } }, busy === 'rollback' ? tr('rollingBack') : tr('rollback'))) : null) : null),

        h(Card, { title: tr('filesTitle'), description: tr('filesDesc') },
          state.workspaces?.length > 0 ? h('div', { style: styles.row },
            h('label', { htmlFor: 'gw-files-workspace', style: styles.label }, tr('filesWorkspace')),
            h('select', {
              id: 'gw-files-workspace', style: styles.select, disabled: outputsView.loading,
              value: outputWorkspaceId || state.workspaces[0].id,
              onChange: event => { const id = event.target.value; setOutputWorkspaceId(id); void loadOutputs(id) },
            }, ...state.workspaces.map(workspace => h('option', { key: workspace.id, value: workspace.id }, `${workspace.title} — ${workspace.path}`)))) : null,
          h('div', { style: styles.actions },
            h('button', { type: 'button', title: tr('refreshOutputsHint'), style: { ...styles.button, ...(outputsView.loading ? styles.disabled : {}) }, disabled: outputsView.loading, onClick: () => { void loadOutputs(outputWorkspaceId) } }, outputsView.loading ? tr('filesLoading') : tr('filesRefresh'))),
          outputsView.error ? h('div', { role: 'alert', style: { ...styles.notice, ...styles.error } }, `${tr('filesError')}: ${outputsView.error}`) : null,
          outputsView.loading ? h('div', { role: 'status', style: styles.desc }, tr('filesLoading')) : null,
          outputsView.loaded && !outputsView.error && outputsView.runs.length === 0
            ? h('div', { role: 'status', style: styles.notice }, tr('filesEmpty')) : null,
          outputsView.loaded && !outputsView.error && outputsView.runs.length > 0
            ? h('div', { style: { display: 'grid', gap: 10 } }, ...outputsView.runs.map(run => h('div', { key: run.runId, style: { borderTop: `1px solid ${C.border}`, paddingTop: 10, display: 'grid', gap: 7 } },
              h('div', { style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 } },
                h('strong', { style: styles.label }, run.workflow),
                h('span', { style: styles.badge }, run.runId),
                h('span', { style: styles.desc }, `${tr('filesGenerated')}: ${run.completedAt} · ${tr('filesSize')}: ${run.outputs.finalFiles.length} file(s)`)),
              h('div', { style: styles.desc }, `${run.outputs.published.status === 'same-as-run' ? tr('filesDefault') : tr('filesPublished')}: ${run.outputs.published.directory ?? '—'} · source=${run.outputs.policy?.source ?? 'unknown'}`),
              ...run.outputs.finalFiles.map(file => {
                const key = `${run.runId}\u0000${file.path}`
                const active = preview?.key === key
                return h('div', { key: file.path, style: styles.row },
                  h('div', { style: { ...styles.rowStack, minWidth: 0 } },
                    h('code', { style: styles.code }, file.publishedPath ?? file.runPath),
                    h('span', { style: { ...styles.desc, ...(file.exists === false ? styles.error : {}) } },
                      `${file.path} · ${file.bytes} bytes · ${file.generatedAt}${file.exists === false ? ` · ${tr('filesMissing')}` : ''}${run.outputs.published.status === 'published' && file.publishedExists === false ? ` · ${tr('filesPublishedMissing')}` : ''}`)),
                  h('button', {
                    type: 'button', title: tr('previewFileHint'), disabled: file.exists === false || (active && preview?.loading),
                    style: { ...styles.button, ...(file.exists === false ? styles.disabled : {}) },
                    onClick: () => { void previewOutput(run.runId, file.path) },
                  }, active && preview?.loading ? tr('filesPreviewing') : tr('filesPreview')))
              })))) : null,
          preview?.loading ? h('div', { role: 'status', style: styles.desc }, tr('filesPreviewing')) : null,
          preview?.error ? h('div', { role: 'alert', style: { ...styles.notice, ...styles.error } }, preview.error) : null,
          preview?.data ? h('div', { style: { border: `1px solid ${C.borderStrong}`, borderRadius: 10, padding: 12, display: 'grid', gap: 8, background: C.inset } },
            h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' } },
              h('strong', { style: styles.label }, preview.data.file),
              h('span', { style: styles.badge }, `${preview.data.sizeBytes} bytes`),
              h('span', { style: styles.badge }, `${tr('filesGenerated')}: ${preview.data.generatedAt}`)),
            h('code', { style: styles.code }, preview.data.publishedPath),
            h('pre', { style: { ...styles.pre, maxHeight: 360, color: C.primary, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: 12 } }, preview.data.preview),
            preview.data.truncated ? h('div', { role: 'status', style: { ...styles.hint, color: C.warn } }, tr('filesTruncated')) : null) : null)
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        const t = ctx.locale.bind(NS)
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'generic-workflow.dictionaries')
        ctx.effect(() => ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
          name: 'plugins.bundle.config', key: PACKAGE, locale: NS,
        }, GenericWorkflowSettings)), 'generic-workflow.settings-slot')
        // A single-line run console above the composer card in the active
        // conversation. It renders nothing when no finished recipe exists.
        const RunEntry = props => h(GenericWorkflowRunDock, { ...props, t })
        ctx.effect(() => ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
          name: 'conversation.input.dock', id: 'generic-workflow-run-dock', order: 10,
          label: () => t('runBrand'),
        }, RunEntry)), 'generic-workflow.run-dock-slot')
      },
      // Exported only for static/unit inspection by the package's tests.
      _internals: {
        NS, API, MARKET_API, zh, en, draftProblem, normalizeClientConfig, DEFAULT_CONFIG,
        GenericWorkflowSettings, GenericWorkflowRunDock, RunDockPanel,
        marketCapabilities, marketCheckStatus, marketApplyUpdate, marketRollback, marketOperationResult,
        runDockVisible, isRunActive, displayDefault, buildWorkflowInputs, inputUsageHint, stepUsageHint, formatApprovalArgv,
      },
    }
  },
})

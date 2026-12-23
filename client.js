/**
 * Generic Workflow browser half.
 *
 * Plain window.__ModuleLoader__ factory, matching installed DSH 0.3.x Client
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
      commandDefaultDesc: '仅用于没有声明自己的 commandPolicy.default 的配方。init 和显式步骤 policy 仍按 deny > ask > allow 生效。',
      allow: 'allow · 直接允许',
      ask: 'ask · 需人工批准',
      deny: 'deny · 默认拒绝',
      dangerousToggle: '启用内置危险命令规则',
      dangerousDesc: '默认关闭以兼容旧配方。开启后会拒绝匹配以下字面模式的直接调用（即使配方写 allow）。',
      dangerousList: 'shutdown / diskpart / format / mkfs / fsck；rm、rmdir、del、erase、rd 带 -rf、--force、--recursive、/s、/q；powershell / cmd 中出现 remove-item、format、clear-disk 等字样。',
      askHint: '普通 DSH 工具调用没有交互审批界面：未获批准的 ask 会安全失败且绝不 spawn。可用随包 CLI 审批，或只对完全可信的配方显式放宽。',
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
      commandDefaultDesc: 'Used only when a recipe does not declare its own commandPolicy.default. Matching rules and explicit step policies still resolve by deny > ask > allow.',
      allow: 'allow · run directly',
      ask: 'ask · require human approval',
      deny: 'deny · block by default',
      dangerousToggle: 'Enable built-in dangerous-command rules',
      dangerousDesc: 'Off by default for compatibility with existing recipes. When on, these literal guardrails deny matching direct invocations even if a recipe says allow.',
      dangerousList: 'shutdown / diskpart / format / mkfs / fsck; rm, rmdir, del, erase or rd with -rf, --force, --recursive, /s or /q; powershell/cmd arguments containing remove-item, format, clear-disk and similar text.',
      askHint: 'Normal DSH tool calls have no interactive approval UI: an unapproved ask fails closed and never spawns. Use the bundled CLI to approve, or explicitly relax only a fully trusted recipe.',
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
    }

    function clone(value) {
      return JSON.parse(JSON.stringify(value))
    }

    const DEFAULT_CONFIG = {
      commandPolicy: { default: 'allow', dangerousRules: false },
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
        try {
          const result = await api('/updates/check', { method: 'POST', body: {} })
          if (!mounted.current) return
          setUpdate(previous => ({ ...(previous ?? {}), currentVersion: result.currentVersion ?? previous?.currentVersion, latestCheck: result, native: result.native ?? previous?.native }))
        } catch (error) {
          if (!mounted.current) return
          setUpdateResult({ ok: false, status: 'error', message: error?.message ?? String(error) })
          if (error?.payload?.status === 'error' && error.payload.error) {
            setUpdate(previous => ({ ...(previous ?? {}), currentVersion: error.payload.currentVersion ?? previous?.currentVersion, latestCheck: error.payload, native: error.payload.native ?? previous?.native }))
          }
        } finally {
          if (mounted.current) setBusy(null)
        }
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

      const check = update?.latestCheck
      const native = check?.native ?? update?.native
      const version = update?.currentVersion ?? state.meta.version
      const numberValue = (raw, nullable = false) => raw === '' ? (nullable ? null : NaN) : Number(raw)
      const nativeLabel = native?.nativeUpdateMode === 'registry' ? tr('registry') : native?.nativeUpdateMode === 'git' ? tr('git') : tr('none')
      const updateStatusText = !check ? tr('checkingStatus')
        : check.status === 'up-to-date' ? tr('upToDate')
          : check.status === 'available' ? `${tr('available')}: ${check.latestVersion}`
            : check.error?.message ?? check.message ?? tr('checkFailed')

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
          h('button', { type: 'button', style: { ...styles.primaryButton, ...((!dirty || Boolean(problem) || busy) ? styles.disabled : {}) }, disabled: !dirty || Boolean(problem) || Boolean(busy), onClick: () => { void save() } }, busy === 'save' ? tr('saving') : tr('save')),
          h('button', { type: 'button', style: { ...styles.button, ...((!dirty || Boolean(busy)) ? styles.disabled : {}) }, disabled: !dirty || Boolean(busy), onClick: () => { setDraft(clone(state.config)); setNotice(null) } }, tr('reset')),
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
            h('button', { type: 'button', style: { ...styles.button, ...(busy ? styles.disabled : {}) }, disabled: Boolean(busy), onClick: () => { void checkUpdates() } }, busy === 'check' ? tr('checking') : tr('check')),
            check?.status === 'available' && check.canApply ? h('button', { type: 'button', style: { ...styles.primaryButton, ...(busy ? styles.disabled : {}) }, disabled: Boolean(busy), onClick: () => { void applyUpdate() } }, busy === 'apply' ? tr('applying') : tr('apply')) : null),
          updateResult ? h('div', { role: updateResult.ok ? 'status' : 'alert', style: { ...styles.notice, ...(updateResult.ok ? styles.success : styles.error) } }, updateResult.ok ? `${updateResult.message ?? tr('applyDone')}${updateResult.from ? ` (${updateResult.from} → ${updateResult.to})` : ''}` : (updateResult.message ?? updateResult.error?.message ?? 'Update failed.')) : null),

        h(Card, { title: tr('filesTitle'), description: tr('filesDesc') },
          state.workspaces?.length > 0 ? h('div', { style: styles.row },
            h('label', { htmlFor: 'gw-files-workspace', style: styles.label }, tr('filesWorkspace')),
            h('select', {
              id: 'gw-files-workspace', style: styles.select, disabled: outputsView.loading,
              value: outputWorkspaceId || state.workspaces[0].id,
              onChange: event => { const id = event.target.value; setOutputWorkspaceId(id); void loadOutputs(id) },
            }, ...state.workspaces.map(workspace => h('option', { key: workspace.id, value: workspace.id }, `${workspace.title} — ${workspace.path}`)))) : null,
          h('div', { style: styles.actions },
            h('button', { type: 'button', style: { ...styles.button, ...(outputsView.loading ? styles.disabled : {}) }, disabled: outputsView.loading, onClick: () => { void loadOutputs(outputWorkspaceId) } }, outputsView.loading ? tr('filesLoading') : tr('filesRefresh'))),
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
                    type: 'button', disabled: file.exists === false || (active && preview?.loading),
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
      },
      // Exported only for static/unit inspection by the package's tests.
      _internals: { NS, API, zh, en, draftProblem, normalizeClientConfig, DEFAULT_CONFIG, GenericWorkflowSettings },
    }
  },
})

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import vm from 'node:vm'
import { defaultPluginConfig, normalizePluginConfig, PLUGIN_NAME, PLUGIN_VERSION } from '../src/config.js'
import { evaluateCommandPolicy } from '../src/policy.js'
import { UpdateService, compareVersions, parseVersion, UPDATE_REPOSITORY } from '../src/updater.js'
import { createUiBridge, registerUiRoutes, UI_ROUTES, UI_API_BASE } from '../src/ui-server.js'
import { startRun, submitRun, inspectRun } from '../src/engine.js'
import { makeWorkspace, projectRoot, readJsonFile, readText, writeWorkflow } from './helpers.mjs'

test('plugin config defaults and strict validation preserve 0.2 behavior while exposing real safety/usage switches', () => {
  assert.deepEqual(normalizePluginConfig(undefined), {
    commandPolicy: { default: 'ask', dangerousRules: false },
    subagents: { enabled: false, maxCount: 2, maxConcurrency: 1 },
    usage: { observe: true, budgetWarnTokens: null },
    outputs: { enabled: false, root: '.generic-workflow/runs', template: '{{runId}}', overwrite: 'error' },
  })
  assert.deepEqual(normalizePluginConfig({}), defaultPluginConfig())
  assert.deepEqual(normalizePluginConfig({ commandPolicy: { default: 'ask' }, subagents: { enabled: true }, usage: { budgetWarnTokens: 500 } }), {
    commandPolicy: { default: 'ask', dangerousRules: false },
    subagents: { enabled: true, maxCount: 2, maxConcurrency: 1 },
    usage: { observe: true, budgetWarnTokens: 500 },
    outputs: { enabled: false, root: '.generic-workflow/runs', template: '{{runId}}', overwrite: 'error' },
  })
  assert.equal(normalizePluginConfig({ usage: { observe: false, budgetWarnTokens: null } }).usage.budgetWarnTokens, null)
  const bad = [
    [null, /must be an object/], [[], /must be an object/], [{ nope: true }, /unknown field "nope"/],
    [{ commandPolicy: { default: 'maybe' } }, /commandPolicy\.default/], [{ commandPolicy: { dangerousRules: 'yes' } }, /dangerousRules/],
    [{ subagents: { enabled: 1 } }, /subagents\.enabled/], [{ subagents: { maxCount: 5 } }, /subagents\.maxCount/], [{ subagents: { maxCount: 0 } }, /subagents\.maxCount/],
    [{ subagents: { maxConcurrency: 3 } }, /subagents\.maxConcurrency/], [{ usage: { observe: 'no' } }, /usage\.observe/],
    [{ usage: { budgetWarnTokens: 0 } }, /budgetWarnTokens/], [{ usage: { budgetWarnTokens: 1.5 } }, /budgetWarnTokens/], [{ usage: { budgetWarnTokens: 100000001 } }, /budgetWarnTokens/],
  ]
  for (const [raw, pattern] of bad) {
    assert.throws(() => normalizePluginConfig(raw), (error) => {
      assert.equal(error.code, 'CONFIG_INVALID')
      assert.match(error.message, pattern)
      return true
    })
  }
})

test('plugin command defaults and dangerous rules actually feed policy evaluation and command execution', async (t) => {
  // Unconfigured recipes inherit the plugin-wide default.
  assert.deepEqual(evaluateCommandPolicy({}, { id: 'x' }, 'node', ['ok'], { default: 'ask' }).decision, 'ask')
  assert.equal(evaluateCommandPolicy({}, { id: 'x' }, 'node', ['ok'], { default: 'ask' }).source, 'pluginConfig.commandPolicy.default')
  // A recipe that explicitly configured any policy keeps it.
  assert.equal(evaluateCommandPolicy({ commandPolicy: { default: 'allow', rules: [], configured: true } }, { id: 'x' }, 'node', ['ok'], { default: 'deny' }).decision, 'allow')
  assert.equal(evaluateCommandPolicy({ commandPolicy: { default: 'deny', rules: [], configured: true } }, { id: 'x' }, 'node', ['ok'], { default: 'allow' }).decision, 'deny')
  // Explicit step policy overrides only the fallback, not matching plugin deny rules.
  assert.equal(evaluateCommandPolicy({}, { id: 'x', policy: 'allow' }, 'node', ['ok'], { default: 'deny' }).decision, 'allow')
  const danger = { default: 'allow', dangerousRules: true }
  assert.equal(evaluateCommandPolicy({}, { id: 'x' }, 'rm', ['plain.txt'], danger).decision, 'allow')
  for (const [exe, args] of [['rm', ['-RF', 'folder']], ['C:\\Tools\\RM.EXE', ['--force', 'x']], ['shutdown', ['/s']], ['powershell.exe', ['-Command', 'Remove-Item x']], ['cmd', ['/c', 'del /f x']]]) {
    const verdict = evaluateCommandPolicy({}, { id: 'x', policy: 'allow' }, exe, args, danger)
    assert.equal(verdict.decision, 'deny', `${exe} ${args.join(' ')}`)
    assert.match(verdict.source, /pluginConfig\.dangerousRules/)
  }
  assert.equal(evaluateCommandPolicy({}, { id: 'x' }, 'rm', ['-rf', 'x'], { dangerousRules: false }).decision, 'ask')

  const workspace = await makeWorkspace(t, 'config-engine-')
  await writeWorkflow(workspace, 'echo', { steps: [{ id: 'run', type: 'command', command: [process.execPath], args: ['-e', "require('node:fs').writeFileSync('ran.txt','yes')"] }, { id: 'think', type: 'agent', prompt: 'x' }] }, { trusted: false })
  const asked = await startRun({ workspace, workflow: 'echo', pluginConfig: { commandPolicy: { default: 'ask' } } })
  assert.equal(asked.status, 'failed')
  assert.match(asked.text, /COMMAND_APPROVAL_REQUIRED/)
  await assert.rejects(fs.access(path.join(workspace, 'ran.txt')), { code: 'ENOENT' })
  const allowed = await retryRunFor(workspace, asked.runId, { commandPolicy: { default: 'allow' } })
  assert.equal(allowed.status, 'awaiting_agent')
  assert.equal(await readText(workspace, 'ran.txt'), 'yes')

  await writeWorkflow(workspace, 'danger', { steps: [{ id: 'run', type: 'command', command: [process.execPath], args: ['-e', 'console.log(1)'] }, { id: 'think', type: 'agent', prompt: 'x' }] }, { trusted: false })
  // ndoe is not a built-in pattern; use a copy/alias named rm.exe-like script is
  // unnecessary: the literal rule is tested above. This checks plugin default
  // deny reaches actual execution without spawning.
  const denied = await startRun({ workspace, workflow: 'danger', pluginConfig: { commandPolicy: { default: 'deny' } } })
  assert.equal(denied.status, 'failed')
  assert.match(denied.text, /COMMAND_DENIED.*pluginConfig\.commandPolicy\.default/s)
})

async function retryRunFor(workspace, runId, pluginConfig) {
  const { retryRun } = await import('../src/engine.js')
  return retryRun({ workspace, runId, pluginConfig })
}

test('usage.observe=false degrades honestly without reading; optional budget warning is display-only and never blocks', async (t) => {
  const workspace = await makeWorkspace(t, 'usage-settings-')
  await writeWorkflow(workspace, 'think', { steps: [{ id: 'think', type: 'agent', prompt: 'Say ok.' }] })
  let reads = 0
  const observed = { usage: { observe: false } }
  const disabled = await startRun({ workspace, workflow: 'think', pluginConfig: observed, readUsage: () => { reads += 1; return { uncachedInputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 } } })
  let state = await inspectRun(workspace, disabled.runId)
  assert.equal(reads, 0)
  assert.equal(state.agent.usage.status, 'unavailable')
  assert.match(state.agent.usage.reason, /disabled in plugin settings/)
  let status = await getStatus(workspace, disabled.runId)
  assert.match(status.text, /agentUsage: unavailable \(usage observation is disabled in plugin settings\)$/)

  let total = { uncachedInputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }
  const warnedStart = await startRun({ workspace, workflow: 'think', pluginConfig: { usage: { observe: true, budgetWarnTokens: 10 } }, readUsage: () => total })
  total = { uncachedInputTokens: 12, outputTokens: 3, cacheReadTokens: 1, cacheWriteTokens: 0 }
  const done = await submitRun({ workspace, runId: warnedStart.runId, result: 'ok', pluginConfig: { usage: { budgetWarnTokens: 10 } }, readUsage: () => total })
  assert.equal(done.status, 'completed', 'budget reminder must not block completion')
  state = await inspectRun(workspace, warnedStart.runId)
  assert.deepEqual(state.agent.usage.budget, { warnAtTokens: 10, enforced: false })
  assert.equal(state.agent.usage.totalTokens, 16)
  assert.equal(state.usage.budget.enforced, false)
  status = await getStatus(workspace, warnedStart.runId)
  assert.match(status.text, /total=16 .*budgetNotice=above-warn-threshold\(10\)-not-enforced$/)

  let belowTotal = { uncachedInputTokens: 2, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 }
  const belowStart = await startRun({ workspace, workflow: 'think', pluginConfig: { usage: { budgetWarnTokens: 10 } }, readUsage: () => belowTotal })
  belowTotal = { uncachedInputTokens: 3, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0 }
  await submitRun({ workspace, runId: belowStart.runId, result: 'ok', pluginConfig: { usage: { budgetWarnTokens: 10 } }, readUsage: () => belowTotal })
  const belowStatus = await getStatus(workspace, belowStart.runId)
  assert.doesNotMatch(belowStatus.text, /budgetNotice=/)
  assert.match(belowStatus.text, /total=2 /)
})

async function getStatus(workspace, runId) {
  const { getRunStatus } = await import('../src/engine.js')
  return getRunStatus({ workspace, runId, maxBytes: 1024 })
}

function release(overrides = {}) {
  return {
    tag_name: 'v0.4.0', name: 'Generic Workflow 0.4.0', draft: false, prerelease: false,
    html_url: 'https://github.com/JY129279/dsh-generic-workflow/releases/tag/v0.4.0',
    published_at: '2026-12-24T00:00:00Z', body: 'Bounded subagents and safer updates.\nMore details.',
    assets: [{ name: 'dsh-generic-workflow-0.4.0.tgz', size: 12345, browser_download_url: 'https://github.com/JY129279/dsh-generic-workflow/releases/download/v0.4.0/dsh-generic-workflow-0.4.0.tgz' }],
    ...overrides,
  }
}

function fakeManager({ installed = '0.3.0', source = 'dsh-generic-workflow@0.3.0', update = 'registry', listVersions, updateBundle } = {}) {
  const calls = { list: 0, versions: 0, update: [] }
  return {
    calls,
    async listBundles(options) {
      calls.list += 1
      assert.deepEqual(options, { names: [PLUGIN_NAME] })
      return [{ name: PLUGIN_NAME, version: installed, source, update, enabled: true, removable: true, availability: 'profile' }]
    },
    async listVersions(name) {
      calls.versions += 1
      assert.equal(name, PLUGIN_NAME)
      return listVersions ? listVersions() : { status: 'listed', installed, versions: [{ version: '0.4.0', bundle: true, tags: ['latest'], prerelease: false }] }
    },
    async updateBundle(name, version, options) {
      calls.update.push({ name, version, options })
      return updateBundle ? updateBundle(name, version, options) : { from: installed, to: version, step: 'install', result: { application: 'applied', changed: true, target: name, stage: 'install' } }
    },
  }
}

function fakeFetch(handler) {
  const calls = []
  const impl = async (url, options) => {
    calls.push({ url, options })
    return handler(url, options)
  }
  impl.calls = calls
  return impl
}

test('update checks use only the public HTTPS GitHub Release feed, validate SemVer, and classify network/HTTP/schema failures without changing installs', async () => {
  assert.equal(compareVersions('0.3.0', '0.2.9'), 1)
  assert.equal(compareVersions('0.3.0-rc.2', '0.3.0'), -1)
  assert.equal(compareVersions('v0.4.0', '0.4.0'), 0)
  assert.equal(compareVersions('0.4.0-alpha.2', '0.4.0-alpha.10'), -1)
  assert.equal(parseVersion('v1.2.3-rc.1+build').prerelease[0], 'rc') // build metadata is ignored for precedence
  assert.equal(parseVersion('v1.2.3-rc.1').prerelease[0], 'rc')

  const current = '0.3.0'
  const responses = [
    [release({ tag_name: 'v0.3.0' }), 'up-to-date'],
    [release(), 'available'],
    [release({ tag_name: 'v0.4.0', prerelease: true }), 'error'],
    [release({ tag_name: 'not-semver' }), 'error'],
    [release({ tag_name: 'v0.4.0', draft: true }), 'error'],
  ]
  for (const [payload, expected] of responses) {
    const fetchImpl = fakeFetch(async () => new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } }))
    const service = new UpdateService({ manager: fakeManager(), fetchImpl, currentVersion: current, now: () => new Date('2026-12-23T10:00:00Z') })
    const result = await service.check()
    assert.equal(result.status, expected, JSON.stringify(payload.tag_name))
    assert.equal(result.checkedAt, '2026-12-23T10:00:00.000Z')
    if (expected === 'available') {
      assert.equal(result.latestVersion, '0.4.0')
      assert.equal(result.canApply, true)
      assert.equal(result.notes, 'Bounded subagents and safer updates. More details.')
      assert.equal(result.assets[0].name, 'dsh-generic-workflow-0.4.0.tgz')
      assert.equal(result.releaseUrl, payload.html_url)
    }
  }
  const goodFetch = fakeFetch(async () => new Response(JSON.stringify(release()), { status: 200 }))
  await new UpdateService({ manager: fakeManager(), fetchImpl: goodFetch, currentVersion: current }).check()
  assert.equal(goodFetch.calls.length, 1)
  const call = goodFetch.calls[0]
  assert.equal(call.url, `https://api.github.com/repos/${UPDATE_REPOSITORY}/releases/latest`)
  assert.equal(call.options.method, 'GET')
  assert.equal(call.options.redirect, 'error')
  assert.ok(!('authorization' in Object.fromEntries(Object.entries(call.options.headers).map(([k, v]) => [k.toLowerCase(), v]))), 'must not upload credentials')
  assert.ok(!Object.keys(call.options.headers).some(key => /authorization|cookie|token/i.test(key)))

  const failures = [
    [async () => { throw Object.assign(new Error('fetch failed'), { cause: { code: 'ENOTFOUND' } }) }, 'UPDATE_NETWORK_FAILED', /installed version was not changed/],
    [async () => { throw Object.assign(new Error('timeout'), { name: 'TimeoutError' }) }, 'UPDATE_NETWORK_TIMEOUT', /timed out/],
    [async () => { throw Object.assign(new Error('tls'), { cause: { code: 'CERT_HAS_EXPIRED' } }) }, 'UPDATE_TLS_FAILED', /No insecure download fallback/],
    [async () => new Response('down', { status: 502 }), 'UPDATE_HTTP_FAILED', /HTTP 502/],
    [async () => new Response('{}', { status: 403, headers: { 'x-ratelimit-remaining': '0' } }), 'UPDATE_RATE_LIMITED', /no credentials were sent/],
    [async () => new Response('not json', { status: 200 }), 'UPDATE_INVALID_RELEASE', /not valid JSON/],
  ]
  for (const [handler, code, pattern] of failures) {
    const manager = fakeManager()
    const fetchImpl = fakeFetch(handler)
    const result = await new UpdateService({ manager, fetchImpl, currentVersion: current }).check()
    assert.equal(result.ok, false)
    assert.equal(result.status, 'error')
    assert.equal(result.error.code, code)
    assert.match(result.error.message, pattern)
    assert.equal(manager.calls.update.length, 0)
    assert.equal(fetchImpl.calls.length, 1)
  }
})

test('native registry update loop: check -> apply delegates to pluginManager.updateBundle, handles hot/restart/rollback and refuses unsafe targets', async () => {
  const fetchImpl = fakeFetch(async () => new Response(JSON.stringify(release()), { status: 200 }))
  const manager = fakeManager()
  const service = new UpdateService({ manager, fetchImpl, currentVersion: '0.3.0' })
  const checked = await service.check()
  assert.equal(checked.status, 'available')
  const updated = await service.applyRegistryUpdate('0.4.0', { expectedCurrentVersion: '0.3.0' })
  assert.equal(updated.ok, true)
  assert.equal(updated.status, 'updated-hot')
  assert.equal(updated.from, '0.3.0')
  assert.equal(updated.to, '0.4.0')
  assert.deepEqual(manager.calls.update, [{ name: PLUGIN_NAME, version: '0.4.0', options: {} }])

  // DSH reports restart-required instead of HMR for some compositions.
  const restartManager = fakeManager({ updateBundle: async (name, version) => ({ from: '0.3.0', to: version, step: 'install', result: { application: 'restart-required' } }) })
  const restart = await new UpdateService({ manager: restartManager, currentVersion: '0.3.0' }).applyRegistryUpdate('0.4.0')
  assert.equal(restart.ok, true)
  assert.equal(restart.status, 'restart-required')
  assert.match(restart.message, /restart is required/)

  // Native manager failed but restored the old version.
  const failedManager = fakeManager({ updateBundle: async (name, version) => ({ from: '0.3.0', to: version, step: 'install', result: { application: 'failed' }, restore: { application: 'applied' } }) })
  const failed = await new UpdateService({ manager: failedManager, currentVersion: '0.3.0' }).applyRegistryUpdate('0.4.0')
  assert.equal(failed.ok, false)
  assert.equal(failed.code, 'UPDATE_FAILED')
  assert.match(failed.message, /DSH restored the previous version/)
  assert.equal(failed.native.restore.application, 'applied')

  // Exceptions from native update are surfaced, never reported as success.
  const throwingManager = fakeManager({ updateBundle: async () => { throw new Error('pnpm integrity mismatch') } })
  const thrown = await new UpdateService({ manager: throwingManager, currentVersion: '0.3.0' }).applyRegistryUpdate('0.4.0')
  assert.equal(thrown.ok, false)
  assert.match(thrown.message, /pnpm integrity mismatch/)

  // Registry version validation happens BEFORE updateBundle is called.
  for (const [versions, code, pattern] of [
    [{ status: 'refused', problem: 'network', reason: 'offline' }, 'UPDATE_VERSION_CHECK_FAILED', /offline/],
    [{ status: 'listed', installed: '0.3.0', versions: [] }, 'UPDATE_VERSION_NOT_LISTED', /did not list 0\.4\.0/],
    [{ status: 'listed', installed: '0.3.0', versions: [{ version: '0.4.0', bundle: false }] }, 'UPDATE_UNSAFE_VERSION', /not an acceptable bundle/],
    [{ status: 'listed', installed: '0.3.0', versions: [{ version: '0.4.0', bundle: true, deprecated: 'broken' }] }, 'UPDATE_UNSAFE_VERSION', /deprecated/],
    [{ status: 'listed', installed: '0.3.0', versions: [{ version: '0.4.0', bundle: true, incompatible: { name: PLUGIN_NAME } }] }, 'UPDATE_UNSAFE_VERSION', /incompatible/],
  ]) {
    const guarded = fakeManager({ listVersions: () => versions })
    const result = await new UpdateService({ manager: guarded, currentVersion: '0.3.0' }).applyRegistryUpdate('0.4.0')
    assert.equal(result.ok, false)
    assert.equal(result.code, code)
    assert.match(result.message, pattern)
    assert.equal(guarded.calls.update.length, 0, 'invalid target must never reach updateBundle')
  }
  assert.equal((await new UpdateService({ manager: fakeManager(), currentVersion: '0.3.0' }).applyRegistryUpdate('0.3.0')).code, 'UPDATE_NOT_NEWER')
  assert.equal((await new UpdateService({ manager: fakeManager(), currentVersion: '0.3.0' }).applyRegistryUpdate('latest')).code, 'UPDATE_INVALID_TARGET')
})

test('local link/file and Git installs are check-only in this UI; no self-modifying download or invented Git spec is attempted', async () => {
  const fetchImpl = fakeFetch(async () => new Response(JSON.stringify(release()), { status: 200 }))
  for (const [source, update, pattern] of [
    ['link:/home/dev/dsh-generic-workflow', undefined, /local\/unmanaged source|not a registry package/],
    ['file:/home/dev/Downloads/dsh-generic-workflow-0.2.0.tgz', undefined, /not a registry package/],
    ['github:JY129279/dsh-generic-workflow#abcdef', 'git', /Git-pinned DSH install/],
  ]) {
    const manager = fakeManager({ source, update: update ?? null })
    const service = new UpdateService({ manager, fetchImpl, currentVersion: '0.3.0' })
    const checked = await service.check()
    assert.equal(checked.status, 'available')
    assert.equal(checked.canApply, false)
    assert.match(checked.applyReason, pattern)
    const applied = await service.applyRegistryUpdate('0.4.0', { expectedCurrentVersion: '0.3.0' })
    assert.equal(applied.ok, false)
    assert.equal(applied.code, 'UPDATE_NOT_SUPPORTED')
    assert.equal(manager.calls.update.length, 0)
    assert.equal(manager.calls.versions, 0)
  }
  assert.equal(fetchImpl.calls.length, 3, 'one public metadata check per attempt, never a download')
})

test('UI bridge: state -> validate/save via configEditor -> persisted config reads back; errors never claim saved', async (t) => {
  let raw = {}
  let edits = 0
  const entry = { id: 'generic-workflow' }
  const manager = fakeManager({ source: 'link:/home/dev/dsh-generic-workflow', update: undefined })
  const fetchImpl = fakeFetch(async () => new Response(JSON.stringify(release({ tag_name: 'v0.3.0' })), { status: 200 }))
  const ctx = {
    fiber: { entry },
    get(name) {
      if (name === 'configEditor') return { async edit(received, change) { assert.equal(received, entry); raw = change(raw, {}); edits += 1 } }
      if (name === 'pluginManager') return manager
      return undefined
    },
  }
  // Exercise the real 0.3.0 → 0.4.0 upgrade handshake even though this checkout is 0.4.0.
  assert.equal(PLUGIN_VERSION, '0.9.0')
  const bridge = createUiBridge({ ctx, config: {}, fetchImpl, currentVersion: '0.3.0' })
  const initial = await bridge.getState()
  assert.equal(initial.ok, true)
  assert.equal(initial.meta.version, '0.3.0')
  assert.equal(initial.meta.name, PLUGIN_NAME)
  assert.deepEqual(initial.config, defaultPluginConfig())
  assert.equal(initial.update.native.source, 'link:/home/dev/dsh-generic-workflow')
  assert.equal(initial.update.latestCheck, null)

  const candidate = {
    commandPolicy: { default: 'deny', dangerousRules: true },
    subagents: { enabled: true, maxCount: 4, maxConcurrency: 2 },
    usage: { observe: true, budgetWarnTokens: 5000 },
    outputs: { enabled: true, root: 'outputs', template: '{{workflow}}/{{date}}/{{runId}}', overwrite: 'version' },
  }
  const saved = await bridge.saveConfig(candidate)
  assert.equal(saved.ok, true)
  assert.equal(edits, 1)
  assert.deepEqual(raw.commandPolicy, candidate.commandPolicy)
  assert.deepEqual(raw.subagents, candidate.subagents)
  assert.deepEqual(raw.usage, candidate.usage)
  assert.deepEqual(raw.outputs, candidate.outputs)
  assert.deepEqual((await bridge.getState()).config, candidate)
  const invalid = await bridge.saveConfig({ ...candidate, subagents: { enabled: true, maxCount: 99, maxConcurrency: 1 } })
  assert.equal(invalid.ok, false)
  assert.equal(invalid.error.code, 'CONFIG_INVALID')
  assert.equal(edits, 1, 'invalid candidate is not written')
  const noEditor = createUiBridge({ ctx: { get: () => undefined }, config: candidate })
  const unavailable = await noEditor.saveConfig(candidate)
  assert.equal(unavailable.ok, false)
  assert.equal(unavailable.error.code, 'CONFIG_UNAVAILABLE')
  assert.deepEqual((await noEditor.getState()).config, candidate)

  // Full bridge update handshake requires a successful exact check first.
  assert.equal((await bridge.applyUpdate({ version: '0.4.0' })).code, 'UPDATE_CHECK_REQUIRED')
  const checked = await bridge.checkUpdates()
  assert.equal(checked.status, 'up-to-date')
  assert.equal((await bridge.applyUpdate({ version: '0.4.0' })).code, 'UPDATE_NOT_AVAILABLE')
  assert.equal(manager.calls.update.length, 0)
})

test('registered authenticated routes expose only the scoped operations including the run console and reject malformed/oversized requests', async () => {
  let config = {}
  const entry = { id: 'generic-workflow' }
  const manager = fakeManager()
  const fetchImpl = fakeFetch(async () => new Response(JSON.stringify(release()), { status: 200 }))
  const ctx = {
    fiber: { entry },
    get(name) {
      if (name === 'configEditor') return { async edit(received, change) { config = change(config, {}) } }
      if (name === 'pluginManager') return manager
      return undefined
    },
  }
  const routes = []
  let effects = 0
  let disposed = 0
  const uiCtx = {
    effect(fn) { effects += 1; return fn() },
    connection: {
      fetch: {
        register(spec) { routes.push(spec); return async () => { disposed += 1 } },
      },
    },
  }
  const chatCalls = []
  const chat = {
    getState(sessionId) {
      chatCalls.push(['get', sessionId])
      return { ok: true, visible: sessionId === 'session-1', enabled: false, workflows: sessionId === 'session-1' ? [{ name: 'digest' }] : [] }
    },
    setEnabled({ sessionId, enabled }) {
      chatCalls.push(['set', sessionId, enabled])
      return { ok: true, visible: true, enabled, workflows: [{ name: 'digest' }] }
    },
  }
  const runCalls = []
  const sampleProgress = {
    runId: '20261225-abcdef01', workflow: 'digest', status: 'awaiting_agent', percent: 50, completedSteps: 1, failedSteps: 0,
    totalSteps: 2, activeStepId: 'think', updatedAt: '2026-12-25T00:00:00.000Z', steps: [{ index: 1, id: 'think', type: 'agent', status: 'awaiting_agent' }], outputs: { finalFiles: [], publishedStatus: null, directory: null }, error: null,
  }
  const runs = {
    async getState(sessionId) {
      runCalls.push(['state', sessionId])
      return sessionId === 'session-1'
        ? { ok: true, visible: true, workflows: [{ name: 'digest', description: 'test', inputs: [], stepCount: 2, steps: [{ id: 'collect', type: 'collect' }, { id: 'think', type: 'agent' }] }], run: sampleProgress }
        : { ok: true, visible: false, workflows: [], run: null }
    },
    async start({ sessionId, workflow, inputs }) {
      runCalls.push(['start', sessionId, workflow, inputs])
      return { ok: true, run: sampleProgress, followedUp: true, persisted: true }
    },
    async getStatus({ sessionId, runId }) {
      runCalls.push(['status', sessionId, runId])
      return { ok: true, run: { ...sampleProgress, percent: 100, status: 'completed', completedSteps: 2, activeStepId: null } }
    },
    async cancel({ sessionId, runId }) {
      runCalls.push(['cancel', sessionId, runId])
      return { ok: true, status: 'cancelling', target: 'run', run: { ...sampleProgress, status: 'cancelled', workerStatus: 'cancelled', percent: 33, activeStepId: null } }
    },
    async decideApproval({ sessionId, approvalId, approved }) {
      runCalls.push(['approval', sessionId, approvalId, approved])
      if (approved !== true && approved !== false) return { ok: false, status: 'error', error: { code: 'INVALID_JSON', message: 'approved must be true or false' } }
      return { ok: true, approvalId, decision: approved ? 'approved' : 'rejected' }
    },
  }
  const dispose = registerUiRoutes(uiCtx, { ctx, config: {}, fetchImpl, currentVersion: '0.3.0', chat, runs })
  assert.equal(effects, 1)
  assert.deepEqual(routes.map(route => route.path).sort(), Object.values(UI_ROUTES).sort())
  assert.ok(routes.every(route => route.requestBody === 'buffered' && route.path.startsWith(`${UI_API_BASE}/`)))
  const byPath = Object.fromEntries(routes.map(route => [route.path, route]))
  assert.deepEqual(byPath[UI_ROUTES.state].methods, ['GET'])
  assert.deepEqual(byPath[UI_ROUTES.config].methods, ['POST'])
  assert.deepEqual(byPath[UI_ROUTES.checkUpdates].methods, ['POST'])
  assert.deepEqual(byPath[UI_ROUTES.applyUpdate].methods, ['POST'])
  assert.deepEqual(byPath[UI_ROUTES.outputs].methods, ['GET'])
  assert.deepEqual(byPath[UI_ROUTES.outputContent].methods, ['GET'])
  assert.deepEqual(byPath[UI_ROUTES.chatState].methods, ['GET'])
  assert.deepEqual(byPath[UI_ROUTES.chatToggle].methods, ['POST'])
  assert.deepEqual(byPath[UI_ROUTES.sessionState].methods, ['GET'])
  assert.deepEqual(byPath[UI_ROUTES.sessionToggle].methods, ['POST'])
  assert.deepEqual(byPath[UI_ROUTES.runConsole].methods, ['GET'])
  assert.deepEqual(byPath[UI_ROUTES.runStart].methods, ['POST'])
  assert.deepEqual(byPath[UI_ROUTES.runStatus].methods, ['GET'])
  assert.deepEqual(byPath[UI_ROUTES.runCancel].methods, ['POST'])
  assert.deepEqual(byPath[UI_ROUTES.runApproval].methods, ['POST'])

  const getResponse = await byPath[UI_ROUTES.state].fetch(new Request(`http://127.0.0.1${UI_ROUTES.state}`))
  assert.equal(getResponse.status, 200)
  assert.equal(getResponse.headers.get('cache-control'), 'no-store')
  assert.equal(getResponse.headers.get('x-content-type-options'), 'nosniff')
  assert.equal((await getResponse.json()).config.commandPolicy.default, 'ask')

  const postConfig = (body) => byPath[UI_ROUTES.config].fetch(new Request(`http://127.0.0.1${UI_ROUTES.config}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body }))
  const savedResponse = await postConfig(JSON.stringify({ config: { commandPolicy: { default: 'ask', dangerousRules: true } } }))
  assert.equal(savedResponse.status, 200)
  assert.equal((await savedResponse.json()).ok, true)
  assert.equal(config.commandPolicy.default, 'ask')
  const malformed = await postConfig('{bad')
  assert.equal(malformed.status, 400)
  assert.equal((await malformed.json()).error.code, 'INVALID_JSON')
  const wrongShape = await postConfig('[]')
  assert.equal(wrongShape.status, 400)
  const tooLarge = await postConfig(JSON.stringify({ config: {}, padding: 'x'.repeat(17 * 1024) }))
  assert.equal(tooLarge.status, 413)
  assert.equal((await tooLarge.json()).error.code, 'REQUEST_TOO_LARGE')

  const checkResponse = await byPath[UI_ROUTES.checkUpdates].fetch(new Request(`http://127.0.0.1${UI_ROUTES.checkUpdates}`, { method: 'POST', body: '{}' }))
  const checked = await checkResponse.json()
  assert.equal(checked.status, 'available')
  const mismatch = await byPath[UI_ROUTES.applyUpdate].fetch(new Request(`http://127.0.0.1${UI_ROUTES.applyUpdate}`, { method: 'POST', body: JSON.stringify({ version: '9.9.9' }) }))
  assert.equal((await mismatch.json()).code, 'UPDATE_TARGET_MISMATCH')
  assert.equal(manager.calls.update.length, 0)
  const applied = await byPath[UI_ROUTES.applyUpdate].fetch(new Request(`http://127.0.0.1${UI_ROUTES.applyUpdate}`, { method: 'POST', body: JSON.stringify({ version: '0.4.0' }) }))
  assert.equal((await applied.json()).status, 'updated-hot')
  assert.equal(manager.calls.update.length, 1)

  const visible = await (await byPath[UI_ROUTES.chatState].fetch(new Request(`http://127.0.0.1${UI_ROUTES.chatState}?sessionId=session-1`))).json()
  assert.equal(visible.visible, true)
  assert.equal(visible.enabled, false)
  const hidden = await (await byPath[UI_ROUTES.chatState].fetch(new Request(`http://127.0.0.1${UI_ROUTES.chatState}?sessionId=session-empty`))).json()
  assert.equal(hidden.visible, false)
  assert.deepEqual(hidden.workflows, [])
  const toggled = await (await byPath[UI_ROUTES.chatToggle].fetch(new Request(`http://127.0.0.1${UI_ROUTES.chatToggle}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: 'session-1', enabled: true }) }))).json()
  assert.equal(toggled.ok, true)
  assert.equal(toggled.enabled, true)
  const badToggle = await byPath[UI_ROUTES.chatToggle].fetch(new Request(`http://127.0.0.1${UI_ROUTES.chatToggle}`, { method: 'POST', body: '[]' }))
  assert.equal(badToggle.status, 400)
  assert.equal((await badToggle.json()).error.code, 'INVALID_JSON')
  assert.ok(chatCalls.some(call => call[0] === 'set' && call[1] === 'session-1' && call[2] === true))

  const consoleState = await (await byPath[UI_ROUTES.runConsole].fetch(new Request(`http://127.0.0.1${UI_ROUTES.runConsole}?sessionId=session-1`))).json()
  assert.equal(consoleState.visible, true)
  assert.equal(consoleState.workflows[0].name, 'digest')
  assert.equal(consoleState.run.percent, 50)
  const noConsole = await (await byPath[UI_ROUTES.runConsole].fetch(new Request(`http://127.0.0.1${UI_ROUTES.runConsole}?sessionId=missing`))).json()
  assert.equal(noConsole.visible, false)
  assert.deepEqual(noConsole.workflows, [])
  const started = await (await byPath[UI_ROUTES.runStart].fetch(new Request(`http://127.0.0.1${UI_ROUTES.runStart}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: 'session-1', workflow: 'digest', inputs: { title: 'Weekly' } }) }))).json()
  assert.equal(started.ok, true)
  assert.equal(started.followedUp, true)
  assert.deepEqual(runCalls.find(call => call[0] === 'start'), ['start', 'session-1', 'digest', { title: 'Weekly' }])
  const badStart = await byPath[UI_ROUTES.runStart].fetch(new Request(`http://127.0.0.1${UI_ROUTES.runStart}`, { method: 'POST', body: '[]' }))
  assert.equal(badStart.status, 400)
  assert.equal((await badStart.json()).error.code, 'INVALID_JSON')
  const progressed = await (await byPath[UI_ROUTES.runStatus].fetch(new Request(`http://127.0.0.1${UI_ROUTES.runStatus}?sessionId=session-1&runId=20261225-abcdef01`))).json()
  assert.equal(progressed.ok, true)
  assert.equal(progressed.run.status, 'completed')
  assert.equal(progressed.run.percent, 100)
  assert.deepEqual(runCalls.at(-1), ['status', 'session-1', '20261225-abcdef01'])
  const cancelled = await (await byPath[UI_ROUTES.runCancel].fetch(new Request(`http://127.0.0.1${UI_ROUTES.runCancel}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: 'session-1', runId: '20261225-abcdef01' }) }))).json()
  assert.equal(cancelled.ok, true)
  assert.equal(cancelled.status, 'cancelling')
  assert.equal(cancelled.run.status, 'cancelled')
  assert.deepEqual(runCalls.at(-1), ['cancel', 'session-1', '20261225-abcdef01'])
  const badCancel = await byPath[UI_ROUTES.runCancel].fetch(new Request(`http://127.0.0.1${UI_ROUTES.runCancel}`, { method: 'POST', body: '[]' }))
  assert.equal(badCancel.status, 400)
  assert.equal((await badCancel.json()).error.code, 'INVALID_JSON')
  const approvalRoute = (body) => byPath[UI_ROUTES.runApproval].fetch(new Request(`http://127.0.0.1${UI_ROUTES.runApproval}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }))
  const approved = await (await approvalRoute({ sessionId: 'session-1', approvalId: 'a'.repeat(64), approved: true })).json()
  assert.deepEqual(approved, { ok: true, approvalId: 'a'.repeat(64), decision: 'approved' })
  assert.deepEqual(runCalls.at(-1), ['approval', 'session-1', 'a'.repeat(64), true])
  const rejected = await (await approvalRoute({ sessionId: 'session-1', approvalId: 'b'.repeat(64), approved: false })).json()
  assert.equal(rejected.decision, 'rejected')
  const invalidDecision = await (await approvalRoute({ sessionId: 'session-1', approvalId: 'a'.repeat(64), approved: 'yes' })).json()
  assert.equal(invalidDecision.ok, false)
  assert.equal(invalidDecision.error.code, 'INVALID_JSON')
  const badApproval = await byPath[UI_ROUTES.runApproval].fetch(new Request(`http://127.0.0.1${UI_ROUTES.runApproval}`, { method: 'POST', body: '[]' }))
  assert.equal(badApproval.status, 400)
  assert.equal((await badApproval.json()).error.code, 'INVALID_JSON')
  await dispose()
  assert.equal(disposed, 15, 'all fifteen routes dispose with the plugin effect')
})

test('browser Client module is a self-contained DSH lazy factory with real slot registration, bilingual copy and theme-token-only styling', async () => {
  const code = await readText(projectRoot, 'client.js')
  let loaded
  const sandbox = { window: { __ModuleLoader__: { load(spec) { loaded = spec } } }, fetch: async () => {}, setTimeout, clearTimeout }
  vm.runInNewContext(code, sandbox, { filename: 'client.js' })
  assert.ok(loaded)
  assert.equal(loaded.id, 'dsh-generic-workflow')
  const required = []
  const ReactStub = {
    createElement(type, props, ...children) { return { type, props: props ?? {}, children } },
    useState(initial) { return [initial, () => {}] }, useEffect() {}, useRef(value) { return { current: value } }, useCallback(fn) { return fn },
  }
  const exported = loaded.factory(name => { required.push(name); return name === 'react' ? ReactStub : undefined })
  assert.deepEqual(required, ['react'])
  assert.deepEqual(Array.from(exported.inject), ['slots', 'locale'])
  const registrations = []
  const dictionaries = []
  const disposer = () => {}
  const effects = []
  const ctx = {
    effect(fn) { effects.push(fn()); return effects.at(-1) },
    locale: {
      bind(namespace) { assert.equal(namespace, 'genericWorkflow'); return key => key },
      register(namespace, dicts) { assert.equal(namespace, 'genericWorkflow'); dictionaries.push(dicts); return disposer },
    },
    slots: {
      inject(name, callback) {
        assert.ok(['plugins.bundle.config', 'conversation.input.dock'].includes(name), name)
        return callback()
      },
      register(options, component) { registrations.push({ options, component }); return disposer },
    },
  }
  exported.apply(ctx)
  assert.equal(effects.length, 3)
  assert.equal(dictionaries.length, 1)
  assert.deepEqual(Object.keys(dictionaries[0]).sort(), ['en', 'zh'])
  assert.deepEqual(Object.keys(dictionaries[0].en).sort(), Object.keys(dictionaries[0].zh).sort(), 'both locales cover the same keys')
  assert.ok(dictionaries[0].zh.askHint.includes('绝不 spawn'))
  assert.ok(dictionaries[0].en.applyReason.includes('Why this page will not apply it'))
  assert.equal(registrations.length, 2)
  assert.equal(registrations[0].options.name, 'plugins.bundle.config')
  assert.equal(registrations[0].options.key, 'dsh-generic-workflow')
  assert.equal(registrations[0].options.locale, 'genericWorkflow')
  assert.equal(registrations[0].component, exported._internals.GenericWorkflowSettings)
  assert.equal(registrations[1].options.name, 'conversation.input.dock')
  assert.equal(registrations[1].options.id, 'generic-workflow-run-dock')
  assert.equal(registrations[1].options.order, 10)
  assert.equal(typeof registrations[1].options.label, 'function')
  assert.equal(typeof registrations[1].component, 'function')
  assert.equal(typeof exported._internals.GenericWorkflowRunDock, 'function')
  assert.equal(exported._internals.GenericWorkflowSettings({ view: 'summary' }), null)
  const internals = exported._internals
  const base = defaultPluginConfig()
  assert.deepEqual(JSON.parse(JSON.stringify(internals.normalizeClientConfig({ commandPolicy: { default: 'ask' } }).outputs)), base.outputs, 'rolling HMR tolerates a previous Host response without new sections')
  assert.deepEqual(JSON.parse(JSON.stringify(internals.normalizeClientConfig(undefined))), base)
  const tr = key => key
  assert.equal(internals.draftProblem(base, tr), null)
  assert.equal(internals.draftProblem({ ...base, subagents: { ...base.subagents, maxCount: 5 } }, tr), 'validationCount')
  assert.equal(internals.draftProblem({ ...base, subagents: { ...base.subagents, maxConcurrency: 3 } }, tr), 'validationConcurrency')
  assert.equal(internals.draftProblem({ ...base, usage: { ...base.usage, budgetWarnTokens: 0 } }, tr), 'validationBudget')
  assert.equal(internals.draftProblem({ ...base, usage: { ...base.usage, budgetWarnTokens: 100 } }, tr), null)
  assert.equal(internals.draftProblem(base, tr), null)
  assert.equal(internals.draftProblem({ ...base, outputs: { ...base.outputs, root: '../escape' } }, tr), 'validationOutputsRoot')
  assert.equal(internals.draftProblem({ ...base, outputs: { ...base.outputs, root: 'C:\\outside' } }, tr), 'validationOutputsRoot')
  assert.equal(internals.draftProblem({ ...base, outputs: { ...base.outputs, root: '.generic-workflow/outputs' } }, tr), 'validationOutputsRoot')
  assert.equal(internals.draftProblem({ ...base, outputs: { ...base.outputs, root: 'published', template: '{{unknown}}' } }, tr), 'validationOutputsTemplate')
  assert.equal(internals.draftProblem({ ...base, outputs: { ...base.outputs, enabled: true, root: 'published', template: '{{workflow}}/{{date}}/{{runId}}', overwrite: 'version' } }, tr), null)
  assert.equal(internals.API, '/api/generic-workflow/ui')
  // Run-button human approval: exact argv is shown with quoted boundaries,
  // and the one-shot decision buttons are inline (no allow-policy shortcut).
  const argvText = internals.formatApprovalArgv({ argv: ['C:\\Program Files\\node.exe', '-e', 'two words', 'say "hi"', '--label=[REDACTED]'] })
  assert.equal(argvText, '"C:\\\\Program Files\\\\node.exe" "-e" "two words" "say \\"hi\\"" "--label=[REDACTED]"')
  assert.equal(internals.formatApprovalArgv({ command: 'summary fallback', argv: [] }), 'summary fallback')
  const pendingApproval = { id: 'c'.repeat(64), stepId: 'publish-local', command: 'node ... --label=[REDACTED]', argv: ['node.exe', '-e', 'two words', '--label=[REDACTED]'], policySource: 'steps.publish-local.policy', reason: 'step policy is ask' }
  const approvalPanel = internals.RunDockPanel({
    tr, selected: { name: 'digest', description: 'test', inputs: [], steps: [] }, run: null, active: false, busy: true,
    formValues: {}, onField() {}, onPin() {}, error: null, warning: null, approval: pendingApproval, approvalActing: false, onApprove() {}, onReject() {},
  })
  const flatten = (node) => Array.isArray(node) ? node.flatMap(flatten) : (node && typeof node === 'object' ? [node, ...flatten(node.children ?? [])] : [])
  const approvalNodes = flatten(approvalPanel)
  const approvalBox = approvalNodes.find(node => node.props?.['data-generic-workflow-approval'] === 'pending')
  assert.ok(approvalBox, 'pending approval is rendered as an inline alert dialog')
  assert.equal(approvalBox.props.role, 'alertdialog')
  const approvalButtons = approvalNodes.filter(node => node.type === 'button' && node.props?.['data-generic-workflow-approval-button'])
  assert.deepEqual(approvalButtons.map(node => node.props['data-generic-workflow-approval-button']), ['approve', 'reject'])
  assert.ok(approvalButtons.every(node => node.props.disabled === false && typeof node.props.onClick === 'function'))
  assert.match(JSON.stringify(approvalBox), /\(\\"two words\\"\)|\\"two words\\"/)
  assert.ok(JSON.stringify(approvalBox).includes('runApprovalOnce'))
  assert.ok(JSON.stringify(approvalBox).includes('runApprovalScope'))
  const submittingPanel = internals.RunDockPanel({
    tr, selected: { name: 'digest', description: 'test', inputs: [], steps: [] }, run: null, active: false, busy: true,
    formValues: {}, onField() {}, onPin() {}, error: null, warning: null, approval: pendingApproval, approvalActing: true, onApprove() {}, onReject() {},
  })
  const busyButtons = flatten(submittingPanel).filter(node => node.props?.['data-generic-workflow-approval-button'])
  assert.ok(busyButtons.every(node => node.props.disabled === true), 'both decisions lock while one is being submitted')
  assert.match(JSON.stringify(flatten(submittingPanel).find(node => node.props?.['data-generic-workflow-approval'])), /runApprovalActing/)
  const noApprovalPanel = internals.RunDockPanel({
    tr, selected: { name: 'digest', description: 'test', inputs: [], steps: [] }, run: null, active: false, busy: false,
    formValues: {}, onField() {}, onPin() {}, error: null, warning: null, approval: null, approvalActing: false, onApprove() {}, onReject() {},
  })
  assert.ok(!flatten(noApprovalPanel).some(node => node.props?.['data-generic-workflow-approval']))
  assert.ok(dictionaries[0].zh.askHint.includes('“运行”按钮'))
  assert.ok(dictionaries[0].zh.runApprovalOnce.includes('批准一次'))
  assert.ok(dictionaries[0].en.askHint.includes('Run button'))
  assert.ok(code.includes("api('/run/approval'"))
  // Theme discipline: declarations may use only DSH alias tokens, no raw hex/rgb/hsl colors or third-party UI imports.
  assert.ok(code.includes('var(--dsw-alias-'))
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(code), 'no literal hex palette in client')
  assert.ok(!/\brgba?\(|\bhsla?\(/.test(code), 'no literal rgb/hsl palette in client')
  assert.ok(!code.includes('@deepseek-ai/dsh-client-ui-primitives'))
  assert.ok(!code.includes('document.body'))
  const pkg = await readJsonFile(path.join(projectRoot, 'package.json'))
  assert.equal(pkg.exports['./client'], './client.js')
  assert.deepEqual(pkg.dsh.client, { platform: 'web', immediately: true, inject: ['@deepseek-ai/dsh-client-ui-plugin-manager'] })
  assert.ok(pkg.files.includes('client.js'))
  assert.ok(Array.isArray(pkg.sideEffects) && pkg.sideEffects.includes('./client.js'))
})

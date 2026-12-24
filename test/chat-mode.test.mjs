import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { createHash } from 'node:crypto'
import path from 'node:path'
import {
  CHAT_MAX_PROMPT_BYTES, CHAT_SECTION_NAME, CHAT_SECTION_ORDER,
  createChatController, defaultChatStateDir, loadReadyWorkflows, renderChatPrompt,
} from '../src/chat-mode.js'
import { defaultPluginConfig } from '../src/config.js'
import { listCompletedOutputRecords, readCompletedOutput, startRun, submitRun } from '../src/engine.js'
import { createUiBridge } from '../src/ui-server.js'
import { makeWorkspace, put, readText, writeWorkflow } from './helpers.mjs'

function fakeHost() {
  const agents = new Map()
  const listeners = new Map()
  const ctx = {
    get(name) {
      if (name === 'agents') return { list: () => [...agents.values()], get: id => agents.get(id) }
      if (name === 'workingDirectory') return { get: session => session.cwd }
      return undefined
    },
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, new Set())
      listeners.get(event).add(fn)
      return () => { listeners.get(event)?.delete(fn) }
    },
  }
  return {
    ctx,
    add(agent) { agents.set(agent.id, agent); return agent },
    remove(id) { agents.delete(id) },
    emit(event, payload) { for (const fn of [...(listeners.get(event) ?? [])]) fn(payload) },
    listenerCount() { return [...listeners.values()].reduce((sum, set) => sum + set.size, 0) },
  }
}

function fakeAgent(id, workspace) {
  const sections = []
  return {
    id,
    session: { id, cwd: workspace },
    ctx: {
      systemPrompt: {
        section(spec) {
          const record = { spec, disposed: false }
          sections.push(record)
          return () => { record.disposed = true }
        },
      },
    },
    sections,
  }
}

async function digestTree(root) {
  const out = {}
  const walk = async (dir) => {
    for (const entry of (await fs.readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const absolute = path.join(dir, entry.name)
      if (entry.isDirectory()) await walk(absolute)
      else out[path.relative(root, absolute).replaceAll('\\', '/')] = createHash('sha256').update(await fs.readFile(absolute)).digest('hex')
    }
  }
  await walk(root)
  return out
}

test('finished-workflow catalog: only structurally complete recipes are offered, with metadata only and no hidden defaults', async (t) => {
  const workspace = await makeWorkspace(t, 'chat-ready-')
  assert.deepEqual(loadReadyWorkflows(workspace, defaultPluginConfig()), { workflows: [], skipped: [], total: 0 })
  assert.equal(loadReadyWorkflows(path.join(workspace, 'missing'), defaultPluginConfig()).workflows.length, 0)
  assert.equal(loadReadyWorkflows('', defaultPluginConfig()).workflows.length, 0)

  // A recipe that references a missing template is not finished yet.
  await writeWorkflow(workspace, 'digest', {
    description: 'Daily {{model}} digest\r\nwith a second line',
    inputs: {
      title: { type: 'string', required: true, description: 'Report title' },
      tone: { type: 'string', default: 'brief', description: 'Writing tone' },
      access_token: { type: 'string', secret: true, default: 'HIDDEN-SECRET-DEFAULT' },
    },
    steps: [
      { id: 'think', type: 'agent', prompt: 'Summarize {{inputs.title}}' },
      { id: 'render', type: 'render', template: 'templates/final.md', to: 'digest.md' },
    ],
  })
  let snapshot = loadReadyWorkflows(workspace, defaultPluginConfig())
  assert.equal(snapshot.workflows.length, 0)
  assert.equal(snapshot.total, 1)
  assert.equal(snapshot.skipped[0].code, 'RECIPE_REFERENCE_MISSING')
  assert.equal(renderChatPrompt(snapshot.workflows), '')

  await put(workspace, '.generic-workflow/workflows/templates/final.md', '# {{inputs.title}}\n{{agent}}\n')
  await writeWorkflow(workspace, 'plain', { steps: [{ id: 'think', type: 'agent', prompt: 'Answer briefly.' }] })
  await put(workspace, '.generic-workflow/workflows/broken.json', '{not json')
  await writeWorkflow(workspace, 'wrong-type', { steps: [{ id: 'think', type: 'agent', prompt: 'x' }], inputs: { topic: { type: 'not-a-type' } } })
  snapshot = loadReadyWorkflows(workspace, defaultPluginConfig())
  assert.deepEqual(snapshot.workflows.map(item => item.name), ['digest', 'plain'])
  assert.equal(snapshot.total, 4)
  assert.deepEqual(snapshot.skipped.map(item => item.code).sort(), ['WORKFLOW_INVALID', 'WORKFLOW_JSON_INVALID'])
  const digest = snapshot.workflows[0]
  assert.equal(digest.description, 'Daily {{model}} digest with a second line')
  assert.deepEqual(digest.inputs.map(item => item.name), ['title', 'tone', 'access_token'])
  assert.equal(digest.inputs[2].secret, true)
  assert.equal(Object.hasOwn(digest.inputs[2], 'default'), false, 'secret defaults never enter the prompt catalog')

  const prompt = renderChatPrompt(snapshot.workflows)
  assert.ok(prompt.startsWith('## 对话开关：运行已完成的工作流'))
  assert.match(prompt, /`digest`：Daily \{\{model\}\} digest with a second line/)
  assert.match(prompt, /`title`（string，必填）：Report title/)
  assert.match(prompt, /`tone`（string，可选，默认 "brief"）：Writing tone/)
  assert.match(prompt, /`access_token`（string，可选，secret）/)
  assert.match(prompt, /`plain`（无描述）/)
  assert.match(prompt, /`generic_workflow` 的 `start`/)
  assert.match(prompt, /`awaiting_agent`[\s\S]*`submit`/)
  assert.match(prompt, /`COMMAND_APPROVAL_REQUIRED`[\s\S]*绝不绕过/)
  assert.match(prompt, /不要硬套工作流/)
  assert.ok(!prompt.includes('HIDDEN-SECRET-DEFAULT'))
  assert.ok(Buffer.byteLength(prompt, 'utf8') <= CHAT_MAX_PROMPT_BYTES)

  // Deterministic, bounded listings and no mid-instruction truncation.
  const many = Array.from({ length: 20 }, (_, index) => ({
    name: `flow-${String(index).padStart(2, '0')}`, description: `description-${index} ` + 'x'.repeat(220), inputs: [],
  }))
  const capped = renderChatPrompt(many)
  assert.match(capped, /`flow-15`/)
  assert.ok(!capped.includes('`flow-16`'))
  assert.match(capped, /只展示了 16 个工作流；其余 4 个/)
  assert.ok(capped.trimEnd().endsWith('只需用自然语言说明所选工作流和真实执行结果。'))
  assert.ok(Buffer.byteLength(capped, 'utf8') <= CHAT_MAX_PROMPT_BYTES)
  assert.equal(renderChatPrompt(many, { maxBytes: 200 }), '', 'too-small a budget returns no prompt rather than cutting the rules')
  const oneHugeInputs = [{ name: 'wide', description: 'many inputs', inputs: Array.from({ length: 30 }, (_, i) => ({ name: `input_${i}`, type: 'string', required: false, secret: false })) }]
  const wide = renderChatPrompt(oneHugeInputs)
  assert.match(wide, /另有 6 个输入，请用 generic_workflow list 查看完整声明/)
  assert.ok(Buffer.byteLength(wide, 'utf8') <= CHAT_MAX_PROMPT_BYTES)
  const heavy = [{
    name: 'heavy', description: '说明'.repeat(120),
    inputs: Array.from({ length: 24 }, (_, i) => ({ name: `input_${i}`, type: 'string', required: false, secret: false, default: '默'.repeat(200), description: '述'.repeat(120) })),
  }]
  const compact = renderChatPrompt(heavy)
  assert.match(compact, /`heavy`：说明说明/)
  assert.match(compact, /请用 `generic_workflow list` 查看完整输入声明/)
  assert.ok(Buffer.byteLength(compact, 'utf8') <= CHAT_MAX_PROMPT_BYTES, 'verbose metadata falls back to a compact entry instead of dropping the only workflow')
})

test('conversation switch hides for empty workspaces, registers one live section only when on, and hot-swap preserves its state', async (t) => {
  const workspace = await makeWorkspace(t, 'chat-controller-')
  const stateDir = await makeWorkspace(t, 'chat-state-')
  const host = fakeHost()
  const agent = host.add(fakeAgent('session-1', workspace))
  const now = () => new Date('2026-12-25T01:00:00.000Z')
  let controller = createChatController({ ctx: host.ctx, pluginConfig: defaultPluginConfig(), stateDir, now })
  assert.equal(controller.stateFile, path.join(stateDir, 'chat-mode.json'))
  assert.deepEqual(controller.getState('session-1'), { ok: true, visible: false, enabled: false, workflows: [] })
  assert.deepEqual(controller.getState('not active'), { ok: true, visible: false, enabled: false, workflows: [] })
  assert.equal(controller.setEnabled({ sessionId: 'session-1', enabled: true }).visible, false)
  assert.equal(agent.sections.length, 0, 'no prompt section is registered when no workflow exists')
  await assert.rejects(fs.access(controller.stateFile), { code: 'ENOENT' })
  assert.throws(() => controller.setEnabled({ sessionId: 'bad id', enabled: true }), { code: 'SESSION_ID_INVALID' })
  assert.throws(() => controller.setEnabled({ sessionId: 'session-1', enabled: 'yes' }), { code: 'CHAT_TOGGLE_INVALID' })
  assert.throws(() => controller.setEnabled({ sessionId: 'session-2', enabled: true }), { code: 'SESSION_NOT_ACTIVE' })

  await writeWorkflow(workspace, 'daily', {
    description: 'Daily {{model}} report', inputs: { topic: { type: 'string', required: true } },
    steps: [{ id: 'think', type: 'agent', prompt: 'Write about {{inputs.topic}}' }],
  })
  assert.deepEqual(controller.getState('session-1'), {
    ok: true, visible: true, enabled: false, workflows: [{ name: 'daily', description: 'Daily {{model}} report', inputs: 1 }],
  })
  const on = controller.setEnabled({ sessionId: 'session-1', enabled: true })
  assert.equal(on.visible, true)
  assert.equal(on.enabled, true)
  assert.equal(on.persisted, true)
  assert.equal(controller.attachmentCount(), 1)
  assert.equal(agent.sections.length, 1)
  const first = agent.sections[0].spec
  assert.equal(first.name, CHAT_SECTION_NAME)
  assert.equal(first.order, CHAT_SECTION_ORDER)
  assert.equal(first.interpolate, false, 'workflow metadata containing {{...}} must stay literal')
  assert.equal(first.replacement, '')
  assert.equal(first.retirement, '')
  assert.equal(typeof first.text, 'function')
  assert.match(first.text({}), /`daily`：Daily \{\{model\}\} report/)
  assert.equal(controller.promptForSession('session-1'), first.text({}))
  const persisted = JSON.parse(await readText(stateDir, 'chat-mode.json'))
  assert.deepEqual(Object.keys(persisted.sessions), ['session-1'])
  assert.equal(persisted.sessions['session-1'].enabled, true)
  assert.equal(persisted.sessions['session-1'].updatedAt, '2026-12-25T01:00:00.000Z')

  // The section callback is dynamic: recipes created after the switch was turned on appear on the next step.
  await writeWorkflow(workspace, 'weekly', { description: 'Weekly rollup', steps: [{ id: 'think', type: 'agent', prompt: 'Weekly' }] })
  assert.match(first.text({}), /`weekly`：Weekly rollup/)
  assert.equal(agent.sections.length, 1, 'adding recipes does not duplicate the section')

  // Hot update: the old plugin instance unwinds, the new instance re-attaches to the same live conversation.
  controller.dispose()
  assert.equal(agent.sections[0].disposed, true)
  assert.equal(controller.attachmentCount(), 0)
  assert.equal(host.listenerCount(), 0)
  controller = createChatController({ ctx: host.ctx, pluginConfig: defaultPluginConfig(), stateDir, now })
  assert.equal(controller.attachmentCount(), 1)
  assert.equal(agent.sections.length, 2)
  assert.equal(agent.sections[1].disposed, false)
  assert.match(agent.sections[1].spec.text({}), /`daily`[\s\S]*`weekly`/)
  assert.equal(controller.getState('session-1').enabled, true)

  // Turn off, turn back on; a newly created agent attaches, a disposed agent detaches.
  const off = controller.setEnabled({ sessionId: 'session-1', enabled: false })
  assert.equal(off.enabled, false)
  assert.equal(off.persisted, true)
  assert.equal(agent.sections[1].disposed, true)
  assert.equal(controller.attachmentCount(), 0)
  assert.equal(controller.promptForSession('session-1'), '')
  assert.deepEqual(JSON.parse(await readText(stateDir, 'chat-mode.json')).sessions, {})
  controller.setEnabled({ sessionId: 'session-1', enabled: true })
  assert.equal(controller.attachmentCount(), 1)
  const second = host.add(fakeAgent('session-2', workspace))
  host.emit('agent/created', { agent: second })
  assert.equal(controller.attachmentCount(), 1, 'a newly opened conversation starts with its own switch off')
  assert.equal(second.sections.length, 0)
  const secondOn = controller.setEnabled({ sessionId: 'session-2', enabled: true })
  assert.equal(secondOn.enabled, true)
  assert.equal(controller.attachmentCount(), 2)
  assert.equal(second.sections.length, 1)
  assert.match(second.sections[0].spec.text({}), /`daily`[\s\S]*`weekly`/)
  host.emit('agent/disposed', { agent: second })
  assert.equal(controller.attachmentCount(), 1)
  assert.equal(second.sections[0].disposed, true)
  // Reopening that same conversation restores its persisted ON switch.
  const reopened = host.add(fakeAgent('session-2', workspace))
  host.emit('agent/created', { agent: reopened })
  assert.equal(controller.attachmentCount(), 2)
  assert.equal(reopened.sections.length, 1)
  assert.match(reopened.sections[0].spec.text({}), /`daily`[\s\S]*`weekly`/)
  controller.dispose()
  assert.equal(controller.attachmentCount(), 0)
  controller.dispose() // idempotent
  assert.equal(typeof defaultChatStateDir(), 'string')
})

test('UI bridge exposes the conversation switch defensively and reports unavailable/invalid input without inventing a control', async (t) => {
  const workspace = await makeWorkspace(t, 'chat-bridge-')
  const stateDir = await makeWorkspace(t, 'chat-bridge-state-')
  const host = fakeHost()
  host.add(fakeAgent('session-1', workspace))
  const chat = createChatController({ ctx: host.ctx, stateDir })
  const bridge = createUiBridge({ ctx: host.ctx, chat, currentVersion: '0.4.0' })
  assert.deepEqual(await bridge.getChatState({ sessionId: 'session-1' }), { ok: true, visible: false, enabled: false, workflows: [] })
  const noChat = createUiBridge({ ctx: host.ctx, currentVersion: '0.4.0' })
  assert.deepEqual(await noChat.getChatState({ sessionId: 'session-1' }), { ok: true, visible: false, enabled: false, workflows: [] })
  assert.equal((await noChat.setChatEnabled({ sessionId: 'session-1', enabled: true })).error.code, 'CHAT_MODE_UNAVAILABLE')
  assert.equal((await bridge.setChatEnabled({ sessionId: 'bad id', enabled: true })).error.code, 'SESSION_ID_INVALID')
  assert.equal((await bridge.setChatEnabled({ sessionId: 'session-1', enabled: 'true' })).error.code, 'CHAT_TOGGLE_INVALID')
  assert.equal((await bridge.setChatEnabled({ sessionId: 'missing', enabled: true })).error.code, 'SESSION_NOT_ACTIVE')
  chat.dispose()
})

test('hot update boundary: rebuilding/switching the plugin side leaves finished recipes, run products and published copies byte-identical and usable', async (t) => {
  const workspace = await makeWorkspace(t, 'chat-update-data-')
  const stateDir = await makeWorkspace(t, 'chat-update-state-')
  const outputSettings = { root: 'deliveries', template: '{{workflow}}/{{runId}}', overwrite: 'version' }
  await writeWorkflow(workspace, 'report', {
    description: 'Make a short report',
    inputs: { topic: { type: 'string', required: true } },
    outputs: outputSettings,
    steps: [
      { id: 'think', type: 'agent', prompt: 'Write about {{inputs.topic}}' },
      { id: 'save', type: 'write', to: 'report.md', content: '# {{inputs.topic}}\n\n{{agent}}\n' },
    ],
  })
  const paused = await startRun({ workspace, workflow: 'report', inputs: { topic: 'Release stability' } })
  assert.equal(paused.status, 'awaiting_agent', paused.text)
  const done = await submitRun({ workspace, runId: paused.runId, result: 'Existing product stays intact.' })
  assert.equal(done.status, 'completed', done.text)
  const baseline = await digestTree(workspace)
  const recipeRel = '.generic-workflow/workflows/report.json'
  const runProductRel = `.generic-workflow/runs/${paused.runId}/report.md`
  const publishedRel = `deliveries/report/${paused.runId}/report.md`
  assert.ok(Object.keys(baseline).includes(recipeRel))
  assert.ok(Object.keys(baseline).includes(runProductRel))
  assert.ok(Object.keys(baseline).includes(publishedRel))
  assert.match(await readText(workspace, publishedRel), /Existing product stays intact/)

  // The old plugin instance owns an ON switch in the live conversation.
  const host = fakeHost()
  const agent = host.add(fakeAgent('session-update', workspace))
  const oldPlugin = createChatController({ ctx: host.ctx, stateDir })
  assert.equal(oldPlugin.getState('session-update').visible, true)
  oldPlugin.setEnabled({ sessionId: 'session-update', enabled: true })
  assert.match(agent.sections[0].spec.text({}), /`report`/)

  // DSH/Market replaces only the installed plugin package. Simulate the
  // plugin-side lifecycle (dispose old registrations, load a fresh instance)
  // while the workspace remains untouched.
  oldPlugin.dispose()
  const updatedPlugin = createChatController({ ctx: host.ctx, stateDir })
  assert.equal(updatedPlugin.attachmentCount(), 1)
  assert.match(agent.sections[1].spec.text({}), /`report`/)
  assert.deepEqual(await digestTree(workspace), baseline, 'plugin lifecycle must not rewrite or delete any recipe/product bytes')

  // Existing products remain discoverable and previewable after the plugin swap.
  const records = await listCompletedOutputRecords({ workspace })
  assert.equal(records.length, 1)
  assert.equal(records[0].runId, paused.runId)
  assert.equal(records[0].outputs.published.status, 'published')
  const runPreview = await readCompletedOutput({ workspace, runId: paused.runId, file: 'report.md', maxBytes: 1024 })
  const publishedPreview = await readCompletedOutput({ workspace, runId: paused.runId, file: 'published:report.md', maxBytes: 1024 })
  assert.match(runPreview.preview, /Existing product stays intact/)
  assert.match(publishedPreview.preview, /Existing product stays intact/)
  assert.deepEqual(await digestTree(workspace), baseline)

  // The new version can still run the unchanged recipe again and creates a new, separate output.
  const again = await startRun({ workspace, workflow: 'report', inputs: { topic: 'Second run' }, pluginConfig: { subagents: { enabled: false } } })
  assert.equal(again.status, 'awaiting_agent', again.text)
  const againDone = await submitRun({ workspace, runId: again.runId, result: 'New version output.' })
  assert.equal(againDone.status, 'completed', againDone.text)
  const after = await digestTree(workspace)
  for (const [file, hash] of Object.entries(baseline)) assert.equal(after[file], hash, `pre-existing file changed: ${file}`)
  assert.ok(Object.keys(after).some(file => file !== publishedRel && file.startsWith('deliveries/report/') && file.endsWith('report.md')))
  updatedPlugin.dispose()
})

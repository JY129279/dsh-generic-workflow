import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { createSessionSwitch } from '../src/session-switch.js'
import { createRunConsole } from '../src/ui-runner.js'
import { createUiBridge } from '../src/ui-server.js'
import { apply as applyPlugin } from '../index.js'
import { makeWorkspace, readJsonFile, readText, put, writeWorkflow } from './helpers.mjs'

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
      return () => listeners.get(event)?.delete(fn)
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

function fakeAgent(id, workspace = process.cwd()) {
  const restrictions = []
  return {
    id,
    session: { id, cwd: workspace },
    restrictions,
    ctx: {
      tools: {
        restrict(filter) {
          const record = { filter, disposed: false }
          restrictions.push(record)
          return () => { record.disposed = true }
        },
      },
    },
  }
}

test('conversation switch: defaults off, hides the tool for each live agent, persists choices and restores after reload', async (t) => {
  const stateDir = await makeWorkspace(t, 'switch-state-')
  const host = fakeHost()
  const agent = host.add(fakeAgent('session-1'))
  const controller = createSessionSwitch({ ctx: host.ctx, stateDir })
  assert.equal(controller.stateFile, path.join(stateDir, 'session-switch.json'))
  assert.equal(controller.isEnabled('session-1'), false)
  assert.equal(controller.restrictionCount(), 1)
  assert.deepEqual(agent.restrictions[0].filter, { deny: ['generic_workflow'] })

  const enabled = controller.setEnabled({ sessionId: 'session-1', enabled: true })
  assert.equal(enabled.ok, true)
  assert.equal(enabled.enabled, true)
  assert.equal(enabled.persisted, true)
  assert.equal(controller.restrictionCount(), 0)
  assert.equal(agent.restrictions[0].disposed, true)
  const saved = await readJsonFile(controller.stateFile)
  assert.equal(saved.sessions['session-1'].enabled, true)

  const reloaded = createSessionSwitch({ ctx: host.ctx, stateDir })
  assert.equal(reloaded.isEnabled('session-1'), true)
  assert.equal(reloaded.restrictionCount(), 0)
  assert.equal(reloaded.setEnabled({ sessionId: 'session-1', enabled: false }).enabled, false)
  assert.equal(reloaded.restrictionCount(), 1)
  assert.equal(agent.restrictions.at(-1).disposed, false)

  const next = host.add(fakeAgent('session-2'))
  host.emit('agent/created', { agent: next })
  assert.equal(reloaded.restrictionCount(), 2)
  assert.deepEqual(next.restrictions[0].filter, { deny: ['generic_workflow'] })

  host.emit('agent/disposed', { agent: next })
  assert.equal(reloaded.restrictionCount(), 1)
  reloaded.dispose()
  assert.equal(reloaded.restrictionCount(), 0)
  assert.equal(agent.restrictions.at(-1).disposed, true)
  controller.dispose()
  assert.equal(host.listenerCount(), 0)
})

test('conversation switch migrates legacy opt-ins without deleting the legacy file', async (t) => {
  const stateDir = await makeWorkspace(t, 'switch-legacy-')
  await put(stateDir, 'chat-mode.json', `${JSON.stringify({ version: 1, sessions: { legacy: { enabled: true, updatedAt: '2026-12-25T00:00:00.000Z' } } })}\n`)
  const controller = createSessionSwitch({ ctx: fakeHost().ctx, stateDir })
  assert.equal(controller.isEnabled('legacy'), true)
  assert.match(await readText(stateDir, 'chat-mode.json'), /"legacy"/)
})

test('run console exposes and enforces the conversation switch before starting a run', async (t) => {
  const workspace = await makeWorkspace(t, 'switch-run-')
  const stateDir = await makeWorkspace(t, 'switch-run-state-')
  await writeWorkflow(workspace, 'one', { steps: [{ id: 'think', type: 'agent', prompt: 'Answer briefly.' }] })
  const host = fakeHost()
  const agent = host.add(fakeAgent('session-run', workspace))
  const switchController = createSessionSwitch({ ctx: host.ctx, stateDir })
  const console = createRunConsole({ ctx: host.ctx, pluginConfig: {}, stateDir, sessionSwitch: switchController })

  const off = await console.getState('session-run')
  assert.equal(off.ok, true)
  assert.equal(off.enabled, false)
  assert.equal(off.visible, true, 'recipe visibility is metadata; the switch controls use')
  await assert.rejects(() => console.start({ sessionId: 'session-run', workflow: 'one', inputs: {} }), { code: 'SESSION_PLUGIN_DISABLED' })

  switchController.setEnabled({ sessionId: 'session-run', enabled: true })
  assert.equal((await console.getState('session-run')).enabled, true)
  await assert.rejects(() => console.start({ sessionId: 'session-run', workflow: 'missing', inputs: {} }), { code: 'WORKFLOW_NOT_READY' })
  assert.equal(agent.restrictions[0].disposed, true)
  console.dispose()
  switchController.dispose()
})

test('UI bridge defers to the conversation switch and rejects malformed toggles', async (t) => {
  const stateDir = await makeWorkspace(t, 'switch-bridge-')
  const host = fakeHost()
  host.add(fakeAgent('session-1'))
  const switchController = createSessionSwitch({ ctx: host.ctx, stateDir })
  const bridge = createUiBridge({ ctx: host.ctx, config: {}, sessionSwitch: switchController })
  assert.deepEqual(await bridge.getSessionSwitch({ sessionId: 'session-1' }), { ok: true, sessionId: 'session-1', enabled: false })
  assert.equal((await bridge.setSessionSwitch({ sessionId: 'session-1', enabled: true })).enabled, true)
  assert.equal((await bridge.setSessionSwitch({ sessionId: 'session-1', enabled: 'yes' })).error.code, 'SESSION_TOGGLE_INVALID')
  assert.equal((await bridge.setSessionSwitch({ sessionId: 'bad id', enabled: true })).error.code, 'SESSION_ID_INVALID')
  switchController.dispose()
})

test('plugin entry registers the model tool and a conversation guard that denies disabled sessions only', async (t) => {
  const root = await makeWorkspace(t, 'switch-entry-')
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = root
  try {
    const host = fakeHost()
    host.add(fakeAgent('session-1'))
    const registered = []
    const guards = []
    const cleanups = []
    const ctx = {
      ...host.ctx,
      tools: {
        register(tool) { registered.push(tool); return () => {} },
        guard(fn) { guards.push(fn); return () => {} },
      },
      effect(fn) { const dispose = fn(); if (typeof dispose === 'function') cleanups.push(dispose) },
    }
    applyPlugin(ctx, {})
    assert.equal(registered.length, 1)
    assert.equal(registered[0].name, 'generic_workflow')
    const denied = guards[0]({ name: 'generic_workflow', agent: { id: 'session-1' } })
    assert.match(denied.reason, /turned off for this conversation/)
    assert.equal(guards[0]({ name: 'generic_workflow', agent: { id: 'session-2' } })?.reason !== undefined, true)
    assert.equal(guards[0]({ name: 'read_file', agent: { id: 'session-1' } }), undefined)
    for (const dispose of cleanups.reverse()) dispose()
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
  }
})

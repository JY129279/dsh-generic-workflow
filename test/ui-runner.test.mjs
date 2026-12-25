import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import {
  DETACHED_AGENT_OUTPUT_SCHEMA, RUN_RECORD_VERSION, buildDetachedAgentPrompt, createRunConsole, summarizeRunState,
} from '../src/ui-runner.js'
import { inspectRun } from '../src/engine.js'
import { makeWorkspace, readText, waitFor, writeWorkflow } from './helpers.mjs'

function fakeHost(workspace, { startError = null } = {}) {
  const agents = new Map()
  const activations = []
  const resolvers = []
  const subagents = {
    getProvider(name) { return name === 'spawn' ? { name } : undefined },
    async startActivation(request) {
      activations.push(request)
      // Match the installed DSH provider contract: the direct child has
      // absolute depth 1, so maxDepth must allow level 1 (depth 2 stays denied).
      if (request.maxDepth !== undefined && request.maxDepth < 1) {
        throw Object.assign(new Error(`subagent depth 1 exceeds maxDepth ${request.maxDepth}`), { code: 'DEPTH_EXCEEDED' })
      }
      if (startError) throw startError
      let resolveResult
      let rejectResult
      const result = new Promise((resolve, reject) => { resolveResult = resolve; rejectResult = reject })
      request.signal?.addEventListener('abort', () => rejectResult(Object.assign(new Error('aborted'), { code: 'ABORT_ERR' })), { once: true })
      resolvers.push({ resolve: value => resolveResult({ stopReason: 'completed', structured: { result: value } }), reject: error => rejectResult(error) })
      return { childId: `child-test-${activations.length}`, result, dispose: async () => {} }
    },
  }
  const ctx = {
    get(name) {
      if (name === 'agents') return { list: () => [...agents.values()], get: id => agents.get(id) }
      if (name === 'workingDirectory') return { get: session => session.cwd }
      if (name === 'subagents') return subagents
      if (name === 'sessionProjections') return { stateOf: () => ({ totals: { uncachedInputTokens: 10, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 } }) }
      return undefined
    },
  }
  return {
    ctx,
    activations,
    resolvers,
    completeChild(index, text) { resolvers[index].resolve(text) },
    failChild(index, error) { resolvers[index].reject(error) },
    add(agent) { agents.set(agent.id, agent); return agent },
    agent(id, cwd = workspace) {
      const followups = []
      return { id, session: { id, cwd }, followups, followup(message) { followups.push(message) } }
    },
  }
}

async function readyWorkflow(workspace) {
  await writeWorkflow(workspace, 'progress', {
    description: 'Progress projection test',
    inputs: {
      title: { type: 'string', required: true },
      count: { type: 'integer', required: false, default: 2 },
      token: { type: 'string', secret: true },
    },
    steps: [
      { id: 'collect', type: 'write', to: 'input.txt', content: 'Title={{inputs.title}}' },
      { id: 'think', type: 'agent', prompt: 'Summarize {{steps.collect.text}}' },
      { id: 'save', type: 'write', to: 'result.md', content: '# {{inputs.title}}\n{{agent}}\n' },
    ],
  })
}

test('progress projection: real step statuses, weighted in-progress percent, terminal clamping, outputs only and no secret leakage', () => {
  const base = {
    runId: '20261225-abcdef01', workflow: 'progress', status: 'awaiting_agent', createdAt: '2026-12-25T00:00:00Z', updatedAt: '2026-12-25T00:00:02Z',
    inputs: { title: 'private title', token: 'TOP-SECRET-NEVER-EXPOSE' },
    steps: [
      { id: 'collect', type: 'write', status: 'completed', attempts: 1, startedAt: '2026-12-25T00:00:00Z', finishedAt: '2026-12-25T00:00:01Z' },
      { id: 'think', type: 'agent', status: 'awaiting_agent', attempts: 1, startedAt: '2026-12-25T00:00:01Z' },
      { id: 'save', type: 'write', status: 'pending', attempts: 0 },
    ],
    agent: { prompt: 'SECRET PROMPT BODY' }, error: null, outputs: { finalFiles: [], published: { status: 'pending' } },
  }
  const awaiting = summarizeRunState(base, { now: Date.parse('2026-12-25T00:00:03Z') })
  assert.equal(awaiting.status, 'awaiting_agent')
  assert.equal(awaiting.completedSteps, 1)
  assert.equal(awaiting.totalSteps, 3)
  assert.equal(awaiting.activeStepId, 'think')
  assert.equal(awaiting.percent, 50, 'one completed step plus half credit for the active model step of three')
  assert.equal(awaiting.steps[0].durationMs, 1000)
  assert.equal(awaiting.steps[1].status, 'awaiting_agent')
  assert.equal(awaiting.steps[1].elapsedMs, 2000)
  assert.equal(awaiting.steps[2].status, 'pending')
  assert.equal(awaiting.failedSteps, 0)
  const encoded = JSON.stringify(awaiting)
  assert.ok(!encoded.includes('TOP-SECRET-NEVER-EXPOSE'))
  assert.ok(!encoded.includes('SECRET PROMPT BODY'))
  assert.ok(!encoded.includes('private title'))
  assert.ok(!Object.hasOwn(awaiting, 'inputs'))
  assert.ok(!Object.hasOwn(awaiting, 'agent'))

  const completed = summarizeRunState({
    ...base, status: 'completed', completedAt: '2026-12-25T00:00:04Z',
    steps: base.steps.map((step, index) => ({ ...step, status: 'completed', finishedAt: `2026-12-25T00:00:0${index + 2}Z` })),
    outputs: { finalFiles: [{ path: 'result.md', bytes: 10 }], published: { status: 'published', directory: 'deliveries/progress/run' } },
  })
  assert.equal(completed.percent, 100)
  assert.equal(completed.completedSteps, 3)
  assert.equal(completed.activeStepId, null)
  assert.deepEqual(JSON.parse(JSON.stringify(completed.outputs)), { finalFiles: ['result.md'], publishedStatus: 'published', directory: 'deliveries/progress/run' })

  const failedPublish = summarizeRunState({
    ...base, status: 'failed', error: { stepId: 'outputs', code: 'OUTPUT_COLLISION', message: 'destination exists' },
    steps: base.steps.map(step => ({ ...step, status: 'completed' })), outputs: { finalFiles: [{ path: 'result.md' }], published: { status: 'failed' } },
  })
  assert.equal(failedPublish.failedSteps, 0)
  assert.equal(failedPublish.percent, 99, 'a failed run is never projected as 100% complete')
  assert.deepEqual(JSON.parse(JSON.stringify(failedPublish.error)), { code: 'OUTPUT_COLLISION', message: 'destination exists' })

  const failedStep = summarizeRunState({ ...base, status: 'failed', steps: [base.steps[0], { id: 'think', type: 'agent', status: 'failed', error: { code: 'X', message: 'bad\nthing' } }, base.steps[2]] })
  assert.equal(failedStep.failedSteps, 1)
  assert.equal(failedStep.percent, 33)
  assert.equal(failedStep.steps[1].error.message, 'bad thing')
  assert.equal(failedStep.activeStepId, null)
  assert.throws(() => summarizeRunState(null), { code: 'STATE_CORRUPT' })
})

test('generated prompt is only for an isolated workflow child: structured result, no tools, no main-conversation references', () => {
  const prompt = buildDetachedAgentPrompt({ workflow: 'progress', runId: '20261225-abcdef01', stepId: 'think', prompt: 'Summarize the prepared facts.' })
  assert.match(prompt, /^你是“通用工作流”为一次本地运行单独启动的隔离执行智能体。/)
  assert.match(prompt, /不要调用任何工具，不要向用户提问，不要引用或修改任何主对话内容/)
  assert.match(prompt, /`progress`[\s\S]*步骤 `think`[\s\S]*`20261225-abcdef01`/)
  assert.match(prompt, /\{"result":"<最终答案>"\}/)
  assert.match(prompt, /--- 工作流步骤提示开始 ---\nSummarize the prepared facts\.\n--- 工作流步骤提示结束 ---/)
  assert.deepEqual(JSON.parse(JSON.stringify(DETACHED_AGENT_OUTPUT_SCHEMA)), {
    type: 'object', additionalProperties: false, required: ['result'],
    properties: { result: { type: 'string', description: 'The complete final answer text for the workflow prompt.' } },
  })
  assert.ok(!prompt.includes('generic_workflow'))
  assert.ok(!prompt.includes('`submit`'))
  assert.ok(!prompt.includes('followup'))
})

test('run console starts a real recipe locally, hands only the paused step to an isolated native child, projects progress, notifies via durable state and never queues a main-conversation message', async (t) => {
  const workspace = await makeWorkspace(t, 'runner-live-')
  const stateDir = await makeWorkspace(t, 'runner-state-')
  await readyWorkflow(workspace)
  const host = fakeHost(workspace)
  const agent = host.add(host.agent('session-run', workspace))
  const console = createRunConsole({ ctx: host.ctx, pluginConfig: {}, stateDir })
  assert.equal(console.stateFile, path.join(stateDir, 'ui-runs.json'))
  const empty = await console.getState('session-run')
  assert.equal(empty.visible, true)
  assert.equal(empty.run, null)
  assert.deepEqual(empty.workflows[0].steps.map(step => step.id), ['collect', 'think', 'save'])
  assert.deepEqual(Object.keys(empty.workflows[0].inputs[0]).sort(), ['name', 'required', 'secret', 'type'])
  assert.equal((await console.getState('missing')).visible, false)
  await assert.rejects(() => console.start({ sessionId: 'bad id', workflow: 'progress', inputs: { title: 'x' } }), { code: 'SESSION_ID_INVALID' })
  await assert.rejects(() => console.start({ sessionId: 'missing', workflow: 'progress', inputs: { title: 'x' } }), { code: 'SESSION_NOT_ACTIVE' })
  await assert.rejects(() => console.start({ sessionId: 'session-run', workflow: 'progress', inputs: [] }), { code: 'INPUT_INVALID' })
  await assert.rejects(() => console.start({ sessionId: 'session-run', workflow: 'progress', inputs: {} }), { code: 'INPUT_REQUIRED' })
  await assert.rejects(() => console.start({ sessionId: 'session-run', workflow: 'progress', inputs: { title: 'x', count: 'two' } }), { code: 'INPUT_INVALID' })
  await assert.rejects(() => console.start({ sessionId: 'session-run', workflow: 'missing', inputs: { title: 'x' } }), { code: 'WORKFLOW_NOT_READY' })
  await assert.rejects(() => console.start({ sessionId: 'session-run', workflow: 'progress', inputs: { title: 'x', padding: 'y'.repeat(70 * 1024) } }), { code: 'INPUT_TOO_LARGE' })
  assert.equal(agent.followups.length, 0)
  assert.equal(host.activations.length, 0)

  const started = await console.start({ sessionId: 'session-run', workflow: 'progress', inputs: { title: 'Quarterly', token: 'TOP-SECRET' } })
  assert.equal(started.ok, true)
  assert.equal(started.persisted, true)
  assert.equal(started.run.workflow, 'progress')
  assert.equal(started.run.status, 'awaiting_agent')
  assert.equal(started.run.workerStatus, 'running')
  assert.equal(started.run.percent, 50)
  assert.equal(started.run.completedSteps, 1)
  assert.equal(started.run.totalSteps, 3)
  assert.equal(started.run.activeStepId, 'think')
  assert.deepEqual(started.run.steps.map(step => [step.id, step.status]), [['collect', 'completed'], ['think', 'awaiting_agent'], ['save', 'pending']])
  assert.ok(!JSON.stringify(started).includes('TOP-SECRET'))
  assert.equal(agent.followups.length, 0, 'the main conversation agent is never woken or given a user-role instruction')
  await waitFor(() => host.activations.length === 1)
  assert.equal(host.activations.length, 1)
  const activation = host.activations[0]
  assert.equal(activation.provider, 'spawn')
  assert.equal(activation.delivery, 'caller')
  assert.equal(activation.maxDepth, 1, 'a direct child is depth 1; one level is allowed and deeper delegation remains capped')
  assert.equal(activation.parent, agent)
  assert.equal(activation.outputSchema, DETACHED_AGENT_OUTPUT_SCHEMA)
  assert.ok(activation.signal)
  assert.match(activation.prompt[0].text, /隔离执行智能体/)
  assert.match(activation.prompt[0].text, /Summarize Title=Quarterly/)
  assert.match(activation.prompt[0].text, new RegExp(started.run.runId))
  await waitFor(() => fs.readFile(path.join(workspace, '.generic-workflow', 'runs', started.run.runId, 'input.txt'), 'utf8').then(text => text === 'Title=Quarterly'))
  assert.equal(await readText(workspace, `.generic-workflow/runs/${started.run.runId}/input.txt`), 'Title=Quarterly')

  const persisted = JSON.parse(await readText(stateDir, 'ui-runs.json'))
  assert.equal(persisted.version, RUN_RECORD_VERSION)
  assert.equal(persisted.sessions['session-run'].runId, started.run.runId)
  assert.deepEqual(Object.keys(persisted.sessions), ['session-run'])
  assert.ok(!JSON.stringify(persisted).includes('TOP-SECRET'))
  await assert.rejects(() => console.start({ sessionId: 'session-run', workflow: 'progress', inputs: { title: 'Duplicate' } }), { code: 'RUN_IN_PROGRESS' })
  assert.equal(agent.followups.length, 0)
  assert.equal(host.activations.length, 1, 'a rejected duplicate start never starts another child')

  const stateBefore = await console.getState('session-run')
  assert.equal(stateBefore.run.runId, started.run.runId)
  assert.equal(stateBefore.run.percent, 50)
  assert.equal(stateBefore.run.workerStatus, 'running')
  const polled = await console.getStatus({ sessionId: 'session-run', runId: started.run.runId })
  assert.equal(polled.run.status, 'awaiting_agent')
  assert.equal(polled.run.workerStatus, 'running')
  await assert.rejects(() => console.getStatus({ sessionId: 'session-run', runId: 'wrong-run' }), { code: 'RUN_NOT_TRACKED' })
  await assert.rejects(() => console.getStatus({ sessionId: 'missing' }), { code: 'SESSION_NOT_ACTIVE' })

  // The isolated child returns only the structured answer; the Host submits it to the durable run and projects completion.
  host.completeChild(0, 'A compact generated result.')
  await waitFor(async () => (await console.getStatus({ sessionId: 'session-run' })).run.status === 'completed')
  const done = await console.getStatus({ sessionId: 'session-run' })
  assert.equal(done.run.status, 'completed')
  assert.equal(done.run.percent, 100)
  assert.equal(done.run.workerStatus, 'done')
  assert.equal(done.run.completedSteps, 3)
  assert.equal(done.run.failedSteps, 0)
  assert.deepEqual(done.run.steps.map(step => step.status), ['completed', 'completed', 'completed'])
  assert.ok(done.run.outputs.finalFiles.includes('result.md'))
  assert.match(await readText(workspace, `.generic-workflow/runs/${started.run.runId}/result.md`), /A compact generated result/)
  const state = await inspectRun(workspace, started.run.runId)
  assert.equal(state.status, 'completed')
  assert.equal(state.agent.submitted, true)
  assert.equal(agent.followups.length, 0, 'completion is observed from durable state, not by messaging the main agent')
  const hiddenAgain = await console.getState('missing')
  assert.equal(hiddenAgain.run, null)

  // Hot-reload boundary after completion: a new controller reads the same durable run and does not start another child.
  console.dispose()
  const reloaded = createRunConsole({ ctx: host.ctx, pluginConfig: {}, stateDir })
  const afterReload = await reloaded.getState('session-run')
  assert.equal(afterReload.run.runId, started.run.runId)
  assert.equal(afterReload.run.status, 'completed')
  assert.equal(host.activations.length, 1)

  // Completed runs allow a fresh run; the old run and its product remain intact.
  const second = await reloaded.start({ sessionId: 'session-run', workflow: 'progress', inputs: { title: 'Again' } })
  assert.equal(second.run.status, 'awaiting_agent')
  assert.notEqual(second.run.runId, started.run.runId)
  await waitFor(() => host.activations.length === 2)
  host.completeChild(1, 'Second completed result.')
  await waitFor(async () => (await reloaded.getStatus({ sessionId: 'session-run' })).run.status === 'completed')
  assert.equal(agent.followups.length, 0)
  assert.match(await readText(workspace, `.generic-workflow/runs/${started.run.runId}/result.md`), /A compact generated result/)
  reloaded.dispose()
  await assert.rejects(() => reloaded.start({ sessionId: 'session-run', workflow: 'progress', inputs: { title: 'Disposed' } }), { code: 'RUN_CONSOLE_DISPOSED' })
})

test('run console reports real failed steps without queueing the model, and ask policy still fails closed', async (t) => {
  const workspace = await makeWorkspace(t, 'runner-fail-')
  const stateDir = await makeWorkspace(t, 'runner-fail-state-')
  await writeWorkflow(workspace, 'broken-command', {
    steps: [
      { id: 'run', type: 'command', command: [process.execPath], args: ['-e', 'process.exit(3)'] },
      { id: 'think', type: 'agent', prompt: 'never reached' },
    ],
  })
  await writeWorkflow(workspace, 'needs-approval', {
    commandPolicy: { default: 'ask' },
    steps: [
      { id: 'guarded', type: 'command', command: [process.execPath], args: ['-e', "require('node:fs').writeFileSync('should-not-exist.txt','x')"] },
      { id: 'think', type: 'agent', prompt: 'never reached' },
    ],
  })
  const host = fakeHost(workspace)
  const agent = host.add(host.agent('session-fail', workspace))
  const console = createRunConsole({ ctx: host.ctx, pluginConfig: {}, stateDir })
  const failed = await console.start({ sessionId: 'session-fail', workflow: 'broken-command', inputs: {} })
  assert.equal(failed.ok, true)
  assert.equal(failed.run.status, 'failed')
  assert.equal(failed.run.percent, 0)
  assert.equal(failed.run.failedSteps, 1)
  assert.equal(failed.run.steps[0].status, 'failed')
  assert.equal(failed.run.steps[1].status, 'pending')
  assert.ok(failed.run.error?.code)
  assert.equal(agent.followups.length, 0, 'failed local runs do not wake the model')
  assert.equal(host.activations.length, 0, 'failed local runs never start an agent child')
  assert.equal((await console.getStatus({ sessionId: 'session-fail' })).run.status, 'failed')

  const denied = await console.start({ sessionId: 'session-fail', workflow: 'needs-approval', inputs: {} })
  assert.equal(denied.run.status, 'failed')
  assert.equal(denied.run.error.code, 'COMMAND_APPROVAL_REQUIRED')
  assert.equal(denied.run.steps[0].status, 'failed')
  assert.equal(agent.followups.length, 0)
  assert.equal(host.activations.length, 0)
  await assert.rejects(fs.access(path.join(workspace, 'should-not-exist.txt')), { code: 'ENOENT' })
})

test('cancel aborts only the isolated worker, projects a real cancelled state and allows a fresh run without touching the main agent', async (t) => {
  const workspace = await makeWorkspace(t, 'runner-cancel-')
  const stateDir = await makeWorkspace(t, 'runner-cancel-state-')
  await readyWorkflow(workspace)
  const host = fakeHost(workspace)
  const agent = host.add(host.agent('session-cancel', workspace))
  const console = createRunConsole({ ctx: host.ctx, pluginConfig: {}, stateDir })
  const started = await console.start({ sessionId: 'session-cancel', workflow: 'progress', inputs: { title: 'Cancel me' } })
  await waitFor(() => host.activations.length === 1)
  const activation = host.activations[0]
  assert.equal(activation.signal.aborted, false)
  const active = await console.getStatus({ sessionId: 'session-cancel', runId: started.run.runId })
  assert.equal(active.run.status, 'awaiting_agent')
  assert.equal(active.run.workerStatus, 'running')

  const cancelled = await console.cancel({ sessionId: 'session-cancel', runId: started.run.runId })
  assert.equal(cancelled.ok, true)
  assert.equal(cancelled.status, 'cancelling')
  assert.equal(cancelled.target, 'run')
  assert.equal(activation.signal.aborted, true, 'the native child receives the abort signal')
  assert.equal(cancelled.run.runId, started.run.runId)
  assert.equal(cancelled.run.status, 'cancelled')
  assert.equal(cancelled.run.workerStatus, 'cancelled')
  assert.equal(cancelled.run.error.code, 'RUN_CANCELLED')
  assert.equal(cancelled.run.percent, 33, 'only completed local work counts after cancellation')
  assert.equal(cancelled.run.completedSteps, 1)
  assert.equal(cancelled.run.activeStepId, null)
  assert.deepEqual(cancelled.run.steps.map(step => [step.id, step.status]), [['collect', 'completed'], ['think', 'cancelled'], ['save', 'pending']])
  const after = await console.getStatus({ sessionId: 'session-cancel' })
  assert.equal(after.run.status, 'cancelled')
  assert.equal(agent.followups.length, 0, 'cancelling never sends a message to the main agent')
  assert.equal(host.activations.length, 1)
  await assert.rejects(fs.access(path.join(workspace, `.generic-workflow/runs/${started.run.runId}/result.md`)), { code: 'ENOENT' })
  const reloadedCancelled = createRunConsole({ ctx: host.ctx, pluginConfig: {}, stateDir })
  const persistedCancelled = await reloadedCancelled.getState('session-cancel')
  assert.equal(persistedCancelled.run.status, 'cancelled')
  assert.equal(persistedCancelled.run.workerStatus, 'cancelled')
  assert.equal(persistedCancelled.run.steps[1].status, 'cancelled')
  reloadedCancelled.dispose()

  // A cancelled run does not block a fresh run; the old run stays cancelled and is not deleted.
  const second = await console.start({ sessionId: 'session-cancel', workflow: 'progress', inputs: { title: 'Try again' } })
  assert.notEqual(second.run.runId, started.run.runId)
  assert.equal(second.run.status, 'awaiting_agent')
  assert.equal(second.run.workerStatus, 'running')
  await waitFor(() => host.activations.length === 2)
  host.completeChild(1, 'Fresh completed result.')
  await waitFor(async () => (await console.getStatus({ sessionId: 'session-cancel' })).run.status === 'completed')
  const oldState = await inspectRun(workspace, started.run.runId)
  assert.equal(oldState.status, 'awaiting_agent', 'underlying durable state is not forged into completed; cancellation is a truthful worker projection')
  assert.match(await readText(workspace, `.generic-workflow/runs/${second.run.runId}/result.md`), /Fresh completed result/)
  assert.equal(agent.followups.length, 0)

  // Cancel on an already terminal run is a harmless no-op.
  const noop = await console.cancel({ sessionId: 'session-cancel', runId: second.run.runId })
  assert.equal(noop.ok, true)
  assert.equal(noop.status, 'not-active')
  assert.equal(noop.run.status, 'completed')
  await assert.rejects(() => console.cancel({ sessionId: 'session-cancel', runId: 'not-this-run' }), { code: 'RUN_NOT_TRACKED' })
  await assert.rejects(() => console.cancel({ sessionId: 'missing' }), { code: 'SESSION_NOT_ACTIVE' })
  console.dispose()
})

test('native activation failure projects the active step as failed with a stable duration and actionable error, never fake progress', async (t) => {
  const workspace = await makeWorkspace(t, 'runner-native-fail-')
  const stateDir = await makeWorkspace(t, 'runner-native-fail-state-')
  await readyWorkflow(workspace)
  const host = fakeHost(workspace, { startError: Object.assign(new Error('provider route unavailable'), { code: 'NO_ROUTE' }) })
  const agent = host.add(host.agent('session-native-fail', workspace))
  const console = createRunConsole({ ctx: host.ctx, pluginConfig: {}, stateDir })
  const started = await console.start({ sessionId: 'session-native-fail', workflow: 'progress', inputs: { title: 'Failure projection' } })
  assert.equal(started.run.status, 'awaiting_agent')
  await waitFor(async () => (await console.getStatus({ sessionId: 'session-native-fail' })).run.status === 'failed')
  const failed = (await console.getStatus({ sessionId: 'session-native-fail', runId: started.run.runId })).run
  assert.equal(failed.status, 'failed')
  assert.equal(failed.workerStatus, 'failed')
  assert.equal(failed.error.code, 'SUBAGENT_START_FAILED')
  assert.match(failed.error.message, /spawn.*NO_ROUTE.*provider route unavailable/)
  assert.equal(failed.percent, 33, 'only genuinely completed steps count after the worker fails')
  assert.equal(failed.completedSteps, 1)
  assert.equal(failed.failedSteps, 1)
  assert.equal(failed.activeStepId, null)
  assert.deepEqual(failed.steps.map(step => [step.id, step.status]), [['collect', 'completed'], ['think', 'failed'], ['save', 'pending']])
  assert.equal(failed.steps[1].error.code, 'SUBAGENT_START_FAILED')
  assert.match(failed.steps[1].error.message, /provider route unavailable/)
  assert.ok(Number.isFinite(failed.steps[1].durationMs) && failed.steps[1].durationMs >= 0)
  assert.ok(!('elapsedMs' in failed.steps[1]), 'a terminal failure must not keep counting elapsed time')
  const again = (await console.getStatus({ sessionId: 'session-native-fail' })).run
  assert.equal(again.steps[1].durationMs, failed.steps[1].durationMs, 'projected duration is stable after failure')
  assert.ok(!failed.outputs.finalFiles.includes('result.md'))
  assert.equal(agent.followups.length, 0)
  const durable = await inspectRun(workspace, started.run.runId)
  assert.equal(durable.status, 'awaiting_agent', 'the engine state is not rewritten by a presentation-only worker failure')
  console.dispose()
  const reloaded = createRunConsole({ ctx: host.ctx, pluginConfig: {}, stateDir })
  const interrupted = (await reloaded.getState('session-native-fail')).run
  assert.equal(interrupted.status, 'failed')
  assert.equal(interrupted.workerStatus, 'interrupted')
  assert.equal(interrupted.error.code, 'AGENT_WORKER_INTERRUPTED')
  assert.equal(interrupted.steps[1].status, 'failed')
  assert.equal(interrupted.steps[1].error.code, 'AGENT_WORKER_INTERRUPTED')
  assert.equal(interrupted.failedSteps, 1)
  reloaded.dispose()
})

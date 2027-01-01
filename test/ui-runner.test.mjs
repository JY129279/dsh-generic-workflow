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
      resolvers.push({ resolve: value => resolveResult({ stopReason: 'completed', output: [{ type: 'text', text: JSON.stringify({ result: value }) }] }), reject: error => rejectResult(error) })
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
  assert.equal(activation.outputSchema, undefined)
  assert.match(activation.prompt[0].text, /只返回一个符合下面 JSON Schema 的 JSON 值/)
  assert.match(activation.prompt[0].text, /"result"/)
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

test('run console reports real failed steps without queueing the model; default ask pauses for the Run-button approval channel', async (t) => {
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
    inputs: { token: { type: 'string', secret: true }, marker: { type: 'string', required: true } },
    steps: [
      { id: 'guarded', type: 'command', command: [process.execPath], args: ['-e', "require('node:fs').writeFileSync(process.argv[1],'approved')", '{{inputs.marker}}', '--label={{inputs.token}}', 'two words', '--flag=value'] },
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

  const secret = 'TOP-SECRET-APPROVAL-ARGUMENT'
  const approvedMarker = 'approved-once.txt'
  let startSettled = false
  const approving = console.start({ sessionId: 'session-fail', workflow: 'needs-approval', inputs: { marker: approvedMarker, token: secret } }).then((value) => {
    startSettled = true
    return value
  })
  await waitFor(async () => (await console.getState('session-fail')).approval !== null)
  assert.equal(startSettled, false, 'the start request waits while the exact command is awaiting the human')
  const waiting = await console.getState('session-fail')
  const approval = waiting.approval
  assert.match(approval.id, /^[a-f0-9]{64}$/)
  assert.equal(approval.stepId, 'guarded')
  assert.equal(approval.argv[0], process.execPath)
  assert.ok(approval.argv.includes(approvedMarker))
  assert.ok(approval.argv.includes('--label=[REDACTED]'), 'declared secrets are redacted in argv')
  assert.ok(approval.argv.includes('two words'), 'argument boundaries are retained for review')
  assert.ok(approval.argv.includes('--flag=value'))
  assert.match(approval.policySource, /steps\.guarded\.policy|commandPolicy/)
  assert.equal(JSON.stringify(waiting).includes(secret), false, 'the pending approval never returns a declared secret')
  await assert.rejects(fs.access(path.join(workspace, approvedMarker)), { code: 'ENOENT' })
  await assert.rejects(() => console.decideApproval({ sessionId: 'another-session', approvalId: approval.id, approved: true }), { code: 'APPROVAL_NOT_PENDING' })
  await assert.rejects(() => console.decideApproval({ sessionId: 'session-fail', approvalId: approval.id, approved: 'yes' }), { code: 'INVALID_JSON' })
  await assert.rejects(() => console.decideApproval({ sessionId: 'session-fail', approvalId: 'not-an-id', approved: true }), { code: 'APPROVAL_ID_INVALID' })
  assert.equal((await console.getState('session-fail')).approval.id, approval.id, 'invalid or cross-session decisions do not consume or grant approval')
  assert.equal(startSettled, false)
  const decision = await console.decideApproval({ sessionId: 'session-fail', approvalId: approval.id, approved: true })
  assert.deepEqual(decision, { ok: true, approvalId: approval.id, decision: 'approved' })
  await assert.rejects(() => console.decideApproval({ sessionId: 'session-fail', approvalId: approval.id, approved: true }), { code: 'APPROVAL_NOT_PENDING' })
  const approved = await approving
  assert.equal(approved.ok, true)
  assert.equal(approved.run.status, 'awaiting_agent')
  assert.equal(approved.run.steps[0].status, 'completed')
  assert.equal(await readText(workspace, approvedMarker), 'approved')
  assert.equal((await console.getState('session-fail')).approval, null)
  const approvedState = await inspectRun(workspace, approved.run.runId)
  assert.equal(approvedState.steps[0].metrics.policyDecision, 'ask')
  assert.equal(approvedState.steps[0].metrics.approval, 'approved-once')
  const frozenRecipe = JSON.parse(await readText(workspace, `.generic-workflow/runs/${approved.run.runId}/workflow.json`))
  assert.equal(frozenRecipe.commandPolicy.default, 'ask', 'approval grants one command, not a policy rewrite')
  await assert.rejects(fs.access(path.join(workspace, '.generic-workflow', 'approvals')), { code: 'ENOENT' })
  assert.equal(agent.followups.length, 0)
  await waitFor(() => host.activations.length === 1)
  const persisted = await readText(stateDir, 'ui-runs.json')
  assert.equal(persisted.includes(secret), false)
  assert.equal(persisted.includes(approval.id), false, 'pending approval capabilities are never persisted')
  assert.equal(persisted.includes('two words'), false)
  await console.cancel({ sessionId: 'session-fail' })

  // Rejecting the first command fails closed: nothing spawns and the agent is not reached.
  const rejectedMarker = 'rejected.txt'
  const rejecting = console.start({ sessionId: 'session-fail', workflow: 'needs-approval', inputs: { marker: rejectedMarker, token: secret } })
  await waitFor(async () => (await console.getState('session-fail')).approval !== null)
  const rejectRequest = (await console.getState('session-fail')).approval
  assert.equal((await console.decideApproval({ sessionId: 'session-fail', approvalId: rejectRequest.id, approved: false })).decision, 'rejected')
  const denied = await rejecting
  assert.equal(denied.run.status, 'failed')
  assert.equal(denied.run.error.code, 'COMMAND_APPROVAL_REJECTED')
  assert.equal(denied.run.steps[0].status, 'failed')
  assert.equal((await console.getState('session-fail')).approval, null)
  await assert.rejects(fs.access(path.join(workspace, rejectedMarker)), { code: 'ENOENT' })
  assert.equal(host.activations.length, 1, 'a rejected command never starts the agent worker')
  assert.equal(agent.followups.length, 0)

  // Cancelling while awaiting approval counts as denial and projects cancelled.
  const cancelledMarker = 'cancelled-while-pending.txt'
  const cancelling = console.start({ sessionId: 'session-fail', workflow: 'needs-approval', inputs: { marker: cancelledMarker, token: secret } })
  await waitFor(async () => (await console.getState('session-fail')).approval !== null)
  const cancelled = await console.cancel({ sessionId: 'session-fail' })
  assert.equal(cancelled.ok, true)
  assert.equal(cancelled.status, 'cancelling')
  const cancelledStart = await cancelling
  assert.equal(cancelledStart.run.status, 'cancelled')
  assert.equal(cancelledStart.run.steps[0].status, 'cancelled')
  assert.equal((await console.getState('session-fail')).approval, null)
  await assert.rejects(fs.access(path.join(workspace, cancelledMarker)), { code: 'ENOENT' })
  assert.equal(host.activations.length, 1)
  assert.equal(agent.followups.length, 0)
  console.dispose()
})

test('Run-button approval also covers ask commands after the isolated agent; approve, reject and cancel stay truthful', async (t) => {
  const workspace = await makeWorkspace(t, 'runner-submit-approval-')
  const stateDir = await makeWorkspace(t, 'runner-submit-approval-state-')
  await writeWorkflow(workspace, 'after-agent', {
    commandPolicy: { default: 'ask' },
    inputs: { marker: { type: 'string', required: true } },
    steps: [
      { id: 'think', type: 'agent', prompt: 'Return a short answer.' },
      { id: 'publish-local', type: 'command', command: [process.execPath], args: ['-e', "require('node:fs').writeFileSync(process.argv[1],'after-agent-approved')", '{{inputs.marker}}'] },
    ],
  })
  const host = fakeHost(workspace)
  const agent = host.add(host.agent('session-after', workspace))
  const console = createRunConsole({ ctx: host.ctx, pluginConfig: {}, stateDir })
  t.after(() => console.dispose())

  // Approve a post-agent command: the child result was already submitted, but
  // the ask command starts only after the explicit human decision.
  const allowedMarker = 'after-approved.txt'
  const started = await console.start({ sessionId: 'session-after', workflow: 'after-agent', inputs: { marker: allowedMarker } })
  assert.equal(started.run.status, 'awaiting_agent')
  await waitFor(() => host.activations.length === 1)
  host.completeChild(0, 'The isolated answer.')
  await waitFor(async () => (await console.getStatus({ sessionId: 'session-after', runId: started.run.runId })).approval !== null)
  const active = await console.getStatus({ sessionId: 'session-after', runId: started.run.runId })
  assert.equal(active.run.status, 'running')
  assert.equal(active.run.workerStatus, 'running')
  assert.equal(active.approval.stepId, 'publish-local')
  assert.ok(active.approval.argv.includes(allowedMarker))
  assert.equal(active.run.outputs.finalFiles.length, 0)
  await assert.rejects(fs.access(path.join(workspace, allowedMarker)), { code: 'ENOENT' })
  await console.decideApproval({ sessionId: 'session-after', approvalId: active.approval.id, approved: true })
  await waitFor(async () => (await console.getStatus({ sessionId: 'session-after', runId: started.run.runId })).run.status === 'completed')
  assert.equal(await readText(workspace, allowedMarker), 'after-agent-approved')
  const allowedState = await inspectRun(workspace, started.run.runId)
  assert.equal(allowedState.steps[1].metrics.policyDecision, 'ask')
  assert.equal(allowedState.steps[1].metrics.approval, 'approved-once')
  assert.equal(agent.followups.length, 0)

  // Reject the same post-agent command in a new run: durable run fails with
  // the engine's real code and that second marker is never created.
  const rejectedMarker = 'after-rejected.txt'
  const second = await console.start({ sessionId: 'session-after', workflow: 'after-agent', inputs: { marker: rejectedMarker } })
  await waitFor(() => host.activations.length === 2)
  host.completeChild(1, 'Another isolated answer.')
  await waitFor(async () => (await console.getStatus({ sessionId: 'session-after', runId: second.run.runId })).approval !== null)
  const rejectedRequest = (await console.getStatus({ sessionId: 'session-after', runId: second.run.runId })).approval
  await console.decideApproval({ sessionId: 'session-after', approvalId: rejectedRequest.id, approved: false })
  await waitFor(async () => (await console.getStatus({ sessionId: 'session-after', runId: second.run.runId })).run.status === 'failed')
  const rejected = (await console.getStatus({ sessionId: 'session-after', runId: second.run.runId })).run
  assert.equal(rejected.error.code, 'COMMAND_APPROVAL_REJECTED')
  assert.equal(rejected.steps[1].status, 'failed')
  assert.equal(rejected.approval, undefined)
  await assert.rejects(fs.access(path.join(workspace, rejectedMarker)), { code: 'ENOENT' })

  // Cancelling a pending post-agent approval must stay cancelled even after
  // submitRun resolves with the engine's failed step a moment later.
  const cancelledMarker = 'after-cancelled.txt'
  const third = await console.start({ sessionId: 'session-after', workflow: 'after-agent', inputs: { marker: cancelledMarker } })
  await waitFor(() => host.activations.length === 3)
  host.completeChild(2, 'Third isolated answer.')
  await waitFor(async () => (await console.getStatus({ sessionId: 'session-after', runId: third.run.runId })).approval !== null)
  const cancelled = await console.cancel({ sessionId: 'session-after', runId: third.run.runId })
  assert.equal(cancelled.run.status, 'cancelled')
  assert.equal(cancelled.run.steps[1].status, 'cancelled')
  await waitFor(async () => (await inspectRun(workspace, third.run.runId)).status === 'failed')
  const stillCancelled = await console.getStatus({ sessionId: 'session-after', runId: third.run.runId })
  assert.equal(stillCancelled.run.status, 'cancelled', 'late submit completion does not overwrite the user cancellation')
  assert.equal(stillCancelled.run.workerStatus, 'cancelled')
  assert.equal(stillCancelled.run.error.code, 'RUN_CANCELLED')
  assert.equal(stillCancelled.approval, null)
  await assert.rejects(fs.access(path.join(workspace, cancelledMarker)), { code: 'ENOENT' })
  const thirdState = await inspectRun(workspace, third.run.runId)
  assert.equal(thirdState.steps[1].status, 'failed')
  assert.equal(thirdState.steps[1].error.code, 'COMMAND_APPROVAL_REJECTED', 'the engine never records an approval that was not granted')
  assert.equal(host.activations.length, 3)
  assert.equal(agent.followups.length, 0)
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

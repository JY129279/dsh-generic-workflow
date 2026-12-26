import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { startRun, submitRun, getRunStatus, retryRun, inspectRunTrace, lintWorkflow, inspectRun, agentUsageSummary } from '../src/engine.js'
import { makeWorkspace, put, writeWorkflow, readRunState } from './helpers.mjs'
import { approvalFingerprint, evaluateCommandPolicy } from '../src/policy.js'

async function markerWorkflow(workspace, extra = {}) {
  await put(workspace, 'scripts/mark.mjs', "import fs from 'node:fs'; fs.writeFileSync(process.argv[2], 'ran'); console.log('marker-ok')\n")
  return {
    steps: [
      { id: 'write_marker', type: 'command', command: [process.execPath, 'scripts/mark.mjs'], args: ['{{workspace}}/marker.txt'], ...extra },
      { id: 'think', type: 'agent', prompt: 'Say ok.', maxBytes: 512 },
    ],
  }
}

test('policy: deny rule wins over step allow and never spawns the command', async (t) => {
  const workspace = await makeWorkspace(t, 'policy-deny-')
  const definition = await markerWorkflow(workspace, { policy: 'allow' })
  definition.commandPolicy = { default: 'allow', rules: [{ decision: 'deny', executable: path.basename(process.execPath), argsAny: ['marker.txt'] }] }
  await writeWorkflow(workspace, 'guarded', definition)
  const result = await startRun({ workspace, workflow: 'guarded' })
  assert.match(result.text, /status: failed/)
  assert.match(result.text, /COMMAND_DENIED/)
  const state = await inspectRun(workspace, result.runId)
  assert.equal(state.status, 'failed')
  assert.equal(state.error.stepId, 'write_marker')
  await assert.rejects(fs.access(path.join(workspace, 'marker.txt')), { code: 'ENOENT' })
})

test('policy: ask fails closed without an interactive callback', async (t) => {
  const workspace = await makeWorkspace(t, 'policy-ask-')
  await writeWorkflow(workspace, 'askme', await markerWorkflow(workspace, { policy: 'ask' }))
  const result = await startRun({ workspace, workflow: 'askme' })
  assert.match(result.text, /status: failed/)
  assert.match(result.text, /COMMAND_APPROVAL_REQUIRED/)
  assert.match(result.text, /no interactive approval channel/)
  await assert.rejects(fs.access(path.join(workspace, 'marker.txt')), { code: 'ENOENT' })
})

test('policy: interactive approve runs once; rememberApproved is scoped to the same session', async (t) => {
  const workspace = await makeWorkspace(t, 'policy-approve-')
  await writeWorkflow(workspace, 'askme', await markerWorkflow(workspace, { policy: 'ask' }))
  let calls = 0
  const approve = async (request) => { calls += 1; assert.equal(request.stepId, 'write_marker'); return calls === 1 ? 'once' : false }
  const first = await startRun({ workspace, workflow: 'askme', sessionId: 'session-A', rememberApproved: true, approve })
  assert.equal(first.status, 'awaiting_agent')
  assert.equal(calls, 1)
  assert.equal(await fs.readFile(path.join(workspace, 'marker.txt'), 'utf8'), 'ran')
  await fs.rm(path.join(workspace, 'marker.txt'))
  // Same session: remembered fingerprint, callback must not be called again.
  const second = await startRun({ workspace, workflow: 'askme', sessionId: 'session-A', approve: async () => { throw new Error('must not ask again') } })
  assert.equal(second.status, 'awaiting_agent')
  assert.equal(calls, 1)
  const state2 = await inspectRun(workspace, second.runId)
  assert.equal(state2.steps[0].metrics.approval, 'approved-remembered')
  // Different session: no inherited approval.
  await fs.rm(path.join(workspace, 'marker.txt'))
  const third = await startRun({ workspace, workflow: 'askme', sessionId: 'session-B', approve: async () => false })
  assert.equal(third.status, 'failed')
  assert.match(third.text, /COMMAND_APPROVAL_REJECTED/)
  await assert.rejects(fs.access(path.join(workspace, 'marker.txt')), { code: 'ENOENT' })
})

test('usage: provider totals are snapshotted as an interval and shown by status; missing reader degrades', async (t) => {
  const workspace = await makeWorkspace(t, 'usage-')
  await writeWorkflow(workspace, 'think', { steps: [{ id: 'think', type: 'agent', prompt: 'Say ok.' }] })
  let totals = { uncachedInputTokens: 100, outputTokens: 20, cacheReadTokens: 5, cacheWriteTokens: 1 }
  const started = await startRun({ workspace, workflow: 'think', readUsage: () => totals, usageSource: 'fake-provider' })
  assert.equal(started.status, 'awaiting_agent')
  let state = await inspectRun(workspace, started.runId)
  assert.equal(state.agent.usage.status, 'measuring')
  totals = { uncachedInputTokens: 180, outputTokens: 45, cacheReadTokens: 35, cacheWriteTokens: 4 }
  const done = await submitRun({ workspace, runId: started.runId, result: 'ok', readUsage: () => totals, usageSource: 'fake-provider' })
  assert.equal(done.status, 'completed')
  state = await inspectRun(workspace, started.runId)
  assert.deepEqual(state.agent.usage.interval, { uncachedInputTokens: 80, outputTokens: 25, cacheReadTokens: 30, cacheWriteTokens: 3 })
  assert.equal(state.agent.usage.totalTokens, 138)
  assert.equal(state.usage.agent.totalTokens, 138)
  const status = await getRunStatus({ workspace, runId: started.runId })
  assert.match(status.text, /agentUsage: reported total=138 uncachedInput=80 output=25 cacheRead=30 cacheWrite=3 source=fake-provider/)
  // No reader supplied: works normally and reports unavailable, never fabricated.
  const plain = await startRun({ workspace, workflow: 'think' })
  const plainState = await inspectRun(workspace, plain.runId)
  assert.equal(plainState.agent.usage.reported, false)
  assert.match(agentUsageSummary(plainState), /^agentUsage: unavailable/)
  const plainStatus = await getRunStatus({ workspace, runId: plain.runId })
  assert.match(plainStatus.text, /agentUsage: unavailable/)
})

test('observability: inspect trace is bounded, has timings/exit code/previews and points to failing step', async (t) => {
  const workspace = await makeWorkspace(t, 'trace-')
  await put(workspace, 'scripts/fail.mjs', "console.log('before failure'); console.error('boom details'); process.exit(7)\n")
  await writeWorkflow(workspace, 'fails', { steps: [
    { id: 'echo', type: 'command', command: [process.execPath], args: ['-e', "console.log('hello trace')"] },
    { id: 'bad', type: 'command', command: [process.execPath, 'scripts/fail.mjs'] },
    { id: 'think', type: 'agent', prompt: 'unreachable' },
  ] })
  const run = await startRun({ workspace, workflow: 'fails' })
  assert.equal(run.status, 'failed')
  const trace = await inspectRunTrace({ workspace, runId: run.runId, maxBytes: 4096 })
  assert.equal(trace.status, 'ok')
  assert.match(trace.text, /1\. echo \[command\] completed attempts=1 startedAt=\S+ finishedAt=\S+ durationMs=\d+ exitCode=0/)
  assert.match(trace.text, /hello trace/)
  assert.match(trace.text, /2\. bad \[command\] failed .*exitCode=7/)
  assert.match(trace.text, /error: COMMAND_FAILED: command in step bad exited with code 7/)
  assert.match(trace.text, /failure: step=bad/)
  const tiny = await inspectRunTrace({ workspace, runId: run.runId, maxBytes: 256 })
  assert.equal(tiny.truncated, true)
  assert.ok(Buffer.byteLength(tiny.text, 'utf8') <= 256)
})

test('lint: validates statically, names bad fields/files, and never executes or creates a run', async (t) => {
  const workspace = await makeWorkspace(t, 'lint-')
  await put(workspace, '.generic-workflow/workflows/templates/good.md', 'Answer: {{agent}}\n')
  await put(workspace, 'marker.txt', 'untouched')
  await writeWorkflow(workspace, 'bad', { steps: [
    { id: 'run', type: 'command', command: [process.execPath, 'scripts/nope.mjs'], policy: 'ask' },
    { id: 'render', type: 'render', template: 'templates/missing.md', to: 'out.md' },
    { id: 'think', type: 'agent', promptFile: 'templates/good.md', context: ['ghost.json'] },
  ] })
  const bad = await lintWorkflow({ workspace, workflow: 'bad' })
  assert.equal(bad.status, 'error')
  assert.ok(bad.errors.some((line) => /steps\.render\.template/.test(line) && /does not exist/.test(line)))
  assert.ok(bad.warnings.some((line) => /steps\.think\.context/.test(line) && /ghost\.json/.test(line)))
  assert.ok(bad.warnings.some((line) => /steps\.run\.policy/.test(line) && /approval/.test(line)))
  await assert.rejects(fs.access(path.join(workspace, '.generic-workflow', 'runs')), { code: 'ENOENT' })
  await writeWorkflow(workspace, 'good', { steps: [
    { id: 'think', type: 'agent', prompt: 'Think.' },
    { id: 'render', type: 'render', template: 'templates/good.md', to: 'out.md' },
  ] })
  const good = await lintWorkflow({ workspace, workflow: 'good' })
  assert.equal(good.status, 'ok')
  assert.deepEqual(good.errors, [])
  const missing = await lintWorkflow({ workspace, workflow: 'absent' })
  assert.equal(missing.status, 'error')
  assert.match(missing.text, /WORKFLOW_NOT_FOUND/)
})

test('policy precedence: deny > ask > allow among matching rules and explicit step policy; defaults are only fallback', () => {
  const workflow = {
    commandPolicy: {
      default: 'deny',
      rules: [
        { decision: 'allow', executable: 'node' },
        { decision: 'deny', executable: 'node.exe', argsAny: ['FORCE'] },
        { decision: 'ask', executable: 'node', argsAll: ['scripts/build.mjs'] },
      ],
    },
  }
  // An earlier allow never cancels a later matching deny; Windows suffix and
  // argument casing are normalized for these literal guardrails.
  const denied = evaluateCommandPolicy(workflow, { id: 's', policy: 'allow' }, 'C:\\Tools\\NODE.EXE', ['scripts/build.mjs', '--Force'])
  assert.equal(denied.decision, 'deny')
  assert.equal(denied.source, 'commandPolicy.rules[1]')
  // Allow rule overrides a restrictive default when it is the only signal.
  assert.equal(evaluateCommandPolicy(workflow, { id: 's' }, 'node', ['scripts/build.mjs']).decision, 'ask')
  assert.equal(evaluateCommandPolicy({ commandPolicy: { default: 'deny', rules: [{ decision: 'allow', executable: '*', argsAll: ['scripts/report.mjs'] }] } }, { id: 's' }, 'node', ['scripts/report.mjs']).decision, 'allow')
  // Explicit step ask tightens a matching allow rule; explicit step allow
  // cannot loosen a matching ask rule.
  assert.equal(evaluateCommandPolicy(workflow, { id: 's', policy: 'ask' }, 'node', ['scripts/build.mjs']).decision, 'ask')
  assert.equal(evaluateCommandPolicy(workflow, { id: 's', policy: 'allow' }, 'node', ['scripts/build.mjs']).decision, 'ask')
  // Explicit step policies override only the fallback default.
  assert.equal(evaluateCommandPolicy({ commandPolicy: { default: 'deny', rules: [] } }, { id: 's', policy: 'allow' }, 'echo', ['ok']).decision, 'allow')
  assert.equal(evaluateCommandPolicy({ commandPolicy: { default: 'allow', rules: [] } }, { id: 's', policy: 'deny' }, 'echo', ['ok']).decision, 'deny')
  // Omitted policy now asks; a raw document can still opt into allow explicitly.
  assert.equal(evaluateCommandPolicy({}, { id: 's' }, 'echo', ['ok']).decision, 'ask')
  assert.equal(evaluateCommandPolicy({ commandPolicy: { default: 'allow' } }, { id: 's' }, 'echo', ['ok']).decision, 'allow')
})

test('command policy validation is strict and an omitted policy defaults to ask', async (t) => {
  const workspace = await makeWorkspace(t, 'policy-validation-')
  const base = { steps: [{ id: 'think', type: 'agent', prompt: 'x' }] }
  const bad = [
    ['bad-default', { ...base, commandPolicy: { default: 'maybe' } }, /commandPolicy\.default/],
    ['bad-rules-type', { ...base, commandPolicy: { rules: {} } }, /commandPolicy\.rules/],
    ['empty-rule', { ...base, commandPolicy: { rules: [{ decision: 'deny' }] } }, /needs at least one matcher/],
    ['bad-rule-field', { ...base, commandPolicy: { rules: [{ decision: 'deny', pattern: 'x' }] } }, /unknown field "pattern"/],
    ['bad-rule-array', { ...base, commandPolicy: { rules: [{ decision: 'deny', executable: [] }] } }, /non-empty/],
    ['bad-step-policy', { steps: [{ id: 'run', type: 'command', command: [process.execPath, '-e', '0'], policy: 'never' }, { id: 'think', type: 'agent', prompt: 'x' }] }, /steps\.run\.policy/],
  ]
  for (const [name, definition, pattern] of bad) {
    await writeWorkflow(workspace, name, definition)
    await assert.rejects(() => startRun({ workspace, workflow: name }), (error) => {
      assert.equal(error.code, 'WORKFLOW_INVALID')
      assert.match(error.message, pattern)
      return true
    })
  }
  // Generated recipes can set an explicit ask policy without a top-level block.
  await writeWorkflow(workspace, 'ask-only', { steps: [{ id: 'run', type: 'command', command: [process.execPath, '-e', '0'], policy: 'ask' }, { id: 'think', type: 'agent', prompt: 'x' }] }, { trusted: false })
  const result = await startRun({ workspace, workflow: 'ask-only' })
  assert.equal(result.status, 'failed')
  assert.match(result.text, /COMMAND_APPROVAL_REQUIRED/)
  const saved = JSON.parse(await fs.readFile(path.join(workspace, '.generic-workflow', 'runs', result.runId, 'workflow.json'), 'utf8'))
  assert.deepEqual(saved.commandPolicy, { default: 'ask', rules: [], configured: false })
})

test('remembered approval stores only exact-argv hashes; changed argv needs a fresh approval and missing session fails closed', async (t) => {
  const workspace = await makeWorkspace(t, 'approval-memory-')
  const SECRET = 'approval-secret-9c1f7e'
  await put(workspace, 'scripts/mark.mjs', "import fs from 'node:fs'; fs.writeFileSync(process.argv[3], process.argv[2]); console.log('approved-marker-ok')\n")
  await writeWorkflow(workspace, 'ask-token', {
    inputs: { token: { type: 'string', required: true, secret: true } },
    steps: [
      { id: 'guarded', type: 'command', command: [process.execPath, 'scripts/mark.mjs'], args: ['--token={{inputs.token}}', '{{workspace}}/marker.txt'], policy: 'ask' },
      { id: 'think', type: 'agent', prompt: 'Say ok.' },
    ],
  })
  const marker = path.join(workspace, 'marker.txt')
  let prompts = 0
  const first = await startRun({
    workspace, workflow: 'ask-token', inputs: { token: SECRET }, sessionId: 'approval-session-A', rememberApproved: true,
    approve: async (request) => {
      prompts += 1
      assert.ok(!JSON.stringify(request).includes(SECRET), 'approval prompt receives only redacted display text')
      return 'once'
    },
  })
  assert.equal(first.status, 'awaiting_agent')
  assert.equal(prompts, 1)
  assert.equal(await fs.readFile(marker, 'utf8'), `--token=${SECRET}`)
  const approvalsDir = path.join(workspace, '.generic-workflow', 'approvals')
  const files = await fs.readdir(approvalsDir)
  assert.equal(files.length, 1)
  const rawApproval = await fs.readFile(path.join(approvalsDir, files[0]), 'utf8')
  assert.ok(!rawApproval.includes(SECRET))
  assert.ok(!rawApproval.includes('--token'))
  assert.ok(!rawApproval.includes('mark.mjs'))
  const doc = JSON.parse(rawApproval)
  assert.deepEqual(Object.keys(doc).sort(), ['approved', 'updatedAt', 'version'])
  const entries = Object.entries(doc.approved)
  assert.equal(entries.length, 1)
  assert.deepEqual(Object.keys(entries[0][1]), ['approvedAt'])
  const expectedFingerprint = approvalFingerprint(await fs.realpath(workspace), process.execPath, ['scripts/mark.mjs', `--token=${SECRET}`, `${await fs.realpath(workspace)}/marker.txt`])
  assert.equal(entries[0][0], expectedFingerprint)
  assert.ok(!first.text.includes(SECRET))
  const firstState = await inspectRun(workspace, first.runId)
  assert.equal(firstState.steps[0].metrics.approval, 'approved-remembered')

  // Same session + exact same cwd/executable/rendered argv: no new prompt.
  await fs.rm(marker)
  const again = await startRun({
    workspace, workflow: 'ask-token', inputs: { token: SECRET }, sessionId: 'approval-session-A', rememberApproved: true,
    approve: async () => { throw new Error('must not prompt for the same invocation') },
  })
  assert.equal(again.status, 'awaiting_agent')
  assert.equal(await fs.readFile(marker, 'utf8'), `--token=${SECRET}`)

  // Same session, different argv: hash differs, so the remembered entry is not reused.
  await fs.rm(marker)
  let changedPrompts = 0
  const changed = await startRun({
    workspace, workflow: 'ask-token', inputs: { token: `${SECRET}-changed` }, sessionId: 'approval-session-A', rememberApproved: true,
    approve: async () => { changedPrompts += 1; return false },
  })
  assert.equal(changed.status, 'failed')
  assert.match(changed.text, /COMMAND_APPROVAL_REJECTED/)
  assert.equal(changedPrompts, 1)
  await assert.rejects(fs.access(marker), { code: 'ENOENT' })

  // Requesting memory without a stable session must fail closed before spawn.
  let noSessionPrompts = 0
  const noSession = await startRun({
    workspace, workflow: 'ask-token', inputs: { token: SECRET }, rememberApproved: true,
    approve: async () => { noSessionPrompts += 1; return 'once' },
  })
  assert.equal(noSession.status, 'failed')
  assert.match(noSession.text, /APPROVAL_MEMORY_UNAVAILABLE/)
  assert.equal(noSessionPrompts, 1)
  await assert.rejects(fs.access(marker), { code: 'ENOENT' })
})

test('usage edge cases degrade to unavailable instead of fabricating or staying in measuring', async (t) => {
  const workspace = await makeWorkspace(t, 'usage-edges-')
  await writeWorkflow(workspace, 'think', { steps: [{ id: 'think', type: 'agent', prompt: 'Say ok.' }] })
  const started = await startRun({ workspace, workflow: 'think', readUsage: () => ({ uncachedInputTokens: 100, outputTokens: 20 }), usageSource: 'edge-source' })
  let state = await inspectRun(workspace, started.runId)
  assert.deepEqual(state.agent.usage.baseline.totals, { uncachedInputTokens: 100, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0 })
  assert.deepEqual(state.usage.budget, { limitTokens: null, enforced: false })
  assert.equal(state.agent.usage.budget, null)
  // Baseline existed, but submit has no reader: must not remain "measuring".
  const noReader = await submitRun({ workspace, runId: started.runId, result: 'A deliberately long answer for checking the bounded status footer. '.repeat(20) })
  assert.equal(noReader.status, 'completed')
  state = await inspectRun(workspace, started.runId)
  assert.equal(state.agent.usage.reported, false)
  assert.equal(state.agent.usage.status, 'unavailable')
  assert.match(state.agent.usage.reason, /no usage reader was supplied at submit/)
  const statusNoReader = await getRunStatus({ workspace, runId: started.runId, maxBytes: 256 })
  assert.ok(Buffer.byteLength(statusNoReader.text, 'utf8') <= 256)
  assert.ok(statusNoReader.text.endsWith('agentUsage: unavailable (no usage reader was supplied at submit)'))
  assert.equal(statusNoReader.truncated, true)
  assert.equal(state.usage.modelVisibleBytes, [...state.usage.calls].reduce((sum, call) => sum + call.bytes, 0))

  let totals = { uncachedInputTokens: 50, outputTokens: 5, cacheReadTokens: 1, cacheWriteTokens: 0 }
  const backwards = await startRun({ workspace, workflow: 'think', readUsage: () => totals, usageSource: 'edge-source' })
  totals = { uncachedInputTokens: 49, outputTokens: 5, cacheReadTokens: 1, cacheWriteTokens: 0 }
  assert.equal((await submitRun({ workspace, runId: backwards.runId, result: 'ok', readUsage: () => totals, usageSource: 'edge-source' })).status, 'completed')
  state = await inspectRun(workspace, backwards.runId)
  assert.equal(state.agent.usage.status, 'unavailable')
  assert.match(state.agent.usage.reason, /moved backwards/)
  assert.equal(state.agent.usage.totalTokens, null)
  assert.equal(state.usage.agent.reported, false)
  assert.match(agentUsageSummary(state), /moved backwards/)

  const thrown = await startRun({ workspace, workflow: 'think', readUsage: () => { throw new Error('projection exploded\nsecond line') } })
  state = await inspectRun(workspace, thrown.runId)
  assert.equal(state.agent.usage.status, 'unavailable')
  const thrownStatus = await getRunStatus({ workspace, runId: thrown.runId })
  const lastLine = thrownStatus.text.slice(thrownStatus.text.lastIndexOf('agentUsage:'))
  assert.ok(!lastLine.includes('\n'))
  assert.match(lastLine, /projection exploded second line/)

  // A measured status keeps its compact usage footer even when the body is truncated.
  const measuredStart = await startRun({ workspace, workflow: 'think', readUsage: () => ({ uncachedInputTokens: 8, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }), usageSource: 'fake-provider' })
  const measured = await submitRun({
    workspace, runId: measuredStart.runId, result: 'A concise final answer', maxBytes: 256,
    readUsage: () => ({ uncachedInputTokens: 16, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0 }), usageSource: 'fake-provider',
  })
  const measuredStatus = await getRunStatus({ workspace, runId: measuredStart.runId, maxBytes: 256 })
  assert.ok(Buffer.byteLength(measuredStatus.text, 'utf8') <= 256)
  assert.match(measuredStatus.text, /\nagentUsage: reported total=10 uncachedInput=8 output=2 cacheRead=0 cacheWrite=0 source=fake-provider attribution=session-delta$/)
  assert.equal(measured.truncated, false)
})

test('v0.1.x state without usage or commandPolicy fields remains readable, retryable and submittable', async (t) => {
  const workspace = await makeWorkspace(t, 'legacy-state-')
  await put(workspace, 'scripts/mark.mjs', "import fs from 'node:fs'; fs.writeFileSync(process.argv[2], 'legacy-ok')\n")
  await writeWorkflow(workspace, 'legacy', {
    steps: [
      { id: 'run', type: 'command', command: [process.execPath, 'scripts/mark.mjs'], args: ['{{runDir}}/marker.txt'] },
      { id: 'think', type: 'agent', prompt: 'Say legacy ok.' },
      { id: 'save', type: 'write', to: 'result.txt', content: 'RESULT={{agent}}' },
    ],
  })
  // Make the first run fail after creating the run, then rewrite its durable
  // files to the v0.1.1 shape (no agent.usage, usage.agent, budget, commandPolicy).
  await put(workspace, 'scripts/mark.mjs', "console.error('legacy first attempt fails'); process.exit(2)\n")
  const failed = await startRun({ workspace, workflow: 'legacy' })
  assert.equal(failed.status, 'failed')
  const statePath = path.join(workspace, '.generic-workflow', 'runs', failed.runId, 'state.json')
  const snapshotPath = path.join(workspace, '.generic-workflow', 'runs', failed.runId, 'workflow.json')
  const legacyState = JSON.parse(await fs.readFile(statePath, 'utf8'))
  delete legacyState.agent.usage
  delete legacyState.usage.agent
  delete legacyState.usage.budget
  delete legacyState.executionSnapshot
  await fs.writeFile(statePath, JSON.stringify(legacyState, null, 2), 'utf8')
  const legacyWorkflow = JSON.parse(await fs.readFile(snapshotPath, 'utf8'))
  delete legacyWorkflow.commandPolicy
  await fs.writeFile(snapshotPath, JSON.stringify(legacyWorkflow, null, 2), 'utf8')
  const failedStatus = await getRunStatus({ workspace, runId: failed.runId })
  assert.equal(failedStatus.status, 'failed')
  assert.match(failedStatus.text, /COMMAND_FAILED/)
  assert.match(failedStatus.text, /\nagentUsage: unavailable \(not measured\)$/)
  await put(workspace, 'scripts/mark.mjs', "import fs from 'node:fs'; fs.writeFileSync(process.argv[2], 'legacy-ok')\n")
  // A persisted pre-policy run still resumes, but the new fail-closed default requires
  // an explicit trust decision for its remaining command instead of silently allowing it.
  const blocked = await retryRun({ workspace, runId: failed.runId })
  assert.equal(blocked.status, 'failed')
  assert.match(blocked.text, /COMMAND_APPROVAL_REQUIRED/)
  const retried = await retryRun({ workspace, runId: failed.runId, pluginConfig: { commandPolicy: { default: 'allow' } } })
  assert.equal(retried.status, 'awaiting_agent')
  assert.match(retried.text, /Say legacy ok\./)
  const done = await submitRun({ workspace, runId: failed.runId, result: 'legacy answer' })
  assert.equal(done.status, 'completed')
  assert.equal(await fs.readFile(path.join(workspace, '.generic-workflow', 'runs', failed.runId, 'result.txt'), 'utf8'), 'RESULT=legacy answer')
  const finalState = await inspectRun(workspace, failed.runId)
  assert.equal(finalState.usage.agent.reported, false)
  assert.equal(finalState.agent.usage.status, 'unavailable')
  assert.match(agentUsageSummary(finalState), /^agentUsage: unavailable/)
})

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { startRun, submitRun, retryRun, getRunStatus, inspectRun, inspectRunTrace, lintWorkflow } from '../src/engine.js'
import { apply } from '../index.js'
import { runNativeSubagent } from '../src/native-subagent.js'
import { makeWorkspace, put, readRunState, readText, sleep, writeWorkflow } from './helpers.mjs'

const RESULT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['verdict', 'reason'],
  properties: {
    verdict: { type: 'string', enum: ['pass', 'fail'] },
    reason: { type: 'string', description: 'Short evidence-based reason' },
  },
}

function subagentWorkflow(overrides = {}) {
  return {
    inputs: {
      topic: { type: 'string', default: 'bounded review' },
      secret: { type: 'string', default: 'subagent-secret-token', secret: true },
    },
    subagents: { maxCount: 2, maxConcurrency: 1 },
    steps: [
      { id: 'facts', type: 'write', to: 'facts.txt', content: 'Topic={{inputs.topic}}; token={{inputs.secret}}' },
      {
        id: 'reviewer', type: 'subagent', task: 'Review {{inputs.topic}}. Use facts.txt only.',
        context: ['facts.txt'], outputSchema: RESULT_SCHEMA, maxBytes: 512, timeoutMs: 1000,
      },
      { id: 'think', type: 'agent', prompt: 'Use this bounded review: {{steps.reviewer.structured}}', maxBytes: 1024 },
      { id: 'save', type: 'write', to: 'final.md', content: 'REVIEW={{steps.reviewer.text}}\nMAIN={{agent}}' },
    ],
    ...overrides,
  }
}

const ENABLED = { subagents: { enabled: true, maxCount: 4, maxConcurrency: 2 } }

test('subagent schema: explicit opt-in, bounded counts/concurrency, one main agent, and DSH structured-output subset', async (t) => {
  const workspace = await makeWorkspace(t, 'subagent-schema-')
  const base = { task: 'Return a verdict.', outputSchema: RESULT_SCHEMA }
  const bad = [
    ['implicit-config', { steps: [{ id: 'reviewer', type: 'subagent', ...base }, { id: 'think', type: 'agent', prompt: 'x' }] }, /require an explicit top-level subagents/],
    ['unused-config', { subagents: { maxCount: 1, maxConcurrency: 1 }, steps: [{ id: 'think', type: 'agent', prompt: 'x' }] }, /only when the recipe contains at least one subagent step/],
    ['missing-limits', { subagents: { maxCount: 2 }, steps: [{ id: 'reviewer', type: 'subagent', ...base }, { id: 'think', type: 'agent', prompt: 'x' }] }, /both required/],
    ['too-many', { subagents: { maxCount: 5, maxConcurrency: 1 }, steps: [{ id: 'reviewer', type: 'subagent', ...base }, { id: 'think', type: 'agent', prompt: 'x' }] }, /subagents\.maxCount/],
    ['too-concurrent', { subagents: { maxCount: 1, maxConcurrency: 3 }, steps: [{ id: 'reviewer', type: 'subagent', ...base }, { id: 'think', type: 'agent', prompt: 'x' }] }, /subagents\.maxConcurrency/],
    ['steps-over-count', { subagents: { maxCount: 1, maxConcurrency: 1 }, steps: [{ id: 'a', type: 'subagent', ...base }, { id: 'b', type: 'subagent', ...base }, { id: 'think', type: 'agent', prompt: 'x' }] }, /declares 2 subagent steps but subagents\.maxCount is 1/],
    ['no-main-agent', { subagents: { maxCount: 1, maxConcurrency: 1 }, steps: [{ id: 'reviewer', type: 'subagent', ...base }] }, /exactly one agent step/],
    ['two-main-agents', { subagents: { maxCount: 1, maxConcurrency: 1 }, steps: [{ id: 'reviewer', type: 'subagent', ...base }, { id: 'think', type: 'agent', prompt: 'x' }, { id: 'think2', type: 'agent', prompt: 'y' }] }, /exactly one agent step/],
    ['missing-schema', { subagents: { maxCount: 1, maxConcurrency: 1 }, steps: [{ id: 'reviewer', type: 'subagent', task: 'x' }, { id: 'think', type: 'agent', prompt: 'x' }] }, /outputSchema is required/],
    ['empty-task', { subagents: { maxCount: 1, maxConcurrency: 1 }, steps: [{ id: 'reviewer', type: 'subagent', task: '  ', outputSchema: RESULT_SCHEMA }, { id: 'think', type: 'agent', prompt: 'x' }] }, /task must be a non-empty/],
  ]
  for (const [name, definition, pattern] of bad) {
    await writeWorkflow(workspace, name, definition)
    await assert.rejects(() => startRun({ workspace, workflow: name }), (error) => {
      assert.equal(error.code, 'WORKFLOW_INVALID')
      assert.match(error.message, pattern)
      return true
    })
  }
  await writeWorkflow(workspace, 'max-length', {
    subagents: { maxCount: 1, maxConcurrency: 1 },
    steps: [{ id: 'reviewer', type: 'subagent', task: 'x', outputSchema: { type: 'object', properties: { reason: { type: 'string', maxLength: 10 } } } }, { id: 'think', type: 'agent', prompt: 'x' }],
  })
  await assert.rejects(() => startRun({ workspace, workflow: 'max-length' }), (error) => {
    assert.equal(error.code, 'WORKFLOW_INVALID')
    assert.match(error.message, /steps\.reviewer\.outputSchema\.properties\.reason\.maxLength is not supported/)
    return true
  })
  for (const [name, schema, pattern] of [
    ['root-array', { type: 'array', items: { type: 'string' } }, /object-rooted/],
    ['undeclared-required', { type: 'object', required: ['verdict'], properties: {} }, /undeclared property "verdict"/],
    ['bad-enum-type', { type: 'object', properties: { verdict: { type: 'integer', enum: ['pass'] } } }, /must match type integer/],
    ['root-oneof', { type: 'object', oneOf: [{ type: 'object' }, { type: 'null' }] }, /object-rooted/],
  ]) {
    await writeWorkflow(workspace, name, { subagents: { maxCount: 1, maxConcurrency: 1 }, steps: [{ id: 'reviewer', type: 'subagent', task: 'x', outputSchema: schema }, { id: 'think', type: 'agent', prompt: 'x' }] })
    await assert.rejects(() => startRun({ workspace, workflow: name }), (error) => {
      assert.equal(error.code, 'WORKFLOW_INVALID')
      assert.match(error.message, pattern)
      return true
    })
  }
})

test('bounded subagent: enabled recipe runs serially, returns only schema-checked JSON, and never exposes child transcript', async (t) => {
  const workspace = await makeWorkspace(t, 'subagent-flow-')
  await writeWorkflow(workspace, 'review', subagentWorkflow())
  const requests = []
  let release
  const gate = new Promise(resolve => { release = resolve })
  const fakeChild = {
    async runSubagent(request) {
      requests.push(request)
      assert.ok(request.signal instanceof AbortSignal)
      if (requests.length === 1) {
        return {
          structured: { verdict: 'pass', reason: 'The local facts are bounded and sufficient.' },
          usage: { reported: true, source: 'fake-child-meter', interval: { uncachedInputTokens: 30, outputTokens: 8, cacheReadTokens: 4, cacheWriteTokens: 0 } },
          childSessionId: 'child-session-1', provider: 'spawn',
          // Extra provider fields must never be forwarded by the engine.
          output: [{ type: 'text', text: 'PRIVATE CHILD TRANSCRIPT MUST NOT LEAK' }],
          transcript: 'PRIVATE CHILD TRANSCRIPT MUST NOT LEAK',
        }
      }
      await gate
      return { structured: { verdict: 'fail', reason: 'Second independent check found a gap.' }, usage: { reported: false, reason: 'child meter unavailable' }, childSessionId: 'child-session-2', provider: 'spawn' }
    },
  }
  const first = await startRun({ workspace, workflow: 'review', pluginConfig: ENABLED, runSubagent: fakeChild.runSubagent })
  assert.equal(first.status, 'awaiting_agent', first.text)
  assert.equal(requests.length, 1)
  const captured = requests[0]
  assert.equal(captured.stepId, 'reviewer')
  assert.equal(captured.maxBytes, 512)
  assert.equal(captured.timeoutMs, 1000)
  assert.deepEqual(captured.outputSchema, RESULT_SCHEMA)
  assert.match(captured.prompt, /Topic=bounded review/)
  assert.match(captured.prompt, /token=\[REDACTED\]/)
  assert.match(captured.prompt, /--- context: facts\.txt ---/)
  assert.ok(!captured.prompt.includes('subagent-secret-token'))
  assert.ok(!first.text.includes('PRIVATE CHILD TRANSCRIPT'))
  assert.match(first.text, /\{"verdict":"pass","reason":"The local facts are bounded and sufficient\."\}/)
  assert.ok(Buffer.byteLength(first.text, 'utf8') <= 1024)
  let state = await inspectRun(workspace, first.runId)
  assert.equal(state.subagents.startedCount, 1)
  assert.equal(state.subagents.mode, 'serial')
  assert.deepEqual(state.subagents.effectiveLimits, { maxCount: 2, maxConcurrency: 1 })
  const reviewer = state.steps.find(step => step.id === 'reviewer')
  assert.equal(reviewer.status, 'completed')
  assert.equal(reviewer.outputRel, 'subagent-reviewer.json')
  assert.equal(reviewer.metrics.provider, 'spawn')
  assert.equal(reviewer.metrics.childSessionId, 'child-session-1')
  assert.equal(reviewer.metrics.structuredBytes, Buffer.byteLength('{"verdict":"pass","reason":"The local facts are bounded and sufficient."}'))
  assert.equal(reviewer.subagentUsage.reported, true)
  assert.equal(reviewer.subagentUsage.totalTokens, 42)
  assert.deepEqual(state.usage.subagents, { reported: true, totalTokens: 42, items: [{ stepId: 'reviewer', reported: true, totalTokens: 42, source: 'fake-child-meter' }] })
  assert.equal(await readText(workspace, `.generic-workflow/runs/${first.runId}/subagent-reviewer.json`), '{"verdict":"pass","reason":"The local facts are bounded and sufficient."}')
  assert.match(await readText(workspace, `.generic-workflow/runs/${first.runId}/subagent-reviewer.prompt.md`), /\[REDACTED\]/)
  const awaitingStatus = await getRunStatus({ workspace, runId: first.runId })
  assert.match(awaitingStatus.text, /PRIVATE CHILD TRANSCRIPT|verdict|pass/) // bounded structured value is intentionally usable by the next step

  const completed = await submitRun({ workspace, runId: first.runId, result: 'Main answer grounded in the bounded review.' })
  assert.equal(completed.status, 'completed')
  const final = await readText(workspace, `.generic-workflow/runs/${first.runId}/final.md`)
  assert.match(final, /REVIEW=\{"verdict":"pass"/)
  assert.match(final, /MAIN=Main answer grounded/)
  assert.ok(!final.includes('PRIVATE CHILD TRANSCRIPT'))
  assert.ok(!first.text.includes('subagent-secret-token'))
  const trace = await inspectRunTrace({ workspace, runId: first.runId })
  assert.match(trace.text, /reviewer \[subagent\] completed .*provider=spawn structuredBytes=73 maxBytes=512 usageTotalTokens=42/)
  assert.match(trace.text, /outputPreview\(subagent-reviewer\.json\): \{"verdict":"pass"/)
  state = await inspectRun(workspace, first.runId)
  assert.equal(state.usage.subagents.totalTokens, 42)
})

test('subagent limits: default off, unavailable callback, min(plugin,recipe) maxCount includes failures/retries, and serial concurrency', async (t) => {
  const workspace = await makeWorkspace(t, 'subagent-limits-')
  await writeWorkflow(workspace, 'review', subagentWorkflow())
  let calls = 0
  const observed = []
  const ok = async (request) => {
    calls += 1
    observed.push(request)
    return { structured: { verdict: 'pass', reason: `attempt ${calls} ok` }, childSessionId: `child-${calls}`, provider: 'spawn' }
  }
  const disabled = await startRun({ workspace, workflow: 'review', runSubagent: ok })
  assert.equal(disabled.status, 'failed')
  assert.match(disabled.text, /SUBAGENTS_DISABLED/)
  assert.match(disabled.text, /Plugins → Generic Workflow/)
  assert.equal(calls, 0, 'disabled subagents must not start a child')
  let state = await inspectRun(workspace, disabled.runId)
  assert.equal(state.subagents.startedCount, 0)

  const noCallback = await retryRun({ workspace, runId: disabled.runId, pluginConfig: { subagents: { enabled: true, maxCount: 2, maxConcurrency: 1 } } })
  assert.equal(noCallback.status, 'failed')
  assert.match(noCallback.text, /SUBAGENTS_UNAVAILABLE/)
  state = await inspectRun(workspace, disabled.runId)
  assert.equal(state.subagents.startedCount, 0)

  // Plugin cap maxCount=1 is stricter than recipe maxCount=2. First actual
  // failure consumes the slot; another retry is refused before invoking.
  const failing = async () => { calls += 1; const error = new Error('provider busy'); error.code = 'RATE_LIMIT'; throw error }
  const failed = await retryRun({ workspace, runId: disabled.runId, pluginConfig: { subagents: { enabled: true, maxCount: 1, maxConcurrency: 1 } }, runSubagent: failing })
  assert.equal(failed.status, 'failed')
  assert.match(failed.text, /SUBAGENT_FAILED.*RATE_LIMIT.*provider busy/s)
  state = await inspectRun(workspace, disabled.runId)
  assert.equal(state.subagents.startedCount, 1)
  assert.equal(calls, 1)
  const exhausted = await retryRun({ workspace, runId: disabled.runId, pluginConfig: { subagents: { enabled: true, maxCount: 1, maxConcurrency: 1 } }, runSubagent: ok })
  assert.equal(exhausted.status, 'failed')
  assert.match(exhausted.text, /SUBAGENT_LIMIT_REACHED/)
  assert.equal(calls, 1)
  // Raising the plugin cap legitimately allows another explicit retry; the
  // durable startedCount still counts the failed attempt (second actual call).
  const recovered = await retryRun({ workspace, runId: disabled.runId, pluginConfig: { subagents: { enabled: true, maxCount: 2, maxConcurrency: 1 } }, runSubagent: ok })
  assert.equal(recovered.status, 'awaiting_agent', recovered.text)
  assert.equal(calls, 2)
  state = await inspectRun(workspace, disabled.runId)
  assert.equal(state.subagents.startedCount, 2)
  assert.equal(state.steps.find(step => step.id === 'reviewer').subagentUsage.reported, false)
  assert.match(state.steps.find(step => step.id === 'reviewer').subagentUsage.reason, /provider did not report child usage/)
  assert.equal(state.usage.subagents.reported, false)
  assert.equal(state.usage.subagents.totalTokens, null)
  assert.equal((await getRunStatus({ workspace, runId: disabled.runId })).status, 'awaiting_agent')

  // Serial execution with two steps and maxConcurrency=2 still never overlaps.
  await writeWorkflow(workspace, 'two-checks', {
    subagents: { maxCount: 2, maxConcurrency: 2 },
    steps: [
      { id: 'first', type: 'subagent', task: 'First check', outputSchema: RESULT_SCHEMA, maxBytes: 512 },
      { id: 'second', type: 'subagent', task: 'Second check', outputSchema: RESULT_SCHEMA, maxBytes: 512 },
      { id: 'think', type: 'agent', prompt: 'Checks:\n{{steps.first.text}}\n{{steps.second.text}}' },
    ],
  })
  let active = 0
  let maxActive = 0
  const serial = await startRun({
    workspace, workflow: 'two-checks', pluginConfig: { subagents: { enabled: true, maxCount: 2, maxConcurrency: 2 } },
    runSubagent: async request => {
      active += 1
      maxActive = Math.max(maxActive, active)
      await sleep(20)
      active -= 1
      return { structured: { verdict: 'pass', reason: `${request.stepId} done` }, usage: { reported: true, source: 'fake', interval: { uncachedInputTokens: 10, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0 } }, provider: 'spawn' }
    },
  })
  assert.equal(serial.status, 'awaiting_agent', serial.text)
  assert.equal(maxActive, 1, 'MVP subagent steps are strictly serial')
  assert.match(serial.text, /first done/)
  assert.match(serial.text, /second done/)
  state = await inspectRun(workspace, serial.runId)
  assert.equal(state.subagents.startedCount, 2)
  assert.equal(state.usage.subagents.reported, true)
  assert.equal(state.usage.subagents.totalTokens, 24)
  assert.equal(state.usage.subagents.items.length, 2)
})

test('subagent failure/timeout/invalid/oversized output are actionable, recoverable by retry, and never false success', async (t) => {
  const workspace = await makeWorkspace(t, 'subagent-failures-')
  await writeWorkflow(workspace, 'review', subagentWorkflow({
    subagents: { maxCount: 4, maxConcurrency: 1 },
    steps: [
      { id: 'reviewer', type: 'subagent', task: 'Return strict JSON.', outputSchema: RESULT_SCHEMA, maxBytes: 256, timeoutMs: 120 },
      { id: 'think', type: 'agent', prompt: 'Reviewer: {{steps.reviewer.text}}' },
    ],
  }))
  let attempt = 0
  let aborted = false
  const flaky = async request => {
    attempt += 1
    if (attempt === 1) { const error = new Error('native rate limit'); error.code = 'RATE_LIMIT'; throw error }
    if (attempt === 2) return { structured: { verdict: 'maybe', reason: 42 }, provider: 'spawn' }
    if (attempt === 3) return { structured: { verdict: 'pass', reason: 'x'.repeat(600) }, provider: 'spawn' }
    if (attempt === 4) {
      return await new Promise((resolve, reject) => {
        request.signal.addEventListener('abort', () => { aborted = true; reject(new Error('aborted')) }, { once: true })
      })
    }
    return { structured: { verdict: 'fail', reason: 'Recovered on a permitted retry.' }, provider: 'spawn' }
  }
  const enabled = { subagents: { enabled: true, maxCount: 4, maxConcurrency: 1 } }
  const first = await startRun({ workspace, workflow: 'review', pluginConfig: enabled, runSubagent: flaky })
  assert.equal(first.status, 'failed')
  assert.match(first.text, /SUBAGENT_FAILED.*RATE_LIMIT.*native rate limit/s)
  assert.equal(attempt, 1)
  let state = await inspectRun(workspace, first.runId)
  assert.equal(state.steps[0].error.code, 'SUBAGENT_FAILED')
  assert.equal(state.subagents.startedCount, 1)
  await assert.rejects(fs.access(path.join(workspace, '.generic-workflow', 'runs', first.runId, 'subagent-reviewer.json')), { code: 'ENOENT' })

  const invalid = await retryRun({ workspace, runId: first.runId, pluginConfig: enabled, runSubagent: flaky })
  assert.equal(invalid.status, 'failed')
  assert.match(invalid.text, /SUBAGENT_OUTPUT_INVALID/)
  assert.match(invalid.text, /\$\.verdict must be one of \["pass","fail"\]/)
  assert.match(invalid.text, /\$\.reason must be string/)
  assert.equal(attempt, 2)
  await assert.rejects(fs.access(path.join(workspace, '.generic-workflow', 'runs', first.runId, 'subagent-reviewer.json')), { code: 'ENOENT' })

  const huge = await retryRun({ workspace, runId: first.runId, pluginConfig: enabled, runSubagent: flaky })
  assert.equal(huge.status, 'failed')
  assert.match(huge.text, /SUBAGENT_OUTPUT_TOO_LARGE.*above maxBytes 256/)
  assert.equal(attempt, 3)
  await assert.rejects(fs.access(path.join(workspace, '.generic-workflow', 'runs', first.runId, 'subagent-reviewer.json')), { code: 'ENOENT' })

  const started = Date.now()
  const timedOut = await retryRun({ workspace, runId: first.runId, pluginConfig: enabled, runSubagent: flaky })
  assert.equal(timedOut.status, 'failed')
  assert.match(timedOut.text, /SUBAGENT_TIMEOUT.*timed out after 120 ms/s)
  assert.equal(attempt, 4)
  assert.equal(aborted, true, 'timeout must abort the signal passed to the native provider')
  assert.ok(Date.now() - started < 5000)
  state = await inspectRun(workspace, first.runId)
  assert.equal(state.subagents.startedCount, 4)
  assert.equal(state.error.code, 'SUBAGENT_TIMEOUT')
  const exhausted = await retryRun({ workspace, runId: first.runId, pluginConfig: enabled, runSubagent: flaky })
  assert.equal(exhausted.status, 'failed')
  assert.match(exhausted.text, /SUBAGENT_LIMIT_REACHED/)
  assert.equal(attempt, 4)
  assert.equal(state.usage.subagents.reported, false)
})

test('native subagent adapter: caller delivery, bounded leaf depth, structured-only return, dispose, usage and unavailable paths', async () => {
  const schema = { type: 'object', additionalProperties: false, required: ['verdict'], properties: { verdict: { type: 'string', enum: ['pass', 'fail'] } } }
  const parent = { id: 'parent-agent' }
  let spec
  let disposed = 0
  const childSession = { id: 'child-session-42' }
  const services = {
    subagents: {
      getProvider: name => name === 'spawn' ? { name: 'spawn', capabilities: { depthLimit: true } } : undefined,
      startActivation: async request => {
        spec = request
        return {
          childId: 'child-session-42',
          result: Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text: '{"verdict":"pass"}' }], diagnostic: undefined }),
          dispose: async () => { disposed += 1 },
        }
      },
    },
    agents: { get: id => id === 'child-session-42' ? { id, session: childSession } : undefined },
    sessionProjections: {
      stateOf: (session, key) => {
        assert.equal(session, childSession)
        assert.equal(key, 'tokenUsage')
        return { totals: { uncachedInputTokens: 21, outputTokens: 6, cacheReadTokens: 2, cacheWriteTokens: 0 } }
      },
    },
  }
  const ctx = { get: name => services[name] }
  const controller = new AbortController()
  const result = await runNativeSubagent(ctx, parent, { workflow: 'wf', stepId: 'review', prompt: 'Return a verdict.', outputSchema: schema, signal: controller.signal, maxBytes: 512, timeoutMs: 1000 })
  assert.equal(spec.provider, 'spawn')
  assert.equal(spec.parent, parent)
  assert.equal(spec.delivery, 'caller')
  assert.equal(spec.maxDepth, 1, 'DSH counts the direct child at absolute depth 1; maxDepth 1 allows only this leaf level')
  assert.equal(spec.signal, controller.signal)
  assert.equal(spec.label, 'generic-workflow:wf:review')
  assert.match(spec.prompt[0].text, /^Return a verdict\./)
  assert.match(spec.prompt[0].text, /只返回一个符合下面 JSON Schema 的 JSON 值/)
  assert.match(spec.prompt[0].text, /"verdict"/)
  assert.equal(spec.outputSchema, undefined, 'DSH 0.4 removed SubagentStartRequest.outputSchema')
  assert.deepEqual(result, {
    structured: { verdict: 'pass' },
    usage: { reported: true, status: 'measured', source: 'dsh:tokenUsage:child', interval: { uncachedInputTokens: 21, outputTokens: 6, cacheReadTokens: 2, cacheWriteTokens: 0 } },
    childSessionId: 'child-session-42', provider: 'spawn',
  })
  assert.equal(disposed, 1)
  assert.ok(!('output' in result) && !JSON.stringify(result).includes('UNBOUNDED'))

  // Missing native service/provider is an explicit actionable error before start.
  await assert.rejects(() => runNativeSubagent({ get: () => undefined }, parent, { signal: controller.signal }), (error) => {
    assert.equal(error.code, 'SUBAGENTS_UNAVAILABLE')
    assert.match(error.message, /native subagent service is unavailable/)
    return true
  })
  const missingProvider = { get: name => name === 'subagents' ? { getProvider: () => undefined, startActivation: async () => { throw new Error('must not start') } } : undefined }
  await assert.rejects(() => runNativeSubagent(missingProvider, parent, { signal: controller.signal }), { code: 'SUBAGENTS_UNAVAILABLE' })

  // Failed child stop and absent live session: no fake success, no fabricated usage.
  const failure = {
    subagents: {
      getProvider: () => ({ name: 'spawn' }),
      startActivation: async () => {
        let disposeCalls = 0
        return { childId: 'bad-child', result: Promise.resolve({ stopReason: 'error', diagnostic: 'Provider failed with HTTP 429', output: [] }), dispose: async () => { disposeCalls += 1; failure.disposeCalls = disposeCalls } }
      },
    },
  }
  await assert.rejects(() => runNativeSubagent({ get: name => failure[name] }, parent, { signal: controller.signal }), (error) => {
    assert.equal(error.code, 'SUBAGENT_FAILED')
    assert.match(error.message, /stopped with error: Provider failed with HTTP 429/)
    return true
  })
  assert.equal(failure.disposeCalls, 1)
  const noUsageCtx = {
    get: name => ({
      subagents: {
        getProvider: () => ({ name: 'spawn' }),
        startActivation: async () => ({ childId: 'ephemeral-child', result: Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text: '{"verdict":"pass"}' }] }), dispose: async () => {} }),
      },
      agents: { get: () => undefined },
      sessionProjections: { stateOf: () => { throw new Error('must not read missing child') } },
    })[name],
  }
  const noUsage = await runNativeSubagent(noUsageCtx, parent, { workflow: 'wf', stepId: 'review', prompt: 'x', outputSchema: schema, signal: controller.signal })
  assert.equal(noUsage.structured.verdict, 'pass')
  assert.equal(noUsage.usage.reported, false)
  assert.equal(noUsage.usage.status, 'unavailable')
  assert.match(noUsage.usage.reason, /native child session was not available/)
  assert.equal(noUsage.childSessionId, 'ephemeral-child')

  // A child that only replies prose (no JSON) is a real failure, not a guessed result.
  const proseCtx = {
    get: name => ({
      subagents: {
        getProvider: () => ({ name: 'spawn' }),
        startActivation: async () => ({ childId: 'prose-child', result: Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text: 'I think it should pass.' }] }), dispose: async () => {} }),
      },
      agents: { get: () => undefined },
      sessionProjections: { stateOf: () => undefined },
    })[name],
  }
  await assert.rejects(() => runNativeSubagent(proseCtx, parent, { workflow: 'wf', stepId: 'review', prompt: 'x', outputSchema: schema, signal: controller.signal }), error => {
    assert.equal(error.code, 'SUBAGENT_OUTPUT_INVALID')
    return true
  })
})

test('registered generic_workflow tool passes live plugin config and native subagent callback into the pure engine', async (t) => {
  const workspace = await makeWorkspace(t, 'tool-subagent-')
  await writeWorkflow(workspace, 'review', subagentWorkflow())
  const parent = { id: 'parent-session', session: { id: 'parent-session', cwd: workspace } }
  let specs = 0
  let activationRequest
  const services = {
    subagents: {
      getProvider: name => name === 'spawn' ? { name: 'spawn' } : undefined,
      startActivation: async request => {
        specs += 1
        activationRequest = request
        return { childId: 'native-test-child', result: Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text: '{"verdict":"pass","reason":"Native-shaped fake child."}' }] }), dispose: async () => {} }
      },
    },
    agents: { get: () => undefined }, // force honest unavailable usage in adapter
    sessionProjections: { stateOf: () => ({ totals: { uncachedInputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 } }) },
  }
  let registered
  apply({
    tools: { register(tool) { registered = tool } },
    workingDirectory: { get: session => session.cwd },
    get: name => name === 'sessionProjections' ? services.sessionProjections : services[name],
  }, { subagents: { enabled: true, maxCount: 2, maxConcurrency: 1 }, usage: { observe: true, budgetWarnTokens: 50 } })
  const exec = { agent: parent, signal: new AbortController().signal }
  const started = await registered.execute({ action: 'start', workflow: 'review' }, exec)
  assert.match(started.text, /^status: awaiting_agent/, started.text)
  assert.equal(specs, 1)
  assert.equal(activationRequest.parent, parent)
  assert.equal(activationRequest.delivery, 'caller')
  assert.equal(activationRequest.provider, 'spawn')
  assert.match(started.text, /"verdict":"pass","reason":"Native-shaped fake child\."/)
  const runId = /^runId: (.+)$/m.exec(started.text)[1]
  const state = await readRunState(workspace, runId)
  assert.equal(state.subagents.startedCount, 1)
  const reviewerState = state.steps.find(step => step.id === 'reviewer')
  assert.equal(reviewerState.subagentUsage.reported, false)
  assert.match(reviewerState.subagentUsage.reason, /native child session was not available/)
  assert.equal(state.agent.usage.budget.warnAtTokens, 50)
  assert.equal(state.agent.usage.budget.enforced, false)

  // The tool's lint uses the same live plugin config to explain disabled state.
  let other
  apply({ tools: { register(tool) { other = tool } }, workingDirectory: { get: session => session.cwd }, get: () => undefined }, {})
  const lint = await other.execute({ action: 'lint', workflow: 'review' }, exec)
  assert.match(lint.text, /^status: ok/)
  assert.match(lint.text, /pluginSettings\.subagents\.enabled: bounded subagents are disabled in plugin settings/)
  const disabledStart = await other.execute({ action: 'start', workflow: 'review' }, exec)
  assert.match(disabledStart.text, /^status: failed/)
  assert.match(disabledStart.text, /SUBAGENTS_DISABLED/)
})

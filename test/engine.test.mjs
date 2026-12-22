import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import {
  getRunStatus, inspectRun, retryRun, startRun, submitRun,
} from '../src/engine.js'
import { utf8Bytes } from '../src/text.js'
import {
  bumpScript, makeWorkspace, nodeExecutable, put, readRunState, readText,
  sleep, waitFor, writeWorkflow,
} from './helpers.mjs'

const SECRET = 'my-demo-secret-7f3a9c'

test('normal flow: local steps, pause, submit from a fresh call, and no rerun of completed steps', async (t) => {
  const workspace = await makeWorkspace(t, 'normal-')
  const noteA = 'Alpha note\nFirst local line.\n'
  const noteB = 'Beta note\nSecond local line.\n'
  await put(workspace, 'data/a.txt', noteA)
  await put(workspace, 'data/b.txt', noteB)
  await put(workspace, 'scripts/bump.mjs', bumpScript())
  await put(workspace, '.generic-workflow/workflows/templates/local.md', 'Draft for {{inputs.title}}\n{{steps.pre.text}}')
  await put(workspace, '.generic-workflow/workflows/templates/final.md', [
    '# {{inputs.title}}', '', 'AGENT={{agent}}', 'PRE={{steps.pre.text}}', 'POST={{steps.post.text}}',
    'COUNT={{inputs.count}}', '',
  ].join('\n'))
  await writeWorkflow(workspace, 'all-steps', {
    description: 'Exercise every local step type around one agent step.',
    inputs: {
      title: { type: 'string', required: true },
      count: { type: 'integer', default: 2 },
      unused: { type: 'boolean' },
      api_token: { type: 'string', secret: true },
    },
    steps: [
      { id: 'collect', type: 'collect', from: 'data', to: 'collected.txt', extensions: ['.txt'], recursive: true },
      { id: 'pre', type: 'command', command: [nodeExecutable, 'scripts/bump.mjs'], args: ['{{runDir}}/pre.count', 'pre', 'api_token={{inputs.api_token}}'] },
      { id: 'local', type: 'render', template: 'templates/local.md', to: 'local.md' },
      { id: 'facts', type: 'write', to: 'facts.txt', content: 'title={{inputs.title}};count={{inputs.count}}' },
      { id: 'think', type: 'agent', prompt: 'Review {{inputs.title}} using local.md. {{steps.local.text}}', context: ['facts.txt'], maxBytes: 4096 },
      { id: 'post', type: 'command', command: [nodeExecutable, 'scripts/bump.mjs'], args: ['{{runDir}}/post.count', 'post'] },
      { id: 'final', type: 'render', template: 'templates/final.md', to: 'final.md' },
    ],
  })
  // Optional inputs without defaults are omitted; templates must not reference them.
  const first = await startRun({
    workspace, workflow: 'all-steps', inputs: { title: 'Test Notes', api_token: SECRET }, maxBytes: 4096,
  })
  assert.equal(first.status, 'awaiting_agent')
  assert.equal(first.truncated, false)
  assert.ok(utf8Bytes(first.text) <= 4096)
  assert.match(first.text, /Review Test Notes/)
  assert.match(first.text, /title=Test Notes;count=2/)
  assert.ok(!first.text.includes(SECRET), 'secret input must not reach the model result')
  assert.match(first.text, /\[REDACTED\]/)
  assert.equal(await readText(workspace, `.generic-workflow/runs/${first.runId}/pre.count`), '1')
  await assert.rejects(fs.access(path.join(workspace, '.generic-workflow', 'runs', first.runId, 'post.count')), { code: 'ENOENT' })

  let state = await inspectRun(workspace, first.runId)
  assert.equal(state.status, 'awaiting_agent')
  assert.equal(state.pc, 4)
  const byId = Object.fromEntries(state.steps.map((step) => [step.id, step]))
  assert.deepEqual(['collect', 'pre', 'local', 'facts', 'post', 'final'].map((id) => byId[id].status), ['completed', 'completed', 'completed', 'completed', 'pending', 'pending'])
  assert.equal(byId.think.status, 'awaiting_agent')
  assert.equal(byId.collect.metrics.bytesIn, utf8Bytes(noteA) + utf8Bytes(noteB))
  assert.equal(byId.collect.metrics.linesIn, 4)
  assert.equal(byId.collect.metrics.files, 2)
  assert.ok(byId.pre.metrics.stdoutBytes > 0)
  assert.ok(byId.pre.metrics.bytesIn >= byId.pre.metrics.stdoutBytes + byId.pre.metrics.stderrBytes)
  assert.ok(state.usage.local.bytesIn >= byId.collect.metrics.bytesIn + byId.pre.metrics.bytesIn)
  assert.deepEqual(state.usage.local, {
    bytesIn: conditionSum(state, 'bytesIn'), linesIn: conditionSum(state, 'linesIn'),
    bytesOut: conditionSum(state, 'bytesOut'), linesOut: conditionSum(state, 'linesOut'),
  })
  const safePreLog = await readText(workspace, `.generic-workflow/runs/${first.runId}/logs/pre.stdout.log`)
  assert.match(safePreLog, /pre count=1/)
  assert.match(safePreLog, /\[REDACTED\]/)
  assert.ok(!safePreLog.includes(SECRET), 'declared secret must be redacted from logs')
  assert.ok(!(await readText(workspace, `.generic-workflow/runs/${first.runId}/agent-prompt.md`)).includes(SECRET))

  // Simulate a new session: only the durable runId is carried over.
  const resumed = await getRunStatus({ workspace, runId: first.runId, maxBytes: 4096 })
  assert.equal(resumed.status, 'awaiting_agent')
  assert.match(resumed.text, /Review Test Notes/)
  assert.equal(await readText(workspace, `.generic-workflow/runs/${first.runId}/pre.count`), '1', 'pre-agent command must not rerun on status')

  const second = await submitRun({ workspace, runId: first.runId, result: 'A useful synthesis.', maxBytes: 4096 })
  assert.equal(second.status, 'completed')
  assert.ok(utf8Bytes(second.text) <= 4096)
  assert.match(second.text, new RegExp(`output: \\.generic-workflow/runs/${first.runId}/final\\.md`))
  const finalText = await readText(workspace, `.generic-workflow/runs/${first.runId}/final.md`)
  assert.match(finalText, /^# Test Notes/m)
  assert.match(finalText, /AGENT=A useful synthesis\./)
  assert.match(finalText, /pre count=1/)
  assert.match(finalText, /post count=1/)
  assert.match(finalText, /COUNT=2/)
  assert.ok(!finalText.includes(SECRET))
  assert.equal(await readText(workspace, `.generic-workflow/runs/${first.runId}/pre.count`), '1', 'completed pre-agent command must not rerun after submit')
  assert.equal(await readText(workspace, `.generic-workflow/runs/${first.runId}/post.count`), '1')

  state = await inspectRun(workspace, first.runId)
  assert.equal(state.status, 'completed')
  assert.equal(state.pc, 7)
  assert.ok(state.steps.every((step) => step.status === 'completed'))
  assert.equal(state.agent.submitted, true)
  assert.equal(state.agent.answerBytes, utf8Bytes('A useful synthesis.'))
  assert.deepEqual(state.usage.calls.map((call) => call.action), ['start', 'status', 'submit'])
  assert.deepEqual(state.usage.calls.map((call) => call.bytes), [utf8Bytes(first.text), utf8Bytes(resumed.text), utf8Bytes(second.text)])
  assert.equal(state.usage.modelVisibleBytes, utf8Bytes(first.text) + utf8Bytes(resumed.text) + utf8Bytes(second.text))
  assert.ok(state.usage.local.bytesOut > 0 && state.usage.local.linesOut > 0)

  const duplicate = await submitRun({ workspace, runId: first.runId, result: 'Different answer must be ignored.', maxBytes: 4096 })
  assert.equal(duplicate.status, 'completed')
  assert.match(duplicate.text, /note: result ignored because the run was already completed/)
  assert.match(await readText(workspace, `.generic-workflow/runs/${first.runId}/final.md`), /AGENT=A useful synthesis\./)
  assert.equal(await readText(workspace, `.generic-workflow/runs/${first.runId}/post.count`), '1', 'idempotent submit must not rerun post-local steps')
})

function conditionSum(state, key) {
  return state.steps.filter((step) => step.type !== 'agent').reduce((sum, step) => sum + Number(step.metrics?.[key] ?? 0), 0)
}

test('input validation: required, type, unknown, malformed workflow, and bad submit', async (t) => {
  const workspace = await makeWorkspace(t, 'input-')
  await writeWorkflow(workspace, 'checked', {
    inputs: {
      title: { type: 'string', required: true },
      count: { type: 'integer', default: 2 },
      enabled: { type: 'boolean', default: true },
      ratio: { type: 'number' },
    },
    steps: [{ id: 'think', type: 'agent', prompt: 'Title {{inputs.title}}, count {{inputs.count}}, enabled {{inputs.enabled}}' }],
  })
  await assert.rejects(() => startRun({ workspace, workflow: 'checked', inputs: {} }), { code: 'INPUT_REQUIRED' })
  await assert.rejects(() => startRun({ workspace, workflow: 'checked', inputs: { title: 'ok', count: '2' } }), { code: 'INPUT_INVALID' })
  await assert.rejects(() => startRun({ workspace, workflow: 'checked', inputs: { title: 'ok', ratio: Number.NaN } }), { code: 'INPUT_INVALID' })
  await assert.rejects(() => startRun({ workspace, workflow: 'checked', inputs: { title: 'ok', surprise: 1 } }), { code: 'INPUT_UNKNOWN' })
  await assert.rejects(() => startRun({ workspace, workflow: 'checked', inputs: 'not-an-object' }), { code: 'INPUT_INVALID' })
  await assert.rejects(() => startRun({ workspace, workflow: 'checked', inputs: { title: 123 } }), { code: 'INPUT_INVALID' })
  assert.deepEqual(await fs.readdir(path.join(workspace, '.generic-workflow', 'runs')).catch(() => []), [], 'invalid inputs must not create a run')

  const valid = await startRun({ workspace, workflow: 'checked', inputs: { title: 'Hello', ratio: 1.5, enabled: false } })
  assert.equal(valid.status, 'awaiting_agent')
  assert.match(valid.text, /Title Hello, count 2, enabled false/)
  await assert.rejects(() => submitRun({ workspace, runId: valid.runId, result: '   ' }), { code: 'RESULT_REQUIRED' })
  await assert.rejects(() => submitRun({ workspace, runId: valid.runId, result: 42 }), { code: 'RESULT_REQUIRED' })
  await assert.rejects(() => startRun({ workspace, workflow: 'missing', inputs: {} }), { code: 'WORKFLOW_NOT_FOUND' })
  await assert.rejects(() => startRun({ workspace, workflow: '../checked', inputs: {} }), { code: 'WORKFLOW_NAME_INVALID' })
  await assert.rejects(() => startRun({ workspace, workflow: 'checked', inputs: { title: 'x' }, maxBytes: 10 }), { code: 'INVALID_MAX_BYTES' })

  await writeWorkflow(workspace, 'no-agent', { steps: [{ id: 'a', type: 'write', to: 'a.txt', content: 'a' }, { id: 'b', type: 'write', to: 'b.txt', content: 'b' }] })
  await assert.rejects(() => startRun({ workspace, workflow: 'no-agent', inputs: {} }), { code: 'WORKFLOW_INVALID' })
  await writeWorkflow(workspace, 'default-conflict', { inputs: { a: { required: true, default: 'x' } }, steps: [{ id: 'a', type: 'agent', prompt: 'x' }] })
  await assert.rejects(() => startRun({ workspace, workflow: 'default-conflict', inputs: {} }), { code: 'WORKFLOW_INVALID' })
  await writeWorkflow(workspace, 'typo', { steps: [{ id: 'a', type: 'agent', prompt: 'x', unknownField: true }] })
  await assert.rejects(() => startRun({ workspace, workflow: 'typo', inputs: {} }), { code: 'WORKFLOW_INVALID' })
})

test('a failed command is explicit and retry reruns only that step', async (t) => {
  const workspace = await makeWorkspace(t, 'retry-')
  await put(workspace, 'scripts/bump.mjs', bumpScript())
  await put(workspace, 'scripts/flaky.mjs', [
    "import fs from 'node:fs/promises'",
    'const [counter, secret] = process.argv.slice(2)',
    'let n = 0',
    "try { n = Number(await fs.readFile(counter, 'utf8')) || 0 } catch {}",
    'n += 1',
    "await fs.writeFile(counter, String(n), 'utf8')",
    "console.log(`attempt=${n} token=${secret} api_key=sk-1234567890abcdef`) ",
    "console.log('ordinary stdout remains visible for diagnosis')",
    "const control = (await fs.readFile('control.txt', 'utf8')).trim()",
    "if (control !== 'ok') { console.error(`flaky failed: password=${secret}`); process.exit(7) }",
    "console.log('flaky recovered')",
    '',
  ].join('\n'))
  await put(workspace, 'control.txt', 'fail\n')
  await writeWorkflow(workspace, 'flaky', {
    inputs: { secret: { type: 'string', secret: true, required: true } },
    steps: [
      { id: 'pre', type: 'command', command: [nodeExecutable, 'scripts/bump.mjs'], args: ['{{runDir}}/pre.count', 'pre'] },
      { id: 'flaky', type: 'command', command: [nodeExecutable, 'scripts/flaky.mjs'], args: ['{{runDir}}/flaky.count', '{{inputs.secret}}'] },
      { id: 'think', type: 'agent', prompt: 'Say ok after local recovery.' },
      { id: 'post', type: 'command', command: [nodeExecutable, 'scripts/bump.mjs'], args: ['{{runDir}}/post.count', 'post'] },
    ],
  })
  const failed = await startRun({ workspace, workflow: 'flaky', inputs: { secret: SECRET }, maxBytes: 1024 })
  assert.equal(failed.status, 'failed')
  assert.ok(utf8Bytes(failed.text) <= 1024)
  assert.match(failed.text, /failedStep: flaky/)
  assert.match(failed.text, /error: COMMAND_FAILED: command in step flaky exited with code 7/)
  assert.match(failed.text, /action "retry"/)
  assert.ok(!failed.text.includes(SECRET), 'failure preview must not leak declared secret')
  assert.ok(!failed.text.includes('sk-1234567890abcdef'))
  assert.match(failed.text, /\[REDACTED\]/)
  let state = await inspectRun(workspace, failed.runId)
  assert.equal(state.status, 'failed')
  assert.equal(state.pc, 1)
  assert.equal(state.error.code, 'COMMAND_FAILED')
  assert.equal(state.error.stepId, 'flaky')
  assert.equal(state.steps[1].error.code, 'COMMAND_FAILED')
  assert.equal(state.steps[1].metrics.exitCode, 7)
  assert.equal(state.steps[2].status, 'pending')
  const stdoutLog = await readText(workspace, `.generic-workflow/runs/${failed.runId}/logs/flaky.stdout.log`)
  const stderrLog = await readText(workspace, `.generic-workflow/runs/${failed.runId}/logs/flaky.stderr.log`)
  assert.match(stdoutLog, /ordinary stdout remains visible/)
  assert.match(stdoutLog, /\[REDACTED\]/)
  assert.ok(!stdoutLog.includes(SECRET) && !stderrLog.includes(SECRET), 'declared secret must not appear in logs')
  assert.ok(!stdoutLog.includes('sk-1234567890abcdef'), 'common key shapes must be redacted')
  assert.match(stderrLog, /flaky failed/)
  assert.equal(await readText(workspace, `.generic-workflow/runs/${failed.runId}/flaky.count`), '1')

  const ignored = await getRunStatus({ workspace, runId: failed.runId, maxBytes: 1024 })
  assert.equal(ignored.status, 'failed')
  await put(workspace, 'control.txt', 'ok\n')
  const retried = await retryRun({ workspace, runId: failed.runId, maxBytes: 1024 })
  assert.equal(retried.status, 'awaiting_agent')
  assert.match(retried.text, /Say ok after local recovery/)
  assert.equal(await readText(workspace, `.generic-workflow/runs/${failed.runId}/pre.count`), '1', 'successful step before failure must not rerun')
  assert.equal(await readText(workspace, `.generic-workflow/runs/${failed.runId}/flaky.count`), '2')
  state = await inspectRun(workspace, failed.runId)
  assert.equal(state.steps[0].attempts, 1)
  assert.equal(state.steps[1].attempts, 2)
  assert.equal(state.status, 'awaiting_agent')
  const done = await submitRun({ workspace, runId: failed.runId, result: 'ok', maxBytes: 1024 })
  assert.equal(done.status, 'completed')
  assert.equal(await readText(workspace, `.generic-workflow/runs/${failed.runId}/pre.count`), '1')
  assert.equal(await readText(workspace, `.generic-workflow/runs/${failed.runId}/post.count`), '1')
  state = await inspectRun(workspace, failed.runId)
  assert.deepEqual(state.usage.calls.map((call) => call.action), ['start', 'status', 'retry', 'submit'])
})

test('a failure after submit keeps the answer and retry runs only the failed post-agent command', async (t) => {
  const workspace = await makeWorkspace(t, 'post-fail-')
  await put(workspace, 'scripts/bump.mjs', bumpScript())
  await put(workspace, 'scripts/gate.mjs', [
    "import fs from 'node:fs/promises'",
    "const file = process.argv[2]",
    'let n = 0',
    "try { n = Number(await fs.readFile(file, 'utf8')) || 0 } catch {}",
    'n += 1',
    "await fs.writeFile(file, String(n), 'utf8')",
    "if (n === 1) { console.error('first post-agent attempt fails'); process.exit(3) }",
    "console.log(`gate passed on attempt ${n}`)",
    '',
  ].join('\n'))
  await writeWorkflow(workspace, 'post-gate', {
    steps: [
      { id: 'pre', type: 'command', command: [nodeExecutable, 'scripts/bump.mjs'], args: ['{{runDir}}/pre.count', 'pre'] },
      { id: 'think', type: 'agent', prompt: 'Give a short answer.' },
      { id: 'gate', type: 'command', command: [nodeExecutable, 'scripts/gate.mjs'], args: ['{{runDir}}/gate.count'] },
      { id: 'save', type: 'write', to: 'saved.txt', content: 'answer={{agent}}' },
    ],
  })
  const paused = await startRun({ workspace, workflow: 'post-gate', inputs: {}, maxBytes: 1024 })
  assert.equal(paused.status, 'awaiting_agent')
  const failed = await submitRun({ workspace, runId: paused.runId, result: 'keep me', maxBytes: 1024 })
  assert.equal(failed.status, 'failed')
  assert.match(failed.text, /failedStep: gate/)
  assert.equal(await readText(workspace, `.generic-workflow/runs/${paused.runId}/pre.count`), '1')
  assert.equal(await readText(workspace, `.generic-workflow/runs/${paused.runId}/gate.count`), '1')
  await assert.rejects(fs.access(path.join(workspace, '.generic-workflow', 'runs', paused.runId, 'saved.txt')), { code: 'ENOENT' })
  let state = await inspectRun(workspace, paused.runId)
  assert.equal(state.agent.submitted, true)
  assert.equal(state.steps[2].status, 'failed')
  assert.equal(state.steps[3].status, 'pending')
  const retried = await retryRun({ workspace, runId: paused.runId, maxBytes: 1024 })
  assert.equal(retried.status, 'completed')
  assert.match(retried.text, /answer=keep me/)
  assert.equal(await readText(workspace, `.generic-workflow/runs/${paused.runId}/pre.count`), '1')
  assert.equal(await readText(workspace, `.generic-workflow/runs/${paused.runId}/gate.count`), '2')
  assert.equal(await readText(workspace, `.generic-workflow/runs/${paused.runId}/saved.txt`), 'answer=keep me')
  state = await inspectRun(workspace, paused.runId)
  assert.equal(state.agent.submitted, true)
  assert.equal(state.usage.calls.length, 3)
  assert.match((await readText(workspace, `.generic-workflow/runs/${paused.runId}/logs/gate.stdout.log`)), /gate passed on attempt 2/)
})

test('same run cannot be advanced concurrently; the loser gets RUN_BUSY', async (t) => {
  const workspace = await makeWorkspace(t, 'lock-')
  await put(workspace, 'scripts/slow.mjs', [
    "import fs from 'node:fs/promises'",
    "const [file, ms] = process.argv.slice(2)",
    'let n = 0',
    "try { n = Number(await fs.readFile(file, 'utf8')) || 0 } catch {}",
    "await new Promise((resolve) => setTimeout(resolve, Number(ms)))",
    "await fs.writeFile(file, String(n + 1), 'utf8')",
    "console.log('slow post step finished')",
    '',
  ].join('\n'))
  await writeWorkflow(workspace, 'slow', {
    steps: [
      { id: 'think', type: 'agent', prompt: 'Think briefly.' },
      { id: 'slow', type: 'command', command: [nodeExecutable, 'scripts/slow.mjs'], args: ['{{runDir}}/slow.count', '450'] },
    ],
  })
  const paused = await startRun({ workspace, workflow: 'slow', inputs: {} })
  const lockPath = path.join(workspace, '.generic-workflow', 'runs', paused.runId, 'lock.json')
  const first = submitRun({ workspace, runId: paused.runId, result: 'one answer', maxBytes: 1024 })
  await waitFor(async () => fs.access(lockPath).then(() => true, () => false))
  await assert.rejects(() => submitRun({ workspace, runId: paused.runId, result: 'racing answer', maxBytes: 1024 }), (error) => {
    assert.equal(error.code, 'RUN_BUSY')
    assert.match(error.message, /already being advanced/)
    return true
  })
  await assert.rejects(() => getRunStatus({ workspace, runId: paused.runId }), { code: 'RUN_BUSY' })
  const winner = await first
  assert.equal(winner.status, 'completed')
  assert.equal(await readText(workspace, `.generic-workflow/runs/${paused.runId}/slow.count`), '1')
  const state = await inspectRun(workspace, paused.runId)
  assert.equal(state.usage.calls.filter((call) => call.action === 'submit').length, 1)
  await assert.rejects(fs.access(lockPath), { code: 'ENOENT' }, 'lock is released after the call')
})

test('an interrupted running state is preserved and becomes explicitly retryable', async (t) => {
  const workspace = await makeWorkspace(t, 'interrupt-')
  await put(workspace, 'scripts/bump.mjs', bumpScript())
  await writeWorkflow(workspace, 'interruptible', {
    steps: [
      { id: 'pre', type: 'command', command: [nodeExecutable, 'scripts/bump.mjs'], args: ['{{runDir}}/pre.count', 'pre'] },
      { id: 'think', type: 'agent', prompt: 'Continue.' },
      { id: 'post', type: 'command', command: [nodeExecutable, 'scripts/bump.mjs'], args: ['{{runDir}}/post.count', 'post'] },
    ],
  })
  const paused = await startRun({ workspace, workflow: 'interruptible', inputs: {} })
  const statePath = path.join(workspace, '.generic-workflow', 'runs', paused.runId, 'state.json')
  // Simulate a process stopping after the durable "running" write but before
  // the post-agent command completed. The lock is already gone in this fixture.
  const crashed = JSON.parse(await fs.readFile(statePath, 'utf8'))
  await put(workspace, `.generic-workflow/runs/${paused.runId}/agent-result.md`, 'answer kept before the crash')
  crashed.status = 'running'
  crashed.pc = 2
  crashed.agent.submitted = true
  crashed.steps[1].status = 'completed'
  crashed.steps[2].status = 'running'
  await fs.writeFile(statePath, JSON.stringify(crashed, null, 2), 'utf8')
  const recovered = await getRunStatus({ workspace, runId: paused.runId })
  assert.equal(recovered.status, 'failed')
  assert.match(recovered.text, /error: INTERRUPTED/)
  const retried = await retryRun({ workspace, runId: paused.runId })
  assert.equal(retried.status, 'completed')
  assert.equal(await readText(workspace, `.generic-workflow/runs/${paused.runId}/pre.count`), '1')
  assert.equal(await readText(workspace, `.generic-workflow/runs/${paused.runId}/post.count`), '1')
  assert.equal((await sleep(1), await inspectRun(workspace, paused.runId)).status, 'completed')
})

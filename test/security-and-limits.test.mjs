import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { getRunStatus, inspectRun, retryRun, startRun, submitRun } from '../src/engine.js'
import { countLines, redactText, sliceUtf8, truncateUtf8, utf8Bytes } from '../src/text.js'
import { makeWorkspace, nodeExecutable, put, readRunState, readText, writeWorkflow } from './helpers.mjs'

test('UTF-8 truncation, line counting, and redaction primitives', () => {
  const text = 'A😀你B'
  assert.equal(utf8Bytes(text), 9)
  for (let limit = 0; limit <= 10; limit++) {
    const piece = sliceUtf8(text, limit)
    assert.ok(utf8Bytes(piece) <= limit)
    assert.ok(!piece.includes('\uFFFD'))
    assert.ok(text.startsWith(piece))
  }
  for (const limit of [0, 1, 10, 20, 50, 80]) {
    const result = truncateUtf8(text.repeat(20), limit, { fullAt: 'sample.txt' })
    assert.ok(utf8Bytes(result.text) <= limit, `limit ${limit}`)
    assert.ok(!result.text.includes('\uFFFD'))
    if (limit >= 16 && limit < utf8Bytes(text.repeat(20))) {
      assert.equal(result.truncated, true)
      assert.match(result.text, /truncated/)
    }
  }
  assert.equal(countLines(''), 0)
  assert.equal(countLines('a'), 1)
  assert.equal(countLines('a\n'), 1)
  assert.equal(countLines('a\r\nb\r\n'), 2)
  const log = redactText('token=abc123456 password: hunter2 Authorization: Bearer abcdefghijkl sk-1234567890abcdef', ['hunter2'])
  assert.ok(!log.includes('hunter2') && !log.includes('abc123456') && !log.includes('abcdefghijkl') && !log.includes('sk-1234567890abcdef'))
})

test('path traversal and reserved internal paths are rejected before writes escape', async (t) => {
  const workspace = await makeWorkspace(t, 'traversal-')
  const parent = path.dirname(workspace)
  const escapedFiles = ['escape-write.txt', 'escape-absolute.txt', 'escape-render.txt']
  for (const name of escapedFiles) await fs.rm(path.join(parent, name), { force: true })
  const invalid = [
    ['write-up', { steps: [{ id: 'think', type: 'agent', prompt: 'x' }, { id: 'out', type: 'write', to: '../escape-write.txt', content: 'bad' }] }],
    ['write-nested', { steps: [{ id: 'think', type: 'agent', prompt: 'x' }, { id: 'out', type: 'write', to: 'sub/../../escape-write.txt', content: 'bad' }] }],
    ['write-absolute', { steps: [{ id: 'think', type: 'agent', prompt: 'x' }, { id: 'out', type: 'write', to: path.join(parent, 'escape-absolute.txt'), content: 'bad' }] }],
    ['render-template-up', { steps: [{ id: 'think', type: 'agent', prompt: 'x' }, { id: 'out', type: 'render', template: '../../outside.md', to: 'ok.md' }] }],
    ['collect-up', { steps: [{ id: 'in', type: 'collect', from: '../', to: 'collected.md' }, { id: 'think', type: 'agent', prompt: 'x' }] }],
    ['collect-internal', { steps: [{ id: 'in', type: 'collect', from: '.generic-workflow/workflows', to: 'collected.md' }, { id: 'think', type: 'agent', prompt: 'x' }] }],
    ['context-state', { steps: [{ id: 'think', type: 'agent', prompt: 'x', context: ['state.json'] }] }],
    ['context-logs', { steps: [{ id: 'think', type: 'agent', prompt: 'x', context: ['logs/a.log'] }] }],
    ['prompt-up', { steps: [{ id: 'think', type: 'agent', promptFile: '../../../outside.md' }] }],
    ['overwrite-state', { steps: [{ id: 'think', type: 'agent', prompt: 'x' }, { id: 'out', type: 'write', to: 'state.json', content: 'bad' }] }],
    ['command-cwd-up', { steps: [{ id: 'run', type: 'command', command: [nodeExecutable, '-e', '0'], cwd: '../' }, { id: 'think', type: 'agent', prompt: 'x' }] }],
  ]
  for (const [name, definition] of invalid) {
    await writeWorkflow(workspace, name, definition)
    await assert.rejects(
      () => startRun({ workspace, workflow: name, inputs: {} }),
      (error) => ['PATH_ESCAPE', 'WORKFLOW_INVALID'].includes(error.code),
      `${name} must be rejected`,
    )
  }
  for (const name of escapedFiles) await assert.rejects(fs.access(path.join(parent, name)), { code: 'ENOENT' })
  await assert.rejects(fs.access(path.join(workspace, '.generic-workflow', 'runs')), { code: 'ENOENT' }, 'invalid recipe is rejected before a run directory is allocated')
  await assert.rejects(() => getRunStatus({ workspace, runId: '../anything' }), { code: 'RUN_ID_INVALID' })
  await assert.rejects(() => submitRun({ workspace, runId: '../../anything', result: 'x' }), { code: 'RUN_ID_INVALID' })
  await assert.rejects(() => retryRun({ workspace, runId: '..\\anything' }), { code: 'RUN_ID_INVALID' })
  await assert.rejects(() => getRunStatus({ workspace, runId: 'not-a-real-run' }), { code: 'RUN_NOT_FOUND' })
})

test('symlinked sources and run roots cannot redirect engine reads or writes outside the workspace', async (t) => {
  const workspace = await makeWorkspace(t, 'link-')
  const outside = await makeWorkspace(t, 'outside-')
  const outsideNote = path.join(outside, 'private.txt')
  await put(outside, 'private.txt', 'material outside the allowed root\n')
  const link = path.join(workspace, 'notes-link')
  try {
    await fs.symlink(outside, link, 'junction')
  } catch (error) {
    if (['EPERM', 'EACCES', 'ENOTSUP'].includes(error.code)) {
      t.skip(`directory links unavailable here: ${error.code}`)
      return
    }
    throw error
  }
  await writeWorkflow(workspace, 'linked-read', {
    steps: [
      { id: 'collect', type: 'collect', from: 'notes-link', to: 'collected.md' },
      { id: 'think', type: 'agent', prompt: 'x' },
    ],
  })
  const result = await startRun({ workspace, workflow: 'linked-read', inputs: {} })
  assert.equal(result.status, 'failed')
  assert.match(result.text, /error: PATH_ESCAPE/)
  const state = await inspectRun(workspace, result.runId)
  assert.equal(state.error.code, 'PATH_ESCAPE')
  await assert.rejects(fs.access(path.join(workspace, '.generic-workflow', 'runs', result.runId, 'collected.md')), { code: 'ENOENT' })
  assert.equal(await readText(outside, 'private.txt'), 'material outside the allowed root\n')
})

test('an engine-managed output symlink cannot escape the run directory', async (t) => {
  const workspace = await makeWorkspace(t, 'outlink-')
  const outside = await makeWorkspace(t, 'outside-target-')
  // Probe link support before building the recipe.
  const probe = path.join(workspace, 'probe-link')
  try {
    await fs.symlink(outside, probe, 'junction')
  } catch (error) {
    if (['EPERM', 'EACCES', 'ENOTSUP'].includes(error.code)) {
      t.skip(`directory links unavailable here: ${error.code}`)
      return
    }
    throw error
  }
  await put(workspace, 'scripts/mklink.mjs', [
    "import fs from 'node:fs/promises'",
    "await fs.symlink(process.argv[3], process.argv[2], 'junction')",
    '',
  ].join('\n'))
  await writeWorkflow(workspace, 'escape-output', {
    steps: [
      { id: 'link', type: 'command', command: [nodeExecutable, 'scripts/mklink.mjs'], args: ['{{runDir}}/redirect', outside] },
      { id: 'think', type: 'agent', prompt: 'x' },
      { id: 'out', type: 'write', to: 'redirect/escaped.txt', content: 'should stay inside' },
    ],
  })
  const paused = await startRun({ workspace, workflow: 'escape-output', inputs: {} })
  assert.equal(paused.status, 'awaiting_agent', 'the trusted setup command itself runs normally')
  const failed = await submitRun({ workspace, runId: paused.runId, result: 'go' })
  assert.equal(failed.status, 'failed')
  assert.match(failed.text, /failedStep: out/)
  assert.match(failed.text, /PATH_ESCAPE/)
  await assert.rejects(fs.access(path.join(outside, 'escaped.txt')), { code: 'ENOENT' })
  const state = await inspectRun(workspace, paused.runId)
  assert.equal(state.error.code, 'PATH_ESCAPE')
})

test('a pre-existing runs symlink to outside is rejected before any directory is created there', async (t) => {
  const workspace = await makeWorkspace(t, 'runs-link-')
  const outside = await makeWorkspace(t, 'outside-runs-')
  await writeWorkflow(workspace, 'simple', { steps: [{ id: 'think', type: 'agent', prompt: 'x' }] })
  try {
    await fs.symlink(outside, path.join(workspace, '.generic-workflow', 'runs'), 'junction')
  } catch (error) {
    if (['EPERM', 'EACCES', 'ENOTSUP'].includes(error.code)) {
      t.skip(`directory links unavailable here: ${error.code}`)
      return
    }
    throw error
  }
  await assert.rejects(() => startRun({ workspace, workflow: 'simple', inputs: {} }), { code: 'PATH_ESCAPE' })
  assert.deepEqual(await fs.readdir(outside), [])
})

test('agent maxBytes and tool maxBytes bound prompts and previews without corrupting saved text', async (t) => {
  const workspace = await makeWorkspace(t, 'bound-')
  const prompt = `START-頭 ${'🙂'.repeat(500)} END-MARKER`
  await writeWorkflow(workspace, 'long', {
    steps: [
      { id: 'think', type: 'agent', prompt, maxBytes: 512 },
      { id: 'save', type: 'write', to: 'saved.txt', content: '{{agent}}' },
    ],
  })
  const smallToolCap = await startRun({ workspace, workflow: 'long', inputs: {}, maxBytes: 300 })
  assert.equal(smallToolCap.status, 'awaiting_agent')
  assert.equal(smallToolCap.truncated, true)
  assert.ok(utf8Bytes(smallToolCap.text) <= 300)
  assert.match(smallToolCap.text, /\[truncated: kept \d+ of \d+ bytes; full text: \.generic-workflow\/runs\/.+agent-prompt\.md\]/)
  assert.ok(smallToolCap.text.startsWith('status: awaiting_agent\nrunId: '))
  assert.ok(!smallToolCap.text.includes('\uFFFD'))
  let state = await inspectRun(workspace, smallToolCap.runId)
  const think = state.steps[0]
  assert.equal(think.maxBytes, 512)
  assert.equal(think.metrics.promptBytes, utf8Bytes(prompt))
  assert.ok(think.metrics.promptBytes > 512)
  const savedPrompt = await readText(workspace, `.generic-workflow/runs/${smallToolCap.runId}/agent-prompt.md`)
  assert.equal(savedPrompt, prompt, 'the complete local prompt is preserved, not silently dropped')
  assert.equal(utf8Bytes(savedPrompt), think.metrics.promptBytes)
  assert.equal(state.usage.calls[0].bytes, utf8Bytes(smallToolCap.text))
  assert.equal(state.usage.calls[0].truncated, true)

  // The status body still obeys the recipe cap (512), then appends the compact
  // agentUsage footer within the caller's 4096-byte tool cap.
  const recipeCap = await getRunStatus({ workspace, runId: smallToolCap.runId, maxBytes: 4096 })
  assert.ok(utf8Bytes(recipeCap.text) <= 4096)
  assert.ok(utf8Bytes(recipeCap.text) > 512)
  assert.match(recipeCap.text, /truncated/)
  assert.match(recipeCap.text, /\nagentUsage: unavailable \(no usage reader was supplied by the host\)$/)
  assert.equal(recipeCap.truncated, true)

  const answer = '结论🙂'.repeat(2500)
  const completed = await submitRun({ workspace, runId: smallToolCap.runId, result: answer, maxBytes: 300 })
  assert.equal(completed.status, 'completed')
  assert.equal(completed.truncated, true)
  assert.ok(utf8Bytes(completed.text) <= 300)
  assert.ok(!completed.text.includes('\uFFFD'))
  assert.match(completed.text, /truncated: kept \d+ of \d+ bytes; full text: \.generic-workflow\/runs\/.+saved\.txt/)
  assert.equal(await readText(workspace, `.generic-workflow/runs/${smallToolCap.runId}/saved.txt`), answer)
  state = await inspectRun(workspace, smallToolCap.runId)
  assert.equal(state.usage.calls.length, 3)
  assert.ok(state.usage.calls.every((call) => call.bytes <= 4096))
  assert.ok(state.usage.calls[0].bytes <= 300 && state.usage.calls[2].bytes <= 300)
  assert.equal(state.usage.modelVisibleBytes, state.usage.calls.reduce((sum, call) => sum + call.bytes, 0))
})

test('omitted commandPolicy asks by default; approval is required before any spawn', async (t) => {
  const workspace = await makeWorkspace(t, 'default-ask-')
  await put(workspace, 'scripts/mark.mjs', "import fs from 'node:fs'; fs.writeFileSync('ran.txt', 'yes')\n")
  await writeWorkflow(workspace, 'untrusted', {
    steps: [
      { id: 'run', type: 'command', command: [nodeExecutable, 'scripts/mark.mjs'] },
      { id: 'think', type: 'agent', prompt: 'Say ok.' },
    ],
  }, { trusted: false })
  const blocked = await startRun({ workspace, workflow: 'untrusted' })
  assert.equal(blocked.status, 'failed')
  assert.match(blocked.text, /COMMAND_APPROVAL_REQUIRED/)
  assert.match(blocked.text, /default is ask/)
  await assert.rejects(fs.access(path.join(workspace, 'ran.txt')), { code: 'ENOENT' })
  const state = await inspectRun(workspace, blocked.runId)
  assert.equal(state.executionSnapshot.mode, 'frozen-engine-inputs')
  assert.equal(state.steps[0].status, 'failed')
  let prompts = 0
  const approved = await startRun({ workspace, workflow: 'untrusted', approve: async (request) => {
    prompts += 1
    assert.equal(request.stepId, 'run')
    return true
  } })
  assert.equal(approved.status, 'awaiting_agent')
  assert.equal(prompts, 1)
  assert.equal(await readText(workspace, 'ran.txt'), 'yes')
})

test('run freezes engine-managed templates and prompt files; resume ignores later workspace edits and rejects frozen-file tampering', async (t) => {
  const workspace = await makeWorkspace(t, 'frozen-inputs-')
  await put(workspace, '.generic-workflow/workflows/templates/prompt.md', 'Summarize {{inputs.title}} only.')
  await put(workspace, '.generic-workflow/workflows/templates/final.md', 'V1:{{agent}}')
  await writeWorkflow(workspace, 'frozen', {
    inputs: { title: { type: 'string', default: 'notes' } },
    steps: [
      { id: 'think', type: 'agent', promptFile: 'templates/prompt.md', maxBytes: 2048 },
      { id: 'render', type: 'render', template: 'templates/final.md', to: 'final.md' },
    ],
  })
  const started = await startRun({ workspace, workflow: 'frozen' })
  assert.equal(started.status, 'awaiting_agent')
  assert.match(started.text, /snapshot: recipe\+2 engine files frozen; external scripts NOT frozen/)
  const runDir = path.join(workspace, '.generic-workflow', 'runs', started.runId)
  let state = await inspectRun(workspace, started.runId)
  assert.equal(state.executionSnapshot.mode, 'frozen-engine-inputs')
  assert.deepEqual(state.executionSnapshot.files.map(file => file.field), ['steps.think.promptFile', 'steps.render.template'])
  assert.deepEqual(state.executionSnapshot.files.map(file => file.source), ['templates/prompt.md', 'templates/final.md'])
  assert.deepEqual(state.executionSnapshot.files.map(file => file.storedAs), ['execution-inputs/templates/prompt.md', 'execution-inputs/templates/final.md'])
  const manifestText = await fs.readFile(path.join(runDir, 'execution-inputs.json'), 'utf8')
  const manifest = JSON.parse(manifestText)
  assert.equal(manifest.mode, 'frozen-engine-inputs')
  assert.equal(manifest.recipe.normalizedSha256, state.executionSnapshot.recipe.normalizedSha256)
  assert.match(manifest.notFrozen, /executables.*scripts.*not frozen/i)
  assert.equal(await fs.readFile(path.join(runDir, 'execution-inputs', 'templates', 'final.md'), 'utf8'), 'V1:{{agent}}')

  // Workspace edits after start cannot change the renderer used by submit/retry.
  await put(workspace, '.generic-workflow/workflows/templates/final.md', 'TAMPERED:{{agent}}')
  await put(workspace, '.generic-workflow/workflows/templates/prompt.md', 'TAMPERED PROMPT')
  const done = await submitRun({ workspace, runId: started.runId, result: 'answer', maxBytes: 4096 })
  assert.equal(done.status, 'completed')
  assert.match(done.text, /snapshot: recipe\+2 engine files frozen; external scripts NOT frozen/)
  assert.equal(await readText(workspace, `.generic-workflow/runs/${started.runId}/final.md`), 'V1:answer')

  // A second run detects edits to the frozen copy itself before accepting submit.
  await put(workspace, '.generic-workflow/workflows/templates/final.md', 'V2:{{agent}}')
  const second = await startRun({ workspace, workflow: 'frozen' })
  const secondDir = path.join(workspace, '.generic-workflow', 'runs', second.runId)
  await fs.writeFile(path.join(secondDir, 'execution-inputs', 'templates', 'final.md'), 'EVIL:{{agent}}', 'utf8')
  await assert.rejects(() => submitRun({ workspace, runId: second.runId, result: 'answer' }), { code: 'EXECUTION_SNAPSHOT_TAMPERED' })
  state = await inspectRun(workspace, second.runId)
  assert.equal(state.status, 'awaiting_agent', 'failed verification leaves the paused run intact for inspection')
  assert.equal(state.agent.submitted, false)
  await assert.rejects(fs.access(path.join(secondDir, 'agent-result.md')), { code: 'ENOENT' })
})

test('external command scripts are explicitly not frozen and retry observes the changed script', async (t) => {
  const workspace = await makeWorkspace(t, 'external-script-')
  const script = 'scripts/check.mjs'
  await put(workspace, script, "console.error('script-v1 failed'); process.exit(4)\n")
  await writeWorkflow(workspace, 'external', {
    steps: [
      { id: 'check', type: 'command', command: [nodeExecutable, script] },
      { id: 'think', type: 'agent', prompt: 'Say ok.' },
    ],
  })
  const failed = await startRun({ workspace, workflow: 'external', maxBytes: 1024 })
  assert.equal(failed.status, 'failed')
  assert.match(failed.text, /snapshot: recipe\+0 engine files frozen; external scripts NOT frozen \[check\]/)
  let state = await inspectRun(workspace, failed.runId)
  assert.deepEqual(state.executionSnapshot.externalCommands, [{ stepId: 'check', executable: nodeExecutable, argv: [nodeExecutable, script] }])
  await put(workspace, script, "console.log('script-v2 ran');\n")
  const retried = await retryRun({ workspace, runId: failed.runId, maxBytes: 1024 })
  assert.equal(retried.status, 'awaiting_agent')
  assert.match(await readText(workspace, `.generic-workflow/runs/${failed.runId}/logs/check.stdout.log`), /script-v2 ran/)
  state = await inspectRun(workspace, failed.runId)
  assert.equal(state.steps[0].attempts, 2)
})

test('ordinary long command output stays in local logs while the tool result stays bounded', async (t) => {
  const workspace = await makeWorkspace(t, 'logs-')
  await put(workspace, 'scripts/noisy.mjs', [
    "const line = 'ordinary deterministic log output ' + 'x'.repeat(60) + '\\n'",
    'for (let i = 0; i < 1500; i++) process.stdout.write(line)',
    "console.error('short warning for the operator')",
    '',
  ].join('\n'))
  await writeWorkflow(workspace, 'noisy', {
    steps: [
      { id: 'noise', type: 'command', command: [nodeExecutable, 'scripts/noisy.mjs'] },
      { id: 'think', type: 'agent', prompt: 'Return only OK.' },
    ],
  })
  const paused = await startRun({ workspace, workflow: 'noisy', inputs: {}, maxBytes: 512 })
  assert.equal(paused.status, 'awaiting_agent')
  assert.ok(utf8Bytes(paused.text) <= 512)
  assert.ok(!paused.text.includes('ordinary deterministic log output'))
  const state = await readRunState(workspace, paused.runId)
  const noise = state.steps[0]
  assert.ok(noise.metrics.stdoutBytes > 100_000)
  assert.ok(state.usage.local.bytesIn > 100_000)
  assert.equal(state.usage.calls[0].bytes, utf8Bytes(paused.text))
  assert.ok(state.usage.calls[0].bytes < 512)
  const log = await readText(workspace, `.generic-workflow/runs/${paused.runId}/logs/noise.stdout.log`)
  assert.equal(utf8Bytes(log), noise.metrics.stdoutBytes)
  assert.match(log, /ordinary deterministic log output/)
  assert.equal(await readText(workspace, `.generic-workflow/runs/${paused.runId}/logs/noise.stderr.log`), 'short warning for the operator\n')
})

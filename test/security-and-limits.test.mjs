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

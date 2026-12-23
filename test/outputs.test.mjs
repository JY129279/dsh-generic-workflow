import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { startRun, submitRun, retryRun, getRunStatus, inspectRun, inspectRunTrace } from '../src/engine.js'
import { listCompletedOutputRecords, getCompletedOutputRecord, readCompletedOutput, formatOutputPreview, formatOutputsList } from '../src/engine.js'
import { normalizePluginConfig } from '../src/config.js'
import { normalizeOutputSettings } from '../src/outputs.js'
import { apply } from '../index.js'
import { createUiBridge, UI_ROUTES } from '../src/ui-server.js'
import { makeWorkspace, put, readRunState, readText, writeWorkflow } from './helpers.mjs'

const SECRET = 'published-secret-token-7c4f91'

async function outputWorkflow(workspace, name = 'deliver', extra = {}) {
  await writeWorkflow(workspace, name, {
    inputs: { topic: { type: 'string', default: 'Quarterly notes' }, token: { type: 'string', default: SECRET, secret: true } },
    steps: [
      { id: 'facts', type: 'write', to: 'facts.txt', final: false, content: 'facts for {{inputs.topic}}; token={{inputs.token}}' },
      { id: 'think', type: 'agent', prompt: 'Use these facts: {{steps.facts.text}}', maxBytes: 1024 },
      { id: 'deliver', type: 'write', to: 'deliver.md', content: '# {{inputs.topic}}\nTOKEN={{inputs.token}}\nBODY={{agent}}\n' },
      { id: 'scratch', type: 'write', to: 'scratch.log', final: false, content: 'debug token={{inputs.token}}' },
    ],
    ...extra,
  })
}

const PUBLISH_PLUGIN = (overrides = {}) => ({
  outputs: {
    enabled: true,
    root: 'outbox',
    template: '{{workflow}}/{{date}}/{{runId}}',
    overwrite: 'error',
    ...overrides,
  },
})

test('output settings validation: workspace-relative only, safe naming tokens, internal roots forbidden except legacy default', async (t) => {
  assert.deepEqual(normalizeOutputSettings(undefined, { allowEnabled: true }), { enabled: false, root: '.generic-workflow/runs', template: '{{runId}}', overwrite: 'error' })
  assert.deepEqual(normalizeOutputSettings({ enabled: true, root: 'published', template: '{{workflow}}/{{date}}/{{time}}-{{runId}}', overwrite: 'version' }, { allowEnabled: true }), { enabled: true, root: 'published', template: '{{workflow}}/{{date}}/{{time}}-{{runId}}', overwrite: 'version' })
  assert.deepEqual(normalizeOutputSettings({ root: '.generic-workflow/runs', template: '{{runId}}' }), { root: '.generic-workflow/runs', template: '{{runId}}', overwrite: 'error' })
  for (const [raw, pattern] of [
    [{ enabled: 'yes' }, /enabled must be boolean/],
    [{ root: 'C:\\absolute\\out' }, /must be relative|absolute/i],
    [{ root: '/tmp/out' }, /must be relative|absolute/i],
    [{ root: '\\\\server\\share' }, /must be relative|absolute/i],
    [{ root: '../escape' }, /may not contain/],
    [{ root: 'safe/../../escape' }, /may not contain/],
    [{ root: '.generic-workflow/outputs' }, /outside \.generic-workflow/],
    [{ root: '.generic-workflow' }, /outside \.generic-workflow/],
    [{ root: '.generic-workflow/runs', template: 'custom-{{runId}}' }, /legacy pair/],
    [{ template: '{{unknown}}' }, /unknown placeholder/],
    [{ template: '{{workflow' }, /unmatched or malformed/],
    [{ template: '../escape/{{runId}}' }, /may not contain/],
    [{ template: '/abs/{{runId}}' }, /must be relative|absolute/i],
    [{ overwrite: 'clobber' }, /overwrite must be one of/],
    [{ root: 'ok', enabled: 'yes' }, /enabled must be boolean/],
  ]) {
    assert.throws(() => normalizeOutputSettings(raw, { allowEnabled: true }), (error) => {
      assert.equal(error.code, 'CONFIG_INVALID')
      assert.match(error.message, pattern)
      return true
    })
  }
  assert.throws(() => normalizeOutputSettings({ root: '../escape' }), { code: 'WORKFLOW_INVALID' })
  assert.equal(normalizePluginConfig({ outputs: { enabled: true, root: 'my-results', template: '{{workflow}}-{{runId}}', overwrite: 'replace' } }).outputs.root, 'my-results')
  const workspace = await makeWorkspace(t, 'outputs-schema-')
  for (const [name, outputs, pattern] of [
    ['recipe-abs', { root: 'C:\\private\\escape' }, /must be relative|absolute/i],
    ['recipe-dotdot', { root: 'outputs/../../escape' }, /may not contain/],
    ['recipe-internal', { root: '.generic-workflow/outputs' }, /outside \.generic-workflow/],
    ['recipe-token', { template: '{{inputs.topic}}' }, /unknown placeholder/],
    ['recipe-extra', { root: 'ok', enabled: true, magic: true }, /unknown field/],
  ]) {
    await writeWorkflow(workspace, name, { outputs, steps: [{ id: 'think', type: 'agent', prompt: 'x' }] })
    await assert.rejects(() => startRun({ workspace, workflow: name }), (error) => {
      assert.equal(error.code, 'WORKFLOW_INVALID')
      assert.match(error.message, pattern)
      return true
    })
  }
  await writeWorkflow(workspace, 'bad-final', { steps: [{ id: 'think', type: 'agent', prompt: 'x' }, { id: 'save', type: 'write', to: 'a.txt', content: 'a', final: 'no' }] })
  await assert.rejects(() => startRun({ workspace, workflow: 'bad-final' }), { code: 'WORKFLOW_INVALID', message: /steps\.save\.final must be boolean/ })
})

test('legacy default remains byte-compatible: no copy, final-only list, metadata, redacted bounded preview, and old state derivation', async (t) => {
  const workspace = await makeWorkspace(t, 'outputs-legacy-')
  await outputWorkflow(workspace, 'deliver')
  const paused = await startRun({ workspace, workflow: 'deliver' })
  assert.equal(paused.status, 'awaiting_agent')
  let state = await inspectRun(workspace, paused.runId)
  assert.equal(state.outputs.published.status, 'pending')
  assert.deepEqual(await listCompletedOutputRecords({ workspace }), [])
  const finalBody = 'Final body from the agent. '.repeat(30)
  const completed = await submitRun({ workspace, runId: paused.runId, result: finalBody })
  assert.equal(completed.status, 'completed', completed.text)
  state = await inspectRun(workspace, paused.runId)
  assert.equal(state.outputs.policy.source, 'legacy-default')
  assert.equal(state.outputs.policy.root, '.generic-workflow/runs')
  assert.equal(state.outputs.policy.template, '{{runId}}')
  assert.equal(state.outputs.policy.overwrite, 'error')
  assert.equal(state.outputs.published.status, 'same-as-run')
  assert.equal(state.outputs.published.directory, `.generic-workflow/runs/${paused.runId}`)
  assert.deepEqual(state.outputs.finalFiles.map(file => file.path), ['deliver.md'], 'collect/agent-helper/final:false intermediate scratch.log excluded')
  const only = state.outputs.finalFiles[0]
  assert.equal(only.type, 'write')
  assert.equal(only.id, 'deliver')
  assert.equal(only.bytes, Buffer.byteLength(`# Quarterly notes\nTOKEN=${SECRET}\nBODY=${finalBody}\n`))
  assert.equal(only.runPath, `.generic-workflow/runs/${paused.runId}/deliver.md`)
  assert.equal(only.publishedPath, only.runPath)
  assert.equal(only.publishedExists, undefined) // derived records from durable state are enriched on read, not mutated into state.json
  assert.equal(state.outputs.published.files[0].targetPath, only.runPath)
  assert.equal(state.outputs.published.files[0].redacted, false)
  const rawOriginal = await readText(workspace, `.generic-workflow/runs/${paused.runId}/deliver.md`)
  assert.ok(rawOriginal.includes(SECRET), 'original run artifact retains historical behavior')
  await assert.rejects(fs.access(path.join(workspace, 'outbox')), { code: 'ENOENT' })

  const records = await listCompletedOutputRecords({ workspace })
  assert.equal(records.length, 1)
  assert.equal(records[0].runId, paused.runId)
  assert.equal(records[0].status, 'completed')
  assert.equal(records[0].completedAt, state.completedAt)
  assert.equal(records[0].outputs.finalFiles[0].exists, true)
  assert.equal(records[0].outputs.finalFiles[0].publishedExists, true)
  const meta = await getCompletedOutputRecord({ workspace, runId: paused.runId })
  assert.equal(meta.outputs.finalFiles[0].bytes, only.bytes)

  const preview = await readCompletedOutput({ workspace, runId: paused.runId, file: 'deliver.md', maxBytes: 1024 })
  assert.equal(preview.ok, true)
  assert.equal(preview.sizeBytes, only.bytes)
  assert.equal(preview.generatedAt, only.generatedAt)
  assert.equal(preview.publishedStatus, 'same-as-run')
  assert.equal(preview.publishedPath, only.runPath)
  assert.match(preview.preview, /TOKEN=\[REDACTED\]/)
  assert.ok(!preview.preview.includes(SECRET))
  assert.equal(preview.truncated, false)
  const publishedPreview = await readCompletedOutput({ workspace, runId: paused.runId, file: 'published:deliver.md', maxBytes: 1024 })
  assert.equal(publishedPreview.publishedPath, only.runPath)
  assert.match(publishedPreview.preview, /\[REDACTED\]/)

  // Only explicitly registered final files are readable through this API.
  for (const file of ['facts.txt', 'scratch.log', 'state.json', '../state.json', 'logs/../state.json', 'missing.md', '']) {
    await assert.rejects(() => readCompletedOutput({ workspace, runId: paused.runId, file, maxBytes: 1024 }), (error) => ['OUTPUT_NOT_FOUND', 'OUTPUT_FILE_REQUIRED'].includes(error.code))
  }
  await assert.rejects(() => readCompletedOutput({ workspace, runId: '../escape', file: 'deliver.md' }), { code: 'RUN_ID_INVALID' })
  await assert.rejects(() => getCompletedOutputRecord({ workspace, runId: 'missing-run' }), { code: 'RUN_NOT_FOUND' })
  await assert.rejects(() => listCompletedOutputRecords({ workspace, limit: 0 }), { code: 'INVALID_LIMIT' })

  // Bounded tool formatting includes metadata and an explicit truncation marker.
  const formatted = await formatOutputPreview({ workspace, runId: paused.runId, file: 'deliver.md', maxBytes: 256 })
  assert.ok(Buffer.byteLength(formatted.text, 'utf8') <= 256)
  assert.equal(formatted.truncated, true)
  assert.match(formatted.text, /file: deliver\.md/)
  assert.match(formatted.text, /sizeBytes: \d+/)
  assert.match(formatted.text, /publishedStatus: same-as-run/)
  assert.match(formatted.text, /truncated: kept \d+ of \d+ bytes; full text: \.generic-workflow\/runs\//)
  assert.ok(!formatted.text.includes(SECRET))
  const listText = await formatOutputsList({ workspace, maxBytes: 2048 })
  assert.match(listText.text, /completedRuns: 1/)
  assert.match(listText.text, new RegExp(`runId: ${paused.runId}`))
  assert.match(listText.text, /deliver\.md \| \d+ bytes \| generatedAt=/)
  assert.match(listText.text, /publishStatus: same-as-run/)

  // Incomplete runs never expose outputs or appear as completed.
  const second = await startRun({ workspace, workflow: 'deliver' })
  await assert.rejects(() => getCompletedOutputRecord({ workspace, runId: second.runId }), { code: 'RUN_NOT_COMPLETED' })
  await assert.rejects(() => readCompletedOutput({ workspace, runId: second.runId, file: 'agent-result.md' }), { code: 'RUN_NOT_COMPLETED' })
  assert.equal((await listCompletedOutputRecords({ workspace })).length, 1)

  // Simulate pre-output durable state: delete outputs metadata; the reader derives the same final file.
  const statePath = path.join(workspace, '.generic-workflow', 'runs', paused.runId, 'state.json')
  const rawState = JSON.parse(await fs.readFile(statePath, 'utf8'))
  delete rawState.outputs
  await fs.writeFile(statePath, JSON.stringify(rawState, null, 2), 'utf8')
  const legacy = await getCompletedOutputRecord({ workspace, runId: paused.runId })
  assert.equal(legacy.outputs.policy.source, 'legacy-default')
  assert.deepEqual(legacy.outputs.finalFiles.map(file => file.path), ['deliver.md'])
  assert.equal(legacy.outputs.published.status, 'same-as-run')
  assert.equal((await readCompletedOutput({ workspace, runId: paused.runId, file: 'deliver.md' })).publishedStatus, 'same-as-run')
})

test('plugin-configured publishing copies only final files, redacts published text, keeps original run artifact, and supports previewing published copy', async (t) => {
  const workspace = await makeWorkspace(t, 'outputs-plugin-')
  await outputWorkflow(workspace, 'deliver')
  const pluginConfig = PUBLISH_PLUGIN()
  const paused = await startRun({ workspace, workflow: 'deliver', pluginConfig })
  const completed = await submitRun({ workspace, runId: paused.runId, result: 'Publish this answer.', pluginConfig })
  assert.equal(completed.status, 'completed', completed.text)
  const state = await inspectRun(workspace, paused.runId)
  const date = state.completedAt.slice(0, 10)
  const expectedDir = `outbox/deliver/${date}/${paused.runId}`
  assert.equal(state.outputs.policy.source, 'plugin')
  assert.equal(state.outputs.policy.renderedDirectory, `deliver/${date}/${paused.runId}`)
  assert.equal(state.outputs.published.status, 'published')
  assert.equal(state.outputs.published.directory, expectedDir)
  assert.equal(state.outputs.published.overwrite, 'error')
  assert.equal(state.outputs.published.message.includes('redacted'), true)
  assert.deepEqual(state.outputs.finalFiles.map(file => file.path), ['deliver.md'])
  const final = state.outputs.finalFiles[0]
  assert.equal(final.publishedPath, `${expectedDir}/deliver.md`)
  assert.equal(final.publishedExists, undefined) // state itself is written before read enrichment? see below
  const entry = state.outputs.published.files[0]
  assert.equal(entry.targetPath, `${expectedDir}/deliver.md`)
  assert.equal(entry.redacted, true)
  assert.equal(entry.originalBytes, final.bytes)
  const publishedText = await readText(workspace, `${expectedDir}/deliver.md`)
  assert.match(publishedText, /TOKEN=\[REDACTED\]/)
  assert.match(publishedText, /BODY=Publish this answer\./)
  assert.ok(!publishedText.includes(SECRET))
  assert.equal(Buffer.byteLength(publishedText), entry.bytes)
  const originalRunText = await readText(workspace, `.generic-workflow/runs/${paused.runId}/deliver.md`)
  assert.ok(originalRunText.includes(SECRET), 'run working copy remains unchanged')
  for (const excluded of ['facts.txt', 'scratch.log', 'state.json', 'agent-prompt.md']) {
    await assert.rejects(fs.access(path.join(workspace, expectedDir, excluded)), { code: 'ENOENT' })
  }

  const record = await getCompletedOutputRecord({ workspace, runId: paused.runId })
  assert.equal(record.outputs.finalFiles[0].publishedExists, true)
  assert.equal(record.outputs.finalFiles[0].exists, true)
  const originalPreview = await readCompletedOutput({ workspace, runId: paused.runId, file: 'deliver.md', maxBytes: 1024 })
  assert.equal(originalPreview.publishedPath, `${expectedDir}/deliver.md`)
  assert.match(originalPreview.preview, /TOKEN=\[REDACTED\]/)
  const copyPreview = await readCompletedOutput({ workspace, runId: paused.runId, file: 'published:deliver.md', maxBytes: 1024 })
  assert.equal(copyPreview.file, 'published:deliver.md')
  assert.equal(copyPreview.originalFile, 'deliver.md')
  assert.equal(copyPreview.sizeBytes, entry.bytes)
  assert.equal(copyPreview.runPath, `${expectedDir}/deliver.md`)
  assert.equal(copyPreview.publishedPath, `${expectedDir}/deliver.md`)
  assert.equal(copyPreview.preview, publishedText)
  await assert.rejects(() => readCompletedOutput({ workspace, runId: paused.runId, file: 'published:missing.md' }), { code: 'OUTPUT_NOT_FOUND' })
  const list = await listCompletedOutputRecords({ workspace })
  assert.equal(list[0].outputs.published.status, 'published')
  assert.equal(list[0].outputs.finalFiles[0].publishedExists, true)

  // Disabled plugin defaults ignore custom root/template entirely.
  const disabledWs = await makeWorkspace(t, 'outputs-disabled-')
  await outputWorkflow(disabledWs)
  const disabled = await startRun({ workspace: disabledWs, workflow: 'deliver', pluginConfig: { outputs: { enabled: false, root: 'ignored-out', template: 'ignored-{{runId}}', overwrite: 'version' } } })
  await submitRun({ workspace: disabledWs, runId: disabled.runId, result: 'default only', pluginConfig: { outputs: { enabled: false, root: 'ignored-out' } } })
  const disabledState = await inspectRun(disabledWs, disabled.runId)
  assert.equal(disabledState.outputs.policy.source, 'legacy-default')
  assert.equal(disabledState.outputs.published.status, 'same-as-run')
  await assert.rejects(fs.access(path.join(disabledWs, 'ignored-out')), { code: 'ENOENT' })
})

test('recipe outputs override plugin settings; agent-only workflow publishes agent-result; relative and versioned publish naming is deterministic UTC', async (t) => {
  const workspace = await makeWorkspace(t, 'outputs-recipe-')
  await outputWorkflow(workspace, 'deliver', {
    outputs: { root: 'published/notes', template: '{{workflow}}/{{date}}/{{time}}', overwrite: 'version' },
  })
  const pluginConfig = PUBLISH_PLUGIN({ root: 'plugin-should-not-win' })
  const paused = await startRun({ workspace, workflow: 'deliver', pluginConfig })
  const first = await submitRun({ workspace, runId: paused.runId, result: 'First recipe version.', pluginConfig })
  assert.equal(first.status, 'completed', first.text)
  let state = await inspectRun(workspace, paused.runId)
  const iso = new Date(state.completedAt).toISOString()
  const date = iso.slice(0, 10)
  const time = iso.slice(11, 19).replaceAll(':', '')
  assert.equal(state.outputs.policy.source, 'recipe')
  assert.equal(state.outputs.policy.renderedDirectory, `deliver/${date}/${time}`)
  assert.equal(state.outputs.published.status, 'published')
  assert.equal(state.outputs.published.directory, `published/notes/deliver/${date}/${time}`)
  await assert.rejects(fs.access(path.join(workspace, 'plugin-should-not-win')), { code: 'ENOENT' })
  const firstText = await readText(workspace, `${state.outputs.published.directory}/deliver.md`)
  assert.match(firstText, /BODY=First recipe version\./)
  assert.ok(!firstText.includes(SECRET))
  // A second run in the same seconds collides; version appends -2 rather than overwriting.
  const secondRun = await startRun({ workspace, workflow: 'deliver', pluginConfig })
  const second = await submitRun({ workspace, runId: secondRun.runId, result: 'Second recipe version.', pluginConfig })
  assert.equal(second.status, 'completed', second.text)
  state = await inspectRun(workspace, secondRun.runId)
  assert.match(state.outputs.published.directory, /^published\/notes\/deliver\/\d{4}-\d{2}-\d{2}\/\d{6}(?:-2)?$/)
  assert.notEqual(state.outputs.published.directory, `published/notes/deliver/${date}/${time}`)
  assert.match(await readText(workspace, `${state.outputs.published.directory}/deliver.md`), /BODY=Second recipe version\./)
  assert.equal(await readText(workspace, `published/notes/deliver/${date}/${time}/deliver.md`), firstText, 'first output not overwritten')

  // Agent-only recipe: agent-result.md is the registered final deliverable and is copy-published.
  const agentWs = await makeWorkspace(t, 'outputs-agent-')
  await writeWorkflow(agentWs, 'answer', {
    inputs: { token: { type: 'string', default: SECRET, secret: true } },
    steps: [{ id: 'think', type: 'agent', prompt: 'Echo safely token={{inputs.token}}' }],
  })
  const agentPause = await startRun({ workspace: agentWs, workflow: 'answer' })
  assert.match(agentPause.text, /\[REDACTED\]/)
  const agentDone = await submitRun({ workspace: agentWs, runId: agentPause.runId, result: `Answer with ${SECRET}`, pluginConfig: { outputs: { enabled: true, root: 'answers', template: '{{runId}}', overwrite: 'error' } } })
  assert.equal(agentDone.status, 'completed', agentDone.text)
  const agentState = await inspectRun(agentWs, agentPause.runId)
  assert.equal(agentState.outputs.finalFiles.length, 1)
  assert.equal(agentState.outputs.finalFiles[0].path, 'agent-result.md')
  assert.equal(agentState.outputs.finalFiles[0].type, 'agent')
  assert.equal(agentState.outputs.published.status, 'published')
  assert.match(await readText(agentWs, `answers/${agentPause.runId}/agent-result.md`), /Answer with \[REDACTED\]/)
  assert.equal(await readText(agentWs, `.generic-workflow/runs/${agentPause.runId}/agent-result.md`), `Answer with ${SECRET}`)
  const preview = await readCompletedOutput({ workspace: agentWs, runId: agentPause.runId, file: 'agent-result.md' })
  assert.match(preview.preview, /\[REDACTED\]/)
})

test('collision policies error/version/replace and publish-only retry preserve completed steps and never silently overwrite', async (t) => {
  const workspace = await makeWorkspace(t, 'outputs-collision-')
  await outputWorkflow(workspace, 'deliver')
  const base = { outputs: { enabled: true, root: 'collected', template: 'same-name', overwrite: 'error' } }
  const firstPause = await startRun({ workspace, workflow: 'deliver', pluginConfig: base })
  const first = await submitRun({ workspace, runId: firstPause.runId, result: 'FIRST', pluginConfig: base })
  assert.equal(first.status, 'completed', first.text)
  const firstTarget = 'collected/same-name/deliver.md'
  const firstContent = await readText(workspace, firstTarget)
  assert.match(firstContent, /BODY=FIRST/)
  await put(workspace, 'collected/same-name/unrelated.txt', 'keep me\n')

  const secondPause = await startRun({ workspace, workflow: 'deliver', pluginConfig: base })
  const collided = await submitRun({ workspace, runId: secondPause.runId, result: 'SECOND', pluginConfig: base })
  assert.equal(collided.status, 'failed')
  assert.match(collided.text, /OUTPUT_COLLISION/)
  assert.match(collided.text, /same-name/)
  let state = await inspectRun(workspace, secondPause.runId)
  assert.equal(state.error.stepId, 'outputs')
  assert.equal(state.error.code, 'OUTPUT_COLLISION')
  assert.equal(state.outputs.published.status, 'failed')
  assert.equal(state.status, 'failed')
  assert.ok(state.steps.every(step => step.status === 'completed'), 'all local/agent steps stay completed')
  assert.equal(state.steps.find(step => step.id === 'deliver').attempts, 1)
  assert.equal(await readText(workspace, firstTarget), firstContent, 'collision leaves existing published output intact')
  // Same policy retry still fails, without rerunning steps or spawning extra agent prompts.
  const retrySame = await retryRun({ workspace, runId: secondPause.runId, pluginConfig: base })
  assert.equal(retrySame.status, 'failed')
  assert.match(retrySame.text, /OUTPUT_COLLISION/)
  state = await inspectRun(workspace, secondPause.runId)
  assert.equal(state.steps.find(step => step.id === 'deliver').attempts, 1)
  // Change only the output policy to version and retry: publish-only succeeds at same-name-2.
  const versionPolicy = { outputs: { enabled: true, root: 'collected', template: 'same-name', overwrite: 'version' } }
  const versioned = await retryRun({ workspace, runId: secondPause.runId, pluginConfig: versionPolicy })
  assert.equal(versioned.status, 'completed', versioned.text)
  state = await inspectRun(workspace, secondPause.runId)
  assert.equal(state.outputs.published.status, 'published')
  assert.equal(state.outputs.published.directory, 'collected/same-name-2')
  assert.match(await readText(workspace, 'collected/same-name-2/deliver.md'), /BODY=SECOND/)
  assert.equal(await readText(workspace, firstTarget), firstContent)
  assert.equal(state.steps.find(step => step.id === 'deliver').attempts, 1)
  await assert.rejects(fs.access(path.join(workspace, 'collected/same-name-2/unrelated.txt')), { code: 'ENOENT' })

  // replace deliberately reuses the existing directory, overwriting same-named generated files only.
  const replacePolicy = { outputs: { enabled: true, root: 'collected', template: 'same-name', overwrite: 'replace' } }
  const thirdPause = await startRun({ workspace, workflow: 'deliver', pluginConfig: replacePolicy })
  const replaced = await submitRun({ workspace, runId: thirdPause.runId, result: 'THIRD', pluginConfig: replacePolicy })
  assert.equal(replaced.status, 'completed', replaced.text)
  state = await inspectRun(workspace, thirdPause.runId)
  assert.equal(state.outputs.published.status, 'published')
  assert.equal(state.outputs.published.directory, 'collected/same-name')
  assert.match(await readText(workspace, firstTarget), /BODY=THIRD/)
  assert.equal(await readText(workspace, 'collected/same-name/unrelated.txt'), 'keep me\n', 'unrelated pre-existing files are preserved')
  assert.match(await readText(workspace, 'collected/same-name-2/deliver.md'), /BODY=SECOND/, 'other version directory untouched')
})

test('publishing path escape through a symlink fails safely with no outside write, then can be retried after fixing the folder', async (t) => {
  const workspace = await makeWorkspace(t, 'outputs-link-')
  const outside = await makeWorkspace(t, 'outputs-outside-')
  await outputWorkflow(workspace, 'deliver', { outputs: { root: 'deliveries', template: '{{runId}}', overwrite: 'error' } })
  try {
    await fs.symlink(outside, path.join(workspace, 'deliveries'), 'junction')
  } catch (error) {
    if (['EPERM', 'EACCES', 'ENOTSUP'].includes(error.code)) { t.skip(`directory links unavailable: ${error.code}`); return }
    throw error
  }
  const paused = await startRun({ workspace, workflow: 'deliver' })
  const failed = await submitRun({ workspace, runId: paused.runId, result: 'Must not escape.' })
  assert.equal(failed.status, 'failed')
  assert.match(failed.text, /PATH_ESCAPE/)
  let state = await inspectRun(workspace, paused.runId)
  assert.equal(state.error.stepId, 'outputs')
  assert.equal(state.error.code, 'PATH_ESCAPE')
  assert.equal(state.outputs.published.status, 'failed')
  assert.equal(state.steps.find(step => step.id === 'deliver').status, 'completed')
  assert.deepEqual(await fs.readdir(outside), [], 'no target directory or file is written outside workspace')
  // Remove the unsafe link only inside our test workspace and replace with a real directory; retry publishes.
  await fs.unlink(path.join(workspace, 'deliveries'))
  await fs.mkdir(path.join(workspace, 'deliveries'))
  const retried = await retryRun({ workspace, runId: paused.runId })
  assert.equal(retried.status, 'completed', retried.text)
  state = await inspectRun(workspace, paused.runId)
  assert.equal(state.outputs.published.directory, `deliveries/${paused.runId}`)
  assert.match(await readText(workspace, `deliveries/${paused.runId}/deliver.md`), /BODY=Must not escape\./)
  assert.deepEqual(await fs.readdir(outside), [])
})

test('generic_workflow outputs action and authenticated UI bridge expose real completed metadata and bounded previews only', async (t) => {
  const workspace = await makeWorkspace(t, 'outputs-api-')
  await outputWorkflow(workspace, 'deliver', { outputs: { root: 'published', template: '{{workflow}}-{{runId}}', overwrite: 'error' } })
  let registered
  const fakeCtx = {
    tools: { register(tool) { registered = tool } },
    workingDirectory: { get: session => session.cwd },
    get(name) { return name === 'workspaceRegistry' ? { list: () => [{ id: 'ws-1', title: 'Output Workspace', path: workspace }, { id: 'ws-2', title: 'Other Workspace', path: workspace }] } : undefined },
  }
  apply(fakeCtx)
  const exec = { agent: { session: { id: 'sess-outputs', cwd: workspace } }, signal: new AbortController().signal }
  const empty = await registered.execute({ action: 'outputs' }, exec)
  assert.match(empty.text, /^status: ok\ncompletedRuns: none\nNo completed workflow outputs/)

  const paused = await registered.execute({ action: 'start', workflow: 'deliver' }, exec)
  const runId = /^runId: (.+)$/m.exec(paused.text)[1]
  const pending = await registered.execute({ action: 'outputs' }, exec)
  assert.match(pending.text, /completedRuns: none/, 'paused runs are not completed outputs')
  const toolBody = 'Tool-generated body. '.repeat(30)
  const done = await registered.execute({ action: 'submit', runId, result: toolBody }, exec)
  assert.match(done.text, /^status: completed/)
  const listed = await registered.execute({ action: 'outputs', maxBytes: 4096 }, exec)
  assert.match(listed.text, /completedRuns: 1/)
  assert.match(listed.text, new RegExp(`runId: ${runId}`))
  assert.match(listed.text, /deliver\.md \| \d+ bytes \| generatedAt=/)
  assert.match(listed.text, /publishedPath: published\/deliver-.*\/deliver\.md/)
  assert.match(listed.text, /publishStatus: published/)
  const single = await registered.execute({ action: 'outputs', runId, maxBytes: 4096 }, exec)
  assert.match(single.text, /outputs: 1/)
  assert.match(single.text, /publishNote: Published 1 final file/)
  const copied = await registered.execute({ action: 'outputs', runId, file: 'published:deliver.md', maxBytes: 1024 }, exec)
  assert.match(copied.text, /^status: ok\nrunId:/)
  assert.match(copied.text, /file: published:deliver\.md/)
  assert.match(copied.text, /TOKEN=\[REDACTED\]/)
  assert.match(copied.text, /BODY=Tool-generated body\. Tool-generated body\./)
  assert.ok(!copied.text.includes(SECRET))
  const bounded = await registered.execute({ action: 'outputs', runId, file: 'deliver.md', maxBytes: 300 }, exec)
  assert.ok(Buffer.byteLength(bounded.text, 'utf8') <= 300)
  const original = await registered.execute({ action: 'outputs', runId, file: 'deliver.md', maxBytes: 4096 }, exec)
  assert.ok(Buffer.byteLength(original.text, 'utf8') > 300)
  for (const args of [
    { action: 'outputs', runId, file: '../state.json' },
    { action: 'outputs', runId, file: 'facts.txt' },
    { action: 'outputs', runId, file: 'published:orchestrator.md' },
  ]) {
    const denied = await registered.execute(args, exec)
    assert.match(denied.text, /^status: error\ncode: OUTPUT_NOT_FOUND/)
  }
  assert.match((await registered.execute({ action: 'outputs', file: 'deliver.md' }, exec)).text, /code: INVALID_ARGS/)
  assert.match((await registered.execute({ action: 'status', runId, file: 'deliver.md' }, exec)).text, /code: INVALID_ARGS/)

  const bridge = createUiBridge({ ctx: fakeCtx, config: {} })
  const state = await bridge.getState()
  assert.deepEqual(state.workspaces.map(item => item.id), ['ws-1', 'ws-2'])
  const uiList = await bridge.listOutputs({ workspaceId: 'ws-2', limit: 5 })
  assert.equal(uiList.ok, true)
  assert.equal(uiList.workspace.id, 'ws-2')
  assert.equal(uiList.runs.length, 1)
  assert.equal(uiList.runs[0].runId, runId)
  assert.equal(uiList.runs[0].outputs.finalFiles[0].exists, true)
  assert.equal(uiList.runs[0].outputs.finalFiles[0].publishedExists, true)
  assert.equal(uiList.runs[0].outputs.finalFiles[0].bytes > 0, true)
  const uiPreview = await bridge.readOutput({ workspaceId: 'ws-1', runId, file: 'deliver.md', maxBytes: 256 })
  assert.equal(uiPreview.ok, true)
  assert.equal(uiPreview.truncated, true)
  assert.ok(Buffer.byteLength(uiPreview.preview, 'utf8') <= 256)
  assert.ok(!uiPreview.preview.includes(SECRET))
  assert.equal((await bridge.listOutputs({ workspaceId: '/etc' })).error.code, 'OUTPUT_WORKSPACE_UNKNOWN')
  const noRegistry = createUiBridge({ ctx: { get: () => undefined }, config: {} })
  assert.equal((await noRegistry.listOutputs({})).error.code, 'OUTPUT_WORKSPACE_UNAVAILABLE')
  assert.equal((await noRegistry.getState()).workspaces.length, 0)
})

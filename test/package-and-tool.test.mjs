import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { apply, inject, name } from '../index.js'
import { utf8Bytes } from '../src/text.js'
import { makeWorkspace, projectRoot, put, readJsonFile, readRunState, readText, writeWorkflow } from './helpers.mjs'

const exampleWorkspace = fileURLToPath(new URL('../examples/reading-digest/', import.meta.url))

test('bundle manifest, Cordis patch, locale metadata, detail document, and original artwork are well formed', async () => {
  const pkg = await readJsonFile(path.join(projectRoot, 'package.json'))
  assert.equal(pkg.name, 'dsh-generic-workflow')
  assert.equal(pkg.version, '0.6.0')
  assert.equal(pkg.type, 'module')
  assert.equal(pkg.license, 'MIT')
  assert.equal(pkg.exports['.'], './index.js')
  assert.equal(pkg.exports['./locale/*.json'], './locale/*.json')
  assert.equal(pkg.exports['./icon'], './icon.svg')
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml')
  assert.equal(pkg.engines.dsh, '^0.3.0-rc.2')
  assert.equal(pkg.dependencies, undefined, 'MVP has no runtime dependencies')
  await assert.rejects(fs.access(path.join(projectRoot, 'node_modules')), { code: 'ENOENT' })
  for (const required of ['index.js', 'src', 'cordis.patch.yml', 'locale/*.json', 'docs', 'icon.svg', 'scripts/workflow-cli.mjs', 'examples/demo.mjs', 'examples/command-policy', 'examples/reading-digest/.generic-workflow/workflows', 'examples/reading-digest/notes', 'examples/reading-digest/scripts', 'README.md', 'CHANGELOG.md', 'LICENSE']) {
    assert.ok(pkg.files.includes(required), `files includes ${required}`)
  }
  assert.equal(pkg.bin['generic-workflow'], 'scripts/workflow-cli.mjs')
  assert.ok(!pkg.files.includes('examples'), 'the broad examples directory must not pull runtime runs into the tarball')
  const patch = await readText(projectRoot, 'cordis.patch.yml')
  assert.match(patch, /^\- insert:/m)
  assert.match(patch, /id: generic-workflow/)
  assert.match(patch, /name: dsh-generic-workflow/)
  assert.match(patch, /config: \{\}/)
  for (const locale of ['en', 'zh']) {
    const meta = await readJsonFile(path.join(projectRoot, 'locale', `${locale}.json`))
    assert.ok(meta.meta.title.includes('Generic Workflow'))
    assert.ok(meta.meta.description.length > 80)
    assert.equal(meta.meta.detail, 'docs/DETAIL.md')
  }
  // DSH renders meta.detail as an optional single-image document. Keep the
  // required docs/DETAIL.md in that exact shape and put prose in README.
  const detail = (await readText(projectRoot, 'docs/DETAIL.md')).trim()
  assert.equal(detail.split('\n').length, 1)
  assert.match(detail, /^!\[.+\]\(preview\.svg\)$/)
  const icon = await readText(projectRoot, 'icon.svg')
  assert.ok(utf8Bytes(icon) < 256 * 1024)
  assert.match(icon, /<svg[^>]*width="36"[^>]*height="36"[^>]*viewBox="0 0 36 36"/)
  assert.ok(icon.includes('</svg>'))
  assert.ok(!/<(?:script|style|image|foreignObject|text)\b/i.test(icon))
  const preview = await readText(projectRoot, 'docs/preview.svg')
  assert.match(preview, /width="640" height="300" viewBox="0 0 640 300"/)
  assert.ok(preview.includes('</svg>'))
  assert.ok(!/<(?:script|style|image|foreignObject|text)\b/i.test(preview))
  assert.ok(utf8Bytes(preview) < 1024 * 1024)
  const license = await readText(projectRoot, 'LICENSE')
  assert.match(license, /^MIT License/)
  assert.match(license, /Copyright \(c\) 2026 Generic Workflow contributors/)
})

test('Host entry registers exactly one bounded generic_workflow tool with clear use and non-use guidance', async () => {
  const captured = []
  const fakeCtx = {
    tools: { register(tool) { captured.push(tool); return () => {} } },
    workingDirectory: { get(session) { return session.cwd } },
  }
  assert.equal(name, 'generic-workflow')
  assert.deepEqual(inject, ['tools', 'workingDirectory'], 'usage projection is optional and must not block loading')
  apply(fakeCtx)
  assert.equal(captured.length, 1)
  const tool = captured[0]
  assert.equal(tool.name, 'generic_workflow')
  assert.equal(tool.host, 'independent')
  assert.match(tool.description, /Use it when/)
  assert.match(tool.description, /Do not use it for one-off tasks/)
  assert.match(tool.description, /not a security sandbox/)
  assert.deepEqual(tool.parameters.properties.action.enum, ['list', 'start', 'submit', 'status', 'retry', 'inspect', 'lint', 'help', 'outputs'])
  assert.equal(tool.parameters.properties.file.type, 'string')
  assert.deepEqual(tool.parameters.required, ['action'])
  assert.equal(tool.parameters.additionalProperties, false)
  assert.equal(tool.parameters.properties.maxBytes.default, 4096)
  assert.equal(tool.parameters.properties.maxBytes.minimum, 256)
  assert.equal(tool.parameters.properties.maxBytes.maximum, 65536)
  assert.equal(tool.parameters.properties.rememberApproved.default, false)
  assert.deepEqual(tool.parameters.properties.topic.enum, ['overview', 'quickstart', 'authoring', 'policy', 'usage'])
  assert.equal(tool.parameters.properties.topic.default, 'overview')
  assert.match(tool.description, /START HERE when unsure: action "help"/)
  assert.match(tool.description, /help topic=authoring/)
  assert.match(tool.description, /fails closed/)
  assert.deepEqual(tool.output.render({}, { text: 'status: ok' }), [{ type: 'text', text: 'status: ok' }])
  assert.equal(tool.output.schema.type, 'object')
  assert.deepEqual(tool.output.schema.required, ['text'])
})

test('registered tool runs list -> start -> status -> submit against a session workspace and returns real bounded text', async (t) => {
  const workspace = await makeWorkspace(t, 'tool-')
  await writeWorkflow(workspace, 'qa', {
    description: 'Answer one question and save it.',
    inputs: {
      topic: { type: 'string', required: true, description: 'Question topic.' },
      mood: { type: 'string', default: 'concise' },
      access_token: { type: 'string', secret: true, description: 'Never shown to the model.' },
    },
    steps: [
      { id: 'think', type: 'agent', prompt: 'Answer {{inputs.topic}} in a {{inputs.mood}} way. token={{inputs.access_token}}', maxBytes: 1024 },
      { id: 'save', type: 'write', to: 'answer.txt', content: 'ANSWER={{agent}}\nTOPIC={{inputs.topic}}' },
    ],
  })
  let registered
  const fakeCtx = {
    tools: { register(tool) { registered = tool } },
    workingDirectory: { get(session) { return session.cwd } },
  }
  apply(fakeCtx)
  const exec = { agent: { session: { cwd: workspace } }, signal: new AbortController().signal }
  const secret = 'declared-secret-tool-test'

  const list = await registered.execute({ action: 'list' }, exec)
  assert.match(list.text, /status: ok/)
  assert.match(list.text, /- qa: Answer one question and save it\./)
  assert.match(list.text, /topic \(string, required\): Question topic\./)
  assert.match(list.text, /mood \(string, optional, default="concise"\)/)
  assert.match(list.text, /access_token .*secret/)
  assert.ok(utf8Bytes(list.text) <= 4096)

  const started = await registered.execute({ action: 'start', workflow: 'qa', inputs: { topic: 'bounded context', access_token: secret }, maxBytes: 1024 }, exec)
  assert.match(started.text, /^status: awaiting_agent\nrunId: /)
  assert.match(started.text, /Answer bounded context in a concise way/)
  assert.match(started.text, /\[REDACTED\]/)
  assert.ok(!started.text.includes(secret))
  assert.ok(utf8Bytes(started.text) <= 1024)
  const runId = /^runId: (.+)$/m.exec(started.text)?.[1]
  assert.ok(runId)

  const status = await registered.execute({ action: 'status', runId, maxBytes: 1024 }, exec)
  assert.match(status.text, /^status: awaiting_agent/)
  assert.match(status.text, /\[REDACTED\]/)
  assert.ok(utf8Bytes(status.text) <= 1024)

  const submitted = await registered.execute({ action: 'submit', runId, result: 'A short, grounded answer.', maxBytes: 1024 }, exec)
  assert.match(submitted.text, /^status: completed/)
  assert.match(submitted.text, /ANSWER=A short, grounded answer\./)
  assert.match(submitted.text, /TOPIC=bounded context/)
  assert.ok(utf8Bytes(submitted.text) <= 1024)
  assert.equal(await readText(workspace, `.generic-workflow/runs/${runId}/answer.txt`), 'ANSWER=A short, grounded answer.\nTOPIC=bounded context')
})

test('tool turns invalid calls into concise status errors without throwing out of execute', async (t) => {
  const workspace = await makeWorkspace(t, 'tool-errors-')
  await writeWorkflow(workspace, 'agent-only', { steps: [{ id: 'think', type: 'agent', prompt: 'x' }] })
  let registered
  apply({ tools: { register(tool) { registered = tool } }, workingDirectory: { get: (session) => session.cwd } })
  const exec = { agent: { session: { cwd: workspace } }, signal: new AbortController().signal }
  const cases = [
    [{}, 'INVALID_ARGS'],
    [{ action: 'bogus' }, 'INVALID_ARGS'],
    [{ action: 'start' }, 'INVALID_ARGS'],
    [{ action: 'start', workflow: 'agent-only', extra: true }, 'INVALID_ARGS'],
    [{ action: 'submit', runId: 'x' }, 'INVALID_ARGS'],
    [{ action: 'status' }, 'INVALID_ARGS'],
    [{ action: 'start', workflow: 'agent-only', inputs: [] }, 'INVALID_ARGS'],
    [{ action: 'start', workflow: 'agent-only', maxBytes: 255 }, 'INVALID_MAX_BYTES'],
    [{ action: 'start', workflow: 'agent-only', maxBytes: 65537 }, 'INVALID_MAX_BYTES'],
    [{ action: 'start', workflow: '../escape' }, 'WORKFLOW_NAME_INVALID'],
    [{ action: 'start', workflow: 'missing' }, 'WORKFLOW_NOT_FOUND'],
    [{ action: 'status', runId: '../escape' }, 'RUN_ID_INVALID'],
    [{ action: 'status', runId: 'missing-run' }, 'RUN_NOT_FOUND'],
    [{ action: 'submit', runId: 'missing-run', result: 'x' }, 'RUN_NOT_FOUND'],
    [{ action: 'retry', runId: 'missing-run' }, 'RUN_NOT_FOUND'],
    [{ action: 'lint' }, 'INVALID_ARGS'],
    [{ action: 'inspect' }, 'INVALID_ARGS'],
    [{ action: 'help', topic: 'unknown' }, 'INVALID_ARGS'],
    [{ action: 'start', workflow: 'agent-only', rememberApproved: 'yes' }, 'INVALID_ARGS'],
  ]
  for (const [args, code] of cases) {
    const result = await registered.execute(args, exec)
    assert.match(result.text, new RegExp(`^status: error\\ncode: ${code}\\n`), JSON.stringify(args))
    assert.ok(utf8Bytes(result.text) <= 4096)
    assert.doesNotMatch(result.text, /at .*\\.mjs:\d+/, 'no stack trace is exposed')
  }
  const noSession = await registered.execute({ action: 'list' }, { signal: new AbortController().signal })
  assert.match(noSession.text, /^status: error\ncode: WORKSPACE_UNAVAILABLE\n/)
})

test('the bundled example recipe is publicly listable without running it or creating workspace state', async () => {
  let registered
  apply({ tools: { register(tool) { registered = tool } }, workingDirectory: { get: (session) => session.cwd } })
  const original = await fs.readdir(path.join(exampleWorkspace, '.generic-workflow'))
  const result = await registered.execute({ action: 'list', maxBytes: 4096 }, {
    agent: { session: { cwd: exampleWorkspace } }, signal: new AbortController().signal,
  })
  assert.match(result.text, /status: ok/)
  assert.match(result.text, /- digest: Collect local reading notes/)
  assert.match(result.text, /title \(string, required\): Digest title/)
  assert.match(result.text, /period \(string, optional, default="this week"\)/)
  assert.match(result.text, /max_highlights \(integer, optional, default=2\)/)
  assert.ok(utf8Bytes(result.text) <= 4096)
  // Listing is read-only: it does not create .generic-workflow/runs (a previous demo
  // may already have created that ignored directory, so compare only .generic-workflow entries).
  const after = await fs.readdir(path.join(exampleWorkspace, '.generic-workflow'))
  assert.deepEqual(after, original)
})

test('help is AI-first, read-only, works without a session, and respects maxBytes', async () => {
  let registered
  apply({ tools: { register(tool) { registered = tool } } })
  const noExec = {}
  const overview = await registered.execute({ action: 'help' }, noExec)
  assert.match(overview.text, /Typical loop: help -> list -> start/)
  assert.match(overview.text, /agent step pauses/)
  assert.match(overview.text, /guardrails, not a sandbox/)
  const authoring = await registered.execute({ action: 'help', topic: 'authoring' }, noExec)
  assert.match(authoring.text, /ask only necessary business questions/)
  assert.match(authoring.text, /Missing commandPolicy or step policy now defaults to ask/)
  assert.match(authoring.text, /explicit allow is only for commands the user has reviewed/)
  assert.match(authoring.text, /fails closed with no process spawned/)
  assert.match(authoring.text, /never bypass approval/)
  assert.match(authoring.text, /"action":"lint"/)
  const policy = await registered.execute({ action: 'help', topic: 'policy' }, noExec)
  assert.match(policy.text, /deny > ask > allow/)
  assert.match(policy.text, /case-insensitive substring/)
  assert.match(policy.text, /never self-approves/)
  assert.match(policy.text, /SHA-256 fingerprint/)
  assert.match(policy.text, /never command text or arguments/)
  assert.match(policy.text, /COMMAND_APPROVAL_REQUIRED/)
  assert.match(policy.text, /Missing commandPolicy and missing step policy mean ask/)
  assert.match(policy.text, /NOT frozen/)
  const usage = await registered.execute({ action: 'help', topic: 'usage' }, noExec)
  assert.match(usage.text, /not exact per-step billing/)
  assert.match(usage.text, /unavailable/)
  assert.match(usage.text, /budget warning .*only displays and never blocks/i)
  assert.match(usage.text, /Subagent usage is attributed separately/)
  const quick = await registered.execute({ action: 'help', topic: 'quickstart' }, noExec)
  assert.match(quick.text, /never invent a runId/)
  const bounded = await registered.execute({ action: 'help', topic: 'policy', maxBytes: 256 }, noExec)
  assert.ok(utf8Bytes(bounded.text) <= 256)
  assert.match(bounded.text, /truncated/)
  const bad = await registered.execute({ action: 'help', topic: 'nonsense' }, noExec)
  assert.match(bad.text, /^status: error\ncode: INVALID_ARGS\n/)
})

test('registered tool reads real-shaped DSH tokenUsage totals through sessionProjections for agent usage', async (t) => {
  const workspace = await makeWorkspace(t, 'tool-usage-')
  await writeWorkflow(workspace, 'observe', {
    steps: [
      { id: 'echo', type: 'command', command: [process.execPath], args: ['-e', "console.log('local-hello'); console.error('local-warning')"] },
      { id: 'think', type: 'agent', prompt: 'Say ok.', maxBytes: 512 },
      { id: 'save', type: 'write', to: 'result.txt', content: 'RESULT={{agent}}' },
    ],
  })
  const session = { id: 'dsh-session-usage-test', cwd: workspace }
  const projectionCalls = []
  let totals = { uncachedInputTokens: 10, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 1 }
  const projections = {
    stateOf(receivedSession, key) {
      assert.equal(receivedSession, session)
      projectionCalls.push(key)
      return { totals, last: { turn: 1, step: 1, buckets: totals } }
    },
  }
  let registered
  const fakeCtx = {
    tools: { register(tool) { registered = tool } },
    workingDirectory: { get(receivedSession) { assert.equal(receivedSession, session); return receivedSession.cwd } },
    get(name) { return name === 'sessionProjections' ? projections : undefined },
  }
  apply(fakeCtx)
  const exec = { agent: { session }, signal: new AbortController().signal }
  const start = await registered.execute({ action: 'start', workflow: 'observe' }, exec)
  assert.match(start.text, /^status: awaiting_agent/)
  const runId = /^runId: (.+)$/m.exec(start.text)[1]
  let state = await readRunState(workspace, runId)
  assert.equal(state.agent.usage.status, 'measuring')
  assert.equal(state.agent.usage.source, 'dsh:tokenUsage')
  assert.deepEqual(state.agent.usage.baseline.totals, totals)
  const awaitingStatus = await registered.execute({ action: 'status', runId, maxBytes: 1024 }, exec)
  assert.match(awaitingStatus.text, /\nagentUsage: measuring \(baseline captured; reports after submit\)$/)

  totals = { uncachedInputTokens: 40, outputTokens: 12, cacheReadTokens: 8, cacheWriteTokens: 2 }
  const submitted = await registered.execute({ action: 'submit', runId, result: 'ok from tool' }, exec)
  assert.match(submitted.text, /^status: completed/)
  assert.match(submitted.text, /RESULT=ok from tool/)
  state = await readRunState(workspace, runId)
  assert.equal(state.agent.usage.status, 'measured')
  assert.deepEqual(state.agent.usage.interval, { uncachedInputTokens: 30, outputTokens: 10, cacheReadTokens: 5, cacheWriteTokens: 1 })
  assert.equal(state.agent.usage.totalTokens, 46)
  assert.equal(state.usage.agent.reported, true)
  assert.equal(state.usage.agent.totalTokens, 46)
  assert.ok(projectionCalls.length >= 2 && projectionCalls.every((key) => key === 'tokenUsage'))
  const status = await registered.execute({ action: 'status', runId }, exec)
  assert.match(status.text, /\nagentUsage: reported total=46 uncachedInput=30 output=10 cacheRead=5 cacheWrite=1 source=dsh:tokenUsage attribution=session-delta$/)

  const trace = await registered.execute({ action: 'inspect', runId, maxBytes: 4096 }, exec)
  assert.match(trace.text, /^status: ok\n/)
  assert.match(trace.text, /echo \[command\] completed attempts=1 .*durationMs=\d+ exitCode=0/)
  assert.match(trace.text, /stdoutPreview\(logs\/echo\.stdout\.log\): local-hello/)
  assert.match(trace.text, /stderrPreview\(logs\/echo\.stderr\.log\): local-warning/)
  assert.match(trace.text, /save \[write\] completed .*durationMs=\d+ .*bytesOut=/)
  assert.match(trace.text, /outputPreview\(result\.txt\): RESULT=ok from tool/)
  assert.ok(utf8Bytes(trace.text) <= 4096)

  // Without the optional projection service/ctx.get, the same tool degrades to unavailable.
  const plainCtx = { tools: { register(tool) { registered = tool } }, workingDirectory: { get: (received) => received.cwd } }
  apply(plainCtx)
  const plainSession = { cwd: workspace }
  const plainExec = { agent: { session: plainSession }, signal: new AbortController().signal }
  const plainStart = await registered.execute({ action: 'start', workflow: 'observe' }, plainExec)
  const plainRunId = /^runId: (.+)$/m.exec(plainStart.text)[1]
  const plainTrace = await registered.execute({ action: 'inspect', runId: plainRunId }, plainExec)
  assert.match(plainTrace.text, /agentUsage: unavailable \(host returned no provider token totals\)/)
})

test('registered tool lint is read-only and policy ask from the tool fails closed even with rememberApproved', async (t) => {
  const workspace = await makeWorkspace(t, 'tool-lint-policy-')
  await writeWorkflow(workspace, 'ask-via-tool', {
    inputs: { note: { type: 'string', default: 'hello' } },
    steps: [
      { id: 'guarded', type: 'command', command: [process.execPath, '-e', "require('node:fs').writeFileSync('tool-marker.txt','ran')"], policy: 'ask' },
      { id: 'think', type: 'agent', prompt: 'x' },
    ],
  })
  let registered
  apply({ tools: { register(tool) { registered = tool } }, workingDirectory: { get: (session) => session.cwd } })
  const exec = { agent: { session: { cwd: workspace } }, signal: new AbortController().signal }
  const goodLint = await registered.execute({ action: 'lint', workflow: 'ask-via-tool' }, exec)
  assert.match(goodLint.text, /^status: ok/)
  assert.match(goodLint.text, /warnings:\n- steps\.guarded\.policy: command may require interactive approval/)
  await assert.rejects(fs.access(path.join(workspace, '.generic-workflow', 'runs')), { code: 'ENOENT' })
  await assert.rejects(fs.access(path.join(workspace, 'tool-marker.txt')), { code: 'ENOENT' })

  const started = await registered.execute({ action: 'start', workflow: 'ask-via-tool', rememberApproved: true }, exec)
  assert.match(started.text, /^status: failed/)
  assert.match(started.text, /COMMAND_APPROVAL_REQUIRED/)
  assert.match(started.text, /no interactive approval channel/)
  await assert.rejects(fs.access(path.join(workspace, 'tool-marker.txt')), { code: 'ENOENT' })
  await assert.rejects(fs.access(path.join(workspace, '.generic-workflow', 'approvals')), { code: 'ENOENT' })

  await writeWorkflow(workspace, 'bad-template', {
    steps: [
      { id: 'render', type: 'render', template: 'templates/nope.md', to: 'out.md' },
      { id: 'think', type: 'agent', prompt: 'x', context: ['missing-facts.json'] },
      { id: 'also', type: 'agent', prompt: 'second agent' },
    ],
  })
  const badLint = await registered.execute({ action: 'lint', workflow: 'bad-template' }, exec)
  assert.match(badLint.text, /^status: error/)
  assert.match(badLint.text, /WORKFLOW_INVALID: a workflow must contain exactly one agent step/)
  const missingTemplate = await writeWorkflow(workspace, 'bad-template-only', {
    steps: [
      { id: 'render', type: 'render', template: 'templates/nope.md', to: 'out.md' },
      { id: 'think', type: 'agent', prompt: 'x', context: ['missing-facts.json'] },
    ],
  })
  assert.equal(missingTemplate, undefined)
  const fieldLint = await registered.execute({ action: 'lint', workflow: 'bad-template-only' }, exec)
  assert.match(fieldLint.text, /^status: error/)
  assert.match(fieldLint.text, /steps\.render\.template: file "templates\/nope\.md" does not exist/)
  assert.match(fieldLint.text, /warnings:\n- steps\.think\.context: "missing-facts\.json"/)
})

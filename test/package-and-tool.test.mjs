import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { apply, inject, name } from '../index.js'
import { utf8Bytes } from '../src/text.js'
import { makeWorkspace, projectRoot, put, readJsonFile, readText, writeWorkflow } from './helpers.mjs'

const exampleWorkspace = fileURLToPath(new URL('../examples/reading-digest/', import.meta.url))

test('bundle manifest, Cordis patch, locale metadata, detail document, and original artwork are well formed', async () => {
  const pkg = await readJsonFile(path.join(projectRoot, 'package.json'))
  assert.equal(pkg.name, 'dsh-generic-workflow')
  assert.equal(pkg.type, 'module')
  assert.equal(pkg.license, 'MIT')
  assert.equal(pkg.exports['.'], './index.js')
  assert.equal(pkg.exports['./locale/*.json'], './locale/*.json')
  assert.equal(pkg.exports['./icon'], './icon.svg')
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml')
  assert.equal(pkg.engines.dsh, '^0.3.0-rc.2')
  assert.equal(pkg.dependencies, undefined, 'MVP has no runtime dependencies')
  await assert.rejects(fs.access(path.join(projectRoot, 'node_modules')), { code: 'ENOENT' })
  for (const required of ['index.js', 'src', 'cordis.patch.yml', 'locale/*.json', 'docs', 'icon.svg', 'examples/demo.mjs', 'examples/reading-digest/.generic-workflow/workflows', 'examples/reading-digest/notes', 'examples/reading-digest/scripts', 'README.md', 'CHANGELOG.md', 'LICENSE']) {
    assert.ok(pkg.files.includes(required), `files includes ${required}`)
  }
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
  assert.deepEqual(inject, ['tools', 'workingDirectory'])
  apply(fakeCtx)
  assert.equal(captured.length, 1)
  const tool = captured[0]
  assert.equal(tool.name, 'generic_workflow')
  assert.equal(tool.host, 'independent')
  assert.match(tool.description, /Use it when/)
  assert.match(tool.description, /Do not use it for one-off tasks/)
  assert.match(tool.description, /not a security sandbox/)
  assert.deepEqual(tool.parameters.properties.action.enum, ['list', 'start', 'submit', 'status', 'retry'])
  assert.deepEqual(tool.parameters.required, ['action'])
  assert.equal(tool.parameters.additionalProperties, false)
  assert.equal(tool.parameters.properties.maxBytes.default, 4096)
  assert.equal(tool.parameters.properties.maxBytes.minimum, 256)
  assert.equal(tool.parameters.properties.maxBytes.maximum, 65536)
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

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { makeWorkspace, projectRoot, put, readRunState, writeWorkflow } from './helpers.mjs'

const cli = path.join(projectRoot, 'scripts', 'workflow-cli.mjs')

function runCli(args, { cwd = projectRoot, input = '' } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, ...args], { cwd, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      reject(new Error(`CLI timed out: ${args.join(' ')}\nstdout:\n${stdout}\nstderr:\n${stderr}`))
    }, 10_000)
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('error', reject)
    child.on('close', (code, signal) => {
      clearTimeout(timer)
      resolve({ code, signal, stdout, stderr })
    })
    child.stdin.end(input)
  })
}

test('CLI help, list and lint work read-only; lint uses actionable errors and exit codes', async (t) => {
  const workspace = await makeWorkspace(t, 'cli-lint-')
  await put(workspace, '.generic-workflow/workflows/templates/ok.md', 'OK {{agent}}\n')
  await writeWorkflow(workspace, 'good', { description: 'CLI lint sample', steps: [{ id: 'think', type: 'agent', prompt: 'Hi' }, { id: 'render', type: 'render', template: 'templates/ok.md', to: 'out.md' }] })
  await writeWorkflow(workspace, 'bad', { steps: [{ id: 'render', type: 'render', template: 'templates/missing.md', to: 'out.md' }, { id: 'think', type: 'agent', prompt: 'Hi' }] })

  const help = await runCli(['help', 'policy'])
  assert.equal(help.code, 0)
  assert.match(help.stdout, /deny > ask > allow/)
  assert.match(help.stdout, /never command text or arguments/)
  assert.match(help.stdout, /--session ID/)
  const topicFlag = await runCli(['--topic', 'usage'])
  assert.equal(topicFlag.code, 0)
  assert.match(topicFlag.stdout, /best-effort session interval/)
  const unknownTopic = await runCli(['help', 'bogus'])
  assert.equal(unknownTopic.code, 1)
  assert.match(unknownTopic.stderr, /unknown help topic "bogus"/)

  const list = await runCli(['list', '--workspace', workspace])
  assert.equal(list.code, 0)
  assert.match(list.stdout, /- good: CLI lint sample/)
  assert.match(list.stdout, /- bad/)
  const good = await runCli(['lint', 'good', '--workspace', workspace])
  assert.equal(good.code, 0)
  assert.match(good.stdout, /^status: ok/m)
  assert.match(good.stdout, /Static checks passed/)
  const bad = await runCli(['lint', 'bad', '--workspace', workspace])
  assert.equal(bad.code, 1)
  assert.match(bad.stdout, /^status: error/m)
  assert.match(bad.stdout, /steps\.render\.template: file "templates\/missing\.md" does not exist/)
  const missingName = await runCli(['lint'])
  assert.equal(missingName.code, 1)
  assert.match(missingName.stderr, /lint needs a workflow name/)
  await assert.rejects(fs.access(path.join(workspace, '.generic-workflow', 'runs')), { code: 'ENOENT' }, 'lint/list/help never create a run')

  // The bundled policy examples are real, lint-clean recipes (the ask example
  // is clean but warns that non-interactive callers must obtain approval).
  const policyExamples = path.join(projectRoot, 'examples', 'command-policy')
  const bundledAllowed = await runCli(['lint', 'policy-demo', '--workspace', policyExamples])
  assert.equal(bundledAllowed.code, 0, bundledAllowed.stdout)
  assert.match(bundledAllowed.stdout, /^status: ok/m)
  assert.doesNotMatch(bundledAllowed.stdout, /warnings:/)
  const bundledAsk = await runCli(['lint', 'policy-ask-demo', '--workspace', policyExamples])
  assert.equal(bundledAsk.code, 0, bundledAsk.stdout)
  assert.match(bundledAsk.stdout, /steps\.local_report\.policy: command may require interactive approval \(steps\.local_report\.policy\)/)
  await assert.rejects(fs.access(path.join(policyExamples, '.generic-workflow', 'runs')), { code: 'ENOENT' })
})

test('CLI runs the full start -> submit -> status/inspect flow against the same engine', async (t) => {
  const workspace = await makeWorkspace(t, 'cli-flow-')
  await writeWorkflow(workspace, 'cli-flow', {
    inputs: { name: { type: 'string', required: true } },
    steps: [
      { id: 'think', type: 'agent', prompt: 'Greet {{inputs.name}}.', maxBytes: 1024 },
      { id: 'save', type: 'write', to: 'greeting.txt', content: 'Hello {{agent}}' },
    ],
  })
  const started = await runCli(['start', 'cli-flow', '--workspace', workspace, '--inputs', '{"name":"CLI"}'])
  assert.equal(started.code, 0, started.stderr)
  assert.match(started.stdout, /^status: awaiting_agent/m)
  assert.match(started.stdout, /Greet CLI\./)
  const runId = /^runId: (.+)$/m.exec(started.stderr)?.[1]
  assert.ok(runId)
  const answerFile = path.join(workspace, 'answer.md')
  await fs.writeFile(answerFile, 'from the CLI user', 'utf8')
  const submitted = await runCli(['submit', runId, '--workspace', workspace, '--file', answerFile])
  assert.equal(submitted.code, 0, submitted.stderr)
  assert.match(submitted.stdout, /^status: completed/m)
  assert.match(submitted.stdout, /Hello from the CLI user/)
  assert.equal(await fs.readFile(path.join(workspace, '.generic-workflow', 'runs', runId, 'greeting.txt'), 'utf8'), 'Hello from the CLI user')
  const status = await runCli(['status', runId, '--workspace', workspace])
  assert.equal(status.code, 0)
  assert.match(status.stdout, /^status: completed/m)
  assert.match(status.stdout, /\nagentUsage: unavailable \(no usage reader was supplied by the host\)\s*$/)
  const inspect = await runCli(['inspect', runId, '--workspace', workspace])
  assert.equal(inspect.code, 0)
  assert.match(inspect.stdout, /^status: ok/m)
  assert.match(inspect.stdout, /think \[agent\] completed .*durationMs=\d+/)
  assert.match(inspect.stdout, /save \[write\] completed .*durationMs=\d+/)
  assert.match(inspect.stdout, /outputPreview\(greeting\.txt\): Hello from the CLI user/)

  const badInputs = await runCli(['start', 'cli-flow', '--workspace', workspace, '--inputs', 'not-json'])
  assert.equal(badInputs.code, 1)
  assert.match(badInputs.stderr, /--inputs must be a valid JSON object/)
  const wrongJsonShape = await runCli(['start', 'cli-flow', '--workspace', workspace, '--inputs', '[]'])
  assert.equal(wrongJsonShape.code, 1)
  assert.match(wrongJsonShape.stderr, /--inputs must be a JSON object/)
  const unknown = await runCli(['bogus'])
  assert.equal(unknown.code, 1)
  assert.match(unknown.stderr, /unknown command "bogus"/)
})

test('CLI provides interactive approval, remembers only with an explicit shared session, and new default sessions do not inherit', async (t) => {
  const workspace = await makeWorkspace(t, 'cli-policy-')
  await put(workspace, 'scripts/mark.mjs', "import fs from 'node:fs'; fs.writeFileSync('cli-marker.txt', 'approved-by-cli'); console.log('cli-approved-ok')\n")
  const workflow = {
    inputs: { label: { type: 'string', default: 'CLI policy' } },
    steps: [
      { id: 'guarded', type: 'command', command: [process.execPath, 'scripts/mark.mjs'], args: ['--label', '{{inputs.label}}'], policy: 'ask' },
      { id: 'think', type: 'agent', prompt: 'Finish after {{inputs.label}}.' },
    ],
  }
  await writeWorkflow(workspace, 'guarded', workflow)
  const marker = path.join(workspace, 'cli-marker.txt')
  const approvalsDir = path.join(workspace, '.generic-workflow', 'approvals')
  const sharedSession = 'cli-tests-explicit-session'

  // Explicit session: 'a' = always for this CLI session, plus --remember.
  const approved = await runCli(['start', 'guarded', '--workspace', workspace, '--remember', '--session', sharedSession], { input: 'a\n' })
  assert.equal(approved.code, 0, `${approved.stdout}\n${approved.stderr}`)
  assert.match(approved.stdout, /\[Generic Workflow\] Step guarded wants to run \(no shell\):/)
  assert.match(approved.stdout, /Approve\? \[y\] once \/ \[a\] always for this CLI session/)
  assert.match(approved.stdout, /^status: awaiting_agent/m)
  assert.equal(await fs.readFile(marker, 'utf8'), 'approved-by-cli')
  const approvalFiles = await fs.readdir(approvalsDir)
  assert.equal(approvalFiles.length, 1)
  const approvalRaw = await fs.readFile(path.join(approvalsDir, approvalFiles[0]), 'utf8')
  assert.ok(!approvalRaw.includes('mark.mjs'))
  assert.ok(!approvalRaw.includes('--label'))
  assert.ok(!approvalRaw.includes('CLI policy'))
  assert.ok(!approvalRaw.includes('approved-by-cli'))
  const approvalDoc = JSON.parse(approvalRaw)
  assert.equal(approvalDoc.version, 1)
  assert.equal(Object.keys(approvalDoc.approved).length, 1)
  assert.match(Object.keys(approvalDoc.approved)[0], /^[a-f0-9]{64}$/)

  // Same explicit session in a new process: remembered exact argv, no prompt.
  await fs.rm(marker)
  const remembered = await runCli(['start', 'guarded', '--workspace', workspace, '--session', sharedSession])
  assert.equal(remembered.code, 0, `${remembered.stdout}\n${remembered.stderr}`)
  assert.doesNotMatch(remembered.stdout, /Approve\?/)
  assert.match(remembered.stdout, /^status: awaiting_agent/m)
  assert.equal(await fs.readFile(marker, 'utf8'), 'approved-by-cli')

  // Different argument value in the same explicit session needs a fresh decision.
  await fs.rm(marker)
  const changed = await runCli(['start', 'guarded', '--workspace', workspace, '--session', sharedSession, '--inputs', '{"label":"different argv"}'], { input: 'n\n' })
  assert.equal(changed.code, 1)
  assert.match(changed.stdout, /Approve\?/)
  assert.match(changed.stdout, /^status: failed/m)
  assert.match(changed.stdout, /COMMAND_APPROVAL_REJECTED/)
  await assert.rejects(fs.access(marker), { code: 'ENOENT' })
  assert.equal((await fs.readdir(approvalsDir)).length, 1, 'rejection does not write approval memory')

  // No --session: every CLI invocation is a fresh session. Approving once
  // must not let a later invocation inherit it.
  const another = await makeWorkspace(t, 'cli-policy-default-')
  await put(another, 'scripts/mark.mjs', "import fs from 'node:fs'; fs.writeFileSync('cli-marker.txt', 'ok'); console.log('ok')\n")
  await writeWorkflow(another, 'guarded', workflow)
  const once = await runCli(['start', 'guarded', '--workspace', another, '--remember'], { input: 'a\n' })
  assert.equal(once.code, 0, `${once.stdout}\n${once.stderr}`)
  await fs.rm(path.join(another, 'cli-marker.txt'))
  const secondDefault = await runCli(['start', 'guarded', '--workspace', another, '--remember'], { input: 'n\n' })
  assert.equal(secondDefault.code, 1)
  assert.match(secondDefault.stdout, /Approve\?/)
  assert.match(secondDefault.stdout, /COMMAND_APPROVAL_REJECTED/)
  await assert.rejects(fs.access(path.join(another, 'cli-marker.txt')), { code: 'ENOENT' })
  assert.equal((await fs.readdir(path.join(another, '.generic-workflow', 'approvals'))).length, 1, 'the rejected fresh session wrote no memory')
})

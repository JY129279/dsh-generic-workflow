#!/usr/bin/env node
/** Small human/agent-friendly CLI over the same engine. Interactive approval for policy=ask lives here. */
import fs from 'node:fs/promises'
import path from 'node:path'
import readline from 'node:readline/promises'
import { randomUUID } from 'node:crypto'
import { stdin as input, stdout as output } from 'node:process'
import { startRun, submitRun, retryRun, getRunStatus, listWorkflows, lintWorkflow, inspectRunTrace } from '../src/engine.js'
import { GENERIC_WORKFLOW_HELP } from '../src/tool.js'

function parse(argv) {
  const out = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]
    if (!token.startsWith('--')) { out._.push(token); continue }
    const key = token.slice(2)
    if (key === 'remember') out.remember = true
    else if (key === 'help') out.help = true
    else if (i + 1 < argv.length) out[key] = argv[++i]
    else throw new Error(`missing value for --${key}`)
  }
  return out
}

async function askApproval(request) {
  const rl = readline.createInterface({ input, output })
  try {
    output.write(`\n[Generic Workflow] Step ${request.stepId} wants to run (no shell):\n  ${request.command}\n  Reason: ${request.policySource} — ${request.reason}\n`)
    const answer = (await rl.question('Approve? [y] once / [a] always for this CLI session / [N] no: ')).trim().toLowerCase()
    output.write('\n')
    if (answer === 'y' || answer === 'yes') return 'once'
    if (answer === 'a' || answer === 'always') return 'always'
    return false
  } finally { rl.close() }
}

async function main() {
  const args = parse(process.argv.slice(2))
  const [command, name] = args._
  const workspace = path.resolve(args.workspace ?? process.cwd())
  // A fresh CLI process is a fresh session unless the caller explicitly
  // supplies the same --session id. This prevents remembered approvals from
  // silently leaking into later invocations.
  const sessionId = args.session ?? `cli-${process.pid}-${randomUUID()}`
  const maxBytes = args['max-bytes'] ? Number(args['max-bytes']) : undefined
  const print = (result) => {
    console.log(result?.text ?? result)
    if (result?.runId) console.error(`\nrunId: ${result.runId}`)
    if (result?.status === 'error' || result?.status === 'failed') process.exitCode = 1
  }
  if (!command || command === 'help' || args.help === true) {
    console.log('Usage: generic-workflow <help|list|lint|start|status|inspect|submit|retry> [name|runId] [--workspace DIR] [--inputs JSON] [--file FILE] [--remember] [--session ID] [--max-bytes N] [--topic TOPIC]')
    const topic = args.topic ?? (command === 'help' ? name : undefined) ?? 'quickstart'
    if (!GENERIC_WORKFLOW_HELP[topic]) throw new Error(`unknown help topic "${topic}"; expected overview, quickstart, authoring, policy or usage`)
    console.log('\n' + GENERIC_WORKFLOW_HELP[topic])
    return
  }
  if (command === 'list') return print(await listWorkflows({ workspace, maxBytes }))
  if (command === 'lint') { if (!name) throw new Error('lint needs a workflow name'); return print(await lintWorkflow({ workspace, workflow: name, maxBytes })) }
  if (command === 'start') {
    if (!name) throw new Error('start needs a workflow name')
    let inputs
    if (args.inputs) {
      try { inputs = JSON.parse(args.inputs) } catch { throw new Error('--inputs must be a valid JSON object') }
      if (typeof inputs !== 'object' || inputs === null || Array.isArray(inputs)) throw new Error('--inputs must be a JSON object')
    }
    return print(await startRun({ workspace, workflow: name, inputs, maxBytes, approve: askApproval, sessionId, rememberApproved: args.remember === true }))
  }
  if (command === 'submit') {
    if (!name) throw new Error('submit needs a runId')
    if (!args.file) throw new Error('submit needs --file path/to/answer.md')
    const result = await fs.readFile(path.resolve(args.file), 'utf8')
    return print(await submitRun({ workspace, runId: name, result, maxBytes, approve: askApproval, sessionId, rememberApproved: args.remember === true }))
  }
  if (command === 'retry') {
    if (!name) throw new Error('retry needs a runId')
    return print(await retryRun({ workspace, runId: name, maxBytes, approve: askApproval, sessionId, rememberApproved: args.remember === true }))
  }
  if (command === 'status') { if (!name) throw new Error('status needs a runId'); return print(await getRunStatus({ workspace, runId: name, maxBytes })) }
  if (command === 'inspect') { if (!name) throw new Error('inspect needs a runId'); return print(await inspectRunTrace({ workspace, runId: name, maxBytes })) }
  throw new Error(`unknown command "${command}"`)
}

main().catch((error) => { console.error(`error: ${error?.message ?? error}`); process.exitCode = 1 })

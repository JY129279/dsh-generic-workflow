#!/usr/bin/env node
/**
 * Offline end-to-end demonstration. No model or network is called: the
 * scripted answer below stands in for the model's response to the paused
 * agent prompt, then calls submit exactly as generic_workflow would.
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { startRun, submitRun } from '../src/engine.js'

const workspace = fileURLToPath(new URL('./reading-digest/', import.meta.url))
const paused = await startRun({
  workspace,
  workflow: 'digest',
  inputs: { title: 'Calm software notes', audience: 'team leads', period: 'this week' },
  maxBytes: 4096,
})
console.log('== Phase 1: start — local steps ran, the agent step paused ==')
console.log(paused.text)
if (paused.status !== 'awaiting_agent') throw new Error(`expected awaiting_agent, got ${paused.status}`)

const scriptedAnswer = [
  '## Highlights',
  '- **Small batches** — Working in small batches keeps feedback close to each decision and makes handoffs easier to inspect. (workflow, focus)',
  '- **Check before render** — Verify the facts that carry the message before turning notes into a final document. (documentation, quality)',
  '',
  '## Takeaways',
  '- Short feedback loops and visible handoffs help a team catch wrong assumptions before they spread.',
  '- Keep routine checks proportional to risk so quality work stays useful without becoming ceremony.',
].join('\n')

console.log('\n== Demo step: submit a scripted fixture answer (simulated model; no model call) ==')
const completed = await submitRun({
  workspace,
  runId: paused.runId,
  result: scriptedAnswer,
  maxBytes: 4096,
})
console.log('\n== Phase 2: submit — remaining local steps ran and saved the digest ==')
console.log(completed.text)
if (completed.status !== 'completed') throw new Error(`expected completed, got ${completed.status}`)
console.log(`\nRun directory: ${path.join(workspace, '.generic-workflow', 'runs', paused.runId)}`)

#!/usr/bin/env node
/**
 * Reproducible local benchmark. It executes the real engine and bundled
 * example recipe, submits an offline scripted answer, and counts UTF-8 bytes.
 * It never calls a model or a network service. Token figures, if printed, are
 * only rough bytes/4 estimates and are not provider billing measurements.
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { inspectRun, startRun, submitRun } from '../src/engine.js'
import { countLines, utf8Bytes } from '../src/text.js'
import { createGenericWorkflowTool } from '../src/tool.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const example = path.join(root, 'examples', 'reading-digest')
const workRoot = path.join(root, 'bench', '.work')
const LARGE_COUNT = 240

async function copyTree(source, destination, skip = () => false) {
  const stat = await fs.stat(source)
  if (skip(source)) return
  if (stat.isDirectory()) {
    await fs.mkdir(destination, { recursive: true })
    const entries = (await fs.readdir(source)).sort()
    for (const name of entries) await copyTree(path.join(source, name), path.join(destination, name), skip)
  } else if (stat.isFile()) {
    await fs.mkdir(path.dirname(destination), { recursive: true })
    await fs.copyFile(source, destination)
  }
}

async function listFiles(dir) {
  let entries
  try {
    entries = await fs.readdir(dir, { withFileTypes: true })
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  const files = []
  for (const entry of entries) {
    const absolute = path.join(dir, entry.name)
    if (entry.isDirectory()) files.push(...await listFiles(absolute))
    else if (entry.isFile()) files.push(absolute)
  }
  return files
}

async function byteBreakdown(files) {
  let bytes = 0
  let lines = 0
  for (const file of files) {
    const buffer = await fs.readFile(file)
    bytes += buffer.length
    lines += countLines(buffer.toString('utf8'))
  }
  return { bytes, lines, files: files.length }
}

async function generateLargeNotes(notesDir) {
  await fs.mkdir(notesDir, { recursive: true })
  const themes = [
    ['clear writing', 'documentation'], ['small batches', 'workflow'], ['visible decisions', 'collaboration'],
    ['steady review', 'quality'], ['useful defaults', 'design'], ['quiet interfaces', 'design'],
    ['careful handoffs', 'collaboration'], ['simple metrics', 'workflow'],
  ]
  const sentences = [
    'A short, concrete note helps the next reader find the decision without reconstructing an entire conversation.',
    'Keeping a feedback loop small makes assumptions visible while they are still inexpensive to correct.',
    'Useful documentation stays close to the artifact and states plainly what was checked and what remains uncertain.',
    'A predictable local step can be repeated many times while the judgment step stays focused on the few facts that matter.',
    'When a result is saved alongside its inputs, a later reader can verify the path from source material to final wording.',
  ]
  for (let index = 1; index <= LARGE_COUNT; index++) {
    const [theme, tag] = themes[(index - 1) % themes.length]
    const score = index <= 4 ? 100 - index : (index % 9) + 1
    const title = `${theme.replace(/\b\w/g, (letter) => letter.toUpperCase())} ${String(index).padStart(3, '0')}`
    const paragraph = [
      `${sentences[index % sentences.length]} This sample note is item ${String(index).padStart(3, '0')} in a deterministic synthetic corpus.`,
      `${sentences[(index + 2) % sentences.length]} Its subject is ${theme}; the score and tags above are fixture data, not claims about the real world.`,
      `Repeatable work should remain inspectable: record the inputs, keep the local transformation simple, and show the model only the bounded facts it needs for the final wording.`,
    ].join('\n\n')
    const file = [
      `# ${title}`,
      `Tags: ${tag}, ${theme}`,
      `Score: ${score}`,
      '',
      paragraph,
      '',
    ].join('\n')
    await fs.writeFile(path.join(notesDir, `${String(index).padStart(3, '0')}-${theme.replace(/\s+/g, '-')}.md`), file, 'utf8')
  }
}

function total(values) {
  return values.reduce((sum, value) => sum + value.bytes, 0)
}

async function runCase(label, { large }) {
  const workspace = path.join(workRoot, label)
  await fs.mkdir(workspace, { recursive: true })
  // Copy only recipe assets; never copy historical run caches.
  await copyTree(path.join(example, '.generic-workflow'), path.join(workspace, '.generic-workflow'), (source) => source.includes(`${path.sep}runs${path.sep}`) || source.endsWith(`${path.sep}runs`))
  await copyTree(path.join(example, 'scripts'), path.join(workspace, 'scripts'))
  if (large) await generateLargeNotes(path.join(workspace, 'notes'))
  else await copyTree(path.join(example, 'notes'), path.join(workspace, 'notes'))

  const inputs = { title: 'Calm software notes', audience: 'team leads', period: 'this week', max_highlights: 3 }
  const paused = await startRun({ workspace, workflow: 'digest', inputs, maxBytes: 4096 })
  if (paused.status !== 'awaiting_agent') throw new Error(`${label}: expected paused run, got ${paused.status}\n${paused.text}`)
  const runDir = path.join(workspace, '.generic-workflow', 'runs', paused.runId)
  const facts = JSON.parse(await fs.readFile(path.join(runDir, 'notes.json'), 'utf8'))
  // Deterministic stand-in for the model's answer. No model is invoked.
  const scriptedAnswer = [
    '## Highlights',
    ...facts.highlights.map((item) => `- **${item.title}** — ${item.excerpt} (${item.tags.join(', ')})`),
    '',
    '## Takeaways',
    '- Keep the local steps inspectable and let the bounded facts determine the wording.',
    '- Short feedback loops help readers trust both the summary and the saved source path.',
  ].join('\n')
  const completed = await submitRun({ workspace, runId: paused.runId, result: scriptedAnswer, maxBytes: 4096 })
  if (completed.status !== 'completed') throw new Error(`${label}: expected completed run, got ${completed.status}\n${completed.text}`)
  const state = await inspectRun(workspace, paused.runId)

  const raw = await byteBreakdown(await listFiles(path.join(workspace, 'notes')))
  const instructions = await byteBreakdown(await listFiles(path.join(workspace, '.generic-workflow', 'workflows')))
  const intermediates = []
  for (const relative of ['collected.md', 'notes.json', 'logs/analyze.stdout.log', 'logs/analyze.stderr.log']) {
    const absolute = path.join(runDir, ...relative.split('/'))
    const buffer = await fs.readFile(absolute)
    intermediates.push({ name: relative, bytes: buffer.length, lines: countLines(buffer.toString('utf8')) })
  }
  const intermediateTotal = { bytes: total(intermediates), lines: intermediates.reduce((sum, item) => sum + item.lines, 0) }
  const baseline = { bytes: raw.bytes + instructions.bytes + intermediateTotal.bytes, lines: raw.lines + instructions.lines + intermediateTotal.lines }
  const startBytes = utf8Bytes(paused.text)
  const submitBytes = utf8Bytes(completed.text)
  const resultsUnique = startBytes + submitBytes
  if (state.usage.modelVisibleBytes !== resultsUnique) throw new Error('usage metadata does not match measured tool-result bytes')
  if (state.usage.calls.length !== 2) throw new Error('expected exactly start and submit calls')
  const local = state.usage.local
  const finalBytes = (await fs.stat(path.join(runDir, 'digest.md'))).size
  return {
    label,
    files: { raw: raw.files, instructions: instructions.files, artifacts: 4 },
    bytes: {
      rawMaterials: raw.bytes,
      workflowInstructions: instructions.bytes,
      deterministicIntermediates: intermediateTotal.bytes,
      naiveAllInBaseline: baseline.bytes,
      pluginStartResult: startBytes,
      pluginSubmitResult: submitBytes,
      pluginToolResultsUnique: resultsUnique,
      finalDigestSavedLocally: finalBytes,
    },
    lines: { rawMaterials: raw.lines, workflowInstructions: instructions.lines, deterministicIntermediates: intermediateTotal.lines, naiveAllInBaseline: baseline.lines },
    intermediates,
    pluginUsageMetadata: {
      calls: state.usage.calls.map((call) => ({ action: call.action, bytes: call.bytes, truncated: call.truncated })),
      modelVisibleBytes: state.usage.modelVisibleBytes,
      localProcessing: local,
      startPromptTruncated: paused.truncated,
      submitPreviewTruncated: completed.truncated,
    },
    notesBytes: (await fs.stat(path.join(runDir, 'collected.md'))).size,
  }
}

const dummyCtx = {}
const definition = createGenericWorkflowTool(dummyCtx)
const toolSchemaPayloadBytes = utf8Bytes(JSON.stringify({ name: definition.name, description: definition.description, parameters: definition.parameters }))

try {
  await fs.rm(workRoot, { recursive: true, force: true })
  await fs.mkdir(workRoot, { recursive: true })
  const cases = []
  for (const [label, large] of [['bundled-four-notes', false], ['scaled-240-notes', true]]) {
    const measured = await runCase(label, { large })
    const b = measured.bytes
    const schemaOnce = toolSchemaPayloadBytes
    const adjustedUnique = b.pluginToolResultsUnique + schemaOnce
    const cumulativeSimpleLoop = 3 * schemaOnce + 2 * b.pluginStartResult + b.pluginSubmitResult
    cases.push({
      ...measured,
      comparison: {
        toolSchemaPayloadBytesOnce: schemaOnce,
        pluginWithSchemaOnce: adjustedUnique,
        ratioResultsOnly: Number((b.naiveAllInBaseline / b.pluginToolResultsUnique).toFixed(3)),
        ratioWithSchemaOnce: Number((b.naiveAllInBaseline / adjustedUnique).toFixed(3)),
        reductionPercentResultsOnly: Number(((1 - b.pluginToolResultsUnique / b.naiveAllInBaseline) * 100).toFixed(2)),
        reductionPercentWithSchemaOnce: Number(((1 - adjustedUnique / b.naiveAllInBaseline) * 100).toFixed(2)),
        modeledCumulativeSimpleLoop: cumulativeSimpleLoop,
        modeledCumulativeIncludesSchemaThrice: true,
        roughTokenEstimateResultsOnly: Math.ceil(b.pluginToolResultsUnique / 4),
        roughTokenEstimateBaseline: Math.ceil(b.naiveAllInBaseline / 4),
      },
    })
  }
  const report = {
    generatedAt: new Date().toISOString(),
    environment: { platform: process.platform, node: process.version, recipe: 'examples/reading-digest', workflow: 'digest', largeNoteCount: LARGE_COUNT },
    definitions: {
      baseline: 'UTF-8 bytes of all raw notes + workflow JSON and its two templates + deterministic local artifacts (collected.md, notes.json, analyze stdout/stderr logs). Counts duplicated raw content in collected.md again; excludes the model answer and final digest.',
      plugin: 'Exact UTF-8 bytes of the model-facing text returned by the two real engine calls start and submit, equal to state.usage.modelVisibleBytes. Excludes system prompt, user request, model answer, and ordinary tool envelopes.',
      toolSchemaPayloadBytes: 'UTF-8 bytes of compact JSON for {name,description,parameters} from the registered tool. A deterministic payload proxy, not a provider tokenizer or raw wire capture.',
      cumulativeSimpleLoop: 'Modeled cumulative tool-result bytes over a three-request loop: schema and prior start result are re-read before submit, and both results are re-read before the final answer (3*schema + 2*start + submit). Excludes system/user/model output text; not provider billing.',
      tokens: 'No tokenizer was run. bytes/4 values are rough estimates only, never billing figures.',
    },
    cases,
  }
  console.log(JSON.stringify(report, null, 2))
  console.log('\nHuman-readable summary (UTF-8 bytes):')
  for (const item of cases) {
    const b = item.bytes
    const c = item.comparison
    console.log(`\n[${item.label}] raw files=${item.files.raw}, baseline=${b.naiveAllInBaseline}`)
    console.log(`  baseline breakdown: raw=${b.rawMaterials} instructions=${b.workflowInstructions} intermediates=${b.deterministicIntermediates}`)
    console.log(`  plugin tool results: start=${b.pluginStartResult} submit=${b.pluginSubmitResult} total=${b.pluginToolResultsUnique}`)
    console.log(`  tool schema payload once=${c.toolSchemaPayloadBytesOnce}; plugin+schema once=${c.pluginWithSchemaOnce}`)
    console.log(`  ratio vs baseline: results-only=${c.ratioResultsOnly}x, with-schema-once=${c.ratioWithSchemaOnce}x; reduction=${c.reductionPercentResultsOnly}% / ${c.reductionPercentWithSchemaOnce}%`)
    console.log(`  modeled cumulative simple loop=${c.modeledCumulativeSimpleLoop} bytes (${c.modeledCumulativeSimpleLoop <= b.naiveAllInBaseline ? 'below' : 'ABOVE'} baseline)`)
    console.log(`  local processing metadata: bytesIn=${item.pluginUsageMetadata.localProcessing.bytesIn}, linesIn=${item.pluginUsageMetadata.localProcessing.linesIn}, bytesOut=${item.pluginUsageMetadata.localProcessing.bytesOut}; final digest saved locally=${b.finalDigestSavedLocally}`)
  }
} finally {
  await fs.rm(workRoot, { recursive: true, force: true })
}

/**
 * Generic Workflow MVP engine.
 *
 * Durable state lives in <workspace>/.generic-workflow/runs/<runId>/state.json.
 * Local steps run in this process; only a bounded agent prompt and a bounded
 * completion/failure summary are returned to the model through the tool.
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { FlowError } from './errors.js'
import {
  ensureDirInside, ensureWritableInside, isWithin, realExistingInside,
  resolveInside, toPosix, validateRelative,
} from './paths.js'
import {
  countLines, redactText, sliceUtf8, tailUtf8, truncateUtf8, utf8Bytes,
} from './text.js'
import {
  MAX_CONTEXT_FILE_BYTES, MAX_RESULT_BYTES, MAX_TEMPLATE_BYTES, MAX_WORKFLOW_BYTES,
  normalizeWorkflow, resolveInputs, validateStructuredValue, WORKFLOW_NAME,
} from './workflow.js'
import { approvalFingerprint, evaluateCommandPolicy, isRememberedApproval, rememberApproval } from './policy.js'
import { normalizePluginConfig } from './config.js'
import { DEFAULT_OUTPUT_ROOT, DEFAULT_OUTPUT_TEMPLATE, publishFinalOutputs, renderOutputTemplate } from './outputs.js'

export const DEFAULT_MAX_BYTES = 4096
export const MIN_MAX_BYTES = 256
export const MAX_MAX_BYTES = 65_536
export const RUNS_REL = '.generic-workflow/runs'
export const EXECUTION_INPUTS_DIR = 'execution-inputs'
export const EXECUTION_MANIFEST = 'execution-inputs.json'

const MAX_CAPTURE_BYTES = 4 * 1024 * 1024
const MAX_COLLECT_TOTAL_BYTES = 64 * 1024 * 1024
const RUN_ID = /^[a-z0-9][a-z0-9-]{0,79}$/

const now = () => new Date().toISOString()
const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex')

export function normalizeMaxBytes(value, fallback = DEFAULT_MAX_BYTES) {
  const resolved = value === undefined ? fallback : value
  if (!Number.isInteger(resolved) || resolved < MIN_MAX_BYTES || resolved > MAX_MAX_BYTES) {
    throw new FlowError('INVALID_MAX_BYTES', `maxBytes must be an integer from ${MIN_MAX_BYTES} to ${MAX_MAX_BYTES}`)
  }
  return resolved
}

export async function prepareWorkspace(workspace) {
  if (typeof workspace !== 'string' || workspace.trim().length === 0) {
    throw new FlowError('WORKSPACE_UNAVAILABLE', 'a workspace directory is required')
  }
  const absolute = path.resolve(workspace)
  let stat
  try {
    stat = await fs.stat(absolute)
  } catch {
    throw new FlowError('WORKSPACE_UNAVAILABLE', 'workspace directory does not exist')
  }
  if (!stat.isDirectory()) throw new FlowError('WORKSPACE_UNAVAILABLE', 'workspace path is not a directory')
  return fs.realpath(absolute)
}

function checkWorkflowName(name) {
  if (typeof name !== 'string' || !WORKFLOW_NAME.test(name)) {
    throw new FlowError('WORKFLOW_NAME_INVALID', `workflow name must match ${WORKFLOW_NAME}`)
  }
}

async function readWorkflowFile(workspace, name) {
  checkWorkflowName(name)
  const located = await realExistingInside(workspace, `.generic-workflow/workflows/${name}.json`, `workflow ${name}`).catch((error) => {
    if (error instanceof FlowError && error.code === 'PATH_NOT_FOUND') {
      throw new FlowError('WORKFLOW_NOT_FOUND', `workflow "${name}" was not found in .generic-workflow/workflows`)
    }
    throw error
  })
  const stat = await fs.stat(located.absolute)
  if (!stat.isFile()) throw new FlowError('WORKFLOW_INVALID', `workflow ${name} is not a regular file`)
  if (stat.size > MAX_WORKFLOW_BYTES) throw new FlowError('WORKFLOW_TOO_LARGE', `workflow file exceeds ${MAX_WORKFLOW_BYTES} bytes`)
  const raw = await fs.readFile(located.absolute, 'utf8')
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    throw new FlowError('WORKFLOW_JSON_INVALID', `workflow ${name}.json is not valid JSON: ${error.message}`)
  }
  return {
    workflow: normalizeWorkflow(parsed, { expectedName: name }),
    sha256: sha256(raw),
    rawBytes: stat.size,
    workflowDir: path.dirname(located.absolute),
  }
}

/** Load every workflow for the lightweight `list` action. */
export async function loadWorkflowCatalog(workspace) {
  let dir
  try {
    dir = (await realExistingInside(workspace, '.generic-workflow/workflows', 'workflow directory')).absolute
  } catch (error) {
    if (error instanceof FlowError && error.code === 'PATH_NOT_FOUND') return []
    throw error
  }
  const entries = await fs.readdir(dir, { withFileTypes: true })
  const names = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
    .map((entry) => entry.name.slice(0, -5))
    .filter((name) => WORKFLOW_NAME.test(name))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  const catalog = []
  for (const name of names) {
    const loaded = await readWorkflowFile(workspace, name)
    catalog.push(loaded.workflow)
  }
  return catalog
}

function validateRunId(runId) {
  if (typeof runId !== 'string' || !RUN_ID.test(runId)) {
    throw new FlowError('RUN_ID_INVALID', 'runId is malformed')
  }
  return runId
}

function runRelative(runId, child = '') {
  return child ? `${RUNS_REL}/${runId}/${child}` : `${RUNS_REL}/${runId}`
}

async function existingRunDir(workspace, runId) {
  validateRunId(runId)
  let located
  try {
    located = await realExistingInside(workspace, runRelative(runId), `run ${runId}`)
  } catch (error) {
    if (error instanceof FlowError && error.code === 'PATH_NOT_FOUND') {
      throw new FlowError('RUN_NOT_FOUND', `run "${runId}" was not found in this workspace`)
    }
    throw error
  }
  const stat = await fs.stat(located.absolute)
  if (!stat.isDirectory()) throw new FlowError('RUN_NOT_FOUND', `run "${runId}" is not a directory`)
  return located.absolute
}

async function newRunDir(workspace) {
  const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14)
  for (let attempt = 0; attempt < 8; attempt++) {
    const runId = `${stamp}-${randomBytes(4).toString('hex')}`
    const root = await fs.realpath(workspace)
    const candidate = resolveInside(root, `${RUNS_REL}/${runId}`, 'run directory')
    // ensureDirInside checks existing ancestors before creating anything, so
    // a `.generic-workflow` or `runs` symlink pointing outside cannot be followed.
    await ensureDirInside(workspace, candidate, 'run directory')
    return { runId, runDir: await fs.realpath(candidate) }
  }
  throw new FlowError('RUN_CREATE_FAILED', 'could not allocate a unique run directory')
}

async function writeJsonAtomic(file, value) {
  const temp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  try {
    await fs.writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
    await fs.rename(temp, file)
  } catch (error) {
    await fs.unlink(temp).catch(() => {})
    throw error
  }
}

function syncLocalTotals(state) {
  const local = { bytesIn: 0, linesIn: 0, bytesOut: 0, linesOut: 0 }
  for (const step of state.steps) {
    if (step.type === 'agent' || !step.metrics) continue
    for (const key of Object.keys(local)) local[key] += Number(step.metrics[key] ?? 0)
  }
  state.usage.local = local
  const agentUsage = state.agent?.usage
  state.usage.agent = { reported: Boolean(agentUsage?.reported), totalTokens: Number.isFinite(agentUsage?.totalTokens) ? agentUsage.totalTokens : null }
  if (state.usage.subagents !== undefined || state.subagents !== undefined) {
    const items = []
    let totalTokens = 0
    let reported = false
    for (const step of state.steps) {
      if (step.type !== 'subagent' || !step.subagentUsage) continue
      const usage = step.subagentUsage
      const item = {
        stepId: step.id,
        reported: Boolean(usage.reported),
        totalTokens: usage.reported ? usage.totalTokens : null,
        source: usage.source ?? null,
        ...(usage.reported ? {} : { reason: usage.reason ?? 'unavailable' }),
      }
      items.push(item)
      if (usage.reported) {
        reported = true
        totalTokens += usage.totalTokens
      }
    }
    state.usage.subagents = { reported, totalTokens: reported ? totalTokens : null, items }
  }
}

async function writeState(runDir, state) {
  syncLocalTotals(state)
  state.updatedAt = now()
  await writeJsonAtomic(path.join(runDir, 'state.json'), state)
}

async function readState(runDir) {
  let raw
  try {
    raw = await fs.readFile(path.join(runDir, 'state.json'), 'utf8')
  } catch (error) {
    if (error && error.code === 'ENOENT') throw new FlowError('STATE_CORRUPT', 'run state.json is missing')
    throw error
  }
  let state
  try {
    state = JSON.parse(raw)
  } catch {
    throw new FlowError('STATE_CORRUPT', 'run state.json is not valid JSON')
  }
  if (!state || state.schemaVersion !== 1 || !Array.isArray(state.steps) || typeof state.pc !== 'number') {
    throw new FlowError('STATE_CORRUPT', 'run state.json has an unsupported shape or version')
  }
  return state
}

/**
 * Exclusive per-run lock. `wx` makes creation atomic across processes. A
 * crashed process leaves the file behind on purpose: the error names the
 * holder, and README documents confirming no process is active before manual
 * removal. Silent stale-lock stealing could delete a freshly acquired lock.
 */
async function withRunLock(runDir, operation) {
  const lockPath = path.join(runDir, 'lock.json')
  let handle
  try {
    handle = await fs.open(lockPath, 'wx')
  } catch (error) {
    if (error && error.code === 'EEXIST') {
      let holder = ''
      try {
        const info = JSON.parse(await fs.readFile(lockPath, 'utf8'))
        if (Number.isInteger(info.pid)) holder = ` (pid ${info.pid})`
      } catch { /* another writer may be between open and writing its metadata */ }
      throw new FlowError('RUN_BUSY', `run is already being advanced${holder}; wait for that call or retry later`)
    }
    throw error
  }
  try {
    await handle.writeFile(JSON.stringify({ pid: process.pid, token: randomUUID(), acquiredAt: now() }), 'utf8')
    await handle.sync().catch(() => {})
    return await operation()
  } finally {
    await handle.close().catch(() => {})
    await fs.unlink(lockPath).catch(() => {})
  }
}

function secretsFor(workflow, state) {
  const secrets = []
  for (const [name, spec] of Object.entries(workflow.inputs)) {
    if (spec.secret === true && Object.hasOwn(state.inputs, name)) {
      const value = String(state.inputs[name])
      if (value.length > 0) secrets.push(value)
    }
  }
  return secrets
}

function initialStepState(step) {
  return {
    id: step.id,
    type: step.type,
    status: 'pending',
    attempts: 0,
    ...(step.type === 'agent' ? { maxBytes: step.maxBytes } : {}),
  }
}

function initialState(runId, loaded, inputs) {
  const { workflow } = loaded
  const agent = workflow.steps.find((step) => step.type === 'agent')
  return {
    schemaVersion: 1,
    runId,
    workflow: workflow.name,
    workflowVersion: workflow.version,
    workflowSha256: loaded.sha256,
    createdAt: now(),
    updatedAt: now(),
    status: 'running',
    pc: 0,
    inputs,
    steps: workflow.steps.map(initialStepState),
    artifacts: {},
    agent: {
      stepId: agent.id,
      submitted: false,
      // Filled by optional Host-supplied usage snapshots. Never fabricated.
      usage: { reported: false, status: 'not-measured', source: null, baseline: null, interval: null, totalTokens: null, budget: null },
    },
    error: null,
    usage: {
      modelVisibleBytes: 0,
      calls: [],
      agent: { reported: false, totalTokens: null },
      subagents: { reported: false, totalTokens: null, items: [] },
      budget: { limitTokens: null, enforced: false },
      local: { bytesIn: 0, linesIn: 0, bytesOut: 0, linesOut: 0 },
    },
    subagents: {
      configured: workflow.subagents !== undefined,
      mode: 'serial',
      startedCount: 0,
      results: {},
    },
    outputs: {
      finalFiles: [],
      policy: null,
      published: { status: 'pending' },
    },
  }
}

async function readRunText(runDir, relative, label = 'run file') {
  const located = await realExistingInside(runDir, relative, label)
  return fs.readFile(located.absolute, 'utf8')
}

async function writeRunText(runDir, relative, text, label = 'run output') {
  const target = resolveInside(runDir, relative, label)
  const writable = await ensureWritableInside(runDir, target, label)
  await fs.writeFile(writable, text, 'utf8')
  return relative
}

/** Resolve one template variable. Only documented value namespaces are exposed. */
async function resolveVariable(name, context) {
  const { state, workflow, runDir, workspace } = context
  if (name === 'agent') {
    if (!state.agent.submitted) throw new FlowError('TEMPLATE_VAR_UNAVAILABLE', 'agent result is not available before submit')
    return readRunText(runDir, 'agent-result.md', 'agent result')
  }
  if (name === 'runDir') return runDir
  if (name === 'workspace') return workspace
  if (name === 'runId') return state.runId
  if (name === 'workflow') return workflow.name
  if (name.startsWith('inputs.')) {
    const key = name.slice('inputs.'.length)
    if (Object.hasOwn(state.inputs, key)) return String(state.inputs[key])
    throw new FlowError('TEMPLATE_VAR_MISSING', `template variable "${name}" has no value`)
  }
  if (name.startsWith('artifacts.')) {
    const id = name.slice('artifacts.'.length)
    if (Object.hasOwn(state.artifacts, id)) return state.artifacts[id]
    throw new FlowError('TEMPLATE_VAR_UNAVAILABLE', `template variable "${name}" is not available yet`)
  }
  if (name.startsWith('steps.')) {
    const parts = name.split('.')
    if (parts.length !== 3) throw new FlowError('TEMPLATE_VAR_UNKNOWN', `unknown template variable "${name}"`)
    const [, id, field] = parts
    const definition = workflow.steps.find((step) => step.id === id)
    const record = state.steps.find((step) => step.id === id)
    if (!definition || !record) throw new FlowError('TEMPLATE_VAR_UNKNOWN', `unknown step in template variable "${name}"`)
    if (field === 'exitCode') {
      if (definition.type !== 'command' || record.status !== 'completed') {
        throw new FlowError('TEMPLATE_VAR_UNAVAILABLE', `template variable "${name}" is not available`)
      }
      return String(record.metrics?.exitCode ?? '')
    }
    if (definition.type === 'subagent') {
      if (field !== 'text' && field !== 'structured') throw new FlowError('TEMPLATE_VAR_UNKNOWN', `subagent steps expose only .text/.structured, not "${field}"`)
      if (record.status !== 'completed') throw new FlowError('TEMPLATE_VAR_UNAVAILABLE', `template variable "${name}" is not available yet`)
      return readRunText(runDir, record.outputRel, 'subagent structured result')
    }
    if (!['text', 'stdout', 'stderr'].includes(field)) {
      throw new FlowError('TEMPLATE_VAR_UNKNOWN', `unknown step field in template variable "${name}"`)
    }
    if (record.status !== 'completed' && !(definition.type === 'agent' && state.agent.submitted)) {
      throw new FlowError('TEMPLATE_VAR_UNAVAILABLE', `template variable "${name}" is not available yet`)
    }
    if (definition.type === 'command') {
      if (field === 'text' || field === 'stdout') return readRunText(runDir, record.stdoutLog, 'command stdout')
      return readRunText(runDir, record.stderrLog, 'command stderr')
    }
    if (definition.type === 'agent') {
      if (field !== 'text') throw new FlowError('TEMPLATE_VAR_UNKNOWN', `agent steps expose only .text, not "${field}"`)
      return readRunText(runDir, 'agent-result.md', 'agent result')
    }
    if (field !== 'text') throw new FlowError('TEMPLATE_VAR_UNKNOWN', `${definition.type} steps expose only .text, not "${field}"`)
    return readRunText(runDir, record.outputRel, 'step output')
  }
  throw new FlowError('TEMPLATE_VAR_UNKNOWN', `unknown template variable "${name}"`)
}

/** Render `{{ dotted.name }}` placeholders; missing values fail explicitly. */
async function renderTemplate(template, context) {
  const pattern = /\{\{\s*([A-Za-z_][A-Za-z0-9_.-]*)\s*\}\}/g
  let output = ''
  let last = 0
  for (const match of template.matchAll(pattern)) {
    output += template.slice(last, match.index)
    output += String(await resolveVariable(match[1], context))
    last = match.index + match[0].length
  }
  return output + template.slice(last)
}

function cleanError(error, secrets) {
  const code = error instanceof FlowError ? error.code : (typeof error?.code === 'string' ? error.code : 'STEP_FAILED')
  const raw = error instanceof Error ? error.message : String(error)
  return { code, message: redactText(raw, secrets) }
}

function markStepFailed(state, record, info, extra = {}) {
  record.status = 'failed'
  record.finishedAt = now()
  record.error = info
  state.status = 'failed'
  state.error = { ...info, stepId: record.id }
  return { ...extra }
}

async function readWorkflowTemplate(workflowDir, relative, label) {
  const located = await realExistingInside(workflowDir, relative, label)
  const stat = await fs.stat(located.absolute)
  if (!stat.isFile()) throw new FlowError('TEMPLATE_INVALID', `${label} is not a regular file`)
  if (stat.size > MAX_TEMPLATE_BYTES) throw new FlowError('TEMPLATE_TOO_LARGE', `${label} exceeds ${MAX_TEMPLATE_BYTES} bytes`)
  const text = await fs.readFile(located.absolute, 'utf8')
  return { text, bytes: stat.size }
}

/**
 * Copy every file-backed template the engine itself will read into the run directory.
 * Command executables and the scripts they load are deliberately outside this snapshot.
 */
async function freezeExecutionInputs(loaded, runDir, workflowText) {
  const files = []
  for (const step of loaded.workflow.steps) {
    const ref = step.type === 'render'
      ? { field: 'template', kind: 'render.template', relative: step.template }
      : step.type === 'agent' && step.promptFile !== undefined
        ? { field: 'promptFile', kind: 'agent.promptFile', relative: step.promptFile }
        : null
    if (!ref) continue
    const template = await readWorkflowTemplate(loaded.workflowDir, ref.relative, `steps.${step.id}.${ref.field}`)
    const storedAs = `${EXECUTION_INPUTS_DIR}/${ref.relative}`
    await writeRunText(runDir, storedAs, template.text, `frozen steps.${step.id}.${ref.field}`)
    files.push({
      field: `steps.${step.id}.${ref.field}`, kind: ref.kind, source: ref.relative,
      storedAs, bytes: utf8Bytes(template.text), sha256: sha256(template.text),
    })
  }
  const externalCommands = loaded.workflow.steps.filter(step => step.type === 'command').map(step => ({
    stepId: step.id, executable: step.command[0], argv: [...step.command],
  }))
  const manifest = {
    schemaVersion: 1,
    mode: 'frozen-engine-inputs',
    recipe: {
      path: 'workflow.json', source: `.generic-workflow/workflows/${loaded.workflow.name}.json`,
      originalSha256: loaded.sha256, normalizedSha256: sha256(workflowText),
    },
    files,
    externalCommands,
    notFrozen: 'Command executables, scripts loaded by commands, dependencies and files read at runtime (including collect sources) are not frozen. Pin executable versions and script contents yourself; changing them can change retry results.',
  }
  const raw = `${JSON.stringify(manifest, null, 2)}\n`
  await writeRunText(runDir, EXECUTION_MANIFEST, raw, 'execution input manifest')
  return { ...manifest, manifestSha256: sha256(raw) }
}

/**
 * Verify the frozen manifest before resume/retry. Legacy runs without a manifest return
 * null and keep their historical workspace-relative template behavior.
 */
async function verifiedFrozenWorkflowDir(state, runDir) {
  const snapshot = state.executionSnapshot
  if (snapshot === undefined) return null
  if (snapshot?.schemaVersion !== 1 || snapshot?.mode !== 'frozen-engine-inputs' || !Array.isArray(snapshot.files) || !/^[a-f0-9]{64}$/.test(snapshot.manifestSha256 ?? '')) {
    throw new FlowError('STATE_CORRUPT', 'execution input manifest reference is malformed')
  }
  const rawManifest = await readRunText(runDir, EXECUTION_MANIFEST, 'execution input manifest')
  if (sha256(rawManifest) !== snapshot.manifestSha256) throw new FlowError('EXECUTION_SNAPSHOT_TAMPERED', 'execution input manifest changed after the run was frozen')
  let manifest
  try {
    manifest = JSON.parse(rawManifest)
  } catch {
    throw new FlowError('STATE_CORRUPT', 'execution input manifest is not valid JSON')
  }
  const recipeText = await readRunText(runDir, 'workflow.json', 'workflow snapshot')
  if (manifest?.schemaVersion !== 1 || manifest?.mode !== 'frozen-engine-inputs'
    || manifest?.recipe?.normalizedSha256 !== sha256(recipeText)
    || manifest?.recipe?.originalSha256 !== state.workflowSha256) {
    throw new FlowError('EXECUTION_SNAPSHOT_TAMPERED', 'the frozen workflow snapshot does not match its execution input manifest')
  }
  for (const file of manifest.files) {
    if (typeof file?.storedAs !== 'string' || !file.storedAs.startsWith(`${EXECUTION_INPUTS_DIR}/`) || !/^[a-f0-9]{64}$/.test(file?.sha256 ?? '')) {
      throw new FlowError('STATE_CORRUPT', 'execution input manifest contains an invalid frozen file entry')
    }
    const located = await realExistingInside(runDir, file.storedAs, `frozen ${file.field ?? 'template'}`)
    const bytes = await fs.readFile(located.absolute)
    if (bytes.byteLength !== file.bytes || createHash('sha256').update(bytes).digest('hex') !== file.sha256) {
      throw new FlowError('EXECUTION_SNAPSHOT_TAMPERED', `frozen ${file.field ?? file.source ?? 'template'} no longer matches the hash recorded when the run started`)
    }
  }
  return path.join(runDir, EXECUTION_INPUTS_DIR)
}

function executionSnapshotSummary(state) {
  const snapshot = state.executionSnapshot
  if (snapshot === undefined) return 'snapshot: legacy run, no frozen-input manifest recorded'
  if (snapshot?.mode !== 'frozen-engine-inputs' || !Array.isArray(snapshot.files)) return 'snapshot: unavailable (invalid manifest reference)'
  const commands = Array.isArray(snapshot.externalCommands) && snapshot.externalCommands.length > 0
    ? ` [${snapshot.externalCommands.map(item => item.stepId).join(',')}]`
    : ''
  return `snapshot: recipe+${snapshot.files.length} engine files frozen; external scripts NOT frozen${commands}`
}

async function collectStep(step, context) {
  const { workspace, runDir } = context
  const source = await realExistingInside(workspace, step.from, `steps.${step.id}.from`)
  const sourceStat = await fs.stat(source.absolute)
  const found = []
  const addFile = (absolute, relative) => {
    const ext = path.extname(absolute).toLowerCase()
    if (step.extensions.length > 0 && !step.extensions.includes(ext)) return
    found.push({ absolute, relative })
  }
  if (sourceStat.isFile()) {
    addFile(source.absolute, source.relative)
  } else if (sourceStat.isDirectory()) {
    const workspaceReal = await fs.realpath(workspace)
    const walk = async (dir) => {
      const entries = await fs.readdir(dir, { withFileTypes: true })
      entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      for (const entry of entries) {
        // Collected materials are regular files only; symlinks are ignored.
        if (entry.isSymbolicLink()) continue
        const absolute = path.join(dir, entry.name)
        if (!isWithin(workspaceReal, absolute)) continue
        if (entry.isDirectory()) {
          if (!step.recursive) continue
          // Never ingest engine state, logs, locks, or promoted secrets when
          // a recipe collects from the workspace root.
          if (dir === workspaceReal && entry.name === '.generic-workflow') continue
          await walk(absolute)
        } else if (entry.isFile()) {
          addFile(absolute, toPosix(path.relative(workspaceReal, absolute)))
        }
      }
    }
    await walk(source.absolute)
  } else {
    throw new FlowError('COLLECT_INVALID_SOURCE', `steps.${step.id}.from is neither a regular file nor a directory`)
  }
  found.sort((a, b) => (a.relative < b.relative ? -1 : a.relative > b.relative ? 1 : 0))
  if (found.length === 0) throw new FlowError('COLLECT_EMPTY', `steps.${step.id} matched no files`)
  if (found.length > step.maxFiles) {
    throw new FlowError('COLLECT_LIMIT', `steps.${step.id} matched ${found.length} files, above maxFiles ${step.maxFiles}`)
  }
  let totalBytes = 0
  let totalLines = 0
  const pieces = []
  for (const file of found) {
    const stat = await fs.stat(file.absolute)
    if (stat.size > step.maxFileBytes) {
      throw new FlowError('COLLECT_LIMIT', `steps.${step.id}: ${file.relative} exceeds maxFileBytes ${step.maxFileBytes}`)
    }
    totalBytes += stat.size
    if (totalBytes > MAX_COLLECT_TOTAL_BYTES) {
      throw new FlowError('COLLECT_LIMIT', `steps.${step.id} input exceeds ${MAX_COLLECT_TOTAL_BYTES} bytes`)
    }
    const text = await fs.readFile(file.absolute, 'utf8')
    totalLines += countLines(text)
    pieces.push(`===== FILE: ${file.relative} =====\n${text}${text.endsWith('\n') ? '' : '\n'}\n`)
  }
  const output = pieces.join('')
  await writeRunText(runDir, step.to, output, `steps.${step.id}.to`)
  return {
    ok: true,
    outputRel: step.to,
    metrics: {
      files: found.length,
      bytesIn: totalBytes,
      linesIn: totalLines,
      bytesOut: utf8Bytes(output),
      linesOut: countLines(output),
    },
  }
}

async function writeStep(step, context) {
  const { runDir } = context
  const content = await renderTemplate(step.content, context)
  await writeRunText(runDir, step.to, content, `steps.${step.id}.to`)
  return {
    ok: true,
    outputRel: step.to,
    metrics: {
      bytesIn: utf8Bytes(step.content),
      linesIn: countLines(step.content),
      bytesOut: utf8Bytes(content),
      linesOut: countLines(content),
    },
  }
}

async function renderStep(step, context) {
  const { runDir, workflowDir } = context
  const template = await readWorkflowTemplate(workflowDir, step.template, `steps.${step.id}.template`)
  const output = await renderTemplate(template.text, context)
  await writeRunText(runDir, step.to, output, `steps.${step.id}.to`)
  return {
    ok: true,
    outputRel: step.to,
    metrics: {
      bytesIn: template.bytes,
      linesIn: countLines(template.text),
      bytesOut: utf8Bytes(output),
      linesOut: countLines(output),
    },
  }
}

/**
 * Spawn one trusted recipe command without a shell. Output capture is bounded
 * in memory; crossing that bound kills the command and fails the step rather
 * than silently truncating its captured result.
 */
function runProcess(executable, args, options) {
  const { cwd, env, timeoutMs, captureLimit, signal } = options
  return new Promise((resolve) => {
    const started = Date.now()
    let child = null
    let timer = null
    let finished = false
    let timedOut = false
    let aborted = Boolean(signal?.aborted)
    let overflow = false
    let spawnError = null
    let stdoutBytes = 0
    let stderrBytes = 0
    const outChunks = []
    const errChunks = []
    const onAbort = () => {
      aborted = true
      child?.kill('SIGKILL')
    }
    const cleanup = () => {
      if (timer) clearTimeout(timer)
      signal?.removeEventListener?.('abort', onAbort)
    }
    const finish = (code, exitSignal) => {
      if (finished) return
      finished = true
      cleanup()
      resolve({
        stdout: Buffer.concat(outChunks), stderr: Buffer.concat(errChunks),
        stdoutBytes, stderrBytes, code, exitSignal,
        durationMs: Date.now() - started, timedOut, aborted, overflow, spawnError,
      })
    }
    if (aborted) {
      finish(null, null)
      return
    }
    try {
      child = spawn(executable, args, { cwd, env, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (error) {
      spawnError = error
      finish(null, null)
      return
    }
    signal?.addEventListener?.('abort', onAbort, { once: true })
    timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGKILL')
    }, timeoutMs)
    child.stdout.on('data', (chunk) => {
      stdoutBytes += chunk.length
      if (stdoutBytes <= captureLimit) outChunks.push(chunk)
      else {
        overflow = true
        child.kill('SIGKILL')
      }
    })
    child.stderr.on('data', (chunk) => {
      stderrBytes += chunk.length
      if (stderrBytes <= captureLimit) errChunks.push(chunk)
      else {
        overflow = true
        child.kill('SIGKILL')
      }
    })
    child.on('error', (error) => {
      spawnError = error
      finish(null, null)
    })
    child.on('close', (code, exitSignal) => finish(code, exitSignal))
  })
}

function commandDisplay(executable, args, secrets) {
  const safe = redactText([executable, ...args].join(' '), secrets).replace(/\s+/g, ' ')
  const bounded = sliceUtf8(safe, 240)
  return safe.length === bounded.length ? bounded : `${bounded}...`
}

async function commandStep(step, context) {
  const { state, workflow, runDir, workspace, workflowDir, secrets, signal } = context
  const runtime = context.runtime ?? {}
  const templateContext = { state, workflow, workflowDir, runDir, workspace, inputs: state.inputs }
  const args = []
  for (const argument of step.args) args.push(await renderTemplate(argument, templateContext))
  const invocationArgs = [...step.command.slice(1), ...args]
  const cwdInfo = await realExistingInside(workspace, step.cwd, `steps.${step.id}.cwd`)
  const cwdStat = await fs.stat(cwdInfo.absolute)
  if (!cwdStat.isDirectory()) throw new FlowError('COMMAND_CWD_INVALID', `steps.${step.id}.cwd is not a directory`)
  const env = {
    ...process.env,
    GENERIC_WORKFLOW_RUN_ID: state.runId,
    GENERIC_WORKFLOW_NAME: workflow.name,
    GENERIC_WORKFLOW_RUN_DIR: runDir,
    GENERIC_WORKFLOW_WORKSPACE: workspace,
  }
  const invocationDisplay = commandDisplay(step.command[0], invocationArgs, secrets)
  const verdict = evaluateCommandPolicy(workflow, step, step.command[0], invocationArgs, runtime.pluginConfig?.commandPolicy ?? {})
  let approval = verdict.decision === 'allow' ? 'not-required' : verdict.decision
  if (verdict.decision === 'deny') {
    throw new FlowError('COMMAND_DENIED', `steps.${step.id}.policy denied "${invocationDisplay}" (${verdict.source}: ${verdict.reason}); remove or change the rule/step policy if this command is genuinely trusted`)
  }
  if (verdict.decision === 'ask') {
    const fingerprint = approvalFingerprint(cwdInfo.absolute, step.command[0], invocationArgs)
    const remembered = await isRememberedApproval({ workspace, sessionId: runtime.sessionId, fingerprint })
    if (remembered) {
      approval = 'approved-remembered'
    } else {
      if (typeof runtime.approve !== 'function') {
        throw new FlowError('COMMAND_APPROVAL_REQUIRED', `steps.${step.id} needs approval to run "${invocationDisplay}" (${verdict.source}: ${verdict.reason}) but no interactive approval channel is available; run it from the Generic Workflow CLI or an embedding that supplies approve(), or adjust the trusted recipe policy`)
      }
      let granted
      try {
        granted = await runtime.approve({ stepId: step.id, command: invocationDisplay, executable: redactText(step.command[0], secrets), args: invocationArgs.map((arg) => redactText(arg, secrets)), policySource: verdict.source, reason: verdict.reason })
      } catch (error) {
        throw new FlowError('COMMAND_APPROVAL_UNAVAILABLE', `steps.${step.id} approval prompt failed: ${redactText(error?.message ?? String(error), secrets)}`)
      }
      const accepted = granted === true || granted === 'once' || granted === 'always' || granted === 'remember' || granted?.approved === true
      if (!accepted) {
        throw new FlowError('COMMAND_APPROVAL_REJECTED', `steps.${step.id} was not approved for "${invocationDisplay}"; command was not started. Ask the user again with retry if needed`)
      }
      approval = 'approved-once'
      const wantsMemory = runtime.rememberApproved === true || granted === 'always' || granted === 'remember' || granted?.remember === true
      if (wantsMemory && !runtime.sessionId) {
        throw new FlowError('APPROVAL_MEMORY_UNAVAILABLE', `steps.${step.id} was approved once, but rememberApproved needs a stable sessionId; command was not started. Retry with a session or without rememberApproved`)
      }
      if (wantsMemory) {
        try {
          // Only the exact-invocation fingerprint is persisted, never argv text.
          if (await rememberApproval({ workspace, sessionId: runtime.sessionId, fingerprint })) approval = 'approved-remembered'
        } catch (error) {
          throw new FlowError('APPROVAL_MEMORY_FAILED', `steps.${step.id} was approved once, but its session approval could not be saved: ${redactText(error?.message ?? String(error), secrets)}; command was not started. Fix the approvals path or retry without rememberApproved`)
        }
      }
    }
  }
  const outcome = await runProcess(step.command[0], invocationArgs, {
    cwd: cwdInfo.absolute, env, timeoutMs: step.timeoutMs, captureLimit: MAX_CAPTURE_BYTES, signal,
  })
  const rawOut = outcome.stdout.toString('utf8')
  const rawErr = outcome.stderr.toString('utf8')
  const safeOut = redactText(rawOut, secrets)
  const safeErr = extraErrorText(outcome, secrets, rawErr, safeOut)
  const stdoutRel = `logs/${step.id}.stdout.log`
  const stderrRel = `logs/${step.id}.stderr.log`
  await writeRunText(runDir, stdoutRel, safeOut, 'command stdout log')
  await writeRunText(runDir, stderrRel, safeErr, 'command stderr log')
  let failure = null
  if (outcome.aborted) failure = new FlowError('ABORTED', `command in step ${step.id} was aborted`)
  else if (outcome.timedOut) failure = new FlowError('COMMAND_TIMEOUT', `command in step ${step.id} timed out after ${step.timeoutMs} ms`)
  else if (outcome.overflow) failure = new FlowError('OUTPUT_LIMIT', `command in step ${step.id} exceeded the ${MAX_CAPTURE_BYTES}-byte per-stream capture limit`)
  else if (outcome.spawnError) {
    failure = new FlowError('SPAWN_FAILED', `could not start command for step ${step.id}: ${redactText(outcome.spawnError.message, secrets)}`)
  } else if (outcome.code !== 0) {
    failure = new FlowError('COMMAND_FAILED', `command in step ${step.id} exited with code ${outcome.code}${outcome.exitSignal ? ` (signal ${outcome.exitSignal})` : ''}`)
  }
  const patch = {
    ok: failure === null,
    stdoutLog: stdoutRel,
    stderrLog: stderrRel,
    ...(failure ? { error: cleanError(failure, secrets) } : {}),
    metrics: {
      command: invocationDisplay,
      policyDecision: verdict.decision,
      policySource: verdict.source,
      approval,
      exitCode: outcome.code,
      durationMs: outcome.durationMs,
      stdoutBytes: outcome.stdoutBytes,
      stderrBytes: outcome.stderrBytes,
      stdoutLines: countLines(rawOut),
      stderrLines: countLines(rawErr),
      bytesIn: outcome.stdoutBytes + outcome.stderrBytes,
      linesIn: countLines(rawOut) + countLines(rawErr),
      bytesOut: 0,
      linesOut: 0,
    },
  }
  return patch
}

function extraErrorText(outcome, secrets, rawErr, safeOut) {
  if (outcome.spawnError) {
    return outcome.stderrBytes === 0 && rawErr.length === 0
      ? redactText(outcome.spawnError.message, secrets)
      : redactText(rawErr, secrets)
  }
  return redactText(rawErr, secrets)
}

function normalizeSubagentUsage(raw, childSessionId) {
  const base = { childSessionId: childSessionId ? String(childSessionId) : null }
  if (!raw || raw.reported !== true) {
    return {
      reported: false, status: 'unavailable', source: raw?.source ?? null,
      reason: redactText(raw?.reason ?? 'provider did not report child usage', []).slice(0, 300),
      totalTokens: null, ...base,
    }
  }
  const totals = raw.interval ?? raw.totals ?? raw
  const interval = {}
  for (const key of USAGE_KEYS) {
    const value = totals?.[key]
    if (!Number.isFinite(value) || value < 0) {
      return { reported: false, status: 'unavailable', source: raw.source ?? null, reason: `provider child usage is missing or invalid at ${key}`, totalTokens: null, ...base }
    }
    interval[key] = Math.trunc(value)
  }
  return {
    reported: true, status: 'measured', source: String(raw.source ?? 'subagent-provider').slice(0, 100),
    interval, totalTokens: usageTotal(interval), ...base,
  }
}

async function invokeSubagent(context, step, prompt, promptBytes, promptLines) {
  const { state, workflow, runDir, workspace, workflowDir, runtime, signal, secrets } = context
  const pluginConfig = runtime.pluginConfig ?? normalizePluginConfig(undefined)
  if (workflow.subagents === undefined) {
    throw new FlowError('SUBAGENT_CONFIG_REQUIRED', `steps.${step.id} is a subagent step but the recipe has no explicit subagents limits block`)
  }
  if (pluginConfig.subagents.enabled !== true) {
    throw new FlowError('SUBAGENTS_DISABLED', `steps.${step.id} needs bounded subagents, but they are disabled in plugin settings; enable "Bounded subagents" in Plugins → Generic Workflow first (default is off), then retry`)
  }
  if (typeof runtime.runSubagent !== 'function') {
    throw new FlowError('SUBAGENTS_UNAVAILABLE', `steps.${step.id} needs a native DSH subagent host callback; run generic_workflow from a DSH Host tool call (the standalone CLI has no native subagent provider) or inject runSubagent() when embedding the engine`)
  }
  state.subagents ??= { configured: true, mode: 'serial', startedCount: 0, results: {} }
  state.subagents.results ??= {}
  const effectiveCount = Math.min(workflow.subagents.maxCount, pluginConfig.subagents.maxCount)
  const effectiveConcurrency = Math.min(workflow.subagents.maxConcurrency, pluginConfig.subagents.maxConcurrency)
  // MVP executes subagent steps strictly serially, so one slot is used at a time.
  if (effectiveConcurrency < 1) throw new FlowError('SUBAGENT_LIMIT_REACHED', `subagent concurrency cap for ${workflow.name} is below 1`)
  if (state.subagents.startedCount >= effectiveCount) {
    throw new FlowError('SUBAGENT_LIMIT_REACHED', `steps.${step.id}: recipe/plugin maxCount=${effectiveCount} is exhausted (${state.subagents.startedCount} actual subagent invocation(s) already started, including failed attempts and retries); increase the trusted recipe/plugin maxCount or start a new run`)
  }
  const request = {
    runId: state.runId,
    workflow: workflow.name,
    stepId: step.id,
    prompt,
    outputSchema: step.outputSchema,
    maxBytes: step.maxBytes,
    timeoutMs: step.timeoutMs,
    cwd: workspace,
    promptBytes,
    promptLines,
    signal: null,
  }
  // Count and persist before invoking the provider: a crash after the child
  // was actually started must not hand out an extra unbounded invocation.
  state.subagents.startedCount += 1
  state.subagents.mode = 'serial'
  state.subagents.effectiveLimits = { maxCount: effectiveCount, maxConcurrency: effectiveConcurrency }
  await writeState(runDir, state)

  const controller = new AbortController()
  let timedOut = false
  let parentAborted = Boolean(signal?.aborted)
  const onParentAbort = () => {
    parentAborted = true
    controller.abort(signal?.reason ?? new Error('aborted'))
  }
  if (parentAborted) controller.abort(signal?.reason ?? new Error('aborted'))
  else signal?.addEventListener?.('abort', onParentAbort, { once: true })
  let timer
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true
      controller.abort(new Error('subagent timeout'))
      reject(new Error('subagent timeout'))
    }, step.timeoutMs)
  })
  let rawResult
  try {
    if (parentAborted) throw new FlowError('SUBAGENT_ABORTED', `subagent step ${step.id} was aborted before start`)
    const running = Promise.resolve().then(() => runtime.runSubagent({ ...request, signal: controller.signal }))
    // The provider may reject after a timeout won the race; consume it so it
    // cannot become an unhandled rejection. The timeout remains the reported cause.
    running.catch(() => {})
    rawResult = await Promise.race([running, timeoutPromise])
  } catch (error) {
    if (timedOut) throw new FlowError('SUBAGENT_TIMEOUT', `subagent step ${step.id} timed out after ${step.timeoutMs} ms; the child was asked to abort and can be retried while maxCount permits`)
    if (parentAborted || signal?.aborted) throw new FlowError('SUBAGENT_ABORTED', `subagent step ${step.id} was aborted`)
    if (error instanceof FlowError) throw error
    const code = typeof error?.code === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/.test(error.code) ? error.code : 'SUBAGENT_FAILED'
    const message = redactText(error?.message ?? String(error), secrets).slice(0, 500)
    throw new FlowError('SUBAGENT_FAILED', `subagent step ${step.id} failed (${code}): ${message}; the child transcript was not added to the workflow result — fix the cause and retry while maxCount permits`)
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener?.('abort', onParentAbort)
  }
  if (!rawResult || typeof rawResult !== 'object' || !Object.hasOwn(rawResult, 'structured')) {
    throw new FlowError('SUBAGENT_OUTPUT_INVALID', `subagent step ${step.id} returned no structured result; expected the native structured output matching outputSchema`)
  }
  let structured = rawResult.structured
  let canonical
  try {
    canonical = JSON.stringify(structured)
  } catch {
    canonical = undefined
  }
  if (typeof canonical !== 'string') throw new FlowError('SUBAGENT_OUTPUT_INVALID', `subagent step ${step.id} structured result is not lossless JSON`)
  const violations = validateStructuredValue(structured, step.outputSchema)
  if (violations.length > 0) {
    throw new FlowError('SUBAGENT_OUTPUT_INVALID', `subagent step ${step.id} structured result violates outputSchema: ${violations.slice(0, 8).join('; ')}${violations.length > 8 ? `; (+${violations.length - 8} more)` : ''}`)
  }
  const outputBytes = utf8Bytes(canonical)
  if (outputBytes > step.maxBytes) {
    throw new FlowError('SUBAGENT_OUTPUT_TOO_LARGE', `subagent step ${step.id} structured result is ${outputBytes} bytes, above maxBytes ${step.maxBytes}; ask for a shorter structured conclusion or raise the explicit limit`)
  }
  const outputRel = `subagent-${step.id}.json`
  await writeRunText(runDir, outputRel, canonical, `steps.${step.id} structured output`)
  const childSessionId = rawResult.childSessionId ? String(rawResult.childSessionId) : null
  const provider = rawResult.provider ? String(rawResult.provider).slice(0, 80) : null
  const subagentUsage = normalizeSubagentUsage(rawResult.usage, childSessionId)
  const metrics = {
    bytesIn: promptBytes,
    linesIn: promptLines,
    bytesOut: outputBytes,
    linesOut: 1,
    maxBytes: step.maxBytes,
    timeoutMs: step.timeoutMs,
    structuredBytes: outputBytes,
    provider,
    childSessionId,
    usageReported: subagentUsage.reported,
    ...(subagentUsage.reported ? { usageTotalTokens: subagentUsage.totalTokens } : { usageUnavailableReason: subagentUsage.reason }),
  }
  state.subagents.results[step.id] = { outputRel, bytes: outputBytes, childSessionId, provider, completedAt: now(), usage: subagentUsage }
  return { ok: true, outputRel, subagentUsage, childSessionId, metrics }
}

async function subagentStep(step, context) {
  const { state, workflow, runDir, workspace, workflowDir, secrets, runtime } = context
  // Validate availability and the explicit global enable before counting an
  // invocation or building context.
  const pluginConfig = runtime.pluginConfig ?? normalizePluginConfig(undefined)
  if (pluginConfig.subagents.enabled !== true) {
    return invokeSubagent(context, step, '', 0, 0) // throws the same actionable SUBAGENTS_DISABLED error
  }
  if (workflow.subagents === undefined || typeof runtime.runSubagent !== 'function') {
    return invokeSubagent(context, step, '', 0, 0)
  }
  const templateContext = { state, workflow, workflowDir, runDir, workspace, inputs: state.inputs }
  let full = await renderTemplate(step.task, templateContext)
  for (const relative of step.context) {
    const located = await realExistingInside(runDir, relative, `steps.${step.id}.context`)
    const stat = await fs.stat(located.absolute)
    if (!stat.isFile()) throw new FlowError('CONTEXT_INVALID', `steps.${step.id}.context entry ${relative} is not a file`)
    if (stat.size > MAX_CONTEXT_FILE_BYTES) throw new FlowError('CONTEXT_TOO_LARGE', `steps.${step.id}.context entry ${relative} exceeds ${MAX_CONTEXT_FILE_BYTES} bytes`)
    full += `\n\n--- context: ${relative} ---\n${await fs.readFile(located.absolute, 'utf8')}`
  }
  full = redactText(full, secrets)
  if (full.trim().length === 0) throw new FlowError('SUBAGENT_TASK_EMPTY', `subagent step ${step.id} rendered an empty task`)
  await writeRunText(runDir, `subagent-${step.id}.prompt.md`, full, 'subagent prompt')
  return invokeSubagent(context, step, full, utf8Bytes(full), countLines(full))
}

async function executeLocalStep(step, context) {
  switch (step.type) {
    case 'collect': return collectStep(step, context)
    case 'render': return renderStep(step, context)
    case 'write': return writeStep(step, context)
    case 'command': return commandStep(step, context)
    case 'subagent': return subagentStep(step, context)
    default: throw new FlowError('STEP_INVALID', `unsupported local step type ${step.type}`)
  }
}

async function buildAgentPrompt(step, context) {
  const { state, workflow, runDir, workspace, workflowDir, secrets } = context
  const templateContext = { state, workflow, workflowDir, runDir, workspace, inputs: state.inputs }
  let template
  if (step.prompt !== undefined) template = { text: step.prompt, bytes: utf8Bytes(step.prompt) }
  else template = await readWorkflowTemplate(workflowDir, step.promptFile, `steps.${step.id}.promptFile`)
  let full = await renderTemplate(template.text, templateContext)
  for (const relative of step.context) {
    const located = await realExistingInside(runDir, relative, `steps.${step.id}.context`)
    const stat = await fs.stat(located.absolute)
    if (!stat.isFile()) throw new FlowError('CONTEXT_INVALID', `steps.${step.id}.context entry ${relative} is not a file`)
    if (stat.size > MAX_CONTEXT_FILE_BYTES) {
      throw new FlowError('CONTEXT_TOO_LARGE', `steps.${step.id}.context entry ${relative} exceeds ${MAX_CONTEXT_FILE_BYTES} bytes`)
    }
    const text = await fs.readFile(located.absolute, 'utf8')
    full += `\n\n--- context: ${relative} ---\n${text}`
  }
  // A recipe should never route a secret into an agent prompt. Declared
  // secret values and recognizable credential shapes are redacted anyway.
  full = redactText(full, secrets)
  if (full.trim().length === 0) throw new FlowError('AGENT_PROMPT_EMPTY', `agent step ${step.id} rendered an empty prompt`)
  await writeRunText(runDir, 'agent-prompt.md', full, 'agent prompt')
  return {
    promptBytes: utf8Bytes(full),
    promptLines: countLines(full),
    templateBytes: template.bytes,
    promptPath: 'agent-prompt.md',
  }
}

const USAGE_KEYS = ['uncachedInputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens']

function normalizeUsageTotals(raw) {
  if (!raw || typeof raw !== 'object') return null
  const totals = {}
  let seen = 0
  for (const key of USAGE_KEYS) {
    const value = raw[key]
    if (value === undefined) { totals[key] = 0; continue }
    if (!Number.isFinite(value) || value < 0) return null
    totals[key] = Math.trunc(value)
    seen += 1
  }
  return seen > 0 ? totals : null
}

const usageTotal = (totals) => USAGE_KEYS.reduce((sum, key) => sum + Number(totals?.[key] ?? 0), 0)

async function captureUsageBaseline(state, runtime) {
  const usage = state.agent.usage ?? (state.agent.usage = {})
  const warnAt = Number.isInteger(runtime.pluginConfig?.usage?.budgetWarnTokens) ? runtime.pluginConfig.usage.budgetWarnTokens : null
  usage.budget = warnAt === null ? null : { warnAtTokens: warnAt, enforced: false }
  if (runtime.pluginConfig?.usage?.observe === false) {
    Object.assign(usage, { reported: false, status: 'unavailable', source: null, reason: 'usage observation is disabled in plugin settings', baseline: null, interval: null, totalTokens: null })
    return
  }
  if (typeof runtime.readUsage !== 'function') {
    Object.assign(usage, { reported: false, status: 'unavailable', source: usage.source ?? null, reason: 'no usage reader was supplied by the host', baseline: null, interval: null, totalTokens: null })
    return
  }
  try {
    const raw = await runtime.readUsage()
    const totals = normalizeUsageTotals(raw)
    if (!totals) {
      Object.assign(usage, { reported: false, status: 'unavailable', source: runtime.usageSource ?? 'host-usage-reader', reason: 'host returned no provider token totals', baseline: null, interval: null, totalTokens: null })
      return
    }
    Object.assign(usage, { reported: false, status: 'measuring', source: runtime.usageSource ?? 'host-usage-reader', baseline: { capturedAt: now(), totals }, interval: null, totalTokens: null, attribution: 'session provider-usage delta from agent pause to submit; other calls in the same session may be included' })
    delete usage.reason
  } catch (error) {
    Object.assign(usage, { reported: false, status: 'unavailable', source: runtime.usageSource ?? 'host-usage-reader', reason: `usage snapshot failed: ${error?.message ?? error}`, baseline: null, interval: null, totalTokens: null })
  }
}

async function finalizeAgentUsage(state, runtime) {
  const usage = state.agent.usage ?? (state.agent.usage = {})
  if (!usage.baseline) return
  if (typeof runtime.readUsage !== 'function') {
    Object.assign(usage, { reported: false, status: 'unavailable', reason: 'no usage reader was supplied at submit' })
    return
  }
  try {
    const totals = normalizeUsageTotals(await runtime.readUsage())
    if (!totals) {
      Object.assign(usage, { reported: false, status: 'unavailable', reason: 'host returned no provider token totals at submit', interval: null, totalTokens: null })
      return
    }
    const interval = {}
    for (const key of USAGE_KEYS) {
      const delta = totals[key] - Number(usage.baseline.totals[key] ?? 0)
      if (delta < 0) {
        Object.assign(usage, { reported: false, status: 'unavailable', reason: 'host usage totals moved backwards; interval not attributable', interval: null, totalTokens: null })
        return
      }
      interval[key] = delta
    }
    Object.assign(usage, { reported: true, status: 'measured', source: runtime.usageSource ?? 'host-usage-reader', interval, totalTokens: usageTotal(interval), measuredAt: now() })
    delete usage.reason
  } catch (error) {
    Object.assign(usage, { reported: false, status: 'unavailable', reason: `usage snapshot failed: ${error?.message ?? error}`, interval: null, totalTokens: null })
  }
}

export function agentUsageSummary(state) {
  const usage = state?.agent?.usage
  if (!usage || usage.status === 'not-measured') return 'agentUsage: unavailable (not measured)'
  if (usage.status === 'measuring') return 'agentUsage: measuring (baseline captured; reports after submit)'
  if (!usage.reported) return `agentUsage: unavailable (${oneLine(usage.reason ?? usage.status ?? 'not reported', 160)})`
  const u = usage.interval
  if (!u || !Number.isFinite(usage.totalTokens)) return 'agentUsage: unavailable (malformed reported usage)'
  const source = oneLine(usage.source ?? 'unknown-source', 80).replace(/\s+/g, '_') || 'unknown-source'
  const warnAt = usage.budget?.warnAtTokens
  const budgetNotice = Number.isInteger(warnAt) && usage.totalTokens > warnAt
    ? ` budgetNotice=above-warn-threshold(${warnAt})-not-enforced`
    : ''
  return `agentUsage: reported total=${usage.totalTokens} uncachedInput=${u.uncachedInputTokens} output=${u.outputTokens} cacheRead=${u.cacheReadTokens} cacheWrite=${u.cacheWriteTokens} source=${source} attribution=session-delta${budgetNotice}`
}

function completionOutputPolicy(workflow, pluginConfig) {
  if (workflow.outputs !== undefined) return { source: 'recipe', root: workflow.outputs.root, template: workflow.outputs.template, overwrite: workflow.outputs.overwrite }
  if (pluginConfig?.outputs?.enabled === true) return { source: 'plugin', root: pluginConfig.outputs.root, template: pluginConfig.outputs.template, overwrite: pluginConfig.outputs.overwrite }
  return { source: 'legacy-default', root: DEFAULT_OUTPUT_ROOT, template: DEFAULT_OUTPUT_TEMPLATE, overwrite: 'error' }
}

async function collectFinalFiles(state, workflow, runDir, completedAt) {
  const finalFiles = []
  for (const definition of workflow.steps) {
    if (definition.type !== 'render' && definition.type !== 'write') continue
    if (definition.final === false) continue
    const record = state.steps.find(step => step.id === definition.id)
    if (!record || record.status !== 'completed' || !record.outputRel) continue
    const located = await realExistingInside(runDir, record.outputRel, `final output ${definition.id}`)
    const stat = await fs.stat(located.absolute)
    if (!stat.isFile()) continue
    finalFiles.push({
      id: definition.id,
      type: definition.type,
      path: record.outputRel,
      bytes: stat.size,
      generatedAt: record.finishedAt ?? completedAt,
      runPath: `${RUNS_REL}/${state.runId}/${record.outputRel}`,
      workspacePath: `${RUNS_REL}/${state.runId}/${record.outputRel}`,
    })
  }
  if (finalFiles.length === 0 && state.agent?.submitted) {
    const located = await realExistingInside(runDir, 'agent-result.md', 'agent final result')
    const stat = await fs.stat(located.absolute)
    if (stat.isFile()) {
      finalFiles.push({
        id: state.agent.stepId,
        type: 'agent',
        path: 'agent-result.md',
        bytes: stat.size,
        generatedAt: state.agent.submittedAt ?? completedAt,
        runPath: `${RUNS_REL}/${state.runId}/agent-result.md`,
        workspacePath: `${RUNS_REL}/${state.runId}/agent-result.md`,
      })
    }
  }
  return finalFiles
}

/**
 * Record final deliverables and optionally publish redacted copies. A publish
 * error makes the run retryable as a whole outputs operation, while every
 * completed local/agent step stays completed.
 */
async function finalizeCompletionOutputs(state, workflow, runDir, workspace, pluginConfig, secrets) {
  const completedAt = state.completedAt ?? now()
  state.completedAt = completedAt
  const policy = completionOutputPolicy(workflow, pluginConfig)
  const finalFiles = await collectFinalFiles(state, workflow, runDir, completedAt)
  state.outputs = {
    finalFiles,
    policy: { ...policy, renderedDirectory: renderOutputTemplate(policy.template, { workflow: workflow.name, runId: state.runId, completedAt }) },
    published: { status: 'pending' },
  }
  try {
    const published = await publishFinalOutputs({ workspace, runDir, runId: state.runId, workflow: workflow.name, completedAt, finalFiles, policy, secrets })
    state.outputs.published = published
    const targetByPath = new Map(published.files.map(item => [item.path, item.targetPath]))
    for (const file of finalFiles) file.publishedPath = targetByPath.get(file.path) ?? file.runPath
    state.status = 'completed'
    state.error = null
    return true
  } catch (error) {
    const info = cleanError(error, secrets)
    state.outputs.published = { status: 'failed', completedAt, directory: null, files: [], error: info }
    state.status = 'failed'
    state.error = { ...info, stepId: 'outputs', retryable: true }
    return false
  }
}

async function advance(state, loaded, workflowDir, runDir, workspace, secrets, signal, runtime = {}) {
  const { workflow } = loaded
  const contextBase = { state, workflow, workflowDir, runDir, workspace, secrets, signal, runtime }
  while (state.pc < workflow.steps.length) {
    if (signal?.aborted) {
      const record = state.steps[state.pc]
      markStepFailed(state, record, { code: 'ABORTED', message: 'workflow was aborted before the next step started' })
      await writeState(runDir, state)
      return state
    }
    const index = state.pc
    const step = workflow.steps[index]
    const record = state.steps[index]
    record.attempts = (record.attempts ?? 0) + 1
    record.status = 'running'
    record.startedAt = now()
    delete record.finishedAt
    delete record.error
    state.status = 'running'
    state.error = null
    await writeState(runDir, state)

    if (step.type === 'agent') {
      if (!state.agent.submitted) {
        try {
          const metrics = await buildAgentPrompt(step, contextBase)
          record.metrics = { ...(record.metrics ?? {}), ...metrics }
          await captureUsageBaseline(state, runtime)
          record.status = 'awaiting_agent'
          delete record.finishedAt
          state.status = 'awaiting_agent'
          await writeState(runDir, state)
          return state
        } catch (error) {
          const info = cleanError(error, secrets)
          markStepFailed(state, record, info)
          await writeState(runDir, state)
          return state
        }
      }
      record.status = 'completed'
      record.finishedAt = now()
      state.pc = index + 1
      await writeState(runDir, state)
      continue
    }

    try {
      const patch = await executeLocalStep(step, contextBase)
      const { ok, error, ...fields } = patch
      Object.assign(record, fields)
      if (ok === false) {
        markStepFailed(state, record, error)
        await writeState(runDir, state)
        return state
      }
      if (record.outputRel) state.artifacts[record.id] = record.outputRel
      record.status = 'completed'
      record.finishedAt = now()
      state.pc = index + 1
      await writeState(runDir, state)
    } catch (error) {
      markStepFailed(state, record, cleanError(error, secrets))
      await writeState(runDir, state)
      return state
    }
  }
  state.status = 'completed'
  state.completedAt = now()
  await finalizeCompletionOutputs(state, workflow, runDir, workspace, runtime.pluginConfig ?? normalizePluginConfig(undefined), secrets)
  await writeState(runDir, state)
  return state
}

/** After a crash the lock may have been removed manually; never resume a
 * half-run step implicitly. Convert it to a retryable failure first. */
async function recoverInterrupted(state, runDir) {
  if (state.status !== 'running') return
  const record = state.steps.find((step) => step.status === 'running') ?? state.steps[state.pc]
  const info = { code: 'INTERRUPTED', message: 'the previous process stopped before this step completed; use retry after confirming no process is active' }
  if (record) markStepFailed(state, record, info)
  else {
    state.status = 'failed'
    state.error = { ...info, stepId: 'unknown' }
  }
  await writeState(runDir, state)
}

function previewText(fullText, maxBytes, fullAt) {
  return truncateUtf8(fullText, Math.max(0, maxBytes), { fullAt })
}

// Snapshot provenance is useful only when it does not crowd out the bounded body and
// its "full text at…" marker. At very small caps keep the actionable content first.
function headerWithSnapshot(state, baseHeader, maxBytes, reserveBytes = 192) {
  const withSnapshot = `${baseHeader}${executionSnapshotSummary(state)}\n`
  return utf8Bytes(withSnapshot) + reserveBytes <= maxBytes ? withSnapshot : baseHeader
}

async function formatAwaiting(state, runDir, workspace, maxBytes) {
  const step = state.steps.find((item) => item.type === 'agent')
  const relative = step?.metrics?.promptPath ?? 'agent-prompt.md'
  const full = await readRunText(runDir, relative, 'agent prompt')
  // The recipe's agent-step cap applies even when the caller allows a larger
  // tool result. Only the stricter of the two limits is surfaced to the model.
  const effectiveMax = Math.min(maxBytes, step?.maxBytes ?? maxBytes)
  const baseHeader = `status: awaiting_agent\nrunId: ${state.runId}\nnext: Complete the prompt below, then call generic_workflow with action "submit", this runId, and result.\n`
  const header = `${headerWithSnapshot(state, baseHeader, effectiveMax)}---\n`
  if (utf8Bytes(header) >= effectiveMax) {
    const compact = truncateUtf8(`${header}${full}`, effectiveMax, { fullAt: `${RUNS_REL}/${state.runId}/${relative}` })
    return { text: compact.text, truncated: true }
  }
  const budget = effectiveMax - utf8Bytes(header)
  const bounded = previewText(full, budget, `${RUNS_REL}/${state.runId}/${relative}`)
  return { text: header + bounded.text, truncated: bounded.truncated }
}

async function formatCompleted(state, runDir, workspace, maxBytes, note) {
  let outputRel = [...state.steps].reverse().find((step) => step.type !== 'agent' && step.outputRel)?.outputRel
  let full
  if (outputRel) {
    full = await readRunText(runDir, outputRel, 'final output')
  } else {
    outputRel = 'agent-result.md'
    full = await readRunText(runDir, outputRel, 'agent result')
  }
  full = redactText(full)
  const workspaceRelative = `${RUNS_REL}/${state.runId}/${outputRel}`
  let header = `status: completed\nrunId: ${state.runId}\nnext: none\noutput: ${workspaceRelative}\n`
  if (note) header += `note: ${note}\n`
  header = headerWithSnapshot(state, header, maxBytes)
  header += '---\n'
  const budget = maxBytes - utf8Bytes(header)
  if (budget <= 0) {
    const bounded = truncateUtf8(`${header}${full}`, maxBytes, { fullAt: workspaceRelative })
    return { text: bounded.text, truncated: true }
  }
  const bounded = previewText(full, budget, workspaceRelative)
  return { text: header + bounded.text, truncated: bounded.truncated }
}

async function formatFailed(state, runDir, workspace, maxBytes) {
  const info = state.error ?? { code: 'STEP_FAILED', message: 'the run failed without a recorded error', stepId: state.steps[state.pc]?.id ?? 'unknown' }
  const record = state.steps.find((step) => step.id === info.stepId)
  const safeMessage = redactText(String(info.message ?? 'step failed')).replace(/[\r\n]+/g, ' ').trim()
  const compactMessage = sliceUtf8(safeMessage, 320)
  const stateRelative = `${RUNS_REL}/${state.runId}/state.json`
  let header = `status: failed\nrunId: ${state.runId}\n${executionSnapshotSummary(state)}\nfailedStep: ${info.stepId ?? 'unknown'}\nerror: ${info.code}: ${compactMessage}\n`
  header += `next: Fix the cause, then call generic_workflow with action "retry" and this runId. Completed steps are kept.\n`
  const logPaths = []
  if (record?.stdoutLog) logPaths.push(`${RUNS_REL}/${state.runId}/${record.stdoutLog}`)
  if (record?.stderrLog) logPaths.push(`${RUNS_REL}/${state.runId}/${record.stderrLog}`)
  if (logPaths.length > 0) header += `logs: ${logPaths.join(' | ')}\n`
  header += '---\n'
  if (utf8Bytes(header) >= maxBytes) {
    const compact = truncateUtf8(`${header}`, maxBytes, { fullAt: stateRelative })
    return { text: compact.text, truncated: true }
  }
  let preview = ''
  let previewAt = stateRelative
  if (record?.stderrLog || record?.stdoutLog) {
    try {
      const errText = record.stderrLog ? await readRunText(runDir, record.stderrLog, 'stderr log') : ''
      const outText = record.stdoutLog ? await readRunText(runDir, record.stdoutLog, 'stdout log') : ''
      const chosen = errText.trim().length > 0 ? errText : outText
      if (chosen.trim().length > 0) {
        preview = `output preview (head):\n${chosen}`
        previewAt = `${RUNS_REL}/${state.runId}/${errText.trim().length > 0 ? record.stderrLog : record.stdoutLog}`
      }
    } catch { /* a failed step may not have produced logs */ }
  }
  if (!preview) return { text: header, truncated: false }
  const budget = maxBytes - utf8Bytes(header)
  const bounded = previewText(preview, budget, previewAt)
  let text = header + bounded.text
  let truncated = bounded.truncated
  if (utf8Bytes(text) > maxBytes) {
    const again = truncateUtf8(text, maxBytes, { fullAt: stateRelative })
    text = again.text
    truncated = true
  }
  return { text, truncated }
}

async function formatCurrent(state, runDir, workspace, maxBytes, note) {
  let result
  if (state.status === 'awaiting_agent') result = await formatAwaiting(state, runDir, workspace, maxBytes)
  else if (state.status === 'completed') result = await formatCompleted(state, runDir, workspace, maxBytes, note)
  else if (state.status === 'failed') result = await formatFailed(state, runDir, workspace, maxBytes)
  else throw new FlowError('STATE_CORRUPT', `run is in an unexpected state "${state.status}"`)
  if (utf8Bytes(result.text) > maxBytes) {
    const bounded = truncateUtf8(result.text, maxBytes, { fullAt: `${RUNS_REL}/${state.runId}/state.json` })
    result = { text: bounded.text, truncated: true }
  }
  return { runId: state.runId, status: state.status, text: result.text, truncated: Boolean(result.truncated) }
}

function recordUsage(state, action, result, note) {
  const bytes = utf8Bytes(result.text)
  state.usage.modelVisibleBytes += bytes
  state.usage.calls.push({ at: now(), action, bytes, truncated: Boolean(result.truncated), ...(note ? { note } : {}) })
}

async function finishCall(state, runDir, workspace, maxBytes, action, note) {
  let result = await formatCurrent(state, runDir, workspace, maxBytes, note)
  if (action === 'status') {
    const footer = `\n${agentUsageSummary(state)}`
    const footerBytes = utf8Bytes(footer)
    if (utf8Bytes(result.text) + footerBytes <= maxBytes) {
      result.text += footer
    } else if (footerBytes < maxBytes) {
      // Preserve the compact usage line even when the body itself needs a
      // truncation marker: reformat the body in the remaining byte budget.
      const base = await formatCurrent(state, runDir, workspace, maxBytes - footerBytes, note)
      result.text = base.text + footer
      result.truncated = true
    } else {
      result.text = truncateUtf8(`${result.text}${footer}`, maxBytes, { fullAt: `${RUNS_REL}/${state.runId}/state.json` }).text
      result.truncated = true
    }
  }
  recordUsage(state, action, result, note)
  await writeState(runDir, state)
  return result
}

function describeInput(name, spec) {
  const details = [spec.type]
  if (spec.required) details.push('required')
  else details.push('optional')
  if (Object.hasOwn(spec, 'default')) details.push(`default=${JSON.stringify(spec.default)}`)
  if (spec.secret) details.push('secret')
  return `- ${name} (${details.join(', ')})${spec.description ? `: ${spec.description}` : ''}`
}

export async function listWorkflows({ workspace: workspaceInput, maxBytes: maxBytesInput } = {}) {
  const maxBytes = normalizeMaxBytes(maxBytesInput)
  const workspace = await prepareWorkspace(workspaceInput)
  const catalog = await loadWorkflowCatalog(workspace)
  let text
  let truncated = false
  if (catalog.length === 0) {
    text = 'status: ok\nworkflows: none\nnext: Add a trusted recipe at .generic-workflow/workflows/<name>.json, then call generic_workflow with action "start".'
  } else {
    const lines = ['status: ok', 'workflows:']
    for (const workflow of catalog) {
      lines.push(`- ${workflow.name}${workflow.description ? `: ${workflow.description.replace(/[\r\n]+/g, ' ')}` : ''}`)
      for (const [name, spec] of Object.entries(workflow.inputs)) lines.push(`  ${describeInput(name, spec)}`)
    }
    lines.push('next: Call generic_workflow with action "start", a workflow name, and an inputs object.')
    const joined = lines.join('\n')
    const bounded = truncateUtf8(joined, maxBytes, { fullAt: '.generic-workflow/workflows' })
    text = bounded.text
    truncated = bounded.truncated
  }
  return { status: 'ok', text, truncated }
}

/** Start a run and execute local steps until the agent pauses, fails, or finishes. */
export async function startRun(options = {}) {
  const maxBytes = normalizeMaxBytes(options.maxBytes)
  const pluginConfig = normalizePluginConfig(options.pluginConfig)
  const workspace = await prepareWorkspace(options.workspace)
  const loaded = await readWorkflowFile(workspace, options.workflow)
  const { values, secrets } = resolveInputs(loaded.workflow.inputs, options.inputs)
  const { runId, runDir } = await newRunDir(workspace)
  const workflowText = `${JSON.stringify(loaded.workflow, null, 2)}\n`
  const frozenWorkflowDir = path.join(runDir, EXECUTION_INPUTS_DIR)
  await writeRunText(runDir, 'workflow.json', workflowText, 'workflow snapshot')
  const executionSnapshot = await freezeExecutionInputs(loaded, runDir, workflowText)
  const state = initialState(runId, loaded, values)
  state.executionSnapshot = executionSnapshot
  await writeState(runDir, state)
  return withRunLock(runDir, async () => {
    // A new run cannot have a prior lock holder; the lock still covers the
    // whole pipeline uniformly and protects against accidental concurrent calls.
    const fresh = await readState(runDir)
    await advance(fresh, loaded, frozenWorkflowDir, runDir, workspace, secrets, options.signal, { ...options, pluginConfig })
    return finishCall(fresh, runDir, workspace, maxBytes, 'start')
  })
}

/** Submit the model's answer to the paused agent step and continue locally. */
export async function submitRun(options = {}) {
  const maxBytes = normalizeMaxBytes(options.maxBytes)
  const pluginConfig = normalizePluginConfig(options.pluginConfig)
  const workspace = await prepareWorkspace(options.workspace)
  if (typeof options.result !== 'string' || options.result.trim().length === 0) {
    throw new FlowError('RESULT_REQUIRED', 'result must be a non-empty string containing the answer to the agent prompt')
  }
  if (utf8Bytes(options.result) > MAX_RESULT_BYTES) {
    throw new FlowError('RESULT_TOO_LARGE', `result exceeds ${MAX_RESULT_BYTES} bytes`)
  }
  const runDir = await existingRunDir(workspace, options.runId)
  return withRunLock(runDir, async () => {
    const state = await readState(runDir)
    await recoverInterrupted(state, runDir)
    if (state.status === 'completed') {
      return finishCall(state, runDir, workspace, maxBytes, 'submit', 'result ignored because the run was already completed')
    }
    if (state.status === 'failed') {
      return finishCall(state, runDir, workspace, maxBytes, 'submit', 'submit not accepted while failed; use retry')
    }
    if (state.status !== 'awaiting_agent') {
      throw new FlowError('RUN_STATE_INVALID', `run ${state.runId} is not awaiting an agent result`)
    }
    const snapshot = await readRunText(runDir, 'workflow.json', 'workflow snapshot')
    let parsed
    try {
      parsed = JSON.parse(snapshot)
    } catch {
      throw new FlowError('STATE_CORRUPT', 'workflow snapshot is not valid JSON')
    }
    const workflow = normalizeWorkflow(parsed, { expectedName: state.workflow })
    const secrets = secretsFor(workflow, state)
    // Verify frozen inputs before writing the submitted answer or moving durable state.
    const workflowDir = (await verifiedFrozenWorkflowDir(state, runDir)) ?? path.join(workspace, '.generic-workflow', 'workflows')
    await writeRunText(runDir, 'agent-result.md', options.result, 'agent result')
    state.agent.submitted = true
    state.agent.submittedAt = now()
    state.agent.answerBytes = utf8Bytes(options.result)
    state.agent.answerLines = countLines(options.result)
    state.artifacts[state.agent.stepId] = 'agent-result.md'
    // Finalize the observed interval before the durable submitted/running
    // transition. If the process dies after this write, a later retry never
    // has to guess usage or leave the run stuck in "measuring".
    await finalizeAgentUsage(state, options)
    state.status = 'running'
    await writeState(runDir, state)
    // Resume uses the verified template/prompt snapshot computed above. Legacy runs
    // without a manifest keep the historical workspace-relative behavior.
    await advance(state, { workflow, sha256: state.workflowSha256 }, workflowDir, runDir, workspace, secrets, options.signal, { ...options, pluginConfig })
    return finishCall(state, runDir, workspace, maxBytes, 'submit')
  })
}

/** Read a run and, when paused, reissue only its bounded current prompt. */
export async function getRunStatus(options = {}) {
  const maxBytes = normalizeMaxBytes(options.maxBytes)
  const workspace = await prepareWorkspace(options.workspace)
  const runDir = await existingRunDir(workspace, options.runId)
  return withRunLock(runDir, async () => {
    const state = await readState(runDir)
    await recoverInterrupted(state, runDir)
    return finishCall(state, runDir, workspace, maxBytes, 'status')
  })
}

/** Retry only the failed step; previously completed local steps stay completed. */
export async function retryRun(options = {}) {
  const maxBytes = normalizeMaxBytes(options.maxBytes)
  const pluginConfig = normalizePluginConfig(options.pluginConfig)
  const workspace = await prepareWorkspace(options.workspace)
  const runDir = await existingRunDir(workspace, options.runId)
  return withRunLock(runDir, async () => {
    const state = await readState(runDir)
    await recoverInterrupted(state, runDir)
    if (state.status !== 'failed') {
      return finishCall(state, runDir, workspace, maxBytes, 'retry', 'retry ignored because the run is not failed')
    }
    const failedIndex = state.steps.findIndex((step) => step.status === 'failed')
    const publishOnly = failedIndex < 0 && state.error?.stepId === 'outputs' && state.steps.every(step => step.status === 'completed')
    if (failedIndex < 0 && !publishOnly) throw new FlowError('STATE_CORRUPT', 'failed run has no failed step to retry')
    const snapshot = await readRunText(runDir, 'workflow.json', 'workflow snapshot')
    let parsed
    try {
      parsed = JSON.parse(snapshot)
    } catch {
      throw new FlowError('STATE_CORRUPT', 'workflow snapshot is not valid JSON')
    }
    const workflow = normalizeWorkflow(parsed, { expectedName: state.workflow })
    const secrets = secretsFor(workflow, state)
    const workflowDir = (await verifiedFrozenWorkflowDir(state, runDir)) ?? path.join(workspace, '.generic-workflow', 'workflows')
    if (publishOnly) {
      state.status = 'running'
      state.error = null
      await writeState(runDir, state)
      await finalizeCompletionOutputs(state, workflow, runDir, workspace, pluginConfig, secrets)
      await writeState(runDir, state)
      return finishCall(state, runDir, workspace, maxBytes, 'retry')
    }
    const record = state.steps[failedIndex]
    record.status = 'pending'
    delete record.error
    delete record.finishedAt
    state.pc = failedIndex
    state.error = null
    state.status = 'running'
    delete state.completedAt
    await writeState(runDir, state)
    if (state.agent.submitted && state.agent.usage?.status === 'measuring') await finalizeAgentUsage(state, options)
    await advance(state, { workflow, sha256: state.workflowSha256 }, workflowDir, runDir, workspace, secrets, options.signal, { ...options, pluginConfig })
    return finishCall(state, runDir, workspace, maxBytes, 'retry')
  })
}

/** Test/benchmark helper: read durable state without taking the run lock. */
export async function inspectRun(workspaceInput, runId) {
  const workspace = await prepareWorkspace(workspaceInput)
  const runDir = await existingRunDir(workspace, runId)
  return readState(runDir)
}

/** Static recipe check. Never executes a command or creates a run. */
export async function lintWorkflow({ workspace: workspaceInput, workflow: name, maxBytes: maxBytesInput, pluginConfig: pluginConfigInput } = {}) {
  const maxBytes = normalizeMaxBytes(maxBytesInput)
  const pluginConfig = normalizePluginConfig(pluginConfigInput)
  const workspace = await prepareWorkspace(workspaceInput)
  const errors = []
  const warnings = []
  let loaded
  try {
    loaded = await readWorkflowFile(workspace, name)
  } catch (error) {
    const text = `status: error\nworkflow: ${String(name ?? '')}\nerrors:\n- ${error instanceof FlowError ? `${error.code}: ` : ''}${error?.message ?? error}\nnext: Fix the recipe JSON, then run action "lint" again.`
    return { status: 'error', text: truncateUtf8(text, maxBytes, { fullAt: '.generic-workflow/workflows' }).text, truncated: utf8Bytes(text) > maxBytes, errors: [{ code: error?.code ?? 'LINT_FAILED', message: error?.message ?? String(error) }], warnings }
  }
  const { workflow, workflowDir } = loaded
  const produced = new Set()
  for (const step of workflow.steps) {
    if (step.type === 'agent' || step.type === 'subagent') {
      for (const relative of step.context) {
        if (produced.has(relative)) continue
        // A command can still create this file at runtime; lint cannot know its side effects.
        warnings.push(`steps.${step.id}.context: "${relative}" is not declared as an earlier collect/render/write output; it must exist at runtime (for example produced by a command) or the run will stop before the agent step`)
      }
    }
    if (step.type === 'command') {
      // Match the runtime shape (argv excludes the executable). Templated args
      // are checked as written; if they contain placeholders the rendered
      // invocation can still produce a different decision at runtime.
      const rawArgs = [...step.command.slice(1), ...step.args]
      const verdict = evaluateCommandPolicy(workflow, step, step.command[0], rawArgs)
      const dynamicArgs = step.args.some((argument) => argument.includes('{{'))
      const caveat = dynamicArgs ? ' Template arguments may change this decision after rendering; lint cannot evaluate inputs.' : ''
      if (verdict.decision === 'ask') warnings.push(`steps.${step.id}.policy: command may require interactive approval (${verdict.source}); non-interactive callers fail closed with COMMAND_APPROVAL_REQUIRED.${caveat}`)
      if (verdict.decision === 'deny') warnings.push(`steps.${step.id}.policy: command is statically denied by ${verdict.source}; the run will fail before spawning it.${caveat}`)
    }
    const templateRef = step.type === 'render' ? ['template', step.template] : step.type === 'agent' && step.promptFile ? ['promptFile', step.promptFile] : null
    if (templateRef) {
      const [field, relative] = templateRef
      try {
        const located = await realExistingInside(workflowDir, relative, `steps.${step.id}.${field}`)
        const stat = await fs.stat(located.absolute)
        if (!stat.isFile()) errors.push(`steps.${step.id}.${field}: "${relative}" is not a regular file`)
        else if (stat.size > MAX_TEMPLATE_BYTES) errors.push(`steps.${step.id}.${field}: "${relative}" exceeds ${MAX_TEMPLATE_BYTES} bytes`)
      } catch (error) {
        errors.push(`steps.${step.id}.${field}: ${error?.code === 'PATH_NOT_FOUND' ? `file "${relative}" does not exist relative to the recipe directory` : (error?.message ?? String(error))}`)
      }
    }
    if (step.outputRel ?? step.to) produced.add(step.outputRel ?? step.to)
  }
  if (workflow.subagents !== undefined) {
    if (!pluginConfig.subagents.enabled) {
      warnings.push('pluginSettings.subagents.enabled: bounded subagents are disabled in plugin settings (the default). The recipe is structurally valid, but start will fail with SUBAGENTS_DISABLED until enabled in Plugins → Generic Workflow.')
    } else {
      const effectiveCount = Math.min(workflow.subagents.maxCount, pluginConfig.subagents.maxCount)
      const effectiveConcurrency = Math.min(workflow.subagents.maxConcurrency, pluginConfig.subagents.maxConcurrency)
      warnings.push(`pluginSettings.subagents: effective limits maxCount=${effectiveCount} (${workflow.subagents.maxCount} recipe, ${pluginConfig.subagents.maxCount} plugin) and maxConcurrency=${effectiveConcurrency}; MVP executes subagent steps serially (one active at a time), and maxCount counts actual attempts including retries.`)
    }
  }
  const agentSteps = workflow.steps.filter((step) => step.type === 'agent')
  const lines = [`status: ${errors.length ? 'error' : 'ok'}`, `workflow: ${workflow.name}`, `steps: ${workflow.steps.length}`, `agentSteps: ${agentSteps.length}`, `commandPolicyDefault: ${workflow.commandPolicy.default}`]
  if (errors.length) lines.push('errors:', ...errors.map((item) => `- ${item}`))
  if (warnings.length) lines.push('warnings:', ...warnings.map((item) => `- ${item}`))
  lines.push(errors.length ? 'next: Fix the fields above, then run action "lint" again.' : 'next: Static checks passed. Call action "start" to execute; runtime checks (inputs, files produced by commands, approvals) still apply.')
  const joined = lines.join('\n')
  const bounded = truncateUtf8(joined, maxBytes, { fullAt: '.generic-workflow/workflows' })
  return { status: errors.length ? 'error' : 'ok', text: bounded.text, truncated: bounded.truncated, errors, warnings }
}

function oneLine(value, limit = 180) {
  const flat = String(value).replace(/\s+/g, ' ').trim()
  return flat.length > limit ? `${flat.slice(0, limit)}…` : flat
}

function stepTiming(record, metrics, nowMs) {
  if (Number.isFinite(metrics.durationMs)) return `durationMs=${metrics.durationMs}`
  const started = Date.parse(record.startedAt ?? '')
  if (!Number.isFinite(started)) return null
  const finished = Date.parse(record.finishedAt ?? '')
  if (Number.isFinite(finished)) return `durationMs=${Math.max(0, finished - started)}`
  if (record.status === 'running' || record.status === 'awaiting_agent') return `elapsedMs=${Math.max(0, nowMs - started)}`
  return null
}

/** Bounded human/model-readable execution trace for the `inspect` action. */
export async function inspectRunTrace({ workspace: workspaceInput, runId, maxBytes: maxBytesInput } = {}) {
  const maxBytes = normalizeMaxBytes(maxBytesInput)
  const workspace = await prepareWorkspace(workspaceInput)
  const runDir = await existingRunDir(workspace, runId)
  const state = await readState(runDir)
  let secrets = []
  try {
    // The snapshot is local engine data. Only use it to identify declared
    // secret inputs so previews cannot echo them back to the model.
    const snapshot = normalizeWorkflow(JSON.parse(await readRunText(runDir, 'workflow.json', 'workflow snapshot')), { expectedName: state.workflow })
    secrets = secretsFor(snapshot, state)
  } catch { /* previews are still redacted for recognizable credential shapes */ }
  const nowMs = Date.now()
  const lines = [`status: ok`, `runStatus: ${state.status}`, `runId: ${state.runId}`, `workflow: ${state.workflow}`, `createdAt: ${state.createdAt}`, `updatedAt: ${state.updatedAt}`, agentUsageSummary(state), executionSnapshotSummary(state), 'steps:']
  for (let index = 0; index < state.steps.length; index++) {
    const record = state.steps[index]
    const m = record.metrics ?? {}
    const bits = [`${index + 1}. ${record.id}`, `[${record.type}]`, record.status, `attempts=${record.attempts ?? 0}`, `startedAt=${record.startedAt ?? '-'}`, `finishedAt=${record.finishedAt ?? '-'}`]
    const timing = stepTiming(record, m, nowMs)
    if (timing) bits.push(timing)
    if (record.type === 'command') bits.push(`exitCode=${m.exitCode ?? '-'}`, `stdoutBytes=${m.stdoutBytes ?? 0}`, `stderrBytes=${m.stderrBytes ?? 0}`, `policy=${m.approval ?? m.policyDecision ?? '-'}`)
    if (record.type === 'subagent') {
      bits.push(`provider=${m.provider ?? '-'}`, `structuredBytes=${m.structuredBytes ?? 0}`, `maxBytes=${m.maxBytes ?? '-'}`)
      if (m.usageReported) bits.push(`usageTotalTokens=${m.usageTotalTokens}`)
      else if (record.status === 'completed') bits.push(`usage=unavailable`)
    }
    if (m.bytesOut !== undefined) bits.push(`bytesOut=${m.bytesOut}`)
    lines.push(bits.join(' '))
    if (record.error) lines.push(`   error: ${record.error.code}: ${oneLine(record.error.message ?? '', 240)}`)
    const previews = []
    if (record.type === 'command') {
      for (const [name, logRel, byteCount] of [['stdout', record.stdoutLog, m.stdoutBytes], ['stderr', record.stderrLog, m.stderrBytes]]) {
        if (!logRel || !(Number(byteCount) > 0)) continue
        try {
          const raw = redactText(await readRunText(runDir, logRel, `${name} preview`), secrets)
          const flat = oneLine(raw, 180)
          if (flat) previews.push(`   ${name}Preview(${logRel}): ${flat}`)
        } catch { /* logs may be absent on an old or externally modified state */ }
      }
    } else {
      let previewRel = record.outputRel
      if (!previewRel && record.type === 'agent') {
        if (record.status === 'awaiting_agent') previewRel = m.promptPath ?? 'agent-prompt.md'
        else if (record.status === 'completed' || state.agent?.submitted) previewRel = 'agent-result.md'
      }
      if (previewRel) {
        try {
          const raw = redactText(await readRunText(runDir, previewRel, 'step preview'), secrets)
          const flat = oneLine(raw)
          if (flat) previews.push(`   outputPreview(${previewRel}): ${flat}`)
        } catch { /* pending or failed-before-output steps have no preview */ }
      }
    }
    lines.push(...previews)
  }
  if (state.error) lines.push(`failure: step=${state.error.stepId ?? 'unknown'} code=${state.error.code ?? 'UNKNOWN'} message=${oneLine(state.error.message ?? '', 240)}`)
  lines.push('next: Full logs stay under the run directory; previews above are truncated. Use action "status" to resume a paused agent step or "retry" after a failure.')
  const joined = lines.join('\n')
  const bounded = truncateUtf8(joined, maxBytes, { fullAt: `${RUNS_REL}/${state.runId}/state.json` })
  return { status: 'ok', text: bounded.text, truncated: bounded.truncated }
}

async function workflowSnapshotFor(runDir, state) {
  let parsed
  try {
    parsed = JSON.parse(await readRunText(runDir, 'workflow.json', 'workflow snapshot'))
  } catch (error) {
    if (error instanceof FlowError) throw error
    throw new FlowError('STATE_CORRUPT', 'workflow snapshot is not valid JSON')
  }
  return normalizeWorkflow(parsed, { expectedName: state.workflow })
}

async function outputsForCompletedState(state, workflow, runDir, workspace) {
  const runRelative = `${RUNS_REL}/${state.runId}`
  const completedAt = state.completedAt ?? state.updatedAt
  if (!state.outputs || !Array.isArray(state.outputs.finalFiles)) {
    // v0.2/v0.3-before-outputs durable state: derive the same final-file view
    // that completion preview used, without modifying old state.
    const finalFiles = await collectFinalFiles(state, workflow, runDir, completedAt)
    return {
      finalFiles: finalFiles.map(file => ({ ...file, publishedPath: file.runPath })),
      policy: { source: 'legacy-default', root: DEFAULT_OUTPUT_ROOT, template: DEFAULT_OUTPUT_TEMPLATE, overwrite: 'error', renderedDirectory: state.runId },
      published: { status: 'same-as-run', directory: runRelative, completedAt, overwrite: 'error', files: finalFiles.map(file => ({ path: file.path, bytes: file.bytes, targetPath: file.runPath, originalBytes: file.bytes, redacted: false })) },
    }
  }
  const outputs = state.outputs
  const files = []
  for (const file of outputs.finalFiles ?? []) {
    let exists = false
    try {
      const located = await realExistingInside(runDir, file.path, `final output ${file.path}`)
      exists = (await fs.stat(located.absolute)).isFile()
    } catch { exists = false }
    let publishedExists = false
    const publishedPath = file.publishedPath ?? file.runPath
    if (outputs.published?.status === 'published') {
      try {
        const located = await realExistingInside(workspace, publishedPath, `published output ${file.path}`)
        publishedExists = (await fs.stat(located.absolute)).isFile()
      } catch { publishedExists = false }
    } else if (outputs.published?.status === 'same-as-run') {
      publishedExists = exists
    }
    files.push({ ...file, publishedPath, exists, publishedExists })
  }
  return { ...outputs, finalFiles: files }
}

async function completedOutputRecord(workspace, runDir, state) {
  if (state.status !== 'completed') throw new FlowError('RUN_NOT_COMPLETED', `run ${state.runId} is not completed (status=${state.status}); outputs are available after completion`)
  const workflow = await workflowSnapshotFor(runDir, state)
  const outputs = await outputsForCompletedState(state, workflow, runDir, workspace)
  return { runId: state.runId, workflow: state.workflow, status: state.status, completedAt: state.completedAt ?? null, updatedAt: state.updatedAt, outputs }
}

/** Internal/API read face: recent completed runs with final-file metadata and publish status. */
export async function listCompletedOutputRecords({ workspace: workspaceInput, limit = 8 } = {}) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 20) throw new FlowError('INVALID_LIMIT', 'limit must be an integer from 1 to 20')
  const workspace = await prepareWorkspace(workspaceInput)
  let located
  try {
    located = await realExistingInside(workspace, RUNS_REL, 'runs directory')
  } catch (error) {
    if (error instanceof FlowError && error.code === 'PATH_NOT_FOUND') return []
    throw error
  }
  const entries = await fs.readdir(located.absolute, { withFileTypes: true })
  const records = []
  for (const entry of entries) {
    if (!entry.isDirectory() || !RUN_ID.test(entry.name)) continue
    const runDir = path.join(located.absolute, entry.name)
    let state
    try { state = await readState(runDir) } catch { continue }
    if (state.status !== 'completed' || state.workflow === undefined) continue
    try { records.push(await completedOutputRecord(workspace, runDir, state)) } catch { /* skip corrupt/foreign incomplete entries in the list */ }
  }
  records.sort((a, b) => String(b.completedAt ?? '').localeCompare(String(a.completedAt ?? '')) || b.runId.localeCompare(a.runId))
  return records.slice(0, limit)
}

/** Internal/API read face: metadata and final files of one completed run. */
export async function getCompletedOutputRecord({ workspace: workspaceInput, runId } = {}) {
  const workspace = await prepareWorkspace(workspaceInput)
  const runDir = await existingRunDir(workspace, runId)
  const state = await readState(runDir)
  return completedOutputRecord(workspace, runDir, state)
}

/**
 * Read one explicitly listed final file from a completed run. There is no
 * arbitrary workspace file parameter: only paths in that run's finalFiles can
 * be opened, always through realpath containment under its run directory.
 */
export async function readCompletedOutput({ workspace: workspaceInput, runId, file, maxBytes: maxBytesInput } = {}) {
  const maxBytes = normalizeMaxBytes(maxBytesInput, 8192)
  const workspace = await prepareWorkspace(workspaceInput)
  const runDir = await existingRunDir(workspace, runId)
  const state = await readState(runDir)
  const record = await completedOutputRecord(workspace, runDir, state)
  if (typeof file !== 'string' || file.length === 0) throw new FlowError('OUTPUT_FILE_REQUIRED', 'file must name one of the final files listed by outputs')
  const meta = record.outputs.finalFiles.find(item => item.path === file)
  const publishedRequest = file.startsWith('published:')
  const publishedKey = publishedRequest ? file.slice('published:'.length) : null
  const publishedMeta = publishedRequest ? record.outputs.published.files?.find(item => item.path === publishedKey) : null
  if (publishedRequest && !publishedMeta) {
    throw new FlowError('OUTPUT_NOT_FOUND', `"${file}" is not a published output of run ${runId}; publishStatus=${record.outputs.published.status}`)
  }
  if (!publishedRequest && !meta) throw new FlowError('OUTPUT_NOT_FOUND', `"${file}" is not a listed final output of run ${runId}; use action outputs with this runId to see final files`)
  const workspaceRelativeSource = publishedRequest ? publishedMeta.targetPath : meta.runPath
  let source
  try {
    source = publishedRequest
      ? await realExistingInside(workspace, workspaceRelativeSource, `published output ${publishedKey}`)
      : await realExistingInside(runDir, meta.path, `final output ${meta.path}`)
  } catch (error) {
    if (error instanceof FlowError && ['PATH_NOT_FOUND', 'PATH_ESCAPE'].includes(error.code)) {
      throw new FlowError(error.code === 'PATH_ESCAPE' ? 'PATH_ESCAPE' : 'OUTPUT_FILE_MISSING', `final output "${file}" is no longer available at ${workspaceRelativeSource}`)
    }
    throw error
  }
  if (!publishedRequest && meta.exists === false) throw new FlowError('OUTPUT_FILE_MISSING', `final output "${file}" no longer exists at ${meta.runPath}`)
  const stat = await fs.stat(source.absolute)
  if (!stat.isFile()) throw new FlowError('OUTPUT_FILE_MISSING', `final output "${file}" is not a regular file`)
  const workflow = await workflowSnapshotFor(runDir, state)
  const secrets = secretsFor(workflow, state)
  const raw = await fs.readFile(source.absolute, 'utf8')
  const safe = redactText(raw, secrets)
  const fullAt = workspaceRelativeSource
  const publishedDisplay = publishedRequest ? workspaceRelativeSource : (meta.publishedPath ?? meta.runPath)
  const boundedPreview = truncateUtf8(safe, maxBytes, { fullAt })
  const originalPath = publishedRequest ? publishedMeta.path : meta.path
  const header = [
    'status: ok',
    `runId: ${runId}`,
    `workflow: ${record.workflow}`,
    `runStatus: completed`,
    `completedAt: ${record.completedAt}`,
    `file: ${publishedRequest ? `published:${originalPath}` : meta.path}`,
    ...(publishedRequest ? [`originalFile: ${originalPath}`] : []),
    `generatedAt: ${publishedRequest ? record.outputs.published.completedAt : meta.generatedAt}`,
    `sizeBytes: ${stat.size}`,
    `publishedStatus: ${record.outputs.published.status}`,
    `publishedPath: ${publishedDisplay}`,
    '---',
    '',
  ].join('\n')
  return {
    ok: true, runId, workflow: record.workflow, runStatus: 'completed', completedAt: record.completedAt,
    file: publishedRequest ? `published:${originalPath}` : meta.path, originalFile: originalPath,
    generatedAt: publishedRequest ? record.outputs.published.completedAt : meta.generatedAt, sizeBytes: stat.size,
    runPath: publishedRequest ? workspaceRelativeSource : meta.runPath, publishedPath: publishedDisplay,
    publishedStatus: record.outputs.published.status, fullAt,
    preview: boundedPreview.text, truncated: boundedPreview.truncated, previewTotalBytes: utf8Bytes(safe), header,
  }
}

function formatOutputRecord(record, maxBytes) {
  const outputs = record.outputs
  const lines = [
    'status: ok',
    `runId: ${record.runId}`,
    `workflow: ${record.workflow}`,
    `runStatus: ${record.status}`,
    `completedAt: ${record.completedAt}`,
    `publishStatus: ${outputs.published.status}`,
    `publishSource: ${outputs.policy?.source ?? 'unknown'}`,
  ]
  if (outputs.published.directory) lines.push(`publishedDirectory: ${outputs.published.directory}`)
  if (outputs.published.message) lines.push(`publishNote: ${outputs.published.message}`)
  lines.push(`outputs: ${outputs.finalFiles.length}`)
  for (const file of outputs.finalFiles) {
    lines.push(`- ${file.path} | ${file.bytes} bytes | generatedAt=${file.generatedAt} | exists=${file.exists !== false}`)
    lines.push(`  runPath: ${file.runPath}`)
    lines.push(`  publishedPath: ${file.publishedPath ?? file.runPath}`)
  }
  lines.push('next: call outputs with this runId and file="<path>" or "published:<path>" for a bounded preview; published copies are redacted.')
  const bounded = truncateUtf8(lines.join('\n'), maxBytes, { fullAt: `${RUNS_REL}/${record.runId}/state.json` })
  return { text: bounded.text, truncated: bounded.truncated }
}

/** Tool formatting for outputs list / one run summary. */
export async function formatOutputsList({ workspace, runId, limit = 8, maxBytes: maxBytesInput } = {}) {
  const maxBytes = normalizeMaxBytes(maxBytesInput)
  if (runId !== undefined) {
    const record = await getCompletedOutputRecord({ workspace, runId })
    return { status: 'ok', text: formatOutputRecord(record, maxBytes).text }
  }
  const records = await listCompletedOutputRecords({ workspace, limit })
  if (records.length === 0) {
    const empty = 'status: ok\ncompletedRuns: none\nNo completed workflow outputs exist in this workspace yet. Finish a run with submit, then refresh outputs.'
    const bounded = truncateUtf8(empty, maxBytes)
    return { status: 'ok', text: bounded.text }
  }
  const blocks = [`status: ok`, `completedRuns: ${records.length}`, ...records.map(record => formatOutputRecord(record, maxBytes).text.replace(/^status: ok\n/, '').replace(/\nnext: .*$/s, ''))]
  blocks.push('next: call outputs with runId (and optional file="<run-relative path>") for metadata or a bounded preview.')
  const bounded = truncateUtf8(blocks.join('\n\n'), maxBytes, { fullAt: RUNS_REL })
  return { status: 'ok', text: bounded.text, truncated: bounded.truncated }
}

/** Tool formatting for one completed-file preview. */
export async function formatOutputPreview(options = {}) {
  const maxBytes = normalizeMaxBytes(options.maxBytes)
  const output = await readCompletedOutput({ ...options, maxBytes })
  // Keep essential metadata visible even at the 256-byte tool cap: use the
  // detailed header when it leaves useful preview room, otherwise a compact one.
  let header = output.header
  if (maxBytes - utf8Bytes(header) < 96) {
    header = `status: ok\nrunId: ${output.runId}\nfile: ${output.file}\nsizeBytes: ${output.sizeBytes}\npublishedStatus: ${output.publishedStatus}\n---\n`
  }
  const headerBytes = utf8Bytes(header)
  let text
  let truncated
  if (headerBytes >= maxBytes) {
    const compact = truncateUtf8(header + output.preview, maxBytes, { fullAt: output.fullAt })
    text = compact.text
    truncated = true
  } else {
    const bounded = truncateUtf8(output.preview, maxBytes - headerBytes, { fullAt: output.fullAt })
    text = header + bounded.text
    truncated = bounded.truncated
  }
  return { status: 'ok', text, truncated, preview: output.preview, record: output }
}

export { tailUtf8 }

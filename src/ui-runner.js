/**
 * Host-side run console for the composer workflow bar.
 *
 * The UI starts a finished recipe through the same durable engine as the
 * generic_workflow tool. Local steps run immediately; when the single agent
 * step pauses, a generated follow-up asks the current conversation's agent to
 * status -> submit. Progress is read from durable run state, never invented.
 */
import fs from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { FlowError } from './errors.js'
import { loadReadyWorkflows, defaultChatStateDir } from './chat-mode.js'
import { PLUGIN_NAME } from './config.js'
import { inspectRun, startRun, submitRun } from './engine.js'
import { runNativeSubagent } from './native-subagent.js'
import { realExistingInside } from './paths.js'
import { MAX_RESULT_BYTES } from './workflow.js'

export const RUN_RECORD_VERSION = 1
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const MAX_INPUT_BYTES = 64 * 1024
const APPROVAL_ID = /^[a-f0-9]{64}$/

function oneLine(value, limit = 240) {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, limit)
}

/**
 * Prompt for an isolated native child that executes only the workflow's
 * paused agent step. It is never queued into the main conversation and the
 * child receives no parent transcript.
 */
export function buildDetachedAgentPrompt({ workflow, runId, stepId, prompt }) {
  return [
    '你是“通用工作流”为一次本地运行单独启动的隔离执行智能体。',
    '你只负责完成下面的工作流步骤；不要调用任何工具，不要向用户提问，不要引用或修改任何主对话内容，也不要复述这段说明。',
    `运行标识：工作流 \`${workflow}\`，步骤 \`${stepId}\`，runId \`${runId}\`（仅用于标识，除非原任务要求，否则不要写入答案）。`,
    '',
    '只返回符合约定 schema 的结构化结果：{"result":"<最终答案>"}。',
    '`result` 必须是原任务要求的最终答案文本，不能为空；不要包含 Markdown 代码围栏或额外解释。',
    '',
    '--- 工作流步骤提示开始 ---',
    String(prompt ?? ''),
    '--- 工作流步骤提示结束 ---',
  ].join('\n')
}

export const DETACHED_AGENT_OUTPUT_SCHEMA = Object.freeze({
  type: 'object',
  additionalProperties: false,
  required: ['result'],
  properties: {
    result: { type: 'string', description: 'The complete final answer text for the workflow prompt.' },
  },
})

function boundedError(error) {
  if (!error || typeof error !== 'object') return null
  const code = oneLine(error.code ?? 'UNKNOWN', 80) || 'UNKNOWN'
  const message = oneLine(error.message ?? '', 240)
  return { code, ...(message ? { message } : {}) }
}

function stepDuration(step, nowMs) {
  const started = Date.parse(step?.startedAt ?? '')
  if (!Number.isFinite(started)) return null
  const finished = Date.parse(step?.finishedAt ?? '')
  if (Number.isFinite(finished)) return Math.max(0, finished - started)
  if (step.status === 'running' || step.status === 'awaiting_agent') return { elapsedMs: Math.max(0, nowMs - started) }
  return null
}

/**
 * Pure projection of durable engine state into bounded UI metadata.
 * Secret inputs, agent prompts, command output and raw state are not exposed.
 */
export function summarizeRunState(state, { now = Date.now() } = {}) {
  if (!state || typeof state !== 'object' || typeof state.runId !== 'string' || !Array.isArray(state.steps)) {
    throw new FlowError('STATE_CORRUPT', 'run state cannot be summarized')
  }
  const totalSteps = state.steps.length
  const steps = state.steps.map((step, index) => {
    const timing = stepDuration(step, now)
    return {
      index: index + 1,
      id: oneLine(step.id, 80),
      type: oneLine(step.type, 24),
      status: oneLine(step.status ?? 'pending', 24) || 'pending',
      attempts: Number.isInteger(step.attempts) ? step.attempts : 0,
      startedAt: typeof step.startedAt === 'string' ? step.startedAt : null,
      finishedAt: typeof step.finishedAt === 'string' ? step.finishedAt : null,
      ...(timing === null ? {} : typeof timing === 'number' ? { durationMs: timing } : timing),
      error: boundedError(step.error),
    }
  })
  const completedSteps = steps.filter((step) => step.status === 'completed').length
  const failedSteps = steps.filter((step) => step.status === 'failed').length
  const activeStep = steps.find((step) => step.status === 'running' || step.status === 'awaiting_agent') ?? null
  const completed = state.status === 'completed'
  const fraction = totalSteps === 0 ? 0 : (completedSteps + (activeStep ? 0.5 : 0)) / totalSteps
  const percent = completed ? 100 : Math.min(99, Math.max(0, Math.floor(fraction * 100)))
  const outputState = state.outputs && typeof state.outputs === 'object' ? state.outputs : {}
  const finalFiles = Array.isArray(outputState.finalFiles)
    ? outputState.finalFiles.slice(0, 20).map((file) => oneLine(file?.path ?? '', 240)).filter(Boolean)
    : []
  const published = outputState.published && typeof outputState.published === 'object' ? outputState.published : {}
  return {
    runId: state.runId,
    workflow: oneLine(state.workflow ?? '', 64),
    status: oneLine(state.status ?? 'unknown', 32) || 'unknown',
    createdAt: typeof state.createdAt === 'string' ? state.createdAt : null,
    updatedAt: typeof state.updatedAt === 'string' ? state.updatedAt : null,
    completedAt: typeof state.completedAt === 'string' ? state.completedAt : null,
    totalSteps,
    completedSteps,
    failedSteps,
    activeStepId: activeStep?.id ?? null,
    percent,
    steps,
    error: boundedError(state.error),
    outputs: {
      finalFiles,
      publishedStatus: oneLine(published.status ?? (finalFiles.length > 0 ? 'same-as-run' : ''), 32) || null,
      directory: published.directory ? oneLine(published.directory, 240) : null,
    },
  }
}

function normalizeSessionId(value) {
  return typeof value === 'string' && SESSION_ID.test(value) ? value : null
}

function readRunRecords(file) {
  try {
    const stat = fs.statSync(file)
    if (!stat.isFile() || stat.size > 128 * 1024) return {}
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (parsed?.version !== RUN_RECORD_VERSION || typeof parsed.sessions !== 'object' || parsed.sessions === null || Array.isArray(parsed.sessions)) return {}
    const sessions = {}
    for (const [id, record] of Object.entries(parsed.sessions)) {
      if (!normalizeSessionId(id) || typeof record?.runId !== 'string' || typeof record?.workflow !== 'string') continue
      sessions[id] = {
        runId: oneLine(record.runId, 96),
        workflow: oneLine(record.workflow, 64),
        startedAt: typeof record.startedAt === 'string' ? record.startedAt.slice(0, 40) : null,
        cancelled: record.cancelled === true,
      }
    }
    return sessions
  } catch {
    return {}
  }
}

function projectCancelled(run, error) {
  if (run.status === 'completed') return { ...run, workerStatus: 'done' }
  const percent = Math.min(99, Math.floor((run.completedSteps / Math.max(1, run.totalSteps)) * 100))
  // Aborting a pending approval makes the engine record that command step as
  // failed (the callback answered "not approved"). Once this worker has been
  // cancelled, project exactly that cancellation-induced outcome as cancelled;
  // unrelated genuine failures keep their original status and error.
  const cancellationCodes = new Set(['COMMAND_APPROVAL_REJECTED', 'ABORTED', 'RUN_CANCELLED'])
  let changed = false
  const steps = run.steps.map((step) => {
    if (step.status === 'running' || step.status === 'awaiting_agent') {
      changed = true
      return { ...step, status: 'cancelled' }
    }
    if (step.status === 'failed' && cancellationCodes.has(step.error?.code)) {
      changed = true
      const { error: _error, ...rest } = step
      return { ...rest, status: 'cancelled' }
    }
    return step
  })
  // A real command failure that was already durable wins over a late cancel.
  if (!changed && run.status === 'failed') return { ...run, workerStatus: 'done' }
  return {
    ...run, status: 'cancelled', workerStatus: 'cancelled', percent, activeStepId: null,
    error: error ?? { code: 'RUN_CANCELLED', message: 'cancelled by the user from the run console' },
    failedSteps: steps.filter((step) => step.status === 'failed').length,
    steps,
  }
}

function projectFailed(run, error, finishedAt) {
  const finishedMs = Date.parse(finishedAt)
  const steps = run.steps.map((step) => {
    if (step.status !== 'awaiting_agent' && step.status !== 'running') return step
    const startedMs = Date.parse(step.startedAt ?? '')
    const { elapsedMs: _elapsedMs, ...rest } = step
    return {
      ...rest,
      status: 'failed',
      finishedAt,
      ...(Number.isFinite(startedMs) && Number.isFinite(finishedMs) ? { durationMs: Math.max(0, finishedMs - startedMs) } : {}),
      error,
    }
  })
  return {
    ...run,
    status: 'failed',
    workerStatus: 'failed',
    // The worker failed while the active step was still awaiting an agent.
    // Reflect that real failure in the projected step instead of leaving the
    // row displayed as "awaiting agent" with an ever-growing elapsed time.
    percent: Math.min(99, Math.floor((run.completedSteps / Math.max(1, run.totalSteps)) * 100)),
    failedSteps: steps.filter((step) => step.status === 'failed').length,
    activeStepId: null,
    steps,
    error,
  }
}

function writeRunRecords(file, sessions) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  try {
    fs.writeFileSync(temp, `${JSON.stringify({ version: RUN_RECORD_VERSION, plugin: PLUGIN_NAME, sessions }, null, 2)}\n`, 'utf8')
    fs.renameSync(temp, file)
  } catch (error) {
    try { fs.unlinkSync(temp) } catch { /* best-effort cleanup */ }
    throw error
  }
}

export function createRunConsole({ ctx, pluginConfig = {}, sessionSwitch = null, stateDir = defaultChatStateDir(), now = () => new Date() } = {}) {
  const stateFile = path.join(stateDir, 'ui-runs.json')
  let sessions = readRunRecords(stateFile)
  let disposed = false
  const starting = new Map()
  const workers = new Map()
  // Pending command approvals live only in Host memory. They are never written
  // to ui-runs.json, the workspace, progress responses, or a model conversation.
  const approvals = new Map()
  const approvalBySession = new Map()

  const publicApproval = (record) => record ? {
    id: record.id,
    stepId: record.request.stepId,
    command: record.request.command,
    argv: record.request.argv,
    policySource: record.request.policySource,
    reason: record.request.reason,
    createdAt: record.createdAt,
  } : null

  /**
   * Ask the browser's Run console about one concrete invocation. The engine
   * supplies an already-redacted executable and arguments; approval is bound
   * to this exact pending call and can be settled once. Aborting the owning
   * start/worker counts as denial, so cancellation never releases a command.
   */
  const requestApproval = (sessionId, request, signal) => new Promise((resolve) => {
    if (signal?.aborted) { resolve(false); return }
    if (approvalBySession.has(sessionId)) {
      resolve(false)
      return
    }
    const id = randomBytes(32).toString('hex')
    let settled = false
    const onAbort = () => settle(false)
    const record = {
      id, sessionId, createdAt: now().toISOString(), resolve,
      request: {
        stepId: oneLine(request?.stepId, 80),
        command: oneLine(request?.command, 240),
        argv: [request?.executable, ...(Array.isArray(request?.args) ? request.args : [])].map((item) => String(item ?? '')),
        policySource: oneLine(request?.policySource, 160),
        reason: oneLine(request?.reason, 240),
      },
    }
    const settle = (approved) => {
      if (settled) return
      settled = true
      signal?.removeEventListener?.('abort', onAbort)
      approvals.delete(id)
      if (approvalBySession.get(sessionId) === id) approvalBySession.delete(sessionId)
      resolve(approved)
    }
    record.settle = settle
    approvals.set(id, record)
    approvalBySession.set(sessionId, id)
    signal?.addEventListener?.('abort', onAbort, { once: true })
  })
  const pendingFor = (sessionId) => publicApproval(approvals.get(approvalBySession.get(sessionId)))
  const sessionEnabled = (sessionId) => !sessionSwitch || typeof sessionSwitch.isEnabled !== 'function' || sessionSwitch.isEnabled(sessionId)

  const getService = (name) => {
    try { return typeof ctx?.get === 'function' ? ctx.get(name) : ctx?.[name] } catch { return undefined }
  }
  const agentFor = (id) => {
    const registry = getService('agents')
    return registry && typeof registry.get === 'function' ? registry.get(id) : undefined
  }
  const workspaceFor = (agent) => {
    const directory = getService('workingDirectory')
    if (!directory || typeof directory.get !== 'function' || !agent?.session) return null
    try { return directory.get(agent.session) } catch { return null }
  }
  const resolve = (sessionId) => {
    const id = normalizeSessionId(sessionId)
    if (!id) throw new FlowError('SESSION_ID_INVALID', 'sessionId is invalid')
    const agent = agentFor(id)
    if (!agent) throw new FlowError('SESSION_NOT_ACTIVE', 'this conversation is not live in the current DSH host; reopen it and retry')
    const workspace = workspaceFor(agent)
    if (!workspace) throw new FlowError('WORKSPACE_UNAVAILABLE', 'the conversation has no available working directory')
    return { id, agent, workspace }
  }
  const persist = () => {
    try {
      writeRunRecords(stateFile, sessions)
      return { persisted: true }
    } catch (error) {
      return { persisted: false, warning: `run progress is in memory only: ${oneLine(error?.message ?? error, 160)}` }
    }
  }
  const decorate = (runId, run) => {
    if (!run) return run
    const worker = workers.get(runId)
    if (worker?.status === 'cancelled') {
      return projectCancelled(run, worker.error)
    }
    if (!worker) {
      const record = Object.values(sessions).find((item) => item.runId === runId && item.cancelled === true)
      if (record) return projectCancelled(run)
      return run.status === 'awaiting_agent'
        ? { ...projectFailed(run, { code: 'AGENT_WORKER_INTERRUPTED', message: 'the isolated agent worker is not running; run the workflow again to continue with a fresh run' }, now().toISOString()), workerStatus: 'interrupted' }
        : run
    }
    if (run.status === 'completed' || run.status === 'failed') return { ...run, workerStatus: 'done' }
    if (worker.status === 'running') return { ...run, workerStatus: 'running' }
    if (worker.status === 'failed' && run.status === 'awaiting_agent') return projectFailed(run, worker.error ?? { code: 'AGENT_WORKER_FAILED', message: 'the isolated agent worker failed' }, worker.finishedAt ?? now().toISOString())
    return { ...run, workerStatus: worker.status }
  }
  const startWorker = (runId, agent, workspace, sessionId) => {
    const controller = new AbortController()
    const worker = { status: 'running', startedAt: now().toISOString(), controller }
    workers.set(runId, worker)
    void (async () => {
      try {
        const state = await inspectRun(workspace, runId)
        if (state.status !== 'awaiting_agent') {
          worker.status = 'done'
          return
        }
        const agentStep = state.steps.find((step) => step.type === 'agent')
        if (!agentStep) throw new FlowError('AGENT_STEP_MISSING', 'the run has no agent step to execute')
        const promptRelative = typeof agentStep.metrics?.promptPath === 'string' ? agentStep.metrics.promptPath : 'agent-prompt.md'
        const located = await realExistingInside(workspace, `.generic-workflow/runs/${runId}/${promptRelative}`, 'agent prompt')
        const originalPrompt = fs.readFileSync(located.absolute, 'utf8')
        const child = await runNativeSubagent(ctx, agent, {
          workflow: state.workflow, stepId: agentStep.id,
          prompt: buildDetachedAgentPrompt({ workflow: state.workflow, runId, stepId: agentStep.id, prompt: originalPrompt }),
          outputSchema: DETACHED_AGENT_OUTPUT_SCHEMA,
          signal: controller.signal,
        })
        if (controller.signal.aborted || disposed) throw new FlowError('RUN_WORKER_ABORTED', 'the isolated agent worker was stopped before submitting its result')
        const answer = child?.structured?.result
        if (typeof answer !== 'string' || answer.trim().length === 0) {
          throw new FlowError('AGENT_RESULT_INVALID', 'the isolated agent returned no non-empty string result; no answer was submitted to the workflow')
        }
        if (Buffer.byteLength(answer, 'utf8') > MAX_RESULT_BYTES) {
          throw new FlowError('AGENT_RESULT_TOO_LARGE', `the isolated agent result exceeds ${MAX_RESULT_BYTES} bytes; no answer was submitted`)
        }
        await submitRun({
          workspace, runId, result: answer, pluginConfig, signal: controller.signal,
          sessionId, rememberApproved: false,
          approve: (request) => requestApproval(sessionId, request, controller.signal),
        })
        // submitRun records an approval rejection as a failed durable step.
        // If the user cancelled meanwhile, the console's projection wins and
        // must not be overwritten by a late resolved promise.
        if (!worker.cancelled && !controller.signal.aborted) worker.status = 'done'
      } catch (error) {
        if (worker.cancelled || controller.signal.aborted) {
          worker.status = 'cancelled'
          worker.error = { code: 'RUN_CANCELLED', message: 'cancelled by the user from the run console' }
        } else if (!disposed) {
          worker.status = 'failed'
          worker.finishedAt = now().toISOString()
          worker.error = boundedError(error) ?? { code: 'AGENT_WORKER_FAILED', message: 'the isolated agent worker failed' }
        }
      }
    })()
    return worker
  }
  const progressFor = async (sessionId, workspace, runId) => {
    try {
      const state = await inspectRun(workspace, runId)
      return decorate(runId, summarizeRunState(state))
    } catch (error) {
      if (error instanceof FlowError && (error.code === 'RUN_NOT_FOUND' || error.code === 'RUN_ID_INVALID')) {
        if (sessions[sessionId]?.runId === runId) {
          delete sessions[sessionId]
          persist()
        }
        return null
      }
      throw error
    }
  }

  return {
    stateFile,
    async getState(sessionId) {
      if (disposed) return { ok: true, enabled: false, visible: false, workflows: [], run: null, approval: null }
      const id = normalizeSessionId(sessionId)
      const agent = id ? agentFor(id) : undefined
      if (!agent) return { ok: true, enabled: false, visible: false, workflows: [], run: null, approval: null }
      const workspace = workspaceFor(agent)
      if (!workspace) return { ok: true, enabled: sessionEnabled(id), visible: false, workflows: [], run: null, approval: null }
      const snapshot = loadReadyWorkflows(workspace, pluginConfig)
      let run = null
      if (sessions[id]?.runId) {
        try { run = await progressFor(id, workspace, sessions[id].runId) } catch { run = null }
      }
      return { ok: true, enabled: sessionEnabled(id), visible: snapshot.workflows.length > 0, workflows: snapshot.workflows, run, approval: pendingFor(id) }
    },
    async start({ sessionId, workflow, inputs } = {}) {
      if (disposed) throw new FlowError('RUN_CONSOLE_DISPOSED', 'run console is no longer active')
      const { id, agent, workspace } = resolve(sessionId)
      if (!sessionEnabled(id)) {
        throw new FlowError('SESSION_PLUGIN_DISABLED', 'Generic Workflow is turned off for this conversation. Turn on the Workflow switch above the composer and retry.')
      }
      if (starting.has(id)) throw new FlowError('RUN_START_IN_PROGRESS', 'a workflow is already being started in this conversation')
      if (typeof workflow !== 'string' || workflow.length === 0) throw new FlowError('WORKFLOW_REQUIRED', 'workflow name is required')
      let supplied = inputs
      if (supplied === undefined || supplied === null) supplied = {}
      if (typeof supplied !== 'object' || Array.isArray(supplied)) throw new FlowError('INPUT_INVALID', 'inputs must be an object')
      if (Buffer.byteLength(JSON.stringify(supplied), 'utf8') > MAX_INPUT_BYTES) throw new FlowError('INPUT_TOO_LARGE', `inputs exceed ${MAX_INPUT_BYTES} bytes`)
      const ready = loadReadyWorkflows(workspace, pluginConfig).workflows
      if (!ready.some((item) => item.name === workflow)) {
        throw new FlowError('WORKFLOW_NOT_READY', `workflow "${oneLine(workflow, 64)}" is not a finished workflow in this workspace`)
      }
      const previous = sessions[id]
      if (previous?.runId) {
        try {
          const oldState = await inspectRun(workspace, previous.runId)
          const workerStillRunning = workers.get(previous.runId)?.status === 'running'
          if (oldState.status === 'running' || (oldState.status === 'awaiting_agent' && workerStillRunning)) {
            throw new FlowError('RUN_IN_PROGRESS', `workflow run ${previous.runId} is still ${oldState.status}; wait for it to finish before starting another`)
          }
        } catch (error) {
          if (error instanceof FlowError && error.code === 'RUN_IN_PROGRESS') throw error
          // A removed/invalid previous run does not block starting a fresh one.
        }
      }
      const startController = new AbortController()
      starting.set(id, startController)
      try {
        const result = await startRun({
          workspace, workflow, inputs: supplied, maxBytes: 2048, pluginConfig,
          sessionId: id, rememberApproved: false, signal: startController.signal,
          runSubagent: (request) => runNativeSubagent(ctx, agent, request),
          approve: (request) => requestApproval(id, request, startController.signal),
        })
        let state
        try { state = await inspectRun(workspace, result.runId) } catch { state = null }
        if (!state) throw new FlowError('STATE_CORRUPT', `workflow run ${result.runId} was created but its durable state could not be read`)
        sessions[id] = { runId: result.runId, workflow: state.workflow, startedAt: typeof state.createdAt === 'string' ? state.createdAt : now().toISOString() }
        sessions[id].cancelled = false
        const record = persist()
        let warning = record.warning ?? null
        if (startController.signal.aborted) {
          sessions[id].cancelled = true
          workers.set(state.runId, { status: 'cancelled', error: { code: 'RUN_CANCELLED', message: 'cancelled by the user from the run console' } })
          persist()
        } else if (state.status === 'awaiting_agent') {
          startWorker(state.runId, agent, workspace, id)
        }
        return { ok: true, run: decorate(state.runId, summarizeRunState(state)), ...(warning ? { warning } : {}), ...record }
      } finally {
        starting.delete(id)
      }
    },
    async cancel({ sessionId, runId } = {}) {
      if (disposed) throw new FlowError('RUN_CONSOLE_DISPOSED', 'run console is no longer active')
      const { id, workspace } = resolve(sessionId)
      const startController = starting.get(id)
      if (startController) {
        startController.abort()
        return { ok: true, status: 'cancelling', target: 'starting', run: null }
      }
      const tracked = sessions[id]
      if (!tracked?.runId || (typeof runId === 'string' && runId !== tracked.runId)) {
        throw new FlowError('RUN_NOT_TRACKED', 'this conversation has no matching UI-launched workflow run')
      }
      const worker = workers.get(tracked.runId)
      if (worker?.status === 'running') {
        worker.cancelled = true
        worker.status = 'cancelled'
        worker.error = { code: 'RUN_CANCELLED', message: 'cancelled by the user from the run console' }
        worker.controller.abort()
        tracked.cancelled = true
        persist()
      }
      const state = await inspectRun(workspace, tracked.runId)
      const run = decorate(tracked.runId, summarizeRunState(state))
      return { ok: true, status: worker?.status === 'cancelled' ? 'cancelling' : 'not-active', target: 'run', run }
    },
    async decideApproval({ sessionId, approvalId, approved } = {}) {
      if (disposed) throw new FlowError('RUN_CONSOLE_DISPOSED', 'run console is no longer active')
      const id = normalizeSessionId(sessionId)
      if (!id) throw new FlowError('SESSION_ID_INVALID', 'sessionId is invalid')
      if (typeof approvalId !== 'string' || !APPROVAL_ID.test(approvalId)) throw new FlowError('APPROVAL_ID_INVALID', 'approvalId is invalid')
      if (typeof approved !== 'boolean') throw new FlowError('INVALID_JSON', 'approved must be true or false')
      const pending = approvals.get(approvalId)
      // A mismatched session gets the same answer as an unknown/expired id.
      if (!pending || pending.sessionId !== id) throw new FlowError('APPROVAL_NOT_PENDING', 'this command approval is no longer pending; no decision was applied')
      pending.settle(approved)
      return { ok: true, approvalId, decision: approved ? 'approved' : 'rejected' }
    },
    async getStatus({ sessionId, runId } = {}) {
      const { id, workspace } = resolve(sessionId)
      const tracked = sessions[id]
      if (!tracked?.runId || (typeof runId === 'string' && runId !== tracked.runId)) {
        throw new FlowError('RUN_NOT_TRACKED', 'this conversation has no matching UI-launched workflow run')
      }
      const run = await progressFor(id, workspace, tracked.runId)
      if (!run) throw new FlowError('RUN_NOT_FOUND', 'the tracked workflow run is no longer present in this workspace')
      return { ok: true, run, approval: pendingFor(id) }
    },
    dispose() {
      disposed = true
      for (const pending of [...approvals.values()]) pending.settle(false)
      approvals.clear()
      approvalBySession.clear()
      for (const controller of starting.values()) {
        try { controller.abort() } catch { /* start may already be settling */ }
      }
      for (const worker of workers.values()) {
        try { worker.controller.abort() } catch { /* worker may already be settled */ }
      }
      workers.clear()
    },
  }
}

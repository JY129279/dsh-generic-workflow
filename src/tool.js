/** The single model-facing tool: one stable name, five explicit actions. */
import { FlowError } from './errors.js'
import {
  getRunStatus, listWorkflows, normalizeMaxBytes, prepareWorkspace, retryRun,
  startRun, submitRun,
} from './engine.js'
import { redactText, truncateUtf8 } from './text.js'

const ACTIONS = ['list', 'start', 'submit', 'status', 'retry']
const FIELDS = new Set(['action', 'workflow', 'inputs', 'runId', 'result', 'maxBytes'])

const TOOL_DESCRIPTION = [
  'Run a trusted, reusable workflow from this workspace\'s .generic-workflow/workflows.',
  'Use it when a repeatable task is already defined as a recipe and most work (collecting files, running scripts, formatting output) should stay local; start runs the recipe until it pauses at its single agent step, submit sends the model\'s answer and resumes the remaining local steps, status reissues the bounded prompt for an existing runId, retry re-runs only a failed step, and list shows available recipes and inputs.',
  'Do not use it for one-off tasks, to bypass dedicated file/shell tools, or for untrusted third-party recipes: command steps execute as local code with your permissions and Generic Workflow is not a security sandbox.',
  'Each result is bounded by maxBytes and returns only status, next action, necessary workspace-relative paths, and a bounded prompt or output preview.',
  'Actions: list (no other required field); start (workflow, optional inputs); submit (runId, result); status (runId); retry (runId). For submit, result is the non-empty text answering the prompt from start or status.',
].join(' ')

export const GENERIC_WORKFLOW_TOOL_PARAMETERS = {
  type: 'object',
  properties: {
    action: {
      type: 'string',
      enum: ACTIONS,
      description: 'list recipes; start a new run; submit an answer to a paused agent step; status an existing run; or retry only the failed step of a failed run.',
    },
    workflow: {
      type: 'string',
      description: 'Recipe name from .generic-workflow/workflows/<name>.json. Required for start.',
    },
    inputs: {
      type: 'object',
      additionalProperties: true,
      description: 'Input values keyed by the recipe\'s declared input names. Omit optional inputs to use defaults. Required for start only when the recipe declares required inputs.',
    },
    runId: {
      type: 'string',
      description: 'Run identifier returned by start. Required for submit, status, and retry; runs are resumable from any session using the same workspace.',
    },
    result: {
      type: 'string',
      description: 'Non-empty answer to the paused agent prompt. Required for submit. Only the agent step uses model judgment; local steps make no model calls.',
    },
    maxBytes: {
      type: 'integer',
      minimum: 256,
      maximum: 65536,
      default: 4096,
      description: 'Maximum UTF-8 bytes in this tool result. Defaults to 4096. Oversized content ends with an explicit truncation marker and a path to the full local text.',
    },
  },
  required: ['action'],
  additionalProperties: false,
}

function asObject(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new FlowError('INVALID_ARGS', 'generic_workflow expects an arguments object')
  }
  return value
}

function validateArgs(args) {
  const value = asObject(args)
  for (const key of Object.keys(value)) {
    if (!FIELDS.has(key)) throw new FlowError('INVALID_ARGS', `unknown argument "${key}"`)
  }
  if (typeof value.action !== 'string' || !ACTIONS.includes(value.action)) {
    throw new FlowError('INVALID_ARGS', `action must be one of ${ACTIONS.join(', ')}`)
  }
  const normalized = value.maxBytes === undefined ? undefined : normalizeMaxBytes(value.maxBytes)
  if (value.workflow !== undefined && typeof value.workflow !== 'string') throw new FlowError('INVALID_ARGS', 'workflow must be a string')
  if (value.runId !== undefined && typeof value.runId !== 'string') throw new FlowError('INVALID_ARGS', 'runId must be a string')
  if (value.result !== undefined && typeof value.result !== 'string') throw new FlowError('INVALID_ARGS', 'result must be a string')
  if (value.inputs !== undefined && (typeof value.inputs !== 'object' || value.inputs === null || Array.isArray(value.inputs))) {
    throw new FlowError('INVALID_ARGS', 'inputs must be an object')
  }
  if (value.action === 'start' && typeof value.workflow !== 'string') throw new FlowError('INVALID_ARGS', 'start requires workflow')
  if ((value.action === 'submit' || value.action === 'status' || value.action === 'retry') && typeof value.runId !== 'string') {
    throw new FlowError('INVALID_ARGS', `${value.action} requires runId`)
  }
  if (value.action === 'submit' && typeof value.result !== 'string') throw new FlowError('INVALID_ARGS', 'submit requires result')
  return normalized === undefined ? value : { ...value, maxBytes: normalized }
}

function errorResult(error, maxBytes) {
  const code = error instanceof FlowError ? error.code : (typeof error?.code === 'string' ? error.code : 'INTERNAL_ERROR')
  const message = redactText(error instanceof Error ? error.message : String(error)).replace(/[\r\n]+/g, ' ').trim()
  const full = `status: error\ncode: ${code}\nmessage: ${message}\nnext: Correct the call or workspace setup, then call generic_workflow again.`
  return { text: truncateUtf8(full, maxBytes).text, code }
}

/**
 * Build a plain ToolDefinition matching DSH 0.3.0-rc.2. No DSH package is
 * imported at runtime; `ctx.tools.register` consumes this object directly.
 */
export function createGenericWorkflowTool(ctx) {
  return {
    name: 'generic_workflow',
    description: TOOL_DESCRIPTION,
    parameters: GENERIC_WORKFLOW_TOOL_PARAMETERS,
    host: 'independent',
    output: {
      schema: {
        type: 'object',
        properties: { text: { type: 'string' } },
        required: ['text'],
        additionalProperties: false,
      },
      render(_args, value) {
        return [{ type: 'text', text: value.text }]
      },
    },
    async execute(args, exec) {
      let maxBytes = 4096
      try {
        const input = validateArgs(args)
        if (input.maxBytes !== undefined) maxBytes = input.maxBytes
        if (!exec?.agent?.session || typeof ctx?.workingDirectory?.get !== 'function') {
          throw new FlowError('WORKSPACE_UNAVAILABLE', 'generic_workflow needs an owning agent session with a working directory')
        }
        const workspace = await prepareWorkspace(ctx.workingDirectory.get(exec.agent.session))
        let result
        if (input.action === 'list') {
          result = await listWorkflows({ workspace, maxBytes })
        } else if (input.action === 'start') {
          result = await startRun({ workspace, workflow: input.workflow, inputs: input.inputs, maxBytes, signal: exec.signal })
        } else if (input.action === 'submit') {
          result = await submitRun({ workspace, runId: input.runId, result: input.result, maxBytes, signal: exec.signal })
        } else if (input.action === 'status') {
          result = await getRunStatus({ workspace, runId: input.runId, maxBytes, signal: exec.signal })
        } else {
          result = await retryRun({ workspace, runId: input.runId, maxBytes, signal: exec.signal })
        }
        return { text: result.text }
      } catch (error) {
        return { text: errorResult(error, maxBytes).text }
      }
    },
  }
}

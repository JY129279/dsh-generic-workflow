/** The single model-facing tool: workflows, read-only guidance and diagnostics. */
import { FlowError } from './errors.js'
import {
  formatOutputPreview, formatOutputsList, getRunStatus, inspectRunTrace, lintWorkflow, listWorkflows, normalizeMaxBytes, prepareWorkspace, retryRun,
  startRun, submitRun,
} from './engine.js'
import { redactText, truncateUtf8 } from './text.js'
import { normalizePluginConfig } from './config.js'
import { runNativeSubagent } from './native-subagent.js'

const ACTIONS = ['list', 'start', 'submit', 'status', 'retry', 'inspect', 'lint', 'help', 'outputs']
const FIELDS = new Set(['action', 'workflow', 'inputs', 'runId', 'result', 'maxBytes', 'rememberApproved', 'topic', 'file'])
const TOPICS = ['overview', 'quickstart', 'authoring', 'policy', 'usage']

const HELP = {
  overview: [
    'Generic Workflow runs trusted multi-step recipes saved in THIS workspace at .generic-workflow/workflows/<name>.json.',
    'Local steps (collect, command, render, write) run on this machine without calling a model. Exactly one agent step pauses and returns a bounded prompt; your (the AI assistant\'s) job is to complete that prompt and submit the answer, after which local steps resume.',
    'Optional bounded subagents are OFF by default and never change old recipes: a recipe must explicitly declare subagents:{maxCount,maxConcurrency} and subagent steps with an object outputSchema. The child is told to reply with one JSON value; only that parsed, schema-validated JSON returns to the workflow; the child transcript is not added to the main context. The user enables them in Plugins → Generic Workflow settings.',
    'Typical loop: help -> list -> start -> while awaiting_agent do the prompt carefully -> submit -> tell the user the saved output path.',
    'Use it for repeatable local pipelines. Do NOT wrap one-off questions or ordinary shell commands in a recipe. command steps run trusted local code with the user\'s permissions; this is guardrails, not a sandbox. Read topic=policy before approving commands.',
  ].join('\n'),
  quickstart: [
    '1. list (no other args) shows recipes and inputs.',
    '2. Pick a recipe that matches the user\'s goal; ask only for required inputs you cannot infer.',
    '3. start with {workflow, inputs}. If status=awaiting_agent, read the prompt and do that work; never invent a runId or claim success early.',
    '4. submit with {runId, result}. The tool resumes local steps and returns a short receipt or bounded preview.',
    '5. Tell the user where the output file is and how to run it again in one sentence.',
    'Example: {"action":"start","workflow":"digest","inputs":{"title":"Weekly notes","audience":"team"}}',
  ].join('\n'),
  authoring: [
    'To help a non-technical user configure a new workflow: ask only necessary business questions, then author the JSON for them.',
    'Recipe skeleton: {"name":"my-task","version":1,"description":"...","inputs":{"topic":{"type":"string","required":true}},"steps":[{"id":"think","type":"agent","prompt":"Do the task for {{inputs.topic}}","maxBytes":2048},{"id":"save","type":"write","to":"result.md","content":"{{agent}}"}]}',
    'Allowed local types: collect(from,to,extensions?), command(command[],args?,cwd?,timeoutMs?,policy?), render(template,to), write(to,content). Always exactly one agent(prompt|promptFile,context?,maxBytes?).',
    'Optional subagent step (off by default): {"id":"reviewer","type":"subagent","task":"...","context":["facts.json"],"outputSchema":{"type":"object","additionalProperties":false,"required":["verdict","reason"],"properties":{"verdict":{"type":"string","enum":["pass","fail"]},"reason":{"type":"string"}}},"maxBytes":1024}. Requires top-level "subagents":{"maxCount":1..4,"maxConcurrency":1..2} and the user must enable bounded subagents in Plugins settings. The child is prompted with the schema and must reply with one JSON value; the plugin parses the final assistant text and validates it. Supported schema keywords are only type/oneOf/properties/required/additionalProperties/items/enum/const plus annotations; maxLength is rejected. MVP runs subagent steps serially; maxCount counts actual attempts including retries.',
    'Write the recipe to .generic-workflow/workflows/<name>.json, then call {"action":"lint","workflow":"<name>"} and explain the plan in plain language before start.',
  'Missing commandPolicy or step policy now defaults to ask, including for newly generated recipes. Keep ask on generated command steps; an explicit allow is only for commands the user has reviewed and trusts. In a normal DSH tool call there is no interactive approval prompt, so ask fails closed with no process spawned. Explain this to the user in plain language and suggest the bundled CLI, or let the user click Run in the composer console and personally approve each ask command there, or only after the user explicitly confirms the exact trusted commands adjust the recipe policy; never bypass approval yourself.',
  ].join('\n'),
  policy: [
    'command steps never use a shell. Optional recipe commandPolicy: {"default":"allow|ask|deny","rules":[{"decision":"deny|ask|allow","executable":"rm","argsAll":["--force"],"argsAny":["-rf"]}]}. Missing commandPolicy and missing step policy mean ask: nothing runs without explicit approval or an explicit trusted allow. New runs freeze the recipe and engine-managed templates/prompts; command executables, scripts, dependencies and runtime inputs are NOT frozen.',
    'Patterns are simple literals, not regex: executable matches the basename (case-insensitive, "*" = any), argsAll/argsAny match individual argv tokens by case-insensitive substring. Matching rules and an explicit step policy override the recipe default; among them the strongest wins: deny > ask > allow. An allow rule can whitelist against a default deny, but never overrides a matching ask/deny rule or stricter step policy.',
    'A deny stops the run with COMMAND_DENIED. ask requires an interactive approval callback; if none exists it fails closed with COMMAND_APPROVAL_REQUIRED and nothing is spawned. Never try to bypass ask: show the user the exact command and reason. In normal DSH tool calls there is no interactive approval UI.',
  'rememberApproved:true only remembers an approval AFTER a human approves that exact invocation; it never self-approves. Only a SHA-256 fingerprint of cwd + executable + rendered argv is stored under .generic-workflow/approvals for that session, never command text or arguments. A different session does not inherit it. Use the bundled CLI for interactive approvals, let the user approve once or reject each command in the composer Run console, or explicitly adjust the trusted recipe policy.',
  ].join('\n'),
  usage: [
    'status appends one compact agentUsage line, even when the body must be truncated. DSH provider-reported uncachedInput/output/cacheRead/cacheWrite totals are snapshotted at the start pause and again at submit; their delta is stored in state.agent.usage.interval and summarized in state.usage.agent. Other model calls in the same DSH session during that interval may be included; this is a best-effort session interval, not exact per-step billing.',
    'If the host does not expose usage or observation is disabled in plugin settings, the field degrades to unavailable and the workflow still runs. Local-step work makes no model calls. A user-configured budget warning may append budgetNotice=above-warn-threshold(N)-not-enforced to status; it only displays and never blocks.',
    'Subagent usage is attributed separately when the native child session projects tokenUsage; otherwise state.usage.subagents marks it unavailable. It is never guessed from parent usage.',
    'inspect {runId} shows bounded per-step timing, exit code and previews. lint {workflow} is read-only and catches recipe problems before start.',
    'Each new run freezes its normalized recipe plus engine-managed render.template and agent.promptFile files and verifies them on resume/retry. External command executables/scripts, dependencies and runtime-read inputs are NOT frozen; pin them yourself. Result text labels this boundary, with full hashes and paths in state.executionSnapshot and execution-inputs.json.',
    'outputs lists recent completed runs and their final files (path, bytes, generated time, publish status/path). outputs {runId} shows one run; outputs {runId,file:"digest.md"} returns a redacted bounded preview. file="published:<path>" previews the published copy. Only final files registered on that completed run can be opened; arbitrary workspace paths are rejected.',
  ].join('\n'),
}
export const GENERIC_WORKFLOW_HELP = HELP

const TOOL_DESCRIPTION = [
  'Run a trusted, reusable multi-step workflow from this workspace\'s .generic-workflow/workflows, or inspect/validate one.',
  'START HERE when unsure: action "help" (optional topic: overview, quickstart, authoring, policy, usage) returns short AI-facing guidance. Then list shows recipes and inputs.',
  'Use it when a repeatable task is already defined as a recipe and local work (collecting files, scripts, templates, formatting, saving) should stay on this machine; only the single agent step uses your judgment. Do not use it for one-off tasks, as a wrapper for ordinary shell commands, or for untrusted third-party recipes: command steps execute local code with the user\'s permissions and are not a security sandbox.',
  'Actions: list (read-only); help (read-only guidance); start (workflow, optional inputs); submit (runId, result); status (runId, includes agent usage when reported); retry (runId, only failed step); inspect (runId, bounded trace/timings/previews); lint (workflow, static validation, executes nothing); outputs (no args: recent completed runs; runId: final files/sizes/times/publish paths; runId+file: bounded redacted preview, including "published:<path>").',
  'When a new user asks to automate a repeated task, use help topic=authoring: ask only necessary business questions, draft .generic-workflow/workflows/<name>.json for them, lint it, explain the plan, then start. Command policy "ask" fails closed without an interactive approval channel; never bypass it.',
  'Bounded subagents are off by default. Only use a subagent step when the recipe explicitly declares subagents limits and the user has enabled them in Plugins → Generic Workflow settings; if disabled, SUBAGENTS_DISABLED tells the user what to enable. Never invent child output: only schema-validated structured JSON is returned.',
  'After completion use action "outputs" instead of reading whole generated files into context. Publishing to a custom workspace-relative folder is configured in Plugins → Generic Workflow or per recipe outputs{root,template,overwrite}; the default keeps legacy run-directory behavior.',
  'Each result is bounded by maxBytes and returns only status, next action, necessary workspace-relative paths, and a bounded prompt/preview.',
].join(' ')

export const GENERIC_WORKFLOW_TOOL_PARAMETERS = {
  type: 'object',
  properties: {
    action: {
      type: 'string',
      enum: ACTIONS,
      description: 'Read-only: help, list, lint, inspect, outputs. Run: start, submit, retry, status.',
    },
    workflow: {
      type: 'string',
      description: 'Recipe name from .generic-workflow/workflows/<name>.json. Required for start and lint.',
    },
    inputs: {
      type: 'object',
      additionalProperties: true,
      description: 'Input values keyed by the recipe\'s declared input names. Omit optional inputs to use defaults. Required for start only when the recipe declares required inputs.',
    },
    runId: {
      type: 'string',
      description: 'Run identifier returned by start. Required for submit, status, retry and inspect; runs are resumable from any session using the same workspace.',
    },
    result: {
      type: 'string',
      description: 'Non-empty answer to the paused agent prompt. Required for submit.',
    },
    file: {
      type: 'string',
      description: 'Optional for action "outputs" with runId: exact run-relative final file from that run\'s outputs listing (for example "digest.md"), or "published:<path>" for its redacted published copy. Never an arbitrary workspace path.',
    },
    rememberApproved: {
      type: 'boolean',
      default: false,
      description: 'Only for start/submit/retry: if an interactive approval callback approves this exact command, remember it for this DSH session. Does not approve anything by itself.',
    },
    topic: {
      type: 'string',
      enum: TOPICS,
      default: 'overview',
      description: 'Help topic for action=help.',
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
  for (const field of ['workflow', 'runId', 'result', 'topic', 'file']) {
    if (value[field] !== undefined && typeof value[field] !== 'string') throw new FlowError('INVALID_ARGS', `${field} must be a string`)
  }
  if (value.rememberApproved !== undefined && typeof value.rememberApproved !== 'boolean') throw new FlowError('INVALID_ARGS', 'rememberApproved must be a boolean')
  if (value.inputs !== undefined && (typeof value.inputs !== 'object' || value.inputs === null || Array.isArray(value.inputs))) {
    throw new FlowError('INVALID_ARGS', 'inputs must be an object')
  }
  if ((value.action === 'start' || value.action === 'lint') && typeof value.workflow !== 'string') throw new FlowError('INVALID_ARGS', `${value.action} requires workflow`)
  if (['submit', 'status', 'retry', 'inspect'].includes(value.action) && typeof value.runId !== 'string') {
    throw new FlowError('INVALID_ARGS', `${value.action} requires runId`)
  }
  if (value.action === 'submit' && typeof value.result !== 'string') throw new FlowError('INVALID_ARGS', 'submit requires result')
  if (value.action === 'help' && value.topic !== undefined && !TOPICS.includes(value.topic)) throw new FlowError('INVALID_ARGS', `topic must be one of ${TOPICS.join(', ')}`)
  if (value.file !== undefined && value.action !== 'outputs') throw new FlowError('INVALID_ARGS', 'file is only valid with action "outputs"')
  if (value.file !== undefined && typeof value.runId !== 'string') throw new FlowError('INVALID_ARGS', 'file requires runId with action "outputs"')
  return normalized === undefined ? value : { ...value, maxBytes: normalized }
}

function errorResult(error, maxBytes) {
  const code = error instanceof FlowError ? error.code : (typeof error?.code === 'string' ? error.code : 'INTERNAL_ERROR')
  const message = redactText(error instanceof Error ? error.message : String(error)).replace(/[\r\n]+/g, ' ').trim()
  const next = code === 'RUN_BUSY'
    ? 'Wait for the current call on this run to finish, then retry the same action.'
    : code === 'INVALID_ARGS'
      ? 'Check the required fields and allowed values in the message, then call generic_workflow again.'
      : 'Correct the call or workspace setup described above, then call generic_workflow again.'
  const full = `status: error\ncode: ${code}\nmessage: ${message}\nnext: ${next}`
  return { text: truncateUtf8(full, maxBytes).text, code }
}

/** Read only the provider-reported cumulative buckets DSH already projected for this session. */
function readDshUsage(ctx, session) {
  try {
    // sessionProjections is an optional accelerator: when the owning service
    // is absent or a composition does not inject it, usage degrades honestly.
    const registry = typeof ctx?.get === 'function' ? ctx.get('sessionProjections') : ctx?.sessionProjections
    if (!registry || typeof registry.stateOf !== 'function' || !session) return null
    const state = registry.stateOf(session, 'tokenUsage')
    return state?.totals ?? null
  } catch {
    return null
  }
}

/** Build a plain ToolDefinition matching DSH 0.4.x. No DSH package is imported at runtime. */
export function createGenericWorkflowTool(ctx, configInput) {
  const pluginConfig = normalizePluginConfig(configInput)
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
        if (input.action === 'help') {
          const text = HELP[input.topic ?? 'overview']
          return { text: truncateUtf8(text, maxBytes).text }
        }
        if (!exec?.agent?.session || typeof ctx?.workingDirectory?.get !== 'function') {
          throw new FlowError('WORKSPACE_UNAVAILABLE', 'generic_workflow needs an owning agent session with a working directory')
        }
        const session = exec.agent.session
        const workspace = await prepareWorkspace(ctx.workingDirectory.get(session))
        const sessionId = session.id ?? session.header?.id ?? null
        const runtime = {
          sessionId,
          rememberApproved: input.rememberApproved === true,
          usageSource: 'dsh:tokenUsage',
          readUsage: () => readDshUsage(ctx, session),
          pluginConfig,
          runSubagent: (request) => runNativeSubagent(ctx, exec.agent, request),
        }
        let result
        if (input.action === 'list') result = await listWorkflows({ workspace, maxBytes })
        else if (input.action === 'outputs') {
          result = typeof input.runId === 'string' && typeof input.file === 'string'
            ? await formatOutputPreview({ workspace, runId: input.runId, file: input.file, maxBytes })
            : await formatOutputsList({ workspace, runId: input.runId, maxBytes })
        }
        else if (input.action === 'lint') result = await lintWorkflow({ workspace, workflow: input.workflow, maxBytes, pluginConfig })
        else if (input.action === 'inspect') result = await inspectRunTrace({ workspace, runId: input.runId, maxBytes })
        else if (input.action === 'start') result = await startRun({ workspace, workflow: input.workflow, inputs: input.inputs, maxBytes, signal: exec.signal, ...runtime })
        else if (input.action === 'submit') result = await submitRun({ workspace, runId: input.runId, result: input.result, maxBytes, signal: exec.signal, ...runtime })
        else if (input.action === 'status') result = await getRunStatus({ workspace, runId: input.runId, maxBytes, signal: exec.signal })
        else if (input.action === 'retry') result = await retryRun({ workspace, runId: input.runId, maxBytes, signal: exec.signal, ...runtime })
        else throw new FlowError('INVALID_ARGS', `unsupported action "${input.action}"`)
        return { text: result.text }
      } catch (error) {
        return { text: errorResult(error, maxBytes).text }
      }
    },
  }
}

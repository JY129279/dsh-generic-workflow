/** Strict, dependency-free validation for Generic Workflow recipe documents. */
import path from 'node:path'
import { FlowError } from './errors.js'
import { validateRelative } from './paths.js'

export const WORKFLOW_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/
export const STEP_ID = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/
export const INPUT_NAME = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/
export const MAX_WORKFLOW_BYTES = 256 * 1024
export const MAX_TEMPLATE_BYTES = 1024 * 1024
export const MAX_CONTEXT_FILE_BYTES = 8 * 1024 * 1024
export const MAX_RESULT_BYTES = 1024 * 1024
export const MAX_STEPS = 64
export const DEFAULT_TIMEOUT_MS = 30_000
export const MAX_TIMEOUT_MS = 300_000
export const DEFAULT_AGENT_MAX_BYTES = 4096

const RESERVED_OUTPUT_ROOTS = new Set([
  'state.json', 'lock.json', 'workflow.json', 'agent-prompt.md', 'agent-result.md', 'logs',
])

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function invalid(message) {
  return new FlowError('WORKFLOW_INVALID', message)
}

function allowedKeys(value, keys, label) {
  if (!isRecord(value)) throw invalid(`${label} must be an object`)
  for (const key of Object.keys(value)) {
    if (!keys.includes(key)) throw invalid(`${label} has unknown field "${key}"`)
  }
}

function positiveInt(value, label, { min = 1, max = Number.MAX_SAFE_INTEGER } = {}) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw invalid(`${label} must be an integer from ${min} to ${max}`)
  }
  return value
}

function optionalPositiveInt(value, label, fallback, range) {
  return value === undefined ? fallback : positiveInt(value, label, range)
}

function validateDefault(value, type, label) {
  if (type === 'string' && typeof value !== 'string') throw invalid(`${label} default must be a string`)
  if (type === 'number' && (typeof value !== 'number' || !Number.isFinite(value))) throw invalid(`${label} default must be a finite number`)
  if (type === 'integer' && !Number.isInteger(value)) throw invalid(`${label} default must be an integer`)
  if (type === 'boolean' && typeof value !== 'boolean') throw invalid(`${label} default must be a boolean`)
}

function validateInputValue(value, type, label) {
  if (type === 'string' && typeof value !== 'string') throw new FlowError('INPUT_INVALID', `${label} must be a string`)
  if (type === 'number' && (typeof value !== 'number' || !Number.isFinite(value))) throw new FlowError('INPUT_INVALID', `${label} must be a finite number`)
  if (type === 'integer' && !Number.isInteger(value)) throw new FlowError('INPUT_INVALID', `${label} must be an integer`)
  if (type === 'boolean' && typeof value !== 'boolean') throw new FlowError('INPUT_INVALID', `${label} must be a boolean`)
}

function validateInputsDefinition(raw) {
  if (raw === undefined) return {}
  if (!isRecord(raw)) throw invalid('inputs must be an object')
  const normalized = {}
  for (const [name, spec] of Object.entries(raw)) {
    if (!INPUT_NAME.test(name)) throw invalid(`input name "${name}" must match ${INPUT_NAME}`)
    const label = `inputs.${name}`
    allowedKeys(spec, ['type', 'required', 'default', 'description', 'secret'], label)
    const type = spec.type ?? 'string'
    if (!['string', 'number', 'integer', 'boolean'].includes(type)) {
      throw invalid(`${label}.type must be string, number, integer, or boolean`)
    }
    if (spec.required !== undefined && typeof spec.required !== 'boolean') throw invalid(`${label}.required must be boolean`)
    if (spec.secret !== undefined && typeof spec.secret !== 'boolean') throw invalid(`${label}.secret must be boolean`)
    if (spec.description !== undefined && typeof spec.description !== 'string') throw invalid(`${label}.description must be a string`)
    const hasDefault = Object.hasOwn(spec, 'default')
    if (hasDefault) validateDefault(spec.default, type, label)
    const required = spec.required ?? false
    if (required && hasDefault) throw invalid(`${label} cannot be both required and have a default`)
    normalized[name] = {
      type,
      required,
      ...(hasDefault ? { default: spec.default } : {}),
      ...(spec.description !== undefined ? { description: spec.description } : {}),
      ...(spec.secret === true ? { secret: true } : {}),
    }
  }
  return normalized
}

function validateOutputPath(value, label) {
  const normalized = validateRelative(value, label)
  const first = normalized.split('/')[0]
  if (RESERVED_OUTPUT_ROOTS.has(first)) {
    throw invalid(`${label} may not overwrite Generic Workflow's internal files (${first})`)
  }
  return normalized
}

function validateTemplatePath(value, label) {
  const normalized = validateRelative(value, label)
  if (path.posix.basename(normalized) === '') throw invalid(`${label} must name a file`)
  return normalized
}

function validateStepBase(step, index, seen) {
  if (!isRecord(step)) throw invalid(`steps[${index}] must be an object`)
  if (typeof step.id !== 'string' || !STEP_ID.test(step.id)) throw invalid(`steps[${index}].id must match ${STEP_ID}`)
  if (seen.has(step.id)) throw invalid(`duplicate step id "${step.id}"`)
  seen.add(step.id)
  if (typeof step.type !== 'string') throw invalid(`steps[${index}].type is required`)
  return step.id
}

function validateStep(raw, index) {
  if (!isRecord(raw)) throw invalid(`steps[${index}] must be an object`)
  const type = raw.type
  switch (type) {
    case 'collect': {
      allowedKeys(raw, ['id', 'type', 'from', 'to', 'extensions', 'recursive', 'maxFiles', 'maxFileBytes'], `steps[${index}]`)
      const id = validateStepBase(raw, index, new Set())
      const from = validateRelative(raw.from, `steps.${id}.from`, { allowCurrent: true })
      if (from === '.generic-workflow' || from.startsWith('.generic-workflow/')) {
        throw invalid(`steps.${id}.from may not collect Generic Workflow's internal .generic-workflow directory`)
      }
      const to = validateOutputPath(raw.to, `steps.${id}.to`)
      let extensions = []
      if (raw.extensions !== undefined) {
        if (!Array.isArray(raw.extensions) || raw.extensions.some((ext) => typeof ext !== 'string' || !/^\.[A-Za-z0-9]+$/.test(ext))) {
          throw invalid(`steps.${id}.extensions must be an array like [".md", ".txt"]`)
        }
        extensions = [...new Set(raw.extensions.map((ext) => ext.toLowerCase()))]
      }
      if (raw.recursive !== undefined && typeof raw.recursive !== 'boolean') throw invalid(`steps.${id}.recursive must be boolean`)
      return {
        id, type, from, to, extensions,
        recursive: raw.recursive ?? true,
        maxFiles: optionalPositiveInt(raw.maxFiles, `steps.${id}.maxFiles`, 500, { min: 1, max: 10_000 }),
        maxFileBytes: optionalPositiveInt(raw.maxFileBytes, `steps.${id}.maxFileBytes`, 8 * 1024 * 1024, { min: 1, max: 64 * 1024 * 1024 }),
      }
    }
    case 'render': {
      allowedKeys(raw, ['id', 'type', 'template', 'to'], `steps[${index}]`)
      const id = validateStepBase(raw, index, new Set())
      return {
        id, type,
        template: validateTemplatePath(raw.template, `steps.${id}.template`),
        to: validateOutputPath(raw.to, `steps.${id}.to`),
      }
    }
    case 'write': {
      allowedKeys(raw, ['id', 'type', 'to', 'content'], `steps[${index}]`)
      const id = validateStepBase(raw, index, new Set())
      if (typeof raw.content !== 'string') throw invalid(`steps.${id}.content must be a string template`)
      return { id, type, to: validateOutputPath(raw.to, `steps.${id}.to`), content: raw.content }
    }
    case 'command': {
      allowedKeys(raw, ['id', 'type', 'command', 'args', 'cwd', 'timeoutMs'], `steps[${index}]`)
      const id = validateStepBase(raw, index, new Set())
      if (!Array.isArray(raw.command) || raw.command.length === 0 || raw.command.some((part) => typeof part !== 'string' || part.length === 0)) {
        throw invalid(`steps.${id}.command must be a non-empty string array`)
      }
      const args = raw.args ?? []
      if (!Array.isArray(args) || args.some((part) => typeof part !== 'string')) throw invalid(`steps.${id}.args must be a string array`)
      const cwd = raw.cwd === undefined ? '.' : validateRelative(raw.cwd, `steps.${id}.cwd`, { allowCurrent: true })
      const timeoutMs = optionalPositiveInt(raw.timeoutMs, `steps.${id}.timeoutMs`, DEFAULT_TIMEOUT_MS, { min: 100, max: MAX_TIMEOUT_MS })
      return { id, type, command: [...raw.command], args: [...args], cwd, timeoutMs }
    }
    case 'agent': {
      allowedKeys(raw, ['id', 'type', 'prompt', 'promptFile', 'context', 'maxBytes'], `steps[${index}]`)
      const id = validateStepBase(raw, index, new Set())
      const hasPrompt = raw.prompt !== undefined
      const hasFile = raw.promptFile !== undefined
      if (hasPrompt === hasFile) throw invalid(`steps.${id} needs exactly one of prompt or promptFile`)
      if (hasPrompt && (typeof raw.prompt !== 'string' || raw.prompt.trim().length === 0)) throw invalid(`steps.${id}.prompt must be a non-empty string`)
      if (hasFile && typeof raw.promptFile !== 'string') throw invalid(`steps.${id}.promptFile must be a relative template path`)
      const context = raw.context ?? []
      if (!Array.isArray(context) || context.some((item) => typeof item !== 'string')) throw invalid(`steps.${id}.context must be an array of run-relative file paths`)
      const safeContext = context.map((item, contextIndex) => validateOutputPath(item, `steps.${id}.context[${contextIndex}]`))
      const maxBytes = optionalPositiveInt(raw.maxBytes, `steps.${id}.maxBytes`, DEFAULT_AGENT_MAX_BYTES, { min: 256, max: 65_536 })
      return {
        id, type,
        ...(hasPrompt ? { prompt: raw.prompt } : { promptFile: validateTemplatePath(raw.promptFile, `steps.${id}.promptFile`) }),
        context: safeContext,
        maxBytes,
      }
    }
    default:
      throw invalid(`steps[${index}].type must be collect, render, write, command, or agent`)
  }
}

/**
 * Validate a parsed workflow document and return a normalized copy. Unknown
 * fields are errors so recipe typos fail before any command runs.
 */
export function normalizeWorkflow(raw, { expectedName } = {}) {
  allowedKeys(raw, ['name', 'version', 'description', 'inputs', 'steps'], 'workflow')
  if (typeof raw.name !== 'string' || !WORKFLOW_NAME.test(raw.name)) throw invalid(`workflow name must match ${WORKFLOW_NAME}`)
  if (expectedName !== undefined && raw.name !== expectedName) {
    throw invalid(`workflow name "${raw.name}" does not match file name "${expectedName}"`)
  }
  if (raw.version !== undefined && raw.version !== 1) throw invalid('workflow version must be 1')
  if (raw.description !== undefined && typeof raw.description !== 'string') throw invalid('workflow description must be a string')
  if (!Array.isArray(raw.steps) || raw.steps.length === 0) throw invalid('steps must be a non-empty array')
  if (raw.steps.length > MAX_STEPS) throw invalid(`steps may contain at most ${MAX_STEPS} entries`)
  const seen = new Set()
  const steps = raw.steps.map((step, index) => {
    if (!isRecord(step)) throw invalid(`steps[${index}] must be an object`)
    if (typeof step.id !== 'string' || !STEP_ID.test(step.id)) throw invalid(`steps[${index}].id must match ${STEP_ID}`)
    if (seen.has(step.id)) throw invalid(`duplicate step id "${step.id}"`)
    // Each branch owns its complete allowed-key set; add to `seen` only after
    // that branch accepts the step.
    const normalized = validateStep(step, index)
    seen.add(normalized.id)
    return normalized
  })
  const agents = steps.filter((step) => step.type === 'agent')
  if (agents.length !== 1) throw invalid('a workflow must contain exactly one agent step in this MVP')
  return {
    name: raw.name,
    version: 1,
    ...(raw.description !== undefined ? { description: raw.description } : {}),
    inputs: validateInputsDefinition(raw.inputs),
    steps,
  }
}

/** Resolve declared inputs, applying defaults and rejecting undeclared keys. */
export function resolveInputs(declarations, supplied) {
  if (supplied === undefined) supplied = {}
  if (!isRecord(supplied)) throw new FlowError('INPUT_INVALID', 'inputs must be an object')
  for (const key of Object.keys(supplied)) {
    if (!Object.hasOwn(declarations, key)) throw new FlowError('INPUT_UNKNOWN', `unknown input "${key}"`)
  }
  const values = {}
  const secrets = []
  for (const [name, spec] of Object.entries(declarations)) {
    let value
    if (Object.hasOwn(supplied, name)) {
      value = supplied[name]
      validateInputValue(value, spec.type, `inputs.${name}`)
    } else if (Object.hasOwn(spec, 'default')) {
      value = spec.default
    } else if (spec.required) {
      throw new FlowError('INPUT_REQUIRED', `missing required input "${name}"`)
    } else {
      continue
    }
    values[name] = value
    if (spec.secret === true && String(value).length > 0) secrets.push(String(value))
  }
  return { values, secrets }
}

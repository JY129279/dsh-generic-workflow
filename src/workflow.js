/** Strict, dependency-free validation for Generic Workflow recipe documents. */
import path from 'node:path'
import { FlowError } from './errors.js'
import { validateRelative } from './paths.js'
import { SUBAGENT_MAX_COUNT_LIMIT, SUBAGENT_MAX_CONCURRENCY_LIMIT } from './config.js'
import { normalizeOutputSettings } from './outputs.js'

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
export const DEFAULT_SUBAGENT_MAX_BYTES = 1024
export const MAX_SUBAGENT_MAX_BYTES = 8192
export const DEFAULT_SUBAGENT_TIMEOUT_MS = 120_000
export const MAX_SUBAGENT_TIMEOUT_MS = 600_000
export const MAX_SUBAGENT_SCHEMA_BYTES = 16 * 1024

const SCHEMA_TYPES = ['object', 'array', 'string', 'number', 'integer', 'boolean', 'null']
const SCHEMA_KEYS = ['type', 'oneOf', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'const', 'title', 'description', 'default', 'examples']
const SCHEMA_CONSTRAINT_KEYS = ['properties', 'required', 'additionalProperties', 'items', 'enum', 'const']

const RESERVED_OUTPUT_ROOTS = new Set([
  'state.json', 'lock.json', 'workflow.json', 'execution-inputs.json', 'execution-inputs', 'agent-prompt.md', 'agent-result.md', 'logs',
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
      allowedKeys(raw, ['id', 'type', 'template', 'to', 'final'], `steps[${index}]`)
      const id = validateStepBase(raw, index, new Set())
      if (raw.final !== undefined && typeof raw.final !== 'boolean') throw invalid(`steps.${id}.final must be boolean`)
      return {
        id, type,
        template: validateTemplatePath(raw.template, `steps.${id}.template`),
        to: validateOutputPath(raw.to, `steps.${id}.to`),
        ...(raw.final !== undefined ? { final: raw.final } : {}),
      }
    }
    case 'write': {
      allowedKeys(raw, ['id', 'type', 'to', 'content', 'final'], `steps[${index}]`)
      const id = validateStepBase(raw, index, new Set())
      if (typeof raw.content !== 'string') throw invalid(`steps.${id}.content must be a string template`)
      if (raw.final !== undefined && typeof raw.final !== 'boolean') throw invalid(`steps.${id}.final must be boolean`)
      return { id, type, to: validateOutputPath(raw.to, `steps.${id}.to`), content: raw.content, ...(raw.final !== undefined ? { final: raw.final } : {}) }
    }
    case 'command': {
      allowedKeys(raw, ['id', 'type', 'command', 'args', 'cwd', 'timeoutMs', 'policy'], `steps[${index}]`)
      const id = validateStepBase(raw, index, new Set())
      if (!Array.isArray(raw.command) || raw.command.length === 0 || raw.command.some((part) => typeof part !== 'string' || part.length === 0)) {
        throw invalid(`steps.${id}.command must be a non-empty string array`)
      }
      const args = raw.args ?? []
      if (!Array.isArray(args) || args.some((part) => typeof part !== 'string')) throw invalid(`steps.${id}.args must be a string array`)
      const cwd = raw.cwd === undefined ? '.' : validateRelative(raw.cwd, `steps.${id}.cwd`, { allowCurrent: true })
      const timeoutMs = optionalPositiveInt(raw.timeoutMs, `steps.${id}.timeoutMs`, DEFAULT_TIMEOUT_MS, { min: 100, max: MAX_TIMEOUT_MS })
      let policy
      if (raw.policy !== undefined) {
        if (!['allow', 'ask', 'deny'].includes(raw.policy)) throw invalid(`steps.${id}.policy must be "allow", "ask" or "deny"`)
        policy = raw.policy
      }
      return { id, type, command: [...raw.command], args: [...args], ...(policy !== undefined ? { policy } : {}), cwd, timeoutMs }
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
    case 'subagent': {
      allowedKeys(raw, ['id', 'type', 'task', 'context', 'maxBytes', 'outputSchema', 'timeoutMs'], `steps[${index}]`)
      const id = validateStepBase(raw, index, new Set())
      if (typeof raw.task !== 'string' || raw.task.trim().length === 0) throw invalid(`steps.${id}.task must be a non-empty string template`)
      const context = raw.context ?? []
      if (!Array.isArray(context) || context.some((item) => typeof item !== 'string')) throw invalid(`steps.${id}.context must be an array of run-relative file paths`)
      const safeContext = context.map((item, contextIndex) => validateOutputPath(item, `steps.${id}.context[${contextIndex}]`))
      const maxBytes = optionalPositiveInt(raw.maxBytes, `steps.${id}.maxBytes`, DEFAULT_SUBAGENT_MAX_BYTES, { min: 256, max: MAX_SUBAGENT_MAX_BYTES })
      const timeoutMs = optionalPositiveInt(raw.timeoutMs, `steps.${id}.timeoutMs`, DEFAULT_SUBAGENT_TIMEOUT_MS, { min: 100, max: MAX_SUBAGENT_TIMEOUT_MS })
      if (raw.outputSchema === undefined) throw invalid(`steps.${id}.outputSchema is required for a subagent step`)
      const outputSchema = validateSubagentOutputSchema(raw.outputSchema, `steps.${id}.outputSchema`)
      return { id, type, task: raw.task, context: safeContext, maxBytes, outputSchema, timeoutMs }
    }
    default:
      throw invalid(`steps[${index}].type must be collect, render, write, command, agent, or subagent`)
  }
}

/**
 * Validate a parsed workflow document and return a normalized copy. Unknown
 * fields are errors so recipe typos fail before any command runs.
 */
export function normalizeWorkflow(raw, { expectedName } = {}) {
  allowedKeys(raw, ['name', 'version', 'description', 'inputs', 'commandPolicy', 'subagents', 'outputs', 'steps'], 'workflow')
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
  const subagentSteps = steps.filter((step) => step.type === 'subagent')
  let subagents
  if (raw.subagents !== undefined) {
    allowedKeys(raw.subagents, ['maxCount', 'maxConcurrency'], 'subagents')
    if (raw.subagents.maxCount === undefined || raw.subagents.maxConcurrency === undefined) {
      throw invalid('subagents.maxCount and subagents.maxConcurrency are both required when subagents are declared')
    }
    const maxCount = positiveInt(raw.subagents.maxCount, 'subagents.maxCount', { min: 1, max: SUBAGENT_MAX_COUNT_LIMIT })
    const maxConcurrency = positiveInt(raw.subagents.maxConcurrency, 'subagents.maxConcurrency', { min: 1, max: SUBAGENT_MAX_CONCURRENCY_LIMIT })
    if (subagentSteps.length === 0) throw invalid('subagents may be declared only when the recipe contains at least one subagent step')
    if (subagentSteps.length > maxCount) throw invalid(`recipe declares ${subagentSteps.length} subagent steps but subagents.maxCount is ${maxCount}`)
    subagents = { maxCount, maxConcurrency }
  } else if (subagentSteps.length > 0) {
    throw invalid('subagent steps require an explicit top-level subagents: {maxCount, maxConcurrency} block')
  }
  return {
    name: raw.name,
    version: 1,
    ...(raw.description !== undefined ? { description: raw.description } : {}),
    inputs: validateInputsDefinition(raw.inputs),
    commandPolicy: validateCommandPolicy(raw.commandPolicy),
    ...(subagents !== undefined ? { subagents } : {}),
    ...(raw.outputs !== undefined ? { outputs: normalizeOutputSettings(raw.outputs, { label: 'outputs' }) } : {}),
    steps,
  }
}

/** Optional command guardrails. Missing config means commands ask; `allow` must be explicit. */
export function validateCommandPolicy(raw) {
  if (raw === undefined) return { default: 'ask', rules: [], configured: false }
  if (!isRecord(raw)) throw invalid('commandPolicy must be an object')
  allowedKeys(raw, ['default', 'rules', 'configured'], 'commandPolicy')
  if (raw.configured !== undefined && typeof raw.configured !== 'boolean') throw invalid('commandPolicy.configured must be boolean when present')
  const decision = raw.default ?? 'ask'
  if (!['allow', 'ask', 'deny'].includes(decision)) throw invalid('commandPolicy.default must be "allow", "ask" or "deny"')
  if (raw.rules === undefined) return { default: decision, rules: [], configured: raw.configured ?? true }
  if (!Array.isArray(raw.rules)) throw invalid('commandPolicy.rules must be an array')
  if (raw.rules.length > 64) throw invalid('commandPolicy.rules may contain at most 64 rules')
  const rules = raw.rules.map((rule, index) => {
    const label = `commandPolicy.rules[${index}]`
    if (!isRecord(rule)) throw invalid(`${label} must be an object`)
    allowedKeys(rule, ['decision', 'executable', 'argsAll', 'argsAny'], label)
    if (!['allow', 'ask', 'deny'].includes(rule.decision)) throw invalid(`${label}.decision must be "allow", "ask" or "deny"`)
    const normalizeStrings = (value, field) => {
      const list = typeof value === 'string' ? [value] : value
      if (!Array.isArray(list) || list.length === 0 || list.some((item) => typeof item !== 'string' || item.length === 0)) {
        throw invalid(`${label}.${field} must be a non-empty string or a non-empty string array`)
      }
      return [...list]
    }
    const normalized = { decision: rule.decision }
    if (rule.executable !== undefined) normalized.executable = normalizeStrings(rule.executable, 'executable')
    if (rule.argsAll !== undefined) normalized.argsAll = normalizeStrings(rule.argsAll, 'argsAll')
    if (rule.argsAny !== undefined) normalized.argsAny = normalizeStrings(rule.argsAny, 'argsAny')
    if (!normalized.executable && !normalized.argsAll && !normalized.argsAny) {
      throw invalid(`${label} needs at least one matcher: executable, argsAll or argsAny`)
    }
    return normalized
  })
  return { default: decision, rules, configured: raw.configured ?? true }
}

function scalarMatchesType(value, type) {
  if (type === 'string') return typeof value === 'string'
  if (type === 'number') return typeof value === 'number' && Number.isFinite(value)
  if (type === 'integer') return Number.isInteger(value)
  if (type === 'boolean') return typeof value === 'boolean'
  if (type === 'null') return value === null
  return false
}

function validateSchemaNode(node, label) {
  if (!isRecord(node)) throw invalid(`${label} must be a JSON Schema object`)
  for (const key of Object.keys(node)) {
    if (!SCHEMA_KEYS.includes(key)) {
      throw invalid(`${label}.${key} is not supported by the bounded structured-output subset (supported: type, oneOf, properties, required, additionalProperties, items, enum, const and annotations title/description/default/examples)`)
    }
  }
  for (const annotation of ['title', 'description']) {
    if (node[annotation] !== undefined && typeof node[annotation] !== 'string') throw invalid(`${label}.${annotation} must be a string`)
  }
  if (node.oneOf !== undefined) {
    if (!Array.isArray(node.oneOf) || node.oneOf.length < 2) throw invalid(`${label}.oneOf must contain at least two branches`)
    for (const key of [...SCHEMA_CONSTRAINT_KEYS]) {
      if (node[key] !== undefined) throw invalid(`${label}.${key} is not supported beside oneOf`)
    }
    node.oneOf.forEach((branch, index) => validateSchemaNode(branch, `${label}.oneOf[${index}]`))
    return
  }
  if (node.type !== undefined && !SCHEMA_TYPES.includes(node.type)) throw invalid(`${label}.type must be one of ${SCHEMA_TYPES.join(', ')}`)
  if (node.properties !== undefined) {
    if (node.type !== 'object' || !isRecord(node.properties)) throw invalid(`${label}.properties is only supported on an object schema with an object map`)
    for (const [key, child] of Object.entries(node.properties)) validateSchemaNode(child, `${label}.properties.${key}`)
  }
  if (node.required !== undefined) {
    if (node.type !== 'object' || !Array.isArray(node.required) || node.required.some((key) => typeof key !== 'string')) {
      throw invalid(`${label}.required is only supported on an object schema as a string array`)
    }
    if (new Set(node.required).size !== node.required.length) throw invalid(`${label}.required contains duplicates`)
    for (const key of node.required) {
      if (!isRecord(node.properties) || !Object.hasOwn(node.properties, key)) throw invalid(`${label}.required names undeclared property "${key}"`)
    }
  }
  if (node.additionalProperties !== undefined) {
    if (node.type !== 'object' || typeof node.additionalProperties !== 'boolean') throw invalid(`${label}.additionalProperties is only supported on an object schema as a boolean`)
  }
  if (node.items !== undefined) {
    if (node.type !== 'array') throw invalid(`${label}.items is only supported on an array schema`)
    validateSchemaNode(node.items, `${label}.items`)
  }
  for (const keyword of ['enum', 'const']) {
    if (node[keyword] === undefined) continue
    if (!['string', 'number', 'integer', 'boolean', 'null'].includes(node.type)) {
      throw invalid(`${label}.${keyword} is only supported on a typed scalar schema`)
    }
    const values = keyword === 'enum' ? node.enum : [node.const]
    if (keyword === 'enum' && (!Array.isArray(values) || values.length === 0)) throw invalid(`${label}.enum must be a non-empty scalar array`)
    if (!values.every((value) => scalarMatchesType(value, node.type))) throw invalid(`${label}.${keyword} values must match type ${node.type}`)
  }
}

/** Validate the object-rooted JSON Schema subset the plugin enforces on a subagent's final JSON text. */
export function validateSubagentOutputSchema(schema, label = 'outputSchema') {
  if (utf8Size(JSON.stringify(schema)) > MAX_SUBAGENT_SCHEMA_BYTES) throw invalid(`${label} exceeds ${MAX_SUBAGENT_SCHEMA_BYTES} bytes`)
  validateSchemaNode(schema, label)
  if (schema.type !== 'object' || schema.oneOf !== undefined) throw invalid(`${label} must be an object-rooted schema (type: "object")`)
  return JSON.parse(JSON.stringify(schema))
}

function utf8Size(text) {
  return text === undefined ? 0 : Buffer.byteLength(text, 'utf8')
}

/** Validate a structured result against the bounded object schema; returns field-qualified violations. */
export function validateStructuredValue(value, schema, at = '$') {
  const violations = []
  if (schema.oneOf !== undefined) {
    const valid = schema.oneOf.filter((branch) => validateStructuredValue(value, branch, at).length === 0).length
    if (valid !== 1) violations.push(`${at} must match exactly one oneOf branch (matched ${valid})`)
    return violations
  }
  if (schema.type !== undefined) {
    const ok = schema.type === 'object'
      ? isRecord(value)
      : schema.type === 'array'
        ? Array.isArray(value)
        : scalarMatchesType(value, schema.type)
    if (!ok) {
      violations.push(`${at} must be ${schema.type}`)
      return violations
    }
  }
  if (schema.const !== undefined && value !== schema.const) violations.push(`${at} must equal ${JSON.stringify(schema.const)}`)
  if (schema.enum !== undefined && !schema.enum.includes(value)) violations.push(`${at} must be one of ${JSON.stringify(schema.enum)}`)
  if (schema.type === 'object') {
    const properties = schema.properties ?? {}
    for (const key of schema.required ?? []) {
      if (!Object.hasOwn(value, key)) violations.push(`${at}.${key} is required`)
    }
    for (const [key, child] of Object.entries(properties)) {
      if (Object.hasOwn(value, key)) violations.push(...validateStructuredValue(value[key], child, `${at}.${key}`.replace('$.', '$.')))
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) {
        if (!Object.hasOwn(properties, key)) violations.push(`${at}.${key} is not a declared property`)
      }
    }
  }
  if (schema.type === 'array' && schema.items !== undefined) {
    value.forEach((item, index) => violations.push(...validateStructuredValue(item, schema.items, `${at}[${index}]`)))
  }
  return violations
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

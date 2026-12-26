/** Plugin-instance configuration defaults and strict, dependency-free validation. */
import { FlowError } from './errors.js'
import { normalizeOutputSettings } from './outputs.js'

export const PLUGIN_VERSION = '0.7.0'
export const PLUGIN_NAME = 'dsh-generic-workflow'
export const COMMAND_DECISIONS = ['allow', 'ask', 'deny']
export const SUBAGENT_MAX_COUNT_LIMIT = 4
export const SUBAGENT_MAX_CONCURRENCY_LIMIT = 2
export const USAGE_BUDGET_WARN_LIMIT = 100_000_000

export function defaultPluginConfig() {
  return {
    // Fail closed for commands that a recipe has not explicitly trusted. Existing
    // recipes can opt into the old permissive default with commandPolicy.default:"allow".
    commandPolicy: { default: 'ask', dangerousRules: false },
    // Subagents are off by default. maxCount counts actual provider invocations,
    // including retries, so 2 leaves room for one retry of a single subagent step.
    subagents: { enabled: false, maxCount: 2, maxConcurrency: 1 },
    usage: { observe: true, budgetWarnTokens: null },
    outputs: { enabled: false, root: '.generic-workflow/runs', template: '{{runId}}', overwrite: 'error' },
  }
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function onlyKeys(value, allowed, label) {
  if (!isRecord(value)) throw new FlowError('CONFIG_INVALID', `${label} must be an object`)
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) throw new FlowError('CONFIG_INVALID', `${label} has unknown field "${key}"`)
  }
}

function boolean(value, label, fallback) {
  if (value === undefined) return fallback
  if (typeof value !== 'boolean') throw new FlowError('CONFIG_INVALID', `${label} must be boolean`)
  return value
}

function integerIn(value, label, fallback, min, max) {
  if (value === undefined) return fallback
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new FlowError('CONFIG_INVALID', `${label} must be an integer from ${min} to ${max}`)
  }
  return value
}

/**
 * Normalize `config` passed to apply(ctx, config) or saved by the settings UI.
 * Missing sections/fields use safe defaults: commands ask, subagents off, usage
 * observation on, no budget warning. Command allow is now an explicit opt-in.
 */
export function normalizePluginConfig(raw) {
  if (raw === undefined) return defaultPluginConfig()
  if (!isRecord(raw)) throw new FlowError('CONFIG_INVALID', 'plugin config must be an object')
  onlyKeys(raw, ['commandPolicy', 'subagents', 'usage', 'outputs'], 'config')
  const defaults = defaultPluginConfig()

  const commandRaw = raw.commandPolicy ?? {}
  onlyKeys(commandRaw, ['default', 'dangerousRules'], 'config.commandPolicy')
  const commandDefault = commandRaw.default ?? defaults.commandPolicy.default
  if (!COMMAND_DECISIONS.includes(commandDefault)) {
    throw new FlowError('CONFIG_INVALID', 'config.commandPolicy.default must be "allow", "ask" or "deny"')
  }

  const subagentsRaw = raw.subagents ?? {}
  onlyKeys(subagentsRaw, ['enabled', 'maxCount', 'maxConcurrency'], 'config.subagents')

  const usageRaw = raw.usage ?? {}
  onlyKeys(usageRaw, ['observe', 'budgetWarnTokens'], 'config.usage')
  let budgetWarnTokens = usageRaw.budgetWarnTokens === undefined ? null : usageRaw.budgetWarnTokens
  if (budgetWarnTokens !== null) {
    budgetWarnTokens = integerIn(budgetWarnTokens, 'config.usage.budgetWarnTokens', null, 1, USAGE_BUDGET_WARN_LIMIT)
  }
  const outputs = normalizeOutputSettings(raw.outputs, { label: 'config.outputs', allowEnabled: true })

  return {
    commandPolicy: {
      default: commandDefault,
      dangerousRules: boolean(commandRaw.dangerousRules, 'config.commandPolicy.dangerousRules', defaults.commandPolicy.dangerousRules),
    },
    subagents: {
      enabled: boolean(subagentsRaw.enabled, 'config.subagents.enabled', defaults.subagents.enabled),
      maxCount: integerIn(subagentsRaw.maxCount, 'config.subagents.maxCount', defaults.subagents.maxCount, 1, SUBAGENT_MAX_COUNT_LIMIT),
      maxConcurrency: integerIn(subagentsRaw.maxConcurrency, 'config.subagents.maxConcurrency', defaults.subagents.maxConcurrency, 1, SUBAGENT_MAX_CONCURRENCY_LIMIT),
    },
    usage: {
      observe: boolean(usageRaw.observe, 'config.usage.observe', defaults.usage.observe),
      budgetWarnTokens,
    },
    outputs,
  }
}

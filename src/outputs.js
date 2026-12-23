/** Output-location policy, safe publishing and bounded completed-file access helpers. */
import fs from 'node:fs/promises'
import path from 'node:path'
import { FlowError } from './errors.js'
import { ensureDirInside, ensureWritableInside, realExistingInside, resolveInside, validateRelative } from './paths.js'
import { redactText } from './text.js'

export const DEFAULT_OUTPUT_ROOT = '.generic-workflow/runs'
export const DEFAULT_OUTPUT_TEMPLATE = '{{runId}}'
export const OUTPUT_OVERWRITE_POLICIES = ['error', 'replace', 'version']
export const OUTPUT_TEMPLATE_TOKENS = ['workflow', 'runId', 'date', 'time']

function normalizeTemplate(value, label, errorCode) {
  let normalized
  try {
    normalized = validateRelative(value, label)
  } catch (error) {
    throw new FlowError(errorCode, `${label}: ${error.message}`)
  }
  const seen = []
  const stripped = normalized.replace(/\{\{\s*([^{}]*?)\s*\}\}/g, (_whole, token) => {
    if (!OUTPUT_TEMPLATE_TOKENS.includes(token)) {
      throw new FlowError(errorCode, `${label} uses unknown placeholder {{${token}}}; supported tokens: ${OUTPUT_TEMPLATE_TOKENS.join(', ')}`)
    }
    seen.push(token)
    return ''
  })
  if (stripped.includes('{{') || stripped.includes('}}')) throw new FlowError(errorCode, `${label} contains an unmatched or malformed placeholder`)
  return normalized
}

/**
 * Validate output settings used by plugin config (`allowEnabled:true`) or a
 * recipe's optional outputs block. Paths are always workspace-relative;
 * absolute paths and `..` are rejected. Internal .generic-workflow paths are
 * forbidden except the historical default run directory/template pair.
 */
export function normalizeOutputSettings(raw, { label = 'outputs', allowEnabled = false } = {}) {
  const errorCode = allowEnabled ? 'CONFIG_INVALID' : 'WORKFLOW_INVALID'
  const fail = (message) => new FlowError(errorCode, `${label}: ${message}`)
  const input = raw === undefined ? {} : raw
  if (typeof input !== 'object' || input === null || Array.isArray(input)) throw fail('must be an object')
  const allowed = ['root', 'template', 'overwrite', ...(allowEnabled ? ['enabled'] : [])]
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key)) throw fail(`unknown field "${key}"`)
  }
  if (allowEnabled && input.enabled !== undefined && typeof input.enabled !== 'boolean') throw fail('enabled must be boolean')
  const rootRaw = input.root ?? DEFAULT_OUTPUT_ROOT
  const templateRaw = input.template ?? DEFAULT_OUTPUT_TEMPLATE
  if (typeof rootRaw !== 'string') throw fail('root must be a workspace-relative path string')
  if (typeof templateRaw !== 'string') throw fail('template must be a string')
  let root
  try {
    root = validateRelative(rootRaw, `${label}.root`)
  } catch (error) {
    throw new FlowError(errorCode, `${label}.root: ${error.message}`)
  }
  const template = normalizeTemplate(templateRaw, `${label}.template`, errorCode)
  const overwrite = input.overwrite ?? 'error'
  if (!OUTPUT_OVERWRITE_POLICIES.includes(overwrite)) throw fail(`overwrite must be one of ${OUTPUT_OVERWRITE_POLICIES.join(', ')}`)
  const legacyDefault = root === DEFAULT_OUTPUT_ROOT && template === DEFAULT_OUTPUT_TEMPLATE
  if (!legacyDefault && (root === '.generic-workflow' || root.startsWith('.generic-workflow/'))) {
    throw fail('root must be outside .generic-workflow for a custom destination; only the default .generic-workflow/runs + {{runId}} legacy pair is allowed')
  }
  return {
    ...(allowEnabled ? { enabled: input.enabled ?? false } : {}),
    root,
    template,
    overwrite,
  }
}

/** Render only the four supported output-name tokens; all values are safe path segments. */
export function renderOutputTemplate(template, { workflow, runId, completedAt }) {
  const moment = new Date(completedAt)
  const iso = Number.isFinite(moment.getTime()) ? moment.toISOString() : new Date().toISOString()
  const values = {
    workflow: String(workflow),
    runId: String(runId),
    date: iso.slice(0, 10),
    time: iso.slice(11, 19).replaceAll(':', ''),
  }
  const rendered = template.replace(/\{\{\s*(workflow|runId|date|time)\s*\}\}/g, (_whole, token) => values[token])
  return validateRelative(rendered, 'rendered output directory')
}

async function lstatOrNull(target) {
  try {
    return await fs.lstat(target)
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    throw error
  }
}

/**
 * Choose/create the published directory. Returns the workspace-relative path.
 * New directories use non-recursive mkdir after verified parent creation so
 * concurrent publishers using "error"/"version" cannot silently share a dir.
 */
async function choosePublishedDirectory(workspace, baseRelative, overwrite) {
  const root = await fs.realpath(workspace)
  let candidate = baseRelative
  for (let suffix = 1; suffix <= 1000; suffix++) {
    const absolute = resolveInside(root, candidate, 'published output directory')
    const parent = path.dirname(absolute)
    await ensureDirInside(workspace, parent, 'published output parent')
    const existing = await lstatOrNull(absolute)
    if (existing !== null) {
      if (overwrite === 'error') {
        throw new FlowError('OUTPUT_COLLISION', `published output directory "${candidate}" already exists; use overwrite "version" or "replace", or include {{runId}} in the naming template`)
      }
      if (overwrite === 'version') {
        candidate = `${baseRelative}-${suffix + 1}`
        continue
      }
      if (existing.isSymbolicLink()) {
        throw new FlowError('OUTPUT_PATH_UNSAFE', `published output directory "${candidate}" is a symbolic link; refusing to overwrite through it`)
      }
      if (!existing.isDirectory()) throw new FlowError('OUTPUT_COLLISION', `published output path "${candidate}" exists and is not a directory`)
      return { relative: candidate, absolute: await fs.realpath(absolute), created: false }
    }
    try {
      await fs.mkdir(absolute)
      const real = await fs.realpath(absolute)
      if (!real.startsWith(root + path.sep) && real !== root) throw new FlowError('PATH_ESCAPE', 'published output directory escapes the workspace')
      return { relative: candidate, absolute: real, created: true }
    } catch (error) {
      if (error?.code === 'EEXIST') {
        if (overwrite === 'error') {
          throw new FlowError('OUTPUT_COLLISION', `published output directory "${candidate}" already exists; use overwrite "version" or "replace", or include {{runId}} in the naming template`)
        }
        if (overwrite === 'version') {
          candidate = `${baseRelative}-${suffix + 1}`
          continue
        }
        continue
      }
      throw error
    }
  }
  throw new FlowError('OUTPUT_COLLISION', `could not allocate a unique directory for "${baseRelative}" after 1000 version suffixes`)
}

/**
 * Copy final run artifacts to the configured workspace-relative location.
 * Published text is redacted for declared secrets/common credential shapes;
 * original run artifacts keep their historical behavior. Returns a manifest
 * suitable for state.outputs and the UI/tool readers.
 */
export async function publishFinalOutputs({ workspace, runDir, runId, workflow, completedAt, finalFiles, policy, secrets = [] }) {
  const runRelative = `.generic-workflow/runs/${runId}`
  const rendered = renderOutputTemplate(policy.template, { workflow, runId, completedAt })
  const baseRelative = `${policy.root}/${rendered}`
  if (baseRelative === runRelative) {
    return {
      status: 'same-as-run',
      directory: runRelative,
      completedAt,
      overwrite: policy.overwrite,
      files: finalFiles.map(file => ({ path: file.path, bytes: file.bytes, targetPath: file.workspacePath, originalBytes: file.bytes, redacted: false })),
      message: 'Output location resolves to this run directory; no copy was needed (legacy default behavior).',
    }
  }
  const prepared = []
  for (const file of finalFiles) {
    const source = await realExistingInside(runDir, file.path, `final output ${file.path}`)
    const stat = await fs.stat(source.absolute)
    if (!stat.isFile()) throw new FlowError('OUTPUT_SOURCE_INVALID', `final output ${file.path} is not a regular file`)
    const original = await fs.readFile(source.absolute, 'utf8')
    const safe = redactText(original, secrets)
    prepared.push({ path: file.path, text: safe, originalBytes: Buffer.byteLength(original, 'utf8'), redacted: safe !== original })
  }
  const chosen = await choosePublishedDirectory(workspace, baseRelative, policy.overwrite)
  const written = []
  try {
    for (const file of prepared) {
      const targetRelative = `${chosen.relative}/${file.path}`
      const targetAbsolute = resolveInside(workspace, targetRelative, 'published output file')
      const existing = await lstatOrNull(targetAbsolute)
      if (existing?.isSymbolicLink()) throw new FlowError('OUTPUT_PATH_UNSAFE', `published output file "${targetRelative}" is a symbolic link; refusing to write through it`)
      const destination = await ensureWritableInside(workspace, targetAbsolute, 'published output file')
      await fs.writeFile(destination, file.text, 'utf8')
      written.push({ path: file.path, bytes: Buffer.byteLength(file.text, 'utf8'), targetPath: targetRelative, originalBytes: file.originalBytes, redacted: file.redacted })
    }
  } catch (error) {
    // Roll back only a directory newly created by this call. Existing
    // "replace" directories may contain pre-existing files and are never removed.
    if (chosen.created) {
      for (const file of written.reverse()) await fs.unlink(resolveInside(workspace, file.targetPath)).catch(() => {})
      await fs.rm(chosen.absolute, { recursive: true, force: true }).catch(() => {})
    }
    if (error instanceof FlowError) throw error
    throw new FlowError('OUTPUT_PUBLISH_FAILED', `failed to publish final files: ${error?.message ?? String(error)}`)
  }
  return {
    status: 'published',
    directory: chosen.relative,
    completedAt,
    overwrite: policy.overwrite,
    files: written,
    message: `Published ${written.length} final file(s) to ${chosen.relative}; published copies are redacted for declared secrets and common credential shapes.`,
  }
}

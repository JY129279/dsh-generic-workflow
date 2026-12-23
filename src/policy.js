/** Command guardrails and session-scoped approval memory. No shell involved. */
import fs from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { FlowError } from './errors.js'
import { ensureDirInside, ensureWritableInside, realExistingInside } from './paths.js'

export const DECISIONS = ['allow', 'ask', 'deny']
const STRENGTH = { allow: 1, ask: 2, deny: 3 }

function baseName(value) {
  // Compare by executable basename, normalizing the common Windows suffixes
  // so a rule for "node" also matches "C:\...\node.exe".
  return path.basename(String(value).replaceAll('\\', '/')).toLowerCase().replace(/\.(?:exe|cmd|bat|com)$/, '')
}

/**
 * Matching rules and an explicit step policy both override the recipe default.
 * Among those explicit signals the strongest decision wins: deny > ask > allow.
 * This makes rule declaration order irrelevant to safety: an `allow` rule can
 * whitelist a command against a restrictive default, but it never weakens a
 * matching ask/deny rule or an explicitly stricter step policy.
 *
 * Patterns are literal, case-insensitive tokens: `executable` matches the
 * basename (`*` matches any executable), and each args pattern matches an
 * individual argv token by substring. They are guardrails for trusted recipes,
 * not an operating-system sandbox.
 */
export function evaluateCommandPolicy(workflow, step, executable, args) {
  const cfg = workflow.commandPolicy ?? { default: 'allow', rules: [] }
  const name = baseName(executable)
  const argv = args.map((arg) => String(arg).toLowerCase())
  const matches = []
  const asList = (value) => Array.isArray(value) ? value : [value]
  for (let index = 0; index < cfg.rules.length; index++) {
    const rule = cfg.rules[index]
    const executableMatch = !rule.executable || asList(rule.executable).some((pattern) => {
      const wanted = baseName(pattern)
      return wanted === '*' || wanted === name
    })
    if (!executableMatch) continue
    const allMatch = !rule.argsAll || asList(rule.argsAll).every((pattern) => argv.some((arg) => arg.includes(String(pattern).toLowerCase())))
    const anyMatch = !rule.argsAny || asList(rule.argsAny).some((pattern) => argv.some((arg) => arg.includes(String(pattern).toLowerCase())))
    if (allMatch && anyMatch) {
      matches.push({ decision: rule.decision, source: `commandPolicy.rules[${index}]`, reason: `matched rule ${index + 1} (${rule.decision})` })
    }
  }
  const signals = [...matches]
  if (step.policy) signals.push({ decision: step.policy, source: `steps.${step.id}.policy`, reason: `step policy is ${step.policy}` })
  if (signals.length === 0) {
    const fallback = cfg.default ?? 'allow'
    return { decision: fallback, source: 'commandPolicy.default', reason: `recipe default is ${fallback}` }
  }
  // Keep the earliest signal on ties, but let the strongest decision win.
  return signals.reduce((best, candidate) => STRENGTH[candidate.decision] > STRENGTH[best.decision] ? candidate : best)
}

/** Exact invocation identity: cwd + executable + fully rendered argv. Never stored in plaintext. */
export function approvalFingerprint(cwd, executable, args) {
  return createHash('sha256').update(JSON.stringify(['generic-workflow/approval/v1', cwd, executable, args]), 'utf8').digest('hex')
}

function approvalsRelative(sessionId) {
  const key = createHash('sha256').update(String(sessionId), 'utf8').digest('hex')
  return `.generic-workflow/approvals/${key}.json`
}

export async function isRememberedApproval({ workspace, sessionId, fingerprint }) {
  if (!sessionId) return false
  if (!/^[a-f0-9]{64}$/.test(fingerprint)) return false
  try {
    const located = await realExistingInside(workspace, approvalsRelative(sessionId), 'session approvals')
    const doc = JSON.parse(await fs.readFile(located.absolute, 'utf8'))
    return doc?.version === 1
      && doc.approved !== null && typeof doc.approved === 'object' && !Array.isArray(doc.approved)
      && Object.hasOwn(doc.approved, fingerprint)
  } catch (error) {
    if (error instanceof FlowError) {
      // Missing memory is normal. A link escaping the workspace is not: fail
      // closed and let the caller surface the confinement error.
      if (error.code === 'PATH_NOT_FOUND') return false
      throw error
    }
    // Corrupt or unreadable approval memory is ignored (the human is asked again).
    return false
  }
}

/**
 * Persist only the exact-invocation fingerprint for this session. The command
 * line, executable and argv are deliberately NOT written: they can contain
 * secrets the user did not mark as `secret:true`.
 */
export async function rememberApproval({ workspace, sessionId, fingerprint }) {
  if (!sessionId) return false
  if (!/^[a-f0-9]{64}$/.test(fingerprint)) throw new FlowError('APPROVAL_FINGERPRINT_INVALID', 'approval fingerprint is malformed')
  const dir = path.join(workspace, '.generic-workflow', 'approvals')
  await ensureDirInside(workspace, dir, 'approval directory')
  const file = await ensureWritableInside(workspace, path.join(dir, `${createHash('sha256').update(String(sessionId), 'utf8').digest('hex')}.json`), 'session approvals')
  let doc = { version: 1, updatedAt: null, approved: {} }
  try {
    const current = JSON.parse(await fs.readFile(file, 'utf8'))
    if (current?.version === 1 && current.approved !== null && typeof current.approved === 'object' && !Array.isArray(current.approved)) doc = current
  } catch { /* first approval for this session */ }
  doc.updatedAt = new Date().toISOString()
  doc.approved[fingerprint] = { approvedAt: doc.updatedAt }
  await fs.writeFile(file, `${JSON.stringify(doc, null, 2)}\n`, 'utf8')
  return true
}

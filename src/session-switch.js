/**
 * Conversation-scoped opt-in switch for Generic Workflow.
 *
 * The plugin row is installed profile-wide, but a conversation only uses it
 * when the user turns on its switch. Disabled conversations keep their recipes
 * and runs untouched; the model-facing tool is hidden with a scoped
 * `tools.restrict()` and a Host guard denies any stale direct call.
 *
 * Only the small preference lives under DSH_HOME. Recipes, products, run
 * state and DSH session logs are never rewritten here.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { FlowError } from './errors.js'
import { PLUGIN_NAME } from './config.js'

export const SESSION_SWITCH_VERSION = 1
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const STATE_MAX_BYTES = 64 * 1024

function normalizeSessionId(value) {
  return typeof value === 'string' && SESSION_ID.test(value) ? value : null
}

function readJson(file) {
  try {
    const stat = fs.statSync(file)
    if (!stat.isFile() || stat.size > STATE_MAX_BYTES) return null
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

function normalizeState(parsed) {
  if (parsed?.version !== SESSION_SWITCH_VERSION || typeof parsed?.sessions !== 'object' || parsed.sessions === null || Array.isArray(parsed.sessions)) return {}
  const sessions = {}
  for (const [id, record] of Object.entries(parsed.sessions)) {
    if (!normalizeSessionId(id) || record?.enabled !== true) continue
    sessions[id] = { enabled: true, updatedAt: typeof record.updatedAt === 'string' ? record.updatedAt.slice(0, 40) : null }
  }
  return sessions
}

/** Default DSH-owned, package-external path for the switch records. */
export function defaultSessionSwitchDir() {
  const home = process.env.DSH_HOME && process.env.DSH_HOME.trim().length > 0
    ? process.env.DSH_HOME
    : path.join(os.homedir(), '.dsh')
  return path.join(home, 'generic-workflow')
}

function writeState(file, sessions) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  try {
    fs.writeFileSync(temp, `${JSON.stringify({ version: SESSION_SWITCH_VERSION, plugin: PLUGIN_NAME, sessions }, null, 2)}\n`, 'utf8')
    fs.renameSync(temp, file)
  } catch (error) {
    try { fs.unlinkSync(temp) } catch { /* best-effort cleanup */ }
    throw error
  }
}

/** Read the new state file, migrating the pre-0.5 conversation opt-ins once. */
function readState(file, legacyFile) {
  const current = readJson(file)
  if (current) return normalizeState(current)
  return normalizeState(readJson(legacyFile))
}

export function createSessionSwitch({ ctx, stateDir = defaultSessionSwitchDir(), now = () => new Date() } = {}) {
  const stateFile = path.join(stateDir, 'session-switch.json')
  const legacyFile = path.join(stateDir, 'chat-mode.json')
  let sessions = readState(stateFile, legacyFile)
  const attached = new Map()
  const listeners = []
  let disposed = false

  const getService = (name) => {
    try { return typeof ctx?.get === 'function' ? ctx.get(name) : ctx?.[name] } catch { return undefined }
  }
  const agentFor = (id) => {
    const registry = getService('agents')
    return registry && typeof registry.get === 'function' ? registry.get(id) : undefined
  }
  const enabled = (id) => normalizeSessionId(id) !== null && sessions[id]?.enabled === true

  const attachRestriction = (agent) => {
    if (disposed || !agent?.id || enabled(agent.id) || attached.has(agent.id)) return false
    const tools = agent.ctx?.tools
    if (!tools || typeof tools.restrict !== 'function') return false
    let dispose
    try {
      dispose = tools.restrict({ deny: ['generic_workflow'] })
    } catch {
      return false
    }
    if (typeof dispose !== 'function') return false
    attached.set(agent.id, { agent, dispose })
    return true
  }

  const detachRestriction = (sessionId) => {
    const record = attached.get(sessionId)
    if (!record) return
    attached.delete(sessionId)
    try { record.dispose() } catch { /* the owning agent may already be unwinding */ }
  }

  const attach = (agent) => {
    if (disposed || !agent?.id) return
    if (enabled(agent.id)) {
      detachRestriction(agent.id)
      return
    }
    attachRestriction(agent)
  }

  const persist = () => {
    try {
      writeState(stateFile, sessions)
      return { persisted: true }
    } catch (error) {
      return { persisted: false, warning: `switch applied in memory only: ${String(error?.message ?? error).replace(/[\u0000-\u001f\u007f]+/g, ' ').slice(0, 160)}` }
    }
  }

  const stateOf = (id) => ({ ok: true, sessionId: id, enabled: enabled(id) })

  const onCreated = (payload) => { attach(payload?.agent) }
  const onDisposed = (payload) => { if (payload?.agent?.id) detachRestriction(payload.agent.id) }
  if (typeof ctx?.on === 'function') {
    try { listeners.push(ctx.on('agent/created', onCreated)) } catch { /* optional in headless compositions */ }
    try { listeners.push(ctx.on('agent/disposed', onDisposed)) } catch { /* optional in headless compositions */ }
  }

  // Reattach existing live agents after a plugin hot update.
  const registry = getService('agents')
  if (registry && typeof registry.list === 'function') {
    let live = []
    try { live = registry.list() } catch { live = [] }
    for (const agent of live) attach(agent)
  }

  return {
    stateFile,
    isEnabled: enabled,
    getState(sessionId) {
      const id = normalizeSessionId(sessionId)
      if (!id) throw new FlowError('SESSION_ID_INVALID', 'sessionId is invalid')
      return stateOf(id)
    },
    setEnabled({ sessionId, enabled: next = false } = {}) {
      const id = normalizeSessionId(sessionId)
      if (!id) throw new FlowError('SESSION_ID_INVALID', 'sessionId is invalid')
      if (typeof next !== 'boolean') throw new FlowError('SESSION_TOGGLE_INVALID', 'enabled must be boolean')
      const agent = agentFor(id)
      if (!agent) throw new FlowError('SESSION_NOT_ACTIVE', 'this conversation is not live in the current DSH host; reopen it and retry')
      if (next) {
        sessions[id] = { enabled: true, updatedAt: now().toISOString() }
        detachRestriction(id)
      } else {
        delete sessions[id]
        attachRestriction(agent)
      }
      return { ...stateOf(id), ...persist() }
    },
    /** Test/diagnostic: number of live conversations currently hiding the tool. */
    restrictionCount() { return attached.size },
    dispose() {
      if (disposed) return
      disposed = true
      for (const id of [...attached.keys()]) detachRestriction(id)
      for (const dispose of listeners) {
        try { if (typeof dispose === 'function') dispose() } catch { /* already disposed with plugin context */ }
      }
      listeners.length = 0
    },
  }
}

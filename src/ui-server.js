/**
 * Authenticated same-origin HTTP bridge for the browser settings page.
 * Config writes go through DSH's configEditor (profile patch + reconciliation);
 * updates go through DSH's pluginManager. No custom persistence or downloader.
 */
import { FlowError } from './errors.js'
import { normalizePluginConfig, PLUGIN_NAME, PLUGIN_VERSION } from './config.js'
import { UpdateService } from './updater.js'
import { listCompletedOutputRecords, readCompletedOutput } from './engine.js'

export const UI_API_BASE = '/api/generic-workflow/ui'
export const UI_ROUTES = Object.freeze({
  state: `${UI_API_BASE}/state`,
  config: `${UI_API_BASE}/config`,
  checkUpdates: `${UI_API_BASE}/updates/check`,
  applyUpdate: `${UI_API_BASE}/updates/apply`,
  outputs: `${UI_API_BASE}/outputs`,
  outputContent: `${UI_API_BASE}/outputs/content`,
  chatState: `${UI_API_BASE}/chat/state`,
  chatToggle: `${UI_API_BASE}/chat/toggle`,
  sessionState: `${UI_API_BASE}/session/state`,
  sessionToggle: `${UI_API_BASE}/session/toggle`,
  runConsole: `${UI_API_BASE}/run`,
  runStart: `${UI_API_BASE}/run/start`,
  runStatus: `${UI_API_BASE}/run/status`,
  runCancel: `${UI_API_BASE}/run/cancel`,
  runApproval: `${UI_API_BASE}/run/approval`,
})
const MAX_JSON_BYTES = 16 * 1024

const JSON_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
}

function json(value, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: JSON_HEADERS })
}

async function readJson(request) {
  const declared = Number(request.headers.get('content-length') ?? '0')
  if (Number.isFinite(declared) && declared > MAX_JSON_BYTES) throw new FlowError('REQUEST_TOO_LARGE', 'request body is too large')
  const text = await request.text()
  if (Buffer.byteLength(text, 'utf8') > MAX_JSON_BYTES) throw new FlowError('REQUEST_TOO_LARGE', 'request body is too large')
  if (!text) return {}
  try {
    return JSON.parse(text)
  } catch {
    throw new FlowError('INVALID_JSON', 'request body is not valid JSON')
  }
}

function errorPayload(error) {
  return { ok: false, status: 'error', error: { code: error instanceof FlowError ? error.code : 'INTERNAL_ERROR', message: String(error?.message ?? error).slice(0, 600) } }
}

/**
 * Build the pure operation bridge. Tests can call these methods directly or
 * through the registered Request handlers with fake native services.
 */
export function createUiBridge({ ctx, config, chat = null, runs = null, sessionSwitch = null, fetchImpl = globalThis.fetch, currentVersion = PLUGIN_VERSION, timeoutMs = 10_000 } = {}) {
  let currentConfig = normalizePluginConfig(config)
  const manager = (() => {
    try { return typeof ctx?.get === 'function' ? ctx.get('pluginManager') : ctx?.pluginManager } catch { return undefined }
  })()
  const updates = new UpdateService({ manager, fetchImpl, currentVersion, timeoutMs })
  const workspaceRegistry = (() => {
    try { return typeof ctx?.get === 'function' ? ctx.get('workspaceRegistry') : ctx?.workspaceRegistry } catch { return undefined }
  })()
  const listWorkspaceChoices = () => {
    if (!workspaceRegistry || typeof workspaceRegistry.list !== 'function') return []
    try {
      return workspaceRegistry.list()
        .filter(item => typeof item?.id === 'string' && typeof item?.path === 'string')
        .map(item => ({ id: item.id, title: String(item.title ?? item.id), path: item.path }))
    } catch { return [] }
  }
  const resolveWorkspace = (workspaceId) => {
    const choices = listWorkspaceChoices()
    if (choices.length === 0) throw new FlowError('OUTPUT_WORKSPACE_UNAVAILABLE', 'DSH workspaceRegistry is unavailable or has no registered workspaces; open/register a workspace in DSH first')
    const selected = workspaceId === undefined ? choices[0] : choices.find(item => item.id === workspaceId)
    if (!selected) throw new FlowError('OUTPUT_WORKSPACE_UNKNOWN', `workspaceId "${String(workspaceId)}" is not a registered DSH workspace`)
    return selected
  }

  return {
    updates,
    async getState() {
      return {
        ok: true,
        config: currentConfig,
        meta: {
          name: PLUGIN_NAME,
          version: currentVersion,
          commandDecisions: ['allow', 'ask', 'deny'],
          subagentLimits: { maxCount: [1, 4], maxConcurrency: [1, 2], mode: 'serial' },
        },
        update: await updates.snapshot(),
        workspaces: listWorkspaceChoices(),
      }
    },
    async saveConfig(candidate) {
      try {
        const normalized = normalizePluginConfig(candidate)
        const editor = (() => {
          try { return typeof ctx?.get === 'function' ? ctx.get('configEditor') : ctx?.configEditor } catch { return undefined }
        })()
        const entry = ctx?.fiber?.entry
        if (!editor || typeof editor.edit !== 'function' || !entry) {
          return { ok: false, status: 'error', error: { code: 'CONFIG_UNAVAILABLE', message: 'DSH configEditor is unavailable for this plugin entry; settings were not saved. Configure the plugin row in the profile or use a profile that mounts configEditor.' } }
        }
        await editor.edit(entry, (current) => ({
          ...current,
          commandPolicy: normalized.commandPolicy,
          subagents: normalized.subagents,
          usage: normalized.usage,
          outputs: normalized.outputs,
        }))
        currentConfig = normalized
        return { ok: true, status: 'saved', config: normalized, message: 'Saved to the DSH profile through configEditor. The plugin entry may restart/hot-reload to apply ordinary config fields.' }
      } catch (error) {
        return errorPayload(error)
      }
    },
    async checkUpdates() {
      try {
        return await updates.check()
      } catch (error) {
        return errorPayload(error)
      }
    },
    async applyUpdate(input = {}) {
      const last = updates.lastCheck
      if (!last || last.ok !== true) {
        return { ok: false, status: 'error', code: 'UPDATE_CHECK_REQUIRED', message: 'Check for updates first successfully; nothing was changed.' }
      }
      if (last.status !== 'available') {
        return { ok: false, status: 'error', code: 'UPDATE_NOT_AVAILABLE', message: 'No newer release is available to apply; nothing was changed.' }
      }
      if (input?.version !== last.latestVersion) {
        return { ok: false, status: 'error', code: 'UPDATE_TARGET_MISMATCH', message: `The checked target is ${last.latestVersion}; re-check and confirm that exact version. Nothing was changed.` }
      }
      if (!last.canApply) {
        return { ok: false, status: 'error', code: 'UPDATE_NOT_SUPPORTED', message: last.applyReason ?? 'Native update is not supported for this installation source; nothing was changed.' }
      }
      return updates.applyRegistryUpdate(last.latestVersion, { expectedCurrentVersion: last.currentVersion })
    },
    async listOutputs({ workspaceId, limit = 8 } = {}) {
      try {
        const workspace = resolveWorkspace(workspaceId)
        const runs = await listCompletedOutputRecords({ workspace: workspace.path, limit })
        return { ok: true, workspace: { id: workspace.id, title: workspace.title, path: workspace.path }, runs }
      } catch (error) {
        return errorPayload(error)
      }
    },
    async readOutput({ workspaceId, runId, file, maxBytes = 8192 } = {}) {
      try {
        const workspace = resolveWorkspace(workspaceId)
        const output = await readCompletedOutput({ workspace: workspace.path, runId, file, maxBytes })
        return { ok: true, ...output }
      } catch (error) {
        return errorPayload(error)
      }
    },
    /** Composer switch: only a live conversation with finished recipes gets a visible control. */
    async getChatState({ sessionId } = {}) {
      try {
        if (!chat || typeof chat.getState !== 'function') return { ok: true, visible: false, enabled: false, workflows: [] }
        return chat.getState(sessionId)
      } catch (error) {
        return errorPayload(error)
      }
    },
    async setChatEnabled({ sessionId, enabled } = {}) {
      try {
        if (!chat || typeof chat.setEnabled !== 'function') {
          return { ok: false, status: 'error', error: { code: 'CHAT_MODE_UNAVAILABLE', message: 'the conversation switch is unavailable in this plugin composition' } }
        }
        return chat.setEnabled({ sessionId, enabled })
      } catch (error) {
        return errorPayload(error)
      }
    },
    /** Per-conversation plugin switch: on means the model tool and run console are available. */
    async getSessionSwitch({ sessionId } = {}) {
      try {
        if (!sessionSwitch || typeof sessionSwitch.getState !== 'function') {
          return { ok: false, status: 'error', error: { code: 'SESSION_SWITCH_UNAVAILABLE', message: 'the conversation switch is unavailable in this plugin composition' } }
        }
        return sessionSwitch.getState(sessionId)
      } catch (error) {
        return errorPayload(error)
      }
    },
    async setSessionSwitch({ sessionId, enabled } = {}) {
      try {
        if (!sessionSwitch || typeof sessionSwitch.setEnabled !== 'function') {
          return { ok: false, status: 'error', error: { code: 'SESSION_SWITCH_UNAVAILABLE', message: 'the conversation switch is unavailable in this plugin composition' } }
        }
        return sessionSwitch.setEnabled({ sessionId, enabled })
      } catch (error) {
        return errorPayload(error)
      }
    },
    /** Composer run console: finished recipes, tracked run and real durable progress. */
    async getRunConsole({ sessionId } = {}) {
      try {
        if (!runs || typeof runs.getState !== 'function') return { ok: true, visible: false, workflows: [], run: null }
        return await runs.getState(sessionId)
      } catch (error) {
        return errorPayload(error)
      }
    },
    async startRunFromUi({ sessionId, workflow, inputs } = {}) {
      try {
        if (!runs || typeof runs.start !== 'function') {
          return { ok: false, status: 'error', error: { code: 'RUN_CONSOLE_UNAVAILABLE', message: 'the workflow run console is unavailable in this plugin composition' } }
        }
        return await runs.start({ sessionId, workflow, inputs })
      } catch (error) {
        return errorPayload(error)
      }
    },
    async getUiRunStatus({ sessionId, runId } = {}) {
      try {
        if (!runs || typeof runs.getStatus !== 'function') {
          return { ok: false, status: 'error', error: { code: 'RUN_CONSOLE_UNAVAILABLE', message: 'the workflow run console is unavailable in this plugin composition' } }
        }
        return await runs.getStatus({ sessionId, runId })
      } catch (error) {
        return errorPayload(error)
      }
    },
    async cancelUiRun({ sessionId, runId } = {}) {
      try {
        if (!runs || typeof runs.cancel !== 'function') {
          return { ok: false, status: 'error', error: { code: 'RUN_CONSOLE_UNAVAILABLE', message: 'the workflow run console is unavailable in this plugin composition' } }
        }
        return await runs.cancel({ sessionId, runId })
      } catch (error) {
        return errorPayload(error)
      }
    },
    /** One-shot human decision for a Host-held pending command; never accepts a command or policy from the browser. */
    async decideUiRunApproval({ sessionId, approvalId, approved } = {}) {
      try {
        if (!runs || typeof runs.decideApproval !== 'function') {
          return { ok: false, status: 'error', error: { code: 'RUN_CONSOLE_UNAVAILABLE', message: 'the workflow run console is unavailable in this plugin composition' } }
        }
        return await runs.decideApproval({ sessionId, approvalId, approved })
      } catch (error) {
        return errorPayload(error)
      }
    },
  }
}

/** Register the settings, update, output and conversation-switch routes on DSH's authenticated fetch seam. */
export function registerUiRoutes(uiCtx, { ctx, config, chat, runs, sessionSwitch, fetchImpl, currentVersion = PLUGIN_VERSION, timeoutMs } = {}) {
  const bridge = createUiBridge({ ctx, config, chat, runs, sessionSwitch, fetchImpl, currentVersion, timeoutMs })
  const connection = uiCtx?.connection ?? uiCtx
  if (!connection?.fetch || typeof connection.fetch.register !== 'function') {
    throw new FlowError('UI_CONNECTION_UNAVAILABLE', 'DSH connection.fetch is unavailable; the settings UI routes could not be registered')
  }
  return uiCtx.effect(() => {
    const disposers = []
    const route = (path, methods, handler) => {
      disposers.push(connection.fetch.register({
        path,
        methods,
        requestBody: 'buffered',
        fetch: async (request) => {
          try {
            return await handler(request)
          } catch (error) {
            return json(errorPayload(error), error instanceof FlowError && error.code === 'REQUEST_TOO_LARGE' ? 413 : 400)
          }
        },
      }))
    }
    try {
      route(UI_ROUTES.state, ['GET'], async () => json(await bridge.getState()))
      route(UI_ROUTES.config, ['POST'], async (request) => {
        const body = await readJson(request)
        if (body === null || typeof body !== 'object' || Array.isArray(body) || !Object.hasOwn(body, 'config')) {
          return json({ ok: false, status: 'error', error: { code: 'INVALID_JSON', message: 'request body must be {"config": {...}}' } }, 400)
        }
        return json(await bridge.saveConfig(body.config))
      })
      route(UI_ROUTES.checkUpdates, ['POST'], async (request) => {
        await readJson(request)
        return json(await bridge.checkUpdates())
      })
      route(UI_ROUTES.applyUpdate, ['POST'], async (request) => {
        const body = await readJson(request)
        return json(await bridge.applyUpdate(body))
      })
      route(UI_ROUTES.outputs, ['GET'], async (request) => {
        const params = new URL(request.url).searchParams
        const rawLimit = params.get('limit')
        const limit = rawLimit === null ? 8 : Number(rawLimit)
        return json(await bridge.listOutputs({ workspaceId: params.get('workspaceId') ?? undefined, limit }))
      })
      route(UI_ROUTES.outputContent, ['GET'], async (request) => {
        const params = new URL(request.url).searchParams
        const rawMax = params.get('maxBytes')
        const maxBytes = rawMax === null ? 8192 : Number(rawMax)
        if (!Number.isInteger(maxBytes) || maxBytes < 256 || maxBytes > 32768) return json(errorPayload(new FlowError('INVALID_MAX_BYTES', 'maxBytes for output preview must be an integer from 256 to 32768')), 400)
        return json(await bridge.readOutput({ workspaceId: params.get('workspaceId') ?? undefined, runId: params.get('runId') ?? undefined, file: params.get('file') ?? undefined, maxBytes }))
      })
      route(UI_ROUTES.chatState, ['GET'], async (request) => {
        const params = new URL(request.url).searchParams
        return json(await bridge.getChatState({ sessionId: params.get('sessionId') ?? undefined }))
      })
      route(UI_ROUTES.chatToggle, ['POST'], async (request) => {
        const body = await readJson(request)
        if (body === null || typeof body !== 'object' || Array.isArray(body)) {
          return json({ ok: false, status: 'error', error: { code: 'INVALID_JSON', message: 'request body must be {"sessionId": "...", "enabled": true|false}' } }, 400)
        }
        return json(await bridge.setChatEnabled({ sessionId: body.sessionId, enabled: body.enabled }))
      })
      route(UI_ROUTES.sessionState, ['GET'], async (request) => {
        const params = new URL(request.url).searchParams
        return json(await bridge.getSessionSwitch({ sessionId: params.get('sessionId') ?? undefined }))
      })
      route(UI_ROUTES.sessionToggle, ['POST'], async (request) => {
        const body = await readJson(request)
        if (body === null || typeof body !== 'object' || Array.isArray(body)) {
          return json({ ok: false, status: 'error', error: { code: 'INVALID_JSON', message: 'request body must be {"sessionId": "...", "enabled": true|false}' } }, 400)
        }
        return json(await bridge.setSessionSwitch({ sessionId: body.sessionId, enabled: body.enabled }))
      })
      route(UI_ROUTES.runConsole, ['GET'], async (request) => {
        const params = new URL(request.url).searchParams
        return json(await bridge.getRunConsole({ sessionId: params.get('sessionId') ?? undefined }))
      })
      route(UI_ROUTES.runStart, ['POST'], async (request) => {
        const body = await readJson(request)
        if (body === null || typeof body !== 'object' || Array.isArray(body)) {
          return json({ ok: false, status: 'error', error: { code: 'INVALID_JSON', message: 'request body must be {"sessionId":"...","workflow":"...","inputs":{...}}' } }, 400)
        }
        return json(await bridge.startRunFromUi({ sessionId: body.sessionId, workflow: body.workflow, inputs: body.inputs }))
      })
      route(UI_ROUTES.runStatus, ['GET'], async (request) => {
        const params = new URL(request.url).searchParams
        return json(await bridge.getUiRunStatus({ sessionId: params.get('sessionId') ?? undefined, runId: params.get('runId') ?? undefined }))
      })
      route(UI_ROUTES.runCancel, ['POST'], async (request) => {
        const body = await readJson(request)
        if (body === null || typeof body !== 'object' || Array.isArray(body)) {
          return json({ ok: false, status: 'error', error: { code: 'INVALID_JSON', message: 'request body must be {"sessionId":"...","runId":"..."}' } }, 400)
        }
        return json(await bridge.cancelUiRun({ sessionId: body.sessionId, runId: body.runId }))
      })
      route(UI_ROUTES.runApproval, ['POST'], async (request) => {
        const body = await readJson(request)
        if (body === null || typeof body !== 'object' || Array.isArray(body)) {
          return json({ ok: false, status: 'error', error: { code: 'INVALID_JSON', message: 'request body must be {"sessionId":"...","approvalId":"...","approved":true|false}' } }, 400)
        }
        return json(await bridge.decideUiRunApproval({ sessionId: body.sessionId, approvalId: body.approvalId, approved: body.approved }))
      })
    } catch (error) {
      for (const dispose of disposers) void Promise.resolve(dispose()).catch(() => {})
      throw error
    }
    return () => Promise.all(disposers.map((dispose) => Promise.resolve(dispose()).catch(() => {}))).then(() => undefined)
  }, 'generic-workflow.ui-routes')
}

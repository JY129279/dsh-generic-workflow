/**
 * Authenticated same-origin HTTP bridge for the browser settings page.
 * Config writes go through DSH's configEditor (profile patch + reconciliation);
 * updates go through DSH's pluginManager. No custom persistence or downloader.
 */
import { FlowError } from './errors.js'
import { normalizePluginConfig, PLUGIN_NAME, PLUGIN_VERSION } from './config.js'
import { UpdateService } from './updater.js'

export const UI_API_BASE = '/api/generic-workflow/ui'
export const UI_ROUTES = Object.freeze({
  state: `${UI_API_BASE}/state`,
  config: `${UI_API_BASE}/config`,
  checkUpdates: `${UI_API_BASE}/updates/check`,
  applyUpdate: `${UI_API_BASE}/updates/apply`,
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
export function createUiBridge({ ctx, config, fetchImpl = globalThis.fetch, currentVersion = PLUGIN_VERSION, timeoutMs = 10_000 } = {}) {
  let currentConfig = normalizePluginConfig(config)
  const manager = (() => {
    try { return typeof ctx?.get === 'function' ? ctx.get('pluginManager') : ctx?.pluginManager } catch { return undefined }
  })()
  const updates = new UpdateService({ manager, fetchImpl, currentVersion, timeoutMs })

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
  }
}

/** Register the four routes on DSH's authenticated connection fetch seam. */
export function registerUiRoutes(uiCtx, { ctx, config, fetchImpl, currentVersion = PLUGIN_VERSION, timeoutMs } = {}) {
  const bridge = createUiBridge({ ctx, config, fetchImpl, currentVersion, timeoutMs })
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
    } catch (error) {
      for (const dispose of disposers) void Promise.resolve(dispose()).catch(() => {})
      throw error
    }
    return () => Promise.all(disposers.map((dispose) => Promise.resolve(dispose()).catch(() => {}))).then(() => undefined)
  }, 'generic-workflow.ui-routes')
}

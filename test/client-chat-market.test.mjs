import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { readText, projectRoot } from './helpers.mjs'

const MARKET = '/dsh-market/api/v1'
const SCHEMA = 'dsh-market/update-api/v1'
const PACKAGE = 'dsh-generic-workflow'

async function loadClient() {
  const code = await readText(projectRoot, 'client.js')
  let loaded
  const sandbox = {
    window: { __ModuleLoader__: { load(spec) { loaded = spec } } },
    fetch: async () => { throw new Error('unexpected global fetch') }, setTimeout, clearTimeout,
  }
  vm.runInNewContext(code, sandbox, { filename: 'client.js' })
  const ReactStub = {
    createElement(type, props, ...children) { return { type, props: props ?? {}, children } },
    useState(initial) { return [initial, () => {}] }, useEffect() {}, useRef(value) { return { current: value } }, useCallback(fn) { return fn },
  }
  return loaded.factory(name => (name === 'react' ? ReactStub : undefined))._internals
}

function capabilities(overrides = {}) {
  return {
    schema: SCHEMA, apiVersion: 1, stability: 'beta', marketVersion: '1.88.11', runtime: 'desktop',
    features: { check: true, update: true, progress: true, rollback: true, restart: false, updatesSummary: true },
    endpoints: {
      updates: `${MARKET}/updates`, updatesSummary: `${MARKET}/updates/summary`, operations: `${MARKET}/operations`,
      rollback: `${MARKET}/rollback`, restart: `${MARKET}/restart`,
    },
    ...overrides,
  }
}

function json(value, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })
}

function fakeServer(handler) {
  const calls = []
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url, options })
    return handler(url, options, calls.length)
  }
  return { fetchImpl, calls }
}

async function withCapabilities(handler) {
  return fakeServer(async (url, options, count) => {
    if (url === `${MARKET}/capabilities`) return json(capabilities())
    return handler(url, options, count)
  })
}

test('market client discovers only the documented same-origin v1 contract and never follows untrusted endpoint paths', async () => {
  const { marketCapabilities, marketCheckStatus, marketApplyUpdate } = await loadClient()
  const invalidCapabilities = [
    [404, json({ error: 'nope' }, 404)],
    [200, json({ schema: 'other', apiVersion: 1, features: { check: true }, endpoints: {} })],
    [200, json(capabilities({ endpoints: { updates: 'https://evil.example/updates', operations: `${MARKET}/operations`, rollback: `${MARKET}/rollback` } }))],
    [200, json(capabilities({ endpoints: { updates: `${MARKET}/updates`, operations: '//evil.example/op', rollback: `${MARKET}/rollback` } }))],
    [200, new Response('not json', { status: 200 })],
  ]
  for (const [status, response] of invalidCapabilities) {
    const server = fakeServer(async () => response)
    const before = server.calls.length
    assert.equal(await marketCapabilities(server.fetchImpl), null)
    assert.equal(server.calls.length, before + 1)
    assert.equal(server.calls.at(-1).url, `${MARKET}/capabilities`)
    assert.equal(server.calls.at(-1).options.credentials, 'same-origin')
    assert.equal(server.calls.at(-1).options.cache, 'no-store')
    const checked = await marketCheckStatus({ fetchImpl: server.fetchImpl })
    assert.equal(checked.available, false)
    assert.equal(server.calls.length, before + 2)
    const applied = await marketApplyUpdate({ targetVersion: '0.5.0', fetchImpl: server.fetchImpl, sleepImpl: async () => {} })
    assert.equal(applied.ok, false)
    assert.equal(applied.code, 'UPDATE_MARKET_UNAVAILABLE')
    assert.equal(server.calls.length, before + 3, 'invalid capabilities never authorize a mutation')
  }
  const network = await marketCapabilities(async () => { throw new Error('offline') })
  assert.equal(network, null)
  const caps = await marketCapabilities(async () => json(capabilities()))
  assert.equal(caps.marketVersion, '1.88.11')
  assert.equal(caps.endpoints.updates, `${MARKET}/updates`)
  assert.equal(caps.features.update, true)
})

test('market status check reports available/up-to-date/not-installed/error honestly with same-origin credentials', async () => {
  const { marketCheckStatus } = await loadClient()
  const available = await withCapabilities(async (url, options) => {
    assert.equal(url, `${MARKET}/updates?name=${PACKAGE}&force=1`)
    assert.equal(options.method, 'GET')
    assert.equal(options.credentials, 'same-origin')
    assert.equal(options.cache, 'no-store')
    return json({ schema: SCHEMA, package: { name: PACKAGE, source: 'npm', installedVersion: '0.4.0', latestVersion: '0.5.0', updateAvailable: true, channelSwitch: null } })
  })
  const parsed = await marketCheckStatus({ fetchImpl: available.fetchImpl })
  assert.deepEqual(JSON.parse(JSON.stringify(parsed)), { available: true, status: 'available', installedVersion: '0.4.0', latestVersion: '0.5.0', source: 'npm', updateAvailable: true })
  assert.deepEqual(available.calls.map(call => call.url), [`${MARKET}/capabilities`, `${MARKET}/updates?name=${PACKAGE}&force=1`])

  const current = await withCapabilities(async () => json({ schema: SCHEMA, package: { name: PACKAGE, source: 'npm', installedVersion: '0.5.0', latestVersion: '0.5.0', updateAvailable: false } }))
  assert.equal((await marketCheckStatus({ fetchImpl: current.fetchImpl })).status, 'up-to-date')
  const missing = await withCapabilities(async () => json({ schema: SCHEMA, error: 'plugin is not installed' }, 404))
  assert.equal((await marketCheckStatus({ fetchImpl: missing.fetchImpl })).available, false)
  const forbidden = await withCapabilities(async () => json({ schema: SCHEMA, error: 'untrusted origin' }, 403))
  assert.deepEqual({ ...(await marketCheckStatus({ fetchImpl: forbidden.fetchImpl })), message: 'x' }, { available: true, status: 'error', installedVersion: null, latestVersion: null, message: 'x' })
  const wrongName = await withCapabilities(async () => json({ schema: SCHEMA, package: { name: 'other', installedVersion: '0.4.0', latestVersion: '0.5.0', updateAvailable: true } }))
  assert.equal((await marketCheckStatus({ fetchImpl: wrongName.fetchImpl })).status, 'error')
  const noTarget = await withCapabilities(async () => json({ schema: SCHEMA, package: { name: PACKAGE, installedVersion: '0.4.0', updateAvailable: true } }))
  assert.equal((await marketCheckStatus({ fetchImpl: noTarget.fetchImpl })).status, 'error')
  const noCheck = await fakeServer(async () => json(capabilities({ features: { check: false, update: false, rollback: false } })))
  assert.equal((await marketCheckStatus({ fetchImpl: noCheck.fetchImpl })).available, false)
  assert.equal(noCheck.calls.length, 1)
  const offline = await fakeServer(async url => {
    if (url.endsWith('/capabilities')) return json(capabilities())
    throw new Error('socket closed')
  })
  const failed = await marketCheckStatus({ fetchImpl: offline.fetchImpl })
  assert.equal(failed.available, true)
  assert.equal(failed.status, 'error')
  assert.match(failed.message, /socket closed/)
})

test('market update: POST admits a package-only operation, polls same-origin progress, and classifies hot/restart/mismatch/failure/rollback semantics', async () => {
  const { marketApplyUpdate } = await loadClient()

  const hot = await withCapabilities(async (url, options) => {
    if (url === `${MARKET}/updates`) {
      assert.equal(options.method, 'POST')
      assert.equal(options.credentials, 'same-origin')
      assert.equal(options.cache, 'no-store')
      assert.equal(options.headers['content-type'], 'application/json')
      assert.deepEqual(JSON.parse(options.body), { packageName: PACKAGE }, 'browser never sends a tarball URL, credentials or extra fields')
      return json({ schema: SCHEMA, operation: { schema: SCHEMA, operationId: 'boot-1-update-1', kind: 'update', packageName: PACKAGE, state: 'queued' } }, 202)
    }
    if (url.startsWith(`${MARKET}/operations?operationId=`)) {
      assert.equal(new URL(url, 'http://dsh.local').searchParams.get('operationId'), 'boot-1-update-1')
      assert.equal(options.method, 'GET')
      assert.equal(options.credentials, 'same-origin')
      const poll = hot.calls.filter(call => call.url.startsWith(`${MARKET}/operations`)).length
      if (poll === 1) return json({ schema: SCHEMA, operation: { operationId: 'boot-1-update-1', state: 'running', beforeVersion: '0.4.0', installedVersion: '0.4.0', outcome: { refreshRequired: false, restartRequired: false, rollback: { available: false, state: 'unavailable' } }, failure: null } })
      return json({ schema: SCHEMA, operation: { operationId: 'boot-1-update-1', state: 'succeeded', beforeVersion: '0.4.0', installedVersion: '0.5.0', outcome: { refreshRequired: true, restartRequired: false, rollback: { available: true, state: 'available' } }, failure: null } })
    }
    throw new Error(`unexpected ${url}`)
  })
  const progress = []
  const updated = await marketApplyUpdate({ targetVersion: '0.5.0', expectedVersion: '0.4.0', fetchImpl: hot.fetchImpl, sleepImpl: async () => {}, pollIntervalMs: 0, onProgress: value => progress.push(value.state) })
  assert.equal(updated.ok, true, updated.message)
  assert.equal(updated.status, 'updated-hot')
  assert.equal(updated.from, '0.4.0')
  assert.equal(updated.to, '0.5.0')
  assert.equal(updated.operationId, 'boot-1-update-1')
  assert.equal(updated.rollbackAvailable, true)
  assert.match(updated.message, /hot reload\/refresh was requested and no restart is required/)
  assert.deepEqual(progress, ['running', 'succeeded'])
  assert.equal(hot.calls.length, 4)

  const restart = await withCapabilities(async (url, options) => {
    if (options.method === 'POST') return json({ schema: SCHEMA, operation: { operationId: 'boot-1-update-2', state: 'running' } }, 202)
    return json({ schema: SCHEMA, operation: { operationId: 'boot-1-update-2', state: 'succeeded', beforeVersion: '0.4.0', installedVersion: '0.5.0', outcome: { refreshRequired: false, restartRequired: true, rollback: { available: false } } } })
  })
  const needsRestart = await marketApplyUpdate({ targetVersion: '0.5.0', expectedVersion: '0.4.0', fetchImpl: restart.fetchImpl, sleepImpl: async () => {}, pollIntervalMs: 0 })
  assert.equal(needsRestart.ok, true)
  assert.equal(needsRestart.status, 'restart-required')
  assert.match(needsRestart.message, /restart is required/)

  const mismatch = await withCapabilities(async (url, options) => {
    if (options.method === 'POST') return json({ schema: SCHEMA, operation: { operationId: 'boot-1-update-3', state: 'running' } }, 202)
    return json({ schema: SCHEMA, operation: { operationId: 'boot-1-update-3', state: 'succeeded', beforeVersion: '0.4.0', installedVersion: '0.4.9', outcome: { refreshRequired: true, restartRequired: false, rollback: { available: true } } } })
  })
  const wrong = await marketApplyUpdate({ targetVersion: '0.5.0', fetchImpl: mismatch.fetchImpl, sleepImpl: async () => {}, pollIntervalMs: 0 })
  assert.equal(wrong.ok, false)
  assert.equal(wrong.code, 'UPDATE_VERSION_MISMATCH')
  assert.match(wrong.message, /instead of 0\.5\.0/)

  const failed = await withCapabilities(async (url, options) => {
    if (options.method === 'POST') return json({ schema: SCHEMA, operation: { operationId: 'boot-1-update-4', state: 'running' } }, 202)
    return json({ schema: SCHEMA, operation: { operationId: 'boot-1-update-4', state: 'failed', beforeVersion: '0.4.0', installedVersion: '0.4.0', outcome: { refreshRequired: false, restartRequired: false, rollback: { available: true, state: 'available' } }, failure: { code: 'TARGET_CHANGED', message: 'target changed', retryable: true } } })
  })
  const failure = await marketApplyUpdate({ targetVersion: '0.5.0', fetchImpl: failed.fetchImpl, sleepImpl: async () => {}, pollIntervalMs: 0 })
  assert.equal(failure.ok, false)
  assert.equal(failure.code, 'TARGET_CHANGED')
  assert.equal(failure.rollbackAvailable, true)
  assert.equal(failure.retryable, true)
  assert.match(failure.message, /target changed/)

  for (const [state, code] of [['cancelled', 'UPDATE_CANCELLED'], ['rolled-back', 'UPDATE_ROLLED_BACK']]) {
    const server = await withCapabilities(async (url, options) => {
      if (options.method === 'POST') return json({ schema: SCHEMA, operation: { operationId: 'boot-1-update-5', state: 'running' } }, 202)
      return json({ schema: SCHEMA, operation: { operationId: 'boot-1-update-5', state, beforeVersion: '0.4.0', installedVersion: '0.4.0', outcome: { refreshRequired: false, restartRequired: false, rollback: { available: false } }, failure: null } })
    })
    const result = await marketApplyUpdate({ targetVersion: '0.5.0', fetchImpl: server.fetchImpl, sleepImpl: async () => {}, pollIntervalMs: 0 })
    assert.equal(result.ok, false)
    assert.equal(result.code, code)
  }

  const busy = await withCapabilities(async () => json({ schema: SCHEMA, error: 'another public update operation is already running', failure: { code: 'OPERATION_BUSY', message: 'operation busy', retryable: true } }, 409))
  const refused = await marketApplyUpdate({ targetVersion: '0.5.0', fetchImpl: busy.fetchImpl, sleepImpl: async () => {}, pollIntervalMs: 0 })
  assert.equal(refused.ok, false)
  assert.equal(refused.code, 'OPERATION_BUSY')
  assert.equal(refused.retryable, true)
  assert.equal(busy.calls.length, 2, 'no polling begins for a refused admission')

  const running = await withCapabilities(async (url, options) => {
    if (options.method === 'POST') return json({ schema: SCHEMA, operation: { operationId: 'boot-1-update-6', state: 'running' } }, 202)
    return json({ schema: SCHEMA, operation: { operationId: 'boot-1-update-6', state: 'running', outcome: { rollback: { available: false } } } })
  })
  const timeout = await marketApplyUpdate({ targetVersion: '0.5.0', fetchImpl: running.fetchImpl, sleepImpl: async () => {}, pollIntervalMs: 0, pollAttempts: 2 })
  assert.equal(timeout.ok, false)
  assert.equal(timeout.code, 'UPDATE_STATUS_UNKNOWN')
  assert.equal(timeout.operationId, 'boot-1-update-6')
  assert.equal(running.calls.length, 4, 'capabilities + POST + exactly two progress polls')

  let transient = 0
  const recovering = await withCapabilities(async (url, options) => {
    if (options.method === 'POST') return json({ schema: SCHEMA, operation: { operationId: 'boot-1-update-7', state: 'running' } }, 202)
    transient += 1
    if (transient === 1) throw new Error('connection reset while reloading')
    return json({ schema: SCHEMA, operation: { operationId: 'boot-1-update-7', state: 'succeeded', beforeVersion: '0.4.0', installedVersion: '0.5.0', outcome: { refreshRequired: false, restartRequired: false, rollback: { available: true } } } })
  })
  const recovered = await marketApplyUpdate({ targetVersion: '0.5.0', fetchImpl: recovering.fetchImpl, sleepImpl: async () => {}, pollIntervalMs: 0 })
  assert.equal(recovered.ok, true)
  assert.equal(recovered.status, 'updated-hot')
  assert.match(recovered.message, /no restart required/)

  const unavailable = await fakeServer(async () => json(capabilities({ features: { check: true, update: false, rollback: false } })))
  const noUpdate = await marketApplyUpdate({ targetVersion: '0.5.0', fetchImpl: unavailable.fetchImpl })
  assert.equal(noUpdate.code, 'UPDATE_MARKET_UNAVAILABLE')
  assert.equal(unavailable.calls.length, 1)
})

test('market rollback uses the advertised endpoint and never claims success without the rolled-back state', async () => {
  const { marketRollback } = await loadClient()
  const ok = await withCapabilities(async (url, options) => {
    assert.equal(url, `${MARKET}/rollback`)
    assert.equal(options.method, 'POST')
    assert.equal(options.credentials, 'same-origin')
    assert.equal(options.cache, 'no-store')
    assert.deepEqual(JSON.parse(options.body), { operationId: 'boot-1-update-1' })
    return json({ schema: SCHEMA, operation: { operationId: 'boot-1-update-1', state: 'rolled-back', installedVersion: '0.4.0' } })
  })
  const rolled = await marketRollback({ operationId: 'boot-1-update-1', fetchImpl: ok.fetchImpl })
  assert.equal(rolled.ok, true)
  assert.equal(rolled.status, 'rolled-back')
  assert.equal(rolled.installedVersion, '0.4.0')
  assert.match(rolled.message, /rolled back operation boot-1-update-1; installed version is 0\.4\.0/)
  const refused = await withCapabilities(async () => json({ schema: SCHEMA, error: 'rollback is not available for this operation' }, 409))
  const unavailable = await marketRollback({ operationId: 'boot-1-update-1', fetchImpl: refused.fetchImpl })
  assert.equal(unavailable.ok, false)
  assert.equal(unavailable.code, 'UPDATE_ROLLBACK_FAILED')
  assert.match(unavailable.message, /rollback is not available/)
  const noFeature = await fakeServer(async () => json(capabilities({ features: { check: true, update: true, rollback: false } })))
  assert.equal((await marketRollback({ operationId: 'boot-1-update-1', fetchImpl: noFeature.fetchImpl })).code, 'UPDATE_ROLLBACK_UNAVAILABLE')
  assert.equal(noFeature.calls.length, 1)
  assert.equal((await marketRollback({ operationId: '', fetchImpl: noFeature.fetchImpl })).code, 'UPDATE_ROLLBACK_UNAVAILABLE')
  assert.equal(noFeature.calls.length, 1)
})

test('conversation switch client hides without confirmed finished recipes and exposes accessible on/off bilingual copy', async () => {
  const internals = await loadClient()
  const visible = internals.chatToggleVisible
  assert.equal(visible(null), false)
  assert.equal(visible({ visible: false, workflows: [] }), false)
  assert.equal(visible({ visible: true, workflows: [] }), false, 'visible flag without any workflow must still hide')
  assert.equal(visible({ visible: false, workflows: [{ name: 'digest' }] }), false)
  assert.equal(visible({ visible: true, workflows: 'not-an-array' }), false)
  assert.equal(visible({ visible: true, workflows: [{ name: 'digest' }] }), true)
  // With no live session (and therefore no loaded visible state) the component renders nothing at all.
  assert.equal(internals.GenericWorkflowChatToggle({ sessionId: '' }), null)
  assert.equal(internals.GenericWorkflowChatToggle({}), null)
  for (const key of ['chatSwitchLabel', 'chatOff', 'chatOn', 'chatCount', 'chatHint', 'chatToggleFailed', 'marketTitle', 'marketApply']) {
    assert.equal(typeof internals.zh[key], 'string')
    assert.equal(typeof internals.en[key], 'string')
    assert.ok(internals.zh[key].length > 0 && internals.en[key].length > 0)
  }
  const code = await readText(projectRoot, 'client.js')
  assert.match(code, /conversation\.input\.left/)
  assert.match(code, /role: 'switch'/)
  assert.match(code, /data-generic-workflow-chat/)
  assert.match(code, /marketCheckStatus/)
  assert.ok(!code.includes('authorization'), 'browser market adapter sends no credential headers')
})

/**
 * Update checks against the public GitHub Release feed plus native DSH
 * registry updates. This module never downloads or executes release assets
 * itself and never handles credentials: applying a registry update is
 * delegated to ctx.pluginManager.updateBundle, which validates, installs,
 * reloads and restores the previous version on failure.
 */
import { FlowError } from './errors.js'
import { PLUGIN_NAME, PLUGIN_VERSION } from './config.js'

export const UPDATE_REPOSITORY = 'JY129279/dsh-generic-workflow'

/** Small SemVer parser/comparator for x.y.z[-prerelease]; build metadata is ignored for precedence. */
export function parseVersion(input) {
  if (typeof input !== 'string') return null
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(input.trim())
  if (!match) return null
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]), prerelease: match[4] ? match[4].split('.') : [] }
}

export function compareVersions(left, right) {
  const a = typeof left === 'string' ? parseVersion(left) : left
  const b = typeof right === 'string' ? parseVersion(right) : right
  if (!a || !b) throw new FlowError('VERSION_INVALID', 'cannot compare non-SemVer versions')
  for (const key of ['major', 'minor', 'patch']) {
    if (a[key] !== b[key]) return a[key] > b[key] ? 1 : -1
  }
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0
  if (a.prerelease.length === 0) return 1
  if (b.prerelease.length === 0) return -1
  const length = Math.max(a.prerelease.length, b.prerelease.length)
  for (let index = 0; index < length; index++) {
    const x = a.prerelease[index]
    const y = b.prerelease[index]
    if (x === undefined) return -1
    if (y === undefined) return 1
    if (x === y) continue
    const xNumeric = /^\d+$/.test(x)
    const yNumeric = /^\d+$/.test(y)
    if (xNumeric && yNumeric) return Number(x) > Number(y) ? 1 : -1
    if (xNumeric !== yNumeric) return xNumeric ? -1 : 1
    return x > y ? 1 : -1
  }
  return 0
}

function errorMessage(error) {
  const cause = error?.cause
  return String(error?.message ?? error ?? '') + (cause?.code ? ` (${cause.code})` : '')
}

function classifyNetworkError(error) {
  const code = String(error?.cause?.code ?? error?.code ?? '')
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError' || code === 'UND_ERR_CONNECT_TIMEOUT' || code === 'UND_ERR_HEADERS_TIMEOUT') {
    return { code: 'UPDATE_NETWORK_TIMEOUT', message: 'Update check timed out before GitHub answered. Check connectivity and retry; the installed version was not changed.' }
  }
  if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY|ERR_TLS|DEPTH_ZERO/.test(code)) {
    return { code: 'UPDATE_TLS_FAILED', message: `TLS certificate verification failed (${code}). No insecure download fallback was attempted and the installed version was not changed.` }
  }
  return { code: 'UPDATE_NETWORK_FAILED', message: `Could not reach the public GitHub Release feed (${code || errorMessage(error)}). Check network/proxy settings and retry; the installed version was not changed.` }
}

function cleanReleaseText(value, limit) {
  return typeof value === 'string' ? value.replace(/[\r\n]+/g, ' ').trim().slice(0, limit) : ''
}

function buildNativeSummary(info) {
  if (!info) return { available: false, installedVersion: null, source: null, nativeUpdateMode: null, enabled: false, removable: false }
  return {
    available: true,
    installedVersion: info.version ?? null,
    source: info.source ?? null,
    nativeUpdateMode: info.update ?? null,
    enabled: Boolean(info.enabled),
    removable: Boolean(info.removable),
  }
}

export class UpdateService {
  constructor({ manager = null, fetchImpl = globalThis.fetch, currentVersion = PLUGIN_VERSION, repository = UPDATE_REPOSITORY, timeoutMs = 10_000, now = () => new Date() } = {}) {
    if (parseVersion(currentVersion) === null) throw new FlowError('VERSION_INVALID', `invalid current version ${currentVersion}`)
    this.manager = manager
    this.fetchImpl = fetchImpl
    this.currentVersion = currentVersion
    this.repository = repository
    this.timeoutMs = timeoutMs
    this.now = now
    this.lastCheck = null
  }

  async nativeInfo() {
    if (!this.manager || typeof this.manager.listBundles !== 'function') {
      return { available: false, installedVersion: this.currentVersion, source: null, nativeUpdateMode: null, enabled: true, removable: false, reason: 'DSH pluginManager is unavailable in this composition' }
    }
    try {
      const bundles = await this.manager.listBundles({ names: [PLUGIN_NAME] })
      const info = Array.isArray(bundles) ? bundles.find((item) => item?.name === PLUGIN_NAME) : undefined
      return info ? buildNativeSummary(info) : { available: false, installedVersion: this.currentVersion, source: null, nativeUpdateMode: null, enabled: false, removable: false, reason: 'this bundle is not present in the active DSH profile' }
    } catch (error) {
      return { available: false, installedVersion: this.currentVersion, source: null, nativeUpdateMode: null, enabled: false, removable: false, reason: `DSH pluginManager read failed: ${cleanReleaseText(errorMessage(error), 240)}` }
    }
  }

  async snapshot() {
    return { currentVersion: this.currentVersion, latestCheck: this.lastCheck, native: await this.nativeInfo() }
  }

  async check() {
    const checkedAt = this.now().toISOString()
    const native = await this.nativeInfo()
    const url = `https://api.github.com/repos/${this.repository}/releases/latest`
    let response
    try {
      response = await this.fetchImpl(url, {
        method: 'GET',
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': `generic-workflow/${this.currentVersion}`, 'X-GitHub-Api-Version': '2022-11-28' },
        redirect: 'error',
        signal: AbortSignal.timeout(this.timeoutMs),
      })
    } catch (error) {
      const classified = classifyNetworkError(error)
      this.lastCheck = { ok: false, status: 'error', checkedAt, currentVersion: this.currentVersion, native, error: classified }
      return this.lastCheck
    }
    if (!response.ok) {
      const rateLimited = (response.status === 403 || response.status === 429) && response.headers?.get?.('x-ratelimit-remaining') === '0'
      const error = rateLimited
        ? { code: 'UPDATE_RATE_LIMITED', message: 'GitHub API rate limit reached for this network. Wait for the reset window or retry later; no credentials were sent and the installed version was not changed.' }
        : { code: 'UPDATE_HTTP_FAILED', message: `GitHub Release check returned HTTP ${response.status}. Check the repository/release availability and retry; the installed version was not changed.` }
      this.lastCheck = { ok: false, status: 'error', checkedAt, currentVersion: this.currentVersion, native, error }
      return this.lastCheck
    }
    let release
    try {
      release = await response.json()
    } catch {
      const error = { code: 'UPDATE_INVALID_RELEASE', message: 'GitHub returned a response that was not valid JSON. Nothing was downloaded or changed; retry later.' }
      this.lastCheck = { ok: false, status: 'error', checkedAt, currentVersion: this.currentVersion, native, error }
      return this.lastCheck
    }
    const tag = typeof release?.tag_name === 'string' ? release.tag_name : ''
    const version = parseVersion(tag)
    if (!version || release?.draft === true || release?.prerelease === true) {
      const error = { code: 'UPDATE_INVALID_RELEASE', message: 'The latest GitHub Release has no usable stable SemVer tag (draft/prerelease/invalid tag are not applied automatically). Nothing was changed.' }
      this.lastCheck = { ok: false, status: 'error', checkedAt, currentVersion: this.currentVersion, native, error }
      return this.lastCheck
    }
    const assets = Array.isArray(release.assets)
      ? release.assets
        .filter((asset) => typeof asset?.name === 'string' && typeof asset?.browser_download_url === 'string' && asset.browser_download_url.startsWith('https://'))
        .slice(0, 20)
        .map((asset) => ({ name: cleanReleaseText(asset.name, 160), size: Number.isFinite(asset.size) ? asset.size : null, url: asset.browser_download_url }))
      : []
    const latestVersion = `${version.major}.${version.minor}.${version.patch}${version.prerelease.length ? `-${version.prerelease.join('.')}` : ''}`
    const available = compareVersions(version, this.currentVersion) > 0
    let canApply = false
    let applyReason = null
    if (!available) {
      applyReason = 'No newer release is available.'
    } else if (native.nativeUpdateMode === 'registry') {
      canApply = true
    } else if (native.nativeUpdateMode === 'git') {
      applyReason = 'This is a Git-pinned DSH install. Use the Plugins page Update action so DSH supplies and verifies the pinned commit; this page does not invent a Git spec.'
    } else {
      applyReason = `This installation comes from ${native.source ?? 'a local/unmanaged source'}, not a registry package. DSH native self-update supports registry installs here; update a checkout/dev copy through its own checkout and DSH hot reload. No self-modifying download fallback is attempted.`
    }
    this.lastCheck = {
      ok: true, status: available ? 'available' : 'up-to-date', checkedAt, currentVersion: this.currentVersion, native,
      latestVersion, tag: cleanReleaseText(tag, 80),
      releaseName: cleanReleaseText(release.name, 160),
      releaseUrl: typeof release.html_url === 'string' && release.html_url.startsWith('https://github.com/') ? release.html_url : null,
      publishedAt: typeof release.published_at === 'string' ? release.published_at : null,
      notes: cleanReleaseText(release.body, 1200),
      assets,
      canApply,
      applyReason,
    }
    return this.lastCheck
  }

  /**
   * Apply a newer registry version through DSH's native manager. DSH performs
   * the package check, unload/HMR reload, and automatic restoration on failure.
   */
  async applyRegistryUpdate(targetVersion, { expectedCurrentVersion } = {}) {
    const native = await this.nativeInfo()
    if (!native.available || !this.manager) {
      return { ok: false, status: 'error', code: 'UPDATE_MANAGER_UNAVAILABLE', message: 'DSH pluginManager is unavailable; nothing was changed.' }
    }
    if (expectedCurrentVersion !== undefined && expectedCurrentVersion !== native.installedVersion) {
      return { ok: false, status: 'error', code: 'UPDATE_STALE', message: `Installed version changed to ${native.installedVersion ?? 'unknown'}; re-check updates before applying.` }
    }
    if (native.nativeUpdateMode !== 'registry') {
      return { ok: false, status: 'error', code: 'UPDATE_NOT_SUPPORTED', message: `Native one-click apply is unavailable for this install source (${native.source ?? 'unknown'}). Nothing was changed.` }
    }
    const target = parseVersion(targetVersion)
    if (!target) return { ok: false, status: 'error', code: 'UPDATE_INVALID_TARGET', message: 'Target version must be an exact SemVer; nothing was changed.' }
    if (compareVersions(target, native.installedVersion ?? this.currentVersion) <= 0) {
      return { ok: false, status: 'error', code: 'UPDATE_NOT_NEWER', message: `Target ${targetVersion} is not newer than installed ${native.installedVersion ?? this.currentVersion}; nothing was changed.` }
    }
    try {
      const listed = await this.manager.listVersions(PLUGIN_NAME)
      if (listed?.status !== 'listed') {
        return { ok: false, status: 'error', code: 'UPDATE_VERSION_CHECK_FAILED', message: `DSH could not read available versions (${listed?.problem ?? 'unknown'}: ${cleanReleaseText(listed?.reason, 240) || 'no detail'}). Nothing was changed.` }
      }
      const candidate = listed.versions?.find((item) => item.version === targetVersion)
      if (!candidate) {
        const available = (listed.versions ?? []).slice(0, 8).map((item) => item.version).join(', ') || 'none newer'
        return { ok: false, status: 'error', code: 'UPDATE_VERSION_NOT_LISTED', message: `DSH registry did not list ${targetVersion} as a newer compatible version (listed: ${available}). Nothing was changed.` }
      }
      if (candidate.bundle !== true || candidate.deprecated !== undefined || candidate.incompatible !== undefined) {
        return { ok: false, status: 'error', code: 'UPDATE_UNSAFE_VERSION', message: `Registry version ${targetVersion} is not an acceptable bundle ${candidate.incompatible ? '(incompatible with this DSH)' : candidate.deprecated ? '(deprecated)' : ''}. Nothing was changed.` }
      }
    } catch (error) {
      return { ok: false, status: 'error', code: 'UPDATE_VERSION_CHECK_FAILED', message: `DSH version check failed: ${cleanReleaseText(errorMessage(error), 300)}. Nothing was changed.` }
    }
    try {
      const result = await this.manager.updateBundle(PLUGIN_NAME, targetVersion, {})
      const application = result?.result?.application
      if (application === 'applied' || application === 'restart-required') {
        return {
          ok: true, status: application === 'applied' ? 'updated-hot' : 'restart-required',
          from: result.from, to: result.to, native: result,
          message: application === 'applied'
            ? `Updated ${PLUGIN_NAME} ${result.from} → ${result.to} through DSH pluginManager (native hot reload applied).`
            : `Installed ${PLUGIN_NAME} ${result.from} → ${result.to}; DSH reports a restart is required for this profile.`,
        }
      }
      const restored = result?.restore?.application
      return {
        ok: false, status: 'error', code: 'UPDATE_FAILED',
        message: `DSH native update did not apply ${targetVersion} (step=${result?.step ?? 'unknown'}, application=${application ?? 'unknown'}).${restored ? ` DSH restored the previous version (restore=${restored}).` : ' DSH reports no successful restore; inspect Plugins page before retrying.'}`,
        native: result,
      }
    } catch (error) {
      return { ok: false, status: 'error', code: 'UPDATE_FAILED', message: `DSH native update failed: ${cleanReleaseText(errorMessage(error), 400)}. DSH native update attempts to remove/restore the installed version before reporting failure; re-check status on the Plugins page.` }
    }
  }
}

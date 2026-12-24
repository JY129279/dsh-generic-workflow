#!/usr/bin/env node
/**
 * Build the open-source update artifacts without touching git or publishing.
 *
 *   npm run release:pack
 *
 * Produces under release/ (never packed into the npm tarball):
 *   dsh-generic-workflow-<version>.tgz  versioned GitHub Release asset
 *   dsh-generic-workflow.tgz            stable-named asset for dshmarket's
 *                                       releases/latest/download/<asset> flow
 *   SHA256SUMS.txt                      checksums of both (identical) assets
 *   release-manifest.json               version, integrity, size and hashes
 */
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
const configSource = fs.readFileSync(path.join(root, 'src/config.js'), 'utf8')
const constant = /export const PLUGIN_VERSION = '([^']+)'/.exec(configSource)?.[1]
if (constant !== pkg.version) {
  console.error(`Version mismatch: package.json=${pkg.version}, src/config.js=${constant ?? 'missing'}`)
  process.exit(1)
}
const dest = path.join(root, 'release')
fs.mkdirSync(dest, { recursive: true })

const npmCli = process.env.npm_execpath
const args = ['pack', '--pack-destination', dest, '--json']
const run = npmCli && npmCli.endsWith('.js')
  ? spawnSync(process.execPath, [npmCli, ...args], { cwd: root, encoding: 'utf8' })
  : spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', args, { cwd: root, encoding: 'utf8', shell: process.platform === 'win32' })
if (run.status !== 0) {
  process.stderr.write(run.stderr || run.stdout || 'npm pack failed\n')
  process.exit(run.status ?? 1)
}
let packed
try {
  packed = JSON.parse(run.stdout.slice(run.stdout.indexOf('[')))[0]
} catch {
  process.stderr.write(`Could not parse npm pack output:\n${run.stdout}\n`)
  process.exit(1)
}
if (packed.name !== pkg.name || packed.version !== pkg.version) {
  console.error(`Unexpected pack result: ${packed.name}@${packed.version}`)
  process.exit(1)
}
const versioned = path.join(dest, `${pkg.name}-${pkg.version}.tgz`)
const stable = path.join(dest, `${pkg.name}.tgz`)
if (!fs.existsSync(versioned)) {
  console.error(`npm pack did not create ${versioned}`)
  process.exit(1)
}
fs.copyFileSync(versioned, stable)
const bytes = fs.readFileSync(versioned)
const sha256 = createHash('sha256').update(bytes).digest('hex')
fs.writeFileSync(path.join(dest, 'SHA256SUMS.txt'), `${sha256}  ${path.basename(versioned)}\n${sha256}  ${path.basename(stable)}\n`, 'utf8')
const manifest = {
  name: pkg.name,
  version: pkg.version,
  files: [path.basename(versioned), path.basename(stable)],
  bytes: bytes.length,
  sha256,
  integrity: packed.integrity ?? null,
  entryCount: packed.entryCount ?? null,
  unpackedSize: packed.unpackedSize ?? null,
  sourceCommit: (() => {
    const git = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' })
    return git.status === 0 ? git.stdout.trim() : null
  })(),
  sourceDirty: (() => {
    const git = spawnSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' })
    return git.status === 0 ? git.stdout.trim().length > 0 : null
  })(),
}
fs.writeFileSync(path.join(dest, 'release-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
console.log(`Packed ${pkg.name}@${pkg.version}: ${manifest.entryCount} files, ${manifest.bytes} bytes`)
console.log(`  ${versioned}`)
console.log(`  ${stable}`)
console.log(`  sha256 ${sha256}`)
console.log(`  integrity ${manifest.integrity}`)

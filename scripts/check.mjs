#!/usr/bin/env node
/** Dependency-free syntax and JSON check used by `npm run check`. */
import fs from 'node:fs/promises'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const ignoredDirectories = new Set(['node_modules', '.git', '.work', 'runs', '.tmp'])
const files = []

async function walk(dir) {
  const entries = await fs.readdir(dir, { withFileTypes: true })
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  for (const entry of entries) {
    if (ignoredDirectories.has(entry.name)) continue
    const absolute = path.join(dir, entry.name)
    if (entry.isDirectory()) await walk(absolute)
    else if (entry.isFile()) files.push(absolute)
  }
}

await walk(root)
const scripts = files.filter((file) => /\.(?:js|mjs)$/.test(file))
const jsonFiles = files.filter((file) => file.endsWith('.json'))
for (const file of scripts) {
  const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' })
  if (result.status !== 0) {
    process.stderr.write(`${path.relative(root, file)} failed syntax check\n${result.stderr}`)
    process.exit(1)
  }
}
for (const file of jsonFiles) {
  try {
    JSON.parse(await fs.readFile(file, 'utf8'))
  } catch (error) {
    process.stderr.write(`${path.relative(root, file)} is not valid JSON: ${error.message}\n`)
    process.exit(1)
  }
}
const manifest = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'))
if (manifest.type !== 'module' || manifest.dsh?.bundle?.patch !== './cordis.patch.yml') {
  process.stderr.write('package.json is missing the ESM bundle declaration\n')
  process.exit(1)
}
await fs.access(path.join(root, manifest.dsh.bundle.patch))
console.log(`Syntax OK: ${scripts.length} JavaScript modules checked with node --check`)
console.log(`JSON OK: ${jsonFiles.length} JSON files parsed`)
console.log(`Manifest OK: ${manifest.name}@${manifest.version}, type=module, dsh.bundle.patch=${manifest.dsh.bundle.patch}`)

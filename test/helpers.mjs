import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const tmpRoot = path.join(projectRoot, 'test', '.tmp')
export const nodeExecutable = process.execPath

export async function makeWorkspace(t, prefix = 'case-') {
  await fs.mkdir(tmpRoot, { recursive: true })
  const dir = await fs.mkdtemp(path.join(tmpRoot, prefix))
  t.after(async () => {
    await fs.rm(dir, { recursive: true, force: true })
  })
  return dir
}

export async function put(root, relative, content) {
  const target = path.join(root, ...relative.split('/'))
  await fs.mkdir(path.dirname(target), { recursive: true })
  await fs.writeFile(target, content, 'utf8')
}

export async function readText(root, relative) {
  return fs.readFile(path.join(root, ...relative.split('/')), 'utf8')
}

export async function readJsonFile(file) {
  return JSON.parse(await fs.readFile(file, 'utf8'))
}

// Test recipes that run commands describe a trusted fixture explicitly. Tests for the
// fail-closed default pass { trusted: false } (or omit commandPolicy through put()).
export async function writeWorkflow(workspace, name, definition, { trusted = true } = {}) {
  const policy = trusted ? { commandPolicy: { default: 'allow', rules: [] } } : {}
  await put(workspace, `.generic-workflow/workflows/${name}.json`, `${JSON.stringify({ name, version: 1, ...policy, ...definition }, null, 2)}\n`)
}

export async function readRunState(workspace, runId) {
  return readJsonFile(path.join(workspace, '.generic-workflow', 'runs', runId, 'state.json'))
}

export function bumpScript() {
  return [
    "import fs from 'node:fs/promises'",
    'const [file, label, ...extra] = process.argv.slice(2)',
    'let count = 0',
    "try { count = Number.parseInt(await fs.readFile(file, 'utf8'), 10) || 0 } catch {}",
    'count += 1',
    "await fs.writeFile(file, String(count), 'utf8')",
    'console.log(`${label} count=${count}`)',
    'if (extra.length > 0) console.log(`credential echo: ${extra.join(" ")}`)',
    '',
  ].join('\n')
}

export async function waitFor(predicate, { timeoutMs = 5000, intervalMs = 15 } = {}) {
  const started = Date.now()
  for (;;) {
    if (await predicate()) return
    if (Date.now() - started > timeoutMs) throw new Error('timed out waiting for condition')
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }
}

export const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds))

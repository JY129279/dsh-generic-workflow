/** Path confinement for every engine-managed read and write. */
import fs from 'node:fs/promises'
import path from 'node:path'
import { FlowError } from './errors.js'

export function toPosix(value) {
  return value.split(path.sep).join('/')
}

/** Lexical containment check; both arguments must be absolute lexical paths. */
export function isWithin(root, target) {
  const relative = path.relative(root, target)
  return relative === '' || (
    relative !== '..'
    && !relative.startsWith(`..${path.sep}`)
    && !path.isAbsolute(relative)
  )
}

/**
 * Validate a recipe-relative path. Absolute paths, drive/UNC paths, `..`,
 * NUL, and NTFS alternate-data-stream colons are rejected before any FS call.
 * Returns a forward-slash relative path safe to store in metadata.
 */
export function validateRelative(value, label, options = {}) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new FlowError('INVALID_PATH', `${label} must be a non-empty relative path`)
  }
  if (value.includes('\0')) {
    throw new FlowError('INVALID_PATH', `${label} contains a NUL byte`)
  }
  if (
    value.startsWith('/') || value.startsWith('\\')
    || path.isAbsolute(value) || path.win32.isAbsolute(value)
    || /^[A-Za-z]:/.test(value)
  ) {
    throw new FlowError('PATH_ESCAPE', `${label} must be relative, not absolute`)
  }
  const parts = value.replace(/\\/g, '/').split('/')
  const clean = []
  for (const part of parts) {
    if (part === '' || part === '.') continue
    if (part === '..') throw new FlowError('PATH_ESCAPE', `${label} may not contain '..'`)
    if (part.includes(':')) throw new FlowError('PATH_ESCAPE', `${label} contains a disallowed ':' segment`)
    if (/[. ]$/.test(part)) throw new FlowError('INVALID_PATH', `${label} contains a segment ending in a dot or space`)
    clean.push(part)
  }
  if (clean.length === 0) {
    if (options.allowCurrent) return '.'
    throw new FlowError('INVALID_PATH', `${label} must name a path below its root`)
  }
  return clean.join('/')
}

/** Resolve a validated relative path under an absolute lexical base. */
export function resolveInside(base, relative, label = 'path') {
  const normalized = validateRelative(relative, label, { allowCurrent: true })
  const root = path.resolve(base)
  const target = path.resolve(root, normalized)
  if (!isWithin(root, target)) throw new FlowError('PATH_ESCAPE', `${label} escapes its allowed root`)
  return target
}

/** Resolve an existing path and prove its real target is still inside base. */
export async function realExistingInside(base, relative, label = 'path') {
  const root = await fs.realpath(base)
  const lexical = resolveInside(root, relative, label)
  let real
  try {
    real = await fs.realpath(lexical)
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      throw new FlowError('PATH_NOT_FOUND', `${label} does not exist: ${relative}`)
    }
    throw error
  }
  if (!isWithin(root, real)) throw new FlowError('PATH_ESCAPE', `${label} resolves outside its allowed root`)
  return { absolute: real, root, relative: toPosix(path.relative(root, real)) }
}

/**
 * Find the deepest existing ancestor (including target itself) and prove it
 * resolves inside base. This runs before mkdir/write so a symlink that points
 * outside is rejected without creating anything through it.
 */
async function assertExistingAncestorsInside(root, target, label) {
  let cursor = target
  for (;;) {
    if (!isWithin(root, cursor)) throw new FlowError('PATH_ESCAPE', `${label} escapes its allowed root`)
    try {
      const real = await fs.realpath(cursor)
      if (!isWithin(root, real)) throw new FlowError('PATH_ESCAPE', `${label} resolves outside its allowed root through a link`)
      return
    } catch (error) {
      if (!error || error.code !== 'ENOENT') throw error
    }
    if (cursor === root) throw new FlowError('PATH_NOT_FOUND', `${label}: allowed root does not exist`)
    cursor = path.dirname(cursor)
  }
}

/** Create a directory under base only after its real ancestry is verified. */
export async function ensureDirInside(base, absoluteTarget, label = 'directory') {
  const root = await fs.realpath(base)
  const target = path.resolve(absoluteTarget)
  if (!isWithin(root, target)) throw new FlowError('PATH_ESCAPE', `${label} escapes its allowed root`)
  await assertExistingAncestorsInside(root, target, label)
  await fs.mkdir(target, { recursive: true })
  const real = await fs.realpath(target)
  if (!isWithin(root, real)) throw new FlowError('PATH_ESCAPE', `${label} resolves outside its allowed root`)
  return real
}

/**
 * Verify that a file path can be written under base, creating only verified
 * parent directories. A pre-existing file is allowed only if its real target
 * stays inside base (blocks symlink redirection).
 */
export async function ensureWritableInside(base, absoluteTarget, label = 'output') {
  const root = await fs.realpath(base)
  const target = path.resolve(absoluteTarget)
  if (!isWithin(root, target)) throw new FlowError('PATH_ESCAPE', `${label} escapes its allowed root`)
  await assertExistingAncestorsInside(root, target, label)
  try {
    const real = await fs.realpath(target)
    if (!isWithin(root, real)) throw new FlowError('PATH_ESCAPE', `${label} resolves outside its allowed root`)
    const stat = await fs.stat(real)
    if (!stat.isFile()) throw new FlowError('INVALID_PATH', `${label} exists and is not a regular file`)
    return real
  } catch (error) {
    if (!error || error.code !== 'ENOENT') throw error
  }
  const parent = path.dirname(target)
  await fs.mkdir(parent, { recursive: true })
  const realParent = await fs.realpath(parent)
  if (!isWithin(root, realParent)) throw new FlowError('PATH_ESCAPE', `${label} resolves outside its allowed root`)
  return path.join(realParent, path.basename(target))
}

import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import path from 'node:path'
import { git } from './git.mjs'
import { sameKey, writeJsonAtomic } from './reuse.mjs'

// The project-wide store of passing steps (plan 036): any task's run reuses a step whose key
// (content, command, toolchain) equals one that passed before. It sits in the git common
// directory, so every worktree shares it and no tree hash sees it.
export const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000
const TEMP_AGE_MS = 60_000
const NAME = 'fullstack-verify-cache'

// The store directory, or undefined outside a git repository.
export function cacheDir(root) {
  const run = git(root, ['rev-parse', '--git-common-dir'])
  return run.ok ? path.join(path.resolve(root, run.out.trim()), NAME) : undefined
}

const fileFor = (dir, pkgDir, name, key) => {
  const id = createHash('sha256').update(JSON.stringify({ pkgDir, name, key })).digest('hex')
  return path.join(dir, `${id}.json`)
}

// Writes a passing, reusable step; returns whether it did. A failed write only costs a later miss.
export function writeCached(dir, pkgDir, name, entry, origin) {
  if (entry?.ok !== true || entry.reusable !== true) return false
  try {
    mkdirSync(dir, { recursive: true })
    writeJsonAtomic(fileFor(dir, pkgDir, name, entry.key), { pkgDir, name, entry, origin })
    return true
  } catch {
    return false
  }
}

// A step's last passing duration lives beside the entries, one small file per package step, so
// two runs never rewrite a shared file. The sweep below bounds them like any entry.
const durationFile = (dir, pkgDir, name) => {
  const id = createHash('sha256').update(JSON.stringify({ pkgDir, name })).digest('hex')
  return path.join(dir, `d-${id.slice(0, 32)}.json`)
}

export function writeDuration(dir, pkgDir, name, ms) {
  try {
    mkdirSync(dir, { recursive: true })
    writeJsonAtomic(durationFile(dir, pkgDir, name), { pkgDir, name, ms })
    return true
  } catch {
    return false
  }
}

// Forgets the duration: a step stopped at its scaled limit runs under the fixed one next time,
// or a suite that grew past three times its last pass would be stopped there on every run.
export function clearDuration(dir, pkgDir, name) {
  try {
    rmSync(durationFile(dir, pkgDir, name), { force: true })
  } catch {
    // A busy file: the next timeout tries again.
  }
}

// The milliseconds the step's last pass took, or undefined when none is recorded.
export function readDuration(dir, pkgDir, name) {
  try {
    const { ms } = JSON.parse(readFileSync(durationFile(dir, pkgDir, name), 'utf8'))
    return Number.isFinite(ms) && ms >= 0 ? ms : undefined
  } catch {
    return undefined
  }
}

// A hung step is stopped at three times its last pass (plan 037), never under the floor and
// never over the fixed limit; with no earlier pass the fixed limit stands.
export const FLOOR_MS = 5 * 60_000
export const limitFor = (fixed, last, floor = FLOOR_MS) =>
  last === undefined ? fixed : Math.min(fixed, Math.max(floor, 3 * last))

// Deletes entries past the age limit and temp files a failed rename left; returns how many.
// Content never looked up again is never read, so only this sweep keeps the store bounded.
export function sweepCache(dir, now = Date.now()) {
  let removed = 0
  let names = []
  try {
    names = readdirSync(dir)
  } catch {
    return 0
  }
  for (const name of names) {
    const file = path.join(dir, name)
    try {
      const age = now - statSync(file).mtimeMs
      const stale = name.endsWith('.tmp') ? age > TEMP_AGE_MS : age > MAX_AGE_MS
      if (!stale || !/\.(json|tmp)$/.test(name)) continue
      rmSync(file, { force: true })
      removed++
    } catch {
      // Busy or already gone: the next run's sweep tries again.
    }
  }
  return removed
}

// `{ entry, origin }` for an equal key, else undefined. An expired entry is removed on the way;
// a removal that fails (a busy file on Windows) is still a miss, never an error.
export function readCached(dir, pkgDir, name, key, now = Date.now(), remove = rmSync) {
  const file = fileFor(dir, pkgDir, name, key)
  let data
  try {
    data = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return undefined
  }
  const age = now - Date.parse(data?.origin?.finishedAt ?? '')
  if (!(age <= MAX_AGE_MS)) {
    try {
      remove(file, { force: true })
    } catch {
      // The sweep removes it later.
    }
    return undefined
  }
  if (data.entry?.ok !== true || !sameKey(data.entry.key, key)) return undefined
  return { entry: data.entry, origin: data.origin }
}

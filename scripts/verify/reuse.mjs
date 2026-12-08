import { createHash } from 'node:crypto'
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { git } from './git.mjs'
import { e2eClosure } from './graph.mjs'
import { MISSING } from './toolchain.mjs'

// The steps whose passing result a later run may reuse. `migrate` is not one of them: it
// prepares the database the e2e run uses, so it runs exactly when a testE2e step runs.
export const KEYED = ['contract', 'check', 'testDb', 'testE2e']
const RESULT_FILES = ['verify.json', 'verify-partial.json']
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

const hashAt = (root, tree, file) => {
  const run = git(root, ['rev-parse', '--verify', '--quiet', `${tree}:${file}`])
  return run.ok ? run.out.trim() : MISSING
}

// A step's key leaves out what the step cannot read (plan 037):
// - package docs (`.doc/`, package-root `*.md`) for every step but `check`, whose format gate
//   reads every file;
// - `tests/` of a package another suite only builds or starts.
const isDoc = (file) => file.startsWith('.doc/') || (!file.includes('/') && file.endsWith('.md'))
const isTest = (file) => file.startsWith('tests/')

// The three hashes of one package in one tree: `full` (the subtree), `code` (no docs) and
// `built` (no docs, no tests). A package absent from the tree is `missing` in all three.
function variants(root, tree, dir) {
  const full = hashAt(root, tree, dir)
  const listing = () => git(root, ['ls-tree', '-r', '-z', `${tree}:${dir}`])
  const list = full === MISSING ? { ok: false } : listing()
  if (!list.ok) return { full: MISSING, code: MISSING, built: MISSING }
  const code = createHash('sha256')
  const built = createHash('sha256')
  for (const line of list.out.split('\0')) {
    const file = line.slice(line.indexOf('\t') + 1)
    if (line === '' || isDoc(file)) continue
    code.update(`${line}\n`)
    if (!isTest(file)) built.update(`${line}\n`)
  }
  return { full, code: code.digest('hex'), built: built.digest('hex') }
}

// The key covers tracked and untracked tree content only, not environment variables (e.g.
// `E2E_BASE_URL`, `NODE_OPTIONS`, `PYTEST_ADDOPTS`), git-ignored files the suites read (`.env*`)
// or global tools other than the runtimes in `toolchain`. After changing any of them, run without
// `--reuse`. No Base (plan 036): a result depends on the bytes, not on the branch point, so it
// is shared across tasks. Builds `keyOf(pkg, name)` for one tree. `isServer` says which packages
// are servers: the shared inputs include every server's contract file, the frontends' types.
export function keyFactory(root, tree, packages, isServer, toolchain) {
  const dirs = packages.map((pkg) => pkg.dir).sort()
  const subtree = Object.fromEntries(dirs.map((dir) => [dir, variants(root, tree, dir)]))
  const hashFor = (pkg, name, dir) => {
    if (name === 'check') return subtree[dir].full
    return dir === pkg.dir ? subtree[dir].code : subtree[dir].built
  }
  const shared = [
    'docker-compose.yml',
    'db',
    '.fullstack/catalog.yaml',
    '.editorconfig',
    ...packages
      .filter((pkg) => isServer(pkg))
      .map((pkg) => `${pkg.dir}/openapi.json`)
      .sort(),
  ]
  const digest = createHash('sha256')
  for (const file of shared) digest.update(`${file}=${hashAt(root, tree, file)}\n`)
  const sharedHash = digest.digest('hex')
  return (pkg, name) => {
    // An e2e suite builds or starts other packages: every package unless it declares which.
    const own = name === 'testE2e' ? e2eClosure(packages, pkg.dir) : [pkg.dir]
    return {
      packages: Object.fromEntries(own.map((dir) => [dir, hashFor(pkg, name, dir)])),
      shared: sharedHash,
      command: pkg.commands[name],
      toolchain,
    }
  }
}

// A package missing from the tree would match `missing` forever, so such a key is never reusable.
export const completeKey = (key) =>
  [...Object.values(key.packages), ...Object.values(key.toolchain ?? {})].every(
    (part) => part !== MISSING,
  )

export const sameKey = (a, b) =>
  a !== undefined && b !== undefined && JSON.stringify(a) === JSON.stringify(b)

// The earlier results in the output directory; an unreadable or missing file is no source.
export function readSources(outDir) {
  const sources = []
  for (const file of RESULT_FILES) {
    try {
      const data = JSON.parse(readFileSync(path.join(outDir, file), 'utf8'))
      if (isObject(data) && isObject(data.packages)) sources.push({ file, data })
    } catch {
      // No such run yet, or a torn file.
    }
  }
  return sources
}

// The most recent passing, reusable step with an equal key, as `{ entry, file, finishedAt }`.
export function findReusable(sources, pkgDir, name, key) {
  let best
  for (const { file, data } of sources) {
    const entry = data.packages[pkgDir]?.[name]
    if (entry?.ok !== true || entry.reusable !== true || !sameKey(entry.key, key)) continue
    const finishedAt = entry.finishedAt ?? data.finishedAt ?? ''
    if (best === undefined || finishedAt > best.finishedAt) best = { entry, file, finishedAt }
  }
  return best
}

// The earlier partial file's step entries that `produced` (this run's packages) does not hold,
// marked carried, in whatever package they sit: a backend run, then a frontend run that only
// re-runs the server's `migrate`, still leaves the backend's other steps for a later full run.
export function carriedPackages(outDir, produced) {
  const carried = {}
  const earlier = readSources(outDir).find((source) => source.file === 'verify-partial.json')
  for (const [dir, steps] of Object.entries(earlier?.data.packages ?? {})) {
    if (!isObject(steps)) continue
    for (const [name, entry] of Object.entries(steps)) {
      if (!isObject(entry) || produced[dir]?.[name] !== undefined) continue
      ;(carried[dir] ??= {})[name] = { ...entry, carried: true }
    }
  }
  return carried
}

// Temp file, then rename: a reader sees the old file or the new one, never half of one.
export function writeJsonAtomic(file, value) {
  const temp = `${file}.${process.pid}.tmp`
  writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`)
  renameSync(temp, file)
}

// The packages a package's e2e suite builds or starts, from the project-written `e2eDependsOn`
// in .fullstack/catalog.yaml (plan 036). A package with no declaration covers every package,
// today's breadth, so an undeclared project loses nothing; that holds through a closure for a
// package with its own e2e suite. One without a suite (an API) is a leaf.

// Sorted directories: the package itself and its declared packages, transitively.
export function e2eClosure(packages, dir) {
  const byDir = new Map(packages.map((pkg) => [pkg.dir, pkg]))
  const every = packages.map((pkg) => pkg.dir).sort()
  const seen = new Set()
  const pending = [dir]
  while (pending.length > 0) {
    const next = pending.pop()
    if (seen.has(next)) continue
    seen.add(next)
    const found = byDir.get(next)
    const declared = found?.e2eDependsOn
    const suite = found !== undefined && 'testE2e' in found.commands
    if (declared === undefined && (next === dir || suite)) return every
    pending.push(...(declared ?? []))
  }
  return [...seen].sort()
}

// The first declared entry that names no package, as `{ dir, entry }`; undefined when all do.
export function unknownDependency(packages) {
  const dirs = new Set(packages.map((pkg) => pkg.dir))
  for (const pkg of packages) {
    const entry = (pkg.e2eDependsOn ?? []).find((name) => !dirs.has(name))
    if (entry !== undefined) return { dir: pkg.dir, entry }
  }
  return undefined
}

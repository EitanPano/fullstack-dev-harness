import { e2eClosure } from './graph.mjs'

// E2E suites side by side (plan 038, catalog ADR 0023). A package whose provenance says
// `e2eIsolated: true` starts its own API on the port in `E2E_API_PORT`, with its own database or
// state, so its suite may overlap another's.

// An isolated suite's API listens ten above the API's own port plus the package's place in the
// catalog: the port, and the database named after it, stay the same run after run.
export const isolatedPort = (apiPort, index) => apiPort + 10 + index

// Each suite already runs its browsers on half the CPUs, so two at once fill the machine.
export const defaultE2eJobs = (cpus) => Math.min(2, Math.max(1, Math.floor(cpus / 4)))

// A suite reads these itself: one database or one running stack for every suite, whatever port
// it is handed, so nothing is isolated while either is set.
const PINNED = ['E2E_DATABASE_URL', 'E2E_BASE_URL']

// What each suite may overlap with. `isolated` needs the package's word, nothing pinned in the
// environment, at most one API, and no API that still migrates the development database.
// With an API, its port must move to one no package serves on. `built` is what the suite builds
// or starts besides an API: with no `e2eDependsOn` that is every package.
export function suitePlans(suites, packages, isApi, has, env = {}) {
  const apis = packages.filter(isApi)
  const shared = apis.some((pkg) => has(pkg, 'migrate') && !has(pkg, 'e2eDb'))
  const pinned = PINNED.some((name) => (env[name] ?? '').trim() !== '')
  const api = apis[0]
  const free = (port) => port <= 65535 && !packages.some((other) => other.port === port)
  return suites.map((pkg) => {
    const moved =
      api?.port === undefined ? undefined : isolatedPort(api.port, packages.indexOf(pkg))
    const movable = api === undefined || (apis.length === 1 && moved !== undefined && free(moved))
    const isolated = pkg.e2eIsolated === true && !shared && !pinned && movable
    const built = e2eClosure(packages, pkg.dir).filter((dir) => !apis.some((a) => a.dir === dir))
    return { pkg, isolated, apiPort: isolated ? moved : undefined, built }
  })
}

// A suite's environment: its port when isolated, and never one inherited from the shell.
export function suiteEnv(env, apiPort) {
  const { E2E_API_PORT: _inherited, ...rest } = env
  return apiPort === undefined ? rest : { ...rest, E2E_API_PORT: String(apiPort) }
}

// Two suites clash unless both are isolated and neither builds or starts a package the other
// does: a build folder written by one suite must not be read by another mid-write.
export const clash = (a, b) =>
  !a.isolated || !b.isolated || a.built.some((dir) => b.built.includes(dir))

// Runs every plan through `run`, at most `limit` at once (one when it is no positive number)
// and never two that clash, starting them in the given order where it can. Like the check pool,
// a thrown error stops new starts and is rethrown only once the running suites have finished.
export async function sideBySide(plans, limit, run) {
  const cap = Math.max(1, Math.floor(limit) || 1)
  const waiting = [...plans]
  const running = new Map()
  let failure
  while (running.size > 0 || (waiting.length > 0 && failure === undefined)) {
    for (let at = 0; at < waiting.length && running.size < cap && failure === undefined; ) {
      const plan = waiting[at]
      if ([...running.keys()].some((other) => clash(plan, other))) {
        at++
        continue
      }
      waiting.splice(at, 1)
      const done = Promise.resolve()
        .then(() => run(plan))
        .catch((error) => {
          failure ??= { error }
        })
        .finally(() => running.delete(plan))
      running.set(plan, done)
    }
    await Promise.race(running.values())
  }
  if (failure !== undefined) throw failure.error
}

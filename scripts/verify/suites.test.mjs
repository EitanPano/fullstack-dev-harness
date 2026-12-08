import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  clash,
  defaultE2eJobs,
  isolatedPort,
  sideBySide,
  suiteEnv,
  suitePlans,
} from './suites.mjs'

const API = 'serverless/cloudflare'
const pkg = (dir, extra = {}) => ({ dir, template: 'frontend/astro', commands: {}, ...extra })
const worker = (extra = {}) => ({
  dir: API,
  template: 'serverless/cloudflare',
  port: 8788,
  commands: { migrate: 'm', e2eDb: 'e' },
  ...extra,
})
const isApi = (p) => p.template.startsWith('server')
const has = (p, name) => name in p.commands
const plansOf = (packages, env) =>
  suitePlans(
    packages.filter((p) => !isApi(p)),
    packages,
    isApi,
    has,
    env,
  )

test('an isolated suite gets a port by its place in the catalog and builds its closure less the API', () => {
  const packages = [
    pkg('site', { e2eIsolated: true, e2eDependsOn: [API] }),
    pkg('admin', { e2eIsolated: true, e2eDependsOn: [API, 'site'] }),
    worker(),
  ]
  const [site, admin] = plansOf(packages)
  assert.deepEqual(site, { pkg: packages[0], isolated: true, apiPort: 8798, built: ['site'] })
  assert.equal(admin.apiPort, isolatedPort(8788, 1))
  assert.deepEqual([...admin.built].sort(), ['admin', 'site'])
})

test('not isolated: no word from the package, a shared development database, an API with no port', () => {
  const said = { e2eIsolated: true, e2eDependsOn: [API] }
  assert.equal(plansOf([pkg('site', { e2eDependsOn: [API] }), worker()])[0].isolated, false)
  const legacy = worker({ commands: { migrate: 'm' } })
  assert.equal(plansOf([pkg('site', said), legacy])[0].isolated, false)
  assert.equal(plansOf([pkg('site', said), worker({ port: undefined })])[0].isolated, false)
  // A project with no API has nothing to move: the suite is isolated and gets no port.
  const [alone] = plansOf([pkg('site', { e2eIsolated: true, e2eDependsOn: [] })])
  assert.deepEqual([alone.isolated, alone.apiPort], [true, undefined])
})

test('not isolated: a database or a running stack pinned in the environment', () => {
  const packages = [pkg('site', { e2eIsolated: true, e2eDependsOn: [API] }), worker()]
  // Every suite would share that one database or stack, whatever port it is handed.
  for (const name of ['E2E_DATABASE_URL', 'E2E_BASE_URL']) {
    const [site] = plansOf(packages, { [name]: 'x' })
    assert.deepEqual([site.isolated, site.apiPort], [false, undefined], name)
    assert.equal(plansOf(packages, { [name]: '  ' })[0].isolated, true, name)
  }
})

test('not isolated: a moved port another package serves on, or past the last port; two APIs', () => {
  const said = { e2eIsolated: true, e2eDependsOn: [API] }
  // site is first in the catalog, so its API would move to 8798: admin's own port.
  const taken = pkg('admin', { ...said, port: 8798 })
  const [site, admin] = plansOf([pkg('site', said), taken, worker()])
  assert.deepEqual([site.isolated, site.apiPort], [false, undefined])
  assert.deepEqual([admin.isolated, admin.apiPort], [true, 8799])
  assert.equal(plansOf([pkg('site', said), worker({ port: 65530 })])[0].isolated, false)
  // Only one API's port moves, so a second API would be started twice on its fixed port.
  const second = worker({ dir: 'backend', port: 4000 })
  assert.equal(plansOf([pkg('site', said), worker(), second])[0].isolated, false)
})

test('suiteEnv hands an isolated suite its port and drops one inherited from the shell', () => {
  const shell = { PATH: 'p', E2E_API_PORT: '9' }
  assert.deepEqual(suiteEnv(shell, 8798), { PATH: 'p', E2E_API_PORT: '8798' })
  assert.deepEqual(suiteEnv(shell, undefined), { PATH: 'p' })
  assert.deepEqual(shell, { PATH: 'p', E2E_API_PORT: '9' })
})

test('clash: a plain suite with everything, isolated ones only over a shared build', () => {
  const plan = (isolated, built) => ({ isolated, built })
  assert.equal(clash(plan(true, ['site']), plan(true, ['admin'])), false)
  assert.equal(clash(plan(true, ['site']), plan(true, ['admin', 'site'])), true)
  assert.equal(clash(plan(false, ['site']), plan(true, ['admin'])), true)
  // No declaration: the closure is every package, so the suite shares a build with any other.
  const [site, admin] = plansOf([
    pkg('site', { e2eIsolated: true }),
    pkg('admin', { e2eIsolated: true, e2eDependsOn: [API] }),
    worker(),
  ])
  assert.equal(clash(site, admin), true)
})

// A run that records the order of starts and ends and lets the test release each suite.
function recorder() {
  const log = []
  const release = {}
  const run = (plan) =>
    new Promise((resolve) => {
      log.push(`start ${plan.name}`)
      release[plan.name] = () => {
        log.push(`end ${plan.name}`)
        resolve()
      }
    })
  return { log, release, run }
}
const tick = () => new Promise((resolve) => setImmediate(resolve))
const suite = (name, isolated = true, built = [name]) => ({ name, isolated, built })

test('sideBySide starts what fits, keeps clashing suites apart and never passes the limit', async () => {
  const { log, release, run } = recorder()
  const plans = [suite('site'), suite('admin', true, ['admin', 'site']), suite('sdk'), suite('app')]
  const all = sideBySide(plans, 2, run)
  await tick()
  // admin clashes with site, so sdk takes the second place; app waits for the limit.
  assert.deepEqual(log, ['start site', 'start sdk'])
  release.sdk()
  await tick()
  assert.deepEqual(log.slice(2), ['end sdk', 'start app'])
  release.site()
  await tick()
  assert.deepEqual(log.slice(4), ['end site', 'start admin'])
  release.app()
  release.admin()
  await all
  assert.equal(log.length, 8)
})

test('sideBySide with a limit of one, or a plain suite, runs in the given order', async () => {
  const order = []
  const run = async (plan) => {
    order.push(plan.name)
  }
  await sideBySide([suite('a'), suite('b'), suite('c')], 1, run)
  await sideBySide([suite('d', false), suite('e'), suite('f', false)], 3, run)
  assert.deepEqual(order, ['a', 'b', 'c', 'd', 'e', 'f'])
  await sideBySide([], 2, run)
  // A limit that is no positive number runs one at a time, and never waits for ever.
  for (const limit of [0, -1, Number.NaN, undefined]) {
    order.length = 0
    await sideBySide([suite('a'), suite('b')], limit, run)
    assert.deepEqual(order, ['a', 'b'], String(limit))
  }
})

test('sideBySide rethrows a failure only after the running suites have finished', async () => {
  const { log, release, run } = recorder()
  const failing = (plan) => (plan.name === 'bad' ? Promise.reject(new Error('boom')) : run(plan))
  const all = sideBySide([suite('slow'), suite('bad'), suite('never')], 2, failing)
  let settled = false
  all.catch(() => {}).finally(() => (settled = true))
  await tick()
  await tick()
  assert.equal(settled, false)
  release.slow()
  await assert.rejects(all, /boom/)
  assert.deepEqual(log, ['start slow', 'end slow'])
})

test('the defaults: a quarter of the CPUs, one or two', () => {
  assert.deepEqual([1, 4, 7, 8, 32].map(defaultE2eJobs), [1, 1, 1, 2, 2])
})

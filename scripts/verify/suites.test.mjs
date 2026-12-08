import assert from 'node:assert/strict'
import { test } from 'node:test'
import { clash, defaultE2eJobs, isolatedPort, sideBySide, suitePlans } from './suites.mjs'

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
const plansOf = (packages) =>
  suitePlans(
    packages.filter((p) => !isApi(p)),
    packages,
    isApi,
    has,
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

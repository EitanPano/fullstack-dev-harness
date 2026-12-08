import assert from 'node:assert/strict'
import { test } from 'node:test'
import { e2eClosure, unknownDependency } from './graph.mjs'

const pkg = (dir, e2eDependsOn) => ({ dir, template: '', commands: {}, e2eDependsOn })
const fourPackages = [
  pkg('serverless/cloudflare'),
  pkg('site', ['serverless/cloudflare']),
  pkg('admin', ['serverless/cloudflare', 'site']),
  pkg('sdk-widget', ['admin']),
]

test('e2eClosure: no declaration covers every package', () => {
  assert.deepEqual(e2eClosure(fourPackages, 'serverless/cloudflare'), [
    'admin',
    'sdk-widget',
    'serverless/cloudflare',
    'site',
  ])
})

test('e2eClosure: own directory plus the declared packages, transitively, sorted', () => {
  assert.deepEqual(e2eClosure(fourPackages, 'site'), ['serverless/cloudflare', 'site'])
  assert.deepEqual(e2eClosure(fourPackages, 'sdk-widget'), [
    'admin',
    'sdk-widget',
    'serverless/cloudflare',
    'site',
  ])
})

test('e2eClosure: an empty declaration is the package alone', () => {
  assert.deepEqual(e2eClosure([pkg('app', []), pkg('admin')], 'app'), ['app'])
})

test('e2eClosure: an undeclared dependency without an e2e suite is a leaf', () => {
  const packages = [pkg('api'), pkg('site', ['api']), pkg('admin', [])]
  assert.deepEqual(e2eClosure(packages, 'site'), ['api', 'site'])
})

// Review I2: "no declaration covers every package" holds through a closure for a package that
// has its own e2e suite, so a missing middle declaration widens instead of narrowing.
test('e2eClosure: an undeclared dependency with an e2e suite widens to every package', () => {
  const site = { ...pkg('site'), commands: { testE2e: 'bun run test:e2e' } }
  const packages = [pkg('api'), site, pkg('admin', ['site']), pkg('app', [])]
  assert.deepEqual(e2eClosure(packages, 'admin'), ['admin', 'api', 'app', 'site'])
})

test('e2eClosure: a cycle terminates', () => {
  const packages = [pkg('a', ['b']), pkg('b', ['a']), pkg('c', [])]
  assert.deepEqual(e2eClosure(packages, 'a'), ['a', 'b'])
})

test('unknownDependency: names the first entry that is not a package', () => {
  assert.equal(unknownDependency(fourPackages), undefined)
  const packages = [pkg('api'), pkg('site', ['api', 'backend'])]
  assert.deepEqual(unknownDependency(packages), { dir: 'site', entry: 'backend' })
})

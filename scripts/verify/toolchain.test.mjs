import assert from 'node:assert/strict'
import process from 'node:process'
import { test } from 'node:test'
import { MISSING, fingerprint, toolsOf } from './toolchain.mjs'

const pkg = (commands) => ({ dir: 'x', template: '', commands })
const versions = { bun: '1.4.2', uv: 'uv 0.9.1' }
const version = (tool) => versions[tool]

test('toolsOf: bun, bunx and uv by a command line first word, sorted, once each', () => {
  const packages = [
    pkg({ check: 'bun run check', test: 'bunx vitest' }),
    pkg({ check: '  uv run poe check', dev: 'node server.mjs' }),
  ]
  assert.deepEqual(toolsOf(packages), ['bun', 'uv'])
  assert.deepEqual(toolsOf([pkg({ check: 'node a.mjs', lint: 'npx eslint' })]), [])
})

test('fingerprint: Node always, plus each tool a command uses', () => {
  assert.deepEqual(fingerprint([pkg({ check: 'bun run check' })], version), {
    node: process.version,
    bun: '1.4.2',
  })
  assert.deepEqual(fingerprint([pkg({ check: 'node a.mjs' })], version), { node: process.version })
})

test('fingerprint: a tool whose version cannot be read is missing', () => {
  const none = () => undefined
  assert.deepEqual(fingerprint([pkg({ check: 'uv run poe check' })], none), {
    node: process.version,
    uv: MISSING,
  })
})

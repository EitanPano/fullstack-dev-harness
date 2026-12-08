import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { RUN_LOG, appendRun, readRuns, runLine, sumRuns } from './runlog.mjs'

const roots = []
const tempDir = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'runlog-'))
  roots.push(dir)
  return dir
}
after(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true })
})

const result = {
  startedAt: '2026-12-08T10:00:00.000Z',
  finishedAt: '2026-12-08T10:05:00.000Z',
  tree: 'abc',
  packages: {
    api: {
      check: { ms: 60_000, ok: true },
      testDb: { ms: 30_000, ok: true, reused: { file: 'verify.json' } },
      contract: { ms: 1000, ok: true, carried: true },
    },
    site: { testE2e: { ms: 120_000, ok: false } },
  },
}

test('runLine keeps this run steps, marks the reused ones and drops the carried ones', () => {
  const line = runLine(result, 1, { partial: true })
  assert.deepEqual(line.steps, {
    'api check': { ms: 60_000, ok: true, reused: false },
    'api testDb': { ms: 30_000, ok: true, reused: true },
    'site testE2e': { ms: 120_000, ok: false, reused: false },
  })
  assert.equal(line.exit, 1)
  assert.equal(line.partial, true)
  assert.equal(line.tree, 'abc')
  assert.deepEqual(runLine({ reason: 'no plan' }, 2).steps, {})
})

test('appendRun adds one line per run and readRuns skips a torn line', () => {
  const dir = path.join(tempDir(), 'new', 'task')
  assert.equal(appendRun(dir, runLine(result, 1)), true)
  assert.equal(appendRun(dir, runLine(result, 0)), true)
  const file = path.join(dir, RUN_LOG)
  assert.equal(readFileSync(file, 'utf8').split('\n').filter(Boolean).length, 2)
  writeFileSync(file, `${readFileSync(file, 'utf8')}{"steps":`)
  assert.deepEqual(readRuns(dir).map((run) => run.exit), [1, 0])
  assert.deepEqual(readRuns(tempDir()), [])
})

test('appendRun reports a log it cannot write instead of throwing', () => {
  const dir = tempDir()
  mkdirSync(path.join(dir, RUN_LOG))
  assert.equal(appendRun(dir, runLine(result, 0)), false)
})

test('sumRuns counts runs, failures, executed minutes, reused steps and the wall time', () => {
  const runs = [runLine(result, 1), runLine(result, 0)]
  const { wall, ...counts } = sumRuns(runs)
  assert.deepEqual(counts, { runs: 2, failed: 1, executed: 4, reused: 2, minutes: 6 })
  // Steps side by side add up to more than the clock: the wall time is start to finish, per run.
  const span = (Date.parse(result.finishedAt) - Date.parse(result.startedAt)) / 60_000
  assert.equal(wall, 2 * span)
  assert.equal(sumRuns([{ exit: 0, steps: {} }, { exit: 0, startedAt: 'x', steps: {} }]).wall, 0)
})

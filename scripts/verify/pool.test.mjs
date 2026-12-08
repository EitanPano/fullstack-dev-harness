import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pool } from './pool.mjs'

// A task that records how many tasks were running when it started, then waits a tick.
const tracker = () => {
  let running = 0
  let peak = 0
  const run = async (value) => {
    running++
    peak = Math.max(peak, running)
    await new Promise((resolve) => setTimeout(resolve, 20))
    running--
    return value * 2
  }
  return { run, peak: () => peak }
}

test('pool: results in input order, at most `limit` at once', async () => {
  const t = tracker()
  assert.deepEqual(await pool([1, 2, 3, 4, 5], 2, t.run), [2, 4, 6, 8, 10])
  assert.equal(t.peak(), 2)
})

test('pool: a limit of 1 runs in turn; a limit above the count runs all at once', async () => {
  const one = tracker()
  await pool([1, 2, 3], 1, one.run)
  assert.equal(one.peak(), 1)
  const wide = tracker()
  await pool([1, 2, 3], 8, wide.run)
  assert.equal(wide.peak(), 3)
})

test('pool: an empty list resolves to an empty list', async () => {
  assert.deepEqual(await pool([], 4, async () => 1), [])
})

// Review I4: a task that throws must not leave its siblings running after the pool settles.
test('pool: a rejected task rejects only after every running task has finished', async () => {
  let finished = false
  const tasks = [
    async () => {
      throw new Error('boom')
    },
    async () => {
      await new Promise((resolve) => setTimeout(resolve, 50))
      finished = true
    },
  ]
  await assert.rejects(pool(tasks, 2, (task) => task()), /boom/)
  assert.equal(finished, true)
})

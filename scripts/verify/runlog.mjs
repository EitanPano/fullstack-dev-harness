import { appendFileSync, mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

// One line per verify run beside the task's result (plan 037): `verify.json` keeps only the
// last run, so this is where a task's gate runs and their cost are counted.
export const RUN_LOG = 'verify-runs.jsonl'

// The line for one run: its verdict and, per step this run produced, `ms`, `ok` and `reused`.
// A reused step keeps the time of the run it came from. Steps carried from an earlier partial
// file are not this run's.
export function runLine(result, exit, extra = {}) {
  const steps = {}
  for (const [dir, entries] of Object.entries(result.packages ?? {})) {
    for (const [name, entry] of Object.entries(entries ?? {})) {
      if (entry === null || typeof entry !== 'object' || entry.carried === true) continue
      const reused = entry.reused !== undefined
      steps[`${dir} ${name}`] = { ms: entry.ms ?? 0, ok: entry.ok === true, reused }
    }
  }
  const { startedAt, finishedAt, tree, reason, round } = result
  return { startedAt, finishedAt, exit, tree, round, reason, ...extra, steps }
}

// Appends the line; returns whether it did. The log is evidence, never a gate: a failed write
// changes nothing.
export function appendRun(outDir, line) {
  try {
    mkdirSync(outDir, { recursive: true })
    appendFileSync(path.join(outDir, RUN_LOG), `${JSON.stringify(line)}\n`)
    return true
  } catch {
    return false
  }
}

// The runs logged in one output directory; a torn or foreign line is skipped.
export function readRuns(outDir) {
  let text
  try {
    text = readFileSync(path.join(outDir, RUN_LOG), 'utf8')
  } catch {
    return []
  }
  const runs = []
  for (const line of text.split('\n')) {
    try {
      const run = JSON.parse(line)
      if (run !== null && typeof run === 'object' && typeof run.steps === 'object') runs.push(run)
    } catch {
      // A half-written last line.
    }
  }
  return runs
}

// Totals of a list of runs: how many, how many failed, the minutes of steps that executed, how
// many steps were reused instead, and `wall`: the minutes from each run's start to its finish.
// Steps side by side make `minutes` exceed `wall`; the wait is `wall`.
export function sumRuns(runs) {
  const total = { runs: runs.length, failed: 0, executed: 0, reused: 0, minutes: 0, wall: 0 }
  for (const run of runs) {
    if (run.exit !== 0) total.failed++
    const span = (Date.parse(run.finishedAt) - Date.parse(run.startedAt)) / 60_000
    if (span > 0) total.wall += span
    for (const step of Object.values(run.steps ?? {})) {
      if (step.reused) total.reused++
      else {
        total.executed++
        total.minutes += (step.ms ?? 0) / 60_000
      }
    }
  }
  return total
}

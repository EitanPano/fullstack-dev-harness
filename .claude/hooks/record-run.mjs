#!/usr/bin/env node
// Telemetry hook, no guardrail: appends one line per hook event to the run log and never
// blocks. It exits 0 on every path and prints nothing; on a sub-agent's or the session's stop it
// also starts the plan summary in the background.
import { spawn } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { appendLine, branchOf, lineFor } from './lib/run-log.mjs'

// The plan whose `Branch:` line names the branch: first word with a slash, backticks stripped.
function planFor(root, branch) {
  const dir = path.join(root, '.plan')
  // Newest first: a branch reused by a later plan belongs to that plan.
  for (const name of readdirSync(dir).sort().reverse()) {
    if (!name.endsWith('.md')) continue
    const text = readFileSync(path.join(dir, name), 'utf8')
    const value = /^Branch:\s*(.+)$/m.exec(text)?.[1]
    const word = value?.replace(/`/g, '').split(/\s+/).find(item => item.includes('/'))
    if (word === branch) return path.join('.plan', name)
  }
  return null
}

function startSummary(root, branch) {
  const script = path.join(root, 'scripts', 'run-summary.mjs')
  if (branch === undefined || !existsSync(script)) return
  const plan = planFor(root, branch)
  if (plan === null) return
  const child = spawn(process.execPath, [script, '--plan', plan, '--project', root], {
    cwd: root,
    detached: true,
    stdio: 'ignore',
    windowsHide: true
  })
  child.on('error', () => {})
  child.unref()
}

async function main() {
  let input = ''
  for await (const chunk of process.stdin) input += chunk
  const payload = JSON.parse(input)
  const root = path.resolve(process.env.CLAUDE_PROJECT_DIR ?? payload.cwd ?? process.cwd())
  const line = lineFor(payload, { root })
  if (line === null) return
  appendLine(root, payload.session_id, line)
  if (line.event === 'SubagentStop' || line.event === 'Stop') startSummary(root, branchOf(root))
}

try {
  await main()
} catch {
  // Telemetry: a failure here must never reach the session.
}
process.exitCode = 0

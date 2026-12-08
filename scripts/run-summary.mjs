// Renders three files for one plan from the run log, the transcripts, `verify-runs.jsonl`,
// `verify.json` and the stage reports: `USAGE.md`, `TOOLS.md` and `EXECUTION.md` in
// `.orchestrate/<plan>/summary/`. Read-only elsewhere; the same inputs give the same bytes.
// `node scripts/run-summary.mjs --plan <.plan/NNN-…md> [--project <repo dir>] [--help]`
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { readTranscript } from './loop-stats.mjs'
import { isMain } from './verify/main.mjs'
import { readRuns, sumRuns } from './verify/runlog.mjs'

const USAGE = 'usage: node scripts/run-summary.mjs --plan <.plan/NNN-…md> [--project <repo dir>] [--help]'
const AGENT_TOOLS = new Set(['Agent', 'Task'])
const TOOL_EVENTS = new Set(['PostToolUse', 'PostToolUseFailure'])
// The window of an Agent call is its own clock against the sub-agent hooks' clocks.
const SLACK_MS = 1000
const REPORTS = ['backend', 'frontend', 'qa', 'review', 'review-security']
const FIELDS = ['Deviations:', 'Blockers:', 'Refusals:', 'Mechanize:']

export function parseArgs(argv) {
  const options = { plan: undefined, project: undefined, help: false }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--help') options.help = true
    else if (arg === '--plan' || arg === '--project') {
      const value = argv[++i]
      if (value === undefined || value.startsWith('--')) throw new Error(`${arg} needs a value\n${USAGE}`)
      options[arg.slice(2)] = value
    } else throw new Error(USAGE)
  }
  if (!options.help && options.plan === undefined) throw new Error(USAGE)
  return options
}

const cell = value => String(value ?? '-').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')
const row = values => `| ${values.map(cell).join(' | ')} |`
const table = (head, rows) =>
  [row(head), row(head.map(() => '---')), ...rows.map(values => row(values))].join('\n')
const section = (title, head, rows) =>
  `## ${title}\n\n${rows.length === 0 ? 'None.' : table(head, rows)}`
const clip = (text, limit = 160) => String(text).replace(/\s+/g, ' ').trim().slice(0, limit)
const who = line => line.agent?.type ?? (line.agent?.id === undefined ? 'driver' : '(unknown)')
const minutes = value => (Math.round(value * 10) / 10).toFixed(1)

// The first word with a slash in the plan's `Branch:` line, backticks stripped.
export function planBranch(text) {
  const value = /^Branch:\s*(.+)$/m.exec(text)?.[1]
  return value?.replace(/`/g, '').split(/\s+/).find(word => word.includes('/'))
}

export function readEvents(project) {
  const dir = path.join(project, '.orchestrate', '.run')
  const events = []
  for (const name of existsSync(dir) ? readdirSync(dir).sort() : []) {
    if (!name.endsWith('.jsonl')) continue
    const lines = readFileSync(path.join(dir, name), 'utf8').split('\n')
    lines.forEach((text, index) => {
      try {
        const line = JSON.parse(text)
        if (line !== null && typeof line === 'object' && typeof line.t === 'string') {
          events.push({ ...line, order: `${name}:${String(index).padStart(8, '0')}` })
        }
      } catch {
        // A half-written last line.
      }
    })
  }
  return events.sort((a, b) => a.t.localeCompare(b.t) || a.order.localeCompare(b.order))
}

const isPlanAgent = (line, plan) =>
  TOOL_EVENTS.has(line.event) && AGENT_TOOLS.has(line.tool) && line.plan === plan

// Events of the plan: its branch, its Agent calls and the sub-agent lines inside an Agent
// call's window on another branch (the plan stage runs before the branch is cut).
export function selectEvents(events, plan, branch) {
  const calls = events.filter(line => isPlanAgent(line, plan))
  const windows = calls.map(call => {
    const end = Date.parse(call.t)
    return [end - (call.ms ?? 0) - SLACK_MS, end + SLACK_MS]
  })
  return events.filter(line => {
    if (branch !== undefined && line.branch === branch) return true
    if (isPlanAgent(line, plan)) return true
    if (line.agent?.id === undefined) return false
    const at = Date.parse(line.t)
    return windows.some(([from, to]) => at >= from && at <= to)
  })
}

// The Agent call that started a sub-agent's stop: the earliest call ending at or after it.
function callFor(stop, calls) {
  const at = Date.parse(stop.t)
  return calls.find(call => {
    const end = Date.parse(call.t)
    return at >= end - (call.ms ?? 0) - SLACK_MS && at <= end + SLACK_MS
  })
}

function transcriptOf(file) {
  try {
    return file === undefined ? undefined : readTranscript(file)
  } catch {
    return undefined
  }
}

const headerOf = (name, plan, events, what) => {
  const last = events.length === 0 ? '-' : events[events.length - 1].t
  return `# ${name} — ${plan}\n\nWritten by scripts/run-summary.mjs from ${events.length} events (${what}); generated from ${last}.\n`
}

function usageFile(plan, events, project) {
  const calls = events.filter(line => isPlanAgent(line, plan))
  const rows = []
  const total = { minutes: 0, tools: 0, outputTokens: 0, contextTokens: 0 }
  const add = (label, agent, read) => {
    rows.push(
      read === undefined
        ? [label, agent, '-', '-', '-', '-', '-']
        : [label, agent, read.model ?? '-', minutes(read.minutes), read.tools, read.outputTokens, read.contextTokens],
    )
    if (read === undefined) return
    total.minutes += read.minutes
    total.tools += read.tools
    total.outputTokens += read.outputTokens
    total.contextTokens += read.contextTokens
  }
  // A continued agent stops more than once on one transcript, which holds its whole run: one row
  // a transcript, at its last stop, or the totals would count it twice. A background dispatch
  // has no window to match, so its stage falls back to the agent's type.
  const stops = new Map()
  events
    .filter(line => line.event === 'SubagentStop')
    .forEach((stop, index) => stops.set(stop.transcript ?? `no-transcript-${index}`, stop))
  for (const stop of stops.values()) {
    const type = stop.agent?.type ?? '-'
    add(callFor(stop, calls)?.stage ?? type, type, transcriptOf(stop.transcript))
  }
  const driver = [...new Set(events.filter(line => line.event === 'Stop').map(line => line.transcript))]
  for (const file of driver.filter(Boolean).sort()) add('driver', '-', transcriptOf(file))
  rows.push(['Total', '-', '-', minutes(total.minutes), total.tools, total.outputTokens, total.contextTokens])
  const head = ['Stage', 'Agent', 'Model', 'Minutes', 'Tool calls', 'Output tokens', 'Context tokens']
  const runs = readRuns(path.join(project, '.orchestrate', plan))
  const sum = sumRuns(runs)
  const gates =
    runs.length === 0
      ? 'None.'
      : table(
          ['Runs', 'Failed', 'Minutes waited', 'Minutes executed', 'Steps reused'],
          [[sum.runs, sum.failed, minutes(sum.wall), minutes(sum.minutes), sum.reused]],
        )
  return `${headerOf('Usage', plan, events, 'sub-agent and session transcripts, verify-runs.jsonl')}\n${table(head, rows)}\n\n## Gate runs\n\n${gates}\n`
}

function toolsFile(plan, events) {
  const used = events.filter(line => TOOL_EVENTS.has(line.event))
  const groups = new Map()
  for (const line of used) {
    const key = `${who(line)}\u0000${line.tool}`
    const group = groups.get(key) ?? { agent: who(line), tool: line.tool, calls: 0, failed: 0, ms: 0 }
    group.calls++
    if (line.event === 'PostToolUseFailure') group.failed++
    group.ms += line.ms ?? 0
    groups.set(key, group)
  }
  const counts = [...groups.values()]
    .sort((a, b) => a.agent.localeCompare(b.agent) || b.calls - a.calls || a.tool.localeCompare(b.tool))
    .map(g => [g.agent, g.tool, g.calls, g.failed, (g.ms / 1000).toFixed(1)])
  const failures = used
    .filter(line => line.event === 'PostToolUseFailure')
    .map(line => [line.t, who(line), line.tool, line.target, line.error])
  const refusals = events
    .filter(line => line.event === 'Refusal' || line.event === 'PermissionDenied')
    .map(line => [
      line.t,
      who(line),
      line.event === 'Refusal' ? line.hook : 'classifier',
      line.tool,
      line.target,
      line.reason,
    ])
  const slowest = used
    .filter(line => typeof line.ms === 'number')
    .sort((a, b) => b.ms - a.ms || a.t.localeCompare(b.t))
    .slice(0, 10)
    .map(line => [line.t, who(line), line.tool, line.target, (line.ms / 1000).toFixed(1)])
  return [
    headerOf('Tools', plan, events, 'PostToolUse, PostToolUseFailure, Refusal and PermissionDenied lines'),
    counts.length === 0 ? 'None.' : table(['Agent', 'Tool', 'Calls', 'Failed', 'Seconds'], counts),
    section('Failures', ['Time', 'Agent', 'Tool', 'Target', 'Error'], failures),
    section('Refusals', ['Time', 'Agent', 'Hook', 'Tool', 'Target', 'Reason'], refusals),
    section('Slowest calls', ['Time', 'Agent', 'Tool', 'Target', 'Seconds'], slowest),
  ].join('\n\n') + '\n'
}

// A report's `Verdict:` and field lines, markdown emphasis and list markers ignored.
function reportFields(text) {
  const fields = []
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\*\*/g, '').replace(/^[\s>*-]+/, '')
    if (/^Verdict:/.test(line)) fields.unshift(clip(line))
    else if (FIELDS.some(field => line.startsWith(field))) fields.push(clip(line))
  }
  if (!fields[0]?.startsWith('Verdict:')) fields.unshift('Verdict: -')
  return fields
}

function readOptional(file) {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return undefined
  }
}

function executionFile(plan, events, project) {
  const dir = path.join(project, '.orchestrate', plan)
  const timeline = []
  const starts = new Map()
  for (const line of events) {
    if (line.event === 'SubagentStart') starts.set(line.agent?.id, line.t)
    const stopMinutes =
      line.event === 'SubagentStop' && starts.has(line.agent?.id)
        ? `, ${minutes((Date.parse(line.t) - Date.parse(starts.get(line.agent.id))) / 60_000)} min`
        : ''
    const detail = {
      SessionStart: `start (${line.note ?? '-'})`,
      SessionEnd: `end (${line.note ?? '-'})`,
      PreCompact: `compaction (${line.note ?? '-'})`,
      SubagentStart: 'start',
      SubagentStop: `stop${stopMinutes}`,
    }[line.event]
    if (detail === undefined) continue
    const label = line.event.startsWith('Subagent') ? 'agent' : 'session'
    timeline.push([line.t, label, who(line), detail])
  }
  for (const run of readRuns(dir)) {
    timeline.push([
      run.finishedAt,
      'verify',
      'driver',
      `${run.exit === 0 ? 'PASS' : 'FAIL'}${run.round === undefined ? '' : ` (round ${run.round})`}`,
    ])
  }
  timeline.sort((a, b) => String(a[0]).localeCompare(String(b[0])))

  const calls = events.filter(line => isPlanAgent(line, plan))
  const notes = new Map()
  for (const stop of events.filter(line => line.event === 'SubagentStop')) {
    const stage = callFor(stop, calls)?.stage
    if (stage !== undefined) notes.set(stage, stop.note)
  }
  const stages = []
  for (const name of new Set([...REPORTS, ...notes.keys()])) {
    const text = readOptional(path.join(dir, `${name}.md`))
    if (text !== undefined) stages.push([name, reportFields(text).join('; ')])
    else if (notes.has(name)) stages.push([name, `note: ${clip(notes.get(name) ?? '-')}`])
  }
  const rank = name => (REPORTS.includes(name) ? REPORTS.indexOf(name) : REPORTS.length)
  stages.sort((a, b) => rank(a[0]) - rank(b[0]) || a[0].localeCompare(b[0]))

  const examples = list => [...new Set(list.filter(Boolean))].slice(0, 3).join(', ')
  const signal = (name, lines) => [
    name,
    lines.length,
    [...new Set(lines.map(who))].sort().join(', '),
    examples(lines.map(line => line.target ?? line.reason)),
  ]
  const security = []
  const flagged = new Map()
  for (const line of events.filter(item => item.event !== 'PermissionDenied')) {
    for (const flag of line.flags ?? []) flagged.set(flag, [...(flagged.get(flag) ?? []), line])
  }
  for (const flag of [...flagged.keys()].sort()) security.push(signal(`flag: ${flag}`, flagged.get(flag)))
  const refused = events.filter(line => line.event === 'Refusal')
  if (refused.length > 0) security.push(signal('guardrail refusals', refused))
  const denied = events.filter(line => line.event === 'PermissionDenied')
  if (denied.length > 0) security.push(signal('classifier denials', denied))
  try {
    const result = JSON.parse(readOptional(path.join(dir, 'verify.json')) ?? '{}')
    if (result.security?.triggered === true) {
      security.push(['security review triggered', 1, '-', (result.security.paths ?? []).join(', ')])
    }
  } catch {
    // A torn verify.json says nothing about security.
  }
  for (const text of (readOptional(path.join(dir, 'review-security.md')) ?? '').split(/\r?\n/)) {
    if (/^\s*-\s*P[01]\b/.test(text)) security.push(['security review finding', 1, 'reviewer', clip(text)])
  }
  return [
    headerOf('Execution', plan, events, 'the run log, verify-runs.jsonl and the stage reports'),
    section('Timeline', ['Time', 'Event', 'Who', 'Detail'], timeline),
    stages.length === 0
      ? '## Stages\n\nNone.'
      : `## Stages\n\n${stages.map(([name, text]) => `- ${cell(name)} — ${cell(text)}`).join('\n')}`,
    section('Potential security issues', ['Signal', 'Count', 'Who', 'Examples'], security),
  ].join('\n\n') + '\n'
}

// Renders the three files; returns the folder written.
export function summarize(planFile, project) {
  const plan = path.basename(planFile).replace(/\.md$/, '')
  const branch = planBranch(readFileSync(planFile, 'utf8'))
  const events = selectEvents(readEvents(project), plan, branch)
  const out = path.join(project, '.orchestrate', plan, 'summary')
  mkdirSync(out, { recursive: true })
  writeFileSync(path.join(out, 'USAGE.md'), usageFile(plan, events, project))
  writeFileSync(path.join(out, 'TOOLS.md'), toolsFile(plan, events))
  writeFileSync(path.join(out, 'EXECUTION.md'), executionFile(plan, events, project))
  return out
}

if (isMain(import.meta.url, process.argv[1])) {
  try {
    const options = parseArgs(process.argv.slice(2))
    if (options.help) {
      console.log(USAGE)
      process.exit(0)
    }
    const project = path.resolve(options.project ?? process.cwd())
    if (!existsSync(options.plan)) throw new Error(`no plan file at ${options.plan}`)
    console.log(summarize(options.plan, project))
  } catch (error) {
    console.error(error.message)
    process.exit(2)
  }
}

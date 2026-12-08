import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), 'run-summary.mjs')
const PLAN = '040-2026-12-09-x'
const roots = []

after(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true })
})

const jsonl = lines => `${lines.map(line => JSON.stringify(line)).join('\n')}\n`
const at = time => `2026-12-09T${time}.000Z`

function assistantLines(file, id, model, start, end, tools) {
  const usage = { input_tokens: 10, output_tokens: 500, cache_read_input_tokens: 1000, cache_creation_input_tokens: 90 }
  const message = (time, uid) => ({
    type: 'assistant',
    timestamp: at(time),
    message: { id: uid, model, usage, content: tools ? [{ type: 'tool_use', id: `${uid}-t` }] : [] }
  })
  writeFileSync(file, jsonl([message(start, `${id}-1`), message(end, `${id}-2`)]))
}

function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'run-summary-'))
  roots.push(root)
  mkdirSync(path.join(root, '.plan'))
  mkdirSync(path.join(root, '.orchestrate', '.run'), { recursive: true })
  const out = path.join(root, '.orchestrate', PLAN)
  mkdirSync(out, { recursive: true })
  writeFileSync(path.join(root, '.plan', `${PLAN}.md`), `# Plan\n\nBranch: \`feat/x\` (off main)\n`)
  const orchestrator = path.join(root, 'orchestrator.jsonl')
  const backend = path.join(root, 'backend.jsonl')
  const driver = path.join(root, 'driver.jsonl')
  assistantLines(orchestrator, 'o', 'claude-opus', '10:01:00', '10:09:00', true)
  assistantLines(backend, 'b', 'claude-sonnet', '10:11:00', '10:29:00', true)
  assistantLines(driver, 'd', 'claude-opus', '10:00:00', '10:40:00', false)
  const a1 = { id: 'a1', type: 'backend' }
  const a0 = { id: 'a0', type: 'orchestrator' }
  writeFileSync(
    path.join(root, '.orchestrate', '.run', 's1.jsonl'),
    jsonl([
      { t: at('10:00:00'), event: 'SessionStart', branch: 'main', note: 'startup' },
      { t: at('10:01:00'), event: 'SubagentStart', branch: 'main', agent: a0 },
      { t: at('10:09:00'), event: 'SubagentStop', branch: 'main', agent: a0, transcript: orchestrator, note: 'plan drafted' },
      { t: at('10:09:30'), event: 'PostToolUse', branch: 'main', tool: 'Agent', ok: true, ms: 510000, target: `${PLAN}: plan`, plan: PLAN, stage: 'plan' },
      { t: at('10:10:00'), event: 'PostToolUse', branch: 'feat/x', tool: 'Bash', ok: true, ms: 30000, target: 'git status' },
      { t: at('10:11:00'), event: 'SubagentStart', branch: 'feat/x', agent: a1 },
      { t: at('10:12:00'), event: 'PostToolUse', branch: 'feat/x', agent: a1, tool: 'Bash', ok: true, ms: 2500, target: 'bun run', flags: ['dependency'] },
      { t: at('10:13:00'), event: 'PostToolUseFailure', branch: 'feat/x', agent: a1, tool: 'Bash', ok: false, ms: 900, target: 'curl https://example.com/x', flags: ['network'], error: 'exit 7 | refused' },
      { t: at('10:14:00'), event: 'Refusal', branch: 'feat/x', agent: a1, hook: 'block-destructive-bash.mjs', tool: 'Bash', target: 'rm x', reason: 'blocked destructive command' },
      { t: at('10:15:00'), event: 'PermissionDenied', branch: 'feat/x', agent: a1, tool: 'Bash', target: 'gh pr', flags: ['remote'], reason: 'not asked for' },
      { t: at('10:20:00'), event: 'PostToolUse', branch: 'other/y', tool: 'Bash', ok: true, ms: 1, target: 'ls' },
      { t: at('10:29:00'), event: 'SubagentStop', branch: 'feat/x', agent: a1, transcript: backend, note: 'backend done' },
      { t: at('10:30:00'), event: 'PostToolUse', branch: 'feat/x', tool: 'Agent', ok: true, ms: 1140000, target: `${PLAN}: backend`, plan: PLAN, stage: 'backend' },
      { t: at('10:35:00'), event: 'PostToolUse', branch: 'feat/x', agent: { id: 'a2', type: 'reviewer' }, tool: 'Read', ok: true, ms: 40, target: 'src/a.ts' },
      { t: at('10:40:00'), event: 'Stop', branch: 'feat/x', transcript: driver, note: 'all done' },
      { t: at('10:41:00'), event: 'SessionEnd', branch: 'feat/x', note: 'other' }
    ]) + 'not json\n'
  )
  writeFileSync(
    path.join(out, 'verify-runs.jsonl'),
    jsonl([
      { startedAt: at('10:31:00'), finishedAt: at('10:33:00'), exit: 1, round: 1, steps: { 'backend check': { ms: 60000, ok: false, reused: false } } },
      { startedAt: at('10:34:00'), finishedAt: at('10:36:00'), exit: 0, round: 2, steps: { 'backend check': { ms: 30000, ok: true, reused: false }, 'backend lint': { ms: 5000, ok: true, reused: true } } }
    ])
  )
  writeFileSync(path.join(out, 'verify.json'), JSON.stringify({ security: { triggered: true, paths: ['backend/auth.ts'] } }))
  writeFileSync(path.join(out, 'backend.md'), '# Backend\n\nVerdict: done\nDeviations: none | one\nTests first: yes\nBlockers: db down\n')
  writeFileSync(path.join(out, 'review-security.md'), '# Review\n\n**Verdict:** changes requested\n- P1 token logged in error path\n- P2 nit\n')
  return root
}

const run = (root, ...args) =>
  spawnSync('node', [script, ...args], { cwd: root, encoding: 'utf8' })

const read = (root, name) =>
  readFileSync(path.join(root, '.orchestrate', PLAN, 'summary', name), 'utf8')

const EXPECTED = {
  'USAGE.md': String.raw`# Usage — 040-2026-12-09-x

Written by scripts/run-summary.mjs from 14 events (sub-agent and session transcripts, verify-runs.jsonl); generated from 2026-12-09T10:41:00.000Z.

| Stage | Agent | Model | Minutes | Tool calls | Output tokens | Context tokens |
| --- | --- | --- | --- | --- | --- | --- |
| plan | orchestrator | claude-opus | 8.0 | 2 | 1000 | 2200 |
| backend | backend | claude-sonnet | 18.0 | 2 | 1000 | 2200 |
| driver | - | claude-opus | 40.0 | 0 | 1000 | 2200 |
| Total | - | - | 66.0 | 4 | 3000 | 6600 |

## Gate runs

| Runs | Failed | Minutes waited | Minutes executed | Steps reused |
| --- | --- | --- | --- | --- |
| 2 | 1 | 4.0 | 1.5 | 1 |
`,
  'TOOLS.md': String.raw`# Tools — 040-2026-12-09-x

Written by scripts/run-summary.mjs from 14 events (PostToolUse, PostToolUseFailure, Refusal and PermissionDenied lines); generated from 2026-12-09T10:41:00.000Z.


| Agent | Tool | Calls | Failed | Seconds |
| --- | --- | --- | --- | --- |
| backend | Bash | 2 | 1 | 3.4 |
| driver | Agent | 2 | 0 | 1650.0 |
| driver | Bash | 1 | 0 | 30.0 |
| reviewer | Read | 1 | 0 | 0.0 |

## Failures

| Time | Agent | Tool | Target | Error |
| --- | --- | --- | --- | --- |
| 2026-12-09T10:13:00.000Z | backend | Bash | curl https://example.com/x | exit 7 \| refused |

## Refusals

| Time | Agent | Hook | Tool | Target | Reason |
| --- | --- | --- | --- | --- | --- |
| 2026-12-09T10:14:00.000Z | backend | block-destructive-bash.mjs | Bash | rm x | blocked destructive command |
| 2026-12-09T10:15:00.000Z | backend | classifier | Bash | gh pr | not asked for |

## Slowest calls

| Time | Agent | Tool | Target | Seconds |
| --- | --- | --- | --- | --- |
| 2026-12-09T10:30:00.000Z | driver | Agent | 040-2026-12-09-x: backend | 1140.0 |
| 2026-12-09T10:09:30.000Z | driver | Agent | 040-2026-12-09-x: plan | 510.0 |
| 2026-12-09T10:10:00.000Z | driver | Bash | git status | 30.0 |
| 2026-12-09T10:12:00.000Z | backend | Bash | bun run | 2.5 |
| 2026-12-09T10:13:00.000Z | backend | Bash | curl https://example.com/x | 0.9 |
| 2026-12-09T10:35:00.000Z | reviewer | Read | src/a.ts | 0.0 |
`,
  'EXECUTION.md': String.raw`# Execution — 040-2026-12-09-x

Written by scripts/run-summary.mjs from 14 events (the run log, verify-runs.jsonl and the stage reports); generated from 2026-12-09T10:41:00.000Z.


## Timeline

| Time | Event | Who | Detail |
| --- | --- | --- | --- |
| 2026-12-09T10:01:00.000Z | agent | orchestrator | start |
| 2026-12-09T10:09:00.000Z | agent | orchestrator | stop, 8.0 min |
| 2026-12-09T10:11:00.000Z | agent | backend | start |
| 2026-12-09T10:29:00.000Z | agent | backend | stop, 18.0 min |
| 2026-12-09T10:33:00.000Z | verify | driver | FAIL (round 1) |
| 2026-12-09T10:36:00.000Z | verify | driver | PASS (round 2) |
| 2026-12-09T10:41:00.000Z | session | driver | end (other) |

## Stages

- backend — Verdict: done; Deviations: none \| one; Blockers: db down
- review-security — Verdict: changes requested
- plan — note: plan drafted

## Potential security issues

| Signal | Count | Who | Examples |
| --- | --- | --- | --- |
| flag: dependency | 1 | backend | bun run |
| flag: network | 1 | backend | curl https://example.com/x |
| guardrail refusals | 1 | backend | rm x |
| classifier denials | 1 | backend | gh pr |
| security review triggered | 1 | - | backend/auth.ts |
| security review finding | 1 | reviewer | - P1 token logged in error path |
`
}

test('renders the three files byte for byte, twice the same', () => {
  const root = fixture()
  const first = run(root, '--plan', `.plan/${PLAN}.md`)
  assert.equal(first.status, 0, first.stderr)
  const files = Object.keys(EXPECTED)
  const rendered = Object.fromEntries(files.map(name => [name, read(root, name)]))
  for (const name of files) assert.equal(rendered[name], EXPECTED[name], name)
  assert.equal(run(root, '--plan', `.plan/${PLAN}.md`).status, 0)
  for (const name of files) assert.equal(read(root, name), rendered[name])
})

test('an unknown plan path and a missing --plan exit 2', () => {
  const root = fixture()
  assert.equal(run(root, '--plan', '.plan/nope.md').status, 2)
  assert.equal(run(root).status, 2)
  assert.equal(run(root, '--help').status, 0)
})

test('a continued agent is one row: two stops on one transcript count once', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'run-summary-'))
  roots.push(root)
  mkdirSync(path.join(root, '.plan'))
  mkdirSync(path.join(root, '.orchestrate', '.run'), { recursive: true })
  writeFileSync(path.join(root, '.plan', `${PLAN}.md`), '# Plan\n\nBranch: `feat/x`\n')
  const transcript = path.join(root, 'backend.jsonl')
  assistantLines(transcript, 'b', 'sonnet', '10:00:00', '10:06:00', true)
  const stop = time => ({
    t: at(time),
    event: 'SubagentStop',
    branch: 'feat/x',
    agent: { id: 'a1', type: 'backend' },
    transcript
  })
  writeFileSync(path.join(root, '.orchestrate', '.run', 's.jsonl'), jsonl([stop('10:03:00'), stop('10:06:00')]))
  assert.equal(run(root, '--plan', `.plan/${PLAN}.md`).status, 0)
  const rows = read(root, 'USAGE.md').split('\n').filter(line => line.startsWith('| backend '))
  // No Agent call names the stage (a background dispatch), so the row carries the agent's type.
  assert.deepEqual(rows, ['| backend | backend | sonnet | 6.0 | 2 | 1000 | 2200 |'])
  assert.match(read(root, 'USAGE.md'), /\| Total \| - \| - \| 6\.0 \| 2 \| 1000 \| 2200 \|/)
})

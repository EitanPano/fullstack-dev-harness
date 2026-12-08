// The run log: the logging hook never blocks and never stores a whole command, and a guardrail's
// refusal is the same whether or not its line could be written.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { flagsOf, lineFor, targetOf } from '../lib/run-log.mjs'

const hooks = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const roots = []

function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'run-log-'))
  roots.push(root)
  return root
}

after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

function run(hook, root, input) {
  const env = { ...process.env, CLAUDE_PROJECT_DIR: root }
  delete env.AGENT_ROLE
  const result = spawnSync('node', [path.join(hooks, hook)], { input, env, encoding: 'utf8' })
  return { status: result.status, stdout: result.stdout, stderr: result.stderr }
}

const logOf = (root, session) => {
  const file = path.join(root, '.orchestrate', '.run', `${session}.jsonl`)
  return existsSync(file)
    ? readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    : []
}

for (const [name, input] of [
  ['an empty payload', ''],
  ['invalid JSON', 'not json'],
  ['a non-object payload', '[]'],
  ['an unknown event', JSON.stringify({ hook_event_name: 'Nope', session_id: 's1' })]
]) {
  test(`record-run exits 0 and writes nothing on ${name}`, () => {
    const root = fixture()
    const result = run('record-run.mjs', root, input)
    assert.equal(result.status, 0)
    assert.equal(result.stdout, '')
    assert.equal(existsSync(path.join(root, '.orchestrate')), false)
  })
}

test('record-run exits 0 when the log folder cannot be created', () => {
  const root = fixture()
  writeFileSync(path.join(root, '.orchestrate'), 'a file, not a folder')
  const payload = { hook_event_name: 'Stop', session_id: 's1', last_assistant_message: 'x' }
  const result = run('record-run.mjs', root, JSON.stringify(payload))
  assert.equal(result.status, 0)
  assert.equal(result.stdout, '')
})

test('a curl call logs the program, the network flag and no header', () => {
  const root = fixture()
  const payload = {
    hook_event_name: 'PostToolUse',
    session_id: 's1',
    tool_name: 'Bash',
    tool_input: { command: 'curl -H "Authorization: Bearer abc" https://example.com/x?k=abc' },
    duration_ms: 12.4
  }
  assert.equal(run('record-run.mjs', root, JSON.stringify(payload)).status, 0)
  const [line] = logOf(root, 's1')
  assert.equal(line.event, 'PostToolUse')
  assert.equal(line.tool, 'Bash')
  assert.equal(line.ok, true)
  assert.equal(line.ms, 12)
  assert.equal(line.target, 'curl https://example.com')
  assert.deepEqual(line.flags, ['network'])
  const text = JSON.stringify(line)
  assert.equal(text.includes('abc'), false)
  assert.equal(text.includes('Authorization'), false)
})

test('a target holds at most three segments and eighty characters', () => {
  const target = targetOf({
    tool_name: 'Bash',
    tool_input: { command: 'git push && bun run lint | cat a.txt ; echo four' }
  })
  assert.equal(target, 'git push | bun run | cat a.txt')
  const long = targetOf({ tool_name: 'Bash', tool_input: { command: `${'a'.repeat(100)} x` } })
  assert.ok(long.length <= 80)
})

test('flags cover the documented classes', () => {
  const flags = command => flagsOf({ tool_name: 'Bash', tool_input: { command } })
  assert.deepEqual(flags('git push origin main'), ['remote'])
  assert.deepEqual(flags('bun add left-pad'), ['dependency'])
  assert.deepEqual(flags('bun install'), [])
  assert.deepEqual(flags('taskkill /F /PID 4'), ['process'])
  assert.deepEqual(flags('sudo ls'), ['privilege'])
  assert.deepEqual(flags('curl http://localhost:3000/x'), ['network'])
  assert.deepEqual(flags('echo http://localhost:3000/x'), [])
  assert.deepEqual(flags('echo http://127.0.0.1:3000/x'), [])
})

test('.env.example is not a secret path, .env.local is', () => {
  const root = path.resolve('repo')
  const read = name =>
    flagsOf({ tool_name: 'Read', tool_input: { file_path: path.join(root, name) } }, { root })
  assert.deepEqual(read('.env.example'), [])
  assert.deepEqual(read('.env.local'), ['secret-path'])
  assert.deepEqual(read('key.pem'), ['secret-path'])
  const inside = flagsOf({ tool_name: 'Edit', tool_input: { file_path: path.join(root, 'a.ts') } }, { root })
  assert.deepEqual(inside, [])
  const outside = flagsOf({ tool_name: 'Edit', tool_input: { file_path: path.resolve('other', 'a.ts') } }, { root })
  assert.deepEqual(outside, ['outside-repo'])
})

test('a file target is repository relative with forward slashes', () => {
  const root = path.resolve('repo')
  const input = { tool_name: 'Edit', tool_input: { file_path: path.join(root, 'src', 'a.ts') } }
  assert.equal(targetOf(input, { root }), 'src/a.ts')
})

test('an Agent call described <plan>: <stage> sets plan and stage', () => {
  const line = lineFor(
    {
      hook_event_name: 'PostToolUse',
      session_id: 's1',
      tool_name: 'Agent',
      tool_input: { description: '040-2026-12-09-x: backend' }
    },
    { root: fixture(), now: 0 }
  )
  assert.equal(line.target, '040-2026-12-09-x: backend')
  assert.equal(line.plan, '040-2026-12-09-x')
  assert.equal(line.stage, 'backend')
  assert.equal(line.t, '1970-01-01T00:00:00.000Z')
})

test('a failure keeps the first line of its error, secrets masked', () => {
  const line = lineFor(
    {
      hook_event_name: 'PostToolUseFailure',
      tool_name: 'Bash',
      tool_input: { command: 'x' },
      error: `failed with API_TOKEN=hunter2 here\n${'second'.repeat(40)}`
    },
    { root: fixture() }
  )
  assert.equal(line.ok, false)
  assert.equal(line.error, 'failed with API_TOKEN=*** here')
})

test('Stop and SubagentStop keep a one-line note and the transcript path', () => {
  const root = fixture()
  const stop = lineFor(
    { hook_event_name: 'SubagentStop', agent_id: 'a1', agent_type: 'backend', agent_transcript_path: 't.jsonl', last_assistant_message: `done\n${'y'.repeat(300)}` },
    { root }
  )
  assert.deepEqual(stop.agent, { id: 'a1', type: 'backend' })
  assert.equal(stop.transcript, 't.jsonl')
  assert.equal(stop.note.length, 200)
  assert.equal(stop.note.includes('\n'), false)
})

test('the branch comes from a worktree .git file', () => {
  const root = fixture()
  const gitDir = path.join(root, 'gitdir')
  mkdirSync(gitDir)
  writeFileSync(path.join(gitDir, 'HEAD'), 'ref: refs/heads/feat/x\n')
  writeFileSync(path.join(root, '.git'), 'gitdir: gitdir\n')
  const line = lineFor({ hook_event_name: 'SessionStart', source: 'startup' }, { root })
  assert.equal(line.branch, 'feat/x')
  assert.equal(line.note, 'startup')
})

// The refused command is built in code: this file must not hold the text a live hook refuses.
const destructive = ['rm', '-rf', 'x'].join(' ')
const refusedPayload = {
  session_id: 's9',
  tool_name: 'Bash',
  tool_input: { command: destructive },
  agent_id: 'a9',
  agent_type: 'qa'
}

test('a refused call leaves one Refusal line', () => {
  const root = fixture()
  const result = run('block-destructive-bash.mjs', root, JSON.stringify(refusedPayload))
  assert.equal(result.status, 2)
  const lines = logOf(root, 's9')
  assert.equal(lines.length, 1)
  assert.equal(lines[0].event, 'Refusal')
  assert.equal(lines[0].hook, 'block-destructive-bash.mjs')
  assert.equal(lines[0].tool, 'Bash')
  assert.equal(lines[0].target, 'rm')
  assert.deepEqual(lines[0].agent, { id: 'a9', type: 'qa' })
  assert.match(lines[0].reason, /^blocked destructive command/)
})

test('an unwritable log changes neither the exit code nor the output of a refusal', () => {
  const writable = fixture()
  const broken = fixture()
  writeFileSync(path.join(broken, '.orchestrate'), 'a file, not a folder')
  const input = JSON.stringify(refusedPayload)
  const a = run('block-destructive-bash.mjs', writable, input)
  const b = run('block-destructive-bash.mjs', broken, input)
  assert.equal(b.status, 2)
  assert.deepEqual(b, a)
})

test('an option value never reaches the target: only the word after the program, or a URL host', () => {
  const target = command => targetOf({ tool_name: 'Bash', tool_input: { command } })
  assert.equal(target('mysql -u root -p hunter2 shop'), 'mysql')
  assert.equal(target('git push origin main'), 'git push')
  assert.equal(target('curl -s https://api.example.com/v1/bot123456:SECRETVALUE/send?k=v'), 'curl https://api.example.com')
})

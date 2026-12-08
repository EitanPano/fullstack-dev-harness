// The run log: one JSON line per hook event in `<project root>/.orchestrate/.run/<session>.jsonl`.
// It is telemetry, so nothing here may throw into a caller: a guardrail's refusal must not
// depend on whether its line could be written.
// - A line holds a program and its first argument or a path, never a whole command: a command
//   can carry a secret.
// - Plain Node built-ins, independent of `scripts/`.
import { appendFileSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

export const RUN_DIR = path.join('.orchestrate', '.run')

export const EVENTS = new Set([
  'PostToolUse',
  'PostToolUseFailure',
  'PermissionDenied',
  'SubagentStart',
  'SubagentStop',
  'Stop',
  'SessionStart',
  'SessionEnd',
  'PreCompact'
])

const SHELL_TOOLS = new Set(['Bash', 'PowerShell'])
const AGENT_TOOLS = new Set(['Agent', 'Task'])
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]'])

const isObject = value => typeof value === 'object' && value !== null && !Array.isArray(value)
const isText = value => typeof value === 'string' && value !== ''

// Walks a command once, outside quotes: operators end a segment, whitespace ends a word.
// `2>&1` and `&>` are redirections, not operators.
function segmentsOf(command) {
  const segments = []
  let words = []
  let word = ''
  let open = false
  let quote = ''
  const endWord = () => {
    if (open) words.push(word)
    word = ''
    open = false
  }
  const endSegment = () => {
    endWord()
    if (words.length > 0) segments.push(words)
    words = []
  }
  for (let i = 0; i < command.length; i++) {
    const char = command[i]
    if (quote !== '') {
      if (char === quote) quote = ''
      else word += char
    } else if (char === '"' || char === "'") {
      quote = char
      open = true
    } else if (char === '\n' || char === '\r' || char === ';' || char === '|') {
      endSegment()
    } else if (char === '&') {
      if (command[i - 1] === '>' || command[i + 1] === '>') word += char
      else endSegment()
    } else if (/\s/.test(char)) {
      endWord()
    } else {
      word += char
      open = true
    }
  }
  endSegment()
  return segments
}

// An argument is shown only when it is a bare word or path, or a URL cut to its host (a path
// or query can carry a token): a word with spaces, `=` or a long random run may be a secret.
function shownArgument(text) {
  if (/^https?:\/\//i.test(text)) {
    try {
      const url = new URL(text)
      return `${url.protocol}//${url.host}`.slice(0, 60)
    } catch {
      return null
    }
  }
  if (text.length > 60 || /^[A-Za-z0-9_-]{32,}$/.test(text)) return null
  return /^[\w./:~@+\\-]+$/.test(text) ? text : null
}

function commandTarget(command) {
  const parts = []
  for (const words of segmentsOf(command)) {
    const rest = words.filter((word, index) => index > 0 || !/^[A-Za-z_]\w*=/.test(word))
    while (rest.length > 0 && /^[A-Za-z_]\w*=/.test(rest[0])) rest.shift()
    const program = (rest.shift() ?? '').split(/[\\/]/).pop().replace(/\.(exe|cmd|bat|ps1)$/i, '')
    if (!/^[\w.-]+$/.test(program)) continue
    // Only the word right after the program (a subcommand, a path) or a URL: a later word may
    // be an option's value, `mysql -p <password>`.
    const first = rest[0]?.startsWith('-') === false ? shownArgument(rest[0]) : null
    const url = rest.find(word => /^https?:\/\//i.test(word))
    const argument = first ?? (url === undefined ? null : shownArgument(url))
    parts.push(argument === null ? program : `${program} ${argument}`)
    if (parts.length === 3) break
  }
  return parts.join(' | ').slice(0, 80)
}

const pathOf = toolInput => {
  for (const key of ['file_path', 'notebook_path', 'path']) {
    if (isText(toolInput[key])) return toolInput[key]
  }
  return null
}

// A path inside the root is shown relative with forward slashes; one outside, absolute.
function locate(rawPath, root, cwd) {
  const absolute = path.resolve(isText(cwd) ? cwd : root, rawPath)
  const rel = path.relative(root, absolute)
  const outside = rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)
  const shown = (outside ? absolute : rel).split(path.sep).join('/')
  return { shown, outside }
}

function hostOf(text) {
  try {
    return new URL(text).hostname
  } catch {
    return null
  }
}

export function targetOf(input, { root = process.cwd() } = {}) {
  const tool = input.tool_name
  const toolInput = isObject(input.tool_input) ? input.tool_input : {}
  if (SHELL_TOOLS.has(tool)) {
    return typeof toolInput.command === 'string' ? commandTarget(toolInput.command) : undefined
  }
  if (AGENT_TOOLS.has(tool)) return isText(toolInput.description) ? toolInput.description : undefined
  const file = pathOf(toolInput)
  if (file !== null) return locate(file, root, input.cwd).shown
  if (isText(toolInput.url)) {
    const host = hostOf(toolInput.url)
    return host === null ? undefined : host
  }
  return undefined
}

const COMMAND_FLAGS = [
  ['network', /\b(?:curl|wget|Invoke-WebRequest|iwr|Invoke-RestMethod|irm|nc|ssh|scp)\b/i],
  ['dependency', /\b(?:bun|pnpm|yarn)\s+add\b/],
  ['dependency', /\b(?:bun|npm|pnpm)\s+(?:i|install)\s+(?:-\S+\s+)*[^\s-]/],
  ['dependency', /\bpip3?\s+install\b/],
  ['dependency', /\buv\s+add\b/],
  ['remote', /\bgit\b[^|;&\n]*?\b(?:push|remote|fetch|pull|clone)\b/],
  ['remote', /\bgh\b/],
  ['process', /\b(?:taskkill|kill|pkill|Stop-Process)\b/i],
  ['privilege', /\b(?:sudo|runas|Set-ExecutionPolicy)\b/i],
  ['privilege', /\bchmod\s+(?:-\S+\s+)*777\b/]
]

const SECRET_NAMES = [/\.(?:pem|key)(?![\w])/i, /\bid_(?:rsa|ed25519)\b/, /\.npmrc\b/, /\.dev\.vars\b/]

function namesSecret(text) {
  for (const match of text.matchAll(/(?:^|[\s/\\"'=:])(\.env(?:\.[\w-]+)*)(?=$|[\s/\\"';|&)>,])/g)) {
    if (match[1] !== '.env.example') return true
  }
  return SECRET_NAMES.some(pattern => pattern.test(text))
}

function remoteUrl(text) {
  for (const match of text.matchAll(/https?:\/\/(?:[^\s/@"'`]*@)?(\[[^\]]+\]|[^\s/:?#"'`]+)/gi)) {
    if (!LOCAL_HOSTS.has(match[1].toLowerCase())) return true
  }
  return false
}

export function flagsOf(input, { root = process.cwd() } = {}) {
  const flags = new Set()
  const toolInput = isObject(input.tool_input) ? input.tool_input : {}
  const command = typeof toolInput.command === 'string' ? toolInput.command : ''
  if (command !== '') {
    for (const [flag, pattern] of COMMAND_FLAGS) if (pattern.test(command)) flags.add(flag)
    if (remoteUrl(command)) flags.add('network')
    if (namesSecret(command)) flags.add('secret-path')
  }
  const file = pathOf(toolInput)
  if (file !== null) {
    if (locate(file, root, input.cwd).outside) flags.add('outside-repo')
    if (namesSecret(file)) flags.add('secret-path')
  }
  if (isText(toolInput.url) && remoteUrl(toolInput.url)) flags.add('network')
  return [...flags].sort()
}

// The first line of a failure text, masked where it looks like `NAME=value` with a secret name.
export function firstLine(text, limit = 160, joined = false) {
  const lines = String(text ?? '').split(/\r?\n/).filter(item => item.trim() !== '')
  const line = joined ? lines.join(' ').replace(/\s+/g, ' ') : (lines[0] ?? '')
  return line
    .replace(/\b([A-Za-z0-9_]*(?:KEY|SECRET|TOKEN|PASSWORD)[A-Za-z0-9_]*)=\S+/gi, '$1=***')
    .replace(/\bBearer\s+\S+/gi, 'Bearer ***')
    .trim()
    .slice(0, limit)
}

// The current branch from `.git/HEAD`; in a worktree `.git` is a file that names the gitdir.
export function branchOf(root) {
  try {
    let gitDir = path.join(root, '.git')
    if (statSync(gitDir).isFile()) {
      const pointer = /^gitdir:\s*(.+)$/m.exec(readFileSync(gitDir, 'utf8'))
      if (pointer === null) return undefined
      gitDir = path.resolve(root, pointer[1].trim())
    }
    const head = readFileSync(path.join(gitDir, 'HEAD'), 'utf8').trim()
    const ref = /^ref:\s*refs\/heads\/(.+)$/.exec(head)
    return ref === null ? head.slice(0, 7) : ref[1]
  } catch {
    return undefined
  }
}

function agentOf(input) {
  const agent = {}
  if (isText(input.agent_id)) agent.id = input.agent_id
  if (isText(input.agent_type)) agent.type = input.agent_type
  return Object.keys(agent).length > 0 ? agent : undefined
}

function compact(line) {
  return Object.fromEntries(
    Object.entries(line).filter(([, value]) => value !== undefined && value !== '')
  )
}

// The line for one hook input, or null for an event the log does not record.
export function lineFor(input, { root = process.cwd(), now = Date.now() } = {}) {
  if (!isObject(input) || !EVENTS.has(input.hook_event_name)) return null
  const event = input.hook_event_name
  const line = {
    t: new Date(now).toISOString(),
    event,
    branch: branchOf(root),
    agent: agentOf(input)
  }
  if (isText(input.tool_name)) {
    line.tool = input.tool_name
    if (event === 'PostToolUse') line.ok = true
    if (event === 'PostToolUseFailure') line.ok = false
    if (Number.isFinite(input.duration_ms)) line.ms = Math.round(input.duration_ms)
    line.target = targetOf(input, { root })
    const flags = flagsOf(input, { root })
    if (flags.length > 0) line.flags = flags
    if (AGENT_TOOLS.has(input.tool_name)) {
      const named = /^([\w.-]+):\s+(\S.*)$/.exec(line.target ?? '')
      if (named !== null) [, line.plan, line.stage] = named
    }
  }
  if (event === 'PostToolUseFailure') line.error = firstLine(input.error)
  if (event === 'PermissionDenied') line.reason = firstLine(input.reason)
  if (event === 'SubagentStop' || event === 'Stop') {
    line.transcript = event === 'Stop' ? input.transcript_path : input.agent_transcript_path
    line.note = firstLine(input.last_assistant_message, 200, true)
  }
  if (event === 'SessionStart' && isText(input.source)) line.note = input.source
  if (event === 'SessionEnd' && isText(input.reason)) line.note = input.reason
  if (event === 'PreCompact' && isText(input.trigger)) line.note = input.trigger
  return compact(line)
}

// A session id becomes a file name, so anything but word characters is replaced.
export const runFile = (root, session) =>
  path.join(root, RUN_DIR, `${String(session).replace(/[^\w.-]/g, '_')}.jsonl`)

// Appends the line; returns whether it did. A failed write changes nothing.
export function appendLine(root, session, line) {
  try {
    if (!isText(session) || line === null) return false
    const file = runFile(root, session)
    mkdirSync(path.dirname(file), { recursive: true })
    appendFileSync(file, `${JSON.stringify(line)}\n`)
    return true
  } catch {
    return false
  }
}

// A guardrail refusal: the call never reaches PostToolUse, so the hook leaves the line itself.
// Never throws, and without a session id (a hand-run hook) it writes nothing.
export function logRefusal(payload, hook, message) {
  try {
    if (!isObject(payload)) return false
    const root = path.resolve(process.env.CLAUDE_PROJECT_DIR ?? payload.cwd ?? process.cwd())
    const line = compact({
      t: new Date().toISOString(),
      event: 'Refusal',
      hook,
      tool: payload.tool_name,
      target: targetOf(payload, { root }),
      flags: flagsOf(payload, { root }),
      reason: firstLine(String(message ?? '').replace(/^\[guardrail\]\s*/, '')),
      agent: agentOf(payload),
      branch: branchOf(root)
    })
    if (line.flags?.length === 0) delete line.flags
    return appendLine(root, payload.session_id, line)
  } catch {
    return false
  }
}

// The gate the dev loop branches on: contract freshness, check, testDb, testE2e, the diff
// checks and (full run) the README configuration table over one working tree, with a tree hash
// at both ends. Exit 0 pass, 1 fail, 2 usage or environment error.
// `node scripts/verify.mjs --plan <plan> [--package <dir>]... [--no-e2e] [--reuse] [--jobs <n>]`,
// or `[--base <commit>] --out <dir>` outside the loop.
// With --reuse a passing step whose key (the package files it reads, shared inputs, command,
// runtimes) is unchanged is taken from the task's earlier result or the project cache instead of
// re-run; the checks run side by side. A full run with a Base also writes review.diff; --round
// <n> --round-base <tree> adds review-fix-<n>.diff, and `--tree` alone prints that round base.
// Every run appends one line to verify-runs.jsonl beside its result (`loop-stats` sums them),
// and a step is stopped at three times its last pass, inside the fixed limits below.
// E2E suites run side by side (plan 038) when `.fullstack/catalog.yaml` marks their packages
// `e2eIsolated: true` and their `e2eDependsOn` lists share only the API: each is handed its own
// API port in E2E_API_PORT. Any other suite runs alone.
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { kindOf, readProvenance } from './provenance.mjs'
import {
  FLOOR_MS,
  cacheDir,
  clearDuration,
  limitFor,
  readCached,
  readDuration,
  sweepCache,
  writeCached,
  writeDuration,
} from './verify/cache.mjs'
import { check as hitCheck, diffChecks, strayFiles } from './verify/checks.mjs'
import { formCheck } from './verify/forms.mjs'
import { addedLines, changedFiles, git, treeHash } from './verify/git.mjs'
import { unknownDependency } from './verify/graph.mjs'
import { isMain } from './verify/main.mjs'
import { pool } from './verify/pool.mjs'
import { portStatus, runCommand } from './verify/proc.mjs'
import { readmeCheck } from './verify/readme.mjs'
import {
  KEYED,
  carriedPackages,
  completeKey,
  findReusable,
  keyFactory,
  readSources,
  sameKey,
  writeJsonAtomic,
} from './verify/reuse.mjs'
import { writeReviewPackage } from './verify/review.mjs'
import { appendRun, runLine } from './verify/runlog.mjs'
import { parseRetired, retiredHits } from './verify/retired.mjs'
import { securityFor } from './verify/security.mjs'
import { defaultE2eJobs, sideBySide, suiteEnv, suitePlans } from './verify/suites.mjs'
import { parseSummary, tail } from './verify/summary.mjs'
import { fingerprint } from './verify/toolchain.mjs'

const MIN = 60_000
const TIMEOUTS = { contract: 3 * MIN, check: 10 * MIN, testDb: 15 * MIN, testE2e: 20 * MIN }
const USAGE =
  'usage: node scripts/verify.mjs --plan <plan> [--package <dir>]... [--no-e2e] [--reuse]\n' +
  '       node scripts/verify.mjs [--base <commit>] --out <dir> [--reuse]\n' +
  '       add --jobs <n> to cap the checks run at once (default: half the CPUs, 1 to 4)\n' +
  '       add --e2e-jobs <n> to cap the isolated e2e suites run at once (default: 1 or 2)\n' +
  '       add --round <n> --round-base <tree> to a full run for a fix-round review package\n' +
  '       node scripts/verify.mjs --tree prints the working tree hash and runs nothing'

// The checks run at once by default: half the CPUs, at least 1 and at most 4, so four
// type-checkers on a laptop do not run slower than one after another.
export const defaultJobs = (cpus) => Math.min(4, Math.max(1, Math.floor(cpus / 2)))

export function parseArgs(argv) {
  const options = { packages: [], noE2e: false, reuse: false }
  const takes = {
    '--plan': 'plan',
    '--base': 'base',
    '--out': 'out',
    '--root': 'root',
    '--round': 'round',
    '--round-base': 'roundBase',
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--package') options.packages.push(argv[++i])
    else if (arg in takes) options[takes[arg]] = argv[++i]
    else if (arg === '--no-e2e') options.noE2e = true
    else if (arg === '--reuse') options.reuse = true
    else if (arg === '--tree') options.tree = true
    else if (arg === '--jobs' || arg === '--e2e-jobs') {
      const value = argv[++i] ?? ''
      if (!/^[1-9]\d*$/.test(value)) throw new Error(`${arg} takes a positive integer\n${USAGE}`)
      options[arg === '--jobs' ? 'jobs' : 'e2eJobs'] = Number(value)
    } else throw new Error(`unknown argument ${arg}\n${USAGE}`)
  }
  if (options.packages.includes(undefined) || Object.values(options).includes(undefined)) {
    throw new Error(`a flag is missing its value\n${USAGE}`)
  }
  if (options.tree) {
    const allowed = (arg, i) => arg === '--tree' || arg === '--root' || argv[i - 1] === '--root'
    const alone = argv.every(allowed)
    if (!alone) throw new Error(`--tree takes no other flag but --root\n${USAGE}`)
    return options
  }
  if (options.plan === undefined && options.out === undefined) throw new Error(USAGE)
  return options
}

// `Base:` is the first token after it, which must be a hex commit (a later word such as
// "defaced" is not one); `Branch:` the first word with a slash, usually in backticks. The slug is
// the branch after its first slash.
export function parsePlan(text) {
  const base = /^Base:[ \t]*`?([0-9a-f]{7,40})\b/m.exec(text)?.[1]
  const line = /^Branch:(.*)$/m.exec(text)?.[1] ?? ''
  const quoted = [...line.matchAll(/`([^`]+)`/g)].map((match) => match[1])
  const words = line.split(/\s+/).map((word) => word.replace(/[,.;]$/, ''))
  const branch = [...quoted, ...words].find((word) => /^[\w.-]+\/[\w./-]+$/.test(word))
  const slug = branch?.slice(branch.indexOf('/') + 1).replaceAll('/', '-')
  return { base, branch, slug }
}

function stepOutcome(name, run) {
  const counts = parseSummary(run.output)
  const reasons = []
  if (run.timedOut) reasons.push(`timed out after ${Math.round(run.limit / 1000)}s`)
  else if (run.exit !== 0) reasons.push(`exit ${run.exit}`)
  if (counts.failed > 0) reasons.push(`${counts.failed} failed`)
  if (counts.flaky > 0) reasons.push(`${counts.flaky} flaky`)
  if (name === 'testDb' && counts.skipped > 0) reasons.push(`${counts.skipped} skipped`)
  const ok = reasons.length === 0
  const step = { exit: run.exit, ...counts, ms: run.ms, log: ok ? null : tail(run.output), ok }
  if (!ok) step.reason = reasons.join(', ')
  // A failed process-table query only weakens orphan reaping, so it is recorded, not failed.
  if (run.reap !== undefined) step.reap = run.reap
  return step
}

export async function runVerify(options) {
  const root = path.resolve(options.root ?? process.cwd())
  const out = options.log ?? console.log
  // The round base of a fix round (plan 037): the hash a run would record, with no gate run.
  if (options.tree) {
    try {
      const tree = treeHash(root)
      out(tree)
      return { exit: 0, result: { tree } }
    } catch (error) {
      return { exit: 2, result: { ok: false, reason: error.message } }
    }
  }
  const timeouts = { ...TIMEOUTS, ...options.timeouts }
  const floor = options.timeoutFloor ?? FLOOR_MS
  const env = options.env ?? process.env
  const docker = options.docker ?? 'docker'
  const platform = options.platform ?? process.platform
  const chosen = options.packages ?? []
  // A run narrowed by --package or --no-e2e must never stand in for the full gate under --reuse.
  const partial = chosen.length > 0 || options.noE2e === true
  const resultFile = partial ? 'verify-partial.json' : 'verify.json'
  const round = options.round === undefined ? undefined : String(options.round)
  const result = { startedAt: new Date().toISOString(), plan: options.plan, ok: false }
  // `--out` is known before the plan is read, so even an unreadable plan leaves its reason there.
  let outDir = options.out === undefined ? undefined : path.resolve(root, options.out)

  const finish = (exit, extra = {}) => {
    Object.assign(result, extra, { finishedAt: new Date().toISOString() })
    if (outDir !== undefined) {
      mkdirSync(outDir, { recursive: true })
      const file = resultFile
      if (partial && result.packages !== undefined) {
        const carried = carriedPackages(outDir, result.packages)
        const merged = {}
        for (const dir of new Set([...Object.keys(carried), ...Object.keys(result.packages)])) {
          merged[dir] = { ...carried[dir], ...result.packages[dir] }
        }
        result.packages = merged
      }
      writeJsonAtomic(path.join(outDir, file), result)
      appendRun(outDir, runLine(result, exit, { partial }))
    }
    return { exit, result }
  }
  const fail2 = (reason) => finish(2, { reason, ok: false })

  let base = options.base
  let retired = []
  let planText
  if (options.plan !== undefined) {
    try {
      planText = readFileSync(path.resolve(root, options.plan), 'utf8')
    } catch {
      return fail2(`cannot read the plan ${options.plan}`)
    }
    // A task's folder carries its plan's file name, so nothing has to derive it.
    outDir ??= path.resolve(root, '.orchestrate', path.basename(options.plan, '.md'))
    const plan = parsePlan(planText)
    retired = parseRetired(planText)
    if (plan.slug === undefined) return fail2(`${options.plan} has no Branch: line with a slug`)
    base ??= plan.base
  }
  result.base = base

  const catalog = readProvenance(path.join(root, '.fullstack', 'catalog.yaml'))
  if (catalog.packages.length === 0) return fail2('.fullstack/catalog.yaml lists no packages')
  for (const dir of chosen) {
    if (!catalog.packages.some((pkg) => pkg.dir === dir)) return fail2(`no package ${dir}`)
  }
  const unread = catalog.packages.find((pkg) => pkg.e2eDependsOnError !== undefined)
  if (unread !== undefined) return fail2(`${unread.dir}: ${unread.e2eDependsOnError}`)
  const unknown = unknownDependency(catalog.packages)
  if (unknown !== undefined) {
    return fail2(`${unknown.dir} e2eDependsOn names ${unknown.entry}, which is no package`)
  }
  if (!git(root, ['rev-parse', '--git-dir']).ok) return fail2(`${root} is not a git repository`)
  const isCommit = () => git(root, ['rev-parse', '--verify', '--quiet', `${base}^{commit}`]).ok
  if (base !== undefined && !isCommit()) return fail2(`base ${base} is not a commit`)

  if ((round === undefined) !== (options.roundBase === undefined)) {
    return fail2('--round and --round-base go together')
  }
  if (round !== undefined) {
    if (base === undefined) return fail2('--round needs a base (a plan Base or --base)')
    if (!/^[1-9]\d*$/.test(round)) return fail2('--round must be a positive integer')
    if (partial) return fail2('--round needs a full run, without --package or --no-e2e')
    if (!git(root, ['rev-parse', '--verify', '--quiet', `${options.roundBase}^{tree}`]).ok) {
      return fail2(`round base ${options.roundBase} is not a tree or commit`)
    }
  }

  // Windows runs a command line through cmd, which stops at the first newline.
  if (platform === 'win32') {
    for (const pkg of catalog.packages) {
      if (chosen.length > 0 && !chosen.includes(pkg.dir)) continue
      for (const [name, line] of Object.entries(pkg.commands)) {
        if (!line.includes('\n')) continue
        return fail2(`${pkg.dir} ${name} is a multi-line command, which Windows cannot run`)
      }
    }
  }

  try {
    return await execute()
  } catch (error) {
    return fail2(`verify crashed: ${error.message}`)
  }

  async function execute() {
    const startTree = treeHash(root)
    // The runtimes, read once: part of every step key and of the whole-run shortcut below.
    const toolchain = (options.fingerprint ?? fingerprint)(catalog.packages)
    // A fix round must write its package, so it never takes the whole-run shortcut.
    if (options.reuse && !partial && round === undefined) {
      try {
        const last = JSON.parse(readFileSync(path.join(outDir, 'verify.json'), 'utf8'))
        const same =
          last.base === base && last.plan === options.plan && sameKey(last.toolchain, toolchain)
        if (last.ok === true && last.tree === startTree && same) {
          out(`verify: PASS (unchanged since ${last.finishedAt})`)
          const now = new Date().toISOString()
          const line = { startedAt: result.startedAt, finishedAt: now, tree: startTree }
          appendRun(outDir, runLine(line, 0, { partial, unchanged: true }))
          return { exit: 0, result: last, reused: true }
        }
      } catch {
        // No earlier run, or an unreadable one: run everything.
      }
    }

    Object.assign(result, { startTree, toolchain, packages: {}, checks: [] })
    // Named by template kind, not by which commands a package has. A `serverless` API is a
    // server here (contract and check first, its openapi.json feeds the frontend); only its
    // database differs, a local file.
    const isApi = (pkg) => ['server', 'serverless'].includes(kindOf(pkg.template))
    // The server goes first so its contract is regenerated before the frontend's types.
    const selected = catalog.packages
      .filter((pkg) => chosen.length === 0 || chosen.includes(pkg.dir))
      .sort((a, b) => Number(!isApi(a)) - Number(!isApi(b)))
    const has = (pkg, name) => name in pkg.commands
    // A partial run answers for its own packages; a sibling's concurrent edit is not its failure.
    const scope = partial ? selected.map((pkg) => pkg.dir) : undefined
    let failed = false

    const record = (label, ok, text) => {
      out(`${ok ? 'ok  ' : 'FAIL'} ${label.padEnd(24)} ${text}`)
      if (!ok) failed = true
    }
    const addCheck = (name, ok, detail = '') => {
      result.checks.push({ name, ok, detail })
      record(name, ok, detail)
    }
    const store = (pkg, name, outcome) => {
      const entry = (result.packages[pkg.dir] ??= {})
      entry[name] = outcome
    }
    // The keys come from the start tree; the end tree's must match for a result to be reusable.
    const startKey = keyFactory(root, startTree, catalog.packages, isApi, toolchain)
    const sources = options.reuse ? readSources(outDir) : []
    // The project-wide store answers after the task's own files; every run writes it.
    const shared = cacheDir(root)
    const fromStore = (pkg, name, key) => {
      if (!options.reuse || shared === undefined) return undefined
      const hit = readCached(shared, pkg.dir, name, key)
      if (hit === undefined) return undefined
      const { slug, file, finishedAt } = hit.origin
      return { entry: hit.entry, file, finishedAt, slug }
    }
    const lookup = (pkg, name) => {
      const key = startKey(pkg, name)
      return findReusable(sources, pkg.dir, name, key) ?? fromStore(pkg, name, key)
    }
    // `apiPort` is an isolated e2e suite's own API port, handed over as E2E_API_PORT.
    const step = async (pkg, name, hit, apiPort) => {
      if (hit !== undefined) {
        const reused = { file: hit.file, finishedAt: hit.finishedAt }
        if (hit.slug !== undefined) Object.assign(reused, { cache: true, slug: hit.slug })
        const entry = { ...hit.entry, reused }
        delete entry.carried
        store(pkg, name, entry)
        const { passed, failed: bad, skipped, flaky } = hit.entry
        const counts = `${passed} passed, ${bad} failed, ${skipped} skipped`
        const where = hit.slug === undefined ? hit.file : `cache: ${hit.slug}`
        const note = `reused (${where}, ${hit.finishedAt})`
        record(`${pkg.dir} ${name}`, true, `${counts}${flaky > 0 ? `, ${flaky} flaky` : ''}, ${note}`)
        return true
      }
      const fixed = timeouts[name] ?? timeouts.check
      const last = shared === undefined ? undefined : readDuration(shared, pkg.dir, name)
      const limit = limitFor(fixed, last, floor)
      const cwd = path.join(root, pkg.dir)
      const run = await runCommand(pkg.commands[name], {
        cwd,
        timeout: limit,
        env: name === 'testE2e' ? suiteEnv(env, apiPort) : undefined,
        reap: options.reap,
        reapInterval: options.reapInterval,
        reapQuery: options.reapQuery,
      })
      const outcome = stepOutcome(name, { ...run, limit })
      if (KEYED.includes(name)) outcome.key = startKey(pkg, name)
      if (apiPort !== undefined) outcome.apiPort = apiPort
      outcome.finishedAt = new Date().toISOString()
      if (outcome.ok && shared !== undefined) writeDuration(shared, pkg.dir, name, outcome.ms)
      if (run.timedOut && limit < fixed) clearDuration(shared, pkg.dir, name)
      store(pkg, name, outcome)
      const { passed, failed: bad, skipped } = outcome
      const counts = `${passed} passed, ${bad} failed, ${skipped} skipped`
      const flaky = outcome.flaky > 0 ? `, ${outcome.flaky} flaky` : ''
      const why = outcome.ok ? '' : ` (${outcome.reason})`
      const seconds = (outcome.ms / 1000).toFixed(1)
      record(`${pkg.dir} ${name}`, outcome.ok, `${counts}${flaky}, ${seconds}s${why}`)
      return outcome.ok
    }
    // A step that could not start: recorded as failed with the reason, no command run.
    const refuse = (pkg, name, reason) => {
      const none = { exit: null, passed: 0, failed: 0, skipped: 0, flaky: 0, ms: 0, log: null }
      store(pkg, name, { ...none, ok: false, reason })
      record(`${pkg.dir} ${name}`, false, reason)
    }

    // A step with nothing to run, for a command the template does not define.
    const skip = (pkg, name, reason) => {
      const none = { exit: null, passed: 0, failed: 0, skipped: 0, flaky: 0, ms: 0, log: null }
      store(pkg, name, { ...none, ok: true, reason })
      record(`${pkg.dir} ${name}`, true, reason)
    }

    // The database service is listed once, and started once, for testDb and the e2e migration.
    // A project with no such Compose service has its database inside the package (a local file),
    // so those steps are plain package commands and Docker is not involved.
    let listed
    const hasDatabase = async () => {
      listed ??= await runCommand(`${docker} compose config --services`, { cwd: root, timeout: MIN })
      return listed.exit === 0 && listed.output.split(/\s+/).includes('database')
    }
    // POSIX shells exit 127 for a missing command; cmd.exe says "not recognized".
    const dockerMissing = (run) =>
      run.exit === 127 || /not recognized|command not found|ENOENT/i.test(run.output)
    // The database is inside the package exactly when the project's API is serverless (a local
    // file, no Compose service); any other project must list a `database` service.
    const hasCompose = existsSync(path.join(root, 'docker-compose.yml'))
    const inPackage = catalog.packages.some((p) => kindOf(p.template) === 'serverless')
    let database
    const ensureDatabase = async () => {
      if (database !== undefined) return database
      if (inPackage) return (database = { ok: true })
      if (!(await hasDatabase())) {
        const reason = 'no database service in `docker compose config --services`'
        database = { ok: false, reason }
      } else {
        const up = await runCommand(`${docker} compose up -d --wait database`, {
          cwd: root,
          timeout: 5 * MIN,
        })
        database = up.exit === 0 ? { ok: true } : { ok: false, reason: tail(up.output, 5) }
      }
      addCheck('database', database.ok, database.reason ?? 'started')
      return database
    }

    // A lone frontend or a serverless API has no Compose file: nothing there needs Docker.
    const needsDocker =
      (!inPackage && selected.some((p) => has(p, 'testDb'))) ||
      (hasCompose &&
        (!partial || (!options.noE2e && selected.some((p) => has(p, 'testE2e')))))
    if (needsDocker) {
      await hasDatabase()
      if (dockerMissing(listed)) return fail2('docker unavailable')
    }

    // Steps 2 to 5, in the plan's order.
    // The first failed contract or check decides the run, so the long suites are not started.
    let blocker
    for (const pkg of selected) {
      if (!has(pkg, 'contract')) skip(pkg, 'contract', 'skipped: no contract command')
      else if (!(await step(pkg, 'contract', lookup(pkg, 'contract')))) {
        blocker ??= `${pkg.dir} contract`
      }
    }
    if (selected.some((pkg) => has(pkg, 'contract'))) {
      const afterContract = treeHash(root)
      const stale =
        afterContract === startTree ? [] : changedFiles(root, startTree, afterContract, scope)
      addCheck('contract-fresh', stale.length === 0, stale.join(', '))
    }
    // The checks run side by side (plan 036): each writes only inside its own package. A step's
    // timeout starts when the pool starts it; the first failure in catalog order is the blocker.
    const checked = selected.filter((pkg) => has(pkg, 'check'))
    const jobs = options.jobs ?? defaultJobs(os.availableParallelism())
    const passed = await pool(checked, jobs, (pkg) => step(pkg, 'check', lookup(pkg, 'check')))
    for (const pkg of selected) {
      if (has(pkg, 'check')) {
        if (!passed[checked.indexOf(pkg)]) blocker ??= `${pkg.dir} check`
      } else if (!partial) {
        refuse(pkg, 'check', 'no check command in .fullstack/catalog.yaml')
        blocker ??= `${pkg.dir} check`
      }
    }
    const withDb = selected.filter((p) => has(p, 'testDb'))
    for (const pkg of withDb) {
      if (blocker !== undefined) refuse(pkg, 'testDb', `skipped: ${blocker} failed`)
      else if (lookup(pkg, 'testDb') !== undefined) await step(pkg, 'testDb', lookup(pkg, 'testDb'))
      else {
        const db = await ensureDatabase()
        if (db.ok) await step(pkg, 'testDb')
        else refuse(pkg, 'testDb', db.reason)
      }
    }
    // A database in the Compose file with no testDb command would leave its suites unrun.
    if (!partial && withDb.length === 0 && hasCompose && (await hasDatabase())) {
      addCheck('testdb-defined', false, 'the database service exists but no package has testDb')
    }
    const e2e = options.noE2e ? [] : selected.filter((pkg) => has(pkg, 'testE2e'))
    if (blocker !== undefined) {
      for (const pkg of e2e) refuse(pkg, 'testE2e', `skipped: ${blocker} failed`)
    } else if (e2e.length > 0) {
      // Reused e2e steps need no database, migration or free port; only a step that runs does.
      const pending = []
      for (const pkg of e2e) {
        const hit = lookup(pkg, 'testE2e')
        if (hit !== undefined) await step(pkg, 'testE2e', hit)
        else pending.push(pkg)
      }
      if (pending.length > 0) {
        let ready = true
        // Every server's migrate runs, not only the selected ones: a frontend-only run still
        // needs the backend's database migrated.
        // A server with `e2eDb` prepares its own database in the e2e chain, so its dev
        // migrate is skipped; a 1.x server without it keeps the step.
        for (const pkg of catalog.packages.filter((p) => isApi(p) && has(p, 'migrate'))) {
          const db = await ensureDatabase()
          if (!db.ok) refuse(pkg, 'migrate', db.reason)
          else if (has(pkg, 'e2eDb')) skip(pkg, 'migrate', 'skipped: e2eDb prepares the e2e database')
          ready = db.ok && (has(pkg, 'e2eDb') || (await step(pkg, 'migrate'))) && ready
        }
        // The ports are probed once, before any suite starts: a plain suite needs every
        // package's (its config starts all the servers), an isolated one its own API's and those
        // of the packages it builds or starts.
        const inUse = async (wanted) => {
          const busy = []
          for (const [port, label] of wanted.filter(([port]) => port !== undefined)) {
            const status = await portStatus(port)
            if (!status.busy) continue
            busy.push(`port ${port} (${label}) is in use by PID ${status.pid ?? 'unknown'}`)
          }
          return busy
        }
        const everyPort = await inUse(catalog.packages.map((other) => [other.port, other.dir]))
        const free = []
        const portOf = (dir) => catalog.packages.find((other) => other.dir === dir)?.port
        for (const plan of suitePlans(pending, catalog.packages, isApi, has, env)) {
          const { pkg, isolated, apiPort, built } = plan
          const own = [
            [apiPort, `the API of ${pkg.dir}'s suite`],
            ...built.map((dir) => [portOf(dir), dir]),
          ]
          const busy = isolated ? await inUse(own) : everyPort
          if (busy.length > 0) refuse(pkg, 'testE2e', busy.join('; '))
          else if (ready) free.push(plan)
        }
        // Isolated suites whose closures share only the API run side by side (plan 038).
        const e2eJobs = options.e2eJobs ?? defaultE2eJobs(os.availableParallelism())
        await sideBySide(free, e2eJobs, ({ pkg, apiPort }) =>
          step(pkg, 'testE2e', undefined, apiPort),
        )
      }
    }

    // Steps 6 and 7 share one tree: the diff checks read it, and it must equal the start.
    const endTree = treeHash(root)
    if (base === undefined) addCheck('diff-checks', true, 'skipped: no base')
    else {
      for (const c of diffChecks(addedLines(root, base, endTree, scope))) {
        addCheck(c.name, c.ok, c.detail)
      }
    }
    if (retired.length > 0) {
      const dirs = (scope ?? catalog.packages.map((pkg) => pkg.dir)).filter(Boolean)
      try {
        const c = hitCheck('retired-terms', retiredHits(root, dirs, retired))
        addCheck(c.name, c.ok, c.detail)
      } catch (error) {
        addCheck('retired-terms', false, error.message)
      }
    }
    const forms = formCheck(root, catalog.packages.map((pkg) => pkg.dir), scope)
    addCheck(forms.name, forms.ok, forms.detail)
    // A partial run is the implementers' run; they cannot write README.md, so only a full
    // run checks it.
    if (!partial) {
      const c = readmeCheck(root)
      addCheck(c.name, c.ok, c.detail)
    }
    // A file the change adds outside every package, or under a scratch name, is the plan's or
    // nobody's (plan 039). Only a full run of a plan knows both the base and the plan.
    if (!partial && base !== undefined && planText !== undefined) {
      const diff = ['diff', '--name-only', '--no-renames', '--diff-filter=A', base, endTree]
      const added = git(root, diff).out.split('\n').filter(Boolean)
      const dirs = catalog.packages.map((pkg) => pkg.dir)
      const text = 'no commit needs it: name it in the plan or move it to the task folder scratch/'
      const stray = strayFiles(added, planText, dirs).map((file) => ({ file, line: 1, text }))
      const c = hitCheck('no-stray-file', stray)
      addCheck(c.name, c.ok, c.detail)
    }
    const moved = endTree === startTree ? [] : changedFiles(root, startTree, endTree, scope)
    addCheck('tree-unchanged', moved.length === 0, moved.join(', '))

    // The security trigger is a property of the whole change, so only a full run states it.
    if (!partial && base !== undefined) {
      const files = changedFiles(root, base, endTree)
      const patch = git(root, ['diff', '--unified=0', '--no-color', '--no-renames', base, endTree])
      result.security = securityFor(files, patch)
    }
    // A step is reusable only if it passed and its inputs were the same when the run ended.
    const endKey = keyFactory(root, endTree, catalog.packages, isApi, toolchain)
    for (const pkg of selected) {
      for (const name of KEYED) {
        const entry = result.packages[pkg.dir]?.[name]
        if (entry?.key === undefined) continue
        entry.reusable =
          entry.ok && completeKey(entry.key) && sameKey(entry.key, endKey(pkg, name))
        // A step taken from a result keeps its first origin, so the age limit is not refreshed.
        if (shared === undefined || entry.reused !== undefined) continue
        const { finishedAt } = entry
        writeCached(shared, pkg.dir, name, entry, {
          slug: path.basename(outDir),
          file: resultFile,
          finishedAt,
          partial,
        })
      }
    }
    if (shared !== undefined) sweepCache(shared)

    if (!partial && base !== undefined) {
      const fix = round === undefined ? undefined : { n: Number(round), base: options.roundBase }
      const names = writeReviewPackage(root, outDir, { base, tree: endTree, round: fix })
      result.review = names
      for (const name of names) out(`review: ${path.join(outDir, name)}`)
    }
    const done = finish(failed ? 1 : 0, { tree: endTree, ok: !failed })
    out(`verify: ${failed ? 'FAIL' : 'PASS'} ${endTree}`)
    return done
  }
}

if (isMain(import.meta.url, process.argv[1])) {
  let options
  try {
    options = parseArgs(process.argv.slice(2))
  } catch (error) {
    console.error(error.message)
    process.exit(2)
  }
  const { exit, result } = await runVerify(options)
  if (exit === 2) console.error(`verify: ${result.reason}`)
  process.exit(exit)
}

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import {
  FLOOR_MS,
  MAX_AGE_MS,
  cacheDir,
  clearDuration,
  limitFor,
  readCached,
  readDuration,
  sweepCache,
  writeCached,
  writeDuration,
} from './cache.mjs'

const temps = []
const temp = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'verify-cache-'))
  temps.push(dir)
  return dir
}
after(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true })
})

const git = (cwd, ...args) => {
  const config = ['-c', 'commit.gpgsign=false', '-c', 'core.fsmonitor=false']
  const run = spawnSync('git', [...config, ...args], { cwd, encoding: 'utf8' })
  assert.equal(run.status, 0, run.stderr)
}

const key = (hash) => ({
  packages: { site: hash },
  shared: 's1',
  command: 'bun run check',
  toolchain: { node: 'v26.0.0' },
})
const passing = (hash, extra = {}) => ({ ok: true, reusable: true, key: key(hash), ...extra })
const origin = { slug: 'task-a', file: 'verify.json', finishedAt: '2026-12-08T10:00:00.000Z' }
const NOW = Date.parse('2026-12-08T12:00:00.000Z')

test('a written passing step is read back by the same package, step and key only', () => {
  const dir = temp()
  assert.equal(writeCached(dir, 'site', 'check', passing('a'), origin), true)
  const hit = readCached(dir, 'site', 'check', key('a'), NOW)
  assert.deepEqual(hit.origin, origin)
  assert.equal(hit.entry.ok, true)
  assert.equal(readCached(dir, 'site', 'check', key('b'), NOW), undefined)
  assert.equal(readCached(dir, 'site', 'testE2e', key('a'), NOW), undefined)
  assert.equal(readCached(dir, 'admin', 'check', key('a'), NOW), undefined)
})

test('a failing or unreusable step is never written', () => {
  const dir = temp()
  assert.equal(writeCached(dir, 'site', 'check', passing('a', { ok: false }), origin), false)
  assert.equal(writeCached(dir, 'site', 'check', passing('a', { reusable: false }), origin), false)
  assert.equal(readdirSync(dir).length, 0)
})

test('an entry older than the limit is ignored and removed', () => {
  const dir = temp()
  writeCached(dir, 'site', 'check', passing('a'), origin)
  const later = Date.parse(origin.finishedAt) + MAX_AGE_MS + 1
  assert.equal(readCached(dir, 'site', 'check', key('a'), later), undefined)
  assert.equal(readdirSync(dir).length, 0)
})

test('a missing store reads as a miss and is not created by the read', () => {
  const dir = path.join(temp(), 'none')
  assert.equal(readCached(dir, 'site', 'check', key('a'), NOW), undefined)
  assert.equal(existsSync(dir), false)
})

test('cacheDir: every worktree of a repository shares the main checkout store', () => {
  const root = path.join(temp(), 'repo')
  git(temp(), 'init', '-q', root)
  git(root, 'config', 'user.email', 't@example.com')
  git(root, 'config', 'user.name', 't')
  git(root, 'commit', '-q', '--allow-empty', '-m', 'init')
  const tree = path.join(path.dirname(root), 'tree')
  git(root, 'worktree', 'add', '-q', tree)
  const expected = path.join(realpathSync(path.join(root, '.git')), 'fullstack-verify-cache')
  assert.equal(realpathSync.native(path.dirname(cacheDir(tree))), path.dirname(expected))
  assert.equal(path.basename(cacheDir(root)), 'fullstack-verify-cache')
  assert.equal(cacheDir(path.join(temp(), 'not-a-repo')), undefined)
})

// Review I3 and I4: expired entries of content never looked up again are swept once per run, and
// housekeeping never throws into the gate.
test('sweepCache removes expired entries and stale temp files, keeps fresh ones', () => {
  const dir = temp()
  writeCached(dir, 'site', 'check', passing('old'), origin)
  const stale = path.join(dir, readdirSync(dir)[0])
  writeCached(dir, 'site', 'check', passing('new'), origin)
  const fresh = path.join(dir, readdirSync(dir).find((name) => path.join(dir, name) !== stale))
  writeFileSync(path.join(dir, 'x.json.123.tmp'), '{')
  const long = (NOW - MAX_AGE_MS - 1000) / 1000
  utimesSync(stale, long, long)
  utimesSync(path.join(dir, 'x.json.123.tmp'), (NOW - 120_000) / 1000, (NOW - 120_000) / 1000)
  assert.equal(sweepCache(dir, NOW), 2)
  assert.deepEqual(readdirSync(dir).map((name) => path.join(dir, name)), [fresh])
  assert.equal(sweepCache(path.join(dir, 'none'), NOW), 0)
})

test('a failing removal of an expired entry is a miss, not a crash', () => {
  const dir = temp()
  writeCached(dir, 'site', 'check', passing('a'), origin)
  const later = Date.parse(origin.finishedAt) + MAX_AGE_MS + 1
  const remove = () => {
    throw Object.assign(new Error('busy'), { code: 'EBUSY' })
  }
  assert.equal(readCached(dir, 'site', 'check', key('a'), later, remove), undefined)
})

test('a step duration is kept per package step and the last pass wins', () => {
  const dir = path.join(temp(), 'store')
  assert.equal(readDuration(dir, 'site', 'testE2e'), undefined)
  assert.equal(writeDuration(dir, 'site', 'testE2e', 280_000), true)
  assert.equal(writeDuration(dir, 'site', 'check', 30_000), true)
  assert.equal(writeDuration(dir, 'site', 'testE2e', 300_000), true)
  assert.equal(readDuration(dir, 'site', 'testE2e'), 300_000)
  assert.equal(readDuration(dir, 'site', 'check'), 30_000)
  assert.equal(readDuration(dir, 'admin', 'check'), undefined)
})

test('an unreadable duration is no duration', () => {
  const dir = path.join(temp(), 'store')
  writeDuration(dir, 'site', 'check', 30_000)
  const [name] = readdirSync(dir)
  writeFileSync(path.join(dir, name), '{"ms":"soon"}')
  assert.equal(readDuration(dir, 'site', 'check'), undefined)
})

test('limitFor: three times the last pass, between the floor and the fixed limit', () => {
  const fixed = 20 * 60_000
  assert.equal(limitFor(fixed, undefined), fixed)
  assert.equal(limitFor(fixed, 60_000), FLOOR_MS)
  assert.equal(limitFor(fixed, 280_000), 840_000)
  assert.equal(limitFor(fixed, 600_000), fixed)
  assert.equal(limitFor(3 * 60_000, 30_000), 3 * 60_000)
  assert.equal(limitFor(20_000, 100, 1500), 1500)
})

test('clearDuration forgets one step and is quiet when there is nothing to forget', () => {
  const dir = path.join(temp(), 'store')
  writeDuration(dir, 'site', 'testE2e', 280_000)
  writeDuration(dir, 'site', 'check', 30_000)
  clearDuration(dir, 'site', 'testE2e')
  clearDuration(dir, 'site', 'testE2e')
  clearDuration(path.join(dir, 'absent'), 'site', 'check')
  clearDuration(undefined, 'site', 'check')
  assert.equal(readDuration(dir, 'site', 'testE2e'), undefined)
  assert.equal(readDuration(dir, 'site', 'check'), 30_000)
})

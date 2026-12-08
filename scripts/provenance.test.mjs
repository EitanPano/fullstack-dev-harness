import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { FRONTEND_DIRS, isFrontendDir, readProvenance } from './provenance.mjs'

// Shaped like the generator's `yaml` stringify output, including a folded long command.
const single = [
  'deploy: single',
  'packages:',
  '  frontend:',
  '    template: frontend/react',
  '    http:',
  '      port: 5173',
  '    commands:',
  '      check: >-',
  '        bun run typecheck && bun run lint',
  '      testDb: >-',
  '        docker compose up -d --wait database',
  '        && bun run test',
  '      dev: bun run dev # reload',
  '  backend:',
  '    template: server/python-fastapi',
  '    http:',
  '      port: 8000',
  '    commands:',
  '      check: uv run poe check',
  '      contract: "uv run poe contract"',
  '',
].join('\n')

function read(text) {
  const dir = mkdtempSync(path.join(tmpdir(), 'provenance-'))
  const file = path.join(dir, 'catalog.yaml')
  writeFileSync(file, text)
  try {
    return readProvenance(file)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test('single: deploy, templates and ports', () => {
  const result = read(single)
  assert.equal(result.deploy, 'single')
  assert.deepEqual(
    result.packages.map(({ name, dir, template, port }) => ({ name, dir, template, port })),
    [
      { name: 'frontend', dir: 'frontend', template: 'frontend/react', port: 5173 },
      { name: 'backend', dir: 'backend', template: 'server/python-fastapi', port: 8000 },
    ],
  )
})

test('commands: folded lines are joined, plain and quoted values are read', () => {
  const [frontend, backend] = read(single).packages
  assert.deepEqual(frontend.commands, {
    check: 'bun run typecheck && bun run lint',
    testDb: 'docker compose up -d --wait database && bun run test',
    dev: 'bun run dev',
  })
  assert.deepEqual(backend.commands, { check: 'uv run poe check', contract: 'uv run poe contract' })
})

test('a package with no commands block has an empty command map', () => {
  const result = read(['packages:', '  frontend:', '    template: frontend/react', ''].join('\n'))
  assert.deepEqual(result.packages[0].commands, {})
})

test('a port stays out of the commands', () => {
  const [frontend] = read(single).packages
  assert.equal(frontend.port, 5173)
  assert.equal('port' in frontend.commands, false)
})

test('split: deploy is read as written', () => {
  assert.equal(read(single.replace('deploy: single', 'deploy: split')).deploy, 'split')
})

test('absent deploy line leaves deploy undefined', () => {
  assert.equal(read(single.replace('deploy: single\n', '')).deploy, undefined)
})

test('a lone package has no deploy and keeps its port', () => {
  const lone = ['packages:', '  frontend:', '    template: frontend/react']
  const result = read([...lone, '    http:', '      port: 5173', ''].join('\n'))
  assert.equal(result.deploy, undefined)
  assert.equal(result.packages.length, 1)
  assert.equal(result.packages[0].port, 5173)
})

test('CRLF line endings', () => {
  const result = read(single.replace(/\n/g, '\r\n'))
  assert.equal(result.deploy, 'single')
  assert.equal(result.packages[1].port, 8000)
})

test('a leading BOM', () => {
  assert.equal(read(`﻿${single}`).deploy, 'single')
})

test('a quoted package key is read as its own package', () => {
  const result = read(single.replace('  backend:', '  "backend":'))
  assert.equal(result.packages[1].name, 'backend')
  assert.equal(result.packages[1].template, 'server/python-fastapi')
  assert.equal(result.packages[0].template, 'frontend/react')
})

test('an unparsed package key does not attach facts to the previous package', () => {
  const result = read(single.replace('  backend:', '  ? backend'))
  assert.equal(result.packages.length, 1)
  assert.equal(result.packages[0].template, 'frontend/react')
  assert.equal(result.packages[0].port, 5173)
})

test('a missing file gives an empty result', () => {
  const result = readProvenance(path.join(tmpdir(), 'provenance-does-not-exist.yaml'))
  assert.deepEqual(result, { deploy: undefined, packages: [] })
})

test('a literal block joins its lines with newlines, a folded one with spaces', () => {
  const text = [
    'packages:',
    '  backend:',
    '    template: server/x',
    '    commands:',
    '      check: |',
    '        one',
    '        two',
    '      lint: >',
    '        three',
    '        four',
    '',
  ].join('\n')
  assert.deepEqual(read(text).packages[0].commands, { check: 'one\ntwo', lint: 'three four' })
})

const nested = [
  'stack: astro-cloudflare',
  'providers: {}',
  'packages:',
  '  KEY:',
  '    template: serverless/cloudflare',
  '    version: 1.0.0',
  '    flags: { jobs: false }',
  '    capabilities: {}',
  '    commands:',
  '      check: bun run check',
  '      testDb: bun run test:db',
  '    http: { port: 8788, health: /api/health }',
  '  frontend:',
  '    template: frontend/astro',
  '    commands:',
  '      check: bun run check',
  '    http: { port: 4321, health: / }',
  '',
].join('\n')

for (const key of ['serverless/cloudflare', '"serverless/cloudflare"', "'serverless/cloudflare'"]) {
  test(`a two-segment package key ${key} is one package and the keys after it still read`, () => {
    const result = read(nested.replace('KEY', key))
    assert.equal(result.deploy, undefined)
    assert.deepEqual(
      result.packages.map((pkg) => pkg.dir),
      ['serverless/cloudflare', 'frontend'],
    )
    const [api, web] = result.packages
    assert.equal(api.template, 'serverless/cloudflare')
    assert.equal(api.port, 8788)
    assert.deepEqual(api.commands, { check: 'bun run check', testDb: 'bun run test:db' })
    assert.equal(web.template, 'frontend/astro')
    assert.equal(web.port, 4321)
  })
}

test('answers.brand and the v1.4.0 start and e2eDb commands: brand stays out of the commands', () => {
  const text = [
    'deploy: single',
    'answers:',
    '  brand:',
    '    displayName: Plant Care',
    '    primary: "#2f6f4e"',
    '    radius: lg',
    'packages:',
    '  frontend:',
    '    template: frontend/next',
    '    http:',
    '      port: 3000',
    '    commands:',
    '      check: bun run check',
    '  backend:',
    '    template: server/bun-express',
    '    http:',
    '      port: 4000',
    '    commands:',
    '      start: bun run start',
    '      e2eDb: >-',
    '        docker compose up -d --wait database',
    '        && bun run db:e2e',
    '',
  ].join('\n')
  const result = read(text)
  assert.equal(result.deploy, 'single')
  assert.equal(result.packages.length, 2)
  assert.equal(result.packages[0].port, 3000)
  assert.deepEqual(result.packages[0].commands, { check: 'bun run check' })
  assert.deepEqual(result.packages[1].commands, {
    start: 'bun run start',
    e2eDb: 'docker compose up -d --wait database && bun run db:e2e',
  })
})

test('isFrontendDir takes the four types and app-<tool> only', () => {
  for (const ok of ['site', 'platform', 'admin', 'app', 'app-billing', 'app-time-sheet']) {
    assert.equal(isFrontendDir(ok), true, ok)
  }
  for (const bad of ['frontend', 'web', 'app-', 'App', 'site/x', 'admin2', 'apps', 'app--x', '']) {
    assert.equal(isFrontendDir(bad), false, bad)
  }
  assert.match(FRONTEND_DIRS, /site.*platform.*app-<tool>.*admin/)
})

// Plan 036: the project-written list of packages a package's e2e suite builds or starts.
test('e2eDependsOn reads in flow and block form, undefined when absent', () => {
  const text = [
    'packages:',
    '  serverless/cloudflare:',
    '    template: serverless/cloudflare',
    '    commands:',
    '      check: bun run check',
    '  site:',
    '    template: frontend/astro',
    '    e2eDependsOn: [serverless/cloudflare]',
    '  admin:',
    '    template: frontend/angular',
    '    e2eDependsOn:',
    '      - serverless/cloudflare',
    "      - 'site' # built by its e2e chain",
    '    commands:',
    '      testE2e: bun run test:e2e',
    '  sdk-widget:',
    '    template: sdk/browser',
    "    e2eDependsOn: [ 'serverless/cloudflare', \"site\" ]",
    '  app:',
    '    template: frontend/react',
    '    e2eDependsOn: []',
    '',
  ].join('\n')
  const byDir = Object.fromEntries(read(text).packages.map((pkg) => [pkg.dir, pkg]))
  assert.equal(byDir['serverless/cloudflare'].e2eDependsOn, undefined)
  assert.deepEqual(byDir.site.e2eDependsOn, ['serverless/cloudflare'])
  assert.deepEqual(byDir.admin.e2eDependsOn, ['serverless/cloudflare', 'site'])
  assert.deepEqual(byDir.admin.commands, { testE2e: 'bun run test:e2e' })
  assert.deepEqual(byDir['sdk-widget'].e2eDependsOn, ['serverless/cloudflare', 'site'])
  assert.deepEqual(byDir.app.e2eDependsOn, [])
})

// Review C1: a shape the line scan cannot read must fail loudly, never narrow to nothing.
test('e2eDependsOn: a key-indent block reads; a scalar, split flow or empty block errs', () => {
  const pkgs = (lines) => {
    const head = ['packages:', '  api:', '    template: serverless/cloudflare', '  site:']
    const text = [...head, '    template: frontend/astro', ...lines, ''].join('\n')
    return read(text).packages.find((pkg) => pkg.dir === 'site')
  }
  const level = pkgs(['    e2eDependsOn:', '    - api', '    commands:', '      check: c'])
  assert.deepEqual(level.e2eDependsOn, ['api'])
  assert.deepEqual(level.commands, { check: 'c' })
  for (const lines of [
    ['    e2eDependsOn: api'],
    ['    e2eDependsOn: [api,', '      site]'],
    ['    e2eDependsOn:', '    commands:', '      check: c'],
  ]) {
    const site = pkgs(lines)
    assert.match(site.e2eDependsOnError ?? '', /e2eDependsOn/, lines.join(' / '))
  }
})

// Plan 038: a package whose e2e suite starts its own API on E2E_API_PORT says so.
test('e2eIsolated reads true only as written; absent or anything else is not isolated', () => {
  const text = [
    'packages:',
    '  site:',
    '    template: frontend/astro',
    '    e2eIsolated: true',
    '    e2eDependsOn:',
    '      - serverless/cloudflare',
    '  admin:',
    '    template: frontend/angular',
    "    e2eIsolated: 'true' # quoted",
    '  app:',
    '    template: frontend/react',
    '    e2eIsolated: false',
    '  platform:',
    '    template: frontend/vue',
    '    e2eIsolated: yes',
    '  serverless/cloudflare:',
    '    template: serverless/cloudflare',
    '',
  ].join('\n')
  const byDir = Object.fromEntries(read(text).packages.map((pkg) => [pkg.dir, pkg]))
  assert.equal(byDir.site.e2eIsolated, true)
  assert.deepEqual(byDir.site.e2eDependsOn, ['serverless/cloudflare'])
  assert.equal(byDir.admin.e2eIsolated, true)
  assert.equal(byDir.app.e2eIsolated, false)
  assert.equal(byDir.platform.e2eIsolated, false)
  assert.equal(byDir['serverless/cloudflare'].e2eIsolated, undefined)
})

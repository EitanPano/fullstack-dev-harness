import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { strayFiles } from './checks.mjs'
import { formCheck, formFiles, formHits, FORMS } from './forms.mjs'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (file) => readFileSync(path.join(repo, file), 'utf8')
const long = (count) => Array.from({ length: count }, (_, i) => `w${i}`).join(' ')

// The header and ruler of a form's table section, then the given rows.
const rows = (name, title, ...more) => {
  const columns = FORMS[name].sections[title].table
  return [`| ${columns.join(' | ')} |`, `| ${columns.map(() => '---').join(' | ')} |`, ...more]
}
// A form with every section empty; `over` replaces a section's body, `intro` the text above.
const blank = (name, over = {}, intro = 'What this file is.') => {
  const body = Object.entries(FORMS[name].sections).flatMap(([title, spec]) => [
    `## ${title}`,
    ...(over[title] ?? (spec.table === undefined ? [] : rows(name, title))),
  ])
  return ['# Title', `<!-- form: ${name} -->`, intro, ...body].join('\n')
}
const texts = (name, over, intro) => formHits('f.md', blank(name, over, intro)).map((h) => h.text)
const conventions = (...more) => ({ Rules: rows('conventions/1', 'Rules', ...more) })

const SHIPPED = {
  '.doc/conventions.md': 'conventions/1',
  '.doc/product-definition.md': 'product/1',
  '.doc/architecture.md': 'architecture-root/1',
  '.doc/glossary.md': 'glossary/1',
  '.plan/000-backlog.md': 'backlog/1',
  'scripts/package-doc/design.md': 'design/1',
  'scripts/package-doc/architecture-frontend.md': 'architecture-frontend/1',
  'scripts/package-doc/architecture-sdk.md': 'architecture-sdk/1',
  'scripts/package-doc/architecture-server.md': 'architecture-server/1',
  'scripts/package-doc/architecture-serverless.md': 'architecture-serverless/1',
}

describe('doc forms', () => {
  it('passes every form the harness ships, each under its own name', () => {
    assert.deepEqual(Object.values(SHIPPED).sort(), Object.keys(FORMS).sort())
    for (const [file, name] of Object.entries(SHIPPED)) {
      const text = read(file)
      assert.ok(text.includes(`<!-- form: ${name} -->`), file)
      assert.deepEqual(formHits(file, text), [], file)
    }
  })
  it('passes an empty form of every kind, and a file with no form line whatever it holds', () => {
    for (const name of Object.keys(FORMS)) assert.deepEqual(texts(name), [], name)
    assert.deepEqual(formHits('x.md', `# Project conventions\n\n- ${long(300)}\n`), [])
  })

  it('passes a row within the cap', () => {
    const row = '| code | Prices are integer cents. | `backend/` | plan 004 |'
    assert.deepEqual(texts('conventions/1', conventions(row)), [])
  })
  it('fails a paragraph under a table', () => {
    assert.deepEqual(texts('conventions/1', conventions('', `- ${long(60)}`)), [
      '"Rules" holds 61 words of text (cap 20): move it into a row',
    ])
  })
  it('fails a cell over its cap, naming the heading, the column and the line', () => {
    const over = conventions(`| code | ${long(31)} | all | plan 001 |`)
    assert.deepEqual(formHits('c.md', blank('conventions/1', over)), [
      { file: 'c.md', line: 7, text: '"Rules" Rule: 31 words (cap 30)' },
    ])
  })
  it('fails a kind the form does not know, and free text above the first section', () => {
    const kind = texts('conventions/1', conventions('| process | Do it. | all | plan 001 |'))
    assert.deepEqual(kind, ['"Rules" Kind is one of precedence, design, code, test, tool'])
    assert.deepEqual(texts('conventions/1', conventions('| `tool` | Do it. | all | plan 1 |')), [])
    assert.deepEqual(texts('conventions/1', {}, long(61)), [
      "61 words above the first section (cap 60): use the form's sections",
    ])
  })
  it('does not count a comment, and keeps the line numbers after one', () => {
    const comment = `<!-- ${long(80)}\n${long(80)} -->`
    const over = { Rules: [comment, ...rows('conventions/1', 'Rules', `| code | ${long(31)} | a | p |`)] }
    assert.equal(formHits('c.md', blank('conventions/1', over))[0].line, 9)
  })
  it('fails a changed header, a short row, a new section and a missing one', () => {
    assert.match(texts('conventions/1', { Rules: ['| Rule | Why |'] })[0], /needs the columns/)
    assert.match(texts('conventions/1', conventions('| a | b |'))[0], /2 cells, not 4/)
    const extra = `${blank('conventions/1')}\n## Delivery\ntext`
    assert.deepEqual(
      formHits('c.md', extra).map((hit) => hit.text),
      ['"Delivery" is no section of this form: use one it has, or the plan'],
    )
    assert.deepEqual(
      formHits('c.md', blank('conventions/1').replace('## Rules', '## Code')).map((h) => h.text),
      ['section "Rules" is missing', '"Code" is no section of this form: use one it has, or the plan'],
    )
  })
  it('reads an escaped pipe as part of its cell', () => {
    const row = '| design | `--radius sm\\|md\\|lg` only | all | plan 002 |'
    assert.deepEqual(texts('conventions/1', conventions(row)), [])
  })

  it('caps a free section and each of its list items, continuation lines included', () => {
    assert.deepEqual(texts('product/1', { Purpose: [long(81)] }), [
      '"Purpose" holds 81 words of text (cap 80): cite the plan',
    ])
    const criteria = ['- AC01 — short.', `- AC02 — ${long(30)}`, `  ${long(10)}`, '', long(30)]
    assert.deepEqual(texts('product/1', { 'Acceptance Criteria': criteria }), [
      '"Acceptance Criteria" item: 43 words (cap 40)',
    ])
  })
  it('caps a glossary meaning, a component cell and a dependency row', () => {
    const term = `| org | ${long(31)} | table \`org\` |`
    assert.deepEqual(texts('glossary/1', { 'Core Terms': rows('glossary/1', 'Core Terms', term) }), [
      '"Core Terms" Meaning: 31 words (cap 30)',
    ])
    const dep = rows('architecture-root/1', 'External Dependencies', `| mail | ${long(26)} | X |`)
    assert.deepEqual(texts('architecture-root/1', { 'External Dependencies': dep }), [
      '"External Dependencies" Wrapped in: 26 words (cap 25)',
    ])
  })
  it('holds a backlog to one task a line with a known marker', () => {
    const queue = [
      '- [ ] user can sign in with email',
      '- [ ] the post list | stack:frontend | figma:https://figma.com/file/x',
      '- [ ] migrate the store | stack:backend',
    ]
    const done = ['- [x] add the data layer | stack:backend (2026-12-01, plan 002)']
    assert.deepEqual(texts('backlog/1', { Queue: queue, DONE: done }), [])
    const bad = [
      '- [ ] a task | stack:fullstack',
      '  a note under it',
      'A paragraph about priorities.',
      `- [ ] ${long(29)}`,
    ]
    assert.deepEqual(texts('backlog/1', { Queue: bad }), [
      '"Queue" marker "stack:fullstack": use stack:frontend, stack:backend or figma:<url>',
      '"Queue" holds one task a line, `- [ ] <title>`: the detail goes in its plan',
      '"Queue" holds one task a line, `- [ ] <title>`: the detail goes in its plan',
      '"Queue" task: 32 words (cap 30)',
    ])
  })
  it('closes every package form: a new section fails in each kind, a long change fails', () => {
    for (const name of Object.keys(FORMS).filter((key) => key.startsWith('architecture-'))) {
      const extra = `${blank(name)}\n## Operational notes\n${long(5)}`
      assert.match(formHits('a.md', extra)[0].text, /"Operational notes" is no section/, name)
    }
    for (const kind of ['frontend', 'sdk', 'server', 'serverless']) {
      const name = `architecture-${kind}/1`
      const log = rows(name, 'Change Log', `| 2026-12-08 | 040 | ${long(26)} |`)
      assert.deepEqual(texts(name, { 'Change Log': log }), ['"Change Log" Change: 26 words (cap 25)'], kind)
    }
    assert.deepEqual(texts('architecture-serverless/1', { Auth: [long(201)] }), [
      '"Auth" holds 201 words of text (cap 200): cite the plan',
    ])
  })

  it('reads the root forms in a full run only, and every markdown file of a package .doc', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'forms-'))
    for (const dir of ['.doc', '.plan', 'site/.doc', 'sdk-chat/.doc', 'serverless/cloudflare/.doc']) {
      mkdirSync(path.join(root, dir), { recursive: true })
    }
    const put = (file, text) => writeFileSync(path.join(root, file), text)
    put('.doc/conventions.md', blank('conventions/1', conventions('', `- ${long(60)}`)))
    put('.doc/glossary.md', blank('glossary/1'))
    put('.plan/000-backlog.md', blank('backlog/1'))
    put('site/.doc/design.md', blank('design/1'))
    put('site/.doc/architecture.md', blank('architecture-frontend/1'))
    put('site/.doc/notes.txt', 'not a form')
    put('sdk-chat/.doc/architecture.md', `${blank('architecture-sdk/1')}\n## Roadmap\nx`)
    put('serverless/cloudflare/.doc/architecture.md', blank('architecture-serverless/1'))
    const dirs = ['site', 'sdk-chat', 'serverless/cloudflare', 'backend']
    assert.deepEqual(formFiles(root, dirs), [
      '.doc/conventions.md',
      '.doc/glossary.md',
      '.plan/000-backlog.md',
      'site/.doc/architecture.md',
      'site/.doc/design.md',
      'sdk-chat/.doc/architecture.md',
      'serverless/cloudflare/.doc/architecture.md',
    ])
    assert.deepEqual(formFiles(root, dirs, ['site']), ['site/.doc/architecture.md', 'site/.doc/design.md'])
    assert.equal(formCheck(root, dirs, ['site']).ok, true)
    assert.equal(formCheck(root, dirs, ['sdk-chat']).ok, false)
    const full = formCheck(root, dirs)
    assert.match(full.detail, /\.doc\/conventions\.md:\d+ "Rules" holds 61 words/)
    assert.match(full.detail, /sdk-chat\/\.doc\/architecture\.md:\d+ "Roadmap" is no section/)
  })
})

describe('stray files', () => {
  const plan = 'Steps\n1. `backend/src/api/post/` and `tools/seed.mjs`\n'
  const stray = (files) => strayFiles(files, plan, ['backend', 'serverless/cloudflare'])
  it('passes a file in a package, in a harness folder, or one the plan names', () => {
    const files = [
      'backend/src/api/post/routes.ts',
      'serverless/cloudflare/src/x.ts',
      '.plan/040-2026-12-09-post.md',
      '.doc/glossary.md',
      'tools/seed.mjs',
    ]
    assert.deepEqual(stray(files), [])
  })
  it('fails a file at the root and one in a new top-level folder', () => {
    assert.deepEqual(stray(['notes.md', 'out/report.html']), ['notes.md', 'out/report.html'])
  })
  it('fails a scratch name inside a package, unless the plan names its folder', () => {
    assert.deepEqual(stray(['backend/debug-run.mjs', 'backend/server.log', 'backend/tmp/a.json']), [
      'backend/debug-run.mjs',
      'backend/server.log',
      'backend/tmp/a.json',
    ])
    assert.deepEqual(stray(['backend/src/api/post/debug.ts']), [])
  })
})

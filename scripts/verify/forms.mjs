// The `doc-forms` check: a project file that carries `<!-- form: <name>/<n> -->` keeps the
// shape of that form. A form asked for one line a rule and got paragraphs (plan 039), so the
// shape is checked, not requested. A file without the line is an older project's and passes.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { check } from './checks.mjs'

const MARK = /<!--\s*form:\s*([a-z-]+\/\d+)\s*-->/
const SOURCED = ['Source']

// A section is one of three kinds, every number a word cap:
// - `table`: its columns; `cell` a cell, `prose` the text around the table, `values` what a
//   column may hold;
// - `free`: prose up to the cap; `item` one list item with its continuation lines;
// - `lines`: one task a line, `markers` what may follow ` | `.
// A form refuses any other `##` heading, and `intro` caps the text above the first one.
const table = (columns, more = {}) => ({ table: columns, cell: 30, prose: 40, ...more })
const free = (cap, item) => ({ free: cap, item })
const changeLog = table(['Date', 'Plan', 'Change'], { cell: 25 })
const dataModel = table(['Entity', 'Owner', 'Key fields'])
const TASK = /^- \[[ x]\] \S/
const MARKERS = /^(?:stack:(?:frontend|backend)|figma:\S+)$/

export const FORMS = {
  'conventions/1': {
    intro: 60,
    sections: {
      Rules: table(['Kind', 'Rule', 'Applies to', ...SOURCED], {
        prose: 20,
        values: { Kind: ['precedence', 'design', 'code', 'test', 'tool'] },
      }),
    },
  },
  'product/1': {
    intro: 60,
    sections: {
      Purpose: free(80),
      'Problem Statement': free(80),
      'Value Proposition': free(50),
      'Target Users': free(80, 40),
      'Product Scope': free(300, 30),
      'Auth and Tenancy': free(120, 50),
      Frontends: table(
        ['Directory', 'Host', 'Audience', 'Search and sharing', 'Sign-in', 'Offline'],
        { cell: 20, prose: 80 },
      ),
      'Non-functional Requirements': free(200, 40),
      Design: free(260, 40),
      'Acceptance Criteria': free(700, 40),
      'Ready to plan': free(80, 30),
    },
  },
  'architecture-root/1': {
    intro: 100,
    sections: {
      'Primary Components': table(['Component', 'Responsibility', 'Runs as'], { cell: 35 }),
      'Data Flow': free(200, 60),
      'External Dependencies': table(['Service', 'Wrapped in', 'Configured by'], { cell: 25 }),
      'Operational Concerns': free(450, 110),
    },
  },
  'glossary/1': {
    intro: 50,
    sections: {
      'Core Terms': table(['Term', 'Meaning', 'Used as']),
      Actions: free(60),
      Rules: free(80, 30),
    },
  },
  'backlog/1': {
    intro: 150,
    sections: {
      Queue: { lines: TASK, words: 30, markers: MARKERS },
      DONE: { lines: TASK, words: 30 },
    },
  },
  'design/1': {
    intro: 110,
    sections: {
      'Reference apps': free(60),
      'Primary viewport': free(60),
      Tokens: table(['Group', 'Decides', 'This frontend', ...SOURCED]),
      Shell: free(120),
      'Page patterns': table(['Pattern', 'Layout', 'States: loading, empty, error', ...SOURCED]),
      Components: table(['Component', 'Use it when', ...SOURCED]),
      Rules: table(['Rule', ...SOURCED]),
    },
  },
  'architecture-frontend/1': {
    intro: 70,
    sections: {
      Routes: table(['Route', 'Who may open it', 'Page']),
      State: table(['State', 'Holds', 'Kept in']),
      Roles: free(80, 40),
      'Change Log': changeLog,
    },
  },
  'architecture-sdk/1': {
    intro: 70,
    sections: {
      Modules: table(['Module', 'Does on a host page', 'Display', 'Events it sends']),
      'Public API': table(['Call or option', 'For']),
      Telemetry: free(80, 40),
      'Change Log': changeLog,
    },
  },
  // The server's Auth section ships the template's auth model, 400 words of it.
  'architecture-server/1': {
    intro: 70,
    sections: {
      'Data Store': free(140, 60),
      'Data Model': dataModel,
      API: free(100, 45),
      Auth: free(520, 230),
      'Change Log': changeLog,
    },
  },
  'architecture-serverless/1': {
    intro: 70,
    sections: {
      'Data Store': free(100, 45),
      'Data Model': dataModel,
      API: free(100, 45),
      Auth: free(200, 60),
      'Change Log': changeLog,
    },
  },
}

const words = (text) => text.split(/\s+/).filter(Boolean).length

// A comment keeps its line breaks, so a hit still names the right line.
const withoutComments = (text) =>
  text.replace(/<!--[\s\S]*?-->/g, (comment) => comment.replace(/[^\n]/g, ''))

// The cells of a table row; `\|` is a literal pipe.
function cells(line) {
  const inner = line.trim().replace(/^\|/, '').replace(/\|$/, '')
  return inner.split(/(?<!\\)\|/).map((cell) => cell.trim())
}

const isRow = (line) => line.trim().startsWith('|')
const isRuler = (line) => /^\s*\|[\s:|-]+\|\s*$/.test(line)
const isItem = (line) => /^\s*(?:[-*]|\d+\.)\s/.test(line)

// The list items of a section, each with the lines that continue it: `[{ line, text }]`.
function items(body) {
  const found = []
  let open = null
  for (const entry of body) {
    if (isItem(entry.text)) {
      open = { line: entry.line, text: entry.text }
      found.push(open)
    } else if (entry.text.trim() === '') open = null
    else if (open !== null) open.text += ` ${entry.text}`
  }
  return found
}

const textOf = (entries) => entries.map((entry) => entry.text).join(' ')

function tableHits(section, spec, hit) {
  const name = `"${section.title}"`
  const rows = section.body.filter((entry) => isRow(entry.text))
  const prose = words(textOf(section.body.filter((entry) => !isRow(entry.text))))
  if (prose > spec.prose) {
    hit(section.line, `${name} holds ${prose} words of text (cap ${spec.prose}): move it into a row`)
  }
  const columns = spec.table
  const [header, ...rest] = rows
  if (header === undefined || cells(header.text).join('|') !== columns.join('|')) {
    hit(header?.line ?? section.line, `${name} needs the columns ${columns.join(' | ')}`)
    return
  }
  for (const row of rest.filter((entry) => !isRuler(entry.text))) {
    const found = cells(row.text)
    if (found.length !== columns.length) {
      hit(row.line, `${name} row has ${found.length} cells, not ${columns.length}`)
      continue
    }
    found.forEach((cell, at) => {
      const size = words(cell)
      if (size > spec.cell) hit(row.line, `${name} ${columns[at]}: ${size} words (cap ${spec.cell})`)
      const allowed = spec.values?.[columns[at]]
      if (allowed !== undefined && !allowed.includes(cell.replaceAll('`', ''))) {
        hit(row.line, `${name} ${columns[at]} is one of ${allowed.join(', ')}`)
      }
    })
  }
}

function freeHits(section, spec, hit) {
  const name = `"${section.title}"`
  const size = words(textOf(section.body))
  if (size > spec.free) {
    hit(section.line, `${name} holds ${size} words of text (cap ${spec.free}): cite the plan`)
  }
  if (spec.item === undefined) return
  for (const item of items(section.body)) {
    const count = words(item.text)
    if (count > spec.item) hit(item.line, `${name} item: ${count} words (cap ${spec.item})`)
  }
}

function lineHits(section, spec, hit) {
  const name = `"${section.title}"`
  const known = 'use stack:frontend, stack:backend or figma:<url>'
  for (const entry of section.body.filter((line) => line.text.trim() !== '')) {
    if (!spec.lines.test(entry.text)) {
      hit(entry.line, `${name} holds one task a line, \`- [ ] <title>\`: the detail goes in its plan`)
      continue
    }
    const size = words(entry.text)
    if (size > spec.words) hit(entry.line, `${name} task: ${size} words (cap ${spec.words})`)
    const bad = entry.text
      .split(' | ')
      .slice(1)
      .find((part) => spec.markers !== undefined && !spec.markers.test(part.trim()))
    if (bad !== undefined) hit(entry.line, `${name} marker "${bad.trim()}": ${known}`)
  }
}

// `[{ file, line, text }]` for one file's text; [] when it carries no known form line.
export function formHits(file, raw) {
  const form = FORMS[MARK.exec(raw)?.[1]]
  if (form === undefined) return []
  const hits = []
  const hit = (line, text) => hits.push({ file, line, text })
  const lines = withoutComments(raw.replace(/\r\n/g, '\n')).split('\n')
  const sections = []
  lines.forEach((text, index) => {
    const title = /^##\s+(.+?)\s*$/.exec(text)?.[1]
    if (title !== undefined) sections.push({ title, line: index + 1, body: [] })
    else if (sections.length > 0) sections.at(-1).body.push({ text, line: index + 1 })
  })
  const first = sections[0]?.line ?? lines.length + 1
  const intro = words(lines.slice(0, first - 1).filter((text) => !/^#\s/.test(text)).join(' '))
  if (intro > form.intro) {
    hit(1, `${intro} words above the first section (cap ${form.intro}): use the form's sections`)
  }
  const present = new Set(sections.map((section) => section.title))
  for (const title of Object.keys(form.sections)) {
    if (!present.has(title)) hit(1, `section "${title}" is missing`)
  }
  for (const section of sections) {
    const spec = form.sections[section.title]
    if (spec === undefined) {
      const text = `"${section.title}" is no section of this form: use one it has, or the plan`
      hit(section.line, text)
    } else if (spec.table !== undefined) tableHits(section, spec, hit)
    else if (spec.lines !== undefined) lineHits(section, spec, hit)
    else freeHits(section, spec, hit)
  }
  return hits
}

const ROOT_FORMS = [
  '.doc/conventions.md',
  '.doc/product-definition.md',
  '.doc/architecture.md',
  '.doc/glossary.md',
  '.plan/000-backlog.md',
]

// The forms a project holds: the root ones (a full run only, `dirs` undefined) and every
// markdown file in a package's `.doc/`, whatever the package's kind.
export function formFiles(root, packageDirs, dirs) {
  const here = (file) => existsSync(path.join(root, file))
  const files = dirs === undefined ? ROOT_FORMS.filter(here) : []
  for (const dir of dirs ?? packageDirs) {
    const folder = path.join(root, dir, '.doc')
    if (!existsSync(folder)) continue
    for (const name of readdirSync(folder).sort()) {
      if (name.endsWith('.md')) files.push(`${dir}/.doc/${name}`)
    }
  }
  return files
}

export function formCheck(root, packageDirs, dirs) {
  const hits = formFiles(root, packageDirs, dirs).flatMap((file) =>
    formHits(file, readFileSync(path.join(root, file), 'utf8')),
  )
  return check('doc-forms', hits)
}

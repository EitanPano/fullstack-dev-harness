// A command behind a shell keyword (`do rm -r x`) or inside a brace block (`{ rm -r x; }`, a
// PowerShell script block) runs like any other, so every hook judges it.
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { braceBlocks } from '../lib/guardrail.mjs'
import { shellVerdict } from './harness.mjs'

const label = options =>
  [options?.role, options?.tool].filter(Boolean).map(part => ` [${part}]`).join('')

const blocks = (command, options) =>
  test(`blocks: ${JSON.stringify(command)}${label(options)}`, () => {
    assert.equal(shellVerdict(command, options).blocked, true, 'expected a block')
  })

const passes = (command, options) =>
  test(`passes: ${JSON.stringify(command)}${label(options)}`, () => {
    const verdict = shellVerdict(command, options)
    assert.equal(verdict.blocked, false, `unexpected block by ${verdict.hook}: ${verdict.stderr}`)
  })

for (const command of [
  'for i in 1; do rm -rf somedir; done',
  'for i in 1\ndo\n  rm -rf somedir\ndone',
  'if true; then rm -rf somedir; fi',
  'if false; then :; else rm -rf somedir; fi',
  'if false; then :; elif rm -rf somedir; then :; fi',
  'if rm -rf somedir; then :; fi',
  'while rm -rf somedir; do :; done',
  'until rm -rf somedir; do :; done',
  '! rm -rf somedir',
  'if ! rm -rf somedir; then :; fi',
  '{ rm -rf somedir; }',
  'cleanup() { rm -rf somedir; }; cleanup',
  'command -v bun && command rm -rf somedir',
  'for f in a; do cat .env; done',
  'if true; then printenv; fi',
  '{ cat .env; }'
]) {
  blocks(command)
}
for (const command of [
  'if ($true) { Remove-Item -Recurse -Force somedir }',
  'foreach ($d in $dirs) { Remove-Item -Recurse -Force $d }',
  'Get-ChildItem | ForEach-Object { Remove-Item -Recurse -Force $_ }',
  'Get-ChildItem | %{Remove-Item -Recurse -Force $_}',
  'try { Get-Content .env } catch { }'
]) {
  blocks(command, { tool: 'PowerShell' })
}

for (const command of [
  'for f in a; do cp a AGENTS.md; done',
  'for f in a; do echo x > AGENTS.md; done',
  'if true; then tee AGENTS.md < /dev/null; fi',
  '{ cp a AGENTS.md; }'
]) {
  blocks(command, { role: 'backend' })
}

// The same shapes around a harmless command, and braces that open no block.
for (const command of [
  'for f in a b; do echo "$f"; done',
  'if test -f package.json; then cat package.json; fi',
  'while read -r line; do echo "$line"; done < package.json',
  // `command -v` looks a name up and runs nothing.
  'command -v bun',
  'if ! command -v bun > /dev/null 2>&1; then echo missing; fi',
  '{ echo one; echo two; }',
  'echo ${HOME} a.{js,ts} {1..3}',
  'find . -name "*.log" -exec ls {} +',
  'git stash show stash@{0}',
  "awk '{ print $1 }' package.json"
]) {
  passes(command)
  passes(command, { role: 'backend' })
}
for (const command of [
  'Get-ChildItem | ForEach-Object { $_.Name }',
  'if (Test-Path package.json) { Get-Content package.json }',
  'Get-ChildItem | Where-Object { $_.Length -gt 5 } | Select-Object @{ n = "kb"; e = { $_.Length } }'
]) {
  passes(command, { tool: 'PowerShell' })
  passes(command, { tool: 'PowerShell', role: 'backend' })
}

test('a brace nest too deep to judge level by level is refused with a reason', () => {
  const verdict = shellVerdict('{ '.repeat(4000))
  assert.equal(verdict.blocked, true)
  assert.match(verdict.stderr, /nested brace blocks/)
})

test('braceBlocks returns the text of each block, outermost first, strings left alone', () => {
  assert.deepEqual(braceBlocks('a { b { c } d } "{ e }" ${f} g.{h,i} @{ j = 1 }'), [
    ' b { c } d ',
    'h,i',
    ' j = 1 '
  ])
  assert.deepEqual(braceBlocks('find . -exec ls {} + ; x%{y}'), ['y'])
  assert.deepEqual(braceBlocks('f() { open'), [' open'])
})

// A command substitution inside double quotes still runs (`echo "$(rm -r x)"`), in bash and in
// PowerShell, so every hook judges it as a command; single quotes keep it literal.
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { quotedSubstitutions } from '../lib/guardrail.mjs'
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

// Destructive commands and secret reads, for everyone.
for (const command of [
  'echo "$(rm -rf somedir)"',
  'echo "`rm -rf somedir`"',
  'echo "kept $(rm -rf somedir) kept"',
  'x="$(rm -rf somedir)"',
  'echo "$(echo "$(rm -rf somedir)")"',
  'echo "$(cat .env)"',
  'echo "`cat .env`"',
  'echo "${x:-$(cat .env)}"',
  'echo "$(printenv)"'
]) {
  blocks(command)
}
blocks('Write-Output "$(Remove-Item -Recurse -Force somedir)"', { tool: 'PowerShell' })
blocks('Write-Output "$(Get-Content .env)"', { tool: 'PowerShell' })

// Shell write channels, for a role agent.
for (const command of [
  'x="$(tee AGENTS.md < /dev/null)"',
  'echo "$(cp a AGENTS.md)"',
  'echo "$(echo x > AGENTS.md)"',
  'echo "`echo x > AGENTS.md`"'
]) {
  blocks(command, { role: 'backend' })
}

// Single quotes and an escaped `$` keep the text literal; a harmless substitution passes.
for (const command of [
  "echo '$(rm -rf somedir)'",
  "echo '`rm -rf somedir`'",
  'echo "\\$(rm -rf somedir)"',
  'echo "$(date)"',
  'echo "built at `date`"',
  'git log --format="%h $(git rev-parse --abbrev-ref HEAD)"'
]) {
  passes(command)
  passes(command, { role: 'backend' })
}
// PowerShell's backtick is its escape character, not a substitution.
passes('Write-Output "one`ntwo`tthree"', { tool: 'PowerShell' })
passes('Write-Output "$(Get-Date)"', { tool: 'PowerShell' })
passes('Write-Output "$($a.Length) > $($b.Length)"', { tool: 'PowerShell', role: 'backend' })

// Nesting: a shell's command string, arithmetic, a `)` inside an inner string.
blocks('bash -c \'echo "$(rm -rf somedir)"\'')
blocks('echo "$((1 + $(cat .env | wc -l)))"')
blocks('echo "$(echo ")"; rm -rf somedir)"')
passes('echo "$((count > 3))"', { role: 'backend' })

// An expanding heredoc body runs a substitution whatever quotes it holds, and so does a body a
// shell reads; an apostrophe in a body does not hide the command after it.
blocks('cat <<EOF\n"$(rm -rf somedir)"\nEOF')
blocks("cat <<EOF\n'$(rm -rf somedir)'\nEOF")
blocks('bash <<\'EOF\'\necho "$(rm -rf somedir)"\nEOF')
blocks('cat <<EOF\nit\'s\nEOF\necho "$(rm -rf somedir)"')
// A body `cat` prints or an interpreter reads is data, or code of another language.
passes('cat <<\'EOF\'\nsay "$(echo x > backend/f)"\nEOF', { role: 'backend' })
passes("node - <<'EOF'\nconsole.log(`${a} > ${b}`)\nEOF", { role: 'reviewer' })
passes('git commit -m "$(cat <<\'EOF\'\nfix: don\'t read "$(thing)" twice\nEOF\n)"')
// A message `cat` prints from a quoted heredoc is literal, whatever it names in backticks.
passes('git commit -m "$(cat <<\'EOF\'\nfix: remove the `.env` loader\nEOF\n)"')
passes('gh pr create --body "$(cat <<\'EOF\'\nBlocks `rm -rf` inside a string\nEOF\n)"')
// Typed straight into the string the same backticks run, and so does a nested escaped pair.
blocks('git commit -m "remove the `cat .env` call"')
blocks('echo "`echo \\`rm -rf somedir\\``"')

test('a nest too deep to scan is refused with a reason', () => {
  const verdict = shellVerdict('"$('.repeat(4000))
  assert.equal(verdict.blocked, true)
  assert.match(verdict.stderr, /nested command substitutions/)
})

test('quotedSubstitutions returns each body once, outermost first', () => {
  assert.deepEqual(quotedSubstitutions('echo "a $(b "$(c)") d" \'$(e)\' "`f`"'), ['b "$(c)"', 'f'])
  assert.deepEqual(quotedSubstitutions('echo "$((1 + $(g)))" "\\$(h)" $(i)'), ['g'])
  assert.deepEqual(quotedSubstitutions('echo "one`ntwo" "three`tfour"'), [])
})

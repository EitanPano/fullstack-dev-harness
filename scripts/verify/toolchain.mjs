import { spawnSync } from 'node:child_process'
import process from 'node:process'

// The runtimes a step key records (plan 036): a result shared across tasks for days must not
// outlive a runtime upgrade. Browsers and database images are pinned by lockfiles and the
// Compose file, which the key already covers.
export const MISSING = 'missing'
const TOOLS = { bun: 'bun', bunx: 'bun', uv: 'uv' }

// The tools the packages' command lines start with, sorted and named once.
export function toolsOf(packages) {
  const found = new Set()
  for (const pkg of packages) {
    for (const line of Object.values(pkg.commands)) {
      const first = line.trim().split(/\s+/)[0]
      if (first in TOOLS) found.add(TOOLS[first])
    }
  }
  return [...found].sort()
}

// `<tool> --version`, first line; undefined when it cannot run. Windows needs the shell for shims.
export function readVersion(tool) {
  // One command line, not an argument list: Node deprecates arguments with `shell` (DEP0190), and
  // `tool` is one of the fixed names in TOOLS.
  const win = process.platform === 'win32'
  const run = spawnSync(win ? `${tool} --version` : tool, win ? [] : ['--version'], {
    encoding: 'utf8',
    shell: win,
    timeout: 10_000,
    windowsHide: true,
  })
  const line = (run.stdout ?? '').trim().split(/\r?\n/)[0]
  return run.status === 0 && line !== '' ? line : undefined
}

export function fingerprint(packages, version = readVersion) {
  const result = { node: process.version }
  for (const tool of toolsOf(packages)) result[tool] = version(tool) ?? MISSING
  return result
}

# .orchestrate/

What a run produces, and nothing a commit needs. Everything here but this README is
git-ignored. A plan is never here: it is written in `.plan/` from its first draft, and
`<plan>` below is its file name without `.md`.

| Path | Written by | Read by |
| --- | --- | --- |
| `<plan>/backend.md`, `<plan>/frontend.md`, `<plan>/qa.md` | the stage's agent | the dev loop, the reviewers, QA |
| `<plan>/review.md`, `<plan>/review-security.md` | the reviewer (general, security) | the dev loop, the implementers, later reviews |
| `<plan>/ticket.md` | the orchestrator, or the driver when the tracker is `none` | the dev loop |
| `<plan>/verify.json` | `scripts/verify.mjs` (the full run; carries `tree`, `ok` and `security`) | the dev loop, the reviewers, QA |
| `<plan>/verify-partial.json` | `scripts/verify.mjs` (the last `--package` or `--no-e2e` run, one file for backend and frontend, its passing steps reused per package) | the implementers |
| `<plan>/review.diff`, `<plan>/review-fix-<n>.diff` | `scripts/verify.mjs` (the full run with a Base; the fix-round diff) | the reviewers |
| `<plan>/scratch/` | any agent: a probe script, a log, a note, a screenshot | whoever wrote it |
| `<plan>/summary/` | `scripts/run-summary.mjs`, when an agent or the session stops | you, the dev loop's last summary |
| `.run/<session>.jsonl` | `.claude/hooks/record-run.mjs`, one line per hook event | `scripts/run-summary.mjs` |
| `guidance/<version>/<id>.md` | `scripts/guidance.mjs` | the frontend agent |

Every report starts with `Stage:`, `Task:` and `Verdict:` lines. `Verdict:` is
informational: the loop branches on `verify`'s exit code and the reports' findings.

## summary/

Three files, written by hooks and a script with no model in the path.

| File | Holds | From |
| --- | --- | --- |
| `USAGE.md` | minutes, tool calls and tokens per stage and agent; the gate runs | the transcripts, `verify-runs.jsonl` |
| `TOOLS.md` | calls, failures and seconds per agent and tool; refusals; the slowest calls | the run log |
| `EXECUTION.md` | the timeline, each stage's verdict and field lines, potential security issues | the run log, the reports, `verify.json` |

The run log holds a program and its first argument or a path, never a whole command: a command
can carry a secret. A security row is a signal to read, not a finding: a network call, a new
dependency, a remote git command, a process stop, a path outside the repository, a secret-file
name, a guardrail refusal.

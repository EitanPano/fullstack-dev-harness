# Fewer gate runs per task: narrower step keys, no gate run for the round base, cheaper fix loops

Status: done
Owner: Eitan
Approval: Eitan, 2026-12-08 ("DO EVERYTHING that reduces long wait times. also parallel e2e i guess")
Last updated: 2026-12-08
Input: Eitan's request of 2026-12-08 for a version that removes the loop's long waits, and the
measurement of the same day (a four-package project, 44 loop tasks, read from its session
transcripts; all before v1.9.0). Design: `.superpowers/specs/2026-12-08-fewer-gate-runs-design.md`
(local). Parallel e2e is plan 038, in the same release round.
Branch: `feat/fewer-gate-runs`, cut from `origin/dev` b2a7501, in `.claude/worktrees/fewer-gate-runs`.
Base: b2a7501
Stages: harness scripts and instruction text. No role agent runs. Lean gates: both suites per
step, one review of the branch.

## Goal

The loop waits on `verify` less, because the same suite executes fewer times per task.

Measured before (per task, the driver waiting): `testE2e` 20 min, `check` 6.8 min, `testDb`
1.3 min. The longest suite (about 1000 tests, 280 s) executed 5.9 times per task for the driver;
role agents failed 235 `check` runs and 84 e2e runs in their fix loops; three suites hung to the
20-minute limit.

- A change that cannot alter a step's result does not re-run it.
- A fix round costs one full gate run, not two.
- A red gate is fixed against the one failing command, then confirmed once.
- A hung suite fails at three times its last pass, not at the fixed limit.
- Each task records its gate runs and their cost.

## Scope

**In**: `scripts/verify.mjs`, `scripts/verify/reuse.mjs`, `scripts/verify/cache.mjs`, new
`scripts/verify/runlog.mjs`, `scripts/loop-stats.mjs`, their tests; the verify text of
`.claude/skills/dev-loop/SKILL.md`, `.claude/agents/qa.md`, `backend.md`, `frontend.md` and
`.claude/README.md`.

**Out**:
- parallel e2e (plan 038);
- a faster suite (workers, sharding): the project's;
- the flaky rule, the driver's model, per-package review;
- any edit to a project, including its `e2eDependsOn` lines.

## Assumptions

- `check` reads every file of its package (`format:check` is `prettier --check .`), so its key
  keeps the whole subtree.
- `contract`, `testDb` and `testE2e` read no package doc: `<pkg>/.doc/**` and `<pkg>/*.md`.
- A suite builds or starts a dependency and never runs its tests, so `<dep>/tests/**` is no
  input of a dependent's `testE2e`. Checked in the catalog at v1.20.0: no template script or
  source reads a `tests/` path at run time. Eitan's ruling of 2026-12-08: the rule holds for
  every project, declared or not ("do everything").
- QA's tests are gated by the run after the fixes, or by section 6's last run when no fix
  round follows; QA proves its own files first.
- `.orchestrate/` is git-ignored, so the run log never enters a tree hash.

## Open Questions

None.

## Steps

Each step test-first: the red run, then the code, then both suites
(`node --test ".claude/hooks/test/*.test.mjs"`, `node --test "scripts/**/*.test.mjs"`).

1. `scripts/verify/reuse.mjs` — `keyFactory` hashes three variants per package and tree from
   one `git ls-tree -r`: `full` (today's subtree hash) for `check`; `code` (without `.doc/**`
   and package-root `*.md`) for the package's own `contract`, `testDb`, `testE2e`; `built`
   (`code` without `tests/**`) for the other packages of a `testE2e` closure. A package absent
   from the tree stays `missing`. `scripts/verify.test.mjs` key cases.
2. `scripts/verify.mjs` — `--tree`: prints the working tree's hash (`treeHash`) and exits 0;
   runs no command, writes no file, needs no plan; any other flag beside it but `--root` is a
   usage error.
3. `scripts/verify/cache.mjs`, `scripts/verify.mjs` — the store keeps the last passing
   duration per package step (`durations.json`, written atomically); a step's limit is
   `min(fixed limit, max(5 min, 3 × that duration))`, the fixed limit when none is known.
4. `scripts/verify/runlog.mjs`, `scripts/verify.mjs` — every run appends one line to
   `<out>/verify-runs.jsonl`: `startedAt`, `finishedAt`, `exit`, `partial`, `round`, and per
   step `ms`, `ok`, `reused`. An exit 2 run logs too. A failed append never fails the run.
5. `scripts/loop-stats.mjs` — per slug: gate runs, minutes executed, steps reused, read from
   the run log beside the project's `.orchestrate/<slug>/`.
6. Text, net zero words or fewer per file: dev-loop verify paragraph (the key rule) and
   section 5 step 1 (`--tree`); `qa.md` step 6 (the package's `typecheck` and `lint` on its
   files); `backend.md` and `frontend.md` Gates (the failing command alone, then the partial
   run once); `.claude/README.md` verify lines. `scripts/docs.test.mjs` passes.

## Validation

- V01 — a `.doc/` or package-root `.md` change leaves `contract`, `testDb`, `testE2e`
  reusable and makes `check` miss — proof: `verify.test.mjs`
- V02 — a change under a dependency's `tests/` leaves the dependent's `testE2e` reusable and
  makes the dependency's own steps miss; a source change makes both miss — proof:
  `verify.test.mjs`
- V03 — `--tree` prints the hash a run's `verify.json` holds, runs nothing, writes nothing —
  proof: `verify.test.mjs`
- V04 — a step whose last pass took 2 s is stopped at the 5-minute floor's scaled test value,
  and a step with no history keeps the fixed limit — proof: `verify.test.mjs`, `cache.test.mjs`
- V05 — each run appends one whole line; reused steps are marked; exit 2 logs; an unwritable
  log does not change the exit — proof: `runlog.test.mjs`, `verify.test.mjs`
- V06 — `loop-stats` sums the log per slug — proof: `loop-stats.test.mjs`
- V07 — both suites green; `docs.test.mjs` caps hold — proof: the two `node --test` commands
- P1 — on Eitan's word, in a real project after the update: the next five loop tasks read from
  `verify-runs.jsonl`; expected about half of the 28 min of gate wait per task — proof: the logs

## Risks

- A narrowed key vouches for a suite that did read the left-out files — the rule is fixed and
  documented; `verify` without `--reuse` runs everything; the README names the two left-out sets.
- Without the round-base run, QA's broken test file reddens the post-fix run — QA's own
  `typecheck`, `lint` and test run on its files (step 6).
- A scaled limit stops a healthy suite on a slower day — three times the last pass, never
  under five minutes, never over the fixed limit; a pass updates the duration.
- The key's shape changes — every cached entry misses once after the update.

## Changes during the task
- 2026-12-08, build: the durations are one small file per package step in the store
  (`d-<hash>.json`), not one `durations.json`: two runs never rewrite a shared file, and the
  sweep bounds them. The whole-run shortcut logs a line too (`unchanged: true`).
- 2026-12-08, build: `--tree`, the limit, the run log and `loop-stats` were red first; the
  three key cases and the `loop-stats` cases were written before their code but not run red.
  The limit case first read a real duration and failed under the full suite's load; it now
  states the duration it scales.
- 2026-12-08, review (Opus, whole branch): ship with fixes, no P0. P1 fixed test-first: a
  step stopped at its scaled limit kept the short duration, so a suite that grew past it would
  fail every run; a timeout under the fixed limit now forgets the duration. P2s fixed: the
  limit case states every step's duration and is named for what it proves; the implementers'
  Gates step says "until it exits 0" again; `e2eDb` "if any"; two lines over 100 columns.
- 2026-12-08, build: both suites green (hooks 2916, scripts 599). Text: dev-loop 2555 → 2555
  words, `frontend.md` −4, `backend.md` −1, `qa.md` 0, `.claude/README.md` 0 (the `--jobs 1`
  note left the README; `verify`'s usage text holds it).
- 2026-12-08, release: merged into `dev` (#117), released as harness `v1.10.0`; open: P1 (the
  five-task measurement in a real project, on Eitan's word, read with `loop-stats`).

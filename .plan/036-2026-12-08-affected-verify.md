# Affected-only verify: a project-wide step cache, declared e2e dependencies, parallel checks

Status: done
Owner: Eitan
Approval: Eitan, 2026-12-08 ("activate")
Last updated: 2026-12-08
Input: Eitan's request of 2026-12-08: "ci/cd, tests and verification should be triggered only
for changed modules (something like turborepo)"; the pain is `verify` time in the dev loop, in
real projects with four packages (`site`, `admin`, `serverless`, `sdk`). His rulings the same
session: approach B′ + C (a content-keyed cache shared across tasks with declared dependencies,
plus parallel checks), not skip-by-diff; parallel e2e is a separate, later cross-repo round; the
design approved as written (`.superpowers/specs/2026-12-08-affected-verify-design.md`, local).
Scope ruling: this repository only. No catalog change; no edit to any project.
Branches: harness `feat/affected-verify`, cut from `origin/dev` ab47489, in
`.claude/worktrees/affected-verify`.
Base: ab47489
Stages: harness scripts and instruction text. No role agent runs. Lean gates: both suites per
step, one review of the branch.

## Goal

The first full `verify` of a task reruns only what changed since any earlier passing run in the
project, and the run still counts as the full gate:

- a passing `contract`, `check`, `testDb` or `testE2e` step is reused across tasks when its
  content key is equal;
- a package's `testE2e` key covers itself and its declared `e2eDependsOn` closure, not every
  package, once the project declares it;
- the `check` steps run concurrently, capped by `--jobs`.

Measured target (a four-package project, 44 past tasks, cold first run 716 s): about 475 s on
average, about 110 s for an admin-only task.

## Scope

**In**: `scripts/verify.mjs`, `scripts/verify/reuse.mjs`, new `scripts/verify/cache.mjs`,
`scripts/verify/graph.mjs`, `scripts/verify/toolchain.mjs`, `scripts/verify/pool.mjs`,
`scripts/provenance.mjs`; their tests; `.claude/harness.json` (new files, group `harness`);
`.claude/skills/dev-loop/SKILL.md` and `.claude/README.md` verify text; the version line at
release.

**Out**:
- skip-by-diff against Base and a project CI workflow (`- [ ] Project CI: affected packages since Base, from e2eDependsOn`);
- parallel e2e (`- [ ] Parallel e2e: per-suite ports, database and Worker state, a catalog major`);
- that project's own e2e speed and its `e2eDependsOn` lines (Eitan's, in that project);
- a cache over environment variables or git-ignored files (unchanged known gap).

## Assumptions

- `catalog.yaml` stays the one place a package is described; `e2eDependsOn` is an optional,
  project-written key the generator never emits (design §3).
- No declaration keeps today's e2e key (every package), so an updated project loses no coverage.
- The whole-run shortcut keeps reading the task's own `verify.json` with the same plan and Base:
  the review diff and the diff checks depend on Base.
- The store lives under `git rev-parse --git-common-dir` (shared by worktrees, never in a tree
  hash); a temp-then-rename write makes concurrent writers safe.
- Packages install separately and meet only through `openapi.json`, so `check` keys stay own
  package plus shared inputs.
- Windows reaping is per process tree (`reap.mjs` walks parent PIDs), so concurrent steps do
  not reap each other; S6 proves it.

## Open Questions

1. Version: this is additive (new flag, new optional key, faster runs, same exit codes). Ship
   as harness minor `v1.9.0`? Recommended: yes, minor; no catalog release, no lock bump.
   > Not answered at activation; the recommendation stands until Eitan says otherwise.

## Steps

Each step test-first: the red run, then the code, then both suites
(`node --test ".claude/hooks/test/*.test.mjs"`, `node --test "scripts/**/*.test.mjs"`).

1. `scripts/provenance.mjs` — `readProvenance` reads `e2eDependsOn` per package, flow
   (`[a, b]`) and block (`- a`) forms, into `pkg.e2eDependsOn` (undefined when absent);
   `scripts/provenance.test.mjs`.
2. `scripts/verify/graph.mjs` — `e2eClosure(packages, dir)`: own dir plus the transitive
   closure, cycle-safe; `undefined` declaration → every package; `validateGraph` returns the
   first unknown entry; `verify.mjs` exits 2 on it, naming package and entry;
   `scripts/verify/graph.test.mjs`.
3. `scripts/verify/toolchain.mjs` — `fingerprint(packages)`: Node `process.version`, plus
   `bun --version` and `uv --version` when any command's first word is `bun`/`bunx`/`uv`; an
   unreadable version is `missing`; run once per verify; `scripts/verify/toolchain.test.mjs`.
4. `scripts/verify/reuse.mjs` — `keyFactory(root, tree, packages, isServer, toolchain)`: no
   `base`; adds `toolchain`; `testE2e` packages from `e2eClosure`; `completeKey` also refuses a
   `missing` toolchain part. `scripts/verify.test.mjs` key tests change from `base` to
   `toolchain` (a changed assertion, justified in the report, no test removed).
5. `scripts/verify/cache.mjs` — `cacheDir(root)`, `writeCached(dir, entry, origin)` for every
   step a run marks `reusable` with `flaky` 0, origin `{ slug | out basename, file, finishedAt,
   partial }`; `readCached(dir, key)` ignores and deletes entries older than 30 days.
   `verify.mjs` `lookup` tries the task's own files first, then the store; a store hit prints
   `reused (cache: <slug>, <time>)` and records `reused.cache: true`;
   `scripts/verify/cache.test.mjs` and `verify.test.mjs` cases.
6. `scripts/verify/pool.mjs` + `verify.mjs` — `--jobs <n>` (default
   `min(4, max(1, floor(cpus / 2)))`, `--jobs 1` serial); after the contracts and
   `contract-fresh`, the checks run through the pool; each prints its whole line on finish;
   `result.packages` keeps catalog order; a failed check blocks `testDb` and `testE2e`, running
   checks finish; the timeout clock starts at the step's start; `verify.test.mjs` cases with
   marker-file rendezvous (no timing), and one Windows case with two concurrent steps whose
   children survive each other's reaping.
7. `scripts/scaffold.test.mjs` — a project's `e2eDependsOn` line survives a three-way apply.
8. `.claude/harness.json` — the four new modules and their tests in group `harness`;
   `scripts/manifest.test.mjs` passes.
9. Text, net zero words or fewer: `scripts/verify.mjs` header and `USAGE` (`--jobs`; the key
   without Base); `.claude/skills/dev-loop/SKILL.md` verify paragraph (cross-task reuse,
   `e2eDependsOn`, `--jobs`); `.claude/README.md` verify line and recovery note (delete the
   cache directory, or run without `--reuse`); `scripts/docs.test.mjs` passes.

## Validation

- V01 — a step key holds `toolchain` and no `base`; two tasks with different Bases reuse each
  other's passing step — proof: `verify.test.mjs` cross-task case
- V02 — a changed own subtree, dependency subtree, shared input, command or toolchain makes a
  cached step miss — proof: `verify.test.mjs` / `cache.test.mjs` negative cases
- V03 — without `e2eDependsOn` a `testE2e` key covers every package; with it, own plus
  closure, and a change to an undeclared sibling leaves it reusable — proof: `graph.test.mjs`,
  `verify.test.mjs`
- V04 — `e2eDependsOn` parses in both forms; an unknown entry exits 2 naming it; a cycle
  terminates — proof: `provenance.test.mjs`, `graph.test.mjs`
- V05 — a failing, flaky or end-key-changed step is never written to the store; an entry older
  than 30 days is ignored and removed — proof: `cache.test.mjs`
- V06 — under `--jobs 4` four checks overlap, under `--jobs 1` none do; a failed check blocks
  `testDb` and `testE2e`; output lines are whole and `verify.json` order is the catalog's —
  proof: `verify.test.mjs` pool cases
- V07 — scaffold keeps a project's `e2eDependsOn` line — proof: `scaffold.test.mjs`
- V08 — both suites green; `docs.test.mjs` caps hold — proof: the two `node --test` commands
- P1 — on Eitan's word, in that four-package project after the update: one admin-only and one site-only
  task's first full verify, compared to the design's table — proof: their `verify.json` times

## Risks

- A stale pass vouches across tasks — the key is content plus toolchain, flaky passes are never
  shared, entries expire at 30 days, `verify` without `--reuse` bypasses everything.
- A wrong or missing `e2eDependsOn` skips an e2e suite that should run — no declaration keeps
  today's broad key; the docs say to list every package the suite builds or starts.
- Parallel checks contend for CPU and trip timeouts — the cap is modest, `--jobs 1` restores
  serial, limits unchanged.
- A `check` that writes outside its package races a sibling — `tree-unchanged` already fails
  such a run; the step's owner fixes the template or project.
- The store under `.git/` surprises someone cleaning a checkout — the README recovery note
  names it.

## Changes during the task
- 2026-12-08, build: an undeclared package reached through a closure is a leaf unless it has its
  own e2e suite, then it widens to every package (review I2); unreadable `e2eDependsOn` shapes
  exit 2 (review C1); the store is swept once per run (review I3); housekeeping never throws and
  the pool settles before rejecting (review I4); the whole-run shortcut compares the toolchain,
  now recorded in `verify.json` (review I1).
- 2026-12-08, build: no manifest edit (its globs cover the new files); two Base tests rewritten
  to the approved rule, none removed; `.claude/README.md` +42 words, reported, not cut.
- 2026-12-08, review (Opus, whole change): with fixes; C1, I1–I4 fixed test-first; M1, M2, M4,
  M5 deferred (see the final message).
- 2026-12-08, release: merged into `dev` (#113), released as harness `v1.9.0`; open: P1 (the
  four-package measurement, on Eitan's word) and the deferred minors.

---
summary: Plan for faster CI: the one CI job split into parallel jobs, the end-to-end specs in four shards, one `checks` gate.
last_verified: 2026-11-29
---

# Plan: ci-speed

## Goal
Every change waits on CI before it merges, often 2–7 times per PR, because `main` must be up to date and several sessions merge in parallel. CI takes 17–24 minutes, about 80 % of it the end-to-end specs run one at a time, so the owner and the agents spend most of a change's life waiting. This plan cuts CI to about 6–7 minutes without dropping or loosening any check.

## Scope
- In: `.github/workflows/ci.yml` split into parallel jobs (fast checks, four end-to-end shards, images and scans, audits and static checks) and a gate job named `checks`; `fullyParallel` on in CI so the shards split by test; the KB pages that describe CI.
- Out: any change to what a check runs or how strict it is (commands, severity levels, `continue-on-error`, the pinned action SHAs and image digests, retries, timeouts); branch protection settings; Vitest in parallel, lint and typecheck caches or concurrency in `npm run check` (rejected for now, D-060); the merge-branch and verify skills; fixing the two flaky specs on the status page; `next.config.ts` and the build (the performance plan's area); a `concurrency` block or other CI changes nobody asked for.

## Done criteria
- [ ] On the PR's last CI run every job passes and the gate `checks` passes — checked by `gh pr checks <number>`: `fast`, `e2e (1)` to `e2e (4)`, `images`, `audits` and `checks` all `pass`.
- [ ] CI's wall time (the run's start to the `checks` job's end) is 9 minutes or less, against 17–24 before — checked by `gh run view <run-id> --json createdAt,updatedAt,jobs` on the PR's last run; both times go in the PR body.
- [ ] The four shards together run each of the 311 tests once — checked by `CI=1 npx playwright test --list --shard=<n>/4` with the CI env for n = 1 to 4: the totals add up to the unsharded `--list` total, and the job logs of the four shards show the same counts.
- [ ] Every step of the old job still runs with the same command and settings — checked by a table in the PR body that maps each old step name to its new job, made from `git diff main -- .github/workflows/ci.yml`.
- [ ] A failing job fails the gate — checked once on the PR: a temporary commit that makes one Vitest assertion fail turns `fast` and `checks` red while the other jobs pass, and its revert turns both green.
- [ ] Branch protection is unchanged — checked by `gh api repos/roland-b19/life_tracker/branches/main/protection --jq '.required_status_checks'` before and after: `strict: true`, contexts `["checks"]`.
- [ ] `npm run check` passes locally.

## Decisions
- D-060: CI runs its checks in parallel jobs, the end-to-end specs in four shards, one worker each with `fullyParallel` on, behind one gate job `checks`; replaces D-048.
- D-004: the production audit blocks, the full audit only reports (kept as is).
- D-005: Chromium only, `next dev` with `AUTH_DEV` (kept as is).

## Steps
1. [ ] Turn on `fullyParallel` in CI: set `fullyParallel: true` in `playwright.config.ts` and rewrite its comment: tests run in parallel locally on four workers; CI runs one worker per runner and splits the tests across shards (D-060). Keep `workers: process.env.CI ? 1 : 4`. — files: `playwright.config.ts` (change); tests: `CI=1 npx playwright test --list --shard=<n>/4` for n = 1 to 4 with `DATABASE_URL` and `DATABASE_URL_MIGRATE` set to the local test database (each 77–78 tests, 311 in all), then `npm run check`.
2. [ ] Split `ci.yml` into jobs that run at once. Keep the triggers, the top-level `permissions` and every step's command, `with:` settings, pinned SHA and comment. Each job checks out the repo; a job that needs Node also runs the Setup Node 24 step and `npm ci --ignore-scripts`.
   - `fast`: the Postgres 17.6 service and the job env as today; Create test role, Migrate database, Fast checks.
   - `e2e`: `strategy: { fail-fast: false, matrix: { shard: [1, 2, 3, 4] } }`, the same Postgres service and env; Create test role, Migrate database, Read Playwright version, Cache Playwright browsers, Install Chromium, then `npm run e2e -- --shard=${{ matrix.shard }}/4`; the report upload on failure is named `playwright-report-${{ matrix.shard }}` so the four never clash.
   - `images`: Build production container, the SBOM steps, Scan production container, Build reminder worker image, Scan reminder worker container.
   - `audits`: checkout with `fetch-depth: 0` (gitleaks reads the history), Setup Node 24, Worker dependency audit, Validate Bicep, Validate Azure scripts, Dependency audit, Dependency audit (dev tools, report only), Secret scan.
   - `checks`: `needs: [fast, e2e, images, audits]`, `if: always()`, one step that fails unless every needed job's result is `success` (`contains(needs.*.result, 'failure')`, `cancelled` or `skipped` → `exit 1`), with a comment that branch protection requires this job's name.
   - The Postgres version comment stays on both service blocks.
   — files: `.github/workflows/ci.yml` (change); tests: push the branch and read the PR's run (every job and `checks` green, the shard counts, the wall time), then the temporary failing commit and its revert from the done criteria.
3. [ ] Update the KB to the new CI — files: `docs/kb/architecture.md` (change the CI line: parallel jobs, four shards, the `checks` gate, the Postgres pin now twice in `ci.yml`), `docs/kb/conventions.md` (change the Postgres version gotcha the same way), `docs/kb/status.md` (change the Faster CI line to done, with the before and after times); tests: `python3 .claude/skills/maintain-kb/scripts/kb_check.py docs/kb`.

## Cleanup and docs
- Nothing becomes unused: every step moves into a job, none is removed; the single job's name `checks` stays as the gate's name, so branch protection needs no change.
- `D-048` is replaced by D-060 and already deleted; its usages: `playwright.config.ts` comment (step 1), `docs/kb/architecture.md` and `docs/kb/conventions.md` (already point at D-060). A search for `D-048` must find nothing after step 1.
- The artifact name `playwright-report` changes to `playwright-report-<shard>`; nothing else names it (searched `tests`, `src`, `scripts`, `.claude`, `docs`, `package.json`).
- `.claude/skills/merge-branch/references/setup-github.md` says an extra job's name is added to the required checks; that page is the workflow install's setup for new projects and is not changed here: this project keeps one required check through the gate (D-060).
- Other branches built at the same time (toasts, data storage, performance) also edit `docs/kb/INDEX.md`, `docs/kb/status.md` and `docs/kb/decisions/general.md`; this plan's own decision lives on `docs/kb/decisions/ci.md` so as not to clash. When merge-branch merges `main` in, keep both sides' lines on those pages. This plan touches no file under `app/`, `src/` or `tests/`.
- At the end: set `Status: done`, delete this page and change the status page's Faster CI line to the present, without the plan link (plan-feature step 9).

## Risks and spikes
- One worker per shard is the same load per runner as today, but the shards start their own `next dev` and Postgres: a shard could be slower than a quarter of today's run — settled by step 2's first CI run (each shard's time in `gh run view`).
- The gate must fail when any job fails, is cancelled or is skipped, or branch protection would pass a broken change — settled by step 2's temporary failing commit.

## Approval
Status: approved 2026-11-29

---
summary: Decisions on CI and the test runs (how the checks are split into jobs, the end-to-end shards, the gate job), with their reasons and rejected alternatives.
covers: .github/workflows/ci.yml, playwright.config.ts
last_verified: 2026-12-25
---

# Decisions: CI

Newest at the bottom. Entry format: `.claude/skills/maintain-kb/assets/decisions.md`. Superseded and obsolete decisions are deleted; the one that replaces a decision names it. Older test and CI decisions (D-004, D-005, D-018, D-049) are on the [general](general.md) page.

## D-060: CI runs its checks in parallel jobs, the end-to-end specs in four shards (2026-11-29)
- **Why:** Measured on 2026-11-29: CI took 17–24 minutes, about 80 % of it the end-to-end specs run one at a time in the one job, and strict "up to date before merge" with parallel sessions re-ran it 2–7 times per PR; a gitleaks failure showed only after 21 minutes. Locally `npm run check` takes 40 s, `next build` 3–9 s and `next dev` is ready in 2 s, so none of those was worth changing. The owner took every recommended option: separate jobs for the fast checks, four end-to-end shards, the images and their scans, and the audits, Bicep, scripts and gitleaks, so a failure shows within minutes; one gate job named `checks` needs them all, so branch protection is unchanged; each shard runs one worker with `fullyParallel` on, so Playwright splits by test (78 each), not by file (`gym.spec.ts` alone is about half the spec time). Every check that ran before still runs, with the same settings. Replaces D-048 and keeps its findings: four workers locally (one dev server and an 8 GB Mac), one per CI runner (four workers on one runner failed 7 of 311 tests on timeouts), WebKit a one-off check (D-005).
- **Rejected:** 2 or 3 shards (about 11 or 8 minutes); shards split by file; images, scans and gitleaks left at the end of one job; Vitest files in parallel with a database per worker (about 20 s saved per check, with a risk of new flaky tests; taken later by D-067); lint and typecheck beside the tests in `npm run check`, and their caches (5–8 s); `/code-review` while CI runs (little gain once CI is short, and a fix restarts CI anyway); turning off "up to date before merge" (it weakens a check); each job listed in branch protection instead of a gate (a settings change for every new job or shard); fixing the two flaky specs in the same change (tracked on the status page); two workers in one CI runner (stability unknown).
- **Status:** active; the shard count is eight since D-073.

## D-067: Vitest files run in parallel on four workers, each with its own database (2026-11-29)
- **Why:** Vitest ran its 36 files one at a time against one database because several files empty it (`resetDb` in `tests/db.ts`, `TRUNCATE TABLE users CASCADE`); that took about 39 s of the 51 s `npm run check`. Measured 2026-11-29: `npm test` 38 s serial and 13 s on four workers, `npm run check` 51 s before and 24 s after (a quiet machine; under load from other sessions both are slower). Now `vitest.config.mjs` sets `maxWorkers: 4` (an 8 GB Mac, 4-vCPU CI runners) and `tests/worker-databases.ts` (Vitest global setup) creates and migrates `<base>_w1` to `<base>_w4` before the run: `life_tracker_test_w1..4` in the main folder, `life_tracker_test_<name>_w1..4` in a worktree, `life_tracker_w1..4` in CI (made by `postgres` next to the job's own database, which stays and keeps serving the e2e shards). `tests/setup.ts` points each worker at its own through `VITEST_POOL_ID`, so no two files share data. Vitest no longer shares the base test database with `npm run e2e`. Both URLs must be local, as `playwright.config.ts` already required (`assertLocalDatabase` in `tests/local-db.ts`).
- **Rejected:** cloning each worker with `CREATE DATABASE ... TEMPLATE` (it fails while anything is connected to the base, for example a running e2e); one database with a schema per file, or unique users only (every file would change, and `resetDb` truncates all); more than four workers (memory and CI cores).
- **Status:** active.

## D-072: Merge on green, through GitHub's auto-merge (2026-11-29)
- **Why:** The owner did not want to wait for CI to say "merge". The desktop app wakes a session only when a check fails, so a session cannot merge the moment CI turns green; GitHub's auto-merge can. Branch protection on `main` still requires `checks` and an up-to-date branch, so nothing merges red or behind.
- **Rejected:** the session waiting for green (nothing wakes it); the app's own auto-merge switch (it needs the same repo setting and only covers the PR bound to one session).
- **Status:** active. Merge commits only, as before. Since 2026-12-25 merge-branch disarms it before a later change to an open PR, other than bringing it up to date with `main`: GitHub could otherwise merge the old commit while the change was still being made or reviewed. One such update does disarm it: when the owner has said merge and a conflict was resolved by hand, it stays off until they say yes to the resolution.

## D-073: Eight end-to-end shards instead of four (2026-11-29)
- **Why:** It replaces D-060's shard count of four; the rest of D-060 stands. With four shards CI took about 5 minutes, set by the slowest e2e shard (299 s: 245 s of specs, about 50 s of runner setup), while `fast` took 66 s and `images` 96 s. Eight shards halve the specs on each runner and change nothing else: the same 311 tests, one worker per runner, no check removed. The repo is public, so GitHub's standard runners cost nothing extra. The owner's call.
- **Rejected:** two workers per runner (four timed out in D-060); specs on a production build (`AUTH_DEV` forbids it, D-005); turning off "up to date before merge" (it weakens a check).
- **Status:** active.

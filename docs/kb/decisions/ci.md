---
summary: Decisions on CI and the test runs (how the checks are split into jobs, the end-to-end shards, the gate job), with their reasons and rejected alternatives.
covers: .github/workflows/ci.yml, playwright.config.ts
last_verified: 2026-11-29
---

# Decisions: CI

Newest at the bottom. Entry format: `.claude/skills/maintain-kb/assets/decisions.md`. Superseded and obsolete decisions are deleted; the one that replaces a decision names it. Older test and CI decisions (D-004, D-005, D-018, D-049) are on the [general](general.md) page.

## D-060: CI runs its checks in parallel jobs, the end-to-end specs in four shards (2026-11-29)
- **Why:** Measured on 2026-11-29: CI took 17–24 minutes, about 80 % of it the end-to-end specs run one at a time in the one job, and strict "up to date before merge" with parallel sessions re-ran it 2–7 times per PR; a gitleaks failure showed only after 21 minutes. Locally `npm run check` takes 40 s, `next build` 3–9 s and `next dev` is ready in 2 s, so none of those was worth changing. The owner took every recommended option: separate jobs for the fast checks, four end-to-end shards, the images and their scans, and the audits, Bicep, scripts and gitleaks, so a failure shows within minutes; one gate job named `checks` needs them all, so branch protection is unchanged; each shard runs one worker with `fullyParallel` on, so Playwright splits by test (78 each), not by file (`gym.spec.ts` alone is about half the spec time). Every check that ran before still runs, with the same settings. Replaces D-048 and keeps its findings: four workers locally (one dev server and an 8 GB Mac), one per CI runner (four workers on one runner failed 7 of 311 tests on timeouts), WebKit a one-off check (D-005).
- **Rejected:** 2 or 3 shards (about 11 or 8 minutes); shards split by file; images, scans and gitleaks left at the end of one job; Vitest files in parallel with a database per worker now (about 20 s saved per check, with a risk of new flaky tests: on the Later list); lint and typecheck beside the tests in `npm run check`, and their caches (5–8 s); `/code-review` while CI runs (little gain once CI is short, and a fix restarts CI anyway); turning off "up to date before merge" (it weakens a check); each job listed in branch protection instead of a gate (a settings change for every new job or shard); fixing the two flaky specs in the same change (tracked on the status page); two workers in one CI runner (stability unknown).
- **Status:** active, being built from [the plan](../plans/ci-speed.md); until it lands CI still runs one job.

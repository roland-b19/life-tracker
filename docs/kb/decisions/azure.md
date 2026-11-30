---
summary: Decisions on the Azure course setup (regions, names, deploy checks), with their reasons and rejected alternatives.
last_verified: 2026-11-30
---

# Decisions: Azure

Newest at the bottom. Entry format: `.claude/skills/maintain-kb/assets/decisions.md`. Superseded and obsolete decisions are deleted; the one that replaces a decision names it.

## D-092: The Azure workspace name carries the region; the deploy checks the database host; the default region is polandcentral (2026-11-30)
- **Why:** The 2026-11-30 iteration lost time on three things. Postgres B1ms (and B2s) was refused in italynorth, and a standalone probe in belgiumcentral failed with `RegionalAllocationFailed`; only polandcentral had capacity. Env `stage` could not move: its Log Analytics workspace is soft-deleted in italynorth until about 2026-12-14 and the name had no region, so a create elsewhere conflicted. The new env `demo` also needed `DATABASE_URL`'s host changed by hand, which only failed late. So: the workspace name is `<project>-<env>-<region>-logs`, with the full region (two-letter codes, as in the ACR and Key Vault names, collide for regions such as westeurope and westus); an env deployed before this change gets a second workspace on its next deploy, so tear it down first (none was running); `scripts/azure-deploy.sh` stops before creating anything unless the host in `DATABASE_URL` is `lifetracker<env>pg.postgres.database.azure.com` (it never prints the URL); the default region of the deploy and preflight scripts is `polandcentral` (preflight's `westeurope` is not allowed by the subscription policy). Result: env `demo` in polandcentral, every check passed, torn down.
- **Rejected:** force-deleting the soft-deleted workspace (permanent, and it does not help the next time); a different env name each time (the database host then changes each time too); keeping belgiumcentral as the default (no B1ms capacity now).
- **Status:** active. Region capacity changes: probe first (architecture, "Azure course setup").


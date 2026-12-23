# Life Tracker

Personal life-tracking app (wishlist, tasks, gym, food, health). Started as a university Azure course project; now live for personal use on Vercel + Neon (`https://life-tracker-robo.vercel.app`). The Azure setup (`infra/`, `scripts/azure-*.sh`) is kept for course demos and is deployed only on request.

Stack: Next.js 16 (App Router), TypeScript, Drizzle ORM, Postgres, NextAuth, Vitest. A separate `worker/` (Node, Docker) sends push reminders from an Azure Storage Queue. Node version: `.nvmrc`.

## Golden rules
1. **One way to do each thing.** Before writing code, find how this project already does it (KB conventions first, then the code) and do it the same way. If you find two or more ways, ask the user which one wins before writing the code. To change a pattern, propose it to the user first, then migrate every usage in the same change (the KB conventions page says what to do when that is too large).
2. **Leave nothing dead.** Every change removes the code, files, dependencies, config, comments and docs it made unused, proven by searching every kind of reference, not only imports.
3. **Never stop at "I can't".** When the tools at hand can't do something, find one that can (MCP server, CLI, plugin, skill) and propose it; install only on the user's yes.
4. **Done means hand-off ready.** The checks on the KB conventions page pass and a new agent with no chat history could continue from the repo alone. While you work, run the tests for what you changed; run the one check command once, before the PR. Run a check that passed again only when something it covers changed or the user asks. Check more than the conventions page asks only for a risky change (such as a data migration) or a bug that is hard to reproduce. Then open the pull request with merge-branch, without asking, and get CI green. Never commit to or push the default branch, never force-push without the user's OK, and merge only on the user's word.
5. **Update as you go, never later.** When a change makes a rule, skill, KB page, convention, test or doc wrong or incomplete, update it right away, in the same change. Changing a rule or a convention needs the user's OK first.
6. **New features start with a plan.** A change that needs a design choice the user hasn't made is planned with the user using plan-feature, in this session, and built only once the user approves the plan. A bug fix, a small tweak or a follow-up to current work needs no plan.
7. **Stay on the task.** Do what was asked, plus what rules 2 and 5 require for it. List other work you notice at the end and leave it alone.
8. **Test what another agent tells you.** Its finding or claim is a lead, not a fact: reproduce it or check it at the source before you act on it or report it.

## Model and effort
- Give every subagent and new session a `model` and `effort` from the table, by its task. That includes agents a skill launches, bundled skills too (`/simplify`, `/code-review`, `/security-review`). Our own agents have both in their frontmatter.
- `start_session` takes the current model id from this session's environment and can't go above this session's model or effort. When the table asks for more, use this session's and say so in one line.
- Whatever your model, do yourself: talking and planning with the user, decisions, judging results, small changes and bug fixes the user asks for, commits and PRs, and any step that takes longer to brief than to do, such as the one check command or the KB update for your own change. Give every other step to a subagent on that step's row, briefed from the plan page or exact instructions.
- The user picks the model and effort of the session they open; medium fits routine work. Unless you are a subagent or another session started you: when your own work ahead needs another effort than `echo $CLAUDE_EFFORT` prints, tell the user in one line, offer to switch it if you have a tool for that (only on their yes), and go on without waiting: high for planning a feature, a design decision, a hard bug, security, payments or a data migration, or when your first try at a problem on medium was wrong; back to medium when what is left for you is routine, such as after the plan is approved and subagents build it.

| Model | low | medium | high |
|---|---|---|---|
| Haiku | find files, simple searches, list or summarize logs, read-only sessions (status, PR lists, run the tests and report) | read many files and summarize what matters (a broad Explore) | read-only research that must reach a conclusion (docs, how a tool behaves) |
| Sonnet | mechanical edits from exact instructions (renames, moving text, a list of changes already decided) | build steps of an approved plan, KB and docs, routine refactors | write tests, plan review, independent review, a bug whose cause is unknown but contained |
| Opus | short calls that need judgment but little thinking (triage, choosing an approach) | routine main-session work (small changes and bug fixes the user asks for, commits, PRs) | planning with the user, design decisions, hard debugging, security |

- Retry a subagent's or started session's wrong or failed result once on the next model at the same effort (Haiku, then Sonnet, then Opus). If Opus fails, ask the user.
- Never Fable, xhigh or max.

## Commands

- `npm run dev` / `build` / `start`
- `npm run lint`, `npm run typecheck`, `npm test` (CI runs all three against Postgres)
- `npm run e2e` (Playwright browser spec on `next dev`; needs Postgres, see the KB conventions)
- `npm run db:migrate` (Drizzle migrations), `npm run seed:dev`

Next.js 16 has breaking changes against older versions: read the relevant guide in `node_modules/next/dist/docs/` before changing framework-level code.

## Working rules

- The user writes Romanian: reply in Romanian. Code, comments, commit messages and PRs are in English.
- Ask before: changing the stack, adding a dependency, creating any Azure resource, anything that costs money. Do nothing the user did not ask for.
- Smallest change that fully solves the task. No speculative features or abstractions.
- Every new endpoint or server action ships an authorization test: owner allowed, other user denied, anonymous denied.
- Never disable or weaken a security check, test or scanner to make something pass.
- UI: the Wishlist page (`app/wishlist/`, `app/globals.css`, `app/components/`) is the reference; every page matches it. Dark and light modes (the system's, or a manual switch in Settings), no animations except the existing ones, every change can be undone: on the screen (the same control, the row's Delete, its form) or with the one Undo toast (D-066).

## Git

- `main` must always work. Short branches (`feat/`, `fix/`, `chore/`) merged through a PR; Conventional Commits. Never force-push `main`.
- Never commit secrets, `.env*` files, keys or personal data. Real personal data lives only in the live database and the gitignored `.local/` folder.

## Live deploy (Vercel + Neon)

- Migrations are additive and run by the user from their Mac with the owner URL typed into a hidden prompt, before merging code that needs them. Never ask for a connection string, token or key in chat, and never run a command against the live database.
- `.github/workflows/backup.yml` makes the weekly encrypted backup: do not weaken it. The private `age` key stays with the user.
- Preview deployments get no database or auth secrets.
- No health data is ever sent to an AI provider: the food assistant may get food data only (targets, the day's meals, past foods), never weight, water, steps or gym data, and runs only through a local `claude` CLI (D-086).

## Azure

- Everything deployed is scripted (`infra/main.bicep`, `scripts/azure-*.sh`); no click-ops. Tag resources `project=life-tracker`, `env=<name>`; tear everything down after use (`scripts/azure-teardown.sh`).
- No database or storage reachable from the public internet; secrets only in Key Vault; managed identity over connection strings.
- Never run a command that creates, changes or deletes real Azure resources without the user's explicit OK in the current session.

## Knowledge base
@docs/kb/INDEX.md

- `docs/kb/` is this project's memory. Before working on an area, read the page the index points to. When it points to none, grep `docs/kb/`.
- Code wins: if the KB contradicts the code, fix the KB right away.
- Project facts go in the KB via the maintain-kb skill, never in auto memory.

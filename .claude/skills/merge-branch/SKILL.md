---
name: merge-branch
description: Takes a finished change into the default branch through a GitHub pull request, then removes its branch and worktree. Use as soon as a change is done and its checks pass, when the user says, in any language, "open a PR" or "merge this branch", or to bring in a subagent's worktree branch.
---

# Merge a branch

Every change reaches the default branch through a GitHub pull request: CI runs the project's checks on it and the user reviews the diff there. The session that made the change runs this skill, because it knows the change best. Golden rule 4 says when to commit, push, open the PR and merge. On top of it: never use `gh pr merge --admin`, and a subagent's worktree branch never gets its own PR: it is merged into this session's branch (step 1.4).

## 1. Find the branch and the target
1. Run `git worktree list --porcelain`. The first `worktree` entry is the **main folder**. Every other entry is a worktree.
2. The **target** is the remote's default branch: `git symbolic-ref --short refs/remotes/origin/HEAD` prints it, for example `origin/main`. If that fails, run `git remote set-head origin --auto` and try again. If there is no `origin` on GitHub, or `gh auth status` fails, the project isn't set up for PRs: stop, and offer the steps in `.claude/skills/merge-branch/references/setup-github.md`. Below, `<target>` is `origin/main` and `<main>` is `main`.
3. The **branch** is `git branch --show-current` in this session's folder.
   - It prints `<main>` (a session in the main folder): create the branch now, before any commit: `git switch -c claude/<short-topic>`. Uncommitted changes come with it. If `git status --porcelain` shows changes that aren't this session's, leave them to the user.
   - It prints nothing (detached HEAD): ask the user which branch the work belongs on.
4. **A subagent's worktree** (it ran with `isolation: worktree`): commit anything uncommitted in the worktree path it reported. Then, in this session's folder, run `git merge <its branch>`, `git worktree remove <its folder>` and `git branch -d <its branch>`, and go on with this session's branch.
5. `gh pr view --json number,url,state` shows this branch's PR. With no PR, part A opens one; with a merged one, the branch is done: follow `.claude/skills/merge-branch/references/merge.md` from step 6, "Update local main". With a closed one, ask the user whether to reopen it (`gh pr reopen <number>`) or leave the branch unmerged; a push doesn't reopen it.

## Part A: open or update the PR

## 2. Finish the work
1. Run the maintain-kb Update for this work if it hasn't run since the last change (golden rule 5).
2. Run the checks listed on the KB conventions page, except the reviews. Run the one check command yourself, with its quietest reporter. Fix what fails.
3. Commit everything with a message that says what the change does and why. The commit message ends with the attribution lines the session was given. If `git status --porcelain` shows files you don't recognise as this work, ask the user before committing them.
4. Review and fix in rounds until a round finds no problem. In each round, run these reviews, each in its own new subagent, which reports the findings:
   - `/code-review medium <target>...HEAD`, the whole branch (Sonnet, high effort), unless the change touches only documentation (KB pages, READMEs, docs folders). Skills, agents, `CLAUDE.md`, scripts and config are not documentation: they change what Claude or the product does.
   - `/security-review` too (Opus, high effort; it takes no range and always reads the whole branch), when the diff touches authentication, permissions, secrets or credentials, payments, or user data handling.

   A finding is a **problem** when both hold:
   - you reproduced it: a failing test, a command, the exact input and the code path it takes, or, for instructions, the two texts that contradict each other or the case the text gets wrong;
   - this change causes it, and it has a consequence: wrong behaviour, a broken project rule, or instructions an agent would follow wrongly.

   Fix every problem. A finding that the task's instructions say not to fix, or that the user chose to leave, is not a problem. List every finding you don't fix (also those not reproduced, a matter of taste or older than the change) in the PR body with the reason.

   **After a round with a problem,** do steps 2.1 to 2.3 again for the fixes, then run the next round on the whole branch, not only on the fixes. Give its reviewers the findings you left and why, so they don't report them again. **A round with no problem ends the loop.** There is no limit on rounds.

   **When a problem of the same kind comes back in the same code after its fix,** don't patch it again: tell the user, propose a different design, and go on with the rounds once they choose.

   **A change made after the last round** (a CI fix, a conflict resolved by hand, something the user asks for on the open PR) has not been reviewed. On a PR with auto-merge armed, disarm it before you start the change, except for step 3's update and its conflicts (steps 4.1 and 4.4). Unless the change touches only documentation, commit it and run the rounds again, on the whole branch as always, before you push it. Update the PR body's Review section.
5. Write the PR body to `.pr-body.md` at the root of this session's folder (git ignores it), from `.claude/skills/merge-branch/assets/pr-body.md`.

## 3. Bring the branch up to date
The branch must already contain the target, merged locally, before the PR merges, so conflicts are resolved here and CI tests the merged result.
1. Run `git fetch origin`. If `git merge-base --is-ancestor <target> HEAD` succeeds, the branch is up to date: go to step 4.
2. **Merge the target in:** run `git merge <target>`. Merging (never rebasing) keeps the branch's history, so a pushed branch needs no force-push. Resolve each conflict by what both sides meant, never by taking one side whole:
   - **Decision pages (`docs/kb/decisions/*.md`):** keep the target's entries, then the branch's, in number order. If both sides added the same `D-NNN`, give the branch's the next free number by hand, and every reference to it.
   - **`docs/kb/status.md` and `docs/kb/INDEX.md`:** rewrite the section so it describes the state after both changes. Do this even when git merged them without a conflict: two "current state" lines that each describe one side are wrong together.
   - **Other KB pages and code:** combine both intents. When the two intents contradict each other (one side removes what the other extends, or both change one behaviour in different ways), stop and ask the user, showing both sides.

   Then run `git status`, check that no file is still unmerged, and finish with `git commit --no-edit`.
3. **Check the merged result:** run the one check command again. kb_check fails on duplicate decision numbers and leftover conflict markers, so a missed one shows up here. Fix every failure and commit. If you changed anything by hand here, a conflict or a failure, that is a change made after the last round: do what step 2.4 says for it.

## 4. Push and open the PR
1. Check for a merge resolved by hand: `git log --merges --remerge-diff --format= <target>..HEAD` prints what was changed by hand in the branch's merges, and nothing when they were all clean. If it prints anything, the PR is **held**: the user sees the resolution before it merges. Turn auto-merge off before the push, if it is armed (`gh pr merge <number> --disable-auto`). Then push: `git push -u origin <branch>`.
2. If the branch has no PR yet, open one: `gh pr create --base <main> --title "<what the change does>" --body-file <absolute path of .pr-body.md>`. An existing PR picks up the push by itself; when the body changed, update it with `gh pr edit <number> --body-file <absolute path of .pr-body.md>`.
3. Wait for CI (on a held PR, do step 4.4 first, unless they have already said yes to this commit). If the app running this session watches the PR's CI for you (the Claude desktop app does), leave the waiting to it. Otherwise run `gh pr checks <number> --watch --fail-fast`, in the background when CI takes more than two minutes. When a check fails, read `gh run view <run-id> --log-failed`, fix the cause, run the checks locally, commit, run the review rounds again (end of step 2.4), and go back to step 4.1.
4. Report the PR link, and the CI result once it is in. Say the PR waits for the user's review and their word to merge.

   **On a held PR** (step 4.1), never arm auto-merge. Right after the push, without waiting for CI, show the user the commit and what was resolved (each file, with a line on how), and ask whether to merge that commit. Their yes covers that commit only: show any later commit, whatever the reason, and ask again. A word to merge given before they saw the commit doesn't count, and neither does one you can't find in this session. On their yes, go to Part B.

   **On any other PR, with "Merge on green: on",** arm GitHub's auto-merge instead of waiting for their word: `gh pr merge <number> --auto --merge --match-head-commit "$(git rev-parse HEAD)"`. GitHub merges when the required checks pass; if the target moves first, GitHub waits until step 3 brings the branch up to date and it is pushed. It stays armed through later pushes, so before you start any change on an armed PR other than step 3's update, disarm it: `gh pr merge <number> --disable-auto`. Otherwise GitHub can merge the old commit while you work on the change or review it. Then check `gh pr view <number> --json state`: if the PR has already merged, the change goes on a new branch. Arm it again once the change is pushed (after its review, when step 2.4 asks for one), or right away if nothing changes after all.

   Post `/code-review` findings on the PR (`/code-review --comment`) only when the user asks.

## Part B: merge the PR

When the user says merge, read `.claude/skills/merge-branch/references/merge.md` and follow it. With "Merge on green: on", GitHub merges a PR that isn't held by itself (step 4.4): once the PR shows merged, follow it from step 6.

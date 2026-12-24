---
name: plan-feature
description: Plans a new feature with the user before building it: settles the design choices, writes a checklisted plan page in the KB, has it reviewed when the user asks, gets it approved, then builds from it. Use when a new feature needs a plan, or when the user says, in any language, "plan this feature", "make a plan for X" or "let's design X".
argument-hint: "[feature name or brief]"
---

# Plan a feature

Every feature is planned the same way and judged "complete" by the same checklist, so the plan, not the chat, is what the build follows. A new session with no chat history must be able to build from the plan page alone.

Run this in the main session, as a dialogue: subagents can't ask the user questions, so while planning they only read and review. If the session is in plan mode, hold the dialogue there and write files only after the user approves leaving it.

## 1. Check that it needs a plan
A feature needs a plan when it adds or changes what the product or workflow does and needs a design choice the user hasn't made yet. A bug fix, a small tweak or a follow-up to current work doesn't: tell the user and do it without this skill.

## 2. Read before asking
1. Read the KB index, the pages it points to for the feature's area, the conventions page and the decisions in that area. When the index names no page, grep `docs/kb/`.
2. Find the code the feature touches with plain search. When that means reading more than 5 files, give the reading to Explore subagents (Haiku, medium effort) and ask for paths, line numbers and conclusions, not file contents.
3. Note what already exists that the feature must reuse (the project's one way to do each job), so no step adds a second way.

## 3. Settle every design choice with the user
1. List each choice the feature needs: anything where two builders could reasonably build it differently.
2. For each, give 2–3 options with strengths and tradeoffs and your recommendation, based on your own research rather than the user's first idea. Put all the questions in one chat message, numbered, each a few short lines, so the user can answer them in one reply ("all recommended", "2B, rest recommended").
3. Wait. Build nothing and write no plan until the user says their questions are done.
4. Record each settled choice as a decision with maintain-kb Update, with the options not picked as rejected. When a choice changes a decision, maintain-kb supersedes it, and the plan's cleanup step lists every usage of the old decision to migrate (golden rule 1).

## 4. Write the plan page
1. Read `.claude/skills/plan-feature/references/checklist.md`: it defines what each section must contain.
2. Copy `.claude/skills/plan-feature/assets/plan.md` to `docs/kb/plans/<feature>.md`, with `<feature>` in kebab-case, and fill every section. Keep a conditional section (data migration, risks and spikes) only when its checklist condition holds: move it out of the comment and delete the rest of the comment.
3. Link the page from the feature's line on the KB status page (`[plan](plans/<feature>.md)`), adding the line if there is none, and finish maintain-kb Update for the session.

## 5. Check the plan
1. Run `python3 .claude/skills/plan-feature/scripts/check_plan.py docs/kb/plans/<feature>.md` and fix every error. The KB check runs the same checks on every plan page.
2. Walk the checklist yourself, item by item, and fix what fails.

## 6. Review the plan when the user asks
1. Run the review-plan agent only when the user asks for a review, giving it the plan page's path. It reads only the plan, the checklist and the KB.
2. Check each gap it lists against the plan, the KB or the code, fix the real ones, then run the check script again. Take every question it raises that only the user can answer back to step 3.
3. If you fixed a gap or changed the plan after a question, run the review again in a new agent, and give it the gaps you left and why (not real, or the user leaves them open), so it doesn't list them again. Stop when a review gives you nothing to fix and no new question for the user. If a gap you fixed comes back, ask the user how to settle it instead of fixing it again.

## 7. Get the user's approval
1. Send the user a short summary: the goal, the done criteria, one line per step, the decisions it rests on, and the review findings you fixed or left open, if a review ran. Ask them to approve.
2. Only on the user's approval in chat, set `Status: approved <today>` on the page and commit (before that first commit, if `git branch --show-current` prints the default branch, run `git switch -c claude/<feature>`). If they ask for changes, go back to step 3 or 4.

## 8. Build from the plan
1. Build the steps in order, each in a subagent (Sonnet, medium effort) briefed with the plan page's path and the step's number: it builds the step and writes its tests as the verify skill says, and it neither commits nor ticks the box. Judge its result, then tick the step's box (`[x]`) in the same commit as the step.
2. If a step turns out to need a design choice the plan doesn't settle (the subagent reports it instead of choosing; say so in its brief), stop building it. Settle the choice with the user (step 3), update the plan, and get the user's approval of the change before you go on.

## 9. Finish
1. When every step and done criterion is ticked, set `Status: done <today>`.
2. Delete the plan page (maintain-kb rule 4) and update the feature's line on the KB status page to the present, without the plan link.
3. Run merge-branch, which runs the checks on the KB conventions page.

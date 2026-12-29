# Skill metrics

Linked from [AGENTS.md](../../AGENTS.md). Which skills a task was offered, asked for, activated and put to work, so skills can later be credited with the merged pull requests they shaped. Phase 1 records, phase 2 credits merged pull requests and shows the Usage tab, phase 3 adds what skills cost, phase 4 replays tasks with and without a skill.

## Recording (phase 1)

- `src/services/insights/skill-usage.ts` reads the runtime's event stream (`recordSkillEvent`, wired in `src/app.ts` beside the traces) for the Coder and its subagents; the reviewer and the coordinator are left out, and incognito tasks record nothing. Nothing is added to a prompt or a tool, so the cache holds.
- Events (`skill_events`, migration 68, `src/db/skill-events.ts`): `offered` once per task and skill version at the first reply (`offeredSkills` in `src/services/settings/plugins.ts`, a version being a hash of the skill's instructions and files), `requested` for a `/name` in the user's message (`noteSkillRequests`, from the Coder's `useAgentStart`), `activated` with its trigger (`user_named`, `agent_chose`, `subagent`), `resource_read` and `script_run` (a `read_skill_resource`, a `run_script` file or a `bash` command in a skill's folder, `skillAt`), `file_change` and `problem_reported` while a skill is active, and `window_closed` at a compaction.
- A skill stays active in its lane from activation until that conversation is compacted, across replies (the agent reactivates it then). A subagent's lane adds its own skills to the main conversation's. After a restart the main conversation's open skills are read back (`openMainSkills`).
- A `file_change` keeps the paths, counts and the added lines' short hashes (`lineHash`, at most `MAX_HASHES`), never file contents: phase 2 matches them against the merged diff.
- Events are buffered and written every second and when a reply settles (`flushSkillEvents`), never on the tool path; then `announce({ kind: 'task', what: 'skills' })`.
- The pull request card lists the task's skills (`GET /api/sessions/:id/skill-usage`, `summarizeSkillUsage`), lines split equally between the skills active when they were written.
- `npm run skills:backfill` fills events from the kept reply traces (`src/services/insights/skill-backfill.ts`), by file and without hashes, marked `backfill`.

## Crediting merged pull requests (phase 2)

- `src/services/insights/skill-attribution.ts` runs when a pull request is seen merged or closed (`attributeSkillsSoon`, called beside `setPullRequestState` in `src/services/git/pull-requests.ts` and `src/services/git/pr-status.ts`), one run at a time per pull request. A reopened pull request loses its links.
- It reads the merged diff through the git port (`pullRequestDiff`) and matches each added line's hash against the task's `file_change` events; the latest change to write a line wins, and its active skills split it equally. Changes with no hashes (backfilled) or at the hash cap are credited by file. Lines no skill wrote count as `''`, so shares add up to the whole pull request.
- Links (`skill_pr_links`, migration 69): per pull request and skill, the outcome, surviving lines, share, files, whether it was credited by file, and the task's window spend up to the decision. They are replaced whole on each run; a skill that was active and wrote nothing that survived gets a row with no lines.
- Build credit is the sum of a skill's shares over merged pull requests ("pull request equivalents"). Merge lift compares the merge rate of tasks that used a skill with those that were offered it and didn't, and waits until each side has `LIFT_MIN_TASKS` tasks. A skill offered in `DORMANT_MIN_TASKS` tasks and never activated is dormant.
- `src/services/insights/skill-insights.ts` builds the leaderboard and one skill's detail (funnel, weekly series, versions, pull requests, problems); `GET /api/insights/skills?days=` and `GET /api/insights/skills/:name?days=` serve them, and `announce({ kind: 'skill-insights' })` refreshes open pages.
- Settings › Skills › Usage (`src/web/components/settings/skill-usage.tsx`) shows the leaderboard with expandable rows and the dormant skills. The pull request card's tooltip adds the share of the merged pull request the skill wrote.
- Not yet: lines a formatter rewrote after the agent wrote them don't match and fall to `''`.

## Cost (phase 3)

- Window spend (`src/services/insights/skill-spend.ts`), Uber's cost delta: each model call in `usage_log` is split equally between the skills whose windows were open when it was logged; calls outside every window are the task's own (`''`). A main-conversation window runs from activation to the compaction that drops it; a subagent's closes when the reply settles (a `window_closed` event in its lane). A window still open ends at the task's last call. Cost per credit is window spend over build credit.
- Skill versions keep `listing_tokens` (Flue's `- **name** — description` line) and `body_tokens` (the instructions), estimated at four characters a token (migration 70, `offeredSkills`). Idle listing cost is the listing line times the model calls of tasks that were offered the skill and never used it, since every call sends the whole skill list.
- The Usage tab adds a Spend column, the window length, load size and idle listing cost in each skill's detail, and each dormant skill's idle listing cost. Home shows "Skills that shipped": the top five by build credit over 30 days (`src/web/components/home/top-skills.tsx`), hidden until one has credit.
- Settings › General › List skills in pull requests (`skillsFooter`, off by default): `openPullRequest` ends the body with `Skills used: …` (`skillsUsedLine`). Anton writes it, so no prompt changes.

## Proving a skill helps (phase 4)

- Build credit says a skill shaped merged work, not that the work would have been worse without it. `src/services/insights/skill-evals.ts` replays tasks in pairs from the same commit: one task with the skill, one with it withheld (`evalSkillsFor`, read by `primeSkills` for repo and plugin skills; plan-mode, chat and review sandboxes are never replay arms). For a pinned skill, the with-arm records `activated` when the main Coder's `turn_request` includes it in the system prompt, not when the task is primed. This needs no `activate_skill` call or `offered` event. Settlement waits for the events to be saved.
- The mix follows Uber's: one golden case (a prompt and what good looks like, written in the Usage detail) per replay, the rest real prompts from merged pull requests the skill shaped (`realCandidates`: the most severe review findings first, then by share, one per task), about one pair in six left for the user to judge (`evalMix`). Sizes are 4, 6 or 10 pairs.
- Tables (migration 71, `src/db/skill-evals.ts`): `skill_eval_cases` (golden), `skill_evals` (one replay of a skill) and `skill_eval_runs` (one pair: arm sessions, which side had the skill, patches, costs, verdict).
- `advanceSkillEvals` runs on the automations timer, one step per pair per tick: start both arms at the pull request's base commit with the first prompt and `REPLAY_NOTE`, wait until both settle (60-minute limit), keep each arm's patch and cost, stop and resolve both tasks, then judge. The judge is the Second opinion background model (`judgePrompt`): it sees A and B in a random order, the expectation and the merged diff as a reference, never which had the skill; its calls are logged under `skill-evals`.
- Replays never open a pull request (`isEvalArm` in `src/services/git/pull-requests.ts`), and their events, links and spend are left out of every insight (`evalArmSessions`).
- A replay is weak when, with at least `WEAK_MIN_JUDGED` pairs judged, the skill did not win more than it lost. Draft a fix asks the text model for a revised SKILL.md from the pairs it did not win; the user copies it, Anton never writes skills.
- `GET|POST /api/insights/skills/:name/evals`, golden cases at `/golden`, and `/api/skill-evals/:id/stop|draft-fix`, `/api/skill-evals/runs/:id/judge`; `announce({ kind: 'skill-evals', skill })` refreshes the section (`src/web/components/settings/skill-evals.tsx`, "Prove it" in each skill's detail).

## What the pages show

- Plain counts, not line shares. Line attribution measures which skills were loaded when a line was written, not which one shaped it, and skills that load together got identical, misleading numbers. So the pages count instead:
  - Tasks that loaded a skill.
  - Merged PRs: `SkillRow.mergedPrs`, the merged pull requests of those tasks, each counted whole. The leaderboard and Home rank by it.
  - You asked, pick rate, findings on those PRs.
  - Spend while loaded, and spend per merged PR.
  - The never-used list.
- Build credit, link shares and `mergedShare` are still computed. They only pick replay candidates (`realCandidates`).
- Offered, activated and used read as "Available", "Loaded" and "Changed code". Golden cases are "Your test tasks". Every column header has an info icon. Each skill's numbers are KPI cards (`Facts` in `skill-usage.tsx`), and a card with nothing to report is left out.
- A repository skill's tag names its repository (`repoNames`, the repositories of the tasks that loaded it, most used first).
- "Does it help?" (the replays) stays hidden until a skill has `REPLAY_MIN_PRS` (5) merged pull requests to sample, or has run a replay before.

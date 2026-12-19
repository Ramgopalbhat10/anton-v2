# Skill metrics

Linked from [AGENTS.md](../../AGENTS.md). Which skills a task was offered, asked for, activated and put to work, so skills can later be credited with the merged pull requests they shaped. Phase 1 records, phase 2 credits merged pull requests and shows the Usage tab; costs and evals come in later phases.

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
- Links (`skill_pr_links`, migration 69): per pull request and skill, the outcome, surviving lines, share, files, whether it was credited by file, and `spend_usd` (0 until phase 3). They are replaced whole on each run.
- Build credit is the sum of a skill's shares over merged pull requests ("pull request equivalents"). Merge lift compares the merge rate of tasks that used a skill with those that were offered it and didn't, and waits until each side has `LIFT_MIN_TASKS` tasks. A skill offered in `DORMANT_MIN_TASKS` tasks and never activated is dormant.
- `src/services/insights/skill-insights.ts` builds the leaderboard and one skill's detail (funnel, weekly series, versions, pull requests, problems); `GET /api/insights/skills?days=` and `GET /api/insights/skills/:name?days=` serve them, and `announce({ kind: 'skill-insights' })` refreshes open pages.
- Settings › Skills › Usage (`src/web/components/settings/skill-usage.tsx`) shows the leaderboard with expandable rows and the dormant skills. The pull request card's tooltip adds the share of the merged pull request the skill wrote.
- Not yet: lines a formatter rewrote after the agent wrote them don't match and fall to `''`.

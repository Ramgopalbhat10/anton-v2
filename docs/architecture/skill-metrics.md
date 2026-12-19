# Skill metrics

Linked from [AGENTS.md](../../AGENTS.md). Which skills a task was offered, asked for, activated and put to work, so skills can later be credited with the merged pull requests they shaped. Design: phase 1 records; attribution at merge, the Usage tab and costs come in later phases.

## Recording (phase 1)

- `src/services/insights/skill-usage.ts` reads the runtime's event stream (`recordSkillEvent`, wired in `src/app.ts` beside the traces) for the Coder and its subagents; the reviewer and the coordinator are left out, and incognito tasks record nothing. Nothing is added to a prompt or a tool, so the cache holds.
- Events (`skill_events`, migration 68, `src/db/skill-events.ts`): `offered` once per task and skill version at the first reply (`offeredSkills` in `src/services/settings/plugins.ts`, a version being a hash of the skill's instructions and files), `requested` for a `/name` in the user's message (`noteSkillRequests`, from the Coder's `useAgentStart`), `activated` with its trigger (`user_named`, `agent_chose`, `subagent`), `resource_read` and `script_run` (a `read_skill_resource`, a `run_script` file or a `bash` command in a skill's folder, `skillAt`), `file_change` and `problem_reported` while a skill is active, and `window_closed` at a compaction.
- A skill stays active in its lane from activation until that conversation is compacted, across replies (the agent reactivates it then). A subagent's lane adds its own skills to the main conversation's. After a restart the main conversation's open skills are read back (`openMainSkills`).
- A `file_change` keeps the paths, counts and the added lines' short hashes (`lineHash`, at most `MAX_HASHES`), never file contents: phase 2 matches them against the merged diff.
- Events are buffered and written every second and when a reply settles (`flushSkillEvents`), never on the tool path; then `announce({ kind: 'task', what: 'skills' })`.
- The pull request card lists the task's skills (`GET /api/sessions/:id/skill-usage`, `summarizeSkillUsage`), lines split equally between the skills active when they were written.
- `npm run skills:backfill` fills events from the kept reply traces (`src/services/insights/skill-backfill.ts`), by file and without hashes, marked `backfill`.

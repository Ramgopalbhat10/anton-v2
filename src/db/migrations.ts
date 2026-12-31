import type { Client } from '@libsql/client';

const MESSAGE_QUEUE = [
	`CREATE TABLE IF NOT EXISTS queued_messages (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, position INTEGER NOT NULL, text TEXT NOT NULL, message TEXT NOT NULL, context TEXT NOT NULL DEFAULT '', files_json TEXT NOT NULL DEFAULT '[]', error TEXT, sending INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL)`,
	`CREATE INDEX IF NOT EXISTS queued_messages_session ON queued_messages (session_id, position)`,
	`CREATE TABLE IF NOT EXISTS queued_message_images (id TEXT PRIMARY KEY, message_id TEXT NOT NULL, session_id TEXT NOT NULL, filename TEXT NOT NULL, mime_type TEXT NOT NULL, data TEXT NOT NULL, position INTEGER NOT NULL)`,
	`CREATE INDEX IF NOT EXISTS queued_message_images_message ON queued_message_images (message_id, position)`,
	`CREATE INDEX IF NOT EXISTS queued_message_images_session ON queued_message_images (session_id)`,
];

/** Append-only: each runs once, in order, recorded in `schema_migrations`. Never edit a shipped entry; add a new one. */
export const migrations: string[][] = [
	// 1: the schema as it existed before versioning.
	[
		`CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, github_id TEXT, login TEXT NOT NULL, avatar_url TEXT, created_at TEXT NOT NULL)`,
		`CREATE TABLE IF NOT EXISTS oauth_tokens (user_id TEXT PRIMARY KEY, access_token TEXT NOT NULL, refresh_token TEXT, expires_at TEXT)`,
		`CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, repo_full_name TEXT NOT NULL, default_branch TEXT NOT NULL, snapshot_image_id TEXT, workspace_path TEXT NOT NULL, updated_at TEXT NOT NULL)`,
		`CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, flue_conversation_id TEXT NOT NULL, sandbox_id TEXT, status TEXT NOT NULL, model TEXT NOT NULL, pr_url TEXT, error_message TEXT, title TEXT NOT NULL DEFAULT 'New chat', created_at TEXT NOT NULL)`,
		`CREATE TABLE IF NOT EXISTS artifacts (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, tigris_key TEXT NOT NULL, kind TEXT NOT NULL, created_at TEXT NOT NULL)`,
	],
	[
		`ALTER TABLE projects ADD COLUMN warmed_at TEXT`,
		`ALTER TABLE sessions ADD COLUMN branch TEXT`,
		`ALTER TABLE sessions ADD COLUMN base_branch TEXT`,
		`ALTER TABLE sessions ADD COLUMN base_sha TEXT`,
		`ALTER TABLE sessions ADD COLUMN machine_state TEXT`,
		`ALTER TABLE sessions ADD COLUMN checkpoint_at TEXT`,
		`CREATE UNIQUE INDEX IF NOT EXISTS projects_repo ON projects (repo_full_name)`,
		`DROP TABLE IF EXISTS oauth_tokens`,
		`DROP TABLE IF EXISTS artifacts`,
	],
	[`ALTER TABLE sessions ADD COLUMN reasoning TEXT`],
	// 4: tasks that exist now were set up before the setup marker, so their machines carry none.
	[`ALTER TABLE sessions ADD COLUMN legacy_setup INTEGER NOT NULL DEFAULT 0`, `UPDATE sessions SET legacy_setup = 1`],
	[
		`ALTER TABLE projects ADD COLUMN env_json TEXT`,
		`ALTER TABLE projects ADD COLUMN setup_script TEXT`,
		`ALTER TABLE projects ADD COLUMN preview_ports TEXT`,
		`ALTER TABLE projects ADD COLUMN base_image TEXT`,
	],
	[
		`ALTER TABLE sessions ADD COLUMN input_tokens INTEGER NOT NULL DEFAULT 0`,
		`ALTER TABLE sessions ADD COLUMN output_tokens INTEGER NOT NULL DEFAULT 0`,
		`ALTER TABLE sessions ADD COLUMN cost_usd REAL NOT NULL DEFAULT 0`,
	],
	[
		`CREATE TABLE IF NOT EXISTS usage_log (session_id TEXT NOT NULL, at TEXT NOT NULL, input_tokens INTEGER NOT NULL, output_tokens INTEGER NOT NULL, cost_usd REAL NOT NULL)`,
		`CREATE INDEX IF NOT EXISTS usage_log_at ON usage_log (at)`,
		`CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL)`,
	],
	[
		`ALTER TABLE projects ADD COLUMN follow_ups INTEGER NOT NULL DEFAULT 1`,
		`ALTER TABLE projects ADD COLUMN mcp_json TEXT`,
		`ALTER TABLE sessions ADD COLUMN follow_json TEXT`,
		`CREATE TABLE IF NOT EXISTS automations (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, kind TEXT NOT NULL, label TEXT, every_hours INTEGER, prompt TEXT NOT NULL, model TEXT, reasoning TEXT, enabled INTEGER NOT NULL DEFAULT 1, last_run_at TEXT, last_error TEXT, created_at TEXT NOT NULL)`,
		// One row per issue that has a task, so no issue starts two, whichever automation finds it.
		`CREATE TABLE IF NOT EXISTS issue_tasks (project_id TEXT NOT NULL, issue_number INTEGER NOT NULL, automation_id TEXT NOT NULL, session_id TEXT, created_at TEXT NOT NULL, PRIMARY KEY (project_id, issue_number))`,
	],
	[`ALTER TABLE sessions ADD COLUMN plan_mode INTEGER NOT NULL DEFAULT 0`, `ALTER TABLE automations ADD COLUMN plan_first INTEGER NOT NULL DEFAULT 0`],
	[`ALTER TABLE projects ADD COLUMN memory TEXT NOT NULL DEFAULT ''`],
	// 11: each response's repository and model, so spend can be broken down after a task is deleted.
	[
		`ALTER TABLE usage_log ADD COLUMN project_id TEXT`,
		`ALTER TABLE usage_log ADD COLUMN model TEXT`,
		`UPDATE usage_log SET project_id = (SELECT project_id FROM sessions WHERE sessions.id = usage_log.session_id), model = (SELECT model FROM sessions WHERE sessions.id = usage_log.session_id)`,
	],
	// 12: installed plugins, kept whole, so a task never waits on GitHub for them.
	[
		`CREATE TABLE IF NOT EXISTS plugins (id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL, source_json TEXT NOT NULL, sha TEXT NOT NULL, marketplace TEXT, skills_json TEXT NOT NULL, mcp_json TEXT NOT NULL, skipped_json TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, installed_at TEXT NOT NULL)`,
	],
	// 13: one durable usage entry per task/model call, even after retries or dev reloads.
	[
		`ALTER TABLE usage_log ADD COLUMN turn_id TEXT`,
		`CREATE UNIQUE INDEX usage_log_turn ON usage_log (session_id, turn_id) WHERE turn_id IS NOT NULL`,
	],
	[`ALTER TABLE sessions ADD COLUMN pinned_at TEXT`],
	[`ALTER TABLE plugins ADD COLUMN pick_json TEXT`],
	[`ALTER TABLE sessions ADD COLUMN pr_json TEXT`],
	[`ALTER TABLE sessions ADD COLUMN last_input TEXT`, `ALTER TABLE sessions ADD COLUMN last_input_at TEXT`],
	[`ALTER TABLE usage_log ADD COLUMN cached_tokens INTEGER NOT NULL DEFAULT 0`, `ALTER TABLE sessions ADD COLUMN cached_tokens INTEGER NOT NULL DEFAULT 0`],
	[`ALTER TABLE sessions ADD COLUMN asking TEXT`],
	// 20: projects, called spaces in code since `projects` means a repository.
	[
		`CREATE TABLE IF NOT EXISTS spaces (id TEXT PRIMARY KEY, name TEXT NOT NULL, icon TEXT, goal TEXT NOT NULL DEFAULT '', instructions TEXT NOT NULL DEFAULT '', memory TEXT NOT NULL DEFAULT '', coordinator_model TEXT, coordinator_reasoning TEXT, thread_model TEXT, thread_reasoning TEXT, max_parallel INTEGER NOT NULL DEFAULT 3, autonomy TEXT NOT NULL DEFAULT 'start', state TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
		`CREATE TABLE IF NOT EXISTS space_repos (space_id TEXT NOT NULL, project_id TEXT NOT NULL, position INTEGER NOT NULL, PRIMARY KEY (space_id, project_id))`,
		`ALTER TABLE sessions ADD COLUMN space_id TEXT`,
		`ALTER TABLE sessions ADD COLUMN resolved_at TEXT`,
		`ALTER TABLE sessions ADD COLUMN reported_state TEXT`,
		`ALTER TABLE sessions ADD COLUMN brief TEXT`,
		`ALTER TABLE sessions ADD COLUMN last_reply TEXT`,
		`CREATE INDEX IF NOT EXISTS sessions_space ON sessions (space_id)`,
		// Coordinator turns have no task, so their spend is kept by project.
		`ALTER TABLE usage_log ADD COLUMN space_id TEXT`,
		`ALTER TABLE automations ADD COLUMN space_id TEXT`,
	],
	[`ALTER TABLE sessions ADD COLUMN todos_json TEXT`],
	[`ALTER TABLE projects ADD COLUMN full_vm INTEGER NOT NULL DEFAULT 0`],
	// 23: code mode is on by default now; settings saved while it was off by default are turned on once.
	[`UPDATE settings SET value = json_set(value, '$.codeMode', json('true')) WHERE key = 'general' AND json_valid(value)`],
	[`ALTER TABLE sessions ADD COLUMN plan TEXT`],
	[`ALTER TABLE sessions ADD COLUMN review_json TEXT`, `ALTER TABLE projects ADD COLUMN review_others_at TEXT`],
	[
		`CREATE TABLE IF NOT EXISTS pages (session_id TEXT NOT NULL, path TEXT NOT NULL, title TEXT NOT NULL, state_json TEXT, version INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (session_id, path))`,
		`CREATE TABLE IF NOT EXISTS output_index (session_id TEXT PRIMARY KEY, outputs_json TEXT NOT NULL, updated_at TEXT NOT NULL)`,
	],
	// 27: tasks this database deleted, the only ones whose stored files cleanup may remove: storage can be shared with another database.
	[`CREATE TABLE IF NOT EXISTS deleted_sessions (session_id TEXT PRIMARY KEY, deleted_at TEXT NOT NULL)`],
	[`ALTER TABLE sessions ADD COLUMN joins_json TEXT`],
	// 29: MCP servers are added once for every task; each repository's are moved over, the first of a name kept.
	[
		`CREATE TABLE IF NOT EXISTS mcp_servers (name TEXT PRIMARY KEY, url TEXT NOT NULL, auth TEXT, tools_json TEXT NOT NULL, code_mode INTEGER NOT NULL DEFAULT 1, enabled INTEGER NOT NULL DEFAULT 1, added_at TEXT NOT NULL)`,
		`INSERT OR IGNORE INTO mcp_servers (name, url, auth, tools_json, code_mode, enabled, added_at)
			SELECT json_extract(server.value, '$.name'), json_extract(server.value, '$.url'), json_extract(server.value, '$.auth'),
				COALESCE(json_extract(server.value, '$.tools'), '[]'), CASE WHEN json_extract(server.value, '$.codeMode') = 0 THEN 0 ELSE 1 END, 1,
				strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
			FROM projects, json_each(projects.mcp_json) AS server
			WHERE projects.mcp_json IS NOT NULL AND json_valid(projects.mcp_json) AND json_extract(server.value, '$.name') IS NOT NULL AND json_extract(server.value, '$.url') IS NOT NULL
			ORDER BY projects.updated_at`,
	],
	// 30: emails waiting for your Send; the draft's digest makes sure what you approved is what goes.
	[
		`CREATE TABLE IF NOT EXISTS mail_approvals (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, connector TEXT NOT NULL, draft_id TEXT NOT NULL, draft_json TEXT NOT NULL, digest TEXT NOT NULL, state TEXT NOT NULL, created_at TEXT NOT NULL, decided_at TEXT, sent_id TEXT)`,
		`CREATE INDEX IF NOT EXISTS mail_approvals_session ON mail_approvals (session_id)`,
	],
	// 31: an MCP server's OAuth sign-in, kept apart from the server's view.
	[`ALTER TABLE mcp_servers ADD COLUMN oauth_json TEXT`],
	// 32: a schedule's runs so far are found by their title (the first line of its instructions, cut at 80); those left idle are done.
	[
		`ALTER TABLE sessions ADD COLUMN automation_id TEXT`,
		`ALTER TABLE automations ADD COLUMN title TEXT`,
		`UPDATE sessions SET automation_id = (
			SELECT a.id FROM automations a
			WHERE a.kind = 'schedule' AND a.space_id = sessions.space_id
				AND substr(CASE WHEN instr(a.prompt, char(10)) > 0 THEN substr(a.prompt, 1, instr(a.prompt, char(10)) - 1) ELSE a.prompt END, 1, 80) = sessions.title
			ORDER BY a.created_at LIMIT 1)
		WHERE space_id IS NOT NULL AND automation_id IS NULL`,
		`UPDATE sessions SET resolved_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
		WHERE automation_id IS NOT NULL AND resolved_at IS NULL AND asking IS NULL AND plan IS NULL AND brief IS NULL AND pr_url IS NULL AND status != 'error' AND last_reply IS NOT NULL`,
	],
	[`CREATE TABLE IF NOT EXISTS deleted_outputs (session_id TEXT NOT NULL, path TEXT NOT NULL, deleted_at TEXT NOT NULL, PRIMARY KEY (session_id, path))`],
	// 34: each "every N hours" routine moves to the nearest schedule on the UTC clock, at the time it last ran (else was added):
	// hours dividing a day stay hourly (others round down), a day is daily, whole days are cron, a week or more is weekly.
	[
		`ALTER TABLE automations ADD COLUMN schedule_json TEXT`,
		`ALTER TABLE automations ADD COLUMN next_run_at TEXT`,
		`UPDATE automations SET schedule_json = (
			SELECT json_object(
				'frequency', CASE WHEN hours < 24 THEN 'hourly' WHEN hours = 24 THEN 'daily' WHEN hours >= 168 THEN 'weekly' WHEN hours % 24 = 0 THEN 'cron' ELSE 'daily' END,
				'time', strftime('%H:%M', anchor),
				'everyHours', CASE WHEN hours >= 12 THEN 12 WHEN hours >= 8 THEN 8 WHEN hours >= 6 THEN 6 WHEN hours >= 4 THEN 4 ELSE hours END,
				'days', json_array(CAST(strftime('%w', anchor) AS INTEGER)),
				'dayOfMonth', 1,
				'cron', CASE WHEN hours > 24 AND hours < 168 AND hours % 24 = 0
					THEN CAST(strftime('%M', anchor) AS INTEGER) || ' ' || CAST(strftime('%H', anchor) AS INTEGER) || ' */' || (hours / 24) || ' * *'
					ELSE '' END,
				'timeZone', 'UTC')
			FROM (SELECT MAX(1, COALESCE(automations.every_hours, 24)) AS hours, COALESCE(automations.last_run_at, automations.created_at) AS anchor))
		WHERE kind = 'schedule'`,
	],
	[`ALTER TABLE sessions ADD COLUMN route_json TEXT`],
	[
		`CREATE TABLE IF NOT EXISTS response_traces (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, created_at TEXT NOT NULL, trace_json TEXT NOT NULL)`,
		`CREATE INDEX IF NOT EXISTS response_traces_session ON response_traces (session_id, created_at)`,
	],
	// 37: each task's current pull request starts its list of pull requests, in its saved state.
	[
		`ALTER TABLE sessions ADD COLUMN pushed_sha TEXT`,
		`CREATE TABLE IF NOT EXISTS pull_requests (url TEXT PRIMARY KEY, session_id TEXT NOT NULL, repo TEXT NOT NULL, number INTEGER NOT NULL, title TEXT NOT NULL, head TEXT NOT NULL, base TEXT NOT NULL, state TEXT, opened_at TEXT NOT NULL, merged_at TEXT)`,
		`CREATE INDEX IF NOT EXISTS pull_requests_session ON pull_requests (session_id, opened_at)`,
		`INSERT OR IGNORE INTO pull_requests (url, session_id, repo, number, title, head, base, state, opened_at)
			SELECT s.pr_url, s.id, COALESCE(p.repo_full_name, ''), CAST(substr(s.pr_url, instr(s.pr_url, '/pull/') + 6) AS INTEGER), s.title,
				COALESCE(s.branch, ''), COALESCE(s.base_branch, ''),
				CASE WHEN json_valid(s.pr_json) AND json_extract(s.pr_json, '$.url') = s.pr_url THEN json_extract(s.pr_json, '$.state') END,
				s.created_at
			FROM sessions s LEFT JOIN projects p ON p.id = s.project_id
			WHERE s.pr_url IS NOT NULL AND instr(s.pr_url, '/pull/') > 0`,
	],
	// 38: NULL runs a task's commands in its sandbox, 'host' on this server.
	[`ALTER TABLE sessions ADD COLUMN run_on TEXT`],
	[`ALTER TABLE spaces ADD COLUMN agent_models TEXT`],
	[`ALTER TABLE automations ADD COLUMN gate TEXT`, `ALTER TABLE automations ADD COLUMN last_gate TEXT`],
	[
		`CREATE TABLE IF NOT EXISTS composio_accounts (toolkit TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', category TEXT NOT NULL DEFAULT '', app_url TEXT NOT NULL DEFAULT '', enabled INTEGER NOT NULL DEFAULT 0, account_id TEXT, status TEXT NOT NULL DEFAULT 'none', status_reason TEXT, connected_at TEXT, added_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
		`CREATE TABLE IF NOT EXISTS tool_approvals (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, connector TEXT NOT NULL, tool TEXT NOT NULL, args_json TEXT NOT NULL, payload_json TEXT NOT NULL, state TEXT NOT NULL, result TEXT, error TEXT, created_at TEXT NOT NULL, decided_at TEXT)`,
		`CREATE INDEX IF NOT EXISTS tool_approvals_session ON tool_approvals (session_id)`,
	],
	[`ALTER TABLE composio_accounts ADD COLUMN logo TEXT NOT NULL DEFAULT ''`],
	[
		`CREATE TABLE IF NOT EXISTS notifications (id TEXT PRIMARY KEY, key TEXT NOT NULL, kind TEXT NOT NULL, session_id TEXT, space_id TEXT, title TEXT NOT NULL, body TEXT NOT NULL, url TEXT NOT NULL, created_at TEXT NOT NULL, read_at TEXT)`,
		`CREATE INDEX IF NOT EXISTS notifications_created ON notifications (created_at)`,
		`CREATE INDEX IF NOT EXISTS notifications_key ON notifications (key)`,
		`CREATE INDEX IF NOT EXISTS notifications_session ON notifications (session_id)`,
	],
	// 44: a reply the runtime resumes after a restart ends with the same checks as it would have without one.
	[`CREATE TABLE IF NOT EXISTS task_gate_state (session_id TEXT PRIMARY KEY, state_json TEXT NOT NULL, updated_at TEXT NOT NULL)`],
	[`ALTER TABLE projects ADD COLUMN check_command TEXT NOT NULL DEFAULT ''`],
	// 46: project to-dos and the threads working on them.
	[
		`CREATE TABLE IF NOT EXISTS space_todos (id TEXT PRIMARY KEY, space_id TEXT NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'open', assignee TEXT, created_by TEXT NOT NULL DEFAULT 'user', created_at TEXT NOT NULL, updated_at TEXT NOT NULL, completed_at TEXT)`,
		`CREATE INDEX IF NOT EXISTS space_todos_space ON space_todos (space_id, created_at)`,
		`CREATE TABLE IF NOT EXISTS space_todo_threads (todo_id TEXT NOT NULL, session_id TEXT NOT NULL, linked_at TEXT NOT NULL, PRIMARY KEY (todo_id, session_id))`,
		`CREATE INDEX IF NOT EXISTS space_todo_threads_session ON space_todo_threads (session_id)`,
	],
	// 47: screenshots and files attached to a to-do, kept in the project's Library.
	[`ALTER TABLE space_todos ADD COLUMN attachments_json TEXT NOT NULL DEFAULT '[]'`],
	// 48: custom HTTP headers sent with requests to an MCP server, kept apart from its view.
	[`ALTER TABLE mcp_servers ADD COLUMN headers_json TEXT NOT NULL DEFAULT '{}'`],
	// 49: a to-do's main thread model, including its route and reasoning if chosen.
	[`ALTER TABLE space_todos ADD COLUMN thread_model_json TEXT`],
	// 50: the project repositories a to-do is tagged with (their ids); none lets Anton pick one when it starts.
	[`ALTER TABLE space_todos ADD COLUMN repos_json TEXT NOT NULL DEFAULT '[]'`],
	// 51: when the user stopped the thread's reply, until its next reply starts.
	[`ALTER TABLE sessions ADD COLUMN stopped_at TEXT`],
	// 52: where a project to-do's threads run (NULL = sandbox, 'host' = This server), and unforgeable board handoff grants.
	[
		`ALTER TABLE space_todos ADD COLUMN run_on TEXT`,
		`CREATE TABLE IF NOT EXISTS space_todo_handoffs (id TEXT PRIMARY KEY, space_id TEXT NOT NULL, todo_id TEXT NOT NULL, run_on TEXT NOT NULL, body_hash TEXT NOT NULL, created_at TEXT NOT NULL, claimed_at TEXT, revoked_at TEXT)`,
		`CREATE INDEX IF NOT EXISTS space_todo_handoffs_lookup ON space_todo_handoffs (space_id, todo_id, claimed_at, revoked_at)`,
	],
	// 53: a queued thread's brief while it is handed to its agent, put back in the queue if Anton restarts before it arrives.
	[`ALTER TABLE sessions ADD COLUMN handing_brief TEXT`],
	// 54: what the reviews of a task's change found (Bugs), each with whether it is still open, fixed or invalid.
	[
		`CREATE TABLE IF NOT EXISTS review_findings (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, number INTEGER NOT NULL, source TEXT NOT NULL, run_id TEXT, pr_url TEXT, head TEXT, severity TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, exploit TEXT, path TEXT, line INTEGER, status TEXT NOT NULL DEFAULT 'open', resolved_by TEXT, note TEXT, comment_id TEXT, posted_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
		`CREATE UNIQUE INDEX IF NOT EXISTS review_findings_number ON review_findings (session_id, number)`,
	],
	// 55: a finding handed to the agent's reply in flight, until it answers it or the reply ends.
	[`ALTER TABLE review_findings ADD COLUMN claimed_at TEXT`],
	// 56: the brief and walkthrough written for a pull request, one per head it was written at.
	[
		`CREATE TABLE IF NOT EXISTS review_briefs (url TEXT NOT NULL, head TEXT NOT NULL, json TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (url, head))`,
	],
	// 57: how far a review proved a finding, the reproduction a fix must turn green, and a second model's opinion of it.
	[`ALTER TABLE review_findings ADD COLUMN evidence TEXT`, `ALTER TABLE review_findings ADD COLUMN repro TEXT`, `ALTER TABLE review_findings ADD COLUMN second_json TEXT`],
	// 58: each pull request review Anton ran: what it read, what it cost and found, and whether it would have approved.
	[
		`CREATE TABLE IF NOT EXISTS review_runs (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, repo TEXT NOT NULL, pr_url TEXT NOT NULL, head TEXT, model TEXT, automatic INTEGER NOT NULL DEFAULT 0, started_at TEXT NOT NULL, posted_at TEXT, findings INTEGER NOT NULL DEFAULT 0, flags INTEGER NOT NULL DEFAULT 0, cost_usd REAL NOT NULL DEFAULT 0, verdict_json TEXT)`,
		`CREATE INDEX IF NOT EXISTS review_runs_pr ON review_runs (pr_url, started_at)`,
		`CREATE INDEX IF NOT EXISTS review_runs_started ON review_runs (started_at)`,
	],
	// 59: indexes covering hot usage, session, automation, and review queries.
	[
		`CREATE INDEX IF NOT EXISTS usage_log_session_at ON usage_log (session_id, at)`,
		`CREATE INDEX IF NOT EXISTS usage_log_space_at ON usage_log (space_id, at)`,
		`CREATE INDEX IF NOT EXISTS issue_tasks_automation ON issue_tasks (automation_id, issue_number)`,
		`CREATE INDEX IF NOT EXISTS review_findings_source_created ON review_findings (source, created_at)`,
		`CREATE INDEX IF NOT EXISTS sessions_created ON sessions (created_at DESC)`,
		`CREATE INDEX IF NOT EXISTS sessions_space_created ON sessions (space_id, created_at DESC)`,
		`CREATE INDEX IF NOT EXISTS sessions_project ON sessions (project_id)`,
		`CREATE INDEX IF NOT EXISTS sessions_pr ON sessions (pr_url) WHERE pr_url IS NOT NULL`,
		`CREATE INDEX IF NOT EXISTS review_runs_session_started ON review_runs (session_id, started_at DESC)`,
		`CREATE INDEX IF NOT EXISTS automations_project ON automations (project_id)`,
		`CREATE INDEX IF NOT EXISTS automations_space ON automations (space_id)`,
		`CREATE INDEX IF NOT EXISTS space_todo_handoffs_todo ON space_todo_handoffs (todo_id)`,
		`CREATE INDEX IF NOT EXISTS space_repos_project ON space_repos (project_id)`,
	],
	// 60: context pruning and adaptive 1h prompt-cache state across server restarts.
	[
		`CREATE TABLE IF NOT EXISTS prune_state (session_key TEXT PRIMARY KEY, session_id TEXT, state_json TEXT NOT NULL, updated_at TEXT NOT NULL)`,
		`CREATE INDEX IF NOT EXISTS prune_state_updated ON prune_state (updated_at)`,
		`CREATE INDEX IF NOT EXISTS prune_state_session ON prune_state (session_id)`,
	],
	// 61: how many times the agent saved each page, for its preview card's version.
	[`ALTER TABLE pages ADD COLUMN revision INTEGER NOT NULL DEFAULT 0`],
	// 62: why the automatic review left a task's pull request head out, shown on its pull request card.
	[`ALTER TABLE sessions ADD COLUMN review_skip_json TEXT`],
	// 63: every recap-worthy task moment, even after its inbox row is replaced.
	[
		`CREATE TABLE IF NOT EXISTS task_events (id TEXT PRIMARY KEY, kind TEXT NOT NULL, session_id TEXT, space_id TEXT, title TEXT NOT NULL, url TEXT NOT NULL, created_at TEXT NOT NULL)`,
		`CREATE INDEX IF NOT EXISTS task_events_created ON task_events (created_at)`,
		`CREATE INDEX IF NOT EXISTS task_events_session ON task_events (session_id)`,
		`INSERT OR IGNORE INTO task_events (id, kind, session_id, space_id, title, url, created_at)
			SELECT id, kind, session_id, space_id, title, url, created_at FROM notifications
			WHERE kind IN ('merged','done','question','plan','approval','failed','checks-failed','sandbox-failed')`,
	],
	// 64: indexed settled submissions, so reading a settled trace avoids scanning trace_json.
	[
		`CREATE TABLE IF NOT EXISTS settled_trace_submissions (session_id TEXT NOT NULL, submission_id TEXT NOT NULL, trace_id TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (session_id, submission_id, trace_id))`,
		`CREATE INDEX IF NOT EXISTS settled_trace_submissions_lookup ON settled_trace_submissions (session_id, submission_id, created_at DESC)`,
		`INSERT OR IGNORE INTO settled_trace_submissions (session_id, submission_id, trace_id, created_at)
			SELECT rt.session_id, CAST(sub.value AS TEXT), rt.id, rt.created_at
			FROM response_traces rt, json_each(rt.trace_json, '$.settled.submissions') AS sub
			WHERE json_valid(rt.trace_json) AND json_type(rt.trace_json, '$.settled.submissions') = 'array' AND sub.value IS NOT NULL`,
	],
	// 65: channels a project's threads and to-dos live in. No home row means Unassigned.
	[
		`CREATE TABLE IF NOT EXISTS space_channel_groups (id TEXT PRIMARY KEY, space_id TEXT NOT NULL, name TEXT NOT NULL, position INTEGER NOT NULL, created_at TEXT NOT NULL)`,
		`CREATE INDEX IF NOT EXISTS space_channel_groups_space ON space_channel_groups (space_id, position)`,
		`CREATE TABLE IF NOT EXISTS space_channels (id TEXT PRIMARY KEY, space_id TEXT NOT NULL, group_id TEXT, name TEXT NOT NULL, name_key TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', position INTEGER NOT NULL, archived_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(space_id, name_key))`,
		`CREATE INDEX IF NOT EXISTS space_channels_space ON space_channels (space_id, group_id, position)`,
		`CREATE TABLE IF NOT EXISTS space_thread_channels (session_id TEXT PRIMARY KEY, space_id TEXT NOT NULL, channel_id TEXT NOT NULL, assigned_at TEXT NOT NULL)`,
		`CREATE INDEX IF NOT EXISTS space_thread_channels_channel ON space_thread_channels (channel_id)`,
		`CREATE INDEX IF NOT EXISTS space_thread_channels_space ON space_thread_channels (space_id)`,
		`CREATE TABLE IF NOT EXISTS space_todo_channels (todo_id TEXT PRIMARY KEY, space_id TEXT NOT NULL, channel_id TEXT NOT NULL, assigned_at TEXT NOT NULL)`,
		`CREATE INDEX IF NOT EXISTS space_todo_channels_channel ON space_todo_channels (channel_id)`,
		`CREATE INDEX IF NOT EXISTS space_todo_channels_space ON space_todo_channels (space_id)`,
	],
	// 66: each channel's own coordinator settings; null follows the project.
	[
		`ALTER TABLE space_channels ADD COLUMN instructions TEXT NOT NULL DEFAULT ''`,
		`ALTER TABLE space_channels ADD COLUMN memory TEXT NOT NULL DEFAULT ''`,
		`ALTER TABLE space_channels ADD COLUMN coordinator_model TEXT`,
		`ALTER TABLE space_channels ADD COLUMN coordinator_reasoning TEXT`,
		`ALTER TABLE space_channels ADD COLUMN autonomy TEXT`,
		`ALTER TABLE space_channels ADD COLUMN max_parallel INTEGER`,
	],
	// 67: opt-in project digests. The post and the fingerprint it covers advance in one write.
	[
		`CREATE TABLE IF NOT EXISTS space_digests (space_id TEXT PRIMARY KEY, next_at INTEGER, revision TEXT NOT NULL, data TEXT NOT NULL)`,
		`CREATE INDEX IF NOT EXISTS space_digests_due ON space_digests (next_at)`,
	],
	// 68: which skills a task was offered, asked for, activated and put to work. Events carry names, paths and line hashes, never file contents.
	[
		`CREATE TABLE IF NOT EXISTS skill_versions (hash TEXT PRIMARY KEY, name TEXT NOT NULL, source TEXT NOT NULL, origin TEXT NOT NULL, first_seen TEXT NOT NULL)`,
		`CREATE TABLE IF NOT EXISTS skill_events (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, submission_id TEXT, lane TEXT NOT NULL DEFAULT 'main', kind TEXT NOT NULL, skill TEXT, version TEXT, trigger TEXT, tool_call_id TEXT, path TEXT, added INTEGER, removed INTEGER, ok INTEGER, detail_json TEXT, at TEXT NOT NULL)`,
		`CREATE INDEX IF NOT EXISTS skill_events_session ON skill_events (session_id, at)`,
		`CREATE INDEX IF NOT EXISTS skill_events_skill ON skill_events (skill, kind, at)`,
	],
	// 69: each skill's credit in a pull request that merged or closed: the surviving added lines written while it was active. Skill '' holds the rest.
	[
		`CREATE TABLE IF NOT EXISTS skill_pr_links (pr_url TEXT NOT NULL, skill TEXT NOT NULL, version TEXT, session_id TEXT NOT NULL, repo TEXT NOT NULL, outcome TEXT NOT NULL, lines INTEGER NOT NULL, share REAL NOT NULL, files INTEGER NOT NULL, by_file INTEGER NOT NULL DEFAULT 0, spend_usd REAL NOT NULL DEFAULT 0, decided_at TEXT NOT NULL, PRIMARY KEY (pr_url, skill))`,
		`CREATE INDEX IF NOT EXISTS skill_pr_links_decided ON skill_pr_links (decided_at)`,
		`CREATE INDEX IF NOT EXISTS skill_pr_links_session ON skill_pr_links (session_id)`,
	],
	// 70: what a skill version costs in context: its line in the skill list on every call, and its instructions once activated.
	[
		`ALTER TABLE skill_versions ADD COLUMN listing_tokens INTEGER NOT NULL DEFAULT 0`,
		`ALTER TABLE skill_versions ADD COLUMN body_tokens INTEGER NOT NULL DEFAULT 0`,
	],
	// 71: replays that prove a skill helps: the same prompt run with and without it, judged blind. Golden cases are written by hand.
	[
		`CREATE TABLE IF NOT EXISTS skill_eval_cases (id TEXT PRIMARY KEY, skill TEXT NOT NULL, kind TEXT NOT NULL, project_id TEXT NOT NULL, prompt TEXT NOT NULL, expectation TEXT, base_sha TEXT, source_session_id TEXT, source_pr_url TEXT, created_at TEXT NOT NULL)`,
		`CREATE INDEX IF NOT EXISTS skill_eval_cases_skill ON skill_eval_cases (skill, kind)`,
		`CREATE TABLE IF NOT EXISTS skill_evals (id TEXT PRIMARY KEY, skill TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL, finished_at TEXT, draft_fix TEXT, draft_at TEXT)`,
		`CREATE INDEX IF NOT EXISTS skill_evals_skill ON skill_evals (skill, created_at)`,
		`CREATE TABLE IF NOT EXISTS skill_eval_runs (id TEXT PRIMARY KEY, eval_id TEXT NOT NULL, position INTEGER NOT NULL, case_id TEXT NOT NULL, case_kind TEXT NOT NULL, grader TEXT NOT NULL, with_session TEXT NOT NULL, without_session TEXT NOT NULL, a_is_with INTEGER NOT NULL, status TEXT NOT NULL, verdict TEXT, reason TEXT, with_patch TEXT, without_patch TEXT, with_cost REAL, without_cost REAL, with_activated INTEGER, judge_cost REAL, error TEXT, started_at TEXT, decided_at TEXT)`,
		`CREATE INDEX IF NOT EXISTS skill_eval_runs_eval ON skill_eval_runs (eval_id, position)`,
		`CREATE INDEX IF NOT EXISTS skill_eval_runs_with ON skill_eval_runs (with_session)`,
		`CREATE INDEX IF NOT EXISTS skill_eval_runs_without ON skill_eval_runs (without_session)`,
	],
	// 72: Auto models: how a task that routes itself was classed and whether it escalated; a project's own Auto roles.
	[`ALTER TABLE sessions ADD COLUMN auto_json TEXT`, `ALTER TABLE spaces ADD COLUMN auto_models TEXT`],
	// 73: messages written while the agent works, sent as each reply ends. Pictures are kept apart, so listing a queue never reads them.
	MESSAGE_QUEUE,
	// 74: secrets added in a task's composer, for that task alone. Values are sealed. The database deletes them with their task, so an older version run after a rollback leaves none behind. The queue again, for a database that ran this as 73 on its branch.
	[
		...MESSAGE_QUEUE,
		`CREATE TABLE IF NOT EXISTS chat_secrets (session_id TEXT NOT NULL, name TEXT NOT NULL, value TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (session_id, name))`,
		`CREATE TRIGGER IF NOT EXISTS chat_secrets_go_with_session AFTER DELETE ON sessions BEGIN DELETE FROM chat_secrets WHERE session_id = OLD.id; END`,
	],
	// 75: first-class /apps/* routes: slug, pin state, and last-observed WebMCP tool descriptors.
	[
		`ALTER TABLE pages ADD COLUMN slug TEXT`,
		`ALTER TABLE pages ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0`,
		`ALTER TABLE pages ADD COLUMN tools_json TEXT`,
		`CREATE UNIQUE INDEX IF NOT EXISTS pages_slug ON pages (slug) WHERE slug IS NOT NULL`,
	],
	// 76: a project's always-on skills, names as JSON.
	[`ALTER TABLE spaces ADD COLUMN always_on_skills TEXT`],
	// 77: a plan runtime's conversations that can be resumed after a restart instead of replayed (src/flue/claude-code-models.ts).
	[
		`CREATE TABLE IF NOT EXISTS runtime_sessions (gateway TEXT NOT NULL, session_key TEXT NOT NULL, resume_id TEXT NOT NULL, seen_json TEXT NOT NULL, settings TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (gateway, session_key))`,
		`CREATE INDEX IF NOT EXISTS runtime_sessions_updated ON runtime_sessions (updated_at)`,
	],
];

export async function migrate(db: Client, upTo = migrations.length): Promise<void> {
	await db.execute('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
	const applied = await db.execute('SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations');
	const current = Number(applied.rows[0]?.version ?? 0);
	for (const [index, statements] of migrations.entries()) {
		const version = index + 1;
		if (version <= current || version > upTo) continue;
		await db.batch(
			[...statements, { sql: 'INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)', args: [version, new Date().toISOString()] }],
			'write',
		);
	}
}

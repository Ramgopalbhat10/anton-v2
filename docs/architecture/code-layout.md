# Code layout

Linked from [CONTRIBUTING.md](../../CONTRIBUTING.md).

| Path | What it is |
| --- | --- |
| `src/agents/coder/` | The Coder agent: entry (`index.ts`), prompts, subagents, workspace, `tools/` |
| `src/agents/` | Coordinator and Reviewer agents, shared provider registration |
| `src/app.ts`, `src/routes/` | Flue's HTTP entry and the Hono routes, one module per area |
| `src/server.ts` | Production server: API, UI and terminal on one port |
| `src/services/tasks/` | Task lifecycle, agent runs, waiting messages, terminal, runners |
| `src/services/sandbox/` | Machines: setup, spares, warm images, snapshot reads, background jobs |
| `src/services/git/` | Git, checkpoints, pull requests, reviews, base merges |
| `src/services/replies/` | Checks at a reply's end: gates, finish review, todos, asks |
| `src/services/context/` | Context meter, pruning, tool-result cuts, reply traces |
| `src/services/models/` | Plans, gateways, decision and vision models, usage, budget |
| `src/services/browser/` | Browser and Computer panels, the browser tool |
| `src/services/artifacts/` | Outputs, renders, images, attachments |
| `src/services/projects/` | Projects (spaces), threads, coordinator state, memory |
| `src/services/connectors/` | Connectors, MCP servers, Gmail, Composio, tool approvals |
| `src/services/secrets/`, `settings/`, `automations/`, `notify/` | Secrets, settings and setup, headless runs, notifications |
| `src/core/` | Ports, shared types and helpers |
| `src/db/` | libSQL client, migrations, queries, Flue's persistence adapter |
| `src/flue/` | Adapters into Flue: sandbox driver, model bridges, tools |
| `src/providers/` | Port implementations (Modal, Docker, S3, GitHub, OpenRouter, plans, …) |
| `src/web/` | React UI |
| `scripts/` | `anton:run`, benchmarks, reports, Flue patches, Litestream start |
| `tests/` | Server tests (`*.test.ts`) and UI tests (`tests/ui/`) |
| `docs/architecture/` | One doc per area, indexed by [AGENTS.md](../../AGENTS.md) |

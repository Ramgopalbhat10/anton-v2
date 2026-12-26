# Configuration

Every value is optional at first. On a new server, Settings › Connections walks through what Anton needs (a model key, GitHub, sandboxes, storage), tests each value and saves it to `data/anton.env`, which is read over `.env` at start. To set values by hand instead, copy `.env.example` to `.env`. `npm run dev` reads that file, but `npm start` does not: see [Deployment](deployment.md).

## Environment variables

| Variable | Purpose |
| --- | --- |
| `OPENROUTER_API_KEY` | OpenRouter key, used while none is pasted in Settings › Subscriptions (optional) |
| `AI_GATEWAY_API_KEY` | Vercel AI Gateway key, used while none is pasted (optional) |
| `GEMINI_API_KEY` | Gemini API key, used while none is pasted (optional) |
| `FIREWORKS_API_KEY` | Fireworks Nexus key, used while none is pasted (optional) |
| `ANTON_GITHUB_TOKEN` | Fine-grained token: Contents and Pull requests read/write |
| `ANTON_GITHUB_WEBHOOK_SECRET` | Secret for a GitHub webhook on `/api/github/webhook` (optional) |
| `ANTON_DEFAULT_REPO` | `owner/name` added on first run (optional) |
| `MODAL_TOKEN_ID` / `MODAL_TOKEN_SECRET` | Modal sandboxes |
| `ANTON_SANDBOX` | Where tasks run: `modal`, `docker` or `local` (default `modal` with a Modal token, else `local`, which has no isolation) |
| `TIGRIS_ENDPOINT` / `TIGRIS_BUCKET` / `TIGRIS_ACCESS_KEY_ID` / `TIGRIS_SECRET_ACCESS_KEY` | Object storage for checkpoints, outputs and cached trees |
| `ANTON_DATA_DIR` | Databases, local machines and disk storage (default `./data`) |
| `TURSO_DATABASE_URL` / `TURSO_AUTH_TOKEN` | Task records on Turso instead of `anton.db` (optional) |
| `ANTON_SECRETS_KEY` | Encrypts sealed secrets (default: a key made in the data folder) |
| `ANTON_IDLE_MINUTES` | Idle minutes before a sandbox stops (default 5) |
| `ANTON_DOCKER_NETWORK` | Network for `docker` sandboxes; `none` keeps them offline |
| `ANTON_SANDBOX_CPU` / `ANTON_SANDBOX_MEMORY_MIB` | Sandbox size (default 1 CPU, 2048 MiB) |
| `ANTON_BASE_IMAGE` | Base image for new repos (default `node:22-bookworm`) |
| `ANTON_WEB_MCP_URL` | MCP server for `web_search` / `web_fetch` (default Parallel's free one; `off` to disable) |
| `PARALLEL_API_KEY` | Higher web search rate limits (optional) |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Your Google OAuth client for Gmail (optional; can be pasted in Settings) |
| `ANTON_MODEL` | Default model (default `openrouter/~deepseek/deepseek-flash-latest`) |
| `ANTON_DECISION_MODEL` | Cheap OpenRouter model for yes/no decisions (default `~typesafe/jev-latest`; `off` to disable) |
| `ANTON_CLAUDE_CODE_PATH` | A `claude` binary to use instead of the SDK's bundled one (optional) |
| `ANTON_CLAUDE_CODE_MAX_OPEN` | Claude Code conversations kept open at once (default 3) |
| `ANTON_PUSH_CONTACT` | `mailto:` or `https:` contact for push services (default `mailto:anton@example.com`) |
| `TZ` | Time zone for the daily spending cap's midnight (default the server's) |
| `ANTON_PREVIEW_URL` | Where previews of tasks run on this server open, one hostname per port, such as `https://preview-{port}.example.com` (optional; see below) |

Which provider fills each port (`ANTON_SANDBOX`, `ANTON_STORE`, plans and gateways) is in [server-and-providers](architecture/server-and-providers.md) and [models-and-plans](architecture/models-and-plans.md).

# Changelog

All notable changes to Anton are recorded in this file. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions use
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- **Computer panel UX: Selkies WebCodecs view, double-Esc takeover, and agent overlay (Phase 3).**
  - `src/core/desktop.ts` & `src/services/browser/computer.ts` negotiate
    `transport: "selkies"` (chromeless Selkies iframe with
    `--ui-show-sidebar=false --frame-ancestors=* --allowed-origins=*`) when
    Selkies is running, falling back seamlessly to noVNC (`transport: "novnc"`).
  - Watching mode renders a transparent shield over the Selkies iframe so
    accidental input never leaks into the sandbox; double-clicking the screen
    or pressing `Escape` twice within 600ms triggers instant takeover.
  - Added LRU-bounded `noteAgentAction()` (announced over SSE) and a
    click-through `AgentActionOverlay` showing the agent's latest action/target
    and pulsing coordinate ring while watching.
- **Native Playwright browser testing improvements (Phase 2).**
  - Zero-cold-start `takeScreenshot()` now reuses the persistent sandbox browser
    server in an isolated `browser.newContext()` instead of launching a new
    Chromium process per screenshot.
  - Native Playwright network error telemetry (`response` >= 400 excluding
    `/favicon.ico`, `requestfailed` excluding `net::ERR_ABORTED`) returned as
    optional `networkErrors` across `browse()`, `takeScreenshot()`, and
    `agentBrowse()`.
  - On-demand Playwright `.zip` tracing (`trace: "start" | "stop"`, optional
    `traceName`) saved to `outputs/traces/` in both sandbox and hosted browsers.
  - Added `page.setViewportSize` (clamped 320–2560) and `page.checkLayout()`
    (horizontal overflow, broken images, clipped controls) to the `run` facade
    for both QuickJS and sandbox Node execution.

### Added

- **Deterministic adaptive test selection (`scripts/plan-tests.ts`), local `test:changed`/`check:changed`, and CI oracle runs.**
  Added a zero-dependency planner (`scripts/plan-tests.ts` with unit tests in
  `tests/plan-tests.test.ts`) that traces imports, `new URL(..., import.meta.url)`
  reads, and `tests/fixtures/**` owners, fans out `task-lifecycle.suite.ts`,
  and falls back safely to full suites on shared/config/schema changes or
  missing git history. `.github/workflows/ci.yml` now runs a fast `plan` job
  (no `npm ci`) to skip unaffected jobs/Docker cache on PRs, supports
  `ANTON_CI_SELECTION=full` and the `ci:full` label as escape hatches, and
  always runs the full suite plus `npm run test:oracles` on `main`. Added
  `npm run test:changed` and `npm run check:changed` for local workflows and
  updated `AGENTS.md` and `docs/architecture/development.md`.

### Changed

- **Reduced server test runtime and cached the Docker test image in CI.**
  Added an `actions/cache@v4` step for `/tmp/docker-images`
  (`debian:bookworm-slim`) in the CI `server` job so
  `tests/docker-sandbox.test.ts` avoids cold pulling on every run.
  Parameterized `graceSeconds` on `shellScript` / `ShellToolOptions`
  (preserving the 5s production default) to tighten the kill-grace test,
  replaced blind sleeps with marker/readiness polling in `shell-tool.test.ts`
  and `local-sandbox.test.ts`, trimmed sleeps in `background-jobs.test.ts` and
  `repo-check.test.ts`, and moved `truncateUtf8Prefix` from
  `src/routes/sessions.ts` to `src/core/outputs.ts` so `tests/outputs.test.ts`
  no longer imports the full sessions route graph.
- **Sped up UI test runs with Vitest `ui-shared`/`ui-isolated` projects and split `project-todos.test.tsx`.**
  `vitest.config.ts` now runs pure UI test files in a shared worker
  (`isolate: false`) while automatically keeping files that use `vi.mock` or
  global stubs in an isolated project (`isolate: true`), with DOM/storage/spy
  resets in `tests/ui/setup.ts`. Split `tests/ui/project-todos.test.tsx`
  (previously the 19s tail of the UI suite) into `project-todos.test.tsx`,
  `project-workspace-views.test.tsx`, and `project-channels.test.tsx` sharing
  `tests/ui/project-todos-helpers.tsx`, and filled in missing API mocks in
  `tests/ui/thread.test.tsx` to silence unmocked React Query warnings.
- **Parallelized CI into `server` and `web` jobs with `node_modules` caching and fail-fast ordering.**
  `.github/workflows/ci.yml` now cancels superseded pull request runs via
  `concurrency`, skips pure documentation changes (`docs/**`, `README.md`,
  `CHANGELOG.md`, `AGENTS.md`), caches `node_modules` with an exact key
  including `scripts/patch-flue.ts` (skipping `npm ci` on cache hits), runs
  `check:types` + `npm test` in parallel with `lint:hooks` + `build` +
  `check:bundle` + `test:ui`, and catches build/bundle failures before running
  UI tests.
- **Replaced custom `desktop-daemon.ts` (918 lines) with native Selkies 2.3.2 integration.**
  Removed `src/services/browser/desktop-daemon.ts` and `tests/desktop-daemon.test.ts`,
  relying directly on Selkies 2.3.2 (CPU-only, MPL-2.0) installed in the Modal
  sandbox image (`at-spi2-core` + `selkiesInstallCommand()`) and launched from
  `src/core/desktop.ts` on `selkiesPort = 8000 + n` with automatic fallback to
  `openbox` + `xdotool`/`import`. Updated `src/providers/selkies/desktop.ts` to
  match Selkies 2.3.2's real Pelorus (`GET /api/pelorus/desktop`,
  `POST /api/pelorus/tool` with `{ name, arguments }`, `[eN]` refs) and
  pixelflux Computer Use (`POST /api/computer-use` with `left_click`,
  `coordinate`, `key` `text`, `scroll_direction`/`scroll_amount`) APIs, with
  per-sandbox auto-discovery via `machine.socketUrl(selkiesPort)` and redaction
  of bearer and `_modal_connect_token` secrets.

### Fixed

- **Restored missing `@pierre/theme@1.1.0` optional peer entry in `package-lock.json`.**
  Fixes `npm ci` failures on GitHub Actions (`Missing: @pierre/theme@1.1.0 from lock file`)
  introduced in `14b9605`.

### Added

- **Semantic refs, pre-checked action batching, and stateful vision sessions.**
  Extended the `computer` tool with optional `ref`, `visual`, and `steps`
  (up to 8 actions per round trip, pre-checking every risky action in the batch
  before executing step 1), skipping vision calls when AT-SPI2 controls are
  listed and no pixel check is requested. Added optional
  `VisionModel.lookSession` across OpenRouter and gateway providers with
  LRU-bounded multi-turn sessions in `src/services/models/vision.ts` that fold
  older images to text and clean up on `onSessionDeleted` / `stopComputer`.
- **First-class `/apps` showcase and distraction-free `/apps/$slug` runner.**
  Added a top-level **Apps** section in the sidebar with a product-style
  featured hero, artwork cards, search, and pinning backed by persistent slugs
  (`pages.slug`, `pinned`, `tools_json`). Opening an app hides the left sidebar
  for a distraction-free viewport with Preview/Code switching and a toggleable
  temporary incognito **Ask Anton** chat sidebar (`⌘.`) that keeps its
  conversation across toggles and clears on refresh or exit. App links from chat
  cards, frames, and Artifacts now open under `/apps/*`.
- **Dual-surface WebMCP support for Anton apps.** Sandboxed apps now include a
  Dec 2026 W3C `document.modelContext` shim supporting imperative
  `registerTool` (with `AbortSignal` unregistration and cancellation),
  `waitForToolsUntil`, declarative `<form toolname tooldescription>` actions,
  and a built-in live state/text snapshot fallback. `/apps/$slug` relays tools
  across the double-iframe boundary, mirrors them onto the top-level native
  `document.modelContext` for browser agents like Gemini in Chrome and DevTools,
  and adds a **WebMCP tools** inspector popover in the app header.
- **Server-to-browser WebMCP agent bridge (`app_inspect` & `app_call_tool`).**
  Added an in-memory live tab registry, same-origin `/api/apps/bridge/*`
  endpoints, SSE dispatch (`app-call`, `app-cancel`, `app-approval`), and
  inline **Run / Don't run** confirmation cards for `consequentialHint` actions
  so Anton's companion chat can inspect live state and operate any open app
  visibly in real time (with `outputSchema` validation, `AbortSignal`
  cancellation, saved-state fallback, and untrusted-data framing).
- **WebMCP authoring guidance and legacy app upgrade action.** Updated
  `pageGuide` and `APP_HINT` so newly built apps expose `document.modelContext`
  tools by default, and added a one-click **Add WebMCP tools in task** button in
  the WebMCP tools inspector to prefill an upgrade prompt in the source task for
  older apps without registered tools.

### Changed

- **Apps showcase controls, views, artwork, and template prefill.** Added a
  dedicated controls bar on `/apps` with search (`/` shortcut, matching titles,
  tasks, slugs, and tool names), **All / Pinned / With tools** filter chips,
  sorting, and a persisted **Large grid / Small grid / List** layout switcher;
  scaled card artwork proportionally across all four variants and sizes; and
  wired **Build something new** starter cards to prefill the Home launcher
  composer via `pending-prompt`.
- **Lazy server imports and dead dependency cleanup.** Moved `playwright-core`,
  `modal`, `@anthropic-ai/claude-agent-sdk`, `officeparser`, and `xlsx` from
  static boot imports to cached dynamic `import()` calls (removing ~142 MB idle
  RSS / ~2.3 s import overhead when unused), removed unused `@tanstack/charts`,
  `clsx`, and direct `tailwind-merge` dependencies, and moved build-only
  `shadcn` and `tw-animate-css` to `devDependencies`.
- **Syntax highlighter deduplication and diff worker tuning.** Stubbed unused
  `shiki` subpaths in `vite.config.ui.ts` (since Anton uses
  `preferredHighlighter: 'highlights'`), removing **456 dead chunk files** and
  **13.71 MB raw / 2.49 MB gzip** from `dist/client/assets/` (877 → 421 files,
  56.13 MB → 42.42 MB raw, 16.08 MB → 13.59 MB gzip). Kept
  `@pierre/highlights/langs` as a single combined 168 KB gz WASM rather than
  splitting into 150 requests, and tuned `DiffWorkerProvider` from
  `poolSize: 2` / `totalASTLRUCacheSize: 120` to `poolSize: 1` / `64`.
- **Replace `@ffmpeg/core.wasm` with `mediabunny` + WebCodecs.** Swapped
  `@ffmpeg/ffmpeg` and `@ffmpeg/core` for tree-shakeable `mediabunny@1.66.8`
  (MPL-2.0, zero dependencies) using native browser WebCodecs
  (`VideoDecoder`/`VideoEncoder`), keeping the 64 MiB input/output caps, 120 s
  timeout, `AbortSignal` cancellation, and graceful unsupported-browser fallback.
  Removed `ffmpeg-core-*.wasm` and shrank `dist/client/assets/` by **30.38 MB
  raw / 9.72 MB gzip** (421 → 418 files, 42.42 MB → 12.04 MB raw,
  13.59 MB → 3.87 MB gzip); the lazy `video-compatibility` chunk is 478.98 KB
  raw / 122.20 KB gzip. Home bundle budget remains **269.96 KB gzip** (270 KB
  cap).
- **Server and client runtime memory bounds.** Added LRU cache caps with
  transparent SQLite re-hydration (never evicting active or unsaved tasks) to
  `subagent-runs.ts` (24 tasks), `script-runs.ts` (24 tasks), `sessions.ts`
  model choices (64 tasks), and `agent-runner.ts` primed task state (48 idle
  tasks), wired `onSessionDeleted` cleanup across companion state maps, cleared
  pending debounce timers on forget, set `gcTime: 60_000` on heavy per-task
  TanStack Query caches (`files`, `file`, `outputs`, `scripts`, `subagents`,
  `findings`, `checkpoints`, `pulls`), and suspended hidden `Computer`/`Browser`
  panel bodies while the workspace drawer is closed.

## [2.1.0] - 2026-10-11

Browser watching, subagent visibility and the Library. Covers pull requests
#41–#44.

### Added

- **Agents panel and a live agents card in the thread.** Each task's subagent
  runs are recorded from the runtime's events — brief and label, every tool
  step with its input, model, tokens and the answer — and shown as a live card
  in the thread, one row per subagent with its kind, steps, time and tokens,
  that opens into the Agents panel: Working and Finished runs with step ticks
  and the full transcript. Steps read the same in both places. (#41)
- **Jev drives the browser.** With a decision model, the browser subagent's
  `do` step names an outcome and Jev drives the page there one round per action
  (which element, which field for each value, done or stuck), in the Browser
  panel's browser or the sandbox. A click that may buy, send, post or delete
  stops for the agent to confirm first. Each driven step records its actions,
  their probabilities and what it spent, and opens from the Agents panel. (#44)
- **A task says when it waits on you.** A reply that asks something marks the
  task as asking, with a sidebar icon, a "Your turn" cue showing the question,
  a "Needs you" filter and a notification saying what it asks; your next
  message clears it. (#42)
- **Library redesign.** Grid and list views: folders as cards with item counts,
  files as thumbnails or type badges, breadcrumbs, a Pierre tree with modified
  and size columns, and Open, Copy path, Download and Delete per item, plus
  uploads of up to 20 MB. (#42)
- **Page memory and page judging.** A page the browser subagent has seen comes
  back as unchanged or as a diff with context, and a long page comes back with
  only the parts its brief needs. (#42)
- **Sign-in walls and human checks are handed to you.** The panel says so and
  the subagent stops instead of guessing. (#42)

### Changed

- **The Kernel browser is billed only while it is used.** Anton releases its
  DevTools and Playwright connections 15 seconds after their last use, so the
  browser stands by unbilled with its pages and sign-ins (reconnecting takes
  about 0.4s); it follows the page only while the panel's live view is on
  screen, and pauses the live view in a hidden window or after five quiet
  minutes. A browser open 123s with one navigation was billed 55s, against 123s
  before. (#43)
- **Fewer tokens spent browsing.** A read-only explorer subagent reads the same
  repo snapshot as the agent before the sandbox starts, keeping wide reading
  out of its context, and the browser tool trims and remembers pages — a live
  Hacker News job fell from 92–105K tokens to 56K for the same seven steps.
  (#42)
- **Outputs save without a sandbox.** A task that never started its sandbox now
  keeps shared-browser screenshots and other outputs straight to storage,
  listed in the Library beside the machine's outputs. (#42)

### Fixed

- Going back in the agent's browsers no longer waits out a 30-second timeout on
  pages restored from the back-forward cache. (#41)

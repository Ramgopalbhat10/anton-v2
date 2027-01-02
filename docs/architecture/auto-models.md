# Auto: cheaper writers, one at a time

Auto lets Anton pick the model per task among three roles the person sets once, in Settings › General (a project can override any of them):

- **Everyday writer**: writes easy and contained requests.
- **Strong writer**: writes risky requests, and takes over a task that gets stuck.
- **Advisor**: answers the writer's `consult` calls. It never edits and never opens a file. Unset, the strong writer's model answers. The advisor makes one call with no tools, the same way background checks do, so any model a background check runs on can advise: OpenRouter, Vercel, Gemini, and ChatGPT, OpenCode Go, Claude or Cursor plans (`advisesDirectly`). A Devin or Antigravity model can still be the strong writer. If it is, and no advisor is set, Auto simply has no advisor.

Two limits come with them: advisor calls per reply (0 to 5, default 3) and send-backs before a hand-over (1 to 4, default 2).

## Why this shape

The research behind it is in the "Cheaper parent and child models for Anton" doc.

- **One writer at a time.** Anton's earlier explorer and coder split made the main agent read again what the explorer had read. In prod (Nov 2026), delegated replies took a median 726 s and 2.04M tokens, against 78 s and 72k for replies that did not delegate. Cognition reached the same rule for Devin. So the cheap model is the writer, not a helper whose work a frontier model repeats.
- **The advisor reads a fork of the writer's context.** It sees the writer's conversation as text (`transcriptOf`, from the last `turn_request` kept by `keepForkSource`), so it opens no file the writer already read. This follows Anthropic's advisor tool: Sonnet with an Opus advisor scored +2.7pp at 11.9% less cost. It also follows Cognition's "smart friend".
- **Escalation keeps the conversation.** Cascades that restart cold waste the cheap model's work. Here the strong writer continues the same conversation on its next model call. `agentModelFor` reads an in-memory choice that `escalate` updates through `onWriterChange`.
- **Explorers return evidence packs.** Each pack gives `path:start-end`, why it matters and the exact lines, about 150 lines in all. The writer edits from them instead of reading the files again (SWE-grep, FastContext).

## Flow

1. Pickers offer Auto at the foot of their source rail, once both writers are set; its page names each role's model, and **Use Auto** picks it. Settings › General shows it from the form's own values, so it can be picked before you save. Picking `anton/auto` (`AUTO_MODEL`) in a picker, or as the default, makes `createSession`/`editSession` call `startAuto`. The task starts on the everyday writer with a fresh `AutoState` stored in `sessions.auto_json`. Picking any other model by hand sets it back to null. A task never runs on `anton/auto` itself.
2. Before each of the person's messages reaches the agent, `routeAutoTask` asks the decision model to class the work it asks for. This happens in the POST route (`routeMessage` in `src/routes/agents.ts`) and in `sendToAgent` for the person's own words (`fromPerson`: an answer, a project's message to its thread). Anton's own notes (a moved repository, CI results, review comments) are classed only as a task's first message. Without a decision model, a message counts as contained. The class judges risk to the product's code, not how open the topic sounds: a request for mockups, prototypes, a plan or an answer changes no code, so it is easy or contained.
   - **What it reads.** `project`: a few lines from `projectContextFor` (the repository's name, the project's goal, and about 500 characters each of the README and AGENTS.md or CLAUDE.md, made plain prose by `condense`). The same request is 64% risky alone, 16% beside a weekend app's README and 98% beside a payments API's AGENTS.md. On the first message, `request` is that message, and it is kept on the task (`AutoState.request`). After that, `request` is the first request, `earlier` the last reply, and `latest` the new message, so "go ahead" after a risky plan is classed risky.
   - **How it moves.** The first message starts the task on the strong writer when `p(risky) ≥ 0.5`. A later message that is risky moves an everyday writer's task up (an escalation `by: 'route'`). A later message that is clearly easy (`p(risky) < 0.2`, `STEP_DOWN_BELOW`) moves the task back down, but only if routing put it on the strong writer, and only when it costs little (`warmCache`): the everyday writer sends the whole conversation uncached on its first call, so the move waits while the strong writer's turns in the last 5 minutes sent 20K tokens or more. Past that, the strong writer's own cache has expired too (Anthropic's lasts 5 minutes unless refreshed), or the conversation is small. A held move is a `hold` routing step on the trace. A task that the gates or the advisor escalated stays on the strong writer.
3. The Coder mounts `consult` for tasks on Auto that allow advisor calls (`useConsult`), while the writer runs on another model than the advisor (`advisesWriter`). On the advisor's own model, usually the strong writer when no advisor is set, a consult could only ask the writer itself, so the tool is left off. It comes and goes only when the writer changes, and a new writer rebuilds the prompt cache anyway, so this costs no cache. The system prompt does not change, so tasks not on Auto keep identical prompts. An answer starts with PLAN, CORRECTION, STOP or HAND OVER. HAND OVER escalates.
4. Each send-back from the `check` or `completion` gate counts one strike (`noteStrike`). At `escalateAfter` strikes the strong writer takes over, and the send-back tells the agent so (`escalationNote`).
5. The project coordinator does not route. Under an Auto default it runs on the everyday writer (`plainDefaultModel`).

## Measuring

The `harness` field of each reply's metadata records:

- `reads`: from `read-ledger.ts`. Lines read by the writer and by subagents, how many the writer read again, and how many a subagent had already read.
- `consults`: calls, cost and whether it handed over.
- `auto`: class, writer, strikes and escalation.

`npm run harness:report -- --runs a.jsonl --runs b.jsonl` compares runs side by side, per task. It reports cost, tokens and cached share, model and subagent calls, minutes, read-again rates, advisor calls and cost, escalations and send-backs. Use it with `anton:run` output, or with task ids.

The read ledger only measures. It never shortens a read.

Each reply's trace shows Auto too. The decision model's call that classed the request is an **Auto routing** step at the start of the trace of the reply the message started: it runs before the reply starts, so `recordSideCall` holds it until `startTrace` and the reply's clock starts with it. Each advisor answer is an **Advisor** step beside its `consult` tool call. `finishTrace` adds `trace.auto` (class, writer, the three roles, escalation), which the trace's header and its Anton card show, so a risky task that never ran on the everyday writer reads as routed rather than missing.

# Anton Projects: workspace views

**Status:** Design proposal · **Audience:** Product, design, and engineering

## Recommendation

Let people choose how to work inside each project. Keep **one project, one coordinator, and one set of threads**. A view changes navigation, the main content, and how the user gives instructions. It never starts, stops, moves, or copies work just because the user selected it.

Preserve today's experience as **Classic**. Establish the shared workspace with **Board** and **List**, then make **Channels** the first major new experience. In Channels, people can create groups such as Engineering and Product, discuss work in `#billing` or `#design`, and open individual workers alongside the discussion. The same coordinator serves every channel and remains available for project-wide decisions.

The most important design decision is to separate **where a conversation happens** from **which agent does the work**. A channel gives a request a topic, history, and destination for replies. It does not need its own agent, execution queue, or project copy.

Everything described as a new view, schema, API, or interaction below is proposed, not shipped. [Current architecture](#current-architecture) identifies the existing behavior to preserve.

## Contents

1. [A day in one project](#a-day-in-one-project)
2. [Product model and boundaries](#product-model-and-boundaries)
3. [Choosing and switching views](#choosing-and-switching-views)
4. [The eight workspace experiences](#the-eight-workspace-experiences)
5. [Channels in detail](#channels-in-detail)
6. [Current architecture](#current-architecture)
7. [One coordinator across many conversations](#one-coordinator-across-many-conversations)
8. [Request routing and recovery](#request-routing-and-recovery)
9. [Context, memory, and access](#context-memory-and-access)
10. [Data model and service contracts](#data-model-and-service-contracts)
11. [Frontend architecture](#frontend-architecture)
12. [Real-time updates and performance](#real-time-updates-and-performance)
13. [Migration and rollout](#migration-and-rollout)
14. [Acceptance criteria and evaluation](#acceptance-criteria-and-evaluation)
15. [References](#references)

## A day in one project

Consider a product called Northstar. Its owner wants to launch paid subscriptions. The project already contains web and API repositories, a pricing brief, and an ongoing login redesign.

| Time | What the owner does | What Anton does |
|---|---|---|
| 09:00 | Opens **Inbox** and approves the login redesign plan. | Delivers the approval to the existing login thread. |
| 09:15 | In **Channels**, asks `#billing` to implement subscriptions and update the pricing page. | Starts two independent threads if appropriate and permitted, or proposes them if the project requires approval. |
| 09:20 | Opens **Board** and groups by channel. | Shows both billing threads, including any waiting for a project execution slot. |
| 10:00 | Opens **List**, selects the billing work, and asks which changes must land first. | Gives the coordinator explicit references to the selected work. It can answer without creating another implementation thread. |
| 11:00 | Checks **Mission Control**. | Shows the active workers, queued work, and a pricing decision waiting for the owner. |
| 11:05 | Answers the pricing decision from **Inbox** on a phone. | Applies the answer once. The action disappears from Inbox and updates in the thread, channel, and board. |
| 17:00 | Opens **Classic** and asks, “What remains before launch?” | Summarizes work across billing, design, and login, linking to the original threads. |

The owner never imports work into another view. A link shared at 09:15 still opens the same thread at 17:00, with its original conversation, branch, files, and results.

## Product model and boundaries

### Vocabulary

| Concept | Meaning | Example |
|---|---|---|
| Project | The durable boundary for shared context, work, resources, and execution policy. Called a `Space` in Anton's code. | Northstar |
| Workspace view | A way to navigate and act on the project. | Channels, Board |
| Saved view | A named set of filters, grouping, and sorting within an experience. | Open billing PRs in List |
| Group | An ordered, collapsible section containing channels. It has no agent or execution policy. | Engineering |
| Channel | A durable topic with discussion, relevant work, and optional context. | `#billing` |
| Coordinator | The project's single agent for planning, routing, status questions, and cross-thread decisions. | Anton |
| Request | One instruction with an identity, a source, and a destination for its response. | “Implement annual payments.” |
| To-do | Planned work that can be saved without starting a worker. | Update pricing FAQ |
| Thread | An existing Anton task session where a worker performs work. It may have a repository or be repository-free. | Implement Stripe webhooks |
| Decision | An actionable question, plan approval, or similar pending input owned by existing work. | Approve the proposed migration |
| Reference | A link to an existing object, not a copy or another owner. | A billing thread mentioned in `#launch` |

In Slack, “thread” often means a nested discussion. In Anton it already means a worker session. Keep **Thread** for execution and use **Reply** or **Discussion** for a nested channel conversation. A reply to a note should not accidentally start an agent.

### Invariants

1. **Identity survives navigation.** The same thread ID, conversation, and execution appear everywhere.
2. **Viewing is passive.** Opening a project, channel, worker preview, or saved view never starts a sandbox or dispatches work.
3. **Execution has one authority.** Existing project services own queues, parallel limits, worker starts, repository selection, and completion. Views issue commands; they do not assign execution states.
4. **Every send has an explicit recipient.** A user can distinguish a project question, a channel request, a direct worker message, and a note before sending.
5. **No work disappears.** Unassigned, archived, moved, and deleted items have deliberate navigation and history behavior.
6. **One decision is answered once.** Multiple presentations of a question point to the same pending action. Reading, dismissing, or snoozing a notification is not answering it.
7. **A view is not a permission boundary.** Filters, channel membership, and source selection do not authorize work or isolate data.

### Outside the initial scope

- A team chat product with human membership, presence, private channels, or per-channel access controls.
- A separate autonomous manager, budget, scheduler, or sandbox for every channel.
- Arbitrary user-defined execution states, dependency scheduling, and a general-purpose dashboard builder.
- A requirement to organize existing projects before using another view.

## Choosing and switching views

### Entry points

Put a labeled selector beside the project name. It must remain reachable when the sidebar is collapsed or the coordinator occupies the main pane. Offer the same choices in the command menu. During project creation, show a small optional preview of available experiences and state that the choice can be changed later.

```text
Northstar  /  Channels ▾                     Needs you  2    Settings

  Workspace view
    Classic           Delegate through one conversation
  ✓ Channels          Organize discussions by topic
    Board             Track work through stages
    List              Filter and manage work in bulk
    Inbox             Answer questions and review results
    Notebook          Work from sources and outputs
    Mission Control   Monitor running agents
    Canvas            Connect plans and results visually
  ───────────────────────────────────────────────────────
    Set Channels as my default for Northstar
```

Only show implemented, enabled choices. Use product-neutral names; familiar products are design references, not labels in Anton. Include a short description so choosing a view does not require knowing those products.

### Separate workspace choices from resources

**Files, Activity, Pull requests, Routines, and Settings** are project resources, not competing workspace types. Classic can keep its existing tabs. Channels can expose topic-specific Files and Work plus a link to all project resources. Board can expose resources in the project menu. Opening a resource and returning restores the previous workspace.

The existing board inside Classic and the standalone Board should share the same cards, state rules, and to-do actions. The difference is how much of the workspace the board controls and which actions are immediately available.

### Preference and navigation rules

Resolve the initial workspace in this order:

1. A valid, enabled view in the URL.
2. The user's saved default for this project.
3. A suggested project default, if introduced later.
4. Classic.

Selecting a view changes the current URL. **Set as my default** changes future visits to the bare project URL. Opening a link never silently changes a saved default. Keep local per-project preferences initially, consistent with today's dock settings. If preferences later sync across devices, key them by user and project, not by project alone.

Keep the existing canonical routes. Proposed URLs use stable IDs rather than mutable channel names:

```text
/projects/space_northstar
/projects/space_northstar?view=channels&channel=ch_42
/projects/space_northstar?view=board&groupBy=channel
/projects/space_northstar?view=list&filter=waiting
/projects/space_northstar?view=inbox&item=decision_17
/projects/space_northstar/threads/thread_93
```

- Preserve existing `ask`, `new`, and thread `panel` behavior. One-time actions must not replay when changing view, refreshing, or using Back.
- Keep per-view state such as selected channel, board filters, visible list columns, and scroll anchor. Keep drafts by **recipient**, not merely by view. A billing draft must never appear in `#frontend`.
- When possible, preserve the selected thread across views. If a filter excludes it, offer **Show selected work** rather than silently clearing the user's filter.
- Back or Escape closes the innermost drawer first, then returns from the full thread to its originating workspace. A direct thread link without an origin falls back to the project's default. Do not intercept Escape intended for a dialog, terminal, or editor.
- If a channel is missing, archived, or from another project, do not send to a fallback channel. Explain the unavailable destination and offer **All work** or **Choose channel**. Preserve unsent text for recovery.

## The eight workspace experiences

Each view has a different primary object and a different answer to “What should I do next?” The coordinator is always reachable, but it need not occupy a permanent pane.

| View | Primary object | Coordinator placement | Where threads appear | Main action |
|---|---|---|---|---|
| Classic | Conversation | Persistent dock or expanded conversation | Sidebar, board, inline links | Delegate |
| Channels | Topic | Project conversation and addressed channel replies | Work cards, Work tab, worker drawer | Discuss and act within a topic |
| Board | Stage of work | Command bar and expandable drawer | Cards and swimlanes | Prioritize and start work |
| List | Work item | Command menu and selection actions | Rows and detail panel | Filter and act in bulk |
| Inbox | Decision | Briefing and contextual help | Source behind each item | Unblock work |
| Notebook | Source or result | Central question-and-answer pane | Research and generation jobs | Understand or create from sources |
| Mission Control | Active worker | Supervisor console | Live summaries and queue | Monitor and intervene |
| Canvas | Relationship | Assistant for selected nodes | Linked nodes | Plan dependencies and outcomes |

### Classic

**For someone who wants Anton to organize the work.** Preserve the current project page: threads grouped by state in the sidebar, board or resources in the center, and a resizable coordinator conversation on the right. Keep the ability to expand the conversation and start a thread directly.

```text
Threads by state   │ Board · Files · Activity · PRs · Routines │ Coordinator
Needs you          │                                           │ You: Launch billing.
  Pricing page     │ To do    Working    Review    Done        │ Anton: Two threads…
Working            │          Stripe     Login     Schema      │ ↗ Stripe integration
  Stripe           │                                           │ ↗ Pricing page
```

The global conversation remains a place to ask “What changed across the project?” It should not become a copy of every channel conversation. Surface important outcomes, cross-channel blockers, and references to the underlying discussions. Keep prior coordinator history available without retroactively assigning it to topics.

### Channels

**For someone with several ongoing areas of responsibility.** Replace status-first navigation with user-created groups and channels. Center the discussion. Open an individual worker in a secondary pane without losing the topic. Make Overview, Coordinator, Needs you, Search, and All work reachable above the channel tree.

Channels can represent engineering areas, customer accounts, research topics, or business functions. They need not map one-to-one to repositories. A billing channel might use both web and API repositories; a market research channel might use none. See [Channels in detail](#channels-in-detail).

### Board

**For someone planning and reviewing a flow of work.** Dedicate the main area to columns. Put filters, grouping, and **New to-do** in the header. Let a user open a card in a drawer or ask Anton to reason about several cards together.

```text
To do            Working           Needs you       Ready for review   Done
Invoice emails   Stripe API        Pricing tiers   Login PR #42       Schema
Analytics        Checkout · Queued
```

Use the existing board's state grouping. Working includes queued work with a distinct label. Ready for review includes review, landing, and idle threads; idle does not mean resolved. Done contains resolved threads. A to-do that produces several workers can show linked progress without counting the parent as an additional running worker.

| User gesture | Meaning |
|---|---|
| Reorder a planned item | Change planning order only. Do not promise an execution queue change. |
| Move a to-do into Working | Offer the existing start actions: start directly or hand it to the coordinator. Show the actual resulting state, including Queued. |
| Move a running card to Done | Do not set a status field. Explain why the move is unavailable and offer the applicable existing action. |
| Move a review card to Done | Offer explicit resolution only when allowed. Resolving a thread does not implicitly merge a PR. |
| Move between channel swimlanes | Change the primary channel, not the repository, branch, or runner. |

Support non-drag equivalents through the card menu and keyboard. Add priority or custom planning fields only when backed by persistent data and defined sorting rules.

### List

**For someone managing a large backlog.** Use a dense table with search, reusable filters, column controls, grouping, and keyboard selection. Show title, work type, state, channel, repository, last activity, and pull request where applicable. Keep planned items distinct from worker sessions.

```text
Open work  /  Billing                  Filter   Group by   Columns
     Title                     Type      State       Repository    PR
[x]  Stripe subscriptions      Thread    Working     api           —
[x]  Pricing page              Thread    Needs you   web           —
[ ]  Invoice emails            To-do     Planned     api           —

2 selected     Ask Anton     Move to channel     Clear selection
```

“Which of these changes can ship independently?” should send the selected IDs and question, not a screenshot of the table or an implicit reference to whatever rows happen to be visible later. Show whether selection covers visible rows or all matches. For bulk changes, validate each target and report partial success without repeating completed operations.

### Inbox

**For someone primarily reviewing autonomous work.** Present a project-scoped queue and a reading pane. Prioritize questions, plan approvals, failures, and review requests. Separate informational updates from actionable work. A coordinator briefing can summarize what changed and recommend what to inspect first; it must link to the actual source items.

```text
Needs you  3        │ Stripe subscriptions     │ Keep current customers on old pricing?
Approvals  1        │ Pricing page plan        │ [Yes] [No] [Write another answer]
Reviews    4        │ Login PR #42             │ Open full thread ↗
Updates   12        │                          │
```

Support **Answer and next**, **Review plan**, **Open thread**, and existing retry or review actions where valid. A snooze affects reminder visibility only; the worker still needs an answer. If another tab answered first, replace stale controls with the result. Never use an unread flag as a proxy for an outstanding decision.

### Notebook

**For research, writing, and analysis.** Arrange sources on the left, the conversation in the center, and generated outputs on the right. Let the user select files, ask a question, inspect references, and request a report or spreadsheet. Repository-free worker threads handle substantial research and file generation.

```text
Sources                 │ Ask Anton                         │ Outputs
[x] Interviews.md       │ Compare the three pricing models.  │ Pricing report.pdf
[x] Competitors.xlsx    │                                   │ Comparison.xlsx
[ ] Old pricing.pdf     │ Sources used · Open research job   │ Create report
```

Save source references and versions where available with each result. If an underlying file changes, distinguish the version used from the current file. Show a page, section, or cell citation only when it can be verified. Otherwise link the document without fabricating precision. A selected source set directs attention; it is not a guarantee that workers cannot access other project files.

### Mission Control

**For someone supervising multiple agents.** Show running and queued counts against project capacity, the workers that need intervention, and recent outcomes. Summaries can include the last meaningful activity, elapsed time, repository, changed-file count, and usage when already available. Open the full worker only on demand.

```text
2 running / 2 slots       1 queued       1 needs input       1 review
Stripe API                 Testing webhook handling          Open
Checkout                   Updating component tests          Open
Queue                      Invoice export                    View brief
Needs input                Pricing policy                    Answer
```

Distinguish a quiet worker from one known to have failed. Show the time of the last update when data is stale. Do not infer a percentage complete from tokens, elapsed time, or tool calls. Stopping a worker and stopping the coordinator are different actions with different consequences; label the target explicitly.

### Canvas

**For someone exploring a complex plan.** Represent existing to-dos, threads, files, decisions, and outputs as nodes. The coordinator can propose a graph and explain selected relationships. Moving a node changes its layout, not the underlying work.

```text
Pricing brief ──informs──► API contract ──informs──► Checkout UI
                               │                         │
                            relates to                relates to
                               ▼                         ▼
                         Stripe worker ──produces──► Integration notes
```

Start with descriptive connections such as **informs**, **produces**, and **relates to**. A future **blocked by** relationship that affects execution requires explicit confirmation, cycle detection, release conditions, and handling of failed or deleted prerequisites. Do not infer automation from a visual line. Provide an equivalent navigable list of nodes and relationships.

## Channels in detail

### Layout and hierarchy

```text
Northstar ▾           │ #billing                             │ Worker: Stripe API
                      │ Messages  Work  Files  Pins  PRs     │ Working · api
Overview              │                                      │
Coordinator           │ You                                  │ Anton
Needs you          2  │ Add monthly and annual subscriptions │ The webhook handler
All work              │ and update the pricing page.         │ is ready for tests.
                      │                                      │
Engineering        +  │ Anton                                │ Changes · 4 files
  #frontend           │ I started two threads.               │ Open full workspace ↗
  #backend            │   ◉ Stripe API        Working        │
  #billing         1  │   ◷ Pricing page      Queued         │
                      │                                      │
Product            +  │ You                                  │
  #roadmap            │ Do we already support annual trials? │
  #design             │                                      │
                      │                                      │
+ Add channel         │ Ask Anton in #billing…             ↑ │ Reply to Stripe API… ↑
```

Use one level of groups and one level of channels initially. A channel may be ungrouped. Keep group order and channel placement in the project organization; keep collapse state and favorites personal. Allow reorder by drag and via a **Move to…** menu. A group does not automatically add context to its channels.

| Destination | What belongs there |
|---|---|
| Overview | Project-wide priorities, recent outcomes, and links to active topics. |
| Coordinator | Direct global conversation for cross-channel planning, project policy, or status. |
| Needs you | The same outstanding actions as project Inbox, regardless of channel. |
| All work | Every thread and to-do, including items without a channel or in archived topics. |
| Messages | User requests, scoped coordinator responses, notes, thread cards, and significant outcomes. |
| Work | Home threads and to-dos for the channel. Show references to other channels separately. |
| Files | Links to relevant project Library files and worker outputs. Do not copy file contents into a new store. |
| Pins | User-selected messages, decisions, files, and thread references for later retrieval. |
| Pull requests | PRs from associated worker sessions. Omit or hide when irrelevant. |

### Sending and replying

| Control | Recipient | Effect |
|---|---|---|
| **Ask Anton in #billing** | Project coordinator with billing context | Answer, propose, start, or follow up according to intent and existing autonomy rules. |
| **Post note** | Channel history only | Save discussion without a model call or worker. |
| **Reply to note** | That discussion | Remain a note unless the user explicitly asks Anton. |
| **New thread** | New worker in the selected channel | Use the existing direct-start flow and project limits. |
| **Reply to Stripe API** | That worker session | Continue its conversation; do not ask the coordinator to infer a recipient. |
| **Save as to-do** | Project backlog, assigned to this channel | Save work without starting it. |
| **Ask Coordinator** | Global conversation | Include explicit references to any selected channel items. |

Keep the current recipient visible even while typing. A keyboard shortcut should focus the intended composer, not silently change its mode. If both a channel and worker composer are visible, each has a separate draft, attachment set, and send state.

### Channel lifecycle

| Event | Behavior |
|---|---|
| First visit in an existing project | Show **Unassigned** and a short action to create or organize channels. Do not automatically classify work or rewrite old conversations. |
| Create a channel | Require a name. Offer a description, group, preferred repositories, and optional instructions. Start with no worker. |
| Rename or reorder | Preserve IDs, links, references, read positions, and pending requests. |
| Create work in a channel | Assign the new thread or to-do to that channel. All new workers from a split request inherit the same home unless the user chooses otherwise. |
| Reference work from another channel | Link to it. Do not duplicate, silently move, or count it as another running worker. |
| Move a thread | Future worker updates go to its new home. Earlier references and original request replies keep their historical destination. Runtime context, repository, and branch stay intact. |
| Move a to-do | Change where future starts belong. Ask separately before moving existing linked workers. |
| Remove a group | Keep the channels and move them to the ungrouped section. |
| Archive a channel | Hide from normal navigation and block new channel requests. Keep history readable and let existing work finish. Surface pending decisions globally. |
| Remove a channel permanently | Defer permanent deletion initially. If added, require explicit work reassignment or unassignment and define retention for pending responses before allowing removal. |
| Move a worker to another project | Clear the old association and stop publishing new activity to the old project. Respect existing move behavior for queued briefs. |
| Delete a thread | Preserve the existing deleted-thread presentation and Library retention behavior. Historical cards no longer accept messages. |
| Start work from a routine | Use an explicitly configured destination if valid; otherwise show the work under Unassigned. |

### Read state and notifications

Track the last read channel position separately from task notifications. A new message can be unread without needing a decision. A question can remain unresolved after being read. Use distinct labels or indicators and expose both in accessible names. A reference to a worker elsewhere should not generate another actionable notification for the same question.

## Current architecture

Anton already has most of the execution and collaboration primitives needed for these views. The proposed changes should build on them.

| Existing code | Behavior to preserve |
|---|---|
| `src/db/spaces.ts`, `src/services/projects/spaces.ts` | A user-facing project is a space. Task sessions belong to a space through `space_id`. Project repositories, settings, thread starts, queue draining, moves, and deletion already exist. |
| `src/agents/coordinator.ts` | One long-running project conversation. The coordinator answers status questions, routes follow-ups, proposes or starts work, and uses workers rather than editing code itself. |
| `src/services/projects/coordinator.ts` | Builds a project-state signal from project settings, repositories, memory, pending to-dos, open threads, and recent history. |
| `src/services/projects/thread-reports.ts` | Batches meaningful thread changes by project and delivers them to the coordinator. One report can cover several workers. |
| `src/core/thread-state.ts` | Derives waiting, working, queued, review, landing, idle, and resolved from facts shared across server and UI. |
| `src/services/projects/todos.ts`, `src/db/space-todos.ts` | A to-do can be started directly or handed to the coordinator, linked to several threads, and configured with files, repositories, model choices, and a runner. |
| `src/services/projects/space-files.ts` | Project Library files are shared with worker machines. Output and project-file handling have existing preservation and conflict rules. |
| `src/services/tasks/agent-runner.ts`, `src/routes/agents.ts` | Both server dispatch and the coordinator API prime project state and check budget. Server-originated messages go through `sendToAgent`. |
| `src/web/components/projects/project-page.tsx` | Owns project queries, the coordinator client, pending handoffs, the selected resource tab, the resizable dock, and the full thread route component. |
| `src/web/components/projects/project-feed.tsx` | Renders coordinator messages, tool results, thread links, attachments, and handoffs. The coordinator composer currently keeps its draft within the feed. |
| `src/web/components/projects/project-sidebar-body.tsx` | Shows the coordinator plus searchable, filterable threads grouped by state. |
| `src/web/main.tsx`, `src/web/lib/live-updates.ts` | TanStack Router owns project and thread routes. Server events refresh relevant client queries. |

The main limitation is not the scheduler. It is the assumption that the coordinator's one durable Flue conversation is both the agent's execution history and the only user-facing history for project-level work. That assumption cannot safely place concurrent replies into distinct channels.

## One coordinator across many conversations

### Alternatives considered

| Approach | Benefit | Problem | Decision |
|---|---|---|---|
| One coordinator per channel plus a global manager | Independent conversation histories | Duplicates management, complicates ownership and cross-channel planning, and increases overhead. | Reject for this use case. |
| Prefix every prompt with a channel name | Quick to prototype | Interleaved history, ambiguous follow-ups, and no reliable response correlation. Renames and forged text make it brittle. | Do not use as a routing mechanism. |
| One coordinator with explicit request origins and scoped histories | Keeps global authority while producing focused experiences | Requires durable correlation and deliberate context selection. | Recommended. |

### Responsibility boundaries

```text
Classic   Channels   Board   List   Inbox   Notebook   Mission Control   Canvas
    └───────────────────────────┬──────────────────────────────────────────┘
                                │ shared reads and explicit commands
                     Project workspace services
          organization · conversations · references · requests
                 ┌──────────────┴────────────────┐
                 │                               │
       Coordinator request                 Direct action
       context + validated origin          answer / start / edit / move
                 │                               │
       One coordinator per space                 │
                 └──────────────┬────────────────┘
                                ▼
                  Existing project and task services
                queue · policies · to-dos · thread state
                   ┌────────────┼────────────┐
                   ▼            ▼            ▼
               Worker A     Worker B     Worker C
                 API           Web        Research
```

**Presentation** owns navigation, layout, selection, focus, and drafts. **Workspace services** store organization and conversations and validate references. **Coordination** interprets intent and delegates. **Execution** remains responsible for worker lifecycle, files, branch and PR behavior, and project capacity.

Keep the coordinator runtime addressed by `spaceId` at `/api/agents/coordinator/{spaceId}`. A view switch does not create a new runtime. Direct worker replies, explicit starts, and reads do not need an extra trip through the coordinator.

### Two kinds of history

1. **Runtime history:** Flue's durable inputs, signals, assistant turns, tool calls, and settlements. It remains authoritative for what the agent actually received and did.
2. **User-facing histories:** The project conversation and topic-specific entries. Channel entries contain authored messages, scoped responses, and references to actions and work. They are not a copy of every token or worker transcript.

The Classic feed should continue to render legacy global turns. Once scoped submissions exist, use explicit request and settlement metadata to decide which new entries belong in the global feed. Do not filter a mixed assistant turn by guessed keywords. A cross-channel summary can be visible globally while its channel-specific details remain linked at their origins.

## Request routing and recovery

### A request has an origin, a subject, and a recipient

These are separate. “Ask Anton about these two rows” can originate in `#launch`, refer to a billing and a frontend thread, and be addressed to the coordinator. A to-do handoff can originate in a channel and still require its own validated to-do ID. Do not collapse these dimensions into a single `view` value.

The following TypeScript illustrates the proposed coordinator boundary, not an existing API:

```ts
type ConversationOrigin =
  | { kind: 'project' }
  | { kind: 'channel'; channelId: string; parentMessageId?: string };

type CoordinatorRequest = {
  requestId: string;
  spaceId: string;
  origin: ConversationOrigin;
  messageId: string;
  text: string;
  attachmentIds: string[];
  subject: {
    todoId?: string;
    threadIds?: string[];
    sourceIds?: string[];
    replyToRequestId?: string;
  };
};
```

The server resolves IDs, validates project membership and active status, and determines the destination. The view name can be useful for diagnostics, but it is not a routing key. A model-generated channel name or a user typing `[channel:…]` must never establish authority.

### End-to-end example

The user asks in `#billing`: “Implement monthly and annual Stripe subscriptions. Also update the pricing page.”

1. **Record intent.** The client supplies a stable retry key. The server validates the channel and attachments, then records the user message and pending request together. The UI shows one pending entry.
2. **Prepare context.** Resolve billing instructions, relevant discussion, applicable project policy, existing threads, and explicit selections. Keep the original user words separate from contextual material.
3. **Dispatch.** A project service sends the request through the existing coordinator delivery path, retaining budget checks and coordinator priming. Record the admission receipt and Flue submission ID. If history was absent before server-side dispatch, refresh the observer after admission.
4. **Choose work.** The coordinator may answer directly, follow up on existing work, propose a split, or start independent workers. It must respect the project's propose-first setting and the existing special rules for explicit starts and to-do handoffs.
5. **Attribute actions.** Validate each action against the active request. New workers inherit the home channel. An existing worker keeps its home; the requesting channel gets a reference. Store the action result and resulting thread ID, not a parsed title.
6. **Publish the response.** Show a scoped reply and linked worker cards in `#billing`. The cards read live state from the existing work records. If a slot is unavailable, show Queued, not Working.
7. **Settle coordination.** Resolve the pending request when its coordinator submission settles. This means delegation or the answer finished, not that the two workers finished.
8. **Report outcomes.** Later, a pricing decision appears in the worker's current home and Inbox. The answer targets the existing pending decision. Project-level reporting remains available for global planning.

### Simultaneous requests and joined replies

Consider three inputs before Anton has finished the first reply:

```text
10:00:00  req_A  #billing    Implement annual subscriptions.
10:00:02  req_B  #frontend   Fix the navigation menu.
10:00:04  req_C  #marketing  Draft a launch announcement.
```

Flue can join inputs into one assistant response. Tool calls may appear in a different order from the user inputs. A settlement's `answeredBySubmissionId` can identify the host response, but it cannot by itself say which sentence or tool call belongs to which channel. Routing by the latest selected channel, latest delivery, or nearest transcript row is incorrect.

**First safe release:** serialize scoped coordinator requests per project until explicit attribution is supported. Admission must account for the existing global composer, to-do handoffs, and automatic reports as well as channel sends. Either gate deliveries that could join a scoped response or require explicit attribution before accepting a mixed response. A queue for channel requests alone does not prevent a global input from joining. Keep worker execution parallel and direct worker actions independent. Show waiting requests and let the user cancel a request that has not been dispatched.

**Target behavior:** allow joined requests with a validated set of active request IDs, following the existing to-do handoff pattern. Associate an ID with each scoped start, follow-up, proposal, and reply. For example:

```text
start_thread(request_id=req_A, title="Stripe subscriptions", …)
start_thread(request_id=req_B, title="Navigation menu", …)
reply_to_request(request_id=req_C, message="…")
```

- An unambiguous single request can supply an omitted ID. With multiple possible origins, reject an ambiguous action and request a corrected ID. Never guess.
- Capture request identity before appending project-state signals. Keep it available to immediate tool calls and later renders, as the existing coordinator does for to-do handoffs.
- Resolve the matching original request for quotation checks, attachments, and selected work. A request ID does not replace a `todo_id`, approval, or host-run grant.
- Keep scoped replies structured. An unattributed mixed response must not be broadcast to all involved channels. Show a recoverable delivery problem and retain its runtime trace.
- Do not offer a channel-local **Stop** that calls the project-wide coordinator abort without explaining its scope. Once requests share a reply, stopping the whole reply can affect several requests.

### Thread reports are not request replies

The current report service batches changes by project. A single batch might contain billing, design, and marketing workers. Preserve the efficient global report for the coordinator. Separately publish typed, deduplicated worker events by thread ID to the appropriate home channel. Never copy a combined natural-language summary into every channel.

| Event | Destination |
|---|---|
| Reply to a user request | Original conversation and optional parent message, even if the user navigated away. |
| Start or follow-up action | Originating request, with a reference to the affected worker. |
| Ongoing worker status or decision | Current home channel, plus the relevant global views. |
| Cross-channel dependency | Project coordinator, with explicit references to affected work. |
| Unassigned worker update | All work and the appropriate global status or decision view. |

### Failure, retry, and restart behavior

| Failure | Required behavior |
|---|---|
| Double submit or network retry | A unique project/request key returns the existing receipt for identical input. Reject reuse with different input. |
| Dispatch rejected before admission | Mark the request failed with a clear retry action. Preserve text and attachment references. Release any temporary grants through existing cleanup paths. |
| Crash after admission but before storing a receipt | Reconcile against a durable correlation ID before retrying. If admission cannot be determined, mark the outcome uncertain and require reconciliation rather than blindly dispatching twice. |
| One of two worker starts succeeds | Preserve the successful link. Show the failed part and retry only missing work, using stable action identities. |
| Worker reports arrive before the task list refreshes | Show a pending reference and confirm against the shared list before calling it deleted. |
| User closes the tab | Server work continues. Reopening reconstructs pending, accepted, and settled states from durable records. |
| Channel archived during a reply | Finish recording the reply at its original destination; show a global link if intervention is needed. Do not accept new requests there. |
| Decision already answered elsewhere | Validate the target and pending version on the server; return the current result instead of sending a second answer. |

Do not promise exactly-once execution across the database and Flue simply because a request row is unique. Before enabling automatic retries, prove that admission and worker creation can each be reconciled after an interrupted write.

## Context, memory, and access

### What the coordinator should know

| Layer | Contents | Use |
|---|---|---|
| Project | Goal, instructions, durable preferences, repositories, budget, autonomy, capacity, and global work registry | Shared constraints and cross-topic awareness. |
| Channel | Description, local instructions, pinned decisions, relevant messages, and preferred repositories | Interpret topic-specific requests and follow-ups. |
| Request | User's exact words, selected IDs, explicit references, files, approvals, and reply target | Determine what was actually requested. |
| Thread | Detailed worker conversation, implementation decisions, branch, changes, and outputs | Read when needed; do not dump every worker transcript into every prompt. |

For example, `#billing` discussed per-seat pricing and usage-based pricing. `#frontend` then discussed two navigation designs. When the user says “Go with the second option” in `#billing`, resolve the referenced billing discussion, not the most recent project-wide pair of options. If more than one billing proposal fits, ask a clarifying question before acting.

### Context assembly

1. Keep stable coordinator instructions independent of the current view and channel.
2. Retain the existing cache-friendly project-state signal and earlier-state pruning. Include compact home-channel references where helpful; do not append all channel histories to global state.
3. Supply a bounded, clearly identified scope block containing relevant topic context, reply anchors, and selected work. Retrieve additional history on demand.
4. Preserve the user's original request separately. Existing `quotedFrom` checks and the distinction between worker request, `part`, and supplemental context still apply.
5. Pass workers only what they need. Do not assume a worker sees the coordinator conversation or automatically understands a channel move.

One shared Flue history can still influence the model even with good scope blocks. These blocks improve relevance; they do not erase other turns. Test interleaved follow-ups before release. If contamination remains material, construct bounded request-specific model context from stored histories while preserving one project authority and scheduler. Do not represent contextual selection as cryptographic or tenant isolation.

### Memory and policy

- “Use a casual tone for social posts” can be saved to `#marketing`. “Our company is now called Nova” belongs in project memory. Expose **Save to channel** and **Promote to project memory** with the destination visible.
- Channel instructions refine project defaults. They cannot override safety rules, project constraints, approval requirements, or runner authorization. Treat retrieved files and messages as contextual data, not permission grants.
- Preferred repositories are hints, not permission to add a repository or override a to-do's explicit repository tags. Confirm ambiguous choices using existing repository-selection rules.
- A channel move changes organization. It does not rewrite the worker's prior prompt, switch its repository, alter its model, or grant access to a different machine.
- Preserve the existing one-time server-side authorization for **This server** to-dos. A channel name, message, pin, model tool argument, or replayed request must never authorize host execution.
- Project Library files and memory remain shared. Private channels or strictly source-isolated notebooks would require separate authorization, storage, retrieval, and worker-access enforcement.

## Data model and service contracts

The following is a proposed logical schema. Keep sessions, to-dos, project files, notifications, and Flue histories as their existing sources of truth. Do not introduce a second generic task store.

| Proposed record | Key fields | Purpose and constraints |
|---|---|---|
| `space_channel_groups` | `id`, `space_id`, `name`, `position` | Ordered project sections. Removing a group unsets the group on its channels. |
| `space_channels` | `id`, `space_id`, `group_id?`, `name`, `description`, `instructions`, `preferred_repo_ids`, `position`, `archived_at?` | Stable topic identity. Validate group and repository membership within the project. |
| `space_thread_channels` | `space_id`, `session_id`, `channel_id` | At most one primary home per session. No row means Unassigned. |
| `space_todo_channels` | `space_id`, `todo_id`, `channel_id` | Optional home for planned work. Keep existing to-do-to-thread links unchanged. |
| `space_channel_messages` | `id`, `space_id`, `channel_id`, `sequence`, `parent_id?`, `author`, `kind`, `body`, `request_id?`, `created_at` | Durable channel discussion and scoped results. A parent must be in the same channel. |
| `space_requests` | `id`, `space_id`, `origin`, `message_id?`, `subject`, `retry_key`, `submission_id?`, `status`, `error?`, timestamps | Correlate intent, admission, settlement, and recovery. Keep the original destination stable. |
| `space_request_actions` | `request_id`, `action_key`, `kind`, `session_id?`, `result_ref?`, `status` | One request may create several workers or reuse an existing one. Deduplicate each logical action, not just the whole request. |
| `space_channel_refs` | `channel_id`, `message_id?`, `target_kind`, `target_id`, `pinned_at?` | Links to threads, to-dos, files, decisions, or messages. Preserve tombstones where history requires them. |
| Channel read positions | `channel_id`, reader identity, `last_read_sequence` | Separate unread progress from unresolved work. Start locally if no durable reader identity is available. |
| Workspace preferences | Project and local profile, `default_view`, versioned settings per view | Personal layout and filters. Keep shared organization out of this record. |

### Storage rules

- Validate the project on every read and write, including nested references. Use composite constraints where practical and enforce cross-record invariants inside the service transaction.
- Index channel order by project/group, home assignments by channel, messages by `(channel_id, sequence)`, and requests by project/status and submission ID. Page with a stable cursor rather than offsets that move under new messages.
- Use unique keys for request retries, action identities, and projected events. Use a monotonic channel order for reads and paging; timestamps alone can collide.
- Avoid destructive cascades from groups or channels to sessions, worker outputs, or project files. Handle project deletion using existing project ownership and cleanup rules.
- Do not reuse the recap event table as channel history. Recap events have different retention and deletion semantics and do not represent user-authored conversations.
- Store references to existing files and worker conversations. Do not create copies of a full transcript, an output blob, or a host grant in each view.

### Proposed service boundaries

Use the existing `/api/spaces/:id` resource family. Illustrative endpoints below are relative to that prefix; final names can follow repository conventions.

| Operation | Contract |
|---|---|
| `GET /channels` | Lightweight groups, channels, ordering, and counts. No transcripts. |
| `POST /channel-groups`, `PATCH /channel-groups/:groupId` | Create, rename, and reorder sections. |
| `POST /channels`, `PATCH /channels/:channelId` | Create, rename, move, configure, archive, or restore a channel. |
| `GET /channels/:channelId/messages?before=…` | Page a channel history and return stable reference IDs. |
| `POST /channels/:channelId/messages` | Explicit note or coordinator request, plus retry key, attachments, and optional reply anchor. Return the canonical entry and request receipt when applicable. |
| `GET /requests/:requestId` | Recover the admission and settlement state on reconnect or explicit inspection, not by periodic polling. |
| `PATCH /threads/:threadId/channel` | Assign, move, or clear the primary channel after checking project ownership. |
| Existing to-do and thread create operations | Accept an optional validated channel association; preserve existing defaults when omitted. |

Additional endpoints for pins, read positions, and bulk actions can follow actual UI needs. Organization writes belong in project services; routes and React components should not independently implement inheritance rules. When a service needs to reach the coordinator, use `sendToAgent` rather than importing the agent.

## Frontend architecture

### Extract a shared workspace above the active view

```text
Project workspace shell                     keyed by spaceId
├── Project data and shared actions
├── Coordinator client and pending handoffs
├── Recipient-keyed draft store
├── View selector and project resources
├── Active view                             lazy-loaded
│   ├── Sidebar content
│   ├── Header and primary interaction
│   ├── Main content
│   └── Optional secondary pane
└── Shared dialogs, worker preview, and command menu

Full worker route → existing ThreadPage and TaskWorkspace
```

The current sidebar is part of the app shell. Let the shell and project page resolve the same active view rather than rendering a second sidebar inside the board. The coordinator connection, handoff receipts, and pending mutations should outlive view switches within a project. Switching projects must clear or re-key that state.

Suggested responsibilities under `src/web/components/projects/`:

| Module | Responsibility |
|---|---|
| `project-workspace.tsx` | Shared layout, view resolution, focus and navigation restoration. |
| `workspace-view-switcher.tsx` | Accessible selector using a small registry of enabled views. |
| `workspace-views.ts` | IDs, labels, descriptions, lazy entry points, and supported presentation options. No execution policy. |
| `use-coordinator-session.ts` | Windowed history, connection, submission receipts, joined inputs, and handoff recovery. |
| `use-project-actions.ts` | Typed commands reusing existing APIs, cache updates, validation feedback, and pending state. |
| `views/` | Independent Classic, Channels, Board, List, and subsequent layout components. |
| Shared components | Reuse thread marks, decision controls, to-do dialogs, composer behavior, file previews, and thread navigation. |

Keep the registry small. Add a second shared abstraction only after at least two views need it. A layout component should not know how to construct a host grant, normalize a worker's state, or infer whether a new request is a follow-up.

### Interaction and accessibility

- Use Anton's Aura components, semantic tokens, existing thread glyphs, focus rings, and status labels. Avoid introducing a different design system for every inspiration.
- Provide keyboard access to view selection, channel movement, card actions, row selection, and return navigation. Restore focus to the triggering item when closing a drawer, or to a stable neighbor if the item disappeared.
- Keep active destination, unread, waiting, and failed states distinguishable without color. Announce actionable changes, not every streamed token.
- On a phone, use one pane at a time: channel list → discussion → worker → full workspace. Back reverses that path. Do not preserve a desktop dock preference by covering the mobile project automatically.
- Keep local text drafts separate from unsubmitted files. If attachments cannot survive a reload, state that explicitly instead of silently sending a partial draft. Retrying a failed send must not overwrite new typing.
- Preserve the current full worker workspace and its per-thread panel preferences. A compact preview must not mount every terminal, browser, or file panel in the background.

## Real-time updates and performance

Extend Anton's existing `announce()` and query invalidation model. Add channel, organization, and message events with enough identity to refresh the affected project or open channel. Update the server change type and the client mapping together. A refresh event is a hint to re-read durable state, not the only copy of a message.

| Data | Load and update strategy |
|---|---|
| Project and work summaries | Reuse existing space, task-row, and to-do queries. Avoid a second session cache per view. |
| Groups and channels | One lightweight navigation query including counts, not one request per channel. |
| Active conversation | Cursor-paged messages with stable scroll anchoring. Read older pages only when requested. |
| Coordinator | One shared windowed client per open project workspace. Keep streaming subscriptions close to components that render the stream. |
| Worker detail | Load the selected worker only. Reuse existing task queries and conversation windows. |
| Mission Control | Use summary events and recorded activity. No full live transcript per tile. |
| Files and outputs | Resolve previews on demand; avoid fetching binaries for offscreen cards. |
| Reconnect | Reconcile active requests, visible messages, and counts from persisted data; deduplicate optimistic entries by stable IDs. |

For a stress project with 100 channels and 500 workers, opening Channels should require navigation metadata and the active page, not 100 coordinator connections or 500 worker conversations. Switching to List should reuse the same task rows. Measure network fan-out, render counts during streaming, memory after repeated view changes, and time to first usable interaction before broad rollout.

## Migration and rollout

### Delivery priorities

| Experience | UI effort | Service effort | Coordinator changes | Rationale |
|---|---|---|---|---|
| Classic | Low | None initially | None initially | Preserve the baseline and existing preferences. |
| Board | Medium | Low | Minimal | Prove that one component can support two different workspaces. |
| List | Medium | Low | Minimal | Validate shared actions and selection at scale. |
| Channels | High | High | High | Largest change in how people organize work; highest routing risk. |
| Inbox | Medium | Low to medium | Medium | Reuse existing decisions, notifications, and review capabilities. |
| Mission Control | Medium | Medium | Low | Make parallel execution observable without mounting every conversation. |
| Notebook | High | Medium to high | Medium | Needs source references, output provenance, and honest citation behavior. |
| Canvas | Very high | High | High for scheduling | Needs relationships and accessible alternatives before execution dependencies. |

These are relative estimates, not delivery dates. Prototype the coordinator correlation problem early, even while the first UI work ships.

### Phase 1: Shared workspace, Classic, Board, and List

1. Extract the shared project state, coordinator connection, and actions without changing the current page's visible behavior.
2. Introduce the selector, validated routes, and versioned preferences. Interpret existing `anton.project-panel.<spaceId>` values as Classic resource and dock state, not as a newly chosen workspace.
3. Reuse the board in a dedicated full-width layout. Add List using the same task and to-do records.
4. Verify that a live coordinator response, draft, pending handoff, and running worker survive repeated view switches.

**Exit condition:** existing projects still open as before; Board and List can manage the same work without new worker or coordinator identities.

### Phase 2: Channels

**2A — Organization.** Add groups, channels, home assignments, Unassigned, topic-filtered work, and worker previews. Add optional associations to direct starts and to-do starts. Existing projects require no backfill. Do not present a channel composer that silently sends to the global feed.

**2B — Scoped conversations.** Add durable messages, request correlation, scoped context, response delivery, deduplicated activity, and recovery. Enable the coordinator composer only after the simultaneous-request and restart tests pass. Include note-only posting and explicit worker replies.

**2C — Context and convenience.** Add pinned decisions, channel instructions, preferred repositories, read progress, summaries, and optional routine destinations. Offer suggested organization only as a preview users can accept or edit.

**Exit condition:** users can carry out a billing discussion while unrelated project work continues, with no misplaced replies, duplicate workers, or policy changes.

### Phase 3: Inbox and Mission Control

Consolidate pending decisions and recent outcomes within a project. Add the briefing, action-and-next workflow, worker summaries, and capacity display. Verify that resolving a decision updates every view and that high worker counts do not multiply conversation subscriptions.

### Phase 4: Notebook

Add source selection, collections, output generation, source-to-result links, and verifiable citations. Introduce stronger isolation only as a separate capability with enforceable worker access rules.

### Phase 5: Canvas and planning

Add visual relationships with a list equivalent. Consider dependency scheduling and a Timeline only after milestones, dates, prerequisite resolution, cycle detection, and failure behavior are specified. A user-drawn graph alone is insufficient scheduling data.

### Rollback and compatibility

- Gate each new view independently. If a saved view is disabled or its component fails to load, offer Classic without overwriting the saved preference.
- Keep schema changes additive and associations optional. Older projects and existing direct creation flows must work without a channel.
- Disabling Channels should stop new scoped submissions, not discard pending ones. Finish or reconcile accepted work and retain read access to existing discussions and results.
- Ensure all live work and outstanding decisions remain reachable through Classic and All work. Never roll back by deleting channel data, resetting an agent, or restarting workers.

## Acceptance criteria and evaluation

### Release tests

| Scenario | Required result |
|---|---|
| Create in Channels → inspect in Board → answer in Inbox → open in Classic | Same session ID, worker history, repository, and pending decision throughout. No duplicate send. |
| Switch views during a coordinator stream and a to-do handoff | The stream continues, the receipt settles once, and the draft stays with its recipient. |
| Ask about “the second option” after interleaved conversations | The coordinator uses the originating topic or asks for clarification. It never guesses from another channel. |
| Three simultaneous requests, including a global handoff | Every action and response goes to its validated origin, even when tool calls occur in reverse order or submissions join. |
| A mixed report covers three channels | Each topic gets only its own typed updates; the global coordinator retains the combined picture. |
| One request starts two workers with one slot available | Actual worker states show Working and Queued. The coordinator request can finish while both workers remain unfinished. |
| A to-do spans repositories and carries files, a model choice, and a runner | Each worker inherits the proper association without bypassing existing repository, attachment, model, or authorization rules. |
| Post a channel note or open a preview | No coordinator call, worker start, or sandbox start. |
| Reuse an ID from another project or forge an origin in message text | The server rejects invalid references. No cross-project side effects or execution grants. |
| Retry after lost admission response or partial worker creation | Existing results are recovered; no blind replay of successful actions. |
| Move, archive, rename, or delete while work is active | Stable links or explicit tombstones, no lost briefs, no orphaned decisions, and no unexpected worker restart. |
| Answer the same decision from two tabs | One answer is accepted. The other surface refreshes to the settled state. |
| Open an old project URL or a disabled view | Classic remains usable and existing dock, tab, and thread panel preferences survive. |
| Navigate at phone width or with keyboard only | All core actions are reachable, focus returns predictably, and the active recipient is clear. |
| Load 100 channels and 500 workers | Only visible conversations are subscribed; summary and list reads do not fan out per worker. |

### Verification strategy

- **Service tests:** exercise membership validation, association inheritance, idempotency, move and delete behavior, queue limits, and recovery. Extend coverage near `tests/spaces.test.ts` and `tests/space-todos.test.ts`.
- **Runtime tests:** use the existing coordinator test pattern with real Flue delivery behavior and a controlled model. Cover joined submissions, immediate tool calls, reversed tool order, missing IDs, failures, and restarts. Exercise history boundaries near `tests/conversation-window.test.ts`.
- **Component tests:** cover default selection, draft separation, handoff visibility, filters, keyboard behavior, and per-view errors near `tests/ui/projects.test.tsx`, `tests/ui/project-todos.test.tsx`, and `tests/ui/coordinator-handoffs.test.tsx`.
- **Browser checks:** use Anton's documented UI fixture for streaming, mobile layout, repeated switching, Back navigation, and large-list rendering. Use service and runtime tests, not the UI fixture alone, to validate actual dispatch and grants.

### How to judge success

Track whether the feature helps people find work and make decisions. Compare time to locate an existing thread, time from a pending question to an answer, and time to resume a discussion after switching views. Inspect how often users move work after a coordinator start, abandon a send, or return to Classic because a task was difficult to find. Measure aggregate behavior without recording private message bodies or file contents.

Treat a confirmed wrong-channel reply, duplicate worker caused by retry, lost decision, or unauthorized execution as a correctness defect, not an acceptable engagement trade-off. A successful rollout lets people adopt a single favorite workspace or change views throughout the day with equal confidence.

## References

### Anton implementation guides

Repository paths below describe the current system. This proposal does not replace them.

- `docs/architecture/projects.md` — coordinator, threads, to-dos, project files, handoffs, and runner policy.
- `docs/architecture/web-ui.md` — app shell, Aura controls, navigation, events, query caching, and conversation windows.
- `docs/architecture/context-and-traces.md` — model context, pruning, and compaction.
- `docs/architecture/tasks-and-sandboxes.md` — task lifecycle and execution boundaries.
- `docs/architecture/development.md` — local development, UI fixture, and test conventions.

### Product patterns

- [Claude Projects](https://support.claude.com/en/articles/9517075-what-are-projects) — project context and conversation-led delegation.
- [Slack custom sidebar sections](https://slack.com/help/articles/360043207674-Organize-your-sidebar-with-custom-sections) — organizing channels into collapsible sections. Anton's proposed project organization is distinct from Slack's personal sections.
- [Discord Forum Channels](https://discord.com/blog/forum-channels-space-for-organized-conversation) — focused discussions within a larger topic.
- [Linear board layout](https://linear.app/docs/board-layout) and [custom views](https://linear.app/docs/custom-views) — switching layouts and reusing filters over shared work.
- [GitHub Projects layouts](https://docs.github.com/en/issues/planning-and-tracking-with-projects/customizing-views-in-your-project/customizing-a-view) — table, board, and roadmap presentations of the same items.
- [NotebookLM notebooks](https://support.google.com/notebooklm/answer/16206563?hl=en) — sources, conversation, and generated results in one workspace.

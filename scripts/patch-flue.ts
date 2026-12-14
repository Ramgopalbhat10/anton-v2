import { readdir, readFile, writeFile } from 'node:fs/promises';

/**
 * Fixes Flue runtime bugs Anton runs into. Run after every install
 * (`postinstall`). Through @flue/runtime 2.3.0; drop each once Flue fixes it.
 *
 * Skills on a sandbox started mid-reply. Before a task has a sandbox, Anton
 * mounts the repo's `.agents/skills` itself (read from the snapshot); with
 * one, Flue finds them in the clone. When `start_workspace` brings the
 * sandbox up mid-reply, Flue checks the skills it finds there against the
 * skills of the reply's FIRST render, the read-only one, instead of the
 * current render's, and throws "Skill name … appears in both agent
 * definition and workspace discovery". The render after the swap merges its
 * own skills with what was found anyway, so the swap's discovery (and the
 * rediscovery after compaction, which is rebaselined from the current render
 * right after) need no definition skills at all.
 *
 * A subagent's compaction. A task session copies its parent's compaction,
 * a reserve worked out for the parent's model. A subagent on a model of its
 * own (Settings › General) then compacts at its window less that reserve: a
 * 400k ceiling on an 872k model reserves 472k, so a subagent on a 500k model
 * compacted at 28k tokens, again and again. One on its own model takes the
 * compaction its definition names (Anton names one for a Claude Code model,
 * whose 1M window would otherwise compact near 1M), else the runtime's
 * default for that model.
 *
 * A summary at the effort chosen. Flue writes every compaction summary at
 * `high` reasoning. A compaction model picked in Settings › General comes with
 * the effort picked beside it, which Anton passes as the compaction's
 * `reasoning`; the summary is written at that effort (`off` without reasoning),
 * and at `high` when none was picked. With no compaction model the summary is
 * the conversation's own model's, at the `reasoning` Anton passes without a
 * model (`COMPACTION_SUMMARY_EFFORT` in src/services/context/context-usage.ts), else at
 * `high`.
 *
 * Waiting on a busy database. Litestream writes to and checkpoints flue.db
 * alongside Anton (`npm run start:backup`). Flue opens it without a busy
 * timeout, so a write that meets Litestream's lock failed at once with
 * "database is locked", failing the subagent or reply that made it. It now
 * waits up to five seconds, as Litestream asks of the apps it backs up, and
 * uses `PRAGMA synchronous=NORMAL` (safe under WAL, ~100x faster commits).
 *
 * Writes that take the lock as they begin. Flue's transactions open with a
 * plain BEGIN, and the one that saves each batch of a reply reads the stream's
 * row before it writes. SQLite never waits when a transaction that has read
 * asks to write: with the lock held elsewhere it answers "database is locked"
 * at once, whatever the busy timeout, since waiting there could deadlock. So
 * the timeout above did not cover the write Flue makes most. The error ends
 * the reply's attempt, and the runtime starts it again only once its 30 second
 * lease runs out: 17 replies traced in two weeks stopped so, each for 30 to 50
 * seconds. Its transactions now open with BEGIN IMMEDIATE, which takes the
 * lock first, where the timeout applies. Flue has one connection a process,
 * so a transaction that only reads loses nothing by it.
 *
 * Smoother live streaming. Flue's ConversationRecordWriter coalesces streamed
 * text and thinking deltas for 1000 ms (`CANONICAL_FLUSH_DELAY_MS = 1e3`)
 * before appending to the durable stream and notifying SSE observers, causing
 * replies to jump a paragraph at a time. Lowering the delay to 100 ms delivers
 * deltas continuously while keeping SQLite write load bounded; weighting
 * delta-only batches at 0.1 toward the 64-batch fold checkpoint keeps full
 * conversation checkpoint writes at the same ~64-second cadence instead of
 * triggering them 10x as often.
 *
 * Streaming tool-call JSON in @earendil-works/pi-ai (0.83.0). Every provider
 * adapter re-parses the full accumulated JSON string via `parseStreamingJson` on
 * every `toolcall_delta` chunk, turning large tool arguments (such as long file
 * writes) into O(N^2) work that stalls the event loop for seconds. Neither Flue
 * nor Anton reads `partial.content[i].arguments` mid-stream, and every adapter
 * parses the full string once at block end (`toolcall_end`), so per-delta
 * parses are removed.
 */

type Patch = { name: string; dir: string; marker: string; fixes: Array<[string, string]> };

const PATCHES: Patch[] = [
	{
		name: 'skills on a sandbox started mid-reply',
		dir: '',
		marker: 'swapDiscovery:',
		fixes: [
			['discoverSessionContext(nextEnv, definition.skills)', 'discoverSessionContext(nextEnv)'],
			['discoverSessionContext(currentEnv, definition.skills)', 'discoverSessionContext(currentEnv)'],
		],
	},
	{
		name: "a subagent's compaction",
		dir: '',
		marker: 'async createTaskSession(',
		fixes: [
			['compaction: this.config.compaction\n', 'compaction: taskAgent?.model !== void 0 ? taskAgent.compaction : this.config.compaction\n'],
			// What this patch made before a subagent's definition could name a compaction.
			['compaction: taskAgent?.model !== void 0 ? void 0 : this.config.compaction\n', 'compaction: taskAgent?.model !== void 0 ? taskAgent.compaction : this.config.compaction\n'],
		],
	},
	{
		name: "the summary's effort, with a compaction model or without",
		dir: '',
		marker: 'async runCompaction(',
		fixes: [
			[
				'const summarizationModel = compactionConfig?.model ? this.resolveModelForCall(compactionConfig.model) : sessionModel;',
				'const summarizationModel = compactionConfig?.model ? { ...this.resolveModelForCall(compactionConfig.model), summaryReasoning: compactionConfig.reasoning } : compactionConfig?.reasoning ? { ...sessionModel, summaryReasoning: compactionConfig.reasoning } : sessionModel;',
			],
			// What this patch made before the effort was read without a compaction model.
			[
				'const summarizationModel = compactionConfig?.model ? { ...this.resolveModelForCall(compactionConfig.model), summaryReasoning: compactionConfig.reasoning } : sessionModel;',
				'const summarizationModel = compactionConfig?.model ? { ...this.resolveModelForCall(compactionConfig.model), summaryReasoning: compactionConfig.reasoning } : compactionConfig?.reasoning ? { ...sessionModel, summaryReasoning: compactionConfig.reasoning } : sessionModel;',
			],
		],
	},
	{
		name: 'a summary at the effort chosen',
		dir: '',
		marker: 'async function runSummarizationCall(',
		fixes: [
			['if (model.reasoning) completionOptions.reasoning = "high";', 'if (model.reasoning && model.summaryReasoning !== "off") completionOptions.reasoning = model.summaryReasoning ?? "high";'],
			// The compaction config is checked for fields Flue knows, in the same file.
			['key !== "keepRecentTokens" && key !== "model") throw', 'key !== "keepRecentTokens" && key !== "model" && key !== "reasoning") throw'],
		],
	},
	{
		name: 'waiting on a busy database',
		dir: 'node/',
		marker: 'function openDatabase(',
		fixes: [
			['db.exec("PRAGMA journal_mode=WAL");', 'db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=5000;");'],
			// Upgrade from the earlier busy_timeout-only patch if already applied in node_modules.
			['db.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;");', 'db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=5000;");'],
		],
	},
	{
		name: 'writes that take the lock as they begin',
		dir: 'node/',
		marker: 'function createNodeTransactionSync(',
		fixes: [['db.exec("BEGIN");', 'db.exec("BEGIN IMMEDIATE");']],
	},
	{
		name: 'smoother live streaming',
		dir: '',
		marker: 'const CANONICAL_FLUSH_DELAY_MS =',
		fixes: [
			['const CANONICAL_FLUSH_DELAY_MS = 1e3;', 'const CANONICAL_FLUSH_DELAY_MS = 100;'],
			// Upgrade from the earlier 50ms patch value if already applied in node_modules.
			['const CANONICAL_FLUSH_DELAY_MS = 50;', 'const CANONICAL_FLUSH_DELAY_MS = 100;'],
			[
				'this.batchesSinceFoldCheckpoint += 1;',
				'this.batchesSinceFoldCheckpoint += records.every((r) => r.type === "assistant_text_delta" || r.type === "assistant_reasoning_delta") ? 0.1 : 1;',
			],
		],
	},
];

const PI_AI_PATCHES: Patch[] = [
	{
		name: 'anthropic deferred toolcall json parse',
		dir: 'api/',
		marker: 'event.delta.type === "input_json_delta"',
		fixes: [
			[
				'block.partialJson += event.delta.partial_json;\n                            block.arguments = parseStreamingJson(block.partialJson);',
				'block.partialJson += event.delta.partial_json;\n                            /* parseStreamingJson deferred to content_block_stop */',
			],
		],
	},
	{
		name: 'openai-completions deferred toolcall json parse',
		dir: 'api/',
		marker: 'block.partialArgs = (block.partialArgs ?? "") + toolCall.function.arguments;',
		fixes: [
			[
				'block.partialArgs = (block.partialArgs ?? "") + toolCall.function.arguments;\n                                block.arguments = parseStreamingJson(block.partialArgs);',
				'block.partialArgs = (block.partialArgs ?? "") + toolCall.function.arguments;\n                                /* parseStreamingJson deferred to finishBlock */',
			],
		],
	},
	{
		name: 'openai-responses deferred toolcall json parse',
		dir: 'api/',
		marker: 'event.type === "response.function_call_arguments.delta"',
		fixes: [
			[
				'slot.block.partialJson += event.delta;\n            slot.block.arguments = parseStreamingJson(slot.block.partialJson);',
				'slot.block.partialJson += event.delta;\n            /* parseStreamingJson deferred to function_call_arguments.done */',
			],
		],
	},
	{
		name: 'bedrock deferred toolcall json parse',
		dir: 'api/',
		marker: 'delta?.toolUse && block?.type === "toolCall"',
		fixes: [
			[
				'block.partialJson = (block.partialJson || "") + (delta.toolUse.input || "");\n        block.arguments = parseStreamingJson(block.partialJson);',
				'block.partialJson = (block.partialJson || "") + (delta.toolUse.input || "");\n        /* parseStreamingJson deferred to handleContentBlockStop */',
			],
		],
	},
	{
		name: 'mistral deferred toolcall json parse',
		dir: 'api/',
		marker: 'toolBlocksByKey.get(key)',
		fixes: [
			[
				'block.partialArgs = (block.partialArgs || "") + argsDelta;\n            block.arguments = parseStreamingJson(block.partialArgs);',
				'block.partialArgs = (block.partialArgs || "") + argsDelta;\n            /* parseStreamingJson deferred to end of stream */',
			],
		],
	},
	{
		name: 'pi-messages deferred toolcall json parse',
		dir: 'api/',
		marker: 'toolJson.set(event.contentIndex, json);',
		fixes: [
			[
				'toolJson.set(event.contentIndex, json);\n                partial.content[event.contentIndex].arguments =\n                    parseStreamingJson(json);',
				'toolJson.set(event.contentIndex, json);\n                /* parseStreamingJson deferred to toolcall_end */',
			],
		],
	},
];

type Result = 'patched' | 'already' | 'not-found';

async function applyPatch(dist: URL, patch: Patch, extension = '.mjs'): Promise<Result> {
	const dir = new URL(patch.dir, dist);
	const files = (await readdir(dir).catch(() => [])).filter((name) => name.endsWith(extension));
	for (const name of files) {
		const file = new URL(name, dir);
		const source = await readFile(file, 'utf8');
		if (!source.includes(patch.marker)) continue;
		let patched = source;
		for (const [broken, fixed] of patch.fixes) patched = patched.replaceAll(broken, fixed);
		if (patched !== source) {
			await writeFile(file, patched);
			return 'patched';
		}
		return patch.fixes.every(([, fixed]) => source.includes(fixed)) ? 'already' : 'not-found';
	}
	return 'not-found';
}

/** Each patch's result, by name. */
export async function patchFlueEach(dist: URL = DIST): Promise<Record<string, Result>> {
	const results: Record<string, Result> = {};
	for (const patch of PATCHES) results[patch.name] = await applyPatch(dist, patch);
	return results;
}

/** Each @earendil-works/pi-ai patch's result, by name. */
export async function patchPiAiEach(dist: URL = PI_AI_DIST): Promise<Record<string, Result>> {
	const results: Record<string, Result> = {};
	for (const patch of PI_AI_PATCHES) results[patch.name] = await applyPatch(dist, patch, '.js');
	return results;
}

const DIST = new URL('../node_modules/@flue/runtime/dist/', import.meta.url);
const PI_AI_DIST = new URL('../node_modules/@earendil-works/pi-ai/dist/', import.meta.url);

/** Not found when any patch was not found, patched when any was applied, else already. */
export async function patchFlue(dist: URL = DIST): Promise<Result> {
	const results = Object.values(await patchFlueEach(dist));
	return results.includes('not-found') ? 'not-found' : results.includes('patched') ? 'patched' : 'already';
}

/** Not found when any pi-ai patch was not found, patched when any was applied, else already. */
export async function patchPiAi(dist: URL = PI_AI_DIST): Promise<Result> {
	const results = Object.values(await patchPiAiEach(dist));
	return results.includes('not-found') ? 'not-found' : results.includes('patched') ? 'patched' : 'already';
}

if (import.meta.url === `file://${process.argv[1]}`) {
	const report = (pkg: string, results: Record<string, Result>) => {
		// A package that changed shape is reported, never a failed install.
		for (const [name, result] of Object.entries(results)) {
			if (result === 'not-found') console.warn(`[patch-flue] Did not find where to patch ${name} in ${pkg}; check whether it still needs it.`);
			else console.log(`[patch-flue] ${pkg} ${result === 'patched' ? 'patched' : 'already patched'}: ${name}.`);
		}
	};
	report('@flue/runtime', await patchFlueEach());
	report('@earendil-works/pi-ai', await patchPiAiEach());
}

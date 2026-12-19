import { defineTool, useTool } from '@flue/runtime';
import * as v from 'valibot';
import { agentSettingsNow, isPlanning } from '../../../services/tasks/agent-runner.ts';
import { noteAsk } from '../../../services/replies/asks.ts';
import { checkImages, checkSpec, SHOW_INPUT, shownNote } from '../../../services/artifacts/show.ts';
import { readOutputFile } from '../../../services/artifacts/files.ts';
import { pageGuide, savePage } from '../../../services/artifacts/renders.ts';
import { generateImage, MAX_REFERENCES } from '../../../services/artifacts/images.ts';
import { UI_LIMITS } from '../../../core/ui-spec.ts';
import { mountTool } from './deferred.ts';

export function useAsk(id: string) {
	useTool(
		defineTool({
			name: 'ask',
			description: 'Ask the user a decision only they can make with 2–4 tap options (plus custom input) instead of ending with a question; stop and wait after asking.',
			input: v.object({
				question: v.pipe(v.string(), v.minLength(1), v.maxLength(300), v.description('One-sentence decision question')),
				options: v.pipe(
					v.array(
						v.object({
							label: v.pipe(v.string(), v.minLength(1), v.maxLength(60), v.description('Short option label')),
							detail: v.optional(v.pipe(v.string(), v.maxLength(200), v.description('One-line outcome of picking this option'))),
						}),
					),
					v.minLength(2),
					v.maxLength(4),
				),
				recommended: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(3), v.description('0-based index of recommended option'))),
			}),
			run: async ({ data }) => {
				noteAsk(id, data.question);
				// The reply ends here: another model call would only write an empty message after the card.
				return { output: 'The user sees your question with its options and answers with their next message. Stop here and wait; write nothing after this.', terminate: true };
			},
		}),
	);
}

const SHOW_DESCRIPTION = [
	'Render structured UI in thread (prefer one grouped card; do not repeat in prose). children: {type, ...}[] ("?"=optional; any node takes when? formula to show/hide).',
	'Layout: card {title?,caption?,children} · row {columns?:2|3|4,align?:start|center|end|stretch,gap?:sm|md|lg,children} · col {children} · tabs {name?,label?,tabs:[{label,value?,children}]} · details {summary,open?,children} · divider.',
	'Content: text {text (Markdown),muted?} · stat {label,value,change? ("+12%"),tone?,format?} · badge {label,tone?} · list {items,ordered?} · code {code,language?} · diff {patch,path?} · file {path,line?,label?} · image {path (Library),alt?}.',
	`Data: table {columns:[{key,label?,format?,align?}],rows:[{k:val}]} (<=${UI_LIMITS.rows}) · chart {kind:bar|stacked-bar|horizontal-bar|line|area|donut,title?,x,series:[{key,label?}] (<=${UI_LIMITS.series}),data,format?,name?,selected?} · progress {label,value,max? (100)} · timeline {items:[{title,time?,detail?,state?:done|active|pending|failed}]}.`,
	'Inputs (unique name): choice {name,label?,options:[{label,value?,detail?}],multiple?,value?} · select {name,label?,options,value?} · text_input {name,label?,placeholder?,multiline?,value?} · number {name,label?,value?,min?,max?,step?,slider?} · toggle {name,label,value?}. Named tabs and charts also act as inputs.',
	'Computed: value {label,formula,format?,tone?} (+-*/%**() comparisons && || ! ?: strings/booleans min max round floor ceil abs sqrt pow clamp includes count over input names).',
	'Actions: button {label,message?,primary?} sends message · form {title,submit?,children} submits visible inputs. Sorts/tabs/sliders/charts/formulas run locally.',
	'tone: neutral|accent|success|warning|danger · format: text|number|percent|currency|duration (ms).',
].join('\n');

export function useShow(id: string, direct = false) {
	const tool = defineTool({
		name: 'show',
		description: SHOW_DESCRIPTION,
		input: SHOW_INPUT,
		run: async ({ data }) => {
			const spec = checkSpec(data);
			await checkImages(spec, async (path) => (await readOutputFile(id, path)) !== null);
			return { output: shownNote(spec) };
		},
	});
	if (direct) useTool(tool);
	else mountTool(tool);
}

const PAGE_TOOL = 'save_page';

export function useSavePage(id: string) {
	mountTool(
		defineTool({
			name: PAGE_TOOL,
			description:
				'Save an HTML page or app to the Library; the thread shows a preview card the user opens beside the chat or in a new tab (prefer show when components suffice; do not restate it). ' +
				'New page: title + html. To change one, pass its path with edits (exact oldText -> newText, in order) instead of resending it; html with path replaces it whole. ' +
				'An HTML file you wrote or edited under ../outputs: pass just its path to show it. ' +
				pageGuide(agentSettingsNow().pageNetwork),
			input: v.object({
				title: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(120), v.description('Short page title (needed for a new page)'))),
				html: v.optional(v.pipe(v.string(), v.minLength(1), v.description('Complete HTML document'))),
				path: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(400), v.description('Library path of the page, relative to ../outputs (e.g. renders/x.html)'))),
				edits: v.optional(
					v.pipe(
						v.array(
							v.object({
								oldText: v.pipe(v.string(), v.minLength(1), v.description('Exact text to find (unique unless replaceAll)')),
								newText: v.pipe(v.string(), v.description('Replacement text')),
								replaceAll: v.optional(v.boolean()),
							}),
						),
						v.minLength(1),
						v.maxLength(50),
						v.description('Changes to the page at path'),
					),
				),
			}),
			run: async ({ data }) => {
				const page = await savePage(id, data, { planning: isPlanning(id) });
				return {
					output: {
						...page,
						note: `The user sees a preview card for "${page.title}" (v${page.version}) and opens it beside the chat or in a new tab. It is ../outputs/${page.path}; change it with ${PAGE_TOOL} path + edits.`,
					},
				};
			},
		}),
	);
}

const ASPECT_RATIOS = ['1:1', '3:2', '2:3', '4:3', '3:4', '16:9', '9:16', '21:9'] as const;

export function useGenerateImage(id: string) {
	mountTool(
		defineTool({
			name: 'generate_image',
			description:
				'Generate an image in thread and save to Library (takes ~1m). Describe subject, style, composition, colours, lighting, and exact text in prompt. ' +
				`To edit/start from Library images (generated, screenshot, upload), pass paths in from (up to ${MAX_REFERENCES}) and describe edits in prompt.`,
			input: v.object({
				prompt: v.pipe(v.string(), v.minLength(1), v.maxLength(4000), v.description('Full visual description')),
				name: v.optional(v.pipe(v.string(), v.maxLength(60), v.description('Short filename without extension'))),
				from: v.optional(
					v.pipe(v.array(v.string()), v.maxLength(MAX_REFERENCES), v.description('Library paths to edit/reference (e.g. images/logo.png, uploads/photo.jpg)')),
				),
				aspect_ratio: v.optional(v.pipe(v.picklist(ASPECT_RATIOS), v.description('Aspect ratio'))),
				transparent: v.optional(v.pipe(v.boolean(), v.description('Transparent background (where supported)'))),
			}),
			run: async ({ data, signal }) => ({ output: await generateImage(id, data, signal) }),
		}),
	);
}

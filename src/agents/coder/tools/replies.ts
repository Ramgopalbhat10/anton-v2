import { defineTool, useTool } from '@flue/runtime';
import * as v from 'valibot';
import { agentSettingsNow } from '../../../services/tasks/agent-runner.ts';
import { noteAsk } from '../../../services/replies/asks.ts';
import { checkImages, checkSpec, SHOW_INPUT, shownNote } from '../../../services/artifacts/show.ts';
import { readOutputFile } from '../../../services/artifacts/files.ts';
import { pageGuide, saveRender } from '../../../services/artifacts/renders.ts';
import { generateImage, MAX_REFERENCES } from '../../../services/artifacts/images.ts';
import { UI_LIMITS } from '../../../core/ui-spec.ts';

export function useAsk(id: string) {
	useTool(
		defineTool({
			name: 'ask',
			description:
				'Ask the user to decide something only they can, with two to four options they tap to answer (they can also type their own). ' +
				'Use it instead of ending your reply with a question. Ask one thing at a time, then stop and wait for their answer.',
			input: v.object({
				question: v.pipe(v.string(), v.minLength(1), v.maxLength(300), v.description('The question, one sentence naming what to decide')),
				options: v.pipe(
					v.array(
						v.object({
							label: v.pipe(v.string(), v.minLength(1), v.maxLength(60), v.description('The answer as the user would say it, a few words')),
							detail: v.optional(v.pipe(v.string(), v.maxLength(200), v.description('What happens if they pick it, one line'))),
						}),
					),
					v.minLength(2),
					v.maxLength(4),
				),
				recommended: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(3), v.description('Index of the option you recommend'))),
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
	'Render structured UI components in the thread (prefer one grouped card; do not repeat contents in prose).',
	'children: array of {type, ...fields} ("?" = optional).',
	'Layout: card {title?, caption?, children} · row {children} · col {children} · divider.',
	'Content: text {text (Markdown), muted?} · stat {label, value, change? ("+12%"), tone?, format?} · badge {label, tone?} · list {items (Markdown), ordered?} · code {code, language?} · diff {patch, path?} · file {path (repo), line?, label?} · image {path (Library), alt?}.',
	`Data: table {columns: [{key, label?, format?, align?}], rows: [{key: val}]} (<= ${UI_LIMITS.rows} rows) · chart {kind: bar|stacked-bar|line|area|donut, title?, x, series: [{key, label?}] (<= ${UI_LIMITS.series}), data: [{...}], format?} · progress {label, value, max? (100)} · timeline {items: [{title, time?, detail?, state?: done|active|pending|failed}]}.`,
	'Inputs (unique name): choice {name, label?, options: [{label, value?, detail?}], multiple?} · select {name, label?, options} · text_input {name, label?, placeholder?, multiline?} · number {name, label?, value?, min?, max?, step?, slider?} · toggle {name, label, value?}.',
	'Computed: value {label, formula, format?} evaluates browser-side over input names (+ - * / % ** () comparisons ?: min max round floor ceil abs sqrt pow).',
	'Actions: button {label, message?, primary?} sends message/label as user input · form {title, submit?, children} submits contained inputs. Sorting, sliders, and value formulas run locally.',
	'tone: neutral|accent|success|warning|danger · format: text|number|percent|currency|duration (ms).',
].join('\n');

export function useShow(id: string) {
	useTool(
		defineTool({
			name: 'show',
			description: SHOW_DESCRIPTION,
			input: SHOW_INPUT,
			run: async ({ data }) => {
				const spec = checkSpec(data);
				await checkImages(spec, async (path) => (await readOutputFile(id, path)) !== null);
				return { output: shownNote(spec) };
			},
		}),
	);
}

export function useRenderHtml(id: string) {
	useTool(
		defineTool({
			name: 'render_html',
			description:
				'Render an HTML page in the thread and save it to the Library (prefer show when components suffice; do not restate it in your reply). ' +
				pageGuide(agentSettingsNow().pageNetwork),
			input: v.object({
				title: v.pipe(v.string(), v.minLength(1), v.maxLength(120), v.description('A short name for the page')),
				html: v.pipe(v.string(), v.minLength(1), v.description('The complete HTML document')),
				height: v.optional(v.pipe(v.number(), v.description('The frame height in pixels until the page reports its own, 80-1600'))),
			}),
			run: async ({ data }) => {
				const page = await saveRender(id, data);
				return { output: { ...page, note: `The user sees the page "${page.title}" in the thread; it is saved in the Library as ${page.path}.` } };
			},
		}),
	);
}

const ASPECT_RATIOS = ['1:1', '3:2', '2:3', '4:3', '3:4', '16:9', '9:16', '21:9'] as const;

export function useGenerateImage(id: string) {
	useTool(
		defineTool({
			name: 'generate_image',
			description:
				'Make an image with an image model and show it to the user in the thread: an illustration, a photo, a logo, an icon, a poster, a mockup, a picture for a page. ' +
				'Write prompt as a full description: the subject, style, composition, colours, lighting, and any text in the image word for word. ' +
				`To change an image or work from one (an image you made, a screenshot, one the user attached), pass its Library path in from, up to ${MAX_REFERENCES}, and say in prompt what to change or keep. ` +
				'Returns the image\'s path in the Library. Takes up to a minute.',
			input: v.object({
				prompt: v.pipe(v.string(), v.minLength(1), v.maxLength(4000), v.description('What the image shows, in full')),
				name: v.optional(v.pipe(v.string(), v.maxLength(60), v.description('A short file name, without extension'))),
				from: v.optional(
					v.pipe(v.array(v.string()), v.maxLength(MAX_REFERENCES), v.description('Library paths of images to start from or edit, such as images/logo-a1b2c3.png or uploads/photo.jpg')),
				),
				aspect_ratio: v.optional(v.pipe(v.picklist(ASPECT_RATIOS), v.description('The shape, width:height (default square or the model\'s own)'))),
				transparent: v.optional(v.pipe(v.boolean(), v.description('Leave the background transparent, for a logo or icon, where the model can'))),
			}),
			run: async ({ data, signal }) => ({ output: await generateImage(id, data, signal) }),
		}),
	);
}

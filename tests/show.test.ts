import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	activeTabIndex,
	callToolName,
	evaluate,
	evaluateAny,
	evaluateCondition,
	extractCallToolShowRaw,
	formMessage,
	inputText,
	libraryPath,
	parseFormula,
	parsePartialShowSpec,
	specText,
	type UiNode,
} from '../src/core/ui-spec.ts';
import { checkImages, checkSpec, SHOW_INPUT, shownNote } from '../src/services/artifacts/show.ts';

const card = {
	title: 'Spend this week',
	children: [
		{ type: 'row', children: [{ type: 'stat', label: 'Total', value: 12.5, format: 'currency', change: '+8%' }, { type: 'stat', label: 'Tasks', value: 14 }] },
		{ type: 'chart', kind: 'bar', x: 'day', series: [{ key: 'cost', label: 'Cost' }], data: [{ day: 'Mon', cost: 2 }, { day: 'Tue', cost: 3.5 }], format: 'currency' },
		{ type: 'table', columns: [{ key: 'model' }, { key: 'cost', format: 'currency' }], rows: [{ model: 'kimi', cost: 7 }, { model: 'opus', cost: 5.5 }] },
	],
};

test('a card from the catalog passes, and the agent is told what the user sees', () => {
	const spec = checkSpec(card);
	const note = shownNote(spec);
	assert.match(note, /## Spend this week/);
	assert.match(note, /Total: \$12\.50 \(\+8%\)/);
	assert.match(note, /bar chart of Cost by day, 2 points/);
	assert.match(note, /\| kimi \| \$7\.00 \|/);
	// Nothing to press, so it says nothing about answers.
	assert.doesNotMatch(note, /next message/);
});

test('a card that does not fit the catalog comes back to the agent with what to fix', () => {
	assert.throws(() => checkSpec({ children: [{ type: 'stat', label: 'Total' }] }), /children\[0\]\.value/);
	assert.throws(() => checkSpec({ children: [{ type: 'carousel' }] }), /not valid/);
	assert.throws(() => checkSpec({ children: [{ type: 'chart', kind: 'line', x: 'day', series: [{ key: 'cost' }], data: [{ day: 'Mon', price: 1 }] }] }), /names "cost", which no data row has/);
	assert.throws(
		() => checkSpec({ children: [{ type: 'number', name: 'qty' }, { type: 'value', label: 'Total', formula: 'qty * price' }] }),
		/reads "price", which is not an input's name/,
	);
	assert.throws(() => checkSpec({ children: [{ type: 'value', label: 'Total', formula: 'alert(1)' }] }), /Unknown function alert/);
	assert.throws(() => checkSpec({ children: [{ type: 'toggle', name: 'a', label: 'A' }, { type: 'toggle', name: 'a', label: 'B' }] }), /Two inputs are named "a"/);
	assert.throws(() => checkSpec({ children: [{ type: 'image', path: '../../etc/passwd' }] }), /path in the Library/);
	assert.throws(() => checkSpec({ children: [{ type: 'image', path: '/etc/passwd' }] }), /path in the Library/);
	assert.throws(() => checkSpec({ children: [{ type: 'text', text: 'x'.repeat(70_000) }] }), /too big/);
});

test('formulas are arithmetic over the inputs, with no way to reach anything else', () => {
	const total = parseFormula('round(price * seats * (1 - discount / 100), 2)');
	assert.equal(evaluate(total, { price: 19.99, seats: 3, discount: 10 }), 53.97);
	assert.equal(evaluate(parseFormula('2 ** 3 ** 2'), {}), 512);
	assert.equal(evaluate(parseFormula('-2 * 3 + 10 % 4'), {}), -4);
	assert.equal(evaluate(parseFormula('seats > 10 ? seats * 9 : seats * 10'), { seats: 12 }), 108);
	assert.ok(Number.isNaN(evaluate(parseFormula('missing + 1'), {})));
	for (const bad of ['constructor.constructor("x")()', 'a[0]', 'a; b', '`x`', 'max(1,']) assert.throws(() => parseFormula(bad));
});

test('a form sends its title and each input as words', () => {
	const form: Extract<UiNode, { type: 'form' }> = {
		type: 'form',
		title: 'Deploy settings',
		children: [
			{ type: 'select', name: 'region', label: 'Region', options: [{ label: 'EU West', value: 'eu-west' }, { label: 'US East', value: 'us-east' }] },
			{ type: 'number', name: 'replicas', label: 'Replicas' },
			{ type: 'toggle', name: 'canary', label: 'Canary first' },
			{ type: 'choice', name: 'checks', label: 'Checks', multiple: true, options: [{ label: 'Smoke' }, { label: 'Load' }] },
		],
	};
	assert.equal(
		formMessage(form, { region: 'eu-west', replicas: 3, canary: true, checks: ['Smoke', 'Load'] }),
		'Submitted "Deploy settings":\n- Region: EU West\n- Replicas: 3\n- Canary first: on\n- Checks: Smoke, Load',
	);
	const spec = checkSpec({ children: [form] });
	assert.match(shownNote(spec), /arrives as their next message/);
	assert.match(specText(spec), /Form "Deploy settings":/);
});

test('an image named through the outputs folder is the Library path it names, and one not in the Library is refused', async () => {
	assert.equal(libraryPath('/workspace/outputs/nourish/desktop.png'), 'nourish/desktop.png');
	assert.equal(libraryPath('../outputs/screenshots/home.png'), 'screenshots/home.png');
	assert.equal(libraryPath('outputs/home.png'), 'home.png');
	assert.equal(libraryPath('screenshots/home.png'), 'screenshots/home.png');
	assert.equal(libraryPath('src/outputs/x.png'), 'src/outputs/x.png', 'only a path through the outputs folder itself');
	const spec = checkSpec({ children: [{ type: 'image', path: '/workspace/outputs/nourish/desktop.png', alt: 'Nourish' }] });
	assert.deepEqual(spec.children[0], { type: 'image', path: 'nourish/desktop.png', alt: 'Nourish' });
	await checkImages(spec, async (path) => path === 'nourish/desktop.png');
	await assert.rejects(checkImages(spec, async () => false), /"nourish\/desktop.png" is not in the Library/);
});

test('the tool’s schema leaves each component open to its fields, so a provider that constrains output to it does not cut them off', () => {
	// An object with a rest is what the runtime's JSON schema gives additionalProperties; a loose object gets none.
	const [children] = SHOW_INPUT.entries.children.pipe;
	assert.equal(children.item.type, 'object_with_rest');
});

test('formulas support logical ops, string/boolean literals, safe helpers, and reject prototype access or deep nesting', () => {
	assert.equal(evaluateCondition(parseFormula('plan == "pro" && seats >= 5'), { plan: 'pro', seats: 6 }), true);
	assert.equal(evaluateCondition(parseFormula('plan == "pro" && seats >= 5'), { plan: 'free', seats: 10 }), false);
	assert.equal(evaluateCondition(parseFormula('!archived && (seats > 10 || annual)'), { archived: false, seats: 2, annual: true }), true);
	assert.equal(evaluateAny(parseFormula('seats >= 10 ? "Enterprise" : "Team"'), { seats: 12 }), 'Enterprise');
	assert.equal(evaluateAny(parseFormula('seats >= 10 ? "Enterprise" : "Team"'), { seats: 3 }), 'Team');
	assert.equal(evaluate(parseFormula('clamp(qty, 1, 10)'), { qty: 25 }), 10);
	assert.equal(evaluateCondition(parseFormula('includes(checks, "Load")'), { checks: ['Smoke', 'Load'] }), true);
	assert.equal(evaluateCondition(parseFormula('includes(checks, "Security")'), { checks: ['Smoke', 'Load'] }), false);
	assert.equal(evaluate(parseFormula('count(checks) * 5'), { checks: ['Smoke', 'Load'] }), 10);
	assert.equal(evaluateCondition(parseFormula('flag == true'), { flag: true }), true);
	// Prototype properties are never exposed as variables or functions.
	assert.equal(evaluateAny(parseFormula('toString'), {}), undefined);
	assert.equal(evaluateAny(parseFormula('constructor'), {}), undefined);
	assert.throws(() => parseFormula('toString(1)'), /Unknown function toString/);
	assert.throws(() => parseFormula('('.repeat(40) + '1' + ')'.repeat(40)), /nests too deeply/);
});

test('expanded show catalog validates tabs, details, when conditions, row columns, horizontal-bar charts, and skips hidden form fields', () => {
	const spec = checkSpec({
		title: 'Comparison',
		children: [
			{
				type: 'row',
				columns: 2,
				align: 'center',
				gap: 'sm',
				children: [
					{ type: 'choice', name: 'tier', label: 'Tier', value: 'pro', options: [{ label: 'Team', value: 'team' }, { label: 'Pro', value: 'pro' }] },
					{ type: 'toggle', name: 'extra', label: 'Extra', value: true },
				],
			},
			{ type: 'badge', label: 'Pro active', tone: 'accent', when: 'tier == "pro" && extra' },
			{
				type: 'tabs',
				name: 'tab',
				label: 'Views',
				tabs: [
					{
						label: 'Chart',
						value: 'chart',
						children: [
							{
								type: 'chart',
								kind: 'horizontal-bar',
								name: 'picked',
								x: 'model',
								series: [{ key: 'ms', label: 'Latency' }],
								data: [{ model: 'A', ms: 120 }, { model: 'B', ms: 240 }],
								format: 'duration',
							},
							{ type: 'value', label: 'Selected', formula: 'picked != "" ? picked : "None"', tone: 'accent' },
						],
					},
					{
						label: 'Notes',
						value: 'notes',
						children: [{ type: 'details', summary: 'More', open: false, children: [{ type: 'text', text: 'Details here' }] }],
					},
				],
			},
		],
	});
	assert.match(specText(spec), /\[Tab: Chart\]/);
	assert.match(specText(spec), /Details "More":/);

	// Invalid `when` references and reserved input names are rejected.
	assert.throws(() => checkSpec({ children: [{ type: 'badge', label: 'X', when: 'unknown_var' }] }), /condition \(when\).*unknown_var/);
	assert.throws(() => checkSpec({ children: [{ type: 'toggle', name: 'constructor', label: 'Bad' }] }), /reserved/i);
	assert.throws(() => checkSpec({ children: [{ type: 'toggle', name: '__proto__', label: 'Bad' }] }), /reserved/i);

	// Form message skips fields inside hidden `when` branches.
	const form: Extract<UiNode, { type: 'form' }> = {
		type: 'form',
		title: 'Setup',
		children: [
			{ type: 'toggle', name: 'custom', label: 'Custom endpoint', value: false },
			{ type: 'text_input', name: 'url', label: 'URL', when: 'custom' },
		],
	};
	assert.equal(formMessage(form, { custom: false, url: 'https://ignored' }), 'Submitted "Setup":\n- Custom endpoint: off');
	assert.equal(formMessage(form, { custom: true, url: 'https://ok' }), 'Submitted "Setup":\n- Custom endpoint: on\n- URL: https://ok');
});

test('partial-JSON streaming extracts completed show children and unwraps call_tool payloads without flashing truncated numbers', () => {
	// Partial stat number is withheld until closed; completed stat + streaming text render immediately.
	assert.equal(parsePartialShowSpec('{"title":"Metrics","children":[{"type":"stat","label":"Rev","value":12'), null);
	const partial = parsePartialShowSpec('{"title":"Metrics","children":[{"type":"stat","label":"Rev","value":1200},{"type":"text","text":"Growing fast');
	assert.equal(partial?.title, 'Metrics');
	assert.equal(partial?.children.length, 2);
	assert.deepEqual(partial?.children[0], { type: 'stat', label: 'Rev', value: 1200 });
	assert.deepEqual(partial?.children[1], { type: 'text', text: 'Growing fast' });

	// Partial trailing chart datum without completed value is dropped while earlier rows render.
	const chartPartial = parsePartialShowSpec(
		'{"children":[{"type":"chart","kind":"bar","x":"day","series":[{"key":"v"}],"data":[{"day":"Mon","v":10},{"day":"Tue","v":2',
	);
	assert.equal(chartPartial?.children.length, 1);
	const chart = chartPartial?.children[0] as Extract<UiNode, { type: 'chart' }>;
	assert.equal(chart.data.length, 1);
	assert.deepEqual(chart.data[0], { day: 'Mon', v: 10 });

	// call_tool extraction works in either key order and ignores non-show tools.
	assert.equal(extractCallToolShowRaw('{"name":"save_page","arguments":{"title":"X"}}'), null);
	const unwrapped = extractCallToolShowRaw('{"name":"show","arguments":{"title":"Live","children":[{"type":"badge","label":"OK"}]');
	assert.ok(unwrapped);
	assert.equal(parsePartialShowSpec(unwrapped!)?.title, 'Live');
	const reversed = extractCallToolShowRaw('{"arguments":{"title":"Rev","children":[{"type":"badge","label":"OK"}]},"name":"show"}');
	assert.ok(reversed);
	assert.equal(parsePartialShowSpec(reversed!)?.title, 'Rev');
});

test('formMessage includes only active-tab fields for named, unnamed, and nested tabs', () => {
	const namedForm: Extract<UiNode, { type: 'form' }> = {
		type: 'form',
		title: 'F',
		children: [
			{
				type: 'tabs',
				name: 'tab',
				tabs: [
					{ label: 'A', children: [{ type: 'text_input', name: 'a' }] },
					{ label: 'B', children: [{ type: 'text_input', name: 'b' }] },
				],
			},
		],
	};
	assert.equal(formMessage(namedForm, { tab: 'A', a: 'yes', b: 'hidden' }), 'Submitted "F":\n- tab: A\n- a: yes');
	assert.equal(formMessage(namedForm, { tab: 'B', a: 'yes', b: 'hidden' }), 'Submitted "F":\n- tab: B\n- b: hidden');

	const unnamedForm: Extract<UiNode, { type: 'form' }> = {
		type: 'form',
		title: 'G',
		children: [
			{
				type: 'tabs',
				tabs: [
					{ label: 'First', children: [{ type: 'text_input', name: 'one', label: 'One' }] },
					{
						label: 'Second',
						children: [
							{
								type: 'tabs',
								tabs: [
									{ label: 'Inner A', children: [{ type: 'text_input', name: 'innerA', label: 'Inner A' }] },
									{ label: 'Inner B', children: [{ type: 'text_input', name: 'innerB', label: 'Inner B' }] },
								],
							},
						],
					},
				],
			},
		],
	};
	assert.equal(formMessage(unnamedForm, { one: 'v1', innerA: 'a', innerB: 'b' }), 'Submitted "G":\n- One: v1');
	assert.equal(
		formMessage(unnamedForm, { one: 'v1', innerA: 'a', innerB: 'b' }, { tabs: { '0.0': 1, '0.0.1.0': 1 }, path: '0' }),
		'Submitted "G":\n- Inner B: b',
	);
});

test('callToolName and extractCallToolShowRaw ignore nested names, truncated strings, and spoofed string values', () => {
	const repro = '{"arguments":{"children":[{"type":"text_input","name":"email"}]},"name":"show"}';
	assert.equal(callToolName(repro), 'show');
	assert.equal(extractCallToolShowRaw(repro), '{"children":[{"type":"text_input","name":"email"}]}');

	// Truncated arguments-first payload must not return nested "name":"email".
	assert.equal(callToolName('{"arguments":{"children":[{"type":"text_input","name":"email"}]'), null);
	assert.equal(extractCallToolShowRaw('{"arguments":{"children":[{"type":"text_input","name":"email"}]'), null);

	// Truncated top-level "name" string must not be treated as a complete non-show tool.
	assert.equal(callToolName('{"name":"sh'), null);

	// String values containing JSON-like substrings must not fool top-level scanning.
	const spoofed = '{"note":"\\"name\\":\\"other\\", \\"arguments\\":{","arguments":{"title":"Real","children":[{"type":"badge","label":"OK"}]},"name":"show"}';
	assert.equal(callToolName(spoofed), 'show');
	assert.equal(parsePartialShowSpec(extractCallToolShowRaw(spoofed)!)?.title, 'Real');
});

test('formMessage skips closed details disclosures and respects open overrides', () => {
	const closedSpec = checkSpec({
		children: [
			{
				type: 'form',
				title: 'F',
				children: [{ type: 'details', summary: 'More', children: [{ type: 'text_input', name: 'note', value: 'default note' }] }],
			},
		],
	});
	const closedForm = closedSpec.children[0] as Extract<UiNode, { type: 'form' }>;
	assert.equal(formMessage(closedForm, { note: 'default note' }), 'Submitted "F"');
	assert.equal(
		formMessage(closedForm, { note: 'default note' }, { details: { '0.0': true }, path: '0' }),
		'Submitted "F":\n- note: default note',
	);

	const openSpec = checkSpec({
		children: [
			{
				type: 'form',
				title: 'F',
				children: [{ type: 'details', summary: 'More', open: true, children: [{ type: 'text_input', name: 'note', value: 'default note' }] }],
			},
		],
	});
	const openForm = openSpec.children[0] as Extract<UiNode, { type: 'form' }>;
	assert.equal(formMessage(openForm, { note: 'default note' }), 'Submitted "F":\n- note: default note');
	assert.equal(
		formMessage(openForm, { note: 'default note' }, { details: { '0.0': false }, path: '0' }),
		'Submitted "F"',
	);
});

test('formMessage includes named tabs and named charts alongside visible fields', () => {
	const spec = checkSpec({
		children: [
			{
				type: 'form',
				title: 'Choice',
				children: [
					{
						type: 'tabs',
						name: 'section',
						tabs: [
							{ label: 'A', children: [] },
							{ label: 'B', children: [] },
						],
					},
					{
						type: 'chart',
						kind: 'bar',
						name: 'picked',
						x: 'item',
						series: [{ key: 'val' }],
						data: [
							{ item: 'A', val: 1 },
							{ item: 'B', val: 2 },
						],
					},
				],
			},
		],
	});
	const form = spec.children[0] as Extract<UiNode, { type: 'form' }>;
	assert.equal(formMessage(form, { section: 'B', picked: 'A' }), 'Submitted "Choice":\n- section: B\n- picked: A');
	assert.equal(formMessage(form, { section: 'A', picked: '' }), 'Submitted "Choice":\n- section: A\n- picked: none');

	const titledSpec = checkSpec({
		children: [
			{
				type: 'form',
				title: 'Pick',
				children: [
					{
						type: 'chart',
						kind: 'bar',
						name: 'picked',
						title: 'Latency',
						x: 'item',
						series: [{ key: 'val' }],
						data: [{ item: 'A', val: 1 }],
					},
				],
			},
		],
	});
	const titledForm = titledSpec.children[0] as Extract<UiNode, { type: 'form' }>;
	assert.equal(formMessage(titledForm, { picked: 'A' }), 'Submitted "Pick":\n- Latency: A');
});

test('formMessage and inputText preserve explicit empty-string tab and option values and stay consistent with walkVisible', () => {
	const spec = checkSpec({
		children: [
			{
				type: 'form',
				title: 'Review',
				children: [
					{
						type: 'tabs',
						name: 'section',
						tabs: [
							{ label: 'Full', value: 'full', children: [{ type: 'text_input', name: 'summary', value: 'All changes' }] },
							{ label: 'No changes', value: '', children: [{ type: 'text_input', name: 'reason', value: 'No edits needed' }] },
						],
					},
				],
			},
		],
	});
	const form = spec.children[0] as Extract<UiNode, { type: 'form' }>;
	const tabsNode = form.children[0] as Extract<UiNode, { type: 'tabs' }>;
	assert.equal(activeTabIndex(tabsNode, { section: '' }), 1);
	assert.equal(inputText(tabsNode, ''), 'No changes');
	assert.equal(
		formMessage(form, { section: '', summary: 'All changes', reason: 'No edits needed' }),
		'Submitted "Review":\n- section: No changes\n- reason: No edits needed',
	);
	// Stale value falls back to saved tab index; formMessage serializes the same active tab walkVisible traverses.
	assert.equal(
		formMessage(form, { section: 'stale', summary: 'All changes', reason: 'No edits needed' }, { tabs: { '0.0': 1 }, path: '0' }),
		'Submitted "Review":\n- section: No changes\n- reason: No edits needed',
	);

	// Select and choice options with explicit empty-string value serialize their label, while options without one serialize 'none'.
	const emptySelect: UiNode = { type: 'select', name: 's', options: [{ label: 'Full', value: 'full' }, { label: 'No changes', value: '' }] };
	const nonEmptySelect: UiNode = { type: 'select', name: 's', options: [{ label: 'Full', value: 'full' }] };
	assert.equal(inputText(emptySelect, ''), 'No changes');
	assert.equal(inputText(nonEmptySelect, ''), 'none');

	const emptyChoice: UiNode = { type: 'choice', name: 'c', options: [{ label: 'Full', value: 'full' }, { label: 'No changes', value: '' }] };
	const nonEmptyChoice: UiNode = { type: 'choice', name: 'c', options: [{ label: 'Full', value: 'full' }] };
	assert.equal(inputText(emptyChoice, ''), 'No changes');
	assert.equal(inputText(nonEmptyChoice, ''), 'none');
});

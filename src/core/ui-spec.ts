// Shared by the server's checks and the page's drawing, so it imports nothing.

export type UiTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger';
export type UiFormat = 'text' | 'number' | 'percent' | 'currency' | 'duration';
export type UiOption = { label: string; value?: string; detail?: string };
export type UiCell = string | number | boolean | null;
export type UiTab = { label: string; value?: string; children: UiNode[] };

type UiBase = { when?: string };

export type UiNode = (
	| { type: 'card'; title?: string; caption?: string; children: UiNode[] }
	| { type: 'row'; columns?: 2 | 3 | 4; align?: 'start' | 'center' | 'end' | 'stretch'; gap?: 'sm' | 'md' | 'lg'; children: UiNode[] }
	| { type: 'col'; children: UiNode[] }
	| { type: 'tabs'; name?: string; label?: string; tabs: UiTab[] }
	| { type: 'details'; summary: string; open?: boolean; children: UiNode[] }
	| { type: 'divider' }
	| { type: 'text'; text: string; muted?: boolean }
	| { type: 'stat'; label: string; value: string | number; change?: string; tone?: UiTone; format?: UiFormat }
	| { type: 'badge'; label: string; tone?: UiTone }
	| { type: 'list'; items: string[]; ordered?: boolean }
	| { type: 'code'; code: string; language?: string }
	| { type: 'diff'; patch: string; path?: string }
	| { type: 'file'; path: string; line?: number; label?: string }
	| { type: 'image'; path: string; alt?: string }
	| { type: 'table'; columns: Array<{ key: string; label?: string; format?: UiFormat; align?: 'left' | 'right' }>; rows: Array<Record<string, UiCell>> }
	| {
			type: 'chart';
			kind: 'bar' | 'stacked-bar' | 'horizontal-bar' | 'line' | 'area' | 'donut';
			title?: string;
			x: string;
			series: Array<{ key: string; label?: string }>;
			data: Array<Record<string, UiCell>>;
			format?: UiFormat;
			name?: string;
			selected?: string;
	  }
	| { type: 'progress'; label: string; value: number; max?: number; tone?: UiTone }
	| { type: 'timeline'; items: Array<{ title: string; time?: string; detail?: string; state?: 'done' | 'active' | 'pending' | 'failed' }> }
	| { type: 'value'; label: string; formula: string; format?: UiFormat; tone?: UiTone }
	| { type: 'button'; label: string; message?: string; primary?: boolean }
	| { type: 'choice'; name: string; label?: string; options: UiOption[]; multiple?: boolean; value?: string | string[] }
	| { type: 'select'; name: string; label?: string; options: UiOption[]; value?: string }
	| { type: 'text_input'; name: string; label?: string; placeholder?: string; multiline?: boolean; value?: string }
	| { type: 'number'; name: string; label?: string; value?: number; min?: number; max?: number; step?: number; slider?: boolean }
	| { type: 'toggle'; name: string; label: string; value?: boolean }
	| { type: 'form'; title: string; submit?: string; children: UiNode[] }
) &
	UiBase;

export type UiSpec = { title?: string; children: UiNode[] };

export type UiNodeType = UiNode['type'];

export const UI_LIMITS = {
	nodes: 300,
	depth: 6,
	rows: 200,
	points: 500,
	series: 5,
	options: 12,
	tabs: 8,
	text: 8000,
	/** The whole tree as JSON. */
	bytes: 60_000,
} as const;

export const INPUT_TYPES = new Set<UiNodeType>(['choice', 'select', 'text_input', 'number', 'toggle']);

/** Names that would collide with Object.prototype keys in plain records. */
export const RESERVED_NAMES = new Set(['__proto__', 'constructor', 'prototype']);

export function nodeInputName(node: UiNode): string | null {
	if (!INPUT_TYPES.has(node.type) && node.type !== 'tabs' && node.type !== 'chart') return null;
	if (!('name' in node) || typeof node.name !== 'string' || !node.name) return null;
	return node.name;
}

export function childrenOf(node: UiNode): UiNode[] {
	if (node.type === 'tabs') return node.tabs.flatMap((tab) => tab.children);
	return 'children' in node ? node.children : [];
}

/** The agent knows the Library as the outputs folder, so a path through it (`/workspace/outputs/x`, `../outputs/x`, `outputs/x`) names the Library path after it. */
export function libraryPath(path: string): string {
	const trimmed = path.trim();
	const inside = /(?:^|\/)outputs\/(.+)$/.exec(trimmed);
	return inside && (trimmed.startsWith('/') || trimmed.startsWith('../') || trimmed.startsWith('outputs/')) ? inside[1] : trimmed;
}

/** Parents before their children. */
export function walk(nodes: UiNode[], visit: (node: UiNode, depth: number) => void, depth = 1): void {
	for (const node of nodes) {
		visit(node, depth);
		walk(childrenOf(node), visit, depth + 1);
	}
}

export function isInteractive(spec: UiSpec): boolean {
	let found = false;
	walk(spec.children, (node) => {
		if (node.type === 'button' || node.type === 'form') found = true;
	});
	return found;
}

/* Formulas: declarative expressions over the card's inputs, worked out in the browser without eval. */

type Token =
	| { kind: 'num'; value: number }
	| { kind: 'str'; value: string }
	| { kind: 'bool'; value: boolean }
	| { kind: 'name'; value: string }
	| { kind: 'op'; value: string };

const MAX_FORMULA_DEPTH = 32;

const NUMERIC_FUNCTIONS: Record<string, (...args: number[]) => number> = Object.assign(Object.create(null), {
	min: Math.min,
	max: Math.max,
	round: (value: number, digits = 0) => Math.round(value * 10 ** digits) / 10 ** digits,
	floor: Math.floor,
	ceil: Math.ceil,
	abs: Math.abs,
	sqrt: Math.sqrt,
	pow: Math.pow,
	clamp: (value: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, value)),
});

const VALUE_FUNCTIONS: Record<string, (...args: unknown[]) => FormulaValue> = Object.assign(Object.create(null), {
	includes: (target: unknown, item: unknown) => {
		if (item === undefined || item === null) return false;
		if (Array.isArray(target)) return target.includes(String(item));
		if (typeof target === 'string') return target.includes(String(item));
		return false;
	},
	count: (target: unknown) => (Array.isArray(target) || typeof target === 'string' ? target.length : 0),
});

const ALL_FUNCTION_NAMES = [...Object.keys(NUMERIC_FUNCTIONS), ...Object.keys(VALUE_FUNCTIONS)];

function unescapeString(raw: string): string {
	return raw.replace(/\\(["'\\nt])/g, (_, ch: string) => (ch === 'n' ? '\n' : ch === 't' ? '\t' : ch));
}

function tokenize(formula: string): Token[] {
	const tokens: Token[] = [];
	const pattern =
		/\s*(?:(\d+(?:\.\d+)?|\.\d+)|"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([A-Za-z_][\w]*)|(&&|\|\||\*\*|<=|>=|==|!=|[-+*/%(),?:<>!]))/y;
	let at = 0;
	while (at < formula.length) {
		if (!formula.slice(at).trim()) break;
		pattern.lastIndex = at;
		const match = pattern.exec(formula);
		if (!match) throw new Error(`Unexpected "${formula.slice(at).trim()[0]}" in the formula`);
		if (match[1] !== undefined) tokens.push({ kind: 'num', value: Number(match[1]) });
		else if (match[2] !== undefined) tokens.push({ kind: 'str', value: unescapeString(match[2]) });
		else if (match[3] !== undefined) tokens.push({ kind: 'str', value: unescapeString(match[3]) });
		else if (match[4] !== undefined) {
			if (match[4] === 'true') tokens.push({ kind: 'bool', value: true });
			else if (match[4] === 'false') tokens.push({ kind: 'bool', value: false });
			else tokens.push({ kind: 'name', value: match[4] });
		} else tokens.push({ kind: 'op', value: match[5] });
		at = pattern.lastIndex;
	}
	return tokens;
}

export type Expr =
	| { kind: 'num'; value: number }
	| { kind: 'str'; value: string }
	| { kind: 'bool'; value: boolean }
	| { kind: 'name'; name: string }
	| { kind: 'call'; name: string; args: Expr[] }
	| { kind: 'unary'; op: string; arg: Expr }
	| { kind: 'binary'; op: string; left: Expr; right: Expr }
	| { kind: 'if'; test: Expr; then: Expr; else: Expr };

const PRECEDENCE: Record<string, number> = {
	'||': 1,
	'&&': 2,
	'==': 3,
	'!=': 3,
	'<': 4,
	'<=': 4,
	'>': 4,
	'>=': 4,
	'+': 5,
	'-': 5,
	'*': 6,
	'/': 6,
	'%': 6,
	'**': 7,
};

/** Parses a formula such as `round(price * qty * (1 - discount / 100), 2)` or `plan == "pro" && seats >= 5`; throws with a reason when it can't. */
export function parseFormula(formula: string): Expr {
	if (formula.length > 500) throw new Error('A formula can be up to 500 characters');
	const tokens = tokenize(formula);
	let at = 0;
	let depth = 0;
	const enter = <T>(fn: () => T): T => {
		if (++depth > MAX_FORMULA_DEPTH) throw new Error('The formula nests too deeply');
		try {
			return fn();
		} finally {
			depth--;
		}
	};
	const peek = () => tokens[at];
	const take = (op?: string) => {
		const token = tokens[at];
		if (op && !(token?.kind === 'op' && token.value === op)) throw new Error(`Expected "${op}" in the formula`);
		at++;
		return token;
	};
	const primary = (): Expr =>
		enter(() => {
			const token = take();
			if (!token) throw new Error('The formula ends too soon');
			if (token.kind === 'num') return { kind: 'num', value: token.value };
			if (token.kind === 'str') return { kind: 'str', value: token.value };
			if (token.kind === 'bool') return { kind: 'bool', value: token.value };
			if (token.kind === 'name') {
				if (peek()?.kind === 'op' && peek()?.value === '(') {
					if (!Object.prototype.hasOwnProperty.call(NUMERIC_FUNCTIONS, token.value) && !Object.prototype.hasOwnProperty.call(VALUE_FUNCTIONS, token.value)) {
						throw new Error(`Unknown function ${token.value}; use ${ALL_FUNCTION_NAMES.join(', ')}`);
					}
					take('(');
					const args: Expr[] = [];
					if (!(peek()?.kind === 'op' && peek()?.value === ')')) {
						args.push(conditional());
						while (peek()?.kind === 'op' && peek()?.value === ',') {
							take(',');
							args.push(conditional());
						}
					}
					take(')');
					return { kind: 'call', name: token.value, args };
				}
				return { kind: 'name', name: token.value };
			}
			if (token.value === '(') {
				const inner = conditional();
				take(')');
				return inner;
			}
			if (token.value === '-' || token.value === '+' || token.value === '!') return { kind: 'unary', op: token.value, arg: binary(7) };
			throw new Error(`Unexpected "${token.value}" in the formula`);
		});
	const binary = (min: number): Expr => {
		let left = primary();
		for (;;) {
			const token = peek();
			if (token?.kind !== 'op') return left;
			const precedence = PRECEDENCE[token.value];
			if (precedence === undefined || precedence < min) return left;
			take();
			// ** groups to the right; the rest to the left.
			const right = binary(token.value === '**' ? precedence : precedence + 1);
			left = { kind: 'binary', op: token.value, left, right };
		}
	};
	const conditional = (): Expr =>
		enter(() => {
			const test = binary(1);
			if (peek()?.kind === 'op' && peek()?.value === '?') {
				take('?');
				const then = conditional();
				take(':');
				return { kind: 'if', test, then, else: conditional() };
			}
			return test;
		});
	const expr = conditional();
	if (at < tokens.length) throw new Error('The formula has more after its end');
	return expr;
}

export function formulaNames(expr: Expr): string[] {
	switch (expr.kind) {
		case 'num':
		case 'str':
		case 'bool':
			return [];
		case 'name':
			return [expr.name];
		case 'call':
			return expr.args.flatMap(formulaNames);
		case 'unary':
			return formulaNames(expr.arg);
		case 'binary':
			return [...formulaNames(expr.left), ...formulaNames(expr.right)];
		case 'if':
			return [...formulaNames(expr.test), ...formulaNames(expr.then), ...formulaNames(expr.else)];
	}
}

export type FormulaValue = string | number | boolean | undefined;

function isTruthy(value: unknown): boolean {
	if (typeof value === 'boolean') return value;
	if (typeof value === 'number') return Number.isFinite(value) && value !== 0;
	if (typeof value === 'string') return value.length > 0;
	if (Array.isArray(value)) return value.length > 0;
	return false;
}

function equalsValue(a: unknown, b: unknown): boolean {
	if (a === undefined || a === null || b === undefined || b === null) return false;
	if (typeof a === 'boolean' && typeof b === 'boolean') return a === b;
	if (typeof a === 'boolean' || typeof b === 'boolean') return numberOf(a) === numberOf(b);
	if (typeof a === 'number' && typeof b === 'number') return a === b;
	if (typeof a === 'string' && typeof b === 'string') return a === b;
	const na = numberOf(a);
	const nb = numberOf(b);
	return Number.isFinite(na) && Number.isFinite(nb) ? na === nb : false;
}

function rawLookup(values: Record<string, unknown>, name: string): unknown {
	if (RESERVED_NAMES.has(name) || !Object.prototype.hasOwnProperty.call(values, name)) return undefined;
	return values[name];
}

function evalRaw(expr: Expr, values: Record<string, unknown>): unknown {
	switch (expr.kind) {
		case 'num':
			return expr.value;
		case 'str':
			return expr.value;
		case 'bool':
			return expr.value;
		case 'name':
			return rawLookup(values, expr.name);
		case 'call':
			if (Object.prototype.hasOwnProperty.call(VALUE_FUNCTIONS, expr.name)) {
				return VALUE_FUNCTIONS[expr.name](...expr.args.map((arg) => evalRaw(arg, values)));
			}
			return NUMERIC_FUNCTIONS[expr.name](...expr.args.map((arg) => numberOf(evalRaw(arg, values))));
		case 'unary': {
			const value = evalRaw(expr.arg, values);
			if (expr.op === '!') return !isTruthy(value);
			return expr.op === '-' ? -numberOf(value) : numberOf(value);
		}
		case 'if':
			return isTruthy(evalRaw(expr.test, values)) ? evalRaw(expr.then, values) : evalRaw(expr.else, values);
		case 'binary': {
			if (expr.op === '&&') return isTruthy(evalRaw(expr.left, values)) && isTruthy(evalRaw(expr.right, values));
			if (expr.op === '||') return isTruthy(evalRaw(expr.left, values)) || isTruthy(evalRaw(expr.right, values));
			const left = evalRaw(expr.left, values);
			const right = evalRaw(expr.right, values);
			if (expr.op === '==') return equalsValue(left, right);
			if (expr.op === '!=') return !equalsValue(left, right);
			const a = numberOf(left);
			const b = numberOf(right);
			switch (expr.op) {
				case '+':
					return a + b;
				case '-':
					return a - b;
				case '*':
					return a * b;
				case '/':
					return a / b;
				case '%':
					return a % b;
				case '**':
					return a ** b;
				case '<':
					return a < b;
				case '<=':
					return a <= b;
				case '>':
					return a > b;
				default:
					return a >= b;
			}
		}
	}
}

export function evaluateAny(expr: Expr, values: Record<string, unknown>): FormulaValue {
	const result = evalRaw(expr, values);
	if (typeof result === 'string' || typeof result === 'number' || typeof result === 'boolean') return result;
	return undefined;
}

export function evaluateCondition(expr: Expr, values: Record<string, unknown>): boolean {
	return isTruthy(evalRaw(expr, values));
}

export function evaluate(expr: Expr, values: Record<string, unknown>): number {
	return numberOf(evalRaw(expr, values));
}

export function isNodeVisible(node: UiNode, values: Record<string, unknown>): boolean {
	if (!node.when) return true;
	try {
		return evaluateCondition(parseFormula(node.when), values);
	} catch {
		return true;
	}
}

/** What an input counts as in a formula: a number, a toggle's 1 or 0, a choice's option value when it is numeric. */
export function numberOf(value: unknown): number {
	if (typeof value === 'number') return value;
	if (typeof value === 'boolean') return value ? 1 : 0;
	if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value))) return Number(value);
	return Number.NaN;
}

/* Text: what the card says, for the agent (the tool's result), for Copy response and for screen readers. */

export function formatValue(value: UiCell | undefined, format: UiFormat = 'text'): string {
	if (value === null || value === undefined || value === '') return '';
	if (typeof value === 'boolean') return value ? 'Yes' : 'No';
	const number = typeof value === 'number' ? value : Number(value);
	if (format === 'text' || !Number.isFinite(number)) return String(value);
	switch (format) {
		case 'percent':
			return `${(Math.abs(number) <= 1 && !Number.isInteger(number) ? number * 100 : number).toLocaleString('en-US', { maximumFractionDigits: 1 })}%`;
		case 'currency':
			return number.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: Math.abs(number) < 1 ? 4 : 2 });
		case 'duration': {
			if (number < 1000) return `${Math.round(number)} ms`;
			if (number < 60_000) return `${(number / 1000).toLocaleString('en-US', { maximumFractionDigits: 1 })} s`;
			return `${Math.floor(number / 60_000)} min ${Math.round((number % 60_000) / 1000)} s`;
		}
		default:
			return number.toLocaleString('en-US', { maximumFractionDigits: 2 });
	}
}

export const optionValue = (option: UiOption) => option.value ?? option.label;
export const tabValue = (tab: UiTab) => tab.value ?? tab.label;

function nodeText(node: UiNode, depth: number): string[] {
	const pad = '  '.repeat(Math.max(0, depth - 1));
	const inner = (children: UiNode[]) => children.flatMap((child) => nodeText(child, depth + 1));
	switch (node.type) {
		case 'card':
			return [`${pad}${node.title ? `## ${node.title}` : ''}${node.caption ? ` (${node.caption})` : ''}`.trimEnd(), ...inner(node.children)].filter((line) => line.trim());
		case 'row':
		case 'col':
			return node.children.flatMap((child) => nodeText(child, depth));
		case 'tabs':
			return node.tabs.flatMap((tab) => [`${pad}[Tab: ${tab.label}]`, ...inner(tab.children)]);
		case 'details':
			return [`${pad}Details "${node.summary}":`, ...inner(node.children)];
		case 'divider':
			return [];
		case 'text':
			return [`${pad}${node.text}`];
		case 'stat':
			return [`${pad}${node.label}: ${formatValue(node.value, node.format)}${node.change ? ` (${node.change})` : ''}`];
		case 'badge':
			return [`${pad}[${node.label}]`];
		case 'list':
			return node.items.map((item, index) => `${pad}${node.ordered ? `${index + 1}.` : '-'} ${item}`);
		case 'code':
			return [`${pad}\`\`\`${node.language ?? ''}`, node.code, `${pad}\`\`\``];
		case 'diff':
			return [`${pad}Diff${node.path ? ` of ${node.path}` : ''}:`, node.patch];
		case 'file':
			return [`${pad}${node.label ? `${node.label}: ` : ''}${node.path}${node.line ? `:${node.line}` : ''}`];
		case 'image':
			return [`${pad}Image ${node.path}${node.alt ? ` (${node.alt})` : ''}`];
		case 'table': {
			const shown = node.rows.slice(0, 20);
			const lines = [
				`${pad}| ${node.columns.map((column) => column.label ?? column.key).join(' | ')} |`,
				`${pad}|${node.columns.map(() => ' --- |').join('')}`,
				...shown.map((row) => `${pad}| ${node.columns.map((column) => formatValue(row[column.key], column.format)).join(' | ')} |`),
			];
			if (node.rows.length > shown.length) lines.push(`${pad}(${node.rows.length - shown.length} more rows)`);
			return lines;
		}
		case 'chart':
			return [
				`${pad}${node.kind} chart${node.title ? ` "${node.title}"` : ''} of ${node.series.map((series) => series.label ?? series.key).join(', ')} by ${node.x}, ${node.data.length} points`,
			];
		case 'progress':
			return [`${pad}${node.label}: ${node.value} of ${node.max ?? 100}`];
		case 'timeline':
			return node.items.map((item) => `${pad}- ${item.title}${item.time ? ` (${item.time})` : ''}${item.state ? ` [${item.state}]` : ''}${item.detail ? `: ${item.detail}` : ''}`);
		case 'value':
			return [`${pad}${node.label} = ${node.formula}`];
		case 'button':
			return [`${pad}[Button: ${node.label}]`];
		case 'choice':
		case 'select':
			return [`${pad}${node.label ?? node.name}: ${node.options.map((option) => option.label).join(' / ')}`];
		case 'text_input':
			return [`${pad}${node.label ?? node.name}: text field`];
		case 'number':
			return [`${pad}${node.label ?? node.name}: ${node.slider ? 'slider' : 'number'}${node.min !== undefined || node.max !== undefined ? ` ${node.min ?? ''}–${node.max ?? ''}` : ''}${node.value !== undefined ? `, now ${node.value}` : ''}`];
		case 'toggle':
			return [`${pad}${node.label}: ${node.value ? 'on' : 'off'}`];
		case 'form':
			return [`${pad}Form "${node.title}":`, ...inner(node.children), `${pad}[Button: ${node.submit ?? 'Submit'}]`];
	}
}

export function specText(spec: UiSpec): string {
	return [spec.title ? `## ${spec.title}` : '', ...spec.children.flatMap((node) => nodeText(node, 1))].filter(Boolean).join('\n');
}

/* What pressing something sends: the user's next message, in their words as far as possible. */

export function buttonMessage(node: Extract<UiNode, { type: 'button' }>): string {
	return node.message?.trim() || node.label;
}

export function inputText(node: UiNode, value: unknown): string {
	if (node.type === 'choice' || node.type === 'select') {
		const hasEmpty = node.options.some((option) => optionValue(option) === '');
		const chosen = Array.isArray(value)
			? value
			: value === undefined || value === null || (value === '' && !hasEmpty)
				? []
				: [value];
		return chosen.map((item) => node.options.find((option) => optionValue(option) === item)?.label ?? String(item)).join(', ') || 'none';
	}
	if (node.type === 'tabs') {
		const match =
			value !== undefined && value !== null
				? node.tabs.find((tab) => tabValue(tab) === String(value))
				: undefined;
		return (match ?? node.tabs[0])?.label ?? 'none';
	}
	if (node.type === 'chart') return value === undefined || value === null || value === '' ? 'none' : String(value);
	if (node.type === 'toggle') return value ? 'on' : 'off';
	if (value === undefined || value === null || value === '') return 'blank';
	return String(value);
}

export function isDetailsOpen(
	node: Extract<UiNode, { type: 'details' }>,
	details?: Record<string, boolean>,
	path = '',
): boolean {
	if (details && path && Object.prototype.hasOwnProperty.call(details, path)) {
		return Boolean(details[path]);
	}
	return Boolean(node.open);
}

export function activeTabIndex(
	node: Extract<UiNode, { type: 'tabs' }>,
	values: Record<string, unknown>,
	tabs?: Record<string, number>,
	path = '',
): number {
	if (node.tabs.length === 0) return -1;
	let index = -1;
	if (node.name) {
		const current = rawLookup(values, node.name);
		if (current !== undefined && current !== null) {
			index = node.tabs.findIndex((tab) => tabValue(tab) === String(current));
		}
	}
	if (index < 0 && tabs && path && Object.prototype.hasOwnProperty.call(tabs, path)) {
		const saved = tabs[path];
		if (typeof saved === 'number' && Number.isInteger(saved)) index = saved;
	}
	return Math.min(node.tabs.length - 1, Math.max(0, index < 0 ? 0 : index));
}

function walkVisible(
	nodes: UiNode[],
	values: Record<string, unknown>,
	visit: (node: UiNode, activeTab?: UiTab) => void,
	tabs?: Record<string, number>,
	details?: Record<string, boolean>,
	path = '',
): void {
	for (let i = 0; i < nodes.length; i++) {
		const node = nodes[i];
		if (!isNodeVisible(node, values)) continue;
		const nextPath = path ? `${path}.${i}` : String(i);
		if (node.type === 'tabs') {
			const active = activeTabIndex(node, values, tabs, nextPath);
			const tab = active >= 0 ? node.tabs[active] : undefined;
			visit(node, tab);
			if (tab) walkVisible(tab.children, values, visit, tabs, details, `${nextPath}.${active}`);
			continue;
		}
		visit(node);
		if (node.type === 'details') {
			if (isDetailsOpen(node, details, nextPath)) {
				walkVisible(node.children, values, visit, tabs, details, nextPath);
			}
			continue;
		}
		walkVisible(childrenOf(node), values, visit, tabs, details, nextPath);
	}
}

export function formMessage(
	node: Extract<UiNode, { type: 'form' }>,
	values: Record<string, unknown>,
	options?: { tabs?: Record<string, number>; details?: Record<string, boolean>; path?: string },
): string {
	const lines: string[] = [];
	walkVisible(
		node.children,
		values,
		(child, activeTab) => {
			const name = nodeInputName(child);
			if (!name) return;
			const label = ('label' in child && child.label) || ('title' in child && child.title) || name;
			if (child.type === 'tabs') {
				lines.push(`- ${label}: ${activeTab?.label ?? 'none'}`);
				return;
			}
			const raw = rawLookup(values, name);
			const resolved = child.type === 'chart' && raw === undefined ? child.selected : raw;
			lines.push(`- ${label}: ${inputText(child, resolved)}`);
		},
		options?.tabs,
		options?.details,
		options?.path ?? '',
	);
	return `Submitted "${node.title}"${lines.length ? `:\n${lines.join('\n')}` : ''}`;
}

/* Partial-JSON streaming and safe runtime sanitization for show cards. */

const TONES = new Set<UiTone>(['neutral', 'accent', 'success', 'warning', 'danger']);
const FORMATS = new Set<UiFormat>(['text', 'number', 'percent', 'currency', 'duration']);
const CHART_KINDS = new Set(['bar', 'stacked-bar', 'horizontal-bar', 'line', 'area', 'donut']);
const TIMELINE_STATES = new Set(['done', 'active', 'pending', 'failed']);
const ROW_ALIGNS = new Set(['start', 'center', 'end', 'stretch']);
const ROW_GAPS = new Set(['sm', 'md', 'lg']);
const VALID_NAME = /^[A-Za-z_]\w{0,39}$/;

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const optString = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);
const optTone = (value: unknown): UiTone | undefined => (typeof value === 'string' && TONES.has(value as UiTone) ? (value as UiTone) : undefined);
const optFormat = (value: unknown): UiFormat | undefined => (typeof value === 'string' && FORMATS.has(value as UiFormat) ? (value as UiFormat) : undefined);
const safeName = (value: unknown): string | null => (typeof value === 'string' && VALID_NAME.test(value) && !RESERVED_NAMES.has(value) ? value : null);

function sanitizeOptions(raw: unknown): UiOption[] {
	if (!Array.isArray(raw)) return [];
	const out: UiOption[] = [];
	for (const item of raw) {
		if (!isRecord(item) || typeof item.label !== 'string' || !item.label) continue;
		out.push({
			label: item.label,
			...(typeof item.value === 'string' ? { value: item.value } : {}),
			...(typeof item.detail === 'string' ? { detail: item.detail } : {}),
		});
		if (out.length >= UI_LIMITS.options) break;
	}
	return out;
}

function sanitizeCellRow(raw: unknown): Record<string, UiCell> | null {
	if (!isRecord(raw)) return null;
	const row: Record<string, UiCell> = {};
	for (const [key, value] of Object.entries(raw)) {
		if (RESERVED_NAMES.has(key)) continue;
		if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') row[key] = value;
	}
	return row;
}

function sanitizeNode(raw: unknown, streaming: boolean, depth: number): UiNode | null {
	if (!isRecord(raw) || typeof raw.type !== 'string' || depth > UI_LIMITS.depth + 2) return null;
	const when = typeof raw.when === 'string' && raw.when.trim() ? raw.when : undefined;
	if (when) {
		try {
			parseFormula(when);
		} catch {
			if (streaming) return null;
		}
	}
	const base: UiBase = when ? { when } : {};
	const sanitizeList = (value: unknown) =>
		Array.isArray(value) ? value.map((item) => sanitizeNode(item, streaming, depth + 1)).filter((item): item is UiNode => item !== null) : [];

	switch (raw.type) {
		case 'card': {
			const children = sanitizeList(raw.children);
			const title = optString(raw.title);
			const caption = optString(raw.caption);
			if (streaming && !title && children.length === 0) return null;
			return { ...base, type: 'card', ...(title ? { title } : {}), ...(caption ? { caption } : {}), children };
		}
		case 'row': {
			const children = sanitizeList(raw.children);
			if (streaming && children.length === 0) return null;
			const columns = raw.columns === 2 || raw.columns === 3 || raw.columns === 4 ? raw.columns : undefined;
			const align = typeof raw.align === 'string' && ROW_ALIGNS.has(raw.align) ? (raw.align as 'start' | 'center' | 'end' | 'stretch') : undefined;
			const gap = typeof raw.gap === 'string' && ROW_GAPS.has(raw.gap) ? (raw.gap as 'sm' | 'md' | 'lg') : undefined;
			return { ...base, type: 'row', ...(columns ? { columns } : {}), ...(align ? { align } : {}), ...(gap ? { gap } : {}), children };
		}
		case 'col': {
			const children = sanitizeList(raw.children);
			if (streaming && children.length === 0) return null;
			return { ...base, type: 'col', children };
		}
		case 'tabs': {
			if (!Array.isArray(raw.tabs)) return null;
			const tabs: UiTab[] = [];
			for (const entry of raw.tabs) {
				if (!isRecord(entry) || typeof entry.label !== 'string' || !entry.label) continue;
				tabs.push({
					label: entry.label,
					...(typeof entry.value === 'string' ? { value: entry.value } : {}),
					children: sanitizeList(entry.children),
				});
				if (tabs.length >= UI_LIMITS.tabs) break;
			}
			if (tabs.length === 0) return null;
			const name = safeName(raw.name) ?? undefined;
			const label = optString(raw.label);
			return { ...base, type: 'tabs', ...(name ? { name } : {}), ...(label ? { label } : {}), tabs };
		}
		case 'details': {
			if (typeof raw.summary !== 'string' || !raw.summary) return null;
			const children = sanitizeList(raw.children);
			if (streaming && children.length === 0) return null;
			return { ...base, type: 'details', summary: raw.summary, ...(typeof raw.open === 'boolean' ? { open: raw.open } : {}), children };
		}
		case 'divider':
			return { ...base, type: 'divider' };
		case 'text':
			if (typeof raw.text !== 'string' || (streaming && !raw.text)) return null;
			return { ...base, type: 'text', text: raw.text, ...(typeof raw.muted === 'boolean' ? { muted: raw.muted } : {}) };
		case 'stat':
			if (typeof raw.label !== 'string' || !raw.label || (typeof raw.value !== 'string' && (typeof raw.value !== 'number' || !Number.isFinite(raw.value)))) return null;
			return {
				...base,
				type: 'stat',
				label: raw.label,
				value: raw.value,
				...(typeof raw.change === 'string' ? { change: raw.change } : {}),
				...(optTone(raw.tone) ? { tone: optTone(raw.tone) } : {}),
				...(optFormat(raw.format) ? { format: optFormat(raw.format) } : {}),
			};
		case 'badge':
			if (typeof raw.label !== 'string' || !raw.label) return null;
			return { ...base, type: 'badge', label: raw.label, ...(optTone(raw.tone) ? { tone: optTone(raw.tone) } : {}) };
		case 'list': {
			if (!Array.isArray(raw.items)) return null;
			const items = raw.items.filter((item): item is string => typeof item === 'string' && item.length > 0);
			if (streaming && items.length === 0) return null;
			return { ...base, type: 'list', items, ...(typeof raw.ordered === 'boolean' ? { ordered: raw.ordered } : {}) };
		}
		case 'code':
			if (typeof raw.code !== 'string') return null;
			return { ...base, type: 'code', code: raw.code, ...(typeof raw.language === 'string' ? { language: raw.language } : {}) };
		case 'diff':
			if (typeof raw.patch !== 'string' || (streaming && !raw.patch)) return null;
			return { ...base, type: 'diff', patch: raw.patch, ...(typeof raw.path === 'string' ? { path: raw.path } : {}) };
		case 'file':
			if (typeof raw.path !== 'string' || !raw.path) return null;
			return {
				...base,
				type: 'file',
				path: raw.path,
				...(typeof raw.line === 'number' && Number.isInteger(raw.line) && raw.line >= 1 ? { line: raw.line } : {}),
				...(typeof raw.label === 'string' ? { label: raw.label } : {}),
			};
		case 'image':
			if (typeof raw.path !== 'string' || !raw.path) return null;
			return { ...base, type: 'image', path: raw.path, ...(typeof raw.alt === 'string' ? { alt: raw.alt } : {}) };
		case 'table': {
			if (!Array.isArray(raw.columns)) return null;
			const columns = raw.columns
				.filter((col): col is Record<string, unknown> => isRecord(col) && typeof col.key === 'string' && col.key.length > 0)
				.map((col) => ({
					key: col.key as string,
					...(typeof col.label === 'string' ? { label: col.label } : {}),
					...(optFormat(col.format) ? { format: optFormat(col.format) } : {}),
					...(col.align === 'left' || col.align === 'right' ? { align: col.align as 'left' | 'right' } : {}),
				}));
			if (columns.length === 0) return null;
			const rows = Array.isArray(raw.rows) ? raw.rows.map(sanitizeCellRow).filter((row): row is Record<string, UiCell> => row !== null) : [];
			return { ...base, type: 'table', columns, rows };
		}
		case 'chart': {
			if (typeof raw.kind !== 'string' || !CHART_KINDS.has(raw.kind) || typeof raw.x !== 'string' || !raw.x || !Array.isArray(raw.series) || !Array.isArray(raw.data)) {
				return null;
			}
			const series = raw.series
				.filter((s): s is Record<string, unknown> => isRecord(s) && typeof s.key === 'string' && s.key.length > 0)
				.slice(0, UI_LIMITS.series)
				.map((s) => ({ key: s.key as string, ...(typeof s.label === 'string' ? { label: s.label } : {}) }));
			if (series.length === 0) return null;
			const rawRows = raw.data.map(sanitizeCellRow).filter((row): row is Record<string, UiCell> => row !== null);
			const data = streaming
				? rawRows.filter((row) => row[raw.x as string] !== undefined && series.some((s) => row[s.key] !== undefined && row[s.key] !== null))
				: rawRows;
			if (data.length === 0) return null;
			const name = safeName(raw.name) ?? undefined;
			return {
				...base,
				type: 'chart',
				kind: raw.kind as Extract<UiNode, { type: 'chart' }>['kind'],
				...(typeof raw.title === 'string' ? { title: raw.title } : {}),
				x: raw.x,
				series,
				data,
				...(optFormat(raw.format) ? { format: optFormat(raw.format) } : {}),
				...(name ? { name } : {}),
				...(typeof raw.selected === 'string' ? { selected: raw.selected } : {}),
			};
		}
		case 'progress':
			if (typeof raw.label !== 'string' || !raw.label || typeof raw.value !== 'number' || !Number.isFinite(raw.value)) return null;
			return {
				...base,
				type: 'progress',
				label: raw.label,
				value: raw.value,
				...(typeof raw.max === 'number' && Number.isFinite(raw.max) && raw.max > 0 ? { max: raw.max } : {}),
				...(optTone(raw.tone) ? { tone: optTone(raw.tone) } : {}),
			};
		case 'timeline': {
			if (!Array.isArray(raw.items)) return null;
			const items = raw.items
				.filter((item): item is Record<string, unknown> => isRecord(item) && typeof item.title === 'string' && item.title.length > 0)
				.map((item) => ({
					title: item.title as string,
					...(typeof item.time === 'string' ? { time: item.time } : {}),
					...(typeof item.detail === 'string' ? { detail: item.detail } : {}),
					...(typeof item.state === 'string' && TIMELINE_STATES.has(item.state) ? { state: item.state as 'done' | 'active' | 'pending' | 'failed' } : {}),
				}));
			if (items.length === 0) return null;
			return { ...base, type: 'timeline', items };
		}
		case 'value':
			if (typeof raw.label !== 'string' || !raw.label || typeof raw.formula !== 'string' || !raw.formula) return null;
			if (streaming) {
				try {
					parseFormula(raw.formula);
				} catch {
					return null;
				}
			}
			return {
				...base,
				type: 'value',
				label: raw.label,
				formula: raw.formula,
				...(optFormat(raw.format) ? { format: optFormat(raw.format) } : {}),
				...(optTone(raw.tone) ? { tone: optTone(raw.tone) } : {}),
			};
		case 'button':
			if (typeof raw.label !== 'string' || !raw.label) return null;
			return {
				...base,
				type: 'button',
				label: raw.label,
				...(typeof raw.message === 'string' ? { message: raw.message } : {}),
				...(typeof raw.primary === 'boolean' ? { primary: raw.primary } : {}),
			};
		case 'choice': {
			const name = safeName(raw.name);
			const options = sanitizeOptions(raw.options);
			if (!name || options.length === 0) return null;
			const value =
				typeof raw.value === 'string'
					? raw.value
					: Array.isArray(raw.value)
						? raw.value.filter((item): item is string => typeof item === 'string')
						: undefined;
			return {
				...base,
				type: 'choice',
				name,
				...(typeof raw.label === 'string' ? { label: raw.label } : {}),
				options,
				...(typeof raw.multiple === 'boolean' ? { multiple: raw.multiple } : {}),
				...(value !== undefined ? { value } : {}),
			};
		}
		case 'select': {
			const name = safeName(raw.name);
			const options = sanitizeOptions(raw.options);
			if (!name || options.length === 0) return null;
			return {
				...base,
				type: 'select',
				name,
				...(typeof raw.label === 'string' ? { label: raw.label } : {}),
				options,
				...(typeof raw.value === 'string' ? { value: raw.value } : {}),
			};
		}
		case 'text_input': {
			const name = safeName(raw.name);
			if (!name) return null;
			return {
				...base,
				type: 'text_input',
				name,
				...(typeof raw.label === 'string' ? { label: raw.label } : {}),
				...(typeof raw.placeholder === 'string' ? { placeholder: raw.placeholder } : {}),
				...(typeof raw.multiline === 'boolean' ? { multiline: raw.multiline } : {}),
				...(typeof raw.value === 'string' ? { value: raw.value } : {}),
			};
		}
		case 'number': {
			const name = safeName(raw.name);
			if (!name) return null;
			return {
				...base,
				type: 'number',
				name,
				...(typeof raw.label === 'string' ? { label: raw.label } : {}),
				...(typeof raw.value === 'number' && Number.isFinite(raw.value) ? { value: raw.value } : {}),
				...(typeof raw.min === 'number' && Number.isFinite(raw.min) ? { min: raw.min } : {}),
				...(typeof raw.max === 'number' && Number.isFinite(raw.max) ? { max: raw.max } : {}),
				...(typeof raw.step === 'number' && Number.isFinite(raw.step) && raw.step > 0 ? { step: raw.step } : {}),
				...(typeof raw.slider === 'boolean' ? { slider: raw.slider } : {}),
			};
		}
		case 'toggle': {
			const name = safeName(raw.name);
			if (!name || typeof raw.label !== 'string' || !raw.label) return null;
			return { ...base, type: 'toggle', name, label: raw.label, ...(typeof raw.value === 'boolean' ? { value: raw.value } : {}) };
		}
		case 'form': {
			if (typeof raw.title !== 'string' || !raw.title) return null;
			const children = sanitizeList(raw.children);
			if (streaming && children.length === 0) return null;
			return { ...base, type: 'form', title: raw.title, ...(typeof raw.submit === 'string' ? { submit: raw.submit } : {}), children };
		}
		default:
			return null;
	}
}

/** Validates and cleans a tool's input for rendering; safe for both historical and partially-streamed inputs. */
export function sanitizeShowSpec(input: unknown, { streaming = false }: { streaming?: boolean } = {}): UiSpec | null {
	if (!isRecord(input) || !Array.isArray(input.children)) return null;
	const title = typeof input.title === 'string' ? input.title : undefined;
	const children = input.children.map((child) => sanitizeNode(child, streaming, 1)).filter((child): child is UiNode => child !== null);
	if (children.length === 0) return null;
	// A card holding one card would draw a frame in a frame: the inner one becomes the card.
	const only = children.length === 1 && children[0].type === 'card' && !children[0].when ? children[0] : null;
	if (only && !(title && only.title)) {
		const caption: UiNode[] = only.caption ? [{ type: 'text', text: only.caption, muted: true }] : [];
		const flattened = [...caption, ...only.children];
		if (flattened.length === 0) return null;
		return { title: title ?? only.title, children: flattened };
	}
	return { title, children };
}

function skipWs(text: string, start: number): number {
	let i = start;
	while (i < text.length) {
		const ch = text[i];
		if (ch !== ' ' && ch !== '\t' && ch !== '\n' && ch !== '\r') break;
		i++;
	}
	return i;
}

function readJsonString(text: string, start: number): { complete: boolean; value: string; next: number } {
	let escaped = false;
	for (let i = start + 1; i < text.length; i++) {
		const ch = text[i];
		if (escaped) {
			escaped = false;
			continue;
		}
		if (ch === '\\') {
			escaped = true;
			continue;
		}
		if (ch === '"') {
			const rawSlice = text.slice(start, i + 1);
			let value: string;
			try {
				value = JSON.parse(rawSlice) as string;
			} catch {
				value = text.slice(start + 1, i);
			}
			return { complete: true, value, next: i + 1 };
		}
	}
	return { complete: false, value: '', next: text.length };
}

function skipJsonValue(text: string, start: number): { complete: boolean; end: number } {
	const first = text[start];
	if (first === '"') {
		const str = readJsonString(text, start);
		return { complete: str.complete, end: str.next };
	}
	if (first === '{' || first === '[') {
		let depth = 1;
		let inString = false;
		let escaped = false;
		for (let i = start + 1; i < text.length; i++) {
			const ch = text[i];
			if (inString) {
				if (escaped) escaped = false;
				else if (ch === '\\') escaped = true;
				else if (ch === '"') inString = false;
				continue;
			}
			if (ch === '"') inString = true;
			else if (ch === '{' || ch === '[') depth++;
			else if (ch === '}' || ch === ']') {
				depth--;
				if (depth === 0) return { complete: true, end: i + 1 };
			}
		}
		return { complete: false, end: text.length };
	}
	let i = start;
	while (i < text.length) {
		const ch = text[i];
		if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === ',' || ch === '}' || ch === ']') break;
		i++;
	}
	return { complete: i < text.length, end: i };
}

function scanTopLevelCallTool(raw: string): { name: string | null; argsRaw: string | null } {
	let i = skipWs(raw, 0);
	if (raw[i] !== '{') return { name: null, argsRaw: null };
	i = skipWs(raw, i + 1);
	let name: string | null = null;
	let argsRaw: string | null = null;
	while (i < raw.length) {
		if (raw[i] === '}' || raw[i] !== '"') break;
		const key = readJsonString(raw, i);
		if (!key.complete) break;
		i = skipWs(raw, key.next);
		if (raw[i] !== ':') break;
		i = skipWs(raw, i + 1);
		if (i >= raw.length) break;
		if (key.value === 'name') {
			if (raw[i] === '"') {
				const val = readJsonString(raw, i);
				if (!val.complete) break;
				name = val.value;
				i = val.next;
			} else {
				const skipped = skipJsonValue(raw, i);
				if (!skipped.complete) break;
				i = skipped.end;
			}
		} else if (key.value === 'arguments') {
			const skipped = skipJsonValue(raw, i);
			if (raw[i] === '{') argsRaw = raw.slice(i, skipped.end);
			if (!skipped.complete) break;
			i = skipped.end;
		} else {
			const skipped = skipJsonValue(raw, i);
			if (!skipped.complete) break;
			i = skipped.end;
		}
		i = skipWs(raw, i);
		if (raw[i] === ',') {
			i = skipWs(raw, i + 1);
			continue;
		}
		break;
	}
	return { name, argsRaw };
}

/** Returns the top-level `"name"` string of a streaming `call_tool` payload once closed, ignoring nested fields. */
export function callToolName(raw: string): string | null {
	return scanTopLevelCallTool(raw).name;
}

/**
 * Extracts the raw `"arguments"` JSON slice from a streaming `call_tool` payload once top-level `"name": "show"` is complete.
 * Supports `"name"` appearing either before or after `"arguments"`.
 */
export function extractCallToolShowRaw(raw: string): string | null {
	const { name, argsRaw } = scanTopLevelCallTool(raw);
	return name === 'show' ? argsRaw : null;
}

/**
 * Closes a truncated JSON object prefix so completed nodes (and streaming text strings) can render progressively.
 * Drops unterminated trailing literals/numbers/keys so values never flash half-written digits (e.g. `2` before `250`).
 */
function repairPartialJson(raw: string): unknown {
	const input = raw.trimStart();
	if (!input.startsWith('{')) return null;

	type Frame = { kind: '{' | '['; start: number; lastSafeEnd: number; expectKey: boolean; inValue: boolean };
	const stack: Frame[] = [];
	let inString = false;
	let escaped = false;
	let stringStart = -1;
	let primitiveStart = -1;

	for (let i = 0; i < input.length; i++) {
		const ch = input[i];
		if (inString) {
			if (escaped) escaped = false;
			else if (ch === '\\') escaped = true;
			else if (ch === '"') {
				inString = false;
				const top = stack[stack.length - 1];
				if (top && top.kind === '{' && !top.inValue) {
					// Key finished; value still needed before safe.
				} else if (top) {
					top.lastSafeEnd = i + 1;
				}
			}
			continue;
		}

		if (primitiveStart !== -1 && (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === ',' || ch === '}' || ch === ']')) {
			const top = stack[stack.length - 1];
			if (top) top.lastSafeEnd = i;
			primitiveStart = -1;
		}

		if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') continue;

		if (ch === '"') {
			inString = true;
			stringStart = i;
			continue;
		}

		if (ch === '{' || ch === '[') {
			stack.push({ kind: ch, start: i, lastSafeEnd: i + 1, expectKey: ch === '{', inValue: false });
			continue;
		}

		if (ch === ':') {
			const top = stack[stack.length - 1];
			if (top && top.kind === '{') {
				top.inValue = true;
				top.expectKey = false;
			}
			continue;
		}

		if (ch === ',') {
			const top = stack[stack.length - 1];
			if (top) {
				top.lastSafeEnd = i;
				if (top.kind === '{') {
					top.inValue = false;
					top.expectKey = true;
				}
			}
			continue;
		}

		if (ch === '}' || ch === ']') {
			if (stack.length === 0) return null;
			const closed = stack.pop()!;
			if ((ch === '}' && closed.kind !== '{') || (ch === ']' && closed.kind !== '[')) return null;
			const parent = stack[stack.length - 1];
			if (parent) parent.lastSafeEnd = i + 1;
			continue;
		}

		if (primitiveStart === -1) primitiveStart = i;
	}

	if (stack.length === 0) return null;

	const top = stack[stack.length - 1];
	let prefix: string;
	if (inString) {
		const isValueString = top.kind === '[' || top.inValue;
		if (isValueString && stringStart >= 0) {
			// Strip incomplete escape sequences at the very end of the streaming string.
			let end = input.length;
			let slashes = 0;
			for (let k = end - 1; k >= stringStart + 1 && input[k] === '\\'; k--) slashes++;
			if (slashes % 2 === 1) end--;
			const tailUnicode = /\\u[0-9a-fA-F]{0,3}$/.exec(input.slice(stringStart + 1, end));
			if (tailUnicode) end -= tailUnicode[0].length;
			prefix = `${input.slice(0, end)}"`;
		} else {
			prefix = input.slice(0, top.lastSafeEnd);
		}
	} else {
		// Unterminated primitive/number or dangling comma/colon: rewind to the container's last complete entry.
		prefix = input.slice(0, top.lastSafeEnd);
	}

	// Trim any trailing comma left right before closing a container.
	prefix = prefix.replace(/,\s*$/, '');
	let closers = '';
	for (let i = stack.length - 1; i >= 0; i--) closers += stack[i].kind === '{' ? '}' : ']';

	try {
		return JSON.parse(prefix + closers);
	} catch {
		return null;
	}
}

/** Parses a complete or partial streaming `show` JSON string into renderable components without throwing. */
export function parsePartialShowSpec(raw: string): UiSpec | null {
	if (!raw || raw.length > UI_LIMITS.bytes + 2048) return null;
	try {
		return sanitizeShowSpec(JSON.parse(raw), { streaming: true });
	} catch {
		const repaired = repairPartialJson(raw);
		return repaired ? sanitizeShowSpec(repaired, { streaming: true }) : null;
	}
}

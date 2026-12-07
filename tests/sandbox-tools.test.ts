import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Sandbox } from '@flue/runtime';
import { isWholeImage, MAX_IMAGE_BYTES, sandboxTools } from '../src/flue/sandbox-tools.ts';

/** A PNG's signature, some data, and the IEND chunk that ends every PNG. */
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
const files: Record<string, Uint8Array> = {
	'notes.txt': new TextEncoder().encode('one\ntwo\n'),
	'../project-files/reference.png': png,
	'huge.jpg': new Uint8Array(MAX_IMAGE_BYTES + 1),
	'../outputs/screenshots/cut.png': png.subarray(0, 14),
};
const sandbox = {
	cwd: '/repo',
	readFile: async (path: string) => new TextDecoder().decode(files[path]),
	readFileBuffer: async (path: string) => files[path],
} as unknown as Sandbox;

function readTool(sees: boolean) {
	const described: string[] = [];
	const tools = sandboxTools({ sees: async () => sees, describe: async (_bytes, mimeType) => (described.push(mimeType), 'A diagram of three boxes.') })(sandbox, { subagents: {} });
	const read = tools.find((tool) => tool.name === 'read')!;
	return { tools, described, read: (path: string) => read.execute('call', { path }) };
}

test('read shows an image as a picture to a model that sees, and reads other files as text', async () => {
	const { tools, read } = readTool(true);
	assert.deepEqual(tools.map((tool) => tool.name), ['read', 'write', 'edit', 'bash', 'grep', 'glob']);
	const image = await read('../project-files/reference.png');
	assert.deepEqual(image.content[1], { type: 'image', data: Buffer.from(png).toString('base64'), mimeType: 'image/png' });
	const notes = await read('notes.txt');
	assert.equal(notes.content.length, 1);
	assert.match((notes.content[0] as { text: string }).text, /one\ntwo/);
	const huge = await read('huge.jpg');
	assert.match((huge.content[0] as { text: string }).text, /too large/);
});

test('read describes an image in words for a model that cannot see', async () => {
	const { read, described } = readTool(false);
	const image = await read('../project-files/reference.png');
	assert.equal(image.content.length, 1);
	assert.match((image.content[0] as { text: string }).text, /a vision model described it:\n\nA diagram of three boxes\./);
	assert.deepEqual(described, ['image/png']);
});

test('read never shows the model a picture cut short, which would fail every later call', async () => {
	const { read } = readTool(true);
	const cut = await read('../outputs/screenshots/cut.png');
	assert.equal(cut.content.length, 1);
	assert.match((cut.content[0] as { text: string }).text, /not a whole PNG \(14 bytes\).*Read it again/);
});

test('an image is whole only when it ends where its format says', () => {
	assert.equal(isWholeImage(png, 'image/png'), true);
	assert.equal(isWholeImage(png.subarray(0, png.length - 1), 'image/png'), false);
	assert.equal(isWholeImage(new Uint8Array([0xff, 0xd8, 1, 2, 0xff, 0xd9]), 'image/jpeg'), true);
	assert.equal(isWholeImage(new Uint8Array([0xff, 0xd8, 1, 2, 3]), 'image/jpeg'), false);
	assert.equal(isWholeImage(new Uint8Array([0x47, 0x49, 0x46, 1, 0x3b]), 'image/gif'), true);
	const webp = new Uint8Array(20);
	webp.set(new TextEncoder().encode('RIFF'), 0);
	new DataView(webp.buffer).setUint32(4, 12, true);
	webp.set(new TextEncoder().encode('WEBP'), 8);
	assert.equal(isWholeImage(webp, 'image/webp'), true);
	assert.equal(isWholeImage(webp.subarray(0, 16), 'image/webp'), false);
});

function editTool(start: Record<string, string>) {
	const disk = { ...start };
	const writes: string[] = [];
	const box = {
		cwd: '/repo',
		resolvePath: (path: string) => `/repo/${path}`,
		readFile: async (path: string) => {
			if (!(path in disk)) throw new Error(`no such file ${path}`);
			return disk[path];
		},
		writeFile: async (path: string, content: string) => {
			await new Promise((resolve) => setTimeout(resolve, 5));
			writes.push(path);
			disk[path] = content;
		},
	} as unknown as Sandbox;
	const tools = sandboxTools({ sees: async () => true, describe: async () => '' })(box, { subagents: {} });
	const edit = tools.find((tool) => tool.name === 'edit')!;
	const write = tools.find((tool) => tool.name === 'write')!;
	return { disk, writes, edit: (params: object) => edit.execute('call', params), write: (params: object) => write.execute('call', params) };
}

test('edit makes one change as before', async () => {
	const { disk, edit } = editTool({ 'a.ts': 'const a = 1;\nconst b = 2;\n' });
	const result = await edit({ path: 'a.ts', oldText: 'const a = 1;', newText: 'const a = 3;' });
	assert.equal(disk['a.ts'], 'const a = 3;\nconst b = 2;\n');
	assert.equal((result.content[0] as { text: string }).text, 'Successfully edited a.ts');
	await assert.rejects(edit({ path: 'a.ts', oldText: 'const', newText: 'let' }), /Found 2 occurrences/);
	await edit({ path: 'a.ts', oldText: 'const', newText: 'let', replaceAll: true });
	assert.equal(disk['a.ts'], 'let a = 3;\nlet b = 2;\n');
});

test('edit makes several changes to a file in one call, each on the text the one before left, and writes once', async () => {
	const { disk, writes, edit } = editTool({ 'a.ts': 'one\ntwo\nthree\n' });
	const result = await edit({
		path: 'a.ts',
		edits: [
			{ oldText: 'one', newText: 'uno' },
			{ oldText: 'uno\ntwo', newText: 'uno\ndos' },
			{ oldText: 'o', newText: '0', replaceAll: true },
		],
	});
	assert.equal(disk['a.ts'], 'un0\nd0s\nthree\n');
	assert.deepEqual(writes, ['a.ts']);
	assert.equal((result.content[0] as { text: string }).text, 'Successfully edited a.ts (3 edits)');
	assert.deepEqual(result.details, { path: 'a.ts', edits: 3, replacements: 4 });
});

test('edit changes nothing when one of its changes does not fit, and says which', async () => {
	const { disk, writes, edit } = editTool({ 'a.ts': 'one\ntwo\n' });
	await assert.rejects(
		edit({ path: 'a.ts', edits: [{ oldText: 'one', newText: '1' }, { oldText: 'three', newText: '3' }] }),
		/^Error: Edit 2 of 2: Could not find the exact text in a\.ts.*No changes made\.$/,
	);
	await assert.rejects(edit({ path: 'a.ts', edits: [{ oldText: '', newText: 'x' }] }), /oldText must be a non-empty string/);
	await assert.rejects(edit({ path: 'a.ts' }), /Give oldText and newText, or a list of edits/);
	assert.equal(disk['a.ts'], 'one\ntwo\n');
	assert.deepEqual(writes, []);
});

test('edits and writes to one file in the same step wait for each other, so none is lost', async () => {
	const { disk, edit, write } = editTool({ 'a.ts': 'a b c' });
	await Promise.all([
		edit({ path: 'a.ts', oldText: 'a', newText: 'A' }),
		edit({ path: 'a.ts', edits: [{ oldText: 'b', newText: 'B' }] }),
		edit({ path: 'a.ts', oldText: 'c', newText: 'C' }),
	]);
	assert.equal(disk['a.ts'], 'A B C');
	await Promise.all([write({ path: 'a.ts', content: 'x y' }), edit({ path: 'a.ts', oldText: 'y', newText: 'Y' })]);
	assert.equal(disk['a.ts'], 'x Y');
});

test('an edit one tab too deep on every line still lands, at the file\'s own indentation, and says so', async () => {
	// Prod, Nov 2026: Devin's oldText for a line read as `133→\t\t\t\t<Kbd …` had five tabs to the file's four.
	const file = 'function Header() {\n\treturn (\n\t\t<div>\n\t\t\t<Kbd keys="esc" />\n\t\t</div>\n\t);\n}\n';
	const { disk, edit } = editTool({ 'a.tsx': file });
	const result = await edit({ path: 'a.tsx', oldText: '\t\t\t\t<Kbd keys="esc" />\n\t\t\t</div>', newText: '\t\t\t\t<Expand />\n\t\t\t\t<Kbd keys="esc" />\n\t\t\t</div>' });
	assert.equal(disk['a.tsx'], 'function Header() {\n\treturn (\n\t\t<div>\n\t\t\t<Expand />\n\t\t\t<Kbd keys="esc" />\n\t\t</div>\n\t);\n}\n');
	assert.match((result.content[0] as { text: string }).text, /^Successfully edited a\.tsx\nits oldText matched only with one tab less indentation on each line; newText was shifted the same way/);
});

test('an edit that copied read\'s line numbers still lands', async () => {
	const { disk, edit } = editTool({ 'a.ts': 'const a = 1;\nconst b = 2;\n' });
	await edit({ path: 'a.ts', edits: [{ oldText: '2→const b = 2;', newText: '2→const b = 3;' }] });
	assert.equal(disk['a.ts'], 'const a = 1;\nconst b = 3;\n');
});

test('a shifted oldText is taken only when it names one place', async () => {
	const { disk, edit } = editTool({ 'a.ts': '\t\tx();\n\ty();\n\t\tx();\n' });
	await assert.rejects(edit({ path: 'a.ts', oldText: '\t\t\tx();', newText: 'z();' }), /Could not find the exact text/);
	await assert.rejects(edit({ path: 'a.ts', oldText: '\t\t\t\tx();', newText: 'z();' }), /Could not find the exact text/);
	assert.equal(disk['a.ts'], '\t\tx();\n\ty();\n\t\tx();\n');
	await edit({ path: 'a.ts', oldText: '\t\ty();\n\t\t\tx();', newText: '\t\ty();\n\t\t\tz();' });
	assert.equal(disk['a.ts'], '\t\tx();\n\ty();\n\t\tz();\n');
});

test('a miss shows where the file has the text, or which earlier edit in the call took it', async () => {
	const { edit } = editTool({ 'a.tsx': 'render(<Page />);\nview.rerender(<Page />);\n' });
	await assert.rejects(
		edit({ path: 'a.tsx', edits: [{ oldText: 'render(<Page />)', newText: 'show()', replaceAll: true }, { oldText: 'view.rerender(<Page />);', newText: 'view.rerender(show());' }] }),
		/Edit 2 of 2: .*The file had this text, but edit 1 of this call changed it \(its replaceAll matched here too\)/,
	);
	await assert.rejects(edit({ path: 'a.tsx', oldText: 'view.rerender(<Page />)  ;', newText: '' }), /Its first line is line 2 of the file, which reads:\n2→view\.rerender\(<Page \/>\);/);
});

test('edit preserves CRLF endings across single edits, replaceAll, and duplicate line errors', async () => {
	const files = { 'win.ts': 'const a = 1;\r\nconst b = 2;\r\nconst a = 1;\r\nconst b = 2;\r\n' };
	const { disk, edit } = editTool(files);
	await assert.rejects(
		edit({ path: 'win.ts', oldText: 'const a = 1;\nconst b = 2;', newText: 'x' }),
		/Found 2 occurrences of the text in win\.ts \(lines 1, 3\)/,
	);
	await edit({ path: 'win.ts', oldText: 'const a = 1;\nconst b = 2;', newText: 'const a = 10;\nconst b = 20;', replaceAll: true });
	assert.equal(disk['win.ts'], 'const a = 10;\r\nconst b = 20;\r\nconst a = 10;\r\nconst b = 20;\r\n');

	const single = { 'one.ts': 'first\r\nsecond\r\nthird\r\n' };
	const { disk: singleDisk, edit: singleEdit } = editTool(single);
	await singleEdit({ path: 'one.ts', oldText: 'first\nsecond', newText: 'one\ntwo' });
	assert.equal(singleDisk['one.ts'], 'one\r\ntwo\r\nthird\r\n');
});

function textOf(res: { content: Array<{ type: string; text?: string }> }): string {
	const first = res.content[0];
	assert.equal(first?.type, 'text');
	return first.text ?? '';
}

test('edit normalizes trailing whitespace and typographic punctuation only when unique', async () => {
	const files = { 'q.ts': '  const label = "hi - bye";   \n  const dup = "x";  \n  const dup = "x";  \n' };
	const { disk, edit } = editTool(files);
	const out = await edit({ path: 'q.ts', oldText: '  const label = “hi — bye”;', newText: '  const label = "updated";' });
	assert.match(textOf(out), /after normalizing trailing whitespace or typographic punctuation/);
	assert.equal(disk['q.ts'], '  const label = "updated";\n  const dup = "x";  \n  const dup = "x";  \n');
	await assert.rejects(edit({ path: 'q.ts', oldText: '  const dup = “x”;', newText: '  const dup = "y";' }), /Could not find the exact text/);
});

test('edit shifts uniform under-indentation and arbitrary over-indentation symmetrically and rejects inconsistent or under-indented newText', async () => {
	const files = {
		'under.ts': 'function f() {\n    if (ok) {\n\n        return 1;\n    }\n}\n',
		'over.ts': '  const x = 1;\n  const y = 2;\n',
		'ambig.ts': '  item();\n  step();\n  item();\n  step();\n',
	};
	const { disk, edit } = editTool(files);
	const underOut = await edit({
		path: 'under.ts',
		oldText: 'if (ok) {\n\n    return 1;\n}',
		newText: 'if (ok) {\n\n    return 2;\n}',
	});
	assert.match(textOf(underOut), /uniform indentation shift/);
	assert.equal(disk['under.ts'], 'function f() {\n    if (ok) {\n\n        return 2;\n    }\n}\n');

	// Non-uniform delta (lines 1 & 4 have 0 delta, line 3 has +4 extra) must reject cleanly:
	await assert.rejects(
		edit({ path: 'under.ts', oldText: 'function f() {\n    if (ok) {\n\n            return 2;\n    }', newText: 'function f() {\n    if (ok) {\n\n            return 3;\n    }' }),
		/Could not find the exact text/,
	);

	// Over-indented by 6 spaces (beyond READINGS' fixed 4 spaces):
	const overOut = await edit({ path: 'over.ts', oldText: '        const x = 1;\n        const y = 2;', newText: '        const x = 3;\n        const y = 4;' });
	assert.match(textOf(overOut), /uniform indentation shift/);
	assert.equal(disk['over.ts'], '  const x = 3;\n  const y = 4;\n');

	// Ambiguous or non-uniform indent rejects cleanly:
	await assert.rejects(edit({ path: 'ambig.ts', oldText: 'item();\nstep();', newText: 'next();\nstep();' }), /Could not find the exact text/);
	await assert.rejects(edit({ path: 'over.ts', oldText: '        const x = 3;\n        const y = 4;', newText: 'rootLevel();' }), /Could not find the exact text/);
});

test('edit duplicate error reports all matching 1-based line numbers', async () => {
	const files = { 'm.ts': 'alpha();\nbeta();\nalpha();\nalpha();\n' };
	const { edit } = editTool(files);
	await assert.rejects(edit({ path: 'm.ts', oldText: 'alpha();', newText: 'gamma();' }), /Found 3 occurrences of the text in m\.ts \(lines 1, 3, 4\)/);
});


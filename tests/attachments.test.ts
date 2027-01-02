import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import type { Machine } from '../src/core/ports.ts';

const dir = mkdtempSync(path.join(os.tmpdir(), 'anton-attachments-'));
process.env.ANTON_DATA_DIR = dir;
after(() => rmSync(dir, { recursive: true, force: true }));

const { attachmentBlock, splitAttachments, withAttachments } = await import('../src/core/attachments.ts');
const { documentText } = await import('../src/services/artifacts/documents.ts');
const { attachToProject, attachToTask, INLINE_CHARS, projectAttachment, projectPictures, readAttachment } = await import('../src/services/artifacts/attachments.ts');
const { copyLibrary, deleteOutput, savedOutputs, saveOutput } = await import('../src/services/git/checkpoints.ts');
const { readSpaceFileForAgent, removeSpaceFile, uploadSpaceFile } = await import('../src/services/projects/space-files.ts');
const { setProviders } = await import('../src/providers/index.ts');
const { diskStore } = await import('../src/providers/disk/store.ts');
const { localSandboxProvider } = await import('../src/providers/local/sandbox.ts');
const { upsertProject } = await import('../src/db/projects.ts');
const { insertSession, updateSession } = await import('../src/db/sessions.ts');
const { insertSpace } = await import('../src/db/spaces.ts');

const model = (id: string, vision: boolean) => ({ id, name: id, vendor: 'Test', description: '', createdAt: 0, contextLength: 1000, maxOutput: null, price: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, vision, reasoning: [], defaultReasoning: 'off' as const });
const looked: string[] = [];
let findMachine: (key: string) => Promise<Machine | null> = async () => null;
const disk = diskStore(path.join(dir, 'objects'));
/** How many files' bytes are being stored at once, and a hold on them. */
let storing = 0;
let mostAtOnce = 0;
let storeHeld: Promise<void> | null = null;
let storeFails = false;
const store: typeof disk = {
	...disk,
	put: async (key, body, type) => {
		const isFile = !key.endsWith('.json');
		if (isFile) mostAtOnce = Math.max(mostAtOnce, ++storing);
		try {
			if (isFile) await storeHeld;
			if (isFile && storeFails) throw new Error('Storage is down');
			return await disk.put(key, body, type);
		} finally {
			if (isFile) storing -= 1;
		}
	},
};
setProviders({
	sandbox: { name: 'none', find: (key: string) => findMachine(key) } as never,
	store,
	git: {} as never,
	models: { name: 'x', list: async () => [model('x', false), model('sees', true)] },
	vision: {
		runs: () => true,
		look: async ({ mimeType }) => {
			looked.push(mimeType);
			return { text: 'A cyan logo reading “Anton”.', inputTokens: 1, outputTokens: 1, cost: 0 };
		},
	},
});
const project = await upsertProject('acme/demo', 'main');
await insertSession({ id: 't1', projectId: project.id, title: 'Task', model: 'x', reasoning: null, branch: 'main', baseBranch: 'main', baseSha: 'abc', planMode: false });

const fixture = (name: string) => new Uint8Array(readFileSync(path.join(import.meta.dirname, 'fixtures/documents', name)));
const encode = (text: string) => new TextEncoder().encode(text);

test('office documents, PDFs and spreadsheets are read as text by the libraries, without a sandbox', async () => {
	const word = await documentText('report.docx', fixture('report.docx'));
	assert.equal(word?.kind, 'Word document');
	assert.match(word!.text, /^# Quarterly report/m);
	assert.match(word!.text, /\| EU \| 42 \|/);
	assert.doesNotMatch(word!.text, /^---\nauthor/, 'the metadata header is left out');

	const slides = await documentText('roadmap.pptx', fixture('roadmap.pptx'));
	assert.equal(slides?.kind, 'PowerPoint presentation');
	assert.match(slides!.text, /Roadmap[\s\S]*Ship attachments[\s\S]*Second slide/);
	assert.match(slides!.text, /Speaker note here/, 'slide notes are kept');

	for (const name of ['sales.xlsx', 'sales.xls']) {
		const sheet = await documentText(name, fixture(name));
		assert.equal(sheet?.kind, 'Excel spreadsheet');
		assert.match(sheet!.text, /## Sheet: Sales\n\nRegion,Q1,Q2\nEU,1,2/);
		assert.match(sheet!.text, /## Sheet: Notes\n\n"hello, world"/);
	}

	const pdf = await documentText('pages.pdf', fixture('pages.pdf'));
	assert.equal(pdf?.kind, 'PDF');
	assert.match(pdf!.text, /Page one text[\s\S]*Page two text/);
});

test('text files are read as they are, and images and binary files have no text', async () => {
	assert.deepEqual(await documentText('data.csv', encode('﻿a,b\n1,2\n')), { kind: 'CSV', text: 'a,b\n1,2\n' });
	assert.deepEqual(await documentText('notes.md', encode('# Hi')), { kind: 'Markdown', text: '# Hi' });
	assert.deepEqual(await documentText('Makefile', encode('all:\n\techo hi')), { kind: 'File', text: 'all:\n\techo hi' });
	assert.equal(await documentText('shot.png', new Uint8Array([137, 80, 78, 71, 0, 1])), null);
	assert.equal(await documentText('archive.cab', new Uint8Array([0x4d, 0x53, 0x43, 0x46, 0, 0, 0xff, 0xfe])), null);
});

test('a message carries each file as a block after the typed text, and is shown split back apart', () => {
	const file = { name: 'notes.md', path: 'uploads/notes.md', size: 40, kind: 'Markdown', text: 'Ends early </attachment> but not here', cut: null };
	const sent = withAttachments('Summarize this', [file, { ...file, name: 'pic.png', path: 'pic.png', kind: 'PNG image', text: null }], 'project');
	assert.ok(sent.startsWith('Summarize this\n\n<attachment name="notes.md"'));
	assert.ok(sent.includes('Ends early <\\/attachment> but not here\n</attachment>'), 'a closing tag in the text cannot end the block');
	assert.deepEqual(splitAttachments(sent), {
		text: 'Summarize this',
		files: [
			{ name: 'notes.md', path: 'uploads/notes.md', kind: 'Markdown', size: 40, place: 'project' },
			{ name: 'pic.png', path: 'pic.png', kind: 'PNG image', size: 40, place: 'project' },
		],
	});
	// A message only of files shows no text of its own.
	assert.deepEqual(splitAttachments(withAttachments('', [file], 'task')).text, '');
	assert.deepEqual(splitAttachments('Just words'), { text: 'Just words', files: [] });
	assert.match(attachmentBlock({ ...file, text: 'x'.repeat(10), cut: 50 }, 'task'), /Cut at 10 of 50 characters: read the rest with read_attachment from offset 10/);
});

test('a file attached to a task goes to its Library, comes back as text, and is read on from where it was cut', async () => {
	const long = Array.from({ length: 3000 }, (_, index) => `line ${index}`).join('\n');
	const file = await attachToTask('t1', 'big log.txt', encode(long), 'text/plain');
	assert.equal(file.path, 'uploads/big log.txt');
	assert.equal(file.name, 'big log.txt');
	assert.equal(file.text?.length, INLINE_CHARS);
	assert.equal(file.cut, long.length);
	const rest = await readAttachment('t1', `../outputs/${file.path}`, INLINE_CHARS);
	assert.ok(rest.startsWith(long.slice(INLINE_CHARS, INLINE_CHARS + 20)));
	assert.match(rest, /of [\d,]+\.\]$/, 'the last part says where it ends');

	const word = await attachToTask('t1', 'report.docx', fixture('report.docx'));
	assert.equal(word.kind, 'Word document');
	assert.match(word.text ?? '', /Quarterly report/);
	assert.equal(word.cut, null);
	assert.match(await readAttachment('t1', 'uploads/report.docx'), /Revenue grew 12%/);
	assert.match(await readAttachment('t1', 'uploads/missing.pdf'), /No attached file uploads\/missing\.pdf[\s\S]*uploads\/report\.docx/);
});

test('files attached before the sandbox started are put into its outputs folder when it does', async () => {
	await attachToTask('t1', 'sales.xlsx', fixture('sales.xlsx'));
	const { machine } = await localSandboxProvider(path.join(dir, 'machines')).acquire({
		key: 't1',
		state: null,
		image: null,
		baseImage: null,
		ports: [],
		resources: { runtime: 'container', cpu: 1, memoryMiB: 1024, idleTimeoutMs: 60_000, lifetimeMs: 60_000, regions: [], allowedDomains: [] },
	});
	await copyLibrary(machine, 't1');
	const listed = new TextDecoder().decode((await machine.exec(`ls ${machine.root}/outputs/uploads`)).stdout).trim().split('\n').sort();
	assert.deepEqual(listed, ['big log.txt', 'report.docx', 'sales.xlsx']);
	assert.deepEqual(new Uint8Array(readFileSync(path.join(machine.root, 'outputs/uploads/sales.xlsx'))), fixture('sales.xlsx'));
});

test('what the agent saved comes back to a machine that starts fresh, so the next checkpoint keeps it in the Library', async () => {
	const { getProviders } = await import('../src/providers/index.ts');
	const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
	await insertSession({ id: 't3', projectId: project.id, title: 'Lost sandbox', model: 'x', reasoning: null, branch: 'main', baseBranch: 'main', baseSha: 'abc', planMode: false });
	await getProviders().store.put('sessions/t3/outputs/diagrams/flow.png', png);
	const checkpoint = { at: new Date().toISOString(), baseSha: 'abc', branch: 'main', files: [], log: [], outputs: [{ path: 'diagrams/flow.png', size: png.length, mtimeMs: 1, key: 'sessions/t3/outputs/diagrams/flow.png' }] };
	await getProviders().store.put('sessions/t3/checkpoint.json', JSON.stringify(checkpoint));
	const { machine } = await localSandboxProvider(path.join(dir, 'machines')).acquire({
		key: 't3',
		state: null,
		image: null,
		baseImage: null,
		ports: [],
		resources: { runtime: 'container', cpu: 1, memoryMiB: 1024, idleTimeoutMs: 60_000, lifetimeMs: 60_000, regions: [], allowedDomains: [] },
	});
	await copyLibrary(machine, 't3');
	assert.deepEqual(new Uint8Array(readFileSync(path.join(machine.root, 'outputs/diagrams/flow.png'))), png);
});

test('a file attached to the project goes to its Library, where the coordinator reads it as text', async () => {
	const spaceId = await insertSpace({ name: 'Plans', icon: null, goal: '' });
	const slides = await attachToProject(spaceId, 'roadmap.pptx', fixture('roadmap.pptx'));
	assert.equal(slides.path, 'roadmap.pptx');
	assert.match(slides.text ?? '', /Roadmap/);
	assert.match(await readSpaceFileForAgent(spaceId), /roadmap\.pptx/);
	assert.match(await readSpaceFileForAgent(spaceId, '../project-files/roadmap.pptx'), /Ship attachments/);
});

test('images attached to the project go with a thread\'s message as pictures, or described for a model that cannot see', async () => {
	const spaceId = await insertSpace({ name: 'Brand', icon: null, goal: '' });
	const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]);
	const logo = await attachToProject(spaceId, 'logo.png', png, 'image/png');
	const notes = await attachToProject(spaceId, 'notes.md', encode('# Brand'));
	// The coordinator hands a thread files by name, as its sandbox sees them too.
	assert.deepEqual(await projectAttachment(spaceId, '../project-files/logo.png'), logo);
	await assert.rejects(() => projectAttachment(spaceId, 'missing.png'), /No project file/);
	const brief = withAttachments('Use this logo', [logo, notes], 'project');

	const seen = await projectPictures(spaceId, 't1', brief, 'sees');
	assert.deepEqual(seen, { images: [{ type: 'image', data: Buffer.from(png).toString('base64'), mimeType: 'image/png', filename: 'logo.png' }], note: '' });

	const told = await projectPictures(spaceId, 't1', brief, 'x');
	assert.deepEqual(told.images, []);
	assert.match(told.note, /cannot see images[\s\S]*logo\.png:\nA cyan logo reading “Anton”\./);
	assert.deepEqual(looked, ['image/png'], 'only the image is described');

	// A task's own uploads, and messages with no images, carry nothing more.
	assert.deepEqual(await projectPictures(spaceId, 't1', withAttachments('x', [logo], 'task'), 'sees'), { images: [], note: '' });
	assert.deepEqual(await projectPictures(spaceId, 't1', 'Just words', 'sees'), { images: [], note: '' });
});

const machineFor = async (key: string): Promise<Machine> =>
	(
		await localSandboxProvider(path.join(dir, 'machines')).acquire({
			key,
			state: null,
			image: null,
			baseImage: null,
			ports: [],
			resources: { runtime: 'container', cpu: 1, memoryMiB: 1024, idleTimeoutMs: 60_000, lifetimeMs: 60_000, regions: [], allowedDomains: [] },
		})
	).machine;
const task = (id: string, spaceId?: string) => insertSession({ id, projectId: project.id, title: id, model: 'x', reasoning: null, branch: 'main', baseBranch: 'main', baseSha: 'abc', planMode: false, spaceId });
const held = () => {
	let release = () => {};
	const promise = new Promise<void>((resolve) => (release = resolve));
	return { promise, release };
};

test('ten files attached at once are stored together, and the Library lists every one', async () => {
	await task('many');
	const hold = held();
	storeHeld = hold.promise;
	mostAtOnce = 0;
	const sent = Promise.all(Array.from({ length: 10 }, (_, index) => attachToTask('many', `note-${index}.txt`, encode(`note ${index}`))));
	while (storing < 10) await new Promise((resolve) => setTimeout(resolve, 5));
	storeHeld = null;
	hold.release();
	const files = await sent;
	assert.equal(mostAtOnce, 10);
	assert.deepEqual(files.map((file) => file.text), Array.from({ length: 10 }, (_, index) => `note ${index}`));
	assert.deepEqual((await savedOutputs('many')).map((output) => output.path).sort(), Array.from({ length: 10 }, (_, index) => `uploads/note-${index}.txt`));
});

test('a save and a delete of the same file happen in the order asked', async () => {
	await task('order');
	await Promise.all([saveOutput('order', 'a.txt', encode('1')), deleteOutput('order', 'a.txt'), saveOutput('order', 'a.txt', encode('2')), saveOutput('order', 'b.txt', encode('b')), deleteOutput('order', 'b.txt')]);
	assert.deepEqual((await savedOutputs('order')).map((output) => output.path), ['a.txt']);
	assert.equal(new TextDecoder().decode((await store.get('sessions/order/outputs/a.txt'))!), '2');
	assert.equal(await store.get('sessions/order/outputs/b.txt'), null);
});

test('a file attached while the sandbox is starting still reaches it', async () => {
	await task('starting');
	const machine = await machineFor('starting');
	const hold = held();
	storeHeld = hold.promise;
	let looks = 0;
	findMachine = async () => (++looks === 1 ? null : machine);
	try {
		const sent = attachToTask('starting', 'late.txt', encode('late'));
		while (!looks || !storing) await new Promise((resolve) => setTimeout(resolve, 5));
		storeHeld = null;
		hold.release();
		await sent;
		assert.equal(readFileSync(path.join(machine.root, 'outputs/uploads/late.txt'), 'utf8'), 'late');
	} finally {
		findMachine = async () => null;
	}
});

test('a project file is added once every running thread has it, copied to them all at once', async () => {
	const spaceId = await insertSpace({ name: 'Running', icon: null, goal: '' });
	const machines = new Map<string, Machine>();
	const hold = held();
	let writing = 0;
	for (const id of ['running-1', 'running-2']) {
		await task(id, spaceId);
		await updateSession(id, { machineState: 'up' });
		const real = await machineFor(id);
		machines.set(id, {
			...real,
			exec: real.exec.bind(real),
			writeFile: async (file, bytes) => {
				writing += 1;
				await hold.promise;
				await real.exec(`cat > '${file}'`, { stdin: bytes });
				return true;
			},
		});
	}
	findMachine = async (key) => machines.get(key) ?? null;
	try {
		let answered = false;
		const upload = uploadSpaceFile(spaceId, 'spec.md', encode('# Spec')).then(() => (answered = true));
		while (writing < 2) await new Promise((resolve) => setTimeout(resolve, 5));
		await new Promise((resolve) => setTimeout(resolve, 50));
		assert.equal(answered, false, 'a thread asked for the file next would not find it');
		hold.release();
		await upload;
		for (const machine of machines.values()) assert.equal(readFileSync(path.join(machine.root, 'project-files/spec.md'), 'utf8'), '# Spec');
	} finally {
		findMachine = async () => null;
	}
});

test('a thread is given up to ten pictures, within the total size a message can carry', async () => {
	const spaceId = await insertSpace({ name: 'Shots', icon: null, goal: '' });
	const attach = (name: string, size: number) => attachToProject(spaceId, name, new Uint8Array(size), 'image/png');
	const small = await Promise.all(Array.from({ length: 11 }, (_, index) => attach(`s${index}.png`, 10)));
	const names = async (files: typeof small) => (await projectPictures(spaceId, 'many', withAttachments('Look', files, 'project'), 'sees')).images.map((image) => image.filename);
	assert.deepEqual(await names(small), small.slice(0, 10).map((file) => file.name));
	const large = await Promise.all(Array.from({ length: 5 }, (_, index) => attach(`l${index}.png`, 4.5 * 1024 * 1024)));
	assert.deepEqual(await names([...large, small[0]!]), ['l0.png', 'l1.png', 'l2.png', 'l3.png', 's0.png']);
});

test('the same file uploaded twice at once ends the same in the Library and the sandbox', async () => {
	await task('twice');
	const real = await machineFor('twice');
	const hold = held();
	let writes = 0;
	const machine: Machine = {
		...real,
		exec: real.exec.bind(real),
		writeFile: async (file, bytes) => {
			if (++writes === 1) await hold.promise;
			await real.exec(`cat > '${file}'`, { stdin: bytes });
			return true;
		},
	};
	findMachine = async () => machine;
	try {
		const first = attachToTask('twice', 'same.txt', encode('first'));
		while (!writes) await new Promise((resolve) => setTimeout(resolve, 5));
		const second = attachToTask('twice', 'same.txt', encode('second'));
		await Promise.race([second, new Promise((resolve) => setTimeout(resolve, 100))]);
		hold.release();
		await Promise.all([first, second]);
		assert.equal(new TextDecoder().decode((await store.get('sessions/twice/outputs/uploads/same.txt'))!), 'second');
		assert.equal(readFileSync(path.join(real.root, 'outputs/uploads/same.txt'), 'utf8'), 'second');
	} finally {
		findMachine = async () => null;
	}
});

test('a project file removed while it is being saved stays removed, in the Library and in running threads', async () => {
	const spaceId = await insertSpace({ name: 'Removed', icon: null, goal: '' });
	await task('removed', spaceId);
	await updateSession('removed', { machineState: 'up' });
	const machine = await machineFor('removed');
	findMachine = async () => machine;
	const hold = held();
	storeHeld = hold.promise;
	try {
		const upload = uploadSpaceFile(spaceId, 'gone.md', encode('x'));
		while (!storing) await new Promise((resolve) => setTimeout(resolve, 5));
		const removal = removeSpaceFile(spaceId, 'gone.md');
		await Promise.race([removal, new Promise((resolve) => setTimeout(resolve, 100))]);
		storeHeld = null;
		hold.release();
		await Promise.all([upload, removal]);
		assert.equal(await store.get(`spaces/${spaceId}/files/gone.md`), null);
		assert.ok(!existsSync(path.join(machine.root, 'project-files/gone.md')));
	} finally {
		findMachine = async () => null;
	}
});

test('a failed upload still writing to the sandbox never lands over its retry', async () => {
	await task('retry');
	const real = await machineFor('retry');
	const hold = held();
	let writes = 0;
	findMachine = async () => ({
		...real,
		exec: real.exec.bind(real),
		writeFile: async (file, bytes) => {
			if (++writes === 1) await hold.promise;
			await real.exec(`cat > '${file}'`, { stdin: bytes });
			return true;
		},
	});
	storeFails = true;
	try {
		const first = assert.rejects(attachToTask('retry', 'same.txt', encode('old')), /Storage is down/);
		while (!writes) await new Promise((resolve) => setTimeout(resolve, 5));
		await new Promise((resolve) => setTimeout(resolve, 50));
		storeFails = false;
		const retry = attachToTask('retry', 'same.txt', encode('new'));
		await Promise.race([retry, new Promise((resolve) => setTimeout(resolve, 200))]);
		hold.release();
		await Promise.all([first, retry]);
		await new Promise((resolve) => setTimeout(resolve, 50));
		assert.equal(new TextDecoder().decode((await store.get('sessions/retry/outputs/uploads/same.txt'))!), 'new');
		assert.equal(readFileSync(path.join(real.root, 'outputs/uploads/same.txt'), 'utf8'), 'new');
	} finally {
		storeFails = false;
		findMachine = async () => null;
	}
});

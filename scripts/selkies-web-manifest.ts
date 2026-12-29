// Prints the entries of src/services/browser/selkies-web.ts for a running Selkies: the page and every file it names,
// followed through the scripts and styles it loads. Run against a sandbox's Selkies after changing SELKIES_VERSION:
//   node --experimental-strip-types scripts/selkies-web-manifest.ts '<selkies url, with its token>'
// then load the Computer panel once and check that no file of the screen is answered 404.
import { createHash } from 'node:crypto';

const given = process.argv[2];
if (!given) {
	console.error('Usage: selkies-web-manifest.ts <selkies url>');
	process.exit(1);
}
const base = new URL(given.replace(/^ws(s?):/, 'http$1:'));
if (!base.pathname.endsWith('/')) base.pathname += '/';

const at = (path: string) => {
	const url = new URL(path, base);
	url.search = base.search;
	return url;
};

const REFERENCE = /["'`(]((?:\.\/|\.\.\/)?[\w./-]+\.(?:js|css|png|svg|json|woff2?|ttf|wasm|ico))["'`)]/g;
const files = new Map<string, { sha256: string; type: string }>();
const queue = ['index.html'];
while (queue.length) {
	const path = queue.shift()!;
	if (files.has(path)) continue;
	const response = await fetch(at(path === 'index.html' ? '' : path));
	if (!response.ok) {
		console.error(`${response.status} ${path} (left out)`);
		files.set(path, { sha256: '', type: '' });
		continue;
	}
	const bytes = new Uint8Array(await response.arrayBuffer());
	const type = (response.headers.get('content-type') ?? 'application/octet-stream').split(';')[0]!.trim();
	files.set(path, { sha256: createHash('sha256').update(bytes).digest('hex'), type });
	if (!/html|javascript|css|json/.test(type)) continue;
	const folder = path.includes('/') ? path.slice(0, path.lastIndexOf('/') + 1) : '';
	for (const [, reference] of new TextDecoder().decode(bytes).matchAll(REFERENCE)) {
		const resolved = new URL(reference!, `http://x/${folder}`).pathname.slice(1);
		if (!files.has(resolved) && !queue.includes(resolved)) queue.push(resolved);
	}
}

for (const [path, file] of files) if (file.sha256) console.log(`\t'${path}': { sha256: '${file.sha256}', type: '${file.type}' },`);

/**
 * A unified diff split into files and their hunks. The server numbers hunks for the brief's walkthrough and the page
 * rebuilds each chapter's diff from the same split, so `path#index` names the same hunk in both.
 */
export type PatchFile = { path: string; header: string; hunks: string[] };

export const hunkId = (path: string, index: number) => `${path}#${index}`;

export function splitPatch(patch: string): PatchFile[] {
	const files: PatchFile[] = [];
	let file: PatchFile | null = null;
	let hunk: string[] | null = null;
	const header: string[] = [];
	const close = () => {
		if (!file) return;
		if (hunk) file.hunks.push(`${hunk.join('\n')}\n`);
		file.header = `${header.join('\n')}\n`;
		hunk = null;
		header.length = 0;
	};
	const lines = patch.split('\n');
	if (lines.at(-1) === '') lines.pop();
	for (const line of lines) {
		if (line.startsWith('diff --git ')) {
			close();
			file = { path: / b\/(.+)$/.exec(line)?.[1] ?? line.slice(11), header: '', hunks: [] };
			files.push(file);
			header.push(line);
			continue;
		}
		if (!file) continue;
		if (line.startsWith('@@')) {
			if (hunk) file.hunks.push(`${hunk.join('\n')}\n`);
			hunk = [line];
		} else if (hunk) hunk.push(line);
		else {
			if (line.startsWith('rename to ')) file.path = line.slice('rename to '.length);
			header.push(line);
		}
	}
	close();
	return files;
}

/** Lock files, snapshots and build output: read by no one line by line, so they start folded and stay out of the brief. */
export function isGeneratedPath(path: string): boolean {
	const name = path.slice(path.lastIndexOf('/') + 1);
	return (
		/^(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.lock|Gemfile\.lock|poetry\.lock|uv\.lock|composer\.lock|go\.sum|Podfile\.lock|flake\.lock)$/.test(name) ||
		/\.(snap|min\.js|min\.css|map)$/.test(name) ||
		/(^|[./_-])generated([./_-]|$)/i.test(name) ||
		/(^|\/)(dist|build|vendor|node_modules|__generated__)\//.test(path)
	);
}

export function isTestPath(path: string): boolean {
	return /(^|\/)(tests?|__tests__|spec|e2e)\//.test(path) || /[._-](test|spec)\.[a-z0-9]+$/i.test(path) || /_test\.(go|py|rb|exs?)$/.test(path) || /(^|\/)test_[^/]+\.py$/.test(path);
}

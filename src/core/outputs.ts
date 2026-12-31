// A reply's link like `../outputs/shot.png` means nothing to a browser, so the thread reads it as the Library file it names.

export function outputLinkPath(href: string): string | null {
	const trimmed = href.trim();
	// Another site, a page anchor, or a protocol-relative address.
	if (!trimmed || /^[a-z][a-z\d+.-]*:/i.test(trimmed) || trimmed.startsWith('#') || trimmed.startsWith('//')) return null;
	const bare = trimmed.replace(/[?#].*$/, '');
	let decoded: string;
	try {
		decoded = decodeURI(bare);
	} catch {
		decoded = bare;
	}
	const inside = /^(?:\.\.\/|\.\/)?outputs\/(.+)$/.exec(decoded) ?? /^\/(?:[^/]+\/)*outputs\/(.+)$/.exec(decoded);
	const path = inside?.[1];
	if (!path || path.endsWith('/') || path.split('/').some((part) => part === '..' || part === '.' || part === '')) return null;
	return path;
}

export const isImagePath = (path: string) => /\.(png|jpe?g|gif|webp|avif|svg)$/i.test(path);

const VIDEO_TYPES = {
	mp4: 'video/mp4',
	m4v: 'video/mp4',
	webm: 'video/webm',
	mkv: 'video/matroska',
	ogg: 'video/ogg',
	ogv: 'video/ogg',
	mov: 'video/quicktime',
	qt: 'video/quicktime',
	'3gp': 'video/3gpp',
	'3g2': 'video/3gpp2',
	mpeg: 'video/mpeg',
	mpg: 'video/mpeg',
	avi: 'video/x-msvideo',
	wmv: 'video/x-ms-wmv',
	asf: 'video/x-ms-asf',
	flv: 'video/x-flv',
	mxf: 'video/mxf',
	// .mts is ambiguous with TypeScript modules; only recognize .m2ts by extension.
	'm2ts': 'video/mp2t',
	vob: 'video/mpeg',
};
export const VIDEO_PATH = new RegExp(`\\.(${Object.keys(VIDEO_TYPES).join('|')})$`, 'i');
export function videoContentType(path: string): string | undefined {
	const extension = VIDEO_PATH.exec(path)?.[1]?.toLowerCase();
	return extension ? VIDEO_TYPES[extension as keyof typeof VIDEO_TYPES] : undefined;
}

export function linkTargets(text: string): string[] {
	return [...text.matchAll(/!?\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)].map((match) => match[1]);
}

export function outputLinksIn(text: string): string[] {
	const paths: string[] = [];
	for (const target of linkTargets(text)) {
		const path = outputLinkPath(target);
		if (path && !paths.includes(path)) paths.push(path);
	}
	return paths;
}

export function truncateUtf8Prefix(data: Uint8Array, maxBytes: number): Uint8Array {
	if (maxBytes <= 0) return data.subarray(0, 0);
	if (data.byteLength <= maxBytes) return data;
	let end = maxBytes;
	if ((data[end - 1]! & 0xc0) === 0xc0) {
		end -= 1;
	} else if ((data[end - 1]! & 0xc0) === 0x80) {
		let start = end - 1;
		while (start > Math.max(0, end - 4) && (data[start]! & 0xc0) === 0x80) start -= 1;
		const lead = data[start]!;
		const need = (lead & 0xf8) === 0xf0 ? 4 : (lead & 0xf0) === 0xe0 ? 3 : (lead & 0xe0) === 0xc0 ? 2 : 0;
		if (need > 0 && end - start < need) end = start;
	}
	return data.subarray(0, end);
}


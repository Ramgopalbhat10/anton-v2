export type ParsedByteRange =
	| { kind: 'invalid' }
	| { kind: 'unsatisfiable' }
	| { kind: 'range'; start: number; end: number };

const SINGLE_BYTE_RANGE = /^bytes=(\d*)-(\d*)$/i;

export function isSingleByteRange(range: string | undefined): boolean {
	const match = range ? SINGLE_BYTE_RANGE.exec(range.trim()) : null;
	return Boolean(match && (match[1] || match[2]));
}

export function parseByteRange(range: string | undefined, total: number): ParsedByteRange {
	const match = range ? SINGLE_BYTE_RANGE.exec(range.trim()) : null;
	if (!match || (!match[1] && !match[2])) return { kind: 'invalid' };
	if (total <= 0) return { kind: 'unsatisfiable' };
	if (!match[1]) {
		const suffix = Number(match[2]);
		if (!Number.isSafeInteger(suffix) || suffix <= 0) return { kind: 'unsatisfiable' };
		return { kind: 'range', start: Math.max(0, total - suffix), end: total - 1 };
	}
	const start = Number(match[1]);
	if (!Number.isSafeInteger(start) || start >= total) return { kind: 'unsatisfiable' };
	if (!match[2]) return { kind: 'range', start, end: total - 1 };
	const rawEnd = Number(match[2]);
	if (!Number.isSafeInteger(rawEnd) || start > rawEnd) return { kind: 'unsatisfiable' };
	return { kind: 'range', start, end: Math.min(total - 1, rawEnd) };
}

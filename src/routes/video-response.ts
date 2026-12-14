import { parseByteRange } from '../core/byte-range.ts';
import type { ObjectRange } from '../core/ports.ts';

function videoHeaders(type: string) {
	return {
		'Content-Type': type,
		'X-Content-Type-Options': 'nosniff',
		'Accept-Ranges': 'bytes',
		'Cache-Control': 'private, no-cache, no-transform',
	};
}

export function videoRangeResponse(result: ObjectRange, type: string): Response {
	const headers = videoHeaders(type);
	if (result.status === 416) {
		return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${result.total}` } });
	}
	return new Response(result.bytes as Uint8Array<ArrayBuffer>, {
		status: 206,
		headers: {
			...headers,
			'Content-Range': `bytes ${result.start}-${result.end}/${result.total}`,
			'Content-Length': String(result.end - result.start + 1),
		},
	});
}

export function videoResponse(data: Uint8Array, type: string, range?: string): Response {
	const headers = videoHeaders(type);
	const size = data.byteLength;
	// Media players ask for one byte range at a time. Ignore unknown units and multipart ranges.
	const parsed = parseByteRange(range, size);
	if (parsed.kind === 'unsatisfiable') {
		return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${size}` } });
	}
	if (parsed.kind === 'range') {
		return new Response(data.subarray(parsed.start, parsed.end + 1) as Uint8Array<ArrayBuffer>, {
			status: 206,
			headers: { ...headers, 'Content-Range': `bytes ${parsed.start}-${parsed.end}/${size}`, 'Content-Length': String(parsed.end - parsed.start + 1) },
		});
	}
	return new Response(data as Uint8Array<ArrayBuffer>, { headers: { ...headers, 'Content-Length': String(size) } });
}

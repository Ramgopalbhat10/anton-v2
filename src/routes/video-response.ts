export function videoResponse(data: Uint8Array, type: string, range?: string): Response {
	const headers = {
		'Content-Type': type,
		'X-Content-Type-Options': 'nosniff',
		'Accept-Ranges': 'bytes',
		'Cache-Control': 'private, no-cache, no-transform',
	};
	const size = data.byteLength;
	// Media players ask for one byte range at a time. Ignore unknown units and multipart ranges.
	const match = range?.match(/^bytes=(\d*)-(\d*)$/i);
	if (match && (match[1] || match[2])) {
		const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
		const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
		if (start > end) return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${size}` } });
		return new Response(data.subarray(start, end + 1) as Uint8Array<ArrayBuffer>, {
			status: 206,
			headers: { ...headers, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': String(end - start + 1) },
		});
	}
	return new Response(data as Uint8Array<ArrayBuffer>, { headers: { ...headers, 'Content-Length': String(size) } });
}

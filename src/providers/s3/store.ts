import { AwsClient } from 'aws4fetch';
import { parseByteRange } from '../../core/byte-range.ts';
import type { ObjectStore, StoredObject } from '../../core/ports.ts';

export type S3Options = {
	endpoint: string;
	bucket: string;
	accessKeyId: string;
	secretAccessKey: string;
	region: string;
};

/** Any S3-compatible bucket: Tigris, R2, S3. */
export function s3Store(options: S3Options): ObjectStore {
	const client = new AwsClient({
		accessKeyId: options.accessKeyId,
		secretAccessKey: options.secretAccessKey,
		region: options.region,
		service: 's3',
	});
	const base = `${options.endpoint.replace(/\/$/, '')}/${options.bucket}`;
	const urlFor = (key: string) => `${base}/${key.split('/').map(encodeURIComponent).join('/')}`;

	async function send(url: string, init?: RequestInit): Promise<Response> {
		const response = await client.fetch(url, init);
		if (!response.ok && response.status !== 404) {
			throw new Error(`Storage ${init?.method ?? 'GET'} failed: ${response.status} ${await response.text()}`);
		}
		return response;
	}

	async function listPage(prefix: string, token: string | null): Promise<[StoredObject[], string | null]> {
		const query = new URLSearchParams({ 'list-type': '2', prefix, ...(token ? { 'continuation-token': token } : {}) });
		const xml = await (await send(`${base}?${query}`)).text();
		const objects = [...xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)].map(([, body]) => ({
			key: decodeXml(/<Key>([\s\S]*?)<\/Key>/.exec(body)?.[1] ?? ''),
			size: Number(/<Size>(\d+)<\/Size>/.exec(body)?.[1] ?? 0),
			modifiedAt: Date.parse(/<LastModified>([\s\S]*?)<\/LastModified>/.exec(body)?.[1] ?? '') || 0,
		}));
		const next = /<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/.exec(xml)?.[1] ?? null;
		return [objects, next && decodeXml(next)];
	}

	return {
		name: 's3',
		async put(key, body, contentType = 'application/octet-stream') {
			await send(urlFor(key), { method: 'PUT', body, headers: { 'Content-Type': contentType } });
		},
		async get(key) {
			const response = await send(urlFor(key));
			return response.status === 404 ? null : new Uint8Array(await response.arrayBuffer());
		},
		async getRange(key, range) {
			const url = urlFor(key);
			const response = await client.fetch(url, { headers: { Range: range } });
			if (response.status === 404) return null;
			if (response.status === 416) {
				await response.arrayBuffer().catch(() => undefined);
				const cr = response.headers.get('content-range');
				const match = cr && /^bytes \*\/(\d+)$/i.exec(cr.trim());
				if (match) return { status: 416, total: Number(match[1]) };
				// AWS S3 can omit Content-Range on 416 responses; fall back to HEAD for total size.
				const head = await client.fetch(url, { method: 'HEAD' });
				if (head.status === 404) return null;
				if (!head.ok) throw new Error(`Storage HEAD failed: ${head.status} ${await head.text()}`);
				return { status: 416, total: Number(head.headers.get('content-length') ?? 0) };
			}
			if (response.status === 206) {
				const cr = response.headers.get('content-range');
				const match = cr && /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(cr.trim());
				if (!match) throw new Error(`Storage GET range missing valid Content-Range: ${cr ?? 'none'}`);
				return {
					status: 206,
					bytes: new Uint8Array(await response.arrayBuffer()),
					start: Number(match[1]),
					end: Number(match[2]),
					total: Number(match[3]),
				};
			}
			if (response.status === 200) {
				const full = new Uint8Array(await response.arrayBuffer());
				const parsed = parseByteRange(range, full.byteLength);
				if (parsed.kind === 'invalid') return null;
				if (parsed.kind === 'unsatisfiable') return { status: 416, total: full.byteLength };
				return {
					status: 206,
					bytes: full.subarray(parsed.start, parsed.end + 1),
					start: parsed.start,
					end: parsed.end,
					total: full.byteLength,
				};
			}
			throw new Error(`Storage GET failed: ${response.status} ${await response.text()}`);
		},
		async remove(key) {
			await send(urlFor(key), { method: 'DELETE' });
		},
		async signedUrl(key, expiresInSeconds) {
			const url = new URL(urlFor(key));
			url.searchParams.set('X-Amz-Expires', String(Math.round(expiresInSeconds)));
			return (await client.sign(url.toString(), { method: 'GET', aws: { signQuery: true } })).url;
		},
		has: async (key) => (await send(urlFor(key), { method: 'HEAD' })).status !== 404,
		async list(prefix) {
			const all: StoredObject[] = [];
			let token: string | null = null;
			do {
				const [page, next] = await listPage(prefix, token);
				all.push(...page);
				token = next;
			} while (token);
			return all;
		},
	};
}

function decodeXml(value: string): string {
	return value
		.replaceAll('&lt;', '<')
		.replaceAll('&gt;', '>')
		.replaceAll('&quot;', '"')
		.replaceAll('&apos;', "'")
		.replaceAll('&amp;', '&');
}

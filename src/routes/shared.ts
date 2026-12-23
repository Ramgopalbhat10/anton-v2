import { createHash } from 'node:crypto';
import type { Context, MiddlewareHandler } from 'hono';
import * as v from 'valibot';
import { chatSecretsProblem } from '../core/chat-secrets.ts';
import { tagMatches } from '../core/conditional.ts';
import { InvalidInputError } from '../core/errors.ts';
import { REASONING_LEVELS } from '../core/ports.ts';
import { ROUTE_SORTS } from '../core/model-route.ts';
import { videoContentType } from '../core/outputs.ts';
import { videoResponse } from './video-response.ts';

export const REASONING = v.picklist(REASONING_LEVELS);
export const RUN_ON = v.picklist(['sandbox', 'host']);
/** One provider first (by the gateway's slug), or a sort; null leaves it to the gateway. */
export const ROUTE = v.nullable(
	v.union([v.object({ provider: v.pipe(v.string(), v.regex(/^[\w.\-/:]{1,80}$/)) }), v.object({ sort: v.picklist(ROUTE_SORTS) })]),
);
export const AGENT_MODEL = v.nullable(v.object({ model: v.pipe(v.string(), v.minLength(1)), reasoning: v.nullable(REASONING) }));
/** Auto's roles; in a project, a role left null follows Settings › General. */
export const AUTO_MODELS = v.object({
	everyday: v.optional(AGENT_MODEL, null),
	strong: v.optional(AGENT_MODEL, null),
	advisor: v.optional(AGENT_MODEL, null),
	advisorCalls: v.optional(v.nullable(v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(5)))),
	escalateAfter: v.optional(v.nullable(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(4)))),
});
const ENV_NAME = v.pipe(v.string(), v.regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'Variable names use letters, digits and underscores'));
/** Variables from the browser; null keeps a stored value. */
export const ENV = v.pipe(
	v.record(ENV_NAME, v.nullable(v.string())),
	v.check((env) => Object.keys(env).length <= 100, 'At most 100 variables'),
);
/** A chat's secrets, each with its value. */
export const CHAT_SECRETS = v.pipe(
	v.record(v.string(), v.string()),
	v.check((secrets) => chatSecretsProblem(secrets) === null, (issue) => chatSecretsProblem(issue.input) ?? ''),
);

export function valid<T extends v.GenericSchema>(schema: T, value: unknown): v.InferOutput<T> {
	const result = v.safeParse(schema, value);
	if (!result.success) throw new InvalidInputError(result.issues.map((issue) => issue.message).join('; '));
	return result.output;
}

export async function body<T extends v.GenericSchema>(c: Context, schema: T): Promise<v.InferOutput<T>> {
	return valid(schema, await c.req.json().catch(() => ({})));
}

// Node supplies a stream even for empty POSTs. Stop at the first byte rather than buffering an untyped payload.
async function bodyless(request: Request): Promise<boolean> {
	for await (const chunk of request.body ?? []) {
		if (chunk.byteLength) return false;
	}
	return true;
}

export const sameOriginSettings: MiddlewareHandler = async (c, next) => {
	const { method } = c.req;
	if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return next();

	// Browser-controlled Fetch Metadata sees the public origin even when Vite rewrites Host or a tunnel terminates TLS.
	const site = c.req.header('Sec-Fetch-Site');
	const origin = c.req.header('Origin');
	const sameOrigin = site !== undefined ? site === 'same-origin' : origin === new URL(c.req.url).origin;
	if (site !== undefined || origin !== undefined) {
		if (sameOrigin) return next();
		return c.json({ error: 'Changes must come from Anton’s own origin.' }, 403);
	}
	const type = c.req.header('Content-Type')?.split(';')[0].trim().toLowerCase();
	if (method === 'POST' && type !== 'application/json') {
		if (type === undefined && await bodyless(c.req.raw)) return next();
		return c.json({ error: 'Payloads without an origin must use application/json.' }, 403);
	}
	return next();
};

// Everything else downloads, so agent-written HTML never runs on this origin; the browser's PDF viewer keeps a PDF's scripts away.
const INLINE_TYPES: Record<string, string> = {
	png: 'image/png',
	jpg: 'image/jpeg',
	jpeg: 'image/jpeg',
	gif: 'image/gif',
	webp: 'image/webp',
	avif: 'image/avif',
	svg: 'image/svg+xml',
	pdf: 'application/pdf',
};
export function contentType(path: string) {
	const extension = path.split('.').pop()?.toLowerCase() ?? '';
	return videoContentType(path) ?? (Object.hasOwn(INLINE_TYPES, extension) ? INLINE_TYPES[extension]! : 'application/octet-stream');
}

// An opened SVG could run script on Anton's origin; served sandboxed it only draws.
const SVG_CSP = "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:";

export function bytes(c: Context, data: Uint8Array | null, type = 'application/octet-stream') {
	if (!data) return c.json({ error: 'Not found' }, 404);
	if (type.startsWith('video/')) {
		// There is no validator for these mutable paths, so an If-Range request gets the whole file.
		return videoResponse(data, type, c.req.method === 'GET' && !c.req.header('if-range') ? c.req.header('range') : undefined);
	}
	const etag = `"${createHash('sha256').update(data).digest('base64url').slice(0, 27)}"`;
	const headers: Record<string, string> = {
		'Content-Type': type,
		'X-Content-Type-Options': 'nosniff',
		'Cache-Control': 'private, no-cache',
		ETag: etag,
		...(type === 'image/svg+xml' ? { 'Content-Security-Policy': SVG_CSP } : {}),
	};
	if ((c.req.method === 'GET' || c.req.method === 'HEAD') && tagMatches(c.req.header('if-none-match'), etag)) {
		return c.body(null, 304, headers);
	}
	return c.body(data as Uint8Array<ArrayBuffer>, 200, headers);
}

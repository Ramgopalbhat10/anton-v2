import assert from 'node:assert/strict';
import { test } from 'node:test';

const { geminiDecisions } = await import('../src/providers/gemini/decisions.ts');

const API = 'https://gemini.test/v1beta';
const realFetch = globalThis.fetch;

function stubFetch(answer: (request: Request, body: any) => Response) {
	const seen: Array<{ request: Request; body: any }> = [];
	globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
		const request = new Request(input, init);
		const body = JSON.parse(await request.text());
		seen.push({ request: new Request(request.url, { method: request.method, headers: request.headers }), body });
		return answer(request, body);
	}) as typeof fetch;
	return seen;
}

test.afterEach(() => {
	globalThis.fetch = realFetch;
});

test('Gemini decisions sends typed questions to /decisions and prices input tokens', async () => {
	const seen = stubFetch(() =>
		Response.json({
			answers: {
				ok: { type: 'noul', noul: 0.92 },
				route: { type: 'choice', choice: 'billing', probabilities: { billing: 0.8, other: 0.2 } },
			},
			usage: { total_input_tokens: 1000, total_output_tokens: 0 },
		}),
	);
	const decisions = geminiDecisions({ apiUrl: API, apiKey: () => 'gemini-key', model: 'google/gemini-decision-2' });
	const result = await decisions.decide(
		{ check: 'connection' },
		{
			ok: { type: 'yes-no', instructions: 'Is this a connection check?' },
			route: { type: 'choice', instructions: 'Where does it go?', options: { billing: 'Payments.', other: 'Anything else.' } },
		},
	);
	assert.deepEqual(result, {
		answers: {
			ok: { yes: 0.92 },
			route: { choice: 'billing', probabilities: { billing: 0.8, other: 0.2 } },
		},
		inputTokens: 1000,
		cost: 0.0001,
	});
	assert.equal(seen[0].request.headers.get('x-goog-api-key'), 'gemini-key');
	assert.equal(new URL(seen[0].request.url).pathname, '/v1beta/decisions');
	assert.deepEqual(seen[0].body, {
		model: 'gemini-decision-2',
		input: [{ type: 'text', text: JSON.stringify({ check: 'connection' }) }],
		questions: {
			ok: { type: 'noul', instructions: 'Is this a connection check?' },
			route: { type: 'choice', instructions: 'Where does it go?', criteria: { billing: 'Payments.', other: 'Anything else.' } },
		},
	});
});

test('Gemini decisions rejects a missing key, an API failure and a missing answer', async () => {
	const keyless = geminiDecisions({ apiUrl: API, apiKey: () => null, model: 'google/gemini-decision-2' });
	await assert.rejects(keyless.decide({}, { ok: { type: 'yes-no', instructions: 'OK?' } }), /needs a Gemini API key/);

	stubFetch(() => new Response('no', { status: 403 }));
	const decisions = geminiDecisions({ apiUrl: API, apiKey: () => 'gemini-key', model: 'google/gemini-decision-2' });
	await assert.rejects(decisions.decide({}, { ok: { type: 'yes-no', instructions: 'OK?' } }), /Gemini \/decisions: 403/);

	stubFetch(() => Response.json({ answers: {}, usage: { total_input_tokens: 10 } }));
	await assert.rejects(decisions.decide({}, { ok: { type: 'yes-no', instructions: 'OK?' } }), /no answer for ok/);
});

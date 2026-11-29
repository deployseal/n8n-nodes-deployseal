import { describe, expect, it } from 'vitest';
import type { IDataObject, IExecuteFunctions, ILoadOptionsFunctions } from 'n8n-workflow';
import { DeploySeal } from '../../nodes/DeploySeal/DeploySeal.node';
import { issueCreateBody, filterReviewsByName, simplifyIssue } from '../../nodes/DeploySeal/operations';
import { buildRequest, normaliseBaseUrl, segment } from '../../nodes/shared/transport';
import { DeploySealApi } from '../../credentials/DeploySealApi.credentials';
import { DeploySealTrigger } from '../../nodes/DeploySealTrigger/DeploySealTrigger.node';
import { fakeContext } from './helpers';

const REVIEW_ID = '1a2b3c4d-5e6f-4a8b-9c0d-1e2f3a4b5c6d';
const REVIEWS = [
	{ id: REVIEW_ID, name: 'Spring checkout release', status: 'Active' },
	{ id: '2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e', name: 'Winter catalogue refresh', status: 'Draft' },
];

const run = async (ctx: ReturnType<typeof fakeContext>) =>
	await new DeploySeal().execute.call(ctx as unknown as IExecuteFunctions);

describe('request building', () => {
	it('trims the base URL and falls back to production', () => {
		expect(normaliseBaseUrl('https://api.example.test///')).toBe('https://api.example.test');
		expect(normaliseBaseUrl('')).toBe('https://api.deployseal.com');
		expect(normaliseBaseUrl(undefined)).toBe('https://api.deployseal.com');
	});

	it('encodes path segments so an ID cannot change the path', () => {
		expect(segment('../webhooks')).toBe('..%2Fwebhooks');
		expect(segment(` ${REVIEW_ID} `)).toBe(REVIEW_ID);
	});

	it('builds JSON requests and leaves out an empty query', () => {
		expect(buildRequest('https://api.example.test/', 'GET', '/api/v1/campaigns', undefined, {})).toEqual({
			method: 'GET',
			url: 'https://api.example.test/api/v1/campaigns',
			headers: { Accept: 'application/json' },
			json: true,
		});
	});

	it('sends empty optional text as null, as the API expects', () => {
		expect(issueCreateBody({ title: 'T', severity: 'High', type: 'Bug', description: ' ', pageUrl: undefined })).toEqual({
			title: 'T',
			description: null,
			severity: 'High',
			type: 'Bug',
			pageUrl: null,
		});
	});

	it('finds reviews by part of the name, ignoring capitals', () => {
		expect(filterReviewsByName(REVIEWS, 'CHECKOUT').map((r) => r.id)).toEqual([REVIEW_ID]);
		expect(filterReviewsByName(REVIEWS, '')).toHaveLength(2);
	});

	it('keeps at most ten fields when simplifying an issue', () => {
		const simple = simplifyIssue({ id: 'x', title: 't', history: [], comments: [], description: 'd' });
		expect(simple).toEqual({ id: 'x', title: 't' });
	});
});

describe('credential', () => {
	const credential = new DeploySealApi();
	it('sends the key as a Bearer token', () => {
		expect(credential.authenticate.properties.headers).toEqual({ Authorization: '=Bearer {{$credentials.apiKey}}' });
	});
	it('tests with GET /api/v1/me against the base URL', () => {
		expect(credential.test.request.url).toBe('/api/v1/me');
		expect(credential.test.request.method).toBe('GET');
		expect(String(credential.test.request.baseURL)).toContain('$credentials.baseUrl');
		expect(credential.properties.find((p) => p.name === 'apiKey')?.typeOptions?.password).toBe(true);
	});
});

describe('DeploySeal node', () => {
	it('creates an issue in the chosen review', async () => {
		const ctx = fakeContext({
			params: {
				resource: 'issue',
				operation: 'create',
				reviewId: { __rl: true, mode: 'list', value: REVIEW_ID },
				title: 'Order total wrong after a discount',
				severity: 'High',
				type: 'UxFeedback',
				additionalFields: { pageUrl: 'https://staging.example.com/cart' },
			},
			respond: () => ({ id: '9b2c5d4e-1f2a-4b3c-8d7e-6f5a4b3c2d1e', seqNumber: 8 }),
		});
		const [out] = await run(ctx);
		expect(ctx.calls).toHaveLength(1);
		const { credentialType, options } = ctx.calls[0];
		expect(credentialType).toBe('deploySealApi');
		expect(options.method).toBe('POST');
		expect(options.url).toBe(`https://api.example.test/api/v1/campaigns/${REVIEW_ID}/issues`);
		expect(options.body).toEqual({
			title: 'Order total wrong after a discount',
			description: null,
			severity: 'High',
			type: 'UxFeedback',
			pageUrl: 'https://staging.example.com/cart',
		});
		expect(out).toEqual([{ json: { id: '9b2c5d4e-1f2a-4b3c-8d7e-6f5a4b3c2d1e', seqNumber: 8 }, pairedItem: { item: 0 } }]);
	});

	it('gets an issue, simplified', async () => {
		const ctx = fakeContext({
			params: { resource: 'issue', operation: 'get', issueId: 'abc', simplify: true },
			respond: () => ({ id: 'abc', seqNumber: 3, title: 't', status: 'New', history: [{}], comments: [] }),
		});
		const [out] = await run(ctx);
		expect(ctx.calls[0].options.url).toBe('https://api.example.test/api/v1/issues/abc');
		expect(ctx.calls[0].options.method).toBe('GET');
		expect(out[0].json).toEqual({ id: 'abc', seqNumber: 3, title: 't', status: 'New' });
	});

	it('pages through the issues of a review until the limit', async () => {
		const ctx = fakeContext({
			params: {
				resource: 'issue',
				operation: 'getAll',
				reviewId: { __rl: true, mode: 'id', value: REVIEW_ID },
				returnAll: true,
				filters: { status: 'New' },
			},
			respond: (o) => {
				const page = Number((o.qs as IDataObject).page);
				return { items: [{ id: `i${page}` }], page, pageSize: 200, total: 2, hasMore: page < 2 };
			},
		});
		const [out] = await run(ctx);
		expect(ctx.calls.map((c) => c.options.qs)).toEqual([
			{ status: 'New', page: 1, pageSize: 200 },
			{ status: 'New', page: 2, pageSize: 200 },
		]);
		expect(out.map((o) => o.json.id)).toEqual(['i1', 'i2']);
	});

	it('finds a review by name and passes the status filter to the API', async () => {
		const ctx = fakeContext({
			params: { resource: 'review', operation: 'findByName', name: 'spring', filters: { status: 'Active' } },
			respond: () => REVIEWS,
		});
		const [out] = await run(ctx);
		expect(ctx.calls[0].options.url).toBe('https://api.example.test/api/v1/campaigns');
		expect(ctx.calls[0].options.qs).toEqual({ status: 'Active' });
		expect(out.map((o) => o.json.id)).toEqual([REVIEW_ID]);
	});

	it('lists reviews up to the limit', async () => {
		const ctx = fakeContext({
			params: { resource: 'review', operation: 'getAll', returnAll: false, limit: 1, filters: {} },
			respond: () => REVIEWS,
		});
		const [out] = await run(ctx);
		expect(ctx.calls[0].options.qs).toBeUndefined();
		expect(out).toHaveLength(1);
	});

	it('fills the review dropdown, marking reviews that are not active', async () => {
		const ctx = fakeContext({ respond: () => REVIEWS });
		const result = await new DeploySeal().methods.listSearch.searchReviews.call(
			ctx as unknown as ILoadOptionsFunctions,
			'',
		);
		expect(result.results).toEqual([
			{ name: 'Spring checkout release', value: REVIEW_ID },
			{ name: 'Winter catalogue refresh (Draft)', value: '2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e' },
		]);
	});

	it('never says campaign to a person, and uses no em or en dashes', () => {
		// Option values and defaults are API names; everything else is read by a person.
		const strip = (key: string, value: unknown) => (['value', 'default', 'subtitle'].includes(key) ? undefined : value);
		const text = [
			JSON.stringify(new DeploySeal().description, strip),
			JSON.stringify(new DeploySealTrigger().description, strip),
			JSON.stringify(new DeploySealApi(), strip),
		].join('\n');
		expect(text.toLowerCase()).not.toContain('campaign');
		expect(text).not.toMatch(/[–—]/);
	});
});

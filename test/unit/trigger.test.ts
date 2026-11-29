import { describe, expect, it } from 'vitest';
import type { IHookFunctions, IWebhookFunctions } from 'n8n-workflow';
import { DeploySealTrigger } from '../../nodes/DeploySealTrigger/DeploySealTrigger.node';
import { signBody, verifySignature } from '../../nodes/shared/signature';
import { flattenEnvelope, TRIGGER_EVENT_VALUES } from '../../nodes/shared/events';
import { fakeContext } from './helpers';

const trigger = new DeploySealTrigger();
const hooks = trigger.webhookMethods.default;
const asHook = (ctx: ReturnType<typeof fakeContext>) => ctx as unknown as IHookFunctions;
const asWebhook = (ctx: ReturnType<typeof fakeContext>) => ctx as unknown as IWebhookFunctions;
const HOOK_URL = 'https://n8n.example.test/webhook/abc/webhook';
const SECRET = 'test-signing-secret';

const envelope = {
	id: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
	eventType: 'IssueCreated',
	occurredAt: '2026-09-03T14:21:07.415Z',
	data: { issueId: '9b2c', campaignId: '1a2b', title: 'Checkout button unresponsive', severity: 'High' },
};
const raw = Buffer.from(JSON.stringify(envelope), 'utf8');

describe('events', () => {
	it('offers the six events the Zapier app offers', () => {
		expect([...TRIGGER_EVENT_VALUES].sort()).toEqual(
			['CampaignLaunched', 'IssueClosed', 'IssueCreated', 'IssueUpdated', 'ReportSealed', 'TesterCompleted'].sort(),
		);
	});
	it('flattens the envelope one level', () => {
		expect(flattenEnvelope(envelope)).toEqual({
			id: envelope.id,
			eventType: 'IssueCreated',
			occurredAt: envelope.occurredAt,
			...envelope.data,
		});
	});
});

describe('signature', () => {
	it('matches the scheme in docs/webhooks (sha256= and lowercase hex)', () => {
		// HMAC-SHA256("key", "The quick brown fox jumps over the lazy dog"), a published test vector.
		expect(signBody('The quick brown fox jumps over the lazy dog', 'key')).toBe(
			'sha256=f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8',
		);
	});
	it('accepts the right signature and refuses the rest', () => {
		const good = signBody(raw, SECRET);
		expect(verifySignature(raw, good, SECRET)).toBe(true);
		expect(verifySignature(raw, [good], SECRET)).toBe(true);
		expect(verifySignature(raw, signBody(raw, 'other'), SECRET)).toBe(false);
		expect(verifySignature(Buffer.from(raw.toString() + ' '), good, SECRET)).toBe(false);
		expect(verifySignature(raw, 'sha256=short', SECRET)).toBe(false);
		expect(verifySignature(raw, undefined, SECRET)).toBe(false);
		expect(verifySignature(undefined, good, SECRET)).toBe(false);
	});
});

describe('subscribe and unsubscribe', () => {
	it('subscribes with POST /api/v1/webhooks and keeps the ID and secret', async () => {
		const ctx = fakeContext({
			params: { events: ['IssueCreated', 'IssueClosed'] },
			workflowName: 'Issues to the sheet',
			respond: () => ({ id: 'hook-1', url: HOOK_URL, events: ['IssueCreated', 'IssueClosed'], secret: SECRET }),
		});
		expect(await hooks.create.call(asHook(ctx))).toBe(true);
		expect(ctx.calls[0].credentialType).toBe('deploySealApi');
		expect(ctx.calls[0].options.method).toBe('POST');
		expect(ctx.calls[0].options.url).toBe('https://api.example.test/api/v1/webhooks');
		expect(ctx.calls[0].options.body).toEqual({
			url: HOOK_URL,
			events: ['IssueCreated', 'IssueClosed'],
			name: 'n8n: Issues to the sheet',
		});
		expect(ctx.staticData).toEqual({ webhookId: 'hook-1', webhookSecret: SECRET });
	});

	it('fails when the response has no secret and deletes the endpoint it just made', async () => {
		const ctx = fakeContext({
			params: { events: ['IssueCreated'] },
			respond: (o) => (o.method === 'POST' ? { id: 'hook-2', url: HOOK_URL, events: ['IssueCreated'] } : { statusCode: 204 }),
		});
		expect(await hooks.create.call(asHook(ctx))).toBe(false);
		expect(ctx.calls.map((c) => `${c.options.method} ${c.options.url}`)).toEqual([
			'POST https://api.example.test/api/v1/webhooks',
			'DELETE https://api.example.test/api/v1/webhooks/hook-2',
		]);
		expect(ctx.staticData).toEqual({});
	});

	it('still fails without a secret when the clean-up delete itself fails', async () => {
		const ctx = fakeContext({
			params: { events: ['IssueCreated'] },
			respond: (o) => {
				if (o.method === 'POST') return { id: 'hook-3', secret: '' };
				throw new Error('network down');
			},
		});
		expect(await hooks.create.call(asHook(ctx))).toBe(false);
		expect(ctx.calls).toHaveLength(2);
		expect(ctx.staticData).toEqual({});
	});

	it('fails without a delete when the response has neither an ID nor a secret', async () => {
		const ctx = fakeContext({ params: { events: ['IssueCreated'] }, respond: () => ({}) });
		expect(await hooks.create.call(asHook(ctx))).toBe(false);
		expect(ctx.calls).toHaveLength(1);
		expect(ctx.staticData).toEqual({});
	});

	it('knows when its endpoint still exists', async () => {
		const ctx = fakeContext({
			staticData: { webhookId: 'hook-1', webhookSecret: SECRET },
			respond: () => [{ id: 'hook-1', url: HOOK_URL }],
		});
		expect(await hooks.checkExists.call(asHook(ctx))).toBe(true);
		expect(ctx.calls[0].options.url).toBe('https://api.example.test/api/v1/webhooks');
	});

	it('forgets an endpoint that was deleted in DeploySeal', async () => {
		const ctx = fakeContext({ staticData: { webhookId: 'hook-1', webhookSecret: SECRET }, respond: () => [] });
		expect(await hooks.checkExists.call(asHook(ctx))).toBe(false);
		expect(ctx.staticData).toEqual({});
	});

	it('does not call the API when nothing was subscribed', async () => {
		const ctx = fakeContext({});
		expect(await hooks.checkExists.call(asHook(ctx))).toBe(false);
		expect(ctx.calls).toHaveLength(0);
	});

	it('unsubscribes with DELETE /api/v1/webhooks/{id}', async () => {
		const ctx = fakeContext({ staticData: { webhookId: 'hook-1', webhookSecret: SECRET }, respond: () => ({ statusCode: 204 }) });
		expect(await hooks.delete.call(asHook(ctx))).toBe(true);
		expect(ctx.calls[0].options.method).toBe('DELETE');
		expect(ctx.calls[0].options.url).toBe('https://api.example.test/api/v1/webhooks/hook-1');
		expect(ctx.staticData).toEqual({});
	});

	it('treats an endpoint that is already gone as unsubscribed', async () => {
		const ctx = fakeContext({ staticData: { webhookId: 'hook-1' }, respond: () => ({ statusCode: 404 }) });
		expect(await hooks.delete.call(asHook(ctx))).toBe(true);
	});

	it('reports a failed unsubscribe and keeps the ID to try again', async () => {
		const ctx = fakeContext({ staticData: { webhookId: 'hook-1' }, respond: () => ({ statusCode: 500 }) });
		expect(await hooks.delete.call(asHook(ctx))).toBe(false);
		expect(ctx.staticData).toEqual({ webhookId: 'hook-1' });
	});
});

describe('deliveries', () => {
	it('starts the workflow on a correctly signed delivery', async () => {
		const ctx = fakeContext({
			staticData: { webhookId: 'hook-1', webhookSecret: SECRET },
			request: { headers: { 'x-deployseal-signature': signBody(raw, SECRET) }, rawBody: raw, body: envelope },
		});
		const result = await trigger.webhook.call(asWebhook(ctx));
		expect(result.workflowData?.[0][0].json).toEqual(flattenEnvelope(envelope));
	});

	it('turns away a delivery with a wrong signature and does not run', async () => {
		const ctx = fakeContext({
			staticData: { webhookId: 'hook-1', webhookSecret: SECRET },
			request: { headers: { 'x-deployseal-signature': signBody(raw, 'wrong') }, rawBody: raw, body: envelope },
		});
		const result = await trigger.webhook.call(asWebhook(ctx));
		expect(result).toEqual({ noWebhookResponse: true });
		expect(ctx.response.statusCode).toBe(401);
	});

	it('turns away a delivery with no signature', async () => {
		const ctx = fakeContext({
			staticData: { webhookId: 'hook-1', webhookSecret: SECRET },
			request: { headers: {}, rawBody: raw, body: envelope },
		});
		expect(await trigger.webhook.call(asWebhook(ctx))).toEqual({ noWebhookResponse: true });
	});

	it('turns away every delivery with 401 when no secret is stored, even a signed one', async () => {
		const ctx = fakeContext({
			staticData: { webhookId: 'hook-1' },
			request: { headers: { 'x-deployseal-signature': signBody(raw, SECRET) }, rawBody: raw, body: envelope },
		});
		const result = await trigger.webhook.call(asWebhook(ctx));
		expect(result).toEqual({ noWebhookResponse: true });
		expect(result.workflowData).toBeUndefined();
		expect(ctx.response.statusCode).toBe(401);
	});

	it('turns away an unsigned delivery with 401 when nothing was ever subscribed', async () => {
		const ctx = fakeContext({ request: { headers: {}, rawBody: raw, body: envelope } });
		expect(await trigger.webhook.call(asWebhook(ctx))).toEqual({ noWebhookResponse: true });
		expect(ctx.response.statusCode).toBe(401);
	});
});

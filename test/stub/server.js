'use strict';

/**
 * A small stand-in for the DeploySeal public API, for the Docker run in
 * test/e2e. No dependencies. Shapes follow the real controllers in
 * apps/api/DeploySeal.Api/Controllers/V1 (camelCase JSON, enums as strings,
 * problem+json errors):
 *
 *   GET    /api/v1/me                      ApiKeyContextDto
 *   GET    /api/v1/campaigns[?status=]     PublicCampaignDto[]
 *   GET    /api/v1/campaigns/{id}/issues   PublicPage<PublicIssueSummaryDto>
 *   POST   /api/v1/campaigns/{id}/issues   201 CreatePublicIssueResponse
 *   GET    /api/v1/issues/{id}             PublicIssueDto
 *   GET    /api/v1/webhooks                PublicWebhookDto[]
 *   POST   /api/v1/webhooks                201 CreatePublicWebhookResponse (with the secret)
 *   DELETE /api/v1/webhooks/{id}           204, or 404
 *
 * Control routes for the test, not part of the API:
 *   GET  /_stub/state     what the stub holds and every API call it answered
 *   POST /_stub/deliver   { event, data, tamper } sends a signed delivery to every
 *                         subscribed endpoint, as the outbox does, and reports the replies
 *
 * The API key is a made-up test value, set with STUB_API_KEY.
 */

const http = require('node:http');
const crypto = require('node:crypto');

const PORT = Number(process.env.PORT || 4010);
const API_KEY = process.env.STUB_API_KEY || 'ds_live_stub_test_key';

const REVIEW_ID = '1a2b3c4d-5e6f-4a8b-9c0d-1e2f3a4b5c6d';
const SITE_ID = '5f1c2d3e-4a5b-4c6d-8e7f-9a0b1c2d3e4f';

const state = {
	calls: [],
	reviews: [
		{
			id: REVIEW_ID,
			name: 'Spring checkout release',
			status: 'Active',
			siteId: SITE_ID,
			siteName: 'acme-store.example',
			readinessLevel: 'ReadyWithIssues',
			gate: 'awaiting-signoff',
			createdAt: '2026-08-30T09:12:44.101Z',
		},
		{
			id: '2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e',
			name: 'Winter catalogue refresh',
			status: 'Draft',
			siteId: SITE_ID,
			siteName: 'acme-store.example',
			readinessLevel: 'NotReady',
			gate: 'testing-not-started',
			createdAt: '2026-08-12T10:00:00.000Z',
		},
	],
	issues: [],
	webhooks: [],
};

const problem = (res, status, title, detail) => {
	res.writeHead(status, { 'Content-Type': 'application/problem+json' });
	res.end(JSON.stringify({ status, title, detail }));
};

const json = (res, status, body) => {
	res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
	res.end(JSON.stringify(body));
};

const readBody = (req) =>
	new Promise((resolve) => {
		const chunks = [];
		req.on('data', (c) => chunks.push(c));
		req.on('end', () => {
			const text = Buffer.concat(chunks).toString('utf8');
			try {
				resolve(text ? JSON.parse(text) : undefined);
			} catch {
				resolve(Symbol.for('invalid'));
			}
		});
	});

const authorised = (req) => {
	const header = req.headers.authorization || '';
	const apiKey = req.headers['x-api-key'] || '';
	return header === `Bearer ${API_KEY}` || apiKey === API_KEY;
};

const SEVERITIES = ['Critical', 'High', 'Medium', 'Low', 'Trivial'];
const TYPES = ['Bug', 'UxFeedback', 'ContentError', 'PerformanceIssue', 'AccessibilityIssue', 'Other'];
const EVENTS = [
	'CampaignCreated', 'CampaignLaunched', 'CampaignClosed', 'ReportSealed', 'TesterInvited',
	'TesterStarted', 'TesterCompleted', 'TesterApproved', 'TesterRejected', 'IssueCreated',
	'IssueUpdated', 'IssueClosed', 'RetestRequested', 'RetestCompleted', 'FeedbackSubmitted',
];

const sign = (body, secret) => 'sha256=' + crypto.createHmac('sha256', secret).update(body, 'utf8').digest('hex');

async function deliver({ event, data, tamper }) {
	const envelope = {
		id: crypto.randomUUID(),
		eventType: event,
		occurredAt: new Date().toISOString(),
		data: data || {},
	};
	const body = JSON.stringify(envelope);
	const targets = state.webhooks.filter((w) => w.events.length === 0 || w.events.includes(event));
	const results = [];
	for (const hook of targets) {
		const signature = tamper ? sign(body, 'not-the-secret') : sign(body, hook.secret);
		try {
			const response = await fetch(hook.url, {
				method: 'POST',
				redirect: 'manual',
				headers: {
					'Content-Type': 'application/json',
					'X-DeploySeal-Event': event,
					'X-DeploySeal-Delivery': crypto.randomUUID(),
					'X-DeploySeal-Signature': signature,
				},
				body,
				signal: AbortSignal.timeout(10000),
			});
			results.push({ hookId: hook.id, url: hook.url, status: response.status, body: (await response.text()).slice(0, 500) });
		} catch (error) {
			results.push({ hookId: hook.id, url: hook.url, status: 0, body: String(error) });
		}
	}
	return { envelope, results };
}

const server = http.createServer(async (req, res) => {
	const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
	const path = url.pathname.replace(/\/+$/, '');
	const body = ['POST', 'PUT', 'PATCH'].includes(req.method) ? await readBody(req) : undefined;

	if (path === '/_stub/state') return json(res, 200, state);
	if (path === '/_stub/deliver' && req.method === 'POST') return json(res, 200, await deliver(body || {}));
	if (path === '/healthz') return json(res, 200, { ok: true });

	state.calls.push({
		method: req.method,
		path: url.pathname,
		query: Object.fromEntries(url.searchParams),
		authorization: req.headers.authorization ? req.headers.authorization.replace(/^(Bearer ds_live_).+$/, '$1…') : null,
		body: body === Symbol.for('invalid') ? '(invalid JSON)' : body,
	});

	if (!path.startsWith('/api/v1/')) return problem(res, 404, 'Not found.', 'No such route.');
	// As the real API, whose routes take {id:guid}: an ID that is not a GUID matches no route,
	// so the answer is a bare 404 with no body.
	const idSegment = path.match(/^\/api\/v1\/(?:campaigns|issues|webhooks)\/([^/]+)/);
	if (idSegment && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(idSegment[1])) {
		res.writeHead(404);
		return res.end();
	}
	if (!authorised(req)) return problem(res, 401, 'Unauthorized', 'The API key is missing, revoked or wrong.');
	if (body === Symbol.for('invalid')) return problem(res, 400, 'Bad request.', 'The body is not valid JSON.');

	let m;
	if (path === '/api/v1/me' && req.method === 'GET') {
		return json(res, 200, {
			organization: { id: '0d1e2f3a-4b5c-4d6e-8f7a-9b0c1d2e3f4a', name: 'Fernbrook Studio' },
			key: { id: '3c4d5e6f-7a8b-4c9d-8e0f-1a2b3c4d5e6f', name: 'n8n', scopes: ['read', 'write', 'webhooks'] },
		});
	}

	if (path === '/api/v1/campaigns' && req.method === 'GET') {
		const status = url.searchParams.get('status');
		return json(res, 200, state.reviews.filter((r) => !status || r.status.toLowerCase() === status.toLowerCase()));
	}

	if ((m = path.match(/^\/api\/v1\/campaigns\/([^/]+)\/issues$/))) {
		const review = state.reviews.find((r) => r.id === m[1]);
		if (!review) return problem(res, 404, 'Not found.', `Review ${m[1]} was not found.`);
		if (req.method === 'GET') {
			const page = Math.max(1, Number(url.searchParams.get('page') || 1));
			const pageSize = Math.min(200, Math.max(1, Number(url.searchParams.get('pageSize') || 50)));
			const all = state.issues.filter((i) => i.campaignId === review.id);
			const items = all.slice((page - 1) * pageSize, page * pageSize).map((i) => ({
				id: i.id, seqNumber: i.seqNumber, title: i.title, type: i.type, severity: i.severity,
				status: i.status, assigneeName: i.assigneeName, pageUrl: i.pageUrl, createdAt: i.createdAt,
			}));
			return json(res, 200, { items, page, pageSize, total: all.length, hasMore: page * pageSize < all.length });
		}
		if (req.method === 'POST') {
			// As the real API: an unknown severity or type fails JSON binding with 400, before validation.
			const bindErrors = {};
			if (body && body.severity !== undefined && !SEVERITIES.includes(body.severity)) bindErrors['$.severity'] = ['The JSON value could not be converted.'];
			if (body && body.type !== undefined && !TYPES.includes(body.type)) bindErrors['$.type'] = ['The JSON value could not be converted.'];
			if (Object.keys(bindErrors).length) {
				res.writeHead(400, { 'Content-Type': 'application/problem+json; charset=utf-8' });
				return res.end(JSON.stringify({ status: 400, title: 'One or more validation errors occurred.', errors: { request: ['The request field is required.'], ...bindErrors } }));
			}
			const errors = {};
			if (!body || typeof body.title !== 'string' || body.title.trim() === '') errors.Title = ["'Title' must not be empty."];
			if (!body || !SEVERITIES.includes(body.severity)) errors.Severity = ['Unknown severity.'];
			if (!body || !TYPES.includes(body.type)) errors.Type = ['Unknown type.'];
			if (Object.keys(errors).length) {
				res.writeHead(422, { 'Content-Type': 'application/problem+json' });
				return res.end(JSON.stringify({ status: 422, title: 'Validation failed.', errors }));
			}
			const now = new Date().toISOString();
			const issue = {
				id: crypto.randomUUID(),
				seqNumber: state.issues.filter((i) => i.campaignId === review.id).length + 1,
				campaignId: review.id, campaignName: review.name, siteId: review.siteId, siteName: review.siteName,
				type: body.type, severity: body.severity, status: 'New', title: body.title,
				description: body.description ?? null, stepsToReproduce: null, expectedBehavior: null, actualBehavior: null,
				pageUrl: body.pageUrl ?? null, pageTitle: null, browserName: null, browserVersion: null,
				operatingSystem: null, deviceType: null, screenResolution: null, screenshotUrl: null,
				assigneeName: null, testerEmail: null, duplicateOfId: null, duplicateOfSeqNumber: null,
				createdAt: now, updatedAt: now, history: [], comments: [],
			};
			state.issues.push(issue);
			return json(res, 201, { id: issue.id, seqNumber: issue.seqNumber });
		}
	}

	if ((m = path.match(/^\/api\/v1\/issues\/([^/]+)$/)) && req.method === 'GET') {
		const issue = state.issues.find((i) => i.id === m[1]);
		return issue ? json(res, 200, issue) : problem(res, 404, 'Not found.', `Issue ${m[1]} was not found.`);
	}

	if (path === '/api/v1/webhooks' && req.method === 'GET') {
		return json(res, 200, state.webhooks.map(({ secret, ...w }) => w));
	}

	if (path === '/api/v1/webhooks' && req.method === 'POST') {
		const events = (body && body.events) || [];
		const unknown = events.find((e) => !EVENTS.some((k) => k.toLowerCase() === String(e).toLowerCase()));
		if (unknown !== undefined || !body || typeof body.url !== 'string') {
			res.writeHead(422, { 'Content-Type': 'application/problem+json' });
			return res.end(JSON.stringify({ status: 422, title: 'Validation failed.', errors: { events: [`Unknown event '${unknown}'.`] } }));
		}
		const hook = {
			id: crypto.randomUUID(),
			name: body.name && body.name.trim() ? body.name.trim() : 'API · n8n',
			url: body.url,
			events,
			isEnabled: true,
			source: 'Api',
			createdAt: new Date().toISOString(),
			secret: crypto.randomBytes(32).toString('base64url'),
		};
		state.webhooks.push(hook);
		return json(res, 201, { id: hook.id, url: hook.url, events: hook.events, secret: hook.secret });
	}

	if ((m = path.match(/^\/api\/v1\/webhooks\/([^/]+)$/)) && req.method === 'DELETE') {
		const index = state.webhooks.findIndex((w) => w.id === m[1]);
		if (index < 0) {
			res.writeHead(404);
			return res.end();
		}
		state.webhooks.splice(index, 1);
		res.writeHead(204);
		return res.end();
	}

	return problem(res, 404, 'Not found.', 'No such route.');
});

server.listen(PORT, () => console.log(`DeploySeal API stub on port ${PORT}`));

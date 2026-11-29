// The Docker run: n8n (official image) with this package installed, against
// test/stub/server.js. Drives n8n through its own REST API and proves, in order:
//
//   1. both nodes and the credential are loaded by n8n
//   2. the credential test passes against the stub (and fails with a wrong key)
//   3. an action workflow runs: Find review by name, Create issue in review, Get issue
//   4. activating a workflow with the trigger subscribes (POST /api/v1/webhooks)
//   5. a signed delivery starts that workflow; a badly signed one is turned away
//   6. deactivating it unsubscribes (DELETE /api/v1/webhooks/{id})
//
// Usage (from the package folder):  node test/e2e/run.mjs [--keep]
// Needs Docker. Uses host ports 5679 (n8n) and 5680 (stub control, 127.0.0.1 only).
// Every container and the network are named deployseal-n8n-*; they are removed at
// the end unless --keep is passed.
//
// Real mode:  DS_SEED=path/to/seed.json node test/e2e/run.mjs --real [--keep]
// No stub. Starts only n8n (docker-compose.real.yml) on the Docker network of a real
// DeploySeal API that is already running, and proves the package against it. The seed
// file (never copied into the repo) gives: api (from the host), apiInNetwork (from
// n8n), network, apiKey (read, write and webhooks scopes), campaignId, reviewName.
// The API takes only public HTTPS webhook addresses, so n8n's WEBHOOK_URL is
// https://n8n.example.org/: subscribing is proven, deliveries are not (the stub run
// proves those). See mainReal() for the checks.

import { execSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..', '..');
const real = process.argv.includes('--real');
const compose = `docker compose -f "${join(here, real ? 'docker-compose.real.yml' : 'docker-compose.yml')}"`;
const keep = process.argv.includes('--keep');

const N8N = 'http://localhost:5679';
const STUB = 'http://127.0.0.1:5680';
const STUB_IN_NETWORK = 'http://deployseal-n8n-stub:4010';
// Made-up values for a throwaway container, created fresh on every run.
const API_KEY = `ds_live_e2e_${randomBytes(12).toString('hex')}`;
const OWNER = { email: 'owner@example.com', firstName: 'Test', lastName: 'Owner', password: `E2e-${randomBytes(9).toString('base64url')}9a` };

const results = [];
const check = (name, ok, detail = '') => {
	results.push({ name, ok });
	console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `\n      ${detail}` : ''}`);
	return ok;
};
const sh = (cmd, opts = {}) => execSync(cmd, { cwd: root, stdio: 'pipe', encoding: 'utf8', ...opts });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const short = (value) => JSON.stringify(value).slice(0, 600);

let cookie = '';
async function n8n(method, path, body) {
	const res = await fetch(`${N8N}${path}`, {
		method,
		headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), 'browser-id': 'e2e' },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	const setCookie = res.headers.get('set-cookie');
	if (setCookie) cookie = setCookie.split(';')[0];
	const text = await res.text();
	let data;
	try {
		data = JSON.parse(text);
	} catch {
		data = text;
	}
	return { status: res.status, data: data && typeof data === 'object' && 'data' in data ? data.data : data };
}
const stub = async (method, path, body) => {
	const res = await fetch(`${STUB}${path}`, {
		method,
		headers: { 'Content-Type': 'application/json' },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	return await res.json();
};

async function waitFor(what, probe, seconds = 120) {
	for (let i = 0; i < seconds; i++) {
		try {
			if (await probe()) return true;
		} catch {
			/* not up yet */
		}
		await sleep(1000);
	}
	throw new Error(`Gave up waiting for ${what}`);
}

/** n8n 2.x publishes a workflow with POST /activate; older builds take PATCH { active }. */
async function setActive(workflow, active) {
	const verb = active ? 'activate' : 'deactivate';
	let r = await n8n('POST', `/rest/workflows/${workflow.id}/${verb}`, { versionId: workflow.versionId });
	if (r.status === 404) {
		r = await n8n('PATCH', `/rest/workflows/${workflow.id}`, { active, versionId: workflow.versionId });
	}
	if (r.data && r.data.versionId) workflow.versionId = r.data.versionId;
	return r;
}

function stagePackage() {
	sh('npm run build', { stdio: 'inherit' });
	const stage = join(here, '.stage');
	rmSync(stage, { recursive: true, force: true });
	const target = join(stage, 'node_modules', 'n8n-nodes-deployseal');
	mkdirSync(target, { recursive: true });
	sh(`npm pack --pack-destination "${stage}"`);
	const tgz = readdirSync(stage).find((f) => f.endsWith('.tgz'));
	// Relative paths, run inside the stage folder: GNU tar reads "D:..." as a remote host.
	sh(`tar -xzf ${tgz} -C node_modules/n8n-nodes-deployseal --strip-components=1`, { cwd: stage });
	console.log(`Packed ${tgz}; files: ${sh(`tar -tzf ${tgz}`, { cwd: stage }).trim().split('\n').join(', ')}`);
}

async function main() {
	stagePackage();
	sh(`${compose} down -v --remove-orphans`);
	sh(`${compose} up -d`, { env: { ...process.env, STUB_API_KEY: API_KEY } });
	await waitFor('the stub', async () => (await fetch(`${STUB}/healthz`)).ok, 60);
	const { nodeTypes, credTypes } = await startAndSignIn();
	await stubChecks(nodeTypes, credTypes);
}

/** Waits for n8n, sets up the owner and signs in, and reads the loaded node and credential types. */
async function startAndSignIn() {
	// /healthz answers while migrations still run; readiness and a JSON nodes list mean it is serving.
	await waitFor('n8n', async () => (await fetch(`${N8N}/healthz/readiness`)).ok, 300);
	await waitFor('the n8n editor API', async () => {
		const res = await fetch(`${N8N}/rest/settings`);
		return res.ok && (res.headers.get('content-type') || '').includes('json');
	}, 120);
	console.log(`n8n ${sh('docker exec deployseal-n8n-app n8n --version').trim()} is up on ${N8N}`);

	// Owner account, then a signed-in session for the REST API.
	let r = await n8n('POST', '/rest/owner/setup', OWNER);
	if (r.status !== 200) r = await n8n('POST', '/rest/login', { emailOrLdapLoginId: OWNER.email, password: OWNER.password });
	if (!check('n8n owner set up and signed in', r.status === 200 && Boolean(cookie), `status ${r.status}`)) throw new Error('No session');

	// 1. The package is loaded. The type lists are large files n8n writes after start-up,
	// so a read can catch one half written: read until it parses.
	const types = async (file) => {
		let parsed;
		await waitFor(`/types/${file}`, async () => {
			const res = await fetch(`${N8N}/types/${file}`, { headers: { Cookie: cookie, 'browser-id': 'e2e' } });
			parsed = JSON.parse(await res.text());
			return Array.isArray(parsed);
		}, 60);
		return parsed;
	};
	const nodeTypes = await types('nodes.json');
	const credTypes = await types('credentials.json');
	return { nodeTypes, credTypes };
}

async function stubChecks(nodeTypes, credTypes) {
	let r;
	const ours = nodeTypes.filter((t) => String(t.name).startsWith('n8n-nodes-deployseal.'));
	check(
		'both nodes are loaded',
		['n8n-nodes-deployseal.deploySeal', 'n8n-nodes-deployseal.deploySealTrigger'].every((n) => ours.some((t) => t.name === n)),
		ours.map((t) => `${t.name} ("${t.displayName}")`).join(', '),
	);
	const cred = credTypes.find((c) => c.name === 'deploySealApi');
	check('the DeploySeal API credential is loaded', Boolean(cred), cred ? `"${cred.displayName}", fields: ${cred.properties.map((p) => p.name).join(', ')}` : '');

	// 2. Credential test against the stub.
	const credentialData = { apiKey: API_KEY, baseUrl: STUB_IN_NETWORK };
	r = await n8n('POST', '/rest/credentials', { name: 'DeploySeal (stub)', type: 'deploySealApi', data: credentialData });
	const credential = r.data;
	check('credential saved', r.status === 200 && Boolean(credential?.id), `status ${r.status} ${short(r.data).slice(0, 200)}`);
	r = await n8n('POST', '/rest/credentials/test', { credentials: { id: credential.id, name: credential.name, type: 'deploySealApi', data: credentialData } });
	check('credential test passes (GET /api/v1/me)', r.data?.status === 'OK', short(r.data));
	const wrongData = { ...credentialData, apiKey: 'ds_live_wrong' };
	const wrong = (await n8n('POST', '/rest/credentials', { name: 'DeploySeal (wrong key)', type: 'deploySealApi', data: wrongData })).data;
	r = await n8n('POST', '/rest/credentials/test', { credentials: { id: wrong.id, name: wrong.name, type: 'deploySealApi', data: wrongData } });
	check('credential test fails with a wrong key', r.data?.status === 'Error', short(r.data));

	const creds = { deploySealApi: { id: credential.id, name: credential.name } };
	const ds = (name, position, parameters) => ({
		id: randomUUID(), name, type: 'n8n-nodes-deployseal.deploySeal', typeVersion: 1, position, parameters, credentials: creds,
	});

	// 3. An action workflow, started by a Webhook node so it can be run over HTTP.
	const actionPath = `ds-action-${randomBytes(4).toString('hex')}`;
	r = await n8n('POST', '/rest/workflows', {
		name: 'DeploySeal actions (e2e)',
		active: false,
		settings: { executionOrder: 'v1' },
		nodes: [
			{
				id: randomUUID(), name: 'Webhook', type: 'n8n-nodes-base.webhook', typeVersion: 2, position: [0, 0], webhookId: randomUUID(),
				parameters: { httpMethod: 'POST', path: actionPath, responseMode: 'lastNode', options: {} },
			},
			ds('Find review', [220, 0], { resource: 'review', operation: 'findByName', name: 'spring checkout', filters: {} }),
			ds('Create issue', [440, 0], {
				resource: 'issue', operation: 'create',
				reviewId: { __rl: true, mode: 'id', value: '={{ $json.id }}' },
				title: 'Order total wrong after a discount', severity: 'High', type: 'Bug',
				additionalFields: { pageUrl: 'https://staging.example.com/cart', description: 'Filed from the n8n e2e run.' },
			}),
			ds('Get issue', [660, 0], { resource: 'issue', operation: 'get', issueId: '={{ $json.id }}', simplify: true }),
		],
		connections: {
			Webhook: { main: [[{ node: 'Find review', type: 'main', index: 0 }]] },
			'Find review': { main: [[{ node: 'Create issue', type: 'main', index: 0 }]] },
			'Create issue': { main: [[{ node: 'Get issue', type: 'main', index: 0 }]] },
		},
	});
	const actionWf = r.data;
	check('action workflow saved', r.status === 200 && Boolean(actionWf?.id), `status ${r.status} ${short(r.data).slice(0, 300)}`);
	r = await setActive(actionWf, true);
	check('action workflow activated', r.status === 200, `status ${r.status} ${short(r.data).slice(0, 300)}`);
	// Publishing registers the production webhook a moment later: retry while it is not there yet.
	let actionRes;
	let actionOut;
	await waitFor('the action webhook', async () => {
		actionRes = await fetch(`${N8N}/webhook/${actionPath}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
		actionOut = await actionRes.json().catch(() => null);
		return actionRes.status !== 404;
	}, 30).catch(() => {});
	console.log(`      workflow answered ${actionRes.status}: ${short(actionOut)}`);
	const state1 = await stub('GET', '/_stub/state');
	const createCall = state1.calls.find((c) => c.method === 'POST' && /\/api\/v1\/campaigns\/[^/]+\/issues$/.test(c.path));
	check(
		'Find review by name, Create issue in review and Get issue ran against the API',
		actionRes.status === 200 && actionOut?.title === 'Order total wrong after a discount' && actionOut?.seqNumber === 1 && actionOut?.campaignName === 'Spring checkout release',
		`stub saw: ${state1.calls.map((c) => `${c.method} ${c.path}${Object.keys(c.query).length ? '?' + new URLSearchParams(c.query) : ''}`).join(' | ')}`,
	);
	check(
		'the issue was filed with the Bearer key and the body the API expects',
		createCall?.authorization === 'Bearer ds_live_…' &&
			JSON.stringify(createCall.body) === JSON.stringify({ title: 'Order total wrong after a discount', description: 'Filed from the n8n e2e run.', severity: 'High', type: 'Bug', pageUrl: 'https://staging.example.com/cart' }),
		short(createCall),
	);
	await setActive(actionWf, false);

	// 4. Trigger workflow: activating it subscribes.
	r = await n8n('POST', '/rest/workflows', {
		name: 'DeploySeal trigger (e2e)',
		active: false,
		settings: { executionOrder: 'v1' },
		nodes: [
			{
				id: randomUUID(), name: 'DeploySeal Trigger', type: 'n8n-nodes-deployseal.deploySealTrigger', typeVersion: 1,
				position: [0, 0], webhookId: randomUUID(), parameters: { events: ['IssueCreated', 'IssueClosed'] }, credentials: creds,
			},
		],
		connections: {},
	});
	const triggerWf = r.data;
	check('trigger workflow saved', r.status === 200 && Boolean(triggerWf?.id), `status ${r.status}`);
	r = await setActive(triggerWf, true);
	let state2 = await stub('GET', '/_stub/state');
	await waitFor('the subscription', async () => (state2 = await stub('GET', '/_stub/state')).webhooks.length > 0, 30).catch(() => {});
	const hook = state2.webhooks[0] ?? { id: '(none)', url: '', events: [] };
	check(
		'activating subscribes with POST /api/v1/webhooks',
		r.status === 200 && state2.webhooks.length === 1 && hook.url.startsWith('http://deployseal-n8n-app:5678/webhook/') && JSON.stringify(hook.events) === '["IssueCreated","IssueClosed"]',
		`activate ${r.status}; stub holds ${short(state2.webhooks.map(({ secret, ...w }) => w))}`,
	);

	// 5. Deliveries.
	const executions = async () => {
		const e = await n8n('GET', `/rest/executions?filter=${encodeURIComponent(JSON.stringify({ workflowId: triggerWf.id }))}`);
		return e.data?.results ?? e.data ?? [];
	};
	const data = { issueId: randomUUID(), campaignId: '1a2b3c4d-5e6f-4a8b-9c0d-1e2f3a4b5c6d', title: 'Checkout button unresponsive', severity: 'High', type: 'Bug', status: 'New', pageUrl: 'https://staging.example.com/checkout' };
	const good = await stub('POST', '/_stub/deliver', { event: 'IssueCreated', data });
	let runs = [];
	await waitFor('the execution', async () => (runs = await executions()).length >= 1, 30).catch(() => {});
	let detail = '';
	if (runs[0]) {
		const ex = await n8n('GET', `/rest/executions/${runs[0].id}`);
		detail = typeof ex.data?.data === 'string' ? ex.data.data : JSON.stringify(ex.data);
	}
	check(
		'a signed delivery is accepted and starts the workflow',
		good.results[0]?.status === 200 && runs.length === 1 && detail.includes('Checkout button unresponsive') && detail.includes(good.envelope.id),
		`delivery answered ${good.results[0]?.status} ${good.results[0]?.body}; executions: ${runs.map((x) => `${x.id} ${x.status}`).join(', ')}`,
	);
	const bad = await stub('POST', '/_stub/deliver', { event: 'IssueCreated', data, tamper: true });
	await sleep(3000);
	const runsAfter = await executions();
	check(
		'a badly signed delivery is turned away with 401 and does not run',
		bad.results[0]?.status === 401 && runsAfter.length === 1,
		`delivery answered ${bad.results[0]?.status} ${bad.results[0]?.body}; executions now ${runsAfter.length}`,
	);

	// 6. Deactivating unsubscribes.
	r = await setActive(triggerWf, false);
	let state3 = await stub('GET', '/_stub/state');
	await waitFor('the unsubscribe', async () => (state3 = await stub('GET', '/_stub/state')).webhooks.length === 0, 30).catch(() => {});
	const del = state3.calls.filter((c) => c.method === 'DELETE');
	check(
		'deactivating unsubscribes with DELETE /api/v1/webhooks/{id}',
		r.status === 200 && state3.webhooks.length === 0 && del.some((c) => c.path === `/api/v1/webhooks/${hook.id}`),
		`deactivate ${r.status}; DELETE calls: ${del.map((c) => c.path).join(', ')}; endpoints left ${state3.webhooks.length}`,
	);
}

// ---------------------------------------------------------------------------
// Real mode
// ---------------------------------------------------------------------------

/** n8n keeps execution data in the "flatted" format: an array whose strings are indexes into itself. */
function unflatten(text) {
	const input = JSON.parse(text);
	const seen = new Set();
	const revive = (obj) => {
		if (seen.has(obj)) return obj;
		seen.add(obj);
		for (const key of Object.keys(obj)) {
			if (typeof obj[key] !== 'string') continue;
			const target = input[Number(obj[key])];
			obj[key] = target;
			if (target && typeof target === 'object') revive(target);
		}
		return obj;
	};
	return input[0] && typeof input[0] === 'object' ? revive(input[0]) : input[0];
}

async function mainReal() {
	const seedPath = process.env.DS_SEED;
	if (!seedPath) throw new Error('Real mode needs DS_SEED, the path of the seed file');
	const seed = JSON.parse(readFileSync(seedPath, 'utf8'));
	for (const field of ['api', 'apiInNetwork', 'apiKey', 'campaignId', 'reviewName']) {
		if (!seed[field]) throw new Error(`The seed file has no ${field}`);
	}
	const api = async (method, path) => {
		const res = await fetch(`${seed.api}${path}`, { method, headers: { Authorization: `Bearer ${seed.apiKey}`, Accept: 'application/json' } });
		const text = await res.text();
		return { status: res.status, data: text ? JSON.parse(text) : undefined };
	};
	const me = await api('GET', '/api/v1/me');
	if (me.status !== 200) throw new Error(`The real API at ${seed.api} answered GET /api/v1/me with ${me.status}`);
	console.log(`Real DeploySeal API at ${seed.api} (n8n uses ${seed.apiInNetwork}); organisation "${me.data?.organization?.name}", key scopes ${JSON.stringify(me.data?.key?.scopes)}`);

	stagePackage();
	sh(`${compose} down -v --remove-orphans`, { env: { ...process.env, DS_NETWORK: seed.network || 'ds-real' } });
	sh(`${compose} up -d`, { env: { ...process.env, DS_NETWORK: seed.network || 'ds-real' } });
	const { nodeTypes, credTypes } = await startAndSignIn();
	const actionType = nodeTypes.find((t) => t.name === 'n8n-nodes-deployseal.deploySeal');
	const triggerType = nodeTypes.find((t) => t.name === 'n8n-nodes-deployseal.deploySealTrigger');
	check('both nodes and the credential are loaded', Boolean(actionType && triggerType && credTypes.some((c) => c.name === 'deploySealApi')));

	// 1. Credential test against the real API.
	const credentialData = { apiKey: seed.apiKey, baseUrl: seed.apiInNetwork };
	let r = await n8n('POST', '/rest/credentials', { name: 'DeploySeal (real)', type: 'deploySealApi', data: credentialData });
	const credential = r.data;
	if (!check('credential saved', r.status === 200 && Boolean(credential?.id), `status ${r.status}`)) throw new Error('No credential');
	r = await n8n('POST', '/rest/credentials/test', { credentials: { id: credential.id, name: credential.name, type: 'deploySealApi', data: credentialData } });
	check(`1. credential test passes with the real key and ${seed.apiInNetwork}`, r.data?.status === 'OK', short(r.data));
	const wrongData = { ...credentialData, apiKey: `ds_live_wrong_${randomBytes(8).toString('hex')}` };
	const wrong = (await n8n('POST', '/rest/credentials', { name: 'DeploySeal (wrong key)', type: 'deploySealApi', data: wrongData })).data;
	r = await n8n('POST', '/rest/credentials/test', { credentials: { id: wrong.id, name: wrong.name, type: 'deploySealApi', data: wrongData } });
	check('1. credential test fails with a wrong key', r.data?.status === 'Error', short(r.data));

	const creds = { deploySealApi: { id: credential.id, name: credential.name } };
	const ds = (name, position, parameters, extra = {}) => ({
		id: randomUUID(), name, type: 'n8n-nodes-deployseal.deploySeal', typeVersion: 1, position, parameters, credentials: creds, ...extra,
	});

	// 2. The review dropdown (list search).
	const projectId = credential.homeProject?.id ?? credential.shared?.[0]?.projectId;
	const searchBody = (filter) => ({
		nodeTypeAndVersion: { name: 'n8n-nodes-deployseal.deploySeal', version: 1 },
		path: 'parameters.reviewId',
		methodName: 'searchReviews',
		currentNodeParameters: { resource: 'issue', operation: 'create', reviewId: { __rl: true, mode: 'list', value: '' } },
		credentials: creds,
		...(filter !== undefined ? { filter } : {}),
		...(projectId ? { projectId } : {}),
	});
	for (const filter of [undefined, 'autumn']) {
		r = await n8n('POST', '/rest/dynamic-node-parameters/resource-locator-results', searchBody(filter));
		const found = r.data?.results ?? [];
		check(
			`2. the review dropdown${filter ? ` (search "${filter}")` : ''} lists the seeded review`,
			r.status === 200 && found.some((x) => x.value === seed.campaignId && String(x.name).startsWith(seed.reviewName)),
			`status ${r.status}; ${short(found)}`,
		);
	}

	// Runs a workflow started by a Webhook node and returns its answer and its execution.
	const runViaWebhook = async (name, nodes, connections) => {
		const path = `ds-real-${randomBytes(4).toString('hex')}`;
		const first = nodes[0].name;
		const wr = await n8n('POST', '/rest/workflows', {
			name, active: false, settings: { executionOrder: 'v1' },
			nodes: [
				{ id: randomUUID(), name: 'Webhook', type: 'n8n-nodes-base.webhook', typeVersion: 2, position: [0, 0], webhookId: randomUUID(), parameters: { httpMethod: 'POST', path, responseMode: 'lastNode', options: {} } },
				...nodes,
			],
			connections: { Webhook: { main: [[{ node: first, type: 'main', index: 0 }]] }, ...connections },
		});
		const wf = wr.data;
		if (wr.status !== 200 || !wf?.id) throw new Error(`Workflow "${name}" not saved: ${wr.status} ${short(wr.data)}`);
		const act = await setActive(wf, true);
		if (act.status !== 200) throw new Error(`Workflow "${name}" not activated: ${act.status} ${short(act.data)}`);
		let res;
		let body;
		await waitFor(`the webhook of "${name}"`, async () => {
			res = await fetch(`${N8N}/webhook/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
			body = await res.text();
			return res.status !== 404;
		}, 30);
		let exec;
		await waitFor(`the execution of "${name}"`, async () => {
			const list = await n8n('GET', `/rest/executions?filter=${encodeURIComponent(JSON.stringify({ workflowId: wf.id }))}`);
			const run = (list.data?.results ?? list.data ?? [])[0];
			if (!run || ['new', 'running', 'waiting'].includes(run.status)) return false;
			exec = (await n8n('GET', `/rest/executions/${run.id}`)).data;
			return true;
		}, 60);
		await setActive(wf, false);
		const data = typeof exec.data === 'string' ? unflatten(exec.data) : exec.data;
		const runData = data?.resultData?.runData ?? {};
		const out = (node) => (runData[node]?.[0]?.data?.main?.[0] ?? []).map((item) => item.json);
		const nodeError = (node) => runData[node]?.[0]?.error;
		return { status: res.status, body, execStatus: exec.status, error: data?.resultData?.error, out, nodeError };
	};

	// 3. Find by name, Create (every type and every severity the node offers), Get, Get Many.
	const optionValues = (prop) => (actionType.properties.find((p) => p.name === prop && p.type === 'options' && p.displayOptions?.show?.operation?.includes('create'))?.options ?? []).map((o) => o.value);
	const issueTypes = optionValues('type');
	const severities = optionValues('severity');
	const tag = randomBytes(3).toString('hex');
	const count = Math.max(issueTypes.length, severities.length);
	const planned = Array.from({ length: count }, (_, k) => ({
		type: issueTypes[k % issueTypes.length],
		severity: severities[k % severities.length],
		title: `n8n real run ${tag} #${k + 1}: ${issueTypes[k % issueTypes.length]} / ${severities[k % severities.length]}`,
	}));
	console.log(`      the node offers types ${issueTypes.join(', ')} and severities ${severities.join(', ')}; filing ${count} issues`);
	const fanOut = `const review = $input.first().json;\nreturn ${JSON.stringify(planned)}.map((p) => ({ json: { ...p, reviewId: review.id } }));`;
	const reviewRl = { __rl: true, mode: 'id', value: seed.campaignId };
	const run3 = await runViaWebhook('DeploySeal actions (real)', [
		ds('Find review', [220, 0], { resource: 'review', operation: 'findByName', name: 'Autumn', filters: {} }),
		{ id: randomUUID(), name: 'One per issue', type: 'n8n-nodes-base.code', typeVersion: 2, position: [440, 0], parameters: { jsCode: fanOut } },
		ds('Create issue', [660, 0], {
			resource: 'issue', operation: 'create',
			reviewId: { __rl: true, mode: 'id', value: '={{ $json.reviewId }}' },
			title: '={{ $json.title }}', severity: '={{ $json.severity }}', type: '={{ $json.type }}',
			additionalFields: { pageUrl: 'https://staging.example.com/checkout', description: 'Filed by the n8n real-API run.' },
		}),
		ds('Get issue', [880, 0], { resource: 'issue', operation: 'get', issueId: '={{ $json.id }}', simplify: false }),
		ds('Get many new', [1100, 0], { resource: 'issue', operation: 'getAll', reviewId: reviewRl, returnAll: false, limit: 200, filters: { status: 'New' } }, { executeOnce: true }),
		ds('Get many all', [1320, 0], { resource: 'issue', operation: 'getAll', reviewId: reviewRl, returnAll: true, filters: {} }, { executeOnce: true }),
	], {
		'Find review': { main: [[{ node: 'One per issue', type: 'main', index: 0 }]] },
		'One per issue': { main: [[{ node: 'Create issue', type: 'main', index: 0 }]] },
		'Create issue': { main: [[{ node: 'Get issue', type: 'main', index: 0 }]] },
		'Get issue': { main: [[{ node: 'Get many new', type: 'main', index: 0 }]] },
		'Get many new': { main: [[{ node: 'Get many all', type: 'main', index: 0 }]] },
	});
	const found = run3.out('Find review');
	const created = run3.out('Create issue');
	const got = run3.out('Get issue');
	const manyNew = run3.out('Get many new');
	const manyAll = run3.out('Get many all');
	const createdIds = created.map((c) => c.id);
	check(
		'3. the workflow Find by Name, Create, Get, Get Many ran without error',
		run3.execStatus === 'success' && run3.status === 200,
		`execution ${run3.execStatus}, webhook ${run3.status}${run3.error ? `; error: ${run3.error.message} ${run3.error.description ?? ''}` : ''}`,
	);
	check(`3. Review: Find by Name ("Autumn") found "${seed.reviewName}"`, found[0]?.id === seed.campaignId, short(found.map((x) => `${x.name} ${x.id}`)));
	check(`3. Issue: Create filed ${count} issues`, created.length === count && createdIds.every(Boolean), short(created));
	check(
		'3. Issue: Get returned each issue as sent',
		got.length === count && planned.every((p, k) => got[k]?.id === createdIds[k] && got[k]?.title === p.title && got[k]?.type === p.type && got[k]?.severity === p.severity && got[k]?.campaignId === seed.campaignId),
		short(got.map((g) => ({ id: g.id, title: g.title, type: g.type, severity: g.severity, status: g.status }))),
	);
	check(
		'3. Issue: Get Many with the status filter New holds the new issues and only New ones',
		createdIds.every((id) => manyNew.some((x) => x.id === id)) && manyNew.every((x) => x.status === 'New'),
		`${manyNew.length} items, statuses ${[...new Set(manyNew.map((x) => x.status))].join(', ')}`,
	);
	check('3. Issue: Get Many with Return All holds the new issues', createdIds.every((id) => manyAll.some((x) => x.id === id)), `${manyAll.length} items`);
	const onApi = [];
	for (let page = 1; ; page++) {
		const p = await api('GET', `/api/v1/campaigns/${seed.campaignId}/issues?page=${page}&pageSize=200`);
		onApi.push(...(p.data?.items ?? []));
		if (p.status !== 200 || !p.data?.hasMore) break;
	}
	const mismatches = planned.filter((p, k) => {
		const x = onApi.find((i) => i.id === createdIds[k]);
		return !x || x.title !== p.title || x.type !== p.type || x.severity !== p.severity;
	});
	check(
		`3. from the host, GET ${seed.api}/api/v1/campaigns/{id}/issues holds all ${count} with the titles, types and severities sent`,
		created.length === count && mismatches.length === 0,
		mismatches.length ? `missing or different: ${short(mismatches)}` : `${onApi.length} issues in the review`,
	);

	// 4. Trigger: activating subscribes once, activating again does not add one, deactivating removes it.
	const allEvents = (triggerType.properties.find((p) => p.name === 'events')?.options ?? []).map((o) => o.value);
	const hooksBefore = (await api('GET', '/api/v1/webhooks')).data ?? [];
	const ids = (list) => list.map((h) => h.id).sort().join(',');
	r = await n8n('POST', '/rest/workflows', {
		name: 'DeploySeal trigger (real)', active: false, settings: { executionOrder: 'v1' },
		nodes: [{ id: randomUUID(), name: 'DeploySeal Trigger', type: 'n8n-nodes-deployseal.deploySealTrigger', typeVersion: 1, position: [0, 0], webhookId: randomUUID(), parameters: { events: allEvents }, credentials: creds }],
		connections: {},
	});
	const triggerWf = r.data;
	r = await setActive(triggerWf, true);
	let hooksAfter = hooksBefore;
	await waitFor('the subscription', async () => (hooksAfter = (await api('GET', '/api/v1/webhooks')).data ?? []).length > hooksBefore.length, 20).catch(() => {});
	const added = hooksAfter.filter((h) => !hooksBefore.some((b) => b.id === h.id));
	const hook = added[0] ?? {};
	check(
		'4. activating the trigger (all six events) creates exactly one endpoint',
		r.status === 200 && added.length === 1 &&
			String(hook.url).startsWith('https://n8n.example.org/') &&
			JSON.stringify([...(hook.events ?? [])].sort()) === JSON.stringify([...allEvents].sort()) &&
			String(hook.name).startsWith('n8n: '),
		`activate ${r.status} ${r.status === 200 ? '' : short(r.data)}; new endpoints: ${short(added)}`,
	);
	r = await setActive(triggerWf, true);
	await sleep(3000);
	const hooksAgain = (await api('GET', '/api/v1/webhooks')).data ?? [];
	check('4. activating again does not create a second one', ids(hooksAgain) === ids(hooksAfter), `activate again ${r.status}; endpoints ${hooksBefore.length} before, ${hooksAfter.length} after, ${hooksAgain.length} now`);
	r = await setActive(triggerWf, false);
	let hooksEnd = hooksAgain;
	await waitFor('the unsubscribe', async () => ids((hooksEnd = (await api('GET', '/api/v1/webhooks')).data ?? [])) === ids(hooksBefore), 20).catch(() => {});
	check('4. deactivating removes it (the list is back to what it was)', r.status === 200 && ids(hooksEnd) === ids(hooksBefore), `deactivate ${r.status}; ${hooksEnd.length} endpoints`);

	// 5. Errors from the real API.
	const unknownIssue = randomUUID();
	const unknownReview = randomUUID();
	const getUnknown = (extra) => ds('Get unknown issue', [220, 0], { resource: 'issue', operation: 'get', issueId: unknownIssue, simplify: true }, extra);
	const createUnknown = (extra, position = [220, 0]) => ds('Create in unknown review', position, {
		resource: 'issue', operation: 'create', reviewId: { __rl: true, mode: 'id', value: unknownReview }, title: 'Should not be filed', severity: 'Low', type: 'Bug', additionalFields: {},
	}, extra);
	const readable = (e) => Boolean(e?.message) && !String(e.message).includes('[object Object]');
	const describe = (e) => (e ? `"${e.message}"${e.description ? ` / "${e.description}"` : ''}${e.httpCode ? ` (HTTP ${e.httpCode})` : ''}` : '(no error)');
	for (const [label, node] of [['Issue: Get with an unknown id', getUnknown()], ['Issue: Create in an unknown review', createUnknown()]]) {
		const run5 = await runViaWebhook(`DeploySeal error (${label})`, [node], {});
		const e = run5.nodeError(node.name) ?? run5.error;
		check(`5. ${label} fails with a readable message`, run5.execStatus === 'error' && readable(e), describe(e));
	}
	const cof = { onError: 'continueRegularOutput' };
	const run5c = await runViaWebhook('DeploySeal errors, continue on fail (real)', [getUnknown(cof), createUnknown(cof, [440, 0])], {
		'Get unknown issue': { main: [[{ node: 'Create in unknown review', type: 'main', index: 0 }]] },
	});
	for (const nodeName of ['Get unknown issue', 'Create in unknown review']) {
		const items = run5c.out(nodeName);
		check(
			`5. with Continue On Fail, ${nodeName} returns an error item instead`,
			run5c.execStatus === 'success' && items.length === 1 && typeof items[0]?.error === 'string' && items[0].error !== '',
			`execution ${run5c.execStatus}; ${short(items)}`,
		);
	}
}

let failed = false;
try {
	await (real ? mainReal() : main());
} catch (error) {
	failed = true;
	console.error(`STOPPED  ${error.stack || error}`);
	try {
		console.error(sh('docker logs --tail 60 deployseal-n8n-app 2>&1', { shell: true }));
	} catch {
		/* no logs */
	}
} finally {
	if (!keep) {
		sh(`${compose} down -v --remove-orphans`);
		console.log(real ? 'The n8n container is removed (the real API and its network are left as they were).' : 'Containers and network removed.');
	}
}
const passed = results.filter((r) => r.ok).length;
console.log(`\n${passed} of ${results.length} checks passed.`);
process.exit(failed || passed !== results.length ? 1 : 0);

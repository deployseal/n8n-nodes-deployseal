import type { IDataObject, IHttpRequestOptions } from 'n8n-workflow';

export interface RecordedCall {
	credentialType: string;
	options: IHttpRequestOptions;
}

type Responder = (options: IHttpRequestOptions) => unknown;

/**
 * A stand-in for the `this` n8n gives a node: parameters, credentials, static
 * data and the request helper, with every request recorded and none sent.
 */
export function fakeContext(opts: {
	params?: Record<string, unknown>;
	items?: number;
	credentials?: IDataObject;
	respond?: Responder;
	staticData?: IDataObject;
	webhookUrl?: string;
	workflowName?: string;
	request?: { headers?: Record<string, string>; rawBody?: Buffer; body?: unknown };
}) {
	const calls: RecordedCall[] = [];
	const staticData = opts.staticData ?? {};
	const response = { statusCode: 200, body: undefined as unknown };
	const res = {
		status(code: number) {
			response.statusCode = code;
			return res;
		},
		json(body: unknown) {
			response.body = body;
			return res;
		},
		send(body: unknown) {
			response.body = body;
			return res;
		},
		end() {
			return res;
		},
	};
	const node = { name: 'DeploySeal', type: 'n8n-nodes-deployseal.deploySeal', typeVersion: 1 };

	const ctx = {
		calls,
		staticData,
		response,
		getNode: () => node,
		getInputData: () => Array.from({ length: opts.items ?? 1 }, () => ({ json: {} })),
		getNodeParameter: (name: string, _i?: unknown, fallback?: unknown, o?: { extractValue?: boolean }) => {
			const params = opts.params ?? {};
			const value = name in params ? params[name] : fallback;
			if (o?.extractValue && value && typeof value === 'object' && 'value' in (value as IDataObject)) {
				return (value as IDataObject).value;
			}
			return value;
		},
		getCurrentNodeParameter: (name: string) => (opts.params ?? {})[name],
		getCredentials: async () => opts.credentials ?? { apiKey: 'ds_live_test', baseUrl: 'https://api.example.test/' },
		getWorkflowStaticData: () => staticData,
		getNodeWebhookUrl: () => opts.webhookUrl ?? 'https://n8n.example.test/webhook/abc/webhook',
		getWorkflow: () => ({ id: 'wf1', name: opts.workflowName ?? 'Issues to the sheet', active: false }),
		continueOnFail: () => false,
		getRequestObject: () => ({
			headers: opts.request?.headers ?? {},
			rawBody: opts.request?.rawBody,
			body: opts.request?.body,
		}),
		getResponseObject: () => res,
		getBodyData: () => opts.request?.body,
		helpers: {
			httpRequestWithAuthentication: async (credentialType: string, options: IHttpRequestOptions) => {
				calls.push({ credentialType, options });
				return opts.respond ? opts.respond(options) : {};
			},
			returnJsonArray: (data: IDataObject | IDataObject[]) =>
				(Array.isArray(data) ? data : [data]).map((json) => ({ json })),
			constructExecutionMetaData: (items: Array<{ json: IDataObject }>, meta: { itemData: { item: number } }) =>
				items.map((item) => ({ ...item, pairedItem: meta.itemData })),
		},
	};
	return ctx;
}

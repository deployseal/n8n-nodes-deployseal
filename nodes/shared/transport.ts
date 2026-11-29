import type {
	IDataObject,
	IExecuteFunctions,
	IHookFunctions,
	IHttpRequestMethods,
	IHttpRequestOptions,
	ILoadOptionsFunctions,
	IWebhookFunctions,
} from 'n8n-workflow';

export const CREDENTIAL_TYPE = 'deploySealApi';
export const DEFAULT_BASE_URL = 'https://api.deployseal.com';

type DeploySealContext = IExecuteFunctions | IHookFunctions | ILoadOptionsFunctions | IWebhookFunctions;

/** The credential's base URL without a trailing slash; the production API when it is empty. */
export function normaliseBaseUrl(value: unknown): string {
	const text = typeof value === 'string' ? value.trim() : '';
	return (text === '' ? DEFAULT_BASE_URL : text).replace(/\/+$/, '');
}

/** One path segment, encoded, so an ID typed by a person can never change the path. */
export function segment(value: unknown): string {
	return encodeURIComponent(String(value ?? '').trim());
}

/** Builds the request options for one call to the public API. Pure, so it is tested on its own. */
export function buildRequest(
	baseUrl: string,
	method: IHttpRequestMethods,
	path: string,
	body?: IDataObject,
	qs?: IDataObject,
): IHttpRequestOptions {
	const options: IHttpRequestOptions = {
		method,
		url: `${normaliseBaseUrl(baseUrl)}${path}`,
		headers: { Accept: 'application/json' },
		json: true,
	};
	if (body !== undefined) options.body = body;
	if (qs !== undefined && Object.keys(qs).length > 0) options.qs = qs;
	return options;
}

/** Calls the DeploySeal public API with the node's DeploySeal API credential. */
export async function deploySealRequest(
	this: DeploySealContext,
	method: IHttpRequestMethods,
	path: string,
	body?: IDataObject,
	qs?: IDataObject,
	extra: Partial<IHttpRequestOptions> = {},
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
): Promise<any> {
	const credentials = await this.getCredentials(CREDENTIAL_TYPE);
	const options = { ...buildRequest(String(credentials.baseUrl ?? ''), method, path, body, qs), ...extra };
	return await this.helpers.httpRequestWithAuthentication.call(this, CREDENTIAL_TYPE, options);
}

import type { IDataObject, IHookFunctions } from 'n8n-workflow';
import { deploySealRequest, segment } from '../shared/transport';

/** What the trigger keeps in the workflow's static data between activation and deactivation. */
export interface TriggerStaticData extends IDataObject {
	webhookId?: string;
	webhookSecret?: string;
}

/** Body of POST /api/v1/webhooks (CreatePublicWebhookRequest). */
export function subscribeBody(url: string, events: string[], workflowName?: string): IDataObject {
	const label = workflowName && workflowName.trim() !== '' ? workflowName.trim() : 'workflow';
	return { url, events, name: `n8n: ${label}`.slice(0, 200) };
}

/** True when the endpoint we created is still there and still points at this workflow's address. */
export async function checkExists(this: IHookFunctions): Promise<boolean> {
	const staticData = this.getWorkflowStaticData('node') as TriggerStaticData;
	if (!staticData.webhookId) return false;
	const webhookUrl = this.getNodeWebhookUrl('default');
	const endpoints = (await deploySealRequest.call(this, 'GET', '/api/v1/webhooks')) as IDataObject[];
	const found = endpoints.some((e) => e.id === staticData.webhookId && e.url === webhookUrl);
	if (!found) {
		delete staticData.webhookId;
		delete staticData.webhookSecret;
	}
	return found;
}

/** Subscribes this workflow's address and keeps the endpoint's ID and signing secret. */
export async function create(this: IHookFunctions): Promise<boolean> {
	const webhookUrl = this.getNodeWebhookUrl('default') as string;
	const events = this.getNodeParameter('events', []) as string[];
	const body = subscribeBody(webhookUrl, events, this.getWorkflow().name);
	const response = (await deploySealRequest.call(this, 'POST', '/api/v1/webhooks', body)) as {
		id?: string;
		secret?: string;
	};
	if (!response || !response.id) return false;
	if (typeof response.secret !== 'string' || response.secret === '') {
		// Without the signing secret no delivery could be checked, so the
		// trigger never runs unsigned: take the endpoint away again and fail.
		try {
			await deploySealRequest.call(
				this,
				'DELETE',
				`/api/v1/webhooks/${segment(response.id)}`,
				undefined,
				undefined,
				{ returnFullResponse: true, ignoreHttpStatusErrors: true },
			);
		} catch {
			// Activation fails either way; the endpoint can still be deleted in DeploySeal.
		}
		return false;
	}
	const staticData = this.getWorkflowStaticData('node') as TriggerStaticData;
	staticData.webhookId = response.id;
	staticData.webhookSecret = response.secret;
	return true;
}

/** Unsubscribes. An endpoint that is already gone (404) counts as unsubscribed. */
export async function remove(this: IHookFunctions): Promise<boolean> {
	const staticData = this.getWorkflowStaticData('node') as TriggerStaticData;
	if (!staticData.webhookId) return true;
	const response = (await deploySealRequest.call(
		this,
		'DELETE',
		`/api/v1/webhooks/${segment(staticData.webhookId)}`,
		undefined,
		undefined,
		{ returnFullResponse: true, ignoreHttpStatusErrors: true },
	)) as { statusCode?: number };
	const status = response?.statusCode ?? 0;
	if (status !== 204 && status !== 200 && status !== 404) return false;
	delete staticData.webhookId;
	delete staticData.webhookSecret;
	return true;
}

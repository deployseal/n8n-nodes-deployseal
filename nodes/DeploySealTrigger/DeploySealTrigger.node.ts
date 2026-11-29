import {
	NodeConnectionTypes,
	type IDataObject,
	type IHookFunctions,
	type INodeType,
	type INodeTypeDescription,
	type IWebhookFunctions,
	type IWebhookResponseData,
} from 'n8n-workflow';
import { flattenEnvelope, TRIGGER_EVENTS } from '../shared/events';
import { SIGNATURE_HEADER, verifySignature } from '../shared/signature';
import { checkExists, create, remove, type TriggerStaticData } from './hooks';

const EVENT_NAMES = Object.fromEntries(TRIGGER_EVENTS.map((e) => [String(e.value), e.name]));

export class DeploySealTrigger implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'DeploySeal Trigger',
		name: 'deploySealTrigger',
		icon: { light: 'file:../../icons/deployseal.svg', dark: 'file:../../icons/deployseal.svg' },
		group: ['trigger'],
		version: 1,
		// The subtitle shows the event names a person picked, not the API's names.
		subtitle: `={{$parameter["events"].map((e) => (${JSON.stringify(EVENT_NAMES)})[e] || e).join(", ")}}`,
		description: 'Starts the workflow when something happens in a DeploySeal review',
		defaults: {
			name: 'DeploySeal Trigger',
		},
		inputs: [],
		outputs: [NodeConnectionTypes.Main],
		credentials: [
			{
				name: 'deploySealApi',
				required: true,
			},
		],
		webhooks: [
			{
				name: 'default',
				httpMethod: 'POST',
				responseMode: 'onReceived',
				path: 'webhook',
			},
		],
		properties: [
			{
				displayName: 'Events',
				name: 'events',
				type: 'multiOptions',
				required: true,
				options: TRIGGER_EVENTS,
				default: ['IssueCreated'],
				description: 'The events that start the workflow',
			},
		],
	};

	webhookMethods = {
		default: {
			async checkExists(this: IHookFunctions): Promise<boolean> {
				return await checkExists.call(this);
			},
			async create(this: IHookFunctions): Promise<boolean> {
				return await create.call(this);
			},
			async delete(this: IHookFunctions): Promise<boolean> {
				return await remove.call(this);
			},
		},
	};

	async webhook(this: IWebhookFunctions): Promise<IWebhookResponseData> {
		const req = this.getRequestObject();
		const staticData = this.getWorkflowStaticData('node') as TriggerStaticData;

		// The subscribe response carries the endpoint's signing secret. A
		// delivery without a matching signature is turned away and the workflow
		// does not run. With no secret stored nothing can be checked, so every
		// delivery is turned away: the trigger never runs unsigned.
		const secret = staticData.webhookSecret;
		const rawBody = (req as unknown as { rawBody?: Buffer }).rawBody;
		if (!secret || !verifySignature(rawBody, req.headers[SIGNATURE_HEADER], secret)) {
			const res = this.getResponseObject();
			res.status(401).json({
				message: secret
					? 'The DeploySeal signature did not match this workflow'
					: 'This workflow holds no DeploySeal signing secret; deactivate and activate it again',
			});
			return { noWebhookResponse: true };
		}

		const envelope = (this.getBodyData() ?? {}) as IDataObject;
		return {
			workflowData: [this.helpers.returnJsonArray(flattenEnvelope(envelope))],
		};
	}
}

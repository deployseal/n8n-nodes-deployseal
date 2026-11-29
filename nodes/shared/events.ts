import type { IDataObject, INodePropertyOptions } from 'n8n-workflow';

/**
 * The events the trigger offers: the same six the DeploySeal app for Zapier
 * offers. Values are the API's event names (X-DeploySeal-Event); the names are
 * what a person reads, so a campaign is a review.
 */
export const TRIGGER_EVENTS: INodePropertyOptions[] = [
	{
		name: 'Issue Closed',
		value: 'IssueClosed',
		description: 'An issue was closed, closed without a fix, or closed as a duplicate',
	},
	{
		name: 'Issue Created',
		value: 'IssueCreated',
		description: 'An issue was filed in a review, by a tester, from the dashboard or through the API',
	},
	{
		name: 'Issue Status Changed',
		value: 'IssueUpdated',
		description: 'An issue moved to a new working status, such as Acknowledged, In progress or Fixed',
	},
	{
		name: 'Report Sealed',
		value: 'ReportSealed',
		description: 'Every required signer signed, or was waived, on one version of the record',
	},
	{
		name: 'Review Launched',
		value: 'CampaignLaunched',
		description: 'A review was launched and testers can start',
	},
	{
		name: 'Tester Completed',
		value: 'TesterCompleted',
		description: 'A tester finished every required task of a review',
	},
];

export const TRIGGER_EVENT_VALUES = TRIGGER_EVENTS.map((e) => String(e.value));

/**
 * A delivery is { id, eventType, occurredAt, data }. The trigger hands on the
 * envelope one level flatter, as the Zapier app does, so a workflow maps
 * title, severity and the rest directly.
 */
export function flattenEnvelope(envelope: IDataObject): IDataObject {
	const data =
		envelope.data !== null && typeof envelope.data === 'object' && !Array.isArray(envelope.data)
			? (envelope.data as IDataObject)
			: {};
	return {
		id: envelope.id,
		eventType: envelope.eventType,
		occurredAt: envelope.occurredAt,
		...data,
	};
}

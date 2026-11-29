import type { INodeProperties } from 'n8n-workflow';

const GUID_REGEX = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';

export const REVIEW_STATUSES = [
	{ name: 'Active', value: 'Active' },
	{ name: 'Closed', value: 'Closed' },
	{ name: 'Draft', value: 'Draft' },
	{ name: 'Paused', value: 'Paused' },
];

export const ISSUE_SEVERITIES = [
	{ name: 'Critical', value: 'Critical' },
	{ name: 'High', value: 'High' },
	{ name: 'Low', value: 'Low' },
	{ name: 'Medium', value: 'Medium' },
	{ name: 'Trivial', value: 'Trivial' },
];

/** IssueType in the API. The names are the words the dashboard shows. */
export const ISSUE_TYPES = [
	{ name: 'Accessibility Issue', value: 'AccessibilityIssue' },
	{ name: 'Bug', value: 'Bug' },
	{ name: 'Content Error', value: 'ContentError' },
	{ name: 'Other', value: 'Other' },
	{ name: 'Performance Issue', value: 'PerformanceIssue' },
	{ name: 'UX Feedback', value: 'UxFeedback' },
];

export const ISSUE_STATUSES = [
	{ name: 'Acknowledged', value: 'Acknowledged' },
	{ name: 'Closed', value: 'Closed' },
	{ name: 'Closed Without a Fix', value: 'WontFix' },
	{ name: 'Duplicate', value: 'Duplicate' },
	{ name: 'Fixed', value: 'Fixed' },
	{ name: 'In Progress', value: 'InProgress' },
	{ name: 'New', value: 'New' },
	{ name: 'Retest Failed', value: 'RetestFailed' },
	{ name: 'Retest Fixed', value: 'RetestFixed' },
	{ name: 'Retest Requested', value: 'RetestRequested' },
];

const reviewLocator = (show: Record<string, string[]>): INodeProperties => ({
	displayName: 'Review',
	name: 'reviewId',
	type: 'resourceLocator',
	default: { mode: 'list', value: '' },
	required: true,
	description: 'The review the issues belong to',
	displayOptions: { show },
	modes: [
		{
			displayName: 'From List',
			name: 'list',
			type: 'list',
			typeOptions: {
				searchListMethod: 'searchReviews',
				searchable: true,
			},
		},
		{
			displayName: 'By ID',
			name: 'id',
			type: 'string',
			placeholder: 'e.g. 1a2b3c4d-5e6f-4a8b-9c0d-1e2f3a4b5c6d',
			validation: [
				{
					type: 'regex',
					properties: {
						regex: GUID_REGEX,
						errorMessage: 'A review ID looks like 1a2b3c4d-5e6f-4a8b-9c0d-1e2f3a4b5c6d',
					},
				},
			],
		},
	],
});

const limitFields = (show: Record<string, string[]>): INodeProperties[] => [
	{
		displayName: 'Return All',
		name: 'returnAll',
		type: 'boolean',
		default: false,
		description: 'Whether to return all results or only up to a given limit',
		displayOptions: { show },
	},
	{
		displayName: 'Limit',
		name: 'limit',
		type: 'number',
		typeOptions: { minValue: 1 },
		default: 50,
		description: 'Max number of results to return',
		displayOptions: { show: { ...show, returnAll: [false] } },
	},
];

export const resourceProperty: INodeProperties = {
	displayName: 'Resource',
	name: 'resource',
	type: 'options',
	noDataExpression: true,
	options: [
		{ name: 'Issue', value: 'issue' },
		{ name: 'Review', value: 'review' },
	],
	default: 'issue',
};

export const issueProperties: INodeProperties[] = [
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		noDataExpression: true,
		displayOptions: { show: { resource: ['issue'] } },
		options: [
			{
				name: 'Create',
				value: 'create',
				action: 'Create issue in review',
				description:
					'Create a new issue in a review. It is numbered and announced like any other issue.',
			},
			{
				name: 'Get',
				value: 'get',
				action: 'Get issue',
				description: 'Retrieve an issue with its status history and comments',
			},
			{
				name: 'Get Many',
				value: 'getAll',
				action: 'Get many issues in review',
				description: 'Retrieve a list of the issues in a review, most severe first',
			},
		],
		default: 'create',
	},
	reviewLocator({ resource: ['issue'], operation: ['create', 'getAll'] }),
	{
		displayName: 'Title',
		name: 'title',
		type: 'string',
		required: true,
		default: '',
		placeholder: 'e.g. Order total wrong after a discount',
		displayOptions: { show: { resource: ['issue'], operation: ['create'] } },
	},
	{
		displayName: 'Severity',
		name: 'severity',
		type: 'options',
		options: ISSUE_SEVERITIES,
		default: 'Medium',
		displayOptions: { show: { resource: ['issue'], operation: ['create'] } },
	},
	{
		displayName: 'Type',
		name: 'type',
		type: 'options',
		options: ISSUE_TYPES,
		default: 'Bug',
		displayOptions: { show: { resource: ['issue'], operation: ['create'] } },
	},
	{
		displayName: 'Additional Fields',
		name: 'additionalFields',
		type: 'collection',
		placeholder: 'Add Field',
		default: {},
		displayOptions: { show: { resource: ['issue'], operation: ['create'] } },
		options: [
			{
				displayName: 'Description',
				name: 'description',
				type: 'string',
				typeOptions: { rows: 4 },
				default: '',
				description: 'What happened, in the words of whoever found it',
			},
			{
				displayName: 'Page URL',
				name: 'pageUrl',
				type: 'string',
				default: '',
				placeholder: 'e.g. https://staging.example.com/checkout',
				description: 'Where it happened, if known',
			},
		],
	},
	{
		displayName: 'Issue ID',
		name: 'issueId',
		type: 'string',
		required: true,
		default: '',
		placeholder: 'e.g. 9b2c5d4e-1f2a-4b3c-8d7e-6f5a4b3c2d1e',
		description: 'The ID of the issue, as the Create operation or the trigger gives it',
		displayOptions: { show: { resource: ['issue'], operation: ['get'] } },
	},
	{
		displayName: 'Simplify',
		name: 'simplify',
		type: 'boolean',
		default: true,
		description: 'Whether to return a simplified version of the response instead of the raw data',
		displayOptions: { show: { resource: ['issue'], operation: ['get'] } },
	},
	...limitFields({ resource: ['issue'], operation: ['getAll'] }),
	{
		displayName: 'Filters',
		name: 'filters',
		type: 'collection',
		placeholder: 'Add Filter',
		default: {},
		displayOptions: { show: { resource: ['issue'], operation: ['getAll'] } },
		options: [
			{
				displayName: 'Severity',
				name: 'severity',
				type: 'options',
				options: ISSUE_SEVERITIES,
				default: 'Critical',
			},
			{
				displayName: 'Status',
				name: 'status',
				type: 'options',
				options: ISSUE_STATUSES,
				default: 'New',
			},
		],
	},
];

export const reviewProperties: INodeProperties[] = [
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		noDataExpression: true,
		displayOptions: { show: { resource: ['review'] } },
		options: [
			{
				name: 'Find by Name',
				value: 'findByName',
				action: 'Find review by name',
				description: 'Retrieve the reviews whose name contains some text',
			},
			{
				name: 'Get Many',
				value: 'getAll',
				action: 'Get many reviews',
				description: 'Retrieve a list of reviews, newest first',
			},
		],
		default: 'findByName',
	},
	{
		displayName: 'Name Contains',
		name: 'name',
		type: 'string',
		required: true,
		default: '',
		placeholder: 'e.g. Spring checkout release',
		description: 'Text the review name contains. Capitals do not matter.',
		displayOptions: { show: { resource: ['review'], operation: ['findByName'] } },
	},
	...limitFields({ resource: ['review'], operation: ['getAll'] }),
	{
		displayName: 'Filters',
		name: 'filters',
		type: 'collection',
		placeholder: 'Add Filter',
		default: {},
		displayOptions: { show: { resource: ['review'], operation: ['findByName', 'getAll'] } },
		options: [
			{
				displayName: 'Status',
				name: 'status',
				type: 'options',
				options: REVIEW_STATUSES,
				default: 'Active',
			},
		],
	},
];

import {
	NodeApiError,
	NodeConnectionTypes,
	NodeOperationError,
	type IDataObject,
	type IExecuteFunctions,
	type ILoadOptionsFunctions,
	type INodeExecutionData,
	type INodeListSearchResult,
	type INodeType,
	type INodeTypeDescription,
	type JsonObject,
} from 'n8n-workflow';
import { deploySealRequest } from '../shared/transport';
import { issueProperties, resourceProperty, reviewProperties } from './descriptions';
import {
	createIssue,
	filterReviewsByName,
	findReviewsByName,
	getIssue,
	getManyIssues,
	getManyReviews,
} from './operations';

type Operation = (this: IExecuteFunctions, i: number) => Promise<IDataObject | IDataObject[]>;

const OPERATIONS: Record<string, Record<string, Operation>> = {
	issue: { create: createIssue, get: getIssue, getAll: getManyIssues },
	review: { findByName: findReviewsByName, getAll: getManyReviews },
};

export class DeploySeal implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'DeploySeal',
		name: 'deploySeal',
		icon: { light: 'file:../../icons/deployseal.svg', dark: 'file:../../icons/deployseal.svg' },
		group: ['transform'],
		version: 1,
		subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
		description: 'File and read issues in a DeploySeal review, and find reviews',
		defaults: {
			name: 'DeploySeal',
		},
		usableAsTool: true,
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		credentials: [
			{
				name: 'deploySealApi',
				required: true,
			},
		],
		properties: [resourceProperty, ...issueProperties, ...reviewProperties],
	};

	methods = {
		listSearch: {
			async searchReviews(
				this: ILoadOptionsFunctions,
				filter?: string,
			): Promise<INodeListSearchResult> {
				const reviews = (await deploySealRequest.call(
					this,
					'GET',
					'/api/v1/campaigns',
				)) as IDataObject[];
				return {
					results: filterReviewsByName(reviews, filter ?? '').map((r) => ({
						name: r.status === 'Active' ? String(r.name) : `${String(r.name)} (${String(r.status)})`,
						value: String(r.id),
					})),
				};
			},
		},
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];

		for (let i = 0; i < items.length; i++) {
			try {
				const resource = this.getNodeParameter('resource', i) as string;
				const operation = this.getNodeParameter('operation', i) as string;
				const run = OPERATIONS[resource]?.[operation];
				if (!run) {
					throw new NodeOperationError(
						this.getNode(),
						`The operation '${operation}' is not known for '${resource}'`,
						{ itemIndex: i },
					);
				}
				const result = await run.call(this, i);
				returnData.push(
					...this.helpers.constructExecutionMetaData(this.helpers.returnJsonArray(result), {
						itemData: { item: i },
					}),
				);
			} catch (error) {
				if (this.continueOnFail()) {
					returnData.push({ json: { error: (error as Error).message }, pairedItem: { item: i } });
					continue;
				}
				// Errors from n8n's request helper already arrive as NodeApiError; keep them as they are.
				const known = error instanceof NodeApiError || error instanceof NodeOperationError;
				throw known ? (error as NodeApiError | NodeOperationError) : new NodeApiError(this.getNode(), error as JsonObject, { itemIndex: i });
			}
		}

		return [returnData];
	}
}

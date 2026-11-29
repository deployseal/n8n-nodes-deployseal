import type { IDataObject, IExecuteFunctions } from 'n8n-workflow';
import { deploySealRequest, segment } from '../shared/transport';

/** The API's page size cap for GET /campaigns/{id}/issues. */
export const MAX_PAGE_SIZE = 200;

/** Body of POST /api/v1/campaigns/{id}/issues (CreatePublicIssueRequest). Empty optional text is sent as null. */
export function issueCreateBody(input: {
	title: string;
	severity: string;
	type: string;
	description?: string;
	pageUrl?: string;
}): IDataObject {
	const orNull = (value?: string) => (value === undefined || value.trim() === '' ? null : value);
	return {
		title: input.title,
		description: orNull(input.description),
		severity: input.severity,
		type: input.type,
		pageUrl: orNull(input.pageUrl),
	};
}

/** Reviews whose name contains the text, ignoring capitals. */
export function filterReviewsByName(reviews: IDataObject[], text: string): IDataObject[] {
	const needle = text.trim().toLowerCase();
	return reviews.filter((r) => !needle || String(r.name ?? '').toLowerCase().includes(needle));
}

/** The ten most used fields of PublicIssueDto, for Simplify. */
export function simplifyIssue(issue: IDataObject): IDataObject {
	const keep = [
		'id',
		'seqNumber',
		'title',
		'status',
		'severity',
		'type',
		'campaignId',
		'campaignName',
		'pageUrl',
		'assigneeName',
	];
	const out: IDataObject = {};
	for (const key of keep) if (key in issue) out[key] = issue[key];
	return out;
}

export async function createIssue(this: IExecuteFunctions, i: number): Promise<IDataObject> {
	const reviewId = this.getNodeParameter('reviewId', i, '', { extractValue: true }) as string;
	const additional = this.getNodeParameter('additionalFields', i, {}) as IDataObject;
	const body = issueCreateBody({
		title: this.getNodeParameter('title', i) as string,
		severity: this.getNodeParameter('severity', i) as string,
		type: this.getNodeParameter('type', i) as string,
		description: additional.description as string | undefined,
		pageUrl: additional.pageUrl as string | undefined,
	});
	return await deploySealRequest.call(
		this,
		'POST',
		`/api/v1/campaigns/${segment(reviewId)}/issues`,
		body,
	);
}

export async function getIssue(this: IExecuteFunctions, i: number): Promise<IDataObject> {
	const issueId = this.getNodeParameter('issueId', i) as string;
	const simplify = this.getNodeParameter('simplify', i, true) as boolean;
	const issue = (await deploySealRequest.call(
		this,
		'GET',
		`/api/v1/issues/${segment(issueId)}`,
	)) as IDataObject;
	return simplify ? simplifyIssue(issue) : issue;
}

export async function getManyIssues(this: IExecuteFunctions, i: number): Promise<IDataObject[]> {
	const reviewId = this.getNodeParameter('reviewId', i, '', { extractValue: true }) as string;
	const returnAll = this.getNodeParameter('returnAll', i, false) as boolean;
	const limit = returnAll ? Infinity : (this.getNodeParameter('limit', i, 50) as number);
	const filters = this.getNodeParameter('filters', i, {}) as IDataObject;

	const results: IDataObject[] = [];
	let page = 1;
	for (;;) {
		const pageSize = Math.min(MAX_PAGE_SIZE, Math.max(1, limit - results.length));
		const qs: IDataObject = { ...filters, page, pageSize };
		const response = (await deploySealRequest.call(
			this,
			'GET',
			`/api/v1/campaigns/${segment(reviewId)}/issues`,
			undefined,
			qs,
		)) as { items?: IDataObject[]; hasMore?: boolean };
		results.push(...(response.items ?? []));
		if (!response.hasMore || results.length >= limit) break;
		page += 1;
	}
	return results.slice(0, limit);
}

async function listReviews(this: IExecuteFunctions, i: number): Promise<IDataObject[]> {
	const filters = this.getNodeParameter('filters', i, {}) as IDataObject;
	const qs: IDataObject = filters.status ? { status: filters.status } : {};
	return (await deploySealRequest.call(
		this,
		'GET',
		'/api/v1/campaigns',
		undefined,
		qs,
	)) as IDataObject[];
}

export async function getManyReviews(this: IExecuteFunctions, i: number): Promise<IDataObject[]> {
	const reviews = await listReviews.call(this, i);
	const returnAll = this.getNodeParameter('returnAll', i, false) as boolean;
	if (returnAll) return reviews;
	return reviews.slice(0, this.getNodeParameter('limit', i, 50) as number);
}

export async function findReviewsByName(this: IExecuteFunctions, i: number): Promise<IDataObject[]> {
	const name = this.getNodeParameter('name', i) as string;
	return filterReviewsByName(await listReviews.call(this, i), name);
}

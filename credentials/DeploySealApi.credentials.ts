import type {
	IAuthenticateGeneric,
	Icon,
	ICredentialTestRequest,
	ICredentialType,
	INodeProperties,
} from 'n8n-workflow';

export class DeploySealApi implements ICredentialType {
	name = 'deploySealApi';

	displayName = 'DeploySeal API';

	icon: Icon = { light: 'file:../icons/deployseal.svg', dark: 'file:../icons/deployseal.svg' };

	documentationUrl = 'https://github.com/deployseal/n8n-nodes-deployseal#credentials';

	properties: INodeProperties[] = [
		{
			displayName: 'API Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: { password: true },
			default: '',
			required: true,
			description:
				'Create one in DeploySeal under Settings, Integrations, API keys. Tick the read, write and webhooks scopes. It starts with ds_live_.',
		},
		{
			displayName: 'Base URL',
			name: 'baseUrl',
			type: 'string',
			default: 'https://api.deployseal.com',
			placeholder: 'e.g. https://api.deployseal.com',
			description: 'Change this only for a self-hosted or test copy of DeploySeal',
		},
	];

	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: {
			headers: {
				Authorization: '=Bearer {{$credentials.apiKey}}',
			},
		},
	};

	test: ICredentialTestRequest = {
		request: {
			baseURL: '={{($credentials.baseUrl || "https://api.deployseal.com").replace(/\\/+$/, "")}}',
			url: '/api/v1/me',
			method: 'GET',
		},
	};
}

import { NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';
import type {
	IDataObject,
	IExecuteFunctions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';
import {
	failure,
	object,
	output,
	request,
	requiredText,
	sameTaskId,
	submissionResult,
	taskResult,
} from './helpers';
import { properties } from './properties';

export class Suno implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Suno',
		name: 'suno',
		icon: { light: 'file:icon.png', dark: 'file:icon.dark.png' },
		group: ['transform'],
		version: [1, 1.1],
		subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
		description:
			'Create Suno music and lyrics, optimize styles, extract vocals, and retrieve tasks',
		defaults: { name: 'Suno' },
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		usableAsTool: true,
		credentials: [{ name: 'aceDataSunoApi', required: true }],
		codex: {
			alias: ['suno', 'suno music', 'music generation'],
			categories: ['Marketing & Content'],
			resources: {
				primaryDocumentation: [
					{
						url: 'https://github.com/AceDataCloud/SunoN8N#use-the-node',
					},
				],
				credentialDocumentation: [
					{
						url: 'https://github.com/AceDataCloud/SunoN8N#credentials',
					},
				],
			},
		},
		properties,
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const result: INodeExecutionData[] = [];
		for (let index = 0; index < items.length; index++) {
			try {
				const resource = this.getNodeParameter('resource', index) as string;
				const operation = this.getNodeParameter('operation', index) as string;
				const simplify = this.getNodeParameter('simplify', index, true) as boolean;
				if (resource === 'task') {
					let body: IDataObject;
					let requestedIds: string[];
					if (operation === 'get') {
						const id = requiredText(this.getNodeParameter('taskId', index), 'Task ID');
						requestedIds = [id];
						body = {
							action: 'retrieve',
							id,
						};
					} else if (operation === 'getMany') {
						const ids = requiredText(this.getNodeParameter('taskIds', index), 'Task IDs')
							.split(',')
							.map((id) => id.trim())
							.filter(Boolean);
						if (!ids.length || ids.length > 50)
							throw new NodeOperationError(this.getNode(), 'Provide between 1 and 50 task IDs');
						requestedIds = ids;
						body = { action: 'retrieve_batch', ids };
					} else {
						throw new NodeOperationError(this.getNode(), 'Select a supported task operation');
					}
					const response = await request(this, 'aceDataSunoApi', '/suno/tasks', body);
					const records = operation === 'getMany' ? response.items : [response];
					if (!Array.isArray(records))
						throw new NodeOperationError(
							this.getNode(),
							'The service returned an unexpected task list',
						);
					const valid = records.map((record) => object(record));
					if (
						valid.some(
							(record) =>
								typeof (record.id ?? record.task_id) !== 'string' || !(record.id ?? record.task_id),
						)
					)
						throw new NodeOperationError(
							this.getNode(),
							'The task was not found. Check the task ID and service credential',
						);
					for (const record of valid) {
						const id = (record.id ?? record.task_id) as string;
						const resultId = object(record.response).task_id;
						if (
							!requestedIds.some((requested) => sameTaskId(requested, id)) ||
							(resultId != null && (typeof resultId !== 'string' || !sameTaskId(id, resultId)))
						)
							throw new NodeOperationError(
								this.getNode(),
								'The service returned a different task ID',
							);
					}
					result.push(
						...output(
							this,
							valid.map((record) => (simplify ? taskResult(record) : record)),
							index,
						),
					);
				} else if (resource === 'style' && operation === 'enhance') {
					const prompt = requiredText(this.getNodeParameter('prompt', index), 'Prompt');
					const response = await request(this, 'aceDataSunoApi', '/suno/style', { prompt }, 120000);
					const style = object(response.data).upsampled_tags;
					if (response.success !== true || typeof style !== 'string' || !style.trim()) {
						throw new NodeOperationError(
							this.getNode(),
							'Suno did not return an optimized style. Check application history before retrying.',
						);
					}
					const normalized = {
						style,
						taskId: response.task_id ?? null,
						traceId: response.trace_id ?? null,
					};
					result.push(...output(this, [simplify ? normalized : response], index));
				} else if (resource === 'vox' && operation === 'extract') {
					const audioId = requiredText(this.getNodeParameter('audioId', index), 'Audio ID');
					const start = this.getNodeParameter('vocalStart', index);
					const end = this.getNodeParameter('vocalEnd', index);
					if (
						typeof start !== 'number' ||
						!Number.isFinite(start) ||
						start < 0 ||
						typeof end !== 'number' ||
						!Number.isFinite(end) ||
						end <= start ||
						end - start >= 30
					) {
						throw new NodeOperationError(
							this.getNode(),
							'Enter a non-negative vocal range shorter than 30 seconds, with the end after the start.',
						);
					}
					const body: IDataObject = {
						audio_id: audioId,
						vocal_start: start,
						vocal_end: end,
						async: true,
					};
					const options = object(this.getNodeParameter('options', index, {}));
					const callbackUrl = options.callbackUrl;
					if (callbackUrl != null && callbackUrl !== '') {
						const text = requiredText(callbackUrl, 'Callback URL');
						let url: URL | undefined;
						try {
							url = new URL(text);
						} catch {
							// Give n8n users the same field error for invalid URLs and unsupported schemes.
						}
						if (
							!url ||
							!['http:', 'https:'].includes(url.protocol) ||
							url.username ||
							url.password
						) {
							throw new NodeOperationError(
								this.getNode(),
								'Enter an HTTP or HTTPS callback URL without embedded credentials.',
							);
						}
						body.callback_url = text;
					}
					const response = await request(this, 'aceDataSunoApi', '/suno/vox', body);
					const normalized = submissionResult(response);
					result.push(...output(this, [simplify ? normalized : response], index));
				} else {
					if (operation !== 'create')
						throw new NodeOperationError(this.getNode(), 'Select a supported operation');
					const prompt = requiredText(this.getNodeParameter('prompt', index), 'Prompt');
					const options = object(this.getNodeParameter('options', index, {}));
					const usesOptions = this.getNode().typeVersion >= 1.1;
					if (resource === 'lyrics') {
						const response = await request(this, 'aceDataSunoApi', '/suno/lyrics', {
							prompt,
							model: usesOptions
								? (options.lyricsModel ?? 'default')
								: (this.getNodeParameter('lyricsModel', index) as string),
						});
						result.push(
							...output(
								this,
								[
									simplify
										? { taskId: response.task_id ?? null, data: response.data ?? null }
										: response,
								],
								index,
							),
						);
					} else if (resource === 'audio') {
						const custom = this.getNodeParameter('custom', index, false) as boolean;
						const body: IDataObject = {
							action: 'generate',
							model: usesOptions
								? (options.model ?? 'chirp-v5-5')
								: (this.getNodeParameter('model', index) as string),
							async: true,
							custom,
							instrumental: this.getNodeParameter('instrumental', index, false) as boolean,
						};
						if (custom) {
							body.lyric = prompt;
							body.title = requiredText(this.getNodeParameter('title', index), 'Title');
							body.style = requiredText(this.getNodeParameter('style', index), 'Style');
						} else {
							body.prompt = prompt;
						}
						if (typeof options.negativeTags === 'string' && options.negativeTags.trim())
							body.negative_tags = options.negativeTags.trim();
						if (options.vocalGender) body.vocal_gender = options.vocalGender;
						const response = await request(this, 'aceDataSunoApi', '/suno/audios', body);
						const normalized = submissionResult(response);
						result.push(...output(this, [simplify ? normalized : response], index));
					} else {
						throw new NodeOperationError(this.getNode(), 'Select a supported resource');
					}
				}
			} catch (error) {
				result.push(failure(this, error, index));
			}
		}
		return [result];
	}
}

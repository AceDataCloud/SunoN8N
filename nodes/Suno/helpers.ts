import { NodeApiError, NodeOperationError } from 'n8n-workflow';
import type { IDataObject, IExecuteFunctions, INodeExecutionData, JsonObject } from 'n8n-workflow';

export function requiredText(value: unknown, name: string): string {
	if (typeof value !== 'string' || !value.trim()) throw new Error(`${name} is required`);
	return value.trim();
}

export function object(value: unknown): IDataObject {
	return value !== null && typeof value === 'object' && !Array.isArray(value)
		? (value as IDataObject)
		: {};
}

export function sameTaskId(left: string, right: string): boolean {
	const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
	return uuid.test(left) && uuid.test(right)
		? left.toLowerCase() === right.toLowerCase()
		: left === right;
}

export function taskResult(record: IDataObject): IDataObject {
	const response = object(record.response);
	const states = [record.state, record.status, response.state, response.status]
		.filter((state): state is string => typeof state === 'string' && state.length > 0)
		.map((state) => state.toLowerCase());
	const active = states.some((state) =>
		['pending', 'queued', 'running', 'processing', 'in_progress', 'submitted'].includes(state),
	);
	const error = response.error ?? record.error;
	const hasError =
		error !== null && typeof error === 'object' ? Object.keys(error).length > 0 : Boolean(error);
	const failed =
		response.success === false ||
		record.success === false ||
		hasError ||
		states.some((state) => ['failed', 'error', 'cancelled', 'canceled'].includes(state));
	const hasFinishedAt =
		typeof record.finished_at === 'number' && Number.isFinite(record.finished_at);
	const complete =
		!failed &&
		!active &&
		hasFinishedAt &&
		(response.success === true ||
			states.some((state) => ['succeeded', 'success', 'completed', 'complete'].includes(state)));
	return {
		taskId: record.id ?? record.task_id ?? '',
		status: failed ? 'failed' : complete ? 'succeeded' : 'processing',
		finished: failed || complete,
		successful: failed ? false : complete ? true : null,
		data: complete ? (response.data ?? null) : null,
		error: response.error ?? record.error ?? null,
		traceId: record.trace_id ?? response.trace_id ?? null,
	};
}

export function submissionResult(response: IDataObject): IDataObject {
	if (typeof response.task_id !== 'string' || !response.task_id)
		throw new Error('The service did not return a task ID');
	return {
		taskId: response.task_id,
		status: 'submitted',
		finished: false,
		successful: null,
		traceId: response.trace_id ?? null,
	};
}

export async function request(
	context: IExecuteFunctions,
	credential: string,
	endpoint: string,
	body: IDataObject,
	timeout = 60000,
): Promise<IDataObject> {
	let result: unknown;
	try {
		result = await context.helpers.httpRequestWithAuthentication.call(context, credential, {
			method: 'POST',
			url: `https://api.acedata.cloud${endpoint}`,
			body,
			json: true,
			timeout,
		});
	} catch (error) {
		throw new NodeApiError(context.getNode(), error as JsonObject);
	}
	const data = object(result);
	if (data.success === false || data.error) {
		const error = object(data.error);
		throw new NodeApiError(context.getNode(), {
			message: String(error.message ?? 'The service rejected this request'),
			code: error.code,
		} as JsonObject);
	}
	return data;
}

export function output(
	context: IExecuteFunctions,
	data: IDataObject[],
	index: number,
): INodeExecutionData[] {
	return context.helpers.constructExecutionMetaData(context.helpers.returnJsonArray(data), {
		itemData: { item: index },
	});
}

export function failure(
	context: IExecuteFunctions,
	error: unknown,
	index: number,
): INodeExecutionData {
	const message = error instanceof Error ? error.message : String(error);
	if (context.continueOnFail()) return { json: { error: message }, pairedItem: { item: index } };
	if (error instanceof NodeApiError || error instanceof NodeOperationError) throw error;
	throw new NodeOperationError(context.getNode(), message, { itemIndex: index });
}

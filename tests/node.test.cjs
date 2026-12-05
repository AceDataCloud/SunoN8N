const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Suno } = require('../dist/nodes/Suno/Suno.node.js');
const { taskResult } = require('../dist/nodes/Suno/helpers.js');
const { AceDataSunoApi } = require('../dist/credentials/AceDataSunoApi.credentials.js');

function context(
	parameters,
	responses,
	{ count = 1, continueOnFail = false, typeVersion = 1 } = {},
) {
	const calls = [];
	let next = 0;
	return {
		calls,
		getInputData: () => Array.from({ length: count }, () => ({ json: {} })),
		getNode: () => ({
			name: 'Test Suno',
			type: '@acedatacloud/n8n-nodes-suno.suno',
			typeVersion,
			position: [0, 0],
			parameters: {},
		}),
		getNodeParameter: (name, index, fallback) => {
			const p = Array.isArray(parameters) ? parameters[index] : parameters;
			return name in p ? p[name] : fallback;
		},
		continueOnFail: () => continueOnFail,
		helpers: {
			httpRequestWithAuthentication: async (credential, request) => {
				calls.push({ credential, ...request });
				const response = responses[next++];
				if (response instanceof Error) throw response;
				return response;
			},
			returnJsonArray: (data) => data.map((json) => ({ json })),
			constructExecutionMetaData: (data, meta) =>
				data.map((item) => ({ ...item, pairedItem: meta.itemData })),
		},
	};
}

const create = {
	resource: 'audio',
	operation: 'create',
	prompt: 'A quiet morning by the sea',
	model: 'chirp-v5-5',
	simplify: true,
};

const style = { resource: 'style', operation: 'enhance', prompt: ' Folk with brushed drums ' };
const vox = {
	resource: 'vox',
	operation: 'extract',
	audioId: 'owned-suno-audio',
	vocalStart: 10.125,
	vocalEnd: 22.5,
};

test('style passes only a prompt and returns optimized style text or raw data', async () => {
	const response = {
		success: true,
		data: { upsampled_tags: 'Warm acoustic guitars and gently brushed drums' },
		task_id: 'style-task',
		trace_id: 'style-trace',
	};
	for (const simplify of [true, false]) {
		const ctx = context({ ...style, simplify }, [response]);
		const [[item]] = await new Suno().execute.call(ctx);
		assert.equal(ctx.calls.length, 1);
		assert.equal(ctx.calls[0].url, 'https://api.acedata.cloud/suno/style');
		assert.deepEqual(ctx.calls[0].body, { prompt: 'Folk with brushed drums' });
		assert.equal(ctx.calls[0].timeout, 120000);
		assert.deepEqual(
			item.json,
			simplify
				? {
						style: response.data.upsampled_tags,
						taskId: 'style-task',
						traceId: 'style-trace',
					}
				: response,
		);
	}
});

test('style treats a blank prompt as invalid and does not accept unrelated response data', async () => {
	const blank = context({ ...style, prompt: '   ' }, []);
	await assert.rejects(new Suno().execute.call(blank), /Prompt is required/);
	assert.equal(blank.calls.length, 0);
	const malformed = context(style, [
		{ success: true, data: [{ file_url: 'https://example.invalid/unrelated' }] },
	]);
	await assert.rejects(new Suno().execute.call(malformed), /did not return an optimized style/);
	assert.equal(malformed.calls.length, 1);
});

test('vox submits once and the original task lookup preserves a completed vocal URL', async () => {
	const ctx = context({ ...vox, options: { callbackUrl: 'https://example.invalid/vox' } }, [
		{ success: true, task_id: 'vox-task', trace_id: 'vox-trace' },
	]);
	const [[submit]] = await new Suno().execute.call(ctx);
	assert.equal(ctx.calls.length, 1);
	assert.equal(ctx.calls[0].url, 'https://api.acedata.cloud/suno/vox');
	assert.deepEqual(ctx.calls[0].body, {
		audio_id: 'owned-suno-audio',
		vocal_start: 10.125,
		vocal_end: 22.5,
		async: true,
		callback_url: 'https://example.invalid/vox',
	});
	assert.deepEqual(submit.json, {
		taskId: 'vox-task',
		status: 'submitted',
		finished: false,
		successful: null,
		traceId: 'vox-trace',
	});
	const track = { id: 'separate-vocal-id', vocal_audio_url: 'https://example.invalid/vocal.mp3' };
	const lookup = context({ resource: 'task', operation: 'get', taskId: submit.json.taskId }, [
		{
			id: 'vox-task',
			finished_at: 1700000000,
			response: {
				success: true,
				task_id: 'vox-task',
				data: track,
			},
		},
	]);
	const [[result]] = await new Suno().execute.call(lookup);
	assert.deepEqual(lookup.calls[0].body, { action: 'retrieve', id: 'vox-task' });
	assert.equal(result.json.status, 'succeeded');
	assert.deepEqual(result.json.data, track);
});

test('vox rejects invalid ranges and callbacks before contacting the API', async () => {
	for (const [parameters, expected] of [
		[{ vocalStart: -1 }, /vocal range/],
		[{ vocalEnd: 10.125 }, /vocal range/],
		[{ vocalStart: 0, vocalEnd: 30 }, /vocal range/],
		[{ vocalEnd: Number.POSITIVE_INFINITY }, /vocal range/],
		[{ options: { callbackUrl: 'https://user@example.invalid/vox' } }, /callback URL/],
		[{ options: { callbackUrl: 'file:///tmp/result' } }, /callback URL/],
	]) {
		const ctx = context({ ...vox, ...parameters }, []);
		await assert.rejects(new Suno().execute.call(ctx), expected);
		assert.equal(ctx.calls.length, 0);
	}
});

test('create submits once asynchronously and preserves the selected model', async () => {
	const ctx = context(create, [{ success: true, task_id: 'task-1', trace_id: 'trace-1' }]);
	const [items] = await new Suno().execute.call(ctx);
	assert.equal(ctx.calls.length, 1);
	assert.equal(ctx.calls[0].body.async, true);
	assert.equal(ctx.calls[0].body.model, create.model);
	assert.equal(ctx.calls[0].url, 'https://api.acedata.cloud/suno/audios');
	assert.equal(ctx.calls[0].credential, 'aceDataSunoApi');
	assert.deepEqual(items[0].json, {
		taskId: 'task-1',
		status: 'submitted',
		finished: false,
		successful: null,
		traceId: 'trace-1',
	});
	assert.deepEqual(items[0].pairedItem, { item: 0 });
});

test('query preserves pending, success and terminal failure independently', async () => {
	for (const [response, status, finished, successful] of [
		[{ id: 'task-1', response: null }, 'processing', false, null],
		[
			{
				id: 'task-1',
				finished_at: 1700000000,
				response: { success: true, data: [{ audio_url: 'https://example.com/music.mp3' }] },
			},
			'succeeded',
			true,
			true,
		],
		[
			{
				id: 'task-1',
				response: { success: false, error: { code: 'content_moderation', message: 'Rejected' } },
			},
			'failed',
			true,
			false,
		],
	]) {
		const ctx = context({ resource: 'task', operation: 'get', taskId: 'task-1', simplify: true }, [
			response,
		]);
		const [items] = await new Suno().execute.call(ctx);
		assert.equal(ctx.calls.length, 1);
		assert.deepEqual(ctx.calls[0].body, { action: 'retrieve', id: 'task-1' });
		assert.equal(items[0].json.status, status);
		assert.equal(items[0].json.finished, finished);
		assert.equal(items[0].json.successful, successful);
		if (successful)
			assert.deepEqual(items[0].json.data, [{ audio_url: 'https://example.com/music.mp3' }]);
	}
});

test('top-level success alone is not proof that a task completed', () => {
	assert.equal(taskResult({ id: 'task-1', success: true }).finished, false);
	assert.equal(
		taskResult({ id: 'task-1', state: 'succeeded', response: { success: false } }).status,
		'failed',
	);
});

test('batch query returns paired items and handles an empty result', async () => {
	const ctx = context(
		{ resource: 'task', operation: 'getMany', taskIds: 'one, two', simplify: true },
		[
			{
				items: [
					{ id: 'one' },
					{
						id: 'two',
						finished_at: 1700000000,
						response: { success: true, data: [{ audio_url: 'https://example.com/music.mp3' }] },
					},
				],
				count: 2,
			},
		],
	);
	const [items] = await new Suno().execute.call(ctx);
	assert.deepEqual(ctx.calls[0].body, { action: 'retrieve_batch', ids: ['one', 'two'] });
	assert.equal(items.length, 2);
	assert.deepEqual(items[1].pairedItem, { item: 0 });
	const empty = context({ resource: 'task', operation: 'getMany', taskIds: 'missing' }, [
		{ items: [], count: 0 },
	]);
	assert.deepEqual(await new Suno().execute.call(empty), [[]]);
});

test('missing task and malformed submission fail clearly', async () => {
	await assert.rejects(
		new Suno().execute.call(
			context({ resource: 'task', operation: 'get', taskId: 'missing' }, [{}]),
		),
		/not found/i,
	);
	await assert.rejects(new Suno().execute.call(context(create, [{ success: true }])), /task ID/i);
});

test('inputs stay linked and continue-on-fail does not retry a paid submission', async () => {
	const ctx = context([create, create], [new Error('429 Too Many Requests'), { task_id: 'two' }], {
		count: 2,
		continueOnFail: true,
	});
	const [items] = await new Suno().execute.call(ctx);
	assert.equal(ctx.calls.length, 2);
	assert.match(items[0].json.error, /429/);
	assert.equal(items[1].json.taskId, 'two');
	assert.deepEqual(items[1].pairedItem, { item: 1 });
});

test('missing required input fails before calling the API', async () => {
	const ctx = context({ ...create, prompt: ' ' }, []);
	await assert.rejects(new Suno().execute.call(ctx), /Prompt is required/);
	assert.equal(ctx.calls.length, 0);
});

test('raw output preserves the service response', async () => {
	const response = {
		id: 'task-1',
		response: { success: true, data: [{ audio_url: 'https://example.com/music.mp3' }] },
		elapsed: 9,
	};
	const ctx = context({ resource: 'task', operation: 'get', taskId: 'task-1', simplify: false }, [
		response,
	]);
	assert.deepEqual((await new Suno().execute.call(ctx))[0][0].json, response);
});

test('unfinished previews stay processing and completed audio or lyrics keep their data', () => {
	const data = [{ audio_url: 'https://example.com/preview.mp3' }];
	for (const finished_at of [undefined, null, '1700000000', NaN, Infinity]) {
		const result = taskResult({ id: 'task-1', finished_at, response: { success: true, data } });
		assert.equal(result.status, 'processing');
		assert.equal(result.finished, false);
		assert.equal(result.successful, null);
		assert.equal(result.data, null);
	}
	const active = taskResult({
		id: 'task-1',
		finished_at: 1700000000,
		status: 'running',
		response: { success: true, data },
	});
	assert.equal(active.status, 'processing');
	assert.equal(active.data, null);
	for (const finalData of [data, { text: 'Lyrics result' }]) {
		const result = taskResult({
			id: 'task-1',
			finished_at: 1700000000,
			response: { success: true, data: finalData },
		});
		assert.equal(result.status, 'succeeded');
		assert.equal(result.finished, true);
		assert.deepEqual(result.data, finalData);
	}
});

test('single and batch queries reject different outer or response task IDs', async () => {
	for (const simplify of [true, false]) {
		for (const response of [
			{ id: 'other', response: { task_id: 'other' } },
			{ id: 'expected', response: { task_id: 'other' } },
		]) {
			const ctx = context({ resource: 'task', operation: 'get', taskId: 'expected', simplify }, [
				response,
			]);
			await assert.rejects(new Suno().execute.call(ctx), /different task ID/);
			assert.equal(ctx.calls.length, 1);
		}
	}
	const batch = context({ resource: 'task', operation: 'getMany', taskIds: 'one,two' }, [
		{ items: [{ id: 'one' }, { id: 'other' }] },
	]);
	await assert.rejects(new Suno().execute.call(batch), /different task ID/);
	const reordered = context({ resource: 'task', operation: 'getMany', taskIds: 'one,two,three' }, [
		{ items: [{ id: 'three' }, { id: 'one' }] },
	]);
	const [items] = await new Suno().execute.call(reordered);
	assert.deepEqual(
		items.map((item) => item.json.taskId),
		['three', 'one'],
	);
	const uuid = 'abcdef12-3456-7890-abcd-ef1234567890';
	const mixedCase = context({ resource: 'task', operation: 'get', taskId: uuid.toUpperCase() }, [
		{ id: uuid, response: { task_id: uuid.toUpperCase() } },
	]);
	assert.equal((await new Suno().execute.call(mixedCase))[0][0].json.taskId, uuid);
});

test('credential uses password storage, Bearer auth and a query-only test', () => {
	const credential = new AceDataSunoApi();
	assert.equal(credential.properties[0].typeOptions.password, true);
	assert.match(credential.authenticate.properties.headers.Authorization, /Bearer/);
	assert.equal(credential.test.request.url, '/suno/tasks');
	assert.deepEqual(credential.test.request.body, { action: 'retrieve_batch', ids: [] });
});
test('custom lyrics are sent as lyric with title and style', async () => {
	const ctx = context(
		{
			...create,
			custom: true,
			prompt: '[Verse] Hello world',
			title: 'Hello',
			style: 'Pop',
			instrumental: false,
		},
		[{ task_id: 'custom' }],
	);
	await new Suno().execute.call(ctx);
	assert.equal(ctx.calls[0].body.lyric, '[Verse] Hello world');
	assert.equal(ctx.calls[0].body.title, 'Hello');
	assert.equal(ctx.calls[0].body.style, 'Pop');
	assert.equal('prompt' in ctx.calls[0].body, false);
});

test('lyrics use their own model and endpoint', async () => {
	const data = [{ text: 'Hello', title: 'Hello' }];
	const ctx = context(
		{ resource: 'lyrics', operation: 'create', prompt: 'Winter', lyricsModel: 'default' },
		[{ task_id: 'lyrics-1', data }],
	);
	const [items] = await new Suno().execute.call(ctx);
	assert.equal(ctx.calls[0].url, 'https://api.acedata.cloud/suno/lyrics');
	assert.deepEqual(ctx.calls[0].body, { prompt: 'Winter', model: 'default' });
	assert.deepEqual(items[0].json.data, data);
});

test('the example polling loop cannot reach Create again', () => {
	const workflow = require('../examples/generate-and-wait.json');
	const queue = ['Get Task'];
	const visited = new Set();
	while (queue.length) {
		const name = queue.shift();
		if (visited.has(name)) continue;
		visited.add(name);
		for (const branch of workflow.connections[name]?.main ?? [])
			for (const edge of branch) queue.push(edge.node);
	}
	assert.equal(visited.has('Create'), false);
	assert.equal(visited.has('Wait 15 Seconds'), true);
	assert.equal(visited.has('Stop Waiting'), true);
	assert.equal(visited.has('Generation Failed'), true);
	assert.equal(workflow.nodes.find((node) => node.name === 'Create').retryOnFail, false);
	assert.equal(JSON.stringify(workflow).includes('apiToken'), false);
});

test('v1.1 keeps both v1 model selections and defaults inside resource-specific options', async () => {
	const { NodeHelpers } = require('n8n-workflow');
	const description = new Suno().description;
	for (const [resource, field, selected, defaultModel] of [
		['audio', 'model', 'chirp-v6', 'chirp-v5-5'],
		['lyrics', 'lyricsModel', 'remi-v1', 'default'],
	]) {
		const input = { resource, operation: 'create', prompt: 'A new song' };
		for (const typeVersion of [1, 1.1]) {
			const visible = description.properties.filter((prop) =>
				NodeHelpers.displayParameter(input, prop, { typeVersion }, description),
			);
			assert.equal(
				visible.some((prop) => prop.name === field),
				typeVersion === 1,
			);
			const collection = visible.find((prop) => prop.name === 'options');
			const fields =
				collection?.options.filter((prop) =>
					NodeHelpers.displayParameter({}, prop, { typeVersion }, description, input),
				) ?? [];
			assert.equal(
				fields.some((prop) => prop.name === field),
				typeVersion === 1.1,
			);
		}
		const response = [{ task_id: 'task-1', data: [] }];
		const old = context({ ...input, [field]: selected }, response);
		const current = context({ ...input, options: { [field]: selected } }, response, {
			typeVersion: 1.1,
		});
		const defaults = context(input, response, { typeVersion: 1.1 });
		for (const ctx of [old, current, defaults]) await new Suno().execute.call(ctx);
		assert.equal(current.calls[0].body.model, selected);
		assert.deepEqual(current.calls, old.calls);
		assert.equal(defaults.calls[0].body.model, defaultModel);
	}
});

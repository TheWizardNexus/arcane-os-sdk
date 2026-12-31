import assert from 'node:assert/strict';
import http from 'node:http';
import test from '../src/testing.mjs';
import {
    TOKEN_ACCOUNTING_ERROR_CODES,
    countAssembledInputTokens,
    countTextTokens,
    enforceMaxInputTokens,
    resolveTokenEncoding,
    validateMaxInputTokens
} from '../browser-runtime/ai/token-accounting.mjs';
import {createCoreLocalAIProvider} from '../browser-runtime/ai/core-local.mjs';
import {createRoshiModelsProvider} from '../browser-runtime/ai/roshi-models.mjs';
import {createLocalAIService} from '../src/core/services/local-ai.mjs';
import AI from '../runtime/arcane/modules/AI.js';

function startFakeTokenizerServer(t, {
    requireToken = null,
    supportApplyTemplate = true,
    supportTokenize = true,
    promptTemplate = null,
    tokensForText = null
} = {}) {
    const calls = [];
    const server = http.createServer(async function handle(req, res) {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const raw = Buffer.concat(chunks).toString('utf8');
        const body = raw ? JSON.parse(raw) : {};
        calls.push({method: req.method, url: req.url, headers: {...req.headers}, body});

        if (req.url === '/health' || req.url === '/api/v1/health') {
            res.writeHead(200, {'content-type': 'application/json'});
            res.end(JSON.stringify({status: 'ok'}));
            return;
        }
        if (requireToken && req.headers.authorization !== `Bearer ${requireToken}`) {
            res.writeHead(401, {'content-type': 'application/json'});
            res.end(JSON.stringify({error: 'Unauthorized'}));
            return;
        }
        if (req.url === '/props') {
            res.writeHead(200, {'content-type': 'application/json'});
            res.end(JSON.stringify({role: 'model', is_sleeping: false}));
            return;
        }
        if (req.url === '/models') {
            res.writeHead(200, {'content-type': 'application/json'});
            res.end(JSON.stringify({data: [{id: 'qwen3-8b-q4_k_m'}]}));
            return;
        }
        if (req.url === '/api/v1/models') {
            res.writeHead(200, {'content-type': 'application/json'});
            res.end(JSON.stringify({models: [{model_id: 'qwen3-8b-q4_k_m', modality: 'llm'}]}));
            return;
        }
        if (req.url === '/api/v1/status') {
            res.writeHead(200, {'content-type': 'application/json'});
            res.end(JSON.stringify({managed_instances: [{instance_id: 'inst-1', model_id: 'qwen3-8b-q4_k_m', status: 'running', endpoint_url: baseUrl}]}));
            return;
        }
        if (req.url === '/api/v1/models/start') {
            res.writeHead(200, {'content-type': 'application/json'});
            res.end(JSON.stringify({
                status: 'ok',
                instance: {instance_id: 'inst-1', model_id: body.model_id_or_name, endpoint_url: baseUrl},
                lease: {lease_id: 'lease-1', owner: body.owner, instance_id: 'inst-1'}
            }));
            return;
        }
        if (req.url === '/api/v1/leases') {
            res.writeHead(200, {'content-type': 'application/json'});
            res.end(JSON.stringify({status: 'ok', lease_id: body.lease_id ?? 'lease-1'}));
            return;
        }
        if (req.url === '/apply-template') {
            if (!supportApplyTemplate) {
                res.writeHead(404, {'content-type': 'application/json'});
                res.end(JSON.stringify({error: 'Not implemented'}));
                return;
            }
            const prompt = promptTemplate
                ? promptTemplate(body)
                : `<tpl>${JSON.stringify({messages: body.messages, tools: body.tools ?? [], tool_choice: body.tool_choice ?? null})}</tpl>`;
            res.writeHead(200, {'content-type': 'application/json'});
            res.end(JSON.stringify({prompt}));
            return;
        }
        if (req.url === '/tokenize') {
            if (!supportTokenize) {
                res.writeHead(501, {'content-type': 'application/json'});
                res.end(JSON.stringify({error: 'Tokenize unavailable'}));
                return;
            }
            const tokens = tokensForText
                ? tokensForText(body.content, body)
                : Array.from({length: Math.max(0, body.content.split(/\s+/u).filter(Boolean).length)}, (_, idx) => idx + 1);
            res.writeHead(200, {'content-type': 'application/json'});
            res.end(JSON.stringify({tokens}));
            return;
        }
        if (req.url === '/v1/chat/completions') {
            if (body.stream) {
                res.writeHead(200, {'content-type': 'text/event-stream; charset=utf-8'});
                res.write(`data: ${JSON.stringify({id: 'c1', model: body.model, choices: [{index: 0, delta: {role: 'assistant', content: 'ok'}, finish_reason: 'stop'}]})}\n\n`);
                res.write('data: [DONE]\n\n');
                res.end();
                return;
            }
            res.writeHead(200, {'content-type': 'application/json'});
            res.end(JSON.stringify({
                id: 'c1',
                model: body.model,
                choices: [{index: 0, message: {role: 'assistant', content: 'ok'}, finish_reason: 'stop'}]
            }));
            return;
        }
        res.writeHead(404).end();
    });

    let baseUrl = '';
    return new Promise(function listen(resolve) {
        server.listen(0, '127.0.0.1', function ready() {
            baseUrl = `http://127.0.0.1:${server.address().port}`;
            t.after(function close() {
                return new Promise(function done(finish) { server.close(finish); });
            });
            resolve({url: baseUrl, calls});
        });
    });
}

test('resolveTokenEncoding recognizes GPT-OSS and OpenAI aliases without guessing non-OpenAI models', function encodingResolution() {
    assert.equal(resolveTokenEncoding('gpt-oss-20b'), 'o200k_harmony');
    assert.equal(resolveTokenEncoding('gpt-oss-120b'), 'o200k_harmony');
    assert.equal(resolveTokenEncoding('openai-gpt-oss-20b'), 'o200k_harmony');
    assert.equal(resolveTokenEncoding('openai-gpt-oss-120b'), 'o200k_harmony');
    assert.equal(resolveTokenEncoding('openai/gpt-oss-120b'), 'o200k_harmony');
    assert.equal(resolveTokenEncoding('gpt-5'), 'o200k_base');
    assert.equal(resolveTokenEncoding('openai-gpt-4o-mini'), 'o200k_base');
    assert.equal(resolveTokenEncoding('o3-mini'), 'o200k_base');
    assert.equal(resolveTokenEncoding('gpt-4.1'), 'o200k_base');
    assert.equal(resolveTokenEncoding('gpt-4-turbo'), 'cl100k_base');
    assert.equal(resolveTokenEncoding('gpt-3.5-turbo'), 'cl100k_base');
    assert.equal(resolveTokenEncoding('qwen3-8b-q4_k_m'), null);
    assert.equal(resolveTokenEncoding('llama-3.3-70b'), null);
    assert.equal(resolveTokenEncoding('gemma-4-31b'), null);
    assert.equal(resolveTokenEncoding(''), null);
    assert.equal(resolveTokenEncoding(null), null);
});

test('validateMaxInputTokens enforces positive safe integers strictly', function maxInputValidation() {
    assert.equal(validateMaxInputTokens(undefined), null);
    assert.equal(validateMaxInputTokens(null), null);
    assert.equal(validateMaxInputTokens(1), 1);
    assert.equal(validateMaxInputTokens(131072), 131072);
    for (const invalid of [0, -1, 1.5, NaN, Infinity, -Infinity, '128000', true, {}]) {
        assert.throws(
            function rejectInvalid() { validateMaxInputTokens(invalid); },
            function checkCode(error) { return error.code === TOKEN_ACCOUNTING_ERROR_CODES.maxInputTokensInvalid; }
        );
    }
});

test('countTextTokens counts exact GPT-OSS and OpenAI tokens, handles literal special tokens, and retains zero content', async function exactTextCounts() {
    const empty = await countTextTokens({text: '', model: 'openai-gpt-oss-120b'});
    assert.deepEqual(empty, {
        count: 0,
        model: 'openai-gpt-oss-120b',
        encoding: 'o200k_harmony',
        tokenizer: 'gpt-tokenizer',
        scope: 'text',
        exact: true,
        providerFramingIncluded: false
    });

    const hello = await countTextTokens({text: 'Hello, world!', model: 'openai-gpt-oss-20b'});
    assert.equal(hello.count, 4);
    assert.equal(hello.encoding, 'o200k_harmony');
    assert.equal(hello.exact, true);
    assert.equal(hello.providerFramingIncluded, false);
    assert.equal(Object.hasOwn(hello, 'text'), false);
    assert.equal(Object.hasOwn(hello, 'tokens'), false);

    // Literal special-token sequences in documents must never throw or be silently dropped.
    const specialLiteral = await countTextTokens({
        text: 'Literal marker <|endoftext|> and <|start|>user<|message|>hi<|end|> retained completely.',
        model: 'gpt-oss-120b'
    });
    assert.ok(specialLiteral.count > 10);
    assert.equal(specialLiteral.exact, true);

    const gpt4 = await countTextTokens({text: 'Hello, world!', model: 'gpt-4'});
    assert.equal(gpt4.encoding, 'cl100k_base');
    assert.equal(gpt4.count, 4);

    await assert.rejects(
        function unsupportedModel() { return countTextTokens({text: 'No heuristic allowed.', model: 'qwen3-8b-q4_k_m'}); },
        function checkUnsupported(error) { return error.code === TOKEN_ACCOUNTING_ERROR_CODES.tokenCountUnsupported; }
    );

    const aborted = new AbortController();
    aborted.abort(new Error('Cancelled upfront'));
    await assert.rejects(
        function preAborted() { return countTextTokens({text: 'Hello', model: 'openai-gpt-oss-120b', signal: aborted.signal}); },
        function checkAbort(error) { return error.name === 'AbortError' && error.code === TOKEN_ACCOUNTING_ERROR_CODES.requestAborted; }
    );
});

test('countAssembledInputTokens uses llama.cpp /apply-template + /tokenize and never substitutes text-only estimates', async function assembledInputAccounting(t) {
    const sampleTools = [{type: 'function', function: {name: 'lookup_record', parameters: {type: 'object', properties: {message: {type: 'string'}}}}}];
    const sampleMessages = [{role: 'user', content: 'Inspect complete document.'}];

    await assert.rejects(
        function noEndpoint() {
            return countAssembledInputTokens({model: 'openai-gpt-oss-120b', messages: sampleMessages, tools: sampleTools});
        },
        function checkUnsupported(error) { return error.code === TOKEN_ACCOUNTING_ERROR_CODES.tokenCountUnsupported; }
    );

    const server = await startFakeTokenizerServer(t, {
        tokensForText: (content) => Array.from({length: 17}, (_, i) => i + 1)
    });
    const counted = await countAssembledInputTokens({
        model: 'qwen3-8b-q4_k_m',
        messages: sampleMessages,
        tools: sampleTools,
        toolChoice: 'auto',
        reasoningEffort: 'low',
        templateOptions: {enable_thinking: true},
        payload: {maxInputTokens: 20},
        endpoint: server.url
    });
    assert.deepEqual(counted, {
        count: 17,
        model: 'qwen3-8b-q4_k_m',
        tokenizer: 'llama.cpp',
        scope: 'assembled-input',
        exact: true,
        providerFramingIncluded: true,
        templateApplied: true
    });
    const templateCall = server.calls.find((call) => call.url === '/apply-template');
    assert.ok(templateCall);
    assert.deepEqual(templateCall.body.messages, sampleMessages);
    assert.deepEqual(templateCall.body.tools, sampleTools);
    assert.equal(templateCall.body.tool_choice, 'auto');
    assert.equal(templateCall.body.reasoning_effort, 'low');
    assert.deepEqual(templateCall.body.chat_template_kwargs, {enable_thinking: true});
    assert.equal(Object.hasOwn(templateCall.body, 'maxInputTokens'), false);

    assert.equal(enforceMaxInputTokens({maxInputTokens: 17, count: 17, model: 'qwen3-8b-q4_k_m'}).exceeded, false);
    assert.throws(
        function exceedLimit() { enforceMaxInputTokens({maxInputTokens: 16, count: 17, model: 'qwen3-8b-q4_k_m', source: 'llama.cpp'}); },
        function checkLimitError(error) {
            return error.code === TOKEN_ACCOUNTING_ERROR_CODES.inputTokenLimitExceeded
                && error.inputTokens === 17
                && error.maxInputTokens === 16;
        }
    );

    const noTemplate = await startFakeTokenizerServer(t, {supportApplyTemplate: false});
    await assert.rejects(
        function missingTemplate() {
            return countAssembledInputTokens({model: 'qwen3-8b-q4_k_m', messages: sampleMessages, endpoint: noTemplate.url});
        },
        function checkUnavailable(error) { return error.code === TOKEN_ACCOUNTING_ERROR_CODES.tokenCountUnavailable; }
    );
});

test('local-ai service and core-local provider expose llama.tokenize and enforce maxInputTokens without conflating max_tokens', async function localAiTokenEnforcement(t) {
    const server = await startFakeTokenizerServer(t, {
        tokensForText: (content) => Array.from({length: content.includes('long') ? 50 : 12}, (_, i) => i + 1)
    });
    const service = createLocalAIService({
        runtimes: ['llama.cpp'],
        llamaCpp: {url: server.url}
    });
    t.after(function disposeService() { return service.dispose(); });
    await service.start({emit() {}});
    const req = {signal: new AbortController().signal, emit() {}};

    const textCount = await service.methods['llama.tokenize']({model: 'qwen3-8b-q4_k_m', text: 'short text'}, req);
    assert.equal(textCount.count, 12);
    assert.equal(textCount.scope, 'text');

    await assert.rejects(
        function rejectOversized() {
            return service.methods['llama.chat']({
                model: 'qwen3-8b-q4_k_m',
                payload: {
                    messages: [{role: 'user', content: 'this is a long request'}],
                    maxInputTokens: 20,
                    maxOutputTokens: 256
                }
            }, req);
        },
        function checkExceeded(error) {
            return error.code === TOKEN_ACCOUNTING_ERROR_CODES.inputTokenLimitExceeded
                && error.inputTokens === 50
                && error.maxInputTokens === 20;
        }
    );
    assert.equal(server.calls.some((call) => call.url === '/v1/chat/completions'), false);

    const ok = await service.methods['llama.chat']({
        model: 'qwen3-8b-q4_k_m',
        payload: {
            messages: [{role: 'user', content: 'short prompt'}],
            maxInputTokens: 20,
            maxOutputTokens: 256
        }
    }, req);
    assert.equal(ok.choices[0].message.content, 'ok');
    const completionCall = server.calls.find((call) => call.url === '/v1/chat/completions');
    assert.equal(completionCall.body.max_tokens, 256);
    assert.equal(Object.hasOwn(completionCall.body, 'maxInputTokens'), false);

    // Core local provider helper invokes llama.tokenize cleanly.
    const invocations = [];
    const fakeCore = {
        events: {on() { return function off() {}; }},
        async invoke(method, params) {
            invocations.push({method, params});
            if (method === 'llama.status') return {installed: true, available: true, state: 'ready', models: [{id: 'qwen3-8b-q4_k_m', loaded: true}]};
            if (method === 'llama.load') return {installed: true, available: true, state: 'ready', models: [{id: 'qwen3-8b-q4_k_m', loaded: true}]};
            if (method === 'llama.tokenize') return {count: 12, model: params.model, tokenizer: 'llama.cpp', scope: 'text', exact: true, providerFramingIncluded: false};
            throw new Error(`Unexpected invoke: ${method}`);
        }
    };
    const coreProvider = createCoreLocalAIProvider({client: fakeCore});
    await coreProvider.load({selection: {providerId: 'llama.cpp', modelId: 'qwen3-8b-q4_k_m', localOnly: true}});
    const counted = await coreProvider.countInputTokens({text: 'short text'});
    assert.equal(counted.count, 12);
    assert.equal(invocations.some((entry) => entry.method === 'llama.tokenize'), true);
});

test('roshi-models enforces maxInputTokens before chat and stream with Bearer auth and without conflating max_tokens', async function roshiModelsTokenEnforcement(t) {
    const server = await startFakeTokenizerServer(t, {
        requireToken: 'tok-secret',
        tokensForText: (content) => Array.from({length: content.includes('overflow') ? 40 : 10}, (_, i) => i + 1)
    });
    const provider = createRoshiModelsProvider({
        baseUrl: server.url,
        token: 'tok-secret',
        appId: 'token-test'
    });
    t.after(function cleanup() { return provider.dispose(); });
    await provider.load({selection: {modelId: 'qwen3-8b-q4_k_m'}});

    const textRes = await provider.countInputTokens({text: 'hello'});
    assert.equal(textRes.count, 10);

    await assert.rejects(
        function exceedStream() {
            return provider.request({
                operation: 'stream',
                selection: {modelId: 'qwen3-8b-q4_k_m'},
                payload: {
                    messages: [{role: 'user', content: 'overflow input'}],
                    maxInputTokens: 20,
                    max_tokens: 512
                }
            });
        },
        function checkExceeded(error) { return error.code === TOKEN_ACCOUNTING_ERROR_CODES.inputTokenLimitExceeded; }
    );
    assert.equal(server.calls.some((call) => call.url === '/v1/chat/completions'), false);

    const reply = await provider.request({
        operation: 'chat',
        selection: {modelId: 'qwen3-8b-q4_k_m'},
        payload: {
            messages: [{role: 'user', content: 'fits fine'}],
            maxInputTokens: 20,
            max_tokens: 512
        }
    });
    assert.equal(reply.choices[0].message.content, 'ok');
    const completionCall = server.calls.find((call) => call.url === '/v1/chat/completions');
    assert.equal(completionCall.body.max_tokens, 512);
    assert.equal(Object.hasOwn(completionCall.body, 'maxInputTokens'), false);
    const templateCall = server.calls.find((call) => call.url === '/apply-template');
    assert.equal(templateCall.headers.authorization, 'Bearer tok-secret');
});

test('AI exposes countTextTokens and refuses maxInputTokens on built-in TWIN without silent substitution', async function aiModuleTokenContracts() {
    const ai = new AI('TWIN', null, null, 'openai-gpt-oss-120b', null, null, {startLanguageModel: false});
    const counted = await ai.countTextTokens({text: 'Hello, world!'});
    assert.equal(counted.count, 4);
    assert.equal(counted.encoding, 'o200k_harmony');
    assert.equal(counted.providerFramingIncluded, false);

    ai.twinKey = 'test-key';
    await assert.rejects(
        function builtInFetchMaxInput() {
            return ai.fetchRequest({
                messages: [{role: 'user', content: 'Hello'}],
                maxInputTokens: 100,
                maxOutputTokens: 256
            });
        },
        function checkUnsupported(error) { return error.code === TOKEN_ACCOUNTING_ERROR_CODES.tokenCountUnsupported; }
    );
    await assert.rejects(
        function builtInStreamMaxInput() {
            return ai.streamRequest({
                messages: [{role: 'user', content: 'Hello'}],
                maxInputTokens: 100,
                maxOutputTokens: 256,
                speech: false
            });
        },
        function checkUnsupported(error) { return error.code === TOKEN_ACCOUNTING_ERROR_CODES.tokenCountUnsupported; }
    );
});

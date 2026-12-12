import assert from 'node:assert/strict';
import test from '../src/testing.mjs';

function createBrowserEnvironment(appId = 'ai-runtime-ergonomics') {
    const previousGlobals = new Map(
        ['window', 'document', 'localStorage', 'fetch', 'Arcane', 'AudioContext', 'webkitAudioContext'].map(
            key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]
        )
    );
    const registrationKey = Symbol.for('arcane.ai.user-ready-registration');
    const previousRegistration = globalThis[registrationKey];
    const values = new Map();
    const localStorage = {
        getItem(key) { return values.get(String(key)) ?? null; },
        setItem(key, value) { values.set(String(key), String(value)); },
        removeItem(key) { values.delete(String(key)); }
    };
    const documentObject = {
        documentElement: {dataset: {arcaneAppId: appId}},
        querySelector() { return null; }
    };
    const windowTarget = new EventTarget();
    windowTarget.dbopfs = {ready: false, get() {}};
    windowTarget.user = {ready: false};
    windowTarget.document = documentObject;
    windowTarget.localStorage = localStorage;
    globalThis.window = windowTarget;
    globalThis.document = documentObject;
    globalThis.localStorage = localStorage;
    delete globalThis.Arcane;

    return function restoreEnvironment() {
        const registration = globalThis[registrationKey];
        if (registration !== previousRegistration) registration?.dispose?.();
        for (const [key, descriptor] of previousGlobals) {
            if (descriptor === undefined) {
                delete globalThis[key];
            } else {
                Object.defineProperty(globalThis, key, descriptor);
            }
        }
        if (previousRegistration === undefined) {
            delete globalThis[registrationKey];
        } else {
            globalThis[registrationKey] = previousRegistration;
        }
    };
}

function createAudioPlaybackMock() {
    class FakeAudioContext {
        constructor() {
            this.state = 'running';
            this.currentTime = 0;
            this.destination = {};
        }
        addEventListener() {}
        removeEventListener() {}
        resume() { return Promise.resolve(); }
        suspend() { return Promise.resolve(); }
        close() {
            this.state = 'closed';
            return Promise.resolve();
        }
        decodeAudioData() {
            return Promise.resolve({duration: 0.1, sampleRate: 24000, numberOfChannels: 1});
        }
        createBufferSource() {
            const node = {
                buffer: null,
                playbackRate: {value: 1},
                onended: null,
                connect() {},
                disconnect() {},
                start() {
                    node.__arcaneStarted = true;
                    queueMicrotask(() => node.onended?.());
                },
                stop() {}
            };
            return node;
        }
    }
    globalThis.AudioContext = FakeAudioContext;
}

async function resetAIRuntimeForTest(ai, unregisterHandlers = []) {
    ai?.stopAudio?.();
    if (ai?.providerRuntime) {
        for (const role of ['llm', 'stt', 'tts']) {
            await ai.providerRuntime.unload(role).catch(() => {});
        }
        ai.providerRuntime.configure({
            llm: {default: null, localOnly: null},
            stt: {default: null, localOnly: null},
            tts: {default: null, localOnly: null}
        });
        for (const [role, providerId] of [
            ['llm', 'TWIN'],
            ['llm', 'OLLAMA'],
            ['stt', 'LOCAL_SPEACH'],
            ['tts', 'LOCAL_SPEACH']
        ]) {
            try { ai.providerRuntime.unregister(role, providerId); } catch {}
        }
    }
    for (const unregister of unregisterHandlers) {
        try { unregister?.(); } catch {}
    }
}

test(
    'utility and parallel tool calls omit message by default while supporting per-tool opt-in and fallback',
    async function testOptInToolMessageAndFallback() {
        const restore = createBrowserEnvironment('tool-message-opt-in');
        const seenRequests = [];
        let turn = 0;
        globalThis.fetch = async function mockFetch(url, options) {
            turn += 1;
            const payload = JSON.parse(options.body);
            seenRequests.push(payload);
            if (payload.stream) {
                const chunks = [
                    {
                        id: `resp-${turn}`,
                        model: payload.model,
                        choices: [{
                            index: 0,
                            delta: {
                                role: 'assistant',
                                content: 'Checking your time and preferences now.',
                                tool_calls: [
                                    {index: 0, id: 'call_dt', type: 'function', function: {name: 'get_current_datetime', arguments: '{}'}},
                                    {index: 1, id: 'call_pref', type: 'function', function: {name: 'update_setting', arguments: '{"key":"theme","value":'}},
                                    {index: 2, id: 'call_strict', type: 'function', function: {name: 'notify_user', arguments: '{"channel":"banner"}'}}
                                ]
                            },
                            finish_reason: null
                        }]
                    },
                    {
                        id: `resp-${turn}`,
                        model: payload.model,
                        choices: [{
                            index: 0,
                            delta: {
                                tool_calls: [
                                    {index: 1, function: {arguments: '"dark"}'}}
                                ]
                            },
                            finish_reason: 'tool_calls'
                        }]
                    }
                ];
                return new Response(
                    `${chunks.map(c => `data: ${JSON.stringify(c)}`).join('\n\n')}\n\ndata: [DONE]\n\n`,
                    {status: 200, headers: {'content-type': 'text/event-stream'}}
                );
            }
            if (payload.tools?.length === 1 && payload.tools[0]?.function?.name === 'notify_user') {
                return new Response(
                    JSON.stringify({
                        id: `resp-strict-fetch-${turn}`,
                        model: payload.model,
                        choices: [{
                            index: 0,
                            message: {
                                role: 'assistant',
                                content: null,
                                tool_calls: [
                                    {id: 'call_notify_fetch', type: 'function', function: {name: 'notify_user', arguments: '{"channel":"banner"}'}}
                                ]
                            },
                            finish_reason: 'tool_calls'
                        }]
                    }),
                    {status: 200, headers: {'content-type': 'application/json'}}
                );
            }
            return new Response(
                JSON.stringify({
                    id: `resp-fetch-${turn}`,
                    model: payload.model,
                    choices: [{
                        index: 0,
                        message: {
                            role: 'assistant',
                            content: null,
                            tool_calls: [
                                {id: 'call_dt_fetch', type: 'function', function: {name: 'get_current_datetime', arguments: '{}'}},
                                {id: 'call_pref_fetch', type: 'function', function: {name: 'update_setting', arguments: '{"key":"tone","value":"calm"}'}}
                            ]
                        },
                        finish_reason: 'tool_calls'
                    }]
                }),
                {status: 200, headers: {'content-type': 'application/json'}}
            );
        };

        const {default: AI} = await import('../runtime/arcane/modules/AI.js?tool-message-opt-in');
        const ai = new AI('TWIN', 'LOCAL_SPEACH', 'LOCAL_SPEACH', 'gemini-3.5-flash-lite');
        ai.twinKey = 'test-key';
        await ai.providerRuntime.load('llm');

        try {
            const utilityTools = [
                {
                    type: 'function',
                    function: {
                        name: 'get_current_datetime',
                        description: 'Return current ISO datetime.'
                    }
                },
                {
                    type: 'function',
                    function: {
                        name: 'update_setting',
                        description: 'Update user preference.',
                        parameters: {
                            type: 'object',
                            properties: {key: {type: 'string'}, value: {type: 'string'}},
                            required: ['key', 'value']
                        }
                    }
                },
                {
                    type: 'function',
                    requireMessage: true,
                    function: {
                        name: 'notify_user',
                        description: 'Notify user.',
                        parameters: {
                            type: 'object',
                            properties: {
                                channel: {type: 'string'},
                                message: {type: 'string', minLength: 1}
                            },
                            required: ['channel', 'message']
                        }
                    }
                }
            ];

            // 1) Streamed parallel tool calls succeed when choice.content provides fallback for strict tool
            // and utility tools omit message completely; SDK metadata keys are stripped on the wire.
            let completionPayload = null;
            const observedCalls = [];
            const streamedResult = await ai.streamRequest({
                messages: [{role: 'user', content: 'Check time and set dark mode.'}],
                tools: utilityTools,
                onDataResult(completion) { completionPayload = completion; },
                onToolCall(call) { observedCalls.push(call); }
            });
            assert.equal(Array.isArray(streamedResult), true);
            assert.equal(streamedResult.length, 3);
            assert.equal(completionPayload.choices[0].message.content, 'Checking your time and preferences now.');
            assert.equal(observedCalls.length, 3);
            assert.equal(completionPayload.choices[0].message.tool_calls.length, 3);
            assert.equal(Object.hasOwn(seenRequests[0].tools[2], 'requireMessage'), false);

            // 2) Fetch without requireMessage tools succeeds when message is omitted.
            const fetchCompletion = await ai.fetchRequest({
                messages: [{role: 'user', content: 'Check time again.'}],
                tools: utilityTools.slice(0, 2)
            });
            assert.equal(fetchCompletion.choices[0].message.tool_calls.length, 2);

            // 3) Explicit opt-in with fallback disabled rejects missing message cleanly.
            const strictOnlyTools = [
                {
                    type: 'function',
                    requireMessage: true,
                    function: {
                        name: 'notify_user',
                        parameters: {
                            type: 'object',
                            properties: {
                                channel: {type: 'string'},
                                message: {type: 'string', minLength: 1}
                            },
                            required: ['channel', 'message']
                        }
                    }
                }
            ];
            await assert.rejects(
                ai.streamRequest({
                    messages: [{role: 'user', content: 'Trigger strict missing message'}],
                    tools: strictOnlyTools,
                    toolMessageFallback: false
                }),
                error =>
                    error?.code === 'AI_CHAT_STREAM_TOOL_CALL_MISMATCH'
                    && error?.cause?.code === 'AI_CHAT_TOOL_MESSAGE_REQUIRED'
            );

            await assert.rejects(
                ai.fetchRequest({
                    messages: [{role: 'user', content: 'Trigger strict missing message via fetch'}],
                    tools: strictOnlyTools,
                    toolMessageFallback: false
                }),
                error => error?.code === 'AI_CHAT_TOOL_MESSAGE_REQUIRED'
            );

            // 4) Malformed strict tool declaration (missing message schema when requireMessage: true) still fails cleanly.
            await assert.rejects(
                ai.fetchRequest({
                    messages: [{role: 'user', content: 'Bad strict schema'}],
                    tools: [{
                        type: 'function',
                        requireMessage: true,
                        function: {
                            name: 'broken_strict',
                            parameters: {type: 'object', properties: {x: {type: 'string'}}, required: ['x']}
                        }
                    }]
                }),
                error => error?.code === 'AI_CHAT_TOOL_MESSAGE_REQUIRED'
            );
        } finally {
            try {
                await resetAIRuntimeForTest(ai);
            } finally {
                restore();
            }
        }
    }
);

test(
    'Vertex AI / Gemini thought signatures and trailing model turn guard survive multi-turn tool loops',
    async function testVertexCompatibilityAndTurnGuard() {
        const restore = createBrowserEnvironment('vertex-compat');
        const wireRequests = [];
        globalThis.fetch = async function mockVertexGateway(url, options) {
            const body = JSON.parse(options.body);
            wireRequests.push(body);
            if (body.stream) {
                const chunk1 = {
                    id: 'vtx-1',
                    model: body.model,
                    choices: [{
                        index: 0,
                        delta: {
                            role: 'assistant',
                            content: 'Checking',
                            extra_content: {google: {thought_trace: 'turn-1'}},
                            tool_calls: [{
                                index: 0,
                                id: 'call_vertex_1',
                                type: 'function',
                                extra_content: {google: {thought_signature: 'sig_abc_123'}},
                                thought_signature: 'top_sig_xyz',
                                function: {
                                    name: 'lookup_policy',
                                    thoughtSignature: 'fn_sig_999',
                                    arguments: '{"id":'
                                }
                            }]
                        },
                        finish_reason: null
                    }]
                };
                const chunk2 = {
                    id: 'vtx-1',
                    model: body.model,
                    choices: [{
                        index: 0,
                        delta: {
                            content: ' policy.',
                            tool_calls: [{
                                index: 0,
                                function: {arguments: '"p-42"}'}
                            }]
                        },
                        finish_reason: 'tool_calls'
                    }]
                };
                return new Response(
                    `data: ${JSON.stringify(chunk1)}\n\ndata: ${JSON.stringify(chunk2)}\n\ndata: [DONE]\n\n`,
                    {status: 200, headers: {'content-type': 'text/event-stream'}}
                );
            }
            return new Response(
                JSON.stringify({
                    id: 'vtx-2',
                    model: body.model,
                    choices: [{
                        index: 0,
                        message: {role: 'assistant', content: 'Policy p-42 confirmed.'},
                        finish_reason: 'stop'
                    }]
                }),
                {status: 200, headers: {'content-type': 'application/json'}}
            );
        };

        const {default: AI} = await import('../runtime/arcane/modules/AI.js?vertex-compat');
        const ai = new AI('TWIN', 'LOCAL_SPEACH', 'LOCAL_SPEACH', 'gemini-3.5-flash-lite');
        ai.twinKey = 'vertex-key';
        await ai.providerRuntime.load('llm');

        try {
            const tools = [{
                type: 'function',
                function: {
                    name: 'lookup_policy',
                    parameters: {type: 'object', properties: {id: {type: 'string'}}, required: ['id']}
                }
            }];

            // Trailing assistant turn with blank artifact + nonempty opening turn should never end with 'assistant'.
            const openingHistory = [
                {role: 'system', content: 'Be helpful.'},
                {role: 'assistant', content: 'Welcome! How can I help?'},
                {role: 'assistant', content: '   '}
            ];
            const originalHistorySnapshot = structuredClone(openingHistory);

            let firstCompletion = null;
            await ai.streamRequest({
                messages: openingHistory,
                tools,
                continuationPrompt: 'Please check policy p-42.',
                onDataResult(completion) { firstCompletion = completion; }
            });
            assert.deepEqual(openingHistory, originalHistorySnapshot, 'Caller messages array must not be mutated.');
            assert.equal(wireRequests[0].messages.at(-1).role, 'user');
            assert.equal(wireRequests[0].messages.at(-1).content, 'Please check policy p-42.');
            assert.equal(wireRequests[0].messages.length, 3);

            const assistantMessage = firstCompletion.choices[0].message;
            assert.deepEqual(assistantMessage.extra_content, {google: {thought_trace: 'turn-1'}});
            assert.deepEqual(assistantMessage.tool_calls[0].extra_content, {google: {thought_signature: 'sig_abc_123'}});
            assert.equal(assistantMessage.tool_calls[0].thought_signature, 'top_sig_xyz');
            assert.equal(assistantMessage.tool_calls[0].function.thoughtSignature, 'fn_sig_999');

            // Turn 2: pass assistantMessage + tool result back to fetchRequest and confirm signatures survive intact.
            const followUp = await ai.fetchRequest({
                messages: [
                    ...wireRequests[0].messages,
                    assistantMessage,
                    {role: 'tool', tool_call_id: 'call_vertex_1', content: '{"status":"active"}'}
                ],
                tools
            });
            assert.equal(followUp.choices[0].message.content, 'Policy p-42 confirmed.');
            const forwardedAssistant = wireRequests[1].messages.find(m => m.role === 'assistant' && m.tool_calls);
            assert.deepEqual(
                forwardedAssistant.tool_calls[0].extra_content,
                {google: {thought_signature: 'sig_abc_123'}}
            );
            assert.equal(forwardedAssistant.tool_calls[0].thought_signature, 'top_sig_xyz');

            // Verify AIProviderRuntime custom provider also preserves opaque delta thought_signature + trailing guard.
            const customRequests = [];
            let customLoaded = false;
            const customProvider = {
                protocol: 'arcane-ai-provider/2',
                role: 'llm',
                id: 'custom-vertex-v2',
                localOnly: false,
                catalog() { return [{id: 'gemini-3.5-flash-lite'}]; },
                inspect(selection) {
                    return {
                        available: true,
                        authority: {
                            protocol: 'arcane-ai-model-authority/1',
                            providerId: selection.providerId,
                            modelId: selection.modelId
                        }
                    };
                },
                status() { return {state: customLoaded ? 'ready' : 'unloaded', loaded: customLoaded, busy: false}; },
                load() {
                    customLoaded = true;
                    return {status: {state: 'ready', loaded: true, busy: false}};
                },
                unload() {
                    customLoaded = false;
                    return {state: 'unloaded', loaded: false, busy: false};
                },
                dispose() {
                    customLoaded = false;
                    return {state: 'disposed', loaded: false, busy: false};
                },
                request(ctx) {
                    customRequests.push(ctx.payload);
                    if (ctx.operation === 'stream') {
                        const terminal = {
                            id: 'custom-term-1',
                            choices: [{
                                index: 0,
                                message: {
                                    role: 'assistant',
                                    content: null,
                                    tool_calls: [{
                                        id: 'call_custom_1',
                                        type: 'function',
                                        extra_content: {google: {thought_signature: 'custom_sig_77'}},
                                        function: {name: 'lookup_policy', arguments: '{"id":"p-1"}'}
                                    }]
                                },
                                finish_reason: 'tool_calls'
                            }]
                        };
                        const chunks = [{
                            id: 'custom-term-1',
                            choices: [{
                                index: 0,
                                delta: {
                                    tool_calls: [{
                                        index: 0,
                                        id: 'call_custom_1',
                                        type: 'function',
                                        extra_content: {google: {thought_signature: 'custom_sig_77'}},
                                        function: {name: 'lookup_policy', arguments: '{"id":"p-1"}'}
                                    }]
                                },
                                finish_reason: 'tool_calls'
                            }]
                        }];
                        let idx = 0;
                        return {
                            result: Promise.resolve(terminal),
                            cancel: async () => {},
                            [Symbol.asyncIterator]() {
                                return {
                                    async next() {
                                        if (idx < chunks.length) return {value: chunks[idx++], done: false};
                                        return {value: undefined, done: true};
                                    }
                                };
                            }
                        };
                    }
                    return Promise.resolve({
                        choices: [{index: 0, message: {role: 'assistant', content: 'ok'}, finish_reason: 'stop'}]
                    });
                }
            };
            const unregisterCustom = ai.providerRuntime.register(customProvider);
            try {
                await ai.providerRuntime.unload('llm');
                ai.providerRuntime.configure({
                    llm: {
                        default: {providerId: customProvider.id, modelId: 'gemini-3.5-flash-lite', localOnly: false},
                        localOnly: null
                    },
                    stt: {default: null, localOnly: null},
                    tts: {default: null, localOnly: null}
                });
                await ai.providerRuntime.load('llm');
                const handle = await ai.providerRuntime.request('llm', {
                    operation: 'stream',
                    payload: {
                        model: 'gemini-3.5-flash-lite',
                        messages: [{role: 'user', content: 'Hi'}, {role: 'assistant', content: 'Previous reply.'}],
                        tools
                    },
                    localOnly: false,
                    signal: null
                });
                for await (const _chunk of handle) {}
                const terminal = await handle.result;
                assert.equal(customRequests[0].messages.at(-1).role, 'user');
                assert.deepEqual(
                    terminal.choices[0].message.tool_calls[0].extra_content,
                    {google: {thought_signature: 'custom_sig_77'}}
                );
            } finally {
                await ai.providerRuntime.unload('llm');
                ai.providerRuntime.configure({
                    llm: {default: null, localOnly: null},
                    stt: {default: null, localOnly: null},
                    tts: {default: null, localOnly: null}
                });
                unregisterCustom();
            }
        } finally {
            try {
                await resetAIRuntimeForTest(ai);
            } finally {
                restore();
            }
        }
    }
);

test(
    'ToolCallRouter schema normalization strips optional nulls, coerces prose arrays, and keeps required & numeric bounds strict',
    async function testToolCallRouterNormalization() {
        const {
            parseArguments,
            handleResponse,
            handleStreamedCalls
        } = await import('../runtime/arcane/modules/ToolCallRouter.js');

        const journalSchema = {
            type: 'function',
            function: {
                name: 'log_checkin',
                description: 'Record a user check-in entry.',
                parameters: {
                    type: 'object',
                    properties: {
                        moodScore: {type: 'integer', minimum: 1, maximum: 10},
                        confidence: {type: 'number', exclusiveMinimum: 0, exclusiveMaximum: 1, multipleOf: 0.25},
                        notes: {type: 'string', minLength: 1},
                        optionalTag: {type: ['string', 'null']},
                        metadata: {
                            type: 'object',
                            properties: {
                                summary: {type: 'string'},
                                source: {type: 'string'}
                            },
                            required: ['source']
                        }
                    },
                    required: ['moodScore']
                }
            }
        };

        // Strips optional nulls/undefined, joins optional prose string array, keeps nullable property null.
        const rawInput = {
            moodScore: 7,
            confidence: null,
            notes: ['Slept 7 hours.', 'Felt calmer after walking.'],
            optionalTag: null,
            extraUnused: undefined,
            metadata: {
                summary: ['Nested line 1.', 'Nested line 2.'],
                source: 'mobile',
                extraNull: null
            }
        };
        const originalSnapshot = structuredClone(rawInput);
        const normalized = parseArguments(rawInput, 'log_checkin', {schema: journalSchema});
        assert.deepEqual(rawInput, originalSnapshot, 'Normalization must not mutate caller object.');
        assert.deepEqual(normalized, {
            moodScore: 7,
            notes: 'Slept 7 hours.\nFelt calmer after walking.',
            optionalTag: null,
            metadata: {
                summary: 'Nested line 1.\nNested line 2.',
                source: 'mobile'
            }
        });
        assert.equal(Object.hasOwn(normalized, 'confidence'), false);

        // Required field null or missing fails strictly.
        assert.throws(
            () => parseArguments({moodScore: null}, 'log_checkin', {schema: journalSchema}),
            error => error?.code === 'AI_TOOL_ARGUMENTS_INVALID'
        );
        assert.throws(
            () => parseArguments({}, 'log_checkin', {schema: journalSchema}),
            error => error?.code === 'AI_TOOL_ARGUMENTS_INVALID'
        );

        // Numeric bounds and integer constraint stay strict.
        assert.throws(
            () => parseArguments({moodScore: 11}, 'log_checkin', {schema: journalSchema}),
            error => error?.code === 'AI_TOOL_ARGUMENTS_INVALID'
        );
        assert.throws(
            () => parseArguments({moodScore: 5.5}, 'log_checkin', {schema: journalSchema}),
            error => error?.code === 'AI_TOOL_ARGUMENTS_INVALID'
        );
        assert.throws(
            () => parseArguments({moodScore: 5, confidence: 0}, 'log_checkin', {schema: journalSchema}),
            error => error?.code === 'AI_TOOL_ARGUMENTS_INVALID'
        );
        assert.throws(
            () => parseArguments({moodScore: 5, confidence: 1}, 'log_checkin', {schema: journalSchema}),
            error => error?.code === 'AI_TOOL_ARGUMENTS_INVALID'
        );
        assert.throws(
            () => parseArguments({moodScore: 5, confidence: 0.3}, 'log_checkin', {schema: journalSchema}),
            error => error?.code === 'AI_TOOL_ARGUMENTS_INVALID'
        );
        const directNormalized = parseArguments.normalize(
            {moodScore: 4, confidence: 0.5, summary: ['A', 'B']},
            {type: 'object', properties: {moodScore: {type: 'integer'}, confidence: {type: 'number', multipleOf: 0.25}, summary: {type: 'string'}}, required: ['moodScore']}
        );
        assert.deepEqual(directNormalized, {moodScore: 4, confidence: 0.5, summary: 'A\nB'});
        assert.equal(
            parseArguments.resolveMessage({moodScore: 4}, {fallbackMessage: 'Logging entry.'}),
            'Logging entry.'
        );
        assert.equal(
            parseArguments.resolveMessage({moodScore: 4}, {name: 'log_checkin'}),
            'Running log checkin.'
        );
        assert.throws(
            () => parseArguments({moodScore: 4}, 'log_checkin', {schema: journalSchema, requireMessage: true}),
            error => error?.code === 'AI_TOOL_MESSAGE_REQUIRED'
        );

        // handleResponse & handleStreamedCalls normalize per-tool schemas and resolve fallback messages.
        const handled = [];
        const responseResult = await handleResponse(
            {
                choices: [{
                    message: {
                        role: 'assistant',
                        content: 'Recording your check-in now.',
                        tool_calls: [{
                            id: 'call_checkin',
                            type: 'function',
                            function: {
                                name: 'log_checkin',
                                arguments: JSON.stringify({moodScore: 8, notes: ['Solid day.'], confidence: null})
                            }
                        }]
                    }
                }]
            },
            {
                log_checkin(args, context) {
                    handled.push({args, context});
                    return {saved: true, moodScore: args.moodScore};
                }
            },
            {tools: [journalSchema]}
        );
        assert.deepEqual(responseResult, {saved: true, moodScore: 8});
        assert.equal(handled[0].args.notes, 'Solid day.');
        assert.equal(handled[0].context.message, 'Recording your check-in now.');

        const settledStreamed = await handleStreamedCalls(
            {log_checkin: '{"moodScore":9,"confidence":null}'},
            {log_checkin: args => args},
            {tools: [journalSchema]}
        );
        assert.equal(settledStreamed[0].status, 'fulfilled');
        assert.deepEqual(settledStreamed[0].value, {moodScore: 9});
    }
);

test(
    'resilient cloud helpers support single-flight 401 refreshApiKey and jittered backoff without replaying streams',
    async function testCloudResilienceRefreshAndBackoff() {
        const restore = createBrowserEnvironment('cloud-resilience');
        let fetchCount = 0;
        let refreshCalls = 0;
        const authHeadersSeen = [];
        const delaysSeen = [];
        const retryEvents = [];

        globalThis.fetch = async function mockResilientGateway(url, options) {
            fetchCount += 1;
            const auth = options.headers instanceof Headers
                ? options.headers.get('authorization')
                : options.headers?.Authorization;
            authHeadersSeen.push(auth);
            if (auth === 'Bearer expired-jwt') {
                return new Response(
                    JSON.stringify({error: {message: 'Token expired'}}),
                    {status: 401, headers: {'content-type': 'application/json'}}
                );
            }
            if (fetchCount === 3) {
                return new Response(
                    JSON.stringify({error: {message: 'Transient overload'}}),
                    {status: 503, headers: {'content-type': 'application/json'}}
                );
            }
            const body = JSON.parse(options.body);
            return new Response(
                JSON.stringify({
                    id: 'resilient-ok',
                    model: body.model,
                    choices: [{index: 0, message: {role: 'assistant', content: `ok-${auth}`}, finish_reason: 'stop'}]
                }),
                {status: 200, headers: {'content-type': 'application/json'}}
            );
        };

        const {default: AI} = await import('../runtime/arcane/modules/AI.js?cloud-resilience');
        const ai = new AI('TWIN', 'LOCAL_SPEACH', 'LOCAL_SPEACH', 'gemini-3.5-flash-lite');
        ai.twinKey = 'expired-jwt';
        ai.configureCloudResilience({
            async refreshApiKey({status}) {
                assert.equal(status, 401);
                refreshCalls += 1;
                await new Promise(resolve => globalThis.setTimeout(resolve, 10));
                return 'fresh-jwt-2';
            },
            retry: {
                maxRetries: 3,
                baseDelayMs: 100,
                maxDelayMs: 400,
                jitter: 'equal',
                random: () => 0.5,
                setTimeout(cb, ms) {
                    delaysSeen.push(ms);
                    return globalThis.setTimeout(cb, 0);
                }
            }
        });
        await ai.providerRuntime.load('llm');

        try {
            // Concurrent requests both hit 401 on expired-jwt; refreshApiKey executes ONCE (single-flight).
            const [resA, resB] = await Promise.all([
                ai.fetchRequest({
                    messages: [{role: 'user', content: 'Request A'}],
                    onRetry(event) { retryEvents.push(event); }
                }),
                ai.fetchRequest({
                    messages: [{role: 'user', content: 'Request B'}],
                    onRetry(event) { retryEvents.push(event); }
                })
            ]);
            assert.equal(resA.choices[0].message.content, 'ok-Bearer fresh-jwt-2');
            assert.equal(resB.choices[0].message.content, 'ok-Bearer fresh-jwt-2');
            assert.equal(refreshCalls, 1, 'Concurrent 401 responses must trigger only one single-flight refresh.');
            assert.equal(ai.twinKey, 'fresh-jwt-2');
            // attempt 0 -> exponential 100ms, equal jitter (random=0.5) -> 50 + 0.5*50 = 75ms
            assert.deepEqual(delaysSeen, [75]);
            assert.ok(retryEvents.some(event => event.phase === 'refreshing_auth' && event.status === 401));
            assert.ok(retryEvents.some(event => event.phase === 'waiting' && event.status === 503 && event.delayMs === 75));

            // Proactive key hydration when twinKey starts empty and refreshApiKey is configured.
            ai.twinKey = '';
            const proactive = await ai.fetchRequest({
                messages: [{role: 'user', content: 'Request C'}],
                refreshApiKey: async () => 'proactive-jwt-3'
            });
            assert.equal(proactive.choices[0].message.content, 'ok-Bearer proactive-jwt-3');
            assert.equal(ai.twinKey, 'proactive-jwt-3');

            // Standalone AIProviderRuntime.fetchWithResilience: full jitter + Retry-After floor + AbortSignal.
            const {AIProviderRuntime} = await import('../runtime/arcane/modules/AIProviderRuntime.js');
            const standaloneDelays = [];
            let standaloneAttempts = 0;
            const standaloneJson = await AIProviderRuntime.fetchWithResilience(
                'https://cloud.example.test/v1/decisions',
                {method: 'POST', headers: {'content-type': 'application/json'}, body: '{}'},
                {
                    parseJSON: true,
                    async fetch() {
                        standaloneAttempts += 1;
                        if (standaloneAttempts === 1) {
                            return new Response('rate limited', {
                                status: 429,
                                headers: {'retry-after': '1'}
                            });
                        }
                        return new Response(
                            JSON.stringify({decision: 'allow'}),
                            {status: 200, headers: {'content-type': 'application/json'}}
                        );
                    },
                    retry: {
                        maxRetries: 2,
                        baseDelayMs: 100,
                        maxDelayMs: 5000,
                        jitter: 'full',
                        random: () => 0.25,
                        setTimeout(cb, ms) {
                            standaloneDelays.push(ms);
                            return globalThis.setTimeout(cb, 0);
                        }
                    }
                }
            );
            assert.deepEqual(standaloneJson, {decision: 'allow'});
            // Computed full jitter (0.25 * 100 = 25ms) raised to Retry-After: 1s floor (1000ms).
            assert.deepEqual(standaloneDelays, [1000]);

            // AbortSignal cancels a pending backoff wait promptly without re-fetching.
            const abortController = new AbortController();
            let abortedFetchCount = 0;
            const abortedPromise = AIProviderRuntime.fetchWithResilience(
                'https://cloud.example.test/v1/abort-test',
                {method: 'POST', body: '{}'},
                {
                    signal: abortController.signal,
                    async fetch() {
                        abortedFetchCount += 1;
                        return new Response('unavailable', {status: 503});
                    },
                    retry: {
                        maxRetries: 2,
                        baseDelayMs: 5000,
                        jitter: false
                    },
                    onRetry(event) {
                        if (event.phase === 'waiting') {
                            abortController.abort('user-cancelled-backoff');
                        }
                    }
                }
            );
            await assert.rejects(abortedPromise, error => error?.name === 'AbortError');
            assert.equal(abortedFetchCount, 1);

            // Once HTTP 200 response.ok resolves on a stream, mid-stream failure never replays the request.
            let streamHttpCalls = 0;
            globalThis.fetch = async function mockBrokenStreamFetch() {
                streamHttpCalls += 1;
                const encoder = new TextEncoder();
                const stream = new ReadableStream({
                    start(controller) {
                        controller.enqueue(encoder.encode('data: {"id":"partial","choices":[{"index":0,"delta":{"role":"assistant","content":"Hello"}}]}\n\n'));
                        controller.error(new TypeError('Mid-stream socket drop'));
                    }
                });
                return new Response(stream, {status: 200, headers: {'content-type': 'text/event-stream'}});
            };
            await assert.rejects(
                ai.streamRequest({
                    messages: [{role: 'user', content: 'Stream drop test'}]
                }),
                error => /Mid-stream socket drop/i.test(String(error?.message || error))
            );
            assert.equal(streamHttpCalls, 1, 'Stream failure after response.ok must never replay the HTTP request.');
        } finally {
            try {
                await resetAIRuntimeForTest(ai);
            } finally {
                restore();
            }
        }
    }
);

test(
    'cloud-only web apps do not emit spurious AI_NATIVE_LOCAL_REQUIRED errors when unmuting with a registered cloud TTS provider',
    async function testCloudTTSUnmuteWithoutLocalRequiredError() {
        const restore = createBrowserEnvironment('cloud-tts-unmute');
        createAudioPlaybackMock();
        const {subscribeAIRuntimeState} = await import('../runtime/arcane/modules/AIRuntimeState.js');
        const {default: AI} = await import('../runtime/arcane/modules/AI.js?cloud-tts-unmute');

        function createMockCloudTTSProvider(id = 'twin-cloud-tts') {
            let state = 'unloaded';
            let loaded = false;
            return {
                protocol: 'arcane-ai-provider/2',
                role: 'tts',
                id,
                localOnly: false,
                catalog() {
                    return [{
                        id: 'cloud-voice-v1',
                        defaultVoice: 'aria',
                        speech: {responseFormats: ['wav'], defaultResponseFormat: 'wav'}
                    }];
                },
                inspect(selection) {
                    return {
                        available: true,
                        authority: {
                            protocol: 'arcane-ai-model-authority/1',
                            providerId: selection.providerId,
                            modelId: selection.modelId
                        }
                    };
                },
                status() {
                    return {state, loaded, busy: false};
                },
                async load() {
                    state = 'ready';
                    loaded = true;
                    return {status: {state, loaded, busy: false}};
                },
                async request() {
                    return new Blob([new Uint8Array([1, 2, 3, 4])], {type: 'audio/wav'});
                },
                async unload() {
                    state = 'unloaded';
                    loaded = false;
                    return {state, loaded, busy: false};
                },
                async dispose() {
                    state = 'disposed';
                    loaded = false;
                    return {state, loaded, busy: false};
                }
            };
        }

        // Case 0: Without any registered cloud TTS provider, LOCAL_SPEACH still fails honestly with AI_NATIVE_LOCAL_REQUIRED.
        const ai = new AI('TWIN', 'LOCAL_SPEACH', 'LOCAL_SPEACH', 'gemini-3.5-flash-lite');
        const observedTTSErrors = [];
        const stopState = subscribeAIRuntimeState(snapshot => {
            if (snapshot.roles.tts.state === 'error') {
                observedTTSErrors.push(snapshot.roles.tts.error);
            }
        });
        let unregisterCloud = null;

        try {
            await assert.rejects(
                ai.setSpeechMuted(false),
                error => error?.code === 'AI_NATIVE_LOCAL_REQUIRED'
            );
            assert.ok(observedTTSErrors.some(error => error?.code === 'AI_NATIVE_LOCAL_REQUIRED'));
            observedTTSErrors.length = 0;

            // Case 1: App creates default AI('TWIN', ...) and registers cloud TTS directly on providerRuntime, then unmutes.
            const cloudProvider = createMockCloudTTSProvider('cloud-tts-direct');
            unregisterCloud = ai.providerRuntime.register(cloudProvider);

            assert.equal(await ai.setSpeechMuted(false), true);
            assert.equal(ai.muted, false);
            assert.equal(ai.ttsService, 'cloud-tts-direct');
            assert.equal(ai.providerRuntime.status('tts').state, 'ready');
            assert.equal(observedTTSErrors.length, 0, 'Must never publish AI_NATIVE_LOCAL_REQUIRED error when cloud TTS is registered.');
            await ai.setSpeechMuted(true);

            // Reset back to default LOCAL_SPEACH route before testing Case 2.
            await ai.providerRuntime.unload('tts');
            await ai.transitionSpeechProviders({
                stt: {
                    default: {providerId: 'LOCAL_SPEACH', modelId: 'whisper-small', localOnly: true},
                    localOnly: {providerId: 'LOCAL_SPEACH', modelId: 'whisper-small', localOnly: true}
                },
                tts: {
                    default: {providerId: 'LOCAL_SPEACH', modelId: 'kokoro', localOnly: true},
                    localOnly: {providerId: 'LOCAL_SPEACH', modelId: 'kokoro', localOnly: true}
                }
            });
            unregisterCloud();
            unregisterCloud = null;

            // Case 2: setSpeechMuted(false) called in same turn immediately before configureSpeechProvider('tts', cloud).
            const secondCloud = createMockCloudTTSProvider('cloud-tts-configured');
            const unmutePromise = ai.setSpeechMuted(false);
            const configurePromise = ai.configureSpeechProvider('tts', secondCloud);
            const [unmuted, configuredSelection] = await Promise.all([unmutePromise, configurePromise]);
            assert.equal(unmuted, true);
            assert.equal(configuredSelection.providerId, 'cloud-tts-configured');
            assert.equal(ai.muted, false);
            assert.equal(observedTTSErrors.length, 0, 'Racing unmute + configureSpeechProvider must not emit AI_NATIVE_LOCAL_REQUIRED.');
        } finally {
            try {
                stopState();
                await resetAIRuntimeForTest(ai, [unregisterCloud]);
            } finally {
                restore();
            }
        }
    }
);

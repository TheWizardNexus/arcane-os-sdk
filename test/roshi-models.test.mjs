import assert from 'node:assert/strict';
import http from 'node:http';
import test from '../src/testing.mjs';
import {getAIProviderRuntime} from '../runtime/arcane/modules/AIProviderRuntime.js';
import {
    createRoshiModelsClient,
    createRoshiModelsProvider,
    resolveRoshiInferenceBase
} from '../browser-runtime/ai/roshi-models.mjs';
import {inferRoshiLocalOnly, normalizeRoshiBaseUrl} from '../browser-runtime/ai/roshi-http.mjs';

function startFakeRoshiModelsServer(t, {
    insufficientVram = false,
    requireToken = null,
    omitEndpointProxy = false,
    mode = 'loopback'
} = {}) {
    const calls = [];
    const sseChunks = [];
    let runnerBaseUrl = '';

    function checkAuth(req, res, pathname) {
        if (pathname === '/api/v1/health') return true;
        if (!requireToken) return true;
        if (req.headers.authorization === `Bearer ${requireToken}`) return true;
        res.writeHead(401, {'content-type': 'application/json'});
        res.end(JSON.stringify({status: 'unauthorized', error: 'Invalid Bearer token.'}));
        return false;
    }

    const runnerServer = http.createServer(async function handleRunner(req, res) {
        const chunks = [];
        for await (const part of req) chunks.push(part);
        const rawBody = Buffer.concat(chunks).toString('utf8');
        const body = rawBody ? JSON.parse(rawBody) : {};
        calls.push({target: 'runner', method: req.method, url: req.url, headers: {...req.headers}, body});

        if (req.url === '/v1/chat/completions' && body.stream === true) {
            res.writeHead(200, {'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache'});
            const parts = [
                {id: 'cmpl-1', model: body.model, choices: [{index: 0, delta: {role: 'assistant', content: 'Hello '}, finish_reason: null}]},
                {id: 'cmpl-1', model: body.model, choices: [{index: 0, delta: {content: 'from Roshi'}, finish_reason: 'stop'}]}
            ];
            for (const part of parts) {
                const line = `data: ${JSON.stringify(part)}\n\n`;
                sseChunks.push(part);
                res.write(line);
            }
            res.write('data: [DONE]\n\n');
            res.end();
            return;
        }

        if (req.url === '/v1/chat/completions') {
            res.writeHead(200, {'content-type': 'application/json'});
            res.end(JSON.stringify({
                id: 'cmpl-2',
                model: body.model,
                choices: [{index: 0, message: {role: 'assistant', content: 'Direct response complete'}, finish_reason: 'stop'}]
            }));
            return;
        }

        res.writeHead(404).end();
    });

    const daemonServer = http.createServer(async function handleDaemon(req, res) {
        const parsed = new URL(req.url, 'http://127.0.0.1');
        if (!checkAuth(req, res, parsed.pathname)) return;
        const chunks = [];
        for await (const part of req) chunks.push(part);
        const rawBody = Buffer.concat(chunks).toString('utf8');
        const body = rawBody ? JSON.parse(rawBody) : {};
        calls.push({target: 'daemon', method: req.method, path: parsed.pathname, query: parsed.search, headers: {...req.headers}, body});

        if (parsed.pathname === '/api/v1/health') {
            res.writeHead(200, {'content-type': 'application/json'});
            res.end(JSON.stringify({status: 'ok', service: 'roshi-model-manager-mcp'}));
            return;
        }
        if (parsed.pathname === '/api/v1/models') {
            res.writeHead(200, {'content-type': 'application/json'});
            res.end(JSON.stringify({
                status: 'ok',
                models: [
                    {model_id: 'qwen3-8b-q4_k_m', display_name: 'Qwen3 8B Q4_K_M', modality: 'llm', task_tags: ['chat', 'reasoning']},
                    {model_id: 'kempo-judge-3b', display_name: 'KEMPO Judge 3B', modality: 'llm', task_tags: ['decision', 'eval']}
                ]
            }));
            return;
        }
        if (parsed.pathname === '/api/v1/status') {
            res.writeHead(200, {'content-type': 'application/json'});
            res.end(JSON.stringify({
                status: 'ok',
                managed_instances: [{
                    instance_id: 'inst-1',
                    model_id: 'qwen3-8b-q4_k_m',
                    status: 'running',
                    endpoint_url: runnerBaseUrl
                }]
            }));
            return;
        }
        if (parsed.pathname === '/api/v1/tasks/resolve') {
            res.writeHead(200, {'content-type': 'application/json'});
            res.end(JSON.stringify({
                task_query: parsed.searchParams.get('task'),
                availability: 'installed',
                running_managed_models: [],
                installed_candidates: [{model_id: 'qwen3-8b-q4_k_m'}]
            }));
            return;
        }
        if (parsed.pathname === '/api/v1/tasks/ensure') {
            if (insufficientVram) {
                res.writeHead(409, {'content-type': 'application/json'});
                res.end(JSON.stringify({
                    status: 'insufficient_vram',
                    error: 'Not enough free VRAM for requested task.',
                    memory_plan: {
                        fits_now: false,
                        model_id: 'qwen3-8b-q4_k_m',
                        deficit_mb: 2048,
                        collaborative_guidance: ['Release idle vision worker lease']
                    }
                }));
                return;
            }
            const instUrl = mode === 'lan-proxied' && !omitEndpointProxy
                ? {endpoint_url: runnerBaseUrl, proxy_url: `${daemonBaseUrl}/v1`}
                : {endpoint_url: runnerBaseUrl};
            res.writeHead(200, {'content-type': 'application/json'});
            res.end(JSON.stringify({
                status: 'ok',
                instance: {instance_id: 'inst-1', model_id: 'qwen3-8b-q4_k_m', ...instUrl},
                lease: {lease_id: 'lease-task-1', owner: body.owner, instance_id: 'inst-1'}
            }));
            return;
        }
        if (parsed.pathname === '/api/v1/models/start') {
            res.writeHead(200, {'content-type': 'application/json'});
            res.end(JSON.stringify({
                status: 'ok',
                instance: {instance_id: 'inst-2', model_id: body.model_id_or_name, endpoint_url: runnerBaseUrl},
                lease: {lease_id: 'lease-model-2', owner: body.owner, instance_id: 'inst-2'}
            }));
            return;
        }
        if (parsed.pathname === '/api/v1/leases') {
            res.writeHead(200, {'content-type': 'application/json'});
            res.end(JSON.stringify({status: 'ok', action: body.action, lease_id: body.lease_id ?? 'lease-manual'}));
            return;
        }
        if (parsed.pathname === '/v1/chat/completions') {
            calls.push({target: 'daemon-proxy', method: req.method, path: parsed.pathname, headers: {...req.headers}, body});
            res.writeHead(200, {'content-type': 'application/json'});
            res.end(JSON.stringify({
                id: 'proxy-cmpl',
                model: body.model,
                choices: [{index: 0, message: {role: 'assistant', content: 'LAN proxied answer'}, finish_reason: 'stop'}]
            }));
            return;
        }

        res.writeHead(404).end();
    });

    let daemonBaseUrl = '';
    return Promise.all([
        new Promise(function listenRunner(resolve) {
            runnerServer.listen(0, '127.0.0.1', function readyRunner() {
                const address = runnerServer.address();
                runnerBaseUrl = `http://127.0.0.1:${address.port}`;
                resolve();
            });
        }),
        new Promise(function listenDaemon(resolve) {
            daemonServer.listen(0, '127.0.0.1', function readyDaemon() {
                const address = daemonServer.address();
                daemonBaseUrl = `http://127.0.0.1:${address.port}`;
                resolve();
            });
        })
    ]).then(function finalizeServerFixture() {
        t.after(async function closeServers() {
            await Promise.all([
                new Promise(function closeDaemon(resolve) { daemonServer.close(resolve); }),
                new Promise(function closeRunner(resolve) { runnerServer.close(resolve); })
            ]);
        });
        return {
            get daemonUrl() { return daemonBaseUrl; },
            get runnerUrl() { return runnerBaseUrl; },
            calls,
            sseChunks
        };
    });
}

test('roshi-models local vs LAN endpoint normalization and localOnly defaults', function endpointLocality() {
    assert.equal(normalizeRoshiBaseUrl('192.168.1.50:8780'), 'https://192.168.1.50:8780');
    assert.equal(normalizeRoshiBaseUrl('https://roshi.models.local/'), 'https://roshi.models.local');
    assert.equal(inferRoshiLocalOnly('https://roshi.models.local'), true);
    assert.equal(inferRoshiLocalOnly('http://127.0.0.1:8780'), true);
    assert.equal(inferRoshiLocalOnly('https://192.168.1.50:8780'), false);
    assert.equal(inferRoshiLocalOnly('https://clinic-rig.local', false), false);

    const lanEndpoint = {
        url: 'https://192.168.1.50',
        origin: 'https://192.168.1.50',
        hostname: '192.168.1.50',
        localOnly: false,
        loopback: false,
        inferenceUrl: null,
        inferenceProxyPath: '/v1'
    };
    const resolved = resolveRoshiInferenceBase({
        endpoint: lanEndpoint,
        instance: {endpoint_url: 'http://127.0.0.1:8080'}
    });
    assert.deepEqual(resolved, {url: 'https://192.168.1.50', usesDaemonProxy: true});
});

test('roshi-models passes AIProviderRuntime registration, streams SSE, respects task ensure vs model start, and releases leases', async function roshiModelsLifecycle(t) {
    const fixture = await startFakeRoshiModelsServer(t, {requireToken: 'secret-token'});
    const provider = createRoshiModelsProvider({
        id: 'roshi-models-test',
        appId: 'precrisis-test',
        baseUrl: fixture.daemonUrl,
        token: 'secret-token',
        leaseRenewMs: 60000
    });
    const runtime = getAIProviderRuntime();
    runtime.register(provider);
    t.after(async function cleanupProvider() {
        try {
            runtime.unregister('llm', 'roshi-models-test', provider);
        } catch {}
        await provider.dispose().catch(function ignoreDispose() {});
    });

    const inspection = await provider.inspect({modelId: 'task:chat'});
    assert.equal(inspection.available, true);
    assert.equal(provider.catalog().length, 2);

    const loadResult = await provider.load({selection: {modelId: 'task:chat'}});
    assert.equal(loadResult.status.loaded, true);
    assert.equal(loadResult.status.lease.leaseId, 'lease-task-1');

    const ensureCall = fixture.calls.find(function findEnsure(call) { return call.path === '/api/v1/tasks/ensure'; });
    assert.ok(ensureCall);
    assert.equal(Object.hasOwn(ensureCall.body, 'model_id'), false);
    assert.equal(ensureCall.body.task, 'chat');
    assert.equal(ensureCall.body.owner, 'precrisis-test');

    const streamHandle = await provider.request({
        operation: 'stream',
        selection: {modelId: 'task:chat'},
        payload: {messages: [{role: 'user', content: 'Say hi'}]}
    });
    const receivedChunks = [];
    for await (const chunk of streamHandle) {
        receivedChunks.push(chunk);
    }
    const terminal = await streamHandle.result;
    assert.equal(receivedChunks.length, 2);
    assert.equal(terminal.choices[0].message.content, 'Hello from Roshi');

    // Verify LAN proxied /v1/chat/completions preserves Bearer auth and routes around loopback runner URLs.
    const lanFixture = await startFakeRoshiModelsServer(t, {requireToken: 'lan-secret', mode: 'lan-proxied'});
    const lanProvider = createRoshiModelsProvider({
        id: 'roshi-models-lan-test',
        appId: 'precrisis-tablet',
        baseUrl: lanFixture.daemonUrl,
        token: 'lan-secret',
        localOnly: false,
        preferProxy: true
    });
    await lanProvider.load({selection: {modelId: 'task:chat'}});
    const lanReply = await lanProvider.request({
        operation: 'chat',
        selection: {modelId: 'task:chat'},
        payload: {messages: [{role: 'user', content: 'Test LAN proxy'}]}
    });
    assert.equal(lanReply.choices[0].message.content, 'LAN proxied answer');
    const proxyCall = lanFixture.calls.find(function findProxy(call) { return call.target === 'daemon-proxy'; });
    assert.equal(proxyCall.headers.authorization, 'Bearer lan-secret');
    await lanProvider.dispose();

    await provider.load({selection: {modelId: 'kempo-judge-3b'}});
    const startCall = fixture.calls.find(function findStart(call) { return call.path === '/api/v1/models/start'; });
    assert.equal(startCall.body.model_id_or_name, 'kempo-judge-3b');

    const releaseCallBeforeUnload = fixture.calls.find(function findRelease(call) {
        return call.path === '/api/v1/leases' && call.body.action === 'release' && call.body.lease_id === 'lease-task-1';
    });
    assert.ok(releaseCallBeforeUnload);

    await provider.dispose();
    const releaseFinal = fixture.calls.find(function findFinalRelease(call) {
        return call.path === '/api/v1/leases' && call.body.action === 'release' && call.body.lease_id === 'lease-model-2';
    });
    assert.ok(releaseFinal);
});

test('roshi-models surfaces complete memory_plan on tight VRAM and supports LAN failover endpoints', async function roshiModelsVramAndFailover(t) {
    const busyVramServer = await startFakeRoshiModelsServer(t, {insufficientVram: true});
    const vramProvider = createRoshiModelsProvider({
        baseUrl: busyVramServer.daemonUrl,
        appId: 'boss-test'
    });
    await assert.rejects(
        function loadWithTightVram() { return vramProvider.load({selection: {modelId: 'task:decision'}}); },
        function verifyVramError(error) {
            return error.code === 'ROSHI_INSUFFICIENT_VRAM'
                && error.memoryPlan?.deficit_mb === 2048
                && Array.isArray(error.memoryPlan?.collaborative_guidance);
        }
    );
    assert.equal(vramProvider.lastMemoryPlan().deficit_mb, 2048);

    const lanServer = await startFakeRoshiModelsServer(t, {requireToken: 'lan-bearer-123'});
    const client = createRoshiModelsClient({
        endpoints: [
            {url: 'http://127.0.0.1:9', label: 'Offline Local'},
            {url: lanServer.daemonUrl, token: 'lan-bearer-123', localOnly: false, label: 'Clinic LAN Rig'}
        ]
    });
    const probe = await client.probe({timeoutMs: 1000});
    assert.equal(probe.reachable, true);
    assert.equal(probe.selected.url, lanServer.daemonUrl);
    assert.equal(probe.selected.localOnly, false);

    // Verify Bearer tokens are never exposed in serialized error messages.
    const badAuth = createRoshiModelsClient({baseUrl: lanServer.daemonUrl, token: 'wrong-secret-xyz'});
    await assert.rejects(
        function failWithBadToken() { return badAuth.status(); },
        function verifyRedaction(error) {
            return error.code === 'ROSHI_AUTH_REQUIRED' && !error.message.includes('wrong-secret-xyz');
        }
    );
});

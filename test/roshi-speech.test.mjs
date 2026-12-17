import assert from 'node:assert/strict';
import http from 'node:http';
import test from '../src/testing.mjs';
import {getAIProviderRuntime} from '../runtime/arcane/modules/AIProviderRuntime.js';
import {createRoshiSpeechClient, createRoshiSpeechProvider} from '../browser-runtime/ai/roshi-speech.mjs';

function startFakeRoshiSpeechServer(t, {requireToken = null} = {}) {
    const calls = [];
    const server = http.createServer(async function handleSpeech(req, res) {
        const parsed = new URL(req.url, 'http://127.0.0.1');
        if (parsed.pathname !== '/api/v1/health' && parsed.pathname !== '/health' && requireToken) {
            if (req.headers.authorization !== `Bearer ${requireToken}`) {
                res.writeHead(401, {'content-type': 'application/json'});
                res.end(JSON.stringify({error: 'Unauthorized'}));
                return;
            }
        }
        const chunks = [];
        for await (const part of req) chunks.push(part);
        const rawBody = Buffer.concat(chunks).toString('utf8');
        const body = rawBody ? JSON.parse(rawBody) : {};
        calls.push({method: req.method, path: parsed.pathname, headers: {...req.headers}, body});

        if (parsed.pathname === '/api/v1/health') {
            res.writeHead(200, {'content-type': 'application/json'});
            res.end(JSON.stringify({status: 'ok', service: 'roshi-speech-mcp', kokoro_warm: true}));
            return;
        }
        if (parsed.pathname === '/api/v1/status') {
            res.writeHead(200, {'content-type': 'application/json'});
            res.end(JSON.stringify({status: 'ok', kokoro_warm: true, qwen_warm: false}));
            return;
        }
        if (parsed.pathname === '/voices') {
            res.writeHead(200, {'content-type': 'application/json'});
            res.end(JSON.stringify({voices: [{id: 'af_heart', engine: 'kokoro'}]}));
            return;
        }
        if (parsed.pathname === '/api/v1/profiles') {
            res.writeHead(200, {'content-type': 'application/json'});
            res.end(JSON.stringify({status: 'ok', profiles: [{name: 'kit', display_name: 'Kit Voice'}]}));
            return;
        }
        if (parsed.pathname === '/v1/audio/speech') {
            const fakeWav = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00]);
            res.writeHead(200, {'content-type': 'audio/wav'});
            res.end(fakeWav);
            return;
        }
        if (parsed.pathname === '/speak') {
            res.writeHead(200, {'content-type': 'application/json'});
            res.end(JSON.stringify({status: 'spoken', text: body.text}));
            return;
        }
        res.writeHead(404).end();
    });

    return new Promise(function listen(resolve) {
        server.listen(0, '127.0.0.1', function ready() {
            const address = server.address();
            t.after(function closeServer() {
                return new Promise(function close(done) { server.close(done); });
            });
            resolve({url: `http://127.0.0.1:${address.port}`, calls});
        });
    });
}

test('roshi-speech passes AIProviderRuntime registration and returns playable Blob audio over local or LAN', async function roshiSpeechTts(t) {
    const fixture = await startFakeRoshiSpeechServer(t, {requireToken: 'speech-token-1'});
    const provider = createRoshiSpeechProvider({
        id: 'roshi-speech-test',
        endpoints: [
            {url: 'http://127.0.0.1:9', label: 'Offline'},
            {url: fixture.url, token: 'speech-token-1', localOnly: false, label: 'Clinic Speech'}
        ]
    });

    const runtime = getAIProviderRuntime();
    runtime.register(provider);
    t.after(async function cleanupSpeech() {
        try {
            runtime.unregister('tts', 'roshi-speech-test', provider);
        } catch {}
        await provider.dispose().catch(function ignoreDispose() {});
    });

    const inspection = await provider.inspect({modelId: 'fast'});
    assert.equal(inspection.available, true);
    assert.equal(provider.localOnly, false);

    const loadResult = await provider.load({selection: {modelId: 'quality'}});
    assert.equal(loadResult.status.loaded, true);

    const blob = await provider.request({
        role: 'tts',
        operation: 'synthesize',
        payload: {
            input: 'Breathe slowly with me for four seconds.',
            model: 'fast',
            voice: 'af_heart',
            responseFormat: 'provider-native',
            speed: 1.0
        }
    });
    assert.equal(blob instanceof Blob, true);
    assert.deepEqual(Array.from(new Uint8Array(await blob.arrayBuffer())), [0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00]);

    const synthCall = fixture.calls.find(function findSynth(call) { return call.path === '/v1/audio/speech'; });
    assert.equal(synthCall.body.model, 'fast');
    assert.equal(synthCall.body.response_format, 'wav');

    const hostSpeak = await provider.speakHost({text: 'Ready when you are.'});
    assert.equal(hostSpeak.status, 'spoken');

    await provider.dispose();
});

test('roshi-speech reports clean unavailability when offline so apps fall back cleanly', async function roshiSpeechOffline() {
    const offlineClient = createRoshiSpeechClient({baseUrl: 'http://127.0.0.1:9'});
    const probe = await offlineClient.probe({timeoutMs: 300});
    assert.equal(probe.reachable, false);

    const provider = createRoshiSpeechProvider({baseUrl: 'http://127.0.0.1:9'});
    const inspection = await provider.inspect({modelId: 'fast'});
    assert.equal(inspection.available, false);
    assert.equal(inspection.code, 'ROSHI_UNAVAILABLE');
});

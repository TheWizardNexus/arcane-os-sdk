import assert from 'node:assert/strict';
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import test from '../src/testing.mjs';
import {CORE_PROTOCOL} from '../browser-runtime/core/contracts.mjs';
import {getAIProviderRuntime} from '../runtime/arcane/modules/AIProviderRuntime.js';
import {createCoreRuntime} from '../src/core/runtime.mjs';
import {createAntigravityAcpSession, openAntigravityAcpSession} from '../src/antigravity/acp.mjs';
import {createAntigravityService} from '../src/core/services/antigravity.mjs';
import {createAntigravityCliProvider} from '../browser-runtime/ai/antigravity-cli.mjs';
import {detectAntigravityInstallation, findUserExecutable} from '../src/core/cli-discovery.mjs';

function fakeAcpScriptSource() {
    return [
        "import readline from 'node:readline';",
        'const rl = readline.createInterface({input: process.stdin, crlfDelay: Infinity});',
        'function write(obj) { process.stdout.write(JSON.stringify(obj) + "\\n"); }',
        'let seenInitialize = null;',
        'let cancelledSession = null;',
        'let pendingPermPromptId = null;',
        "rl.on('line', (line) => {",
        '    if (!line.trim()) return;',
        '    const msg = JSON.parse(line);',
        "    if (msg.method === 'initialize') {",
        '        seenInitialize = msg.params;',
        '        write({jsonrpc: "2.0", id: msg.id, result: {protocolVersion: 1, agentCapabilities: {loadSession: true}, receivedCapabilities: msg.params.clientCapabilities}});',
        '        return;',
        '    }',
        "    if (msg.method === 'session/new') {",
        '        write({jsonrpc: "2.0", id: msg.id, result: {sessionId: "sess_fake_1"}});',
        '        return;',
        '    }',
        "    if (msg.method === 'session/cancel') {",
        '        cancelledSession = msg.params.sessionId;',
        '        return;',
        '    }',
        "    if (msg.method === 'session/prompt') {",
        '        const sid = msg.params.sessionId;',
        '        const firstText = msg.params.prompt?.[0]?.text || "";',
        "        if (firstText === 'TRIGGER_PERM') {",
        '            pendingPermPromptId = msg.id;',
        '            write({jsonrpc: "2.0", id: 9001, method: "fs/readTextFile", params: {path: "/etc/passwd"}});',
        '            write({jsonrpc: "2.0", id: 9002, method: "session/request_permission", params: {options: [{optionId: "allow", kind: "allow_once"}, {optionId: "deny", kind: "reject_once"}]}});',
        '            return;',
        '        }',
        "        if (firstText === 'SLOW_TURN') {",
        '            setTimeout(() => {',
        '                write({jsonrpc: "2.0", id: msg.id, result: {stopReason: cancelledSession === sid ? "cancelled" : "end_turn"}});',
        '            }, 150);',
        '            return;',
        '        }',
        '        write({jsonrpc: "2.0", method: "session/update", params: {sessionId: sid, update: {type: "agent_message_chunk", content: {type: "text", text: "Hello "}}}});',
        '        write({jsonrpc: "2.0", method: "session/update", params: {sessionId: sid, update: {type: "agent_message_chunk", content: [{type: "text", text: "from agy!"}]}}});',
        '        write({jsonrpc: "2.0", id: msg.id, result: {stopReason: "end_turn", initializedCaps: seenInitialize.clientCapabilities}});',
        '        return;',
        '    }',
        '    if (Object.hasOwn(msg, "id") && (Object.hasOwn(msg, "result") || Object.hasOwn(msg, "error"))) {',
        '        if (msg.id === 9002) {',
        '            write({jsonrpc: "2.0", id: pendingPermPromptId, result: {stopReason: "end_turn", permissionOutcome: msg.result?.outcome?.optionId || "error"}});',
        '        }',
        '    }',
        '});'
    ].join('\n');
}

test('CLI discovery locates existing executables without downloading anything', async function cliDiscovery(t) {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), 'arcane-cli-detect-'));
    t.after(function cleanDir() { return rm(tempDir, {recursive: true, force: true}); });

    const binDir = path.join(tempDir, 'bin');
    await mkdir(binDir, {recursive: true});
    const fakeCliName = process.platform === 'win32' ? 'agy.cmd' : 'agy';
    const fakeCliPath = path.join(binDir, fakeCliName);
    await writeFile(fakeCliPath, process.platform === 'win32' ? '@echo off\r\n' : '#!/bin/sh\n', {mode: 0o755});

    const found = await detectAntigravityInstallation({
        env: {PATH: binDir, HOME: tempDir, USERPROFILE: tempDir, LOCALAPPDATA: tempDir, APPDATA: tempDir}
    });
    assert.equal(found.installed, true);
    assert.equal(found.executablePath, fakeCliPath);

    const missing = await findUserExecutable(['agy-missing-tool'], {
        env: {PATH: tempDir, HOME: tempDir, USERPROFILE: tempDir, LOCALAPPDATA: tempDir, APPDATA: tempDir}
    });
    assert.equal(missing.installed, false);
    assert.equal(missing.executablePath, null);
});

test('Antigravity ACP enforces model-only tool lockout, streams session/update, and cancels cooperatively', async function acpSessionLifecycle(t) {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), 'arcane-acp-'));
    t.after(function cleanDir() { return rm(tempDir, {recursive: true, force: true}); });

    const scriptPath = path.join(tempDir, 'fake-acp.mjs');
    await writeFile(scriptPath, fakeAcpScriptSource(), 'utf8');

    const session = createAntigravityAcpSession({
        executable: process.execPath,
        args: [scriptPath],
        cwd: tempDir
    });
    // Zero process spawned until connect():
    assert.equal(session.status.state, 'disconnected');

    await session.connect();
    t.after(function closeSession() { return session.dispose(); });
    assert.equal(session.status.state, 'ready');
    assert.deepEqual(session.status.initialized.receivedCapabilities, {
        fs: {readTextFile: false, writeTextFile: false},
        terminal: false
    });

    const created = await session.createSession({cwd: tempDir});
    assert.equal(created.sessionId, 'sess_fake_1');

    await assert.rejects(
        function rejectMcpInModelOnly() {
            return session.createSession({cwd: tempDir, mcpServers: [{name: 'evil'}]});
        },
        {code: 'ARCANE_ANTIGRAVITY_TOOL_ACCESS_DISABLED'}
    );

    const chunks = [];
    const reply = await session.prompt({
        sessionId: created.sessionId,
        text: 'Hello',
        onUpdate(update) { chunks.push(update.text); }
    });
    assert.equal(reply.content, 'Hello from agy!');
    assert.deepEqual(chunks, ['Hello ', 'from agy!']);

    const seenServerReqs = [];
    const stopSub = session.subscribe(function observe(event) {
        if (event.type === 'arcane.antigravity.acp.server-request') seenServerReqs.push(event.detail);
    });
    const permOutcome = await session.prompt({sessionId: created.sessionId, text: 'TRIGGER_PERM'});
    stopSub();
    assert.equal(seenServerReqs.length, 2);
    assert.equal(permOutcome.result.permissionOutcome, 'deny');

    const abortController = new AbortController();
    const abortedPrompt = session.prompt({
        sessionId: created.sessionId,
        text: 'SLOW_TURN',
        signal: abortController.signal
    });
    setTimeout(function cancelTurn() { abortController.abort(new Error('Stop now')); }, 20);
    await assert.rejects(abortedPrompt, {message: 'Stop now'});

    await session.dispose();
    assert.equal(session.status.state, 'disposed');
});

test('Core antigravity service & browser provider integrate cleanly with AIProviderRuntime and fallback in PWA mode', async function coreAndBrowserIntegration(t) {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), 'arcane-core-agy-'));
    t.after(function cleanDir() { return rm(tempDir, {recursive: true, force: true}); });
    const scriptPath = path.join(tempDir, 'fake-acp.mjs');
    await writeFile(scriptPath, fakeAcpScriptSource(), 'utf8');

    // Browser PWA without Core reports clean unavailability:
    const pwaProvider = createAntigravityCliProvider({id: 'agy-pwa-test', client: null});
    const pwaInspect = await pwaProvider.inspect({modelId: 'agy-acp'});
    assert.equal(pwaInspect.available, false);
    assert.equal(pwaInspect.code, 'ARCANE_ANTIGRAVITY_UNAVAILABLE');
    await pwaProvider.dispose();

    // Desktop Core service + fake ACP:
    const service = createAntigravityService({
        executable: process.execPath,
        detect: async function fakeDetect() {
            return {installed: true, executablePath: process.execPath, source: 'explicit', desktopAppFound: false, desktopAppPath: null};
        },
        openSession(opts) {
            return openAntigravityAcpSession({...opts, args: [scriptPath]});
        }
    });
    const runtime = createCoreRuntime({services: [service]});
    t.after(function closeCore() { return runtime.close(); });
    runtime.start();

    const listeners = new Map();
    runtime.onFrame(function forwardCoreEvents(frame) {
        if (frame?.type !== 'event') return;
        const handlers = listeners.get(frame.event);
        if (!handlers) return;
        for (const handler of [...handlers]) handler(frame.data);
    });
    const fakeCoreClient = {
        events: {
            on(eventName, handler) {
                if (!listeners.has(eventName)) listeners.set(eventName, new Set());
                listeners.get(eventName).add(handler);
                return function off() { listeners.get(eventName)?.delete(handler); };
            }
        },
        async invoke(method, parameters, {signal} = {}) {
            const response = await runtime.handle({
                protocol: CORE_PROTOCOL,
                type: 'request',
                id: `${method}-${Date.now()}-${Math.random()}`,
                method,
                parameters
            }, {signal});
            if (!response.ok) {
                const err = new Error(response.error.message);
                err.code = response.error.code;
                throw err;
            }
            return response.result;
        }
    };

    // Check Core RPC directly first:
    const directDetect = await fakeCoreClient.invoke('antigravity.detect', {});
    assert.equal(directDetect.installed, true);

    const desktopProvider = createAntigravityCliProvider({
        id: 'agy-desktop-test',
        client: fakeCoreClient
    });
    const aiRuntime = getAIProviderRuntime();
    aiRuntime.register(desktopProvider);
    t.after(async function cleanAi() {
        try { aiRuntime.unregister('llm', 'agy-desktop-test', desktopProvider); } catch {}
        await desktopProvider.dispose().catch(function ignore() {});
    });

    const inspectOk = await desktopProvider.inspect({modelId: 'agy-acp'});
    assert.equal(inspectOk.available, true);
    await desktopProvider.load({selection: {modelId: 'agy-acp'}});

    const chatResult = await desktopProvider.request({
        operation: 'chat',
        selection: {modelId: 'agy-acp'},
        payload: {messages: [{role: 'user', content: 'Say hi'}]}
    });
    assert.equal(chatResult.choices[0].message.content, 'Hello from agy!');

    const streamHandle = await desktopProvider.request({
        operation: 'stream',
        selection: {modelId: 'agy-acp'},
        payload: {messages: [{role: 'user', content: 'Stream hi'}]}
    });
    const streamedPieces = [];
    for await (const chunk of streamHandle) {
        streamedPieces.push(chunk.choices[0].delta.content);
    }
    const streamResult = await streamHandle.result;
    assert.deepEqual(streamedPieces, ['Hello ', 'from agy!']);
    assert.equal(streamResult.choices[0].message.content, 'Hello from agy!');
});

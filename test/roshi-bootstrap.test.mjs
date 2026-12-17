import assert from 'node:assert/strict';
import http from 'node:http';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import test from '../src/testing.mjs';
import {CORE_PROTOCOL} from '../browser-runtime/core/contracts.mjs';
import {createCoreRuntime} from '../src/core/runtime.mjs';
import {
    buildRoshiInstallPrompt,
    createRoshiBootstrapController,
    normalizeMcpSelectionList,
    validateCustomGitHubRepoUrl
} from '../browser-runtime/core/roshi-bootstrap.mjs';
import {createRoshiBootstrapService} from '../src/core/services/roshi-bootstrap.mjs';

function startFakeEnvServer(t) {
    const calls = [];
    const server = http.createServer(async function handleEnv(req, res) {
        const parsed = new URL(req.url, 'http://127.0.0.1');
        const chunks = [];
        for await (const part of req) chunks.push(part);
        const raw = Buffer.concat(chunks).toString('utf8');
        const body = raw ? JSON.parse(raw) : {};
        calls.push({method: req.method, path: parsed.pathname, body});

        if (parsed.pathname === '/api/v1/health') {
            res.writeHead(200, {'content-type': 'application/json'});
            res.end(JSON.stringify({status: 'ok', service: 'roshi-environment-mcp'}));
            return;
        }
        if (parsed.pathname === '/api/v1/marketplace') {
            res.writeHead(200, {'content-type': 'application/json'});
            res.end(JSON.stringify({
                plugins: [
                    {id: 'roshi-model-manager-mcp', installed: true, running: false, version: '0.3.0'},
                    {id: 'roshi-speech-mcp', installed: true, running: true, version: '0.2.5'}
                ]
            }));
            return;
        }
        if (parsed.pathname === '/api/v1/services/status') {
            res.writeHead(200, {'content-type': 'application/json'});
            res.end(JSON.stringify({
                services: [{id: 'roshi-speech-mcp', running: true}]
            }));
            return;
        }
        if (parsed.pathname === '/api/v1/catalog/custom') {
            res.writeHead(200, {'content-type': 'application/json'});
            res.end(JSON.stringify({status: 'ok', plugin: body}));
            return;
        }
        if (parsed.pathname.startsWith('/api/v1/plugins/') && parsed.pathname.endsWith('/install')) {
            res.writeHead(200, {'content-type': 'application/json'});
            res.end(JSON.stringify({status: 'installed', dry_run: body.dry_run}));
            return;
        }
        if (parsed.pathname.startsWith('/api/v1/plugins/') && parsed.pathname.endsWith('/start')) {
            res.writeHead(200, {'content-type': 'application/json'});
            res.end(JSON.stringify({status: 'running'}));
            return;
        }
        res.writeHead(404).end();
    });

    return new Promise(function listen(resolve) {
        server.listen(0, '127.0.0.1', function ready() {
            const addr = server.address();
            t.after(function close() {
                return new Promise(function done(resolveClose) { server.close(resolveClose); });
            });
            resolve({url: `http://127.0.0.1:${addr.port}`, calls});
        });
    });
}

test('roshi-bootstrap validates first-class Roshi MCP names and custom GitHub repository URLs', function validateMcpLists() {
    assert.deepEqual(
        validateCustomGitHubRepoUrl('https://github.com/TheWizardNexus/twin-custom-mcp.git'),
        {
            url: 'https://github.com/TheWizardNexus/twin-custom-mcp',
            owner: 'TheWizardNexus',
            repo: 'twin-custom-mcp',
            suggestedId: 'twin-custom-mcp',
            displayName: 'twin-custom-mcp'
        }
    );
    assert.throws(function rejectNonGitHub() {
        validateCustomGitHubRepoUrl('https://evil.example/owner/repo');
    }, /github\.com/);
    assert.throws(function rejectCreds() {
        validateCustomGitHubRepoUrl('https://user:pass@github.com/owner/repo');
    }, /credentials/);

    const selected = normalizeMcpSelectionList([
        'roshi-model-manager-mcp',
        'roshi-google-messages-mcp',
        'https://github.com/RIAEvangelist/custom-clinical-mcp'
    ]);
    assert.equal(selected.length, 3);
    assert.equal(selected[2].kind, 'github');
    assert.equal(selected[2].id, 'custom-clinical-mcp');

    const prompt = buildRoshiInstallPrompt({
        selectedMcps: selected,
        lanAccess: true,
        appName: 'PreCrisis'
    });
    assert.match(prompt, /roshi-environment-mcp/);
    assert.match(prompt, /roshi-google-messages-mcp/);
    assert.match(prompt, /https:\/\/github\.com\/RIAEvangelist\/custom-clinical-mcp/);
    assert.match(prompt, /roshi\.certs\.local/);
});

test('roshi-bootstrap adapts cleanly between Browser PWA mode and Native Desktop Direct Core Installer with live progress', async function bootstrapCrossHostAndStreaming(t) {
    const fakeEnv = await startFakeEnvServer(t);

    // 1. Browser PWA mode: Core absent -> cannot run Core installer or CLIs, generates prompt & probes HTTP.
    const pwaController = createRoshiBootstrapController({
        appName: 'BOSS',
        client: null,
        envUrl: fakeEnv.url,
        modelsUrl: 'http://127.0.0.1:9',
        speechUrl: fakeEnv.url,
        selectedMcps: ['roshi-model-manager-mcp', 'https://github.com/TheWizardNexus/boss-extra-mcp']
    });
    assert.equal(pwaController.getState().capabilities.pwa, true);
    assert.equal(pwaController.getState().capabilities.canRunCoreInstaller, false);
    await assert.rejects(function blockPwaDirectInstall() {
        return pwaController.runDirectInstall({confirmed: true});
    }, /Native Desktop Core/);

    const pwaProbe = await pwaController.probeAll({timeoutMs: 1000});
    assert.equal(pwaProbe.probes.env.reachable, true);
    assert.equal(pwaProbe.firstClassCatalog[0].installed, true);
    pwaController.dispose();

    // 2. Native Desktop mode with Core service: explicit consent required & live streamed progress + custom GitHub repo registration.
    const service = createRoshiBootstrapService({
        detectClis: async function fakeClis() {
            return [
                {id: 'agy', label: 'Google Antigravity CLI', installed: false, executablePath: null, desktopAppFound: true},
                {id: 'codex', label: 'OpenAI Codex CLI', installed: true, executablePath: '/usr/local/bin/codex'}
            ];
        },
        runProcess: async function fakeRunProcess(command, args, opts) {
            opts?.onOutput?.({stream: 'stdout', chunk: `Running ${command}\nStep 1 complete\n`});
            return {code: 0, stdout: 'Done', stderr: ''};
        }
    });
    const runtime = createCoreRuntime({services: [service]});
    t.after(function closeRuntime() { return runtime.close(); });
    runtime.start();

    const listeners = new Map();
    runtime.onFrame(function relayEvents(frame) {
        if (frame?.type !== 'event') return;
        const handlers = listeners.get(frame.event);
        if (!handlers) return;
        for (const handler of [...handlers]) handler(frame.data);
    });

    const desktopCoreClient = {
        events: {
            on(name, handler) {
                if (!listeners.has(name)) listeners.set(name, new Set());
                listeners.get(name).add(handler);
                return function off() { listeners.get(name)?.delete(handler); };
            }
        },
        runtimeSnapshot() {
            return {connected: true, transport: 'webview2', native: true, managedLocalAI: false};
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

    const desktopController = createRoshiBootstrapController({
        appName: 'PreCrisis',
        client: desktopCoreClient,
        envUrl: fakeEnv.url,
        modelsUrl: 'http://127.0.0.1:9',
        speechUrl: 'http://127.0.0.1:9',
        selectedMcps: ['roshi-speech-mcp']
    });
    desktopController.addGitHubRepo('https://github.com/TheWizardNexus/precrisis-helper-mcp');

    await assert.rejects(function requireConsent() {
        return desktopController.runDirectInstall({confirmed: false});
    }, /confirmed: true/);

    const desktopProbe = await desktopController.probeAll({timeoutMs: 1000});
    assert.equal(desktopProbe.capabilities.canRunCoreInstaller, true);
    assert.equal(desktopProbe.step, 1);

    const progressUpdates = [];
    const installResult = await desktopController.runDirectInstall({
        confirmed: true,
        onProgress(progress) { progressUpdates.push({...progress}); }
    });
    assert.equal(installResult.status, 'ok');
    assert.equal(installResult.plugins.length, 2);
    assert.ok(progressUpdates.some(function sawPluginStep(entry) { return entry.phase === 'installing-plugins'; }));

    const customRegCall = fakeEnv.calls.find(function findCustom(call) { return call.path === '/api/v1/catalog/custom'; });
    assert.equal(customRegCall.body.id, 'precrisis-helper-mcp');
    assert.equal(customRegCall.body.repository, 'https://github.com/TheWizardNexus/precrisis-helper-mcp');
    desktopController.dispose();
});

test('roshi-setup component exposes clean public controls, LAN fields, and parses safely without innerHTML', async function roshiSetupComponent() {
    const htmlPath = path.resolve('runtime/arcane/components/roshi-setup.html');
    const source = await readFile(htmlPath, 'utf8');
    const scriptMatch = source.match(/<script type="module">([\s\S]*?)<\/script>/u);
    assert.ok(scriptMatch, 'roshi-setup.html must contain an ESM script block.');
    assert.equal(/\binnerHTML\b/u.test(scriptMatch[1]), false, 'roshi-setup.html must avoid unsafe innerHTML writes.');
    assert.doesNotThrow(function parseComponentScript() {
        const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
        new AsyncFunction(scriptMatch[1]);
    });
    for (const token of ['arcane-os/core/roshi-bootstrap', 'roshi-setup-ready', 'roshi-setup-state', 'roshi-setup-complete', 'roshi-setup-error', 'host.configure', 'host.refresh', 'host.destroy']) {
        assert.ok(source.includes(token), `Missing expected component token: ${token}`);
    }
});

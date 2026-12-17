import assert from 'node:assert/strict';
import http from 'node:http';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from '../src/testing.mjs';
import {CORE_PROTOCOL} from '../browser-runtime/core/contracts.mjs';
import {createCoreRuntime} from '../src/core/runtime.mjs';
import {buildActionConfirmationSummary, createRoshiActionClient} from '../browser-runtime/core/roshi-actions.mjs';
import {createRoshiActionsService} from '../src/core/services/roshi-actions.mjs';
import {coreEntrySource} from '../src/native/portable-layout.mjs';

function fakeMcpActionServerSource() {
    return [
        "import readline from 'node:readline';",
        'const rl = readline.createInterface({input: process.stdin, crlfDelay: Infinity});',
        'function write(obj) { process.stdout.write(JSON.stringify(obj) + "\\n"); }',
        "rl.on('line', (line) => {",
        '    if (!line.trim()) return;',
        '    const msg = JSON.parse(line);',
        "    if (msg.method === 'initialize') {",
        '        write({jsonrpc: "2.0", id: msg.id, result: {protocolVersion: "2024-11-05", capabilities: {}}});',
        '        return;',
        '    }',
        "    if (msg.method === 'tools/call') {",
        '        const args = msg.params?.arguments || {};',
        "        if (args.recipient === 'blocked-contact') {",
        '            write({jsonrpc: "2.0", id: msg.id, result: {isError: true, content: [{type: "text", text: "PolicyLockedError: blocked by ignore list"}]}});',
        '            return;',
        '        }',
        '        write({',
        '            jsonrpc: "2.0",',
        '            id: msg.id,',
        '            result: {',
        '                structuredContent: {',
        '                    dry_run: args.dry_run === true,',
        '                    status: args.dry_run ? "preview" : "sent",',
        '                    recipient: args.recipient,',
        '                    body: args.body,',
        '                    account: args.account || "user-default"',
        '                }',
        '            }',
        '        });',
        '    }',
        '});'
    ].join('\n');
}

function startFakeHttpServers(t) {
    const actionCalls = [];
    const envServer = http.createServer(function handleEnv(req, res) {
        if (req.url === '/api/v1/health') {
            res.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify({status: 'ok'}));
            return;
        }
        if (req.url?.startsWith('/api/v1/marketplace')) {
            res.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify({
                plugins: [
                    {id: 'roshi-google-messages-mcp', display_name: "Roshi's Google Messages MCP", installed: true, running: true, local_hostname: 'roshi.messages.local'},
                    {id: 'custom-clinical-mcp', display_name: 'Custom Clinical MCP', repository: 'https://github.com/TheWizardNexus/custom-clinical-mcp', installed: true, running: false}
                ]
            }));
            return;
        }
        if (req.url === '/api/v1/services/status') {
            res.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify({
                services: [{id: 'roshi-google-messages-mcp', installed: true, running: true}]
            }));
            return;
        }
        res.writeHead(404).end();
    });

    const msgServer = http.createServer(async function handleMsg(req, res) {
        if (req.headers.authorization !== 'Bearer action-token') {
            res.writeHead(401, {'content-type': 'application/json'}).end(JSON.stringify({status: 'needs_auth', error: 'Needs interactive browser sign-in'}));
            return;
        }
        const chunks = [];
        for await (const part of req) chunks.push(part);
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        actionCalls.push(body);
        if (body.recipient === 'locked@example.com') {
            res.writeHead(403, {'content-type': 'application/json'}).end(JSON.stringify({error: 'PolicyLockedError: recipient ignored by privacy policy'}));
            return;
        }
        res.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify({
            dry_run: body.dry_run === true,
            status: body.dry_run ? 'preview' : 'sent',
            recipient: body.recipient,
            body: body.body
        }));
    });

    let envUrl = '';
    let msgUrl = '';
    return Promise.all([
        new Promise(function listenEnv(resolve) {
            envServer.listen(0, '127.0.0.1', function readyEnv() {
                envUrl = `http://127.0.0.1:${envServer.address().port}`;
                resolve();
            });
        }),
        new Promise(function listenMsg(resolve) {
            msgServer.listen(0, '127.0.0.1', function readyMsg() {
                msgUrl = `http://127.0.0.1:${msgServer.address().port}`;
                resolve();
            });
        })
    ]).then(function finalize() {
        t.after(async function closeServers() {
            await Promise.all([
                new Promise(function closeEnv(resolve) { envServer.close(resolve); }),
                new Promise(function closeMsg(resolve) { msgServer.close(resolve); })
            ]);
        });
        return {
            get envUrl() { return envUrl; },
            get msgUrl() { return msgUrl; },
            actionCalls
        };
    });
}

test('roshi-actions enforces dry-run preview before confirmed stdio or LAN HTTP send and respects privacy locks', async function roshiActionsSafety(t) {
    const fixture = await startFakeHttpServers(t);
    const tempDir = await mkdtemp(path.join(os.tmpdir(), 'arcane-actions-'));
    t.after(function cleanTemp() { return rm(tempDir, {recursive: true, force: true}); });
    const mcpScript = path.join(tempDir, 'fake-mcp.mjs');
    await writeFile(mcpScript, fakeMcpActionServerSource(), 'utf8');

    // 1. Native Desktop Core mode with ephemeral stdio MCP tool call + preview/confirm gates:
    const service = createRoshiActionsService();
    const runtime = createCoreRuntime({services: [service]});
    t.after(function closeCore() { return runtime.close(); });
    runtime.start();

    const coreClient = {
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

    const actionClient = createRoshiActionClient({client: coreClient, envUrl: fixture.envUrl});
    const caps = await actionClient.discoverCapabilities({
        selectedMcps: ['roshi-google-messages-mcp', 'https://github.com/TheWizardNexus/custom-clinical-mcp']
    });
    assert.equal(caps.envReachable, true);
    assert.equal(caps.targets.length, 2);
    assert.equal(caps.targets[0].running, true);
    assert.equal(caps.targets[1].repository, 'https://github.com/TheWizardNexus/custom-clinical-mcp');

    const stdioSpec = {command: process.execPath, args: [mcpScript]};

    // PolicyLockedError surfaces honestly and produces no previewId:
    await assert.rejects(
        function blockedPreview() {
            return actionClient.previewAction({
                mcpId: 'roshi-google-messages-mcp',
                toolName: 'send_message',
                stdio: stdioSpec,
                arguments: {recipient: 'blocked-contact', body: 'Hello'}
            });
        },
        {code: 'ROSHI_POLICY_LOCKED'}
    );

    // Caller passing dry_run: false into previewAction still forces dry_run: true:
    const preview = await actionClient.previewAction({
        mcpId: 'roshi-google-messages-mcp',
        toolName: 'send_message',
        stdio: stdioSpec,
        arguments: {recipient: '+15551234567', body: 'Safety plan PDF ready', dry_run: false}
    });
    assert.equal(preview.dryRun, true);
    assert.equal(preview.result.dry_run, true);
    assert.match(buildActionConfirmationSummary(preview), /Safety plan PDF ready/);

    // Cannot confirm without confirmed: true, or with tampered payload, or reuse consumed previewId:
    await assert.rejects(
        function unconfirmed() {
            return actionClient.confirmAction({previewId: preview.previewId, confirmed: false});
        },
        {code: 'ROSHI_CONFIRMATION_REQUIRED'}
    );
    await assert.rejects(
        function tamperedPayload() {
            return actionClient.confirmAction({
                previewId: preview.previewId,
                confirmed: true,
                arguments: {recipient: '+15559999999', body: 'Modified target'}
            });
        },
        {code: 'ROSHI_PREVIEW_MISMATCH'}
    );

    const confirmed = await actionClient.confirmAction({previewId: preview.previewId, confirmed: true});
    assert.equal(confirmed.dryRun, false);
    assert.equal(confirmed.status, 'executed');
    assert.equal(confirmed.result.status, 'sent');

    await assert.rejects(
        function replayConsumedPreview() {
            return actionClient.confirmAction({previewId: preview.previewId, confirmed: true});
        },
        {code: 'ROSHI_PREVIEW_REQUIRED'}
    );
    actionClient.dispose();

    // 2. Browser PWA / LAN HTTP mode without Core:
    const pwaClient = createRoshiActionClient({client: null, envUrl: fixture.envUrl});
    const httpPreview = await pwaClient.previewAction({
        mcpId: 'roshi-google-messages-mcp',
        endpointUrl: fixture.msgUrl,
        path: '/api/v1/actions/execute',
        token: 'action-token',
        arguments: {recipient: 'care@example.com', body: 'Appointment reminder'}
    });
    assert.equal(httpPreview.result.dry_run, true);
    const httpSent = await pwaClient.confirmAction({previewId: httpPreview.previewId, confirmed: true});
    assert.equal(httpSent.result.status, 'sent');
    assert.equal(fixture.actionCalls[0].dry_run, true);
    assert.equal(fixture.actionCalls[1].dry_run, false);
    pwaClient.dispose();
});

test('portable-layout auto-registers lazy antigravity, roshi-bootstrap, and roshi-actions Core services without overriding app services', function autoRegistration() {
    const app = {id: 'precrisis', name: 'PreCrisis', version: '1.0.0'};
    const generated = coreEntrySource(app, '1.0.0', []);
    assert.ok(generated.includes("arcane-os/core/antigravity"));
    assert.ok(generated.includes("arcane-os/core/roshi-bootstrap-service"));
    assert.ok(generated.includes("arcane-os/core/roshi-actions-service"));
    assert.ok(generated.includes("if (!registeredNames.has('antigravity-cli') && !registeredMethods.has('antigravity.detect'))"));
    assert.ok(generated.includes("if (!registeredNames.has('roshi-bootstrap') && !registeredMethods.has('roshi.bootstrap.probe'))"));
    assert.ok(generated.includes("if (!registeredNames.has('roshi-actions') && !registeredMethods.has('roshi.actions.discover'))"));
});

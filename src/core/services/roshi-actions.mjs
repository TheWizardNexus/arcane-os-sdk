import {randomUUID} from 'node:crypto';
import path from 'node:path';
import Is from 'strong-type';
import {CoreError} from '../../../browser-runtime/core/contracts.mjs';
import {normalizeMcpSelectionList, ROSHI_ENV_DEFAULT_URL} from '../../../browser-runtime/core/roshi-bootstrap.mjs';
import {createArcaneEventSource} from '../../event-manager.mjs';
import {runProcess} from '../../process.mjs';
import {resolveProcessInvocation} from '../cli-discovery.mjs';
import {roshiNodeRequestJson} from './roshi-node-http.mjs';

const is = new Is(false);

function deepEqualValues(left, right, seen = new WeakMap()) {
    if (Object.is(left, right)) return true;
    if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object') {
        return false;
    }
    if (is.array(left) !== is.array(right)) return false;
    const prev = seen.get(left);
    if (prev === right) return true;
    seen.set(left, right);

    if (is.array(left)) {
        if (left.length !== right.length) return false;
        for (let i = 0; i < left.length; i += 1) {
            if (!deepEqualValues(left[i], right[i], seen)) return false;
        }
        return true;
    }

    const leftKeys = Object.keys(left);
    const rightKeys = Object.keys(right);
    if (leftKeys.length !== rightKeys.length) return false;
    for (const key of leftKeys) {
        if (!Object.hasOwn(right, key)) return false;
        if (!deepEqualValues(left[key], right[key], seen)) return false;
    }
    return true;
}

function classifyRoshiPolicyOrAuthFailure(payload, statusCode = 0) {
    if (statusCode === 401 || statusCode === 403) {
        const text = `${payload?.error || ''} ${payload?.message || ''}`.toLowerCase();
        if (text.includes('policylocked') || text.includes('policy') || text.includes('ignore list')) {
            return {
                code: 'ROSHI_POLICY_LOCKED',
                message: payload?.error || payload?.message || 'Blocked by local Roshi MCP privacy policy.'
            };
        }
        return {
            code: 'ROSHI_AUTH_REQUIRED',
            message: payload?.error || payload?.message || `Roshi MCP requires authentication (HTTP ${statusCode}).`
        };
    }

    const status = String(payload?.status || '').toLowerCase();
    const errorCode = String(payload?.code || payload?.error_type || '').toLowerCase();
    const errorText = String(payload?.error || payload?.message || '');
    const lowerText = errorText.toLowerCase();

    if (errorCode.includes('policylocked') || errorCode.includes('permission') || lowerText.includes('policylockederror') || lowerText.includes('privacy policy') || lowerText.includes('ignore list')) {
        return {
            code: 'ROSHI_POLICY_LOCKED',
            message: errorText || 'Action blocked by local Roshi privacy or ignore policy.'
        };
    }
    if (status === 'needs_auth' || status === 'unauthorized' || errorCode.includes('auth') || lowerText.includes('not authenticated') || lowerText.includes('needs_auth')) {
        return {
            code: 'ROSHI_AUTH_REQUIRED',
            message: errorText || 'Target Roshi MCP account needs interactive sign-in before sending.'
        };
    }
    return null;
}

function extractActionSummary({mcpId, toolName, args, result}) {
    const data = is.object(result) ? result : {};
    return {
        mcpId,
        toolName: toolName || null,
        recipient: data.recipient ?? data.to ?? args?.recipient ?? args?.to ?? args?.space ?? null,
        account: data.account ?? args?.account ?? null,
        subject: data.subject ?? args?.subject ?? null,
        body: data.body ?? data.text ?? args?.body ?? args?.text ?? null,
        attachments: is.array(data.attachments) ? [...data.attachments] : (is.array(args?.attachments) ? [...args.attachments] : []),
        policyState: data.policy_state ?? null
    };
}

async function invokeEphemeralStdioMcpTool({command, args = [], cwd, env, toolName, toolArguments, signal, runProcessFn = runProcess}) {
    const invocation = resolveProcessInvocation(command, args, {env});
    const controller = new AbortController();
    function onAbort() {
        controller.abort(signal.reason);
    }
    signal?.addEventListener('abort', onAbort, {once: true});
    if (signal?.aborted) onAbort();

    const queued = [];
    let wakeReader = null;
    let stdinClosed = false;
    const input = {
        [Symbol.asyncIterator]() { return this; },
        next() {
            if (queued.length) return Promise.resolve({value: queued.shift(), done: false});
            if (stdinClosed) return Promise.resolve({done: true});
            return new Promise(function wait(resolve) { wakeReader = resolve; });
        },
        close() {
            stdinClosed = true;
            queued.length = 0;
            if (wakeReader) {
                wakeReader({done: true});
                wakeReader = null;
            }
        }
    };
    function sendLine(msg) {
        if (stdinClosed) return;
        const line = `${JSON.stringify(msg)}\n`;
        if (wakeReader) {
            const resolve = wakeReader;
            wakeReader = null;
            resolve({value: line, done: false});
        } else {
            queued.push(line);
        }
    }

    let buffer = '';
    const pending = new Map();
    const procPromise = runProcessFn(invocation.command, invocation.args, {
        cwd: cwd || process.cwd(),
        env,
        signal: controller.signal,
        input,
        captureOutput: false,
        emitOutputEvents: false,
        onOutput(record) {
            if (record.stream !== 'stdout') return;
            buffer += record.chunk;
            const lines = buffer.split(/\r?\n/);
            buffer = lines.pop() ?? '';
            for (const line of lines) {
                const trimmed = line.trim();
                if (!trimmed) continue;
                let parsed;
                try { parsed = JSON.parse(trimmed); } catch { continue; }
                if (Object.hasOwn(parsed, 'id') && pending.has(parsed.id)) {
                    const entry = pending.get(parsed.id);
                    pending.delete(parsed.id);
                    if (parsed.error) {
                        const err = new CoreError({
                            code: parsed.error.code === -32003 ? 'ROSHI_POLICY_LOCKED' : 'ROSHI_MCP_ERROR',
                            message: parsed.error.message || 'MCP stdio tool call failed.'
                        });
                        err.data = parsed.error.data;
                        entry.reject(err);
                    } else {
                        entry.resolve(parsed.result);
                    }
                }
            }
        }
    }).catch(function failPending(err) {
        for (const entry of pending.values()) entry.reject(err);
        pending.clear();
        throw err;
    });

    function rpc(id, method, params) {
        return new Promise(function awaitRpc(resolve, reject) {
            pending.set(id, {resolve, reject});
            sendLine({jsonrpc: '2.0', id, method, params});
        });
    }

    try {
        await rpc(1, 'initialize', {
            protocolVersion: '2024-11-05',
            capabilities: {},
            clientInfo: {name: 'arcane-os-roshi-actions', version: '1.0.0'}
        });
        sendLine({jsonrpc: '2.0', method: 'notifications/initialized'});
        const toolResult = await rpc(2, 'tools/call', {
            name: toolName,
            arguments: toolArguments
        });
        input.close();
        await procPromise.catch(function ignorePostExit() {});

        if (toolResult?.isError === true) {
            const messageText = is.array(toolResult.content)
                ? toolResult.content.map(function readPart(part) { return part?.text || ''; }).join('\n')
                : 'MCP tool returned an error.';
            throw new CoreError({
                code: messageText.toLowerCase().includes('policy') || messageText.toLowerCase().includes('permission')
                    ? 'ROSHI_POLICY_LOCKED'
                    : 'ROSHI_MCP_ERROR',
                message: messageText
            });
        }
        if (is.object(toolResult?.structuredContent)) {
            return toolResult.structuredContent;
        }
        if (is.array(toolResult?.content) && is.string(toolResult.content[0]?.text)) {
            try {
                return JSON.parse(toolResult.content[0].text);
            } catch {
                return {text: toolResult.content[0].text};
            }
        }
        return toolResult;
    } finally {
        signal?.removeEventListener('abort', onAbort);
        input.close();
        controller.abort();
    }
}

/**
 * Generic, permission-gated Native Desktop Core bridge for Roshi & custom MCP actions
 * (messaging, voice notes, external actions) with mandatory `dry_run: true` preview before
 * explicit `confirmed: true` execution.
 */
export function createRoshiActionsService(configuration = {}, serviceContext = {}) {
    const name = configuration?.name ?? 'roshi-actions';
    const requestJsonFn = configuration?.requestJson ?? roshiNodeRequestJson;
    const invokeActionFn = configuration?.invokeAction;
    const runProcessFn = configuration?.runProcess ?? runProcess;

    const events = createArcaneEventSource({}, {
        source: 'core-roshi-actions',
        eventTypes: ['roshi.actions.state']
    });

    const pendingPreviews = new Map();
    let closing = false;

    async function discover(parameters = {}, request = {}) {
        if (closing) throw new CoreError({code: 'CORE_CLOSING', message: 'Roshi actions service is closing.'});
        const signal = request?.signal;
        signal?.throwIfAborted?.();

        const envUrl = is.string(parameters?.envUrl) && parameters.envUrl.trim()
            ? parameters.envUrl.trim().replace(/\/+$/, '')
            : ROSHI_ENV_DEFAULT_URL;
        const token = parameters?.token;
        const caCertPath = parameters?.caCertPath ?? configuration?.caCertPath;
        const filterSelection = is.array(parameters?.selectedMcps)
            ? normalizeMcpSelectionList(parameters.selectedMcps)
            : null;

        let marketplace = [];
        let servicesStatus = [];
        let envReachable = false;

        try {
            const [mkt, svc] = await Promise.all([
                requestJsonFn(`${envUrl}/api/v1/marketplace?probe_daemons=1`, {caCertPath, token, signal, timeoutMs: 3000}).catch(function ignore() { return null; }),
                requestJsonFn(`${envUrl}/api/v1/services/status`, {caCertPath, token, signal, timeoutMs: 3000}).catch(function ignore() { return null; })
            ]);
            if (mkt?.ok || svc?.ok) envReachable = true;
            if (is.array(mkt?.data?.plugins)) marketplace = mkt.data.plugins;
            if (is.array(svc?.data?.services)) servicesStatus = svc.data.services;
        } catch (error) {
            if (signal?.aborted) throw error;
        }

        const svcById = new Map(servicesStatus.map(function mapSvc(svc) { return [svc.id, svc]; }));
        const mktById = new Map(marketplace.map(function mapMkt(plugin) { return [plugin.id, plugin]; }));
        const candidateIds = filterSelection
            ? filterSelection.map(function idOf(entry) { return entry.id; })
            : [...new Set([...mktById.keys(), ...svcById.keys()])];

        const targets = candidateIds.map(function buildTarget(id) {
            const mkt = mktById.get(id) ?? {};
            const svc = svcById.get(id) ?? {};
            const selectedEntry = filterSelection?.find(function match(item) { return item.id === id; });
            return {
                id,
                displayName: mkt.display_name ?? selectedEntry?.displayName ?? id,
                category: mkt.category ?? (selectedEntry?.kind === 'github' ? 'Custom' : 'MCP'),
                repository: mkt.repository ?? selectedEntry?.repository ?? '',
                installed: mkt.installed === true || svc.installed === true,
                running: mkt.running === true || svc.running === true || mkt.daemon_healthy === true,
                daemonUrl: mkt.local_hostname ? `https://${mkt.local_hostname}` : (svc.url ?? null),
                stdio: mkt.stdio ?? svc.stdio ?? null
            };
        });

        return {
            envUrl,
            envReachable,
            targets
        };
    }

    async function dispatchTargetAction({
        mcpId,
        toolName,
        endpointUrl,
        actionPath,
        method = 'POST',
        stdio,
        payload,
        token,
        caCertPath,
        signal
    }) {
        if (is.function(invokeActionFn)) {
            return await invokeActionFn({mcpId, toolName, endpointUrl, path: actionPath, method, stdio, arguments: payload, signal});
        }
        if (is.string(endpointUrl) && endpointUrl.trim()) {
            const cleanBase = endpointUrl.trim().replace(/\/+$/, '');
            const cleanPath = is.string(actionPath) && actionPath.trim()
                ? (actionPath.startsWith('/') ? actionPath : `/${actionPath}`)
                : '/api/v1/actions/execute';
            const resp = await requestJsonFn(`${cleanBase}${cleanPath}`, {
                method,
                body: payload,
                token,
                caCertPath,
                signal,
                timeoutMs: 30000
            });
            const gate = classifyRoshiPolicyOrAuthFailure(resp.data, resp.status);
            if (gate) throw new CoreError(gate);
            if (!resp.ok) {
                throw new CoreError({
                    code: 'ROSHI_ACTION_HTTP_ERROR',
                    message: resp.data?.error || resp.data?.message || `Action endpoint returned HTTP ${resp.status}.`
                });
            }
            return resp.data;
        }
        if (stdio && is.string(stdio.command) && stdio.command.trim() && is.string(toolName) && toolName.trim()) {
            const result = await invokeEphemeralStdioMcpTool({
                command: stdio.command.trim(),
                args: is.array(stdio.args) ? stdio.args : [],
                cwd: stdio.cwd,
                env: stdio.env,
                toolName: toolName.trim(),
                toolArguments: payload,
                signal,
                runProcessFn
            });
            const gate = classifyRoshiPolicyOrAuthFailure(result);
            if (gate) throw new CoreError(gate);
            return result;
        }
        throw new CoreError({
            code: 'ROSHI_ACTION_TRANSPORT_UNAVAILABLE',
            message: `No HTTP action endpoint or stdio tool launcher was supplied for "${mcpId}".`
        });
    }

    async function preview(parameters = {}, request = {}) {
        if (closing) throw new CoreError({code: 'CORE_CLOSING', message: 'Roshi actions service is closing.'});
        const signal = request?.signal;
        signal?.throwIfAborted?.();

        const mcpId = String(parameters?.mcpId || '').trim();
        if (!mcpId) {
            throw new TypeError('preview() requires a nonempty mcpId.');
        }
        const toolName = is.string(parameters?.toolName) ? parameters.toolName.trim() : '';
        const endpointUrl = is.string(parameters?.endpointUrl) ? parameters.endpointUrl.trim() : '';
        const actionPath = is.string(parameters?.path) ? parameters.path.trim() : '';
        const args = parameters?.arguments && is.object(parameters.arguments) && !is.array(parameters.arguments)
            ? {...parameters.arguments}
            : {};
        // Mandatory preview guardrail: force dry_run: true regardless of caller input.
        const dryRunPayload = {...args, dry_run: true};

        const previewResult = await dispatchTargetAction({
            mcpId,
            toolName,
            endpointUrl,
            actionPath,
            method: parameters?.method,
            stdio: parameters?.stdio,
            payload: dryRunPayload,
            token: parameters?.token,
            caCertPath: parameters?.caCertPath ?? configuration?.caCertPath,
            signal
        });

        const gate = classifyRoshiPolicyOrAuthFailure(previewResult);
        if (gate) {
            throw new CoreError(gate);
        }

        const previewId = randomUUID();
        pendingPreviews.set(previewId, {
            mcpId,
            toolName,
            endpointUrl,
            actionPath,
            method: parameters?.method ?? 'POST',
            stdio: parameters?.stdio ?? null,
            arguments: args
        });

        return {
            previewId,
            dryRun: true,
            summary: extractActionSummary({mcpId, toolName, args, result: previewResult}),
            result: previewResult
        };
    }

    async function confirm(parameters = {}, request = {}) {
        if (closing) throw new CoreError({code: 'CORE_CLOSING', message: 'Roshi actions service is closing.'});
        const signal = request?.signal;
        signal?.throwIfAborted?.();

        if (parameters?.confirmed !== true) {
            throw new CoreError({
                code: 'ROSHI_CONFIRMATION_REQUIRED',
                message: 'Executing an outbound Roshi MCP action requires explicit confirmed: true consent after inspecting a dry-run preview.'
            });
        }
        const previewId = is.string(parameters?.previewId) ? parameters.previewId.trim() : '';
        const stored = previewId ? pendingPreviews.get(previewId) : null;
        if (!stored) {
            throw new CoreError({
                code: 'ROSHI_PREVIEW_REQUIRED',
                message: 'An active unconsumed dry-run previewId is required before confirming outbound execution.'
            });
        }

        const requestedArgs = parameters?.arguments && is.object(parameters.arguments) && !is.array(parameters.arguments)
            ? parameters.arguments
            : stored.arguments;
        if (
            (is.string(parameters?.mcpId) && parameters.mcpId.trim() !== stored.mcpId)
            || (is.string(parameters?.toolName) && parameters.toolName.trim() !== stored.toolName)
            || !deepEqualValues(requestedArgs, stored.arguments)
        ) {
            throw new CoreError({
                code: 'ROSHI_PREVIEW_MISMATCH',
                message: 'Confirmed action payload differed from the inspected dry-run preview. Re-run preview() first.'
            });
        }

        // Consume single-use preview token immediately to prevent duplicate sends.
        pendingPreviews.delete(previewId);

        const executePayload = {...stored.arguments, dry_run: false};
        const execResult = await dispatchTargetAction({
            mcpId: stored.mcpId,
            toolName: stored.toolName,
            endpointUrl: stored.endpointUrl,
            actionPath: stored.actionPath,
            method: stored.method,
            stdio: stored.stdio,
            payload: executePayload,
            token: parameters?.token,
            caCertPath: parameters?.caCertPath ?? configuration?.caCertPath,
            signal
        });

        return {
            dryRun: false,
            status: 'executed',
            summary: extractActionSummary({mcpId: stored.mcpId, toolName: stored.toolName, args: stored.arguments, result: execResult}),
            result: execResult
        };
    }

    function dispose() {
        closing = true;
        pendingPreviews.clear();
        events.dispose();
    }

    return {
        name,
        discover,
        preview,
        confirm,
        drain: dispose,
        dispose,
        methods: {
            'roshi.actions.discover': discover,
            'roshi.actions.preview': preview,
            'roshi.actions.confirm': confirm
        }
    };
}

export default createRoshiActionsService;

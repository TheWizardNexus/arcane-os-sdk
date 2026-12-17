import path from 'node:path';
import Is from 'strong-type';
import {ArcaneError, ERROR_CODES} from '../errors.mjs';
import {createArcaneEventSource} from '../event-manager.mjs';
import {runProcess} from '../process.mjs';
import {detectAntigravityInstallation, resolveProcessInvocation} from '../core/cli-discovery.mjs';

const is = new Is(false);

const eventTypes = {
    status: 'arcane.antigravity.acp.status',
    message: 'arcane.antigravity.acp.message',
    notification: 'arcane.antigravity.acp.notification',
    update: 'arcane.antigravity.acp.update',
    stderr: 'arcane.antigravity.acp.stderr',
    process: 'arcane.antigravity.acp.process',
    error: 'arcane.antigravity.acp.error',
    serverRequest: 'arcane.antigravity.acp.server-request'
};

export const detectAntigravityCli = detectAntigravityInstallation;

function acpError(kind, message, details, cause) {
    return new ArcaneError(
        `ARCANE_ANTIGRAVITY_${kind}`,
        message,
        {details, cause}
    );
}

function createInputQueue() {
    const queued = [];
    let next = null;
    let closed = false;
    return {
        [Symbol.asyncIterator]: function iterate() {
            return this;
        },
        next: function read() {
            if (queued.length) {
                return Promise.resolve({value: queued.shift(), done: false});
            }
            if (closed) {
                return Promise.resolve({done: true});
            }
            return new Promise(function awaitInput(resolve) {
                next = resolve;
            });
        },
        return: function returnInput() {
            this.close();
            return Promise.resolve({done: true});
        },
        send: function sendInput(value) {
            if (closed) {
                throw acpError('CONNECTION_CLOSED', 'Antigravity ACP stdin is closed.');
            }
            if (next) {
                const resolve = next;
                next = null;
                resolve({value, done: false});
            } else {
                queued.push(value);
            }
        },
        close: function closeInput() {
            closed = true;
            queued.length = 0;
            if (next) {
                next({done: true});
                next = null;
            }
        }
    };
}

function extractTextFromUpdate(update) {
    if (!update || !is.object(update)) return '';
    if (is.string(update.text)) return update.text;
    const content = update.content;
    if (is.string(content)) return content;
    if (is.object(content) && !is.array(content)) {
        if (is.string(content.text)) return content.text;
    }
    if (is.array(content)) {
        return content
            .filter(function textPart(part) { return is.string(part?.text); })
            .map(function readText(part) { return part.text; })
            .join('');
    }
    if (is.object(update.delta) && is.string(update.delta.text)) {
        return update.delta.text;
    }
    return '';
}

function extractAgentMessageFromResult(result) {
    if (is.string(result?.content)) return result.content;
    if (is.string(result?.text)) return result.text;
    if (is.array(result?.content)) {
        return result.content
            .filter(function textPart(part) { return is.string(part?.text); })
            .map(function readText(part) { return part.text; })
            .join('');
    }
    return '';
}

/**
 * Own one optional user-installed Google Antigravity CLI (`agy acp`) process over
 * stdio JSON-RPC 2.0. Never bundles, distributes, or auto-downloads `agy`.
 * Defaults to model-only mode (`toolAccess: 'none'`), disabling host filesystem
 * and shell capabilities unless explicitly opted in and approved.
 */
export function createAntigravityAcpSession({
    executable,
    args = ['acp'],
    cwd = process.cwd(),
    env,
    clientInfo = {name: 'arcane_sdk', title: 'Arcane SDK', version: '1.1.0'},
    protocolVersion = 1,
    toolAccess = 'none',
    clientCapabilities,
    onPermissionRequest
} = {}) {
    if (toolAccess !== 'none' && toolAccess !== 'custom') {
        throw new TypeError('Antigravity ACP toolAccess must be "none" or "custom".');
    }
    if (toolAccess === 'none' && clientCapabilities !== undefined) {
        throw new TypeError('Custom clientCapabilities require toolAccess: "custom".');
    }

    const effectiveCapabilities = toolAccess === 'none'
        ? {fs: {readTextFile: false, writeTextFile: false}, terminal: false}
        : (clientCapabilities ?? {fs: {readTextFile: false, writeTextFile: false}, terminal: false});

    let connection = null;
    let connecting = null;
    let disposing = null;
    let disposed = false;
    let eventsDisposed = false;
    let nextRequestId = 0;
    let status = {state: 'disconnected', toolAccess, executablePath: executable ?? null};
    const updateListeners = new Set();

    const session = {
        connect,
        createSession,
        prompt,
        cancel,
        dispose,
        subscribe,
        request,
        get status() {
            return {...status};
        }
    };

    const events = createArcaneEventSource(session, {
        source: 'antigravity.acp',
        eventTypes: Object.values(eventTypes)
    });

    function emit(name, detail, options) {
        if (eventsDisposed) return;
        events.dispatch(eventTypes[name], detail, options);
    }

    function setState(nextState, details = {}) {
        status = {state: nextState, toolAccess, executablePath: status.executablePath, ...details};
        emit('status', {...status});
    }

    function subscribe(listener, {signal} = {}) {
        if (!is.function(listener)) {
            throw new TypeError('ACP subscribe listener must be a function.');
        }
        const stops = [];
        for (const type of Object.values(eventTypes)) {
            stops.push(events.on(type, function relay(event) {
                listener({type, detail: event.detail});
            }, {signal}));
        }
        return function unsubscribe() {
            for (const stop of stops) stop();
        };
    }

    function send(current, message) {
        if (current.ended || current.failure) {
            throw acpError('CONNECTION_CLOSED', 'Antigravity ACP connection is closed.', undefined, current.failure ?? undefined);
        }
        current.input.send(`${JSON.stringify(message)}\n`);
    }

    function sendRequest(current, method, params, {signal} = {}) {
        if (signal?.aborted) {
            return Promise.reject(signal.reason instanceof Error ? signal.reason : new ArcaneError(ERROR_CODES.cancelled, 'Cancelled.'));
        }
        nextRequestId += 1;
        const id = nextRequestId;
        return new Promise(function awaitRpcResponse(resolve, reject) {
            function onAbort() {
                current.pending.delete(id);
                reject(signal.reason instanceof Error ? signal.reason : acpError('ABORTED', 'Antigravity ACP request cancelled.'));
            }
            signal?.addEventListener('abort', onAbort, {once: true});
            current.pending.set(id, {
                resolve(value) {
                    signal?.removeEventListener('abort', onAbort);
                    resolve(value);
                },
                reject(error) {
                    signal?.removeEventListener('abort', onAbort);
                    reject(error);
                }
            });
            try {
                send(current, {jsonrpc: '2.0', id, method, params});
            } catch (error) {
                signal?.removeEventListener('abort', onAbort);
                current.pending.delete(id);
                reject(error);
            }
        });
    }

    async function handleServerRequest(current, message) {
        const {id, method, params} = message;
        emit('serverRequest', {id, method, params, toolAccess});

        if (toolAccess === 'none' || !is.function(onPermissionRequest)) {
            if (method === 'session/request_permission' && is.array(params?.options)) {
                const rejectOption = params.options.find(function findReject(option) {
                    return option?.kind === 'reject_once' || option?.kind === 'reject_always';
                });
                const result = rejectOption
                    ? {outcome: {outcome: 'selected', optionId: rejectOption.optionId}}
                    : {outcome: {outcome: 'cancelled'}};
                send(current, {jsonrpc: '2.0', id, result});
                return;
            }
            send(current, {
                jsonrpc: '2.0',
                id,
                error: {
                    code: -32000,
                    message: `Antigravity ACP denied server tool request "${method}" because model-only mode is active.`
                }
            });
            return;
        }

        try {
            const response = await onPermissionRequest({id, method, params});
            send(current, {jsonrpc: '2.0', id, result: response ?? {outcome: {outcome: 'cancelled'}}});
        } catch (error) {
            send(current, {
                jsonrpc: '2.0',
                id,
                error: {code: -32000, message: error?.message || 'Permission handler denied request.'}
            });
        }
    }

    function receiveLine(current, line) {
        const trimmed = line.trim();
        if (!trimmed) return;
        let parsed;
        try {
            parsed = JSON.parse(trimmed);
        } catch (error) {
            emit('error', acpError('INVALID_JSON', 'Antigravity ACP emitted invalid JSON.', {line: trimmed}, error));
            return;
        }
        emit('message', parsed);

        if (Object.hasOwn(parsed, 'id') && (Object.hasOwn(parsed, 'result') || Object.hasOwn(parsed, 'error'))) {
            const entry = current.pending.get(parsed.id);
            if (!entry) return;
            current.pending.delete(parsed.id);
            if (parsed.error) {
                entry.reject(acpError(
                    'RPC_ERROR',
                    parsed.error.message || 'Antigravity ACP request failed.',
                    {rpcCode: parsed.error.code, data: parsed.error.data}
                ));
            } else {
                entry.resolve(parsed.result);
            }
            return;
        }

        if (Object.hasOwn(parsed, 'id') && is.string(parsed.method)) {
            handleServerRequest(current, parsed).catch(function reportServerReqError(error) {
                emit('error', error);
            });
            return;
        }

        if (is.string(parsed.method)) {
            emit('notification', parsed);
            if (parsed.method === 'session/update') {
                emit('update', parsed.params);
                for (const listener of [...updateListeners]) {
                    try {
                        listener(parsed.params);
                    } catch (error) {
                        emit('error', error);
                    }
                }
            }
        }
    }

    function endConnection(current, failure, exitResult) {
        current.ended = true;
        current.failure = failure ?? current.failure;
        current.input.close();
        const closeError = current.failure ?? acpError(
            'EXITED',
            `Antigravity ACP exited${exitResult?.code !== undefined ? ` with status ${exitResult.code}` : ''}.`,
            {exitResult}
        );
        for (const entry of current.pending.values()) {
            entry.reject(closeError);
        }
        current.pending.clear();
        if (connection === current && !disposed) {
            setState(failure ? 'error' : 'disconnected');
        }
    }

    async function connect({signal} = {}) {
        if (signal?.aborted) {
            throw signal.reason instanceof Error ? signal.reason : acpError('ABORTED', 'Antigravity ACP connection aborted.');
        }
        if (disposed) {
            throw acpError('DISPOSED', 'This Antigravity ACP session is disposed.');
        }
        if (connection && !connection.ended && status.state === 'ready') {
            return session;
        }
        if (connecting) {
            return await connecting;
        }

        connecting = (async function startConnection() {
            const detected = await detectAntigravityInstallation({executable});
            const resolvedExecutable = detected.executablePath;
            if (!resolvedExecutable) {
                throw acpError(
                    'CLI_MISSING',
                    'User-installed Google Antigravity CLI (`agy`) was not found. Install Google Antigravity CLI separately; Arcane SDK never bundles or downloads it.',
                    {desktopAppFound: detected.desktopAppFound, desktopAppPath: detected.desktopAppPath}
                );
            }

            const invocation = resolveProcessInvocation(resolvedExecutable, args, {env});
            const current = {
                controller: new AbortController(),
                input: createInputQueue(),
                pending: new Map(),
                fragments: [],
                ended: false,
                failure: null,
                process: null
            };
            connection = current;
            setState('connecting', {executablePath: resolvedExecutable});

            current.process = runProcess(invocation.command, invocation.args, {
                cwd,
                env,
                signal: current.controller.signal,
                input: current.input,
                captureOutput: false,
                emitOutputEvents: false,
                onOutput(record) {
                    if (record.stream === 'stderr') {
                        emit('stderr', record);
                        return;
                    }
                    const lines = record.chunk.split(/\r?\n/);
                    const trailing = lines.pop();
                    for (const line of lines) {
                        current.fragments.push(line);
                        const complete = current.fragments.join('');
                        current.fragments = [];
                        receiveLine(current, complete);
                    }
                    current.fragments.push(trailing);
                },
                onEvent(event) {
                    emit('process', event);
                }
            }).then(
                function exited(result) {
                    endConnection(current, null, result);
                    return {result};
                },
                function failed(error) {
                    endConnection(current, error);
                    return {error};
                }
            );

            try {
                const initialized = await sendRequest(current, 'initialize', {
                    protocolVersion,
                    clientCapabilities: effectiveCapabilities,
                    clientInfo
                }, {signal});
                setState('ready', {executablePath: resolvedExecutable, initialized});
                return session;
            } catch (error) {
                current.input.close();
                current.controller.abort(error);
                await current.process.catch(function ignoreDrain() {});
                throw error;
            }
        })();

        try {
            return await connecting;
        } finally {
            connecting = null;
        }
    }

    async function request(method, params = {}, {signal} = {}) {
        if (!connection || connection.ended) {
            await connect({signal});
        }
        return await sendRequest(connection, method, params, {signal});
    }

    async function createSession({cwd: sessionCwd = cwd, mcpServers = [], signal} = {}) {
        if (toolAccess === 'none' && is.array(mcpServers) && mcpServers.length > 0) {
            throw acpError(
                'TOOL_ACCESS_DISABLED',
                'Passing mcpServers into Antigravity ACP requires explicit toolAccess: "custom" opt-in.'
            );
        }
        return await request('session/new', {
            cwd: path.resolve(sessionCwd),
            mcpServers
        }, {signal});
    }

    async function cancel({sessionId} = {}) {
        if (!connection || connection.ended || !is.string(sessionId) || !sessionId) return;
        send(connection, {
            jsonrpc: '2.0',
            method: 'session/cancel',
            params: {sessionId}
        });
    }

    async function prompt({sessionId, prompt: blocks, text, signal, onUpdate} = {}) {
        if (!is.string(sessionId) || !sessionId.trim()) {
            throw new TypeError('Antigravity ACP prompt() requires a nonempty sessionId.');
        }
        const payloadBlocks = is.array(blocks)
            ? blocks
            : (is.string(text) && text.length > 0 ? [{type: 'text', text}] : null);
        if (!payloadBlocks || payloadBlocks.length === 0) {
            throw new TypeError('Antigravity ACP prompt() requires prompt blocks or nonempty text.');
        }
        if (signal?.aborted) {
            throw signal.reason instanceof Error ? signal.reason : acpError('ABORTED', 'Prompt aborted.');
        }

        const updates = [];
        let streamedText = '';

        function handleUpdate(params) {
            if (params?.sessionId !== undefined && params.sessionId !== sessionId) return;
            const update = params?.update ?? params;
            updates.push(update);
            const piece = extractTextFromUpdate(update);
            if (piece) {
                streamedText += piece;
            }
            if (is.function(onUpdate)) {
                onUpdate({sessionId, update, text: piece});
            }
        }

        updateListeners.add(handleUpdate);

        function onAbort() {
            cancel({sessionId}).catch(function ignoreCancelError() {});
        }
        signal?.addEventListener('abort', onAbort, {once: true});

        try {
            const result = await request('session/prompt', {
                sessionId,
                prompt: payloadBlocks
            }, {signal});
            const finalText = streamedText || extractAgentMessageFromResult(result);
            return {
                sessionId,
                stopReason: result?.stopReason ?? 'end_turn',
                content: finalText,
                updates,
                result
            };
        } finally {
            signal?.removeEventListener('abort', onAbort);
            updateListeners.delete(handleUpdate);
        }
    }

    async function dispose() {
        if (disposing) return await disposing;
        disposed = true;
        disposing = (async function shutdownSession() {
            const current = connection;
            if (current && !current.ended) {
                current.input.close();
                const grace = setTimeout(function stopSlowAcp() {
                    current.controller.abort(acpError('DISPOSED', 'Antigravity ACP shutdown timed out.'));
                }, 1500);
                if (is.function(grace?.unref)) grace.unref();
                try {
                    await current.process;
                } finally {
                    clearTimeout(grace);
                }
            }
            setState('disposed');
            eventsDisposed = true;
            events.dispose();
        })();
        return await disposing;
    }

    return session;
}

/**
 * Create and initialize one Antigravity ACP session; cleans up automatically if handshake fails.
 * @param {Parameters<typeof createAntigravityAcpSession>[0]} [options]
 */
export async function openAntigravityAcpSession(options) {
    const session = createAntigravityAcpSession(options);
    try {
        await session.connect();
        return session;
    } catch (error) {
        await session.dispose();
        throw error;
    }
}

export default createAntigravityAcpSession;

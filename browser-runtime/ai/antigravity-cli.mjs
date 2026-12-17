import Is from 'strong-type';
import {subscribeCoreClient} from '../core/client.mjs';

const is = new Is(false);

const AI_PROVIDER_PROTOCOL = 'arcane-ai-provider/2';
const AUTHORITY_PROTOCOL = 'arcane-ai-model-authority/1';

function antigravityError(code, message, cause) {
    const error = cause === undefined ? new Error(message) : new Error(message, {cause});
    error.name = code === 'ARCANE_AI_REQUEST_ABORTED' ? 'AbortError' : 'AntigravityProviderError';
    error.code = code;
    return error;
}

function cancelled(reason) {
    if (reason instanceof Error) {
        if (!reason.code) reason.code = 'ARCANE_AI_REQUEST_ABORTED';
        return reason;
    }
    return antigravityError(
        'ARCANE_AI_REQUEST_ABORTED',
        is.string(reason) && reason.trim() ? reason.trim() : 'The Antigravity CLI request was cancelled.'
    );
}

/**
 * Browser/renderer `arcane-ai-provider/2` adapter for optional user-installed `agy acp`
 * running over Arcane Desktop Core (`subscribeCoreClient()`). Reports cleanly unavailable
 * in pure Browser PWAs, Android, or desktops without `agy` CLI installed.
 * @param {Record<string, unknown>} [options]
 */
export function createAntigravityCliProvider({
    id = 'antigravity-cli',
    modelId = 'agy-acp',
    client: suppliedClient,
    cwd
} = {}) {
    if (!is.string(id) || !id.trim()) {
        throw new TypeError('Antigravity CLI provider id must be a nonempty string.');
    }
    if (!is.string(modelId) || !modelId.trim()) {
        throw new TypeError('Antigravity CLI modelId must be a nonempty string.');
    }

    let connection = null;
    let stopSubscription = null;
    let disposed = false;
    let unloadOperation = null;
    let disposeOperation = null;
    let detection = {installed: false, executablePath: null, desktopAppFound: false};
    let state = 'unloaded';
    let lastError = null;
    let sequence = 0;
    const activeRequests = new Set();

    function bindClient(next) {
        connection?.unsubscribe?.();
        connection?.controller?.abort(cancelled('Arcane Core connection replaced.'));
        const nextClient = (next && is.object(next) && Object.hasOwn(next, 'client')) ? next.client : next;
        if (!nextClient || disposed) {
            connection = null;
            return;
        }
        const controller = new AbortController();
        connection = {client: nextClient, controller};
    }

    function requireDesktopCore() {
        const core = connection?.client ?? null;
        if (!core) {
            throw antigravityError(
                'ARCANE_ANTIGRAVITY_UNAVAILABLE',
                'Antigravity CLI requires Arcane Native Desktop Core; unavailable in plain Browser PWA or Android.'
            );
        }
        return core;
    }

    function catalog() {
        if (!detection.installed) return [];
        return [{
            id: modelId,
            label: 'Google Antigravity CLI (`agy acp`)',
            role: 'llm',
            providerId: id,
            localOnly: false,
            executablePath: detection.executablePath
        }];
    }

    function status() {
        return {
            state: disposed ? 'disposed' : state,
            loaded: !disposed && state === 'ready',
            busy: state === 'loading' || activeRequests.size > 0,
            installed: detection.installed,
            executablePath: detection.executablePath,
            desktopAppFound: detection.desktopAppFound,
            localOnly: false,
            error: lastError ? {code: lastError.code ?? 'ARCANE_ANTIGRAVITY_ERROR', message: lastError.message} : null
        };
    }

    async function inspect(selection, {signal} = {}) {
        if (signal?.aborted) throw cancelled(signal.reason);
        if (disposed || disposeOperation) {
            return {available: false, code: 'ARCANE_AI_PROVIDER_DISPOSED', message: 'Antigravity CLI provider is disposed.'};
        }
        if (!selection || !is.object(selection) || is.array(selection)) {
            throw new TypeError('Model selection must be an object.');
        }

        const core = connection?.client;
        if (!core) {
            return {
                available: false,
                code: 'ARCANE_ANTIGRAVITY_UNAVAILABLE',
                message: 'Antigravity CLI requires Arcane Native Desktop Core and is unavailable in Browser PWA mode.'
            };
        }

        try {
            const detected = await core.invoke('antigravity.detect', {}, {signal});
            detection = detected ?? {installed: false, executablePath: null, desktopAppFound: false};
            if (!detection.installed) {
                return {
                    available: false,
                    code: 'ARCANE_ANTIGRAVITY_CLI_MISSING',
                    message: detection.desktopAppFound
                        ? 'Google Antigravity Desktop app was found, but the optional `agy` CLI executable is not on PATH.'
                        : 'User-installed `agy` CLI was not found on this machine.'
                };
            }
            return {
                available: true,
                authority: {
                    protocol: AUTHORITY_PROTOCOL,
                    providerId: id,
                    modelId: selection.modelId || modelId
                }
            };
        } catch (error) {
            if (signal?.aborted || error?.name === 'AbortError') throw cancelled(error);
            lastError = error;
            return {
                available: false,
                code: error.code ?? 'ARCANE_ANTIGRAVITY_UNAVAILABLE',
                message: error.message
            };
        }
    }

    async function load(loadContext = {}, extraContext = {}) {
        const arg = is.object(loadContext) && !is.array(loadContext) ? loadContext : {};
        const signal = arg.signal ?? extraContext?.signal;
        const progress = arg.progress ?? extraContext?.progress;
        const selection = arg.selection ?? {modelId};
        if (signal?.aborted) throw cancelled(signal.reason);
        if (disposed || disposeOperation) {
            throw antigravityError('ARCANE_AI_PROVIDER_DISPOSED', 'Antigravity CLI provider is disposed.');
        }
        const core = requireDesktopCore();
        state = 'loading';
        lastError = null;
        try {
            progress?.({phase: 'detecting', modelId: selection.modelId ?? modelId});
            const detected = await core.invoke('antigravity.detect', {}, {signal});
            detection = detected ?? {installed: false};
            if (!detection.installed) {
                throw antigravityError(
                    'ARCANE_ANTIGRAVITY_CLI_MISSING',
                    'User-installed `agy` CLI was not found. Install Google Antigravity CLI separately.'
                );
            }
            state = 'ready';
            progress?.({phase: 'ready', modelId: selection.modelId ?? modelId});
            return {
                authority: {
                    protocol: AUTHORITY_PROTOCOL,
                    providerId: id,
                    modelId: selection.modelId || modelId
                },
                status: status()
            };
        } catch (error) {
            if (signal?.aborted || error?.name === 'AbortError') {
                state = 'unloaded';
                throw cancelled(error);
            }
            lastError = error;
            state = 'error';
            throw error;
        }
    }

    function openStream({core, payload, model, signal, requestRecord}) {
        sequence += 1;
        const streamId = `${id}:${Date.now()}:${sequence}`;
        const chunks = [];
        const readers = [];
        let complete = false;
        let failure = null;

        function flush() {
            while (readers.length && chunks.length && !requestRecord.controller.signal.aborted) {
                readers.shift().resolve({value: chunks.shift(), done: false});
            }
            if (!complete || (chunks.length && !requestRecord.controller.signal.aborted)) return;
            while (readers.length) {
                const reader = readers.shift();
                if (failure) reader.reject(failure);
                else reader.resolve({value: undefined, done: true});
            }
        }

        const stopChunks = core.events?.on?.('antigravity.chunk', function receiveChunk(event) {
            if (event?.streamId !== streamId || complete || requestRecord.controller.signal.aborted) return;
            chunks.push(event.chunk);
            flush();
        });

        requestRecord.result = core.invoke('antigravity.prompt', {
            model,
            cwd,
            streamId,
            payload
        }, {signal: requestRecord.controller.signal}).catch(function failed(error) {
            failure = requestRecord.controller.signal.aborted ? cancelled(requestRecord.controller.signal.reason) : error;
            throw failure;
        }).finally(function cleanupStream() {
            complete = true;
            stopChunks?.();
            requestRecord.cleanup();
            flush();
        });
        requestRecord.result.catch(function suppress() {});

        function cancel(reason) {
            if (!complete) requestRecord.controller.abort(cancelled(reason));
            return requestRecord.result.then(function ignore() {}, function ignoreErr() {});
        }

        return {
            result: requestRecord.result,
            cancel,
            [Symbol.asyncIterator]() {
                return {
                    next() {
                        if (requestRecord.controller.signal.aborted) {
                            return Promise.reject(failure ?? cancelled(requestRecord.controller.signal.reason));
                        }
                        if (chunks.length) return Promise.resolve({value: chunks.shift(), done: false});
                        if (complete) return failure ? Promise.reject(failure) : Promise.resolve({value: undefined, done: true});
                        return new Promise(function awaitChunk(resolve, reject) {
                            readers.push({resolve, reject});
                        });
                    },
                    async return() {
                        await cancel();
                        return {value: undefined, done: true};
                    }
                };
            }
        };
    }

    async function request({selection, operation = 'chat', payload = {}, signal} = {}) {
        if (signal?.aborted) throw cancelled(signal.reason);
        if (disposed || disposeOperation) {
            throw antigravityError('ARCANE_AI_PROVIDER_DISPOSED', 'Antigravity CLI provider is disposed.');
        }
        if (state !== 'ready' || unloadOperation) {
            throw antigravityError('ARCANE_AI_MODEL_NOT_READY', 'Load the Antigravity CLI provider before requesting inference.');
        }
        if (operation !== 'chat' && operation !== 'stream') {
            throw antigravityError('ARCANE_AI_PROVIDER_OPERATION_UNAVAILABLE', 'Antigravity CLI supports chat and stream.');
        }
        const core = requireDesktopCore();
        const controller = new AbortController();
        const currentConnection = connection;
        const operationSignal = signal
            ? AbortSignal.any([signal, currentConnection.controller.signal])
            : currentConnection.controller.signal;
        function forwardAbort() {
            controller.abort(cancelled(operationSignal.reason));
        }
        operationSignal.addEventListener('abort', forwardAbort, {once: true});
        if (operationSignal.aborted) forwardAbort();

        const requestRecord = {
            controller,
            result: null,
            cleanup() {
                operationSignal.removeEventListener('abort', forwardAbort);
                activeRequests.delete(requestRecord);
            }
        };
        activeRequests.add(requestRecord);
        const model = payload?.model ?? selection?.modelId ?? modelId;

        if (operation === 'stream') {
            return openStream({core, payload, model, signal, requestRecord});
        }

        requestRecord.result = core.invoke('antigravity.prompt', {
            model,
            cwd,
            payload
        }, {signal: controller.signal}).finally(requestRecord.cleanup);
        return await requestRecord.result;
    }

    async function unload({signal} = {}) {
        if (signal?.aborted) throw cancelled(signal.reason);
        if (disposed) return status();
        if (unloadOperation) return await unloadOperation;
        state = 'unloading';
        for (const pending of [...activeRequests]) pending.controller.abort(cancelled('Provider unloaded.'));
        unloadOperation = Promise.allSettled(
            [...activeRequests].map(function awaitPending(entry) { return entry.result; })
        ).then(async function finishUnload() {
            if (connection?.client) {
                await connection.client.invoke('antigravity.close', {}, {signal}).catch(function ignoreClose() {});
            }
            state = 'unloaded';
            return status();
        });
        try {
            return await unloadOperation;
        } finally {
            unloadOperation = null;
        }
    }

    async function dispose() {
        if (disposeOperation) return await disposeOperation;
        disposed = true;
        stopSubscription?.();
        for (const pending of [...activeRequests]) pending.controller.abort(cancelled('Provider disposed.'));
        disposeOperation = Promise.allSettled(
            [...activeRequests].map(function awaitPending(entry) { return entry.result; })
        ).then(async function finishDispose() {
            if (connection?.client) {
                await connection.client.invoke('antigravity.close', {}).catch(function ignoreClose() {});
            }
            connection?.controller?.abort(cancelled('Provider disposed.'));
            connection = null;
            state = 'disposed';
            return status();
        });
        return await disposeOperation;
    }

    if (suppliedClient === undefined) {
        stopSubscription = subscribeCoreClient(bindClient);
    } else {
        bindClient(suppliedClient);
    }

    return {
        protocol: AI_PROVIDER_PROTOCOL,
        role: 'llm',
        id,
        localOnly: false,
        maxConcurrentRequests: 1,
        catalog,
        inspect,
        status,
        load,
        request,
        unload,
        dispose
    };
}

export default createAntigravityCliProvider;

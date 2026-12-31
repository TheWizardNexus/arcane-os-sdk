import Is from 'strong-type';
import {
    buildRoshiUrl,
    createRoshiError,
    extractRoshiHostname,
    isLoopbackHostname,
    normalizeRoshiAbort,
    normalizeRoshiBaseUrl,
    probeRoshiEndpoints,
    resolveRoshiEndpointCandidates,
    roshiFetchResponse,
    roshiRequestJson
} from './roshi-http.mjs';
import {
    countAssembledInputTokens,
    countTextTokens,
    enforceMaxInputTokens,
    validateMaxInputTokens
} from './token-accounting.mjs';

const is = new Is(false);

export const ROSHI_MODELS_DEFAULT_URL = 'https://roshi.models.local';
const AI_PROVIDER_PROTOCOL = 'arcane-ai-provider/2';
const AUTHORITY_PROTOCOL = 'arcane-ai-model-authority/1';

const DEFAULT_TASK_ALIASES = new Set(['auto', 'default', 'chat', 'llm', 'reasoning', 'decision', 'eval', 'judge', 'coding']);
const LLM_MODALITIES = new Set(['llm', 'text', 'chat', 'vlm', 'multimodal', 'reasoning', 'decision', 'eval', 'embedding']);

function stripV1Suffix(urlString) {
    return normalizeRoshiBaseUrl(urlString).replace(/\/v1$/i, '');
}

function sameOrigin(leftUrl, rightUrl) {
    try {
        return new URL(leftUrl).origin === new URL(rightUrl).origin;
    } catch {
        return false;
    }
}

function isTaskSelection(selection, defaultTask) {
    if (!selection || !is.object(selection) || is.array(selection)) {
        return true;
    }
    const modelId = is.string(selection.modelId) ? selection.modelId.trim() : '';
    if (!modelId) return true;
    if (modelId.startsWith('task:')) return true;
    if (is.string(selection.task) && selection.task.trim() && modelId === selection.task.trim()) return true;
    if (defaultTask && modelId === defaultTask) return true;
    return DEFAULT_TASK_ALIASES.has(modelId);
}

function resolveTaskName(selection, defaultTask = 'chat') {
    if (is.string(selection?.task) && selection.task.trim()) {
        return selection.task.trim();
    }
    const modelId = is.string(selection?.modelId) ? selection.modelId.trim() : '';
    if (modelId.startsWith('task:')) {
        return modelId.slice(5).trim() || defaultTask;
    }
    if (modelId && modelId !== 'auto' && modelId !== 'default') {
        return modelId;
    }
    return defaultTask;
}

function extractModelsFromResponses(modelsPayload, statusPayload, providerId, endpoint) {
    const byId = new Map();
    const list = is.array(modelsPayload?.models) ? modelsPayload.models : [];
    for (const item of list) {
        if (!item || !is.object(item) || !is.string(item.model_id) || !item.model_id.trim()) continue;
        const modality = is.string(item.modality) ? item.modality.trim().toLowerCase() : 'llm';
        if (!LLM_MODALITIES.has(modality)) continue;
        byId.set(item.model_id, {
            id: item.model_id,
            label: is.string(item.display_name) && item.display_name.trim() ? item.display_name.trim() : item.model_id,
            role: 'llm',
            providerId,
            localOnly: endpoint.localOnly,
            loaded: false,
            modality,
            taskTags: is.array(item.task_tags) ? [...item.task_tags] : [],
            preferredRunner: item.preferred_runner ?? null,
            estimatedVramMb: item.estimated_vram_mb ?? null,
            metadata: {...item}
        });
    }

    const managed = is.array(statusPayload?.managed_instances) ? statusPayload.managed_instances : [];
    for (const instance of managed) {
        if (!instance || !is.object(instance)) continue;
        const modelId = is.string(instance.model_id) ? instance.model_id.trim() : '';
        if (!modelId) continue;
        const running = instance.status === 'running' || instance.running === true || instance.healthy === true;
        const existing = byId.get(modelId);
        if (existing) {
            existing.loaded = existing.loaded || running;
            existing.instanceId = instance.instance_id ?? existing.instanceId ?? null;
            existing.endpointUrl = instance.endpoint_url ?? existing.endpointUrl ?? null;
        } else {
            byId.set(modelId, {
                id: modelId,
                label: is.string(instance.display_name) && instance.display_name.trim() ? instance.display_name.trim() : modelId,
                role: 'llm',
                providerId,
                localOnly: endpoint.localOnly,
                loaded: running,
                instanceId: instance.instance_id ?? null,
                endpointUrl: instance.endpoint_url ?? null,
                metadata: {...instance}
            });
        }
    }

    return [...byId.values()];
}

function extractLeaseRecord(payload) {
    if (!payload || !is.object(payload)) return null;
    const lease = is.object(payload.lease) && !is.array(payload.lease) ? payload.lease : null;
    const leaseId = lease?.lease_id ?? payload.lease_id ?? null;
    if (!is.string(leaseId) || !leaseId.trim()) return null;
    return {
        leaseId: leaseId.trim(),
        instanceId: lease?.instance_id ?? payload.instance_id ?? payload.instance?.instance_id ?? null,
        modelId: lease?.model_id ?? payload.model_id ?? payload.instance?.model_id ?? null,
        owner: lease?.owner ?? payload.owner ?? null,
        expiresAt: lease?.expires_at ?? payload.expires_at ?? null
    };
}

function extractInstanceRecord(payload) {
    if (!payload || !is.object(payload)) return null;
    if (is.object(payload.instance) && !is.array(payload.instance)) return payload.instance;
    if (is.object(payload.selected_instance) && !is.array(payload.selected_instance)) return payload.selected_instance;
    if (is.array(payload.running_managed_models) && payload.running_managed_models.length > 0) {
        return payload.running_managed_models[0];
    }
    if (is.string(payload.endpoint_url) || is.string(payload.proxy_url) || is.string(payload.v1_url)) {
        return payload;
    }
    return null;
}

function extractMemoryPlan(payload) {
    if (!payload || !is.object(payload)) return null;
    if (is.object(payload.memory_plan) && !is.array(payload.memory_plan)) return payload.memory_plan;
    if (is.object(payload.plan) && !is.array(payload.plan)) return payload.plan;
    return null;
}

/**
 * Resolve the OpenAI-compatible inference base URL (without trailing `/v1`) for both
 * local loopback hosts and HTTPS clinic/home LAN hosts without triggering client loopback
 * confusion or HTTPS Mixed Content failures.
 * @param {{
 *   endpoint: ReturnType<typeof resolveRoshiEndpointCandidates>[number],
 *   instance?: Record<string, unknown> | null,
 *   payload?: Record<string, unknown> | null,
 *   inferenceUrl?: string | null,
 *   preferProxy?: boolean
 * }} args
 * @returns {{ url: string, usesDaemonProxy: boolean }}
 */
export function resolveRoshiInferenceBase({
    endpoint,
    instance = null,
    payload = null,
    inferenceUrl = null,
    preferProxy = false
}) {
    const explicit = inferenceUrl ?? endpoint?.inferenceUrl ?? null;
    if (is.string(explicit) && explicit.trim()) {
        const clean = stripV1Suffix(explicit);
        return {url: clean, usesDaemonProxy: sameOrigin(clean, endpoint.url)};
    }

    const advertisedProxy = instance?.https_endpoint_url
        ?? instance?.proxy_url
        ?? instance?.lan_endpoint_url
        ?? instance?.v1_url
        ?? instance?.public_url
        ?? payload?.proxy_url
        ?? payload?.v1_url
        ?? null;
    if (is.string(advertisedProxy) && advertisedProxy.trim()) {
        const clean = stripV1Suffix(advertisedProxy);
        return {url: clean, usesDaemonProxy: sameOrigin(clean, endpoint.url)};
    }

    const proxyPath = endpoint.inferenceProxyPath || '/v1';
    const rawEndpointUrl = is.string(instance?.endpoint_url) && instance.endpoint_url.trim()
        ? stripV1Suffix(instance.endpoint_url)
        : null;

    const daemonHostname = endpoint.hostname;
    const daemonIsLoopback = endpoint.loopback;
    const rawIsLoopback = rawEndpointUrl ? isLoopbackHostname(extractRoshiHostname(rawEndpointUrl)) : false;

    // A non-loopback LAN client cannot reach the server's own 127.0.0.1 runner port, nor
    // can an HTTPS LAN PWA dial plain HTTP without failing Mixed Content policy.
    if (preferProxy || !rawEndpointUrl || (!daemonIsLoopback && rawIsLoopback) || (endpoint.url.startsWith('https://') && !daemonIsLoopback && rawEndpointUrl.startsWith('http://'))) {
        const cleanProxy = stripV1Suffix(`${endpoint.url}${proxyPath}`);
        return {url: cleanProxy, usesDaemonProxy: true};
    }

    return {url: rawEndpointUrl, usesDaemonProxy: sameOrigin(rawEndpointUrl, endpoint.url)};
}

function accumulateToolCallDeltas(accumulator, deltas) {
    if (!is.array(deltas)) return;
    for (const delta of deltas) {
        if (!delta || !is.object(delta)) continue;
        const index = is.safeInteger(delta.index) && delta.index >= 0 ? delta.index : accumulator.length;
        while (accumulator.length <= index) {
            accumulator.push({
                id: '',
                type: 'function',
                function: {name: '', arguments: ''}
            });
        }
        const entry = accumulator[index];
        if (is.string(delta.id) && delta.id) entry.id = delta.id;
        if (is.string(delta.type) && delta.type) entry.type = delta.type;
        if (delta.function && is.object(delta.function)) {
            if (is.string(delta.function.name)) entry.function.name += delta.function.name;
            if (is.string(delta.function.arguments)) entry.function.arguments += delta.function.arguments;
        }
    }
}

function buildTerminalCompletionFromSse({id, model, choicesState}) {
    const indexes = [...choicesState.keys()].sort(function ascending(left, right) { return left - right; });
    const choices = (indexes.length ? indexes : [0]).map(function assembleChoice(index) {
        const record = choicesState.get(index) ?? {role: 'assistant', content: '', toolCalls: [], finishReason: null, logprobs: null};
        const message = {
            role: record.role || 'assistant',
            content: record.content
        };
        if (record.toolCalls.length > 0) {
            message.tool_calls = record.toolCalls.map(function completeCall(call, callIndex) {
                return {
                    id: call.id || `call_${index}_${callIndex}`,
                    type: call.type || 'function',
                    function: {
                        name: call.function.name,
                        arguments: call.function.arguments
                    }
                };
            });
        }
        return {
            index,
            message,
            finish_reason: record.finishReason ?? (record.toolCalls.length > 0 ? 'tool_calls' : 'stop'),
            ...(record.logprobs !== null ? {logprobs: record.logprobs} : {})
        };
    });
    return {
        ...(id ? {id} : {}),
        ...(model ? {model} : {}),
        object: 'chat.completion',
        choices
    };
}

/**
 * Create a lightweight HTTP client for Roshi Model Manager covering local desktop
 * and clinic/home LAN hosts (discovery, task ensure, model start, memory plan,
 * and collaborative VRAM lease acquire/renew/release).
 * @param {Record<string, unknown>} [options]
 */
export function createRoshiModelsClient(options = {}) {
    if (!options || !is.object(options) || is.array(options)) {
        throw new TypeError('Roshi Model Manager client options must be an object.');
    }
    let currentOptions = {...options};
    let candidates = resolveRoshiEndpointCandidates(currentOptions, ROSHI_MODELS_DEFAULT_URL);
    let activeEndpoint = null;
    const defaultTimeoutMs = is.finite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : 15000;
    const fetchImpl = options.fetch ?? globalThis.fetch;

    function configure(nextOptions = {}) {
        if (!nextOptions || !is.object(nextOptions) || is.array(nextOptions)) {
            throw new TypeError('Roshi Model Manager configure() options must be an object.');
        }
        currentOptions = {...currentOptions, ...nextOptions};
        candidates = resolveRoshiEndpointCandidates(currentOptions, ROSHI_MODELS_DEFAULT_URL);
        if (activeEndpoint) {
            activeEndpoint = candidates.find(function sameCandidate(entry) {
                return entry.url === activeEndpoint.url;
            }) ?? null;
        }
        return snapshot();
    }

    function snapshot() {
        return {
            activeUrl: activeEndpoint?.url ?? null,
            localOnly: activeEndpoint?.localOnly ?? candidates[0]?.localOnly ?? true,
            candidates: candidates.map(function publicCandidate(entry) {
                return {
                    url: entry.url,
                    label: entry.label,
                    localOnly: entry.localOnly,
                    loopback: entry.loopback
                };
            })
        };
    }

    async function selectEndpoint({signal, timeoutMs = 2500, forceProbe = false} = {}) {
        if (!forceProbe && activeEndpoint) {
            return activeEndpoint;
        }
        const probe = await probeRoshiEndpoints(candidates, '/api/v1/health', {
            signal,
            timeoutMs,
            fetchImpl
        });
        if (!probe.reachable || !probe.selected) {
            const firstFailure = probe.probes.find(function failed(entry) { return !entry.ok; });
            throw createRoshiError(
                firstFailure?.message || 'No reachable Roshi Model Manager endpoint was found on localhost or LAN.',
                firstFailure?.code || 'ROSHI_UNAVAILABLE',
                {probes: probe.probes}
            );
        }
        activeEndpoint = probe.selected;
        return activeEndpoint;
    }

    async function requestWithSelected(path, reqOptions = {}) {
        const endpoint = await selectEndpoint({signal: reqOptions.signal, timeoutMs: reqOptions.probeTimeoutMs ?? 2500});
        return await roshiRequestJson(endpoint, path, {
            timeoutMs: defaultTimeoutMs,
            fetchImpl,
            ...reqOptions
        });
    }

    return {
        configure,
        snapshot,
        probe({signal, timeoutMs = 2500} = {}) {
            return probeRoshiEndpoints(candidates, '/api/v1/health', {signal, timeoutMs, fetchImpl});
        },
        selectEndpoint,
        health({signal, timeoutMs = 2500} = {}) {
            return requestWithSelected('/api/v1/health', {signal, timeoutMs});
        },
        status({signal} = {}) {
            return requestWithSelected('/api/v1/status', {signal});
        },
        models({modality, runner, source, query, signal} = {}) {
            return requestWithSelected('/api/v1/models', {
                query: {modality, runner, source, query},
                signal
            });
        },
        resolveTask({task, runner, maxVramMb, max_vram_mb, signal} = {}) {
            return requestWithSelected('/api/v1/tasks/resolve', {
                query: {
                    task,
                    runner,
                    max_vram_mb: maxVramMb ?? max_vram_mb
                },
                signal
            });
        },
        ensureTask({
            task = 'chat',
            owner = 'arcane-app',
            purpose = '',
            preferredRunner,
            preferred_runner,
            maxVramMb,
            max_vram_mb,
            autoStart = true,
            auto_start,
            strategy = 'check',
            priority = 50,
            pinned = false,
            signal
        } = {}) {
            // NOTE: /api/v1/tasks/ensure forwards directly to ensure_task_model(**body),
            // which does not accept `model_id`; explicit models use startModel().
            const body = {
                task,
                owner,
                purpose,
                auto_start: auto_start === undefined ? autoStart : auto_start,
                strategy,
                priority,
                pinned
            };
            const runner = preferred_runner ?? preferredRunner;
            const maxVram = max_vram_mb ?? maxVramMb;
            if (runner !== undefined && runner !== null) body.preferred_runner = runner;
            if (maxVram !== undefined && maxVram !== null) body.max_vram_mb = maxVram;
            return requestWithSelected('/api/v1/tasks/ensure', {
                method: 'POST',
                body,
                signal
            });
        },
        startModel({
            modelId,
            model_id_or_name,
            runnerId,
            runner_id,
            profileName,
            profile_name,
            owner = 'arcane-app',
            purpose = '',
            priority = 50,
            pinned = false,
            idleTtlSec,
            idle_ttl_sec,
            strategy = 'check',
            signal
        } = {}) {
            const target = model_id_or_name ?? modelId;
            if (!is.string(target) || !target.trim()) {
                throw new TypeError('startModel() requires a nonempty modelId.');
            }
            const body = {
                model_id_or_name: target.trim(),
                owner,
                purpose,
                priority,
                pinned,
                strategy
            };
            const runner = runner_id ?? runnerId;
            const profile = profile_name ?? profileName;
            const ttl = idle_ttl_sec ?? idleTtlSec;
            if (runner !== undefined && runner !== null) body.runner_id = runner;
            if (profile !== undefined && profile !== null) body.profile_name = profile;
            if (ttl !== undefined && ttl !== null) body.idle_ttl_sec = ttl;
            return requestWithSelected('/api/v1/models/start', {
                method: 'POST',
                body,
                signal
            });
        },
        memoryPlan({modelId, model_id, requestedVramMb, requested_vram_mb, signal} = {}) {
            const target = model_id ?? modelId;
            const requested = requested_vram_mb ?? requestedVramMb;
            return requestWithSelected('/api/v1/memory/plan', {
                method: 'POST',
                body: {
                    model_id: target,
                    ...(requested !== undefined ? {requested_vram_mb: requested} : {})
                },
                signal
            });
        },
        manageLease(body, {signal, keepalive = false, endpoint} = {}) {
            const execEndpoint = endpoint ?? activeEndpoint;
            if (execEndpoint) {
                return roshiRequestJson(execEndpoint, '/api/v1/leases', {
                    method: 'POST',
                    body,
                    signal,
                    keepalive,
                    timeoutMs: keepalive ? 5000 : defaultTimeoutMs,
                    fetchImpl
                });
            }
            return requestWithSelected('/api/v1/leases', {
                method: 'POST',
                body,
                signal,
                keepalive
            });
        }
    };
}

/**
 * Create an `arcane-ai-provider/2` LLM provider backed by Roshi Model Manager
 * over localhost or authenticated HTTPS clinic/home LAN endpoints.
 * @param {Record<string, unknown>} [options]
 */
export function createRoshiModelsProvider(options = {}) {
    if (!options || !is.object(options) || is.array(options)) {
        throw new TypeError('createRoshiModelsProvider options must be an object.');
    }
    const id = is.string(options.id) && options.id.trim() ? options.id.trim() : 'roshi-models';
    const appId = is.string(options.appId) && options.appId.trim() ? options.appId.trim() : 'arcane-app';
    const purpose = is.string(options.purpose) ? options.purpose : 'interactive-llm';
    const defaultTask = is.string(options.task) && options.task.trim() ? options.task.trim() : 'chat';
    const defaultPreferredRunner = options.preferredRunner ?? options.preferred_runner;
    const defaultMaxVramMb = options.maxVramMb ?? options.max_vram_mb;
    const leaseTtlSec = is.finite(options.leaseTtlSec) && options.leaseTtlSec > 0 ? options.leaseTtlSec : 120;
    const leaseRenewMs = is.finite(options.leaseRenewMs) && options.leaseRenewMs > 0 ? options.leaseRenewMs : 45000;
    const preferProxy = options.preferProxy === true;
    const fetchImpl = options.fetch ?? globalThis.fetch;

    const client = createRoshiModelsClient(options);

    let state = 'unloaded';
    let disposed = false;
    let busy = false;
    let activeSelection = null;
    let activeModelId = null;
    let activeEndpoint = null;
    let activeInstance = null;
    let activeInferenceBase = null;
    let activeLease = null;
    let lastMemoryPlan = null;
    let lastError = null;
    let catalogCache = [];
    let renewTimer = null;
    let unloadOperation = null;
    let disposeOperation = null;
    let pagehideAttached = false;
    const activeRequests = new Set();

    function currentEndpointLocalOnly() {
        if (is.boolean(options.localOnly)) return options.localOnly;
        if (activeEndpoint) return activeEndpoint.localOnly;
        const first = client.snapshot().candidates[0];
        return first ? first.localOnly : true;
    }

    function detachPagehide() {
        if (pagehideAttached && is.function(globalThis.removeEventListener)) {
            globalThis.removeEventListener('pagehide', handlePagehide);
            pagehideAttached = false;
        }
    }

    function stopLeaseHeartbeat() {
        if (renewTimer !== null) {
            clearInterval(renewTimer);
            renewTimer = null;
        }
        detachPagehide();
    }

    function handlePagehide() {
        if (!activeLease || !activeEndpoint) return;
        const leaseId = activeLease.leaseId;
        const endpoint = activeEndpoint;
        activeLease = null;
        client.manageLease({action: 'release', lease_id: leaseId}, {keepalive: true, endpoint}).catch(function ignoreTeardownRelease() {});
    }

    function startLeaseHeartbeat() {
        stopLeaseHeartbeat();
        if (!activeLease || !activeEndpoint) return;
        if (is.function(globalThis.addEventListener) && !pagehideAttached) {
            globalThis.addEventListener('pagehide', handlePagehide);
            pagehideAttached = true;
        }
        renewTimer = setInterval(function renewHeldLease() {
            if (!activeLease || !activeEndpoint || disposed) return;
            client.manageLease(
                {action: 'renew', lease_id: activeLease.leaseId, ttl_sec: leaseTtlSec},
                {endpoint: activeEndpoint}
            ).catch(function ignoreRenewFailure() {});
        }, leaseRenewMs);
        if (is.function(renewTimer?.unref)) {
            renewTimer.unref();
        }
    }

    async function releaseActiveLease({signal} = {}) {
        const lease = activeLease;
        const endpoint = activeEndpoint;
        stopLeaseHeartbeat();
        activeLease = null;
        if (!lease || !endpoint) return null;
        try {
            return await client.manageLease(
                {action: 'release', lease_id: lease.leaseId},
                {signal, endpoint}
            );
        } catch (error) {
            if (signal?.aborted) throw normalizeRoshiAbort(signal.reason);
            return null;
        }
    }

    async function discover({signal, refresh = true} = {}) {
        if (signal?.aborted) throw normalizeRoshiAbort(signal.reason);
        if (!refresh && catalogCache.length > 0) {
            return [...catalogCache];
        }
        const endpoint = await client.selectEndpoint({signal, forceProbe: refresh});
        activeEndpoint = endpoint;
        const [modelsPayload, statusPayload] = await Promise.all([
            roshiRequestJson(endpoint, '/api/v1/models', {signal, fetchImpl}),
            roshiRequestJson(endpoint, '/api/v1/status', {signal, fetchImpl}).catch(function ignoreStatusFailure() { return null; })
        ]);
        catalogCache = extractModelsFromResponses(modelsPayload, statusPayload, id, endpoint);
        return [...catalogCache];
    }

    function status() {
        return {
            state: disposed ? 'disposed' : state,
            loaded: !disposed && state === 'ready' && activeModelId !== null,
            busy: busy || activeRequests.size > 0,
            modelId: activeModelId,
            endpointUrl: activeEndpoint?.url ?? null,
            inferenceUrl: activeInferenceBase?.url ?? null,
            localOnly: currentEndpointLocalOnly(),
            lease: activeLease ? {...activeLease} : null,
            memoryPlan: lastMemoryPlan ? {...lastMemoryPlan} : null,
            error: lastError ? {code: lastError.code ?? 'ROSHI_ERROR', message: lastError.message} : null
        };
    }

    async function inspect(selection, context = {}) {
        const {signal} = context ?? {};
        if (signal?.aborted) throw normalizeRoshiAbort(signal.reason);
        if (disposed || disposeOperation) {
            return {
                available: false,
                code: 'ARCANE_AI_PROVIDER_DISPOSED',
                message: 'The Roshi Model Manager provider is disposed.'
            };
        }
        if (!selection || !is.object(selection) || is.array(selection)) {
            throw new TypeError('Model selection must be an object.');
        }

        try {
            const endpoint = await client.selectEndpoint({signal, forceProbe: true});
            activeEndpoint = endpoint;

            if (catalogCache.length === 0) {
                await discover({signal, refresh: false}).catch(function ignoreInitialDiscover() { return null; });
            }

            if (isTaskSelection(selection, defaultTask)) {
                const taskName = resolveTaskName(selection, defaultTask);
                const resolved = await roshiRequestJson(endpoint, '/api/v1/tasks/resolve', {
                    query: {
                        task: taskName,
                        runner: selection.preferredRunner ?? defaultPreferredRunner,
                        max_vram_mb: selection.maxVramMb ?? defaultMaxVramMb
                    },
                    signal,
                    fetchImpl
                });
                const runningMatch = resolved?.running_managed_models?.[0] ?? resolved?.running_external_matches?.[0];
                const candidateMatch = resolved?.installed_candidates?.[0];
                const resolvedModelId = runningMatch?.model_id ?? candidateMatch?.model_id ?? selection.modelId ?? taskName;
                const available = Boolean(runningMatch || candidateMatch || resolved?.availability === 'running' || resolved?.availability === 'installed' || resolved?.availability === 'available');
                if (!available) {
                    return {
                        available: false,
                        code: 'ARCANE_AI_MODEL_UNAVAILABLE',
                        message: `No installed Roshi model matched task "${taskName}".`,
                        resolution: resolved
                    };
                }
                return {
                    available: true,
                    authority: {
                        protocol: AUTHORITY_PROTOCOL,
                        providerId: id,
                        modelId: selection.modelId || resolvedModelId
                    },
                    resolution: resolved
                };
            }

            const models = await discover({signal, refresh: true});
            const exact = models.find(function matchesId(entry) {
                return entry.id === selection.modelId || entry.label === selection.modelId;
            });
            if (!exact) {
                return {
                    available: false,
                    code: 'ARCANE_AI_MODEL_UNAVAILABLE',
                    message: `Model "${selection.modelId}" is not available in Roshi Model Manager at ${endpoint.url}.`
                };
            }
            return {
                available: true,
                authority: {
                    protocol: AUTHORITY_PROTOCOL,
                    providerId: id,
                    modelId: selection.modelId
                }
            };
        } catch (error) {
            if (signal?.aborted || error?.name === 'AbortError') throw normalizeRoshiAbort(error);
            lastError = error;
            return {
                available: false,
                code: error.code ?? 'ROSHI_UNAVAILABLE',
                message: error.message
            };
        }
    }

    async function load(loadContext = {}, extraContext = {}) {
        const arg = is.object(loadContext) && !is.array(loadContext) ? loadContext : {};
        const signal = arg.signal ?? extraContext?.signal;
        const progress = arg.progress ?? extraContext?.progress;
        const selection = arg.selection ?? (is.string(arg.modelId) ? {modelId: arg.modelId} : arg);

        if (signal?.aborted) throw normalizeRoshiAbort(signal.reason);
        if (disposed || disposeOperation) {
            throw createRoshiError('The Roshi Model Manager provider is disposed.', 'ARCANE_AI_PROVIDER_DISPOSED');
        }
        if (unloadOperation) {
            await unloadOperation.catch(function ignoreUnload() {});
        }
        if (!selection || !is.object(selection) || is.array(selection)) {
            throw new TypeError('load() requires a model selection object.');
        }

        busy = true;
        state = 'loading';
        lastError = null;
        lastMemoryPlan = null;

        try {
            progress?.({phase: 'probing', modelId: selection.modelId ?? defaultTask});
            const endpoint = await client.selectEndpoint({signal, forceProbe: true});
            activeEndpoint = endpoint;

            if (activeLease) {
                await releaseActiveLease({signal});
            }

            const taskMode = isTaskSelection(selection, defaultTask);
            const taskName = resolveTaskName(selection, defaultTask);
            progress?.({phase: 'loading', modelId: selection.modelId ?? taskName});

            let responsePayload;
            if (taskMode) {
                responsePayload = await client.ensureTask({
                    task: taskName,
                    owner: appId,
                    purpose: selection.purpose ?? purpose,
                    preferredRunner: selection.preferredRunner ?? defaultPreferredRunner,
                    maxVramMb: selection.maxVramMb ?? defaultMaxVramMb,
                    autoStart: true,
                    strategy: selection.strategy ?? options.strategy ?? 'check',
                    priority: selection.priority ?? options.priority ?? 50,
                    pinned: selection.pinned === true,
                    signal
                });
            } else {
                responsePayload = await client.startModel({
                    modelId: selection.modelId,
                    runnerId: selection.runnerId ?? defaultPreferredRunner,
                    profileName: selection.profileName,
                    owner: appId,
                    purpose: selection.purpose ?? purpose,
                    priority: selection.priority ?? options.priority ?? 50,
                    pinned: selection.pinned === true,
                    idleTtlSec: leaseTtlSec,
                    strategy: selection.strategy ?? options.strategy ?? 'check',
                    signal
                });
            }

            if (signal?.aborted) throw normalizeRoshiAbort(signal.reason);

            const memoryPlan = extractMemoryPlan(responsePayload);
            if (memoryPlan) {
                lastMemoryPlan = memoryPlan;
            }
            if (responsePayload?.status === 'insufficient_vram' || memoryPlan?.fits_now === false) {
                const deficit = memoryPlan?.deficit_mb ? ` (${memoryPlan.deficit_mb} MB deficit)` : '';
                const vramError = createRoshiError(
                    responsePayload?.error || responsePayload?.message || `Insufficient VRAM for model${deficit}. Review memoryPlan options.`,
                    'ROSHI_INSUFFICIENT_VRAM',
                    {
                        endpoint: endpoint.url,
                        memoryPlan,
                        responseBody: responsePayload
                    }
                );
                lastError = vramError;
                state = 'error';
                throw vramError;
            }

            const instance = extractInstanceRecord(responsePayload);
            activeInstance = instance;
            activeSelection = selection;
            activeModelId = instance?.model_id ?? responsePayload?.model_id ?? selection.modelId ?? taskName;
            activeInferenceBase = resolveRoshiInferenceBase({
                endpoint,
                instance,
                payload: responsePayload,
                inferenceUrl: selection.inferenceUrl ?? options.inferenceUrl ?? null,
                preferProxy
            });

            let lease = extractLeaseRecord(responsePayload);
            if (!lease && instance?.instance_id) {
                const acquired = await client.manageLease({
                    action: 'acquire',
                    owner: appId,
                    instance_id: instance.instance_id,
                    model_id: activeModelId,
                    purpose: selection.purpose ?? purpose,
                    ttl_sec: leaseTtlSec
                }, {signal, endpoint}).catch(function ignoreAcquireFailure() { return null; });
                lease = extractLeaseRecord(acquired);
            }
            activeLease = lease;
            startLeaseHeartbeat();

            state = 'ready';
            const readyStatus = status();
            progress?.({phase: 'ready', modelId: activeModelId, status: readyStatus});
            return {
                authority: {
                    protocol: AUTHORITY_PROTOCOL,
                    providerId: id,
                    modelId: selection.modelId || activeModelId
                },
                status: readyStatus,
                ...(memoryPlan ? {memoryPlan} : {})
            };
        } catch (error) {
            if (signal?.aborted || error?.name === 'AbortError') {
                state = activeModelId ? 'ready' : 'unloaded';
                throw normalizeRoshiAbort(error);
            }
            lastError = error;
            if (error?.memoryPlan) lastMemoryPlan = error.memoryPlan;
            state = 'error';
            throw error;
        } finally {
            busy = false;
        }
    }

    function createInferenceEndpointDescriptor(inferenceBase) {
        const isSameDaemon = sameOrigin(inferenceBase.url, activeEndpoint.url);
        return {
            ...activeEndpoint,
            url: inferenceBase.url,
            readToken: isSameDaemon || options.inferenceToken !== undefined || options.getInferenceToken !== undefined
                ? async function readInferenceToken() {
                    if (is.function(options.getInferenceToken)) {
                        const value = await options.getInferenceToken();
                        return is.string(value) && value.trim() ? value.trim() : null;
                    }
                    if (is.string(options.inferenceToken) && options.inferenceToken.trim()) {
                        return options.inferenceToken.trim();
                    }
                    if (isSameDaemon) {
                        return await activeEndpoint.readToken();
                    }
                    return null;
                }
                : async function noCrossOriginTokenLeak() { return null; }
        };
    }

    function openStreamRequest({requestBody, targetEndpoint, signal, requestRecord}) {
        const chunks = [];
        const readers = [];
        let complete = false;
        let failure = null;
        let responseId = '';
        let responseModel = requestBody.model;
        const choicesState = new Map();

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

        function pushChunk(parsedChunk) {
            if (!parsedChunk || !is.object(parsedChunk)) return;
            if (is.string(parsedChunk.id) && parsedChunk.id) responseId = parsedChunk.id;
            if (is.string(parsedChunk.model) && parsedChunk.model) responseModel = parsedChunk.model;
            if (is.array(parsedChunk.choices)) {
                for (const choice of parsedChunk.choices) {
                    const index = is.safeInteger(choice?.index) ? choice.index : 0;
                    let entry = choicesState.get(index);
                    if (!entry) {
                        entry = {role: 'assistant', content: '', toolCalls: [], finishReason: null, logprobs: null};
                        choicesState.set(index, entry);
                    }
                    const delta = choice?.delta;
                    if (delta && is.object(delta)) {
                        if (is.string(delta.role) && delta.role) entry.role = delta.role;
                        if (is.string(delta.content)) entry.content += delta.content;
                        if (is.array(delta.tool_calls)) accumulateToolCallDeltas(entry.toolCalls, delta.tool_calls);
                    } else if (choice?.message && is.object(choice.message)) {
                        if (is.string(choice.message.role) && choice.message.role) entry.role = choice.message.role;
                        if (is.string(choice.message.content)) entry.content += choice.message.content;
                        if (is.array(choice.message.tool_calls)) accumulateToolCallDeltas(entry.toolCalls, choice.message.tool_calls);
                    }
                    if (is.string(choice?.finish_reason) && choice.finish_reason) {
                        entry.finishReason = choice.finish_reason;
                    }
                    if (choice?.logprobs !== undefined && choice.logprobs !== null) {
                        entry.logprobs = choice.logprobs;
                    }
                }
            }
            chunks.push(parsedChunk);
            flush();
        }

        requestRecord.result = Promise.resolve().then(async function executeSseStream() {
            requestRecord.controller.signal.throwIfAborted();
            const response = await roshiFetchResponse(targetEndpoint, '/v1/chat/completions', {
                method: 'POST',
                body: requestBody,
                headers: {Accept: 'text/event-stream'},
                signal: requestRecord.controller.signal,
                timeoutMs: is.finite(options.requestTimeoutMs) ? options.requestTimeoutMs : 300000,
                fetchImpl
            });
            if (!response.ok) {
                let detail = `Inference stream failed with HTTP ${response.status}.`;
                try {
                    const text = await response.text();
                    if (text) {
                        const parsed = JSON.parse(text);
                        detail = parsed?.error?.message || parsed?.error || parsed?.message || detail;
                    }
                } catch {
                    // Keep status message fallback.
                }
                throw createRoshiError(detail, 'ROSHI_HTTP_ERROR', {
                    status: response.status,
                    endpoint: targetEndpoint.url
                });
            }

            const contentType = response.headers.get('content-type') || '';
            if (contentType.includes('application/json')) {
                const payload = await response.json();
                pushChunk(payload);
                return payload;
            }
            if (!response.body) {
                const text = await response.text();
                const parsed = text ? JSON.parse(text) : buildTerminalCompletionFromSse({id: responseId, model: responseModel, choicesState});
                pushChunk(parsed);
                return parsed;
            }

            const reader = response.body.getReader();
            const decoder = new TextDecoder('utf-8');
            let buffer = '';
            let eventLines = [];

            function dispatchSseEvent() {
                if (eventLines.length === 0) return;
                const dataPayload = eventLines.join('\n').trim();
                eventLines = [];
                if (!dataPayload || dataPayload === '[DONE]') return;
                const parsed = JSON.parse(dataPayload);
                pushChunk(parsed);
            }

            try {
                while (true) {
                    requestRecord.controller.signal.throwIfAborted();
                    const {value, done} = await reader.read();
                    if (done) break;
                    buffer += decoder.decode(value, {stream: true});
                    const lines = buffer.split(/\r?\n/);
                    buffer = lines.pop() ?? '';
                    for (const line of lines) {
                        if (line === '') {
                            dispatchSseEvent();
                            continue;
                        }
                        if (line.startsWith('data:')) {
                            eventLines.push(line.slice(5).trimStart());
                        }
                    }
                }
                buffer += decoder.decode();
                if (buffer.trim()) {
                    for (const line of buffer.split(/\r?\n/)) {
                        if (line.startsWith('data:')) {
                            eventLines.push(line.slice(5).trimStart());
                        }
                    }
                }
                dispatchSseEvent();
            } finally {
                try {
                    await reader.cancel();
                } catch {
                    // Ignore reader cleanup failure.
                }
            }

            return buildTerminalCompletionFromSse({
                id: responseId,
                model: responseModel,
                choicesState
            });
        }).catch(function streamFailed(error) {
            failure = requestRecord.controller.signal.aborted
                ? normalizeRoshiAbort(requestRecord.controller.signal.reason)
                : error;
            throw failure;
        }).finally(function closeSseStream() {
            complete = true;
            requestRecord.cleanup();
            flush();
        });
        requestRecord.result.catch(function suppressUnhandledRejection() {});

        function cancel(reason) {
            if (!complete) {
                requestRecord.controller.abort(normalizeRoshiAbort(reason));
            }
            return requestRecord.result.then(function ignoreSuccess() {}, function ignoreAbort() {});
        }

        return {
            result: requestRecord.result,
            cancel,
            [Symbol.asyncIterator]() {
                return {
                    next() {
                        if (requestRecord.controller.signal.aborted) {
                            return Promise.reject(failure ?? normalizeRoshiAbort(requestRecord.controller.signal.reason));
                        }
                        if (chunks.length) {
                            return Promise.resolve({value: chunks.shift(), done: false});
                        }
                        if (complete) {
                            return failure ? Promise.reject(failure) : Promise.resolve({value: undefined, done: true});
                        }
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

    async function countInputTokens(input = {}, {signal} = {}) {
        if (signal?.aborted) throw normalizeRoshiAbort(signal.reason);
        if (disposed || disposeOperation) {
            throw createRoshiError('The Roshi Model Manager provider is disposed.', 'ARCANE_AI_PROVIDER_DISPOSED');
        }
        if (state !== 'ready' || !activeEndpoint || !activeInferenceBase || !activeModelId) {
            throw createRoshiError('Load a model with Roshi Model Manager before counting tokens.', 'ARCANE_AI_MODEL_NOT_READY');
        }
        const targetModel = input.model ?? activeModelId;
        const targetEndpoint = createInferenceEndpointDescriptor(activeInferenceBase);
        if (is.string(input.text)) {
            return countTextTokens({
                text: input.text,
                model: targetModel,
                endpoint: targetEndpoint,
                fetch: fetchImpl,
                addSpecial: input.addSpecial,
                parseSpecial: input.parseSpecial,
                signal
            });
        }
        return countAssembledInputTokens({
            ...(input.payload ?? input),
            model: targetModel,
            endpoint: targetEndpoint,
            fetch: fetchImpl,
            ...(input.addSpecial !== undefined ? {addSpecial: input.addSpecial} : {}),
            ...(input.parseSpecial !== undefined ? {parseSpecial: input.parseSpecial} : {}),
            signal
        });
    }

    async function request({selection, operation = 'chat', payload = {}, signal} = {}) {
        if (signal?.aborted) throw normalizeRoshiAbort(signal.reason);
        if (disposed || disposeOperation) {
            throw createRoshiError('The Roshi Model Manager provider is disposed.', 'ARCANE_AI_PROVIDER_DISPOSED');
        }
        if (state !== 'ready' || !activeEndpoint || !activeInferenceBase || !activeModelId) {
            throw createRoshiError('Load a model with Roshi Model Manager before requesting inference.', 'ARCANE_AI_MODEL_NOT_READY');
        }
        if (operation !== 'chat' && operation !== 'stream') {
            throw createRoshiError(
                'Roshi Model Manager supports chat and stream operations.',
                'ARCANE_AI_PROVIDER_OPERATION_UNAVAILABLE'
            );
        }

        const maxInputTokens = validateMaxInputTokens(payload?.maxInputTokens);

        const controller = new AbortController();
        function onCallerAbort() {
            controller.abort(normalizeRoshiAbort(signal.reason));
        }
        signal?.addEventListener('abort', onCallerAbort, {once: true});
        if (signal?.aborted) onCallerAbort();

        const requestRecord = {
            controller,
            result: null,
            cleanup() {
                signal?.removeEventListener('abort', onCallerAbort);
                activeRequests.delete(requestRecord);
            }
        };
        activeRequests.add(requestRecord);

        const targetModel = payload?.model
            ?? (selection?.modelId && !isTaskSelection(selection, defaultTask) ? selection.modelId : activeModelId);
        const requestBody = {
            ...payload,
            model: targetModel,
            stream: operation === 'stream'
        };
        // Keep maxInputTokens strictly separate from max_tokens / maxTokens / maxOutputTokens.
        delete requestBody.maxInputTokens;
        const targetEndpoint = createInferenceEndpointDescriptor(activeInferenceBase);

        if (maxInputTokens !== null) {
            try {
                const accounting = await countAssembledInputTokens({
                    ...requestBody,
                    model: targetModel,
                    endpoint: targetEndpoint,
                    fetch: fetchImpl,
                    signal: controller.signal
                });
                enforceMaxInputTokens({
                    maxInputTokens,
                    count: accounting.count,
                    model: targetModel,
                    source: id,
                    accounting
                });
            } catch (error) {
                requestRecord.cleanup();
                throw error;
            }
        }

        if (operation === 'stream') {
            return openStreamRequest({requestBody, targetEndpoint, signal, requestRecord});
        }

        requestRecord.result = roshiRequestJson(targetEndpoint, '/v1/chat/completions', {
            method: 'POST',
            body: requestBody,
            signal: controller.signal,
            timeoutMs: is.finite(options.requestTimeoutMs) ? options.requestTimeoutMs : 300000,
            fetchImpl
        }).finally(requestRecord.cleanup);
        return await requestRecord.result;
    }

    async function unload({signal} = {}) {
        if (signal?.aborted) throw normalizeRoshiAbort(signal.reason);
        if (disposed) return status();
        if (unloadOperation) return await unloadOperation;

        state = 'unloading';
        const abortReason = normalizeRoshiAbort('Roshi Model Manager provider unloaded.');
        for (const pending of [...activeRequests]) {
            pending.controller.abort(abortReason);
        }
        unloadOperation = (async function performUnload() {
            await Promise.allSettled([...activeRequests].map(function awaitResult(entry) { return entry.result; }));
            await releaseActiveLease({signal});
            activeSelection = null;
            activeModelId = null;
            activeInstance = null;
            activeInferenceBase = null;
            state = 'unloaded';
            return status();
        })();
        try {
            return await unloadOperation;
        } finally {
            unloadOperation = null;
        }
    }

    async function dispose({signal} = {}) {
        if (disposeOperation) return await disposeOperation;
        disposed = true;
        const abortReason = normalizeRoshiAbort('Roshi Model Manager provider disposed.');
        for (const pending of [...activeRequests]) {
            pending.controller.abort(abortReason);
        }
        disposeOperation = (async function performDispose() {
            await Promise.allSettled([...activeRequests].map(function awaitResult(entry) { return entry.result; }));
            await releaseActiveLease({signal});
            activeSelection = null;
            activeModelId = null;
            activeInstance = null;
            activeInferenceBase = null;
            state = 'disposed';
            return status();
        })();
        return await disposeOperation;
    }

    return {
        protocol: AI_PROVIDER_PROTOCOL,
        role: 'llm',
        id,
        get localOnly() {
            return currentEndpointLocalOnly();
        },
        maxConcurrentRequests: 1,
        catalog() {
            return [...catalogCache];
        },
        inspect,
        status,
        load,
        request,
        countInputTokens,
        unload,
        dispose,
        discover,
        configure(nextOptions) {
            const snapshot = client.configure(nextOptions);
            activeEndpoint = null;
            return snapshot;
        },
        lastMemoryPlan() {
            return lastMemoryPlan ? {...lastMemoryPlan} : null;
        },
        activeLease() {
            return activeLease ? {...activeLease} : null;
        },
        client
    };
}

export const createRoshiModelManagerProvider = createRoshiModelsProvider;
export default createRoshiModelsProvider;

import Is from 'strong-type';
import {
    createRoshiError,
    normalizeRoshiAbort,
    probeRoshiEndpoints,
    resolveRoshiEndpointCandidates,
    roshiRequestBlob,
    roshiRequestJson
} from './roshi-http.mjs';

const is = new Is(false);

export const ROSHI_SPEECH_DEFAULT_URL = 'https://roshi.speech.local';
const AI_PROVIDER_PROTOCOL = 'arcane-ai-provider/2';
const AUTHORITY_PROTOCOL = 'arcane-ai-model-authority/1';

const DEFAULT_SPEECH_MODELS = Object.freeze([
    {id: 'fast', label: 'Kokoro-82M (Fast Local)'},
    {id: 'magpie', label: 'NVIDIA Magpie (Balanced)'},
    {id: 'quality', label: 'Qwen3-TTS (High Quality)'},
    {id: 'instant', label: 'System Instant Speech'}
]);

const VALID_SPEECH_FORMATS = new Set(['wav', 'mp3', 'ogg', 'flac', 'opus', 'm4a']);

function mapCatalogModels({profilesPayload, voicesPayload, providerId, localOnly}) {
    const byId = new Map();
    for (const preset of DEFAULT_SPEECH_MODELS) {
        byId.set(preset.id, {
            id: preset.id,
            label: preset.label,
            role: 'tts',
            providerId,
            localOnly,
            kind: 'engine-preset'
        });
    }

    const profiles = is.array(profilesPayload?.profiles) ? profilesPayload.profiles : [];
    for (const profile of profiles) {
        const name = is.string(profile) ? profile.trim() : is.string(profile?.name) ? profile.name.trim() : '';
        if (!name || byId.has(name)) continue;
        byId.set(name, {
            id: name,
            label: is.string(profile?.display_name) && profile.display_name.trim() ? profile.display_name.trim() : name,
            role: 'tts',
            providerId,
            localOnly,
            kind: 'voice-profile',
            metadata: is.object(profile) ? {...profile} : {name}
        });
    }

    const voices = is.array(voicesPayload?.voices) ? voicesPayload.voices : [];
    return {
        models: [...byId.values()],
        voices
    };
}

/**
 * Create a lightweight HTTP client for Roshi Speech supporting localhost
 * (`https://roshi.speech.local`) and clinic/home LAN hosts (`endpoints` / `lanUrl` + token).
 * @param {Record<string, unknown>} [options]
 */
export function createRoshiSpeechClient(options = {}) {
    if (!options || !is.object(options) || is.array(options)) {
        throw new TypeError('Roshi Speech client options must be an object.');
    }
    let currentOptions = {...options};
    let candidates = resolveRoshiEndpointCandidates(currentOptions, ROSHI_SPEECH_DEFAULT_URL);
    let activeEndpoint = null;
    const defaultTimeoutMs = is.finite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : 30000;
    const fetchImpl = options.fetch ?? globalThis.fetch;

    function configure(nextOptions = {}) {
        if (!nextOptions || !is.object(nextOptions) || is.array(nextOptions)) {
            throw new TypeError('Roshi Speech configure() options must be an object.');
        }
        currentOptions = {...currentOptions, ...nextOptions};
        candidates = resolveRoshiEndpointCandidates(currentOptions, ROSHI_SPEECH_DEFAULT_URL);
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
                firstFailure?.message || 'No reachable Roshi Speech endpoint was found on localhost or LAN.',
                firstFailure?.code || 'ROSHI_UNAVAILABLE',
                {probes: probe.probes}
            );
        }
        activeEndpoint = probe.selected;
        return activeEndpoint;
    }

    async function requestJsonWithSelected(path, reqOptions = {}) {
        const endpoint = await selectEndpoint({signal: reqOptions.signal, timeoutMs: reqOptions.probeTimeoutMs ?? 2500});
        return await roshiRequestJson(endpoint, path, {
            timeoutMs: defaultTimeoutMs,
            fetchImpl,
            ...reqOptions
        });
    }

    async function synthesize({
        input,
        text,
        model = 'fast',
        voice,
        responseFormat,
        response_format,
        speed,
        instructions,
        instruct,
        signal
    } = {}) {
        const content = is.string(input) ? input : text;
        if (!is.string(content) || !content.trim()) {
            throw new TypeError('Roshi Speech synthesize() requires nonempty input text.');
        }
        const format = (response_format ?? responseFormat ?? 'wav').toLowerCase();
        if (!VALID_SPEECH_FORMATS.has(format)) {
            throw createRoshiError(
                `Unsupported Roshi Speech response format "${format}".`,
                'ARCANE_AI_UNSUPPORTED_RESPONSE_FORMAT'
            );
        }
        const endpoint = await selectEndpoint({signal});
        const body = {
            model,
            input: content,
            response_format: format
        };
        if (is.string(voice) && voice.trim()) body.voice = voice.trim();
        if (speed !== undefined && speed !== null) body.speed = speed;
        const styleInstructions = instructions ?? instruct;
        if (is.string(styleInstructions) && styleInstructions.trim()) {
            body.instructions = styleInstructions.trim();
        }
        return await roshiRequestBlob(endpoint, '/v1/audio/speech', {
            method: 'POST',
            body,
            signal,
            timeoutMs: is.finite(options.requestTimeoutMs) ? options.requestTimeoutMs : 120000,
            fetchImpl
        });
    }

    function speakHost({
        text,
        profile,
        voice,
        speed,
        instructions,
        priority,
        signal
    } = {}) {
        if (!is.string(text) || !text.trim()) {
            throw new TypeError('Roshi Speech speakHost() requires nonempty text.');
        }
        const body = {text};
        if (is.string(profile) && profile.trim()) body.profile = profile.trim();
        if (is.string(voice) && voice.trim()) body.voice = voice.trim();
        if (speed !== undefined && speed !== null) body.speed = speed;
        if (is.string(instructions) && instructions.trim()) body.instructions = instructions.trim();
        if (is.string(priority) && priority.trim()) body.priority = priority.trim();
        return requestJsonWithSelected('/speak', {
            method: 'POST',
            body,
            signal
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
            return requestJsonWithSelected('/api/v1/health', {signal, timeoutMs});
        },
        status({signal} = {}) {
            return requestJsonWithSelected('/api/v1/status', {signal});
        },
        studioState({signal} = {}) {
            return requestJsonWithSelected('/api/v1/studio/state', {signal});
        },
        voices({signal} = {}) {
            return requestJsonWithSelected('/voices', {signal});
        },
        profiles({signal} = {}) {
            return requestJsonWithSelected('/api/v1/profiles', {signal});
        },
        synthesize,
        speakHost,
        stopHost({signal} = {}) {
            return requestJsonWithSelected('/stop', {method: 'POST', body: {}, signal});
        }
    };
}

/**
 * Create an `arcane-ai-provider/2` TTS provider backed by Roshi Speech (`POST /v1/audio/speech`)
 * over localhost (`https://roshi.speech.local`) or Bearer-authenticated LAN endpoints.
 * @param {Record<string, unknown>} [options]
 */
export function createRoshiSpeechProvider(options = {}) {
    if (!options || !is.object(options) || is.array(options)) {
        throw new TypeError('createRoshiSpeechProvider options must be an object.');
    }
    const id = is.string(options.id) && options.id.trim() ? options.id.trim() : 'roshi-speech';
    const defaultModelId = is.string(options.modelId) && options.modelId.trim() ? options.modelId.trim() : 'fast';
    const defaultVoice = is.string(options.voice) && options.voice.trim() ? options.voice.trim() : undefined;
    const defaultFormat = is.string(options.responseFormat) && options.responseFormat.trim()
        ? options.responseFormat.trim().toLowerCase()
        : 'wav';
    const maxConcurrentRequests = options.maxConcurrentRequests === undefined ? 2 : options.maxConcurrentRequests;
    if (!is.safeInteger(maxConcurrentRequests) || maxConcurrentRequests < 1) {
        throw new TypeError('createRoshiSpeechProvider maxConcurrentRequests must be a positive safe integer.');
    }

    const client = createRoshiSpeechClient(options);

    let state = 'unloaded';
    let disposed = false;
    let activeEndpoint = null;
    let activeModelId = defaultModelId;
    let lastStatus = null;
    let lastError = null;
    let catalogModels = DEFAULT_SPEECH_MODELS.map(function preset(item) {
        return {
            ...item,
            role: 'tts',
            providerId: id,
            localOnly: client.snapshot().localOnly
        };
    });
    let voicesCache = [];
    let unloadOperation = null;
    let disposeOperation = null;
    const activeRequests = new Set();

    function currentLocalOnly() {
        if (is.boolean(options.localOnly)) return options.localOnly;
        if (activeEndpoint) return activeEndpoint.localOnly;
        return client.snapshot().localOnly;
    }

    async function refreshCatalog({signal} = {}) {
        if (signal?.aborted) throw normalizeRoshiAbort(signal.reason);
        const endpoint = await client.selectEndpoint({signal, forceProbe: true});
        activeEndpoint = endpoint;
        const [statusPayload, profilesPayload, voicesPayload] = await Promise.all([
            client.status({signal}).catch(function ignoreStatus() { return null; }),
            client.profiles({signal}).catch(function ignoreProfiles() { return null; }),
            client.voices({signal}).catch(function ignoreVoices() { return null; })
        ]);
        lastStatus = statusPayload;
        const mapped = mapCatalogModels({
            profilesPayload,
            voicesPayload,
            providerId: id,
            localOnly: endpoint.localOnly
        });
        catalogModels = mapped.models;
        voicesCache = mapped.voices;
        return {models: [...catalogModels], voices: [...voicesCache], status: statusPayload};
    }

    function status() {
        return {
            state: disposed ? 'disposed' : state,
            loaded: !disposed && state === 'ready',
            busy: state === 'loading' || activeRequests.size > 0,
            modelId: activeModelId,
            endpointUrl: activeEndpoint?.url ?? null,
            localOnly: currentLocalOnly(),
            voices: [...voicesCache],
            daemonStatus: lastStatus,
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
                message: 'The Roshi Speech provider is disposed.'
            };
        }
        const selectedModel = is.string(selection?.modelId) && selection.modelId.trim()
            ? selection.modelId.trim()
            : defaultModelId;
        try {
            const endpoint = await client.selectEndpoint({signal, forceProbe: true});
            activeEndpoint = endpoint;
            await refreshCatalog({signal});
            return {
                available: true,
                authority: {
                    protocol: AUTHORITY_PROTOCOL,
                    providerId: id,
                    modelId: selectedModel,
                    role: 'tts',
                    localOnly: endpoint.localOnly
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
        const selection = arg.selection;

        if (signal?.aborted) throw normalizeRoshiAbort(signal.reason);
        if (disposed || disposeOperation) {
            throw createRoshiError('The Roshi Speech provider is disposed.', 'ARCANE_AI_PROVIDER_DISPOSED');
        }
        if (unloadOperation) {
            await unloadOperation.catch(function ignoreUnload() {});
        }
        state = 'loading';
        lastError = null;
        try {
            progress?.({phase: 'loading', modelId: selection?.modelId ?? activeModelId});
            await refreshCatalog({signal});
            if (signal?.aborted) throw normalizeRoshiAbort(signal.reason);
            if (is.string(selection?.modelId) && selection.modelId.trim()) {
                activeModelId = selection.modelId.trim();
            }
            state = 'ready';
            const readyStatus = status();
            progress?.({phase: 'ready', modelId: activeModelId, status: readyStatus});
            return {
                authority: {
                    protocol: AUTHORITY_PROTOCOL,
                    providerId: id,
                    modelId: activeModelId,
                    role: 'tts',
                    localOnly: currentLocalOnly()
                },
                status: readyStatus
            };
        } catch (error) {
            if (signal?.aborted || error?.name === 'AbortError') {
                state = 'unloaded';
                throw normalizeRoshiAbort(error);
            }
            lastError = error;
            state = 'error';
            throw error;
        }
    }

    async function request(context = {}) {
        const {signal, role = 'tts', operation = 'synthesize', payload = {}, selection} = context ?? {};
        if (signal?.aborted) throw normalizeRoshiAbort(signal.reason);
        if (disposed || disposeOperation) {
            throw createRoshiError('The Roshi Speech provider is disposed.', 'ARCANE_AI_PROVIDER_DISPOSED');
        }
        if (role !== 'tts' || operation !== 'synthesize') {
            throw createRoshiError('Roshi Speech supports only TTS synthesis.', 'ARCANE_AI_PROVIDER_OPERATION_UNAVAILABLE');
        }
        if (state !== 'ready' || unloadOperation) {
            throw createRoshiError('Load the Roshi Speech provider before requesting synthesis.', 'ARCANE_AI_NOT_READY');
        }
        if (!is.string(payload?.input) || !payload.input.trim()) {
            throw new TypeError('Roshi Speech input must be a nonempty string.');
        }

        const requestedFormat = payload.responseFormat === undefined || payload.responseFormat === 'provider-native'
            ? defaultFormat
            : String(payload.responseFormat).trim().toLowerCase();
        if (!VALID_SPEECH_FORMATS.has(requestedFormat)) {
            throw createRoshiError(
                `Roshi Speech does not support response format "${requestedFormat}".`,
                'ARCANE_AI_UNSUPPORTED_RESPONSE_FORMAT'
            );
        }
        if (payload.speed !== undefined && (!is.finite(payload.speed) || payload.speed <= 0)) {
            throw createRoshiError('Roshi Speech speed must be a finite positive number.', 'ARCANE_AI_TTS_SPEED_INVALID');
        }

        const controller = new AbortController();
        function onCallerAbort() {
            controller.abort(normalizeRoshiAbort(signal.reason));
        }
        signal?.addEventListener('abort', onCallerAbort, {once: true});
        if (signal?.aborted) onCallerAbort();

        const requestRecord = {
            controller,
            promise: null,
            cleanup() {
                signal?.removeEventListener('abort', onCallerAbort);
                activeRequests.delete(requestRecord);
            }
        };
        activeRequests.add(requestRecord);

        const targetModel = is.string(payload.model) && payload.model.trim()
            ? payload.model.trim()
            : is.string(selection?.modelId) && selection.modelId.trim()
                ? selection.modelId.trim()
                : activeModelId;
        const targetVoice = is.string(payload.voice) && payload.voice.trim()
            ? payload.voice.trim()
            : defaultVoice;

        requestRecord.promise = client.synthesize({
            input: payload.input,
            model: targetModel,
            voice: targetVoice,
            responseFormat: requestedFormat,
            speed: payload.speed,
            instructions: payload.instructions ?? payload.instruct,
            signal: controller.signal
        }).finally(requestRecord.cleanup);

        return await requestRecord.promise;
    }

    async function unload({signal} = {}) {
        if (signal?.aborted) throw normalizeRoshiAbort(signal.reason);
        if (disposed) return status();
        if (unloadOperation) return await unloadOperation;

        state = 'unloading';
        const reason = normalizeRoshiAbort('Roshi Speech provider unloaded.');
        for (const entry of [...activeRequests]) {
            entry.controller.abort(reason);
        }
        unloadOperation = Promise.allSettled(
            [...activeRequests].map(function awaitEntry(entry) { return entry.promise; })
        ).then(function resetSpeechState() {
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
        const reason = normalizeRoshiAbort('Roshi Speech provider disposed.');
        for (const entry of [...activeRequests]) {
            entry.controller.abort(reason);
        }
        disposeOperation = Promise.allSettled(
            [...activeRequests].map(function awaitEntry(entry) { return entry.promise; })
        ).then(function finalized() {
            state = 'disposed';
            return status();
        });
        return await disposeOperation;
    }

    return {
        protocol: AI_PROVIDER_PROTOCOL,
        role: 'tts',
        id,
        get localOnly() {
            return currentLocalOnly();
        },
        maxConcurrentRequests,
        catalog() {
            return [...catalogModels];
        },
        inspect,
        status,
        load,
        request,
        unload,
        dispose,
        refreshCatalog,
        configure(nextOptions) {
            const snapshot = client.configure(nextOptions);
            activeEndpoint = null;
            return snapshot;
        },
        speakHost: client.speakHost,
        stopHost: client.stopHost,
        client
    };
}

export default createRoshiSpeechProvider;

import Is from 'strong-type';

const is = new Is(false);

const DEFAULT_ROSHI_LOCAL_SUFFIX = '.local';
const IPV4_LOOPBACK_PREFIX = '127.';

/**
 * Create a structured Roshi HTTP error without leaking bearer credentials.
 * @param {string} message
 * @param {string} code
 * @param {Record<string, unknown>} [details]
 * @returns {Error}
 */
export function createRoshiError(message, code, details = {}) {
    const error = details.cause === undefined
        ? new Error(message)
        : new Error(message, {cause: details.cause});
    error.name = code === 'ARCANE_AI_REQUEST_ABORTED' ? 'AbortError' : 'RoshiHttpError';
    error.code = code;
    for (const [key, value] of Object.entries(details)) {
        if (key === 'cause' || key === 'token' || key === 'authorization' || value === undefined) {
            continue;
        }
        error[key] = value;
    }
    return error;
}

/**
 * Normalize an abort reason to an Error instance matching Arcane AI conventions.
 * @param {unknown} reason
 * @param {string} [fallbackMessage]
 * @returns {Error}
 */
export function normalizeRoshiAbort(reason, fallbackMessage = 'The Roshi operation was cancelled.') {
    if (reason instanceof Error) {
        if (!reason.code) reason.code = 'ARCANE_AI_REQUEST_ABORTED';
        return reason;
    }
    const message = is.string(reason) && reason.trim() ? reason.trim() : fallbackMessage;
    return createRoshiError(message, 'ARCANE_AI_REQUEST_ABORTED');
}

/**
 * Validate and normalize a Roshi daemon or LAN base URL.
 * Bare hostnames or IP[:port] strings default to HTTPS unless a scheme is supplied.
 * @param {string} [input]
 * @param {string} [defaultUrl]
 * @returns {string}
 */
export function normalizeRoshiBaseUrl(input, defaultUrl) {
    const raw = input === undefined || input === null ? defaultUrl : input;
    if (!is.string(raw) || !raw.trim()) {
        throw new TypeError('Roshi baseUrl must be a nonempty HTTP or HTTPS URL.');
    }
    const trimmed = raw.trim().replace(/\/+$/, '');
    const candidate = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)
        ? trimmed
        : `https://${trimmed}`;
    let parsed;
    try {
        parsed = new URL(candidate);
    } catch (error) {
        throw new TypeError(`Invalid Roshi base URL "${trimmed}": ${error.message}`);
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        throw new TypeError(`Unsupported Roshi URL protocol "${parsed.protocol}"; expected http: or https:.`);
    }
    if (parsed.username || parsed.password) {
        throw new TypeError('Roshi URLs must not embed credentials; pass token or getToken instead.');
    }
    parsed.hash = '';
    const pathname = parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/+$/, '');
    return `${parsed.origin}${pathname}`;
}

/**
 * Extract the normalized lowercase hostname from a URL string.
 * @param {string} urlString
 * @returns {string}
 */
export function extractRoshiHostname(urlString) {
    try {
        return new URL(urlString).hostname.replace(/^\[|\]$/g, '').toLowerCase();
    } catch {
        return '';
    }
}

/**
 * Determine whether a hostname refers strictly to the local loopback interface.
 * @param {string} hostname
 * @returns {boolean}
 */
export function isLoopbackHostname(hostname) {
    if (!is.string(hostname) || !hostname) return false;
    const normalized = hostname.replace(/^\[|\]$/g, '').toLowerCase();
    return normalized === 'localhost'
        || normalized.endsWith('.localhost')
        || normalized.startsWith(IPV4_LOOPBACK_PREFIX)
        || normalized === '::1';
}

/**
 * Infer whether a normalized Roshi URL should report localOnly: true by default.
 * Loopback and `.local` hostnames default to true; explicit LAN IPs or external
 * DNS hostnames default to false unless overridden by the caller.
 * @param {string} urlString
 * @param {boolean} [explicitLocalOnly]
 * @returns {boolean}
 */
export function inferRoshiLocalOnly(urlString, explicitLocalOnly) {
    if (is.boolean(explicitLocalOnly)) {
        return explicitLocalOnly;
    }
    if (explicitLocalOnly !== undefined) {
        throw new TypeError('localOnly must be a boolean when provided.');
    }
    const hostname = extractRoshiHostname(urlString);
    if (!hostname) return false;
    return isLoopbackHostname(hostname) || hostname.endsWith(DEFAULT_ROSHI_LOCAL_SUFFIX);
}

/**
 * Resolve an in-memory Bearer token without exposing secret values on public objects.
 * @param {string | (() => string | Promise<string>) | null | undefined} tokenOrGetter
 * @returns {() => Promise<string | null>}
 */
function createTokenResolver(tokenOrGetter) {
    if (tokenOrGetter === undefined || tokenOrGetter === null) {
        return async function resolveEmptyToken() {
            return null;
        };
    }
    if (is.function(tokenOrGetter)) {
        return async function resolveCallbackToken() {
            const value = await tokenOrGetter();
            if (value === undefined || value === null) return null;
            if (!is.string(value)) {
                throw new TypeError('Roshi getToken() must return a string or null.');
            }
            const trimmed = value.trim();
            return trimmed || null;
        };
    }
    if (is.string(tokenOrGetter)) {
        const trimmed = tokenOrGetter.trim();
        return async function resolveStaticToken() {
            return trimmed || null;
        };
    }
    throw new TypeError('Roshi token must be a string, function, null, or undefined.');
}

/**
 * Parse a flexible local or LAN endpoint input (URL string, pairing URI, or config record)
 * into a safe normalized endpoint descriptor with non-enumerable token resolution.
 * @param {string | Record<string, unknown>} input
 * @param {{ defaultUrl?: string, fallbackToken?: string | (() => string | Promise<string>), localOnly?: boolean }} [defaults]
 * @returns {{
 *   url: string,
 *   origin: string,
 *   hostname: string,
 *   localOnly: boolean,
 *   loopback: boolean,
 *   label: string,
 *   inferenceUrl: string | null,
 *   inferenceProxyPath: string,
 *   readToken: () => Promise<string | null>
 * }}
 */
export function parseRoshiConnectionInput(input, defaults = {}) {
    const {defaultUrl, fallbackToken, localOnly: fallbackLocalOnly} = defaults;
    let rawUrl;
    let rawToken = fallbackToken;
    let explicitLocalOnly = fallbackLocalOnly;
    let label = '';
    let inferenceUrl = null;
    let inferenceProxyPath = '/v1';

    if (is.string(input)) {
        const trimmed = input.trim();
        if (trimmed.startsWith('{')) {
            let parsed;
            try {
                parsed = JSON.parse(trimmed);
            } catch (error) {
                throw new TypeError(`Invalid JSON Roshi endpoint specification: ${error.message}`);
            }
            return parseRoshiConnectionInput(parsed, defaults);
        }
        // Support convenience pairing fragments like https://192.168.1.50#token=... without mutating stored URLs.
        const candidateUrl = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed) ? trimmed : `https://${trimmed}`;
        try {
            const parsedUrl = new URL(candidateUrl);
            if (parsedUrl.hash) {
                const fragmentParams = new URLSearchParams(parsedUrl.hash.slice(1));
                const fragmentToken = fragmentParams.get('token') ?? fragmentParams.get('bearer');
                if (fragmentToken && rawToken === undefined) {
                    rawToken = fragmentToken;
                }
            }
            if (parsedUrl.searchParams.has('token') && rawToken === undefined) {
                rawToken = parsedUrl.searchParams.get('token');
                parsedUrl.searchParams.delete('token');
            }
            parsedUrl.hash = '';
            rawUrl = parsedUrl.toString();
        } catch {
            rawUrl = trimmed;
        }
    } else if (input && is.object(input) && !is.array(input)) {
        rawUrl = input.baseUrl ?? input.url;
        if (input.getToken !== undefined) rawToken = input.getToken;
        else if (input.token !== undefined) rawToken = input.token;
        else if (input.bearerToken !== undefined) rawToken = input.bearerToken;
        if (input.localOnly !== undefined) explicitLocalOnly = input.localOnly;
        if (is.string(input.label)) label = input.label.trim();
        if (input.inferenceUrl !== undefined && input.inferenceUrl !== null) {
            inferenceUrl = normalizeRoshiBaseUrl(input.inferenceUrl);
        }
        if (is.string(input.inferenceProxyPath) && input.inferenceProxyPath.trim()) {
            inferenceProxyPath = '/' + input.inferenceProxyPath.trim().replace(/^\/+|\/+$/g, '');
        }
    } else if (input === undefined || input === null) {
        rawUrl = defaultUrl;
    } else {
        throw new TypeError('Roshi endpoint configuration must be a URL string or configuration object.');
    }

    const url = normalizeRoshiBaseUrl(rawUrl, defaultUrl);
    const parsed = new URL(url);
    const hostname = extractRoshiHostname(url);
    const loopback = isLoopbackHostname(hostname);
    const localOnly = inferRoshiLocalOnly(url, explicitLocalOnly);
    const readToken = createTokenResolver(rawToken);

    return {
        url,
        origin: parsed.origin,
        hostname,
        localOnly,
        loopback,
        label: label || (loopback || hostname.endsWith('.local') ? 'Local Roshi Host' : parsed.host),
        inferenceUrl,
        inferenceProxyPath,
        readToken
    };
}

/**
 * Resolve an ordered, deduplicated list of local and/or LAN endpoint descriptors.
 * Supports single baseUrl, explicit endpoints array, and mode ('auto' | 'local' | 'lan').
 * @param {Record<string, unknown>} [options]
 * @param {string} [defaultUrl]
 * @returns {Array<ReturnType<typeof parseRoshiConnectionInput>>}
 */
export function resolveRoshiEndpointCandidates(options = {}, defaultUrl) {
    if (!options || !is.object(options) || is.array(options)) {
        throw new TypeError('Roshi configuration must be an object.');
    }
    const mode = options.mode === undefined ? 'auto' : options.mode;
    if (mode !== 'auto' && mode !== 'local' && mode !== 'lan') {
        throw new TypeError('Roshi mode must be "auto", "local", or "lan".');
    }
    const sharedToken = options.getToken ?? options.token ?? options.bearerToken;
    const candidates = [];

    if (options.endpoints !== undefined) {
        if (!is.array(options.endpoints) || options.endpoints.length === 0) {
            throw new TypeError('Roshi endpoints must be a nonempty array.');
        }
        for (const item of options.endpoints) {
            candidates.push(parseRoshiConnectionInput(item, {
                defaultUrl,
                fallbackToken: sharedToken,
                localOnly: options.localOnly
            }));
        }
    }

    if (options.baseUrl !== undefined || options.url !== undefined || candidates.length === 0) {
        const primary = parseRoshiConnectionInput(
            {
                baseUrl: options.baseUrl ?? options.url ?? defaultUrl,
                inferenceUrl: options.inferenceUrl,
                inferenceProxyPath: options.inferenceProxyPath,
                label: options.label,
                localOnly: options.localOnly
            },
            {defaultUrl, fallbackToken: sharedToken}
        );
        if (!candidates.some(function sameUrl(entry) { return entry.url === primary.url; })) {
            candidates.unshift(primary);
        }
    }

    if (options.lanUrl !== undefined && options.lanUrl !== null && options.lanUrl !== '') {
        const lanEntry = parseRoshiConnectionInput(
            {
                baseUrl: options.lanUrl,
                token: options.lanToken ?? sharedToken,
                getToken: options.getLanToken,
                inferenceUrl: options.lanInferenceUrl,
                label: options.lanLabel ?? 'LAN Roshi Host',
                localOnly: options.lanLocalOnly === undefined ? false : options.lanLocalOnly
            },
            {defaultUrl}
        );
        if (!candidates.some(function sameUrl(entry) { return entry.url === lanEntry.url; })) {
            if (mode === 'lan') candidates.unshift(lanEntry);
            else candidates.push(lanEntry);
        }
    }

    if (mode === 'local') {
        const localOnlyCandidates = candidates.filter(function isLocalEntry(entry) {
            return entry.localOnly;
        });
        return localOnlyCandidates.length ? localOnlyCandidates : candidates;
    }
    if (mode === 'lan') {
        const lanCandidates = candidates.filter(function isLanEntry(entry) {
            return !entry.loopback && entry.url !== normalizeRoshiBaseUrl(defaultUrl);
        });
        return lanCandidates.length ? lanCandidates : candidates;
    }
    return candidates;
}

/**
 * Join a normalized Roshi base URL with an API path and optional query parameters.
 * @param {string} baseUrl
 * @param {string} path
 * @param {Record<string, unknown>} [query]
 * @returns {string}
 */
export function buildRoshiUrl(baseUrl, path, query) {
    const cleanBase = normalizeRoshiBaseUrl(baseUrl);
    const cleanPath = path.startsWith('/') ? path : `/${path}`;
    const url = new URL(`${cleanBase}${cleanPath}`);
    if (query && is.object(query)) {
        for (const [key, value] of Object.entries(query)) {
            if (value === undefined || value === null || value === '') continue;
            url.searchParams.set(key, String(value));
        }
    }
    return url.toString();
}

function combineSignals(signal, timeoutMs) {
    if (!signal && !(is.finite(timeoutMs) && timeoutMs > 0)) {
        return {signal: undefined, cleanup() {}, isTimedOut() { return false; }};
    }
    const controller = new AbortController();
    let timedOut = false;
    let timer = null;

    function onCallerAbort() {
        controller.abort(normalizeRoshiAbort(signal.reason));
    }

    if (signal) {
        if (signal.aborted) {
            controller.abort(normalizeRoshiAbort(signal.reason));
            return {signal: controller.signal, cleanup() {}, isTimedOut() { return false; }};
        }
        signal.addEventListener('abort', onCallerAbort, {once: true});
    }

    if (is.finite(timeoutMs) && timeoutMs > 0) {
        timer = setTimeout(function abortOnRoshiTimeout() {
            timedOut = true;
            controller.abort(createRoshiError(
                `Roshi request timed out after ${timeoutMs}ms.`,
                'ROSHI_TIMEOUT',
                {timeoutMs}
            ));
        }, timeoutMs);
        if (is.function(timer?.unref)) {
            timer.unref();
        }
    }

    return {
        signal: controller.signal,
        isTimedOut() { return timedOut; },
        cleanup() {
            if (timer !== null) clearTimeout(timer);
            signal?.removeEventListener('abort', onCallerAbort);
        }
    };
}

function mapNetworkFailure(error, endpointUrl, callerSignal, timedOut) {
    if (callerSignal?.aborted) {
        return normalizeRoshiAbort(callerSignal.reason);
    }
    if (timedOut) {
        return error instanceof Error && error.code === 'ROSHI_TIMEOUT'
            ? error
            : createRoshiError(`Roshi request to ${endpointUrl} timed out.`, 'ROSHI_TIMEOUT', {
                endpoint: endpointUrl,
                cause: error
            });
    }
    if (error?.name === 'AbortError') {
        return normalizeRoshiAbort(error);
    }
    return createRoshiError(
        `Unable to reach Roshi endpoint at ${endpointUrl} (service offline, blocked by browser CORS/Mixed Content policy, or LAN CA certificate untrusted).`,
        'ROSHI_UNAVAILABLE',
        {
            endpoint: endpointUrl,
            corsOrNetwork: true,
            cause: error
        }
    );
}

/**
 * Execute an HTTP request against a Roshi endpoint descriptor, returning the raw Response.
 * @param {ReturnType<typeof parseRoshiConnectionInput>} endpoint
 * @param {string} pathOrUrl
 * @param {Record<string, unknown>} [options]
 * @returns {Promise<Response>}
 */
export async function roshiFetchResponse(endpoint, pathOrUrl, options = {}) {
    const {
        method = 'GET',
        body,
        query,
        signal,
        timeoutMs = 15000,
        fetchImpl = globalThis.fetch,
        keepalive = false,
        headers: extraHeaders = {}
    } = options;
    if (!is.function(fetchImpl)) {
        throw createRoshiError('Fetch API is unavailable in this environment.', 'ROSHI_FETCH_UNAVAILABLE');
    }
    if (signal?.aborted) {
        throw normalizeRoshiAbort(signal.reason);
    }
    const targetUrl = /^https?:\/\//i.test(pathOrUrl)
        ? pathOrUrl
        : buildRoshiUrl(endpoint.url, pathOrUrl, query);

    const headers = new Headers(extraHeaders);
    const token = await endpoint.readToken();
    if (signal?.aborted) {
        throw normalizeRoshiAbort(signal.reason);
    }
    if (token && !headers.has('authorization')) {
        headers.set('Authorization', `Bearer ${token}`);
    }

    let requestBody = body;
    if (body !== undefined && body !== null && !is.string(body) && !(body instanceof Uint8Array) && !(body instanceof ArrayBuffer)) {
        if (!headers.has('content-type')) {
            headers.set('Content-Type', 'application/json');
        }
        requestBody = JSON.stringify(body);
    }

    const combined = combineSignals(signal, timeoutMs);
    try {
        const response = await fetchImpl(targetUrl, {
            method,
            headers,
            ...(requestBody !== undefined ? {body: requestBody} : {}),
            ...(combined.signal ? {signal: combined.signal} : {}),
            ...(keepalive ? {keepalive: true} : {})
        });
        if (response.status === 401 || response.status === 403) {
            let detail = '';
            try {
                const text = await response.text();
                if (text) {
                    const parsed = JSON.parse(text);
                    detail = parsed?.error || parsed?.message || '';
                }
            } catch {
                // Keep auth error clean even if error payload is non-JSON.
            }
            throw createRoshiError(
                detail || `Authentication failed at ${endpoint.url} (HTTP ${response.status}). Provide a valid Bearer token or enable intranet sharing.`,
                'ROSHI_AUTH_REQUIRED',
                {status: response.status, endpoint: endpoint.url}
            );
        }
        return response;
    } catch (error) {
        if (error?.code === 'ROSHI_AUTH_REQUIRED') throw error;
        throw mapNetworkFailure(error, endpoint.url, signal, combined.isTimedOut());
    } finally {
        combined.cleanup();
    }
}

/**
 * Execute a JSON HTTP request against a Roshi endpoint descriptor.
 * Preserves structured error metadata including `memory_plan` for tight VRAM responses.
 * @param {ReturnType<typeof parseRoshiConnectionInput>} endpoint
 * @param {string} pathOrUrl
 * @param {Record<string, unknown>} [options]
 * @returns {Promise<any>}
 */
export async function roshiRequestJson(endpoint, pathOrUrl, options = {}) {
    const response = await roshiFetchResponse(endpoint, pathOrUrl, {
        ...options,
        headers: {
            Accept: 'application/json',
            ...(options.headers ?? {})
        }
    });
    const text = await response.text();
    let payload = null;
    if (text) {
        try {
            payload = JSON.parse(text);
        } catch (error) {
            if (response.ok) {
                throw createRoshiError(
                    `Roshi endpoint ${endpoint.url} returned invalid JSON: ${error.message}`,
                    'ROSHI_INVALID_RESPONSE',
                    {status: response.status, endpoint: endpoint.url, cause: error}
                );
            }
        }
    }
    if (!response.ok) {
        const message = payload?.error || payload?.message || `Roshi request failed with HTTP ${response.status}.`;
        const isInsufficientVram = payload?.status === 'insufficient_vram' || payload?.memory_plan?.fits_now === false;
        throw createRoshiError(
            message,
            isInsufficientVram ? 'ROSHI_INSUFFICIENT_VRAM' : 'ROSHI_HTTP_ERROR',
            {
                status: response.status,
                endpoint: endpoint.url,
                responseBody: payload,
                ...(payload?.memory_plan ? {memoryPlan: payload.memory_plan} : {})
            }
        );
    }
    return payload;
}

/**
 * Execute a binary fetch (for audio synthesis responses) against a Roshi endpoint descriptor.
 * @param {ReturnType<typeof parseRoshiConnectionInput>} endpoint
 * @param {string} pathOrUrl
 * @param {Record<string, unknown>} [options]
 * @returns {Promise<Blob>}
 */
export async function roshiRequestBlob(endpoint, pathOrUrl, options = {}) {
    const response = await roshiFetchResponse(endpoint, pathOrUrl, options);
    if (!response.ok) {
        let detail = `Roshi binary request failed with HTTP ${response.status}.`;
        try {
            const text = await response.text();
            if (text) {
                const parsed = JSON.parse(text);
                detail = parsed?.error || parsed?.message || detail;
            }
        } catch {
            // Preserve HTTP status fallback if response was not JSON.
        }
        throw createRoshiError(detail, 'ROSHI_HTTP_ERROR', {
            status: response.status,
            endpoint: endpoint.url
        });
    }
    return await response.blob();
}

/**
 * Probe ordered local/LAN Roshi endpoints non-blockingly and return the first reachable
 * endpoint alongside full candidate diagnostics.
 * @param {Array<ReturnType<typeof parseRoshiConnectionInput>>} candidates
 * @param {string} healthPath
 * @param {{ signal?: AbortSignal, timeoutMs?: number, fetchImpl?: typeof fetch }} [options]
 * @returns {Promise<{
 *   reachable: boolean,
 *   selected: ReturnType<typeof parseRoshiConnectionInput> | null,
 *   health: any,
 *   probes: Array<{ url: string, label: string, localOnly: boolean, ok: boolean, status?: number, code?: string, message?: string, health?: any }>
 * }>}
 */
export async function probeRoshiEndpoints(candidates, healthPath = '/api/v1/health', options = {}) {
    const {signal, timeoutMs = 2500, fetchImpl} = options;
    const probes = [];
    let selected = null;
    let selectedHealth = null;

    for (const candidate of candidates) {
        if (signal?.aborted) {
            throw normalizeRoshiAbort(signal.reason);
        }
        try {
            const health = await roshiRequestJson(candidate, healthPath, {
                method: 'GET',
                signal,
                timeoutMs,
                fetchImpl
            });
            const entry = {
                url: candidate.url,
                label: candidate.label,
                localOnly: candidate.localOnly,
                ok: true,
                status: 200,
                health
            };
            probes.push(entry);
            if (!selected) {
                selected = candidate;
                selectedHealth = health;
            }
        } catch (error) {
            if (signal?.aborted) {
                throw normalizeRoshiAbort(signal.reason);
            }
            probes.push({
                url: candidate.url,
                label: candidate.label,
                localOnly: candidate.localOnly,
                ok: false,
                status: error.status ?? null,
                code: error.code ?? 'ROSHI_UNAVAILABLE',
                message: error.message
            });
        }
    }

    return {
        reachable: selected !== null,
        selected,
        health: selectedHealth,
        probes
    };
}

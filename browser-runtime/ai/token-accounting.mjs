import Is from 'strong-type';

const is = new Is(false);

export const TOKEN_ACCOUNTING_ERROR_CODES = {
    maxInputTokensInvalid: 'ARCANE_AI_MAX_INPUT_TOKENS_INVALID',
    tokenCountUnsupported: 'ARCANE_AI_TOKEN_COUNT_UNSUPPORTED',
    tokenCountUnavailable: 'ARCANE_AI_TOKEN_COUNT_UNAVAILABLE',
    inputTokenLimitExceeded: 'ARCANE_AI_INPUT_TOKEN_LIMIT_EXCEEDED',
    requestAborted: 'ARCANE_AI_REQUEST_ABORTED'
};

const ENCODING_LOADERS = {
    o200k_harmony: function loadO200kHarmony() {
        return import('gpt-tokenizer/encoding/o200k_harmony');
    },
    o200k_base: function loadO200kBase() {
        return import('gpt-tokenizer/encoding/o200k_base');
    },
    cl100k_base: function loadCl100kBase() {
        return import('gpt-tokenizer/encoding/cl100k_base');
    },
    p50k_base: function loadP50kBase() {
        return import('gpt-tokenizer/encoding/p50k_base');
    },
    r50k_base: function loadR50kBase() {
        return import('gpt-tokenizer/encoding/r50k_base');
    }
};

function tokenError(message, code, details = {}) {
    const error = details.cause === undefined
        ? new Error(message)
        : new Error(message, {cause: details.cause});
    error.name = code === TOKEN_ACCOUNTING_ERROR_CODES.requestAborted ? 'AbortError' : 'ArcaneTokenAccountingError';
    error.code = code;
    for (const [key, value] of Object.entries(details)) {
        if (key === 'cause' || key === 'token' || key === 'authorization' || value === undefined) continue;
        error[key] = value;
    }
    return error;
}

function normalizeAbort(reason) {
    if (reason instanceof Error && reason.code === TOKEN_ACCOUNTING_ERROR_CODES.requestAborted) {
        return reason;
    }
    const message = reason instanceof Error && reason.message
        ? reason.message
        : is.string(reason) && reason.trim()
            ? reason.trim()
            : 'The token accounting operation was cancelled.';
    return tokenError(message, TOKEN_ACCOUNTING_ERROR_CODES.requestAborted, {cause: reason});
}

function assertAbortSignal(signal) {
    if (signal === null || signal === undefined) return;
    if (!is.object(signal)
        || !is.boolean(signal.aborted)
        || !is.function(signal.addEventListener)
        || !is.function(signal.removeEventListener)) {
        throw new TypeError('Token accounting signal must be an AbortSignal.');
    }
}

function throwIfAborted(signal) {
    if (signal?.aborted) {
        throw normalizeAbort(signal.reason);
    }
}

function stripProviderPrefix(modelName) {
    const trimmed = modelName.trim().toLowerCase();
    if (trimmed.startsWith('openai/')) return trimmed.slice('openai/'.length);
    if (trimmed.startsWith('openai-')) return trimmed.slice('openai-'.length);
    return trimmed;
}

/**
 * Resolve the exact `gpt-tokenizer` BPE encoding name for supported OpenAI and
 * GPT-OSS model identifiers (including `openai-` / `openai/` aliases).
 * Returns `null` when no exact local BPE encoding is guaranteed; callers must
 * not substitute a heuristic or default encoding for non-matching models.
 */
export function resolveTokenEncoding(model) {
    if (!is.string(model)) return null;
    const raw = model.trim().toLowerCase();
    if (!raw) return null;
    const normalized = stripProviderPrefix(raw);

    // GPT-OSS 20B / 120B (and variants) use o200k_harmony.
    if (normalized === 'gpt-oss-20b'
        || normalized === 'gpt-oss-120b'
        || normalized.startsWith('gpt-oss-')) {
        return 'o200k_harmony';
    }

    // Modern OpenAI GPT-5, GPT-4.1, GPT-4o, and o-series models use o200k_base.
    if (/^(?:gpt-5|gpt-4\.1|gpt-4o|o1|o3|o4)(?:$|[-.:])/u.test(normalized)
        || /^(?:ft:)?(?:gpt-5|gpt-4\.1|gpt-4o|o1|o3|o4)(?:$|[-.:])/u.test(normalized)) {
        return 'o200k_base';
    }

    // GPT-4, GPT-3.5-turbo, and text-embedding-3 / ada-002 use cl100k_base.
    if (/^(?:gpt-4|gpt-3\.5-turbo|gpt-35-turbo|text-embedding-3-|text-embedding-ada-002)(?:$|[-.:])/u.test(normalized)
        || /^(?:ft:)?(?:gpt-4|gpt-3\.5-turbo|gpt-35-turbo)(?:$|[-.:])/u.test(normalized)) {
        return 'cl100k_base';
    }

    // Legacy completions tokenizers when explicitly named.
    if (normalized === 'text-davinci-002'
        || normalized === 'text-davinci-003'
        || normalized === 'code-davinci-002'
        || normalized === 'code-davinci-001'
        || normalized === 'code-cushman-001') {
        return 'p50k_base';
    }
    if (normalized === 'gpt2'
        || normalized === 'gpt-2'
        || normalized === 'davinci'
        || normalized === 'curie'
        || normalized === 'babbage'
        || normalized === 'ada') {
        return 'r50k_base';
    }

    return null;
}

/**
 * Validate an optional input-only maximum (`maxInputTokens`).
 * Returns `null` when omitted/null, or the exact positive safe integer.
 * Never conflates `maxInputTokens` with `maxTokens` or `maxOutputTokens`.
 */
export function validateMaxInputTokens(value) {
    if (value === undefined || value === null) return null;
    if (!is.safeInteger(value) || value < 1) {
        const error = new TypeError('maxInputTokens must be a positive safe integer.');
        error.code = TOKEN_ACCOUNTING_ERROR_CODES.maxInputTokensInvalid;
        throw error;
    }
    return value;
}

function validateNonNegativeTokenCount(value, source) {
    const count = is.object(value) && !is.array(value) ? value.count : value;
    if (!is.safeInteger(count) || count < 0) {
        throw tokenError(
            `The tokenizer (${source}) returned an invalid token count; no heuristic was substituted.`,
            TOKEN_ACCOUNTING_ERROR_CODES.tokenCountUnavailable,
            {source}
        );
    }
    return is.object(value) && !is.array(value)
        ? {...value, count}
        : {count};
}

function normalizeEndpoint(endpoint) {
    if (!endpoint) return null;
    if (is.string(endpoint)) {
        const clean = endpoint.trim().replace(/\/+$/u, '');
        if (!clean) return null;
        return {url: clean, readToken: async function noToken() { return null; }};
    }
    if (is.object(endpoint) && !is.array(endpoint) && is.string(endpoint.url) && endpoint.url.trim()) {
        return {
            url: endpoint.url.trim().replace(/\/+$/u, ''),
            readToken: is.function(endpoint.readToken)
                ? endpoint.readToken
                : async function noToken() { return null; }
        };
    }
    throw new TypeError('Token counting endpoint must be a URL string or an object with a url string.');
}

async function postEndpointJSON(endpoint, pathname, body, {headers: extraHeaders, fetchImpl, signal}) {
    throwIfAborted(signal);
    if (!is.function(fetchImpl)) {
        throw tokenError(
            'Fetch is unavailable for provider tokenizer requests.',
            TOKEN_ACCOUNTING_ERROR_CODES.tokenCountUnavailable,
            {endpoint: endpoint.url, pathname}
        );
    }
    const headers = new Headers(extraHeaders ?? {});
    if (!headers.has('content-type')) headers.set('content-type', 'application/json');
    if (!headers.has('accept')) headers.set('accept', 'application/json');
    const token = await endpoint.readToken();
    throwIfAborted(signal);
    if (token && !headers.has('authorization')) {
        headers.set('authorization', `Bearer ${token}`);
    }
    const targetUrl = `${endpoint.url}${pathname}`;
    let response;
    try {
        response = await fetchImpl(targetUrl, {
            method: 'POST',
            headers,
            body: JSON.stringify(body),
            ...(signal ? {signal} : {})
        });
    } catch (error) {
        if (signal?.aborted || error?.name === 'AbortError') {
            throw normalizeAbort(signal?.reason ?? error);
        }
        throw tokenError(
            `Unable to reach tokenizer endpoint ${pathname} at ${endpoint.url}. No character-length estimate was substituted.`,
            TOKEN_ACCOUNTING_ERROR_CODES.tokenCountUnavailable,
            {endpoint: endpoint.url, pathname, cause: error}
        );
    }
    throwIfAborted(signal);
    let rawText = '';
    try {
        rawText = await response.text();
    } catch (error) {
        if (signal?.aborted || error?.name === 'AbortError') {
            throw normalizeAbort(signal?.reason ?? error);
        }
        throw tokenError(
            `Tokenizer endpoint ${pathname} at ${endpoint.url} failed while reading response.`,
            TOKEN_ACCOUNTING_ERROR_CODES.tokenCountUnavailable,
            {endpoint: endpoint.url, pathname, status: response.status, cause: error}
        );
    }
    throwIfAborted(signal);
    let parsed = null;
    if (rawText) {
        try {
            parsed = JSON.parse(rawText);
        } catch (error) {
            if (response.ok) {
                throw tokenError(
                    `Tokenizer endpoint ${pathname} at ${endpoint.url} returned invalid JSON.`,
                    TOKEN_ACCOUNTING_ERROR_CODES.tokenCountUnavailable,
                    {endpoint: endpoint.url, pathname, status: response.status, cause: error}
                );
            }
        }
    }
    if (!response.ok) {
        const detail = parsed?.error?.message ?? parsed?.error ?? parsed?.message ?? '';
        throw tokenError(
            detail
                ? `Tokenizer endpoint ${pathname} returned HTTP ${response.status}: ${detail}`
                : `Tokenizer endpoint ${pathname} at ${endpoint.url} returned HTTP ${response.status}. Exact token counting is unavailable.`,
            TOKEN_ACCOUNTING_ERROR_CODES.tokenCountUnavailable,
            {endpoint: endpoint.url, pathname, status: response.status}
        );
    }
    return parsed;
}

/**
 * Count exact tokens for complete, unchanged document or response text.
 * Supports:
 * - explicit `tokenize` callback (for provider-owned tokenizers),
 * - `llama.cpp` / Roshi HTTP `/tokenize` `endpoint`,
 * - local pure-JS BPE via `gpt-tokenizer` for GPT-OSS 20B/120B (`o200k_harmony`)
 *   and recognized OpenAI models (`o200k_base`, `cl100k_base`, `p50k_base`, `r50k_base`).
 *
 * Provider request framing is explicitly outside `scope: 'text'`.
 * Retains zero input content, performs zero inference, supports `AbortSignal`,
 * and fails honestly when exact counting is unavailable (never substituting
 * character-length heuristics or truncating input).
 */
export async function countTextTokens({
    text,
    model,
    signal = null,
    tokenize = null,
    endpoint = null,
    headers,
    fetch: fetchImpl = globalThis.fetch,
    addSpecial = false,
    parseSpecial = false,
    allowedSpecial,
    disallowedSpecial
} = {}) {
    assertAbortSignal(signal);
    throwIfAborted(signal);
    if (!is.string(text)) {
        throw new TypeError('countTextTokens requires a text string.');
    }
    if (model !== undefined && model !== null && !is.string(model)) {
        throw new TypeError('countTextTokens model must be a string when provided.');
    }
    const normalizedModel = is.string(model) && model.trim() ? model.trim() : null;

    if (tokenize !== null && tokenize !== undefined) {
        if (!is.function(tokenize)) {
            throw new TypeError('countTextTokens tokenize callback must be a function.');
        }
        const raw = await tokenize({
            text,
            model: normalizedModel,
            signal,
            scope: 'text',
            addSpecial: Boolean(addSpecial),
            parseSpecial: Boolean(parseSpecial)
        });
        throwIfAborted(signal);
        const validated = validateNonNegativeTokenCount(raw, 'custom-tokenize');
        return {
            ...validated,
            count: validated.count,
            model: normalizedModel,
            tokenizer: validated.tokenizer ?? 'custom',
            scope: 'text',
            exact: true,
            providerFramingIncluded: false
        };
    }

    const resolvedEndpoint = normalizeEndpoint(endpoint);
    if (resolvedEndpoint) {
        const result = await postEndpointJSON(
            resolvedEndpoint,
            '/tokenize',
            {
                content: text,
                add_special: Boolean(addSpecial),
                parse_special: Boolean(parseSpecial),
                ...(normalizedModel ? {model: normalizedModel} : {})
            },
            {headers, fetchImpl, signal}
        );
        if (!is.array(result?.tokens)) {
            throw tokenError(
                `Tokenizer endpoint /tokenize at ${resolvedEndpoint.url} did not return a tokens array.`,
                TOKEN_ACCOUNTING_ERROR_CODES.tokenCountUnavailable,
                {endpoint: resolvedEndpoint.url, pathname: '/tokenize'}
            );
        }
        return {
            count: result.tokens.length,
            model: normalizedModel,
            tokenizer: 'llama.cpp',
            scope: 'text',
            exact: true,
            providerFramingIncluded: false
        };
    }

    if (!normalizedModel) {
        throw tokenError(
            'Exact text token counting requires a recognized model identifier or a tokenizer endpoint/callback. No character-length heuristic was substituted.',
            TOKEN_ACCOUNTING_ERROR_CODES.tokenCountUnsupported,
            {model: null, scope: 'text'}
        );
    }

    const encoding = resolveTokenEncoding(normalizedModel);
    if (!encoding) {
        throw tokenError(
            `Exact text token counting is unavailable for model "${normalizedModel}". Supply a provider/server tokenizer endpoint (such as llama.cpp /tokenize) or tokenize callback; no character-length heuristic was substituted.`,
            TOKEN_ACCOUNTING_ERROR_CODES.tokenCountUnsupported,
            {model: normalizedModel, scope: 'text'}
        );
    }

    if (text.length === 0) {
        return {
            count: 0,
            model: normalizedModel,
            encoding,
            tokenizer: 'gpt-tokenizer',
            scope: 'text',
            exact: true,
            providerFramingIncluded: false
        };
    }

    const encoder = await ENCODING_LOADERS[encoding]();
    throwIfAborted(signal);
    const encodeOptions = {
        ...(allowedSpecial !== undefined ? {allowedSpecial} : {}),
        disallowedSpecial: disallowedSpecial !== undefined ? disallowedSpecial : new Set()
    };
    let count;
    try {
        // Ensure BPE merge cache retains nothing derived from caller text.
        if (is.function(encoder.setMergeCacheSize)) encoder.setMergeCacheSize(0);
        count = encoder.encode(text, encodeOptions).length;
    } catch (error) {
        if (signal?.aborted) throw normalizeAbort(signal.reason);
        throw error;
    } finally {
        if (is.function(encoder.clearMergeCache)) encoder.clearMergeCache();
    }
    throwIfAborted(signal);
    return {
        count,
        model: normalizedModel,
        encoding,
        tokenizer: 'gpt-tokenizer',
        scope: 'text',
        exact: true,
        providerFramingIncluded: false
    };
}

function buildAssembledTemplateRequest(input) {
    const base = input.payload && is.object(input.payload) && !is.array(input.payload)
        ? {...input.payload}
        : {};
    // Strip input-only limit so it is never transmitted as an inference/template field.
    delete base.maxInputTokens;

    const model = is.string(input.model) && input.model.trim()
        ? input.model.trim()
        : is.string(base.model) && base.model.trim()
            ? base.model.trim()
            : null;
    const messages = input.messages !== undefined ? input.messages : base.messages;
    if (!is.array(messages)) {
        throw new TypeError('countAssembledInputTokens requires a messages array.');
    }
    const tools = input.tools !== undefined ? input.tools : base.tools;
    const toolChoice = input.toolChoice !== undefined
        ? input.toolChoice
        : input.tool_choice !== undefined
            ? input.tool_choice
            : base.tool_choice !== undefined
                ? base.tool_choice
                : base.toolChoice;
    const parallelToolCalls = input.parallelToolCalls !== undefined
        ? input.parallelToolCalls
        : input.parallel_tool_calls !== undefined
            ? input.parallel_tool_calls
            : base.parallel_tool_calls !== undefined
                ? base.parallel_tool_calls
                : base.parallelToolCalls;
    const templateOptions = input.templateOptions !== undefined
        ? input.templateOptions
        : input.chat_template_kwargs !== undefined
            ? input.chat_template_kwargs
            : base.chat_template_kwargs !== undefined
                ? base.chat_template_kwargs
                : base.templateOptions;
    const reasoningEffort = input.reasoningEffort !== undefined
        ? input.reasoningEffort
        : input.reasoning_effort !== undefined
            ? input.reasoning_effort
            : base.reasoning_effort !== undefined
                ? base.reasoning_effort
                : base.reasoningEffort;
    const responseFormat = input.responseFormat !== undefined
        ? input.responseFormat
        : input.response_format !== undefined
            ? input.response_format
            : base.response_format !== undefined
                ? base.response_format
                : base.responseFormat;
    const structuredOutput = input.structuredOutput !== undefined
        ? input.structuredOutput
        : base.structuredOutput;

    return {
        model,
        request: {
            ...base,
            ...(model ? {model} : {}),
            messages,
            ...(is.array(tools) && tools.length ? {tools} : tools !== undefined ? {tools} : {}),
            ...(toolChoice !== undefined ? {tool_choice: toolChoice} : {}),
            ...(parallelToolCalls !== undefined ? {parallel_tool_calls: parallelToolCalls} : {}),
            ...(templateOptions !== undefined ? {chat_template_kwargs: templateOptions} : {}),
            ...(reasoningEffort !== undefined ? {reasoning_effort: reasoningEffort} : {}),
            ...(responseFormat !== undefined ? {response_format: responseFormat} : {}),
            ...(structuredOutput !== undefined && responseFormat === undefined ? {structuredOutput} : {})
        }
    };
}

/**
 * Count exact pre-request assembled-input tokens (preserving complete messages,
 * tools, schemas, reasoning/template options, and chat template overhead).
 * Never substitutes a text-only count or character-length estimate when exact
 * provider-supported assembled-input accounting is unavailable.
 */
export async function countAssembledInputTokens(input = {}) {
    if (!input || !is.object(input) || is.array(input)) {
        throw new TypeError('countAssembledInputTokens requires an options object.');
    }
    const {
        signal = null,
        tokenize = null,
        endpoint = null,
        headers,
        fetch: fetchImpl = globalThis.fetch,
        addSpecial = false,
        parseSpecial = true
    } = input;
    assertAbortSignal(signal);
    throwIfAborted(signal);
    const {model, request} = buildAssembledTemplateRequest(input);

    if (tokenize !== null && tokenize !== undefined) {
        if (!is.function(tokenize)) {
            throw new TypeError('countAssembledInputTokens tokenize callback must be a function.');
        }
        const raw = await tokenize({
            request,
            model,
            signal,
            scope: 'assembled-input'
        });
        throwIfAborted(signal);
        const validated = validateNonNegativeTokenCount(raw, 'custom-assembled-tokenize');
        return {
            ...validated,
            count: validated.count,
            model,
            tokenizer: validated.tokenizer ?? 'custom',
            scope: 'assembled-input',
            exact: true,
            providerFramingIncluded: validated.providerFramingIncluded !== false
        };
    }

    const resolvedEndpoint = normalizeEndpoint(endpoint);
    if (!resolvedEndpoint) {
        throw tokenError(
            `Exact pre-request assembled-input token counting is unavailable for model "${model ?? 'unspecified'}" without a provider tokenizer/template endpoint. No character-length estimate or text-only count was substituted for provider framing, tools, schemas, or template overhead.`,
            TOKEN_ACCOUNTING_ERROR_CODES.tokenCountUnsupported,
            {model, scope: 'assembled-input'}
        );
    }

    const templateBody = {
        messages: request.messages,
        ...(model ? {model} : {}),
        ...(request.tools !== undefined ? {tools: request.tools} : {}),
        ...(request.tool_choice !== undefined ? {tool_choice: request.tool_choice} : {}),
        ...(request.parallel_tool_calls !== undefined ? {parallel_tool_calls: request.parallel_tool_calls} : {}),
        ...(request.chat_template_kwargs !== undefined ? {chat_template_kwargs: request.chat_template_kwargs} : {}),
        ...(request.reasoning_effort !== undefined ? {reasoning_effort: request.reasoning_effort} : {}),
        ...(request.response_format !== undefined ? {response_format: request.response_format} : {})
    };
    const rendered = await postEndpointJSON(
        resolvedEndpoint,
        '/apply-template',
        templateBody,
        {headers, fetchImpl, signal}
    );
    if (!is.string(rendered?.prompt)) {
        throw tokenError(
            `Template endpoint /apply-template at ${resolvedEndpoint.url} did not return a prompt string.`,
            TOKEN_ACCOUNTING_ERROR_CODES.tokenCountUnavailable,
            {endpoint: resolvedEndpoint.url, pathname: '/apply-template'}
        );
    }
    const tokenized = await postEndpointJSON(
        resolvedEndpoint,
        '/tokenize',
        {
            content: rendered.prompt,
            add_special: Boolean(addSpecial),
            parse_special: Boolean(parseSpecial),
            ...(model ? {model} : {})
        },
        {headers, fetchImpl, signal}
    );
    if (!is.array(tokenized?.tokens)) {
        throw tokenError(
            `Tokenizer endpoint /tokenize at ${resolvedEndpoint.url} did not return a tokens array.`,
            TOKEN_ACCOUNTING_ERROR_CODES.tokenCountUnavailable,
            {endpoint: resolvedEndpoint.url, pathname: '/tokenize'}
        );
    }
    return {
        count: tokenized.tokens.length,
        model,
        tokenizer: 'llama.cpp',
        scope: 'assembled-input',
        exact: true,
        providerFramingIncluded: true,
        templateApplied: true
    };
}

/**
 * Enforce an optional input-only token maximum without truncating or rewriting
 * content and without modifying `maxTokens` or `maxOutputTokens`.
 */
export function enforceMaxInputTokens({maxInputTokens, count, model = null, source = null, accounting = null} = {}) {
    const limit = validateMaxInputTokens(maxInputTokens);
    if (limit === null) {
        return {
            exceeded: false,
            maxInputTokens: null,
            inputTokens: is.safeInteger(count) && count >= 0 ? count : null
        };
    }
    if (!is.safeInteger(count) || count < 0) {
        throw tokenError(
            'Cannot enforce maxInputTokens without an exact non-negative input token count.',
            TOKEN_ACCOUNTING_ERROR_CODES.tokenCountUnavailable,
            {maxInputTokens: limit, model, source}
        );
    }
    if (count > limit) {
        throw tokenError(
            `Assembled input requires ${count} tokens, exceeding maxInputTokens (${limit}) for model "${model ?? 'unspecified'}". No content was truncated or rewritten.`,
            TOKEN_ACCOUNTING_ERROR_CODES.inputTokenLimitExceeded,
            {
                inputTokens: count,
                maxInputTokens: limit,
                model,
                source,
                ...(accounting ? {accounting} : {})
            }
        );
    }
    return {
        exceeded: false,
        maxInputTokens: limit,
        inputTokens: count,
        ...(accounting ? {accounting} : {})
    };
}

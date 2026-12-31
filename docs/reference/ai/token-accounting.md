# Exact input-token accounting and input-only maximum

Use `arcane-os/ai/token-accounting` for exact text token counting,
provider-supported pre-request assembled-input token accounting, and optional
input-only `maxInputTokens` enforcement in Node or a browser. Importing the
module loads no vocabulary tables, starts no inference, retains no input
content, and never substitutes character-length heuristics or silently
truncates input.

| Public export | Purpose |
| --- | --- |
| `resolveTokenEncoding(model)` | Maps recognized GPT-OSS (`o200k_harmony`) and OpenAI model identifiers (`o200k_base`, `cl100k_base`, `p50k_base`, `r50k_base`), including `openai-` and `openai/` aliases; returns `null` otherwise. |
| `validateMaxInputTokens(value)` | Accepts `undefined`/`null` (no limit) or a positive safe integer; rejects invalid values with `ARCANE_AI_MAX_INPUT_TOKENS_INVALID`. Never conflates with `maxTokens` or `maxOutputTokens`. |
| `countTextTokens(options)` | Counts exact tokens for complete, unchanged text (`scope: 'text'`, `providerFramingIncluded: false`). Supports `tokenize` callback, `llama.cpp`/Roshi `/tokenize` `endpoint`, or local `gpt-tokenizer` for recognized models. |
| `countAssembledInputTokens(options)` | Counts exact pre-request assembled input preserving complete `messages`, `tools`, `tool_choice`, `response_format`, `chat_template_kwargs`, and `reasoning_effort` (`scope: 'assembled-input'`, `providerFramingIncluded: true`). |
| `enforceMaxInputTokens(options)` | Throws `ARCANE_AI_INPUT_TOKEN_LIMIT_EXCEEDED` when `count > maxInputTokens` without truncating content or changing `maxTokens`/`maxOutputTokens`. |
| `TOKEN_ACCOUNTING_ERROR_CODES` | Named error codes for validation, unsupported/unavailable counting, limit exceeded, and abort cancellation. |

## Counting complete text

```javascript
import {countTextTokens} from 'arcane-os/ai/token-accounting';

const result = await countTextTokens({
    text: completeDocumentText,
    model: 'openai-gpt-oss-120b',
    signal: abortController.signal
});

console.log(result.count, result.encoding, result.exact);
```

- Recognizes `gpt-oss-20b`, `gpt-oss-120b`, `openai-gpt-oss-20b`,
  `openai-gpt-oss-120b`, `openai/gpt-oss-20b`, and `openai/gpt-oss-120b` using
  `o200k_harmony`.
- Recognizes modern OpenAI models (`gpt-5*`, `gpt-4.1*`, `gpt-4o*`, `o1*`,
  `o3*`, `o4*`) using `o200k_base`, and `gpt-4*`/`gpt-3.5-turbo*` using
  `cl100k_base`.
- Dynamically imports only the single selected encoding module.
- Defaults `disallowedSpecial` to an empty `Set` so literal special-token
  strings in documents (such as `<|endoftext|>`) are counted verbatim rather
  than throwing or being dropped.
- Disables and clears the `gpt-tokenizer` merge cache in a `finally` block so
  zero input-derived artifacts remain in memory.
- For non-OpenAI local models (`qwen*`, `llama*`, `gemma*`, etc.), supply an
  explicit `llama.cpp`/Roshi `endpoint` or `tokenize` callback; otherwise
  `countTextTokens` rejects with `ARCANE_AI_TOKEN_COUNT_UNSUPPORTED` without
  substituting a character estimate.

## Pre-request assembled-input accounting and `maxInputTokens`

Provider request framing (role tags, tool schemas, JSON schema formatting, and
model chat templates) is explicitly outside `countTextTokens`. Use
`countAssembledInputTokens` with a provider/server `/apply-template` +
`/tokenize` endpoint or an explicit `tokenize` callback.

```javascript
import {
    countAssembledInputTokens,
    enforceMaxInputTokens
} from 'arcane-os/ai/token-accounting';

const accounting = await countAssembledInputTokens({
    model: 'qwen3-8b-q4_k_m',
    messages,
    tools,
    toolChoice: 'auto',
    reasoningEffort: 'low',
    endpoint: 'http://127.0.0.1:8080',
    signal: abortController.signal
});

enforceMaxInputTokens({
    maxInputTokens: 131072,
    count: accounting.count,
    model: 'qwen3-8b-q4_k_m',
    source: 'llama.cpp',
    accounting
});
```

- **Default `addSpecial` for `/apply-template` output**: `addSpecial` defaults
  to `false` and `parseSpecial` defaults to `true` so template control tokens
  parse as single control token IDs without double-prepending BOS when the
  model template already emits BOS. Callers targeting a template that omits
  BOS may pass `addSpecial: true`.
- **Core `local-ai` (`llama.cpp`)**: Exposes `llama.tokenize` for text-only and
  assembled-input counting. `llama.chat` enforces `payload.maxInputTokens`
  before calling `/v1/chat/completions` and strips `maxInputTokens` from the
  upstream HTTP body while preserving `max_tokens` strictly for output tokens.
- **Core local provider (`arcane-os/ai/core-local`)**: Exposes
  `countInputTokens(input, {signal})` and validates `payload.maxInputTokens`
  before dispatching to Core.
- **Roshi Model Manager provider (`arcane-os/ai/roshi-models`)**: Exposes
  `countInputTokens(input, {signal})` and enforces `payload.maxInputTokens`
  before both `chat` and `stream` requests over `/apply-template` +
  `/tokenize` with Bearer token forwarding, stripping `maxInputTokens` before
  calling `/v1/chat/completions`.
- **`AI.js`**: Exposes `ai.countTextTokens({text, model, signal})` and forwards
  validated `maxInputTokens` separately from `maxOutputTokens`/`maxTokens`.
  Built-in `TWIN` and `OLLAMA` routes have no assembled-input tokenizer
  endpoint and therefore reject `maxInputTokens` with
  `ARCANE_AI_TOKEN_COUNT_UNSUPPORTED` rather than silently ignoring the limit
  or guessing from character length.

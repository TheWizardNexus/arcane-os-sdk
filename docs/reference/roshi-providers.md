# Roshi Model Manager & Roshi Speech HTTP/LAN Providers

`arcane-os/ai/roshi-models` and `arcane-os/ai/roshi-speech` integrate local and clinic/home LAN Roshi daemons into [Arcane's `AIProviderRuntime`](availability-and-normalization.md) (`arcane-ai-provider/2`) with zero embedded Python.

## Availability and endpoints

- **Cross-host:** Browser PWAs (with `security.connectOrigins` and CORS enabled on the target daemon), Arcane Native Desktop, and Android / Bubblewrap TWAs over HTTPS LAN.
- **Default local hosts:** `https://roshi.models.local` and `https://roshi.speech.local`.
- **LAN configuration & `localOnly`:** Pass `baseUrl`, `lanUrl`, or an ordered `endpoints` failover array alongside in-memory `token` / `getToken`. Loopback and `.local` hostnames default `localOnly` to `true`; non-loopback LAN IPs and external DNS hostnames default `localOnly` to `false` (overridable via explicit `localOnly`). Bare `host[:port]` strings normalize cleanly to `https://...`.

## Capabilities and lifecycle (`arcane-os/ai/roshi-models`)

1. **Non-blocking health & discovery:** Probes `GET /api/v1/health`, `GET /api/v1/status`, `GET /api/v1/models`, and `GET /api/v1/tasks/resolve`. Offline or unauthenticated hosts return `{available: false}` cleanly from `inspect()` so applications fall back seamlessly to local `llama.cpp`, WASM, or cloud providers.
2. **Task vs explicit model activation:** Task selections (`'task:chat'`, `'task:decision'`, `'auto'`) invoke `POST /api/v1/tasks/ensure` (without `model_id`); explicit model selections invoke `POST /api/v1/models/start`.
3. **Tight VRAM `memory_plan`:** When Model Manager returns `status: "insufficient_vram"`, `load()` rejects with `ROSHI_INSUFFICIENT_VRAM` carrying the complete `memoryPlan` (`deficit_mb`, candidate actions, and `collaborative_guidance`) on the error and via `provider.lastMemoryPlan()`.
4. **Collaborative lease ownership:** Renews leases via `POST /api/v1/leases` (`{action: "renew"}`) and releases via `POST /api/v1/leases` (`{action: "release"}`) on `unload()`, `dispose()`, and `pagehide` (`keepalive: true`).
5. **Streaming inference & LAN proxy safety:** `resolveRoshiInferenceBase()` prefers advertised HTTPS/proxy endpoints (`proxy_url`, `https_endpoint_url`) or `${baseUrl}/v1` when serving remote LAN clients so HTTPS browsers never dial their own `127.0.0.1` loopback or fail Mixed Content checks.

```javascript
import {createRoshiModelsProvider} from 'arcane-os/ai/roshi-models';
import {createRoshiSpeechProvider} from 'arcane-os/ai/roshi-speech';

const llmProvider = createRoshiModelsProvider({
    appId: 'clinical-assistant',
    endpoints: [
        'https://roshi.models.local',
        {url: 'https://192.168.1.50', token: 'in-memory-lan-token', localOnly: false, label: 'Clinic GPU'}
    ]
});

const ttsProvider = createRoshiSpeechProvider({
    baseUrl: 'https://roshi.speech.local'
});
```

See also [Roshi MCP Bootstrap & Actions](roshi-bootstrap.md) and [Availability and normalization](availability-and-normalization.md).

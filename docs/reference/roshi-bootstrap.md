# Roshi MCP Bootstrap, Setup UI, & Action Bridge

`arcane-os/core/roshi-bootstrap`, `arcane-os/core/roshi-bootstrap-service`, `arcane-os/core/roshi-actions`, `arcane-os/core/roshi-actions-service`, and the [`roshi-setup.html`](runtime-components.md#roshi-setuphtml) component give single-codebase Arcane apps cross-host Roshi onboarding and safe dry-run-previewed MCP actions across Native Desktop, Browser PWA, and clinic/home LAN hosts.

## Cross-host bootstrap & user-selectable MCPs

- **4-step user-consented ladder (never auto-executes agents or installers):**
  1. Probes `https://roshi.env.local`, `https://roshi.models.local`, and `https://roshi.speech.local` (or configured clinic/home LAN endpoints).
  2. On Native Desktop, detects user-installed AI CLIs (`agy`, `claude`, `codex`, `hermes`, `openclaw`) and offers an inspectable one-click handoff instructing the chosen CLI to install `RIAEvangelist/roshi-environment-mcp` first.
  3. On Native Desktop without an AI CLI (and requiring no Google account), executes the `roshi-environment-mcp` installer directly through Core (`runProcess` + streamed `roshi.bootstrap.progress` line events + `AbortSignal` cancel) only when `confirmed: true` is passed by explicit user action, alongside guidance to [antigravity.google](https://antigravity.google) (free Gemini 4 Hydrogen tier + paid `agy acp` support) and standalone built-in providers.
  4. In Browser PWA / Android mode (`getInstalledCoreClient() === null`), hides native process actions and surfaces copyable setup prompts, shell snippets, LAN URL/token configuration, and live connection probes.
- **First-class Roshi MCP names + custom GitHub repo URLs:** `normalizeMcpSelectionList()` accepts first-class IDs from `ROSHI_FIRST_CLASS_MCPS` (`roshi-model-manager-mcp`, `roshi-speech-mcp`, `roshi-transcription-mcp`, `roshi-google-messages-mcp`, `roshi-google-chat-mcp`, `roshi-signal-mcp`, `roshi-recorder-mcp`, etc.) and validated custom `https://github.com/<owner>/<repo>` URLs (registered via `/api/v1/catalog/custom`).

## Permission-gated dry-run action bridge (`roshi-actions`)

`createRoshiActionClient()` and Core's lazily auto-registered `createRoshiActionsService()` keep outbound messaging and external MCP tool calls generic, permission-gated, and safe:

- `previewAction()` always forces `dry_run: true`, respects CLI-locked privacy policies (`ROSHI_POLICY_LOCKED`) and `ROSHI_AUTH_REQUIRED`, and returns a single-use `previewId` plus normalized confirmation summary.
- `confirmAction()` rejects unless `confirmed === true`, checks deep payload equality against the previewed action (`ROSHI_PREVIEW_MISMATCH`), consumes `previewId` before executing `dry_run: false`, and prevents duplicate sends.

```javascript
import {createRoshiBootstrapController} from 'arcane-os/core/roshi-bootstrap';
import {createRoshiActionClient} from 'arcane-os/core/roshi-actions';

const bootstrap = createRoshiBootstrapController({
    appName: 'BOSS',
    selectedMcps: ['roshi-model-manager-mcp', 'roshi-speech-mcp', 'https://github.com/TheWizardNexus/custom-mcp']
});

const actions = createRoshiActionClient();
```

See also [Roshi HTTP & LAN AI](roshi-providers.md) and [`roshi-setup.html`](runtime-components.md#roshi-setuphtml).

# Google Antigravity CLI (`agy acp`) Native Desktop Provider

`arcane-os/antigravity/acp`, `arcane-os/core/antigravity`, and `arcane-os/ai/antigravity-cli` mirror [Codex App Server](codex-app-server.md) for Native Desktop Windows, macOS, and Linux applications using an already user-installed `agy` CLI (`agy acp`).

## ToS & security guardrails

- **Strictly user-installed (never bundled):** `detectAntigravityCli()` only checks `PATH`, standard user install folders, or an explicit user-selected executable path. The SDK never bundles, mirrors, or silently downloads `agy` or the Google Antigravity IDE.
- **Account & quota isolation:** Runs strictly against the user's own local `agy` authentication session (Free, Google AI Pro/Ultra, or Google Workspace) with zero credential scraping or cross-user pooling.
- **Model-only safety lockout (default):** By default (`toolAccess: 'none'`), `createAntigravityAcpSession()` advertises `clientCapabilities: {fs: {readTextFile: false, writeTextFile: false}, terminal: false}` during `initialize` and automatically rejects host filesystem, shell, or permission requests unless an application explicitly opts into `toolAccess: 'custom'` with a policy callback.
- **Native Desktop auto-registration:** `createAntigravityService()` is auto-registered lazily on packaged Native Desktop Core hosts (performing zero subprocess spawns until `antigravity.detect` or `antigravity.prompt` is called). Browser PWAs and Android hosts report `{available: false}` cleanly from `createAntigravityCliProvider().inspect()`.

```javascript
import {openAntigravityAcpSession} from 'arcane-os/antigravity/acp';
import {createAntigravityCliProvider} from 'arcane-os/ai/antigravity-cli';

const browserProvider = createAntigravityCliProvider({id: 'antigravity-cli'});

async function runDirectAcpExample() {
    const session = await openAntigravityAcpSession({toolAccess: 'none'});
    const {sessionId} = await session.createSession({cwd: process.cwd()});
    const reply = await session.prompt({sessionId, text: 'Summarize today\'s clinical note cleanly.'});
    await session.dispose();
    return reply;
}
```

See also [Codex App Server](codex-app-server.md) and [Roshi HTTP & LAN AI](roshi-providers.md).

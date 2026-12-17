import Is from 'strong-type';
import {
    inferRoshiLocalOnly,
    normalizeRoshiBaseUrl,
    probeRoshiEndpoints,
    resolveRoshiEndpointCandidates,
    roshiRequestJson
} from '../ai/roshi-http.mjs';
import {getInstalledCoreClient, subscribeCoreClient} from './client.mjs';

const is = new Is(false);

export const ROSHI_ENV_DEFAULT_URL = 'https://roshi.env.local';
const ROSHI_MODELS_DEFAULT_URL = 'https://roshi.models.local';
const ROSHI_SPEECH_DEFAULT_URL = 'https://roshi.speech.local';
export const ROSHI_ENVIRONMENT_REPO_URL = 'https://github.com/RIAEvangelist/roshi-environment-mcp.git';
export const ANTIGRAVITY_DOWNLOAD_URL = 'https://antigravity.google';

/**
 * First-class Roshi ecosystem MCP descriptors shared between Desktop Core and PWAs.
 */
export const ROSHI_FIRST_CLASS_MCPS = Object.freeze([
    {
        id: 'roshi-model-manager-mcp',
        displayName: "Roshi's Model Manager MCP",
        category: 'Local AI',
        defaultUrl: ROSHI_MODELS_DEFAULT_URL,
        repository: 'https://github.com/RIAEvangelist/roshi-model-manager-mcp',
        description: 'Local GPU/VRAM governor, OpenAI-compatible GGUF server manager, and collaborative model leases.'
    },
    {
        id: 'roshi-speech-mcp',
        displayName: "Roshi's Speech MCP",
        category: 'Voice & Audio',
        defaultUrl: ROSHI_SPEECH_DEFAULT_URL,
        repository: 'https://github.com/RIAEvangelist/roshi-speech-mcp',
        description: 'Fast Kokoro-82M and GPU Qwen3-TTS local speech synthesis and playback server.'
    },
    {
        id: 'roshi-transcription-mcp',
        displayName: "Roshi's Transcription MCP",
        category: 'Voice & Audio',
        defaultUrl: 'https://roshi.transcription.local',
        repository: 'https://github.com/RIAEvangelist/roshi-transcription-mcp',
        description: 'Local GPU Nemotron diarization and multi-pass audio/video transcription.'
    },
    {
        id: 'roshi-environment-mcp',
        displayName: "Roshi's Environment MCP",
        category: 'Infrastructure',
        defaultUrl: ROSHI_ENV_DEFAULT_URL,
        repository: 'https://github.com/RIAEvangelist/roshi-environment-mcp',
        description: 'Unified marketplace, installer, Python venv manager, and multi-host MCP sync daemon.'
    },
    {
        id: 'roshi-server-manager-mcp',
        displayName: "Roshi's Server Manager MCP",
        category: 'Infrastructure',
        defaultUrl: 'https://roshi.servers.local',
        repository: 'https://github.com/RIAEvangelist/roshi-server-manager-mcp',
        description: 'Local HTTPS SNI reverse proxy, process supervisor, LAN sharing, and Keisaku guardian.'
    },
    {
        id: 'roshi-cert-manager-mcp',
        displayName: "Roshi's Cert Manager MCP",
        category: 'Infrastructure',
        defaultUrl: 'https://roshi.certs.local',
        repository: 'https://github.com/RIAEvangelist/roshi-cert-manager-mcp',
        description: 'Local Root CA, SAN sync, and mobile/tablet LAN HTTPS onboarding.'
    },
    {
        id: 'roshi-google-messages-mcp',
        displayName: "Roshi's Google Messages MCP",
        category: 'Messaging',
        defaultUrl: 'https://roshi.messages.local',
        repository: 'https://github.com/RIAEvangelist/roshi-google-messages-mcp',
        description: 'Local SMS, MMS, and RCS archive & dry-run-previewed send bridge.'
    },
    {
        id: 'roshi-google-chat-mcp',
        displayName: "Roshi's Google Chat MCP",
        category: 'Messaging',
        defaultUrl: 'https://roshi.chat.local',
        repository: 'https://github.com/RIAEvangelist/roshi-google-chat-mcp',
        description: 'Local Google Chat search, vault, and dry-run-previewed send bridge.'
    },
    {
        id: 'roshi-signal-mcp',
        displayName: "Roshi's Signal MCP",
        category: 'Messaging',
        defaultUrl: 'https://roshi.signal.local',
        repository: 'https://github.com/RIAEvangelist/roshi-signal-mcp',
        description: 'Local Signal Desktop vault, attachments, and dry-run-previewed send bridge.'
    },
    {
        id: 'roshi-recorder-mcp',
        displayName: "Roshi's Recorder MCP",
        category: 'Voice & Audio',
        defaultUrl: 'https://roshi.recorder.local',
        repository: 'https://github.com/RIAEvangelist/roshi-recorder-mcp',
        description: 'Local Google Recorder audio/transcript vault and clip extractor.'
    },
    {
        id: 'roshi-agent-board-mcp',
        displayName: "Roshi's Agent Board MCP",
        category: 'Infrastructure',
        defaultUrl: 'https://roshi.board.local',
        repository: 'https://github.com/RIAEvangelist/roshi-agent-board-mcp',
        description: 'Cross-AI real-time message bus and coordination board.'
    }
]);

const FIRST_CLASS_BY_ID = new Map(ROSHI_FIRST_CLASS_MCPS.map(function byId(item) { return [item.id, item]; }));

/**
 * Validate and normalize an arbitrary GitHub repository URL for custom MCP selection.
 * Rejects embedded credentials, queries, fragments, or non-GitHub hosts.
 * @param {string} rawUrl
 * @returns {{ url: string, owner: string, repo: string, suggestedId: string, displayName: string }}
 */
export function validateCustomGitHubRepoUrl(rawUrl) {
    if (!is.string(rawUrl) || !rawUrl.trim()) {
        throw new TypeError('GitHub repository URL must be a nonempty string.');
    }
    const trimmed = rawUrl.trim().replace(/\/+$/, '');
    const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    let parsed;
    try {
        parsed = new URL(withScheme);
    } catch (error) {
        throw new TypeError(`Invalid GitHub repository URL "${trimmed}": ${error.message}`);
    }
    if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== 'github.com') {
        throw new TypeError('Custom MCP repository URL must be an https://github.com/<owner>/<repo> URL.');
    }
    if (parsed.username || parsed.password || parsed.search || parsed.hash) {
        throw new TypeError('GitHub repository URL must not include credentials, query parameters, or fragments.');
    }
    const segments = parsed.pathname.split('/').filter(Boolean);
    if (segments.length !== 2) {
        throw new TypeError('GitHub repository URL must match https://github.com/<owner>/<repo>.');
    }
    const owner = segments[0];
    const repoRaw = segments[1].replace(/\.git$/i, '');
    if (!/^[A-Za-z0-9_.-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(repoRaw)) {
        throw new TypeError('GitHub owner and repository names must contain valid identifier characters only.');
    }
    const cleanUrl = `https://github.com/${owner}/${repoRaw}`;
    return {
        url: cleanUrl,
        owner,
        repo: repoRaw,
        suggestedId: repoRaw.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, ''),
        displayName: repoRaw
    };
}

/**
 * Normalize a user-selectable MCP entry (either a first-class Roshi MCP ID string,
 * a GitHub repository URL string, or a structured descriptor object).
 * @param {string | Record<string, unknown>} entry
 */
export function normalizeMcpSelectionItem(entry) {
    if (is.string(entry)) {
        const trimmed = entry.trim();
        if (!trimmed) {
            throw new TypeError('MCP selection item must not be empty.');
        }
        if (/^https?:\/\//i.test(trimmed) || /^github\.com\//i.test(trimmed)) {
            const validated = validateCustomGitHubRepoUrl(trimmed);
            return {
                id: validated.suggestedId,
                kind: 'github',
                displayName: validated.displayName,
                repository: validated.url,
                owner: validated.owner,
                repo: validated.repo
            };
        }
        const firstClass = FIRST_CLASS_BY_ID.get(trimmed);
        return {
            id: trimmed,
            kind: firstClass ? 'roshi' : 'roshi',
            displayName: firstClass?.displayName ?? trimmed,
            repository: firstClass?.repository ?? '',
            defaultUrl: firstClass?.defaultUrl ?? ''
        };
    }

    if (entry && is.object(entry) && !is.array(entry)) {
        if (is.string(entry.repository) && entry.repository.trim() && !FIRST_CLASS_BY_ID.has(entry.id)) {
            const validated = validateCustomGitHubRepoUrl(entry.repository);
            const customId = is.string(entry.id) && entry.id.trim()
                ? entry.id.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-')
                : validated.suggestedId;
            return {
                id: customId,
                kind: 'github',
                displayName: is.string(entry.displayName) && entry.displayName.trim() ? entry.displayName.trim() : validated.displayName,
                repository: validated.url,
                owner: validated.owner,
                repo: validated.repo
            };
        }
        if (is.string(entry.id) && entry.id.trim()) {
            const id = entry.id.trim();
            const firstClass = FIRST_CLASS_BY_ID.get(id);
            return {
                id,
                kind: 'roshi',
                displayName: (is.string(entry.displayName) && entry.displayName.trim()) || firstClass?.displayName || id,
                repository: firstClass?.repository ?? '',
                defaultUrl: firstClass?.defaultUrl ?? ''
            };
        }
    }
    throw new TypeError('Each MCP selection must be a Roshi MCP ID, GitHub URL, or descriptor object.');
}

/**
 * Normalize and deduplicate a list of user-selected MCPs (first-class Roshi IDs
 * plus optional custom GitHub repository URLs).
 * @param {Array<string | Record<string, unknown>>} items
 */
export function normalizeMcpSelectionList(items = ['roshi-model-manager-mcp', 'roshi-speech-mcp']) {
    if (!is.array(items)) {
        throw new TypeError('selectedMcps must be an array.');
    }
    const byId = new Map();
    for (const item of items) {
        const normalized = normalizeMcpSelectionItem(item);
        if (!byId.has(normalized.id)) {
            byId.set(normalized.id, normalized);
        }
    }
    return [...byId.values()];
}

/**
 * Build a deterministic, inspectable prompt instructing any supported AI coding CLI
 * (`agy`, `claude`, `codex`, `hermes`, `openclaw`) to install `roshi-environment-mcp`
 * first and then configure all user-selected first-class Roshi MCPs and custom GitHub repos.
 */
export function buildRoshiInstallPrompt({
    selectedMcps = ['roshi-model-manager-mcp', 'roshi-speech-mcp'],
    lanAccess = false,
    appName = 'Arcane app'
} = {}) {
    const normalized = normalizeMcpSelectionList(selectedMcps);
    const firstClassIds = normalized
        .filter(function isRoshi(item) { return item.kind !== 'github'; })
        .map(function readId(item) { return item.id; });
    const customRepos = normalized.filter(function isCustom(item) { return item.kind === 'github'; });

    const lines = [
        `Please install the local-first Roshi MCP stack for ${appName}:`,
        '',
        '1. Install Roshi Environment MCP (`RIAEvangelist/roshi-environment-mcp`, https://github.com/RIAEvangelist/roshi-environment-mcp) first using its setup script (setup.ps1 on Windows, setup.sh on macOS/Linux) with daemon startup enabled.',
        `2. Once \`roshi-environment-mcp\` is running (https://roshi.env.local/), use its \`install_plugin\` / host sync tools to install and start these selected first-class Roshi MCPs: ${firstClassIds.length ? firstClassIds.join(', ') : '(none selected)'}.`
    ];
    if (customRepos.length > 0) {
        lines.push('3. Register and install these custom GitHub MCP repositories via `roshi-environment-mcp` (`POST /api/v1/catalog/custom` with `{ id, repository, display_name }` then `install_plugin`):');
        for (const repo of customRepos) {
            lines.push(`   - ${repo.id}: ${repo.repository}`);
        }
    }
    if (lanAccess) {
        lines.push(`${customRepos.length > 0 ? 4 : 3}. Enable Intranet (LAN) Bearer-authenticated sharing on Model Manager / Speech / Environment daemons and surface the LAN Root CA trust setup from https://roshi.certs.local/ so clinic/home LAN devices can connect over HTTPS.`);
    }
    lines.push(`${customRepos.length > 0 ? (lanAccess ? 5 : 4) : (lanAccess ? 4 : 3)}. Verify health endpoints (https://roshi.env.local/api/v1/health, https://roshi.models.local/api/v1/health, https://roshi.speech.local/api/v1/health) and report concise status.`);
    return lines.join('\n');
}

/**
 * Build cross-platform direct installer commands for manual copy/paste or preview.
 */
export function buildDirectInstallSnippets() {
    return {
        windowsPowerShell: [
            'git clone https://github.com/RIAEvangelist/roshi-environment-mcp.git "$env:LOCALAPPDATA\\TWiN\\Roshi-MCP\\environment-mcp-src"',
            'Set-Location "$env:LOCALAPPDATA\\TWiN\\Roshi-MCP\\environment-mcp-src"',
            '.\\setup.ps1 -InstallPlugin -StartDaemon'
        ].join('; '),
        posixBash: [
            'git clone https://github.com/RIAEvangelist/roshi-environment-mcp.git "$HOME/.local/share/roshi-environment-mcp-src"',
            'cd "$HOME/.local/share/roshi-environment-mcp-src"',
            'bash ./setup.sh --install-plugin --start-daemon'
        ].join(' && ')
    };
}

/**
 * Cross-host Roshi MCP bootstrap controller. Automatically adapts between
 * Arcane Native Desktop (with live Core installer, CLI handoff, and free
 * Google Antigravity fallback) and Browser PWA / Android (copyable prompt,
 * snippet, LAN configuration, and live HTTP endpoint probes).
 * @param {Record<string, unknown>} [options]
 */
export function createRoshiBootstrapController(options = {}) {
    if (!options || !is.object(options) || is.array(options)) {
        throw new TypeError('createRoshiBootstrapController options must be an object.');
    }

    const appName = is.string(options.appName) && options.appName.trim() ? options.appName.trim() : 'Arcane app';
    const fetchImpl = options.fetch ?? globalThis.fetch;
    const suppliedClient = options.client;

    let selectedMcps = normalizeMcpSelectionList(options.selectedMcps ?? ['roshi-model-manager-mcp', 'roshi-speech-mcp']);
    let lanAccess = options.lanAccess === true;
    let endpointConfig = {
        envUrl: options.envUrl ?? ROSHI_ENV_DEFAULT_URL,
        modelsUrl: options.modelsUrl ?? ROSHI_MODELS_DEFAULT_URL,
        speechUrl: options.speechUrl ?? ROSHI_SPEECH_DEFAULT_URL,
        lanHost: is.string(options.lanHost) ? options.lanHost.trim() : '',
        token: options.token,
        getToken: options.getToken
    };

    let coreClient = null;
    let runtimeSnapshot = {connected: false, transport: 'browser', native: false, managedLocalAI: false};
    let stopCoreSubscription = null;
    let stopProgressSubscription = null;
    let disposed = false;

    const listeners = new Set();
    let state = {
        step: 1,
        installing: false,
        progress: {phase: 'idle', message: '', percent: 0, logs: []},
        probes: {
            env: null,
            models: null,
            speech: null
        },
        marketplace: [],
        servicesStatus: [],
        detectedClis: [],
        selectedMcps,
        lanAccess,
        lastError: null
    };

    function notify() {
        const current = getState();
        for (const listener of [...listeners]) {
            try {
                listener(current);
            } catch {
                // Keep bootstrap notifications resilient across subscriber errors.
            }
        }
    }

    function capabilities() {
        const isNativeDesktop = Boolean(coreClient && runtimeSnapshot.native && runtimeSnapshot.transport !== 'android-webview');
        const hasDesktopCore = Boolean(coreClient && runtimeSnapshot.transport !== 'android-webview');
        return {
            native: Boolean(runtimeSnapshot.native),
            nativeDesktop: isNativeDesktop,
            pwa: !isNativeDesktop,
            canRunCoreInstaller: hasDesktopCore,
            canDetectClis: hasDesktopCore,
            canRunCliHandoff: hasDesktopCore
        };
    }

    function buildEndpointDescriptor(kind, defaultUrl) {
        const explicitUrl = endpointConfig[`${kind}Url`];
        const lanBase = endpointConfig.lanHost ? normalizeRoshiBaseUrl(endpointConfig.lanHost) : null;
        const candidates = resolveRoshiEndpointCandidates({
            baseUrl: explicitUrl || defaultUrl,
            ...(lanBase && kind === 'models' ? {lanUrl: lanBase} : {}),
            token: endpointConfig.token,
            getToken: endpointConfig.getToken
        }, defaultUrl);
        return candidates;
    }

    function computeStep() {
        const caps = capabilities();
        if (state.probes.models?.reachable && state.probes.speech?.reachable) {
            return 'ready';
        }
        if (state.probes.env?.reachable) {
            return 1;
        }
        if (caps.canDetectClis && state.detectedClis.some(function installed(cli) { return cli.installed; })) {
            return 2;
        }
        if (caps.canRunCoreInstaller) {
            return 3;
        }
        return 4;
    }

    function getState() {
        return {
            ...state,
            capabilities: capabilities(),
            endpointConfig: {
                envUrl: endpointConfig.envUrl,
                modelsUrl: endpointConfig.modelsUrl,
                speechUrl: endpointConfig.speechUrl,
                lanHost: endpointConfig.lanHost,
                localOnly: inferRoshiLocalOnly(endpointConfig.modelsUrl || ROSHI_MODELS_DEFAULT_URL)
            },
            firstClassCatalog: buildMergedCatalog(),
            selectedMcps: [...selectedMcps],
            antigravityDownloadUrl: ANTIGRAVITY_DOWNLOAD_URL,
            prompt: buildRoshiInstallPrompt({selectedMcps, lanAccess, appName}),
            snippets: buildDirectInstallSnippets()
        };
    }

    function buildMergedCatalog() {
        const liveById = new Map();
        for (const plugin of state.marketplace) {
            if (is.string(plugin?.id)) liveById.set(plugin.id, plugin);
        }
        for (const svc of state.servicesStatus) {
            if (is.string(svc?.id)) {
                liveById.set(svc.id, {...(liveById.get(svc.id) ?? {}), ...svc});
            }
        }
        return ROSHI_FIRST_CLASS_MCPS.map(function mergeItem(item) {
            const live = liveById.get(item.id);
            return {
                ...item,
                installed: live?.installed === true,
                running: live?.running === true || live?.daemon_healthy === true,
                version: live?.version ?? null,
                selected: selectedMcps.some(function selected(sel) { return sel.id === item.id; })
            };
        });
    }

    function subscribe(listener, {emitCurrent = true} = {}) {
        if (!is.function(listener)) {
            throw new TypeError('Bootstrap listener must be a function.');
        }
        listeners.add(listener);
        if (emitCurrent) listener(getState());
        return function unsubscribe() {
            listeners.delete(listener);
        };
    }

    function configure(next = {}) {
        if (next.envUrl !== undefined) endpointConfig.envUrl = normalizeRoshiBaseUrl(next.envUrl, ROSHI_ENV_DEFAULT_URL);
        if (next.modelsUrl !== undefined) endpointConfig.modelsUrl = normalizeRoshiBaseUrl(next.modelsUrl, ROSHI_MODELS_DEFAULT_URL);
        if (next.speechUrl !== undefined) endpointConfig.speechUrl = normalizeRoshiBaseUrl(next.speechUrl, ROSHI_SPEECH_DEFAULT_URL);
        if (next.lanHost !== undefined) endpointConfig.lanHost = is.string(next.lanHost) ? next.lanHost.trim() : '';
        if (next.token !== undefined) endpointConfig.token = next.token;
        if (next.getToken !== undefined) endpointConfig.getToken = next.getToken;
        if (next.lanAccess !== undefined) lanAccess = Boolean(next.lanAccess);
        if (next.selectedMcps !== undefined) {
            selectedMcps = normalizeMcpSelectionList(next.selectedMcps);
        }
        state = {...state, selectedMcps, lanAccess};
        notify();
        return getState();
    }

    function toggleMcp(idOrItem, forceSelected) {
        const normalized = normalizeMcpSelectionItem(idOrItem);
        const exists = selectedMcps.some(function match(entry) { return entry.id === normalized.id; });
        const want = forceSelected === undefined ? !exists : Boolean(forceSelected);
        if (want && !exists) {
            selectedMcps = [...selectedMcps, normalized];
        } else if (!want && exists) {
            selectedMcps = selectedMcps.filter(function keep(entry) { return entry.id !== normalized.id; });
        }
        state = {...state, selectedMcps};
        notify();
        return getState();
    }

    function addGitHubRepo(repoUrl, extra = {}) {
        const normalized = normalizeMcpSelectionItem({...extra, repository: repoUrl});
        if (!selectedMcps.some(function match(entry) { return entry.id === normalized.id; })) {
            selectedMcps = [...selectedMcps, normalized];
            state = {...state, selectedMcps};
            notify();
        }
        return normalized;
    }

    function removeMcp(id) {
        selectedMcps = selectedMcps.filter(function keep(entry) { return entry.id !== id; });
        state = {...state, selectedMcps};
        notify();
        return getState();
    }

    async function probeAll({signal, timeoutMs = 2500} = {}) {
        if (disposed) throw new Error('Bootstrap controller is disposed.');
        state = {...state, lastError: null};

        const caps = capabilities();
        if (caps.canDetectClis && coreClient) {
            try {
                const probeResult = await coreClient.invoke('roshi.bootstrap.probe', {
                    envUrl: endpointConfig.envUrl,
                    modelsUrl: endpointConfig.modelsUrl,
                    speechUrl: endpointConfig.speechUrl
                }, {signal});
                state = {
                    ...state,
                    probes: probeResult?.probes ?? state.probes,
                    marketplace: is.array(probeResult?.marketplace) ? probeResult.marketplace : state.marketplace,
                    servicesStatus: is.array(probeResult?.servicesStatus) ? probeResult.servicesStatus : state.servicesStatus,
                    detectedClis: is.array(probeResult?.detectedClis) ? probeResult.detectedClis : state.detectedClis
                };
                state = {...state, step: computeStep()};
                notify();
                return getState();
            } catch (error) {
                if (signal?.aborted) throw error;
                // Fall back to direct browser probes below if Core probe method is absent.
            }
        }

        const envCandidates = buildEndpointDescriptor('env', ROSHI_ENV_DEFAULT_URL);
        const modelsCandidates = buildEndpointDescriptor('models', ROSHI_MODELS_DEFAULT_URL);
        const speechCandidates = buildEndpointDescriptor('speech', ROSHI_SPEECH_DEFAULT_URL);

        const [envProbe, modelsProbe, speechProbe] = await Promise.all([
            probeRoshiEndpoints(envCandidates, '/api/v1/health', {signal, timeoutMs, fetchImpl}),
            probeRoshiEndpoints(modelsCandidates, '/api/v1/health', {signal, timeoutMs, fetchImpl}),
            probeRoshiEndpoints(speechCandidates, '/api/v1/health', {signal, timeoutMs, fetchImpl})
        ]);

        let marketplace = [];
        let servicesStatus = [];
        if (envProbe.reachable && envProbe.selected) {
            const [mkt, svc] = await Promise.all([
                roshiRequestJson(envProbe.selected, '/api/v1/marketplace?probe_daemons=1', {signal, timeoutMs, fetchImpl}).catch(function ignoreMkt() { return null; }),
                roshiRequestJson(envProbe.selected, '/api/v1/services/status', {signal, timeoutMs, fetchImpl}).catch(function ignoreSvc() { return null; })
            ]);
            if (is.array(mkt?.plugins)) marketplace = mkt.plugins;
            if (is.array(svc?.services)) servicesStatus = svc.services;
        }

        state = {
            ...state,
            probes: {env: envProbe, models: modelsProbe, speech: speechProbe},
            marketplace,
            servicesStatus
        };
        state = {...state, step: computeStep()};
        notify();
        return getState();
    }

    async function previewCliHandoff(cliId) {
        const prompt = buildRoshiInstallPrompt({selectedMcps, lanAccess, appName});
        if (capabilities().canRunCliHandoff && coreClient) {
            return await coreClient.invoke('roshi.bootstrap.planInstall', {
                mode: 'cli-handoff',
                cliId,
                selectedMcps,
                prompt,
                lanAccess
            });
        }
        return {mode: 'cli-handoff', cliId, prompt, requiresConfirmation: true};
    }

    async function runCliHandoff(cliId, {confirmed = false, signal, onProgress} = {}) {
        if (confirmed !== true) {
            throw new TypeError('Running an AI CLI bootstrap handoff requires explicit confirmed: true consent.');
        }
        if (!capabilities().canRunCliHandoff || !coreClient) {
            throw new Error('Running a local AI CLI requires Arcane Native Desktop Core.');
        }
        const prompt = buildRoshiInstallPrompt({selectedMcps, lanAccess, appName});
        return await executeCoreProgressOperation('roshi.bootstrap.handoff', {
            cliId,
            prompt,
            selectedMcps,
            confirmed: true
        }, {signal, onProgress});
    }

    async function previewDirectInstall({installDir} = {}) {
        if (capabilities().canRunCoreInstaller && coreClient) {
            return await coreClient.invoke('roshi.bootstrap.planInstall', {
                mode: 'direct-core',
                installDir,
                selectedMcps,
                lanAccess
            });
        }
        return {
            mode: 'direct-core',
            snippets: buildDirectInstallSnippets(),
            selectedMcps: [...selectedMcps],
            requiresConfirmation: true
        };
    }

    async function executeCoreProgressOperation(method, params, {signal, onProgress} = {}) {
        if (state.installing) {
            throw new Error('A Roshi installation operation is already in progress.');
        }
        state = {
            ...state,
            installing: true,
            lastError: null,
            progress: {phase: 'starting', message: 'Preparing installation...', percent: 5, logs: []}
        };
        notify();

        const stopEvents = coreClient?.events?.on?.('roshi.bootstrap.progress', function handleProgress(event) {
            if (!event || !is.object(event)) return;
            const nextLogs = event.line
                ? [...state.progress.logs, event.line]
                : state.progress.logs;
            state = {
                ...state,
                progress: {
                    phase: event.phase ?? state.progress.phase,
                    message: event.message ?? state.progress.message,
                    percent: event.percent ?? state.progress.percent,
                    logs: nextLogs
                }
            };
            onProgress?.(state.progress);
            notify();
        });

        try {
            const result = await coreClient.invoke(method, params, {signal});
            state = {
                ...state,
                installing: false,
                progress: {
                    ...state.progress,
                    phase: 'complete',
                    message: result?.summary || 'Installation complete.',
                    percent: 100
                }
            };
            notify();
            await probeAll({signal}).catch(function ignoreReprobe() {});
            return result;
        } catch (error) {
            state = {
                ...state,
                installing: false,
                lastError: {code: error.code ?? 'ROSHI_INSTALL_FAILED', message: error.message},
                progress: {
                    ...state.progress,
                    phase: signal?.aborted ? 'cancelled' : 'error',
                    message: error.message
                }
            };
            notify();
            throw error;
        } finally {
            stopEvents?.();
        }
    }

    async function runDirectInstall({confirmed = false, installDir, signal, onProgress} = {}) {
        if (confirmed !== true) {
            throw new TypeError('Running the direct Core installer requires explicit confirmed: true consent.');
        }
        if (!capabilities().canRunCoreInstaller || !coreClient) {
            throw new Error('Direct Core installation requires Arcane Native Desktop Core.');
        }
        return await executeCoreProgressOperation('roshi.bootstrap.install', {
            confirmed: true,
            installDir,
            selectedMcps,
            lanAccess,
            envUrl: endpointConfig.envUrl
        }, {signal, onProgress});
    }

    async function installSelectedViaRunningDaemon({confirmed = false, signal, onProgress} = {}) {
        if (confirmed !== true) {
            throw new TypeError('Installing MCPs via roshi-environment-mcp requires confirmed: true.');
        }
        const envCandidates = buildEndpointDescriptor('env', ROSHI_ENV_DEFAULT_URL);
        const probe = await probeRoshiEndpoints(envCandidates, '/api/v1/health', {signal, fetchImpl});
        if (!probe.reachable || !probe.selected) {
            throw new Error('Roshi Environment MCP is not reachable.');
        }
        const envEndpoint = probe.selected;
        const results = [];
        const total = selectedMcps.length || 1;
        state = {
            ...state,
            installing: true,
            lastError: null,
            progress: {phase: 'installing-plugins', message: 'Installing selected MCPs via Roshi Environment...', percent: 10, logs: []}
        };
        notify();

        try {
            for (let index = 0; index < selectedMcps.length; index += 1) {
                const item = selectedMcps[index];
                const percent = Math.round(((index + 0.5) / total) * 85) + 10;
                state = {
                    ...state,
                    progress: {
                        phase: 'installing-plugins',
                        message: `Installing ${item.displayName || item.id}...`,
                        percent,
                        logs: [...state.progress.logs, `[roshi-env] Preparing ${item.id}`]
                    }
                };
                onProgress?.(state.progress);
                notify();

                if (item.kind === 'github') {
                    await roshiRequestJson(envEndpoint, '/api/v1/catalog/custom', {
                        method: 'POST',
                        body: {
                            id: item.id,
                            repository: item.repository,
                            display_name: item.displayName,
                            description: `User-selected GitHub MCP (${item.repository})`
                        },
                        signal,
                        fetchImpl
                    });
                }
                const installRes = await roshiRequestJson(envEndpoint, `/api/v1/plugins/${encodeURIComponent(item.id)}/install`, {
                    method: 'POST',
                    body: {dry_run: false},
                    signal,
                    timeoutMs: 120000,
                    fetchImpl
                });
                const startRes = await roshiRequestJson(envEndpoint, `/api/v1/plugins/${encodeURIComponent(item.id)}/start`, {
                    method: 'POST',
                    body: {},
                    signal,
                    fetchImpl
                }).catch(function ignoreStartError(error) { return {status: 'skipped', message: error.message}; });
                results.push({id: item.id, install: installRes, start: startRes});
            }
            state = {
                ...state,
                installing: false,
                progress: {
                    ...state.progress,
                    phase: 'complete',
                    message: 'Selected MCPs installed and started.',
                    percent: 100
                }
            };
            notify();
            await probeAll({signal}).catch(function ignoreReprobe() {});
            return results;
        } catch (error) {
            state = {
                ...state,
                installing: false,
                lastError: {code: error.code ?? 'ROSHI_PLUGIN_INSTALL_FAILED', message: error.message},
                progress: {...state.progress, phase: 'error', message: error.message}
            };
            notify();
            throw error;
        }
    }

    function bindCoreClient(event) {
        const nextClient = event && is.object(event) && Object.hasOwn(event, 'client') ? event.client : event;
        coreClient = nextClient ?? null;
        if (coreClient && is.function(coreClient.runtimeSnapshot)) {
            runtimeSnapshot = coreClient.runtimeSnapshot();
        } else if (is.function(getInstalledCoreClient()?.runtimeSnapshot)) {
            runtimeSnapshot = getInstalledCoreClient().runtimeSnapshot();
        } else {
            runtimeSnapshot = {connected: Boolean(coreClient), transport: coreClient ? 'core' : 'browser', native: Boolean(coreClient), managedLocalAI: false};
        }
        state = {...state, step: computeStep()};
        notify();
    }

    if (suppliedClient === undefined) {
        stopCoreSubscription = subscribeCoreClient(bindCoreClient);
    } else {
        bindCoreClient(suppliedClient);
    }

    function dispose() {
        if (disposed) return;
        disposed = true;
        stopCoreSubscription?.();
        stopProgressSubscription?.();
        listeners.clear();
    }

    return {
        subscribe,
        getState,
        configure,
        toggleMcp,
        addGitHubRepo,
        removeMcp,
        probeAll,
        previewCliHandoff,
        runCliHandoff,
        previewDirectInstall,
        runDirectInstall,
        installSelectedViaRunningDaemon,
        dispose
    };
}

export default createRoshiBootstrapController;

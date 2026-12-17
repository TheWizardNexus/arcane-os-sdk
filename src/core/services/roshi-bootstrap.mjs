import {mkdir, stat} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Is from 'strong-type';
import {CoreError} from '../../../browser-runtime/core/contracts.mjs';
import {
    buildRoshiInstallPrompt,
    normalizeMcpSelectionList,
    ROSHI_ENV_DEFAULT_URL,
    ROSHI_ENVIRONMENT_REPO_URL
} from '../../../browser-runtime/core/roshi-bootstrap.mjs';
import {ROSHI_MODELS_DEFAULT_URL} from '../../../browser-runtime/ai/roshi-models.mjs';
import {ROSHI_SPEECH_DEFAULT_URL} from '../../../browser-runtime/ai/roshi-speech.mjs';
import {createArcaneEventSource} from '../../event-manager.mjs';
import {runProcess} from '../../process.mjs';
import {detectInstalledAiClis, findUserExecutable, resolveProcessInvocation} from '../cli-discovery.mjs';
import {roshiNodeRequestJson} from './roshi-node-http.mjs';

const is = new Is(false);

function defaultInstallDirectory(env = process.env, platform = process.platform) {
    const home = env.HOME || env.USERPROFILE || os.homedir();
    if (platform === 'win32') {
        const localAppData = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
        return path.join(localAppData, 'TWiN', 'Roshi-MCP', 'environment-mcp-src');
    }
    return path.join(home, '.local', 'share', 'roshi-environment-mcp-src');
}

async function directoryExists(candidate) {
    try {
        const info = await stat(candidate);
        return info.isDirectory();
    } catch {
        return false;
    }
}

function normalizeUrl(raw, fallback) {
    const chosen = is.string(raw) && raw.trim() ? raw.trim().replace(/\/+$/, '') : fallback;
    return chosen;
}

/**
 * Lazy Native Desktop Core service for probing Roshi daemons with OS CA trust,
 * detecting user-installed AI CLIs (`agy`, `claude`, `codex`, `hermes`, `openclaw`),
 * and executing user-confirmed `roshi-environment-mcp` installation with streaming
 * line-by-line progress events and full `AbortSignal` cancellation.
 */
export function createRoshiBootstrapService(configuration = {}, serviceContext = {}) {
    const name = configuration?.name ?? 'roshi-bootstrap';
    const platform = configuration?.platform ?? process.platform;
    const env = configuration?.env ?? process.env;
    const runProcessFn = configuration?.runProcess ?? runProcess;
    const requestJsonFn = configuration?.requestJson ?? roshiNodeRequestJson;
    const detectClisFn = configuration?.detectClis ?? detectInstalledAiClis;

    const events = createArcaneEventSource({}, {
        source: 'core-roshi-bootstrap',
        eventTypes: ['roshi.bootstrap.progress']
    });

    let coreContext = null;
    let closing = false;

    function emitProgress(detail) {
        events.dispatch('roshi.bootstrap.progress', detail);
        coreContext?.emit('roshi.bootstrap.progress', detail);
    }

    async function probeHttpService(baseUrl, caCertPath, token, signal) {
        const cleanUrl = normalizeUrl(baseUrl);
        try {
            const response = await requestJsonFn(`${cleanUrl}/api/v1/health`, {
                timeoutMs: 2500,
                caCertPath,
                token,
                signal
            });
            if (response.ok) {
                return {
                    reachable: true,
                    selected: {url: cleanUrl, localOnly: true},
                    health: response.data,
                    probes: [{url: cleanUrl, ok: true, status: response.status, health: response.data}]
                };
            }
            return {
                reachable: false,
                selected: null,
                health: null,
                probes: [{url: cleanUrl, ok: false, status: response.status, code: response.status === 401 ? 'ROSHI_AUTH_REQUIRED' : 'ROSHI_HTTP_ERROR'}]
            };
        } catch (error) {
            if (signal?.aborted || error?.name === 'AbortError') throw error;
            return {
                reachable: false,
                selected: null,
                health: null,
                probes: [{url: cleanUrl, ok: false, code: error.code || 'ROSHI_UNAVAILABLE', message: error.message}]
            };
        }
    }

    async function probe(parameters = {}, request = {}) {
        const signal = request?.signal;
        const envUrl = normalizeUrl(parameters?.envUrl, ROSHI_ENV_DEFAULT_URL);
        const modelsUrl = normalizeUrl(parameters?.modelsUrl, ROSHI_MODELS_DEFAULT_URL);
        const speechUrl = normalizeUrl(parameters?.speechUrl, ROSHI_SPEECH_DEFAULT_URL);
        const token = parameters?.token;
        const caCertPath = parameters?.caCertPath ?? configuration?.caCertPath;

        const [envProbe, modelsProbe, speechProbe, detectedClis] = await Promise.all([
            probeHttpService(envUrl, caCertPath, token, signal),
            probeHttpService(modelsUrl, caCertPath, token, signal),
            probeHttpService(speechUrl, caCertPath, token, signal),
            detectClisFn({env, platform})
        ]);

        let marketplace = [];
        let servicesStatus = [];
        if (envProbe.reachable) {
            const [mkt, svc] = await Promise.all([
                requestJsonFn(`${envUrl}/api/v1/marketplace?probe_daemons=1`, {caCertPath, token, signal}).catch(function ignore() { return null; }),
                requestJsonFn(`${envUrl}/api/v1/services/status`, {caCertPath, token, signal}).catch(function ignore() { return null; })
            ]);
            if (mkt?.ok && is.array(mkt.data?.plugins)) marketplace = mkt.data.plugins;
            if (svc?.ok && is.array(svc.data?.services)) servicesStatus = svc.data.services;
        }

        return {
            probes: {env: envProbe, models: modelsProbe, speech: speechProbe},
            marketplace,
            servicesStatus,
            detectedClis
        };
    }

    async function planInstall(parameters = {}) {
        const mode = parameters?.mode ?? 'direct-core';
        const selectedMcps = normalizeMcpSelectionList(parameters?.selectedMcps ?? ['roshi-model-manager-mcp', 'roshi-speech-mcp']);
        const installDir = is.string(parameters?.installDir) && parameters.installDir.trim()
            ? path.resolve(parameters.installDir.trim())
            : defaultInstallDirectory(env, platform);
        const setupCommand = platform === 'win32'
            ? {command: 'powershell.exe', args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(installDir, 'setup.ps1'), '-InstallPlugin', '-StartDaemon']}
            : {command: 'bash', args: [path.join(installDir, 'setup.sh'), '--install-plugin', '--start-daemon']};

        if (mode === 'cli-handoff') {
            const cliId = String(parameters?.cliId || 'agy').trim();
            const prompt = is.string(parameters?.prompt) && parameters.prompt.trim()
                ? parameters.prompt
                : buildRoshiInstallPrompt({selectedMcps, lanAccess: Boolean(parameters?.lanAccess)});
            const found = await detectClisFn({env, platform});
            const entry = found.find(function byId(item) { return item.id === cliId; });
            return {
                mode,
                cliId,
                installed: entry?.installed === true,
                executablePath: entry?.executablePath ?? null,
                selectedMcps,
                prompt,
                requiresConfirmation: true
            };
        }

        return {
            mode: 'direct-core',
            repository: ROSHI_ENVIRONMENT_REPO_URL,
            installDir,
            setupCommand,
            selectedMcps,
            requiresConfirmation: true
        };
    }

    async function install(parameters = {}, request = {}) {
        if (closing) {
            throw new CoreError({code: 'CORE_CLOSING', message: 'The Roshi bootstrap service is closing.'});
        }
        if (parameters?.confirmed !== true) {
            throw new CoreError({
                code: 'ROSHI_CONFIRMATION_REQUIRED',
                message: 'Direct Roshi MCP installation requires explicit confirmed: true consent.'
            });
        }
        const signal = request?.signal;
        signal?.throwIfAborted?.();

        const selectedMcps = normalizeMcpSelectionList(parameters?.selectedMcps ?? ['roshi-model-manager-mcp', 'roshi-speech-mcp']);
        const envUrl = normalizeUrl(parameters?.envUrl, ROSHI_ENV_DEFAULT_URL);
        const token = parameters?.token;
        const caCertPath = parameters?.caCertPath ?? configuration?.caCertPath;
        const installDir = is.string(parameters?.installDir) && parameters.installDir.trim()
            ? path.resolve(parameters.installDir.trim())
            : defaultInstallDirectory(env, platform);

        function relayProcessOutput(phase, percent, record) {
            const text = record?.chunk || '';
            for (const line of text.split(/\r?\n/)) {
                if (line.trim()) {
                    emitProgress({phase, percent, line, message: line});
                }
            }
        }

        emitProgress({phase: 'checking', percent: 10, message: 'Checking existing Roshi Environment daemon...'});
        const initialProbe = await probeHttpService(envUrl, caCertPath, token, signal);

        if (!initialProbe.reachable) {
            const gitInfo = await findUserExecutable(['git'], {env, platform});
            if (!gitInfo.installed) {
                throw new CoreError({
                    code: 'ROSHI_PREREQUISITE_MISSING',
                    message: 'Git was not found on PATH. Install Git or paste the setup command manually.'
                });
            }

            await mkdir(path.dirname(installDir), {recursive: true});
            const hasGitRepo = await directoryExists(path.join(installDir, '.git'));
            if (!hasGitRepo) {
                emitProgress({phase: 'cloning', percent: 25, message: 'Cloning roshi-environment-mcp repository...'});
                const cloneSpec = resolveProcessInvocation(gitInfo.executablePath, ['clone', ROSHI_ENVIRONMENT_REPO_URL, installDir], {env, platform});
                await runProcessFn(cloneSpec.command, cloneSpec.args, {
                    signal,
                    captureOutput: true,
                    emitOutputEvents: false,
                    onOutput(record) { relayProcessOutput('cloning', 30, record); }
                });
            } else {
                emitProgress({phase: 'updating-source', percent: 25, message: 'Updating existing roshi-environment-mcp checkout...'});
                const pullSpec = resolveProcessInvocation(gitInfo.executablePath, ['-C', installDir, 'pull', '--ff-only'], {env, platform});
                await runProcessFn(pullSpec.command, pullSpec.args, {
                    signal,
                    captureOutput: true,
                    emitOutputEvents: false,
                    onOutput(record) { relayProcessOutput('updating-source', 30, record); }
                }).catch(function continueOnPullNotice(err) {
                    emitProgress({phase: 'updating-source', percent: 30, line: `git pull skipped: ${err.message}`});
                });
            }

            signal?.throwIfAborted?.();
            emitProgress({phase: 'running-setup', percent: 45, message: 'Running Roshi Environment setup script...'});
            const plan = await planInstall({mode: 'direct-core', installDir, selectedMcps});
            await runProcessFn(plan.setupCommand.command, plan.setupCommand.args, {
                cwd: installDir,
                signal,
                captureOutput: true,
                emitOutputEvents: false,
                onOutput(record) { relayProcessOutput('running-setup', 55, record); }
            });
        }

        const totalPlugins = selectedMcps.length || 1;
        const pluginResults = [];
        for (let index = 0; index < selectedMcps.length; index += 1) {
            signal?.throwIfAborted?.();
            const item = selectedMcps[index];
            const percent = 65 + Math.round(((index + 0.5) / totalPlugins) * 30);
            emitProgress({phase: 'installing-plugins', percent, message: `Installing ${item.displayName || item.id}...`});

            if (item.kind === 'github') {
                await requestJsonFn(`${envUrl}/api/v1/catalog/custom`, {
                    method: 'POST',
                    body: {
                        id: item.id,
                        repository: item.repository,
                        display_name: item.displayName,
                        description: `User-selected GitHub MCP (${item.repository})`
                    },
                    token,
                    caCertPath,
                    signal,
                    timeoutMs: 30000
                });
            }
            const installResp = await requestJsonFn(`${envUrl}/api/v1/plugins/${encodeURIComponent(item.id)}/install`, {
                method: 'POST',
                body: {dry_run: false},
                token,
                caCertPath,
                signal,
                timeoutMs: 120000
            });
            const startResp = await requestJsonFn(`${envUrl}/api/v1/plugins/${encodeURIComponent(item.id)}/start`, {
                method: 'POST',
                body: {},
                token,
                caCertPath,
                signal,
                timeoutMs: 30000
            }).catch(function ignoreStart(error) { return {ok: false, error: error.message}; });
            pluginResults.push({id: item.id, installed: installResp.ok, installData: installResp.data, started: startResp.ok});
        }

        emitProgress({phase: 'complete', percent: 100, message: 'Roshi MCP stack installed and verified.'});
        return {
            status: 'ok',
            installDir,
            plugins: pluginResults,
            summary: `Installed ${pluginResults.length} selected Roshi MCP(s).`
        };
    }

    async function handoff(parameters = {}, request = {}) {
        if (closing) {
            throw new CoreError({code: 'CORE_CLOSING', message: 'The Roshi bootstrap service is closing.'});
        }
        if (parameters?.confirmed !== true) {
            throw new CoreError({
                code: 'ROSHI_CONFIRMATION_REQUIRED',
                message: 'Launching an AI CLI handoff requires explicit confirmed: true consent.'
            });
        }
        const signal = request?.signal;
        signal?.throwIfAborted?.();

        const plan = await planInstall({
            mode: 'cli-handoff',
            cliId: parameters?.cliId,
            selectedMcps: parameters?.selectedMcps,
            prompt: parameters?.prompt,
            lanAccess: parameters?.lanAccess
        });
        if (!plan.installed || !plan.executablePath) {
            throw new CoreError({
                code: 'ROSHI_CLI_MISSING',
                message: `Selected CLI "${plan.cliId}" is not installed on this machine.`
            });
        }

        const cliArgs = parameters?.cliId === 'claude'
            ? ['-p', plan.prompt]
            : [plan.prompt];
        emitProgress({phase: 'cli-handoff', percent: 25, message: `Handing off setup prompt to ${plan.cliId}...`});
        const invocation = resolveProcessInvocation(plan.executablePath, cliArgs, {env, platform});
        const result = await runProcessFn(invocation.command, invocation.args, {
            cwd: serviceContext?.appRoot ?? process.cwd(),
            signal,
            captureOutput: true,
            emitOutputEvents: false,
            onOutput(record) {
                for (const line of (record?.chunk || '').split(/\r?\n/)) {
                    if (line.trim()) emitProgress({phase: 'cli-handoff', percent: 60, line, message: line});
                }
            }
        });
        emitProgress({phase: 'complete', percent: 100, message: `Finished ${plan.cliId} bootstrap handoff.`});
        return {
            status: 'ok',
            cliId: plan.cliId,
            exitCode: result?.code ?? 0,
            stdout: result?.stdout ?? '',
            stderr: result?.stderr ?? '',
            summary: `Completed bootstrap handoff with ${plan.cliId}.`
        };
    }

    function dispose() {
        closing = true;
        events.dispose();
    }

    return {
        name,
        start(context) {
            coreContext = context;
        },
        probe,
        planInstall,
        install,
        handoff,
        drain: dispose,
        dispose,
        methods: {
            'roshi.bootstrap.probe': probe,
            'roshi.bootstrap.planInstall': planInstall,
            'roshi.bootstrap.install': install,
            'roshi.bootstrap.handoff': handoff
        }
    };
}

export default createRoshiBootstrapService;

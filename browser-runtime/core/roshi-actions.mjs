import Is from 'strong-type';
import {
    createRoshiError,
    normalizeRoshiAbort,
    probeRoshiEndpoints,
    resolveRoshiEndpointCandidates,
    roshiRequestJson
} from '../ai/roshi-http.mjs';
import {normalizeMcpSelectionList, ROSHI_ENV_DEFAULT_URL} from './roshi-bootstrap.mjs';
import {subscribeCoreClient} from './client.mjs';

const is = new Is(false);

function deepEqualValues(left, right, seen = new WeakMap()) {
    if (Object.is(left, right)) return true;
    if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object') {
        return false;
    }
    if (is.array(left) !== is.array(right)) return false;
    const prev = seen.get(left);
    if (prev === right) return true;
    seen.set(left, right);

    if (is.array(left)) {
        if (left.length !== right.length) return false;
        for (let i = 0; i < left.length; i += 1) {
            if (!deepEqualValues(left[i], right[i], seen)) return false;
        }
        return true;
    }
    const leftKeys = Object.keys(left);
    const rightKeys = Object.keys(right);
    if (leftKeys.length !== rightKeys.length) return false;
    for (const key of leftKeys) {
        if (!Object.hasOwn(right, key)) return false;
        if (!deepEqualValues(left[key], right[key], seen)) return false;
    }
    return true;
}

function classifyHttpPolicyError(error) {
    if (!error) return error;
    const body = error.responseBody;
    const text = `${error.message || ''} ${body?.error || ''} ${body?.message || ''}`.toLowerCase();
    if (text.includes('policylocked') || text.includes('privacy policy') || text.includes('ignore list')) {
        return createRoshiError(
            body?.error || body?.message || error.message,
            'ROSHI_POLICY_LOCKED',
            {status: error.status}
        );
    }
    if (text.includes('needs_auth') || error.code === 'ROSHI_AUTH_REQUIRED') {
        return createRoshiError(
            body?.error || body?.message || error.message,
            'ROSHI_AUTH_REQUIRED',
            {status: error.status}
        );
    }
    return error;
}

function extractSummary(mcpId, toolName, args, result) {
    const data = is.object(result) ? result : {};
    return {
        mcpId,
        toolName: toolName || null,
        recipient: data.recipient ?? data.to ?? args?.recipient ?? args?.to ?? args?.space ?? null,
        account: data.account ?? args?.account ?? null,
        subject: data.subject ?? args?.subject ?? null,
        body: data.body ?? data.text ?? args?.body ?? args?.text ?? null,
        attachments: is.array(data.attachments) ? [...data.attachments] : (is.array(args?.attachments) ? [...args.attachments] : []),
        policyState: data.policy_state ?? null
    };
}

/**
 * Format a concise human-review confirmation prompt for any dry-run preview before sending.
 * Preserves complete message text and recipient metadata without truncation.
 * @param {{ summary?: Record<string, unknown>, mcpId?: string }} preview
 */
export function buildActionConfirmationSummary(preview) {
    const summary = preview?.summary ?? preview ?? {};
    const lines = [
        `Target MCP: ${summary.mcpId || 'unknown'}`,
        ...(summary.toolName ? [`Action: ${summary.toolName}`] : []),
        ...(summary.account ? [`From Account: ${summary.account}`] : []),
        ...(summary.recipient ? [`Recipient / Target: ${summary.recipient}`] : []),
        ...(summary.subject ? [`Subject: ${summary.subject}`] : []),
        ...(is.array(summary.attachments) && summary.attachments.length ? [`Attachments: ${summary.attachments.join(', ')}`] : []),
        ...(summary.body ? ['', String(summary.body)] : [])
    ];
    return lines.join('\n');
}

/**
 * Cross-host, permission-gated Roshi MCP Action & Messaging Bridge.
 * Discovers installed messaging/action MCPs (first-class Roshi IDs or custom GitHub repos)
 * and enforces mandatory `dry_run: true` preview before explicit `confirmed: true` send.
 * @param {Record<string, unknown>} [options]
 */
export function createRoshiActionClient(options = {}) {
    if (!options || !is.object(options) || is.array(options)) {
        throw new TypeError('createRoshiActionClient options must be an object.');
    }

    const fetchImpl = options.fetch ?? globalThis.fetch;
    const suppliedClient = options.client;
    let envUrl = options.envUrl ?? ROSHI_ENV_DEFAULT_URL;
    let token = options.token;
    let getToken = options.getToken;
    let coreClient = null;
    let stopSub = null;
    const pendingBrowserPreviews = new Map();

    function bindCore(next) {
        const client = next && is.object(next) && Object.hasOwn(next, 'client') ? next.client : next;
        coreClient = client ?? null;
    }

    if (suppliedClient === undefined) {
        stopSub = subscribeCoreClient(bindCore);
    } else {
        bindCore(suppliedClient);
    }

    function configure(next = {}) {
        if (next.envUrl !== undefined) envUrl = next.envUrl;
        if (next.token !== undefined) token = next.token;
        if (next.getToken !== undefined) getToken = next.getToken;
    }

    async function discoverCapabilities({selectedMcps, signal, timeoutMs = 3000} = {}) {
        if (signal?.aborted) throw normalizeRoshiAbort(signal.reason);
        const normalizedSelection = is.array(selectedMcps) ? normalizeMcpSelectionList(selectedMcps) : null;

        if (coreClient) {
            try {
                return await coreClient.invoke('roshi.actions.discover', {
                    envUrl,
                    selectedMcps: normalizedSelection ?? undefined
                }, {signal});
            } catch (error) {
                if (signal?.aborted) throw normalizeRoshiAbort(error);
            }
        }

        const candidates = resolveRoshiEndpointCandidates({baseUrl: envUrl, token, getToken}, ROSHI_ENV_DEFAULT_URL);
        const probe = await probeRoshiEndpoints(candidates, '/api/v1/health', {signal, timeoutMs, fetchImpl});
        if (!probe.reachable || !probe.selected) {
            return {envUrl, envReachable: false, targets: []};
        }
        const [mkt, svc] = await Promise.all([
            roshiRequestJson(probe.selected, '/api/v1/marketplace?probe_daemons=1', {signal, timeoutMs, fetchImpl}).catch(function ignoreMkt() { return null; }),
            roshiRequestJson(probe.selected, '/api/v1/services/status', {signal, timeoutMs, fetchImpl}).catch(function ignoreSvc() { return null; })
        ]);
        const marketplace = is.array(mkt?.plugins) ? mkt.plugins : [];
        const servicesStatus = is.array(svc?.services) ? svc.services : [];
        const svcById = new Map(servicesStatus.map(function mapSvc(item) { return [item.id, item]; }));
        const mktById = new Map(marketplace.map(function mapMkt(item) { return [item.id, item]; }));
        const candidateIds = normalizedSelection
            ? normalizedSelection.map(function readId(item) { return item.id; })
            : [...new Set([...mktById.keys(), ...svcById.keys()])];

        const targets = candidateIds.map(function buildTarget(id) {
            const mktItem = mktById.get(id) ?? {};
            const svcItem = svcById.get(id) ?? {};
            const selItem = normalizedSelection?.find(function match(item) { return item.id === id; });
            return {
                id,
                displayName: mktItem.display_name ?? selItem?.displayName ?? id,
                category: mktItem.category ?? (selItem?.kind === 'github' ? 'Custom' : 'MCP'),
                repository: mktItem.repository ?? selItem?.repository ?? '',
                installed: mktItem.installed === true || svcItem.installed === true,
                running: mktItem.running === true || svcItem.running === true || mktItem.daemon_healthy === true,
                daemonUrl: mktItem.local_hostname ? `https://${mktItem.local_hostname}` : (svcItem.url ?? null),
                stdio: null
            };
        });

        return {envUrl: probe.selected.url, envReachable: true, targets};
    }

    async function previewAction({
        mcpId,
        toolName = '',
        endpointUrl = '',
        path = '/api/v1/actions/execute',
        method = 'POST',
        stdio = null,
        arguments: args = {},
        token: actionToken,
        getToken: getActionToken,
        signal
    } = {}) {
        if (signal?.aborted) throw normalizeRoshiAbort(signal.reason);
        if (!is.string(mcpId) || !mcpId.trim()) {
            throw new TypeError('previewAction() requires a nonempty mcpId.');
        }

        if (coreClient) {
            return await coreClient.invoke('roshi.actions.preview', {
                mcpId,
                toolName,
                endpointUrl,
                path,
                method,
                stdio,
                arguments: {...args, dry_run: true}
            }, {signal});
        }

        if (!is.string(endpointUrl) || !endpointUrl.trim()) {
            throw createRoshiError(
                'Browser PWA previewAction() requires an HTTPS endpointUrl for the target Roshi MCP.',
                'ROSHI_ACTION_TRANSPORT_UNAVAILABLE'
            );
        }
        const candidates = resolveRoshiEndpointCandidates({
            baseUrl: endpointUrl,
            token: actionToken ?? token,
            getToken: getActionToken ?? getToken
        });
        const target = candidates[0];
        const cleanArgs = args && is.object(args) && !is.array(args) ? {...args} : {};
        const dryRunBody = {...cleanArgs, dry_run: true};

        let result;
        try {
            result = await roshiRequestJson(target, path, {
                method,
                body: dryRunBody,
                signal,
                fetchImpl
            });
        } catch (error) {
            throw classifyHttpPolicyError(error);
        }

        const previewId = globalThis.crypto?.randomUUID?.() ?? `preview_${Date.now()}_${Math.random()}`;
        pendingBrowserPreviews.set(previewId, {
            mcpId: mcpId.trim(),
            toolName,
            target,
            path,
            method,
            arguments: cleanArgs
        });

        return {
            previewId,
            dryRun: true,
            summary: extractSummary(mcpId.trim(), toolName, cleanArgs, result),
            result
        };
    }

    async function confirmAction({
        previewId,
        confirmed = false,
        mcpId,
        toolName,
        arguments: args,
        signal
    } = {}) {
        if (signal?.aborted) throw normalizeRoshiAbort(signal.reason);
        if (confirmed !== true) {
            throw createRoshiError(
                'Executing an outbound Roshi action requires confirmed: true after user review of the dry-run preview.',
                'ROSHI_CONFIRMATION_REQUIRED'
            );
        }

        if (coreClient) {
            return await coreClient.invoke('roshi.actions.confirm', {
                previewId,
                confirmed: true,
                mcpId,
                toolName,
                arguments: args
            }, {signal});
        }

        const stored = is.string(previewId) ? pendingBrowserPreviews.get(previewId) : null;
        if (!stored) {
            throw createRoshiError(
                'An active unconsumed dry-run previewId is required before confirming outbound execution.',
                'ROSHI_PREVIEW_REQUIRED'
            );
        }

        const checkArgs = args && is.object(args) && !is.array(args) ? args : stored.arguments;
        if (
            (is.string(mcpId) && mcpId.trim() !== stored.mcpId)
            || (is.string(toolName) && toolName.trim() !== stored.toolName)
            || !deepEqualValues(checkArgs, stored.arguments)
        ) {
            throw createRoshiError(
                'Confirmed payload did not match the inspected dry-run preview.',
                'ROSHI_PREVIEW_MISMATCH'
            );
        }

        pendingBrowserPreviews.delete(previewId);

        let result;
        try {
            result = await roshiRequestJson(stored.target, stored.path, {
                method: stored.method,
                body: {...stored.arguments, dry_run: false},
                signal,
                fetchImpl
            });
        } catch (error) {
            throw classifyHttpPolicyError(error);
        }

        return {
            dryRun: false,
            status: 'executed',
            summary: extractSummary(stored.mcpId, stored.toolName, stored.arguments, result),
            result
        };
    }

    function dispose() {
        stopSub?.();
        pendingBrowserPreviews.clear();
    }

    return {
        configure,
        discoverCapabilities,
        previewAction,
        confirmAction,
        buildConfirmationSummary: buildActionConfirmationSummary,
        dispose
    };
}

export default createRoshiActionClient;

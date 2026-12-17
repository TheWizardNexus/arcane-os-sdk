import Is from 'strong-type';
import {CoreError} from '../../../browser-runtime/core/contracts.mjs';
import {createArcaneEventSource} from '../../event-manager.mjs';
import {detectAntigravityCli, openAntigravityAcpSession} from '../../antigravity/acp.mjs';

const is = new Is(false);

function messagesToAcpText(payload = {}) {
    if (is.string(payload.text) && payload.text.trim()) {
        return payload.text;
    }
    const messages = is.array(payload.messages) ? payload.messages : [];
    if (messages.length === 0) {
        return '';
    }
    if (messages.length === 1 && is.string(messages[0]?.content)) {
        return messages[0].content;
    }
    return messages.map(function formatTurn(message) {
        const role = is.string(message?.role) ? message.role : 'user';
        const content = is.string(message?.content) ? message.content : JSON.stringify(message?.content ?? '');
        return `[${role}]\n${content}`;
    }).join('\n\n');
}

/**
 * Lazy Native Desktop Core service exposing optional user-installed Google Antigravity CLI
 * (`agy acp`). Performs zero process spawning or detection I/O until invoked.
 */
export function createAntigravityService(configuration = {}, serviceContext = {}) {
    const name = configuration?.name ?? 'antigravity-cli';
    const executable = configuration?.executable;
    const toolAccess = configuration?.toolAccess ?? 'none';
    const cwdDefault = configuration?.cwd ?? serviceContext?.appRoot ?? process.cwd();
    const detectFn = configuration?.detect ?? detectAntigravityCli;
    const openSessionFn = configuration?.openSession ?? openAntigravityAcpSession;

    const events = createArcaneEventSource({}, {
        source: 'core-antigravity',
        eventTypes: ['antigravity.state', 'antigravity.chunk']
    });

    let coreContext = null;
    let activeSession = null;
    let activeSessionPromise = null;
    let activeAcpSessionId = null;
    let lastDetection = null;
    let activePrompts = 0;
    let closing = null;

    function snapshot() {
        return {
            service: name,
            installed: lastDetection?.installed ?? null,
            executablePath: lastDetection?.executablePath ?? null,
            desktopAppFound: lastDetection?.desktopAppFound ?? null,
            desktopAppPath: lastDetection?.desktopAppPath ?? null,
            sessionState: activeSession?.status?.state ?? 'idle',
            toolAccess,
            activePrompts,
            closing: Boolean(closing)
        };
    }

    function publishState() {
        const state = snapshot();
        events.dispatch('antigravity.state', state);
        coreContext?.emit('antigravity.state', state);
        return state;
    }

    async function ensureSession(cwd = cwdDefault, signal) {
        if (closing) {
            throw new CoreError({code: 'CORE_CLOSING', message: 'The Antigravity service is closing.'});
        }
        if (activeSession && activeSession.status?.state === 'ready' && activeAcpSessionId) {
            return {session: activeSession, sessionId: activeAcpSessionId};
        }
        if (activeSessionPromise) {
            return await activeSessionPromise;
        }
        activeSessionPromise = (async function startLazySession() {
            const session = await openSessionFn({
                executable,
                cwd,
                toolAccess
            });
            if (closing || signal?.aborted) {
                await session.dispose();
                throw new CoreError({name: 'AbortError', code: 'ARCANE_AI_REQUEST_ABORTED', message: 'Antigravity session startup aborted.'});
            }
            const created = await session.createSession({cwd, mcpServers: [], signal});
            activeSession = session;
            activeAcpSessionId = created.sessionId;
            publishState();
            return {session, sessionId: created.sessionId};
        })();
        try {
            return await activeSessionPromise;
        } finally {
            activeSessionPromise = null;
        }
    }

    async function detect() {
        lastDetection = await detectFn({executable});
        publishState();
        return lastDetection;
    }

    async function prompt(parameters = {}, request = {}) {
        if (closing) {
            throw new CoreError({code: 'CORE_CLOSING', message: 'The Antigravity service is closing.'});
        }
        const signal = request?.signal;
        if (signal?.aborted) {
            throw new CoreError({name: 'AbortError', code: 'ARCANE_AI_REQUEST_ABORTED', message: 'Antigravity prompt cancelled.'});
        }

        const detection = await detect();
        if (!detection.installed) {
            throw new CoreError({
                code: 'ARCANE_ANTIGRAVITY_CLI_MISSING',
                message: 'User-installed `agy` CLI was not found on this machine. Install Google Antigravity CLI separately; Arcane OS never bundles or auto-downloads it.'
            });
        }

        const model = is.string(parameters?.model) && parameters.model.trim() ? parameters.model.trim() : 'agy-acp';
        const promptBlocks = is.array(parameters?.prompt) ? parameters.prompt : undefined;
        const promptText = promptBlocks ? undefined : messagesToAcpText(parameters?.payload ?? parameters);
        if (!promptBlocks && (!is.string(promptText) || !promptText.trim())) {
            throw new TypeError('Antigravity prompt requires nonempty prompt blocks, text, or messages.');
        }

        activePrompts += 1;
        publishState();

        try {
            const {session, sessionId} = await ensureSession(parameters?.cwd ?? cwdDefault, signal);
            const streamId = is.string(parameters?.streamId) && parameters.streamId ? parameters.streamId : null;
            const result = await session.prompt({
                sessionId,
                prompt: promptBlocks,
                text: promptText,
                signal,
                onUpdate(updateEvent) {
                    if (streamId && updateEvent?.text) {
                        const chunk = {
                            id: `agy_${sessionId}`,
                            object: 'chat.completion.chunk',
                            model,
                            choices: [{
                                index: 0,
                                delta: {content: updateEvent.text},
                                finish_reason: null
                            }]
                        };
                        coreContext?.emit('antigravity.chunk', {streamId, chunk});
                    }
                }
            });
            return {
                id: `agy_${sessionId}`,
                object: 'chat.completion',
                model,
                choices: [{
                    index: 0,
                    message: {role: 'assistant', content: result.content},
                    finish_reason: result.stopReason || 'stop'
                }],
                stopReason: result.stopReason
            };
        } finally {
            activePrompts = Math.max(0, activePrompts - 1);
            publishState();
        }
    }

    async function closeSession() {
        const current = activeSession;
        activeSession = null;
        activeAcpSessionId = null;
        if (current) {
            await current.dispose().catch(function ignoreSessionClose() {});
        }
        return publishState();
    }

    async function dispose() {
        if (closing) return await closing;
        closing = (async function closeService() {
            await closeSession();
            events.dispose();
        })();
        return await closing;
    }

    return {
        name,
        start(context) {
            coreContext = context;
        },
        detect,
        status: snapshot,
        prompt,
        closeSession,
        drain: dispose,
        dispose,
        methods: {
            'antigravity.detect': detect,
            'antigravity.status': snapshot,
            'antigravity.prompt': function handlePrompt(parameters, request) {
                return prompt(parameters, request);
            },
            'antigravity.close': {lifetime: 'service', handle: closeSession}
        }
    };
}

export default createAntigravityService;

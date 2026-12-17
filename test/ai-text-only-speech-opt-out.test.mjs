import assert from 'node:assert/strict';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

import test from '../src/testing.mjs';
import {createArcaneEventSource} from 'arcane-os/event-manager';
import {
    getAIPreferenceRuntimeOptions,
    getAIPreferencesForRuntime,
    normalizeAIPreferenceRuntimeOptions,
    setAIPreferenceRuntimeOverride
} from 'arcane-os/ai-preference-runtime';
import {
    AI_MODEL_AUTHORITY_PROTOCOL,
    AI_PROVIDER_PROTOCOL
} from 'arcane-os/ai-provider-runtime';
import {repositoryRoot} from './helpers.mjs';

const aiModuleUrl = pathToFileURL(
    path.join(repositoryRoot, 'runtime', 'arcane', 'modules', 'AI.js')
).href;

function formatLogEntry(method, args) {
    return {
        method,
        args,
        text: args.map(value => {
            if (typeof value === 'string') {
                return value;
            }
            try {
                return JSON.stringify(value);
            } catch {
                return String(value);
            }
        }).join(' ')
    };
}

function createExternalLLMProvider(id = 'boss-gcloud') {
    let loaded = false;
    let state = 'unloaded';
    return {
        protocol: AI_PROVIDER_PROTOCOL,
        role: 'llm',
        id,
        localOnly: false,
        catalog() {
            return [{id: 'gemini-3.5-flash-lite'}];
        },
        inspect(selection) {
            return {
                available: true,
                authority: {
                    protocol: AI_MODEL_AUTHORITY_PROTOCOL,
                    providerId: id,
                    modelId: selection.modelId
                }
            };
        },
        status() {
            return {state, loaded, busy: false};
        },
        async load({progress}) {
            progress({
                phase: 'initialize',
                completed: 1,
                total: 1,
                unit: 'items',
                heartbeat: false
            });
            loaded = true;
            state = 'ready';
        },
        async request() {
            return {text: 'ok'};
        },
        async unload() {
            loaded = false;
            state = 'unloaded';
        },
        async dispose() {
            loaded = false;
            state = 'disposed';
        }
    };
}

function installBrowserEnvironment(t, initialUser) {
    const previousGlobals = new Map(
        ['window', 'user', 'document', 'localStorage'].map(key => [
            key,
            Object.getOwnPropertyDescriptor(globalThis, key)
        ])
    );
    const previousConsole = new Map(
        ['info', 'debug', 'warn'].map(method => [
            method,
            console[method]
        ])
    );
    const registrationKey = Symbol.for('arcane.ai.user-ready-registration');
    const previousRegistration = globalThis[registrationKey];
    const storage = new Map();
    const localStorage = {
        getItem(key) { return storage.get(String(key)) ?? null; },
        setItem(key, value) { storage.set(String(key), String(value)); },
        removeItem(key) { storage.delete(String(key)); }
    };
    const windowTarget = new EventTarget();
    const documentObject = {
        documentElement: {dataset: {arcaneAppId: 'text-only-speech-opt-out-test'}},
        querySelector() { return null; }
    };
    windowTarget.dbopfs = {ready: false, get() {}};
    windowTarget.user = initialUser;
    windowTarget.document = documentObject;
    windowTarget.localStorage = localStorage;
    globalThis.window = windowTarget;
    globalThis.user = initialUser;
    globalThis.document = documentObject;
    globalThis.localStorage = localStorage;

    const logs = [];
    for (const method of ['info', 'debug', 'warn']) {
        console[method] = function captureConsoleLog(...args) {
            logs.push(formatLogEntry(method, args));
        };
    }

    let restored = false;
    function restore() {
        if (restored) {
            return;
        }
        restored = true;
        for (const [method, original] of previousConsole) {
            console[method] = original;
        }
        try {
            globalThis[registrationKey]?.dispose?.();
        } catch {}
        if (previousRegistration !== undefined) {
            globalThis[registrationKey] = previousRegistration;
        } else {
            delete globalThis[registrationKey];
        }
        for (const [key, descriptor] of previousGlobals) {
            if (descriptor) {
                Object.defineProperty(globalThis, key, descriptor);
            } else {
                delete globalThis[key];
            }
        }
    }

    t.after(restore);

    return {windowTarget, logs, restore};
}

async function resetAIInstance(ai, unregisterHandlers = []) {
    if (ai) {
        await Promise.all([
            ai.providerRuntime.unload('llm').catch(() => {}),
            ai.providerRuntime.unload('stt').catch(() => {}),
            ai.providerRuntime.unload('tts').catch(() => {})
        ]);
        await ai.configureProviders({
            llm: {default: null, localOnly: null},
            stt: {default: null, localOnly: null},
            tts: {default: null, localOnly: null}
        });
    }
    for (const unregister of unregisterHandlers) {
        try {
            unregister();
        } catch {}
    }
    if (globalThis.window) {
        delete globalThis.window.ai;
    }
}

function assertNoSpeechRegistrationOrShutdownChurn(logs, phaseLabel) {
    const speechRegisterLogs = logs.filter(entry =>
        entry.text.includes('[Arcane speech runtime]')
        && (
            /\b(register|unregister)(?:\.result)?\b/.test(entry.text)
            || entry.text.includes('LOCAL_SPEACH')
        )
    );
    assert.deepEqual(
        speechRegisterLogs,
        [],
        `${phaseLabel}: unexpected speech provider registration logs`
    );

    const stopAudioLogs = logs.filter(entry =>
        entry.text.includes('[Arcane speech]') && entry.text.includes('stopAudio')
    );
    assert.deepEqual(
        stopAudioLogs,
        [],
        `${phaseLabel}: unexpected stopAudio trace logs`
    );

    const muteOrUnloadLogs = logs.filter(entry =>
        entry.text.includes('[Arcane speech runtime]')
        && (
            entry.text.includes('setSpeechMuted')
            || (entry.text.includes('cancel') && entry.text.includes('tts'))
            || (entry.text.includes('unload') && entry.text.includes('tts'))
        )
    );
    assert.deepEqual(
        muteOrUnloadLogs,
        [],
        `${phaseLabel}: unexpected TTS mute/cancel/unload churn logs`
    );
}

test(
    'text-only pre-init opt-outs avoid LOCAL_SPEACH registration and startProviders speech churn',
    async function textOnlyPreInitAndStartupContract(t) {
        await t.test(
            'BOSS positional null override before singleton instantiation registers zero speech providers and zero churn on startProviders and model switch',
            async st => {
                const user = {
                    ready: false,
                    developer: true,
                    preferredModels: [
                        'TWIN',
                        'LOCAL_SPEACH',
                        'LOCAL_SPEACH',
                        'TWIN',
                        'LOCAL_SPEACH',
                        'LOCAL_SPEACH'
                    ]
                };
                const {windowTarget, logs, restore} = installBrowserEnvironment(st, user);
                let unregisterBoss = null;
                let ai = null;
                try {
                    const userSource = createArcaneEventSource(user, {
                        source: 'synthetic-user',
                        eventTypes: ['user-entity-loaded']
                    });

                    setAIPreferenceRuntimeOverride(user, [
                        'boss-gcloud',
                        null,
                        null,
                        'gemini-3.5-flash-lite',
                        null,
                        null
                    ]);
                    assert.equal(getAIPreferenceRuntimeOptions(user), null);

                    await import(`${aiModuleUrl}?case=boss-pre-init`);
                    assert.equal(windowTarget.ai, undefined);

                    user.ready = true;
                    userSource.dispatch('user-entity-loaded', {user});

                    ai = windowTarget.ai;
                    assert.ok(ai, 'window.ai should initialize on user-entity-loaded');
                    assertNoSpeechRegistrationOrShutdownChurn(logs.splice(0), 'BOSS singleton init');
                    assert.equal(ai.llmService, 'boss-gcloud');
                    assert.equal(ai.model, 'gemini-3.5-flash-lite');
                    assert.equal(ai.sttService, '');
                    assert.equal(ai.ttsService, '');
                    assert.equal(ai.modelSTT, '');
                    assert.equal(ai.modelTTS, '');
                    assert.equal(ai.providerRuntime.hasProvider('stt', 'LOCAL_SPEACH'), false);
                    assert.equal(ai.providerRuntime.hasProvider('tts', 'LOCAL_SPEACH'), false);
                    assert.equal(ai.providerRuntime.selection('stt'), null);
                    assert.equal(ai.providerRuntime.selection('tts'), null);
                    assert.equal(ai.providerRuntime.status('stt').state, 'unavailable');
                    assert.equal(ai.providerRuntime.status('tts').state, 'unavailable');

                    unregisterBoss = ai.providerRuntime.register(
                        createExternalLLMProvider('boss-gcloud')
                    );
                    logs.length = 0;

                    const startup = await ai.startProviders({
                        startLanguageModel: true,
                        startMuted: true,
                        startTranscription: false
                    });
                    await startup.barrier;
                    const settled = await startup.settled;
                    assertNoSpeechRegistrationOrShutdownChurn(logs.splice(0), 'BOSS startProviders');
                    assert.equal(settled.chatReady, true);
                    assert.equal(settled.roles.llm.requested, true);
                    assert.equal(settled.roles.llm.state.state, 'ready');
                    assert.equal(settled.roles.llm.state.loaded, true);
                    assert.equal(settled.roles.stt.requested, false);
                    assert.equal(settled.roles.stt.state.state, 'unavailable');
                    assert.equal(settled.roles.tts.requested, false);
                    assert.equal(settled.roles.tts.state.state, 'unavailable');
                    assert.equal(ai.muted, true);

                    await ai.providerRuntime.unload('llm');
                    logs.length = 0;
                    assert.equal(
                        ai.setAI('TWIN', undefined, undefined, 'openai-gpt-oss-20b'),
                        true
                    );
                    assertNoSpeechRegistrationOrShutdownChurn(logs.splice(0), 'BOSS subsequent LLM setAI');
                    assert.equal(ai.llmService, 'TWIN');
                    assert.equal(ai.model, 'openai-gpt-oss-20b');
                    assert.equal(ai.sttService, '');
                    assert.equal(ai.ttsService, '');
                    assert.equal(ai.modelSTT, '');
                    assert.equal(ai.modelTTS, '');
                    assert.equal(ai.providerRuntime.hasProvider('stt', 'LOCAL_SPEACH'), false);
                    assert.equal(ai.providerRuntime.hasProvider('tts', 'LOCAL_SPEACH'), false);
                } finally {
                    setAIPreferenceRuntimeOverride(user, null);
                    await resetAIInstance(ai, unregisterBoss ? [unregisterBoss] : []);
                    restore();
                }
            }
        );

        await t.test(
            'setAIPreferenceRuntimeOverride options override saved LOCAL_SPEACH tuples on singleton initialization',
            async st => {
                const optionCases = [
                    {
                        label: 'textOnly: true keeping saved LLM from user.preferredModels',
                        preferences: undefined,
                        options: {textOnly: true},
                        expectedLlm: 'TWIN',
                        expectedModel: 'openai-gpt-oss-120b'
                    },
                    {
                        label: 'speech: false with null tuple clearing override back to user.preferredModels',
                        preferences: null,
                        options: {speech: false},
                        expectedLlm: 'TWIN',
                        expectedModel: 'openai-gpt-oss-120b'
                    },
                    {
                        label: 'stt: null and tts: null overriding explicit LOCAL_SPEACH tuple entries',
                        preferences: [
                            'boss-gcloud',
                            'LOCAL_SPEACH',
                            'LOCAL_SPEACH',
                            'gemini-3.5-flash-lite',
                            'LOCAL_SPEACH',
                            'LOCAL_SPEACH'
                        ],
                        options: {stt: null, tts: null},
                        expectedLlm: 'boss-gcloud',
                        expectedModel: 'gemini-3.5-flash-lite'
                    }
                ];

                for (let index = 0; index < optionCases.length; index += 1) {
                    const scenario = optionCases[index];
                    const user = {
                        ready: true,
                        developer: true,
                        preferredModels: [
                            'TWIN',
                            'LOCAL_SPEACH',
                            'LOCAL_SPEACH',
                            'TWIN',
                            'LOCAL_SPEACH',
                            'LOCAL_SPEACH'
                        ]
                    };
                    const {windowTarget, logs, restore} = installBrowserEnvironment(st, user);
                    let ai = null;
                    try {
                        setAIPreferenceRuntimeOverride(user, scenario.preferences, scenario.options);
                        assert.deepEqual(getAIPreferenceRuntimeOptions(user), scenario.options);
                        if (scenario.preferences === undefined || scenario.preferences === null) {
                            assert.deepEqual(getAIPreferencesForRuntime(user), user.preferredModels);
                        }

                        await import(`${aiModuleUrl}?case=override-options-${index}`);
                        ai = windowTarget.ai;
                        assert.ok(ai, `${scenario.label}: window.ai should initialize`);
                        assertNoSpeechRegistrationOrShutdownChurn(logs.splice(0), scenario.label);
                        assert.equal(ai.llmService, scenario.expectedLlm);
                        assert.equal(ai.model, scenario.expectedModel);
                        assert.equal(ai.sttService, '');
                        assert.equal(ai.ttsService, '');
                        assert.equal(ai.modelSTT, '');
                        assert.equal(ai.modelTTS, '');
                        assert.equal(ai.providerRuntime.hasProvider('stt', 'LOCAL_SPEACH'), false);
                        assert.equal(ai.providerRuntime.hasProvider('tts', 'LOCAL_SPEACH'), false);
                    } finally {
                        setAIPreferenceRuntimeOverride(user, null);
                        assert.equal(getAIPreferenceRuntimeOptions(user), null);
                        await resetAIInstance(ai);
                        restore();
                    }
                }
            }
        );

        await t.test(
            'direct AI constructor forms support positional, options, object, single-role, and all-null opt-out plus later opt-in',
            async st => {
                const {default: AI} = await import(`${aiModuleUrl}?case=direct-forms`);

                {
                    const {windowTarget, logs, restore} = installBrowserEnvironment(st, {
                        ready: true,
                        developer: true
                    });
                    let ai = null;
                    try {
                        ai = new AI('TWIN', null, null, 'TWIN');
                        windowTarget.ai = ai;
                        assertNoSpeechRegistrationOrShutdownChurn(logs.splice(0), '4-arg positional null');
                        assert.equal(ai.llmService, 'TWIN');
                        assert.equal(ai.sttService, '');
                        assert.equal(ai.ttsService, '');
                        assert.equal(ai.providerRuntime.hasProvider('stt', 'LOCAL_SPEACH'), false);
                        assert.equal(ai.providerRuntime.hasProvider('tts', 'LOCAL_SPEACH'), false);
                    } finally {
                        await resetAIInstance(ai);
                        restore();
                    }
                }

                {
                    const {windowTarget, logs, restore} = installBrowserEnvironment(st, {
                        ready: true,
                        developer: true
                    });
                    let ai = null;
                    try {
                        ai = new AI({textOnly: true, startLanguageModel: false});
                        windowTarget.ai = ai;
                        assertNoSpeechRegistrationOrShutdownChurn(logs.splice(0), '1st-arg object textOnly');
                        assert.equal(ai.llmService, 'TWIN');
                        assert.equal(ai.sttService, '');
                        assert.equal(ai.ttsService, '');
                        assert.equal(ai.providerRuntime.hasProvider('stt', 'LOCAL_SPEACH'), false);
                        assert.equal(ai.providerRuntime.hasProvider('tts', 'LOCAL_SPEACH'), false);
                    } finally {
                        await resetAIInstance(ai);
                        restore();
                    }
                }

                {
                    const {windowTarget, logs, restore} = installBrowserEnvironment(st, {
                        ready: true,
                        developer: true
                    });
                    let ai = null;
                    try {
                        ai = new AI('TWIN', '', '', 'TWIN', '', '', {stt: null, tts: false});
                        windowTarget.ai = ai;
                        assertNoSpeechRegistrationOrShutdownChurn(logs.splice(0), '7th-arg stt:null tts:false');
                        assert.equal(ai.llmService, 'TWIN');
                        assert.equal(ai.sttService, '');
                        assert.equal(ai.ttsService, '');
                        assert.equal(ai.providerRuntime.hasProvider('stt', 'LOCAL_SPEACH'), false);
                        assert.equal(ai.providerRuntime.hasProvider('tts', 'LOCAL_SPEACH'), false);

                        assert.equal(
                            ai.setAI(
                                undefined,
                                'LOCAL_SPEACH',
                                'LOCAL_SPEACH',
                                undefined,
                                'LOCAL_SPEACH',
                                'LOCAL_SPEACH'
                            ),
                            true
                        );
                        assert.equal(ai.providerRuntime.hasProvider('stt', 'LOCAL_SPEACH'), true);
                        assert.equal(ai.providerRuntime.hasProvider('tts', 'LOCAL_SPEACH'), true);
                    } finally {
                        await resetAIInstance(ai);
                        restore();
                    }
                }

                {
                    const {windowTarget, restore} = installBrowserEnvironment(st, {ready: true});
                    let aiSttDisabled = null;
                    try {
                        aiSttDisabled = new AI({stt: null});
                        windowTarget.ai = aiSttDisabled;
                        assert.equal(aiSttDisabled.sttService, '');
                        assert.equal(aiSttDisabled.ttsService, 'LOCAL_SPEACH');
                        assert.equal(aiSttDisabled.providerRuntime.hasProvider('stt', 'LOCAL_SPEACH'), false);
                        assert.equal(aiSttDisabled.providerRuntime.hasProvider('tts', 'LOCAL_SPEACH'), true);
                    } finally {
                        await resetAIInstance(aiSttDisabled);
                        restore();
                    }
                }

                {
                    const {windowTarget, restore} = installBrowserEnvironment(st, {ready: true});
                    let aiTtsDisabled = null;
                    try {
                        aiTtsDisabled = new AI({tts: false});
                        windowTarget.ai = aiTtsDisabled;
                        assert.equal(aiTtsDisabled.sttService, 'LOCAL_SPEACH');
                        assert.equal(aiTtsDisabled.ttsService, '');
                        assert.equal(aiTtsDisabled.providerRuntime.hasProvider('stt', 'LOCAL_SPEACH'), true);
                        assert.equal(aiTtsDisabled.providerRuntime.hasProvider('tts', 'LOCAL_SPEACH'), false);
                    } finally {
                        await resetAIInstance(aiTtsDisabled);
                        restore();
                    }
                }

                {
                    const {windowTarget, logs, restore} = installBrowserEnvironment(st, {
                        ready: true,
                        developer: true
                    });
                    let ai = null;
                    try {
                        ai = new AI(null, null, null, null, null, null);
                        windowTarget.ai = ai;
                        assertNoSpeechRegistrationOrShutdownChurn(logs.splice(0), 'all-null init');
                        assert.equal(ai.llmService, '');
                        assert.equal(ai.sttService, '');
                        assert.equal(ai.ttsService, '');
                        assert.equal(ai.model, '');
                        assert.equal(ai.modelTTS, '');
                        assert.equal(ai.modelSTT, '');
                        assert.equal(ai.providerRuntime.hasProvider('stt', 'LOCAL_SPEACH'), false);
                        assert.equal(ai.providerRuntime.hasProvider('tts', 'LOCAL_SPEACH'), false);
                        logs.length = 0;
                        const startup = await ai.startProviders({
                            startLanguageModel: false,
                            startMuted: true,
                            startTranscription: false
                        });
                        await startup.barrier;
                        const settled = await startup.settled;
                        assertNoSpeechRegistrationOrShutdownChurn(logs.splice(0), 'all-null startProviders');
                        assert.equal(settled.roles.llm.state.state, 'unavailable');
                        assert.equal(settled.roles.stt.state.state, 'unavailable');
                        assert.equal(settled.roles.tts.state.state, 'unavailable');
                    } finally {
                        await resetAIInstance(ai);
                        restore();
                    }
                }
            }
        );

        await t.test(
            'default, speechOnly, and active-speech mute contracts remain backwards compatible',
            async st => {
                const {default: AI} = await import(`${aiModuleUrl}?case=backwards-compat`);

                {
                    const {windowTarget, logs, restore} = installBrowserEnvironment(st, {
                        ready: true,
                        developer: true
                    });
                    let ai = null;
                    try {
                        ai = new AI();
                        windowTarget.ai = ai;
                        assert.equal(ai.llmService, 'TWIN');
                        assert.equal(ai.sttService, 'LOCAL_SPEACH');
                        assert.equal(ai.ttsService, 'LOCAL_SPEACH');
                        assert.equal(ai.providerRuntime.hasProvider('stt', 'LOCAL_SPEACH'), true);
                        assert.equal(ai.providerRuntime.hasProvider('tts', 'LOCAL_SPEACH'), true);

                        logs.length = 0;
                        const startup = await ai.startProviders({
                            startLanguageModel: false,
                            startMuted: true,
                            startTranscription: false
                        });
                        await startup.barrier;
                        await startup.settled;
                        assert.ok(
                            logs.some(entry =>
                                entry.text.includes('[Arcane speech runtime] setSpeechMuted true')
                            ),
                            'speech-enabled startup with startMuted: true should still run setSpeechMuted(true)'
                        );
                    } finally {
                        await resetAIInstance(ai);
                        restore();
                    }
                }

                {
                    const {windowTarget, restore} = installBrowserEnvironment(st, {ready: true});
                    let ai = null;
                    try {
                        ai = new AI(
                            null,
                            'LOCAL_SPEACH',
                            'LOCAL_SPEACH',
                            null,
                            'LOCAL_SPEACH',
                            'LOCAL_SPEACH'
                        );
                        windowTarget.ai = ai;
                        assert.equal(ai.llmService, '');
                        assert.equal(ai.model, '');
                        assert.equal(ai.sttService, 'LOCAL_SPEACH');
                        assert.equal(ai.ttsService, 'LOCAL_SPEACH');
                        assert.equal(ai.providerRuntime.hasProvider('stt', 'LOCAL_SPEACH'), true);
                        assert.equal(ai.providerRuntime.hasProvider('tts', 'LOCAL_SPEACH'), true);
                    } finally {
                        await resetAIInstance(ai);
                        restore();
                    }
                }
            }
        );

        await t.test(
            'option validators reject invalid or conflicting speech flags atomically with TypeError',
            async st => {
                const {restore} = installBrowserEnvironment(st, {ready: false});
                try {
                    const {default: AI} = await import(`${aiModuleUrl}?case=validation`);
                    const owner = {preferredModels: ['TWIN', '', '', 'TWIN', '', '']};
                    setAIPreferenceRuntimeOverride(owner, undefined, {textOnly: true});

                    const invalidOptions = [
                        'textOnly',
                        [],
                        null,
                        {textOnly: 'yes'},
                        {speech: 0},
                        {stt: 'LOCAL_SPEACH'},
                        {tts: 1},
                        {unknownFlag: true},
                        {textOnly: true, speech: true},
                        {textOnly: true, stt: true},
                        {textOnly: true, tts: true},
                        {speech: false, stt: true},
                        {speech: true, stt: false, tts: null},
                        Object.defineProperty({}, 'textOnly', {
                            enumerable: true,
                            get() { return true; }
                        })
                    ];

                    for (const badOption of invalidOptions) {
                        assert.throws(
                            () => normalizeAIPreferenceRuntimeOptions(badOption),
                            TypeError
                        );
                        assert.throws(
                            () => new AI('TWIN', '', '', 'TWIN', '', '', badOption),
                            TypeError
                        );
                        if (badOption && typeof badOption === 'object' && !Array.isArray(badOption)) {
                            assert.throws(() => new AI(badOption), TypeError);
                        }
                        if (badOption !== null) {
                            assert.throws(
                                () => setAIPreferenceRuntimeOverride(owner, undefined, badOption),
                                TypeError
                            );
                        }
                    }
                    assert.deepEqual(getAIPreferenceRuntimeOptions(owner), {textOnly: true});
                    setAIPreferenceRuntimeOverride(owner, null);
                } finally {
                    restore();
                }
            }
        );
    }
);

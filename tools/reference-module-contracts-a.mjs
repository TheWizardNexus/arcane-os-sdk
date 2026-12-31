export const referenceModuleContractsA=[
    {
        name:'AI.js',
        classification:'public-first-party',
        lifecycleSideEffects:'Browser import listens for user-entity-loaded and arcane-ollama-ready, installs window.ai once window.user is ready, emits ai-ready, and may perform provider configuration/transition, HTTP/native AI, microphone, and audio-playback side effects. User events prompt a readiness recheck without requiring their source detail to preserve window.user object identity; an immediate post-registration recheck catches an already-ready user without polling.',
        paramsResults:'AI(llmService, sttService, ttsService, model, modelTTS, modelSTT) selects providers and models. Explicit null in both llmService and model leaves the LLM unselected from construction; omitted/empty values preserve defaults and an existing window.ai remains the singleton. setAI(llmService, sttService, ttsService, model, modelTTS, modelSTT, options) and configureProviders(config, options) preserve synchronous boolean/route returns. transitionAI(llmService, sttService, ttsService, model, modelTTS, modelSTT, options) and transitionProviders(selections, options) stop queued audio, concurrently unload the three current roles, and then configure replacements; the first returns aggregate runtime status and the second returns the configured routes. All four selection APIs accept optional {signal=null,startLanguageModel=true}. The default remains eager. Explicit false registers built-in adapters and updates the AI tuple and runtime routes without preloading, including through later readiness/credential/residency callbacks. Explicit providerRuntime.load or startProviders can activate the deferred selection. An already-aborted signal changes no selection. Accepted old cleanup settles before cancellation prevents replacement configuration/preload; once committed, cancellation reaches the first owned load and preserves the selected route with its actual state. Newer accepted selections supersede older pending transitions; stale completion cannot configure, load, or clean up the newer selection. Cancelled activation is not restarted by readiness callbacks. Completed settlement detaches its caller signal, so later abort does not unload the ready model. Same-route runtime-load joining retains its existing cancellation ownership. startProviders({startLanguageModel=true,startMuted=true,startTranscription=false,signal=null}={}) declines the startup STT load unless explicitly requested without forcing an independently active STT role to unload, and setSpeechMuted(muted) owns TTS lifecycle. configureTTSSegmentation({punctuation,wordCadence}) selects sentence, any-punctuation, or no-punctuation boundaries plus an optional positive whole-word cadence without changing or discarding text; synthesis enters provider-capacity FIFO admission immediately and ready audio buffers play consecutively in original order on their owning AudioContext clocks. streamTTS() and finishTTS() automatically remove repeated same formatting marks from only a cloned outbound speech-input copy; caller, displayed, stored, and model text remains exact. Complete fetchTTS() and audio-file prepareTTSPlayback() calls use that cleanup by default; explicit textFormat:\'plain\' preserves supplied speech input and is consumed before engine dispatch. Omitted or other values retain default cleanup, and the option changes neither streaming cleanup nor upstream engine capacity; SpeechPlayback independently accepts the same public plain option in its constructor or prepare call. The optional fetchTTS(payload,signal,preparation={}) preparation argument is SDK-internal, and {speechInputPrepared:true} prevents a second non-idempotent cleanup pass after an SDK owner has already prepared the copy; applications omit it. streamTTS(text,end,options={}) supports third-argument voice/speed options from SDK 0.5.12 and adds languageCode in SDK 0.95.0; it captures supplied voice, speed and languageCode per extracted segment without changing instance defaults; omission preserves an unfinished utterance selection or uses current defaults for a new utterance. pauseAfterMs defaults to 0 and places finite nonnegative milliseconds after only the final extracted segment on the existing audio clock; invalid pauses throw RangeError. waitForPlayback defaults to false and retains the preparation boolean. With true, the boolean settles after every segment extracted by that invocation reaches a terminal state: true when all naturally end, false on terminal cancellation or failure. Voice, speed and languageCode are retained with the unfinished utterance through continuation and finishTTS(); supplied values replace that selection. An explicit language change first queues the preceding remainder with its old selection. End, mute and stop clear it. Pause and waitForPlayback remain per-call. Without a preceding language-change flush, no extracted segment means immediate true without waiting for earlier jobs; a language-change call also joins its preceding remainder preparation; muted calls return false unless an explicit speech activation is pending. Autoplay and recoverable resume waiting remain pending; a failed resume of a closed AudioContext terminates affected jobs with false playback results. A trailing pause delays the next queued audio, not the completed buffer promise. finishTTS() remains a preparation flush. stopAudio() cancels AI-owned streamed speech and prepared playback and settles pending playback promises false, while detached preparation continues. prepareTTS({parts,storage,identity,textFormat,signal,onState}) returns {segments,state,ready,getAudio(index),cancel()} synchronously, retains exact source semantic inputs, applies default speech formatting cleanup once or preserves supplied input for explicit textFormat:\'plain\' before the existing configured punctuation segmentation, and prepares without playback through the existing bounded provider queue. Optional storage {db,table,key} persists complete audio and MIME metadata in caller-owned DBOPFS and reuses matching semantic variants. Matching pending requests share synthesis on the same AI and storage group; cancelling one observer only cancels shared generation when no active observer remains. ready resolves after complete generation/reuse and optional durable saving, or rejects the complete error or AbortError; completed stored segments survive. onState synchronously receives {state,completed,total,segments,error}. Async readPreparedTTS({parts,textFormat,storage,identity,signal,onState}) resolves a complete ready preparation handle or null using the same original parts, speech selection/configuration, voice/speed/pause values, text treatment, segmentation, and identity matcher as prepareTTS. It never activates or unmutes a model, synthesizes, plays, writes storage, or repairs partial audio. Storage lookup reads the existing manifest and every ordered audio file through the same per-key queue. Manifest, audio availability, and retained handle reads pass createTable:false to DBOPFS, leaving missing tables absent; supplied adapters own that read-existing behavior. Already-started non-abortable reads may settle after cancellation, while observed cancellation prevents further reads or returning a handle; no matching record or any missing audio returns null, while malformed metadata and other storage errors reject. Without storage it reads only completed matching same-AI retained in-memory preparations; pending or failed work returns null. A hit synchronously replays ready state through onState and returns all segments ready; a miss emits nothing. Lookup cancellation rejects with AbortError and the signal detaches on settlement, leaving the returned handle independent of later lookup abort; handle cancel remains explicit. Durable getAudio rereads files with retained MIME metadata, so later missing files remain observable errors. Native speech without audio export rejects ARCANE_AI_TTS_AUDIO_EXPORT_UNAVAILABLE as prepareTTS does. prepareAudioOutput() synchronously creates or reuses the persistent WebAudio context without resuming, unmuting, loading a model, creating sources, playing sound, or registering gesture listeners. Its same-owner handle exposes kind:web-audio, live state/contextState/error, subscribe(listener), resume(), and dispose(); repeated calls return that handle until disposed or closed. subscribe immediately replays {kind,state,contextState,error} and observes only this output through AI_AUDIO_OUTPUT_STATE_EVENT (ai-audio-output-state), whose canonical occurrence includes detail and operationId; unsubscribe is idempotent. ready means the actual context is running, not HTML audio, native speech, model readiness, future autoplay permission, or audible delivery. Other states retain platform context state, gesture-required after observed NotAllowedError, unavailable, error, disposing, disposed, or closed. Explicit resume resolves a boolean for actual readiness and rejects actual platform errors while retaining them in state. dispose stops context-bound playback and dependent clock work, observes cleanup, awaits actual close, releases subscriptions, and preserves detached preparation, saved audio, and unrelated contexts. Concurrent disposal calls share the promise; actual failures remain observable and failed close is retryable. playPreparedTTS(prepared,{signal,onState,audioOutput}) returns {state,error,finished,pause(),resume(),stop()} immediately, reuses the ordered audio-clock scheduler, and enables cached playback without loading the selected model; missing generation alone requests provider readiness. State/error getters and optional observational onState({state,error}) expose waiting, waiting-for-gesture, scheduled, paused, complete, stopped, or error; waiting-for-gesture identifies audio-unlock UI, while a false resume result alone is not a first-segment-ready signal. One AI has one playback lane: attaching prepared playback replaces preceding streamed/prepared audio, and streamTTS interrupts active prepared playback. finished is true after all audio naturally ends or false after stop, cancellation, or failure; final trailing silence does not delay completion, and failures use existing diagnostics/events. Omitted or null audioOutput preserves terminal closure of the playback-owned context; an explicit live same-AI output handle lends its exact context and remains open after playback completion or stop until owner disposal. Another owner, closed, or disposing handle throws TypeError. Playback controls and replacement do not cancel preparation, pause/resume affect only that playback audio context, and mute or provider replacement retain their broader provider lifecycle authority. Preparation cancellation prevents later synthesis and releases its pending TTS activation interest. The final pending interest aborts the owned activation; other preparation, explicit playback activation, or joining direct TTS-load interests preserve it. Complete cache hits never activate the model, and later cancellation does not unload an already-ready model. Provider work owns actual cancellation and cleanup completion. fetchSTT(audioFile,signal=null) returns the transcript and propagates the supplied cancellation signal. Selected TWiN Cloud TWIN LLM and Core LOCAL_SPEACH STT/TTS routes expose capability readiness through provider/2 adapters. The OLLAMA LLM adapter explicitly preloads the selected model with empty generate and confirms actual residency through running() before reporting ready. Speech preference slots remain selected as supplied, including pending unregistered external routes. STT wrapper configurations remain local-only; explicit TTS may be remote. configureSpeechProvider(role,provider,{modelId,signal,expectedProvider}) serializes one-role registration/replacement/removal on the existing speech configuration lane, preserves the other role and LLM, disposes unaccepted candidates, and reports committed failures. modelId defaults to the first catalog entry. Passing null removes that role; a mismatched expectedProvider resolves false without changing another owner. Browser-local configuration and explicit remote TTS compose in either order without configuration-time network work. setSpeechMuted(false) may wait for the selected provider to register or finish configuration; speechActivationPending exposes that explicit intent. streamTTS and finishTTS preserve arriving text in the existing queue during that wait without initiating activation themselves. Initial same-provider/model registration preserves queued speech. Stop cancels queued preparation promptly; mute, disposal, a new startup operation, or actual route replacement revoke pending activation. The TWiN access key is used only for remote LLM chat. Before importing AI.js or any module that imports it, hydrating a ready window.user, applying saved preferences, or starting providers, only exact uppercase OPENAI in tuple slot 0 (LLM provider) or slot 3 (default-model sentinel) changes to TWIN; all other values, openai-gpt-oss-120b, openai-gpt-oss-20b, OpenAI-compatible wire terminology, and separate Core provider:openai behavior remain unchanged; the SDK does not alias that identifier or rewrite saved preferences. TTS fills an omitted voice from the exact selected model catalog defaultVoice; a saved OpenAI-route voice is not forwarded to Core or browser speech. Every active-generation non-abort TTS synthesis, decode, playback-start, or playback-resume failure emits ai-tts-failure with its complete Error and exact operation boundary; mute, cancellation, permission waiting, and superseded generations emit no failure and provider readiness is not rewritten. fetchRequest(options) preserves provider-native JSON. Both object-form fetchRequest and streamRequest accept an optional request-local model: TWiN HTTP and native Ollama forward its exact value, omission or undefined preserves the configured model, and concurrent requests never mutate ai.model or provider selection. Built-in request observers and retries retain that model; stream/native completion metadata uses it only when the provider omits model. Registered adapters receive model only when supplied and own its interpretation; this does not switch or activate a loaded browser-WASM model. Both object-form methods forward optional caller-owned temperature unchanged to built-in TWiN Cloud, including its provider-runtime adapter; explicit 0 is preserved, omission or undefined leaves the field absent, retries reuse the value, and concurrent requests remain independent. There is no SDK clamp, saved preference, output limit, or native Ollama option mapping. Other registered providers retain their existing interpretation. fetchRequest(options) and streamRequest(options) accept provider-neutral reasoningEffort values none, low, medium, high, and max; TWiN Cloud maps a supplied value to DigitalOcean reasoning_effort, omission preserves the provider default, and explicit openai-gpt-oss-120b or openai-gpt-oss-20b selection is preserved. streamRequest(options) forwards provider chunks after private structural fields are removed through onDataChunk, every choice\'s nonstructural content/reasoning through onChunk in provider order, the complete terminal response through onDataResult and onResponse, each complete validated structural call exactly once through onToolCall, and then awaits onComplete. Optional toolText:{name,field} with onToolText(text,call,displayId) emits newly decoded text from one selected root string argument in arrival order, preserving whitespace and characters decoded from JSON escapes. call is {id,name,field,index,choiceIndex} with the actual normalized call ID; delivery waits for the matching name and ID. displayId is the same M-request display ID used by onChunk. This distinct callback does not add ordinary prose, alter arguments, execute tools, or persist history. Complete-only providers emit text only when their actual complete response arrives, and repeated terminal snapshots do not replay emitted text. Omitting toolText preserves existing behavior; callback failures reach the request owner and cancellation prevents later delivery. Its application result is the ordered structural-call array for selected tool output, the complete completion object for multiple choices, or the ordinary single-result text/completion otherwise; partial structural deltas remain private. onRequest receives supplied transport metadata. Native Ollama calls are adapted before validation without inventing arguments.message. Browser speech normalizes shared Blob/File STT and selected-provider audio requests at the provider boundary. Whisper STT and Kokoro TTS default execution.device to auto: request webnn-npu when navigator.ml.createContext is exposed, then webgpu when navigator.gpu is exposed, then wasm for CPU execution. Failed backend loads clean up the pool before trying fresh Workers with the same prepared model and dtype; explicit webnn-npu, webgpu, or wasm never falls back. Whisper maxConcurrentRequests defaults to and only accepts 1. Kokoro defaults to four Worker/model sessions; explicit execution capacity 1 through 4 remains supported. Fifth and later segments wait in the FIFO queue without dropping content, while playback schedules exact input order. Raising capacity trades memory for latency. Explicit providerRuntime.status(null,{execution:true}) exposes roles.stt.execution and roles.tts.execution with provider-supplied requestedDevice, selectedDevice, maxConcurrentRequests, and activeRequestCount; selectedDevice is null while unloaded. The selectedDevice names the successful upstream session backend request, not proof that every operation used the physical NPU; WebNN unsupported operations may use WASM, and compatibility depends on the browser, driver, hardware, and graph. Default status preserves sticky-state identity and never probes the provider. Execution reports do not establish physical GPU kernel overlap. Browser-native TTS catalogs declare speech.playback native. prepareTTSPlayback(payload,signal) returns real Blob audio or an inert native-speech descriptor whose play options return finished/released/state/error/pause/resume/stop. Native preparation preserves complete input and selected catalog or per-request voice/language/speed without global user preference injection. Original cancellation remains attached by default to later play. Native stream jobs use actual completion and retain failed controls through actual resource release; buffered playback cannot overlap unreleased native speech. Explicit saved-audio contexts still resume normally. fetchTTS and durable prepareTTS report ARCANE_AI_TTS_AUDIO_EXPORT_UNAVAILABLE for browser-native synthesis without audio export rather than fabricating a file. For a selected native streaming engine such as Magpie, prepareTTSPlayback is inert until play consumes ordered PCM through the existing provider lane and shared audio output; full fetchTTS remains available. Per-utterance languageCode stays separate from input; no language classifier is introduced. supportsTranscriptionCapture() reports the selected capture capability; createTranscriptionCapture(options) returns null or an owned start/stop/cancel/destroy/done handle with optional forceEndpoint. Native capture keeps actual sample rate, exact PCM and complete snapshots. Callbacks receive (result,{requestStop}); request a drain without awaiting it, then external code joins stop/done. External forceEndpoint flushes pending audio and recognition without closing microphone or stream scope. ASR final segments do not decide conversation completion or send chat. countTextTokens({text,model=this.model,signal=null,...options}) delegates exact text-only token counting to arcane-os/ai/token-accounting without inference or content retention. Object-form fetchRequest and streamRequest accept optional positive safe-integer maxInputTokens separately from maxTokens/maxOutputTokens; built-in TWIN and OLLAMA routes reject maxInputTokens honestly with ARCANE_AI_TOKEN_COUNT_UNSUPPORTED because they expose no assembled-input tokenizer endpoint.',
        events:['consumes user-entity-loaded','consumes arcane-ollama-ready','emits ai-ready','emits ai-tts-failure','emits ai-audio-output-state'],
        errors:['AI_NATIVE_LOCAL_REQUIRED','AI_PROVIDER_NOT_CONFIGURED','AI_MODEL_INVALID','AI_LOCAL_MODEL_REQUIRED','AI_REASONING_EFFORT_INVALID','ARCANE_AI_TOOL_TEXT_INVALID','ARCANE_AI_MAX_INPUT_TOKENS_INVALID','ARCANE_AI_TOKEN_COUNT_UNSUPPORTED','ARCANE_AI_TOKEN_COUNT_UNAVAILABLE','ARCANE_AI_INPUT_TOKEN_LIMIT_EXCEEDED','AI_STRUCTURED_OUTPUT_INVALID','AI_REQUIRED_TOOL_UNAVAILABLE','AI_REQUIRED_TOOL_CALL_MISSING','AI_SERVICE_UNREACHABLE','AI_REQUEST_FAILED','AI_REQUEST_ABORTED','AI_ANDROID_NATIVE_SPEECH_UNAVAILABLE','AI_STT_DEVICE_ONLY','ARCANE_AI_MODEL_AUTHORITY_REQUIRED','ARCANE_AI_PROVIDER_DISPOSED','ARCANE_AI_PROVIDER_RUNTIME_INVALID','ARCANE_AI_PROVIDER_UNAVAILABLE','ARCANE_AI_REQUEST_ABORTED','ARCANE_AI_OPERATION_SUPERSEDED','ARCANE_AI_ROLE_BUSY','ARCANE_AI_ROLE_NOT_READY','ARCANE_AI_INVALID_REQUEST','ARCANE_AI_AUDIO_DECODE_UNAVAILABLE','ARCANE_AI_AUDIO_DECODE_FAILED','ARCANE_AI_INVALID_PROVIDER_RESULT','ARCANE_AI_UNSUPPORTED_RESPONSE_FORMAT','ARCANE_AI_TTS_HTTP_REQUEST_FAILED'],
        capabilitiesCore:'Normalizes explicitly selected provider/2 LLM, on-device Whisper STT, and on-device Kokoro or explicitly configured remote TTS routes alongside configured TWiN Cloud HTTPS, Arcane.ollama.chat, and Arcane.speech paths. Each route keeps its real browser, native/Core, or cloud availability and never silently falls back.',
        example:`// The application supplies this runtime argument; never put its key in source.
async function sayHello(applicationRuntime) {
    const ai = new AI();
    ai.twinKey = applicationRuntime.twinKey;
    try {
        const response = await ai.fetchRequest(
            {
                messages: [{role: 'user', content: 'Hello!'}]
            }
        );
        console.log(JSON.stringify(response, null, 2));
    } catch (error) {
        console.error(error.code, error.message);
    }
}`
    },
    {
        name:'AIModelSelectionController.js',
        classification:'public-first-party',
        lifecycleSideEffects:'Binds native input/change listeners to six caller-owned select elements and updates their options. Hydration and inventory discovery begin only through explicit method calls. Imports and construction perform no storage writes, model activation, downloads, polling, or Core calls. dispose() removes listeners, aborts pending inventory work, and prevents later DOM updates.',
        paramsResults:'new AIModelSelectionController({selects, defaults, catalogs, inventory}) accepts named llmProvider, sttProvider, ttsProvider, llmModel, ttsModel, and sttModel selects. getSelection() returns a mutable tuple copy in that order. Defaults fall back to the existing select values. Per-slot catalogs merge existing options with caller-owned string or {value,label,provider?,disabled?} entries; LLM catalogs also accept Core {preferenceValue,providerValue,label} descriptors. Initial LLM options without data-provider belong to the initial default provider; explicitly supplied catalog entries without provider are shared. Rendering preserves provider metadata; a new controller needs the complete app catalogs again because the DOM shows only current-provider choices. Unknown values and complete labels remain intact. hydrate(tupleOrPromise) preserves newer input/change drafts, treating the LLM provider and model as one pair; the latest hydration owns settlement. discover() calls the optional inventory({selection,signal}) once, merges returned per-slot catalogs without replacing selections, and supersedes previous discovery. Both methods resolve the current tuple copy, including superseded successful operations; discover without inventory returns it without work. LLM provider changes restore that provider\'s remembered model, otherwise use its supplied default pair, first enabled matching catalog entry, or an empty value; explicitly saved or remembered disabled selections remain intact. The state getter exposes hydrating, discovering, disposed, hydrationError, and discoveryError. dispose() returns true once and false thereafter, retaining the final readable selection. All persistence, catalogs, defaults, readiness, and activation policy remain application-owned.',
        events:['consumes native input/change on the supplied selects; emits no custom event'],
        errors:['TypeError for missing selects, non-string values or labels, non-array hydration, or a non-function inventory','Error when starting work after disposal','Complete caller hydration or inventory rejection'],
        capabilitiesCore:'Browser / native WebView selection only. Optional caller inventory may project Core localAI.status through CoreLocalModelCatalog; the controller neither calls Core nor infers readiness from catalog presence.',
        example:`import AIModelSelectionController from 'arcane-os/modules/AIModelSelectionController.js';

const form = document.querySelector('#model-preferences');
const controller = new AIModelSelectionController(
    {
        selects: form.elements
    }
);
form.addEventListener(
    'change',
    function showModelSelection() {
        document.querySelector('#selected-models').textContent = JSON.stringify(
            controller.getSelection()
        );
    }
);
// Call controller.dispose() when the owning settings view is removed.`
    },
    {
        name:'AIPreferenceRuntime.js',
        classification:'public-first-party',
        lifecycleSideEffects:'Stores optional in-memory six-slot preference and speech initialization option overrides in WeakMaps keyed by the user object; it never persists or mutates the user entity.',
        paramsResults:'setAIPreferenceRuntimeOverride(user, tupleOrNullOrUndefined, optionsOrNull) freezes and returns a six-entry snapshot (or null/current tuple) and optionally stores speech initialization opt-out flags ({textOnly, speech, stt, tts}). getAIPreferencesForRuntime(user) returns the override or user.preferredModels. getAIPreferenceRuntimeOptions(user) returns a cloned option override object or null. normalizeAIPreferenceRuntimeOptions(options) validates and freezes {textOnly, speech, stt, tts}.',
        events:[],
        errors:['TypeError for a missing owner, non-six-entry tuple, or invalid/conflicting runtime speech options'],
        capabilitiesCore:'Feeds runtime provider and model selection without choosing or admitting a Core model.',
        example:`const user={
    preferredModels:[
        'TWIN','LOCAL_SPEACH','LOCAL_SPEACH',
        'openai-gpt-oss-120b','kokoro','whisper-small'
    ]
};
setAIPreferenceRuntimeOverride(user,[
    'OLLAMA',null,null,'llama3.2:latest',null,null
],normalizeAIPreferenceRuntimeOptions({textOnly:true}));
console.log(getAIPreferencesForRuntime(user),getAIPreferenceRuntimeOptions(user));`
    },
    {
        name:'AIPreferenceTuple.js',
        classification:'public-first-party',
        lifecycleSideEffects:'Pure in-process normalization and comparison with no persistence or host calls.',
        paramsResults:'AI_PREFERENCE_SLOT_KEYS is the mutable six-slot order array. normalizeAIPreferenceTuple(value, {defaults, allowedValues, aliases}) returns a mutable normalized six-element array in that order; existing token trimming, aliases, caller-selected allowed values, and default selection are unchanged. aiPreferenceTuplesEqual(left, right) requires two six-entry arrays with exact values. AIModelSelectionController uses the shared order without applying this token normalizer to saved selection values.',
        events:[],
        errors:['TypeError for invalid defaults, allowed-value collections, or disallowed defaults'],
        capabilitiesCore:'Normalizes profile tokens only; Core admission remains a separate status and catalog concern.',
        example:`const defaults=[
    'TWIN','LOCAL_SPEACH','LOCAL_SPEACH',
    'openai-gpt-oss-120b','kokoro','whisper-small'
];
const tuple=normalizeAIPreferenceTuple(['OLLAMA'],{defaults});
console.log(AI_PREFERENCE_SLOT_KEYS,aiPreferenceTuplesEqual(tuple,tuple));`
    },
    {
        name:'AIProviderRuntime.js',
        classification:'public-first-party',
        lifecycleSideEffects:'The exported singleton owns registered providers and independent llm, stt, and tts lifecycle slots. Configuration, start, load, unload, request, cancellation, disposal, and mute operations publish complete mutable role state; importing alone performs no model download or provider selection. Requests enter a FIFO lane with capacity 1 for LLM/STT and provider-declared concurrent capacity for TTS; synthesis may settle out of order while AI playback preserves segment order. Each caller signal cancels only its own request.',
        paramsResults:'AIProviderRuntime is singleton-only. supportsTranscriptionCapture(providerId=null) checks createCapture and its optional supportsCapture predicate. createTranscriptionCapture(options) returns null or a start/stop/cancel/destroy/done wrapper plus forceEndpoint when supplied. Start owns the initiating user gesture and requires an idle ready selected STT role; capture is never queued. The role remains owned until done joins actual cleanup. Slot cancellation and provider retirement cancel that capture through its retained request. Native streaming TTS uses the existing request lane, preserving ordered awaited PCM callbacks and native cleanup. Applications use AI.prepareTTSPlayback instead of its internal speechStream preparation seam. getAIProviderRuntime() returns aiProviderRuntime. status(role=null,options={}) returns the unchanged sticky lifecycle snapshot by default. Explicit options.execution=true copies that snapshot and adds the selected provider-supplied execution record when available; aggregate results place it under roles. It neither loads providers nor emits sticky-state events, and inspection errors propagate. Register a provider/2 object with required protocol, role, id, localOnly, catalog, inspect, status, load, request, unload, and dispose members; additional provider keys are accepted. Configuration is a closed {llm,stt,tts} record of {default,localOnly} routes. start({startMuted=true,startTranscription=false,signal=null}={}) waits for prior speech/unload work, declines a startup STT load unless explicitly requested, applies initial mute state, and returns the mutable startAIRuntime control {barrier,settled,cancel}. setSpeechMuted(muted,{signal}={}) gives each pending unmute caller its own abortable activation interest. The final pending interest aborts the owned activation, while other preparation/playback or joining direct TTS-load interests preserve it. A pre-aborted unmute starts no activation. Explicit mute retains global cancellation and joined unload even when its observer signal is aborted; actual provider cleanup remains provider-owned. request(role,options={},preparation={}) and synthesize(payload,options={},preparation={}) remove repeated same formatting marks from only a cloned direct-TTS payload input/text field by default. Explicit payload textFormat:\'plain\' preserves complete input/text, including repeated marks and surrounding whitespace; the SDK consumes textFormat before queued provider/engine dispatch. Omitted or other values retain default cleanup. This complete-call control does not change streaming behavior or upstream engine capacity. Their optional preparation argument is SDK-internal; {speechInputPrepared:true} prevents a second non-idempotent cleanup pass after an SDK owner has already prepared the outbound copy, and applications omit it. Caller payload and request objects remain unchanged. chat/stream/transcribe accept complete payloads plus {localOnly=false,signal=null}; per-role requests enter a FIFO lane without superseding or discarding earlier content; optional provider maxConcurrentRequests defaults to 1 and only TTS may declare a greater capacity. Direct LLM ingress validates tool declarations, exact all-ID pending-call history, and nonblank tool-result content. Structured terminals use exactly one message or choices envelope; ordinary iteration exposes complete nonstructural content/reasoning data from every choice in provider order, data callbacks retain complete chunks, and the separate result retains the complete validated terminal response.',
        events:['publishes arcane-ai-runtime-state through AIRuntimeState','consumes arcane-ai-runtime-intent through AIRuntimeState'],
        errors:[
            'ARCANE_AI_RUNTIME_SINGLETON_REQUIRED',
            'ARCANE_AI_RUNTIME_NOT_CONFIGURED',
            'ARCANE_AI_RUNTIME_CONFIGURING',
            'ARCANE_AI_RUNTIME_DISPOSING',
            'ARCANE_AI_RUNTIME_DISPOSED',
            'ARCANE_AI_CONFIGURATION_REENTRANT',
            'ARCANE_AI_OPERATION_SEQUENCE_EXHAUSTED',
            'ARCANE_AI_PROVIDER_ALREADY_REGISTERED',
            'ARCANE_AI_PROVIDER_RUNTIME_INVALID',
            'ARCANE_AI_PROVIDER_LOCALITY_MISMATCH',
            'ARCANE_AI_PROVIDER_SELECTED',
            'ARCANE_AI_PROVIDER_AUTHORITY_BLOCKED',
            'ARCANE_AI_PROVIDER_CALLBACK_BOUNDARY',
            'ARCANE_AI_PROVIDER_STATUS_INVALID',
            'ARCANE_AI_PROVIDER_STREAM_INVALID',
            'ARCANE_AI_PROVIDER_UNAVAILABLE',
            'ARCANE_AI_PROVIDER_NOT_READY',
            'ARCANE_AI_PROVIDER_OPERATION_FAILED',
            'ARCANE_AI_PROVIDER_UNLOAD_INCOMPLETE',
            'ARCANE_AI_PROVIDER_DISPOSE_INCOMPLETE',
            'ARCANE_AI_SELECTION_INCOMPLETE',
            'ARCANE_AI_MODEL_AUTHORITY_REQUIRED',
            'ARCANE_AI_LOCAL_PROVIDER_REQUIRED',
            'AI_LOCAL_MODEL_REQUIRED',
            'ARCANE_AI_ROLE_NOT_SELECTED',
            'ARCANE_AI_ROLE_NOT_READY',
            'ARCANE_AI_ROLE_BUSY',
            'ARCANE_AI_ROLE_DISPOSED',
            'ARCANE_AI_ROUTE_NOT_READY',
            'ARCANE_AI_ROUTE_SWITCH_REQUIRES_UNLOAD',
            'ARCANE_AI_OPERATION_SUPERSEDED',
            'ARCANE_AI_REQUEST_ABORTED',
            'ARCANE_AI_STREAM_CLEANUP_INCOMPLETE',
            'ARCANE_AI_TTS_MUTED'
        ],
        capabilitiesCore:'Provider-neutral in-process lifecycle. Browser, native, and cloud providers retain separate availability and authority; localOnly selects a matching route and never creates a fallback.',
        example:`import {getAIProviderRuntime} from '/arcane/modules/AIProviderRuntime.js';

const runtime=getAIProviderRuntime();
console.log(runtime.protocol,runtime.status());`
    },
    {
        name:'AIResponseURLPolicy.js',
        classification:'public-first-party',
        lifecycleSideEffects:'Parsing and auditing with the bundled Markdown parser and detached native HTML elements when a document is available; performs no fetch or navigation and never changes response content.',
        paramsResults:'extractAIResponseLinks(text) finds links across Markdown, HTML, CSS, srcset, bare URLs, and email text. auditAIResponseLinks(text, allowedLinks) returns a mutable {ok, links, unsupportedLinks, allowedLinks} audit using exact values after entity and Markdown escape decoding, without URI canonicalization. Authored links retain source offsets; DOM-only attribute links use document order after authored links.',
        events:[],
        errors:[],
        capabilitiesCore:'Cross-host link auditing independent of Core and provider transport. Browsers use native HTML parsing and entity decoding; hosts without a document retain lexical extraction and the existing limited entity decoder. Already decoded rendered values are not decoded again.',
        example:`const audit=auditAIResponseLinks(
    '[Docs](https://example.com/docs)',
    ['https://example.com/docs']
);
console.log(audit.ok,audit.links);`
    },
    {
        name:'AIRuntimeState.js',
        classification:'public-first-party',
        lifecycleSideEffects:'Import creates one EventTarget-backed sticky state owner. Publishing replaces one or all complete role records with a monotonic revision; subscriptions attach listeners until their returned release function or AbortSignal removes them. startAIRuntime requests startup intents and exposes separate text-chat and all-requested-role settlement promises.',
        paramsResults:'getAIRuntimeState() returns mutable {protocol,revision,roles:{llm,stt,tts}} with complete role records. continuesAIRuntimeOperation(previous,current,operationId) returns whether the same selected provider/model still owns that actual runtime operation in unloaded busy recovering/error state; it never permits new inference. subscribeAIRuntimeState(listener,{signal,emitCurrent=true}) returns an unsubscribe function. requestAIRuntimeIntent({role,action,reason}) accepts load/unload/dispose and startup/user/teardown. startAIRuntime({startMuted=true,startTranscription=false,signal=null}) returns mutable {barrier,settled,cancel}; barrier settles for LLM only, while settled covers every requested role. STT startup is opt-in so selection and observation alone never request its load.',
        events:['arcane-ai-runtime-state','arcane-ai-runtime-intent','arcane-ai-runtime-startup-settled'],
        errors:['TypeError message prefix ARCANE_AI_RUNTIME_STATE_INVALID','ARCANE_AI_REQUEST_ABORTED'],
        capabilitiesCore:'Cross-host state normalization only. Events describe current intent/state; they do not grant a capability, select a provider, or prove native/browser readiness.',
        example:`import {
    getAIRuntimeState,
    subscribeAIRuntimeState
} from '/arcane/modules/AIRuntimeState.js';

const release=subscribeAIRuntimeState(snapshot=>console.log(snapshot.roles),{
    emitCurrent:true
});
console.log(getAIRuntimeState().protocol);
release();`
    },
    {
        name:'AnsiText.js',
        classification:'public-first-party',
        lifecycleSideEffects:'Pure ANSI parsing and stripping with no terminal I/O.',
        paramsResults:'parseAnsi(input) returns a frozen token array of {text, style}; stripAnsi(input) returns plain text and supports standard SGR styling plus indexed colors.',
        events:[],
        errors:[],
        capabilitiesCore:'Normalizes terminal display text; it does not invoke the Core shell.',
        example:`const input='\\u001b[31mError\\u001b[0m';
console.log(parseAnsi(input),stripAnsi(input));`
    },
    {
        name:'ApiModelDatabase.js',
        classification:'public-first-party',
        lifecycleSideEffects:'Each fetch performs one configured HTTP request (GET by default), may write an injected cache, updates latest, and dispatches request, success, or error events.',
        paramsResults:'ApiModelDatabase({endpoint, parser, fetchImpl, cache, request}) validates its dependencies. fetch(parameters, context) returns an ApiModelRecord after JSON parsing, while cached(parameters) returns a cached record or null.',
        events:['api-model-request','api-model-success','api-model-error'],
        errors:['TypeError for endpoint, parser, or fetch configuration','HTTP, JSON, parser, and cache failures are rethrown'],
        capabilitiesCore:'Provider-neutral fetch adapter with no Core dependency.',
        example:`const database=new ApiModelDatabase({
    endpoint:'https://example.test/models',
    fetchImpl:async()=>new Response('{"items":["alpha"]}',{status:200}),
    parser:raw=>raw.items
});
console.log((await database.fetch({limit:1})).value);`
    },
    {
        name:'AppDataScope.js',
        classification:'public-first-party',
        lifecycleSideEffects:'Identity helpers are pure; openApplicationDataDirectory() opens and, by default, creates OPFS apps/<application-id>.',
        paramsResults:'Canonical IDs are lowercase hyphenated strings up to 64 characters. resolveApplicationId(options) reconciles explicit, document, and native identity; resolveApplicationLocalStorageKey(logicalKey, options) scopes a key; openApplicationDataDirectory(options) returns {applicationId, directory, path}.',
        events:[],
        errors:['APP_DATA_SCOPE_INVALID','APP_DATA_SCOPE_MISMATCH','APP_DATA_SCOPE_REQUIRED','APP_DATA_STORAGE_UNAVAILABLE'],
        capabilitiesCore:'Normalizes browser declarations with authoritative Arcane.app.current when native; browser-only OPFS isolation is organizational, while native profiles add host isolation.',
        example:`const key=resolveApplicationLocalStorageKey('draft',{
    applicationId:'notes-app',
    documentObject:null
});
console.log(key);`
    },
    {
        name:'AppearancePreferences.js',
        classification:'public-first-party',
        lifecycleSideEffects:'May load or save through PreferenceStore and mutates root data attributes plus fontSize.',
        paramsResults:'createAppearancePreferenceStore(options) returns the shared store. applyAppearancePreferences(values, root) returns values after applying scheme, density, motion, and text preferences; loadAndApplyAppearancePreferences(options) returns {store, values}.',
        events:[],
        errors:['Preference storage and DOM failures propagate'],
        capabilitiesCore:'Uses Arcane preferences when available or browser storage through PreferenceStore; the rendered contract is host-normalized.',
        example:`applyAppearancePreferences({
    'appearance.colorScheme':'dark',
    'appearance.density':'compact',
    'accessibility.reduceMotion':true,
    'accessibility.largeText':false
},document.documentElement);`
    },
    {
        name:'ArcaneCommunicationBridge.js',
        classification:'public-first-party',
        lifecycleSideEffects:'Methods perform JSON HTTP requests against one configured provider endpoint; construction itself has no I/O.',
        paramsResults:'The constructor accepts id, label, channels, endpoint, and fetchImpl. request returns parsed JSON; listThreads and getMessages return normalized entities; send returns an outbound CommunicationMessage; connect and disconnect return provider JSON.',
        events:[],
        errors:['TypeError for a non-HTTP(S) endpoint','network unavailable','invalid JSON','non-2xx bridge response'],
        capabilitiesCore:'Normalizes a provider HTTP service, loopback by default; it is not itself a Core capability.',
        example:`const bridge=new ArcaneCommunicationBridge({
    endpoint:'https://bridge.test',
    fetchImpl:async()=>new Response('{"ok":true}',{status:200})
});
console.log(await bridge.request('/health'));`
    },
    {
        name:'ArcaneNavigationPolicy.js',
        classification:'public-first-party',
        lifecycleSideEffects:'The returned guard computes a complete mutable decision and awaits optional onDecision; it loads policy only when secure:true explicitly enables hardening, and it never navigates.',
        paramsResults:'createArcaneNavigationGuard({secure=false, loadPolicy, onDecision, networkMatcher}) returns async guard(value, context). The ordinary path permits valid HTTP(S) navigation with a warning. With secure:true, domain/CIDR matches block and policy or matcher failures fail closed as policy-unavailable decisions.',
        events:[],
        errors:['TypeError for a non-HTTP(S) or unparseable destination before policy evaluation'],
        capabilitiesCore:'Cross-host navigation decision with optional shared deny-policy hardening; callers or Core own the actual navigation.',
        example:`const guard=createArcaneNavigationGuard({
    secure:true,
    loadPolicy:async()=>emptyArcaneNetworkPolicy()
});
console.log(await guard('https://example.com/docs',{intent:'external'}));`
    },
    {
        name:'ArcaneNetworkPolicy.js',
        classification:'public-first-party',
        lifecycleSideEffects:'Validation and matching are pure; loadArcaneNetworkPolicy(options) fetches same-origin policy with a timeout and caches only the default load until invalidated.',
        paramsResults:'validateArcaneNetworkPolicy(value) returns a frozen indexed schema-v1 policy. Domain and network matchers return the first applicable normalized rule or null, with protocol and port-aware CIDR matching.',
        events:[],
        errors:['ARCANE_NETWORK_POLICY_INVALID','ARCANE_NETWORK_POLICY_QUERY_INVALID','uncoded Error messages prefixed ARCANE_NETWORK_POLICY_LOAD_FAILED or ARCANE_NETWORK_POLICY_LOAD_TIMEOUT'],
        capabilitiesCore:'Canonical shared deny-policy layer usable by browser and native enforcement; it supplies decisions, not socket enforcement.',
        example:`const policy=validateArcaneNetworkPolicy({
    schemaVersion:1,
    generation:1,
    domainRules:[],
    networkRules:[]
});
console.log(canonicalNetworkHostname('EXAMPLE.COM.'),findDeniedDomainRule(policy,'example.com'));`
    },
    {
        name:'AsyncBoundary.js',
        classification:'public-first-party',
        lifecycleSideEffects:'Creates a child AbortController and finite timer; function operations must cooperatively stop when signaled.',
        paramsResults:'runAsyncBoundary(operation, {timeoutMs, signal}) accepts a promise or a signal-aware function and resolves its value; defaults are 10,000 ms with a 300,000 ms maximum.',
        events:[],
        errors:['ASYNC_BOUNDARY_TIMEOUT','ASYNC_BOUNDARY_ABORTED','ASYNC_BOUNDARY_INVALID_OPTIONS','ASYNC_BOUNDARY_INVALID_OPERATION','ASYNC_BOUNDARY_UNAVAILABLE'],
        capabilitiesCore:'Cross-host async safety primitive with no Core dependency.',
        example:`const value=await runAsyncBoundary(async signal=>{
    if(signal.aborted) throw signal.reason;
    return 42;
},{timeoutMs:1000});
console.log(value);`
    },
    {
        name:'BrowserTestSuite.js',
        classification:'public-first-party',
        lifecycleSideEffects:'Runs the complete parent-supplied test list sequentially, creates a per-test AbortController boundary, and emits suite and test lifecycle events without evaluating source text, starting timers, or persisting results.',
        paramsResults:'BrowserTestSuite({tests, now, ...metadata}).list() returns complete mutable descriptors. Caller metadata does not limit or time the supplied list. run({context, signal}) returns a complete mutable {status, totals, durationMs, results} summary and supplies assert, skip, signal, and context to each callback.',
        events:['browser-test-suite-start','browser-test-start','browser-test-result','browser-test-suite-complete'],
        errors:['BROWSER_TEST_BUSY','BROWSER_TEST_ABORTED','BROWSER_TEST_TIMEOUT','BROWSER_TEST_SKIP','BROWSER_TEST_ASSERTION','BROWSER_TEST_ERROR','BROWSER_TEST_INVALID_OPTIONS','BROWSER_TEST_INVALID_DESCRIPTOR','BROWSER_TEST_INVALID_CLOCK','BROWSER_TEST_INVALID_RESULT','BROWSER_TEST_CASE_COLLISION'],
        capabilitiesCore:'First-party browser behavioral-test runner with no Core dependency and no arbitrary-code text interface.',
        example:`const suite=new BrowserTestSuite({
    tests:[{
        id:'dom-ready',
        name:'Document is ready',
        run({assert}){
            assert(document.readyState!=='loading','Wait for DOMContentLoaded.');
        }
    }]
});
console.log(await suite.run());`
    },
    {
        name:'CalculatorEngine.js',
        classification:'public-first-party',
        lifecycleSideEffects:'evaluateExpression is pure; calculate additionally dispatches one result or error event.',
        paramsResults:'evaluateExpression(input) parses any nonblank arithmetic expression with powers, parentheses, pi, e, and common functions. calculate(expression) returns a Calculation entity.',
        events:['calculator-result','calculator-error'],
        errors:['TypeError for empty input','SyntaxError for invalid grammar','RangeError for division by zero or non-finite output'],
        capabilitiesCore:'Cross-host deterministic computation without eval and with no Core dependency.',
        example:`const engine=new CalculatorEngine();
console.log(engine.calculate('sqrt(81) + 2^3').result);`
    },
    {
        name:'ChartLibrary.js',
        classification:'public-first-party',
        lifecycleSideEffects:'Returns existing window.uPlot or injects the bundled uPlot.iife.min.js script once and caches the load promise.',
        paramsResults:'loadChartLibrary() takes no arguments and resolves the vendor uPlot global constructor.',
        events:['script load','script error'],
        errors:['uPlot did not initialize','Unable to load the chart library'],
        capabilitiesCore:'Browser and native-WebView chart bootstrap; a first-party loader around the bundled vendor global with no Core service.',
        example:`const uPlot=await loadChartLibrary();
console.log(typeof uPlot);`
    },
    {
        name:'ChatRecords.js',
        classification:'public-first-party',
        lifecycleSideEffects:'Pure predicates and recurring-context projection with no storage or host side effects.',
        paramsResults:'hasUserEntry(chat) accepts a message array or a {messages} record and returns true when any message has role equal to user. hasConversationEntry(chat) also recognizes a complete assistant-only opening as a durable conversation entry. recurringChatMessages(chat,{settleCompleteToolTail=false}={}) retains one structural-call tail for its active provider continuation and projects every settled exchange into complete ordinary visible messages. settleCompleteToolTail:true projects a fully resulted restored tail when no continuation is active, while an unresolved call remains raw.',
        events:[],
        errors:['Malformed settled structural-call arguments reject with the configured chat tool-call error code.'],
        capabilitiesCore:'Shared chat-record predicates and provider-context projection with no Core dependency.',
        example:`console.log(recurringChatMessages([
    {role:'user',content:'Find the record.'},
    {role:'assistant',content:'The record was found.'}
]));`
    },
    {
        name:'CommunicationAppController.js',
        classification:'public-first-party',
        lifecycleSideEffects:'Binds fixed DOM components and listeners, loads theme and preferences, creates providers, refreshes and sends, mutates modal and status UI, and may open an external URL.',
        paramsResults:'CommunicationAppController(options) exposes start, bind, configure, rebuildHub, setStatus, refresh, select, send, and settings actions. Workflow methods update UI and generally contain provider errors as status text.',
        events:['consumes unified-inbox-ready','consumes conversation-view-ready','consumes integration-settings-ready','consumes integration-settings-close','consumes integration-settings-save','consumes integration-action','consumes inbox-refresh','consumes thread-select','consumes communication-send','consumes communication-advisory-action'],
        errors:['constructor and DOM contract failures can throw','most asynchronous workflow and provider failures are rendered rather than rethrown'],
        capabilitiesCore:'High-level browser UI orchestration over normalized communication providers; Core is involved only through configured host preferences or providers.',
        example:`const status=document.body.appendChild(
    Object.assign(document.createElement('p'),{id:'appStatus'})
);
const controller=new CommunicationAppController({
    appId:'communications',
    services:[],
    channels:[]
});
controller.setStatus('Ready','success');
console.log(status.dataset.tone);`
    },
    {
        name:'CommunicationHub.js',
        classification:'public-first-party',
        lifecycleSideEffects:'refresh fans out provider reads and emits an aggregate event; messages reads one provider and send performs one provider write.',
        paramsResults:'Construct with {providers, enabledProviderIds}. refresh returns {threads, errors}; messages(thread) returns timestamp-sorted CommunicationMessages; send(options) returns the provider result.',
        events:['communications-refresh-started','communications-refresh-completed','communications-refresh-partially-completed','communications-refresh-failed','communications-refresh-cancelled'],
        errors:['TypeError for an empty body','registry, entity, and provider errors propagate','refresh captures per-provider failures in errors'],
        capabilitiesCore:'Normalizes injected providers and partial failure without requiring Core.',
        example:`const provider={
    id:'demo',
    label:'Demo',
    channels:['other'],
    listThreads:async()=>[],
    getMessages:async()=>[],
    send:async input=>input
};
const hub=new CommunicationHub({providers:[provider],enabledProviderIds:['demo']});
console.log(await hub.refresh());`
    },
    {
        name:'CommunicationPreferences.js',
        classification:'public-first-party',
        lifecycleSideEffects:'load reads and save writes one non-secret preference record through Arcane.preferences when available, otherwise app-scoped localStorage.',
        paramsResults:'CommunicationPreferences(namespace) derives arcane.communications.<namespace>. load(defaults) merges a stored object over defaults, while save(values) returns a normalized provider map with enabled, endpoint, accountLabel, and status.',
        events:[],
        errors:['native preference, app-scope, localStorage, and JSON failures propagate'],
        capabilitiesCore:'Normalizes native preference storage and browser fallback; it does not store provider credentials or call Core communications.',
        example:`const preferences=new CommunicationPreferences('inbox');
const saved=await preferences.save({
    demo:{
        enabled:true,
        endpoint:'https://bridge.test',
        accountLabel:'Work',
        status:'Connected'
    }
});
console.log(saved.demo);`
    },
    {
        name:'CommunicationProviderRegistry.js',
        classification:'public-first-party',
        lifecycleSideEffects:'Maintains only an in-memory Map and binds validated provider methods.',
        paramsResults:'constructor(providers), register(provider), get(id), has(id), and list() require lowercase 2–64 character IDs and listThreads, getMessages, and send functions. register returns the normalized stored provider.',
        events:[],
        errors:['TypeError for an invalid provider, id, or methods','RangeError for a duplicate or unknown provider'],
        capabilitiesCore:'Cross-host provider contract registry with no Core dependency.',
        example:`const registry=new CommunicationProviderRegistry();
registry.register({
    id:'demo',
    listThreads:async()=>[],
    getMessages:async()=>[],
    send:async value=>value
});
console.log(registry.has('demo'),registry.list());`
    },
    {
        name:'ComponentContracts.js',
        classification:'public-first-party',
        lifecycleSideEffects:'Normalization and formatting helpers are pure. createSTTActivationController installs one button listener, publishes and projects activation request or error events, invokes the configured host activation callback, reports presentation changes through onChange, and destroy removes the listener and disposes only an event source it created.',
        paramsResults:'Normalizers cover chart options and rows, dashboard definitions, options, and visibility, Markdown formats and options, and voice options. normalizeMarkdownOptions(input,previous) adds strict opt-in fit and followPreview booleans default false, preserves omitted prior values, and accepts explicit false resets; existing labels, formats, visibility, read-only state, saving, callbacks, complete Markdown, and plain title remain unchanged. normalizeVoiceOptions preserves manual capture and standard controls by default; capture accepts mode manual or continuous with preRollMs:1500, quietMs:2000, chunkMs:30000, activityThreshold:0.02, plus controls simple, showComplete, and retry/cancel labels. Quiet/chunk durations must be finite and positive; pre-roll/activity values must be finite and nonnegative. applyMarkdownFormat and appendTranscription return deterministic editor text and selection results. formatAIRuntimeProgress(progress,fallback) preserves complete finite completed/total measures, including fractional and over-total values, when total is positive and unit is nonempty; otherwise it returns the phase or fallback. createSTTActivationController({host,button,onChange,EventClass,eventSource}) returns mutable action, error, label, pending, selected, status, title, and visible getters plus request(action), synchronize(role), and destroy().',
        events:['emits speech-stt-activation-request','emits speech-stt-activation-error'],
        errors:['TypeError or RangeError for invalid normalized records, values, callbacks, or chart bounds','ARCANE_STT_ACTIVATION_BUTTON_INVALID','ARCANE_STT_ACTIVATION_BUTTON_LISTENER_FAILED','ARCANE_STT_ACTIVATION_DOM_PROJECTION_UNAVAILABLE','ARCANE_STT_ACTIVATION_EVENT_CLASS_INVALID','ARCANE_STT_ACTIVATION_EVENT_SOURCE_INVALID','ARCANE_STT_ACTIVATION_HOST_INVALID','ARCANE_STT_ACTIVATION_ON_CHANGE_INVALID','ARCANE_STT_ACTIVATION_PRESENTATION_CALLBACK_FAILED','ARCANE_STT_ACTIVATION_REQUEST_REJECTED'],
        capabilitiesCore:'Shared normalized value and explicit STT activation presentation layer for browser components. The configured host remains the lifecycle authority; this module implements no privileged Core service.',
        example:`const rows=normalizeChartRows([
    {date:'2026-08-24T00:00:00Z',value:3}
]);
console.log(rows);`
    },
    {
        name:'ConfiguredAIChatSession.js',
        classification:'public-first-party',
        lifecycleSideEffects:'Keeps complete recurring history only in memory. prepare makes one injected or default chat call and returns a mutable single-settlement commit/rollback transaction; send prepares and commits atomically only after a valid response. Raw structural tool protocol remains only through its one active continuation and is replaced with ordinary visible content when that continuation settles.',
        paramsResults:'ConfiguredAIChatSession(options) accepts chat, contextBuilder, initialMessages, request, responseLength, and systemPrompt. responseLength is caller preference metadata and does not limit content. initialMessages accepts complete user/assistant/tool messages and one unresolved ordered structural function-call tail with unique IDs; a fully resulted tail without an active continuation and all other settled structural exchanges recur only as complete ordinary visible content. Every declared function tool must require parameters.properties.message as a string with minLength of at least one, and every returned function.arguments string must encode an object with a nonempty user-facing message. Exact call IDs, names, serialized arguments, and extension fields are preserved only in the returned response and active matching continuation. It exposes normalizeStructuralToolCall, history, clear, prepareOpening(input,{request?,signal?}), prepare(input,{request?,signal?}), and send(input,{request?,signal?}); constructor request defaults merge first, per-turn request options merge second, then the session owns signal and messages. prepareOpening makes one transient user bootstrap request and prepares only its complete nonblank assistant response for commit into an otherwise empty conversation. send accepts a user message, one matching tool result, or one atomic result batch containing exactly one nonblank role=tool message for every pending ID. A tool result may supply a complete public message, name, and status; all three fields are excluded from the raw provider continuation, only message becomes ordinary visible recurring content after settlement, and name/status remain optional durable transcript metadata. The optional contextBuilder receives mutable {input,history,signal}, and its complete result is included only in the current request. The injected chat(request) callback may return either the prior normalized provider result, preserving its explicit done boolean and complete providerResponse, or a non-stream OpenAI-compatible envelope whose first choice supplies the assistant message and normalizes to done:true. prepare and prepareOpening return mutable {response,commit,rollback}; send returns the mutable {provider,model,message:{role,content,tool_calls?},providerResponse,done,doneReason,promptEvalCount,evalCount} response after atomic commit.',
        events:[],
        errors:['AI_CHAT_UNAVAILABLE','AI_CHAT_BUSY','AI_CHAT_INVALID_RESPONSE','AI_CHAT_INVALID_OPENING_RESPONSE','AI_CHAT_OPENING_EXISTS','AI_CHAT_ABORTED','AI_CHAT_INVALID_TOOL_CALL','AI_CHAT_INVALID_TOOL_MESSAGE','AI_CHAT_TOOL_MESSAGE_REQUIRED','AI_CHAT_TOOL_RESULT_REQUIRED','AI_CHAT_TRANSACTION_SETTLED','AI_CHAT_INCOHERENT_PERSISTENCE','validation TypeError or RangeError','provider rejection preserved'],
        capabilitiesCore:'Defaults to Arcane.ai.chat but is cross-host with injected chat; it performs no provider selection, persistence, streaming, tools, or rendering.',
        example:`import ConfiguredAIChatSession from '/arcane/modules/ConfiguredAIChatSession.js';

const session=new ConfiguredAIChatSession({
    systemPrompt:'Return the complete answer.',
    chat:async request=>({
        provider:'demo',
        model:'echo',
        message:{
            role:'assistant',
            content:'Received '+request.messages.length+' messages.'
        }
    })
});
console.log(await session.send('Hello'));`
    },
    {
        name:'ContinuousVoiceCapture.js',
        classification:'public-first-party',
        lifecycleSideEffects:'Explicit start requests microphone permission, creates one Web Audio capture graph, loads the static sibling worklet, and owns its stream, audio context, port, and signal. Stop releases the microphone immediately and waits for final worklet flush, accepted PCM delivery and actual AudioContext close. Cancel or destroy joins cleanup, releases owned resources and suppresses late segments, including after pending startup settles.',
        paramsResults:'ContinuousVoiceCapture({preRollMs=1500,quietMs=2000,chunkMs=30000,activityThreshold=0.02,mode=segments,pcmChunkMs=100,onSegment,onPCM,onActivity,onError,onState}); start({mediaConstraints={audio:true},sampleRate,signal}={}) resolves boolean; flush() joins preceding PCM delivery without closing capture; stop() resolves after flush, delivery and context close; cancel() and destroy() release the owned session. mode:pcm delivers every original sample through ordered awaited onPCM({samples:Float32Array,sampleRate,channels:1,sequence}); activity reports {active,audioTime} without selecting or dropping PCM. pcmChunkMs is transport scheduling, never a recording limit. Sample rate is the actual context rate. In the default segments mode, onSegment receives complete {audio:Blob,sequence,reason,durationMs}, with mono Float32 audio/wav, session-local 1-based sequence, and pause/periodic/stop reason. Inactive capture emits no segment, pre-roll is used once, and periodic segments do not repeat samples. Activity is amplitude detection, not semantic speech recognition.',
        events:['onSegment for each complete captured clip','onPCM for ordered complete PCM and onActivity for amplitude state','onState: starting, listening, stopped, interrupted','onError with the original capture error'],
        errors:['Original microphone, Web Audio, worklet, and callback failures are reported through the capture owner.'],
        capabilitiesCore:'Browser and supported native-WebView microphone capture with AudioWorklet. No model, transcription, persistence, application policy, or implicit Core service.',
        example:`import ContinuousVoiceCapture from '/arcane/modules/ContinuousVoiceCapture.js';

const capture=new ContinuousVoiceCapture({
    onSegment:queueTranscription,
    onError:showCaptureError
});
// Invoke from the application's recording action.
await capture.start();
await capture.stop();`
    },
    {
        name:'ConversationActionItems.js',
        classification:'public-first-party',
        lifecycleSideEffects:'Pure complete-content normalization and lifecycle transforms with no persistence, reminders, delivery, or timers.',
        paramsResults:'Helpers create, normalize, remember, update, remove, select, and mark open or completed items with an explicit basis, IDs, revisions, timestamps, and presentation cooldown. Formatting returns inert check-in or prompt text.',
        events:[],
        errors:['CONVERSATION_ACTION_ITEM_INVALID'],
        capabilitiesCore:'Provider-neutral conversation and Profile data contract; callers own consent and persistence, and Core is not invoked.',
        example:`const item=createConversationActionItem({
    text:'Send the draft',
    basis:'user_commitment'
},{id:'item-1',sourceChatId:'chat-1',now:0});
console.log(item,outstandingConversationActionItems([item]));`
    },
    {
        name:'ConversationClosingReport.js',
        classification:'public-first-party',
        lifecycleSideEffects:'Pure tool-schema, instruction, classification, normalization, and escaped-text formatting; it performs no inference, persistence, rendering, action, navigation, or delivery.',
        paramsResults:'createConversationClosingReportTool(options) returns a mutable function-tool schema requiring nonempty string message and final_message fields; remembered_actions remains optional. The opt-in responseToUsersPromptComplete:{required:false,description:<nonblank app-owned string>} option declares a boolean argument and preserves the complete description; required:true adds it to required fields. Omitting the option preserves the existing schema. normalizeConversationClosingReport(value) accepts an object or JSON and returns mutable {message,finalMessage,rememberedActions} plus responseToUsersPromptComplete only when supplied as a boolean, preserving true or false without coercion or a default. Other supplied types raise CONVERSATION_CLOSING_REPORT_INVALID. The normalizer does not enforce factory options; the classifier still accepts only a sole named call. The application owns completion and continuation; the flag is transient control metadata outside saved chat history. message is the brief user-facing progress text for accepting and rendering the call, while final_message remains the complete closeout. formatConversationClosingReport(value) normalizes the full report and formats only its final text through formatConversationClosingReportText(value). That shared text operation accepts any string, including empty and whitespace-only chunks, and escapes only &, <, and > without trimming, report validation, rendering, or persistence.',
        events:[],
        errors:['CONVERSATION_CLOSING_REPORT_INVALID'],
        capabilitiesCore:'Provider-neutral terminal tool contract; the app and provider own calling and any consented local persistence.',
        example:`const report=normalizeConversationClosingReport({
    message:'Preparing the conversation closeout.',
    final_message:'All requested work is complete.',
    remembered_actions:[]
});
console.log(formatConversationClosingReport(report));`
    },
    {
        name:'ConversationTimebox.js',
        classification:'public-first-party',
        lifecycleSideEffects:'ConversationTimebox starts and cancels a periodic tick, holds in-memory deadline state, and notifies subscribed callbacks; dispose cancels the timer and clears listeners.',
        paramsResults:'The class starts, sets, adjusts, clears, applies, snapshots, subscribes, and disposes limits. conversationTimeboxTool requires action and a nonempty string message in every function argument object; set and adjust also require duration_milliseconds. normalizeConversationTimeboxCommand preserves message, and applyCommand plus a fulfilled consumeConversationTimeboxCall result return the changed state with that user-facing message. Exported helpers also cover sole-tool commands, control messages, elapsed display, submission keys, barriers, and delivery proof.',
        events:['subscriber snapshot','subscriber change','subscriber tick','subscriber due'],
        errors:['TypeError or RangeError for invalid options, clock, commands, durations, or dates','CONVERSATION_TIMEBOX_MUST_BE_SOLE_CALL','requireConversationTimeboxDelivery throws on false'],
        capabilitiesCore:'Cross-host conversation control contract using clocks and callbacks; it supplies a provider tool schema but does not call Core.',
        example:`let now=1000;
const box=new ConversationTimebox({
    clock:()=>now,
    schedule:()=>1,
    cancel:()=>{},
    tickMs:1000
});
box.start();
console.log(box.applyCommand({
    action:'set',
    duration_milliseconds:60_000,
    message:'Setting the requested one-minute time check.'
}));
box.dispose();`
    },
    {
        name:'CoreLocalModelCatalog.js',
        classification:'public-first-party',
        lifecycleSideEffects:'Pure projection of a supplied Core status document; it performs no status request, model operation, or rendering.',
        paramsResults:'getCoreLocalModelCatalog(status) returns frozen OLLAMA preference descriptors. The admission-aware variant includes admitted and rejected availability metadata, getCoreLocalSpeechAvailability returns {stt, tts}, and isUserManagedLoopbackLocalAIStatus detects the schema-v2 Android mode.',
        events:[],
        errors:['TypeError for invalid or duplicate model or speech descriptors','RangeError above eight speech models'],
        capabilitiesCore:'Directly normalizes authoritative Core local-AI status into UI-safe catalogs; user-managed loopback is discovery only and does not imply Arcane lifecycle control.',
        example:`const models=getCoreLocalModelCatalog({
    models:{ollama:[{id:'llama3.2:latest',name:'Llama 3.2'}]}
});
console.log(models);`
    },
    {
        name:'DataMaintenance.js',
        classification:'public-first-party',
        lifecycleSideEffects:'Import initializes DBOPFS if needed; clearEmptyChatsAndMemories reads chats and memories and permanently deletes empty chats plus associated or empty memories.',
        paramsResults:'clearEmptyChatsAndMemories() waits for window.dbopfs and returns {checkedChats, checkedMemories, deletedChats, deletedMemories, failed}. hasConversationEntry preserves user-authored chats and complete assistant-only model openings; hasUserEntry and hasMemoryContent remain available for their narrower predicates.',
        events:['consumes dbopfs-ready'],
        errors:['DBOPFS and storage read or delete failures propagate','per-item delete rejections contribute to failed'],
        capabilitiesCore:'Browser and native-WebView application-data maintenance over app-scoped OPFS with no Core service.',
        example:`// Destructive: run only after the user chooses to remove empty records.
const report=await clearEmptyChatsAndMemories();
console.log(report);`
    },
    {
        name:'DBLS.js',
        classification:'public-first-party',
        lifecycleSideEffects:'Browser import installs the app-scoped window.dbls singleton, marks it ready, emits dbls-ready, and CRUD methods synchronously mutate only matching localStorage keys.',
        paramsResults:'DBLS(options) offers storageKey, logicalKeys, set, get, setMany, getMany, filterKeyIncludes, getAll, delete, deleteMany, clear, getAllKeys, hasKey, and count. Non-string and non-number values are JSON-serialized, and get attempts JSON parsing.',
        events:['dbls-ready'],
        errors:['APP_DATA_SCOPE_INVALID','APP_DATA_SCOPE_MISMATCH','APP_DATA_SCOPE_REQUIRED','APP_DATA_STORAGE_UNAVAILABLE','localStorage and JSON serialization failures'],
        capabilitiesCore:'Normalizes browser localStorage to arcane.apps.<id>: keys; native authority is not consulted because this storage API is synchronous.',
        example:`window.dbls.set('settings',{theme:'dark'});
console.log(window.dbls.get('settings'),window.dbls.count());`
    },
    {
        name:'DBOPFS.js',
        classification:'public-first-party',
        lifecycleSideEffects:'Browser import installs window.dbopfs, asynchronously opens or creates only the app OPFS scope, and emits dbopfs-ready. No table directory is created until a caller requests it; clearAllStorage leaves the emptied app scope without recreating product directories. CRUD and backup methods read, write, delete, download, or restore files. Successful mutations publish committed-change metadata through the existing event source and one app-scoped native BroadcastChannel. pagehide closes the channel; pageshow reopens it and clears only memory caches without fabricating a change.',
        paramsResults:"subscribeChanges(listener,{signal,once}) observes DBOPFS_EVENT_TYPES.change (dbopfs-change), returns idempotent unsubscribe/.dispose, and receives event.detail {applicationId,storagePath,tableName,directoryName,fileName,action,originId,sequence,changeId,remote}. Actions are write, append, delete and table-delete; fileName is null for table removal. Successful close/flush/removal precedes notification, and targeted caches and aliases are invalidated before listeners run. Partial batches publish each successful mutation without claiming a transaction; reads, missing targets and failed writes emit no change. Cross-document receivers invalidate before local publication and never rebroadcast. Subscriptions are live-only: subscribe before the initial read; application-owned refresh handles missed events after suspension. No bodies are included or reread, and outside-DBOPFS writes are not observed. Storage remains functional without BroadcastChannel; notification failures remain separate from committed storage outcomes. After readyPromise, getTableHandle(tableName='',{create=true}={}) lazily opens or creates one requested table and coalesces concurrent create requests for the same physical directory. Explicit create:false only opens an existing table and does not join a pending create; missing tables reject with NotFoundError. readFile(tableName='',fileName='',{createTable=true}={}) forwards the table selection and returns the complete raw file, rejecting missing tables/files with NotFoundError. get(tableName='',fileName='',force=false,{createTable=true}={}) retains parsed-value caching and force semantics, forwards createTable on actual reads, resolves null only for NotFoundError, and propagates other errors. force:true with createTable:false reads existing storage without earlier cached values or table creation. Defaults, app-scope initialization, and write behavior remain unchanged. Worker fallback reads already open app/table/file handles with create:false. removeEmptyTable(tableName) resolves the target through getDirectoryHandle(name,{create:false}), then asks OPFS to remove that directory non-recursively and resolves {status:'removed'|'absent'|'not-empty',removed,tableName,directoryName}. It never creates, scans, clears, or recursively removes the target; a same-named file and unexpected platform errors reject without removal. The logical memories table retains its physical memory directory and cache aliases are invalidated when that directory is removed or absent. Existing directories remain discoverable. createCompressedPNG({tableNames,additionalTables,signal}) returns a PNG Blob without download or record writes; omitted tableNames selects all saved tables, [] selects none, absent selected tables stay empty without directory creation, and each caller-owned additionalTables table replaces the same saved table in this export only. downloadCompressedPNG(name,options) reuses that method and downloads once. Cancellation stops further preparation and prevents a later download; in-flight browser file/canvas work cannot be interrupted. restoreFromPNG(file,{selectTables}) decodes once, awaits the optional application callback on the complete table/file map, then writes only its returned map; callback errors precede writes, and omitted callback retains all-table restoration. setMany and same-key write serialization remain unchanged. Storage is rooted at apps/<authoritative-app-id>, and worker fallback handles synchronous OPFS access.",
        events:['dbopfs-ready','dbopfs-change through DBOPFS_EVENT_TYPES.change; committed local and remote storage metadata'],
        errors:['APP_DATA_SCOPE_INVALID','APP_DATA_SCOPE_MISMATCH','APP_DATA_SCOPE_REQUIRED','APP_DATA_STORAGE_UNAVAILABLE','DBOPFS_RESTORE_WRITE_FAILED: AggregateError.errors preserves original rejected writes; failures contains tableName, fileName, and reason after every table batch settles; successful writes remain saved','DOM, OPFS, worker, serialization, compression, and backup validation failures'],
        capabilitiesCore:'Normalized app-scoped browser and native-WebView persistence; Arcane.app.current supplies authoritative identity when native, but Core is not a database service.',
        example:`await window.dbopfs.readyPromise;
await window.dbopfs.set('notes','welcome',{text:'Hello'});
console.log(await window.dbopfs.get('notes','welcome',true));`
    },
    {
        name:'DBOPFSDocumentLibrary.js',
        classification:'public-first-party',
        lifecycleSideEffects:'Construction only validates options and binds an existing DBOPFS-compatible adapter. bootstrap is the sole corpus writer: it reads complete selected sources with caller-configured concurrency, writes a new generation, commits the completion manifest last, and then removes stale generation files. search and buildContext read only the completed generation. evaluate reads complete caller-owned sources without persisting their bodies.',
        paramsResults:'new DBOPFSDocumentLibrary({concurrency=4,db=globalThis.dbopfs,schema}); bootstrap({files,onProgress?,read?,readFailurePolicy?,signal?}) resolves a mutable manifest and optional partial readCoverage; search(query,{kinds?,signal?,tags?}) resolves complete {failures,matches,total}; evaluate(query,{sources,read,kinds?,tags?,readFailurePolicy?,onProgress?,signal?}) persists no caller-owned body and resolves mutable {authority:\'sources\',characters,coverage,documents,failures,query,text}. The default preserve-readable policy reports source failures while retaining every readable source; readFailurePolicy:\'reject\' opts into whole-operation rejection. buildContext() resolves complete persisted context; createContextBuilder() returns a ConfiguredAIChatSession-compatible async builder.',
        events:['optional bootstrap onProgress phases: reading, writing, cleanup, complete','optional evaluate onProgress phases: preparing, reading, read-complete, ranking, assembling, complete'],
        errors:['DBOPFS_DOCUMENT_INVALID','DBOPFS_DOCUMENT_INVALID_LIMIT','DBOPFS_DOCUMENT_STORAGE_UNAVAILABLE','DBOPFS_DOCUMENT_BUSY','DBOPFS_DOCUMENT_NOT_BOOTSTRAPPED','DBOPFS_DOCUMENT_INCOMPLETE','DBOPFS_DOCUMENT_CASE_COLLISION','DBOPFS_DOCUMENT_BOOTSTRAP_FAILED','DBOPFS_DOCUMENT_READ_FAILED','DBOPFS_DOCUMENT_LIMIT','DBOPFS_DOCUMENT_ABORTED','preserved read failures without a usable source code use failures[].code DBOPFS_DOCUMENT_ERROR'],
        capabilitiesCore:'Portable app-owned storage/search mechanism. It preserves existing DBOPFS method names and semantics and needs no Core RPC; the host-specific boundary is the injected storage adapter.',
        example:`async function replaceHelpCorpusAfterUserChoice(){
    const library=createDBOPFSDocumentLibrary({
        db:globalThis.dbopfs,
        schema:{id:'help',version:'1',table:'help_documents'}
    });
    await library.bootstrap({files:[{
        id:'welcome',title:'Welcome',body:'Arcane apps are portable.',path:'welcome.md'
    }]});
    console.log(await library.search('portable'));
}`
    },
    {
        name:'DBOPFSWorker.js',
        classification:'internal-worker',
        lifecycleSideEffects:'A classic dedicated worker handles each MessagePort request independently, so concurrent requests can interleave. Each request opens app-scoped OPFS synchronous handles, reads or writes bytes, closes the handle and port, and transfers read buffers back.',
        paramsResults:'postMessage data requires canonical applicationId, directoryName, and fileName. operation === "read" selects a read; a missing, falsy, or other truthy operation selects write, which also requires fileData:ArrayBuffer and accepts optional append. The response is {success:true, fileData?} or {error:{name, message}}.',
        events:['worker message request','MessagePort response'],
        errors:['SecurityError for an invalid application scope','NotSupportedError without synchronous access handles','serialized OPFS, read, or write errors'],
        capabilitiesCore:'Internal DBOPFS fallback only; never import it as ESM, and it has no Core dependency.',
        example:`const worker=new Worker('/arcane/modules/DBOPFSWorker.js');
const channel=new MessageChannel();
const fileData=new Uint8Array([1,2,3]).buffer;
const result=new Promise((resolve,reject)=>{
    channel.port1.onmessage=event=>event.data.error
        ?reject(Object.assign(new Error(event.data.error.message),{name:event.data.error.name}))
        :resolve(event.data);
    channel.port1.start();
});
worker.postMessage({
    operation:'write',
    applicationId:'notes-app',
    directoryName:'files',
    fileName:'sample.bin',
    fileData,
    append:false
},[fileData,channel.port2]);
console.log(await result);`
    },
    {
        name:'DevelopmentWorkspace.js',
        classification:'public-first-party',
        lifecycleSideEffects:'The client itself performs no discovery; inspect, context, setup, and installNode delegate only to an injected or Arcane.development provider.',
        paramsResults:'DevelopmentWorkspace(api) reports available and nodeInstallerAvailable. inspect(root), context(root, query), setup(root, taskId), and installNode() preserve complete provider results.',
        events:[],
        errors:['TypeError for missing or malformed-control-character root, query, or task id','unavailable capability Error','provider errors preserved'],
        capabilitiesCore:'Native development-capability wrapper; the provider owns filesystem authorization, canonical paths, filtering, setup-task interpretation, and the fixed Node installer, with no arbitrary-command API.',
        example:`const workspace=new DevelopmentWorkspace({
    inspect:async root=>({root}),
    context:async(root,query)=>({root,query}),
    setup:async()=>({ok:true})
});
console.log(await workspace.inspect('C:\\\\Projects\\\\demo'));`
    },
    {
        name:'DirectoryPicker.js',
        classification:'public-first-party',
        lifecycleSideEffects:'select opens one provider-owned operating-system directory chooser; it never enumerates directories, persists paths, or invokes a browser file picker.',
        paramsResults:'DirectoryPicker(provider).select(options) preserves every caller option, passes complete title and initialPath strings unchanged, and preserves every provider result field while normalizing cancelled and path. Returned option and result records remain mutable. normalizeDirectoryPickerOptions and normalizeDirectorySelection are public pure helpers.',
        events:[],
        errors:['DIRECTORY_PICKER_UNAVAILABLE','DIRECTORY_PICKER_INVALID_RESULT','TypeError for non-object options or non-string title and initialPath values'],
        capabilitiesCore:'Normalized native Arcane.filesystem.selectDirectory wrapper, not a Core filesystem browser.',
        example:`const picker=new DirectoryPicker({
    selectDirectory:async options=>({cancelled:false,path:'/workspace'})
});
console.log(await picker.select({title:'Choose a workspace'}));`
    },
    {
        name:'DocumentLexicalSearch.js',
        classification:'public-first-party',
        lifecycleSideEffects:'Construction creates mutable in-memory indexes. Tokenization, scoring, rank, search, and excerpt helpers are deterministic and perform no storage, network, provider, DOM, or global mutation.',
        paramsResults:'new DocumentLexicalSearch(records); rank(query,{kinds,tags}) and search(query,{kinds,tags}) return every mutable scored match. documentContextExcerpt(value) returns the complete text and full line range. Public helpers expose normalized text/tokens, index construction, and metadata/body scoring.',
        events:[],
        errors:['DOCUMENT_SEARCH_INVALID','DOCUMENT_SEARCH_INVALID_QUERY'],
        capabilitiesCore:'Dependency-free cross-host search with no Core or provider authority. Applications decide which records enter the index and whether results become chat context.',
        example:`const search=new DocumentLexicalSearch([{
    id:'welcome',title:'Welcome',body:'Arcane apps are portable.',
    path:'welcome.md',kind:'guide',tags:['intro']
}]);
console.log(search.search('portable',{limit:5}));`
    },
    {
        name:'DocumentNavigation.js',
        classification:'public-first-party',
        lifecycleSideEffects:'Import auto-initializes on DOMContentLoaded or immediately; binding installs filter, escape, clear, and submit listeners and mutates hidden, open, status, and scroll state.',
        paramsResults:'bindDocumentNavigation(element) returns a reusable frozen binding or null. initializeDocumentNavigation(root) returns bindings; filter and clear return the visible count; revealCurrentDocumentNavigationItem returns whether it scrolled.',
        events:['consumes DOMContentLoaded','consumes input','consumes keydown','consumes click','consumes submit'],
        errors:[],
        capabilitiesCore:'Browser and native-WebView documentation navigation behavior with no Core dependency.',
        example:`const navigation=document.body.appendChild(document.createElement('nav'));
navigation.dataset.documentNavigation='';
navigation.innerHTML='<input data-document-navigation-filter><div data-document-navigation-group><a data-document-navigation-item data-navigation-search="API">API</a></div><output data-document-navigation-status></output>';
const [binding]=initializeDocumentNavigation(navigation);
binding.filter.value='api';
console.log(applyDocumentNavigationFilter(binding));`
    },
    {
        name:'Errors.js',
        classification:'public-first-party',
        lifecycleSideEffects:'Browser import auto-installs one global handler, listens for global errors and rejections, assigns occurrence identifiers, persists pending delivery in sessionStorage, may show a developer modal and send bounded mail notifications, and destroy removes listeners, UI, and timers.',
        paramsResults:'normalizeErrorEvent and normalizeRejectionEvent return bounded incident records. Errors(options) supports capture, flush, whenIdle, and destroy with injectable clock, storage, scheduler, mail, and developer UI.',
        events:['consumes error','consumes unhandledrejection','consumes user-entity-loaded'],
        errors:['constructor TypeError without an EventTarget','delivery, storage, and UI failures are isolated and warned without retry'],
        capabilitiesCore:'Browser and native-WebView global error containment; optional Mail and DBOPFS components are app services, not Core requirements.',
        example:`const incident=normalizeErrorEvent({
    message:'Boom',
    filename:'/app.js',
    lineno:7,
    colno:3
},{location:{pathname:'/app'}});
console.log(incident);`
    },
    {
        name:'GifEncoder.js',
        classification:'public-first-party',
        lifecycleSideEffects:'Holds indexed frames in memory; encode allocates and returns a GIF Blob without I/O.',
        paramsResults:'GifEncoder(width, height, {loop}).addFrame(imageData, {delay}) returns the frame count, and encode() returns an image/gif Blob. indexPixels maps RGBA to the fixed palette, and lzw returns compressed byte numbers.',
        events:[],
        errors:['RangeError for mismatched frame dimensions','Error when encoding without frames'],
        capabilitiesCore:'Cross-host first-party bounded GIF encoding with no Core dependency.',
        example:`const encoder=new GifEncoder(1,1);
encoder.addFrame(
    new ImageData(new Uint8ClampedArray([255,0,0,255]),1,1),
    {delay:100}
);
console.log(encoder.encode());`
    },
    {
        name:'HTMLImport.js',
        classification:'public-first-party',
        lifecycleSideEffects:'Import exports the existing html-import registry constructor, or registers and exports the SDK loader when absent. The SDK loader connection callback fetches one same-origin fragment into an open shadow root, sequentially executes inline scripts with host binding, and emits ready or error. Repeated imports reuse the same registered constructor and existing instances.',
        paramsResults:'Set href before connecting; ready becomes true after a successful 2xx load and inline-script completion. An external script src is logged and stops further script execution; cross-origin URLs, redirects, fetch, DOM, and script failures become a bounded public error detail.',
        events:['html-import-ready','html-import-error'],
        errors:['HTML_IMPORT_FAILED in error event detail','underlying failure is caught and logged'],
        capabilitiesCore:'Browser and native-WebView same-origin component loader with no Core service; its protocol is fetch plus DOM, not ESM normalization.',
        example:`await import('/arcane/modules/HTMLImport.js');
const component=document.createElement('html-import');
component.setAttribute('href','./component.html');
component.addEventListener('html-import-ready',event=>console.log(event.detail),{once:true});
component.addEventListener('html-import-error',event=>console.error(event.detail),{once:true});
document.body.append(component);`
    },
    {
        name:'HTMLImportScript.js',
        classification:'public-first-party',
        lifecycleSideEffects:'Importing and calling the helper execute no script and mutate no global state. Executing the returned classic script reads the current script token, resolves the shared HTMLImport host registry, binds the supplied source to that host, and stores its async completion promise.',
        paramsResults:'createHTMLImportScript(source) preserves the complete source text, adds one terminating newline before the async wrapper closes, and returns the complete classic-script string without executing it.',
        events:[],
        errors:[
            'the generated wrapper throws Error when its current script has no registered HTMLImport host binding',
            'a failure from the supplied source rejects the binding promise'
        ],
        capabilitiesCore:'Cross-host source generation with no Core dependency; execution requires the browser DOM and the HTMLImport-owned host registry.',
        example:`import {createHTMLImportScript} from '/arcane/modules/HTMLImportScript.js';
const script=createHTMLImportScript("this.textContent='Moon cheese inventory ready.';");
console.log(script);`
    }
];

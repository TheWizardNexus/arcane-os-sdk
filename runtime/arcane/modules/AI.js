import Is from 'strong-type';
const is=new Is(false);

import './DBOPFS.js';
import UserEntity from '../entities/User.js';
import {
    arcaneEvents,
    createArcaneEventSource,
    projectArcaneDOMEvent
} from 'arcane-os/event-manager';
import {
    getAIPreferenceRuntimeOptions,
    getAIPreferencesForRuntime,
    normalizeAIPreferenceRuntimeOptions
} from './AIPreferenceRuntime.js';
import {subscribeAIRuntimeState} from './AIRuntimeState.js';
import {
    AI_MODEL_AUTHORITY_PROTOCOL,
    AI_PROVIDER_PROTOCOL,
    AIProviderRuntime,
    getAIProviderRuntime
} from './AIProviderRuntime.js';
import {normalizeOllamaModelIdentifier,sameOllamaModelIdentifier} from './OllamaModelIdentifier.js';
import {arcaneLogging} from 'arcane-os/logging';
import {
    fetchHTTPResponse,
    fetchJSONResponse,
    isAIRequestAbort,
    normalizeAIRequestAbort,
    structuredOutputFormat as normalizeStructuredOutput,
    openAIResponseFormat
} from 'arcane-os/ai/twin-cloud';
import {MarkdownSpeech,stripSpeechFormatting} from 'arcane-os/speech-text';
import {prepareSpeech, readPreparedSpeech} from './PreparedSpeech.js';
import {createToolTextObserver} from 'arcane-os/ai/tool-text-stream';
import {
    countTextTokens as countSdkTextTokens,
    validateMaxInputTokens
} from 'arcane-os/ai/token-accounting';
import createNativeSpeechCapture from './NativeSpeechCapture.js';
import prepareNativeSpeechPlayback from './NativeSpeechPlayback.js';

const completeValue=(value)=>value;

let credentials='include';
const DEFAULT_TTS_RESPONSE_FORMAT='opus';
const DEFAULT_TTS_SEGMENTATION={
    punctuation:'sentence',
    wordCadence:null
};
const DEFAULT_BROWSER_SPEECH_EXECUTION_DEVICE='auto';
const BROWSER_SPEECH_EXECUTION_DEVICES=new Set(['auto','webnn-npu','webgpu','wasm']);
const MAX_BROWSER_TTS_CONCURRENT_REQUESTS=4;
const TTS_PUNCTUATION_MODES=new Set(['sentence','any','none']);
// A complete punctuation run is a boundary unless the whole run consists of
// apostrophe, comma, or dash punctuation joining Unicode letters or numbers.
// The streaming expression leaves a trailing joining run for the next chunk.
const TTS_ANY_PUNCTUATION=/(?<!\p{P})(?:(?<![\p{L}\p{N}])\p{P}+(?!\p{P})(?=[\s\S])|\p{P}+(?!\p{P})(?=[^\p{L}\p{N}])|\p{P}*[^\P{P}'\u2019\uFF07,\u060C\u3001\uFF0C\p{Pd}]\p{P}*)(?!\p{P})/gu;
const TTS_ANY_PUNCTUATION_AT_END=/(?<!\p{P})(?:(?<![\p{L}\p{N}])\p{P}+|\p{P}+(?![\p{L}\p{N}])|\p{P}*[^\P{P}'\u2019\uFF07,\u060C\u3001\uFF0C\p{Pd}]\p{P}*)(?!\p{P})/gu;
credentials='omit';

const BUILT_IN_AI_SERVICES=new Set(['TWIN','OLLAMA','LOCAL_SPEACH']);
const AI_REASONING_EFFORTS=new Set(['none','low','medium','high','max']);
const AI_STRUCTURAL_CALL_EXCLUDED_KEYS=new Set(['index','id','type','function']);
const AI_STRUCTURAL_FUNCTION_EXCLUDED_KEYS=new Set(['name','arguments']);
const AI_SDK_TOOL_META_KEYS=new Set(['requireMessage','x-arcane-require-message']);
const AI_EMPTY_KEY_SET=new Set();
export const AI_READY_EVENT='ai-ready';
export const AI_AUDIO_OUTPUT_STATE_EVENT='ai-audio-output-state';
const AI_TTS_FAILURE_EVENT='ai-tts-failure';
export const AI_INITIALIZATION_ERROR_CODES=completeValue({
    userReadyRegistrationCollision:
        'ARCANE_AI_USER_READY_REGISTRATION_COLLISION'
});
export const AI_INITIALIZATION_REASONS=completeValue({
    initialized:'ai-initialized',
    userReadyRegistrationCollision:'ai-user-ready-registration-collision'
});
export const AI_BROWSER_SPEECH_CONFIGURATION_PROTOCOL=
    'arcane-ai-browser-speech-configuration/1';
export const AI_BROWSER_SPEECH_EVENT_TYPES=completeValue({
    configurationCancelled:'ai-browser-speech-configuration-cancelled',
    configurationError:'ai-browser-speech-configuration-error',
    configurationStarted:'ai-browser-speech-configuration-started',
    configured:'ai-browser-speech-configured',
    disposed:'ai-browser-speech-disposed'
});
export const AI_BROWSER_SPEECH_ERROR_CODES=completeValue({
    artifactStoreConstructionRejected:
        'ARCANE_AI_BROWSER_SPEECH_ARTIFACT_STORE_CONSTRUCTION_REJECTED',
    asyncTransitionRequired:
        'ARCANE_AI_BROWSER_SPEECH_ASYNC_TRANSITION_REQUIRED',
    configurationCancelled:'ARCANE_AI_BROWSER_SPEECH_CONFIGURATION_CANCELLED',
    configurationContractMismatch:
        'ARCANE_AI_BROWSER_SPEECH_CONFIGURATION_CONTRACT_MISMATCH',
    configurationSuperseded:
        'ARCANE_AI_BROWSER_SPEECH_CONFIGURATION_SUPERSEDED',
    operationOptionsContractMismatch:
        'ARCANE_AI_BROWSER_SPEECH_OPERATION_OPTIONS_CONTRACT_MISMATCH',
    operationSequenceExhausted:
        'ARCANE_AI_BROWSER_SPEECH_OPERATION_SEQUENCE_EXHAUSTED',
    moduleImportRejected:'ARCANE_AI_BROWSER_SPEECH_MODULE_IMPORT_REJECTED',
    providerConstructionRejected:
        'ARCANE_AI_BROWSER_SPEECH_PROVIDER_CONSTRUCTION_REJECTED',
    providerDisposalRejected:
        'ARCANE_AI_BROWSER_SPEECH_PROVIDER_DISPOSAL_REJECTED',
    providerRouteOwnershipMismatch:
        'ARCANE_AI_BROWSER_SPEECH_PROVIDER_ROUTE_OWNERSHIP_MISMATCH',
    providerUnregistrationRejected:
        'ARCANE_AI_BROWSER_SPEECH_PROVIDER_UNREGISTRATION_REJECTED',
    routeCommitRejected:'ARCANE_AI_BROWSER_SPEECH_ROUTE_COMMIT_REJECTED',
    routeRollbackRejected:'ARCANE_AI_BROWSER_SPEECH_ROUTE_ROLLBACK_REJECTED',
    routeViewUpdateRejected:
        'ARCANE_AI_BROWSER_SPEECH_ROUTE_VIEW_UPDATE_REJECTED'
});
export const AI_BROWSER_SPEECH_REASONS=completeValue({
    artifactStoreConstructionRejected:'speech-artifact-store-construction-rejected',
    asyncTransitionRequired:'speech-configuration-async-transition-required',
    configurationAdded:'speech-configuration-added',
    configurationCancelled:'speech-configuration-cancelled',
    configurationContractMismatch:'speech-configuration-contract-mismatch',
    configurationDisposed:'speech-configuration-disposed',
    configurationReplaced:'speech-configuration-replaced',
    moduleImportRejected:'speech-module-import-rejected',
    operationOptionsContractMismatch:'speech-operation-options-contract-mismatch',
    operationSequenceExhausted:'speech-operation-sequence-exhausted',
    providerConstructionRejected:'speech-provider-construction-rejected',
    providerDisposalRejected:'speech-provider-disposal-rejected',
    providerRouteOwnershipMismatch:'speech-provider-route-ownership-mismatch',
    providerUnregistrationRejected:'speech-provider-unregistration-rejected',
    routeCommitRejected:'speech-route-commit-rejected',
    routeRollbackRejected:'speech-route-rollback-rejected',
    routeViewUpdateRejected:'speech-route-view-update-rejected'
});
const AI_PUBLISH_READY=Symbol('publish-ai-ready');
const AI_USER_READY_REGISTRATION_KEY=Symbol.for(
    'arcane.ai.user-ready-registration'
);
const AI_USER_READY_REGISTRATION_PROTOCOL=
    'arcane-ai-user-ready-registration/1';

function aiInitializationError(code,reason,message){
    const error=new Error(message);
    error.code=code;
    error.reason=reason;
    return error;
}

function normalizeAIReasoningEffort(value){
    if(value===undefined||value===null||value===''){
        return '';
    }
    if(!is.string(value)||!AI_REASONING_EFFORTS.has(value)){
        const error=new TypeError(
            'AI reasoningEffort must be none, low, medium, high, or max.'
        );
        error.code='AI_REASONING_EFFORT_INVALID';
        throw error;
    }
    return value;
}

function aiProviderError(message,code,cause){
    const error=cause===undefined
        ?new Error(message)
        :new Error(message,{cause});
    error.code=code;
    return error;
}

function aiStructuralError(code,message,cause){
    const error=cause===undefined
        ?new TypeError(message)
        :new TypeError(message,{cause});
    error.code=code;
    return error;
}

function isPlainAIRecord(value){
    if(!value||!is.object(value)||is.array(value)){
        return false;
    }
    const prototype=Object.getPrototypeOf(value);
    return prototype===Object.prototype||prototype===null;
}

function normalizeTTSSegmentation(value,current=DEFAULT_TTS_SEGMENTATION){
    if(value===undefined||value===null){
        return {...current};
    }
    if(!isPlainAIRecord(value)){
        throw new TypeError('TTS segmentation must be a plain object.');
    }

    const punctuation=value.punctuation===undefined
        ?current.punctuation
        :value.punctuation;
    if(!TTS_PUNCTUATION_MODES.has(punctuation)){
        throw new TypeError(
            'TTS segmentation punctuation must be sentence, any, or none.'
        );
    }

    const wordCadence=value.wordCadence===undefined
        ?current.wordCadence
        :value.wordCadence;
    if(
        wordCadence!==null
        &&(!is.safeInteger(wordCadence)||wordCadence<1)
    ){
        throw new RangeError(
            'TTS segmentation wordCadence must be null or a positive integer.'
        );
    }

    return {punctuation,wordCadence};
}

function aiToolRequiresMessage(tool,defaultRequireMessage=false){
    if(
        tool?.requireMessage===false
        ||tool?.function?.requireMessage===false
        ||tool?.['x-arcane-require-message']===false
        ||tool?.function?.['x-arcane-require-message']===false
    ){
        return false;
    }
    if(
        tool?.requireMessage===true
        ||tool?.function?.requireMessage===true
        ||tool?.['x-arcane-require-message']===true
        ||tool?.function?.['x-arcane-require-message']===true
    ){
        return true;
    }
    return Boolean(defaultRequireMessage);
}

function findAIToolDeclaration(tools,name){
    if(!is.array(tools)||!is.string(name)||!name){
        return null;
    }
    return tools.find(
        tool=>tool?.function?.name===name||tool?.name===name
    )??null;
}

function extractAIMessageText(content){
    if(is.string(content)){
        return content.trim();
    }
    if(!is.array(content)){
        return '';
    }
    const parts=[];
    for(const part of content){
        if(is.string(part)&&part.trim()){
            parts.push(part.trim());
        }else if(isPlainAIRecord(part)&&is.string(part.text)&&part.text.trim()){
            parts.push(part.text.trim());
        }
    }
    return parts.join('\n').trim();
}

function mergeOpaqueAIRecord(target,source,excludedKeys=AI_EMPTY_KEY_SET){
    if(!isPlainAIRecord(source)){
        return target;
    }
    const descriptors=Object.getOwnPropertyDescriptors(source);
    for(const key of Reflect.ownKeys(descriptors)){
        if(is.symbol(key)||excludedKeys.has(key)||key==='__proto__'){
            continue;
        }
        const descriptor=descriptors[key];
        if(!Object.hasOwn(descriptor,'value')||descriptor.value===undefined){
            continue;
        }
        const value=descriptor.value;
        if(isPlainAIRecord(value)&&isPlainAIRecord(target[key])){
            mergeOpaqueAIRecord(target[key],value,AI_EMPTY_KEY_SET);
        }else{
            target[key]=structuredCloneValue(value);
        }
    }
    return target;
}

function structuredCloneValue(value,seen=new Map()){
    if(!value||!is.object(value)){
        return value;
    }
    if(seen.has(value)){
        return seen.get(value);
    }
    if(is.array(value)){
        const result=new Array(value.length);
        seen.set(value,result);
        for(let index=0;index<value.length;index+=1){
            result[index]=structuredCloneValue(value[index],seen);
        }
        return result;
    }
    if(!isPlainAIRecord(value)){
        return value;
    }
    const result={};
    seen.set(value,result);
    for(const [key,entry] of Object.entries(value)){
        result[key]=structuredCloneValue(entry,seen);
    }
    return result;
}

function isBlankAIAssistantMessage(message){
    if(!isPlainAIRecord(message)||message.role!=='assistant'){
        return false;
    }
    if(is.array(message.tool_calls)&&message.tool_calls.length>0){
        return false;
    }
    return !extractAIMessageText(message.content);
}

function guardTrailingAssistantAIMessages(messages,options={}){
    if(!is.array(messages)||messages.length===0){
        return messages;
    }
    if(
        options.allowTrailingAssistantTurn===true
        ||options.guardTrailingAssistantTurn===false
        ||options.trailingAssistantTurn==='allow'
    ){
        return messages;
    }
    if(messages[messages.length-1]?.role!=='assistant'){
        return messages;
    }
    const mode=is.string(options.trailingAssistantTurn)
        ?options.trailingAssistantTurn
        :'continue';
    if(mode==='error'){
        throw aiStructuralError(
            'AI_CHAT_TRAILING_ASSISTANT_UNSUPPORTED',
            'Outgoing chat messages must not end with an assistant turn for strict providers.'
        );
    }
    const next=messages.slice();
    while(next.length>0&&isBlankAIAssistantMessage(next[next.length-1])){
        next.pop();
    }
    const continuationPrompt=is.string(options.continuationPrompt)&&options.continuationPrompt.trim()
        ?options.continuationPrompt
        :'Continue.';
    if(next.length>0&&next[next.length-1]?.role==='assistant'){
        if(mode==='trim'){
            const trimmed=next.slice();
            while(trimmed.length>0&&trimmed[trimmed.length-1]?.role==='assistant'){
                trimmed.pop();
            }
            if(trimmed.some(msg=>msg?.role==='user'||msg?.role==='tool')){
                return trimmed;
            }
        }
        next.push({role:'user',content:continuationPrompt});
    }else if(next.length===0&&messages.length>0){
        next.push({role:'user',content:continuationPrompt});
    }
    return next;
}

function sanitizeWireAITools(tools=[]){
    if(!is.array(tools)||tools.length===0){
        return tools;
    }
    let changed=false;
    const sanitized=tools.map(function sanitizeWireAITool(tool){
        if(!isPlainAIRecord(tool)){
            return tool;
        }
        const hasTop=Object.hasOwn(tool,'requireMessage')
            ||Object.hasOwn(tool,'x-arcane-require-message');
        const hasFn=isPlainAIRecord(tool.function)
            &&(Object.hasOwn(tool.function,'requireMessage')
                ||Object.hasOwn(tool.function,'x-arcane-require-message'));
        if(!hasTop&&!hasFn){
            return tool;
        }
        changed=true;
        const copy={...tool};
        for(const key of AI_SDK_TOOL_META_KEYS){
            delete copy[key];
        }
        if(hasFn){
            copy.function={...tool.function};
            for(const key of AI_SDK_TOOL_META_KEYS){
                delete copy.function[key];
            }
        }
        return copy;
    });
    return changed?sanitized:tools;
}

function requireAIToolMessageSchemas(value,label='AI tools',options={}){
    if(!is.array(value)){
        throw aiStructuralError(
            'AI_CHAT_INVALID_TOOL_CALL',
            `${label} must be an array.`
        );
    }
    const defaultRequireMessage=options?.requireToolMessage===true;
    for(let index=0;index<value.length;index+=1){
        const tool=value[index];
        const parameters=tool?.function?.parameters;
        const messageSchema=parameters?.properties?.message;
        const strictMessage=aiToolRequiresMessage(tool,defaultRequireMessage);
        if(
            !isPlainAIRecord(tool)
            ||tool.type!=='function'
            ||!isPlainAIRecord(tool.function)
            ||!is.string(tool.function.name)
            ||!tool.function.name.trim()
        ){
            throw aiStructuralError(
                'AI_CHAT_INVALID_TOOL_CALL',
                `${label}[${index}] must be a valid function tool declaration.`
            );
        }
        if(
            parameters!==undefined
            &&(!isPlainAIRecord(parameters)
                ||parameters.type!=='object'
                ||(parameters.properties!==undefined&&!isPlainAIRecord(parameters.properties))
                ||(parameters.required!==undefined&&!is.array(parameters.required)))
        ){
            throw aiStructuralError(
                'AI_CHAT_INVALID_TOOL_CALL',
                `${label}[${index}].function.parameters must be an object schema.`
            );
        }
        if(
            strictMessage
            &&(!isPlainAIRecord(parameters)
                ||parameters.type!=='object'
                ||!isPlainAIRecord(parameters.properties)
                ||!isPlainAIRecord(messageSchema)
                ||messageSchema.type!=='string'
                ||!is.integer(messageSchema.minLength)
                ||messageSchema.minLength<1
                ||!is.array(parameters.required)
                ||!parameters.required.includes('message'))
        ){
            throw aiStructuralError(
                'AI_CHAT_TOOL_MESSAGE_REQUIRED',
                `${label}[${index}] must require a nonempty string parameters.properties.message.`
            );
        }
    }
}

function normalizeAIStructuralToolCall(call,label='Structural tool call',options={}){
    if(
        !isPlainAIRecord(call)
        ||!is.string(call.id)
        ||!call.id.trim()
        ||call.type!=='function'
        ||!isPlainAIRecord(call.function)
        ||!is.string(call.function.name)
        ||!call.function.name.trim()
        ||!is.string(call.function.arguments)
    ){
        throw aiStructuralError(
            'AI_CHAT_INVALID_TOOL_CALL',
            `${label} is not a complete structural function call.`
        );
    }
    let argumentsRecord;
    try{
        argumentsRecord=JSON.parse(call.function.arguments);
    }catch(cause){
        throw aiStructuralError(
            'AI_CHAT_INVALID_TOOL_CALL',
            `${label} arguments must encode a JSON object.`,
            cause
        );
    }
    if(!isPlainAIRecord(argumentsRecord)){
        throw aiStructuralError(
            'AI_CHAT_INVALID_TOOL_CALL',
            `${label} arguments must encode a JSON object.`
        );
    }
    const matchedTool=findAIToolDeclaration(options?.tools,call.function.name);
    const strictMessage=options?.requireMessage===true
        ||aiToolRequiresMessage(matchedTool,options?.requireToolMessage===true);
    if(strictMessage&&(!is.string(argumentsRecord.message)||!argumentsRecord.message.trim())){
        const hasFallback=options?.allowFallback===true
            &&is.string(options?.fallbackMessage)
            &&Boolean(options.fallbackMessage.trim());
        if(!hasFallback){
            throw aiStructuralError(
                'AI_CHAT_TOOL_MESSAGE_REQUIRED',
                `${label} arguments must include a nonempty user-facing message.`
            );
        }
    }
    return {
        ...call,
        id:call.id,
        type:'function',
        function:{
            ...call.function,
            name:call.function.name,
            arguments:call.function.arguments
        }
    };
}

function resolveAIMessageToolFallback(message,toolCalls=[]){
    const choiceText=extractAIMessageText(message?.content);
    if(choiceText){
        return choiceText;
    }
    for(const candidate of toolCalls){
        try{
            const raw=candidate?.function?.arguments;
            const parsed=is.string(raw)?JSON.parse(raw):null;
            if(is.string(parsed?.message)&&parsed.message.trim()){
                return parsed.message.trim();
            }
        }catch{
            // Call-level validation handles malformed JSON.
        }
    }
    return '';
}

function validateAIRequestMessages(messages=[],options={}){
    if(!is.array(messages)){
        throw new TypeError('AI messages must be an array.');
    }
    const pendingToolCallIds=new Set();
    for(let messageIndex=0;messageIndex<messages.length;messageIndex+=1){
        const message=messages[messageIndex];
        const calls=message?.tool_calls;
        let openedToolCall=false;
        if(calls!==undefined){
            if(message?.role!=='assistant'||!is.array(calls)){
                throw aiStructuralError(
                    'AI_CHAT_INVALID_TOOL_CALL',
                    `AI messages[${messageIndex}].tool_calls is invalid.`
                );
            }
            if(pendingToolCallIds.size&&calls.length){
                throw aiStructuralError(
                    'AI_CHAT_TOOL_RESULT_REQUIRED',
                    'Every pending structural tool result must be supplied before another assistant tool-call sequence.'
                );
            }
            if(calls.length){
                const siblingFallback=options?.allowFallback!==false
                    ?resolveAIMessageToolFallback(message,calls)
                    :'';
                const callOptions=siblingFallback
                    ?{...options,allowFallback:options?.allowFallback!==false,fallbackMessage:siblingFallback}
                    :options;
                for(let callIndex=0;callIndex<calls.length;callIndex+=1){
                    const normalized=normalizeAIStructuralToolCall(
                        calls[callIndex],
                        `AI messages[${messageIndex}].tool_calls[${callIndex}]`,
                        callOptions
                    );
                    if(pendingToolCallIds.has(normalized.id)){
                        throw aiStructuralError(
                            'AI_CHAT_INVALID_TOOL_CALL',
                            `AI messages[${messageIndex}].tool_calls contains a duplicate ID.`
                        );
                    }
                    pendingToolCallIds.add(normalized.id);
                }
                openedToolCall=true;
            }
        }
        if(message?.role==='tool'){
            if(!is.string(message.content)||!message.content.trim()){
                throw aiStructuralError(
                    'AI_CHAT_INVALID_TOOL_MESSAGE',
                    `AI messages[${messageIndex}] must contain a nonblank user-facing tool result.`
                );
            }
            if(
                !pendingToolCallIds.size
                ||!is.string(message.tool_call_id)
                ||!pendingToolCallIds.has(message.tool_call_id)
            ){
                throw aiStructuralError(
                    'AI_CHAT_INVALID_TOOL_MESSAGE',
                    `AI messages[${messageIndex}] does not settle the pending structural tool call.`
                );
            }
            pendingToolCallIds.delete(message.tool_call_id);
        }else if(pendingToolCallIds.size&&!openedToolCall){
            throw aiStructuralError(
                'AI_CHAT_TOOL_RESULT_REQUIRED',
                `AI messages[${messageIndex}] precedes the pending structural tool result.`
            );
        }
    }
    if(pendingToolCallIds.size){
        throw aiStructuralError(
            'AI_CHAT_TOOL_RESULT_REQUIRED',
            'The pending structural tool call must be settled before requesting another response.'
        );
    }
}

function validateAIStructuralRequest(messages,tools,parallelToolCalls,options={}){
    const toolValidationOptions={
        tools,
        requireToolMessage:options?.requireToolMessage===true,
        allowFallback:options?.toolMessageFallback!==false
    };
    validateAIRequestMessages(messages,toolValidationOptions);
    requireAIToolMessageSchemas(tools,'AI tools',toolValidationOptions);
    if(parallelToolCalls!==undefined&&!is.boolean(parallelToolCalls)){
        throw new TypeError('AI parallelToolCalls must be a boolean when provided.');
    }
    return toolValidationOptions;
}

function normalizeAICompletionToolCalls(completion,options={}){
    const calls=[];
    const hasMessage=Boolean(
        completion
        &&is.object(completion)
        &&Object.hasOwn(completion,'message')
    );
    const hasChoices=Boolean(
        completion
        &&is.object(completion)
        &&Object.hasOwn(completion,'choices')
    );
    if(hasMessage&&hasChoices){
        throw aiStructuralError(
            'AI_CHAT_INVALID_RESPONSE',
            'The AI completion must not mix message and choices envelopes.'
        );
    }
    if(hasChoices&&!is.array(completion.choices)){
        throw aiStructuralError(
            'AI_CHAT_INVALID_RESPONSE',
            'The AI completion choices envelope must be an array.'
        );
    }
    const messages=hasChoices
        ?completion.choices.map(choice=>choice?.message)
        :hasMessage
            ?[completion.message]
            :[];
    for(let messageIndex=0;messageIndex<messages.length;messageIndex+=1){
        const message=messages[messageIndex];
        const toolCalls=message?.tool_calls;
        if(toolCalls!==undefined&&!is.array(toolCalls)){
            throw aiStructuralError(
                'AI_CHAT_INVALID_TOOL_CALL',
                `AI response message ${messageIndex+1} contains invalid structural tool calls.`
            );
        }
        const messageIds=new Set();
        const fallbackMessage=options?.allowFallback!==false
            ?resolveAIMessageToolFallback(message,toolCalls??[])
            :'';
        const callOptions=fallbackMessage
            ?{...options,allowFallback:options?.allowFallback!==false,fallbackMessage}
            :options;
        for(let callIndex=0;callIndex<(toolCalls??[]).length;callIndex+=1){
            const normalized=normalizeAIStructuralToolCall(
                toolCalls[callIndex],
                `AI response structural tool call ${messageIndex+1}.${callIndex+1}`,
                callOptions
            );
            if(messageIds.has(normalized.id)){
                throw aiStructuralError(
                    'AI_CHAT_INVALID_TOOL_CALL',
                    `AI response message ${messageIndex+1} contains a duplicate structural tool-call ID.`
                );
            }
            messageIds.add(normalized.id);
            if(messageIndex===0)calls.push(normalized);
        }
    }
    return calls;
}

function sameAIDataValue(left,right,seen=new Map()){
    if(Object.is(left,right))return true;
    if(!left||!right||!is.object(left)||!is.object(right))return false;
    if(is.array(left)!==is.array(right))return false;
    const matched=seen.get(left);
    if(matched!==undefined)return matched===right;
    seen.set(left,right);
    if(is.array(left)){
        return left.length===right.length
            &&left.every((value,index)=>sameAIDataValue(value,right[index],seen));
    }
    if(!isPlainAIRecord(left)||!isPlainAIRecord(right))return false;
    const leftKeys=Reflect.ownKeys(left).filter(key=>Object.prototype.propertyIsEnumerable.call(left,key));
    const rightKeys=Reflect.ownKeys(right).filter(key=>Object.prototype.propertyIsEnumerable.call(right,key));
    return leftKeys.length===rightKeys.length
        &&leftKeys.every(key=>Object.prototype.propertyIsEnumerable.call(right,key)
            &&sameAIDataValue(left[key],right[key],seen));
}

function sameAIStructuralToolCall(left,right){
    return sameAIDataValue(left,right);
}

function sameAICanonicalToolCall(left,right){
    return left?.id===right?.id
        &&left?.type===right?.type
        &&left?.function?.name===right?.function?.name
        &&left?.function?.arguments===right?.function?.arguments;
}

function assertAIStreamToolCallCorrelation(
    streamedCalls,
    terminalCalls,
    label='AI stream'
){
    if(!streamedCalls.length){
        return;
    }
    if(
        streamedCalls.length!==terminalCalls.length
        ||streamedCalls.some(
            (call,index)=>!sameAIStructuralToolCall(call,terminalCalls[index])
        )
    ){
        throw aiStructuralError(
            'AI_CHAT_STREAM_TOOL_CALL_MISMATCH',
            `${label} changed or omitted its terminal structural tool call.`
        );
    }
}

function normalizeAIStreamToolCallObservation(completion,label,options={}){
    try{
        return normalizeAICompletionToolCalls(completion,options);
    }catch(cause){
        if(
            cause?.code==='AI_CHAT_INVALID_TOOL_CALL'
            ||cause?.code==='AI_CHAT_TOOL_MESSAGE_REQUIRED'
        ){
            throw aiStructuralError(
                'AI_CHAT_STREAM_TOOL_CALL_MISMATCH',
                `${label} did not retain a complete structural tool call.`,
                cause
            );
        }
        throw cause;
    }
}

function isAIStreamStructuralKey(key){
    return key==='tool_calls'
        ||key==='toolCalls'
        ||key==='tool_call'
        ||key==='toolCall'
        ||key==='function_call'
        ||key==='functionCall';
}

const OMITTED_AI_STREAM_DATA=Symbol('omitted-ai-stream-data');

function projectAIStreamData(value,seen=new Map()){
    if(value===null||value===undefined||!is.object(value)){
        return value;
    }
    if(seen.has(value)) return seen.get(value);
    if(is.array(value)){
        const result=[];
        seen.set(value,result);
        for(const item of value){
            const projected=projectAIStreamData(item,seen);
            if(projected!==OMITTED_AI_STREAM_DATA)result.push(projected);
        }
        return result.length||value.length===0?result:OMITTED_AI_STREAM_DATA;
    }
    const result={};
    seen.set(value,result);
    let sourceDataFields=0;
    for(const [key,descriptor] of Object.entries(
        Object.getOwnPropertyDescriptors(value)
    )){
        if(!Object.hasOwn(descriptor,'value')){
            continue;
        }
        sourceDataFields+=1;
        if(isAIStreamStructuralKey(key))continue;
        const projected=projectAIStreamData(descriptor.value,seen);
        if(projected!==OMITTED_AI_STREAM_DATA)result[key]=projected;
    }
    return Object.keys(result).length||sourceDataFields===0
        ?result
        :OMITTED_AI_STREAM_DATA;
}

function projectAIStreamChunk(value){
    return projectAIStreamData(value);
}

function createBuiltInAIStreamBridge(execute,sourceSignal){
    const controller=new AbortController();
    const queue=[];
    const waiters=[];
    let complete=false;
    let failed=false;
    let failure=null;
    let detached=false;

    function forwardBuiltInAIStreamAbort(){
        if(!controller.signal.aborted){
            controller.abort(sourceSignal?.reason);
        }
    }

    function detachBuiltInAIStreamAbort(){
        if(detached){
            return;
        }
        detached=true;
        sourceSignal?.removeEventListener?.(
            'abort',
            forwardBuiltInAIStreamAbort
        );
    }

    if(sourceSignal?.aborted){
        forwardBuiltInAIStreamAbort();
    }else{
        sourceSignal?.addEventListener?.(
            'abort',
            forwardBuiltInAIStreamAbort,
            {once:true}
        );
    }

    function emitBuiltInAIStreamChunk(chunk){
        if(complete){
            return false;
        }
        const waiter=waiters.shift();
        if(waiter){
            waiter.resolve({value:chunk,done:false});
        }else{
            queue.push(chunk);
        }
        return true;
    }

    function finishBuiltInAIStream(error){
        if(complete){
            return;
        }
        complete=true;
        failed=arguments.length>0;
        failure=error;
        detachBuiltInAIStreamAbort();
        while(waiters.length){
            const waiter=waiters.shift();
            if(failed){
                waiter.reject(failure);
            }else{
                waiter.resolve({value:undefined,done:true});
            }
        }
    }

    const result=Promise.resolve().then(
        function executeBuiltInAIStream(){
            if(controller.signal.aborted){
                throw normalizeAIRequestAbort(controller.signal.reason);
            }
            return execute({
                emit:emitBuiltInAIStreamChunk,
                signal:controller.signal
            });
        }
    ).then(
        function acceptBuiltInAIStreamResult(value){
            finishBuiltInAIStream();
            return value;
        },
        function rejectBuiltInAIStreamResult(error){
            const normalized=isAIRequestAbort(error,controller.signal)
                ?normalizeAIRequestAbort(error)
                :error;
            finishBuiltInAIStream(normalized);
            throw normalized;
        }
    );
    result.catch(function retainBuiltInAIStreamFailure() {});

    async function cancelBuiltInAIStream(reason){
        if(!controller.signal.aborted){
            controller.abort(reason);
        }
        await result.catch(function retainCancelledBuiltInAIStream() {});
        return true;
    }

    const handle={
        result,
        cancel:cancelBuiltInAIStream,
        next:function readBuiltInAIStreamChunk(){
            if(queue.length){
                return Promise.resolve({value:queue.shift(),done:false});
            }
            if(complete){
                return failed
                    ?Promise.reject(failure)
                    :Promise.resolve({value:undefined,done:true});
            }
            return new Promise(function waitForBuiltInAIStreamChunk(resolve,reject){
                waiters.push({resolve,reject});
            });
        },
        return:async function returnBuiltInAIStream(value){
            await cancelBuiltInAIStream(
                aiProviderError(
                    'The built-in AI stream consumer stopped before completion.',
                    'ARCANE_AI_REQUEST_ABORTED'
                )
            );
            return {value,done:true};
        },
        throw:async function throwBuiltInAIStream(error){
            await cancelBuiltInAIStream(error);
            throw error;
        },
        [Symbol.asyncIterator]:function iterateBuiltInAIStream(){
            return this;
        }
    };
    return completeValue(handle);
}

function normalizeAIStartupOptions(options){
    if(options===undefined){
        return completeValue({
            startLanguageModel:true,
            startMuted:true,
            startTranscription:false,
            signal:null
        });
    }
    if(!options||!is.object(options)||is.array(options)){
        throw new TypeError('AI startup options must be a plain object.');
    }
    const prototype=Object.getPrototypeOf(options);
    if(prototype!==Object.prototype&&prototype!==null){
        throw new TypeError('AI startup options must be a plain object.');
    }
    const descriptors=Object.getOwnPropertyDescriptors(options);
    for(const key of Reflect.ownKeys(descriptors)){
        if(is.symbol(key)||(
            key!=='startLanguageModel'
            &&key!=='startMuted'
            &&key!=='startTranscription'
            &&key!=='signal'
        )){
            throw new TypeError('AI startup options contain an unknown option.');
        }
        if(!Object.hasOwn(descriptors[key],'value')){
            throw new TypeError(`AI startup options.${key} must be a data property.`);
        }
    }
    const startLanguageModel=Object.hasOwn(descriptors,'startLanguageModel')
        ?descriptors.startLanguageModel.value
        :true;
    const startMuted=Object.hasOwn(descriptors,'startMuted')
        ?descriptors.startMuted.value
        :true;
    const startTranscription=Object.hasOwn(descriptors,'startTranscription')
        ?descriptors.startTranscription.value
        :false;
    const signal=Object.hasOwn(descriptors,'signal')
        ?descriptors.signal.value
        :null;
    if(!is.boolean(startLanguageModel)){
        throw new TypeError('AI startup startLanguageModel must be a boolean.');
    }
    if(!is.boolean(startMuted)){
        throw new TypeError('AI startup startMuted must be a boolean.');
    }
    if(!is.boolean(startTranscription)){
        throw new TypeError('AI startup startTranscription must be a boolean.');
    }
    if(signal!==null&&signal!==undefined&&(
        !is.object(signal)
        ||!is.boolean(signal.aborted)
        ||!is.function(signal.addEventListener)
        ||!is.function(signal.removeEventListener)
    )){
        throw new TypeError('AI startup signal must be an AbortSignal.');
    }
    return completeValue({
        startLanguageModel,
        startMuted,
        startTranscription,
        signal
    });
}

function aiBrowserSpeechError(code,reason,message,cause,{committed=false,name='Error'}={}){
    const error=cause===undefined
        ?new Error(message)
        :new Error(message,{cause});
    error.name=name;
    error.code=code;
    error.reason=reason;
    if(committed)error.committed=true;
    return error;
}

function isAbortSignal(value){
    return Boolean(value)
        &&is.object(value)
        &&is.boolean(value.aborted)
        &&is.function(value.addEventListener)
        &&is.function(value.removeEventListener);
}

function normalizeAISelectionOptions({signal=null,startLanguageModel=true}={}){
    if(signal!==null&&!isAbortSignal(signal)){
        throw new TypeError('AI selection signal must be an AbortSignal.');
    }
    if(!is.boolean(startLanguageModel)){
        throw new TypeError('AI selection startLanguageModel must be a boolean.');
    }
    if(signal?.aborted){
        throw normalizeAIRequestAbort(signal.reason);
    }
    return {signal,startLanguageModel};
}

const AI_CONSTRUCTOR_SLOT_KEYS=[
    'llmService',
    'sttService',
    'ttsService',
    'model',
    'modelTTS',
    'modelSTT'
];
const AI_SPEECH_INIT_OPTION_KEYS=['textOnly','speech','stt','tts'];
const AI_SELECTION_INIT_OPTION_KEYS=['signal','startLanguageModel'];
const AI_INIT_OPTION_KEYS=[
    ...AI_SPEECH_INIT_OPTION_KEYS,
    ...AI_SELECTION_INIT_OPTION_KEYS
];

function pickOwnDescriptorValues(descriptors,keys){
    let picked;
    for(const key of keys){
        if(Object.hasOwn(descriptors,key)){
            picked??={};
            picked[key]=descriptors[key].value;
        }
    }
    return picked;
}

function validateAllowedOptionKeys(record,allowedKeys,errorPrefix){
    if(!isPlainAIRecord(record)){
        throw new TypeError(`${errorPrefix} must be a plain object.`);
    }
    const descriptors=Object.getOwnPropertyDescriptors(record);
    for(const key of Reflect.ownKeys(descriptors)){
        if(is.symbol(key)||!allowedKeys.includes(key)){
            throw new TypeError(`${errorPrefix} contain an unknown option.`);
        }
        if(!Object.hasOwn(descriptors[key],'value')){
            throw new TypeError(`${errorPrefix}.${key} must be a data property.`);
        }
    }
    return descriptors;
}

function normalizeAIInitializationArguments(args){
    const objectMode=args.length<=1&&isPlainAIRecord(args[0]);
    let rawValues;
    let rawOptions;
    if(objectMode){
        const allowedKeys=[
            ...AI_CONSTRUCTOR_SLOT_KEYS,
            ...AI_INIT_OPTION_KEYS
        ];
        rawOptions=validateAllowedOptionKeys(
            args[0],
            allowedKeys,
            'AI initialization options'
        );
        rawValues=AI_CONSTRUCTOR_SLOT_KEYS.map(key=>
            Object.hasOwn(rawOptions,key)?rawOptions[key].value:''
        );
    }else{
        const [
            llmService='',
            sttService='',
            ttsService='',
            model='',
            modelTTS='',
            modelSTT='',
            options
        ]=args;
        rawValues=[llmService,sttService,ttsService,model,modelTTS,modelSTT];
        rawOptions=options===undefined
            ?null
            :validateAllowedOptionKeys(
                options,
                AI_INIT_OPTION_KEYS,
                'AI initialization options'
            );
    }

    const speechOptions=rawOptions
        ?normalizeAIPreferenceRuntimeOptions(
            pickOwnDescriptorValues(rawOptions,AI_SPEECH_INIT_OPTION_KEYS)
        )
        :null;
    const rawSelectionOptions=rawOptions
        ?pickOwnDescriptorValues(rawOptions,AI_SELECTION_INIT_OPTION_KEYS)
        :undefined;
    const selectionOptions=rawSelectionOptions
        ?normalizeAISelectionOptions(rawSelectionOptions)
        :undefined;

    const [
        rawLlmService,
        rawSttService,
        rawTtsService,
        rawModel,
        rawModelTTS,
        rawModelSTT
    ]=rawValues;
    const forceTextOnly=Boolean(
        speechOptions?.textOnly===true||speechOptions?.speech===false
    );
    const speechOnly=rawLlmService===null&&rawModel===null;
    const sttDisabled=Boolean(
        forceTextOnly
        ||speechOptions?.stt===false
        ||speechOptions?.stt===null
        ||(rawSttService===null&&(rawModelSTT===null||rawModelSTT===''))
    );
    const ttsDisabled=Boolean(
        forceTextOnly
        ||speechOptions?.tts===false
        ||speechOptions?.tts===null
        ||(rawTtsService===null&&(rawModelTTS===null||rawModelTTS===''))
    );
    const preferences=[
        speechOnly?'':rawLlmService||'TWIN',
        sttDisabled?'':rawSttService||'LOCAL_SPEACH',
        ttsDisabled?'':rawTtsService||'LOCAL_SPEACH',
        speechOnly?'':rawModel||'TWIN',
        ttsDisabled?'':rawModelTTS||'LOCAL_SPEACH',
        sttDisabled?'':rawModelSTT||'LOCAL_SPEACH'
    ];
    return {
        preferences,
        hasExplicitDisabledRole:speechOnly||sttDisabled||ttsDisabled,
        selectionOptions
    };
}

function closedRecord(value,keys,required,label){
    if(!value
        ||!is.object(value)
        ||is.array(value)
        ||![Object.prototype,null].includes(Object.getPrototypeOf(value))){
        throw aiBrowserSpeechError(
            AI_BROWSER_SPEECH_ERROR_CODES.configurationContractMismatch,
            AI_BROWSER_SPEECH_REASONS.configurationContractMismatch,
            `${label} must be a plain data record.`
        );
    }
    const descriptors=Object.getOwnPropertyDescriptors(value);
    for(const key of Reflect.ownKeys(descriptors)){
        if(!is.string(key)
            ||!keys.includes(key)
            ||!Object.hasOwn(descriptors[key],'value')){
            throw aiBrowserSpeechError(
                AI_BROWSER_SPEECH_ERROR_CODES.configurationContractMismatch,
                AI_BROWSER_SPEECH_REASONS.configurationContractMismatch,
                `${label} contains an unsupported or accessor field.`
            );
        }
    }
    for(const key of required){
        if(!Object.hasOwn(descriptors,key)){
            throw aiBrowserSpeechError(
                AI_BROWSER_SPEECH_ERROR_CODES.configurationContractMismatch,
                AI_BROWSER_SPEECH_REASONS.configurationContractMismatch,
                `${label}.${key} is required.`
            );
        }
    }
    return descriptors;
}

function browserSpeechIdentifier(value,label){
    if(!is.string(value)
        ||value.trim()!==value
        ||value.length<1){
        throw aiBrowserSpeechError(
            AI_BROWSER_SPEECH_ERROR_CODES.configurationContractMismatch,
            AI_BROWSER_SPEECH_REASONS.configurationContractMismatch,
            `${label} must be a nonempty trimmed string.`
        );
    }
    return value;
}

function normalizeBrowserSpeechExecution(role,value){
    const label=`AI browser speech ${role}.execution`;
    const maximumConcurrentRequests=role==='stt'
        ?1
        :MAX_BROWSER_TTS_CONCURRENT_REQUESTS;
    if(value===undefined){
        return completeValue({
            device:DEFAULT_BROWSER_SPEECH_EXECUTION_DEVICE,
            maxConcurrentRequests:maximumConcurrentRequests
        });
    }
    const descriptors=closedRecord(
        value,
        ['device','maxConcurrentRequests'],
        [],
        label
    );
    const device=descriptors.device
        ?descriptors.device.value
        :DEFAULT_BROWSER_SPEECH_EXECUTION_DEVICE;
    const maxConcurrentRequests=descriptors.maxConcurrentRequests
        ?descriptors.maxConcurrentRequests.value
        :maximumConcurrentRequests;
    if(!is.string(device)||!BROWSER_SPEECH_EXECUTION_DEVICES.has(device)){
        throw aiBrowserSpeechError(
            AI_BROWSER_SPEECH_ERROR_CODES.configurationContractMismatch,
            AI_BROWSER_SPEECH_REASONS.configurationContractMismatch,
            `${label}.device must be auto, webnn-npu, webgpu, or wasm.`
        );
    }
    if(!is.safeInteger(maxConcurrentRequests)
        ||maxConcurrentRequests<1
        ||maxConcurrentRequests>maximumConcurrentRequests){
        throw aiBrowserSpeechError(
            AI_BROWSER_SPEECH_ERROR_CODES.configurationContractMismatch,
            AI_BROWSER_SPEECH_REASONS.configurationContractMismatch,
            role==='stt'
                ?`${label}.maxConcurrentRequests must be 1.`
                :`${label}.maxConcurrentRequests must be an integer from 1 through ${maximumConcurrentRequests}.`
        );
    }
    return completeValue({device,maxConcurrentRequests});
}

function normalizeBrowserSpeechRole(value,role){
    const label=`AI browser speech ${role}`;
    const descriptors=closedRecord(
        value,
        ['providerId','graph','model','runtime','security','offline','execution'],
        ['providerId','offline'],
        label
    );
    const providerId=browserSpeechIdentifier(
        descriptors.providerId.value,
        `${label}.providerId`
    );
    const hasGraph=Object.hasOwn(descriptors,'graph');
    const hasModel=Object.hasOwn(descriptors,'model');
    const hasRuntime=Object.hasOwn(descriptors,'runtime');
    const hasSecurity=Object.hasOwn(descriptors,'security');
    let secure=false;
    if(hasGraph&&(hasModel||hasRuntime)){
        throw aiBrowserSpeechError(
            AI_BROWSER_SPEECH_ERROR_CODES.configurationContractMismatch,
            AI_BROWSER_SPEECH_REASONS.configurationContractMismatch,
            `${label}.graph is mutually exclusive with model and runtime.`
        );
    }
    if(!hasGraph&&(!hasModel||!hasRuntime)){
        throw aiBrowserSpeechError(
            AI_BROWSER_SPEECH_ERROR_CODES.configurationContractMismatch,
            AI_BROWSER_SPEECH_REASONS.configurationContractMismatch,
            `${label} must provide graph or both model and runtime.`
        );
    }
    if(hasGraph){
        const graph=descriptors.graph.value;
        if(!graph||!is.object(graph)){
            throw aiBrowserSpeechError(
                AI_BROWSER_SPEECH_ERROR_CODES.configurationContractMismatch,
                AI_BROWSER_SPEECH_REASONS.configurationContractMismatch,
                `${label}.graph must be an SDK-created artifact graph.`
            );
        }
    }else{
        for(const key of ['model','runtime']){
            const descriptor=descriptors[key].value;
            if(!descriptor||!is.object(descriptor)||is.array(descriptor)){
                throw aiBrowserSpeechError(
                    AI_BROWSER_SPEECH_ERROR_CODES.configurationContractMismatch,
                    AI_BROWSER_SPEECH_REASONS.configurationContractMismatch,
                    `${label}.${key} must be a browser speech authority descriptor.`
                );
            }
        }
    }
    if(hasSecurity){
        // Security is an intent-only seam. Stale or future fields do not run
        // checks in ordinary mode, and secure mode requires user review before
        // an implementation may be enabled.
        secure=descriptors.security.value?.secure===true;
    }
    if(!is.boolean(descriptors.offline.value)){
        throw aiBrowserSpeechError(
            AI_BROWSER_SPEECH_ERROR_CODES.configurationContractMismatch,
            AI_BROWSER_SPEECH_REASONS.configurationContractMismatch,
            `${label}.offline must be a boolean.`
        );
    }
    return completeValue({
        providerId,
        ...(hasGraph
            ?{
                graph:descriptors.graph.value,
                ...(secure?{security:{secure:true}}:{})
            }
            :{
                model:descriptors.model.value,
                runtime:descriptors.runtime.value,
                ...(secure?{security:{secure:true}}:{})
            }),
        offline:descriptors.offline.value,
        execution:normalizeBrowserSpeechExecution(
            role,
            descriptors.execution?.value
        )
    });
}

function normalizeBrowserSpeechConfiguration(value){
    const descriptors=closedRecord(
        value,
        ['protocol','id','dbopfs','tableName','stt','tts'],
        ['protocol','id','dbopfs'],
        'AI browser speech configuration'
    );
    if(descriptors.protocol.value!==AI_BROWSER_SPEECH_CONFIGURATION_PROTOCOL){
        throw aiBrowserSpeechError(
            AI_BROWSER_SPEECH_ERROR_CODES.configurationContractMismatch,
            AI_BROWSER_SPEECH_REASONS.configurationContractMismatch,
            `AI browser speech configuration.protocol must be ${AI_BROWSER_SPEECH_CONFIGURATION_PROTOCOL}.`
        );
    }
    const id=browserSpeechIdentifier(
        descriptors.id.value,
        'AI browser speech configuration.id'
    );
    const dbopfs=descriptors.dbopfs.value;
    if(!dbopfs||!is.object(dbopfs)){
        throw aiBrowserSpeechError(
            AI_BROWSER_SPEECH_ERROR_CODES.configurationContractMismatch,
            AI_BROWSER_SPEECH_REASONS.configurationContractMismatch,
            'AI browser speech configuration.dbopfs must be an existing DBOPFS instance.'
        );
    }
    const tableName=descriptors.tableName
        ?browserSpeechIdentifier(
            descriptors.tableName.value,
            'AI browser speech configuration.tableName'
        )
        :undefined;
    const roles=['stt','tts'].filter(role=>Object.hasOwn(descriptors,role));
    if(roles.length===0){
        throw aiBrowserSpeechError(
            AI_BROWSER_SPEECH_ERROR_CODES.configurationContractMismatch,
            AI_BROWSER_SPEECH_REASONS.configurationContractMismatch,
            'AI browser speech configuration must provide stt, tts, or both.'
        );
    }
    return completeValue({
        configuration:value,
        id,
        dbopfs,
        ...(tableName?{tableName}:{}),
        roles:completeValue(roles),
        ...Object.fromEntries(roles.map(role=>[
            role,
            normalizeBrowserSpeechRole(descriptors[role].value,role)
        ]))
    });
}

function normalizeBrowserSpeechOperationOptions(value,label){
    if(value===undefined)return completeValue({signal:null});
    if(!value
        ||!is.object(value)
        ||is.array(value)
        ||![Object.prototype,null].includes(Object.getPrototypeOf(value))){
        throw aiBrowserSpeechError(
            AI_BROWSER_SPEECH_ERROR_CODES.operationOptionsContractMismatch,
            AI_BROWSER_SPEECH_REASONS.operationOptionsContractMismatch,
            `${label} options must be a plain object.`
        );
    }
    const descriptors=Object.getOwnPropertyDescriptors(value);
    for(const key of Reflect.ownKeys(descriptors)){
        if(key!=='signal'||!Object.hasOwn(descriptors[key],'value')){
            throw aiBrowserSpeechError(
                AI_BROWSER_SPEECH_ERROR_CODES.operationOptionsContractMismatch,
                AI_BROWSER_SPEECH_REASONS.operationOptionsContractMismatch,
                `${label} options support only a signal data property.`
            );
        }
    }
    const signal=descriptors.signal?.value??null;
    if(signal!==null&&!isAbortSignal(signal)){
        throw aiBrowserSpeechError(
            AI_BROWSER_SPEECH_ERROR_CODES.operationOptionsContractMismatch,
            AI_BROWSER_SPEECH_REASONS.operationOptionsContractMismatch,
            `${label} signal must be an AbortSignal.`
        );
    }
    return completeValue({signal});
}

class AI {
    // This is the enum section for inference configuration
    #service = {
        baseURL: {
            // TWiN Cloud owns this remote LLM route.
            TWIN: 'https://inference.do-ai.run/v1'
        },
        sttURL: {
            LOCAL_SPEACH: 'http://127.0.0.1:8011/v1'
        },
        ttsURL: {
            LOCAL_SPEACH: 'http://127.0.0.1:8011/v1'
        },
    }

    #paths = {
        chat: {
            TWIN: '/chat/completions'
        },
        stt: {
            LOCAL_SPEACH: '/audio/transcriptions'
        },
        tts: {
            LOCAL_SPEACH: '/audio/speech'
        }
    }

    #models = {
        TWIN:'openai-gpt-oss-120b'
    }

    #sttModels = {
        LOCAL_SPEACH: 'whisper-small'
    }

    #ttsModels = {
        LOCAL_SPEACH: 'kokoro'
    }

    #speechAbbreviations=new Set([
        'co','dept','dr','e.g','etc','fig','i.e','inc','jr','ltd','mr',
        'mrs','ms','no','prof','sr','st','vs'
    ]);

    // Note: if we expand cloud providers, simply add their expected JSON metadata here
    get #serviceHeaders(){
        return {
            TWIN: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${this.twinKey}`
            }
        };
    }

    get #ttsHeaders(){
        return {
            LOCAL_SPEACH: {
                'Content-Type': 'application/json',
            }
        };
    }

    get #sttHeaders(){
        return {
            LOCAL_SPEACH: {}
        };
    }

    ready=false;
    muted=true;
    

    llmService = '';
    sttService = '';
    ttsService = '';

    model    = '';
    modelTTS = '';
    modelSTT = '';
    reasoningEffort = '';

    audioFormat = 'opus';
    audioType   = 'audio/ogg; codecs=opus';
    voiceSpeed = 1.0;

    //audioFormat = 'wav';
    //audioType = 'audio/wav; codecs=1';

    constructor(...args) {
        const hostWindow=globalThis.window;
        if(hostWindow?.ai){
            return hostWindow.ai;
        }

        this.#events=createArcaneEventSource(
            this,
            {
                source:'ai',
                eventTypes:completeValue(
                    [
                        AI_READY_EVENT,
                        AI_AUDIO_OUTPUT_STATE_EVENT,
                        AI_TTS_FAILURE_EVENT,
                        ...Object.values(AI_BROWSER_SPEECH_EVENT_TYPES)
                    ]
                )
            }
        );

        const {
            preferences,
            hasExplicitDisabledRole,
            selectionOptions
        }=normalizeAIInitializationArguments(args);
        // Explicitly absent LLM or speech selections must not briefly register or
        // load a default provider. Retain empty slots in #preferenceTuple.
        if(hasExplicitDisabledRole)this.#preferenceTuple=completeValue(preferences.slice());
        if(preferences.some(Boolean)){
            this.setAI(
                ...preferences,
                selectionOptions
            );
        }else{
            this.#configurePreferenceTuple(preferences,selectionOptions);
        }

        const runtime=this;
        this.#stopOllamaReady=arcaneEvents.subscribe(
            'arcane-ollama-ready',
            function reconcileBuiltInOllamaReadiness(){
                runtime.#retainBuiltInLLMReadiness(
                    runtime.#reconcileBuiltInLLMReadiness()
                );
            }
        );
    }

    #providerRuntime=getAIProviderRuntime();
    #events=null;
    #browserSpeechConfigurationRecord=null;
    #browserSpeechController=null;
    #browserSpeechControllerRoles=completeValue([]);
    #browserSpeechGeneration=0;
    #browserSpeechModulePromise=null;
    #browserSpeechOperationSequence=0;
    #browserSpeechRetiredRecords=new Set();
    #browserSpeechRetiredBuiltInRecords=new Set();
    #browserSpeechTransition=Promise.resolve();
    #builtInLLMProviders=new Map();
    #builtInLLMReadiness=Promise.resolve(null);
    #providerSelectionGeneration=0;
    #providerSelectionOperation=null;
    #builtInSpeechProviders=new Map();
    #configuredSpeechProviders=new Map();
    #builtInSpeechReadiness=Promise.resolve(null);
    #speechControlGeneration=0;
    #speechActivation=null;
    #speechProviderConfiguration=null;
    #speechFailureSequence=0;
    #speechDiagnosticSequence=0;
    #speechJobSequence=0;
    #stopOllamaReady=null;
    #ttsSegmentation={...DEFAULT_TTS_SEGMENTATION};
    #preparedSpeechPlaybacks = new Set();
    #activePreparedSpeechPlayback = null;
    #nativeSpeechPlaybacks = new Set();
    #speechUnlockContext = null;
    #speechResumeContext = null;
    #audioOutput = null;
    #audioOutputSequence = 0;
    #refreshApiKey = null;
    #retryPolicy = null;
    #inFlightApiKeyRefresh = null;
    #requireToolMessage = false;
    #toolMessageFallback = true;

    #traceSpeech(phase,detail={}){
        if(!arcaneLogging.enabled)return null;
        const diagnosticId=++this.#speechDiagnosticSequence;
        arcaneLogging.debug('[Arcane speech]',{
            diagnosticId,
            phase,
            timestamp:new Date().toISOString(),
            timeMs:globalThis.performance?.now?.()??Date.now(),
            instanceId:this.#events?.instanceId,
            generation:this.speechGeneration,
            muted:this.muted,
            ...detail
        });
        return diagnosticId;
    }

    #traceSpeechJob(phase,job,detail={}){
        if(!arcaneLogging.enabled)return;
        this.#traceSpeech(phase,{
            jobId:job.diagnosticId,
            callId:job.diagnosticCallId,
            jobGeneration:job.generation,
            state:job.state,
            text:job.text,
            voice:job.voice,
            speed:job.speed,
            pauseAfterMs:job.pauseAfterMs??0,
            scheduledStart:job.scheduledStart,
            scheduledEnd:job.scheduledEnd,
            audioTime:job.audioContext?.currentTime,
            audioContextState:job.audioContext?.state,
            duration:job.audioBuffer?.duration,
            sampleRate:job.audioBuffer?.sampleRate,
            channels:job.audioBuffer?.numberOfChannels,
            playbackRate:job.sourceNode?.playbackRate?.value,
            ...detail
        });
    }
    #preferenceTuple=completeValue([
        'TWIN',
        'LOCAL_SPEACH',
        'LOCAL_SPEACH',
        'TWIN',
        'LOCAL_SPEACH',
        'LOCAL_SPEACH'
    ]);

    get providerRuntime(){
        return this.#providerRuntime;
    }

    get speechActivationPending(){
        return this.#speechActivation!==null;
    }

    [AI_PUBLISH_READY](){
        const operationId=`${this.#events.instanceId}:ready:1`;
        const reason=AI_INITIALIZATION_REASONS.initialized;
        const {occurrence}=this.#events.dispatch(
            AI_READY_EVENT,
            completeValue({db:this,operationId,reason}),
            {
                operationId,
                publicDetail:completeValue({
                    ready:true,
                    reason
                })
            }
        );
        const hostWindow=globalThis.window;
        if(hostWindow){
            projectArcaneDOMEvent(hostWindow,occurrence);
        }
        return occurrence;
    }

    get browserSpeechConfiguration(){
        return this.#browserSpeechRecordIsActive(
            this.#browserSpeechConfigurationRecord
        )
            ?this.#browserSpeechConfigurationRecord.configuration
            :null;
    }

    get browserSpeechDescriptor(){
        return this.#browserSpeechRecordIsActive(
            this.#browserSpeechConfigurationRecord
        )
            ?this.#browserSpeechConfigurationRecord.descriptor
            :null;
    }

    get url() {
        return `${this.#service.baseURL[this.llmService]}${this.#paths.chat[this.llmService]}`
    }

    get urlTTS() {
        return `${this.#service.ttsURL[this.ttsService]}${this.#paths.tts[this.ttsService]}`
    }

    get urlSTT() {
        return `${this.#service.sttURL[this.sttService]}${this.#paths.stt[this.sttService]}`
    }

    #license='';

    // Browser-delivered framework code must not contain provider credentials.
    // The selected host, application, or user profile supplies one at runtime.
    get twinKey(){
        return this.#license
            ||globalThis.arcane?.config?.twinCloud?.accessKey
            ||'';
    }

    set twinKey(value){
        this.#license=is.string(value) ? value.trim():'';
        this.#retainBuiltInLLMReadiness(
            this.#reconcileBuiltInLLMReadiness()
        );
        return this.#license;
    }

    // Retain the established credential property while consumers move their
    // user-facing profile field to the TWiN key name.
    get license(){
        return this.twinKey;
    }

    set license(value){
        this.twinKey=value;
        return this.#license;
    }

    get refreshApiKey(){
        return this.#refreshApiKey;
    }

    set refreshApiKey(value){
        if(value!==null&&value!==undefined&&!is.function(value)){
            throw new TypeError('AI.refreshApiKey must be a function or null.');
        }
        this.#refreshApiKey=value??null;
    }

    get retry(){
        return this.#retryPolicy;
    }

    set retry(value){
        if(value!==null&&value!==undefined&&!is.boolean(value)&&!isPlainAIRecord(value)){
            throw new TypeError('AI.retry must be a boolean, plain configuration object, or null.');
        }
        this.#retryPolicy=value===undefined?null:value;
    }

    get requireToolMessage(){
        return this.#requireToolMessage;
    }

    set requireToolMessage(value){
        if(!is.boolean(value)){
            throw new TypeError('AI.requireToolMessage must be a boolean.');
        }
        this.#requireToolMessage=value;
    }

    configureCloudResilience({refreshApiKey,retry}={}){
        if(refreshApiKey!==undefined)this.refreshApiKey=refreshApiKey;
        if(retry!==undefined)this.retry=retry;
        return {
            refreshApiKey:this.#refreshApiKey,
            retry:this.#retryPolicy
        };
    }

    async #refreshBuiltInTwinKey({
        refreshApiKey=this.#refreshApiKey,
        signal=null,
        reason='unauthorized',
        status=401,
        attempt=1,
        previousKey=this.twinKey
    }={}){
        if(!is.function(refreshApiKey)){
            return '';
        }
        if(previousKey&&this.twinKey&&this.twinKey!==previousKey){
            return this.twinKey;
        }
        if(this.#inFlightApiKeyRefresh){
            const active=this.#inFlightApiKeyRefresh;
            const resolved=await active.promise;
            if(signal?.aborted)throw normalizeAIRequestAbort(signal.reason);
            return resolved;
        }
        const runtime=this;
        const entry={
            promise:Promise.resolve().then(async function runSharedRefresh(){
                const raw=await refreshApiKey({
                    signal,
                    status,
                    reason,
                    attempt,
                    service:runtime.llmService,
                    previousToken:previousKey
                });
                const token=is.string(raw)
                    ?raw.trim()
                    :isPlainAIRecord(raw)
                        ?['twinKey','apiKey','token','accessToken','key']
                            .map(key=>raw[key])
                            .find(candidate=>is.string(candidate)&&candidate.trim())?.trim()??''
                        :'';
                if(token){
                    runtime.twinKey=token;
                }
                return token;
            }).finally(function clearSharedRefresh(){
                if(runtime.#inFlightApiKeyRefresh===entry){
                    runtime.#inFlightApiKeyRefresh=null;
                }
            })
        };
        this.#inFlightApiKeyRefresh=entry;
        const token=await entry.promise;
        if(signal?.aborted)throw normalizeAIRequestAbort(signal.reason);
        return token;
    }

    fetchWithResilience(urlOrFactory,optionsOrBuilder={},resilienceOptions={}){
        const effectiveRefresh=resilienceOptions.refreshApiKey??this.#refreshApiKey;
        const effectiveRetry=resilienceOptions.retry!==undefined
            ?resilienceOptions.retry
            :(this.#retryPolicy??true);
        const runtime=this;
        return this.#providerRuntime.fetchWithResilience(
            urlOrFactory,
            optionsOrBuilder,
            {
                ...resilienceOptions,
                ...(effectiveRefresh?{
                    refreshApiKey:async function coordinatedRefresh(context){
                        return runtime.#refreshBuiltInTwinKey({
                            ...context,
                            refreshApiKey:effectiveRefresh,
                            previousKey:runtime.twinKey
                        });
                    }
                }:{}),
                retry:effectiveRetry
            }
        );
    }

    async #fetchBuiltInResilientHTTP({
        body,
        signal=null,
        onRetry=null,
        refreshApiKey=null,
        retry=undefined,
        parseJSON=false
    }){
        const runtime=this;
        return this.#providerRuntime.fetchWithResilience(
            ()=>runtime.url,
            ()=>({
                method:'POST',
                credentials,
                headers:{...runtime.#serviceHeaders[runtime.llmService]},
                body
            }),
            {
                signal,
                onRetry,
                parseJSON,
                refreshKeyScope:`builtin:${this.llmService}`,
                ...(is.function(refreshApiKey)?{
                    initialToken:this.twinKey||undefined,
                    refreshApiKey:async function refreshBuiltInCloudCredential(context){
                        return runtime.#refreshBuiltInTwinKey({
                            ...context,
                            refreshApiKey,
                            previousKey:context.previousToken?.replace(/^Bearer\s+/i,'')||runtime.twinKey
                        });
                    }
                }:{}),
                retry:retry!==undefined&&retry!==null?retry:true
            }
        );
    }

    #builtInLLMCapability(providerId){
        if(providerId==='TWIN'){
            return this.llmService==='TWIN'
                &&Boolean(this.model)
                &&Boolean(this.license)
                &&is.function(globalThis.fetch);
        }
        if(providerId==='OLLAMA'){
            return this.llmService==='OLLAMA'
                &&Boolean(this.model)
                &&Boolean(this.#nativeOllama());
        }
        return false;
    }

    #builtInLLMInspection(providerId,selection){
        const localOnly=providerId==='OLLAMA';
        if(!selection
            ||selection.providerId!==providerId
            ||selection.modelId!==this.model
            ||selection.localOnly!==localOnly
            ||this.llmService!==providerId){
            return completeValue({
                available:false,
                code:'ARCANE_AI_MODEL_AUTHORITY_REQUIRED',
                message:'The selected built-in LLM route does not match the active AI configuration.'
            });
        }
        if(!this.#builtInLLMCapability(providerId)){
            return completeValue({
                available:false,
                code:providerId==='OLLAMA'
                    ?'AI_NATIVE_LOCAL_REQUIRED'
                    :'AI_PROVIDER_NOT_CONFIGURED',
                message:providerId==='OLLAMA'
                    ?'Local AI requires the capability-gated Arcane API.'
                    :'AI provider is not configured.'
            });
        }
        return completeValue({
            available:true,
            authority:completeValue({
                protocol:AI_MODEL_AUTHORITY_PROTOCOL,
                providerId,
                modelId:selection.modelId,
            })
        });
    }

    #createBuiltInLLMProvider(providerId){
        const runtime=this;
        const localOnly=providerId==='OLLAMA';
        let state='unloaded';
        let busy=false;
        let nativeWatch=null;

        function nativeOllamaReady(){
            if(!nativeWatch
                ||nativeWatch.ollama!==runtime.#nativeOllama()
                ||nativeWatch.modelId!==runtime.model
                ||nativeWatch.error){
                return false;
            }
            const snapshot=nativeWatch.snapshot;
            return snapshot?.available===true
                &&(snapshot.models??[]).some(function selectedResident(model){
                    return sameOllamaModelIdentifier(model.id??model.model??model.name,nativeWatch.modelId)
                        &&model.loaded===true;
                });
        }

        function stopNativeOllamaWatch(){
            const previous=nativeWatch;
            nativeWatch=null;
            previous?.unsubscribe?.();
            return previous;
        }

        function observeNativeOllama(watch,snapshot,error=null){
            if(nativeWatch!==watch){
                return;
            }
            watch.snapshot=snapshot;
            watch.error=error;
            if(state==='ready'&&!nativeOllamaReady()){
                state='unloaded';
                runtime.#retainBuiltInLLMReadiness(
                    runtime.#reconcileBuiltInLLMReadiness()
                );
            }
        }

        async function inspectNativeOllama(watch,signal){
            if(signal?.aborted){
                throw normalizeAIRequestAbort(signal.reason);
            }
            const revision=watch.revision;
            try{
                const running=await watch.ollama.running({signal});
                if(signal?.aborted){
                    throw normalizeAIRequestAbort(signal.reason);
                }
                if(nativeWatch===watch&&watch.revision===revision){
                    observeNativeOllama(watch,{
                        available:true,
                        models:(running.models??[]).map(function residentModel(model){
                            return {...model,loaded:true};
                        })
                    });
                }
            }catch(error){
                if(!signal?.aborted&&watch.revision===revision){
                    observeNativeOllama(watch,null,error);
                }
                throw error;
            }
            if(nativeWatch!==watch||!nativeOllamaReady()){
                throw watch.error??aiProviderError(
                    'The selected Ollama model is not loaded.',
                    'ARCANE_AI_ROLE_NOT_READY'
                );
            }
        }

        async function loadNativeOllama(context){
            stopNativeOllamaWatch();
            const ollama=runtime.#nativeOllama();
            if(!is.function(ollama?.generate)||!is.function(ollama?.running)){
                throw aiProviderError(
                    'The native Ollama API does not expose model loading and resident status.',
                    'AI_NATIVE_LOCAL_REQUIRED'
                );
            }
            const watch={
                ollama,modelId:context.selection.modelId,
                snapshot:null,error:null,revision:0,unsubscribe:null
            };
            nativeWatch=watch;
            if(is.function(globalThis.Arcane?.events?.on)){
                watch.unsubscribe=globalThis.Arcane.events.on(
                    'localai.state',
                    function observeNativeOllamaState(snapshot){
                        watch.revision+=1;
                        const engine=snapshot.ollama??snapshot.runtimes?.find(function ollamaEngine(record){
                            return record.id==='ollama';
                        });
                        observeNativeOllama(watch,engine??null,engine?.error??null);
                    }
                );
            }
            // Empty generation is Ollama's public preload operation. Residency
            // is established separately; a successful response alone is insufficient.
            await ollama.generate(
                {model:watch.modelId,prompt:'',stream:false},
                {signal:context.signal}
            );
            await inspectNativeOllama(watch,context.signal);
        }

        function statusBuiltInLLMProvider(){
            if(state==='ready'
                &&((localOnly&&!nativeOllamaReady())
                    ||(!busy&&!runtime.#builtInLLMCapability(providerId)))){
                state='unloaded';
            }
            return completeValue({
                state,
                loaded:state==='ready',
                busy
            });
        }

        function assertBuiltInLLMSelection(selection){
            const inspection=runtime.#builtInLLMInspection(
                providerId,
                selection
            );
            if(!inspection.available){
                throw aiProviderError(
                    inspection.message,
                    inspection.code
                );
            }
            return inspection;
        }

        function releaseBuiltInLLMRequest(){
            busy=false;
        }

        return completeValue({
            protocol:AI_PROVIDER_PROTOCOL,
            role:'llm',
            id:providerId,
            localOnly,
            catalog:function catalogBuiltInLLMProvider(){
                if(runtime.llmService!==providerId||!runtime.model){
                    return completeValue([]);
                }
                return completeValue([
                    completeValue({id:runtime.model})
                ]);
            },
            inspect:function inspectBuiltInLLMProvider(selection,{signal}={}){
                if(signal?.aborted){
                    throw normalizeAIRequestAbort(signal.reason);
                }
                return runtime.#builtInLLMInspection(providerId,selection);
            },
            status:statusBuiltInLLMProvider,
            load:async function loadBuiltInLLMProvider(context={}){
                if(context.signal?.aborted){
                    throw normalizeAIRequestAbort(context.signal.reason);
                }
                if(state==='disposed'){
                    throw aiProviderError(
                        'The built-in LLM provider is disposed.',
                        'ARCANE_AI_PROVIDER_DISPOSED'
                    );
                }
                if(busy){
                    throw aiProviderError(
                        'The built-in LLM provider owns an active request.',
                        'ARCANE_AI_ROLE_BUSY'
                    );
                }
                if(!is.function(context.progress)){
                    throw new TypeError(
                        'Built-in LLM provider load progress must be a function.'
                    );
                }
                const inspection=assertBuiltInLLMSelection(context.selection);
                state='loading';
                context.progress({
                    phase:localOnly?'loading':'capability',
                    completed:0,
                    total:1,
                    unit:'items',
                    heartbeat:false
                });
                if(context.signal?.aborted){
                    state='unloaded';
                    throw normalizeAIRequestAbort(context.signal.reason);
                }
                if(localOnly){
                    try{
                        await loadNativeOllama(context);
                    }catch(error){
                        state='unloaded';
                        stopNativeOllamaWatch();
                        throw error;
                    }
                }
                state='ready';
                context.progress({
                    phase:localOnly?'loading':'capability',
                    completed:1,
                    total:1,
                    unit:'items',
                    heartbeat:false
                });
                return completeValue({
                    authority:inspection.authority,
                    status:statusBuiltInLLMProvider()
                });
            },
            request:function requestBuiltInLLMProvider(context={},controls={}){
                if(context.signal?.aborted){
                    throw normalizeAIRequestAbort(context.signal.reason);
                }
                assertBuiltInLLMSelection(context.selection);
                const current=statusBuiltInLLMProvider();
                if(current.state!=='ready'||!current.loaded){
                    throw aiProviderError(
                        'The built-in LLM provider is not ready.',
                        'ARCANE_AI_ROLE_NOT_READY'
                    );
                }
                if(busy){
                    throw aiProviderError(
                        'The built-in LLM provider owns an active request.',
                        'ARCANE_AI_ROLE_BUSY'
                    );
                }
                busy=true;
                const requestedMaxInputTokens=validateMaxInputTokens(context.payload?.maxInputTokens);
                if(requestedMaxInputTokens!==null){
                    busy=false;
                    throw aiProviderError(
                        `Exact pre-request assembled-input token accounting is unavailable for built-in provider "${providerId}" (maxInputTokens=${requestedMaxInputTokens}). No character-length estimate or text-only count was substituted for provider framing, tools, schemas, or template overhead.`,
                        'ARCANE_AI_TOKEN_COUNT_UNSUPPORTED'
                    );
                }
                const watch=nativeWatch;
                if(context.operation==='chat'){
                    return (async function requestLoadedBuiltInLLM(){
                        if(localOnly){
                            await inspectNativeOllama(watch,context.signal);
                        }
                        const result=await runtime.#requestBuiltInLLMChat(
                            context.payload,
                            context.signal,
                            controls.onRetry,
                            controls.retry,
                            controls.refreshApiKey
                        );
                        if(localOnly){
                            await inspectNativeOllama(watch,context.signal);
                        }
                        return result;
                    })().finally(releaseBuiltInLLMRequest);
                }
                if(context.operation==='stream'){
                    const handle=createBuiltInAIStreamBridge(
                        async function executeBuiltInLLMProviderStream(bridge){
                            if(localOnly){
                                await inspectNativeOllama(watch,bridge.signal);
                            }
                            const result=await runtime.#requestBuiltInLLMStream(
                                context.payload,
                                bridge,
                                controls.observeToolText,
                                controls.onRetry,
                                controls.retry,
                                controls.refreshApiKey
                            );
                            if(localOnly){
                                await inspectNativeOllama(watch,bridge.signal);
                            }
                            return result;
                        },
                        context.signal
                    );
                    handle.result.then(
                        releaseBuiltInLLMRequest,
                        releaseBuiltInLLMRequest
                    );
                    return handle;
                }
                busy=false;
                throw aiProviderError(
                    'The built-in LLM provider operation is unsupported.',
                    'ARCANE_AI_PROVIDER_RUNTIME_INVALID'
                );
            },
            unload:async function unloadBuiltInLLMProvider(context={}){
                if(context.signal?.aborted){
                    throw normalizeAIRequestAbort(context.signal.reason);
                }
                const watch=stopNativeOllamaWatch();
                const release=localOnly&&state==='ready';
                state='unloaded';
                busy=false;
                if(release&&watch){
                    await watch.ollama.generate(
                        {model:watch.modelId,prompt:'',keep_alive:0,stream:false},
                        {signal:context.signal}
                    );
                }
                return statusBuiltInLLMProvider();
            },
            dispose:function disposeBuiltInLLMProvider(context={}){
                if(context.signal?.aborted){
                    throw normalizeAIRequestAbort(context.signal.reason);
                }
                stopNativeOllamaWatch();
                state='disposed';
                busy=false;
                return statusBuiltInLLMProvider();
            }
        });
    }

    #builtInSpeechService(role){
        return role==='stt'?this.sttService:this.ttsService;
    }

    #builtInSpeechModel(role){
        return role==='stt'?this.modelSTT:this.modelTTS;
    }

    #builtInSpeechProviderKey(role,providerId){
        return `${role}:${providerId}`;
    }

    #builtInSpeechDefaultVoice(role,providerId){
        if(role!=='tts'){
            return null;
        }
        if(providerId==='LOCAL_SPEACH'){
            return 'af_heart';
        }
        return null;
    }

    #builtInSpeechCapability(role,providerId){
        const service=this.#builtInSpeechService(role);
        const model=this.#builtInSpeechModel(role);
        if(service!==providerId||!model){
            return false;
        }
        if(providerId==='LOCAL_SPEACH'){
            return Boolean(this.#nativeSpeech(service,role));
        }
        return false;
    }

    #builtInSpeechInspection(role,providerId,selection){
        const localOnly=providerId==='LOCAL_SPEACH';
        if(!selection
            ||selection.providerId!==providerId
            ||selection.modelId!==this.#builtInSpeechModel(role)
            ||selection.localOnly!==localOnly
            ||this.#builtInSpeechService(role)!==providerId){
            return completeValue({
                available:false,
                code:'ARCANE_AI_MODEL_AUTHORITY_REQUIRED',
                message:`The selected built-in ${role.toUpperCase()} route does not match the active AI configuration.`
            });
        }
        if(!this.#builtInSpeechCapability(role,providerId)){
            return completeValue({
                available:false,
                code:providerId==='LOCAL_SPEACH'
                    ?'AI_NATIVE_LOCAL_REQUIRED'
                    :'AI_PROVIDER_NOT_CONFIGURED',
                message:providerId==='LOCAL_SPEACH'
                    ?`Local ${role.toUpperCase()} requires the capability-gated Arcane API.`
                    :'AI provider is not configured.'
            });
        }
        return completeValue({
            available:true,
            authority:completeValue({
                protocol:AI_MODEL_AUTHORITY_PROTOCOL,
                providerId,
                modelId:selection.modelId,
            })
        });
    }

    #createBuiltInSpeechProvider(role,providerId){
        const runtime=this;
        const localOnly=providerId==='LOCAL_SPEACH';
        const expectedOperation=role==='stt'?'transcribe':'synthesize';
        let state='unloaded';
        let busy=false;
        let nativeWatch=null;
        let nativeRequest=null;

        function continuingNativeSpeechRequest(){
            const selected=nativeWatch?.snapshot?.roles?.[role];
            return role==='stt'&&busy&&nativeRequest?.requestId
                &&nativeRequest.watch===nativeWatch&&!nativeRequest.signal?.aborted
                &&nativeWatch.speech===runtime.#nativeSpeech(providerId,role)
                &&nativeWatch.modelId===runtime.#builtInSpeechModel(role)
                &&nativeWatch.snapshot.status==='ok'&&!nativeWatch.snapshot.closed
                &&selected?.modelId===nativeWatch.modelId
                &&selected.providerId===nativeWatch.engineId
                &&selected.requestId===nativeRequest.requestId
                &&selected.loaded===false
                &&((selected.state==='recovering'&&selected.busy===true)
                    ||selected.state==='error');
        }

        function nativeSpeechReady(){
            if(!nativeWatch
                ||nativeWatch.speech!==runtime.#nativeSpeech(providerId,role)
                ||nativeWatch.modelId!==runtime.#builtInSpeechModel(role)){
                return false;
            }
            const snapshot=nativeWatch.snapshot;
            const selected=snapshot?.roles?.[role];
            if(selected){
                return selected.modelId===nativeWatch.modelId
                    &&selected.providerId===nativeWatch.engineId
                    &&selected.loaded===true
                    &&selected.available===true
                    &&['ready','running'].includes(selected.state);
            }
            // Older fixed-model hosts expose independent health, not engine lifecycle.
            return snapshot?.status==='ok'
                &&nativeWatch.modelId===(role==='stt'?'whisper-small':'kokoro')
                &&snapshot[role==='stt'?'sttEngine':'ttsEngine']
                    ===(role==='stt'?'whisper.cpp':'kokoro-onnx')
                &&snapshot[role==='stt'?'transcriptionAvailable':'synthesisAvailable']===true;
        }

        function nativeSpeechReadinessError(){
            const snapshot=nativeWatch?.snapshot;
            if(nativeWatch?.error){
                return nativeWatch.error;
            }
            if(!snapshot){
                return aiProviderError(
                    'The native speech API returned no readiness status.',
                    'AI_NATIVE_LOCAL_REQUIRED'
                );
            }
            const selected=snapshot.roles?.[role];
            if(selected?.modelId&&selected.modelId!==nativeWatch.modelId){
                return aiProviderError(
                    `The native ${role.toUpperCase()} model differs from the selected AI model.`,
                    'ARCANE_AI_MODEL_AUTHORITY_REQUIRED'
                );
            }
            if(selected?.providerId&&selected.providerId!==nativeWatch.engineId){
                return aiProviderError(
                    `The native ${role.toUpperCase()} engine was replaced.`,
                    'ARCANE_AI_MODEL_AUTHORITY_REQUIRED'
                );
            }
            if(snapshot.closed===true
                ||['closing','closed'].includes(snapshot.status)
                ||['error','unavailable','closed','disposed'].includes(selected?.state)
                ||(!selected&&!nativeSpeechReady())){
                return aiProviderError(
                    `The native ${role.toUpperCase()} model is not ready.`,
                    'ARCANE_AI_ROLE_NOT_READY',
                    selected?.error
                );
            }
            return null;
        }

        function stopNativeSpeechWatch(){
            const previous=nativeWatch;
            nativeWatch=null;
            previous?.unsubscribe?.();
        }

        function waitForNativeSpeech(context){
            stopNativeSpeechWatch();
            const watch={
                speech:runtime.#nativeSpeech(providerId,role),
                modelId:context.selection.modelId,
                engineId:null,
                snapshot:null,
                error:null,
                revision:0,
                unsubscribe:null
            };
            nativeWatch=watch;
            return new Promise(function waitForNativeSpeechState(resolve,reject){
                let settled=false;
                function finish(error){
                    if(settled){
                        return;
                    }
                    settled=true;
                    context.signal?.removeEventListener('abort',cancel);
                    if(error){
                        reject(error);
                    }else{
                        resolve();
                    }
                }
                function cancel(){
                    finish(normalizeAIRequestAbort(context.signal.reason));
                }
                function reportObservationFailure(error){
                    finish(error);
                    arcaneLogging.error('Native speech readiness observation failed.',error);
                }
                function observe(snapshot,error=null){
                    if(nativeWatch!==watch){
                        return;
                    }
                    watch.snapshot=snapshot;
                    watch.error=error;
                    watch.engineId??=snapshot?.roles?.[role]?.providerId??null;
                    if(context.signal?.aborted&&!settled){
                        cancel();
                    }else if(nativeSpeechReady()){
                        finish();
                        nativeRequest?.refreshState?.();
                    }else if(continuingNativeSpeechRequest()){
                        nativeRequest.refreshState?.();
                    }else{
                        const failure=nativeSpeechReadinessError();
                        if(failure){
                            finish(failure);
                        }
                        if(state==='ready'){
                            state='unloaded';
                            runtime.#retainBuiltInSpeechReadiness(
                                runtime.#reconcileBuiltInSpeechReadiness()
                            );
                        }
                    }
                }
                context.signal?.addEventListener('abort',cancel,{once:true});
                try{
                    if(context.signal?.aborted){
                        cancel();
                        return;
                    }
                    if(!is.function(watch.speech?.status)){
                        throw aiProviderError(
                            'The native speech API does not expose readiness status.',
                            'AI_NATIVE_LOCAL_REQUIRED'
                        );
                    }
                    if(is.function(globalThis.Arcane?.events?.on)){
                        watch.unsubscribe=globalThis.Arcane.events.on(
                            'speech.state',
                            function observeNativeSpeechState(snapshot){
                                watch.revision+=1;
                                try{
                                    observe(snapshot);
                                }catch(error){
                                    reportObservationFailure(error);
                                }
                            }
                        );
                    }
                    const revision=watch.revision;
                    Promise.resolve(watch.speech.status()).then(
                        function receiveNativeSpeechStatus(snapshot){
                            if(watch.revision===revision){
                                observe(snapshot);
                            }
                        },
                        function rejectNativeSpeechStatus(error){
                            if(watch.revision===revision){
                                observe(null,error);
                            }
                        }
                    ).catch(reportObservationFailure);
                }catch(error){
                    finish(error);
                }
            });
        }

        function statusBuiltInSpeechProvider(){
            const requestPending=Boolean(continuingNativeSpeechRequest());
            const selected=nativeWatch?.snapshot?.roles?.[role];
            const current=state==='ready'&&!nativeSpeechReady()
                ?requestPending?selected.state:'unloaded':state;
            return completeValue({
                state:current,
                loaded:current==='ready',
                busy,
                requestPending,
                ...(current==='error'?{error:selected.error}:{})
            });
        }

        function assertBuiltInSpeechSelection(selection){
            const inspection=runtime.#builtInSpeechInspection(
                role,
                providerId,
                selection
            );
            if(!inspection.available){
                throw aiProviderError(
                    inspection.message,
                    inspection.code
                );
            }
            return inspection;
        }

        function releaseBuiltInSpeechRequest(){
            busy=false;
            nativeRequest=null;
            if(state==='ready'&&!nativeSpeechReady()){
                state='unloaded';
                stopNativeSpeechWatch();
            }
        }

        return completeValue({
            protocol:AI_PROVIDER_PROTOCOL,
            role,
            id:providerId,
            localOnly,
            catalog:function catalogBuiltInSpeechProvider(){
                const model=runtime.#builtInSpeechModel(role);
                if(runtime.#builtInSpeechService(role)!==providerId||!model){
                    return completeValue([]);
                }
                const defaultVoice=nativeWatch?.snapshot?.roles?.[role]?.defaultVoice??runtime.#builtInSpeechDefaultVoice(
                    role,
                    providerId
                );
                return completeValue([
                    completeValue({
                        id:model,
                        ...(nativeWatch?.snapshot?.roles?.[role]?.speech
                            ?{speech:nativeWatch.snapshot.roles[role].speech}:{}),
                        ...(defaultVoice?{defaultVoice}:{})
                    })
                ]);
            },
            inspect:function inspectBuiltInSpeechProvider(selection,{signal}={}){
                if(signal?.aborted){
                    throw normalizeAIRequestAbort(signal.reason);
                }
                return runtime.#builtInSpeechInspection(role,providerId,selection);
            },
            status:statusBuiltInSpeechProvider,
            ...(role==='stt'?{
                supportsCapture:function supportsNativeCapture(){
                    return nativeWatch?.snapshot?.roles?.stt?.supportsStreaming===true;
                },
                createCapture:function createBuiltInNativeCapture(options={}){
                    if(nativeWatch?.snapshot?.roles?.stt?.supportsStreaming!==true)return null;
                    const capture=createNativeSpeechCapture({
                        ...options,
                        speech:nativeWatch.speech,
                        model:nativeWatch.modelId
                    });
                    const operation={watch:nativeWatch,requestId:null,signal:null};
                    const done=capture.done.finally(function releaseNativeCapture(){
                        if(nativeRequest===operation)releaseBuiltInSpeechRequest();
                    });
                    done.catch(function observeNativeCaptureCompletion(error){
                        if(!isAIRequestAbort(error))arcaneLogging.error('Native transcription capture failed.',error);
                    });
                    return {
                        ...capture,
                        done,
                        start:function startBuiltInNativeCapture(options={}){
                            if(!nativeSpeechReady()||busy){
                                throw aiProviderError('The native transcription model is not ready.','ARCANE_AI_ROLE_NOT_READY');
                            }
                            busy=true;
                            operation.signal=options.signal;
                            nativeRequest=operation;
                            return capture.start(options);
                        }
                    };
                }
            }:{}),
            load:async function loadBuiltInSpeechProvider(context={}){
                if(context.signal?.aborted){
                    throw normalizeAIRequestAbort(context.signal.reason);
                }
                if(state==='disposed'){
                    throw aiProviderError(
                        `The built-in ${role.toUpperCase()} provider is disposed.`,
                        'ARCANE_AI_PROVIDER_DISPOSED'
                    );
                }
                if(busy){
                    throw aiProviderError(
                        `The built-in ${role.toUpperCase()} provider owns an active request.`,
                        'ARCANE_AI_ROLE_BUSY'
                    );
                }
                if(!is.function(context.progress)){
                    throw new TypeError(
                        `Built-in ${role.toUpperCase()} provider load progress must be a function.`
                    );
                }
                const inspection=assertBuiltInSpeechSelection(context.selection);
                state='loading';
                context.progress({
                    phase:'capability',
                    completed:0,
                    total:1,
                    unit:'items',
                    heartbeat:false
                });
                try{
                    await waitForNativeSpeech(context);
                    if(context.signal?.aborted){
                        throw normalizeAIRequestAbort(context.signal.reason);
                    }
                    assertBuiltInSpeechSelection(context.selection);
                    if(!nativeSpeechReady()){
                        throw nativeSpeechReadinessError()??aiProviderError(
                            `The native ${role.toUpperCase()} model lost readiness.`,
                            'ARCANE_AI_ROLE_NOT_READY'
                        );
                    }
                    state='ready';
                    context.progress({
                        phase:'capability',
                        completed:1,
                        total:1,
                        unit:'items',
                        heartbeat:false
                    });
                    return completeValue({
                        authority:inspection.authority,
                        status:statusBuiltInSpeechProvider()
                    });
                }catch(error){
                    state='unloaded';
                    stopNativeSpeechWatch();
                    throw error;
                }
            },
            request:function requestBuiltInSpeechProvider(context={}, {speechStream=null}={}){
                if(context.signal?.aborted){
                    throw normalizeAIRequestAbort(context.signal.reason);
                }
                assertBuiltInSpeechSelection(context.selection);
                const current=statusBuiltInSpeechProvider();
                if(current.state!=='ready'||!current.loaded){
                    throw aiProviderError(
                        `The built-in ${role.toUpperCase()} provider is not ready.`,
                        'ARCANE_AI_ROLE_NOT_READY'
                    );
                }
                if(busy){
                    throw aiProviderError(
                        `The built-in ${role.toUpperCase()} provider owns an active request.`,
                        'ARCANE_AI_ROLE_BUSY'
                    );
                }
                if(context.operation!==expectedOperation){
                    throw aiProviderError(
                        `The built-in ${role.toUpperCase()} provider operation is unsupported.`,
                        'ARCANE_AI_PROVIDER_RUNTIME_INVALID'
                    );
                }
                busy=true;
                const operation=role==='stt'?{
                    requestId:null,watch:nativeWatch,signal:context.signal,
                    refreshState:context.refreshState
                }:null;
                nativeRequest=operation;
                const request=role==='stt'
                    ?runtime.#requestBuiltInSpeechTranscription(
                        context.payload,
                        context.signal,
                        function ownNativeSpeechRequest({requestId}){
                            if(nativeRequest===operation)operation.requestId=requestId;
                        }
                    )
                    :runtime.#requestBuiltInSpeechSynthesis(
                        context.payload,
                        context.signal,
                        speechStream
                    );
                return Promise.resolve(request).finally(releaseBuiltInSpeechRequest);
            },
            unload:function unloadBuiltInSpeechProvider(context={}){
                if(context.signal?.aborted){
                    throw normalizeAIRequestAbort(context.signal.reason);
                }
                if(busy){
                    throw aiProviderError(
                        `The built-in ${role.toUpperCase()} provider still owns an active request.`,
                        'ARCANE_AI_ROLE_BUSY'
                    );
                }
                state='unloaded';
                stopNativeSpeechWatch();
                return statusBuiltInSpeechProvider();
            },
            dispose:function disposeBuiltInSpeechProvider(context={}){
                if(context.signal?.aborted){
                    throw normalizeAIRequestAbort(context.signal.reason);
                }
                if(busy){
                    throw aiProviderError(
                        `The built-in ${role.toUpperCase()} provider still owns an active request.`,
                        'ARCANE_AI_ROLE_BUSY'
                    );
                }
                state='disposed';
                stopNativeSpeechWatch();
                return statusBuiltInSpeechProvider();
            }
        });
    }

    #ensureBuiltInLLMProvider(providerId,operation=null){
        if(operation)this.#assertProviderSelection(operation);
        if(providerId!=='TWIN'&&providerId!=='OLLAMA'){
            return false;
        }
        if(this.#providerRuntime.hasProvider('llm',providerId)){
            return false;
        }
        const provider=this.#createBuiltInLLMProvider(providerId);
        const runtime=this;
        let unregister=null;
        const record={
            provider,
            unregister:function unregisterBuiltInLLMProvider(){
                if(unregister)return unregister();
                if(!runtime.#providerRuntime.ownsProvider('llm',provider))return false;
                return runtime.#providerRuntime.unregister('llm',providerId);
            }
        };
        // Registration can publish a pending route synchronously; its owner must
        // already be visible to a selection accepted by that callback.
        this.#builtInLLMProviders.set(providerId,record);
        try{
            unregister=this.#providerRuntime.register(provider);
        }catch(error){
            if(!this.#providerRuntime.ownsProvider('llm',provider)
                &&this.#builtInLLMProviders.get(providerId)===record){
                this.#builtInLLMProviders.delete(providerId);
            }
            throw error;
        }
        if(operation)this.#assertProviderSelection(operation);
        return true;
    }

    #ensureBuiltInSpeechProvider(role,providerId,operation=null){
        if(operation)this.#assertProviderSelection(operation);
        if(!['stt','tts'].includes(role)||providerId!=='LOCAL_SPEACH'){
            return false;
        }
        if(this.#providerRuntime.hasProvider(role,providerId)){
            return false;
        }
        const provider=this.#createBuiltInSpeechProvider(role,providerId);
        const runtime=this;
        const key=this.#builtInSpeechProviderKey(role,providerId);
        let unregister=null;
        const record={
            role,providerId,provider,
            unregister:function unregisterBuiltInSpeechProvider(){
                if(unregister)return unregister();
                if(!runtime.#providerRuntime.ownsProvider(role,provider))return false;
                return runtime.#providerRuntime.unregister(role,providerId);
            }
        };
        this.#builtInSpeechProviders.set(key,record);
        try{
            unregister=this.#providerRuntime.register(provider);
        }catch(error){
            if(!this.#providerRuntime.ownsProvider(role,provider)
                &&this.#builtInSpeechProviders.get(key)===record){
                this.#builtInSpeechProviders.delete(key);
            }
            throw error;
        }
        if(operation)this.#assertProviderSelection(operation);
        return true;
    }

    #releaseInactiveBuiltInLLMProviders(activeProviderId,operation=null){
        for(const [providerId,record] of this.#builtInLLMProviders){
            if(operation)this.#assertProviderSelection(operation);
            if(providerId===activeProviderId){
                continue;
            }
            if(record.unregister()&&this.#builtInLLMProviders.get(providerId)===record){
                this.#builtInLLMProviders.delete(providerId);
            }
        }
    }

    #releaseInactiveBuiltInSpeechProviders(activeProviders,operation=null){
        const routes=this.#currentSpeechRoutes();
        for(const [key,record] of this.#builtInSpeechProviders){
            if(operation)this.#assertProviderSelection(operation);
            const roleRoutes=routes[record.role];
            if(
                activeProviders[record.role]===record.providerId
                ||roleRoutes?.default?.providerId===record.providerId
                ||roleRoutes?.localOnly?.providerId===record.providerId
            ){
                continue;
            }
            if(record.unregister()){
                record.provider.dispose();
                if(this.#builtInSpeechProviders.get(key)===record){
                    this.#builtInSpeechProviders.delete(key);
                }
            }
        }
    }

    #builtInLLMSelection(localOnly=false){
        const selection=this.#providerRuntime.selection(
            'llm',
            {localOnly}
        );
        if(!selection
            ||!this.#builtInLLMProviders.has(selection.providerId)
            ||selection.providerId!==this.llmService
            ||selection.modelId!==this.model){
            return null;
        }
        return selection;
    }

    #builtInSpeechSelection(role,localOnly=false){
        const selection=this.#providerRuntime.selection(role,{localOnly});
        if(!selection
            ||!this.#builtInSpeechProviders.has(
                this.#builtInSpeechProviderKey(role,selection.providerId)
            )
            ||selection.providerId!==this.#builtInSpeechService(role)
            ||selection.modelId!==this.#builtInSpeechModel(role)){
            return null;
        }
        return selection;
    }

    #retainBuiltInLLMReadiness(operation){
        this.#builtInLLMReadiness=Promise.resolve(operation).catch(
            function retainBuiltInLLMReadinessFailure(){
                return null;
            }
        );
        return this.#builtInLLMReadiness;
    }

    #retainBuiltInSpeechReadiness(operation){
        this.#builtInSpeechReadiness=Promise.resolve(operation).catch(
            function retainBuiltInSpeechReadinessFailure(){
                return null;
            }
        );
        return this.#builtInSpeechReadiness;
    }

    #beginProviderSelection({signal,startLanguageModel},deferSupersession=false){
        const previous=this.#providerSelectionOperation;
        const controller=new AbortController();
        const operation={
            generation:++this.#providerSelectionGeneration,
            controller,
            startLanguageModel,
            previous:deferSupersession?previous:null,
            restorePrevious:deferSupersession,
            committed:false,
            settled:false,
            detachSignal:function detachAISelectionSignal(){
                signal?.removeEventListener('abort',forwardAbort);
            }
        };
        function forwardAbort(){
            controller.abort(signal.reason);
        }
        this.#providerSelectionOperation=operation;
        signal?.addEventListener('abort',forwardAbort,{once:true});
        if(signal?.aborted)forwardAbort();
        if(!deferSupersession)this.#supersedeProviderSelection(previous);
        return operation;
    }

    #supersedeProviderSelection(previous){
        for(let operation=previous;operation;operation=operation.previous){
            operation.detachSignal();
            if(!operation.settled){
                operation.controller.abort(aiProviderError(
                    'AI provider selection was superseded.',
                    'ARCANE_AI_OPERATION_SUPERSEDED'
                ));
            }
        }
    }

    #assertProviderSelection(operation,allowAborted=false){
        if(operation.generation!==this.#providerSelectionOperation?.generation){
            throw aiProviderError(
                'AI provider selection was superseded.',
                'ARCANE_AI_OPERATION_SUPERSEDED'
            );
        }
        if(!allowAborted&&operation.controller.signal.aborted){
            throw normalizeAIRequestAbort(operation.controller.signal.reason);
        }
    }

    #commitProviderSelection(operation,tuple){
        // Configuration already committed its routes before notifying listeners.
        // Keep its tuple together even when that notification aborts this caller;
        // a newer owner alone prevents this continuation from applying the tuple.
        this.#assertProviderSelection(operation,true);
        this.#applyPreferenceTuple(tuple);
        operation.committed=true;
        const previous=operation.previous;
        operation.previous=null;
        this.#supersedeProviderSelection(previous);
        this.#assertProviderSelection(operation);
    }

    #finishProviderSelection(operation){
        if(operation.restorePrevious&&!operation.committed
            &&this.#providerSelectionOperation===operation){
            this.#providerSelectionOperation=operation.previous;
        }
        operation.previous=null;
        operation.settled=true;
        operation.detachSignal();
    }

    #reconcileBuiltInLLMReadiness(operation=this.#providerSelectionOperation){
        if(operation&&(
            operation!==this.#providerSelectionOperation
            ||!operation.committed
        )){
            return Promise.resolve(this.#providerRuntime.status('llm'));
        }
        const selection=this.#builtInLLMSelection(false);
        if(!selection){
            return Promise.resolve(this.#providerRuntime.status('llm'));
        }
        const status=this.#providerRuntime.status('llm');
        const provider=this.#builtInLLMProviders.get(selection.providerId)?.provider;
        if(selection.providerId==='OLLAMA'
            &&provider?.status().loaded!==true
            &&(status.loaded===true||status.busy===true)){
            return this.#providerRuntime.unload('llm');
        }
        if(this.#builtInLLMCapability(selection.providerId)){
            if(operation?.startLanguageModel===false
                ||operation?.controller.signal.aborted
                ||(status.state==='ready'&&status.loaded===true)){
                return Promise.resolve(status);
            }
            return this.#providerRuntime.load('llm',{
                signal:operation?.controller.signal??null
            });
        }
        if(status.loaded===true
            ||status.busy===true
            ||status.state==='loading'
            ||status.state==='unloading'){
            return this.#providerRuntime.unload('llm');
        }
        return Promise.resolve(status);
    }

    #reconcileBuiltInSpeechReadiness(){
        if(this.#builtInSpeechProviders.size===0){
            return Promise.resolve([]);
        }
        const runtime=this;
        return Promise.all(['stt','tts'].map(function reconcileBuiltInSpeechRole(role){
            const selection=runtime.#builtInSpeechSelection(role,false);
            if(!selection){
                return runtime.#providerRuntime.status(role);
            }
            const status=runtime.#providerRuntime.status(role);
            const record=runtime.#builtInSpeechProviders.get(
                runtime.#builtInSpeechProviderKey(role,selection.providerId)
            );
            const providerStatus=record?.provider.status();
            if(runtime.#builtInSpeechCapability(role,selection.providerId)
                &&(!(status.loaded===true||status.busy===true)
                    ||providerStatus?.loaded===true||providerStatus?.requestPending===true)){
                return status;
            }
            if(status.loaded===true
                ||status.busy===true
                ||status.state==='loading'
                ||status.state==='unloading'){
                return runtime.#providerRuntime.unload(role);
            }
            return status;
        }));
    }

    get configured(){
        if(this.#usesProviderRuntime('llm',this.llmService)){
            if(this.#builtInLLMSelection(false)
                &&!this.#builtInLLMCapability(this.llmService)){
                return false;
            }
            const state=this.#providerRuntime.status('llm');
            return state.state==='ready'&&state.loaded===true;
        }
        if(this.llmService==='OLLAMA'){
            return Boolean(this.model)&&Boolean(this.#nativeOllama());
        }

        return this.llmService==='TWIN'
            &&Boolean(this.model)
            &&Boolean(this.license);
    }

    #hasRegisteredCloudSpeechProvider(role){
        const configured=this.#configuredSpeechProviders.get(role);
        if(configured?.provider?.localOnly===false){
            return true;
        }
        return this.#providerRuntime.catalog(role).some(
            entry=>entry.providerId!=='LOCAL_SPEACH'
                &&entry.localOnly===false
                &&is.array(entry.models)
                &&entry.models.length>0
        );
    }

    #syncSpeechPreferenceFromProviderRuntime(role='tts'){
        const selection=this.#providerRuntime.selection(role);
        if(!selection){
            return false;
        }
        if(role==='tts'
            &&selection.providerId!==this.ttsService){
            this.#applySpeechPreferenceTuple(
                this.#tupleFromSpeechProviderRoutes(this.#currentSpeechRoutes())
            );
            this.#releaseInactiveBuiltInSpeechProviders({
                stt:this.sttService,
                tts:selection.providerId
            });
            return true;
        }
        if(role==='stt'
            &&selection.providerId!==this.sttService){
            this.#applySpeechPreferenceTuple(
                this.#tupleFromSpeechProviderRoutes(this.#currentSpeechRoutes())
            );
            this.#releaseInactiveBuiltInSpeechProviders({
                stt:selection.providerId,
                tts:this.ttsService
            });
            return true;
        }
        return false;
    }

    #assertServiceConfigured(service=this.llmService,role='llm'){
        if(this.#usesProviderRuntime(role,service)){
            this.#syncSpeechPreferenceFromProviderRuntime(role);
            const activeService=role==='llm'
                ?this.llmService
                :this.#builtInSpeechService(role);
            const internal=role==='llm'
                ?this.#builtInLLMSelection(false)
                :this.#builtInSpeechSelection(role,false);
            const internalAvailable=!internal
                ||(role==='llm'
                    ?this.#builtInLLMCapability(internal.providerId)
                    :this.#builtInSpeechCapability(role,internal.providerId));
            if(!internalAvailable){
                if(role==='tts'
                    &&internal?.providerId==='LOCAL_SPEACH'
                    &&this.#hasRegisteredCloudSpeechProvider('tts')){
                    return true;
                }
                const inspection=role==='llm'
                    ?this.#builtInLLMInspection(internal.providerId,internal)
                    :this.#builtInSpeechInspection(
                        role,
                        internal.providerId,
                        internal
                    );
                throw aiProviderError(
                    inspection.message,
                    inspection.code
                );
            }
            return true;
        }
        if(service==='OLLAMA'){
            if(role==='llm'&&this.#nativeOllama()){
                return true;
            }

            const error=new Error(
                'Local AI requires the capability-gated Arcane API.'
            );
            error.code='AI_NATIVE_LOCAL_REQUIRED';
            throw error;
        }
        if(service==='LOCAL_SPEACH'){
            if(this.#nativeSpeech(service,role)){
                return true;
            }
            if(role==='tts'&&this.#hasRegisteredCloudSpeechProvider('tts')){
                return true;
            }

            const error=new Error(
                `Local ${role.toUpperCase()} requires the capability-gated Arcane API.`
            );
            error.code='AI_NATIVE_LOCAL_REQUIRED';
            throw error;
        }

        if(service==='TWIN'&&role==='llm'&&Boolean(this.twinKey)){
            return true;
        }

        const error=new Error('AI provider is not configured.');
        error.code='AI_PROVIDER_NOT_CONFIGURED';
        throw error;
    }

    #usesProviderRuntime(role,service){
        return Boolean(this.#providerRuntime.selection(role));
    }

    #shouldUseProviderRuntime(role,service,localOnly=false){
        // Built-in adapters publish lifecycle without replacing established
        // public transport callbacks or their cancellation behavior.
        if(role==='llm'&&this.#builtInLLMSelection(localOnly)){
            return false;
        }
        if(!localOnly){
            return this.#usesProviderRuntime(role,service);
        }
        const selection=this.#providerRuntime.selection(
            role,
            {localOnly:true}
        );
        return Boolean(selection);
    }

    #hasLocalRoute(role,service){
        const selection=this.#providerRuntime.selection(
            role,
            {localOnly:true}
        );
        if(selection){
            return selection.localOnly===true;
        }
        if(this.#providerRuntime.selection(role)){
            return false;
        }
        return role==='llm'&&service==='OLLAMA';
    }

    audioMessageChunks='';
    #markdownSpeech=new MarkdownSpeech();
    #streamSpeechOptions=null;
    sourceNodes=[];
    isSpeaking=false;
    audioContext=null;
    currentSpeechJob=null;
    speechGeneration=0;
    speechJobs=[];
    speechAwaitingGesture=false;
    speechPlaybackStarting=false;
    speechResumeAttempt=0;
    speechResumePending=false;
    speechScheduleGeneration=0;
    speechScheduleContext=null;
    speechScheduleTime=0;
    speechUnlockHandler=null;

    #nextPreferenceTuple(values){
        const current=this.#preferenceTuple;
        const next=values.map(function normalizeAIPreference(value,index){
            if(value===undefined||value===null||value===''){
                return current[index];
            }
            if(!is.string(value)||value.trim()!==value||!value){
                throw new TypeError('AI preferences must be nonempty trimmed strings.');
            }
            return value;
        });
        return completeValue(next);
    }

    #assertValidProviderTuple(tuple){
        if(tuple[0]==='OLLAMA'){
            const mappedModel=tuple[3]==='TWIN'?null:this.#models[tuple[3]];
            if(!mappedModel&&!normalizeOllamaModelIdentifier(tuple[3])){
                const error=new TypeError('The Ollama model preference is invalid.');
                error.code='AI_MODEL_INVALID';
                throw error;
            }
        }
    }

    #assertDeviceSpeechConfiguration(configuration){
        for(const routeName of ['default','localOnly']){
            const selection=configuration?.stt?.[routeName];
            const liveCapture=selection
                &&this.#providerRuntime.supportsTranscriptionCapture(selection.providerId);
            if(selection&&selection.localOnly!==true&&!liveCapture){
                const error=new TypeError('Speech recognition requires an on-device or explicitly selected live-capture provider.');
                error.code='AI_STT_DEVICE_ONLY';
                throw error;
            }
        }
    }

    #normalizedLLMModel(service,model){
        if(service==='OLLAMA'){
            const mappedModel=model==='TWIN'?null:this.#models[model];
            return mappedModel
                ||normalizeOllamaModelIdentifier(model)
                ||model;
        }
        if(service==='TWIN'){
            return model==='TWIN'?this.#models.TWIN:model;
        }
        return model;
    }

    #applyPreferenceTuple(tuple){
        const [
            llmService,
            sttService,
            ttsService,
            model,
            modelTTS,
            modelSTT
        ]=tuple;
        const normalizedLLMModel=this.#normalizedLLMModel(
            llmService,
            model
        );
        this.llmService=llmService;
        this.sttService=sttService;
        this.ttsService=ttsService;
        this.model=normalizedLLMModel;
        this.modelTTS=this.#ttsModels[modelTTS]||modelTTS;
        this.modelSTT=this.#sttModels[modelSTT]||modelSTT;
        this.reasoningEffort='';
        this.#preferenceTuple=completeValue(tuple.slice());
    }

    #applySpeechPreferenceTuple(tuple){
        this.sttService=tuple[1];
        this.ttsService=tuple[2];
        this.modelTTS=this.#ttsModels[tuple[4]]||tuple[4];
        this.modelSTT=this.#sttModels[tuple[5]]||tuple[5];
        this.#preferenceTuple=completeValue(tuple.slice());
    }

    #tupleFromProviderRoutes(selections){
        const llm=selections.llm.default;
        const stt=selections.stt.default;
        const tts=selections.tts.default;
        return completeValue([
            llm?.providerId||'',
            stt?.providerId||'',
            tts?.providerId||'',
            llm?.modelId||'',
            tts?.modelId||'',
            stt?.modelId||''
        ]);
    }

    #tupleFromSpeechProviderRoutes(selections){
        const current=this.#preferenceTuple;
        const stt=selections.stt.default;
        const tts=selections.tts.default;
        return completeValue([
            current[0],
            stt?.providerId||'',
            tts?.providerId||'',
            current[3],
            tts?.modelId||'',
            stt?.modelId||''
        ]);
    }

    #routesFromPreferenceTuple(tuple){
        const roles={
            llm:[
                tuple[0],
                this.#normalizedLLMModel(tuple[0],tuple[3])
            ],
            stt:[tuple[1],this.#sttModels[tuple[5]]||tuple[5]],
            tts:[tuple[2],this.#ttsModels[tuple[4]]||tuple[4]]
        };
        const selections={};
        for(const role of ['llm','stt','tts']){
            const [providerId,modelId]=roles[role];
            const identity=providerId&&modelId
                ?this.#providerRuntime.providerIdentity(role,providerId)
                :null;
            const pendingExternalRoute=Boolean(
                providerId
                &&modelId
                &&!BUILT_IN_AI_SERVICES.has(providerId)
            );
            if(!identity&&!pendingExternalRoute){
                selections[role]={default:null,localOnly:null};
                continue;
            }
            const selection={
                providerId,
                modelId,
                localOnly:identity?.localOnly??null
            };
            selections[role]={
                default:selection,
                localOnly:identity?.localOnly===true
                    ?{...selection,localOnly:true}
                    :null
            };
        }
        return selections;
    }

    #assertRegisteredBuiltInRoutes(selections){
        for(const role of ['llm','stt','tts']){
            for(const routeName of ['default','localOnly']){
                const selection=selections?.[role]?.[routeName];
                if(selection
                    &&BUILT_IN_AI_SERVICES.has(selection.providerId)
                    &&!this.#providerRuntime.hasProvider(role,selection.providerId)){
                    const error=new Error(
                        `Built-in AI provider ${selection.providerId} requires an explicit ${role} adapter before routing.`
                    );
                    error.code='ARCANE_AI_PROVIDER_UNAVAILABLE';
                    throw error;
                }
            }
        }
    }

    async #unloadProviderRolesForTransition(operation){
        const runtime=this;
        const settlements=await Promise.allSettled(
            ['llm','stt','tts'].map(async function unloadPreviousAIProviderRole(role){
                runtime.#assertProviderSelection(operation);
                // Accepted cleanup owns completion independently of page cancellation.
                return runtime.#providerRuntime.unload(role);
            })
        );
        const failure=settlements.find(function findAITransitionCleanupFailure(result){
            return result.status==='rejected';
        });
        if(failure){
            throw failure.reason;
        }
    }

    async #unloadSpeechProviderRolesForTransition(
        signal=null,
        expectedProviders=null,
        roles=['stt','tts']
    ){
        const runtime=this;
        const settlements=await Promise.allSettled(
            roles.map(async function unloadSpeechProviderRole(role){
                if(expectedProviders?.[role]
                    &&!runtime.#providerRuntime.ownsProvider(
                        role,
                        expectedProviders[role]
                    )){
                    throw runtime.#browserSpeechProviderRouteOwnershipError(
                        `The ${role} browser speech provider identity changed before unload.`
                    );
                }
                return role==='tts'
                    ?runtime.#providerRuntime.setSpeechMuted(true)
                    :runtime.#providerRuntime.unload(role,{signal});
            })
        );
        const failure=settlements.find(function findAISpeechTransitionCleanupFailure(result){
            return result.status==='rejected';
        });
        if(failure){
            throw failure.reason;
        }
    }

    // Set models to be used by the AI. 
    // Note: Only those that are defined are set.
    setAI(
        llmService,
        sttService,
        ttsService,
        model,
        modelTTS,
        modelSTT,
        options
    ) {
        if (
            !(
                llmService ||
                sttService ||
                ttsService ||
                model ||
                modelTTS ||
                modelSTT
            )
        ) {
            return false;
        }
        const tuple=this.#nextPreferenceTuple([
            llmService,
            sttService,
            ttsService,
            model,
            modelTTS,
            modelSTT
        ]);
        return this.#configurePreferenceTuple(tuple,options);
    }

    #configurePreferenceTuple(tuple,options){
        this.#assertValidProviderTuple(tuple);
        this.#assertSynchronousBrowserSpeechSupersession('AI.setAI');
        const normalized=normalizeAISelectionOptions(options);
        const operation=this.#beginProviderSelection(normalized,true);
        try{
            this.#assertProviderSelection(operation);
            this.#ensureBuiltInLLMProvider(tuple[0],operation);
            this.#ensureBuiltInSpeechProvider('stt',tuple[1],operation);
            this.#ensureBuiltInSpeechProvider('tts',tuple[2],operation);
            this.#providerRuntime.configure(this.#routesFromPreferenceTuple(tuple));
            this.#commitProviderSelection(operation,tuple);
            this.#invalidateSpeechControl();
            this.#assertProviderSelection(operation);
            this.#releaseInactiveBuiltInLLMProviders(tuple[0],operation);
            this.#assertProviderSelection(operation);
            this.#releaseInactiveBuiltInSpeechProviders({
                stt:tuple[1],
                tts:tuple[2]
            },operation);
            this.#assertProviderSelection(operation);
            const runtime=this;
            this.#retainBuiltInLLMReadiness(
                this.#reconcileBuiltInLLMReadiness(operation).finally(
                    function settleAISelectionReadiness(){
                        runtime.#finishProviderSelection(operation);
                    }
                )
            );
            this.#assertProviderSelection(operation);
            this.#retainBuiltInSpeechReadiness(
                this.#reconcileBuiltInSpeechReadiness()
            );
            return true;
        }catch(error){
            this.#finishProviderSelection(operation);
            throw error;
        }
    }

    configureProviders(selections,options){
        const prepared=this.#providerRuntime.validateConfiguration(selections);
        this.#assertDeviceSpeechConfiguration(prepared);
        this.#assertSynchronousBrowserSpeechSupersession('AI.configureProviders');
        const normalized=normalizeAISelectionOptions(options);
        const operation=this.#beginProviderSelection(normalized,true);
        try{
            this.#assertProviderSelection(operation);
            this.#ensureBuiltInLLMProvider(prepared.llm.default?.providerId,operation);
            this.#ensureBuiltInSpeechProvider('stt',prepared.stt.default?.providerId,operation);
            this.#ensureBuiltInSpeechProvider('tts',prepared.tts.default?.providerId,operation);
            this.#assertRegisteredBuiltInRoutes(prepared);
            const configured=this.#providerRuntime.configure(prepared);
            this.#commitProviderSelection(operation,this.#tupleFromProviderRoutes(configured));
            this.#invalidateSpeechControl();
            this.#assertProviderSelection(operation);
            this.#releaseInactiveBuiltInLLMProviders(configured.llm.default?.providerId,operation);
            this.#assertProviderSelection(operation);
            this.#releaseInactiveBuiltInSpeechProviders({
                stt:configured.stt.default?.providerId,
                tts:configured.tts.default?.providerId
            },operation);
            this.#assertProviderSelection(operation);
            const runtime=this;
            this.#retainBuiltInLLMReadiness(
                this.#reconcileBuiltInLLMReadiness(operation).finally(
                    function settleAIProviderConfigurationReadiness(){
                        runtime.#finishProviderSelection(operation);
                    }
                )
            );
            this.#assertProviderSelection(operation);
            this.#retainBuiltInSpeechReadiness(
                this.#reconcileBuiltInSpeechReadiness()
            );
            return configured;
        }catch(error){
            this.#finishProviderSelection(operation);
            throw error;
        }
    }

    configureSpeechProviders(selections){
        this.#traceSpeech('configureSpeechProviders.call',{selections});
        const prepared=this.#providerRuntime.validateSpeechConfiguration(selections);
        this.#assertDeviceSpeechConfiguration(prepared);
        this.#assertSynchronousBrowserSpeechSupersession(
            'AI.configureSpeechProviders'
        );
        this.#ensureBuiltInSpeechProvider(
            'stt',
            prepared.stt.default?.providerId
        );
        this.#ensureBuiltInSpeechProvider(
            'tts',
            prepared.tts.default?.providerId
        );
        this.#assertRegisteredBuiltInRoutes(prepared);
        const configured=this.#providerRuntime.configureSpeech(prepared);
        this.#invalidateSpeechControl();
        this.#applySpeechPreferenceTuple(
            this.#tupleFromSpeechProviderRoutes(configured)
        );
        this.#releaseInactiveBuiltInSpeechProviders({
            stt:configured.stt.default?.providerId,
            tts:configured.tts.default?.providerId
        });
        this.#retainBuiltInSpeechReadiness(
            this.#reconcileBuiltInSpeechReadiness()
        );
        this.muted=true;
        this.stopAudio();
        this.#traceSpeech('configureSpeechProviders.result',{configured});
        return configured;
    }

    async transitionAI(
        llmService,
        sttService,
        ttsService,
        model,
        modelTTS,
        modelSTT,
        options
    ){
        const tuple=this.#nextPreferenceTuple([
            llmService,
            sttService,
            ttsService,
            model,
            modelTTS,
            modelSTT
        ]);
        this.#assertValidProviderTuple(tuple);
        const operation=this.#beginProviderSelection(normalizeAISelectionOptions(options));
        try{
            this.#assertProviderSelection(operation);
            await this.#supersedeBrowserSpeechForRouteChange(operation);
            this.#assertProviderSelection(operation);
            this.#invalidateSpeechControl();
            await this.#unloadProviderRolesForTransition(operation);
            this.#assertProviderSelection(operation);
            this.#ensureBuiltInLLMProvider(tuple[0],operation);
            this.#ensureBuiltInSpeechProvider('stt',tuple[1],operation);
            this.#ensureBuiltInSpeechProvider('tts',tuple[2],operation);
            this.#assertProviderSelection(operation);
            this.#providerRuntime.configure(this.#routesFromPreferenceTuple(tuple));
            this.#commitProviderSelection(operation,tuple);
            this.#releaseInactiveBuiltInLLMProviders(tuple[0],operation);
            this.#assertProviderSelection(operation);
            this.#releaseInactiveBuiltInSpeechProviders({
                stt:tuple[1],
                tts:tuple[2]
            },operation);
            this.#assertProviderSelection(operation);
            await this.#reconcileBuiltInLLMReadiness(operation);
            this.#assertProviderSelection(operation);
            await this.#reconcileBuiltInSpeechReadiness();
            this.#assertProviderSelection(operation);
            return this.#providerRuntime.status();
        }finally{
            this.#finishProviderSelection(operation);
        }
    }

    async transitionProviders(selections,options){
        const prepared=this.#providerRuntime.validateConfiguration(selections);
        this.#assertDeviceSpeechConfiguration(prepared);
        const operation=this.#beginProviderSelection(normalizeAISelectionOptions(options));
        try{
            this.#assertProviderSelection(operation);
            await this.#supersedeBrowserSpeechForRouteChange(operation);
            this.#assertProviderSelection(operation);
            this.#invalidateSpeechControl();
            await this.#unloadProviderRolesForTransition(operation);
            this.#assertProviderSelection(operation);
            this.#ensureBuiltInLLMProvider(prepared.llm.default?.providerId,operation);
            this.#ensureBuiltInSpeechProvider('stt',prepared.stt.default?.providerId,operation);
            this.#ensureBuiltInSpeechProvider('tts',prepared.tts.default?.providerId,operation);
            this.#assertRegisteredBuiltInRoutes(prepared);
            this.#assertProviderSelection(operation);
            const configured=this.#providerRuntime.configure(prepared);
            this.#commitProviderSelection(operation,this.#tupleFromProviderRoutes(configured));
            this.#releaseInactiveBuiltInLLMProviders(configured.llm.default?.providerId,operation);
            this.#assertProviderSelection(operation);
            this.#releaseInactiveBuiltInSpeechProviders({
                stt:configured.stt.default?.providerId,
                tts:configured.tts.default?.providerId
            },operation);
            this.#assertProviderSelection(operation);
            await this.#reconcileBuiltInLLMReadiness(operation);
            this.#assertProviderSelection(operation);
            await this.#reconcileBuiltInSpeechReadiness();
            this.#assertProviderSelection(operation);
            return configured;
        }finally{
            this.#finishProviderSelection(operation);
        }
    }

    async transitionSpeechProviders(selections){
        this.#traceSpeech('transitionSpeechProviders.call',{selections});
        const prepared=this.#providerRuntime.validateSpeechConfiguration(selections);
        this.#assertDeviceSpeechConfiguration(prepared);
        await this.#supersedeBrowserSpeechForRouteChange();
        this.#invalidateSpeechControl();
        await this.#unloadSpeechProviderRolesForTransition();
        this.#ensureBuiltInSpeechProvider(
            'stt',
            prepared.stt.default?.providerId
        );
        this.#ensureBuiltInSpeechProvider(
            'tts',
            prepared.tts.default?.providerId
        );
        this.#assertRegisteredBuiltInRoutes(prepared);
        const configured=this.#providerRuntime.configureSpeech(prepared);
        this.#applySpeechPreferenceTuple(
            this.#tupleFromSpeechProviderRoutes(configured)
        );
        this.#releaseInactiveBuiltInSpeechProviders({
            stt:configured.stt.default?.providerId,
            tts:configured.tts.default?.providerId
        });
        await this.#reconcileBuiltInSpeechReadiness();
        this.muted=true;
        this.#traceSpeech('transitionSpeechProviders.result',{configured});
        return configured;
    }

    #browserSpeechOperationId(action){
        this.#browserSpeechOperationSequence=
            is.bigint(this.#browserSpeechOperationSequence)
                ? this.#browserSpeechOperationSequence+1n
                : this.#browserSpeechOperationSequence===Number.MAX_SAFE_INTEGER
                    ? BigInt(this.#browserSpeechOperationSequence)+1n
                    : this.#browserSpeechOperationSequence+1;
        return `${this.#events.instanceId}:${action}:${this.#browserSpeechOperationSequence.toString(36)}`;
    }

    #browserSpeechAbortError(controller,generation,{committed=false}={}){
        const reason=controller.signal.reason;
        if(reason?.code===AI_BROWSER_SPEECH_ERROR_CODES.configurationSuperseded){
            if(Boolean(reason.committed)===committed)return reason;
            return aiBrowserSpeechError(
                reason.code,
                reason.reason||AI_BROWSER_SPEECH_REASONS.configurationReplaced,
                reason.message
                    ||'The browser speech configuration was superseded.',
                reason,
                {committed,name:'AbortError'}
            );
        }
        if(generation!==this.#browserSpeechGeneration){
            return aiBrowserSpeechError(
                AI_BROWSER_SPEECH_ERROR_CODES.configurationSuperseded,
                AI_BROWSER_SPEECH_REASONS.configurationReplaced,
                'The browser speech configuration was replaced by a newer configuration.',
                controller.signal.reason,
                {committed,name:'AbortError'}
            );
        }
        return aiBrowserSpeechError(
            AI_BROWSER_SPEECH_ERROR_CODES.configurationCancelled,
            AI_BROWSER_SPEECH_REASONS.configurationCancelled,
            'The browser speech configuration was cancelled.',
            reason,
            {committed,name:'AbortError'}
        );
    }

    #assertBrowserSpeechOperation(controller,generation,{committed=false}={}){
        if(generation!==this.#browserSpeechGeneration||controller.signal.aborted){
            throw this.#browserSpeechAbortError(
                controller,
                generation,
                {committed}
            );
        }
    }

    #hasActiveSpeechControlOrAudio(){
        return Boolean(
            this.ttsService
            ||this.#providerRuntime.selection('tts')
            ||this.#configuredSpeechProviders.size>0
            ||this.#browserSpeechConfigurationRecord
            ||!this.muted
            ||this.isSpeaking
            ||this.speechActivationPending
            ||this.currentSpeechJob
            ||this.speechJobs.length>0
            ||this.sourceNodes.length>0
            ||this.audioMessageChunks
            ||this.#streamSpeechOptions
            ||this.#preparedSpeechPlaybacks.size>0
            ||this.#activePreparedSpeechPlayback
            ||this.#nativeSpeechPlaybacks.size>0
            ||this.speechAwaitingGesture
            ||this.speechPlaybackStarting
            ||this.speechResumePending
            ||this.#speechResumeContext
            ||this.speechScheduleContext
            ||this.speechScheduleTime>0
            ||this.speechUnlockHandler
        );
    }

    #invalidateSpeechControl(){
        const shouldStopAudio=this.#hasActiveSpeechControlOrAudio();
        this.#speechControlGeneration+=1;
        this.#speechActivation?.controller.abort();
        this.#speechActivation=null;
        this.muted=true;
        if(shouldStopAudio){
            this.stopAudio();
        }
    }

    #sameBrowserSpeechSelection(left,right){
        if(left===null||right===null)return left===right;
        return Boolean(left&&right)
            &&left.providerId===right.providerId
            &&left.modelId===right.modelId
            &&left.localOnly===right.localOnly;
    }

    #sameBrowserSpeechRoutes(left,right,roles=['stt','tts']){
        return roles.every(role=>
            ['default','localOnly'].every(routeName=>
                this.#sameBrowserSpeechSelection(
                    left?.[role]?.[routeName]??null,
                    right?.[role]?.[routeName]??null
                )
            )
        );
    }

    #browserSpeechRecordOwnsProviders(record){
        if(!record||record.managedRoles.length===0)return false;
        return record.managedRoles.every(role=>{
            if(record.registrationState?.[role]===false)return false;
            return this.#providerRuntime.ownsProvider(
                role,
                record.providers[role]
            );
        });
    }

    #browserSpeechRecordIsActive(record){
        return this.#browserSpeechRecordOwnsProviders(record)
            &&this.#sameBrowserSpeechRoutes(
                this.#currentSpeechRoutes(),
                record.routes,
                record.managedRoles
            );
    }

    #browserSpeechProviderRouteOwnershipError(message){
        return aiBrowserSpeechError(
            AI_BROWSER_SPEECH_ERROR_CODES.providerRouteOwnershipMismatch,
            AI_BROWSER_SPEECH_REASONS.providerRouteOwnershipMismatch,
            message
        );
    }

    #browserSpeechReplacementBoundary(previousRecord,roles){
        const expectedProviders={stt:null,tts:null};
        const builtInRecords=[];
        for(const role of roles){
            if(previousRecord?.managedRoles.includes(role)){
                expectedProviders[role]=previousRecord.providers[role];
                continue;
            }
            const selection=this.#providerRuntime.selection(role);
            if(!selection){
                expectedProviders[role]=null;
                continue;
            }
            const configured=this.#configuredSpeechProviders.get(role);
            const record=configured?.providerId===selection.providerId
                ?configured
                :this.#builtInSpeechProviders.get(
                this.#builtInSpeechProviderKey(role,selection.providerId)
            );
            if(!record
                ||!this.#providerRuntime.ownsProvider(role,record.provider)){
                const pendingIdentity=this.#providerRuntime.providerIdentity(
                    role,
                    selection.providerId
                );
                if(pendingIdentity===null&&selection.localOnly===null){
                    expectedProviders[role]=null;
                    continue;
                }
                throw this.#browserSpeechProviderRouteOwnershipError(
                    `The selected ${role} route is not owned by this AI speech configuration.`
                );
            }
            expectedProviders[role]=record.provider;
            builtInRecords.push(record);
        }
        return completeValue({
            expectedProviders:completeValue(expectedProviders),
            builtInRecords:completeValue(builtInRecords)
        });
    }

    async #cleanupRetiredBuiltInSpeechProviders(
        {signal=null,committed=false}={}
    ){
        const failures=[];
        for(const record of [...this.#browserSpeechRetiredBuiltInRecords]){
            try{
                if(this.#providerRuntime.ownsProvider(
                    record.role,
                    record.provider
                )){
                    throw this.#browserSpeechProviderRouteOwnershipError(
                        `The retired ${record.role} built-in speech provider still owns its registry entry.`
                    );
                }
                await record.provider.dispose({role:record.role,signal});
                const key=this.#builtInSpeechProviderKey(
                    record.role,
                    record.providerId
                );
                if(this.#builtInSpeechProviders.get(key)===record){
                    this.#builtInSpeechProviders.delete(key);
                }
                if(this.#configuredSpeechProviders.get(record.role)===record){
                    this.#configuredSpeechProviders.delete(record.role);
                }
                this.#browserSpeechRetiredBuiltInRecords.delete(record);
            }catch(error){
                failures.push(error);
            }
        }
        if(failures.length){
            throw aiBrowserSpeechError(
                AI_BROWSER_SPEECH_ERROR_CODES.providerDisposalRejected,
                AI_BROWSER_SPEECH_REASONS.providerDisposalRejected,
                'The replaced speech providers could not be disposed.',
                failures.length===1
                    ?failures[0]
                    :new AggregateError(
                        failures,
                        'Multiple replaced speech provider disposals were rejected.'
                    ),
                {committed}
            );
        }
        return true;
    }

    #assertSynchronousBrowserSpeechSupersession(method){
        if(!this.#browserSpeechConfigurationRecord
            &&this.#browserSpeechRetiredRecords.size===0
            &&this.#configuredSpeechProviders.size===0){
            return;
        }
        throw aiBrowserSpeechError(
            AI_BROWSER_SPEECH_ERROR_CODES.asyncTransitionRequired,
            AI_BROWSER_SPEECH_REASONS.asyncTransitionRequired,
            `${method} cannot replace SDK-owned speech providers synchronously; use configureSpeechProvider, disposeBrowserSpeech, or an asynchronous transition method.`
        );
    }

    async #supersedeBrowserSpeechForRouteChange(operation=null){
        for(const role of [...this.#configuredSpeechProviders.keys()]){
            if(operation)this.#assertProviderSelection(operation);
            await this.configureSpeechProvider(role,null);
            if(operation)this.#assertProviderSelection(operation);
        }
        if(operation)this.#assertProviderSelection(operation);
        if(!this.#browserSpeechConfigurationRecord
            &&this.#browserSpeechRetiredRecords.size===0){
            return false;
        }
        return this.disposeBrowserSpeech();
    }

    #publishBrowserSpeechEvent(type,normalized,operationId,reason,{descriptor=null,error=null}={}){
        const compatibilityDetail=completeValue({
            configuration:normalized.configuration,
            configurationId:normalized.id,
            ...(descriptor?{descriptor}:{}),
            ...(error?{error}:{}),
            reason
        });
        this.#traceSpeech(type,{operationId,...compatibilityDetail});
        return this.#events.dispatch(
            type,
            compatibilityDetail,
            {
                operationId,
                publicDetail:completeValue({
                    configurationId:normalized.id,
                    ...(descriptor?{descriptor}:{}),
                    ...(is.string(error?.code)?{code:error.code}:{}),
                    reason
                })
            }
        );
    }

    #browserSpeechRoutes(normalized,providers,previousRecord){
        function roleRoutes(provider,catalog){
            const selection=completeValue({
                providerId:provider.id,
                modelId:catalog.id,
                localOnly:true
            });
            return completeValue({default:selection,localOnly:selection});
        }
        const currentRoutes=this.#currentSpeechRoutes();
        const routes={};
        const catalogs={};
        for(const role of ['stt','tts']){
            if(!normalized.roles.includes(role)){
                routes[role]=previousRecord?.managedRoles.includes(role)
                    ?previousRecord.routes[role]
                    :currentRoutes[role];
                catalogs[role]=null;
                continue;
            }
            const catalog=providers[role].catalog();
            if(catalog.length!==1||!is.string(catalog[0]?.id)){
                throw aiBrowserSpeechError(
                    AI_BROWSER_SPEECH_ERROR_CODES.providerConstructionRejected,
                    AI_BROWSER_SPEECH_REASONS.providerConstructionRejected,
                    `The browser speech ${role} provider must expose one admitted model.`
                );
            }
            catalogs[role]=catalog[0];
            routes[role]=roleRoutes(providers[role],catalog[0]);
        }
        return completeValue({
            routes:completeValue(routes),
            catalogs:completeValue(catalogs)
        });
    }

    #browserSpeechDescriptor(normalized,catalogs,previousRecord){
        function roleDescriptor(role,configured,catalog){
            return completeValue({
                role,
                providerId:configured.providerId,
                modelId:catalog.id,
                ...(configured.graph
                    ?{artifactGraphId:catalog.artifactGraphId}
                    :{}),
                offline:configured.offline,
                execution:configured.execution,
                ...(role==='tts'
                    ?{
                        defaultVoice:catalog.defaultVoice
                    }
                    :{})
            });
        }
        const roles={};
        for(const role of ['stt','tts']){
            roles[role]=normalized.roles.includes(role)
                ?roleDescriptor(role,normalized[role],catalogs[role])
                :previousRecord?.descriptor[role]??null;
        }
        return completeValue({
            protocol:AI_BROWSER_SPEECH_CONFIGURATION_PROTOCOL,
            configurationId:normalized.id,
            ...roles
        });
    }

    #browserSpeechConfiguration(normalized,previousRecord){
        if(!previousRecord)return normalized.configuration;
        if(normalized.roles.length===2)return normalized.configuration;
        if(normalized.dbopfs!==previousRecord.dbopfs
            ||normalized.tableName!==previousRecord.tableName){
            throw aiBrowserSpeechError(
                AI_BROWSER_SPEECH_ERROR_CODES.configurationContractMismatch,
                AI_BROWSER_SPEECH_REASONS.configurationContractMismatch,
                'A partial browser speech replacement must retain the active DBOPFS store and tableName.'
            );
        }
        const carriedRoles=previousRecord.managedRoles.filter(
            role=>!normalized.roles.includes(role)
        );
        if(carriedRoles.length===0)return normalized.configuration;
        return completeValue({
            protocol:AI_BROWSER_SPEECH_CONFIGURATION_PROTOCOL,
            id:normalized.id,
            dbopfs:normalized.dbopfs,
            ...(normalized.tableName?{tableName:normalized.tableName}:{}),
            ...(normalized.roles.includes('stt')
                ?{stt:normalized.configuration.stt}
                :previousRecord.managedRoles.includes('stt')
                    ?{stt:previousRecord.configuration.stt}
                    :{}),
            ...(normalized.roles.includes('tts')
                ?{tts:normalized.configuration.tts}
                :previousRecord.managedRoles.includes('tts')
                    ?{tts:previousRecord.configuration.tts}
                    :{})
        });
    }

    #currentSpeechRoutes(){
        return completeValue({
            stt:completeValue({
                default:this.#providerRuntime.selection('stt'),
                localOnly:this.#providerRuntime.selection('stt',{localOnly:true})
            }),
            tts:completeValue({
                default:this.#providerRuntime.selection('tts'),
                localOnly:this.#providerRuntime.selection('tts',{localOnly:true})
            })
        });
    }

    #emptySpeechRoutes(){
        return completeValue({
            stt:completeValue({default:null,localOnly:null}),
            tts:completeValue({default:null,localOnly:null})
        });
    }

    async #browserSpeechModule(){
        if(!this.#browserSpeechModulePromise){
            const runtime=this;
            this.#browserSpeechModulePromise=import(
                'arcane-os/ai/browser-speech'
            ).catch(function clearRejectedBrowserSpeechImport(error){
                runtime.#browserSpeechModulePromise=null;
                throw error;
            });
        }
        return this.#browserSpeechModulePromise;
    }

    #assertBrowserSpeechGraphs(normalized,module){
        for(const role of normalized.roles){
            const configured=normalized[role];
            const graph=configured.graph;
            if(!graph)continue;
            if(graph.protocol!==module.BROWSER_SPEECH_ARTIFACT_GRAPH_PROTOCOL
                ||graph.role!==role
                ||(graph.providerId!==null
                    &&graph.providerId!==undefined
                    &&graph.providerId!==configured.providerId)){
                throw aiBrowserSpeechError(
                    AI_BROWSER_SPEECH_ERROR_CODES.configurationContractMismatch,
                    AI_BROWSER_SPEECH_REASONS.configurationContractMismatch,
                    `AI browser speech ${role}.graph does not match its role, provider, or graph protocol.`
                );
            }
        }
    }

    #browserSpeechCandidate(
        normalized,
        configuration,
        descriptor,
        providers,
        routes,
        previousRecord
    ){
        const configurationByRole={};
        const managedRoles=completeValue(['stt','tts'].filter(role=>
            normalized.roles.includes(role)
            ||previousRecord?.managedRoles.includes(role)
        ));
        for(const role of ['stt','tts']){
            configurationByRole[role]=normalized.roles.includes(role)
                ?normalized.configuration
                :previousRecord?.configurationByRole[role]??null;
        }
        return {
            configuration,
            configurationByRole:completeValue(configurationByRole),
            dbopfs:normalized.dbopfs,
            tableName:normalized.tableName,
            descriptor,
            providers,
            routes,
            managedRoles,
            candidateRoles:normalized.roles,
            unregisters:{stt:null,tts:null},
            registrationState:{stt:false,tts:false},
            retirementState:{stt:false,tts:false}
        };
    }

    #finalizeBrowserSpeechRecord(record){
        record.unregisters=completeValue({...record.unregisters});
        return completeValue(record);
    }

    #browserSpeechRecordFromReplacement(record,replacement){
        return this.#finalizeBrowserSpeechRecord({
            configuration:record.configuration,
            configurationByRole:record.configurationByRole,
            dbopfs:record.dbopfs,
            tableName:record.tableName,
            descriptor:record.descriptor,
            providers:record.providers,
            routes:replacement.routes,
            managedRoles:record.managedRoles,
            candidateRoles:record.candidateRoles,
            unregisters:{
                stt:replacement.unregisters.stt,
                tts:replacement.unregisters.tts
            },
            registrationState:{
                stt:record.managedRoles.includes('stt'),
                tts:record.managedRoles.includes('tts')
            },
            retirementState:{stt:false,tts:false}
        });
    }

    #retireBrowserSpeechRegistration(record,roles=['stt','tts']){
        if(!record)return;
        let retired=false;
        for(const role of roles){
            if(record.registrationState[role]===false)continue;
            record.registrationState[role]=false;
            record.retirementState[role]=true;
            retired=true;
        }
        if(retired)this.#browserSpeechRetiredRecords.add(record);
    }

    #unregisterBrowserSpeechRecord(
        record,
        {roles=['stt','tts'],committed=false}={}
    ){
        const failures=[];
        for(const role of ['tts','stt'].filter(role=>roles.includes(role))){
            if(record.registrationState?.[role]===false)continue;
            const unregister=record.unregisters?.[role];
            if(!is.function(unregister)){
                failures.push(aiBrowserSpeechError(
                    AI_BROWSER_SPEECH_ERROR_CODES.providerUnregistrationRejected,
                    AI_BROWSER_SPEECH_REASONS.providerUnregistrationRejected,
                    `The ${role} browser speech provider ${record.providers[role].id} has no unregister handle.`
                ));
                continue;
            }
            try{
                const removed=unregister();
                if(removed!==true){
                    failures.push(aiBrowserSpeechError(
                        AI_BROWSER_SPEECH_ERROR_CODES.providerUnregistrationRejected,
                        AI_BROWSER_SPEECH_REASONS.providerUnregistrationRejected,
                        `The ${role} browser speech provider ${record.providers[role].id} no longer owns its registry entry.`
                    ));
                    continue;
                }
                if(record.registrationState)record.registrationState[role]=false;
            }catch(error){
                failures.push(error);
            }
        }
        if(failures.length){
            throw aiBrowserSpeechError(
                AI_BROWSER_SPEECH_ERROR_CODES.providerUnregistrationRejected,
                AI_BROWSER_SPEECH_REASONS.providerUnregistrationRejected,
                'The browser speech providers could not be unregistered.',
                failures.length===1
                    ?failures[0]
                    :new AggregateError(
                        failures,
                        'Multiple browser speech provider unregistrations were rejected.'
                    ),
                {committed}
            );
        }
    }

    async #disposeBrowserSpeechProviders(
        record,
        {roles=['stt','tts'],signal=null}={}
    ){
        if(!record)return;
        const disposableRoles=roles.filter(role=>record.providers?.[role]);
        const settlements=await Promise.allSettled(
            disposableRoles.map(function disposeBrowserSpeechProvider(role){
                return record.providers[role].dispose({
                    role,
                    selection:record.routes[role].default,
                    signal
                });
            })
        );
        const failures=settlements
            .filter(result=>result.status==='rejected')
            .map(result=>result.reason);
        if(failures.length){
            throw failures.length===1
                ?failures[0]
                :new AggregateError(
                    failures,
                    'Multiple browser speech provider disposals were rejected.'
                );
        }
    }

    async #cleanupBrowserSpeechRecord(
        record,
        {signal=null,committed=false}={}
    ){
        if(!record)return false;
        const retiredRoles=['stt','tts'].filter(
            role=>record.retirementState?.[role]===true
        );
        const roles=retiredRoles.length?retiredRoles:record.candidateRoles;
        this.#browserSpeechRetiredRecords.add(record);
        this.#unregisterBrowserSpeechRecord(record,{roles,committed});
        try{
            await this.#disposeBrowserSpeechProviders(record,{roles,signal});
        }catch(error){
            throw aiBrowserSpeechError(
                AI_BROWSER_SPEECH_ERROR_CODES.providerDisposalRejected,
                AI_BROWSER_SPEECH_REASONS.providerDisposalRejected,
                'The browser speech providers could not be disposed.',
                error,
                {committed}
            );
        }
        this.#browserSpeechRetiredRecords.delete(record);
        return true;
    }

    async #throwAfterBrowserSpeechCandidateCleanup(record,failure){
        try{
            await this.#cleanupBrowserSpeechRecord(record);
        }catch(cleanupError){
            throw aiBrowserSpeechError(
                cleanupError.code
                    ||AI_BROWSER_SPEECH_ERROR_CODES.providerDisposalRejected,
                cleanupError.reason
                    ||AI_BROWSER_SPEECH_REASONS.providerDisposalRejected,
                'Browser speech candidate cleanup was rejected after configuration rejection.',
                new AggregateError(
                    [failure,cleanupError],
                    'Browser speech configuration and candidate cleanup were both rejected.'
                )
            );
        }
        throw failure;
    }

    async #configureBrowserSpeechOperation(normalized,controller,generation,operationId){
        this.#assertBrowserSpeechOperation(controller,generation);
        const previousRecord=this.#browserSpeechConfigurationRecord;
        if(previousRecord&&!this.#browserSpeechRecordIsActive(previousRecord)){
            throw this.#browserSpeechProviderRouteOwnershipError(
                'The prior browser speech provider or route ownership changed before replacement.'
            );
        }
        const configuration=this.#browserSpeechConfiguration(
            normalized,
            previousRecord
        );
        this.#publishBrowserSpeechEvent(
            AI_BROWSER_SPEECH_EVENT_TYPES.configurationStarted,
            normalized,
            operationId,
            this.#browserSpeechConfigurationRecord
                ?AI_BROWSER_SPEECH_REASONS.configurationReplaced
                :AI_BROWSER_SPEECH_REASONS.configurationAdded
        );
        this.#assertBrowserSpeechOperation(controller,generation);

        let module;
        try{
            module=await this.#browserSpeechModule();
        }catch(error){
            this.#assertBrowserSpeechOperation(controller,generation);
            throw aiBrowserSpeechError(
                AI_BROWSER_SPEECH_ERROR_CODES.moduleImportRejected,
                AI_BROWSER_SPEECH_REASONS.moduleImportRejected,
                'The browser speech SDK module could not be imported.',
                error
            );
        }
        this.#assertBrowserSpeechOperation(controller,generation);
        this.#assertBrowserSpeechGraphs(normalized,module);

        let store;
        try{
            store=module.createDbopfsSpeechArtifactStore({
                dbopfs:normalized.dbopfs,
                ...(normalized.tableName?{tableName:normalized.tableName}:{})
            });
        }catch(error){
            throw aiBrowserSpeechError(
                AI_BROWSER_SPEECH_ERROR_CODES.artifactStoreConstructionRejected,
                AI_BROWSER_SPEECH_REASONS.artifactStoreConstructionRejected,
                'The browser speech artifact store could not be constructed.',
                error
            );
        }

        const candidateProviders={
            stt:previousRecord?.providers.stt??null,
            tts:previousRecord?.providers.tts??null
        };
        for(const role of normalized.roles)candidateProviders[role]=null;
        let providers=null;
        let prepared=null;
        try{
            for(const role of normalized.roles){
                const factory=role==='stt'
                    ?module.createBrowserWhisperProvider
                    :module.createBrowserKokoroProvider;
                const configured=normalized[role];
                candidateProviders[role]=factory({
                    id:configured.providerId,
                    ...(configured.graph
                        ?{graph:configured.graph}
                        :{
                            model:configured.model,
                            runtime:configured.runtime
                        }),
                    store,
                    offline:configured.offline,
                    execution:configured.execution
                });
            }
            providers=completeValue({...candidateProviders});
            prepared=this.#browserSpeechRoutes(
                normalized,
                providers,
                previousRecord
            );
        }catch(error){
            const failure=error?.code===AI_BROWSER_SPEECH_ERROR_CODES.providerConstructionRejected
                ?error
                :aiBrowserSpeechError(
                    AI_BROWSER_SPEECH_ERROR_CODES.providerConstructionRejected,
                    AI_BROWSER_SPEECH_REASONS.providerConstructionRejected,
                    'The browser speech providers could not be constructed.',
                    error
            );
            if(normalized.roles.some(role=>candidateProviders[role])){
                const currentRoutes=this.#currentSpeechRoutes();
                const partialRoutes={};
                for(const role of ['stt','tts']){
                    const provider=candidateProviders[role];
                    const changed=normalized.roles.includes(role);
                    const selection=changed&&provider
                        ?completeValue({
                            providerId:provider.id,
                            modelId:normalized[role].graph?.model.id
                                ??normalized[role].model.id,
                            localOnly:true
                        })
                        :null;
                    partialRoutes[role]=changed
                        ?completeValue({default:selection,localOnly:selection})
                        :previousRecord?.managedRoles.includes(role)
                            ?previousRecord.routes[role]
                            :currentRoutes[role];
                }
                const partial=this.#browserSpeechCandidate(
                    normalized,
                    configuration,
                    null,
                    completeValue({...candidateProviders}),
                    completeValue(partialRoutes),
                    previousRecord
                );
                return this.#throwAfterBrowserSpeechCandidateCleanup(
                    partial,
                    failure
                );
            }
            throw failure;
        }
        const descriptor=this.#browserSpeechDescriptor(
            normalized,
            prepared.catalogs,
            previousRecord
        );
        const candidate=this.#browserSpeechCandidate(
            normalized,
            configuration,
            descriptor,
            providers,
            prepared.routes,
            previousRecord
        );
        let replacementBoundary;
        try{
            replacementBoundary=this.#browserSpeechReplacementBoundary(
                previousRecord,
                normalized.roles
            );
        }catch(error){
            return this.#throwAfterBrowserSpeechCandidateCleanup(
                candidate,
                error
            );
        }
        try{
            await this.#unloadSpeechProviderRolesForTransition(
                controller.signal,
                replacementBoundary.expectedProviders,
                normalized.roles
            );
            this.#assertBrowserSpeechOperation(controller,generation);
        }catch(error){
            return this.#throwAfterBrowserSpeechCandidateCleanup(candidate,error);
        }

        let replacement;
        try{
            if(normalized.roles.length===2){
                replacement=this.#providerRuntime.replaceSpeechProviders({
                    providers,
                    routes:prepared.routes,
                    expectedProviders:replacementBoundary.expectedProviders
                });
            }else{
                const role=normalized.roles[0];
                const roleReplacement=this.#providerRuntime.replaceSpeechProvider(
                    role,
                    {
                        provider:providers[role],
                        routes:prepared.routes[role],
                        expectedProvider:replacementBoundary.expectedProviders[role]
                    }
                );
                replacement=completeValue({
                    routes:prepared.routes,
                    unregisters:completeValue({
                        stt:role==='stt'
                            ?roleReplacement.unregister
                            :previousRecord?.unregisters.stt??null,
                        tts:role==='tts'
                            ?roleReplacement.unregister
                            :previousRecord?.unregisters.tts??null
                    })
                });
            }
        }catch(error){
            const commitFailure=aiBrowserSpeechError(
                AI_BROWSER_SPEECH_ERROR_CODES.routeCommitRejected,
                AI_BROWSER_SPEECH_REASONS.routeCommitRejected,
                'The browser speech provider and route replacement could not be committed.',
                error
            );
            return this.#throwAfterBrowserSpeechCandidateCleanup(
                candidate,
                commitFailure
            );
        }

        const record=this.#browserSpeechRecordFromReplacement(
            candidate,
            replacement
        );
        for(const builtInRecord of replacementBoundary.builtInRecords){
            this.#browserSpeechRetiredBuiltInRecords.add(builtInRecord);
        }
        if(previousRecord){
            this.#retireBrowserSpeechRegistration(
                previousRecord,
                normalized.roles
            );
        }
        this.#browserSpeechConfigurationRecord=record;
        try{
            this.#applySpeechPreferenceTuple(
                this.#tupleFromSpeechProviderRoutes(replacement.routes)
            );
        }catch(error){
            const finalizationFailure=aiBrowserSpeechError(
                AI_BROWSER_SPEECH_ERROR_CODES.routeViewUpdateRejected,
                AI_BROWSER_SPEECH_REASONS.routeViewUpdateRejected,
                'The committed browser speech replacement could not update the AI speech route view.',
                error
            );
            if(!previousRecord
                ||normalized.roles.some(
                    role=>!previousRecord.managedRoles.includes(role)
                )){
                finalizationFailure.committed=true;
                throw finalizationFailure;
            }

            let rollback;
            try{
                if(normalized.roles.length===2){
                    rollback=this.#providerRuntime.replaceSpeechProviders({
                        providers:previousRecord.providers,
                        routes:previousRecord.routes,
                        expectedProviders:record.providers
                    });
                }else{
                    const role=normalized.roles[0];
                    const roleRollback=this.#providerRuntime.replaceSpeechProvider(
                        role,
                        {
                            provider:previousRecord.providers[role],
                            routes:previousRecord.routes[role],
                            expectedProvider:record.providers[role]
                        }
                    );
                    rollback=completeValue({
                        routes:previousRecord.routes,
                        unregisters:completeValue({
                            stt:role==='stt'
                                ?roleRollback.unregister
                                :previousRecord.unregisters.stt,
                            tts:role==='tts'
                                ?roleRollback.unregister
                                :previousRecord.unregisters.tts
                        })
                    });
                }
            }catch(rollbackError){
                const candidateCommitted=this.#browserSpeechRecordIsActive(record);
                if(!candidateCommitted){
                    this.#browserSpeechConfigurationRecord=null;
                    this.#browserSpeechRetiredRecords.add(record);
                }
                throw aiBrowserSpeechError(
                    AI_BROWSER_SPEECH_ERROR_CODES.routeRollbackRejected,
                    AI_BROWSER_SPEECH_REASONS.routeRollbackRejected,
                    'The prior browser speech providers and routes could not be restored after AI speech route view rejection.',
                    new AggregateError(
                        [finalizationFailure,rollbackError],
                        'Browser speech replacement finalization and rollback were both rejected.'
                    ),
                    {committed:candidateCommitted}
                );
            }

            this.#retireBrowserSpeechRegistration(record,normalized.roles);
            const restoredRecord=this.#browserSpeechRecordFromReplacement(
                previousRecord,
                rollback
            );
            this.#browserSpeechRetiredRecords.delete(previousRecord);
            this.#browserSpeechConfigurationRecord=restoredRecord;
            this.#applySpeechPreferenceTuple(
                this.#tupleFromSpeechProviderRoutes(rollback.routes)
            );
            return this.#throwAfterBrowserSpeechCandidateCleanup(
                record,
                finalizationFailure
            );
        }
        this.#assertBrowserSpeechOperation(
            controller,
            generation,
            {committed:true}
        );
        await this.#cleanupRetiredBuiltInSpeechProviders({
            signal:controller.signal,
            committed:true
        });
        this.#assertBrowserSpeechOperation(
            controller,
            generation,
            {committed:true}
        );
        this.#publishBrowserSpeechEvent(
            AI_BROWSER_SPEECH_EVENT_TYPES.configured,
            normalized,
            operationId,
            previousRecord
                ?AI_BROWSER_SPEECH_REASONS.configurationReplaced
                :AI_BROWSER_SPEECH_REASONS.configurationAdded,
            {descriptor}
        );

        for(const retiredRecord of [...this.#browserSpeechRetiredRecords]){
            try{
                await this.#cleanupBrowserSpeechRecord(
                    retiredRecord,
                    {signal:controller.signal,committed:true}
                );
            }catch(error){
                if(error?.committed===true)throw error;
                if(generation!==this.#browserSpeechGeneration
                    ||controller.signal.aborted){
                    throw this.#browserSpeechAbortError(
                        controller,
                        generation,
                        {committed:true}
                    );
                }
                throw error;
            }
        }
        this.#assertBrowserSpeechOperation(
            controller,
            generation,
            {committed:true}
        );
        return descriptor;
    }

    configureSpeechProvider(role,provider,options={}){
        if(role!=='stt'&&role!=='tts'){
            throw new TypeError('AI.configureSpeechProvider requires stt or tts.');
        }
        if(provider!==null&&provider?.role!==role){
            throw new TypeError('The speech provider must implement the selected role.');
        }
        if(role==='stt'&&provider&&provider.localOnly!==true
            &&!is.function(provider.createCapture)){
            const error=new TypeError('Speech recognition requires an on-device or explicitly selected live-capture provider.');
            error.code='AI_STT_DEVICE_ONLY';
            throw error;
        }
        const {modelId,signal,expectedProvider}=options;
        const runtime=this;
        const speechConfiguration=role==='tts'
            ?{generation:this.#speechControlGeneration,promise:null}
            :null;
        if(speechConfiguration)this.#speechProviderConfiguration=speechConfiguration;
        // Use the existing configuration lane. Unlike a replacement of the
        // same browser configuration, a disjoint role must not cancel its peer.
        const scheduled=this.#browserSpeechTransition.then(
            async function configureSelectedSpeechRole(){
                let committed=false;
                let candidateDisposalAttempted=false;
                const alreadyOwned=provider
                    &&runtime.#providerRuntime.ownsProvider(role,provider);
                try{
                    signal?.throwIfAborted();
                    if(expectedProvider!==undefined
                        &&(!runtime.#providerRuntime.ownsProvider(role,expectedProvider)
                            ||runtime.#providerRuntime.selection(role)?.providerId
                                !==expectedProvider?.id)){
                        if(provider&&!alreadyOwned){
                            candidateDisposalAttempted=true;
                            await provider.dispose({role});
                        }
                        return false;
                    }
                    const previousBrowser=runtime.#browserSpeechConfigurationRecord;
                    if(previousBrowser&&!runtime.#browserSpeechRecordIsActive(previousBrowser)){
                        throw runtime.#browserSpeechProviderRouteOwnershipError(
                            'Browser speech ownership changed before single-role replacement.'
                        );
                    }
                    const boundary=runtime.#browserSpeechReplacementBoundary(
                        previousBrowser,[role]
                    );
                    const selectedModelId=provider
                        ?modelId??provider.catalog()[0]?.id
                        :null;
                    if(provider&&!selectedModelId){
                        throw new TypeError('A speech provider model must be selected.');
                    }
                    const selection=provider
                        ?{providerId:provider.id,modelId:selectedModelId,localOnly:provider.localOnly}
                        :null;
                    const routes={
                        default:selection,
                        localOnly:selection?.localOnly===true?selection:null
                    };
                    if(provider===boundary.expectedProviders[role]
                        &&runtime.#sameBrowserSpeechSelection(
                            runtime.#providerRuntime.selection(role),selection
                        )){
                        return selection;
                    }
                    const priorSelection=runtime.#providerRuntime.selection(role);
                    const hydratesPendingSelection=provider
                        &&boundary.expectedProviders[role]===null
                        &&priorSelection?.providerId===provider.id
                        &&priorSelection.modelId===selectedModelId;
                    const preservesNewerActivation=speechConfiguration
                        &&runtime.#speechActivation?.configuration
                        &&runtime.#speechActivation.generation>speechConfiguration.generation;
                    const uncapsDefaultLocalSpeech=Boolean(
                        speechConfiguration
                        &&runtime.#speechActivation?.configuration===speechConfiguration
                        &&priorSelection?.providerId==='LOCAL_SPEACH'
                        &&!runtime.#nativeSpeech('LOCAL_SPEACH','tts')
                    );
                    if(role==='tts'&&!hydratesPendingSelection&&!preservesNewerActivation&&!uncapsDefaultLocalSpeech){
                        runtime.#invalidateSpeechControl();
                    }
                    await runtime.#unloadSpeechProviderRolesForTransition(
                        signal,boundary.expectedProviders,[role]
                    );
                    signal?.throwIfAborted();
                    const replacement=runtime.#providerRuntime.replaceSpeechProvider(
                        role,{
                            provider,routes,
                            expectedProvider:boundary.expectedProviders[role]
                        }
                    );
                    committed=true;
                    if(provider){
                        runtime.#configuredSpeechProviders.set(role,{
                            role,providerId:provider.id,provider,
                            unregister:replacement.unregister
                        });
                    }else{
                        runtime.#configuredSpeechProviders.delete(role);
                    }
                    for(const record of boundary.builtInRecords){
                        if(record.provider!==provider){
                            runtime.#browserSpeechRetiredBuiltInRecords.add(record);
                        }
                    }
                    if(previousBrowser?.managedRoles.includes(role)){
                        const remaining=previousBrowser.managedRoles.filter(
                            function retainOtherSpeechRole(candidate){return candidate!==role;}
                        );
                        runtime.#retireBrowserSpeechRegistration(previousBrowser,[role]);
                        if(remaining.length){
                            const configuration={...previousBrowser.configuration};
                            delete configuration[role];
                            runtime.#browserSpeechConfigurationRecord={
                                ...previousBrowser,
                                configuration,
                                configurationByRole:{...previousBrowser.configurationByRole,[role]:null},
                                descriptor:{...previousBrowser.descriptor,[role]:null},
                                providers:{...previousBrowser.providers,[role]:null},
                                routes:runtime.#currentSpeechRoutes(),
                                managedRoles:remaining,
                                candidateRoles:remaining,
                                unregisters:{...previousBrowser.unregisters,[role]:null},
                                registrationState:{...previousBrowser.registrationState,[role]:false},
                                retirementState:{stt:false,tts:false}
                            };
                        }else{
                            runtime.#browserSpeechConfigurationRecord=null;
                        }
                    }
                    runtime.#applySpeechPreferenceTuple(
                        runtime.#tupleFromSpeechProviderRoutes(runtime.#currentSpeechRoutes())
                    );
                    await runtime.#cleanupRetiredBuiltInSpeechProviders({committed:true});
                    if(previousBrowser?.retirementState[role]){
                        await runtime.#cleanupBrowserSpeechRecord(previousBrowser,{committed:true});
                    }
                    return selection;
                }catch(error){
                    if(committed){
                        const committedError=error instanceof Error
                            ?error
                            :new Error('Speech provider cleanup failed.',{cause:error});
                        committedError.committed=true;
                        throw committedError;
                    }
                    if(role==='tts'&&provider
                        &&runtime.#providerRuntime.selection('tts')?.providerId===provider.id
                        &&!runtime.#providerRuntime.hasProvider('tts',provider.id)
                        &&!(runtime.#speechActivation?.configuration
                            &&runtime.#speechActivation.generation>speechConfiguration.generation)){
                        runtime.#invalidateSpeechControl();
                    }
                    if(provider&&!alreadyOwned&&!candidateDisposalAttempted
                        &&!runtime.#providerRuntime.ownsProvider(role,provider)){
                        try{
                            await provider.dispose({role});
                        }catch(cleanupError){
                            throw new AggregateError(
                                [error,cleanupError],
                                'Speech configuration and candidate disposal failed.'
                            );
                        }
                    }
                    throw error;
                }finally{
                    if(speechConfiguration
                        &&runtime.#speechProviderConfiguration===speechConfiguration){
                        runtime.#speechProviderConfiguration=null;
                    }
                }
            }
        );
        if(speechConfiguration)speechConfiguration.promise=scheduled;
        this.#browserSpeechTransition=scheduled.then(
            function completeSingleSpeechRoleConfiguration(){},
            function retainSingleSpeechRoleConfigurationFailure(){}
        );
        return scheduled;
    }

    configureBrowserSpeech(configuration,options={}){
        this.#traceSpeech('configureBrowserSpeech.call',{configuration,options});
        const normalized=normalizeBrowserSpeechConfiguration(configuration);
        const operation=normalizeBrowserSpeechOperationOptions(
            options,
            'AI.configureBrowserSpeech'
        );
        if(operation.signal?.aborted){
            return Promise.reject(aiBrowserSpeechError(
                AI_BROWSER_SPEECH_ERROR_CODES.configurationCancelled,
                AI_BROWSER_SPEECH_REASONS.configurationCancelled,
                'The browser speech configuration was cancelled before admission.',
                operation.signal.reason,
                {name:'AbortError'}
            ));
        }
        if(this.#browserSpeechConfigurationRecord
            &&normalized.roles.every(role=>
                this.#browserSpeechConfigurationRecord.configurationByRole[role]
                    ===configuration
            )
            &&this.#browserSpeechRecordIsActive(
                this.#browserSpeechConfigurationRecord
            )
            &&this.#browserSpeechRetiredRecords.size===0
            &&!this.#browserSpeechController){
            this.#traceSpeech('configureBrowserSpeech.result',{
                descriptor:this.#browserSpeechConfigurationRecord.descriptor,
                reused:true
            });
            return Promise.resolve(this.#browserSpeechConfigurationRecord.descriptor);
        }
        const operationId=this.#browserSpeechOperationId('configure-browser-speech');
        const generation=++this.#browserSpeechGeneration;
        const superseded=aiBrowserSpeechError(
            AI_BROWSER_SPEECH_ERROR_CODES.configurationSuperseded,
            AI_BROWSER_SPEECH_REASONS.configurationReplaced,
            'The browser speech configuration was replaced by a newer configuration.',
            undefined,
            {name:'AbortError'}
        );
        this.#browserSpeechController?.abort(superseded);
        if(normalized.roles.includes('tts'))this.#invalidateSpeechControl();
        const controller=new AbortController();
        this.#browserSpeechController=controller;
        this.#browserSpeechControllerRoles=normalized.roles;
        const forwardAbort=function cancelBrowserSpeechConfiguration(){
            if(!controller.signal.aborted)controller.abort(operation.signal.reason);
        };
        if(operation.signal?.aborted)forwardAbort();
        else operation.signal?.addEventListener('abort',forwardAbort,{once:true});
        const runtime=this;
        const scheduled=this.#browserSpeechTransition.then(
            async function runBrowserSpeechConfiguration(){
                try{
                    return await runtime.#configureBrowserSpeechOperation(
                        normalized,
                        controller,
                        generation,
                        operationId
                    );
                }catch(error){
                    const failure=error?.committed===true
                        ?error
                        :(generation!==runtime.#browserSpeechGeneration
                            ||controller.signal.aborted)
                            ?runtime.#browserSpeechAbortError(controller,generation)
                            :error;
                    runtime.#publishBrowserSpeechEvent(
                        failure.name==='AbortError'
                            ?AI_BROWSER_SPEECH_EVENT_TYPES.configurationCancelled
                            :AI_BROWSER_SPEECH_EVENT_TYPES.configurationError,
                        normalized,
                        operationId,
                        failure.reason
                            ||AI_BROWSER_SPEECH_REASONS.routeCommitRejected,
                        {error:failure}
                    );
                    throw failure;
                }finally{
                    operation.signal?.removeEventListener('abort',forwardAbort);
                    if(runtime.#browserSpeechController===controller){
                        runtime.#browserSpeechController=null;
                        runtime.#browserSpeechControllerRoles=completeValue([]);
                    }
                }
            }
        );
        this.#browserSpeechTransition=scheduled.then(
            function completeBrowserSpeechConfigurationLane(){},
            function retainBrowserSpeechConfigurationFailure(){}
        );
        return scheduled;
    }

    disposeBrowserSpeech(options={}){
        this.#traceSpeech('disposeBrowserSpeech.call',{options});
        const operation=normalizeBrowserSpeechOperationOptions(
            options,
            'AI.disposeBrowserSpeech'
        );
        if(operation.signal?.aborted){
            return Promise.reject(aiBrowserSpeechError(
                AI_BROWSER_SPEECH_ERROR_CODES.configurationCancelled,
                AI_BROWSER_SPEECH_REASONS.configurationCancelled,
                'Browser speech disposal was cancelled before admission.',
                operation.signal.reason,
                {name:'AbortError'}
            ));
        }
        const operationId=this.#browserSpeechOperationId('dispose-browser-speech');
        const generation=++this.#browserSpeechGeneration;
        const superseded=aiBrowserSpeechError(
            AI_BROWSER_SPEECH_ERROR_CODES.configurationSuperseded,
            AI_BROWSER_SPEECH_REASONS.configurationDisposed,
            'The browser speech configuration was superseded by disposal.',
            undefined,
            {name:'AbortError'}
        );
        const invalidatesSpeech=Boolean(
            this.#browserSpeechControllerRoles.includes('tts')
            ||this.#browserSpeechConfigurationRecord?.managedRoles.includes('tts')
            ||[...this.#browserSpeechRetiredRecords].some(record=>
                record.managedRoles.includes('tts')
                ||record.candidateRoles.includes('tts')
            )
            ||[...this.#browserSpeechRetiredBuiltInRecords].some(
                record=>record.role==='tts'
            )
        );
        this.#browserSpeechController?.abort(superseded);
        if(invalidatesSpeech)this.#invalidateSpeechControl();
        const controller=new AbortController();
        this.#browserSpeechController=controller;
        this.#browserSpeechControllerRoles=completeValue([]);
        const forwardAbort=function cancelBrowserSpeechDisposal(){
            if(!controller.signal.aborted)controller.abort(operation.signal.reason);
        };
        if(operation.signal?.aborted)forwardAbort();
        else operation.signal?.addEventListener('abort',forwardAbort,{once:true});
        const runtime=this;
        const scheduled=this.#browserSpeechTransition.then(
            async function runBrowserSpeechDisposal(){
                let normalized=null;
                let descriptor=null;
                let changed=false;
                let committed=false;
                try{
                    runtime.#assertBrowserSpeechOperation(controller,generation);
                    const activeRecord=runtime.#browserSpeechConfigurationRecord;
                    const records=new Set(runtime.#browserSpeechRetiredRecords);
                    if(activeRecord)records.add(activeRecord);
                    const eventRecord=activeRecord||records.values().next().value||null;
                    if(!eventRecord
                        &&runtime.#browserSpeechRetiredBuiltInRecords.size===0){
                        return false;
                    }
                    if(eventRecord){
                        normalized=normalizeBrowserSpeechConfiguration(
                            eventRecord.configuration
                        );
                        descriptor=eventRecord.descriptor;
                    }
                    if(activeRecord){
                        if(!runtime.#browserSpeechRecordIsActive(activeRecord)){
                            throw runtime.#browserSpeechProviderRouteOwnershipError(
                                'The configured browser speech provider or route ownership changed before disposal.'
                            );
                        }
                        await runtime.#unloadSpeechProviderRolesForTransition(
                            controller.signal,
                            activeRecord.providers,
                            activeRecord.managedRoles
                        );
                        runtime.#assertBrowserSpeechOperation(controller,generation);
                        let removed;
                        if(activeRecord.managedRoles.length===2){
                            removed=runtime.#providerRuntime.replaceSpeechProviders({
                                providers:{stt:null,tts:null},
                                routes:runtime.#emptySpeechRoutes(),
                                expectedProviders:activeRecord.providers
                            });
                        }else{
                            const role=activeRecord.managedRoles[0];
                            const currentRoutes=runtime.#currentSpeechRoutes();
                            const emptyRoleRoutes=completeValue({
                                default:null,
                                localOnly:null
                            });
                            runtime.#providerRuntime.replaceSpeechProvider(
                                role,
                                {
                                    provider:null,
                                    routes:emptyRoleRoutes,
                                    expectedProvider:activeRecord.providers[role]
                                }
                            );
                            removed=completeValue({
                                routes:completeValue({
                                    stt:role==='stt'
                                        ?emptyRoleRoutes
                                        :currentRoutes.stt,
                                    tts:role==='tts'
                                        ?emptyRoleRoutes
                                        :currentRoutes.tts
                                })
                            });
                        }
                        runtime.#retireBrowserSpeechRegistration(
                            activeRecord,
                            activeRecord.managedRoles
                        );
                        runtime.#browserSpeechConfigurationRecord=null;
                        changed=true;
                        committed=true;
                        try{
                            runtime.#applySpeechPreferenceTuple(
                                runtime.#tupleFromSpeechProviderRoutes(removed.routes)
                            );
                        }catch(error){
                            throw aiBrowserSpeechError(
                                AI_BROWSER_SPEECH_ERROR_CODES.routeViewUpdateRejected,
                                AI_BROWSER_SPEECH_REASONS.routeViewUpdateRejected,
                                'The committed browser speech removal could not update the AI speech route view.',
                                error,
                                {committed:true}
                            );
                        }
                    }

                    if(records.size)committed=true;
                    for(const record of records){
                        await runtime.#cleanupBrowserSpeechRecord(
                            record,
                            {signal:controller.signal,committed:true}
                        );
                        changed=true;
                    }
                    if(runtime.#browserSpeechRetiredBuiltInRecords.size){
                        await runtime.#cleanupRetiredBuiltInSpeechProviders({
                            signal:controller.signal,
                            committed:true
                        });
                        changed=true;
                    }
                    runtime.#assertBrowserSpeechOperation(
                        controller,
                        generation,
                        {committed}
                    );
                    if(normalized){
                        runtime.#publishBrowserSpeechEvent(
                            AI_BROWSER_SPEECH_EVENT_TYPES.disposed,
                            normalized,
                            operationId,
                            AI_BROWSER_SPEECH_REASONS.configurationDisposed,
                            {descriptor}
                        );
                    }
                    return changed;
                }catch(error){
                    const failure=error?.committed===true
                        ?error
                        :(generation!==runtime.#browserSpeechGeneration
                            ||controller.signal.aborted)
                            ?runtime.#browserSpeechAbortError(
                                controller,
                                generation,
                                {committed}
                            )
                            :error;
                    if(normalized){
                        runtime.#publishBrowserSpeechEvent(
                            failure.name==='AbortError'
                                ?AI_BROWSER_SPEECH_EVENT_TYPES.configurationCancelled
                                :AI_BROWSER_SPEECH_EVENT_TYPES.configurationError,
                            normalized,
                            operationId,
                            failure.reason
                                ||AI_BROWSER_SPEECH_REASONS.providerDisposalRejected,
                            {error:failure}
                        );
                    }
                    throw failure;
                }finally{
                    operation.signal?.removeEventListener('abort',forwardAbort);
                    if(runtime.#browserSpeechController===controller){
                        runtime.#browserSpeechController=null;
                        runtime.#browserSpeechControllerRoles=completeValue([]);
                    }
                }
            }
        );
        this.#browserSpeechTransition=scheduled.then(
            function completeBrowserSpeechDisposalLane(){},
            function retainBrowserSpeechDisposalFailure(){}
        );
        return scheduled;
    }

    async startProviders(options){
        const normalized=normalizeAIStartupOptions(options);
        const shouldStopAudio=normalized.startMuted
            &&this.#hasActiveSpeechControlOrAudio();
        const generation=++this.#speechControlGeneration;
        this.#speechActivation?.controller.abort();
        this.#speechActivation=null;
        this.muted=true;
        if(shouldStopAudio){
            this.stopAudio();
        }
        const handle=await this.#providerRuntime.start(normalized);
        if(!normalized.startMuted){
            const runtime=this;
            handle.settled.then(
                function admitReadyStartupSpeech(){
                    if(generation!==runtime.#speechControlGeneration)return;
                    const status=runtime.#providerRuntime.status('tts');
                    runtime.muted=!(status.state==='ready'&&status.loaded===true);
                },
                function retainFailClosedStartupSpeech(){
                    if(generation===runtime.#speechControlGeneration){
                        runtime.muted=true;
                    }
                }
            );
        }
        return handle;
    }

    #waitForSelectedSpeechProvider(signal){
        const runtime=this;
        const selected=this.#providerRuntime.selection('tts');
        if(!selected)return Promise.resolve(false);
        return new Promise(function observeSelectedSpeechRegistration(resolve,reject){
            let unsubscribe=null;
            let settled=false;
            function finish(value,error){
                if(settled)return;
                settled=true;
                signal.removeEventListener('abort',cancel);
                unsubscribe?.();
                if(error)reject(error);
                else resolve(value);
            }
            function cancel(){
                finish(false,signal.reason??new DOMException('Speech activation cancelled.','AbortError'));
            }
            function observe(snapshot){
                const current=runtime.#providerRuntime.selection('tts');
                if(current?.providerId!==selected.providerId
                    ||current?.modelId!==selected.modelId){
                    finish(false);
                }else if(runtime.#providerRuntime.hasProvider('tts',current.providerId)){
                    finish(true);
                }else if(snapshot.roles.tts.state==='disposed'){
                    finish(false);
                }else if(snapshot.roles.tts.state==='error'){
                    finish(false,snapshot.roles.tts.error
                        ??new Error('Speech provider registration failed.'));
                }
            }
            signal.addEventListener('abort',cancel,{once:true});
            if(signal.aborted){cancel();return;}
            unsubscribe=subscribeAIRuntimeState(observe);
            if(settled)unsubscribe();
        });
    }

    async setSpeechMuted(muted){
        const callId=this.#traceSpeech('setSpeechMuted.call',{requestedMuted:muted});
        if(!is.boolean(muted)){
            throw new TypeError('AI speech muted state must be a boolean.');
        }
        const configuration=this.#speechProviderConfiguration;
        if(!muted&&this.#speechActivation){
            if(!configuration||this.#speechActivation.configuration===configuration){
                return this.#speechActivation.promise;
            }
            this.#invalidateSpeechControl();
        }
        const generation=++this.#speechControlGeneration;
        this.muted=true;
        if(muted){
            this.#speechActivation?.controller.abort();
            this.#speechActivation=null;
            this.stopAudio();
        }
        if(!this.#usesProviderRuntime('tts',this.ttsService)
            &&(muted||!configuration)){
            if(generation===this.#speechControlGeneration)this.muted=muted;
            this.#traceSpeech('setSpeechMuted.result',{callId,result:true});
            return true;
        }
        if(muted){
            await this.#providerRuntime.setSpeechMuted(true);
            return true;
        }
        const runtime=this;
        // A pending route owns the next utterance. Release old-route audio now,
        // before callers can queue text for this explicit activation.
        if(configuration)this.stopAudio();
        const activation={controller:new AbortController(),promise:null,generation,configuration};
        this.#speechActivation=activation;
        activation.promise=Promise.resolve().then(async function activateRequestedSpeech(){
            try{
                const activeConfiguration=configuration||runtime.#speechProviderConfiguration;
                if(activeConfiguration){
                    if(!activation.configuration){
                        activation.configuration=activeConfiguration;
                    }
                    const configured=await runtime.#waitForSpeechOperation(
                        activeConfiguration.promise,activation.controller.signal
                    );
                    activation.controller.signal.throwIfAborted();
                    if(!configured)return false;
                }
                // Selection may precede registration. Observe the owner's sticky
                // state rather than treating that ordinary waiting state as failure.
                await runtime.#waitForSpeechOperation(
                    runtime.#browserSpeechTransition,activation.controller.signal
                );
                if(!await runtime.#waitForSelectedSpeechProvider(activation.controller.signal)){
                    return false;
                }
                // A registration event can fire before its configuration finishes.
                await runtime.#waitForSpeechOperation(
                    runtime.#browserSpeechTransition,activation.controller.signal
                );
                activation.controller.signal.throwIfAborted();
                await runtime.#providerRuntime.setSpeechMuted(false, {signal: activation.controller.signal});
                if(runtime.#speechActivation!==activation)return false;
                runtime.#syncSpeechPreferenceFromProviderRuntime('tts');
                const status=runtime.#providerRuntime.status('tts');
                runtime.muted=status.state!=='ready'||status.loaded!==true;
                return !runtime.muted;
            }catch(error){
                if(activation.controller.signal.aborted)return false;
                throw error;
            }finally{
                if(runtime.#speechActivation===activation)runtime.#speechActivation=null;
                runtime.#traceSpeech('setSpeechMuted.result',{callId,result:!runtime.muted});
            }
        });
        return activation.promise;
    }

    #nativeOllama(){
        const client=globalThis.Arcane?.ollama;

        return this.llmService==='OLLAMA'
            &&is.function(client?.chat)
            ?client
            :null;
    }

    #nativeSpeech(service,role){
        const client=globalThis.Arcane?.speech;

        if(service!=='LOCAL_SPEACH'){
            return null;
        }
        if(role==='tts'&&is.function(client?.synthesize)){
            return client;
        }
        if(role==='stt'&&is.function(client?.transcribe)){
            return client;
        }
        return null;
    }

    async #requestBuiltInSpeechTranscription(payload={},signal=null,onRequest=undefined){
        const audio=payload?.audio;
        if(!audio||!is.function(audio.arrayBuffer)){
            throw new TypeError('Speech transcription requires an audio Blob or File.');
        }
        if(signal?.aborted){
            throw normalizeAIRequestAbort(signal.reason);
        }
        const mimeType=String(payload.mimeType||audio.type||'audio/webm');
        const model=String(payload.model||this.modelSTT);
        const nativeSpeech=this.#nativeSpeech(this.sttService,'stt');
        if(nativeSpeech){
            const audioBytes=await audio.arrayBuffer();
            if(signal?.aborted){
                throw normalizeAIRequestAbort(signal.reason);
            }
            let response;
            try{
                response=await nativeSpeech.transcribe({
                    audioBase64:this.#arrayBufferToBase64(audioBytes),
                    mimeType,
                    model
                },{signal,onRequest});
            }catch(error){
                if(isAIRequestAbort(error,signal)){
                    throw normalizeAIRequestAbort(error);
                }
                throw error;
            }
            if(signal?.aborted){
                throw normalizeAIRequestAbort(signal.reason);
            }
            if(!response||!is.string(response.text)){
                throw new TypeError('Arcane returned an invalid local speech transcription.');
            }
            return response.text;
        }

        await this.#assertAndroidSpeechBridge(this.sttService);
        if(!is.function(globalThis.fetch)){
            throw new TypeError('Browser fetch is unavailable.');
        }
        const formData=new FormData();
        formData.append('file',audio);
        formData.append('model',model);
        formData.append('response_format','text');
        const response=await globalThis.fetch(
            this.urlSTT,
            {
                method:'POST',
                credentials,
                headers:this.#sttHeaders[this.sttService],
                body:formData,
                signal
            }
        );
        if(!response.ok){
            throw new Error(`Speech transcription failed with status ${response.status}.`);
        }
        return response.text();
    }

    async #requestBuiltInSpeechSynthesis(payload={},signal=null,speechStream=null){
        const input=is.string(payload?.input)?payload.input:'';
        if(!input){
            throw new TypeError('Speech synthesis requires nonempty input.');
        }
        if(signal?.aborted){
            throw normalizeAIRequestAbort(signal.reason);
        }
        const model=String(payload.model||this.modelTTS);
        const voice=is.string(payload.voice)&&payload.voice.trim()
            ?payload.voice.trim()
            :this.#builtInSpeechDefaultVoice('tts',this.ttsService);
        if(!voice){
            throw new TypeError('The selected speech provider requires a voice.');
        }
        const responseFormat=String(payload.responseFormat||this.audioFormat);
        const speed=is.finite(payload.speed)?payload.speed:this.voiceSpeed;
        const nativeSpeech=this.#nativeSpeech(this.ttsService,'tts');
        if(nativeSpeech){
            if(speechStream){
                return nativeSpeech.synthesizeStream({
                    ...payload,model,voice,input,speed
                },{...speechStream,signal});
            }
            let response;
            try{
                response=await nativeSpeech.synthesize({
                    ...payload,
                    model,
                    voice,
                    input,
                    responseFormat,
                    speed
                },{signal});
            }catch(error){
                if(isAIRequestAbort(error,signal)){
                    throw normalizeAIRequestAbort(error);
                }
                throw error;
            }
            if(signal?.aborted){
                throw normalizeAIRequestAbort(signal.reason);
            }
            if(!response||!is.string(response.audioBase64)){
                const error=new TypeError(
                    'The Arcane speech bridge returned invalid TTS audio.'
                );
                error.code='ARCANE_AI_TTS_NATIVE_AUDIO_INVALID';
                throw error;
            }
            return new Blob(
                [this.#base64ToBytes(response.audioBase64)],
                {
                    type:is.string(response.contentType)
                        ?response.contentType
                        :this.audioType
                }
            );
        }

        await this.#assertAndroidSpeechBridge(this.ttsService);
        if(!is.function(globalThis.fetch)){
            throw new TypeError('Browser fetch is unavailable.');
        }
        let response;
        try{
            response=await globalThis.fetch(
                this.urlTTS,
                {
                    method:'POST',
                    credentials,
                    headers:this.#ttsHeaders[this.ttsService],
                    body:JSON.stringify({
                        model,
                        voice,
                        input,
                        speed,
                        response_format:responseFormat
                    }),
                    signal
                }
            );
        }catch(error){
            if(isAIRequestAbort(error,signal)){
                throw normalizeAIRequestAbort(error);
            }
            throw aiProviderError(
                'The configured TTS HTTP request failed.',
                'ARCANE_AI_TTS_HTTP_REQUEST_FAILED',
                error
            );
        }
        if(!response.ok){
            const error=aiProviderError(
                `The configured TTS HTTP response was rejected with status ${response.status}.`,
                'ARCANE_AI_TTS_HTTP_RESPONSE_REJECTED'
            );
            error.status=response.status;
            throw error;
        }
        const contentType=response.headers.get('content-type')||this.audioType;
        return new Blob([await response.arrayBuffer()],{type:contentType});
    }

    async #androidNativeHost(){
        if(is.function(globalThis.arcaneAndroid?.postMessage)){
            return true;
        }

        try{
            const runtime=await globalThis.Arcane?.runtime?.current?.();
            return runtime?.native===true
                &&runtime?.transport==='android-webview';
        }catch{
            return false;
        }
    }

    async #assertAndroidSpeechBridge(service){
        if(service!=='LOCAL_SPEACH'||!await this.#androidNativeHost()){
            return;
        }

        const error=new Error(
            'Android local speech requires the capability-gated Arcane speech bridge.'
        );
        error.code='AI_ANDROID_NATIVE_SPEECH_UNAVAILABLE';
        throw error;
    }

    #arrayBufferToBase64(arrayBuffer){
        const bytes=new Uint8Array(arrayBuffer);

        if(!bytes.length){
            throw new RangeError('Microphone audio must not be empty.');
        }

        const chunks=[];

        for(let offset=0;offset<bytes.length;offset+=0x8000){
            chunks.push(String.fromCharCode(...bytes.subarray(offset,offset+0x8000)));
        }

        return btoa(chunks.join(''));
    }

    #base64ToBytes(value){
        if(!is.string(value)||!value){
            throw new TypeError('Arcane returned invalid local speech audio.');
        }

        const binary=atob(value);
        const bytes=new Uint8Array(binary.length);

        for(let index=0;index<binary.length;index+=1){
            bytes[index]=binary.charCodeAt(index);
        }

        return bytes;
    }

    #ollamaTools(tools=[],toolChoice='auto'){
        if(!is.array(tools)){
            return [];
        }

        const requiredName=toolChoice?.function?.name;
        const requiredToolCount=requiredName
            ?tools.filter(tool=>tool?.function?.name===requiredName).length
            :0;

        if(requiredName&&requiredToolCount!==1){
            const error=new Error(`Required AI tool "${requiredName}" is not available.`);
            error.code='AI_REQUIRED_TOOL_UNAVAILABLE';
            throw error;
        }

        return tools;
    }

    #ollamaMessages(messages=[],toolChoice='auto'){
        const toolNamesByCallId=new Map();
        const sanitizedMessages=messages.map(function sanitizeOllamaMessage(message){
            const role=String(message?.role??'');
            const content=String(message?.content??'');

            if(role==='assistant'&&is.array(message?.tool_calls)){
                const toolCalls=message.tool_calls.map(function sanitizeOllamaToolCall(call){
                    const name=String(call?.function?.name??'').trim();
                    const callId=String(call?.id??'').trim();
                    let argumentValue=call?.function?.arguments;
                    if(is.string(argumentValue)){
                        try{
                            argumentValue=JSON.parse(argumentValue);
                        }catch(cause){
                            const error=new TypeError(
                                'Ollama tool call arguments must contain valid JSON.'
                            );
                            error.code='AI_TOOL_ARGUMENTS_INVALID';
                            error.cause=cause;
                            throw error;
                        }
                    }
                    if(
                        !argumentValue
                        ||!is.object(argumentValue)
                        ||is.array(argumentValue)
                    ){
                        const error=new TypeError(
                            'Ollama tool call arguments must contain a JSON object.'
                        );
                        error.code='AI_TOOL_ARGUMENTS_INVALID';
                        throw error;
                    }
                    if(callId&&name){
                        toolNamesByCallId.set(callId,name);
                    }
                    return {
                        type:'function',
                        function:{name,arguments:argumentValue}
                    };
                });

                return {
                    role,
                    content,
                    tool_calls:toolCalls
                };
            }

            if(role==='tool'){
                const callId=String(message?.tool_call_id??'').trim();
                const toolName=String(
                    message?.tool_name
                    ??message?.name
                    ??toolNamesByCallId.get(callId)
                    ??''
                ).trim();
                if(!toolName){
                    throw new TypeError('Ollama tool results require a matching tool name.');
                }
                return {role,tool_name:toolName,content};
            }

            return {role,content};
        });
        const requiredName=toolChoice?.function?.name;
        const instruction=requiredName
            ?`Call the ${requiredName} function now with complete values for every required field. Do not answer in prose.`
            :toolChoice==='none'
                ?'Do not call a function in this request. Follow the response instructions and answer in the requested format.'
                :'';

        if(!instruction){
            return sanitizedMessages;
        }
        const firstMessage=sanitizedMessages[0];

        if(firstMessage?.role==='system'){
            return [
                {
                    ...firstMessage,
                    content:`${firstMessage.content||''}\n\n${instruction}`
                },
                ...sanitizedMessages.slice(1)
            ];
        }

        return [
            {role:'system',content:instruction},
            ...sanitizedMessages
        ];
    }

    async #reportRequest(requestHandler,request,id,metadata){
        if(!is.function(requestHandler)){
            throw new TypeError('AI onRequest callback must be a function.');
        }
        await requestHandler(request,id,metadata);
    }

    #providerStreamEmissions(chunk,seeThinking){
        const chunks=[];
        if(is.string(chunk)){
            if(chunk) chunks.push({text:chunk,thinking:false});
            return {chunks};
        }
        const choices=is.array(chunk?.choices)?chunk.choices:[];
        for(const choice of choices){
            const delta=choice?.delta||{};
            if(
                seeThinking
                &&is.string(delta.reasoning_content)
                &&delta.reasoning_content
            ){
                chunks.push({text:delta.reasoning_content,thinking:true});
            }
            if(is.string(delta.content)&&delta.content){
                chunks.push({text:delta.content,thinking:false});
            }
        }
        if(!choices.length){
            if(seeThinking&&is.string(chunk?.thinking)){
                chunks.push({text:chunk.thinking,thinking:true});
            }
            const text=is.string(chunk?.text)
                ?chunk.text
                :is.string(chunk?.content)
                    ?chunk.content
                    :'';
            if(text){
                chunks.push({text,thinking:false});
            }
        }
        return {chunks};
    }

    #providerCompletionOutput(completion){
        if(is.string(completion)){
            return completion;
        }
        if(is.array(completion?.choices)&&completion.choices.length>1){
            return completion;
        }
        const structuralToolCalls=normalizeAICompletionToolCalls(completion);
        if(structuralToolCalls.length)return structuralToolCalls;
        const content=completion?.choices?.[0]?.message?.content;
        return is.string(content)?content:completion;
    }

    #requestBuiltInLLMChat(payload = {}, signal = null, onRetry = null, retry = undefined, refreshApiKey = null) {
        const parallelToolCalls=payload.parallelToolCalls!==undefined
            ?payload.parallelToolCalls
            :payload.parallel_tool_calls;
        return this.#fetchBuiltIn(
            payload.messages??[],
            function ignoreBuiltInLLMProviderResponse(){},
            payload.structuredOutput??false,
            payload.tools??[],
            payload.toolChoice??'auto',
            parallelToolCalls,
            payload.id??Date.now(),
            function ignoreBuiltInLLMProviderRequest(){},
            signal,
            payload.reasoningEffort,
            onRetry,
            payload.model,
            payload.temperature,
            {
                retry,
                refreshApiKey,
                requireToolMessage:payload.requireToolMessage,
                toolMessageFallback:payload.toolMessageFallback,
                guardTrailingAssistantTurn:payload.guardTrailingAssistantTurn,
                allowTrailingAssistantTurn:payload.allowTrailingAssistantTurn,
                trailingAssistantTurn:payload.trailingAssistantTurn,
                continuationPrompt:payload.continuationPrompt
            }
        );
    }

    #requestBuiltInLLMStream(payload = {}, bridge, observeToolText = null, onRetry = null, retry = undefined, refreshApiKey = null) {
        const parallelToolCalls=payload.parallelToolCalls!==undefined
            ?payload.parallelToolCalls
            :payload.parallel_tool_calls;
        function emitBuiltInLLMStreamData(chunk){
            bridge.emit(chunk);
        }

        return this.#streamBuiltInMessage(
            payload.messages??[],
            function ignoreBuiltInLLMScalarStream(){},
            function ignoreBuiltInLLMProviderCompletion(){},
            payload.tools??[],
            payload.toolChoice??'auto',
            function retainBuiltInLLMStreamToolUntilCompletion(){},
            parallelToolCalls,
            payload.id??Date.now(),
            payload.seeThinking??false,
            bridge.signal,
            function ignoreBuiltInLLMProviderRequest(){},
            payload.structuredOutput??false,
            false,
            true,
            emitBuiltInLLMStreamData,
            function ignoreBuiltInLLMStreamResult(){},
            payload.reasoningEffort,
            observeToolText,
            onRetry,
            payload.model,
            payload.temperature,
            {
                retry,
                refreshApiKey,
                requireToolMessage:payload.requireToolMessage,
                toolMessageFallback:payload.toolMessageFallback,
                guardTrailingAssistantTurn:payload.guardTrailingAssistantTurn,
                allowTrailingAssistantTurn:payload.allowTrailingAssistantTurn,
                trailingAssistantTurn:payload.trailingAssistantTurn,
                continuationPrompt:payload.continuationPrompt
            }
        );
    }

    #assertRequiredOllamaToolCall(toolCalls=[],toolChoice='auto'){
        const requiredName=toolChoice?.function?.name;

        if(!requiredName){
            return;
        }

        const called=toolCalls.some(function isRequiredOllamaToolCall(call){
            return call?.function?.name===requiredName;
        });

        if(!called){
            const error=new Error(`Local AI did not call the required "${requiredName}" tool.`);
            error.code='AI_REQUIRED_TOOL_CALL_MISSING';
            throw error;
        }
    }

    #openAICompatibleOllamaToolCalls(value,id=Date.now()){
        if(value===undefined){
            return [];
        }
        if(!is.array(value)){
            throw aiStructuralError(
                'AI_CHAT_INVALID_TOOL_CALL',
                'The native Ollama response contains invalid structural tool calls.'
            );
        }
        return value.map(function adaptNativeOllamaToolCall(call,index){
            if(!call||!is.object(call)||is.array(call)){
                throw aiStructuralError(
                    'AI_CHAT_INVALID_TOOL_CALL',
                    `The native Ollama structural tool call ${index+1} is invalid.`
                );
            }
            const nativeFunction=call.function;
            if(
                !nativeFunction
                ||!is.object(nativeFunction)
                ||is.array(nativeFunction)
            ){
                throw aiStructuralError(
                    'AI_CHAT_INVALID_TOOL_CALL',
                    `The native Ollama structural tool call ${index+1} is invalid.`
                );
            }
            let encodedArguments=nativeFunction.arguments;
            if(
                encodedArguments
                &&is.object(encodedArguments)
                &&!is.array(encodedArguments)
            ){
                try{
                    encodedArguments=JSON.stringify(encodedArguments);
                }catch(cause){
                    throw aiStructuralError(
                        'AI_CHAT_INVALID_TOOL_CALL',
                        `The native Ollama structural tool call ${index+1} arguments cannot be encoded.`,
                        cause
                    );
                }
            }
            return {
                ...call,
                id:call.id===undefined
                    ?`ollama-${id}-tool-${index+1}`
                    :call.id,
                type:call.type===undefined?'function':call.type,
                function:{
                    ...nativeFunction,
                    name:nativeFunction.name,
                    arguments:encodedArguments
                }
            };
        });
    }

    #openAICompatibleOllamaResponse(response={},id=Date.now(),model=this.model){
        const responseRecord=isPlainAIRecord(response)?response:{};
        const message=isPlainAIRecord(responseRecord.message)
            ?responseRecord.message
            :{};
        const responseFields={...responseRecord};
        delete responseFields.message;
        const responseId=is.string(response?.id)&&response.id
            ?response.id
            :`ollama-${id}`;
        const adaptedToolCalls=this.#openAICompatibleOllamaToolCalls(
            message.tool_calls,
            id
        );
        const toolCalls=normalizeAICompletionToolCalls({
            message:{tool_calls:adaptedToolCalls}
        });
        const messageRecord={
            ...message,
            role:is.string(message.role)&&message.role
                ?message.role
                :'assistant',
            content:Object.hasOwn(message,'content')?message.content:'',
            ...(Object.hasOwn(message,'tool_calls')||toolCalls.length
                ?{tool_calls:toolCalls}
                :{})
        };
        const usage=isPlainAIRecord(responseRecord.usage)
            ?responseRecord.usage
            :{};

        return {
            ...responseFields,
            id:responseId,
            object:Object.hasOwn(responseRecord,'object')
                ?responseRecord.object
                :'chat.completion',
            created:Object.hasOwn(responseRecord,'created')
                ?responseRecord.created
                :Math.floor(Date.now()/1000),
            model:Object.hasOwn(responseRecord,'model')
                ?responseRecord.model
                :model,
            choices:[
                {
                    index:0,
                    message:messageRecord,
                    finish_reason:Object.hasOwn(responseRecord,'done_reason')
                        ?responseRecord.done_reason
                        :toolCalls.length?'tool_calls':'stop'
                }
            ],
            usage:{
                ...usage,
                prompt_tokens:Number(response?.prompt_eval_count)||0,
                completion_tokens:Number(response?.eval_count)||0,
                total_tokens:(Number(response?.prompt_eval_count)||0)
                    +(Number(response?.eval_count)||0)
            }
        };
    }


    async streamRequest({
        messages=[],
        model,
        structuredOutput=false,
        localOnly=false,
        speech=true,
        onChunk=function ignoreStreamChunk(){},
        toolText,
        onToolText,
        onComplete=function finishIgnoredStream(){},
        onDataChunk=function ignoreStreamDataChunk(){},
        onDataResult=function ignoreStreamDataResult(){},
        onResponse=function ignoreStreamResponse(){},
        tools=[],
        toolChoice='auto',
        onToolCall=function ignoreEarlyFunction(){},
        onRequest=function ignoreStreamRequest(){},
        onRetry = null,
        parallelToolCalls,
        id=Date.now(),
        seeThinking=false,
        signal=null,
        maxInputTokens,
        maxOutputTokens,
        maxTokens,
        temperature,
        topK,
        topP,
        repeatPenalty,
        minP,
        seed,
        stop,
        templateOptions,
        reasoningEffort,
        requireToolMessage=this.#requireToolMessage,
        toolMessageFallback=this.#toolMessageFallback,
        guardTrailingAssistantTurn,
        allowTrailingAssistantTurn,
        trailingAssistantTurn,
        continuationPrompt,
        refreshApiKey=null,
        retry=undefined
    }={}){
        const toolValidationOptions=validateAIStructuralRequest(
            messages,
            tools,
            parallelToolCalls,
            {requireToolMessage,toolMessageFallback}
        );
        const observeToolText=createToolTextObserver(
            toolText,
            is.function(onToolText)
                ?function reportAIStreamToolText(text,call){
                    return onToolText(text,call,`M-${id}`);
                }
                :onToolText,
            {signal}
        );
        const turnGuardOptions={
            guardTrailingAssistantTurn,
            allowTrailingAssistantTurn,
            trailingAssistantTurn,
            continuationPrompt
        };
        const effectiveRefreshApiKey=refreshApiKey??this.#refreshApiKey;
        const effectiveRetry=retry!==undefined?retry:this.#retryPolicy;
        const validatedMaxInputTokens=validateMaxInputTokens(maxInputTokens);
        const normalizedReasoningEffort=normalizeAIReasoningEffort(
            reasoningEffort===undefined?this.reasoningEffort:reasoningEffort
        );
        if(localOnly!==true&&localOnly!==false){
            throw new TypeError('AI localOnly must be a boolean.');
        }
        if(speech!==true&&speech!==false){
            throw new TypeError('AI speech must be a boolean.');
        }
        if(localOnly&&!this.#hasLocalRoute('llm',this.llmService)){
            const error=new Error(
                'This AI request requires a configured local model.'
            );
            error.code='AI_LOCAL_MODEL_REQUIRED';
            throw error;
        }
        if(this.#shouldUseProviderRuntime('llm',this.llmService,localOnly)){
            const request={
                messages,
                ...(model!==undefined?{model}:{}),
                structuredOutput,
                tools,
                toolChoice,
                ...(parallelToolCalls!==undefined?{parallelToolCalls}:{}),
                ...(requireToolMessage===true?{requireToolMessage:true}:{}),
                ...(toolMessageFallback===false?{toolMessageFallback:false}:{}),
                ...(guardTrailingAssistantTurn!==undefined?{guardTrailingAssistantTurn}:{}),
                ...(allowTrailingAssistantTurn!==undefined?{allowTrailingAssistantTurn}:{}),
                ...(trailingAssistantTurn!==undefined?{trailingAssistantTurn}:{}),
                ...(continuationPrompt!==undefined?{continuationPrompt}:{}),
                id,
                seeThinking,
                ...(validatedMaxInputTokens!==null
                    ?{maxInputTokens:validatedMaxInputTokens}
                    :{}),
                ...(maxOutputTokens!==undefined
                    ?{maxTokens:maxOutputTokens}
                    :maxTokens!==undefined?{maxTokens}:{}),
                ...(temperature!==undefined?{temperature}:{}),
                ...(topK!==undefined?{topK}:{}),
                ...(topP!==undefined?{topP}:{}),
                ...(repeatPenalty!==undefined?{repeatPenalty}:{}),
                ...(minP!==undefined?{minP}:{}),
                ...(seed!==undefined?{seed}:{}),
                ...(stop!==undefined?{stop}:{}),
                ...(templateOptions!==undefined?{templateOptions}:{}),
                ...(normalizedReasoningEffort
                    ?{reasoningEffort:normalizedReasoningEffort}
                    :{})
            };
            const displayId=`M-${id}`;
            let handle=null;
            try{
                if(signal?.aborted){
                    throw normalizeAIRequestAbort();
                }
                if(this.llmService==='TWIN'&&!this.twinKey&&is.function(effectiveRefreshApiKey)){
                    await this.#refreshBuiltInTwinKey({
                        refreshApiKey:effectiveRefreshApiKey,
                        signal,
                        reason:'missing_key'
                    });
                }
                await this.#reportRequest(onRequest,request,id);
                if(signal?.aborted){
                    throw normalizeAIRequestAbort();
                }
                handle=await this.#providerRuntime.request(
                    'llm',
                    {
                        operation:'stream',
                        payload:request,
                        localOnly,
                        signal
                    },
                    {
                        observeToolText,
                        onRetry,
                        ...(effectiveRetry!==undefined&&effectiveRetry!==null
                            ?{retry:effectiveRetry}
                            :{}),
                        ...(effectiveRefreshApiKey
                            ?{refreshApiKey:effectiveRefreshApiKey}
                            :{})
                    }
                );
                for await(const chunk of handle){
                    if(signal?.aborted){
                        throw normalizeAIRequestAbort();
                    }
                    await onDataChunk(chunk,id);
                    if(signal?.aborted){
                        throw normalizeAIRequestAbort();
                    }
                    const emissions=this.#providerStreamEmissions(chunk,seeThinking);
                    for(const emission of emissions.chunks){
                        if(signal?.aborted){
                            throw normalizeAIRequestAbort();
                        }
                        await onChunk(
                            emission.text,
                            displayId,
                            emission.thinking
                        );
                        if(signal?.aborted){
                            throw normalizeAIRequestAbort();
                        }
                    }
                }
                const completion=await handle.result;
                if(signal?.aborted){
                    throw normalizeAIRequestAbort();
                }
                const structuralToolCalls=normalizeAICompletionToolCalls(
                    completion,
                    toolValidationOptions
                );
                await onDataResult(completion,id);
                if(signal?.aborted){
                    throw normalizeAIRequestAbort();
                }
                await onResponse(completion,id,false);
                for(const call of structuralToolCalls){
                    if(signal?.aborted){
                        throw normalizeAIRequestAbort();
                    }
                    await onToolCall(call,displayId);
                    if(signal?.aborted){
                        throw normalizeAIRequestAbort();
                    }
                }
                const result=this.#providerCompletionOutput(completion);
                await onComplete(result,displayId,false);
                if(signal?.aborted){
                    throw normalizeAIRequestAbort();
                }
                if(speech)this.#finishStreamingSpeech();
                return result;
            }catch(error){
                if(handle){
                    await handle.cancel(error).catch(
                        function retainProviderStreamCleanupFailure() {}
                    );
                }
                if(speech)this.stopAudio();
                throw isAIRequestAbort(error,signal)
                    ?normalizeAIRequestAbort(error)
                    :error;
            }
        }

        try{
            if(validatedMaxInputTokens!==null){
                throw aiProviderError(
                    `Exact pre-request assembled-input token accounting is unavailable for built-in provider "${this.llmService}" (maxInputTokens=${validatedMaxInputTokens}). No character-length estimate or text-only count was substituted for provider framing, tools, schemas, or template overhead.`,
                    'ARCANE_AI_TOKEN_COUNT_UNSUPPORTED'
                );
            }
            const completion=await this.#streamBuiltInMessage(
                messages,
                onChunk,
                function retainBuiltInCompletionUntilResponse(){},
                tools,
                toolChoice,
                function retainBuiltInToolCallUntilResponse(){},
                parallelToolCalls,
                id,
                seeThinking,
                signal,
                onRequest,
                structuredOutput,
                false,
                true,
                onDataChunk,
                onDataResult,
                normalizedReasoningEffort,
                observeToolText,
                onRetry,
                model,
                temperature,
                {
                    ...turnGuardOptions,
                    requireToolMessage,
                    toolMessageFallback,
                    refreshApiKey:effectiveRefreshApiKey,
                    retry:effectiveRetry
                }
            );
            const structuralToolCalls=normalizeAICompletionToolCalls(
                completion,
                toolValidationOptions
            );
            if(signal?.aborted){
                throw normalizeAIRequestAbort();
            }
            await onResponse(completion,id,false);
            for(const call of structuralToolCalls){
                if(signal?.aborted){
                    throw normalizeAIRequestAbort();
                }
                await onToolCall(call,`M-${id}`);
            }
            const result=this.#providerCompletionOutput(completion);
            if(signal?.aborted){
                throw normalizeAIRequestAbort();
            }
            await onComplete(result,`M-${id}`,false);
            if(signal?.aborted){
                throw normalizeAIRequestAbort();
            }
            if(speech)this.#finishStreamingSpeech();
            return result;
        }catch(error){
            if(speech)this.stopAudio();
            throw isAIRequestAbort(error,signal)
                ?normalizeAIRequestAbort(error)
                :error;
        }
    }

    async streamMessage(
        messages=[],
        streamHandler=function ignoreStreamChunk(){},
        streamComplete=function finishIgnoredStream(){},
        tools=[],
        tool_choice='auto',
        earlyFunctionTrigger=function ignoreEarlyFunction(){},
        parallel_tool_calls,
        id=Date.now(),
        seeThinking=false,
        signal=null,
        requestHandler=function ignoreStreamRequest(){},
        structuredOutput=false,
        returnCompletion=false,
        onDataChunk=function ignoreStreamDataChunk(){},
        onDataResult=function ignoreStreamDataResult(){}
    ){
        if(this.#shouldUseProviderRuntime('llm',this.llmService,false)){
            return this.streamRequest({
                messages,
                structuredOutput,
                localOnly:false,
                onChunk:streamHandler,
                onComplete:streamComplete,
                onDataChunk,
                onDataResult,
                tools,
                toolChoice:tool_choice,
                onToolCall:earlyFunctionTrigger,
                onRequest:requestHandler,
                parallelToolCalls:parallel_tool_calls,
                id,
                seeThinking,
                signal
            });
        }

        return this.#streamBuiltInMessage(
            messages,
            streamHandler,
            streamComplete,
            tools,
            tool_choice,
            earlyFunctionTrigger,
            parallel_tool_calls,
            id,
            seeThinking,
            signal,
            requestHandler,
            structuredOutput,
            true,
            returnCompletion,
            onDataChunk,
            onDataResult
        );
    }

    async #streamBuiltInMessage(
        messages=[],
        streamHandler=function ignoreStreamChunk(){},
        streamComplete=function finishIgnoredStream(){},
        tools=[],
        tool_choice='auto',
        earlyFunctionTrigger=function ignoreEarlyFunction(){},
        parallel_tool_calls,
        id=Date.now(),
        seeThinking=false,
        signal=null,
        requestHandler=function ignoreStreamRequest(){},
        structuredOutput=false,
        finishSpeech=true,
        returnCompletion=false,
        dataChunkHandler=function ignoreBuiltInStreamDataChunk(){},
        dataResultHandler=function ignoreBuiltInStreamDataResult(){},
        reasoningEffort,
        observeToolText=null,
        onRetry = null,
        model=this.model,
        temperature,
        controlOptions={}
    ){
        let speechTurnCompleted=false;

        try{
            const effectiveRefreshApiKey=controlOptions.refreshApiKey??this.#refreshApiKey;
            const effectiveRetry=controlOptions.retry!==undefined
                ?controlOptions.retry
                :this.#retryPolicy;
            const requireToolMessage=controlOptions.requireToolMessage??this.#requireToolMessage;
            const toolMessageFallback=controlOptions.toolMessageFallback??this.#toolMessageFallback;
            const toolValidationOptions=validateAIStructuralRequest(
                messages,
                tools,
                parallel_tool_calls,
                {requireToolMessage,toolMessageFallback}
            );
            if(this.llmService==='TWIN'&&!this.twinKey&&is.function(effectiveRefreshApiKey)){
                await this.#refreshBuiltInTwinKey({
                    refreshApiKey:effectiveRefreshApiKey,
                    signal,
                    reason:'missing_key'
                });
            }
            this.#assertServiceConfigured(this.llmService);
            if(signal&&(
                !is.boolean(signal.aborted)
                ||!is.function(signal.addEventListener)
            )){
                throw new TypeError('AI request signal must be an AbortSignal.');
            }
            if(signal?.aborted){
                throw normalizeAIRequestAbort();
            }
            const structuredOutputFormat=normalizeStructuredOutput(
                structuredOutput
            );

        const normalizedReasoningEffort=normalizeAIReasoningEffort(
            reasoningEffort===undefined?this.reasoningEffort:reasoningEffort
        );
        const wireMessages=guardTrailingAssistantAIMessages(messages,controlOptions);
        const wireTools=sanitizeWireAITools(tools);
        const request={
            model,
            messages:wireMessages,
            stream:true
        }

        if(this.llmService==='TWIN' && temperature!==undefined){
            request.temperature=temperature;
        }

        if(structuredOutputFormat){
            request.response_format=openAIResponseFormat(
                structuredOutputFormat
            );
        }

        if(wireTools.length){
            request.tools=wireTools;
            request.tool_choice=tool_choice;
            if(parallel_tool_calls!==undefined){
                request.parallel_tool_calls=parallel_tool_calls;
            }
        }

        if(
            normalizedReasoningEffort
            &&(this.llmService==='TWIN'||this.llmService==='OLLAMA')
        ){
            request.reasoning_effort=normalizedReasoningEffort;
        }

        let isThinking=true;
        let isWaiting=true;

        await streamHandler('Thinking...',`M-${id}`,isThinking);

        const nativeOllama=this.#nativeOllama();

        if(this.llmService==='OLLAMA'&&!nativeOllama){
            throw aiProviderError(
                'Local AI requires the capability-gated Arcane API.',
                'AI_NATIVE_LOCAL_REQUIRED'
            );
        }

        if(nativeOllama){
            let nativeContent='';
            let streamedNativeToolCalls=null;
            const ollamaTools=this.#ollamaTools(tools,tool_choice);
            const ollamaMessages=this.#ollamaMessages(messages,tool_choice);
            const adaptNativeToolCalls=value=>this.#openAICompatibleOllamaToolCalls(value,id);
            const ollamaRequest={
                model,
                messages:ollamaMessages,
                stream:true,
                ...(normalizedReasoningEffort
                    ?{think:normalizedReasoningEffort}
                    :{}),
                ...(structuredOutputFormat?{format:structuredOutputFormat}:{}),
                ...(ollamaTools.length?{tools:ollamaTools}:{})
            };

            let nativeChunkPipeline=Promise.resolve();
            function queueNativeOllamaChunk(chunk){
                nativeChunkPipeline=nativeChunkPipeline.then(
                    async function processNativeOllamaChunk(){
                        if(signal?.aborted){
                            return;
                        }
                        const dataChunk=projectAIStreamChunk(chunk);
                        if(dataChunk!==OMITTED_AI_STREAM_DATA){
                            await dataChunkHandler(dataChunk,id);
                        }
                        if(signal?.aborted){
                            return;
                        }
                        const message=chunk?.message||{};
                        if(isPlainAIRecord(message)&&Object.hasOwn(message,'tool_calls')){
                            const observed=normalizeAIStreamToolCallObservation(
                                {message:{tool_calls:adaptNativeToolCalls(message.tool_calls)}},
                                'The native Ollama stream'
                            );
                            if(
                                streamedNativeToolCalls
                                &&(
                                    streamedNativeToolCalls.length!==observed.length
                                    ||streamedNativeToolCalls.some(
                                        (call,index)=>!sameAIStructuralToolCall(call,observed[index])
                                    )
                                )
                            ){
                                throw aiStructuralError(
                                    'AI_CHAT_STREAM_TOOL_CALL_MISMATCH',
                                    'The native Ollama stream changed its complete structural tool calls.'
                                );
                            }
                            streamedNativeToolCalls=observed;
                            if(observeToolText){
                                await observeToolText({message:{tool_calls:observed}});
                            }
                        }
                        if(signal?.aborted){
                            return;
                        }
                        const thinking=seeThinking
                            ?String(message.thinking||'')
                            :'';
                        const content=String(message.content||'');

                        if(thinking){
                            await streamHandler(thinking,`M-${id}`,true);
                        }

                        if(content){
                            isThinking=false;
                            nativeContent+=content;
                            await streamHandler(content,`M-${id}`,false);
                        }
                    }
                );
                return nativeChunkPipeline;
            }

            await this.#reportRequest(requestHandler,ollamaRequest,id,{
                operation:'stream',
                transport:'native',
                destination:'Arcane.ollama.chat'
            });
            let nativeResponse;
            let nativeRequestFailure=null;
            try{
                nativeResponse=await nativeOllama.chat(
                    ollamaRequest,
                    {onChunk:queueNativeOllamaChunk,signal}
                );
            }catch(error){
                nativeRequestFailure=error;
            }
            try{
                await nativeChunkPipeline;
            }catch(error){
                nativeRequestFailure??=error;
            }
            if(nativeRequestFailure){
                throw nativeRequestFailure;
            }
            if(signal?.aborted){
                throw normalizeAIRequestAbort();
            }
            const nativeMessage=isPlainAIRecord(nativeResponse?.message)
                ?nativeResponse.message
                :{};
            const nativeCompletion=this.#openAICompatibleOllamaResponse(
                {
                    ...nativeResponse,
                    message:{
                        ...nativeMessage,
                        content:Object.hasOwn(nativeMessage,'content')
                            ?nativeMessage.content
                            :nativeContent
                    }
                },
                id,
                model
            );
            const structuralToolCalls=normalizeAICompletionToolCalls(
                nativeCompletion
            );
            assertAIStreamToolCallCorrelation(
                streamedNativeToolCalls??[],
                structuralToolCalls,
                'The native Ollama stream'
            );
            this.#assertRequiredOllamaToolCall(
                structuralToolCalls,
                tool_choice
            );
            if(observeToolText){
                await observeToolText(nativeCompletion);
            }
            if(signal?.aborted){
                throw normalizeAIRequestAbort();
            }
            await dataResultHandler(nativeCompletion,id);
            for(const call of structuralToolCalls){
                if(signal?.aborted){
                    throw normalizeAIRequestAbort();
                }
                await earlyFunctionTrigger(call,`M-${id}`);
            }

            const nativeResult=this.#providerCompletionOutput(nativeCompletion);
            if(finishSpeech){
                this.#finishStreamingSpeech();
            }
            await streamComplete(nativeResult,`M-${id}`,isThinking);
            speechTurnCompleted=true;
            return returnCompletion?nativeCompletion:nativeResult;
        }

        await this.#reportRequest(requestHandler,request,id,{
            operation:'stream',
            transport:'http',
            destination:this.url
        });
        const body = JSON.stringify(request);
        const useResilientHTTP=is.function(effectiveRefreshApiKey)
            ||(effectiveRetry!==undefined&&effectiveRetry!==null);
        const response=useResilientHTTP
            ?await this.#fetchBuiltInResilientHTTP({
                body,
                signal,
                onRetry,
                refreshApiKey:effectiveRefreshApiKey,
                retry:effectiveRetry,
                parseJSON:false
            })
            :await fetchHTTPResponse(
                this.url,
                {
                    method:'POST',
                    credentials,
                    headers:this.#serviceHeaders[this.llmService],
                    body,
                    ...(signal?{signal}:{})
                },
                {onRetry}
            );

        let sseBuffer='';
        const completeToolCallsByChoice=new Map();
        const streamedToolCallsByChoice=new Map();
        const streamedChoicesByIndex=new Map();
        const streamedChoiceOrder=[];
        let selectedChoiceIndex=null;
        const streamMetadata={};
        let receivedSseDone=false;
        const decoder = new TextDecoder('utf-8');
        //alert(1)
        const reader=response.body?.getReader?.();

        if(!reader){
            throw new TypeError('Streaming response body is not readable');
        }

        function receiveStreamedToolCalls(toolCalls=[],choiceIndex=0){
            const streamedToolCalls=streamedToolCallsByChoice.get(choiceIndex)
                ||new Map();
            for(let position=0;position<toolCalls.length;position++){
                const toolCall=toolCalls[position]||{};
                const toolFunction=toolCall.function||{};
                if(
                    toolCall.index!==undefined
                    &&(!is.safeInteger(toolCall.index)||toolCall.index<0)
                ){
                    throw aiStructuralError(
                        'AI_CHAT_STREAM_TOOL_CALL_MISMATCH',
                        `AI stream choice ${choiceIndex} contains an invalid structural tool-call index.`
                    );
                }
                const toolIndex=toolCall.index??position;
                const record=streamedToolCalls.get(toolIndex)||{
                    arguments:'',
                    extra:{},
                    functionExtra:{},
                    id:'',
                    index:toolIndex,
                    invalidArguments:false,
                    invalidIdentity:false,
                    invalidName:false,
                    name:'',
                    type:''
                };

                mergeOpaqueAIRecord(record.extra,toolCall,AI_STRUCTURAL_CALL_EXCLUDED_KEYS);
                mergeOpaqueAIRecord(
                    record.functionExtra,
                    toolFunction,
                    AI_STRUCTURAL_FUNCTION_EXCLUDED_KEYS
                );

                if(toolCall.id!==undefined){
                    if(!is.string(toolCall.id)||!toolCall.id){
                        record.invalidIdentity=true;
                    }else if(record.id&&record.id!==toolCall.id){
                        record.invalidIdentity=true;
                    }else{
                        record.id=toolCall.id;
                    }
                }

                if(toolCall.type!==undefined){
                    if(!is.string(toolCall.type)||!toolCall.type){
                        record.invalidIdentity=true;
                    }else if(record.type&&record.type!==toolCall.type){
                        record.invalidIdentity=true;
                    }else{
                        record.type=toolCall.type;
                    }
                }

                if(toolFunction.name!==undefined){
                    if(!is.string(toolFunction.name)){
                        record.invalidName=true;
                    }else{
                        record.name+=toolFunction.name;
                    }
                }

                if(is.string(toolFunction.arguments)){
                    record.arguments+=toolFunction.arguments;
                }else if(toolFunction.arguments!==undefined){
                    record.invalidArguments=true;
                }

                streamedToolCalls.set(toolIndex,record);
            }
            streamedToolCallsByChoice.set(choiceIndex,streamedToolCalls);
        }

        function receiveStreamedChoice(choice={},choicePosition=0){
            if(
                choice.index!==undefined
                &&(!is.safeInteger(choice.index)||choice.index<0)
            ){
                throw aiStructuralError(
                    'AI_CHAT_INVALID_RESPONSE',
                    `AI stream choice ${choicePosition+1} has an invalid index.`
                );
            }
            const choiceIndex=choice.index??choicePosition;
            if(!streamedChoicesByIndex.has(choiceIndex)){
                streamedChoiceOrder.push(choiceIndex);
                if(selectedChoiceIndex===null) selectedChoiceIndex=choiceIndex;
            }
            const record=streamedChoicesByIndex.get(choiceIndex)||{
                choice:{index:choiceIndex},
                message:{role:'assistant'}
            };
            for(const [key,value] of Object.entries(choice)){
                if(key!=='delta'&&key!=='message'){
                    if(isPlainAIRecord(record.choice[key])&&isPlainAIRecord(value)){
                        mergeOpaqueAIRecord(record.choice[key],value);
                    }else{
                        record.choice[key]=value;
                    }
                }
            }
            record.choice.index=choiceIndex;
            const delta=isPlainAIRecord(choice.delta)?choice.delta:null;
            const completeMessage=isPlainAIRecord(choice.message)?choice.message:null;
            for(const [source,replaceText] of [
                [delta,false],
                [completeMessage,true]
            ]){
                if(!source) continue;
                for(const [key,value] of Object.entries(source)){
                    if(isAIStreamStructuralKey(key)) continue;
                    if(key==='content'||key==='reasoning'||key==='reasoning_content'){
                        if(
                            !replaceText
                            &&is.string(value)
                            &&is.string(record.message[key])
                        ){
                            record.message[key]+=value;
                        }else{
                            record.message[key]=value;
                        }
                        continue;
                    }
                    if(!replaceText&&isPlainAIRecord(record.message[key])&&isPlainAIRecord(value)){
                        mergeOpaqueAIRecord(record.message[key],value);
                    }else{
                        record.message[key]=value;
                    }
                }
            }
            if(!is.string(record.message.role)||!record.message.role){
                record.message.role='assistant';
            }
            if(!Object.hasOwn(record.message,'content')) record.message.content='';
            streamedChoicesByIndex.set(choiceIndex,record);
            return choiceIndex;
        }

        async function receiveStreamedResponse(streamedResponse){
            if(!isPlainAIRecord(streamedResponse)){
                throw aiStructuralError(
                    'AI_CHAT_INVALID_RESPONSE',
                    'The AI stream returned a non-object event payload.'
                );
            }
            if(observeToolText){
                await observeToolText(streamedResponse);
            }
            if(signal?.aborted){
                throw normalizeAIRequestAbort();
            }
            const dataChunk=projectAIStreamChunk(streamedResponse);
            if(dataChunk!==OMITTED_AI_STREAM_DATA){
                await dataChunkHandler(dataChunk,id);
            }
            for(const [key,value] of Object.entries(streamedResponse)){
                if(key!=='choices') streamMetadata[key]=value;
            }
            const choices=is.array(streamedResponse.choices)
                ?streamedResponse.choices
                :[];
            for(let choicePosition=0;choicePosition<choices.length;choicePosition+=1){
                const choice=choices[choicePosition];
                if(!isPlainAIRecord(choice)){
                    throw aiStructuralError(
                        'AI_CHAT_INVALID_RESPONSE',
                        `AI stream choice ${choicePosition+1} is not an object.`
                    );
                }
                const choiceIndex=receiveStreamedChoice(choice,choicePosition);
                if(choice.delta!==undefined&&!isPlainAIRecord(choice.delta)){
                    throw aiStructuralError(
                        'AI_CHAT_INVALID_RESPONSE',
                        `AI stream choice ${choicePosition+1} contains an invalid delta.`
                    );
                }
                if(choice.message!==undefined&&!isPlainAIRecord(choice.message)){
                    throw aiStructuralError(
                        'AI_CHAT_INVALID_RESPONSE',
                        `AI stream choice ${choicePosition+1} contains an invalid terminal message.`
                    );
                }
                const choiceDelta=choice.delta??{};
                const choiceMessage=choice.message??null;
                if(Object.hasOwn(choiceDelta,'tool_calls')){
                    if(!is.array(choiceDelta.tool_calls)){
                        throw aiStructuralError(
                            'AI_CHAT_STREAM_TOOL_CALL_MISMATCH',
                            `AI stream choice ${choicePosition+1} contains invalid structural tool-call data.`
                        );
                    }
                    receiveStreamedToolCalls(choiceDelta.tool_calls,choiceIndex);
                }
                if(choiceMessage&&Object.hasOwn(choiceMessage,'tool_calls')){
                    if(!is.array(choiceMessage.tool_calls)){
                        throw aiStructuralError(
                            'AI_CHAT_STREAM_TOOL_CALL_MISMATCH',
                            `AI stream choice ${choicePosition+1} contains invalid terminal structural tool-call data.`
                        );
                    }
                    completeToolCallsByChoice.set(
                        choiceIndex,
                        normalizeAIStreamToolCallObservation(
                            {message:{...choiceMessage,tool_calls:choiceMessage.tool_calls}},
                            `AI stream choice ${choicePosition+1} terminal message`,
                            toolValidationOptions
                        )
                    );
                }
                const content=is.string(choiceDelta.content)
                    ?choiceDelta.content
                    :'';
                let reasoning='';
                if(seeThinking){
                    reasoning=is.string(choiceDelta.reasoning_content)
                        ?choiceDelta.reasoning_content
                        :is.string(choiceDelta.reasoning)
                            ?choiceDelta.reasoning
                            :'';
                }
                isThinking=Boolean(reasoning);
                if(reasoning){
                    await streamHandler(reasoning,`M-${id}`,true);
                }
                if(content){
                    isThinking=false;
                    await streamHandler(content,`M-${id}`,false);
                }
            }
        }

        function sseDataText(eventText){
            const values=[];
            for(const line of eventText.split(/\r\n|\r|\n/)){
                if(!line||line.startsWith(':')) continue;
                const separator=line.indexOf(':');
                const field=separator<0?line:line.slice(0,separator);
                if(field!=='data') continue;
                let value=separator<0?'':line.slice(separator+1);
                if(value.startsWith(' ')) value=value.slice(1);
                values.push(value);
            }
            return values.length?values.join('\n'):null;
        }

        async function receiveSseEvent(eventText){
            const eventData=sseDataText(eventText);
            if(eventData===null) return false;
            if(eventData==='[DONE]'){
                receivedSseDone=true;
                return true;
            }
            if(receivedSseDone) return true;
            let streamedResponse;
            try{
                streamedResponse=JSON.parse(eventData);
            }catch(cause){
                throw aiStructuralError(
                    'AI_CHAT_INVALID_RESPONSE',
                    'The AI stream returned malformed JSON event data.',
                    cause
                );
            }
            await receiveStreamedResponse(streamedResponse);
            return false;
        }

        async function drainSseBuffer(final=false){
            while(true){
                const separator=sseBuffer.match(/(?:\r\n|\r|\n){2}/);
                if(!separator) break;
                const eventText=sseBuffer.slice(0,separator.index);
                sseBuffer=sseBuffer.slice(separator.index+separator[0].length);
                if(await receiveSseEvent(eventText)){
                    sseBuffer='';
                    return true;
                }
            }
            if(final&&sseBuffer.length){
                const eventText=sseBuffer;
                sseBuffer='';
                return receiveSseEvent(eventText);
            }
            return receivedSseDone;
        }

        try{
            while(!receivedSseDone){
                const {done,value:chunk}=await reader.read();

                if(signal?.aborted){
                    throw normalizeAIRequestAbort();
                }

                if(done){
                    break;
                }
                sseBuffer+=decoder.decode(chunk,{stream:true});
                if(await drainSseBuffer()) break;
            }
            if(receivedSseDone){
                await reader.cancel('[DONE]').catch(
                    error=>arcaneLogging.error('Arcane SSE reader cleanup failed.',error)
                );
            }else{
                sseBuffer+=decoder.decode();
                await drainSseBuffer(true);
            }
        }catch(error){
            if(observeToolText){
                await reader.cancel(error).catch(
                    function reportToolTextReaderCleanupFailure(cleanupError){
                        if(!isAIRequestAbort(error,signal)||!isAIRequestAbort(cleanupError)){
                            arcaneLogging.error('Arcane tool text reader cleanup failed.',cleanupError);
                        }
                    }
                );
            }
            if(isAIRequestAbort(error,signal)){
                throw normalizeAIRequestAbort(error);
            }
            throw error;
        }finally{
            reader.releaseLock();
        }

        const structuralToolCallsByChoice=new Map();
        const toolChoiceIndexes=new Set([
            ...streamedToolCallsByChoice.keys(),
            ...completeToolCallsByChoice.keys()
        ]);
        for(const choiceIndex of [...toolChoiceIndexes].sort((left,right)=>left-right)){
            const toolCallRecords=streamedToolCallsByChoice.get(choiceIndex)??new Map();
            const orderedToolCalls=[...toolCallRecords.values()].sort(
                function sortStreamedToolCalls(a,b){
                    return a.index-b.index;
                }
            );
            for(let index=0;index<orderedToolCalls.length;index+=1){
                if(orderedToolCalls[index].index!==index){
                    throw aiStructuralError(
                        'AI_CHAT_STREAM_TOOL_CALL_MISMATCH',
                        `AI stream choice ${choiceIndex} omitted an ordered structural tool-call index.`
                    );
                }
            }
            const rawToolCalls=orderedToolCalls.map(
                function completeStreamedToolCall(toolCall,index){
                    if(
                        toolCall.invalidArguments
                        ||toolCall.invalidIdentity
                        ||toolCall.invalidName
                    ){
                        throw aiStructuralError(
                            'AI_CHAT_STREAM_TOOL_CALL_MISMATCH',
                            `AI stream choice ${choiceIndex} structural tool call ${index+1} changed an exact field.`
                        );
                    }
                    return {
                        ...toolCall.extra,
                        id:toolCall.id,
                        type:toolCall.type,
                        function:{
                            ...toolCall.functionExtra,
                            name:toolCall.name,
                            arguments:toolCall.arguments
                        }
                    };
                }
            );
            const choiceRecord=streamedChoicesByIndex.get(choiceIndex);
            const streamedCalls=normalizeAIStreamToolCallObservation(
                    {message:{...(choiceRecord?.message??{}),tool_calls:rawToolCalls}},
                    `AI stream choice ${choiceIndex}`,
                    toolValidationOptions
                );
            const completeCalls=completeToolCallsByChoice.get(choiceIndex);
            if(completeCalls!==undefined){
                if(
                    streamedCalls.length
                    &&(
                        streamedCalls.length!==completeCalls.length
                        ||streamedCalls.some(
                            (call,index)=>!sameAICanonicalToolCall(call,completeCalls[index])
                        )
                    )
                ){
                    throw aiStructuralError(
                        'AI_CHAT_STREAM_TOOL_CALL_MISMATCH',
                        `AI stream choice ${choiceIndex} changed or omitted its terminal structural tool calls.`
                    );
                }
                structuralToolCallsByChoice.set(choiceIndex,completeCalls);
            }else{
                structuralToolCallsByChoice.set(choiceIndex,streamedCalls);
            }
        }
        const completionChoiceIndexes=[...streamedChoiceOrder];
        for(const choiceIndex of structuralToolCallsByChoice.keys()){
            if(!completionChoiceIndexes.includes(choiceIndex)){
                completionChoiceIndexes.push(choiceIndex);
            }
        }
        if(!completionChoiceIndexes.length) completionChoiceIndexes.push(0);
        const selectedTerminalChoiceIndex=selectedChoiceIndex??completionChoiceIndexes[0];
        const structuralToolCalls=structuralToolCallsByChoice.get(selectedTerminalChoiceIndex)||[];
        const completionChoices=completionChoiceIndexes
            .map(function completeBuiltInStreamChoice(choicePosition){
                const retained=streamedChoicesByIndex.get(choicePosition)||{
                    choice:{index:choicePosition},
                    message:{role:'assistant'}
                };
                const toolCalls=structuralToolCallsByChoice.get(choicePosition)||[];
                const finishReason=retained.choice.finish_reason;
                const hasToolCalls=structuralToolCallsByChoice.has(choicePosition);
                return {
                    ...retained.choice,
                    index:is.safeInteger(retained.choice.index)
                        &&retained.choice.index>=0
                        ?retained.choice.index
                        :choicePosition,
                    message:{
                        ...retained.message,
                        role:'assistant',
                        content:Object.hasOwn(retained.message,'content')
                            ?retained.message.content
                            :'',
                        ...(hasToolCalls?{tool_calls:toolCalls}:{})
                    },
                    finish_reason:Object.hasOwn(retained.choice,'finish_reason')
                        ?finishReason
                        :toolCalls.length?'tool_calls':'stop'
                };
            });
        const completion={
            ...streamMetadata,
            id:Object.hasOwn(streamMetadata,'id')?streamMetadata.id:`stream-${id}`,
            object:Object.hasOwn(streamMetadata,'object')
                ?streamMetadata.object
                :'chat.completion',
            created:Object.hasOwn(streamMetadata,'created')
                ?streamMetadata.created
                :Math.floor(Date.now()/1000),
            model:Object.hasOwn(streamMetadata,'model')?streamMetadata.model:model,
            choices:completionChoices
        };
        const terminalToolCalls=normalizeAICompletionToolCalls(completion,toolValidationOptions);
        assertAIStreamToolCallCorrelation(
            structuralToolCalls,
            terminalToolCalls,
            'The built-in HTTP stream'
        );
        if(observeToolText){
            await observeToolText(completion);
        }
        if(signal?.aborted){
            throw normalizeAIRequestAbort();
        }
        await dataResultHandler(completion,id);
        for(const call of terminalToolCalls){
            if(signal?.aborted){
                throw normalizeAIRequestAbort();
            }
            await earlyFunctionTrigger(call,`M-${id}`);
        }
        const streamResult=this.#providerCompletionOutput(completion);
        if(finishSpeech){
            this.#finishStreamingSpeech();
        }
        await streamComplete(streamResult, `M-${id}`,isThinking);

        //sync
        speechTurnCompleted=true;
        return returnCompletion?completion:streamResult;
        }catch(error){
            if(isAIRequestAbort(error,signal)){
                throw normalizeAIRequestAbort(error);
            }
            throw error;
        }finally{
            // Provider transports leave speech lifecycle to their public caller.
            if(finishSpeech&&!speechTurnCompleted){
                this.stopAudio();
            }
        }
    }

    async fetchRequest({
        messages=[],
        model,
        structuredOutput=false,
        localOnly=false,
        tools=[],
        toolChoice='auto',
        parallelToolCalls,
        id=Date.now(),
        signal=null,
        onRequest=function ignoreFetchRequest(){},
        onResponse=function ignoreFetchResponse(){},
        onRetry = null,
        maxInputTokens,
        maxOutputTokens,
        maxTokens,
        temperature,
        topK,
        topP,
        repeatPenalty,
        minP,
        seed,
        stop,
        templateOptions,
        reasoningEffort,
        requireToolMessage=this.#requireToolMessage,
        toolMessageFallback=this.#toolMessageFallback,
        guardTrailingAssistantTurn,
        allowTrailingAssistantTurn,
        trailingAssistantTurn,
        continuationPrompt,
        refreshApiKey=null,
        retry=undefined
    }={}){
        const toolValidationOptions=validateAIStructuralRequest(
            messages,
            tools,
            parallelToolCalls,
            {requireToolMessage,toolMessageFallback}
        );
        const turnGuardOptions={
            guardTrailingAssistantTurn,
            allowTrailingAssistantTurn,
            trailingAssistantTurn,
            continuationPrompt
        };
        const effectiveRefreshApiKey=refreshApiKey??this.#refreshApiKey;
        const effectiveRetry=retry!==undefined?retry:this.#retryPolicy;
        const validatedMaxInputTokens=validateMaxInputTokens(maxInputTokens);
        const normalizedReasoningEffort=normalizeAIReasoningEffort(
            reasoningEffort===undefined?this.reasoningEffort:reasoningEffort
        );
        if(localOnly!==true&&localOnly!==false){
            throw new TypeError('AI localOnly must be a boolean.');
        }
        if(localOnly&&!this.#hasLocalRoute('llm',this.llmService)){
            const error=new Error(
                'This AI request requires a configured local model.'
            );
            error.code='AI_LOCAL_MODEL_REQUIRED';
            throw error;
        }
        if(this.#shouldUseProviderRuntime('llm',this.llmService,localOnly)){
            if(signal?.aborted){
                throw normalizeAIRequestAbort();
            }
            if(this.llmService==='TWIN'&&!this.twinKey&&is.function(effectiveRefreshApiKey)){
                await this.#refreshBuiltInTwinKey({
                    refreshApiKey:effectiveRefreshApiKey,
                    signal,
                    reason:'missing_key'
                });
            }
            const request={
                messages,
                ...(model!==undefined?{model}:{}),
                structuredOutput,
                tools,
                toolChoice,
                ...(parallelToolCalls!==undefined?{parallelToolCalls}:{}),
                ...(requireToolMessage===true?{requireToolMessage:true}:{}),
                ...(toolMessageFallback===false?{toolMessageFallback:false}:{}),
                ...(guardTrailingAssistantTurn!==undefined?{guardTrailingAssistantTurn}:{}),
                ...(allowTrailingAssistantTurn!==undefined?{allowTrailingAssistantTurn}:{}),
                ...(trailingAssistantTurn!==undefined?{trailingAssistantTurn}:{}),
                ...(continuationPrompt!==undefined?{continuationPrompt}:{}),
                id,
                ...(validatedMaxInputTokens!==null
                    ?{maxInputTokens:validatedMaxInputTokens}
                    :{}),
                ...(maxOutputTokens!==undefined
                    ?{maxTokens:maxOutputTokens}
                    :maxTokens!==undefined?{maxTokens}:{}),
                ...(temperature!==undefined?{temperature}:{}),
                ...(topK!==undefined?{topK}:{}),
                ...(topP!==undefined?{topP}:{}),
                ...(repeatPenalty!==undefined?{repeatPenalty}:{}),
                ...(minP!==undefined?{minP}:{}),
                ...(seed!==undefined?{seed}:{}),
                ...(stop!==undefined?{stop}:{}),
                ...(templateOptions!==undefined?{templateOptions}:{}),
                ...(normalizedReasoningEffort
                    ?{reasoningEffort:normalizedReasoningEffort}
                    :{})
            };
            await this.#reportRequest(onRequest,request,id);
            if(signal?.aborted){
                throw normalizeAIRequestAbort();
            }
            const response=await this.#providerRuntime.request(
                'llm',
                {
                    operation:'chat',
                    payload:request,
                    localOnly,
                    signal
                },
                {
                    onRetry,
                    ...(effectiveRetry!==undefined&&effectiveRetry!==null
                        ?{retry:effectiveRetry}
                        :{}),
                    ...(effectiveRefreshApiKey
                        ?{refreshApiKey:effectiveRefreshApiKey}
                        :{})
                }
            );
            if(signal?.aborted){
                throw normalizeAIRequestAbort();
            }
            normalizeAICompletionToolCalls(response,toolValidationOptions);
            await onResponse(response,id,false);
            if(signal?.aborted){
                throw normalizeAIRequestAbort();
            }
            return response;
        }

        if(validatedMaxInputTokens!==null){
            throw aiProviderError(
                `Exact pre-request assembled-input token accounting is unavailable for built-in provider "${this.llmService}" (maxInputTokens=${validatedMaxInputTokens}). No character-length estimate or text-only count was substituted for provider framing, tools, schemas, or template overhead.`,
                'ARCANE_AI_TOKEN_COUNT_UNSUPPORTED'
            );
        }

        return this.#fetchBuiltIn(
            messages,
            onResponse,
            structuredOutput,
            tools,
            toolChoice,
            parallelToolCalls,
            id,
            onRequest,
            signal,
            normalizedReasoningEffort,
            onRetry,
            model,
            temperature,
            {
                ...turnGuardOptions,
                requireToolMessage,
                toolMessageFallback,
                refreshApiKey:effectiveRefreshApiKey,
                retry:effectiveRetry
            }
        );
    }

    countTextTokens({text,model=this.model,signal=null,...options}={}){
        return countSdkTextTokens({
            ...options,
            text,
            model,
            signal
        });
    }

    async fetch(
        messages=[],
        responseHandler=function ignoreFetchResponse(){},
        structuredOutput=false,
        tools=[],
        tool_choice='auto',
        parallel_tool_calls,
        id=Date.now(),
        requestHandler=function ignoreFetchRequest(){},
        signal=null
    ){
        if(this.#shouldUseProviderRuntime('llm',this.llmService,false)){
            return this.fetchRequest({
                messages,
                structuredOutput,
                localOnly:false,
                tools,
                toolChoice:tool_choice,
                parallelToolCalls:parallel_tool_calls,
                id,
                signal,
                onRequest:requestHandler,
                onResponse:responseHandler
            });
        }

        return this.#fetchBuiltIn(
            messages,
            responseHandler,
            structuredOutput,
            tools,
            tool_choice,
            parallel_tool_calls,
            id,
            requestHandler,
            signal
        );
    }

    async #fetchBuiltIn(
        messages=[],
        responseHandler=function ignoreFetchResponse(){},
        structuredOutput=false,
        tools=[],
        tool_choice='auto',
        parallel_tool_calls,
        id=Date.now(),
        requestHandler=function ignoreFetchRequest(){},
        signal=null,
        reasoningEffort,
        onRetry = null,
        model=this.model,
        temperature,
        controlOptions={}
    ){
        const effectiveRefreshApiKey=controlOptions.refreshApiKey??this.#refreshApiKey;
        const effectiveRetry=controlOptions.retry!==undefined
            ?controlOptions.retry
            :this.#retryPolicy;
        const requireToolMessage=controlOptions.requireToolMessage??this.#requireToolMessage;
        const toolMessageFallback=controlOptions.toolMessageFallback??this.#toolMessageFallback;
        const toolValidationOptions=validateAIStructuralRequest(
            messages,
            tools,
            parallel_tool_calls,
            {requireToolMessage,toolMessageFallback}
        );
        if(this.llmService==='TWIN'&&!this.twinKey&&is.function(effectiveRefreshApiKey)){
            await this.#refreshBuiltInTwinKey({
                refreshApiKey:effectiveRefreshApiKey,
                signal,
                reason:'missing_key'
            });
        }
        this.#assertServiceConfigured(this.llmService);
        if(signal&&(
            !is.boolean(signal.aborted)
            ||!is.function(signal.addEventListener)
        )){
            throw new TypeError('AI request signal must be an AbortSignal.');
        }
        if(signal?.aborted){
            throw normalizeAIRequestAbort();
        }
        const structuredOutputFormat=normalizeStructuredOutput(structuredOutput);

        const normalizedReasoningEffort=normalizeAIReasoningEffort(
            reasoningEffort===undefined?this.reasoningEffort:reasoningEffort
        );
        const wireMessages=guardTrailingAssistantAIMessages(messages,controlOptions);
        const wireTools=sanitizeWireAITools(tools);
        const request={
            model,
            messages:wireMessages,
            stream:false
        }

        if(this.llmService==='TWIN' && temperature!==undefined){
            request.temperature=temperature;
        }

        if(structuredOutputFormat){
            request.response_format=openAIResponseFormat(
                structuredOutputFormat
            );
        }

        if(wireTools.length){
            request.tools=wireTools;
            request.tool_choice=tool_choice;
            if(parallel_tool_calls!==undefined){
                request.parallel_tool_calls=parallel_tool_calls;
            }
        }

        if(
            normalizedReasoningEffort
            &&(this.llmService==='TWIN'||this.llmService==='OLLAMA')
        ){
            request.reasoning_effort=normalizedReasoningEffort;
        }

        const nativeOllama=this.#nativeOllama();

        if(this.llmService==='OLLAMA'&&!nativeOllama){
            throw aiProviderError(
                'Local AI requires the capability-gated Arcane API.',
                'AI_NATIVE_LOCAL_REQUIRED'
            );
        }

        if(nativeOllama){
            const ollamaTools=this.#ollamaTools(tools,tool_choice);
            const ollamaMessages=this.#ollamaMessages(messages,tool_choice);
            const nativeRequest={
                model,
                messages:ollamaMessages,
                stream:false,
                ...(normalizedReasoningEffort
                    ?{think:normalizedReasoningEffort}
                    :{}),
                ...(structuredOutputFormat?{format:structuredOutputFormat}:{}),
                ...(ollamaTools.length?{tools:ollamaTools}:{})
            };
            await this.#reportRequest(requestHandler,nativeRequest,id,{
                operation:'fetch',
                transport:'native',
                destination:'Arcane.ollama.chat'
            });
            let nativeResponse;
            try{
                nativeResponse=await nativeOllama.chat(
                    nativeRequest,
                    {signal}
                );
            }catch(error){
                if(isAIRequestAbort(error,signal)){
                    throw normalizeAIRequestAbort(error);
                }
                throw error;
            }
            if(signal?.aborted){
                throw normalizeAIRequestAbort();
            }
            const responseJSON=this.#openAICompatibleOllamaResponse(
                nativeResponse,
                id,
                model
            );
            this.#assertRequiredOllamaToolCall(
                normalizeAICompletionToolCalls(responseJSON),
                tool_choice
            );

            if(signal?.aborted){
                throw normalizeAIRequestAbort();
            }
            await responseHandler(responseJSON,id,false);
            return responseJSON;
        }

        await this.#reportRequest(requestHandler,request,id,{
            operation:'fetch',
            transport:'http',
            destination:this.url
        });
        const body = JSON.stringify(request);
        const useResilientHTTP=is.function(effectiveRefreshApiKey)
            ||(effectiveRetry!==undefined&&effectiveRetry!==null);
        const responseJSON=useResilientHTTP
            ?await this.#fetchBuiltInResilientHTTP({
                body,
                signal,
                onRetry,
                refreshApiKey:effectiveRefreshApiKey,
                retry:effectiveRetry,
                parseJSON:true
            })
            :await fetchJSONResponse(
                this.url,
                {
                    method:'POST',
                    credentials,
                    headers:this.#serviceHeaders[this.llmService],
                    body,
                    ...(signal?{signal}:{})
                },
                {onRetry}
            );

        if(signal?.aborted){
            throw normalizeAIRequestAbort();
        }
        normalizeAICompletionToolCalls(responseJSON,toolValidationOptions);
        await responseHandler(responseJSON,id,false);
        return responseJSON;
    }

    get ttsSegmentation(){
        return {...this.#ttsSegmentation};
    }

    configureTTSSegmentation(options={}){
        this.#traceSpeech('configureTTSSegmentation.call',{options});
        this.#ttsSegmentation=normalizeTTSSegmentation(
            options,
            this.#ttsSegmentation
        );
        const result=this.ttsSegmentation;
        this.#traceSpeech('configureTTSSegmentation.result',{result});
        return result;
    }

    #preparedSpeechInput(parts, textFormat, operation) {
        if(this.#providerSpeechModel()?.speech?.playback==='native'){
            const error=new Error('Native browser speech has no audio file to prepare or store; use prepareTTSPlayback.');
            error.code='ARCANE_AI_TTS_AUDIO_EXPORT_UNAVAILABLE';
            throw error;
        }
        if(!is.array(parts)) {
            throw new TypeError(`${operation} parts must be an array.`);
        }
        const selected = this.#providerRuntime.selection('tts');
        const configuredSpeech = this.browserSpeechConfiguration?.tts;
        const configuration = configuredSpeech
            ? {
                model: configuredSpeech.model ?? null,
                runtime: configuredSpeech.runtime ?? null,
                graph: configuredSpeech.graph ?? null,
                device: configuredSpeech.execution?.device ?? 'auto'
            }
            : null;
        const selection = {
            providerId: selected?.providerId ?? this.ttsService,
            modelId: selected?.modelId ?? this.modelTTS,
            responseFormat: selected ? this.#providerSpeechResponseFormat() : this.audioFormat,
            configuration
        };
        const defaultVoice = selected
            ? this.#providerSpeechVoice()
            : this.#builtInSpeechDefaultVoice('tts', this.ttsService);
        const segmentation = this.ttsSegmentation;
        const segments = [];
        for(const part of parts) {
            const source = is.string(part) ? {input: part} : part;
            if(!is.string(source?.input)) {
                throw new TypeError('Each prepared speech part requires input text.');
            }
            const voice = source.voice ?? defaultVoice;
            const speed = Number(source.speed ?? this.voiceSpeed);
            const pauseAfterMs = Number(source.pauseAfterMs ?? 0);
            if(!is.finite(speed) || speed <= 0) {
                throw new RangeError('Prepared speech speed must be positive.');
            }
            if(!is.finite(pauseAfterMs) || pauseAfterMs < 0) {
                throw new RangeError('Prepared speech pauses must be nonnegative milliseconds.');
            }
            const cleaned = textFormat === 'plain' ? source.input : stripSpeechFormatting(source.input);
            const {segments: outputs} = this.#segmentSpeechText(cleaned, true, segmentation);
            for(const [index, input] of outputs.entries()) {
                if(!input.trim()) continue;
                segments.push(
                    {input, voice, speed, pauseAfterMs: index === outputs.length - 1 ? pauseAfterMs : 0}
                );
            }
        }
        return {segments, selection, segmentation, selected};
    }

    async readPreparedTTS({parts, textFormat, storage = null, identity = null, signal = null, onState = null} = {}) {
        const {segments, selection, segmentation} = this.#preparedSpeechInput(parts, textFormat, 'AI.readPreparedTTS');
        this.#traceSpeech('readPreparedTTS.call', {parts, segments, selection, segmentation, identity, storage});
        return readPreparedSpeech(
            {
                owner: this,
                parts: segments,
                originalParts: parts,
                selection,
                segmentation,
                storage,
                identity,
                signal,
                onState
            }
        );
    }

    prepareTTS({parts, textFormat, storage = null, identity = null, signal = null, onState = null} = {}) {
        const {segments, selection, segmentation, selected} = this.#preparedSpeechInput(parts, textFormat, 'AI.prepareTTS');
        const runtime = this;
        const browserGeneration = this.#browserSpeechGeneration;
        const controlGeneration = this.#speechControlGeneration;
        const responseFormat = selection.responseFormat;
        this.#traceSpeech('prepareTTS.call', {parts, segments, selection, segmentation, identity, storage});
        async function synthesizePreparedSpeech(part, requestSignal) {
            function assertPreparedSpeechSelection() {
                const current = runtime.#providerRuntime.selection('tts');
                if(requestSignal?.aborted) throw normalizeAIRequestAbort(requestSignal.reason);
                if(browserGeneration !== runtime.#browserSpeechGeneration
                    || controlGeneration !== runtime.#speechControlGeneration
                    || selection.providerId !== (current?.providerId ?? runtime.ttsService)
                    || selection.modelId !== (current?.modelId ?? runtime.modelTTS)) {
                    throw normalizeAIRequestAbort('The prepared speech selection changed.');
                }
            }
            assertPreparedSpeechSelection();
            if(selected) {
                const status = runtime.#providerRuntime.status('tts');
                if(status.state !== 'ready' || status.loaded !== true) {
                    await runtime.#providerRuntime.setSpeechMuted(false, {signal: requestSignal});
                    assertPreparedSpeechSelection();
                }
            }
            return runtime.fetchTTS(
                {model: selection.modelId, input: part.input, voice: part.voice, speed: part.speed, responseFormat},
                requestSignal,
                {speechInputPrepared: true}
            );
        }
        return prepareSpeech(
            {
                owner: this,
                parts: segments,
                originalParts: parts,
                selection,
                segmentation,
                storage,
                identity,
                signal,
                onState,
                synthesize: synthesizePreparedSpeech
            }
        );
    }

    playPreparedTTS(prepared, {signal = null, onState = null, audioOutput = null} = {}) {
        if(!is.array(prepared?.segments) || !is.function(prepared?.getAudio)) {
            throw new TypeError('AI.playPreparedTTS requires a speech preparation handle.');
        }
        const runtime = this;
        if(onState !== null && !is.function(onState)) {
            throw new TypeError('Prepared playback onState must be a function when provided.');
        }
        const output = audioOutput === null ? null : this.#audioOutput;
        if(audioOutput !== null && (output?.handle !== audioOutput
            || output.disposing || output.disposed || !output.context
            || output.context.state === 'closed')) {
            throw new TypeError('Prepared playback requires a live audio output from this AI.');
        }
        // One playback lane per AI; detached preparation has its own lifetime.
        this.stopAudio();
        const group = {
            jobs: [], context: output?.context ?? null, output,
            paused: false, stopped: false, state: 'waiting', error: null
        };
        this.#activePreparedSpeechPlayback = group;
        const completions = [];
        const generation = this.speechGeneration;
        this.#traceSpeech('playPreparedTTS.call', {segments: prepared.segments});
        function publishPreparedPlaybackState(state, error = group.error) {
            group.state = state;
            group.error = error;
            try {
                onState?.({state, error});
            } catch(observerError) {
                arcaneLogging.error('Prepared playback state observer failed.', observerError);
            }
        }
        group.publish = publishPreparedPlaybackState;
        group.fail = function reportPreparedPlaybackFailure(error) {
            publishPreparedPlaybackState('error', error);
        };
        function stopPreparedPlayback() {
            if(group.stopped) return false;
            group.stopped = true;
            if(runtime.#activePreparedSpeechPlayback === group) {
                runtime.#activePreparedSpeechPlayback = null;
                runtime.speechResumeAttempt += 1;
                runtime.speechResumePending = false;
                if(runtime.#speechUnlockContext === group.context) runtime.#clearSpeechUnlock();
                if(runtime.speechScheduleContext === group.context) {
                    runtime.speechScheduleContext = null;
                    runtime.speechScheduleTime = 0;
                }
            }
            publishPreparedPlaybackState('stopped');
            for(const job of group.jobs) {
                if(job.state === 'complete') continue;
                if(job.sourceNode) {
                    job.sourceNode.onended = null;
                    if(job.sourceNode.__arcaneStarted) {
                        try {
                            job.sourceNode.stop();
                        } catch(error) {
                            arcaneLogging.warn('Prepared speech could not be stopped.', error);
                        }
                    }
                }
                runtime.#cancelSpeechJob(job);
            }
            runtime.#requestSpeechPlayback();
            return true;
        }
        group.stop = stopPreparedPlayback;
        const control = {
            finished: null,
            get state() { return group.state; },
            get error() { return group.error; },
            async pause() {
                if(group.stopped || !group.context || group.context.state === 'closed') return false;
                group.paused = true;
                if(runtime.#speechUnlockContext === group.context) runtime.#clearSpeechUnlock();
                let suspension;
                try {
                    suspension = Promise.resolve(group.context.suspend());
                    if(output) output.suspending = suspension;
                    await suspension;
                    if(group.stopped || generation !== runtime.speechGeneration) return false;
                    publishPreparedPlaybackState('paused');
                    return true;
                } catch(error) {
                    if(output) {
                        output.reportError(error);
                        if(!group.stopped) group.fail(error);
                    }
                    throw error;
                } finally {
                    if(output?.suspending === suspension) output.suspending = null;
                }
            },
            async resume() {
                if(group.stopped || !group.context || group.context.state === 'closed') return false;
                group.paused = false;
                const resumed = await runtime.resumeAudio(group.context, true);
                if(!group.stopped && !group.paused && !group.error) {
                    publishPreparedPlaybackState(resumed
                        ? group.jobs.some(function hasScheduledPreparedAudio(job) { return job.state === 'scheduled'; })
                            ? 'scheduled' : 'waiting'
                        : 'waiting-for-gesture');
                }
                return resumed;
            },
            stop: stopPreparedPlayback
        };
        this.#preparedSpeechPlaybacks.add(control);
        for(const [index, segment] of prepared.segments.entries()) {
            const job = {
                diagnosticId: ++this.#speechJobSequence,
                abortController: null,
                audioBuffer: null,
                audioContext: null,
                generation,
                scheduledEnd: null,
                scheduledStart: null,
                sourceNode: null,
                state: 'preparing',
                text: segment.input,
                pauseAfterMs: segment.pauseAfterMs ?? 0,
                preparedPlayback: group,
                resolvePlayback: null
            };
            completions.push(
                new Promise(
                    function capturePreparedPlaybackCompletion(resolve) {
                        job.resolvePlayback = resolve;
                    }
                )
            );
            group.jobs.push(job);
            this.speechJobs.push(job);
            Promise.resolve().then(
                async function decodePreparedSpeechSegment() {
                    if(group.stopped) return false;
                    const audio = await prepared.getAudio(index);
                    if(group.stopped || generation !== runtime.speechGeneration) return false;
                    return runtime.playAudio([audio], group.context, null, audio.type, job);
                }
            ).catch(
                function failPreparedSpeechSegment(error) {
                    if(group.stopped) return false;
                    return runtime.#failSpeechJob(job, error, 'prepared-audio');
                }
            );
        }
        control.finished = Promise.all(completions).then(
            async function finishPreparedPlayback(results) {
                const completed = !group.stopped && results.every(Boolean);
                group.stopped = true;
                if(runtime.#activePreparedSpeechPlayback === group) {
                    runtime.#activePreparedSpeechPlayback = null;
                    if(runtime.#speechUnlockContext === group.context) runtime.#clearSpeechUnlock();
                    if(runtime.speechScheduleContext === group.context) {
                        runtime.speechScheduleContext = null;
                        runtime.speechScheduleTime = 0;
                    }
                }
                publishPreparedPlaybackState(completed ? 'complete' : group.error ? 'error' : 'stopped');
                signal?.removeEventListener('abort', stopPreparedPlayback);
                runtime.#preparedSpeechPlaybacks.delete(control);
                if(!output && group.context && group.context.state !== 'closed') {
                    try {
                        await group.context.close();
                    } catch(error) {
                        arcaneLogging.warn('Prepared speech audio context could not be closed.', error);
                    }
                }
                runtime.#traceSpeech('playPreparedTTS.result', {completed});
                return completed;
            }
        );
        group.finished = control.finished;
        signal?.addEventListener('abort', stopPreparedPlayback, {once: true});
        publishPreparedPlaybackState('waiting');
        if(group.stopped) return control;
        if(signal?.aborted) {
            stopPreparedPlayback();
        } else if(group.jobs.length) {
            // Playing saved audio does not require activating a synthesis provider.
            this.muted = false;
            try {
                if(output) {
                    if(output.disposing || output.disposed || output.context.state === 'closed') {
                        throw new Error('The prepared playback audio output has been disposed.');
                    }
                } else {
                    const AudioContext = globalThis.AudioContext || globalThis.webkitAudioContext;
                    if(!is.function(AudioContext)) throw new TypeError('Audio playback is unavailable in this browser.');
                    group.context = new AudioContext();
                }
                this.resumeAudio(group.context, true).catch(
                    function failPreparedSpeechUnlock(error) {
                        for(const job of group.jobs) runtime.#failSpeechJob(job, error, 'playback-resume');
                    }
                );
            } catch(error) {
                for(const job of group.jobs) this.#failSpeechJob(job, error, 'playback-start');
            }
        }
        return control;
    }

    streamTTS(
        text='',
        end=false,
        options={}
    ){
        const callId=this.#traceSpeech('streamTTS.call',{text,end,options});
        for(const playback of this.#preparedSpeechPlaybacks) playback.stop();
        if(this.muted&&!this.speechActivationPending){
            if(end){
                this.audioMessageChunks='';
                this.#markdownSpeech.reset();
                this.#streamSpeechOptions=null;
            }
            this.#traceSpeech('streamTTS.result',{callId,result:false,reason:'muted'});
            return Promise.resolve(false);
        }

        // A final flush belongs to the same utterance selection. An explicit
        // language change drains the previous text before accepting new text.
        let preceding=null;
        if(this.#streamSpeechOptions&&Object.hasOwn(options,'languageCode')
            &&options.languageCode!==this.#streamSpeechOptions.languageCode){
            preceding=this.streamTTS('',true,this.#streamSpeechOptions);
        }
        const selectedOptions={...this.#streamSpeechOptions,...options};
        this.#streamSpeechOptions={
            voice:selectedOptions.voice,speed:selectedOptions.speed,languageCode:selectedOptions.languageCode
        };
        const {voice,speed,languageCode,waitForPlayback=false}=selectedOptions;
        const pauseAfterMs=Number(options.pauseAfterMs??0);
        if(!is.finite(pauseAfterMs)||pauseAfterMs<0){
            throw new RangeError('Speech pauses must be a nonnegative number of milliseconds.');
        }

        const speechText=this.#markdownSpeech.append(String(text||''),end);
        this.audioMessageChunks+=speechText;
        const outputs=this.#extractSpeechSegments(end);
        if(end)this.#streamSpeechOptions=null;
        this.#traceSpeech('streamTTS.segments',{
            callId,segments:outputs,remainder:this.audioMessageChunks,
            segmentation:this.ttsSegmentation,speechText
        });

        if(!outputs.length){
            this.#traceSpeech('streamTTS.result',{callId,result:true,reason:'buffered'});
            return preceding??Promise.resolve(true);
        }

        try{
            if(!this.speechActivationPending){
                this.#assertServiceConfigured(this.ttsService,'tts');
            }
        }catch(error){
            this.#traceSpeech('streamTTS.error',{callId,error});
            this.#publishTTSFailure(error,{
                boundary:'synthesis',
                generation:this.speechGeneration
            });
            return Promise.resolve(false);
        }

        const generation=this.speechGeneration;
        const jobs=preceding?[preceding]:[];
        const runtime=this;

        for(const [index,output] of outputs.entries()){
            jobs.push(this.#queueSpeechJob(output,generation,{
                diagnosticCallId:callId,
                voice,
                speed,
                languageCode,
                waitForPlayback,
                pauseAfterMs:index===outputs.length-1?pauseAfterMs:0
            }));
        }

        return Promise.all(jobs).then(
            function reportQueuedSpeechResult(results){
                const result=results.every(Boolean);
                runtime.#traceSpeech('streamTTS.result',{
                    callId,result,results,waitForPlayback
                });
                return result;
            }
        );
    }

    #finishStreamingSpeech(){
        if(this.muted&&!this.speechActivationPending){
            for(const playback of this.#preparedSpeechPlaybacks) playback.stop();
            this.audioMessageChunks='';
            this.#markdownSpeech.reset();
            this.#streamSpeechOptions=null;
            return;
        }
        this.finishTTS();
    }

    finishTTS(){
        this.#traceSpeech('finishTTS.call');
        return this.streamTTS('',true);
    }

    #extractSpeechSegments(end=false){
        const {segments, remainder} = this.#segmentSpeechText(this.audioMessageChunks, end, this.#ttsSegmentation);
        this.audioMessageChunks = remainder;
        return segments;
    }

    #segmentSpeechText(text, end, segmentation) {
        const segments=[];
        let remainder=text;

        while(remainder.length>0){
            const punctuationBoundary=this.#findSpeechPunctuationBoundary(
                remainder,
                end,
                segmentation
            );
            const cadenceBoundary=this.#findSpeechCadenceBoundary(remainder,end,segmentation);
            let boundary=punctuationBoundary;

            if(boundary<0||(cadenceBoundary>0&&cadenceBoundary<boundary)){
                boundary=cadenceBoundary;
            }

            if(boundary<0&&end){
                boundary=remainder.length;
            }

            if(boundary<0){
                break;
            }

            const segment=remainder.slice(0,boundary);
            remainder=remainder.slice(boundary);

            if(segment){
                segments.push(segment);
            }
        }

        return {segments, remainder};
    }

    #findSpeechPunctuationBoundary(text,end=false,segmentation=this.#ttsSegmentation){
        if(segmentation.punctuation==='none'){
            return -1;
        }
        if(segmentation.punctuation==='any'){
            return this.#findAnySpeechPunctuationBoundary(text,end);
        }

        const pattern=end
            ?/(?:[\u3002\uFF01\uFF1F]|[.!?](?=\s|$))/g
            :/(?:[\u3002\uFF01\uFF1F]|[.!?](?=\s+\S))/g;
        let terminator;

        while((terminator=pattern.exec(text))){
            if(
                terminator[0]==='.'
                &&this.#isSpeechAbbreviation(text,terminator.index)
            ){
                continue;
            }

            return this.#includeSpeechBoundaryWhitespace(
                text,
                terminator.index+terminator[0].length
            );
        }

        return -1;
    }

    #findAnySpeechPunctuationBoundary(text,end=false){
        const pattern=end
            ?TTS_ANY_PUNCTUATION_AT_END
            :TTS_ANY_PUNCTUATION;
        pattern.lastIndex=0;
        const firstContent=text.search(/\S/u);
        let punctuation;

        while((punctuation=pattern.exec(text))){
            if(firstContent<0||punctuation.index<=firstContent){
                continue;
            }
            const boundary=punctuation.index+punctuation[0].length;
            return this.#includeSpeechBoundaryWhitespace(text,boundary);
        }

        return -1;
    }

    #findSpeechCadenceBoundary(text,end=false,segmentation=this.#ttsSegmentation){
        const wordCadence=segmentation.wordCadence;
        if(wordCadence===null){
            return -1;
        }

        const words=/\S+/gu;
        let word;
        let wordCount=0;

        while((word=words.exec(text))){
            wordCount+=1;
            if(wordCount!==wordCadence){
                continue;
            }
            const boundary=word.index+word[0].length;
            if(boundary===text.length&&!end){
                return -1;
            }
            if(boundary<text.length&&!/\s/u.test(text[boundary])){
                return -1;
            }
            return this.#includeSpeechBoundaryWhitespace(text,boundary);
        }

        return -1;
    }

    #includeSpeechBoundaryWhitespace(text,boundary){
        let completeBoundary=boundary;
        while(
            completeBoundary<text.length
            &&/\s/u.test(text[completeBoundary])
        ){
            completeBoundary+=1;
        }
        return completeBoundary;
    }

    #isSpeechAbbreviation(text,periodIndex){
        const beforePeriod=text.slice(0,periodIndex);
        const token=beforePeriod.match(/([A-Za-z][A-Za-z.]*)$/)?.[1]?.toLowerCase();

        if(!token){
            const currentLine=beforePeriod.slice(beforePeriod.lastIndexOf('\n')+1);
            return /^\s*\d+$/.test(currentLine);
        }

        if(token.length===1||/^(?:[a-z]\.)+[a-z]$/.test(token)){
            return true;
        }

        return this.#speechAbbreviations.has(token);
    }

    #queueSpeechJob(text,generation,options={}){
        const job={
            diagnosticId:++this.#speechJobSequence,
            diagnosticCallId:options.diagnosticCallId,
            abortController:new AbortController(),
            audioBuffer:null,
            audioContext:null,
            generation,
            scheduledEnd:null,
            scheduledStart:null,
            sourceNode:null,
            state:'queued',
            nativePlayback:null,
            nativeControl:null,
            text,
            voice:options.voice,
            speed:options.speed,
            languageCode:options.languageCode,
            pauseAfterMs:options.pauseAfterMs??0,
            resolvePlayback:null
        };
        const runtime=this;
        const playback=options.waitForPlayback===true
            ?new Promise(function captureSpeechPlaybackCompletion(resolve){
                job.resolvePlayback=resolve;
            })
            :null;

        this.speechJobs.push(job);
        this.#traceSpeechJob('queue.add',job,{queuePosition:this.speechJobs.length-1});

        const preparation=Promise.resolve().then(
            function synthesizeAvailableSpeech(){
                return runtime.#prepareSpeechJob(job);
            }
        ).catch(
            function discardFailedSpeechJob(error){
                return runtime.#failSpeechJob(
                    job,
                    error,
                    job.state==='decoding'?'decode':'synthesis'
                );
            }
        );
        return playback||preparation;
    }

    #waitForSpeechOperation(operation,signal){
        return new Promise(function observeSpeechOperation(resolve,reject){
            let settled=false;
            function finish(value,error){
                if(settled)return;
                settled=true;
                signal.removeEventListener('abort',cancel);
                if(error)reject(error);
                else resolve(value);
            }
            function cancel(){finish(false);}
            signal.addEventListener('abort',cancel,{once:true});
            if(signal.aborted){cancel();return;}
            operation.then(
                function speechOperationCompleted(value){finish(value);},
                function speechOperationFailed(error){finish(false,error);}
            );
        });
    }

    async #prepareSpeechJob(job){
        const activation=this.#speechActivation;
        if(activation&&job.generation===this.speechGeneration){
            await this.#waitForSpeechOperation(activation.promise,job.abortController.signal);
        }
        if(job.generation!==this.speechGeneration||this.muted){
            return this.#cancelSpeechJob(job);
        }

        job.state='synthesizing';
        this.#traceSpeechJob('generation.start',job);
        const audio=await this.#requestSpeechAudio(job);
        this.#traceSpeechJob('generation.result',job,{audio});

        if(job.generation!==this.speechGeneration||this.muted){
            return this.#cancelSpeechJob(job);
        }

        if(audio?.kind==='native-speech'){
            job.nativePlayback=audio;
            job.state='ready';
            this.#requestSpeechPlayback();
            return true;
        }

        job.state='decoding';
        const audioContext=this.#getSpeechAudioContext();
        return this.playAudio(
            audio.chunks,
            audioContext,
            null,
            audio.type,
            job
        );
    }

    async #requestSpeechAudio(job){
        job.abortController??=new AbortController();
        const selection=this.#providerRuntime.selection('tts');
        const native=this.#providerSpeechModel()?.speech?.playback==='native';
        const voice=job.voice===undefined
            ?(selection?this.#providerSpeechVoice():null)
            :job.voice;
        const payload={
            model:selection?.modelId||this.modelTTS,
            input:job.text,
            ...(job.languageCode!==undefined?{languageCode:job.languageCode}:{}),
            ...(job.voice!==undefined||voice?{voice}:{}),
            ...(!native?{responseFormat:selection
                ?this.#providerSpeechResponseFormat()
                :this.audioFormat}:{}),
            speed:job.speed===undefined?this.voiceSpeed:job.speed
        };
        this.#traceSpeechJob('generation.request',job,{payload,selection});
        const response=await this.prepareTTSPlayback(
            payload,
            job.abortController.signal,
            {speechInputPrepared:true}
        );
        return response?.kind==='native-speech'
            ?response
            :this.#normalizeProviderSpeechAudio(response);
    }

    #providerSpeechModel(){
        const selection=this.#providerRuntime.selection('tts');
        if(!selection){
            return null;
        }
        const provider=this.#providerRuntime.catalog('tts').find(
            entry=>entry.providerId===selection.providerId
        );
        return provider?.models.find(entry=>entry?.id===selection.modelId)??null;
    }

    #providerSpeechVoice(){
        const model=this.#providerSpeechModel();
        return is.string(model?.defaultVoice)&&model.defaultVoice.trim()
            ?model.speech?.playback==='native'?model.defaultVoice:model.defaultVoice.trim()
            :null;
    }

    #providerSpeechResponseFormat(){
        const selection=this.#providerRuntime.selection('tts');
        if(!selection){
            return this.audioFormat;
        }
        const provider=this.#providerRuntime.catalog('tts').find(
            entry=>entry.providerId===selection.providerId
        );
        const model=provider?.models.find(entry=>entry?.id===selection.modelId);
        const speech=model?.speech;
        if(speech===undefined){
            return this.audioFormat;
        }
        const prototype=speech&&is.object(speech)
            ?Object.getPrototypeOf(speech)
            :null;
        const descriptors=prototype===Object.prototype||prototype===null
            ?Object.getOwnPropertyDescriptors(speech)
            :null;
        const formats=descriptors?.responseFormats?.value;
        const defaultFormat=descriptors?.defaultResponseFormat?.value;
        if(!is.array(formats)
            ||formats.length<1
            ||!formats.every(format=>is.string(format)&&format.trim()===format&&format)
            ||!is.string(defaultFormat)
            ||!formats.includes(defaultFormat)){
            throw aiProviderError(
                'The selected TTS provider returned an invalid speech format catalog.',
                'ARCANE_AI_PROVIDER_RUNTIME_INVALID'
            );
        }
        if(formats.includes(this.audioFormat)){
            return this.audioFormat;
        }
        if(this.audioFormat===DEFAULT_TTS_RESPONSE_FORMAT){
            return defaultFormat;
        }
        throw aiProviderError(
            `The selected TTS provider does not support ${this.audioFormat}.`,
            'ARCANE_AI_UNSUPPORTED_RESPONSE_FORMAT'
        );
    }

    async #normalizeProviderSpeechAudio(response){
        if(response instanceof Blob){
            return {
                chunks:[new Uint8Array(await response.arrayBuffer())],
                type:response.type||this.audioType
            };
        }

        if(response instanceof ArrayBuffer||is.arrayBufferView(response)){
            const bytes=response instanceof ArrayBuffer
                ?new Uint8Array(response)
                :new Uint8Array(
                    response.buffer,
                    response.byteOffset,
                    response.byteLength
                );
            return {
                chunks:[bytes],
                type:this.audioType
            };
        }

        if(response&&is.object(response)){
            if(is.string(response.audioBase64)){
                return {
                    chunks:[this.#base64ToBytes(response.audioBase64)],
                    type:is.string(response.contentType)
                        ?response.contentType
                        :this.audioType
                };
            }
            if(response.audio instanceof Blob){
                return {
                    chunks:[new Uint8Array(await response.audio.arrayBuffer())],
                    type:response.audio.type
                        ||response.contentType
                        ||this.audioType
                };
            }
            if(response.audio instanceof ArrayBuffer
                ||is.arrayBufferView(response.audio)){
                const bytes=response.audio instanceof ArrayBuffer
                    ?new Uint8Array(response.audio)
                    :new Uint8Array(
                        response.audio.buffer,
                        response.audio.byteOffset,
                        response.audio.byteLength
                    );
                return {
                    chunks:[bytes],
                    type:is.string(response.contentType)
                        ?response.contentType
                        :this.audioType
                };
            }
        }

        const error=new TypeError(
            'The selected TTS provider returned invalid playable audio.'
        );
        error.code='ARCANE_AI_TTS_PROVIDER_AUDIO_INVALID';
        throw error;
    }

    async #normalizeProviderSpeechBlob(response){
        if(response instanceof Blob){
            return response;
        }
        const normalized=await this.#normalizeProviderSpeechAudio(response);
        return new Blob(normalized.chunks,{type:normalized.type||this.audioType});
    }

    prepareAudioOutput(){
        if(this.#audioOutput && !this.#audioOutput.disposed
            && this.#audioOutput.context?.state !== 'closed') {
            return this.#audioOutput.handle;
        }
        const runtime = this;
        const output = {
            context: null, handle: null, error: null,
            disposing: false, disposed: false, suspending: null,
            resumeAttempt: 0, disposal: null, reportError: null, publish: null
        };
        const operationId = `${this.#events.instanceId}:audio-output:${++this.#audioOutputSequence}`;
        const subscriptions = new Set();
        function snapshot(){
            const contextState = output.context?.state ?? null;
            const state = output.disposed ? 'disposed'
                : output.disposing ? 'disposing'
                : !output.context ? 'unavailable'
                : contextState === 'closed' ? 'closed'
                : output.error?.name === 'NotAllowedError' && contextState !== 'running' ? 'gesture-required'
                : output.error ? 'error'
                : contextState === 'running' ? 'ready'
                : contextState;
            return {kind: 'web-audio', state, contextState, error: output.error};
        }
        function publish(){
            runtime.#events.dispatch(AI_AUDIO_OUTPUT_STATE_EVENT, snapshot(), {operationId});
        }
        output.publish = publish;
        function reportError(error){
            output.error = error;
            publish();
            if(error?.name !== 'NotAllowedError') {
                arcaneLogging.error('AI audio output operation failed.', error);
            }
        }
        output.reportError = reportError;
        function observeContextState(){
            if(output.context.state === 'running') output.error = null;
            publish();
            if(output.context.state === 'closed' && !output.disposing) {
                output.context.removeEventListener?.('statechange', observeContextState);
                for(const unsubscribe of [...subscriptions]) unsubscribe();
            }
        }
        function observeRejection(promise, attempt = null){
            // The owner retains failures even when a caller observes state only.
            promise.catch(function observeOutputFailure(error){
                if(attempt === null || (attempt === output.resumeAttempt && !output.disposing && !output.disposed)) {
                    reportError(error);
                } else {
                    arcaneLogging.error('A retired AI audio output resume failed.', error);
                }
            });
            return promise;
        }
        async function resumeOutput(attempt){
            const context = output.context;
            if(!context || output.disposing || output.disposed || context.state === 'closed') return false;
            // A pending suspend targets this exact context; resume must follow it.
            if(output.suspending) await output.suspending;
            if(output.disposing || output.disposed || attempt !== output.resumeAttempt) return false;
            const paused = runtime.speechJobs.some(function hasPausedOutputPlayback(job){
                return job.preparedPlayback?.context === context && job.preparedPlayback.paused;
            });
            if(paused) return false;
            await context.resume();
            if(output.disposing || output.disposed || attempt !== output.resumeAttempt) return false;
            output.error = null;
            publish();
            if(context.state !== 'running') return false;
            if(runtime.#speechUnlockContext === context) runtime.#clearSpeechUnlock();
            if(runtime.speechJobs.some(function usesResumedOutput(job){
                return job.audioContext === context || job.preparedPlayback?.context === context;
            })) runtime.#requestSpeechPlayback();
            return true;
        }
        async function disposeOutput(){
            const context = output.context;
            const errors = [];
            const groups = new Set();
            output.disposing = true;
            output.resumeAttempt += 1;
            publish();
            if(context) {
                if(runtime.#speechUnlockContext === context) runtime.#clearSpeechUnlock();
                if(runtime.#speechResumeContext === context) {
                    runtime.speechResumeAttempt += 1;
                    runtime.speechResumePending = false;
                    runtime.#speechResumeContext = null;
                }
                for(const job of [...runtime.speechJobs]) {
                    if(job.preparedPlayback?.context === context) {
                        groups.add(job.preparedPlayback);
                    } else if(job.audioContext === context || job.sourceNode?.context === context
                        || job.precedingSpeechContext === context) {
                        if(job.sourceNode) {
                            job.sourceNode.onended = null;
                            if(job.sourceNode.__arcaneStarted) {
                                try { job.sourceNode.stop(); }
                                catch(error) { errors.push(error); }
                            }
                        }
                        try { runtime.#cancelSpeechJob(job); }
                        catch(error) { errors.push(error); }
                    }
                }
                for(const group of groups) {
                    try { group.stop(); }
                    catch(error) { errors.push(error); }
                }
                if(runtime.speechScheduleContext === context) {
                    runtime.speechScheduleContext = null;
                    runtime.speechScheduleTime = 0;
                }
                if(runtime.audioContext === context) runtime.audioContext = null;
                const completions = await Promise.allSettled(
                    [...groups].map(function finishOutputPlayback(group){ return group.finished; })
                );
                for(const completion of completions) {
                    if(completion.status === 'rejected') errors.push(completion.reason);
                }
                try {
                    if(context.state !== 'closed') await context.close();
                } catch(error) {
                    errors.push(error);
                    output.disposing = false;
                    output.disposal = null;
                    if(runtime.#audioOutput === output && runtime.audioContext === null) {
                        runtime.audioContext = context;
                    }
                    throw errors.length === 1 ? errors[0] : new AggregateError(errors, 'AI audio output disposal failed.');
                }
                context.removeEventListener?.('statechange', observeContextState);
            }
            output.disposing = false;
            output.disposed = true;
            output.error = !errors.length ? null : errors.length === 1
                ? errors[0] : new AggregateError(errors, 'AI audio output playback cleanup failed.');
            publish();
            for(const unsubscribe of [...subscriptions]) unsubscribe();
            runtime.#requestSpeechPlayback();
            if(errors.length) throw output.error;
            return true;
        }
        output.handle = {
            kind: 'web-audio',
            get state(){ return snapshot().state; },
            get contextState(){ return output.context?.state ?? null; },
            get error(){ return output.error; },
            subscribe(listener){
                if(!is.function(listener)) throw new TypeError('Audio output subscriber must be a function.');
                const remove = output.disposed || output.context?.state === 'closed' ? null : runtime.#events.subscribe(
                    AI_AUDIO_OUTPUT_STATE_EVENT,
                    function observeAudioOutput(occurrence){
                        if(occurrence.operationId === operationId) listener(occurrence.detail);
                    }
                );
                function unsubscribe(){
                    remove?.();
                    subscriptions.delete(unsubscribe);
                }
                if(remove) subscriptions.add(unsubscribe);
                try { listener(snapshot()); }
                catch(error) { arcaneLogging.error('AI audio output state observer failed.', error); }
                return unsubscribe;
            },
            resume(){
                const attempt = ++output.resumeAttempt;
                return observeRejection(resumeOutput(attempt), attempt);
            },
            dispose(){
                if(output.disposed) return output.disposal ?? Promise.resolve(true);
                if(!output.disposal) {
                    let resolve;
                    let reject;
                    output.disposal = observeRejection(new Promise(function retainOutputDisposal(accept, decline){
                        resolve = accept;
                        reject = decline;
                    }));
                    disposeOutput().then(resolve, reject);
                }
                return output.disposal;
            }
        };
        this.#audioOutput = output;
        try {
            output.context = this.#getSpeechAudioContext();
            output.context.addEventListener?.('statechange', observeContextState);
            publish();
        } catch(error) {
            reportError(error);
        }
        return output.handle;
    }

    #getSpeechAudioContext(){
        if(this.audioContext&&this.audioContext.state!=='closed'){
            return this.audioContext;
        }

        const hostWindow=globalThis.window;
        const AudioContext=globalThis.AudioContext||globalThis.webkitAudioContext
            ||hostWindow?.AudioContext||hostWindow?.webkitAudioContext;

        if(!is.function(AudioContext)){
            throw new TypeError('Audio playback is unavailable in this browser.');
        }

        this.audioContext=new AudioContext();
        return this.audioContext;
    }

    async prepareTTSPlayback(payload={},signal=null,preparation={}){
        const model=this.#providerSpeechModel();
        if(model?.speech?.streaming===true){
            this.#assertServiceConfigured(this.ttsService,'tts');
            if(signal?.aborted)throw normalizeAIRequestAbort(signal.reason);
            const runtime=this;
            const selection=this.#providerRuntime.selection('tts');
            return prepareNativeSpeechPlayback({
                request:{
                    ...payload,
                    model:payload.model??selection.modelId,
                    voice:payload.voice??this.#providerSpeechVoice(),
                    speed:payload.speed??this.voiceSpeed
                },
                signal,
                getAudioContext:function getOwnedSpeechOutput(){
                    return runtime.#getSpeechAudioContext();
                },
                speech:{
                    synthesizeStream:function requestNativeSpeechStream(request,options){
                        return runtime.#providerRuntime.request('tts',{
                            operation:'synthesize',payload:request,localOnly:false,signal:options.signal
                        },{
                            ...preparation,
                            speechStream:{onAudio:options.onAudio,onProgress:options.onProgress,onRequest:options.onRequest}
                        });
                    }
                }
            });
        }
        if(model?.speech?.playback!=='native'){
            return this.fetchTTS(payload,signal,preparation);
        }
        this.#assertServiceConfigured(this.ttsService,'tts');
        if(signal?.aborted)throw normalizeAIRequestAbort(signal.reason);
        const selection=this.#providerRuntime.selection('tts');
        const request={
            ...payload,
            model:payload.model??selection.modelId,
            voice:payload.voice??this.#providerSpeechVoice(),
            speed:payload.speed??this.voiceSpeed
        };
        const playback=await this.#providerRuntime.request('tts',{
            operation:'synthesize',payload:request,localOnly:false,signal
        },{speechInputPrepared:true});
        if(signal?.aborted)throw normalizeAIRequestAbort(signal.reason);
        return {
            ...playback,
            play(options={}){
                return playback.play({...options,signal:options.signal??signal});
            }
        };
    }

    async fetchTTS(payload={},signal=null,{speechInputPrepared=false}={}){
        if(this.#providerSpeechModel()?.speech?.playback==='native'){
            const error=new Error('Native browser speech plays through prepareTTSPlayback and does not export audio.');
            error.code='ARCANE_AI_TTS_AUDIO_EXPORT_UNAVAILABLE';
            throw error;
        }
        const callId=this.#traceSpeech('fetchTTS.call',{payload,aborted:signal?.aborted});
        try{
            this.#assertServiceConfigured(this.ttsService,'tts');
            if(!payload
                ||!is.object(payload)
                ||is.array(payload)
                ||![Object.prototype,null].includes(Object.getPrototypeOf(payload))){
                const error=new TypeError('AI.fetchTTS requires a speech request object.');
                error.code='ARCANE_AI_TTS_REQUEST_INVALID';
                throw error;
            }
            const descriptors=Object.getOwnPropertyDescriptors(payload);
            const acceptedKeys=new Set([
                'model',
                'voice',
                'input',
                'textFormat',
                'responseFormat',
                'languageCode',
                'speed'
            ]);
            for(const key of Reflect.ownKeys(descriptors)){
                if(is.symbol(key)
                    ||!acceptedKeys.has(key)
                    ||!Object.hasOwn(descriptors[key],'value')){
                    const error=new TypeError(
                        'AI.fetchTTS accepts only model, voice, input, textFormat, responseFormat, languageCode, and speed data properties.'
                    );
                    error.code='ARCANE_AI_TTS_REQUEST_INVALID';
                    throw error;
                }
            }
            if(signal&&(
                !is.boolean(signal.aborted)
                ||!is.function(signal.addEventListener)
                ||!is.function(signal.removeEventListener)
            )){
                const error=new TypeError('AI.fetchTTS signal must be an AbortSignal.');
                error.code='ARCANE_AI_TTS_SIGNAL_INVALID';
                throw error;
            }
            if(signal?.aborted){
                throw normalizeAIRequestAbort(signal.reason);
            }

            const suppliedInput=descriptors.input?.value;
            if(!is.string(suppliedInput)||!suppliedInput.trim()){
                const error=new TypeError('AI.fetchTTS input must be nonempty text.');
                error.code='ARCANE_AI_TTS_INPUT_INVALID';
                throw error;
            }
            const input=speechInputPrepared===true||descriptors.textFormat?.value==='plain'
                ?suppliedInput
                :stripSpeechFormatting(suppliedInput);
            const selection=this.#providerRuntime.selection('tts');
            const requestedModel=descriptors.model?.value;
            if(requestedModel!==undefined
                &&(!is.string(requestedModel)
                    ||requestedModel.trim()!==requestedModel
                    ||!requestedModel)){
                const error=new TypeError(
                    'AI.fetchTTS model must be a nonempty trimmed string when provided.'
                );
                error.code='ARCANE_AI_TTS_MODEL_INVALID';
                throw error;
            }
            const model=requestedModel
                ||selection?.modelId
                ||this.modelTTS
                ||'';
            if(!model){
                const error=new TypeError('AI.fetchTTS model must be selected explicitly.');
                error.code='ARCANE_AI_TTS_MODEL_REQUIRED';
                throw error;
            }
            if(selection&&model!==selection.modelId){
                const error=new TypeError(
                    'AI.fetchTTS model must match the admitted TTS route.'
                );
                error.code='ARCANE_AI_TTS_MODEL_SELECTION_MISMATCH';
                throw error;
            }
            const requestedVoice=descriptors.voice?.value;
            if(requestedVoice!==undefined
                &&(!is.string(requestedVoice)
                    ||requestedVoice.trim()!==requestedVoice
                    ||!requestedVoice)){
                const error=new TypeError(
                    'AI.fetchTTS voice must be a nonempty trimmed string when provided.'
                );
                error.code='ARCANE_AI_TTS_VOICE_INVALID';
                throw error;
            }
            const voice=requestedVoice
                ?requestedVoice
                :selection
                    ?this.#providerSpeechVoice()
                    :this.#builtInSpeechDefaultVoice('tts',this.ttsService);
            if(!voice){
                const error=new TypeError(
                    'AI.fetchTTS requires a caller- or model-catalog-admitted voice.'
                );
                error.code='ARCANE_AI_TTS_VOICE_REQUIRED';
                throw error;
            }
            const requestedResponseFormat=descriptors.responseFormat?.value;
            if(requestedResponseFormat!==undefined
                &&(!is.string(requestedResponseFormat)
                    ||requestedResponseFormat.trim()!==requestedResponseFormat
                    ||!requestedResponseFormat)){
                const error=new TypeError(
                    'AI.fetchTTS responseFormat must be a nonempty trimmed string when provided.'
                );
                error.code='ARCANE_AI_TTS_RESPONSE_FORMAT_INVALID';
                throw error;
            }
            const responseFormat=requestedResponseFormat
                ||(selection?this.#providerSpeechResponseFormat():this.audioFormat)
                ||'';
            if(!responseFormat){
                const error=new TypeError('AI.fetchTTS responseFormat must be nonempty.');
                error.code='ARCANE_AI_TTS_RESPONSE_FORMAT_INVALID';
                throw error;
            }
            const speed=descriptors.speed
                ?Number(descriptors.speed.value)
                :this.voiceSpeed;
            if(!is.finite(speed)||speed<=0){
                const error=new RangeError('AI.fetchTTS speed must be a positive number.');
                error.code='ARCANE_AI_TTS_SPEED_INVALID';
                throw error;
            }

            const speechRequest={
                model,voice,input,responseFormat,speed,
                ...(descriptors.languageCode?{languageCode:descriptors.languageCode.value}:{})
            };
            if(selection){
                this.#traceSpeech('fetchTTS.dispatch',{
                    callId,selection,payload:speechRequest
                });
                const response=await this.#providerRuntime.request(
                    'tts',
                    {
                        operation:'synthesize',
                        payload:speechRequest,
                        localOnly:false,
                        signal
                    },
                    {speechInputPrepared:true}
                );
                this.#traceSpeech('fetchTTS.providerResult',{callId,response});
                if(signal?.aborted)throw normalizeAIRequestAbort(signal.reason);
                const audio=await this.#normalizeProviderSpeechBlob(response);
                if(signal?.aborted)throw normalizeAIRequestAbort(signal.reason);
                this.#traceSpeech('fetchTTS.result',{callId,audio});
                return audio;
            }

            this.#traceSpeech('fetchTTS.dispatch',{
                callId,service:this.ttsService,payload:speechRequest
            });
            const audio=await this.#requestBuiltInSpeechSynthesis(
                speechRequest,
                signal
            );
            this.#traceSpeech('fetchTTS.result',{callId,audio});
            return audio;
        }catch(error){
            this.#traceSpeech('fetchTTS.error',{callId,error});
            throw error;
        }
    }

    supportsTranscriptionCapture(){
        return this.#providerRuntime.supportsTranscriptionCapture();
    }

    createTranscriptionCapture(options={}){
        return this.#providerRuntime.createTranscriptionCapture(options);
    }

    async fetchSTT(audioFile,signal=null){
        const callId=this.#traceSpeech('fetchSTT.call',{audioFile,aborted:signal?.aborted});
        try{
            this.#assertServiceConfigured(this.sttService,'stt');
            if(signal&&(
                !is.boolean(signal.aborted)
                ||!is.function(signal.addEventListener)
                ||!is.function(signal.removeEventListener)
            )){
                const error=new TypeError('AI.fetchSTT signal must be an AbortSignal.');
                error.code='ARCANE_AI_STT_SIGNAL_INVALID';
                throw error;
            }
            if(signal?.aborted){
                throw normalizeAIRequestAbort(signal.reason);
            }

            if(this.#usesProviderRuntime('stt',this.sttService)){
                const response=await this.#providerRuntime.request(
                    'stt',
                    {
                        operation:'transcribe',
                        payload:{
                            audio:audioFile,
                            mimeType:is.function(globalThis.Blob)
                                &&audioFile instanceof Blob
                                ?String(audioFile.type||'audio/webm')
                                :'audio/webm',
                            model:this.#providerRuntime.selection('stt')?.modelId
                        },
                        localOnly:false,
                        signal
                    }
                );
                this.#traceSpeech('fetchSTT.providerResult',{callId,response});
                const text=is.string(response)
                    ?response
                    :response?.text;
                if(!is.string(text)){
                    const error=new TypeError(
                        'Arcane returned an invalid provider speech transcription.'
                    );
                    error.code='ARCANE_AI_STT_PROVIDER_TRANSCRIPT_INVALID';
                    throw error;
                }
                if(signal?.aborted)throw normalizeAIRequestAbort(signal.reason);
                this.#traceSpeech('fetchSTT.result',{callId,text});
                return text;
            }

            const text=await this.#requestBuiltInSpeechTranscription(
                {
                    audio:audioFile,
                    mimeType:String(audioFile?.type||'audio/webm'),
                    model:this.modelSTT
                },
                signal
            );
            if(signal?.aborted)throw normalizeAIRequestAbort(signal.reason);
            this.#traceSpeech('fetchSTT.result',{callId,text});
            return text;
        }catch(error){
            this.#traceSpeech('fetchSTT.error',{callId,error});
            throw error;
        }
    }

    stopAudio(){
        const callId=this.#traceSpeech('stopAudio.call',{
            remainder:this.audioMessageChunks,queuedJobs:this.speechJobs.length
        });
        for(const playback of this.#preparedSpeechPlaybacks) playback.stop();
        for(const playback of this.#nativeSpeechPlaybacks) playback.stop();
        this.speechGeneration+=1;
        this.speechResumeAttempt+=1;
        this.speechResumePending=false;
        this.#speechResumeContext=null;
        this.speechScheduleGeneration=this.speechGeneration;
        this.speechScheduleContext=null;
        this.speechScheduleTime=0;
        this.audioMessageChunks='';
        this.#markdownSpeech.reset();
        this.#streamSpeechOptions=null;
        this.#clearSpeechUnlock();

        for(const job of this.speechJobs){
            job.abortController?.abort();
            job.nativeControl?.stop();
            job.state='cancelled';
            this.#traceSpeechJob('queue.cancelled',job,{reason:'stopAudio',callId});
            job.resolvePlayback?.(false);
            job.resolvePlayback=null;

            if(job.sourceNode){
                job.sourceNode.onended=null;
            }
        }

        for(const sourceNode of this.sourceNodes){
            sourceNode.onended=null;

            if(sourceNode.__arcaneStarted){
                try{
                    sourceNode.stop();
                }catch(error){
                    arcaneLogging.warn('AI audio could not be stopped cleanly.',error);
                }
            }

            sourceNode.disconnect?.();
        }

        this.speechJobs.splice(0);
        this.sourceNodes.splice(0);
        this.currentSpeechJob=null;
        this.isSpeaking=this.#nativeSpeechPlaybacks.size>0;
        this.#traceSpeech('stopAudio.result',{callId,result:true});
        return true;
    }

    async resumeAudio(audioContext=null,fromUserGesture=true){
        const callId=this.#traceSpeech('resumeAudio.call',{
            fromUserGesture,audioContextState:audioContext?.state
        });
        if(this.muted){
            this.#traceSpeech('resumeAudio.result',{callId,result:false,reason:'muted'});
            return false;
        }

        if(!audioContext&&this.#providerSpeechModel()?.speech?.playback==='native'){
            const control=this.currentSpeechJob?.nativeControl;
            if(control&&control.resume()===false)return false;
            this.#requestSpeechPlayback();
            return true;
        }

        if(fromUserGesture){
            this.#clearSpeechUnlock();
        }

        let attempt=0;
        let context;
        let preparedGroup = null;
        let output = null;

        try{
            context=audioContext||this.#getSpeechAudioContext();
            output = this.#audioOutput?.context === context ? this.#audioOutput : null;
            if(output?.disposing || output?.disposed) return false;
            preparedGroup = this.speechJobs.find(function findPreparedResumeOwner(job) {
                return job.preparedPlayback?.context === context;
            })?.preparedPlayback ?? null;
            if(preparedGroup?.paused || preparedGroup?.stopped) return false;
            if(output?.suspending) {
                await output.suspending;
                if(output.disposing || output.disposed || preparedGroup?.paused || preparedGroup?.stopped) return false;
            }
            this.#traceSpeech('resumeAudio.context',{
                callId,state:context.state,audioTime:context.currentTime,
                sampleRate:context.sampleRate
            });

            if(context.state==='running'){
                this.#clearSpeechUnlock();
                this.#requestSpeechPlayback();
                this.#traceSpeech('resumeAudio.result',{callId,result:true});
                return true;
            }

            if(!is.function(context.resume)){
                this.#waitForSpeechGesture(null,context);
                this.#traceSpeech('resumeAudio.result',{
                    callId,result:false,reason:'resume-unavailable'
                });
                return false;
            }

            attempt=++this.speechResumeAttempt;
            this.speechResumePending=true;
            this.#speechResumeContext=context;
            await context.resume();
            if(output?.disposing || output?.disposed) return false;
            if(preparedGroup?.stopped) return false;
            if(preparedGroup?.paused) {
                let suspension;
                try {
                    suspension = Promise.resolve(context.suspend());
                    if(output) output.suspending = suspension;
                    await suspension;
                } catch(error) {
                    output?.reportError(error);
                    throw error;
                } finally {
                    if(output?.suspending === suspension) output.suspending = null;
                }
                if(attempt === this.speechResumeAttempt) {
                    this.speechResumePending = false;
                    this.#speechResumeContext = null;
                }
                return false;
            }
            this.#traceSpeech('resumeAudio.resumed',{
                callId,state:context.state,audioTime:context.currentTime
            });

            if(attempt!==this.speechResumeAttempt){
                this.#traceSpeech('resumeAudio.result',{
                    callId,result:context.state==='running',reason:'superseded'
                });
                return context.state==='running';
            }

            this.speechResumePending=false;
            this.#speechResumeContext=null;
            if(output) {
                output.error = null;
                output.publish();
            }

            if(context.state==='running'){
                this.#clearSpeechUnlock();
                this.#requestSpeechPlayback();
                this.#traceSpeech('resumeAudio.result',{callId,result:true});
                return true;
            }
        }catch(error){
            this.#traceSpeech('resumeAudio.error',{callId,error,state:context?.state});
            if(output?.disposing || output?.disposed) return false;
            if(preparedGroup?.stopped || preparedGroup?.paused) return false;
            if(attempt&&attempt!==this.speechResumeAttempt){
                return context?.state==='running';
            }

            if(attempt===this.speechResumeAttempt){
                this.speechResumePending=false;
                this.#speechResumeContext=null;
            }
            output?.reportError(error);
            if(preparedGroup && error?.name !== 'NotAllowedError') {
                for(const job of preparedGroup.jobs) this.#failSpeechJob(job, error, 'playback-resume');
                return false;
            }
            if(context?.state==='closed'){
                this.#clearSpeechUnlock();
                const jobs=this.speechJobs.filter(function usesClosedSpeechContext(job){
                    return job.audioContext===context;
                });
                if(!jobs.length){
                    this.#publishTTSFailure(error,{
                        boundary:'playback-resume',
                        generation:this.speechGeneration
                    });
                }
                for(const job of jobs){
                    this.#failSpeechJob(job,error,'playback-resume');
                }
                return false;
            }
            this.#waitForSpeechGesture(error,context);
            if(error?.name!=='NotAllowedError'){
                this.#publishTTSFailure(error,{
                    boundary:'playback-resume',
                    generation:this.speechGeneration
                });
            }
            return false;
        }

        this.#waitForSpeechGesture(null,context);
        this.#traceSpeech('resumeAudio.result',{
            callId,result:false,reason:'waiting-for-gesture',state:context?.state
        });
        return false;
    }

    async playAudio(
        audioChunks=[],
        audioContext=null,
        sourceNode=null,
        audioType=this.audioType,
        speechJob=null
    ){
        this.#traceSpeech('playAudio.call',{
            audioChunks,audioType,jobId:speechJob?.diagnosticId
        });
        const job=speechJob||{
            diagnosticId:++this.#speechJobSequence,
            abortController:null,
            audioBuffer:null,
            audioContext:null,
            generation:this.speechGeneration,
            scheduledEnd:null,
            scheduledStart:null,
            sourceNode:null,
            state:'decoding',
            text:''
        };

        if(!speechJob){
            this.speechJobs.push(job);
        }

        if(this.muted||job.generation!==this.speechGeneration
            ||job.preparedPlayback?.stopped||['cancelled','failed'].includes(job.state)){
            return this.#cancelSpeechJob(job);
        }

        try{
            job.state='decoding';
            const playbackContext=sourceNode?.context
                ||audioContext
                ||this.#getSpeechAudioContext();
            // Retain the actual output before asynchronous decoding so disposal
            // can cancel this job without cancelling unrelated synthesis.
            job.audioContext=playbackContext;
            const audioBlob=new Blob(audioChunks,{type:audioType});
            const arrayBuffer=await audioBlob.arrayBuffer();
            const audioBuffer=await playbackContext.decodeAudioData(arrayBuffer);
            this.#traceSpeechJob('decode.result',job,{
                duration:audioBuffer.duration,sampleRate:audioBuffer.sampleRate,
                channels:audioBuffer.numberOfChannels,audioBuffer
            });

            if(this.muted||job.generation!==this.speechGeneration
                ||job.preparedPlayback?.stopped||['cancelled','failed'].includes(job.state)){
                return this.#cancelSpeechJob(job);
            }

            const preparedSource=sourceNode||playbackContext.createBufferSource();
            const runtime=this;

            preparedSource.buffer=audioBuffer;
            preparedSource.connect(playbackContext.destination);
            preparedSource.__arcaneStarted=false;
            preparedSource.onended=function finishQueuedSpeechSource(){
                runtime.#traceSpeechJob('playback.ended',job);
                runtime.nextSentance(job);
            };
            job.audioBuffer=audioBuffer;
            job.audioContext=preparedSource.context||playbackContext;
            job.sourceNode=preparedSource;
            job.state='ready';
            this.#traceSpeechJob('queue.ready',job);
            this.sourceNodes.push(preparedSource);
            this.#requestSpeechPlayback();
            return true;
        }catch(error){
            return this.#failSpeechJob(job,error,'decode');
        }
    }

    #requestSpeechPlayback(){
        const runtime=this;
        this.#pumpSpeechPlayback().catch(
            function reportSpeechPlaybackFailure(error){
                const job=runtime.speechJobs[0];
                if(job){
                    runtime.#failSpeechJob(job,error,'playback-start');
                    return;
                }
                arcaneLogging.error('AI audio playback failed without an active speech job.',error);
            }
        );
    }

    async #completeNativeSpeechJob(job,played){
        if(job.generation!==this.speechGeneration||job.state!=='scheduled')return;
        if(!played){
            this.#cancelSpeechJob(job);
            this.#requestSpeechPlayback();
            return;
        }
        // Playback completion excludes the trailing gap, just as it does for buffers.
        job.resolvePlayback?.(true);
        job.resolvePlayback=null;
        if(job.pauseAfterMs>0){
            const signal=job.abortController.signal;
            await new Promise(function waitForNativeSpeechPause(resolve){
                let timer=null;
                function finish(){
                    globalThis.clearTimeout(timer);
                    signal.removeEventListener('abort',finish);
                    resolve();
                }
                signal.addEventListener('abort',finish,{once:true});
                if(signal.aborted){finish();return;}
                timer=globalThis.setTimeout(finish,job.pauseAfterMs);
            });
        }
        if(job.generation!==this.speechGeneration||job.state!=='scheduled')return;
        this.nextSentance(job);
    }

    #waitForPrecedingSpeechClock(job){
        const context=this.speechScheduleContext;
        const deadline=this.speechScheduleTime;
        if(!context||deadline<=context.currentTime)return Promise.resolve(true);
        const signal=job.abortController.signal;
        job.precedingSpeechContext=context;
        return new Promise(function waitForScheduledSpeechGap(resolve,reject){
            let timer=null;
            let settled=false;
            function finish(value,error=null){
                if(settled)return;
                settled=true;
                globalThis.clearTimeout(timer);
                signal.removeEventListener('abort',cancel);
                context.removeEventListener('statechange',schedule);
                if(job.precedingSpeechContext===context)job.precedingSpeechContext=null;
                if(error)reject(error);
                else resolve(value);
            }
            function cancel(){finish(false);}
            function schedule(){
                globalThis.clearTimeout(timer);
                if(signal.aborted){cancel();return;}
                const remaining=deadline-context.currentTime;
                if(remaining<=0){finish(true);return;}
                if(context.state==='closed'){
                    finish(false,new Error('The preceding speech audio context closed before its queued pause ended.'));
                    return;
                }
                // A suspended audio clock resumes through its owning state event.
                if(context.state==='running')timer=globalThis.setTimeout(schedule,remaining*1000);
            }
            signal.addEventListener('abort',cancel,{once:true});
            context.addEventListener('statechange',schedule);
            schedule();
        });
    }

    #releaseNativeSpeechPlayback(control){
        this.#nativeSpeechPlaybacks.delete(control);
        this.isSpeaking=this.#nativeSpeechPlaybacks.size>0||this.speechJobs.some(
            function hasPlayingSpeech(job){return job.state==='scheduled';}
        );
        this.#requestSpeechPlayback();
    }

    async #pumpSpeechPlayback(){
        if(this.speechPlaybackStarting||this.muted||this.#nativeSpeechPlaybacks.size){
            return false;
        }

        this.speechPlaybackStarting=true;
        let activeJob=null;

        try{
            if(this.speechScheduleGeneration!==this.speechGeneration){
                this.speechScheduleGeneration=this.speechGeneration;
                this.speechScheduleContext=null;
                this.speechScheduleTime=0;
            }

            let index=0;
            let scheduled=false;

            while(index<this.speechJobs.length&&!this.muted){
                const job=this.speechJobs[index];
                activeJob=job||null;

                if(!job){
                    break;
                }

                if(job.generation!==this.speechGeneration||['cancelled','failed'].includes(job.state)){
                    this.#removeSpeechJob(job);
                    continue;
                }

                if(job.nativePlayback){
                    // Native speech has no buffer duration: actual completion owns
                    // the next turn, including when it follows buffered audio.
                    if(index!==0||job.state!=='ready')break;
                    if(!await this.#waitForPrecedingSpeechClock(job)
                        ||job.generation!==this.speechGeneration||this.muted
                        ||['cancelled','failed'].includes(job.state)){
                        return this.#cancelSpeechJob(job);
                    }
                    job.state='scheduled';
                    this.currentSpeechJob=job;
                    this.isSpeaking=true;
                    job.nativeControl=job.nativePlayback.play({signal:job.abortController.signal});
                    const control=job.nativeControl;
                    this.#nativeSpeechPlaybacks.add(control);
                    // A reported native control error need not mean the browser
                    // released its utterance. Keep Stop ownership until it does.
                    Promise.resolve(control.released??control.finished).then(
                        ()=>this.#releaseNativeSpeechPlayback(control),
                        ()=>this.#releaseNativeSpeechPlayback(control)
                    );
                    job.nativeControl.finished.then(
                        played=>this.#completeNativeSpeechJob(job,played)
                    ).catch(error=>this.#failSpeechJob(job,error,'playback-start'));
                    return true;
                }

                if(!['ready','scheduled'].includes(job.state)||!job.sourceNode?.buffer){
                    break;
                }

                const audioContext=job.sourceNode.context||job.audioContext;

                if(job.preparedPlayback?.paused) break;
                if(this.#audioOutput?.context === audioContext && this.#audioOutput.suspending) {
                    this.resumeAudio(audioContext, false);
                    return scheduled;
                }

                if(audioContext.state!=='running'){
                    this.#waitForSpeechGesture(null,audioContext);

                    if(!this.speechResumePending){
                        this.resumeAudio(audioContext,false);
                    }

                    return scheduled;
                }

                if(job.state==='scheduled'){
                    if(job.scheduledEnd===null){
                        break;
                    }
                    index+=1;
                    continue;
                }

                if(
                    this.muted
                    ||job.generation!==this.speechGeneration
                    ||job.state!=='ready'
                ){
                    continue;
                }

                try{
                    const duration=Number(job.audioBuffer?.duration);
                    const hasKnownDuration=is.finite(duration)&&duration>0;
                    const currentTime=Number(audioContext.currentTime)||0;
                    const previousContext=this.speechScheduleContext;
                    const remainingDelay=previousContext
                        ?Math.max(
                            0,
                            this.speechScheduleTime
                                -(Number(previousContext.currentTime)||0)
                        )
                        :0;
                    const scheduledStart=Math.max(
                        currentTime,
                        previousContext===audioContext
                            ?this.speechScheduleTime
                            :currentTime+remainingDelay
                    );
                    job.state='scheduled';
                    job.scheduledStart=scheduledStart;
                    job.scheduledEnd=hasKnownDuration
                        ?scheduledStart+duration+(job.pauseAfterMs??0)/1000
                        :null;
                    job.sourceNode.__arcaneStarted=true;
                    if(!this.currentSpeechJob){
                        this.currentSpeechJob=job;
                    }
                    this.isSpeaking=true;
                    job.sourceNode.start(scheduledStart);
                    if(job.preparedPlayback && !job.preparedPlayback.error) {
                        job.preparedPlayback.publish('scheduled');
                    }
                    this.#traceSpeechJob('playback.scheduled',job,{
                        audioEnd:hasKnownDuration?scheduledStart+duration:null,
                        previousScheduledEnd:this.speechScheduleTime,
                        sameAudioContext:previousContext===audioContext,
                        gapSeconds:previousContext===audioContext
                            ?scheduledStart-this.speechScheduleTime:null
                    });
                    scheduled=true;
                    this.speechScheduleContext=audioContext;
                    if(job.scheduledEnd===null){
                        this.speechScheduleTime=0;
                        break;
                    }
                    this.speechScheduleTime=job.scheduledEnd;
                    index+=1;
                }catch(error){
                    this.#failSpeechJob(job,error,'playback-start');
                }
            }
            return scheduled;
        }catch(error){
            if(activeJob){
                this.#failSpeechJob(activeJob,error,'playback-start');
            }else if(!this.muted&&!isAIRequestAbort(error)){
                arcaneLogging.error('AI audio playback failed without an active speech job.',error);
            }
            return false;
        }finally{
            this.speechPlaybackStarting=false;
            const output = this.#audioOutput;
            const nextJob=this.speechJobs.find(function findFirstUnscheduledSpeechJob(job){
                return job.state!=='scheduled';
            });

            if(
                !this.muted
                &&!this.speechAwaitingGesture
                &&!this.speechResumePending
                &&!this.speechJobs.some(function hasPendingOutputSuspension(job){
                    return output?.suspending && (job.audioContext === output.context
                        || job.preparedPlayback?.context === output.context);
                })
                &&!this.speechJobs.some(function hasPausedPreparedPlayback(job) {
                    return job.preparedPlayback?.paused;
                })
                &&!this.speechJobs.some(
                    function hasScheduledSpeechWithoutDuration(job){
                        return job.state==='scheduled'
                            &&job.scheduledEnd===null;
                    }
                )
                &&nextJob?.state==='ready'
                &&(!nextJob.nativePlayback||this.speechJobs[0]===nextJob)
            ){
                this.#requestSpeechPlayback();
            }
        }

        return false;
    }

    nextSentance(job=this.currentSpeechJob){
        this.#traceSpeech('nextSentance.call',{jobId:job?.diagnosticId});
        if(!job||job.generation!==this.speechGeneration){
            return false;
        }

        if(job.sourceNode){
            job.sourceNode.onended=null;
        }

        if(!job.nativePlayback&&job.scheduledEnd===null&&job.pauseAfterMs>0){
            this.speechScheduleContext=job.audioContext;
            this.speechScheduleTime=
                (Number(job.audioContext?.currentTime)||0)+job.pauseAfterMs/1000;
        }
        job.state='complete';
        this.#traceSpeechJob('queue.complete',job);
        this.#removeSpeechJob(job);

        if(this.currentSpeechJob===job){
            this.currentSpeechJob=this.speechJobs.find(
                function findNextScheduledSpeechJob(candidate){
                    return candidate.state==='scheduled';
                }
            )||null;
        }
        this.isSpeaking=this.#nativeSpeechPlaybacks.size>0||this.speechJobs.some(
            function hasScheduledSpeechJob(candidate){
                return candidate.state==='scheduled';
            }
        );

        this.#requestSpeechPlayback();
        return true;
    }

    #cancelSpeechJob(job){
        job.abortController?.abort();
        job.nativeControl?.stop();
        job.state='cancelled';
        this.#traceSpeechJob('queue.cancelled',job);
        this.#removeSpeechJob(job);
        if(this.currentSpeechJob===job)this.currentSpeechJob=null;
        this.isSpeaking=this.#nativeSpeechPlaybacks.size>0||this.speechJobs.some(function hasActiveSpeech(candidate){
            return candidate.state==='scheduled';
        });
        return false;
    }

    #publishTTSFailure(error,{
        boundary='synthesis',
        generation=this.speechGeneration
    }={}){
        if(
            generation!==this.speechGeneration
            ||this.muted
            ||isAIRequestAbort(error)
        ){
            return false;
        }

        const boundaries=new Set([
            'synthesis',
            'decode',
            'playback-start',
            'playback-resume'
        ]);
        const normalizedBoundary=boundaries.has(boundary)
            ?boundary
            :'synthesis';
        const reason=`tts-${normalizedBoundary}-rejected`;
        const operationId=
            `${this.#events.instanceId}:tts-failure:${(++this.#speechFailureSequence).toString(36)}`;

        arcaneLogging.error(`AI speech ${normalizedBoundary} failed.`,error);

        try{
            const {occurrence}=this.#events.dispatch(
                AI_TTS_FAILURE_EVENT,
                completeValue({
                    ai:this,
                    boundary:normalizedBoundary,
                    error,
                    generation,
                    reason
                }),
                {
                    operationId,
                    publicDetail:completeValue({
                        boundary:normalizedBoundary,
                        ...(is.string(error?.code)?{code:error.code}:{}),
                        generation,
                        reason
                    })
                }
            );
            const hostWindow=globalThis.window;
            if(hostWindow){
                projectArcaneDOMEvent(hostWindow,occurrence);
            }
        }catch(reportingError){
            arcaneLogging.error(
                'AI speech failure could not be published to the runtime event boundary.',
                reportingError
            );
        }

        return true;
    }

    #failSpeechJob(job,error,boundary='synthesis'){
        if(job.state==='failed'||job.state==='cancelled'){
            return false;
        }

        job.state='failed';
        job.preparedPlayback?.fail(error);
        this.#traceSpeechJob('queue.failed',job,{boundary,error});

        this.#publishTTSFailure(error,{
            boundary,
            generation:job.generation
        });

        if(job.sourceNode){
            job.sourceNode.onended=null;
        }

        this.#removeSpeechJob(job);

        if(this.currentSpeechJob===job){
            this.currentSpeechJob=this.speechJobs.find(
                function findRemainingScheduledSpeechJob(candidate){
                    return candidate.state==='scheduled';
                }
            )||null;
        }
        this.isSpeaking=this.#nativeSpeechPlaybacks.size>0||this.speechJobs.some(
            function hasRemainingScheduledSpeechJob(candidate){
                return candidate.state==='scheduled';
            }
        );

        this.#requestSpeechPlayback();
        return false;
    }

    #removeSpeechJob(job){
        job.resolvePlayback?.(job.state==='complete');
        job.resolvePlayback=null;
        const jobIndex=this.speechJobs.indexOf(job);

        if(jobIndex>=0){
            this.speechJobs.splice(jobIndex,1);
        }

        const sourceIndex=this.sourceNodes.indexOf(job.sourceNode);

        if(sourceIndex>=0){
            this.sourceNodes.splice(sourceIndex,1);
        }

        job.sourceNode?.disconnect?.();
    }

    #waitForSpeechGesture(error=null,audioContext=null){
        if(this.speechUnlockHandler){
            return false;
        }
        this.#traceSpeech('playback.waitingForGesture',{
            error,audioContextState:audioContext?.state
        });

        const runtime=this;
        const target=globalThis.window;

        this.speechAwaitingGesture=true;
        this.#speechUnlockContext=audioContext;
        const preparedJob = this.speechJobs.find(function preparedPlaybackForGesture(job) {
            return job.preparedPlayback?.context === audioContext;
        });
        if(preparedJob && !preparedJob.preparedPlayback.paused && !preparedJob.preparedPlayback.error) {
            preparedJob.preparedPlayback.publish('waiting-for-gesture');
        }
        this.speechUnlockHandler=function unlockSpeechFromUserGesture(){
            if(preparedJob?.preparedPlayback.paused || preparedJob?.preparedPlayback.stopped) return false;
            runtime.#clearSpeechUnlock();
            return runtime.resumeAudio(audioContext);
        };

        target?.addEventListener?.(
            'pointerdown',
            this.speechUnlockHandler,
            {capture:true,once:true}
        );
        target?.addEventListener?.(
            'keydown',
            this.speechUnlockHandler,
            {capture:true,once:true}
        );

        if(error?.name&&error.name!=='NotAllowedError'){
            arcaneLogging.info('AI speech is waiting for audio playback permission.');
        }

        return true;
    }

    #clearSpeechUnlock(){
        if(this.speechUnlockHandler){
            const target=globalThis.window;
            target?.removeEventListener?.(
                'pointerdown',
                this.speechUnlockHandler,
                true
            );
            target?.removeEventListener?.(
                'keydown',
                this.speechUnlockHandler,
                true
            );
        }

        this.speechUnlockHandler=null;
        this.#speechUnlockContext=null;
        this.speechAwaitingGesture=false;
    }
}

installAIUserReadyRegistration();

function installAIUserReadyRegistration(){
    const hostWindow=globalThis.window;
    if(!hostWindow){
        return null;
    }
    if(hostWindow.user?.ready){
        instantiateAI();
        return null;
    }

    const existingDescriptor=Object.getOwnPropertyDescriptor(
        globalThis,
        AI_USER_READY_REGISTRATION_KEY
    );
    if(existingDescriptor){
        const existing=Object.hasOwn(existingDescriptor,'value')
            ?existingDescriptor.value
            :null;
        if(existing?.protocol!==AI_USER_READY_REGISTRATION_PROTOCOL
            ||!is.function(existing.dispose)){
            throw aiInitializationError(
                AI_INITIALIZATION_ERROR_CODES.userReadyRegistrationCollision,
                AI_INITIALIZATION_REASONS.userReadyRegistrationCollision,
                'The AI user-readiness registration collides with an incompatible realm owner.'
            );
        }
        return existing;
    }

    let registration;
    let unsubscribe=null;
    function disposeAIUserReadyRegistration(){
        unsubscribe?.();
        unsubscribe=null;
        const descriptor=Object.getOwnPropertyDescriptor(
            globalThis,
            AI_USER_READY_REGISTRATION_KEY
        );
        if(descriptor?.value===registration){
            delete globalThis[AI_USER_READY_REGISTRATION_KEY];
        }
    }
    registration=completeValue({
        protocol:AI_USER_READY_REGISTRATION_PROTOCOL,
        dispose:disposeAIUserReadyRegistration
    });
    unsubscribe=arcaneEvents.subscribe(
        'user-entity-loaded',
        function initializeAIFromCanonicalUser(){
            if(!globalThis.window?.user?.ready)return;
            registration.dispose();
            instantiateAI();
        }
    );
    Object.defineProperty(
        globalThis,
        AI_USER_READY_REGISTRATION_KEY,
        {
            value:registration,
            configurable:true,
            enumerable:false,
            writable:true
        }
    );
    if(globalThis.window?.user?.ready){
        registration.dispose();
        instantiateAI();
        return null;
    }
    return registration;
}

function instantiateAI() {
    const hostWindow=globalThis.window;
    if(!hostWindow?.user?.ready){
        return;
    }

    if(!hostWindow.ai){
        const preferences=getAIPreferencesForRuntime(hostWindow.user);
        const runtimeOptions=getAIPreferenceRuntimeOptions(hostWindow.user);

        hostWindow.ai=new AI(
            preferences[0],
            preferences[1],
            preferences[2],
            preferences[3],
            preferences[4],
            preferences[5],
            runtimeOptions??undefined
        );

        hostWindow.ai.ready=true;

        hostWindow.ai[AI_PUBLISH_READY]();

    }
}

export default AI;

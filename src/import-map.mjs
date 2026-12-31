import Is from 'strong-type';
import {appBaseHref,resolveAppRoot} from './app-layout.mjs';
import {lstat,mkdir,readFile as readFileFromDisk,readdir,realpath,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {SDK_VERSION} from './constants.mjs';
import {listRuntimeFiles} from './runtime.mjs';
import {readInstalledSdkLayout,installedRuntimeFiles,installedRuntimeTarget} from './sdk-runtime-layout.mjs';

const is = new Is(false);

export const IMPORT_MAP_RELATIVE_PATH='modules/arcane.importmap.json';
export const MANAGED_IMPORT_MAP_ATTRIBUTE='data-arcane-import-map';

const JAVASCRIPT_EXTENSION=/\.(?:js|mjs)$/u;
const RESOURCE_EXTENSION=/\.(?:m?js|html?|css|wasm|svg|png|gif|jpe?g|webp|avif|ico|bmp|woff2?|ttf|otf|eot|mp3|wav|ogg|oga|opus|m4a|mp4|webm|ogv|vtt)(?:[?#]|$)/iu;
const PERSISTENT_CHAT_IMPORT='#arcane/persistent-ai-chat-session';
const PERSISTENT_CHAT_MODULE='modules/PersistentAIChatSession.js';
const SDK_BROWSER_ENTRY='sdk/event-manager.mjs';
const SDK_BROWSER_AI_ENTRY='sdk/ai/browser-wasm.mjs';
const SDK_BROWSER_SPEECH_ENTRY='sdk/ai/browser-speech.mjs';
const STATIC_RUNTIME_PACKAGE_IMPORTS=new Map([
    ['arcane-os/preference-store','modules/PreferenceStore.js'],
    ['arcane-os/speech-playback','modules/SpeechPlayback.js'],
    ['arcane-os/ai','modules/AI.js'],
    ['arcane-os/ai-preference-tuple','modules/AIPreferenceTuple.js'],
    ['arcane-os/ai-preference-runtime','modules/AIPreferenceRuntime.js'],
    ['arcane-os/ai-provider-runtime','modules/AIProviderRuntime.js'],
    ['arcane-os/ai-runtime-state','modules/AIRuntimeState.js'],
    ['arcane-os/model-definition','modules/ModelDefinition.js'],
    ['arcane-os/conversation-timebox','modules/ConversationTimebox.js'],
    ['arcane-os/conversation-action-items','modules/ConversationActionItems.js'],
    ['arcane-os/conversation-closing-report','modules/ConversationClosingReport.js'],
    ['arcane-os/chat-records','modules/ChatRecords.js'],
    ['arcane-os/app-data-scope','modules/AppDataScope.js'],
    ['arcane-os/core-local-model-catalog','modules/CoreLocalModelCatalog.js'],
    ['arcane-os/dbopfs-document-library','modules/DBOPFSDocumentLibrary.js'],
    ['arcane-os/local-ai-readiness','modules/LocalAIReadiness.js'],
    ['arcane-os/ollama-model-identifier','modules/OllamaModelIdentifier.js'],
    ['arcane-os/mail','modules/MailApi.mjs']
]);
const SDK_BROWSER_SELF_IMPORTS=new Map([
    ['arcane-os/event-manager',SDK_BROWSER_ENTRY],
    ['arcane-os/websocket-client','sdk/websocket-client.mjs'],
    ['arcane-os/core/client','sdk/core/client.mjs'],
    ['arcane-os/core/contracts','sdk/core/contracts.mjs'],
    ['arcane-os/core/roshi-bootstrap','sdk/core/roshi-bootstrap.mjs'],
    ['arcane-os/core/roshi-actions','sdk/core/roshi-actions.mjs'],
    ['arcane-os/core/native-diagnostics','sdk/core/native-diagnostics.mjs'],
    ['arcane-os/document-acquisition','sdk/document-acquisition.mjs'],
    ['arcane-os/logging','sdk/logging.mjs'],
    ['arcane-os/browser-device','sdk/browser-device.mjs'],
    ['arcane-os/pwa','sdk/pwa.mjs'],
    ['arcane-os/speech-text','sdk/speech-text.mjs'],
    ['arcane-os/ai/browser-wasm',SDK_BROWSER_AI_ENTRY],
    ['arcane-os/ai/core-local','sdk/ai/core-local.mjs'],
    ['arcane-os/ai/core-onnx','sdk/ai/core-onnx.mjs'],
    ['arcane-os/ai/core-image','sdk/ai/core-image.mjs'],
    ['arcane-os/ai/core-model-assets','sdk/ai/core-model-assets.mjs'],
    ['arcane-os/ai/model-observation','sdk/ai/model-observation.mjs'],
    ['arcane-os/ai/browser-decisions','sdk/ai/browser-decisions.mjs'],
    ['arcane-os/ai/tool-text-stream','sdk/ai/tool-text-stream.mjs'],
    ['arcane-os/ai/token-accounting','sdk/ai/token-accounting.mjs'],
    ['arcane-os/ai/twin-cloud','sdk/ai/twin-cloud.mjs'],
    ['arcane-os/ai/roshi-models','sdk/ai/roshi-models.mjs'],
    ['arcane-os/ai/roshi-speech','sdk/ai/roshi-speech.mjs'],
    ['arcane-os/ai/antigravity-cli','sdk/ai/antigravity-cli.mjs'],
    ['arcane-os/ai/browser-speech',SDK_BROWSER_SPEECH_ENTRY]
]);
function fail(message,code='ARCANE_IMPORT_MAP_INVALID'){
    const error=new Error(message);
    error.code=code;
    throw error;
}

function throwIfAborted(signal){
    if(!signal?.aborted)return;
    const error=signal.reason instanceof Error?signal.reason:new Error('Operation cancelled.');
    if(error.code===undefined)error.code='ARCANE_CANCELLED';
    throw error;
}

async function emit(onEvent,event){
    if(!is.function(onEvent))return null;
    try{
        await onEvent(event);
        return null;
    }catch(error){
        return error;
    }
}

function compareText(left,right){
    const leftText=String(left);
    const rightText=String(right);
    if(leftText<rightText)return -1;
    if(leftText>rightText)return 1;
    return 0;
}

function safeRelativePath(value,label='path'){
    if(!is.string(value)||!value||value.includes('\\')||value.includes('\0')
        ||path.posix.isAbsolute(value)||path.posix.normalize(value)!==value
        ||value==='.'||value.startsWith('../')||value.includes('/../')){
        fail(`Import-map ${label} is unsafe: ${String(value)}.`);
    }
    return value;
}

function normalizedDocumentPaths(entry,documents){
    if(documents===undefined)return [entry];
    if(!is.array(documents)||documents.length===0){
        fail('Import-map documents must be a non-empty array of application-relative paths.');
    }
    const normalized=[];
    for(const [index,value] of documents.entries()){
        const relative=safeRelativePath(value,`documents[${String(index)}]`);
        if(!normalized.includes(relative))normalized.push(relative);
    }
    if(!normalized.includes(entry)){
        fail(`Import-map documents must include the configured application entry: ${entry}.`);
    }
    return [
        entry,
        ...normalized.filter(relative=>relative!==entry).sort(compareText)
    ];
}

function decodedEscape(source,index){
    const character=source[index];
    if(/[1-9]/u.test(character)||(character==='0'&&/[0-9]/u.test(source[index+1]??''))){
        fail('Import-map scan found an octal or decimal string escape.');
    }
    const simple={b:'\b',f:'\f',n:'\n',r:'\r',t:'\t',v:'\v','0':'\0'};
    if(Object.hasOwn(simple,character))return {value:simple[character],next:index+1};
    if(character==='\n')return {value:'',next:index+1};
    if(character==='\r')return {value:'',next:source[index+1]==='\n'?index+2:index+1};
    if(character==='\u2028'||character==='\u2029')return {value:'',next:index+1};
    if(character==='x'){
        const digits=source.slice(index+1,index+3);
        if(!/^[a-f0-9]{2}$/iu.test(digits))fail('Import-map scan found an invalid hexadecimal string escape.');
        return {value:String.fromCodePoint(Number.parseInt(digits,16)),next:index+3};
    }
    if(character==='u'){
        if(source[index+1]==='{'){
            const close=source.indexOf('}',index+2);
            const digits=close<0?'':source.slice(index+2,close);
            if(!/^[a-f0-9]{1,6}$/iu.test(digits))fail('Import-map scan found an invalid Unicode string escape.');
            const point=Number.parseInt(digits,16);
            if(point>0x10ffff)fail('Import-map scan found an out-of-range Unicode string escape.');
            return {value:String.fromCodePoint(point),next:close+1};
        }
        const digits=source.slice(index+1,index+5);
        if(!/^[a-f0-9]{4}$/iu.test(digits))fail('Import-map scan found an invalid Unicode string escape.');
        return {value:String.fromCodePoint(Number.parseInt(digits,16)),next:index+5};
    }
    return {value:character,next:index+1};
}

function stringToken(source,start){
    const quote=source[start];
    const closeQuote=source.indexOf(quote,start+1);
    const firstEscape=source.indexOf('\\',start+1);
    if(closeQuote>=0&&(firstEscape<0||firstEscape>closeQuote)){
        if(hasLineTerminatorInRange(source,start+1,closeQuote)){
            fail(`Import-map scan found an unterminated string literal at offset ${String(start)}.`);
        }
        return {
            token:{type:'string',value:source.slice(start+1,closeQuote),start,end:closeQuote+1},
            next:closeQuote+1
        };
    }
    let value='';
    let index=start+1;
    let chunkStart=index;
    while(index<source.length){
        const code=source.charCodeAt(index);
        if(code===quote.charCodeAt(0)){
            value+=source.slice(chunkStart,index);
            return {token:{type:'string',value,start,end:index+1},next:index+1};
        }
        if(code===10||code===13||code===0x2028||code===0x2029){
            fail(`Import-map scan found an unterminated string literal at offset ${String(start)}.`);
        }
        if(code===92){
            if(index+1>=source.length){
                fail(`Import-map scan found an unterminated string escape at offset ${String(start)}.`);
            }
            value+=source.slice(chunkStart,index);
            const decoded=decodedEscape(source,index+1);
            value+=decoded.value;
            index=decoded.next;
            chunkStart=index;
            continue;
        }
        index+=1;
    }
    fail(`Import-map scan found an unterminated string literal at offset ${String(start)}.`);
}

function templateChunk(source,start,{opening=false}={}){
    let index=opening?start+1:start;
    while(index<source.length){
        if(source[index]==='`')return {complete:true,next:index+1};
        if(source[index]==='\\'){
            index+=2;
            continue;
        }
        if(source[index]==='$'&&source[index+1]==='{'){
            return {complete:false,next:index+2};
        }
        index+=1;
    }
    fail(`Import-map scan found an unterminated template literal at offset ${String(start)}.`);
}

const IDENTIFIER_START=/^(?:[$_]|\p{ID_Start})$/u;
const IDENTIFIER_CONTINUE=/^(?:[$_\u200c\u200d]|\p{ID_Continue})$/u;
const LINE_TERMINATOR=/[\n\r\u2028\u2029]/u;
const REGEX_PREFIX_KEYWORDS=new Set([
    'case','default','delete','do','else','extends','in','instanceof','new','return',
    'throw','typeof','void'
]);
const RESTRICTED_LABEL_KEYWORDS=new Set(['break','continue']);
const CONTEXTUAL_KEYWORDS=new Set(['await','yield']);
const TWO_CHAR_PUNCTUATORS=new Set(['=>','?.','++','--','&&','||','??','==','!=','<=','>=','**']);
const CONTROL_HEADER_KEYWORDS=new Set(['catch','for','if','switch','while','with']);
const NON_REGEX_LITERAL_TYPES=new Set(['regex','string','number','template']);
const NON_REGEX_POSTFIX_VALUES=new Set([')',']','}','++','--']);
const DECLARATION_PUNCTUATORS=new Set([';','{','}']);
const DECLARATION_PREFIX_KEYWORDS=new Set(['default','else','export']);
const MEMBER_NAME_TYPES=new Set(['identifier','string','number']);
const CLASS_OR_OBJECT_BRACES=new Set(['class','object']);
const METHOD_MODIFIER_KEYWORDS=new Set(['async','get','set','static']);
const METHOD_START_BOUNDARIES=new Set(['{','}',',',';']);
const BLOCK_CONTROL_KEYWORDS=new Set(['do','else','finally','try']);
const BLOCK_PUNCTUATORS=new Set([';','{']);
const OBJECT_PREFIX_PUNCTUATORS=new Set(['=','(','[',',','?']);
const OBJECT_PREFIX_KEYWORDS=new Set(['case','return','throw']);
const VAR_KEYWORDS=new Set(['const','let','var']);
const CLOSE_DELIMITERS=new Set([']',')','}']);
const OBJECT_OPENERS=new Set(['{','[']);
const RELEVANT_RESOURCE_GLOBALS=new Set([
    'fetch','URL','Worker','SharedWorker','importScripts',
    'globalThis','window','self','document','location'
]);
const RESOURCE_CALLEE_NAMES=new Set(['URL','Worker','SharedWorker','importScripts','fetch']);
const URL_CONSTRUCTOR_NAMES=new Set(['URL','Worker','SharedWorker']);
const CSS_AT_IMPORT_STICKY=/@import(?![\w-])/iyu;
const CSS_URL_CALL_STICKY=/url\s*\(/iyu;
const HTML_TAG_HEAD_STICKY=/<\/?([A-Za-z][^\t\n\f\r />]*)(?=[\t\n\f\r />])/yu;

const ASCII_ID_START=new Uint8Array(128);
const ASCII_ID_CONTINUE=new Uint8Array(128);
const ASCII_JS_WHITESPACE=new Uint8Array(128);
for(let code=0;code<128;code+=1){
    const ch=String.fromCharCode(code);
    if((code>=65&&code<=90)||(code>=97&&code<=122)||code===36||code===95){
        ASCII_ID_START[code]=1;
        ASCII_ID_CONTINUE[code]=1;
    }else if(code>=48&&code<=57){
        ASCII_ID_CONTINUE[code]=1;
    }
    if(/\s/u.test(ch)){
        ASCII_JS_WHITESPACE[code]=1;
    }
}

function hasLineTerminatorInRange(source,start,end){
    for(let index=start;index<end;index+=1){
        const code=source.charCodeAt(index);
        if(code===10||code===13||code===0x2028||code===0x2029)return true;
    }
    return false;
}

function sourceCharacter(source,index){
    const point=source.codePointAt(index);
    if(point==null)return '';
    return String.fromCodePoint(point);
}

function identifierIsProperty(tokens,index){
    const previous=tokens[index-1];
    if(previous?.value==='.'||previous?.value==='?.')return true;
    return previous?.value==='#'
        &&(tokens[index-2]?.value==='.'||tokens[index-2]?.value==='?.');
}

function regexMayStart(previous,{
    beforePrevious,
    beforeBeforePrevious,
    lineTerminatorBefore=false
}={}){
    if(!previous)return true;
    if(previous.slashGoalAfter==='regex'||previous.closesControl===true)return true;
    if(previous.slashGoalAfter==='division')return false;
    if(previous.slashGoalAfter==='ambiguous'){
        fail(
            `Import-map scan cannot determine whether the slash after offset ${String(previous.start)} `
            +'begins a regular expression or continues an expression. Rewrite that boundary '
            +'with an explicit statement or expression delimiter.'
        );
    }
    if(previous.restrictedStatementLabel===true){
        if(lineTerminatorBefore)return true;
        fail(
            `Import-map scan found a ${previous.restrictedStatementKind} label followed by a slash `
            +`on the same line at offset ${String(previous.start)}.`
        );
    }
    if(previous.type==='identifier'){
        if(beforePrevious?.value==='.'||beforePrevious?.value==='?.'
            ||(beforePrevious?.value==='#'
                &&(beforeBeforePrevious?.value==='.'
                    ||beforeBeforePrevious?.value==='?.'))){
            return false;
        }
        if(previous.contextualRegexPrefix===true)return true;
        if(previous.value==='break'||previous.value==='continue'){
            if(lineTerminatorBefore)return true;
            fail(
                `Import-map scan found ${previous.value} followed by a slash on the same line at `
                +`offset ${String(previous.start)}. A label or statement boundary is required before `
                +'a regular expression at this position.'
            );
        }
        return REGEX_PREFIX_KEYWORDS.has(previous.value);
    }
    if(NON_REGEX_LITERAL_TYPES.has(previous.type))return false;
    return !NON_REGEX_POSTFIX_VALUES.has(previous.value);
}

function declarationPosition(tokens,index){
    const previous=tokens[index-1];
    if(!previous)return true;
    if(previous.closesControl===true||previous.slashGoalAfter==='regex')return true;
    if(DECLARATION_PUNCTUATORS.has(previous.value))return true;
    return previous.type==='identifier'
        &&DECLARATION_PREFIX_KEYWORDS.has(previous.value);
}

function classHeader(tokens){
    const depths={parenthesis:0,bracket:0,brace:0};
    let topLevelAssignment=false;
    for(let index=tokens.length-1;index>=0;index-=1){
        const token=tokens[index];
        if(token.value===')')depths.parenthesis+=1;
        else if(token.value==='('){
            if(depths.parenthesis===0)return null;
            depths.parenthesis-=1;
        }else if(token.value===']')depths.bracket+=1;
        else if(token.value==='['){
            if(depths.bracket===0)return null;
            depths.bracket-=1;
        }else if(token.value==='}')depths.brace+=1;
        else if(token.value==='{'){
            if(depths.brace===0)break;
            depths.brace-=1;
        }
        if(depths.parenthesis!==0||depths.bracket!==0||depths.brace!==0)continue;
        if(token.value===';')break;
        if(token.value===':'||token.value==='=')topLevelAssignment=true;
        if(token.type==='identifier'&&token.value==='class'
            &&!identifierIsProperty(tokens,index)){
            if(topLevelAssignment)return null;
            return {
                declaration:declarationPosition(tokens,index),
                kind:'class'
            };
        }
    }
    return null;
}

function functionHeader(tokens,closingParenthesis,enclosingBraceKind){
    const openIndex=closingParenthesis?.openTokenIndex;
    if(!is.integer(openIndex))return null;
    for(let index=openIndex-1;index>=0;index-=1){
        const token=tokens[index];
        if(DECLARATION_PUNCTUATORS.has(token.value))break;
        if(token.type==='identifier'&&token.value==='function'
            &&!identifierIsProperty(tokens,index)){
            const asyncToken=tokens[index-1];
            const async=asyncToken?.type==='identifier'&&asyncToken.value==='async'
                &&!identifierIsProperty(tokens,index-1);
            return {
                async,
                declaration:declarationPosition(tokens,async?index-1:index),
                generator:tokens.slice(index+1,openIndex).some(candidate=>candidate.value==='*')
            };
        }
    }
    if(!CLASS_OR_OBJECT_BRACES.has(enclosingBraceKind))return null;
    const name=tokens[openIndex-1];
    if(!name||!MEMBER_NAME_TYPES.has(name.type))return null;
    const beforeName=tokens[openIndex-2];
    const async=beforeName?.type==='identifier'&&beforeName.value==='async';
    const generator=beforeName?.value==='*'
        ||(async&&tokens[openIndex-3]?.value==='*');
    return {async,declaration:false,generator};
}

function arrowFunctionContext(tokens){
    const arrow=tokens.at(-1);
    if(arrow?.value!=='=>')return null;
    const parameter=tokens.at(-2);
    let async=false;
    if(parameter?.value===')'&&is.integer(parameter.openTokenIndex)){
        const beforeOpen=tokens[parameter.openTokenIndex-1];
        async=beforeOpen?.type==='identifier'&&beforeOpen.value==='async';
    }else{
        const beforeParameter=tokens.at(-3);
        async=beforeParameter?.type==='identifier'&&beforeParameter.value==='async';
    }
    return {async,declaration:false,generator:false};
}

function openingBraceContext(tokens,braces){
    const previous=tokens.at(-1);
    const enclosingBraceKind=braces.at(-1)?.kind??null;
    const arrow=arrowFunctionContext(tokens);
    if(arrow){
        return {kind:'function',functionContext:arrow,slashGoalAfter:'division'};
    }
    const header=functionHeader(tokens,previous,enclosingBraceKind);
    if(header){
        return {
            kind:'function',
            functionContext:header,
            slashGoalAfter:header.declaration?'regex':'division'
        };
    }
    const classContext=classHeader(tokens);
    if(classContext){
        return {
            kind:'class',
            functionContext:null,
            slashGoalAfter:classContext.declaration?'regex':'division'
        };
    }
    if(previous?.closesControl===true
        ||(previous?.type==='identifier'
            &&BLOCK_CONTROL_KEYWORDS.has(previous.value))){
        return {kind:'block',functionContext:null,slashGoalAfter:'regex'};
    }
    if(!previous||BLOCK_PUNCTUATORS.has(previous.value)
        ||previous.slashGoalAfter==='regex'){
        return {kind:'block',functionContext:null,slashGoalAfter:'regex'};
    }
    if(OBJECT_PREFIX_PUNCTUATORS.has(previous.value)
        ||(previous.type==='identifier'
            &&OBJECT_PREFIX_KEYWORDS.has(previous.value))){
        return {kind:'object',functionContext:null,slashGoalAfter:'division'};
    }
    if(previous.value===':'){
        if(enclosingBraceKind==='class'||enclosingBraceKind==='object'){
            return {kind:'object',functionContext:null,slashGoalAfter:'division'};
        }
        return {kind:'ambiguous',functionContext:null,slashGoalAfter:'ambiguous'};
    }
    return {kind:'ambiguous',functionContext:null,slashGoalAfter:'ambiguous'};
}

function activeFunctionContext(braces){
    for(let index=braces.length-1;index>=0;index-=1){
        if(braces[index].kind==='function')return braces[index].functionContext;
    }
    return null;
}

function contextualForOf(tokens,parentheses){
    const context=parentheses.at(-1);
    if(context?.keyword!=='for'||context.sawSemicolon||context.sawOf)return false;
    const previous=tokens.at(-1);
    if(!previous||tokens.length-1<=context.openTokenIndex)return false;
    if(previous.value==='.'||previous.value==='?.'||previous.value==='#')return false;
    if(previous.type==='identifier'&&VAR_KEYWORDS.has(previous.value)){
        return false;
    }
    return previous.type==='identifier'
        ||CLOSE_DELIMITERS.has(previous.value);
}

function functionParameterDeclaration(tokens,parentheses){
    const context=parentheses.at(-1);
    if(!is.integer(context?.openTokenIndex))return false;
    for(let index=context.openTokenIndex-1;index>=0;index-=1){
        const token=tokens[index];
        if(DECLARATION_PUNCTUATORS.has(token.value))return false;
        if(token.type==='identifier'&&token.value==='function'
            &&!identifierIsProperty(tokens,index))return true;
    }
    return false;
}

function laterVariableDeclarator(tokens){
    if(tokens.at(-1)?.value!==',')return false;
    for(let index=tokens.length-2;index>=0;index-=1){
        const token=tokens[index];
        if(tokens[index+1]?.lineBreakBefore===true)return false;
        if(DECLARATION_PUNCTUATORS.has(token.value))return false;
        if(token.type==='identifier'&&VAR_KEYWORDS.has(token.value)
            &&!identifierIsProperty(tokens,index))return true;
    }
    return false;
}

function declaresContextualIdentifier(tokens,parentheses){
    const previous=tokens.at(-1);
    if(previous?.type==='identifier'
        &&VAR_KEYWORDS.has(previous.value)
        &&!identifierIsProperty(tokens,tokens.length-1))return true;
    if(OBJECT_OPENERS.has(previous?.value)
        &&tokens.at(-2)?.type==='identifier'
        &&VAR_KEYWORDS.has(tokens.at(-2).value))return true;
    return laterVariableDeclarator(tokens)||functionParameterDeclaration(tokens,parentheses);
}

function skipRegex(source,start){
    let index=start+1;
    let characterClass=false;
    while(index<source.length){
        const character=source[index];
        if(LINE_TERMINATOR.test(character)){
            fail(`Import-map scan found an unterminated regular expression at offset ${String(start)}.`);
        }
        if(character==='\\'){
            index+=2;
            continue;
        }
        if(character==='[')characterClass=true;
        else if(character===']')characterClass=false;
        else if(character==='/'&&!characterClass){
            index+=1;
            while(/[a-z]/u.test(source[index]??''))index+=1;
            return index;
        }
        index+=1;
    }
    fail(`Import-map scan found an unterminated regular expression at offset ${String(start)}.`);
}

function tokenize(source){
    const tokens=[];
    let index=0;
    let previous=null;
    let braceDepth=0;
    let lineTerminatorSinceToken=false;
    const parentheses=[];
    const braces=[];
    const contextualBindings=new Set();
    const templateExpressions=[];
    while(index<source.length){
        const character=source[index];
        if(character==='#'&&source[index+1]==='!'
            &&(index===0||(index===1&&source[0]==='\ufeff'))){
            index+=2;
            while(index<source.length&&!LINE_TERMINATOR.test(source[index]))index+=1;
            continue;
        }
        if(character==='}'&&templateExpressions.at(-1)?.braceDepth===0){
            const parsed=templateChunk(source,index+1);
            const token={
                type:'template',value:'`',start:index,end:parsed.next,braceDepth,
                enclosingBraceKind:braces.at(-1)?.kind??null,
                lineBreakBefore:lineTerminatorSinceToken
            };
            tokens.push(token);
            if(parsed.complete)templateExpressions.pop();
            previous=parsed.complete?token:null;
            lineTerminatorSinceToken=false;
            index=parsed.next;
            continue;
        }
        const code=source.charCodeAt(index);
        if(code<128?ASCII_JS_WHITESPACE[code]:/\s/u.test(character)){
            if(code===10||code===13||code===0x2028||code===0x2029)lineTerminatorSinceToken=true;
            index+=1;
            continue;
        }
        if(character==='/'&&source[index+1]==='/'){
            index+=2;
            while(index<source.length&&!LINE_TERMINATOR.test(source[index]))index+=1;
            continue;
        }
        if(character==='/'&&source[index+1]==='*'){
            const close=source.indexOf('*/',index+2);
            if(close<0)fail(`Import-map scan found an unterminated block comment at offset ${String(index)}.`);
            if(hasLineTerminatorInRange(source,index+2,close)){
                lineTerminatorSinceToken=true;
            }
            index=close+2;
            continue;
        }
        if(character==='\''||character==='"'){
            const parsed=stringToken(source,index);
            parsed.token.braceDepth=braceDepth;
            parsed.token.enclosingBraceKind=braces.at(-1)?.kind??null;
            parsed.token.lineBreakBefore=lineTerminatorSinceToken;
            tokens.push(parsed.token);
            previous=parsed.token;
            lineTerminatorSinceToken=false;
            index=parsed.next;
            continue;
        }
        if(character==='`'){
            const parsed=templateChunk(source,index,{opening:true});
            const token={
                type:'template',value:'`',start:index,end:parsed.next,braceDepth,
                enclosingBraceKind:braces.at(-1)?.kind??null,
                lineBreakBefore:lineTerminatorSinceToken
            };
            tokens.push(token);
            if(!parsed.complete)templateExpressions.push({braceDepth:0});
            previous=parsed.complete?token:null;
            lineTerminatorSinceToken=false;
            index=parsed.next;
            continue;
        }
        if(character==='/'&&regexMayStart(previous,{
            beforePrevious:tokens.at(-2),
            beforeBeforePrevious:tokens.at(-3),
            lineTerminatorBefore:lineTerminatorSinceToken
        })){
            const end=skipRegex(source,index);
            const token={
                type:'regex',value:'/',start:index,end,braceDepth,
                enclosingBraceKind:braces.at(-1)?.kind??null,
                lineBreakBefore:lineTerminatorSinceToken
            };
            tokens.push(token);
            previous=token;
            lineTerminatorSinceToken=false;
            index=end;
            continue;
        }
        const startCode=source.charCodeAt(index);
        let isIdStart=false;
        let idStep=1;
        if(startCode<128){
            isIdStart=ASCII_ID_START[startCode]===1;
        }else{
            const identifierStart=sourceCharacter(source,index);
            isIdStart=IDENTIFIER_START.test(identifierStart);
            idStep=identifierStart.length;
        }
        if(isIdStart){
            let end=index+idStep;
            while(end<source.length){
                const contCode=source.charCodeAt(end);
                if(contCode<128){
                    if(ASCII_ID_CONTINUE[contCode]!==1)break;
                    end+=1;
                }else{
                    const continuation=sourceCharacter(source,end);
                    if(!IDENTIFIER_CONTINUE.test(continuation))break;
                    end+=continuation.length;
                }
            }
            const token={
                type:'identifier',value:source.slice(index,end),start:index,end,braceDepth,
                enclosingBraceKind:braces.at(-1)?.kind??null,
                lineBreakBefore:lineTerminatorSinceToken
            };
            const property=identifierIsProperty(tokens,tokens.length);
            if(!property&&previous?.type==='identifier'
                &&RESTRICTED_LABEL_KEYWORDS.has(previous.value)
                &&token.lineBreakBefore===false){
                token.restrictedStatementLabel=true;
                token.restrictedStatementKind=previous.value;
            }
            if(!property&&CONTEXTUAL_KEYWORDS.has(token.value)
                &&declaresContextualIdentifier(tokens,parentheses)){
                contextualBindings.add(token.value);
                token.slashGoalAfter='division';
            }else if(!property&&token.value==='await'){
                const functionContext=activeFunctionContext(braces);
                if(functionContext?.async)token.contextualRegexPrefix=true;
                else if(functionContext||contextualBindings.has('await')){
                    token.slashGoalAfter='division';
                }else token.slashGoalAfter='ambiguous';
            }else if(!property&&token.value==='yield'){
                const functionContext=activeFunctionContext(braces);
                if(functionContext?.generator)token.contextualRegexPrefix=true;
                else if(functionContext||contextualBindings.has('yield')){
                    token.slashGoalAfter='division';
                }else token.slashGoalAfter='ambiguous';
            }else if(!property&&token.value==='of'&&contextualForOf(tokens,parentheses)){
                token.contextualRegexPrefix=true;
                parentheses.at(-1).sawOf=true;
            }
            tokens.push(token);
            previous=token;
            lineTerminatorSinceToken=false;
            index=end;
            continue;
        }
        if(startCode>=48&&startCode<=57){
            let end=index+1;
            while(end<source.length){
                const nc=source.charCodeAt(end);
                if(!((nc>=48&&nc<=57)||(nc>=65&&nc<=90)||(nc>=97&&nc<=122)||nc===95||nc===46))break;
                end+=1;
            }
            const token={
                type:'number',value:source.slice(index,end),start:index,end,braceDepth,
                enclosingBraceKind:braces.at(-1)?.kind??null,
                lineBreakBefore:lineTerminatorSinceToken
            };
            tokens.push(token);
            previous=token;
            lineTerminatorSinceToken=false;
            index=end;
            continue;
        }
        const three=source.slice(index,index+3);
        const two=source.slice(index,index+2);
        const value=three==='...'?three:
            TWO_CHAR_PUNCTUATORS.has(two)
                ?two:character;
        const token={
            type:'punctuator',value,start:index,end:index+value.length,braceDepth,
            enclosingBraceKind:braces.at(-1)?.kind??null,
            lineBreakBefore:lineTerminatorSinceToken
        };
        if(value==='('){
            const directKeyword=previous?.type==='identifier'
                &&!identifierIsProperty(tokens,tokens.length-1)
                &&CONTROL_HEADER_KEYWORDS.has(previous.value)
                ?previous.value:null;
            const keyword=directKeyword??(
                previous?.type==='identifier'&&previous.value==='await'
                    &&tokens.at(-2)?.type==='identifier'&&tokens.at(-2).value==='for'
                    ?'for':null
            );
            parentheses.push({
                keyword,
                openTokenIndex:tokens.length,
                sawOf:false,
                sawSemicolon:false
            });
        }else if(value===')'){
            const context=parentheses.pop();
            token.closesControl=context?.keyword!=null;
            token.openTokenIndex=context?.openTokenIndex;
        }else if(value===';'&&parentheses.length>0){
            parentheses.at(-1).sawSemicolon=true;
        }
        if(templateExpressions.length>0){
            if(value==='{')templateExpressions.at(-1).braceDepth+=1;
            else if(value==='}'&&templateExpressions.at(-1).braceDepth>0){
                templateExpressions.at(-1).braceDepth-=1;
            }
        }
        if(value==='{'){
            const context=openingBraceContext(tokens,braces);
            context.openTokenIndex=tokens.length;
            token.openingBraceKind=context.kind;
            braces.push(context);
            braceDepth+=1;
        }else if(value==='}'){
            const context=braces.pop()??{
                kind:'ambiguous',functionContext:null,slashGoalAfter:'ambiguous'
            };
            token.enclosingBraceKind=context.kind;
            token.closedBraceKind=context.kind;
            token.slashGoalAfter=context.slashGoalAfter;
            if(braceDepth>0)braceDepth-=1;
        }
        tokens.push(token);
        previous=token;
        lineTerminatorSinceToken=false;
        index=token.end;
    }
    return tokens;
}

function matchingToken(tokens,start,opening,closing){
    let depth=0;
    for(let index=start;index<tokens.length;index+=1){
        if(tokens[index].type!=='punctuator')continue;
        if(tokens[index].value===opening)depth+=1;
        else if(tokens[index].value===closing){
            depth-=1;
            if(depth===0)return index;
        }
    }
    return -1;
}

function importIsMethodDefinition(tokens,index){
    const current=tokens[index];
    if(!CLASS_OR_OBJECT_BRACES.has(current?.enclosingBraceKind)
        ||tokens[index+1]?.value!=='(')return false;
    const close=matchingToken(tokens,index+1,'(',')');
    if(close<0||tokens[close+1]?.value!=='{')return false;
    let cursor=index-1;
    if(tokens[cursor]?.value==='#')cursor-=1;
    if(tokens[cursor]?.value==='*')cursor-=1;
    while(tokens[cursor]?.type==='identifier'
        &&METHOD_MODIFIER_KEYWORDS.has(tokens[cursor].value))cursor-=1;
    return METHOD_START_BOUNDARIES.has(tokens[cursor]?.value);
}

function sourceAfterFrom(tokens,start,end){
    for(let index=start;index<end;index+=1){
        if(tokens[index].type==='identifier'&&tokens[index].value==='from'
            &&tokens[index+1]?.type==='string'){
            return tokens[index+1];
        }
    }
    return null;
}

function statementEnd(tokens,start){
    const startDepth=tokens[start]?.braceDepth??0;
    for(let index=start;index<tokens.length;index+=1){
        if(tokens[index].value===';'&&tokens[index].braceDepth===startDepth)return index;
    }
    return tokens.length;
}

function topLevelCommas(tokens,start,end){
    const commas=[];
    const depths={parenthesis:0,bracket:0,brace:0};
    for(let index=start;index<end;index+=1){
        if(tokens[index].type!=='punctuator')continue;
        const value=tokens[index].value;
        if(value==='(')depths.parenthesis+=1;
        else if(value===')'&&depths.parenthesis>0)depths.parenthesis-=1;
        else if(value==='[')depths.bracket+=1;
        else if(value===']'&&depths.bracket>0)depths.bracket-=1;
        else if(value==='{')depths.brace+=1;
        else if(value==='}'&&depths.brace>0)depths.brace-=1;
        else if(value===','&&depths.parenthesis===0&&depths.bracket===0&&depths.brace===0){
            commas.push(index);
        }
    }
    return commas;
}

function importRecord(kind,token){
    return {kind,specifier:token.value,offset:token.start};
}

export function scanModuleImports(source,{importer='<module>'}={}){
    if(!is.string(source))throw new TypeError('scanModuleImports source must be a string.');
    return moduleImportsFromTokens(tokenize(source),importer);
}

function moduleImportsFromTokens(tokens,importer){
    const imports=[];
    let hasModuleSyntax=false;
    for(let index=0;index<tokens.length;index+=1){
        const current=tokens[index];
        if(current.type!=='identifier'||(current.value!=='import'&&current.value!=='export')
            ||identifierIsProperty(tokens,index))continue;
        const next=tokens[index+1];
        if(current.value==='import'){
            if(next?.value==='.'){
                hasModuleSyntax=true;
                continue;
            }
            if(next?.value==='('){
                if(importIsMethodDefinition(tokens,index))continue;
                hasModuleSyntax=true;
                const close=matchingToken(tokens,index+1,'(',')');
                if(close<0)continue;
                const argument=tokens[index+2];
                const commas=topLevelCommas(tokens,index+2,close);
                const firstBoundary=commas[0]??close;
                if(argument?.type!=='string'||firstBoundary!==index+3
                    ||commas.length>2
                    ||(commas.length===2
                        &&(commas[1]!==close-1||commas[1]===commas[0]+1))){
                    index=close;
                    continue;
                }
                imports.push(importRecord('dynamic',argument));
                continue;
            }
            if(current.braceDepth!==0)continue;
            if(next?.type==='string'){
                hasModuleSyntax=true;
                imports.push(importRecord('static',next));
                continue;
            }
            const end=statementEnd(tokens,index+1);
            const sourceToken=sourceAfterFrom(tokens,index+1,end);
            if(!sourceToken){
                fail(`Import-map scan found an import without a literal source in "${importer}".`);
            }
            hasModuleSyntax=true;
            imports.push(importRecord('static',sourceToken));
            continue;
        }
        if(current.braceDepth!==0)continue;
        hasModuleSyntax=true;
        if(next?.value==='*'){
            const end=statementEnd(tokens,index+1);
            const sourceToken=sourceAfterFrom(tokens,index+2,end);
            if(!sourceToken){
                fail(`Import-map scan found an export without a literal source in "${importer}".`);
            }
            imports.push(importRecord('export',sourceToken));
        }else if(next?.value==='{'){
            const cursor=matchingToken(tokens,index+1,'{','}');
            if(cursor>=0&&tokens[cursor+1]?.type==='identifier'
                &&tokens[cursor+1].value==='from'){
                const sourceToken=tokens[cursor+2];
                if(sourceToken?.type!=='string'){
                    fail(`Import-map scan found an export without a literal source in "${importer}".`);
                }
                imports.push(importRecord('export',sourceToken));
            }
        }
    }
    return {
        hasModuleSyntax,
        imports
    };
}

export function versionAssetUrl(value,version=SDK_VERSION){
    // Keep the version argument accepted; SDK versions no longer identify resource URLs.
    if(!is.string(value))return value;
    return applyReferenceEdits(value,assetUrlVersionEdits(value,version));
}

function assetUrlVersionEdits(value,version){
    if(!is.string(value)||!value||value.startsWith('#')
        ||value.startsWith('//')||/^[A-Za-z][A-Za-z0-9+.-]*:/u.test(value)
        ||/^\s/u.test(value))return [];
    const fragmentStart=value.indexOf('#');
    const address=fragmentStart<0?value:value.slice(0,fragmentStart);
    const queryStart=address.indexOf('?');
    const pathname=queryStart<0?address:address.slice(0,queryStart);
    if(!pathname)return [];
    if(queryStart<0)return [];
    const query=address.slice(queryStart+1);
    const edits=[];
    const parameters=[];
    let offset=queryStart+1;
    for(const parameter of query.split('&')){
        const equals=parameter.indexOf('=');
        const key=equals<0?parameter:parameter.slice(0,equals);
        let decodedKey=key;
        try{decodedKey=decodeURIComponent(key.replaceAll('+',' '));}
        catch{decodedKey=key;}
        const remove=decodedKey==='arcaneVersion';
        parameters.push({start:offset,end:offset+parameter.length,remove});
        offset+=parameter.length+1;
    }
    if(parameters.every(function removesSdkField(parameter){
        return parameter.remove;
    }))return [{start:queryStart,end:address.length,value:''}];
    // Remove adjacent SDK version fields together, including only their separator.
    // Other field spelling and source-level escapes remain untouched.
    for(let index=0;index<parameters.length;index+=1){
        if(!parameters[index].remove)continue;
        const first=index;
        while(parameters[index+1]?.remove)index+=1;
        edits.push({
            start:parameters[first].start-(first>0?1:0),
            end:parameters[index].end+(first===0&&index<parameters.length-1?1:0),
            value:''
        });
    }
    return edits;
}

function applyReferenceEdits(source,edits){
    let result=source;
    for(const edit of edits.sort(function descendingReferenceOffset(left,right){
        return right.start-left.start||right.end-left.end;
    })){
        result=result.slice(0,edit.start)+edit.value+result.slice(edit.end);
    }
    return result;
}

function stringReferenceEdit(source,token,version,urlEdits=assetUrlVersionEdits(token.value,version)){
    if(urlEdits.length===0)return null;
    const quote=source[token.start];
    const positions=[];
    let cursor=token.start+1;
    while(cursor<token.end-1){
        const start=cursor;
        if(source[cursor]==='\\'){
            const decoded=decodedEscape(source,cursor+1);
            for(let index=0;index<decoded.value.length;index+=1)positions.push(start-token.start);
            cursor=decoded.next;
        }else{
            positions.push(cursor-token.start);
            cursor+=1;
        }
    }
    positions.push(token.end-token.start-1);
    const edits=urlEdits.map(function authoredStringReference(edit){
        return {
            start:positions[edit.start],
            end:positions[edit.end],
            value:edit.value.replaceAll('\\','\\\\').replaceAll(quote,`\\${quote}`)
        };
    });
    const original=source.slice(token.start,token.end);
    const value=applyReferenceEdits(original,edits);
    return value===original?null:{start:token.start,end:token.end,value};
}

function callArgumentTokens(tokens,opening){
    const closing=matchingToken(tokens,opening,'(',')');
    if(closing<0)return [];
    const separators=topLevelCommas(tokens,opening+1,closing);
    const boundaries=[opening,...separators,closing];
    const argumentsList=[];
    for(let index=0;index<boundaries.length-1;index+=1){
        argumentsList.push(tokens.slice(boundaries[index]+1,boundaries[index+1]));
    }
    return argumentsList;
}

function literalExpressionResults(tokens){
    if(tokens.length===1&&tokens[0].type==='string')return tokens;
    if(tokens[0]?.value==='('&&matchingToken(tokens,0,'(',')')===tokens.length-1){
        return literalExpressionResults(tokens.slice(1,-1));
    }
    let depth=0;
    let conditional=-1;
    let nestedConditionals=0;
    for(let index=0;index<tokens.length;index+=1){
        if(tokens[index].type!=='punctuator')continue;
        const value=tokens[index].value;
        if(['(','[','{'].includes(value)){depth+=1;continue;}
        if([')',']','}'].includes(value)){depth-=1;continue;}
        if(depth!==0)continue;
        if(value==='?'){
            if(conditional<0)conditional=index;
            else nestedConditionals+=1;
        }else if(value===':'&&conditional>=0){
            if(nestedConditionals>0){nestedConditionals-=1;continue;}
            return [
                ...literalExpressionResults(tokens.slice(conditional+1,index)),
                ...literalExpressionResults(tokens.slice(index+1))
            ];
        }
    }
    return [];
}

function resourceBindingScopes(tokens){
    const relevant=RELEVANT_RESOURCE_GLOBALS;
    const bindings=new Map();
    const closing=new Map();
    const opening=new Map();
    const delimiters=[];
    for(let index=0;index<tokens.length;index+=1){
        if(tokens[index].type!=='punctuator')continue;
        const value=tokens[index].value;
        if(['(','[','{'].includes(value))delimiters.push(index);
        else if([')',']','}'].includes(value)){
            const start=delimiters.pop();
            if(start!==undefined){closing.set(start,index);opening.set(index,start);}
        }
    }

    const root={start:0,end:tokens.length,kind:'module',parent:null};
    const scopeAt=[];
    let scope=root;
    for(let index=0;index<tokens.length;index+=1){
        scopeAt[index]=scope;
        if(tokens[index].type!=='punctuator')continue;
        if(tokens[index].value==='{'){
            scope={
                start:index,end:closing.get(index)??tokens.length,
                kind:tokens[index].openingBraceKind,parent:scope
            };
        }else if(tokens[index].value==='}')scope=scope.parent??root;
    }

    function bind(index,owner){
        const token=tokens[index];
        if(token?.type!=='identifier'||!relevant.has(token.value))return;
        const entries=bindings.get(token.value)??[];
        entries.push({
            start:tokens[owner.start]?.start??0,
            end:tokens[owner.end]?.end??tokens.at(-1)?.end??0
        });
        bindings.set(token.value,entries);
    }

    function patterns(start,end,owner){
        const boundaries=[start-1,...topLevelCommas(tokens,start,end),end];
        for(let index=0;index<boundaries.length-1;index+=1){
            pattern(boundaries[index]+1,boundaries[index+1],owner);
        }
    }

    function pattern(start,end,owner){
        if(start>=end)return;
        if(tokens[start]?.value==='...')start+=1;
        const token=tokens[start];
        if(token?.type==='identifier'){bind(start,owner);return;}
        const close=closing.get(start);
        if(close===undefined||close>=end)return;
        if(token.value==='['){patterns(start+1,close,owner);return;}
        if(token.value!=='{')return;
        const boundaries=[start,...topLevelCommas(tokens,start+1,close),close];
        for(let index=0;index<boundaries.length-1;index+=1){
            const entry=boundaries[index]+1;
            const finish=boundaries[index+1];
            const keyEnd=tokens[entry]?.value==='['?closing.get(entry):entry;
            const value=tokens[keyEnd+1]?.value===':'?keyEnd+2:entry;
            pattern(value,finish,owner);
        }
    }

    function expressionEnd(start,{declaration=false}={}){
        let index=start;
        while(index<tokens.length){
            const token=tokens[index];
            if(token.type==='punctuator'){
                if([';',')',']','}'].includes(token.value))break;
                if(!declaration&&token.value===',')break;
                if(closing.has(index)){index=closing.get(index)+1;continue;}
            }
            if(declaration&&token.type==='identifier'&&token.lineBreakBefore
                &&['const','let','var','export','return'].includes(token.value))break;
            index+=1;
        }
        return index;
    }

    function namedDefinitionEnd(start) {
        let index = start + 1;
        while (index < tokens.length) {
            const token = tokens[index];
            if (token.type === 'punctuator' && token.value === '{') return closing.get(index);
            if (closing.has(index)) {
                index = closing.get(index) + 1;
                continue;
            }
            if (token.type === 'identifier' && ['function', 'class'].includes(token.value)
                && !identifierIsProperty(tokens, index)) {
                const end = namedDefinitionEnd(index);
                if (end === undefined) return undefined;
                index = end + 1;
                continue;
            }
            index += 1;
        }
        return undefined;
    }

    function namedDefinitionIsDeclaration(index) {
        const token = tokens[index];
        const async = token.value === 'function' && tokens[index - 1]?.value === 'async'
            && !token.lineBreakBefore && !identifierIsProperty(tokens, index - 1);
        const start = async ? index - 1 : index;
        if (declarationPosition(tokens, start)) return true;
        const previous = tokens[start - 1];
        if (previous?.value === ':' && previous.enclosingBraceKind !== 'object') {
            if (declarationPosition(tokens, start - 2)) return true;
            let conditionals = 0;
            for (let cursor = start - 2; cursor >= scopeAt[index].start; cursor -= 1) {
                if (opening.has(cursor)) {
                    cursor = opening.get(cursor);
                    continue;
                }
                const candidate = tokens[cursor];
                const value = candidate.value;
                if (value === ':') conditionals += 1;
                else if (value === '?') {
                    if (conditionals === 0) return false;
                    conditionals -= 1;
                } else if (candidate.type === 'identifier' && ['case', 'default'].includes(value)
                    && !identifierIsProperty(tokens, cursor)) return conditionals === 0;
                else if ([';', '{', '}'].includes(value)) break;
            }
        }
        // An omitted semicolon must not turn a following declaration into an expression.
        if (!tokens[start].lineBreakBefore || !previous) return false;
        if (['string', 'number', 'regex', 'template'].includes(previous.type)) return true;
        if (previous.type === 'identifier') {
            if (identifierIsProperty(tokens, start - 1)) return true;
            if (['return', 'throw', 'yield'].includes(previous.value)) return true;
            if (previous.contextualRegexPrefix === true) return false;
            if (previous.value === 'await' && previous.slashGoalAfter !== 'division') return false;
            return !REGEX_PREFIX_KEYWORDS.has(previous.value);
        }
        return [')', ']', '++', '--'].includes(previous.value);
    }

    for(let index=0;index<tokens.length;index+=1){
        const token=tokens[index];
        if(token.type==='punctuator'&&token.value==='{'&&tokens[index-1]?.value===')'
            &&tokens[index-1]?.closesControl!==true){
            const start=opening.get(index-1);
            if(start!==undefined){
                patterns(start+1,index-1,{start,end:closing.get(index)??tokens.length});
            }
        }
        if(token.type==='punctuator'&&token.value==='=>'){
            const previous=index-1;
            const parameterStart=tokens[previous]?.value===')'?opening.get(previous):previous;
            if(parameterStart!==undefined){
                const end=tokens[index+1]?.value==='{'?closing.get(index+1):expressionEnd(index+1);
                const owner={start:parameterStart,end:end??tokens.length};
                if(tokens[previous]?.value===')')patterns(parameterStart+1,previous,owner);
                else pattern(parameterStart,index,owner);
            }
        }
        if(token.type!=='identifier'||identifierIsProperty(tokens,index))continue;
        if(['const','let','var'].includes(token.value)){
            let owner=scopeAt[index];
            if(token.value==='var'){
                while(owner.parent&&owner.kind!=='function')owner=owner.parent;
            }
            // Loop bindings conservatively retain the enclosing lexical scope.
            patterns(index+1,expressionEnd(index+1,{declaration:true}),owner);
        }else if(token.value==='function'||token.value==='class'){
            const name = tokens[index + 1]?.value === '*' ? index + 2 : index + 1;
            if (tokens[name]?.type !== 'identifier' || !relevant.has(tokens[name].value)) continue;
            const end = namedDefinitionIsDeclaration(index) ? undefined : namedDefinitionEnd(index);
            // Expression names belong to their own parameters/heritage and body only.
            const owner = end === undefined ? scopeAt[index] : {start: index, end};
            bind(name, owner);
        }else if(token.value==='catch'&&tokens[index+1]?.value==='('){
            const close=closing.get(index+1);
            const body=close+1;
            if(close!==undefined&&tokens[body]?.value==='{'){
                patterns(index+2,close,{start:index+1,end:closing.get(body)??tokens.length});
            }
        }else if(token.value==='import'&&!['(','.'].includes(tokens[index+1]?.value)
            &&tokens[index+1]?.type!=='string'){
            let cursor=index+1;
            if(tokens[cursor]?.type==='identifier'){bind(cursor,root);cursor+=1;}
            if(tokens[cursor]?.value===',')cursor+=1;
            if(tokens[cursor]?.value==='*'&&tokens[cursor+1]?.value==='as')bind(cursor+2,root);
            else if(tokens[cursor]?.value==='{'){
                const close=closing.get(cursor)??cursor;
                const boundaries=[cursor,...topLevelCommas(tokens,cursor+1,close),close];
                for(let entry=0;entry<boundaries.length-1;entry+=1){
                    const start=boundaries[entry]+1;
                    bind(tokens[start+1]?.value==='as'?start+2:start,root);
                }
            }
        }
    }
    return bindings;
}

function locallyBoundResource(token,bindings){
    const owners=bindings.get(token.value)??[];
    return owners.some(function containsReference(owner){
        return token.start>=owner.start&&token.start<owner.end;
    });
}

function globalResourceCallee(tokens,index,bindings){
    let root=index;
    if(identifierIsProperty(tokens,index)){
        if((tokens[index-1]?.value!=='.'&&tokens[index-1]?.value!=='?.')
            ||!['globalThis','window','self'].includes(tokens[index-2]?.value)
            ||identifierIsProperty(tokens,index-2))return -1;
        root=index-2;
    }
    if(locallyBoundResource(tokens[root],bindings))return -1;
    return root;
}

function localResourceBase(tokens,bindings){
    if(!tokens)return false;
    if(tokens.some(function nonExpressionToken(token){return !['identifier','punctuator'].includes(token.type);}))return false;
    if(tokens[0]?.value!=='import'&&tokens[0]&&locallyBoundResource(tokens[0],bindings))return false;
    const base=tokens.map(function baseToken(token){return token.value;}).join('');
    return [
        'import.meta.url','document.baseURI','location.href','window.location.href',
        'globalThis.location.href','self.location.href','window.document.baseURI',
        'globalThis.document.baseURI'
    ].includes(base);
}

function literalResourceFetch(argumentsList){
    if(argumentsList.length===1)return true;
    const options=argumentsList[1];
    if(options?.[0]?.value!=='{'||options.at(-1)?.value!=='}')return false;
    for(let index=1;index<options.length-1;index+=1){
        const token=options[index];
        if(token.value==='...'||(token.value==='.'&&options[index+1]?.value==='.'))return false;
        if(token.value==='body')return false;
        if(options[index+1]?.value!==':')continue;
        if(token.value==='method'&&(options[index+2]?.type!=='string'
            ||!['GET','HEAD'].includes(options[index+2].value.toUpperCase())))return false;
    }
    return true;
}

function reportAssetReference(onReference,url,kind,baseKind){
    if(is.function(onReference))onReference({url,kind,baseHref:null,...(baseKind?{baseKind}:{})});
}

function tokenAtOffset(tokens,offset){
    let low=0;
    let high=tokens.length-1;
    while(low<=high){
        const mid=(low+high)>>1;
        const start=tokens[mid].start;
        if(start===offset)return tokens[mid];
        if(start<offset)low=mid+1;
        else high=mid-1;
    }
    return undefined;
}

function javascriptReferenceEdits(source,version,onReference,resolveReference){
    const tokens=tokenize(source);
    let resourceBindings=null;
    const selected=new Map();
    const imports=moduleImportsFromTokens(tokens,'asset source').imports;
    for(const entry of imports){
        reportAssetReference(onReference,entry.specifier,'import');
        if(resolveReference||/^(?:\.{1,2}\/|\/)/u.test(entry.specifier)){
            selected.set(entry.offset,{token:tokenAtOffset(tokens,entry.offset),kind:'import'});
        }
    }
    for(let index=0;index<tokens.length;index+=1){
        const token=tokens[index];
        if(token.type!=='identifier')continue;
        if(resolveReference&&token.value==='import'
            &&!identifierIsProperty(tokens,index)&&tokens[index+1]?.value==='.'
            &&tokens[index+2]?.value==='meta'&&tokens[index+3]?.value==='.'
            &&tokens[index+4]?.value==='resolve'&&tokens[index+5]?.value==='('
            &&tokens[index+6]?.type==='string'&&tokens[index+7]?.value===')'){
            const literal=tokens[index+6];
            selected.set(literal.start,{token:literal,kind:'import-resolve'});
        }
        if(tokens[index+1]?.value!=='(')continue;
        if(!RESOURCE_CALLEE_NAMES.has(token.value))continue;
        resourceBindings??=resourceBindingScopes(tokens);
        const callee=globalResourceCallee(tokens,index,resourceBindings);
        if(callee<0)continue;
        const constructor=tokens[callee-1]?.value==='new';
        if(URL_CONSTRUCTOR_NAMES.has(token.value)&&!constructor)continue;
        const argumentsList=callArgumentTokens(tokens,index+1);
        if(token.value==='fetch'&&!literalResourceFetch(argumentsList))continue;
        if(token.value==='URL'&&!localResourceBase(argumentsList[1],resourceBindings))continue;
        const selectedArguments=token.value==='importScripts'?argumentsList:argumentsList.slice(0,1);
        for(const argument of selectedArguments){
            for(const literal of literalExpressionResults(argument)){
                if((token.value==='fetch'||token.value==='URL')
                    &&!RESOURCE_EXTENSION.test(literal.value))continue;
                if((token.value==='fetch'||token.value==='URL')
                    &&!resolveReference&&/\.html?(?:[?#]|$)/iu.test(literal.value))continue;
                const kind=token.value==='fetch'?'fetch'
                    :token.value==='URL'&&!/\.(?:js|mjs)(?:[?#]|$)/iu.test(literal.value)?'asset':'script';
                const documentBase=['Worker','SharedWorker','fetch'].includes(token.value)
                    ||(token.value==='URL'&&argumentsList[1]?.[0]?.value!=='import');
                reportAssetReference(onReference,literal.value,kind,documentBase?'document':undefined);
                selected.set(literal.start,{
                    token:literal,
                    kind,
                    baseKind:documentBase?'document':undefined
                });
            }
        }
    }
    return [...selected.values()].map(function versionJavaScriptReference({token,kind,baseKind}){
        if(resolveReference){
            const value=resolveReference({url:token.value,kind,baseKind});
            if(value===undefined||value===token.value)return null;
            return stringReferenceEdit(source,token,null,[{start:0,end:token.value.length,value}]);
        }
        return stringReferenceEdit(source,token,version);
    }).filter(Boolean);
}

function cssStringEnd(source,start){
    const quote=source[start];
    let cursor=start+1;
    while(cursor<source.length){
        if(source[cursor]==='\\'){cursor+=2;continue;}
        if(source[cursor]===quote)return cursor+1;
        cursor+=1;
    }
    return source.length;
}

function cssReferenceEdits(source,version,onReference,versionReference=versionAssetUrl){
    const edits=[];
    let cursor=0;
    let importUrlStart=-1;
    function skipSpaceAndComments(start){
        let position=start;
        while(position<source.length){
            if(/\s/u.test(source[position])){position+=1;continue;}
            if(source.startsWith('/*',position)){
                const close=source.indexOf('*/',position+2);
                position=close<0?source.length:close+2;
                continue;
            }
            break;
        }
        return position;
    }
    function addReference(start,end,kind='asset'){
        const original=source.slice(start,end);
        if(original.includes('\\'))return;
        reportAssetReference(onReference,original,kind);
        const value=versionReference(original,version,kind);
        if(value!==original)edits.push({start,end,value});
    }
    while(cursor<source.length){
        if(source.startsWith('/*',cursor)){
            const end=source.indexOf('*/',cursor+2);
            cursor=end<0?source.length:end+2;
            continue;
        }
        if(source[cursor]==='"'||source[cursor]==="'"){
            cursor=cssStringEnd(source,cursor);
            continue;
        }
        const ch=source[cursor];
        if(ch==='@'){
            CSS_AT_IMPORT_STICKY.lastIndex=cursor;
            if(CSS_AT_IMPORT_STICKY.test(source)){
                const start=skipSpaceAndComments(cursor+7);
                importUrlStart=start;
                if(source[start]==='"'||source[start]==="'"){
                    const end=cssStringEnd(source,start);
                    addReference(start+1,end-1,'style');
                    cursor=end;
                    continue;
                }
            }
        }
        if((ch==='u'||ch==='U')&&!/[\w-]/u.test(source[cursor-1]??'')){
            CSS_URL_CALL_STICKY.lastIndex=cursor;
            if(CSS_URL_CALL_STICKY.test(source)){
                const kind=cursor===importUrlStart?'style':'asset';
                const open=source.indexOf('(',cursor);
                const start=skipSpaceAndComments(open+1);
                if(source[start]==='"'||source[start]==="'"){
                    const end=cssStringEnd(source,start);
                    addReference(start+1,end-1,kind);
                    cursor=end;
                }else{
                    let end=start;
                    while(end<source.length&&source[end]!==')'){
                        end+=source[end]==='\\'?2:1;
                    }
                    let valueEnd=Math.min(end,source.length);
                    while(valueEnd>start&&/\s/u.test(source[valueEnd-1]))valueEnd-=1;
                    addReference(start,valueEnd,kind);
                    cursor=Math.min(end+1,source.length);
                }
                continue;
            }
        }
        cursor+=1;
    }
    return edits;
}

function importMapReferenceEdits(source,version,onReference,rewrite=true){
    const tokens=tokenize(source);
    const edits=[];
    function objectProperties(start){
        if(tokens[start]?.type!=='punctuator'||tokens[start].value!=='{')return [];
        const properties=[];
        let cursor=start+1;
        while(cursor<tokens.length&&!(tokens[cursor].type==='punctuator'&&tokens[cursor].value==='}')){
            const key=tokens[cursor];
            if(key.type!=='string'||tokens[cursor+1]?.value!==':')return [];
            const valueIndex=cursor+2;
            const value=tokens[valueIndex];
            if(!value)return [];
            let end=valueIndex;
            if(value.type==='punctuator'&&(value.value==='{'||value.value==='[')){
                end=matchingToken(tokens,valueIndex,value.value,value.value==='{'?'}':']');
                if(end<0)return [];
            }
            properties.push({key:key.value,keyToken:key,valueIndex,value,end:tokens[end].end});
            cursor=end+1;
            if(tokens[cursor]?.value===',')cursor+=1;
            else if(tokens[cursor]?.value!=='}')return [];
        }
        return properties;
    }
    function cleanProperties(properties,{scopes=false}={}){
        if(!rewrite)return properties;
        const groups=new Map();
        const removed=new Set();
        for(const property of properties){
            const key=scopes
                ?versionImportMapUrl(property.key,null)
                :versionImportMapSpecifier(property.key,null);
            if(!groups.has(key))groups.set(key,[]);
            groups.get(key).push(property);
        }
        for(const [key,group] of groups){
            if(group.every(function unchangedKey(property){return property.key===key;}))continue;
            // An authored clean key owns the target when old generated aliases converge.
            const selected=group.findLast(function existingCleanKey(property){
                return property.key===key;
            })??group.at(-1);
            for(const property of group){
                if(property!==selected)removed.add(property);
            }
            const edit=stringReferenceEdit(
                source,
                selected.keyToken,
                null,
                importMapUrlVersionEdits(selected.key,null)
            );
            if(edit)edits.push(edit);
        }
        for(let index=0;index<properties.length;index+=1){
            if(!removed.has(properties[index]))continue;
            const first=index;
            while(removed.has(properties[index+1]))index+=1;
            edits.push({
                start:first===0?properties[first].keyToken.start:properties[first-1].end,
                end:first===0&&index<properties.length-1
                    ?properties[index+1].keyToken.start:properties[index].end,
                value:''
            });
        }
        return properties.filter(function retainedProperty(property){return !removed.has(property);});
    }
    function cleanImports(start){
        const properties=cleanProperties(objectProperties(start));
        for(const property of properties){
            if(property.value.type!=='string'||property.key.endsWith('/'))continue;
            reportAssetReference(onReference,property.value.value,'import');
            if(!rewrite||property.value.value.split(/[?#]/u)[0].endsWith('/'))continue;
            const edit=stringReferenceEdit(source,property.value,null);
            if(edit)edits.push(edit);
        }
    }
    for(const property of objectProperties(0)){
        if(property.key==='imports')cleanImports(property.valueIndex);
        if(property.key==='scopes'){
            const scopes=cleanProperties(objectProperties(property.valueIndex),{scopes:true});
            for(const scope of scopes)cleanImports(scope.valueIndex);
        }
    }
    return edits;
}

export function rewriteAssetReferences(source,{filePath,version=SDK_VERSION,onReference}={}){
    if(!is.string(source))throw new TypeError('Asset reference source must be a string.');
    const extension=path.extname(String(filePath??'')).toLowerCase();
    if(extension==='.js'||extension==='.mjs'){
        return applyReferenceEdits(source,javascriptReferenceEdits(source,version,onReference));
    }
    if(extension==='.css')return applyReferenceEdits(source,cssReferenceEdits(source,version,onReference));
    if(extension==='.html'||extension==='.htm'){
        return applyReferenceEdits(source,htmlReferenceEdits(source,version,onReference));
    }
    if(extension==='.json'&&path.basename(String(filePath)).toLowerCase()==='arcane.importmap.json'){
        return applyReferenceEdits(source,importMapReferenceEdits(source,version,onReference));
    }
    return source;
}

export function resolveAssetReference({url,baseHref,baseKind},{ownerUrl,documentUrl=ownerUrl,managedMap=false}){
    if(baseKind==='component-runtime'&&url.startsWith('./arcane/')){
        const owner=new URL(ownerUrl);
        const marker='/arcane/components/';
        const componentIndex=owner.pathname.lastIndexOf(marker);
        if(componentIndex>=0){
            // HTMLImport resolves these component attributes against their
            // installed runtime, independently of the host document's base.
            const runtimeRoot=new URL(owner.pathname.slice(0,componentIndex+'/arcane/'.length),owner.origin);
            return new URL(url.slice('./arcane/'.length),runtimeRoot);
        }
    }
    const base=baseHref?new URL(baseHref,ownerUrl)
        :managedMap||baseKind==='document'||baseKind==='component-runtime'?documentUrl:ownerUrl;
    return new URL(url,base);
}

function registerSpecifier(registry,specifier,target){
    registry.set(specifier,{specifier,target});
}

function translateImportMapScopes(scopes, translateUrl) {
    if (scopes === undefined) return undefined;
    const translated = {};
    for (const [scope, entries] of Object.entries(scopes)) {
        const imports = {};
        for (const [specifier, target] of Object.entries(entries)) {
            imports[translateUrl(specifier)] = translateUrl(target);
        }
        translated[translateUrl(scope)] = imports;
    }
    return translated;
}

function versionImportMapSpecifier(specifier,version){
    if(specifier.endsWith('/')||!/^(?:\.{1,2}\/|\/|[A-Za-z][A-Za-z0-9+.-]*:\/\/)/u.test(specifier))return specifier;
    return versionImportMapUrl(specifier,version);
}

function versionImportMapUrl(value,version){
    return applyReferenceEdits(value,importMapUrlVersionEdits(value,version));
}

function importMapUrlVersionEdits(value,version){
    return assetUrlVersionEdits(value,version);
}

function validateInventory(files){
    if(!is.array(files))throw new TypeError('buildImportMap files must be an array.');
    const exact=new Set();
    for(const value of [...files].sort(compareText)){
        const relative=safeRelativePath(value,'runtime inventory path');
        exact.add(relative);
    }
    return exact;
}

function encodedUrlPath(relative) {
    return relative.split('/').map(encodeURIComponent).join('/');
}

export async function buildImportMap({files,signal,version=SDK_VERSION,encodePaths=false}={}){
    throwIfAborted(signal);
    const inventory=validateInventory(files);
    function runtimeTarget(relative) {
        return `./arcane/${encodePaths ? encodedUrlPath(relative) : relative}`;
    }
    const modules=[...inventory]
        .filter(relative=>relative.startsWith('modules/')
            &&!relative.slice('modules/'.length).includes('/')
            &&JAVASCRIPT_EXTENSION.test(relative))
        .sort(compareText);
    const namedRegistry=new Map();
    for(const relative of modules){
        throwIfAborted(signal);
        const name=path.posix.basename(relative).replace(JAVASCRIPT_EXTENSION,'');
        registerSpecifier(namedRegistry,`arcane/${name}`,runtimeTarget(relative));
    }
    const entities=[...inventory].filter(relative=>relative.startsWith('entities/')
        &&!relative.slice('entities/'.length).includes('/')
        &&JAVASCRIPT_EXTENSION.test(relative)).sort(compareText);
    for(const relative of entities){
        throwIfAborted(signal);
        const name=path.posix.basename(relative).replace(JAVASCRIPT_EXTENSION,'');
        registerSpecifier(namedRegistry,`arcane/entities/${name}`,runtimeTarget(relative));
    }
    for(const [specifier,relative] of STATIC_RUNTIME_PACKAGE_IMPORTS){
        if(inventory.has(relative)){
            registerSpecifier(namedRegistry,specifier,`./arcane/${relative}`);
        }
    }
    for(const [specifier,relative] of SDK_BROWSER_SELF_IMPORTS){
        if(inventory.has(relative)){
            registerSpecifier(namedRegistry,specifier,`./arcane/${relative}`);
        }
    }
    if(inventory.has('sdk/dom-event-instrumentation.mjs')){
        registerSpecifier(
            namedRegistry,
            'arcane-os/dom-event-instrumentation',
            './arcane/sdk/dom-event-instrumentation.mjs'
        );
    }
    if(inventory.has(PERSISTENT_CHAT_MODULE)){
        registerSpecifier(
            namedRegistry,
            PERSISTENT_CHAT_IMPORT,
            './arcane/modules/PersistentAIChatSession.js'
        );
    }
    if(inventory.has('dependencies/strong-type/index.js')){
        registerSpecifier(
            namedRegistry,
            'strong-type',
            './arcane/dependencies/strong-type/index.js'
        );
        registerSpecifier(
            namedRegistry,
            './node_modules/strong-type/index.js',
            './arcane/dependencies/strong-type/index.js'
        );
    }
    if(inventory.has('sdk/dependencies/event-pubsub/index.js')){
        registerSpecifier(
            namedRegistry,
            'event-pubsub',
            './arcane/sdk/dependencies/event-pubsub/index.js'
        );
    }
    if (inventory.has('sdk/dependencies/ws-share/WS.js')) {
        registerSpecifier(
            namedRegistry,
            'ws-share',
            './arcane/sdk/dependencies/ws-share/WS.js'
        );
    }
    for(const relative of [...inventory].sort(compareText)){
        if(JAVASCRIPT_EXTENSION.test(relative)){
            const target=runtimeTarget(relative);
            if(relative.startsWith('modules/')||relative.startsWith('entities/')){
                registerSpecifier(namedRegistry,`arcane-os/${relative}`,target);
            }
            registerSpecifier(namedRegistry,target,target);
        }
    }
    const imports={};
    for(const entry of [...namedRegistry.values()].sort((left,right)=>compareText(left.specifier,right.specifier))){
        const target=versionAssetUrl(entry.target,version);
        imports[entry.specifier]=target;
        imports[versionImportMapSpecifier(entry.specifier,version)]=target;
    }
    const result = {
        imports,
        excludedModules:[]
    };
    if (inventory.has('sdk/dependencies/event-pubsub/index.js')
        && inventory.has('sdk/dependencies/event-pubsub/dependencies/strong-type/index.js')) {
        result.scopes = {
            './arcane/sdk/dependencies/event-pubsub/': {
                'strong-type': versionAssetUrl(
                    './arcane/sdk/dependencies/event-pubsub/dependencies/strong-type/index.js',
                    version
                )
            }
        };
    }
    return result;
}

function pathInside(root,target){
    const relative=path.relative(root,target);
    return relative===''||(!relative.startsWith('..')&&!path.isAbsolute(relative));
}

function samePath(left,right){
    const a=path.resolve(left);
    const b=path.resolve(right);
    return process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
}

async function physicalRuntime(workspaceRoot,signal){
    const requestedRoot=path.join(workspaceRoot,'arcane');
    let rootInfo;
    try{rootInfo=await lstat(requestedRoot);}
    catch(error){
        if(error?.code==='ENOENT')fail(`Workspace Arcane runtime is missing: ${requestedRoot}.`);
        throw error;
    }
    if(rootInfo.isSymbolicLink()||!rootInfo.isDirectory()){
        fail('Workspace Arcane runtime must be a real directory, not a symbolic link or junction.');
    }
    const canonicalRoot=await realpath(requestedRoot);
    if(!samePath(requestedRoot,canonicalRoot)){
        fail('Workspace Arcane runtime must stay inside its physical workspace directory.');
    }
    const files=[];
    async function visit(directory,relativeRoot=''){
        throwIfAborted(signal);
        const entries=await readdir(directory,{withFileTypes:true});
        entries.sort((left,right)=>compareText(left.name,right.name));
        for(const entry of entries){
            throwIfAborted(signal);
            const relative=relativeRoot?`${relativeRoot}/${entry.name}`:entry.name;
            const absolute=path.join(directory,entry.name);
            const info=await lstat(absolute);
            if(info.isSymbolicLink()){
                fail(`Workspace Arcane runtime contains a symbolic link or junction: ${relative}.`);
            }
            if(info.isDirectory())await visit(absolute,relative);
            else if(info.isFile())files.push(relative);
            else fail(`Workspace Arcane runtime contains a non-file entry: ${relative}.`);
        }
    }
    await visit(canonicalRoot);
    return {files};
}

async function managedImportMapBuild(resolvedWorkspace,resolvedApp,signal){
    const installed=await readInstalledSdkLayout(resolvedWorkspace);
    const runtime=await (installed
        ?installedRuntimeFiles(resolvedWorkspace,installed,signal)
        :physicalRuntime(resolvedWorkspace,signal));
    const version=null;
    const built=await buildImportMap({files:runtime.files,signal,version});
    if(installed?.direct){
        const imports={};
        const rootApplication=samePath(resolvedWorkspace,resolvedApp);
        function installedBrowserUrl(value){
            return value.startsWith('./')
                ?`./${installedRuntimeTarget(value.slice(2),installed,{browser:true})}`:value;
        }
        function installedPhysicalCompatibilityUrl(value){
            if(!value.startsWith('./arcane/sdk/')
                &&!value.startsWith('./arcane/dependencies/strong-type/'))return null;
            return `./${installed.routes[0].destination}/${value.slice('./arcane/'.length)}`;
        }
        for(const [specifier,target] of Object.entries(built.imports)){
            if(rootApplication&&specifier.startsWith('arcane/'))continue;
            const selected=installedBrowserUrl(target);
            if(!rootApplication)imports[specifier]=selected;
            // Relative module imports and bare names must resolve to the same instance.
            imports[installedBrowserUrl(specifier)]=selected;
            const physicalCompatibilityUrl=installedPhysicalCompatibilityUrl(specifier);
            if(physicalCompatibilityUrl)imports[physicalCompatibilityUrl]=selected;
        }
        built.imports=imports;
        if (built.scopes !== undefined) {
            built.scopes = translateImportMapScopes(built.scopes, installedBrowserUrl);
        }
    }
    const document = {imports:built.imports};
    if (built.scopes !== undefined) document.scopes = built.scopes;
    const json=`${JSON.stringify(document,null,2).replaceAll('<','\\u003c')}\n`;
    return {built,json,version};
}

export async function readWorkspaceAssetVersion(workspaceRoot){
    const installed=await readInstalledSdkLayout(workspaceRoot);
    if(installed)return installed.version;
    let source;
    try{source=await readFileFromDisk(path.join(workspaceRoot,'arcane.lock.json'),'utf8');}
    catch(error){
        if(error?.code==='ENOENT')return SDK_VERSION;
        throw error;
    }
    const document=JSON.parse(source);
    const version=document?.sdk?.version;
    return is.string(version)&&version?version:SDK_VERSION;
}

function asciiLower(value){
    return String(value).replace(/[A-Z]/g,character=>
        String.fromCodePoint(character.codePointAt(0)+0x20));
}

function trimHtmlAsciiWhitespace(value){
    return String(value).replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/gu,'');
}

function canonicalHtmlToken(value){
    return asciiLower(trimHtmlAsciiWhitespace(value));
}

function htmlTagName(value){
    if(/[\u0000\p{White_Space}]/u.test(value)){
        fail('Application HTML contains a malformed structural tag name.');
    }
    return asciiLower(value);
}

function parseTagAttributes(openTag){
    const attributes=new Map();
    const duplicates=new Set();
    const positions=new Map();
    Object.defineProperty(attributes,'duplicates',{value:duplicates});
    Object.defineProperty(attributes,'positions',{value:positions});
    const tagHead=openTag.match(/^<[A-Za-z][^\t\n\f\r />]*(?=[\t\n\f\r />])/u);
    if(!tagHead)fail('Application HTML contains a malformed structural start tag.');
    let index=tagHead[0].length;
    while(index<openTag.length){
        while(/[\t\n\f\r ]/u.test(openTag[index]??''))index+=1;
        if(openTag[index]==='>'||index>=openTag.length)break;
        if(openTag[index]==='/'){
            index+=1;
            if(openTag[index]==='>')break;
            fail('Application HTML contains a nonterminal self-closing slash in a structural tag.');
        }
        const start=index;
        while(index<openTag.length&&!/[\t\n\f\r =>/]/u.test(openTag[index]))index+=1;
        const name=asciiLower(openTag.slice(start,index));
        const nameEnd=index;
        while(/[\t\n\f\r ]/u.test(openTag[index]??''))index+=1;
        let value='';
        let valueStart=index;
        let valueEnd=index;
        let quote='';
        const assigned=openTag[index]==='=';
        if(openTag[index]==='='){
            index+=1;
            while(/[\t\n\f\r ]/u.test(openTag[index]??''))index+=1;
            quote=openTag[index];
            if(quote==='\''||quote==='"'){
                index+=1;
                valueStart=index;
                while(index<openTag.length&&openTag[index]!==quote)index+=1;
                valueEnd=index;
                value=openTag.slice(valueStart,index);
                if(openTag[index]===quote)index+=1;
            }else{
                quote='';
                valueStart=index;
                while(index<openTag.length&&!/[\t\n\f\r >]/u.test(openTag[index]))index+=1;
                valueEnd=index;
                value=openTag.slice(valueStart,index);
            }
        }
        if(name){
            const position={start:valueStart,end:valueEnd,quote,nameEnd,assigned};
            if(attributes.has(name)){
                duplicates.add(name);
                const original=positions.get(name);
                original.additional??=[];
                original.additional.push(position);
            }
            else{
                attributes.set(name,value);
                positions.set(name,position);
            }
        }
    }
    return attributes;
}

function decodeStructuralAttribute(value,label){
    const source=String(value);
    if(!source.includes('&'))return source;
    const decoded=source.replace(
        /&(?:#([0-9]+)|#x([a-f0-9]+)|(amp|apos|gt|lt|quot));/giu,
        (match,decimal,hex,named)=>{
            if(named){
                return {amp:'&',apos:"'",gt:'>',lt:'<',quot:'"'}[asciiLower(named)];
            }
            const point=Number.parseInt(decimal??hex,decimal?10:16);
            if(!is.safeInteger(point)||point<=0||point>0x10ffff
                ||(point>=0xd800&&point<=0xdfff)){
                fail(`Application HTML ${label} contains an invalid character reference.`);
            }
            return String.fromCodePoint(point);
        }
    );
    if(/&(?:#[^;\s&]*|[A-Za-z][A-Za-z0-9]*);/u.test(source.replace(
        /&(?:#[0-9]+|#x[a-f0-9]+|amp|apos|gt|lt|quot);/giu,''
    ))){
        fail(
            `Application HTML ${label} contains an unsupported or ambiguous character reference.`
        );
    }
    return decoded;
}

function structuralAttribute(attributes,name,element){
    if(attributes.duplicates.has(name)){
        fail(`Application HTML ${element} repeats its ${name} attribute.`);
    }
    return decodeStructuralAttribute(attributes.get(name)??'',`${element} ${name}`);
}

function scriptType(attributes){
    return canonicalHtmlToken(structuralAttribute(attributes,'type','script'));
}

function htmlTagEnd(html,start){
    let state='before-attribute-name';
    let quote=null;
    for(let index=start;index<html.length;index+=1){
        const character=html[index];
        if(state==='quoted-attribute-value'){
            if(character===quote)quote=null;
            if(quote===null)state='after-quoted-attribute-value';
            continue;
        }
        if(character==='>')return index+1;
        const whitespace=/[\t\n\f\r ]/u.test(character);
        if(state==='before-attribute-name'){
            if(whitespace)continue;
            state=character==='/'?'self-closing-start-tag':'attribute-name';
            continue;
        }
        if(state==='attribute-name'){
            if(whitespace)state='after-attribute-name';
            else if(character==='=')state='before-attribute-value';
            else if(character==='/')state='self-closing-start-tag';
            continue;
        }
        if(state==='after-attribute-name'){
            if(whitespace)continue;
            if(character==='=')state='before-attribute-value';
            else if(character==='/')state='self-closing-start-tag';
            else state='attribute-name';
            continue;
        }
        if(state==='before-attribute-value'){
            if(whitespace)continue;
            if(character==='\''||character==='"'){
                quote=character;
                state='quoted-attribute-value';
            }else state='unquoted-attribute-value';
            continue;
        }
        if(state==='unquoted-attribute-value'){
            if(whitespace)state='before-attribute-name';
            continue;
        }
        if(state==='after-quoted-attribute-value'){
            if(whitespace)state='before-attribute-name';
            else if(character==='/')state='self-closing-start-tag';
            else state='attribute-name';
            continue;
        }
        if(state==='self-closing-start-tag'){
            if(whitespace)state='before-attribute-name';
            else state='attribute-name';
        }
    }
    fail('Application HTML contains a tag that reaches end of file before ">".');
}

const RAW_TEXT_ELEMENTS=new Set(['iframe','noembed','noframes','noscript','script','style','xmp']);
const RCDATA_ELEMENTS=new Set(['textarea','title']);
const TEXT_ELEMENTS=new Set([...RAW_TEXT_ELEMENTS,...RCDATA_ELEMENTS]);

function rawElementEnd(html,tag,openEnd){
    const closePattern=new RegExp(`<\\/${tag}(?=[\\t\\n\\f\\r />]|$)`,'gi');
    closePattern.lastIndex=openEnd;
    const close=closePattern.exec(html);
    if(!close)return {end:html.length,contentEnd:html.length,closed:false};
    const end=htmlTagEnd(html,close.index+close[0].length);
    const closeTag=html.slice(close.index,end);
    if(!new RegExp(`^<\\/${tag}[\\t\\n\\f\\r ]*>$`,'i').test(closeTag)){
        fail(`Application HTML contains a malformed </${tag}> end tag.`);
    }
    return {end,contentEnd:close.index,closed:true};
}

function commentEnd(html,start){
    if(html.startsWith('<!-->',start))return start+5;
    if(html.startsWith('<!--->',start))return start+6;
    const canonical=html.indexOf('-->',start+4);
    const bang=html.indexOf('--!>',start+4);
    const close=canonical<0?bang:bang<0?canonical:Math.min(canonical,bang);
    if(close<0)fail('Application HTML contains an unterminated comment.');
    return close+(close===bang?4:3);
}

function htmlTagHead(html,start){
    HTML_TAG_HEAD_STICKY.lastIndex=start;
    return HTML_TAG_HEAD_STICKY.exec(html);
}

function isAsciiLetterAt(source,index){
    const code=source.charCodeAt(index);
    return (code>=65&&code<=90)||(code>=97&&code<=122);
}

function validateEndTag(source,name){
    const match=source.match(/^<\/([A-Za-z][^\t\n\f\r />]*)[\t\n\f\r ]*>$/u);
    if(!match||asciiLower(match[1])!==name){
        fail(`Application HTML contains a malformed </${name}> end tag.`);
    }
}

function selectElementEnd(html,openEnd){
    const selected=rawElementEnd(html,'select',openEnd);
    if(!selected.closed)fail('Application HTML contains an unterminated <select> element.');
    return selected.end;
}

function nestedTemplateEnd(html,openEnd){
    let depth=1;
    let cursor=openEnd;
    while(cursor<html.length){
        const start=html.indexOf('<',cursor);
        if(start<0)return html.length;
        if(html.startsWith('<!--',start)){
            cursor=commentEnd(html,start);
            continue;
        }
        if(html.startsWith('<!',start)||html.startsWith('<?',start)){
            cursor=htmlTagEnd(html,start+2);
            continue;
        }
        const head=htmlTagHead(html,start);
        if(!head){
            if(html.startsWith('</',start)||isAsciiLetterAt(html,start+1)){
                fail('Application HTML template contains a malformed tag.');
            }
            cursor=start+1;
            continue;
        }
        const name=htmlTagName(head[1]);
        const end=htmlTagEnd(html,start+head[0].length);
        const closing=html[start+1]==='/';
        if(closing)validateEndTag(html.slice(start,end),name);
        if(name==='select'){
            if(closing){
                cursor=end;
                continue;
            }
            cursor=selectElementEnd(html,end);
            continue;
        }
        if(!closing&&name==='plaintext')return html.length;
        if(!closing&&TEXT_ELEMENTS.has(name)){
            cursor=rawElementEnd(html,name,end).end;
            continue;
        }
        if(name!=='template'){
            cursor=end;
            continue;
        }
        if(closing)depth-=1;
        else depth+=1;
        cursor=end;
        if(depth===0)return end;
    }
    return html.length;
}

function scanHtmlStructure(html){
    const scripts=[];
    const links=[];
    const bases=[];
    const metas=[];
    const elements=[];
    const styles=[];
    let headClose=-1;
    let bodyClose=-1;
    let cursor=0;
    while(cursor<html.length){
        const start=html.indexOf('<',cursor);
        if(start<0)break;
        if(html.startsWith('<!--',start)){
            cursor=commentEnd(html,start);
            continue;
        }
        if(html.startsWith('<!',start)){
            const end=htmlTagEnd(html,start+2);
            cursor=end;
            continue;
        }
        if(html.startsWith('<?',start)){
            cursor=htmlTagEnd(html,start+2);
            continue;
        }
        const head=htmlTagHead(html,start);
        if(!head){
            if(html.startsWith('</',start)||isAsciiLetterAt(html,start+1)){
                fail('Application HTML contains a malformed tag.');
            }
            cursor=start+1;
            continue;
        }
        const tag=htmlTagName(head[1]);
        const closing=html[start+1]==='/';
        const openEnd=htmlTagEnd(html,start+head[0].length);
        const open=html.slice(start,openEnd);
        if(tag==='select'){
            if(closing){
                cursor=openEnd;
                continue;
            }
            cursor=selectElementEnd(html,openEnd);
            continue;
        }
        if(closing){
            validateEndTag(open,tag);
            if(tag==='head'&&headClose<0)headClose=start;
            if(tag==='body'&&bodyClose<0)bodyClose=start;
            cursor=openEnd;
            continue;
        }
        if(tag!=='template')elements.push({tag,start,end:openEnd,open});
        if(tag==='link'){
            links.push({start,end:openEnd,open});
            cursor=openEnd;
            continue;
        }
        if(tag==='base'){
            bases.push({start,end:openEnd,open});
            cursor=openEnd;
            continue;
        }
        if(tag==='meta'){
            metas.push({start,end:openEnd,open});
            cursor=openEnd;
            continue;
        }
        if(tag==='template'){
            cursor=nestedTemplateEnd(html,openEnd);
            continue;
        }
        if(tag==='plaintext'){
            cursor=html.length;
            continue;
        }
        if(!TEXT_ELEMENTS.has(tag)){
            cursor=openEnd;
            continue;
        }
        const raw=rawElementEnd(html,tag,openEnd);
        if(tag==='script')scripts.push({
            start,
            openEnd,
            contentEnd:raw.contentEnd,
            end:raw.end,
            open,
            closed:raw.closed
        });
        if(tag==='style')styles.push({start:openEnd,end:raw.contentEnd});
        cursor=raw.end;
    }
    return {scripts,links,bases,metas,elements,styles,headClose,bodyClose};
}

/** Retire active PWA references; source refresh may restrict removal to marked ownership. */
export function removePwaEntryReferences(html, {documentUrl, manifestUrl, markedManifestOnly = false} = {}) {
    if (!is.string(html)) throw new TypeError('PWA entry HTML must be a string.');
    const structure = scanHtmlStructure(html);
    const manifest = new URL(manifestUrl, documentUrl);
    const base = structure.bases.find(
        function baseWithHref(element) {
            return parseTagAttributes(element.open).has('href');
        }
    );
    const baseHref = base ? structuralAttribute(parseTagAttributes(base.open), 'href', 'base') : null;
    const resourceBase = baseHref ? new URL(baseHref, documentUrl) : documentUrl;
    const edits = [];
    for (const link of structure.links) {
        const attributes = parseTagAttributes(link.open);
        if (markedManifestOnly && !attributes.has('data-arcane-manifest')) continue;
        const href = htmlAttributeView(attributes.get('href') ?? '');
        const rel = htmlAttributeView(attributes.get('rel') ?? '');
        if (!href?.decoded || !rel) continue;
        let target;
        try {
            target = new URL(href.decoded, resourceBase);
        } catch (error) {
            // An unrelated non-URL reference stays under its authored owner.
            continue;
        }
        if (target.origin !== manifest.origin || target.pathname !== manifest.pathname) continue;
        const tokens = [...rel.decoded.matchAll(/[^\t\n\f\r ]+/gu)];
        const manifestTokens = tokens.filter(
            function manifestRelationship(token) {
                return asciiLower(token[0]) === 'manifest';
            }
        );
        if (manifestTokens.length === 0) continue;
        if (manifestTokens.length === tokens.length) {
            edits.push(
                {start: link.start, end: link.end, value: ''}
            );
            continue;
        }
        const position = attributes.positions.get('rel');
        for (const token of manifestTokens) {
            edits.push(
                {
                    start: link.start + position.start + rel.positions[token.index],
                    end: link.start + position.start + rel.positions[token.index + token[0].length],
                    value: ''
                }
            );
        }
    }
    for (const script of structure.scripts) {
        if (parseTagAttributes(script.open).has('data-arcane-pwa')) {
            edits.push(
                {start: script.start, end: script.end, value: ''}
            );
        }
    }
    return applyReferenceEdits(html, edits);
}

/** Update only active PWA entry references; registration never orders application startup. */
export function applyPwaEntryReferences(html,{manifestUrl,bootstrapUrl,markGeneratedManifest=false}={}){
    if(!is.string(html))throw new TypeError('PWA entry HTML must be a string.');
    if(!is.string(manifestUrl)||!manifestUrl||!is.string(bootstrapUrl)||!bootstrapUrl){
        throw new TypeError('PWA manifestUrl and bootstrapUrl must be nonempty strings.');
    }
    const structure=scanHtmlStructure(html);
    const edits=[];
    const additions=[];
    function attributeText(value){
        return value.replaceAll('&','&amp;').replaceAll('"','&quot;')
            .replaceAll("'",'&#39;').replaceAll('<','&lt;');
    }
    function updateTag(element,values,booleans=[]){
        const attributes=parseTagAttributes(element.open);
        const tagEdits=[];
        const missing=[];
        for(const [name,value] of Object.entries(values)){
            const position=attributes.positions.get(name);
            const encoded=attributeText(value);
            if(!position){
                missing.push(`${name}="${encoded}"`);
            }else if(!position.assigned){
                tagEdits.push({start:position.nameEnd,end:position.nameEnd,value:`="${encoded}"`});
            }else{
                tagEdits.push({
                    start:position.start,
                    end:position.end,
                    value:position.quote?encoded:`"${encoded}"`
                });
            }
        }
        for(const name of booleans){
            if(!attributes.has(name))missing.push(name);
        }
        let updated=applyReferenceEdits(element.open,tagEdits);
        if(missing.length){
            const end=updated.length-1;
            const slash=end-1;
            const positions=parseTagAttributes(updated).positions;
            const slashIsValue=[...positions.values()].some(function trailingAttributeSlash(position){
                return position.assigned&&position.start<=slash&&position.end>slash;
            });
            const close=updated[slash]==='/'&&!slashIsValue?slash:end;
            updated=updated.slice(0,close)+` ${missing.join(' ')}`+updated.slice(close);
        }
        edits.push({start:element.start,end:element.start+element.open.length,value:updated});
    }
    let manifestFound=false;
    for(const link of structure.links){
        const attributes=parseTagAttributes(link.open);
        const raw=attributes.get('rel')??'';
        const view=htmlAttributeView(raw);
        if(!view)continue;
        const manifestTokens=[...view.decoded.matchAll(/[^\t\n\f\r ]+/gu)]
            .filter(function manifestRelationship(token){return asciiLower(token[0])==='manifest';});
        if(manifestTokens.length===0)continue;
        if(!manifestFound){
            manifestFound=true;
            updateTag(link,{href:manifestUrl});
            continue;
        }
        // Retire duplicate manifest relationships while retaining other link attributes and roles.
        const position=attributes.positions.get('rel');
        for(const token of manifestTokens){
            edits.push({
                start:link.start+position.start+view.positions[token.index],
                end:link.start+position.start+view.positions[token.index+token[0].length],
                value:''
            });
        }
    }
    if(!manifestFound){
        const marker=markGeneratedManifest?' data-arcane-manifest':'';
        additions.push(`<link rel="manifest" href="${attributeText(manifestUrl)}"${marker}>`);
    }
    let bootstrapFound=false;
    for(const script of structure.scripts){
        if(!parseTagAttributes(script.open).has('data-arcane-pwa'))continue;
        if(bootstrapFound){
            edits.push({start:script.start,end:script.end,value:''});
            continue;
        }
        bootstrapFound=true;
        updateTag(script,{type:'module',src:bootstrapUrl},['async']);
    }
    if(!bootstrapFound){
        additions.push(`<script type="module" async data-arcane-pwa src="${attributeText(bootstrapUrl)}"></script>`);
    }
    if(additions.length){
        const newline=html.includes('\r\n')?'\r\n':'\n';
        const offset=structure.headClose>=0?structure.headClose
            :structure.bodyClose>=0?structure.bodyClose:html.length;
        edits.push({start:offset,end:offset,value:`${additions.join(newline)}${newline}`});
    }
    return applyReferenceEdits(html,edits);
}

function htmlAttributeView(value){
    let decoded='';
    const positions=[];
    for(let cursor=0;cursor<value.length;){
        const entity=value.slice(cursor).match(/^&(?:#([0-9]+)|#x([a-f0-9]+)|(amp|apos|gt|lt|quot));/iu);
        if(entity){
            const point=entity[1]||entity[2]
                ?Number.parseInt(entity[1]??entity[2],entity[1]?10:16)
                :null;
            if(point!==null&&(!is.safeInteger(point)||point<=0||point>0x10ffff))return null;
            const character=point===null
                ?{amp:'&',apos:"'",gt:'>',lt:'<',quot:'"'}[asciiLower(entity[3])]
                :String.fromCodePoint(point);
            for(let index=0;index<character.length;index+=1)positions.push(cursor);
            decoded+=character;
            cursor+=entity[0].length;
        }else{
            if(/^&[A-Za-z][A-Za-z0-9]*;/u.test(value.slice(cursor)))return null;
            positions.push(cursor);
            decoded+=value[cursor++];
        }
    }
    positions.push(value.length);
    return {decoded,positions};
}

function versionHtmlAttribute(value,version){
    // Map decoded URL positions back to authored HTML so existing query spelling survives.
    const view=htmlAttributeView(value);
    if(!view)return value;
    const {decoded,positions}=view;
    const edits=assetUrlVersionEdits(decoded,version).map(function authoredAttributeEdit(edit){
        return {
            start:positions[edit.start],
            end:positions[edit.end],
            value:edit.value.replaceAll('&','&amp;')
        };
    });
    return applyReferenceEdits(value,edits);
}

function htmlStyleReferenceEdits(source,version,onReference){
    const view=htmlAttributeView(source);
    if(!view)return [];
    const edits=cssReferenceEdits(view.decoded,version,onReference);
    return edits.map(function authoredStyleReference(edit){
        const start=view.positions[edit.start];
        const end=view.positions[edit.end];
        return {start,end,value:versionHtmlAttribute(source.slice(start,end),version)};
    });
}

function srcsetReferenceEdits(source,version,onReference,versionReference=versionHtmlAttribute){
    const edits=[];
    let cursor=0;
    while(cursor<source.length){
        while(/[\t\n\f\r ,]/u.test(source[cursor]??''))cursor+=1;
        if(cursor===source.length)break;
        const start=cursor;
        while(cursor<source.length&&!/[\t\n\f\r ]/u.test(source[cursor]))cursor+=1;
        let end=cursor;
        while(end>start&&source[end-1]===',')end-=1;
        const original=source.slice(start,end);
        const view=htmlAttributeView(original);
        if(view)reportAssetReference(onReference,view.decoded,'asset');
        const value=versionReference(original,version);
        if(value!==original)edits.push({start,end,value});
        if(end<cursor)continue;
        while(cursor<source.length&&source[cursor]!==',')cursor+=1;
    }
    return edits;
}

function htmlReferenceEdits(source,version,onReference){
    const structure=scanHtmlStructure(source);
    const edits=[];
    const sourceTags=new Set(['script','html-import','img','audio','video','source','track','iframe','embed']);
    const linkResources=new Set(['stylesheet','modulepreload','preload','icon','manifest']);
    const base=structure.bases[0];
    const baseHref=base?structuralAttribute(parseTagAttributes(base.open),'href','base'):null;
    const externalBase=baseHref&&(/^[A-Za-z][A-Za-z0-9+.-]*:/u.test(baseHref)||baseHref.startsWith('//'));
    function reportHtmlReference(reference){
        if(is.function(onReference))onReference({...reference,baseHref});
    }
    function addNestedEdits(offset,nested){
        if(externalBase)return;
        for(const edit of nested)edits.push({...edit,start:offset+edit.start,end:offset+edit.end});
    }
    for(const element of structure.elements){
        const attributes=parseTagAttributes(element.open);
        const selected=[];
        const activeScript=element.tag!=='script'
            ||['','module','text/javascript','application/javascript'].includes(scriptType(attributes));
        if(sourceTags.has(element.tag)&&element.tag!=='html-import'&&activeScript)selected.push('src');
        if(element.tag==='html-import')selected.push('href');
        if(element.tag==='video')selected.push('poster');
        if(element.tag==='object')selected.push('data');
        if(element.tag==='input'&&canonicalHtmlToken(attributes.get('type')??'')==='image')selected.push('src');
        const relationships=canonicalHtmlToken(attributes.get('rel')??'').split(/[\t\n\f\r ]+/u);
        if(element.tag==='link'){
            if(relationships.some(function loadsResource(relationship){return linkResources.has(relationship);})){selected.push('href');}
        }
        for(const name of selected){
            const original=attributes.get(name);
            if(!original)continue;
            const destination=canonicalHtmlToken(attributes.get('as')??'');
            const kind=element.tag==='script'?'script'
                :element.tag==='html-import'?'component'
                :element.tag==='iframe'?'document'
                :element.tag==='link'&&relationships.includes('stylesheet')?'style'
                :element.tag==='link'&&relationships.includes('modulepreload')?'script'
                :element.tag==='link'&&relationships.includes('preload')
                    &&['script','worker','style'].includes(destination)?destination==='style'?'style':'script':'asset';
            const view=htmlAttributeView(original);
            if(view)reportAssetReference(reportHtmlReference,view.decoded,kind,
                (name==='href'||name==='src')&&view.decoded.startsWith('./arcane/')
                    ?'component-runtime':'document');
            if(externalBase)continue;
            const value=versionHtmlAttribute(original,version);
            if(value===original)continue;
            const position=attributes.positions.get(name);
            edits.push({start:element.start+position.start,end:element.start+position.end,value});
        }
        if((element.tag==='img'||element.tag==='source')&&attributes.has('srcset')){
            addNestedEdits(element.start+attributes.positions.get('srcset').start,
                srcsetReferenceEdits(attributes.get('srcset'),version,reportHtmlReference));
        }
        if(attributes.has('style')){
            addNestedEdits(element.start+attributes.positions.get('style').start,
                htmlStyleReferenceEdits(attributes.get('style'),version,reportHtmlReference));
        }
    }
    for(const script of structure.scripts){
        const attributes=parseTagAttributes(script.open);
        if(attributes.has('src'))continue;
        const type=scriptType(attributes);
        const body=source.slice(script.openEnd,script.contentEnd);
        if(type==='importmap')addNestedEdits(script.openEnd,importMapReferenceEdits(body,version,reportHtmlReference,!externalBase));
        else if(['','module','text/javascript','application/javascript'].includes(type)){
            addNestedEdits(script.openEnd,javascriptReferenceEdits(body,version,reportHtmlReference));
        }
    }
    for(const style of structure.styles){
        addNestedEdits(style.start,cssReferenceEdits(source.slice(style.start,style.end),version,reportHtmlReference));
    }
    return edits;
}

function removeManagedBlocks(html,blocks){
    let result=html;
    for(const block of [...blocks].sort((left,right)=>right.start-left.start)){
        let start=block.start;
        let end=block.end;
        const lineStart=result.lastIndexOf('\n',start-1)+1;
        const blankPrefix=/^[\t\n\f\r ]*$/u.test(result.slice(lineStart,start));
        if(blankPrefix)start=lineStart;
        const trailing=result.slice(end).match(/^(?:\r?\n)/u);
        if(trailing)end+=trailing[0].length;
        else if(blankPrefix&&start>0&&result[start-1]==='\n')start-=result[start-2]==='\r'?2:1;
        result=result.slice(0,start)+result.slice(end);
    }
    return result;
}

function firstModulePosition(html,structure=scanHtmlStructure(html)){
    let first=-1;
    for(const script of structure.scripts){
        const attributes=parseTagAttributes(script.open);
        if(scriptType(attributes)==='module'
            &&(first<0||script.start<first))first=script.start;
    }
    for(const link of structure.links){
        const attributes=parseTagAttributes(link.open);
        const relationships=canonicalHtmlToken(structuralAttribute(attributes,'rel','link'))
            .split(/[\t\n\f\r ]+/u);
        if(relationships.includes('modulepreload')&&(first<0||link.start<first))first=link.start;
    }
    return first;
}

function firstBlockingLoadPosition(html,{skipManaged=false}={},structure=scanHtmlStructure(html)){
    let first=-1;
    for(const script of structure.scripts){
        const attributes=parseTagAttributes(script.open);
        structuralAttribute(attributes,'type','script');
        if(skipManaged&&attributes.has(MANAGED_IMPORT_MAP_ATTRIBUTE))continue;
        if(first<0||script.start<first)first=script.start;
    }
    for(const link of structure.links){
        const attributes=parseTagAttributes(link.open);
        const relationships=canonicalHtmlToken(structuralAttribute(attributes,'rel','link'))
            .split(/[\t\n\f\r ]+/u);
        if(relationships.includes('modulepreload')&&(first<0||link.start<first)){
            first=link.start;
        }
    }
    return first;
}

export function inspectImportMapHtml(html){
    const source=String(html);
    const structure=scanHtmlStructure(source);
    const bases=structure.bases.map(base=>({
        start:base.start,
        end:base.end,
        href:structuralAttribute(parseTagAttributes(base.open),'href','base')
    }));
    const managedMaps=structure.scripts.filter(script=>{
        const attributes=parseTagAttributes(script.open);
        return attributes.has(MANAGED_IMPORT_MAP_ATTRIBUTE)
            &&scriptType(attributes)==='importmap';
    }).map(script=>({start:script.start,end:script.end}));
    const scripts=structure.scripts.map(script=>{
        const attributes=parseTagAttributes(script.open);
        return {
            start:script.start,
            end:script.end,
            type:scriptType(attributes),
            src:structuralAttribute(attributes,'src','script'),
            managed:attributes.has(MANAGED_IMPORT_MAP_ATTRIBUTE)
        };
    });
    const links=structure.links.map(link=>{
        const attributes=parseTagAttributes(link.open);
        return {
            start:link.start,
            end:link.end,
            rel:canonicalHtmlToken(structuralAttribute(attributes,'rel','link')),
            href:structuralAttribute(attributes,'href','link')
        };
    });
    const metas=structure.metas.map(meta=>{
        const attributes=parseTagAttributes(meta.open);
        return {
            start:meta.start,
            end:meta.end,
            name:canonicalHtmlToken(structuralAttribute(attributes,'name','meta')),
            content:structuralAttribute(attributes,'content','meta')
        };
    });
    return {
        bases,
        managedMaps,
        scripts,
        links,
        metas,
        firstModulePosition:firstModulePosition(source)
    };
}

// Packaging shares the same lexical and HTML owners as managed browser maps.
// These internal helpers edit only executable/resource references, never prose.
export function nativeModuleHtml(source){
    const structure=scanHtmlStructure(source);
    function withAttributes(element){
        const attributes=parseTagAttributes(element.open);
        return {
            ...element,
            attributes,
            attribute:function attribute(name){
                return structuralAttribute(attributes,name,element.tag??'script');
            }
        };
    }
    return {
        ...structure,
        scripts:structure.scripts.map(withAttributes),
        elements:structure.elements.map(withAttributes),
        bases:structure.bases.map(withAttributes)
    };
}

export function rewriteNativeJavaScript(source,resolveReference){
    return applyReferenceEdits(source,javascriptReferenceEdits(source,null,null,resolveReference));
}

export function rewriteNativeStylesheet(source,resolveReference){
    return applyReferenceEdits(source,cssReferenceEdits(source,null,null,
        function nativeStyleReference(url,_version,kind){
            return resolveReference({url,kind})??url;
        }
    ));
}

export function rewriteNativeSrcset(source,resolveReference){
    return applyReferenceEdits(source,srcsetReferenceEdits(source,null,null,
        function nativeSrcsetReference(url){
            return resolveReference({url,kind:'asset'})??url;
        }
    ));
}

export function applyNativeReferenceEdits(source,edits){
    return applyReferenceEdits(source,edits);
}

function prepareManagedHtml(html,baseHref='../../'){
    const structure=scanHtmlStructure(html);
    const activeBases=structure.bases.map(base=>({
        ...base,
        href:structuralAttribute(parseTagAttributes(base.open),'href','base')
    }));
    if(activeBases.length!==1||activeBases[0].href!==baseHref){
        fail(`Application HTML must contain exactly one active <base href="${baseHref}"> element.`);
    }
    const complete=[];
    for(const script of structure.scripts){
        const attributes=parseTagAttributes(script.open);
        if(attributes.has(MANAGED_IMPORT_MAP_ATTRIBUTE)){
            if(scriptType(attributes)!=='importmap')continue;
            if(!script.closed){
                fail(`Application HTML contains an unterminated ${MANAGED_IMPORT_MAP_ATTRIBUTE} script.`);
            }
            complete.push({start:script.start,end:script.end});
        }
    }
    const withoutManaged=complete.length===0?html:removeManagedBlocks(html,complete);
    const cleanedStructure=complete.length===0?structure:scanHtmlStructure(withoutManaged);
    const cleanedBases=cleanedStructure.bases.map(base=>({
        ...base,
        href:structuralAttribute(parseTagAttributes(base.open),'href','base')
    }));
    if(cleanedBases.length!==1||cleanedBases[0].href!==baseHref){
        fail(`Application HTML must retain exactly one active <base href="${baseHref}"> element.`);
    }
    const firstBlocking=firstBlockingLoadPosition(withoutManaged,{},cleanedStructure);
    if(firstBlocking>=0&&cleanedBases[0].start>firstBlocking){
        fail('Application base element must precede every classic script, module, and modulepreload.');
    }
    const insertionPosition=cleanedBases[0].end;
    const lineStart=withoutManaged.lastIndexOf('\n',Math.max(0,cleanedBases[0].start-1))+1;
    const linePrefix=withoutManaged.slice(lineStart,cleanedBases[0].start);
    const indent=/^[\t\n\f\r ]*$/u.test(linePrefix)?linePrefix:'';
    const newline=withoutManaged.includes('\r\n')?'\r\n':'\n';
    return {withoutManaged,insertionPosition,indent,newline,baseHref};
}

function finalizeManagedHtml(prepared,json){
    const {withoutManaged,insertionPosition,indent,newline,baseHref}=prepared;
    const block=`${newline}${indent}<script type="importmap" ${MANAGED_IMPORT_MAP_ATTRIBUTE}>\n${json}</script>`;
    const rendered=withoutManaged.slice(0,insertionPosition)+block
        +withoutManaged.slice(insertionPosition);
    const rescanned=scanHtmlStructure(rendered);
    const managedScripts=rescanned.scripts.filter(script=>{
        const attributes=parseTagAttributes(script.open);
        return attributes.has(MANAGED_IMPORT_MAP_ATTRIBUTE)
            &&scriptType(attributes)==='importmap';
    });
    if(managedScripts.length!==1){
        fail('Generated application HTML must contain exactly one active managed Arcane import map.');
    }
    const managedPosition=managedScripts[0].start;
    const renderedBases=rescanned.bases.map(base=>({
        ...base,
        href:structuralAttribute(parseTagAttributes(base.open),'href','base')
    }));
    if(renderedBases.length!==1||renderedBases[0].href!==baseHref
        ||renderedBases[0].end>managedPosition
        ||!/^[\t\n\f\r ]*$/u.test(rendered.slice(renderedBases[0].end,managedPosition))){
        fail('Generated Arcane import-map HTML has an invalid or late base element.');
    }
    const blockingPosition=firstBlockingLoadPosition(rendered,{skipManaged:true},rescanned);
    if(blockingPosition>=0&&managedPosition>blockingPosition){
        fail('Generated Arcane import map is not before the first classic script, module, or modulepreload.');
    }
    return rendered;
}

function renderManagedHtml(html,json,baseHref='../../'){
    return finalizeManagedHtml(prepareManagedHtml(html,baseHref),json);
}

async function physicalDirectory(root,directory,{create=false,cache}={}){
    const resolvedRoot=path.resolve(root);
    const resolvedDirectory=path.resolve(directory);
    const cacheKey=cache?`${resolvedRoot}\n${resolvedDirectory}\n${create?1:0}`:null;
    if(cacheKey&&cache.has(cacheKey)){
        return cache.get(cacheKey);
    }
    if(!pathInside(resolvedRoot,resolvedDirectory)){
        fail(`Import-map directory escapes its application root: ${resolvedDirectory}.`);
    }
    const rootInfo=await lstat(resolvedRoot);
    if(rootInfo.isSymbolicLink()||!rootInfo.isDirectory()){
        fail(`Import-map application root must be a real directory: ${resolvedRoot}.`);
    }
    const canonicalRoot=await realpath(resolvedRoot);
    if(!samePath(resolvedRoot,canonicalRoot)){
        fail(`Import-map application root must be one physical directory: ${resolvedRoot}.`);
    }
    const relative=path.relative(resolvedRoot,resolvedDirectory);
    let current=resolvedRoot;
    for(const part of relative.split(path.sep).filter(Boolean)){
        const child=path.join(current,part);
        if(create){
            try{await mkdir(child);}
            catch(error){if(error?.code!=='EEXIST')throw error;}
        }
        const info=await lstat(child);
        if(info.isSymbolicLink()||!info.isDirectory()){
            fail(`Import-map directory must be a real directory: ${child}.`);
        }
        const canonical=await realpath(child);
        if(!pathInside(canonicalRoot,canonical)){
            fail(`Import-map directory resolves outside its application root: ${child}.`);
        }
        current=child;
    }
    const result={root:resolvedRoot,canonicalRoot,directory:resolvedDirectory};
    if(cacheKey)cache.set(cacheKey,result);
    return result;
}

async function readPhysicalTextFile(root,filePath,label,{directoryCache}={}){
    const directory=await physicalDirectory(root,path.dirname(filePath),{cache:directoryCache});
    const info=await lstat(filePath);
    if(info.isSymbolicLink()||!info.isFile()){
        fail(`${label} must be a real file: ${filePath}.`);
    }
    const canonicalFile=await realpath(filePath);
    if(!pathInside(directory.canonicalRoot,canonicalFile)){
        fail(`${label} must stay inside its application root: ${filePath}.`);
    }
    return readFileFromDisk(filePath,'utf8');
}

async function assertPhysicalTextDestination(root,filePath,label,{createParent=false,directoryCache}={}){
    const directory=await physicalDirectory(root,path.dirname(filePath),{create:createParent,cache:directoryCache});
    let exists=false;
    try{
        const info=await lstat(filePath);
        if(info.isSymbolicLink()||!info.isFile()){
            fail(`${label} destination must be a real file when present.`);
        }
        const canonicalFile=await realpath(filePath);
        if(!pathInside(directory.canonicalRoot,canonicalFile)){
            fail(`${label} destination must stay inside its application root.`);
        }
        exists=true;
    }catch(error){
        if(error?.code!=='ENOENT')throw error;
    }
    return exists;
}

async function writeGeneratedFiles({root,files,signal,onEvent,directoryCache=new Map()}){
    const existingFlags=new Array(files.length);
    for(const [index,file] of files.entries()){
        throwIfAborted(signal);
        existingFlags[index]=await assertPhysicalTextDestination(
            root,
            file.filePath,
            file.label,
            {createParent:file.createParent===true,directoryCache}
        );
    }
    const paths=[];
    let eventError=null;
    for(const [index,file] of files.entries()){
        throwIfAborted(signal);
        let unchanged=false;
        if(existingFlags[index]){
            if(file.existingContent!==undefined){
                unchanged=file.existingContent===file.content;
            }else{
                try{
                    unchanged=(await readFileFromDisk(file.filePath,'utf8'))===file.content;
                }catch(error){
                    if(error?.code!=='ENOENT')throw error;
                }
            }
        }
        if(!unchanged){
            await writeFile(file.filePath,file.content,'utf8');
        }
        paths.push(file.filePath);
        const currentEventError=await emit(onEvent,{
            type:'import-map.write.progress',
            paths:[...paths]
        });
        eventError??=currentEventError;
    }
    return eventError;
}

async function resolvedAppRoot(workspaceRoot,appId,appRoot){
    if(appRoot===undefined&&(!is.string(appId)||appId.trim()==='')){
        throw new TypeError('Import-map app id must be a nonempty string.');
    }
    let selected=appRoot;
    if(selected===undefined){
        let config={appsRoot:'apps'};
        try{config=JSON.parse(await readFileFromDisk(path.join(workspaceRoot,'arcane-packager.json'),'utf8'));}
        catch(error){if(error?.code!=='ENOENT')throw error;}
        selected=resolveAppRoot(workspaceRoot,config,appId);
    }
    const resolved=path.resolve(selected);
    if(!pathInside(workspaceRoot,resolved))fail('Import-map application root must stay inside the workspace.');
    return resolved;
}

export async function createApplicationTestImportMapContext({
    applicationRoot,
    boundary='source',
    imports={},
    scopes,
    signal
}={}){
    if(!is.string(applicationRoot)||applicationRoot.trim()===''){
        throw new TypeError('applicationRoot must be a nonempty string.');
    }
    if(!['source','dist','test'].includes(boundary)){
        throw new TypeError('boundary must be source, dist, or test.');
    }
    if(imports===null||!is.object(imports)||is.array(imports)){
        throw new TypeError('imports must be a plain object.');
    }
    if (scopes !== undefined && (scopes === null || !is.object(scopes) || is.array(scopes))) {
        throw new TypeError('scopes must be an object.');
    }
    throwIfAborted(signal);
    const requestedApplicationRoot=path.resolve(applicationRoot);
    const applicationInfo=await lstat(requestedApplicationRoot);
    const canonicalApplicationRoot=await realpath(requestedApplicationRoot);
    if(applicationInfo.isSymbolicLink()||!applicationInfo.isDirectory()
        ||!samePath(requestedApplicationRoot,canonicalApplicationRoot)){
        fail('Application test import-map root must be one physical application directory.');
    }
    const requestedBase=boundary==='source'
        ?canonicalApplicationRoot
        :path.join(canonicalApplicationRoot,boundary);
    const baseInfo=await lstat(requestedBase);
    const canonicalBase=await realpath(requestedBase);
    if(baseInfo.isSymbolicLink()||!baseInfo.isDirectory()
        ||!samePath(requestedBase,canonicalBase)
        ||!pathInside(canonicalApplicationRoot,canonicalBase)){
        fail(`Application ${boundary} import-map base must be one physical app-owned directory.`);
    }
    async function selectImports(entries) {
        const selected = {};
        for (const [specifier, target] of Object.entries(entries)) {
            throwIfAborted(signal);
            if (!is.string(specifier) || specifier === '' || !is.string(target)
                || !target.startsWith('./')) {
                fail(`Application test import-map entry is invalid: ${String(specifier)}.`);
            }
            const relative = safeRelativePath(
                decodeURIComponent(target.slice(2).split(/[?#]/u)[0]),
                `application test import-map target for ${specifier}`
            );
            if (boundary === 'source' && /^(?:dist|test)\//u.test(relative)) {
                fail(`Source import-map target selects another application boundary: ${specifier}.`);
            }
            const candidate = path.resolve(canonicalBase, ...relative.split('/'));
            const targetInfo = await lstat(candidate);
            const canonicalTarget = await realpath(candidate);
            if (targetInfo.isSymbolicLink() || !targetInfo.isFile()
                || !samePath(candidate, canonicalTarget) || !pathInside(canonicalBase, canonicalTarget)) {
                fail(`Application test import-map target leaves its physical ${boundary} directory: ${specifier}.`);
            }
            selected[specifier] = target;
        }
        return selected;
    }
    const result = {
        protocol:'arcane-test-import-map/1',
        boundary,
        baseURL:pathToFileURL(`${canonicalBase}${path.sep}`).href,
        imports:await selectImports(imports)
    };
    if (scopes !== undefined) {
        result.scopes = {};
        for (const [scope, entries] of Object.entries(scopes)) {
            if (scope === '' || entries === null || !is.object(entries) || is.array(entries)) {
                fail(`Application test import-map scope is invalid: ${scope}.`);
            }
            result.scopes[scope] = await selectImports(entries);
        }
    }
    return result;
}

export async function readApplicationTestImportMapContext({
    workspaceRoot,
    applicationRoot,
    signal
}={}){
    if(!is.string(workspaceRoot)||workspaceRoot.trim()===''){
        throw new TypeError('workspaceRoot must be a nonempty string.');
    }
    if(!is.string(applicationRoot)||applicationRoot.trim()===''){
        throw new TypeError('applicationRoot must be a nonempty string.');
    }
    throwIfAborted(signal);
    const resolvedWorkspaceRoot=path.resolve(workspaceRoot);
    const resolvedApplicationRoot=path.resolve(applicationRoot);
    await physicalDirectory(resolvedWorkspaceRoot,resolvedApplicationRoot);
    const artifactPath=path.join(
        resolvedApplicationRoot,
        ...IMPORT_MAP_RELATIVE_PATH.split('/')
    );
    let source;
    try{
        source=await readPhysicalTextFile(
            resolvedApplicationRoot,
            artifactPath,
            'Application test import-map artifact'
        );
    }catch(error){
        if(error?.code==='ENOENT')return null;
        throw error;
    }
    throwIfAborted(signal);
    let document;
    try{document=JSON.parse(source);}
    catch(error){
        fail(`Application test import-map artifact is not valid JSON: ${error.message}`);
    }
    if(document===null||!is.object(document)||is.array(document)
        ||document.imports===null||!is.object(document.imports)
        ||is.array(document.imports)){
        fail('Application test import-map artifact must contain an imports object.');
    }
    const installed=await readInstalledSdkLayout(resolvedWorkspaceRoot);
    function installedApplicationTestUrl(value) {
        return installed && is.string(value) && value.startsWith('./')
            ? `./${installedRuntimeTarget(value.slice(2), installed)}` : value;
    }
    const imports=Object.fromEntries(Object.entries(document.imports).map(
        function installedApplicationTestTarget([specifier,target]){
            return [specifier,installedApplicationTestUrl(target)];
        }
    ));
    return createApplicationTestImportMapContext({
        applicationRoot:resolvedWorkspaceRoot,
        boundary:'source',
        imports,
        scopes:translateImportMapScopes(document.scopes, installedApplicationTestUrl),
        signal
    });
}

function documentImportMapStructure(html) {
    const structure = scanHtmlStructure(html);
    const managed = [];
    const executableTypes = new Set(
        [
            '', 'module', 'application/ecmascript', 'application/javascript',
            'application/x-ecmascript', 'application/x-javascript',
            'text/ecmascript', 'text/javascript', 'text/javascript1.0',
            'text/javascript1.1', 'text/javascript1.2', 'text/javascript1.3',
            'text/javascript1.4', 'text/javascript1.5', 'text/jscript',
            'text/livescript', 'text/x-ecmascript', 'text/x-javascript'
        ]
    );
    let firstLoad = firstModulePosition(html, structure);
    let base = null;
    for (const element of structure.bases) {
        const attributes = parseTagAttributes(element.open);
        if (!attributes.has('href')) continue;
        base = {
            ...element,
            href:structuralAttribute(attributes, 'href', 'base')
        };
        break;
    }
    for (const script of structure.scripts) {
        const attributes = parseTagAttributes(script.open);
        const type = scriptType(attributes);
        if (type === 'importmap' && attributes.has(MANAGED_IMPORT_MAP_ATTRIBUTE)) {
            if (!script.closed) fail('Document contains an unterminated SDK import-map script.');
            managed.push(script);
        }
        if (executableTypes.has(type) && (firstLoad < 0 || script.start < firstLoad)) {
            firstLoad = script.start;
        }
    }
    if (base && firstLoad >= 0 && base.end > firstLoad) {
        fail('Document base must precede executable scripts and modulepreloads.');
    }
    return {
        structure,
        managed,
        firstLoad,
        base
    };
}

function documentRelativeUrl(target, base) {
    if (target.protocol !== base.protocol || target.host !== base.host) return target.href;
    const directory = new URL('.', base);
    const baseSegments = directory.pathname.split('/');
    baseSegments.pop();
    const targetSegments = target.pathname.split('/');
    let shared = 0;
    while (shared < baseSegments.length && shared < targetSegments.length - 1
        && baseSegments[shared] === targetSegments[shared]) {
        shared += 1;
    }
    // URL paths retain empty segments; filesystem relative() would collapse them.
    const relative = [
        ...new Array(baseSegments.length - shared).fill('..'),
        ...targetSegments.slice(shared)
    ].join('/');
    const pathname = relative.startsWith('./') || relative.startsWith('../')
        ? relative : `./${relative}`;
    return `${pathname}${target.search}${target.hash}`;
}

function documentImportMap(importMap, context, baseHref, relative) {
    const documentUrl = new URL(encodedUrlPath(relative), context.deployment);
    // Match URL parser normalization only for resolving the base; preserve authored HTML.
    const baseAddress = (baseHref ?? '').replace(/[\t\r\n]/gu, '').replace(
        /^[\u0000-\u0020]+|[\u0000-\u0020]+$/gu,
        ''
    );
    if (!context.explicitDeployment && /^(?:[\\/]|[A-Za-z][A-Za-z0-9+.-]*:)/u.test(baseAddress)) {
        throw new TypeError('An absolute or root-relative document base requires deploymentUrl.');
    }
    if (!context.explicitDeployment) {
        let depth = relative.split('/').length - 1;
        const basePath = baseAddress.split(/[?#]/u)[0].replaceAll('\\', '/');
        for (const part of basePath.split('/')) {
            const segment = part.replace(/%2e/giu, '.');
            if (segment === '..') {
                if (depth === 0) {
                    throw new TypeError('A document base traversing above documentRoot requires deploymentUrl.');
                }
                depth -= 1;
            } else if (segment !== '.') {
                depth += 1;
            }
        }
    }
    const base = baseHref === undefined ? documentUrl : new URL(baseHref, documentUrl);
    function rebaseUrl(value) {
        if (value.startsWith('./arcane/')) {
            return documentRelativeUrl(new URL(value.substring('./arcane/'.length), context.runtime), base);
        }
        if (value.startsWith('./node_modules/')) {
            return documentRelativeUrl(new URL(value, context.deployment), base);
        }
        return value;
    }
    const rebased = {};
    for (const [specifier, target] of Object.entries(importMap.imports)) {
        rebased[rebaseUrl(specifier)] = rebaseUrl(target);
    }
    const result = {imports:rebased};
    if (importMap.scopes !== undefined) {
        result.scopes = translateImportMapScopes(importMap.scopes, rebaseUrl);
    }
    return result;
}

function renderDocumentImportMap(html, importMap, state) {
    const {structure, managed, firstLoad, base} = state;
    const newline = html.includes('\r\n') ? '\r\n' : '\n';
    const json = JSON.stringify(importMap, null, 2).replaceAll('<', '\\u003c');
    const block = `<script type="importmap" ${MANAGED_IMPORT_MAP_ATTRIBUTE}>${newline}${json}${newline}</script>`;
    const firstManaged = managed[0];
    const replaceInPlace = firstManaged
        && (!base || firstManaged.start >= base.end)
        && (firstLoad < 0 || firstManaged.start < firstLoad);
    const edits = managed.map(
        function replaceSdkMap(script, index) {
            return {
                start:script.start,
                end:script.end,
                value:replaceInPlace && index === 0 ? block : ''
            };
        }
    );
    if (!replaceInPlace) {
        const candidate = firstLoad >= 0 ? firstLoad
            : structure.headClose >= 0 ? structure.headClose
                : structure.bodyClose >= 0 ? structure.bodyClose : html.length;
        const insertion = Math.max(candidate, base?.end ?? 0);
        edits.push(
            {
                start:insertion,
                end:insertion,
                value:block
            }
        );
    }
    // Exact script ranges are SDK-owned; surrounding whitespace and author maps are not.
    return applyReferenceEdits(html, edits);
}

/** Generate SDK maps for explicitly selected documents without imposing an app layout. */
export async function generateDocumentImportMaps({
    documentRoot,
    runtimeRoot,
    documents,
    version = SDK_VERSION,
    deploymentUrl,
    signal,
    onEvent
} = {}) {
    if (!is.string(documentRoot) || !documentRoot.trim()) {
        throw new TypeError('generateDocumentImportMaps documentRoot must be a nonempty string.');
    }
    if (!is.array(documents) || documents.length === 0) {
        throw new TypeError('generateDocumentImportMaps documents must be a nonempty array of relative paths.');
    }
    throwIfAborted(signal);
    const root = path.resolve(documentRoot);
    const runtime = path.resolve(runtimeRoot ?? path.join(root, 'arcane'));
    const selected = [...new Set(documents.map(
        function documentPath(value) {
            return safeRelativePath(value, 'document path');
        }
    ))];
    const deployment = deploymentUrl === undefined
        ? pathToFileURL(`${root}${path.sep}`) : new URL(deploymentUrl);
    if (!deployment.pathname.endsWith('/')) {
        throw new TypeError('deploymentUrl must name a directory URL ending in /.');
    }
    const relativeRuntime = path.relative(root, runtime).split(path.sep).join('/');
    if (path.isAbsolute(path.relative(root, runtime))) {
        throw new TypeError('documentRoot and runtimeRoot must share a filesystem volume.');
    }
    const context = {
        deployment,
        runtime:new URL(relativeRuntime ? `${encodedUrlPath(relativeRuntime)}/` : './', deployment),
        explicitDeployment:deploymentUrl !== undefined
    };
    const documentPaths = selected.map(
        function resolveDocumentPath(relative) {
            return path.join(root, ...relative.split('/'));
        }
    );
    let eventError = await emit(
        onEvent,
        {
            type:'import-map.documents.started',
            documentRoot:root,
            runtimeRoot:runtime,
            documentPaths
        }
    );
    const documentStates = new Array(selected.length);
    const pending = selected.entries();
    async function readDocuments() {
        for (const [index, relative] of pending) {
            throwIfAborted(signal);
            const html = await readFileFromDisk(documentPaths[index], 'utf8');
            throwIfAborted(signal);
            documentStates[index] = {
                path:relative,
                filePath:documentPaths[index],
                html,
                state:documentImportMapStructure(html)
            };
        }
    }
    const readers = Array.from(
        {length:Math.min(4, selected.length)},
        readDocuments
    );
    const outcomes = await Promise.allSettled(
        [
            listRuntimeFiles(
                {
                    runtimeRoot:runtime,
                    signal
                }
            ),
            ...readers
        ]
    );
    throwIfAborted(signal);
    const errors = outcomes.filter(
        function failedRead(outcome) {
            return outcome.status === 'rejected';
        }
    ).map(
        function readError(outcome) {
            return outcome.reason;
        }
    );
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) throw new AggregateError(errors, 'Document import-map preparation failed.');
    const built = await buildImportMap(
        {
            files:outcomes[0].value,
            signal,
            version,
            encodePaths:true
        }
    );
    const rendered = documentStates.map(
        function renderSelectedDocument(document) {
            throwIfAborted(signal);
            const importMap = documentImportMap(built, context, document.state.base?.href, document.path);
            const result = {
                path:document.path,
                filePath:document.filePath,
                imports:importMap.imports,
                html:renderDocumentImportMap(document.html, importMap, document.state)
            };
            if (importMap.scopes !== undefined) result.scopes = importMap.scopes;
            return result;
        }
    );
    const paths = [];
    for (const [index, document] of rendered.entries()) {
        throwIfAborted(signal);
        if (document.html !== documentStates[index].html) {
            await writeFile(document.filePath, document.html, 'utf8');
        }
        paths.push(document.filePath);
        const deliveryError = await emit(
            onEvent,
            {
                type:'import-map.write.progress',
                paths:[...paths]
            }
        );
        eventError ??= deliveryError;
    }
    const result = {
        documentRoot:root,
        runtimeRoot:runtime,
        documentPaths,
        documentCount:documentPaths.length,
        documents:rendered.map(
            function documentResult(document) {
                const result = {
                    path:document.path,
                    filePath:document.filePath,
                    imports:document.imports
                };
                if (document.scopes !== undefined) result.scopes = document.scopes;
                return result;
            }
        ),
        committed:true
    };
    const completedError = await emit(
        onEvent,
        {
            type:'import-map.documents.completed',
            ...result
        }
    );
    eventError ??= completedError;
    if (eventError) {
        result.eventDelivery = {
            status:'degraded',
            errorCode:'ARCANE_EVENT_DELIVERY_FAILED',
            message:String(eventError?.message ?? eventError)
        };
    }
    return result;
}

async function generateImportMapUnlocked({
    workspaceRoot,
    appId,
    appRoot,
    entry='index.html',
    documents,
    signal,
    onEvent
}={}){
    if(!is.string(workspaceRoot)||workspaceRoot.trim()===''){
        throw new TypeError('generateImportMap workspaceRoot must be a nonempty string.');
    }
    throwIfAborted(signal);
    const resolvedWorkspace=path.resolve(workspaceRoot);
    const resolvedApp=await resolvedAppRoot(resolvedWorkspace,appId,appRoot);
    await physicalDirectory(resolvedWorkspace,resolvedApp);
    const safeEntry=safeRelativePath(entry,'application entry');
    const safeDocuments=normalizedDocumentPaths(safeEntry,documents);
    const documentPaths=safeDocuments.map(relative=>{
        const documentPath=path.resolve(resolvedApp,...relative.split('/'));
        if(!pathInside(resolvedApp,documentPath)){
            fail(`Import-map application document escapes its app root: ${relative}.`);
        }
        return documentPath;
    });
    const entryPath=documentPaths[0];
    const artifactPath=path.join(resolvedApp,...IMPORT_MAP_RELATIVE_PATH.split('/'));
    let eventError=await emit(onEvent,{
        type:'import-map.started',
        appId,
        artifactPath,
        entryPath,
        documentPaths
    });

    const directoryCache=new Map();
    const documentStates=new Array(documentPaths.length);
    const pendingIndexes=documentPaths.keys();
    async function readAndValidateDocument(){
        for(const index of pendingIndexes){
            throwIfAborted(signal);
            const documentPath=documentPaths[index];
            const label=index===0
                ?'Import-map application entry'
                :`Import-map application document ${safeDocuments[index]}`;
            const html=await readPhysicalTextFile(resolvedApp,documentPath,label,{directoryCache});
            throwIfAborted(signal);
            const baseHref=appBaseHref(resolvedWorkspace,resolvedApp,safeDocuments[index]);
            documentStates[index]={filePath:documentPath,html,label,baseHref};
        }
    }
    await Promise.all(Array.from({length:Math.min(16,documentPaths.length)},readAndValidateDocument));
    throwIfAborted(signal);
    for(const item of documentStates){
        // Reject malformed application structure in deterministic document order before runtime scan.
        item.prepared=prepareManagedHtml(item.html,item.baseHref);
    }
    const {built,json,version}=await managedImportMapBuild(resolvedWorkspace,resolvedApp,signal);
    const renderedDocuments=documentStates.map(item=>({
        ...item,
        content:rewriteAssetReferences(finalizeManagedHtml(item.prepared,json),{
            filePath:item.filePath,
            version
        })
    }));

    throwIfAborted(signal);
    const writeEventError=await writeGeneratedFiles({
        root:resolvedApp,
        files:[
            {
                filePath:artifactPath,
                content:json,
                label:'Import-map artifact',
                createParent:true
            },
            ...renderedDocuments.map(item=>({
                filePath:item.filePath,
                content:item.content,
                existingContent:item.html,
                label:item.label
            }))
        ],
        signal,
        onEvent,
        directoryCache
    });
    eventError??=writeEventError;
    const result={
        appId,
        artifactPath,
        artifactRelativePath:path.relative(resolvedWorkspace,artifactPath).split(path.sep).join('/'),
        entryPath,
        documentPaths,
        documentCount:documentPaths.length,
        imports:built.imports,
        excludedModules:built.excludedModules,
        committed:true
    };
    if (built.scopes !== undefined) result.scopes = built.scopes;
    const completedEventError=await emit(onEvent,{
        type:'import-map.completed',
        appId,
        artifactPath,
        entryPath,
        documentPaths,
        committed:true
    });
    eventError??=completedEventError;
    if(eventError){
        return {
            ...result,
            eventDelivery:{
                status:'degraded',
                errorCode:'ARCANE_EVENT_DELIVERY_FAILED',
                message:String(eventError?.message??eventError)
            }
        };
    }
    return result;
}

export async function generateImportMap(options={}){
    const {workspaceRoot}=options??{};
    if(!is.string(workspaceRoot)||workspaceRoot.trim()===''){
        throw new TypeError('generateImportMap workspaceRoot must be a nonempty string.');
    }
    return generateImportMapUnlocked(options);
}

import Is from 'strong-type';
const is=new Is(false);

const REQUEST_ID_PATTERN=/^[a-zA-Z0-9-]+$/;
const RETRYABLE_STATUS_CODES=new Set([408,425,429,500,502,503,504]);
const NON_RETRYABLE_RATE_CODES=new Set(['daily_quota_exceeded','monthly_quota_exceeded']);
const RESPONSE_CONTRACT={
    accepted:202,
    delivery_uncertain:207,
    partially_accepted:207,
};

export class MailTransportError extends Error {
    constructor(message,{cause,code='MAIL_TRANSPORT_ERROR',details=null,retryable=false,
        retryAfterMs=0,statusCode=0,uncertain=false}={}){
        super(message,{cause});
        this.name='MailTransportError';
        this.code=code;
        this.details=details;
        this.retryable=Boolean(retryable);
        this.retryAfterMs=is.safeInteger(retryAfterMs)&&retryAfterMs>0
            ? retryAfterMs
            : 0;
        this.statusCode=is.safeInteger(statusCode)?statusCode:0;
        this.uncertain=Boolean(uncertain);
    }
}

export function normalizeMailEndpoint(endpoint,base=globalThis.location?.href){
    if(!is.string(endpoint)||!endpoint.trim()){
        throw new Error('Mail endpoint is required');
    }
    let url;
    try{
        url=new URL(endpoint,base);
    }catch{
        throw new Error('Mail endpoint is invalid');
    }
    if(url.protocol!=='https:'&&url.protocol!=='http:'){
        throw new Error('Mail endpoint must use HTTP or HTTPS');
    }
    return url.href;
}

export function serializeMailReport(report){
    if(!report||!is.object(report)||is.array(report)){
        throw new Error('Mail report must be a JSON object');
    }
    try{
        const serialized=JSON.stringify(report);
        if(!serialized){
            throw new Error();
        }
        return serialized;
    }catch{
        throw new Error('Mail report must be JSON serializable');
    }
}

function validateSerializedReport(serializedReport){
    if(!is.string(serializedReport)||!serializedReport){
        throw new Error('Serialized mail report is required');
    }
    let parsed;
    try{
        parsed=JSON.parse(serializedReport);
    }catch{
        throw new Error('Serialized mail report must contain valid JSON');
    }
    if(!parsed||!is.object(parsed)||is.array(parsed)){
        throw new Error('Serialized mail report must contain a JSON object');
    }
    return serializedReport;
}

function parseJsonObject(value){
    try{
        const parsed=JSON.parse(value);
        return parsed&&is.object(parsed)&&!is.array(parsed)?parsed:null;
    }catch{
        return null;
    }
}

function parseRetryAfter(value,now=Date.now()){
    if(!is.string(value)||!value.trim()){
        return 0;
    }
    const trimmed=value.trim();
    if(/^\d+(?:\.\d+)?$/u.test(trimmed)){
        return Math.max(0,Math.ceil(Number(trimmed)*1000));
    }
    const timestamp=Date.parse(trimmed);
    return is.finite(timestamp)
        ? Math.max(0,timestamp-now)
        : 0;
}

function invalidSuccessResponse(response,responseText){
    return new MailTransportError('Mail server returned an invalid success response',{
        code:'MAIL_INVALID_RESPONSE',statusCode:response.status,uncertain:true,
        details:parseJsonObject(responseText)??responseText
    });
}

function parseDeliveryResponse(response,responseText){
    const body=parseJsonObject(responseText);
    if(!body
        || !is.string(body.requestId)||!REQUEST_ID_PATTERN.test(body.requestId)
        || !Object.hasOwn(RESPONSE_CONTRACT,body.status)
        || RESPONSE_CONTRACT[body.status]!==response.status) {
        throw invalidSuccessResponse(response,responseText);
    }
    for(const field of ['accepted','rejected']){
        if(body[field]!==undefined
            && (!is.safeInteger(body[field])||body[field]<0)) {
            throw invalidSuccessResponse(response,responseText);
        }
    }
    if(body.providerId!==undefined
        && (!is.string(body.providerId)||!body.providerId)){
        throw invalidSuccessResponse(response,responseText);
    }

    return {
        ...body,
        requestId:body.requestId,
        sent:body.status==='accepted',
        partial:body.status==='partially_accepted',
        uncertain:body.status==='delivery_uncertain',
        status:body.status,
        statusCode:response.status,
        ...(body.providerId?{providerId:body.providerId}:{}),
        retryAfterMs:is.safeInteger(body.retryAfterMs)&&body.retryAfterMs>0
            ? body.retryAfterMs
            : parseRetryAfter(response.headers?.get?.('retry-after')),
    };
}

function parseRejection(response,responseText){
    const body=parseJsonObject(responseText);
    const source=body?.error&&is.object(body.error)&&!is.array(body.error)
        ? body.error
        : body;
    const rawCode=is.string(source?.code)&&source.code
        ? source.code
        : (is.string(source?.name)&&source.name&&source.name!=='Error'?source.name:null);
    const code=rawCode||`MAIL_HTTP_${String(response.status)}`;
    let retryable=is.boolean(source?.retryable)
        ? source.retryable
        : RETRYABLE_STATUS_CODES.has(response.status);
    if(code==='invalid_idempotent_request'||NON_RETRYABLE_RATE_CODES.has(code)){
        retryable=false;
    }else if(code==='concurrent_idempotent_requests'){
        retryable=true;
    }
    const uncertain=is.boolean(source?.uncertain)?source.uncertain:false;
    const bodyRetryAfter=is.safeInteger(source?.retryAfterMs)&&source.retryAfterMs>0
        ? source.retryAfterMs
        : 0;
    return new MailTransportError(`Mail server rejected the request (${response.status})`,{
        code,
        details:body??responseText,
        retryable,
        retryAfterMs:bodyRetryAfter||parseRetryAfter(response.headers?.get?.('retry-after')),
        statusCode:response.status,
        uncertain,
    });
}

async function readResponseText(response){
    if(!response.body||!is.function(response.body.getReader)){
        if(!is.function(response.text)){
            throw new MailTransportError('Mail server returned an unreadable response',{
                code:'MAIL_UNREADABLE_RESPONSE',statusCode:response.status,uncertain:true,
            });
        }
        return response.text();
    }

    const reader=response.body.getReader();
    const decoder=new TextDecoder();
    let text='';
    try{
        while(true){
            const { done,value }=await reader.read();
            if(done) break;
            if(!(value instanceof Uint8Array)){
                throw new MailTransportError('Mail server returned an unreadable response',{
                    code:'MAIL_UNREADABLE_RESPONSE',statusCode:response.status,uncertain:true,
                });
            }
            text+=decoder.decode(value,{stream:true});
        }
        text+=decoder.decode();
        return text;
    }finally{
        reader.releaseLock();
    }
}

function requestBodyFrom({report,serializedReport}){
    if(serializedReport===undefined){
        return serializeMailReport(report);
    }
    const validated=validateSerializedReport(serializedReport);
    if(report!==undefined&&serializeMailReport(report)!==validated){
        throw new Error('Mail report does not match its stored serialized request body');
    }
    return validated;
}

function bytesToHex(bytes){
    let hex='';
    for(const byte of bytes){
        hex+=byte.toString(16).padStart(2,'0');
    }
    return hex;
}

function bytesToBase64Url(bytes){
    let binary='';
    for(const byte of bytes){
        binary+=String.fromCharCode(byte);
    }
    return btoa(binary).replaceAll('+','-').replaceAll('/','_').replace(/=+$/u,'');
}

async function computeMailHmacHeaders({
    endpointUrl,
    appName,
    reportKey,
    requestBody,
    hmacSecret,
    keyId,
    timestamp
}){
    const subtle=globalThis.crypto?.subtle;
    if(!subtle){
        throw new MailTransportError('Web Crypto is unavailable for HMAC mail authentication',{
            code:'MAIL_CRYPTO_UNAVAILABLE'
        });
    }
    const encoder=new TextEncoder();
    const digest=new Uint8Array(await subtle.digest('SHA-256',encoder.encode(requestBody)));
    const resolvedTimestamp=String(timestamp??Math.floor(Date.now()/1000));
    const canonical=`POST\n${endpointUrl.pathname}\n${appName}\n${resolvedTimestamp}\n${reportKey}\n${bytesToHex(digest)}`;
    const cryptoKey=await subtle.importKey(
        'raw',
        encoder.encode(hmacSecret),
        {name:'HMAC',hash:'SHA-256'},
        false,
        ['sign']
    );
    const signature=new Uint8Array(await subtle.sign('HMAC',cryptoKey,encoder.encode(canonical)));
    return {
        'X-Mail-Timestamp':resolvedTimestamp,
        'X-Mail-Signature':`hmac-sha256=${bytesToBase64Url(signature)}`,
        ...(is.string(keyId)&&keyId?{'X-Mail-Key-Id':keyId}:{})
    };
}

export async function sendMailReport({
    authToken,
    subscriptionKey,
    hmacSecret,
    keyId,
    timestamp,
    appName,
    endpoint,
    fetchImpl=globalThis.fetch,
    report,
    reportKey,
    requestTimeout=null,
    serializedReport,
    signal,
}){
    if(!is.function(fetchImpl)){
        throw new MailTransportError('Mail transport is unavailable',{code:'MAIL_UNAVAILABLE'});
    }
    const resolvedEndpoint=normalizeMailEndpoint(endpoint);
    if(!is.string(appName)||!appName){
        throw new Error('Mail application name is required');
    }
    if(!is.string(reportKey)||!reportKey){
        throw new Error('Mail report key is required');
    }
    if(requestTimeout!==null&&requestTimeout!==undefined
        &&(!is.safeInteger(requestTimeout)||requestTimeout<1)){
        throw new Error('Mail request timeout must be a positive integer');
    }
    if(subscriptionKey!==undefined&&subscriptionKey!==null&&!is.string(subscriptionKey)){
        throw new TypeError('Mail subscription key must be a string');
    }
    if(authToken!==undefined&&authToken!==null&&!is.string(authToken)){
        throw new TypeError('Mail auth token must be a string');
    }
    if(hmacSecret!==undefined&&hmacSecret!==null&&!is.string(hmacSecret)){
        throw new TypeError('Mail HMAC secret must be a string');
    }
    if(signal!==undefined&&!(signal instanceof AbortSignal)){
        throw new TypeError('Mail signal must be an AbortSignal');
    }
    const requestBody=requestBodyFrom({report,serializedReport});
    const bearerCredential=subscriptionKey||authToken||'';

    const headers={
        'Content-Type':'application/json',
        'Idempotency-Key':reportKey,
        'X-Mail-App':appName,
    };
    if(bearerCredential)headers.Authorization=`Bearer ${bearerCredential}`;
    if(hmacSecret){
        const hmacHeaders=await computeMailHmacHeaders({
            endpointUrl:new URL(resolvedEndpoint),
            appName,
            reportKey,
            requestBody,
            hmacSecret,
            keyId,
            timestamp
        });
        Object.assign(headers,hmacHeaders);
    }

    if(signal?.aborted){
        throw new MailTransportError('Mail request was cancelled',{
            cause:signal.reason,
            code:'MAIL_CANCELLED',
            retryable:true,
            uncertain:false,
        });
    }
    const controller=new AbortController();
    let timedOut=false;
    const forwardAbort=function forwardMailAbort(){
        controller.abort(signal.reason??new Error('Mail request was cancelled'));
    };
    signal?.addEventListener('abort',forwardAbort,{once:true});
    if(signal?.aborted){
        forwardAbort();
    }
    const timeout=requestTimeout==null
        ?null
        :setTimeout(
            function abortTimedOutMail(){
                timedOut=true;
                controller.abort(new Error('Mail request timed out'));
            },
            requestTimeout
        );

    try{
        let response;
        try{
            response=await fetchImpl(
                resolvedEndpoint,
                {
                    method:'POST',
                    headers,
                    body:requestBody,
                    credentials:'same-origin',
                    redirect:'error',
                    referrerPolicy:'no-referrer',
                    signal:controller.signal,
                }
            );
        }catch(error){
            const cancelled=signal?.aborted&&!timedOut;
            throw new MailTransportError(
                cancelled?'Mail request was cancelled':timedOut?'Mail request timed out':'Mail server could not be reached',
                {
                    cause:error,
                    code:cancelled?'MAIL_CANCELLED':timedOut?'MAIL_TIMEOUT':'MAIL_NETWORK_ERROR',
                    retryable:true,
                    uncertain:true,
                }
            );
        }

        const responseText=await readResponseText(response);
        if(!response.ok){
            throw parseRejection(response,responseText);
        }
        return parseDeliveryResponse(response,responseText);
    }finally{
        if(timeout!==null) clearTimeout(timeout);
        signal?.removeEventListener('abort',forwardAbort);
    }
}

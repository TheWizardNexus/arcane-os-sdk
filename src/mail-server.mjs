import Is from 'strong-type';
import {createHash,createHmac,randomUUID,timingSafeEqual} from 'node:crypto';
import {inspect} from 'node:util';
import {Server} from 'node-http-server';

const is = new Is(false);

export const RESEND_MAIL_SERVER_PROTOCOL='arcane-resend-mail-gateway/1';
export const RESEND_MAIL_PATH='/v1/mail';

const RESEND_EMAIL_ENDPOINT='https://api.resend.com/emails';
const REQUEST_ID_PATTERN=/^[a-zA-Z0-9-]+$/u;
const PERMANENT_RATE_CODES=new Set(['daily_quota_exceeded','monthly_quota_exceeded']);
const RETRYABLE_PROVIDER_STATUSES=new Set([408,425,429,500,502,503,504]);
const MAX_NODE_TIMER_DELAY_MS=2_147_483_647;
const CAPABILITY_TOKEN_PREFIXES=new Set(['amail-v1','twin-v1']);
const DEFAULT_RATE_LIMIT_MAX=60;
const DEFAULT_RATE_LIMIT_WINDOW_MS=60_000;
const DEFAULT_AUTH_FAILURE_LIMIT_MAX=20;
const DEFAULT_AUTH_FAILURE_LIMIT_WINDOW_MS=60_000;
const DEFAULT_RATE_LIMIT_MAX_CLIENTS=4_096;
const DEFAULT_HMAC_WINDOW_MS=300_000;
const DEFAULT_CLOCK_SKEW_SECONDS=30;
const DEFAULT_VERIFICATION_CACHE_TTL_MS=60_000;
const DEFAULT_VERIFICATION_TIMEOUT_MS=10_000;
const MAX_VERIFICATION_CACHE_ENTRIES=4_096;
const LOOPBACK_HOSTS=new Set(['127.0.0.1','::1','[::1]','localhost']);
const SENSITIVE_TEXT_PATTERNS=[
    /Bearer\s+[A-Za-z0-9._~+/=-]+/giu,
    /\b(?:amail-v1|twin-v1)\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/gu,
    /hmac-sha256=[A-Za-z0-9+/=_-]+/giu,
    /\bre_[A-Za-z0-9_-]{8,}/gu
];

class MailGatewayFault extends Error {
    constructor(code,{details=null,retryable=false,retryAfterMs=0,statusCode=400,uncertain=false}={}){
        super(code);
        this.name='MailGatewayFault';
        this.code=code;
        this.details=details;
        this.retryable=Boolean(retryable);
        this.retryAfterMs=retryDelayOrZero(retryAfterMs);
        this.statusCode=statusCode;
        this.uncertain=Boolean(uncertain);
    }
}

function configurationError(message){
    const error=new Error(message);
    error.code='ARCANE_MAIL_CONFIG_INVALID';
    return error;
}

function completeErrorDetails(error){
    if(!error||!is.object(error)){
        return {message:String(error??''),name:'Error'};
    }
    return {
        ...error,
        ...(is.string(error.code)?{code:error.code}:{}),
        message:is.string(error.message)?error.message:String(error),
        name:is.string(error.name)?error.name:'Error',
        ...(is.string(error.stack)?{stack:error.stack}:{}),
        ...(error.cause===undefined?{}:{
            cause:error.cause instanceof Error?completeErrorDetails(error.cause):error.cause
        }),
        ...(error instanceof AggregateError?{errors:error.errors.map(completeErrorDetails)}:{})
    };
}

function reportMailError(message,error,protectedSecrets=[]){
    console.error(message,inspect(redactMailSecrets(error,protectedSecrets),{
        depth:null,
        maxArrayLength:null,
        maxStringLength:null
    }));
}

export function redactMailSecrets(value,protectedSecrets=[]){
    const literals=[];
    if(protectedSecrets){
        for(const candidate of protectedSecrets){
            if(is.string(candidate)&&candidate.length>=4){
                literals.push(candidate);
            }
        }
    }
    literals.sort((left,right)=>right.length-left.length);

    function scrubString(text){
        let cleaned=text;
        for(const secret of literals){
            cleaned=cleaned.split(secret).join('[redacted]');
        }
        for(const pattern of SENSITIVE_TEXT_PATTERNS){
            cleaned=cleaned.replace(pattern,'[redacted]');
        }
        return cleaned;
    }

    function scrubValue(input,seen=new WeakSet()){
        if(is.string(input)) return scrubString(input);
        if(!input||!is.object(input)) return input;
        if(seen.has(input)) return '[circular]';
        seen.add(input);
        if(is.array(input)) return input.map(item=>scrubValue(item,seen));
        const output={};
        for(const [key,entry] of Object.entries(input)){
            output[key]=scrubValue(entry,seen);
        }
        return output;
    }
    return scrubValue(value);
}

function collectConfigurationSecrets(configuration){
    const secrets=[];
    if(is.string(configuration?.apiKey)&&configuration.apiKey) secrets.push(configuration.apiKey);
    if(configuration?.domainApiKeys instanceof Map){
        for(const value of configuration.domainApiKeys.values()){
            if(is.string(value)&&value) secrets.push(value);
        }
    }
    const auth=configuration?.auth;
    if(auth){
        for(const s of auth.tokenSigningSecrets?.global??[]) secrets.push(s);
        if(auth.tokenSigningSecrets?.scoped instanceof Map){
            for(const list of auth.tokenSigningSecrets.scoped.values()){
                for(const s of list) secrets.push(s);
            }
        }
        for(const entry of auth.gatewayTokens??[]){
            if(entry?.token) secrets.push(entry.token);
        }
        if(auth.appTokens instanceof Map){
            for(const list of auth.appTokens.values()){
                for(const entry of list){
                    if(entry?.token) secrets.push(entry.token);
                }
            }
        }
        for(const entry of auth.hmacSecrets?.global??[]){
            if(entry?.secret) secrets.push(entry.secret);
        }
        if(auth.hmacSecrets?.scoped instanceof Map){
            for(const list of auth.hmacSecrets.scoped.values()){
                for(const entry of list){
                    if(entry?.secret) secrets.push(entry.secret);
                }
            }
        }
        if(is.string(auth.verificationAuthToken)&&auth.verificationAuthToken){
            secrets.push(auth.verificationAuthToken);
        }
    }
    return secrets;
}

function safeEqualStrings(left,right){
    if(!is.string(left)||!is.string(right)) return false;
    const leftBuffer=Buffer.from(left,'utf8');
    const rightBuffer=Buffer.from(right,'utf8');
    if(leftBuffer.length!==rightBuffer.length){
        timingSafeEqual(rightBuffer,rightBuffer);
        return false;
    }
    return timingSafeEqual(leftBuffer,rightBuffer);
}

function isLoopbackHost(host){
    if(!is.string(host)) return false;
    const normalized=host.trim().toLowerCase();
    return LOOPBACK_HOSTS.has(normalized);
}

function extractRecipientDomain(address){
    if(!is.string(address)) return null;
    const trimmed=address.trim();
    if(!trimmed) return null;
    const angleMatch=/<([^<>]+)>\s*$/u.exec(trimmed);
    const email=angleMatch?angleMatch[1].trim():trimmed;
    const atIndex=email.lastIndexOf('@');
    if(atIndex<=0||atIndex===email.length-1) return null;
    return email.slice(atIndex+1).toLowerCase();
}

function normalizeRecipientConstraintList(values,label,{domain=false}={}){
    if(values===undefined||values===null) return null;
    const items=is.array(values)?values:is.string(values)?values.split(','):null;
    if(!items){
        throw configurationError(`${label} must be an array or comma-separated string.`);
    }
    const result=new Set();
    for(const raw of items){
        if(!is.string(raw)||!raw.trim()||/[\u0000-\u001f\u007f]/u.test(raw)){
            throw configurationError(`${label} entries must be nonempty strings without control characters.`);
        }
        const value=domain?raw.trim().toLowerCase():raw.trim();
        result.add(value);
    }
    return result;
}

function normalizeTokenList(raw,label,{secretField='token',allowAppScope=false}={}){
    if(raw===undefined||raw===null) return [];
    const items=is.array(raw)?raw:[raw];
    const entries=[];
    for(const item of items){
        if(is.string(item)){
            if(!item||/[\u0000-\u001f\u007f]/u.test(item)){
                throw configurationError(`${label} entries must be nonempty strings without control characters.`);
            }
            entries.push({[secretField]:item});
            continue;
        }
        if(item&&is.object(item)&&!is.array(item)){
            const secretValue=item[secretField];
            if(!is.string(secretValue)||!secretValue||/[\u0000-\u001f\u007f]/u.test(secretValue)){
                throw configurationError(`${label} entries must supply a nonempty ${secretField}.`);
            }
            if(item.expiresAt!==undefined&&item.expiresAt!==null&&!is.finite(Number(item.expiresAt))){
                throw configurationError(`${label} expiresAt must be a valid timestamp.`);
            }
            entries.push({
                [secretField]:secretValue,
                ...(is.string(item.id)&&item.id?{id:item.id}:{}),
                ...(allowAppScope&&is.string(item.appId)&&item.appId?{appId:item.appId}:{}),
                ...(item.expiresAt!==undefined&&item.expiresAt!==null?{expiresAt:Number(item.expiresAt)}:{}),
                ...(item.allowedRecipients!==undefined?{
                    allowedRecipients:normalizeRecipientConstraintList(item.allowedRecipients,`${label}.allowedRecipients`)
                }:{}),
                ...(item.allowedRecipientDomains!==undefined?{
                    allowedRecipientDomains:normalizeRecipientConstraintList(item.allowedRecipientDomains,`${label}.allowedRecipientDomains`,{domain:true})
                }:{}),
                ...(item.allowedFromDomains!==undefined?{
                    allowedFromDomains:normalizeRecipientConstraintList(item.allowedFromDomains,`${label}.allowedFromDomains`,{domain:true})
                }:{})
            });
            continue;
        }
        throw configurationError(`${label} entries must be strings or descriptor objects.`);
    }
    return entries;
}

function normalizeScopedSecrets(raw,label,{secretField='secret',asObjects=false}={}){
    const global=[];
    const scoped=new Map();
    if(raw===undefined||raw===null){
        return {global,scoped};
    }
    if(is.string(raw)||is.array(raw)){
        const list=normalizeTokenList(raw,label,{secretField});
        for(const entry of list){
            global.push(asObjects?entry:entry[secretField]);
        }
        return {global,scoped};
    }
    if(is.object(raw)){
        const mapEntries=raw instanceof Map?raw.entries():Object.entries(raw);
        for(const [scopeKey,value] of mapEntries){
            if(!is.string(scopeKey)||!scopeKey.trim()){
                throw configurationError(`${label} map keys must be nonempty strings.`);
            }
            const list=normalizeTokenList(value,`${label}[${JSON.stringify(scopeKey)}]`,{secretField});
            if(list.length>0){
                scoped.set(
                    scopeKey.trim(),
                    list.map(entry=>(asObjects?entry:entry[secretField]))
                );
            }
        }
        return {global,scoped};
    }
    throw configurationError(`${label} must be a string, array, or map of secrets.`);
}

export function mintMailCapabilityToken({
    app='arcane',
    sub='',
    scope='mail:send',
    allowedRecipients,
    allowedRecipientDomains,
    allowedFromDomains,
    ttlSeconds=900,
    kid,
    signingSecret,
    nowMs=Date.now(),
    tokenPrefix='amail-v1'
}={}){
    if(!is.string(signingSecret)||!signingSecret.trim()){
        throw configurationError('A nonempty signingSecret is required to mint a mail capability token.');
    }
    if(!CAPABILITY_TOKEN_PREFIXES.has(tokenPrefix)){
        throw configurationError('tokenPrefix must be "amail-v1" or "twin-v1".');
    }
    if(!is.finite(ttlSeconds)||ttlSeconds<=0){
        throw configurationError('ttlSeconds must be a positive number.');
    }
    const iat=Math.floor(nowMs/1000);
    const payload={
        ...(is.string(app)&&app.trim()?{app:app.trim()}:{}),
        ...(is.string(sub)&&sub.trim()?{sub:sub.trim()}:{}),
        ...(scope?{scope}:{}),
        ...(is.string(kid)&&kid.trim()?{kid:kid.trim()}:{}),
        ...(allowedRecipients!==undefined?{allowedRecipients:[...allowedRecipients]}:{}),
        ...(allowedRecipientDomains!==undefined?{allowedRecipientDomains:[...allowedRecipientDomains]}:{}),
        ...(allowedFromDomains!==undefined?{allowedFromDomains:[...allowedFromDomains]}:{}),
        jti:randomUUID(),
        iat,
        exp:iat+Math.trunc(ttlSeconds)
    };
    const payloadB64=Buffer.from(JSON.stringify(payload),'utf8').toString('base64url');
    const sigB64=createHmac('sha256',signingSecret.trim())
        .update(`${tokenPrefix}.${payloadB64}`)
        .digest('base64url');
    return `${tokenPrefix}.${payloadB64}.${sigB64}`;
}

function candidateSecretsForToken(signingSecrets,kid,claimApp){
    const candidates=[];
    if(signingSecrets instanceof Map){
        if(kid&&signingSecrets.has(kid)) candidates.push(...signingSecrets.get(kid));
        if(claimApp&&signingSecrets.has(claimApp)) candidates.push(...signingSecrets.get(claimApp));
        for(const list of signingSecrets.values()){
            candidates.push(...list);
        }
        return candidates;
    }
    if(is.string(signingSecrets)) return [signingSecrets];
    if(is.array(signingSecrets)) return signingSecrets;
    if(signingSecrets&&is.object(signingSecrets)){
        if(signingSecrets.scoped instanceof Map){
            if(kid&&signingSecrets.scoped.has(kid)) candidates.push(...signingSecrets.scoped.get(kid));
            if(claimApp&&signingSecrets.scoped.has(claimApp)) candidates.push(...signingSecrets.scoped.get(claimApp));
        }
        if(is.array(signingSecrets.global)) candidates.push(...signingSecrets.global);
        if(signingSecrets.scoped instanceof Map&&!kid){
            for(const [key,list] of signingSecrets.scoped.entries()){
                if(key!==claimApp) candidates.push(...list);
            }
        }
    }
    return candidates;
}

export function verifyMailCapabilityToken(token,signingSecrets,{
    nowMs=Date.now(),
    maxTtlSeconds=null,
    clockSkewSeconds=DEFAULT_CLOCK_SKEW_SECONDS,
    expectedApp=null
}={}){
    if(!is.string(token)||!token) return null;
    const parts=token.split('.');
    if(parts.length!==3) return null;
    const [prefix,payloadB64,sigB64]=parts;
    if(!CAPABILITY_TOKEN_PREFIXES.has(prefix)||!payloadB64||!sigB64){
        return null;
    }
    let claims;
    try{
        claims=JSON.parse(Buffer.from(payloadB64,'base64url').toString('utf8'));
    }catch{
        return null;
    }
    if(!claims||!is.object(claims)||is.array(claims)){
        return null;
    }
    const kid=is.string(claims.kid)&&claims.kid?claims.kid:null;
    const claimApp=is.string(claims.app)&&claims.app?claims.app:null;
    const candidates=candidateSecretsForToken(signingSecrets,kid,claimApp);
    let verified=false;
    for(const secret of candidates){
        if(!is.string(secret)||!secret) continue;
        const expectedSig=createHmac('sha256',secret)
            .update(`${prefix}.${payloadB64}`)
            .digest('base64url');
        if(safeEqualStrings(sigB64,expectedSig)){
            verified=true;
            break;
        }
    }
    if(!verified) return null;
    const nowSeconds=nowMs/1000;
    const skew=is.finite(clockSkewSeconds)&&clockSkewSeconds>=0?clockSkewSeconds:0;
    if(!is.finite(claims.exp)||nowSeconds>=claims.exp+skew){
        return null;
    }
    if(claims.nbf!==undefined&&(!is.finite(claims.nbf)||nowSeconds+skew<claims.nbf)){
        return null;
    }
    if(claims.iat!==undefined&&(!is.finite(claims.iat)||claims.iat>nowSeconds+skew)){
        return null;
    }
    if(is.finite(maxTtlSeconds)&&maxTtlSeconds>0){
        const issuedAt=is.finite(claims.iat)?claims.iat:nowSeconds;
        if(claims.exp-issuedAt>maxTtlSeconds){
            return null;
        }
    }
    if(claims.scope!==undefined){
        const scopes=is.array(claims.scope)
            ?claims.scope
            :is.string(claims.scope)?claims.scope.split(/\s+/u):[];
        if(!scopes.includes('mail:send')&&!scopes.includes('*')){
            return null;
        }
    }
    if(is.array(claims.capabilities)&&!claims.capabilities.includes('mail:send')&&!claims.capabilities.includes('*')){
        return null;
    }
    if(is.string(expectedApp)&&expectedApp&&claimApp&&claimApp.toLowerCase()!==expectedApp.toLowerCase()){
        return null;
    }
    return claims;
}

export function signMailRequestHeaders({
    method='POST',
    path=RESEND_MAIL_PATH,
    appName,
    idempotencyKey,
    body='',
    secret,
    timestamp=Math.floor(Date.now()/1000),
    keyId
}={}){
    if(!is.string(secret)||!secret){
        throw configurationError('An HMAC secret is required to sign a mail request.');
    }
    if(!is.string(appName)||!appName){
        throw configurationError('appName is required to sign a mail request.');
    }
    if(!is.string(idempotencyKey)||!idempotencyKey){
        throw configurationError('idempotencyKey is required to sign a mail request.');
    }
    const bodyText=is.string(body)?body:JSON.stringify(body);
    const bodyDigest=createHash('sha256').update(bodyText,'utf8').digest('hex');
    const canonical=`${String(method).toUpperCase()}\n${path}\n${appName}\n${String(timestamp)}\n${idempotencyKey}\n${bodyDigest}`;
    const signature=createHmac('sha256',secret).update(canonical,'utf8').digest('base64url');
    return {
        'X-Mail-App':appName,
        'X-Mail-Timestamp':String(timestamp),
        'X-Mail-Signature':`hmac-sha256=${signature}`,
        ...(is.string(keyId)&&keyId?{'X-Mail-Key-Id':keyId}:{})
    };
}

function readRetryDelayMs(retryDelayMs=1_000){
    if(!is.safeInteger(retryDelayMs)||retryDelayMs<1){
        throw configurationError('retryableDelayMs must be a positive integer.');
    }
    return retryDelayMs;
}

function optionalTimeoutMs(value,label){
    if(value===undefined||value===null) return null;
    if(!is.safeInteger(value)||value<1||value>MAX_NODE_TIMER_DELAY_MS){
        throw configurationError(
            `${label} must be an integer from 1 through ${MAX_NODE_TIMER_DELAY_MS} `
            +'milliseconds, the Node timer range.'
        );
    }
    return value;
}

function retryDelayOrZero(value){
    return is.safeInteger(value)&&value>0?value:0;
}

function extractMailSenderDomain(from){
    if(!is.string(from)) return null;
    const trimmed=from.trim();
    if(!trimmed) return null;
    const angleMatch=/<([^<>]+)>\s*$/u.exec(trimmed);
    const address=angleMatch?angleMatch[1].trim():trimmed;
    if(!angleMatch&&/\s/u.test(address)) return null;
    const atIndex=address.lastIndexOf('@');
    if(atIndex<=0||atIndex===address.length-1) return null;
    const localPart=address.slice(0,atIndex);
    const domain=address.slice(atIndex+1).toLowerCase();
    if(!localPart||!domain||/\s/u.test(domain)) return null;
    if(!localPart.startsWith('"')&&/\s/u.test(localPart)) return null;
    return domain;
}

function resolveDomainApiKeys(rawDomainApiKeys){
    const domainApiKeys=new Map();
    if(rawDomainApiKeys===undefined||rawDomainApiKeys===null){
        return domainApiKeys;
    }
    if(!is.object(rawDomainApiKeys)||is.array(rawDomainApiKeys)){
        throw configurationError('domainApiKeys must be an object or Map.');
    }
    const entries=rawDomainApiKeys instanceof Map
        ? rawDomainApiKeys.entries()
        : Object.entries(rawDomainApiKeys);
    for(const [rawDomain,apiKey] of entries){
        if(!is.string(rawDomain)||!rawDomain||rawDomain!==rawDomain.trim()||/[\s@<>]/u.test(rawDomain)){
            throw configurationError('domainApiKeys domain keys must be nonempty domain names.');
        }
        const domain=rawDomain.toLowerCase();
        if(domainApiKeys.has(domain)){
            throw configurationError(`domainApiKeys contains duplicate domain entry for ${JSON.stringify(domain)}.`);
        }
        if(!is.string(apiKey)||!apiKey){
            throw configurationError(`domainApiKeys[${JSON.stringify(rawDomain)}] must be a nonempty string.`);
        }
        domainApiKeys.set(domain,apiKey);
    }
    return domainApiKeys;
}

function resolveProviderApiKey(configuration,effectiveFrom){
    if(configuration.domainApiKeys?.size){
        const senderDomain=extractMailSenderDomain(effectiveFrom);
        if(senderDomain!==null&&configuration.domainApiKeys.has(senderDomain)){
            return configuration.domainApiKeys.get(senderDomain);
        }
    }
    return configuration.apiKey;
}

function parseOptionalBoolean(value,fallback,label){
    if(value===undefined) return fallback;
    if(!is.boolean(value)){
        throw configurationError(`${label} must be a boolean when supplied.`);
    }
    return value;
}

function parseNonNegativeInteger(value,fallback,label,{min=0,max=MAX_NODE_TIMER_DELAY_MS}={}){
    if(value===undefined||value===null) return fallback;
    if(!is.safeInteger(value)||value<min||(max!==null&&value>max)){
        throw configurationError(`${label} must be an integer${max===null?` of at least ${min}`:` from ${min} through ${max}`}.`);
    }
    return value;
}

function resolveVerificationUrl(rawUrl){
    if(rawUrl===undefined||rawUrl===null||rawUrl==='') return null;
    if(!is.string(rawUrl)){
        throw configurationError('auth.verificationUrl must be a URL string.');
    }
    let parsed;
    try{
        parsed=new URL(rawUrl);
    }catch{
        throw configurationError('auth.verificationUrl must be a valid URL.');
    }
    if(parsed.protocol!=='https:'&&!(parsed.protocol==='http:'&&isLoopbackHost(parsed.hostname))){
        throw configurationError('auth.verificationUrl must use HTTPS (or HTTP on loopback).');
    }
    return parsed.href;
}

function resolveMailAuthConfiguration(options){
    const rawAuth=options.auth===undefined?{}:options.auth;
    if(!rawAuth||!is.object(rawAuth)||is.array(rawAuth)){
        throw configurationError('auth must be an object when supplied.');
    }
    const tokenSigningSecrets=normalizeScopedSecrets(
        rawAuth.tokenSigningSecrets??options.tokenSigningSecrets,
        'auth.tokenSigningSecrets',
        {secretField:'secret'}
    );
    const gatewayTokens=normalizeTokenList(
        rawAuth.gatewayTokens??options.gatewayTokens,
        'auth.gatewayTokens',
        {secretField:'token',allowAppScope:true}
    );
    const appTokens=normalizeScopedSecrets(
        rawAuth.appTokens??options.appTokens,
        'auth.appTokens',
        {secretField:'token',asObjects:true}
    );
    if(appTokens.global.length>0){
        throw configurationError('auth.appTokens must map application names to tokens.');
    }
    const hmacSecrets=normalizeScopedSecrets(
        rawAuth.hmacSecrets??options.hmacSecrets,
        'auth.hmacSecrets',
        {secretField:'secret',asObjects:true}
    );
    const verificationUrl=resolveVerificationUrl(rawAuth.verificationUrl??options.verificationUrl);
    const verificationAuthToken=rawAuth.verificationAuthToken??options.verificationAuthToken??null;
    if(verificationAuthToken!==null&&(!is.string(verificationAuthToken)||!verificationAuthToken)){
        throw configurationError('auth.verificationAuthToken must be a nonempty string when supplied.');
    }
    const verifySubscription=rawAuth.verifySubscription??options.verifySubscription;
    if(verifySubscription!==undefined&&!is.function(verifySubscription)){
        throw configurationError('verifySubscription must be a function when supplied.');
    }
    const hmacWindowMs=parseNonNegativeInteger(
        rawAuth.hmacWindowMs??options.hmacWindowMs,
        DEFAULT_HMAC_WINDOW_MS,
        'auth.hmacWindowMs',
        {min:1}
    );
    const maxTokenTtlSeconds=rawAuth.maxTokenTtlSeconds===undefined&&options.maxTokenTtlSeconds===undefined
        ?null
        :rawAuth.maxTokenTtlSeconds===null||options.maxTokenTtlSeconds===null
            ?null
            :parseNonNegativeInteger(
                rawAuth.maxTokenTtlSeconds??options.maxTokenTtlSeconds,
                null,
                'auth.maxTokenTtlSeconds',
                {min:1,max:null}
            );
    const clockSkewSeconds=parseNonNegativeInteger(
        rawAuth.clockSkewSeconds??options.clockSkewSeconds,
        DEFAULT_CLOCK_SKEW_SECONDS,
        'auth.clockSkewSeconds',
        {min:0,max:3_600}
    );
    const verificationCacheTtlMs=parseNonNegativeInteger(
        rawAuth.verificationCacheTtlMs??options.verificationCacheTtlMs,
        DEFAULT_VERIFICATION_CACHE_TTL_MS,
        'auth.verificationCacheTtlMs',
        {min:0}
    );
    const verificationTimeoutMs=parseNonNegativeInteger(
        rawAuth.verificationTimeoutMs??options.verificationTimeoutMs,
        DEFAULT_VERIFICATION_TIMEOUT_MS,
        'auth.verificationTimeoutMs',
        {min:1}
    );
    const allowSameIpBypass=parseOptionalBoolean(
        rawAuth.allowSameIpBypass??options.allowSameIpBypass,
        false,
        'auth.allowSameIpBypass'
    );
    const requireRecipientPolicy=parseOptionalBoolean(
        rawAuth.requireRecipientPolicy??options.requireRecipientPolicy,
        false,
        'auth.requireRecipientPolicy'
    );
    const hasTokenAuth=Boolean(
        tokenSigningSecrets.global.length
        ||tokenSigningSecrets.scoped.size
        ||gatewayTokens.length
        ||appTokens.scoped.size
        ||hmacSecrets.global.length
        ||hmacSecrets.scoped.size
        ||verificationUrl
    );
    const hasSubscriptionOnly=Boolean(verifySubscription)&&!hasTokenAuth;
    const hasAnyAuth=hasTokenAuth||Boolean(verifySubscription);
    return {
        allowSameIpBypass,
        appTokens:appTokens.scoped,
        clockSkewSeconds,
        gatewayTokens,
        hasAnyAuth,
        hasHmacAuth:Boolean(hmacSecrets.global.length||hmacSecrets.scoped.size),
        hasSubscriptionOnly,
        hasTokenAuth,
        hmacSecrets,
        hmacWindowMs,
        maxTokenTtlSeconds,
        requireRecipientPolicy,
        tokenSigningSecrets,
        verificationAuthToken,
        verificationCacheTtlMs,
        verificationTimeoutMs,
        verificationUrl,
        verifySubscription
    };
}

function resolveMailRateLimitConfiguration(options){
    const rawRateLimit=options.rateLimit===undefined?{}:options.rateLimit;
    if(!rawRateLimit||!is.object(rawRateLimit)||is.array(rawRateLimit)){
        throw configurationError('rateLimit must be an object when supplied.');
    }
    return {
        authFailureMax:parseNonNegativeInteger(
            rawRateLimit.authFailureMax??options.authFailureRateLimitMax,
            DEFAULT_AUTH_FAILURE_LIMIT_MAX,
            'rateLimit.authFailureMax',
            {min:0,max:null}
        ),
        authFailureWindowMs:parseNonNegativeInteger(
            rawRateLimit.authFailureWindowMs??options.authFailureRateLimitWindowMs,
            DEFAULT_AUTH_FAILURE_LIMIT_WINDOW_MS,
            'rateLimit.authFailureWindowMs',
            {min:1}
        ),
        max:parseNonNegativeInteger(
            rawRateLimit.max??options.rateLimitMax,
            DEFAULT_RATE_LIMIT_MAX,
            'rateLimit.max',
            {min:0,max:null}
        ),
        maxClients:parseNonNegativeInteger(
            rawRateLimit.maxClients??options.rateLimitMaxClients,
            DEFAULT_RATE_LIMIT_MAX_CLIENTS,
            'rateLimit.maxClients',
            {min:1,max:null}
        ),
        trustProxy:parseOptionalBoolean(
            rawRateLimit.trustProxy??options.rateLimitTrustProxy,
            false,
            'rateLimit.trustProxy'
        ),
        windowMs:parseNonNegativeInteger(
            rawRateLimit.windowMs??options.rateLimitWindowMs,
            DEFAULT_RATE_LIMIT_WINDOW_MS,
            'rateLimit.windowMs',
            {min:1}
        )
    };
}

function resolveMailServerConfiguration(options={}){
    if(!options||!is.object(options)||is.array(options)){
        throw configurationError('Mail server options must be an object.');
    }
    const devMode=parseOptionalBoolean(options.devMode,false,'devMode');
    if(devMode&&options.host!==undefined&&!isLoopbackHost(options.host)){
        throw configurationError('devMode is only permitted on loopback hosts (127.0.0.1, ::1, localhost).');
    }
    const recipientAllowlist=options.recipientAllowlist??[];
    const recipientDomainAllowlist=normalizeRecipientConstraintList(
        options.recipientDomainAllowlist,
        'recipientDomainAllowlist',
        {domain:true}
    )??new Set();
    const errorRecipients=options.errorRecipients??[];
    const allowedRecipients=new Set(recipientAllowlist);
    const fetchImpl=options.fetchImpl??globalThis.fetch;
    if(!is.function(fetchImpl)){
        throw configurationError('A fetch implementation is required for Resend delivery.');
    }
    if(options.onEvent!==undefined&&!is.function(options.onEvent)){
        throw configurationError('onEvent must be a function when supplied.');
    }
    if(options.onAuditEvent!==undefined&&!is.function(options.onAuditEvent)){
        throw configurationError('onAuditEvent must be a function when supplied.');
    }
    if(options.auditLogger!==undefined&&(!options.auditLogger||!is.object(options.auditLogger))){
        throw configurationError('auditLogger must be an object when supplied.');
    }
    if(options.requestIdFactory!==undefined&&!is.function(options.requestIdFactory)){
        throw configurationError('requestIdFactory must be a function when supplied.');
    }
    if(options.clock!==undefined&&!is.function(options.clock)){
        throw configurationError('clock must be a function when supplied.');
    }
    const auth=resolveMailAuthConfiguration(options);
    if(!devMode&&!auth.hasAnyAuth){
        throw configurationError(
            'Arcane Mail Gateway requires authenticated ingress (configure auth.tokenSigningSecrets, auth.gatewayTokens, auth.appTokens, auth.hmacSecrets, auth.verificationUrl, or verifySubscription), or explicitly enable devMode on a loopback host.'
        );
    }
    const rateLimit=resolveMailRateLimitConfiguration(options);
    let callerAuthentication='none';
    if(auth.hasAnyAuth){
        callerAuthentication=auth.hasSubscriptionOnly?'subscription':'authenticated';
    }else if(devMode){
        callerAuthentication='dev-mode';
    }
    return {
        allowAnyRecipient:recipientAllowlist.length===0&&recipientDomainAllowlist.size===0,
        allowedOrigins:new Set(options.allowedOrigins??[]),
        allowedRecipientDomains:recipientDomainAllowlist,
        allowedRecipients,
        apiKey:options.apiKey,
        appId:options.appId,
        auditLogger:options.auditLogger,
        auth,
        bodyTimeoutMs:optionalTimeoutMs(options.bodyTimeoutMs,'bodyTimeoutMs'),
        clock:options.clock??Date.now,
        devMode,
        domainApiKeys:resolveDomainApiKeys(options.domainApiKeys),
        errorRecipients,
        fetchImpl,
        from:options.from,
        host:options.host??'0.0.0.0',
        callerAuthentication,
        onAuditEvent:options.onAuditEvent,
        onEvent:options.onEvent,
        port:options.port??4433,
        providerTimeoutMs:optionalTimeoutMs(options.providerTimeoutMs,'providerTimeoutMs'),
        rateLimit,
        requestIdFactory:options.requestIdFactory??randomUUID,
        retryableDelayMs:readRetryDelayMs(options.retryableDelayMs),
        signal:options.signal,
        verifySubscription:auth.verifySubscription
    };
}

function createRequestId(factory){
    try{
        const candidate=factory();
        if(is.string(candidate)&&REQUEST_ID_PATTERN.test(candidate)){
            return candidate;
        }
    }catch{
        // A diagnostic identifier must never prevent an error response.
    }
    return randomUUID();
}

function readRequestHeader(request, headerName) {
    const distinctHeaders = request.headersDistinct;
    if (distinctHeaders) {
        const headerValues = distinctHeaders[headerName] ?? [];
        return headerValues.length === 1 ? headerValues[0] : undefined;
    }
    // HTTP/2 owns header normalization and does not expose headersDistinct.
    return request.headers[headerName];
}

function requireRequestHeader(request, headerName) {
    const headerValue = readRequestHeader(request, headerName);
    if (!headerValue) {
        throw new MailGatewayFault(
            'mail_invalid_headers',
            {statusCode: 400}
        );
    }
    return headerValue;
}

function createSlidingWindowRateLimiter({max,windowMs,maxClients,clock}){
    const clients=new Map();
    function consume(key){
        if(!max||max<=0){
            return {allowed:true,retryAfterMs:0};
        }
        const now=clock();
        let entry=clients.get(key);
        if(!entry||now>=entry.resetAt){
            entry={count:0,resetAt:now+windowMs};
        }else{
            clients.delete(key);
        }
        clients.set(key,entry);
        entry.count+=1;
        if(clients.size>maxClients){
            clients.delete(clients.keys().next().value);
        }
        const allowed=entry.count<=max;
        return {
            allowed,
            retryAfterMs:allowed?0:Math.max(1_000,entry.resetAt-now)
        };
    }
    function isBlocked(key){
        if(!max||max<=0) return {blocked:false,retryAfterMs:0};
        const now=clock();
        const entry=clients.get(key);
        if(!entry||now>=entry.resetAt){
            return {blocked:false,retryAfterMs:0};
        }
        const blocked=entry.count>=max;
        return {
            blocked,
            retryAfterMs:blocked?Math.max(1_000,entry.resetAt-now):0
        };
    }
    return {consume,isBlocked};
}

function resolveClientIp(request,trustProxy){
    if(trustProxy){
        const forwarded=readRequestHeader(request,'x-forwarded-for');
        if(is.string(forwarded)&&forwarded.trim()){
            const first=forwarded.split(',')[0].trim();
            if(first) return first;
        }
    }
    return request.socket?.remoteAddress||'unknown';
}

function extractHmacTimestampMs(rawTimestamp){
    if(!is.string(rawTimestamp)||!rawTimestamp.trim()) return null;
    const trimmed=rawTimestamp.trim();
    if(/^\d+$/u.test(trimmed)){
        const numeric=Number(trimmed);
        if(!is.finite(numeric)) return null;
        return trimmed.length<=11?numeric*1000:numeric;
    }
    const parsed=Date.parse(trimmed);
    return is.finite(parsed)?parsed:null;
}

function verifyHmacRequestSignature({
    method,
    path,
    appName,
    timestampHeader,
    idempotencyKey,
    signatureHeader,
    keyId,
    bodyText,
    configuration,
    nowMs
}){
    const tsMs=extractHmacTimestampMs(timestampHeader);
    if(tsMs===null||Math.abs(nowMs-tsMs)>configuration.auth.hmacWindowMs){
        return null;
    }
    const rawSig=is.string(signatureHeader)?signatureHeader.trim():'';
    const providedSig=/^hmac-sha256=(.+)$/iu.exec(rawSig)?.[1]?.trim()||rawSig;
    if(!providedSig) return null;
    const bodyDigest=createHash('sha256').update(bodyText,'utf8').digest('hex');
    const canonical=`${String(method).toUpperCase()}\n${path}\n${appName}\n${timestampHeader.trim()}\n${idempotencyKey}\n${bodyDigest}`;
    const candidateEntries=[];
    if(configuration.auth.hmacSecrets.scoped.has(appName)){
        candidateEntries.push(...configuration.auth.hmacSecrets.scoped.get(appName));
    }
    candidateEntries.push(...configuration.auth.hmacSecrets.global);
    for(const entry of candidateEntries){
        if(!entry?.secret) continue;
        if(keyId&&entry.id&&entry.id!==keyId) continue;
        if(entry.expiresAt!==undefined&&nowMs>=entry.expiresAt) continue;
        const expectedB64=createHmac('sha256',entry.secret).update(canonical,'utf8').digest('base64url');
        const expectedHex=createHmac('sha256',entry.secret).update(canonical,'utf8').digest('hex');
        if(safeEqualStrings(providedSig,expectedB64)||safeEqualStrings(providedSig,expectedHex)){
            return {
                authenticated:true,
                authMethod:'hmac',
                appId:appName,
                subjectId:entry.id||appName,
                rateLimitKey:`hmac:${appName}:${entry.id||'default'}`,
                allowedRecipients:entry.allowedRecipients??null,
                allowedRecipientDomains:entry.allowedRecipientDomains??null,
                allowedFromDomains:entry.allowedFromDomains??null
            };
        }
    }
    return null;
}

function authConstraintsFromClaims(claims){
    return {
        allowedRecipients:claims.allowedRecipients!==undefined
            ?normalizeRecipientConstraintList(claims.allowedRecipients,'token.allowedRecipients')
            :claims.recipients!==undefined
                ?normalizeRecipientConstraintList(claims.recipients,'token.recipients')
                :null,
        allowedRecipientDomains:claims.allowedRecipientDomains!==undefined
            ?normalizeRecipientConstraintList(claims.allowedRecipientDomains,'token.allowedRecipientDomains',{domain:true})
            :null,
        allowedFromDomains:claims.allowedFromDomains!==undefined
            ?normalizeRecipientConstraintList(claims.allowedFromDomains,'token.allowedFromDomains',{domain:true})
            :null
    };
}

async function verifyRemoteSubscription({appName,subscriptionKey,configuration,signal,verificationCache}){
    const digest=createHash('sha256').update(`${appName}\u0000${subscriptionKey}`,'utf8').digest('hex');
    const now=configuration.clock();
    if(configuration.auth.verificationCacheTtlMs>0){
        const cached=verificationCache.get(digest);
        if(cached&&now<cached.expiresAt){
            return cached.result;
        }
        verificationCache.delete(digest);
    }
    const timeoutController=new AbortController();
    let timedOut=false;
    const forwardAbort=()=>timeoutController.abort(signal?.reason??new Error('Mail request cancelled.'));
    signal?.addEventListener('abort',forwardAbort,{once:true});
    const timer=setTimeout(()=>{
        timedOut=true;
        timeoutController.abort(new Error('Subscription verification timed out.'));
    },configuration.auth.verificationTimeoutMs);
    timer.unref?.();
    let response;
    let payload;
    try{
        const headers={'Content-Type':'application/json'};
        if(configuration.auth.verificationAuthToken){
            headers.Authorization=`Bearer ${configuration.auth.verificationAuthToken}`;
        }
        response=await waitForResultOrAbort(configuration.fetchImpl(configuration.auth.verificationUrl,{
            method:'POST',
            headers,
            body:JSON.stringify({appName,subscriptionKey}),
            redirect:'error',
            signal:timeoutController.signal
        }),signal);
        const text=await readProviderResponseText(response,timeoutController.signal);
        payload=parseProviderResponse(text);
    }catch(error){
        if(signal?.aborted){
            throw new MailGatewayFault('mail_request_cancelled',{retryable:true,statusCode:408});
        }
        throw new MailGatewayFault('mail_subscription_verification_failed',{
            details:timedOut?{reason:'verification_timeout'}:completeErrorDetails(error),
            retryable:true,
            retryAfterMs:configuration.retryableDelayMs,
            statusCode:503
        });
    }finally{
        clearTimeout(timer);
        signal?.removeEventListener('abort',forwardAbort);
    }
    if(response.status>=500||response.status===408||response.status===429||payload?.status==='VERIFICATION_UNAVAILABLE'){
        throw new MailGatewayFault('mail_subscription_verification_failed',{
            details:{providerStatus:response.status,status:payload?.status??null},
            retryable:true,
            retryAfterMs:configuration.retryableDelayMs,
            statusCode:503
        });
    }
    const authorized=response.ok&&payload?.ok===true&&payload?.status==='active';
    if(!authorized){
        return false;
    }
    const result={
        authorized:true,
        appName:is.string(payload.appName)&&payload.appName?payload.appName:appName
    };
    if(configuration.auth.verificationCacheTtlMs>0){
        if(verificationCache.size>=MAX_VERIFICATION_CACHE_ENTRIES){
            verificationCache.delete(verificationCache.keys().next().value);
        }
        verificationCache.set(digest,{
            result,
            expiresAt:configuration.clock()+configuration.auth.verificationCacheTtlMs
        });
    }
    return result;
}

async function authenticateMailRequest(request,configuration,signal,{
    readBodyOnce,
    verificationCache
}){
    const auth=configuration.auth;
    const nowMs=configuration.clock();
    const headerApp=readRequestHeader(request,'x-mail-app');
    const authorization=readRequestHeader(request,'authorization');
    const signatureHeader=readRequestHeader(request,'x-mail-signature');
    const timestampHeader=readRequestHeader(request,'x-mail-timestamp');
    const keyId=readRequestHeader(request,'x-mail-key-id');
    const clientIp=resolveClientIp(request,configuration.rateLimit.trustProxy);

    if(auth.allowSameIpBypass){
        const requesterIp=request.socket?.remoteAddress;
        const serverIp=request.socket?.localAddress;
        if(requesterIp&&requesterIp===serverIp){
            return {
                authenticated:true,
                authMethod:'same_ip',
                appId:headerApp||configuration.appId||'same-ip',
                subjectId:'same-ip',
                rateLimitKey:`same_ip:${requesterIp}`,
                bodyText:null
            };
        }
    }

    if(authorization!==undefined){
        const bearerMatch=/^Bearer (.+)$/iu.exec(authorization);
        const token=bearerMatch?.[1];
        if(!token){
            throw new MailGatewayFault(
                auth.hasSubscriptionOnly?'mail_subscription_required':'mail_auth_required',
                {statusCode:401}
            );
        }
        for(const entry of auth.gatewayTokens){
            if(entry.expiresAt!==undefined&&nowMs>=entry.expiresAt) continue;
            if(!safeEqualStrings(token,entry.token)) continue;
            if(entry.appId&&headerApp&&entry.appId.toLowerCase()!==headerApp.toLowerCase()){
                throw new MailGatewayFault('mail_auth_invalid',{statusCode:401});
            }
            const resolvedApp=headerApp||entry.appId||configuration.appId||'gateway';
            return {
                authenticated:true,
                authMethod:'gateway_token',
                appId:resolvedApp,
                subjectId:entry.id||resolvedApp,
                rateLimitKey:`gateway:${entry.id||resolvedApp}`,
                allowedRecipients:entry.allowedRecipients??null,
                allowedRecipientDomains:entry.allowedRecipientDomains??null,
                allowedFromDomains:entry.allowedFromDomains??null,
                bodyText:null
            };
        }
        if(headerApp&&auth.appTokens.has(headerApp)){
            for(const entry of auth.appTokens.get(headerApp)){
                if(entry.expiresAt!==undefined&&nowMs>=entry.expiresAt) continue;
                if(safeEqualStrings(token,entry.token)){
                    return {
                        authenticated:true,
                        authMethod:'app_token',
                        appId:headerApp,
                        subjectId:entry.id||headerApp,
                        rateLimitKey:`app:${headerApp}:${entry.id||'default'}`,
                        allowedRecipients:entry.allowedRecipients??null,
                        allowedRecipientDomains:entry.allowedRecipientDomains??null,
                        allowedFromDomains:entry.allowedFromDomains??null,
                        bodyText:null
                    };
                }
            }
        }
        const tokenPrefix=token.split('.')[0];
        const hasSigningSecrets=auth.tokenSigningSecrets.global.length>0||auth.tokenSigningSecrets.scoped.size>0;
        if(CAPABILITY_TOKEN_PREFIXES.has(tokenPrefix)&&hasSigningSecrets){
            const claims=verifyMailCapabilityToken(token,auth.tokenSigningSecrets,{
                nowMs,
                maxTtlSeconds:auth.maxTokenTtlSeconds,
                clockSkewSeconds:auth.clockSkewSeconds,
                expectedApp:headerApp||null
            });
            if(claims){
                const constraints=authConstraintsFromClaims(claims);
                const resolvedApp=headerApp||claims.app||configuration.appId||'capability';
                return {
                    authenticated:true,
                    authMethod:'signed_token',
                    appId:resolvedApp,
                    subjectId:claims.sub||claims.jti||claims.kid||resolvedApp,
                    rateLimitKey:`token:${resolvedApp}:${claims.sub||claims.jti||clientIp}`,
                    ...constraints,
                    bodyText:null
                };
            }
            if(!auth.verifySubscription){
                throw new MailGatewayFault('mail_token_invalid',{statusCode:401});
            }
        }
        if(auth.verifySubscription||auth.verificationUrl){
            const appName=requireRequestHeader(request,'x-mail-app');
            let verified;
            if(auth.verifySubscription){
                try{
                    signal.throwIfAborted();
                    verified=await waitForResultOrAbort(auth.verifySubscription({
                        appName,
                        subscriptionKey:token,
                        signal
                    }),signal);
                }catch(error){
                    if(signal.aborted){
                        throw new MailGatewayFault('mail_request_cancelled',{
                            retryable:true,
                            statusCode:408
                        });
                    }
                    throw new MailGatewayFault('mail_subscription_verification_failed',{
                        details:completeErrorDetails(error),
                        retryable:true,
                        retryAfterMs:configuration.retryableDelayMs,
                        statusCode:503
                    });
                }
            }else{
                verified=await verifyRemoteSubscription({
                    appName,
                    subscriptionKey:token,
                    configuration,
                    signal,
                    verificationCache
                });
            }
            if(verified===true){
                return {
                    authenticated:true,
                    authMethod:'subscription',
                    appId:appName,
                    subjectId:appName,
                    rateLimitKey:`sub:${appName}:${clientIp}`,
                    bodyText:null
                };
            }
            if(verified&&is.object(verified)&&verified.authorized===true){
                const constraints=authConstraintsFromClaims(verified);
                const resolvedApp=is.string(verified.appName)&&verified.appName?verified.appName:appName;
                return {
                    authenticated:true,
                    authMethod:'subscription',
                    appId:resolvedApp,
                    subjectId:is.string(verified.subject)&&verified.subject?verified.subject:resolvedApp,
                    rateLimitKey:`sub:${resolvedApp}:${verified.subject||clientIp}`,
                    ...constraints,
                    bodyText:null
                };
            }
            throw new MailGatewayFault('mail_subscription_invalid',{statusCode:401});
        }
        if(configuration.devMode&&!auth.hasAnyAuth){
            const resolvedApp=headerApp||configuration.appId||'dev';
            return {
                authenticated:true,
                authMethod:'dev_mode',
                appId:resolvedApp,
                subjectId:'dev-mode',
                rateLimitKey:`dev:${clientIp}`,
                bodyText:null
            };
        }
        throw new MailGatewayFault('mail_auth_invalid',{statusCode:401});
    }

    if(signatureHeader!==undefined&&auth.hasHmacAuth){
        const appName=requireRequestHeader(request,'x-mail-app');
        const idempotencyKey=requireRequestHeader(request,'idempotency-key');
        if(!timestampHeader){
            throw new MailGatewayFault('mail_auth_invalid',{statusCode:401});
        }
        const pathname=String(request.url||RESEND_MAIL_PATH).split('?')[0];
        const bodyText=await readBodyOnce();
        const hmacResult=verifyHmacRequestSignature({
            method:request.method,
            path:pathname,
            appName,
            timestampHeader,
            idempotencyKey,
            signatureHeader,
            keyId,
            bodyText,
            configuration,
            nowMs
        });
        if(!hmacResult){
            throw new MailGatewayFault('mail_hmac_invalid',{statusCode:401});
        }
        return {...hmacResult,bodyText};
    }

    if(configuration.devMode){
        const resolvedApp=headerApp||configuration.appId||'dev';
        return {
            authenticated:true,
            authMethod:'dev_mode',
            appId:resolvedApp,
            subjectId:'dev-mode',
            rateLimitKey:`dev:${clientIp}`,
            bodyText:null
        };
    }

    throw new MailGatewayFault(
        auth.hasSubscriptionOnly?'mail_subscription_required':'mail_auth_required',
        {statusCode:401}
    );
}

function createCorsResponseHeaders(origin,{includeHmacHeaders=false}={}){
    if(!origin){
        return {};
    }
    const allowHeaders=includeHmacHeaders
        ?'Content-Type, Idempotency-Key, X-Mail-App, Authorization, X-Mail-Timestamp, X-Mail-Signature, X-Mail-Key-Id'
        :'Content-Type, Idempotency-Key, X-Mail-App, Authorization';
    return {
        'access-control-allow-headers':allowHeaders,
        'access-control-allow-methods':'POST, OPTIONS',
        'access-control-allow-origin':origin,
        'access-control-expose-headers':'Retry-After',
        'access-control-max-age':'600',
        'vary':'Origin'
    };
}

function sendJsonResponse(response,statusCode,value,{origin='',retryAfterMs=0,includeHmacHeaders=false}={}){
    if(response.destroyed||response.writableEnded){
        return false;
    }
    const body=JSON.stringify(value);
    const headers={
        ...createCorsResponseHeaders(origin,{includeHmacHeaders}),
        'content-type':'application/json; charset=utf-8'
    };
    if(statusCode===401)headers['www-authenticate']='Bearer';
    if(retryAfterMs){
        headers['retry-after']=String(Math.ceil(retryAfterMs/1000));
    }
    response.writeHead(statusCode,headers);
    response.end(body);
    return true;
}

function sendCorsPreflightResponse(response,origin,{includeHmacHeaders=false}={}){
    if(response.destroyed||response.writableEnded){
        return false;
    }
    response.writeHead(204,createCorsResponseHeaders(origin,{includeHmacHeaders}));
    response.end();
    return true;
}

function sendMailFailureResponse(response,requestId,fault,origin='',protectedSecrets=[]){
    const retryAfterMs=fault.retryAfterMs;
    const redactedDetails=fault.details===undefined||fault.details===null
        ?fault.details
        :redactMailSecrets(fault.details,protectedSecrets);
    return sendJsonResponse(response,fault.statusCode,{
        requestId,
        error:{
            code:fault.code,
            message:redactMailSecrets(fault.message,protectedSecrets),
            details:redactedDetails,
            retryable:Boolean(fault.retryable),
            uncertain:Boolean(fault.uncertain),
            ...(retryAfterMs?{retryAfterMs}:{})
        }
    },{origin,retryAfterMs});
}

function mailFaultFromError(error){
    if(error instanceof MailGatewayFault){
        return error;
    }
    return new MailGatewayFault('mail_gateway_error',{
        details:completeErrorDetails(error),
        statusCode:500
    });
}

function createMailEventObserver(onEvent,protectedSecrets=[]){
    const pendingObserverTasks=new Set();
    function reportObserverFailure(error){
        reportMailError('Mail event observer failed.',error,protectedSecrets);
    }
    function observe(event){
        let observerResult;
        try{
            observerResult=onEvent(event);
        }catch(error){
            reportObserverFailure(error);
            return;
        }
        if(!observerResult||!is.function(observerResult.then)){
            return;
        }
        const observerTask=Promise.resolve(observerResult);
        pendingObserverTasks.add(observerTask);
        observerTask.catch(reportObserverFailure)
            .finally(function releaseObserverTask(){pendingObserverTasks.delete(observerTask);});
    }
    async function drainObserverTasks(){
        await Promise.allSettled([...pendingObserverTasks]);
    }
    return {drain:drainObserverTasks,observe};
}

function readRequestBodyText(request,{timeoutMs,signal}){
    return new Promise(function collectRequestBodyText(resolve,reject){
        const bodyChunks=[];
        let bodyReadSettled=false;
        const bodyTimeout=timeoutMs==null
            ?null
            :setTimeout(function expireRequestBody(){
                settleBodyRead(new MailGatewayFault('mail_body_timeout',{
                    retryable:true,
                    statusCode:408
                }));
                request.resume();
            },timeoutMs);

        function releaseBodyReadResources(){
            if(bodyTimeout!==null) clearTimeout(bodyTimeout);
            request.removeListener('data',collectBodyChunk);
            request.removeListener('end',completeBodyRead);
            request.removeListener('error',rejectFailedBodyRead);
            request.removeListener('aborted',rejectAbortedBodyRead);
            signal?.removeEventListener('abort',cancelBodyReadFromSignal);
        }

        function settleBodyRead(error,value){
            if(bodyReadSettled){
                return;
            }
            bodyReadSettled=true;
            releaseBodyReadResources();
            if(error){
                reject(error);
            }else{
                resolve(value);
            }
        }

        function collectBodyChunk(chunk){
            const bodyChunk=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);
            bodyChunks.push(bodyChunk);
        }

        function completeBodyRead(){
            settleBodyRead(null,Buffer.concat(bodyChunks).toString('utf8'));
        }

        function rejectFailedBodyRead(error){
            settleBodyRead(new MailGatewayFault('mail_request_stream_failed',{
                details:completeErrorDetails(error),
                retryable:true,
                statusCode:400
            }));
        }

        function rejectAbortedBodyRead(){
            settleBodyRead(new MailGatewayFault('mail_request_cancelled',{
                retryable:true,
                statusCode:408
            }));
        }

        function cancelBodyReadFromSignal(){
            settleBodyRead(new MailGatewayFault('mail_request_cancelled',{
                retryable:true,
                statusCode:408
            }));
            request.resume();
        }

        request.on('data',collectBodyChunk);
        request.once('end',completeBodyRead);
        request.once('error',rejectFailedBodyRead);
        request.once('aborted',rejectAbortedBodyRead);
        signal?.addEventListener('abort',cancelBodyReadFromSignal,{once:true});
        if(signal?.aborted){
            cancelBodyReadFromSignal();
        }
    });
}

function recipientAllowedByPolicy(recipient,{allowedRecipients,allowedRecipientDomains}){
    if(allowedRecipients?.size&&allowedRecipients.has(recipient)){
        return true;
    }
    if(allowedRecipientDomains?.size){
        const domain=extractRecipientDomain(recipient);
        if(domain&&allowedRecipientDomains.has(domain)){
            return true;
        }
    }
    return false;
}

function resolveReportRecipients(report,configuration,authContext=null){
    const recipients=is.array(report.to)&&report.to.length===0&&report.type==='error'
        ?configuration.errorRecipients
        :report.to;
    const hasGatewayPolicy=!configuration.allowAnyRecipient;
    const hasTokenRecipients=Boolean(authContext?.allowedRecipients?.size||authContext?.allowedRecipientDomains?.size);
    if(configuration.auth?.requireRecipientPolicy&&!hasGatewayPolicy&&!hasTokenRecipients){
        throw new MailGatewayFault('mail_recipient_not_allowed',{statusCode:403});
    }
    if(authContext?.allowedFromDomains?.size){
        const effectiveFrom=configuration.from!==undefined?configuration.from:report.from;
        const fromDomain=extractMailSenderDomain(effectiveFrom);
        if(!fromDomain||!authContext.allowedFromDomains.has(fromDomain)){
            throw new MailGatewayFault('mail_sender_not_allowed',{statusCode:403});
        }
    }
    if(hasGatewayPolicy||hasTokenRecipients){
        for(const recipientGroup of [recipients,report.cc,report.bcc]){
            if(recipientGroup===undefined)continue;
            for(const recipient of is.array(recipientGroup)?recipientGroup:[recipientGroup]){
                if(hasGatewayPolicy&&!recipientAllowedByPolicy(recipient,{
                    allowedRecipients:configuration.allowedRecipients,
                    allowedRecipientDomains:configuration.allowedRecipientDomains
                })){
                    throw new MailGatewayFault('mail_recipient_not_allowed',{statusCode:403});
                }
                if(hasTokenRecipients&&!recipientAllowedByPolicy(recipient,{
                    allowedRecipients:authContext.allowedRecipients,
                    allowedRecipientDomains:authContext.allowedRecipientDomains
                })){
                    throw new MailGatewayFault('mail_recipient_not_allowed',{statusCode:403});
                }
            }
        }
    }
    return recipients;
}

function prepareProviderDelivery(report,configuration,authContext=null){
    if(!report||!is.object(report)||is.array(report)){
        throw new MailGatewayFault('mail_invalid_report',{statusCode:422});
    }
    const recipients=resolveReportRecipients(report,configuration,authContext);
    const providerRequest={...report,to:recipients};
    delete providerRequest.type;
    if(configuration.from!==undefined)providerRequest.from=configuration.from;
    return {
        report,
        serializedProviderRequest:JSON.stringify(providerRequest),
        recipientCount:is.array(recipients)?recipients.length:recipients?1:0
    };
}

function parseMailRequest(requestText,configuration,authContext=null){
    let report;
    try{
        report=JSON.parse(requestText);
    }catch{
        throw new MailGatewayFault('mail_invalid_json',{statusCode:400});
    }
    return prepareProviderDelivery(report,configuration,authContext);
}

function parseRetryAfterMilliseconds(value,now=Date.now()){
    if(!is.string(value)){
        return 0;
    }
    const retryAfterValue=value.trim();
    if(!retryAfterValue)return 0;
    if(/^\d+(?:\.\d+)?$/u.test(retryAfterValue)){
        return retryDelayOrZero(Math.ceil(Number(retryAfterValue)*1000));
    }
    const timestamp=Date.parse(retryAfterValue);
    return is.finite(timestamp)
        ? retryDelayOrZero(Math.max(0,timestamp-now))
        : 0;
}

function waitForResultOrAbort(value,signal){
    return new Promise(function waitForAbortable(resolve,reject){
        let settled=false;
        function cleanup(){
            signal?.removeEventListener('abort',onAbort);
        }
        function settleResolved(result){
            if(settled)return;
            settled=true;
            cleanup();
            resolve(result);
        }
        function settleRejected(error){
            if(settled)return;
            settled=true;
            cleanup();
            reject(error);
        }
        function onAbort(){
            settleRejected(signal.reason??new Error('Operation cancelled.'));
        }
        signal?.addEventListener('abort',onAbort,{once:true});
        Promise.resolve(value).then(settleResolved,settleRejected);
        if(signal?.aborted){
            onAbort();
        }
    });
}

function ignoreCancellationFailure(){}

function cancelProviderBody(body){
    if(!body||!is.function(body.cancel)){
        return;
    }
    try{
        Promise.resolve(body.cancel()).catch(ignoreCancellationFailure);
    }catch{
        // Cancellation is best-effort after the response boundary is classified.
    }
}

function cancelProviderReader(reader){
    if(!reader||!is.function(reader.cancel)){
        return;
    }
    try{
        Promise.resolve(reader.cancel()).catch(ignoreCancellationFailure);
    }catch{
        // Cancellation is best-effort after the response boundary is classified.
    }
}

async function readProviderResponseText(response,signal){
    if(response.body===null||response.body===undefined){
        return '';
    }
    if(!is.function(response.body.getReader)){
        cancelProviderBody(response.body);
        throw new MailGatewayFault('resend_unreadable_response',{
            statusCode:502,
            uncertain:true
        });
    }
    const reader=response.body.getReader();
    const decoder=new TextDecoder();
    let providerResponseText='';
    let fullyRead=false;
    try{
        while(true){
            const result=await waitForResultOrAbort(reader.read(),signal);
            if(result.done){
                fullyRead=true;
                break;
            }
            providerResponseText+=decoder.decode(result.value,{stream:true});
        }
        return providerResponseText+decoder.decode();
    }catch(error){
        throw new MailGatewayFault('resend_unreadable_response',{
            details:{
                error:completeErrorDetails(error),
                responseText:providerResponseText+decoder.decode(),
                responseComplete:false
            },
            statusCode:502,
            uncertain:true
        });
    }finally{
        if(!fullyRead){
            cancelProviderReader(reader);
        }
        try{
            reader.releaseLock();
        }catch{
            // Stream cleanup cannot replace the provider outcome.
        }
    }
}

function parseProviderResponse(providerResponseText){
    try{
        return JSON.parse(providerResponseText);
    }catch{
        return providerResponseText;
    }
}

function resolveProviderErrorCode(providerResponse,statusCode){
    if(is.string(providerResponse?.name)&&providerResponse.name){
        return providerResponse.name;
    }
    return `resend_http_${String(statusCode)}`;
}

function classifyProviderRejection(statusCode,value,retryAfterMs,defaultRetryAfterMs){
    const code=resolveProviderErrorCode(value,statusCode);
    const permanentRateLimit=PERMANENT_RATE_CODES.has(code);
    const retryable=code==='concurrent_idempotent_requests'
        ||(statusCode===409&&code!=='invalid_idempotent_request')
        ||(!permanentRateLimit&&code!=='invalid_idempotent_request'
            &&RETRYABLE_PROVIDER_STATUSES.has(statusCode));
    const resolvedDelay=retryable
        ? retryAfterMs||defaultRetryAfterMs
        : 0;
    return {
        kind:'rejected',
        fault:new MailGatewayFault(code,{
            details:value,
            retryable,
            retryAfterMs:resolvedDelay,
            statusCode:retryable?(statusCode===429?429:503):422
        }),
        providerStatus:statusCode
    };
}

function createUncertainProviderResult(code,retryAfterMs,providerStatus=0,details=null){
    return {
        code,
        details,
        kind:'ambiguous',
        providerStatus,
        retryAfterMs:retryDelayOrZero(retryAfterMs)
    };
}

async function attemptResendDelivery(configuration,delivery,idempotencyKey,signal,requestId,observe,appId=configuration.appId){
    const controller=new AbortController();
    let outcome=null;
    let timedOut=false;
    function recordAttemptOutcome(result){
        outcome=result;
        return result;
    }
    function abortProviderRequest(){
        controller.abort(signal?.reason??new Error('Mail request cancelled.'));
    }
    signal?.addEventListener('abort',abortProviderRequest,{once:true});
    if(signal?.aborted){
        abortProviderRequest();
    }
    const timeout=configuration.providerTimeoutMs==null
        ?null
        :setTimeout(function abortTimedOutProviderRequest(){
            timedOut=true;
            controller.abort(new Error('Resend request timed out.'));
        },configuration.providerTimeoutMs);
    const startedAt=configuration.onEvent?Date.now():0;
    if(configuration.onEvent)observe({
        type:'mail.provider.started',
        appId,
        idempotencyKey,
        providerRequest:JSON.parse(delivery.serializedProviderRequest),
        report:delivery.report,
        requestId
    });
    const effectiveFrom=configuration.from!==undefined?configuration.from:delivery.report.from;
    const providerApiKey=resolveProviderApiKey(configuration,effectiveFrom);
    let response;
    try{
        try{
            response=await waitForResultOrAbort(configuration.fetchImpl(RESEND_EMAIL_ENDPOINT,{
                method:'POST',
                headers:{
                    'Authorization':`Bearer ${providerApiKey}`,
                    'Content-Type':'application/json',
                    'Idempotency-Key':idempotencyKey,
                    'User-Agent':'arcane-os-sdk-mail/1'
                },
                body:delivery.serializedProviderRequest,
                redirect:'error',
                signal:controller.signal
            }),controller.signal);
        }catch(error){
            return recordAttemptOutcome(createUncertainProviderResult(
                timedOut?'resend_timeout':'resend_transport_uncertain',
                configuration.retryableDelayMs,
                0,
                completeErrorDetails(error)
            ));
        }
        const statusCode=Number(response?.status);
        if(!is.safeInteger(statusCode)||statusCode<100||statusCode>599){
            return recordAttemptOutcome(createUncertainProviderResult(
                'resend_invalid_response',
                configuration.retryableDelayMs,
                0,
                {status:response?.status??null}
            ));
        }
        let providerResponseText='';
        try{
            providerResponseText=await readProviderResponseText(response,controller.signal);
        }catch(error){
            if(statusCode>=200&&statusCode<300||controller.signal.aborted){
                return recordAttemptOutcome(createUncertainProviderResult(
                    error instanceof MailGatewayFault?error.code:'resend_transport_uncertain',
                    configuration.retryableDelayMs,
                    statusCode,
                    completeErrorDetails(error)
                ));
            }
            return recordAttemptOutcome(classifyProviderRejection(
                statusCode,
                completeErrorDetails(error),
                parseRetryAfterMilliseconds(response.headers.get('retry-after')),
                configuration.retryableDelayMs
            ));
        }
        const providerResponse=parseProviderResponse(providerResponseText);
        if(statusCode>=200&&statusCode<300){
            if(!is.string(providerResponse?.id)||!providerResponse.id){
                return recordAttemptOutcome(createUncertainProviderResult(
                    'resend_invalid_success_response',
                    configuration.retryableDelayMs,
                    statusCode,
                    providerResponse
                ));
            }
            return recordAttemptOutcome({
                kind:'accepted',
                providerId:providerResponse.id,
                providerResponse,
                providerStatus:statusCode
            });
        }
        return recordAttemptOutcome(classifyProviderRejection(
            statusCode,
            providerResponse,
            parseRetryAfterMilliseconds(response.headers.get('retry-after')),
            configuration.retryableDelayMs
        ));
    }finally{
        if(timeout!==null) clearTimeout(timeout);
        signal?.removeEventListener('abort',abortProviderRequest);
        if(configuration.onEvent)observe({
            type:'mail.provider.completed',
            appId,
            idempotencyKey,
            outcome,
            providerRequest:JSON.parse(delivery.serializedProviderRequest),
            report:delivery.report,
            durationMs:Math.max(0,Date.now()-startedAt),
            requestId,
            providerStatus:is.safeInteger(Number(response?.status))?Number(response.status):0
        });
    }
}

function resolveDirectSendConfiguration(options){
    if(!options||!is.object(options)||is.array(options)){
        throw configurationError('Mail send options must be an object.');
    }
    if(!is.string(options.reportKey)||!options.reportKey){
        throw configurationError('reportKey is required to identify the mail attempt.');
    }
    const fetchImpl=options.fetchImpl??globalThis.fetch;
    if(!is.function(fetchImpl)){
        throw configurationError('A fetch implementation is required for Resend delivery.');
    }
    if(options.onEvent!==undefined&&!is.function(options.onEvent)){
        throw configurationError('onEvent must be a function when supplied.');
    }
    if(options.requestIdFactory!==undefined&&!is.function(options.requestIdFactory)){
        throw configurationError('requestIdFactory must be a function when supplied.');
    }
    return {
        allowAnyRecipient:true,
        allowedRecipients:null,
        apiKey:options.apiKey,
        appId:options.appId,
        errorRecipients:[],
        fetchImpl,
        from:options.from,
        providerTimeoutMs:optionalTimeoutMs(options.providerTimeoutMs,'providerTimeoutMs'),
        requestIdFactory:options.requestIdFactory??randomUUID,
        retryableDelayMs:readRetryDelayMs(options.retryableDelayMs),
        signal:options.signal,
        report:options.report,
        reportKey:options.reportKey,
        onEvent:options.onEvent
    };
}

function createDirectSendResult(result,{delivery,requestId}){
    const common={
        ...result,
        provider:'resend',
        status:result.kind==='accepted'
            ?'accepted'
            :result.kind==='ambiguous'?'delivery_uncertain':'rejected',
        classification:result.kind==='rejected'
            ?result.fault.retryable?'retryable':'permanent'
            :result.kind,
        requestId,
        providerRequest:JSON.parse(delivery.serializedProviderRequest),
        report:delivery.report,
        recipientCount:delivery.recipientCount
    };
    if(result.kind==='accepted'){
        return common;
    }
    if(result.kind==='ambiguous'){
        return {
            ...common,
            retryable:true,
            uncertain:true
        };
    }
    return {
        ...common,
        code:result.fault.code,
        details:result.fault.details,
        message:result.fault.message,
        ...(result.fault.retryAfterMs?{retryAfterMs:result.fault.retryAfterMs}:{}),
        retryable:result.fault.retryable,
        uncertain:false
    };
}

export async function sendResendMail(options={}){
    const configuration=resolveDirectSendConfiguration(options);
    if(configuration.signal?.aborted){
        const error=new Error('Mail send cancelled before provider attempt.',{
            cause:configuration.signal.reason
        });
        error.code='ARCANE_CANCELLED';
        throw error;
    }
    const delivery=prepareProviderDelivery(configuration.report,configuration);
    const requestId=createRequestId(configuration.requestIdFactory);
    const observer=configuration.onEvent?createMailEventObserver(configuration.onEvent):null;
    try{
        const result=await attemptResendDelivery(
            configuration,
            delivery,
            configuration.reportKey,
            configuration.signal,
            requestId,
            observer?.observe
        );
        return createDirectSendResult(result,{
            delivery,
            requestId
        });
    }finally{
        if(observer)await observer.drain();
    }
}

function writeProviderDeliveryResponse(response,result,{origin,requestId,recipientCount}){
    if(result.kind==='accepted'){
        return sendJsonResponse(response,202,{
            requestId,
            status:'accepted',
            accepted:recipientCount,
            rejected:0,
            providerId:result.providerId,
            providerResponse:result.providerResponse
        },{origin});
    }
    if(result.kind==='ambiguous'){
        return sendJsonResponse(response,207,{
            requestId,
            status:'delivery_uncertain',
            accepted:0,
            rejected:0,
            details:result.details,
            ...(result.retryAfterMs?{retryAfterMs:result.retryAfterMs}:{})
        },{origin,retryAfterMs:result.retryAfterMs});
    }
    return sendMailFailureResponse(response,requestId,result.fault,origin);
}

export function createResendMailRequestHandler(options={}){
    return createConfiguredMailHandler(resolveMailServerConfiguration(options));
}

function createConfiguredMailHandler(configuration){
    const ownerController=new AbortController();
    const activeRequests=new Set();
    const protectedSecrets=collectConfigurationSecrets(configuration);
    const observer=configuration.onEvent?createMailEventObserver(configuration.onEvent,protectedSecrets):null;
    const auditObserver=configuration.onAuditEvent?createMailEventObserver(configuration.onAuditEvent,protectedSecrets):null;
    const rateLimiter=createSlidingWindowRateLimiter({
        max:configuration.rateLimit.max,
        windowMs:configuration.rateLimit.windowMs,
        maxClients:configuration.rateLimit.maxClients,
        clock:configuration.clock
    });
    const authFailureLimiter=createSlidingWindowRateLimiter({
        max:configuration.rateLimit.authFailureMax,
        windowMs:configuration.rateLimit.authFailureWindowMs,
        maxClients:configuration.rateLimit.maxClients,
        clock:configuration.clock
    });
    const verificationCache=new Map();
    let closePromise=null;

    function abortHandlerFromOwner(){
        ownerController.abort(configuration.signal?.reason??new Error('Mail server cancelled.'));
    }
    configuration.signal?.addEventListener('abort',abortHandlerFromOwner,{once:true});
    if(configuration.signal?.aborted){
        abortHandlerFromOwner();
    }

    function emitAudit({
        request,
        requestId,
        pathname,
        outcome,
        statusCode,
        authContext,
        appId,
        clientIp,
        requestOrigin,
        idempotencyKey,
        delivery,
        startedAt,
        errorCode=null
    }){
        if(!auditObserver&&!configuration.auditLogger) return;
        const effectiveFrom=delivery
            ?(configuration.from!==undefined?configuration.from:delivery.report?.from)
            :configuration.from;
        const record={
            type:'mail.audit',
            timestamp:new Date(configuration.clock()).toISOString(),
            requestId,
            method:request.method,
            path:pathname,
            outcome,
            statusCode,
            authMethod:authContext?.authMethod??'none',
            appId:appId??null,
            subjectId:authContext?.subjectId??null,
            clientIp,
            origin:requestOrigin||null,
            idempotencyKey:idempotencyKey??null,
            fromDomain:extractMailSenderDomain(effectiveFrom),
            recipientCount:delivery?.recipientCount??0,
            durationMs:Math.max(0,configuration.clock()-startedAt),
            errorCode
        };
        if(auditObserver) auditObserver.observe(record);
        if(configuration.auditLogger){
            if(statusCode>=400&&is.function(configuration.auditLogger.warn)){
                configuration.auditLogger.warn(record);
            }else if(is.function(configuration.auditLogger.info)){
                configuration.auditLogger.info(record);
            }
        }
    }

    async function handleMailRequest(request,response){
        const requestId=createRequestId(configuration.requestIdFactory);
        let appId=readRequestHeader(request,'x-mail-app')??configuration.appId;
        const startedAt=configuration.clock();
        const requestController=new AbortController();
        const clientIp=resolveClientIp(request,configuration.rateLimit.trustProxy);
        const pathname=String(request.url||'/').split('?')[0];
        const requestOrigin=readRequestHeader(request,'origin')||'';
        let authContext=null;
        let delivery=null;
        let idempotencyKey=null;
        let origin='';
        let providerAttempted=false;
        let result=null;
        let bodyReadPromise=null;

        function readBodyOnce(){
            if(!bodyReadPromise){
                bodyReadPromise=readRequestBodyText(request,{
                    signal:requestController.signal,
                    timeoutMs:configuration.bodyTimeoutMs
                });
            }
            return bodyReadPromise;
        }

        function abortRequestFromHandler(){
            requestController.abort(ownerController.signal.reason);
        }
        function abortDisconnectedRequest(){
            requestController.abort(new Error('Mail client disconnected.'));
        }
        function abortRequestOnPrematureResponseClose(){
            if(!response.writableEnded){
                abortDisconnectedRequest();
            }
        }
        function releaseRequestListeners(){
            request.removeListener('aborted',abortDisconnectedRequest);
            request.removeListener('error',abortDisconnectedRequest);
        }
        function releaseResponseListeners(){
            response.removeListener('close',abortRequestOnPrematureResponseClose);
            response.removeListener('error',abortDisconnectedRequest);
        }

        ownerController.signal.addEventListener('abort',abortRequestFromHandler,{once:true});
        request.once('aborted',abortDisconnectedRequest);
        request.once('error',abortDisconnectedRequest);
        response.once('close',abortRequestOnPrematureResponseClose);
        response.once('error',abortDisconnectedRequest);
        if(ownerController.signal.aborted){
            abortRequestFromHandler();
        }
        if(configuration.onEvent)observer.observe({
            type:'mail.request.received',
            appId,
            requestId
        });

        try{
            if (request.url !== RESEND_MAIL_PATH && !request.url?.startsWith(`${RESEND_MAIL_PATH}?`)) {
                const requestAuthority = request.authority || request.headers.host || '';
                const hostname = new URL(`https://${requestAuthority}`).hostname;
                response.writeHead(
                    303,
                    {
                        'content-type': 'text/plain; charset=utf-8',
                        'location': `https://${hostname}/404.html`
                    }
                );
                response.end();
                if (!request.readableEnded && !request.destroyed) {
                    request.resume();
                }
                return;
            }
            if(requestOrigin){
                const requestAuthority = request.authority || request.headers.host;
                const originAllowed=configuration.allowedOrigins.size>0
                    ?configuration.allowedOrigins.has(requestOrigin)
                    :requestOrigin===`https://${requestAuthority}`
                        ||requestOrigin===`http://${requestAuthority}`;
                if(!originAllowed){
                    throw new MailGatewayFault('mail_origin_not_allowed',{statusCode:403});
                }
                origin=requestOrigin;
            }
            const requestedHeaders=String(readRequestHeader(request,'access-control-request-headers')||'').toLowerCase();
            const includeHmacHeaders=configuration.auth.hasHmacAuth
                ||requestedHeaders.includes('x-mail-signature')
                ||requestedHeaders.includes('x-mail-timestamp');
            if(request.method==='OPTIONS'){
                sendCorsPreflightResponse(response,origin,{includeHmacHeaders});
                emitAudit({
                    request,
                    requestId,
                    pathname,
                    outcome:'preflight',
                    statusCode:204,
                    authContext,
                    appId,
                    clientIp,
                    requestOrigin,
                    idempotencyKey,
                    delivery,
                    startedAt
                });
                return;
            }
            if(request.method!=='POST'){
                throw new MailGatewayFault('mail_method_not_allowed',{statusCode:405});
            }
            const authFailureBlock=authFailureLimiter.isBlocked(`auth_fail:${clientIp}`);
            if(authFailureBlock.blocked){
                throw new MailGatewayFault('mail_rate_limit_exceeded',{
                    retryable:true,
                    retryAfterMs:authFailureBlock.retryAfterMs,
                    statusCode:429
                });
            }
            try{
                authContext=await authenticateMailRequest(request,configuration,requestController.signal,{
                    readBodyOnce,
                    verificationCache
                });
                appId=authContext.appId??appId;
            }catch(error){
                const authFault=mailFaultFromError(error);
                if(authFault.statusCode===401||authFault.statusCode===403){
                    const limitResult=authFailureLimiter.consume(`auth_fail:${clientIp}`);
                    if(!limitResult.allowed){
                        throw new MailGatewayFault('mail_rate_limit_exceeded',{
                            retryable:true,
                            retryAfterMs:limitResult.retryAfterMs,
                            statusCode:429
                        });
                    }
                }
                throw authFault;
            }
            const rateResult=rateLimiter.consume(authContext.rateLimitKey||`ip:${clientIp}`);
            if(!rateResult.allowed){
                throw new MailGatewayFault('mail_rate_limit_exceeded',{
                    retryable:true,
                    retryAfterMs:rateResult.retryAfterMs,
                    statusCode:429
                });
            }
            idempotencyKey=requireRequestHeader(request,'idempotency-key');
            const requestText=authContext.bodyText!==null&&authContext.bodyText!==undefined
                ?authContext.bodyText
                :await readBodyOnce();
            delivery=parseMailRequest(requestText,configuration,authContext);
            providerAttempted=true;
            result=await attemptResendDelivery(
                configuration,
                delivery,
                idempotencyKey,
                requestController.signal,
                requestId,
                observer?.observe,
                appId
            );
            writeProviderDeliveryResponse(response,result,{
                origin,
                recipientCount:delivery.recipientCount,
                requestId
            });
            const outcome=result.kind==='accepted'
                ?'accepted'
                :result.kind==='ambiguous'?'uncertain':'rejected';
            const statusCode=result.kind==='accepted'
                ?202
                :result.kind==='ambiguous'?207:result.fault.statusCode;
            emitAudit({
                request,
                requestId,
                pathname,
                outcome,
                statusCode,
                authContext,
                appId,
                clientIp,
                requestOrigin,
                idempotencyKey,
                delivery,
                startedAt,
                errorCode:result.kind==='rejected'?result.fault.code:null
            });
            if(configuration.onEvent)observer.observe({
                type:'mail.request.completed',
                appId,
                classification:result.kind,
                delivery,
                durationMs:Math.max(0,configuration.clock()-startedAt),
                idempotencyKey,
                providerAttempted,
                result,
                requestId
            });
        }catch(error){
            const fault=mailFaultFromError(error);
            const requestSecrets=[
                ...protectedSecrets,
                readRequestHeader(request,'authorization'),
                readRequestHeader(request,'x-mail-signature')
            ].filter(Boolean);
            sendMailFailureResponse(response,requestId,fault,origin,requestSecrets);
            if(!request.readableEnded&&!request.destroyed){
                request.resume();
            }
            let outcome='rejected';
            if(fault.statusCode===401) outcome='auth_denied';
            else if(fault.code==='mail_origin_not_allowed') outcome='origin_denied';
            else if(fault.statusCode===429) outcome='rate_limited';
            else if(fault.code==='mail_recipient_not_allowed'||fault.code==='mail_sender_not_allowed') outcome='recipient_denied';
            else if(fault.statusCode===405) outcome='method_not_allowed';
            emitAudit({
                request,
                requestId,
                pathname,
                outcome,
                statusCode:fault.statusCode,
                authContext,
                appId,
                clientIp,
                requestOrigin,
                idempotencyKey,
                delivery,
                startedAt,
                errorCode:fault.code
            });
            if(configuration.onEvent)observer.observe({
                type:'mail.request.completed',
                appId,
                classification:fault.uncertain?'ambiguous':fault.retryable?'retryable':'permanent',
                delivery,
                durationMs:Math.max(0,configuration.clock()-startedAt),
                fault:{
                    code:fault.code,
                    details:fault.details===undefined||fault.details===null
                        ?fault.details
                        :redactMailSecrets(fault.details,requestSecrets),
                    message:redactMailSecrets(fault.message,requestSecrets),
                    retryAfterMs:fault.retryAfterMs,
                    retryable:fault.retryable,
                    statusCode:fault.statusCode,
                    uncertain:fault.uncertain
                },
                idempotencyKey,
                providerAttempted,
                requestId
            });
        }finally{
            ownerController.signal.removeEventListener('abort',abortRequestFromHandler);
            if(request.readableEnded||request.destroyed){
                releaseRequestListeners();
            }else{
                request.once('end',releaseRequestListeners);
            }
            if(response.writableFinished||response.destroyed){
                releaseResponseListeners();
            }else{
                response.once('finish',releaseResponseListeners);
            }
        }
    }

    function dispatchMailRequest(request,response){
        const operation=handleMailRequest(request,response);
        activeRequests.add(operation);
        operation.catch(function closeResponseAfterHandlerFailure(error){
            reportMailError('Mail request handler failed.',error,protectedSecrets);
            if(!response.destroyed){
                response.destroy(error);
            }
        }).finally(function releaseActiveRequest(){
            activeRequests.delete(operation);
        });
    }

    async function closeMailRequestHandler(){
        configuration.signal?.removeEventListener('abort',abortHandlerFromOwner);
        if(!ownerController.signal.aborted){
            ownerController.abort(new Error('Mail server closed.'));
        }
        await Promise.allSettled([...activeRequests]);
        if(observer)await observer.drain();
        if(auditObserver)await auditObserver.drain();
    }

    function close(){
        if(!closePromise){
            closePromise=closeMailRequestHandler();
        }
        return closePromise;
    }

    return {
        appId:configuration.appId,
        callerAuthentication:configuration.callerAuthentication,
        close,
        devMode:configuration.devMode,
        handle:dispatchMailRequest,
        path:RESEND_MAIL_PATH,
        protocol:RESEND_MAIL_SERVER_PROTOCOL
    };
}

function listenForMailRequests(mailServer){
    return new Promise(function waitForMailListener(resolve,reject){
        function onError(error){
            reject(error);
        }
        mailServer.deploy(function onListening(instance,server){
            server.removeListener('error',onError);
            resolve(server);
        });
        const listener = mailServer.secureServer ?? mailServer.server;
        listener.once('error', onError);
    });
}

export async function startResendMailServer(options={}){
    const configuration=resolveMailServerConfiguration(options);
    if(configuration.devMode&&!isLoopbackHost(configuration.host)){
        throw configurationError('devMode is only permitted on loopback hosts (127.0.0.1, ::1, localhost).');
    }
    if(configuration.signal?.aborted){
        throw configuration.signal.reason??new Error('Mail server start was cancelled.');
    }
    if ((options.certPath === undefined) !== (options.keyPath === undefined)) {
        throw configurationError('Mail HTTPS requires both certPath and keyPath when either is supplied.');
    }
    const httpsSelected = options.certPath !== undefined;
    const mailServer = new Server(
        {
            host: configuration.host,
            port: configuration.port,
            server: {timeout: 0},
            https: httpsSelected ? {
                certificate: options.certPath,
                privateKey: options.keyPath,
                port: configuration.port,
                only: true,
                http2: true
            } : {}
        }
    );
    const requestHandler=createConfiguredMailHandler(configuration);
    mailServer.onRawRequest=function routeRawMailRequest(request,response){
        requestHandler.handle(request,response);
        return true;
    };

    let server;
    try{
        server=await listenForMailRequests(mailServer);
    }catch(error){
        await Promise.allSettled([mailServer.close(),requestHandler.close()]);
        if (error?.code === 'EADDRINUSE') {
            throw Object.assign(
                new Error(
                    `Mail port ${configuration.port} is already taken, possibly by another mail server.`,
                    {cause:error}
                ),
                error
            );
        }
        throw error;
    }
    const address=server.address();
    if(!address||is.string(address)){
        await Promise.allSettled([mailServer.close(),requestHandler.close()]);
        throw configurationError('Mail server has no TCP listener address.');
    }
    const displayHost=address.address.includes(':')?`[${address.address}]`:address.address;
    const origin = `${httpsSelected ? 'https' : 'http'}://${displayHost}:${String(address.port)}`;
    let closePromise=null;
    let resolveLifecycle;
    let rejectLifecycle;
    const lifecycle=new Promise(function createMailLifecycle(resolve,reject){
        resolveLifecycle=resolve;
        rejectLifecycle=reject;
    });
    lifecycle.catch(function observeMailLifecycleFailure(){});

    async function closeMailServer(){
        configuration.signal?.removeEventListener('abort',closeServerOnAbort);
        const handlerClosing=requestHandler.close();
        try{
            await Promise.all([mailServer.close(),handlerClosing]);
            resolveLifecycle();
        }catch(error){
            rejectLifecycle(error);
            throw error;
        }
    }

    function close(){
        if(!closePromise){
            closePromise=closeMailServer();
        }
        return closePromise;
    }

    function closeServerOnAbort(){
        close().catch(function ignoreSignalCloseFailure(){});
    }

    function closeServerAfterError(error){
        rejectLifecycle(error);
        close().catch(function observeOperationalCloseFailure(){});
    }

    server.once('close',function finishMailServerAfterExternalClose(){
        if(!closePromise){
            closePromise=requestHandler.close().then(
                function resolveExternalClose(){resolveLifecycle();},
                function rejectExternalClose(error){rejectLifecycle(error);throw error;}
            );
            closePromise.catch(function observeExternalCloseFailure(){});
        }
    });
    server.on('error',closeServerAfterError);
    configuration.signal?.addEventListener('abort',closeServerOnAbort,{once:true});
    if(configuration.signal?.aborted){
        closeServerOnAbort();
    }

    return {
        appId:configuration.appId,
        callerAuthentication:configuration.callerAuthentication,
        close,
        closed:lifecycle,
        devMode:configuration.devMode,
        host:address.address,
        lifecycle,
        mode:'mail',
        origin,
        path:RESEND_MAIL_PATH,
        port:address.port,
        protocol:RESEND_MAIL_SERVER_PROTOCOL,
        server,
        target:'mail',
        url:`${origin}${RESEND_MAIL_PATH}`
    };
}

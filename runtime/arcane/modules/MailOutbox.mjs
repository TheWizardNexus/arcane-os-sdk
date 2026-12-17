import Is from 'strong-type';
const is=new Is(false);

import { arcaneLogging } from 'arcane-os/logging';
export const MAIL_OUTBOX_PROTOCOL='arcane-mail-outbox/1';
export const MAIL_OUTBOX_TABLE='mail_outbox';
export const MAIL_OUTBOX_IDEMPOTENCY_WINDOW_MS=24*60*60*1000;
export const MAIL_OUTBOX_STATES=[
    'queued',
    'sending',
    'retry_wait',
    'accepted',
    'failed',
    'reconciliation_required'
];
const STATE_SET=new Set(MAIL_OUTBOX_STATES);
const REPORT_KEY_PATTERN=/^[A-Za-z0-9._:-]+$/;
const SAFE_CODE_PATTERN=/^[A-Za-z0-9._:-]+$/;
const SAFE_ID_PATTERN=/^[A-Za-z0-9._:-]+$/;
const TABLE_PATTERN=/^[a-z][a-z0-9_]*$/;
const FILE_SUFFIX='.mail-outbox.json';
const QUARANTINE_PROTOCOL='arcane-mail-outbox-quarantine/1';
const QUARANTINE_TABLE='mail_outbox_quarantine';
const DEFAULT_DRAIN_COALESCE_MS=1_000;
const DEFAULT_RETRY_BACKOFF_BASE_MS=10_000;
const DEFAULT_RETRY_BACKOFF_MAX_MS=5*60*1_000;
const DEFAULT_DRAIN_FAILURE_COOLDOWN_MS=10_000;
const DEFAULT_DRAIN_FAILURE_COOLDOWN_MAX_MS=5*60*1_000;
const DEFAULT_MAX_TERMINAL_RECORDS=100;
const DEFAULT_TERMINAL_MAX_AGE_MS=30*24*60*60*1_000;
const DEFAULT_TERMINAL_PRUNE_INTERVAL_MS=5*60*1_000;
const LEGACY_STATE_ALIASES={
    pending:'queued',
    retrying:'retry_wait'
};
const STRUCTURAL_RECORD_ERROR_CODES=new Set([
    'MAIL_OUTBOX_RECORD_INVALID',
    'MAIL_OUTBOX_REPORT_KEY_INVALID'
]);

function coded(error,code){
    if(!error.code) error.code=code;
    return error;
}

function reportMailOutboxObserverError(error){
    try{
        if(is.function(globalThis.reportError)){
            globalThis.reportError(error);
            return;
        }
    }catch{}
    try{arcaneLogging.error?.(error);}catch{}
}

function fail(message,code='MAIL_OUTBOX_INVALID',ErrorType=Error,cause){
    const options=cause===undefined?undefined:{cause};
    throw coded(new ErrorType(message,options),code);
}

function isPlainRecord(value){
    return Boolean(value)
        &&is.object(value)
        &&!is.array(value)
        &&Object.getPrototypeOf(value)===Object.prototype;
}

function timestamp(value,label,{nullable=false}={}){
    if(nullable&&value===null) return null;
    if(!is.safeInteger(value)||value<0){
        fail(`${label} must be a nonnegative epoch-millisecond integer.`,'MAIL_OUTBOX_RECORD_INVALID');
    }
    return value;
}

function clockMilliseconds(clock){
    const value=clock();
    const milliseconds=value instanceof Date?value.getTime():Number(value);
    if(!is.safeInteger(milliseconds)||milliseconds<0){
        fail('Mail outbox clock returned an invalid time.','MAIL_OUTBOX_CLOCK_INVALID');
    }
    return milliseconds;
}

function safeString(value,pattern){
    return is.string(value)&&pattern.test(value)?value:null;
}

function safeStatusCode(value){
    return is.safeInteger(value)&&value>=100&&value<=599?value:null;
}

function retryAfterSeconds(value){
    if(value===undefined||value===null) return null;
    const seconds=Number(value);
    if(!is.safeInteger(seconds)||seconds<0){
        return null;
    }
    return seconds;
}

function parseSerializedReport(value){
    if(!is.string(value)||!value){
        fail('Mail outbox record contains no serialized report.','MAIL_OUTBOX_RECORD_INVALID');
    }
    let parsed;
    try{
        parsed=JSON.parse(value);
    }catch(error){
        fail(
            'Mail outbox record contains invalid serialized JSON.',
            'MAIL_OUTBOX_RECORD_INVALID',
            Error,
            error
        );
    }
    if(!isPlainRecord(parsed)){
        fail('Mail outbox serialized report must contain a JSON object.','MAIL_OUTBOX_RECORD_INVALID');
    }
    return parsed;
}

function serializeReport(report){
    if(!isPlainRecord(report)){
        fail('Mail outbox report must be a plain object.','MAIL_OUTBOX_REPORT_INVALID',TypeError);
    }
    let serialized;
    try{
        serialized=JSON.stringify(report);
    }catch(error){
        fail('Mail outbox report must be JSON serializable.','MAIL_OUTBOX_REPORT_INVALID',TypeError,error);
    }
    if(!is.string(serialized)||!serialized){
        fail('Mail outbox report must be JSON serializable.','MAIL_OUTBOX_REPORT_INVALID',TypeError);
    }
    return serialized;
}

function quarantineSnapshot(value){
    try{
        const serialized=JSON.stringify(value);
        if(is.string(serialized))return serialized;
    }catch{}
    return null;
}

function reportKey(value){
    if(!is.string(value)||!REPORT_KEY_PATTERN.test(value)){
        fail(
            'Mail outbox reportKey must contain safe characters.',
            'MAIL_OUTBOX_REPORT_KEY_INVALID',
            TypeError
        );
    }
    return value;
}

function recordFileName(value){
    return `${reportKey(value)}${FILE_SUFFIX}`;
}

function reportKeyFromFileName(value){
    if(!is.string(value)||!value.endsWith(FILE_SUFFIX)){
        fail('Mail outbox contains an invalid record filename.','MAIL_OUTBOX_RECORD_INVALID');
    }
    return reportKey(value.slice(0,-FILE_SUFFIX.length));
}

function invalidRecordMetadata(fileName,error){
    let repairable=false;
    try{
        reportKeyFromFileName(fileName);
        repairable=true;
    }catch{}
    return {
        fileName:is.string(fileName)?fileName:'',
        code:safeString(error?.code,SAFE_CODE_PATTERN)||'MAIL_OUTBOX_RECORD_UNREADABLE',
        repairable
    };
}

function structuralRecordError(error){
    return STRUCTURAL_RECORD_ERROR_CODES.has(error?.code);
}

function normalizedFailure(value){
    if(value===null) return null;
    if(!isPlainRecord(value)){
        fail('Mail outbox failure record is invalid.','MAIL_OUTBOX_RECORD_INVALID');
    }
    const code=value.code;
    if(!is.string(code)||!code||!is.boolean(value.retryable)||!is.boolean(value.uncertain)){
        fail('Mail outbox failure record is invalid.','MAIL_OUTBOX_RECORD_INVALID');
    }
    return {
        ...value,
        code,
        statusCode:safeStatusCode(value.statusCode),
        retryable:value.retryable,
        uncertain:value.uncertain,
        retryAfterSeconds:retryAfterSeconds(value.retryAfterSeconds)
    };
}

function normalizedResult(value,{invalidCode='MAIL_OUTBOX_RECORD_INVALID'}={}){
    if(value===null) return null;
    if(!isPlainRecord(value)){
        fail('Mail outbox delivery result is invalid.',invalidCode);
    }
    const status=safeString(value.status,SAFE_CODE_PATTERN);
    if(!status){
        fail('Mail outbox delivery result is invalid.',invalidCode);
    }
    const acceptanceAuthority=safeString(value.acceptanceAuthority,SAFE_CODE_PATTERN);
    if(value.acceptanceAuthority!==null
        &&value.acceptanceAuthority!==undefined
        &&acceptanceAuthority===null){
        fail('Mail outbox delivery result has a malformed acceptance authority.',invalidCode);
    }
    return {
        ...value,
        status,
        classification:safeString(value.classification,SAFE_CODE_PATTERN),
        acceptanceAuthority,
        requestId:safeString(value.requestId,SAFE_ID_PATTERN),
        providerId:is.string(value.providerId)?value.providerId:null,
        providerStatus:is.string(value.providerStatus)
            ||is.safeInteger(value.providerStatus)
            ?value.providerStatus
            :null,
        providerCode:is.string(value.providerCode)?value.providerCode:null,
        statusCode:safeStatusCode(value.statusCode),
        retryAfterSeconds:retryAfterSeconds(value.retryAfterSeconds)
    };
}

function validateRecordState(record){
    const attempted=record.attempts>0
        &&record.firstAttemptAt!==null
        &&record.lastAttemptAt!==null;
    if(record.lastAttemptAt!==null&&record.updatedAt<record.lastAttemptAt){
        fail('Mail outbox record was updated before its last attempt.','MAIL_OUTBOX_RECORD_INVALID');
    }
    if(record.nextAttemptAt!==null&&(
        record.firstAttemptAt===null||record.nextAttemptAt<record.firstAttemptAt
    )){
        fail('Mail outbox record contains an invalid retry time.','MAIL_OUTBOX_RECORD_INVALID');
    }
    if(record.result?.acceptanceAuthority!=null&&record.state!=='accepted'){
        fail('Mail outbox record contains an invalid acceptance authority.','MAIL_OUTBOX_RECORD_INVALID');
    }
    switch(record.state){
        case 'queued':
            if(record.attempts!==0
                ||record.firstAttemptAt!==null
                ||record.lastAttemptAt!==null
                ||record.nextAttemptAt!==null
                ||record.result!==null
                ||record.failure!==null){
                fail('Queued mail outbox record contains attempt state.','MAIL_OUTBOX_RECORD_INVALID');
            }
            return;
        case 'sending':
            if(!attempted
                ||record.nextAttemptAt!==null
                ||record.result!==null
                ||record.failure!==null){
                fail('Sending mail outbox record is invalid.','MAIL_OUTBOX_RECORD_INVALID');
            }
            return;
        case 'retry_wait':
            if(!attempted
                ||record.nextAttemptAt===null
                ||record.failure?.retryable!==true){
                fail('Retrying mail outbox record is invalid.','MAIL_OUTBOX_RECORD_INVALID');
            }
            return;
        case 'accepted':
            if(!attempted
                ||record.nextAttemptAt!==null
                ||record.failure!==null
                ||record.result?.status!=='accepted'
                ||!record.result.requestId){
                fail('Accepted mail outbox record lacks a request identifier.','MAIL_OUTBOX_RECORD_INVALID');
            }
            return;
        case 'failed':
            if(!attempted
                ||record.nextAttemptAt!==null
                ||record.failure===null
                ||record.failure.retryable
                ||record.failure.uncertain){
                fail('Failed mail outbox record is invalid.','MAIL_OUTBOX_RECORD_INVALID');
            }
            return;
        case 'reconciliation_required':
            if(!attempted
                ||record.nextAttemptAt!==null
                ||record.failure?.retryable!==false
                ||record.failure.uncertain!==true){
                fail('Mail outbox reconciliation record is invalid.','MAIL_OUTBOX_RECORD_INVALID');
            }
            return;
        default:
            fail('Mail outbox record contains an invalid state.','MAIL_OUTBOX_RECORD_INVALID');
    }
}

function normalizedRecord(value,expectedReportKey=null){
    if(!isPlainRecord(value)||value.protocol!==MAIL_OUTBOX_PROTOCOL){
        fail('Mail outbox record is invalid.','MAIL_OUTBOX_RECORD_INVALID');
    }
    const key=reportKey(value.reportKey);
    if(expectedReportKey!==null&&key!==expectedReportKey){
        fail('Mail outbox record identity does not match its filename.','MAIL_OUTBOX_RECORD_INVALID');
    }
    parseSerializedReport(value.serializedReport);
    if(!STATE_SET.has(value.state)){
        fail('Mail outbox record contains an invalid state.','MAIL_OUTBOX_RECORD_INVALID');
    }
    if(!is.safeInteger(value.attempts)||value.attempts<0){
        fail('Mail outbox record contains an invalid attempt count.','MAIL_OUTBOX_RECORD_INVALID');
    }
    const record={
        protocol:MAIL_OUTBOX_PROTOCOL,
        reportKey:key,
        serializedReport:value.serializedReport,
        state:value.state,
        createdAt:timestamp(value.createdAt,'createdAt'),
        updatedAt:timestamp(value.updatedAt,'updatedAt'),
        firstAttemptAt:timestamp(value.firstAttemptAt,'firstAttemptAt',{nullable:true}),
        lastAttemptAt:timestamp(value.lastAttemptAt,'lastAttemptAt',{nullable:true}),
        nextAttemptAt:timestamp(value.nextAttemptAt,'nextAttemptAt',{nullable:true}),
        attempts:value.attempts,
        result:normalizedResult(value.result),
        failure:normalizedFailure(value.failure)
    };
    if(record.updatedAt<record.createdAt
        ||(record.firstAttemptAt!==null&&record.firstAttemptAt<record.createdAt)
        ||(record.lastAttemptAt!==null&&record.firstAttemptAt===null)
        ||(record.lastAttemptAt!==null&&record.lastAttemptAt<record.firstAttemptAt)){
        fail('Mail outbox record contains inconsistent timestamps.','MAIL_OUTBOX_RECORD_INVALID');
    }
    validateRecordState(record);
    return record;
}

function updatedRecord(record,patch){
    return normalizedRecord({...record,...patch},record.reportKey);
}

function recoverableTimestamp(value){
    if(is.safeInteger(value)&&value>=0) return value;
    if(is.string(value)&&value.trim()){
        const parsed=Date.parse(value);
        if(is.safeInteger(parsed)&&parsed>=0) return parsed;
    }
    return null;
}

function recoverSerializedReport(value){
    if(is.string(value.serializedReport)&&value.serializedReport){
        parseSerializedReport(value.serializedReport);
        return value.serializedReport;
    }
    if(isPlainRecord(value.report)){
        let serialized;
        try{
            serialized=JSON.stringify(value.report);
        }catch{
            return null;
        }
        if(!is.string(serialized)||!serialized) return null;
        parseSerializedReport(serialized);
        return serialized;
    }
    return null;
}

function recoverFailureRecord(rawFailure,{
    defaultCode,
    retryable,
    uncertain,
    retryAfterSeconds:forcedRetryAfter=undefined,
    upgradeInterruptedCode=false
}){
    const base=isPlainRecord(rawFailure)?{...rawFailure}:{};
    let code=is.string(base.code)&&base.code?base.code:null;
    if(upgradeInterruptedCode&&code==='MAIL_OUTBOX_INTERRUPTED_ATTEMPT'){
        code=defaultCode;
    }
    if(!code) code=defaultCode;
    return {
        ...base,
        code,
        statusCode:safeStatusCode(base.statusCode),
        retryable:Boolean(retryable),
        uncertain:Boolean(uncertain),
        retryAfterSeconds:forcedRetryAfter===null
            ?null
            :retryAfterSeconds(base.retryAfterSeconds)
    };
}

function recoverResultRecord(rawResult,targetState){
    if(rawResult===null||rawResult===undefined) return null;
    if(!isPlainRecord(rawResult)) return null;
    try{
        const normalized=normalizedResult(rawResult);
        if(targetState!=='accepted'&&normalized.acceptanceAuthority!=null){
            normalized.acceptanceAuthority=null;
        }
        return normalized;
    }catch{
        return null;
    }
}

function recoverRecordFromObject(rawValue,expectedReportKey,fallbackNow){
    if(!isPlainRecord(rawValue)){
        fail('Mail outbox record is invalid.','MAIL_OUTBOX_RECORD_INVALID');
    }
    if(rawValue.protocol!==undefined
        &&rawValue.protocol!==MAIL_OUTBOX_PROTOCOL
        &&rawValue.protocol!=='arcane-mail-outbox/0'){
        fail('Mail outbox record is invalid.','MAIL_OUTBOX_RECORD_INVALID');
    }
    if(rawValue.reportKey!==undefined&&rawValue.reportKey!==expectedReportKey){
        fail('Mail outbox record identity does not match its filename.','MAIL_OUTBOX_RECORD_INVALID');
    }
    const serializedReport=recoverSerializedReport(rawValue);
    if(!serializedReport){
        fail('Mail outbox record contains no serialized report.','MAIL_OUTBOX_RECORD_INVALID');
    }
    let state=is.string(rawValue.state)
        ?(LEGACY_STATE_ALIASES[rawValue.state]??rawValue.state)
        :null;
    if(!state||!STATE_SET.has(state)){
        fail('Mail outbox record contains an invalid state.','MAIL_OUTBOX_RECORD_INVALID');
    }

    const createdAt=recoverableTimestamp(rawValue.createdAt);
    const firstAttemptAt=recoverableTimestamp(rawValue.firstAttemptAt);
    const lastAttemptAt=recoverableTimestamp(rawValue.lastAttemptAt);
    const updatedAt=recoverableTimestamp(rawValue.updatedAt);
    const nextAttemptAt=recoverableTimestamp(rawValue.nextAttemptAt);
    const rawAttempts=is.safeInteger(rawValue.attempts)&&rawValue.attempts>=0
        ?rawValue.attempts
        :null;
    const safeFallback=is.safeInteger(fallbackNow)&&fallbackNow>=0?fallbackNow:0;

    if(state==='queued'&&(rawAttempts===null||rawAttempts===0)){
        const resolvedCreated=createdAt??updatedAt??safeFallback;
        const resolvedUpdated=Math.max(resolvedCreated,updatedAt??resolvedCreated);
        return normalizedRecord({
            protocol:MAIL_OUTBOX_PROTOCOL,
            reportKey:expectedReportKey,
            serializedReport,
            state:'queued',
            createdAt:resolvedCreated,
            updatedAt:resolvedUpdated,
            firstAttemptAt:null,
            lastAttemptAt:null,
            nextAttemptAt:null,
            attempts:0,
            result:null,
            failure:null
        },expectedReportKey);
    }

    if(state==='queued'){
        // An attempted record mislabeled as queued keeps its attempt boundary as an uncertain retry.
        state='retry_wait';
    }

    const attempts=rawAttempts&&rawAttempts>0?rawAttempts:1;
    const resolvedFirst=firstAttemptAt??lastAttemptAt??createdAt??updatedAt??safeFallback;
    const resolvedCreated=createdAt!==null?Math.min(createdAt,resolvedFirst):resolvedFirst;
    const resolvedLast=lastAttemptAt!==null
        ?Math.max(lastAttemptAt,resolvedFirst)
        :Math.max(resolvedFirst,updatedAt??resolvedFirst);
    const resolvedUpdated=Math.max(resolvedCreated,resolvedLast,updatedAt??resolvedLast);

    if(state==='accepted'){
        return normalizedRecord({
            protocol:MAIL_OUTBOX_PROTOCOL,
            reportKey:expectedReportKey,
            serializedReport,
            state:'accepted',
            createdAt:resolvedCreated,
            updatedAt:resolvedUpdated,
            firstAttemptAt:resolvedFirst,
            lastAttemptAt:resolvedLast,
            nextAttemptAt:null,
            attempts,
            result:rawValue.result??null,
            failure:null
        },expectedReportKey);
    }

    if(state==='sending'){
        return normalizedRecord({
            protocol:MAIL_OUTBOX_PROTOCOL,
            reportKey:expectedReportKey,
            serializedReport,
            state:'sending',
            createdAt:resolvedCreated,
            updatedAt:resolvedUpdated,
            firstAttemptAt:resolvedFirst,
            lastAttemptAt:resolvedLast,
            nextAttemptAt:null,
            attempts,
            result:null,
            failure:null
        },expectedReportKey);
    }

    if(state==='retry_wait'){
        if(rawValue.failure?.retryable===false){
            const uncertain=rawValue.failure?.uncertain===true;
            const targetState=uncertain?'reconciliation_required':'failed';
            return normalizedRecord({
                protocol:MAIL_OUTBOX_PROTOCOL,
                reportKey:expectedReportKey,
                serializedReport,
                state:targetState,
                createdAt:resolvedCreated,
                updatedAt:resolvedUpdated,
                firstAttemptAt:resolvedFirst,
                lastAttemptAt:resolvedLast,
                nextAttemptAt:null,
                attempts,
                result:recoverResultRecord(rawValue.result,targetState),
                failure:recoverFailureRecord(rawValue.failure,{
                    defaultCode:uncertain?'MAIL_OUTBOX_RECONCILIATION_REQUIRED':'MAIL_DELIVERY_FAILED',
                    retryable:false,
                    uncertain,
                    retryAfterSeconds:null,
                    upgradeInterruptedCode:uncertain
                })
            },expectedReportKey);
        }
        const resolvedNext=nextAttemptAt!==null
            ?Math.max(resolvedFirst,nextAttemptAt)
            :Math.max(resolvedFirst,resolvedLast,resolvedUpdated);
        return normalizedRecord({
            protocol:MAIL_OUTBOX_PROTOCOL,
            reportKey:expectedReportKey,
            serializedReport,
            state:'retry_wait',
            createdAt:resolvedCreated,
            updatedAt:resolvedUpdated,
            firstAttemptAt:resolvedFirst,
            lastAttemptAt:resolvedLast,
            nextAttemptAt:resolvedNext,
            attempts,
            result:recoverResultRecord(rawValue.result,'retry_wait'),
            failure:recoverFailureRecord(rawValue.failure,{
                defaultCode:'MAIL_OUTBOX_INTERRUPTED_ATTEMPT',
                retryable:true,
                uncertain:rawValue.failure?.uncertain===true
            })
        },expectedReportKey);
    }

    if(state==='failed'){
        const uncertain=rawValue.failure?.uncertain===true;
        const targetState=uncertain?'reconciliation_required':'failed';
        return normalizedRecord({
            protocol:MAIL_OUTBOX_PROTOCOL,
            reportKey:expectedReportKey,
            serializedReport,
            state:targetState,
            createdAt:resolvedCreated,
            updatedAt:resolvedUpdated,
            firstAttemptAt:resolvedFirst,
            lastAttemptAt:resolvedLast,
            nextAttemptAt:null,
            attempts,
            result:recoverResultRecord(rawValue.result,targetState),
            failure:recoverFailureRecord(rawValue.failure,{
                defaultCode:uncertain?'MAIL_OUTBOX_RECONCILIATION_REQUIRED':'MAIL_DELIVERY_FAILED',
                retryable:false,
                uncertain,
                retryAfterSeconds:null,
                upgradeInterruptedCode:uncertain
            })
        },expectedReportKey);
    }

    return normalizedRecord({
        protocol:MAIL_OUTBOX_PROTOCOL,
        reportKey:expectedReportKey,
        serializedReport,
        state:'reconciliation_required',
        createdAt:resolvedCreated,
        updatedAt:resolvedUpdated,
        firstAttemptAt:resolvedFirst,
        lastAttemptAt:resolvedLast,
        nextAttemptAt:null,
        attempts,
        result:recoverResultRecord(rawValue.result,'reconciliation_required'),
        failure:recoverFailureRecord(rawValue.failure,{
            defaultCode:'MAIL_OUTBOX_RECONCILIATION_REQUIRED',
            retryable:false,
            uncertain:true,
            retryAfterSeconds:null,
            upgradeInterruptedCode:true
        })
    },expectedReportKey);
}

function deserializeExistingRecord(rawValue,expectedReportKey,fallbackNow){
    let candidate=rawValue;
    let parsedFromString=false;
    if(is.string(rawValue)){
        try{
            candidate=JSON.parse(rawValue);
        }catch(error){
            fail(
                'Mail outbox record contains invalid serialized JSON.',
                'MAIL_OUTBOX_RECORD_INVALID',
                Error,
                error
            );
        }
        parsedFromString=true;
    }
    try{
        return {
            record:normalizedRecord(candidate,expectedReportKey),
            repaired:parsedFromString
        };
    }catch(error){
        if(error?.code!=='MAIL_OUTBOX_RECORD_INVALID') throw error;
        return {
            record:recoverRecordFromObject(candidate,expectedReportKey,fallbackNow),
            repaired:true
        };
    }
}

function deliveryRequest(record,signal){
    const report=parseSerializedReport(record.serializedReport);
    return {
        report,
        reportKey:record.reportKey,
        serializedReport:record.serializedReport,
        signal
    };
}

function deliveryResult(value){
    if(!isPlainRecord(value)){
        fail(
            'Mail delivery returned an invalid result.',
            'MAIL_OUTBOX_DELIVERY_RESULT_INVALID'
        );
    }
    const result=normalizedResult(value,{invalidCode:'MAIL_OUTBOX_DELIVERY_RESULT_INVALID'});
    if(!result.requestId){
        fail('Mail delivery result has no valid requestId.','MAIL_OUTBOX_DELIVERY_RESULT_INVALID');
    }
    if(result.acceptanceAuthority!==null&&result.status!=='accepted'){
        fail('Mail delivery result has an invalid acceptance authority.','MAIL_OUTBOX_DELIVERY_RESULT_INVALID');
    }
    switch(result.status){
        case 'accepted':
            if(result.classification!==null&&result.classification!=='accepted'){
                fail('Accepted mail delivery has an invalid classification.','MAIL_OUTBOX_DELIVERY_RESULT_INVALID');
            }
            return {kind:'accepted',result,failure:null};
        case 'delivery_uncertain':
            if(result.classification!==null&&result.classification!=='ambiguous'){
                fail('Uncertain mail delivery has an invalid classification.','MAIL_OUTBOX_DELIVERY_RESULT_INVALID');
            }
            return {
                kind:'retry',
                result,
                failure:{
                    ...result,
                    code:result.providerCode||'MAIL_DELIVERY_UNCERTAIN',
                    statusCode:result.statusCode,
                    retryable:true,
                    uncertain:true,
                    retryAfterSeconds:result.retryAfterSeconds
                }
            };
        case 'retryable':
            if(result.classification!==null&&result.classification!=='retryable'){
                fail('Retryable mail delivery has an invalid classification.','MAIL_OUTBOX_DELIVERY_RESULT_INVALID');
            }
            return {
                kind:'retry',
                result,
                failure:{
                    ...result,
                    code:result.providerCode||'MAIL_DELIVERY_RETRYABLE',
                    statusCode:result.statusCode,
                    retryable:true,
                    uncertain:false,
                    retryAfterSeconds:result.retryAfterSeconds
                }
            };
        case 'permanently_rejected':
        case 'partially_accepted':
            if(result.classification!==null&&result.classification!=='permanent'){
                fail('Rejected mail delivery has an invalid classification.','MAIL_OUTBOX_DELIVERY_RESULT_INVALID');
            }
            return {
                kind:'failed',
                result,
                failure:{
                    ...result,
                    code:result.providerCode||(
                        result.status==='partially_accepted'
                            ?'MAIL_DELIVERY_PARTIALLY_ACCEPTED'
                            :'MAIL_DELIVERY_PERMANENTLY_REJECTED'
                    ),
                    statusCode:result.statusCode,
                    retryable:false,
                    uncertain:false,
                    retryAfterSeconds:null
                }
            };
        default:
            fail('Mail delivery returned an unsupported status.','MAIL_OUTBOX_DELIVERY_RESULT_INVALID');
    }
}

function deliveryFailure(error){
    const classification=safeString(error?.classification,SAFE_CODE_PATTERN);
    const cancelled=error?.name==='AbortError'
        ||error?.code==='MAIL_OUTBOX_ABORTED'
        ||error?.code==='MAIL_CANCELLED';
    const uncertain=cancelled||error?.uncertain===true||classification==='ambiguous';
    const retryable=uncertain||error?.retryable===true||classification==='retryable';
    const milliseconds=Number(error?.retryAfterMs);
    const seconds=retryAfterSeconds(
        error?.retryAfterSeconds??(
            is.finite(milliseconds)&&milliseconds>0
                ?Math.ceil(milliseconds/1000)
                :null
        )
    );
    const errorRecord=error&&is.object(error)&&!is.array(error)
        ?{...error}
        :{};
    return {
        kind:retryable?'retry':'failed',
        result:null,
        failure:{
            ...errorRecord,
            name:is.string(error?.name)?error.name:'Error',
            message:is.string(error?.message)?error.message:String(error??''),
            ...(is.string(error?.stack)?{stack:error.stack}:{}),
            code:is.string(error?.code)&&error.code?error.code:'MAIL_DELIVERY_FAILED',
            statusCode:safeStatusCode(error?.statusCode),
            retryable,
            uncertain,
            retryAfterSeconds:seconds
        }
    };
}

function abortError(signal){
    if(!signal?.aborted) return null;
    const error=new Error('Mail outbox operation was aborted.',{
        cause:signal.reason
    });
    error.name='AbortError';
    return coded(error,'MAIL_OUTBOX_ABORTED');
}

function throwIfAborted(signal){
    const error=abortError(signal);
    if(error) throw error;
}

function abortedDeliveryError(error,signal){
    if(!signal?.aborted
        &&error?.name!=='AbortError'
        &&error?.code!=='MAIL_OUTBOX_ABORTED'
        &&error?.code!=='MAIL_CANCELLED') return null;
    return abortError(signal)??coded(
        new Error('Mail outbox delivery was aborted.',{cause:error}),
        'MAIL_OUTBOX_ABORTED'
    );
}

function validateSignal(signal){
    if(signal===null||signal===undefined) return null;
    if(!is.object(signal)
        ||!is.boolean(signal.aborted)
        ||!is.function(signal.addEventListener)
        ||!is.function(signal.removeEventListener)){
        fail('Mail outbox signal must be an AbortSignal.','MAIL_OUTBOX_INVALID',TypeError);
    }
    return signal;
}

function waitForOutboxOperation(operation,signal){
    const normalizedSignal=validateSignal(signal);
    throwIfAborted(normalizedSignal);
    if(!normalizedSignal) return operation;
    return new Promise(function observeOutboxCallerAbort(resolve,reject){
        let settled=false;
        function finish(callback,value){
            if(settled) return;
            settled=true;
            normalizedSignal.removeEventListener('abort',handleAbort);
            callback(value);
        }
        function handleAbort(){
            try{
                throwIfAborted(normalizedSignal);
            }catch(error){
                finish(reject,error);
            }
        }
        normalizedSignal.addEventListener('abort',handleAbort,{once:true});
        Promise.resolve(operation).then(
            finish.bind(null,resolve),
            finish.bind(null,reject)
        );
        if(normalizedSignal.aborted) handleAbort();
    });
}

function drainReason(value){
    if(!is.string(value)||!/^[a-z][a-z0-9_-]*$/.test(value)){
        fail('Mail outbox drain reason is invalid.','MAIL_OUTBOX_INVALID',TypeError);
    }
    return value;
}

function terminalState(state){
    return state==='accepted'||state==='failed'||state==='reconciliation_required';
}

function summary(reason,online,records,attempted,invalidRecords){
    const counts={
        queued:0,
        sending:0,
        retry_wait:0,
        accepted:0,
        failed:0,
        reconciliation_required:0
    };
    for(const record of records) counts[record.state]+=1;
    return {
        reason,
        online,
        records:[...records],
        considered:records.length,
        attempted,
        invalidRecords:[...invalidRecords],
        invalidRecordCount:invalidRecords.length,
        pending:counts.queued+counts.sending+counts.retry_wait,
        states:counts
    };
}

class MailOutbox{
    #activeDrainOnline=null;
    #backgroundController=null;
    #clock;
    #committingWrite=false;
    #consecutiveDrainFailures=0;
    #deliver;
    #drainCoalesceMs;
    #drainCooldownUntil=null;
    #drainFailureCooldownMaxMs;
    #drainFailureCooldownMs;
    #drainLockName;
    #drainPromise=null;
    #earliestExpiryAt=null;
    #enqueuePromise=null;
    #focusHandler;
    #hasClientBackoffWork=false;
    #hasImmediateAttemptWork=false;
    #hasPendingWork=false;
    #hasScanned=false;
    #hasSendingWork=false;
    #isOnline;
    #invalidRecords=[];
    #knownEmpty=false;
    #lastAutoDrainAt=null;
    #lastAutoDrainOnline=false;
    #lastBackgroundError=null;
    #lastPruneAt=null;
    #lockManager;
    #lockName;
    #maxTerminalRecords;
    #nextAttemptDueAt=null;
    #onlineHandler;
    #onlineTarget;
    #onRecordCommitted;
    #pageshowHandler;
    #pendingOnlineDrain=false;
    #quarantineTable;
    #retryBackoffBaseMs;
    #retryBackoffMaxMs;
    #started=false;
    #storage;
    #table;
    #terminalMaxAgeMs;
    #terminalPruneIntervalMs;
    #unsubscribeStorageChanges=null;
    #visibilityHandler;
    #visibilityTarget;

    constructor({
        storage,
        deliver,
        clock=Date.now,
        drainCoalesceMs=DEFAULT_DRAIN_COALESCE_MS,
        drainFailureCooldownMs=DEFAULT_DRAIN_FAILURE_COOLDOWN_MS,
        drainFailureCooldownMaxMs=DEFAULT_DRAIN_FAILURE_COOLDOWN_MAX_MS,
        isOnline=function defaultOnlineStatus(){
            return globalThis.navigator?.onLine!==false;
        },
        lockManager=undefined,
        maxTerminalRecords=DEFAULT_MAX_TERMINAL_RECORDS,
        onlineTarget=is.function(globalThis.addEventListener)?globalThis:null,
        onRecordCommitted=null,
        quarantineTable=QUARANTINE_TABLE,
        retryBackoffBaseMs=DEFAULT_RETRY_BACKOFF_BASE_MS,
        retryBackoffMaxMs=DEFAULT_RETRY_BACKOFF_MAX_MS,
        table=MAIL_OUTBOX_TABLE,
        terminalMaxAgeMs=DEFAULT_TERMINAL_MAX_AGE_MS,
        terminalPruneIntervalMs=DEFAULT_TERMINAL_PRUNE_INTERVAL_MS,
        visibilityTarget=is.function(globalThis.document?.addEventListener)?globalThis.document:null
    }={}){
        if(!storage||!is.object(storage)){
            fail('Mail outbox storage is required.','MAIL_OUTBOX_STORAGE_UNAVAILABLE',TypeError);
        }
        for(const method of ['get','set','getAllKeys']){
            if(!is.function(storage[method])){
                fail(
                    `Mail outbox storage must provide ${method}().`,
                    'MAIL_OUTBOX_STORAGE_UNAVAILABLE',
                    TypeError
                );
            }
        }
        const resolvedLockManager=lockManager
            ??storage.lockManager
            ??globalThis.navigator?.locks;
        if(!resolvedLockManager||!is.function(resolvedLockManager.request)){
            fail(
                'Mail outbox requires a Web Locks compatible lock manager.',
                'MAIL_OUTBOX_LOCK_UNAVAILABLE',
                TypeError
            );
        }
        if(!is.function(deliver)){
            fail('Mail outbox deliver must be a function.','MAIL_OUTBOX_INVALID',TypeError);
        }
        if(!is.function(clock)||!is.function(isOnline)){
            fail('Mail outbox clock and isOnline hooks must be functions.','MAIL_OUTBOX_INVALID',TypeError);
        }
        if(!is.safeInteger(drainCoalesceMs)||drainCoalesceMs<0){
            fail('Mail outbox drainCoalesceMs must be a nonnegative safe integer.','MAIL_OUTBOX_INVALID',TypeError);
        }
        if(!is.safeInteger(retryBackoffBaseMs)||retryBackoffBaseMs<0
            ||!is.safeInteger(retryBackoffMaxMs)||retryBackoffMaxMs<retryBackoffBaseMs){
            fail('Mail outbox retry backoff bounds are invalid.','MAIL_OUTBOX_INVALID',TypeError);
        }
        if(!is.safeInteger(drainFailureCooldownMs)||drainFailureCooldownMs<0
            ||!is.safeInteger(drainFailureCooldownMaxMs)||drainFailureCooldownMaxMs<drainFailureCooldownMs){
            fail('Mail outbox drain failure cooldown bounds are invalid.','MAIL_OUTBOX_INVALID',TypeError);
        }
        if(!is.safeInteger(maxTerminalRecords)||maxTerminalRecords<0
            ||!is.safeInteger(terminalMaxAgeMs)||terminalMaxAgeMs<0
            ||!is.safeInteger(terminalPruneIntervalMs)||terminalPruneIntervalMs<0){
            fail('Mail outbox terminal retention bounds are invalid.','MAIL_OUTBOX_INVALID',TypeError);
        }
        if(onlineTarget!==null&&(
            !is.function(onlineTarget?.addEventListener)
            ||!is.function(onlineTarget?.removeEventListener)
        )){
            fail('Mail outbox onlineTarget must be an EventTarget.','MAIL_OUTBOX_INVALID',TypeError);
        }
        if(visibilityTarget!==null&&(
            !is.function(visibilityTarget?.addEventListener)
            ||!is.function(visibilityTarget?.removeEventListener)
        )){
            fail('Mail outbox visibilityTarget must be an EventTarget.','MAIL_OUTBOX_INVALID',TypeError);
        }
        if(onRecordCommitted!==null&&!is.function(onRecordCommitted)){
            fail(
                'Mail outbox onRecordCommitted must be a function.',
                'MAIL_OUTBOX_INVALID',
                TypeError
            );
        }
        if(!is.string(table)||!TABLE_PATTERN.test(table)){
            fail('Mail outbox table name is invalid.','MAIL_OUTBOX_INVALID',TypeError);
        }
        if(!is.string(quarantineTable)||!TABLE_PATTERN.test(quarantineTable)
            ||quarantineTable===table){
            fail('Mail outbox quarantine table name is invalid.','MAIL_OUTBOX_INVALID',TypeError);
        }
        this.#storage=storage;
        this.#deliver=deliver;
        this.#clock=clock;
        this.#drainCoalesceMs=drainCoalesceMs;
        this.#drainFailureCooldownMs=drainFailureCooldownMs;
        this.#drainFailureCooldownMaxMs=drainFailureCooldownMaxMs;
        this.#isOnline=isOnline;
        this.#lockManager=resolvedLockManager;
        this.#maxTerminalRecords=maxTerminalRecords;
        this.#onlineTarget=onlineTarget;
        this.#onRecordCommitted=onRecordCommitted;
        this.#quarantineTable=quarantineTable;
        this.#retryBackoffBaseMs=retryBackoffBaseMs;
        this.#retryBackoffMaxMs=retryBackoffMaxMs;
        this.#table=table;
        this.#terminalMaxAgeMs=terminalMaxAgeMs;
        this.#terminalPruneIntervalMs=terminalPruneIntervalMs;
        this.#visibilityTarget=visibilityTarget;
        this.#lockName=`arcane-mail-outbox:${encodeURIComponent(table)}`;
        this.#drainLockName=`${this.#lockName}:drain`;
        this.#onlineHandler=this.#handleTrigger.bind(this,'online');
        this.#focusHandler=this.#handleTrigger.bind(this,'focus');
        this.#pageshowHandler=this.#handlePageShow.bind(this);
        this.#visibilityHandler=this.#handleVisibilityChange.bind(this);
    }

    get started(){return this.#started;}
    get invalidRecords(){return this.#invalidRecords;}
    get lastBackgroundError(){return this.#lastBackgroundError;}
    get knownEmpty(){return this.#hasScanned&&this.#knownEmpty;}
    get hasPendingWork(){return !this.#hasScanned||this.#hasPendingWork;}

    async #ready(){
        try{
            if(this.#storage.readyPromise&&is.function(this.#storage.readyPromise.then)){
                await this.#storage.readyPromise;
            }
        }catch(error){
            fail('Mail outbox storage failed to become ready.','MAIL_OUTBOX_STORAGE_UNAVAILABLE',Error,error);
        }
    }

    #time(){
        return clockMilliseconds(this.#clock);
    }

    #online(){
        try{
            return this.#isOnline()===true;
        }catch(error){
            this.#lastBackgroundError=coded(
                new Error('Mail outbox online status check failed.',{cause:error}),
                'MAIL_OUTBOX_ONLINE_CHECK_FAILED'
            );
            return false;
        }
    }

    #notifyRecordCommitted(record){
        if(!this.#onRecordCommitted) return;
        try{
            const result=this.#onRecordCommitted(record);
            if(result&&is.function(result.then)){
                result.catch(reportMailOutboxObserverError);
            }
        }catch(error){
            reportMailOutboxObserverError(error);
        }
    }

    async #withExclusiveLock(lockName,operation,signal=null){
        let acquired=false;
        const options=signal
            ?{mode:'exclusive',signal}
            :{mode:'exclusive'};
        try{
            return await this.#lockManager.request(
                lockName,
                options,
                async function runMailOutboxTableMutation(lock){
                    if(!lock||lock.mode!=='exclusive'){
                        fail(
                            'Mail outbox could not acquire its exclusive table lock.',
                            'MAIL_OUTBOX_LOCK_UNAVAILABLE'
                        );
                    }
                    acquired=true;
                    return operation();
                }
            );
        }catch(error){
            if(!acquired&&signal?.aborted) throwIfAborted(signal);
            if(acquired||error?.code==='MAIL_OUTBOX_LOCK_UNAVAILABLE') throw error;
            fail(
                'Mail outbox table lock failed.',
                'MAIL_OUTBOX_LOCK_FAILED',
                Error,
                error
            );
        }
    }

    #withTableMutation(operation){
        return this.#withExclusiveLock(this.#lockName,operation);
    }

    #withDrainAuthority(operation,signal){
        return this.#withExclusiveLock(this.#drainLockName,operation,signal);
    }

    async #readRawFile(fileName){
        try{
            return await this.#storage.get(this.#table,fileName,true);
        }catch(error){
            if(error instanceof SyntaxError||error?.name==='SyntaxError'){
                fail(
                    'Mail outbox record contains invalid serialized JSON.',
                    'MAIL_OUTBOX_RECORD_INVALID',
                    Error,
                    error
                );
            }
            fail('Mail outbox could not read durable storage.','MAIL_OUTBOX_STORAGE_FAILED',Error,error);
        }
    }

    async #read(key,{tableLocked=false}={}){
        const value=await this.#readRawFile(recordFileName(key));
        if(value===null||value===undefined) return null;
        const {record,repaired}=deserializeExistingRecord(value,key,this.#time());
        if(repaired){
            return tableLocked
                ?this.#commitNormalizedRecord(record)
                :this.#write(record);
        }
        return record;
    }

    async #commitNormalizedRecord(normalized){
        this.#committingWrite=true;
        try{
            await this.#storage.set(
                this.#table,
                recordFileName(normalized.reportKey),
                normalized
            );
        }catch(error){
            fail('Mail outbox could not write durable storage.','MAIL_OUTBOX_STORAGE_FAILED',Error,error);
        }finally{
            this.#committingWrite=false;
        }
        if(!terminalState(normalized.state)){
            this.#knownEmpty=false;
            this.#hasPendingWork=true;
            if(normalized.state==='queued'||normalized.state==='sending'){
                this.#hasImmediateAttemptWork=true;
                if(normalized.state==='sending') this.#hasSendingWork=true;
                this.#lastAutoDrainAt=null;
            }else if(normalized.state==='retry_wait'
                &&!(normalized.failure?.retryAfterSeconds>0)){
                this.#hasClientBackoffWork=true;
            }
        }
        this.#notifyRecordCommitted(normalized);
        return normalized;
    }

    async #write(record){
        const normalized=normalizedRecord(record,record.reportKey);
        return this.#withTableMutation(
            this.#commitNormalizedRecord.bind(this,normalized)
        );
    }

    async #keys(){
        let keys;
        try{
            keys=await this.#storage.getAllKeys(this.#table);
        }catch(error){
            fail('Mail outbox could not list durable storage.','MAIL_OUTBOX_STORAGE_FAILED',Error,error);
        }
        if(!is.array(keys)){
            fail('Mail outbox storage returned an invalid key list.','MAIL_OUTBOX_STORAGE_FAILED');
        }
        return [...keys];
    }

    #updateWorkTracking(records,totalFiles){
        let hasPending=false;
        let hasSending=false;
        let hasImmediate=false;
        let hasClientBackoff=false;
        let nextAttemptDueAt=null;
        let earliestExpiryAt=null;
        for(const record of records){
            if(record.state==='queued'){
                hasPending=true;
                hasImmediate=true;
            }else if(record.state==='sending'){
                hasPending=true;
                hasSending=true;
                hasImmediate=true;
                const expiresAt=record.firstAttemptAt+MAIL_OUTBOX_IDEMPOTENCY_WINDOW_MS;
                if(earliestExpiryAt===null||expiresAt<earliestExpiryAt){
                    earliestExpiryAt=expiresAt;
                }
            }else if(record.state==='retry_wait'){
                hasPending=true;
                if(!(record.failure?.retryAfterSeconds>0)){
                    hasClientBackoff=true;
                }
                if(record.nextAttemptAt!==null&&(nextAttemptDueAt===null||record.nextAttemptAt<nextAttemptDueAt)){
                    nextAttemptDueAt=record.nextAttemptAt;
                }
                const expiresAt=record.firstAttemptAt+MAIL_OUTBOX_IDEMPOTENCY_WINDOW_MS;
                if(earliestExpiryAt===null||expiresAt<earliestExpiryAt){
                    earliestExpiryAt=expiresAt;
                }
            }
        }
        this.#hasScanned=true;
        this.#knownEmpty=totalFiles===0;
        this.#hasPendingWork=hasPending;
        this.#hasSendingWork=hasSending;
        this.#hasImmediateAttemptWork=hasImmediate;
        this.#hasClientBackoffWork=hasClientBackoff;
        this.#nextAttemptDueAt=nextAttemptDueAt;
        this.#earliestExpiryAt=earliestExpiryAt;
    }

    #retryBackoffMs(attempts){
        if(this.#retryBackoffBaseMs===0) return 0;
        const exponent=Math.min(20,Math.max(0,attempts-1));
        return Math.min(this.#retryBackoffMaxMs,this.#retryBackoffBaseMs*(2**exponent));
    }

    #drainFailureCooldownMsFor(consecutiveFailures){
        if(this.#drainFailureCooldownMs===0||consecutiveFailures<1) return 0;
        const exponent=Math.min(20,Math.max(0,consecutiveFailures-1));
        return Math.min(
            this.#drainFailureCooldownMaxMs,
            this.#drainFailureCooldownMs*(2**exponent)
        );
    }

    #inDrainFailureCooldown(now){
        if(this.#drainCooldownUntil===null) return false;
        if(now<this.#drainCooldownUntil) return true;
        this.#drainCooldownUntil=null;
        return false;
    }

    invalidateScanCache(){
        this.#hasScanned=false;
        this.#knownEmpty=false;
        this.#hasPendingWork=true;
        this.#lastAutoDrainAt=null;
    }

    async #inventory({tableLocked=false}={}){
        const keys=await this.#keys();
        const records=[];
        const invalidRecords=[];
        let totalFiles=keys.length;
        for(const fileName of keys){
            try{
                const key=reportKeyFromFileName(fileName);
                const value=await this.#readRawFile(fileName);
                if(value===null||value===undefined){
                    const currentKeys=await this.#keys();
                    if(!currentKeys.includes(fileName)){
                        totalFiles=Math.max(0,totalFiles-1);
                        continue;
                    }
                }
                const {record,repaired}=deserializeExistingRecord(value,key,this.#time());
                const committed=repaired
                    ?(tableLocked
                        ?await this.#commitNormalizedRecord(record)
                        :await this.#write(record))
                    :record;
                records.push(committed);
            }catch(error){
                if(!structuralRecordError(error)) throw error;
                invalidRecords.push(invalidRecordMetadata(fileName,error));
            }
        }
        records.sort(function sortMailOutboxRecords(left,right){
            return left.createdAt-right.createdAt||left.reportKey.localeCompare(right.reportKey,'en');
        });
        const inventory={
            records,
            invalidRecords,
            totalFiles,
            scannedFiles:keys.length
        };
        this.#invalidRecords=inventory.invalidRecords;
        this.#updateWorkTracking(records,totalFiles);
        return inventory;
    }

    #assertInvalidTarget(fileName,inventory){
        if(!is.string(fileName)||!fileName){
            fail('Mail outbox invalid-record filename is required.','MAIL_OUTBOX_INVALID',TypeError);
        }
        const target=inventory.invalidRecords.find(
            function findInvalidRecord(record){return record.fileName===fileName;}
        );
        if(!target){
            fail(
                'Mail outbox invalid record was not found in the inventory.',
                'MAIL_OUTBOX_INVALID_RECORD_NOT_FOUND'
            );
        }
        return target;
    }

    async #inspectInvalidFile(fileName){
        const keys=await this.#keys();
        if(!keys.includes(fileName)){
            fail(
                'Mail outbox invalid record no longer exists.',
                'MAIL_OUTBOX_INVALID_RECORD_NOT_FOUND'
            );
        }
        let value;
        try{
            value=await this.#readRawFile(fileName);
        }catch(error){
            if(!structuralRecordError(error)) throw error;
            return {
                metadata:invalidRecordMetadata(fileName,error),
                value:{
                    unreadableSyntaxError:error.cause?.message||error.message
                }
            };
        }
        try{
            const key=reportKeyFromFileName(fileName);
            deserializeExistingRecord(value,key,this.#time());
        }catch(error){
            if(!structuralRecordError(error)) throw error;
            return {
                metadata:invalidRecordMetadata(fileName,error),
                value
            };
        }
        fail(
            'Mail outbox invalid record changed before maintenance.',
            'MAIL_OUTBOX_INVALID_RECORD_CHANGED'
        );
    }

    #assertDeleteAvailable(){
        if(!is.function(this.#storage.delete)){
            fail(
                'Mail outbox storage does not support invalid-record deletion.',
                'MAIL_OUTBOX_DELETE_UNAVAILABLE'
            );
        }
    }

    async #deleteInvalidFile(fileName){
        this.#assertDeleteAvailable();
        this.#committingWrite=true;
        try{
            await this.#storage.delete(this.#table,fileName);
        }catch(error){
            fail(
                'Mail outbox could not delete an invalid durable record.',
                'MAIL_OUTBOX_STORAGE_FAILED',
                Error,
                error
            );
        }finally{
            this.#committingWrite=false;
        }
    }

    async #deleteRecordFile(fileName){
        this.#assertDeleteAvailable();
        this.#committingWrite=true;
        try{
            await this.#storage.delete(this.#table,fileName);
        }catch(error){
            fail(
                'Mail outbox could not delete a durable record.',
                'MAIL_OUTBOX_STORAGE_FAILED',
                Error,
                error
            );
        }finally{
            this.#committingWrite=false;
        }
    }

    async #pruneTerminalRecordsLocked(candidateKeys,now,signal){
        const deletedKeys=new Set();
        for(const key of candidateKeys){
            throwIfAborted(signal);
            const current=await this.#read(key,{tableLocked:true});
            if(!current){
                deletedKeys.add(key);
                continue;
            }
            if(!terminalState(current.state)){
                continue;
            }
            await this.#deleteRecordFile(recordFileName(key));
            deletedKeys.add(key);
        }
        return deletedKeys;
    }

    async #pruneTerminalRecords(records,now,signal){
        if(!is.function(this.#storage.delete)){
            return {prunedCount:0,remainingRecords:records};
        }
        if(this.#lastPruneAt!==null&&now>=this.#lastPruneAt
            &&(now-this.#lastPruneAt)<this.#terminalPruneIntervalMs){
            return {prunedCount:0,remainingRecords:records};
        }
        const terminalRecords=records.filter(function isTerminalRecord(record){
            return terminalState(record.state);
        });
        this.#lastPruneAt=now;
        if(terminalRecords.length===0){
            return {prunedCount:0,remainingRecords:records};
        }
        const toPruneKeys=new Set();
        const survivingTerminal=[];
        for(const record of terminalRecords){
            const age=now-record.updatedAt;
            if(age>=this.#terminalMaxAgeMs){
                toPruneKeys.add(record.reportKey);
            }else{
                survivingTerminal.push(record);
            }
        }
        if(survivingTerminal.length>this.#maxTerminalRecords){
            survivingTerminal.sort(function sortTerminalRecordsForPruning(left,right){
                return left.updatedAt-right.updatedAt
                    ||left.createdAt-right.createdAt
                    ||left.reportKey.localeCompare(right.reportKey,'en');
            });
            const excess=survivingTerminal.length-this.#maxTerminalRecords;
            for(let index=0;index<excess;index+=1){
                toPruneKeys.add(survivingTerminal[index].reportKey);
            }
        }
        if(toPruneKeys.size===0){
            return {prunedCount:0,remainingRecords:records};
        }
        try{
            const deletedKeys=await this.#withTableMutation(
                this.#pruneTerminalRecordsLocked.bind(this,toPruneKeys,now,signal)
            );
            if(deletedKeys.size===0){
                return {prunedCount:0,remainingRecords:records};
            }
            const remainingRecords=records.filter(function keepUnprunedRecord(record){
                return !deletedKeys.has(record.reportKey);
            });
            return {prunedCount:deletedKeys.size,remainingRecords};
        }catch(error){
            if(error?.name==='AbortError'||error?.code==='MAIL_OUTBOX_ABORTED'){
                throw error;
            }
            this.#lastBackgroundError=error;
            return {prunedCount:0,remainingRecords:records};
        }
    }

    async #deleteConfirmedInvalid(target){
        const current=await this.#inspectInvalidFile(target.fileName);
        await this.#deleteInvalidFile(current.metadata.fileName);
        await this.#inventory({tableLocked:true});
        return {...current.metadata,deleted:true};
    }

    async #repairConfirmedInvalid(target,replacement){
        const current=await this.#inspectInvalidFile(target.fileName);
        if(!current.metadata.repairable){
            fail(
                'Mail outbox invalid filename cannot be repaired in place.',
                'MAIL_OUTBOX_INVALID_RECORD_NOT_REPAIRABLE'
            );
        }
        const key=reportKeyFromFileName(current.metadata.fileName);
        const repaired=normalizedRecord(replacement,key);
        const committed=await this.#commitNormalizedRecord(repaired);
        await this.#inventory({tableLocked:true});
        return committed;
    }

    async #quarantineConfirmedInvalid(target){
        const current=await this.#inspectInvalidFile(target.fileName);
        const snapshot=quarantineSnapshot(current.value);
        if(snapshot===null){
            fail(
                'Mail outbox cannot capture the invalid record for quarantine.',
                'MAIL_OUTBOX_QUARANTINE_SNAPSHOT_UNAVAILABLE'
            );
        }
        const entry={
            protocol:QUARANTINE_PROTOCOL,
            sourceTable:this.#table,
            sourceFileName:current.metadata.fileName,
            quarantinedAt:this.#time(),
            reasonCode:current.metadata.code,
            serializedValue:snapshot
        };
        try{
            await this.#storage.set(
                this.#quarantineTable,
                current.metadata.fileName,
                entry
            );
        }catch(error){
            fail(
                'Mail outbox could not quarantine an invalid durable record.',
                'MAIL_OUTBOX_STORAGE_FAILED',
                Error,
                error
            );
        }
        await this.#deleteInvalidFile(current.metadata.fileName);
        return {...current.metadata,quarantined:true};
    }

    async get(key){
        await this.#ready();
        return this.#read(reportKey(key));
    }

    async list(){
        await this.#ready();
        return (await this.#inventory()).records;
    }

    async audit(){
        await this.#ready();
        return this.#inventory();
    }

    async deleteInvalid(fileName){
        await this.#ready();
        const inventory=await this.#inventory();
        const target=this.#assertInvalidTarget(fileName,inventory);
        return this.#withTableMutation(
            this.#deleteConfirmedInvalid.bind(this,target)
        );
    }

    async repairInvalid(fileName,replacement){
        await this.#ready();
        const inventory=await this.#inventory();
        const target=this.#assertInvalidTarget(fileName,inventory);
        if(!target.repairable){
            fail(
                'Mail outbox invalid filename cannot be repaired in place.',
                'MAIL_OUTBOX_INVALID_RECORD_NOT_REPAIRABLE'
            );
        }
        return this.#withTableMutation(
            this.#repairConfirmedInvalid.bind(this,target,replacement)
        );
    }

    async quarantineInvalid(){
        await this.#ready();
        this.#assertDeleteAvailable();
        const inventory=await this.#inventory();
        const targets=inventory.invalidRecords;
        const quarantined=[];
        for(const target of targets){
            const result=await this.#withTableMutation(
                this.#quarantineConfirmedInvalid.bind(this,target)
            );
            quarantined.push(result);
        }
        const remaining=await this.#inventory();
        return {
            quarantined,
            remainingInvalidRecords:remaining.invalidRecords.length
        };
    }

    async #persistEnqueueLocked({serializedReport,key,signal}){
        throwIfAborted(signal);
        const existing=await this.#read(key,{tableLocked:true});
        if(existing){
            if(existing.serializedReport!==serializedReport){
                fail(
                    'Mail outbox reportKey is already bound to a different serialized report.',
                    'MAIL_OUTBOX_IDEMPOTENCY_CONFLICT'
                );
            }
            return existing;
        }
        const now=this.#time();
        const queued=normalizedRecord({
            protocol:MAIL_OUTBOX_PROTOCOL,
            reportKey:key,
            serializedReport,
            state:'queued',
            createdAt:now,
            updatedAt:now,
            firstAttemptAt:null,
            lastAttemptAt:null,
            nextAttemptAt:null,
            attempts:0,
            result:null,
            failure:null
        },key);
        return this.#commitNormalizedRecord(queued);
    }

    async #persistEnqueue(request){
        throwIfAborted(request.signal);
        await this.#ready();
        throwIfAborted(request.signal);
        return this.#withTableMutation(
            this.#persistEnqueueLocked.bind(this,request)
        );
    }

    async enqueue({report,reportKey:key}={}, {attempt=true,urgent=false,signal=null}={}){
        if(!is.boolean(attempt)){
            fail('Mail outbox attempt must be boolean.','MAIL_OUTBOX_INVALID',TypeError);
        }
        if(!is.boolean(urgent)){
            fail('Mail outbox urgent must be boolean.','MAIL_OUTBOX_INVALID',TypeError);
        }
        const resolvedSignal=validateSignal(signal);
        throwIfAborted(resolvedSignal);
        const normalizedKey=reportKey(key);
        const serializedReport=serializeReport(report);
        const previous=this.#enqueuePromise;
        const operation=(previous??Promise.resolve()).catch(
            function ignorePriorEnqueueFailure(){}
        ).then(
            this.#persistEnqueue.bind(this,{
                serializedReport,
                key:normalizedKey,
                signal:resolvedSignal
            })
        );
        this.#enqueuePromise=operation;
        let persisted;
        try{
            persisted=await operation;
        }finally{
            if(this.#enqueuePromise===operation) this.#enqueuePromise=null;
        }
        if(!attempt||terminalState(persisted.state)) return persisted;
        if(!urgent&&this.#inDrainFailureCooldown(this.#time())) return persisted;
        const activeDrain=this.#drainPromise;
        await this.drain({reason:'enqueue',urgent,signal:resolvedSignal});
        let current=await this.#read(normalizedKey);
        if(activeDrain&&current?.state==='queued'
            &&(urgent||!this.#inDrainFailureCooldown(this.#time()))){
            await this.drain({reason:'enqueue',urgent,signal:resolvedSignal});
            current=await this.#read(normalizedKey);
        }
        return current;
    }

    async #recoverSending(record,now){
        const expiresAt=record.firstAttemptAt+MAIL_OUTBOX_IDEMPOTENCY_WINDOW_MS;
        const requestedAt=now+this.#retryBackoffMs(record.attempts);
        if(now>=expiresAt||requestedAt>=expiresAt){
            return this.#write(updatedRecord(record,{
                state:'reconciliation_required',
                updatedAt:Math.max(now,record.updatedAt),
                nextAttemptAt:null,
                failure:{
                    code:'MAIL_OUTBOX_RECONCILIATION_REQUIRED',
                    statusCode:null,
                    retryable:false,
                    uncertain:true,
                    retryAfterSeconds:null
                }
            }));
        }
        return this.#write(updatedRecord(record,{
            state:'retry_wait',
            updatedAt:Math.max(now,record.updatedAt),
            nextAttemptAt:requestedAt,
            failure:{
                code:'MAIL_OUTBOX_INTERRUPTED_ATTEMPT',
                statusCode:null,
                retryable:true,
                uncertain:true,
                retryAfterSeconds:null
            }
        }));
    }

    async #expireRetry(record,now){
        if(record.firstAttemptAt===null){
            fail('Retrying mail outbox record has no first attempt time.','MAIL_OUTBOX_RECORD_INVALID');
        }
        const expiresAt=record.firstAttemptAt+MAIL_OUTBOX_IDEMPOTENCY_WINDOW_MS;
        if(now<expiresAt) return record;
        const uncertain=record.failure?.uncertain===true;
        return this.#write(updatedRecord(record,{
            state:uncertain?'reconciliation_required':'failed',
            updatedAt:Math.max(now,record.updatedAt),
            nextAttemptAt:null,
            failure:{
                code:uncertain
                    ?'MAIL_OUTBOX_RECONCILIATION_REQUIRED'
                    :'MAIL_OUTBOX_RETRY_WINDOW_EXPIRED',
                statusCode:record.failure?.statusCode??null,
                retryable:false,
                uncertain,
                retryAfterSeconds:null
            }
        }));
    }

    async #recordRetry(record,outcome,now){
        const expiresAt=record.firstAttemptAt+MAIL_OUTBOX_IDEMPOTENCY_WINDOW_MS;
        const explicitSeconds=outcome.failure.retryAfterSeconds;
        const delayMs=explicitSeconds!==null&&explicitSeconds>0
            ?explicitSeconds*1000
            :this.#retryBackoffMs(record.attempts);
        const requestedAt=now+delayMs;
        if(now>=expiresAt||requestedAt>=expiresAt){
            const uncertain=outcome.failure.uncertain;
            return this.#write(updatedRecord(record,{
                state:uncertain?'reconciliation_required':'failed',
                updatedAt:Math.max(now,record.updatedAt),
                nextAttemptAt:null,
                result:outcome.result,
                failure:{
                    ...outcome.failure,
                    code:uncertain
                        ?'MAIL_OUTBOX_RECONCILIATION_REQUIRED'
                        :'MAIL_OUTBOX_RETRY_WINDOW_EXPIRED',
                    retryable:false,
                    retryAfterSeconds:null
                }
            }));
        }
        return this.#write(updatedRecord(record,{
            state:'retry_wait',
            updatedAt:Math.max(now,record.updatedAt),
            nextAttemptAt:requestedAt,
            result:outcome.result,
            failure:outcome.failure
        }));
    }

    async #attempt(record,signal){
        throwIfAborted(signal);
        const startedAt=Math.max(this.#time(),record.updatedAt);
        const firstAttemptAt=record.firstAttemptAt??startedAt;
        if(startedAt>=firstAttemptAt+MAIL_OUTBOX_IDEMPOTENCY_WINDOW_MS){
            return this.#expireRetry(record,startedAt);
        }
        const sending=await this.#write(updatedRecord(record,{
            state:'sending',
            updatedAt:startedAt,
            firstAttemptAt,
            lastAttemptAt:startedAt,
            nextAttemptAt:null,
            attempts:record.attempts+1,
            result:null,
            failure:null
        }));
        if(signal?.aborted){
            await this.#write(updatedRecord(record,{
                updatedAt:Math.max(this.#time(),sending.updatedAt)
            }));
            throwIfAborted(signal);
        }
        let outcome;
        let deliveryError=null;
        try{
            const value=await this.#deliver(deliveryRequest(sending,signal));
            outcome=deliveryResult(value);
        }catch(error){
            deliveryError=error;
            outcome=deliveryFailure(error);
        }
        const completedAt=Math.max(this.#time(),sending.updatedAt);
        let committed;
        if(outcome.kind==='accepted'){
            committed=await this.#write(updatedRecord(sending,{
                state:'accepted',
                updatedAt:completedAt,
                nextAttemptAt:null,
                result:outcome.result,
                failure:null
            }));
        }else if(outcome.kind==='retry'){
            committed=await this.#recordRetry(sending,outcome,completedAt);
        }else{
            committed=await this.#write(updatedRecord(sending,{
                state:'failed',
                updatedAt:completedAt,
                nextAttemptAt:null,
                result:outcome.result,
                failure:outcome.failure
            }));
        }
        const cancellation=deliveryError
            ?abortedDeliveryError(deliveryError,signal)
            :null;
        if(cancellation) throw cancellation;
        return committed;
    }

    async #performDrain({reason,force=undefined,urgent=false,signal}){
        await this.#ready();
        throwIfAborted(signal);
        const inventory=await this.#inventory();
        const records=[...inventory.records];
        const invalidRecords=inventory.invalidRecords;
        let totalFiles=inventory.totalFiles;
        let attempted=0;
        let drainFailed=false;
        let maxRetryAfterMs=0;
        const online=this.#online();
        this.#activeDrainOnline=online;
        const isManualBypass=reason==='manual'&&force!==false;
        const isForceBypass=force===true;
        const isOnlineBypass=reason==='online'&&online;
        const isUrgentBypass=urgent===true;
        const bypassCooldown=isForceBypass||isManualBypass||isOnlineBypass||isUrgentBypass;
        let cooldownStopped=false;
        try{
            for(let index=0;index<records.length;index+=1){
                throwIfAborted(signal);
                let record=records[index];
                const now=Math.max(this.#time(),record.updatedAt);
                if(record.state==='sending'){
                    record=await this.#recoverSending(record,now);
                    records[index]=record;
                }
                if(record.state==='retry_wait'){
                    record=await this.#expireRetry(record,now);
                    records[index]=record;
                }
                if(terminalState(record.state)) continue;
                if(record.state==='retry_wait'&&record.nextAttemptAt!==null&&record.nextAttemptAt>now){
                    const hasExplicitRetryAfter=record.failure?.retryAfterSeconds!==null
                        &&record.failure?.retryAfterSeconds>0;
                    const bypassBackoff=isForceBypass
                        ||(!hasExplicitRetryAfter&&(
                            isManualBypass
                            ||isOnlineBypass
                            ||(isUrgentBypass&&reason!=='enqueue')
                        ));
                    if(!bypassBackoff){
                        continue;
                    }
                }
                if(!online||!this.#online()) continue;
                if(cooldownStopped||(!bypassCooldown&&this.#inDrainFailureCooldown(now))){
                    continue;
                }
                record=await this.#attempt(record,signal);
                records[index]=record;
                attempted+=1;
                if(record.state==='accepted'){
                    this.#consecutiveDrainFailures=0;
                    this.#drainCooldownUntil=null;
                }else if(record.state==='retry_wait'){
                    drainFailed=true;
                    const retrySeconds=record.failure?.retryAfterSeconds;
                    if(retrySeconds!==null&&retrySeconds>0){
                        maxRetryAfterMs=Math.max(maxRetryAfterMs,retrySeconds*1000);
                    }
                    if(!isForceBypass&&!(isUrgentBypass&&reason!=='enqueue')){
                        cooldownStopped=true;
                    }
                }
            }
            if(drainFailed){
                const failureTime=this.#time();
                this.#consecutiveDrainFailures+=1;
                const backoffCooldown=this.#drainFailureCooldownMsFor(this.#consecutiveDrainFailures);
                const cooldownMs=maxRetryAfterMs>0
                    ?Math.max(backoffCooldown,Math.min(this.#drainFailureCooldownMaxMs,maxRetryAfterMs))
                    :backoffCooldown;
                this.#drainCooldownUntil=cooldownMs>0?failureTime+cooldownMs:null;
            }
            const drainSummary=summary(reason,online,records,attempted,invalidRecords);
            const pruneResult=await this.#pruneTerminalRecords(records,this.#time(),signal);
            records.splice(0,records.length,...pruneResult.remainingRecords);
            totalFiles=Math.max(0,totalFiles-pruneResult.prunedCount);
            return drainSummary;
        }finally{
            this.#updateWorkTracking(records,totalFiles);
        }
    }

    async drain({reason='manual',force=undefined,urgent=false,signal=null}={}){
        const normalizedReason=drainReason(reason);
        if(force!==undefined&&!is.boolean(force)){
            fail('Mail outbox force must be boolean.','MAIL_OUTBOX_INVALID',TypeError);
        }
        if(!is.boolean(urgent)){
            fail('Mail outbox urgent must be boolean.','MAIL_OUTBOX_INVALID',TypeError);
        }
        const normalizedSignal=validateSignal(signal);
        throwIfAborted(normalizedSignal);
        if(this.#drainPromise){
            return waitForOutboxOperation(this.#drainPromise,normalizedSignal);
        }
        this.#activeDrainOnline=this.#online();
        const operation=this.#withDrainAuthority(
            this.#performDrain.bind(this,{
                reason:normalizedReason,
                force,
                urgent,
                signal:normalizedSignal
            }),
            normalizedSignal
        );
        this.#drainPromise=operation;
        try{
            return await operation;
        }finally{
            if(this.#drainPromise===operation){
                this.#drainPromise=null;
                this.#activeDrainOnline=null;
            }
        }
    }

    #shouldTriggerBackgroundDrain(reason,{force=false,urgent=false}={}){
        if(!this.#started) return false;
        const now=this.#time();
        const online=this.#online();
        if(this.#drainPromise){
            if(reason==='online'&&online&&this.#activeDrainOnline===false){
                this.#pendingOnlineDrain=true;
            }
            return false;
        }
        if(!force&&!urgent&&reason!=='online'&&this.#inDrainFailureCooldown(now)){
            if(!this.#hasSendingWork&&(this.#earliestExpiryAt===null||now<this.#earliestExpiryAt)){
                return false;
            }
        }
        if(this.#hasScanned){
            if(!this.#hasPendingWork){
                return false;
            }
            if(!online&&!this.#hasSendingWork
                &&(this.#earliestExpiryAt===null||now<this.#earliestExpiryAt)){
                return false;
            }
            const onlineBypassDue=reason==='online'&&online&&this.#hasClientBackoffWork;
            if(!this.#hasImmediateAttemptWork
                &&!onlineBypassDue
                &&(this.#nextAttemptDueAt===null||now<this.#nextAttemptDueAt)
                &&(this.#earliestExpiryAt===null||now<this.#earliestExpiryAt)){
                return false;
            }
        }
        if(!force&&!urgent&&this.#lastAutoDrainAt!==null){
            const elapsed=now-this.#lastAutoDrainAt;
            if(elapsed>=0&&elapsed<this.#drainCoalesceMs&&this.#lastAutoDrainOnline===online){
                return false;
            }
        }
        return true;
    }

    async drainIfNeeded({reason='online',force=undefined,urgent=false,signal=null,persisted=false}={}){
        const normalizedReason=drainReason(reason);
        if(force!==undefined&&!is.boolean(force)){
            fail('Mail outbox force must be boolean.','MAIL_OUTBOX_INVALID',TypeError);
        }
        if(!is.boolean(urgent)){
            fail('Mail outbox urgent must be boolean.','MAIL_OUTBOX_INVALID',TypeError);
        }
        const normalizedSignal=validateSignal(signal);
        throwIfAborted(normalizedSignal);
        if(persisted){
            this.invalidateScanCache();
        }
        if(!this.#shouldTriggerBackgroundDrain(normalizedReason,{force:force===true,urgent})){
            if(this.#pendingOnlineDrain){
                if(this.#drainPromise){
                    await waitForOutboxOperation(this.#drainPromise,normalizedSignal);
                }
                if(this.#pendingOnlineDrain&&this.#started){
                    this.#pendingOnlineDrain=false;
                    const followUpOnline=this.#online();
                    this.#lastAutoDrainAt=this.#time();
                    this.#lastAutoDrainOnline=followUpOnline;
                    const followUp=await this.drain({reason:'online',signal:normalizedSignal});
                    this.#lastAutoDrainAt=this.#time();
                    this.#lastAutoDrainOnline=followUp.online;
                    return followUp;
                }
            }
            return null;
        }
        this.#lastAutoDrainAt=this.#time();
        this.#lastAutoDrainOnline=this.#online();
        const result=await this.drain({reason:normalizedReason,force,urgent,signal:normalizedSignal});
        this.#lastAutoDrainAt=this.#time();
        this.#lastAutoDrainOnline=result.online;
        if(this.#pendingOnlineDrain&&this.#started&&!normalizedSignal?.aborted){
            this.#pendingOnlineDrain=false;
            const followUpOnline=this.#online();
            this.#lastAutoDrainAt=this.#time();
            this.#lastAutoDrainOnline=followUpOnline;
            const followUp=await this.drain({reason:'online',signal:normalizedSignal});
            this.#lastAutoDrainAt=this.#time();
            this.#lastAutoDrainOnline=followUp.online;
            return followUp;
        }
        return result;
    }

    async #runBackgroundDrain(reason,persisted=false){
        if(persisted) this.invalidateScanCache();
        if(this.#backgroundController){
            this.#shouldTriggerBackgroundDrain(reason);
            return;
        }
        if(!this.#shouldTriggerBackgroundDrain(reason)&&!this.#pendingOnlineDrain) return;
        const controller=new AbortController();
        this.#backgroundController=controller;
        try{
            await this.drainIfNeeded({reason,signal:controller.signal});
            this.#lastBackgroundError=null;
        }catch(error){
            if(error?.name!=='AbortError'&&error?.code!=='MAIL_OUTBOX_ABORTED'){
                this.#lastBackgroundError=error;
            }
        }finally{
            if(this.#backgroundController===controller) this.#backgroundController=null;
        }
    }

    #handleTrigger(reason){
        void this.#runBackgroundDrain(reason);
    }

    #handlePageShow(event){
        if(!event?.persisted) return;
        void this.#runBackgroundDrain('pageshow',true);
    }

    #handleVisibilityChange(){
        const visibilityState=this.#visibilityTarget?.visibilityState;
        if(is.string(visibilityState)&&visibilityState!=='visible') return;
        void this.#runBackgroundDrain('visibilitychange');
    }

    #subscribeStorageChanges(){
        if(this.#unsubscribeStorageChanges||!is.function(this.#storage.subscribeChanges)) return;
        const outbox=this;
        this.#unsubscribeStorageChanges=this.#storage.subscribeChanges(function handleStorageChange(event){
            if(outbox.#committingWrite) return;
            const detail=event?.detail??event;
            if(!detail) return;
            if(detail.tableName!==outbox.#table&&detail.directoryName!==outbox.#table) return;
            if(detail.action==='write'||detail.action==='append'||detail.action==='table-delete'){
                outbox.invalidateScanCache();
            }
        });
    }

    async start({signal=null}={}){
        const normalizedSignal=validateSignal(signal);
        throwIfAborted(normalizedSignal);
        if(!this.#started){
            this.#onlineTarget?.addEventListener('online',this.#onlineHandler);
            this.#onlineTarget?.addEventListener('focus',this.#focusHandler);
            this.#onlineTarget?.addEventListener('pageshow',this.#pageshowHandler);
            this.#visibilityTarget?.addEventListener('visibilitychange',this.#visibilityHandler);
            this.#subscribeStorageChanges();
            this.#started=true;
        }
        return this.drain({reason:'startup',signal:normalizedSignal});
    }

    stop(){
        this.#pendingOnlineDrain=false;
        this.#backgroundController?.abort(new Error('Mail outbox online drain was stopped.'));
        if(this.#started){
            this.#onlineTarget?.removeEventListener('online',this.#onlineHandler);
            this.#onlineTarget?.removeEventListener('focus',this.#focusHandler);
            this.#onlineTarget?.removeEventListener('pageshow',this.#pageshowHandler);
            this.#visibilityTarget?.removeEventListener('visibilitychange',this.#visibilityHandler);
            this.#unsubscribeStorageChanges?.();
            this.#unsubscribeStorageChanges=null;
            this.#started=false;
        }
        return this;
    }
}

function createMailOutbox(options){
    return new MailOutbox(options);
}

export {MailOutbox,createMailOutbox};
export default MailOutbox;

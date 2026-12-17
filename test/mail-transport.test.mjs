import assert from 'node:assert/strict';
import test from '../src/testing.mjs';
import {
    MailTransportError,
    sendMailReport,
    serializeMailReport,
} from '../runtime/arcane/modules/MailTransport.mjs';

const REPORT_KEY='mail-00000000-0000-4000-8000-000000000001.json';

function jsonResponse(body,{headers={},status=202}={}){
    return new Response(JSON.stringify(body),{
        status,
        headers:{'content-type':'application/json',...headers},
    });
}

function baseRequest(overrides={}){
    return {
        appName:'BOSS',
        subscriptionKey:'synthetic-subscription-key',
        endpoint:'https://app.example.test/v1/mail',
        report:{subject:'Synthetic test',text:'No external delivery.',to:['test@example.com'],type:'report'},
        reportKey:REPORT_KEY,
        requestTimeout:5_000,
        ...overrides,
    };
}

test('MailTransport sends the exact serialized body with subscription authentication and provider identity',async function acceptedMailTransport(){
    const report=baseRequest().report;
    const reportKey='report/key with spaces';
    const serializedReport=serializeMailReport(report);
    let observed;
    const result=await sendMailReport(baseRequest({
        report,
        reportKey,
        serializedReport,
        fetchImpl:async function captureMailRequest(url,options){
            observed={url,options};
            return jsonResponse({
                requestId:'00000000-0000-4000-8000-000000000002',
                status:'accepted',
                accepted:1,
                rejected:0,
                providerId:'provider/id accepted',
            });
        },
    }));

    assert.equal(observed.url,'https://app.example.test/v1/mail');
    assert.equal(observed.options.body,serializedReport);
    assert.equal(observed.options.headers['Idempotency-Key'],reportKey);
    assert.equal(observed.options.headers['X-Mail-App'],'BOSS');
    assert.equal(observed.options.headers.Authorization,'Bearer synthetic-subscription-key');
    assert.equal(Object.hasOwn(observed.options.headers,'X-Mail-Key'),false);
    assert.equal(result.sent,true);
    assert.equal(result.uncertain,false);
    assert.equal(result.providerId,'provider/id accepted');
});

test('MailTransport rejects a changed report paired with its stored serialized body',async function changedMailPayload(){
    const report=baseRequest().report;
    const serializedReport=serializeMailReport(report);
    await assert.rejects(
        sendMailReport(baseRequest({
            report:{...report,subject:'Changed'},
            serializedReport,
            fetchImpl:async function unreachableFetch(){
                throw new Error('fetch must not run');
            },
        })),
        /does not match its stored serialized request body/u
    );
});

test('MailTransport distinguishes permanent and retryable idempotency conflicts',async function idempotencyConflicts(){
    await assert.rejects(
        sendMailReport(baseRequest({
            subscriptionKey:'',
            fetchImpl:async function changedPayloadConflict(url,options){
                assert.equal(Object.hasOwn(options.headers,'Authorization'),false);
                return jsonResponse({error:{code:'invalid_idempotent_request'}},{status:409});
            },
        })),
        function validatePermanentConflict(error){
            assert.ok(error instanceof MailTransportError);
            assert.equal(error.code,'invalid_idempotent_request');
            assert.equal(error.retryable,false);
            assert.equal(error.statusCode,409);
            return true;
        }
    );

    await assert.rejects(
        sendMailReport(baseRequest({
            fetchImpl:async function concurrentConflict(){
                return jsonResponse(
                    {error:{code:'concurrent_idempotent_requests'}},
                    {headers:{'retry-after':'2'},status:409}
                );
            },
        })),
        function validateRetryableConflict(error){
            assert.ok(error instanceof MailTransportError);
            assert.equal(error.code,'concurrent_idempotent_requests');
            assert.equal(error.retryable,true);
            assert.equal(error.retryAfterMs,2_000);
            return true;
        }
    );
});

test('MailTransport reports gateway ambiguity without claiming delivery',async function ambiguousGatewayResponse(){
    const result=await sendMailReport(baseRequest({
        subscriptionKey:null,
        fetchImpl:async function uncertainProviderAttempt(url,options){
            assert.equal(Object.hasOwn(options.headers,'Authorization'),false);
            return jsonResponse({
                requestId:'00000000-0000-4000-8000-000000000004',
                status:'delivery_uncertain',
                accepted:0,
                rejected:0,
                retryAfterMs:1_000,
            },{status:207});
        },
    }));
    assert.equal(result.sent,false);
    assert.equal(result.uncertain,true);
    assert.equal(result.status,'delivery_uncertain');
    assert.equal(result.retryAfterMs,1_000);
});

test('MailTransport converts an unconfirmed network failure into retryable ambiguity',async function networkAmbiguity(){
    let requestHeaders;
    await assert.rejects(
        sendMailReport(baseRequest({
            subscriptionKey:undefined,
            fetchImpl:async function failedNetwork(url,options){
                requestHeaders=options.headers;
                throw new TypeError('synthetic network failure');
            },
        })),
        function validateNetworkFailure(error){
            assert.ok(error instanceof MailTransportError);
            assert.equal(error.code,'MAIL_NETWORK_ERROR');
            assert.equal(error.retryable,true);
            assert.equal(error.uncertain,true);
            assert.doesNotMatch(error.message,/synthetic/u);
            return true;
        }
    );
    assert.equal(Object.hasOwn(requestHeaders,'Authorization'),false);
});

test('MailTransport classifies HTTP 422 validation_error as non-retryable and skips fetch when already aborted',async function nonRetryable422AndPreAbort(){
    await assert.rejects(
        sendMailReport(baseRequest({
            fetchImpl:async function rejectMissingTo(){
                return jsonResponse(
                    {name:'validation_error',message:"Missing 'to' field"},
                    {status:422}
                );
            },
        })),
        function validate422(error){
            assert.ok(error instanceof MailTransportError);
            assert.equal(error.code,'validation_error');
            assert.equal(error.statusCode,422);
            assert.equal(error.retryable,false);
            assert.equal(error.uncertain,false);
            return true;
        }
    );

    const controller=new AbortController();
    controller.abort(new Error('pre-aborted'));
    let fetchCalled=false;
    await assert.rejects(
        sendMailReport(baseRequest({
            signal:controller.signal,
            fetchImpl:async function unexpectedFetch(){
                fetchCalled=true;
                return jsonResponse({requestId:'00000000-0000-4000-8000-000000000009',status:'accepted'});
            },
        })),
        function validatePreAbort(error){
            assert.ok(error instanceof MailTransportError);
            assert.equal(error.code,'MAIL_CANCELLED');
            assert.equal(error.retryable,true);
            assert.equal(error.uncertain,false);
            return true;
        }
    );
    assert.equal(fetchCalled,false);
});

test('MailTransport supports authToken alias and Web Crypto HMAC request signing headers',async function authTokenAndHmacHeaders(){
    let observedBearer;
    await sendMailReport(baseRequest({
        subscriptionKey:undefined,
        authToken:'twin-v1.payload.sig',
        fetchImpl:async function captureAuthToken(_url,options){
            observedBearer=options.headers.Authorization;
            return jsonResponse({requestId:'00000000-0000-4000-8000-000000000010',status:'accepted'});
        },
    }));
    assert.equal(observedBearer,'Bearer twin-v1.payload.sig');

    let observedHmac;
    await sendMailReport(baseRequest({
        subscriptionKey:undefined,
        hmacSecret:'hmac-test-secret',
        keyId:'rot-1',
        timestamp:1700000000,
        fetchImpl:async function captureHmac(_url,options){
            observedHmac=options.headers;
            return jsonResponse({requestId:'00000000-0000-4000-8000-000000000011',status:'accepted'});
        },
    }));
    assert.equal(observedHmac['X-Mail-Timestamp'],'1700000000');
    assert.equal(observedHmac['X-Mail-Key-Id'],'rot-1');
    assert.match(observedHmac['X-Mail-Signature'],/^hmac-sha256=[A-Za-z0-9_-]+$/u);
});

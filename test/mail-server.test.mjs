import assert from 'node:assert/strict';
import http from 'node:http';
import http2 from 'node:http2';
import {PassThrough, Readable} from 'node:stream';
import test from '../src/testing.mjs';
import {temporaryDirectory, useSyntheticTls, writeSyntheticTlsFiles} from './helpers.mjs';
import {
    createResendMailRequestHandler,
    mintMailCapabilityToken,
    RESEND_MAIL_PATH,
    RESEND_MAIL_SERVER_PROTOCOL,
    signMailRequestHeaders,
    startResendMailServer,
    verifyMailCapabilityToken
} from '../src/mail-server.mjs';
import {sendMailReport} from '../runtime/arcane/modules/MailTransport.mjs';

const API_KEY='re_synthetic_gateway_secret';
const SUBSCRIPTION_KEY='synthetic-subscription-key-0001';
const APP_ID='BOSS & TWiN / EU';
const ALLOWED_ORIGIN='https://app.example.test';
const ALLOWED_RECIPIENT='recipient@example.test';
const ERROR_RECIPIENT='errors@example.test';
const FROM='Arcane Mail <sender@example.test>';
const ACCEPTED_PROVIDER_ID='provider id / 49a3999c-0ce1-4ea6-ab68-afcd6dc2e794';

function validReport(overrides={}){
    return {
        subject:'Synthetic mail report',
        text:'Synthetic message body.',
        to:[ALLOWED_RECIPIENT],
        type:'report',
        ...overrides
    };
}

function jsonResponse(value,{headers={},status=200}={}){
    return new Response(JSON.stringify(value),{
        headers:{'content-type':'application/json',...headers},
        status
    });
}

function defaultFetch(){
    return Promise.resolve(jsonResponse({id:ACCEPTED_PROVIDER_ID}));
}

function gatewayOptions(overrides={}){
    return {
        allowedOrigins:[ALLOWED_ORIGIN],
        apiKey:API_KEY,
        appId:APP_ID,
        errorRecipients:[ERROR_RECIPIENT],
        fetchImpl:defaultFetch,
        from:FROM,
        host:'127.0.0.1',
        port:0,
        recipientAllowlist:[ALLOWED_RECIPIENT,ERROR_RECIPIENT],
        verifySubscription:async function verifySyntheticSubscription({appName,subscriptionKey,signal}){
            assert.equal(signal instanceof AbortSignal,true);
            return appName===APP_ID&&subscriptionKey===SUBSCRIPTION_KEY;
        },
        ...overrides
    };
}

async function startGateway(t,overrides={}){
    const instance=await startResendMailServer(gatewayOptions(overrides));
    t.after(function closeMailGateway(){
        return instance.close();
    });
    return instance;
}

async function requestMail(instance,{
    body=validReport(),
    subscriptionKey=SUBSCRIPTION_KEY,
    headers={},
    method='POST',
    origin=ALLOWED_ORIGIN,
    path=RESEND_MAIL_PATH,
    reportKey='synthetic-report-key-0001',
    signal
}={}){
    const requestHeaders={...headers};
    if(origin!==null){
        requestHeaders.Origin=origin;
    }
    if(method==='POST'){
        if(!Object.hasOwn(requestHeaders,'Content-Type')){
            requestHeaders['Content-Type']='application/json';
        }
        if(!Object.hasOwn(requestHeaders,'Idempotency-Key')){
            requestHeaders['Idempotency-Key']=reportKey;
        }
        if(!Object.hasOwn(requestHeaders,'X-Mail-App')){
            requestHeaders['X-Mail-App']=APP_ID;
        }
        if(subscriptionKey!==null&&!Object.hasOwn(requestHeaders,'Authorization')){
            requestHeaders.Authorization=`Bearer ${subscriptionKey}`;
        }
    }
    const response=await fetch(`${instance.origin}${path}`,{
        body:method==='POST'?(typeof body==='string'?body:JSON.stringify(body)):undefined,
        headers:requestHeaders,
        method,
        redirect:'manual',
        signal
    });
    const text=await response.text();
    let parsed=null;
    if(text){
        parsed=JSON.parse(text);
    }
    return {body:parsed,response,text};
}

function rawRequest(instance,{
    body='',
    headers={},
    method='POST',
    path=RESEND_MAIL_PATH
}={}){
    return new Promise(function performRawRequest(resolve,reject){
        const request=http.request({
            headers,
            hostname:instance.host,
            method,
            path,
            port:instance.port
        },function collectRawResponse(response){
            const chunks=[];
            response.on('data',function collectRawChunk(chunk){chunks.push(Buffer.from(chunk));});
            response.once('end',function finishRawResponse(){
                const text=Buffer.concat(chunks).toString('utf8');
                resolve({
                    body:text?JSON.parse(text):null,
                    headers:response.headers,
                    statusCode:response.statusCode,
                    text
                });
            });
        });
        request.once('error',reject);
        request.end(body);
    });
}

function deferred(){
    let resolve;
    let reject;
    const promise=new Promise(function createDeferredPromise(resolvePromise,rejectPromise){
        resolve=resolvePromise;
        reject=rejectPromise;
    });
    return {promise,reject,resolve};
}

function createGatewayHandler(t, overrides = {}) {
    const handler = createResendMailRequestHandler(
        gatewayOptions(overrides)
    );
    t.after(
        function closeGatewayHandler() {
            return handler.close();
        }
    );
    return handler;
}

function requestHandlerMail(handler, {
    body = validReport(),
    headers = {},
    reportKey = 'synthetic-handler-report',
    socket = {remoteAddress: '192.0.2.20', localAddress: '192.0.2.10'},
    subscriptionKey = SUBSCRIPTION_KEY
} = {}) {
    // Socket metadata is synthetic here; native protocol coverage is separate.
    const request = Readable.from(
        [typeof body === 'string' ? body : JSON.stringify(body)]
    );
    request.method = 'POST';
    request.url = RESEND_MAIL_PATH;
    request.socket = socket;
    request.headers = {
        'content-type': 'application/json',
        'idempotency-key': reportKey,
        'origin': ALLOWED_ORIGIN,
        'x-mail-app': APP_ID,
        ...headers
    };
    if (subscriptionKey !== null && !Object.hasOwn(request.headers, 'authorization')) {
        request.headers.authorization = `Bearer ${subscriptionKey}`;
    }
    const response = new PassThrough();
    response.writeHead = function captureHandlerResponseHeaders(statusCode, responseHeaders) {
        response.statusCode = statusCode;
        response.headers = responseHeaders;
        return response;
    };
    const result = new Promise(
        function collectHandlerResponse(resolve, reject) {
            const chunks = [];
            response.on(
                'data',
                function collectHandlerResponseChunk(chunk) {
                    chunks.push(chunk);
                }
            );
            response.once('error', reject);
            response.once(
                'end',
                function finishHandlerResponse() {
                    try {
                        const text = Buffer.concat(chunks).toString('utf8');
                        resolve(
                            {
                                body: text ? JSON.parse(text) : null,
                                response: {status: response.statusCode, headers: response.headers}
                            }
                        );
                    } catch (error) {
                        reject(error);
                    }
                }
            );
        }
    );
    handler.handle(request, response);
    return result;
}

function requestHttp2Mail(client, headers, body = '') {
    return new Promise(
        function collectHttp2MailResponse(resolve, reject) {
            const request = client.request(headers, {endStream: false});
            const chunks = [];
            let responseHeaders;
            client.once('error', reject);
            request.once('error', reject);
            request.once(
                'response',
                function captureHttp2MailHeaders(receivedHeaders) {
                    responseHeaders = receivedHeaders;
                }
            );
            request.on(
                'data',
                function collectHttp2MailChunk(chunk) {
                    chunks.push(chunk);
                }
            );
            request.once(
                'end',
                function completeHttp2MailResponse() {
                    client.removeListener('error', reject);
                    try {
                        const text = Buffer.concat(chunks).toString('utf8');
                        resolve(
                            {
                                body: text ? JSON.parse(text) : null,
                                headers: responseHeaders,
                                statusCode: responseHeaders[':status']
                            }
                        );
                    } catch (error) {
                        reject(error);
                    }
                }
            );
            request.end(body);
        }
    );
}

async function settleSoon(promise,timeoutMs=1_000){
    let timer;
    const timeout=new Promise(function createSyntheticDeadline(resolve,reject){
        timer=setTimeout(function rejectSyntheticDeadline(){
            reject(new Error('Synthetic gateway operation did not settle in time.'));
        },timeoutMs);
    });
    try{
        return await Promise.race([promise,timeout]);
    }finally{
        clearTimeout(timer);
    }
}

test('mail gateway rejects deadlines outside the Node timer range before binding',function testTimerConfiguration(){
    const invalidOptions=[
        {bodyTimeoutMs:2_147_483_648},
        {providerTimeoutMs:2_147_483_648}
    ];
    for(const overrides of invalidOptions){
        assert.throws(
            function createInvalidMailHandler(){
                createResendMailRequestHandler(gatewayOptions(overrides));
            },
            function isConfigurationError(error){
                return error?.code==='ARCANE_MAIL_CONFIG_INVALID';
            }
        );
    }
});

test('mail gateway exposes an exact, credential-free lifecycle contract',async function testLifecycleContract(t){
    const instance=await startGateway(t);
    assert.equal(instance.protocol,RESEND_MAIL_SERVER_PROTOCOL);
    assert.equal(instance.path,RESEND_MAIL_PATH);
    assert.equal(instance.mode,'mail');
    assert.equal(instance.target,'mail');
    assert.equal(instance.appId,APP_ID);
    assert.equal(instance.callerAuthentication,'subscription');
    assert.equal(instance.url,`${instance.origin}${RESEND_MAIL_PATH}`);
    assert.equal(instance.host,'127.0.0.1');
    assert.equal(new URL(instance.origin).protocol, 'http:');
    assert.equal(instance.server.timeout,0);
    assert.equal(instance.closed,instance.lifecycle);
    for(const secretProperty of [
        'apiKey',
        'domainApiKeys',
        'subscriptionKey',
        'from',
        'recipientAllowlist',
        'allowedOrigins',
        'auth',
        'tokenSigningSecrets',
        'gatewayTokens',
        'appTokens',
        'hmacSecrets'
    ]){
        assert.equal(Object.hasOwn(instance,secretProperty),false);
    }
    const firstClose=instance.close();
    const secondClose=instance.close();
    assert.equal(firstClose,secondClose);
    await firstClose;
    await instance.lifecycle;
});

test(
    'mail HTTPS requires the complete selected PEM path pair before binding',
    async function testMailTlsPathPair() {
        for (const paths of [{certPath: 'synthetic-cert.pem'}, {keyPath: 'synthetic-key.pem'}]) {
            await assert.rejects(
                startResendMailServer(
                    gatewayOptions(paths)
                ),
                function isMissingMailTlsPath(error) {
                    return error?.code === 'ARCANE_MAIL_CONFIG_INVALID'
                        && error.message.includes('both certPath and keyPath');
                }
            );
        }
    }
);

test(
    'mail delegates HTTPS with HTTP1 fallback and surfaces the selected listener bind failure',
    async function testMailTlsListenerSelection(t) {
        const fixture = useSyntheticTls(t);
        const directory = await temporaryDirectory(t);
        const paths = await writeSyntheticTlsFiles(directory);
        const instance = await startGateway(t, paths);
        // The fixture covers TLS option delegation and listener ownership, not a handshake.
        assert.equal(fixture.options.length, 1);
        assert.equal(fixture.options[0].allowHTTP1, true);
        assert.equal(fixture.options[0].cert.toString(), 'Synthetic certificate input; not a certificate.');
        assert.equal(fixture.options[0].key.toString(), 'Synthetic key input; not a private key.');
        assert.equal(instance.origin, `https://127.0.0.1:${instance.port}`);
        assert.equal(instance.url, `${instance.origin}${RESEND_MAIL_PATH}`);
        assert.equal(instance.server.listening, true);
        assert.equal(Object.hasOwn(instance, 'certPath'), false);
        assert.equal(Object.hasOwn(instance, 'keyPath'), false);

        await assert.rejects(
            startResendMailServer(
                gatewayOptions(
                    {...paths, port: instance.port}
                )
            ),
            function isOccupiedMailTlsPort(error) {
                return error?.code === 'EADDRINUSE'
                    && error.cause?.code === 'EADDRINUSE'
                    && error.message.includes(String(instance.port));
            }
        );
        const accepted = await rawRequest(
            instance,
            {
                body: JSON.stringify(validReport()),
                headers: {
                    'Content-Type': 'application/json',
                    'Idempotency-Key': 'synthetic-tls-listener-report',
                    'Origin': ALLOWED_ORIGIN,
                    'X-Mail-App': APP_ID,
                    'Authorization': `Bearer ${SUBSCRIPTION_KEY}`
                }
            }
        );
        assert.equal(accepted.statusCode, 202);
        assert.equal(accepted.body.providerId, ACCEPTED_PROVIDER_ID);
        await instance.close();
        await instance.lifecycle;
    }
);

test(
    'native HTTP1 mail requires authentication on same-IP by default and supports explicit allowSameIpBypass',
    async function testHttp1SameIpSubscription(t) {
        let verificationCalls = 0;
        const strictInstance = await startGateway(
            t,
            {
                verifySubscription: function countHttp1Verification({appName, subscriptionKey}) {
                    verificationCalls += 1;
                    return appName === APP_ID && subscriptionKey === SUBSCRIPTION_KEY;
                }
            }
        );
        const unauthenticated = await rawRequest(
            strictInstance,
            {
                body: JSON.stringify(validReport()),
                headers: {
                    'Content-Type': 'application/json',
                    'Idempotency-Key': 'same-ip-http1-denied'
                }
            }
        );
        assert.equal(unauthenticated.statusCode, 401);
        assert.equal(unauthenticated.body.error.code, 'mail_subscription_required');
        assert.equal(verificationCalls, 0);

        const authenticated = await rawRequest(
            strictInstance,
            {
                body: JSON.stringify(validReport()),
                headers: {
                    'Content-Type': 'application/json',
                    'Idempotency-Key': 'same-ip-http1-auth',
                    'X-Mail-App': APP_ID,
                    'Authorization': `Bearer ${SUBSCRIPTION_KEY}`
                }
            }
        );
        assert.equal(authenticated.statusCode, 202);
        assert.equal(authenticated.body.providerId, ACCEPTED_PROVIDER_ID);
        assert.equal(verificationCalls, 1);

        const optInInstance = await startGateway(
            t,
            {
                auth: {
                    allowSameIpBypass: true,
                    verifySubscription: function countUnexpectedHttp1Verification() {
                        verificationCalls += 1;
                        return false;
                    }
                }
            }
        );
        const accepted = await rawRequest(
            optInInstance,
            {
                body: JSON.stringify(validReport()),
                headers: {
                    'Content-Type': 'application/json',
                    'Idempotency-Key': 'same-ip-http1-report'
                }
            }
        );
        assert.equal(accepted.statusCode, 202);
        assert.equal(accepted.body.providerId, ACCEPTED_PROVIDER_ID);
        assert.equal(verificationCalls, 1);
    }
);

test(
    'native HTTP2 mail preserves authority CORS, authenticated ingress, and complete provider content',
    async function testHttp2MailRequestContract(t) {
        const providerCalls = [];
        const requestProtocols = [];
        let verificationCalls = 0;
        const handler = createResendMailRequestHandler(
            gatewayOptions(
                {
                    allowedOrigins: [],
                    verifySubscription: function verifyHttp2Subscription({appName, subscriptionKey}) {
                        verificationCalls += 1;
                        return appName === APP_ID && subscriptionKey === SUBSCRIPTION_KEY;
                    },
                    fetchImpl: function captureHttp2ProviderRequest(url, options) {
                        providerCalls.push(
                            {url, options}
                        );
                        return defaultFetch();
                    }
                }
            )
        );
        // Native cleartext HTTP/2 isolates the request contract from TLS negotiation.
        const server = http2.createServer(
            function dispatchNativeHttp2Mail(request, response) {
                requestProtocols.push(
                    {
                        authority: request.authority,
                        headersDistinct: request.headersDistinct,
                        httpVersionMajor: request.httpVersionMajor,
                        localAddress: request.socket.localAddress,
                        remoteAddress: request.socket.remoteAddress
                    }
                );
                handler.handle(request, response);
            }
        );
        let client;
        t.after(
            async function closeNativeHttp2MailFixture() {
                client?.destroy();
                await handler.close();
                await new Promise(
                    function closeNativeMailServer(resolve, reject) {
                        server.close(
                            function nativeMailServerClosed(error) {
                                if (error && error.code !== 'ERR_SERVER_NOT_RUNNING') {
                                    reject(error);
                                    return;
                                }
                                resolve();
                            }
                        );
                    }
                );
            }
        );
        await new Promise(
            function listenForNativeHttp2Mail(resolve, reject) {
                server.once('error', reject);
                server.listen(0, '127.0.0.1', resolve);
            }
        );
        client = http2.connect(`http://127.0.0.1:${server.address().port}`);
        const authority = 'mail.example.test:8025';
        const origin = `https://${authority}`;
        const headers = {
            ':authority': authority,
            ':method': 'POST',
            ':path': RESEND_MAIL_PATH,
            'authorization': `Bearer ${SUBSCRIPTION_KEY}`,
            'content-type': 'application/json',
            'idempotency-key': 'one exact, comma-containing report key',
            'origin': origin,
            'x-mail-app': APP_ID
        };
        const report = validReport(
            {text: '  Exact HTTP/2 content.\nSecond line stays intact.  '}
        );
        const accepted = await requestHttp2Mail(
            client,
            headers,
            JSON.stringify(report)
        );
        assert.equal(accepted.statusCode, 202);
        assert.equal(accepted.headers['access-control-allow-origin'], origin);
        assert.equal(accepted.body.providerId, ACCEPTED_PROVIDER_ID);
        assert.deepEqual(
            requestProtocols[0],
            {
                authority,
                headersDistinct: undefined,
                httpVersionMajor: 2,
                localAddress: '127.0.0.1',
                remoteAddress: '127.0.0.1'
            }
        );
        assert.equal(providerCalls.length, 1);
        assert.equal(providerCalls[0].options.headers['Idempotency-Key'], headers['idempotency-key']);
        assert.deepEqual(
            JSON.parse(providerCalls[0].options.body),
            {from: FROM, to: report.to, subject: report.subject, text: report.text}
        );

        const preflight = await requestHttp2Mail(
            client,
            {':authority': authority, ':method': 'OPTIONS', ':path': RESEND_MAIL_PATH, origin}
        );
        assert.equal(preflight.statusCode, 204);
        assert.equal(preflight.headers['access-control-allow-origin'], origin);
        const missingRoute = await requestHttp2Mail(
            client,
            {':authority': authority, ':method': 'GET', ':path': '/?source=missing-route'}
        );
        assert.equal(missingRoute.statusCode, 303);
        assert.equal(missingRoute.headers.location, 'https://mail.example.test/404.html');
        assert.equal(missingRoute.body, null);
        const missingKey = await requestHttp2Mail(
            client,
            {...headers, 'idempotency-key': ''},
            JSON.stringify(report)
        );
        assert.equal(missingKey.statusCode, 400);
        assert.equal(missingKey.body.error.code, 'mail_invalid_headers');
        const missingSubscription = await requestHttp2Mail(
            client,
            {...headers, authorization: '', 'x-mail-app': ''},
            JSON.stringify(report)
        );
        assert.equal(missingSubscription.statusCode, 401);
        assert.equal(missingSubscription.body.error.code, 'mail_subscription_required');
        const unrelatedOrigin = await requestHttp2Mail(
            client,
            {...headers, origin: ALLOWED_ORIGIN},
            JSON.stringify(report)
        );
        assert.equal(unrelatedOrigin.statusCode, 403);
        assert.equal(unrelatedOrigin.body.error.code, 'mail_origin_not_allowed');
        assert.equal(providerCalls.length, 1);
        assert.equal(verificationCalls, 2);
    }
);

test(
    'mail gateway verifies the exact application and bearer key for a different requester IP',
    async function testCallerAuthentication(t) {
        let authenticatedProviderCalls = 0;
        const authenticated = createGatewayHandler(
            t,
            {
                appId: 'Server diagnostic label / any application',
                fetchImpl: function countAuthenticatedProviderCall() {
                    authenticatedProviderCalls += 1;
                    return defaultFetch();
                }
            }
        );
        const missing = await requestHandlerMail(
            authenticated,
            {subscriptionKey: null}
        );
        assert.equal(missing.response.status, 401);
        assert.equal(missing.body.error.code, 'mail_subscription_required');
        const mismatch = await requestHandlerMail(
            authenticated,
            {subscriptionKey: 'synthetic-wrong-subscription-key-0002'}
        );
        assert.equal(mismatch.response.status, 401);
        assert.equal(mismatch.body.error.code, 'mail_subscription_invalid');
        const otherApplication = await requestHandlerMail(
            authenticated,
            {headers: {'x-mail-app': 'Another application / exact name'}}
        );
        assert.equal(otherApplication.response.status, 401);
        assert.equal(otherApplication.body.error.code, 'mail_subscription_invalid');
        const missingApplication = await requestHandlerMail(
            authenticated,
            {headers: {'x-mail-app': ''}}
        );
        assert.equal(missingApplication.response.status, 400);
        assert.equal(missingApplication.body.error.code, 'mail_invalid_headers');
        const malformedAuthorization = await requestHandlerMail(
            authenticated,
            {headers: {authorization: 'Basic synthetic-value'}}
        );
        assert.equal(malformedAuthorization.response.status, 401);
        assert.equal(malformedAuthorization.body.error.code, 'mail_subscription_required');
        const accepted = await requestHandlerMail(authenticated);
        assert.equal(accepted.response.status, 202);
        assert.equal(authenticatedProviderCalls, 1);

        const shortCredential = createGatewayHandler(
            t,
            {
                verifySubscription: async function verifyShortSubscription({appName, subscriptionKey}) {
                    return appName === APP_ID && subscriptionKey === 'x';
                }
            }
        );
        const shortCredentialAccepted = await requestHandlerMail(
            shortCredential,
            {subscriptionKey: 'x'}
        );
        assert.equal(shortCredentialAccepted.response.status, 202);

        const unavailableVerifier = createGatewayHandler(
            t,
            {
                verifySubscription: async function rejectUnavailableVerification() {
                    throw new Error('Synthetic subscription service failure');
                },
                fetchImpl: function countProviderCallAfterVerificationFailure() {
                    authenticatedProviderCalls += 1;
                    return defaultFetch();
                }
            }
        );
        const unavailable = await requestHandlerMail(unavailableVerifier);
        assert.equal(unavailable.response.status, 503);
        assert.equal(unavailable.body.error.code, 'mail_subscription_verification_failed');
        assert.equal(unavailable.body.error.retryable, true);
        assert.equal(unavailable.body.error.retryAfterMs, 1_000);
        assert.equal(authenticatedProviderCalls, 1);

        const nonBooleanVerifier = createGatewayHandler(
            t,
            {
                verifySubscription: async function returnNonBooleanVerification() {
                    return {active: true};
                },
                fetchImpl: function countProviderCallWithoutVerifiedSubscription() {
                    authenticatedProviderCalls += 1;
                    return defaultFetch();
                }
            }
        );
        const nonBoolean = await requestHandlerMail(nonBooleanVerifier);
        assert.equal(nonBoolean.response.status, 401);
        assert.equal(nonBoolean.body.error.code, 'mail_subscription_invalid');
        assert.equal(authenticatedProviderCalls, 1);

        assert.throws(
            function rejectUnauthenticatedConfiguration() {
                createResendMailRequestHandler(gatewayOptions({verifySubscription: undefined}));
            },
            function checkAuthConfigRequired(error) {
                return error?.code === 'ARCANE_MAIL_CONFIG_INVALID';
            }
        );

        let devModeProviderCalls = 0;
        const devGateway = createGatewayHandler(
            t,
            {
                devMode: true,
                host: '127.0.0.1',
                verifySubscription: undefined,
                fetchImpl: function countDevModeProviderCall() {
                    devModeProviderCalls += 1;
                    return defaultFetch();
                }
            }
        );
        assert.equal(devGateway.callerAuthentication, 'dev-mode');
        assert.equal(devGateway.devMode, true);
        const noKeyAccepted = await requestHandlerMail(
            devGateway,
            {subscriptionKey: null, headers: {'x-mail-app': ''}}
        );
        assert.equal(noKeyAccepted.response.status, 202);
        const suppliedKey = await requestHandlerMail(devGateway);
        assert.equal(suppliedKey.response.status, 202);
        assert.equal(devModeProviderCalls, 2);
    }
);

test(
    'mail gateway rejects same-IP without auth by default and isolates allowSameIpBypass to explicit opt-in',
    async function testSameIpSubscriptionBoundary(t) {
        let verificationCalls = 0;
        let providerCalls = 0;
        const strictHandler = createGatewayHandler(
            t,
            {
                verifySubscription: function rejectRequester() {
                    verificationCalls += 1;
                    return false;
                },
                fetchImpl: function countStrictProviderCall() {
                    providerCalls += 1;
                    return defaultFetch();
                }
            }
        );
        const strictSameIpMissing = await requestHandlerMail(
            strictHandler,
            {
                headers: {'x-mail-app': ''},
                socket: {remoteAddress: '127.0.0.1', localAddress: '127.0.0.1'},
                subscriptionKey: null
            }
        );
        assert.equal(strictSameIpMissing.response.status, 401);
        assert.equal(strictSameIpMissing.body.error.code, 'mail_subscription_required');
        assert.equal(providerCalls, 0);

        const handler = createGatewayHandler(
            t,
            {
                auth: {
                    allowSameIpBypass: true,
                    verifySubscription: function rejectDifferentRequester() {
                        verificationCalls += 1;
                        return false;
                    }
                },
                fetchImpl: function countSameIpProviderCall() {
                    providerCalls += 1;
                    return defaultFetch();
                }
            }
        );
        const sameIps = ['192.0.2.10', '2001:db8::10', '::ffff:192.0.2.10', '127.0.0.1', '::1'];
        for (const ip of sameIps) {
            const accepted = await requestHandlerMail(
                handler,
                {
                    headers: {'x-mail-app': ''},
                    socket: {remoteAddress: ip, localAddress: ip},
                    subscriptionKey: null
                }
            );
            assert.equal(accepted.response.status, 202, ip);
            assert.equal(accepted.body.providerId, ACCEPTED_PROVIDER_ID);
        }
        assert.equal(verificationCalls, 0);
        assert.equal(providerCalls, sameIps.length);

        const invalidKeyAccepted = await requestHandlerMail(
            handler,
            {
                socket: {remoteAddress: '192.0.2.10', localAddress: '192.0.2.10'},
                subscriptionKey: 'synthetic-invalid-subscription-key'
            }
        );
        assert.equal(invalidKeyAccepted.response.status, 202);
        assert.equal(invalidKeyAccepted.body.providerId, ACCEPTED_PROVIDER_ID);
        assert.equal(verificationCalls, 0);
        assert.equal(providerCalls, sameIps.length + 1);

        const otherPeers = [
            {remoteAddress: '192.168.1.20', localAddress: '192.168.1.10'},
            {remoteAddress: '192.0.2.20', localAddress: '192.0.2.10'},
            {remoteAddress: '2001:db8::20', localAddress: '2001:db8::10'},
            {remoteAddress: '::ffff:192.0.2.20', localAddress: '::ffff:192.0.2.10'},
            {remoteAddress: '192.0.2.10'},
            {localAddress: '192.0.2.10'},
            {remoteAddress: '', localAddress: ''},
            {},
            null
        ];
        for (const socket of otherPeers) {
            const missingKey = await requestHandlerMail(
                handler,
                {socket, subscriptionKey: null}
            );
            assert.equal(missingKey.response.status, 401);
            assert.equal(missingKey.body.error.code, 'mail_subscription_required');
            const unverified = await requestHandlerMail(
                handler,
                {socket}
            );
            assert.equal(unverified.response.status, 401);
            assert.equal(unverified.body.error.code, 'mail_subscription_invalid');
        }
        assert.equal(verificationCalls, otherPeers.length);
        assert.equal(providerCalls, sameIps.length + 1);

        const forwardedClaim = await requestHandlerMail(
            handler,
            {
                headers: {
                    host: '192.0.2.10',
                    'x-forwarded-for': '192.0.2.10',
                    forwarded: 'for=192.0.2.10'
                },
                socket: {remoteAddress: '192.0.2.20', localAddress: '192.0.2.10'}
            }
        );
        assert.equal(forwardedClaim.response.status, 401);
        assert.equal(forwardedClaim.body.error.code, 'mail_subscription_invalid');
        assert.equal(verificationCalls, otherPeers.length + 1);
        assert.equal(providerCalls, sameIps.length + 1);
    }
);

test('mail gateway answers only an exact allowed CORS preflight',async function testCorsPreflight(t){
    let providerCalls=0;
    const instance=await startGateway(t,{
        fetchImpl:function countUnexpectedProviderCall(){
            providerCalls+=1;
            return defaultFetch();
        }
    });
    const accepted=await fetch(instance.url,{
        headers:{
            'Access-Control-Request-Headers':'content-type, idempotency-key, x-mail-app, authorization',
            'Access-Control-Request-Method':'POST',
            'Origin':ALLOWED_ORIGIN
        },
        method:'OPTIONS'
    });
    assert.equal(accepted.status,204);
    assert.equal(accepted.headers.get('access-control-allow-origin'),ALLOWED_ORIGIN);
    assert.equal(accepted.headers.get('access-control-allow-methods'),'POST, OPTIONS');
    assert.equal(
        accepted.headers.get('access-control-allow-headers'),
        'Content-Type, Idempotency-Key, X-Mail-App, Authorization'
    );
    assert.equal(accepted.headers.get('access-control-allow-credentials'),null);

    const bearerPreflight=await fetch(instance.url,{
        headers:{
            'Access-Control-Request-Headers':'content-type, authorization',
            'Access-Control-Request-Method':'POST',
            'Origin':ALLOWED_ORIGIN
        },
        method:'OPTIONS'
    });
    assert.equal(bearerPreflight.status,204);

    const deniedOrigin=await fetch(instance.url,{
        headers:{
            'Access-Control-Request-Headers':'content-type, idempotency-key, x-mail-app, authorization',
            'Access-Control-Request-Method':'POST',
            'Origin':'https://attacker.example.test'
        },
        method:'OPTIONS'
    });
    assert.equal(deniedOrigin.status,403);
    assert.equal(deniedOrigin.headers.get('access-control-allow-origin'),null);
    assert.equal(providerCalls,0);
});

test('mail gateway accepts only a Resend response containing an email id',async function testAcceptedResendResponse(t){
    const calls=[];
    const events=[];
    const providerKey='accepted-idempotency-key-0001';
    const secretBody='Synthetic private body value.';
    const instance=await startGateway(t,{
        fetchImpl:function captureResendRequest(url,options){
            calls.push({url,options});
            return Promise.resolve(jsonResponse({id:ACCEPTED_PROVIDER_ID}));
        },
        onEvent:function captureCompleteMailEvent(event){events.push(event);}
    });
    const result=await requestMail(instance,{
        body:validReport({text:secretBody}),
        reportKey:providerKey
    });
    assert.equal(result.response.status,202);
    assert.deepEqual(result.body,{
        requestId:result.body.requestId,
        status:'accepted',
        accepted:1,
        rejected:0,
        providerId:ACCEPTED_PROVIDER_ID,
        providerResponse:{id:ACCEPTED_PROVIDER_ID}
    });
    assert.equal(Object.hasOwn(result.body,'delivered'),false);
    assert.match(result.body.requestId,/^[a-zA-Z0-9-]+$/u);
    assert.equal(result.response.headers.get('access-control-allow-origin'),ALLOWED_ORIGIN);
    assert.equal(calls.length,1);
    assert.equal(calls[0].url,'https://api.resend.com/emails');
    assert.equal(calls[0].options.method,'POST');
    assert.equal(calls[0].options.headers.Authorization,`Bearer ${API_KEY}`);
    assert.equal(calls[0].options.headers['Idempotency-Key'],providerKey);
    assert.deepEqual(JSON.parse(calls[0].options.body),{
        from:FROM,
        to:[ALLOWED_RECIPIENT],
        subject:'Synthetic mail report',
        text:secretBody
    });
    const eventText=JSON.stringify(events);
    for(const forbiddenValue of [API_KEY,SUBSCRIPTION_KEY]){
        assert.equal(eventText.includes(forbiddenValue),false);
    }
    for(const completeValue of [
        providerKey,
        secretBody,
        FROM,
        ALLOWED_RECIPIENT,
        ACCEPTED_PROVIDER_ID
    ]){
        assert.equal(eventText.includes(completeValue),true);
    }
});

test('MailTransport reaches the configured gateway with one stable provider attempt',async function testTransportGatewayIntegration(t){
    const providerCalls=[];
    const report=validReport({text:'Synthetic transport integration body.'});
    const reportKey='transport-integration-key-0001';
    const instance=await startGateway(t,{
        fetchImpl:async function captureIntegratedProviderAttempt(url,options){
            providerCalls.push({url,options});
            return jsonResponse({id:ACCEPTED_PROVIDER_ID});
        }
    });
    const result=await sendMailReport({
        subscriptionKey:SUBSCRIPTION_KEY,
        appName:APP_ID,
        endpoint:instance.url,
        fetchImpl:async function addSyntheticBrowserOrigin(url,options){
            return fetch(url,{
                ...options,
                headers:{...options.headers,Origin:ALLOWED_ORIGIN}
            });
        },
        report,
        reportKey,
        requestTimeout:5_000
    });

    assert.equal(result.sent,true);
    assert.equal(result.status,'accepted');
    assert.equal(result.providerId,ACCEPTED_PROVIDER_ID);
    assert.equal(providerCalls.length,1);
    assert.equal(providerCalls[0].url,'https://api.resend.com/emails');
    assert.equal(providerCalls[0].options.headers['Idempotency-Key'],reportKey);
    assert.deepEqual(JSON.parse(providerCalls[0].options.body),{
        from:FROM,
        to:[ALLOWED_RECIPIENT],
        subject:report.subject,
        text:report.text
    });
});

test('error reports use only configured allowlisted fallback recipients',async function testErrorFallback(t){
    const calls=[];
    const instance=await startGateway(t,{
        fetchImpl:function captureErrorReport(url,options){
            calls.push({url,options});
            return Promise.resolve(jsonResponse({id:ACCEPTED_PROVIDER_ID}));
        }
    });
    const result=await requestMail(instance,{
        body:validReport({to:[],type:'error'}),
        reportKey:'synthetic-error-key-0001'
    });
    assert.equal(result.response.status,202);
    assert.equal(result.body.accepted,1);
    assert.deepEqual(JSON.parse(calls[0].options.body).to,[ERROR_RECIPIENT]);
});

test('ordinary gateway delivery needs no recipient allowlist and preserves recipient order',async function testFunctionalRecipientDefault(t){
    let providerReport=null;
    const instance=await startGateway(t,{
        errorRecipients:[],
        fetchImpl:function captureFunctionalRecipientRequest(url,options){
            providerReport=JSON.parse(options.body);
            return Promise.resolve(jsonResponse({id:ACCEPTED_PROVIDER_ID}));
        },
        recipientAllowlist:undefined
    });
    const recipients=['outside@example.test','outside@example.test','second@example.test'];
    const result=await requestMail(instance,{
        body:validReport({to:recipients}),
        reportKey:'functional-recipient-default-key'
    });
    assert.equal(result.response.status,202);
    assert.deepEqual(providerReport.to,recipients);
});

test('mail gateway preserves explicit origin and recipient decisions and rejects unreadable JSON',async function testRequestValidation(t){
    let providerCalls=0;
    const instance=await startGateway(t,{
        fetchImpl:function countProviderAttempts(){
            providerCalls+=1;
            return defaultFetch();
        }
    });
    const cases=[
        {
            expectedCode:'mail_origin_not_allowed',
            expectedStatus:403,
            options:{origin:'https://attacker.example.test'}
        },
        {
            expectedCode:'mail_recipient_not_allowed',
            expectedStatus:403,
            options:{body:validReport({to:['outside@example.test']})}
        },
        {
            expectedCode:'mail_recipient_not_allowed',
            expectedStatus:403,
            options:{body:validReport({cc:'outside@example.test'})}
        },
        {
            expectedCode:'mail_recipient_not_allowed',
            expectedStatus:403,
            options:{body:validReport({bcc:[ALLOWED_RECIPIENT,'outside@example.test']})}
        },
        {
            expectedCode:'mail_invalid_json',
            expectedStatus:400,
            options:{body:'{not json'}
        }
    ];
    for(const entry of cases){
        const result=await requestMail(instance,entry.options);
        assert.equal(result.response.status,entry.expectedStatus,entry.expectedCode);
        assert.equal(result.body.error.code,entry.expectedCode);
        assert.equal(result.body.error.retryable,false);
        assert.equal(result.body.error.uncertain,false);
    }
    const missingRoute = await rawRequest(
        instance,
        {headers: {Host: 'mail.example.test:4433'}, path: '/not-mail?source=missing-route'}
    );
    assert.equal(missingRoute.statusCode, 303);
    assert.equal(missingRoute.headers.location, 'https://mail.example.test/404.html');
    assert.equal(missingRoute.text, '');

    const getRequest=await requestMail(instance,{method:'GET'});
    assert.equal(getRequest.response.status,405);
    assert.equal(getRequest.body.error.code,'mail_method_not_allowed');
    assert.equal(providerCalls,0);
});

test('mail gateway preserves complete subject and body content for the provider',async function testCompleteProviderContent(t){
    let providerReport=null;
    let providerKey=null;
    const instance=await startGateway(t,{
        fetchImpl:async function captureCompleteProviderContent(_url,options){
            providerReport=JSON.parse(options.body);
            providerKey=options.headers['Idempotency-Key'];
            return defaultFetch();
        }
    });
    const report=validReport({
        cc:ALLOWED_RECIPIENT,
        bcc:[ERROR_RECIPIENT,ALLOWED_RECIPIENT],
        subject:'  exact subject\nwith control \u0000 content  ',
        text:'   \n\t\u0000complete body\u007f  '
    });
    const result=await requestMail(instance,{
        body:report,
        headers:{'Content-Type':'text/plain'},
        path:`${RESEND_MAIL_PATH}?source=complete-content`,
        reportKey:'complete provider/content #1'
    });
    assert.equal(result.response.status,202);
    assert.equal(result.body.accepted,1);
    assert.equal(providerReport.cc,report.cc);
    assert.deepEqual(providerReport.bcc,report.bcc);
    assert.equal(providerReport.subject,report.subject);
    assert.equal(providerReport.text,report.text);
    assert.equal(providerKey,'complete provider/content #1');

    const templateReport={
        to:[ALLOWED_RECIPIENT],
        template:{id:'template-v2',variables:{name:'Exact recipient name'}},
        metadata:{apiKey:'ordinary report field',appKey:'ordinary application field'}
    };
    const templateResult=await requestMail(instance,{
        body:templateReport,
        reportKey:'template provider/content #2'
    });
    assert.equal(templateResult.response.status,202);
    assert.deepEqual(providerReport,{...templateReport,from:FROM});
});

test('mail CORS defaults to the current request authority without a special host policy',async function testCurrentAuthorityCors(t){
    let providerCalls=0;
    const instance=await startGateway(t,{
        allowedOrigins:undefined,
        fetchImpl:function countProviderAttempts(){
            providerCalls+=1;
            return defaultFetch();
        }
    });
    const serialized=JSON.stringify(validReport());
    for(const origin of ['https://mail.example.test','http://mail.example.test']){
        const result=await rawRequest(instance,{
            body:serialized,
            headers:{
                'Content-Type':'application/json',
                'Host':'mail.example.test',
                'Idempotency-Key':`current-authority ${origin}`,
                'Origin':origin,
                'X-Mail-App':APP_ID,
                'Authorization':`Bearer ${SUBSCRIPTION_KEY}`
            }
        });
        assert.equal(result.statusCode,202);
        assert.equal(result.headers['access-control-allow-origin'],origin);
    }
    const denied=await requestMail(instance,{origin:ALLOWED_ORIGIN});
    assert.equal(denied.response.status,403);
    assert.equal(denied.body.error.code,'mail_origin_not_allowed');
    const noOrigin=await requestMail(instance,{origin:null});
    assert.equal(noOrigin.response.status,202);
    assert.equal(providerCalls,3);
});

test('provider rejections map to explicit retryable and permanent errors',async function testProviderRejectionMappings(t){
    const responses=[
        jsonResponse(
            {name:'rate_limit_exceeded',message:'not returned'},
            {headers:{'retry-after':'2'},status:429}
        ),
        jsonResponse({name:'concurrent_idempotent_requests'}, {status:409}),
        jsonResponse({name:'invalid_idempotent_request'}, {status:409}),
        jsonResponse({name:'validation_error'}, {status:400}),
        jsonResponse({name:'application_error'}, {status:500}),
        jsonResponse({name:'daily_quota_exceeded'}, {status:429}),
        new Response('',{status:409}),
        jsonResponse(['first detail',{message:'second detail'}],{status:422}),
        jsonResponse(false,{status:422}),
        jsonResponse(null,{status:422}),
        new Response('First provider line\nComplete second provider line',{status:422}),
        jsonResponse({name:'Provider Error / exact name',detail:{apiKey:'ordinary field'}},{status:400})
    ];
    let providerCalls=0;
    const instance=await startGateway(t,{
        fetchImpl:function returnNextProviderResponse(){
            providerCalls+=1;
            return Promise.resolve(responses.shift());
        }
    });
    const expected=[
        {code:'rate_limit_exceeded',retryable:true,status:429,retryAfterMs:2_000},
        {code:'concurrent_idempotent_requests',retryable:true,status:503,retryAfterMs:1_000},
        {code:'invalid_idempotent_request',retryable:false,status:422,retryAfterMs:0},
        {code:'validation_error',retryable:false,status:422,retryAfterMs:0},
        {code:'application_error',retryable:true,status:503,retryAfterMs:1_000},
        {code:'daily_quota_exceeded',retryable:false,status:422,retryAfterMs:0},
        {code:'resend_http_409',retryable:true,status:503,retryAfterMs:1_000,details:''},
        {code:'resend_http_422',retryable:false,status:422,retryAfterMs:0,details:['first detail',{message:'second detail'}]},
        {code:'resend_http_422',retryable:false,status:422,retryAfterMs:0,details:false},
        {code:'resend_http_422',retryable:false,status:422,retryAfterMs:0,details:null},
        {code:'resend_http_422',retryable:false,status:422,retryAfterMs:0,details:'First provider line\nComplete second provider line'},
        {code:'Provider Error / exact name',retryable:false,status:422,retryAfterMs:0,details:{name:'Provider Error / exact name',detail:{apiKey:'ordinary field'}}}
    ];
    for(let index=0;index<expected.length;index+=1){
        const result=await requestMail(instance,{
            reportKey:`provider-mapping-key-${String(index).padStart(4,'0')}`
        });
        const expectation=expected[index];
        assert.equal(result.response.status,expectation.status);
        assert.equal(result.body.error.code,expectation.code);
        assert.equal(result.body.error.retryable,expectation.retryable);
        assert.equal(result.body.error.uncertain,false);
        assert.equal(result.body.error.retryAfterMs??0,expectation.retryAfterMs);
        assert.equal(typeof result.body.error.message,'string');
        if(Object.hasOwn(expectation,'details')){
            assert.deepEqual(result.body.error.details,expectation.details);
        }
        if(index===0){
            assert.equal(result.body.error.details.message,'not returned');
        }
    }
    assert.equal(providerCalls,expected.length);
});

test('ambiguous provider outcomes never claim acceptance or delivery',async function testAmbiguousMappings(t){
    const responses=[
        new Error('synthetic transport failure'),
        jsonResponse({}),
        new Response('{invalid json',{status:200}),
        jsonResponse(['complete array',{message:'complete nested value'}]),
        jsonResponse(false),
        jsonResponse(null)
    ];
    const expectedDetails=[
        undefined,
        {},
        '{invalid json',
        ['complete array',{message:'complete nested value'}],
        false,
        null
    ];
    let providerCalls=0;
    const instance=await startGateway(t,{
        fetchImpl:function returnAmbiguousProviderOutcome(){
            providerCalls+=1;
            const next=responses.shift();
            if(next instanceof Error){
                return Promise.reject(next);
            }
            return Promise.resolve(next);
        }
    });
    for(let index=0;index<expectedDetails.length;index+=1){
        const result=await requestMail(instance,{
            reportKey:`ambiguous-result-key-${String(index).padStart(4,'0')}`
        });
        assert.equal(result.response.status,207);
        assert.equal(result.body.requestId.length>0,true);
        assert.equal(result.body.status,'delivery_uncertain');
        assert.equal(result.body.accepted,0);
        assert.equal(result.body.rejected,0);
        assert.equal(result.body.retryAfterMs,1_000);
        assert.equal(Object.hasOwn(result.body,'details'),true);
        assert.equal(Object.hasOwn(result.body,'providerId'),false);
        assert.equal(Object.hasOwn(result.body,'delivered'),false);
        if(index>0){
            assert.deepEqual(result.body.details,expectedDetails[index]);
        }
    }
    assert.equal(providerCalls,expectedDetails.length);
});

test('provider response reads reject unreadable streams and cancellation never blocks',async function testProviderReadBoundaries(t){
    let fallbackTextCalled=false;
    let bodyCancelCalled=false;
    let readerCancelCalled=false;
    const responses=[
        {
            body:{},
            headers:{get:function absentHeader(){return null;}},
            status:200,
            text:function forbiddenFallbackRead(){
                fallbackTextCalled=true;
                return Promise.resolve(JSON.stringify({id:ACCEPTED_PROVIDER_ID}));
            }
        },
        {
            body:{
                cancel:function cancelUnreadableBody(){
                    bodyCancelCalled=true;
                    return new Promise(function neverSettleBodyCancellation(){});
                }
            },
            headers:{get:function absentUnreadableBodyHeader(){return null;}},
            status:200
        },
        {
            body:{
                getReader:function createMalformedReader(){
                    return {
                        cancel:function cancelMalformedReader(){
                            readerCancelCalled=true;
                            return new Promise(function neverSettleReaderCancellation(){});
                        },
                        read:function readMalformedChunk(){
                            return Promise.resolve({
                                done:false,
                                value:'not-a-provider-chunk'
                            });
                        },
                        releaseLock:function releaseSyntheticReader(){}
                    };
                }
            },
            headers:{get:function absentStreamHeader(){return null;}},
            status:200
        }
    ];
    const instance=await startGateway(t,{
        fetchImpl:function returnSyntheticProviderBody(){
            return Promise.resolve(responses.shift());
        }
    });
    for(let index=0;index<3;index+=1){
        const result=await settleSoon(requestMail(instance,{
            reportKey:`provider-read-boundary-${String(index).padStart(4,'0')}`
        }));
        assert.equal(result.response.status,207);
        assert.equal(result.body.status,'delivery_uncertain');
    }
    assert.equal(fallbackTextCalled,false);
    assert.equal(bodyCancelCalled,true);
    assert.equal(readerCancelCalled,true);
});

test('provider timeout cancels the one attempt and returns an ambiguous result',async function testProviderTimeout(t){
    let providerCalls=0;
    let providerAborted=false;
    const instance=await startGateway(t,{
        fetchImpl:function waitForProviderCancellation(url,options){
            providerCalls+=1;
            return new Promise(function waitForAbort(resolve,reject){
                options.signal.addEventListener('abort',function rejectOnAbort(){
                    providerAborted=true;
                    reject(options.signal.reason);
                },{once:true});
            });
        },
        providerTimeoutMs:100
    });
    const result=await requestMail(instance,{reportKey:'provider-timeout-key-0001'});
    assert.equal(result.response.status,207);
    assert.equal(result.body.status,'delivery_uncertain');
    assert.equal(providerCalls,1);
    assert.equal(providerAborted,true);
});

test('concurrent sends preserve every complete request without SDK count limits',async function testConcurrentCompleteSends(t){
    const entered=[deferred(),deferred(),deferred()];
    const releases=[deferred(),deferred(),deferred()];
    const providerReports=[];
    let providerCalls=0;
    const completeText='Synthetic complete concurrent content.\n'.repeat(4_096);
    const instance=await startResendMailServer(gatewayOptions({
        fetchImpl:function holdSyntheticProviderAttempt(url,options){
            const index=providerCalls;
            providerCalls+=1;
            providerReports.push(JSON.parse(options.body));
            entered[index].resolve();
            return new Promise(function waitForSyntheticRelease(resolve,reject){
                function finishAccepted(){
                    options.signal.removeEventListener('abort',finishAborted);
                    resolve(jsonResponse({id:`${ACCEPTED_PROVIDER_ID}-${String(index)}`}));
                }
                function finishAborted(){
                    reject(options.signal.reason);
                }
                options.signal.addEventListener('abort',finishAborted,{once:true});
                releases[index].promise.then(finishAccepted,reject);
            });
        }
    }));
    t.after(async function releaseAndCloseConcurrentGateway(){
        for(const release of releases){release.resolve();}
        await instance.close();
    });

    const requests=[0,1,2].map(function createConcurrentRequest(index){
        return requestMail(instance,{
            body:validReport({text:`${completeText}${String(index)}`}),
            reportKey:`concurrent-complete-key-${String(index)}`
        });
    });
    await Promise.all(entered.map(function waitForProvider(entry){return entry.promise;}));
    assert.equal(providerCalls,3);
    for(const release of releases){release.resolve();}
    const results=await Promise.all(requests);
    assert.deepEqual(results.map(function responseStatus(entry){return entry.response.status;}),[202,202,202]);
    assert.deepEqual(
        providerReports.map(function completeProviderText(entry){return entry.text;}),
        [0,1,2].map(function expectedCompleteText(index){return `${completeText}${String(index)}`;})
    );
});

test('complete long request and provider response bodies are accepted',async function testCompleteLongBodies(t){
    const requestText='Synthetic complete request content.\n'.repeat(16_384);
    const providerDetail='Synthetic complete provider response content.\n'.repeat(16_384);
    let providerReport=null;
    const instance=await startGateway(t,{
        fetchImpl:function returnCompleteProviderResponse(url,options){
            providerReport=JSON.parse(options.body);
            return jsonResponse({detail:providerDetail,id:ACCEPTED_PROVIDER_ID});
        }
    });
    const result=await requestMail(instance,{
        body:validReport({
            metadata:{complete:'Synthetic provider-neutral extension.'},
            text:requestText
        }),
        reportKey:'complete-long-content-key-0001'
    });
    assert.equal(result.response.status,202);
    assert.equal(result.body.status,'accepted');
    assert.equal(result.body.providerId,ACCEPTED_PROVIDER_ID);
    assert.equal(result.body.providerResponse.detail,providerDetail);
    assert.equal(providerReport.text,requestText);
    assert.deepEqual(providerReport.metadata,{complete:'Synthetic provider-neutral extension.'});
});

test(
    'closing the handler cancels a different-IP subscription verification before a provider attempt',
    async function testVerificationCancellation(t) {
        const entered = deferred();
        const verifierAborted = deferred();
        let providerCalls = 0;
        const handler = createGatewayHandler(
            t,
            {
                verifySubscription: function waitForVerificationCancellation({signal}) {
                    entered.resolve();
                    return new Promise(
                        function holdVerification(resolve, reject) {
                            signal.addEventListener(
                                'abort',
                                function rejectCancelledVerification() {
                                    verifierAborted.resolve();
                                    reject(signal.reason);
                                },
                                {once: true}
                            );
                        }
                    );
                },
                fetchImpl: function countProviderAttemptBeforeVerification() {
                    providerCalls += 1;
                    return defaultFetch();
                }
            }
        );
        const request = requestHandlerMail(handler);
        await entered.promise;
        const closing = handler.close();
        await verifierAborted.promise;
        const result = await request;
        assert.equal(result.response.status, 408);
        assert.equal(result.body.error.code, 'mail_request_cancelled');
        assert.equal(providerCalls, 0);
        await closing;
    }
);

test('closing the gateway aborts active provider work and drains lifecycle',async function testCancellationAndDrain(t){
    const entered=deferred();
    const providerAborted=deferred();
    const instance=await startResendMailServer(gatewayOptions({
        fetchImpl:function holdProviderUntilClose(url,options){
            entered.resolve();
            return new Promise(function waitForClose(resolve,reject){
                options.signal.addEventListener('abort',function rejectClosedProvider(){
                    providerAborted.resolve();
                    reject(options.signal.reason);
                },{once:true});
            });
        }
    }));
    t.after(function ensureGatewayClosed(){return instance.close();});
    const request=requestMail(instance,{reportKey:'close-cancellation-key-0001'});
    await entered.promise;
    const firstClose=instance.close();
    const secondClose=instance.close();
    assert.equal(firstClose,secondClose);
    await providerAborted.promise;
    const result=await request;
    assert.equal(result.response.status,207);
    assert.equal(result.body.status,'delivery_uncertain');
    await firstClose;
    await instance.lifecycle;
});

test('mail gateway routes Resend API keys by effective From domain with case-insensitive matching and default fallback',async function testDomainApiKeyRouting(t){
    const precrisisKey='re_synthetic_precrisis_gateway_key';
    const alertsKey='re_synthetic_alerts_gateway_key';
    const providerCalls=[];
    const events=[];
    const originalConsoleError=console.error;
    const loggedErrors=[];
    console.error=function captureConsoleError(...args){
        loggedErrors.push(args.map(value=>typeof value==='string'?value:JSON.stringify(value)).join(' '));
    };
    t.after(function restoreConsoleError(){
        console.error=originalConsoleError;
    });

    const instance=await startGateway(t,{
        from:undefined,
        domainApiKeys:{
            'Mail.PreCrisis.AI':precrisisKey,
            'alerts.example.test':alertsKey
        },
        onEvent:function captureRoutingEvent(event){
            events.push(event);
            if(event.type==='mail.provider.started'&&event.report?.subject==='Trigger observer error'){
                throw new Error('Synthetic observer failure.');
            }
        },
        fetchImpl:async function captureRoutedResendCall(url,options){
            providerCalls.push({
                url,
                authorization:options.headers.Authorization,
                body:JSON.parse(options.body)
            });
            if(JSON.parse(options.body).subject==='Trigger Resend rejection'){
                return jsonResponse({name:'validation_error',message:'Domain test rejection.'},{status:422});
            }
            return defaultFetch();
        }
    });

    const cases=[
        {
            name:'display-name From',
            from:'PreCrisis <session@mail.precrisis.ai>',
            expectedKey:precrisisKey
        },
        {
            name:'display-name with @ and mixed-case domain',
            from:'"PreCrisis @ HQ" <Clinical@Mail.PreCrisis.AI>',
            expectedKey:precrisisKey
        },
        {
            name:'bare From',
            from:'urgent@mail.precrisis.ai',
            expectedKey:precrisisKey
        },
        {
            name:'bare uppercase From',
            from:'SUPPORT@ALERTS.EXAMPLE.TEST',
            expectedKey:alertsKey
        },
        {
            name:'unmatched domain falls back to default',
            from:'TWiN <connect@mail.thewizardnexus.com>',
            expectedKey:API_KEY
        },
        {
            name:'missing From falls back to default',
            from:undefined,
            expectedKey:API_KEY
        },
        {
            name:'malformed From falls back to default',
            from:'Display Name without-brackets@mail.precrisis.ai',
            expectedKey:API_KEY
        },
        {
            name:'observer error keeps secrets out of logs and events',
            from:'PreCrisis <session@mail.precrisis.ai>',
            subject:'Trigger observer error',
            expectedKey:precrisisKey
        },
        {
            name:'provider rejection keeps secrets out of error response and events',
            from:'PreCrisis <session@mail.precrisis.ai>',
            subject:'Trigger Resend rejection',
            expectedKey:precrisisKey,
            expectedStatus:422
        }
    ];

    const responses=[];
    for(let index=0;index<cases.length;index+=1){
        const entry=cases[index];
        const report=validReport({
            ...(entry.from===undefined?{}:{from:entry.from}),
            ...(entry.subject?{subject:entry.subject}:{})
        });
        const response=await requestMail(instance,{
            body:report,
            reportKey:`domain-routing-key-${String(index)}`
        });
        assert.equal(response.response.status,entry.expectedStatus??202,entry.name);
        responses.push(response);
    }

    assert.deepEqual(
        providerCalls.map(call=>call.authorization),
        cases.map(entry=>`Bearer ${entry.expectedKey}`)
    );
    assert.equal(providerCalls[0].body.from,'PreCrisis <session@mail.precrisis.ai>');
    assert.equal(providerCalls[2].body.from,'urgent@mail.precrisis.ai');
    assert.equal(loggedErrors.length,1);

    const serializedLeakCheck=JSON.stringify({events,responses,loggedErrors});
    for(const secret of [API_KEY,precrisisKey,alertsKey,SUBSCRIPTION_KEY]){
        assert.equal(serializedLeakCheck.includes(secret),false);
    }
});

test('mail gateway effective configured from override governs domainApiKeys routing',async function testConfiguredFromOverrideRouting(t){
    const precrisisKey='re_synthetic_precrisis_override_key';
    const providerCalls=[];
    const overriddenToMatched=await startGateway(t,{
        from:'PreCrisis Override <override@mail.precrisis.ai>',
        domainApiKeys:{'mail.precrisis.ai':precrisisKey},
        fetchImpl:async function captureMatchedOverride(_url,options){
            providerCalls.push({
                authorization:options.headers.Authorization,
                from:JSON.parse(options.body).from
            });
            return defaultFetch();
        }
    });
    const matchedResult=await requestMail(overriddenToMatched,{
        body:validReport({from:'caller@unmatched.example.test'}),
        reportKey:'override-matched-domain-key'
    });
    assert.equal(matchedResult.response.status,202);
    assert.deepEqual(providerCalls[0],{
        authorization:`Bearer ${precrisisKey}`,
        from:'PreCrisis Override <override@mail.precrisis.ai>'
    });

    const overriddenToDefault=await startGateway(t,{
        from:'Default Override <ops@mail.thewizardnexus.com>',
        domainApiKeys:{'mail.precrisis.ai':precrisisKey},
        fetchImpl:async function captureDefaultOverride(_url,options){
            providerCalls.push({
                authorization:options.headers.Authorization,
                from:JSON.parse(options.body).from
            });
            return defaultFetch();
        }
    });
    const fallbackResult=await requestMail(overriddenToDefault,{
        body:validReport({from:'PreCrisis <session@mail.precrisis.ai>'}),
        reportKey:'override-fallback-domain-key'
    });
    assert.equal(fallbackResult.response.status,202);
    assert.deepEqual(providerCalls[1],{
        authorization:`Bearer ${API_KEY}`,
        from:'Default Override <ops@mail.thewizardnexus.com>'
    });
});

test('mail gateway rejects invalid domainApiKeys configuration before binding without exposing secrets',function testInvalidDomainApiKeys(){
    const privateLeak='re_synthetic_must_never_leak_config_error';
    for(const invalid of [
        'not-an-object',
        [],
        {'':'re_synthetic'},
        {'user@mail.precrisis.ai':'re_synthetic'},
        {'mail.precrisis.ai':''},
        {'mail.precrisis.ai':123},
        {'mail.precrisis.ai':privateLeak,'MAIL.PRECRISIS.AI':privateLeak}
    ]){
        assert.throws(
            function rejectInvalidDomainApiKeys(){
                createResendMailRequestHandler(gatewayOptions({domainApiKeys:invalid}));
            },
            function checkConfigError(error){
                assert.equal(error?.code,'ARCANE_MAIL_CONFIG_INVALID');
                assert.equal(error.message.includes(privateLeak),false);
                return true;
            }
        );
    }
});

test(
    'mail gateway rejects forged *.precrisis.ai origins without credentials and blocks arbitrary recipients',
    async function testForgedOriginUnauthenticatedRejection(t) {
        let providerCalls = 0;
        const instance = await startResendMailServer({
            allowedOrigins: [
                'https://precrisis.ai',
                'https://ai.precrisis.ai',
                'https://warrior-spirit.precrisis.ai'
            ],
            apiKey: API_KEY,
            auth: {
                tokenSigningSecrets: ['signing-secret-primary-0001']
            },
            fetchImpl: async function countUnexpectedProviderCalls() {
                providerCalls += 1;
                return defaultFetch();
            },
            host: '127.0.0.1',
            port: 0
        });
        t.after(() => instance.close());

        for (const forgedOrigin of [
            'https://precrisis.ai',
            'https://ai.precrisis.ai',
            'https://warrior-spirit.precrisis.ai'
        ]) {
            const forged = await rawRequest(instance, {
                body: JSON.stringify(validReport({to: ['arbitrary-victim@outside.example.test']})),
                headers: {
                    'Content-Type': 'application/json',
                    'Idempotency-Key': `forged-${forgedOrigin}`,
                    'Origin': forgedOrigin,
                    'X-Mail-App': 'precrisis'
                }
            });
            assert.equal(forged.statusCode, 401, forgedOrigin);
            assert.equal(forged.body.error.code, 'mail_auth_required');
            assert.equal(forged.headers['access-control-allow-origin'], forgedOrigin);
        }

        const unlistedOrigin = await rawRequest(instance, {
            body: JSON.stringify(validReport({to: ['arbitrary-victim@outside.example.test']})),
            headers: {
                'Content-Type': 'application/json',
                'Idempotency-Key': 'forged-evil-origin',
                'Origin': 'https://evil.precrisis.ai.attacker.test',
                'X-Mail-App': 'precrisis'
            }
        });
        assert.equal(unlistedOrigin.statusCode, 403);
        assert.equal(unlistedOrigin.body.error.code, 'mail_origin_not_allowed');
        assert.equal(unlistedOrigin.headers['access-control-allow-origin'], undefined);

        const noOrigin = await rawRequest(instance, {
            body: JSON.stringify(validReport({to: ['arbitrary-victim@outside.example.test']})),
            headers: {
                'Content-Type': 'application/json',
                'Idempotency-Key': 'no-origin-unauth'
            }
        });
        assert.equal(noOrigin.statusCode, 401);
        assert.equal(providerCalls, 0);
    }
);

test(
    'mail gateway devMode is strictly loopback-only and fails closed on public hosts',
    async function testDevModeLoopbackOnly(t) {
        await assert.rejects(
            startResendMailServer({
                apiKey: API_KEY,
                devMode: true,
                port: 0
            }),
            error => error?.code === 'ARCANE_MAIL_CONFIG_INVALID' && error.message.includes('loopback')
        );
        await assert.rejects(
            startResendMailServer({
                apiKey: API_KEY,
                devMode: true,
                host: '0.0.0.0',
                port: 0
            }),
            error => error?.code === 'ARCANE_MAIL_CONFIG_INVALID'
        );

        const localDev = await startResendMailServer({
            apiKey: API_KEY,
            devMode: true,
            fetchImpl: defaultFetch,
            host: '127.0.0.1',
            port: 0
        });
        t.after(() => localDev.close());
        assert.equal(localDev.callerAuthentication, 'dev-mode');
        assert.equal(localDev.devMode, true);
    }
);

test(
    'mail gateway authenticates browser and native callers via signed capability tokens and supports secret rotation',
    async function testSignedCapabilityTokensAndRotation(t) {
        const oldSecret = 'old-signing-secret-0001';
        const newSecret = 'new-signing-secret-0002';
        const retiredSecret = 'retired-signing-secret-0003';
        let nowMs = 1_700_000_000_000;
        const providerCalls = [];

        const instance = await startResendMailServer({
            allowedOrigins: ['https://ai.precrisis.ai'],
            apiKey: API_KEY,
            auth: {
                maxTokenTtlSeconds: 3600,
                tokenSigningSecrets: [newSecret, oldSecret]
            },
            clock: () => nowMs,
            fetchImpl: async function captureAuthorizedCall(_url, options) {
                providerCalls.push(JSON.parse(options.body));
                return defaultFetch();
            },
            host: '127.0.0.1',
            port: 0
        });
        t.after(() => instance.close());
        assert.equal(instance.callerAuthentication, 'authenticated');

        const browserToken = mintMailCapabilityToken({
            app: 'precrisis',
            sub: 'sub_browser_123',
            ttlSeconds: 900,
            signingSecret: oldSecret,
            tokenPrefix: 'twin-v1',
            nowMs
        });
        const browserAccepted = await rawRequest(instance, {
            body: JSON.stringify(validReport()),
            headers: {
                'Content-Type': 'application/json',
                'Idempotency-Key': 'browser-signed-token-1',
                'Origin': 'https://ai.precrisis.ai',
                'X-Mail-App': 'precrisis',
                'Authorization': `Bearer ${browserToken}`
            }
        });
        assert.equal(browserAccepted.statusCode, 202);
        assert.equal(browserAccepted.headers['access-control-allow-origin'], 'https://ai.precrisis.ai');

        const nativeToken = mintMailCapabilityToken({
            app: 'precrisis',
            sub: 'native-cli-worker',
            ttlSeconds: 600,
            signingSecret: newSecret,
            tokenPrefix: 'amail-v1',
            nowMs
        });
        const nativeAccepted = await rawRequest(instance, {
            body: JSON.stringify(validReport()),
            headers: {
                'Content-Type': 'application/json',
                'Idempotency-Key': 'native-signed-token-1',
                'Authorization': `Bearer ${nativeToken}`
            }
        });
        assert.equal(nativeAccepted.statusCode, 202);
        assert.equal(providerCalls.length, 2);

        const expiredToken = mintMailCapabilityToken({
            app: 'precrisis',
            ttlSeconds: 60,
            signingSecret: newSecret,
            nowMs: nowMs - 120_000
        });
        const expiredResult = await rawRequest(instance, {
            body: JSON.stringify(validReport()),
            headers: {
                'Content-Type': 'application/json',
                'Idempotency-Key': 'expired-signed-token',
                'Authorization': `Bearer ${expiredToken}`
            }
        });
        assert.equal(expiredResult.statusCode, 401);
        assert.equal(expiredResult.body.error.code, 'mail_token_invalid');

        const overTtlToken = mintMailCapabilityToken({
            app: 'precrisis',
            ttlSeconds: 7200,
            signingSecret: newSecret,
            nowMs
        });
        const overTtlResult = await rawRequest(instance, {
            body: JSON.stringify(validReport()),
            headers: {
                'Content-Type': 'application/json',
                'Idempotency-Key': 'over-ttl-signed-token',
                'Authorization': `Bearer ${overTtlToken}`
            }
        });
        assert.equal(overTtlResult.statusCode, 401);

        const retiredToken = mintMailCapabilityToken({
            app: 'precrisis',
            ttlSeconds: 600,
            signingSecret: retiredSecret,
            nowMs
        });
        const retiredResult = await rawRequest(instance, {
            body: JSON.stringify(validReport()),
            headers: {
                'Content-Type': 'application/json',
                'Idempotency-Key': 'retired-signed-token',
                'Authorization': `Bearer ${retiredToken}`
            }
        });
        assert.equal(retiredResult.statusCode, 401);

        const wrongAppResult = await rawRequest(instance, {
            body: JSON.stringify(validReport()),
            headers: {
                'Content-Type': 'application/json',
                'Idempotency-Key': 'mismatched-app-signed-token',
                'X-Mail-App': 'BOSS',
                'Authorization': `Bearer ${nativeToken}`
            }
        });
        assert.equal(wrongAppResult.statusCode, 401);
        assert.equal(Boolean(verifyMailCapabilityToken(nativeToken, [newSecret], {nowMs})), true);
        assert.equal(providerCalls.length, 2);
    }
);

test(
    'mail gateway supports native HMAC request signing, rotation, preflight headers, and MailTransport HMAC delivery',
    async function testHmacRequestSigningAndTransport(t) {
        const oldHmacSecret = 'hmac-secret-old-0001';
        const newHmacSecret = 'hmac-secret-new-0002';
        let nowMs = 1_700_000_000_000;
        const providerCalls = [];

        const instance = await startResendMailServer({
            allowedOrigins: ['https://ai.precrisis.ai'],
            apiKey: API_KEY,
            auth: {
                hmacSecrets: {
                    precrisis: [
                        {id: 'key-2', secret: newHmacSecret},
                        {id: 'key-1', secret: oldHmacSecret}
                    ]
                },
                hmacWindowMs: 300_000
            },
            clock: () => nowMs,
            fetchImpl: async function captureHmacCalls(_url, options) {
                providerCalls.push(JSON.parse(options.body));
                return defaultFetch();
            },
            host: '127.0.0.1',
            port: 0
        });
        t.after(() => instance.close());

        const preflight = await fetch(instance.url, {
            method: 'OPTIONS',
            headers: {
                Origin: 'https://ai.precrisis.ai',
                'Access-Control-Request-Method': 'POST',
                'Access-Control-Request-Headers': 'content-type, idempotency-key, x-mail-app, x-mail-timestamp, x-mail-signature'
            }
        });
        assert.equal(preflight.status, 204);
        assert.match(preflight.headers.get('access-control-allow-headers'), /X-Mail-Signature/u);
        assert.match(preflight.headers.get('access-control-allow-headers'), /X-Mail-Timestamp/u);

        const bodyString = JSON.stringify(validReport());
        const signedHeaders = signMailRequestHeaders({
            appName: 'precrisis',
            body: bodyString,
            idempotencyKey: 'hmac-native-1',
            keyId: 'key-1',
            secret: oldHmacSecret,
            timestamp: Math.floor(nowMs / 1000)
        });
        const hmacAccepted = await rawRequest(instance, {
            body: bodyString,
            headers: {
                'Content-Type': 'application/json',
                'Idempotency-Key': 'hmac-native-1',
                ...signedHeaders
            }
        });
        assert.equal(hmacAccepted.statusCode, 202);

        const tampered = await rawRequest(instance, {
            body: JSON.stringify(validReport({to: ['attacker@evil.example.test']})),
            headers: {
                'Content-Type': 'application/json',
                'Idempotency-Key': 'hmac-native-1',
                ...signedHeaders
            }
        });
        assert.equal(tampered.statusCode, 401);
        assert.equal(tampered.body.error.code, 'mail_hmac_invalid');

        const staleHeaders = signMailRequestHeaders({
            appName: 'precrisis',
            body: bodyString,
            idempotencyKey: 'hmac-native-stale',
            keyId: 'key-2',
            secret: newHmacSecret,
            timestamp: Math.floor((nowMs - 600_000) / 1000)
        });
        const staleRejected = await rawRequest(instance, {
            body: bodyString,
            headers: {
                'Content-Type': 'application/json',
                'Idempotency-Key': 'hmac-native-stale',
                ...staleHeaders
            }
        });
        assert.equal(staleRejected.statusCode, 401);

        const transportResult = await sendMailReport({
            appName: 'precrisis',
            endpoint: instance.url,
            hmacSecret: newHmacSecret,
            keyId: 'key-2',
            report: validReport(),
            reportKey: 'hmac-transport-1',
            timestamp: Math.floor(nowMs / 1000)
        });
        assert.equal(transportResult.sent, true);
        assert.equal(providerCalls.length, 2);
    }
);

test(
    'mail gateway supports gatewayTokens/appTokens rotation and remote verificationUrl with TTL cache',
    async function testTokenRotationAndRemoteVerification(t) {
        let verifyCalls = 0;
        let verifierMode = 'active';
        let nowMs = 1_700_000_000_000;
        const rotatedGatewayNew = 'gw-token-new-0001';
        const rotatedGatewayOld = 'gw-token-old-0002';
        const appToken = 'app-token-boss-0003';
        const activeSubKey = 'sub_active_remote_0004';
        const verificationUrl = 'https://verification.example.test/check';

        const instance = await startResendMailServer({
            apiKey: API_KEY,
            auth: {
                appTokens: {BOSS: [appToken]},
                gatewayTokens: [rotatedGatewayNew, rotatedGatewayOld],
                verificationCacheTtlMs: 30_000,
                verificationUrl
            },
            clock: () => nowMs,
            fetchImpl: async function routeFetch(url, options) {
                if (url === verificationUrl) {
                    verifyCalls += 1;
                    if (verifierMode === 'unavailable') {
                        return jsonResponse({ok: false, status: 'VERIFICATION_UNAVAILABLE'}, {status: 503});
                    }
                    const payload = JSON.parse(options.body);
                    if (payload.appName === 'precrisis' && payload.subscriptionKey === activeSubKey) {
                        return jsonResponse({ok: true, appName: 'precrisis', status: 'active'});
                    }
                    return jsonResponse({ok: false, status: 'canceled'}, {status: 403});
                }
                return defaultFetch();
            },
            host: '127.0.0.1',
            port: 0
        });
        t.after(() => instance.close());

        for (const [index, token] of [rotatedGatewayNew, rotatedGatewayOld].entries()) {
            const res = await rawRequest(instance, {
                body: JSON.stringify(validReport()),
                headers: {
                    'Content-Type': 'application/json',
                    'Idempotency-Key': `gw-rot-${index}`,
                    'Authorization': `Bearer ${token}`
                }
            });
            assert.equal(res.statusCode, 202);
        }

        const appRes = await rawRequest(instance, {
            body: JSON.stringify(validReport()),
            headers: {
                'Content-Type': 'application/json',
                'Idempotency-Key': 'app-token-1',
                'X-Mail-App': 'BOSS',
                'Authorization': `Bearer ${appToken}`
            }
        });
        assert.equal(appRes.statusCode, 202);

        const subRes1 = await rawRequest(instance, {
            body: JSON.stringify(validReport()),
            headers: {
                'Content-Type': 'application/json',
                'Idempotency-Key': 'sub-remote-1',
                'X-Mail-App': 'precrisis',
                'Authorization': `Bearer ${activeSubKey}`
            }
        });
        assert.equal(subRes1.statusCode, 202);
        const subRes2 = await rawRequest(instance, {
            body: JSON.stringify(validReport()),
            headers: {
                'Content-Type': 'application/json',
                'Idempotency-Key': 'sub-remote-2',
                'X-Mail-App': 'precrisis',
                'Authorization': `Bearer ${activeSubKey}`
            }
        });
        assert.equal(subRes2.statusCode, 202);
        assert.equal(verifyCalls, 1);

        const badSub = await rawRequest(instance, {
            body: JSON.stringify(validReport()),
            headers: {
                'Content-Type': 'application/json',
                'Idempotency-Key': 'sub-remote-bad',
                'X-Mail-App': 'precrisis',
                'Authorization': 'Bearer sub_invalid_999'
            }
        });
        assert.equal(badSub.statusCode, 401);
        assert.equal(badSub.body.error.code, 'mail_subscription_invalid');

        verifierMode = 'unavailable';
        nowMs += 31_000;
        const outage = await rawRequest(instance, {
            body: JSON.stringify(validReport()),
            headers: {
                'Content-Type': 'application/json',
                'Idempotency-Key': 'sub-remote-outage',
                'X-Mail-App': 'precrisis',
                'Authorization': `Bearer ${activeSubKey}`
            }
        });
        assert.equal(outage.statusCode, 503);
        assert.equal(outage.body.error.retryable, true);
    }
);

test(
    'mail gateway enforces rate limits, recipient authorization, and redacted audit metadata',
    async function testRateLimitingRecipientPolicyAndAuditRedaction(t) {
        const signingSecret = 'audit-signing-secret-0001';
        const secretBody = 'CONFIDENTIAL CLINICAL BODY MUST NOT BE AUDITED';
        const secretSubject = 'CONFIDENTIAL SUBJECT MUST NOT BE AUDITED';
        const auditRecords = [];
        const loggerRecords = [];
        let providerCalls = 0;

        const instance = await startResendMailServer({
            allowedOrigins: ['https://ai.precrisis.ai'],
            apiKey: API_KEY,
            auditLogger: {
                info: record => loggerRecords.push(record),
                warn: record => loggerRecords.push(record)
            },
            auth: {
                tokenSigningSecrets: [signingSecret]
            },
            fetchImpl: async function countSafeProviderCalls() {
                providerCalls += 1;
                return defaultFetch();
            },
            host: '127.0.0.1',
            onAuditEvent: record => auditRecords.push(record),
            port: 0,
            rateLimit: {
                authFailureMax: 2,
                authFailureWindowMs: 60_000,
                max: 2,
                windowMs: 60_000
            },
            recipientDomainAllowlist: ['authorized.example.test']
        });
        t.after(() => instance.close());

        const scopedToken = mintMailCapabilityToken({
            app: 'precrisis',
            sub: 'user_42',
            allowedRecipients: ['only-me@authorized.example.test'],
            allowedFromDomains: ['mail.precrisis.ai'],
            signingSecret
        });

        // 1. Token-scoped recipient rejection
        const wrongRecipient = await rawRequest(instance, {
            body: JSON.stringify(validReport({
                from: 'PreCrisis <session@mail.precrisis.ai>',
                to: ['someone-else@authorized.example.test'],
                subject: secretSubject,
                text: secretBody
            })),
            headers: {
                'Content-Type': 'application/json',
                'Idempotency-Key': 'scope-recipient-deny',
                'Authorization': `Bearer ${scopedToken}`
            }
        });
        assert.equal(wrongRecipient.statusCode, 403);
        assert.equal(wrongRecipient.body.error.code, 'mail_recipient_not_allowed');

        // 2. Valid scoped send succeeds (consumes 2nd authenticated slot in rate limiter)
        const allowedSend = await rawRequest(instance, {
            body: JSON.stringify(validReport({
                from: 'PreCrisis <session@mail.precrisis.ai>',
                to: ['only-me@authorized.example.test'],
                subject: secretSubject,
                text: secretBody
            })),
            headers: {
                'Content-Type': 'application/json',
                'Idempotency-Key': 'scope-recipient-allow',
                'Origin': 'https://ai.precrisis.ai',
                'Authorization': `Bearer ${scopedToken}`
            }
        });
        assert.equal(allowedSend.statusCode, 202);
        assert.equal(providerCalls, 1);

        // 3. Authenticated burst exceeds rateLimit.max (2) -> 429
        const rateLimited = await rawRequest(instance, {
            body: JSON.stringify(validReport({
                from: 'PreCrisis <session@mail.precrisis.ai>',
                to: ['only-me@authorized.example.test']
            })),
            headers: {
                'Content-Type': 'application/json',
                'Idempotency-Key': 'rate-limit-3',
                'Authorization': `Bearer ${scopedToken}`
            }
        });
        assert.equal(rateLimited.statusCode, 429);
        assert.equal(rateLimited.body.error.code, 'mail_rate_limit_exceeded');
        assert.equal(rateLimited.body.error.retryable, true);
        assert.ok(Number(rateLimited.headers['retry-after']) >= 1);

        // 4. Auth failure throttling (authFailureMax: 2), even with spoofed X-Forwarded-For
        for (let attempt = 0; attempt < 2; attempt += 1) {
            const fail = await rawRequest(instance, {
                body: JSON.stringify(validReport()),
                headers: {
                    'Content-Type': 'application/json',
                    'Idempotency-Key': `brute-${attempt}`,
                    'Origin': 'https://ai.precrisis.ai',
                    'X-Forwarded-For': `198.51.100.${attempt + 1}`
                }
            });
            assert.equal(fail.statusCode, 401);
        }
        const bruteBlocked = await rawRequest(instance, {
            body: JSON.stringify(validReport()),
            headers: {
                'Content-Type': 'application/json',
                'Idempotency-Key': 'brute-3',
                'Origin': 'https://ai.precrisis.ai',
                'X-Forwarded-For': '198.51.100.99'
            }
        });
        assert.equal(bruteBlocked.statusCode, 429);
        assert.equal(bruteBlocked.body.error.code, 'mail_rate_limit_exceeded');
        assert.equal(providerCalls, 1);

        await instance.close();
        assert.ok(auditRecords.length >= 6);
        assert.equal(loggerRecords.length, auditRecords.length);

        const acceptedAudit = auditRecords.find(entry => entry.idempotencyKey === 'scope-recipient-allow');
        assert.equal(acceptedAudit.outcome, 'accepted');
        assert.equal(acceptedAudit.authMethod, 'signed_token');
        assert.equal(acceptedAudit.appId, 'precrisis');
        assert.equal(acceptedAudit.subjectId, 'user_42');
        assert.equal(acceptedAudit.fromDomain, 'mail.precrisis.ai');
        assert.equal(acceptedAudit.recipientCount, 1);

        const serializedAudit = JSON.stringify({auditRecords, loggerRecords});
        for (const forbidden of [
            API_KEY,
            signingSecret,
            scopedToken,
            secretBody,
            secretSubject,
            'only-me@authorized.example.test'
        ]) {
            assert.equal(serializedAudit.includes(forbidden), false, `Audit leaked ${forbidden}`);
        }
    }
);

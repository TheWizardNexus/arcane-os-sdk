import assert from 'node:assert/strict';
import {setImmediate as nextTurn} from 'node:timers/promises';
import test from '../src/testing.mjs';
import {arcaneLogging,readArcaneDeveloperMode} from 'arcane-os/logging';
import {arcaneEvents,createArcaneEventSource} from 'arcane-os/event-manager';
import Errors from '../runtime/arcane/modules/Errors.js';
import {createSpeechWorkerClient} from '../browser-runtime/ai/speech-worker-client.mjs';
import {SPEECH_WORKER_PROTOCOL} from '../browser-runtime/ai/speech-worker-runtime.mjs';

function captureLoggingEnvironment(t,user){
    const originalProperties=new Map();
    for(const name of ['console','user','Worker']){
        originalProperties.set(name,Object.getOwnPropertyDescriptor(globalThis,name));
    }
    t.after(function restoreLoggingEnvironment(){
        for(const [name,descriptor] of originalProperties){
            if(descriptor){
                Object.defineProperty(globalThis,name,descriptor);
            }else{
                delete globalThis[name];
            }
        }
    });
    const calls=[];
    globalThis.console={
        info(...args){calls.push({method:'info',args});},
        warn(...args){calls.push({method:'warn',args});},
        error(...args){calls.push({method:'error',args});},
        trace(...args){calls.push({method:'trace',args});}
    };
    globalThis.user=user;
    return calls;
}

function speechWorkerTrace(calls,phase){
    return calls.find(function findSpeechWorkerPhase(call){
        return call.args[0]==='[Arcane speech worker]'&&call.args[1]?.phase===phase;
    })?.args[1];
}

test('developer diagnostics stay silent until the shared user is ready and enabled',function developerModeReadiness(t){
    const calls=captureLoggingEnvironment(t,undefined);
    for(const user of [undefined,{ready:false,developer:true},{ready:true,developer:false},{ready:true,developer:'true'}]){
        globalThis.user=user;
        assert.equal(arcaneLogging.enabled,false);
        arcaneLogging.log('complete log');
        arcaneLogging.info('complete info');
        arcaneLogging.debug('complete debug');
    }
    assert.deepEqual(calls,[]);
    assert.equal(readArcaneDeveloperMode({}),null);
    assert.equal(readArcaneDeveloperMode({user:{ready:false,developer:true}}),null);
    assert.equal(readArcaneDeveloperMode({user:{ready:true,developer:false}}),false);
});

test('one existing developer preference changes every diagnostic method immediately',function developerModeLiveToggle(t){
    const user={ready:true,developer:false};
    const calls=captureLoggingEnvironment(t,user);
    assert.equal(arcaneLogging,globalThis.arcaneLogging);
    assert.equal(arcaneLogging,globalThis[Symbol.for('arcane.logging')]);
    user.developer=true;
    assert.equal(arcaneLogging.enabled,true);
    arcaneLogging.log('log enabled');
    arcaneLogging.info('info enabled');
    arcaneLogging.debug('debug enabled');
    user.developer=false;
    assert.equal(arcaneLogging.enabled,false);
    arcaneLogging.log('log disabled');
    arcaneLogging.info('info disabled');
    arcaneLogging.debug('debug disabled');
    globalThis.user={ready:true,developer:true};
    arcaneLogging.debug('replacement user enabled');
    globalThis.user.ready=false;
    arcaneLogging.info('replacement user waiting');
    assert.deepEqual(calls,[
        {method:'info',args:['log enabled']},
        {method:'info',args:['info enabled']},
        {method:'info',args:['debug enabled']},
        {method:'info',args:['replacement user enabled']}
    ]);
});

test('diagnostic arguments retain complete text and original nested and cyclic values',function completeDiagnosticArguments(t){
    const calls=captureLoggingEnvironment(t,{ready:true,developer:true});
    const text='  Original speech text, punctuation!\nSecond line: café, 日本語.  \n'.repeat(2000);
    const nested={text,output:{paragraphs:[text,'  final line\n']}};
    nested.self=nested;
    const samples=new Float32Array([0,-0.5,0.25,1]);
    const failure=new Error('Complete original error',{cause:nested});
    failure.code='SYNTHETIC_DIAGNOSTIC_ERROR';
    const marker=Symbol('original marker');
    const callable=function originalDiagnosticCallable(){return nested;};
    const args=[text,nested,samples,failure,marker,callable,7n,undefined,null];
    arcaneLogging.debug(...args);
    assert.equal(calls.length,1);
    assert.equal(calls[0].method,'info');
    assert.equal(calls[0].args.length,args.length);
    for(const [index,value] of args.entries()){
        assert.equal(calls[0].args[index],value);
    }
    assert.equal(calls[0].args[1].self,nested);
    assert.equal(calls[0].args[3].code,'SYNTHETIC_DIAGNOSTIC_ERROR');
    assert.deepEqual(Array.from(samples),[0,-0.5,0.25,1]);
});

test('warnings errors and failure traces remain visible before user readiness and when developer mode is off',function failureDiagnosticsRemainVisible(t){
    const calls=captureLoggingEnvironment(t,undefined);
    const failure=new Error('Original failure');
    const detail={full:'  complete diagnostic\n'};
    arcaneLogging.warn('warning',detail);
    arcaneLogging.error('error',failure);
    globalThis.user={ready:true,developer:false};
    arcaneLogging.warn('disabled warning',detail);
    arcaneLogging.error('disabled error',failure);
    arcaneLogging.trace('failure trace',failure);
    assert.deepEqual(calls,[
        {method:'warn',args:['warning',detail]},
        {method:'error',args:['error',failure]},
        {method:'warn',args:['disabled warning',detail]},
        {method:'error',args:['disabled error',failure]},
        {method:'trace',args:['failure trace',failure]}
    ]);
});

test('unavailable or throwing consoles and preference getters cannot change the observed operation',function diagnosticFailureIsObservational(t){
    captureLoggingEnvironment(t,{ready:true,developer:true});
    const consoleFailure=new Error('Synthetic console failure');
    function throwConsoleFailure(){throw consoleFailure;}
    for(const consoleTarget of [undefined,{},
        {info:throwConsoleFailure,warn:throwConsoleFailure,error:throwConsoleFailure,trace:throwConsoleFailure},
        {get info(){throw consoleFailure;}}
    ]){
        globalThis.console=consoleTarget;
        for(const method of ['log','info','debug','warn','error','trace']){
            assert.doesNotThrow(function emitWithUnavailableConsole(){
                arcaneLogging[method]('complete value',{operation:'continues'});
            });
        }
    }
    globalThis.user={get ready(){throw new Error('Synthetic user readiness failure');}};
    assert.equal(arcaneLogging.enabled,false);
    assert.equal(readArcaneDeveloperMode(),false);
    globalThis.user={ready:true,get developer(){throw new Error('Synthetic preference failure');}};
    assert.equal(arcaneLogging.enabled,false);
    assert.equal(readArcaneDeveloperMode(),false);
});

test('Errors and console diagnostics use the same live developer preference reader',function errorsSharesDeveloperPreference(t){
    captureLoggingEnvironment(t,undefined);
    const target=new EventTarget();
    const storage={
        getItem(){return null;},
        setItem(){}
    };
    const errors=new Errors({target,storage,singleton:false});
    try{
        assert.equal(errors.logger,arcaneLogging);
        assert.equal(errors.isDeveloperMode(),readArcaneDeveloperMode(target));
        assert.equal(errors.isDeveloperMode(),null);
        target.user={ready:false,developer:true};
        assert.equal(errors.isDeveloperMode(),null);
        target.user.ready=true;
        globalThis.user=target.user;
        assert.equal(errors.isDeveloperMode(),true);
        assert.equal(arcaneLogging.enabled,true);
        target.user.developer=false;
        assert.equal(errors.isDeveloperMode(),false);
        assert.equal(arcaneLogging.enabled,false);
    }finally{
        errors.destroy();
    }
});

test(
    'restored error deliveries stay out of developer modals while new matching incidents remain visible',
    async function restoredErrorsDoNotReopenDeveloperModals(context) {
        for (const readyAtRestore of [true, false]) {
            await context.test(
                `developer preferences ${readyAtRestore ? 'ready during' : 'ready after'} restoration`,
                async function restoredErrorPreferenceLifecycle() {
                    const incident = {
                        type: 'error',
                        name: 'NotSupportedError',
                        message: '  Complete original application error.\nSecond line: café, 日本語.  ',
                        stack: 'NotSupportedError: Complete original application error.\n    at capture (app.js:541:16)',
                        filename: 'https://app.example.test/app.js?v=6&arcaneVersion=old',
                        lineno: 541,
                        colno: 16
                    };
                    const storedRecords = [
                        {capturedAt: 100, dueAt: 2100, incident, occurrenceId: 'stored-scheduled', retryRequired: false},
                        {capturedAt: 200, dueAt: 2200, incident, occurrenceId: 'stored-retry', retryRequired: true}
                    ];
                    let stored = JSON.stringify(
                        {pending: storedRecords}
                    );
                    const storage = {
                        getItem() { return stored; },
                        setItem(key, value) { stored = value; }
                    };
                    const target = new EventTarget();
                    target.user = {ready: readyAtRestore, developer: true};
                    const userEvents = createArcaneEventSource(
                        target,
                        {source: 'synthetic-user', eventTypes: ['user-entity-loaded']}
                    );
                    const scheduled = new Set();
                    const presentations = [];
                    const deliveries = [];
                    const warnings = [];
                    let rejectDelivery = false;
                    const errors = new Errors(
                        {
                            target,
                            storage,
                            singleton: false,
                            now: function errorFixtureTime() { return 1000; },
                            schedule: function retainScheduledError(callback) {
                                scheduled.add(callback);
                                return callback;
                            },
                            cancel: function cancelScheduledError(callback) {
                                scheduled.delete(callback);
                            },
                            logger: {
                                warn(...args) { warnings.push(args); }
                            },
                            presentDeveloperIncident: function recordDeveloperPresentation(value, occurrenceId) {
                                presentations.push(
                                    {incident: value, occurrenceId}
                                );
                            },
                            sendMail: async function recordErrorDelivery(recipients, subject, payload) {
                                deliveries.push(
                                    {recipients, subject, payload}
                                );
                                if (rejectDelivery) throw new Error('Synthetic mail delivery failed.');
                            }
                        }
                    );
                    try {
                        await nextTurn();
                        assert.deepEqual(
                            presentations,
                            []
                        );
                        assert.deepEqual(
                            errors.developerIncidentQueue,
                            []
                        );
                        assert.equal(errors.waitingForUser, false);
                        assert.deepEqual(JSON.parse(stored).pending, storedRecords);
                        assert.equal(scheduled.size, 1);

                        errors.capture(incident);
                        const liveRecord = [...errors.pending.values()].find(
                            function newlyCapturedRecord(record) {
                                return !record.occurrenceId.startsWith('stored-');
                            }
                        );
                        assert.ok(liveRecord);
                        if (!readyAtRestore) {
                            await nextTurn();
                            assert.deepEqual(
                                presentations,
                                []
                            );
                            assert.equal(errors.waitingForUser, true);
                            target.user.ready = true;
                            userEvents.dispatch(
                                'user-entity-loaded',
                                {reason: 'synthetic-user-ready'}
                            );
                        }
                        await nextTurn();
                        assert.deepEqual(
                            presentations,
                            [{incident, occurrenceId: liveRecord.occurrenceId}]
                        );

                        for (const callback of [...scheduled]) {
                            callback();
                        }
                        await errors.whenIdle();
                        assert.deepEqual(
                            deliveries.map(
                                function deliveredOccurrence(delivery) { return delivery.payload.occurrence_id; }
                            ),
                            ['stored-scheduled', liveRecord.occurrenceId]
                        );
                        assert.deepEqual(
                            deliveries[0].payload,
                            {...incident, captured_at: new Date(100).toISOString(), occurrence_id: 'stored-scheduled'}
                        );
                        assert.deepEqual(
                            JSON.parse(stored).pending,
                            [storedRecords[1]]
                        );

                        rejectDelivery = true;
                        await errors.flush();
                        assert.equal(warnings.length, 1);
                        assert.deepEqual(
                            JSON.parse(stored).pending,
                            [storedRecords[1]]
                        );
                        rejectDelivery = false;
                        await errors.flush();
                        assert.deepEqual(
                            deliveries[2].payload,
                            {...incident, captured_at: new Date(200).toISOString(), occurrence_id: 'stored-retry'}
                        );
                        assert.deepEqual(deliveries[3].payload, deliveries[2].payload);
                        assert.deepEqual(
                            JSON.parse(stored).pending,
                            []
                        );
                        assert.deepEqual(
                            presentations,
                            [{incident, occurrenceId: liveRecord.occurrenceId}]
                        );
                    } finally {
                        errors.destroy();
                        userEvents.dispose();
                    }
                }
            );
        }
    }
);

test('speech Worker diagnostics preserve transferred request content without changing the actual request or result',async function speechWorkerTransferDiagnostics(t){
    const calls=captureLoggingEnvironment(t,{ready:true,developer:true});
    let worker;
    globalThis.Worker=class DiagnosticSpeechWorker extends EventTarget{
        constructor(url,options){
            super();
            this.url=url;
            this.options=options;
            this.requests=[];
            this.terminated=false;
            worker=this;
        }
        postMessage(message,transfer=[]){
            this.requests.push({original:message,received:structuredClone(message,{transfer})});
        }
        terminate(){this.terminated=true;}
    };
    const client=createSpeechWorkerClient({role:'stt'});
    try{
        const audio=new Float32Array([0.125,-0.25,0.5,-1]);
        const originalBuffer=audio.buffer;
        const payload={input:{audio,text:'  original\ninput  ',voice:'user-selected-voice'},options:{speed:1.25}};
        const expected=structuredClone(payload);
        const operation=client.request('use',payload);
        const sent=worker.requests[0];
        assert.equal(sent.original.payload,payload);
        assert.deepEqual(sent.received.payload,expected);
        assert.throws(function readTransferredOriginalBuffer(){return new Float32Array(originalBuffer);},TypeError);
        const dispatch=speechWorkerTrace(calls,'request.dispatch');
        assert.deepEqual(dispatch.message,sent.received);
        assert.notEqual(dispatch.message.payload,payload);
        assert.deepEqual(Array.from(dispatch.message.payload.input.audio),[0.125,-0.25,0.5,-1]);
        const result={text:'  complete result\n',segments:[{text:'  complete result\n',start:0,end:2}]};
        const message={protocol:SPEECH_WORKER_PROTOCOL,id:sent.received.id,ok:true,result};
        worker.dispatchEvent(new MessageEvent('message',{data:message}));
        assert.equal(await operation,result);
        assert.equal(speechWorkerTrace(calls,'response').message,message);
        assert.equal(speechWorkerTrace(calls,'response').message.result,result);
    }finally{
        await client.terminate();
    }
    assert.equal(worker.terminated,true);
});

test('speech Worker transport error diagnostics retain the original Error and custom fields',async function speechWorkerErrorDiagnostics(t){
    const calls=captureLoggingEnvironment(t,{ready:true,developer:true});
    const failure=new Error('Complete synthetic transport error',{cause:{detail:'  original cause\n'}});
    failure.code='SYNTHETIC_TRANSPORT_FAILURE';
    failure.detail={complete:'  retained detail\n'};
    globalThis.Worker=class RejectingDiagnosticSpeechWorker extends EventTarget{
        postMessage(){throw failure;}
        terminate(){}
    };
    const client=createSpeechWorkerClient({role:'tts'});
    try{
        await assert.rejects(client.request('use',{input:{text:'  original speech\n',voice:'user-selected-voice'}}),function originalTransportError(error){
            assert.equal(error.cause,failure);
            return error.code==='ARCANE_AI_WORKER_MESSAGE_ERROR';
        });
        const diagnostic=speechWorkerTrace(calls,'request.error');
        assert.equal(diagnostic.error,failure);
        assert.equal(diagnostic.error.code,'SYNTHETIC_TRANSPORT_FAILURE');
        assert.equal(diagnostic.error.detail,failure.detail);
        assert.equal(diagnostic.error.cause,failure.cause);
    }finally{
        await client.terminate();
    }
});

test('Errors skips default mail telemetry when arcane.config.mail.errorRecipients is missing or empty and clears pending ledger',async function errorsSkipEmptyRecipients(t){
    const previousArcane=globalThis.arcane;
    t.after(function restoreArcane(){
        if(previousArcane===undefined) delete globalThis.arcane;
        else globalThis.arcane=previousArcane;
    });

    delete globalThis.arcane;
    let stored=null;
    const storage={
        getItem(){return stored;},
        setItem(_key,value){stored=value;}
    };
    const target=new EventTarget();
    let mailSendCalls=0;
    target.mail={
        async send(...args){
            mailSendCalls+=1;
            return {args};
        }
    };
    const warnings=[];
    const capturedEvents=[];
    const errors=new Errors({
        target,
        storage,
        singleton:false,
        delayMs:0,
        now:()=>10_000,
        schedule(callback){return setTimeout(callback,0);},
        cancel(timer){clearTimeout(timer);},
        logger:{warn(...args){warnings.push(args);}},
        isDeveloperMode:()=>false
    });
    const stopCaptured=arcaneEvents.subscribe('arcane-error-captured',event=>capturedEvents.push(event.detail));
    try{
        errors.capture({type:'error',name:'Error',message:'Local-only error',stack:null,filename:'/app.js',lineno:1,colno:1});
        await errors.flush();

        assert.equal(capturedEvents.length,1);
        assert.equal(mailSendCalls,0);
        assert.equal(warnings.length,1);
        assert.match(warnings[0][0],/errorRecipients/u);
        assert.deepEqual(JSON.parse(stored).pending,[]);

        // Configured arcane.config.mail.errorRecipients routes cleanly via window.mail.send
        globalThis.arcane={config:{mail:{errorRecipients:['alerts@example.test']}}};
        errors.capture({type:'error',name:'Error',message:'Routed error',stack:null,filename:'/app.js',lineno:2,colno:1});
        await errors.flush();
        assert.equal(mailSendCalls,1);
        assert.deepEqual(JSON.parse(stored).pending,[]);

        // Permanent MAIL_NOT_CONFIGURED rejection clears ledger instead of looping forever
        target.mail={
            async send(){
                const err=new Error('Mail transport is not configured.');
                err.code='MAIL_NOT_CONFIGURED';
                throw err;
            }
        };
        errors.capture({type:'error',name:'Error',message:'Unconfigured mail error',stack:null,filename:'/app.js',lineno:3,colno:1});
        await errors.flush();
        assert.deepEqual(JSON.parse(stored).pending,[]);
    }finally{
        stopCaptured();
        errors.destroy();
    }
});

test('Errors deduplicates identical incidents, throttles bursts, and guards against self-error telemetry loops',async function errorsDedupeThrottleAndSelfLoopGuard(){
    let now=50_000;
    let stored=null;
    const storage={
        getItem(){return stored;},
        setItem(_key,value){stored=value;}
    };
    const target=new EventTarget();
    target.arcane={config:{mail:{endpoint:'https://mail.example.test/v1/mail'}}};
    const deliveries=[];
    const warnings=[];
    let triggerSelfErrorOnSend=false;

    const errors=new Errors({
        target,
        storage,
        singleton:false,
        delayMs:0,
        dedupeWindowMs:30_000,
        throttleWindowMs:60_000,
        maxReportsPerWindow:3,
        maxPending:10,
        now:()=>now,
        schedule(callback){return setTimeout(callback,0);},
        cancel(timer){clearTimeout(timer);},
        logger:{warn(...args){warnings.push(args);}},
        isDeveloperMode:()=>false,
        sendMail:async function sendMail(recipients,subject,payload){
            deliveries.push({recipients,subject,payload});
            if(triggerSelfErrorOnSend){
                // Simulate a synchronous/in-flight browser error and unhandled rejection during mail POST
                errors.onError({
                    message:'Failed to fetch error telemetry endpoint',
                    filename:'https://mail.example.test/v1/mail',
                    lineno:1,
                    colno:1,
                    error:new TypeError('Failed to fetch')
                });
                const transportError=new Error('Mail server rejected the request (503)');
                transportError.name='MailTransportError';
                transportError.code='MAIL_HTTP_503';
                errors.onRejection({reason:transportError});
                throw transportError;
            }
        }
    });

    try{
        // 1. Deduplication suppresses identical incidents inside dedupeWindowMs
        const repeatedIncident={
            type:'error',
            name:'TypeError',
            message:'Cannot read properties of undefined',
            stack:'TypeError: Cannot read properties of undefined\n    at render (app.js:12:4)',
            filename:'/app.js',
            lineno:12,
            colno:4
        };
        assert.equal(errors.capture(repeatedIncident),true);
        assert.equal(errors.capture({...repeatedIncident}),false);
        now+=10_000;
        assert.equal(errors.capture({...repeatedIncident}),false);
        await errors.flush();
        assert.equal(deliveries.length,1);

        // After dedupeWindowMs elapses, same incident is captured again
        now+=25_000;
        assert.equal(errors.capture({...repeatedIncident}),true);

        // 2. Rate throttling caps distinct bursts at maxReportsPerWindow (3) per throttleWindowMs
        // (repeatedIncident at 50_000 and 85_000 already used 2 of 3 slots in [25_000, 85_000])
        assert.equal(errors.capture({type:'error',name:'Error',message:'Distinct A',stack:null,filename:'/a.js',lineno:1,colno:1}),true);
        assert.equal(errors.capture({type:'error',name:'Error',message:'Distinct B (throttled)',stack:null,filename:'/b.js',lineno:2,colno:1}),false);
        await errors.flush();
        assert.equal(deliveries.length,3);

        // After throttleWindowMs elapses, capture resumes
        now+=65_000;
        assert.equal(errors.capture({type:'error',name:'Error',message:'After throttle window',stack:null,filename:'/d.js',lineno:4,colno:1}),true);
        await errors.flush();
        assert.equal(deliveries.length,4);

        // 3. Self-error loop guard suppresses errors emitted during sendMail AND errors originating from mail/Errors modules
        triggerSelfErrorOnSend=true;
        assert.equal(errors.capture({type:'error',name:'Error',message:'Trigger failing telemetry',stack:null,filename:'/app.js',lineno:99,colno:1}),true);
        await errors.flush();
        // Only the 1 failing attempt ran; the in-flight error & MailTransportError rejection did NOT enqueue cascading mail
        assert.equal(deliveries.length,5);
        assert.equal(errors.pending.size,1);

        // Clear the failed pending record
        triggerSelfErrorOnSend=false;
        await errors.flush();
        assert.equal(errors.pending.size,0);
        assert.equal(deliveries.length,6);

        // Post-delivery errors originating from MailOutbox.mjs / MailTransport.mjs / Errors.js / mail endpoint are also suppressed
        errors.onError({
            message:'Unhandled mail outbox error',
            filename:'https://app.example.test/arcane/modules/MailOutbox.mjs',
            lineno:42,
            colno:1,
            error:new Error('outbox failure')
        });
        errors.onRejection({
            reason:Object.assign(new Error('Mail transport failure'),{
                name:'MailTransportError',
                code:'MAIL_NETWORK_ERROR',
                stack:'MailTransportError: Mail server could not be reached\n    at sendMailReport (MailTransport.mjs:300:19)'
            })
        });
        errors.onError({
            message:'POST https://mail.example.test/v1/mail net::ERR_FAILED',
            filename:'/app.js',
            lineno:1,
            colno:1,
            error:new Error('network error')
        });
        await errors.flush();
        assert.equal(deliveries.length,6);
        assert.ok(warnings.length>=4);
    }finally{
        errors.destroy();
    }
});

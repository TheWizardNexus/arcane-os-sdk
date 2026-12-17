import assert from 'node:assert/strict';
import test from '../src/testing.mjs';
import {
    MAIL_OUTBOX_IDEMPOTENCY_WINDOW_MS,
    MAIL_OUTBOX_PROTOCOL,
    MailOutbox
} from '../runtime/arcane/modules/MailOutbox.mjs';

function clone(value){
    return value===undefined?undefined:JSON.parse(JSON.stringify(value));
}

class MemoryLockManager{
    constructor(){this.tails=new Map();}

    request(name,options,callback){
        if(options?.mode!=='exclusive'||typeof callback!=='function'){
            throw new TypeError('Memory lock requests must be exclusive callbacks');
        }
        const previous=this.tails.get(name)??Promise.resolve();
        const current=previous.then(function runMemoryLock(){
            return callback({name,mode:'exclusive'});
        });
        const tail=current.catch(function ignoreMemoryLockFailure(){});
        this.tails.set(name,tail);
        return current.finally(()=>{
            if(this.tails.get(name)===tail) this.tails.delete(name);
        });
    }
}

class MemoryOutboxStorage{
    constructor(){
        this.readyPromise=Promise.resolve();
        this.lockManager=new MemoryLockManager();
        this.tables=new Map();
        this.operations=[];
    }

    table(name){
        if(!this.tables.has(name)) this.tables.set(name,new Map());
        return this.tables.get(name);
    }

    async get(tableName,fileName){
        const value=this.table(tableName).get(fileName);
        this.operations.push({operation:'get',tableName,fileName});
        return value===undefined?null:clone(value);
    }

    async set(tableName,fileName,value){
        this.table(tableName).set(fileName,clone(value));
        this.operations.push({operation:'set',tableName,fileName,value:clone(value)});
        return clone(value);
    }

    async delete(tableName,fileName){
        const deleted=this.table(tableName).delete(fileName);
        this.operations.push({operation:'delete',tableName,fileName});
        return deleted;
    }

    async getAllKeys(tableName){
        this.operations.push({operation:'getAllKeys',tableName});
        return [...this.table(tableName).keys()];
    }
}

class OnlineTarget{
    constructor(){
        this.listeners=new Set();
    }

    addEventListener(type,listener){
        if(type==='online') this.listeners.add(listener);
    }

    removeEventListener(type,listener){
        if(type==='online') this.listeners.delete(listener);
    }

    dispatchOnline(){
        for(const listener of this.listeners) listener({type:'online'});
    }
}

function accepted(requestId='request-accepted',providerId='provider-accepted'){
    return {
        status:'accepted',
        classification:'accepted',
        requestId,
        providerId,
        providerResponse:{id:providerId,note:'complete provider result'},
        statusCode:202
    };
}

test('MailOutbox reports a missing Web Locks compatible manager',function lockManagerRequired(){
    assert.throws(
        function constructWithoutLockManager(){
            return new MailOutbox({
                storage:new MemoryOutboxStorage(),
                lockManager:{},
                deliver:async function deliver(){return accepted();}
            });
        },
        function lockUnavailable(error){return error?.code==='MAIL_OUTBOX_LOCK_UNAVAILABLE';}
    );
});

test('enqueue durably writes the complete serialized content before the first delivery attempt',async function persistBeforeDelivery(){
    const storage=new MemoryOutboxStorage();
    const observed=[];
    const signal={
        aborted:false,
        addEventListener:function addEventListener(){},
        removeEventListener:function removeEventListener(){}
    };
    const outbox=new MailOutbox({
        storage,
        isOnline:function online(){return true;},
        clock:function clock(){return 1000;},
        deliver:async function deliver(request){
            const stored=await storage.get('mail_outbox',`${request.reportKey}.mail-outbox.json`);
            observed.push({request,stored});
            return accepted('request-accepted','provider/id accepted');
        }
    });
    const report={type:'report',subject:'Durable',to:['person@example.com'],text:'hello'};
    const record=await outbox.enqueue(
        {report,reportKey:'report-durable-1'},
        {signal}
    );

    assert.equal(observed.length,1);
    assert.equal(observed[0].stored.state,'sending');
    assert.equal(observed[0].stored.serializedReport,JSON.stringify(report));
    assert.equal(observed[0].request.serializedReport,JSON.stringify(report));
    observed[0].request.report.text='caller-local update';
    observed[0].request.note='caller-local metadata';
    assert.equal(observed[0].request.report.text,'caller-local update');
    assert.equal(observed[0].request.note,'caller-local metadata');
    assert.equal(observed[0].request.serializedReport,JSON.stringify(report));
    assert.equal(record.state,'accepted');
    assert.equal(record.result.providerId,'provider/id accepted');
    assert.deepEqual(record.result.providerResponse,{
        id:'provider/id accepted',
        note:'complete provider result'
    });
    assert.equal(record.protocol,MAIL_OUTBOX_PROTOCOL);
    record.result.providerId='caller-local provider';
    assert.equal(record.result.providerId,'caller-local provider');
    assert.equal((await outbox.get('report-durable-1')).result.providerId,'provider/id accepted');
});

test('an accepted delivery result outranks a late caller cancellation',async function acceptedAfterCancellation(){
    const storage=new MemoryOutboxStorage();
    const controller=new AbortController();
    const outbox=new MailOutbox({
        storage,
        isOnline:function online(){return true;},
        clock:function clock(){return 1400;},
        deliver:async function deliver(){
            controller.abort(new Error('synthetic late cancellation'));
            return accepted('request-late-cancel','provider-late-cancel');
        }
    });
    const record=await outbox.enqueue({
        report:{type:'report',subject:'Accepted first',to:['person@example.com'],text:'hello'},
        reportKey:'report-accepted-late-cancel'
    },{signal:controller.signal});

    assert.equal(record.state,'accepted');
    assert.equal(record.result.providerId,'provider-late-cancel');
    assert.equal(record.failure,null);
});

test('cancellation during the sending write restores the non-attempted state',async function cancelledSendingWrite(){
    const storage=new MemoryOutboxStorage();
    const controller=new AbortController();
    const write=storage.set.bind(storage);
    let deliveries=0;
    storage.set=async function abortDuringSendingWrite(tableName,fileName,value){
        const saved=await write(tableName,fileName,value);
        if(value.state==='sending'){
            controller.abort(new Error('synthetic cancellation during durable write'));
        }
        return saved;
    };
    const outbox=new MailOutbox({
        storage,
        isOnline:function online(){return true;},
        clock:function clock(){return 1450;},
        deliver:async function deliver(){
            deliveries+=1;
            return accepted();
        }
    });

    await assert.rejects(
        outbox.enqueue({
            report:{type:'report',subject:'Cancelled before attempt',to:['person@example.com'],text:'hello'},
            reportKey:'report-cancelled-before-attempt'
        },{signal:controller.signal}),
        function cancelledBeforeAttempt(error){
            return error?.name==='AbortError'&&error?.code==='MAIL_OUTBOX_ABORTED';
        }
    );
    const record=await outbox.get('report-cancelled-before-attempt');
    assert.equal(deliveries,0);
    assert.equal(record.state,'queued');
    assert.equal(record.attempts,0);
    assert.equal(record.firstAttemptAt,null);
    assert.equal(record.lastAttemptAt,null);
});

test('accepted state uses the delivery request identifier without requiring provider metadata',async function acceptanceEvidence(){
    const storage=new MemoryOutboxStorage();
    const outbox=new MailOutbox({
        storage,
        isOnline:function online(){return true;},
        clock:function clock(){return 1500;},
        deliver:async function deliver(){
            return {status:'accepted',requestId:'request-without-provider',statusCode:202};
        }
    });
    const record=await outbox.enqueue({
        report:{type:'report',subject:'Evidence',to:['person@example.com'],text:'hello'},
        reportKey:'report-evidence-1'
    });

    assert.equal(record.state,'accepted');
    assert.equal(record.result.requestId,'request-without-provider');
    assert.equal(record.result.providerId,null);
    assert.equal(record.failure,null);
});

test('accepted state preserves optional delivery authority metadata without fabricating a provider id',async function nativeAcceptanceEvidence(){
    const storage=new MemoryOutboxStorage();
    const outbox=new MailOutbox({
        storage,
        isOnline:function online(){return true;},
        clock:function clock(){return 1600;},
        deliver:async function deliver(){
            return {
                status:'accepted',
                classification:'accepted',
                acceptanceAuthority:'arcane-core-mail-send-v1',
                requestId:'request-native-core',
                statusCode:202
            };
        }
    });
    const record=await outbox.enqueue({
        report:{type:'report',subject:'Native evidence',to:[],text:'hello'},
        reportKey:'report-native-evidence-1'
    });

    assert.equal(record.state,'accepted');
    assert.equal(record.result.providerId,null);
    assert.equal(record.result.acceptanceAuthority,'arcane-core-mail-send-v1');
});

test('accepted state preserves optional syntactically valid delivery authority metadata',async function preserveAcceptanceAuthority(){
    const storage=new MemoryOutboxStorage();
    const outbox=new MailOutbox({
        storage,
        isOnline:function online(){return true;},
        clock:function clock(){return 1700;},
        deliver:async function deliver(){
            return {
                status:'accepted',
                classification:'accepted',
                acceptanceAuthority:'untrusted-authority',
                requestId:'request-untrusted-authority',
                statusCode:202
            };
        }
    });
    const record=await outbox.enqueue({
        report:{type:'report',subject:'Untrusted evidence',to:[],text:'hello'},
        reportKey:'report-untrusted-evidence-1'
    });

    assert.equal(record.state,'accepted');
    assert.equal(record.result.acceptanceAuthority,'untrusted-authority');
    assert.equal(record.failure,null);
});

test('accepted provider evidence rejects malformed acceptance authority metadata',async function rejectMalformedAcceptanceAuthority(){
    const storage=new MemoryOutboxStorage();
    const outbox=new MailOutbox({
        storage,
        isOnline:function online(){return true;},
        clock:function clock(){return 1800;},
        deliver:async function deliver(){
            return {
                status:'accepted',
                classification:'accepted',
                acceptanceAuthority:'malformed authority',
                requestId:'request-malformed-authority',
                providerId:'provider-malformed-authority',
                statusCode:202
            };
        }
    });
    const record=await outbox.enqueue({
        report:{type:'report',subject:'Malformed authority',to:[],text:'hello'},
        reportKey:'report-malformed-authority-1'
    });

    assert.equal(record.state,'failed');
    assert.equal(record.failure.code,'MAIL_OUTBOX_DELIVERY_RESULT_INVALID');
});

test('invalid durable files remain visible beside valid records and quarantine completely',async function invalidRecordInventory(){
    const storage=new MemoryOutboxStorage();
    storage.table('mail_outbox').set('broken-record.mail-outbox.json',{broken:true});
    const outbox=new MailOutbox({
        storage,
        isOnline:function online(){return false;},
        clock:function clock(){return 1900;},
        deliver:async function deliver(){return accepted();}
    });

    assert.deepEqual(await outbox.list(),[]);
    assert.equal(outbox.invalidRecords.length,1);
    assert.equal(outbox.invalidRecords[0].fileName,'broken-record.mail-outbox.json');
    assert.equal(outbox.invalidRecords[0].repairable,true);

    const queued=await outbox.enqueue({
        report:{type:'report',subject:'Valid beside invalid',to:[],text:'hello'},
        reportKey:'report-valid-beside-invalid'
    },{attempt:false});
    assert.equal(queued.state,'queued');
    const audit=await outbox.audit();
    assert.equal(audit.records.length,1);
    assert.equal(audit.invalidRecords.length,1);
    assert.equal(audit.totalFiles,2);
    assert.equal(audit.scannedFiles,2);

    const quarantine=await outbox.quarantineInvalid();
    assert.equal(quarantine.quarantined.length,1);
    assert.equal(quarantine.remainingInvalidRecords,0);
    assert.equal(storage.table('mail_outbox').has('broken-record.mail-outbox.json'),false);
    const retained=storage.table('mail_outbox_quarantine').get('broken-record.mail-outbox.json');
    assert.equal(retained.protocol,'arcane-mail-outbox-quarantine/1');
    assert.equal(retained.reasonCode,'MAIL_OUTBOX_RECORD_INVALID');
    assert.equal(retained.serializedValue,JSON.stringify({broken:true}));
});

test('invalid durable records have explicit repair and delete paths',async function invalidRecordMaintenance(){
    const storage=new MemoryOutboxStorage();
    storage.table('mail_outbox').set('report-repair-record.mail-outbox.json',{broken:true});
    storage.table('mail_outbox').set('invalid-file-name.json',{broken:true});
    const outbox=new MailOutbox({
        storage,
        isOnline:function online(){return false;},
        clock:function clock(){return 1950;},
        deliver:async function deliver(){return accepted();}
    });
    const replacement={
        protocol:MAIL_OUTBOX_PROTOCOL,
        reportKey:'report-repair-record',
        serializedReport:JSON.stringify({type:'report',subject:'Repaired',to:[],text:'hello'}),
        state:'queued',
        createdAt:1950,
        updatedAt:1950,
        firstAttemptAt:null,
        lastAttemptAt:null,
        nextAttemptAt:null,
        attempts:0,
        result:null,
        failure:null
    };

    const repaired=await outbox.repairInvalid(
        'report-repair-record.mail-outbox.json',
        replacement
    );
    assert.equal(repaired.state,'queued');
    assert.equal((await outbox.get('report-repair-record')).state,'queued');
    const deleted=await outbox.deleteInvalid('invalid-file-name.json');
    assert.equal(deleted.deleted,true);
    assert.equal(storage.table('mail_outbox').has('invalid-file-name.json'),false);
    assert.equal((await outbox.audit()).invalidRecords.length,0);
});

test('storage read failures propagate and never authorize destructive maintenance',async function storageReadFailure(){
    const storage=new MemoryOutboxStorage();
    const outbox=new MailOutbox({
        storage,
        isOnline:function online(){return false;},
        clock:function clock(){return 1960;},
        deliver:async function deliver(){return accepted();}
    });
    await outbox.enqueue({
        report:{type:'report',subject:'Transient read',to:[],text:'hello'},
        reportKey:'report-transient-read'
    },{attempt:false});
    const originalGet=storage.get.bind(storage);
    storage.get=async function failRecordRead(tableName,fileName){
        if(tableName==='mail_outbox'&&fileName==='report-transient-read.mail-outbox.json'){
            throw new Error('synthetic transient storage failure');
        }
        return originalGet(tableName,fileName);
    };

    await assert.rejects(
        outbox.audit(),
        function storageFailure(error){return error?.code==='MAIL_OUTBOX_STORAGE_FAILED';}
    );
    await assert.rejects(
        outbox.deleteInvalid('report-transient-read.mail-outbox.json'),
        function deletionNotAuthorized(error){return error?.code==='MAIL_OUTBOX_STORAGE_FAILED';}
    );
    assert.equal(
        storage.table('mail_outbox').has('report-transient-read.mail-outbox.json'),
        true
    );
});

test('quarantine captures the complete JSON-serializable invalid record',async function completeQuarantineSnapshot(){
    const storage=new MemoryOutboxStorage();
    const fileName='complete-invalid-record.mail-outbox.json';
    const invalidRecord={
        broken:true,
        detail:'Synthetic invalid record content.\n'.repeat(4_096),
        nested:{status:'retained'}
    };
    storage.table('mail_outbox').set(fileName,invalidRecord);
    const outbox=new MailOutbox({
        storage,
        isOnline:function online(){return false;},
        clock:function clock(){return 1970;},
        deliver:async function deliver(){return accepted();}
    });

    const result=await outbox.quarantineInvalid();
    assert.equal(result.quarantined.length,1);
    assert.equal(result.remainingInvalidRecords,0);
    assert.equal(storage.table('mail_outbox').has(fileName),false);
    const retained=storage.table('mail_outbox_quarantine').get(fileName);
    assert.equal(retained.serializedValue,JSON.stringify(invalidRecord));
    assert.deepEqual(JSON.parse(retained.serializedValue),invalidRecord);
});

test('quarantine propagates a revalidation read failure without deleting the source',async function quarantineReadFailure(){
    const storage=new MemoryOutboxStorage();
    const fileName='report-quarantine-read.mail-outbox.json';
    storage.table('mail_outbox').set(fileName,{broken:true});
    const originalGet=storage.get.bind(storage);
    let reads=0;
    storage.get=async function failRevalidationRead(tableName,requestedFileName){
        if(tableName==='mail_outbox'&&requestedFileName===fileName){
            reads+=1;
            if(reads===2) throw new Error('synthetic quarantine revalidation failure');
        }
        return originalGet(tableName,requestedFileName);
    };
    const outbox=new MailOutbox({
        storage,
        isOnline:function online(){return false;},
        clock:function clock(){return 1971;},
        deliver:async function deliver(){return accepted();}
    });

    await assert.rejects(
        outbox.quarantineInvalid(),
        function storageFailure(error){return error?.code==='MAIL_OUTBOX_STORAGE_FAILED';}
    );
    assert.equal(storage.table('mail_outbox').has(fileName),true);
    assert.equal(storage.table('mail_outbox_quarantine').has(fileName),false);
});

test('shared-table maintenance cannot delete a record repaired by another instance',async function serializedMaintenance(){
    const storage=new MemoryOutboxStorage();
    const fileName='report-race-repair.mail-outbox.json';
    storage.table('mail_outbox').set(fileName,{broken:true});
    let releaseRepairWrite;
    let observeRepairWrite;
    let observeConcurrentRead;
    const repairWriteStarted=new Promise(function waitForRepairWrite(resolve){
        observeRepairWrite=resolve;
    });
    const concurrentReadObserved=new Promise(function waitForConcurrentRead(resolve){
        observeConcurrentRead=resolve;
    });
    const originalGet=storage.get.bind(storage);
    const originalSet=storage.set.bind(storage);
    let repairWritePending=false;
    storage.get=async function observeRecordRead(tableName,requestedFileName){
        if(repairWritePending&&tableName==='mail_outbox'&&requestedFileName===fileName){
            observeConcurrentRead();
        }
        return originalGet(tableName,requestedFileName);
    };
    storage.set=async function pauseRepairWrite(tableName,requestedFileName,value){
        if(tableName==='mail_outbox'&&requestedFileName===fileName&&value?.protocol===MAIL_OUTBOX_PROTOCOL){
            repairWritePending=true;
            observeRepairWrite();
            await new Promise(function waitForRelease(resolve){releaseRepairWrite=resolve;});
            repairWritePending=false;
        }
        return originalSet(tableName,requestedFileName,value);
    };
    const repairOutbox=new MailOutbox({
        storage,
        isOnline:function online(){return false;},
        clock:function clock(){return 1972;},
        deliver:async function deliver(){return accepted();}
    });
    const deleteOutbox=new MailOutbox({
        storage,
        isOnline:function online(){return false;},
        clock:function clock(){return 1973;},
        deliver:async function deliver(){return accepted();}
    });
    const replacement={
        protocol:MAIL_OUTBOX_PROTOCOL,
        reportKey:'report-race-repair',
        serializedReport:JSON.stringify({type:'report',subject:'Repair race',to:[],text:'hello'}),
        state:'queued',
        createdAt:1972,
        updatedAt:1972,
        firstAttemptAt:null,
        lastAttemptAt:null,
        nextAttemptAt:null,
        attempts:0,
        result:null,
        failure:null
    };

    const repair=repairOutbox.repairInvalid(fileName,replacement);
    await repairWriteStarted;
    const deletion=deleteOutbox.deleteInvalid(fileName);
    await concurrentReadObserved;
    releaseRepairWrite();
    await repair;
    await assert.rejects(
        deletion,
        function changedRecordPreserved(error){
            return error?.code==='MAIL_OUTBOX_INVALID_RECORD_CHANGED';
        }
    );
    assert.equal((await repairOutbox.get('report-race-repair')).state,'queued');
});

test('quarantine processes the complete invalid inventory without caller count limits',async function completeInventoryMaintenance(){
    const storage=new MemoryOutboxStorage();
    storage.table('mail_outbox').set('broken-record-one.mail-outbox.json',{broken:true});
    storage.table('mail_outbox').set('broken-record-two.mail-outbox.json',{broken:true});
    const outbox=new MailOutbox({
        storage,
        isOnline:function online(){return false;},
        clock:function clock(){return 1975;},
        deliver:async function deliver(){return accepted();}
    });
    const request={
        report:{type:'report',subject:'Complete inventory',to:[],text:'hello'},
        reportKey:'report-complete-inventory'
    };

    const before=await outbox.audit();
    assert.equal(before.records.length,0);
    assert.equal(before.invalidRecords.length,2);
    assert.equal(before.totalFiles,2);
    assert.equal(before.scannedFiles,2);

    const quarantined=await outbox.quarantineInvalid();
    assert.equal(quarantined.quarantined.length,2);
    assert.equal(quarantined.remainingInvalidRecords,0);

    const queued=await outbox.enqueue(request,{attempt:false});
    assert.equal(queued.state,'queued');
    const audit=await outbox.audit();
    assert.equal(audit.records.length,1);
    assert.equal(audit.invalidRecords.length,0);
    assert.equal(audit.totalFiles,1);
    assert.equal(audit.scannedFiles,1);
});

test('offline enqueue remains queued and the owned online listener drains it',async function onlineDrain(){
    const storage=new MemoryOutboxStorage();
    const target=new OnlineTarget();
    let online=false;
    let deliveries=0;
    const outbox=new MailOutbox({
        storage,
        onlineTarget:target,
        isOnline:function onlineStatus(){return online;},
        clock:function clock(){return 2000;},
        deliver:async function deliver(){
            deliveries+=1;
            return accepted();
        }
    });
    await outbox.start();
    const queued=await outbox.enqueue({
        report:{type:'error',subject:'Offline',to:[],text:'offline'},
        reportKey:'report-offline-1'
    });
    assert.equal(queued.state,'queued');
    assert.equal(deliveries,0);

    online=true;
    target.dispatchOnline();
    await outbox.drain({reason:'manual'});
    assert.equal((await outbox.get('report-offline-1')).state,'accepted');
    assert.equal(deliveries,1);
    outbox.stop();
    assert.equal(target.listeners.size,0);
});

test('offline drain still recovers a later interrupted sending record',async function offlineRecoveryScan(){
    const storage=new MemoryOutboxStorage();
    let now=100;
    const outbox=new MailOutbox({
        storage,
        isOnline:function online(){return false;},
        clock:function clock(){return now;},
        deliver:async function deliver(){return accepted();}
    });
    await outbox.enqueue(
        {report:{type:'report',subject:'Queued',to:[],text:'queued'},reportKey:'report-offline-a'},
        {attempt:false}
    );
    await storage.set('mail_outbox','report-offline-z.mail-outbox.json',{
        protocol:MAIL_OUTBOX_PROTOCOL,
        reportKey:'report-offline-z',
        serializedReport:JSON.stringify({type:'report',subject:'Interrupted',to:[],text:'sending'}),
        state:'sending',
        createdAt:200,
        updatedAt:200,
        firstAttemptAt:200,
        lastAttemptAt:200,
        nextAttemptAt:null,
        attempts:1,
        result:null,
        failure:null
    });

    now=300;
    const result=await outbox.drain();
    assert.equal(result.states.queued,1);
    assert.equal(result.states.retry_wait,1);
    assert.equal((await outbox.get('report-offline-z')).failure.uncertain,true);
});

test('drain processes the complete FIFO inventory',async function completeFifoDrain(){
    const storage=new MemoryOutboxStorage();
    let now=3000;
    let online=false;
    const delivered=[];
    const outbox=new MailOutbox({
        storage,
        isOnline:function onlineStatus(){return online;},
        clock:function clock(){return now;},
        deliver:async function deliver(request){
            delivered.push(request.reportKey);
            return accepted(`request-${request.reportKey}`,`provider-${request.reportKey}`);
        }
    });
    for(const key of ['report-fifo-1','report-fifo-2','report-fifo-3']){
        await outbox.enqueue(
            {report:{type:'report',subject:key,to:['person@example.com'],text:key},reportKey:key},
            {attempt:false}
        );
        now+=1;
    }
    online=true;
    const summary=await outbox.drain();
    assert.deepEqual(delivered,['report-fifo-1','report-fifo-2','report-fifo-3']);
    assert.equal(summary.considered,3);
    assert.equal(summary.attempted,3);
    assert.equal(summary.pending,0);
});

test('uncertain delivery retries the exact key and body inside the Resend window',async function stableRetry(){
    const storage=new MemoryOutboxStorage();
    let now=4000;
    const requests=[];
    const outbox=new MailOutbox({
        storage,
        isOnline:function online(){return true;},
        clock:function clock(){return now;},
        deliver:async function deliver(request){
            requests.push({
                reportKey:request.reportKey,
                serializedReport:request.serializedReport
            });
            if(requests.length===1){
                return {
                    status:'delivery_uncertain',
                    classification:'ambiguous',
                    requestId:'request-uncertain',
                    providerCode:'provider retry/temporary issue',
                    statusCode:207,
                    details:{message:'complete uncertain provider detail'},
                    providerResponse:{trace:'complete uncertain provider response'}
                };
            }
            return accepted('request-replayed','provider-replayed');
        }
    });
    const report={type:'report',subject:'Retry',to:['person@example.com'],text:'same body'};
    const retrying=await outbox.enqueue({report,reportKey:'report-retry-1'});
    assert.equal(retrying.state,'retry_wait');
    assert.equal(retrying.failure.uncertain,true);
    assert.equal(retrying.result.providerCode,'provider retry/temporary issue');
    assert.equal(retrying.failure.code,'provider retry/temporary issue');
    assert.equal((await outbox.get('report-retry-1')).failure.code,'provider retry/temporary issue');
    assert.deepEqual(retrying.failure.details,{
        message:'complete uncertain provider detail'
    });
    assert.deepEqual(retrying.failure.providerResponse,{
        trace:'complete uncertain provider response'
    });

    now+=1000;
    const completed=await outbox.drain();
    assert.equal(completed.states.accepted,1);
    assert.deepEqual(requests,[requests[0],requests[0]]);
});

test('ambiguous delivery beyond 24 hours requires reconciliation without another attempt',async function ambiguityExpiry(){
    const storage=new MemoryOutboxStorage();
    let now=5000;
    let attempts=0;
    const outbox=new MailOutbox({
        storage,
        isOnline:function online(){return true;},
        clock:function clock(){return now;},
        deliver:async function deliver(){
            attempts+=1;
            return {
                status:'delivery_uncertain',
                classification:'ambiguous',
                requestId:'request-ambiguous',
                statusCode:207
            };
        }
    });
    const first=await outbox.enqueue({
        report:{type:'report',subject:'Ambiguous',to:['person@example.com'],text:'body'},
        reportKey:'report-ambiguous-1'
    });
    assert.equal(first.state,'retry_wait');
    now=first.firstAttemptAt+MAIL_OUTBOX_IDEMPOTENCY_WINDOW_MS;

    const summary=await outbox.drain();
    const expired=await outbox.get('report-ambiguous-1');
    assert.equal(attempts,1);
    assert.equal(summary.states.reconciliation_required,1);
    assert.equal(expired.state,'reconciliation_required');
    assert.equal(expired.failure.code,'MAIL_OUTBOX_RECONCILIATION_REQUIRED');
});

test('only explicit retryable or uncertain thrown failures enter retry_wait',async function explicitRetryClassification(t){
    await t.test('explicit retryable error is retained',async function retryableError(){
        const storage=new MemoryOutboxStorage();
        const outbox=new MailOutbox({
            storage,
            isOnline:function online(){return true;},
            clock:function clock(){return 6000;},
            deliver:async function deliver(){
                const error=new Error('safe synthetic failure');
                error.code='provider failure/temporary issue';
                error.details={message:'complete synthetic provider detail'};
                error.retryable=true;
                error.retryAfterSeconds=3;
                throw error;
            }
        });
        const record=await outbox.enqueue({
            report:{type:'report',subject:'Retryable',to:['person@example.com'],text:'body'},
            reportKey:'report-explicit-retry'
        });
        assert.equal(record.state,'retry_wait');
        assert.equal(record.failure.code,'provider failure/temporary issue');
        assert.equal((await outbox.get('report-explicit-retry')).failure.code,'provider failure/temporary issue');
        assert.equal(record.failure.retryable,true);
        assert.equal(record.failure.uncertain,false);
        assert.equal(record.failure.message,'safe synthetic failure');
        assert.deepEqual(record.failure.details,{
            message:'complete synthetic provider detail'
        });
        assert.equal(record.nextAttemptAt,9000);
    });

    await t.test('unclassified error becomes a permanent failure',async function unclassifiedError(){
        const storage=new MemoryOutboxStorage();
        const outbox=new MailOutbox({
            storage,
            isOnline:function online(){return true;},
            clock:function clock(){return 7000;},
            deliver:async function deliver(){
                throw new Error('unclassified');
            }
        });
        const record=await outbox.enqueue({
            report:{type:'report',subject:'Permanent',to:['person@example.com'],text:'body'},
            reportKey:'report-unclassified-1'
        });
        assert.equal(record.state,'failed');
        assert.equal(record.failure.retryable,false);
        assert.equal(record.failure.uncertain,false);
    });
});

test('one reportKey cannot be rebound to different serialized content',async function idempotencyContentConflict(){
    const storage=new MemoryOutboxStorage();
    const outbox=new MailOutbox({
        storage,
        isOnline:function online(){return false;},
        clock:function clock(){return 8000;},
        deliver:async function deliver(){return accepted();}
    });
    await outbox.enqueue(
        {report:{type:'report',subject:'One',to:['person@example.com'],text:'one'},reportKey:'report-conflict-1'},
        {attempt:false}
    );
    await assert.rejects(
        outbox.enqueue(
            {report:{type:'report',subject:'Two',to:['person@example.com'],text:'two'},reportKey:'report-conflict-1'},
            {attempt:false}
        ),
        function hasConflictCode(error){
            return error.code==='MAIL_OUTBOX_IDEMPOTENCY_CONFLICT';
        }
    );
});

test('concurrent enqueue calls cannot race a reportKey onto different serialized content',async function concurrentIdempotencyContentConflict(){
    const storage=new MemoryOutboxStorage();
    const outbox=new MailOutbox({
        storage,
        isOnline:function online(){return false;},
        clock:function clock(){return 8500;},
        deliver:async function deliver(){return accepted();}
    });
    const first=outbox.enqueue(
        {report:{type:'report',subject:'First',to:[],text:'first'},reportKey:'report-concurrent-key'},
        {attempt:false}
    );
    const second=outbox.enqueue(
        {report:{type:'report',subject:'Second',to:[],text:'second'},reportKey:'report-concurrent-key'},
        {attempt:false}
    );
    const results=await Promise.allSettled([first,second]);

    assert.equal(results[0].status,'fulfilled');
    assert.equal(results[1].status,'rejected');
    assert.equal(results[1].reason.code,'MAIL_OUTBOX_IDEMPOTENCY_CONFLICT');
    assert.equal((await outbox.get('report-concurrent-key')).serializedReport,JSON.stringify({
        type:'report',subject:'First',to:[],text:'first'
    }));
});

test('shared-table instances cannot race a reportKey onto different serialized content',async function sharedIdempotencyContentConflict(){
    const storage=new MemoryOutboxStorage();
    const options={
        storage,
        isOnline:function online(){return false;},
        clock:function clock(){return 8750;},
        deliver:async function deliver(){return accepted();}
    };
    const firstOutbox=new MailOutbox(options);
    const secondOutbox=new MailOutbox(options);
    const first=firstOutbox.enqueue(
        {report:{type:'report',subject:'First shared',to:[],text:'first'},reportKey:'report-shared-key'},
        {attempt:false}
    );
    const second=secondOutbox.enqueue(
        {report:{type:'report',subject:'Second shared',to:[],text:'second'},reportKey:'report-shared-key'},
        {attempt:false}
    );
    const results=await Promise.allSettled([first,second]);

    assert.equal(results[0].status,'fulfilled');
    assert.equal(results[1].status,'rejected');
    assert.equal(results[1].reason.code,'MAIL_OUTBOX_IDEMPOTENCY_CONFLICT');
    assert.equal((await secondOutbox.get('report-shared-key')).serializedReport,JSON.stringify({
        type:'report',subject:'First shared',to:[],text:'first'
    }));
});

test('concurrent manual drains share one provider attempt',async function oneActiveDrain(){
    const storage=new MemoryOutboxStorage();
    let release;
    const deliveryGate=new Promise(function waitForRelease(resolve){release=resolve;});
    let attempts=0;
    const outbox=new MailOutbox({
        storage,
        isOnline:function online(){return true;},
        clock:function clock(){return 9000;},
        deliver:async function deliver(){
            attempts+=1;
            await deliveryGate;
            return accepted();
        }
    });
    await outbox.enqueue(
        {report:{type:'report',subject:'Concurrent',to:['person@example.com'],text:'body'},reportKey:'report-concurrent-1'},
        {attempt:false}
    );
    const first=outbox.drain();
    const second=outbox.drain();
    release();
    await Promise.all([first,second]);
    assert.equal(attempts,1);
});

test('shared-table instances hold one origin-wide provider drain',async function sharedDrainAuthority(){
    const storage=new MemoryOutboxStorage();
    let announceDelivery;
    let releaseDelivery;
    const deliveryStarted=new Promise(function waitForDelivery(resolve){
        announceDelivery=resolve;
    });
    const deliveryGate=new Promise(function waitForRelease(resolve){
        releaseDelivery=resolve;
    });
    let attempts=0;
    const options={
        storage,
        isOnline:function online(){return true;},
        clock:function clock(){return 9250;},
        deliver:async function deliver(){
            attempts+=1;
            announceDelivery();
            await deliveryGate;
            return accepted('request-shared-drain','provider-shared-drain');
        }
    };
    const firstOutbox=new MailOutbox(options);
    const secondOutbox=new MailOutbox(options);
    await firstOutbox.enqueue(
        {report:{type:'report',subject:'Shared drain',to:[],text:'body'},reportKey:'report-shared-drain'},
        {attempt:false}
    );

    const first=firstOutbox.drain();
    await deliveryStarted;
    const second=secondOutbox.drain();
    await Promise.resolve();
    releaseDelivery();
    const summaries=await Promise.all([first,second]);

    assert.equal(attempts,1);
    assert.equal(summaries[0].attempted,1);
    assert.equal(summaries[1].attempted,0);
    assert.equal((await secondOutbox.get('report-shared-drain')).state,'accepted');
});

test('a caller joining an active drain observes its own cancellation',async function joinedDrainCancellation(){
    const storage=new MemoryOutboxStorage();
    let announceDelivery;
    let releaseDelivery;
    const deliveryStarted=new Promise(function waitForDelivery(resolve){
        announceDelivery=resolve;
    });
    const deliveryGate=new Promise(function waitForRelease(resolve){
        releaseDelivery=resolve;
    });
    const outbox=new MailOutbox({
        storage,
        isOnline:function online(){return true;},
        clock:function clock(){return 9500;},
        deliver:async function deliver(){
            announceDelivery();
            await deliveryGate;
            return accepted('request-joined-drain','provider-joined-drain');
        }
    });
    await outbox.enqueue(
        {report:{type:'report',subject:'Joined drain',to:['person@example.com'],text:'body'},reportKey:'report-joined-drain'},
        {attempt:false}
    );
    const first=outbox.drain();
    await deliveryStarted;
    const controller=new AbortController();
    const joined=outbox.drain({signal:controller.signal});
    controller.abort(new Error('synthetic joined caller cancellation'));

    await assert.rejects(joined,function joinedCallerAborted(error){
        return error?.name==='AbortError'&&error?.code==='MAIL_OUTBOX_ABORTED';
    });
    releaseDelivery();
    await first;
    assert.equal((await outbox.get('report-joined-drain')).state,'accepted');
});

test('expired sending record recovers to valid reconciliation_required without throwing MAIL_OUTBOX_RECORD_INVALID',async function expiredSendingReconciliation(){
    const storage=new MemoryOutboxStorage();
    let now=10_000;
    let attempts=0;
    const firstAttemptAt=10_000;
    storage.table('mail_outbox').set('report-expired-sending.mail-outbox.json',{
        protocol:MAIL_OUTBOX_PROTOCOL,
        reportKey:'report-expired-sending',
        serializedReport:JSON.stringify({type:'report',subject:'Interrupted mobile send',to:['person@example.com'],text:'body'}),
        state:'sending',
        createdAt:firstAttemptAt,
        updatedAt:firstAttemptAt,
        firstAttemptAt,
        lastAttemptAt:firstAttemptAt,
        nextAttemptAt:null,
        attempts:1,
        result:null,
        failure:null
    });
    const outbox=new MailOutbox({
        storage,
        isOnline:function online(){return true;},
        clock:function clock(){return now;},
        deliver:async function deliver(){
            attempts+=1;
            return accepted();
        }
    });

    now=firstAttemptAt+MAIL_OUTBOX_IDEMPOTENCY_WINDOW_MS+60_000;
    const startupSummary=await outbox.start();
    const record=await outbox.get('report-expired-sending');

    assert.equal(attempts,0);
    assert.equal(startupSummary.states.reconciliation_required,1);
    assert.equal(startupSummary.pending,0);
    assert.equal(record.state,'reconciliation_required');
    assert.equal(record.nextAttemptAt,null);
    assert.equal(record.failure.code,'MAIL_OUTBOX_RECONCILIATION_REQUIRED');
    assert.equal(record.failure.retryable,false);
    assert.equal(record.failure.uncertain,true);
    assert.equal(record.failure.retryAfterSeconds,null);

    const repeatDrain=await outbox.drain({reason:'manual'});
    assert.equal(attempts,0);
    assert.equal(repeatDrain.states.reconciliation_required,1);
    outbox.stop();
});

test('self-healing deserialization repairs damaged reconciliation_required and legacy records and skips corrupt JSON cleanly',async function selfHealingDeserialization(){
    const storage=new MemoryOutboxStorage();
    const table=storage.table('mail_outbox');
    const createdAt=20_000;
    let delivered=0;

    // 1. Damaged reconciliation_required written with retryable:true (pre-fix bug shape)
    table.set('report-damaged-reconciliation.mail-outbox.json',{
        protocol:MAIL_OUTBOX_PROTOCOL,
        reportKey:'report-damaged-reconciliation',
        serializedReport:JSON.stringify({type:'report',subject:'Damaged reconciliation',to:['person@example.com'],text:'body'}),
        state:'reconciliation_required',
        createdAt,
        updatedAt:createdAt+5_000,
        firstAttemptAt:createdAt,
        lastAttemptAt:createdAt,
        nextAttemptAt:createdAt+9_000,
        attempts:1,
        result:null,
        failure:{
            code:'MAIL_OUTBOX_INTERRUPTED_ATTEMPT',
            statusCode:null,
            retryable:true,
            uncertain:true,
            retryAfterSeconds:5
        }
    });

    // 2. Legacy schema record (missing protocol, unserialized report object, ISO timestamp, 'pending' alias)
    table.set('report-legacy-queued.mail-outbox.json',{
        report:{type:'report',subject:'Legacy queued',to:['legacy@example.com'],text:'legacy body'},
        state:'pending',
        createdAt:'2026-12-01T00:00:00.000Z'
    });

    // 3. Corrupt JSON string (as returned by DBOPFS parseFileValue fallback)
    table.set('report-corrupt-text.mail-outbox.json','{"protocol":"arcane-mail-outbox/1",truncated');

    // 4. Storage throws SyntaxError on read for another corrupt file
    const originalGet=storage.get.bind(storage);
    storage.get=async function getWithSyntaxError(tableName,fileName){
        if(tableName==='mail_outbox'&&fileName==='report-syntax-throw.mail-outbox.json'){
            throw new SyntaxError('Unexpected end of JSON input');
        }
        return originalGet(tableName,fileName);
    };
    table.set('report-syntax-throw.mail-outbox.json',{placeholder:true});

    const outbox=new MailOutbox({
        storage,
        isOnline:function online(){return true;},
        clock:function clock(){return 30_000;},
        deliver:async function deliver(request){
            delivered+=1;
            assert.equal(request.reportKey,'report-legacy-queued');
            return accepted('request-legacy','provider-legacy');
        }
    });

    const startupSummary=await outbox.start();
    assert.equal(delivered,1);
    assert.equal(startupSummary.states.reconciliation_required,1);
    assert.equal(startupSummary.states.accepted,1);
    assert.equal(startupSummary.invalidRecordCount,2);

    const healed=await outbox.get('report-damaged-reconciliation');
    assert.equal(healed.state,'reconciliation_required');
    assert.equal(healed.nextAttemptAt,null);
    assert.equal(healed.failure.code,'MAIL_OUTBOX_RECONCILIATION_REQUIRED');
    assert.equal(healed.failure.retryable,false);
    assert.equal(healed.failure.uncertain,true);
    assert.equal(healed.failure.retryAfterSeconds,null);

    const quarantine=await outbox.quarantineInvalid();
    assert.equal(quarantine.quarantined.length,2);
    assert.equal(quarantine.remainingInvalidRecords,0);
    assert.equal(storage.table('mail_outbox_quarantine').has('report-corrupt-text.mail-outbox.json'),true);
    assert.equal(storage.table('mail_outbox_quarantine').has('report-syntax-throw.mail-outbox.json'),true);
    outbox.stop();
});

test('MailOutbox skips OPFS scans when known empty and coalesces rapid focus, visibilitychange, and online triggers',async function outboxEfficiencyAndCoalescing(){
    const storage=new MemoryOutboxStorage();
    const changeListeners=new Set();
    storage.subscribeChanges=function subscribeChanges(listener){
        changeListeners.add(listener);
        return function unsubscribe(){changeListeners.delete(listener);};
    };

    class VisibilityDoc extends EventTarget{
        constructor(){super();this.visibilityState='visible';}
    }
    const windowTarget=new EventTarget();
    const docTarget=new VisibilityDoc();
    let now=40_000;
    let online=false;
    let deliverCount=0;

    const outbox=new MailOutbox({
        storage,
        onlineTarget:windowTarget,
        visibilityTarget:docTarget,
        drainCoalesceMs:1_000,
        isOnline:function onlineStatus(){return online;},
        clock:function clock(){return now;},
        deliver:async function deliver(){
            deliverCount+=1;
            return accepted(`req-${deliverCount}`,`prov-${deliverCount}`);
        }
    });

    await outbox.start();
    assert.equal(outbox.knownEmpty,true);
    assert.equal(outbox.hasPendingWork,false);
    const scansAfterStart=storage.operations.filter(op=>op.operation==='getAllKeys').length;
    assert.equal(scansAfterStart,1);

    // Rapid triggers when outbox is known empty must perform ZERO OPFS scans
    windowTarget.dispatchEvent(new Event('focus'));
    docTarget.dispatchEvent(new Event('visibilitychange'));
    online=true;
    windowTarget.dispatchEvent(new Event('online'));
    await Promise.resolve();
    assert.equal(storage.operations.filter(op=>op.operation==='getAllKeys').length,scansAfterStart);

    // Enqueue offline without full-table scan during persistEnqueueLocked
    online=false;
    await outbox.enqueue(
        {report:{type:'report',subject:'Burst test',to:['a@example.com'],text:'burst'},reportKey:'report-burst-1'},
        {attempt:false}
    );
    assert.equal(storage.operations.filter(op=>op.operation==='getAllKeys').length,scansAfterStart);
    assert.equal(outbox.knownEmpty,false);
    assert.equal(outbox.hasPendingWork,true);

    // Hidden visibilitychange does nothing; offline focus skips scan when no sending work exists
    docTarget.visibilityState='hidden';
    docTarget.dispatchEvent(new Event('visibilitychange'));
    windowTarget.dispatchEvent(new Event('focus'));
    await Promise.resolve();
    assert.equal(storage.operations.filter(op=>op.operation==='getAllKeys').length,scansAfterStart);

    // Rapid visible + focus + online burst coalesces into ONE drain and ONE delivery
    online=true;
    docTarget.visibilityState='visible';
    docTarget.dispatchEvent(new Event('visibilitychange'));
    windowTarget.dispatchEvent(new Event('focus'));
    windowTarget.dispatchEvent(new Event('online'));
    await new Promise(resolve=>setTimeout(resolve,15));

    assert.equal(deliverCount,1);
    assert.equal(storage.operations.filter(op=>op.operation==='getAllKeys').length,scansAfterStart+1);
    assert.equal(outbox.hasPendingWork,false);

    // Cross-tab storage write invalidates empty/idle tracking
    storage.table('mail_outbox').set('report-external-1.mail-outbox.json',{
        protocol:MAIL_OUTBOX_PROTOCOL,
        reportKey:'report-external-1',
        serializedReport:JSON.stringify({type:'report',subject:'External',to:['a@example.com'],text:'ext'}),
        state:'queued',
        createdAt:now+1,
        updatedAt:now+1,
        firstAttemptAt:null,
        lastAttemptAt:null,
        nextAttemptAt:null,
        attempts:0,
        result:null,
        failure:null
    });
    for(const listener of changeListeners){
        listener({tableName:'mail_outbox',directoryName:'mail_outbox',action:'write',remote:true});
    }
    now+=2_000;
    windowTarget.dispatchEvent(new Event('focus'));
    await new Promise(resolve=>setTimeout(resolve,15));
    assert.equal(deliverCount,2);
    assert.equal((await outbox.get('report-external-1')).state,'accepted');
    outbox.stop();
});

test('MailOutbox chains an online transition arriving mid-offline-drain, skips scans during retry backoff, and ignores concurrently deleted files',async function outboxEdgeCases(){
    const storage=new MemoryOutboxStorage();
    const windowTarget=new EventTarget();
    let now=50_000;
    let online=false;
    let deliverCalls=0;
    let releaseSlowGet;
    const slowGetGate=new Promise(resolve=>{releaseSlowGet=resolve;});
    let slowGetStarted;
    const waitSlowGet=new Promise(resolve=>{slowGetStarted=resolve;});
    let slowFirst=true;

    await storage.set('mail_outbox','report-mid-online.mail-outbox.json',{
        protocol:MAIL_OUTBOX_PROTOCOL,
        reportKey:'report-mid-online',
        serializedReport:JSON.stringify({type:'report',subject:'Mid online',to:['a@example.com'],text:'mid'}),
        state:'queued',
        createdAt:now,
        updatedAt:now,
        firstAttemptAt:null,
        lastAttemptAt:null,
        nextAttemptAt:null,
        attempts:0,
        result:null,
        failure:null
    });
    await storage.set('mail_outbox','report-concurrent-deleted.mail-outbox.json',{
        protocol:MAIL_OUTBOX_PROTOCOL,
        reportKey:'report-concurrent-deleted',
        serializedReport:JSON.stringify({type:'report',subject:'Deleted',to:['a@example.com'],text:'del'}),
        state:'queued',
        createdAt:now+1,
        updatedAt:now+1,
        firstAttemptAt:null,
        lastAttemptAt:null,
        nextAttemptAt:null,
        attempts:0,
        result:null,
        failure:null
    });

    const originalGet=storage.get.bind(storage);
    storage.get=async function getWithRaceAndDelete(tableName,fileName){
        if(tableName==='mail_outbox'&&fileName==='report-mid-online.mail-outbox.json'&&slowFirst){
            slowFirst=false;
            slowGetStarted();
            await slowGetGate;
        }
        if(tableName==='mail_outbox'&&fileName==='report-concurrent-deleted.mail-outbox.json'){
            storage.table('mail_outbox').delete(fileName);
            return null;
        }
        return originalGet(tableName,fileName);
    };

    const outbox=new MailOutbox({
        storage,
        onlineTarget:windowTarget,
        visibilityTarget:null,
        drainCoalesceMs:1_000,
        isOnline:function onlineStatus(){return online;},
        clock:function clock(){return now;},
        deliver:async function deliver(){
            deliverCalls+=1;
            if(deliverCalls===1){
                return {status:'retryable',classification:'retryable',requestId:'req-backoff',retryAfterSeconds:60};
            }
            return accepted('req-mid-online','prov-mid-online');
        }
    });

    const startupPromise=outbox.start();
    await waitSlowGet;
    online=true;
    windowTarget.dispatchEvent(new Event('online'));
    releaseSlowGet();
    await startupPromise;
    await new Promise(resolve=>setTimeout(resolve,20));

    // Concurrent delete was skipped without creating invalidRecords, and mid-drain online ran follow-up drain
    assert.equal(outbox.invalidRecords.length,0);
    assert.equal(deliverCalls,1);
    const retrying=await outbox.get('report-mid-online');
    assert.equal(retrying.state,'retry_wait');
    assert.equal(retrying.nextAttemptAt,now+60_000);

    // Focus before nextAttemptAt skips OPFS scan
    const scansDuringBackoff=storage.operations.filter(op=>op.operation==='getAllKeys').length;
    now+=10_000;
    windowTarget.dispatchEvent(new Event('focus'));
    await new Promise(resolve=>setTimeout(resolve,15));
    assert.equal(storage.operations.filter(op=>op.operation==='getAllKeys').length,scansDuringBackoff);
    assert.equal(deliverCalls,1);

    // Focus at nextAttemptAt scans and accepts
    now+=50_000;
    windowTarget.dispatchEvent(new Event('focus'));
    await new Promise(resolve=>setTimeout(resolve,20));
    assert.equal(deliverCalls,2);
    assert.equal((await outbox.get('report-mid-online')).state,'accepted');
    outbox.stop();
});

test('MailOutbox applies exponential backoff capped at 5m, honors server Retry-After, and supports online/urgent bypass',async function exponentialBackoffAndBypass(){
    const storage=new MemoryOutboxStorage();
    const windowTarget=new EventTarget();
    let now=100_000;
    let deliverCalls=0;
    let nextServerRetryAfter=null;
    let shouldAccept=false;
    const outbox=new MailOutbox({
        storage,
        onlineTarget:windowTarget,
        visibilityTarget:null,
        drainCoalesceMs:0,
        isOnline:function online(){return true;},
        clock:function clock(){return now;},
        deliver:async function deliver(){
            deliverCalls+=1;
            if(shouldAccept) return accepted(`req-ok-${deliverCalls}`,`prov-ok-${deliverCalls}`);
            const error=new Error('transient gateway failure');
            error.code='MAIL_NETWORK_ERROR';
            error.retryable=true;
            error.uncertain=true;
            // Default retryAfterMs: 0 from MailTransportError must not disable exponential backoff
            error.retryAfterMs=nextServerRetryAfter===null?0:nextServerRetryAfter*1000;
            if(nextServerRetryAfter!==null){
                error.retryAfterSeconds=nextServerRetryAfter;
            }
            throw error;
        }
    });
    await outbox.start();

    const first=await outbox.enqueue({
        report:{type:'error',subject:'Backoff',to:['ops@example.test'],text:'fail'},
        reportKey:'report-exp-backoff'
    });
    assert.equal(first.state,'retry_wait');
    assert.equal(first.attempts,1);
    assert.equal(first.failure.retryAfterSeconds,null);
    assert.equal(first.nextAttemptAt,now+10_000);

    // Passive focus before 10s does not retry
    now+=5_000;
    windowTarget.dispatchEvent(new Event('focus'));
    await new Promise(resolve=>setTimeout(resolve,15));
    assert.equal(deliverCalls,1);

    // Verify exponential progression: 10s -> 20s -> 40s -> 80s -> 160s -> 300s (cap) -> 300s
    const expectedDelays=[20_000,40_000,80_000,160_000,300_000,300_000];
    for(const expectedDelay of expectedDelays){
        const current=await outbox.get('report-exp-backoff');
        now=current.nextAttemptAt;
        await outbox.drain({reason:'focus'});
        const updated=await outbox.get('report-exp-backoff');
        assert.equal(updated.nextAttemptAt,now+expectedDelay);
    }
    assert.equal(deliverCalls,7);

    // Online event bypasses client exponential backoff while still honoring explicit server Retry-After
    now+=1_000;
    nextServerRetryAfter=45;
    windowTarget.dispatchEvent(new Event('online'));
    await new Promise(resolve=>setTimeout(resolve,20));
    assert.equal(deliverCalls,8);
    const serverRateLimited=await outbox.get('report-exp-backoff');
    assert.equal(serverRateLimited.failure.retryAfterSeconds,45);
    assert.equal(serverRateLimited.nextAttemptAt,now+45_000);

    // Even online and urgent drains respect explicit server Retry-After unless force: true
    now+=5_000;
    windowTarget.dispatchEvent(new Event('online'));
    await new Promise(resolve=>setTimeout(resolve,20));
    assert.equal(deliverCalls,8);
    await outbox.drain({reason:'manual',urgent:true});
    assert.equal(deliverCalls,8);

    // Once Retry-After elapses, urgent drain accepts
    shouldAccept=true;
    now=serverRateLimited.nextAttemptAt;
    const summary=await outbox.drain({reason:'focus',urgent:true});
    assert.equal(deliverCalls,9);
    assert.equal(summary.states.accepted,1);
    outbox.stop();
});

test('MailOutbox enforces drain failure cooldown and resets it on online/urgent bypass or acceptance',async function drainFailureCooldown(){
    const storage=new MemoryOutboxStorage();
    const windowTarget=new EventTarget();
    let now=200_000;
    let deliverCalls=0;
    let acceptMode=false;
    const outbox=new MailOutbox({
        storage,
        onlineTarget:windowTarget,
        visibilityTarget:null,
        drainCoalesceMs:0,
        drainFailureCooldownMs:10_000,
        isOnline:function online(){return true;},
        clock:function clock(){return now;},
        deliver:async function deliver(request){
            deliverCalls+=1;
            if(!acceptMode){
                const error=new Error('service unavailable');
                error.code='MAIL_HTTP_503';
                error.statusCode=503;
                error.retryable=true;
                throw error;
            }
            return accepted(`req-${request.reportKey}`,`prov-${request.reportKey}`);
        }
    });
    await outbox.start();

    // First failing enqueue triggers 10s drain failure cooldown
    const failed=await outbox.enqueue({
        report:{type:'error',subject:'First failure',to:['ops@example.test'],text:'1'},
        reportKey:'report-cooldown-1'
    });
    assert.equal(failed.state,'retry_wait');
    assert.equal(deliverCalls,1);

    // A second non-urgent enqueue inside cooldown persists durably without calling deliver
    now+=2_000;
    const second=await outbox.enqueue({
        report:{type:'error',subject:'Second during cooldown',to:['ops@example.test'],text:'2'},
        reportKey:'report-cooldown-2'
    });
    assert.equal(second.state,'queued');
    assert.equal(deliverCalls,1);

    // Passive focus inside cooldown skips scanning and delivery
    const scansDuringCooldown=storage.operations.filter(op=>op.operation==='getAllKeys').length;
    now+=1_000;
    windowTarget.dispatchEvent(new Event('focus'));
    await new Promise(resolve=>setTimeout(resolve,15));
    assert.equal(storage.operations.filter(op=>op.operation==='getAllKeys').length,scansDuringCooldown);
    assert.equal(deliverCalls,1);

    // Urgent enqueue bypasses drain cooldown for the urgent report while preserving retry_wait backoff on report-cooldown-1
    acceptMode=true;
    now+=1_000;
    const urgentRecord=await outbox.enqueue({
        report:{type:'crisis_detected',subject:'Urgent crisis',to:['ops@example.test'],text:'urgent'},
        reportKey:'report-cooldown-urgent'
    },{urgent:true});
    assert.equal(urgentRecord.state,'accepted');
    assert.equal((await outbox.get('report-cooldown-2')).state,'accepted');
    // report-cooldown-1 is still in retry_wait because its nextAttemptAt is 210_000 > 204_000
    assert.equal((await outbox.get('report-cooldown-1')).state,'retry_wait');

    // Online event bypasses remaining client backoff on report-cooldown-1 and completes delivery
    windowTarget.dispatchEvent(new Event('online'));
    await new Promise(resolve=>setTimeout(resolve,20));
    assert.equal((await outbox.get('report-cooldown-1')).state,'accepted');
    outbox.stop();
});

test('MailOutbox #recoverSending applies exponential backoff and transitions near-expiry sending records to reconciliation_required',async function recoverSendingWithBackoffAndExpiry(){
    const storage=new MemoryOutboxStorage();
    let now=100_000_000;
    let deliverCalls=0;
    storage.table('mail_outbox').set('report-sending-backoff.mail-outbox.json',{
        protocol:MAIL_OUTBOX_PROTOCOL,
        reportKey:'report-sending-backoff',
        serializedReport:JSON.stringify({type:'error',subject:'Interrupted twice',to:['ops@example.test'],text:'1'}),
        state:'sending',
        createdAt:now-25_000,
        updatedAt:now-1_000,
        firstAttemptAt:now-25_000,
        lastAttemptAt:now-1_000,
        nextAttemptAt:null,
        attempts:2,
        result:null,
        failure:null
    });
    const nearExpiryFirstAttempt=now-MAIL_OUTBOX_IDEMPOTENCY_WINDOW_MS+5_000;
    storage.table('mail_outbox').set('report-sending-near-expiry.mail-outbox.json',{
        protocol:MAIL_OUTBOX_PROTOCOL,
        reportKey:'report-sending-near-expiry',
        serializedReport:JSON.stringify({type:'error',subject:'Near expiry',to:['ops@example.test'],text:'2'}),
        state:'sending',
        createdAt:nearExpiryFirstAttempt,
        updatedAt:now-1_000,
        firstAttemptAt:nearExpiryFirstAttempt,
        lastAttemptAt:now-1_000,
        nextAttemptAt:null,
        attempts:1,
        result:null,
        failure:null
    });

    const outbox=new MailOutbox({
        storage,
        onlineTarget:null,
        visibilityTarget:null,
        isOnline:function online(){return true;},
        clock:function clock(){return now;},
        deliver:async function deliver(){
            deliverCalls+=1;
            return accepted(`req-${deliverCalls}`,`prov-${deliverCalls}`);
        }
    });

    // Startup drain recovers interrupted sending records without immediately re-attempting them
    const startup=await outbox.start();
    assert.equal(deliverCalls,0);
    assert.equal(startup.states.retry_wait,1);
    assert.equal(startup.states.reconciliation_required,1);

    const recovered=await outbox.get('report-sending-backoff');
    assert.equal(recovered.state,'retry_wait');
    assert.equal(recovered.failure.code,'MAIL_OUTBOX_INTERRUPTED_ATTEMPT');
    assert.equal(recovered.failure.uncertain,true);
    // attempts=2 -> 20s backoff
    assert.equal(recovered.nextAttemptAt,now+20_000);

    const expired=await outbox.get('report-sending-near-expiry');
    assert.equal(expired.state,'reconciliation_required');
    assert.equal(expired.failure.code,'MAIL_OUTBOX_RECONCILIATION_REQUIRED');

    // Once backoff elapses, startup/focus drain delivers recovered record
    now=recovered.nextAttemptAt;
    const retried=await outbox.drain({reason:'focus'});
    assert.equal(deliverCalls,1);
    assert.equal(retried.states.accepted,1);
    outbox.stop();
});

test('MailOutbox performs throttled bounded terminal-record pruning while preserving active and invalid records without enqueue scans',async function boundedTerminalPruning(){
    const storage=new MemoryOutboxStorage();
    const DAY_MS=24*60*60*1000;
    let now=100*DAY_MS;
    const table=storage.table('mail_outbox');

    // Old terminal records (> 30 days) across all terminal states
    for(const [index,state] of ['accepted','failed','reconciliation_required'].entries()){
        const key=`old-${state}-${index}`;
        const ts=now-(31*DAY_MS)+index;
        table.set(`${key}.mail-outbox.json`,{
            protocol:MAIL_OUTBOX_PROTOCOL,
            reportKey:key,
            serializedReport:JSON.stringify({type:'report',subject:key,to:['a@example.test'],text:key}),
            state,
            createdAt:ts,
            updatedAt:ts,
            firstAttemptAt:ts,
            lastAttemptAt:ts,
            nextAttemptAt:null,
            attempts:1,
            result:state==='accepted'?{status:'accepted',requestId:`req-${key}`}:null,
            failure:state==='accepted'?null:{
                code:state==='failed'?'MAIL_DELIVERY_FAILED':'MAIL_OUTBOX_RECONCILIATION_REQUIRED',
                statusCode:null,
                retryable:false,
                uncertain:state==='reconciliation_required',
                retryAfterSeconds:null
            }
        });
    }

    // Recent terminal records exceeding maxTerminalRecords=2 (5 records; oldest 3 should be pruned)
    for(let index=0;index<5;index+=1){
        const key=`recent-accepted-${index}`;
        const ts=now-10_000+(index*1000);
        table.set(`${key}.mail-outbox.json`,{
            protocol:MAIL_OUTBOX_PROTOCOL,
            reportKey:key,
            serializedReport:JSON.stringify({type:'report',subject:key,to:['a@example.test'],text:key}),
            state:'accepted',
            createdAt:ts,
            updatedAt:ts,
            firstAttemptAt:ts,
            lastAttemptAt:ts,
            nextAttemptAt:null,
            attempts:1,
            result:{status:'accepted',requestId:`req-${key}`},
            failure:null
        });
    }

    // Active records (queued, sending, retry_wait) — even very old ones must NEVER be pruned
    table.set('active-queued.mail-outbox.json',{
        protocol:MAIL_OUTBOX_PROTOCOL,
        reportKey:'active-queued',
        serializedReport:JSON.stringify({type:'report',subject:'queued',to:['a@example.test'],text:'q'}),
        state:'queued',
        createdAt:1000,
        updatedAt:1000,
        firstAttemptAt:null,
        lastAttemptAt:null,
        nextAttemptAt:null,
        attempts:0,
        result:null,
        failure:null
    });
    table.set('active-retry.mail-outbox.json',{
        protocol:MAIL_OUTBOX_PROTOCOL,
        reportKey:'active-retry',
        serializedReport:JSON.stringify({type:'report',subject:'retry',to:['a@example.test'],text:'r'}),
        state:'retry_wait',
        createdAt:now-1000,
        updatedAt:now-1000,
        firstAttemptAt:now-1000,
        lastAttemptAt:now-1000,
        nextAttemptAt:now+60_000,
        attempts:1,
        result:null,
        failure:{code:'MAIL_NETWORK_ERROR',statusCode:null,retryable:true,uncertain:true,retryAfterSeconds:60}
    });
    // Invalid record must remain untouched for explicit audit/quarantine
    table.set('corrupt-untouched.mail-outbox.json',{broken:true});

    const outbox=new MailOutbox({
        storage,
        onlineTarget:null,
        visibilityTarget:null,
        maxTerminalRecords:2,
        terminalMaxAgeMs:30*DAY_MS,
        terminalPruneIntervalMs:5*60*1000,
        isOnline:function online(){return false;},
        clock:function clock(){return now;},
        deliver:async function deliver(){return accepted();}
    });

    await outbox.start();

    // All 3 >30d terminal records + 3 oldest of the 5 recent terminal records were pruned
    for(const prunedKey of [
        'old-accepted-0','old-failed-1','old-reconciliation_required-2',
        'recent-accepted-0','recent-accepted-1','recent-accepted-2'
    ]){
        assert.equal(table.has(`${prunedKey}.mail-outbox.json`),false,`${prunedKey} should be pruned`);
    }
    // Newest 2 terminal records, active records, and invalid record are preserved
    assert.equal(table.has('recent-accepted-3.mail-outbox.json'),true);
    assert.equal(table.has('recent-accepted-4.mail-outbox.json'),true);
    assert.equal(table.has('active-queued.mail-outbox.json'),true);
    assert.equal(table.has('active-retry.mail-outbox.json'),true);
    assert.equal(table.has('corrupt-untouched.mail-outbox.json'),true);

    // Enqueue with attempt:false performs zero getAllKeys scans
    const scansAfterStart=storage.operations.filter(op=>op.operation==='getAllKeys').length;
    await outbox.enqueue(
        {report:{type:'report',subject:'No scan enqueue',to:['a@example.test'],text:'x'},reportKey:'no-scan-enqueue'},
        {attempt:false}
    );
    assert.equal(storage.operations.filter(op=>op.operation==='getAllKeys').length,scansAfterStart);

    // Pruning is throttled inside terminalPruneIntervalMs
    const deletesAfterStart=storage.operations.filter(op=>op.operation==='delete').length;
    for(let index=5;index<8;index+=1){
        const key=`recent-accepted-${index}`;
        table.set(`${key}.mail-outbox.json`,{
            protocol:MAIL_OUTBOX_PROTOCOL,
            reportKey:key,
            serializedReport:JSON.stringify({type:'report',subject:key,to:['a@example.test'],text:key}),
            state:'accepted',
            createdAt:now+index,
            updatedAt:now+index,
            firstAttemptAt:now+index,
            lastAttemptAt:now+index,
            nextAttemptAt:null,
            attempts:1,
            result:{status:'accepted',requestId:`req-${key}`},
            failure:null
        });
    }
    now+=60_000; // < 5m throttle interval
    await outbox.drain({reason:'manual'});
    assert.equal(storage.operations.filter(op=>op.operation==='delete').length,deletesAfterStart);

    // Once throttle interval elapses, next drain prunes excess terminal records down to 2
    now+=5*60*1000;
    await outbox.drain({reason:'manual'});
    assert.ok(storage.operations.filter(op=>op.operation==='delete').length>deletesAfterStart);
    const remainingAccepted=(await outbox.list()).filter(record=>record.state==='accepted');
    assert.equal(remainingAccepted.length,2);
    assert.deepEqual(remainingAccepted.map(record=>record.reportKey),['recent-accepted-6','recent-accepted-7']);
    outbox.stop();
});

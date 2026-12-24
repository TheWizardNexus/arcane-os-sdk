import assert from 'node:assert/strict';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from '../src/testing.mjs';
import {assessArcaneOllama,runDoctor} from '../src/doctor.mjs';
import {createWorkspace} from '../src/scaffold.mjs';
import {installedSdkRoutes} from '../src/sdk-runtime-layout.mjs';

test('doctor reports complete runtime file inventories',async t=>{
    const workspaceRoot=await mkdtemp(path.join(os.tmpdir(),'arcane-doctor-'));
    t.after(()=>rm(workspaceRoot,{recursive:true,force:true}));
    const report=await runDoctor({
        workspaceRoot,
        platform:'linux',
        run:async()=>({code:0,stdout:'24.0.0\n',stderr:''})
    });
    const runtime=report.checks.find(item=>item.id==='sdk-runtime');
    assert.equal(runtime.status,'pass');
    assert.equal(Array.isArray(runtime.details.runtimeFiles),true);
    assert.equal(Array.isArray(runtime.details.browserRuntimeFiles),true);
    assert.equal(runtime.details.runtimeFiles.length>0,true);
    assert.equal(runtime.details.browserRuntimeFiles.length>0,true);
    assert.equal(report.checks.find(item=>item.id==='workspace').status,'skipped');
    assert.equal(report.checks.find(item=>item.id==='workspace-runtime').status,'skipped');
});

test('non-Windows Arcane Ollama inspection remains an optional availability report',async()=>{
    const result=await assessArcaneOllama({platform:'linux'});
    assert.deepEqual(result,{
        id:'arcane-ollama',
        status:'unsupported',
        message:'Managed ArcaneOllama service inspection is not implemented on this host.',
        required:false,
        details:{platform:'linux'}
    });
});

async function writeText(root,relative,content){
    const destination=path.join(root,...relative.split('/'));
    await mkdir(path.dirname(destination),{recursive:true});
    await writeFile(destination,content,'utf8');
}

async function seedInstalledSdk(workspaceRoot,version='1.1.2'){
    const packageRoot=path.join(workspaceRoot,'node_modules','arcane-os');
    await Promise.all([
        writeText(packageRoot,'package.json',JSON.stringify({name:'arcane-os',version,type:'module'},null,2)),
        writeText(packageRoot,'runtime/arcane/css/theme.css',':root { --bg: rgb(0, 0, 0); }\n'),
        writeText(packageRoot,'runtime/arcane/css/primitives.css','body { margin: 0; }\n'),
        writeText(packageRoot,'runtime/arcane/modules/ThemeBootstrap.js','export default async function ready() {}\n'),
        writeText(packageRoot,'runtime/arcane/modules/AppDataScope.js','export function resolveApplicationId() { return "root-app"; }\nexport function resolveApplicationLocalStorageKey(k) { return k; }\n'),
        writeText(packageRoot,'runtime/arcane/components/panel.html','<section>Panel</section>\n'),
        writeText(packageRoot,'runtime/arcane/entities/Record.js','export default class Record {}\n'),
        writeText(packageRoot,'runtime/arcane/img/icon.svg','<svg xmlns="http://www.w3.org/2000/svg"/>\n'),
        writeText(packageRoot,'browser-runtime/event-manager.mjs','export const events = true;\n'),
        writeText(packageRoot,'runtime/strong-type/index.js','export default function Is() {}\n'),
        writeText(packageRoot,'LICENSE','License\n'),
        writeText(packageRoot,'COMMERCIAL-LICENSE.md','Commercial license\n'),
        writeText(packageRoot,'NOTICE','Notice\n')
    ]);
}

test('doctor validates standalone root-layout apps using the installed SDK runtime layout',async t=>{
    const root=await mkdtemp(path.join(os.tmpdir(),'arcane-doctor-installed-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const workspaceRoot=path.join(root,'standalone-app');
    const appId='standalone-app';
    await createWorkspace({targetPath:workspaceRoot,appId,target:'portable'});
    await seedInstalledSdk(workspaceRoot);
    await writeText(workspaceRoot,'arcane-packager.json',JSON.stringify({
        schemaVersion:1,appsRoot:'.',distRoot:'dist',
        sharedPayloads:{'browser-runtime':installedSdkRoutes('node_modules/arcane-os',{direct:true})}
    },null,2));
    const report=await runDoctor({
        workspaceRoot,
        appId,
        platform:'linux',
        run:async()=>({code:0,stdout:'24.0.0\n',stderr:''})
    });
    assert.equal(report.ok,true);
    const workspaceCheck=report.checks.find(item=>item.id==='workspace');
    const runtimeCheck=report.checks.find(item=>item.id==='workspace-runtime');
    assert.equal(workspaceCheck.status,'pass');
    assert.equal(runtimeCheck.status,'pass');
    assert.equal(runtimeCheck.details.layout,'installed-v1');
    assert.equal(runtimeCheck.details.packageSource,'node_modules/arcane-os');
    assert.ok(runtimeCheck.details.files.includes('node_modules/arcane-os/LICENSE'));
    assert.ok(runtimeCheck.details.files.includes('sdk/event-manager.mjs'));

    await rm(path.join(workspaceRoot,'node_modules','arcane-os','NOTICE'));
    const broken=await runDoctor({
        workspaceRoot,
        appId,
        platform:'linux',
        run:async()=>({code:0,stdout:'24.0.0\n',stderr:''})
    });
    assert.equal(broken.ok,false);
    assert.equal(broken.checks.find(item=>item.id==='workspace-runtime').status,'fail');
});

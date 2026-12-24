import Is from 'strong-type';
import {lstat,mkdir,readFile,readdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {materializeWorkspaceRuntimeContent} from './workspace-runtime.mjs';
import {generateImportMap} from './import-map.mjs';
import {withWorkspaceOperationLock} from './workspace-operation-lock.mjs';
import {SDK_NAME,SDK_VERSION,workspaceTemplate} from './templates/workspace-template.mjs';
import {inspectWorkspaceProfile,resolveSdkPackageDeclaration} from './workspace.mjs';
import {parseSemver} from './packager/core.mjs';
import {resolveAppRoot} from './app-layout.mjs';

const is = new Is(false);

const APP_ID_PATTERN=/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const DISPLAY_CONTROL_PATTERN=/[\x00-\x1f\x7f]/;

function fail(message,code='ARCANE_WORKSPACE_INVALID'){
    const error=new Error(message);
    error.code=code;
    throw error;
}

function throwIfAborted(signal){
    if(!signal?.aborted)return;
    const error=signal.reason instanceof Error?signal.reason:new Error('Operation cancelled.');
    error.code=error.code||'ARCANE_CANCELLED';
    throw error;
}

async function emit(onEvent,event){
    if(is.function(onEvent))await onEvent(event);
}

function validateInputs(appId,displayName){
    if(!is.string(appId)||!APP_ID_PATTERN.test(appId)){
        fail(`Invalid app id: ${String(appId)}. Use lowercase words separated by hyphens.`,'ARCANE_USAGE');
    }
    if(displayName!==undefined&&(!is.string(displayName)||displayName!==displayName.trim()
        ||!displayName||displayName.length>160||DISPLAY_CONTROL_PATTERN.test(displayName)
        ||/[<>]/.test(displayName))){
        fail('displayName must be plain trimmed text no longer than 160 characters.','ARCANE_USAGE');
    }
}

function validateScaffoldTarget(target){
    const targets=['browser','portable','windows-x64','windows-msix','macos-arm64','macos-x64','linux-x64','linux-arm64','android-arm64'];
    if(!targets.includes(target)){
        fail(`Invalid scaffold target: ${String(target)}. Expected one of ${targets.join(', ')}.`,'ARCANE_USAGE');
    }
}

async function scaffoldIcon(target){
    return target!=='browser'
        ?readFile(new URL('./templates/assets/app-icon.png',import.meta.url))
        :undefined;
}

async function assertCreateTarget(targetPath){
    try{
        const info=await lstat(targetPath);
        if(info.isSymbolicLink()||!info.isDirectory())fail(`Scaffold target must be a real directory: ${targetPath}.`);
        const entries=await readdir(targetPath);
        if(entries.length)fail(`Scaffold target is not empty: ${targetPath}. Refusing to overwrite it.`);
    }catch(error){
        if(error?.code!=='ENOENT')throw error;
        let ancestor=path.dirname(targetPath);
        while(true){
            try{
                const info=await lstat(ancestor);
                if(info.isSymbolicLink()||!info.isDirectory()){
                    fail(`Scaffold target has a linked or non-directory ancestor: ${ancestor}.`);
                }
                break;
            }catch(ancestorError){
                if(ancestorError?.code!=='ENOENT')throw ancestorError;
                const parent=path.dirname(ancestor);
                if(parent===ancestor)throw ancestorError;
                ancestor=parent;
            }
        }
        await mkdir(targetPath,{recursive:true});
        const info=await lstat(targetPath);
        if(info.isSymbolicLink()||!info.isDirectory())fail(`Scaffold target must be a real directory: ${targetPath}.`);
    }
}

async function assertInitTarget(workspaceRoot){
    let info;
    try{
        info=await lstat(workspaceRoot);
    }catch(error){
        if(error?.code==='ENOENT')fail(`Workspace does not exist: ${workspaceRoot}.`);
        throw error;
    }
    if(info.isSymbolicLink()||!info.isDirectory())fail(`Workspace must be a real directory: ${workspaceRoot}.`);
}

async function existingWorkspaceProfile(workspaceRoot){
    const configPath=path.join(workspaceRoot,'arcane-packager.json');
    try{
        const info=await lstat(configPath);
        if(info.isSymbolicLink()||!info.isFile()){
            fail('arcane-packager.json must be a real file when present.');
        }
    }catch(error){
        if(error?.code==='ENOENT')return null;
        throw error;
    }
    return inspectWorkspaceProfile(workspaceRoot);
}

async function integratedCoreVersion(workspaceRoot){
    const manifestPath=path.join(
        workspaceRoot,
        'machine_bundles',
        'arcane-os-machine-bundle',
        'package.json'
    );
    let manifest;
    try{
        const info=await lstat(manifestPath);
        if(info.isSymbolicLink()||!info.isFile())fail('The integrated Arcane machine package must be a real file.');
        manifest=JSON.parse(await readFile(manifestPath,'utf8'));
    }catch(error){
        if(error?.code==='ENOENT'){
            fail('The integrated Arcane workspace is missing its machine-bundle package identity.');
        }
        if(error instanceof SyntaxError)fail(`The integrated Arcane machine package is not valid JSON: ${error.message}`);
        throw error;
    }
    if(manifest?.name!=='arcane-os-machine-bundle'){
        fail('The integrated Arcane machine package identity is invalid.');
    }
    parseSemver(manifest.version);
    return manifest.version;
}

async function assertNoLinkedAncestors(workspaceRoot,relative){
    const segments=relative.split('/');
    let current=workspaceRoot;
    for(const segment of segments.slice(0,-1)){
        current=path.join(current,segment);
        try{
            const info=await lstat(current);
            if(info.isSymbolicLink()||!info.isDirectory()){
                fail(`Refusing to traverse a linked or non-directory ancestor: ${path.relative(workspaceRoot,current).replaceAll('\\','/')}.`);
            }
        }catch(error){
            if(error?.code==='ENOENT')return;
            throw error;
        }
    }
}

async function readExistingPackage(workspaceRoot){
    const packagePath=path.join(workspaceRoot,'package.json');
    let source;
    try{source=await readFile(packagePath,'utf8');}
    catch(error){
        if(error?.code==='ENOENT'){
            return {exists:false,packagePath,source:null,document:null};
        }
        throw error;
    }
    let existing;
    try{existing=JSON.parse(source);}
    catch(error){fail(`Existing package.json is not valid JSON: ${error.message}.`);}
    if(!existing||!is.object(existing)||is.array(existing))fail('Existing package.json must be a JSON object.');
    return {exists:true,packagePath,source,document:existing};
}

function defaultSdkDeclaration(){
    return resolveSdkPackageDeclaration({devDependencies:{[SDK_NAME]:SDK_VERSION}});
}

async function prepareExistingPackage(workspaceRoot,files,existingPackage,sdkDeclaration){
    const packageState=existingPackage??await readExistingPackage(workspaceRoot);
    if(!packageState.exists)return {exists:false,updated:false};
    const {packagePath,source,document:existing}=packageState;
    const generated=JSON.parse(files.get('package.json'));
    const conflicts=[];
    if(existing.private!==undefined&&existing.private!==true)conflicts.push('private must be true');
    if(existing.type!==undefined&&existing.type!=='module')conflicts.push('type must be "module"');
    const appSelectionScripts=new Set(['build','run']);
    for(const [name,command] of Object.entries(generated.scripts)){
        if(appSelectionScripts.has(name))continue;
        if(existing.scripts?.[name]!==undefined&&existing.scripts[name]!==command){
            conflicts.push(`scripts.${name} must be "${command}"`);
        }
    }
    if(conflicts.length){
        fail(`Existing package.json conflicts with Arcane setup; no values were overwritten. Resolve: ${conflicts.join('; ')}.`);
    }
    const dependencyGroup=sdkDeclaration.dependencyGroup==='optionalDependencies'
        ?'optionalDependencies'
        :generated.dependencies||sdkDeclaration.dependencyGroup==='dependencies'
            ?'dependencies':'devDependencies';
    const merged={
        ...existing,
        private:true,
        type:'module',
        scripts:{...generated.scripts,...(existing.scripts||{})},
        [dependencyGroup]:{
            ...(existing[dependencyGroup]||{}),
            [sdkDeclaration.dependencyName]:sdkDeclaration.specifier
        },
        engines:{...generated.engines,...(existing.engines||{})}
    };
    if(dependencyGroup!=='devDependencies'
        &&existing.devDependencies?.[sdkDeclaration.dependencyName]!==undefined){
        merged.devDependencies={...existing.devDependencies};
        delete merged.devDependencies[sdkDeclaration.dependencyName];
        if(Object.keys(merged.devDependencies).length===0)delete merged.devDependencies;
    }
    if(JSON.stringify(existing)===JSON.stringify(merged)){
        return {exists:true,updated:false};
    }
    return {
        exists:true,
        updated:true,
        packagePath,
        source,
        content:`${JSON.stringify(merged,null,2)}\n`
    };
}

async function applyPackageMerge(workspaceRoot,plan,{signal,onEvent}){
    if(!plan.updated)return false;
    throwIfAborted(signal);
    await assertNoLinkedAncestors(workspaceRoot,'package.json');
    const packageInfo=await lstat(plan.packagePath);
    if(packageInfo.isSymbolicLink()||!packageInfo.isFile())fail('Existing package.json must be a real file.');
    if(await readFile(plan.packagePath,'utf8')!==plan.source){
        fail('Existing package.json changed after Arcane preflight; no values were overwritten. Retry arcane init.');
    }
    await writeFile(plan.packagePath,plan.content,'utf8');
    await emit(onEvent,{type:'scaffold.file.merged',path:'package.json'});
    return true;
}

async function writeMissingFiles(workspaceRoot,files,{signal,onEvent}){
    const createdFiles=[];
    const skippedFiles=[];
    const entries=[];
    for(const [relative,content] of files){
        throwIfAborted(signal);
        const destination=path.resolve(workspaceRoot,...relative.split('/'));
        const boundary=path.relative(workspaceRoot,destination);
        if(boundary.startsWith('..')||path.isAbsolute(boundary))fail(`Template path escapes the workspace: ${relative}.`);
        await assertNoLinkedAncestors(workspaceRoot,relative);
        let exists=false;
        try{
            const info=await lstat(destination);
            if(info.isSymbolicLink())fail(`Refusing to write through a symbolic link: ${relative}.`);
            if(!info.isFile())fail(`Template file path is occupied by a non-file entry: ${relative}.`);
            exists=true;
        }catch(error){
            if(error?.code!=='ENOENT')throw error;
        }
        entries.push({relative,content,destination,exists});
    }
    for(const {relative,content,destination,exists} of entries){
        throwIfAborted(signal);
        if(exists){
            skippedFiles.push(relative);
            await emit(onEvent,{type:'scaffold.file.skipped',path:relative});
            continue;
        }
        await mkdir(path.dirname(destination),{recursive:true});
        await assertNoLinkedAncestors(workspaceRoot,relative);
        await writeFile(destination,content,{encoding:'utf8',flag:'wx'});
        createdFiles.push(relative);
        await emit(onEvent,{type:'scaffold.file.created',path:relative});
    }
    return {createdFiles,skippedFiles};
}

async function runGitInit(workspaceRoot,signal,onEvent){
    throwIfAborted(signal);
    await emit(onEvent,{type:'scaffold.git.started',command:'git init -b main'});
    return new Promise((resolve,reject)=>{
        throwIfAborted(signal);
        const child=spawn('git',['init','-b','main'],{
            cwd:workspaceRoot,
            shell:false,
            stdio:['ignore','pipe','pipe'],
            windowsHide:true
        });
        let stderr='';
        child.stderr.setEncoding('utf8');
        child.stderr.on('data',chunk=>{stderr+=chunk;});
        const abort=()=>child.kill();
        signal?.addEventListener('abort',abort,{once:true});
        child.once('error',error=>{
            signal?.removeEventListener('abort',abort);
            reject(error);
        });
        child.once('close',code=>{
            signal?.removeEventListener('abort',abort);
            if(signal?.aborted){
                try{throwIfAborted(signal);}catch(error){reject(error);}
                return;
            }
            if(code!==0){
                const error=new Error(`git init failed with exit code ${code}: ${stderr.trim()}`);
                error.code='ARCANE_OPERATION_FAILED';
                reject(error);
                return;
            }
            void emit(onEvent,{type:'scaffold.git.completed'}).then(resolve,reject);
        });
    });
}

export async function createWorkspace({
    targetPath,
    appId,
    appsRoot='.',
    displayName,
    target='browser',
    initializeGit=false,
    signal,
    onEvent
}){
    validateInputs(appId,displayName);
    validateScaffoldTarget(target);
    if(!['apps','.'].includes(appsRoot))fail('appsRoot must be apps or .','ARCANE_USAGE');
    if(!is.string(targetPath)||!targetPath.trim())fail('targetPath is required.','ARCANE_USAGE');
    if(!is.boolean(initializeGit))fail('initializeGit must be a boolean.','ARCANE_USAGE');
    throwIfAborted(signal);
    const workspaceRoot=path.resolve(targetPath);
    await emit(onEvent,{type:'scaffold.started',mode:'create',workspaceRoot,appId,target});
    await assertCreateTarget(workspaceRoot);
    const operationResult=await withWorkspaceOperationLock({
        workspaceRoot,
        operation:'scaffold-create',
        signal,
        onEvent
    },async workspaceOperationLease=>{
    const template=workspaceTemplate({
        appId,
        appsRoot,
        displayName,
        target,
        appIcon:await scaffoldIcon(target)
    });
    const writtenFiles=await writeMissingFiles(workspaceRoot,template.files,{signal,onEvent});
    const workspaceRuntime=appsRoot==='.'?null:await materializeWorkspaceRuntimeContent({
        workspaceRoot,
        signal,
        onEvent
    });
    const importMap=appsRoot==='.'?{pending:true,reason:'sdk-install-required'}:await generateImportMap({
        workspaceRoot,
        appId,
        appRoot:resolveAppRoot(workspaceRoot,{appsRoot},appId),
        workspaceOperationLease,
        signal,
        onEvent
    });
    if(initializeGit)await runGitInit(workspaceRoot,signal,onEvent);
    const result={
        workspaceRoot,
        appId,
        appsRoot,
        displayName:template.name,
        target,
        ...writtenFiles,
        workspaceRuntime,
        importMap,
        gitInitialized:Boolean(initializeGit)
    };
    return result;
    });
    await emit(onEvent,{type:'scaffold.completed',...operationResult});
    return operationResult;
}

export async function initWorkspace({
    workspaceRoot=process.cwd(),
    appId,
    appsRoot,
    displayName,
    target='browser',
    signal,
    onEvent
}){
    if(appId!==undefined)validateInputs(appId,displayName);
    validateScaffoldTarget(target);
    throwIfAborted(signal);
    const resolvedRoot=path.resolve(workspaceRoot);
    await emit(onEvent,{type:'scaffold.started',mode:'init',workspaceRoot:resolvedRoot,appId,target});
    await assertInitTarget(resolvedRoot);
    const operationResult=await withWorkspaceOperationLock({
        workspaceRoot:resolvedRoot,
        operation:'scaffold-init',
        signal,
        onEvent
    },async workspaceOperationLease=>{
    const profile=await existingWorkspaceProfile(resolvedRoot);
    const workspaceMode=profile?.workspaceMode??'external';
    const selectedAppsRoot=appsRoot??profile?.config.appsRoot??'.';
    if(!['apps','.'].includes(selectedAppsRoot))fail('appsRoot must be apps or .','ARCANE_USAGE');
    if(profile&&selectedAppsRoot!==profile.config.appsRoot){
        fail('appsRoot must match the existing workspace layout; init does not relocate an application.','ARCANE_USAGE');
    }
    if(workspaceMode==='integrated'&&selectedAppsRoot==='.'){
        fail('The integrated workspace keeps applications under apps; root scaffolding selects a standalone workspace.','ARCANE_USAGE');
    }
    if(selectedAppsRoot==='.'){
        let existingId;
        try{existingId=JSON.parse(await readFile(path.join(resolvedRoot,'arcane-package.json'),'utf8')).id;}
        catch(error){if(error?.code!=='ENOENT')throw error;}
        if(existingId!==undefined){
            if(appId!==undefined&&appId!==existingId){
                fail(`The root application id is ${existingId}; init does not replace its identity.`,'ARCANE_USAGE');
            }
            appId=existingId;
        }
    }
    appId??=path.basename(resolvedRoot).normalize('NFKD').toLowerCase()
        .replace(/[^a-z0-9]+/gu,'-').replace(/^-+|-+$/gu,'')||'arcane-app';
    validateInputs(appId,displayName);
    const existingPackage=workspaceMode==='external'
        ?await readExistingPackage(resolvedRoot)
        :null;
    const sdkDeclaration=workspaceMode==='external'
        ?profile?.config.sdkPackageSource!==undefined
            ?resolveSdkPackageDeclaration(existingPackage.document??{}, {
                allowMissing:true,
                packageSource:profile.config.sdkPackageSource
            })
            :(existingPackage.exists
                    ?resolveSdkPackageDeclaration(existingPackage.document,{allowMissing:true})
                    :null)
                ??defaultSdkDeclaration()
        :null;
    const template=workspaceMode==='integrated'
        ?workspaceTemplate({
            appId,
            appsRoot:selectedAppsRoot,
            displayName,
            appOnly:true,
            namedImports:true,
            minimumCoreVersion:await integratedCoreVersion(resolvedRoot),
            target,
            appIcon:await scaffoldIcon(target)
        })
        :workspaceTemplate({
            appId,
            appsRoot:selectedAppsRoot,
            displayName,
            sdkDependencyName:sdkDeclaration.dependencyName,
            sdkDependencySpecifier:sdkDeclaration.specifier,
            sdkPackageSource:sdkDeclaration.packageSource,
            target,
            appIcon:await scaffoldIcon(target)
        });
    const packagePlan=workspaceMode==='integrated'
        ?{exists:true,updated:false}
        :await prepareExistingPackage(
            resolvedRoot,
            template.files,
            existingPackage,
            sdkDeclaration
        );
    const writtenFiles=await writeMissingFiles(resolvedRoot,template.files,{signal,onEvent});
    if(workspaceMode==='external'&&writtenFiles.skippedFiles.includes('arcane.lock.json')){
        throwIfAborted(signal);
        await assertNoLinkedAncestors(resolvedRoot,'arcane.lock.json');
        const lockPath=path.join(resolvedRoot,'arcane.lock.json');
        const lockInfo=await lstat(lockPath);
        if(lockInfo.isSymbolicLink()||!lockInfo.isFile()){
            fail('Existing arcane.lock.json must be a real file.');
        }
        await writeFile(
            lockPath,
            template.files.get('arcane.lock.json'),
            'utf8'
        );
        writtenFiles.skippedFiles=writtenFiles.skippedFiles.filter(
            relative=>relative!=='arcane.lock.json'
        );
        writtenFiles.replacedFiles=['arcane.lock.json'];
        await emit(onEvent,{type:'scaffold.file.replaced',path:'arcane.lock.json'});
    }
    const packageUpdated=await applyPackageMerge(resolvedRoot,packagePlan,{signal,onEvent});
    const directRuntime=workspaceMode==='external'&&selectedAppsRoot==='.';
    const workspaceRuntime=workspaceMode==='external'&&!directRuntime
        ?await materializeWorkspaceRuntimeContent({
            workspaceRoot:resolvedRoot,
            signal,
            onEvent
        })
        :null;
    let sdkInstalled=true;
    if(directRuntime){
        try{await lstat(path.join(resolvedRoot,sdkDeclaration.packageSource,'package.json'));}
        catch(error){if(error?.code==='ENOENT')sdkInstalled=false;else throw error;}
    }
    const importMap=!sdkInstalled?{pending:true,reason:'sdk-install-required'}:await generateImportMap({
        workspaceRoot:resolvedRoot,
        appId,
        appRoot:resolveAppRoot(resolvedRoot,{appsRoot:selectedAppsRoot},appId),
        workspaceOperationLease,
        signal,
        onEvent
    });
    const result={
        workspaceRoot:resolvedRoot,
        workspaceMode,
        appId,
        appsRoot:selectedAppsRoot,
        displayName:template.name,
        target,
        ...writtenFiles,
        packageUpdated,
        workspaceRuntime,
        importMap,
        gitInitialized:false
    };
    return result;
    });
    await emit(onEvent,{type:'scaffold.completed',...operationResult});
    return operationResult;
}

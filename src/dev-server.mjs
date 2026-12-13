import Is from 'strong-type';
import {Server} from 'node-http-server';
import contentTypes from 'node-http-server/mime-types';
import {constants as FS_CONSTANTS} from 'node:fs';
import {lstat,open,readFile,readdir,realpath} from 'node:fs/promises';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import {resolveWorkspace} from './workspace.mjs';
import {appRelativeRoot} from './app-layout.mjs';
import {readInstalledSdkLayout} from './sdk-runtime-layout.mjs';
import {APP_DESCRIPTOR_NAME, projectPackageManifest} from './app-descriptor.mjs';
import {APP_CONFIG_NAME, validateAppConfig} from './packager/core.mjs';
import {createEventQueue} from './event-queue.mjs';
import {
    applyPwaEntryReferences,inspectImportMapHtml,MANAGED_IMPORT_MAP_ATTRIBUTE,
    readWorkspaceAssetVersion,resolveAssetReference,rewriteAssetReferences,versionAssetUrl
} from './import-map.mjs';
import {createPwaArtifacts,selectPwaFiles} from './pwa.mjs';
import {createPwaRetirementResponse} from './pwa-retirement.mjs';

const is = new Is(false);

const READ_ONLY_NO_FOLLOW=FS_CONSTANTS.O_RDONLY|(FS_CONSTANTS.O_NOFOLLOW??0);
const PRIVATE_SOURCE_SEGMENTS=new Set([
    'arcane-app.json','arcane-package.json','test','tests','scripts','node_modules','dist','local'
]);
const SDK_RUNTIME_SOURCE_PROTOCOL='arcane-sdk-runtime-source/1';
const SDK_RUNTIME_SOURCE_ARCANE_ROOTS=new Set([
    'components','css','entities','img','modules','security'
]);
const SDK_INSTALLED_ARCANE_ROOTS=new Set([
    ...SDK_RUNTIME_SOURCE_ARCANE_ROOTS,
    'dependencies',
    'sdk'
]);
const SDK_RUNTIME_SOURCE_PRIVATE_SEGMENTS=new Set([
    'node_modules','.git','.hg','.svn','cvs'
]);
const SDK_RUNTIME_SOURCE_PRIVATE_MANIFESTS=new Set([
    'arcane-app.json','arcane-package.json','arcane.lock.json',
    'arcane_app_release.json','arcane_runtime_release.json','arcane_sdk_browser_release.json'
]);

function fail(message,code='ARCANE_OPERATION_FAILED'){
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

function deny(response,status,message){
    response.removeHeader('Last-Modified');
    response.writeHead(status,{
        'content-type':'text/plain; charset=utf-8'
    });
    response.end(`${message}\n`);
}

function parseRequestTarget(rawUrl){
    const raw=String(rawUrl||'/');
    if(!raw.startsWith('/'))return null;
    const rawPath=raw.split(/[?#]/u,1)[0];
    let decoded;
    try{decoded=decodeURIComponent(rawPath);}
    catch{return null;}
    if(!decoded.startsWith('/')||/[\x00-\x1f\x7f]/u.test(decoded)
        ||/[<>"|?*]/u.test(decoded)||decoded.includes('\\'))return null;
    const segments=decoded.split('/').filter(Boolean);
    if(segments.some(segment=>segment==='.'||segment==='..'||segment.includes(':')
        ||segment.endsWith('.')||segment.endsWith(' ')
        ||/^(?:con|prn|aux|nul|clock\$|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])(?:\..*)?$/iu
            .test(segment)))return null;
    let parsed;
    try{parsed=new URL(raw,'http://127.0.0.1');}
    catch{return null;}
    return {segments,path:decoded,pathname:parsed.pathname,search:parsed.search,searchParams:parsed.searchParams};
}

function resolveInside(root,segments){
    const candidate=path.resolve(root,...segments);
    const relative=path.relative(root,candidate);
    if(relative.startsWith('..')||path.isAbsolute(relative))return null;
    return candidate;
}

function inventoryKey(value){
    return process.platform==='win32'?value.toLowerCase():value;
}

function canonicalLocationKey(value){
    return inventoryKey(path.resolve(value));
}

function pathIsWithin(root,candidate){
    const relative=path.relative(root,candidate);
    return relative===''||(!path.isAbsolute(relative)&&relative!=='..'
        &&!relative.startsWith(`..${path.sep}`));
}

function pathsOverlap(left,right){
    return pathIsWithin(left,right)||pathIsWithin(right,left);
}

async function canonicalRealDirectory(requested,label){
    let info;
    try{
        info=await lstat(requested);
    }catch{
        fail(`${label} must be an existing real directory.`,'ARCANE_DEV_RUNTIME_SOURCE_INVALID');
    }
    if(info.isSymbolicLink()||!info.isDirectory()){
        fail(`${label} must be an existing real directory.`,'ARCANE_DEV_RUNTIME_SOURCE_INVALID');
    }
    let canonical;
    try{
        canonical=await realpath(requested);
    }catch{
        fail(`${label} could not be resolved as a real directory.`,'ARCANE_DEV_RUNTIME_SOURCE_INVALID');
    }
    if(canonicalLocationKey(canonical)!==canonicalLocationKey(requested)){
        fail(`${label} must not contain a symlink or reparse-point escape.`,'ARCANE_DEV_RUNTIME_SOURCE_INVALID');
    }
    return canonical;
}

function sdkRuntimeSourcePathAllowed(relative,{arcaneRoots=null}={}){
    if(relative.length===0)return false;
    const normalized=relative.map(function normalizeRuntimeSourceSegment(segment){
        return segment.normalize('NFC').toLowerCase();
    });
    if(normalized.some(function runtimeSourceSegmentIsPrivate(segment){
        return segment.startsWith('.')||SDK_RUNTIME_SOURCE_PRIVATE_SEGMENTS.has(segment)
            ||SDK_RUNTIME_SOURCE_PRIVATE_MANIFESTS.has(segment);
    }))return false;
    return arcaneRoots===null||arcaneRoots.has(normalized[0]);
}

function sdkArcaneSourcePathAllowed(relative){
    return sdkRuntimeSourcePathAllowed(relative,{arcaneRoots:SDK_RUNTIME_SOURCE_ARCANE_ROOTS});
}

function sdkInstalledArcanePathAllowed(relative){
    return sdkRuntimeSourcePathAllowed(relative,{arcaneRoots:SDK_INSTALLED_ARCANE_ROOTS});
}

function sdkDependencySourcePathAllowed(relative){
    return sdkRuntimeSourcePathAllowed(relative);
}

function sdkBrowserSourcePathAllowed(relative){
    return sdkRuntimeSourcePathAllowed(relative);
}

async function emitRuntimeSourceEvent(onEvent,event){
    if(is.function(onEvent))await onEvent(event);
}

async function verifySdkRuntimeSourceRoot(sourceRoot,workspaceRoot,appId,{signal,onEvent}={}){
    throwIfAborted(signal);
    if(!is.string(sourceRoot)||!sourceRoot.trim()){
        fail('sdkRuntimeSourceRoot must name an Arcane SDK directory.',
            'ARCANE_DEV_RUNTIME_SOURCE_INVALID');
    }
    const requestedRoot=path.resolve(sourceRoot);
    await emitRuntimeSourceEvent(onEvent,{
        type:'runtime.source.mount.started',
        appId,
        requestedRoot,
        target:'browser'
    });
    const canonicalRoot=await canonicalRealDirectory(requestedRoot,'SDK runtime source root');
    const canonicalWorkspaceRoot=await realpath(workspaceRoot);
    if(pathsOverlap(canonicalRoot,canonicalWorkspaceRoot)){
        fail('SDK runtime source root must not overlap the application workspace.',
            'ARCANE_DEV_RUNTIME_SOURCE_INVALID');
    }

    const roots=[
        {
            path:'runtime/arcane',
            prefix:['arcane'],
            allow:sdkArcaneSourcePathAllowed
        },
        {
            path:'runtime/strong-type',
            prefix:['arcane','dependencies','strong-type'],
            allow:sdkDependencySourcePathAllowed
        },
        {
            path:'browser-runtime',
            prefix:['arcane','sdk'],
            allow:sdkBrowserSourcePathAllowed
        }
    ];
    const mappings=[];
    for(let index=0;index<roots.length;index+=1){
        throwIfAborted(signal);
        const root=roots[index];
        const requested=path.join(canonicalRoot,...root.path.split('/'));
        const canonical=await canonicalRealDirectory(requested,`SDK runtime source ${root.path}`);
        if(!pathIsWithin(canonicalRoot,canonical)){
            fail(`SDK runtime source ${root.path} must remain inside the SDK root.`,
                'ARCANE_DEV_RUNTIME_SOURCE_INVALID');
        }
        mappings.push({prefix:root.prefix,root:canonical,allow:root.allow});
        await emitRuntimeSourceEvent(onEvent,{
            type:'runtime.source.mount.progress',
            current:index+1,
            total:roots.length,
            path:root.path
        });
    }
    const runtime={
        mode:'sdk-source',
        protocol:SDK_RUNTIME_SOURCE_PROTOCOL,
        mutable:true,
        distributionAuthority:false,
        sourceRoot:canonicalRoot
    };
    await emitRuntimeSourceEvent(onEvent,{
        type:'runtime.source.mount.ready',
        appId,
        canonicalRoot,
        protocol:SDK_RUNTIME_SOURCE_PROTOCOL,
        routeCount:mappings.length
    });
    return {mappings,runtime};
}

function routePrefixKey(prefix){
    return prefix.map(segment=>segment.normalize('NFC').toLowerCase()).join('/');
}

function deterministicMappings(mappings){
    const seen=new Map();
    for(const mapping of mappings){
        const key=routePrefixKey(mapping.prefix);
        const prior=seen.get(key);
        if(prior){
            fail(
                `Development server routes collide after case/NFC normalization: `
                +`/${prior.prefix.join('/')} and /${mapping.prefix.join('/')}.`
            );
        }
        seen.set(key,mapping);
    }
    return [...mappings].sort((left,right)=>{
        if(left.prefix.length!==right.prefix.length)return right.prefix.length-left.prefix.length;
        const leftKey=routePrefixKey(left.prefix);
        const rightKey=routePrefixKey(right.prefix);
        return leftKey<rightKey?-1:leftKey>rightKey?1:0;
    });
}

function createFileWorkLimiter(){
    return async work=>work();
}

async function openSafeFile(root, segments, {readContent = true} = {}) {
    const candidate=resolveInside(root,segments);
    if(!candidate)return null;
    let current=root;
    for(const segment of segments){
        current=path.join(current,segment);
        let info;
        try{info=await lstat(current);}
        catch(error){
            if(error?.code==='ENOENT')return null;
            throw error;
        }
        if(info.isSymbolicLink())return null;
    }

    const currentInfo=await lstat(candidate);
    if(currentInfo.isSymbolicLink()||!currentInfo.isFile())return null;
    const canonicalCandidate=await realpath(candidate);
    if(!pathIsWithin(root,canonicalCandidate))return null;
    let handle;
    try{
        handle=await open(candidate,READ_ONLY_NO_FOLLOW);
    }catch(error){
        if(error?.code==='ENOENT'||error?.code==='ELOOP')return null;
        throw error;
    }
    try{
        const opened=await handle.stat();
        if(!opened.isFile())return null;
        const content = readContent ? await handle.readFile() : undefined;
        const servedCandidate=await realpath(candidate);
        if(!pathIsWithin(root,servedCandidate)
            ||canonicalLocationKey(servedCandidate)!==canonicalLocationKey(canonicalCandidate)){
            return null;
        }
        return {candidate: servedCandidate, content, modifiedAt: opened.mtime};
    }catch(error){
        if(error?.code==='ENOENT')return null;
        throw error;
    }finally{
        await handle.close().catch(()=>{});
    }
}

async function serveGeneratedRepresentation(fileServer, request, response, {
    lastModified, contentType, body
}) {
    if (lastModified) {
        const modified = lastModified.toUTCString();
        response.setHeader('Last-Modified', modified);
        const requested = Date.parse(request.headers['if-modified-since']);
        if (Number.isFinite(requested) && Date.parse(modified) <= requested) {
            response.writeHead(304);
            response.end();
            return;
        }
    }
    response.setHeader('Content-Type', contentType);
    await fileServer.serve(request, response, await body());
}

async function serveSourceFile(fileServer, request, response, opened, {
    assetVersion, revalidate = false, onReference, pwaEntry = false, lastModified,
    representationTracked = false
} = {}) {
    const extension = path.extname(opened.candidate).toLowerCase();
    const rewrite = assetVersion !== undefined && /\.(?:m?js|html?|css|json)$/iu.test(extension);
    if (revalidate) response.setHeader('Cache-Control', 'no-cache');
    if (!rewrite && !pwaEntry) {
        // Preserve the SDK's response headers while the module owns static
        // streaming and conditional requests, including its early 304 path.
        const writeHead = response.writeHead;
        response.writeHead = function writeDevelopmentHeaders(...arguments_) {
            this.removeHeader('ETag');
            this.removeHeader('X-Content-Type-Options');
            if (representationTracked) {
                if (lastModified) this.setHeader('Last-Modified', lastModified.toUTCString());
                else this.removeHeader('Last-Modified');
            }
            return writeHead.apply(this, arguments_);
        };
        const modifiedSince = request.headers['if-modified-since'];
        const range = request.headers.range;
        if (representationTracked) {
            const currentTime = lastModified ? Date.parse(lastModified.toUTCString()) : NaN;
            if (!(Date.parse(modifiedSince) >= currentTime)) delete request.headers['if-modified-since'];
            if (request.headers['if-range'] && !(Date.parse(request.headers['if-range']) >= currentTime)) {
                delete request.headers.range;
            }
        }
        try {
            await fileServer.serveFile(opened.candidate, request, response);
        } finally {
            if (modifiedSince !== undefined) request.headers['if-modified-since'] = modifiedSince;
            if (range !== undefined) request.headers.range = range;
        }
        return;
    }
    await serveGeneratedRepresentation(
        fileServer,
        request,
        response,
        {
            lastModified,
            contentType: contentTypes[extension.substring(1)] || 'application/octet-stream',
            body: async function createSourceRepresentation() {
                let content = opened.content ?? await readFile(opened.candidate);
                if (rewrite) {
                    content = rewriteAssetReferences(
                        content.toString('utf8'),
                        {filePath: opened.candidate, version: assetVersion, onReference}
                    );
                }
                if (pwaEntry) {
                    content = applyPwaEntryReferences(
                        content.toString('utf8'),
                        {manifestUrl: '/arcane.webmanifest', bootstrapUrl: '/arcane-pwa.mjs'}
                    );
                }
                return content;
            }
        }
    );
}

function observeResponseCompletion(response) {
    return new Promise(
        function observeOwnedResponse(resolve, reject) {
            function releaseResponseListeners() {
                response.removeListener('error', responseFailed);
                response.removeListener('finish', responseCompleted);
                response.removeListener('close', responseCompleted);
            }
            function responseCompleted() {
                releaseResponseListeners();
                resolve();
            }
            function responseFailed(error) {
                releaseResponseListeners();
                reject(error);
            }
            response.once('error', responseFailed);
            response.once('finish', responseCompleted);
            response.once('close', responseCompleted);
        }
    );
}

function sourcePathAllowed(relative,manifest){
    const posix=relative.join('/');
    if(!posix)return false;
    const segments=posix.split('/');
    if(segments.some(segment=>segment.startsWith('.')
        ||PRIVATE_SOURCE_SEGMENTS.has(segment.toLowerCase())))return false;
    const comparable=inventoryKey(posix);
    const excluded=(manifest.exclude||[]).some(item=>{
        const candidate=inventoryKey(item);
        return comparable===candidate||comparable.startsWith(`${candidate}/`);
    });
    if(excluded)return false;
    return manifest.include.some(item=>{
        const candidate=inventoryKey(item);
        return comparable===candidate||comparable.startsWith(`${candidate}/`);
    });
}

function sharedPathAllowed(relative,route){
    const posix=relative.join('/');
    if(!posix||relative.some(segment=>segment.startsWith('.')))return false;
    const comparable=inventoryKey(posix);
    const excluded=(route.exclude??[]).some(item=>{
        const candidate=inventoryKey(item);
        return comparable===candidate||comparable.startsWith(`${candidate}/`);
    });
    if(excluded)return false;
    return route.include.some(item=>{
        if(item==='.')return true;
        const candidate=inventoryKey(item);
        return comparable===candidate||comparable.startsWith(`${candidate}/`);
    });
}

async function sourceRoutes(workspaceRoot,appId,{
    sdkRuntimeSourceRoot,
    signal,
    onEvent
}){
    const resolved=await resolveWorkspace({workspaceRoot,appId});
    const appMapping={
        kind:'app',
        prefix:appRelativeRoot(resolved.config,resolved.appId).split('/').filter(Boolean),
        root:resolved.appRoot,
        include:resolved.app.manifest.include,
        allow:relative=>sourcePathAllowed(relative,resolved.app.manifest)
    };
    if(sdkRuntimeSourceRoot!==undefined){
        const sdkSource=await verifySdkRuntimeSourceRoot(
            sdkRuntimeSourceRoot,
            resolved.workspaceRoot,
            resolved.appId,
            {signal,onEvent}
        );
        const installedRoutes=resolved.config.browserRuntimeLayout==='installed-v1'
            ?resolved.config.sharedPayloads['browser-runtime']:null;
        const sourceMappings=installedRoutes?sdkSource.mappings.map(
            function selectLiveSourceDestination(mapping,index){
                const route=installedRoutes[[0,2,1][index]];
                return {...mapping,prefix:route.destination.split('/')};
            }
        ):sdkSource.mappings;
        return {
            workspaceRoot:resolved.workspaceRoot,
            workspaceMode:resolved.config.workspaceMode,
            config:resolved.config,
            appId:resolved.appId,
            app:resolved.app.manifest,
            startPath:applicationSourcePath(resolved.config,resolved.appId,resolved.app.manifest.entry),
            runtime:sdkSource.runtime,
            ...(installedRoutes?{browserRuntimeBase:`/${installedRoutes[1].destination}/`}:{}),
            mappings:[appMapping,...sourceMappings]
        };
    }
    if(resolved.config.workspaceMode==='integrated'
        ||resolved.config.browserRuntimeLayout==='installed-v1'){
        const installed=resolved.config.browserRuntimeLayout==='installed-v1'
            ?await readInstalledSdkLayout(resolved.workspaceRoot,resolved.config)
            :null;
        return {
            workspaceRoot:resolved.workspaceRoot,
            workspaceMode:resolved.config.workspaceMode,
            config:resolved.config,
            ...(installed?{installed}:{}),
            appId:resolved.appId,
            app:resolved.app.manifest,
            startPath:applicationSourcePath(resolved.config,resolved.appId,resolved.app.manifest.entry),
            mappings:[
                appMapping,
                ...resolved.config.sharedPayloads['browser-runtime'].map(route=>({
                    prefix:route.destination.split('/'),
                    root:path.join(resolved.workspaceRoot,...route.source.split('/')),
                    include:route.include,
                    allow:relative=>sharedPathAllowed(relative,route)
                }))
            ]
        };
    }
    const runtimeRoot=path.join(resolved.workspaceRoot,'arcane');
    return {
        workspaceRoot:resolved.workspaceRoot,
        workspaceMode:'external',
        config:resolved.config,
        appId:resolved.appId,
        app:resolved.app.manifest,
        startPath:applicationSourcePath(resolved.config,resolved.appId,resolved.app.manifest.entry),
        mappings:[
            appMapping,
            {
                prefix:['arcane'],
                root:runtimeRoot,
                include:[...SDK_INSTALLED_ARCANE_ROOTS],
                allow:sdkInstalledArcanePathAllowed
            }
        ]
    };
}

function applicationSourcePath(config,appId,relative='') {
    const root=appRelativeRoot(config,appId);
    return `/${root?`${root}/`:''}${relative}`;
}

function selectedApplicationDocument(app,relative){
    return app.documents===undefined||relative===app.entry||app.documents.includes(relative);
}

async function packagedRoutes(releaseRoot){
    if(!is.string(releaseRoot)||!releaseRoot.trim())fail('releaseRoot is required in packaged mode.','ARCANE_USAGE');
    const requested=path.resolve(releaseRoot);
    const canonical=await canonicalRealDirectory(requested,'Packaged release root');
    let pwa = false;
    let startPath = '/index.html';
    let rootDocument = null;
    try {
        const release = JSON.parse(
            await readFile(path.join(canonical, 'ARCANE_APP_RELEASE.json'), 'utf8')
        );
        const start = release.app.start ?? release.app.entry;
        if (release.app.rootDocument === './index.html') rootDocument = '/index.html';
        const startUrl = new URL(start, 'http://arcane.invalid/');
        startPath = `${startUrl.pathname}${startUrl.search}${startUrl.hash}`;
    } catch (error) {
        if (error.code !== 'ENOENT') throw error;
    }
    try {
        const manifest = JSON.parse(await readFile(path.join(canonical, 'arcane-offline.json'), 'utf8'));
        pwa = manifest.schemaVersion === 1;
    } catch (error) {
        if (error.code !== 'ENOENT') throw error;
    }
    return {
        workspaceRoot:null,
        appId:null,
        pwa,
        startPath,
        rootDocument,
        mappings:[{
            prefix:[],
            root:canonical
        }]
    };
}

async function sourcePwaAssets(routeSet, mappings, signal, resourceUrls, resourcePaths, runtimeDocuments = new Set()) {
    const records = new Map();
    const resources = new Map();
    await Promise.all(mappings.map(async function scanSourceMapping(mapping) {
        const visited = new Set();
        async function visitSourceResource(relative, knownDirent = null) {
            throwIfAborted(signal);
            const key = relative.join('/');
            if (visited.has(key)) return;
            visited.add(key);
            if (relative.length > 0 && mapping.allow && !mapping.allow(relative)) return;
            const location = path.join(mapping.root, ...relative);
            let isDir = false;
            let isFileEntry = false;
            if (knownDirent) {
                if (knownDirent.isSymbolicLink()) {
                    const info = await lstat(location);
                    isDir = info.isDirectory();
                    isFileEntry = info.isFile();
                } else {
                    isDir = knownDirent.isDirectory();
                    isFileEntry = knownDirent.isFile();
                }
            } else {
                let info;
                try {
                    info = await lstat(location);
                } catch (error) {
                    if (error.code === 'ENOENT') return;
                    throw error;
                }
                isDir = info.isDirectory();
                isFileEntry = info.isFile();
            }
            if (isDir) {
                const entries = await readdir(location, {withFileTypes: true});
                await Promise.all(entries.map(function visitChildResource(entry) {
                    return visitSourceResource([...relative, entry.name], entry);
                }));
            } else if (isFileEntry) {
                const segments = [...mapping.prefix, ...relative];
                const url = `/${segments.map(encodeURIComponent).join('/')}`;
                const appResource = mapping.kind === 'app';
                const logical = (appResource ? relative : segments).join('/');
                records.set(logical, url);
                resources.set(url, {mapping, relative});
            }
        }
        await Promise.all((mapping.include ?? ['']).map(function scanIncludedSource(selected) {
            return visitSourceResource(selected && selected !== '.' ? selected.split('/') : []);
        }));
    }));
    const origin = 'http://arcane.invalid';
    const entryUrl = new URL(routeSet.startPath, origin);
    const pending = [];
    const queued = new Set();
    const visited = new Set();
    const staticUrlsAdded = new Set();
    const referencesByPath = new Map();
    const referencePromises = new Map();
    function readPathReferences(pathname) {
        if (referencesByPath.has(pathname)) {
            return Promise.resolve(referencesByPath.get(pathname));
        }
        if (referencePromises.has(pathname)) {
            return referencePromises.get(pathname);
        }
        const record = resources.get(pathname);
        if (!record) return Promise.resolve(null);
        const managedMap = path.posix.basename(pathname) === 'arcane.importmap.json';
        const task = openSafeFile(record.mapping.root, record.relative).then(function extractFileReferences(opened) {
            if (!opened) {
                referencesByPath.set(pathname, null);
                return null;
            }
            const references = [];
            rewriteAssetReferences(
                opened.content.toString('utf8'),
                {
                    filePath: opened.candidate,
                    version: null,
                    onReference: function rememberSourceReference(reference) {
                        references.push(reference);
                    }
                }
            );
            const plainOwnerUrl = new URL(pathname, origin);
            const authoredBase = references.find(function documentBaseReference(reference) {
                return reference.baseHref;
            })?.baseHref ?? null;
            const staticEdges = [];
            const dynamicReferences = [];
            for (const reference of references) {
                if (reference.kind === 'import' && !/^(?:\.{1,2}\/|\/)/u.test(reference.url)) continue;
                if (managedMap || (!reference.baseHref && reference.baseKind === 'document')) {
                    dynamicReferences.push(reference);
                    continue;
                }
                let target;
                try {
                    target = resolveAssetReference(
                        {...reference, url: versionAssetUrl(reference.url, null)},
                        {ownerUrl: plainOwnerUrl, documentUrl: plainOwnerUrl, managedMap: false}
                    );
                } catch {
                    continue;
                }
                if (target.origin !== origin || !resources.has(target.pathname)) continue;
                const targetRecord = resources.get(target.pathname);
                if (reference.kind === 'document' && targetRecord.mapping.kind === 'app'
                    && !selectedApplicationDocument(routeSet.app, targetRecord.relative.join('/'))) {
                    staticEdges.push({resourceUrl: `${target.pathname}${target.search}`, traversable: false});
                    continue;
                }
                const traversable = reference.kind !== 'fetch'
                    && (reference.kind !== 'asset' || /\.css(?:[?#]|$)/iu.test(reference.url));
                staticEdges.push({
                    resourceUrl: `${target.pathname}${target.search}`,
                    traversable,
                    target,
                    isDocument: reference.kind === 'document'
                });
            }
            const parsed = {references, authoredBase, staticEdges, dynamicReferences};
            referencesByPath.set(pathname, parsed);
            return parsed;
        }).finally(function clearReferencePromise() {
            referencePromises.delete(pathname);
        });
        referencePromises.set(pathname, task);
        return task;
    }
    function enqueue(url, documentUrl) {
        const pathname = url.pathname;
        if (!resources.has(pathname)) return;
        const managedMap = path.posix.basename(pathname) === 'arcane.importmap.json';
        if (!/\.(?:m?js|html?|css)$/iu.test(pathname) && !managedMap) return;
        const context = `${pathname}\n${documentUrl.origin}${documentUrl.pathname}${documentUrl.search}`;
        if (visited.has(context) || queued.has(context)) return;
        queued.add(context);
        pending.push({url, documentUrl, context, managedMap});
    }
    enqueue(entryUrl, entryUrl);
    for (const selected of routeSet.app.documents ?? routeSet.app.include) {
        if (!/\.html?$/iu.test(selected)) continue;
        const url = new URL(
            applicationSourcePath(routeSet.config,routeSet.appId,selected.split('/').map(encodeURIComponent).join('/')),
            origin
        );
        enqueue(url, url);
    }
    function visitDynamicReference(reference, currentUrl, documentUrl, managedMap) {
        const {url, kind} = reference;
        let target;
        try {
            target = resolveAssetReference(
                {...reference, url: versionAssetUrl(url, null)},
                {ownerUrl: currentUrl, documentUrl, managedMap}
            );
        } catch {
            // Non-URL source values retain their authored behavior.
            return;
        }
        if (target.origin !== origin || !resources.has(target.pathname)) return;
        resourceUrls.add(`${target.pathname}${target.search}`);
        const targetRecord = resources.get(target.pathname);
        if (kind === 'document' && targetRecord.mapping.kind === 'app'
            && !selectedApplicationDocument(routeSet.app, targetRecord.relative.join('/'))) return;
        const traversable = kind !== 'fetch'
            && (kind !== 'asset' || /\.css(?:[?#]|$)/iu.test(url));
        if (traversable) {
            enqueue(target, kind === 'document' ? target : documentUrl);
        }
    }
    let runtimeRootsAdded = false;
    let cursor = 0;
    let warmupCursor = 0;
    while (cursor < pending.length) {
        if (warmupCursor < cursor) warmupCursor = cursor;
        // Warm each uncached resource read once concurrently as the queue expands.
        const warmup = [];
        while (warmupCursor < pending.length && warmup.length < 16) {
            const candidatePath = pending[warmupCursor++].url.pathname;
            if (referencesByPath.has(candidatePath) || referencePromises.has(candidatePath)) continue;
            warmup.push(readPathReferences(candidatePath));
        }
        if (warmup.length > 0) {
            await Promise.all(warmup);
        }
        const current = pending[cursor++];
        throwIfAborted(signal);
        const pathname = current.url.pathname;
        const record = resources.get(pathname);
        if (!record || visited.has(current.context)) continue;
        const managedMap = current.managedMap;
        visited.add(current.context);
        resourcePaths.add(decodeURIComponent(pathname));
        if (record.mapping.kind !== 'app' && /\.html?$/iu.test(pathname)) {
            runtimeDocuments.add(decodeURIComponent(pathname));
        }
        const parsed = await readPathReferences(pathname);
        if (!parsed) continue;
        const documentUrl = parsed.authoredBase
            ? new URL(parsed.authoredBase, current.url)
            : current.documentUrl;
        if (!runtimeRootsAdded && pathname === entryUrl.pathname) {
            runtimeRootsAdded = true;
            for (const [url, resource] of resources) {
                if ((resource.mapping.kind !== 'app' && /\.(?:m?js|html?|css)$/iu.test(url))
                    || path.posix.basename(url) === 'arcane.importmap.json') {
                    enqueue(new URL(url, origin), documentUrl);
                }
            }
        }
        if (!current.url.search) {
            const firstStaticVisit = !staticUrlsAdded.has(pathname);
            if (firstStaticVisit) staticUrlsAdded.add(pathname);
            for (const edge of parsed.staticEdges) {
                if (firstStaticVisit) resourceUrls.add(edge.resourceUrl);
                if (edge.traversable) {
                    enqueue(edge.target, edge.isDocument ? edge.target : documentUrl);
                }
            }
            for (const reference of parsed.dynamicReferences) {
                visitDynamicReference(reference, current.url, documentUrl, managedMap);
            }
            continue;
        }
        for (const reference of parsed.references) {
            if (reference.kind === 'import' && !/^(?:\.{1,2}\/|\/)/u.test(reference.url)) continue;
            visitDynamicReference(reference, current.url, documentUrl, managedMap);
        }
    }
    const assets = selectPwaFiles([...records.keys()].sort(), routeSet.app.pwa).map(
        function selectedSourceUrl(relative) {
            return records.get(relative);
        }
    );
    const selectedUrls = new Set(assets);
    for (const resourceUrl of resourceUrls) {
        const url = new URL(resourceUrl, 'http://arcane.invalid');
        if (selectedUrls.has(url.pathname)) selectedUrls.add(resourceUrl);
    }
    return [...selectedUrls].sort();
}

export async function collectSourcePwaAssets({workspaceRoot,appId,signal,onEvent}={}){
    const routes=await sourceRoutes(workspaceRoot,appId,{signal,onEvent});
    return sourcePwaAssets(routes,routes.mappings,signal,new Set(),new Set());
}

function closeDevelopmentListeners(fileServer, tlsServer) {
    const closeTls = tlsServer ? new Promise(
        function closeRawTlsListener(resolve, reject) {
            tlsServer.close(function rawTlsClosed(error) {
                if (error && error.code !== 'ERR_SERVER_NOT_RUNNING') reject(error);
                else resolve();
            });
        }
    ) : Promise.resolve();
    return Promise.allSettled([fileServer.close(), closeTls]).then(
        function developmentListenersClosed(results) {
            const errors = results.filter(result => result.status === 'rejected').map(result => result.reason);
            if (errors.length === 1) throw errors[0];
            if (errors.length > 1) throw new AggregateError(errors, 'Development listener shutdown failed.');
        }
    );
}

function deployDevelopmentServer(fileServer, signal, {tlsServer, host, port}) {
    return new Promise(
        function deployOwnedListeners(resolve, reject) {
            let listeners = [];
            const ready = new Set();
            let settled = false;
            function cleanupDeployment() {
                signal?.removeEventListener('abort', abortDeployment);
                for (const listener of listeners) listener.removeListener('error', failedDeployment);
            }
            async function failedDeployment(error) {
                if (settled) return;
                settled = true;
                try {
                    await closeDevelopmentListeners(fileServer, tlsServer);
                } catch (closeError) {
                    error = new AggregateError([error, closeError], 'Development listener startup failed.');
                } finally {
                    cleanupDeployment();
                }
                reject(error);
            }
            function abortDeployment() {
                void failedDeployment(signal.reason || new Error('Operation cancelled.'));
            }
            function listenerReady(instance, readyListener) {
                if (settled) return;
                ready.add(readyListener);
                if (!listeners.every(listener => ready.has(listener))) return;
                settled = true;
                cleanupDeployment();
                resolve(tlsServer ?? fileServer.secureServer ?? fileServer.server);
            }
            try {
                throwIfAborted(signal);
                signal?.addEventListener('abort', abortDeployment, {once: true});
                fileServer.deploy(listenerReady);
                listeners = [fileServer.server, fileServer.secureServer, tlsServer].filter(Boolean);
                for (const listener of listeners) listener.on('error', failedDeployment);
                tlsServer?.listen(port, host, function rawTlsListenerReady() {
                    listenerReady(fileServer, tlsServer);
                });
            } catch (error) {
                void failedDeployment(error);
            }
        }
    );
}

function browserHostname(host){
    return host.includes(':')?`[${host}]`:host;
}

function networkUrlsForAddress(address,startPath,protocol){
    if(address.address==='127.0.0.1'||address.address==='::1')return [];
    const allIPv4=address.address==='0.0.0.0';
    const allInterfaces=address.address==='::';
    const urls=new Set();
    for(const entries of Object.values(os.networkInterfaces())){
        for(const entry of entries??[]){
            if(entry.internal)continue;
            // Scoped IPv6 addresses need the receiving device's interface,
            // so they cannot provide a portable browser link for another device.
            if(entry.family==='IPv6'&&entry.scopeid)continue;
            if(allIPv4&&entry.family!=='IPv4')continue;
            if(!allIPv4&&!allInterfaces&&entry.address!==address.address)continue;
            urls.add(`${protocol}//${browserHostname(entry.address)}:${address.port}${startPath}`);
        }
    }
    return [...urls];
}

async function resolveDevelopmentTls({workspaceRoot,tls,certPath,keyPath,signal}){
    if(tls!==undefined&&tls!==null&&tls!==false){
        if(!is.object(tls)||is.array(tls)){
            fail('Development server tls must be a Node HTTPS options object.','ARCANE_USAGE');
        }
        return {options:tls};
    }
    if((certPath===undefined)!==(keyPath===undefined)){
        fail('HTTPS development requires both certPath and keyPath when either is supplied.','ARCANE_USAGE');
    }
    const certificatePath=path.resolve(workspaceRoot,certPath??'.arcane/dev/server-cert.pem');
    const privateKeyPath=path.resolve(workspaceRoot,keyPath??'.arcane/dev/server-key.pem');
    try{
        const reads=await Promise.allSettled([
            realpath(certificatePath),
            realpath(privateKeyPath)
        ]);
        for(const read of reads){
            if(read.status==='rejected')throw read.reason;
        }
        return {
            certificatePath: reads[0].value,
            privateKeyPath: reads[1].value
        };
    }catch(error){
        if(error.code==='ENOENT'){
            fail(
                `Arcane development and packaged previews default to HTTPS. `
                +`Provide a certificate at ${certificatePath} and a key at ${privateKeyPath}, `
                +'or select existing files with --cert and --key.',
                'ARCANE_DEV_TLS_MISSING'
            );
        }
        throw error;
    }
}

async function startOwnedDevServer({
    workspaceRoot=process.cwd(),
    appId,
    mode='source',
    releaseRoot,
    host='127.0.0.1',
    port=0,
    httpPort=0,
    http = false,
    https: requestedHttps,
    tls,
    certPath,
    keyPath,
    localAI,
    core = localAI,
    signal,
    sdkRuntimeSourceRoot
}={},events,releaseSignal){
    throwIfAborted(signal);
    if(mode!=='source'&&mode!=='packaged')fail(`Unsupported server mode: ${String(mode)}.`,'ARCANE_USAGE');
    if(sdkRuntimeSourceRoot!==undefined&&mode!=='source'){
        fail('sdkRuntimeSourceRoot is supported only in source development mode.','ARCANE_USAGE');
    }
    if(!is.string(host)||!host.trim()){
        fail('Development server host must be a nonempty string.','ARCANE_USAGE');
    }
    if(!is.integer(port)||port<0||port>65535)fail('port must be an integer from 0 through 65535.','ARCANE_USAGE');
    if (!is.integer(httpPort) || httpPort < 0 || httpPort > 65535) {
        fail('httpPort must be an integer from 0 through 65535.', 'ARCANE_USAGE');
    }
    if (!is.boolean(http)) {
        fail('http must be a boolean.', 'ARCANE_USAGE');
    }
    if (http && (requestedHttps === true || (tls !== undefined && tls !== null && tls !== false)
        || certPath !== undefined || keyPath !== undefined || httpPort !== 0)) {
        fail('HTTP serving cannot combine TLS options or a separate httpPort; select its listener with port.', 'ARCANE_USAGE');
    }
    const protocol = http ? 'http:' : 'https:';
    const requestedRuntimeMode=mode==='source'&&sdkRuntimeSourceRoot!==undefined
        ?'sdk-source'
        :null;
    await events.send({
        type:'server.starting',
        protocol,
        mode,
        host,
        port,
        httpPort: http ? port : httpPort,
        appId,
        ...(requestedRuntimeMode?{runtimeMode:requestedRuntimeMode}:{})
    });
    const selectedTls = http ? null : await resolveDevelopmentTls(
        {workspaceRoot, tls, certPath, keyPath, signal}
    );
    throwIfAborted(signal);
    const routeSet=mode==='source'
        ?await sourceRoutes(workspaceRoot,appId,{
            sdkRuntimeSourceRoot,
            signal,
            onEvent:event=>events.send(event)
        })
        :await packagedRoutes(releaseRoot);
    const mappings=deterministicMappings(routeSet.mappings);
    const versionPath = mode === 'source'
        ? sdkRuntimeSourceRoot === undefined
            ? routeSet.installed?.versionPath ?? path.join(routeSet.workspaceRoot, 'arcane.lock.json')
            : path.join(routeSet.runtime.sourceRoot, 'package.json')
        : undefined;
    const [generatorInputs, initialAssetVersion, versionInput] = await Promise.all(
        [
            mode === 'source' ? Promise.all(
                [
                    lstat(new URL('./dev-server.mjs', import.meta.url)),
                    lstat(new URL('./import-map.mjs', import.meta.url)),
                    lstat(new URL('../package.json', import.meta.url))
                ]
            ) : [],
            selectedAssetVersion(),
            versionPath ? lstat(versionPath).catch(
                function optionalVersionMetadata(error) {
                    if (error.code !== 'ENOENT') throw error;
                    return null;
                }
            ) : null
        ]
    );
    const generatorModifiedAt = Math.max(
        0,
        ...generatorInputs.map(
            function generatorModification(input) {
                return input.mtimeMs;
            }
        )
    );
    async function selectedAssetVersion(){
        if(mode!=='source')return undefined;
        if(routeSet.installed)return JSON.parse(await readFile(
            routeSet.installed.versionPath,'utf8'
        )).version;
        return sdkRuntimeSourceRoot===undefined
            ?readWorkspaceAssetVersion(routeSet.workspaceRoot)
            :JSON.parse(await readFile(
                path.join(routeSet.runtime.sourceRoot,'package.json'),'utf8'
            )).version;
    }
    let assetVersion = initialAssetVersion;
    let assetVersionModifiedAt = Math.max(generatorModifiedAt, versionInput?.mtimeMs ?? 0);
    function rememberAssetVersion(version) {
        if (version !== assetVersion) assetVersionModifiedAt = Date.now();
        assetVersion = version;
    }
    const documentMetadata = new Map();
    const representationMetadata = new Map();
    async function isManagedDocument(opened) {
        const previous = documentMetadata.get(opened.candidate);
        const modifiedAt = opened.modifiedAt.getTime();
        if (previous?.modifiedAt === modifiedAt) return previous.managed;
        opened.content = await readFile(opened.candidate);
        let managed = false;
        if (opened.content.includes(MANAGED_IMPORT_MAP_ATTRIBUTE)) {
            try {
                managed = inspectImportMapHtml(opened.content.toString('utf8')).managedMaps.length > 0;
            } catch {
                // An unrelated document is not a source validation surface.
            }
        }
        documentMetadata.set(
            opened.candidate,
            {modifiedAt, managed}
        );
        return managed;
    }
    function sourceRepresentation(opened, version, pwaEntry, rewritten) {
        const modifiedAt = opened.modifiedAt.getTime();
        const previous = representationMetadata.get(opened.candidate);
        if (previous?.modifiedAt === modifiedAt
            && previous.version === version && previous.pwaEntry === pwaEntry
            && previous.rewritten === rewritten) {
            if (!previous.lastModified && Date.now() >= previous.ambiguousThrough + 1000) {
                previous.lastModified = new Date();
            }
            return previous;
        }
        const lastModified = new Date(
            Math.max(modifiedAt, generatorModifiedAt, assetVersionModifiedAt, previous ? Date.now() : 0)
        );
        const previousTime = previous?.lastModified
            ? Date.parse(previous.lastModified.toUTCString()) : previous?.ambiguousThrough;
        // HTTP dates cannot distinguish two representations within one second.
        // Omit that ambiguous validator until a later request can date it honestly.
        const ambiguous = previousTime !== undefined
            && Date.parse(lastModified.toUTCString()) <= previousTime;
        const record = {
            modifiedAt, version, pwaEntry, rewritten,
            lastModified: ambiguous ? undefined : lastModified,
            ambiguousThrough: ambiguous ? previousTime : undefined
        };
        representationMetadata.set(opened.candidate, record);
        return record;
    }
    for(const mapping of mappings){
        const info=await lstat(mapping.root);
        if(info.isSymbolicLink()||!info.isDirectory())fail(`Server route root must be a real directory: ${mapping.root}.`);
        mapping.root=await realpath(mapping.root);
    }
    let currentSourceRoutes = {...routeSet, mappings};
    let sourceManifestInput;
    let sourceManifestTask;
    const appMapping = mappings.find(
        function selectedApplicationMapping(mapping) {
            return mapping.kind === 'app';
        }
    );
    async function refreshSourceRoutes() {
        // Share concurrent metadata reads; unchanged descriptors need no parse
        // or projection, and unrelated runtime requests do not wait here.
        if (!sourceManifestTask) {
            sourceManifestTask = readCurrentSourceRoutes().finally(
                function releaseSourceManifestTask() {
                    sourceManifestTask = null;
                }
            );
        }
        return sourceManifestTask;
    }
    async function readCurrentSourceRoutes() {
        throwIfAborted(signal);
        function optionalSourceMetadata(error) {
            if (error.code !== 'ENOENT') throw error;
            return null;
        }
        let manifestPath = path.join(appMapping.root, APP_DESCRIPTOR_NAME);
        const [rootIndex, descriptorInput] = await Promise.all(
            [
                lstat(path.join(routeSet.workspaceRoot, 'index.html')).catch(optionalSourceMetadata),
                lstat(manifestPath).catch(optionalSourceMetadata)
            ]
        );
        const rootDocument = rootIndex?.isFile() ? '/index.html' : null;
        let authored = true;
        let input = descriptorInput;
        if (!input) {
            authored = false;
            manifestPath = path.join(appMapping.root, APP_CONFIG_NAME);
            input = await lstat(manifestPath);
        }
        if (sourceManifestInput?.path === manifestPath
            && sourceManifestInput.modifiedAt === input.mtimeMs) {
            if (currentSourceRoutes.rootDocument !== rootDocument) {
                currentSourceRoutes = {...currentSourceRoutes, rootDocument};
            }
            return currentSourceRoutes;
        }
        const value = JSON.parse(await readFile(manifestPath, 'utf8'));
        const manifest = validateAppConfig(
            authored ? projectPackageManifest(value) : value,
            routeSet.appId,
            routeSet.config,
            manifestPath
        );
        const currentAppMapping = {
            ...appMapping,
            include: manifest.include,
            allow: function currentSourcePathAllowed(relative) {
                return sourcePathAllowed(relative, manifest);
            }
        };
        // Each request retains its own selection while an inventory or file read
        // runs. HTTP reads never rewrite the consumer's authored projections.
        currentSourceRoutes = {
            ...routeSet,
            app: manifest,
            pwaExplicitlyDisabled: (authored ? value.package?.pwa : value.pwa)?.enabled === false,
            rootDocument,
            startPath: applicationSourcePath(routeSet.config,routeSet.appId,manifest.entry),
            mappings: mappings.map(
                function currentSourceMapping(mapping) {
                    return mapping === appMapping ? currentAppMapping : mapping;
                }
            )
        };
        sourceManifestInput = {path: manifestPath, modifiedAt: input.mtimeMs};
        return currentSourceRoutes;
    }
    const pwaStates = new WeakMap();
    let currentPwaState;
    const pwaResourceUrls = new Set();
    function developmentPwaArtifacts(selectedRoutes, assets = [], version = assetVersion) {
        const rootApp = selectedRoutes.config.appsRoot === '.';
        const appBase = applicationSourcePath(selectedRoutes.config,selectedRoutes.appId);
        const navigationAliases = selectedRoutes.rootDocument ? {} : {'/': selectedRoutes.startPath};
        return createPwaArtifacts(
            {
                app: {
                    id: routeSet.appId,
                    displayName: selectedRoutes.app.displayName,
                    version: selectedRoutes.app.version,
                    entry: selectedRoutes.startPath
                },
                sdkVersion: version,
                pwa: selectedRoutes.app.pwa,
                files: [],
                assets,
                navigationAliases,
                basePath: '/',
                appBase,
                ...(rootApp ? {
                    installationId:`/apps/${routeSet.appId}/`
                } : {}),
                runtimeBase: selectedRoutes.browserRuntimeBase
                    ?? selectedRoutes.installed?.browserRuntimeBase ?? '/arcane/sdk/',
                mode: 'development'
            }
        );
    }
    function rememberPwaArtifacts(state, artifacts, generatedAt = new Date(), {includeInventory = true} = {}) {
        for (const file of artifacts.files) {
            if (!includeInventory && (file.path === 'arcane-sw.js' || file.path === 'arcane-offline.json')) {
                continue;
            }
            const previous = state.metadata.get(file.path);
            const previousTime = previous?.lastModified
                ? Date.parse(previous.lastModified.toUTCString()) : previous?.ambiguousThrough;
            let lastModified = previous?.content === file.content
                ? previous.lastModified
                : generatedAt;
            if (!lastModified && generatedAt.getTime() >= previousTime + 1000) {
                lastModified = generatedAt;
            }
            // A changed alias must not validate the prior body within one HTTP second.
            const ambiguous = previous?.content !== file.content && previousTime !== undefined
                && Date.parse(generatedAt.toUTCString()) <= previousTime;
            if (ambiguous) lastModified = undefined;
            state.metadata.set(
                file.path,
                {content: file.content, lastModified, ambiguousThrough: lastModified ? undefined : previousTime}
            );
        }
        state.artifacts = artifacts;
        return artifacts;
    }
    async function sourcePwaArtifact(targetPath, selectedRoutes) {
        let state = pwaStates.get(selectedRoutes);
        if (!state) {
            state = {metadata: new Map(currentPwaState?.metadata)};
            pwaStates.set(selectedRoutes, state);
            if (selectedRoutes === currentSourceRoutes) currentPwaState = state;
        }
        if (targetPath.endsWith('/arcane-sw.js')
            || targetPath.endsWith('/arcane-offline.json')) {
            if (!state.inventoryTask) {
                // Timestamp selection before traversal, so an older snapshot
                // finishing later cannot acquire a newer HTTP modification date.
                const generatedAt = new Date();
                state.inventoryTask = Promise.all(
                    [
                        sourcePwaAssets(selectedRoutes, selectedRoutes.mappings, signal, pwaResourceUrls, resourcePaths, runtimeDocuments),
                        selectedAssetVersion().then(
                            function rememberCurrentInventoryVersion(version) {
                                if (selectedRoutes === currentSourceRoutes) rememberAssetVersion(version);
                                return version;
                            }
                        )
                    ]
                ).then(
                    function prepareSourceOfflineInventory([assets, version]) {
                        return rememberPwaArtifacts(
                            state,
                            developmentPwaArtifacts(selectedRoutes, assets, version),
                            generatedAt
                        );
                    }
                ).finally(
                    function releaseSourceInventoryTask() {
                        state.inventoryTask = null;
                    }
                );
            }
            await state.inventoryTask;
        }
        const artifacts = state.artifacts ?? rememberPwaArtifacts(state, developmentPwaArtifacts(selectedRoutes), new Date(), {includeInventory: false});
        const file = artifacts.files.find(
            function requestedPwaFile(file) {
                return `/${file.path}` === targetPath;
            }
        );
        return {...file, lastModified: state.metadata.get(file.path).lastModified};
    }
    // Remember actual resource edges as their owners are served, not every
    // HTML/JS/CSS file in an application's document or attachment corpus.
    const resourcePaths=new Set([routeSet.startPath]);
    const runtimeDocuments=new Set();
    const componentReferences=new Map();
    async function isCurrentComponent(targetPath, selectedRoutes) {
        // Retain parsed edges, not lifetime classifications. Only current page
        // roots and observed runtime documents can make an original a component.
        const pending = [selectedRoutes.startPath, ...runtimeDocuments];
        for (const document of selectedRoutes.app.documents) {
            pending.push(applicationSourcePath(selectedRoutes.config, selectedRoutes.appId, document));
        }
        const visited = new Set();
        for (const ownerPath of pending) {
            throwIfAborted(signal);
            if (visited.has(ownerPath)) continue;
            visited.add(ownerPath);
            const target = parseRequestTarget(ownerPath.split('/').map(encodeURIComponent).join('/'));
            if (!target) continue;
            const mapping = selectedRoutes.mappings.find(function componentOwnerMapping(route) {
                return route.prefix.every(function componentOwnerSegment(segment, index) {
                    return target.segments[index] === segment;
                });
            });
            if (!mapping) continue;
            const relative = target.segments.slice(mapping.prefix.length);
            if (!relative.length || (mapping.allow && !mapping.allow(relative))) continue;
            if (!/\.html?$/iu.test(ownerPath)) continue;
            const opened = await openSafeFile(mapping.root, relative, {readContent: false});
            if (!opened) continue;
            const modifiedAt = opened.modifiedAt.getTime();
            let record = componentReferences.get(opened.candidate);
            if (record?.modifiedAt !== modifiedAt) {
                const references = [];
                rewriteAssetReferences(await readFile(opened.candidate, 'utf8'), {
                    filePath: opened.candidate,
                    version: null,
                    onReference: function currentComponentReference(reference) {
                        if (reference.kind === 'component') references.push(reference);
                    }
                });
                record = {modifiedAt, references};
                componentReferences.set(opened.candidate, record);
            }
            const ownerUrl = new URL(target.pathname, 'http://arcane.invalid');
            for (const reference of record.references) {
                let component;
                try {
                    component = resolveAssetReference(reference, {ownerUrl});
                } catch {
                    // Non-URL values retain their authored behavior.
                    continue;
                }
                if (component.origin !== ownerUrl.origin) continue;
                const componentTarget = parseRequestTarget(component.pathname);
                if (!componentTarget) continue;
                const componentPath = componentTarget.path;
                if (componentPath === targetPath) return true;
                pending.push(componentPath);
            }
        }
        return false;
    }
    const requestTasks=new Set();
    const runFileWork=createFileWorkLimiter();
    async function serveDevelopmentRequest(request, response) {
        let task;
        async function routeDevelopmentRequest() {
            if (!http && !request.socket.encrypted) {
                const address = (tlsServer ?? fileServer.secureServer).address();
                const authority = new URL(`http://${request.headers.host || browserHostname(host)}`);
                authority.protocol = 'https:';
                authority.port = String(address.port);
                response.writeHead(308, {Location: `${authority.origin}${request.url || '/'}`});
                response.end();
                return;
            }
            if (core && await core.handler(request, response)) return;
            if(request.method!=='GET'&&request.method!=='HEAD'){
                deny(response,405,'Method not allowed.');
                return;
            }
            const target=parseRequestTarget(request.url);
            if(!target){deny(response,400,'Invalid request path.');return;}
            const {segments}=target;
            const generatedPwaPath = ['/arcane.webmanifest', '/arcane-offline.json', '/arcane-sw.js', '/arcane-pwa.mjs']
                .includes(target.path);
            const requestedMapping = currentSourceRoutes.mappings.find(function currentRequestMapping(route) {
                return route.prefix.every(function currentRequestSegment(segment,index) {
                    return segments[index] === segment;
                });
            });
            const appRequest = requestedMapping?.kind === 'app';
            const selectedRoutes = mode === 'source' && (appRequest || segments.length === 0 || generatedPwaPath)
                ? await refreshSourceRoutes() : currentSourceRoutes;
            const pwaEnabled = mode === 'source' ? selectedRoutes.app?.pwa?.enabled === true : routeSet.pwa;
            if (mode === 'source' && pwaEnabled
                && generatedPwaPath) {
                const generated = await sourcePwaArtifact(target.path, selectedRoutes);
                response.setHeader('Cache-Control', 'no-cache');
                await serveGeneratedRepresentation(
                    fileServer,
                    request,
                    response,
                    {
                        // An older in-flight snapshot may finish after a newer
                        // selection. Its body cannot validate that newer output.
                        lastModified: selectedRoutes === currentSourceRoutes ? generated.lastModified : undefined,
                        contentType: contentTypes[path.extname(generated.path).substring(1).toLowerCase()],
                        body: function generatedPwaBody() {
                            return generated.content;
                        }
                    }
                );
                return;
            }
            if (mode === 'source' && selectedRoutes.config.appsRoot === '.'
                && selectedRoutes.pwaExplicitlyDisabled && target.path === '/arcane-sw.js') {
                const retirement = await createPwaRetirementResponse({
                    workspaceRoot: selectedRoutes.workspaceRoot,
                    pwa: selectedRoutes.app.pwa
                });
                if (retirement) {
                    response.statusCode = retirement.statusCode;
                    for (const [name, value] of Object.entries(retirement.headers)) {
                        response.setHeader(name, value);
                    }
                    // A former enabled worker's date cannot validate this retirement script.
                    await fileServer.serve(request, response, retirement.body);
                    return;
                }
            }
            const rootRequest = segments.length === 0;
            if (rootRequest && !selectedRoutes.rootDocument) {
                response.writeHead(302,{location:`${selectedRoutes.startPath}${target.search}`});
                response.end();
                return;
            }
            const resourceSegments = rootRequest ? ['index.html'] : segments;
            const hostRoot = rootRequest && mode === 'source'
                && (selectedRoutes.config.appsRoot !== '.' || !sourcePathAllowed(resourceSegments, selectedRoutes.app));
            // Only the host's exact root document is outside app selection.
            // Its direct URL and every other resource keep the selected routes.
            const mapping = hostRoot ? {kind: 'host', root: selectedRoutes.workspaceRoot, prefix: []}
                : selectedRoutes.mappings.find(
                    function requestedSourceMapping(route) {
                        return route.prefix.every(
                            function matchingSourcePrefix(segment, index) {
                                return resourceSegments[index] === segment;
                            }
                        );
                    }
                );
            if(!mapping){deny(response,404,'Not found.');return;}
            const relative=resourceSegments.slice(mapping.prefix.length);
            if(relative.length===0){deny(response,404,'Not found.');return;}
            if(mapping.allow&&!mapping.allow(relative)){deny(response,404,'Not found.');return;}
            await runFileWork(async function serveMappedResource() {
                const opened = await openSafeFile(
                    mapping.root,
                    relative,
                    {readContent: false}
                );
                if(!opened){deny(response,404,'Not found.');return;}
                if(selectedTls?.privateKeyPath
                    &&canonicalLocationKey(opened.candidate)===canonicalLocationKey(selectedTls.privateKeyPath)){
                    deny(response,404,'Not found.');
                    return;
                }
                if (hostRoot) {
                    const representation = sourceRepresentation(opened, assetVersion, false, false);
                    await serveSourceFile(
                        fileServer,
                        request,
                        response,
                        opened,
                        {lastModified: representation.lastModified, representationTracked: true}
                    );
                    return;
                }
                const resourcePath = rootRequest ? selectedRoutes.rootDocument : target.path;
                const extension=path.extname(opened.candidate).toLowerCase();
                const html=extension==='.html'||extension==='.htm';
                const explicitDocuments = mode === 'source' && mapping.kind === 'app'
                    && selectedRoutes.app.documents !== undefined;
                const explicitDocument = explicitDocuments && html
                    && selectedApplicationDocument(selectedRoutes.app, relative.join('/'));
                const selectedPwaDocument = mode === 'source' && pwaEnabled && html
                    && mapping.kind === 'app'
                    && !explicitDocuments && selectedRoutes.app.include.includes(relative.join('/'));
                const selectedDocument = resourcePath === selectedRoutes.startPath || explicitDocument || selectedPwaDocument;
                const managedDocument = !selectedDocument && !explicitDocuments && html && await isManagedDocument(opened);
                const entryDocument = selectedDocument || managedDocument;
                const managedMap=path.basename(opened.candidate)==='arcane.importmap.json';
                // A live server can span an SDK upgrade. Refresh the small
                // version record on navigation, not on each resource request.
                if(entryDocument||managedMap)rememberAssetVersion(await selectedAssetVersion());
                const runtimeResource=mapping.kind!=='app';
                if (runtimeResource && html) runtimeDocuments.add(resourcePath);
                const browserResource=['script','style','worker','sharedworker','serviceworker']
                    .includes(request.headers['sec-fetch-dest']);
                // Selecting application pages does not turn retained originals
                // into resources. HTML components remain owned by html-import.
                const componentDocument=explicitDocuments&&html&&!selectedDocument
                    &&await isCurrentComponent(resourcePath, selectedRoutes);
                const retainedDocument=explicitDocuments&&html&&!selectedDocument&&!componentDocument;
                const rewrite=!retainedDocument&&(runtimeResource||entryDocument||browserResource||managedMap
                    ||componentDocument||resourcePaths.has(resourcePath));
                const onReference = function observeServedResource(reference) {
                    const {url,kind,baseKind}=reference;
                    if (pwaEnabled && kind !== 'fetch'
                        && !(kind === 'import' && !/^(?:\.{1,2}\/|\/)/u.test(url))) {
                        try {
                            const documentUrl = new URL(resourcePath, 'http://arcane.invalid');
                            const resource = resolveAssetReference(
                                {...reference,url:versionAssetUrl(url,null)},
                                {ownerUrl:documentUrl}
                            );
                            if (resource.origin === documentUrl.origin) {
                                pwaResourceUrls.add(`${resource.pathname}${resource.search}`);
                            }
                        } catch {
                            // Non-URL resource values remain under their existing owner.
                        }
                    }
                    if(baseKind==='document'||kind==='fetch'||(kind==='asset'&&!/\.css(?:[?#]|$)/iu.test(url))
                        ||(kind==='import'&&!/^(?:\.{1,2}\/|\/)/u.test(url)))return;
                    try{
                        const documentUrl=new URL(resourcePath,'http://arcane.invalid');
                        const resource=resolveAssetReference(reference,{ownerUrl:documentUrl});
                        if(resource.origin===documentUrl.origin
                            &&/\.(?:m?js|html?|css)$/iu.test(resource.pathname)){
                            const resourcePath=decodeURIComponent(resource.pathname);
                            const appPrefix=applicationSourcePath(selectedRoutes.config,selectedRoutes.appId);
                            const appRelative=resourcePath.startsWith(appPrefix)?resourcePath.slice(appPrefix.length):null;
                            if(kind==='document'&&mode==='source'&&appRelative!==null
                                &&sourcePathAllowed(appRelative.split('/'),selectedRoutes.app)
                                &&!selectedApplicationDocument(selectedRoutes.app,appRelative))return;
                            resourcePaths.add(resourcePath);
                        }
                    }catch{ /* Non-URL values remain under their existing owner. */ }
                };
                const selectedVersion = rewrite && mode === 'source' ? null : undefined;
                const pwaEntry = mode === 'source' && pwaEnabled && entryDocument;
                const transformed = pwaEntry || (selectedVersion !== undefined
                    && /\.(?:m?js|html?|css|json)$/iu.test(extension));
                const representation = transformed || retainedDocument
                    ? sourceRepresentation(opened, assetVersion, pwaEntry, transformed) : undefined;
                await serveSourceFile(
                    fileServer,
                    request,
                    response,
                    opened,
                    {
                        assetVersion: selectedVersion,
                        revalidate: pwaEnabled || entryDocument || managedMap,
                        pwaEntry,
                        onReference,
                        lastModified: representation?.lastModified,
                        representationTracked: representation !== undefined
                    }
                );
            });
        }
        const responseCompletion = observeResponseCompletion(response);
        task = Promise.all(
            [routeDevelopmentRequest(), responseCompletion]
        ).catch(
            async function failedDevelopmentRequest(error) {
                await events.enqueue({type: 'server.request.failed', message: error.message});
                if (!response.headersSent) {
                    const status = error?.code === 'ARCANE_BACKPRESSURE' ? 503 : 500;
                    deny(response, status, 'Internal server error.');
                } else if (!response.destroyed) {
                    response.destroy(error);
                }
            }
        ).finally(
            function releaseDevelopmentRequest() {
                requestTasks.delete(task);
            }
        );
        requestTasks.add(task);
        await task;
        return true;
    }
    const fileServer = new Server(
        {
            root: mappings[0].root,
            host,
            port: http ? port : httpPort,
            server: {noCache: false, timeout: 0},
            ...(http ? {} : {
                https: {
                    only: false,
                    port,
                    ...(selectedTls.options ? {} : {
                        privateKey: selectedTls.privateKeyPath,
                        certificate: selectedTls.certificatePath
                    })
                }
            })
        }
    );
    fileServer.onRawRequest = serveDevelopmentRequest;
    // The module's public HTTPS configuration accepts PEM paths. Its HTTPS
    // guide leaves advanced TLS inputs to application code; preserve that
    // existing SDK input while the same public module methods serve all content.
    const tlsServer = selectedTls?.options
        ? https.createServer(selectedTls.options, serveDevelopmentRequest)
        : null;
    const server = await deployDevelopmentServer(fileServer, signal, {tlsServer, host, port});
    const listeners = [...new Set([fileServer.server, server])];
    const address=server.address();
    if(!address||is.string(address)){
        await closeDevelopmentListeners(fileServer, tlsServer);
        fail('Development server did not expose a TCP address.');
    }
    const visibleHost=address.address==='0.0.0.0'||address.address==='::'
        ?'localhost'
        :browserHostname(address.address);
    const endpoint=new URL(`${protocol}//${visibleHost}:${address.port}`);
    const origin=endpoint.origin;
    const httpAddress = fileServer.server.address();
    const httpOrigin = new URL(`http://${visibleHost}:${httpAddress.port}`).origin;
    const httpUrl = `${httpOrigin}${routeSet.startPath}`;
    const cleanUrl=`${origin}${routeSet.startPath}`;
    const url=cleanUrl;
    let closeInitiated=false;
    let localAIClosing=Promise.resolve();
    let lifecycleSettlementStarted=false;
    let operationalError=null;
    let resolveLifecycle;
    let rejectLifecycle;
    const lifecycle=new Promise((resolve,reject)=>{
        resolveLifecycle=resolve;
        rejectLifecycle=reject;
    });
    // A library consumer may only use the raw server. Keep a later lifecycle
    // rejection observable without allowing it to become unhandled.
    void lifecycle.catch(()=>{});

    const finishLifecycle=async()=>{
        if(lifecycleSettlementStarted){
            return;
        }
        lifecycleSettlementStarted=true;
        signal?.removeEventListener('abort',abort);
        for (const listener of listeners) listener.removeListener('error', serverFailed);
        try{
            const [localAIResult]=await Promise.allSettled([localAIClosing]);
            if(localAIResult.status==='rejected')operationalError??=localAIResult.reason;
            while(requestTasks.size>0){
                await Promise.allSettled([...requestTasks]);
            }
            if(routeSet.runtime?.mode==='sdk-source'){
                await events.send({
                    type:'runtime.source.mount.stopped',
                    appId:routeSet.appId,
                    reason:events.error||operationalError
                        ?'failed'
                        :signal?.aborted
                            ?'cancelled'
                            :'closed'
                });
            }
            await events.send({
                type:'server.stopped',
                host:address.address,
                port:address.port
            });
            await events.drain();
            if(operationalError){
                rejectLifecycle(operationalError);
            }else{
                resolveLifecycle();
            }
        }catch(error){
            rejectLifecycle(events.error??operationalError??error);
        }finally{
            releaseSignal();
        }
    };

    const close=error=>{
        if(error&&!operationalError){
            operationalError=error;
        }
        if(!closeInitiated){
            closeInitiated=true;
            localAIClosing=Promise.resolve().then(function closeCore(){return core?.close(error);});
            localAIClosing.catch(function observeLocalAICloseFailure(closeError){operationalError??=closeError;});
            try{
                closeDevelopmentListeners(fileServer, tlsServer).then(
                    function developmentServerClosed() {
                        void finishLifecycle();
                    },
                    function developmentServerCloseFailed(closeError) {
                        operationalError ??= closeError;
                        void finishLifecycle();
                    }
                );
            }catch(closeError){
                operationalError??=closeError;
                void finishLifecycle();
            }
        }
        return lifecycle;
    };
    const abort=()=>{void close().catch(()=>{});};
    const serverFailed=error=>{void close(error).catch(()=>{});};
    signal?.addEventListener('abort',abort,{once:true});
    for (const listener of listeners) {
        listener.on('error', serverFailed);
        listener.once('close', function ownedListenerClosed() {
            if (!closeInitiated) void close().catch(() => {});
        });
    }
    const result={
        server,
        protocol,
        mode,
        workspaceRoot:routeSet.workspaceRoot,
        appId:routeSet.appId,
        ...(routeSet.runtime?{
            runtimeMode:routeSet.runtime.mode,
            runtime:routeSet.runtime
        }:{}),
        host:address.address,
        port:address.port,
        httpPort: httpAddress.port,
        httpOrigin,
        httpUrl,
        origin,
        cleanUrl,
        url,
        networkUrls:[],
        close,
        closed:lifecycle,
        lifecycle
    };
    try{
        result.networkUrls=networkUrlsForAddress(address,routeSet.startPath,protocol);
        await events.send({
            type:'server.started',
            protocol,
            mode,
            host:result.host,
            port:result.port,
            httpPort: result.httpPort,
            httpOrigin,
            httpUrl,
            url,
            networkUrls:result.networkUrls,
            appId:result.appId,
            ...(routeSet.runtime?{
                runtimeMode:routeSet.runtime.mode,
                runtime:routeSet.runtime
            }:{})
        });
        throwIfAborted(signal);
    }catch(error){
        try{
            await close();
        }catch(lifecycleError){
            throw events.error??lifecycleError;
        }
        throw error;
    }
    return result;
}

export async function startDevServer(options={}){
    const inputSignal=options.signal;
    throwIfAborted(inputSignal);
    const controller=new AbortController();
    const forwardAbort=()=>controller.abort(inputSignal?.reason);
    inputSignal?.addEventListener('abort',forwardAbort,{once:true});
    if(inputSignal?.aborted){
        forwardAbort();
    }
    let released=false;
    const releaseSignal=()=>{
        if(released){
            return;
        }
        released=true;
        inputSignal?.removeEventListener('abort',forwardAbort);
    };
    const events=createEventQueue(options.onEvent,{
        onFailure:error=>controller.abort(error)
    });
    try{
        return await startOwnedDevServer(
            {...options,signal:controller.signal},
            events,
            releaseSignal
        );
    }catch(error){
        releaseSignal();
        try{
            await events.drain();
        }catch(callbackFailure){
            throw callbackFailure;
        }
        throw error;
    }
}

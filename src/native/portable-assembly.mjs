import {mkdir, mkdtemp, readFile, realpath, rm} from 'node:fs/promises';
import path from 'node:path';
import Is from 'strong-type';
import {createCoreClassicSource} from '../core-classic-source.mjs';
import {ArcaneError, ERROR_CODES, throwIfAborted} from '../errors.mjs';
import {SDK_ROOT, outputFile, writeOutput, copyRelease, copyCoreRuntime, coreEntrySource} from './portable-layout.mjs';

const is = new Is(false);
const MANIFEST = 'arcane-native.json';

async function emit(onEvent, event) {
    if (is.function(onEvent)) await onEvent(event);
}

function contains(root, candidate) {
    const relative = path.relative(root, candidate);
    return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`));
}

async function futureRealPath(location) {
    try { return await realpath(location); }
    catch (error) {
        if (error.code !== 'ENOENT') throw error;
        const parent = path.dirname(location);
        if (parent === location) throw error;
        return path.join(await futureRealPath(parent), path.basename(location));
    }
}

async function outputDirectory(request) {
    if (!is.string(request.outputRoot) || !request.outputRoot) {
        throw new ArcaneError(ERROR_CODES.usage, 'Portable assembly requires an outputRoot.');
    }
    const output = await futureRealPath(path.resolve(request.outputRoot));
    const protectedRoots = [SDK_ROOT, request.appReleaseRoot,
        ...(request.dependencies?.map(function dependencyRoot(item) { return item.releaseRoot; }) ?? []),
        ...(request.protectedRoots ?? [])];
    for (const location of protectedRoots) {
        if (!location) continue;
        const root = await futureRealPath(path.resolve(location));
        // SDK/release roots must never be replaced by generated output. A
        // caller may select its ordinary project-local dist descendant.
        if (contains(output, root) || (location !== SDK_ROOT && contains(root, output))) {
            throw new ArcaneError(ERROR_CODES.usage, `Portable output overlaps selected source: ${location}.`);
        }
    }
    await mkdir(output, {recursive: true});
    return output;
}

function releaseAppDirectory(release, appDescriptor) {
    const entry = release.manifest?.app?.entry ?? appDescriptor?.package?.entry;
    const start = release.manifest?.app?.start;
    if (!is.string(entry) || !entry || !is.string(start) || !start) return '';
    const startPath = decodeURIComponent(new URL(start, 'https://arcane.invalid/').pathname).replace(/^\//u, '');
    return startPath.endsWith(entry) ? startPath.substring(0, startPath.length - entry.length) : '';
}

function serviceSelection(services, release, appDirectory = '') {
    return services.map(function selectService(service) {
        if (!is.string(service?.module)) {
            throw new ArcaneError(ERROR_CODES.prerequisiteMissing, `The selected release does not contain service module ${String(service?.module)}.`);
        }
        const resolvedModule = release.files.includes(service.module)
            ? service.module
            : appDirectory && release.files.includes(`${appDirectory}${service.module}`)
                ? `${appDirectory}${service.module}`
                : null;
        if (resolvedModule === null) {
            throw new ArcaneError(ERROR_CODES.prerequisiteMissing, `The selected release does not contain service module ${String(service?.module)}.`);
        }
        return {...service, resolvedModule, options: service.options === undefined ? {} : service.options};
    });
}

function eventOwnerPath(release) {
    const paths = release.files.filter(function sdkEventModule(relative) {
        return relative === 'sdk/event-manager.mjs' || relative.endsWith('/sdk/event-manager.mjs')
            || /^node_modules\/(?:@[^/]+\/)?[^/]+\/browser-runtime\/event-manager\.mjs$/u.test(relative);
    });
    if (paths.length !== 1) {
        throw new ArcaneError(ERROR_CODES.prerequisiteMissing,
            'The portable app release must select one shared SDK event-manager module.',
            {details: {paths}});
    }
    // Native hosts mount the complete app directory at one local URL origin.
    // An origin-root URL keeps nested navigable documents on the same owner.
    return '/' + paths[0].split('/').map(encodeURIComponent).join('/');
}

/** Shared unfinished payload assembly; the final platform provider publishes it. */
export async function assemblePortable(request = {}, {services, packagedWeb = false, webKitDocumentLifecycle = false} = {}) {
    const {appDescriptor, release, signal, onEvent} = request;
    throwIfAborted(signal);
    const target = {...request.targetRequest};
    const localAI = appDescriptor.native?.localAI;
    const appDirectory = releaseAppDirectory(release, appDescriptor);
    const selectedServices = serviceSelection(services ?? appDescriptor.native?.services ?? [], release, appDirectory);
    const manifestServices = selectedServices.map(function publicService({resolvedModule: _resolved, ...service}) {
        return service;
    });
    const eventOwnerModuleURL = eventOwnerPath(release);
    const output = await outputDirectory(request);
    throwIfAborted(signal);
    // Unique assembly directories preserve earlier outputs and avoid
    // overwriting an app's files or a concurrent packaging operation.
    const root = await mkdtemp(path.join(output, 'arcane-portable-'));
    const files = [];
    try {
        await emit(onEvent, {type: 'native.payload.started', appId: appDescriptor.id, outputRoot: root});
        async function bundleSelectedRuntimes() {
            if (localAI === undefined) return {runtimes: [], files: []};
            const {bundleLocalAIRuntimes} = await import('../local-ai/install.mjs');
            return bundleLocalAIRuntimes({
                runtimes: localAI.runtimes,
                directory: path.join(output, 'local-ai-runtimes'),
                outputRoot: root,
                platform: target.platform === 'windows' ? 'win32' : target.platform === 'macos' ? 'darwin' : target.platform,
                architecture: target.architecture,
                signal,
                onEvent
            });
        }
        // These outputs have separate directories. Join both owners
        // before cleanup so neither can keep writing a removed assembly.
        const preparation = await Promise.allSettled([
            copyRelease({...request, releaseRoot: request.appReleaseRoot}, 'app', root, files, signal),
            bundleSelectedRuntimes()
        ]);
        const failures = preparation.filter(function failedPreparation(result) { return result.status === 'rejected'; });
        if (failures.length === 1) throw failures[0].reason;
        if (failures.length > 1) {
            throw new AggregateError(failures.map(function preparationError(result) { return result.reason; }),
                'Portable application and local runtime preparation failed.');
        }
        const bundled = preparation[1].value;
        files.push(...bundled.files);
        const dependencies = [];
        for (const [index, dependency] of (request.dependencies ?? []).entries()) {
            const directory = `dependencies/${index}`;
            await copyRelease(dependency, directory, root, files, signal);
            dependencies.push({appId: dependency.appId, root: directory, release: dependency.release});
        }
        const sdk = await copyCoreRuntime(root, files, signal);
        const selectedSdk = request.selectedSdk;
        let appSdk;
        if (selectedSdk && release.files.some(function selectedPackageFile(relative) {
            return relative.startsWith(`${selectedSdk.packageSource}/`);
        })) {
            const destination = `app/${selectedSdk.packageSource}`;
            let metadata;
            if (release.files.includes(`${selectedSdk.packageSource}/package.json`)) {
                metadata = JSON.parse(await readFile(outputFile(root, `${destination}/package.json`), 'utf8'));
            } else {
                metadata = await copyCoreRuntime(root, files, signal, {
                    sourceRoot: selectedSdk.packageRoot, sdkDestination: destination
                });
            }
            appSdk = {name: metadata.name, version: metadata.version, root: destination};
        }
        await writeOutput(root, 'package.json', '{"type":"module"}\n', files, signal);
        await writeOutput(root, 'runtime/arcane-core.mjs', coreEntrySource(appDescriptor, sdk.version, selectedServices,
            {localAI, runtimes: bundled.runtimes, packagedWeb, appDirectory}), files, signal);
        await writeOutput(root, 'runtime/arcane-api.js', await createCoreClassicSource({
            eventOwnerModuleURL, replayRuntimeState: true, webKitDocumentLifecycle
        }), files, signal);
        const manifest = {
            schemaVersion: 1,
            kind: 'arcane-portable-native',
            sdk: {name: sdk.name, version: sdk.version},
            ...(appSdk ? {appSdk} : {}),
            app: appDescriptor,
            target,
            webRoot: 'app',
            start: release.manifest?.app?.start ?? './index.html',
            ...(appDescriptor.native?.window === undefined ? {} : {window: {...appDescriptor.native.window}}),
            ...(appDescriptor.native?.launchContext === undefined ? {} : {launchContext: appDescriptor.native.launchContext}),
            core: {
                entry: 'runtime/arcane-core.mjs', transport: 'stdio', protocol: 'arcane/1', services: manifestServices,
                ...(localAI === undefined ? {} : {localAIRuntimes: bundled.runtimes})
            },
            client: {
                source: 'runtime/arcane-api.js', injection: 'document-created', eventOwnerModuleURL, replayRuntimeState: true,
                ...(webKitDocumentLifecycle ? {webKitDocumentLifecycle: true} : {})
            },
            dependencies,
            minimumCoreVersion: request.minimumCoreVersion ?? null,
            files: [...files, MANIFEST]
        };
        await writeOutput(root, MANIFEST, JSON.stringify(manifest, null, 2) + '\n', files, signal);
        throwIfAborted(signal);
        return {app: appDescriptor, target: {...target, rootDir: root}, manifest};
    } catch (error) {
        try { await rm(root, {recursive: true, force: true}); }
        catch (cleanupError) {
            throw new AggregateError([error, cleanupError], `Portable assembly failed; its incomplete output remains at ${root}.`);
        }
        throw error;
    }
}

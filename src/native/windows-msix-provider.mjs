import {mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile} from 'node:fs/promises';
import path from 'node:path';
import Is from 'strong-type';
import {ArcaneError, ERROR_CODES, throwIfAborted} from '../errors.mjs';
import {runProcess} from '../process.mjs';
import {SDK_ROOT, outputFile, writeOutput} from './portable-layout.mjs';
import {createWindowsNativeProvider} from './windows-provider.mjs';
import {publishNativeOutput} from './publish-output.mjs';
import {decodeLargestIcoImage, encodePng, readPng, scaleRgba} from './png.mjs';

const is = new Is(false);
const PROTOCOL = 'arcane-native-builder/1';
const MANIFEST = 'arcane-native.json';
const APPX_MANIFEST = 'AppxManifest.xml';
const DEFAULT_PLACEHOLDER_PUBLISHER = 'CN=00000000-0000-0000-0000-000000000000';
const STORE_TILE_SPECS = [
    {path: 'Assets/Square44x44Logo.png', width: 44, height: 44},
    {path: 'Assets/Square150x150Logo.png', width: 150, height: 150},
    {path: 'Assets/StoreLogo.png', width: 50, height: 50},
    {path: 'Assets/Wide310x150Logo.png', width: 310, height: 150}
];

function msixTarget(value) {
    if (value?.target !== 'windows-msix' || value.platform !== 'windows'
        || value.architecture !== 'x64' || value.format !== 'msix') {
        throw new ArcaneError(ERROR_CODES.targetUnavailable, 'The Windows MSIX provider assembles windows-msix Store packages.');
    }
    return {...value};
}

function windowsTargetRequest(target) {
    return {...target, target: 'windows-x64', format: 'exe'};
}

async function emit(onEvent, event) {
    if (is.function(onEvent)) await onEvent(event);
}

/** Escape XML 1.0 text and attribute values cleanly while rejecting control characters. */
export function escapeXml(value, label = 'XML value') {
    const text = String(value ?? '');
    if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/u.test(text)) {
        throw new ArcaneError(ERROR_CODES.usage, `${label} contains unsupported XML control characters.`);
    }
    return text
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&apos;');
}

/** Normalize a 3-part semver or 4-part Windows version strictly to major.minor.build.0. */
export function normalizeMsixVersion(value) {
    if (!is.string(value) || !value.trim()) {
        throw new ArcaneError(ERROR_CODES.usage, 'MSIX version must be a non-empty version string.');
    }
    const trimmed = value.trim();
    const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:\.(0|[1-9]\d*))?(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u.exec(trimmed);
    if (!match) {
        throw new ArcaneError(ERROR_CODES.usage, `Invalid MSIX version "${value}". Expected major.minor.build or major.minor.build.0.`);
    }
    const parts = [Number(match[1]), Number(match[2]), Number(match[3])];
    if (parts.some(part => !is.safeInteger(part) || part < 0 || part > 65535)) {
        throw new ArcaneError(ERROR_CODES.usage, `MSIX version components must be integers between 0 and 65535: "${value}".`);
    }
    return `${parts[0]}.${parts[1]}.${parts[2]}.0`;
}

function defaultIdentityName(appDescriptor) {
    const publisher = (appDescriptor?.publisher?.id && appDescriptor.publisher.id !== 'publisher-undeclared')
        ? appDescriptor.publisher.id
        : 'Arcane';
    const appId = appDescriptor?.id || 'app';
    const sanitize = text => String(text).replace(/[^A-Za-z0-9.-]+/gu, '-').replace(/^[.-]+|[.-]+$/gu, '');
    const left = sanitize(publisher) || 'Arcane';
    const right = sanitize(appId) || 'App';
    let combined = `${left}.${right}`.slice(0, 50).replace(/\.+$/u, '');
    if (combined.length < 3) combined = `Arcane.${right}`.slice(0, 50);
    return combined;
}

/** Resolve Microsoft Store packaging metadata with clear placeholder tracking. */
export function resolveWindowsStoreMetadata({appDescriptor, release, windowsStore} = {}) {
    const configured = {
        ...(release?.manifest?.windowsStore ?? {}),
        ...(release?.manifest?.app?.windowsStore ?? {}),
        ...(appDescriptor?.windowsStore ?? {}),
        ...(appDescriptor?.native?.windowsStore ?? {}),
        ...(windowsStore ?? {})
    };
    const identityName = configured.identityName?.trim() || defaultIdentityName(appDescriptor);
    if (!/^[A-Za-z0-9.-]{3,50}$/u.test(identityName)) {
        throw new ArcaneError(ERROR_CODES.usage, 'windowsStore.identityName must be 3-50 ASCII letters, digits, periods, or hyphens.');
    }
    const publisher = configured.publisher?.trim() || DEFAULT_PLACEHOLDER_PUBLISHER;
    if (!/^CN=.+$/u.test(publisher)) {
        throw new ArcaneError(ERROR_CODES.usage, 'windowsStore.publisher must be a valid Distinguished Name starting with CN=.');
    }
    const usingPlaceholderIdentity = !configured.identityName?.trim();
    const usingPlaceholderPublisher = !configured.publisher?.trim() || publisher === DEFAULT_PLACEHOLDER_PUBLISHER;
    const publisherDisplayName = configured.publisherDisplayName?.trim()
        || (appDescriptor?.publisher?.name && appDescriptor.publisher.name !== 'Publisher not declared'
            ? appDescriptor.publisher.name
            : 'Arcane Local Staging');
    const displayName = configured.displayName?.trim()
        || appDescriptor?.displayName?.trim()
        || appDescriptor?.id
        || 'Arcane App';
    const description = configured.description?.trim()
        || appDescriptor?.description?.trim()
        || `${displayName} Arcane application.`;
    const applicationId = configured.applicationId?.trim() || 'App';
    if (!/^[A-Za-z][A-Za-z0-9]{0,63}$/u.test(applicationId)) {
        throw new ArcaneError(ERROR_CODES.usage, 'windowsStore.applicationId must be 1-64 ASCII letters or digits starting with a letter.');
    }
    const version = normalizeMsixVersion(configured.version ?? appDescriptor?.version ?? '0.1.0');
    const placeholders = [
        ...(usingPlaceholderIdentity ? ['identityName'] : []),
        ...(usingPlaceholderPublisher ? ['publisher'] : [])
    ];
    const partnerCenterConfigured = placeholders.length === 0;
    const warnings = [];
    if (placeholders.length > 0) {
        warnings.push(
            `Using placeholder Microsoft Partner Center value(s) for ${placeholders.join(', ')}. `
            + 'Local unsigned .msix builds work for staging, but Partner Center submission requires configuring windowsStore.identityName and windowsStore.publisher.'
        );
    }
    return {
        identityName,
        publisher,
        publisherDisplayName,
        displayName,
        description,
        applicationId,
        version,
        partnerCenterConfigured,
        placeholders,
        warnings
    };
}

/** Generate a Store-compliant AppxManifest.xml for a Desktop Bridge WebView2 app. */
export function buildAppxManifestXml(storeMeta, executable) {
    if (!is.string(executable) || !executable.trim()) {
        throw new ArcaneError(ERROR_CODES.usage, 'MSIX AppxManifest requires a launcher executable filename.');
    }
    return [
        '<?xml version="1.0" encoding="utf-8"?>',
        '<Package',
        '  xmlns="http://schemas.microsoft.com/appx/manifest/foundation/windows10"',
        '  xmlns:uap="http://schemas.microsoft.com/appx/manifest/uap/windows10"',
        '  xmlns:rescap="http://schemas.microsoft.com/appx/manifest/foundation/windows10/restrictedcapabilities"',
        '  IgnorableNamespaces="uap rescap">',
        `  <Identity Name="${escapeXml(storeMeta.identityName, 'identityName')}" Publisher="${escapeXml(storeMeta.publisher, 'publisher')}" Version="${escapeXml(storeMeta.version, 'version')}" ProcessorArchitecture="x64" />`,
        '  <Properties>',
        `    <DisplayName>${escapeXml(storeMeta.displayName, 'displayName')}</DisplayName>`,
        `    <PublisherDisplayName>${escapeXml(storeMeta.publisherDisplayName, 'publisherDisplayName')}</PublisherDisplayName>`,
        '    <Logo>Assets\\StoreLogo.png</Logo>',
        '  </Properties>',
        '  <Dependencies>',
        '    <TargetDeviceFamily Name="Windows.Desktop" MinVersion="10.0.19041.0" MaxVersionTested="10.0.26100.0" />',
        '  </Dependencies>',
        '  <Resources>',
        '    <Resource Language="en-us" />',
        '  </Resources>',
        '  <Applications>',
        `    <Application Id="${escapeXml(storeMeta.applicationId, 'applicationId')}" Executable="${escapeXml(executable, 'executable')}" EntryPoint="Windows.FullTrustApplication">`,
        '      <uap:VisualElements',
        `        DisplayName="${escapeXml(storeMeta.displayName, 'displayName')}"`,
        `        Description="${escapeXml(storeMeta.description, 'description')}"`,
        '        BackgroundColor="transparent"',
        '        Square150x150Logo="Assets\\Square150x150Logo.png"',
        '        Square44x44Logo="Assets\\Square44x44Logo.png">',
        '        <uap:DefaultTile Wide310x150Logo="Assets\\Wide310x150Logo.png" />',
        '      </uap:VisualElements>',
        '    </Application>',
        '  </Applications>',
        '  <Capabilities>',
        '    <rescap:Capability Name="runFullTrust" />',
        '  </Capabilities>',
        '</Package>',
        ''
    ].join('\n');
}

function compareSdkVersionsDescending(left, right) {
    const a = left.split('.').map(segment => Number(segment));
    const b = right.split('.').map(segment => Number(segment));
    const length = Math.max(a.length, b.length);
    for (let index = 0; index < length; index++) {
        const av = Number.isFinite(a[index]) ? a[index] : 0;
        const bv = Number.isFinite(b[index]) ? b[index] : 0;
        if (av !== bv) return bv - av;
    }
    return right.localeCompare(left, 'en');
}

/** Locate makeappx.exe from ARCANE_MAKEAPPX_PATH or the Windows Kits 10 bin tree. */
export async function findMakeAppxPath({
    makeappxPathOverride,
    env = process.env,
    platform = process.platform
} = {}) {
    const explicit = makeappxPathOverride ?? env.ARCANE_MAKEAPPX_PATH;
    if (is.string(explicit) && explicit.trim()) {
        const resolved = path.resolve(explicit.trim());
        try {
            if ((await stat(resolved)).isFile()) {
                return {
                    path: resolved,
                    source: makeappxPathOverride ? 'option' : 'env',
                    exists: true
                };
            }
        } catch (error) {
            if (error?.code !== 'ENOENT') throw error;
        }
        return {
            path: resolved,
            source: makeappxPathOverride ? 'option' : 'env',
            exists: false
        };
    }
    if (platform !== 'win32') {
        return {path: null, source: 'unsupported-platform', exists: false};
    }
    const programFilesX86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const binRoot = path.join(programFilesX86, 'Windows Kits', '10', 'bin');
    try {
        const entries = await readdir(binRoot, {withFileTypes: true});
        const versions = entries
            .filter(entry => entry.isDirectory() && /^\d+(?:\.\d+)+$/u.test(entry.name))
            .map(entry => entry.name)
            .sort(compareSdkVersionsDescending);
        for (const version of versions) {
            const candidate = path.join(binRoot, version, 'x64', 'makeappx.exe');
            try {
                if ((await stat(candidate)).isFile()) {
                    return {path: candidate, source: 'windows-sdk', sdkVersion: version, exists: true};
                }
            } catch (error) {
                if (error?.code !== 'ENOENT') throw error;
            }
        }
        const unversioned = path.join(binRoot, 'x64', 'makeappx.exe');
        try {
            if ((await stat(unversioned)).isFile()) {
                return {path: unversioned, source: 'windows-sdk', exists: true};
            }
        } catch (error) {
            if (error?.code !== 'ENOENT') throw error;
        }
    } catch (error) {
        if (error?.code !== 'ENOENT') throw error;
    }
    return {path: null, source: 'not-found', exists: false};
}

/** Generate valid PNG Store tile buffers from PNG, ICO, or fallback template raster. */
export async function createStoreTileAssets({iconBuffer, iconExtension = '', fallbackIconBuffer} = {}) {
    const extension = String(iconExtension || '').toLowerCase();
    let raster = null;
    let usedFallback = false;
    let fallbackReason = null;
    if (iconBuffer && extension === '.png') {
        raster = await readPng(iconBuffer);
    } else if (iconBuffer && extension === '.ico') {
        raster = await decodeLargestIcoImage(iconBuffer);
    } else {
        usedFallback = true;
        fallbackReason = iconBuffer
            ? `Icon format ${extension || '[unknown]'} uses the SDK fallback raster for Store PNG tile generation.`
            : 'No application icon was provided; using the SDK fallback raster for Store PNG tile generation.';
        const defaultBuffer = fallbackIconBuffer ?? await readFile(
            path.join(SDK_ROOT, 'src', 'templates', 'assets', 'app-icon.png')
        );
        raster = await readPng(defaultBuffer);
    }
    const assets = new Map();
    for (const spec of STORE_TILE_SPECS) {
        const scaled = scaleRgba(raster, spec.width, spec.height);
        assets.set(spec.path, encodePng(spec.width, spec.height, scaled));
    }
    return {assets, usedFallback, fallbackReason};
}

async function resolveAppIconBuffer(request, packageRoot) {
    const icon = request.appDescriptor?.native?.icon;
    if (!icon) return {iconBuffer: null, iconExtension: ''};
    const entry = request.release?.manifest?.app?.entry ?? request.appDescriptor?.package?.entry;
    const start = request.release?.manifest?.app?.start;
    const startPath = start
        ? decodeURIComponent(new URL(start, 'https://arcane.invalid/').pathname).replace(/^\//u, '')
        : '';
    const appDirectory = entry && startPath.endsWith(entry)
        ? startPath.substring(0, startPath.length - entry.length)
        : '';
    const selected = `app/${appDirectory}${icon}`;
    try {
        const iconBuffer = await readFile(outputFile(packageRoot, selected), {signal: request.signal});
        return {iconBuffer, iconExtension: path.posix.extname(icon)};
    } catch (error) {
        if (error?.code === 'ENOENT') return {iconBuffer: null, iconExtension: ''};
        throw error;
    }
}

async function resolveCachedHostDirectory(outputRoot, sdkVersion) {
    const candidate = path.join(outputRoot, '.arcane-native-hosts', sdkVersion, 'windows-x64');
    try {
        if ((await stat(path.join(candidate, 'Arcane.exe'))).isFile()) {
            return candidate;
        }
    } catch (error) {
        if (error?.code !== 'ENOENT') throw error;
    }
    return undefined;
}

async function promoteHostCache(stagingRoot, outputRoot, sdkVersion) {
    const stagedCache = path.join(stagingRoot, '.arcane-native-hosts', sdkVersion, 'windows-x64');
    const sharedParent = path.join(outputRoot, '.arcane-native-hosts', sdkVersion);
    const sharedCache = path.join(sharedParent, 'windows-x64');
    try {
        if (!(await stat(stagedCache)).isDirectory()) return;
    } catch (error) {
        if (error?.code === 'ENOENT') return;
        throw error;
    }
    await mkdir(sharedParent, {recursive: true});
    try {
        await rename(stagedCache, sharedCache);
    } catch (error) {
        if (!['EEXIST', 'ENOTEMPTY', 'EPERM'].includes(error?.code)) throw error;
    }
}

/** Compose a Microsoft Store-ready MSIX package from the Windows x64 host and app release. */
export function createWindowsMsixNativeProvider({
    services,
    hostDirectory,
    makeappxPath,
    runProcess: runMakeAppx = runProcess
} = {}) {
    if (!is.function(runMakeAppx)) {
        throw new TypeError('runProcess must be a function.');
    }
    const baseWindowsProvider = createWindowsNativeProvider(
        services === undefined && hostDirectory === undefined
            ? {}
            : {
                ...(services === undefined ? {} : {services}),
                ...(hostDirectory === undefined ? {} : {hostDirectory})
            }
    );
    return {
        protocol: PROTOCOL,
        async describe() {
            return {
                protocol: PROTOCOL,
                id: 'arcane-sdk-windows-msix',
                targets: ['windows-msix'],
                executable: false,
                serviceConfiguration: 'explicit release module factories'
            };
        },
        async doctor({targetRequest, appDescriptor, windowsStore, signal, onEvent} = {}) {
            throwIfAborted(signal);
            const target = msixTarget(targetRequest);
            const core = await baseWindowsProvider.doctor({
                targetRequest: windowsTargetRequest(target),
                signal
            });
            const makeappx = await findMakeAppxPath({makeappxPathOverride: makeappxPath});
            const store = resolveWindowsStoreMetadata({appDescriptor, windowsStore});
            const missing = [...core.missing];
            if (process.platform !== 'win32' && !makeappx.exists) {
                missing.push('windows-host-os (makeappx.exe requires Windows)');
            } else if (!makeappx.exists) {
                missing.push('makeappx.exe (Windows 10/11 SDK)');
            }
            const result = {
                target: 'windows-msix',
                executable: false,
                msix: true,
                ready: core.ready && makeappx.exists,
                platform: process.platform,
                sdkRoot: core.sdkRoot,
                missing,
                makeappxPath: makeappx.exists ? makeappx.path : null,
                makeappxSource: makeappx.source,
                ...(makeappx.sdkVersion ? {windowsSdkVersion: makeappx.sdkVersion} : {}),
                hostDirectory: core.hostDirectory,
                hostSource: core.hostSource,
                downloadRequired: core.downloadRequired,
                store,
                warnings: store.warnings,
                runtimePrerequisite: 'Windows 10 (10.0.19041.0) or Windows 11 with Microsoft Edge WebView2 Runtime',
                buildPrerequisite: 'Windows 10/11 SDK makeappx.exe'
            };
            await emit(onEvent, {type: 'native.doctor.completed', ...result});
            throwIfAborted(signal);
            return result;
        },
        async prepare({targetRequest, signal, onEvent} = {}) {
            throwIfAborted(signal);
            const target = msixTarget(targetRequest);
            const selection = await baseWindowsProvider.prepare({
                targetRequest: windowsTargetRequest(target),
                signal
            });
            const makeappx = await findMakeAppxPath({makeappxPathOverride: makeappxPath});
            const result = {
                ...selection,
                target,
                executable: false,
                msix: true,
                makeappxPath: makeappx.exists ? makeappx.path : null
            };
            await emit(onEvent, {type: 'native.prepared', target: 'windows-msix', sdkVersion: selection.sdkVersion});
            throwIfAborted(signal);
            return result;
        },
        async build(request = {}) {
            const {signal, onEvent} = request;
            throwIfAborted(signal);
            const target = msixTarget(request.targetRequest);
            const makeappx = await findMakeAppxPath({makeappxPathOverride: makeappxPath});
            if (!makeappx.exists) {
                throw new ArcaneError(
                    ERROR_CODES.prerequisiteMissing,
                    process.platform === 'win32'
                        ? 'Microsoft Store MSIX packaging requires Windows SDK makeappx.exe (set ARCANE_MAKEAPPX_PATH or install Windows 10/11 SDK).'
                        : 'Microsoft Store MSIX packaging requires Windows and makeappx.exe (or ARCANE_MAKEAPPX_PATH).',
                    {details: {makeappx}}
                );
            }
            const store = resolveWindowsStoreMetadata({
                appDescriptor: request.appDescriptor,
                release: request.release,
                windowsStore: request.windowsStore
            });
            const outputRoot = path.resolve(request.outputRoot);
            await mkdir(outputRoot, {recursive: true});
            const sdkMeta = JSON.parse(await readFile(path.join(SDK_ROOT, 'package.json'), 'utf8'));
            const effectiveHost = hostDirectory
                ?? request.toolchain?.hostDirectory
                ?? await resolveCachedHostDirectory(outputRoot, sdkMeta.version);
            const windowsBuilder = effectiveHost !== undefined && effectiveHost !== hostDirectory
                ? createWindowsNativeProvider({
                    ...(services === undefined ? {} : {services}),
                    hostDirectory: effectiveHost
                })
                : baseWindowsProvider;
            const stagingRoot = await mkdtemp(path.join(outputRoot, 'arcane-msix-'));
            try {
                const windowsArtifact = await windowsBuilder.build({
                    ...request,
                    outputRoot: stagingRoot,
                    targetRequest: windowsTargetRequest(target),
                    async onEvent(event) {
                        if (event.type === 'native.payload.completed') return;
                        await emit(onEvent, {...event, target: 'windows-msix'});
                    }
                });
                throwIfAborted(signal);
                await promoteHostCache(stagingRoot, outputRoot, windowsArtifact.manifest.sdk.version);
                const packageDir = path.join(stagingRoot, 'package');
                await rename(windowsArtifact.target.rootDir, packageDir);
                const files = [...windowsArtifact.manifest.files];
                const {iconBuffer, iconExtension} = await resolveAppIconBuffer(request, packageDir);
                const tileAssets = await createStoreTileAssets({iconBuffer, iconExtension});
                if (tileAssets.usedFallback) {
                    await emit(onEvent, {
                        type: 'native.icon.fallback',
                        target: 'windows-msix',
                        appId: request.appDescriptor.id,
                        message: tileAssets.fallbackReason
                    });
                }
                for (const [relative, content] of tileAssets.assets) {
                    await writeOutput(packageDir, relative, content, files, signal);
                }
                const appxXml = buildAppxManifestXml(store, windowsArtifact.manifest.host.executable);
                await writeOutput(packageDir, APPX_MANIFEST, appxXml, files, signal);
                const msixFilename = `${request.appDescriptor.id}-${store.version}-windows-x64.msix`;
                const manifest = {
                    ...windowsArtifact.manifest,
                    kind: 'arcane-windows-msix-native',
                    target,
                    msix: {
                        file: msixFilename,
                        manifest: APPX_MANIFEST,
                        assets: [...tileAssets.assets.keys()],
                        store
                    },
                    files
                };
                await writeFile(path.join(packageDir, MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`, {signal});
                throwIfAborted(signal);
                const stagedMsix = path.join(stagingRoot, msixFilename);
                await runMakeAppx(makeappx.path, ['pack', '/o', '/h', 'SHA256', '/d', packageDir, '/p', stagedMsix], {
                    cwd: stagingRoot,
                    signal,
                    onEvent
                });
                throwIfAborted(signal);
                const publishedRoot = await publishNativeOutput({
                    sourceRoot: packageDir,
                    outputRoot,
                    appId: request.appDescriptor.id,
                    signal
                });
                const finalMsixPath = path.join(outputRoot, msixFilename);
                await rename(stagedMsix, finalMsixPath);
                await emit(onEvent, {
                    type: 'native.payload.completed',
                    target: 'windows-msix',
                    appId: request.appDescriptor.id,
                    outputRoot: publishedRoot,
                    msixPath: finalMsixPath
                });
                await rm(stagingRoot, {recursive: true, force: true});
                return {
                    ...windowsArtifact,
                    target: {...target, rootDir: publishedRoot, msixPath: finalMsixPath},
                    msixPath: finalMsixPath,
                    store,
                    manifest
                };
            } catch (error) {
                try {
                    await rm(stagingRoot, {recursive: true, force: true});
                } catch (cleanupError) {
                    throw new AggregateError([error, cleanupError], `Windows MSIX preparation failed; incomplete output remains at ${stagingRoot}.`);
                }
                throw error;
            }
        },
        async verify({artifact, targetRequest, signal, onEvent} = {}) {
            throwIfAborted(signal);
            const target = msixTarget(targetRequest);
            const root = artifact?.target?.rootDir;
            if (!is.string(root) || !root) {
                throw new ArcaneError(ERROR_CODES.usage, 'Select a Windows MSIX artifact root.');
            }
            const manifest = JSON.parse(await readFile(path.join(root, MANIFEST), 'utf8'));
            if (manifest.kind !== 'arcane-windows-msix-native') {
                throw new ArcaneError(ERROR_CODES.operationFailed, `Unexpected native manifest kind for windows-msix: ${String(manifest.kind)}.`);
            }
            for (const relative of manifest.files) {
                throwIfAborted(signal);
                const info = await stat(outputFile(root, relative));
                if (!info.isFile()) {
                    throw new ArcaneError(ERROR_CODES.operationFailed, `Windows MSIX staged file is unavailable: ${relative}.`);
                }
            }
            const msixPath = artifact?.msixPath ?? artifact?.target?.msixPath ?? path.join(path.dirname(root), manifest.msix?.file ?? '');
            const msixInfo = await stat(msixPath);
            if (!msixInfo.isFile() || msixInfo.size === 0) {
                throw new ArcaneError(ERROR_CODES.operationFailed, `Windows MSIX package file is missing or empty: ${msixPath}.`);
            }
            const header = (await readFile(msixPath)).subarray(0, 4);
            if (!header.equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))) {
                throw new ArcaneError(ERROR_CODES.operationFailed, `Windows MSIX package does not start with a valid ZIP/OPC header: ${msixPath}.`);
            }
            const verified = {
                target: 'windows-msix',
                outputRoot: root,
                msixPath,
                manifest,
                executable: false,
                msix: true
            };
            await emit(onEvent, {type: 'native.verified', target: 'windows-msix', outputRoot: root, msixPath});
            throwIfAborted(signal);
            return verified;
        },
        async run() {
            throw new ArcaneError(
                ERROR_CODES.nativeRunUnsupported,
                'Windows MSIX packages are Store-installable packages and cannot be launched directly via arcane run. Use windows-x64 to run the executable locally.'
            );
        }
    };
}

export const arcaneNativeBuilderProvider = createWindowsMsixNativeProvider();
export default arcaneNativeBuilderProvider;

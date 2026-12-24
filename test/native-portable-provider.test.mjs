import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import test from '../src/testing.mjs';
import defaultProvider, {arcaneNativeBuilderProvider, createPortableNativeProvider} from '../src/native/portable-provider.mjs';
import {coreEntrySource} from '../src/native/portable-layout.mjs';
import {createCoreFrameDecoder, encodeCoreFrame} from '../src/core/stdio.mjs';
import {CORE_PROTOCOL} from '../browser-runtime/core/contracts.mjs';
import {runProcess} from '../src/process.mjs';
import {ERROR_CODES} from '../src/errors.mjs';

const sdkRoot = fileURLToPath(new URL('../', import.meta.url));
const fixtureDirectory = path.join(sdkRoot, '.arcane', 'portable-provider-fixtures');
const eventModule = 'arcane runtime/sdk/event-manager.mjs';
const application = {id: 'moon-cheese-post', name: 'Moon Cheese Post', version: '1.2.3', display: {language: '日本語'}};
const target = {target: 'portable', platform: 'linux', architecture: 'x64', format: 'portable', signing: 'unsigned-local-test', signingProfileId: null};

async function createFixture(t) {
    await mkdir(fixtureDirectory, {recursive: true});
    const root = await mkdtemp(path.join(fixtureDirectory, 'case-'));
    t.after(async function removeOwnedFixture() {
        const relative = path.relative(fixtureDirectory, root);
        assert.ok(relative && !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`));
        await rm(root, {recursive: true, force: true});
    });
    const releaseRoot = path.join(root, 'selected-app');
    const outputRoot = path.join(root, 'native-output');
    const contents = new Map([
        ['index.html', Buffer.from('<!doctype html>\r\n<main>  Café e\u0301 🦑\nA cheese shipment for the Moon.  </main>\r\n')],
        ['pages/arrival.html', Buffer.from('<base href="../"><p>日本語\r\nKeep this nested page unchanged.</p>')],
        ['assets/dispatch.bin', Buffer.from([0, 255, 128, 10, 13, 0, 64, 7])],
        [eventModule, Buffer.from('export const events = {label: "synthetic app event owner"};\n')],
        ['services/dispatch.mjs', Buffer.from([
            "throw new Error('App services must not execute during portable assembly.');",
            'export default function createDispatch(options) {',
            "    return {name: 'dispatch', methods: {'dispatch.read': function read() { return options; }}};",
            '}',
            ''
        ].join('\n'))]
    ]);
    for (const [relative, content] of contents) {
        const destination = path.join(releaseRoot, relative);
        await mkdir(path.dirname(destination), {recursive: true});
        await writeFile(destination, content);
    }
    const release = {
        appId: application.id,
        files: [...contents.keys()],
        manifest: {app: {start: './pages/arrival.html'}, presentation: {title: 'The Moon deserves cheese. 🧀'}}
    };
    return {
        root, releaseRoot, outputRoot, contents, release,
        request: {
            toolchain: {label: 'selected SDK source'},
            appDescriptor: application,
            appReleaseRoot: releaseRoot,
            release,
            dependencies: [],
            minimumCoreVersion: '0.1.0',
            protectedRoots: [],
            outputRoot,
            targetRequest: {...target}
        }
    };
}

async function assertReleasePreserved(root, contents) {
    for (const [relative, content] of contents) {
        assert.deepEqual(await readFile(path.join(root, relative)), content, relative);
    }
}

test('portable provider is package-owned and describes a payload rather than an executable host', async function packageOwnedProvider(t) {
    const fixture = await createFixture(t);
    const foreignRoot = path.join(fixture.root, 'unrelated-toolchain');
    await mkdir(foreignRoot);
    await writeFile(path.join(foreignRoot, 'package.json'), '{"name":"not-the-sdk","version":"99.0.0"}\n');
    const metadata = JSON.parse(await readFile(path.join(sdkRoot, 'package.json'), 'utf8'));
    const provider = createPortableNativeProvider();
    const events = [];
    const selection = {
        targetRequest: {...target},
        toolchainRoot: foreignRoot,
        onEvent: function observe(event) { events.push(event); }
    };

    assert.equal(defaultProvider, arcaneNativeBuilderProvider);
    assert.equal(provider.protocol, 'arcane-native-builder/1');
    assert.deepEqual(await provider.describe(), {
        protocol: 'arcane-native-builder/1',
        id: 'arcane-sdk-portable',
        targets: ['portable'],
        executable: false,
        serviceConfiguration: 'explicit release module factories'
    });
    const readiness = await provider.doctor(selection);
    assert.equal(readiness.ready, true);
    assert.equal(readiness.executable, false);
    assert.deepEqual(readiness.missing, []);
    assert.equal(await realpath(readiness.sdkRoot), await realpath(sdkRoot));
    const preparation = await provider.prepare(selection);
    assert.equal(await realpath(preparation.sdkRoot), await realpath(sdkRoot));
    assert.equal(preparation.sdkVersion, metadata.version);
    assert.deepEqual(preparation.target, target);
    assert.equal(preparation.executable, false);
    assert.deepEqual(events.map(function eventType(event) { return event.type; }), ['native.doctor.completed', 'native.prepared']);
    await assert.rejects(provider.doctor({targetRequest: {target: 'windows-x64'}}), {code: ERROR_CODES.targetUnavailable});
    await assert.rejects(provider.run({artifact: {target: {rootDir: fixture.outputRoot}}}), {code: ERROR_CODES.nativeRunUnsupported});
});

test('portable assembly carries complete optional native launch defaults', async function nativeLaunchManifest(t) {
    const fixture = await createFixture(t);
    const launchContext = {sharedHost: {}, content: '  Café é 🦑\r\n最後の行  ', options: {values: [null, false, 0]}};
    const appDescriptor = {...application, native: {launchContext}};
    const artifact = await createPortableNativeProvider().build({...fixture.request, appDescriptor});
    const saved = JSON.parse(await readFile(path.join(artifact.target.rootDir, 'arcane-native.json'), 'utf8'));
    assert.deepEqual(saved.launchContext, launchContext);
    assert.deepEqual(saved.app.native.launchContext, launchContext);
    const entry = await readFile(path.join(artifact.target.rootDir, 'runtime/arcane-core.mjs'), 'utf8');
    assert.ok(entry.includes(`...await readCoreLaunchContext({appId: ${JSON.stringify(application.id)}, defaults: JSON.parse(${JSON.stringify(JSON.stringify(launchContext))})})`));
    assert.ok(entry.includes('if (context.sharedHost !== undefined) await mkdir(context.stateRoot, {recursive: true});'));
    assert.ok(entry.includes('if (context.sharedHost === undefined) {'));
    const ordinary = coreEntrySource(application, '1.2.3', []);
    assert.ok(ordinary.includes('...await readCoreLaunchContext()'));
    assert.equal(ordinary.includes('await mkdir(context.stateRoot'), false);
});

test('portable assembly carries the optional native window configuration unchanged', async function nativeWindowManifest(t) {
    const fixture = await createFixture(t);
    const window = {width: 1280, height: 800, resizable: true, state: 'maximized'};
    const appDescriptor = {...application, native: {window}};
    const artifact = await createPortableNativeProvider().build({...fixture.request, appDescriptor});
    assert.deepEqual(artifact.manifest.window, window);
    assert.deepEqual(artifact.manifest.app.native.window, window);
    const saved = JSON.parse(await readFile(path.join(artifact.target.rootDir, 'arcane-native.json'), 'utf8'));
    assert.deepEqual(saved.window, window);
    assert.deepEqual(appDescriptor.native.window, {width: 1280, height: 800, resizable: true, state: 'maximized'});
});

test('native Core listener opt-in attaches to the existing stdio runtime and joins closure', function nativeCoreListenerEntry() {
    const launchContext = {coreListener: {endpoint: 'selected-local-endpoint'}, content: '  Keep launch context complete.\r\n🦑  '};
    const entry = coreEntrySource({...application, native: {launchContext}}, '1.2.3', []);
    assert.ok(entry.includes('host = startCoreHost({application, version, services});'));
    assert.ok(entry.includes('if (context.coreListener !== undefined) {'));
    assert.ok(entry.includes('listener = await startCoreListener({runtime: host.runtime, endpoint: context.coreListener?.endpoint});'));
    assert.ok(entry.includes('await listener?.close();'));
    assert.ok(entry.includes('await host.close();'));
    assert.ok(entry.indexOf("process.on('SIGINT', closeCore);") < entry.indexOf('listener = await startCoreListener'));
    assert.ok(entry.indexOf("process.on('SIGTERM', closeCore);") < entry.indexOf('listener = await startCoreListener'));
    assert.ok(entry.includes('if (context.coreListener !== undefined && context.sharedHost !== undefined) {'));
    assert.ok(entry.includes(JSON.stringify(JSON.stringify(launchContext))));
    assert.ok(entry.indexOf('listener = await startCoreListener') < entry.indexOf("} else if (process.argv.includes('--arcane-core-headless'))"));
});

test(
    'native listener observation reuses selected service objects without changing ordinary or headless composition',
    function nativeModelObservationEntry() {
        const selectedServices = [{module: 'services/decisions.mjs', options: {name: 'moon-cheese-oracle'}}];
        const entry = coreEntrySource(
            {...application, native: {launchContext: {coreListener: {endpoint: 'selected-observer'}}}},
            '1.2.3',
            selectedServices,
            {localAI: {runtimes: ['onnx', 'stable-diffusion.cpp']}}
        );
        const created = entry.indexOf('host = startCoreHost({application, version, services});');
        const optedIn = entry.indexOf('if (context.coreListener !== undefined) {');
        const observation = entry.indexOf('const observation = createModelObservationService(');
        const registered = entry.indexOf('host.runtime.registerService(observation);');
        const listening = entry.indexOf('listener = await startCoreListener(');
        const headless = entry.indexOf("} else if (process.argv.includes('--arcane-core-headless'))");
        assert.ok(entry.includes("import {createModelObservationService} from 'arcane-os/core/model-observation';"));
        assert.ok(created < optedIn && optedIn < observation && observation < registered && registered < listening && listening < headless);
        assert.ok(entry.includes('runtime: host.runtime,'));
        for (const [role, method] of [['localAI', 'localai.status'], ['image', 'image.status'], ['decisions', 'decisions.status']]) {
            assert.ok(entry.includes(`${role}: services.find(`));
            assert.ok(entry.includes(`Object.hasOwn(service.methods ?? {}, '${method}')`));
        }
        assert.ok(entry.includes(JSON.stringify(JSON.stringify(selectedServices[0].options))));
        assert.equal(entry.includes("service.name === 'decisions'"), false);
        assert.equal(entry.includes('await host.runtime.getService'), false);
        assert.equal(entry.includes('await observation'), false);
        assert.ok(entry.includes('await host.close();'));
        assert.ok(entry.includes('configure(runtime) { return createServices(function register(service) { runtime.registerService(service); }); }'));
        const unselected = coreEntrySource(application, '1.2.3', []);
        assert.ok(unselected.includes('if (context.coreListener !== undefined) {'));
        assert.ok(unselected.includes('                    ) ?? null'));
        assert.equal(unselected.includes('register(createLocalAIService('), false);
        assert.equal(unselected.includes('register(createLocalImageService('), false);
    }
);

test('generated app-entry selection precedes ordinary Core setup and keeps parallel service composition', function appEntrySource() {
    const entry = coreEntrySource({...application, native: {launchContext: {sharedHost: {}}}}, '1.2.3',
        [{module: 'services/dispatch.mjs', options: {complete: '  Moon dispatch 🧀\r\n  '}}], {packagedWeb: true});
    const flag = entry.indexOf("const appEntryFlag = process.argv.indexOf('--arcane-app-entry', 2);");
    const selectedImport = entry.indexOf('await import(pathToFileURL(path.resolve(appRoot, appEntry)).href);');
    const ordinary = entry.indexOf('} else {', selectedImport);
    const context = entry.indexOf('    const context = {');
    assert.ok(flag !== -1 && flag < selectedImport && selectedImport < ordinary && ordinary < context);
    assert.ok(entry.includes("const appRoot = fileURLToPath(new URL('../app/', import.meta.url));"));
    assert.ok(entry.includes("throw new TypeError('--arcane-app-entry requires an app-relative module path.');"));
    assert.ok(entry.indexOf('await readCoreLaunchContext') > ordinary);
    assert.ok(entry.indexOf('await mkdir(context.stateRoot') > ordinary);
    assert.ok(entry.indexOf('async function createServices(register) {') > ordinary);
    assert.ok(entry.indexOf('await Promise.all([') > ordinary);
    assert.ok(entry.indexOf('import("../app/services/dispatch.mjs")') > ordinary);
    assert.ok(entry.indexOf('host = startCoreHost(') > ordinary);
    assert.ok(entry.indexOf('host = await runSharedCoreHost(') > ordinary);
    assert.ok(entry.indexOf('host = await startSharedCoreBridge(') > ordinary);
    assert.ok(entry.indexOf("process.on('SIGINT', closeCore)") > ordinary);
    assert.ok(entry.includes("...(isSea() ? [] : [fileURLToPath(import.meta.url)]), ...process.argv.slice(2)"));
    assert.equal(/process\.argv\s*=|process\.argv\.(?:shift|splice)\(/u.test(entry), false);
});

test('generated app entry imports a literal native path from the artifact and retains complete argv', async function appEntryArguments(t) {
    const fixture = await createFixture(t);
    const runtime = path.join(fixture.root, 'runtime');
    const native = path.join(fixture.root, 'app', 'native');
    const unrelated = path.join(fixture.root, 'caller working directory');
    await Promise.all([mkdir(runtime), mkdir(native, {recursive: true}), mkdir(unrelated)]);
    const entry = path.join(runtime, 'arcane-core.mjs');
    const selected = path.join('native', 'moon # % 🧀.mjs');
    await writeFile(entry, coreEntrySource(application, '1.2.3', [{module: 'must-not-load.mjs'}]));
    await writeFile(path.join(fixture.root, 'app', selected), [
        "import {MCP_PROTOCOL_VERSION} from 'arcane-os/mcp/stdio';",
        'process.stdout.write(JSON.stringify({argv: process.argv, main: import.meta.main, protocol: MCP_PROTOCOL_VERSION}));',
        ''
    ].join('\n'));
    const args = [entry, '--arcane-app-entry', selected, '--arcane-launch-config', 'absent launch context.json',
        '--app-choice', '  Entire app argument 🧀\nLast line.  '];
    const result = await runProcess(process.execPath, args, {cwd: unrelated});
    const observed = JSON.parse(result.stdout);
    assert.deepEqual(observed.argv.slice(1), args);
    assert.equal(observed.main, false);
    assert.equal(observed.protocol, '2025-11-25');
    for (const selection of [[], ['']]) {
        await assert.rejects(runProcess(process.execPath, [entry, '--arcane-app-entry', ...selection], {cwd: unrelated}),
            function missingSelection(error) {
                assert.match(error.details.stderr, /--arcane-app-entry requires an app-relative module path\./u);
                assert.equal(error.details.stdout, '');
                return true;
            });
    }
    await assert.rejects(runProcess(process.execPath, [entry, '--arcane-app-entry', 'native/absent-entry.mjs'], {cwd: unrelated}),
        function actualImportFailure(error) {
            assert.match(error.details.stderr, /ERR_MODULE_NOT_FOUND/u);
            assert.ok(error.details.stderr.includes('absent-entry.mjs'));
            assert.equal(error.details.stdout, '');
            return true;
        });
});

test('portable assembly preserves complete app and dependency files and authors service composition without executing it', async function completePayload(t) {
    const fixture = await createFixture(t);
    const dependencyRoot = path.join(fixture.root, 'selected-dependency');
    const dependencyContents = new Map([
        ['index.html', Buffer.from('<p>  Dependency café 🦑\r\nComplete final line.  </p>')],
        ['data/catalog.bin', Buffer.from([255, 0, 1, 13, 10, 200])]
    ]);
    for (const [relative, content] of dependencyContents) {
        const destination = path.join(dependencyRoot, relative);
        await mkdir(path.dirname(destination), {recursive: true});
        await writeFile(destination, content);
    }
    const dependencyRelease = {appId: 'lunar-depot', files: [...dependencyContents.keys()], manifest: {app: {start: './index.html'}}};
    const dependency = {appId: 'lunar-depot', releaseRoot: dependencyRoot, release: dependencyRelease};
    const options = {destination: '月 🧀', instructions: '  Leave every line.\r\nFinal instruction.  ', flags: {quiet: false}};
    const provider = createPortableNativeProvider({services: [{module: 'services/dispatch.mjs', options}]});
    const reads = [];
    const events = [];
    const artifact = await provider.build({
        ...fixture.request,
        toolchainRoot: path.join(fixture.root, 'unavailable-foreign-toolchain'),
        dependencies: [dependency],
        async readReleaseFile(relative, {signal}) {
            assert.equal(signal, undefined);
            reads.push(relative);
            return fixture.contents.get(relative);
        },
        onEvent: function observe(event) { events.push(event); }
    });
    const output = artifact.target.rootDir;
    assert.equal(output, path.join(await realpath(fixture.outputRoot), application.id));
    assert.deepEqual(reads, fixture.release.files);
    await assertReleasePreserved(path.join(output, 'app'), fixture.contents);
    await assertReleasePreserved(fixture.releaseRoot, fixture.contents);
    await assertReleasePreserved(path.join(output, 'dependencies', '0'), dependencyContents);
    assert.deepEqual(artifact.app, application);
    assert.deepEqual(artifact.target, {...target, rootDir: output});
    const manifest = JSON.parse(await readFile(path.join(output, 'arcane-native.json'), 'utf8'));
    assert.deepEqual(manifest, artifact.manifest);
    assert.deepEqual(Object.keys(manifest), ['schemaVersion', 'kind', 'sdk', 'app', 'target', 'webRoot', 'start', 'core', 'client', 'dependencies', 'minimumCoreVersion', 'files']);
    assert.equal(manifest.kind, 'arcane-portable-native');
    assert.equal(manifest.webRoot, 'app');
    assert.equal(manifest.start, './pages/arrival.html');
    assert.deepEqual(manifest.core, {
        entry: 'runtime/arcane-core.mjs', transport: 'stdio', protocol: 'arcane/1',
        services: [{module: 'services/dispatch.mjs', options}]
    });
    assert.deepEqual(manifest.client, {
        source: 'runtime/arcane-api.js', injection: 'document-created',
        eventOwnerModuleURL: '/arcane%20runtime/sdk/event-manager.mjs', replayRuntimeState: true
    });
    assert.deepEqual(manifest.dependencies, [{appId: 'lunar-depot', root: 'dependencies/0', release: dependencyRelease}]);
    assert.equal(manifest.minimumCoreVersion, '0.1.0');
    assert.equal(manifest.files.includes('arcane-native.json'), true);
    const metadata = JSON.parse(await readFile(path.join(sdkRoot, 'package.json'), 'utf8'));
    assert.deepEqual(manifest.sdk, {name: metadata.name, version: metadata.version});
    const packagedSdk = path.join(output, 'node_modules/arcane-os');
    for (const relative of [
        'package.json', 'LICENSE', 'COMMERCIAL-LICENSE.md', 'NOTICE',
        'README.md', 'CHANGELOG.md', 'bin/arcane.mjs', 'src/core/runtime.mjs',
        'src/core/host.mjs', 'browser-runtime/core/client.mjs',
        'src/core/services/execution-devices.mjs', 'src/local-ai/execution-devices.mjs',
        'src/local-ai/execution-devices-windows.ps1',
        'runtime/arcane/modules/DBOPFS.js', 'schemas/arcane-app.schema.json'
    ]) {
        assert.deepEqual(await readFile(path.join(packagedSdk, relative)), await readFile(path.join(sdkRoot, relative)), relative);
    }
    for (const name of Object.keys(metadata.dependencies)) {
        const installed = JSON.parse(await readFile(path.join(sdkRoot, 'node_modules', name, 'package.json'), 'utf8'));
        const included = JSON.parse(await readFile(path.join(packagedSdk, 'node_modules', name, 'package.json'), 'utf8'));
        assert.deepEqual(included, installed);
    }
    const entry = await readFile(path.join(output, 'runtime/arcane-core.mjs'), 'utf8');
    assert.ok(entry.includes("import {readCoreLaunchContext, startCoreHost, startCoreListener, runSharedCoreHost, startSharedCoreBridge} from 'arcane-os/core/host';"));
    assert.ok(entry.includes('import("../app/services/dispatch.mjs")'));
    assert.ok(entry.includes(`createService0(JSON.parse(${JSON.stringify(JSON.stringify(options))}), context)`));
    assert.ok(entry.includes('await host?.closed'));
    assert.equal(entry.includes('arcane-os/core/local-ai'), false);
    assert.equal(entry.includes('createLocalAIService'), false);
    assert.equal(entry.includes('execution-devices'), false);
    assert.equal(entry.includes('executionDevices'), false);
    await assert.rejects(readdir(path.join(output, 'runtime/local-ai')), {code: 'ENOENT'});
    await assert.rejects(readdir(path.join(fixture.outputRoot, 'local-ai-runtimes')), {code: 'ENOENT'});
    const client = await readFile(path.join(output, 'runtime/arcane-api.js'), 'utf8');
    assert.ok(client.includes('/arcane%20runtime/sdk/event-manager.mjs'));
    assert.ok(client.includes('installCoreClient(global,{eventOwner:arcaneEvents,eventOwnerReady,replayRuntimeState:true});'));
    assert.deepEqual(events.map(function eventType(event) { return event.type; }), ['native.payload.started', 'native.payload.completed']);
});

test('portable Core entry shares explicit launch context without changing authored service options', function serviceLaunchContext() {
    const options = {
        appRoot: '  Service-owned root 🧀  ',
        nested: {content: '  Café é 🦑\r\nFinal line.  ', values: [null, false, 0]},
        ['__proto__']: {content: '  Complete service option.\r\n最後の行  '}
    };
    const launchApplication = {
        ...application,
        ['__proto__']: {content: '  Complete application metadata.\r\n最後の行  '}
    };
    const services = [
        {module: 'services/dispatch.mjs', options},
        {module: 'services/arrival notes.mjs', options: null},
        {module: 'services/observatory.mjs'}
    ];
    const entry = coreEntrySource(launchApplication, '1.2.3', services);
    assert.ok(entry.includes("import {fileURLToPath, pathToFileURL} from 'node:url';"));
    assert.ok(entry.includes("import {readCoreLaunchContext, startCoreHost, startCoreListener, runSharedCoreHost, startSharedCoreBridge} from 'arcane-os/core/host';"));
    assert.ok(entry.includes([
        'const context = {',
        "    appRoot: fileURLToPath(new URL('../app/', import.meta.url)),",
        '    ...await readCoreLaunchContext()',
        '};'
    ].map(function ordinaryCoreLine(line) { return `    ${line}`; }).join('\n')));
    assert.ok(entry.includes(`createService0(JSON.parse(${JSON.stringify(JSON.stringify(options))}), context)`));
    assert.ok(entry.includes('import("../app/services/arrival%20notes.mjs")'));
    assert.ok(entry.includes('createService1(JSON.parse("null"), context)'));
    assert.ok(entry.includes('createService2(JSON.parse("{}"), context)'));
    assert.ok(entry.includes(`const application = JSON.parse(${JSON.stringify(JSON.stringify(launchApplication))})`));
    assert.ok(entry.includes('await host?.closed'));
    assert.equal(services[0].options, options);
    assert.equal(services[1].options, null);
    assert.equal(services[2].options, undefined);
    assert.equal(entry.includes('arcane-os/core/local-ai'), false);
    assert.equal(entry.includes('createLocalAIService'), false);
    assert.equal(entry.includes('runtimes:'), false);
    assert.equal(entry.includes('runtimePath'), false);
});

test('portable Core entry composes only selected local AI with relocatable runtime defaults', function selectedLocalAILaunchContext() {
    const options = {destination: '  月 🧀  ', content: '  Every line.\r\nFinal line.  '};
    const localAI = {
        runtimes: [{id: 'llama.cpp', version: 'synthetic-selection', extra: {label: '  Selected runtime 🦑  '}}],
        llamaCpp: {model: 'models/moon cheese.gguf', arguments: ['--label', '  Café é\r\nPreserve this.  ']},
        unknownOwner: {enabled: false, value: null},
        ['__proto__']: {content: 'An ordinary authored JSON field.'}
    };
    const runtimes = [{
        id: 'llama.cpp', version: 'synthetic-selection', platform: 'linux', architecture: 'x64',
        root: 'runtime/local-ai/llama.cpp',
        executable: 'runtime/local-ai/llama.cpp/bin/moon # % 🦑 server',
        unknownOwner: {content: '  Complete bundled metadata.\n最後の行  '},
        ['__proto__']: {content: 'Complete runtime metadata.'}
    }];
    const services = [{module: 'services/dispatch.mjs', options}];
    const entry = coreEntrySource(application, '1.2.3', services, {localAI, runtimes});
    assert.ok(entry.includes('import("arcane-os/core/local-ai")'));
    assert.ok(entry.includes(`createService0(JSON.parse(${JSON.stringify(JSON.stringify(options))}), context)`));
    assert.ok(entry.includes(`createLocalAIService(JSON.parse(${JSON.stringify(JSON.stringify(localAI))}), {...context, executionDevices})`));
    assert.ok(entry.includes("return fileURLToPath(new URL('../' + relative.split('/').map(encodeURIComponent).join('/'), import.meta.url));"));
    assert.ok(entry.includes([
        `    runtimes: JSON.parse(${JSON.stringify(JSON.stringify(runtimes))}).map(function runtimeLocation(runtime) {`,
        '        const resolved = {...runtime};',
        "        for (const field of ['root', 'executable', 'modulePath', 'includeDirectory', 'libraryDirectory', 'binaryDirectory', 'cmakeDirectory', 'libraryPath', 'bindingModulePath', 'helperExecutable', 'helperRoot', 'espeakDataDirectory', 'decoderExecutable', 'decoderRoot']) {",
        '            if (runtime[field] !== undefined) resolved[field] = runtimePath(runtime[field]);',
        '        }',
        '        if (runtime.variants) resolved.variants = runtime.variants.map(function nativeVariant(variant) {',
        '            const resolvedVariant = {...variant};',
        "            for (const field of ['root', 'libraryPath', 'libraryDirectory', 'executable']) {",
        '                if (variant[field] !== undefined) resolvedVariant[field] = runtimePath(variant[field]);',
        '            }',
        '            return resolvedVariant;',
        '        });',
        '        if (runtime.models) resolved.models = runtime.models.map(function nativeModel(model) {',
        '            const resolvedModel = {...model};',
        "            for (const field of ['path', 'encoderPath', 'encoderDataPath']) {",
        '                if (model[field] !== undefined) resolvedModel[field] = runtimePath(model[field]);',
        '            }',
        '            if (model.resources !== undefined) {',
        '                resolvedModel.resources = {};',
        '                for (const [role, resource] of Object.entries(model.resources)) {',
        "                    resolvedModel.resources[role] = typeof resource === 'string' ? runtimePath(resource) : resource;",
        '                }',
        '            }',
        '            return resolvedModel;',
        '        });',
        '        return resolved;',
        '    }),',
        '    ...await readCoreLaunchContext()'
    ].map(function ordinaryRuntimeLine(line) { return `    ${line}`; }).join('\n')));
    const unselected = coreEntrySource(application, '1.2.3', services, {runtimes});
    assert.equal(unselected.includes('arcane-os/core/local-ai'), false);
    assert.equal(unselected.includes('createLocalAIService'), false);
    assert.equal(unselected.includes('runtimes:'), false);
    assert.equal(unselected.includes('runtimePath'), false);
    const withoutBundledRuntime = coreEntrySource(application, '1.2.3', [], {localAI});
    assert.ok(withoutBundledRuntime.includes('runtimes: JSON.parse("[]").map(function runtimeLocation(runtime) {'));
    assert.ok(withoutBundledRuntime.includes(`createLocalAIService(JSON.parse(${JSON.stringify(JSON.stringify(localAI))}), {...context, executionDevices})`));
    const emptySelection = coreEntrySource(application, '1.2.3', [], {localAI: {runtimes: []}});
    assert.ok(emptySelection.includes(`createLocalAIService(JSON.parse(${JSON.stringify('{"runtimes":[]}')}), {...context, executionDevices})`));
    assert.ok(emptySelection.includes('runtimes: JSON.parse("[]").map(function runtimeLocation(runtime) {'));
});

test('portable local-AI hosts compose one lazy execution-device catalog with an independent service', function selectedExecutionDeviceOwner() {
    for (const selection of [[], ['llama.cpp'], [{id: 'onnx'}], ['onnx', 'stable-diffusion.cpp', 'whisper.cpp']]) {
        const entry = coreEntrySource(application, '1.2.3', [], {localAI: {runtimes: selection}});
        assert.equal([...entry.matchAll(/import\("arcane-os\/local-ai\/execution-devices"\)/g)].length, 1);
        assert.equal([...entry.matchAll(/import\("arcane-os\/core\/execution-devices"\)/g)].length, 1);
        assert.equal([...entry.matchAll(/const executionDevices = createExecutionDeviceCatalog\(/g)].length, 1);
        assert.equal([...entry.matchAll(/register\(createExecutionDeviceService\(\{catalog: executionDevices\}\)\);/g)].length, 1);
        assert.ok(entry.includes('const executionDevices = createExecutionDeviceCatalog({signal: context.signal});'));
        const factory = entry.indexOf('async function createServices(register) {');
        const catalog = entry.indexOf('const executionDevices = createExecutionDeviceCatalog(');
        const inventory = entry.indexOf('register(createExecutionDeviceService({catalog: executionDevices}));');
        const localAI = entry.indexOf('register(createLocalAIService(');
        const factoryEnd = entry.indexOf('\n    }\n    const application = ');
        assert.ok(factory !== -1 && factory < catalog && catalog < inventory && inventory < localAI && localAI < factoryEnd);
        assert.match(entry, /register\(createLocalAIService\([^\n]+, \{\.\.\.context, executionDevices\}\)\);/);
        assert.equal(entry.includes('executionDevices.devices('), false);
        assert.equal(entry.includes('executionDevices.resolveTarget('), false);
        assert.ok(entry.includes('configure(runtime) { return createServices(function register(service) { runtime.registerService(service); }); }'));
    }
    const unselected = coreEntrySource(application, '1.2.3', []);
    assert.equal(unselected.includes('execution-devices'), false);
    assert.equal(unselected.includes('createExecutionDeviceCatalog'), false);
    assert.equal(unselected.includes('createExecutionDeviceService'), false);
    assert.equal(unselected.includes('executionDevices'), false);
});

test('portable Core shares one model-assets owner for ONNX and image selections', function selectedModelAssetOwner() {
    for (const selection of [['onnx'], ['stable-diffusion.cpp'], ['onnx', 'stable-diffusion.cpp']]) {
        const entry = coreEntrySource(application, '1.2.3', [], {localAI: {runtimes: selection}});
        assert.equal([...entry.matchAll(/import\("arcane-os\/core\/model-assets"\)/g)].length, 1);
        assert.equal([...entry.matchAll(/const modelAssets = createModelAssetService\(/g)].length, 1);
        assert.equal([...entry.matchAll(/^        register\(modelAssets\);$/gm)].length, 1);
        assert.equal(entry.includes('createLocalImageService'), selection.includes('stable-diffusion.cpp'));
        if (selection.includes('stable-diffusion.cpp')) assert.ok(entry.includes('{...context, modelAssets}'));
    }
    const entry = coreEntrySource(application, '1.2.3', [], {localAI: {runtimes: ['llama.cpp']}});
    assert.equal(entry.includes('createModelAssetService'), true);
});

test('portable Kokoro preserves selected assets and relocated helper inputs while sharing actual Core owners', function nativeKokoroOwners() {
    const kokoro = {
        id: 'kokoro-native', modelId: 'kokoro', dtype: 'fp32',
        assetProjectionId: 'the-complete-moon-choir',
        resourcePaths: {
            model: 'onnx/model.onnx', tokenizer: 'tokenizer.json', tokenizerConfig: 'tokenizer_config.json',
            voices: {af_heart: 'voices/af_heart.bin'}, ownerContent: '  Café é\r\nEvery authored line. 🦑  '
        },
        executionPreference: 'gpu', executionTarget: null,
        sessionOptions: {executionProviders: [{name: 'dml', deviceId: 2}, 'cpu']}
    };
    const localAI = {runtimes: [{id: 'onnx'}, kokoro, 'whisper.cpp'], ownerContent: '  Preserve this selection.  '};
    const runtimes = [{
        id: 'kokoro-native', root: 'runtime/local-ai/kokoro-native',
        helperExecutable: 'runtime/local-ai/kokoro-native/bin/moon # % 🦑 helper.exe',
        espeakDataDirectory: 'runtime/local-ai/kokoro-native/share',
        libraryDirectory: 'runtime/local-ai/kokoro-native/bin',
        ownerContent: '  All bundled metadata remains present.\r\n最後の行  '
    }];
    const entry = coreEntrySource(application, '1.2.3', [], {localAI, runtimes});
    const chat = {...localAI, runtimes: [{id: 'onnx'}]};
    assert.ok(entry.includes(`createLocalAIService(JSON.parse(${JSON.stringify(JSON.stringify(chat))}), {...context, executionDevices})`));
    assert.ok(entry.includes(`const kokoroRequirement = JSON.parse(${JSON.stringify(JSON.stringify(kokoro))});`));
    assert.ok(entry.includes(`runtimes: JSON.parse(${JSON.stringify(JSON.stringify(runtimes))}).map(function runtimeLocation(runtime) {`));
    assert.match(entry, /for \(const field of \[[^\n]*'libraryDirectory'[^\n]*'helperExecutable'[^\n]*'espeakDataDirectory'[^\n]*\]\)/);
    assert.ok(entry.includes('if (runtime[field] !== undefined) resolved[field] = runtimePath(runtime[field]);'));
    assert.equal([...entry.matchAll(/const modelAssets = createModelAssetService\(/g)].length, 1);
    assert.equal([...entry.matchAll(/createNativeKokoroRuntime\(\{/g)].length, 1);
    assert.equal([...entry.matchAll(/register\(createSpeechService\(/g)].length, 1);
    assert.ok(entry.includes('register(createSpeechService({stt, tts, signal: context.signal}));'));
    assert.ok(entry.includes('modelAssets, signal: context.signal, onEvent: context.onEvent,'));
    assert.ok(entry.includes('assetProjectionId: kokoroRequirement.assetProjectionId,'));
    assert.ok(entry.includes('resourcePaths: kokoroRequirement.resourcePaths,'));
    assert.ok(entry.includes('executionTarget: kokoroRequirement.executionTarget,'));
    assert.ok(entry.includes('async function createServices(register, getService) {'));
    assert.ok(entry.includes('function getService(name) { return host.runtime.getService(name); }'));
    assert.ok(entry.includes('function getService(name) { return runtime.getService(name); }'));
    const preparation = entry.indexOf('async prepare({signal: activationSignal}) {');
    const ownerWait = entry.indexOf("const owner = await Promise.race([getService('local-ai'), cancelled]);");
    const releaseWait = entry.indexOf("activationSignal.removeEventListener('abort', cancel);");
    assert.ok(preparation !== -1 && ownerWait > preparation && releaseWait > ownerWait);
    assert.ok(entry.includes('onnx: owner.getONNXRuntime(),'));
    assert.equal(entry.includes('createONNXRuntime('), false);
    assert.equal(entry.includes('ensureLocalAIRuntimes('), false);
    assert.equal(entry.includes('await tts.load('), false);
    assert.equal(entry.includes('Native Kokoro requires an explicitly selected onnx runtime.'), false);
    assert.ok(entry.includes("const appEntryFlag = process.argv.indexOf('--arcane-app-entry', 2);"));
});

test('portable speech keeps role selection independent and defers missing ONNX to Kokoro activation', function nativeSpeechSelection() {
    const whisper = coreEntrySource(application, '1.2.3', [], {localAI: {runtimes: ['whisper.cpp']}});
    assert.ok(whisper.includes('register(createSpeechService({stt, signal: context.signal}));'));
    assert.equal(whisper.includes('createNativeKokoroRuntime'), false);
    for (const selection of [['kokoro-native'], ['kokoro-native', 'whisper.cpp']]) {
        const entry = coreEntrySource(application, '1.2.3', [], {localAI: {runtimes: selection}});
        assert.ok(entry.includes('const kokoroRequirement = JSON.parse("{}");'));
        assert.ok(entry.includes('const modelAssets = createModelAssetService('));
        const roles = selection.includes('whisper.cpp') ? 'stt, tts' : 'tts';
        assert.ok(entry.includes(`register(createSpeechService({${roles}, signal: context.signal}));`));
        assert.ok(entry.includes(`createLocalAIService(JSON.parse(${JSON.stringify('{"runtimes":[]}')}), {...context, executionDevices})`));
        const preparation = entry.indexOf('async prepare({signal: activationSignal}) {');
        const selectionError = entry.indexOf("throw Object.assign(new Error('Native Kokoro requires an explicitly selected onnx runtime.'), {code: 'ARCANE_TARGET_UNAVAILABLE'});");
        assert.ok(preparation !== -1 && selectionError > preparation);
        assert.equal(entry.includes('await tts.load('), false);
    }
});

test('portable Core opts into one lazy shared host while retaining default stdio and current packaged origin replay', function sharedCoreEntry() {
    const entry = coreEntrySource(application, '1.2.3', [{module: 'services/dispatch.mjs', options: {content: '  Complete 🧀\r\n'}}],
        {packagedWeb: true});
    assert.ok(entry.includes('async function createServices(register) {'));
    assert.ok(entry.includes('await Promise.all(['));
    assert.ok(entry.includes('import("../app/services/dispatch.mjs")'));
    assert.equal(entry.includes('import createService0 from'), false);
    assert.ok(entry.includes('if (context.sharedHost === undefined) {'));
    assert.ok(entry.includes('host = startCoreHost({application, version, services});'));
    assert.ok(entry.includes("process.argv.includes('--arcane-core-headless')"));
    assert.ok(entry.includes('host = await runSharedCoreHost({'));
    assert.ok(entry.includes('configure(runtime) { return createServices(function register(service) { runtime.registerService(service); }); }'));
    assert.ok(entry.includes('host = await startSharedCoreBridge({'));
    assert.ok(entry.includes('command: process.execPath'));
    assert.ok(entry.includes('logFile: context.sharedHost.logFile'));
    assert.ok(entry.includes('const current = packagedWeb?.current();'));
    assert.ok(entry.includes("return current ? [{event: 'core.web.ready', data: current}] : [];"));
});

async function runGeneratedCoreEntry(entryPath, args, requests) {
    return await new Promise(function executeCoreEntry(resolve, reject) {
        const child = spawn(process.execPath, [entryPath, ...args], {
            stdio: ['pipe', 'pipe', 'pipe'],
            windowsHide: true
        });
        const stderrChunks = [];
        const frames = [];
        const responses = new Map();
        const expectedIds = new Set(requests.map(function requestId(request) { return request.id; }));
        let ready = false;
        let sent = false;
        let settled = false;

        function finish(error) {
            if (settled) return;
            settled = true;
            clearTimeout(timeout);
            if (error) reject(error);
        }

        function maybeSendRequests() {
            if (!ready || sent) return;
            sent = true;
            for (const request of requests) child.stdin.write(encodeCoreFrame(request));
            if (expectedIds.size === 0) child.stdin.end();
        }

        const timeout = setTimeout(function abortTimedOutCore() {
            child.kill('SIGTERM');
            finish(new Error(`Generated Core entrypoint timed out waiting for frames. stderr=${Buffer.concat(stderrChunks).toString('utf8')}`));
        }, 15000);

        const decoder = createCoreFrameDecoder(function onFrame(frame) {
            frames.push(frame);
            if (frame.type === 'event' && frame.event === 'core.state' && frame.data?.state === 'ready') {
                ready = true;
                maybeSendRequests();
            }
            if (frame.type === 'response' && expectedIds.has(frame.id)) {
                responses.set(frame.id, frame);
                if (responses.size === expectedIds.size) child.stdin.end();
            }
        });

        child.stdout.on('data', function onStdout(chunk) {
            try { decoder.push(chunk); } catch (error) { child.kill('SIGTERM'); finish(error); }
        });
        child.stderr.on('data', function onStderr(chunk) {
            stderrChunks.push(chunk);
        });
        child.on('error', function onSpawnError(error) {
            finish(error);
        });
        child.on('close', function onClose(code, signal) {
            if (settled) return;
            settled = true;
            clearTimeout(timeout);
            const stderr = Buffer.concat(stderrChunks).toString('utf8');
            try {
                decoder.finish();
            } catch (decodeError) {
                reject(new Error(`Core stdio framing failed (code=${code}, signal=${signal}): ${decodeError.message}\nstderr=${stderr}`));
                return;
            }
            resolve({code, signal, stderr, frames, responses});
        });
    });
}

test('generated Core entrypoint executes real service registration without recursive register overflow', async function generatedCoreEntryExecution(t) {
    const fixture = await createFixture(t);
    const dispatchSource = Buffer.from([
        'export default function createDispatch(options) {',
        "    return {name: 'dispatch', methods: {'dispatch.read': function read() { return options; }}};",
        '}',
        ''
    ].join('\n'));
    const overrideSource = Buffer.from([
        'export default function createOverride(options) {',
        '    return {',
        "        name: 'roshi-actions',",
        '        methods: {',
        "            'antigravity.detect': function detect() { return {overridden: true, options}; },",
        "            'roshi.actions.discover': function discover() { return {overridden: true}; }",
        '        }',
        '    };',
        '}',
        ''
    ].join('\n'));
    const selected = new Map(fixture.contents);
    selected.set('services/dispatch.mjs', dispatchSource);
    selected.set('services/override.mjs', overrideSource);
    const release = {...fixture.release, files: [...selected.keys()]};

    const provider = createPortableNativeProvider({
        services: [{module: 'services/dispatch.mjs', options: {label: 'moon-dispatch'}}],
        packagedWeb: true
    });
    const artifact = await provider.build({
        ...fixture.request,
        release,
        async readReleaseFile(relative) { return selected.get(relative); }
    });
    const entryPath = path.join(artifact.target.rootDir, 'runtime', 'arcane-core.mjs');
    const stateRootA = path.join(fixture.root, 'state-a');
    const resultA = await runGeneratedCoreEntry(
        entryPath,
        ['--arcane-host-state-root', stateRootA],
        [{protocol: CORE_PROTOCOL, type: 'request', id: 'req-dispatch', method: 'dispatch.read', params: {}}]
    );
    assert.equal(resultA.code, 0, resultA.stderr);
    assert.equal(resultA.stderr, '');
    const stateA = [...resultA.frames].reverse().find(function readyState(frame) {
        return frame.type === 'event' && frame.event === 'core.state' && frame.data?.state === 'ready';
    });
    assert.ok(stateA);
    assert.deepEqual(
        stateA.data.services.map(function serviceName(service) { return service.name; }),
        ['dispatch', 'packaged-web', 'antigravity-cli', 'roshi-bootstrap', 'roshi-actions']
    );
    assert.deepEqual(resultA.responses.get('req-dispatch')?.result, {label: 'moon-dispatch'});

    // Also verify empty services + localAI + override behavior execute without recursion.
    const metadata = JSON.parse(await readFile(path.join(sdkRoot, 'package.json'), 'utf8'));
    await writeFile(
        entryPath,
        coreEntrySource(application, metadata.version, [{module: 'services/override.mjs', options: {source: 'app'}}], {
            localAI: {runtimes: []},
            packagedWeb: true
        })
    );
    const stateRootB = path.join(fixture.root, 'state-b');
    const resultB = await runGeneratedCoreEntry(
        entryPath,
        ['--arcane-host-state-root', stateRootB],
        [{protocol: CORE_PROTOCOL, type: 'request', id: 'req-detect', method: 'antigravity.detect', params: {}}]
    );
    assert.equal(resultB.code, 0, resultB.stderr);
    assert.equal(resultB.stderr, '');
    const stateB = [...resultB.frames].reverse().find(function readyState(frame) {
        return frame.type === 'event' && frame.event === 'core.state' && frame.data?.state === 'ready';
    });
    assert.ok(stateB);
    const serviceNamesB = stateB.data.services.map(function serviceName(service) { return service.name; });
    assert.deepEqual(
        serviceNamesB,
        ['execution-devices', 'roshi-actions', 'local-ai', 'packaged-web', 'roshi-bootstrap']
    );
    assert.equal(serviceNamesB.includes('antigravity-cli'), false);
    assert.deepEqual(resultB.responses.get('req-detect')?.result, {overridden: true, options: {source: 'app'}});

    await writeFile(entryPath, coreEntrySource(application, metadata.version, []));
    const resultC = await runGeneratedCoreEntry(
        entryPath,
        [],
        [{protocol: CORE_PROTOCOL, type: 'request', id: 'req-ping', method: 'system.ping', params: {}}]
    );
    assert.equal(resultC.code, 0, resultC.stderr);
    assert.equal(resultC.stderr, '');
    const stateC = [...resultC.frames].reverse().find(function readyState(frame) {
        return frame.type === 'event' && frame.event === 'core.state' && frame.data?.state === 'ready';
    });
    assert.deepEqual(
        stateC.data.services.map(function serviceName(service) { return service.name; }),
        ['antigravity-cli', 'roshi-bootstrap', 'roshi-actions']
    );
    assert.equal(resultC.responses.get('req-ping')?.ok, true);
});

test('portable assembly resolves the shared browser event module from a selected installed SDK alias', async function installedSdkAlias(t) {
    const fixture = await createFixture(t);
    const aliasModule = 'node_modules/@moon/arcane/browser-runtime/event-manager.mjs';
    const selected = new Map(fixture.contents);
    selected.delete(eventModule);
    selected.set(aliasModule, fixture.contents.get(eventModule));
    const release = {...fixture.release, files: [...selected.keys()]};
    const provider = createPortableNativeProvider();
    const artifact = await provider.build({
        ...fixture.request,
        release,
        async readReleaseFile(relative) { return selected.get(relative); }
    });
    assert.equal(artifact.manifest.client.eventOwnerModuleURL, '/node_modules/%40moon/arcane/browser-runtime/event-manager.mjs');
    await assertReleasePreserved(path.join(artifact.target.rootDir, 'app'), selected);
    const classic = await readFile(path.join(artifact.target.rootDir, artifact.manifest.client.source), 'utf8');
    assert.ok(classic.includes('/node_modules/%40moon/arcane/browser-runtime/event-manager.mjs'));
    await assertReleasePreserved(fixture.releaseRoot, fixture.contents);
});

test('portable assembly completes the selected app SDK from its own source and preserves an already selected package', async function selectedAppSdk(t) {
    const fixture = await createFixture(t);
    const packageSource = 'node_modules/arcane-os';
    const packageRoot = path.join(fixture.root, 'selected-installed-sdk');
    const sourceMetadata = {
        name: 'arcane-os', version: '97.1.0', type: 'module', dependencies: {},
        exports: {'./core/host': './src/core/host.mjs', './event-manager': './browser-runtime/event-manager.mjs'}
    };
    const sourceFiles = new Map([
        ['package.json', Buffer.from(JSON.stringify(sourceMetadata, null, 2) + '\n')],
        ['bin/arcane.mjs', Buffer.from('export const command = "synthetic installed SDK";\n')],
        ['src/core/host.mjs', Buffer.from('export function startCoreHost() { return "selected SDK host"; }\n')],
        ['src/only-installed-source.mjs', Buffer.from('export const source = "Only the installed package supplies this file.";\n')],
        ['browser-runtime/event-manager.mjs', Buffer.from('export const source = "installed SDK browser owner";\n')],
        ['runtime/arcane/modules/Example.js', Buffer.from('export const message = "Complete runtime content. 🦑";\n')],
        ['schemas/example.json', Buffer.from('{"title":"Synthetic installed SDK contract"}\n')],
        ['LICENSE', Buffer.from('Synthetic fixture license.\n')],
        ['COMMERCIAL-LICENSE.md', Buffer.from('Synthetic fixture commercial terms.\n')],
        ['NOTICE', Buffer.from('Synthetic fixture notice.\n')],
        ['README.md', Buffer.from('Synthetic selected SDK instructions.\n')],
        ['CHANGELOG.md', Buffer.from('Synthetic selected SDK changes.\n')]
    ]);
    for (const [relative, content] of sourceFiles) {
        const destination = path.join(packageRoot, relative);
        await mkdir(path.dirname(destination), {recursive: true});
        await writeFile(destination, content);
    }
    const browserModule = `${packageSource}/browser-runtime/event-manager.mjs`;
    const browserContent = Buffer.from('export const message = "  Selected browser café e\u0301 🦑  ";\r\n// Preserve this complete final line.\r\n');
    const selected = new Map(fixture.contents);
    selected.delete(eventModule);
    selected.set(browserModule, browserContent);
    const provider = createPortableNativeProvider();
    const partial = await provider.build({
        ...fixture.request,
        release: {...fixture.release, files: [...selected.keys()]},
        selectedSdk: {packageRoot, packageSource},
        async readReleaseFile(relative) { return selected.get(relative); }
    });
    const completedPackage = path.join(partial.target.rootDir, 'app', packageSource);
    const builderMetadata = JSON.parse(await readFile(path.join(sdkRoot, 'package.json'), 'utf8'));
    assert.notEqual(sourceMetadata.version, builderMetadata.version);
    assert.deepEqual(partial.manifest.sdk, {name: builderMetadata.name, version: builderMetadata.version});
    assert.deepEqual(partial.manifest.appSdk, {name: sourceMetadata.name, version: sourceMetadata.version, root: `app/${packageSource}`});
    await assertReleasePreserved(path.join(partial.target.rootDir, 'app'), selected);
    for (const [relative, content] of sourceFiles) {
        const expected = relative === 'browser-runtime/event-manager.mjs' ? browserContent : content;
        assert.deepEqual(await readFile(path.join(completedPackage, relative)), expected, relative);
    }
    const completedMetadata = JSON.parse(await readFile(path.join(completedPackage, 'package.json'), 'utf8'));
    assert.deepEqual(completedMetadata.exports, sourceMetadata.exports);
    assert.equal(partial.manifest.client.eventOwnerModuleURL, '/node_modules/arcane-os/browser-runtime/event-manager.mjs');

    const selectedMetadata = {...sourceMetadata, version: '96.2.0', releaseNote: '  This package was already selected.\nPreserve it. 🧀  '};
    const selectedMetadataContent = Buffer.from(JSON.stringify(selectedMetadata, null, '\t') + '\r\n');
    const selectedHost = Buffer.from('export function startCoreHost() { return "the already selected host"; }\r\n');
    selected.set(`${packageSource}/package.json`, selectedMetadataContent);
    selected.set(`${packageSource}/src/core/host.mjs`, selectedHost);
    const authoritative = await provider.build({
        ...fixture.request,
        release: {...fixture.release, files: [...selected.keys()]},
        selectedSdk: {packageRoot, packageSource},
        async readReleaseFile(relative) { return selected.get(relative); }
    });
    const authoritativePackage = path.join(authoritative.target.rootDir, 'app', packageSource);
    assert.deepEqual(authoritative.manifest.sdk, partial.manifest.sdk);
    assert.deepEqual(authoritative.manifest.appSdk, {name: selectedMetadata.name, version: selectedMetadata.version, root: `app/${packageSource}`});
    await assertReleasePreserved(path.join(authoritative.target.rootDir, 'app'), selected);
    assert.deepEqual(await readFile(path.join(authoritativePackage, 'package.json')), selectedMetadataContent);
    assert.deepEqual(await readFile(path.join(authoritativePackage, 'src/core/host.mjs')), selectedHost);
    await assert.rejects(readFile(path.join(authoritativePackage, 'src/only-installed-source.mjs')), {code: 'ENOENT'});
    await assertReleasePreserved(packageRoot, sourceFiles);
    await assertReleasePreserved(fixture.releaseRoot, fixture.contents);
});

test('flat and nested signing inputs publish the same stable app output', async function signingCompatibility(t) {
    const fixture = await createFixture(t);
    const provider = createPortableNativeProvider();
    const first = await provider.build(fixture.request);
    const nested = {...target, signing: {mode: 'unsigned-local-test', profileId: null}};
    const second = await provider.build({...fixture.request, targetRequest: nested});
    assert.equal(first.target.rootDir, second.target.rootDir);
    assert.deepEqual(first.manifest.target, target);
    assert.deepEqual(second.manifest.target, nested);
    await assertReleasePreserved(path.join(second.target.rootDir, 'app'), fixture.contents);
    assert.deepEqual(await readdir(fixture.outputRoot), [application.id]);
    assert.deepEqual(JSON.parse(await readFile(path.join(second.target.rootDir, 'arcane-native.json'), 'utf8')), second.manifest);
});

test('explicit portable verification inspects the selected artifact files and reports a missing file', async function selectedVerification(t) {
    const fixture = await createFixture(t);
    const provider = createPortableNativeProvider();
    const artifact = await provider.build(fixture.request);
    const events = [];
    const result = await provider.verify({artifact, targetRequest: {...target}, onEvent: function observe(event) { events.push(event); }});
    assert.deepEqual(result, {target: 'portable', outputRoot: artifact.target.rootDir, manifest: artifact.manifest, executable: false});
    assert.deepEqual(events.map(function eventType(event) { return event.type; }), ['native.verified']);
    await rm(path.join(artifact.target.rootDir, 'app/assets/dispatch.bin'));
    await assert.rejects(provider.verify({artifact, targetRequest: {...target}}), {code: 'ENOENT'});
    await assertReleasePreserved(fixture.releaseRoot, fixture.contents);
});

test('portable assembly requires selected app services and one shared event module without creating partial output', async function selectedInputs(t) {
    const fixture = await createFixture(t);
    const missingService = createPortableNativeProvider({services: [{module: 'services/not-selected.mjs'}]});
    await assert.rejects(missingService.build(fixture.request), {code: ERROR_CODES.prerequisiteMissing});
    const provider = createPortableNativeProvider();
    const noEvent = {...fixture.release, files: fixture.release.files.filter(function omitEvent(relative) { return relative !== eventModule; })};
    await assert.rejects(provider.build({...fixture.request, release: noEvent}), {code: ERROR_CODES.prerequisiteMissing});
    const twoEvents = {...fixture.release, files: [...fixture.release.files, 'another/sdk/event-manager.mjs']};
    await assert.rejects(provider.build({...fixture.request, release: twoEvents}), {code: ERROR_CODES.prerequisiteMissing});
    await assert.rejects(readdir(fixture.outputRoot), {code: 'ENOENT'});
    await assertReleasePreserved(fixture.releaseRoot, fixture.contents);
});

test('aborted portable assembly removes only its partial output and preserves prior completed artifacts', async function abortCleanup(t) {
    const fixture = await createFixture(t);
    const provider = createPortableNativeProvider();
    const completed = await provider.build(fixture.request);
    const existingDirectories = await readdir(fixture.outputRoot);
    const controller = new AbortController();
    const reason = new Error('The courier cancelled this assembly.');
    const read = [];
    const events = [];
    await assert.rejects(provider.build({
        ...fixture.request,
        signal: controller.signal,
        async readReleaseFile(relative, {signal}) {
            assert.equal(signal, controller.signal);
            read.push(relative);
            if (relative === 'pages/arrival.html') controller.abort(reason);
            return fixture.contents.get(relative);
        },
        onEvent: function observe(event) { events.push(event); }
    }), function cancelled(error) {
        assert.equal(error.code, ERROR_CODES.cancelled);
        assert.equal(error.cause, reason);
        return true;
    });
    assert.deepEqual(read, ['index.html', 'pages/arrival.html']);
    assert.deepEqual(events.map(function eventType(event) { return event.type; }), ['native.payload.started']);
    assert.deepEqual(await readdir(fixture.outputRoot), existingDirectories);
    await assertReleasePreserved(path.join(completed.target.rootDir, 'app'), fixture.contents);
    await assertReleasePreserved(fixture.releaseRoot, fixture.contents);
});

test('release read failures remain observable and clean only the current assembly', async function failedReaderCleanup(t) {
    const fixture = await createFixture(t);
    const provider = createPortableNativeProvider();
    const completed = await provider.build(fixture.request);
    const existingDirectories = await readdir(fixture.outputRoot);
    const failure = new Error('The complete release read failure.\nFinal diagnostic: 🦑');
    await assert.rejects(provider.build({
        ...fixture.request,
        async readReleaseFile(relative) {
            if (relative === 'pages/arrival.html') throw failure;
            return fixture.contents.get(relative);
        }
    }), function originalFailure(error) {
        assert.equal(error, failure);
        return true;
    });
    assert.deepEqual(await readdir(fixture.outputRoot), existingDirectories);
    await assertReleasePreserved(path.join(completed.target.rootDir, 'app'), fixture.contents);
    await assertReleasePreserved(fixture.releaseRoot, fixture.contents);
});

test('completion callback cancellation or rejection cleans only the unaccepted assembly', async function completionCallbackCleanup(t) {
    const fixture = await createFixture(t);
    const provider = createPortableNativeProvider();
    const completed = await provider.build(fixture.request);
    const existingDirectories = await readdir(fixture.outputRoot);
    for (const disposition of ['abort', 'reject']) {
        const controller = new AbortController();
        const failure = new Error(`The complete ${disposition} callback explanation.\nFinal detail: 🦑`);
        const events = [];
        await assert.rejects(provider.build({
            ...fixture.request,
            signal: controller.signal,
            onEvent: function completionDecision(event) {
                events.push(event);
                if (event.type !== 'native.payload.completed') return;
                if (disposition === 'reject') throw failure;
                controller.abort(failure);
            }
        }), function exactFailure(error) {
            if (disposition === 'reject') assert.equal(error, failure);
            else {
                assert.equal(error.code, ERROR_CODES.cancelled);
                assert.equal(error.cause, failure);
            }
            return true;
        });
        assert.deepEqual(events.map(function eventType(event) { return event.type; }), ['native.payload.started', 'native.payload.completed']);
        await assert.rejects(readdir(events[0].outputRoot), {code: 'ENOENT'});
        assert.deepEqual(await readdir(fixture.outputRoot), existingDirectories);
    }
    await assertReleasePreserved(path.join(completed.target.rootDir, 'app'), fixture.contents);
    await assertReleasePreserved(fixture.releaseRoot, fixture.contents);
});

test('portable output cannot recursively enter a selected dependency release', async function dependencyOutputRecursion(t) {
    const fixture = await createFixture(t);
    const dependencyRoot = path.join(fixture.root, 'selected-dependency');
    await mkdir(dependencyRoot);
    const original = Buffer.from('  The original dependency remains complete.\r\n最後の行 🦑  ');
    await writeFile(path.join(dependencyRoot, 'index.html'), original);
    const outputRoot = path.join(dependencyRoot, 'generated-native');
    const provider = createPortableNativeProvider();
    await assert.rejects(provider.build({
        ...fixture.request,
        outputRoot,
        dependencies: [{
            appId: 'lunar-depot', releaseRoot: dependencyRoot,
            release: {files: ['index.html'], manifest: {app: {start: './index.html'}}}
        }]
    }), {code: ERROR_CODES.usage});
    assert.deepEqual(await readFile(path.join(dependencyRoot, 'index.html')), original);
    assert.deepEqual(await readdir(dependencyRoot), ['index.html']);
    await assert.rejects(readdir(outputRoot), {code: 'ENOENT'});
    await assertReleasePreserved(fixture.releaseRoot, fixture.contents);
});

test('portable assembly resolves app-relative services and app entries in multi-app workspaces', async function multiAppServicesAndEntries(t) {
    const fixture = await createFixture(t);
    const appDir = 'apps/moon-cheese-post';
    const releaseRoot = path.join(fixture.root, 'multi-app-release');
    const selected = new Map([
        [`${appDir}/index.html`, Buffer.from('<!doctype html><main>Multi-app</main>\n')],
        [`${appDir}/${eventModule}`, Buffer.from('export const events = {label: "multi-app event owner"};\n')],
        [`${appDir}/native/dispatch.mjs`, Buffer.from([
            'export default function createDispatch(options, context) {',
            "    return {name: 'dispatch', methods: {'dispatch.read': function read() { return {options, appRoot: context.appRoot}; }}};",
            '}',
            ''
        ].join('\n'))],
        [`${appDir}/native/cli-entry.mjs`, Buffer.from([
            "import path from 'node:path';",
            "process.stdout.write(JSON.stringify({argv: process.argv.slice(2), cwdRel: path.basename(import.meta.dirname)}));",
            ''
        ].join('\n'))]
    ]);
    for (const [relative, content] of selected) {
        const destination = path.join(releaseRoot, relative);
        await mkdir(path.dirname(destination), {recursive: true});
        await writeFile(destination, content);
    }
    const appDescriptor = {
        ...application,
        native: {services: [{module: 'native/dispatch.mjs', options: {desk: 'lunar'}}]}
    };
    const artifact = await createPortableNativeProvider().build({
        ...fixture.request,
        appDescriptor,
        appReleaseRoot: releaseRoot,
        release: {
            appId: application.id,
            files: [...selected.keys()],
            manifest: {app: {entry: 'index.html', start: `./${appDir}/index.html`}}
        }
    });
    assert.deepEqual(artifact.manifest.core.services, [{module: 'native/dispatch.mjs', options: {desk: 'lunar'}}]);
    const entryPath = path.join(artifact.target.rootDir, 'runtime', 'arcane-core.mjs');
    const coreResult = await runGeneratedCoreEntry(
        entryPath,
        [],
        [{protocol: CORE_PROTOCOL, type: 'request', id: 'req-multi', method: 'dispatch.read', params: {}}]
    );
    assert.equal(coreResult.code, 0, coreResult.stderr);
    const dispatchResult = coreResult.responses.get('req-multi')?.result;
    assert.deepEqual(dispatchResult.options, {desk: 'lunar'});
    assert.equal(
        await realpath(dispatchResult.appRoot),
        await realpath(path.join(artifact.target.rootDir, 'app', appDir))
    );
    const cliEntry = await runProcess(
        process.execPath,
        [entryPath, '--arcane-app-entry', 'native/cli-entry.mjs', '--flag', 'ok'],
        {cwd: fixture.root}
    );
    assert.deepEqual(JSON.parse(cliEntry.stdout), {
        argv: ['--arcane-app-entry', 'native/cli-entry.mjs', '--flag', 'ok'],
        cwdRel: 'native'
    });
});

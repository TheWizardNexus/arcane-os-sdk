import assert from 'node:assert/strict';
import {cp,mkdir,readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import test from '../src/testing.mjs';
import {createWorkspace} from '../src/scaffold.mjs';
import {createNativeTargetAdapter,getTargetAdapter,listTargets} from '../src/targets/index.mjs';
import {loadAppDescriptor,refreshAppPackageProjection,validateAppDescriptor} from '../src/app-descriptor.mjs';
import {executeOperation,packageApplication,runApplication} from '../src/toolchain.mjs';
import {
    fetchSyntheticTls,repositoryRoot,temporaryDirectory,useSyntheticTls,writeSyntheticTlsFiles
} from './helpers.mjs';

test(
    'browser run preserves TLS inputs and the selected HTTP redirect port',
    async function browserRunTlsOptions(context) {
        const fixture = useSyntheticTls(context);
        const workspaceRoot = await temporaryDirectory(context, {prefix: 'arcane-browser-tls-'});
        const appId = 'tls-preview';
        const releaseRoot = path.join(workspaceRoot, 'dist', appId);
        await mkdir(releaseRoot, {recursive: true});
        const content = '  Complete packaged preview content.\nSecond line.  ';
        await writeFile(path.join(releaseRoot, 'index.html'), content);
        await writeSyntheticTlsFiles(workspaceRoot);
        const selected = await writeSyntheticTlsFiles(
            workspaceRoot,
            {certPath: 'selected/cert.pem', keyPath: 'selected/key.pem'}
        );
        await writeFile(selected.certPath, 'Selected synthetic certificate input.');
        await writeFile(selected.keyPath, 'Selected synthetic key input.');
        const tls = {
            cert: ['Raw synthetic certificate input.'],
            key: 'Raw synthetic key input.',
            SNICallback: function selectSyntheticContext() {}
        };
        let httpPort = 0;
        for (const options of [{}, selected, {tls}]) {
            const instance = await getTargetAdapter('browser').run(
                {workspaceRoot, appId, host: '127.0.0.1', port: 0, httpPort, ...options}
            );
            context.after(
                async function closeSyntheticBrowserPreview() {
                    await instance.close();
                }
            );
            assert.equal(instance.protocol, 'https:');
            assert.equal(instance.origin, `https://127.0.0.1:${instance.port}`);
            assert.equal(instance.url, `${instance.origin}/index.html`);
            if (httpPort !== 0) assert.equal(instance.httpPort, httpPort);
            assert.ok(instance.httpPort > 0);
            assert.equal(instance.httpOrigin, `http://127.0.0.1:${instance.httpPort}`);
            assert.equal(instance.httpUrl, `${instance.httpOrigin}/index.html`);
            assert.equal(instance.releaseRoot, releaseRoot);
            if (options.tls) {
                assert.equal(fixture.options.at(-1), tls);
            } else {
                assert.equal(
                    fixture.options.at(-1).cert.toString(),
                    options.certPath
                        ? 'Selected synthetic certificate input.'
                        : 'Synthetic certificate input; not a certificate.'
                );
                assert.equal(
                    fixture.options.at(-1).key.toString(),
                    options.keyPath
                        ? 'Selected synthetic key input.'
                        : 'Synthetic key input; not a private key.'
                );
            }
            const response = await fetchSyntheticTls(instance.url);
            assert.equal(response.status, 200);
            assert.equal(await response.text(), content);
            const redirect = await fetch(
                `${instance.httpOrigin}/index.html?mode=a%20b`,
                {redirect: 'manual'}
            );
            assert.equal(redirect.status, 308);
            assert.equal(redirect.headers.get('location'), `${instance.origin}/index.html?mode=a%20b`);
            await instance.close();
            httpPort = instance.httpPort;
        }
    }
);

test(
    'direct browser preview serves an explicit release root without application source configuration',
    async function explicitReleaseRootPreview(context) {
        useSyntheticTls(context);
        const workspaceRoot = await temporaryDirectory(context, {prefix: 'arcane-selected-preview-'});
        const appId = 'selected-preview';
        const releaseRoot = path.join(workspaceRoot, 'ai');
        const defaultRoot = path.join(workspaceRoot, 'dist', appId);
        await Promise.all([
            mkdir(releaseRoot, {recursive: true}),
            mkdir(defaultRoot, {recursive: true}),
            writeSyntheticTlsFiles(workspaceRoot)
        ]);
        const content = '  The selected release keeps its complete content.\n';
        await Promise.all([
            writeFile(path.join(releaseRoot, 'index.html'), content),
            writeFile(path.join(defaultRoot, 'index.html'), 'A separate default release.\n')
        ]);
        const instance = await getTargetAdapter('browser').run({
            workspaceRoot, appId, releaseRoot, host: '127.0.0.1', port: 0, httpPort: 0
        });
        context.after(async function closeSelectedReleasePreview() {
            await instance.close();
        });
        assert.equal(instance.releaseRoot, releaseRoot);
        const response = await fetchSyntheticTls(instance.url);
        assert.equal(response.status, 200);
        assert.equal(await response.text(), content);
        await assert.rejects(readFile(path.join(workspaceRoot, 'arcane-package.json')), {code: 'ENOENT'});
        await assert.rejects(readFile(path.join(workspaceRoot, 'arcane-packager.json')), {code: 'ENOENT'});
    }
);

async function installSdkPayload(workspaceRoot){
    const installedRoot=path.join(workspaceRoot,'node_modules','arcane-os');
    for(const directory of ['runtime','browser-runtime']){
        await cp(
            path.join(repositoryRoot,directory),
            path.join(installedRoot,directory),
            {recursive:true}
        );
    }
    await mkdir(path.join(installedRoot,'src'),{recursive:true});
    for(const relative of ['event-manager.mjs','dom-event-instrumentation.mjs']){
        await cp(path.join(repositoryRoot,'src',relative),path.join(installedRoot,'src',relative));
    }
    for(const dependency of ['event-pubsub','strong-type']){
        await cp(
            path.join(repositoryRoot,'node_modules',dependency),
            path.join(installedRoot,'node_modules',dependency),
            {recursive:true}
        );
    }
    await cp(path.join(repositoryRoot,'package.json'),path.join(installedRoot,'package.json'));
    for(const license of ['LICENSE','COMMERCIAL-LICENSE.md','NOTICE']){
        await cp(path.join(repositoryRoot,license),path.join(installedRoot,license));
    }
}

test(
    'public package and preview preserve a package-local output directory across descriptor refresh',
    async function packageLocalOutputPreview(context) {
        useSyntheticTls(context);
        const parent = await temporaryDirectory(context, {prefix: 'arcane-package-output-preview-'});
        const workspaceRoot = path.join(parent, 'workspace');
        const appId = 'moon-tea';
        await createWorkspace({targetPath: workspaceRoot, appId});
        await installSdkPayload(workspaceRoot);
        const configPath = path.join(workspaceRoot, 'arcane-package.json');
        const descriptorPath = path.join(workspaceRoot, 'arcane-app.json');
        const descriptor = JSON.parse(await readFile(descriptorPath, 'utf8'));
        assert.equal(descriptor.schemaVersion, 2);
        const config = JSON.parse(await readFile(configPath, 'utf8'));
        config.outputDirectory = 'ai';
        await writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`);
        const loaded = await loadAppDescriptor({
            workspaceRoot, appRoot: workspaceRoot, appId, packageManifest: config
        });
        assert.deepEqual(loaded.descriptor, validateAppDescriptor(descriptor, {appId}));
        assert.equal(loaded.source, 'authored');

        descriptor.displayName = 'Moon Tea Delivery';
        const authoredDescriptor = `${JSON.stringify(descriptor, null, 2)}\n`;
        await writeFile(descriptorPath, authoredDescriptor);
        assert.deepEqual(
            await refreshAppPackageProjection({workspaceRoot, appId}),
            {updated: true}
        );
        const refreshed = JSON.parse(await readFile(configPath, 'utf8'));
        assert.equal(refreshed.outputDirectory, 'ai');
        assert.equal(refreshed.id, appId);
        assert.equal(refreshed.displayName, descriptor.displayName);
        assert.equal(await readFile(descriptorPath, 'utf8'), authoredDescriptor);
        assert.equal(Object.hasOwn(descriptor.package, 'outputDirectory'), false);
        assert.deepEqual(
            await refreshAppPackageProjection({workspaceRoot, appId}),
            {updated: false}
        );

        await executeOperation('import-map', {workspaceRoot, appId});
        const packaged = await packageApplication({workspaceRoot, appId});
        const releaseRoot = path.join(workspaceRoot, 'ai');
        assert.equal(packaged.release.output, 'ai');
        assert.equal(packaged.release.outputRoot, releaseRoot);
        assert.equal(packaged.release.manifest.app.id, appId);
        assert.equal(packaged.release.manifest.app.start, './index.html');
        assert.equal(packaged.release.manifest.app.rootDocument, './index.html');
        const completePage = await readFile(path.join(releaseRoot, 'index.html'), 'utf8');
        await writeSyntheticTlsFiles(workspaceRoot);
        const instance = await runApplication({
            workspaceRoot, appId, host: '127.0.0.1', port: 0, httpPort: 0
        });
        context.after(async function closePublicSelectedPreview() {
            await instance.close();
        });
        assert.equal(instance.releaseRoot, releaseRoot);
        const response = await fetchSyntheticTls(instance.url);
        assert.equal(response.status, 200);
        assert.equal(await response.text(), completePage);
        const root = await fetchSyntheticTls(`${instance.origin}/?view=complete%20content`, {redirect: 'manual'});
        assert.equal(root.status, 200);
        assert.equal(root.headers.get('location'), null);
        assert.equal(await root.text(), completePage);
        assert.equal(await readFile(descriptorPath, 'utf8'), authoredDescriptor);
        assert.equal(JSON.parse(await readFile(configPath, 'utf8')).outputDirectory, 'ai');
    }
);

test('target registry distinguishes browser availability from native pairing requirements',async()=>{
    const targets=listTargets();
    assert.deepEqual(
        targets.map(target=>target.id),
        ['browser','portable','windows-x64','windows-msix','macos-arm64','macos-x64','linux-x64','linux-arm64','android-arm64']
    );
    assert.equal(targets[0].status,'available');
    assert.equal(targets[1].status,'pairing-required');
    assert.deepEqual(targets[1].signingModes,['unsigned-local-test']);
    assert.match(targets[1].reason,/SDK package provider/);
    for (const target of ['macos-arm64', 'macos-x64']) {
        assert.deepEqual(targets.find(item=>item.id===target).formats,['app']);
        assert.deepEqual(targets.find(item=>item.id===target).platforms,['macos']);
    }
    assert.deepEqual(targets.find(target=>target.id==='windows-x64').formats,['exe']);
    assert.deepEqual(targets.find(target=>target.id==='windows-x64').signingModes,['unsigned-local-test','development','production']);
    assert.deepEqual(targets.find(target=>target.id==='windows-msix').formats,['msix']);
    assert.deepEqual(targets.find(target=>target.id==='windows-msix').signingModes,['unsigned-local-test']);
    for (const target of ['macos-arm64', 'macos-x64']) {
        assert.deepEqual(targets.find(item=>item.id===target).signingModes,['unsigned-local-test','development','production']);
    }
    assert.deepEqual(targets.find(target=>target.id==='linux-x64').formats,['deb']);
    assert.deepEqual(targets.find(target=>target.id==='linux-x64').signingModes,['unsigned-local-test']);
    assert.deepEqual(targets.find(target=>target.id==='linux-arm64').formats,['deb']);
    assert.deepEqual(targets.find(target=>target.id==='android-arm64').formats,['apk']);
    assert.deepEqual(targets.find(target=>target.id==='android-arm64').signingModes,['development']);
    for(const target of targets.slice(1)){
        assert.equal(target.protocol,'arcane-target-adapter/1');
        assert.ok(target.reason);
    }
    for(const target of targets){
        const adapter=getTargetAdapter(target.id);
        for(const method of target.methods)assert.equal(typeof adapter[method],'function',`${target.id}.${method}`);
    }
    assert.deepEqual(await getTargetAdapter('browser').prepare(),{
        target:'browser',status:'available',ready:true,required:false
    });
    for(const targetId of ['portable','windows-x64','windows-msix','macos-arm64','macos-x64','linux-x64','linux-arm64','android-arm64']){
        assert.equal(targets.find(target=>target.id===targetId).status,'pairing-required');
    }
});

test('public target descriptors use the declared schema platforms and formats',async function targetSchemaAlternatives(){
    const schema=JSON.parse(await readFile(new URL('../schemas/target-adapter.schema.json',import.meta.url),'utf8'));
    const nativeBuilder={
        protocol:'arcane-native-builder/1',
        describe:async function selectedTargets(){
            return {protocol:'arcane-native-builder/1',targets:['portable','windows-msix','macos-arm64','macos-x64']};
        },
        doctor:async function unusedDoctor(){assert.fail('No runtime diagnosis in the descriptor contract.');},
        prepare:async function unusedPreparation(){assert.fail('No preparation in the descriptor contract.');},
        build:async function unusedBuild(){assert.fail('No build in the descriptor contract.');},
        verify:async function unusedVerification(){assert.fail('No artifact verification in the descriptor contract.');},
        run:async function unusedRun(){assert.fail('No execution in the descriptor contract.');}
    };
    const descriptors=listTargets();
    for(const targetId of ['portable','windows-msix','macos-arm64','macos-x64']){
        descriptors.push(await createNativeTargetAdapter({targetId,nativeBuilder}).describe());
    }
    for(const descriptor of descriptors){
        for(const field of ['platforms','formats']){
            for(const value of descriptor[field]){
                assert.ok(schema.properties[field].items.enum.includes(value),`${descriptor.id}.${field}: ${value}`);
            }
        }
    }
});

test('unpaired native adapters reject plan and build without producing substitute output',async()=>{
    for(const targetId of ['portable','windows-x64','windows-msix','macos-arm64','macos-x64','linux-x64','linux-arm64','android-arm64']){
        const adapter=getTargetAdapter(targetId);
        const status=await adapter.doctor();
        assert.equal(status.status,'pairing-required');
        assert.equal(status.ready,false);
        await assert.rejects(
            adapter.plan({workspaceRoot:'ignored',appId:'ignored'}),
            error=>error?.code==='ARCANE_TARGET_DEFERRED'&&error?.details?.id===targetId
        );
        await assert.rejects(
            adapter.build({workspaceRoot:'ignored',appId:'ignored'}),
            error=>error?.code==='ARCANE_TARGET_DEFERRED'
        );
    }
});

test('unknown targets use a stable unavailable error',()=>{
    assert.throws(
        ()=>getTargetAdapter('not-a-real-target'),
        error=>error?.code==='ARCANE_TARGET_UNAVAILABLE'
    );
});

test('browser target builds, explicitly verifies and serves the selected packaged release',async function browserTargetLifecycle(t){
    useSyntheticTls(t);
    const parent=await temporaryDirectory(t,{prefix:'arcane-browser-target-'});
    const workspaceRoot=path.join(parent,'workspace');
    await createWorkspace({targetPath:workspaceRoot,appId:'target-app'});
    await installSdkPayload(workspaceRoot);
    const adapter=getTargetAdapter('browser');
    const built=await adapter.build({workspaceRoot,appId:'target-app'});
    const releaseRoot=path.join(workspaceRoot,'dist','target-app');
    assert.equal(built.target,'browser');
    assert.equal(built.format,'directory');
    assert.equal(built.release.outputRoot,releaseRoot);
    assert.equal(built.release.manifest.kind,'arcane-app-release');
    assert.equal(built.release.manifest.app.id,'target-app');
    const verified=await adapter.verify({workspaceRoot,appId:'target-app'});
    assert.equal(verified.target,'browser');
    assert.equal(verified.release.verified,true);
    assert.equal(verified.release.outputRoot,releaseRoot);
    assert.deepEqual(verified.release.manifest,built.release.manifest);
    const packagedPage=await readFile(path.join(releaseRoot,'index.html'),'utf8');
    await writeFile(path.join(workspaceRoot,'index.html'),'Changed source remains outside the selected release.\n');
    await writeSyntheticTlsFiles(workspaceRoot);
    const instance=await adapter.run({
        workspaceRoot,
        appId:'target-app',
        host:'127.0.0.1',
        port:0,
        httpPort:0
    });
    t.after(async function closePackagedBrowserTarget(){await instance.close();});
    assert.equal(instance.mode,'packaged');
    assert.equal(instance.protocol,'https:');
    assert.equal(instance.releaseRoot,releaseRoot);
    assert.equal(instance.url,`${instance.origin}/index.html`);
    assert.equal(instance.cleanUrl,instance.url);
    const response=await fetchSyntheticTls(instance.url);
    assert.equal(response.status,200);
    assert.equal(await response.text(),packagedPage);
});

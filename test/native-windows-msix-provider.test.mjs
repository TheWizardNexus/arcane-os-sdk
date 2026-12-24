import assert from 'node:assert/strict';
import {mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {crc32, deflateRawSync, deflateSync, inflateRawSync} from 'node:zlib';
import test from '../src/testing.mjs';
import defaultProvider, {
    arcaneNativeBuilderProvider,
    buildAppxManifestXml,
    createStoreTileAssets,
    createWindowsMsixNativeProvider,
    escapeXml,
    findMakeAppxPath,
    normalizeMsixVersion,
    resolveWindowsStoreMetadata
} from '../src/native/windows-msix-provider.mjs';
import {loadArcaneNativeProvider} from '../src/native-provider-loader.mjs';
import {refreshAppPackageProjection, validateAppDescriptor} from '../src/app-descriptor.mjs';
import {validateAppConfig} from '../src/packager/core.mjs';
import {createNativeTargetRequest} from '../src/cli/main.mjs';
import {ERROR_CODES} from '../src/errors.mjs';

const sdkRoot = fileURLToPath(new URL('../', import.meta.url));
const fixtureDirectory = path.join(sdkRoot, '.arcane', 'windows-msix-fixtures');
const target = {
    target: 'windows-msix',
    platform: 'windows',
    architecture: 'x64',
    format: 'msix',
    signing: 'unsigned-local-test',
    signingProfileId: null
};
const hostFiles = [
    'Arcane.exe',
    'Arcane.exe.config',
    'Microsoft.Web.WebView2.Core.dll',
    'Microsoft.Web.WebView2.WinForms.dll',
    'WebView2Loader.dll',
    'runtime/ArcaneCore.exe',
    'runtime/arcane-core-loader.cjs',
    'runtime/NODE-LICENSE',
    'WEBVIEW2-LICENSE',
    'LICENSE',
    'COMMERCIAL-LICENSE.md',
    'NOTICE'
];

function pngChunk(type, data) {
    const name = Buffer.from(type, 'ascii');
    const chunk = Buffer.alloc(12 + data.length);
    chunk.writeUInt32BE(data.length, 0);
    name.copy(chunk, 4);
    data.copy(chunk, 8);
    chunk.writeUInt32BE(crc32(Buffer.concat([name, data])), 8 + data.length);
    return chunk;
}

function testPng(width = 64, height = 64) {
    const header = Buffer.alloc(13);
    header.writeUInt32BE(width, 0);
    header.writeUInt32BE(height, 4);
    header[8] = 8;
    header[9] = 6;
    const rows = Buffer.alloc(height * (1 + width * 4));
    for (let y = 0; y < height; y++) {
        const rowOffset = y * (1 + width * 4);
        for (let x = 0; x < width; x++) {
            const px = rowOffset + 1 + x * 4;
            rows[px] = 45;
            rows[px + 1] = 120;
            rows[px + 2] = 240;
            rows[px + 3] = 255;
        }
    }
    return Buffer.concat([
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        pngChunk('IHDR', header),
        pngChunk('IDAT', deflateSync(rows)),
        pngChunk('IEND', Buffer.alloc(0))
    ]);
}

function readPngIhdr(buffer) {
    const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    assert.ok(buffer.subarray(0, 8).equals(sig), 'Missing PNG signature.');
    assert.equal(buffer.toString('ascii', 12, 16), 'IHDR');
    return {
        width: buffer.readUInt32BE(16),
        height: buffer.readUInt32BE(20),
        bitDepth: buffer[24],
        colorType: buffer[25]
    };
}

/** Minimal pure-Node ZIP/ZIP64/OPC reader to extract and verify real .msix entries. */
function readZipEntries(zipBuffer) {
    let eocdOffset = -1;
    for (let offset = zipBuffer.length - 22; offset >= Math.max(0, zipBuffer.length - 65557); offset--) {
        if (zipBuffer.readUInt32LE(offset) === 0x06054b50) {
            eocdOffset = offset;
            break;
        }
    }
    assert.ok(eocdOffset >= 0, 'Missing ZIP End of Central Directory record.');
    let entryCount = zipBuffer.readUInt16LE(eocdOffset + 10);
    let cdOffset = zipBuffer.readUInt32LE(eocdOffset + 16);
    if (entryCount === 0xffff || cdOffset === 0xffffffff) {
        const locatorOffset = eocdOffset - 20;
        assert.ok(locatorOffset >= 0 && zipBuffer.readUInt32LE(locatorOffset) === 0x07064b50, 'Missing ZIP64 EOCD locator.');
        const zip64Offset = Number(zipBuffer.readBigUInt64LE(locatorOffset + 8));
        assert.equal(zipBuffer.readUInt32LE(zip64Offset), 0x06064b50, 'Invalid ZIP64 EOCD signature.');
        entryCount = Number(zipBuffer.readBigUInt64LE(zip64Offset + 32));
        cdOffset = Number(zipBuffer.readBigUInt64LE(zip64Offset + 48));
    }
    const entries = new Map();
    let cursor = cdOffset;
    for (let index = 0; index < entryCount; index++) {
        assert.equal(zipBuffer.readUInt32LE(cursor), 0x02014b50, 'Invalid ZIP central directory signature.');
        const method = zipBuffer.readUInt16LE(cursor + 10);
        let compressedSize = zipBuffer.readUInt32LE(cursor + 20);
        const uncompressedSize = zipBuffer.readUInt32LE(cursor + 24);
        const nameLength = zipBuffer.readUInt16LE(cursor + 28);
        const extraLength = zipBuffer.readUInt16LE(cursor + 30);
        const commentLength = zipBuffer.readUInt16LE(cursor + 32);
        let localOffset = zipBuffer.readUInt32LE(cursor + 42);
        const name = zipBuffer.toString('utf8', cursor + 46, cursor + 46 + nameLength);
        const extraStart = cursor + 46 + nameLength;
        let extraCursor = extraStart;
        const extraEnd = extraStart + extraLength;
        while (extraCursor + 4 <= extraEnd) {
            const headerId = zipBuffer.readUInt16LE(extraCursor);
            const fieldSize = zipBuffer.readUInt16LE(extraCursor + 2);
            if (headerId === 0x0001) {
                let zCursor = extraCursor + 4;
                if (uncompressedSize === 0xffffffff) zCursor += 8;
                if (compressedSize === 0xffffffff) {
                    compressedSize = Number(zipBuffer.readBigUInt64LE(zCursor));
                    zCursor += 8;
                }
                if (localOffset === 0xffffffff) {
                    localOffset = Number(zipBuffer.readBigUInt64LE(zCursor));
                }
                break;
            }
            extraCursor += 4 + fieldSize;
        }
        cursor += 46 + nameLength + extraLength + commentLength;

        assert.equal(zipBuffer.readUInt32LE(localOffset), 0x04034b50, `Invalid local header for ${name}.`);
        const localNameLen = zipBuffer.readUInt16LE(localOffset + 26);
        const localExtraLen = zipBuffer.readUInt16LE(localOffset + 28);
        const dataStart = localOffset + 30 + localNameLen + localExtraLen;
        const raw = zipBuffer.subarray(dataStart, dataStart + compressedSize);
        let data;
        if (method === 0) data = Buffer.from(raw);
        else if (method === 8) data = inflateRawSync(raw);
        else assert.fail(`Unsupported ZIP compression method ${method} for ${name}.`);
        entries.set(name, data);
        try {
            const decoded = decodeURIComponent(name);
            if (decoded !== name) entries.set(decoded, data);
        } catch {
            // Retain raw OPC entry name when not percent-encoded.
        }
    }
    return entries;
}

async function writeContents(root, contents) {
    for (const [relative, content] of contents) {
        const destination = path.join(root, relative);
        await mkdir(path.dirname(destination), {recursive: true});
        await writeFile(destination, content);
    }
}

async function collectDirectoryFiles(directory, prefix = '') {
    const collected = new Map();
    const entries = await readdir(directory, {withFileTypes: true});
    entries.sort((left, right) => left.name.localeCompare(right.name, 'en'));
    for (const entry of entries) {
        const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
        const fullPath = path.join(directory, entry.name);
        if (entry.isDirectory()) {
            for (const [childRelative, content] of await collectDirectoryFiles(fullPath, relative)) {
                collected.set(childRelative, content);
            }
        } else if (entry.isFile()) {
            collected.set(relative, await readFile(fullPath));
        }
    }
    return collected;
}

/** Build a valid minimal ZIP archive buffer in pure Node for hermetic packer stub tests. */
function createMinimalZipBuffer(entries) {
    const localChunks = [];
    const centralChunks = [];
    let offset = 0;

    for (const [rawName, rawContent] of entries) {
        const name = rawName.split(path.sep).join('/');
        const nameBuffer = Buffer.from(name, 'utf8');
        const data = Buffer.isBuffer(rawContent) ? rawContent : Buffer.from(rawContent);
        const compressed = deflateRawSync(data);
        const checksum = crc32(data) >>> 0;

        const local = Buffer.alloc(30 + nameBuffer.length);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);
        local.writeUInt16LE(0, 6);
        local.writeUInt16LE(8, 8);
        local.writeUInt16LE(0, 10);
        local.writeUInt16LE(0, 12);
        local.writeUInt32LE(checksum, 14);
        local.writeUInt32LE(compressed.length, 18);
        local.writeUInt32LE(data.length, 22);
        local.writeUInt16LE(nameBuffer.length, 26);
        local.writeUInt16LE(0, 28);
        nameBuffer.copy(local, 30);

        localChunks.push(local, compressed);

        const central = Buffer.alloc(46 + nameBuffer.length);
        central.writeUInt32LE(0x02014b50, 0);
        central.writeUInt16LE(20, 4);
        central.writeUInt16LE(20, 6);
        central.writeUInt16LE(0, 8);
        central.writeUInt16LE(8, 10);
        central.writeUInt16LE(0, 12);
        central.writeUInt16LE(0, 14);
        central.writeUInt32LE(checksum, 16);
        central.writeUInt32LE(compressed.length, 20);
        central.writeUInt32LE(data.length, 24);
        central.writeUInt16LE(nameBuffer.length, 28);
        central.writeUInt16LE(0, 30);
        central.writeUInt16LE(0, 32);
        central.writeUInt16LE(0, 34);
        central.writeUInt16LE(0, 36);
        central.writeUInt32LE(0, 38);
        central.writeUInt32LE(offset, 42);
        nameBuffer.copy(central, 46);
        centralChunks.push(central);

        offset += local.length + compressed.length;
    }

    const centralDirectory = Buffer.concat(centralChunks);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(centralChunks.length, 8);
    eocd.writeUInt16LE(centralChunks.length, 10);
    eocd.writeUInt32LE(centralDirectory.length, 12);
    eocd.writeUInt32LE(offset, 16);
    eocd.writeUInt16LE(0, 20);

    return Buffer.concat([...localChunks, centralDirectory, eocd]);
}

async function assertMsixArtifact({provider, fixture, artifact, events}) {
    const expectedMsix = path.join(fixture.outputRoot, 'moon-cheese-hotline-1.2.3.0-windows-x64.msix');
    assert.equal(artifact.msixPath, expectedMsix);
    assert.equal(artifact.target.msixPath, expectedMsix);
    assert.equal(artifact.manifest.kind, 'arcane-windows-msix-native');
    assert.equal(artifact.store.partnerCenterConfigured, true);
    assert.equal(artifact.store.version, '1.2.3.0');
    assert.ok(events.some(event => event.type === 'native.payload.completed' && event.target === 'windows-msix'));

    const msixStat = await stat(expectedMsix);
    assert.ok(msixStat.isFile() && msixStat.size > 0, 'Generated .msix file must be non-empty.');

    const zipBuffer = await readFile(expectedMsix);
    assert.deepEqual([...zipBuffer.subarray(0, 4)], [0x50, 0x4b, 0x03, 0x04]);

    const entries = readZipEntries(zipBuffer);
    assert.ok(entries.has('AppxManifest.xml'), 'MSIX must contain AppxManifest.xml.');
    assert.ok(entries.has('AppxBlockMap.xml'), 'MSIX must contain AppxBlockMap.xml.');
    assert.ok(entries.has('[Content_Types].xml'), 'MSIX must contain [Content_Types].xml.');

    const manifestXml = entries.get('AppxManifest.xml').toString('utf8');
    assert.match(manifestXml, /Name="TheWizardNexus\.MoonCheese"/u);
    assert.match(manifestXml, /Publisher="CN=12345678-1234-1234-1234-123456789012"/u);
    assert.match(manifestXml, /Version="1\.2\.3\.0"/u);
    assert.match(manifestXml, /Executable="Moon &amp; Cheese _Store_\.exe"/u);
    assert.match(manifestXml, /<rescap:Capability Name="runFullTrust" \/>/u);

    for (const [assetPath, [width, height]] of [
        ['Assets/Square44x44Logo.png', [44, 44]],
        ['Assets/Square150x150Logo.png', [150, 150]],
        ['Assets/StoreLogo.png', [50, 50]],
        ['Assets/Wide310x150Logo.png', [310, 150]]
    ]) {
        assert.ok(entries.has(assetPath), `MSIX must contain ${assetPath}.`);
        const ihdr = readPngIhdr(entries.get(assetPath));
        assert.equal(ihdr.width, width, assetPath);
        assert.equal(ihdr.height, height, assetPath);
    }

    assert.ok(entries.has('Moon & Cheese _Store_.exe'), 'MSIX must contain executable payload.');
    assert.ok(entries.get('Moon & Cheese _Store_.exe').length > 0);
    assert.ok(entries.has('app/index.html'), 'MSIX must contain packaged app/index.html.');
    assert.ok(entries.has('arcane-native.json'), 'MSIX must contain arcane-native.json.');

    const verified = await provider.verify({artifact, targetRequest: target});
    assert.equal(verified.target, 'windows-msix');
    assert.equal(verified.msix, true);
    assert.equal(verified.executable, false);
    assert.equal(verified.msixPath, expectedMsix);
}

async function createFixture(t, {iconPath = 'img/icon.png', iconContent = testPng(), displayName = 'Moon Cheese Hotline'} = {}) {
    await mkdir(fixtureDirectory, {recursive: true});
    const root = await mkdtemp(path.join(fixtureDirectory, 'case-'));
    async function cleanup() {
        const relative = path.relative(fixtureDirectory, root);
        assert.ok(relative && !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`));
        await rm(root, {recursive: true, force: true});
    }
    t.after(cleanup);
    const hostDirectory = path.join(root, 'selected-host');
    const appReleaseRoot = path.join(root, 'selected-app');
    const outputRoot = path.join(root, 'native-output');
    const contents = new Map([
        ['index.html', Buffer.from('<!doctype html><main>Moon Cheese Store App</main>\n')],
        [iconPath, iconContent],
        ['runtime/sdk/event-manager.mjs', Buffer.from('export const events = {label: "fixture"};\n')],
        ['services/cheese.mjs', Buffer.from('export default function createCheese() { return {name: "cheese", methods: {}}; }\n')]
    ]);
    const assets = new Map(hostFiles.map(relative => [
        relative,
        Buffer.from(`Synthetic host file ${relative}\n`)
    ]));
    await writeContents(hostDirectory, assets);
    await writeContents(appReleaseRoot, contents);
    const appDescriptor = {
        id: 'moon-cheese-hotline',
        displayName,
        description: 'Moon Cheese Store app & "fresh" <quotes>.',
        version: '1.2.3',
        publisher: {id: 'wizard-nexus', name: 'The Wizard Nexus'},
        package: {entry: 'index.html', strategy: 'static', include: ['index.html', iconPath], exclude: [], shared: ['browser-runtime']},
        native: {
            type: 'app',
            icon: iconPath,
            order: 100,
            bundledApps: [],
            services: [{module: 'services/cheese.mjs', options: {}}]
        },
        requirements: {arcaneProtocol: 'arcane/1', minimumCoreVersion: '0.8.12', features: []},
        targets: ['browser', 'windows-msix']
    };
    const release = {
        files: [...contents.keys()],
        manifest: {app: {entry: 'index.html', start: './index.html'}}
    };
    return {
        root,
        hostDirectory,
        appReleaseRoot,
        outputRoot,
        contents,
        assets,
        cleanup,
        request: {
            appDescriptor,
            appReleaseRoot,
            release,
            dependencies: [],
            minimumCoreVersion: '0.8.12',
            protectedRoots: [],
            outputRoot,
            targetRequest: {...target}
        }
    };
}

test('normalizeMsixVersion enforces strict 4-part major.minor.build.0 Store format', () => {
    assert.equal(normalizeMsixVersion('1.2.3'), '1.2.3.0');
    assert.equal(normalizeMsixVersion('1.2.3.9'), '1.2.3.0');
    assert.equal(normalizeMsixVersion('2.4.8-beta.1+build.42'), '2.4.8.0');
    assert.equal(normalizeMsixVersion('0.1.0'), '0.1.0.0');
    assert.equal(normalizeMsixVersion('65535.65535.65535.0'), '65535.65535.65535.0');

    for (const invalid of ['', '   ', '1.2', '65536.0.0', '01.2.3', 'abc']) {
        assert.throws(() => normalizeMsixVersion(invalid), {code: ERROR_CODES.usage});
    }
});

test('escapeXml and buildAppxManifestXml escape special characters and reject control characters', () => {
    assert.equal(escapeXml(`A & B <C> "D" 'E'`), 'A &amp; B &lt;C&gt; &quot;D&quot; &apos;E&apos;');
    assert.throws(() => escapeXml('bad\u0007bell'), {code: ERROR_CODES.usage});

    const store = resolveWindowsStoreMetadata({
        appDescriptor: {
            id: 'cheese-app',
            displayName: 'Cheese & <Crackers> "Deluxe"',
            description: `Fresh 'cheese' & <more>`,
            version: '2.5.1',
            publisher: {id: 'wizard-nexus', name: 'Wizard & Nexus <LLC>'}
        },
        windowsStore: {
            identityName: 'WizardNexus.CheeseApp',
            publisher: 'CN=Wizard & Nexus "Team"'
        }
    });
    assert.equal(store.partnerCenterConfigured, true);
    assert.deepEqual(store.placeholders, []);
    assert.deepEqual(store.warnings, []);
    assert.equal(store.version, '2.5.1.0');

    const xml = buildAppxManifestXml(store, 'Cheese & <Crackers>.exe');
    assert.match(xml, /Name="WizardNexus\.CheeseApp"/u);
    assert.match(xml, /Publisher="CN=Wizard &amp; Nexus &quot;Team&quot;"/u);
    assert.match(xml, /Version="2\.5\.1\.0"/u);
    assert.match(xml, /ProcessorArchitecture="x64"/u);
    assert.match(xml, /<DisplayName>Cheese &amp; &lt;Crackers&gt; &quot;Deluxe&quot;<\/DisplayName>/u);
    assert.match(xml, /<PublisherDisplayName>Wizard &amp; Nexus &lt;LLC&gt;<\/PublisherDisplayName>/u);
    assert.match(xml, /Executable="Cheese &amp; &lt;Crackers&gt;\.exe"/u);
    assert.match(xml, /Description="Fresh &apos;cheese&apos; &amp; &lt;more&gt;"/u);
    assert.match(xml, /MinVersion="10\.0\.19041\.0"/u);
    assert.match(xml, /MaxVersionTested="10\.0\.26100\.0"/u);
    assert.match(xml, /<rescap:Capability Name="runFullTrust" \/>/u);
    assert.doesNotMatch(xml, /<uap:VisualElements[^>]*<[^/]/u);
});

test('createStoreTileAssets generates valid PNGs with exact Store dimensions from PNG and SVG fallback', async () => {
    const fromPng = await createStoreTileAssets({iconBuffer: testPng(128, 128), iconExtension: '.png'});
    assert.equal(fromPng.usedFallback, false);
    const expectedDims = {
        'Assets/Square44x44Logo.png': [44, 44],
        'Assets/Square150x150Logo.png': [150, 150],
        'Assets/StoreLogo.png': [50, 50],
        'Assets/Wide310x150Logo.png': [310, 150]
    };
    for (const [assetPath, [width, height]] of Object.entries(expectedDims)) {
        const buffer = fromPng.assets.get(assetPath);
        assert.ok(buffer && buffer.length > 0, `Missing ${assetPath}`);
        const ihdr = readPngIhdr(buffer);
        assert.equal(ihdr.width, width, assetPath);
        assert.equal(ihdr.height, height, assetPath);
        assert.equal(ihdr.bitDepth, 8, assetPath);
        assert.equal(ihdr.colorType, 6, assetPath);
    }

    const fromSvg = await createStoreTileAssets({
        iconBuffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><circle r="10"/></svg>'),
        iconExtension: '.svg'
    });
    assert.equal(fromSvg.usedFallback, true);
    assert.match(fromSvg.fallbackReason, /\.svg/u);
    for (const [assetPath, [width, height]] of Object.entries(expectedDims)) {
        const ihdr = readPngIhdr(fromSvg.assets.get(assetPath));
        assert.equal(ihdr.width, width, assetPath);
        assert.equal(ihdr.height, height, assetPath);
    }
});

test('resolveWindowsStoreMetadata flags Partner Center placeholders clearly without blocking local builds', () => {
    const metadata = resolveWindowsStoreMetadata({
        appDescriptor: {id: 'my-demo', displayName: 'My Demo', version: '1.0.0'}
    });
    assert.equal(metadata.partnerCenterConfigured, false);
    assert.deepEqual(metadata.placeholders, ['identityName', 'publisher']);
    assert.equal(metadata.publisher, 'CN=00000000-0000-0000-0000-000000000000');
    assert.equal(metadata.version, '1.0.0.0');
    assert.equal(metadata.warnings.length, 1);
    assert.match(metadata.warnings[0], /placeholder/iu);
});

test('arcane-package.json windowsStore validates cleanly and survives descriptor projection refresh', async t => {
    await mkdir(fixtureDirectory, {recursive: true});
    const workspaceRoot = await mkdtemp(path.join(fixtureDirectory, 'msix-proj-'));
    t.after(() => rm(workspaceRoot, {recursive: true, force: true}));
    const appId = 'store-demo';
    await writeFile(path.join(workspaceRoot, 'arcane-packager.json'), JSON.stringify({
        schemaVersion: 1,
        appsRoot: '.',
        distRoot: 'dist',
        sharedPayloads: {'browser-runtime': []}
    }));
    const descriptor = {
        schemaVersion: 2,
        id: appId,
        displayName: 'Store Demo',
        description: 'Store Demo application.',
        version: '1.2.3',
        publisher: {id: 'wizard-nexus', name: 'The Wizard Nexus'},
        package: {entry: 'index.html', strategy: 'static', include: ['index.html', 'img/icon.png'], exclude: [], shared: ['browser-runtime']},
        native: {type: 'app', icon: 'img/icon.png', order: 100, bundledApps: []},
        requirements: {arcaneProtocol: 'arcane/1', minimumCoreVersion: '0.8.12', features: []},
        targets: ['browser', 'windows-msix']
    };
    const windowsStore = {
        identityName: 'TheWizardNexus.StoreDemo',
        publisher: 'CN=11111111-2222-3333-4444-555555555555',
        publisherDisplayName: 'The Wizard Nexus',
        applicationId: 'StoreDemoApp'
    };
    await writeFile(path.join(workspaceRoot, 'arcane-app.json'), JSON.stringify(descriptor, null, 2));
    await writeFile(path.join(workspaceRoot, 'arcane-package.json'), JSON.stringify({
        schemaVersion: 1,
        id: appId,
        displayName: 'Store Demo',
        version: '1.2.3',
        entry: 'index.html',
        strategy: 'static',
        include: ['index.html', 'img/icon.png'],
        exclude: [],
        shared: ['browser-runtime'],
        windowsStore
    }, null, 2));
    const validated = validateAppConfig(
        JSON.parse(await readFile(path.join(workspaceRoot, 'arcane-package.json'), 'utf8')),
        appId,
        {appsRoot: '.', sharedPayloads: {'browser-runtime': []}}
    );
    assert.deepEqual(validated.windowsStore, windowsStore);

    descriptor.displayName = 'Store Demo Updated';
    await writeFile(path.join(workspaceRoot, 'arcane-app.json'), JSON.stringify(descriptor, null, 2));
    const refreshed = await refreshAppPackageProjection({workspaceRoot, appId});
    assert.deepEqual(refreshed, {updated: true});
    const updatedPackage = JSON.parse(await readFile(path.join(workspaceRoot, 'arcane-package.json'), 'utf8'));
    assert.equal(updatedPackage.displayName, 'Store Demo Updated');
    assert.deepEqual(updatedPackage.windowsStore, windowsStore);
    assert.ok(validateAppDescriptor(descriptor, {appId}));
});

test('findMakeAppxPath honors ARCANE_MAKEAPPX_PATH and picks highest Windows SDK version', async t => {
    await mkdir(fixtureDirectory, {recursive: true});
    const root = await mkdtemp(path.join(fixtureDirectory, 'msix-find-'));
    t.after(() => rm(root, {recursive: true, force: true}));

    const kitsRoot = path.join(root, 'ProgramFilesX86', 'Windows Kits', '10', 'bin');
    const oldExe = path.join(kitsRoot, '10.0.19041.0', 'x64', 'makeappx.exe');
    const newExe = path.join(kitsRoot, '10.0.26100.0', 'x64', 'makeappx.exe');
    const customExe = path.join(root, 'custom', 'makeappx.exe');
    await writeContents(root, new Map([
        ['ProgramFilesX86/Windows Kits/10/bin/10.0.19041.0/x64/makeappx.exe', 'old'],
        ['ProgramFilesX86/Windows Kits/10/bin/10.0.26100.0/x64/makeappx.exe', 'new'],
        ['custom/makeappx.exe', 'custom']
    ]));

    const discovered = await findMakeAppxPath({
        platform: 'win32',
        env: {'ProgramFiles(x86)': path.join(root, 'ProgramFilesX86')}
    });
    assert.equal(discovered.exists, true);
    assert.equal(discovered.source, 'windows-sdk');
    assert.equal(discovered.sdkVersion, '10.0.26100.0');
    assert.equal(discovered.path, newExe);
    assert.notEqual(discovered.path, oldExe);

    const overridden = await findMakeAppxPath({
        platform: 'linux',
        env: {ARCANE_MAKEAPPX_PATH: customExe}
    });
    assert.equal(overridden.exists, true);
    assert.equal(overridden.source, 'env');
    assert.equal(overridden.path, customExe);

    const missingOnWin = await findMakeAppxPath({
        platform: 'win32',
        env: {'ProgramFiles(x86)': path.join(root, 'EmptyProgramFiles')}
    });
    assert.deepEqual(missingOnWin, {path: null, source: 'not-found', exists: false});

    const missingOnLinux = await findMakeAppxPath({platform: 'linux', env: {}});
    assert.deepEqual(missingOnLinux, {path: null, source: 'unsupported-platform', exists: false});
});

test('windows-msix provider loads via loadArcaneNativeProvider, runs doctor, and rejects direct run()', async t => {
    const fixture = await createFixture(t);
    const loaded = await loadArcaneNativeProvider({target: 'windows-msix'});
    assert.equal(loaded.providerSource, 'sdk-package');
    assert.equal(loaded.nativeBuilder, arcaneNativeBuilderProvider);
    assert.equal(defaultProvider, arcaneNativeBuilderProvider);

    assert.deepEqual(createNativeTargetRequest({target: 'windows-msix'}), {
        target: 'windows-msix',
        platform: 'windows',
        architecture: 'x64',
        format: 'msix',
        signing: {mode: 'unsigned-local-test', profileId: null}
    });

    const provider = createWindowsMsixNativeProvider({hostDirectory: fixture.hostDirectory});
    assert.deepEqual(await provider.describe(), {
        protocol: 'arcane-native-builder/1',
        id: 'arcane-sdk-windows-msix',
        targets: ['windows-msix'],
        executable: false,
        serviceConfiguration: 'explicit release module factories'
    });

    const detected = await findMakeAppxPath();
    const expectedMissingReason = process.platform === 'win32'
        ? 'makeappx.exe (Windows 10/11 SDK)'
        : 'windows-host-os (makeappx.exe requires Windows)';
    const doctor = await provider.doctor({
        targetRequest: target,
        appDescriptor: fixture.request.appDescriptor
    });
    assert.equal(doctor.target, 'windows-msix');
    assert.equal(doctor.msix, true);
    assert.equal(doctor.store.partnerCenterConfigured, false);
    assert.deepEqual(doctor.store.placeholders, ['identityName', 'publisher']);
    assert.ok(doctor.warnings.length >= 1);
    assert.equal(doctor.makeappxSource, detected.source);
    if (detected.exists) {
        assert.equal(doctor.ready, true);
        assert.equal(doctor.makeappxPath, detected.path);
        assert.deepEqual(doctor.missing, []);
    } else {
        assert.equal(doctor.ready, false);
        assert.equal(doctor.makeappxPath, null);
        assert.deepEqual(doctor.missing, [expectedMissingReason]);
    }

    const missingExe = path.join(fixture.root, 'missing-sdk', 'makeappx.exe');
    const missingProvider = createWindowsMsixNativeProvider({
        hostDirectory: fixture.hostDirectory,
        makeappxPath: missingExe
    });
    const missingDoctor = await missingProvider.doctor({
        targetRequest: target,
        appDescriptor: fixture.request.appDescriptor
    });
    assert.equal(missingDoctor.ready, false);
    assert.equal(missingDoctor.makeappxPath, null);
    assert.equal(missingDoctor.makeappxSource, 'option');
    assert.deepEqual(missingDoctor.missing, [expectedMissingReason]);
    await assert.rejects(
        () => missingProvider.build(fixture.request),
        {code: ERROR_CODES.prerequisiteMissing}
    );

    const stubExe = path.join(fixture.root, 'stub-sdk', 'makeappx.exe');
    await writeContents(fixture.root, new Map([['stub-sdk/makeappx.exe', 'stub']]));
    const presentProvider = createWindowsMsixNativeProvider({
        hostDirectory: fixture.hostDirectory,
        makeappxPath: stubExe
    });
    const presentDoctor = await presentProvider.doctor({
        targetRequest: target,
        appDescriptor: fixture.request.appDescriptor
    });
    assert.equal(presentDoctor.ready, true);
    assert.equal(presentDoctor.makeappxPath, stubExe);
    assert.equal(presentDoctor.makeappxSource, 'option');
    assert.deepEqual(presentDoctor.missing, []);
    const prepared = await presentProvider.prepare({targetRequest: target});
    assert.equal(prepared.makeappxPath, stubExe);

    await assert.rejects(() => provider.run({targetRequest: target}), {code: ERROR_CODES.nativeRunUnsupported});
    await fixture.cleanup();
});

test('windows-msix provider stages Store assets, AppxManifest.xml, and packs .msix via packer runner on all hosts', async t => {
    const fixture = await createFixture(t, {displayName: 'Moon & Cheese <Store>'});
    const stubMakeAppx = path.join(fixture.root, 'tools', 'makeappx.exe');
    await writeContents(fixture.root, new Map([['tools/makeappx.exe', 'stub']]));

    const packerCalls = [];
    const provider = createWindowsMsixNativeProvider({
        hostDirectory: fixture.hostDirectory,
        makeappxPath: stubMakeAppx,
        async runProcess(command, args, options) {
            packerCalls.push({command, args, cwd: options?.cwd});
            assert.equal(command, stubMakeAppx);
            assert.equal(args[0], 'pack');
            assert.equal(args[1], '/o');
            assert.equal(args[2], '/h');
            assert.equal(args[3], 'SHA256');
            assert.equal(args[4], '/d');
            assert.equal(args[6], '/p');

            const stagedDir = args[5];
            const outMsix = args[7];
            const stagedEntries = await collectDirectoryFiles(stagedDir);
            stagedEntries.set('AppxBlockMap.xml', Buffer.from('<?xml version="1.0" encoding="utf-8"?><BlockMap/>'));
            stagedEntries.set('[Content_Types].xml', Buffer.from('<?xml version="1.0" encoding="utf-8"?><Types/>'));
            await writeFile(outMsix, createMinimalZipBuffer(stagedEntries));
            return {command, args, cwd: options?.cwd, code: 0, signal: null, stdout: 'Succeeded.', stderr: ''};
        }
    });

    const events = [];
    const artifact = await provider.build({
        ...fixture.request,
        windowsStore: {
            identityName: 'TheWizardNexus.MoonCheese',
            publisher: 'CN=12345678-1234-1234-1234-123456789012',
            publisherDisplayName: 'Wizard & Nexus'
        },
        onEvent: event => events.push(event)
    });

    assert.equal(packerCalls.length, 1);
    await assertMsixArtifact({provider, fixture, artifact, events});
    await fixture.cleanup();
});

test('windows-msix provider builds a real non-empty .msix package via Windows Kits makeappx.exe when installed', async t => {
    const makeappx = await findMakeAppxPath();
    const fixture = await createFixture(t, {displayName: 'Moon & Cheese <Store>'});
    if (process.platform !== 'win32' || !makeappx.exists) {
        const provider = createWindowsMsixNativeProvider({hostDirectory: fixture.hostDirectory});
        await assert.rejects(
            () => provider.build(fixture.request),
            {code: ERROR_CODES.prerequisiteMissing}
        );
        await fixture.cleanup();
        return;
    }

    const provider = createWindowsMsixNativeProvider({
        hostDirectory: fixture.hostDirectory,
        makeappxPath: makeappx.path
    });
    const events = [];
    const artifact = await provider.build({
        ...fixture.request,
        windowsStore: {
            identityName: 'TheWizardNexus.MoonCheese',
            publisher: 'CN=12345678-1234-1234-1234-123456789012',
            publisherDisplayName: 'Wizard & Nexus'
        },
        onEvent: event => events.push(event)
    });

    await assertMsixArtifact({provider, fixture, artifact, events});
    await fixture.cleanup();
});

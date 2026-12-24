import assert from 'node:assert/strict';
import {mkdir, readFile, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import test from '../src/testing.mjs';
import {ERROR_CODES} from '../src/errors.mjs';
import {
    assertSigningPolicy,
    buildSigningExecutionPlan,
    createSigningManifest,
    DEFAULT_TIMESTAMP_URLS,
    discoverSigningToolchain,
    executeSigningPlan,
    generateSigningKeyPair,
    SIGNING_MANIFEST_FILENAME,
    SIGNING_PROTOCOL,
    SIGNING_SIGNATURE_FILENAME,
    validateTimestampServerUrl,
    verifySignedDirectory,
    writeSignedReleaseFiles
} from '../src/signing/artifact-signing.mjs';
import {repositoryRoot, runCli, temporaryDirectory} from './helpers.mjs';

async function createSampleArcaneApp(rootDir) {
    await mkdir(path.join(rootDir, 'runtime'), {recursive: true});
    await writeFile(path.join(rootDir, 'arcane-app.json'), JSON.stringify({
        schemaVersion: 2,
        id: 'sample-arcane-app',
        version: '1.2.3',
        publisher: {id: 'thewizardnexus', name: 'The Wizard Nexus'}
    }, null, 2));
    await writeFile(path.join(rootDir, 'SampleApp.exe'), Buffer.from('MZ-stub-app-binary'));
    await writeFile(path.join(rootDir, 'runtime', 'ArcaneCore.exe'), Buffer.from('MZ-stub-core-binary'));
    await writeFile(path.join(rootDir, 'index.html'), '<!doctype html><title>Sample</title>\n');
}

async function createSampleRoshiMcp(rootDir) {
    await mkdir(path.join(rootDir, '.claude-plugin'), {recursive: true});
    await mkdir(path.join(rootDir, 'scripts'), {recursive: true});
    await writeFile(path.join(rootDir, '.claude-plugin', 'plugin.json'), JSON.stringify({
        name: 'roshi-sample-mcp',
        version: '0.4.2',
        author: {name: 'The Wizard Nexus'}
    }, null, 2));
    await writeFile(path.join(rootDir, 'server.py'), 'print("ok")\n');
    await writeFile(path.join(rootDir, 'scripts', 'setup.ps1'), 'Write-Output "ok"\n');
    await writeFile(path.join(rootDir, 'scripts', 'helper.exe'), Buffer.from('MZ-stub-helper'));
}

test('shared artifact signing signs, verifies, and detects tampering for both Arcane OS Apps and Roshi MCPs', async t => {
    const tmp = await temporaryDirectory(t, {prefix: 'arcane-signing-e2e-'});
    const appDir = path.join(tmp, 'app');
    const mcpDir = path.join(tmp, 'mcp');
    await createSampleArcaneApp(appDir);
    await createSampleRoshiMcp(mcpDir);

    const releaseKey = generateSigningKeyPair();
    const otherKey = generateSigningKeyPair();

    // 1. Sign & verify Arcane OS App in production mode
    const appSigned = await writeSignedReleaseFiles({
        rootDir: appDir,
        signingMode: 'production',
        provider: 'ed25519-manifest',
        privateKeyPem: releaseKey.privateKeyPem
    });
    assert.equal(appSigned.manifest.protocol, SIGNING_PROTOCOL);
    assert.equal(appSigned.manifest.targetKind, 'arcane-app');
    assert.equal(appSigned.manifest.artifactId, 'sample-arcane-app');
    assert.equal(appSigned.manifest.artifactVersion, '1.2.3');
    assert.equal(appSigned.manifest.nativeSignableCount, 2);

    const appVerified = await verifySignedDirectory({
        rootDir: appDir,
        publicKeyPem: releaseKey.publicKeyPem,
        allowedModes: ['production'],
        expectedTargetKind: 'arcane-app'
    });
    assert.equal(appVerified.ok, true, `Expected app verify pass: ${JSON.stringify(appVerified)}`);
    assert.equal(appVerified.signatureVerified, true);

    // 2. Sign & verify Roshi MCP in development mode, and verify production mode guard rejects it
    const mcpSigned = await writeSignedReleaseFiles({
        rootDir: mcpDir,
        signingMode: 'development',
        provider: 'ed25519-manifest',
        privateKeyPem: releaseKey.privateKeyPem
    });
    assert.equal(mcpSigned.manifest.targetKind, 'roshi-mcp');
    assert.equal(mcpSigned.manifest.artifactId, 'roshi-sample-mcp');
    assert.equal(mcpSigned.manifest.nativeSignableCount, 2); // setup.ps1 + helper.exe

    const mcpDevOk = await verifySignedDirectory({
        rootDir: mcpDir,
        publicKeyPem: releaseKey.publicKeyPem,
        allowedModes: ['development'],
        expectedTargetKind: 'roshi-mcp'
    });
    assert.equal(mcpDevOk.ok, true);

    const mcpProdRejected = await verifySignedDirectory({
        rootDir: mcpDir,
        publicKeyPem: releaseKey.publicKeyPem,
        allowedModes: ['production']
    });
    assert.equal(mcpProdRejected.ok, false);
    assert.ok(mcpProdRejected.errors.some(e => /not permitted/u.test(e)));

    // 3. Wrong public key fails closed
    const wrongKey = await verifySignedDirectory({
        rootDir: appDir,
        publicKeyPem: otherKey.publicKeyPem,
        allowedModes: ['production']
    });
    assert.equal(wrongKey.ok, false);
    assert.equal(wrongKey.signatureVerified, false);

    // 4. Unexpected extra file fails closed
    const roguePath = path.join(appDir, 'injected.dll');
    await writeFile(roguePath, Buffer.from('bad'));
    const extraCheck = await verifySignedDirectory({
        rootDir: appDir,
        publicKeyPem: releaseKey.publicKeyPem,
        allowedModes: ['production']
    });
    assert.equal(extraCheck.ok, false);
    assert.deepEqual(extraCheck.unexpectedFiles, ['injected.dll']);
    await rm(roguePath);

    // 5. Single-byte file modification fails closed
    await writeFile(path.join(appDir, 'index.html'), '<!doctype html><title>Tampered</title>\n');
    const modCheck = await verifySignedDirectory({
        rootDir: appDir,
        publicKeyPem: releaseKey.publicKeyPem,
        allowedModes: ['production']
    });
    assert.equal(modCheck.ok, false);
    assert.equal(modCheck.modifiedFiles.length, 1);
    assert.equal(modCheck.modifiedFiles[0].path, 'index.html');

    // 6. Missing file fails closed
    await rm(path.join(appDir, 'SampleApp.exe'));
    const missCheck = await verifySignedDirectory({
        rootDir: appDir,
        publicKeyPem: releaseKey.publicKeyPem,
        allowedModes: ['production']
    });
    assert.equal(missCheck.ok, false);
    assert.deepEqual(missCheck.missingFiles, ['SampleApp.exe']);
});

test('signing policy enforces strict production gates and SSRF-safe HTTPS timestamp URLs', () => {
    assert.equal(validateTimestampServerUrl(DEFAULT_TIMESTAMP_URLS.digicert).valid, true);
    assert.equal(validateTimestampServerUrl('http://timestamp.digicert.com').valid, false);
    assert.equal(validateTimestampServerUrl('https://user:pass@timestamp.digicert.com').valid, false);
    assert.equal(validateTimestampServerUrl('https://localhost/tsa').valid, false);
    assert.equal(validateTimestampServerUrl('https://roshi.servers.local/tsa').valid, false);
    assert.equal(validateTimestampServerUrl('https://127.0.0.1/tsa').valid, false);
    assert.equal(validateTimestampServerUrl('https://169.254.169.254/latest/meta-data/').valid, false);
    assert.equal(validateTimestampServerUrl('https://10.0.0.5/tsa').valid, false);
    assert.equal(validateTimestampServerUrl('https://[::1]/tsa').valid, false);

    assert.throws(
        () => assertSigningPolicy({signingMode: 'production', provider: 'signtool-authenticode', selfSigned: true, timestampUrl: DEFAULT_TIMESTAMP_URLS.digicert}),
        err => err.code === ERROR_CODES.policyDenied
    );
    assert.throws(
        () => assertSigningPolicy({signingMode: 'production', provider: 'manifest-only'}),
        err => err.code === ERROR_CODES.policyDenied
    );
    assert.throws(
        () => assertSigningPolicy({signingMode: 'production', provider: 'signtool-authenticode', timestampUrl: null}),
        err => err.code === ERROR_CODES.policyDenied
    );
    assert.throws(
        () => assertSigningPolicy({signingMode: 'production', provider: 'signtool-authenticode', timestampUrl: 'http://timestamp.digicert.com'}),
        err => err.code === ERROR_CODES.policyDenied
    );
});

test('native OS signing plans cover Windows signtool.exe, macOS codesign, and Linux GPG with dry-run & runner execution', async t => {
    const tmp = await temporaryDirectory(t, {prefix: 'arcane-signing-plan-'});
    const appDir = path.join(tmp, 'winapp');
    await createSampleArcaneApp(appDir);

    const thumbprint = '0123456789abcdef0123456789abcdef01234567';
    const winPlan = await buildSigningExecutionPlan({
        rootDir: appDir,
        signingMode: 'production',
        provider: 'signtool-authenticode',
        timestampUrl: DEFAULT_TIMESTAMP_URLS.digicert,
        certThumbprint: thumbprint,
        signtoolPath: 'C:\\WindowsKits\\signtool.exe'
    });
    assert.equal(winPlan.targetKind, 'arcane-app');
    assert.equal(winPlan.steps.length, 4); // 2 binaries * (sign + verify)
    assert.equal(winPlan.steps[0].kind, 'windows-signtool-sign');
    assert.ok(winPlan.steps[0].args.includes('/sha1'));
    assert.ok(winPlan.steps[0].args.includes(thumbprint.toUpperCase()));
    assert.ok(winPlan.steps[0].args.includes('/tr'));
    assert.equal(winPlan.steps[1].kind, 'windows-signtool-verify');

    const dry = await executeSigningPlan(winPlan, {dryRun: true});
    assert.equal(dry.ok, true);
    assert.equal(dry.results.every(r => r.status === 'dry-run'), true);

    const invoked = [];
    const live = await executeSigningPlan(winPlan, {
        dryRun: false,
        runner: async (exe, args) => {
            invoked.push({exe, args});
            return {code: 0};
        }
    });
    assert.equal(live.ok, true);
    assert.equal(invoked.length, 4);

    // macOS production blocks ad-hoc "-" identity and accepts Developer ID
    await assert.rejects(
        buildSigningExecutionPlan({
            rootDir: appDir,
            signingMode: 'production',
            provider: 'macos-codesign',
            macosIdentity: '-'
        }),
        err => err.code === ERROR_CODES.policyDenied
    );
    const macPlan = await buildSigningExecutionPlan({
        rootDir: appDir,
        signingMode: 'production',
        provider: 'macos-codesign',
        macosIdentity: 'Developer ID Application: The Wizard Nexus'
    });
    assert.equal(macPlan.steps[0].kind, 'macos-codesign-sign');
    assert.ok(macPlan.steps[0].args.includes('runtime'));
    assert.ok(macPlan.steps[0].args.includes('--timestamp'));

    // Linux GPG plan signs SHA256SUMS.txt
    const gpgPlan = await buildSigningExecutionPlan({
        rootDir: appDir,
        signingMode: 'production',
        provider: 'linux-gpg',
        gpgKeyId: 'AABBCCDD11223344'
    });
    assert.equal(gpgPlan.steps[0].kind, 'linux-gpg-sign');
    assert.equal(gpgPlan.steps[1].kind, 'linux-gpg-verify');
});

test('arcane sign CLI doctor, keygen, manifest, verify, and plan work end-to-end with schema and doc hygiene', async t => {
    const tmp = await temporaryDirectory(t, {prefix: 'arcane-signing-cli-'});
    const keysDir = path.join(tmp, 'keys');
    const mcpDir = path.join(tmp, 'roshi-mcp');
    await createSampleRoshiMcp(mcpDir);

    const doctor = await runCli(['sign', 'doctor', '--output', 'json'], {cwd: tmp});
    assert.equal(doctor.code, 0, doctor.stderr);
    const docJson = JSON.parse(doctor.stdout);
    assert.equal(docJson.ed25519BuiltinReady, true);
    assert.deepEqual(docJson.supportedTargetKinds, ['arcane-app', 'roshi-mcp']);

    const keygen = await runCli(['sign', 'keygen', '--out-dir', keysDir, '--name', 'twin-test', '--output', 'json'], {cwd: tmp});
    assert.equal(keygen.code, 0, keygen.stderr);
    const keyInfo = JSON.parse(keygen.stdout);
    assert.equal(keyInfo.algorithm, 'ed25519');

    const signRes = await runCli([
        'sign', 'manifest',
        '--dir', mcpDir,
        '--signing', 'production',
        '--provider', 'ed25519-manifest',
        '--key', keyInfo.privateKeyPath,
        '--output', 'json'
    ], {cwd: tmp});
    assert.equal(signRes.code, 0, signRes.stderr);
    const signInfo = JSON.parse(signRes.stdout);
    assert.equal(signInfo.targetKind, 'roshi-mcp');
    assert.equal(signInfo.artifactId, 'roshi-sample-mcp');
    assert.ok(signInfo.manifestPath.endsWith(SIGNING_MANIFEST_FILENAME));
    assert.ok(signInfo.signaturePath.endsWith(SIGNING_SIGNATURE_FILENAME));

    const verifyRes = await runCli([
        'sign', 'verify',
        '--dir', mcpDir,
        '--public-key', keyInfo.publicKeyPath,
        '--allowed-modes', 'production',
        '--target-kind', 'roshi-mcp',
        '--output', 'json'
    ], {cwd: tmp});
    assert.equal(verifyRes.code, 0, verifyRes.stderr);
    const verifyInfo = JSON.parse(verifyRes.stdout);
    assert.equal(verifyInfo.ok, true);
    assert.equal(verifyInfo.signatureVerified, true);

    const planRes = await runCli([
        'sign', 'plan',
        '--dir', mcpDir,
        '--signing', 'development',
        '--provider', 'signtool-authenticode',
        '--output', 'json'
    ], {cwd: tmp});
    assert.equal(planRes.code, 0, planRes.stderr);
    const planInfo = JSON.parse(planRes.stdout);
    assert.equal(planInfo.steps.length, 4); // setup.ps1 + helper.exe (sign + verify)

    // Toolchain discovery works cleanly even with synthetic empty kits dir
    const discovered = await discoverSigningToolchain({platform: 'linux', env: {}});
    assert.equal(discovered.ed25519BuiltinReady, true);

    // Schema JSON and doc hygiene checks
    const schemaText = await readFile(path.join(repositoryRoot, 'schemas', 'arcane-signing-manifest.schema.json'), 'utf8');
    const docText = await readFile(path.join(repositoryRoot, 'docs', 'artifact-signing.md'), 'utf8');
    const schema = JSON.parse(schemaText);
    assert.equal(schema.properties.protocol.const, SIGNING_PROTOCOL);
    for (const text of [schemaText, docText]) {
        assert.equal(/[\u2013\u2014]/u.test(text), false);
        assert.equal(text.endsWith('\n'), true);
        assert.equal(text.endsWith('\n\n'), false);
    }

    // Ensure createSigningManifest rejects non-existent dir cleanly
    await assert.rejects(
        createSigningManifest({rootDir: path.join(tmp, 'does-not-exist')}),
        err => err.code === ERROR_CODES.usage
    );
});

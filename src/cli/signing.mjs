import {mkdir, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {ArcaneError, ERROR_CODES, normalizeError} from '../errors.mjs';
import {
    buildSigningExecutionPlan,
    discoverSigningToolchain,
    executeSigningPlan,
    generateSigningKeyPair,
    SIGNING_MODES,
    verifySignedDirectory,
    writeSignedReleaseFiles
} from '../signing/artifact-signing.mjs';

const SIGN_HELP = `Usage:
  arcane sign doctor [--output json]
  arcane sign keygen --out-dir <dir> [--name <prefix>] [--output json]
  arcane sign manifest --dir <artifact-dir> [--target-kind arcane-app|roshi-mcp] [--signing development|unsigned-local-test|production] [--provider <provider>] [--key <private.pem>] [--timestamp-url <https-url>] [--self-signed] [--output json]
  arcane sign verify --dir <artifact-dir> [--public-key <public.pem>] [--allowed-modes development,production] [--target-kind arcane-app|roshi-mcp] [--no-require-signature] [--output json]
  arcane sign plan --dir <artifact-dir> [--target-kind arcane-app|roshi-mcp] [--signing development|unsigned-local-test|production] [--provider signtool-authenticode|macos-codesign|linux-gpg|microsoft-store-msix|ed25519-manifest] [--timestamp-url <https-url>] [--cert-thumbprint <hex>] [--macos-identity <name>] [--gpg-key-id <id>] [--execute] [--output json]
`;

const VALUE_FLAGS = new Set([
    'dir',
    'out-dir',
    'name',
    'target-kind',
    'signing',
    'provider',
    'key',
    'public-key',
    'timestamp-url',
    'allowed-modes',
    'cert-thumbprint',
    'macos-identity',
    'macos-entitlements',
    'gpg-key-id',
    'source-commit',
    'publisher',
    'output'
]);

const BOOL_FLAGS = new Set([
    'help',
    'self-signed',
    'no-require-signature',
    'allow-extra-files',
    'execute'
]);

function parseArgs(argv) {
    const positionals = [];
    const values = new Map();
    const flags = new Set();

    for (let i = 0; i < argv.length; i += 1) {
        const token = argv[i];
        if (!token.startsWith('--')) {
            positionals.push(token);
            continue;
        }
        const eq = token.indexOf('=');
        const key = (eq === -1 ? token.slice(2) : token.slice(2, eq)).trim();
        if (BOOL_FLAGS.has(key)) {
            flags.add(key);
            continue;
        }
        if (VALUE_FLAGS.has(key)) {
            const val = eq === -1 ? argv[++i] : token.slice(eq + 1);
            if (val === undefined) {
                throw new ArcaneError(ERROR_CODES.usage, `Option --${key} requires a value.`);
            }
            values.set(key, val);
            continue;
        }
        throw new ArcaneError(ERROR_CODES.usage, `Unknown signing CLI option: --${key}`);
    }
    return {positionals, values, flags};
}

function writeOut(stdout, payload, asJson) {
    if (asJson) {
        stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
        return;
    }
    if (typeof payload === 'string') {
        stdout.write(payload.endsWith('\n') ? payload : `${payload}\n`);
        return;
    }
    stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
}

export async function runSigningCli(argv = [], {
    cwd = process.cwd(),
    stdout = process.stdout,
    stderr = process.stderr,
    controller = new AbortController()
} = {}) {
    let asJson = false;
    try {
        const {positionals, values, flags} = parseArgs(argv);
        asJson = values.get('output') === 'json';
        const subcommand = positionals[0] || 'help';

        if (flags.has('help') || subcommand === 'help') {
            writeOut(stdout, SIGN_HELP, false);
            return 0;
        }

        if (subcommand === 'doctor') {
            const toolchain = await discoverSigningToolchain();
            writeOut(stdout, toolchain, asJson);
            return 0;
        }

        if (subcommand === 'keygen') {
            const outDir = values.get('out-dir');
            if (!outDir) {
                throw new ArcaneError(ERROR_CODES.usage, 'arcane sign keygen requires --out-dir <dir>.');
            }
            const prefix = (values.get('name') || 'arcane-signing').replace(/[^A-Za-z0-9._-]+/gu, '-');
            const resolvedOut = path.resolve(cwd, outDir);
            await mkdir(resolvedOut, {recursive: true});
            const pair = generateSigningKeyPair();
            const pubPath = path.join(resolvedOut, `${prefix}.pub.pem`);
            const privPath = path.join(resolvedOut, `${prefix}.key.pem`);
            await writeFile(pubPath, pair.publicKeyPem, {mode: 0o644});
            await writeFile(privPath, pair.privateKeyPem, {mode: 0o600});
            writeOut(stdout, {
                algorithm: pair.algorithm,
                keyId: pair.keyId,
                fingerprint: pair.fingerprint,
                publicKeyPath: pubPath,
                privateKeyPath: privPath
            }, asJson);
            return 0;
        }

        if (subcommand === 'manifest') {
            const dir = values.get('dir');
            if (!dir) {
                throw new ArcaneError(ERROR_CODES.usage, 'arcane sign manifest requires --dir <artifact-dir>.');
            }
            const keyPath = values.get('key');
            const privateKeyPem = keyPath ? await readFile(path.resolve(cwd, keyPath), 'utf8') : null;
            const provider = values.get('provider') || (privateKeyPem ? 'ed25519-manifest' : 'manifest-only');
            const written = await writeSignedReleaseFiles({
                rootDir: path.resolve(cwd, dir),
                targetKind: values.get('target-kind') || null,
                signingMode: values.get('signing') || 'development',
                provider,
                selfSigned: flags.has('self-signed'),
                timestampUrl: values.get('timestamp-url') || null,
                sourceCommit: values.get('source-commit') || '',
                publisher: values.get('publisher') || null,
                privateKeyPem,
                signal: controller.signal
            });
            writeOut(stdout, {
                ok: true,
                targetKind: written.manifest.targetKind,
                artifactId: written.manifest.artifactId,
                artifactVersion: written.manifest.artifactVersion,
                signingMode: written.manifest.signingMode,
                provider: written.manifest.provider,
                fileCount: written.manifest.fileCount,
                nativeSignableCount: written.manifest.nativeSignableCount,
                merkleDigest: written.manifest.merkleDigest,
                manifestPath: written.manifestPath,
                sha256SumsPath: written.sha256SumsPath,
                signaturePath: written.signaturePath
            }, asJson);
            return 0;
        }

        if (subcommand === 'verify') {
            const dir = values.get('dir');
            if (!dir) {
                throw new ArcaneError(ERROR_CODES.usage, 'arcane sign verify requires --dir <artifact-dir>.');
            }
            const pubPath = values.get('public-key');
            const publicKeyPem = pubPath ? await readFile(path.resolve(cwd, pubPath), 'utf8') : null;
            const allowedRaw = values.get('allowed-modes');
            const allowedModes = allowedRaw
                ? allowedRaw.split(',').map(s => s.trim()).filter(Boolean)
                : SIGNING_MODES;
            const result = await verifySignedDirectory({
                rootDir: path.resolve(cwd, dir),
                publicKeyPem,
                requireSignature: !flags.has('no-require-signature'),
                allowedModes,
                expectedTargetKind: values.get('target-kind') || null,
                checkExtraFiles: !flags.has('allow-extra-files'),
                signal: controller.signal
            });
            writeOut(stdout, result, asJson);
            return result.ok ? 0 : 1;
        }

        if (subcommand === 'plan') {
            const dir = values.get('dir');
            if (!dir) {
                throw new ArcaneError(ERROR_CODES.usage, 'arcane sign plan requires --dir <artifact-dir>.');
            }
            const toolchain = await discoverSigningToolchain();
            const plan = await buildSigningExecutionPlan({
                rootDir: path.resolve(cwd, dir),
                targetKind: values.get('target-kind') || null,
                signingMode: values.get('signing') || 'development',
                provider: values.get('provider') || 'signtool-authenticode',
                selfSigned: flags.has('self-signed'),
                timestampUrl: values.get('timestamp-url') || null,
                certThumbprint: values.get('cert-thumbprint') || null,
                macosIdentity: values.get('macos-identity') || null,
                macosEntitlementsPath: values.get('macos-entitlements') || null,
                gpgKeyId: values.get('gpg-key-id') || null,
                signtoolPath: toolchain.signtoolPath,
                codesignPath: toolchain.codesignPath,
                gpgPath: toolchain.gpgPath,
                signal: controller.signal
            });
            if (flags.has('execute')) {
                const execResult = await executeSigningPlan(plan, {
                    dryRun: false,
                    cwd,
                    signal: controller.signal
                });
                writeOut(stdout, {plan, execution: execResult}, asJson);
                return 0;
            }
            writeOut(stdout, plan, asJson);
            return 0;
        }

        throw new ArcaneError(ERROR_CODES.usage, `Unknown signing subcommand: "${subcommand}". Run "arcane sign --help".`);
    } catch (error) {
        const normalized = normalizeError(error);
        if (asJson) {
            stderr.write(`${JSON.stringify({ok: false, code: normalized.code, message: normalized.message}, null, 2)}\n`);
        } else {
            stderr.write(`${normalized.code}: ${normalized.message}\n`);
        }
        return normalized.exitCode;
    }
}

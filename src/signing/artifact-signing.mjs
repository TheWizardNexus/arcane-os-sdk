import {
    createHash,
    createPrivateKey,
    createPublicKey,
    generateKeyPairSync,
    sign as cryptoSign,
    verify as cryptoVerify
} from 'node:crypto';
import {lstat, readdir, readFile, stat, writeFile} from 'node:fs/promises';
import path from 'node:path';
import Is from 'strong-type';
import {ArcaneError, ERROR_CODES, throwIfAborted} from '../errors.mjs';
import {runProcess} from '../process.mjs';

const is = new Is(false);

export const SIGNING_PROTOCOL = 'arcane-artifact-signing/1';
export const SIGNING_SCHEMA_VERSION = '1.0.0';
export const SIGNING_MANIFEST_FILENAME = 'arcane-signing-manifest.json';
export const SIGNING_SIGNATURE_FILENAME = 'arcane-signing-manifest.sig.json';
export const SHA256SUMS_FILENAME = 'SHA256SUMS.txt';

export const SIGNING_MODES = Object.freeze([
    'development',
    'unsigned-local-test',
    'production'
]);

export const ARTIFACT_TARGET_KINDS = Object.freeze([
    'arcane-app',
    'roshi-mcp'
]);

export const SIGNING_PROVIDERS = Object.freeze([
    'ed25519-manifest',
    'signtool-authenticode',
    'macos-codesign',
    'linux-gpg',
    'microsoft-store-msix',
    'manifest-only'
]);

export const NATIVE_SIGNABLE_EXTENSIONS = Object.freeze([
    '.exe',
    '.dll',
    '.msix',
    '.appx',
    '.msi',
    '.ps1',
    '.cab',
    '.dylib',
    '.so',
    '.dmg',
    '.pkg',
    '.deb'
]);

export const DEFAULT_TIMESTAMP_URLS = Object.freeze({
    digicert: 'https://timestamp.digicert.com',
    sectigo: 'https://timestamp.sectigo.com'
});

const SIGNING_MODE_SET = new Set(SIGNING_MODES);
const TARGET_KIND_SET = new Set(ARTIFACT_TARGET_KINDS);
const PROVIDER_SET = new Set(SIGNING_PROVIDERS);
const NATIVE_EXT_SET = new Set(NATIVE_SIGNABLE_EXTENSIONS);
const WINDOWS_SIGNABLE_EXT_SET = new Set(['.exe', '.dll', '.msix', '.appx', '.msi', '.ps1', '.cab']);
const MACOS_SIGNABLE_EXT_SET = new Set(['.dylib', '.dmg', '.pkg', '.app']);

const DEFAULT_IGNORED_DIRS = new Set([
    '.git',
    '.arcane',
    '.venv',
    'venv',
    '__pycache__',
    '.pytest_cache',
    'node_modules',
    '.mypy_cache'
]);

const SIGNING_OUTPUT_FILES = new Set([
    SIGNING_MANIFEST_FILENAME,
    SIGNING_SIGNATURE_FILENAME,
    SHA256SUMS_FILENAME,
    `${SHA256SUMS_FILENAME}.asc`
]);

function toPosix(relativePath) {
    return relativePath.split(path.sep).join('/');
}

function isBlockedIpv4(host) {
    const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u.exec(host);
    if (!match) return false;
    const octets = match.slice(1).map(Number);
    if (octets.some(n => n < 0 || n > 255)) return true;
    const [a, b] = octets;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a >= 224) return true;
    return false;
}

/** Validate an RFC 3161 timestamp server URL with strict HTTPS and SSRF guards. */
export function validateTimestampServerUrl(rawUrl) {
    if (!is.string(rawUrl) || !rawUrl.trim()) {
        return {valid: false, reason: 'Timestamp server URL must be a non-empty HTTPS URL.'};
    }
    let parsed;
    try {
        parsed = new URL(rawUrl.trim());
    } catch {
        return {valid: false, reason: `Malformed timestamp server URL: "${rawUrl}".`};
    }
    if (parsed.protocol !== 'https:') {
        return {valid: false, reason: `Timestamp server URL must use https:// (got ${parsed.protocol}).`};
    }
    if (parsed.username || parsed.password) {
        return {valid: false, reason: 'Timestamp server URL must not contain embedded credentials.'};
    }
    const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/gu, '');
    if (
        !hostname ||
        hostname === 'localhost' ||
        hostname.endsWith('.localhost') ||
        hostname.endsWith('.local') ||
        hostname.endsWith('.internal') ||
        hostname.endsWith('.lan') ||
        /^\d+$/u.test(hostname) ||
        hostname.includes(':') ||
        !hostname.includes('.') ||
        isBlockedIpv4(hostname)
    ) {
        return {valid: false, reason: `Timestamp server hostname is blocked by SSRF policy: "${hostname}".`};
    }
    return {valid: true, normalizedUrl: parsed.href};
}

/** Enforce fail-closed development vs. unsigned-local-test vs. production signing rules. */
export function assertSigningPolicy({
    signingMode = 'development',
    provider = 'ed25519-manifest',
    selfSigned = false,
    timestampUrl = null
} = {}) {
    if (!SIGNING_MODE_SET.has(signingMode)) {
        throw new ArcaneError(
            ERROR_CODES.usage,
            `Unsupported signingMode "${signingMode}". Expected one of: ${SIGNING_MODES.join(', ')}.`
        );
    }
    if (!PROVIDER_SET.has(provider)) {
        throw new ArcaneError(
            ERROR_CODES.usage,
            `Unsupported signing provider "${provider}". Expected one of: ${SIGNING_PROVIDERS.join(', ')}.`
        );
    }
    if (signingMode === 'production' && selfSigned) {
        throw new ArcaneError(
            ERROR_CODES.policyDenied,
            'Self-signed certificates or development keys are strictly prohibited in production signing mode.'
        );
    }
    if (signingMode === 'production' && provider === 'manifest-only') {
        throw new ArcaneError(
            ERROR_CODES.policyDenied,
            'Production signing mode requires a cryptographic signer (manifest-only is allowed only in development or unsigned-local-test).'
        );
    }
    if (provider === 'signtool-authenticode') {
        if (signingMode === 'production' && (!timestampUrl || !String(timestampUrl).trim())) {
            throw new ArcaneError(
                ERROR_CODES.policyDenied,
                'Production Windows signtool-authenticode signing requires an explicit HTTPS RFC 3161 timestampUrl.'
            );
        }
        if (timestampUrl !== null && timestampUrl !== undefined && String(timestampUrl).trim() !== '') {
            const check = validateTimestampServerUrl(timestampUrl);
            if (!check.valid) {
                throw new ArcaneError(ERROR_CODES.policyDenied, check.reason);
            }
        }
    } else if (timestampUrl !== null && timestampUrl !== undefined && String(timestampUrl).trim() !== '') {
        const check = validateTimestampServerUrl(timestampUrl);
        if (!check.valid) {
            throw new ArcaneError(ERROR_CODES.policyDenied, check.reason);
        }
    }
    return {ok: true, signingMode, provider};
}

/** Compute SHA-256 hex digest of a Buffer or UTF-8 string. */
export function sha256Hex(data) {
    return createHash('sha256').update(data).digest('hex');
}

/** Compute a stable SHA-256 fingerprint for an Ed25519 public key PEM (SPKI DER). */
export function publicKeyFingerprint(publicKeyPem) {
    const keyObj = createPublicKey(publicKeyPem);
    const der = keyObj.export({type: 'spki', format: 'der'});
    return sha256Hex(der);
}

/** Generate a fresh Ed25519 key pair (PEM format) plus its SPKI SHA-256 fingerprint. */
export function generateSigningKeyPair() {
    const {publicKey, privateKey} = generateKeyPairSync('ed25519');
    const publicKeyPem = publicKey.export({type: 'spki', format: 'pem'});
    const privateKeyPem = privateKey.export({type: 'pkcs8', format: 'pem'});
    return {
        algorithm: 'ed25519',
        keyId: publicKeyFingerprint(publicKeyPem).slice(0, 16),
        fingerprint: publicKeyFingerprint(publicKeyPem),
        publicKeyPem,
        privateKeyPem
    };
}

async function readJsonIfPresent(filePath) {
    try {
        const raw = await readFile(filePath, 'utf8');
        return JSON.parse(raw);
    } catch {
        return null;
    }
}

/** Infer artifact metadata cleanly from either an Arcane OS App or Roshi MCP directory. */
export async function detectArtifactMetadata(rootDir, explicitKind = null) {
    const resolved = path.resolve(rootDir);
    const arcaneApp = await readJsonIfPresent(path.join(resolved, 'arcane-app.json'));
    const arcaneNative = await readJsonIfPresent(path.join(resolved, 'arcane-native.json'));
    const pluginManifest = await readJsonIfPresent(path.join(resolved, '.claude-plugin', 'plugin.json'));
    const roshiMcp = await readJsonIfPresent(path.join(resolved, 'roshi-mcp.json'));
    const pkg = await readJsonIfPresent(path.join(resolved, 'package.json'));

    let targetKind = explicitKind;
    if (!targetKind) {
        if (arcaneApp || arcaneNative) {
            targetKind = 'arcane-app';
        } else if (pluginManifest || roshiMcp || (pkg?.name && /roshi-.*-mcp/u.test(pkg.name))) {
            targetKind = 'roshi-mcp';
        } else {
            targetKind = 'arcane-app';
        }
    }
    if (!TARGET_KIND_SET.has(targetKind)) {
        throw new ArcaneError(
            ERROR_CODES.usage,
            `Unsupported targetKind "${targetKind}". Expected one of: ${ARTIFACT_TARGET_KINDS.join(', ')}.`
        );
    }

    const artifactId = String(
        arcaneApp?.id ||
        arcaneNative?.app?.id ||
        pluginManifest?.name ||
        roshiMcp?.id ||
        pkg?.name ||
        path.basename(resolved)
    ).trim();

    const artifactVersion = String(
        arcaneApp?.version ||
        arcaneNative?.app?.version ||
        pluginManifest?.version ||
        roshiMcp?.version ||
        pkg?.version ||
        '0.0.0'
    ).trim();

    const publisher = String(
        arcaneApp?.publisher?.name ||
        pluginManifest?.author?.name ||
        (typeof pluginManifest?.author === 'string' ? pluginManifest.author : '') ||
        roshiMcp?.author ||
        'The Wizard Nexus'
    ).trim();

    return {
        targetKind,
        artifactId,
        artifactVersion,
        publisher,
        detectedMarkers: {
            hasArcaneApp: Boolean(arcaneApp),
            hasArcaneNative: Boolean(arcaneNative),
            hasClaudePlugin: Boolean(pluginManifest),
            hasRoshiMcp: Boolean(roshiMcp),
            hasPackageJson: Boolean(pkg)
        }
    };
}

async function walkArtifactFiles(rootDir, relativeDir = '', {ignoredDirs = DEFAULT_IGNORED_DIRS, signal} = {}) {
    throwIfAborted(signal);
    const currentDir = relativeDir ? path.join(rootDir, relativeDir) : rootDir;
    const entries = await readdir(currentDir, {withFileTypes: true});
    entries.sort((left, right) => left.name.localeCompare(right.name, 'en'));

    const files = [];
    for (const entry of entries) {
        throwIfAborted(signal);
        const rel = relativeDir ? path.join(relativeDir, entry.name) : entry.name;
        const abs = path.join(rootDir, rel);
        const posixRel = toPosix(rel);

        if (entry.isSymbolicLink()) {
            throw new ArcaneError(
                ERROR_CODES.policyDenied,
                `Refusing to sign symbolic link inside artifact tree: ${posixRel}`
            );
        }
        if (entry.isDirectory()) {
            if (!ignoredDirs.has(entry.name)) {
                files.push(...await walkArtifactFiles(rootDir, rel, {ignoredDirs, signal}));
            }
            continue;
        }
        if (entry.isFile()) {
            if (!relativeDir && SIGNING_OUTPUT_FILES.has(entry.name)) {
                continue;
            }
            const info = await lstat(abs);
            const buf = await readFile(abs);
            const ext = path.extname(entry.name).toLowerCase();
            files.push({
                path: posixRel,
                bytes: info.size,
                sha256: sha256Hex(buf),
                signableNative: NATIVE_EXT_SET.has(ext)
            });
        }
    }
    return files;
}

/** Format canonical SHA256SUMS.txt lines from sorted manifest file records. */
export function formatSha256Sums(files) {
    const sorted = [...files].sort((a, b) => a.path.localeCompare(b.path, 'en'));
    return `${sorted.map(entry => `${entry.sha256}  ${entry.path}`).join('\n')}\n`;
}

/** Canonical deterministic JSON representation of a signing manifest for cryptographic signing. */
export function canonicalizeSigningManifest(manifest) {
    return `${JSON.stringify(manifest, null, 2)}\n`;
}

/** Build a deterministic SHA-256 content-bound manifest for an Arcane OS App or Roshi MCP directory. */
export async function createSigningManifest({
    rootDir,
    targetKind = null,
    artifactId = null,
    artifactVersion = null,
    publisher = null,
    signingMode = 'development',
    provider = 'ed25519-manifest',
    selfSigned = false,
    timestampUrl = null,
    sourceCommit = '',
    metadata = {},
    createdAt = new Date().toISOString(),
    signal
} = {}) {
    if (!is.string(rootDir) || !rootDir.trim()) {
        throw new ArcaneError(ERROR_CODES.usage, 'rootDir is required to create a signing manifest.');
    }
    const resolved = path.resolve(rootDir);
    const rootStat = await stat(resolved).catch(() => null);
    if (!rootStat || !rootStat.isDirectory()) {
        throw new ArcaneError(ERROR_CODES.usage, `Artifact root directory does not exist: ${resolved}`);
    }

    assertSigningPolicy({signingMode, provider, selfSigned, timestampUrl});
    const detected = await detectArtifactMetadata(resolved, targetKind);
    const files = await walkArtifactFiles(resolved, '', {signal});
    if (files.length === 0) {
        throw new ArcaneError(ERROR_CODES.usage, `No signable files found in artifact directory: ${resolved}`);
    }
    files.sort((a, b) => a.path.localeCompare(b.path, 'en'));

    const sumsText = formatSha256Sums(files);
    const merkleDigest = sha256Hex(sumsText);
    const nativeSignableCount = files.filter(f => f.signableNative).length;

    const manifest = {
        schemaVersion: SIGNING_SCHEMA_VERSION,
        protocol: SIGNING_PROTOCOL,
        targetKind: detected.targetKind,
        artifactId: artifactId ? String(artifactId).trim() : detected.artifactId,
        artifactVersion: artifactVersion ? String(artifactVersion).trim() : detected.artifactVersion,
        signingMode,
        provider,
        publisher: publisher ? String(publisher).trim() : detected.publisher,
        ...(sourceCommit ? {sourceCommit: String(sourceCommit).trim()} : {}),
        timestampUrl: timestampUrl ? validateTimestampServerUrl(timestampUrl).normalizedUrl : null,
        createdAt,
        hashAlgorithm: 'sha256',
        merkleDigest,
        fileCount: files.length,
        nativeSignableCount,
        metadata: {
            detectedMarkers: detected.detectedMarkers,
            ...(metadata && typeof metadata === 'object' ? metadata : {})
        },
        files
    };

    return {
        manifest,
        canonicalManifest: canonicalizeSigningManifest(manifest),
        sha256Sums: sumsText
    };
}

/** Sign a canonical manifest using an Ed25519 private key PEM (node:crypto, zero external deps). */
export function signManifestEd25519({manifest, privateKeyPem, keyId = null} = {}) {
    if (!manifest || typeof manifest !== 'object') {
        throw new ArcaneError(ERROR_CODES.usage, 'manifest object is required for Ed25519 signing.');
    }
    if (!is.string(privateKeyPem) || !privateKeyPem.includes('PRIVATE KEY')) {
        throw new ArcaneError(ERROR_CODES.usage, 'privateKeyPem must be a valid Ed25519 PEM private key.');
    }
    const privKey = createPrivateKey(privateKeyPem);
    if (privKey.asymmetricKeyType !== 'ed25519') {
        throw new ArcaneError(ERROR_CODES.usage, `Expected an Ed25519 private key (got ${privKey.asymmetricKeyType}).`);
    }
    const pubKey = createPublicKey(privKey);
    const publicKeyPem = pubKey.export({type: 'spki', format: 'pem'});
    const fingerprint = publicKeyFingerprint(publicKeyPem);
    const canonical = canonicalizeSigningManifest(manifest);
    const manifestSha256 = sha256Hex(canonical);
    const sigBytes = cryptoSign(null, Buffer.from(canonical, 'utf8'), privKey);

    return {
        schemaVersion: SIGNING_SCHEMA_VERSION,
        protocol: SIGNING_PROTOCOL,
        algorithm: 'ed25519',
        keyId: keyId ? String(keyId).trim() : fingerprint.slice(0, 16),
        publicKeyFingerprint: fingerprint,
        manifestSha256,
        merkleDigest: manifest.merkleDigest,
        signingMode: manifest.signingMode,
        targetKind: manifest.targetKind,
        artifactId: manifest.artifactId,
        artifactVersion: manifest.artifactVersion,
        signedAt: new Date().toISOString(),
        signatureBase64: sigBytes.toString('base64')
    };
}

/** Verify an Ed25519 detached signature envelope against a manifest and pinned public key PEM. */
export function verifyManifestEd25519({manifest, signatureEnvelope, publicKeyPem} = {}) {
    const errors = [];
    if (!manifest || typeof manifest !== 'object') {
        return {valid: false, errors: ['Missing manifest object.']};
    }
    if (!signatureEnvelope || typeof signatureEnvelope !== 'object') {
        return {valid: false, errors: ['Missing signature envelope.']};
    }
    if (!is.string(publicKeyPem) || !publicKeyPem.includes('PUBLIC KEY')) {
        return {valid: false, errors: ['Missing or malformed Ed25519 publicKeyPem.']};
    }

    let pubKey;
    try {
        pubKey = createPublicKey(publicKeyPem);
    } catch (err) {
        return {valid: false, errors: [`Invalid publicKeyPem: ${err.message}`]};
    }
    if (pubKey.asymmetricKeyType !== 'ed25519') {
        return {valid: false, errors: [`Expected Ed25519 public key (got ${pubKey.asymmetricKeyType}).`]};
    }

    const expectedFingerprint = publicKeyFingerprint(publicKeyPem);
    if (signatureEnvelope.publicKeyFingerprint !== expectedFingerprint) {
        errors.push('Public key fingerprint does not match signature envelope.');
    }
    const canonical = canonicalizeSigningManifest(manifest);
    const actualManifestSha256 = sha256Hex(canonical);
    if (signatureEnvelope.manifestSha256 !== actualManifestSha256) {
        errors.push('Manifest SHA-256 digest mismatch.');
    }
    if (signatureEnvelope.merkleDigest !== manifest.merkleDigest) {
        errors.push('Manifest merkleDigest mismatch.');
    }
    if (signatureEnvelope.algorithm !== 'ed25519') {
        errors.push(`Unsupported signature algorithm: ${signatureEnvelope.algorithm}`);
    }

    let cryptoOk = false;
    try {
        const sigBuf = Buffer.from(String(signatureEnvelope.signatureBase64 || ''), 'base64');
        cryptoOk = cryptoVerify(null, Buffer.from(canonical, 'utf8'), pubKey, sigBuf);
    } catch (err) {
        errors.push(`Cryptographic verification error: ${err.message}`);
    }
    if (!cryptoOk) {
        errors.push('Ed25519 cryptographic signature verification failed.');
    }

    return {
        valid: errors.length === 0 && cryptoOk,
        fingerprint: expectedFingerprint,
        manifestSha256: actualManifestSha256,
        errors
    };
}

/** Write arcane-signing-manifest.json, SHA256SUMS.txt, and optional arcane-signing-manifest.sig.json into rootDir. */
export async function writeSignedReleaseFiles({
    rootDir,
    targetKind = null,
    artifactId = null,
    artifactVersion = null,
    publisher = null,
    signingMode = 'development',
    provider = 'ed25519-manifest',
    selfSigned = false,
    timestampUrl = null,
    sourceCommit = '',
    metadata = {},
    privateKeyPem = null,
    keyId = null,
    signal
} = {}) {
    const resolved = path.resolve(rootDir);
    if (provider === 'ed25519-manifest' && !privateKeyPem) {
        throw new ArcaneError(
            ERROR_CODES.usage,
            'ed25519-manifest provider requires privateKeyPem to write a signed release.'
        );
    }
    const built = await createSigningManifest({
        rootDir: resolved,
        targetKind,
        artifactId,
        artifactVersion,
        publisher,
        signingMode,
        provider,
        selfSigned,
        timestampUrl,
        sourceCommit,
        metadata,
        signal
    });

    const manifestPath = path.join(resolved, SIGNING_MANIFEST_FILENAME);
    const sumsPath = path.join(resolved, SHA256SUMS_FILENAME);
    await writeFile(manifestPath, built.canonicalManifest, {signal});
    await writeFile(sumsPath, built.sha256Sums, {signal});

    let signatureEnvelope = null;
    let signaturePath = null;
    if (privateKeyPem) {
        signatureEnvelope = signManifestEd25519({
            manifest: built.manifest,
            privateKeyPem,
            keyId
        });
        signaturePath = path.join(resolved, SIGNING_SIGNATURE_FILENAME);
        await writeFile(signaturePath, `${JSON.stringify(signatureEnvelope, null, 2)}\n`, {signal});
    }

    return {
        manifest: built.manifest,
        manifestPath,
        sha256SumsPath: sumsPath,
        signatureEnvelope,
        signaturePath
    };
}

/** Verify a signed Arcane OS App or Roshi MCP directory offline without mutating any files. */
export async function verifySignedDirectory({
    rootDir,
    publicKeyPem = null,
    requireSignature = true,
    allowedModes = SIGNING_MODES,
    expectedTargetKind = null,
    checkExtraFiles = true,
    signal
} = {}) {
    const resolved = path.resolve(rootDir);
    const errors = [];
    const warnings = [];

    const manifestPath = path.join(resolved, SIGNING_MANIFEST_FILENAME);
    let manifest;
    try {
        manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    } catch (err) {
        return {
            ok: false,
            rootDir: resolved,
            errors: [`Missing or invalid ${SIGNING_MANIFEST_FILENAME}: ${err.message}`],
            warnings
        };
    }

    if (manifest.protocol !== SIGNING_PROTOCOL || manifest.schemaVersion !== SIGNING_SCHEMA_VERSION) {
        errors.push(`Unsupported signing manifest protocol/version: ${manifest.protocol}@${manifest.schemaVersion}`);
    }
    if (!allowedModes.includes(manifest.signingMode)) {
        errors.push(`Signing mode "${manifest.signingMode}" is not permitted (allowed: ${allowedModes.join(', ')}).`);
    }
    if (expectedTargetKind && manifest.targetKind !== expectedTargetKind) {
        errors.push(`Expected targetKind "${expectedTargetKind}" (got "${manifest.targetKind}").`);
    }
    if (!Array.isArray(manifest.files) || manifest.files.length === 0) {
        errors.push('Signing manifest contains no file records.');
    }

    if (Array.isArray(manifest.files) && manifest.files.length > 0) {
        const expectedMerkle = sha256Hex(formatSha256Sums(manifest.files));
        if (expectedMerkle !== manifest.merkleDigest) {
            errors.push('Manifest merkleDigest does not match declared file digests.');
        }
    }

    const sigPath = path.join(resolved, SIGNING_SIGNATURE_FILENAME);
    let signatureVerified = false;
    let signatureEnvelope = null;
    try {
        signatureEnvelope = JSON.parse(await readFile(sigPath, 'utf8'));
    } catch {
        signatureEnvelope = null;
    }

    if (requireSignature) {
        if (!signatureEnvelope) {
            errors.push(`Required signature file ${SIGNING_SIGNATURE_FILENAME} is missing.`);
        } else if (!publicKeyPem) {
            errors.push('publicKeyPem is required to verify the detached Ed25519 signature.');
        } else {
            const sigResult = verifyManifestEd25519({manifest, signatureEnvelope, publicKeyPem});
            signatureVerified = sigResult.valid;
            if (!sigResult.valid) {
                errors.push(...sigResult.errors);
            }
        }
    } else if (signatureEnvelope && publicKeyPem) {
        const sigResult = verifyManifestEd25519({manifest, signatureEnvelope, publicKeyPem});
        signatureVerified = sigResult.valid;
        if (!sigResult.valid) {
            errors.push(...sigResult.errors);
        }
    } else if (!signatureEnvelope) {
        warnings.push('No detached Ed25519 signature present; verified SHA-256 content integrity only.');
    }

    const missingFiles = [];
    const modifiedFiles = [];
    const declaredPaths = new Set();

    for (const entry of manifest.files || []) {
        throwIfAborted(signal);
        const rel = String(entry.path || '');
        if (!rel || rel.startsWith('/') || rel.includes('..') || rel.includes('\\')) {
            errors.push(`Unsafe manifest file path rejected: "${rel}"`);
            continue;
        }
        declaredPaths.add(rel);
        const abs = path.join(resolved, rel);
        try {
            const info = await lstat(abs);
            if (info.isSymbolicLink() || !info.isFile()) {
                modifiedFiles.push({path: rel, reason: 'not-a-regular-file'});
                continue;
            }
            const buf = await readFile(abs);
            const actualSha = sha256Hex(buf);
            if (info.size !== entry.bytes || actualSha !== entry.sha256) {
                modifiedFiles.push({
                    path: rel,
                    reason: 'digest-mismatch',
                    expectedSha256: entry.sha256,
                    actualSha256: actualSha
                });
            }
        } catch {
            missingFiles.push(rel);
        }
    }

    const unexpectedFiles = [];
    if (checkExtraFiles) {
        const liveFiles = await walkArtifactFiles(resolved, '', {signal});
        for (const f of liveFiles) {
            if (!declaredPaths.has(f.path)) {
                unexpectedFiles.push(f.path);
            }
        }
    }

    if (missingFiles.length > 0) {
        errors.push(`Missing signed files (${missingFiles.length}): ${missingFiles.slice(0, 5).join(', ')}`);
    }
    if (modifiedFiles.length > 0) {
        errors.push(`Tampered/modified files (${modifiedFiles.length}): ${modifiedFiles.map(m => m.path).slice(0, 5).join(', ')}`);
    }
    if (unexpectedFiles.length > 0) {
        errors.push(`Unexpected unsigned files present (${unexpectedFiles.length}): ${unexpectedFiles.slice(0, 5).join(', ')}`);
    }

    return {
        ok: errors.length === 0,
        rootDir: resolved,
        targetKind: manifest.targetKind,
        artifactId: manifest.artifactId,
        artifactVersion: manifest.artifactVersion,
        signingMode: manifest.signingMode,
        provider: manifest.provider,
        fileCount: (manifest.files || []).length,
        signatureVerified,
        missingFiles,
        modifiedFiles,
        unexpectedFiles,
        errors,
        warnings
    };
}

function compareKitVersions(left, right) {
    const a = left.split('.').map(n => Number.parseInt(n, 10) || 0);
    const b = right.split('.').map(n => Number.parseInt(n, 10) || 0);
    const len = Math.max(a.length, b.length);
    for (let i = 0; i < len; i += 1) {
        const diff = (b[i] || 0) - (a[i] || 0);
        if (diff !== 0) return diff;
    }
    return 0;
}

async function firstExistingFile(candidates) {
    for (const candidate of candidates) {
        if (!candidate) continue;
        const resolved = path.resolve(candidate);
        const info = await stat(resolved).catch(() => null);
        if (info?.isFile()) return resolved;
    }
    return null;
}

/** Auto-discover native OS signing tools: Windows signtool.exe / makeappx.exe, macOS codesign, Linux gpg. */
export async function discoverSigningToolchain({
    env = process.env,
    platform = process.platform,
    windowsKitsRoot = 'C:\\Program Files (x86)\\Windows Kits\\10\\bin'
} = {}) {
    let signtoolPath = await firstExistingFile([env.ARCANE_SIGNTOOL_PATH?.trim()]);
    let makeappxPath = await firstExistingFile([env.ARCANE_MAKEAPPX_PATH?.trim()]);
    let codesignPath = await firstExistingFile([
        env.ARCANE_CODESIGN_PATH?.trim(),
        platform === 'darwin' ? '/usr/bin/codesign' : null
    ]);
    let gpgPath = await firstExistingFile([
        env.ARCANE_GPG_PATH?.trim(),
        platform === 'linux' ? '/usr/bin/gpg' : null,
        platform === 'linux' ? '/usr/local/bin/gpg' : null
    ]);
    let windowsSdkVersion = null;

    if (platform === 'win32' && (!signtoolPath || !makeappxPath)) {
        const entries = await readdir(windowsKitsRoot, {withFileTypes: true}).catch(() => []);
        const versions = entries
            .filter(e => e.isDirectory() && /^\d+\.\d+\.\d+\.\d+$/u.test(e.name))
            .map(e => e.name)
            .sort(compareKitVersions);
        for (const ver of versions) {
            const st = path.join(windowsKitsRoot, ver, 'x64', 'signtool.exe');
            const ma = path.join(windowsKitsRoot, ver, 'x64', 'makeappx.exe');
            if (!signtoolPath && (await stat(st).catch(() => null))?.isFile()) {
                signtoolPath = st;
                windowsSdkVersion = windowsSdkVersion || ver;
            }
            if (!makeappxPath && (await stat(ma).catch(() => null))?.isFile()) {
                makeappxPath = ma;
                windowsSdkVersion = windowsSdkVersion || ver;
            }
            if (signtoolPath && makeappxPath) break;
        }
    }

    return {
        platform,
        ed25519BuiltinReady: true,
        windowsSdkVersion,
        signtoolPath,
        makeappxPath,
        codesignPath,
        gpgPath,
        supportedTargetKinds: [...ARTIFACT_TARGET_KINDS],
        supportedModes: [...SIGNING_MODES],
        supportedProviders: [...SIGNING_PROVIDERS]
    };
}

/**
 * Build a zero-secret, fail-closed native OS signing plan for Windows signtool.exe,
 * macOS codesign, Linux GPG, Microsoft Store MSIX, or cross-OS Ed25519 manifest signing
 * across both Arcane OS Apps and Roshi MCPs.
 */
export async function buildSigningExecutionPlan({
    rootDir,
    targetKind = null,
    signingMode = 'development',
    provider = 'signtool-authenticode',
    selfSigned = false,
    timestampUrl = DEFAULT_TIMESTAMP_URLS.digicert,
    certThumbprint = null,
    macosIdentity = null,
    macosEntitlementsPath = null,
    gpgKeyId = null,
    description = null,
    signtoolPath = null,
    codesignPath = null,
    gpgPath = null,
    signal
} = {}) {
    assertSigningPolicy({signingMode, provider, selfSigned, timestampUrl});
    const built = await createSigningManifest({
        rootDir,
        targetKind,
        signingMode,
        provider,
        selfSigned,
        timestampUrl,
        signal
    });

    const resolved = path.resolve(rootDir);
    const nativeTargets = built.manifest.files
        .filter(f => f.signableNative)
        .map(f => path.join(resolved, f.path));

    const steps = [];
    const safeTsa = timestampUrl ? validateTimestampServerUrl(timestampUrl).normalizedUrl : null;
    const descText = description || `${built.manifest.artifactId} ${built.manifest.artifactVersion}`;

    if (provider === 'signtool-authenticode') {
        if (signingMode === 'production' && !certThumbprint) {
            throw new ArcaneError(
                ERROR_CODES.usage,
                'Production Windows signtool-authenticode signing requires certThumbprint (40-64 hex certificate store thumbprint; never pass raw PFX passwords on CLI).'
            );
        }
        const windowsTargets = nativeTargets.filter(f => WINDOWS_SIGNABLE_EXT_SET.has(path.extname(f).toLowerCase()));
        const exe = signtoolPath || 'signtool.exe';
        for (const targetFile of windowsTargets) {
            const signArgs = ['sign', '/fd', 'SHA256', '/d', descText];
            if (safeTsa) signArgs.push('/tr', safeTsa, '/td', 'SHA256');
            if (certThumbprint) {
                if (!/^[0-9a-fA-F]{40,64}$/u.test(String(certThumbprint).trim())) {
                    throw new ArcaneError(ERROR_CODES.usage, 'certThumbprint must be a 40-64 character hexadecimal digest.');
                }
                signArgs.push('/sha1', String(certThumbprint).trim().toUpperCase());
            } else {
                signArgs.push('/a');
            }
            signArgs.push(targetFile);
            steps.push({
                kind: 'windows-signtool-sign',
                executable: exe,
                args: signArgs,
                targetFile
            });
            steps.push({
                kind: 'windows-signtool-verify',
                executable: exe,
                args: ['verify', '/pa', '/v', targetFile],
                targetFile
            });
        }
    } else if (provider === 'macos-codesign') {
        const identity = macosIdentity?.trim() || (signingMode === 'development' ? '-' : null);
        if (!identity) {
            throw new ArcaneError(
                ERROR_CODES.usage,
                'Production macos-codesign requires macosIdentity (e.g. "Developer ID Application: ...").'
            );
        }
        if (signingMode === 'production' && identity === '-') {
            throw new ArcaneError(
                ERROR_CODES.policyDenied,
                'Ad-hoc macOS codesign identity "-" is prohibited in production mode.'
            );
        }
        const exe = codesignPath || '/usr/bin/codesign';
        const macTargets = nativeTargets.filter(f => MACOS_SIGNABLE_EXT_SET.has(path.extname(f).toLowerCase()));
        const targets = macTargets.length > 0 ? macTargets : [resolved];
        for (const targetFile of targets) {
            const args = ['--force', '--sign', identity];
            if (signingMode === 'production') {
                args.push('--options', 'runtime', '--timestamp');
            }
            if (macosEntitlementsPath) {
                args.push('--entitlements', path.resolve(macosEntitlementsPath));
            }
            args.push(targetFile);
            steps.push({
                kind: 'macos-codesign-sign',
                executable: exe,
                args,
                targetFile
            });
            steps.push({
                kind: 'macos-codesign-verify',
                executable: exe,
                args: ['--verify', '--deep', '--strict', targetFile],
                targetFile
            });
        }
    } else if (provider === 'linux-gpg') {
        if (signingMode === 'production' && !gpgKeyId?.trim()) {
            throw new ArcaneError(
                ERROR_CODES.usage,
                'Production linux-gpg signing requires gpgKeyId (GPG key fingerprint or ID).'
            );
        }
        const exe = gpgPath || 'gpg';
        const sumsFile = path.join(resolved, SHA256SUMS_FILENAME);
        const ascFile = `${sumsFile}.asc`;
        const signArgs = ['--batch', '--yes', '--armor', '--detach-sign', '--digest-algo', 'SHA256'];
        if (gpgKeyId?.trim()) signArgs.push('--local-user', gpgKeyId.trim());
        signArgs.push('--output', ascFile, sumsFile);
        steps.push({
            kind: 'linux-gpg-sign',
            executable: exe,
            args: signArgs,
            targetFile: sumsFile
        });
        steps.push({
            kind: 'linux-gpg-verify',
            executable: exe,
            args: ['--batch', '--verify', ascFile, sumsFile],
            targetFile: sumsFile
        });
    } else if (provider === 'microsoft-store-msix') {
        steps.push({
            kind: 'microsoft-store-ingestion',
            note: 'Upload unsigned .msix to Microsoft Partner Center; Microsoft Store signs automatically on ingestion.',
            msixFiles: nativeTargets.filter(f => f.toLowerCase().endsWith('.msix'))
        });
    } else if (provider === 'ed25519-manifest') {
        steps.push({
            kind: 'ed25519-manifest-sign',
            manifestFile: path.join(resolved, SIGNING_MANIFEST_FILENAME),
            signatureFile: path.join(resolved, SIGNING_SIGNATURE_FILENAME),
            sha256SumsFile: path.join(resolved, SHA256SUMS_FILENAME),
            merkleDigest: built.manifest.merkleDigest
        });
    }

    return {
        protocol: SIGNING_PROTOCOL,
        targetKind: built.manifest.targetKind,
        artifactId: built.manifest.artifactId,
        artifactVersion: built.manifest.artifactVersion,
        signingMode,
        provider,
        timestampUrl: safeTsa,
        fileCount: built.manifest.fileCount,
        nativeSignableCount: nativeTargets.length,
        merkleDigest: built.manifest.merkleDigest,
        steps
    };
}

/** Execute a built native OS signing plan (or preview cleanly with dryRun: true). */
export async function executeSigningPlan(plan, {
    dryRun = true,
    cwd = process.cwd(),
    signal,
    runner = runProcess
} = {}) {
    if (!plan || !Array.isArray(plan.steps)) {
        throw new ArcaneError(ERROR_CODES.usage, 'A valid signing execution plan with steps is required.');
    }
    const results = [];
    for (const step of plan.steps) {
        throwIfAborted(signal);
        if (!step.executable || !Array.isArray(step.args)) {
            results.push({kind: step.kind, status: 'skipped-non-executable', detail: step});
            continue;
        }
        if (dryRun) {
            results.push({
                kind: step.kind,
                status: 'dry-run',
                executable: step.executable,
                args: step.args,
                targetFile: step.targetFile
            });
            continue;
        }
        const proc = await runner(step.executable, step.args, {cwd, signal});
        results.push({
            kind: step.kind,
            status: 'executed',
            executable: step.executable,
            targetFile: step.targetFile,
            exitCode: proc?.code ?? 0
        });
    }
    return {
        ok: true,
        dryRun,
        provider: plan.provider,
        signingMode: plan.signingMode,
        targetKind: plan.targetKind,
        artifactId: plan.artifactId,
        stepCount: results.length,
        results
    };
}

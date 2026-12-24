# Shared Artifact Signing for Arcane OS Apps and Roshi MCPs

Protocol: `arcane-artifact-signing/1`
Schema: `schemas/arcane-signing-manifest.schema.json`
Engine: `src/signing/artifact-signing.mjs`
CLI: `arcane sign doctor | keygen | manifest | verify | plan`

The Arcane OS SDK provides one lean, native-OS signing and verification engine shared across BOTH:

1. **Arcane OS Applications (`targetKind: "arcane-app"`)**: `windows-x64` executables/DLLs, `windows-msix` Microsoft Store packages, `macos-arm64` bundles, and `.arcane-app.tar.gz` release payloads.
2. **Roshi MCPs and Plugins (`targetKind: "roshi-mcp"`)**: Python/Node MCP server bundles, `.claude-plugin/plugin.json` / `roshi-mcp.json` plugin directories, and native helper binaries/scripts (`.exe`, `.dll`, `.ps1`, `.dylib`, `.so`) distributed via `roshi-environment-mcp`.

## 1. Native OS Signing Tools Only

Zero third-party SaaS signing lock-in:

- **Windows (`signtool-authenticode`)**: Uses Windows SDK `signtool.exe` (`sign /fd SHA256 /tr <https-tsa> /td SHA256 /sha1 <thumbprint>` + `verify /pa /v`). Certificate selection uses Windows certificate store thumbprints only (never raw PFX passwords on the command line).
- **Windows Store (`microsoft-store-msix`)**: Pairs with `arcane build --target windows-msix` (`docs/microsoft-store-msix.md`) so Microsoft Partner Center signs uploaded `.msix` packages automatically.
- **macOS (`macos-codesign`)**: Uses Apple's native `/usr/bin/codesign` (`--force --options runtime --timestamp --sign <Developer ID>` + `--verify --deep --strict`). Ad-hoc identity `"-"` is permitted only in `development` mode and strictly blocked in `production`.
- **Linux (`linux-gpg`)**: Uses native `gpg` (`--batch --yes --armor --detach-sign --digest-algo SHA256` + `--verify`) over `SHA256SUMS.txt`.
- **Cross-OS Manifest Attestation (`ed25519-manifest`)**: Built-in Node `node:crypto` Ed25519 detached signature over `arcane-signing-manifest.json` + `SHA256SUMS.txt`, providing identical offline tamper verification across Windows, macOS, and Linux for both Arcane OS Apps and Roshi MCPs.

## 2. Fail-Closed Signing Modes

Every signing operation declares an explicit `signingMode`:

- `development`: Local developer builds and internal test keys.
- `unsigned-local-test`: Explicit unsigned test verification (SHA-256 content manifest without production cryptographic claims).
- `production`: Strictly rejects self-signed certificates (`selfSigned: true`), rejects `manifest-only`, rejects macOS ad-hoc `"-"` identities, and requires an explicit SSRF-safe `https://` RFC 3161 timestamp server URL for Windows `signtool-authenticode`.

Verification (`verifySignedDirectory` / `arcane sign verify`) accepts `--allowed-modes` (for example `--allowed-modes production`) so a development or unsigned-local-test manifest can never pass a production verification check.

## 3. Quick CLI Walkthrough

```sh
# 1. Inspect native OS signing tools (signtool.exe, makeappx.exe, codesign, gpg) and Ed25519 readiness
arcane sign doctor --output json

# 2. Generate an Ed25519 release signing key pair outside the repository
arcane sign keygen --out-dir ../private-keys --name twin-release --output json

# 3. Sign an Arcane OS App or Roshi MCP release directory
arcane sign manifest --dir ./build/windows-x64/my-app --target-kind arcane-app --signing production --provider ed25519-manifest --key ../private-keys/twin-release.key.pem --output json
arcane sign manifest --dir ./dist/roshi-agent-board-mcp --target-kind roshi-mcp --signing production --provider ed25519-manifest --key ../private-keys/twin-release.key.pem --output json

# 4. Verify offline (catches modified bytes, missing files, unexpected extra files, wrong key, or wrong mode)
arcane sign verify --dir ./dist/roshi-agent-board-mcp --public-key ../private-keys/twin-release.pub.pem --allowed-modes production --output json

# 5. Preview (or run with --execute) native Windows signtool.exe signing over native binaries
arcane sign plan --dir ./build/windows-x64/my-app --signing production --provider signtool-authenticode --cert-thumbprint <40-hex-thumbprint> --timestamp-url https://timestamp.digicert.com --output json

# 6. Build and verify desktop apps directly with --signing development or --signing production
# Windows (uses signtool.exe via ARCANE_WINDOWS_CERT_THUMBPRINT, ARCANE_SIGN_TIMESTAMP_URL, ARCANE_SIGN_EXECUTE=1):
arcane build --target windows-x64 --signing production
# macOS (uses codesign via ARCANE_MACOS_SIGN_IDENTITY, ARCANE_MACOS_ENTITLEMENTS, ARCANE_SIGN_EXECUTE=1):
arcane build --target macos-arm64 --signing production
```

## 4. Security Boundaries

- **Zero Secrets in Manifests or Plans**: Private keys, PFX passwords, and tokens are never written into `arcane-signing-manifest.json`, `arcane-signing-manifest.sig.json`, or signing plans.
- **Strict Symlink Rejection**: `createSigningManifest` and `verifySignedDirectory` fail closed if any symbolic link appears inside the signed artifact tree.
- **SSRF-Safe Timestamp URLs**: `validateTimestampServerUrl` enforces `https://` only and rejects embedded credentials, `localhost`, `.local`/`.internal` domains, and private/loopback/link-local/IPv6 literal addresses.

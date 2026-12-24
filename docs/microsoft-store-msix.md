# Microsoft Store MSIX Packaging (`windows-msix`)

The `windows-msix` target packages an Arcane OS application and its Windows x64 WebView2/Node SEA host into an unsigned, Microsoft Store-compliant `.msix` package ready for upload to [Microsoft Partner Center](https://partner.microsoft.com/dashboard).

Because Microsoft Store re-signs submitted `.msix` packages automatically during Store ingestion at zero certificate cost to the publisher, the SDK produces an unsigned `.msix` directly using the Windows SDK's `makeappx.exe` without requiring an EV code-signing certificate or self-signed certificate stamping.

## Prerequisites

- **Windows 10 or Windows 11 host** (for `makeappx.exe`)
- **Windows 10/11 SDK** installed (for example `C:\Program Files (x86)\Windows Kits\10\bin\10.0.26100.0\x64\makeappx.exe` or `10.0.19041.0`), or an explicit `ARCANE_MAKEAPPX_PATH` environment variable pointing to `makeappx.exe`
- **No Arcane OS source checkout required**: `windows-msix` uses the installed `arcane-os` SDK provider directly (`src/native/windows-msix-provider.mjs`) and reuses the `windows-x64` precompiled host asset

Verify toolchain readiness anytime with:

```sh
npm exec -- arcane native-doctor --target windows-msix
```

`native-doctor --target windows-msix` reports:
- `makeappxPath` and Windows SDK version detected
- Whether Partner Center `windowsStore` identity fields are configured or currently using local staging placeholders (warnings only — local unsigned test builds still succeed)
- Host OS and SDK runtime readiness

## Configuring `windowsStore` in `arcane-package.json`

Declare `windows-msix` in `arcane-app.json` under `targets` (alongside `browser`), and optionally configure `windowsStore` in `arcane-package.json`:

```json
{
  "schemaVersion": 1,
  "id": "my-app",
  "displayName": "My App",
  "version": "1.2.3",
  "entry": "index.html",
  "strategy": "static",
  "include": ["img/icon.png", "index.html", "manifest.json", "modules"],
  "exclude": [],
  "shared": ["browser-runtime"],
  "windowsStore": {
    "identityName": "TheWizardNexus.MyApp",
    "publisher": "CN=XXXXXXXX-XXXX-XXXX-XXXX-XXXXXXXXXXXX",
    "publisherDisplayName": "The Wizard Nexus",
    "displayName": "My App",
    "description": "My Arcane OS Windows application.",
    "applicationId": "App",
    "version": "1.2.3.0"
  }
}
```

### Field reference

| Field | Default when omitted | Partner Center source / notes |
|---|---|---|
| `identityName` | Sanitized `<publisher.id>.<appId>` placeholder | **Product management → Product identity → Package/Identity/Name** (3–50 chars `[A-Za-z0-9.-]`). |
| `publisher` | `CN=00000000-0000-0000-0000-000000000000` placeholder | **Product management → Product identity → Package/Identity/Publisher** (`CN=...`). |
| `publisherDisplayName` | `descriptor.publisher.name` (or `Arcane Local Staging`) | **Product management → Product identity → Package/Properties/PublisherDisplayName**. |
| `displayName` | `descriptor.displayName` (or `appId`) | Store and Start menu display title. |
| `description` | `descriptor.description` | Store visual element description. |
| `applicationId` | `App` | Alphanumeric `[A-Za-z][A-Za-z0-9]*` identifier inside `AppxManifest.xml`. |
| `version` | Normalized from `descriptor.version` | Strictly normalized to 4-part MSIX format `major.minor.build.0` (each component `0..65535`; the 4th segment is always `0` per Microsoft Store requirements). |

When `identityName` or `publisher` are omitted, local staging builds succeed cleanly and record `store.partnerCenterConfigured: false` along with `store.placeholders` and diagnostic warnings in `arcane-native.json` and the build result.

You can also override fields at build time via `arcane build --target windows-msix` CLI options (`--store-identity`, `--store-publisher`, `--store-publisher-display-name`, `--store-display-name`, `--store-description`, `--store-application-id`, `--store-version`) or programmatically via `buildApplication({ ..., windowsStore })`.

## Building the `.msix` Package

```sh
npm run import-map
npm exec -- arcane build --target windows-msix
```

The builder:
1. Assembles the verified `windows-x64` WebView2 + Node SEA Core payload (`<Executable>.exe`, WebView2 DLLs, `runtime/`, `app/`, `node_modules/arcane-os/`).
2. Generates valid Store PNG tile assets (`Assets/Square44x44Logo.png`, `Assets/Square150x150Logo.png`, `Assets/StoreLogo.png`, `Assets/Wide310x150Logo.png`) from `native.icon` (PNG/ICO, with automatic fallback rasterization when `native.icon` is non-raster such as SVG).
3. Writes an XML-escaped Store-compliant `AppxManifest.xml` (`Windows.Desktop` bridge, `MinVersion="10.0.19041.0"`, `MaxVersionTested="10.0.26100.0"`, `rescap:Capability Name="runFullTrust"`).
4. Packs the staged directory using `makeappx.exe pack /o /h SHA256` into `<outputRoot>/<appId>-<version>-windows-x64.msix` (default `build/windows-msix/<appId>-<major.minor.build.0>-windows-x64.msix`) and publishes the staged payload under `<outputRoot>/<appId>/`.

## Zero-Cost Microsoft Store Submission Workflow

1. **Reserve your app name** in Microsoft Partner Center and copy **Identity Name**, **Publisher (`CN=...`)**, and **PublisherDisplayName** from *Product identity*.
2. **Add `windowsStore`** to `arcane-package.json` and ensure `arcane-app.json` includes `"windows-msix"` in `targets`.
3. **Run preflight**: `npm exec -- arcane native-doctor --target windows-msix` — verify `ready: true` and `store.partnerCenterConfigured: true`.
4. **Build the package**: `npm exec -- arcane build --target windows-msix`.
5. **Upload the unsigned `.msix`** (`build/windows-msix/<appId>-<version>-windows-x64.msix`) to your Partner Center submission's **Packages** section. Microsoft Store validates and signs the package with its Store-trusted certificate automatically at zero cost.

> **Note:** Because Store packages are unsigned prior to Partner Center ingestion, `arcane run --target windows-msix` is intentionally unsupported (`ARCANE_NATIVE_RUN_UNSUPPORTED`). Use `arcane run --target windows-x64` to test the desktop application locally before packing for the Store.

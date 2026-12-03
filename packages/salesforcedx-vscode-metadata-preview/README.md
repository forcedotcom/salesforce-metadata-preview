# Salesforce Metadata Previewer

VS Code extension for previewing Salesforce metadata in a browser-backed org flow.

## What It Does

- Adds the `Preview in Org` editor title action when the active file is supported.
- Runs `sf.metadata.preview` to orchestrate:
  - preview org discovery/creation
  - metadata deployment from `force-app/main/default`
  - optional permission set assignment (plugin-driven)
  - browser launch to the resolved metadata URL
- Watches workspace source changes and marks preview orgs dirty to force redeploy when needed.

## Supported Metadata Files

Support comes from `@salesforce/metadata-preview-core` and currently includes:

- `*.app-meta.xml`
- `*.flow-meta.xml`
- `*.flexipage-meta.xml`
- `*.object-meta.xml`
- `*.cls`
- `*.bot-meta.xml`
- `*.permissionset-meta.xml`

## Requirements

- VS Code `^1.85.0`
- Salesforce CLI with an authenticated default org
- Salesforce DX project that contains `force-app/main/default`

## Command

- `sf.metadata.preview` - preview the selected/active metadata file in org.
  - **Invoked with no file** (no URI argument and no active editor — e.g. Agentforce Vibes' "Create preview org"
    button): instead of erroring, it provisions/reuses a preview org and opens its **home page**
    (`/lightning/page/home`, frontdoored into the org). The loading panel opens and routes the result exactly like a
    file preview.
  - **Returns a `PreviewResult`** to a programmatic `executeCommand` caller —
    `{ status: 'ok'; frontdoorUrl }` | `{ status: 'no-plugin' }` | `{ status: 'failed'; reason; … }`. The returned
    promise carries the **first** result only (a later "Try Again" retry runs after the caller's `await` settles and is
    out of the return channel). The **only** `undefined` return is the "already in progress" early-return. The UI side
    effects (Simple Browser on `ok`, in-panel error on `failed`, dispose on `no-plugin`) are unchanged for human
    callers.
- `sf.metadata.preview.isSupported` - a **programmatic-only** probe (palette-hidden via `when: false`) that takes a
  `filePath` and returns `boolean` — whether any plugin handles that path (a thin wrapper over the engine's plugin
  lookup). An empty or non-string argument returns `false`. Intended for callers (e.g. Agentforce Vibes) to gate a
  per-file "preview in an org" action; not a human-facing action.
- `sf.metadata.preview.hasValidOrg` - a **programmatic-only** probe (palette-hidden via `when: false`) that takes **no
  arguments** and returns `{ hasValidOrg: boolean }` — whether a non-expired preview org already exists for the current
  source org + project, judged expiry-only with no network round-trip (a thin wrapper over
  `PreviewEngine.hasValidPreviewOrg`). The return is an **object**, not a bare boolean, so the contract can gain fields
  later without breaking a caller's type narrowing. Intended for cross-repo callers (e.g. Agentforce Vibes) to seed
  their preview-org state as "openable"; not a human-facing action.

### Seed data

- After a deploy the core adds sample records to the preview org. The setting `salesforce.metadataPreview.seedDataEnabled` (boolean, default `true`) turns it off. The host passes it as `seedData: { enabled }` on every `preview()` call; an absent option means on.
- Plan files live in `<project root>/.seed-plan/`. The folder has its own `.gitignore` (`*`), so plans are not committed.
- The extension ignores changes inside `.seed-plan/`, so a plan write does not mark the org dirty.
- The core never writes outside `.seed-plan/`. It never deletes org records.

### Loading panel lifecycle

Running `sf.metadata.preview` opens a dedicated **"Preview"** webview (`PreviewLoadingPanel`,
`viewType: sf.metadata.preview.loading`, tab branded with the built-in `play` codicon) **before** the engine runs,
and wires it into `VSCodeUIService` via
`setPanel`. As the core pipeline reports stages, the panel renders a dynamic **"Stage N of M"** stepper (M varies:
a warm org that skips deploy/perms shows fewer stages). Because this host renders **progress and failures in-panel**,
`VSCodeUIService` sets `rendersPreviewFailures = true`, which makes core skip its native failure toasts and makes the
adapter's own `withProgress` run the task **without** a native notification spinner (the stepper is the progress
surface). The panel uses a strict CSP (`default-src 'none'` with a
per-load `crypto` nonce) and only `var(--vscode-*)` colors (it re-renders on theme change), and inlines the
self-contained brand SVG from `media/preview-loading.svg` — so `media/` must ship in the `.vsix` (see
`.vscodeignore`). On success the panel disposes and hands off to the Simple Browser showing the org; on `no-plugin`
it disposes (that message is **un-gated** — the extension relies on the toast since there is no in-panel `no-plugin`
state). A concurrent preview disposes the prior panel and clears the
panel reference so panels don't leak.

On a pipeline **`failed`** result the panel is **not** disposed: it switches to an in-place **error render mode**
(`showError`) that swaps to a polished error layout — the "unplugged" brand SVG from `media/preview-error.svg`, a
friendly title mapped from the failure `code` (see `previewErrorView.ts`), the engine's verbatim `reason` as the
body, a **"Try Again"** button shown only when the failure is `retryable`, and a collapsible **"Stack Trace"**
`<details>` section shown only when the result carries diagnostic `detail`. The error layout reuses the same strict
CSP + fresh per-load nonce and re-renders (with its payload re-posted on the readiness handshake) on theme change,
exactly like the loading layout.

- **Protocol:** the error webview posts a new `{ type: 'retry' }` message (joining `{ type: 'ready' }` and
  `{ type: 'stage' }`). The panel's single `onDidReceiveMessage` handler is **whitelist-validated** — `ready` drives
  the handshake, `retry` invokes a host-supplied callback **only** while in error mode with a callback registered, and
  any other message is ignored — so an unexpected inbound message can never drive host behavior.
- **XSS:** the server-influenced strings (`reason`/`message` and `detail`) are never interpolated into the error HTML;
  the inline script writes them via `textContent` only and toggles the Retry button / stack-trace visibility via
  `classList`, and the controls are wired with `addEventListener` (never inline `on*`) — no server value reaches an
  `innerHTML` sink.
- **Retry lifecycle:** "Try Again" re-runs `engine.preview({ filePath })` on the **same** panel via the host callback,
  reentrancy-guarded on the command's `isExecuting`. Retry-to-success disposes the panel and hands off to Simple
  Browser; a repeated failure re-shows the error on the same panel (no new panel). `isExecuting` is always reset even
  though the error panel stays open, so retry and a fresh invocation are never wedged; a fresh invocation still
  disposes the retained error panel.
- **Theme-token deviation (deliberate):** the error title maps the Figma crimson to `var(--vscode-errorForeground)`
  (not a hard-coded hex) so it reads in Light/Dark/High-Contrast; the only hard-coded colors remain the SVG's own
  brand gradient.

## Development

### Build And Package

```bash
npm run compile
npm run bundle:extension
npm run package
```

### Run Tests And Lint

```bash
npm run test
npm run test:coverage
npm run lint
```

### Run In Extension Host

1. Open this package in VS Code.
2. Press `F5` to launch Extension Development Host.
3. Open a supported metadata file in a Salesforce project.
4. Use `Preview in Org` from the editor title.

## Scripts

- `npm run compile` - compile TypeScript
- `npm run watch` - watch mode compilation
- `npm run bundle:extension` - bundle extension entrypoint with esbuild
- `npm run vscode:prepublish` - prepublish bundling hook
- `npm run test` - run Jest tests
- `npm run test:coverage` - run tests with coverage
- `npm run test:watch` - run tests in watch mode
- `npm run lint` - run ESLint
- `npm run lint:fix` - auto-fix ESLint issues
- `npm run clean` - remove build artifacts
- `npm run package` - compile, bundle, and create VSIX

## License

Apache-2.0

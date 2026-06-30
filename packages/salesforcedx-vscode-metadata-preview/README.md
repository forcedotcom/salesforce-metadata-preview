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

- `sf.metadata.preview` - preview the selected/active metadata file in org

### Loading panel lifecycle

Running `sf.metadata.preview` opens a dedicated **"Preview"** webview (`PreviewLoadingPanel`,
`viewType: sf.metadata.preview.loading`, tab branded with the built-in `play` codicon) **before** the engine runs,
and wires it into `VSCodeUIService` via
`setPanel`. As the core pipeline reports stages, the panel renders a dynamic **"Stage N of M"** stepper (M varies:
a warm org that skips deploy/perms shows fewer stages). The panel uses a strict CSP (`default-src 'none'` with a
per-load `crypto` nonce) and only `var(--vscode-*)` colors (it re-renders on theme change), and inlines the
self-contained brand SVG from `media/preview-loading.svg` — so `media/` must ship in the `.vsix` (see
`.vscodeignore`). On success the panel disposes and hands off to the Simple Browser showing the org; on
failure/no-plugin it disposes (existing toasts surface the message). A concurrent preview disposes the prior panel
and clears the panel reference so panels don't leak.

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

Copyright (c) Salesforce

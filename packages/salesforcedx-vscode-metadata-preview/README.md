# Salesforce Metadata Previewer

VS Code extension for previewing Salesforce metadata in a browser-backed org flow.

## What It Does

- Adds the `Preview in Org` editor title action when the active file is supported.
- Runs `sf.metadata.preview` to orchestrate:
  - preview org discovery/creation
  - metadata deployment from `force-app/main/default`
  - optional permission set assignment (plugin-driven)
  - launch to the resolved metadata URL in the VS Code embedded browser
- Watches workspace source changes and marks preview orgs dirty to force redeploy when needed.

## Architecture

This extension is the VS Code host adapter for `@salesforce/metadata-preview-core`. Its job is small: implement the SDK's platform interfaces, wire them into a `VSCodePlatformContext`, then start the runtime.

- [src/platform/](src/platform/) — VS Code implementations of SDK interfaces (`VSCodeFileSystem`, `VSCodeLogger`, `VSCodePreviewOrgStore`, `VSCodeSourceOrgResolver`, `VSCodePlatformContext`)
- [src/commands/](src/commands/) — `sf.metadata.preview` command wiring
- [src/watchers/](src/watchers/) — file-system watchers that mark preview orgs dirty on local change

See [../../docs/DESIGN_ONE_PAGER.md](../../docs/DESIGN_ONE_PAGER.md) for the full design.

## Supported Metadata Files

Support comes from the built-in plugins in `@salesforce/metadata-preview-core` and currently includes:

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

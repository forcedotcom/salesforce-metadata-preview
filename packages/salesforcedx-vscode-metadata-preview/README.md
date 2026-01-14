# Salesforce Metadata Previewer

VS Code extension for previewing Salesforce metadata directly in your org.

## Features

- **One-Click Preview**: Preview Salesforce metadata files directly in your org with a single click
- **Plugin Architecture**: Extensible plugin system for supporting different metadata types
- **Automatic Deployment**: Automatically deploys metadata to your org before preview
- **Permission Set Assignment**: Optionally assigns permission sets during preview

## Supported Metadata Types

- Custom Applications (`.app-meta.xml`)

## Usage

1. Open a supported Salesforce metadata file
2. Click the "Preview in Org" button in the editor title bar
3. The extension will:
   - Deploy the metadata to your default org
   - Assign necessary permission sets (if configured by the plugin)
   - Open the preview in your browser

## Requirements

- VS Code 1.85.0 or higher
- Salesforce CLI with authenticated org
- Salesforce DX project structure

## Commands

- `sf.metadata.preview`: Preview the current metadata file in your org

## Development

### Building

```bash
npm run compile        # Build in development mode with source maps
npm run compile:prod   # Build in production mode (minified)
npm run watch          # Watch mode for development
```

### Packaging

```bash
npm run package        # Create VSIX package
```

The VSIX file will be created in the package directory and can be installed in VS Code.

### Running in Development

1. Open this folder in VS Code
2. Press `F5` to start Extension Development Host
3. Open a Salesforce project with metadata files
4. Open a supported metadata file and click "Preview in Org"

## Architecture

This extension integrates several packages:

- **Core** (`@salesforce/salesforcedx-preview-core`): Shared interfaces and utilities
- **Org Utils** (`@salesforce/salesforcedx-preview-org-utils`): Salesforce org operations
- **Plugins** (`@salesforce/salesforcedx-metadata-preview-plugins`): Metadata preview implementations
- **Extension**: VS Code integration layer with UI service implementation

## Extension Structure

```
src/
├── extension.ts              # Extension activation
├── commands/
│   └── previewMetadata.ts    # Preview command implementation
├── framework/
│   └── pluginManager.ts      # Plugin management
├── ui/
│   └── VSCodeUIService.ts    # VS Code UI service implementation
└── watchers/
    └── watcherHandlers.ts    # File system watcher handlers
```

## Configuration

The extension automatically:

- Detects the default Salesforce org
- Uses the project's `force-app/main/default` directory for deployment
- Assigns permission sets based on plugin configuration

## Scripts

- `npm run compile` – Build in development mode
- `npm run compile:prod` – Build in production mode
- `npm run watch` – Watch mode for development
- `npm run lint` – Run ESLint
- `npm run clean` – Remove build artifacts
- `npm run package` – Create VSIX package

## License

Copyright (c) Salesforce

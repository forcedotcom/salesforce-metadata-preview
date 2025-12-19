# Monorepo Restructure Plan

## Objective

Make only `salesforcedx-preview-core` publicly consumable from npm while keeping `org-utils` and VSCode extension private. Move plugins package to separate repository.

## Architecture Overview

### Current Structure

```
salesforce-metadata-previewer/ (monorepo)
├── packages/
│   ├── salesforcedx-preview-core/          (private)
│   ├── salesforcedx-preview-org-utils/     (private)
│   ├── salesforcedx-metadata-preview-plugins/ (private)
│   └── salesforcedx-vscode-metadata-preview/ (private)
```

### Target Structure

```
salesforce-metadata-previewer/ (monorepo)
├── packages/
│   ├── salesforcedx-preview-core/          (PUBLIC - npm published)
│   ├── salesforcedx-preview-org-utils/     (PRIVATE)
│   └── salesforcedx-vscode-metadata-preview/ (PRIVATE)

salesforce-metadata-preview-plugins/ (separate repo)
├── packages/
│   ├── plugin-custom-application/
│   ├── plugin-apex-class/
│   ├── plugin-flow/
│   └── ... (other plugin implementations)
```

## Changes Required

### 1. Update `packages/salesforcedx-preview-core/package.json`

**Actions:**

- Remove `"private": true`
- Add npm package metadata:
  ```json
  {
    "repository": {
      "type": "git",
      "url": "https://github.com/forcedotcom/salesforce-metadata-previewer",
      "directory": "packages/salesforcedx-preview-core"
    },
    "author": "Salesforce",
    "keywords": ["salesforce", "metadata", "preview", "sdk", "plugin"],
    "homepage": "https://github.com/forcedotcom/salesforce-metadata-previewer#readme",
    "bugs": "https://github.com/forcedotcom/salesforce-metadata-previewer/issues",
    "files": ["out/src", "README.md", "LICENSE"]
  }
  ```
- Create `.npmignore` file to exclude:
  - `*.tsbuildinfo`
  - `src/` (only publish compiled `out/`)
  - Test files
  - Coverage reports

### 2. Update `packages/salesforcedx-preview-org-utils/package.json`

**Actions:**

- Keep `"private": true"`
- Update dependencies:
  ```json
  "dependencies": {
    "@salesforce/core": "^8.24.0",
    "@salesforce/salesforcedx-preview-core": "^0.0.1",  // Change from file: to published version
    "@salesforce/source-deploy-retrieve": "^12.31.0"
  }
  ```
- For local development, use npm workspace override or link

### 3. Update `packages/salesforcedx-vscode-metadata-preview/package.json`

**Actions:**

- Keep `"private": true"`
- Update dependencies:
  ```json
  "dependencies": {
    "@salesforce/core": "^8.24.0",
    "@salesforce/salesforcedx-preview-core": "^0.0.1",  // Change from file:
    "@salesforce/salesforcedx-preview-org-utils": "file:../salesforcedx-preview-org-utils",
    "minimatch": "^9.0.5"
  }
  ```
- Remove `@salesforce/salesforcedx-metadata-preview-plugins` dependency

### 4. Remove Plugins Package from Monorepo

**Actions:**

- Move `packages/salesforcedx-metadata-preview-plugins/` to separate repository
- Update VSCode extension to either:
  - Option A: Bundle example plugins directly in the extension
  - Option B: Load plugins from separate npm packages
  - Option C: Allow plugin discovery from workspace

### 5. Update Root `package.json`

**Actions:**

- Add publish scripts:
  ```json
  "scripts": {
    "publish:core": "cd packages/salesforcedx-preview-core && npm publish",
    "publish:core:dry-run": "cd packages/salesforcedx-preview-core && npm publish --dry-run"
  }
  ```

### 6. Update `lerna.json`

**Actions:**

- Add command configuration for selective publishing:
  ```json
  {
    "version": "0.0.1",
    "npmClient": "npm",
    "packages": ["packages/*"],
    "command": {
      "publish": {
        "ignoreChanges": ["*.md", "*.test.ts"],
        "message": "chore(release): publish %s"
      }
    }
  }
  ```

### 7. Create `.npmignore` for `preview-core`

**File:** `packages/salesforcedx-preview-core/.npmignore`

```
src/
*.tsbuildinfo
*.test.ts
*.spec.ts
coverage/
.vscode/
tsconfig.json
node_modules/
```

### 8. Update README.md

**Actions:**

- Document new architecture with plugins in separate repo
- Add section "Consuming the SDK":
  ```bash
  npm install @salesforce/salesforcedx-preview-core
  ```
- Update plugin creation guide to reference separate repository
- Add instructions for local development with workspace links

### 9. Create Plugin Repository Setup Guide

**New file:** `PLUGIN_REPOSITORY_SETUP.md`

- Instructions for creating new plugin repository
- Example package.json structure
- How to consume published `preview-core`
- Example plugin implementations

## Development Workflow

### Local Development (Before Publishing)

```bash
# Install dependencies
npm install

# Build all packages
npm run compile

# Watch mode
npm run watch

# Use workspace references (current behavior)
```

### After First Publish

```bash
# In this monorepo
npm install  # org-utils and extension will use published core from npm

# In plugins repository
npm install @salesforce/salesforcedx-preview-core
```

### Local Development with Unpublished Core Changes

```bash
# Option 1: Use npm link
cd packages/salesforcedx-preview-core
npm link

cd ../salesforcedx-preview-org-utils
npm link @salesforce/salesforcedx-preview-core

# Option 2: Use workspace protocol (keep current setup for dev)
# In org-utils/package.json:
"dependencies": {
  "@salesforce/salesforcedx-preview-core": "workspace:*"
}
```

## Publishing Checklist

### Before First Publish

- [ ] Update version numbers
- [ ] Add LICENSE file to preview-core
- [ ] Add comprehensive README to preview-core
- [ ] Create CHANGELOG.md
- [ ] Test package with `npm pack`
- [ ] Verify published files with `npm publish --dry-run`
- [ ] Set up npm organization (@salesforce)
- [ ] Configure npm access/permissions

### Publishing Steps

1. Build all packages: `npm run compile`
2. Run tests (when available)
3. Dry run: `npm run publish:core:dry-run`
4. Publish: `npm run publish:core`
5. Verify on npmjs.com
6. Update dependent packages to use published version
7. Tag release in git

## Benefits

✅ **Clean SDK boundary** - Only interfaces and types are public
✅ **Org-utils stays private** - Salesforce-specific logic is internal
✅ **VSCode extension stays private** - Implementation details hidden
✅ **Plugin teams have clean SDK** - Separate repo with minimal dependencies
✅ **Independent plugin versioning** - Teams can release plugins independently
✅ **Monorepo benefits maintained** - Core development stays streamlined
✅ **Third-party extensibility** - Anyone can create preview plugins

## Risks & Mitigations

### Risk: Breaking changes in core affect plugins

**Mitigation:** Semantic versioning, deprecation warnings, changelog

### Risk: Local development becomes complex

**Mitigation:** Document workspace linking, maintain dev scripts

### Risk: Version drift between packages

**Mitigation:** Lerna version management, CI/CD checks

## Future Considerations

- Add plugin registry/discovery mechanism
- Version compatibility checks between core and plugins
- Plugin validation/certification process
- Automated publishing via CI/CD
- Beta/alpha channel for core package

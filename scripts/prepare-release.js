#!/usr/bin/env node

/**
 * prepare-release.js: Release preparation script
 *
 * Usage:
 *   node scripts/prepare-release.js --package <preview-core|vscode-ext> --bump <patch|minor|major> [--version <explicit>]
 *
 * Bumps the version in the target package's package.json, and if bumping preview-core,
 * updates dependency references in downstream packages.
 * Outputs a JSON manifest to stdout.
 */

import { readFileSync, writeFileSync } from 'fs';
import { resolve, join, relative, dirname } from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const REPO_ROOT = resolve(__dirname, '..');

const PACKAGE_MAP = {
  'preview-core': {
    dir: 'metadata-preview-core',
    name: '@salesforce/metadata-preview-core'
  },
  'vscode-ext': {
    dir: 'salesforcedx-vscode-metadata-preview',
    name: 'salesforcedx-vscode-metadata-preview'
  }
};

// Packages that depend on preview-core
const PREVIEW_CORE_DEPENDENTS = ['salesforcedx-vscode-metadata-preview'];

function parseArgs(argv) {
  const args = {};
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === '--package' && argv[i + 1]) {
      args.package = argv[++i];
    } else if (argv[i] === '--bump' && argv[i + 1]) {
      args.bump = argv[++i];
    } else if (argv[i] === '--version' && argv[i + 1]) {
      args.version = argv[++i];
    }
  }
  return args;
}

function bumpVersion(currentVersion, bumpType) {
  const parts = currentVersion.split('.');
  if (parts.length !== 3 || parts.some(p => isNaN(Number(p)))) {
    throw new Error(`Invalid version format "${currentVersion}". Expected x.y.z`);
  }
  let [major, minor, patch] = parts.map(Number);
  switch (bumpType) {
    case 'major':
      major++;
      minor = 0;
      patch = 0;
      break;
    case 'minor':
      minor++;
      patch = 0;
      break;
    case 'patch':
      patch++;
      break;
    default:
      throw new Error(`Invalid bump type "${bumpType}". Must be patch, minor, or major.`);
  }
  return `${major}.${minor}.${patch}`;
}

function validateVersion(version) {
  const parts = version.split('.');
  if (parts.length !== 3 || parts.some(p => isNaN(Number(p)) || Number(p) < 0)) {
    throw new Error(`Invalid explicit version "${version}". Expected x.y.z with non-negative integers.`);
  }
}

function readPackageJson(packageDir) {
  const filePath = join(REPO_ROOT, 'packages', packageDir, 'package.json');
  const content = readFileSync(filePath, 'utf8');
  return { filePath, data: JSON.parse(content) };
}

function writePackageJson(filePath, data) {
  writeFileSync(filePath, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

function main() {
  const args = parseArgs(process.argv);

  if (!args.package) {
    console.error('Error: --package is required. Must be one of: preview-core, vscode-ext');
    process.exit(1);
  }

  if (!PACKAGE_MAP[args.package]) {
    console.error(`Error: Unknown package "${args.package}". Must be one of: preview-core, vscode-ext`);
    process.exit(1);
  }

  if (!args.bump && !args.version) {
    console.error('Error: Either --bump or --version is required.');
    process.exit(1);
  }

  if (args.bump && !['patch', 'minor', 'major'].includes(args.bump)) {
    console.error(`Error: Invalid bump type "${args.bump}". Must be patch, minor, or major.`);
    process.exit(1);
  }

  const pkgInfo = PACKAGE_MAP[args.package];
  const { filePath, data } = readPackageJson(pkgInfo.dir);
  const oldVersion = data.version;

  let newVersion;
  if (args.version) {
    validateVersion(args.version);
    newVersion = args.version;
  } else {
    newVersion = bumpVersion(oldVersion, args.bump);
  }

  // Update the target package version
  data.version = newVersion;
  writePackageJson(filePath, data);

  const updatedFiles = [relative(REPO_ROOT, filePath)];

  // If bumping preview-core, update dependency references in downstream packages
  if (args.package === 'preview-core') {
    for (const depDir of PREVIEW_CORE_DEPENDENTS) {
      const dep = readPackageJson(depDir);
      let changed = false;

      for (const depType of ['dependencies', 'devDependencies', 'peerDependencies']) {
        const deps = dep.data[depType];
        if (deps && deps['@salesforce/metadata-preview-core'] !== undefined) {
          deps['@salesforce/metadata-preview-core'] = `^${newVersion}`;
          changed = true;
        }
      }

      if (changed) {
        writePackageJson(dep.filePath, dep.data);
        updatedFiles.push(relative(REPO_ROOT, dep.filePath));
      }
    }
  }

  const manifest = {
    package: pkgInfo.name,
    oldVersion,
    newVersion,
    updatedFiles
  };

  console.log(JSON.stringify(manifest, null, 2));
}

main();

# Custom Config Files in sfdx-core

A comprehensive guide to creating custom configuration files for managing preview orgs (or any custom data) using sfdx-core's `ConfigFile` pattern.

## Table of Contents

1. [Overview](#overview)
2. [Why Use ConfigFile?](#why-use-configfile)
3. [Implementation Guide](#implementation-guide)
4. [CRUD Operations](#crud-operations)
5. [Advanced Features](#advanced-features)
6. [Best Practices](#best-practices)
7. [Managing Multiple Related Configs](#managing-multiple-related-configs)

---

## Overview

**ConfigFile** is sfdx-core's abstraction for managing JSON configuration files with:

- ✅ Automatic encryption for sensitive fields
- ✅ File locking for concurrent access
- ✅ Last-Write-Wins (LWW) conflict resolution
- ✅ Global (`~/.sfdx/`) or local (project) storage
- ✅ Async/sync API support

### Where Config Files Live

- **Global:** `~/.sfdx/<filename>.json` (user-specific data)
- **Local:** `<project>/.sfdx/<filename>.json` (project-specific data)

---

## Why Use ConfigFile?

### ❌ Don't Store Preview Org Data in AuthInfo

`AuthInfoConfig` (`~/.sfdx/<username>.json`) is **only for authentication data**:

- orgId, username, accessToken, refreshToken, etc.
- Tightly coupled to auth flow
- Modifying it could break core functionality

### ✅ Create a Custom ConfigFile Instead

Follow the pattern used by `SandboxOrgConfig` and `OrgUsersConfig`:

```typescript
// Example: SandboxOrgConfig stores sandbox-specific metadata
~/.sfdx/000000005ADEQabcg.sandbox.json;

// Your preview org config would be:
~/.sfdx/000000005ADEQabcg.preview.json;
```

**Benefits:**

- Clean separation from auth data
- Full control over your schema
- Inherits all ConfigFile features (encryption, locking, etc.)

---

## Implementation Guide

### Step 1: Define Your Data Type

```typescript
// src/config/previewOrgConfig.ts

import { Global } from '@salesforce/core/lib/global';
import { ConfigFile } from '@salesforce/core/lib/config/configFile';

/**
 * Data structure for preview org metadata
 */
export type PreviewOrgFields = {
  orgId: string;
  username: string;
  accessToken?: string;

  // Your custom preview org fields
  previewType?: 'scratch' | 'sandbox' | 'production';
  sourceOrgId?: string;
  expiresAt?: string;
  createdAt?: string;
  createdBy?: string;
  description?: string;
  metadata?: {
    lastAccessed?: string;
    accessCount?: number;
    [key: string]: any;
  };
};
```

### Step 2: Create Your ConfigFile Class

````typescript
/**
 * A config file that stores preview org metadata.
 *
 * Files are stored at: ~/.sfdx/<orgId>.preview.json
 *
 * @example
 * ```typescript
 * const config = await PreviewOrgConfig.create(
 *   PreviewOrgConfig.getOptions('00D5g000000abcEAQ')
 * );
 * config.set('previewType', 'scratch');
 * await config.write();
 * ```
 */
export class PreviewOrgConfig extends ConfigFile<ConfigFile.Options, PreviewOrgFields> {
  /**
   * Automatically encrypt fields matching these patterns
   * (token, password, secret, etc.)
   */
  protected static encryptedKeys = [/token/i, /password/i, /secret/i];

  /**
   * Get config options for a given org ID
   *
   * @param orgId The org ID (e.g., '00D5g000000abcEAQ')
   */
  public static getOptions(orgId: string): ConfigFile.Options {
    return {
      isGlobal: true, // Store in ~/.sfdx/
      isState: true, // Use state folder
      filename: `${orgId}.preview.json`,
      stateFolder: Global.SFDX_STATE_FOLDER // '.sfdx'
    };
  }
}
````

### Step 3: Export Your Config

```typescript
// src/config/index.ts
export { PreviewOrgConfig, PreviewOrgFields } from './previewOrgConfig';
```

---

## CRUD Operations

### Create / Save

#### Create a New Config File

```typescript
import { PreviewOrgConfig } from './config/previewOrgConfig';

// Create and initialize
const config = await PreviewOrgConfig.create(PreviewOrgConfig.getOptions('00D5g000000abcEAQ'));

// Set individual fields
config.set('orgId', '00D5g000000abcEAQ');
config.set('username', 'user@preview.com');
config.set('previewType', 'scratch');
config.set('expiresAt', '2024-12-31T23:59:59Z');
config.set('createdAt', new Date().toISOString());
config.set('createdBy', 'john.doe@company.com');

// Write to disk
await config.write();
// Creates: ~/.sfdx/00D5g000000abcEAQ.preview.json
```

#### Set Multiple Fields at Once

```typescript
// Create and populate in one go
const config = await PreviewOrgConfig.create(PreviewOrgConfig.getOptions('00D5g000000abcEAQ'));

config.setContentsFromObject({
  orgId: '00D5g000000abcEAQ',
  username: 'user@preview.com',
  accessToken: 'abc123xyz', // Will be encrypted automatically
  previewType: 'scratch',
  sourceOrgId: '00D5g000000xyzPQR',
  expiresAt: '2024-12-31T23:59:59Z',
  createdAt: new Date().toISOString(),
  createdBy: 'john.doe@company.com',
  description: 'Preview org for testing new features',
  metadata: {
    lastAccessed: new Date().toISOString(),
    accessCount: 1
  }
});

await config.write();
```

### Read

#### Load and Read a Config File

```typescript
// Method 1: Read during creation (automatic)
const config = await PreviewOrgConfig.create(PreviewOrgConfig.getOptions('00D5g000000abcEAQ'));
// File is automatically read during create()

// Get individual fields
const orgId = config.get('orgId');
const username = config.get('username');
const previewType = config.get('previewType');

console.log(`Org: ${username} (${orgId})`);
console.log(`Type: ${previewType}`);

// Get encrypted field (decrypt it)
const accessToken = config.get('accessToken', true); // true = decrypt
console.log(`Token: ${accessToken}`);

// Get nested fields
const metadata = config.get('metadata');
console.log(`Last accessed: ${metadata?.lastAccessed}`);
```

#### Get All Contents

```typescript
// Get all contents (encrypted)
const allData = config.getContents();

// Get all contents (decrypted)
const allDataDecrypted = config.getContents(true);

console.log(allDataDecrypted);
// {
//   orgId: '00D5g000000abcEAQ',
//   username: 'user@preview.com',
//   accessToken: 'abc123xyz',  // decrypted
//   previewType: 'scratch',
//   ...
// }
```

#### Check if Fields Exist

```typescript
// Check if a field exists
if (config.has('previewType')) {
  console.log('Preview type is set');
}

// Get all keys
const keys = config.keys();
console.log('Available fields:', keys);
// ['orgId', 'username', 'previewType', 'expiresAt', ...]

// Get all values
const values = config.values();
```

#### Iterate Through Config

```typescript
// Iterate through all entries
config.forEach((key, value) => {
  console.log(`${key}: ${JSON.stringify(value)}`);
});
```

#### Check if File Exists

```typescript
// Check if the config file exists on disk
const exists = await config.exists();
if (exists) {
  console.log('Config file exists');
} else {
  console.log('Config file not found');
}

// Get file path
const filePath = config.getPath();
console.log(`Config stored at: ${filePath}`);
// ~/.sfdx/00D5g000000abcEAQ.preview.json
```

#### Force Re-read from Disk

```typescript
// By default, files are cached in memory
// Force a re-read from disk (bypass cache)
await config.read(false, true); // (throwOnNotFound, force)

// Read and throw if file doesn't exist
try {
  await config.read(true); // throws if not found
} catch (err) {
  console.error('Config file not found');
}
```

### Update

#### Update Single Fields

```typescript
// Load existing config
const config = await PreviewOrgConfig.create(PreviewOrgConfig.getOptions('00D5g000000abcEAQ'));

// Update individual fields
config.set('expiresAt', '2025-01-15T23:59:59Z');
config.set('description', 'Updated description');

// Increment access count
const metadata = config.get('metadata') || {};
metadata.accessCount = (metadata.accessCount || 0) + 1;
metadata.lastAccessed = new Date().toISOString();
config.set('metadata', metadata);

// Persist changes
await config.write();
```

#### Partial Update (Merge)

```typescript
// Update method merges objects (doesn't replace)
config.update('metadata', {
  lastAccessed: new Date().toISOString(),
  lastAccessedBy: 'jane.doe@company.com'
});
// This merges with existing metadata, keeping other fields intact

await config.write();
```

### Delete

#### Delete Specific Fields

```typescript
const config = await PreviewOrgConfig.create(PreviewOrgConfig.getOptions('00D5g000000abcEAQ'));

// Remove a single field
const wasDeleted = config.unset('description');
console.log(`Field deleted: ${wasDeleted}`); // true if existed

// Remove multiple fields
const allDeleted = config.unsetAll(['expiresAt', 'sourceOrgId', 'metadata']);
console.log(`All deleted: ${allDeleted}`); // true if all existed

// Persist changes
await config.write();
```

#### Clear All Contents (Keep File)

```typescript
// Remove all data but keep the file
config.clear();
await config.write();

// File still exists but is empty: {}
```

#### Delete the Entire File

```typescript
// Option 1: Delete file (throws if doesn't exist)
try {
  await config.unlink();
  console.log('Config file deleted');
} catch (err) {
  console.error('File not found');
}

// Option 2: Safe delete (check first)
if (await config.exists()) {
  await config.unlink();
  console.log('Config file deleted');
} else {
  console.log('Config file does not exist');
}
```

---

## Advanced Features

### 1. Encryption

Sensitive fields are automatically encrypted based on patterns defined in `encryptedKeys`.

#### Define Encrypted Keys

```typescript
export class PreviewOrgConfig extends ConfigFile<ConfigFile.Options, PreviewOrgFields> {
  // Encrypt any field matching these patterns
  protected static encryptedKeys = [
    /token/i, // accessToken, refreshToken, etc.
    /password/i, // password, adminPassword, etc.
    /secret/i, // clientSecret, apiSecret, etc.
    'privateKey' // Exact match
  ];

  // ... rest of implementation
}
```

#### Reading Encrypted Values

```typescript
// Reading without decryption (returns encrypted string)
const encryptedToken = config.get('accessToken');
console.log(encryptedToken); // "encrypted:XYZ123..."

// Reading with decryption
const decryptedToken = config.get('accessToken', true);
console.log(decryptedToken); // "abc123xyz"

// Get all contents decrypted
const allDecrypted = config.getContents(true);
```

#### How Encryption Works

1. **On Write:** Fields matching `encryptedKeys` are automatically encrypted
2. **On Read:** Encrypted values remain encrypted unless you pass `decrypt=true`
3. **Encryption Key:** Stored in system keychain (managed by sfdx-core)

### 2. File Locking & Concurrency

ConfigFile handles concurrent access automatically:

```typescript
// Process 1
const config1 = await PreviewOrgConfig.create(PreviewOrgConfig.getOptions('00D5g000000abcEAQ'));
config1.set('accessCount', 1);
await config1.write(); // Acquires lock, writes, releases

// Process 2 (concurrent)
const config2 = await PreviewOrgConfig.create(PreviewOrgConfig.getOptions('00D5g000000abcEAQ'));
config2.set('accessCount', 2);
await config2.write(); // Waits for lock, merges changes, writes

// Last-Write-Wins (LWW) conflict resolution ensures data integrity
```

**Features:**

- ✅ Automatic file locking during writes
- ✅ Last-Write-Wins (LWW) conflict resolution
- ✅ Safe for multiple processes accessing same file

### 3. Synchronous API

ConfigFile provides sync versions of all async methods:

```typescript
// Synchronous creation
const config = PreviewOrgConfig.createSync(PreviewOrgConfig.getOptions('00D5g000000abcEAQ'));

// Synchronous read
config.readSync();

// Synchronous write
config.set('field', 'value');
config.writeSync();

// Synchronous delete
config.unlinkSync();
```

**⚠️ Use sparingly:** Prefer async methods for better performance.

### 4. File Stats & Metadata

```typescript
// Get file stats
const stats = await config.stat();
console.log(`Last modified: ${stats.mtime}`);
console.log(`File size: ${stats.size} bytes`);

// Check permissions
const canRead = await config.access(fs.constants.R_OK);
const canWrite = await config.access(fs.constants.W_OK);
console.log(`Readable: ${canRead}, Writable: ${canWrite}`);

// Check if global or local
const isGlobal = config.isGlobal(); // true (from getOptions)
```

### 5. Utility Methods

```typescript
// Find all keys with a specific value
const scratchOrgKeys = config.getKeysByValue('scratch');
console.log('Scratch org fields:', scratchOrgKeys);

// Convert to plain object
const plainObj = config.toObject();
console.log(JSON.stringify(plainObj, null, 2));

// Get all entries as [key, value] pairs
const entries = config.entries();
entries.forEach(([key, value]) => {
  console.log(`${key} = ${value}`);
});
```

---

## Advanced Patterns

### 1. Creating an Accessor (for Bulk Operations)

If you need to **read/query multiple preview orgs**, create an accessor:

```typescript
// src/stateAggregator/accessors/previewOrgAccessor.ts

import { BaseOrgAccessor } from '@salesforce/core/lib/stateAggregator/accessors/orgAccessor';
import { PreviewOrgConfig, PreviewOrgFields } from '../../config/previewOrgConfig';

export class PreviewOrgAccessor extends BaseOrgAccessor<PreviewOrgConfig, PreviewOrgFields> {
  /**
   * Initialize a preview org config file
   */
  protected async initAuthFile(orgId: string, throwOnNotFound = false): Promise<PreviewOrgConfig> {
    return PreviewOrgConfig.create({
      ...PreviewOrgConfig.getOptions(orgId),
      throwOnNotFound
    });
  }

  /**
   * Regex to match preview org files in ~/.sfdx/
   * Matches: 00D5g000000abcEAQ.preview.json
   */
  protected getFileRegex(): RegExp {
    return /^(00D.*?)\.preview\.json$/;
  }

  /**
   * File extension for preview org files
   */
  protected getFileExtension(): string {
    return '.preview.json';
  }
}
```

#### Using the Accessor

```typescript
import { PreviewOrgAccessor } from './stateAggregator/accessors/previewOrgAccessor';

// Create accessor
const accessor = await PreviewOrgAccessor.create();

// Read all preview orgs
const allPreviews = await accessor.readAll(true); // decrypt=true
console.log(`Found ${allPreviews.length} preview orgs`);

allPreviews.forEach(preview => {
  console.log(`${preview.username} - ${preview.previewType}`);
});

// Read specific preview org
const preview = await accessor.read('00D5g000000abcEAQ', true);
console.log(preview);

// Get from cache (after reading)
const cachedPreview = accessor.get('00D5g000000abcEAQ', true);

// List all preview org IDs
const orgIds = await accessor.listAllUsernames();
console.log('Preview org IDs:', orgIds);

// Check if preview org exists
const exists = await accessor.exists('00D5g000000abcEAQ');
```

### 2. Adding to StateAggregator

To integrate with sfdx-core's state management:

```typescript
// Extend StateAggregator to include preview orgs
import { StateAggregator } from '@salesforce/core/lib/stateAggregator/stateAggregator';
import { PreviewOrgAccessor } from './accessors/previewOrgAccessor';

export class ExtendedStateAggregator extends StateAggregator {
  public previewOrgs!: PreviewOrgAccessor;

  protected async init(): Promise<void> {
    await super.init(); // Initialize orgs, sandboxes, aliases
    this.previewOrgs = await PreviewOrgAccessor.create();
  }
}
```

#### Usage

```typescript
const stateAgg = await ExtendedStateAggregator.getInstance();

// Access preview orgs alongside other state
const previewOrgs = await stateAgg.previewOrgs.readAll(true);
const regularOrgs = await stateAgg.orgs.readAll(true);
const aliases = stateAgg.aliases.getAll();

console.log(`Total orgs: ${regularOrgs.length}`);
console.log(`Preview orgs: ${previewOrgs.length}`);
```

### 3. Local vs Global Config

By default, preview orgs are stored globally (`~/.sfdx/`). To store per-project:

```typescript
export class PreviewOrgConfig extends ConfigFile<ConfigFile.Options, PreviewOrgFields> {
  /**
   * Get options for LOCAL (project-specific) storage
   */
  public static getLocalOptions(orgId: string): ConfigFile.Options {
    return {
      isGlobal: false, // Store in project
      isState: true, // Use .sfdx folder
      filename: `${orgId}.preview.json`,
      stateFolder: Global.SFDX_STATE_FOLDER
    };
  }

  /**
   * Get options for GLOBAL (user-wide) storage
   */
  public static getGlobalOptions(orgId: string): ConfigFile.Options {
    return {
      isGlobal: true,
      isState: true,
      filename: `${orgId}.preview.json`,
      stateFolder: Global.SFDX_STATE_FOLDER
    };
  }
}
```

#### Usage

```typescript
// Store globally (user-wide)
const globalConfig = await PreviewOrgConfig.create(PreviewOrgConfig.getGlobalOptions('00D5g000000abcEAQ'));
// Saved to: ~/.sfdx/00D5g000000abcEAQ.preview.json

// Store locally (project-specific)
const localConfig = await PreviewOrgConfig.create(PreviewOrgConfig.getLocalOptions('00D5g000000abcEAQ'));
// Saved to: <project>/.sfdx/00D5g000000abcEAQ.preview.json
```

---

## Best Practices

### 1. Always Use `.create()` Instead of `new`

```typescript
// ✅ Correct: Use create()
const config = await PreviewOrgConfig.create(PreviewOrgConfig.getOptions('00D5g000000abcEAQ'));

// ❌ Wrong: Don't use new
const config = new PreviewOrgConfig(PreviewOrgConfig.getOptions('00D5g000000abcEAQ'));
```

**Why?** `.create()` handles async initialization (crypto, file reads, etc.)

### 2. Always Call `.write()` to Persist Changes

```typescript
// Changes are only in memory until you write
config.set('previewType', 'scratch');
await config.write(); // ✅ Don't forget this!
```

### 3. Use Encryption for Sensitive Data

```typescript
export class PreviewOrgConfig extends ConfigFile<ConfigFile.Options, PreviewOrgFields> {
  // Encrypt tokens, passwords, secrets automatically
  protected static encryptedKeys = [/token/i, /password/i, /secret/i];
}
```

### 4. Handle Missing Files Gracefully

```typescript
// Option 1: Check if exists first
if (await config.exists()) {
  const data = await config.read();
} else {
  console.log('Config not found, creating new one');
}

// Option 2: Read with throwOnNotFound=false
const config = await PreviewOrgConfig.create({
  ...PreviewOrgConfig.getOptions(orgId),
  throwOnNotFound: false // Returns empty config if not found
});
```

### 5. Use TypeScript for Type Safety

```typescript
// Define strong types for your config
export type PreviewOrgFields = {
  orgId: string; // required
  username: string; // required
  previewType?: 'scratch' | 'sandbox' | 'production'; // optional enum
  expiresAt?: string; // optional
};

// TypeScript will catch errors
config.set('previewType', 'invalid'); // ❌ Type error
config.set('previewType', 'scratch'); // ✅ Valid
```

### 6. Clean Up Expired Configs

```typescript
// Example: Clean up expired preview orgs
async function cleanupExpiredPreviews() {
  const accessor = await PreviewOrgAccessor.create();
  const allPreviews = await accessor.readAll(true);

  const now = new Date();
  for (const preview of allPreviews) {
    if (preview.expiresAt && new Date(preview.expiresAt) < now) {
      const config = await PreviewOrgConfig.create(PreviewOrgConfig.getOptions(preview.orgId));
      await config.unlink();
      console.log(`Deleted expired preview org: ${preview.username}`);
    }
  }
}
```

### 7. Namespace Your Files

Use descriptive filenames to avoid conflicts:

```typescript
// ✅ Good: Clear, namespaced
filename: `${orgId}.preview.json`;
filename: `${orgId}.metadata-preview.json`;

// ❌ Bad: Could conflict with other tools
filename: `${orgId}.json`;
filename: `preview-${orgId}.json`;
```

---

## Common Patterns

### Pattern 1: Create or Update

```typescript
async function createOrUpdatePreview(orgId: string, data: Partial<PreviewOrgFields>) {
  const config = await PreviewOrgConfig.create(PreviewOrgConfig.getOptions(orgId));

  if (await config.exists()) {
    // Update existing
    Object.entries(data).forEach(([key, value]) => {
      config.set(key, value);
    });
  } else {
    // Create new
    config.setContentsFromObject(data as PreviewOrgFields);
  }

  await config.write();
}
```

### Pattern 2: Read with Fallback

```typescript
async function getPreviewOrDefault(orgId: string): Promise<PreviewOrgFields> {
  const config = await PreviewOrgConfig.create({
    ...PreviewOrgConfig.getOptions(orgId),
    throwOnNotFound: false
  });

  if (!config.has('orgId')) {
    // Return default values
    return {
      orgId,
      username: '',
      previewType: 'scratch',
      createdAt: new Date().toISOString()
    };
  }

  return config.getContents(true) as PreviewOrgFields;
}
```

### Pattern 3: Batch Operations

```typescript
async function batchUpdatePreviews(updates: Record<string, Partial<PreviewOrgFields>>) {
  const promises = Object.entries(updates).map(async ([orgId, data]) => {
    const config = await PreviewOrgConfig.create(PreviewOrgConfig.getOptions(orgId));

    Object.entries(data).forEach(([key, value]) => {
      config.set(key, value);
    });

    await config.write();
  });

  await Promise.all(promises);
}

// Usage
await batchUpdatePreviews({
  '00D5g000000abcEAQ': { previewType: 'scratch', expiresAt: '2024-12-31' },
  '00D5g000000xyzPQR': { previewType: 'sandbox', description: 'Test sandbox' }
});
```

### Pattern 4: Query by Field

```typescript
async function findPreviewsByType(type: string): Promise<PreviewOrgFields[]> {
  const accessor = await PreviewOrgAccessor.create();
  const allPreviews = await accessor.readAll(true);

  return allPreviews.filter(preview => preview.previewType === type);
}

// Usage
const scratchOrgs = await findPreviewsByType('scratch');
console.log(`Found ${scratchOrgs.length} scratch orgs`);
```

---

## Complete Example

Here's a complete example showing all operations:

```typescript
import { PreviewOrgConfig, PreviewOrgFields } from './config/previewOrgConfig';

async function previewOrgDemo() {
  const orgId = '00D5g000000abcEAQ';

  // === CREATE ===
  console.log('=== Creating preview org ===');
  const config = await PreviewOrgConfig.create(PreviewOrgConfig.getOptions(orgId));

  config.setContentsFromObject({
    orgId,
    username: 'user@preview.com',
    accessToken: 'secret-token-123',
    previewType: 'scratch',
    sourceOrgId: '00D5g000000xyzPQR',
    expiresAt: '2024-12-31T23:59:59Z',
    createdAt: new Date().toISOString(),
    createdBy: 'john.doe@company.com',
    description: 'Preview org for feature testing',
    metadata: {
      lastAccessed: new Date().toISOString(),
      accessCount: 1
    }
  });

  await config.write();
  console.log(`Created: ${config.getPath()}`);

  // === READ ===
  console.log('\n=== Reading preview org ===');
  const config2 = await PreviewOrgConfig.create(PreviewOrgConfig.getOptions(orgId));

  console.log(`Username: ${config2.get('username')}`);
  console.log(`Type: ${config2.get('previewType')}`);
  console.log(`Token: ${config2.get('accessToken', true)}`); // decrypted
  console.log(`Expires: ${config2.get('expiresAt')}`);

  // === UPDATE ===
  console.log('\n=== Updating preview org ===');
  config2.set('description', 'Updated: Testing new metadata');
  config2.update('metadata', {
    lastAccessed: new Date().toISOString(),
    accessCount: 2
  });
  await config2.write();
  console.log('Updated successfully');

  // === DELETE FIELD ===
  console.log('\n=== Deleting field ===');
  config2.unset('sourceOrgId');
  await config2.write();
  console.log('Field deleted');

  // === LIST ALL DATA ===
  console.log('\n=== All data ===');
  const allData = config2.getContents(true);
  console.log(JSON.stringify(allData, null, 2));

  // === DELETE FILE ===
  console.log('\n=== Deleting config file ===');
  if (await config2.exists()) {
    await config2.unlink();
    console.log('Config file deleted');
  }
}

// Run the demo
previewOrgDemo().catch(console.error);
```

---

## Troubleshooting

### Issue: "crypto is not initialized"

**Cause:** Trying to read/write encrypted fields without calling `.create()`

**Solution:** Always use `.create()` instead of `new`

```typescript
// ✅ Correct
const config = await PreviewOrgConfig.create(getOptions(orgId));

// ❌ Wrong
const config = new PreviewOrgConfig(getOptions(orgId));
```

### Issue: Changes not persisted

**Cause:** Forgot to call `.write()`

**Solution:** Always call `.write()` after making changes

```typescript
config.set('field', 'value');
await config.write(); // ✅ Don't forget!
```

### Issue: "Target file doesn't exist"

**Cause:** Trying to unlink a file that doesn't exist

**Solution:** Check if exists before unlinking

```typescript
if (await config.exists()) {
  await config.unlink();
}
```

### Issue: Concurrent writes causing data loss

**Cause:** Multiple processes writing to same file

**Solution:** ConfigFile handles this automatically with file locking and LWW resolution. Just ensure you call `.write()` on each instance.

---

## Managing Multiple Related Configs

When working with preview orgs, you'll need to manage **two separate config files**:

1. **AuthInfoConfig** - For authentication data (tokens, credentials)
2. **PreviewOrgConfig** - For preview-specific metadata (deploy status, metadata, etc.)

This section shows you how to manage both configs together and implement centralized cleanup following sfdx-core patterns.

### Architecture Overview

```
Preview Org Data (Split across 2 files):
├── ~/.sfdx/user@preview.com.json          ← AuthInfoConfig (auth data)
└── ~/.sfdx/00D5g000000abcEAQ.preview.json ← PreviewOrgConfig (metadata)
```

#### AuthInfoConfig Stores:

- `username`, `orgId`, `accessToken`, `refreshToken`
- `instanceUrl`, `loginUrl`
- Standard authentication fields
- Managed by sfdx-core's `AuthInfo` class

#### PreviewOrgConfig Stores:

- `orgId`, `username` (for reference/linking)
- `deployStatus`, `lastDeployed`, `deploymentCount`
- `previewType`, `sourceOrgId`, `expiresAt`
- Custom preview-specific metadata

#### Key Design Principle:

Both configs reference the **same `orgId` and `username`** to maintain the relationship between them.

---

### Creating Both Configs

Create a manager class to handle both configs together:

```typescript
// src/previewOrg/previewOrgManager.ts

import { AuthInfo, AuthInfoConfig, StateAggregator } from '@salesforce/core';
import { PreviewOrgConfig, PreviewOrgFields } from '../config/previewOrgConfig';
import { PreviewOrgAccessor } from '../stateAggregator/accessors/previewOrgAccessor';

export class PreviewOrgManager {
  /**
   * Create a preview org with both auth and metadata configs
   */
  public static async create(options: {
    username: string;
    orgId: string;
    accessToken: string;
    instanceUrl: string;
    loginUrl?: string;
    refreshToken?: string;
    previewType: 'scratch' | 'sandbox' | 'production';
    sourceOrgId?: string;
    expiresAt?: string;
    description?: string;
  }): Promise<{ authInfo: AuthInfo; previewConfig: PreviewOrgConfig }> {
    // 1. Create AuthInfo (handles auth config file automatically)
    const authInfo = await AuthInfo.create({
      username: options.username,
      oauth2Options: {
        loginUrl: options.loginUrl ?? options.instanceUrl,
        accessToken: options.accessToken,
        refreshToken: options.refreshToken
      }
    });

    // Save auth config: ~/.sfdx/user@preview.com.json
    await authInfo.save();

    // 2. Create PreviewOrgConfig (metadata)
    const previewConfig = await PreviewOrgConfig.create(PreviewOrgConfig.getOptions(options.orgId));

    previewConfig.setContentsFromObject({
      orgId: options.orgId,
      username: options.username,
      previewType: options.previewType,
      sourceOrgId: options.sourceOrgId,
      expiresAt: options.expiresAt,
      description: options.description,
      createdAt: new Date().toISOString(),
      deployStatus: 'not_deployed',
      deploymentCount: 0,
      metadata: {
        lastAccessed: new Date().toISOString(),
        accessCount: 0
      }
    });

    // Save preview config: ~/.sfdx/00D*.preview.json
    await previewConfig.write();

    return { authInfo, previewConfig };
  }
}
```

#### Usage

```typescript
// Create a preview org with both configs
const { authInfo, previewConfig } = await PreviewOrgManager.create({
  username: 'user@preview.com',
  orgId: '00D5g000000abcEAQ',
  accessToken: 'abc123xyz',
  instanceUrl: 'https://preview.salesforce.com',
  previewType: 'scratch',
  sourceOrgId: '00D5g000000prodABC',
  expiresAt: '2024-12-31T23:59:59Z',
  description: 'Preview org for testing new features'
});

console.log(`Created preview org: ${authInfo.getUsername()}`);
console.log(`Preview config: ${previewConfig.getPath()}`);
```

---

### Reading Both Configs

```typescript
export class PreviewOrgManager {
  /**
   * Get both auth and preview metadata for an org
   *
   * @param identifier username or orgId
   */
  public static async get(identifier: string): Promise<{ authInfo: AuthInfo; previewConfig: PreviewOrgConfig } | null> {
    try {
      // Try to resolve as username first
      let username: string;
      let orgId: string;

      if (identifier.startsWith('00D')) {
        // It's an orgId, get username from preview config
        const tempConfig = await PreviewOrgConfig.create(PreviewOrgConfig.getOptions(identifier));

        if (!(await tempConfig.exists())) {
          return null;
        }

        username = tempConfig.get('username');
        orgId = identifier;
      } else {
        // It's a username, get orgId from auth info
        username = identifier;
        const authInfo = await AuthInfo.create({ username });
        orgId = authInfo.getFields().orgId;

        if (!orgId) {
          throw new Error('No orgId found in auth info');
        }
      }

      // Load both configs
      const authInfo = await AuthInfo.create({ username });
      const previewConfig = await PreviewOrgConfig.create(PreviewOrgConfig.getOptions(orgId));

      if (!(await previewConfig.exists())) {
        return null; // Preview config doesn't exist
      }

      return { authInfo, previewConfig };
    } catch (err) {
      return null;
    }
  }

  /**
   * Get preview config by orgId
   */
  public static async getByOrgId(orgId: string): Promise<PreviewOrgConfig | null> {
    const config = await PreviewOrgConfig.create(PreviewOrgConfig.getOptions(orgId));

    return (await config.exists()) ? config : null;
  }

  /**
   * Get preview config by username
   */
  public static async getByUsername(username: string): Promise<PreviewOrgConfig | null> {
    try {
      const authInfo = await AuthInfo.create({ username });
      const orgId = authInfo.getFields().orgId;

      if (!orgId) {
        return null;
      }

      return this.getByOrgId(orgId);
    } catch {
      return null;
    }
  }
}
```

#### Usage

```typescript
// Get by username
const org = await PreviewOrgManager.get('user@preview.com');
if (org) {
  console.log(`Username: ${org.authInfo.getUsername()}`);
  console.log(`Org ID: ${org.authInfo.getFields().orgId}`);
  console.log(`Deploy Status: ${org.previewConfig.get('deployStatus')}`);
  console.log(`Preview Type: ${org.previewConfig.get('previewType')}`);
}

// Get by orgId
const org2 = await PreviewOrgManager.get('00D5g000000abcEAQ');

// Get only preview config
const previewConfig = await PreviewOrgManager.getByOrgId('00D5g000000abcEAQ');
```

---

### Updating Configs Independently

Each config can be updated separately:

```typescript
export class PreviewOrgManager {
  /**
   * Update deployment status (only touches PreviewOrgConfig)
   */
  public static async updateDeployment(
    orgId: string,
    status: 'deploying' | 'deployed' | 'failed',
    details?: {
      componentCount?: number;
      deployedBy?: string;
      errors?: string[];
    }
  ): Promise<void> {
    const config = await PreviewOrgConfig.create(PreviewOrgConfig.getOptions(orgId));

    config.set('deployStatus', status);
    config.set('lastDeployed', new Date().toISOString());

    const count = config.get('deploymentCount') || 0;
    config.set('deploymentCount', count + 1);

    if (details) {
      config.update('metadata', {
        lastDeploymentDetails: details
      });
    }

    await config.write();
  }

  /**
   * Update access tracking (only touches PreviewOrgConfig)
   */
  public static async trackAccess(orgId: string, accessedBy?: string): Promise<void> {
    const config = await PreviewOrgConfig.create(PreviewOrgConfig.getOptions(orgId));

    const metadata = config.get('metadata') || {};
    metadata.lastAccessed = new Date().toISOString();
    metadata.accessCount = (metadata.accessCount || 0) + 1;

    if (accessedBy) {
      metadata.lastAccessedBy = accessedBy;
    }

    config.set('metadata', metadata);
    await config.write();
  }

  /**
   * Refresh auth token (only touches AuthInfoConfig)
   */
  public static async refreshAuth(username: string): Promise<void> {
    const authInfo = await AuthInfo.create({ username });
    // AuthInfo handles token refresh internally
    await authInfo.save();
  }

  /**
   * Update preview metadata (only touches PreviewOrgConfig)
   */
  public static async updateMetadata(orgId: string, updates: Partial<PreviewOrgFields>): Promise<void> {
    const config = await PreviewOrgConfig.create(PreviewOrgConfig.getOptions(orgId));

    Object.entries(updates).forEach(([key, value]) => {
      config.set(key, value);
    });

    await config.write();
  }
}
```

#### Usage

```typescript
// Update deployment status
await PreviewOrgManager.updateDeployment('00D5g000000abcEAQ', 'deployed', {
  componentCount: 42,
  deployedBy: 'john.doe@company.com'
});

// Track access
await PreviewOrgManager.trackAccess('00D5g000000abcEAQ', 'jane.doe@company.com');

// Update multiple fields
await PreviewOrgManager.updateMetadata('00D5g000000abcEAQ', {
  description: 'Updated description',
  expiresAt: '2025-06-30T23:59:59Z'
});
```

---

### Centralized Deletion (The Important Part!)

**Following sfdx-core's `Org.remove()` pattern**, create a centralized method to clean up both configs:

```typescript
export class PreviewOrgManager {
  /**
   * Remove a preview org completely (both auth and metadata configs)
   *
   * This follows the pattern from Org.remove() in sfdx-core:
   * 1. Remove sandbox config (if exists)
   * 2. Remove users config (if exists)
   * 3. Remove auth file
   * 4. Remove source tracking files
   *
   * For preview orgs:
   * 1. Remove preview config
   * 2. Remove auth config
   * 3. Remove aliases (optional)
   * 4. Clear from cache
   *
   * @param identifier username or orgId
   * @param options cleanup options
   */
  public static async remove(
    identifier: string,
    options?: {
      throwOnError?: boolean;
      removeAliases?: boolean;
    }
  ): Promise<void> {
    const throwOnError = options?.throwOnError ?? false;

    try {
      // 1. Resolve username and orgId
      const { username, orgId } = await this.resolveIdentifiers(identifier);

      // 2. Remove PreviewOrg config (metadata file)
      await this.removePreviewConfig(orgId, throwOnError);

      // 3. Remove AuthInfo config (auth file)
      await this.removeAuthConfig(username, throwOnError);

      // 4. Remove aliases (optional)
      if (options?.removeAliases) {
        await this.removeAliases(username, throwOnError);
      }

      // 5. Clear from StateAggregator cache (if using accessor)
      await this.clearFromCache(username, orgId);

      console.log(`Preview org removed: ${username} (${orgId})`);
    } catch (err) {
      if (throwOnError) {
        throw err;
      } else {
        const error = err as Error;
        console.warn(`Failed to remove preview org: ${error.message}`);
      }
    }
  }

  /**
   * Resolve both username and orgId from either identifier
   */
  private static async resolveIdentifiers(identifier: string): Promise<{ username: string; orgId: string }> {
    // If identifier looks like an orgId (starts with 00D)
    if (identifier.startsWith('00D')) {
      const config = await PreviewOrgConfig.create(PreviewOrgConfig.getOptions(identifier));

      if (!(await config.exists())) {
        throw new Error(`Preview config not found for orgId: ${identifier}`);
      }

      const username = config.get('username');
      if (!username) {
        throw new Error(`No username found in preview config for orgId: ${identifier}`);
      }
      return { username, orgId: identifier };
    }

    // Otherwise treat as username
    const authInfo = await AuthInfo.create({ username: identifier });
    const orgId = authInfo.getFields().orgId;
    if (!orgId) {
      throw new Error(`No orgId found for username: ${identifier}`);
    }
    return { username: identifier, orgId };
  }

  /**
   * Remove PreviewOrg config file
   */
  private static async removePreviewConfig(orgId: string, throwOnError: boolean): Promise<void> {
    try {
      const config = await PreviewOrgConfig.create(PreviewOrgConfig.getOptions(orgId));

      if (await config.exists()) {
        await config.unlink();
        console.log(`Removed preview config: ${config.getPath()}`);
      } else {
        console.log(`Preview config not found (may have been already removed): ${orgId}`);
      }
    } catch (err) {
      const error = err as Error;
      if (throwOnError) throw err;
      console.warn(`Failed to remove preview config: ${error.message}`);
    }
  }

  /**
   * Remove AuthInfo config file
   */
  private static async removeAuthConfig(username: string, throwOnError: boolean): Promise<void> {
    try {
      const stateAgg = await StateAggregator.getInstance();

      // Check if auth file exists
      const hasAuth = await stateAgg.orgs.hasFile(username);

      if (hasAuth) {
        // This calls unlink() internally and clears from cache
        await stateAgg.orgs.remove(username);
        console.log(`Removed auth config for: ${username}`);
      } else {
        console.log(`Auth config not found (may have been already removed): ${username}`);
      }
    } catch (err) {
      const error = err as Error;
      if (throwOnError) throw err;
      console.warn(`Failed to remove auth config: ${error.message}`);
    }
  }

  /**
   * Remove aliases for this org
   */
  private static async removeAliases(username: string, throwOnError: boolean): Promise<void> {
    try {
      const stateAgg = await StateAggregator.getInstance();
      const aliases = stateAgg.aliases.getAll(username);

      if (aliases.length > 0) {
        await stateAgg.aliases.unsetValuesAndSave([username]);
        console.log(`Removed ${aliases.length} alias(es): ${aliases.join(', ')}`);
      } else {
        console.log(`No aliases found for: ${username}`);
      }
    } catch (err) {
      const error = err as Error;
      if (throwOnError) throw err;
      console.warn(`Failed to remove aliases: ${error.message}`);
    }
  }

  /**
   * Clear from cache (if using custom accessor)
   */
  private static async clearFromCache(username: string, orgId: string): Promise<void> {
    // If you created a PreviewOrgAccessor singleton, clear it here
    // const accessor = await PreviewOrgAccessor.getInstance();
    // accessor.clearCache(orgId);

    // For now, just clear StateAggregator cache
    await StateAggregator.clearInstanceAsync();
  }
}
```

#### Why This Approach?

This follows the **exact pattern from `Org.remove()`** in sfdx-core:

```typescript
// From sfdx-core/src/org/org.ts
public async remove(throwWhenRemoveFails = false): Promise<void> {
  if (this.getConnection().isUsingAccessToken()) {
    return Promise.resolve();
  }
  await this.removeSandboxConfig();      // 1. Remove related config
  await this.removeUsers(throwWhenRemoveFails);
  await this.removeUsersConfig();        // 2. Remove users config
  await this.removeAuth();               // 3. Remove auth file
  await this.removeSourceTrackingFiles(); // 4. Cleanup tracking files
}
```

**Benefits:**

- ✅ Centralized cleanup (no manual tracking of multiple unlinks)
- ✅ Error handling built-in (won't fail if file missing)
- ✅ Consistent with sfdx-core patterns
- ✅ Easy to extend (add more cleanup steps)
- ✅ Single method call to remove everything

---

### Batch Operations

```typescript
export class PreviewOrgManager {
  /**
   * Remove multiple preview orgs in batch
   */
  public static async removeAll(
    identifiers: string[],
    options?: { throwOnError?: boolean; removeAliases?: boolean }
  ): Promise<{ success: string[]; failed: string[] }> {
    const success: string[] = [];
    const failed: string[] = [];

    for (const identifier of identifiers) {
      try {
        // Use sequential removal to avoid file locking conflicts
        // eslint-disable-next-line no-await-in-loop
        await this.remove(identifier, options);
        success.push(identifier);
      } catch (err) {
        failed.push(identifier);
        if (options?.throwOnError) {
          throw err;
        }
      }
    }

    console.log(`Removed ${success.length} preview orgs`);
    if (failed.length > 0) {
      console.warn(`Failed to remove ${failed.length} preview orgs: ${failed.join(', ')}`);
    }

    return { success, failed };
  }

  /**
   * Remove expired preview orgs (cleanup utility)
   */
  public static async removeExpired(): Promise<void> {
    // If using PreviewOrgAccessor
    const accessor = await PreviewOrgAccessor.create();
    const allPreviews = await accessor.readAll(true);

    const now = new Date();
    const expired = allPreviews.filter(preview => preview.expiresAt && new Date(preview.expiresAt) < now);

    console.log(`Found ${expired.length} expired preview orgs`);

    if (expired.length === 0) {
      return;
    }

    const { success, failed } = await this.removeAll(
      expired.map(p => p.orgId),
      { throwOnError: false, removeAliases: true }
    );

    console.log(`Cleaned up ${success.length} expired preview orgs`);
    if (failed.length > 0) {
      console.warn(`Failed to clean up ${failed.length} preview orgs`);
    }
  }

  /**
   * Remove preview orgs by type
   */
  public static async removeByType(type: 'scratch' | 'sandbox' | 'production'): Promise<void> {
    const accessor = await PreviewOrgAccessor.create();
    const allPreviews = await accessor.readAll(true);

    const matching = allPreviews.filter(p => p.previewType === type);
    console.log(`Found ${matching.length} ${type} preview orgs`);

    if (matching.length > 0) {
      await this.removeAll(
        matching.map(p => p.orgId),
        { throwOnError: false }
      );
    }
  }
}
```

#### Usage

```typescript
// Remove multiple preview orgs
const { success, failed } = await PreviewOrgManager.removeAll([
  'user1@preview.com',
  'user2@preview.com',
  '00D5g000000xyzPQR'
]);

// Cleanup expired orgs (scheduled task)
await PreviewOrgManager.removeExpired();

// Remove all scratch preview orgs
await PreviewOrgManager.removeByType('scratch');
```

---

### Integration with PreviewOrgAccessor

If you created a `PreviewOrgAccessor` (following the pattern in the Advanced Patterns section), integrate it:

```typescript
export class PreviewOrgManager {
  private static accessor?: PreviewOrgAccessor;

  /**
   * Get or create the PreviewOrgAccessor singleton
   */
  private static async getAccessor(): Promise<PreviewOrgAccessor> {
    if (!this.accessor) {
      this.accessor = await PreviewOrgAccessor.create();
    }
    return this.accessor;
  }

  /**
   * List all preview orgs
   */
  public static async listAll(): Promise<PreviewOrgFields[]> {
    const accessor = await this.getAccessor();
    return accessor.readAll(true);
  }

  /**
   * Find preview orgs by criteria
   */
  public static async findBy(criteria: Partial<PreviewOrgFields>): Promise<PreviewOrgFields[]> {
    const allPreviews = await this.listAll();

    return allPreviews.filter(preview => {
      return Object.entries(criteria).every(([key, value]) => {
        return preview[key as keyof PreviewOrgFields] === value;
      });
    });
  }

  /**
   * Remove using accessor (handles cache automatically)
   */
  private static async removePreviewConfig(orgId: string, throwOnError: boolean): Promise<void> {
    try {
      const accessor = await this.getAccessor();

      // Check if exists
      if (await accessor.exists(orgId)) {
        // BaseOrgAccessor.remove() handles unlink and cache cleanup
        await accessor.remove(orgId);
        console.log(`Removed preview config: ${orgId}`);
      } else {
        console.log(`Preview config not found: ${orgId}`);
      }
    } catch (err) {
      const error = err as Error;
      if (throwOnError) throw err;
      console.warn(`Failed to remove preview config: ${error.message}`);
    }
  }
}
```

#### Usage with Accessor

```typescript
// List all preview orgs
const allPreviews = await PreviewOrgManager.listAll();
console.log(`Total preview orgs: ${allPreviews.length}`);

// Find scratch orgs
const scratchOrgs = await PreviewOrgManager.findBy({ previewType: 'scratch' });

// Find orgs with deploy status 'deployed'
const deployed = await PreviewOrgManager.findBy({ deployStatus: 'deployed' });

// Find orgs from specific source
const fromProd = await PreviewOrgManager.findBy({
  sourceOrgId: '00D5g000000prodABC'
});
```

---

### Complete Usage Examples

#### 1. Create and Deploy

```typescript
// Create preview org
const { authInfo, previewConfig } = await PreviewOrgManager.create({
  username: 'user@preview.com',
  orgId: '00D5g000000abcEAQ',
  accessToken: 'abc123',
  instanceUrl: 'https://preview.salesforce.com',
  previewType: 'scratch',
  sourceOrgId: '00D5g000000prodABC',
  expiresAt: '2024-12-31T23:59:59Z',
  description: 'Feature preview for Q4 release'
});

// Track deployment
await PreviewOrgManager.updateDeployment('00D5g000000abcEAQ', 'deploying');

// ... perform deployment ...

await PreviewOrgManager.updateDeployment('00D5g000000abcEAQ', 'deployed', {
  componentCount: 42,
  deployedBy: 'john.doe@company.com'
});
```

#### 2. Access and Track Usage

```typescript
// Get preview org
const org = await PreviewOrgManager.get('user@preview.com');

if (org) {
  // Track access
  await PreviewOrgManager.trackAccess(org.authInfo.getFields().orgId, 'jane.doe@company.com');

  // Use the org
  const connection = org.authInfo.getConnection();
  const result = await connection.query('SELECT Id, Name FROM Account LIMIT 5');
  console.log(`Found ${result.totalSize} accounts`);
}
```

#### 3. List and Query

```typescript
// List all preview orgs
const allPreviews = await PreviewOrgManager.listAll();
console.log(`Total preview orgs: ${allPreviews.length}`);

allPreviews.forEach(preview => {
  console.log(`${preview.username} (${preview.previewType})`);
  console.log(`  Deploy status: ${preview.deployStatus}`);
  console.log(`  Expires: ${preview.expiresAt}`);
});

// Find specific orgs
const scratchOrgs = await PreviewOrgManager.findBy({ previewType: 'scratch' });
const deployed = await PreviewOrgManager.findBy({ deployStatus: 'deployed' });
```

#### 4. Cleanup

```typescript
// Remove single preview org
await PreviewOrgManager.remove('user@preview.com', {
  throwOnError: false,
  removeAliases: true
});

// Remove multiple orgs
await PreviewOrgManager.removeAll(['user1@preview.com', 'user2@preview.com', '00D5g000000xyzPQR']);

// Scheduled cleanup of expired orgs
setInterval(
  async () => {
    await PreviewOrgManager.removeExpired();
  },
  24 * 60 * 60 * 1000
); // Daily
```

#### 5. Error Handling

```typescript
// Graceful handling (default)
await PreviewOrgManager.remove('nonexistent@preview.com');
// Logs warning but doesn't throw

// Strict handling
try {
  await PreviewOrgManager.remove('nonexistent@preview.com', {
    throwOnError: true
  });
} catch (err) {
  console.error('Failed to remove:', err);
}
```

---

### Key Takeaways for Multiple Configs

1. **Separation of Concerns:**
   - AuthInfo for authentication
   - PreviewOrgConfig for metadata
   - Keep them in sync via `orgId` and `username`

2. **Centralized Management:**
   - Use a manager class (`PreviewOrgManager`)
   - Single method to create both configs
   - Single method to remove both configs

3. **Follow sfdx-core Patterns:**
   - Model after `Org.remove()`
   - Use `StateAggregator.orgs.remove()` for auth files
   - Implement graceful error handling

4. **Cleanup Best Practices:**
   - ✅ Remove in specific order (preview config → auth config → aliases)
   - ✅ Handle missing files gracefully
   - ✅ Clear from cache after removal
   - ✅ Provide batch removal methods
   - ✅ Implement cleanup utilities (expired orgs, etc.)

5. **Use Accessors for Bulk Operations:**
   - Create `PreviewOrgAccessor` for bulk reads
   - List all preview orgs
   - Query by criteria
   - Batch operations

---

## Summary

| Operation        | Method                              | Example                                              |
| ---------------- | ----------------------------------- | ---------------------------------------------------- |
| **Create**       | `.create()` + `.write()`            | `await config.create(...); await config.write()`     |
| **Read**         | `.get()` / `.getContents()`         | `config.get('field')`                                |
| **Update**       | `.set()` / `.update()` + `.write()` | `config.set('field', 'value'); await config.write()` |
| **Delete Field** | `.unset()` + `.write()`             | `config.unset('field'); await config.write()`        |
| **Delete File**  | `.unlink()`                         | `await config.unlink()`                              |

### Key Takeaways

1. ✅ Use `ConfigFile` for custom state/config data
2. ✅ Don't modify `AuthInfoConfig` directly
3. ✅ Always use `.create()` not `new`
4. ✅ Always call `.write()` to persist changes
5. ✅ Use encryption for sensitive fields
6. ✅ File locking is automatic (safe for concurrent access)
7. ✅ Create an Accessor for bulk operations

---

## References

- **Source Code:** `@salesforce/core/lib/config/configFile.ts`
- **Examples:**
  - `AuthInfoConfig` - Auth file management
  - `SandboxOrgConfig` - Sandbox metadata
  - `OrgUsersConfig` - Org users tracking
- **Base Class:** `BaseConfigStore` - Core config operations
- **Accessors:** `BaseOrgAccessor` - Bulk operations pattern

---

_Generated from sfdx-core patterns and best practices_

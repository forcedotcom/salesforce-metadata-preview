# Shared Types and Errors

Common building blocks for error handling used across plugins, runtime, and host adapters.

## Overview

This module provides:

- **SalesforceError**: Base error type with optional error codes
- **ErrorBuilder**: Fluent builder for creating structured errors with categories and context
- **Record**: Type for Salesforce record data

**Note**: `PreviewOrgExpiredError` is exported from the `platform` module, not from `types`.

## Error Types

### SalesforceError

Base interface for Salesforce-related errors with optional error codes.

```typescript
interface SalesforceError extends Error {
  errorCode?: string;
  name: string;
}

// Type guard
function isSalesforceError(error: unknown): error is SalesforceError;
```

### CategorizedError

Extended error type with category and optional context.

```typescript
interface CategorizedError extends SalesforceError {
  category: ErrorCategory;
  context?: Record<string, unknown>;
}
```

### Error Categories

```typescript
enum ErrorCategory {
  Parsing = 'PARSING', // Metadata parsing errors
  Validation = 'VALIDATION', // Data validation errors
  Rendering = 'RENDERING', // Preview generation errors
  OrgConnection = 'ORG_CONNECTION', // Org connectivity errors
  PreviewOrgExpired = 'PREVIEW_ORG_EXPIRED', // Preview org expiration
  Runtime = 'RUNTIME' // Generic runtime errors
}
```

## ErrorBuilder

Fluent builder for creating structured errors with consistent shape.

### Basic Usage

```typescript
import { ErrorBuilder, ErrorCategory } from '@salesforce/metadata-preview-core';

// Build a simple error
const error = ErrorBuilder.create()
  .category(ErrorCategory.Parsing)
  .message('Failed to parse metadata file')
  .errorCode('PARSE_ERROR')
  .build();

throw error;
```

### From Caught Exception

```typescript
try {
  // ... some operation
} catch (err) {
  const error = ErrorBuilder.fromError(ErrorCategory.OrgConnection, err, {
    orgId: '00Dxx000000001',
    operation: 'query'
  }).build();

  throw error;
}
```

### Build and Throw

```typescript
ErrorBuilder.create()
  .category(ErrorCategory.Validation)
  .message('Missing required field: Name')
  .context({ fieldName: 'Name', objectType: 'Account' })
  .throw(); // Builds and throws immediately
```

### With Context

```typescript
const error = ErrorBuilder.create()
  .category(ErrorCategory.Rendering)
  .message('Failed to render preview')
  .errorCode('RENDER_ERROR')
  .context({
    metadataType: 'CustomObject',
    fileName: 'Account.object-meta.xml',
    lineNumber: 42
  })
  .build();
```

## PreviewOrgExpiredError

Specialized error for when a preview org is no longer available or has expired.

**Import from platform module**:

```typescript
import { PreviewOrgExpiredError, isPreviewOrgExpiredError } from '@salesforce/metadata-preview-core';
```

### Usage

```typescript
// Create with standard message and context
throw PreviewOrgExpiredError.create('00Dxx000000001', '2026-05-19');

// Custom message (backwards compatible)
throw new PreviewOrgExpiredError('Custom message');

// Custom message with context
throw new PreviewOrgExpiredError('Custom message', { orgId: '00Dxx000000001' });
```

### Error Handling

```typescript
try {
  await generatePreview(metadata);
} catch (err) {
  if (isPreviewOrgExpiredError(err)) {
    console.log('Preview org expired:', err.context?.orgId);
    // Prompt user to recreate org
  } else if (isSalesforceError(err)) {
    console.error('Salesforce error:', err.errorCode, err.message);
  }
}
```

## Complete Example

```typescript
import {
  ErrorBuilder,
  ErrorCategory,
  PreviewOrgExpiredError,
  isPreviewOrgExpiredError,
  isSalesforceError
} from '@salesforce/metadata-preview-core';

async function generateMetadataPreview(filePath: string, orgId: string) {
  try {
    // Validate input
    if (!filePath) {
      ErrorBuilder.create()
        .category(ErrorCategory.Validation)
        .message('File path is required')
        .context({ parameter: 'filePath' })
        .throw();
    }

    // Parse metadata
    const metadata = await parseMetadata(filePath);

    // Query org data
    const orgData = await queryOrg(orgId);

    // Generate preview
    return await renderPreview(metadata, orgData);
  } catch (err) {
    // Check for preview org expiration
    if (isPreviewOrgExpiredError(err)) {
      console.log('Preview org expired, prompting user to recreate...');
      throw err;
    }

    // Convert other errors to categorized errors
    if (err instanceof Error && !isSalesforceError(err)) {
      throw ErrorBuilder.fromError(ErrorCategory.Runtime, err, { filePath, orgId }).build();
    }

    throw err;
  }
}

async function queryOrg(orgId: string) {
  try {
    // ... org query logic
  } catch (err) {
    // Check if it's an expired org error
    if (err.errorCode === 'ORG_NOT_FOUND') {
      throw PreviewOrgExpiredError.create(orgId);
    }

    throw ErrorBuilder.fromError(ErrorCategory.OrgConnection, err, { orgId }).build();
  }
}
```

## Benefits

1. **Consistent Error Shape**: All errors have the same structure across the codebase
2. **Type Safety**: TypeScript ensures errors are properly constructed
3. **Rich Context**: Attach metadata to errors for better debugging
4. **Error Categorization**: Distinguish between different error types for proper handling
5. **Fluent API**: Chain method calls for readable error construction
6. **Special Cases**: Dedicated error types for important scenarios (like org expiration)

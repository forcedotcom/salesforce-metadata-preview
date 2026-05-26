import type { SalesforceError } from './salesforceError';

/**
 * Error categories for structured error handling
 */
export enum ErrorCategory {
  /** Errors during metadata parsing or file reading */
  Parsing = 'PARSING',
  /** Errors during data validation */
  Validation = 'VALIDATION',
  /** Errors during preview generation or rendering */
  Rendering = 'RENDERING',
  /** Errors related to org connectivity or authentication */
  OrgConnection = 'ORG_CONNECTION',
  /** Preview org expired or no longer available */
  PreviewOrgExpired = 'PREVIEW_ORG_EXPIRED',
  /** Generic runtime errors */
  Runtime = 'RUNTIME'
}

/**
 * Structured error with category and optional context
 */
export interface CategorizedError extends SalesforceError {
  category: ErrorCategory;
  context?: Record<string, unknown>;
}

/**
 * Fluent builder for creating structured errors
 *
 * This builder provides a type-safe and intuitive way to construct
 * error objects with consistent structure across the codebase.
 *
 * @example
 * ```typescript
 * // Build a simple error
 * const error = ErrorBuilder.create()
 *   .category(ErrorCategory.Parsing)
 *   .message('Failed to parse metadata file')
 *   .build();
 *
 * // Build from caught exception
 * try {
 *   // ... some operation
 * } catch (err) {
 *   const error = ErrorBuilder.fromError(
 *     ErrorCategory.OrgConnection,
 *     err,
 *     { orgId: '00Dxx000000001' }
 *   ).build();
 * }
 *
 * // Build with full details
 * const error = ErrorBuilder.create()
 *   .category(ErrorCategory.PreviewOrgExpired)
 *   .message('Preview org is no longer available')
 *   .errorCode('PREVIEW_ORG_EXPIRED')
 *   .context({ orgId: '00Dxx000000001', expiresAt: '2026-05-19' })
 *   .build();
 * ```
 */
export class ErrorBuilder {
  private error: Partial<CategorizedError> = {};

  /**
   * Create a new ErrorBuilder instance
   *
   * @returns A new ErrorBuilder instance
   */
  static create(): ErrorBuilder {
    return new ErrorBuilder();
  }

  /**
   * Set the error category
   *
   * @param category - The category of the error
   * @returns This builder instance for chaining
   */
  category(category: ErrorCategory): this {
    this.error.category = category;
    return this;
  }

  /**
   * Set the error message
   *
   * @param message - A human-readable error message
   * @returns This builder instance for chaining
   */
  message(message: string): this {
    this.error.message = message;
    return this;
  }

  /**
   * Set the error code
   *
   * @param errorCode - A machine-readable error code
   * @returns This builder instance for chaining
   */
  errorCode(errorCode: string): this {
    this.error.errorCode = errorCode;
    return this;
  }

  /**
   * Set the error name
   *
   * @param name - The error name (defaults to category if not set)
   * @returns This builder instance for chaining
   */
  name(name: string): this {
    this.error.name = name;
    return this;
  }

  /**
   * Set the stack trace
   *
   * @param stack - The error stack trace
   * @returns This builder instance for chaining
   */
  stack(stack: string | undefined): this {
    this.error.stack = stack;
    return this;
  }

  /**
   * Set additional context data
   *
   * @param context - Additional metadata about the error
   * @returns This builder instance for chaining
   */
  context(context: Record<string, unknown>): this {
    this.error.context = { ...this.error.context, ...context };
    return this;
  }

  /**
   * Build the error object
   *
   * Validates that all required fields are present and returns the complete error object.
   *
   * @returns The complete CategorizedError object
   * @throws Error if required fields are missing
   */
  build(): CategorizedError {
    if (!this.error.category) {
      throw new Error('ErrorBuilder: category is required');
    }
    if (!this.error.message) {
      throw new Error('ErrorBuilder: message is required');
    }

    // Set name to category if not provided
    if (!this.error.name) {
      this.error.name = this.error.category;
    }

    // Create a proper Error instance
    const error = new Error(this.error.message) as CategorizedError;
    error.name = this.error.name;
    error.category = this.error.category;

    if (this.error.errorCode) {
      error.errorCode = this.error.errorCode;
    }

    if (this.error.context) {
      error.context = this.error.context;
    }

    // Preserve stack if it was set, otherwise use the new stack
    if (this.error.stack) {
      error.stack = this.error.stack;
    }

    return error;
  }

  /**
   * Build and throw the error
   *
   * Convenience method to build and immediately throw the error.
   *
   * @throws The built CategorizedError
   */
  throw(): never {
    throw this.build();
  }

  /**
   * Create an error from a caught exception
   *
   * Convenience method to quickly create an error from a caught exception.
   *
   * @param category - The error category
   * @param error - The caught error or exception
   * @param additionalContext - Optional additional context
   * @returns A new ErrorBuilder instance with error details pre-populated
   *
   * @example
   * ```typescript
   * try {
   *   // ... some operation
   * } catch (err) {
   *   const error = ErrorBuilder.fromError(
   *     ErrorCategory.Parsing,
   *     err,
   *     { filePath: '/path/to/file.xml' }
   *   ).build();
   * }
   * ```
   */
  static fromError(category: ErrorCategory, error: unknown, additionalContext?: Record<string, unknown>): ErrorBuilder {
    const builder = ErrorBuilder.create().category(category);

    if (error instanceof Error) {
      builder.message(error.message);
      builder.stack(error.stack);
      builder.name(error.name);

      // Preserve errorCode if it exists
      if ('errorCode' in error) {
        builder.errorCode((error as SalesforceError).errorCode!);
      }
    } else {
      builder.message(String(error));
    }

    if (additionalContext) {
      builder.context(additionalContext);
    }

    return builder;
  }
}

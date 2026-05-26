import { ErrorBuilder, ErrorCategory, type CategorizedError } from '../../../src/sdk/types/errorBuilder';
import { isSalesforceError } from '../../../src/sdk/types/salesforceError';

describe('ErrorBuilder', () => {
  describe('create', () => {
    it('should create a new ErrorBuilder instance', () => {
      const builder = ErrorBuilder.create();
      expect(builder).toBeInstanceOf(ErrorBuilder);
    });
  });

  describe('build', () => {
    it('should build a complete error with all fields', () => {
      const error = ErrorBuilder.create()
        .category(ErrorCategory.Parsing)
        .message('Test error message')
        .errorCode('TEST_ERROR')
        .name('TestError')
        .context({ field: 'value' })
        .build();

      expect(error.category).toBe(ErrorCategory.Parsing);
      expect(error.message).toBe('Test error message');
      expect(error.errorCode).toBe('TEST_ERROR');
      expect(error.name).toBe('TestError');
      expect(error.context).toEqual({ field: 'value' });
    });

    it('should use category as name if name is not provided', () => {
      const error = ErrorBuilder.create().category(ErrorCategory.Validation).message('Test message').build();

      expect(error.name).toBe(ErrorCategory.Validation);
    });

    it('should throw if category is missing', () => {
      expect(() => {
        ErrorBuilder.create().message('Test message').build();
      }).toThrow('ErrorBuilder: category is required');
    });

    it('should throw if message is missing', () => {
      expect(() => {
        ErrorBuilder.create().category(ErrorCategory.Parsing).build();
      }).toThrow('ErrorBuilder: message is required');
    });

    it('should create a SalesforceError-compatible error', () => {
      const error = ErrorBuilder.create()
        .category(ErrorCategory.OrgConnection)
        .message('Connection failed')
        .errorCode('CONNECTION_ERROR')
        .build();

      expect(isSalesforceError(error)).toBe(true);
    });
  });

  describe('throw', () => {
    it('should build and throw the error', () => {
      expect(() => {
        ErrorBuilder.create().category(ErrorCategory.Runtime).message('Test error').throw();
      }).toThrow('Test error');
    });
  });

  describe('fromError', () => {
    it('should create error from Error instance', () => {
      const originalError = new Error('Original error');
      const error = ErrorBuilder.fromError(ErrorCategory.Parsing, originalError).build();

      expect(error.category).toBe(ErrorCategory.Parsing);
      expect(error.message).toBe('Original error');
      expect(error.stack).toBe(originalError.stack);
      expect(error.name).toBe('Error');
    });

    it('should preserve errorCode from SalesforceError', () => {
      const salesforceError = new Error('Salesforce error') as any;
      salesforceError.errorCode = 'SF_ERROR';

      const error = ErrorBuilder.fromError(ErrorCategory.OrgConnection, salesforceError).build();

      expect(error.errorCode).toBe('SF_ERROR');
    });

    it('should handle non-Error objects', () => {
      const error = ErrorBuilder.fromError(ErrorCategory.Runtime, 'String error').build();

      expect(error.message).toBe('String error');
    });

    it('should include additional context', () => {
      const originalError = new Error('Test');
      const error = ErrorBuilder.fromError(ErrorCategory.Validation, originalError, {
        field: 'testField',
        value: 123
      }).build();

      expect(error.context).toEqual({ field: 'testField', value: 123 });
    });
  });

  describe('context merging', () => {
    it('should merge context objects when called multiple times', () => {
      const error = ErrorBuilder.create()
        .category(ErrorCategory.Runtime)
        .message('Test')
        .context({ key1: 'value1' })
        .context({ key2: 'value2' })
        .build();

      expect(error.context).toEqual({ key1: 'value1', key2: 'value2' });
    });

    it('should overwrite context keys with later values', () => {
      const error = ErrorBuilder.create()
        .category(ErrorCategory.Runtime)
        .message('Test')
        .context({ key: 'first' })
        .context({ key: 'second' })
        .build();

      expect(error.context).toEqual({ key: 'second' });
    });
  });

  describe('ErrorCategory', () => {
    it('should have all expected categories', () => {
      expect(ErrorCategory.Parsing).toBe('PARSING');
      expect(ErrorCategory.Validation).toBe('VALIDATION');
      expect(ErrorCategory.Rendering).toBe('RENDERING');
      expect(ErrorCategory.OrgConnection).toBe('ORG_CONNECTION');
      expect(ErrorCategory.PreviewOrgExpired).toBe('PREVIEW_ORG_EXPIRED');
      expect(ErrorCategory.Runtime).toBe('RUNTIME');
    });
  });
});

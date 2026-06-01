import { SalesforceError, isSalesforceError } from '../../src/sdk/salesforceError';

describe('salesforceError', () => {
  describe('SalesforceError interface', () => {
    it('should allow creating an error with errorCode', () => {
      const error: SalesforceError = {
        name: 'SalesforceError',
        message: 'Test error',
        errorCode: 'INVALID_FIELD'
      };

      expect(error.name).toBe('SalesforceError');
      expect(error.message).toBe('Test error');
      expect(error.errorCode).toBe('INVALID_FIELD');
    });

    it('should allow creating an error without errorCode', () => {
      const error: SalesforceError = {
        name: 'SalesforceError',
        message: 'Test error'
      };

      expect(error.name).toBe('SalesforceError');
      expect(error.message).toBe('Test error');
      expect(error.errorCode).toBeUndefined();
    });
  });

  describe('isSalesforceError', () => {
    it('should return true for an Error with errorCode', () => {
      const error = new Error('Test error');
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (error as any).errorCode = 'INVALID_FIELD';

      expect(isSalesforceError(error)).toBe(true);
    });

    it('should return false for a standard Error without errorCode', () => {
      const error = new Error('Test error');

      expect(isSalesforceError(error)).toBe(false);
    });

    it('should return false for null', () => {
      expect(isSalesforceError(null)).toBe(false);
    });

    it('should return false for undefined', () => {
      expect(isSalesforceError(undefined)).toBe(false);
    });

    it('should return false for a string', () => {
      expect(isSalesforceError('error string')).toBe(false);
    });

    it('should return false for a number', () => {
      expect(isSalesforceError(123)).toBe(false);
    });

    it('should return false for an object without Error prototype', () => {
      const obj = { errorCode: 'SOME_CODE', message: 'error' };

      expect(isSalesforceError(obj)).toBe(false);
    });

    it('should return false for an array', () => {
      expect(isSalesforceError([])).toBe(false);
    });

    it('should return true for an Error with errorCode set to undefined', () => {
      const error = new Error('Test error');
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (error as any).errorCode = undefined;

      expect(isSalesforceError(error)).toBe(true);
    });

    it('should return true for an Error with errorCode set to empty string', () => {
      const error = new Error('Test error');
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (error as any).errorCode = '';

      expect(isSalesforceError(error)).toBe(true);
    });

    it('should work with custom Error subclasses', () => {
      class CustomError extends Error {
        errorCode?: string;
        constructor(message: string, errorCode?: string) {
          super(message);
          this.name = 'CustomError';
          this.errorCode = errorCode;
        }
      }

      const errorWithCode = new CustomError('Test', 'CODE_123');
      const errorWithoutCode = new CustomError('Test');
      const standardError = new Error('Standard');

      expect(isSalesforceError(errorWithCode)).toBe(true);
      expect(isSalesforceError(errorWithoutCode)).toBe(true);
      expect(isSalesforceError(standardError)).toBe(false);
    });

    it('should handle errors with additional properties', () => {
      const error = new Error('Test error');
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (error as any).errorCode = 'ERROR_CODE';
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (error as any).statusCode = 400;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (error as any).fields = ['field1', 'field2'];

      expect(isSalesforceError(error)).toBe(true);
    });
  });

  describe('type narrowing', () => {
    it('should allow accessing errorCode after type guard', () => {
      const error: unknown = new Error('Test');
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (error as any).errorCode = 'SOME_CODE';

      if (isSalesforceError(error)) {
        // TypeScript should know error is SalesforceError here
        expect(error.errorCode).toBe('SOME_CODE');
        expect(error.message).toBe('Test');
        expect(error.name).toBeDefined();
      } else {
        fail('Type guard should have returned true');
      }
    });

    it('should not allow accessing errorCode without type guard', () => {
      const error: unknown = new Error('Test');
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (error as any).errorCode = 'SOME_CODE';

      // This would be a TypeScript compile error without type guard
      // error.errorCode  // TS error: Property 'errorCode' does not exist on type 'unknown'

      // Type guard allows access
      if (isSalesforceError(error)) {
        expect(error.errorCode).toBe('SOME_CODE');
      }
    });
  });

  describe('real-world scenarios', () => {
    it('should handle Salesforce API error response', () => {
      // Simulating a typical Salesforce API error
      const apiError = new Error('Invalid field');
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (apiError as any).errorCode = 'INVALID_FIELD';
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (apiError as any).fields = ['Email'];
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (apiError as any).statusCode = 400;

      expect(isSalesforceError(apiError)).toBe(true);

      if (isSalesforceError(apiError)) {
        expect(apiError.errorCode).toBe('INVALID_FIELD');
        expect(apiError.message).toBe('Invalid field');
      }
    });

    it('should handle errors from try-catch blocks', () => {
      const errors: unknown[] = [];

      try {
        throw new Error('Standard error');
      } catch (e) {
        errors.push(e);
      }

      try {
        const sfError = new Error('Salesforce error');
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (sfError as any).errorCode = 'DUPLICATE_VALUE';
        throw sfError;
      } catch (e) {
        errors.push(e);
      }

      expect(isSalesforceError(errors[0])).toBe(false);
      expect(isSalesforceError(errors[1])).toBe(true);
    });

    it('should filter array of mixed errors', () => {
      const error1 = new Error('Error 1');
      const error2 = new Error('Error 2');
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (error2 as any).errorCode = 'SF_ERROR';
      const error3 = new Error('Error 3');
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (error3 as any).errorCode = 'ANOTHER_SF_ERROR';

      const errors = [error1, error2, error3];
      const salesforceErrors = errors.filter(isSalesforceError);

      expect(salesforceErrors).toHaveLength(2);
      expect(salesforceErrors[0].errorCode).toBe('SF_ERROR');
      expect(salesforceErrors[1].errorCode).toBe('ANOTHER_SF_ERROR');
    });
  });
});

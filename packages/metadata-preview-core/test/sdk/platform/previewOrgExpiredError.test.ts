import { PreviewOrgExpiredError, isPreviewOrgExpiredError } from '../../../src/sdk/platform/PreviewOrgExpiredError';
import { isSalesforceError } from '../../../src/sdk/types/salesforceError';

describe('PreviewOrgExpiredError', () => {
  describe('constructor', () => {
    it('should create error with message', () => {
      const error = new PreviewOrgExpiredError('Test message');

      expect(error.message).toBe('Test message');
      expect(error.name).toBe('PreviewOrgExpiredError');
      expect(error.code).toBe('PREVIEW_ORG_EXPIRED');
      expect(error.errorCode).toBe('PREVIEW_ORG_EXPIRED');
    });

    it('should create error with message and context', () => {
      const error = new PreviewOrgExpiredError('Test message', {
        orgId: '00Dxx000000001',
        expiresAt: '2026-05-19'
      });

      expect(error.message).toBe('Test message');
      expect(error.context).toEqual({
        orgId: '00Dxx000000001',
        expiresAt: '2026-05-19'
      });
    });

    it('should create error without context', () => {
      const error = new PreviewOrgExpiredError('Test message');

      expect(error.message).toBe('Test message');
      expect(error.context).toBeUndefined();
    });

    it('should be instance of Error', () => {
      const error = new PreviewOrgExpiredError('Test');
      expect(error).toBeInstanceOf(Error);
    });
  });

  describe('create', () => {
    it('should create error with standard message and context', () => {
      const error = PreviewOrgExpiredError.create('00Dxx000000001', '2026-05-19');

      expect(error.message).toBe('Preview org is no longer available or has expired');
      expect(error.context).toEqual({
        orgId: '00Dxx000000001',
        expiresAt: '2026-05-19'
      });
    });

    it('should create error with only orgId', () => {
      const error = PreviewOrgExpiredError.create('00Dxx000000001');

      expect(error.context).toEqual({ orgId: '00Dxx000000001' });
    });

    it('should create error with only expiresAt', () => {
      const error = PreviewOrgExpiredError.create(undefined, '2026-05-19');

      expect(error.context).toEqual({ expiresAt: '2026-05-19' });
    });

    it('should create error with no context', () => {
      const error = PreviewOrgExpiredError.create();

      expect(error.message).toBe('Preview org is no longer available or has expired');
      expect(error.context).toBeUndefined();
    });
  });

  describe('isPreviewOrgExpiredError', () => {
    it('should return true for PreviewOrgExpiredError instances', () => {
      const error = PreviewOrgExpiredError.create();
      expect(isPreviewOrgExpiredError(error)).toBe(true);
    });

    it('should return true for errors with PREVIEW_ORG_EXPIRED code', () => {
      const error = new Error('Test') as any;
      error.code = 'PREVIEW_ORG_EXPIRED';

      expect(isPreviewOrgExpiredError(error)).toBe(true);
    });

    it('should return false for regular errors', () => {
      const error = new Error('Test');
      expect(isPreviewOrgExpiredError(error)).toBe(false);
    });

    it('should return false for errors with different code', () => {
      const error = new Error('Test') as any;
      error.code = 'OTHER_ERROR';

      expect(isPreviewOrgExpiredError(error)).toBe(false);
    });

    it('should return false for non-error values', () => {
      expect(isPreviewOrgExpiredError('string')).toBe(false);
      expect(isPreviewOrgExpiredError(null)).toBe(false);
      expect(isPreviewOrgExpiredError(undefined)).toBe(false);
      expect(isPreviewOrgExpiredError({})).toBe(false);
    });
  });

  describe('SalesforceError compatibility', () => {
    it('should have errorCode field for SalesforceError compatibility', () => {
      const error = PreviewOrgExpiredError.create();
      expect(error.errorCode).toBe('PREVIEW_ORG_EXPIRED');
      expect(isSalesforceError(error)).toBe(true);
    });
  });

  describe('error throwing', () => {
    it('should be catchable and identifiable', () => {
      try {
        throw PreviewOrgExpiredError.create('00Dxx000000001');
      } catch (err) {
        expect(isPreviewOrgExpiredError(err)).toBe(true);
        expect((err as PreviewOrgExpiredError).context?.orgId).toBe('00Dxx000000001');
      }
    });
  });

  describe('backwards compatibility', () => {
    it('should work with existing usage (message only)', () => {
      // Existing usage in VSCodeCredentialProvider
      const error = new PreviewOrgExpiredError('Invalid PreviewOrgInfo record ID format: 123');

      expect(error.message).toBe('Invalid PreviewOrgInfo record ID format: 123');
      expect(error.code).toBe('PREVIEW_ORG_EXPIRED');
      expect(error.name).toBe('PreviewOrgExpiredError');
      expect(isPreviewOrgExpiredError(error)).toBe(true);
    });

    it('should work with new usage (create method)', () => {
      const error = PreviewOrgExpiredError.create('00Dxx000000001', '2026-05-19');

      expect(error.message).toBe('Preview org is no longer available or has expired');
      expect(error.context).toBeDefined();
      expect(isPreviewOrgExpiredError(error)).toBe(true);
    });
  });
});

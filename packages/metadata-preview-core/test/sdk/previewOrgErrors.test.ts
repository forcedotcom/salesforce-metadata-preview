import {
  PreviewOrgError,
  PreviewOrgIneligibleError,
  PreviewOrgTemporarilyUnavailableError,
  PreviewOrgCreationFailedError,
  PreviewOrgExpiredError,
  isPreviewOrgError,
  isRetryablePreviewOrgError,
  PREVIEW_TEMPORARILY_UNAVAILABLE_CODE,
  PREVIEW_TEMPORARILY_UNAVAILABLE_MESSAGE,
  PREVIEW_ELIGIBILITY_MESSAGES
} from '../../src/sdk/previewOrgErrors';

describe('previewOrgErrors', () => {
  describe('error classes', () => {
    it('PreviewOrgIneligibleError: code, retryable=false, name, message', () => {
      const e = new PreviewOrgIneligibleError('not eligible');
      expect(e).toBeInstanceOf(Error);
      expect(e).toBeInstanceOf(PreviewOrgError);
      expect(e.code).toBe('PREVIEW_ORG_INELIGIBLE');
      expect(e.retryable).toBe(false);
      expect(e.name).toBe('PreviewOrgIneligibleError');
      expect(e.message).toBe('not eligible');
    });

    it('PreviewOrgTemporarilyUnavailableError: retryable=true', () => {
      const e = new PreviewOrgTemporarilyUnavailableError('busy');
      expect(e.code).toBe('PREVIEW_ORG_TEMPORARILY_UNAVAILABLE');
      expect(e.retryable).toBe(true);
      expect(e.name).toBe('PreviewOrgTemporarilyUnavailableError');
    });

    it('PreviewOrgCreationFailedError: retryable=false', () => {
      const e = new PreviewOrgCreationFailedError('failed');
      expect(e.code).toBe('PREVIEW_ORG_CREATION_FAILED');
      expect(e.retryable).toBe(false);
      expect(e.name).toBe('PreviewOrgCreationFailedError');
    });

    it('PreviewOrgExpiredError: retryable=false', () => {
      const e = new PreviewOrgExpiredError('gone');
      expect(e.code).toBe('PREVIEW_ORG_EXPIRED');
      expect(e.retryable).toBe(false);
      expect(e.name).toBe('PreviewOrgExpiredError');
    });

    it('carries errorCode and fields when provided', () => {
      const e = new PreviewOrgIneligibleError('msg', {
        errorCode: 'FIELD_INTEGRITY_EXCEPTION',
        fields: ['SourceOrg']
      });
      expect(e.errorCode).toBe('FIELD_INTEGRITY_EXCEPTION');
      expect(e.fields).toEqual(['SourceOrg']);
    });

    it('sets `cause` as a property (es2020-safe) when an Error is passed', () => {
      const cause = new Error('root');
      const e = new PreviewOrgCreationFailedError('wrapper', { cause });
      expect((e as Error & { cause?: unknown }).cause).toBe(cause);
    });

    it('does NOT set `cause` when a non-Error is passed', () => {
      const e = new PreviewOrgCreationFailedError('wrapper', { cause: 'not-an-error' });
      expect((e as Error & { cause?: unknown }).cause).toBeUndefined();
    });
  });

  describe('isPreviewOrgError', () => {
    it('is true for any preview-org error subclass', () => {
      expect(isPreviewOrgError(new PreviewOrgIneligibleError('a'))).toBe(true);
      expect(isPreviewOrgError(new PreviewOrgTemporarilyUnavailableError('a'))).toBe(true);
      expect(isPreviewOrgError(new PreviewOrgCreationFailedError('a'))).toBe(true);
      expect(isPreviewOrgError(new PreviewOrgExpiredError('a'))).toBe(true);
    });

    it('is false for plain Errors and non-errors', () => {
      expect(isPreviewOrgError(new Error('plain'))).toBe(false);
      expect(isPreviewOrgError(null)).toBe(false);
      expect(isPreviewOrgError(undefined)).toBe(false);
      expect(isPreviewOrgError('string')).toBe(false);
      expect(isPreviewOrgError({ code: 'PREVIEW_ORG_INELIGIBLE' })).toBe(false);
    });
  });

  describe('isRetryablePreviewOrgError', () => {
    it('is true only for the temporarily-unavailable error', () => {
      expect(isRetryablePreviewOrgError(new PreviewOrgTemporarilyUnavailableError('a'))).toBe(true);
    });

    it('is false for the non-retryable preview-org errors', () => {
      expect(isRetryablePreviewOrgError(new PreviewOrgIneligibleError('a'))).toBe(false);
      expect(isRetryablePreviewOrgError(new PreviewOrgCreationFailedError('a'))).toBe(false);
      expect(isRetryablePreviewOrgError(new PreviewOrgExpiredError('a'))).toBe(false);
    });

    it('is false for non-preview-org errors', () => {
      expect(isRetryablePreviewOrgError(new Error('plain'))).toBe(false);
      expect(isRetryablePreviewOrgError(null)).toBe(false);
    });
  });

  describe('constants', () => {
    it('PREVIEW_TEMPORARILY_UNAVAILABLE_CODE is the server contract code', () => {
      expect(PREVIEW_TEMPORARILY_UNAVAILABLE_CODE).toBe('TEMPORARILY_UNAVAILABLE');
    });

    it('PREVIEW_TEMPORARILY_UNAVAILABLE_MESSAGE matches the server contract message', () => {
      expect(PREVIEW_TEMPORARILY_UNAVAILABLE_MESSAGE).toBe(
        'Preview functionality is temporarily unavailable. Please wait a few minutes and try again.'
      );
    });

    it('PREVIEW_ELIGIBILITY_MESSAGES holds the four exact server strings', () => {
      expect(PREVIEW_ELIGIBILITY_MESSAGES).toEqual([
        'Preview functionality is only available for Hyperforce sandboxes',
        'Preview functionality is only available for Dev and Dev Pro sandboxes',
        'Your sandbox org does not have the required perm for preview functionality',
        'You do not have the required permissions for preview functionality'
      ]);
      expect(PREVIEW_ELIGIBILITY_MESSAGES).toHaveLength(4);
    });
  });
});

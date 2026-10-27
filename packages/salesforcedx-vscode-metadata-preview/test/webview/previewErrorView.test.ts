import { PreviewResult } from '@salesforce/metadata-preview-core';
import { mapErrorView } from '../../src/webview/previewErrorView';

type FailedResult = Extract<PreviewResult, { status: 'failed' }>;

const failed = (overrides: Partial<FailedResult> = {}): FailedResult => ({
  status: 'failed',
  reason: 'something went wrong',
  ...overrides
});

describe('mapErrorView', () => {
  describe('title mapping (one case per code branch)', () => {
    it('maps PREVIEW_ORG_TEMPORARILY_UNAVAILABLE to the server time-out title', () => {
      expect(mapErrorView(failed({ code: 'PREVIEW_ORG_TEMPORARILY_UNAVAILABLE' }), false).title).toBe(
        'Server Time-out! Failed to load Preview Org.'
      );
    });

    it('maps PREVIEW_ORG_INELIGIBLE to the sandbox-unavailable title', () => {
      expect(mapErrorView(failed({ code: 'PREVIEW_ORG_INELIGIBLE' }), false).title).toBe(
        'Preview Org unavailable for this sandbox.'
      );
    });

    it('maps PREVIEW_ORG_CREATION_FAILED to the creation-failed title', () => {
      expect(mapErrorView(failed({ code: 'PREVIEW_ORG_CREATION_FAILED' }), false).title).toBe(
        'Failed to create your Preview Org.'
      );
    });

    it('maps PREVIEW_ORG_EXPIRED to the no-longer-available title', () => {
      expect(mapErrorView(failed({ code: 'PREVIEW_ORG_EXPIRED' }), false).title).toBe(
        'Your Preview Org is no longer available.'
      );
    });

    it('falls back to the generic title when there is no code', () => {
      expect(mapErrorView(failed({ code: undefined }), false).title).toBe('Failed to load Preview.');
    });

    it('falls back to the generic title for an unknown code', () => {
      expect(mapErrorView(failed({ code: 'SOMETHING_ELSE' }), false).title).toBe('Failed to load Preview.');
    });
  });

  it('passes the server reason through as the message verbatim', () => {
    const result = failed({ reason: 'Preview functionality is only available for Hyperforce sandboxes' });
    expect(mapErrorView(result, false).message).toBe(
      'Preview functionality is only available for Hyperforce sandboxes'
    );
  });

  describe('showRetry (keyed strictly off the retryable flag)', () => {
    it('is true only when retryable === true', () => {
      expect(mapErrorView(failed({ retryable: true }), false).showRetry).toBe(true);
    });

    it('is false when retryable === false', () => {
      expect(mapErrorView(failed({ retryable: false }), false).showRetry).toBe(false);
    });

    it('is false when retryable is absent', () => {
      expect(mapErrorView(failed(), false).showRetry).toBe(false);
    });
  });

  describe('a fixable deploy failure (Fix with Vibes on)', () => {
    it('offers no retry: running the same deploy again would fail the same way', () => {
      const view = mapErrorView(failed({ fixable: true }), true);
      expect(view.showRetry).toBe(false);
      expect(view.showFixWithVibes).toBe(true);
    });

    it('does not set the hand-off state: the host fills fixState and notice in later', () => {
      const view = mapErrorView(failed({ fixable: true }), true);
      expect(view.fixState).toBeUndefined();
      expect(view.notice).toBeUndefined();
    });
  });

  describe('detail passthrough', () => {
    it('joins the per-line detail chain into a newline-delimited string when present', () => {
      expect(mapErrorView(failed({ detail: ['Error: boom', '    at x'] }), false).detail).toBe('Error: boom\n    at x');
    });

    it('leaves detail undefined when absent', () => {
      expect(mapErrorView(failed(), false).detail).toBeUndefined();
    });

    it('leaves detail undefined for an empty chain', () => {
      expect(mapErrorView(failed({ detail: [] }), false).detail).toBeUndefined();
    });
  });

  describe('showFixWithVibes (gated on fixable AND the feature flag, never detail)', () => {
    it('is true only when fixable === true AND the feature flag is on', () => {
      expect(mapErrorView(failed({ fixable: true }), true).showFixWithVibes).toBe(true);
    });

    it('is false when fixable === true but the feature flag is off', () => {
      // The whole affordance is gated behind the VS Code setting: a fixable
      // failure alone is not enough. With the flag off the button stays hidden.
      expect(mapErrorView(failed({ fixable: true }), false).showFixWithVibes).toBe(false);
    });

    it('is false when fixable === false even with the feature flag on', () => {
      expect(mapErrorView(failed({ fixable: false }), true).showFixWithVibes).toBe(false);
    });

    it('is false when fixable is absent even with the feature flag on', () => {
      expect(mapErrorView(failed(), true).showFixWithVibes).toBe(false);
    });

    it('stays false for a non-deploy failure that carries detail but no fixable (flag on)', () => {
      // A preview-org lifecycle failure (e.g. expiry) surfaces `detail` from its
      // typed error's cause but is not agent-repairable, so the button must not
      // appear even with the flag on. This is the key guard: gate on `fixable`,
      // never on `detail`.
      const view = mapErrorView(failed({ detail: ['Error: org expired', '    at x'] }), true);
      expect(view.detail).toBe('Error: org expired\n    at x');
      expect(view.showFixWithVibes).toBe(false);
    });
  });
});

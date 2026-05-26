export class PreviewOrgExpiredError extends Error {
  readonly code = 'PREVIEW_ORG_EXPIRED';
  readonly errorCode = 'PREVIEW_ORG_EXPIRED';
  context?: Record<string, unknown>;

  constructor(message: string, context?: Record<string, unknown>) {
    super(message);
    this.name = 'PreviewOrgExpiredError';
    this.context = context;

    if (Error.captureStackTrace) {
      Error.captureStackTrace(this, PreviewOrgExpiredError);
    }
  }

  static create(orgId?: string, expiresAt?: string): PreviewOrgExpiredError {
    const context: Record<string, unknown> = {};
    if (orgId) context.orgId = orgId;
    if (expiresAt) context.expiresAt = expiresAt;

    return new PreviewOrgExpiredError(
      'Preview org is no longer available or has expired',
      Object.keys(context).length > 0 ? context : undefined
    );
  }
}

export function isPreviewOrgExpiredError(error: unknown): error is PreviewOrgExpiredError {
  return (
    error instanceof PreviewOrgExpiredError ||
    (error instanceof Error && 'code' in error && (error as any).code === 'PREVIEW_ORG_EXPIRED')
  );
}

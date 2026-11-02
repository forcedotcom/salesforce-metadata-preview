/**
 * Canonical names of the LOW-CARDINALITY telemetry events the core preview
 * pipeline emits through the injected {@link ITelemetry} (see
 * {@link PreviewContext.telemetry}). Mirrors the host's own event-name registry.
 *
 * Every property these events carry is non-PII BY CONSTRUCTION: a fixed
 * step-name enum, a fixed status enum, a fixed size bucket, and numeric
 * durations. They also carry Salesforce org identifiers (`sourceOrgId`, `orgId`)
 * when an org has been provisioned — non-personal 18-char org IDs, deliberately
 * included so support can correlate a customer's telemetry with their org. No
 * file names, paths, usernames, emails, or content ever ride here, so these
 * events never route through a sanitizer. A non-VS-Code host (or disabled
 * telemetry) gets {@link NoOpTelemetry}, so emitting is always safe.
 */
export const CoreTelemetryEvent = {
  /**
   * One per EXECUTED setup step (skipped steps emit nothing). Carries the fixed
   * step name and outcome as properties `{ step, status }`, the org identifiers
   * `{ sourceOrgId?, orgId? }` once an org exists, and the step's wall-clock cost
   * as measurement `{ durationMs }`. `status` is `success` / `failed`, except for
   * the seedData step, which reports its own outcome (`seeded` / `partial` /
   * `failed` / `skipped`) because it never fails the preview. The deploy step's `durationMs` is the
   * deploy's own start-to-end time.
   */
  SetupStep: 'preview.setupStep',
  /**
   * Emitted once when the deploy step runs, carrying a coarse size bucket
   * `{ scaleBucket }` for the deploy's total component count — never the exact
   * count, so it cannot fingerprint a project — plus the org identifiers
   * `{ sourceOrgId?, orgId? }`.
   */
  DeployScale: 'preview.deployScale'
} as const;

export type CoreTelemetryEventName = (typeof CoreTelemetryEvent)[keyof typeof CoreTelemetryEvent];

/** Fixed, non-fingerprinting size buckets for a deploy's total component count. */
export type DeployScaleBucket = '1-10' | '11-50' | '51-200' | '201-500' | '500+';

/**
 * Map a deploy's total component count to a coarse size bucket, or `undefined`
 * when there is nothing meaningful to report. Deliberately lossy: we report the
 * ORDER OF MAGNITUDE of a project's scale, never the exact count, so the signal
 * can't be joined with other dimensions to fingerprint a specific project.
 *
 * Non-positive and non-finite inputs are guarded HERE (returning `undefined`)
 * rather than trusting the caller: this is a public SDK export, so a future
 * caller that skips the orchestrator's own guard still can't emit a misleading
 * bucket for a `0`, `-5`, or `NaN` total.
 */
export function bucketComponentScale(total: number): DeployScaleBucket | undefined {
  if (!Number.isFinite(total) || total <= 0) return undefined;
  if (total <= 10) return '1-10';
  if (total <= 50) return '11-50';
  if (total <= 200) return '51-200';
  if (total <= 500) return '201-500';
  return '500+';
}

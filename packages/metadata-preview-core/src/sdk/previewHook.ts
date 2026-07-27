import type { Connection } from '@salesforce/core';
import type { ILogger } from './logger';
import type { PreviewOrgRecord } from './previewStorage';
import type { IProjectFiles } from './projectFiles';

/**
 * Named phases a host can attach a {@link PreviewHook} to. The runtime treats
 * every registered pipeline step as an anchor; a hook says "pre this step"
 * or "post this step" — same insertion machinery whether the anchor is the
 * built-in `deployMetadata`/`assignPermissions` or a host-registered step.
 *
 * Well-known built-in anchors (stable):
 *   - `getOrCreateOrg`      — org clone / reuse
 *   - `deployMetadata`      — SDR deploy of the project's sources
 *   - `assignPermissions`   — permission-set assignment (opt-in via plugin metadata)
 *
 * A hook registered for an anchor that isn't in the registry is a NO-OP (logged
 * once at info). Hook splicing runs at engine construction against the steps
 * registered at that point, so anchor lookups happen once — a hook cannot
 * attach to a step added to the registry after the engine has been built.
 */
export type HookPosition = 'pre' | 'post';

/**
 * View of the pipeline state a hook sees. Deliberately narrower than the
 * runtime-internal `SetupContext`:
 *   - Read-only `connection` / `record` / `projectFiles` / `logger`.
 *   - No access to the step registry, `results` map, or `stepConfigs` — those
 *     are runtime plumbing that would leak internal shape onto host code.
 * A hook that needs to persist "I ran" state should do it through
 * `IPreviewStorage` (via the host, keyed off `record.orgId`) — the runtime
 * won't do it for you, so a re-preview won't skip your hook unless you say so.
 *
 * `connection` and `record` are BOTH populated by the time any hook fires:
 * `getOrCreateOrg` is always the first step, and a hook is only invoked after
 * its anchor step's precondition has been evaluated — so pre/post hooks on
 * `deployMetadata` / `assignPermissions` see a live handle.
 */
export interface HookContext {
  readonly connection: Connection;
  readonly record: PreviewOrgRecord;
  readonly projectFiles: IProjectFiles;
  readonly logger: ILogger;
}

/**
 * Host-authored pipeline extension. A hook runs INSIDE the same execution
 * machinery as a built-in step — retries, timeouts, and `stopAfter` all apply
 * uniformly — so a host doesn't need to reinvent them for a post-deploy publish.
 *
 * Typical use: run a metadata-type-specific publish step after `deployMetadata`
 * (e.g. AiAuthoringBundle publish, Flow activation). Register one hook per
 * concern rather than piling logic into a single hook — smaller retryable
 * units, cleaner logs, and hooks can be independently disabled.
 *
 * Ordering rules (deterministic):
 *   - `pre` hooks fire in registration order, immediately before the anchor
 *     step executes. SKIPPED entirely when the anchor's own `shouldExecute`
 *     returns false — "before this step" is meaningless if the step won't run.
 *     A `pre:getOrCreateOrg` hook is REJECTED at engine construction (logged
 *     at warn and dropped) because a pre-hook's `HookContext` requires a live
 *     `connection`/`record`, which don't exist yet. Register that work as
 *     `post:getOrCreateOrg` instead.
 *   - `post` hooks fire in registration order, immediately after the anchor
 *     step succeeds. SKIPPED when the anchor is skipped by `shouldExecute` OR
 *     when the anchor's execute() returns a failure result. Chain failure of
 *     the anchor stops the pipeline before a post-hook has a chance to run.
 *   - Two hooks with the same phase run in the order they appear in
 *     `PreviewContext.hooks`.
 *   - Hook failures halt the pipeline the same way a step failure does — the
 *     orchestrator returns `{ ok: false, error }` and the engine surfaces the
 *     `PreviewFailure` (including any attached `componentErrors[]`).
 *   - Per-step config (`stepConfigs`) for a hook is keyed by the hook's raw
 *     `name`, NOT any internal prefix. A host tuning a hook's `timeout` /
 *     `maxRetries` writes `stepConfigs['<hookName>'] = { ... }`.
 */
export interface PreviewHook {
  /**
   * Stable identifier surfaced in logs. Must be unique across all hooks in a
   * single `PreviewEngine`; a duplicate throws at engine construction so the
   * host discovers the collision deterministically, not at first preview.
   * Doesn't need to be disjoint from built-in step names — the runtime
   * namespaces hook registrations under a `hook:` prefix internally.
   */
  readonly name: string;

  /**
   * Anchor step + position. The anchor is a step name from the registry
   * (`deployMetadata`, `assignPermissions`, `getOrCreateOrg`, or a
   * host-registered step). Unknown anchors are logged and skipped, never thrown.
   */
  readonly phase: {
    position: HookPosition;
    step: string;
  };

  /**
   * Optional predicate. Return `false` to skip this hook for the current
   * preview (e.g. "only for AiAuthoringBundle-bearing projects"). Errors from
   * `shouldRun` are treated as `false` and logged — a broken predicate must
   * not fail the pipeline.
   *
   * Absent → the hook always runs when its anchor step runs.
   */
  shouldRun?(context: HookContext): boolean | Promise<boolean>;

  /**
   * The hook body. Errors thrown here halt the pipeline (same contract as a
   * step failure); attach `componentErrors[]` to a real `Error` if you want
   * per-item detail carried through to `PreviewFailure`.
   */
  run(context: HookContext): Promise<void>;
}

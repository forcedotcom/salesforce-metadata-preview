import { BaseSetupStep } from './base/baseSetupStep';
import { SetupContext, SetupStepResult } from './contracts/setupContext';
import { SetupStepStrategy } from './contracts/setupStep';
import { BaseStepConfig } from './contracts/setupStepConfig';
import { HookContext, HookPosition, PreviewHook } from '../../sdk/previewHook';

/**
 * Internal adapter: wraps a host-authored {@link PreviewHook} as a
 * {@link BaseSetupStep} so it runs through the same execute machinery as the
 * built-in steps (retries, timeouts, `stopAfter`, error propagation into
 * `PreviewResult`).
 *
 * Not exported from the package: hooks are the public extension surface; the
 * step machinery stays internal so its shape can evolve without breaking hosts.
 *
 * The step's `name` is prefixed (`hook:<hookName>`) so it can't collide with a
 * real registered step name inside the registry. Per-step config lookups
 * (`stepConfigs`) intentionally key off the hook's RAW name — see
 * {@link getStepConfig} — so hosts don't have to know the internal prefix to
 * tune a hook's timeout/retries.
 */
export class HookSetupStep extends BaseSetupStep {
  readonly name: string;
  private readonly hook: PreviewHook;
  /** The step this hook is anchored to, so post-hooks can gate on its success. */
  private readonly anchor: SetupStepStrategy;
  private readonly position: HookPosition;

  constructor(hook: PreviewHook, anchor: SetupStepStrategy, position: HookPosition) {
    // Pass the SAME tag we use as `this.name` so `BaseSetupStep.log()` (which
    // tags via `loggerName`) and orchestrator step-level logs (which use
    // `step.name`) share one grep-friendly identifier: `hook:<hookName>`.
    super(`hook:${hook.name}`);
    this.hook = hook;
    this.anchor = anchor;
    this.position = position;
    this.name = `hook:${hook.name}`;
  }

  /**
   * A hook runs when:
   *   1. connection + record are populated (getOrCreateOrg has fired),
   *   2. the anchor gate holds — pre-hooks skip when the anchor's
   *      `shouldExecute` returns false (the anchor won't run, so "before it"
   *      is meaningless); post-hooks skip when the anchor was SKIPPED
   *      (`results` has no entry for it) or FAILED, matching the
   *      "only if the anchor succeeded" contract in `PreviewHook`, and
   *   3. the hook's own `shouldRun` (if any) returns true.
   *
   * `shouldRun` errors are swallowed → false and logged — a broken predicate
   * must never halt the pipeline. A hook that WANTS to fail should throw from
   * `run()`, not from `shouldRun()`.
   */
  async shouldExecute(context: SetupContext): Promise<boolean> {
    if (!context.connection || !context.record) {
      return false;
    }

    if (this.position === 'pre') {
      // Skip when the anchor itself would skip — "before this step" is
      // meaningless if the step isn't going to run.
      try {
        const anchorWillRun = await this.anchor.shouldExecute(context);
        if (!anchorWillRun) return false;
      } catch (error) {
        // If the anchor's shouldExecute throws, let the anchor itself surface
        // the error when it runs. Fail open here so the hook still gates on
        // shouldRun below — but preserve the trace for diagnostics.
        this.log(context).debug(`Anchor '${this.anchor.name}' shouldExecute threw during hook gate`, {
          error: error instanceof Error ? error.message : String(error)
        });
      }
    } else {
      // post: only fire if the anchor ran AND succeeded.
      const anchorResult = context.results.get(this.anchor.name);
      if (!anchorResult || !anchorResult.success) return false;
    }

    if (!this.hook.shouldRun) {
      return true;
    }
    try {
      const hookContext = this.toHookContext(context);
      return await this.hook.shouldRun(hookContext);
    } catch (error) {
      this.log(context).warn(`Hook '${this.hook.name}' shouldRun threw; skipping`, {
        error: error instanceof Error ? error.message : String(error)
      });
      return false;
    }
  }

  protected async doExecute(context: SetupContext): Promise<SetupStepResult> {
    // No `requireConnection` guard here — `shouldExecute` already gated on
    // connection+record above, and the orchestrator won't call execute() when
    // shouldExecute returned false. `toHookContext`'s non-null assertions hold.
    const log = this.log(context);
    log.info(`Running hook '${this.hook.name}'`);
    // Throw (don't catch-and-return-failure): the retry loop in BaseSetupStep
    // only retries when doExecute throws — swallowing here would silently
    // disable `maxRetries` for hooks. handleError() preserves the original
    // error object, so any attached `componentErrors[]` still flows through
    // toFailedResult unchanged.
    await this.hook.run(this.toHookContext(context));
    return this.createSuccessResult(`Hook '${this.hook.name}' completed`);
  }

  /**
   * Per-step config for a hook is keyed by the hook's raw `name` — NOT the
   * internal `hook:` prefix — so hosts can tune timeout/retries without
   * knowing the runtime's namespacing scheme.
   */
  protected getStepConfig<T extends BaseStepConfig>(context: SetupContext): T | undefined {
    return context.stepConfigs?.[this.hook.name] as T;
  }

  /**
   * Override to attribute the failure to the hook by name in the user-facing
   * `reason`. The base implementation surfaces only the raw error message, which
   * for a hook loses the "this came from a host hook, not a built-in step"
   * context that a host reading `PreviewResult.reason` needs to diagnose.
   */
  protected handleError(error: unknown, context: SetupContext, duration: number): SetupStepResult {
    const errorMessage = error instanceof Error ? error.message : String(error);
    const reason = `Hook '${this.hook.name}' failed: ${errorMessage}`;

    this.log(context).error(reason, { error, duration });

    return this.createFailureResult(reason, error);
  }

  /**
   * Narrow the runtime SetupContext to the public HookContext view. Handing a
   * hook the raw SetupContext would leak the results map, step configs, and
   * UI service — internal plumbing whose shape must be free to evolve.
   */
  private toHookContext(context: SetupContext): HookContext {
    return {
      connection: context.connection!,
      record: context.record!,
      projectFiles: context.projectFiles,
      logger: context.logger.child(`hook:${this.hook.name}`)
    };
  }
}

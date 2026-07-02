/**
 * Host-implemented UI surface for showing messages and progress indicators.
 * Lets the engine remain IDE-agnostic while still surfacing user feedback.
 */
export interface IUIService {
  /** Show an error message to the user. */
  showError(message: string): void;

  /** Show a warning message to the user. */
  showWarning(message: string): void;

  /** Show an informational message to the user. */
  showInfo(message: string): void;

  /**
   * Show a progress indicator while executing an async operation.
   * @param title - The title/message to show with the progress indicator
   * @param task - The async task to execute
   * @returns Promise that resolves with the task result
   */
  withProgress<T>(title: string, task: () => Promise<T>): Promise<T>;

  /**
   * Report a discrete stage in a multi-stage operation. Optional — hosts that
   * don't render structured progress can omit it and the core skips stage
   * reporting (via optional chaining), so this is a non-breaking addition.
   *
   * `total` is the number of stages that will run THIS invocation and varies
   * per invocation: a warm org that skips deploy/perms reports a smaller total
   * than a cold first preview. The host renders "Stage {index} of {total}".
   */
  reportStage?(stage: { index: number; total: number; label: string }): void;

  /**
   * Optional host capability. When `true`, the host renders preview progress and
   * failures in its own surface (e.g. VS Code's in-panel "Stage N of M" stepper +
   * error state), so:
   *  - core suppresses its failure toasts (`showError` for pipeline failures), and
   *  - the host's own `withProgress` implementation suppresses its notification
   *    chrome (it still runs the task; it just doesn't show a spinner).
   * Absent/false → core toasts failures and the host shows progress spinners
   * (today's behavior; keeps web/server hosts from going dark). Does NOT affect
   * the `no-plugin` message (no in-panel equivalent).
   */
  rendersPreviewFailures?: boolean;
}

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
}

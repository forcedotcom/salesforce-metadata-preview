/**
 * Generic UI service interface for showing messages and progress indicators
 * This allows plugins to be IDE-agnostic while still providing user feedback
 */
export interface UIService {
  /**
   * Show an error message to the user
   * @param message - The error message to display
   */
  showError(message: string): void;

  /**
   * Show a warning message to the user
   * @param message - The warning message to display
   */
  showWarning(message: string): void;

  /**
   * Show an informational message to the user
   * @param message - The info message to display
   */
  showInfo(message: string): void;

  /**
   * Show a progress indicator while executing an async operation
   * @param title - The title/message to show with the progress indicator
   * @param task - The async task to execute
   * @returns Promise that resolves with the task result
   */
  withProgress<T>(title: string, task: () => Promise<T>): Promise<T>;
}

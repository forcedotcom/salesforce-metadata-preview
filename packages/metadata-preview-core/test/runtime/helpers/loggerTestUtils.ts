/**
 * Legacy test utilities for logger initialization.
 * These are kept for backwards compatibility but are now no-ops.
 * Tests should create their own ILogger mocks as needed.
 */

export const initializeTestLogger = (): void => {
  // No-op: Tests should create their own ILogger mocks
};

export const disposeTestLogger = (): void => {
  // No-op: Tests should clean up their own mocks
};

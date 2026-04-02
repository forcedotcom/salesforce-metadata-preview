import { Logger } from '@salesforce/salesforcedx-preview-core';

export const initializeTestLogger = (): void => {
  Logger.initializeOutputChannel({
    appendLine: jest.fn(),
    show: jest.fn(),
    dispose: jest.fn()
  });
};

export const disposeTestLogger = (): void => {
  Logger.disposeOutputChannel();
};

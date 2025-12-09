/*
 * Copyright (c) 2020, salesforce.com, inc.
 * All rights reserved.
 * Licensed under the BSD 3-Clause license.
 * For full license text, see LICENSE.txt file in the repo root or https://opensource.org/licenses/BSD-3-Clause
 */

import { CommandExecution } from '@salesforce/salesforcedx-utils';
import { Subject } from 'rxjs/Subject';
import * as vscode from 'vscode';
import { ProgressNotification } from '../../../src/commands/progressNotification';

describe('ProgressNotification', () => {
  let mockExecution: CommandExecution;
  let mockToken: vscode.CancellationTokenSource;
  let mockProgress: vscode.Progress<{ message?: string; increment?: number }>;
  let mockCancellationToken: vscode.CancellationToken;
  let processExitSubject: Subject<number | undefined>;
  let processErrorSubject: Subject<Error | undefined>;
  let onCancellationCallback: ((e: any) => void) | undefined;

  beforeEach(() => {
    processExitSubject = new Subject();
    processErrorSubject = new Subject();
    onCancellationCallback = undefined;

    mockExecution = {
      command: {
        toString: jest.fn().mockReturnValue('sf project create')
      },
      processExitSubject: processExitSubject as any,
      processErrorSubject: processErrorSubject as any
    } as unknown as CommandExecution;

    mockToken = {
      token: {
        isCancellationRequested: false
      },
      cancel: jest.fn(),
      dispose: jest.fn()
    } as unknown as vscode.CancellationTokenSource;

    mockProgress = {
      report: jest.fn()
    };

    mockCancellationToken = {
      isCancellationRequested: false,
      onCancellationRequested: jest.fn((callback: (e: any) => void) => {
        onCancellationCallback = callback;
        return { dispose: jest.fn() };
      }) as any
    };
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('show', () => {
    it('should show progress notification with default location', async () => {
      const mockWithProgress = jest.spyOn(vscode.window, 'withProgress').mockImplementation((options, task) => {
        expect(options.location).toBe(vscode.ProgressLocation.Notification);
        expect(options.cancellable).toBe(true);
        // Immediately exit the process
        setTimeout(() => processExitSubject.next(0), 0);
        return task(mockProgress, mockCancellationToken) as Promise<any>;
      });

      await ProgressNotification.show(mockExecution, mockToken);

      expect(mockWithProgress).toHaveBeenCalled();
    });

    it('should handle cancellation from user', done => {
      jest.spyOn(vscode.window, 'withProgress').mockImplementation((options, task) => {
        // Start the task which sets up the cancellation handler
        const promise = task(mockProgress, mockCancellationToken) as Promise<any>;

        // Trigger the cancellation after a short delay
        setTimeout(() => {
          if (onCancellationCallback) {
            onCancellationCallback({});
          }
        }, 10);

        return promise;
      });

      ProgressNotification.show(mockExecution, mockToken).then(() => {
        expect(mockToken.cancel).toHaveBeenCalled();
        done();
      });
    });

    it('should resolve when process exits', async () => {
      jest.spyOn(vscode.window, 'withProgress').mockImplementation((options, task) => {
        const promise = task(mockProgress, mockCancellationToken) as Promise<any>;
        // Trigger process exit after a short delay
        setTimeout(() => processExitSubject.next(0), 10);
        return promise;
      });

      await ProgressNotification.show(mockExecution, mockToken);

      expect(mockToken.cancel).not.toHaveBeenCalled();
    });

    it('should resolve when process errors', async () => {
      jest.spyOn(vscode.window, 'withProgress').mockImplementation((options, task) => {
        const promise = task(mockProgress, mockCancellationToken) as Promise<any>;
        // Trigger process error after a short delay
        setTimeout(() => processErrorSubject.next(new Error('Test error')), 10);
        return promise;
      });

      await ProgressNotification.show(mockExecution, mockToken);

      expect(mockToken.cancel).not.toHaveBeenCalled();
    });

    it('should use custom progress location when provided', async () => {
      const mockWithProgress = jest.spyOn(vscode.window, 'withProgress').mockImplementation((options, task) => {
        expect(options.location).toBe(vscode.ProgressLocation.Window);
        setTimeout(() => processExitSubject.next(0), 0);
        return task(mockProgress, mockCancellationToken) as Promise<any>;
      });

      await ProgressNotification.show(mockExecution, mockToken, vscode.ProgressLocation.Window);

      expect(mockWithProgress).toHaveBeenCalled();
    });

    it('should report progress when progressReporter is provided', done => {
      const progressReporter = new Subject<number>();

      jest.spyOn(vscode.window, 'withProgress').mockImplementation((options, task) => {
        const promise = task(mockProgress, mockCancellationToken) as Promise<any>;

        // Report some progress
        setTimeout(() => progressReporter.next(25), 10);
        setTimeout(() => progressReporter.next(50), 20);
        setTimeout(() => progressReporter.complete(), 30);

        return promise;
      });

      ProgressNotification.show(mockExecution, mockToken, undefined, progressReporter as any).then(() => {
        expect(mockProgress.report).toHaveBeenCalled();
        const calls = (mockProgress.report as jest.Mock).mock.calls;
        // Check that increment was reported
        expect(calls.some(call => call[0].increment !== undefined)).toBe(true);
        done();
      });
    });
  });
});

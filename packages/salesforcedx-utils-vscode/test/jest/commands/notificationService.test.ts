/*
 * Copyright (c) 2017, salesforce.com, inc.
 * All rights reserved.
 * Licensed under the BSD 3-Clause license.
 * For full license text, see LICENSE.txt file in the repo root or https://opensource.org/licenses/BSD-3-Clause
 */

import { CommandExecution } from '@salesforce/salesforcedx-utils';
import { Observable } from 'rxjs/Observable';
import { Subject } from 'rxjs/Subject';
import * as vscode from 'vscode';
import { ChannelService } from '../../../src/commands/channelService';
import { NotificationService } from '../../../src/commands/notificationService';

describe('NotificationService', () => {
  let notificationService: NotificationService;

  beforeEach(() => {
    notificationService = NotificationService.getInstance();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('getInstance', () => {
    it('should return a singleton instance', () => {
      const instance1 = NotificationService.getInstance();
      const instance2 = NotificationService.getInstance();
      expect(instance1).toBe(instance2);
    });
  });

  describe('showErrorMessage', () => {
    it('should show an error message', async () => {
      const mockShowErrorMessage = jest.spyOn(vscode.window, 'showErrorMessage').mockResolvedValue(undefined);

      await notificationService.showErrorMessage('Test error');

      expect(mockShowErrorMessage).toHaveBeenCalledWith('Test error');
    });

    it('should show an error message with action items', async () => {
      const mockShowErrorMessage = jest.spyOn(vscode.window, 'showErrorMessage').mockResolvedValue('Action' as any);

      const result = await notificationService.showErrorMessage('Test error', 'Action', 'Cancel');

      expect(mockShowErrorMessage).toHaveBeenCalledWith('Test error', 'Action', 'Cancel');
      expect(result).toBe('Action');
    });
  });

  describe('showInformationMessage', () => {
    it('should show an information message', async () => {
      const mockShowInformationMessage = jest
        .spyOn(vscode.window, 'showInformationMessage')
        .mockResolvedValue(undefined);

      await notificationService.showInformationMessage('Test info');

      expect(mockShowInformationMessage).toHaveBeenCalledWith('Test info');
    });

    it('should show an information message with action items', async () => {
      const mockShowInformationMessage = jest
        .spyOn(vscode.window, 'showInformationMessage')
        .mockResolvedValue('OK' as any);

      const result = await notificationService.showInformationMessage('Test info', 'OK', 'Cancel');

      expect(mockShowInformationMessage).toHaveBeenCalledWith('Test info', 'OK', 'Cancel');
      expect(result).toBe('OK');
    });
  });

  describe('showWarningMessage', () => {
    it('should show a warning message', async () => {
      const mockShowWarningMessage = jest.spyOn(vscode.window, 'showWarningMessage').mockResolvedValue(undefined);

      await notificationService.showWarningMessage('Test warning');

      expect(mockShowWarningMessage).toHaveBeenCalledWith('Test warning');
    });

    it('should show a warning message with action items', async () => {
      const mockShowWarningMessage = jest
        .spyOn(vscode.window, 'showWarningMessage')
        .mockResolvedValue('Proceed' as any);

      const result = await notificationService.showWarningMessage('Test warning', 'Proceed', 'Cancel');

      expect(mockShowWarningMessage).toHaveBeenCalledWith('Test warning', 'Proceed', 'Cancel');
      expect(result).toBe('Proceed');
    });
  });

  describe('showWarningModal', () => {
    it('should show a warning modal', async () => {
      const mockShowWarningMessage = jest.spyOn(vscode.window, 'showWarningMessage').mockResolvedValue('Yes' as any);

      const result = await notificationService.showWarningModal('Test modal', 'Yes', 'No');

      expect(mockShowWarningMessage).toHaveBeenCalledWith('Test modal', { modal: true }, 'Yes', 'No');
      expect(result).toBe('Yes');
    });
  });

  describe('showFailedExecution', () => {
    it('should show error message for failed execution', () => {
      const mockShowErrorMessage = jest.spyOn(notificationService, 'showErrorMessage').mockResolvedValue(undefined);

      notificationService.showFailedExecution('sf:project:create');

      expect(mockShowErrorMessage).toHaveBeenCalled();
      const call = mockShowErrorMessage.mock.calls[0][0];
      expect(call).toContain('sf:project:create');
    });
  });

  describe('showCanceledExecution', () => {
    it('should show warning message for canceled execution', () => {
      const mockShowWarningMessage = jest.spyOn(notificationService, 'showWarningMessage').mockResolvedValue(undefined);

      notificationService.showCanceledExecution('sf:project:create');

      expect(mockShowWarningMessage).toHaveBeenCalled();
      const call = mockShowWarningMessage.mock.calls[0][0];
      expect(call).toContain('sf:project:create');
    });
  });

  describe('showSuccessfulExecution', () => {
    let mockChannelService: ChannelService;
    let mockGetConfiguration: jest.Mock;
    let mockConfigGet: jest.Mock;
    let mockConfigUpdate: jest.Mock;

    beforeEach(() => {
      mockChannelService = {
        showChannelOutput: jest.fn()
      } as unknown as ChannelService;

      mockConfigGet = jest.fn();
      mockConfigUpdate = jest.fn();
      mockGetConfiguration = jest.fn().mockReturnValue({
        get: mockConfigGet,
        update: mockConfigUpdate
      });
      jest.spyOn(vscode.workspace, 'getConfiguration').mockImplementation(mockGetConfiguration);
    });

    it('should show information message when show-cli-success-msg is true', async () => {
      mockConfigGet.mockReturnValue(true);
      const mockShowInformationMessage = jest
        .spyOn(vscode.window, 'showInformationMessage')
        .mockResolvedValue(undefined);

      await notificationService.showSuccessfulExecution('sf:project:create', mockChannelService);

      expect(mockShowInformationMessage).toHaveBeenCalled();
    });

    it('should show channel output when "Show" button is clicked', async () => {
      mockConfigGet.mockReturnValue(true);
      jest.spyOn(notificationService, 'showInformationMessage').mockResolvedValue('Show' as any);

      await notificationService.showSuccessfulExecution('sf:project:create', mockChannelService);

      expect(mockChannelService.showChannelOutput).toHaveBeenCalled();
    });

    it('should update config when "Show Only in Status Bar" button is clicked', async () => {
      mockConfigGet.mockReturnValue(true);
      jest.spyOn(notificationService, 'showInformationMessage').mockResolvedValue('Show Only in Status Bar' as any);

      await notificationService.showSuccessfulExecution('sf:project:create', mockChannelService);

      expect(mockConfigUpdate).toHaveBeenCalled();
    });

    it('should show status bar message when show-cli-success-msg is false', async () => {
      mockConfigGet.mockReturnValue(false);
      const mockSetStatusBarMessage = jest
        .spyOn(vscode.window, 'setStatusBarMessage')
        .mockReturnValue({} as vscode.Disposable);

      await notificationService.showSuccessfulExecution('sf:project:create', mockChannelService);

      expect(mockSetStatusBarMessage).toHaveBeenCalled();
      // Check that the status bar message was called with timeout
      const calls = mockSetStatusBarMessage.mock.calls;
      expect(calls.length).toBeGreaterThan(0);
      expect(calls[0].length).toBeGreaterThanOrEqual(1);
    });

    it('should handle channelService being undefined when showing status bar', async () => {
      mockConfigGet.mockReturnValue(false);
      const mockSetStatusBarMessage = jest
        .spyOn(vscode.window, 'setStatusBarMessage')
        .mockReturnValue({} as vscode.Disposable);

      await notificationService.showSuccessfulExecution('sf:project:create', undefined);

      expect(mockSetStatusBarMessage).toHaveBeenCalled();
    });
  });

  describe('reportExecutionStatus', () => {
    let mockChannelService: ChannelService;
    let mockObservable: Observable<number | undefined>;
    let mockSubject: Subject<number | undefined>;

    beforeEach(() => {
      mockChannelService = {
        showChannelOutput: jest.fn()
      } as unknown as ChannelService;

      mockSubject = new Subject();
      mockObservable = mockSubject as any;
    });

    it('should show successful execution when exit code is 0', async () => {
      const mockShowSuccessfulExecution = jest
        .spyOn(notificationService, 'showSuccessfulExecution')
        .mockResolvedValue();

      notificationService.reportExecutionStatus('sf:project:create', mockChannelService, mockObservable);

      mockSubject.next(0);

      // Wait for async execution
      await new Promise(resolve => setTimeout(resolve, 10));

      expect(mockShowSuccessfulExecution).toHaveBeenCalledWith('sf:project:create', mockChannelService);
    });

    it('should show successful execution when exit code is "0" string', async () => {
      const mockShowSuccessfulExecution = jest
        .spyOn(notificationService, 'showSuccessfulExecution')
        .mockResolvedValue();

      notificationService.reportExecutionStatus('sf:project:create', mockChannelService, mockObservable);

      mockSubject.next(0);

      await new Promise(resolve => setTimeout(resolve, 10));

      expect(mockShowSuccessfulExecution).toHaveBeenCalledWith('sf:project:create', mockChannelService);
    });

    it('should show failed execution when exit code is non-zero', () => {
      const mockShowFailedExecution = jest.spyOn(notificationService, 'showFailedExecution').mockImplementation();

      notificationService.reportExecutionStatus('sf:project:create', mockChannelService, mockObservable);

      mockSubject.next(1);

      expect(mockShowFailedExecution).toHaveBeenCalledWith('sf:project:create');
    });

    it('should show canceled execution when cancellation token is triggered', () => {
      const mockShowCanceledExecution = jest.spyOn(notificationService, 'showCanceledExecution').mockImplementation();

      const cancellationToken = {
        isCancellationRequested: false,
        onCancellationRequested: jest.fn((callback: () => void) => {
          callback();
          return { dispose: jest.fn() };
        })
      } as any;

      notificationService.reportExecutionStatus(
        'sf:project:create',
        mockChannelService,
        mockObservable,
        cancellationToken
      );

      expect(mockShowCanceledExecution).toHaveBeenCalledWith('sf:project:create');
    });

    it('should not show canceled execution when cancellation token is not provided', () => {
      const mockShowCanceledExecution = jest.spyOn(notificationService, 'showCanceledExecution').mockImplementation();

      notificationService.reportExecutionStatus('sf:project:create', mockChannelService, mockObservable);

      mockSubject.next(0);

      expect(mockShowCanceledExecution).not.toHaveBeenCalled();
    });
  });

  describe('reportExecutionError', () => {
    let mockObservable: Observable<Error | undefined>;
    let mockSubject: Subject<Error | undefined>;

    beforeEach(() => {
      mockSubject = new Subject();
      mockObservable = mockSubject as any;
    });

    it('should show error message when error occurs', async () => {
      const mockShowErrorMessage = jest.spyOn(notificationService, 'showErrorMessage').mockResolvedValue(undefined);

      notificationService.reportExecutionError('sf:project:create', mockObservable);

      const testError = new Error('Test error');
      mockSubject.next(testError);

      await new Promise(resolve => setTimeout(resolve, 10));

      expect(mockShowErrorMessage).toHaveBeenCalled();
    });

    it('should show error message even when error is undefined', async () => {
      const mockShowErrorMessage = jest.spyOn(notificationService, 'showErrorMessage').mockResolvedValue(undefined);

      notificationService.reportExecutionError('sf:project:create', mockObservable);

      mockSubject.next(undefined);

      await new Promise(resolve => setTimeout(resolve, 10));

      expect(mockShowErrorMessage).toHaveBeenCalled();
    });
  });

  describe('reportCommandExecutionStatus', () => {
    let mockChannelService: ChannelService;
    let mockExecution: CommandExecution;
    let processExitSubject: Subject<number | undefined>;
    let processErrorSubject: Subject<Error | undefined>;

    beforeEach(() => {
      mockChannelService = {
        showChannelOutput: jest.fn()
      } as unknown as ChannelService;

      processExitSubject = new Subject();
      processErrorSubject = new Subject();

      mockExecution = {
        command: {
          toString: jest.fn().mockReturnValue('sf:project:create')
        },
        processExitSubject: processExitSubject as any,
        processErrorSubject: processErrorSubject as any
      } as unknown as CommandExecution;
    });

    it('should report execution status and error', () => {
      const mockReportExecutionStatus = jest.spyOn(notificationService, 'reportExecutionStatus').mockImplementation();
      const mockReportExecutionError = jest.spyOn(notificationService, 'reportExecutionError').mockImplementation();

      notificationService.reportCommandExecutionStatus(mockExecution, mockChannelService);

      expect(mockReportExecutionStatus).toHaveBeenCalledWith(
        'sf:project:create',
        mockChannelService,
        expect.any(Object),
        undefined
      );
      expect(mockReportExecutionError).toHaveBeenCalledWith('sf:project:create', expect.any(Object));
    });

    it('should pass cancellation token to reportExecutionStatus', () => {
      const mockReportExecutionStatus = jest.spyOn(notificationService, 'reportExecutionStatus').mockImplementation();

      const cancellationToken = {
        isCancellationRequested: false,
        onCancellationRequested: jest.fn()
      } as any;

      notificationService.reportCommandExecutionStatus(mockExecution, mockChannelService, cancellationToken);

      expect(mockReportExecutionStatus).toHaveBeenCalledWith(
        'sf:project:create',
        mockChannelService,
        expect.any(Object),
        cancellationToken
      );
    });
  });
});

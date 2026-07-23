import * as vscode from 'vscode';
import { VSCodeUIService } from '../../src/adapters/vscodeUIService';

describe('VSCodeUIService', () => {
  let service: VSCodeUIService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new VSCodeUIService();
  });

  it('shows error messages via VS Code window API', () => {
    service.showError('Something failed');
    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith('Something failed');
  });

  it('shows warning messages via VS Code window API', () => {
    service.showWarning('This is a warning');
    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith('This is a warning');
  });

  it('shows info messages via VS Code window API', () => {
    service.showInfo('All done');
    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith('All done');
  });

  it('advertises rendersPreviewFailures === true (VS Code renders progress + failures in-panel)', () => {
    expect(service.rendersPreviewFailures).toBe(true);
  });

  it('withProgress runs the task and returns its result WITHOUT invoking the native spinner (in-panel host)', async () => {
    const task = jest.fn().mockResolvedValue('ok');

    // rendersPreviewFailures is true, so the stepper is the progress surface —
    // the task still runs and its result is returned, but the native
    // notification spinner is never shown.
    const result = await service.withProgress('Previewing Metadata', task);

    expect(vscode.window.withProgress).not.toHaveBeenCalled();
    expect(task).toHaveBeenCalledTimes(1);
    expect(result).toBe('ok');
  });

  it('withProgress rejections still propagate to the caller (in-panel host)', async () => {
    const taskError = new Error('Task failed');
    const task = jest.fn().mockRejectedValue(taskError);

    await expect(service.withProgress('Previewing Metadata', task)).rejects.toThrow('Task failed');
    expect(vscode.window.withProgress).not.toHaveBeenCalled();
  });

  describe('withProgress with rendersPreviewFailures OFF (web/server-host path)', () => {
    // Guards the flag-off branch even though VS Code always sets the flag: a host
    // that does NOT render in-panel must still get the native notification spinner.
    const flagOffService = (): VSCodeUIService => {
      const svc = new VSCodeUIService();
      Object.defineProperty(svc, 'rendersPreviewFailures', { value: false });
      return svc;
    };

    it('executes the task inside a non-cancellable notification progress', async () => {
      const task = jest.fn().mockResolvedValue('ok');

      const result = await flagOffService().withProgress('Previewing Metadata', task);

      expect(vscode.window.withProgress).toHaveBeenCalledTimes(1);
      expect(vscode.window.withProgress).toHaveBeenCalledWith(
        {
          location: vscode.ProgressLocation.Notification,
          title: 'Previewing Metadata',
          cancellable: false
        },
        expect.any(Function)
      );
      expect(task).toHaveBeenCalledTimes(1);
      expect(result).toBe('ok');
    });

    it('rethrows errors from task execution (spinner path)', async () => {
      const taskError = new Error('Task failed');
      const task = jest.fn().mockRejectedValue(taskError);

      await expect(flagOffService().withProgress('Previewing Metadata', task)).rejects.toThrow('Task failed');
      expect(vscode.window.withProgress).toHaveBeenCalledTimes(1);
    });
  });

  describe('reportStage', () => {
    it('forwards the stage to the attached panel.updateStage', () => {
      const updateStage = jest.fn();
      service.setPanel({ updateStage } as any);

      service.reportStage({ index: 2, total: 4, label: 'Deploying metadata to org...' });

      expect(updateStage).toHaveBeenCalledWith(2, 4, 'Deploying metadata to org...');
    });

    it('is a graceful no-op when no panel is attached', () => {
      // reportStage before setPanel (or after clearing it) must not throw.
      expect(() => service.reportStage({ index: 1, total: 2, label: 'x' })).not.toThrow();
    });

    it('stops forwarding after the panel is cleared with setPanel(undefined)', () => {
      const updateStage = jest.fn();
      service.setPanel({ updateStage } as any);
      service.setPanel(undefined);

      service.reportStage({ index: 1, total: 2, label: 'x' });

      expect(updateStage).not.toHaveBeenCalled();
    });
  });
});

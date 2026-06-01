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

  it('executes the task in a non-cancellable notification progress', async () => {
    const task = jest.fn().mockResolvedValue('ok');

    const result = await service.withProgress('Previewing Metadata', task);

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

  it('rethrows errors from task execution', async () => {
    const taskError = new Error('Task failed');
    const task = jest.fn().mockRejectedValue(taskError);

    await expect(service.withProgress('Previewing Metadata', task)).rejects.toThrow('Task failed');
  });
});

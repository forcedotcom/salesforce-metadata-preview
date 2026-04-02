import * as fs from 'fs';
import * as vscode from 'vscode';
import { WorkspaceHelper } from '../../src/utils/workspaceHelper';

jest.mock('fs', () => ({
  existsSync: jest.fn()
}));

describe('WorkspaceHelper', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (vscode.window as any).activeTextEditor = undefined;
    (vscode.workspace as any).workspaceFolders = undefined;
  });

  describe('getActiveFilePath', () => {
    it('returns URI fsPath when URI is provided', () => {
      (vscode.window as any).activeTextEditor = {
        document: { uri: { fsPath: '/workspace/active.cls' } }
      };

      const result = WorkspaceHelper.getActiveFilePath({ fsPath: '/workspace/from-uri.cls' } as any);

      expect(result).toBe('/workspace/from-uri.cls');
    });

    it('returns active editor path when URI is not provided', () => {
      (vscode.window as any).activeTextEditor = {
        document: { uri: { fsPath: '/workspace/active.cls' } }
      };

      const result = WorkspaceHelper.getActiveFilePath();

      expect(result).toBe('/workspace/active.cls');
    });

    it('returns undefined when URI and active editor are unavailable', () => {
      const result = WorkspaceHelper.getActiveFilePath();
      expect(result).toBeUndefined();
    });
  });

  describe('getWorkspaceRoot', () => {
    it('returns the first workspace folder fsPath', () => {
      (vscode.workspace as any).workspaceFolders = [
        { uri: { fsPath: '/workspace/root' } },
        { uri: { fsPath: '/workspace/other' } }
      ];

      expect(WorkspaceHelper.getWorkspaceRoot()).toBe('/workspace/root');
    });

    it('returns undefined when there are no workspace folders', () => {
      expect(WorkspaceHelper.getWorkspaceRoot()).toBeUndefined();
    });
  });

  describe('getProjectSourcePath', () => {
    it('returns undefined when workspace root is unavailable', () => {
      const result = WorkspaceHelper.getProjectSourcePath();
      expect(result).toBeUndefined();
    });

    it('returns path and exists=true when source path exists', () => {
      (vscode.workspace as any).workspaceFolders = [{ uri: { fsPath: '/workspace/root' } }];
      (fs.existsSync as jest.Mock).mockReturnValue(true);

      const result = WorkspaceHelper.getProjectSourcePath();

      expect(result).toEqual({
        path: '/workspace/root/force-app/main/default',
        exists: true
      });
      expect(fs.existsSync).toHaveBeenCalledWith('/workspace/root/force-app/main/default');
    });

    it('returns path and exists=false when source path does not exist', () => {
      (vscode.workspace as any).workspaceFolders = [{ uri: { fsPath: '/workspace/root' } }];
      (fs.existsSync as jest.Mock).mockReturnValue(false);

      const result = WorkspaceHelper.getProjectSourcePath();

      expect(result).toEqual({
        path: '/workspace/root/force-app/main/default',
        exists: false
      });
    });
  });
});

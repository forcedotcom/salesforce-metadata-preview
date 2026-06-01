import * as path from 'path';
import * as fs from 'fs';
import * as vscode from 'vscode';
import { VSCodeProjectFiles } from '../../src/adapters/vscodeProjectFiles';

jest.mock('fs', () => ({
  existsSync: jest.fn(),
  readdirSync: jest.fn()
}));

describe('VSCodeProjectFiles', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (vscode.workspace as any).workspaceFolders = [{ uri: { fsPath: '/workspace' } }];
  });

  it('getSourcePaths returns force-app/main/default under the workspace as a one-element fsPaths array', async () => {
    const files = new VSCodeProjectFiles();
    const result = await files.getSourcePaths();
    expect(result).toEqual({ fsPaths: [path.join('/workspace', 'force-app/main/default')] });
  });

  it('getSourcePaths throws when no workspace folder is open', async () => {
    (vscode.workspace as any).workspaceFolders = undefined;
    const files = new VSCodeProjectFiles();
    await expect(files.getSourcePaths()).rejects.toThrow('No workspace folder open');
  });

  it('listPermissionSets returns names without .permissionset-meta.xml suffix', async () => {
    (fs.existsSync as jest.Mock).mockReturnValue(true);
    (fs.readdirSync as jest.Mock).mockReturnValue([
      'Admin.permissionset-meta.xml',
      'Viewer.permissionset-meta.xml',
      'README.md'
    ]);
    const files = new VSCodeProjectFiles();
    const result = await files.listPermissionSets();
    expect(result).toEqual(['Admin', 'Viewer']);
  });

  it('listPermissionSets returns [] when permissionsets directory missing', async () => {
    (fs.existsSync as jest.Mock).mockReturnValue(false);
    const files = new VSCodeProjectFiles();
    const result = await files.listPermissionSets();
    expect(result).toEqual([]);
  });
});

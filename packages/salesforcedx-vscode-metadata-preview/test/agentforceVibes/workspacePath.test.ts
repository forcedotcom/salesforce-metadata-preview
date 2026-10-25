import * as vscode from 'vscode';
import * as os from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { toWorkspacePath } from '../../src/agentforceVibes/workspacePath';

jest.mock('node:os', () => ({ ...jest.requireActual('node:os'), homedir: jest.fn() }));

// resolve() so the expectations hold on Windows, where it prepends a drive letter.
const HOME = resolve('/home/dev');

describe('toWorkspacePath', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (vscode.workspace as any).workspaceFolders = [{ uri: { fsPath: '/ws' } }];
    (vscode.workspace.asRelativePath as jest.Mock).mockImplementation((p: string) => `rel(${p})`);
    (os.homedir as jest.Mock).mockReturnValue(HOME);
  });

  afterEach(() => {
    (vscode.workspace as any).workspaceFolders = undefined;
  });

  it('asks VS Code for the workspace-relative form of an absolute path, without the folder name', () => {
    expect(toWorkspacePath('/ws/force-app/A.cls')).toBe('rel(/ws/force-app/A.cls)');
    expect(vscode.workspace.asRelativePath).toHaveBeenCalledWith('/ws/force-app/A.cls', false);
  });

  it('resolves a relative path against the first workspace folder first', () => {
    expect(toWorkspacePath('force-app/A.cls')).toBe(`rel(${resolve('/ws', 'force-app/A.cls')})`);
  });

  it('passes a relative path through unchanged when no folder is open', () => {
    (vscode.workspace as any).workspaceFolders = undefined;
    expect(toWorkspacePath('force-app/A.cls')).toBe('rel(force-app/A.cls)');
  });

  describe('a file outside every workspace folder', () => {
    beforeEach(() => {
      // VS Code hands back the path unchanged when no workspace folder contains it.
      (vscode.workspace.asRelativePath as jest.Mock).mockImplementation((p: string) => p);
    });

    it('shows the home directory as ~, so the OS user name is not sent to the agent', () => {
      const shown = toWorkspacePath(join(HOME, 'projects', 'A.cls'));
      expect(shown).toBe(join('~', 'projects', 'A.cls'));
      expect(shown).not.toContain('dev');
    });

    it('shows the home directory itself as ~', () => {
      expect(toWorkspacePath(HOME)).toBe('~');
    });

    it('keeps a path outside the home directory as given', () => {
      const elsewhere = join(dirname(HOME), 'shared', 'A.cls');
      expect(toWorkspacePath(elsewhere)).toBe(elsewhere);
    });

    it('does not mistake a sibling whose name starts with the home directory name for a path inside it', () => {
      const sibling = `${HOME}-other${join('/', 'A.cls')}`;
      expect(toWorkspacePath(sibling)).toBe(sibling);
    });
  });

  it('leaves a workspace-relative result alone, even for a file under the home directory', () => {
    (vscode.workspace as any).workspaceFolders = [{ uri: { fsPath: join(HOME, 'proj') } }];
    (vscode.workspace.asRelativePath as jest.Mock).mockReturnValue(join('force-app', 'A.cls'));
    expect(toWorkspacePath(join(HOME, 'proj', 'force-app', 'A.cls'))).toBe(join('force-app', 'A.cls'));
  });
});

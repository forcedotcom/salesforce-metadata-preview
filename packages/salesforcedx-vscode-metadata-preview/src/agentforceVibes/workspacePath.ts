import * as vscode from 'vscode';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

/**
 * An absolute path with the user's home directory shown as `~`, so the OS user name
 * (`/Users/<name>/...`, `C:\Users\<name>\...`) never reaches the agent. Paths outside
 * the home directory are returned as given. `relative` ignores drive-letter case on
 * Windows, where VS Code lowercases the drive and `homedir()` does not.
 */
const hideHomeDirectory = (absolutePath: string): string => {
  const fromHome = relative(homedir(), absolutePath);
  const insideHome =
    fromHome === '' || (fromHome !== '..' && !fromHome.startsWith(`..${sep}`) && !isAbsolute(fromHome));
  return insideHome ? join('~', fromHome) : absolutePath;
};

/**
 * The form of a source path shown to the agent: relative to the workspace root
 * when the file is inside it, else as given. A relative input (a deploy built
 * from relative source paths) is resolved against the first workspace folder
 * first, so both shapes end up in the same workspace-relative form. A file outside
 * every workspace folder stays absolute, with the home directory shown as `~`.
 */
export const toWorkspacePath = (filePath: string): string => {
  const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  const absolute = root && !isAbsolute(filePath) ? resolve(root, filePath) : filePath;
  const shown = vscode.workspace.asRelativePath(absolute, false);
  return isAbsolute(shown) ? hideHomeDirectory(shown) : shown;
};

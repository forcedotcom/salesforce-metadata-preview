import { PluginMetadata } from './pluginMetadata';
import { PluginOrgContext } from './orgContext';
import { IProjectFiles } from './projectFiles';

/**
 * File-read capability a plugin may use to inspect deployed source before an org
 * query. Deliberately narrowed to just `readFile` (via `Pick`) so plugins can't
 * reach `getSourcePaths` / `listPermissionSets` — a plugin's only project-file
 * concern is reading a file it was handed, not enumerating the project.
 */
export type PluginProjectFiles = Pick<IProjectFiles, 'readFile'>;

/**
 * Interface for metadata preview plugins
 */
export interface PreviewPlugin {
  readonly metadata: PluginMetadata;

  /**
   * Get the metadata UI URL for previewing in the browser
   * @param orgContext - Restricted org context for querying only
   * @param filePath - Path to the metadata file
   * @param projectFiles - Optional host file-read capability (only `readFile`),
   *   for plugins that must inspect the deployed source (e.g. UIBundle detection).
   *   Absent when the host doesn't service file reads; plugins must degrade.
   * @returns Relative URL for the metadata preview
   */
  getMetadataUIURL(orgContext: PluginOrgContext, filePath: string, projectFiles?: PluginProjectFiles): Promise<string>;
}

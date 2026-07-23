/**
 * Plugin for previewing the preview org's home page.
 *
 * Unlike the file-backed plugins, this one is NOT selected by matching a file
 * against `filePatterns` — its `filePatterns` is intentionally empty so it
 * NEVER matches a real file via `findPluginForFile`. It is selected explicitly
 * by the engine on a no-`filePath` invocation (see `PreviewEngine.preview`).
 * `getMetadataUIURL` ignores its arguments and returns the static Lightning
 * home path; the org home page needs no metadata lookup, so it runs no SOQL.
 */
import { PluginMetadata, PreviewPlugin, PluginOrgContext } from '../sdk';

export class PreviewHomeMetadata implements PreviewPlugin {
  readonly metadata: PluginMetadata = {
    id: 'salesforce.home',
    name: 'Preview Org Home',
    version: '1.0.0',
    description: 'Preview the org home page',
    author: 'Salesforce',
    // Empty by design: this plugin must never match a real file — it is
    // selected explicitly by the engine's no-filePath branch.
    filePatterns: [],
    assignPermsets: false
  };

  // `orgContext` / `filePath` are ignored: the home page is a static Lightning
  // path with no metadata to look up. The engine wraps this relative path in a
  // frontdoor URL, exactly as it does for every other plugin.
  async getMetadataUIURL(_orgContext: PluginOrgContext, _filePath: string): Promise<string> {
    return '/lightning/page/home';
  }
}

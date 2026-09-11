/**
 * Constants used throughout the extension
 */

/** Default Salesforce project source path */
export const DEFAULT_PROJECT_SOURCE = 'force-app/main/default';

/**
 * Configuration section (the `contributes.configuration` namespace) under which
 * this extension's VS Code settings live. Kept here so the section string is not
 * duplicated across the runtime read and its tests.
 */
export const CONFIG_SECTION = 'salesforce.metadataPreview';

/**
 * Setting key (within {@link CONFIG_SECTION}) gating the "Fix with Vibes" button
 * on a fixable deploy failure. Defaults to `false` while the Agentforce Vibes
 * hand-off is being stabilized; flip it on (in Settings) to restore the button.
 */
export const FIX_WITH_VIBES_SETTING = 'enableFixWithVibes';

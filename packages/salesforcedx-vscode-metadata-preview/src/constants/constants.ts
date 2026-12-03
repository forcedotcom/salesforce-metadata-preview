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
 * on a fixable deploy failure. The feature is dark-launched: this setting is
 * intentionally NOT declared in `contributes.configuration`, so it never appears
 * in the Settings UI. The code still reads it with a `false` default, so it stays
 * off unless an internal user opts in by hand-editing settings.json. To surface
 * it to users, re-declare it in the manifest (boolean, default false).
 */
export const FIX_WITH_VIBES_SETTING = 'enableFixWithVibes';

/**
 * Setting key (within {@link CONFIG_SECTION}) that turns sample-data seeding on or off
 * (boolean, default true). Passed to the engine as `seedData: { enabled }`. Flat on purpose:
 * `seedData` is a string setting on other branches, and a nested key would clash with it.
 */
export const SEED_DATA_SETTING = 'seedDataEnabled';

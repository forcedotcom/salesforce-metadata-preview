/**
 * Public SDK barrel — re-exports the host-facing types and the plugin-author
 * surface. Plugin code (under `../plugins/`) imports from this barrel rather
 * than from the individual files so the SDK shape can evolve in one place.
 *
 * This barrel is consumed by:
 *   - `metadata-preview-core/src/plugins/*.ts` (built-in plugin implementations)
 *   - the package's own `src/index.ts` public-API re-exports
 */
export * from './pluginMetadata';
export * from './previewPlugin';
export * from './orgContext';
export * from './soql';
export * from './salesforceError';
export * from './previewOrgErrors';
export * from './logger';
export * from './uiService';
export * from './previewStorage';
export * from './projectFiles';
export * from './previewContext';
export * from './previewHook';

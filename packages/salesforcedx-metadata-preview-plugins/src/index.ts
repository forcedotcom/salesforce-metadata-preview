import { PreviewPlugin } from '@salesforce/salesforcedx-preview-core';
import { CustomAppMetadata } from './metadata/customApp';

// Export all metadata plugins
export { CustomAppMetadata } from './metadata/customApp';

/**
 * Get all available preview plugins
 * @returns Array of PreviewPlugin instances
 */
export function getAllPlugins(): PreviewPlugin[] {
  return [
    new CustomAppMetadata()
  ];
}

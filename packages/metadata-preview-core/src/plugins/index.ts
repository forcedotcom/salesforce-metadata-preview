import { PreviewPlugin } from '../sdk';
import { CustomAppMetadata } from './customApp';
import { FlowMetadata } from './flow';
import { FlexiPageMetadata } from './flexiPage';
import { CustomObjectMetadata } from './customObject';
import { ApexClassMetadata } from './apexClass';
import { AgentMetadata } from './agent';
import { PermissionSetMetadata } from './permissionSet';
import { ExperienceSiteMetadata } from './experienceSite';
import { PreviewHomeMetadata } from './previewHome';

// Export all metadata plugins. Only the `BotMetadata` alias is exposed;
// `AgentMetadata` itself is intentionally not re-exported so existing
// `import { BotMetadata }` consumers stay compatible.
export { CustomAppMetadata } from './customApp';
export { FlowMetadata } from './flow';
export { FlexiPageMetadata } from './flexiPage';
export { CustomObjectMetadata } from './customObject';
export { ApexClassMetadata } from './apexClass';
export { AgentMetadata as BotMetadata } from './agent';
export { PermissionSetMetadata } from './permissionSet';
export { ExperienceSiteMetadata } from './experienceSite';
export { PreviewHomeMetadata } from './previewHome';

/**
 * Get all available preview plugins
 * @returns Array of PreviewPlugin instances
 */
export function getAllPlugins(): PreviewPlugin[] {
  return [
    new CustomAppMetadata(),
    new FlowMetadata(),
    new FlexiPageMetadata(),
    new CustomObjectMetadata(),
    new ApexClassMetadata(),
    new AgentMetadata(),
    new PermissionSetMetadata(),
    new ExperienceSiteMetadata(),
    // The home plugin has empty `filePatterns` (never matches a file); the
    // engine selects it explicitly on a no-filePath invocation.
    new PreviewHomeMetadata()
  ];
}

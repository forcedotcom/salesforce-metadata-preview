import { PreviewPlugin, ILogger } from '../sdk';
import { CustomAppMetadata } from './metadata/customApp';
import { FlowMetadata } from './metadata/flow';
import { FlexiPageMetadata } from './metadata/flexiPage';
import { CustomObjectMetadata } from './metadata/customObject';
import { ApexClassMetadata } from './metadata/apexClass';
import { AgentMetadata } from './metadata/agent';
import { PermissionSetMetadata } from './metadata/permissionSet';

// Export all metadata plugins
export { CustomAppMetadata } from './metadata/customApp';
export { FlowMetadata } from './metadata/flow';
export { FlexiPageMetadata } from './metadata/flexiPage';
export { CustomObjectMetadata } from './metadata/customObject';
export { ApexClassMetadata } from './metadata/apexClass';
export { AgentMetadata as BotMetadata } from './metadata/agent';
export { PermissionSetMetadata } from './metadata/permissionSet';

/**
 * Get all available preview plugins
 * @param logger Logger instance to pass to plugins
 * @returns Array of PreviewPlugin instances
 */
export function getAllPlugins(logger: ILogger): PreviewPlugin[] {
  return [
    new CustomAppMetadata(logger),
    new FlowMetadata(logger),
    new FlexiPageMetadata(logger),
    new CustomObjectMetadata(logger),
    new ApexClassMetadata(logger),
    new AgentMetadata(logger),
    new PermissionSetMetadata(logger)
  ];
}

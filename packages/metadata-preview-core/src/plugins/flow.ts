import { PluginMetadata, PreviewPlugin, PluginOrgContext, SObjectRecord } from '../sdk';
import * as path from 'path';

interface FlowRecord extends SObjectRecord {
  DurableId: string;
}

export class FlowMetadata implements PreviewPlugin {
  readonly metadata: PluginMetadata = {
    id: 'salesforce.flow',
    name: 'Flow',
    version: '1.0.0',
    description: 'Preview Flow in Flow Builder',
    author: 'Salesforce',
    filePatterns: ['**/*.flow-meta.xml'],
    assignPermsets: false
  };

  async getMetadataUIURL(orgContext: PluginOrgContext, filePath: string): Promise<string> {
    orgContext.logger.info('Generating Flow Builder URL', { filePath });

    const flowApiName = path.basename(filePath, '.flow-meta.xml');
    if (!flowApiName) {
      orgContext.logger.error('Failed to extract flow name from file path', { filePath });
      throw new Error('Unable to determine flow name from file path');
    }

    const flowId = await this.getFlowDurableId(orgContext, flowApiName);
    if (!flowId) {
      orgContext.logger.error('Flow not found in org', { flowApiName });
      throw new Error(`Flow '${flowApiName}' not found in org`);
    }

    const previewUrl = `/builder_platform_interaction/flowBuilder.app?flowId=${flowId}`;
    orgContext.logger.info('Generated Flow Builder URL', { flowApiName, previewUrl });
    return previewUrl;
  }

  private async getFlowDurableId(orgContext: PluginOrgContext, flowApiName: string): Promise<string | undefined> {
    try {
      const escapedName = flowApiName.replace(/'/g, "\\'");
      const query = `SELECT DurableId FROM FlowVersionView WHERE FlowDefinitionView.ApiName = '${escapedName}' ORDER BY VersionNumber DESC LIMIT 1`;

      const result = await orgContext.querySingleRecord<FlowRecord>(query, { tooling: false });
      return result?.DurableId;
    } catch (error) {
      orgContext.logger.error('Failed to query flow', { flowApiName, error });
      return undefined;
    }
  }
}

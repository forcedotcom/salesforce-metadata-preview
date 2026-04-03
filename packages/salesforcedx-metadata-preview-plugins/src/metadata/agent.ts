import { PluginMetadata, PreviewPlugin, Logger, PluginOrgContext, Record } from '@salesforce/salesforcedx-preview-core';
import * as path from 'path';

interface BotRecord extends Record {
  Id: string;
}

export class AgentMetadata implements PreviewPlugin {
  private readonly logger: Logger;

  constructor() {
    this.logger = new Logger('AgentMetadata');
  }

  readonly metadata: PluginMetadata = {
    id: 'salesforce.agent',
    name: 'Agent',
    version: '1.0.0',
    description: 'Preview Agent in Agentforce Builder',
    author: 'Salesforce',
    filePatterns: ['**/*.bot-meta.xml'],
    supportsPreviewInIDE: false,
    assignPermsets: false
  };

  async getMetadataUIURL(orgContext: PluginOrgContext, filePath: string): Promise<string> {
    this.logger.info('Generating Agentforce Builder URL', { filePath });

    const botName = path.basename(filePath, '.bot-meta.xml');
    if (!botName) {
      this.logger.error('Failed to extract bot name from file path', { filePath });
      throw new Error('Unable to determine bot name from file path');
    }

    const botId = await this.getBotId(orgContext, botName);
    if (!botId) {
      this.logger.error('Bot not found in org', { botName });
      throw new Error(`Bot '${botName}' not found in org`);
    }

    const previewUrl = `/AiCopilot/copilotStudio.app#/copilot/builder?copilotId=${botId}`;
    this.logger.info('Generated Agentforce Builder URL', { botName, previewUrl });
    return previewUrl;
  }

  private async getBotId(orgContext: PluginOrgContext, botName: string): Promise<string | undefined> {
    try {
      const escapedName = botName.replace(/'/g, "\\'");
      const query = `SELECT Id FROM BotDefinition WHERE DeveloperName='${escapedName}'`;

      const result = await orgContext.querySingleRecord<BotRecord>(query, { tooling: false });
      return result?.Id;
    } catch (error) {
      this.logger.error('Failed to query bot', { botName, error });
      return undefined;
    }
  }
}

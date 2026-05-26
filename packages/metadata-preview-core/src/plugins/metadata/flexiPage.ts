import { PluginMetadata, PreviewPlugin, ILogger, PluginOrgContext, Record } from '../../sdk';
import { basename } from '../utils/pathUtils';

interface FlexiPageRecord extends Record {
  Id: string;
}

export class FlexiPageMetadata implements PreviewPlugin {
  private readonly logger: ILogger;

  constructor(logger: ILogger) {
    this.logger = logger;
  }

  readonly metadata: PluginMetadata = {
    id: 'salesforce.flexipage',
    name: 'Lightning Page',
    version: '1.0.0',
    description: 'Preview Lightning Page in Lightning App Builder',
    author: 'Salesforce',
    filePatterns: ['**/*.flexipage-meta.xml'],
    assignPermsets: false
  };

  async getMetadataUIURL(orgContext: PluginOrgContext, filePath: string): Promise<string> {
    this.logger.info('Generating Lightning App Builder URL', { filePath });

    const flexiPageName = basename(filePath, '.flexipage-meta.xml');
    if (!flexiPageName) {
      this.logger.error('Failed to extract page name from file path', undefined, { filePath });
      throw new Error('Unable to determine page name from file path');
    }

    const pageId = await this.getFlexiPageId(orgContext, flexiPageName);
    if (!pageId) {
      this.logger.error('Lightning Page not found in org', undefined, { flexiPageName });
      throw new Error(`Lightning Page '${flexiPageName}' not found in org`);
    }

    const previewUrl = `/visualEditor/appBuilder.app?pageId=${pageId}`;
    this.logger.info('Generated Lightning App Builder URL', { flexiPageName, previewUrl });
    return previewUrl;
  }

  private async getFlexiPageId(orgContext: PluginOrgContext, flexiPageName: string): Promise<string | undefined> {
    try {
      const escapedName = flexiPageName.replace(/'/g, "\\'");
      const query = `SELECT Id FROM FlexiPage WHERE DeveloperName='${escapedName}'`;

      const result = await orgContext.querySingleRecord<FlexiPageRecord>(query, { tooling: true });
      return result?.Id;
    } catch (error) {
      this.logger.error('Failed to query flexipage', error as Error, { flexiPageName });
      return undefined;
    }
  }
}

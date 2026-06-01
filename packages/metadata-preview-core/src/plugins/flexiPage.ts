import { PluginMetadata, PreviewPlugin, PluginOrgContext, SObjectRecord } from '../sdk';
import * as path from 'path';

interface FlexiPageRecord extends SObjectRecord {
  Id: string;
}

export class FlexiPageMetadata implements PreviewPlugin {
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
    orgContext.logger.info('Generating Lightning App Builder URL', { filePath });

    const flexiPageName = path.basename(filePath, '.flexipage-meta.xml');
    if (!flexiPageName) {
      orgContext.logger.error('Failed to extract page name from file path', { filePath });
      throw new Error('Unable to determine page name from file path');
    }

    const pageId = await this.getFlexiPageId(orgContext, flexiPageName);
    if (!pageId) {
      orgContext.logger.error('Lightning Page not found in org', { flexiPageName });
      throw new Error(`Lightning Page '${flexiPageName}' not found in org`);
    }

    const previewUrl = `/visualEditor/appBuilder.app?pageId=${pageId}`;
    orgContext.logger.info('Generated Lightning App Builder URL', { flexiPageName, previewUrl });
    return previewUrl;
  }

  private async getFlexiPageId(orgContext: PluginOrgContext, flexiPageName: string): Promise<string | undefined> {
    try {
      const escapedName = flexiPageName.replace(/'/g, "\\'");
      const query = `SELECT Id FROM FlexiPage WHERE DeveloperName='${escapedName}'`;

      const result = await orgContext.querySingleRecord<FlexiPageRecord>(query, { tooling: true });
      return result?.Id;
    } catch (error) {
      orgContext.logger.error('Failed to query flexipage', { flexiPageName, error });
      return undefined;
    }
  }
}

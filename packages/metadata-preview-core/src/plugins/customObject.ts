import { PluginMetadata, PreviewPlugin, PluginOrgContext, SObjectRecord } from '../sdk';
import * as path from 'path';

interface CustomObjectRecord extends SObjectRecord {
  Id: string;
}

export class CustomObjectMetadata implements PreviewPlugin {
  readonly metadata: PluginMetadata = {
    id: 'salesforce.customobject',
    name: 'Custom Object',
    version: '1.0.0',
    description: 'Preview Custom Object in Object Manager',
    author: 'Salesforce',
    filePatterns: ['**/*.object-meta.xml'],
    assignPermsets: false
  };

  async getMetadataUIURL(orgContext: PluginOrgContext, filePath: string): Promise<string> {
    orgContext.logger.info('Generating Object Manager URL', { filePath });

    // Remove __c suffix and .object-meta.xml extension
    const fileName = path.basename(filePath, '.object-meta.xml');
    const objectName = fileName.replace(/__c$/g, '');

    if (!objectName) {
      orgContext.logger.error('Failed to extract object name from file path', { filePath });
      throw new Error('Unable to determine object name from file path');
    }

    const objectId = await this.getCustomObjectId(orgContext, objectName);
    if (!objectId) {
      orgContext.logger.error('Custom Object not found in org', { objectName });
      throw new Error(`Custom Object '${objectName}' not found in org`);
    }

    const previewUrl = `/lightning/setup/ObjectManager/${objectId}/Details/view`;
    orgContext.logger.info('Generated Object Manager URL', { objectName, previewUrl });
    return previewUrl;
  }

  private async getCustomObjectId(orgContext: PluginOrgContext, objectName: string): Promise<string | undefined> {
    try {
      const escapedName = objectName.replace(/'/g, "\\'");
      const query = `SELECT Id FROM CustomObject WHERE DeveloperName = '${escapedName}'`;

      const result = await orgContext.querySingleRecord<CustomObjectRecord>(query, { tooling: true });
      return result?.Id;
    } catch (error) {
      orgContext.logger.error('Failed to query custom object', { objectName, error });
      return undefined;
    }
  }
}

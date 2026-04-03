import { PluginMetadata, PreviewPlugin, Logger, PluginOrgContext, Record } from '@salesforce/salesforcedx-preview-core';
import * as path from 'path';

interface PermissionSetRecord extends Record {
  Id: string;
}

export class PermissionSetMetadata implements PreviewPlugin {
  private readonly logger: Logger;

  constructor() {
    this.logger = new Logger('PermissionSetMetadata');
  }

  readonly metadata: PluginMetadata = {
    id: 'salesforce.permissionset',
    name: 'Permission Set',
    version: '1.0.0',
    description: 'Preview Permission Set in Setup',
    author: 'Salesforce',
    filePatterns: ['**/*.permissionset-meta.xml'],
    supportsPreviewInIDE: false,
    assignPermsets: false
  };

  async getMetadataUIURL(orgContext: PluginOrgContext, filePath: string): Promise<string> {
    this.logger.info('Generating Permission Set Setup URL', { filePath });

    const permSetName = path.basename(filePath, '.permissionset-meta.xml');
    if (!permSetName) {
      this.logger.error('Failed to extract permission set name from file path', { filePath });
      throw new Error('Unable to determine permission set name from file path');
    }

    const permSetId = await this.getPermissionSetId(orgContext, permSetName);
    if (!permSetId) {
      this.logger.error('Permission Set not found in org', { permSetName });
      throw new Error(`Permission Set '${permSetName}' not found in org`);
    }

    const previewUrl = `/lightning/setup/PermSets/page?address=%2F${permSetId}`;
    this.logger.info('Generated Permission Set Setup URL', { permSetName, previewUrl });
    return previewUrl;
  }

  private async getPermissionSetId(orgContext: PluginOrgContext, permSetName: string): Promise<string | undefined> {
    try {
      const escapedName = permSetName.replace(/'/g, "\\'");
      const query = `SELECT Id FROM PermissionSet WHERE Name = '${escapedName}'`;

      const result = await orgContext.querySingleRecord<PermissionSetRecord>(query, { tooling: false });
      return result?.Id;
    } catch (error) {
      this.logger.error('Failed to query permission set', { permSetName, error });
      return undefined;
    }
  }
}

import { PluginMetadata, PreviewPlugin, Logger, PluginOrgContext, Record } from '@salesforce/salesforcedx-preview-core';
import * as path from 'path';

interface ApexClassRecord extends Record {
  Id: string;
}

export class ApexClassMetadata implements PreviewPlugin {
  private readonly logger: Logger;

  constructor() {
    this.logger = new Logger('ApexClassMetadata');
  }

  readonly metadata: PluginMetadata = {
    id: 'salesforce.apexclass',
    name: 'Apex Class',
    version: '1.0.0',
    description: 'Preview Apex Class in Setup',
    author: 'Salesforce',
    filePatterns: ['**/*.cls'],
    supportsPreviewInIDE: false,
    assignPermsets: false
  };

  async getMetadataUIURL(orgContext: PluginOrgContext, filePath: string): Promise<string> {
    this.logger.info('Generating Apex Class Setup URL', { filePath });

    const className = path.basename(filePath, '.cls');
    if (!className) {
      this.logger.error('Failed to extract class name from file path', { filePath });
      throw new Error('Unable to determine class name from file path');
    }

    const classId = await this.getApexClassId(orgContext, className);
    if (!classId) {
      this.logger.error('Apex Class not found in org', { className });
      throw new Error(`Apex Class '${className}' not found in org`);
    }

    const previewUrl = `/lightning/setup/ApexClasses/page?address=%2F${classId}`;
    this.logger.info('Generated Apex Class Setup URL', { className, previewUrl });
    return previewUrl;
  }

  private async getApexClassId(orgContext: PluginOrgContext, className: string): Promise<string | undefined> {
    try {
      const escapedName = className.replace(/'/g, "\\'");
      const query = `SELECT Id FROM ApexClass WHERE Name = '${escapedName}'`;

      const result = await orgContext.querySingleRecord<ApexClassRecord>(query, { tooling: true });
      return result?.Id;
    } catch (error) {
      this.logger.error('Failed to query apex class', { className, error });
      return undefined;
    }
  }
}

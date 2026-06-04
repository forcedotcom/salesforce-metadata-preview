import { PluginMetadata, PreviewPlugin, PluginOrgContext, SObjectRecord } from '../sdk';
import * as path from 'path';

interface ApexClassRecord extends SObjectRecord {
  Id: string;
}

export class ApexClassMetadata implements PreviewPlugin {
  readonly metadata: PluginMetadata = {
    id: 'salesforce.apexclass',
    name: 'Apex Class',
    version: '1.0.0',
    description: 'Preview Apex Class in Setup',
    author: 'Salesforce',
    filePatterns: ['**/*.cls'],
    assignPermsets: false
  };

  async getMetadataUIURL(orgContext: PluginOrgContext, filePath: string): Promise<string> {
    orgContext.logger.info('Generating Apex Class Setup URL', { filePath });

    const className = path.basename(filePath, '.cls');
    if (!className) {
      orgContext.logger.error('Failed to extract class name from file path', { filePath });
      throw new Error('Unable to determine class name from file path');
    }

    const classId = await this.getApexClassId(orgContext, className);
    if (!classId) {
      orgContext.logger.error('Apex Class not found in org', { className });
      throw new Error(`Apex Class '${className}' not found in org`);
    }

    const previewUrl = `/lightning/setup/ApexClasses/page?address=%2F${classId}`;
    orgContext.logger.info('Generated Apex Class Setup URL', { className, previewUrl });
    return previewUrl;
  }

  private async getApexClassId(orgContext: PluginOrgContext, className: string): Promise<string | undefined> {
    const escapedName = className.replace(/'/g, "\\'");
    const query = `SELECT Id FROM ApexClass WHERE Name = '${escapedName}'`;

    // `querySingleRecord` returns undefined only for a genuine no-rows result;
    // real query failures (auth, permission, network) propagate so they aren't
    // misreported as "not found".
    const result = await orgContext.querySingleRecord<ApexClassRecord>(query, { tooling: true });
    return result?.Id;
  }
}

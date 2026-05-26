import { PluginMetadata, PreviewPlugin, ILogger, PluginOrgContext, Record } from '../../sdk';
import { basename } from '../utils/pathUtils';

interface ApexClassRecord extends Record {
  Id: string;
}

export class ApexClassMetadata implements PreviewPlugin {
  private readonly logger: ILogger;

  constructor(logger: ILogger) {
    this.logger = logger;
  }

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
    this.logger.info('Generating Apex Class Setup URL', { filePath });

    const className = basename(filePath, '.cls');
    if (!className) {
      this.logger.error('Failed to extract class name from file path', undefined, { filePath });
      throw new Error('Unable to determine class name from file path');
    }

    const classId = await this.getApexClassId(orgContext, className);
    if (!classId) {
      this.logger.error('Apex Class not found in org', undefined, { className });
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
      this.logger.error('Failed to query apex class', error as Error, { className });
      return undefined;
    }
  }
}

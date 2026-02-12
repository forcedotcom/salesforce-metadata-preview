import * as path from 'path';
import * as fs from 'fs';
import { Logger } from '@salesforce/salesforcedx-preview-core';

const logger = new Logger('PermissionSetScanner');

/**
 * Scans the project source path for permission sets
 * @param projectSourcePath - Path to the project source (e.g., force-app/main/default)
 * @returns Array of permission set names (without .permissionset-meta.xml extension)
 */
export function scanPermissionSets(projectSourcePath: string): string[] {
  const permsetPath = path.join(projectSourcePath, 'permissionsets');

  if (!fs.existsSync(permsetPath)) {
    logger.debug('Permission sets directory does not exist', { permsetPath });
    return [];
  }

  const permsetFiles = fs
    .readdirSync(permsetPath)
    .filter(file => file.endsWith('.permissionset-meta.xml'))
    .map(file => file.replace('.permissionset-meta.xml', ''));

  logger.info('Found permission sets', { count: permsetFiles.length, permsets: permsetFiles });
  return permsetFiles;
}

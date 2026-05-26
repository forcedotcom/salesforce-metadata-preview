import { ILogger, IFileSystem } from '../../../../sdk';
import { join } from '../../../utils/pathUtils';

/**
 * Scans the project source path for permission sets
 * @param projectSourcePath - Path to the project source (e.g., force-app/main/default)
 * @param fileSystem - File system abstraction
 * @param logger - Logger instance
 * @returns Array of permission set names (without .permissionset-meta.xml extension)
 *
 * Note: Currently only scans the top-level permissionsets directory.
 * Nested subdirectories are not scanned as they are not standard for SFDX projects.
 */
export async function scanPermissionSets(
  projectSourcePath: string,
  fileSystem: IFileSystem,
  logger: ILogger
): Promise<string[]> {
  const permsetPath = join(projectSourcePath, 'permissionsets');

  const exists = await fileSystem.exists(permsetPath);
  if (!exists) {
    logger.debug('Permission sets directory does not exist', { permsetPath });
    return [];
  }

  const files = await fileSystem.readDirectory(permsetPath);
  const permsetFiles = files
    .filter((file: string) => file.endsWith('.permissionset-meta.xml'))
    .map((file: string) => file.replace('.permissionset-meta.xml', ''));

  logger.info('Found permission sets', { count: permsetFiles.length, permsets: permsetFiles });
  return permsetFiles;
}

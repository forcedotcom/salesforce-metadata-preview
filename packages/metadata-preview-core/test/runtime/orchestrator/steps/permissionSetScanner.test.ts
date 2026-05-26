import { scanPermissionSets } from '../../../../src/runtime/orchestrator/steps/assignPermissions/permissionSetScanner';
import { disposeTestLogger, initializeTestLogger } from '../../helpers/loggerTestUtils';
import { ILogger, IFileSystem } from '../../../../src/sdk';

const mockLogger: ILogger = {
  debug: jest.fn(),
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn()
};

const mockFileSystem: IFileSystem = {
  exists: jest.fn(),
  existsSync: jest.fn(),
  isDirectorySync: jest.fn(),
  readDirectory: jest.fn(),
  readDirectorySync: jest.fn(),
  readFile: jest.fn(),
  readFileSync: jest.fn()
};

describe('scanPermissionSets', () => {
  beforeEach(() => {
    initializeTestLogger();
    jest.clearAllMocks();
  });
  afterEach(() => {
    jest.restoreAllMocks();
    disposeTestLogger();
  });

  it('returns empty when permissionsets directory does not exist', async () => {
    (mockFileSystem.exists as jest.Mock).mockResolvedValue(false);
    const result = await scanPermissionSets('/tmp/project', mockFileSystem, mockLogger);
    expect(result).toEqual([]);
  });

  it('returns permission set names without extension', async () => {
    (mockFileSystem.exists as jest.Mock).mockResolvedValue(true);
    (mockFileSystem.readDirectory as jest.Mock).mockResolvedValue([
      'Admin.permissionset-meta.xml',
      'Viewer.permissionset-meta.xml',
      'README.md'
    ]);

    const result = await scanPermissionSets('/tmp/project', mockFileSystem, mockLogger);
    expect(result).toEqual(['Admin', 'Viewer']);
  });
});

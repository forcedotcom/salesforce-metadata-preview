import * as fs from 'fs';
import { scanPermissionSets } from '../../../src/orchestrator/steps/assignPermissions/permissionSetScanner';
import { disposeTestLogger, initializeTestLogger } from '../../helpers/loggerTestUtils';

jest.mock('fs', () => ({
  existsSync: jest.fn(),
  readdirSync: jest.fn()
}));

describe('scanPermissionSets', () => {
  beforeEach(() => initializeTestLogger());
  afterEach(() => {
    jest.restoreAllMocks();
    disposeTestLogger();
  });

  it('returns empty when permissionsets directory does not exist', () => {
    (fs.existsSync as jest.Mock).mockReturnValue(false);
    expect(scanPermissionSets('/tmp/project')).toEqual([]);
  });

  it('returns permission set names without extension', () => {
    (fs.existsSync as jest.Mock).mockReturnValue(true);
    (fs.readdirSync as jest.Mock).mockReturnValue([
      'Admin.permissionset-meta.xml',
      'Viewer.permissionset-meta.xml',
      'README.md'
    ]);

    expect(scanPermissionSets('/tmp/project')).toEqual(['Admin', 'Viewer']);
  });
});

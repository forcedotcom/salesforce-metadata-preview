import { Org } from '@salesforce/core';
import { ComponentSet } from '@salesforce/source-deploy-retrieve';
import { deployMetadata } from '../../../../src/runtime/orchestrator/steps/deployMetadata/deployMetadata';
import { ILogger, IFileSystem } from '../../../../src/sdk';
import { disposeTestLogger, initializeTestLogger } from '../../helpers/loggerTestUtils';

jest.mock('@salesforce/source-deploy-retrieve', () => ({
  ComponentSet: {
    fromSource: jest.fn()
  },
  TreeContainer: class TreeContainer {
    constructor(_cwd?: string) {}
  }
}));

jest.mock('../../../../src/runtime/utils/fileSystemTreeContainer', () => ({
  FileSystemTreeContainer: class FileSystemTreeContainer {
    constructor(_fileSystem: any, _cwd?: string) {}
  }
}));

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

const mockOrg = {
  getUsername: jest.fn(() => 'preview@example.com'),
  getConnection: jest.fn(() => ({
    version: '59.0',
    getApiVersion: jest.fn(() => '59.0')
  }))
} as unknown as Org;

describe('deployMetadata service', () => {
  beforeEach(() => {
    initializeTestLogger();
    jest.useFakeTimers();
    jest.clearAllMocks();
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    disposeTestLogger();
  });

  it('deploys and returns poll result without timeout', async () => {
    const pollStatus = jest.fn(async () => ({ response: { success: true } }));
    let updateHandler: ((response: any) => void) | undefined;
    const onUpdate = jest.fn((handler: (response: any) => void) => {
      updateHandler = handler;
    });
    const onFinish = jest.fn();

    (ComponentSet.fromSource as jest.Mock).mockReturnValue({
      deploy: jest.fn(async () => ({
        onUpdate,
        onFinish,
        pollStatus
      }))
    } as any);

    const result = await deployMetadata(mockOrg, '/tmp/src', mockFileSystem, mockLogger);
    expect(result.response.success).toBe(true);
    expect(pollStatus).toHaveBeenCalled();
    expect(onUpdate).toHaveBeenCalled();
    expect(onFinish).toHaveBeenCalled();
    updateHandler?.({
      status: 'InProgress',
      numberComponentsDeployed: 1,
      numberComponentsTotal: 3
    });
  });

  it('returns deploy result when response is unsuccessful', async () => {
    (ComponentSet.fromSource as jest.Mock).mockReturnValue({
      deploy: jest.fn(async () => ({
        onUpdate: jest.fn(),
        onFinish: jest.fn(),
        pollStatus: jest.fn(async () => ({
          response: {
            success: false,
            details: {
              componentFailures: [{ fullName: 'ApexClass1' }]
            }
          }
        }))
      }))
    } as any);

    const result = await deployMetadata(mockOrg, '/tmp/src', mockFileSystem, mockLogger);
    expect(result.response.success).toBe(false);
  });

  it('rejects when timeout is exceeded', async () => {
    const pollStatus = jest.fn(
      () =>
        new Promise(resolve => {
          setTimeout(() => resolve({ response: { success: true } }), 5000);
        })
    );

    (ComponentSet.fromSource as jest.Mock).mockReturnValue({
      deploy: jest.fn(async () => ({
        onUpdate: jest.fn(),
        onFinish: jest.fn(),
        pollStatus
      }))
    } as any);

    const pending = deployMetadata(mockOrg, '/tmp/src', mockFileSystem, mockLogger, 1000).catch(
      error => error as Error
    );
    await jest.advanceTimersByTimeAsync(1001);
    const error = (await pending) as Error;
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toBe('Deployment timed out after 1000ms');
  });
});

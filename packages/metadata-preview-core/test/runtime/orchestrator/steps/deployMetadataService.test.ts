import { Connection } from '@salesforce/core';
import { ComponentSet } from '@salesforce/source-deploy-retrieve';
import { deployMetadata } from '../../../../src/runtime/orchestrator/steps/deployMetadata/deployMetadata';
import { ILogger } from '../../../../src/sdk/logger';
import { createStubLogger } from '../../../helpers/loggerTestUtils';

jest.mock('@salesforce/source-deploy-retrieve', () => ({
  ComponentSet: {
    fromSource: jest.fn()
  }
}));

describe('deployMetadata service', () => {
  let logger: ILogger;

  beforeEach(() => {
    logger = createStubLogger();
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  const createConnection = () =>
    ({
      getUsername: jest.fn(() => 'preview@example.com')
    }) as unknown as Connection;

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

    const result = await deployMetadata(createConnection(), { fsPaths: ['/tmp/src'] }, logger);
    expect(result.response.success).toBe(true);
    expect(pollStatus).toHaveBeenCalled();
    expect(onUpdate).toHaveBeenCalled();
    // No onFinish handler is registered — the timeout timer is cleared in a
    // finally block on every path instead.
    expect(onFinish).not.toHaveBeenCalled();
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

    const result = await deployMetadata(createConnection(), { fsPaths: ['/tmp/src'] }, logger);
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

    const pending = deployMetadata(createConnection(), { fsPaths: ['/tmp/src'] }, logger, 1000).catch(
      error => error as Error
    );
    await jest.advanceTimersByTimeAsync(1001);
    const error = (await pending) as Error;
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toBe('Deployment timed out after 1000ms');
  });

  it('reports the attempted component count before the round-trip, even when the deploy times out', async () => {
    const pollStatus = jest.fn(
      () =>
        new Promise(resolve => {
          setTimeout(() => resolve({ response: { success: true } }), 5000);
        })
    );

    (ComponentSet.fromSource as jest.Mock).mockReturnValue({
      size: 7,
      deploy: jest.fn(async () => ({
        onUpdate: jest.fn(),
        onFinish: jest.fn(),
        pollStatus
      }))
    } as any);

    const reportComponentCount = jest.fn();
    const pending = deployMetadata(
      createConnection(),
      { fsPaths: ['/tmp/src'] },
      logger,
      1000,
      undefined,
      reportComponentCount
    ).catch(error => error as Error);

    // The count is surfaced synchronously when the ComponentSet is built, before
    // the deploy is even awaited — so it survives a subsequent timeout.
    expect(reportComponentCount).toHaveBeenCalledWith(7);

    await jest.advanceTimersByTimeAsync(1001);
    const error = (await pending) as Error;
    expect(error.message).toBe('Deployment timed out after 1000ms');
  });

  it('accepts an array of source paths via fsPaths', async () => {
    const pollStatus = jest.fn(async () => ({ response: { success: true } }));
    const fromSource = ComponentSet.fromSource as jest.Mock;
    fromSource.mockReturnValue({
      deploy: jest.fn(async () => ({
        onUpdate: jest.fn(),
        onFinish: jest.fn(),
        pollStatus
      }))
    } as any);

    await deployMetadata(createConnection(), { fsPaths: ['/a', '/b'] }, logger);
    expect(fromSource).toHaveBeenCalledWith(['/a', '/b']);
  });

  it('passes the connection through to ComponentSet.deploy', async () => {
    const deploy = jest.fn(async () => ({
      onUpdate: jest.fn(),
      onFinish: jest.fn(),
      pollStatus: jest.fn(async () => ({ response: { success: true } }))
    }));
    (ComponentSet.fromSource as jest.Mock).mockReturnValue({ deploy } as any);

    const conn = createConnection();
    await deployMetadata(conn, { fsPaths: ['/tmp/src'] }, logger);
    expect(deploy).toHaveBeenCalledWith(
      expect.objectContaining({
        usernameOrConnection: conn
      })
    );
  });
});

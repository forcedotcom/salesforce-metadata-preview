import { Org } from '@salesforce/core';
import { ComponentSet } from '@salesforce/source-deploy-retrieve';
import { deployMetadata } from '../../../src/orchestrator/steps/deployMetadata/deployMetadata';
import { disposeTestLogger, initializeTestLogger } from '../../helpers/loggerTestUtils';

jest.mock('@salesforce/source-deploy-retrieve', () => ({
  ComponentSet: {
    fromSource: jest.fn()
  }
}));

describe('deployMetadata service', () => {
  beforeEach(() => {
    initializeTestLogger();
    jest.useFakeTimers();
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

    const org = {
      getUsername: jest.fn(() => 'preview@example.com')
    } as unknown as Org;

    const result = await deployMetadata(org, '/tmp/src');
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

    const org = {
      getUsername: jest.fn(() => 'preview@example.com')
    } as unknown as Org;

    const result = await deployMetadata(org, '/tmp/src');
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

    const org = {
      getUsername: jest.fn(() => 'preview@example.com')
    } as unknown as Org;

    const pending = deployMetadata(org, '/tmp/src', 1000).catch(error => error as Error);
    await jest.advanceTimersByTimeAsync(1001);
    const error = (await pending) as Error;
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toBe('Deployment timed out after 1000ms');
  });
});

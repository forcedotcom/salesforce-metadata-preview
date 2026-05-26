import { Connection, PollingClient } from '@salesforce/core';
import { createOrg } from '../../../src/runtime/orgManager/createOrg';
import { ILogger, IPreviewOrgStore } from '../../../src/sdk';
import { disposeTestLogger, initializeTestLogger } from '../helpers/loggerTestUtils';

const mockLogger: ILogger = {
  debug: jest.fn(),
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn()
};

const mockPreviewOrgStore: IPreviewOrgStore = {
  get: jest.fn(),
  save: jest.fn(),
  delete: jest.fn(),
  list: jest.fn(),
  exists: jest.fn()
};

const makeConnection = (
  overrides?: Partial<{
    userId: string | null;
    createSuccess: boolean;
    status: string;
  }>
) => {
  const o = { userId: '005src000000000AAA', createSuccess: true, status: 'CREATED', ...overrides };
  return {
    identity: jest.fn(async () => ({ user_id: o.userId })),
    getAuthInfoFields: jest.fn(() => ({ orgId: '00Dsrc000000000AAA' })),
    tooling: {
      sobject: jest.fn(() => ({
        create: jest.fn(async () =>
          o.createSuccess ? { success: true, id: 'a00xx0000000001AAA' } : { success: false, errors: ['bad'] }
        ),
        retrieve: jest.fn(async () => ({ Status: o.status }))
      }))
    }
  } as unknown as Connection;
};

describe('createOrg', () => {
  beforeEach(() => {
    initializeTestLogger();
    jest.clearAllMocks();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    disposeTestLogger();
  });

  it('creates preview org and returns orgId and recordId', async () => {
    jest.spyOn(PollingClient, 'create').mockResolvedValue({
      subscribe: jest.fn(async () => ({
        PreviewOrg: '00Dprv000000000',
        SourceOrg: '00Dsrc000000000AAA',
        User: '005src000000000AAA',
        Username: 'preview@example.com',
        LoginUrl: 'https://example.my.salesforce.com',
        Status: 'CREATED',
        AccessToken: 'token',
        ExpirationDate: '2027-01-01T00:00:00.000Z'
      }))
    } as any);

    const result = await createOrg(makeConnection(), mockLogger, mockPreviewOrgStore);

    expect(result.orgId).toBeTruthy();
    expect(result.recordId).toBe('a00xx0000000001AAA');
    expect(mockPreviewOrgStore.save).toHaveBeenCalled();
  });

  it('throws when identity user id is missing', async () => {
    await expect(createOrg(makeConnection({ userId: null }), mockLogger, mockPreviewOrgStore)).rejects.toThrow(
      'User ID not found in current org'
    );
  });

  it('throws when preview org info creation fails', async () => {
    await expect(createOrg(makeConnection({ createSuccess: false }), mockLogger, mockPreviewOrgStore)).rejects.toThrow(
      'Failed to create PreviewOrgInfo'
    );
  });

  it('throws when polling payload misses required auth fields', async () => {
    jest.spyOn(PollingClient, 'create').mockResolvedValue({
      subscribe: jest.fn(async () => ({
        PreviewOrg: '00Dprv000000000',
        User: '005src000000000AAA',
        Username: null,
        LoginUrl: null,
        Status: 'CREATED',
        AccessToken: null
      }))
    } as any);

    await expect(createOrg(makeConnection(), mockLogger, mockPreviewOrgStore)).rejects.toThrow(
      'Preview org creation completed but missing required auth fields'
    );
  });

  it('throws when polling status is FAILED', async () => {
    (jest.spyOn(PollingClient, 'create') as any).mockImplementation(async (options: any) => ({
      subscribe: async () => {
        await options.poll();
        return {};
      }
    }));

    await expect(createOrg(makeConnection({ status: 'FAILED' }), mockLogger, mockPreviewOrgStore)).rejects.toThrow(
      'Preview org creation failed'
    );
  });

  it('throws when polling status is EXPIRED', async () => {
    (jest.spyOn(PollingClient, 'create') as any).mockImplementation(async (options: any) => ({
      subscribe: async () => {
        await options.poll();
        return {};
      }
    }));

    await expect(createOrg(makeConnection({ status: 'EXPIRED' }), mockLogger, mockPreviewOrgStore)).rejects.toThrow(
      'Preview org creation expired'
    );
  });

  it('throws on invalid polling timeout', async () => {
    await expect(createOrg(makeConnection(), mockLogger, mockPreviewOrgStore, 0)).rejects.toThrow(
      'Invalid polling timeout'
    );
  });
});

import { AuthInfo, Org, PollingClient } from '@salesforce/core';
import { createOrg } from '../../src/orgManager/createOrg';
import { PreviewOrgConfig } from '../../src/config/previewOrgConfig';
import { disposeTestLogger, initializeTestLogger } from '../helpers/loggerTestUtils';

describe('createOrg', () => {
  beforeEach(() => {
    initializeTestLogger();
    jest.restoreAllMocks();
  });

  afterEach(() => {
    disposeTestLogger();
  });

  it('creates preview org and persists auth/config metadata', async () => {
    const currentOrg = {
      getOrgId: jest.fn(() => '00Dsrc000000000AAA'),
      getConnection: jest.fn(() => ({
        identity: jest.fn(async () => ({ user_id: '005src000000000AAA' })),
        tooling: {
          sobject: jest.fn(() => ({
            create: jest.fn(async () => ({ success: true, id: 'a00xx0000000001AAA' })),
            retrieve: jest.fn(async () => ({ Status: 'CREATED' }))
          }))
        }
      }))
    } as unknown as Org;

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

    const authSave = jest.fn(async () => undefined);
    jest.spyOn(AuthInfo, 'create').mockResolvedValue({
      save: authSave
    } as any);

    const configSet = jest.fn();
    const configWrite = jest.fn(async () => undefined);
    jest.spyOn(PreviewOrgConfig, 'create').mockResolvedValue({
      set: configSet,
      write: configWrite
    } as any);

    const createdPreviewOrg = {
      getUsername: jest.fn(() => 'preview@example.com')
    } as unknown as Org;
    jest.spyOn(Org, 'create').mockResolvedValue(createdPreviewOrg);

    const result = await createOrg(currentOrg);

    expect(result).toBe(createdPreviewOrg);
    expect(AuthInfo.create).toHaveBeenCalled();
    expect(authSave).toHaveBeenCalled();
    expect(configSet).toHaveBeenCalledWith('sourceOrgId', '00Dsrc000000000AAA');
    expect(configSet).toHaveBeenCalledWith('expiresAt', '2027-01-01T00:00:00.000Z');
    expect(configWrite).toHaveBeenCalled();
  });

  it('throws when identity user id is missing', async () => {
    const currentOrg = {
      getOrgId: jest.fn(() => '00Dsrc000000000AAA'),
      getConnection: jest.fn(() => ({
        identity: jest.fn(async () => ({}))
      }))
    } as unknown as Org;

    await expect(createOrg(currentOrg)).rejects.toThrow('User ID not found in current org');
  });

  it('throws when preview org info creation fails', async () => {
    const currentOrg = {
      getOrgId: jest.fn(() => '00Dsrc000000000AAA'),
      getConnection: jest.fn(() => ({
        identity: jest.fn(async () => ({ user_id: '005src000000000AAA' })),
        tooling: {
          sobject: jest.fn(() => ({
            create: jest.fn(async () => ({ success: false, errors: ['bad'] }))
          }))
        }
      }))
    } as unknown as Org;

    await expect(createOrg(currentOrg)).rejects.toThrow('Failed to create PreviewOrgInfo');
  });

  it('throws when polling payload misses required auth fields', async () => {
    const currentOrg = {
      getOrgId: jest.fn(() => '00Dsrc000000000AAA'),
      getConnection: jest.fn(() => ({
        identity: jest.fn(async () => ({ user_id: '005src000000000AAA' })),
        tooling: {
          sobject: jest.fn(() => ({
            create: jest.fn(async () => ({ success: true, id: 'a00xx0000000001AAA' })),
            retrieve: jest.fn(async () => ({ Status: 'CREATED' }))
          }))
        }
      }))
    } as unknown as Org;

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

    await expect(createOrg(currentOrg)).rejects.toThrow(
      'Preview org creation completed but missing required auth fields'
    );
  });

  it('throws when polling status is FAILED', async () => {
    const currentOrg = {
      getOrgId: jest.fn(() => '00Dsrc000000000AAA'),
      getConnection: jest.fn(() => ({
        identity: jest.fn(async () => ({ user_id: '005src000000000AAA' })),
        tooling: {
          sobject: jest.fn(() => ({
            create: jest.fn(async () => ({ success: true, id: 'a00xx0000000001AAA' })),
            retrieve: jest.fn(async () => ({ Status: 'FAILED' }))
          }))
        }
      }))
    } as unknown as Org;

    (jest.spyOn(PollingClient, 'create') as any).mockImplementation(async (options: any) => ({
      subscribe: async () => {
        await options.poll();
        return {};
      }
    }));

    await expect(createOrg(currentOrg)).rejects.toThrow('Preview org creation failed');
  });

  it('throws when polling status is EXPIRED', async () => {
    const currentOrg = {
      getOrgId: jest.fn(() => '00Dsrc000000000AAA'),
      getConnection: jest.fn(() => ({
        identity: jest.fn(async () => ({ user_id: '005src000000000AAA' })),
        tooling: {
          sobject: jest.fn(() => ({
            create: jest.fn(async () => ({ success: true, id: 'a00xx0000000001AAA' })),
            retrieve: jest.fn(async () => ({ Status: 'EXPIRED' }))
          }))
        }
      }))
    } as unknown as Org;

    (jest.spyOn(PollingClient, 'create') as any).mockImplementation(async (options: any) => ({
      subscribe: async () => {
        await options.poll();
        return {};
      }
    }));

    await expect(createOrg(currentOrg)).rejects.toThrow('Preview org creation expired');
  });
});

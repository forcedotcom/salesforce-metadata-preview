import { Connection, PollingClient } from '@salesforce/core';
import { createOrg } from '../../../src/runtime/orgManager/createOrg';
import { IPreviewStorage, PreviewOrgRecord } from '../../../src/sdk/previewStorage';
import { ILogger } from '../../../src/sdk/logger';
import { createStubLogger } from '../../helpers/loggerTestUtils';

// Engine-scoped stub logger passed directly into createOrg (3rd param). Its
// `child()` returns the same stub, so assertions over emitted lines land on
// these spies.
let logger: ILogger;

const createStorage = () => {
  const records: PreviewOrgRecord[] = [];
  const save = jest.fn(async (r: PreviewOrgRecord) => {
    records.push(r);
  });
  const list = jest.fn(async () => [...records]);
  const get = jest.fn(async (id: string) => records.find(r => r.orgId === id));
  const del = jest.fn(async () => undefined);
  const storage: IPreviewStorage = { list, save, delete: del, get };
  return { storage, save, list, get, del, records };
};

describe('createOrg', () => {
  beforeEach(() => {
    logger = createStubLogger();
    jest.restoreAllMocks();
  });

  it('creates preview org and persists record through storage', async () => {
    const sourceConnection = {
      getAuthInfoFields: jest.fn(() => ({ orgId: '00Dsrc000000000AAA' })),
      identity: jest.fn(async () => ({ user_id: '005src000000000AAA' })),
      tooling: {
        sobject: jest.fn(() => ({
          create: jest.fn(async () => ({ success: true, id: 'a00xx0000000001AAA' })),
          retrieve: jest.fn(async () => ({ Status: 'CREATED' }))
        }))
      }
    } as unknown as Connection;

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

    const { storage, save, records } = createStorage();
    const result = await createOrg(sourceConnection, storage, logger);

    expect(save).toHaveBeenCalledTimes(1);
    expect(records[0]).toMatchObject({
      username: 'preview@example.com',
      accessToken: 'token',
      instanceUrl: 'https://example.my.salesforce.com',
      sourceOrgId: '00Dsrc000000000AAA',
      userId: '005src000000000AAA',
      expiresAt: '2027-01-01T00:00:00.000Z'
    });
    expect(result).toBe(records[0]);
  });

  it('throws when identity user id is missing', async () => {
    const sourceConnection = {
      getAuthInfoFields: jest.fn(() => ({ orgId: '00Dsrc000000000AAA' })),
      identity: jest.fn(async () => ({})),
      tooling: { sobject: jest.fn() }
    } as unknown as Connection;

    const { storage } = createStorage();
    await expect(createOrg(sourceConnection, storage, logger)).rejects.toThrow('User ID not found in current org');
  });

  it('throws when source connection has no orgId', async () => {
    const sourceConnection = {
      getAuthInfoFields: jest.fn(() => ({})),
      identity: jest.fn(),
      tooling: { sobject: jest.fn() }
    } as unknown as Connection;

    const { storage } = createStorage();
    await expect(createOrg(sourceConnection, storage, logger)).rejects.toThrow('Source connection is missing orgId');
  });

  it('throws when preview org info creation fails', async () => {
    const sourceConnection = {
      getAuthInfoFields: jest.fn(() => ({ orgId: '00Dsrc000000000AAA' })),
      identity: jest.fn(async () => ({ user_id: '005src000000000AAA' })),
      tooling: {
        sobject: jest.fn(() => ({
          create: jest.fn(async () => ({ success: false, errors: ['bad'] }))
        }))
      }
    } as unknown as Connection;

    const { storage } = createStorage();
    await expect(createOrg(sourceConnection, storage, logger)).rejects.toThrow('Failed to create PreviewOrgInfo');
  });

  it('throws when polling payload misses required auth fields', async () => {
    const sourceConnection = {
      getAuthInfoFields: jest.fn(() => ({ orgId: '00Dsrc000000000AAA' })),
      identity: jest.fn(async () => ({ user_id: '005src000000000AAA' })),
      tooling: {
        sobject: jest.fn(() => ({
          create: jest.fn(async () => ({ success: true, id: 'a00xx0000000001AAA' })),
          retrieve: jest.fn(async () => ({ Status: 'CREATED' }))
        }))
      }
    } as unknown as Connection;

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

    const { storage } = createStorage();
    await expect(createOrg(sourceConnection, storage, logger)).rejects.toThrow(
      'Preview org creation completed but missing required auth fields'
    );
  });

  it('throws when polling status is FAILED', async () => {
    const sourceConnection = {
      getAuthInfoFields: jest.fn(() => ({ orgId: '00Dsrc000000000AAA' })),
      identity: jest.fn(async () => ({ user_id: '005src000000000AAA' })),
      tooling: {
        sobject: jest.fn(() => ({
          create: jest.fn(async () => ({ success: true, id: 'a00xx0000000001AAA' })),
          retrieve: jest.fn(async () => ({ Status: 'FAILED' }))
        }))
      }
    } as unknown as Connection;

    (jest.spyOn(PollingClient, 'create') as any).mockImplementation(async (options: any) => ({
      subscribe: async () => {
        await options.poll();
        return {};
      }
    }));

    const { storage } = createStorage();
    await expect(createOrg(sourceConnection, storage, logger)).rejects.toThrow('Preview org creation failed');
  });

  it('throws when polling status is EXPIRED', async () => {
    const sourceConnection = {
      getAuthInfoFields: jest.fn(() => ({ orgId: '00Dsrc000000000AAA' })),
      identity: jest.fn(async () => ({ user_id: '005src000000000AAA' })),
      tooling: {
        sobject: jest.fn(() => ({
          create: jest.fn(async () => ({ success: true, id: 'a00xx0000000001AAA' })),
          retrieve: jest.fn(async () => ({ Status: 'EXPIRED' }))
        }))
      }
    } as unknown as Connection;

    (jest.spyOn(PollingClient, 'create') as any).mockImplementation(async (options: any) => ({
      subscribe: async () => {
        await options.poll();
        return {};
      }
    }));

    const { storage } = createStorage();
    await expect(createOrg(sourceConnection, storage, logger)).rejects.toThrow('Preview org creation expired');
  });

  it('rejects with the orphaned preview org id and logs.error when storage.save throws', async () => {
    // The stub logger's `child('CreateOrg')` returns the same stub, so the
    // orphan-warning `logger.error(...)` lands on `logger.error`.
    const capturedLogger = logger as jest.Mocked<ILogger>;

    const sourceConnection = {
      getAuthInfoFields: jest.fn(() => ({ orgId: '00Dsrc000000000AAA' })),
      identity: jest.fn(async () => ({ user_id: '005src000000000AAA' })),
      tooling: {
        sobject: jest.fn(() => ({
          create: jest.fn(async () => ({ success: true, id: 'a00xx0000000001AAA' })),
          retrieve: jest.fn(async () => ({ Status: 'CREATED' }))
        }))
      }
    } as unknown as Connection;

    jest.spyOn(PollingClient, 'create').mockResolvedValue({
      subscribe: jest.fn(async () => ({
        PreviewOrg: '00Dprv000000ORPHAN',
        SourceOrg: '00Dsrc000000000AAA',
        User: '005src000000000AAA',
        Username: 'preview@example.com',
        LoginUrl: 'https://example.my.salesforce.com',
        Status: 'CREATED',
        AccessToken: 'token',
        ExpirationDate: '2027-01-01T00:00:00.000Z'
      }))
    } as any);

    const saveError = new Error('disk full');
    const failingStorage: IPreviewStorage = {
      list: jest.fn(async () => []),
      get: jest.fn(async () => undefined),
      save: jest.fn(async () => {
        throw saveError;
      }),
      delete: jest.fn(async () => undefined)
    };

    // Assert createOrg rejects, and the rejection message references the
    // orphaned preview org id so the user can clean up manually.
    await expect(createOrg(sourceConnection, failingStorage, logger)).rejects.toThrow(/00Dprv000000ORPHAN/);
    await expect(createOrg(sourceConnection, failingStorage, logger)).rejects.toThrow(/disk full/);
    await expect(createOrg(sourceConnection, failingStorage, logger)).rejects.toThrow(/Manual cleanup may be required/);

    // Logger.error was called with the orphan info — once per createOrg call.
    expect(capturedLogger.error).toHaveBeenCalled();
    const errorCall = capturedLogger.error.mock.calls[0];
    expect(errorCall[0]).toContain('00Dprv000000ORPHAN');
    expect(errorCall[0]).toContain('manual cleanup');
    expect(errorCall[1]).toBe(saveError);
  });

  it('preserves the underlying error as `cause` when storage.save throws an Error', async () => {
    const sourceConnection = {
      getAuthInfoFields: jest.fn(() => ({ orgId: '00Dsrc000000000AAA' })),
      identity: jest.fn(async () => ({ user_id: '005src000000000AAA' })),
      tooling: {
        sobject: jest.fn(() => ({
          create: jest.fn(async () => ({ success: true, id: 'a00xx0000000001AAA' })),
          retrieve: jest.fn(async () => ({ Status: 'CREATED' }))
        }))
      }
    } as unknown as Connection;

    jest.spyOn(PollingClient, 'create').mockResolvedValue({
      subscribe: jest.fn(async () => ({
        PreviewOrg: '00Dprv000000ORPHAN',
        SourceOrg: '00Dsrc000000000AAA',
        User: '005src000000000AAA',
        Username: 'preview@example.com',
        LoginUrl: 'https://example.my.salesforce.com',
        Status: 'CREATED',
        AccessToken: 'token',
        ExpirationDate: '2027-01-01T00:00:00.000Z'
      }))
    } as any);

    const saveError = new Error('redis down');
    const failingStorage: IPreviewStorage = {
      list: jest.fn(async () => []),
      get: jest.fn(async () => undefined),
      save: jest.fn(async () => {
        throw saveError;
      }),
      delete: jest.fn(async () => undefined)
    };

    let caught: unknown;
    try {
      await createOrg(sourceConnection, failingStorage, logger);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error & { cause?: unknown }).cause).toBe(saveError);
  });

  it('wraps non-Error storage.save throws into the orphan rejection without a cause', async () => {
    const sourceConnection = {
      getAuthInfoFields: jest.fn(() => ({ orgId: '00Dsrc000000000AAA' })),
      identity: jest.fn(async () => ({ user_id: '005src000000000AAA' })),
      tooling: {
        sobject: jest.fn(() => ({
          create: jest.fn(async () => ({ success: true, id: 'a00xx0000000001AAA' })),
          retrieve: jest.fn(async () => ({ Status: 'CREATED' }))
        }))
      }
    } as unknown as Connection;

    jest.spyOn(PollingClient, 'create').mockResolvedValue({
      subscribe: jest.fn(async () => ({
        PreviewOrg: '00Dprv000000ORPHAN',
        SourceOrg: '00Dsrc000000000AAA',
        User: '005src000000000AAA',
        Username: 'preview@example.com',
        LoginUrl: 'https://example.my.salesforce.com',
        Status: 'CREATED',
        AccessToken: 'token',
        ExpirationDate: '2027-01-01T00:00:00.000Z'
      }))
    } as any);

    const failingStorage: IPreviewStorage = {
      list: jest.fn(async () => []),
      get: jest.fn(async () => undefined),
      save: jest.fn(async () => {
        // Non-Error throw exercises the String(error) fallback path.
        // eslint-disable-next-line @typescript-eslint/no-throw-literal
        throw 'weird';
      }),
      delete: jest.fn(async () => undefined)
    };

    let caught: unknown;
    try {
      await createOrg(sourceConnection, failingStorage, logger);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toContain('weird');
    expect((caught as Error).message).toContain('00Dprv000000ORPHAN');
    // Non-Error throws don't get plumbed through `cause`.
    expect((caught as Error & { cause?: unknown }).cause).toBeUndefined();
  });
});

import { Connection, PollingClient } from '@salesforce/core';
import { createOrg } from '../../../src/runtime/orgManager/createOrg';
import { IPreviewStorage, PreviewOrgRecord } from '../../../src/sdk/previewStorage';
import { ILogger } from '../../../src/sdk/logger';
import {
  PreviewOrgIneligibleError,
  PreviewOrgTemporarilyUnavailableError,
  PreviewOrgCreationFailedError
} from '../../../src/sdk/previewOrgErrors';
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
      identity: jest.fn(async () => ({ organization_id: '00Dsrc000000000AAA', user_id: '005src000000000AAA' })),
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
      // The PreviewOrgInfo record id from create() must be persisted so the
      // reuse path can re-fetch a fresh JWT via retrieve(recordId).
      recordId: 'a00xx0000000001AAA',
      instanceUrl: 'https://example.my.salesforce.com',
      sourceOrgId: '00Dsrc000000000AAA',
      userId: '005src000000000AAA',
      expiresAt: '2027-01-01T00:00:00.000Z'
    });
    // The token is returned for the first connection but never persisted.
    expect(records[0]).not.toHaveProperty('accessToken');
    expect(result.record).toBe(records[0]);
    expect(result.accessToken).toBe('token');
  });

  it('throws when identity is missing user_id', async () => {
    const sourceConnection = {
      getAuthInfoFields: jest.fn(() => ({ orgId: '00Dsrc000000000AAA' })),
      identity: jest.fn(async () => ({ organization_id: '00Dsrc000000000AAA' })),
      tooling: { sobject: jest.fn() }
    } as unknown as Connection;

    const { storage } = createStorage();
    await expect(createOrg(sourceConnection, storage, logger)).rejects.toThrow(
      'Source connection identity is missing organization_id or user_id'
    );
  });

  it('throws when identity is missing organization_id', async () => {
    const sourceConnection = {
      // getAuthInfoFields still has an orgId, but SourceOrg now comes from
      // identity.organization_id — so a missing organization_id must throw.
      getAuthInfoFields: jest.fn(() => ({ orgId: '00Dsrc000000000AAA' })),
      identity: jest.fn(async () => ({ user_id: '005src000000000AAA' })),
      tooling: { sobject: jest.fn() }
    } as unknown as Connection;

    const { storage } = createStorage();
    await expect(createOrg(sourceConnection, storage, logger)).rejects.toThrow(
      'Source connection identity is missing organization_id or user_id'
    );
  });

  it('falls back to identity.organization_id for the stored sourceOrgId when auth fields lack orgId', async () => {
    const sourceConnection = {
      getAuthInfoFields: jest.fn(() => ({})),
      identity: jest.fn(async () => ({ organization_id: '00Dsrc000000000AAA', user_id: '005src000000000AAA' })),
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

    const { storage, records } = createStorage();
    await createOrg(sourceConnection, storage, logger);
    // No cached auth orgId → stored sourceOrgId falls back to identity's org id.
    expect(records[0].sourceOrgId).toBe('00Dsrc000000000AAA');
  });

  it('throws when preview org info creation fails', async () => {
    const sourceConnection = {
      getAuthInfoFields: jest.fn(() => ({ orgId: '00Dsrc000000000AAA' })),
      identity: jest.fn(async () => ({ organization_id: '00Dsrc000000000AAA', user_id: '005src000000000AAA' })),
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
      identity: jest.fn(async () => ({ organization_id: '00Dsrc000000000AAA', user_id: '005src000000000AAA' })),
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

  // Helper: make PollingClient.create just run the supplied poll() once so the
  // FAILED/EXPIRED branches throw their typed errors synchronously.
  const stubPollerToRunOnce = () => {
    (jest.spyOn(PollingClient, 'create') as any).mockImplementation(async (options: any) => ({
      subscribe: async () => {
        await options.poll();
        return {};
      }
    }));
  };

  const failingPollerConnection = (retrieveResult: Record<string, unknown>) =>
    ({
      getAuthInfoFields: jest.fn(() => ({ orgId: '00Dsrc000000000AAA' })),
      identity: jest.fn(async () => ({ organization_id: '00Dsrc000000000AAA', user_id: '005src000000000AAA' })),
      tooling: {
        sobject: jest.fn(() => ({
          create: jest.fn(async () => ({ success: true, id: 'a00xx0000000001AAA' })),
          retrieve: jest.fn(async () => retrieveResult)
        }))
      }
    }) as unknown as Connection;

  it('throws legacy PreviewOrgCreationFailedError when FAILED has no ErrorCode', async () => {
    const sourceConnection = failingPollerConnection({ Status: 'FAILED' });
    stubPollerToRunOnce();

    const { storage } = createStorage();
    let caught: unknown;
    try {
      await createOrg(sourceConnection, storage, logger);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(PreviewOrgCreationFailedError);
    // Legacy fallback string preserved for FAILED-without-code.
    expect((caught as Error).message).toBe('Preview org creation failed');
    expect((caught as PreviewOrgCreationFailedError).retryable).toBe(false);
  });

  it('throws retryable PreviewOrgTemporarilyUnavailableError on FAILED + TEMPORARILY_UNAVAILABLE', async () => {
    const sourceConnection = failingPollerConnection({
      Status: 'FAILED',
      ErrorCode: 'TEMPORARILY_UNAVAILABLE',
      ErrorMessage: 'Preview functionality is temporarily unavailable. Please wait a few minutes and try again.'
    });
    stubPollerToRunOnce();

    const { storage } = createStorage();
    let caught: unknown;
    try {
      await createOrg(sourceConnection, storage, logger);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(PreviewOrgTemporarilyUnavailableError);
    expect((caught as PreviewOrgTemporarilyUnavailableError).retryable).toBe(true);
    expect((caught as Error).message).toBe(
      'Preview functionality is temporarily unavailable. Please wait a few minutes and try again.'
    );
  });

  it('throws non-retryable PreviewOrgCreationFailedError on FAILED + other ErrorCode', async () => {
    const sourceConnection = failingPollerConnection({
      Status: 'FAILED',
      ErrorCode: 'SOME_OTHER_CODE',
      ErrorMessage: 'Something specific went wrong'
    });
    stubPollerToRunOnce();

    const { storage } = createStorage();
    let caught: unknown;
    try {
      await createOrg(sourceConnection, storage, logger);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(PreviewOrgCreationFailedError);
    expect((caught as PreviewOrgCreationFailedError).retryable).toBe(false);
    expect((caught as Error).message).toBe('Something specific went wrong');
    expect((caught as PreviewOrgCreationFailedError).errorCode).toBe('SOME_OTHER_CODE');
  });

  it('throws PreviewOrgCreationFailedError when polling status is EXPIRED', async () => {
    const sourceConnection = failingPollerConnection({ Status: 'EXPIRED' });
    stubPollerToRunOnce();

    const { storage } = createStorage();
    let caught: unknown;
    try {
      await createOrg(sourceConnection, storage, logger);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(PreviewOrgCreationFailedError);
    expect((caught as Error).message).toBe('Preview org creation expired');
    expect((caught as PreviewOrgCreationFailedError).errorCode).toBe('EXPIRED');
    expect((caught as PreviewOrgCreationFailedError).retryable).toBe(false);
  });

  it('translates a create() 400 into PreviewOrgIneligibleError with the server message verbatim (no JSON dump)', async () => {
    const serverMessage = 'Cannot create a preview org for a different organization or user: Source Org';
    const sfError = Object.assign(new Error(serverMessage), {
      errorCode: 'FIELD_INTEGRITY_EXCEPTION',
      fields: ['SourceOrg'],
      data: { message: serverMessage, fields: ['SourceOrg'], errorCode: 'FIELD_INTEGRITY_EXCEPTION' }
    });

    const sourceConnection = {
      getAuthInfoFields: jest.fn(() => ({ orgId: '00Dsrc000000000AAA' })),
      identity: jest.fn(async () => ({ organization_id: '00Dsrc000000000AAA', user_id: '005src000000000AAA' })),
      tooling: {
        sobject: jest.fn(() => ({
          create: jest.fn(async () => {
            throw sfError;
          })
        }))
      }
    } as unknown as Connection;

    const { storage, save } = createStorage();
    let caught: unknown;
    try {
      await createOrg(sourceConnection, storage, logger);
    } catch (e) {
      caught = e;
    }

    expect(caught).toBeInstanceOf(PreviewOrgIneligibleError);
    const e = caught as PreviewOrgIneligibleError;
    // Server message surfaced verbatim — NOT a JSON.stringify dump.
    expect(e.message).toBe(serverMessage);
    expect(e.message).not.toMatch(/[{}]/);
    expect(e.errorCode).toBe('FIELD_INTEGRITY_EXCEPTION');
    expect(e.fields).toEqual(['SourceOrg']);
    expect(e.retryable).toBe(false);
    // The original jsforce error is preserved as `cause`.
    expect((e as Error & { cause?: unknown }).cause).toBe(sfError);
    // Nothing persisted on a rejected create.
    expect(save).not.toHaveBeenCalled();
  });

  it('rethrows non-Salesforce create() errors unchanged', async () => {
    const generic = new Error('network down');
    const sourceConnection = {
      getAuthInfoFields: jest.fn(() => ({ orgId: '00Dsrc000000000AAA' })),
      identity: jest.fn(async () => ({ organization_id: '00Dsrc000000000AAA', user_id: '005src000000000AAA' })),
      tooling: {
        sobject: jest.fn(() => ({
          create: jest.fn(async () => {
            throw generic;
          })
        }))
      }
    } as unknown as Connection;

    const { storage } = createStorage();
    let caught: unknown;
    try {
      await createOrg(sourceConnection, storage, logger);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBe(generic);
    expect(caught).not.toBeInstanceOf(PreviewOrgIneligibleError);
  });

  it('rejects with the orphaned preview org id and logs.error when storage.save throws', async () => {
    // The stub logger's `child('CreateOrg')` returns the same stub, so the
    // orphan-warning `logger.error(...)` lands on `logger.error`.
    const capturedLogger = logger as jest.Mocked<ILogger>;

    const sourceConnection = {
      getAuthInfoFields: jest.fn(() => ({ orgId: '00Dsrc000000000AAA' })),
      identity: jest.fn(async () => ({ organization_id: '00Dsrc000000000AAA', user_id: '005src000000000AAA' })),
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
      identity: jest.fn(async () => ({ organization_id: '00Dsrc000000000AAA', user_id: '005src000000000AAA' })),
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

  it('stamps projectId onto the persisted record when provided', async () => {
    const sourceConnection = {
      getAuthInfoFields: jest.fn(() => ({ orgId: '00Dsrc000000000AAA' })),
      identity: jest.fn(async () => ({ organization_id: '00Dsrc000000000AAA', user_id: '005src000000000AAA' })),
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
    await createOrg(sourceConnection, storage, logger, 'proj-ABC');

    expect(save).toHaveBeenCalledTimes(1);
    expect(records[0].projectId).toBe('proj-ABC');
  });

  it('omits projectId from the persisted record when undefined', async () => {
    const sourceConnection = {
      getAuthInfoFields: jest.fn(() => ({ orgId: '00Dsrc000000000AAA' })),
      identity: jest.fn(async () => ({ organization_id: '00Dsrc000000000AAA', user_id: '005src000000000AAA' })),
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
    await createOrg(sourceConnection, storage, logger);

    expect(save).toHaveBeenCalledTimes(1);
    expect(records[0].projectId).toBeUndefined();
  });

  it('wraps non-Error storage.save throws into the orphan rejection without a cause', async () => {
    const sourceConnection = {
      getAuthInfoFields: jest.fn(() => ({ orgId: '00Dsrc000000000AAA' })),
      identity: jest.fn(async () => ({ organization_id: '00Dsrc000000000AAA', user_id: '005src000000000AAA' })),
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

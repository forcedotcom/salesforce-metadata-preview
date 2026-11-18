import { Connection, AuthInfo } from '@salesforce/core';
import { IUIService } from '../../../../src/sdk/uiService';
import { IPreviewStorage, PreviewOrgRecord } from '../../../../src/sdk/previewStorage';
import { IProjectFiles } from '../../../../src/sdk/projectFiles';
import { GetOrCreateOrgStep } from '../../../../src/runtime/orchestrator/steps/getOrCreateOrg/getOrCreateOrgStep';
import { SetupContext } from '../../../../src/runtime/orchestrator/contracts/setupContext';
import { OrgManager } from '../../../../src/runtime/orgManager/orgManager';
import { createOrg } from '../../../../src/runtime/orgManager/createOrg';
import { PreviewOrgTemporarilyUnavailableError, PreviewOrgIneligibleError } from '../../../../src/sdk/previewOrgErrors';
import { PREVIEW_ORG_POLL_TIMEOUT_MS } from '../../../../src/runtime/orgManager/previewOrgPollConfig';
import { createStubLogger } from '../../../helpers/loggerTestUtils';

jest.mock('../../../../src/runtime/orgManager/createOrg', () => ({ createOrg: jest.fn() }));

const createUiService = (): IUIService => ({
  showError: jest.fn(),
  showWarning: jest.fn(),
  showInfo: jest.fn(),
  withProgress: jest.fn(
    async <T>(_title: string, cb: () => Promise<T>): Promise<T> => cb()
  ) as unknown as IUIService['withProgress']
});

const createStorage = (): IPreviewStorage => ({
  list: jest.fn(async () => []),
  get: jest.fn(async () => undefined),
  save: jest.fn(async () => undefined),
  delete: jest.fn(async () => undefined)
});

const createProjectFiles = (): IProjectFiles => ({
  getSourcePaths: jest.fn(async () => ({ fsPaths: ['/tmp/project'] })),
  listPermissionSets: jest.fn(async () => [])
});

const createContext = (): SetupContext => ({
  assignPermsets: false,
  uiService: createUiService(),
  logger: createStubLogger(),
  storage: createStorage(),
  projectFiles: createProjectFiles(),
  results: new Map()
});

describe('GetOrCreateOrgStep', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('executes when context connection is missing', () => {
    const step = new GetOrCreateOrgStep({} as OrgManager);
    expect(step.shouldExecute(createContext())).toBe(true);
  });

  // The per-step timeout must run longer than the inner poll timeout so the poll's
  // own named PreviewOrgCreatePollTimeout fires before the generic step-timeout
  // race; the +60s is margin for that race.
  it('per-step timeout is poll timeout + 60s margin', () => {
    const step = new GetOrCreateOrgStep({} as OrgManager);
    const config = (step as unknown as { config: { timeout?: number } }).config;
    expect(config.timeout).toBeGreaterThan(PREVIEW_ORG_POLL_TIMEOUT_MS);
    expect(config.timeout).toBe(PREVIEW_ORG_POLL_TIMEOUT_MS + 60000);
  });

  it('still lets an explicit caller-supplied timeout override the default', () => {
    const step = new GetOrCreateOrgStep({} as OrgManager, { timeout: 1234 });
    const config = (step as unknown as { config: { timeout?: number } }).config;
    expect(config.timeout).toBe(1234);
  });

  it('skips when context connection already exists', () => {
    const step = new GetOrCreateOrgStep({} as OrgManager);
    const context = createContext();
    context.connection = {} as Connection;
    expect(step.shouldExecute(context)).toBe(false);
  });

  it('sets context connection + record and returns success', async () => {
    const connection = {} as Connection;
    const record = { orgId: 'orgX', username: 'u', recordId: 'r', instanceUrl: 'i' } as PreviewOrgRecord;
    const orgManager = {
      getOrCreatePreviewOrg: jest.fn(async () => ({ connection, record }))
    } as unknown as OrgManager;
    const step = new GetOrCreateOrgStep(orgManager);
    const context = createContext();

    const result = await step.execute(context);

    expect(result.success).toBe(true);
    expect(context.connection).toBe(connection);
    expect(context.record).toBe(record);
    expect(orgManager.getOrCreatePreviewOrg).toHaveBeenCalled();
  });

  it('captures the create-vs-reuse decision from onResolved into result.data.isReuse', async () => {
    const connection = {} as Connection;
    const record = { orgId: 'orgX', username: 'u', recordId: 'r', instanceUrl: 'i' } as PreviewOrgRecord;
    const orgManager = {
      getOrCreatePreviewOrg: jest.fn(
        async (onResolved?: (r: { isReuse: boolean; record?: PreviewOrgRecord }) => void) => {
          onResolved?.({ isReuse: true, record });
          return { connection, record };
        }
      )
    } as unknown as OrgManager;
    const step = new GetOrCreateOrgStep(orgManager);
    const context = createContext();

    const result = await step.execute(context);

    expect(result.success).toBe(true);
    expect(result.data?.isReuse).toBe(true);
    expect(result.data?.attempt).toBe(1);
  });

  it('captures context.sourceOrgId from onSourceOrgResolved even when the org step later fails', async () => {
    // The callback fires the instant the source org resolves — BEFORE a preview
    // org exists. So a subsequent create/reuse failure must still leave
    // context.sourceOrgId set, so the orchestrator can stamp it onto the failed
    // run's telemetry for support triage.
    const orgManager = {
      getOrCreatePreviewOrg: jest.fn(
        async (_onResolved?: unknown, onSourceOrgResolved?: (sourceOrgId: string) => void) => {
          onSourceOrgResolved?.('00Dsrc000000000AAA');
          throw new PreviewOrgIneligibleError('not eligible');
        }
      )
    } as unknown as OrgManager;
    const step = new GetOrCreateOrgStep(orgManager);
    const context = createContext();

    const result = await step.execute(context);

    expect(result.success).toBe(false);
    expect(context.sourceOrgId).toBe('00Dsrc000000000AAA');
    // No preview org was ever provisioned, so no record.
    expect(context.record).toBeUndefined();
  });

  it('returns a failure result carrying the real message WITHOUT toasting or leaking a sentinel when no org selected', async () => {
    const orgManager = {
      getOrCreatePreviewOrg: jest.fn(async () => undefined)
    } as unknown as OrgManager;
    const step = new GetOrCreateOrgStep(orgManager);
    const context = createContext();

    const result = await step.execute(context);

    expect(result.success).toBe(false);
    // The message flows to the engine as `reason` (never the 'org-setup-failed'
    // sentinel); the step no longer toasts — the engine surfaces once (gated).
    expect(result.message).toBe('No org selected for preview');
    expect(context.uiService.showError).not.toHaveBeenCalled();
  });

  describe('retry behavior', () => {
    beforeEach(() => {
      jest.useFakeTimers();
      (createOrg as jest.MockedFunction<typeof createOrg>).mockClear();
    });
    afterEach(() => {
      jest.useRealTimers();
      jest.restoreAllMocks();
    });

    it('retries once on TEMPORARILY_UNAVAILABLE then succeeds (skipping the 60s delay)', async () => {
      const connection = {} as Connection;
      const record = {
        orgId: 'orgX',
        username: 'u',
        recordId: 'r',
        instanceUrl: 'i'
      } as PreviewOrgRecord;
      const getOrCreatePreviewOrg = jest
        .fn()
        .mockRejectedValueOnce(new PreviewOrgTemporarilyUnavailableError('busy'))
        .mockResolvedValueOnce({ connection, record });
      const orgManager = { getOrCreatePreviewOrg } as unknown as OrgManager;
      const step = new GetOrCreateOrgStep(orgManager);
      const context = createContext();

      const execution = step.execute(context);
      await jest.runAllTimersAsync();
      const result = await execution;

      expect(result.success).toBe(true);
      expect(getOrCreatePreviewOrg).toHaveBeenCalledTimes(2);
      expect(context.connection).toBe(connection);
    });

    const createRealManagerHarness = (probeOutcomes: Array<'indeterminate' | 'live'>) => {
      const record: PreviewOrgRecord = {
        orgId: '00Dprv000000000AAA',
        username: 'preview@example.com',
        recordId: 'a00rec000000000AAA',
        instanceUrl: 'https://preview.example.com',
        sourceOrgId: '00Dsrc000000000AAA',
        createdAt: new Date(Date.now() - 11 * 60 * 1000).toISOString()
      };
      const records = [record];
      const storage: IPreviewStorage = {
        list: jest.fn(async () => [...records]),
        get: jest.fn(async (id: string) => records.find(item => item.orgId === id)),
        save: jest.fn(async () => undefined),
        delete: jest.fn(async (id: string) => {
          const index = records.findIndex(item => item.orgId === id);
          if (index >= 0) records.splice(index, 1);
        })
      };
      const sourceConnection = {
        getAuthInfoFields: () => ({ orgId: '00Dsrc000000000AAA' }),
        tooling: { sobject: () => ({ retrieve: async () => ({ Status: 'CREATED', AccessToken: 'fresh-token' }) }) }
      } as unknown as Connection;
      const previewConnection = { refreshAuth: jest.fn() } as unknown as Connection;
      let probeIndex = 0;
      jest.spyOn(AuthInfo, 'create').mockResolvedValue({ update: jest.fn() } as any);
      jest.spyOn(Connection, 'create').mockImplementation(async () => {
        const next = probeOutcomes[probeIndex++];
        if (next === 'indeterminate') {
          const error = Object.assign(new Error('server unavailable'), { errorCode: 'ERROR_HTTP_503' });
          (previewConnection.refreshAuth as jest.Mock).mockRejectedValueOnce(error);
        } else {
          (previewConnection.refreshAuth as jest.Mock).mockResolvedValueOnce(undefined);
        }
        return previewConnection;
      });
      const manager = new OrgManager(
        storage,
        async () => sourceConnection,
        createUiService(),
        createStubLogger(),
        undefined,
        100
      );
      const step = new GetOrCreateOrgStep(manager);
      const context = createContext();
      context.storage = storage;
      return { record, records, storage, manager, step, context };
    };

    it('indeterminate then live on retry reuses same record without creating', async () => {
      const harness = createRealManagerHarness(['indeterminate', 'live']);
      const execution = harness.step.execute(harness.context);
      await jest.runAllTimersAsync();
      const result = await execution;

      expect(result.success).toBe(true);
      expect(harness.context.record?.orgId).toBe(harness.record.orgId);
      expect(harness.records).toEqual([harness.record]);
      expect(createOrg).not.toHaveBeenCalled();
      expect(Connection.create).toHaveBeenCalledTimes(2);
    });

    it('indeterminate twice replaces the org on the final attempt (one create, after the retry)', async () => {
      const harness = createRealManagerHarness(['indeterminate', 'indeterminate', 'live']);
      const freshRecord: PreviewOrgRecord = { ...harness.record, orgId: '00Dprv999999999AAA', recordId: 'a00recNEW' };
      (createOrg as jest.MockedFunction<typeof createOrg>).mockImplementation(async () => {
        harness.records.push(freshRecord);
        return { record: freshRecord, accessToken: 'new-token' };
      });
      const execution = harness.step.execute(harness.context);
      await jest.runAllTimersAsync();
      const result = await execution;

      expect(result.success).toBe(true);
      expect(createOrg).toHaveBeenCalledTimes(1);
      expect(harness.context.record?.orgId).toBe(freshRecord.orgId);
      // The unverified record was dropped only on the final attempt.
      expect(harness.records).toEqual([freshRecord]);
      // probe #1 (attempt 1), probe #2 (final attempt), then the new org's connection.
      expect(Connection.create).toHaveBeenCalledTimes(3);
      // Telemetry marks this as the second attempt (its duration includes the backoff).
      expect(result.data?.attempt).toBe(2);
    });

    it('young-org missing token then token on retry reuses the same org without creating', async () => {
      const harness = createRealManagerHarness(['live']);
      harness.record.createdAt = new Date().toISOString();
      const retrieve = jest
        .fn()
        .mockResolvedValueOnce({ Status: 'CREATED', AccessToken: null })
        .mockResolvedValueOnce({ Status: 'CREATED', AccessToken: 'fresh-token' });
      (harness.manager as unknown as { getSourceConnection: () => Promise<Connection> }).getSourceConnection =
        async () =>
          ({
            getAuthInfoFields: () => ({ orgId: '00Dsrc000000000AAA' }),
            tooling: { sobject: () => ({ retrieve }) }
          }) as unknown as Connection;
      const execution = harness.step.execute(harness.context);
      await jest.runAllTimersAsync();
      const result = await execution;

      expect(result.success).toBe(true);
      expect(harness.context.record?.orgId).toBe(harness.record.orgId);
      expect(harness.records).toEqual([harness.record]);
      expect(createOrg).not.toHaveBeenCalled();
      expect(retrieve).toHaveBeenCalledTimes(2);
    });

    it('transient Tooling failure twice keeps the record and fails retryable without creating', async () => {
      const harness = createRealManagerHarness([]);
      const transient = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
      const retrieve = jest.fn().mockRejectedValue(transient);
      (harness.manager as unknown as { getSourceConnection: () => Promise<Connection> }).getSourceConnection =
        async () =>
          ({
            getAuthInfoFields: () => ({ orgId: '00Dsrc000000000AAA' }),
            tooling: { sobject: () => ({ retrieve }) }
          }) as unknown as Connection;
      const execution = harness.step.execute(harness.context);
      await jest.runAllTimersAsync();
      const result = await execution;

      expect(result.success).toBe(false);
      expect(result.message).toContain('Preview is temporarily unavailable, please try again in a few minutes');
      expect(retrieve).toHaveBeenCalledTimes(2);
      expect(harness.records).toEqual([harness.record]);
      expect(createOrg).not.toHaveBeenCalled();
    });

    it('counts attempts per run: a second run on the same step starts at attempt 1 again', async () => {
      const harness = createRealManagerHarness(['indeterminate', 'live', 'indeterminate', 'live']);
      for (let run = 0; run < 2; run++) {
        const context = createContext();
        context.storage = harness.storage;
        const execution = harness.step.execute(context);
        await jest.runAllTimersAsync();
        const result = await execution;
        expect(result.success).toBe(true);
        expect(context.record?.orgId).toBe(harness.record.orgId);
      }
      expect(createOrg).not.toHaveBeenCalled();
    });

    it('maxRetries 0: the only attempt is final, so an unverified org is replaced immediately', async () => {
      const harness = createRealManagerHarness(['indeterminate', 'live']);
      const freshRecord: PreviewOrgRecord = { ...harness.record, orgId: '00Dprv999999999AAA', recordId: 'a00recNEW' };
      (createOrg as jest.MockedFunction<typeof createOrg>).mockImplementation(async () => {
        harness.records.push(freshRecord);
        return { record: freshRecord, accessToken: 'new-token' };
      });
      const step = new GetOrCreateOrgStep(harness.manager, { maxRetries: 0 });
      const execution = step.execute(harness.context);
      await jest.runAllTimersAsync();
      const result = await execution;

      expect(result.success).toBe(true);
      expect(createOrg).toHaveBeenCalledTimes(1);
      expect(harness.records).toEqual([freshRecord]);
    });

    it('does NOT retry on ineligible error — fails after one attempt with a clean UI message', async () => {
      const serverMsg = 'Preview functionality is only available for Hyperforce sandboxes';
      const getOrCreatePreviewOrg = jest.fn().mockRejectedValue(new PreviewOrgIneligibleError(serverMsg));
      const orgManager = { getOrCreatePreviewOrg } as unknown as OrgManager;
      const step = new GetOrCreateOrgStep(orgManager);
      const context = createContext();

      const execution = step.execute(context);
      await jest.runAllTimersAsync();
      const result = await execution;

      expect(result.success).toBe(false);
      // Only ONE attempt — ineligibility is non-retryable.
      expect(getOrCreatePreviewOrg).toHaveBeenCalledTimes(1);
      // The server message rides on the result verbatim (no JSON dump); it becomes
      // the engine's `reason`. The step does not toast (surfacing is centralized).
      expect(result.message).toContain(serverMsg);
      expect(context.uiService.showError).not.toHaveBeenCalled();
      // A preview-org lifecycle failure is NOT a user-code error an agent can
      // repair, so it never sets `fixable` — that keeps the host's "Fix with
      // Vibes" affordance off for non-deploy failures.
      expect(result.fixable).toBeUndefined();
    });

    it('fails after maxRetries+1 attempts when persistently unavailable, with a friendly message', async () => {
      const getOrCreatePreviewOrg = jest
        .fn()
        .mockRejectedValue(new PreviewOrgTemporarilyUnavailableError('still busy'));
      const orgManager = { getOrCreatePreviewOrg } as unknown as OrgManager;
      const step = new GetOrCreateOrgStep(orgManager);
      const context = createContext();

      const execution = step.execute(context);
      await jest.runAllTimersAsync();
      const result = await execution;

      expect(result.success).toBe(false);
      // maxRetries=1 → 1 initial + 1 retry = 2 attempts.
      expect(getOrCreatePreviewOrg).toHaveBeenCalledTimes(2);
      // The friendly-message rewrite still shapes the returned error's message
      // (which becomes the engine's `reason`); it just no longer toasts here.
      expect(result.message).toContain('Preview is temporarily unavailable, please try again in a few minutes');
      expect(context.uiService.showError).not.toHaveBeenCalled();
    });
  });
});

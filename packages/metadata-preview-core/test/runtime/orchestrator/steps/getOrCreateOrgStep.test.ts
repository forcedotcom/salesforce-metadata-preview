import { Connection } from '@salesforce/core';
import { IUIService } from '../../../../src/sdk/uiService';
import { IPreviewStorage, PreviewOrgRecord } from '../../../../src/sdk/previewStorage';
import { IProjectFiles } from '../../../../src/sdk/projectFiles';
import { GetOrCreateOrgStep } from '../../../../src/runtime/orchestrator/steps/getOrCreateOrg/getOrCreateOrgStep';
import { SetupContext } from '../../../../src/runtime/orchestrator/contracts/setupContext';
import { OrgManager } from '../../../../src/runtime/orgManager/orgManager';
import { PreviewOrgTemporarilyUnavailableError, PreviewOrgIneligibleError } from '../../../../src/sdk/previewOrgErrors';
import { PREVIEW_ORG_POLL_TIMEOUT_MS } from '../../../../src/runtime/orchestrator/contracts/setupStepConfig';
import { createStubLogger } from '../../../helpers/loggerTestUtils';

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

  // R7: the inner create-poll may legitimately run up to PREVIEW_ORG_POLL_TIMEOUT_MS
  // (now > the 3-min default step timeout). The per-step timeout must therefore
  // exceed the poll timeout PLUS the 60s retry backoff, so the outer Promise.race
  // does not abort — nor does the one retry fire — while a single create+poll is
  // still legitimately waiting for the best-effort token.
  it('R7: configures a per-step timeout >= poll timeout + the 60s retry budget', () => {
    const step = new GetOrCreateOrgStep({} as OrgManager);
    // `config` is protected; read it for this timing-reconciliation assertion.
    const config = (step as unknown as { config: { timeout?: number; retryDelayMs?: number } }).config;
    expect(config.timeout).toBeGreaterThanOrEqual(PREVIEW_ORG_POLL_TIMEOUT_MS + (config.retryDelayMs ?? 0));
    // And strictly greater than the poll timeout alone, so a single poll that runs
    // to its own deadline cannot be aborted first by the step timeout.
    expect(config.timeout).toBeGreaterThan(PREVIEW_ORG_POLL_TIMEOUT_MS);
  });

  it('R7: still lets an explicit caller-supplied timeout override the default', () => {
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

  it('returns failure and shows UI error when no org selected', async () => {
    const orgManager = {
      getOrCreatePreviewOrg: jest.fn(async () => undefined)
    } as unknown as OrgManager;
    const step = new GetOrCreateOrgStep(orgManager);
    const context = createContext();

    const result = await step.execute(context);

    expect(result.success).toBe(false);
    expect(result.message).toBe('No org selected for preview');
    expect(context.uiService.showError).toHaveBeenCalledWith('No org selected for preview');
  });

  describe('retry behavior', () => {
    beforeEach(() => {
      jest.useFakeTimers();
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
      // The server message is surfaced verbatim (via the base handler), no JSON dump.
      expect((context.uiService.showError as jest.Mock).mock.calls[0][0]).toContain(serverMsg);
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
      // Friendlier phrasing replaces the raw transient message.
      expect((context.uiService.showError as jest.Mock).mock.calls[0][0]).toContain(
        'Preview is temporarily unavailable, please try again in a few minutes'
      );
    });
  });
});

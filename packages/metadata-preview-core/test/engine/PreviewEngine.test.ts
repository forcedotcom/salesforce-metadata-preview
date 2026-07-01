import { Connection } from '@salesforce/core';
import { PreviewEngine } from '../../src/engine/PreviewEngine';
import { IUIService } from '../../src/sdk/uiService';
import { IPreviewStorage, PreviewOrgRecord } from '../../src/sdk/previewStorage';
import { IProjectFiles } from '../../src/sdk/projectFiles';
import { PreviewResult } from '../../src/sdk/previewResult';
import { OrgManager } from '../../src/runtime/orgManager/orgManager';
import { PreviewOrchestrator } from '../../src/runtime/orchestrator/previewOrchestrator';
import { PluginManager } from '../../src/runtime/pluginManager';
import { OrgUtilsImpl } from '../../src/runtime/utils/orgUtilsImpl';
import { PreviewOrgTemporarilyUnavailableError, PreviewOrgIneligibleError } from '../../src/sdk/previewOrgErrors';
import { createStubLogger } from '../helpers/loggerTestUtils';

jest.mock('../../src/runtime/orgManager/orgManager');
jest.mock('../../src/runtime/orchestrator/previewOrchestrator');
jest.mock('../../src/runtime/pluginManager');
jest.mock('../../src/runtime/utils/orgUtilsImpl');

const MockedOrgManager = OrgManager as jest.MockedClass<typeof OrgManager>;
const MockedOrchestrator = PreviewOrchestrator as jest.MockedClass<typeof PreviewOrchestrator>;
const MockedPluginManager = PluginManager as jest.MockedClass<typeof PluginManager>;
const MockedOrgUtilsImpl = OrgUtilsImpl as jest.MockedClass<typeof OrgUtilsImpl>;

describe('PreviewEngine', () => {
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

  const createUI = (): IUIService & { reportStage: jest.Mock } => ({
    showError: jest.fn(),
    showWarning: jest.fn(),
    showInfo: jest.fn(),
    withProgress: jest.fn(async <T>(_t: string, fn: () => Promise<T>) => fn()),
    reportStage: jest.fn()
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('threads the supplied logger as instance state into the runtime (no global slot)', () => {
    const logger = createStubLogger();

    new PreviewEngine({
      storage: createStorage(),
      projectFiles: createProjectFiles(),
      getSourceConnection: async () => ({}) as Connection,
      logger,
      ui: createUI()
    });

    // The engine threads its logger into PluginManager / OrgManager /
    // PreviewOrchestrator exactly as it threads IUIService — by constructor
    // argument, not a process-global slot.
    expect(MockedPluginManager).toHaveBeenCalledWith(expect.anything(), logger);
    expect(MockedOrgManager).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      logger,
      undefined
    );
    expect(MockedOrchestrator).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.anything(), logger);
  });

  it('falls back to a console-backed logger when none is supplied', () => {
    new PreviewEngine({
      storage: createStorage(),
      projectFiles: createProjectFiles(),
      getSourceConnection: async () => ({}) as Connection
    });

    // A defined logger is still threaded into the runtime — the console
    // fallback — so downstream components always receive an ILogger.
    const orgManagerLogger = MockedOrgManager.mock.calls[0][3];
    expect(orgManagerLogger).toBeDefined();
    expect(typeof orgManagerLogger.info).toBe('function');
  });

  it('multi-tenant isolation: two engines route to their own loggers, no cross-talk', () => {
    const loggerA = createStubLogger();
    const loggerB = createStubLogger();

    const baseCtx = {
      storage: createStorage(),
      projectFiles: createProjectFiles(),
      getSourceConnection: async () => ({}) as Connection,
      ui: createUI()
    };

    new PreviewEngine({ ...baseCtx, logger: loggerA });
    new PreviewEngine({ ...baseCtx, logger: loggerB });

    // Each engine hands its OWN logger to the runtime; constructing B must not
    // affect the logger A threaded in (no shared/global logger slot).
    const orgManagerLoggers = MockedOrgManager.mock.calls.map(call => call[3]);
    expect(orgManagerLoggers).toHaveLength(2);
    expect(orgManagerLoggers[0]).toBe(loggerA);
    expect(orgManagerLoggers[1]).toBe(loggerB);
    expect(orgManagerLoggers[0]).not.toBe(orgManagerLoggers[1]);

    const pluginManagerLoggers = MockedPluginManager.mock.calls.map(call => call[1]);
    expect(pluginManagerLoggers[0]).toBe(loggerA);
    expect(pluginManagerLoggers[1]).toBe(loggerB);
  });

  it('findPlugin delegates to the underlying PluginManager', () => {
    const findPluginForFile = jest.fn().mockReturnValue({ metadata: { id: 'p' } });
    MockedPluginManager.prototype.findPluginForFile = findPluginForFile;

    const engine = new PreviewEngine({
      storage: createStorage(),
      projectFiles: createProjectFiles(),
      getSourceConnection: async () => ({}) as Connection
    });

    const plugin = engine.findPlugin('/path/to/file.cls');
    expect(plugin).toEqual({ metadata: { id: 'p' } });
    expect(findPluginForFile).toHaveBeenCalledWith('/path/to/file.cls');
  });

  it('preview returns {status: "no-plugin"} and surfaces error when no plugin matches', async () => {
    MockedPluginManager.prototype.findPluginForFile = jest.fn().mockReturnValue(undefined);
    const ui = createUI();
    const engine = new PreviewEngine({
      storage: createStorage(),
      projectFiles: createProjectFiles(),
      getSourceConnection: async () => ({}) as Connection,
      ui
    });

    const result = await engine.preview({ filePath: '/no-plugin-file.txt' });
    expect(result).toEqual({ status: 'no-plugin' });
    expect(ui.showError).toHaveBeenCalledWith('No preview plugin handles this file');
  });

  it('preview returns {status: "failed", reason: "org-setup-failed"} when org setup fails with no captured error', async () => {
    const plugin = {
      metadata: { id: 'p', assignPermsets: false },
      getMetadataUIURL: jest.fn()
    } as any;
    MockedPluginManager.prototype.findPluginForFile = jest.fn().mockReturnValue(plugin);
    // ok:false with no error (e.g. setup completed without a connection/record).
    MockedOrchestrator.prototype.setupPreviewOrg = jest.fn().mockResolvedValue({ ok: false });

    const engine = new PreviewEngine({
      storage: createStorage(),
      projectFiles: createProjectFiles(),
      getSourceConnection: async () => ({}) as Connection,
      ui: createUI()
    });

    const result = await engine.preview({ filePath: '/foo.cls' });
    expect(result).toEqual({ status: 'failed', reason: 'org-setup-failed' });
    expect(plugin.getMetadataUIURL).not.toHaveBeenCalled();
  });

  it('preview threads a typed PreviewOrgError out of org setup so the host can route on code/retryable', async () => {
    const plugin = {
      metadata: { id: 'p', assignPermsets: false },
      getMetadataUIURL: jest.fn()
    } as any;
    MockedPluginManager.prototype.findPluginForFile = jest.fn().mockReturnValue(plugin);
    // A failing step captured a typed temporarily-unavailable error. The engine
    // must surface its code/retryable, NOT flatten to 'org-setup-failed'.
    const typed = new PreviewOrgTemporarilyUnavailableError('Preview is temporarily unavailable', {
      errorCode: 'TEMPORARILY_UNAVAILABLE'
    });
    MockedOrchestrator.prototype.setupPreviewOrg = jest.fn().mockResolvedValue({ ok: false, error: typed });

    const engine = new PreviewEngine({
      storage: createStorage(),
      projectFiles: createProjectFiles(),
      getSourceConnection: async () => ({}) as Connection,
      ui: createUI()
    });

    const result = await engine.preview({ filePath: '/foo.cls' });
    expect(result).toEqual({
      status: 'failed',
      reason: 'Preview is temporarily unavailable',
      code: 'PREVIEW_ORG_TEMPORARILY_UNAVAILABLE',
      retryable: true,
      errorCode: 'TEMPORARILY_UNAVAILABLE'
    });
    // No `cause` on this typed error → `detail` is left undefined (the host then
    // omits the collapsible stack-trace section).
    expect((result as Extract<PreviewResult, { status: 'failed' }>).detail).toBeUndefined();
    expect(plugin.getMetadataUIURL).not.toHaveBeenCalled();
  });

  it('populates `detail` from a typed error cause (stack, else message) so the host can show a stack trace', async () => {
    const plugin = {
      metadata: { id: 'p', assignPermsets: false },
      getMetadataUIURL: jest.fn()
    } as any;
    MockedPluginManager.prototype.findPluginForFile = jest.fn().mockReturnValue(plugin);
    // A typed error WITH an Error cause (e.g. ineligible wrapping the jsforce
    // error). `detail` lifts the cause's stack.
    const cause = new Error('boom');
    cause.stack = 'Error: boom\n    at somewhere';
    const typed = new PreviewOrgIneligibleError('Preview Org unavailable for this sandbox', { cause });
    MockedOrchestrator.prototype.setupPreviewOrg = jest.fn().mockResolvedValue({ ok: false, error: typed });

    const engine = new PreviewEngine({
      storage: createStorage(),
      projectFiles: createProjectFiles(),
      getSourceConnection: async () => ({}) as Connection,
      ui: createUI()
    });

    const result = (await engine.preview({ filePath: '/foo.cls' })) as Extract<PreviewResult, { status: 'failed' }>;
    expect(result.code).toBe('PREVIEW_ORG_INELIGIBLE');
    expect(result.detail).toBe('Error: boom\n    at somewhere');
  });

  it('falls back to the cause message for `detail` when the cause carries no stack', async () => {
    const plugin = {
      metadata: { id: 'p', assignPermsets: false },
      getMetadataUIURL: jest.fn()
    } as any;
    MockedPluginManager.prototype.findPluginForFile = jest.fn().mockReturnValue(plugin);
    const cause = new Error('no-stack cause');
    // A stackless Error (some hosts/environments produce these) still yields a
    // meaningful `detail` via the message fallback.
    delete (cause as { stack?: string }).stack;
    const typed = new PreviewOrgIneligibleError('Preview Org unavailable for this sandbox', { cause });
    MockedOrchestrator.prototype.setupPreviewOrg = jest.fn().mockResolvedValue({ ok: false, error: typed });

    const engine = new PreviewEngine({
      storage: createStorage(),
      projectFiles: createProjectFiles(),
      getSourceConnection: async () => ({}) as Connection,
      ui: createUI()
    });

    const result = (await engine.preview({ filePath: '/foo.cls' })) as Extract<PreviewResult, { status: 'failed' }>;
    expect(result.detail).toBe('no-stack cause');
  });

  it('preview happy path returns {status: "ok", frontdoorUrl} after orchestrator setup', async () => {
    const plugin = {
      metadata: { id: 'p', assignPermsets: true },
      getMetadataUIURL: jest.fn().mockResolvedValue('/lightning/setup/foo')
    } as any;
    MockedPluginManager.prototype.findPluginForFile = jest.fn().mockReturnValue(plugin);

    const connection = {} as Connection;
    const record: PreviewOrgRecord = {
      orgId: 'org',
      username: 'u',
      recordId: 'rec',
      instanceUrl: 'i'
    };
    const reportFinal = jest.fn();
    const setupSpy = jest
      .fn()
      .mockResolvedValue({ ok: true, handle: { connection, record, stagePlanner: { reportFinal } } });
    MockedOrchestrator.prototype.setupPreviewOrg = setupSpy;

    const getFrontdoorUrl = jest.fn().mockResolvedValue('https://example.salesforce.com/secur/frontdoor.jsp');
    MockedOrgUtilsImpl.prototype.getFrontdoorUrl = getFrontdoorUrl;

    const engine = new PreviewEngine({
      storage: createStorage(),
      projectFiles: createProjectFiles(),
      getSourceConnection: async () => ({}) as Connection,
      ui: createUI()
    });

    const result = await engine.preview({ filePath: '/foo.cls' });
    expect(setupSpy).toHaveBeenCalledWith(true);
    // The final dynamic stage is emitted before grabbing the metadata URL.
    expect(reportFinal).toHaveBeenCalledTimes(1);
    expect(plugin.getMetadataUIURL).toHaveBeenCalledWith(expect.any(OrgUtilsImpl), '/foo.cls');
    expect(getFrontdoorUrl).toHaveBeenCalledWith('/lightning/setup/foo');
    expect(result).toEqual({
      status: 'ok',
      frontdoorUrl: 'https://example.salesforce.com/secur/frontdoor.jsp'
    });
  });

  it('emits the final stage with the planner-computed (index, total) for a cold M=4 preview', async () => {
    const plugin = {
      metadata: { id: 'p', assignPermsets: true },
      getMetadataUIURL: jest.fn().mockResolvedValue('/lightning/setup/foo')
    } as any;
    MockedPluginManager.prototype.findPluginForFile = jest.fn().mockReturnValue(plugin);

    const connection = {} as Connection;
    const record: PreviewOrgRecord = { orgId: 'org', username: 'u', recordId: 'rec', instanceUrl: 'i' };

    // A real StagePlanner threaded out of setup; a cold create org with permsets
    // builds an M=4 plan, so the final stage reports { index: 4, total: 4 }.
    const ui = createUI();
    const { StagePlanner } = require('../../src/runtime/orchestrator/stagePlanner');
    const stagePlanner = new StagePlanner(ui, true);
    stagePlanner.onOrgResolved({ isReuse: false, record: undefined });

    MockedOrchestrator.prototype.setupPreviewOrg = jest
      .fn()
      .mockResolvedValue({ ok: true, handle: { connection, record, stagePlanner } });
    MockedOrgUtilsImpl.prototype.getFrontdoorUrl = jest.fn().mockResolvedValue('https://x/secur/frontdoor.jsp');

    const engine = new PreviewEngine({
      storage: createStorage(),
      projectFiles: createProjectFiles(),
      getSourceConnection: async () => ({}) as Connection,
      ui
    });

    await engine.preview({ filePath: '/foo.cls' });

    expect(ui.reportStage).toHaveBeenLastCalledWith({
      index: 4,
      total: 4,
      label: 'Grabbing the metadata URL'
    });
  });

  it('preview returns {status: "failed", reason: <Error.message>} when a pipeline step throws', async () => {
    const plugin = {
      metadata: { id: 'p', assignPermsets: false },
      getMetadataUIURL: jest.fn().mockRejectedValue(new Error('plugin blew up'))
    } as any;
    MockedPluginManager.prototype.findPluginForFile = jest.fn().mockReturnValue(plugin);

    const connection = {} as Connection;
    const record: PreviewOrgRecord = {
      orgId: 'org',
      username: 'u',
      recordId: 'rec',
      instanceUrl: 'i'
    };
    MockedOrchestrator.prototype.setupPreviewOrg = jest
      .fn()
      .mockResolvedValue({ ok: true, handle: { connection, record, stagePlanner: { reportFinal: jest.fn() } } });

    const ui = createUI();
    const engine = new PreviewEngine({
      storage: createStorage(),
      projectFiles: createProjectFiles(),
      getSourceConnection: async () => ({}) as Connection,
      ui
    });

    const result = await engine.preview({ filePath: '/foo.cls' });
    expect(result).toEqual({ status: 'failed', reason: 'plugin blew up' });
    // A generic (non-PreviewOrg) error never populates `detail` — we do not
    // expose a raw top-level JS stack.
    expect((result as Extract<PreviewResult, { status: 'failed' }>).detail).toBeUndefined();
    expect(ui.showError).toHaveBeenCalledWith('Preview failed: plugin blew up');
  });

  it('preview maps non-Error throws to {status: "failed", reason: <stringified>}', async () => {
    const plugin = {
      metadata: { id: 'p', assignPermsets: false },
      // Throw a non-Error value to exercise the String(error) branch.
      getMetadataUIURL: jest.fn().mockImplementation(async () => {
        throw 'something weird';
      })
    } as any;
    MockedPluginManager.prototype.findPluginForFile = jest.fn().mockReturnValue(plugin);

    const connection = {} as Connection;
    const record: PreviewOrgRecord = {
      orgId: 'org',
      username: 'u',
      recordId: 'rec',
      instanceUrl: 'i'
    };
    MockedOrchestrator.prototype.setupPreviewOrg = jest
      .fn()
      .mockResolvedValue({ ok: true, handle: { connection, record, stagePlanner: { reportFinal: jest.fn() } } });

    const ui = createUI();
    const engine = new PreviewEngine({
      storage: createStorage(),
      projectFiles: createProjectFiles(),
      getSourceConnection: async () => ({}) as Connection,
      ui
    });

    const result = await engine.preview({ filePath: '/foo.cls' });
    expect(result).toEqual({ status: 'failed', reason: 'something weird' });
    expect(ui.showError).toHaveBeenCalledWith('Preview failed: something weird');
  });

  it('markDirty delegates to OrgManager.markPreviewOrgDirty', async () => {
    const markPreviewOrgDirty = jest.fn().mockResolvedValue(undefined);
    MockedOrgManager.prototype.markPreviewOrgDirty = markPreviewOrgDirty;

    const engine = new PreviewEngine({
      storage: createStorage(),
      projectFiles: createProjectFiles(),
      getSourceConnection: async () => ({}) as Connection
    });

    await engine.markDirty();
    expect(markPreviewOrgDirty).toHaveBeenCalled();
  });

  it('deleteAll delegates to OrgManager.deleteAllPreviewOrgs', async () => {
    const deleteAllPreviewOrgs = jest.fn().mockResolvedValue(undefined);
    MockedOrgManager.prototype.deleteAllPreviewOrgs = deleteAllPreviewOrgs;

    const engine = new PreviewEngine({
      storage: createStorage(),
      projectFiles: createProjectFiles(),
      getSourceConnection: async () => ({}) as Connection
    });

    await engine.deleteAll();
    expect(deleteAllPreviewOrgs).toHaveBeenCalled();
  });
});

import { Connection } from '@salesforce/core';
import { PreviewEngine } from '../../src/engine/PreviewEngine';
import { IUIService } from '../../src/sdk/uiService';
import { IPreviewStorage, PreviewOrgRecord } from '../../src/sdk/previewStorage';
import { IProjectFiles } from '../../src/sdk/projectFiles';
import { OrgManager } from '../../src/runtime/orgManager/orgManager';
import { PreviewOrchestrator } from '../../src/runtime/orchestrator/previewOrchestrator';
import { PluginManager } from '../../src/runtime/pluginManager';
import { OrgUtilsImpl } from '../../src/runtime/utils/orgUtilsImpl';
import { PreviewOrgTemporarilyUnavailableError } from '../../src/sdk/previewOrgErrors';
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

  const createUI = (): IUIService => ({
    showError: jest.fn(),
    showWarning: jest.fn(),
    showInfo: jest.fn(),
    withProgress: jest.fn(async <T>(_t: string, fn: () => Promise<T>) => fn())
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
    expect(MockedOrgManager).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.anything(), logger);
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

    // Construct engine A, then engine B. Pre-de-globalization, constructing B
    // would overwrite the process-global slot and redirect A's logging.
    new PreviewEngine({ ...baseCtx, logger: loggerA });
    new PreviewEngine({ ...baseCtx, logger: loggerB });

    // Each engine handed its OWN logger to the runtime; building B did not
    // replace the logger A threaded in.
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
    expect(plugin.getMetadataUIURL).not.toHaveBeenCalled();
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
      accessToken: 't',
      instanceUrl: 'i'
    };
    const setupSpy = jest.fn().mockResolvedValue({ ok: true, handle: { connection, record } });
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
    expect(plugin.getMetadataUIURL).toHaveBeenCalledWith(expect.any(OrgUtilsImpl), '/foo.cls');
    expect(getFrontdoorUrl).toHaveBeenCalledWith('/lightning/setup/foo');
    expect(result).toEqual({
      status: 'ok',
      frontdoorUrl: 'https://example.salesforce.com/secur/frontdoor.jsp'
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
      accessToken: 't',
      instanceUrl: 'i'
    };
    MockedOrchestrator.prototype.setupPreviewOrg = jest
      .fn()
      .mockResolvedValue({ ok: true, handle: { connection, record } });

    const ui = createUI();
    const engine = new PreviewEngine({
      storage: createStorage(),
      projectFiles: createProjectFiles(),
      getSourceConnection: async () => ({}) as Connection,
      ui
    });

    const result = await engine.preview({ filePath: '/foo.cls' });
    expect(result).toEqual({ status: 'failed', reason: 'plugin blew up' });
    expect(ui.showError).toHaveBeenCalledWith('Preview failed: plugin blew up');
  });

  it('preview maps non-Error throws to {status: "failed", reason: <stringified>}', async () => {
    const plugin = {
      metadata: { id: 'p', assignPermsets: false },
      // Throw a non-Error value to exercise the String(error) branch.
      getMetadataUIURL: jest.fn().mockImplementation(async () => {
        // eslint-disable-next-line @typescript-eslint/no-throw-literal
        throw 'something weird';
      })
    } as any;
    MockedPluginManager.prototype.findPluginForFile = jest.fn().mockReturnValue(plugin);

    const connection = {} as Connection;
    const record: PreviewOrgRecord = {
      orgId: 'org',
      username: 'u',
      recordId: 'rec',
      accessToken: 't',
      instanceUrl: 'i'
    };
    MockedOrchestrator.prototype.setupPreviewOrg = jest
      .fn()
      .mockResolvedValue({ ok: true, handle: { connection, record } });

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

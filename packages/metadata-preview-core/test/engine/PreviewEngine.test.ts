import { Connection } from '@salesforce/core';
import { PreviewEngine } from '../../src/engine/PreviewEngine';
import { IUIService } from '../../src/sdk/uiService';
import { IPreviewStorage, PreviewOrgRecord } from '../../src/sdk/previewStorage';
import { IProjectFiles } from '../../src/sdk/projectFiles';
import { PreviewResult } from '../../src/sdk/previewResult';
import { OrgManager } from '../../src/runtime/orgManager/orgManager';
import { PreviewOrchestrator } from '../../src/runtime/orchestrator/previewOrchestrator';
import { StepName } from '../../src/runtime/orchestrator/steps/stepNameEnum';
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
    listPermissionSets: jest.fn(async () => []),
    readFile: jest.fn(async () => '<CustomApplication></CustomApplication>')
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
    // The 5th arg is the telemetry sink (a NoOpTelemetry here, since none was
    // supplied) — threaded by constructor argument like the logger.
    expect(MockedOrchestrator).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      logger,
      expect.anything()
    );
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
    expect(ui.showError).toHaveBeenCalledTimes(1);
  });

  it('preview returns {status: "failed", reason: "org-setup-failed"} when org setup fails with no captured error', async () => {
    const plugin = {
      metadata: { id: 'p', assignPermsets: false },
      getMetadataUIURL: jest.fn()
    } as any;
    MockedPluginManager.prototype.findPluginForFile = jest.fn().mockReturnValue(plugin);
    // Engine backstop: a reasonless ok:false (the real orchestrator no longer
    // emits one, but the engine still defends against it) falls back to the
    // 'org-setup-failed' sentinel.
    MockedOrchestrator.prototype.setupPreviewOrg = jest.fn().mockResolvedValue({ ok: false });

    const ui = createUI();
    const engine = new PreviewEngine({
      storage: createStorage(),
      projectFiles: createProjectFiles(),
      getSourceConnection: async () => ({}) as Connection,
      ui
    });

    const result = await engine.preview({ filePath: '/foo.cls' });
    expect(result).toEqual({ status: 'failed', reason: 'org-setup-failed' });
    expect(plugin.getMetadataUIURL).not.toHaveBeenCalled();
    // Even the sentinel backstop is surfaced once on a web host (flag absent).
    expect(ui.showError).toHaveBeenCalledTimes(1);
    expect(ui.showError).toHaveBeenCalledWith('org-setup-failed');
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
    expect(result.detail).toEqual(['Error: boom\n    at somewhere']);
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
    expect(result.detail).toEqual(['no-stack cause']);
  });

  it('lifts orchestrator detail and fixable into a deploy failure result', async () => {
    const plugin = {
      metadata: { id: 'p', assignPermsets: false },
      getMetadataUIURL: jest.fn()
    } as any;
    MockedPluginManager.prototype.findPluginForFile = jest.fn().mockReturnValue(plugin);
    // A deploy failure carries a formatted summary as `detail` and `fixable`.
    MockedOrchestrator.prototype.setupPreviewOrg = jest.fn().mockResolvedValue({
      ok: false,
      error: { response: { success: false } },
      reason: 'Deployment failed. Preview will not be opened.',
      detail: ['MyClass.cls: Unexpected token (42:0)'],
      fixable: true
    });

    const engine = new PreviewEngine({
      storage: createStorage(),
      projectFiles: createProjectFiles(),
      getSourceConnection: async () => ({}) as Connection,
      ui: createUI()
    });

    const result = (await engine.preview({ filePath: '/foo.cls' })) as Extract<PreviewResult, { status: 'failed' }>;
    expect(result.detail).toEqual(['MyClass.cls: Unexpected token (42:0)']);
    expect(result.fixable).toBe(true);
  });

  it('lifts orchestrator org IDs onto a failure that got past org creation (deploy failure)', async () => {
    const plugin = {
      metadata: { id: 'p', assignPermsets: false },
      getMetadataUIURL: jest.fn()
    } as any;
    MockedPluginManager.prototype.findPluginForFile = jest.fn().mockReturnValue(plugin);
    // A deploy failure: the org was provisioned, so the orchestrator carries the
    // org IDs out; the engine lifts them onto the failed result so a host can
    // stamp them on outcome telemetry.
    MockedOrchestrator.prototype.setupPreviewOrg = jest.fn().mockResolvedValue({
      ok: false,
      error: { response: { success: false } },
      reason: 'Deployment failed. Preview will not be opened.',
      sourceOrgId: 'sandbox18',
      orgId: 'previewOrg18'
    });

    const engine = new PreviewEngine({
      storage: createStorage(),
      projectFiles: createProjectFiles(),
      getSourceConnection: async () => ({}) as Connection,
      ui: createUI()
    });

    const result = (await engine.preview({ filePath: '/foo.cls' })) as Extract<PreviewResult, { status: 'failed' }>;
    expect(result.sourceOrgId).toBe('sandbox18');
    expect(result.orgId).toBe('previewOrg18');
  });

  it('lifts sourceOrgId (but not orgId) onto a PRE-org failure once the source org resolved', async () => {
    const plugin = {
      metadata: { id: 'p', assignPermsets: false },
      getMetadataUIURL: jest.fn()
    } as any;
    MockedPluginManager.prototype.findPluginForFile = jest.fn().mockReturnValue(plugin);
    // The source org resolved but org creation then failed before a preview org
    // existed: the orchestrator carries sourceOrgId (from context.sourceOrgId) with
    // no orgId. The engine must lift sourceOrgId onto the failed result and leave
    // orgId undefined so support can still correlate the failed run to its sandbox.
    MockedOrchestrator.prototype.setupPreviewOrg = jest.fn().mockResolvedValue({
      ok: false,
      reason: 'creation rejected',
      sourceOrgId: 'sandbox18'
    });

    const engine = new PreviewEngine({
      storage: createStorage(),
      projectFiles: createProjectFiles(),
      getSourceConnection: async () => ({}) as Connection,
      ui: createUI()
    });

    const result = (await engine.preview({ filePath: '/foo.cls' })) as Extract<PreviewResult, { status: 'failed' }>;
    expect(result.sourceOrgId).toBe('sandbox18');
    expect(result.orgId).toBeUndefined();
  });

  it('leaves org IDs unset on a failure that never provisioned an org', async () => {
    const plugin = {
      metadata: { id: 'p', assignPermsets: false },
      getMetadataUIURL: jest.fn()
    } as any;
    MockedPluginManager.prototype.findPluginForFile = jest.fn().mockReturnValue(plugin);
    // An early org-creation failure: no record, so the orchestrator carries no
    // org IDs and the failed result leaves them undefined.
    MockedOrchestrator.prototype.setupPreviewOrg = jest.fn().mockResolvedValue({ ok: false, reason: 'no org' });

    const engine = new PreviewEngine({
      storage: createStorage(),
      projectFiles: createProjectFiles(),
      getSourceConnection: async () => ({}) as Connection,
      ui: createUI()
    });

    const result = (await engine.preview({ filePath: '/foo.cls' })) as Extract<PreviewResult, { status: 'failed' }>;
    expect(result.sourceOrgId).toBeUndefined();
    expect(result.orgId).toBeUndefined();
  });

  it('lifts orchestrator detail but leaves fixable unset for a non-deploy failure', async () => {
    const plugin = {
      metadata: { id: 'p', assignPermsets: false },
      getMetadataUIURL: jest.fn()
    } as any;
    MockedPluginManager.prototype.findPluginForFile = jest.fn().mockReturnValue(plugin);
    // A non-deploy failure whose captured error is not a typed PreviewOrgError
    // still carries `detail` from the orchestrator, but never sets `fixable` —
    // this keeps the host's "Fix with Vibes" button off for it.
    MockedOrchestrator.prototype.setupPreviewOrg = jest.fn().mockResolvedValue({
      ok: false,
      reason: 'Org creation failed',
      detail: ['some lifecycle diagnostic']
    });

    const engine = new PreviewEngine({
      storage: createStorage(),
      projectFiles: createProjectFiles(),
      getSourceConnection: async () => ({}) as Connection,
      ui: createUI()
    });

    const result = (await engine.preview({ filePath: '/foo.cls' })) as Extract<PreviewResult, { status: 'failed' }>;
    expect(result.detail).toEqual(['some lifecycle diagnostic']);
    expect(result.fixable).toBeUndefined();
  });

  it('prefers a typed error cause for detail over orchestrator detail, and threads fixable', async () => {
    const plugin = {
      metadata: { id: 'p', assignPermsets: false },
      getMetadataUIURL: jest.fn()
    } as any;
    MockedPluginManager.prototype.findPluginForFile = jest.fn().mockReturnValue(plugin);
    const cause = new Error('boom');
    cause.stack = 'Error: boom\n    at somewhere';
    const typed = new PreviewOrgIneligibleError('Preview Org unavailable for this sandbox', { cause });
    // Even when the orchestrator supplies its own detail + fixable, the typed
    // error's cause stack wins for `detail`; `fixable` is threaded through.
    MockedOrchestrator.prototype.setupPreviewOrg = jest.fn().mockResolvedValue({
      ok: false,
      error: typed,
      detail: ['orchestrator detail (should be ignored)'],
      fixable: true
    });

    const engine = new PreviewEngine({
      storage: createStorage(),
      projectFiles: createProjectFiles(),
      getSourceConnection: async () => ({}) as Connection,
      ui: createUI()
    });

    const result = (await engine.preview({ filePath: '/foo.cls' })) as Extract<PreviewResult, { status: 'failed' }>;
    expect(result.detail).toEqual(['Error: boom\n    at somewhere']);
    expect(result.fixable).toBe(true);
  });

  it('preview opens the plugin URL as-is, without minting a frontdoor, when the plugin sets useFrontdoor: false', async () => {
    const siteUrl = 'https://x.my.site.com/site';
    const plugin = {
      metadata: { id: 'p', assignPermsets: false, useFrontdoor: false },
      getMetadataUIURL: jest.fn().mockResolvedValue(siteUrl)
    } as any;
    MockedPluginManager.prototype.findPluginForFile = jest.fn().mockReturnValue(plugin);
    MockedOrchestrator.prototype.setupPreviewOrg = jest.fn().mockResolvedValue({
      ok: true,
      handle: {
        connection: {} as Connection,
        record: { orgId: 'org', username: 'u', recordId: 'rec', instanceUrl: 'i' },
        stagePlanner: { reportFinal: jest.fn() }
      }
    });
    const getFrontdoorUrl = jest.fn();
    MockedOrgUtilsImpl.prototype.getFrontdoorUrl = getFrontdoorUrl;

    const engine = new PreviewEngine({
      storage: createStorage(),
      projectFiles: createProjectFiles(),
      getSourceConnection: async () => ({}) as Connection,
      ui: createUI()
    });

    const result = await engine.preview({ filePath: '/foo.site-meta.xml' });

    expect(getFrontdoorUrl).not.toHaveBeenCalled();
    expect(result).toEqual({ status: 'ok', frontdoorUrl: siteUrl, orgId: 'org' });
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
    // Wiring guard (W-23459810): the engine must thread the host's file-read
    // capability into the plugin as the 3rd arg, narrowed to just `readFile`.
    // If this regresses to a 2-arg call, customApp's UIBundle detection silently
    // gets `undefined` and every UIBundle app falls back to the broken URL.
    expect(plugin.getMetadataUIURL).toHaveBeenCalledWith(
      expect.any(OrgUtilsImpl),
      '/foo.cls',
      expect.objectContaining({ readFile: expect.any(Function) })
    );
    expect(getFrontdoorUrl).toHaveBeenCalledWith('/lightning/setup/foo');
    // The run's org id is surfaced on the ok result (for outcome telemetry);
    // `sourceOrgId` is absent here since the record carries none.
    expect(result).toEqual({
      status: 'ok',
      frontdoorUrl: 'https://example.salesforce.com/secur/frontdoor.jsp',
      orgId: 'org'
    });
  });

  it('surfaces BOTH sourceOrgId and orgId on an ok result when the record carries a source org', async () => {
    // The happy-path test above uses an orgId-only record, so it never exercises
    // the ok-path `sourceOrgId` lift. A preview minted from a known sandbox
    // source org carries a truthy `record.sourceOrgId`; the engine must surface
    // it on the ok result so the host can stamp it on preview.completed. Without
    // this, dropping the `sourceOrgId` line on the ok return would go uncaught.
    const plugin = {
      metadata: { id: 'p', assignPermsets: true },
      getMetadataUIURL: jest.fn().mockResolvedValue('/lightning/setup/foo')
    } as any;
    MockedPluginManager.prototype.findPluginForFile = jest.fn().mockReturnValue(plugin);

    const connection = {} as Connection;
    const record: PreviewOrgRecord = {
      orgId: 'previewOrg18',
      sourceOrgId: 'sandbox18',
      username: 'u',
      recordId: 'rec',
      instanceUrl: 'i'
    };
    MockedOrchestrator.prototype.setupPreviewOrg = jest
      .fn()
      .mockResolvedValue({ ok: true, handle: { connection, record, stagePlanner: { reportFinal: jest.fn() } } });
    MockedOrgUtilsImpl.prototype.getFrontdoorUrl = jest
      .fn()
      .mockResolvedValue('https://example.salesforce.com/secur/frontdoor.jsp');

    const engine = new PreviewEngine({
      storage: createStorage(),
      projectFiles: createProjectFiles(),
      getSourceConnection: async () => ({}) as Connection,
      ui: createUI()
    });

    const result = await engine.preview({ filePath: '/foo.cls' });
    expect(result).toEqual({
      status: 'ok',
      frontdoorUrl: 'https://example.salesforce.com/secur/frontdoor.jsp',
      sourceOrgId: 'sandbox18',
      orgId: 'previewOrg18'
    });
  });

  it('lifts BOTH org IDs onto a POST-provision failure (frontdoor mint throws after setup)', async () => {
    // Setup succeeds (the org is provisioned, so record carries both IDs), then
    // getFrontdoorUrl throws — landing in runPreview's catch. That catch is the
    // one failure path that used to lose both IDs even though the org exists; the
    // engine must still stamp them so a post-provision failure stays correlatable.
    const plugin = {
      metadata: { id: 'p', assignPermsets: false },
      getMetadataUIURL: jest.fn().mockResolvedValue('/lightning/setup/foo')
    } as any;
    MockedPluginManager.prototype.findPluginForFile = jest.fn().mockReturnValue(plugin);

    const connection = {} as Connection;
    const record: PreviewOrgRecord = {
      orgId: 'previewOrg18',
      sourceOrgId: 'sandbox18',
      username: 'u',
      recordId: 'rec',
      instanceUrl: 'i'
    };
    MockedOrchestrator.prototype.setupPreviewOrg = jest
      .fn()
      .mockResolvedValue({ ok: true, handle: { connection, record, stagePlanner: { reportFinal: jest.fn() } } });
    MockedOrgUtilsImpl.prototype.getFrontdoorUrl = jest.fn().mockRejectedValue(new Error('frontdoor mint failed'));

    const engine = new PreviewEngine({
      storage: createStorage(),
      projectFiles: createProjectFiles(),
      getSourceConnection: async () => ({}) as Connection,
      ui: createUI()
    });

    const result = (await engine.preview({ filePath: '/foo.cls' })) as Extract<PreviewResult, { status: 'failed' }>;
    expect(result.status).toBe('failed');
    expect(result.sourceOrgId).toBe('sandbox18');
    expect(result.orgId).toBe('previewOrg18');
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
      label: 'Finishing up and logging you in'
    });
  });

  it('preview returns {status: "failed", reason: <Error.message>} when a pipeline step throws', async () => {
    const thrown = new Error('plugin blew up');
    const plugin = {
      metadata: { id: 'p', assignPermsets: false },
      getMetadataUIURL: jest.fn().mockRejectedValue(thrown)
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
    const logger = createStubLogger();
    const engine = new PreviewEngine({
      storage: createStorage(),
      projectFiles: createProjectFiles(),
      getSourceConnection: async () => ({}) as Connection,
      ui,
      logger
    });

    const result = await engine.preview({ filePath: '/foo.cls' });
    // The throw happened AFTER a successful provision, so the failed result now
    // carries the run's `orgId` for telemetry (record has no `sourceOrgId`).
    expect(result).toEqual({ status: 'failed', reason: 'plugin blew up', orgId: 'org' });
    // A generic (non-PreviewOrg) error never populates `detail` — we do not
    // expose a raw top-level JS stack.
    expect((result as Extract<PreviewResult, { status: 'failed' }>).detail).toBeUndefined();
    // The engine surfaces the failure once, using the verbatim `reason` (no
    // "Preview failed:" prefix) — the host without rendersPreviewFailures toasts.
    expect(ui.showError).toHaveBeenCalledWith('plugin blew up');
    expect(ui.showError).toHaveBeenCalledTimes(1);
    // The catch path logs the original throwable before mapping, so a thrown
    // cause is never recorded nowhere.
    expect(logger.error).toHaveBeenCalledWith('Preview pipeline threw', thrown);
  });

  it('preview maps a non-Error throw to the fallback reason (never String(obj) → "[object Object]")', async () => {
    const plugin = {
      metadata: { id: 'p', assignPermsets: false },
      // Throw a non-Error value. toFailedResult now prefers the fallback reason
      // over String(error), so a non-Error can never surface as "[object Object]".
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
    // Stub logger: the catch path logs the (non-Error) throwable, so a real
    // console logger would leak the value to stderr during the test run.
    const engine = new PreviewEngine({
      storage: createStorage(),
      projectFiles: createProjectFiles(),
      getSourceConnection: async () => ({}) as Connection,
      ui,
      logger: createStubLogger()
    });

    // The catch path uses the default fallback ('Preview failed') for a non-Error
    // throw; the surfaced reason is human-usable, not the raw stringified value.
    const result = await engine.preview({ filePath: '/foo.cls' });
    // Post-provision throw, so the failed result carries the run's `orgId`.
    expect(result).toEqual({ status: 'failed', reason: 'Preview failed', orgId: 'org' });
    expect(ui.showError).toHaveBeenCalledWith('Preview failed');
  });

  describe('failure surfacing (rendersPreviewFailures capability + reason propagation)', () => {
    // A UI that advertises the in-panel capability (VS Code); the engine must NOT
    // toast failures through such a host.
    const createInPanelUI = (): IUIService & { reportStage: jest.Mock } => ({
      ...createUI(),
      rendersPreviewFailures: true
    });

    const okHandle = () => {
      const connection = {} as Connection;
      const record: PreviewOrgRecord = { orgId: 'org', username: 'u', recordId: 'rec', instanceUrl: 'i' };
      return { ok: true, handle: { connection, record, stagePlanner: { reportFinal: jest.fn() } } };
    };

    it('deploy-object failure: reason is the step message, NOT "[object Object]"', async () => {
      const plugin = { metadata: { id: 'p', assignPermsets: false }, getMetadataUIURL: jest.fn() } as any;
      MockedPluginManager.prototype.findPluginForFile = jest.fn().mockReturnValue(plugin);
      // The deploy step captures the raw deploy-response OBJECT as `error` and its
      // human message as `reason`. String(obj) would be "[object Object]"; the
      // engine must use the fallback `reason` instead.
      MockedOrchestrator.prototype.setupPreviewOrg = jest.fn().mockResolvedValue({
        ok: false,
        error: { response: { success: false } },
        reason: 'Deployment failed. Preview will not be opened.'
      });

      const ui = createUI();
      const engine = new PreviewEngine({
        storage: createStorage(),
        projectFiles: createProjectFiles(),
        getSourceConnection: async () => ({}) as Connection,
        ui
      });

      const result = await engine.preview({ filePath: '/foo.cls' });
      expect(result).toEqual({ status: 'failed', reason: 'Deployment failed. Preview will not be opened.' });
      expect((result as Extract<PreviewResult, { status: 'failed' }>).reason).not.toBe('[object Object]');
      // Flag absent → the failure is toasted (web-host guarantee), with the reason.
      expect(ui.showError).toHaveBeenCalledWith('Deployment failed. Preview will not be opened.');
    });

    it('no-org failure: reason is the real message, NOT the "org-setup-failed" sentinel', async () => {
      const plugin = { metadata: { id: 'p', assignPermsets: false }, getMetadataUIURL: jest.fn() } as any;
      MockedPluginManager.prototype.findPluginForFile = jest.fn().mockReturnValue(plugin);
      // The get-or-create step returns a failure with a human `reason` but no
      // captured error (there was no throwable). The engine must surface that
      // message, not fall back to the sentinel.
      MockedOrchestrator.prototype.setupPreviewOrg = jest
        .fn()
        .mockResolvedValue({ ok: false, reason: 'No org selected for preview' });

      const ui = createUI();
      const engine = new PreviewEngine({
        storage: createStorage(),
        projectFiles: createProjectFiles(),
        getSourceConnection: async () => ({}) as Connection,
        ui
      });

      const result = await engine.preview({ filePath: '/foo.cls' });
      expect(result).toEqual({ status: 'failed', reason: 'No org selected for preview' });
      expect((result as Extract<PreviewResult, { status: 'failed' }>).reason).not.toBe('org-setup-failed');
    });

    it('WEB-HOST GUARANTEE: with the flag ABSENT, a failed preview toasts exactly once', async () => {
      const plugin = {
        metadata: { id: 'p', assignPermsets: false },
        getMetadataUIURL: jest.fn().mockRejectedValue(new Error('kaboom'))
      } as any;
      MockedPluginManager.prototype.findPluginForFile = jest.fn().mockReturnValue(plugin);
      MockedOrchestrator.prototype.setupPreviewOrg = jest.fn().mockResolvedValue(okHandle());
      MockedOrgUtilsImpl.prototype.getFrontdoorUrl = jest.fn();

      const ui = createUI();
      expect(ui.rendersPreviewFailures).toBeUndefined();
      const engine = new PreviewEngine({
        storage: createStorage(),
        projectFiles: createProjectFiles(),
        getSourceConnection: async () => ({}) as Connection,
        ui,
        // Stub logger: the catch path logs the thrown error; keep it off stderr.
        logger: createStubLogger()
      });

      const result = await engine.preview({ filePath: '/foo.cls' });
      // Post-provision throw (getMetadataUIURL rejected after a successful setup),
      // so the failed result carries the provisioned org's `orgId` for telemetry.
      expect(result).toEqual({ status: 'failed', reason: 'kaboom', orgId: 'org' });
      expect(ui.showError).toHaveBeenCalledTimes(1);
      expect(ui.showError).toHaveBeenCalledWith('kaboom');
    });

    it('IN-PANEL HOST: with rendersPreviewFailures=true, a failed preview does NOT toast but returns the failed result', async () => {
      const plugin = {
        metadata: { id: 'p', assignPermsets: false },
        getMetadataUIURL: jest.fn().mockRejectedValue(new Error('kaboom'))
      } as any;
      MockedPluginManager.prototype.findPluginForFile = jest.fn().mockReturnValue(plugin);
      MockedOrchestrator.prototype.setupPreviewOrg = jest.fn().mockResolvedValue(okHandle());
      MockedOrgUtilsImpl.prototype.getFrontdoorUrl = jest.fn();

      const ui = createInPanelUI();
      const engine = new PreviewEngine({
        storage: createStorage(),
        projectFiles: createProjectFiles(),
        getSourceConnection: async () => ({}) as Connection,
        ui,
        // Stub logger: the catch path logs the thrown error; keep it off stderr.
        logger: createStubLogger()
      });

      const result = await engine.preview({ filePath: '/foo.cls' });
      // The result is still returned so the host can render its in-panel error…
      // Post-provision throw (getMetadataUIURL rejected after a successful setup),
      // so the failed result carries the provisioned org's `orgId` for telemetry.
      expect(result).toEqual({ status: 'failed', reason: 'kaboom', orgId: 'org' });
      // …but the engine does NOT toast (the host owns the failure surface).
      expect(ui.showError).not.toHaveBeenCalled();
    });

    it('IN-PANEL HOST: an org-setup failure also does NOT toast', async () => {
      const plugin = { metadata: { id: 'p', assignPermsets: false }, getMetadataUIURL: jest.fn() } as any;
      MockedPluginManager.prototype.findPluginForFile = jest.fn().mockReturnValue(plugin);
      MockedOrchestrator.prototype.setupPreviewOrg = jest
        .fn()
        .mockResolvedValue({ ok: false, reason: 'No org selected for preview' });

      const ui = createInPanelUI();
      const engine = new PreviewEngine({
        storage: createStorage(),
        projectFiles: createProjectFiles(),
        getSourceConnection: async () => ({}) as Connection,
        ui
      });

      const result = await engine.preview({ filePath: '/foo.cls' });
      expect(result).toEqual({ status: 'failed', reason: 'No org selected for preview' });
      expect(ui.showError).not.toHaveBeenCalled();
    });

    it('no-plugin ALWAYS toasts, regardless of rendersPreviewFailures (no in-panel equivalent)', async () => {
      MockedPluginManager.prototype.findPluginForFile = jest.fn().mockReturnValue(undefined);
      const ui = createInPanelUI();
      const engine = new PreviewEngine({
        storage: createStorage(),
        projectFiles: createProjectFiles(),
        getSourceConnection: async () => ({}) as Connection,
        ui
      });

      const result = await engine.preview({ filePath: '/no-plugin-file.txt' });
      expect(result).toEqual({ status: 'no-plugin' });
      // The no-plugin message is un-gated: it toasts even for an in-panel host.
      expect(ui.showError).toHaveBeenCalledWith('No preview plugin handles this file');
    });
  });

  describe('no-file (home-page) invocation', () => {
    const homePlugin = {
      metadata: { id: 'salesforce.home', assignPermsets: false },
      getMetadataUIURL: jest.fn().mockResolvedValue('/lightning/page/home')
    } as any;

    it('selects the home plugin BY ID (not findPlugin) and returns {status:"ok"} for the home frontdoor', async () => {
      const getPluginById = jest.fn().mockReturnValue(homePlugin);
      MockedPluginManager.prototype.getPluginById = getPluginById;
      const findPluginForFile = jest.fn();
      MockedPluginManager.prototype.findPluginForFile = findPluginForFile;

      const connection = {} as Connection;
      const record: PreviewOrgRecord = { orgId: 'org', username: 'u', recordId: 'rec', instanceUrl: 'i' };
      const reportFinal = jest.fn();
      MockedOrchestrator.prototype.setupPreviewOrg = jest
        .fn()
        .mockResolvedValue({ ok: true, handle: { connection, record, stagePlanner: { reportFinal } } });
      MockedOrgUtilsImpl.prototype.getFrontdoorUrl = jest
        .fn()
        .mockResolvedValue('https://x.salesforce.com/secur/frontdoor.jsp?retURL=/lightning/page/home');

      const engine = new PreviewEngine({
        storage: createStorage(),
        projectFiles: createProjectFiles(),
        getSourceConnection: async () => ({}) as Connection,
        ui: createUI()
      });

      const result = await engine.preview({});
      expect(getPluginById).toHaveBeenCalledWith('salesforce.home');
      // The home plugin is selected explicitly — never via glob matching.
      expect(findPluginForFile).not.toHaveBeenCalled();
      // The home plugin ignores its file argument; the engine passes ''.
      // The engine also threads the host readFile capability as the 3rd arg
      // (narrowed to `readFile`) at every getMetadataUIURL call site (W-23459810).
      expect(homePlugin.getMetadataUIURL).toHaveBeenCalledWith(
        expect.any(OrgUtilsImpl),
        '',
        expect.objectContaining({ readFile: expect.any(Function) })
      );
      expect(result).toEqual({
        status: 'ok',
        frontdoorUrl: 'https://x.salesforce.com/secur/frontdoor.jsp?retURL=/lightning/page/home',
        orgId: 'org'
      });
    });

    it('preview({filePath: undefined}) is equivalent to the no-file invocation', async () => {
      const getPluginById = jest.fn().mockReturnValue(homePlugin);
      MockedPluginManager.prototype.getPluginById = getPluginById;
      MockedPluginManager.prototype.findPluginForFile = jest.fn();

      const connection = {} as Connection;
      const record: PreviewOrgRecord = { orgId: 'org', username: 'u', recordId: 'rec', instanceUrl: 'i' };
      MockedOrchestrator.prototype.setupPreviewOrg = jest
        .fn()
        .mockResolvedValue({ ok: true, handle: { connection, record, stagePlanner: { reportFinal: jest.fn() } } });
      MockedOrgUtilsImpl.prototype.getFrontdoorUrl = jest.fn().mockResolvedValue('https://x/secur/frontdoor.jsp');

      const engine = new PreviewEngine({
        storage: createStorage(),
        projectFiles: createProjectFiles(),
        getSourceConnection: async () => ({}) as Connection,
        ui: createUI()
      });

      const result = await engine.preview({ filePath: undefined });
      expect(getPluginById).toHaveBeenCalledWith('salesforce.home');
      expect(result).toEqual({ status: 'ok', frontdoorUrl: 'https://x/secur/frontdoor.jsp', orgId: 'org' });
    });

    it('defensively returns {status:"no-plugin"} if the home plugin is missing from the registry', async () => {
      // Guards a misconfigured registry (home plugin not registered) rather than
      // a reachable user path — but the branch must be covered.
      MockedPluginManager.prototype.getPluginById = jest.fn().mockReturnValue(undefined);
      const ui = createUI();
      const logger = createStubLogger();
      const engine = new PreviewEngine({
        storage: createStorage(),
        projectFiles: createProjectFiles(),
        getSourceConnection: async () => ({}) as Connection,
        logger,
        ui
      });

      const result = await engine.preview({});
      expect(result).toEqual({ status: 'no-plugin' });
      // Surfaces a home-specific message (not the file-oriented one) and logs
      // the misconfiguration so it is diagnosable.
      expect(ui.showError).toHaveBeenCalledWith('Preview is unavailable: the home-page plugin is not registered');
      expect(logger.error).toHaveBeenCalledWith('Home preview plugin (salesforce.home) is not registered');
    });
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

  it('deleteAll delegates to OrgManager.deleteAllPreviewOrgs and returns its { count, sourceOrgId }', async () => {
    // deleteAll now surfaces the deleted count AND the resolved source org id so
    // the host can stamp sourceOrgId onto the orgInvalidated event; the engine
    // must pass the OrgManager's result through unchanged.
    const deleteAllPreviewOrgs = jest.fn().mockResolvedValue({ count: 2, sourceOrgId: 'sandbox18' });
    MockedOrgManager.prototype.deleteAllPreviewOrgs = deleteAllPreviewOrgs;

    const engine = new PreviewEngine({
      storage: createStorage(),
      projectFiles: createProjectFiles(),
      getSourceConnection: async () => ({}) as Connection
    });

    await expect(engine.deleteAll()).resolves.toEqual({ count: 2, sourceOrgId: 'sandbox18' });
    expect(deleteAllPreviewOrgs).toHaveBeenCalled();
  });

  it('hasValidPreviewOrg delegates to OrgManager.hasValidPreviewOrg', async () => {
    const hasValidPreviewOrg = jest.fn().mockResolvedValue(true);
    MockedOrgManager.prototype.hasValidPreviewOrg = hasValidPreviewOrg;

    const engine = new PreviewEngine({
      storage: createStorage(),
      projectFiles: createProjectFiles(),
      getSourceConnection: async () => ({}) as Connection
    });

    await expect(engine.hasValidPreviewOrg()).resolves.toBe(true);
    expect(hasValidPreviewOrg).toHaveBeenCalled();
  });

  // --- Split API: provision / deploy / resolveAppUrl (W-23459810) ---

  const RECORD: PreviewOrgRecord = { orgId: 'org', username: 'u', recordId: 'rec', instanceUrl: 'i' };

  describe('provision', () => {
    it('runs only the get-or-create step (stopAfter getOrCreateOrg) and returns the record', async () => {
      const setupSpy = jest
        .fn()
        .mockResolvedValue({ ok: true, handle: { connection: {} as Connection, record: RECORD } });
      MockedOrchestrator.prototype.setupPreviewOrg = setupSpy;

      const engine = new PreviewEngine({
        storage: createStorage(),
        projectFiles: createProjectFiles(),
        getSourceConnection: async () => ({}) as Connection,
        ui: createUI()
      });

      const result = await engine.provision();

      expect(setupSpy).toHaveBeenCalledWith(false, undefined, StepName.GetOrCreateOrg);
      expect(result).toEqual({ status: 'ok', record: RECORD });
    });

    it('surfaces a typed org-setup failure (code/retryable) instead of throwing', async () => {
      const typed = new PreviewOrgTemporarilyUnavailableError('busy', { errorCode: 'TEMPORARILY_UNAVAILABLE' });
      MockedOrchestrator.prototype.setupPreviewOrg = jest.fn().mockResolvedValue({ ok: false, error: typed });

      const engine = new PreviewEngine({
        storage: createStorage(),
        projectFiles: createProjectFiles(),
        getSourceConnection: async () => ({}) as Connection,
        ui: createUI()
      });

      const result = await engine.provision();
      expect(result.status).toBe('failed');
      if (result.status === 'failed') {
        expect(result.retryable).toBe(true);
      }
    });

    it('catches a thrown setup error, surfaces it via UI, and returns a failed result', async () => {
      MockedOrchestrator.prototype.setupPreviewOrg = jest.fn().mockRejectedValue(new Error('provision blew up'));

      const ui = createUI();
      const engine = new PreviewEngine({
        storage: createStorage(),
        projectFiles: createProjectFiles(),
        getSourceConnection: async () => ({}) as Connection,
        ui
      });

      const result = await engine.provision();
      expect(result).toEqual({ status: 'failed', reason: 'provision blew up' });
      expect(ui.showError).toHaveBeenCalledWith('Provision failed: provision blew up');
    });
  });

  describe('deploy', () => {
    it('returns {status: "no-plugin"} when no plugin handles the file', async () => {
      MockedPluginManager.prototype.findPluginForFile = jest.fn().mockReturnValue(undefined);
      const engine = new PreviewEngine({
        storage: createStorage(),
        projectFiles: createProjectFiles(),
        getSourceConnection: async () => ({}) as Connection,
        ui: createUI()
      });

      expect(await engine.deploy({ filePath: '/x.cls' })).toEqual({ status: 'no-plugin' });
    });

    it('runs the full chain honoring the plugin assignPermsets flag, and returns ok with NO url', async () => {
      const plugin = { metadata: { id: 'p', assignPermsets: true }, getMetadataUIURL: jest.fn() } as any;
      MockedPluginManager.prototype.findPluginForFile = jest.fn().mockReturnValue(plugin);
      const setupSpy = jest
        .fn()
        .mockResolvedValue({ ok: true, handle: { connection: {} as Connection, record: RECORD } });
      MockedOrchestrator.prototype.setupPreviewOrg = setupSpy;
      const getFrontdoorUrl = jest.fn();
      MockedOrgUtilsImpl.prototype.getFrontdoorUrl = getFrontdoorUrl;

      const engine = new PreviewEngine({
        storage: createStorage(),
        projectFiles: createProjectFiles(),
        getSourceConnection: async () => ({}) as Connection,
        ui: createUI()
      });

      const result = await engine.deploy({ filePath: '/foo.app-meta.xml' });

      // Full chain (assignPermsets from the plugin), NO stopAfter.
      expect(setupSpy).toHaveBeenCalledWith(true);
      // Deploy must NOT mint a URL — that's resolveAppUrl's job.
      expect(getFrontdoorUrl).not.toHaveBeenCalled();
      expect(plugin.getMetadataUIURL).not.toHaveBeenCalled();
      expect(result).toEqual({ status: 'ok' });
    });

    it('threads a deploy failure component summary through as detail', async () => {
      const plugin = { metadata: { id: 'p', assignPermsets: false }, getMetadataUIURL: jest.fn() } as any;
      MockedPluginManager.prototype.findPluginForFile = jest.fn().mockReturnValue(plugin);
      // The deploy step carries the raw DeployResult as `error` and its readable
      // component-failure summary as `detail` (a per-line chain) + `fixable`.
      MockedOrchestrator.prototype.setupPreviewOrg = jest.fn().mockResolvedValue({
        ok: false,
        error: { response: { success: false } },
        reason: 'Deployment failed. Preview will not be opened.',
        detail: ['MyClass (ApexClass): boom'],
        fixable: true
      });

      const engine = new PreviewEngine({
        storage: createStorage(),
        projectFiles: createProjectFiles(),
        getSourceConnection: async () => ({}) as Connection,
        ui: createUI()
      });

      const result = await engine.deploy({ filePath: '/foo.cls' });
      expect(result.status).toBe('failed');
      if (result.status === 'failed') {
        expect(result.detail).toEqual(['MyClass (ApexClass): boom']);
        expect(result.fixable).toBe(true);
      }
    });

    it('catches a thrown setup error, surfaces it via UI, and returns a failed result', async () => {
      const plugin = { metadata: { id: 'p', assignPermsets: false }, getMetadataUIURL: jest.fn() } as any;
      MockedPluginManager.prototype.findPluginForFile = jest.fn().mockReturnValue(plugin);
      MockedOrchestrator.prototype.setupPreviewOrg = jest.fn().mockRejectedValue(new Error('deploy blew up'));

      const ui = createUI();
      const engine = new PreviewEngine({
        storage: createStorage(),
        projectFiles: createProjectFiles(),
        getSourceConnection: async () => ({}) as Connection,
        ui
      });

      const result = await engine.deploy({ filePath: '/foo.cls' });
      expect(result).toEqual({ status: 'failed', reason: 'deploy blew up' });
      expect(ui.showError).toHaveBeenCalledWith('Deploy failed: deploy blew up');
    });
  });

  describe('resolveAppUrl', () => {
    it('returns only appUrl, without minting a frontdoor, when the plugin sets useFrontdoor: false', async () => {
      const siteUrl = 'https://x.my.site.com/site';
      const plugin = {
        metadata: { id: 'p', assignPermsets: false, useFrontdoor: false },
        getMetadataUIURL: jest.fn().mockResolvedValue(siteUrl)
      } as any;
      MockedPluginManager.prototype.findPluginForFile = jest.fn().mockReturnValue(plugin);
      MockedOrgManager.prototype.getExistingPreviewOrg = jest.fn().mockResolvedValue({
        handle: { connection: {} as Connection, record: RECORD },
        sourceConnection: {} as Connection
      });
      const getFrontdoorUrl = jest.fn();
      MockedOrgUtilsImpl.prototype.getFrontdoorUrl = getFrontdoorUrl;

      const engine = new PreviewEngine({
        storage: createStorage(),
        projectFiles: createProjectFiles(),
        getSourceConnection: async () => ({}) as Connection,
        ui: createUI()
      });

      const result = await engine.resolveAppUrl({ filePath: '/foo.site-meta.xml' });

      expect(getFrontdoorUrl).not.toHaveBeenCalled();
      expect(result).toEqual({ status: 'ok', appUrl: siteUrl });
    });

    it('REUSES an existing org (never creates), resolves the stable url, and mints a frontdoor', async () => {
      const plugin = {
        metadata: { id: 'p', assignPermsets: true },
        getMetadataUIURL: jest.fn().mockResolvedValue('https://org--c.my.salesforce-app.example/app/c__App')
      } as any;
      MockedPluginManager.prototype.findPluginForFile = jest.fn().mockReturnValue(plugin);
      // resolveAppUrl must go through the reuse-ONLY OrgManager path, never the
      // create-capable orchestrator chain.
      const getExisting = jest.fn().mockResolvedValue({
        handle: { connection: {} as Connection, record: RECORD },
        sourceConnection: {} as Connection
      });
      MockedOrgManager.prototype.getExistingPreviewOrg = getExisting;
      const setupSpy = jest.fn();
      MockedOrchestrator.prototype.setupPreviewOrg = setupSpy;
      const getFrontdoorUrl = jest
        .fn()
        .mockResolvedValue('https://org.my.salesforce.com/secur/frontdoor.jsp?startURL=x');
      MockedOrgUtilsImpl.prototype.getFrontdoorUrl = getFrontdoorUrl;

      const engine = new PreviewEngine({
        storage: createStorage(),
        projectFiles: createProjectFiles(),
        getSourceConnection: async () => ({}) as Connection,
        ui: createUI()
      });

      const result = await engine.resolveAppUrl({ filePath: '/foo.app-meta.xml' });

      // Reuse only — resolves via the reuse-only primitive, NEVER the
      // create-capable orchestrator (which would clone a fresh org).
      expect(getExisting).toHaveBeenCalled();
      expect(setupSpy).not.toHaveBeenCalled();
      // Wiring guard: resolveAppUrl (2nd getMetadataUIURL call site) must ALSO
      // thread the host readFile capability into the plugin, so UIBundle
      // detection works on the read path, not just the deploy path.
      expect(plugin.getMetadataUIURL).toHaveBeenCalledWith(
        expect.any(OrgUtilsImpl),
        '/foo.app-meta.xml',
        expect.objectContaining({ readFile: expect.any(Function) })
      );
      expect(getFrontdoorUrl).toHaveBeenCalledWith('https://org--c.my.salesforce-app.example/app/c__App');
      expect(result).toEqual({
        status: 'ok',
        appUrl: 'https://org--c.my.salesforce-app.example/app/c__App',
        frontdoorUrl: 'https://org.my.salesforce.com/secur/frontdoor.jsp?startURL=x'
      });
    });

    it('returns the stable appUrl with frontdoorUrl undefined when the mint fails (best-effort)', async () => {
      const plugin = {
        metadata: { id: 'p', assignPermsets: false },
        getMetadataUIURL: jest.fn().mockResolvedValue('/lightning/app/06mX')
      } as any;
      const sourceConnection = {} as Connection;
      MockedPluginManager.prototype.findPluginForFile = jest.fn().mockReturnValue(plugin);
      MockedOrgManager.prototype.getExistingPreviewOrg = jest
        .fn()
        .mockResolvedValue({ handle: { connection: {} as Connection, record: RECORD }, sourceConnection });
      MockedOrgUtilsImpl.prototype.getFrontdoorUrl = jest.fn().mockRejectedValue(new Error('singleaccess 403'));

      const engine = new PreviewEngine({
        storage: createStorage(),
        projectFiles: createProjectFiles(),
        getSourceConnection: async () => ({}) as Connection,
        ui: createUI()
      });

      const result = await engine.resolveAppUrl({ filePath: '/foo.app-meta.xml' });
      expect(result).toEqual({ status: 'ok', appUrl: '/lightning/app/06mX', frontdoorUrl: undefined });
    });

    it('BLOCKER regression: fails WITHOUT creating an org when none is reusable (getExistingPreviewOrg → undefined)', async () => {
      const plugin = { metadata: { id: 'p' }, getMetadataUIURL: jest.fn() } as any;
      MockedPluginManager.prototype.findPluginForFile = jest.fn().mockReturnValue(plugin);
      // No reusable org: the reuse-only primitive returns undefined.
      const getExisting = jest.fn().mockResolvedValue(undefined);
      MockedOrgManager.prototype.getExistingPreviewOrg = getExisting;
      // If resolveAppUrl ever routed through the create-capable chain, this spy
      // would be hit — asserting it is NOT called locks in "never reprovisions".
      const setupSpy = jest
        .fn()
        .mockResolvedValue({ ok: true, handle: { connection: {} as Connection, record: RECORD } });
      MockedOrchestrator.prototype.setupPreviewOrg = setupSpy;

      const ui = createUI();
      const engine = new PreviewEngine({
        storage: createStorage(),
        projectFiles: createProjectFiles(),
        getSourceConnection: async () => ({}) as Connection,
        ui
      });

      const result = await engine.resolveAppUrl({ filePath: '/foo.app-meta.xml' });

      expect(getExisting).toHaveBeenCalled();
      // The create-capable orchestrator was NEVER invoked — no 15-30 min clone.
      expect(setupSpy).not.toHaveBeenCalled();
      expect(result.status).toBe('failed');
      expect(plugin.getMetadataUIURL).not.toHaveBeenCalled();
      expect(ui.showError).toHaveBeenCalled();
    });

    it('surfaces a typed reuse failure (code/retryable) when getExistingPreviewOrg throws', async () => {
      const plugin = { metadata: { id: 'p' }, getMetadataUIURL: jest.fn() } as any;
      MockedPluginManager.prototype.findPluginForFile = jest.fn().mockReturnValue(plugin);
      const typed = new PreviewOrgTemporarilyUnavailableError('busy', { errorCode: 'TEMPORARILY_UNAVAILABLE' });
      MockedOrgManager.prototype.getExistingPreviewOrg = jest.fn().mockRejectedValue(typed);

      const engine = new PreviewEngine({
        storage: createStorage(),
        projectFiles: createProjectFiles(),
        getSourceConnection: async () => ({}) as Connection,
        ui: createUI()
      });

      const result = await engine.resolveAppUrl({ filePath: '/foo.app-meta.xml' });
      expect(result.status).toBe('failed');
      if (result.status === 'failed') {
        expect(result.retryable).toBe(true);
        expect(result.code).toBe('PREVIEW_ORG_TEMPORARILY_UNAVAILABLE');
      }
      expect(plugin.getMetadataUIURL).not.toHaveBeenCalled();
    });

    it('returns {status: "no-plugin"} when no plugin handles the file', async () => {
      MockedPluginManager.prototype.findPluginForFile = jest.fn().mockReturnValue(undefined);
      const engine = new PreviewEngine({
        storage: createStorage(),
        projectFiles: createProjectFiles(),
        getSourceConnection: async () => ({}) as Connection,
        ui: createUI()
      });
      expect(await engine.resolveAppUrl({ filePath: '/x.cls' })).toEqual({ status: 'no-plugin' });
    });
  });
});

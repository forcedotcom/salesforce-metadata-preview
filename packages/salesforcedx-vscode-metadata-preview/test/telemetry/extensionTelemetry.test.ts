import { createHash } from 'node:crypto';
import * as vscode from 'vscode';
import { activate, deactivate } from '../../src/extension';
import { getPackageDirectories } from '../../src/adapters/vscodeProjectFiles';
import { VSCodeTelemetryProvider } from '../../src/telemetry/vscodeTelemetryProvider';
import { FIX_WITH_VIBES_SETTING } from '../../src/constants/constants';

// --- Engine + core mock (adds getAllPlugins for the activation snapshot) ---
const previewMock = jest.fn();
const findPluginMock = jest.fn();
const markDirtyMock = jest.fn();
const deleteAllMock = jest.fn();
const hasValidPreviewOrgMock = jest.fn();
jest.mock('@salesforce/metadata-preview-core', () => ({
  PreviewEngine: jest.fn().mockImplementation(() => ({
    preview: previewMock,
    findPlugin: findPluginMock,
    markDirty: markDirtyMock,
    deleteAll: deleteAllMock,
    hasValidPreviewOrg: hasValidPreviewOrgMock
  })),
  getAllPlugins: () => [1, 2, 3]
}));

jest.mock('@salesforce/core', () => ({
  Org: { create: jest.fn(async () => ({ getConnection: () => ({}) })) }
}));
jest.mock('../../src/adapters/vscodePreviewStorage', () => ({ VSCodePreviewStorage: jest.fn(() => ({})) }));
jest.mock('../../src/adapters/vscodeProjectFiles', () => ({
  VSCodeProjectFiles: jest.fn(() => ({})),
  getPackageDirectories: jest.fn(() => []),
  getProjectRoot: jest.fn(() => '/ws')
}));
jest.mock('../../src/adapters/vscodeLogger', () => ({ VSCodeLogger: jest.fn(() => ({})) }));
const setPanelMock = jest.fn();
jest.mock('../../src/adapters/vscodeUIService', () => ({
  VSCodeUIService: jest.fn(() => ({ setPanel: setPanelMock, reportStage: jest.fn() }))
}));

// --- Telemetry provider mock: capture the emit calls ---
const sendEventMock = jest.fn();
const sendExceptionMock = jest.fn();
const disposeMock = jest.fn(async () => {});
jest.mock('../../src/telemetry/vscodeTelemetryProvider', () => ({
  VSCodeTelemetryProvider: jest.fn().mockImplementation(() => ({
    sendEvent: sendEventMock,
    sendException: sendExceptionMock,
    startSpan: jest.fn(),
    withSpan: jest.fn(),
    createChild: jest.fn(),
    isTelemetryEnabled: jest.fn(() => true),
    dispose: disposeMock
  }))
}));

// --- Core broker mock: loadDependencies resolves so the provider "goes live".
// The factory runs at extension-import time (before module-scope consts have
// initialized), so define the jest.fns INSIDE the factory and capture typed
// refs from the mocked module afterward — referencing outer consts here would
// hit their temporal dead zone. jest.clearAllMocks() preserves these impls.
jest.mock('../../src/services/coreExtensionService', () => ({
  CoreExtensionService: {
    setLogger: jest.fn(),
    loadDependencies: jest.fn(async () => {}),
    getTelemetryService: jest.fn(),
    reset: jest.fn()
  }
}));
import { CoreExtensionService } from '../../src/services/coreExtensionService';
const loadDependenciesMock = CoreExtensionService.loadDependencies as jest.Mock;
const resetMock = CoreExtensionService.reset as jest.Mock;

// --- Agentforce Vibes client mock: drive the hand-off outcome the events describe ---
const handOffMock = jest.fn();
jest.mock('../../src/agentforceVibes/vibesFixClient', () => ({
  VibesFixClient: jest.fn(() => ({ handOff: handOffMock, resetConversation: jest.fn() })),
  getAfvVersion: jest.fn(() => '4.40.0'),
  getAfvAvailability: jest.fn(() => 'usable'),
  TOO_OLD_MESSAGE: 'Update Agentforce Vibes.'
}));
const DELIVERED = { delivered: true, conversationId: 'conv-1', isContinuation: false, freshRetry: false, attempts: 1 };

// --- Panel mock: capture showError args (onRetry, fixWithVibes, stop) + close cb ---
const panelShowError = jest.fn();
let userCloseHandler: (() => void) | undefined;
const panelMock = {
  dispose: jest.fn(),
  updateStage: jest.fn(),
  showError: panelShowError,
  showLoading: jest.fn(),
  updateErrorView: jest.fn(),
  onDidUserClose: jest.fn((cb: () => void) => {
    userCloseHandler = cb;
  })
};
jest.mock('../../src/webview/previewLoadingPanel', () => ({
  PreviewLoadingPanel: { create: jest.fn(() => panelMock) }
}));

const createContext = () => ({ subscriptions: [], extension: { packageJSON: { name: 'x' } } }) as any;
const flush = () => new Promise<void>(resolve => setImmediate(resolve));

const commandHandlers = new Map<string, (...args: any[]) => any>();
const previewHandler = (): ((uri?: any, invocation?: any) => Promise<any>) =>
  commandHandlers.get('sf.metadata.preview') as (uri?: any, invocation?: any) => Promise<any>;

describe('extension telemetry emission', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    commandHandlers.clear();
    userCloseHandler = undefined;
    (vscode.commands.registerCommand as jest.Mock).mockImplementation((id: string, handler: any) => {
      commandHandlers.set(id, handler);
      return { dispose: jest.fn() };
    });
    findPluginMock.mockReturnValue({ metadata: { id: 'salesforce.flexipage' } });
    handOffMock.mockReset();
    handOffMock.mockResolvedValue(DELIVERED);
    previewMock.mockResolvedValue({ status: 'no-plugin' });
    (vscode.commands.executeCommand as jest.Mock).mockResolvedValue(undefined);
    (vscode.workspace.getConfiguration as jest.Mock).mockReturnValue({
      get: jest.fn((_key: string, defaultValue?: unknown) => defaultValue)
    });
    (vscode.workspace as any).workspaceFolders = undefined;
    (vscode.window as any).activeTextEditor = undefined;
  });

  it('emits activation snapshot + settings snapshot once Core loads', async () => {
    activate(createContext());
    await flush();

    expect(loadDependenciesMock).toHaveBeenCalledTimes(1);
    expect(sendEventMock).toHaveBeenCalledWith(
      'preview.activated',
      undefined,
      expect.objectContaining({ pluginCount: 3, activationTimeMs: expect.any(Number) })
    );
    expect(sendEventMock).toHaveBeenCalledWith('settings.snapshot', { enableFixWithVibes: 'false' });
  });

  it('stamps the sha256 projectId as a telemetry default so it rides every event', () => {
    // The projectId is a provider defaultProps default, which the provider merges
    // into EVERY sendEvent/sendException (host and the shared core pipeline).
    // Asserting only the engine context (as the org-reuse-scope tests do) would
    // NOT catch dropping it here, silently breaking "projectId rides every event".
    (vscode.workspace as any).workspaceFolders = [{ uri: { fsPath: '/path/to/project' } }];

    activate(createContext());

    const expectedProjectId = createHash('sha256').update('/path/to/project').digest('hex');
    expect(VSCodeTelemetryProvider).toHaveBeenCalledWith(
      expect.objectContaining({ defaultProps: { projectId: expectedProjectId } })
    );
  });

  it('stamps an empty defaultProps (no projectId) when no workspace folder is open', () => {
    (vscode.workspace as any).workspaceFolders = undefined;

    activate(createContext());

    expect(VSCodeTelemetryProvider).toHaveBeenCalledWith(expect.objectContaining({ defaultProps: {} }));
  });

  it('does NOT bootstrap telemetry when context.extension is absent', async () => {
    activate({ subscriptions: [] } as any);
    await flush();
    expect(loadDependenciesMock).not.toHaveBeenCalled();
  });

  it('emits settings.changed with only the key + stringified new value when the gating setting toggles', async () => {
    // Capture the config-change handler the bootstrap registers.
    let configHandler: ((event: { affectsConfiguration: (section: string) => boolean }) => void) | undefined;
    (vscode.workspace.onDidChangeConfiguration as jest.Mock).mockImplementation(
      (cb: (event: { affectsConfiguration: (section: string) => boolean }) => void) => {
        configHandler = cb;
        return { dispose: jest.fn() };
      }
    );
    // The setting now reads back as enabled, so the reported newValue is 'true'.
    (vscode.workspace.getConfiguration as jest.Mock).mockReturnValue({ get: jest.fn(() => true) });
    activate(createContext());
    await flush();

    expect(typeof configHandler).toBe('function');
    // A change that affects our gating setting fires the emission.
    configHandler?.({ affectsConfiguration: () => true });

    expect(sendEventMock).toHaveBeenCalledWith('settings.changed', {
      settingKey: FIX_WITH_VIBES_SETTING,
      newValue: 'true'
    });
  });

  it('does NOT emit settings.changed for a config change that does not affect the gating setting', async () => {
    let configHandler: ((event: { affectsConfiguration: (section: string) => boolean }) => void) | undefined;
    (vscode.workspace.onDidChangeConfiguration as jest.Mock).mockImplementation(
      (cb: (event: { affectsConfiguration: (section: string) => boolean }) => void) => {
        configHandler = cb;
        return { dispose: jest.fn() };
      }
    );
    activate(createContext());
    await flush();

    // An unrelated setting changed → affectsConfiguration is false → no emission.
    configHandler?.({ affectsConfiguration: () => false });

    expect(sendEventMock).not.toHaveBeenCalledWith('settings.changed', expect.anything());
  });

  it('emits requested + completed(ok) with only non-PII fields', async () => {
    previewMock.mockResolvedValue({
      status: 'ok',
      frontdoorUrl: 'https://x.my.salesforce.com/secur/frontdoor?sid=SIDTOKEN'
    });
    activate(createContext());
    await flush();

    await previewHandler()({ fsPath: '/Users/secret person/proj/Secret.flexipage-meta.xml' });

    expect(sendEventMock).toHaveBeenCalledWith('preview.requested', {
      hasUri: 'true',
      hasFile: 'true',
      // A native URI invocation (the editor-title button) infers vscode-ui/editor-button.
      source: 'vscode-ui',
      trigger: 'editor-button',
      pluginId: 'salesforce.flexipage'
    });
    expect(sendEventMock).toHaveBeenCalledWith(
      'preview.completed',
      {
        status: 'ok',
        isRetry: 'false',
        source: 'vscode-ui',
        trigger: 'editor-button',
        pluginId: 'salesforce.flexipage'
      },
      expect.objectContaining({ durationMs: expect.any(Number) })
    );
  });

  it('stamps sourceOrgId + orgId on completed when the result carries them (org correlation for triage)', async () => {
    previewMock.mockResolvedValue({
      status: 'ok',
      frontdoorUrl: 'https://x.my.salesforce.com/secur/frontdoor?sid=SIDTOKEN',
      sourceOrgId: '00Dxx0000000001AAA',
      orgId: '00Dyy0000000002BBB'
    });
    activate(createContext());
    await flush();

    await previewHandler()({ fsPath: '/x/A.flexipage-meta.xml' });

    expect(sendEventMock).toHaveBeenCalledWith(
      'preview.completed',
      expect.objectContaining({
        status: 'ok',
        sourceOrgId: '00Dxx0000000001AAA',
        orgId: '00Dyy0000000002BBB'
      }),
      expect.objectContaining({ durationMs: expect.any(Number) })
    );
  });

  it('omits org ids from completed when the result carries none (an early failure never provisioned an org)', async () => {
    previewMock.mockResolvedValue({ status: 'failed', reason: 'boom', code: 'X', retryable: true, fixable: false });
    activate(createContext());
    await flush();

    await previewHandler()({ fsPath: '/x/A.flexipage-meta.xml' });

    const completedCall = sendEventMock.mock.calls.find(call => call[0] === 'preview.completed');
    expect(completedCall).toBeDefined();
    expect(completedCall?.[1]).not.toHaveProperty('orgId');
    expect(completedCall?.[1]).not.toHaveProperty('sourceOrgId');
  });

  it('emits completed(failed) with only classifier flags, never reason/detail', async () => {
    previewMock.mockResolvedValue({
      status: 'failed',
      reason: 'Deploy failed for MyClass in /Users/secret person/x.cls',
      detail: ['line 1: bad thing', 'component MySecret__c'],
      code: 'DEPLOY_FAILED',
      errorCode: 'FIELD_INTEGRITY_EXCEPTION',
      retryable: false,
      fixable: true
    });
    activate(createContext());
    await flush();

    await previewHandler()({ fsPath: '/x/A.flexipage-meta.xml' });

    expect(sendEventMock).toHaveBeenCalledWith(
      'preview.completed',
      {
        status: 'failed',
        isRetry: 'false',
        source: 'vscode-ui',
        trigger: 'editor-button',
        pluginId: 'salesforce.flexipage',
        code: 'DEPLOY_FAILED',
        errorCode: 'FIELD_INTEGRITY_EXCEPTION',
        retryable: 'false',
        fixable: 'true'
      },
      expect.objectContaining({ durationMs: expect.any(Number) })
    );
  });

  it('buckets a non-UPPER_SNAKE errorCode to OTHER so a contract violation never emits free-text', async () => {
    previewMock.mockResolvedValue({
      status: 'failed',
      reason: 'boom',
      code: 'DEPLOY_FAILED',
      // A server StatusCode is UPPER_SNAKE by contract; anything else (here a
      // free-text-with-a-path value) must bucket to OTHER, never pass through.
      errorCode: 'weird value with /Users/me/Secret.cls',
      retryable: false,
      fixable: false
    });
    activate(createContext());
    await flush();

    await previewHandler()({ fsPath: '/x/A.flexipage-meta.xml' });

    expect(sendEventMock).toHaveBeenCalledWith(
      'preview.completed',
      expect.objectContaining({ status: 'failed', code: 'DEPLOY_FAILED', errorCode: 'OTHER' }),
      expect.objectContaining({ durationMs: expect.any(Number) })
    );
  });

  it('emits concurrentRefused when a second preview is attempted mid-run', async () => {
    activate(createContext());
    await flush();
    // Hold the FIRST preview open (isExecuting stays true) with a RESOLVABLE
    // deferred — never `new Promise(() => {})`, which would wedge isExecuting true
    // forever and leak into the next test (isExecuting is module state).
    let resolveFirst: ((value: unknown) => void) | undefined;
    previewMock.mockImplementationOnce(() => new Promise(res => (resolveFirst = res)));

    const handler = previewHandler();
    const inflight = handler({ fsPath: '/x/A.flexipage-meta.xml' });
    await flush();
    const second = await handler({ fsPath: '/x/A.flexipage-meta.xml' });

    expect(second).toBeUndefined();
    expect(sendEventMock).toHaveBeenCalledWith('preview.concurrentRefused');

    // Let the first preview settle so the command's finally resets isExecuting.
    resolveFirst?.({ status: 'no-plugin' });
    await inflight;
  });

  it('emits retryInvoked + completed(isRetry) when Try Again is clicked', async () => {
    previewMock.mockResolvedValue({ status: 'failed', reason: 'boom', code: 'X', retryable: true, fixable: false });
    activate(createContext());
    await flush();

    await previewHandler()({ fsPath: '/x/A.flexipage-meta.xml' });
    const onRetry = panelShowError.mock.calls[0][1] as () => void;
    onRetry();
    await flush();

    expect(sendEventMock).toHaveBeenCalledWith('preview.retryInvoked', { pluginId: 'salesforce.flexipage' });
    expect(sendEventMock).toHaveBeenCalledWith(
      'preview.completed',
      expect.objectContaining({ status: 'failed', isRetry: 'true' }),
      expect.objectContaining({ durationMs: expect.any(Number) })
    );
  });

  it('emits panelClosedByUser when the user closes the panel mid-run', async () => {
    // Resolvable deferred (not a permanent hang) so isExecuting resets at test end.
    let resolveFirst: ((value: unknown) => void) | undefined;
    previewMock.mockImplementationOnce(() => new Promise(res => (resolveFirst = res)));
    activate(createContext());
    await flush();

    const inflight = previewHandler()({ fsPath: '/x/A.flexipage-meta.xml' });
    await flush(); // let the handler register onDidUserClose before we fire it
    userCloseHandler?.();

    expect(sendEventMock).toHaveBeenCalledWith('preview.panelClosedByUser');

    // Settle the preview so the command's finally resets isExecuting.
    resolveFirst?.({ status: 'no-plugin' });
    await inflight;
  });

  describe('Fix with Vibes events', () => {
    const FIXABLE = {
      status: 'failed',
      reason: 'boom',
      code: 'X',
      retryable: false,
      fixable: true,
      sourceOrgId: '00D000000000001AAA',
      detail: [
        'SecretClass (ApexClass) - secret error text at /Users/me/proj/SecretClass.cls (3:1)',
        'Other (ApexClass) - second'
      ]
    };

    const FILE = { fsPath: '/x/A.flexipage-meta.xml' };
    const OK = { status: 'ok', frontdoorUrl: 'https://x/secur/frontdoor.jsp' };
    /** How the agent's previewOrg tool invokes the preview command. */
    const AGENT_TOOL = { source: 'agentforce-vibes', trigger: 'agent-tool' };

    /** Run a fixable failure and return the Fix with Vibes callback the panel was given. */
    const startFixable = async (): Promise<{ onFix: () => void }> => {
      (vscode.workspace.getConfiguration as jest.Mock).mockReturnValue({ get: jest.fn(() => true) });
      previewMock.mockResolvedValue(FIXABLE);
      activate(createContext());
      await flush();
      await previewHandler()(FILE);
      const [, , onFix] = panelShowError.mock.calls[0];
      return { onFix };
    };
    const completedEvents = (): unknown[][] => sendEventMock.mock.calls.filter(call => call[0] === 'preview.completed');
    const fixEvents = (): unknown[][] =>
      sendEventMock.mock.calls.filter(call => call[0] === 'preview.fixWithVibesInvoked');

    it('emits a delivered hand-off with enums and counts only', async () => {
      const { onFix } = await startFixable();
      onFix();
      await flush();

      expect(fixEvents()).toHaveLength(1);
      expect(fixEvents()[0]).toEqual([
        'preview.fixWithVibesInvoked',
        {
          outcome: 'delivered',
          isContinuation: 'false',
          freshRetry: 'false',
          afvVersion: '4.40.0'
        },
        {
          failureCount: 2,
          contextLength: expect.any(Number),
          attempts: 1,
          durationMs: expect.any(Number)
        }
      ]);
    });

    it('never puts error text, a file path, a component name, or the conversation id on the event', async () => {
      const { onFix } = await startFixable();
      onFix();
      await flush();

      const serialized = JSON.stringify(fixEvents());
      for (const secret of ['secret error text', 'SecretClass', '/Users/me', 'conv-1']) {
        expect(serialized).not.toContain(secret);
      }
    });

    it('emits the failure reason and, when present, the reject code and defer reason', async () => {
      handOffMock.mockResolvedValue({
        delivered: false,
        reason: 'rejected',
        userMessage: 'Agentforce Vibes could not run this request (UNKNOWN). private text',
        rejectCode: 'UNKNOWN',
        isContinuation: true,
        freshRetry: true,
        attempts: 2
      });
      const { onFix } = await startFixable();
      onFix();
      await flush();

      expect(fixEvents()[0][1]).toEqual({
        outcome: 'failed',
        reason: 'rejected',
        rejectCode: 'UNKNOWN',
        isContinuation: 'true',
        freshRetry: 'true',
        afvVersion: '4.40.0'
      });
      expect(fixEvents()[0][2]).toMatchObject({ attempts: 2 });
      // The user-facing message is shown in the panel, never sent as telemetry.
      expect(JSON.stringify(fixEvents())).not.toContain('private text');
    });

    it('emits the defer reason when Agentforce Vibes kept answering BUSY', async () => {
      handOffMock.mockResolvedValue({
        delivered: false,
        reason: 'busy',
        userMessage: 'busy',
        deferReason: 'BUSY',
        isContinuation: false,
        freshRetry: false,
        attempts: 3
      });
      const { onFix } = await startFixable();
      onFix();
      await flush();

      expect(fixEvents()[0][1]).toMatchObject({ outcome: 'failed', reason: 'busy', deferReason: 'BUSY' });
    });

    it('omits afvVersion when the installed version is not a plain version', async () => {
      const { getAfvVersion } = jest.requireMock('../../src/agentforceVibes/vibesFixClient');
      (getAfvVersion as jest.Mock).mockReturnValueOnce(undefined);
      const { onFix } = await startFixable();
      onFix();
      await flush();

      expect(fixEvents()[0][1]).not.toHaveProperty('afvVersion');
    });

    it('records pipelineError with phase=fix when the hand-off throws unexpectedly', async () => {
      handOffMock.mockRejectedValue(new Error('client blew up'));
      const { onFix } = await startFixable();
      onFix();
      await flush();

      expect(sendExceptionMock).toHaveBeenCalledWith('preview.pipelineError', expect.any(Error), { phase: 'fix' });
      expect(fixEvents()).toHaveLength(0);
    });

    it('marks the next run as following a Fix with Vibes hand-off, so its outcome can be measured', async () => {
      const { onFix } = await startFixable();
      onFix();
      await flush();
      sendEventMock.mockClear();
      previewMock.mockResolvedValue(OK);

      // The user previews the same file again once the agent's changes are in.
      await previewHandler()(FILE);

      expect(sendEventMock).toHaveBeenCalledWith(
        'preview.completed',
        expect.objectContaining({ status: 'ok', trigger: 'editor-button', afterFixWithVibes: 'true' }),
        expect.any(Object)
      );
    });

    it('does not mark runs that did not follow a delivered hand-off', async () => {
      handOffMock.mockResolvedValue({
        delivered: false,
        reason: 'busy',
        userMessage: 'busy',
        isContinuation: false,
        freshRetry: false,
        attempts: 3
      });
      const { onFix } = await startFixable();
      onFix();
      await flush();
      sendEventMock.mockClear();

      await previewHandler()(FILE);

      const completed = sendEventMock.mock.calls.find(call => call[0] === 'preview.completed')!;
      expect(completed[1]).not.toHaveProperty('afterFixWithVibes');
    });

    it("marks the agent's own previewOrg run as following the hand-off too", async () => {
      const { onFix } = await startFixable();
      onFix();
      await flush();
      sendEventMock.mockClear();
      previewMock.mockResolvedValue(OK);

      await previewHandler()(FILE, AGENT_TOOL);

      expect(sendEventMock).toHaveBeenCalledWith(
        'preview.completed',
        expect.objectContaining({
          status: 'ok',
          source: 'agentforce-vibes',
          trigger: 'agent-tool',
          afterFixWithVibes: 'true'
        }),
        expect.any(Object)
      );
    });

    it('marks only the first run after a hand-off, not the ones after it', async () => {
      const { onFix } = await startFixable();
      onFix();
      await flush();
      previewMock.mockResolvedValue(OK);
      await previewHandler()(FILE, AGENT_TOOL);
      sendEventMock.mockClear();

      await previewHandler()(FILE, AGENT_TOOL);

      const completed = sendEventMock.mock.calls.find(call => call[0] === 'preview.completed')!;
      expect(completed[1]).not.toHaveProperty('afterFixWithVibes');
    });

    it('does not mark an agent-tool run when no hand-off was delivered', async () => {
      await startFixable();
      sendEventMock.mockClear();
      previewMock.mockResolvedValue(OK);

      await previewHandler()(FILE, AGENT_TOOL);

      const completed = sendEventMock.mock.calls.find(call => call[0] === 'preview.completed')!;
      expect(completed[1]).not.toHaveProperty('afterFixWithVibes');
    });

    it.each([
      ['another file', { fsPath: '/x/Other.flexipage-meta.xml' }],
      ['the org home page', undefined]
    ])("does not mark the agent's run of %s, which is not the preview that was fixed", async (_name, uri) => {
      const { onFix } = await startFixable();
      onFix();
      await flush();
      sendEventMock.mockClear();
      previewMock.mockResolvedValue(OK);

      await previewHandler()(uri, AGENT_TOOL);

      expect(completedEvents()[0][1]).not.toHaveProperty('afterFixWithVibes');
    });

    it("does not mark the user's run of another file's preview, and keeps the mark for the fixed one", async () => {
      const { onFix } = await startFixable();
      onFix();
      await flush();
      sendEventMock.mockClear();
      await previewHandler()({ fsPath: '/x/Other.flexipage-meta.xml' });
      expect(completedEvents()[0][1]).not.toHaveProperty('afterFixWithVibes');

      previewMock.mockResolvedValue(OK);
      await previewHandler()(FILE);
      expect(completedEvents()[1][1]).toMatchObject({ afterFixWithVibes: 'true' });
    });

    it('does not mark a run that was already under way when the hand-off landed', async () => {
      let resolveHandOff!: (outcome: unknown) => void;
      handOffMock.mockImplementation(() => new Promise(resolve => (resolveHandOff = resolve)));
      const { onFix } = await startFixable();
      onFix();
      await flush();
      let resolveRun!: (result: unknown) => void;
      previewMock.mockImplementation(() => new Promise(resolve => (resolveRun = resolve)));
      sendEventMock.mockClear();

      // The user previews again while the hand-off is in flight, and AFV accepts it during that run.
      const running = previewHandler()(FILE);
      await flush();
      resolveHandOff(DELIVERED);
      await flush();
      resolveRun(FIXABLE);
      await running;
      expect(completedEvents()[0][1]).not.toHaveProperty('afterFixWithVibes');

      // The agent's run, which can only follow the delivery, is the one marked.
      previewMock.mockReset();
      previewMock.mockResolvedValue(OK);
      await previewHandler()(FILE, AGENT_TOOL);
      expect(completedEvents()[1][1]).toMatchObject({ trigger: 'agent-tool', afterFixWithVibes: 'true' });
    });

    it("still marks the agent's run when the tab was closed before the hand-off was delivered", async () => {
      let resolveHandOff!: (outcome: unknown) => void;
      handOffMock.mockImplementation(() => new Promise(resolve => (resolveHandOff = resolve)));
      const { onFix } = await startFixable();
      onFix();
      await flush();

      userCloseHandler?.();
      resolveHandOff(DELIVERED);
      await flush();
      sendEventMock.mockClear();
      previewMock.mockResolvedValue(OK);
      await previewHandler()(FILE, AGENT_TOOL);

      expect(completedEvents()[0][1]).toMatchObject({ afterFixWithVibes: 'true' });
    });
  });

  it('records pipelineError (sanitized) and rethrows when the browser hand-off fails', async () => {
    previewMock.mockResolvedValue({ status: 'ok', frontdoorUrl: 'https://x/secur/frontdoor?sid=SIDTOKEN' });
    (vscode.commands.executeCommand as jest.Mock).mockImplementation(async (cmd: string) => {
      if (cmd === 'simpleBrowser.show') {
        throw new Error('handoff blew up');
      }
    });
    activate(createContext());
    await flush();

    await expect(previewHandler()({ fsPath: '/x/A.flexipage-meta.xml' })).rejects.toThrow('handoff blew up');
    expect(sendExceptionMock).toHaveBeenCalledWith('preview.pipelineError', expect.any(Error), { phase: 'command' });
    // Completion is recorded only AFTER a successful handoff, so a rejecting
    // `simpleBrowser.show` emits NO `preview.completed` — an `status:'ok'`
    // completion here would inflate the success rate for a preview never reached.
    const completedCalls = sendEventMock.mock.calls.filter(call => call[0] === 'preview.completed');
    expect(completedCalls).toHaveLength(0);
  });

  it('records pipelineError with phase=retry when the retry hand-off rejects', async () => {
    // First preview fails so the error panel + onRetry callback are wired.
    previewMock.mockResolvedValueOnce({ status: 'failed', reason: 'boom', code: 'X', retryable: true, fixable: false });
    activate(createContext());
    await flush();

    await previewHandler()({ fsPath: '/x/A.flexipage-meta.xml' });
    const onRetry = panelShowError.mock.calls[0][1] as () => void;

    // The retry succeeds through the pipeline, but the ok-branch browser hand-off
    // rejects — the realistic throw the onRetry catch guards. It runs in a
    // void-invoked IIFE, so the exception is recorded there (not the command path).
    previewMock.mockResolvedValueOnce({ status: 'ok', frontdoorUrl: 'https://x/secur/frontdoor?sid=T' });
    (vscode.commands.executeCommand as jest.Mock).mockImplementation(async (cmd: string) => {
      if (cmd === 'simpleBrowser.show') {
        throw new Error('handoff blew up');
      }
    });

    onRetry();
    await flush();

    expect(sendExceptionMock).toHaveBeenCalledWith('preview.pipelineError', expect.any(Error), { phase: 'retry' });
  });

  it('deactivate disposes telemetry and resets the Core broker', async () => {
    activate(createContext());
    await flush();
    deactivate();
    expect(disposeMock).toHaveBeenCalledTimes(1);
    expect(resetMock).toHaveBeenCalledTimes(1);
  });

  describe('invocation source/trigger attribution', () => {
    it('stamps source/trigger from a programmatic (allowlisted) descriptor onto requested + completed', async () => {
      previewMock.mockResolvedValue({ status: 'ok', frontdoorUrl: 'https://x/secur/frontdoor?sid=SIDTOKEN' });
      activate(createContext());
      await flush();

      await previewHandler()(
        { fsPath: '/x/A.flexipage-meta.xml' },
        { source: 'agentforce-vibes', trigger: 'agent-tool' }
      );

      expect(sendEventMock).toHaveBeenCalledWith('preview.requested', {
        hasUri: 'true',
        hasFile: 'true',
        source: 'agentforce-vibes',
        trigger: 'agent-tool',
        pluginId: 'salesforce.flexipage'
      });
      expect(sendEventMock).toHaveBeenCalledWith(
        'preview.completed',
        expect.objectContaining({ source: 'agentforce-vibes', trigger: 'agent-tool' }),
        expect.objectContaining({ durationMs: expect.any(Number) })
      );
    });

    it('buckets an OFF-LIST descriptor to unknown — a foreign caller cannot inject free text', async () => {
      activate(createContext());
      await flush();

      await previewHandler()({ fsPath: '/x/A.flexipage-meta.xml' }, {
        source: 'evil"; DROP TABLE',
        trigger: 'arbitrary free text'
      } as any);

      expect(sendEventMock).toHaveBeenCalledWith(
        'preview.requested',
        expect.objectContaining({ source: 'unknown', trigger: 'unknown' })
      );
    });

    it('validates each descriptor field independently: a missing trigger becomes unknown (never inferred)', async () => {
      activate(createContext());
      await flush();

      // Only `source` is supplied. The missing `trigger` must NOT fall back to
      // the URI-based native inference (that path is only for a descriptor-less
      // call) — it buckets to unknown.
      await previewHandler()({ fsPath: '/x/A.flexipage-meta.xml' }, { source: 'agentforce-vibes' } as any);

      expect(sendEventMock).toHaveBeenCalledWith(
        'preview.requested',
        expect.objectContaining({ source: 'agentforce-vibes', trigger: 'unknown' })
      );
    });

    it('infers vscode-ui/command-palette for a native descriptor-less invocation with no URI', async () => {
      (vscode.window as any).activeTextEditor = { document: { uri: { fsPath: '/x/A.flexipage-meta.xml' } } };
      previewMock.mockResolvedValue({ status: 'no-plugin' });
      activate(createContext());
      await flush();

      // No URI and no descriptor: the command-palette surface. The file still
      // comes from the active editor, so hasFile is true.
      await previewHandler()();

      expect(sendEventMock).toHaveBeenCalledWith(
        'preview.requested',
        expect.objectContaining({ hasUri: 'false', hasFile: 'true', source: 'vscode-ui', trigger: 'command-palette' })
      );
    });

    it('ignores the active editor for a programmatic no-URI invocation: resolves home, not the focused file', async () => {
      // A descriptor-bearing caller (AFV's "Create/Open Preview Org" row) passes
      // no URI to mean "open the org home page". The active-editor fallback is
      // for descriptor-less native menus ONLY, so a focused unrelated file must
      // NOT be substituted — the preview targets home (filePath undefined).
      (vscode.window as any).activeTextEditor = { document: { uri: { fsPath: '/x/A.flexipage-meta.xml' } } };
      previewMock.mockResolvedValue({ status: 'ok', frontdoorUrl: 'https://x/secur/frontdoor?sid=SIDTOKEN' });
      activate(createContext());
      await flush();

      await previewHandler()(undefined, { source: 'agentforce-vibes', trigger: 'preview-org-button' });

      expect(previewMock).toHaveBeenCalledWith({ filePath: undefined, seedData: { enabled: true } });
      expect(sendEventMock).toHaveBeenCalledWith('preview.requested', {
        hasUri: 'false',
        hasFile: 'false',
        source: 'agentforce-vibes',
        trigger: 'preview-org-button',
        pluginId: 'salesforce.home'
      });
    });

    it('treats a null second argument as native (not programmatic) and never rejects', async () => {
      // PreviewInvocation is compile-time only, so a caller can pass null as the
      // second arg. The runtime object/non-null guard must treat null as native:
      // on the OLD `!== undefined` guard this call rejected because
      // resolveInvocation reads `.source` on null.
      previewMock.mockResolvedValue({ status: 'ok', frontdoorUrl: 'https://x/secur/frontdoor?sid=SIDTOKEN' });
      activate(createContext());
      await flush();

      await expect(previewHandler()({ fsPath: '/x/A.flexipage-meta.xml' }, null as any)).resolves.toBeDefined();

      expect(sendEventMock).toHaveBeenCalledWith('preview.requested', {
        hasUri: 'true',
        hasFile: 'true',
        source: 'vscode-ui',
        trigger: 'editor-button',
        pluginId: 'salesforce.flexipage'
      });
    });

    it('treats a primitive second argument as native (not programmatic): keeps the active-editor flow', async () => {
      // A stray primitive is NOT a descriptor. The runtime guard must treat it as
      // native, so a no-URI call still falls back to the active editor (NOT the
      // org-home flow). On the OLD guard a primitive counted as programmatic, so
      // filePath was undefined -> hasFile 'false', pluginId 'salesforce.home'.
      (vscode.window as any).activeTextEditor = { document: { uri: { fsPath: '/x/A.flexipage-meta.xml' } } };
      previewMock.mockResolvedValue({ status: 'ok', frontdoorUrl: 'https://x/secur/frontdoor?sid=SIDTOKEN' });
      activate(createContext());
      await flush();

      await previewHandler()(undefined, 'oops' as any);

      expect(previewMock).toHaveBeenCalledWith({ filePath: '/x/A.flexipage-meta.xml', seedData: { enabled: true } });
      expect(sendEventMock).toHaveBeenCalledWith('preview.requested', {
        hasUri: 'false',
        hasFile: 'true',
        source: 'vscode-ui',
        trigger: 'command-palette',
        pluginId: 'salesforce.flexipage'
      });
    });

    it('treats the VS Code editor-title context object (second arg) as native, not programmatic', async () => {
      // The real editor/title calling convention: VS Code invokes the command with
      // the resource URI AND its own context object (e.g. { groupId, editorIndex }).
      // Keying "programmatic" off presence-of-any-object mislabeled this native
      // button click as programmatic; the shape guard (needs a source/trigger key)
      // correctly treats VS Code's context object as native.
      previewMock.mockResolvedValue({ status: 'ok', frontdoorUrl: 'https://x/secur/frontdoor?sid=SIDTOKEN' });
      activate(createContext());
      await flush();

      await previewHandler()({ fsPath: '/x/A.flexipage-meta.xml' }, { groupId: 1, editorIndex: 0 });

      expect(sendEventMock).toHaveBeenCalledWith('preview.requested', {
        hasUri: 'true',
        hasFile: 'true',
        source: 'vscode-ui',
        trigger: 'editor-button',
        pluginId: 'salesforce.flexipage'
      });
    });
  });

  describe('org invalidation on file delete', () => {
    // Wire a workspace folder + one package dir so activate() registers a file
    // watcher, and capture the onDidDelete callback the host attaches.
    const activateWithDeleteWatcher = async (): Promise<() => void> => {
      (vscode.workspace as any).workspaceFolders = [{ uri: { fsPath: '/workspace' } }];
      (getPackageDirectories as jest.Mock).mockReturnValue(['force-app/main/default']);
      let deleteHandler: (() => void) | undefined;
      const watcher = {
        onDidChange: jest.fn(),
        onDidCreate: jest.fn(),
        onDidDelete: jest.fn((cb: () => void) => {
          deleteHandler = cb;
        }),
        dispose: jest.fn()
      };
      (vscode.workspace.createFileSystemWatcher as jest.Mock).mockReturnValue(watcher);
      activate(createContext());
      await flush();
      if (!deleteHandler) {
        throw new Error('expected the watcher to register an onDidDelete handler');
      }
      return deleteHandler;
    };

    it('emits orgInvalidated with the torn-down count AND sourceOrgId when a delete invalidates preview org(s)', async () => {
      deleteAllMock.mockResolvedValue({ count: 2, sourceOrgId: '00Dsrc000000000AAA' });
      const onDidDelete = await activateWithDeleteWatcher();

      onDidDelete();
      await flush();

      expect(deleteAllMock).toHaveBeenCalledTimes(1);
      // The source (sandbox) org id rides along so support can correlate the
      // teardown with the customer's org; the count is a measurement.
      expect(sendEventMock).toHaveBeenCalledWith(
        'preview.orgInvalidated',
        { sourceOrgId: '00Dsrc000000000AAA' },
        { orgCount: 2 }
      );
    });

    it('falls back to NO properties if deleteAll ever reports a count with no sourceOrgId (defensive)', async () => {
      // The core pairs count>0 with a resolved sourceOrgId, so this shape should
      // not occur in practice — but the host guards it (`sourceOrgId ? ... :
      // undefined`), and this locks that guard so the event still fires cleanly
      // (count only) rather than stamping an undefined property.
      deleteAllMock.mockResolvedValue({ count: 1 });
      const onDidDelete = await activateWithDeleteWatcher();

      onDidDelete();
      await flush();

      expect(sendEventMock).toHaveBeenCalledWith('preview.orgInvalidated', undefined, { orgCount: 1 });
    });

    it('does NOT emit orgInvalidated when a delete tears down no preview org (count 0)', async () => {
      deleteAllMock.mockResolvedValue({ count: 0 });
      const onDidDelete = await activateWithDeleteWatcher();

      onDidDelete();
      await flush();

      expect(deleteAllMock).toHaveBeenCalledTimes(1);
      expect(sendEventMock).not.toHaveBeenCalledWith('preview.orgInvalidated', expect.anything(), expect.anything());
    });

    it('logs (does not emit) when deleteAll throws — telemetry never breaks the delete path', async () => {
      deleteAllMock.mockRejectedValue(new Error('teardown boom'));
      const onDidDelete = await activateWithDeleteWatcher();

      onDidDelete();
      await flush();

      expect(sendEventMock).not.toHaveBeenCalledWith('preview.orgInvalidated', expect.anything(), expect.anything());
    });
  });

  it('NO-PII SWEEP: no emitted property carries a path, filename, or frontdoor token', async () => {
    previewMock.mockResolvedValue({
      status: 'failed',
      reason: 'Deploy failed at /Users/secret person/proj/Secret.flexipage-meta.xml',
      detail: ['MySecret__c is broken'],
      code: 'DEPLOY_FAILED',
      errorCode: 'E',
      retryable: true,
      fixable: false
    });
    activate(createContext());
    await flush();

    // Drive invoke + completed(failed) + retry with a PII-laden path.
    await previewHandler()({ fsPath: '/Users/secret person/proj/Secret.flexipage-meta.xml' });
    const onRetry = panelShowError.mock.calls[0][1] as () => void;
    onRetry();
    await flush();

    const forbidden = [
      'secret person',
      'Secret.flexipage',
      'frontdoor',
      'SIDTOKEN',
      'MySecret__c',
      '/Users/',
      '/proj/',
      '.xml'
    ];
    const allPayloads = [
      ...sendEventMock.mock.calls.map(call => JSON.stringify(call.slice(1))),
      ...sendExceptionMock.mock.calls.map(call => JSON.stringify([call[0], call[2]]))
    ];
    for (const payload of allPayloads) {
      for (const needle of forbidden) {
        expect(payload).not.toContain(needle);
      }
    }
    // Sanity: we actually emitted something to sweep.
    expect(sendEventMock.mock.calls.length).toBeGreaterThan(0);
  });
});

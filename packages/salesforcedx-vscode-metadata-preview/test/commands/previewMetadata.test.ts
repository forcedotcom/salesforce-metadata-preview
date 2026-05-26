import * as vscode from 'vscode';
import { previewMetadata, clearExecutingPreviews } from '../../src/commands/previewMetadata';
import { WorkspaceHelper } from '../../src/utils/workspaceHelper';

const setupPreviewOrgMock = jest.fn();
const getFrontdoorUrlMock = jest.fn();

jest.mock('@salesforce/core', () => ({
  Org: { create: jest.fn() }
}));

jest.mock('@salesforce/metadata-preview-core', () => ({
  PreviewOrchestrator: jest.fn().mockImplementation(() => ({
    setupPreviewOrg: setupPreviewOrgMock
  }))
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const orgCreateMock = require('@salesforce/core').Org.create as jest.Mock;

jest.mock('../../src/utils/workspaceHelper', () => ({
  WorkspaceHelper: {
    getActiveFilePath: jest.fn(),
    getProjectSourcePath: jest.fn()
  }
}));

describe('previewMetadata command', () => {
  const mockDisposable = { dispose: jest.fn() };
  const uiService = {
    showError: jest.fn(),
    showWarning: jest.fn(),
    showInfo: jest.fn(),
    withProgress: jest.fn(async (_message: string, callback: () => Promise<any>) => await callback())
  };
  const orgManager = {};
  const sourceOrgResolver = {
    getDefaultSourceOrg: jest.fn()
  };
  const fileSystem = {};
  const previewOrgStore = {};
  const telemetry = { sendEvent: jest.fn(), sendError: jest.fn(), startOperation: jest.fn(() => () => undefined) };
  const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
  const platform = {
    fileSystem,
    logger,
    telemetry,
    ui: uiService,
    previewOrgStore,
    sourceOrgResolver
  };
  const plugin = {
    metadata: { name: 'Apex Class', assignPermsets: true },
    getMetadataUIURL: jest.fn()
  };
  const pluginManager = {
    findPluginForFile: jest.fn()
  };

  const executeCommandMock = vscode.commands.executeCommand as jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
    clearExecutingPreviews();
    getFrontdoorUrlMock.mockResolvedValue('https://test.salesforce.com/secur/frontdoor.jsp');
    sourceOrgResolver.getDefaultSourceOrg.mockResolvedValue({
      username: 'test@example.com',
      orgId: '00Dsrc000000000AAA'
    });
    orgCreateMock.mockResolvedValue({ getOrgId: jest.fn(() => '00Dsrc000000000AAA') });
    (vscode.commands.registerCommand as jest.Mock).mockReturnValue(mockDisposable);
    // Set workspace so file path checks pass for most tests
    (vscode.workspace as any).workspaceFolders = [{ uri: { fsPath: '/tmp' } }];
  });

  const getHandler = () => {
    previewMetadata(pluginManager as any, platform as any, orgManager as any);
    expect(vscode.commands.registerCommand).toHaveBeenCalledWith('sf.metadata.preview', expect.any(Function));
    return (vscode.commands.registerCommand as jest.Mock).mock.calls[0][1] as (uri?: vscode.Uri) => Promise<void>;
  };

  it('returns the command disposable from registerCommand', () => {
    const result = previewMetadata(pluginManager as any, platform as any, orgManager as any);
    expect(result).toBe(mockDisposable);
  });

  it('shows error when no default source org is configured', async () => {
    sourceOrgResolver.getDefaultSourceOrg.mockResolvedValue(undefined);
    const handler = getHandler();

    await handler();

    expect(uiService.showError).toHaveBeenCalledWith('No default org set. Run "sf org login" or set a default org.');
  });

  it('shows error when source org cannot be loaded', async () => {
    orgCreateMock.mockRejectedValue(new Error('auth failed'));
    const handler = getHandler();

    await handler();

    expect(uiService.showError).toHaveBeenCalledWith('Failed to load source org. Check logs for details.');
  });

  it('shows error when active file is outside the workspace', async () => {
    (vscode.workspace as any).workspaceFolders = [{ uri: { fsPath: '/tmp' } }];
    (WorkspaceHelper.getActiveFilePath as jest.Mock).mockReturnValue('/other/MyClass.cls');
    const handler = getHandler();

    await handler();

    expect(uiService.showError).toHaveBeenCalledWith('Cannot preview files outside the workspace');
  });

  it('shows error when no active file is available', async () => {
    (WorkspaceHelper.getActiveFilePath as jest.Mock).mockReturnValue(undefined);
    const handler = getHandler();

    await handler();

    expect(uiService.showError).toHaveBeenCalledWith('No file selected for preview');
  });

  it('shows error when no plugin supports the file', async () => {
    (WorkspaceHelper.getActiveFilePath as jest.Mock).mockReturnValue('/tmp/MyClass.cls');
    pluginManager.findPluginForFile.mockReturnValue(undefined);
    const handler = getHandler();

    await handler();

    expect(uiService.showError).toHaveBeenCalledWith('This file type is not supported for preview');
  });

  it('shows error when workspace folder is not available', async () => {
    (vscode.workspace as any).workspaceFolders = undefined;
    (WorkspaceHelper.getActiveFilePath as jest.Mock).mockReturnValue('/tmp/MyClass.cls');
    pluginManager.findPluginForFile.mockReturnValue(plugin);
    const handler = getHandler();

    await handler();

    expect(uiService.showError).toHaveBeenCalledWith('No workspace folder found');
  });

  it('shows warning when project source path does not exist', async () => {
    (vscode.workspace as any).workspaceFolders = [{ uri: { fsPath: '/tmp' } }];
    (WorkspaceHelper.getActiveFilePath as jest.Mock).mockReturnValue('/tmp/MyClass.cls');
    pluginManager.findPluginForFile.mockReturnValue(plugin);
    (WorkspaceHelper.getProjectSourcePath as jest.Mock).mockReturnValue({
      path: '/workspace/force-app/main/default',
      exists: false
    });
    const handler = getHandler();

    await handler();

    expect(uiService.showWarning).toHaveBeenCalledWith('Project source path does not exist');
  });

  it('shows error when preview org setup fails', async () => {
    (WorkspaceHelper.getActiveFilePath as jest.Mock).mockReturnValue('/tmp/MyClass.cls');
    pluginManager.findPluginForFile.mockReturnValue(plugin);
    (WorkspaceHelper.getProjectSourcePath as jest.Mock).mockReturnValue({
      path: '/workspace/force-app/main/default',
      exists: true
    });
    setupPreviewOrgMock.mockResolvedValue(undefined);
    const handler = getHandler();

    await handler();

    expect(uiService.showError).toHaveBeenCalled();
  });

  it('opens org UI when orchestration and plugin URL resolution succeed', async () => {
    const orgUtils = { getFrontdoorUrl: getFrontdoorUrlMock, querySingleRecord: jest.fn() };
    (WorkspaceHelper.getActiveFilePath as jest.Mock).mockReturnValue('/tmp/MyClass.cls');
    pluginManager.findPluginForFile.mockReturnValue(plugin);
    (WorkspaceHelper.getProjectSourcePath as jest.Mock).mockReturnValue({
      path: '/workspace/force-app/main/default',
      exists: true
    });
    setupPreviewOrgMock.mockResolvedValue(orgUtils);
    plugin.getMetadataUIURL.mockResolvedValue('/lightning/setup/path');
    const handler = getHandler();

    await handler();

    expect(plugin.getMetadataUIURL).toHaveBeenCalledWith(expect.any(Object), '/tmp/MyClass.cls');
    expect(getFrontdoorUrlMock).toHaveBeenCalledWith('/lightning/setup/path');
    expect(executeCommandMock).toHaveBeenCalledWith(
      'simpleBrowser.show',
      'https://test.salesforce.com/secur/frontdoor.jsp'
    );
  });

  it('shows plugin errors when metadata URL resolution fails', async () => {
    const orgUtils = { getFrontdoorUrl: getFrontdoorUrlMock, querySingleRecord: jest.fn() };
    (WorkspaceHelper.getActiveFilePath as jest.Mock).mockReturnValue('/tmp/MyClass.cls');
    pluginManager.findPluginForFile.mockReturnValue(plugin);
    (WorkspaceHelper.getProjectSourcePath as jest.Mock).mockReturnValue({
      path: '/workspace/force-app/main/default',
      exists: true
    });
    setupPreviewOrgMock.mockResolvedValue(orgUtils);
    plugin.getMetadataUIURL.mockRejectedValue(new Error('Cannot resolve metadata URL'));
    const handler = getHandler();

    await handler();

    expect(uiService.showError).toHaveBeenCalledWith('Cannot resolve metadata URL');
  });

  it('prevents multiple simultaneous executions', async () => {
    const orgUtils = { getFrontdoorUrl: getFrontdoorUrlMock, querySingleRecord: jest.fn() };
    (WorkspaceHelper.getActiveFilePath as jest.Mock).mockReturnValue('/tmp/MyClass.cls');
    pluginManager.findPluginForFile.mockReturnValue(plugin);
    (WorkspaceHelper.getProjectSourcePath as jest.Mock).mockReturnValue({
      path: '/workspace/force-app/main/default',
      exists: true
    });

    let resolveSetup: (value: any) => void;
    const slowSetup = new Promise(resolve => {
      resolveSetup = resolve;
    });
    setupPreviewOrgMock.mockReturnValue(slowSetup);
    plugin.getMetadataUIURL.mockResolvedValue('/lightning/setup/path');

    const handler = getHandler();
    const firstExecution = handler();
    await handler();
    // Let the first handler progress through its awaits (resolver -> Org.create -> setupPreviewOrg)
    await new Promise(resolve => setImmediate(resolve));

    expect(uiService.showInfo).toHaveBeenCalledWith(
      'A preview is already in progress. Please wait for it to complete.'
    );
    expect(setupPreviewOrgMock).toHaveBeenCalledTimes(1);

    resolveSetup!(orgUtils);
    await firstExecution;

    expect(getFrontdoorUrlMock).toHaveBeenCalledWith('/lightning/setup/path');
  });
});

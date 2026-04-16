import * as vscode from 'vscode';
import { previewMetadata } from '../../src/commands/previewMetadata';
import { WorkspaceHelper } from '../../src/utils/workspaceHelper';
import { OrgUtilsImpl, PreviewOrchestrator } from '@salesforce/salesforcedx-preview-org-utils';

jest.mock('@salesforce/salesforcedx-preview-core', () => ({
  Logger: class {
    info = jest.fn();
    warn = jest.fn();
    error = jest.fn();
  }
}));

jest.mock('@salesforce/salesforcedx-preview-org-utils', () => ({
  PreviewOrchestrator: jest.fn(),
  OrgUtilsImpl: jest.fn()
}));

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
  const plugin = {
    metadata: { name: 'Apex Class', assignPermsets: true },
    getMetadataUIURL: jest.fn()
  };
  const pluginManager = {
    findPluginForFile: jest.fn()
  };

  const setupPreviewOrgMock = jest.fn();
  const getFrontdoorUrlMock = jest.fn();
  const executeCommandMock = vscode.commands.executeCommand as jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
    getFrontdoorUrlMock.mockResolvedValue('https://test.salesforce.com/secur/frontdoor.jsp');
    (vscode.commands.registerCommand as jest.Mock).mockReturnValue(mockDisposable);
    (PreviewOrchestrator as jest.Mock).mockImplementation(() => ({
      setupPreviewOrg: setupPreviewOrgMock
    }));
    (OrgUtilsImpl as jest.Mock).mockImplementation(() => ({
      getFrontdoorUrl: getFrontdoorUrlMock
    }));
  });

  const getHandler = () => {
    previewMetadata(pluginManager as any, uiService as any, orgManager as any);
    expect(vscode.commands.registerCommand).toHaveBeenCalledWith('sf.metadata.preview', expect.any(Function));
    return (vscode.commands.registerCommand as jest.Mock).mock.calls[0][1] as (uri?: vscode.Uri) => Promise<void>;
  };

  it('returns the command disposable from registerCommand', () => {
    const result = previewMetadata(pluginManager as any, uiService as any, orgManager as any);
    expect(result).toBe(mockDisposable);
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

  it('shows warning when workspace folder is not available', async () => {
    (WorkspaceHelper.getActiveFilePath as jest.Mock).mockReturnValue('/tmp/MyClass.cls');
    pluginManager.findPluginForFile.mockReturnValue(plugin);
    (WorkspaceHelper.getProjectSourcePath as jest.Mock).mockReturnValue(undefined);
    const handler = getHandler();

    await handler();

    expect(uiService.showWarning).toHaveBeenCalledWith('No workspace folder found');
  });

  it('shows warning when project source path does not exist', async () => {
    (WorkspaceHelper.getActiveFilePath as jest.Mock).mockReturnValue('/tmp/MyClass.cls');
    pluginManager.findPluginForFile.mockReturnValue(plugin);
    (WorkspaceHelper.getProjectSourcePath as jest.Mock).mockReturnValue({
      path: '/workspace/force-app/main/default',
      exists: false
    });
    const handler = getHandler();

    await handler();

    expect(uiService.showWarning).toHaveBeenCalledWith(
      'Project source path does not exist: /workspace/force-app/main/default'
    );
  });

  it('stops when preview org setup fails', async () => {
    (WorkspaceHelper.getActiveFilePath as jest.Mock).mockReturnValue('/tmp/MyClass.cls');
    pluginManager.findPluginForFile.mockReturnValue(plugin);
    (WorkspaceHelper.getProjectSourcePath as jest.Mock).mockReturnValue({
      path: '/workspace/force-app/main/default',
      exists: true
    });
    setupPreviewOrgMock.mockResolvedValue(undefined);
    const handler = getHandler();

    await handler();

    expect(setupPreviewOrgMock).toHaveBeenCalledWith('/workspace/force-app/main/default', true);
    expect(OrgUtilsImpl).not.toHaveBeenCalled();
  });

  it('defaults assignPermsets to false when plugin metadata omits it', async () => {
    const pluginWithoutPermsetFlag = {
      metadata: { name: 'Flow' },
      getMetadataUIURL: jest.fn()
    };
    const org = { getUsername: jest.fn().mockReturnValue('preview@example.com') };
    (WorkspaceHelper.getActiveFilePath as jest.Mock).mockReturnValue('/tmp/Test.flow-meta.xml');
    pluginManager.findPluginForFile.mockReturnValue(pluginWithoutPermsetFlag);
    (WorkspaceHelper.getProjectSourcePath as jest.Mock).mockReturnValue({
      path: '/workspace/force-app/main/default',
      exists: true
    });
    setupPreviewOrgMock.mockResolvedValue(org);
    pluginWithoutPermsetFlag.getMetadataUIURL.mockResolvedValue('/lightning/setup/path');
    const handler = getHandler();

    await handler();

    expect(setupPreviewOrgMock).toHaveBeenCalledWith('/workspace/force-app/main/default', false);
  });

  it('opens org UI when orchestration and plugin URL resolution succeed', async () => {
    const org = { getUsername: jest.fn().mockReturnValue('preview@example.com') };
    (WorkspaceHelper.getActiveFilePath as jest.Mock).mockReturnValue('/tmp/MyClass.cls');
    pluginManager.findPluginForFile.mockReturnValue(plugin);
    (WorkspaceHelper.getProjectSourcePath as jest.Mock).mockReturnValue({
      path: '/workspace/force-app/main/default',
      exists: true
    });
    setupPreviewOrgMock.mockResolvedValue(org);
    plugin.getMetadataUIURL.mockResolvedValue('/lightning/setup/path');
    const handler = getHandler();

    await handler();

    expect(OrgUtilsImpl).toHaveBeenCalledWith(org);
    expect(plugin.getMetadataUIURL).toHaveBeenCalledWith(expect.any(Object), '/tmp/MyClass.cls');
    expect(getFrontdoorUrlMock).toHaveBeenCalledWith('/lightning/setup/path');
    expect(executeCommandMock).toHaveBeenCalledWith(
      'simpleBrowser.show',
      'https://test.salesforce.com/secur/frontdoor.jsp'
    );
  });

  it('shows plugin errors when metadata URL resolution fails', async () => {
    const org = { getUsername: jest.fn().mockReturnValue('preview@example.com') };
    (WorkspaceHelper.getActiveFilePath as jest.Mock).mockReturnValue('/tmp/MyClass.cls');
    pluginManager.findPluginForFile.mockReturnValue(plugin);
    (WorkspaceHelper.getProjectSourcePath as jest.Mock).mockReturnValue({
      path: '/workspace/force-app/main/default',
      exists: true
    });
    setupPreviewOrgMock.mockResolvedValue(org);
    plugin.getMetadataUIURL.mockRejectedValue(new Error('Cannot resolve metadata URL'));
    const handler = getHandler();

    await handler();

    expect(uiService.showError).toHaveBeenCalledWith('Cannot resolve metadata URL');
  });

  it('shows stringified non-Error throwables', async () => {
    const org = { getUsername: jest.fn().mockReturnValue('preview@example.com') };
    (WorkspaceHelper.getActiveFilePath as jest.Mock).mockReturnValue('/tmp/MyClass.cls');
    pluginManager.findPluginForFile.mockReturnValue(plugin);
    (WorkspaceHelper.getProjectSourcePath as jest.Mock).mockReturnValue({
      path: '/workspace/force-app/main/default',
      exists: true
    });
    setupPreviewOrgMock.mockResolvedValue(org);
    plugin.getMetadataUIURL.mockRejectedValue('raw string failure');
    const handler = getHandler();

    await handler();

    expect(uiService.showError).toHaveBeenCalledWith('raw string failure');
  });

  it('prevents multiple simultaneous executions', async () => {
    const org = { getUsername: jest.fn().mockReturnValue('preview@example.com') };
    (WorkspaceHelper.getActiveFilePath as jest.Mock).mockReturnValue('/tmp/MyClass.cls');
    pluginManager.findPluginForFile.mockReturnValue(plugin);
    (WorkspaceHelper.getProjectSourcePath as jest.Mock).mockReturnValue({
      path: '/workspace/force-app/main/default',
      exists: true
    });

    // Make setupPreviewOrg slow to ensure overlap
    let resolveSetup: (value: any) => void;
    const slowSetup = new Promise(resolve => {
      resolveSetup = resolve;
    });
    setupPreviewOrgMock.mockReturnValue(slowSetup);
    plugin.getMetadataUIURL.mockResolvedValue('/lightning/setup/path');

    const handler = getHandler();

    // Start first execution
    const firstExecution = handler();

    // Try to execute again while first is still running
    await handler();

    // Second call should have been blocked
    expect(uiService.showInfo).toHaveBeenCalledWith('Preview is already in progress');
    expect(setupPreviewOrgMock).toHaveBeenCalledTimes(1);

    // Complete the first execution
    resolveSetup!(org);
    await firstExecution;

    // Verify first execution completed successfully
    expect(getFrontdoorUrlMock).toHaveBeenCalledWith('/lightning/setup/path');
    expect(executeCommandMock).toHaveBeenCalledWith(
      'simpleBrowser.show',
      'https://test.salesforce.com/secur/frontdoor.jsp'
    );
  });

  it('allows new execution after previous one completes successfully', async () => {
    const org = { getUsername: jest.fn().mockReturnValue('preview@example.com') };
    (WorkspaceHelper.getActiveFilePath as jest.Mock).mockReturnValue('/tmp/MyClass.cls');
    pluginManager.findPluginForFile.mockReturnValue(plugin);
    (WorkspaceHelper.getProjectSourcePath as jest.Mock).mockReturnValue({
      path: '/workspace/force-app/main/default',
      exists: true
    });
    setupPreviewOrgMock.mockResolvedValue(org);
    plugin.getMetadataUIURL.mockResolvedValue('/lightning/setup/path');

    const handler = getHandler();

    // First execution
    await handler();
    expect(setupPreviewOrgMock).toHaveBeenCalledTimes(1);
    expect(getFrontdoorUrlMock).toHaveBeenCalledTimes(1);

    // Second execution after first completes
    await handler();
    expect(setupPreviewOrgMock).toHaveBeenCalledTimes(2);
    expect(getFrontdoorUrlMock).toHaveBeenCalledTimes(2);
  });

  it('allows new execution after previous one fails', async () => {
    const org = { getUsername: jest.fn().mockReturnValue('preview@example.com') };
    (WorkspaceHelper.getActiveFilePath as jest.Mock).mockReturnValue('/tmp/MyClass.cls');
    pluginManager.findPluginForFile.mockReturnValue(plugin);
    (WorkspaceHelper.getProjectSourcePath as jest.Mock).mockReturnValue({
      path: '/workspace/force-app/main/default',
      exists: true
    });
    setupPreviewOrgMock.mockResolvedValue(org);
    plugin.getMetadataUIURL.mockRejectedValueOnce(new Error('First attempt failed'));
    plugin.getMetadataUIURL.mockResolvedValueOnce('/lightning/setup/path');

    const handler = getHandler();

    // First execution fails
    await handler();
    expect(uiService.showError).toHaveBeenCalledWith('First attempt failed');
    expect(getFrontdoorUrlMock).not.toHaveBeenCalled();

    // Second execution after first fails - should succeed
    await handler();
    expect(getFrontdoorUrlMock).toHaveBeenCalledWith('/lightning/setup/path');
    expect(executeCommandMock).toHaveBeenCalledWith(
      'simpleBrowser.show',
      'https://test.salesforce.com/secur/frontdoor.jsp'
    );
  });

  it('allows new execution after previous one exits early', async () => {
    (WorkspaceHelper.getActiveFilePath as jest.Mock).mockReturnValueOnce(undefined);
    (WorkspaceHelper.getActiveFilePath as jest.Mock).mockReturnValueOnce('/tmp/MyClass.cls');
    pluginManager.findPluginForFile.mockReturnValue(plugin);
    (WorkspaceHelper.getProjectSourcePath as jest.Mock).mockReturnValue({
      path: '/workspace/force-app/main/default',
      exists: true
    });
    const org = { getUsername: jest.fn().mockReturnValue('preview@example.com') };
    setupPreviewOrgMock.mockResolvedValue(org);
    plugin.getMetadataUIURL.mockResolvedValue('/lightning/setup/path');

    const handler = getHandler();

    // First execution exits early (no file)
    await handler();
    expect(uiService.showError).toHaveBeenCalledWith('No file selected for preview');

    // Second execution should proceed normally
    await handler();
    expect(getFrontdoorUrlMock).toHaveBeenCalledWith('/lightning/setup/path');
    expect(executeCommandMock).toHaveBeenCalledWith(
      'simpleBrowser.show',
      'https://test.salesforce.com/secur/frontdoor.jsp'
    );
  });
});

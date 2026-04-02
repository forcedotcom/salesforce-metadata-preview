import { FlowMetadata } from '../../src/metadata/flow';
import { OrgUtils, Logger } from '@salesforce/salesforcedx-preview-core';
import { Org } from '@salesforce/core';

describe('FlowMetadata', () => {
  let plugin: FlowMetadata;
  let mockOrgUtils: OrgUtils;
  let mockOutputChannel: any;

  beforeEach(() => {
    mockOutputChannel = {
      appendLine: jest.fn(),
      show: jest.fn(),
      dispose: jest.fn()
    };
    Logger.initializeOutputChannel(mockOutputChannel);

    plugin = new FlowMetadata();
    mockOrgUtils = {
      org: {} as Org,
      uiService: {
        showError: jest.fn(),
        showWarning: jest.fn(),
        showInfo: jest.fn(),
        withProgress: jest.fn()
      },
      querySingleRecord: jest.fn(),
      openOrgUI: jest.fn()
    };
  });

  afterEach(() => {
    Logger.disposeOutputChannel();
  });

  describe('metadata', () => {
    it('should have correct plugin metadata', () => {
      expect(plugin.metadata).toEqual({
        id: 'salesforce.flow',
        name: 'Flow',
        version: '1.0.0',
        description: 'Preview Flow in Flow Builder',
        author: 'Salesforce',
        filePatterns: ['**/*.flow-meta.xml'],
        supportsPreviewInIDE: false,
        assignPermsets: false
      });
    });
  });

  describe('getMetadataUIURL', () => {
    it('should generate correct URL for valid flow', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue({
        DurableId: '301xx000000000001'
      });

      const url = await plugin.getMetadataUIURL(mockOrgUtils, '/force-app/main/default/flows/TestFlow.flow-meta.xml');

      expect(url).toBe('/builder_platform_interaction/flowBuilder.app?flowId=301xx000000000001');
      expect(mockOrgUtils.querySingleRecord).toHaveBeenCalledWith(
        "SELECT DurableId FROM FlowVersionView WHERE FlowDefinitionView.ApiName = 'TestFlow' ORDER BY VersionNumber DESC LIMIT 1",
        { tooling: false }
      );
    });

    it('should handle flows with underscores', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue({
        DurableId: '301xx000000000002'
      });

      const url = await plugin.getMetadataUIURL(
        mockOrgUtils,
        '/force-app/main/default/flows/Test_Flow_Name.flow-meta.xml'
      );

      expect(url).toBe('/builder_platform_interaction/flowBuilder.app?flowId=301xx000000000002');
      expect(mockOrgUtils.querySingleRecord).toHaveBeenCalledWith(
        "SELECT DurableId FROM FlowVersionView WHERE FlowDefinitionView.ApiName = 'Test_Flow_Name' ORDER BY VersionNumber DESC LIMIT 1",
        { tooling: false }
      );
    });

    it('should escape single quotes in flow name', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue({
        DurableId: '301xx000000000003'
      });

      await plugin.getMetadataUIURL(mockOrgUtils, "/force-app/main/default/flows/Test'Flow.flow-meta.xml");

      expect(mockOrgUtils.querySingleRecord).toHaveBeenCalledWith(
        "SELECT DurableId FROM FlowVersionView WHERE FlowDefinitionView.ApiName = 'Test\\'Flow' ORDER BY VersionNumber DESC LIMIT 1",
        { tooling: false }
      );
    });

    it('should throw error when flow is not found', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue(undefined);

      await expect(
        plugin.getMetadataUIURL(mockOrgUtils, '/force-app/main/default/flows/NonExistent.flow-meta.xml')
      ).rejects.toThrow("Flow 'NonExistent' not found in org");
    });

    it('should throw error when query fails', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockRejectedValue(new Error('Query failed'));

      await expect(
        plugin.getMetadataUIURL(mockOrgUtils, '/force-app/main/default/flows/TestFlow.flow-meta.xml')
      ).rejects.toThrow("Flow 'TestFlow' not found in org");
    });

    it('should throw error for invalid file path', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue(undefined);

      await expect(plugin.getMetadataUIURL(mockOrgUtils, '/invalid/path.txt')).rejects.toThrow(
        "Flow 'path.txt' not found in org"
      );
    });

    it('should handle file path with multiple directories', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue({
        DurableId: '301xx000000000004'
      });

      const url = await plugin.getMetadataUIURL(
        mockOrgUtils,
        '/force-app/main/default/flows/account/AccountFlow.flow-meta.xml'
      );

      expect(url).toBe('/builder_platform_interaction/flowBuilder.app?flowId=301xx000000000004');
    });

    it('should use latest version of flow (ORDER BY VersionNumber DESC LIMIT 1)', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue({
        DurableId: '301xx000000000005'
      });

      await plugin.getMetadataUIURL(mockOrgUtils, '/force-app/main/default/flows/VersionedFlow.flow-meta.xml');

      const queryCall = (mockOrgUtils.querySingleRecord as jest.Mock).mock.calls[0][0];
      expect(queryCall).toContain('ORDER BY VersionNumber DESC LIMIT 1');
    });

    it('should handle flow query returning null DurableId', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue({ DurableId: null });

      await expect(
        plugin.getMetadataUIURL(mockOrgUtils, '/force-app/main/default/flows/TestFlow.flow-meta.xml')
      ).rejects.toThrow("Flow 'TestFlow' not found in org");
    });

    it('should throw error for empty file path', async () => {
      await expect(plugin.getMetadataUIURL(mockOrgUtils, '')).rejects.toThrow(
        'Unable to determine flow name from file path'
      );
    });

    it('should throw error for file path that results in empty name', async () => {
      await expect(plugin.getMetadataUIURL(mockOrgUtils, '.flow-meta.xml')).rejects.toThrow(
        'Unable to determine flow name from file path'
      );
    });
  });
});

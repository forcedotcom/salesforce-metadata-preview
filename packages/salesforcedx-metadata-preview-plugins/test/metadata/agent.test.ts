import { AgentMetadata } from '../../src/metadata/agent';
import { OrgUtils, Logger } from '@salesforce/salesforcedx-preview-core';
import { Org } from '@salesforce/core';

describe('AgentMetadata', () => {
  let plugin: AgentMetadata;
  let mockOrgUtils: OrgUtils;
  let mockOutputChannel: any;

  beforeEach(() => {
    mockOutputChannel = {
      appendLine: jest.fn(),
      show: jest.fn(),
      dispose: jest.fn()
    };
    Logger.initializeOutputChannel(mockOutputChannel);

    plugin = new AgentMetadata();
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
        id: 'salesforce.agent',
        name: 'Agent',
        version: '1.0.0',
        description: 'Preview Agent in Agentforce Builder',
        author: 'Salesforce',
        filePatterns: ['**/*.bot-meta.xml'],
        supportsPreviewInIDE: false,
        assignPermsets: false
      });
    });
  });

  describe('getMetadataUIURL', () => {
    it('should generate correct URL for valid agent', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue({
        Id: '0Xx000000000001AAA'
      });

      const url = await plugin.getMetadataUIURL(mockOrgUtils, '/force-app/main/default/bots/SupportBot.bot-meta.xml');

      expect(url).toBe('/AiCopilot/copilotStudio.app#/copilot/builder?copilotId=0Xx000000000001AAA');
      expect(mockOrgUtils.querySingleRecord).toHaveBeenCalledWith(
        "SELECT Id FROM BotDefinition WHERE DeveloperName='SupportBot'",
        {
          tooling: false
        }
      );
    });

    it('should handle bots with underscores', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue({
        Id: '0Xx000000000002AAA'
      });

      const url = await plugin.getMetadataUIURL(
        mockOrgUtils,
        '/force-app/main/default/bots/Support_Service_Bot.bot-meta.xml'
      );

      expect(url).toBe('/AiCopilot/copilotStudio.app#/copilot/builder?copilotId=0Xx000000000002AAA');
      expect(mockOrgUtils.querySingleRecord).toHaveBeenCalledWith(
        "SELECT Id FROM BotDefinition WHERE DeveloperName='Support_Service_Bot'",
        {
          tooling: false
        }
      );
    });

    it('should escape single quotes in bot name', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue({
        Id: '0Xx000000000003AAA'
      });

      await plugin.getMetadataUIURL(mockOrgUtils, "/force-app/main/default/bots/Test'Bot.bot-meta.xml");

      expect(mockOrgUtils.querySingleRecord).toHaveBeenCalledWith(
        "SELECT Id FROM BotDefinition WHERE DeveloperName='Test\\'Bot'",
        {
          tooling: false
        }
      );
    });

    it('should use standard API (not tooling) for query', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue({
        Id: '0Xx000000000004AAA'
      });

      await plugin.getMetadataUIURL(mockOrgUtils, '/force-app/main/default/bots/TestBot.bot-meta.xml');

      expect(mockOrgUtils.querySingleRecord).toHaveBeenCalledWith(expect.any(String), { tooling: false });
    });

    it('should throw error when bot is not found', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue(undefined);

      await expect(
        plugin.getMetadataUIURL(mockOrgUtils, '/force-app/main/default/bots/NonExistent.bot-meta.xml')
      ).rejects.toThrow("Bot 'NonExistent' not found in org");
    });

    it('should throw error when query fails', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockRejectedValue(new Error('Query failed'));

      await expect(
        plugin.getMetadataUIURL(mockOrgUtils, '/force-app/main/default/bots/TestBot.bot-meta.xml')
      ).rejects.toThrow("Bot 'TestBot' not found in org");
    });

    it('should throw error for invalid file path', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue(undefined);

      await expect(plugin.getMetadataUIURL(mockOrgUtils, '/invalid/path.txt')).rejects.toThrow(
        "Bot 'path.txt' not found in org"
      );
    });

    it('should handle file path with multiple directories', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue({
        Id: '0Xx000000000005AAA'
      });

      const url = await plugin.getMetadataUIURL(
        mockOrgUtils,
        '/force-app/main/default/bots/service/SupportBot.bot-meta.xml'
      );

      expect(url).toBe('/AiCopilot/copilotStudio.app#/copilot/builder?copilotId=0Xx000000000005AAA');
    });

    it('should handle bot query returning null Id', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue({ Id: null });

      await expect(
        plugin.getMetadataUIURL(mockOrgUtils, '/force-app/main/default/bots/TestBot.bot-meta.xml')
      ).rejects.toThrow("Bot 'TestBot' not found in org");
    });

    it('should throw error for empty file path', async () => {
      await expect(plugin.getMetadataUIURL(mockOrgUtils, '')).rejects.toThrow(
        'Unable to determine bot name from file path'
      );
    });

    it('should throw error for file path that results in empty name', async () => {
      await expect(plugin.getMetadataUIURL(mockOrgUtils, '.bot-meta.xml')).rejects.toThrow(
        'Unable to determine bot name from file path'
      );
    });
  });
});

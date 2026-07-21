import * as fs from 'fs';
import { CustomAppMetadata } from '../../src/plugins/customApp';
import { PluginOrgContext } from '../../src/sdk';
import { createStubLogger } from '../helpers/loggerTestUtils';

jest.mock('fs');

describe('CustomAppMetadata', () => {
  let plugin: CustomAppMetadata;
  let mockOrgUtils: PluginOrgContext;
  const mockReadFileSync = fs.readFileSync as jest.MockedFunction<typeof fs.readFileSync>;

  beforeEach(() => {
    plugin = new CustomAppMetadata();
    mockOrgUtils = {
      querySingleRecord: jest.fn(),
      logger: createStubLogger()
    };
    // Default: the app-meta.xml is a plain (non-UIBundle) Lightning app, so the
    // existing DurableId-based behavior is exercised unless a test opts into a
    // UIBundle source below.
    mockReadFileSync.mockReturnValue('<CustomApplication></CustomApplication>');
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('metadata', () => {
    it('should have correct plugin metadata', () => {
      expect(plugin.metadata).toEqual({
        id: 'salesforce.customApplication',
        name: 'Custom Application',
        version: '1.0.0',
        description: 'Preview and manage Salesforce Custom Applications',
        author: 'Salesforce',
        filePatterns: ['**/*.app-meta.xml'],
        assignPermsets: true
      });
    });

    it('should have assignPermsets set to true', () => {
      expect(plugin.metadata.assignPermsets).toBe(true);
    });
  });

  describe('getMetadataUIURL', () => {
    it('should generate correct URL when found by DeveloperName', async () => {
      mockOrgUtils.querySingleRecord = jest
        .fn()
        .mockResolvedValueOnce({ DurableId: '06m000000000001AAA' })
        .mockResolvedValueOnce(undefined);

      const url = await plugin.getMetadataUIURL(
        mockOrgUtils,
        '/force-app/main/default/applications/MyApp.app-meta.xml'
      );

      expect(url).toBe('/lightning/app/06m000000000001AAA');
      expect(mockOrgUtils.querySingleRecord).toHaveBeenCalledWith(
        "SELECT DurableId FROM AppDefinition WHERE DeveloperName = 'MyApp'",
        {
          tooling: false
        }
      );
    });

    it('should generate correct URL when found by Label', async () => {
      mockOrgUtils.querySingleRecord = jest
        .fn()
        .mockResolvedValueOnce(undefined)
        .mockResolvedValueOnce({ DurableId: '06m000000000002AAA' });

      const url = await plugin.getMetadataUIURL(
        mockOrgUtils,
        '/force-app/main/default/applications/SalesApp.app-meta.xml'
      );

      expect(url).toBe('/lightning/app/06m000000000002AAA');
      expect(mockOrgUtils.querySingleRecord).toHaveBeenCalledWith(
        "SELECT DurableId FROM AppDefinition WHERE DeveloperName = 'SalesApp'",
        {
          tooling: false
        }
      );
      expect(mockOrgUtils.querySingleRecord).toHaveBeenCalledWith(
        "SELECT DurableId FROM AppDefinition WHERE Label = 'SalesApp'",
        {
          tooling: false
        }
      );
    });

    it('should try DeveloperName query first, then Label query', async () => {
      mockOrgUtils.querySingleRecord = jest
        .fn()
        .mockResolvedValueOnce(undefined)
        .mockResolvedValueOnce({ DurableId: '06m000000000003AAA' });

      await plugin.getMetadataUIURL(mockOrgUtils, '/force-app/main/default/applications/TestApp.app-meta.xml');

      expect(mockOrgUtils.querySingleRecord).toHaveBeenNthCalledWith(
        1,
        "SELECT DurableId FROM AppDefinition WHERE DeveloperName = 'TestApp'",
        { tooling: false }
      );
      expect(mockOrgUtils.querySingleRecord).toHaveBeenNthCalledWith(
        2,
        "SELECT DurableId FROM AppDefinition WHERE Label = 'TestApp'",
        { tooling: false }
      );
    });

    it('should escape single quotes in app name', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValueOnce({ DurableId: '06m000000000004AAA' });

      await plugin.getMetadataUIURL(mockOrgUtils, "/force-app/main/default/applications/Test'App.app-meta.xml");

      expect(mockOrgUtils.querySingleRecord).toHaveBeenCalledWith(
        "SELECT DurableId FROM AppDefinition WHERE DeveloperName = 'Test\\'App'",
        {
          tooling: false
        }
      );
    });

    it('strips the .app-meta.xml suffix via path.basename (consistent with the other plugins)', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValueOnce({ DurableId: '06m00000000000WAAY' });

      await plugin.getMetadataUIURL(mockOrgUtils, '/force-app/main/default/applications/MyApp.app-meta.xml');

      expect(mockOrgUtils.querySingleRecord).toHaveBeenCalledWith(
        "SELECT DurableId FROM AppDefinition WHERE DeveloperName = 'MyApp'",
        { tooling: false }
      );
    });

    it('escapes a backslash in the app name so it cannot break out of the SOQL literal', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValueOnce({ DurableId: '06m00000000000BAAY' });

      await plugin.getMetadataUIURL(mockOrgUtils, "/force-app/main/default/applications/Bad\\'App.app-meta.xml");

      expect(mockOrgUtils.querySingleRecord).toHaveBeenCalledWith(
        "SELECT DurableId FROM AppDefinition WHERE DeveloperName = 'Bad\\\\\\'App'",
        { tooling: false }
      );
    });

    it('should use standard API (not tooling) for queries', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValueOnce({ DurableId: '06m000000000005AAA' });

      await plugin.getMetadataUIURL(mockOrgUtils, '/force-app/main/default/applications/TestApp.app-meta.xml');

      expect(mockOrgUtils.querySingleRecord).toHaveBeenCalledWith(expect.any(String), { tooling: false });
    });

    it('should throw error when app is not found', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue(undefined);

      await expect(
        plugin.getMetadataUIURL(mockOrgUtils, '/force-app/main/default/applications/NonExistent.app-meta.xml')
      ).rejects.toThrow("App 'NonExistent' not found in org");
    });

    it('propagates a real query failure instead of misreporting it as "not found"', async () => {
      // A real failure on the first (DeveloperName) query must propagate as
      // itself — NOT be swallowed and reported as "App not found". It also must
      // NOT fall through to the Label query (that would mask the real error).
      mockOrgUtils.querySingleRecord = jest.fn().mockRejectedValue(new Error('INVALID_SESSION_ID'));

      await expect(
        plugin.getMetadataUIURL(mockOrgUtils, '/force-app/main/default/applications/TestApp.app-meta.xml')
      ).rejects.toThrow('INVALID_SESSION_ID');
      // Stops at the first query; does not mask the error by trying the Label query.
      expect(mockOrgUtils.querySingleRecord).toHaveBeenCalledTimes(1);
    });

    it('propagates an ambiguous Label match (MultipleRecords) rather than silently picking one', async () => {
      // DeveloperName (unique) misses, so we try the non-unique Label query; if
      // that matches >1 app, querySingleRecord rejects with MultipleRecords. We
      // surface it instead of silently resolving the wrong app's DurableId.
      const multiple = Object.assign(new Error('The query returned more than 1 record'), {
        name: 'SingleRecordQuery_MultipleRecords'
      });
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(multiple);

      await expect(
        plugin.getMetadataUIURL(mockOrgUtils, '/force-app/main/default/applications/TestApp.app-meta.xml')
      ).rejects.toThrow('The query returned more than 1 record');
    });

    it('falls through to the Label query when DeveloperName matches no rows (undefined)', async () => {
      // undefined = a genuine no-rows result (NoRecords), so it's correct to try
      // the Label query next. This is distinct from a thrown error (above).
      mockOrgUtils.querySingleRecord = jest
        .fn()
        .mockResolvedValueOnce(undefined)
        .mockResolvedValueOnce({ DurableId: '06m000000000006AAA' });

      const url = await plugin.getMetadataUIURL(
        mockOrgUtils,
        '/force-app/main/default/applications/TestApp.app-meta.xml'
      );

      expect(url).toBe('/lightning/app/06m000000000006AAA');
      expect(mockOrgUtils.querySingleRecord).toHaveBeenCalledTimes(2);
    });

    it('should throw error for invalid file path', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue(undefined);

      await expect(plugin.getMetadataUIURL(mockOrgUtils, '/invalid/path.txt')).rejects.toThrow(
        "App 'path.txt' not found in org"
      );
    });

    it('should throw error for file path without extension', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue(undefined);

      await expect(plugin.getMetadataUIURL(mockOrgUtils, '/force-app/main/default/applications/MyApp')).rejects.toThrow(
        "App 'MyApp' not found in org"
      );
    });

    it('should handle file path with multiple directories', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValueOnce({ DurableId: '06m000000000007AAA' });

      const url = await plugin.getMetadataUIURL(
        mockOrgUtils,
        '/force-app/main/default/applications/custom/SalesApp.app-meta.xml'
      );

      expect(url).toBe('/lightning/app/06m000000000007AAA');
    });

    it('should handle app query returning null DurableId', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue({ DurableId: null });

      await expect(
        plugin.getMetadataUIURL(mockOrgUtils, '/force-app/main/default/applications/TestApp.app-meta.xml')
      ).rejects.toThrow("App 'TestApp' not found in org");
    });

    it('should return immediately when DeveloperName query succeeds', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValueOnce({ DurableId: '06m000000000008AAA' });

      const url = await plugin.getMetadataUIURL(
        mockOrgUtils,
        '/force-app/main/default/applications/QuickApp.app-meta.xml'
      );

      expect(url).toBe('/lightning/app/06m000000000008AAA');
      expect(mockOrgUtils.querySingleRecord).toHaveBeenCalledTimes(1);
    });

    it('should handle empty result from query', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue({});

      await expect(
        plugin.getMetadataUIURL(mockOrgUtils, '/force-app/main/default/applications/TestApp.app-meta.xml')
      ).rejects.toThrow("App 'TestApp' not found in org");
    });

    it('should throw error for empty file path', async () => {
      await expect(plugin.getMetadataUIURL(mockOrgUtils, '')).rejects.toThrow(
        'Unable to determine app name from file path'
      );
    });

    it('should throw error for file path that results in empty name', async () => {
      await expect(plugin.getMetadataUIURL(mockOrgUtils, '/')).rejects.toThrow(
        'Unable to determine app name from file path'
      );
    });
  });

  describe('getMetadataUIURL — UIBundle apps (W-23272084)', () => {
    const UIBUNDLE_XML = '<CustomApplication><uiBundle>c__MyApp</uiBundle></CustomApplication>';
    const PLAIN_XML = '<CustomApplication><navType>Standard</navType></CustomApplication>';

    it('returns AppMenuItem.StartUrl verbatim for a UIBundle-backed app (never the DurableId path)', async () => {
      mockReadFileSync.mockReturnValue(UIBUNDLE_XML);
      const startUrl = 'https://my-org--c.sandbox.my.salesforce-setup.app/app/c__MyApp';
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValueOnce({ StartUrl: startUrl });

      const url = await plugin.getMetadataUIURL(
        mockOrgUtils,
        '/force-app/main/default/applications/MyApp.app-meta.xml'
      );

      expect(url).toBe(startUrl);
      // Resolves via AppMenuItem (standard API), keyed on the app dev-name.
      expect(mockOrgUtils.querySingleRecord).toHaveBeenCalledWith(
        "SELECT StartUrl FROM AppMenuItem WHERE Name = 'MyApp' LIMIT 1",
        { tooling: false }
      );
      // Never falls back to the AppDefinition/DurableId query on the happy path.
      expect(mockOrgUtils.querySingleRecord).toHaveBeenCalledTimes(1);
    });

    it('does NOT read StartUrl for a plain (non-UIBundle) Lightning app — keeps the DurableId path', async () => {
      mockReadFileSync.mockReturnValue(PLAIN_XML);
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValueOnce({ DurableId: '06m000000000009AAA' });

      const url = await plugin.getMetadataUIURL(
        mockOrgUtils,
        '/force-app/main/default/applications/PlainApp.app-meta.xml'
      );

      expect(url).toBe('/lightning/app/06m000000000009AAA');
      expect(mockOrgUtils.querySingleRecord).toHaveBeenCalledWith(
        "SELECT DurableId FROM AppDefinition WHERE DeveloperName = 'PlainApp'",
        { tooling: false }
      );
      // The AppMenuItem query is never issued for a plain app.
      expect(mockOrgUtils.querySingleRecord).not.toHaveBeenCalledWith(
        expect.stringContaining('AppMenuItem'),
        expect.anything()
      );
    });

    it('falls back to /lightning/app/<DurableId> when a UIBundle app has no AppMenuItem row', async () => {
      mockReadFileSync.mockReturnValue(UIBUNDLE_XML);
      mockOrgUtils.querySingleRecord = jest
        .fn()
        // AppMenuItem: no row
        .mockResolvedValueOnce(undefined)
        // AppDefinition (DeveloperName): resolves
        .mockResolvedValueOnce({ DurableId: '06m00000000000AAAA' });

      const url = await plugin.getMetadataUIURL(
        mockOrgUtils,
        '/force-app/main/default/applications/MyApp.app-meta.xml'
      );

      expect(url).toBe('/lightning/app/06m00000000000AAAA');
    });

    it('falls back to /lightning/app/<DurableId> when the AppMenuItem query throws (never propagates)', async () => {
      mockReadFileSync.mockReturnValue(UIBUNDLE_XML);
      mockOrgUtils.querySingleRecord = jest
        .fn()
        .mockRejectedValueOnce(new Error('AppMenuItem not queryable yet'))
        .mockResolvedValueOnce({ DurableId: '06m00000000000BAAA' });

      const url = await plugin.getMetadataUIURL(
        mockOrgUtils,
        '/force-app/main/default/applications/MyApp.app-meta.xml'
      );

      expect(url).toBe('/lightning/app/06m00000000000BAAA');
    });

    it('treats an unreadable app-meta.xml as non-UIBundle (safe fallback, no throw)', async () => {
      mockReadFileSync.mockImplementation(() => {
        throw new Error('ENOENT');
      });
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValueOnce({ DurableId: '06m00000000000CAAA' });

      const url = await plugin.getMetadataUIURL(
        mockOrgUtils,
        '/force-app/main/default/applications/MyApp.app-meta.xml'
      );

      expect(url).toBe('/lightning/app/06m00000000000CAAA');
    });

    it('escapes single quotes in the app name for the AppMenuItem query', async () => {
      mockReadFileSync.mockReturnValue(UIBUNDLE_XML);
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValueOnce({ StartUrl: 'https://x/app/c__q' });

      await plugin.getMetadataUIURL(mockOrgUtils, "/force-app/main/default/applications/It's.app-meta.xml");

      expect(mockOrgUtils.querySingleRecord).toHaveBeenCalledWith(
        "SELECT StartUrl FROM AppMenuItem WHERE Name = 'It\\'s' LIMIT 1",
        { tooling: false }
      );
    });
  });
});

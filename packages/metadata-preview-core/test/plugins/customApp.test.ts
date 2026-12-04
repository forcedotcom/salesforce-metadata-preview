import { CustomAppMetadata } from '../../src/plugins/customApp';
import { PluginOrgContext, PluginProjectFiles } from '../../src/sdk';
import { createStubLogger } from '../helpers/loggerTestUtils';

describe('CustomAppMetadata', () => {
  let plugin: CustomAppMetadata;
  let mockOrgUtils: PluginOrgContext;
  // Host file-read capability handed to the plugin (the `Pick<IProjectFiles,'readFile'>`
  // 3rd param). Detection reads app-meta.xml through THIS, never `fs` directly.
  let mockProjectFiles: { readFile: jest.Mock };

  const PLAIN_XML = '<CustomApplication><navType>Standard</navType></CustomApplication>';
  const UIBUNDLE_XML = '<CustomApplication><uiBundle>c__MyApp</uiBundle></CustomApplication>';

  beforeEach(() => {
    plugin = new CustomAppMetadata();
    mockOrgUtils = {
      querySingleRecord: jest.fn(),
      logger: createStubLogger()
    };
    // Default: the app-meta.xml is a plain (non-UIBundle) Lightning app, so the
    // DurableId-based behavior is exercised unless a test opts into UIBundle XML.
    mockProjectFiles = { readFile: jest.fn().mockResolvedValue(PLAIN_XML) };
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
        '/force-app/main/default/applications/MyApp.app-meta.xml',
        mockProjectFiles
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
        '/force-app/main/default/applications/SalesApp.app-meta.xml',
        mockProjectFiles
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

      await plugin.getMetadataUIURL(
        mockOrgUtils,
        '/force-app/main/default/applications/TestApp.app-meta.xml',
        mockProjectFiles
      );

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

      await plugin.getMetadataUIURL(
        mockOrgUtils,
        "/force-app/main/default/applications/Test'App.app-meta.xml",
        mockProjectFiles
      );

      expect(mockOrgUtils.querySingleRecord).toHaveBeenCalledWith(
        "SELECT DurableId FROM AppDefinition WHERE DeveloperName = 'Test\\'App'",
        {
          tooling: false
        }
      );
    });

    it('strips the .app-meta.xml suffix via path.basename (consistent with the other plugins)', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValueOnce({ DurableId: '06m00000000000WAAY' });

      await plugin.getMetadataUIURL(
        mockOrgUtils,
        '/force-app/main/default/applications/MyApp.app-meta.xml',
        mockProjectFiles
      );

      expect(mockOrgUtils.querySingleRecord).toHaveBeenCalledWith(
        "SELECT DurableId FROM AppDefinition WHERE DeveloperName = 'MyApp'",
        { tooling: false }
      );
    });

    it('should use standard API (not tooling) for queries', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValueOnce({ DurableId: '06m000000000005AAA' });

      await plugin.getMetadataUIURL(
        mockOrgUtils,
        '/force-app/main/default/applications/TestApp.app-meta.xml',
        mockProjectFiles
      );

      expect(mockOrgUtils.querySingleRecord).toHaveBeenCalledWith(expect.any(String), { tooling: false });
    });

    it('should throw error when app is not found', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue(undefined);

      await expect(
        plugin.getMetadataUIURL(
          mockOrgUtils,
          '/force-app/main/default/applications/NonExistent.app-meta.xml',
          mockProjectFiles
        )
      ).rejects.toThrow(
        "App 'NonExistent' not found in org. The app may not be deployed or your project does not have the necessary permission sets to view the app."
      );
      expect(mockOrgUtils.logger.error).toHaveBeenCalledWith('App not found in org', { appName: 'NonExistent' });
    });

    it('propagates a real query failure instead of misreporting it as "not found"', async () => {
      // A real failure on the first (DeveloperName) query must propagate as
      // itself — NOT be swallowed and reported as "App not found". It also must
      // NOT fall through to the Label query (that would mask the real error).
      mockOrgUtils.querySingleRecord = jest.fn().mockRejectedValue(new Error('INVALID_SESSION_ID'));

      await expect(
        plugin.getMetadataUIURL(
          mockOrgUtils,
          '/force-app/main/default/applications/TestApp.app-meta.xml',
          mockProjectFiles
        )
      ).rejects.toThrow('INVALID_SESSION_ID');
      // Stops at the first AppDefinition query; does not mask the error by trying
      // the Label query. (Plain app → no AppMenuItem query precedes it.)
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
        plugin.getMetadataUIURL(
          mockOrgUtils,
          '/force-app/main/default/applications/TestApp.app-meta.xml',
          mockProjectFiles
        )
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
        '/force-app/main/default/applications/TestApp.app-meta.xml',
        mockProjectFiles
      );

      expect(url).toBe('/lightning/app/06m000000000006AAA');
      expect(mockOrgUtils.querySingleRecord).toHaveBeenCalledTimes(2);
    });

    it('should throw error for invalid file path', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue(undefined);

      await expect(plugin.getMetadataUIURL(mockOrgUtils, '/invalid/path.txt', mockProjectFiles)).rejects.toThrow(
        "App 'path.txt' not found in org"
      );
    });

    it('should throw error for file path without extension', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue(undefined);

      await expect(
        plugin.getMetadataUIURL(mockOrgUtils, '/force-app/main/default/applications/MyApp', mockProjectFiles)
      ).rejects.toThrow("App 'MyApp' not found in org");
    });

    it('should handle file path with multiple directories', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValueOnce({ DurableId: '06m000000000007AAA' });

      const url = await plugin.getMetadataUIURL(
        mockOrgUtils,
        '/force-app/main/default/applications/custom/SalesApp.app-meta.xml',
        mockProjectFiles
      );

      expect(url).toBe('/lightning/app/06m000000000007AAA');
    });

    it('should handle app query returning null DurableId', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue({ DurableId: null });

      await expect(
        plugin.getMetadataUIURL(
          mockOrgUtils,
          '/force-app/main/default/applications/TestApp.app-meta.xml',
          mockProjectFiles
        )
      ).rejects.toThrow("App 'TestApp' not found in org");
    });

    it('should return immediately when DeveloperName query succeeds', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValueOnce({ DurableId: '06m000000000008AAA' });

      const url = await plugin.getMetadataUIURL(
        mockOrgUtils,
        '/force-app/main/default/applications/QuickApp.app-meta.xml',
        mockProjectFiles
      );

      expect(url).toBe('/lightning/app/06m000000000008AAA');
      // Plain app: one AppDefinition query, and NO preceding AppMenuItem query.
      expect(mockOrgUtils.querySingleRecord).toHaveBeenCalledTimes(1);
    });

    it('should handle empty result from query', async () => {
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValue({});

      await expect(
        plugin.getMetadataUIURL(
          mockOrgUtils,
          '/force-app/main/default/applications/TestApp.app-meta.xml',
          mockProjectFiles
        )
      ).rejects.toThrow("App 'TestApp' not found in org");
    });

    it('should throw error for empty file path', async () => {
      await expect(plugin.getMetadataUIURL(mockOrgUtils, '', mockProjectFiles)).rejects.toThrow(
        'Unable to determine app name from file path'
      );
    });

    it('should throw error for file path that results in empty name', async () => {
      await expect(plugin.getMetadataUIURL(mockOrgUtils, '/', mockProjectFiles)).rejects.toThrow(
        'Unable to determine app name from file path'
      );
    });
  });

  describe('getMetadataUIURL — UIBundle apps (W-23272084)', () => {
    it('returns AppMenuItem.StartUrl verbatim for a UIBundle-backed app (never the DurableId path)', async () => {
      // Detection reads UIBundle XML through the host readFile; StartUrl resolves.
      mockProjectFiles.readFile.mockResolvedValue(UIBUNDLE_XML);
      const startUrl = 'https://my-org--c.sandbox.my.salesforce-setup.app/app/c__MyApp';
      mockOrgUtils.querySingleRecord = jest
        .fn()
        .mockResolvedValueOnce({ DurableId: '06m000000000010AAA' })
        .mockResolvedValueOnce({ StartUrl: startUrl });

      const url = await plugin.getMetadataUIURL(
        mockOrgUtils,
        '/force-app/main/default/applications/MyApp.app-meta.xml',
        mockProjectFiles
      );

      expect(url).toBe(startUrl);
      // Detection went through the host readFile, not `fs`.
      expect(mockProjectFiles.readFile).toHaveBeenCalledWith('/force-app/main/default/applications/MyApp.app-meta.xml');
      // Resolves via AppMenuItem (standard API), keyed on the app dev-name.
      expect(mockOrgUtils.querySingleRecord).toHaveBeenCalledWith(
        "SELECT StartUrl FROM AppMenuItem WHERE Name = 'MyApp' LIMIT 1",
        { tooling: false }
      );
      // AppDefinition existence check runs first, then AppMenuItem; no DurableId fallback URL.
      expect(mockOrgUtils.querySingleRecord).toHaveBeenNthCalledWith(
        1,
        "SELECT DurableId FROM AppDefinition WHERE DeveloperName = 'MyApp'",
        { tooling: false }
      );
      expect(mockOrgUtils.querySingleRecord).toHaveBeenCalledTimes(2);
    });

    it('returns StartUrl for a UIBundle app resolved via the AppDefinition Label fallback', async () => {
      mockProjectFiles.readFile.mockResolvedValue(UIBUNDLE_XML);
      const startUrl = 'https://my-org--c.sandbox.my.salesforce-setup.app/app/c__MyApp';
      mockOrgUtils.querySingleRecord = jest
        .fn()
        // DeveloperName: no row
        .mockResolvedValueOnce(undefined)
        // Label: resolves
        .mockResolvedValueOnce({ DurableId: '06m000000000012AAA' })
        .mockResolvedValueOnce({ StartUrl: startUrl });

      const url = await plugin.getMetadataUIURL(
        mockOrgUtils,
        '/force-app/main/default/applications/MyApp.app-meta.xml',
        mockProjectFiles
      );

      expect(url).toBe(startUrl);
      expect(mockOrgUtils.querySingleRecord).toHaveBeenNthCalledWith(
        1,
        "SELECT DurableId FROM AppDefinition WHERE DeveloperName = 'MyApp'",
        { tooling: false }
      );
      expect(mockOrgUtils.querySingleRecord).toHaveBeenNthCalledWith(
        2,
        "SELECT DurableId FROM AppDefinition WHERE Label = 'MyApp'",
        { tooling: false }
      );
      expect(mockOrgUtils.querySingleRecord).toHaveBeenNthCalledWith(
        3,
        "SELECT StartUrl FROM AppMenuItem WHERE Name = 'MyApp' LIMIT 1",
        { tooling: false }
      );
      expect(mockOrgUtils.querySingleRecord).toHaveBeenCalledTimes(3);
    });

    it('does NOT read StartUrl for a plain (non-UIBundle) Lightning app — keeps the DurableId path', async () => {
      // GUARD against a dropped `await` on isUiBundleApp: an un-awaited Promise is
      // truthy, which would wrongly enter the UIBundle branch and query AppMenuItem.
      // The `not.toHaveBeenCalledWith(AppMenuItem)` assertion below fails if that regresses.
      mockProjectFiles.readFile.mockResolvedValue(PLAIN_XML);
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValueOnce({ DurableId: '06m000000000009AAA' });

      const url = await plugin.getMetadataUIURL(
        mockOrgUtils,
        '/force-app/main/default/applications/PlainApp.app-meta.xml',
        mockProjectFiles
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
      mockProjectFiles.readFile.mockResolvedValue(UIBUNDLE_XML);
      mockOrgUtils.querySingleRecord = jest
        .fn()
        // AppDefinition: resolves
        .mockResolvedValueOnce({ DurableId: '06m00000000000AAAA' })
        // AppMenuItem: no row
        .mockResolvedValueOnce(undefined);

      const url = await plugin.getMetadataUIURL(
        mockOrgUtils,
        '/force-app/main/default/applications/MyApp.app-meta.xml',
        mockProjectFiles
      );

      expect(url).toBe('/lightning/app/06m00000000000AAAA');
    });

    it('falls back to /lightning/app/<DurableId> when the AppMenuItem query throws (never propagates)', async () => {
      mockProjectFiles.readFile.mockResolvedValue(UIBUNDLE_XML);
      mockOrgUtils.querySingleRecord = jest
        .fn()
        .mockResolvedValueOnce({ DurableId: '06m00000000000BAAA' })
        .mockRejectedValueOnce(new Error('AppMenuItem not queryable yet'));

      const url = await plugin.getMetadataUIURL(
        mockOrgUtils,
        '/force-app/main/default/applications/MyApp.app-meta.xml',
        mockProjectFiles
      );

      expect(url).toBe('/lightning/app/06m00000000000BAAA');
    });

    it('treats an unreadable app-meta.xml as non-UIBundle (safe fallback, no throw)', async () => {
      // readFile rejects (e.g. a host that streams files and this one is absent) →
      // degrade to non-UIBundle → DurableId path. Must not throw.
      mockProjectFiles.readFile.mockRejectedValue(new Error('ENOENT'));
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValueOnce({ DurableId: '06m00000000000CAAA' });

      const url = await plugin.getMetadataUIURL(
        mockOrgUtils,
        '/force-app/main/default/applications/MyApp.app-meta.xml',
        mockProjectFiles
      );

      expect(url).toBe('/lightning/app/06m00000000000CAAA');
      // Never issues the AppMenuItem query when detection couldn't read the source.
      expect(mockOrgUtils.querySingleRecord).not.toHaveBeenCalledWith(
        expect.stringContaining('AppMenuItem'),
        expect.anything()
      );
    });

    it('degrades to the DurableId path when the host provides NO readFile capability', async () => {
      // Host that omits readFile (e.g. a no-file-access surface): detection can't
      // run, so treat as non-UIBundle rather than fail. Pass NO projectFiles.
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValueOnce({ DurableId: '06m00000000000DAAA' });

      const url = await plugin.getMetadataUIURL(
        mockOrgUtils,
        '/force-app/main/default/applications/MyApp.app-meta.xml'
        // no 3rd arg
      );

      expect(url).toBe('/lightning/app/06m00000000000DAAA');
      expect(mockOrgUtils.querySingleRecord).not.toHaveBeenCalledWith(
        expect.stringContaining('AppMenuItem'),
        expect.anything()
      );
    });

    it('degrades to the DurableId path when projectFiles is present but readFile is undefined', async () => {
      // A Pick<IProjectFiles,'readFile'> whose optional readFile is absent.
      const noRead: PluginProjectFiles = {};
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValueOnce({ DurableId: '06m00000000000EAAA' });

      const url = await plugin.getMetadataUIURL(
        mockOrgUtils,
        '/force-app/main/default/applications/MyApp.app-meta.xml',
        noRead
      );

      expect(url).toBe('/lightning/app/06m00000000000EAAA');
    });

    it('escapes single quotes in the app name for the AppMenuItem query', async () => {
      mockProjectFiles.readFile.mockResolvedValue(UIBUNDLE_XML);
      mockOrgUtils.querySingleRecord = jest
        .fn()
        .mockResolvedValueOnce({ DurableId: '06m000000000011AAA' })
        .mockResolvedValueOnce({ StartUrl: 'https://x/app/c__q' });

      await plugin.getMetadataUIURL(
        mockOrgUtils,
        "/force-app/main/default/applications/It's.app-meta.xml",
        mockProjectFiles
      );

      expect(mockOrgUtils.querySingleRecord).toHaveBeenCalledWith(
        "SELECT DurableId FROM AppDefinition WHERE DeveloperName = 'It\\'s'",
        { tooling: false }
      );
      expect(mockOrgUtils.querySingleRecord).toHaveBeenCalledWith(
        "SELECT StartUrl FROM AppMenuItem WHERE Name = 'It\\'s' LIMIT 1",
        { tooling: false }
      );
    });

    it('throws "not found in org" without querying AppMenuItem when a UIBundle app has no AppDefinition', async () => {
      mockProjectFiles.readFile.mockResolvedValue(UIBUNDLE_XML);
      mockOrgUtils.querySingleRecord = jest.fn().mockResolvedValueOnce(undefined).mockResolvedValueOnce(undefined);

      await expect(
        plugin.getMetadataUIURL(
          mockOrgUtils,
          '/force-app/main/default/applications/MyApp.app-meta.xml',
          mockProjectFiles
        )
      ).rejects.toThrow(
        "App 'MyApp' not found in org. The app may not be deployed or your project does not have the necessary permission sets to view the app."
      );

      // DeveloperName query, then Label query; AppMenuItem never reached.
      expect(mockOrgUtils.querySingleRecord).toHaveBeenCalledTimes(2);
      expect(mockOrgUtils.querySingleRecord).not.toHaveBeenCalledWith(
        expect.stringContaining('AppMenuItem'),
        expect.anything()
      );
      expect(mockOrgUtils.logger.error).toHaveBeenCalledWith('App not found in org', { appName: 'MyApp' });
      expect(mockOrgUtils.logger.warn).not.toHaveBeenCalledWith(
        expect.stringContaining('falling back'),
        expect.anything()
      );
    });

    it('throws "not found in org" when a UIBundle app AppDefinition has no DurableId', async () => {
      mockProjectFiles.readFile.mockResolvedValue(UIBUNDLE_XML);
      mockOrgUtils.querySingleRecord = jest
        .fn()
        .mockResolvedValueOnce({ DurableId: null })
        .mockResolvedValueOnce({ DurableId: null });

      await expect(
        plugin.getMetadataUIURL(
          mockOrgUtils,
          '/force-app/main/default/applications/MyApp.app-meta.xml',
          mockProjectFiles
        )
      ).rejects.toThrow("App 'MyApp' not found in org. The app may not be deployed");

      expect(mockOrgUtils.querySingleRecord).toHaveBeenCalledTimes(2);
    });

    it('propagates a real AppDefinition query failure for a UIBundle app instead of misreporting it as "not found"', async () => {
      mockProjectFiles.readFile.mockResolvedValue(UIBUNDLE_XML);
      mockOrgUtils.querySingleRecord = jest.fn().mockRejectedValueOnce(new Error('INVALID_SESSION_ID'));

      const result = plugin.getMetadataUIURL(
        mockOrgUtils,
        '/force-app/main/default/applications/MyApp.app-meta.xml',
        mockProjectFiles
      );

      await expect(result).rejects.toThrow('INVALID_SESSION_ID');
      await expect(result).rejects.not.toThrow('not found in org');
      expect(mockOrgUtils.querySingleRecord).toHaveBeenCalledTimes(1);
      expect(mockOrgUtils.querySingleRecord).not.toHaveBeenCalledWith(
        expect.stringContaining('AppMenuItem'),
        expect.anything()
      );
    });
  });
});

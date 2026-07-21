import { PreviewHomeMetadata } from '../../src/plugins/previewHome';
import { PluginOrgContext } from '../../src/sdk';
import { createStubLogger } from '../helpers/loggerTestUtils';

describe('PreviewHomeMetadata', () => {
  let plugin: PreviewHomeMetadata;
  let mockOrgUtils: PluginOrgContext;

  beforeEach(() => {
    plugin = new PreviewHomeMetadata();
    mockOrgUtils = {
      querySingleRecord: jest.fn(),
      logger: createStubLogger()
    };
  });

  describe('metadata', () => {
    it('has the stable home plugin metadata with empty filePatterns and no permsets', () => {
      expect(plugin.metadata).toEqual({
        id: 'salesforce.home',
        name: 'Preview Org Home',
        version: '1.0.0',
        description: 'Preview the org home page',
        author: 'Salesforce',
        filePatterns: [],
        assignPermsets: false
      });
    });

    it('has empty filePatterns so it can never match a real file', () => {
      // The empty pattern list is the invariant that keeps the home plugin out
      // of findPluginForFile (and therefore the isSupported probe that wraps it).
      expect(plugin.metadata.filePatterns).toEqual([]);
    });
  });

  describe('getMetadataUIURL', () => {
    it('returns the static /lightning/page/home path', async () => {
      const url = await plugin.getMetadataUIURL(mockOrgUtils, '/some/file.cls');
      expect(url).toBe('/lightning/page/home');
    });

    it('ignores the filePath argument (same result for any input)', async () => {
      const a = await plugin.getMetadataUIURL(mockOrgUtils, '');
      const b = await plugin.getMetadataUIURL(mockOrgUtils, '/anything/else.app-meta.xml');
      expect(a).toBe('/lightning/page/home');
      expect(b).toBe('/lightning/page/home');
    });

    it('runs no SOQL query (the home page needs no metadata lookup)', async () => {
      await plugin.getMetadataUIURL(mockOrgUtils, '');
      expect(mockOrgUtils.querySingleRecord).not.toHaveBeenCalled();
    });
  });
});

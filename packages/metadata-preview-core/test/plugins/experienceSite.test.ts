import * as path from 'path';
import { ExperienceSiteMetadata } from '../../src/plugins/experienceSite';
import { PluginOrgContext } from '../../src/sdk';
import { createStubLogger } from '../helpers/loggerTestUtils';

describe('ExperienceSiteMetadata', () => {
  let plugin: ExperienceSiteMetadata;
  let orgUtils: PluginOrgContext;

  beforeEach(() => {
    plugin = new ExperienceSiteMetadata();
    orgUtils = { querySingleRecord: jest.fn(), logger: createStubLogger() };
  });

  it('has correct metadata', () => {
    expect(plugin.metadata).toEqual({
      id: 'salesforce.experiencesite',
      name: 'Experience Site',
      version: '1.0.0',
      description: 'Preview Experience Cloud sites at their live site URL',
      author: 'Salesforce',
      filePatterns: ['**/*.site-meta.xml', '**/*.network-meta.xml'],
      assignPermsets: false,
      useFrontdoor: false
    });
  });

  it('resolves SecureUrl for a site file by DeveloperName', async () => {
    orgUtils.querySingleRecord = jest
      .fn()
      .mockResolvedValueOnce({ Id: '0DM000000000001AAA' })
      .mockResolvedValueOnce({ SecureUrl: 'https://x.my.site.com/reactexternalappvforcesite' });

    const url = await plugin.getMetadataUIURL(orgUtils, '/p/sites/reactexternalapp.site-meta.xml');

    expect(url).toBe('https://x.my.site.com/reactexternalappvforcesite');
    expect(orgUtils.querySingleRecord).toHaveBeenNthCalledWith(
      1,
      "SELECT Id FROM Site WHERE Name = 'reactexternalapp'",
      {
        tooling: false
      }
    );
    expect(orgUtils.querySingleRecord).toHaveBeenNthCalledWith(
      2,
      "SELECT SecureUrl FROM SiteDetail WHERE DurableId = '0DM000000000001AAA'",
      { tooling: false }
    );
  });

  it('uses the <site> element of a network file when readable', async () => {
    orgUtils.querySingleRecord = jest
      .fn()
      .mockResolvedValueOnce({ Id: '0DM1' })
      .mockResolvedValueOnce({ SecureUrl: 'https://s' });
    const readFile = jest.fn().mockResolvedValue('<Network><site>realsite</site></Network>');

    await plugin.getMetadataUIURL(orgUtils, '/p/networks/Other.network-meta.xml', { readFile });

    expect(orgUtils.querySingleRecord).toHaveBeenNthCalledWith(1, "SELECT Id FROM Site WHERE Name = 'realsite'", {
      tooling: false
    });
  });

  describe('network file name fallback', () => {
    const SITE_Q = (n: string) => `SELECT Id FROM Site WHERE Name = '${n}'`;
    const NET = '/p/networks/reactexternalapp.network-meta.xml';

    beforeEach(() => {
      orgUtils.querySingleRecord = jest.fn().mockResolvedValue({ Id: '0DM1', SecureUrl: 'https://s' });
    });

    it('uses the file name when readFile rejects', async () => {
      await plugin.getMetadataUIURL(orgUtils, NET, { readFile: jest.fn().mockRejectedValue(new Error('nope')) });
      expect(orgUtils.querySingleRecord).toHaveBeenNthCalledWith(1, SITE_Q('reactexternalapp'), { tooling: false });
    });

    it('uses the file name when the host provides no readFile', async () => {
      await plugin.getMetadataUIURL(orgUtils, NET);
      expect(orgUtils.querySingleRecord).toHaveBeenNthCalledWith(1, SITE_Q('reactexternalapp'), { tooling: false });
    });

    it('uses the file name when readFile succeeds but has no <site> match', async () => {
      await plugin.getMetadataUIURL(orgUtils, NET, {
        readFile: jest.fn().mockResolvedValue('<Network><status>Live</status></Network>')
      });
      expect(orgUtils.querySingleRecord).toHaveBeenNthCalledWith(1, SITE_Q('reactexternalapp'), { tooling: false });
    });

    it('uses the file name when <site> is empty', async () => {
      await plugin.getMetadataUIURL(orgUtils, NET, {
        readFile: jest.fn().mockResolvedValue('<Network><site>  </site></Network>')
      });
      expect(orgUtils.querySingleRecord).toHaveBeenNthCalledWith(1, SITE_Q('reactexternalapp'), { tooling: false });
    });

    it('mentions the derived name in the not-found error', async () => {
      orgUtils.querySingleRecord = jest.fn().mockResolvedValue(undefined);
      await expect(plugin.getMetadataUIURL(orgUtils, NET)).rejects.toThrow(
        /Site 'reactexternalapp' not found in org \(name was derived from the network file name/
      );
    });

    it('does not mention derivation for a site file', async () => {
      orgUtils.querySingleRecord = jest.fn().mockResolvedValue(undefined);
      await expect(plugin.getMetadataUIURL(orgUtils, '/p/sites/a.site-meta.xml')).rejects.toThrow(
        /^Site 'a' not found in org$/
      );
    });
  });

  describe('picassoSite resolution', () => {
    const NETWORK_XML = '<Network><site>reactexternalapp</site><picassoSite>reactexternalapp1</picassoSite></Network>';
    const SITE_Q = (n: string) => `SELECT Id FROM Site WHERE Name = '${n}'`;

    it('prefers the picassoSite from the sibling network file for a site file', async () => {
      orgUtils.querySingleRecord = jest
        .fn()
        .mockResolvedValueOnce({ Id: '0DMpicasso' })
        .mockResolvedValueOnce({ SecureUrl: 'https://x.site.com/reactexternalapp' });
      const readFile = jest.fn().mockResolvedValue(NETWORK_XML);

      const url = await plugin.getMetadataUIURL(orgUtils, '/p/sites/reactexternalapp.site-meta.xml', { readFile });

      // The plugin builds the sibling path with path.resolve, which is platform-specific (drive letter + backslashes on Windows).
      expect(readFile).toHaveBeenCalledWith(path.resolve('/p', 'networks', 'reactexternalapp.network-meta.xml'));
      expect(url).toBe('https://x.site.com/reactexternalapp');
      expect(orgUtils.querySingleRecord).toHaveBeenNthCalledWith(1, SITE_Q('reactexternalapp1'), { tooling: false });
    });

    it('prefers the picassoSite when previewing the network file', async () => {
      orgUtils.querySingleRecord = jest
        .fn()
        .mockResolvedValueOnce({ Id: '0DMpicasso' })
        .mockResolvedValueOnce({ SecureUrl: 'https://s' });

      await plugin.getMetadataUIURL(orgUtils, '/p/networks/reactexternalapp.network-meta.xml', {
        readFile: jest.fn().mockResolvedValue(NETWORK_XML)
      });

      expect(orgUtils.querySingleRecord).toHaveBeenNthCalledWith(1, SITE_Q('reactexternalapp1'), { tooling: false });
    });

    it('falls back to the site itself when the picassoSite is not in the org', async () => {
      orgUtils.querySingleRecord = jest
        .fn()
        .mockResolvedValueOnce(undefined)
        .mockResolvedValueOnce({ Id: '0DMsite' })
        .mockResolvedValueOnce({ SecureUrl: 'https://x.site.com/legacy' });

      const url = await plugin.getMetadataUIURL(orgUtils, '/p/sites/reactexternalapp.site-meta.xml', {
        readFile: jest.fn().mockResolvedValue(NETWORK_XML)
      });

      expect(url).toBe('https://x.site.com/legacy');
      expect(orgUtils.querySingleRecord).toHaveBeenNthCalledWith(2, SITE_Q('reactexternalapp'), { tooling: false });
    });

    it('uses the site itself when the network file is unreadable', async () => {
      orgUtils.querySingleRecord = jest
        .fn()
        .mockResolvedValueOnce({ Id: '0DMsite' })
        .mockResolvedValueOnce({ SecureUrl: 'https://s' });

      await plugin.getMetadataUIURL(orgUtils, '/p/sites/reactexternalapp.site-meta.xml', {
        readFile: jest.fn().mockRejectedValue(new Error('ENOENT'))
      });

      expect(orgUtils.querySingleRecord).toHaveBeenNthCalledWith(1, SITE_Q('reactexternalapp'), { tooling: false });
    });
  });

  it('escapes the site name in SOQL', async () => {
    orgUtils.querySingleRecord = jest.fn().mockResolvedValue(undefined);
    await expect(plugin.getMetadataUIURL(orgUtils, "/p/sites/a'b.site-meta.xml")).rejects.toThrow('not found');
    expect((orgUtils.querySingleRecord as jest.Mock).mock.calls[0][0]).toBe("SELECT Id FROM Site WHERE Name = 'a\\'b'");
  });

  it('throws when the site is not in the org', async () => {
    orgUtils.querySingleRecord = jest.fn().mockResolvedValue(undefined);
    await expect(plugin.getMetadataUIURL(orgUtils, '/p/sites/a.site-meta.xml')).rejects.toThrow(
      "Site 'a' not found in org"
    );
  });

  it('throws when the site has no URL', async () => {
    orgUtils.querySingleRecord = jest.fn().mockResolvedValueOnce({ Id: '0DM1' }).mockResolvedValueOnce(undefined);
    await expect(plugin.getMetadataUIURL(orgUtils, '/p/sites/a.site-meta.xml')).rejects.toThrow('no resolvable URL');
  });

  it('propagates real query failures', async () => {
    orgUtils.querySingleRecord = jest.fn().mockRejectedValue(new Error('INVALID_SESSION'));
    await expect(plugin.getMetadataUIURL(orgUtils, '/p/sites/a.site-meta.xml')).rejects.toThrow('INVALID_SESSION');
  });
});

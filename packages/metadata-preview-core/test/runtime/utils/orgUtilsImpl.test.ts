import { Connection, SfdcUrl, Org } from '@salesforce/core';
import { OrgUtilsImpl } from '../../../src/runtime/utils/orgUtilsImpl';

describe('OrgUtilsImpl', () => {
  it('querySingleRecord forwards tooling flag', async () => {
    const singleRecordQuery = jest.fn(async () => ({ Id: '001xx0000000001AAA' }));
    const connection = {
      singleRecordQuery
    } as unknown as Connection;

    const org = {
      getConnection: () => connection
    } as unknown as Org;

    const utils = new OrgUtilsImpl(org);

    await utils.querySingleRecord("SELECT Id FROM Account WHERE Name = 'Test'", { tooling: true });
    await utils.querySingleRecord("SELECT Id FROM Account WHERE Name = 'Test'", { tooling: false });

    expect(singleRecordQuery).toHaveBeenNthCalledWith(1, "SELECT Id FROM Account WHERE Name = 'Test'", {
      tooling: true
    });
    expect(singleRecordQuery).toHaveBeenNthCalledWith(2, "SELECT Id FROM Account WHERE Name = 'Test'", {});
  });

  it('getFrontdoorUrl builds frontdoor url and checks lightning domain', async () => {
    const checkLightningDomain = jest
      .spyOn(SfdcUrl.prototype, 'checkLightningDomain')
      .mockResolvedValue(undefined as any);

    const connection = {
      instanceUrl: 'https://example.my.salesforce.com',
      accessToken: 'test-access-token-123'
    } as unknown as Connection;

    const org = {
      getConnection: () => connection,
      getFrontDoorUrl: jest.fn(async (retURL?: string) => {
        const redirectUri = retURL || '/lightning/setup/SetupOneHome/home';
        return `${connection.instanceUrl}/secur/frontdoor.jsp?sid=${connection.accessToken}&retURL=${encodeURIComponent(redirectUri)}`;
      })
    } as unknown as Org;

    const utils = new OrgUtilsImpl(org);
    const url = await utils.getFrontdoorUrl('/lightning/setup/home');

    expect(checkLightningDomain).toHaveBeenCalled();
    expect(url).toContain('https://example.my.salesforce.com/secur/frontdoor.jsp');
    expect(url).toContain('sid=test-access-token-123');
    expect(url).toContain('retURL=%2Flightning%2Fsetup%2Fhome');
  });

  it('getFrontdoorUrl uses default redirect URI if not provided', async () => {
    jest.spyOn(SfdcUrl.prototype, 'checkLightningDomain').mockResolvedValue(undefined as any);

    const connection = {
      instanceUrl: 'https://example.my.salesforce.com',
      accessToken: 'test-token'
    } as unknown as Connection;

    const org = {
      getConnection: () => connection,
      getFrontDoorUrl: jest.fn(async (retURL?: string) => {
        const redirectUri = retURL || '/lightning/setup/SetupOneHome/home';
        return `${connection.instanceUrl}/secur/frontdoor.jsp?sid=${connection.accessToken}&retURL=${encodeURIComponent(redirectUri)}`;
      })
    } as unknown as Org;

    const utils = new OrgUtilsImpl(org);
    const url = await utils.getFrontdoorUrl();

    expect(url).toContain('retURL=%2Flightning%2Fsetup%2FSetupOneHome%2Fhome');
  });

  it('getFrontdoorUrl wraps errors with contextual message', async () => {
    const connection = {
      instanceUrl: undefined,
      accessToken: undefined
    } as unknown as Connection;

    const org = {
      getConnection: () => connection,
      getFrontDoorUrl: jest.fn(async () => {
        throw new Error('Invalid instance URL');
      })
    } as unknown as Org;

    const utils = new OrgUtilsImpl(org);

    await expect(utils.getFrontdoorUrl()).rejects.toThrow('Failed to get frontdoor URL');
  });
});

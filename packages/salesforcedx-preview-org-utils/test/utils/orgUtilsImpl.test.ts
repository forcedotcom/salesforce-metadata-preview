import { Org, SfdcUrl } from '@salesforce/core';
import { OrgUtilsImpl } from '../../src/utils/orgUtilsImpl';

describe('OrgUtilsImpl', () => {
  it('querySingleRecord forwards tooling flag', async () => {
    const singleRecordQuery = jest.fn(async () => ({ Id: '001xx0000000001AAA' }));
    const org = {
      getConnection: jest.fn(() => ({
        singleRecordQuery
      }))
    } as unknown as Org;

    const utils = new OrgUtilsImpl(org);

    await utils.querySingleRecord("SELECT Id FROM Account WHERE Name = 'Test'", { tooling: true });
    await utils.querySingleRecord("SELECT Id FROM Account WHERE Name = 'Test'", { tooling: false });

    expect(singleRecordQuery).toHaveBeenNthCalledWith(1, "SELECT Id FROM Account WHERE Name = 'Test'", {
      tooling: true
    });
    expect(singleRecordQuery).toHaveBeenNthCalledWith(2, "SELECT Id FROM Account WHERE Name = 'Test'", {});
  });

  it('getFrontdoorUrl gets frontdoor url and checks lightning domain', async () => {
    const checkLightningDomain = jest
      .spyOn(SfdcUrl.prototype, 'checkLightningDomain')
      .mockResolvedValue(undefined as any);
    const org = {
      getFrontDoorUrl: jest.fn(async () => 'https://example.my.salesforce.com/secur/frontdoor.jsp')
    } as unknown as Org;

    const utils = new OrgUtilsImpl(org);
    const url = await utils.getFrontdoorUrl('/lightning/setup/home');

    expect(org.getFrontDoorUrl).toHaveBeenCalledWith('/lightning/setup/home');
    expect(checkLightningDomain).toHaveBeenCalled();
    expect(url).toBe('https://example.my.salesforce.com/secur/frontdoor.jsp');
  });

  it('getFrontdoorUrl wraps errors with contextual message', async () => {
    const org = {
      getFrontDoorUrl: jest.fn(async () => {
        throw new Error('frontdoor failure');
      })
    } as unknown as Org;
    const utils = new OrgUtilsImpl(org);

    await expect(utils.getFrontdoorUrl()).rejects.toThrow('Failed to get frontdoor URL: frontdoor failure');
  });
});

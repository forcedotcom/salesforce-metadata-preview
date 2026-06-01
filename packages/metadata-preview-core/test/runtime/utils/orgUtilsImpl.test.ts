import { Connection, Org, SfdcUrl } from '@salesforce/core';
import { OrgUtilsImpl } from '../../../src/runtime/utils/orgUtilsImpl';
import { createStubLogger } from '../../helpers/loggerTestUtils';

describe('OrgUtilsImpl', () => {
  it('querySingleRecord forwards tooling flag', async () => {
    const singleRecordQuery = jest.fn(async () => ({ Id: '001xx0000000001AAA' }));
    const connection = {
      singleRecordQuery
    } as unknown as Connection;

    const utils = new OrgUtilsImpl(connection, createStubLogger());

    await utils.querySingleRecord("SELECT Id FROM Account WHERE Name = 'Test'", { tooling: true });
    await utils.querySingleRecord("SELECT Id FROM Account WHERE Name = 'Test'", { tooling: false });

    expect(singleRecordQuery).toHaveBeenNthCalledWith(1, "SELECT Id FROM Account WHERE Name = 'Test'", {
      tooling: true
    });
    expect(singleRecordQuery).toHaveBeenNthCalledWith(2, "SELECT Id FROM Account WHERE Name = 'Test'", {});
  });

  it('getFrontdoorUrl wraps the connection in Org and validates the lightning domain', async () => {
    const checkLightningDomain = jest
      .spyOn(SfdcUrl.prototype, 'checkLightningDomain')
      .mockResolvedValue(undefined as any);

    const orgInstance = {
      getFrontDoorUrl: jest.fn(async () => 'https://example.my.salesforce.com/secur/frontdoor.jsp')
    };
    const orgCreateSpy = jest.spyOn(Org, 'create').mockResolvedValue(orgInstance as any);

    const connection = {} as unknown as Connection;
    const utils = new OrgUtilsImpl(connection, createStubLogger());
    const url = await utils.getFrontdoorUrl('/lightning/setup/home');

    expect(orgCreateSpy).toHaveBeenCalledWith({ connection });
    expect(orgInstance.getFrontDoorUrl).toHaveBeenCalledWith('/lightning/setup/home');
    expect(checkLightningDomain).toHaveBeenCalled();
    expect(url).toBe('https://example.my.salesforce.com/secur/frontdoor.jsp');
  });

  it('getFrontdoorUrl wraps errors with contextual message', async () => {
    jest.spyOn(Org, 'create').mockResolvedValue({
      getFrontDoorUrl: jest.fn(async () => {
        throw new Error('frontdoor failure');
      })
    } as any);

    const connection = {} as unknown as Connection;
    const utils = new OrgUtilsImpl(connection, createStubLogger());

    await expect(utils.getFrontdoorUrl()).rejects.toThrow('Failed to get frontdoor URL: frontdoor failure');
  });
});

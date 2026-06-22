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

  it('querySingleRecord returns undefined ONLY for a genuine no-rows result', async () => {
    // `singleRecordQuery` throws SingleRecordQuery_NoRecords on zero rows (it
    // never resolves undefined). That single case means "metadata not in org".
    const noRecords = Object.assign(new Error('No record found'), { name: 'SingleRecordQuery_NoRecords' });
    const connection = {
      singleRecordQuery: jest.fn(async () => {
        throw noRecords;
      })
    } as unknown as Connection;

    const utils = new OrgUtilsImpl(connection, createStubLogger());
    await expect(
      utils.querySingleRecord("SELECT Id FROM ApexClass WHERE Name = 'X'", { tooling: true })
    ).resolves.toBeUndefined();
  });

  it('querySingleRecord PROPAGATES real failures (auth/permission/network/multiple) instead of returning undefined', async () => {
    // Anything other than NoRecords — an expired session, a permission error, a
    // network error, or an ambiguous MultipleRecords match — is a real failure
    // and must reject, so callers never misreport it as "not found".
    for (const err of [
      Object.assign(new Error('Session expired'), { name: 'INVALID_SESSION_ID' }),
      Object.assign(new Error('The query returned more than 1 record'), { name: 'SingleRecordQuery_MultipleRecords' }),
      new Error('getaddrinfo ENOTFOUND')
    ]) {
      const connection = {
        singleRecordQuery: jest.fn(async () => {
          throw err;
        })
      } as unknown as Connection;
      const utils = new OrgUtilsImpl(connection, createStubLogger());
      await expect(utils.querySingleRecord('SELECT Id FROM ApexClass', { tooling: true })).rejects.toBe(err);
    }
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

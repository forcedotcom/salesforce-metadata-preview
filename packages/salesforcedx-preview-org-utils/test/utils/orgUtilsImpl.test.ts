import * as vscode from 'vscode';
import { Org, SfdcUrl } from '@salesforce/core';
import { UIService } from '@salesforce/salesforcedx-preview-core';
import { OrgUtilsImpl } from '../../src/utils/orgUtilsImpl';

jest.mock('vscode');

describe('OrgUtilsImpl', () => {
  const mockExecuteCommand = vscode.commands.executeCommand as jest.Mock;

  const createUiService = (): UIService => ({
    showError: jest.fn(),
    showWarning: jest.fn(),
    showInfo: jest.fn(),
    withProgress: jest.fn(
      async <T>(_title: string, cb: () => Promise<T>): Promise<T> => cb()
    ) as unknown as UIService['withProgress']
  });

  it('querySingleRecord forwards tooling flag', async () => {
    const singleRecordQuery = jest.fn(async () => ({ Id: '001xx0000000001AAA' }));
    const org = {
      getConnection: jest.fn(() => ({
        singleRecordQuery
      }))
    } as unknown as Org;

    const utils = new OrgUtilsImpl(createUiService(), org);

    await utils.querySingleRecord("SELECT Id FROM Account WHERE Name = 'Test'", { tooling: true });
    await utils.querySingleRecord("SELECT Id FROM Account WHERE Name = 'Test'", { tooling: false });

    expect(singleRecordQuery).toHaveBeenNthCalledWith(1, "SELECT Id FROM Account WHERE Name = 'Test'", {
      tooling: true
    });
    expect(singleRecordQuery).toHaveBeenNthCalledWith(2, "SELECT Id FROM Account WHERE Name = 'Test'", {});
  });

  it('openOrgUI opens frontdoor url and checks lightning domain', async () => {
    const checkLightningDomain = jest
      .spyOn(SfdcUrl.prototype, 'checkLightningDomain')
      .mockResolvedValue(undefined as any);
    const org = {
      getFrontDoorUrl: jest.fn(async () => 'https://example.my.salesforce.com/secur/frontdoor.jsp')
    } as unknown as Org;
    const uiService = createUiService();
    mockExecuteCommand.mockResolvedValue(undefined);

    const utils = new OrgUtilsImpl(uiService, org);
    await utils.openOrgUI('/lightning/setup/home');

    expect(org.getFrontDoorUrl).toHaveBeenCalledWith('/lightning/setup/home');
    expect(checkLightningDomain).toHaveBeenCalled();
    expect(mockExecuteCommand).toHaveBeenCalledWith(
      'simpleBrowser.show',
      'https://example.my.salesforce.com/secur/frontdoor.jsp'
    );
  });

  it('openOrgUI wraps errors with contextual message', async () => {
    const org = {
      getFrontDoorUrl: jest.fn(async () => {
        throw new Error('frontdoor failure');
      })
    } as unknown as Org;
    const utils = new OrgUtilsImpl(createUiService(), org);

    await expect(utils.openOrgUI()).rejects.toThrow('Failed to open org in browser: frontdoor failure');
  });
});

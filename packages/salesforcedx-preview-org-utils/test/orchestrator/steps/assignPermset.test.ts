import { Org, User } from '@salesforce/core';
import { assignPermset } from '../../../src/orchestrator/steps/assignPermissions/assignPermset';
import { disposeTestLogger, initializeTestLogger } from '../../helpers/loggerTestUtils';

describe('assignPermset', () => {
  beforeEach(() => initializeTestLogger());
  afterEach(() => {
    jest.restoreAllMocks();
    disposeTestLogger();
  });

  it('assigns all permission sets', async () => {
    const assignPermissionSets = jest.fn(async () => undefined);
    jest.spyOn(User, 'create').mockResolvedValue({
      retrieve: jest.fn(async () => ({ id: '005xx0000000001AAA' })),
      assignPermissionSets
    } as any);

    const org = {
      getUsername: jest.fn(() => 'preview@example.com')
    } as unknown as Org;

    await assignPermset(org, ['P1', 'P2']);
    expect(assignPermissionSets).toHaveBeenCalledTimes(2);
  });

  it('skips duplicate assignment error', async () => {
    const duplicateError = new Error('Duplicate PermissionSetAssignment');
    (duplicateError as any).errorCode = 'DUPLICATE_VALUE';
    const assignPermissionSets = jest.fn().mockRejectedValueOnce(duplicateError).mockResolvedValueOnce(undefined);

    jest.spyOn(User, 'create').mockResolvedValue({
      retrieve: jest.fn(async () => ({ id: '005xx0000000001AAA' })),
      assignPermissionSets
    } as any);

    const org = {
      getUsername: jest.fn(() => 'preview@example.com')
    } as unknown as Org;

    await expect(assignPermset(org, ['P1', 'P2'])).resolves.toBeUndefined();
    expect(assignPermissionSets).toHaveBeenCalledTimes(2);
  });

  it('rethrows unknown assignment errors', async () => {
    const assignPermissionSets = jest.fn().mockRejectedValue(new Error('boom'));
    jest.spyOn(User, 'create').mockResolvedValue({
      retrieve: jest.fn(async () => ({ id: '005xx0000000001AAA' })),
      assignPermissionSets
    } as any);
    const org = {
      getUsername: jest.fn(() => 'preview@example.com')
    } as unknown as Org;

    await expect(assignPermset(org, ['P1'])).rejects.toThrow('boom');
  });
});

import { Org, User } from '@salesforce/core';
import { assignPermset } from '../../../../src/runtime/orchestrator/steps/assignPermissions/assignPermset';
import { disposeTestLogger, initializeTestLogger } from '../../helpers/loggerTestUtils';
import { ILogger } from '../../../../src/sdk';

const mockLogger: ILogger = {
  debug: jest.fn(),
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn()
};

const makeOrg = (): Org =>
  ({
    getUsername: jest.fn(() => 'preview@example.com'),
    getConnection: jest.fn(() => ({
      identity: jest.fn(async () => ({ username: 'preview@example.com' }))
    }))
  }) as unknown as Org;

describe('assignPermset', () => {
  beforeEach(() => {
    initializeTestLogger();
    jest.clearAllMocks();
  });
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

    await assignPermset(makeOrg(), ['P1', 'P2'], mockLogger);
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

    await expect(assignPermset(makeOrg(), ['P1', 'P2'], mockLogger)).resolves.toBeUndefined();
    expect(assignPermissionSets).toHaveBeenCalledTimes(2);
  });

  it('rethrows unknown assignment errors', async () => {
    const assignPermissionSets = jest.fn().mockRejectedValue(new Error('boom'));
    jest.spyOn(User, 'create').mockResolvedValue({
      retrieve: jest.fn(async () => ({ id: '005xx0000000001AAA' })),
      assignPermissionSets
    } as any);

    await expect(assignPermset(makeOrg(), ['P1'], mockLogger)).rejects.toThrow('boom');
  });
});

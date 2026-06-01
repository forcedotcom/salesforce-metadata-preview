import { Connection, Org, User } from '@salesforce/core';
import { assignPermset } from '../../../../src/runtime/orchestrator/steps/assignPermissions/assignPermset';
import { ILogger } from '../../../../src/sdk/logger';
import { createStubLogger } from '../../../helpers/loggerTestUtils';

describe('assignPermset', () => {
  let logger: ILogger;

  beforeEach(() => {
    logger = createStubLogger();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const createConnection = () =>
    ({
      getUsername: jest.fn(() => 'preview@example.com')
    }) as unknown as Connection;

  it('assigns all permission sets', async () => {
    const assignPermissionSets = jest.fn(async () => undefined);
    jest.spyOn(Org, 'create').mockResolvedValue({} as any);
    jest.spyOn(User, 'create').mockResolvedValue({
      retrieve: jest.fn(async () => ({ id: '005xx0000000001AAA' })),
      assignPermissionSets
    } as any);

    await assignPermset(createConnection(), ['P1', 'P2'], logger);
    expect(assignPermissionSets).toHaveBeenCalledTimes(2);
  });

  it('skips duplicate assignment error', async () => {
    const duplicateError = new Error('Duplicate PermissionSetAssignment');
    (duplicateError as any).errorCode = 'DUPLICATE_VALUE';
    const assignPermissionSets = jest.fn().mockRejectedValueOnce(duplicateError).mockResolvedValueOnce(undefined);

    jest.spyOn(Org, 'create').mockResolvedValue({} as any);
    jest.spyOn(User, 'create').mockResolvedValue({
      retrieve: jest.fn(async () => ({ id: '005xx0000000001AAA' })),
      assignPermissionSets
    } as any);

    await expect(assignPermset(createConnection(), ['P1', 'P2'], logger)).resolves.toBeUndefined();
    expect(assignPermissionSets).toHaveBeenCalledTimes(2);
  });

  it('rethrows unknown assignment errors', async () => {
    const assignPermissionSets = jest.fn().mockRejectedValue(new Error('boom'));
    jest.spyOn(Org, 'create').mockResolvedValue({} as any);
    jest.spyOn(User, 'create').mockResolvedValue({
      retrieve: jest.fn(async () => ({ id: '005xx0000000001AAA' })),
      assignPermissionSets
    } as any);

    await expect(assignPermset(createConnection(), ['P1'], logger)).rejects.toThrow('boom');
  });
});

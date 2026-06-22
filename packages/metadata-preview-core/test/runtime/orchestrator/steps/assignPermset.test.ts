import { Connection, Org, User } from '@salesforce/core';
import { assignPermset } from '../../../../src/runtime/orchestrator/steps/assignPermissions/assignPermset';
import { ILogger } from '../../../../src/sdk/logger';
import { createStubLogger } from '../../../helpers/loggerTestUtils';

describe('assignPermset', () => {
  let logger: ILogger;
  const USER_ID = '005xx0000000001AAA';

  beforeEach(() => {
    logger = createStubLogger();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  // The preview connection is built from the access token, so getUsername()
  // returns the token and identity() is rejected by the scoped token. The
  // assignee id is therefore passed in explicitly (from PreviewOrgRecord.userId),
  // never resolved from the connection.
  const createConnection = () =>
    ({
      getUsername: jest.fn(() => '00Dxx!ACCESS_TOKEN_NOT_A_USERNAME')
    }) as unknown as Connection;

  it('assigns all permission sets using the explicit userId (no identity / no user.retrieve)', async () => {
    const assignPermissionSets = jest.fn(async () => undefined);
    const retrieve = jest.fn();
    const identity = jest.fn();
    const conn = {
      getUsername: jest.fn(() => '00Dxx!TOKEN'),
      identity
    } as unknown as Connection;
    jest.spyOn(Org, 'create').mockResolvedValue({} as any);
    jest.spyOn(User, 'create').mockResolvedValue({ assignPermissionSets, retrieve } as any);

    await assignPermset(conn, USER_ID, 'preview@example.com', ['P1', 'P2'], logger);

    expect(assignPermissionSets).toHaveBeenCalledTimes(2);
    expect(assignPermissionSets).toHaveBeenCalledWith(USER_ID, ['P1']);
    // Host-agnostic + preview-token-safe: neither identity() nor user.retrieve()
    // is used to discover the assignee (both fail on a preview connection).
    expect(identity).not.toHaveBeenCalled();
    expect(retrieve).not.toHaveBeenCalled();
  });

  it('skips duplicate assignment error', async () => {
    const duplicateError = new Error('Duplicate PermissionSetAssignment');
    (duplicateError as any).errorCode = 'DUPLICATE_VALUE';
    const assignPermissionSets = jest.fn().mockRejectedValueOnce(duplicateError).mockResolvedValueOnce(undefined);

    jest.spyOn(Org, 'create').mockResolvedValue({} as any);
    jest.spyOn(User, 'create').mockResolvedValue({ assignPermissionSets } as any);

    await expect(
      assignPermset(createConnection(), USER_ID, 'preview@example.com', ['P1', 'P2'], logger)
    ).resolves.toBeUndefined();
    expect(assignPermissionSets).toHaveBeenCalledTimes(2);
  });

  it('rethrows unknown assignment errors', async () => {
    const assignPermissionSets = jest.fn().mockRejectedValue(new Error('boom'));
    jest.spyOn(Org, 'create').mockResolvedValue({} as any);
    jest.spyOn(User, 'create').mockResolvedValue({ assignPermissionSets } as any);

    await expect(assignPermset(createConnection(), USER_ID, 'preview@example.com', ['P1'], logger)).rejects.toThrow(
      'boom'
    );
  });

  it('throws when userId is empty', async () => {
    jest.spyOn(Org, 'create').mockResolvedValue({} as any);
    jest.spyOn(User, 'create').mockResolvedValue({ assignPermissionSets: jest.fn() } as any);

    await expect(assignPermset(createConnection(), '', 'preview@example.com', ['P1'], logger)).rejects.toThrow(
      /missing userId/i
    );
  });
});

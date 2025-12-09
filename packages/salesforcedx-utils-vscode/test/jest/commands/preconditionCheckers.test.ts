/*
 * Copyright (c) 2024, salesforce.com, inc.
 * All rights reserved.
 * Licensed under the BSD 3-Clause license.
 * For full license text, see LICENSE.txt file in the repo root or https://opensource.org/licenses/BSD-3-Clause
 */

import { NotificationService } from '../../../src/commands/notificationService';
import {
  EmptyPreChecker,
  SfWorkspaceChecker,
  isSalesforceProjectOpened
} from '../../../src/commands/preconditionCheckers';
import * as fsHelpers from '../../../src/helpers/fs';
import { workspaceUtils } from '../../../src/workspaces';

jest.mock('../../../src/helpers/fs');
jest.mock('../../../src/workspaces');
jest.mock('../../../src/commands/notificationService');

describe('EmptyPreChecker', () => {
  it('should always return true', () => {
    const checker = new EmptyPreChecker();
    expect(checker.check()).toBe(true);
  });
});

describe('isSalesforceProjectOpened', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('should return result false when no workspace is open', async () => {
    (workspaceUtils.hasRootWorkspace as jest.Mock).mockReturnValue(false);

    const result = await isSalesforceProjectOpened();

    expect(result.result).toBe(false);
    expect(result.message).toBeDefined();
  });

  it('should return result false when no sfdx-project.json found', async () => {
    (workspaceUtils.hasRootWorkspace as jest.Mock).mockReturnValue(true);
    (workspaceUtils.getRootWorkspacePath as jest.Mock).mockReturnValue('/workspace');
    (fsHelpers.fileOrFolderExists as jest.Mock).mockResolvedValue(false);

    const result = await isSalesforceProjectOpened();

    expect(result.result).toBe(false);
    expect(result.message).toBeDefined();
    expect(fsHelpers.fileOrFolderExists).toHaveBeenCalled();
  });

  it('should return result true when workspace has sfdx-project.json', async () => {
    (workspaceUtils.hasRootWorkspace as jest.Mock).mockReturnValue(true);
    (workspaceUtils.getRootWorkspacePath as jest.Mock).mockReturnValue('/workspace');
    (fsHelpers.fileOrFolderExists as jest.Mock).mockResolvedValue(true);

    const result = await isSalesforceProjectOpened();

    expect(result.result).toBe(true);
    expect(result.message).toBeUndefined();
  });
});

describe('SfWorkspaceChecker', () => {
  let checker: SfWorkspaceChecker;
  let mockNotificationService: jest.Mocked<NotificationService>;

  beforeEach(() => {
    jest.clearAllMocks();
    checker = new SfWorkspaceChecker();
    mockNotificationService = {
      showErrorMessage: jest.fn()
    } as any;
    (NotificationService.getInstance as jest.Mock).mockReturnValue(mockNotificationService);
  });

  it('should return true when Salesforce project is opened', async () => {
    (workspaceUtils.hasRootWorkspace as jest.Mock).mockReturnValue(true);
    (workspaceUtils.getRootWorkspacePath as jest.Mock).mockReturnValue('/workspace');
    (fsHelpers.fileOrFolderExists as jest.Mock).mockResolvedValue(true);

    const result = await checker.check();

    expect(result).toBe(true);
    expect(mockNotificationService.showErrorMessage).not.toHaveBeenCalled();
  });

  it('should return false and show error when no workspace is open', async () => {
    (workspaceUtils.hasRootWorkspace as jest.Mock).mockReturnValue(false);

    const result = await checker.check();

    expect(result).toBe(false);
    expect(mockNotificationService.showErrorMessage).toHaveBeenCalled();
  });

  it('should return false and show error when no sfdx-project.json found', async () => {
    (workspaceUtils.hasRootWorkspace as jest.Mock).mockReturnValue(true);
    (workspaceUtils.getRootWorkspacePath as jest.Mock).mockReturnValue('/workspace');
    (fsHelpers.fileOrFolderExists as jest.Mock).mockResolvedValue(false);

    const result = await checker.check();

    expect(result).toBe(false);
    expect(mockNotificationService.showErrorMessage).toHaveBeenCalledWith(expect.any(String));
  });
});

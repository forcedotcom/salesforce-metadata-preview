/*
 * Copyright (c) 2024, salesforce.com, inc.
 * All rights reserved.
 * Licensed under the BSD 3-Clause license.
 * For full license text, see LICENSE.txt file in the repo root or https://opensource.org/licenses/BSD-3-Clause
 */

import { notificationService } from '../../../src/commands';
import { SfCommandlet } from '../../../src/commands/sfCommandlet';
import {
  PreconditionChecker,
  ParametersGatherer,
  CommandletExecutor,
  ContinueResponse,
  CancelResponse
} from '../../../src/types';

jest.mock('../../../src/commands', () => ({
  notificationService: {
    showErrorMessage: jest.fn()
  }
}));

describe('SfCommandlet', () => {
  let mockPrechecker: jest.Mocked<PreconditionChecker>;
  let mockGatherer: jest.Mocked<ParametersGatherer<any>>;
  let mockExecutor: jest.Mocked<CommandletExecutor<any>>;

  beforeEach(() => {
    jest.clearAllMocks();

    mockPrechecker = {
      check: jest.fn().mockResolvedValue(true)
    };

    mockGatherer = {
      gather: jest.fn().mockResolvedValue({
        type: 'CONTINUE',
        data: { test: 'data' }
      })
    };

    mockExecutor = {
      execute: jest.fn().mockResolvedValue(undefined)
    };
  });

  it('should execute when precondition passes and data is gathered', async () => {
    const commandlet = new SfCommandlet(mockPrechecker, mockGatherer, mockExecutor);

    await commandlet.run();

    expect(mockPrechecker.check).toHaveBeenCalled();
    expect(mockGatherer.gather).toHaveBeenCalled();
    expect(mockExecutor.execute).toHaveBeenCalledWith({
      type: 'CONTINUE',
      data: { test: 'data' }
    });
  });

  it('should not execute when precondition fails', async () => {
    mockPrechecker.check.mockResolvedValue(false);

    const commandlet = new SfCommandlet(mockPrechecker, mockGatherer, mockExecutor);
    await commandlet.run();

    expect(mockPrechecker.check).toHaveBeenCalled();
    expect(mockGatherer.gather).not.toHaveBeenCalled();
    expect(mockExecutor.execute).not.toHaveBeenCalled();
  });

  it('should not execute when gatherer returns CANCEL', async () => {
    mockGatherer.gather.mockResolvedValue({ type: 'CANCEL' });

    const commandlet = new SfCommandlet(mockPrechecker, mockGatherer, mockExecutor);
    await commandlet.run();

    expect(mockPrechecker.check).toHaveBeenCalled();
    expect(mockGatherer.gather).toHaveBeenCalled();
    expect(mockExecutor.execute).not.toHaveBeenCalled();
  });

  it('should show error message when CANCEL has a message', async () => {
    const cancelResponse: CancelResponse = {
      type: 'CANCEL',
      msg: 'User cancelled operation'
    };
    mockGatherer.gather.mockResolvedValue(cancelResponse);

    const commandlet = new SfCommandlet(mockPrechecker, mockGatherer, mockExecutor);
    await commandlet.run();

    expect(notificationService.showErrorMessage).toHaveBeenCalledWith('User cancelled operation');
    expect(mockExecutor.execute).not.toHaveBeenCalled();
  });

  it('should not show error message when CANCEL has no message', async () => {
    const cancelResponse: CancelResponse = {
      type: 'CANCEL'
    };
    mockGatherer.gather.mockResolvedValue(cancelResponse);

    const commandlet = new SfCommandlet(mockPrechecker, mockGatherer, mockExecutor);
    await commandlet.run();

    expect(notificationService.showErrorMessage).not.toHaveBeenCalled();
    expect(mockExecutor.execute).not.toHaveBeenCalled();
  });

  it('should use custom postchecker when provided', async () => {
    const customPostchecker = {
      check: jest.fn().mockImplementation((inputs: ContinueResponse<any> | CancelResponse) => {
        if (inputs.type === 'CONTINUE') {
          return {
            type: 'CONTINUE',
            data: { ...inputs.data, modified: true }
          };
        }
        return inputs;
      })
    };

    const commandlet = new SfCommandlet(mockPrechecker, mockGatherer, mockExecutor, customPostchecker);
    await commandlet.run();

    expect(customPostchecker.check).toHaveBeenCalled();
    expect(mockExecutor.execute).toHaveBeenCalledWith({
      type: 'CONTINUE',
      data: { test: 'data', modified: true }
    });
  });

  it('should handle postchecker returning CANCEL', async () => {
    const customPostchecker = {
      check: jest.fn().mockResolvedValue({ type: 'CANCEL', msg: 'Post-check failed' })
    };

    const commandlet = new SfCommandlet(mockPrechecker, mockGatherer, mockExecutor, customPostchecker);
    await commandlet.run();

    expect(customPostchecker.check).toHaveBeenCalled();
    expect(mockExecutor.execute).not.toHaveBeenCalled();
    expect(notificationService.showErrorMessage).toHaveBeenCalledWith('Post-check failed');
  });

  it('should expose onDidFinishExecution event if executor has it', () => {
    const mockEvent = jest.fn();
    const executorWithEvent = {
      ...mockExecutor,
      onDidFinishExecution: mockEvent as any
    };

    const commandlet = new SfCommandlet(mockPrechecker, mockGatherer, executorWithEvent);

    expect(commandlet.onDidFinishExecution).toBe(mockEvent);
  });

  it('should not have onDidFinishExecution if executor does not provide it', () => {
    const commandlet = new SfCommandlet(mockPrechecker, mockGatherer, mockExecutor);

    expect(commandlet.onDidFinishExecution).toBeUndefined();
  });
});

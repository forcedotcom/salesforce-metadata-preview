/*
 * Copyright (c) 2024, salesforce.com, inc.
 * All rights reserved.
 * Licensed under the BSD 3-Clause license.
 * For full license text, see LICENSE.txt file in the repo root or https://opensource.org/licenses/BSD-3-Clause
 */

// This test file provides coverage for commandletExecutors.ts
// Due to the complex interdependencies with TelemetryService, ChannelService, etc.,
// we focus on testing the publicly accessible methods and interfaces.

import { Command, CommandBuilder } from '@salesforce/salesforcedx-utils';
import { SfCommandletExecutor, LibraryCommandletExecutor } from '../../../src/commands/commandletExecutors';
import { ContinueResponse } from '../../../src/types';

// These tests ensure the classes can be instantiated and basic structure is correct
describe('SfCommandletExecutor', () => {
  class TestSfCommandletExecutor extends SfCommandletExecutor<{ arg: string }> {
    public build(data: { arg: string }): Command {
      return new CommandBuilder('sf').withArg('test').withArg(data.arg).withLogName('test_command').build();
    }
  }

  it('should instantiate without output channel', () => {
    const executor = new TestSfCommandletExecutor();
    expect(executor).toBeDefined();
  });

  it('should have onDidFinishExecution event', () => {
    const executor = new TestSfCommandletExecutor();
    expect(executor.onDidFinishExecution).toBeDefined();
  });

  it('should build command correctly', () => {
    const executor = new TestSfCommandletExecutor();
    const command = executor.build({ arg: 'testArg' });

    expect(command).toBeDefined();
    expect(command.toString()).toContain('sf');
    expect(command.toString()).toContain('testArg');
  });
});

describe('LibraryCommandletExecutor', () => {
  class TestLibraryCommandletExecutor extends LibraryCommandletExecutor<{ value: string }> {
    public async run(response: ContinueResponse<{ value: string }>): Promise<boolean> {
      return response.data.value === 'success';
    }
  }

  it('should instantiate with required parameters', () => {
    const mockOutputChannel = {
      name: 'Test Channel',
      append: jest.fn(),
      appendLine: jest.fn(),
      clear: jest.fn(),
      dispose: jest.fn(),
      hide: jest.fn(),
      show: jest.fn(),
      replace: jest.fn()
    } as any;

    const executor = new TestLibraryCommandletExecutor('Test Command', 'test_command', mockOutputChannel);
    expect(executor).toBeDefined();
  });

  it('should call run method with correct parameters', async () => {
    const mockOutputChannel = {
      name: 'Test Channel',
      append: jest.fn(),
      appendLine: jest.fn(),
      clear: jest.fn(),
      dispose: jest.fn(),
      hide: jest.fn(),
      show: jest.fn(),
      replace: jest.fn()
    } as any;

    const executor = new TestLibraryCommandletExecutor('Test Command', 'test_command', mockOutputChannel);
    const response: ContinueResponse<{ value: string }> = {
      type: 'CONTINUE',
      data: { value: 'success' }
    };

    const result = await executor.run(response);
    expect(result).toBe(true);
  });

  it('should return false when run fails', async () => {
    const mockOutputChannel = {
      name: 'Test Channel',
      append: jest.fn(),
      appendLine: jest.fn(),
      clear: jest.fn(),
      dispose: jest.fn(),
      hide: jest.fn(),
      show: jest.fn(),
      replace: jest.fn()
    } as any;

    const executor = new TestLibraryCommandletExecutor('Test Command', 'test_command', mockOutputChannel);
    const response: ContinueResponse<{ value: string }> = {
      type: 'CONTINUE',
      data: { value: 'failure' }
    };

    const result = await executor.run(response);
    expect(result).toBe(false);
  });

  it('should have telemetryData property', () => {
    const mockOutputChannel = {
      name: 'Test Channel',
      append: jest.fn(),
      appendLine: jest.fn(),
      clear: jest.fn(),
      dispose: jest.fn(),
      hide: jest.fn(),
      show: jest.fn(),
      replace: jest.fn()
    } as any;

    const executor = new TestLibraryCommandletExecutor('Test Command', 'test_command', mockOutputChannel);

    // Accessing telemetryData should not throw
    expect(() => executor.telemetryData).not.toThrow();
  });
});

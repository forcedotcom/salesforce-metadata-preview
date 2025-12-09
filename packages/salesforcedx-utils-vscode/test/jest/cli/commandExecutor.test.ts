/*
 * Copyright (c) 2017, salesforce.com, inc.
 * All rights reserved.
 * Licensed under the BSD 3-Clause license.
 * For full license text, see LICENSE.txt file in the repo root or https://opensource.org/licenses/BSD-3-Clause
 */

import { Command, CommandBuilder, GlobalCliEnvironment, CancellationToken } from '@salesforce/salesforcedx-utils';
import * as cross_spawn_module from 'cross-spawn';
import { SpawnOptions } from 'node:child_process';
import { EventEmitter } from 'node:events';
import * as kill_module from 'tree-kill';
import { CliCommandExecutor, CliCommandExecution } from '../../../src/cli/commandExecutor';

// Mock cross-spawn and tree-kill
jest.mock('cross-spawn');
jest.mock('tree-kill');

const cross_spawn = cross_spawn_module as unknown as jest.Mock;
const kill = kill_module as unknown as jest.Mock;

describe('CliCommandExecutor', () => {
  let command: Command;
  let options: SpawnOptions;

  beforeEach(() => {
    const builder = new CommandBuilder('sf').withArg('project').withArg('create').withArg('--name').withArg('test');
    command = builder.build();
    options = {
      cwd: '/test/dir',
      env: {}
    };

    // Mock tree-kill to immediately call its callback for cleanup in tests
    kill.mockImplementation((pid: number, signal: string, callback: (err: any) => void) => {
      callback(null);
    });
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('constructor', () => {
    it('should create an instance with command and options', () => {
      const executor = new CliCommandExecutor(command, options);
      expect(executor).toBeInstanceOf(CliCommandExecutor);
    });

    it('should patch environment variables when inheritGlobalEnvironmentVariables is true', () => {
      GlobalCliEnvironment.environmentVariables.set('TEST_VAR', 'test_value');
      const executor = new CliCommandExecutor(command, options, true);
      expect(executor).toBeInstanceOf(CliCommandExecutor);
    });

    it('should not patch environment variables when inheritGlobalEnvironmentVariables is false', () => {
      const executor = new CliCommandExecutor(command, options, false);
      expect(executor).toBeInstanceOf(CliCommandExecutor);
    });
  });

  describe('environment handling', () => {
    let mockChildProcess: any;

    beforeEach(() => {
      mockChildProcess = new EventEmitter();
      mockChildProcess.pid = 12345;
      mockChildProcess.stdout = new EventEmitter();
      mockChildProcess.stderr = new EventEmitter();
      cross_spawn.mockReturnValue(mockChildProcess);
    });

    it('should inherit global environment variables', () => {
      GlobalCliEnvironment.environmentVariables.set('TEST_VAR', 'test_value');

      const executor = new CliCommandExecutor(command, options, true);
      const execution = executor.execute();

      expect(execution).toBeInstanceOf(CliCommandExecution);
      expect(cross_spawn).toHaveBeenCalled();

      // Check that the spawned command has the environment variables
      const spawnOptions = cross_spawn.mock.calls[0][2];
      expect(spawnOptions.env).toHaveProperty('TEST_VAR', 'test_value');
      expect(spawnOptions.env).toHaveProperty('SFDX_TOOL', 'salesforce-vscode-extensions');

      GlobalCliEnvironment.environmentVariables.clear();
    });
  });

  describe('execute', () => {
    let mockChildProcess: any;

    beforeEach(() => {
      mockChildProcess = new EventEmitter();
      mockChildProcess.pid = 12345;
      mockChildProcess.stdout = new EventEmitter();
      mockChildProcess.stderr = new EventEmitter();

      cross_spawn.mockReturnValue(mockChildProcess);
    });

    it('should spawn a process and return CliCommandExecution', () => {
      const executor = new CliCommandExecutor(command, options);
      const execution = executor.execute();

      expect(cross_spawn).toHaveBeenCalledWith('sf', ['project', 'create', '--name', 'test'], expect.any(Object));
      expect(execution).toBeInstanceOf(CliCommandExecution);
    });

    it('should pass cancellation token to execution', () => {
      const cancellationToken: CancellationToken = {
        isCancellationRequested: false
      };

      const mockProcess: any = new EventEmitter();
      mockProcess.pid = 12345;
      mockProcess.stdout = new EventEmitter();
      mockProcess.stderr = new EventEmitter();
      cross_spawn.mockReturnValue(mockProcess);

      const executor = new CliCommandExecutor(command, options);
      const execution = executor.execute(cancellationToken);

      expect(execution.cancellationToken).toBe(cancellationToken);

      // Clean up: emit exit to unsubscribe the cancellation polling timer
      mockProcess.emit('exit', 0);
    });

    it('should execute without cancellation token', () => {
      const executor = new CliCommandExecutor(command, options);
      const execution = executor.execute();

      expect(execution.cancellationToken).toBeUndefined();
    });
  });
});

describe('CliCommandExecution', () => {
  let command: Command;
  let mockChildProcess: any;
  let cancellationToken: CancellationToken;

  beforeEach(() => {
    const builder = new CommandBuilder('sf').withArg('project').withArg('create');
    command = builder.build();
    mockChildProcess = new EventEmitter();
    mockChildProcess.pid = 12345;
    mockChildProcess.stdout = new EventEmitter();
    mockChildProcess.stderr = new EventEmitter();

    cancellationToken = {
      isCancellationRequested: false
    };
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('constructor', () => {
    it('should create an instance with command and child process', () => {
      const execution = new CliCommandExecution(command, mockChildProcess);
      expect(execution).toBeInstanceOf(CliCommandExecution);
      expect(execution.command).toBe(command);
    });

    it('should throw error if child process has no pid', () => {
      const processNoPid = new EventEmitter() as any;
      processNoPid.pid = undefined;
      processNoPid.stdout = new EventEmitter();
      processNoPid.stderr = new EventEmitter();

      expect(() => {
        new CliCommandExecution(command, processNoPid);
      }).toThrow('CLI Command process failed to start');
    });

    it('should create observables for process events', () => {
      const execution = new CliCommandExecution(command, mockChildProcess);

      expect(execution.processExitSubject).toBeDefined();
      expect(execution.processErrorSubject).toBeDefined();
      expect(execution.stdoutSubject).toBeDefined();
      expect(execution.stderrSubject).toBeDefined();
    });

    it('should handle cancellation token', () => {
      const execution = new CliCommandExecution(command, mockChildProcess, cancellationToken);
      expect(execution.cancellationToken).toBe(cancellationToken);

      // Clean up: emit exit to unsubscribe the cancellation polling timer
      mockChildProcess.emit('exit', 0);
    });

    it('should not have cancellation token when not provided', () => {
      const execution = new CliCommandExecution(command, mockChildProcess);
      expect(execution.cancellationToken).toBeUndefined();
    });
  });

  describe('process observables', () => {
    it('should emit stdout data', done => {
      const execution = new CliCommandExecution(command, mockChildProcess);

      execution.stdoutSubject.subscribe(data => {
        expect(data.toString()).toBe('stdout data');
        done();
      });

      mockChildProcess.stdout.emit('data', Buffer.from('stdout data'));
    });

    it('should emit stderr data', done => {
      const execution = new CliCommandExecution(command, mockChildProcess);

      execution.stderrSubject.subscribe(data => {
        expect(data.toString()).toBe('stderr data');
        done();
      });

      mockChildProcess.stderr.emit('data', Buffer.from('stderr data'));
    });

    it('should emit exit event with exit code', done => {
      const execution = new CliCommandExecution(command, mockChildProcess);

      execution.processExitSubject.subscribe((exitCode: any) => {
        expect(exitCode).toBe(0);
        done();
      });

      mockChildProcess.emit('exit', 0);
    });

    it('should emit error event', done => {
      const execution = new CliCommandExecution(command, mockChildProcess);
      const testError = new Error('Test error');

      execution.processErrorSubject.subscribe((error: any) => {
        expect(error).toBe(testError);
        done();
      });

      mockChildProcess.emit('error', testError);
    });
  });

  describe('killExecution', () => {
    beforeEach(() => {
      kill.mockImplementation((pid: number, signal: string, callback: (err: any) => void) => {
        callback(null);
      });
    });

    it('should kill the process with default signal', async () => {
      const execution = new CliCommandExecution(command, mockChildProcess);

      await execution.killExecution();

      expect(kill).toHaveBeenCalledWith(12345, 'SIGKILL', expect.any(Function));
    });

    it('should kill the process with custom signal', async () => {
      const execution = new CliCommandExecution(command, mockChildProcess);

      await execution.killExecution('SIGTERM');

      expect(kill).toHaveBeenCalledWith(12345, 'SIGTERM', expect.any(Function));
    });

    it('should reject if kill fails', async () => {
      const testError = new Error('Kill failed');
      kill.mockImplementation((pid: number, signal: string, callback: (err: any) => void) => {
        callback(testError);
      });

      const execution = new CliCommandExecution(command, mockChildProcess);

      await expect(execution.killExecution()).rejects.toThrow('Kill failed');
    });
  });

  describe('cancellation', () => {
    beforeEach(() => {
      jest.useFakeTimers();
      kill.mockImplementation((pid: number, signal: string, callback: (err: any) => void) => {
        callback(null);
      });
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it('should kill process when cancellation is requested', async () => {
      const testCancellationToken: CancellationToken = {
        isCancellationRequested: false
      };

      new CliCommandExecution(command, mockChildProcess, testCancellationToken);

      // Request cancellation
      testCancellationToken.isCancellationRequested = true;

      // Advance timer to trigger cancellation check
      jest.advanceTimersByTime(1000);

      // Use real timers briefly for the async operation
      jest.useRealTimers();
      await new Promise(resolve => setTimeout(resolve, 10));
      jest.useFakeTimers();

      expect(kill).toHaveBeenCalled();
    });

    it('should stop checking for cancellation after process exits', () => {
      new CliCommandExecution(command, mockChildProcess, cancellationToken);

      // Emit exit event
      mockChildProcess.emit('exit', 0);

      // Advance timers
      jest.advanceTimersByTime(5000);

      // Kill should not be called since process already exited
      expect(kill).not.toHaveBeenCalled();
    });

    it('should stop checking for cancellation after process errors', () => {
      new CliCommandExecution(command, mockChildProcess, cancellationToken);

      // Emit error event
      mockChildProcess.emit('error', new Error('Process error'));

      // Advance timers
      jest.advanceTimersByTime(5000);

      // Kill should not be called since process already errored
      expect(kill).not.toHaveBeenCalled();
    });

    it('should handle kill errors during cancellation', async () => {
      const consoleLogSpy = jest.spyOn(console, 'log').mockImplementation();
      const testError = new Error('Kill error');

      kill.mockImplementation((pid: number, signal: string, callback: (err: any) => void) => {
        callback(testError);
      });

      const errorCancellationToken: CancellationToken = {
        isCancellationRequested: true
      };

      new CliCommandExecution(command, mockChildProcess, errorCancellationToken);

      // Advance timer to trigger cancellation check
      jest.advanceTimersByTime(1000);

      // Use real timers briefly for the async operation
      jest.useRealTimers();
      await new Promise(resolve => setTimeout(resolve, 100));
      jest.useFakeTimers();

      expect(consoleLogSpy).toHaveBeenCalled();
      consoleLogSpy.mockRestore();
    });
  });
});

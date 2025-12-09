/*
 * Copyright (c) 2020, salesforce.com, inc.
 * All rights reserved.
 * Licensed under the BSD 3-Clause license.
 * For full license text, see LICENSE.txt file in the repo root or https://opensource.org/licenses/BSD-3-Clause
 */

import { Command, CommandBuilder } from '@salesforce/salesforcedx-utils';
import { LocalCommandExecution } from '../../../src/cli/localCommandExecutor';

describe('LocalCommandExecution', () => {
  let command: Command;

  beforeEach(() => {
    const builder = new CommandBuilder('test-command');
    command = builder.build();
  });

  describe('constructor', () => {
    it('should create an instance with command', () => {
      const execution = new LocalCommandExecution(command);

      expect(execution).toBeInstanceOf(LocalCommandExecution);
      expect(execution.command).toBe(command);
    });

    it('should have observables for process events', () => {
      const execution = new LocalCommandExecution(command);

      expect(execution.processExitSubject).toBeDefined();
      expect(execution.processErrorSubject).toBeDefined();
      expect(execution.stdoutSubject).toBeDefined();
      expect(execution.stderrSubject).toBeDefined();
    });
  });

  describe('event constants', () => {
    it('should have correct event names', () => {
      expect(LocalCommandExecution.EXIT_EVENT).toBe('exitEvent');
      expect(LocalCommandExecution.ERROR_EVENT).toBe('errorEvent');
      expect(LocalCommandExecution.STDOUT_EVENT).toBe('stdoutEvent');
      expect(LocalCommandExecution.STDERR_EVENT).toBe('stderrEvent');
    });

    it('should have correct exit codes', () => {
      expect(LocalCommandExecution.SUCCESS_CODE).toBe(0);
      expect(LocalCommandExecution.FAILURE_CODE).toBe(1);
    });
  });

  describe('event emitters', () => {
    it('should emit exit events', done => {
      const execution = new LocalCommandExecution(command);

      execution.processExitSubject.subscribe((exitCode: any) => {
        expect(exitCode).toBe(0);
        done();
      });

      execution.cmdEmitter.emit(LocalCommandExecution.EXIT_EVENT, 0);
    });

    it('should emit error events', done => {
      const execution = new LocalCommandExecution(command);
      const testError = new Error('Test error');

      execution.processErrorSubject.subscribe((error: any) => {
        expect(error).toBe(testError);
        done();
      });

      execution.cmdEmitter.emit(LocalCommandExecution.ERROR_EVENT, testError);
    });

    it('should emit stdout events', done => {
      const execution = new LocalCommandExecution(command);
      const testData = 'stdout data';

      execution.stdoutSubject.subscribe((data: any) => {
        expect(data).toBe(testData);
        done();
      });

      execution.cmdEmitter.emit(LocalCommandExecution.STDOUT_EVENT, testData);
    });

    it('should emit stderr events', done => {
      const execution = new LocalCommandExecution(command);
      const testData = 'stderr data';

      execution.stderrSubject.subscribe((data: any) => {
        expect(data).toBe(testData);
        done();
      });

      execution.cmdEmitter.emit(LocalCommandExecution.STDERR_EVENT, testData);
    });
  });
});

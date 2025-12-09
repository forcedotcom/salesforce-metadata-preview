/*
 * Copyright (c) 2020, salesforce.com, inc.
 * All rights reserved.
 * Licensed under the BSD 3-Clause license.
 * For full license text, see LICENSE.txt file in the repo root or https://opensource.org/licenses/BSD-3-Clause
 */

import { CommandExecution } from '@salesforce/salesforcedx-utils';
import { Subject } from 'rxjs/Subject';
import { OutputChannel } from 'vscode';
import { ChannelService } from '../../../src/commands/channelService';
import { SettingsService } from '../../../src/settings';

describe('ChannelService', () => {
  let mockChannel: OutputChannel;
  let channelService: ChannelService;
  let mockExecution: CommandExecution;

  beforeEach(() => {
    // Mock OutputChannel
    mockChannel = {
      append: jest.fn(),
      appendLine: jest.fn(),
      clear: jest.fn(),
      show: jest.fn(),
      hide: jest.fn(),
      dispose: jest.fn(),
      name: 'Test Channel',
      replace: jest.fn()
    } as unknown as OutputChannel;

    channelService = new ChannelService(mockChannel);

    // Mock CommandExecution
    mockExecution = {
      command: {
        toString: jest.fn().mockReturnValue('sf:project:create'),
        toCommand: jest.fn().mockReturnValue('sf project create')
      },
      stderrSubject: new Subject(),
      stdoutSubject: new Subject(),
      processExitSubject: new Subject(),
      processErrorSubject: new Subject()
    } as unknown as CommandExecution;
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('getInstance', () => {
    it('should create a new instance for a channel name', () => {
      const instance = ChannelService.getInstance('Test Channel');
      expect(instance).toBeInstanceOf(ChannelService);
    });

    it('should return the same instance for the same channel name', () => {
      const instance1 = ChannelService.getInstance('Test Channel 2');
      const instance2 = ChannelService.getInstance('Test Channel 2');
      expect(instance1).toBe(instance2);
    });

    it('should return different instances for different channel names', () => {
      const instance1 = ChannelService.getInstance('Channel A');
      const instance2 = ChannelService.getInstance('Channel B');
      expect(instance1).not.toBe(instance2);
    });
  });

  describe('appendLine', () => {
    it('should append a line to the channel', () => {
      const text = 'Test message';
      channelService.appendLine(text);
      expect(mockChannel.appendLine).toHaveBeenCalledWith(text);
    });
  });

  describe('clear', () => {
    it('should clear the channel', () => {
      channelService.clear();
      expect(mockChannel.clear).toHaveBeenCalled();
    });
  });

  describe('showChannelOutput', () => {
    it('should show the channel', () => {
      channelService.showChannelOutput();
      expect(mockChannel.show).toHaveBeenCalledWith(true);
    });
  });

  describe('showCommandWithTimestamp', () => {
    it('should append command with timestamp', () => {
      const commandName = 'sf project create';
      channelService.showCommandWithTimestamp(commandName);
      expect(mockChannel.appendLine).toHaveBeenCalled();
      const call = (mockChannel.appendLine as jest.Mock).mock.calls[0][0];
      expect(call).toMatch(/\d{2}:\d{2}:\d{2}\.\d+/); // Check for timestamp format
      expect(call).toContain(commandName);
    });
  });

  describe('streamCommandOutput', () => {
    beforeEach(() => {
      jest.spyOn(SettingsService, 'getEnableClearOutputBeforeEachCommand').mockReturnValue(false);
    });

    it('should subscribe to stdout and stderr', () => {
      channelService.streamCommandOutput(mockExecution);

      const stdoutData = Buffer.from('stdout message');
      const stderrData = Buffer.from('stderr message');

      (mockExecution.stdoutSubject as Subject<Buffer | string>).next(stdoutData);
      (mockExecution.stderrSubject as Subject<Buffer | string>).next(stderrData);

      expect(mockChannel.append).toHaveBeenCalledWith('stdout message');
      expect(mockChannel.append).toHaveBeenCalledWith('stderr message');
    });

    it('should handle ANSI color codes in output', () => {
      channelService.streamCommandOutput(mockExecution);

      const ansiData = Buffer.from('\x1b[31mRed text\x1b[0m');
      (mockExecution.stdoutSubject as Subject<Buffer | string>).next(ansiData);

      expect(mockChannel.append).toHaveBeenCalledWith('Red text');
    });
  });

  describe('streamCommandStartStop', () => {
    beforeEach(() => {
      jest.spyOn(SettingsService, 'getEnableClearOutputBeforeEachCommand').mockReturnValue(false);
    });

    it('should show command start message', () => {
      channelService.streamCommandStartStop(mockExecution);

      expect(mockChannel.appendLine).toHaveBeenCalled();
      expect(mockChannel.append).toHaveBeenCalled();
    });

    it('should clear output before command when setting is enabled', () => {
      jest.spyOn(SettingsService, 'getEnableClearOutputBeforeEachCommand').mockReturnValue(true);

      channelService.streamCommandStartStop(mockExecution);

      expect(mockChannel.clear).toHaveBeenCalled();
    });

    it('should handle process exit with exit code', () => {
      channelService.streamCommandStartStop(mockExecution);

      (mockExecution.processExitSubject as Subject<number | undefined>).next(0);

      expect(mockChannel.appendLine).toHaveBeenCalled();
      const calls = (mockChannel.appendLine as jest.Mock).mock.calls;
      // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
      const exitCall = calls.find(call => call[0]?.includes('ended with exit code') || call[0]?.includes('ended'));
      expect(exitCall).toBeDefined();
    });

    it('should handle process exit with undefined exit code', () => {
      channelService.streamCommandStartStop(mockExecution);

      (mockExecution.processExitSubject as Subject<number | undefined>).next(undefined);

      expect(mockChannel.appendLine).toHaveBeenCalled();
    });

    it('should handle process exit with null exit code', () => {
      channelService.streamCommandStartStop(mockExecution);

      (mockExecution.processExitSubject as Subject<number | undefined>).next(null as any);

      expect(mockChannel.appendLine).toHaveBeenCalled();
    });

    it('should handle process error with ENOENT for sfdx', () => {
      channelService.streamCommandStartStop(mockExecution);

      const error = new Error('spawn sfdx ENOENT');
      (mockExecution.processErrorSubject as Subject<Error | undefined>).next(error);

      // Check that appendLine was called (for start message and command with timestamp after error)
      expect(mockChannel.appendLine).toHaveBeenCalled();
      const calls = (mockChannel.appendLine as jest.Mock).mock.calls;
      // Should have at least command start and error handling calls
      expect(calls.length).toBeGreaterThanOrEqual(2);
    });

    it('should handle process error with generic error message', () => {
      channelService.streamCommandStartStop(mockExecution);

      const error = new Error('Generic error');
      (mockExecution.processErrorSubject as Subject<Error | undefined>).next(error);

      expect(mockChannel.appendLine).toHaveBeenCalled();
      const calls = (mockChannel.appendLine as jest.Mock).mock.calls;
      // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
      const errorCall = calls.find(call => call[0]?.includes('error') || call[0]?.includes('Generic error'));
      expect(errorCall).toBeDefined();
    });

    it('should handle process error with undefined error', () => {
      channelService.streamCommandStartStop(mockExecution);

      (mockExecution.processErrorSubject as Subject<Error | undefined>).next(undefined);

      expect(mockChannel.appendLine).toHaveBeenCalled();
    });
  });
});

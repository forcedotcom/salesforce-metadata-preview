import { Logger, LogLevel } from '../../src/logger/Logger';

describe('Logger', () => {
  let mockOutputChannel: any;
  let logger: Logger;

  beforeEach(() => {
    // Reset static state before each test
    Logger.setLogLevel(LogLevel.INFO);
    if (Logger.getOutputChannel()) {
      Logger.disposeOutputChannel();
    }

    // Create mock output channel
    mockOutputChannel = {
      appendLine: jest.fn(),
      show: jest.fn(),
      dispose: jest.fn()
    };

    logger = new Logger('TestClass');
  });

  afterEach(() => {
    Logger.disposeOutputChannel();
    jest.restoreAllMocks();
  });

  describe('initializeOutputChannel', () => {
    it('should initialize the output channel', () => {
      Logger.initializeOutputChannel(mockOutputChannel);
      expect(Logger.getOutputChannel()).toBe(mockOutputChannel);
    });

    it('should allow reinitialization with a new output channel', () => {
      Logger.initializeOutputChannel(mockOutputChannel);
      const newMockChannel = {
        appendLine: jest.fn(),
        show: jest.fn(),
        dispose: jest.fn()
      };
      Logger.initializeOutputChannel(newMockChannel);
      expect(Logger.getOutputChannel()).toBe(newMockChannel);
    });
  });

  describe('disposeOutputChannel', () => {
    it('should dispose the output channel', () => {
      Logger.initializeOutputChannel(mockOutputChannel);
      Logger.disposeOutputChannel();
      expect(mockOutputChannel.dispose).toHaveBeenCalled();
      expect(Logger.getOutputChannel()).toBeUndefined();
    });

    it('should not throw error if output channel is not initialized', () => {
      expect(() => Logger.disposeOutputChannel()).not.toThrow();
    });
  });

  describe('setLogLevel', () => {
    beforeEach(() => {
      Logger.initializeOutputChannel(mockOutputChannel);
    });

    it('should set log level to DEBUG', () => {
      Logger.setLogLevel(LogLevel.DEBUG);
      logger.debug('debug message');
      expect(mockOutputChannel.appendLine).toHaveBeenCalled();
      expect(mockOutputChannel.appendLine.mock.calls[0][0]).toContain('[DEBUG]');
    });

    it('should set log level to INFO', () => {
      Logger.setLogLevel(LogLevel.INFO);
      logger.debug('debug message');
      expect(mockOutputChannel.appendLine).not.toHaveBeenCalled();

      logger.info('info message');
      expect(mockOutputChannel.appendLine).toHaveBeenCalled();
    });

    it('should set log level to WARN', () => {
      Logger.setLogLevel(LogLevel.WARN);
      logger.info('info message');
      expect(mockOutputChannel.appendLine).not.toHaveBeenCalled();

      logger.warn('warn message');
      expect(mockOutputChannel.appendLine).toHaveBeenCalled();
    });

    it('should set log level to ERROR', () => {
      Logger.setLogLevel(LogLevel.ERROR);
      logger.warn('warn message');
      expect(mockOutputChannel.appendLine).not.toHaveBeenCalled();

      logger.error('error message');
      expect(mockOutputChannel.appendLine).toHaveBeenCalled();
    });
  });

  describe('debug', () => {
    beforeEach(() => {
      Logger.initializeOutputChannel(mockOutputChannel);
      Logger.setLogLevel(LogLevel.DEBUG);
    });

    it('should log debug message', () => {
      logger.debug('test debug');
      expect(mockOutputChannel.appendLine).toHaveBeenCalledWith(
        expect.stringContaining('[DEBUG] [TestClass] test debug')
      );
    });

    it('should not log debug when level is INFO', () => {
      Logger.setLogLevel(LogLevel.INFO);
      logger.debug('test debug');
      expect(mockOutputChannel.appendLine).not.toHaveBeenCalled();
    });

    it('should log debug with additional arguments', () => {
      logger.debug('test', 'arg1', 'arg2');
      expect(mockOutputChannel.appendLine).toHaveBeenCalledWith(
        expect.stringContaining('[DEBUG] [TestClass] test arg1 arg2')
      );
    });
  });

  describe('info', () => {
    beforeEach(() => {
      Logger.initializeOutputChannel(mockOutputChannel);
      Logger.setLogLevel(LogLevel.INFO);
    });

    it('should log info message', () => {
      logger.info('test info');
      expect(mockOutputChannel.appendLine).toHaveBeenCalledWith(
        expect.stringContaining('[INFO] [TestClass] test info')
      );
    });

    it('should not log info when level is WARN', () => {
      Logger.setLogLevel(LogLevel.WARN);
      logger.info('test info');
      expect(mockOutputChannel.appendLine).not.toHaveBeenCalled();
    });

    it('should log info with additional arguments', () => {
      logger.info('test', { key: 'value' });
      const call = mockOutputChannel.appendLine.mock.calls[0][0];
      expect(call).toContain('[INFO] [TestClass] test');
      expect(call).toContain('"key"');
      expect(call).toContain('"value"');
    });
  });

  describe('warn', () => {
    beforeEach(() => {
      Logger.initializeOutputChannel(mockOutputChannel);
      Logger.setLogLevel(LogLevel.WARN);
    });

    it('should log warn message', () => {
      logger.warn('test warn');
      expect(mockOutputChannel.appendLine).toHaveBeenCalledWith(
        expect.stringContaining('[WARN] [TestClass] test warn')
      );
    });

    it('should not log warn when level is ERROR', () => {
      Logger.setLogLevel(LogLevel.ERROR);
      logger.warn('test warn');
      expect(mockOutputChannel.appendLine).not.toHaveBeenCalled();
    });

    it('should log warn with additional arguments', () => {
      logger.warn('warning', 123);
      expect(mockOutputChannel.appendLine).toHaveBeenCalledWith(
        expect.stringContaining('[WARN] [TestClass] warning 123')
      );
    });
  });

  describe('error', () => {
    beforeEach(() => {
      Logger.initializeOutputChannel(mockOutputChannel);
      Logger.setLogLevel(LogLevel.ERROR);
    });

    it('should log error message', () => {
      logger.error('test error');
      expect(mockOutputChannel.appendLine).toHaveBeenCalledWith(
        expect.stringContaining('[ERROR] [TestClass] test error')
      );
    });

    it('should log error with Error object', () => {
      const error = new Error('Something went wrong');
      logger.error('test error', error);

      expect(mockOutputChannel.appendLine).toHaveBeenCalledWith(
        expect.stringContaining('[ERROR] [TestClass] test error')
      );
      expect(mockOutputChannel.appendLine).toHaveBeenCalledWith(expect.stringContaining('Error: Something went wrong'));
      expect(mockOutputChannel.appendLine).toHaveBeenCalledWith(expect.stringContaining('Stack:'));
    });

    it('should log error with non-Error object', () => {
      logger.error('test error', 'string error');

      expect(mockOutputChannel.appendLine).toHaveBeenCalledWith(
        expect.stringContaining('[ERROR] [TestClass] test error')
      );
      expect(mockOutputChannel.appendLine).toHaveBeenCalledWith(expect.stringContaining('Error: string error'));
    });

    it('should log error with additional arguments', () => {
      logger.error('error', new Error('fail'), 'extra');
      const calls = mockOutputChannel.appendLine.mock.calls;
      expect(calls[0][0]).toContain('[ERROR] [TestClass] error extra');
    });
  });

  describe('formatMessage', () => {
    beforeEach(() => {
      Logger.initializeOutputChannel(mockOutputChannel);
    });

    it('should format message with object argument', () => {
      logger.info('test', { name: 'John', age: 30 });
      const call = mockOutputChannel.appendLine.mock.calls[0][0];
      expect(call).toContain('test');
      expect(call).toContain('"name": "John"');
      expect(call).toContain('"age": 30');
    });

    it('should format message with multiple arguments', () => {
      logger.info('test', 'arg1', 123, true);
      expect(mockOutputChannel.appendLine).toHaveBeenCalledWith(expect.stringContaining('test arg1 123 true'));
    });

    it('should handle circular reference in object', () => {
      const obj: any = { name: 'test' };
      obj.self = obj;
      logger.info('circular', obj);
      expect(mockOutputChannel.appendLine).toHaveBeenCalled();
    });
  });

  describe('show', () => {
    beforeEach(() => {
      Logger.initializeOutputChannel(mockOutputChannel);
    });

    it('should show the output channel', () => {
      logger.show();
      expect(mockOutputChannel.show).toHaveBeenCalledWith(true);
    });

    it('should not throw error if output channel is not initialized', () => {
      Logger.disposeOutputChannel();
      const newLogger = new Logger('Test');
      expect(() => newLogger.show()).not.toThrow();
    });
  });

  describe('fallback to console', () => {
    let consoleLogSpy: jest.SpyInstance;

    beforeEach(() => {
      consoleLogSpy = jest.spyOn(console, 'log').mockImplementation();
    });

    afterEach(() => {
      consoleLogSpy.mockRestore();
    });

    it('should fallback to console.log when output channel is not initialized', () => {
      logger.info('test message');
      expect(consoleLogSpy).toHaveBeenCalledWith(expect.stringContaining('[INFO] [TestClass] test message'));
    });

    it('should use output channel when initialized', () => {
      Logger.initializeOutputChannel(mockOutputChannel);
      logger.info('test message');
      expect(mockOutputChannel.appendLine).toHaveBeenCalled();
      expect(consoleLogSpy).not.toHaveBeenCalled();
    });
  });

  describe('timestamp', () => {
    beforeEach(() => {
      Logger.initializeOutputChannel(mockOutputChannel);
    });

    it('should include timestamp in ISO format', () => {
      logger.info('test');
      const call = mockOutputChannel.appendLine.mock.calls[0][0];
      expect(call).toMatch(/^\[\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z\]/);
    });
  });

  describe('multiple logger instances', () => {
    beforeEach(() => {
      Logger.initializeOutputChannel(mockOutputChannel);
    });

    it('should use different class names for different instances', () => {
      const logger1 = new Logger('Class1');
      const logger2 = new Logger('Class2');

      logger1.info('message from class 1');
      logger2.info('message from class 2');

      expect(mockOutputChannel.appendLine).toHaveBeenCalledWith(expect.stringContaining('[Class1]'));
      expect(mockOutputChannel.appendLine).toHaveBeenCalledWith(expect.stringContaining('[Class2]'));
    });

    it('should share the same output channel', () => {
      const logger1 = new Logger('Class1');
      const logger2 = new Logger('Class2');

      logger1.info('test1');
      logger2.info('test2');

      expect(mockOutputChannel.appendLine).toHaveBeenCalledTimes(2);
    });
  });
});

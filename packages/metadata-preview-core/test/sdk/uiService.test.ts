import { IUIService } from '../../src/sdk/uiService';

describe('IUIService', () => {
  describe('interface structure', () => {
    it('should allow implementing a basic UI service', () => {
      const uiService: IUIService = {
        showError: (message: string) => {
          console.error(message);
        },
        showWarning: (message: string) => {
          console.warn(message);
        },
        showInfo: (message: string) => {
          console.info(message);
        },
        withProgress: async <T>(title: string, task: () => Promise<T>): Promise<T> => {
          console.log(`Starting: ${title}`);
          const result = await task();
          console.log(`Completed: ${title}`);
          return result;
        }
      };

      expect(uiService.showError).toBeDefined();
      expect(uiService.showWarning).toBeDefined();
      expect(uiService.showInfo).toBeDefined();
      expect(uiService.withProgress).toBeDefined();
    });
  });

  describe('showError', () => {
    it('should call showError with message', () => {
      const mockShowError = jest.fn();
      const uiService: IUIService = {
        showError: mockShowError,
        showWarning: jest.fn(),
        showInfo: jest.fn(),
        withProgress: jest.fn()
      };

      uiService.showError('Test error message');

      expect(mockShowError).toHaveBeenCalledWith('Test error message');
      expect(mockShowError).toHaveBeenCalledTimes(1);
    });

    it('should accept empty string', () => {
      const mockShowError = jest.fn();
      const uiService: IUIService = {
        showError: mockShowError,
        showWarning: jest.fn(),
        showInfo: jest.fn(),
        withProgress: jest.fn()
      };

      uiService.showError('');

      expect(mockShowError).toHaveBeenCalledWith('');
    });

    it('should accept multi-line messages', () => {
      const mockShowError = jest.fn();
      const uiService: IUIService = {
        showError: mockShowError,
        showWarning: jest.fn(),
        showInfo: jest.fn(),
        withProgress: jest.fn()
      };

      const multilineMessage = 'Error occurred:\nLine 1\nLine 2';
      uiService.showError(multilineMessage);

      expect(mockShowError).toHaveBeenCalledWith(multilineMessage);
    });
  });

  describe('showWarning', () => {
    it('should call showWarning with message', () => {
      const mockShowWarning = jest.fn();
      const uiService: IUIService = {
        showError: jest.fn(),
        showWarning: mockShowWarning,
        showInfo: jest.fn(),
        withProgress: jest.fn()
      };

      uiService.showWarning('Test warning message');

      expect(mockShowWarning).toHaveBeenCalledWith('Test warning message');
      expect(mockShowWarning).toHaveBeenCalledTimes(1);
    });

    it('should accept empty string', () => {
      const mockShowWarning = jest.fn();
      const uiService: IUIService = {
        showError: jest.fn(),
        showWarning: mockShowWarning,
        showInfo: jest.fn(),
        withProgress: jest.fn()
      };

      uiService.showWarning('');

      expect(mockShowWarning).toHaveBeenCalledWith('');
    });
  });

  describe('showInfo', () => {
    it('should call showInfo with message', () => {
      const mockShowInfo = jest.fn();
      const uiService: IUIService = {
        showError: jest.fn(),
        showWarning: jest.fn(),
        showInfo: mockShowInfo,
        withProgress: jest.fn()
      };

      uiService.showInfo('Test info message');

      expect(mockShowInfo).toHaveBeenCalledWith('Test info message');
      expect(mockShowInfo).toHaveBeenCalledTimes(1);
    });

    it('should accept empty string', () => {
      const mockShowInfo = jest.fn();
      const uiService: IUIService = {
        showError: jest.fn(),
        showWarning: jest.fn(),
        showInfo: mockShowInfo,
        withProgress: jest.fn()
      };

      uiService.showInfo('');

      expect(mockShowInfo).toHaveBeenCalledWith('');
    });
  });

  describe('withProgress', () => {
    it('should execute task and return result', async () => {
      const mockWithProgress = jest
        .fn()
        .mockImplementation(async <T>(_title: string, task: () => Promise<T>): Promise<T> => {
          return await task();
        });

      const uiService: IUIService = {
        showError: jest.fn(),
        showWarning: jest.fn(),
        showInfo: jest.fn(),

        withProgress: mockWithProgress as any
      };

      const task = jest.fn(async () => 'task result');
      const result = await uiService.withProgress('Loading...', task);

      expect(mockWithProgress).toHaveBeenCalledWith('Loading...', task);
      expect(task).toHaveBeenCalled();
      expect(result).toBe('task result');
    });

    it('should handle task that returns number', async () => {
      const uiService: IUIService = {
        showError: jest.fn(),
        showWarning: jest.fn(),
        showInfo: jest.fn(),
        withProgress: async <T>(_title: string, task: () => Promise<T>): Promise<T> => {
          return await task();
        }
      };

      const result = await uiService.withProgress('Calculating...', async () => 42);

      expect(result).toBe(42);
    });

    it('should handle task that returns object', async () => {
      const uiService: IUIService = {
        showError: jest.fn(),
        showWarning: jest.fn(),
        showInfo: jest.fn(),
        withProgress: async <T>(_title: string, task: () => Promise<T>): Promise<T> => {
          return await task();
        }
      };

      const expectedResult = { id: '123', name: 'Test' };
      const result = await uiService.withProgress('Fetching data...', async () => expectedResult);

      expect(result).toEqual(expectedResult);
    });

    it('should handle task that returns void', async () => {
      const uiService: IUIService = {
        showError: jest.fn(),
        showWarning: jest.fn(),
        showInfo: jest.fn(),
        withProgress: async <T>(_title: string, task: () => Promise<T>): Promise<T> => {
          return await task();
        }
      };

      const sideEffect = jest.fn();
      await uiService.withProgress('Processing...', async () => {
        sideEffect();
      });

      expect(sideEffect).toHaveBeenCalled();
    });

    it('should propagate errors from task', async () => {
      const uiService: IUIService = {
        showError: jest.fn(),
        showWarning: jest.fn(),
        showInfo: jest.fn(),
        withProgress: async <T>(_title: string, task: () => Promise<T>): Promise<T> => {
          return await task();
        }
      };

      const task = async () => {
        throw new Error('Task failed');
      };

      await expect(uiService.withProgress('Loading...', task)).rejects.toThrow('Task failed');
    });

    it('should accept different title strings', async () => {
      const mockWithProgress = jest
        .fn()
        .mockImplementation(async <T>(_title: string, task: () => Promise<T>): Promise<T> => {
          return await task();
        });

      const uiService: IUIService = {
        showError: jest.fn(),
        showWarning: jest.fn(),
        showInfo: jest.fn(),

        withProgress: mockWithProgress as any
      };

      await uiService.withProgress('Loading data...', async () => 'result1');
      await uiService.withProgress('Saving changes...', async () => 'result2');
      await uiService.withProgress('Fetching records...', async () => 'result3');

      expect(mockWithProgress).toHaveBeenCalledTimes(3);
      expect(mockWithProgress).toHaveBeenNthCalledWith(1, 'Loading data...', expect.any(Function));
      expect(mockWithProgress).toHaveBeenNthCalledWith(2, 'Saving changes...', expect.any(Function));
      expect(mockWithProgress).toHaveBeenNthCalledWith(3, 'Fetching records...', expect.any(Function));
    });
  });

  describe('real-world implementation examples', () => {
    it('should implement VSCode-style UI service', () => {
      // Simulating VS Code window.showErrorMessage, etc.
      const mockVSCodeWindow = {
        showErrorMessage: jest.fn(),
        showWarningMessage: jest.fn(),
        showInformationMessage: jest.fn(),

        withProgress: jest.fn(async (_options: any, task: any) => {
          return await task({ report: () => {} }, {} as any);
        })
      };

      const vscodeUIService: IUIService = {
        showError: (message: string) => {
          mockVSCodeWindow.showErrorMessage(message);
        },
        showWarning: (message: string) => {
          mockVSCodeWindow.showWarningMessage(message);
        },
        showInfo: (message: string) => {
          mockVSCodeWindow.showInformationMessage(message);
        },
        withProgress: async <T>(title: string, task: () => Promise<T>): Promise<T> => {
          return mockVSCodeWindow.withProgress(
            { location: 15, title },

            async (_progress: any, _token: any) => await task()
          );
        }
      };

      vscodeUIService.showError('An error occurred');
      vscodeUIService.showWarning('Warning message');
      vscodeUIService.showInfo('Info message');

      expect(mockVSCodeWindow.showErrorMessage).toHaveBeenCalledWith('An error occurred');
      expect(mockVSCodeWindow.showWarningMessage).toHaveBeenCalledWith('Warning message');
      expect(mockVSCodeWindow.showInformationMessage).toHaveBeenCalledWith('Info message');
    });

    it('should implement console-based UI service', () => {
      const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation();
      const consoleWarnSpy = jest.spyOn(console, 'warn').mockImplementation();
      const consoleInfoSpy = jest.spyOn(console, 'info').mockImplementation();
      const consoleLogSpy = jest.spyOn(console, 'log').mockImplementation();

      const consoleUIService: IUIService = {
        showError: (message: string) => {
          console.error(`ERROR: ${message}`);
        },
        showWarning: (message: string) => {
          console.warn(`WARNING: ${message}`);
        },
        showInfo: (message: string) => {
          console.info(`INFO: ${message}`);
        },
        withProgress: async <T>(title: string, task: () => Promise<T>): Promise<T> => {
          console.log(`[Progress] ${title}`);
          const result = await task();
          console.log(`[Progress] ${title} - Complete`);
          return result;
        }
      };

      consoleUIService.showError('Error occurred');
      consoleUIService.showWarning('Warning occurred');
      consoleUIService.showInfo('Info message');

      expect(consoleErrorSpy).toHaveBeenCalledWith('ERROR: Error occurred');
      expect(consoleWarnSpy).toHaveBeenCalledWith('WARNING: Warning occurred');
      expect(consoleInfoSpy).toHaveBeenCalledWith('INFO: Info message');

      consoleErrorSpy.mockRestore();
      consoleWarnSpy.mockRestore();
      consoleInfoSpy.mockRestore();
      consoleLogSpy.mockRestore();
    });

    it('should implement no-op UI service for testing', async () => {
      const noopUIService: IUIService = {
        showError: () => {},
        showWarning: () => {},
        showInfo: () => {},
        withProgress: async <T>(_title: string, task: () => Promise<T>): Promise<T> => {
          return await task();
        }
      };

      // Should not throw errors
      noopUIService.showError('Error');
      noopUIService.showWarning('Warning');
      noopUIService.showInfo('Info');

      const result = await noopUIService.withProgress('Loading', async () => 'done');
      expect(result).toBe('done');
    });
  });

  describe('reportStage (optional)', () => {
    it('a service WITHOUT reportStage stays valid and optional-chained calls are a no-op', () => {
      // The contract change is additive: an implementation that omits
      // reportStage is still a valid IUIService.
      const uiService: IUIService = {
        showError: jest.fn(),
        showWarning: jest.fn(),
        showInfo: jest.fn(),
        withProgress: jest.fn()
      };

      expect(uiService.reportStage).toBeUndefined();
      // Core always calls it via optional chaining, so this never throws.
      expect(() => uiService.reportStage?.({ index: 1, total: 2, label: 'x' })).not.toThrow();
    });

    it('a service WITH reportStage receives the {index,total,label} payload', () => {
      const reportStage = jest.fn();
      const uiService: IUIService = {
        showError: jest.fn(),
        showWarning: jest.fn(),
        showInfo: jest.fn(),
        withProgress: jest.fn(),
        reportStage
      };

      uiService.reportStage?.({ index: 2, total: 4, label: 'Deploying metadata to org' });

      expect(reportStage).toHaveBeenCalledWith({ index: 2, total: 4, label: 'Deploying metadata to org' });
    });
  });

  describe('rendersPreviewFailures (optional)', () => {
    it('a service WITHOUT rendersPreviewFailures stays valid (undefined → core toasts failures)', () => {
      // Additive, non-breaking: omitting the flag is a valid IUIService and keeps
      // today's behavior (core surfaces failures for such web/server hosts).
      const uiService: IUIService = {
        showError: jest.fn(),
        showWarning: jest.fn(),
        showInfo: jest.fn(),
        withProgress: jest.fn()
      };

      expect(uiService.rendersPreviewFailures).toBeUndefined();
    });

    it('a service MAY advertise rendersPreviewFailures = true (in-panel host opts out of core toasts)', () => {
      const uiService: IUIService = {
        showError: jest.fn(),
        showWarning: jest.fn(),
        showInfo: jest.fn(),
        withProgress: jest.fn(),
        rendersPreviewFailures: true
      };

      expect(uiService.rendersPreviewFailures).toBe(true);
    });
  });

  describe('multiple method calls', () => {
    it('should support chaining multiple UI operations', async () => {
      const mockShowError = jest.fn();
      const mockShowWarning = jest.fn();
      const mockShowInfo = jest.fn();

      const uiService: IUIService = {
        showError: mockShowError,
        showWarning: mockShowWarning,
        showInfo: mockShowInfo,
        withProgress: async <T>(_title: string, task: () => Promise<T>): Promise<T> => {
          return await task();
        }
      };

      uiService.showInfo('Starting process');
      uiService.showWarning('Configuration incomplete');
      uiService.showError('Process failed');

      expect(mockShowInfo).toHaveBeenCalledWith('Starting process');
      expect(mockShowWarning).toHaveBeenCalledWith('Configuration incomplete');
      expect(mockShowError).toHaveBeenCalledWith('Process failed');
      expect(mockShowInfo).toHaveBeenCalledTimes(1);
      expect(mockShowWarning).toHaveBeenCalledTimes(1);
      expect(mockShowError).toHaveBeenCalledTimes(1);
    });

    it('should support nested withProgress calls', async () => {
      const calls: string[] = [];

      const uiService: IUIService = {
        showError: jest.fn(),
        showWarning: jest.fn(),
        showInfo: jest.fn(),
        withProgress: async <T>(title: string, task: () => Promise<T>): Promise<T> => {
          calls.push(`start-${title}`);
          const result = await task();
          calls.push(`end-${title}`);
          return result;
        }
      };

      await uiService.withProgress('outer', async () => {
        await uiService.withProgress('inner', async () => {
          return 'inner-result';
        });
        return 'outer-result';
      });

      expect(calls).toEqual(['start-outer', 'start-inner', 'end-inner', 'end-outer']);
    });
  });
});

import { SetupStepRegistry } from '../../../src/runtime/orchestrator/setupStepRegistry';
import { SetupStepStrategy } from '../../../src/runtime/orchestrator/contracts/setupStep';
import { SetupContext, SetupStepResult } from '../../../src/runtime/orchestrator/contracts/setupContext';
import { disposeTestLogger, initializeTestLogger } from '../helpers/loggerTestUtils';
import { ILogger } from '../../../src/sdk';

const mockLogger: ILogger = {
  debug: jest.fn(),
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn()
};

const mockStep = (name: string): SetupStepStrategy => ({
  name,
  shouldExecute: (_context: SetupContext): boolean => true,
  execute: async (_context: SetupContext): Promise<SetupStepResult> => ({ success: true })
});

describe('SetupStepRegistry', () => {
  beforeEach(() => {
    initializeTestLogger();
    jest.clearAllMocks();
  });

  afterEach(() => {
    disposeTestLogger();
  });

  it('registers and retrieves steps in order', () => {
    const registry = new SetupStepRegistry(mockLogger);
    const s1 = mockStep('first');
    const s2 = mockStep('second');

    registry.register(s1);
    registry.register(s2);

    expect(registry.size).toBe(2);
    expect(registry.getSteps().map(s => s.name)).toEqual(['first', 'second']);
    expect(registry.getStep('first')).toBe(s1);
  });

  it('overwrites duplicate registration without duplicating order', () => {
    const registry = new SetupStepRegistry(mockLogger);
    const s1 = mockStep('same');
    const s2 = mockStep('same');

    registry.register(s1);
    registry.register(s2);

    expect(registry.size).toBe(1);
    expect(registry.getSteps()).toHaveLength(1);
    expect(registry.getStep('same')).toBe(s2);
  });

  it('unregisters existing step', () => {
    const registry = new SetupStepRegistry(mockLogger);
    registry.register(mockStep('one'));

    const removed = registry.unregister('one');

    expect(removed).toBe(true);
    expect(registry.size).toBe(0);
    expect(registry.getSteps()).toEqual([]);
  });

  it('returns false when unregistering unknown step', () => {
    const registry = new SetupStepRegistry(mockLogger);
    expect(registry.unregister('missing')).toBe(false);
  });

  it('clears all steps', () => {
    const registry = new SetupStepRegistry(mockLogger);
    registry.register(mockStep('one'));
    registry.register(mockStep('two'));

    registry.clear();

    expect(registry.size).toBe(0);
    expect(registry.getSteps()).toEqual([]);
  });
});

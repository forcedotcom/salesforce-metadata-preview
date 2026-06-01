import { SetupStepRegistry } from '../../../src/runtime/orchestrator/setupStepRegistry';
import { SetupStepStrategy } from '../../../src/runtime/orchestrator/contracts/setupStep';
import { SetupContext, SetupStepResult } from '../../../src/runtime/orchestrator/contracts/setupContext';
import { ILogger } from '../../../src/sdk/logger';
import { createStubLogger } from '../../helpers/loggerTestUtils';

const mockStep = (name: string): SetupStepStrategy => ({
  name,
  shouldExecute: (_context: SetupContext): boolean => true,
  execute: async (_context: SetupContext): Promise<SetupStepResult> => ({ success: true })
});

describe('SetupStepRegistry', () => {
  let logger: ILogger;

  beforeEach(() => {
    logger = createStubLogger();
  });

  it('registers and returns steps in registration order', () => {
    const registry = new SetupStepRegistry(logger);
    const s1 = mockStep('first');
    const s2 = mockStep('second');

    registry.register(s1);
    registry.register(s2);

    expect(registry.getSteps().map(s => s.name)).toEqual(['first', 'second']);
    expect(registry.getSteps()).toEqual([s1, s2]);
  });

  it('overwrites duplicate registration without duplicating order', () => {
    const registry = new SetupStepRegistry(logger);
    const s1 = mockStep('same');
    const s2 = mockStep('same');

    registry.register(s1);
    registry.register(s2);

    expect(registry.getSteps()).toHaveLength(1);
    expect(registry.getSteps()[0]).toBe(s2);
  });

  it('clear empties the registry', () => {
    const registry = new SetupStepRegistry(logger);
    registry.register(mockStep('one'));
    registry.register(mockStep('two'));

    registry.clear();

    expect(registry.getSteps()).toEqual([]);
  });
});

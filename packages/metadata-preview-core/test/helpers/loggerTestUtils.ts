import { ILogger } from '../../src/sdk/logger';

/**
 * A silent stub `ILogger` for tests. Every level is a `jest.fn()` so log lines
 * can be asserted without leaking output, and `child()` returns the same stub
 * so child-tagged logs land on the same spies. Pass it directly to the
 * constructor / context under test.
 */
export const createStubLogger = (): ILogger => {
  const stub: ILogger = {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    child: jest.fn(() => stub)
  };
  return stub;
};

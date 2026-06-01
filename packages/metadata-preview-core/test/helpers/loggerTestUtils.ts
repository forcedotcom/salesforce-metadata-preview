import { ILogger } from '../../src/sdk/logger';

/**
 * Builds a silent stub `ILogger` for tests. Every level is a `jest.fn()` so
 * assertions over emitted log lines remain possible without leaking output,
 * and `child()` returns the same stub so child-tagged logs land on the same
 * spies.
 *
 * There is no longer a process-global logger slot to install into — the engine
 * threads an `ILogger` as instance state — so tests construct a stub and pass
 * it directly to the constructor / context under test.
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

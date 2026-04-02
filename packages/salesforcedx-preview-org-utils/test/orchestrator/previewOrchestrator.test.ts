import { Org } from '@salesforce/core';
import { UIService } from '@salesforce/salesforcedx-preview-core';
import { PreviewOrchestrator } from '../../src/orchestrator/previewOrchestrator';
import { OrgManager } from '../../src/orgManager/orgManager';
import { SetupStepStrategy } from '../../src/orchestrator/contracts/setupStep';
import { SetupContext, SetupStepResult } from '../../src/orchestrator/contracts/setupContext';
import { disposeTestLogger, initializeTestLogger } from '../helpers/loggerTestUtils';

const createUiService = (): UIService => ({
  showError: jest.fn(),
  showWarning: jest.fn(),
  showInfo: jest.fn(),
  withProgress: jest.fn(
    async <T>(_title: string, callback: () => Promise<T>): Promise<T> => callback()
  ) as unknown as UIService['withProgress']
});

const createStep = (
  name: string
): SetupStepStrategy & {
  executeMock: jest.Mock<Promise<SetupStepResult>, [SetupContext]>;
  shouldExecuteMock: jest.Mock<boolean | Promise<boolean>, [SetupContext]>;
} => {
  const shouldExecuteMock = jest.fn<boolean | Promise<boolean>, [SetupContext]>(() => true);
  const executeMock = jest.fn<Promise<SetupStepResult>, [SetupContext]>(async () => ({
    success: true,
    message: `${name}-ok`
  }));

  return {
    name,
    shouldExecute: shouldExecuteMock,
    execute: executeMock,
    shouldExecuteMock,
    executeMock
  };
};

describe('PreviewOrchestrator', () => {
  beforeEach(() => {
    initializeTestLogger();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    disposeTestLogger();
  });

  it('registers default setup steps', () => {
    const orchestrator = new PreviewOrchestrator(createUiService(), {} as OrgManager);
    const names = orchestrator
      .getStepRegistry()
      .getSteps()
      .map(step => step.name);
    expect(names).toEqual(['getOrCreateOrg', 'deployMetadata', 'assignPermissions']);
  });

  it('executes registered steps in order and returns context org', async () => {
    const org = {
      getUsername: jest.fn(() => 'test@example.com')
    } as unknown as Org;
    const orchestrator = new PreviewOrchestrator(createUiService(), {} as OrgManager);
    const registry = orchestrator.getStepRegistry();
    registry.clear();

    const s1 = createStep('one');
    s1.executeMock.mockImplementation(async context => {
      context.org = org;
      return { success: true };
    });
    const s2 = createStep('two');
    registry.register(s1);
    registry.register(s2);

    const result = await orchestrator.setupPreviewOrg('/tmp/src', true, {
      deployMetadata: { timeout: 1234 }
    });

    expect(result).toBe(org);
    expect(s1.shouldExecuteMock).toHaveBeenCalled();
    expect(s2.shouldExecuteMock).toHaveBeenCalled();
    expect(s1.executeMock).toHaveBeenCalledTimes(1);
    expect(s2.executeMock).toHaveBeenCalledTimes(1);
  });

  it('skips steps when shouldExecute is false', async () => {
    const orchestrator = new PreviewOrchestrator(createUiService(), {} as OrgManager);
    const registry = orchestrator.getStepRegistry();
    registry.clear();

    const skipped = createStep('skip');
    skipped.shouldExecuteMock.mockResolvedValue(false);
    const executed = createStep('run');

    registry.register(skipped);
    registry.register(executed);

    await orchestrator.setupPreviewOrg('/tmp/src');

    expect(skipped.executeMock).not.toHaveBeenCalled();
    expect(executed.executeMock).toHaveBeenCalledTimes(1);
  });

  it('stops executing when a step fails', async () => {
    const orchestrator = new PreviewOrchestrator(createUiService(), {} as OrgManager);
    const registry = orchestrator.getStepRegistry();
    registry.clear();

    const s1 = createStep('one');
    s1.executeMock.mockResolvedValue({ success: false, message: 'failed' });
    const s2 = createStep('two');
    registry.register(s1);
    registry.register(s2);

    const result = await orchestrator.setupPreviewOrg('/tmp/src');

    expect(result).toBeUndefined();
    expect(s1.executeMock).toHaveBeenCalledTimes(1);
    expect(s2.executeMock).not.toHaveBeenCalled();
  });
});

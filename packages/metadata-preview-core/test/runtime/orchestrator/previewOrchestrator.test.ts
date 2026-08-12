import { Connection } from '@salesforce/core';
import { IUIService } from '../../../src/sdk/uiService';
import { IPreviewStorage, PreviewOrgRecord } from '../../../src/sdk/previewStorage';
import { IProjectFiles } from '../../../src/sdk/projectFiles';
import { PreviewOrchestrator } from '../../../src/runtime/orchestrator/previewOrchestrator';
import { StepName } from '../../../src/runtime/orchestrator/steps/stepNameEnum';
import { OrgManager } from '../../../src/runtime/orgManager/orgManager';
import { SetupStepStrategy } from '../../../src/runtime/orchestrator/contracts/setupStep';
import { SetupContext, SetupStepResult } from '../../../src/runtime/orchestrator/contracts/setupContext';
import { ILogger } from '../../../src/sdk/logger';
import { createStubLogger } from '../../helpers/loggerTestUtils';

const createUiService = (): IUIService => ({
  showError: jest.fn(),
  showWarning: jest.fn(),
  showInfo: jest.fn(),
  withProgress: jest.fn(async <T>(_title: string, callback: () => Promise<T>): Promise<T> =>
    callback()
  ) as unknown as IUIService['withProgress']
});

const createStorage = (): IPreviewStorage => ({
  list: jest.fn(async () => []),
  get: jest.fn(async () => undefined),
  save: jest.fn(async () => undefined),
  delete: jest.fn(async () => undefined)
});

const createProjectFiles = (): IProjectFiles => ({
  getSourcePaths: jest.fn(async () => ({ fsPaths: ['/tmp/project'] })),
  listPermissionSets: jest.fn(async () => [])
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
  let logger: ILogger;

  beforeEach(() => {
    logger = createStubLogger();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('registers default setup steps', () => {
    const orchestrator = new PreviewOrchestrator(
      { storage: createStorage() } as unknown as OrgManager,
      createProjectFiles(),
      createUiService(),
      logger
    );
    const names = orchestrator
      .getStepRegistry()
      .getSteps()
      .map(step => step.name);
    expect(names).toEqual([StepName.GetOrCreateOrg, StepName.DeployMetadata, StepName.AssignPermissions]);
  });

  it('executes registered steps in order and returns handle from context', async () => {
    const connection = {} as unknown as Connection;
    const record = { orgId: 'orgX', username: 'u', recordId: 'rec', instanceUrl: 'i' } as PreviewOrgRecord;
    const orchestrator = new PreviewOrchestrator(
      { storage: createStorage() } as unknown as OrgManager,
      createProjectFiles(),
      createUiService(),
      logger
    );
    const registry = orchestrator.getStepRegistry();
    registry.clear();

    const s1 = createStep('one');
    s1.executeMock.mockImplementation(async context => {
      context.connection = connection;
      context.record = record;
      return { success: true };
    });
    const s2 = createStep('two');
    registry.register(s1);
    registry.register(s2);

    const result = await orchestrator.setupPreviewOrg(true, {
      [StepName.DeployMetadata]: { timeout: 1234 }
    });

    expect(result.ok).toBe(true);
    expect(result.ok && result.handle.connection).toBe(connection);
    expect(result.ok && result.handle.record).toBe(record);
    expect(s1.shouldExecuteMock).toHaveBeenCalled();
    expect(s2.shouldExecuteMock).toHaveBeenCalled();
    expect(s1.executeMock).toHaveBeenCalledTimes(1);
    expect(s2.executeMock).toHaveBeenCalledTimes(1);
  });

  it('reports deployed=true when the DeployMetadata step executed', async () => {
    const orchestrator = new PreviewOrchestrator(
      { storage: createStorage() } as unknown as OrgManager,
      createProjectFiles(),
      createUiService(),
      logger
    );
    const registry = orchestrator.getStepRegistry();
    registry.clear();

    const getOrCreate = createStep(StepName.GetOrCreateOrg);
    getOrCreate.executeMock.mockImplementation(async context => {
      context.connection = {} as Connection;
      context.record = { orgId: 'x', username: 'u', recordId: 'r', instanceUrl: 'i' } as PreviewOrgRecord;
      return { success: true };
    });
    const deploy = createStep(StepName.DeployMetadata);
    registry.register(getOrCreate);
    registry.register(deploy);

    const result = await orchestrator.setupPreviewOrg();

    // The deploy step ran this invocation (fresh/dirty org) → a metadata change
    // was carried, so the handle's deployed flag is true.
    expect(result.ok && result.handle.deployed).toBe(true);
  });

  it('reports deployed=false when the DeployMetadata step was skipped (warm reuse)', async () => {
    const orchestrator = new PreviewOrchestrator(
      { storage: createStorage() } as unknown as OrgManager,
      createProjectFiles(),
      createUiService(),
      logger
    );
    const registry = orchestrator.getStepRegistry();
    registry.clear();

    const getOrCreate = createStep(StepName.GetOrCreateOrg);
    getOrCreate.executeMock.mockImplementation(async context => {
      context.connection = {} as Connection;
      context.record = { orgId: 'x', username: 'u', recordId: 'r', instanceUrl: 'i' } as PreviewOrgRecord;
      return { success: true };
    });
    const deploy = createStep(StepName.DeployMetadata);
    // Already-deployed warm reuse: the deploy step skips, so no metadata change.
    deploy.shouldExecuteMock.mockReturnValue(false);
    registry.register(getOrCreate);
    registry.register(deploy);

    const result = await orchestrator.setupPreviewOrg();

    expect(deploy.executeMock).not.toHaveBeenCalled();
    expect(result.ok && result.handle.deployed).toBe(false);
  });

  it('skips steps when shouldExecute is false', async () => {
    const orchestrator = new PreviewOrchestrator(
      { storage: createStorage() } as unknown as OrgManager,
      createProjectFiles(),
      createUiService(),
      logger
    );
    const registry = orchestrator.getStepRegistry();
    registry.clear();

    const skipped = createStep('skip');
    skipped.shouldExecuteMock.mockResolvedValue(false);
    const executed = createStep('run');
    executed.executeMock.mockImplementation(async context => {
      context.connection = {} as Connection;
      context.record = { orgId: 'x' } as PreviewOrgRecord;
      return { success: true };
    });

    registry.register(skipped);
    registry.register(executed);

    await orchestrator.setupPreviewOrg();

    expect(skipped.executeMock).not.toHaveBeenCalled();
    expect(executed.executeMock).toHaveBeenCalledTimes(1);
  });

  it('stops executing when a step fails', async () => {
    const orchestrator = new PreviewOrchestrator(
      { storage: createStorage() } as unknown as OrgManager,
      createProjectFiles(),
      createUiService(),
      logger
    );
    const registry = orchestrator.getStepRegistry();
    registry.clear();

    const s1 = createStep('one');
    // The failing step captured the originating error (BaseSetupStep stores it
    // on result.error); the orchestrator must thread it out for the engine.
    const captured = new Error('eligibility rejected');
    s1.executeMock.mockResolvedValue({ success: false, message: 'eligibility rejected', error: captured });
    const s2 = createStep('two');
    registry.register(s1);
    registry.register(s2);

    const result = await orchestrator.setupPreviewOrg();

    expect(result.ok).toBe(false);
    expect(result.ok === false && result.error).toBe(captured);
    // The failing step's message is threaded out as `reason` so the engine has a
    // human-usable fallback even when `error` is not an Error instance.
    expect(result.ok === false && result.reason).toBe('eligibility rejected');
    // This step carried no detail/fixable, so the outcome leaves both undefined.
    expect(result.ok === false && result.detail).toBeUndefined();
    expect(result.ok === false && result.fixable).toBeUndefined();
    expect(s1.executeMock).toHaveBeenCalledTimes(1);
    expect(s2.executeMock).not.toHaveBeenCalled();
  });

  it('threads a failing step detail and fixable flag out to the outcome', async () => {
    const orchestrator = new PreviewOrchestrator(
      { storage: createStorage() } as unknown as OrgManager,
      createProjectFiles(),
      createUiService(),
      logger
    );
    const registry = orchestrator.getStepRegistry();
    registry.clear();

    const s1 = createStep('deploy');
    // A deploy failure populates both `detail` (the component-failure summary)
    // and `fixable`; the orchestrator must thread both through unchanged.
    s1.executeMock.mockResolvedValue({
      success: false,
      message: 'Deployment failed. Preview will not be opened.',
      error: { response: { success: false } },
      detail: ['MyClass.cls: Unexpected token (42:0)'],
      fixable: true
    });
    registry.register(s1);

    const result = await orchestrator.setupPreviewOrg();

    expect(result.ok).toBe(false);
    expect(result.ok === false && result.detail).toEqual(['MyClass.cls: Unexpected token (42:0)']);
    expect(result.ok === false && result.fixable).toBe(true);
  });

  it('fails with a human-usable reason when steps complete without setting connection or record', async () => {
    const orchestrator = new PreviewOrchestrator(
      { storage: createStorage() } as unknown as OrgManager,
      createProjectFiles(),
      createUiService(),
      logger
    );
    const registry = orchestrator.getStepRegistry();
    registry.clear();

    const noOp = createStep('noop');
    registry.register(noOp);

    const result = await orchestrator.setupPreviewOrg();
    expect(result.ok).toBe(false);
    // This safety-net branch must still carry a reason so the engine never falls
    // back to the 'org-setup-failed' sentinel (the "reason is always usable"
    // contract holds on every failure branch, not just step-originated ones).
    expect(result.ok === false && result.reason).toBe('Preview setup did not produce a usable org connection');
  });

  it('stopAfter runs only the prefix through the named step and skips the rest (W-23459810)', async () => {
    const orchestrator = new PreviewOrchestrator(
      { storage: createStorage() } as unknown as OrgManager,
      createProjectFiles(),
      createUiService(),
      logger
    );
    const registry = orchestrator.getStepRegistry();
    registry.clear();

    const first = createStep(StepName.GetOrCreateOrg);
    first.executeMock.mockImplementation(async context => {
      context.connection = {} as Connection;
      context.record = { orgId: 'x', username: 'u', recordId: 'r', instanceUrl: 'i' } as PreviewOrgRecord;
      return { success: true };
    });
    const second = createStep(StepName.DeployMetadata);
    registry.register(first);
    registry.register(second);

    const result = await orchestrator.setupPreviewOrg(false, undefined, StepName.GetOrCreateOrg);

    // Stops after the named step: first ran, second never executed, and the
    // handle from the prefix is still returned.
    expect(result.ok).toBe(true);
    expect(first.executeMock).toHaveBeenCalledTimes(1);
    expect(second.executeMock).not.toHaveBeenCalled();
  });

  it('stopAfter honors the boundary even when the named step is SKIPPED (no run-past footgun)', async () => {
    const orchestrator = new PreviewOrchestrator(
      { storage: createStorage() } as unknown as OrgManager,
      createProjectFiles(),
      createUiService(),
      logger
    );
    const registry = orchestrator.getStepRegistry();
    registry.clear();

    // getOrCreateOrg is SKIPPED (e.g. its precondition already holds — a reused
    // org means context.connection is set). The context already carries a usable
    // connection/record. The boundary must still fire so downstream steps
    // (deploy/assign) do NOT run past a `stopAfter: 'getOrCreateOrg'`.
    const first = createStep(StepName.GetOrCreateOrg);
    first.shouldExecuteMock.mockReturnValue(false);
    const second = createStep(StepName.DeployMetadata);
    registry.register(first);
    registry.register(second);

    // Seed context so setupPreviewOrg can still return a handle after the skip.
    // (shouldExecute=false means the step won't populate it, so a real caller
    // would have context.connection already; here we assert the break instead.)
    const result = await orchestrator.setupPreviewOrg(false, undefined, StepName.GetOrCreateOrg);

    expect(first.executeMock).not.toHaveBeenCalled();
    // The key assertion: deployMetadata NEVER runs past the skipped boundary.
    expect(second.shouldExecuteMock).not.toHaveBeenCalled();
    expect(second.executeMock).not.toHaveBeenCalled();
    // No connection/record was set (step skipped, none seeded) → ok:false, but
    // that's the "run only the prefix" contract, not a run-past.
    expect(result.ok).toBe(false);
  });
});
